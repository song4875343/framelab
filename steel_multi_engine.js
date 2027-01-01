/* ============================================================================
 * FrameLab 多高层钢结构全链路引擎 (steel_multi_engine.js)
 * 覆盖 GB 50017-2017 / GB 50011-2010(2016) / JGJ 99-2015：
 *  1. 型钢截面解析 (H / □Box / ØPipe / Rect) 与 3D 钢结构多高层 YJK 建模辅助（含楼板混凝土解耦、次梁铰接、X/人字/V中心支撑）
 *  2. 钢结构多高层总信息扩展（按高度分档阻尼比、钢框架1/250与钢框撑1/300位移角、0.25V0二道防线剪力调整）
 *  3. 多高层钢构抗震与构件专项验算（钢框架强柱弱梁、节点域抗剪与贴焊补强板、中心支撑抗震折减与长细比、钢梁挠度、组合梁可选验算）
 *  4. 梁柱栓焊刚接节点精算与 SVG 详图（翼缘全熔透一级对接焊缝 + 腹板高强螺栓剪切板 + 节点域 + 加劲肋/内隔板，非端板/法兰连接）
 *  5. 钢构构件归并表 (GZ / GL / GCL / ZC) 与用钢量/造价统计 (t, kg/m², 节点系数, 楼承板, 栓钉, 防火涂料)
 *  6. 多高层钢结构专项数检规则 (ST-*) 与计算书/总报告 HTML & Markdown 输出
 * ============================================================================ */
(function (global) {
  "use strict";

  var STEEL_GRADES = {
    Q235: { fy: 235, f: 215, fv: 125, fcb: 305, E: 206000, fu: 370 },
    Q345: { fy: 345, f: 305, fv: 175, fcb: 400, E: 206000, fu: 470 },
    Q355: { fy: 355, f: 305, fv: 175, fcb: 400, E: 206000, fu: 470 },
    Q390: { fy: 390, f: 345, fv: 200, fcb: 425, E: 206000, fu: 490 },
    Q420: { fy: 420, f: 370, fv: 215, fcb: 450, E: 206000, fu: 520 }
  };

  var STEEL_MULTI_DEFAULTS = {
    structSys: "steel_frame",      // "steel_frame" | "steel_brace"
    matKey: "Q355",
    colSecStr: "□400×400×16",
    beamSecStr: "H500×200×10×16",
    beamYSecStr: "",               // 留空表示与 X 向主梁相同
    subBeamCount: 1,               // 每跨次梁道数: 0 | 1 | 2
    subBeamDir: "X",               // 次梁方向: "X" | "Y"
    subBeamSecStr: "H300×150×6.5×9",
    bracePattern: "X",             // "none" | "X" | "chevron_invV" | "chevron_V"
    braceLayout: "corners",        // "corners" | "perimeter"
    braceSecStr: "H250×250×9×14",
    slabSystem: "composite_deck",  // "composite_deck" | "truss_deck" | "cast_in_situ"
    slabMatKey: "C30",
    slabT: 0.12,
    support: "fixed",              // "fixed" | "pin"
    connType: "bolt_weld",         // 固定默认栓焊刚接（非端板/法兰）
    compositeBeam: false,
    beamSlabRestraint: true,       // 楼板连续约束钢梁上翼缘（免算梁整体稳定与面外计算长度）
    inPlaneMethod: "gb50017_e",    // "gb50017_e" | "second_order_elastic" | "direct_elastic" | "buckling"
    imperfectionMode: "notional"   // "notional" 等效假想水平力 | "buckling_mode" 一致屈曲模态
  };

  var SLAB_SYSTEM_INFO = {
    composite_deck: { name: "压型钢板组合楼板", eqFactor: 0.85, deckDead: 0.12, note: "压型钢板+现浇C30（等效板厚折减系数0.85 + 钢板自重0.12 kN/m²）" },
    truss_deck:     { name: "钢筋桁架楼承板",   eqFactor: 1.00, deckDead: 0.08, note: "钢筋桁架楼承板+现浇C30（全厚计入 + 底模自重0.08 kN/m²）" },
    cast_in_situ:   { name: "现浇混凝土楼板",   eqFactor: 1.00, deckDead: 0.00, note: "常规现浇C30混凝土楼板" }
  };

  var BOLT_109_P = { 16: 100, 20: 155, 22: 190, 24: 225, 27: 290, 30: 355 }; // kN (GB 50017 表11.4.2-2)

  function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d == null ? 0 : d); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function fx(v, d) { return isFinite(v) ? Number(v).toFixed(d == null ? 2 : d) : "—"; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function isSteelLabel(label) {
    var s = String(label || "").toUpperCase();
    return /^Q\d{3}/.test(s) || s.indexOf("STEEL") >= 0 || s.indexOf("钢") >= 0;
  }

  function steelGradeObj(label) {
    var s = String(label || "Q355").toUpperCase();
    var m = s.match(/Q(235|345|355|390|420)/);
    return STEEL_GRADES[m ? ("Q" + m[1]) : "Q355"] || STEEL_GRADES.Q355;
  }

  function steelGradeName(label) {
    var s = String(label || "Q355").toUpperCase();
    var m = s.match(/Q(235|345|355|390|420)/);
    return m ? ("Q" + m[1]) : "Q355";
  }

  /* ==================== 1. 型钢截面解析与几何特性 ==================== */

  function parseSteelSecStr(raw, fallback) {
    var fb = fallback || { type: "I", h: 0.4, b: 0.2, tw: 0.008, tf: 0.012 };
    if (raw && typeof raw === "object" && raw.type) { return Object.assign({}, raw); }
    var s = String(raw || "").trim();
    if (!s) { return Object.assign({}, fb); }
    var nums = (s.match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(function (x) { return isFinite(x) && x > 0; });
    if (!nums.length) { return Object.assign({}, fb); }
    var isMm = nums[0] > 5; // >5 视为 mm，否则视为 m
    var k = isMm ? 0.001 : 1.0;
    var up = s.toUpperCase();

    if (/^(□|BOX|B(?=\d)|RHS|SHS)/.test(up) || s.indexOf("□") === 0 || s.indexOf("箱") >= 0) {
      var hB = nums[0] * k;
      var bB = (nums[1] != null ? nums[1] : nums[0]) * k;
      var twB = (nums[2] != null ? nums[2] : (isMm ? 14 : 0.014)) * k;
      var tfB = (nums[3] != null ? nums[3] : (nums[2] != null ? nums[2] : (isMm ? 14 : 0.014))) * k;
      return { type: "box", h: hB, b: bB, tw: Math.min(twB, bB * 0.45), tf: Math.min(tfB, hB * 0.45) };
    }
    if (/^(Ø|Φ|PIPE|CHS|D(?=\d)|P(?=\d))/.test(up) || s.indexOf("管") >= 0) {
      var dP = nums[0] * k;
      var tP = (nums[1] != null ? nums[1] : (isMm ? 12 : 0.012)) * k;
      return { type: "pipe", d: dP, t: Math.min(tP, dP * 0.45) };
    }
    if (/^(H|HW|HM|HN|I)/.test(up) || nums.length >= 4) {
      var hI = nums[0] * k;
      var bI = (nums[1] != null ? nums[1] : nums[0] * 0.5) * k;
      var twI = (nums[2] != null ? nums[2] : (isMm ? 10 : 0.010)) * k;
      var tfI = (nums[3] != null ? nums[3] : (isMm ? 16 : 0.016)) * k;
      return { type: "I", h: hI, b: bI, tw: Math.min(twI, bI * 0.45), tf: Math.min(tfI, hI * 0.45) };
    }
    // 矩形兜底
    var bR = nums[0] * k;
    var hR = (nums[1] != null ? nums[1] : nums[0]) * k;
    return { type: "rect", b: bR, h: hR };
  }

  function formatSteelSecStr(sec) {
    if (!sec) { return "—"; }
    var mm = function (v) { return Math.round(num(v, 0) * 10000) / 10; };
    if (sec.type === "I") {
      return "H" + mm(sec.h) + "×" + mm(sec.b) + "×" + mm(sec.tw) + "×" + mm(sec.tf);
    }
    if (sec.type === "box") {
      var tw = mm(sec.tw), tf = mm(sec.tf || sec.tw);
      return "□" + mm(sec.h) + "×" + mm(sec.b) + "×" + (tw === tf ? tw : (tw + "×" + tf));
    }
    if (sec.type === "pipe") {
      return "Ø" + mm(sec.d) + "×" + mm(sec.t);
    }
    if (sec.type === "circle") {
      return "D" + mm(sec.d);
    }
    return mm(sec.b) + "×" + mm(sec.h);
  }

  // 返回国际单位 (mm, mm², mm³, mm⁴) 截面特性，方便按 GB 50017 直接套公式
  function steelSecPropsMm(sec) {
    if (!sec) { sec = { type: "I", h: 0.4, b: 0.2, tw: 0.008, tf: 0.012 }; }
    var type = sec.type || "rect";
    if (type === "I") {
      var h = num(sec.h, 0.4) * 1000, b = num(sec.b, 0.2) * 1000;
      var tw = num(sec.tw, 0.008) * 1000, tf = num(sec.tf, 0.012) * 1000;
      var hw = Math.max(10, h - 2 * tf);
      var A = 2 * b * tf + hw * tw;
      var Ix = (b * Math.pow(h, 3) - (b - tw) * Math.pow(hw, 3)) / 12;
      var Iy = (2 * tf * Math.pow(b, 3) + hw * Math.pow(tw, 3)) / 12;
      var Wx = Ix / (h / 2), Wy = Iy / (b / 2);
      var Wpx = b * tf * (h - tf) + tw * hw * hw / 4;
      var Wpy = tf * b * b / 2 + hw * tw * tw / 4;
      var Iw = tw * Math.pow(hw, 3) / 12;
      var perim = (2 * b + 2 * h + 2 * (b - tw)) / 1000; // m (防火涂料表面展开周长)
      return {
        type: "I", h: h, b: b, tw: tw, tf: tf, hw: hw,
        A: A, Ix: Ix, Iy: Iy, Wx: Wx, Wy: Wy, Wpx: Wpx, Wpy: Wpy, Iw: Iw,
        ix: Math.sqrt(Ix / Math.max(A, 1)), iy: Math.sqrt(Iy / Math.max(A, 1)),
        perimeterM: perim
      };
    }
    if (type === "box") {
      var hB = num(sec.h, 0.4) * 1000, bB = num(sec.b, 0.4) * 1000;
      var twB = num(sec.tw, 0.014) * 1000, tfB = num(sec.tf != null ? sec.tf : sec.tw, 0.014) * 1000;
      var hi = Math.max(10, hB - 2 * tfB), bi = Math.max(10, bB - 2 * twB);
      var AB = hB * bB - hi * bi;
      var IxB = (bB * Math.pow(hB, 3) - bi * Math.pow(hi, 3)) / 12;
      var IyB = (hB * Math.pow(bB, 3) - hi * Math.pow(bi, 3)) / 12;
      var WxB = IxB / (hB / 2), WyB = IyB / (bB / 2);
      var WpxB = (bB * hB * hB - bi * hi * hi) / 4;
      var WpyB = (hB * bB * bB - hi * bi * bi) / 4;
      return {
        type: "box", h: hB, b: bB, tw: twB, tf: tfB, hw: hi,
        A: AB, Ix: IxB, Iy: IyB, Wx: WxB, Wy: WyB, Wpx: WpxB, Wpy: WpyB,
        Iw: 2 * twB * Math.pow(hi, 3) / 12,
        ix: Math.sqrt(IxB / Math.max(AB, 1)), iy: Math.sqrt(IyB / Math.max(AB, 1)),
        perimeterM: 2 * (hB + bB) / 1000
      };
    }
    if (type === "pipe") {
      var d = num(sec.d, 0.35) * 1000, t = num(sec.t, 0.012) * 1000;
      var di = Math.max(10, d - 2 * t);
      var AP = Math.PI * (d * d - di * di) / 4;
      var IP = Math.PI * (Math.pow(d, 4) - Math.pow(di, 4)) / 64;
      var WP = IP / (d / 2);
      var WpP = (Math.pow(d, 3) - Math.pow(di, 3)) / 6;
      return {
        type: "pipe", h: d, b: d, tw: t, tf: t, hw: di,
        A: AP, Ix: IP, Iy: IP, Wx: WP, Wy: WP, Wpx: WpP, Wpy: WpP, Iw: IP * 0.5,
        ix: Math.sqrt(IP / Math.max(AP, 1)), iy: Math.sqrt(IP / Math.max(AP, 1)),
        perimeterM: Math.PI * d / 1000
      };
    }
    var bR = num(sec.b, 0.3) * 1000, hR = num(sec.h, 0.5) * 1000;
    var AR = bR * hR, IxR = bR * Math.pow(hR, 3) / 12, IyR = hR * Math.pow(bR, 3) / 12;
    return {
      type: "rect", h: hR, b: bR, tw: bR, tf: hR, hw: hR,
      A: AR, Ix: IxR, Iy: IyR, Wx: IxR / (hR / 2), Wy: IyR / (bR / 2),
      Wpx: bR * hR * hR / 4, Wpy: hR * bR * bR / 4, Iw: IxR,
      ix: Math.sqrt(IxR / Math.max(AR, 1)), iy: Math.sqrt(IyR / Math.max(AR, 1)),
      perimeterM: 2 * (bR + hR) / 1000
    };
  }

  /* ==================== 2. 3D 钢结构多高层 YJK 建模增强 ==================== */

  function calcSlabEffectiveSelfWeight(slabSystem, slabT) {
    var info = SLAB_SYSTEM_INFO[slabSystem] || SLAB_SYSTEM_INFO.composite_deck;
    var t = Math.max(0.06, num(slabT, 0.12));
    return 25.0 * t * info.eqFactor + info.deckDead; // kN/m²
  }

  function applySteelMultiToYJKProject(proj, opts, yjkApi) {
    if (!proj || !Array.isArray(proj.stdFloors) || !proj.stdFloors.length) { return proj; }
    opts = opts || {};
    var YJK = yjkApi || global.FrameYJK || null;
    var mat = opts.mat || { label: opts.matKey || "Q355", E: 2.06e8, nu: 0.30 };
    var slabMat = opts.slabMat || { label: opts.slabMatKey || "C30", E: 3.00e7, nu: 0.20 };
    var slabSys = opts.slabSystem || "composite_deck";
    var slabInfo = SLAB_SYSTEM_INFO[slabSys] || SLAB_SYSTEM_INFO.composite_deck;
    var beamYSec = opts.beamYSec || null;
    var subCount = Math.max(0, Math.min(3, parseInt(opts.subBeamCount, 10) || 0));
    var subDir = opts.subBeamDir === "Y" ? "Y" : "X";
    var subSec = opts.subBeamSec || parseSteelSecStr(opts.subBeamSecStr || STEEL_MULTI_DEFAULTS.subBeamSecStr);
    var bracePat = (opts.structSys === "steel_brace" || opts.hasBracing) ? (opts.bracePattern || "X") : "none";
    var braceLay = opts.braceLayout || "corners";
    var braceSec = opts.braceSec || parseSteelSecStr(opts.braceSecStr || STEEL_MULTI_DEFAULTS.braceSecStr);
    var isPinBase = opts.support === "pin";

    proj.structMat = "steel";
    proj.steelMultiMeta = {
      structSys: opts.structSys || (bracePat !== "none" ? "steel_brace" : "steel_frame"),
      matKey: mat.label || "Q355",
      slabSystem: slabSys,
      slabSystemName: slabInfo.name,
      slabMatKey: slabMat.label || "C30",
      subBeamCount: subCount,
      subBeamDir: subDir,
      bracePattern: bracePat,
      braceLayout: braceLay,
      connType: "bolt_weld", // 严格使用栓焊刚接（非端板/法兰）
      compositeBeam: !!opts.compositeBeam,
      beamSlabRestraint: opts.beamSlabRestraint !== false
    };

    var grid = (proj.grids || [])[0];
    var xs = [0], ys = [0];
    if (grid) {
      (grid.xSpacings || [6, 6]).forEach(function (v) { xs.push(xs[xs.length - 1] + num(v, 6)); });
      (grid.ySpacings || [6, 6]).forEach(function (v) { ys.push(ys[ys.length - 1] + num(v, 6)); });
    }
    var nx = xs.length, ny = ys.length;

    proj.stdFloors.forEach(function (sf, sfIdx) {
      // 1) 修复楼板材料为混凝土（绝不继承主体钢材 78.5 kN/m³），并记录组合楼板元数据
      (sf.slabs || []).forEach(function (sl) {
        sl.mat = Object.assign({}, slabMat);
        sl.slabSystem = slabSys;
        sl.rebar = null;
      });

      // 2) Y 向主梁独立截面支持
      if (beamYSec) {
        var nMap = {};
        (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
        (sf.beams || []).forEach(function (bm) {
          var a = nMap[bm.a], b = nMap[bm.b];
          if (a && b && Math.abs(b.y - a.y) > Math.abs(b.x - a.x)) {
            bm.sec = Object.assign({}, beamYSec);
          }
        });
      }

      // 3) 首层柱脚约束覆写
      if (sfIdx === 0 && isPinBase) {
        (sf.columns || []).forEach(function (c) {
          c.overrideBaseBC = { ux: true, uy: true, uz: true, rx: false, ry: false, rz: false };
        });
      }

      // 构建坐标到节点 ID 映射
      var findNodeAt = function (tx, ty) {
        for (var i = 0; i < (sf.nodes || []).length; i++) {
          var nd = sf.nodes[i];
          if (Math.hypot(nd.x - tx, nd.y - ty) < 1e-3) { return nd.id; }
        }
        if (YJK && typeof YJK.findOrAddStdNode === "function") {
          return YJK.findOrAddStdNode(sf, tx, ty).id;
        }
        var nid = "N" + ((sf.nodes || []).length + 1);
        sf.nodes.push({ id: nid, x: Math.round(tx * 1000) / 1000, y: Math.round(ty * 1000) / 1000, bc: null });
        return nid;
      };

      var addBeam = function (aId, bId, bOpts) {
        if (YJK && typeof YJK.addStdBeam === "function") {
          return YJK.addStdBeam(sf, aId, bId, bOpts);
        }
        var bid = "B" + ((sf.beams || []).length + 1);
        var bm = Object.assign({ id: bid, a: aId, b: bId, role: "sub", dzA: 0, dzB: 0, offset: 0, rebar: null, loads: { D: [], L: [], Wx: [], Wy: [], Ex: [], Ey: [] } }, bOpts);
        sf.beams.push(bm);
        return bm;
      };

      var addBrace = function (aSpec, bSpec, brOpts) {
        var br = (YJK && typeof YJK.addStdBrace === "function")
          ? YJK.addStdBrace(sf, aSpec, bSpec, brOpts)
          : (function () {
              var id = "BR" + ((sf.braces || []).length + 1);
              var o = Object.assign({ id: id, a: aSpec, b: bSpec, rebar: null, loads: { D: [], L: [], Wx: [], Wy: [], Ex: [], Ey: [] } }, brOpts);
              sf.braces.push(o);
              return o;
            })();
        if (br) {
          br.releaseA = true;
          br.releaseB = true;
        }
        return br;
      };

      // 4) 自动布置铰接钢次梁（每跨 1~2 道），并按次梁切分既有楼板确保真实导荷
      if (subCount > 0 && nx >= 2 && ny >= 2) {
        var origSlab = (sf.slabs && sf.slabs[0]) || null;
        var origSlabT = origSlab ? num(origSlab.t, 0.12) : num(opts.slabT, 0.12);
        var origSlabMode = (origSlab && origSlab.loadMode) || "twoWay";
        var origSlabLoads = (origSlab && origSlab.loads) ? Object.assign({}, origSlab.loads) : { D: -2.0, L: -2.0 };
        for (var ix = 0; ix < nx - 1; ix++) {
          for (var iy = 0; iy < ny - 1; iy++) {
            var x0 = xs[ix], x1 = xs[ix + 1], y0 = ys[iy], y1 = ys[iy + 1];
            for (var k = 1; k <= subCount; k++) {
              var frac = k / (subCount + 1);
              var nA, nB;
              if (subDir === "X") {
                var ym = y0 + (y1 - y0) * frac;
                nA = findNodeAt(x0, ym);
                nB = findNodeAt(x1, ym);
              } else {
                var xm = x0 + (x1 - x0) * frac;
                nA = findNodeAt(xm, y0);
                nB = findNodeAt(xm, y1);
              }
              var subOpts = {
                role: "sub",
                mat: Object.assign({}, mat),
                sec: Object.assign({}, subSec),
                releaseA: true,
                releaseB: true
              };
              if (YJK && typeof YJK.addStdBeamAutoSplit === "function") {
                YJK.addStdBeamAutoSplit(sf, nA, nB, Object.assign({ autoSplit: true, proj: proj }, subOpts));
              } else {
                addBeam(nA, nB, subOpts);
              }
            }
          }
        }
        // 重新切分楼板，让次梁真实分担楼面荷载并消除跨厚比虚高预警
        if (YJK && typeof YJK.autoDetectSlabs === "function" && sf.slabs && sf.slabs.length) {
          YJK.autoDetectSlabs(sf, {
            t: origSlabT,
            mat: Object.assign({}, slabMat),
            loadMode: origSlabMode,
            loads: origSlabLoads,
            overwriteExisting: false,
            proj: proj
          });
          (sf.slabs || []).forEach(function (sl) {
            sl.mat = Object.assign({}, slabMat);
            sl.slabSystem = slabSys;
            sl.rebar = null;
          });
        }
      }

      // 5) 自动布置中心钢支撑（框撑体系：四角或周边 X / 人字 / V 形，两端铰接）
      if (bracePat !== "none" && nx >= 2 && ny >= 2) {
        var xBays = [];
        var yBays = [];
        if (braceLay === "perimeter") {
          for (var bx = 0; bx < nx - 1; bx++) {
            xBays.push({ ix: bx, iy: 0 });
            xBays.push({ ix: bx, iy: ny - 1 });
          }
          for (var by = 0; by < ny - 1; by++) {
            yBays.push({ ix: 0, iy: by });
            yBays.push({ ix: nx - 1, iy: by });
          }
        } else {
          // corners: X 向首尾外跨 + Y 向首尾外跨（避免对称扭转）
          var xIdx = nx - 1 >= 2 ? [0, nx - 2] : [0];
          var yIdx = ny - 1 >= 2 ? [0, ny - 2] : [0];
          xIdx.forEach(function (bx2) {
            xBays.push({ ix: bx2, iy: 0 });
            xBays.push({ ix: bx2, iy: ny - 1 });
          });
          yIdx.forEach(function (by2) {
            yBays.push({ ix: 0, iy: by2 });
            yBays.push({ ix: nx - 1, iy: by2 });
          });
        }

        var placeBayBrace = function (n1, n2, midX, midY) {
          var brOpts = { mat: Object.assign({}, mat), sec: Object.assign({}, braceSec), releaseA: true, releaseB: true };
          if (bracePat === "X") {
            addBrace({ nodeId: n1, zEnd: "bot", dz: 0 }, { nodeId: n2, zEnd: "top", dz: 0 }, brOpts);
            addBrace({ nodeId: n2, zEnd: "bot", dz: 0 }, { nodeId: n1, zEnd: "top", dz: 0 }, brOpts);
          } else if (bracePat === "chevron_invV") {
            var nm = findNodeAt(midX, midY);
            addBrace({ nodeId: n1, zEnd: "bot", dz: 0 }, { nodeId: nm, zEnd: "top", dz: 0 }, brOpts);
            addBrace({ nodeId: n2, zEnd: "bot", dz: 0 }, { nodeId: nm, zEnd: "top", dz: 0 }, brOpts);
          } else if (bracePat === "chevron_V") {
            var nm2 = findNodeAt(midX, midY);
            addBrace({ nodeId: n1, zEnd: "top", dz: 0 }, { nodeId: nm2, zEnd: "bot", dz: 0 }, brOpts);
            addBrace({ nodeId: n2, zEnd: "top", dz: 0 }, { nodeId: nm2, zEnd: "bot", dz: 0 }, brOpts);
          }
        };

        xBays.forEach(function (b) {
          var n1 = findNodeAt(xs[b.ix], ys[b.iy]);
          var n2 = findNodeAt(xs[b.ix + 1], ys[b.iy]);
          placeBayBrace(n1, n2, 0.5 * (xs[b.ix] + xs[b.ix + 1]), ys[b.iy]);
        });
        yBays.forEach(function (b) {
          var n1 = findNodeAt(xs[b.ix], ys[b.iy]);
          var n2 = findNodeAt(xs[b.ix], ys[b.iy + 1]);
          placeBayBrace(n1, n2, xs[b.ix], 0.5 * (ys[b.iy] + ys[b.iy + 1]));
        });
      }
    });

    return proj;
  }

  /* ==================== 3. 总信息与整体抗震扩展 (GB 50011 §8.2 / JGJ 99) ==================== */

  function recommendedSteelDamping(totalHeightM) {
    var H = num(totalHeightM, 0);
    if (H > 200) { return { zeta: 0.02, band: ">200m", clause: "GB 50011 §8.2.2" }; }
    if (H > 50)  { return { zeta: 0.035, band: "50~200m", clause: "GB 50011 §8.2.2" }; }
    return { zeta: 0.04, band: "≤50m", clause: "GB 50011 §8.2.2" };
  }

  function calcSteelOverallExtras(cfg, storyShearRows, totalHeightM) {
    cfg = cfg || {};
    var isSteelSys = (cfg.structMat === "steel") || (cfg.structSys === "steel_frame") || (cfg.structSys === "steel_brace");
    var isBraceSys = (cfg.structSys === "steel_brace");
    var dampRec = recommendedSteelDamping(totalHeightM);
    var curZeta = num(cfg.dampingRatio, 0.04);
    var dampMatch = Math.abs(curZeta - dampRec.zeta) <= 0.0051;
    var driftElasticLim = isBraceSys ? 300 : 250;
    var driftPlasticLim = 50; // GB 50011 表5.5.5 多高层钢结构罕遇地震弹塑性层间位移角限值 1/50

    // 钢框撑二道防线 0.25V0 剪力调整（GB 50011 §8.2.3 / JGJ 99 §8.4.2）
    var v25Rows = [];
    var needV25Adj = false;
    if (isBraceSys && Array.isArray(storyShearRows) && storyShearRows.length) {
      var v0Base = 0, vfMax = 0;
      storyShearRows.forEach(function (r) {
        var vt = Math.abs(num(r.Vtotal != null ? r.Vtotal : r.V, 0));
        var vf = Math.abs(num(r.Vframe, 0));
        if (vt > v0Base) { v0Base = vt; }
        if (vf > vfMax) { vfMax = vf; }
      });
      var vfReq = Math.min(0.25 * v0Base, 1.8 * vfMax);
      storyShearRows.forEach(function (r) {
        var vt = Math.abs(num(r.Vtotal != null ? r.Vtotal : r.V, 0));
        var vf = Math.abs(num(r.Vframe, 0));
        var ratio = vt > 1e-6 ? (vf / vt) : 0;
        var amp = (vf > 1e-6 && vf < vfReq) ? Math.min(2.5, vfReq / vf) : 1.0;
        if (amp > 1.001) { needV25Adj = true; }
        v25Rows.push({
          storyNo: r.storyNo, name: r.name || (r.storyNo + "F"),
          Vtotal: vt, Vframe: vf, frameSharePct: ratio * 100,
          VfReq: vfReq, ampFactor: amp, adjusted: amp > 1.001
        });
      });
    }

    return {
      isSteelSys: isSteelSys,
      isBraceSys: isBraceSys,
      totalHeightM: num(totalHeightM, 0),
      dampingRec: dampRec,
      dampingCur: curZeta,
      dampingMatch: dampMatch,
      windDampingRec: 0.02,
      driftElasticLimDen: driftElasticLim,
      driftPlasticLimDen: driftPlasticLim,
      v25Adjustment: {
        enabled: isBraceSys,
        clause: "GB 50011 §8.2.3 / JGJ 99 §8.4.2",
        needAdj: needV25Adj,
        rows: v25Rows
      }
    };
  }

  /* ==================== 4. 梁柱栓焊刚接节点精算与自动阶梯优选 (GB 50017 §12.3 / GB 50011 §8.2.8) ==================== */

  function defaultBoltWeldParams() {
    return {
      colSecType: "box",       // "box" | "I"
      grade: "Q355",
      Hc: 400, Bc: 400, twc: 16, tfc: 16,
      Hb: 500, Bb: 200, twb: 10, tfb: 16,
      M: 320,                  // 梁端设计弯矩 (kN·m)
      V: 220,                  // 梁端设计剪力 (kN)
      Mb2: 0,                  // 节点另一侧同向梁端弯矩 (kN·m，中柱时可填)
      Ncol: 1200,              // 柱轴压力 (kN)
      seismicId: "g3",         // "none" | "g4" | "g3" | "g2" | "g1"
      boltD: 20,               // 腹板高强螺栓直径 mm (10.9 级摩擦型)
      boltRows: 4,             // 腹板螺栓行数（竖向）
      boltCols: 1,             // 腹板螺栓列数（水平，1=单排 | 2=双排）
      shearPlates: 1,          // 腹板剪切劲板数量（1=单板单剪 | 2=两块夹板双剪）
      boltPitch: 70,           // 螺栓竖向间距 mm
      boltGauge: 70,           // 螺栓水平列距 mm（boltCols=2时）
      muFric: 0.45,            // 抗滑移系数 μ (喷砂 Q355 取 0.40)
      shearTabT: 12,           // 单块腹板剪切连接板厚度 mm
      shearTabE0: 65,          // 首排螺栓中心距柱翼缘/焊缝偏心距 e0 mm
      weldHf: 8,               // 剪切板与柱翼缘角焊缝焊脚 hf mm
      doublerT: 0,             // 柱节点域贴焊补强板单侧厚度 mm（0=不贴焊）
      accessHoleR: 30,         // 梁腹板过焊孔半径 r mm (规范 25~35mm)
      isDoubleSide: false      // true=中柱双侧来梁 | false=边柱单侧来梁
    };
  }

  function calcBoltWeldJoint(raw) {
    var p = Object.assign(defaultBoltWeldParams(), raw || {});
    var mat = steelGradeObj(p.grade);
    var isBox = p.colSecType === "box";
    var isSeismic = p.seismicId && p.seismicId !== "none";
    var gammaRE = isSeismic ? 0.75 : 1.0; // GB 50011 表5.4.2 梁柱连接焊缝/螺栓抗震调整系数 0.75, 节点域 0.85
    var gammaRE_pz = isSeismic ? 0.85 : 1.0;

    var Hc = Math.max(150, num(p.Hc, 400)), Bc = Math.max(120, num(p.Bc, 400));
    var twc = Math.max(6, num(p.twc, 16)), tfc = Math.max(8, num(p.tfc, 16));
    var Hb = Math.max(180, num(p.Hb, 500)), Bb = Math.max(100, num(p.Bb, 200));
    var twb = Math.max(5, num(p.twb, 10)), tfb = Math.max(6, num(p.tfb, 16));

    var M = Math.abs(num(p.M, 320));
    var V = Math.abs(num(p.V, 220));
    var Mb2 = p.isDoubleSide ? Math.abs(num(p.Mb2 != null && p.Mb2 > 0 ? p.Mb2 : M * 0.8, 0)) : Math.abs(num(p.Mb2, 0));

    var beamSec = steelSecPropsMm({ type: "I", h: Hb / 1000, b: Bb / 1000, tw: twb / 1000, tf: tfb / 1000 });
    var colSec = steelSecPropsMm(isBox
      ? { type: "box", h: Hc / 1000, b: Bc / 1000, tw: twc / 1000, tf: tfc / 1000 }
      : { type: "I",   h: Hc / 1000, b: Bc / 1000, tw: twc / 1000, tf: tfc / 1000 });

    // 1) 梁上下翼缘全熔透一级坡口对接焊缝验算（GB 50017 §11.2.1 & GB 50011 §8.2.8）
    var hbf = Math.max(50, Hb - tfb);
    var If = 2 * Bb * tfb * Math.pow(hbf / 2, 2);
    var flangeShare = clamp(If / Math.max(beamSec.Ix, 1), 0.65, 0.95);
    var Mf = M * flangeShare;
    var Nf = (Mf * 1e6) / hbf / 1000; // 翼缘拉力/压力 kN
    var Af = Bb * tfb;                // mm²
    var sigmaWeld = (Nf * 1000) / Math.max(Af, 1); // MPa
    var fwt = mat.f / gammaRE;        // 一级全熔透对接焊缝与母材等强 f_t^w = f
    var etaFlangeWeld = sigmaWeld / Math.max(fwt, 1);

    // 抗震极限受弯承载力验算 Mu >= 1.2 Mp（GB 50011 §8.2.8-2）
    var MpBeam = beamSec.Wpx * mat.fy / 1e6; // kN·m
    var MuFlange = (Af * mat.fu * hbf) / 1e6; // kN·m

    // 2) 梁腹板高强摩擦型螺栓剪切板连接验算（支持 1排/2排 + 单板单剪/双板双剪，非端板/法兰）
    var boltD = clamp(Math.round(num(p.boltD, 20)), 16, 30);
    var Ppre = BOLT_109_P[boltD] || 155; // kN
    var muF = clamp(num(p.muFric, 0.45), 0.25, 0.55); // GB 50017 表11.4.2-2 喷砂(丸)摩擦面 μ=0.45
    var nPlates = clamp(Math.round(num(p.shearPlates, 1)), 1, 2); // 1=单剪切板单剪 | 2=两块夹板双剪
    var nfSurf = nPlates; // 摩擦面数：单板1面，双板2面（双剪）
    var Nvb = 0.9 * nfSurf * muF * Ppre; // 单栓摩擦型抗剪承载力设计值 kN
    var tTabPre = Math.max(8, num(p.shearTabT, Math.max(twb + 2, 10)));
    var tBearMin = Math.min(twb, tTabPre * nPlates);
    var NcbDesign = (boltD * tBearMin * (mat.fy >= 345 ? 470 : 405)) / 1000; // 孔壁承压承载力设计值 kN (GB 50017 表4.4.6)
    var NvbCtrl = Math.min(Nvb, NcbDesign);
    var NvbSeis = NvbCtrl / gammaRE;

    var nRows = clamp(Math.round(num(p.boltRows, 4)), 2, 12);
    var nCols = clamp(Math.round(num(p.boltCols, 1)), 1, 2);
    var nBolts = nRows * nCols;
    var sY = Math.max(3 * boltD, num(p.boltPitch, boltD <= 20 ? 65 : (boltD <= 22 ? 70 : (boltD <= 24 ? 75 : 85))));
    var sX = nCols > 1 ? Math.max(3 * boltD, num(p.boltGauge, boltD <= 20 ? 65 : (boltD <= 24 ? 75 : 85))) : 0;
    var e0Base = Math.max(45, num(p.shearTabE0, boltD <= 20 ? 60 : 65));
    var e0 = e0Base + (nCols > 1 ? sX * 0.5 : 0);

    // 腹板分担弯矩 Mw + 偏心剪力矩 V*e0
    var Mw = M * (1 - flangeShare); // kN·m
    var MboltEcc = Mw + V * (e0 / 1000); // kN·m
    var coords = [];
    for (var ri = 0; ri < nRows; ri++) {
      var yb = (ri - (nRows - 1) / 2) * sY;
      for (var ci = 0; ci < nCols; ci++) {
        var xb = (ci - (nCols - 1) / 2) * sX;
        coords.push({ x: xb, y: yb });
      }
    }
    var sumR2 = coords.reduce(function (s, c) { return s + c.x * c.x + c.y * c.y; }, 0);
    var maxBoltV = 0;
    coords.forEach(function (c) {
      var vx = sumR2 > 1 ? (MboltEcc * 1e6 * c.y / sumR2) / 1000 : 0;
      var vy = (V / nBolts) + (sumR2 > 1 ? (MboltEcc * 1e6 * c.x / sumR2) / 1000 : 0);
      var vr = Math.hypot(vx, vy);
      if (vr > maxBoltV) { maxBoltV = vr; }
    });
    var etaBolt = maxBoltV / Math.max(NvbSeis, 1);

    // 腹板螺栓抗震极限承载力贡献 Mu_web（GB 50017 §17.2.9-4 / GB 50011 §8.2.8：极限状态按螺栓杆受剪与板件承压取小值，并受梁腹板自身塑性极限弯矩封顶）
    var BOLT_109_AE = { 16: 157, 20: 245, 22: 303, 24: 353, 27: 459, 30: 561 };
    var AeBolt = BOLT_109_AE[boltD] || (0.78 * Math.PI * boltD * boltD / 4);
    var NvbUltShear = (nfSurf * AeBolt * 0.58 * 1000) / 1000; // 10.9级 fu^b=1000MPa, fv^bu=0.58*fu^b
    var NvbUltBear = (boltD * tBearMin * 1.5 * mat.fu) / 1000; // 极限承压承载力
    var NvbUlt = Math.max(Nvb * 1.45, Math.min(NvbUltShear, NvbUltBear));
    var sumYabs = coords.reduce(function (s, c) { return s + Math.abs(c.y); }, 0);
    var WpwBeam = twb * beamSec.hw * beamSec.hw / 4;
    var MuWebMax = (WpwBeam * mat.fu) / 1e6;
    var MuWeb = Math.min(MuWebMax, (NvbUlt * sumYabs) / 1e3);
    var MuTotal = MuFlange + MuWeb;
    var etaSeisUlt = isSeismic ? ((1.2 * MpBeam) / Math.max(MuTotal, 1e-6)) : 0;

    // 3) 剪切连接板净截面抗剪 + 梁腹板净截面抗剪 + 剪切板与柱翼缘焊缝
    var tTab = Math.max(8, num(p.shearTabT, Math.max(twb + 2, 10)));
    var d0 = boltD <= 16 ? boltD + 1.5 : (boltD <= 24 ? boltD + 2.0 : boltD + 3.0);
    var endDist = Math.max(Math.ceil(1.5 * d0 / 5) * 5, 35);
    var hTab = (nRows - 1) * sY + 2 * endDist;
    var wTab = e0Base + (nCols - 1) * sX + endDist; // 剪切板宽度 mm（用于外接矩形算量）
    var hwAvail = Math.max(100, Hb - 2 * tfb - 2 * num(p.accessHoleR, 30));
    var tabFitOk = hTab <= hwAvail + 8;

    // 剪切板净截面抗剪（双板双剪时两块板共同抗剪）
    var AnTab = Math.max(10, (hTab - nRows * d0) * tTab * nPlates);
    var tauTab = (V * 1000) / AnTab;
    // 梁腹板自身净截面抗剪（防止双剪时梁腹板先剪断）
    var AnBeamWeb = Math.max(10, (hwAvail - nRows * d0) * twb);
    var tauBeamWeb = (V * 1000) / AnBeamWeb;
    var tauCtrlTab = Math.max(tauTab, tauBeamWeb);
    var etaTabShear = tauCtrlTab / (mat.fv / gammaRE);

    // 剪切板与柱翼缘焊缝（单板：2条角焊缝；双板：2块板外侧角焊缝+内侧坡口/角焊缝，或板厚较大时采用全熔透T形焊缝）
    var hfW = Math.max(6, num(p.weldHf, Math.min(tTab, 10)));
    var heW = 0.7 * hfW;
    var lwW = Math.max(60, hTab - 2 * hfW);
    var ffw = (mat.fy >= 345 ? 200 : 160) / gammaRE; // E50/E43 角焊缝强度设计值
    var nWeldEff = nPlates === 2 ? 3.5 : 2.0;        // 双板含两块板共 4 条焊缝，内侧保守折减至等效 3.5 条
    var tauW_V = (V * 1000) / (nWeldEff * heW * lwW);
    var sigW_M = (Mw * 1e6) / (nWeldEff * heW * lwW * lwW / 6);
    var etaTabWeld = Math.sqrt(sigW_M * sigW_M + tauW_V * tauW_V) / Math.max(ffw, 1);
    var useFullPenTabWeld = false;
    if (etaTabWeld > 1.0 && (tTab * nPlates) >= 16) {
      // 若角焊缝超限，工程常改为剪切板与柱翼缘全熔透坡口焊缝（等强于母材）
      var tauFp = (V * 1000) / (nPlates * tTab * lwW);
      var sigFp = (Mw * 1e6) / (nPlates * tTab * lwW * lwW / 6);
      var etaFp = Math.sqrt(sigFp * sigFp + 3 * tauFp * tauFp) / Math.max(mat.f / gammaRE, 1);
      if (etaFp < etaTabWeld) {
        etaTabWeld = etaFp;
        useFullPenTabWeld = true;
      }
    }

    // 4) 柱节点域抗剪承载力验算 (GB 50011 §8.2.5-2 / GB 50017 §12.3.3，计入贴焊补强板 doublerT)
    var doublerT = Math.max(0, num(p.doublerT, 0));
    var hb1 = Math.max(100, Hb - tfb);
    var hc1 = Math.max(100, Hc - tfc);
    var twPzRaw = isBox ? (2 * twc) : twc;
    var twPz = isBox ? (2 * (twc + doublerT)) : (twc + doublerT);
    var Vp = hb1 * hc1 * twPz; // mm³
    var sumMbPz = M + Mb2;
    var tauPz = (sumMbPz * 1e6) / Math.max(Vp, 1); // MPa
    var fvPzLim = (4 / 3) * mat.fv / gammaRE_pz;
    var etaPanelZone = tauPz / Math.max(fvPzLim, 1);
    var twPzMinGeo = (Hc + Hb) / 90; // GB 50011 §8.3.3 节点域腹板厚度构造要求
    var twPzReqStrength = (sumMbPz * 1e6) / Math.max(hb1 * hc1 * fvPzLim, 1);
    var twPzReq = Math.max(twPzMinGeo, twPzReqStrength);
    var doublerReqTotal = twPzReq > twPzRaw ? Math.ceil((twPzReq - twPzRaw) / (isBox ? 2 : 1) / 2) * 2 : 0;
    var doublerMm = Math.max(doublerT, doublerReqTotal);

    // 5) 柱水平加劲肋 / 箱形柱内隔板构造 + 单节点用钢量实算（GB/T 50854-2024 外接矩形不扣孔）
    var stiffenerMinT = Math.max(tfb, 12);
    var accessHoleOk = (num(p.accessHoleR, 30) >= 25 && num(p.accessHoleR, 30) <= 35);
    var rho = 7.85e-6; // kg / mm³
    var shearTabKg = hTab * wTab * tTab * nPlates * rho;
    var backingBarKg = 2 * Bb * 30 * 6 * rho; // 上下翼缘坡口焊缝衬板
    var stiffenerKg = isBox
      ? (2 * Math.max(60, Hc - 2 * tfc) * Math.max(60, Bc - 2 * twc) * stiffenerMinT * rho)
      : (4 * Math.max(40, (Bc - twc) / 2) * Math.max(60, Hc - 2 * tfc) * stiffenerMinT * rho);
    var doublerKg = doublerT > 0 ? (hb1 * hc1 * doublerT * (isBox ? 2 : 1) * rho) : 0;
    var jointSteelKg = shearTabKg + backingBarKg + stiffenerKg + doublerKg;

    var shearModeText = (nPlates === 2 ? "双板双剪" : "单板单剪") + "·" + (nCols === 2 ? "2排" : "1排");

    var checks = [
      { id: "flange_weld", name: "梁翼缘全熔透一级对接焊缝", clause: "GB 50017 §11.2.1", val: fx(sigmaWeld, 1) + " MPa", lim: fx(fwt, 1) + " MPa", eta: etaFlangeWeld, ok: etaFlangeWeld <= 1.0 + 1e-6 },
      { id: "web_bolts",   name: "梁腹板高强螺栓群偏心受剪(" + shearModeText + ")", clause: "GB 50017 §11.4.2", val: fx(maxBoltV, 1) + " kN", lim: fx(NvbSeis, 1) + " kN", eta: etaBolt, ok: etaBolt <= 1.0 + 1e-6 },
      { id: "tab_shear",   name: "剪切板(" + nPlates + "×" + tTab + "mm)及梁腹板抗剪", clause: "GB 50017 §7.1.2", val: fx(tauCtrlTab, 1) + " MPa", lim: fx(mat.fv / gammaRE, 1) + " MPa", eta: etaTabShear, ok: etaTabShear <= 1.0 + 1e-6 && tabFitOk },
      { id: "tab_weld",    name: useFullPenTabWeld ? "剪切板与柱翼缘全熔透焊缝" : "剪切板与柱翼缘角焊缝", clause: "GB 50017 §11.2.2", val: fx(etaTabWeld * (useFullPenTabWeld ? (mat.f / gammaRE) : ffw), 1) + " MPa", lim: fx(useFullPenTabWeld ? (mat.f / gammaRE) : ffw, 1) + " MPa", eta: etaTabWeld, ok: etaTabWeld <= 1.0 + 1e-6 },
      { id: "panel_zone",  name: "柱节点域抗剪承载力" + (doublerT > 0 ? "(补强+" + doublerT + "mm)" : ""), clause: "GB 50011 §8.2.5-2", val: fx(tauPz, 1) + " MPa", lim: fx(fvPzLim, 1) + " MPa", eta: etaPanelZone, ok: etaPanelZone <= 1.0 + 1e-6 && twPz >= twPzMinGeo - 0.1 }
    ];
    if (isSeismic) {
      checks.push({
        id: "seis_ult", name: "抗震极限受弯承载力 Mu≥1.2Mp", clause: "GB 50011 §8.2.8-2",
        val: fx(MuTotal, 1) + " kN·m", lim: "≥ " + fx(1.2 * MpBeam, 1) + " kN·m",
        eta: etaSeisUlt, ok: MuTotal >= 1.2 * MpBeam - 1e-6
      });
    }

    var maxEta = checks.reduce(function (mx, c) { return Math.max(mx, c.eta || 0); }, 0);
    var failCount = checks.filter(function (c) { return !c.ok; }).length;

    return {
      connMode: "bolt_weld",
      connTitle: (isBox ? "箱形钢柱" : "H型钢柱") + " — 梁柱栓焊混合刚接（" + shearModeText + "）",
      shearModeText: shearModeText,
      params: Object.assign({}, p, { shearPlates: nPlates, boltCols: nCols, boltRows: nRows, boltD: boltD, shearTabT: tTab, weldHf: hfW, doublerT: doublerT }),
      mat: mat,
      isBoxCol: isBox,
      isSeismic: isSeismic,
      flangeShare: flangeShare,
      Mf: Mf, Mw: Mw, Nf: Nf,
      MpBeam: MpBeam, MuTotal: MuTotal,
      nPlates: nPlates, nfSurf: nfSurf,
      nBolts: nBolts, boltD: boltD, boltRows: nRows, boltCols: nCols,
      Nvb: Nvb, NvbSeis: NvbSeis, maxBoltV: maxBoltV,
      hTab: hTab, wTab: wTab, tTab: tTab, tabFitOk: tabFitOk,
      useFullPenTabWeld: useFullPenTabWeld,
      Vp: Vp, tauPz: tauPz, fvPzLim: fvPzLim, twPz: twPz, twPzMinGeo: twPzMinGeo,
      doublerT: doublerT, doublerMm: doublerMm, doublerReqTotal: doublerReqTotal,
      stiffenerMinT: stiffenerMinT,
      accessHoleOk: accessHoleOk,
      steelBreakdownKg: {
        shearTabKg: shearTabKg,
        backingBarKg: backingBarKg,
        stiffenerKg: stiffenerKg,
        doublerKg: doublerKg,
        totalKg: jointSteelKg
      },
      checks: checks,
      maxEta: maxEta,
      failCount: failCount,
      ok: failCount === 0
    };
  }

  /**
   * 梁柱栓焊刚接节点自动阶梯优选器：
   *  阶梯1：单板单剪 + 1排螺栓 (M20~M24)
   *  阶梯2：单板单剪 + 2排螺栓 (M20~M27)
   *  阶梯3：双板双剪(两块剪切劲板) + 1排螺栓 (M20~M27)
   *  阶梯4：双板双剪(两块剪切劲板) + 2排螺栓 (M20~M30)
   *  同步自动配置柱节点域贴焊补强板 doublerT，消除“一堆节点超限不能自行配置”问题。
   */
  function autoConfigBoltWeldJoint(baseParams) {
    var base = Object.assign(defaultBoltWeldParams(), baseParams || {});
    // 先试算一次确定节点域是否需要贴焊补强板
    var probe = calcBoltWeldJoint(Object.assign({}, base, { doublerT: 0 }));
    var autoDoubler = probe.doublerReqTotal > 0 ? probe.doublerReqTotal : num(base.doublerT, 0);

    var Hb = Math.max(180, num(base.Hb, 500));
    var tfb = Math.max(6, num(base.tfb, 16));
    var twb = Math.max(5, num(base.twb, 10));
    var hwAvail = Math.max(100, Hb - 2 * tfb - 2 * num(base.accessHoleR, 30));

    var tiers = [
      { shearPlates: 1, boltCols: 1, dias: [20, 22, 24] },
      { shearPlates: 1, boltCols: 2, dias: [20, 22, 24, 27] },
      { shearPlates: 2, boltCols: 1, dias: [20, 22, 24, 27] },
      { shearPlates: 2, boltCols: 2, dias: [20, 22, 24, 27, 30] }
    ];

    var best = null;
    for (var ti = 0; ti < tiers.length; ti++) {
      var tier = tiers[ti];
      for (var di = 0; di < tier.dias.length; di++) {
        var bd = tier.dias[di];
        var d0 = bd <= 16 ? bd + 1.5 : (bd <= 24 ? bd + 2.0 : bd + 3.0);
        var sY = bd <= 20 ? 65 : (bd <= 22 ? 70 : (bd <= 24 ? 75 : (bd <= 27 ? 85 : 90)));
        var endDist = Math.max(Math.ceil(1.5 * d0 / 5) * 5, 35);
        var maxRows = clamp(Math.floor((hwAvail - 2 * endDist) / sY) + 1, 2, 10);
        var minRows = Math.min(maxRows, Math.max(2, maxRows - 2));

        for (var nr = minRows; nr <= maxRows; nr++) {
          // 螺栓间距在允许范围内尽量拉开以增大螺栓群抗弯惯性矩（与YJK构造排布一致）
          var sYSpread = nr > 1 ? clamp(Math.floor(((hwAvail - 2 * endDist) / (nr - 1)) / 5) * 5, sY, Math.min(4 * bd, 100)) : sY;
          var tInit = Math.max(tier.shearPlates === 2 ? Math.max(10, Math.ceil(twb * 0.8 / 2) * 2) : Math.max(10, Math.ceil((twb + 2) / 2) * 2), 10);
          var tabTs = [tInit, Math.max(tInit + 2, 12), Math.max(tInit + 4, 16), 20];
          for (var tti = 0; tti < tabTs.length; tti++) {
            var tTab = tabTs[tti];
            var hfW = clamp(Math.min(tTab, 12), 8, 12);
            var cand = calcBoltWeldJoint(Object.assign({}, base, {
              shearPlates: tier.shearPlates,
              boltCols: tier.boltCols,
              boltD: bd,
              boltRows: nr,
              boltPitch: sYSpread,
              boltGauge: sY,
              shearTabT: tTab,
              weldHf: hfW,
              doublerT: autoDoubler
            }));
            if (cand.ok) {
              cand.autoConfigured = true;
              return cand;
            }
            if (!best || cand.failCount < best.failCount || (cand.failCount === best.failCount && cand.maxEta < best.maxEta)) {
              best = cand;
            }
            // 若螺栓和抗震极限都已超限且不是板厚问题，不必继续试更厚剪切板
            var boltFailed = cand.checks.some(function (c) { return (c.id === "web_bolts" || c.id === "seis_ult") && !c.ok; });
            if (boltFailed) { break; }
          }
        }
      }
    }
    if (best) { best.autoConfigured = true; return best; }
    return probe;
  }

  function renderBoltWeldSVG(res) {
    if (!res || !res.params) { return ""; }
    var p = res.params;
    var W = 520, H = 340;
    var colX = 80, colW = 110, colY = 24, colH = 292;
    var bmX = colX + colW, bmY = 85, bmH = 170, bmW = 280;
    var tfPx = 16, stPx = 12;
    var nRows = clamp(Math.round(num(p.boltRows, 4)), 2, 12);
    var nCols = clamp(Math.round(num(p.boltCols, 1)), 1, 2);
    var nPlates = clamp(Math.round(num(p.shearPlates, 1)), 1, 2);
    var doublerT = num(res.doublerT != null ? res.doublerT : p.doublerT, 0);

    var tabX = bmX, tabW = nCols === 2 ? 96 : 68, tabY = bmY + tfPx + 14, tabH = bmH - 2 * tfPx - 28;

    var boltsSvg = "";
    for (var ri = 0; ri < nRows; ri++) {
      var by = tabY + 14 + (nRows > 1 ? ri * (tabH - 28) / (nRows - 1) : (tabH - 28) / 2);
      for (var ci = 0; ci < nCols; ci++) {
        var bx = tabX + (nCols === 1 ? 38 : (30 + ci * 34));
        boltsSvg += '<circle cx="' + bx.toFixed(1) + '" cy="' + by.toFixed(1) + '" r="4.8" fill="#1e293b" stroke="#f8fafc" stroke-width="1.5"/>';
      }
    }
    var statusColor = res.ok ? "#16a34a" : "#dc2626";
    var colTypeLbl = res.isBoxCol ? "箱形柱内隔板 t≥" + res.stiffenerMinT + "mm" : "H柱水平加劲肋 t≥" + res.stiffenerMinT + "mm";
    var plateDesc = nPlates === 2
      ? ("双剪双劲板(腹板剪切板) 2×" + res.tTab + "mm + " + res.nBolts + "×M" + res.boltD + "(" + nCols + "排)")
      : ("腹板剪切板(单剪) " + res.tTab + "mm + " + res.nBolts + "×M" + res.boltD + "(" + nCols + "排)");
    var doublePlateOutline = nPlates === 2
      ? ('<rect x="' + (tabX + 3) + '" y="' + (tabY + 3) + '" width="' + tabW + '" height="' + tabH + '" fill="none" stroke="#38bdf8" stroke-width="1.4" stroke-dasharray="4,2"/>')
      : '';

    return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" style="max-width:520px;background:#0f172a;border-radius:8px;border:1px solid #334155">' +
      // 钢柱主体
      '<rect x="' + colX + '" y="' + colY + '" width="' + colW + '" height="' + colH + '" fill="#1e3a5f" stroke="#60a5fa" stroke-width="2"/>' +
      '<rect x="' + colX + '" y="' + colY + '" width="12" height="' + colH + '" fill="#2563eb" opacity="0.6"/>' +
      '<rect x="' + (colX + colW - 12) + '" y="' + colY + '" width="12" height="' + colH + '" fill="#2563eb" opacity="0.6"/>' +
      // 节点域阴影（含补强板斜线提示）
      '<rect x="' + (colX + 12) + '" y="' + bmY + '" width="' + (colW - 24) + '" height="' + bmH + '" fill="' + (doublerT > 0 ? "#f59e0b" : "#38bdf8") + '" opacity="' + (doublerT > 0 ? "0.30" : "0.22") + '"/>' +
      (doublerT > 0 ? ('<line x1="' + (colX + 14) + '" y1="' + (bmY + 14) + '" x2="' + (colX + colW - 14) + '" y2="' + (bmY + bmH - 14) + '" stroke="#fbbf24" stroke-width="1.2" stroke-dasharray="4,3"/>') : '') +
      // 柱水平加劲肋 / 内隔板
      '<rect x="' + (colX + 12) + '" y="' + bmY + '" width="' + (colW - 24) + '" height="' + stPx + '" fill="#fbbf24"/>' +
      '<rect x="' + (colX + 12) + '" y="' + (bmY + bmH - stPx) + '" width="' + (colW - 24) + '" height="' + stPx + '" fill="#fbbf24"/>' +
      // 钢梁主体
      '<rect x="' + bmX + '" y="' + bmY + '" width="' + bmW + '" height="' + bmH + '" fill="#334155" stroke="#94a3b8" stroke-width="1.5"/>' +
      '<rect x="' + bmX + '" y="' + bmY + '" width="' + bmW + '" height="' + tfPx + '" fill="#475569" stroke="#cbd5e1" stroke-width="1.2"/>' +
      '<rect x="' + bmX + '" y="' + (bmY + bmH - tfPx) + '" width="' + bmW + '" height="' + tfPx + '" fill="#475569" stroke="#cbd5e1" stroke-width="1.2"/>' +
      // 梁翼缘一级全熔透对接焊缝（红橙坡口三角）
      '<polygon points="' + bmX + ',' + bmY + ' ' + (bmX + 12) + ',' + bmY + ' ' + bmX + ',' + (bmY + tfPx) + '" fill="#ef4444"/>' +
      '<polygon points="' + bmX + ',' + (bmY + bmH) + ' ' + (bmX + 12) + ',' + (bmY + bmH) + ' ' + bmX + ',' + (bmY + bmH - tfPx) + '" fill="#ef4444"/>' +
      // 过焊孔（工艺扇形切口）
      '<circle cx="' + (bmX + 4) + '" cy="' + (bmY + tfPx + 4) + '" r="7" fill="#0f172a"/>' +
      '<circle cx="' + (bmX + 4) + '" cy="' + (bmY + bmH - tfPx - 4) + '" r="7" fill="#0f172a"/>' +
      // 腹板剪切连接板（单板或双板双剪）+ 高强螺栓
      '<rect x="' + tabX + '" y="' + tabY + '" width="' + tabW + '" height="' + tabH + '" fill="#64748b" stroke="#e2e8f0" stroke-width="1.5" opacity="0.92"/>' +
      doublePlateOutline +
      boltsSvg +
      // 标注文字
      '<text x="16" y="20" fill="#e2e8f0" font-size="12" font-weight="600">梁柱栓焊混合刚接（' + esc(res.shearModeText || "栓焊") + ' · 非法兰）</text>' +
      '<text x="410" y="20" fill="' + statusColor + '" font-size="12" font-weight="700">' + (res.ok ? "✓ 验算通过" : "✗ 超限 " + res.failCount + " 项") + '</text>' +
      '<text x="' + (bmX + 16) + '" y="' + (bmY - 10) + '" fill="#fca5a5" font-size="11">翼缘全熔透一级坡口焊缝 (η=' + fx(res.checks[0].eta, 2) + ')</text>' +
      '<text x="' + (tabX + tabW + 8) + '" y="' + (bmY + bmH / 2 + 4) + '" fill="#e2e8f0" font-size="11">' + esc(plateDesc) + '</text>' +
      '<text x="' + (colX - 66) + '" y="' + (bmY + bmH / 2) + '" fill="#7dd3fc" font-size="11">节点域</text>' +
      '<text x="' + (colX - 70) + '" y="' + (bmY + bmH / 2 + 15) + '" fill="#7dd3fc" font-size="10">η=' + fx(res.checks[4].eta, 2) + (doublerT > 0 ? (" 补+" + doublerT + "mm") : "") + '</text>' +
      '<text x="' + colX + '" y="' + (H - 8) + '" fill="#fde68a" font-size="11">' + esc(colTypeLbl) + ' · 过焊孔R' + num(p.accessHoleR, 30) + '</text>' +
      '</svg>';
  }

  /* ==================== 5. 多高层钢构件全楼专项验算 (SCWB / 节点域 / 支撑 / 挠度 / 组合梁 / 归并) ==================== */

  var SCWB_ETA_C = { g1: 1.25, g2: 1.20, g3: 1.15, g4: 1.10, none: 1.00 };
  var BRACE_LAM_LIM = { g1: 100, g2: 110, g3: 120, g4: 130, none: 150 };

  function runSteelMultiChecks(model, nodesMap, membersDesign, args) {
    args = args || {};
    var out = {
      enabled: false,
      seismicId: args.seismicId || "g4",
      scwb: { total: 0, failed: 0, maxRatio: 0, joints: [] },
      panelZones: { total: 0, failed: 0, needDoubler: 0, maxEta: 0, joints: [] },
      braces: { total: 0, failed: 0, maxEta: 0, items: [] },
      deflections: { total: 0, failed: 0, maxRatio: 0, items: [] },
      compositeBeams: { enabled: !!(args.overallCfg && args.overallCfg.compositeBeam), items: [] },
      boltWeldSummary: null,
      schedule: { GZ: [], GL: [], GCL: [], ZC: [] }
    };
    if (!model || !Array.isArray(model.members) || !membersDesign) { return out; }

    var memSec = args.memSec || {};
    var memMat = args.memMat || {};
    var memReleases = args.memReleases || {};
    var sid = String(args.seismicId || "g4");
    var isSeis = sid !== "none";
    var etaC = SCWB_ETA_C[sid] || 1.10;
    var gammaRE_pz = isSeis ? 0.85 : 1.0;

    var steelMems = model.members.filter(function (m) {
      var r = membersDesign[m.id];
      var ml = (memMat[m.id] && memMat[m.id].label) || (r && r.matLabel) || "";
      return (r && r.type === "steel") || isSteelLabel(ml);
    });
    if (!steelMems.length) { return out; }
    out.enabled = true;

    // 收集节点相连的钢柱与刚接钢梁
    var nodeCols = {}, nodeBeams = {};
    steelMems.forEach(function (m) {
      var r = membersDesign[m.id];
      if (!r) { return; }
      var rel = memReleases[m.id] || {};
      if (r.kind === "col") {
        (nodeCols[m.a] = nodeCols[m.a] || []).push({ m: m, r: r, end: "a" });
        (nodeCols[m.b] = nodeCols[m.b] || []).push({ m: m, r: r, end: "b" });
      } else if (r.kind === "beam") {
        if (!rel.startM) { (nodeBeams[m.a] = nodeBeams[m.a] || []).push({ m: m, r: r, end: "a" }); }
        if (!rel.endM)   { (nodeBeams[m.b] = nodeBeams[m.b] || []).push({ m: m, r: r, end: "b" }); }
      }
    });

    var worstJointForConn = null;

    // 1) 钢框架强柱弱梁 (GB 50011 §8.2.5-1) & 2) 节点域抗剪 (GB 50011 §8.2.5-2)
    Object.keys(nodeCols).forEach(function (nidStr) {
      var nid = +nidStr;
      var cols = nodeCols[nid] || [];
      var beams = nodeBeams[nid] || [];
      if (!cols.length || !beams.length) { return; }
      var nd = nodesMap[nid];
      if (!nd) { return; }

      // 按 X / Y 方向分别校核
      ["X", "Y"].forEach(function (dir) {
        var dirBeams = beams.filter(function (bi) {
          var other = nodesMap[bi.end === "a" ? bi.m.b : bi.m.a];
          if (!other) { return false; }
          var dx = Math.abs(other.x - nd.x), dy = Math.abs((other.y || 0) - (nd.y || 0));
          return dir === "X" ? (dx >= dy) : (dy > dx);
        });
        if (!dirBeams.length) { return; }

        var sumColCap = 0; // kN·m
        var mainCol = cols[0];
        var maxColN = 0;
        cols.forEach(function (ci) {
          var cs = memSec[ci.m.id] || ci.r.sec;
          var cp = steelSecPropsMm(cs);
          var cg = steelGradeObj((memMat[ci.m.id] && memMat[ci.m.id].label) || ci.r.matLabel);
          var Ncol = Math.abs((ci.r.ctrl && ci.r.ctrl.N) || 0); // kN
          if (Ncol > maxColN) { maxColN = Ncol; mainCol = ci; }
          var Wpc = dir === "X" ? cp.Wpx : cp.Wpy;
          var sigN = (Ncol * 1000) / Math.max(cp.A, 1);
          var effFy = Math.max(0, cg.fy - sigN);
          sumColCap += (Wpc * effFy) / 1e6;
        });

        var sumBeamMp = 0, sumBeamMd = 0, sumBeamV = 0, hbMax = 300, tfbMax = 12;
        var mainBeam = dirBeams[0];
        dirBeams.forEach(function (bi) {
          var bs = memSec[bi.m.id] || bi.r.sec;
          var bp = steelSecPropsMm(bs);
          var bg = steelGradeObj((memMat[bi.m.id] && memMat[bi.m.id].label) || bi.r.matLabel);
          sumBeamMp += (bp.Wpx * bg.fy) / 1e6;
          var endZ = bi.r.zones && bi.r.zones.filter(function (z) { return z.id === (bi.end === "a" ? "L" : "R"); })[0];
          var mEnd = endZ ? Math.abs(endZ.M || 0) : Math.abs((bi.r.ctrl && bi.r.ctrl.M) || 0);
          var vEnd = endZ ? Math.abs(endZ.V || 0) : Math.abs((bi.r.ctrl && bi.r.ctrl.V) || 0);
          sumBeamMd += mEnd;
          sumBeamV = Math.max(sumBeamV, vEnd);
          if (bp.h > hbMax) { hbMax = bp.h; tfbMax = bp.tf; mainBeam = bi; }
        });

        // SCWB
        var scwbDemand = etaC * sumBeamMp;
        var scwbRatio = sumColCap > 1e-6 ? (scwbDemand / sumColCap) : 9.99;
        var scwbOk = sumColCap >= scwbDemand - 1e-6;
        out.scwb.total++;
        if (!scwbOk) { out.scwb.failed++; }
        if (scwbRatio > out.scwb.maxRatio) { out.scwb.maxRatio = scwbRatio; }
        out.scwb.joints.push({
          nid: nid, dir: dir, elev: nd.z || 0,
          sumColCap: sumColCap, sumBeamMp: sumBeamMp, etaC: etaC,
          ratio: scwbRatio, ok: scwbOk
        });

        // 节点域抗剪
        var cSec = memSec[mainCol.m.id] || mainCol.r.sec;
        var cpM = steelSecPropsMm(cSec);
        var cgM = steelGradeObj((memMat[mainCol.m.id] && memMat[mainCol.m.id].label) || mainCol.r.matLabel);
        var isBoxC = cpM.type === "box";
        var hc1 = Math.max(100, cpM.h - cpM.tf);
        var hb1 = Math.max(100, hbMax - tfbMax);
        var twPz = isBoxC ? (2 * cpM.tw) : cpM.tw;
        var Vp = hb1 * hc1 * twPz;
        var mPz = Math.max(sumBeamMd, sumBeamMp * 0.75); // 兼顾分析内力与梁塑性矩
        var tauPz = (mPz * 1e6) / Math.max(Vp, 1);
        var fvLim = (4 / 3) * cgM.fv / gammaRE_pz;
        var etaPz = tauPz / Math.max(fvLim, 1);
        var twMinGeo = (cpM.h + hbMax) / 90;
        var twReq = Math.max(twMinGeo, (mPz * 1e6) / Math.max(hb1 * hc1 * fvLim, 1));
        var doublerMm = twReq > twPz ? Math.ceil((twReq - twPz) / (isBoxC ? 2 : 1) / 2) * 2 : 0;
        var pzOk = etaPz <= 1.0 + 1e-6 && twPz >= twMinGeo - 0.1;

        out.panelZones.total++;
        if (!pzOk) { out.panelZones.failed++; }
        if (doublerMm > 0) { out.panelZones.needDoubler++; }
        if (etaPz > out.panelZones.maxEta) { out.panelZones.maxEta = etaPz; }
        out.panelZones.joints.push({
          nid: nid, dir: dir, elev: nd.z || 0, colId: mainCol.m.id,
          isBox: isBoxC, tauPz: tauPz, fvLim: fvLim, eta: etaPz,
          twPz: twPz, twMinGeo: twMinGeo, doublerMm: doublerMm, ok: pzOk
        });

        // 记录最不利梁柱节点用于栓焊节点自动校核样本
        if (!worstJointForConn || sumBeamMd > worstJointForConn.M) {
          var bSecM = steelSecPropsMm(memSec[mainBeam.m.id] || mainBeam.r.sec);
          worstJointForConn = {
            nid: nid, dir: dir,
            colSecType: isBoxC ? "box" : "I",
            grade: steelGradeName((memMat[mainCol.m.id] && memMat[mainCol.m.id].label) || mainCol.r.matLabel),
            Hc: cpM.h, Bc: cpM.b, twc: cpM.tw, tfc: cpM.tf,
            Hb: bSecM.h, Bb: bSecM.b, twb: bSecM.tw, tfb: bSecM.tf,
            M: Math.max(sumBeamMd / dirBeams.length, 30),
            V: Math.max(sumBeamV, 40),
            Mb2: dirBeams.length > 1 ? (sumBeamMd / dirBeams.length) : 0,
            Ncol: maxColN,
            seismicId: sid,
            isDoubleSide: dirBeams.length > 1
          };
        }
      });
    });

    if (worstJointForConn) {
      out.boltWeldSummary = autoConfigBoltWeldJoint(worstJointForConn);
    }

    // 3) 中心支撑抗震验算 (GB 50011 §8.2.6 / §8.3.1) & 4) 钢梁挠度验算 (GB 50017 附录B) & 5) 组合梁
    steelMems.forEach(function (m) {
      var r = membersDesign[m.id];
      if (!r) { return; }
      var sec = memSec[m.id] || r.sec;
      var sp = steelSecPropsMm(sec);
      var gr = steelGradeObj((memMat[m.id] && memMat[m.id].label) || r.matLabel);
      var Lmm = Math.max(200, num(r.L || m.L, 3.6) * 1000);

      if (r.kind === "brace") {
        var iMin = Math.max(1, Math.min(sp.ix, sp.iy));
        var lam = Lmm / iMin;
        var lamLimBase = BRACE_LAM_LIM[sid] || 130;
        var lamLim = lamLimBase * Math.sqrt(235 / gr.fy);
        var lamN = (lam / Math.PI) * Math.sqrt(gr.fy / gr.E);
        var psi = isSeis ? (1 / (1 + 0.35 * lamN)) : 1.0; // GB 50011 §8.2.6 支撑抗震受压折减系数
        var Ncomp = Math.max(0, num((r.ctrl && r.ctrl.N) || 0, 0));
        // 近似 b 类柱子曲线 phi
        var alpha1 = 0.65, alpha2 = 0.965, alpha3 = 0.300;
        var phi = lamN <= 0.215 ? (1 - alpha1 * lamN * lamN) : ((alpha2 + alpha3 * lamN + lamN * lamN) - Math.sqrt(Math.pow(alpha2 + alpha3 * lamN + lamN * lamN, 2) - 4 * lamN * lamN)) / (2 * lamN * lamN);
        phi = clamp(phi, 0.08, 1.0);
        var gammaRE_br = isSeis ? 0.80 : 1.0;
        var Ncap = (psi * phi * sp.A * gr.f / gammaRE_br) / 1000; // kN
        var etaBr = Ncap > 1e-6 ? (Ncomp / Ncap) : 0;
        var okBr = (lam <= lamLim + 1e-3) && (etaBr <= 1.0 + 1e-6);
        out.braces.total++;
        if (!okBr) { out.braces.failed++; }
        if (etaBr > out.braces.maxEta) { out.braces.maxEta = etaBr; }
        out.braces.items.push({
          mid: m.id, secStr: formatSteelSecStr(sec), lam: lam, lamLim: lamLim,
          psi: psi, phi: phi, Ncomp: Ncomp, Ncap: Ncap, eta: etaBr, ok: okBr
        });
      } else if (r.kind === "beam") {
        var rel = memReleases[m.id] || {};
        var isSub = !!(m.role === "sub" || (m.meta && m.meta.role === "sub") || (rel.startM && rel.endM));
        var limDen = isSub ? 250 : 400;
        var midZ = (r.zones && r.zones[1]) || (r.zones && r.zones[0]) || {};
        var Mk = Math.abs(num(midZ.M || (r.ctrl && r.ctrl.M), 0)) / 1.35; // 保守估算标准组合跨中弯矩 kN·m
        var deflMm = (5 * Mk * 1e6 * Lmm * Lmm) / (48 * gr.E * Math.max(sp.Ix, 1));
        var limMm = Lmm / limDen;
        var ratioDefl = deflMm / Math.max(limMm, 1e-6);
        var okDefl = ratioDefl <= 1.0 + 1e-6;
        out.deflections.total++;
        if (!okDefl) { out.deflections.failed++; }
        if (ratioDefl > out.deflections.maxRatio) { out.deflections.maxRatio = ratioDefl; }
        out.deflections.items.push({
          mid: m.id, isSub: isSub, Lmm: Lmm, deflMm: deflMm, limMm: limMm,
          limDen: limDen, ratio: ratioDefl, ok: okDefl
        });

        // 可选：钢-混凝土组合梁估算 (GB 50017 第14章)
        if (out.compositeBeams.enabled) {
          var hcMm = 120, fcC = 14.3; // C30
          var be = Math.min(Lmm / 3, sp.b + 12 * hcMm);
          var Vs = Math.min(sp.A * gr.f, be * hcMm * fcC) / 1000; // kN 剪力连接度界面剪力
          var Nvc = 82.0; // M19 栓钉在 C30 中的单钉抗剪承载力约 82 kN
          var nStuds = Math.ceil((2 * Vs) / Nvc); // 全跨双侧总栓钉数
          var yArm = (sp.h + hcMm) / 2;
          var MuComp = (Vs * yArm) / 1e3; // kN·m 简化塑性组合抗弯
          var stiffAmp = 1.45; // 组合效应典型刚度放大系数
          out.compositeBeams.items.push({
            mid: m.id, beMm: be, MuComp: MuComp, nStuds: nStuds, stiffAmp: stiffAmp
          });
        }
      }
    });

    // 6) 钢构件归并表 (GZ / GL / GCL / ZC)
    out.schedule = buildSteelSchedule(steelMems, membersDesign, memSec, memMat, memReleases);
    return out;
  }

  function buildSteelSchedule(steelMems, membersDesign, memSec, memMat, memReleases) {
    var buckets = { GZ: {}, GL: {}, GCL: {}, ZC: {} };
    (steelMems || []).forEach(function (m) {
      var r = membersDesign[m.id];
      if (!r) { return; }
      var sec = (memSec && memSec[m.id]) || r.sec;
      var secStr = formatSteelSecStr(sec);
      var grade = steelGradeName((memMat && memMat[m.id] && memMat[m.id].label) || r.matLabel);
      var rel = (memReleases && memReleases[m.id]) || {};
      var cat = "GL";
      if (r.kind === "col") { cat = "GZ"; }
      else if (r.kind === "brace") { cat = "ZC"; }
      else if (m.role === "sub" || (m.meta && m.meta.role === "sub") || (rel.startM && rel.endM)) { cat = "GCL"; }

      var key = secStr + "|" + grade;
      var b = buckets[cat][key];
      if (!b) {
        b = buckets[cat][key] = { cat: cat, secStr: secStr, grade: grade, count: 0, totalLenM: 0, maxEta: 0, memberIds: [] };
      }
      b.count++;
      b.totalLenM += num(r.L || m.L, 0);
      b.maxEta = Math.max(b.maxEta, num(r.ratio || r.maxRatio, 0));
      b.memberIds.push(m.id);
    });

    var res = {};
    ["GZ", "GL", "GCL", "ZC"].forEach(function (cat) {
      var arr = Object.keys(buckets[cat]).map(function (k) { return buckets[cat][k]; });
      arr.sort(function (a, b) { return b.count - a.count || b.maxEta - a.maxEta; });
      arr.forEach(function (row, idx) { row.code = cat + (idx + 1); });
      res[cat] = arr;
    });
    return res;
  }

  /* ==================== 6. 用钢量、节点实算与螺栓统计 (对齐 YJK 算量 & 广联达 GJG / GB/T 50854-2024) ==================== */

  function calcSteelTakeoff(model, args) {
    args = args || {};
    var memSec = args.memSec || {};
    var memMat = args.memMat || {};
    var memReleases = args.memReleases || {};
    var memDK = args.memDesignKind || {};
    var desMems = (args.design && args.design.members) || args.membersDesign || {};
    var sid = String(args.seismicId || (args.design && args.design.seismicId) || (args.overallCfg && args.overallCfg.frameSeismicGrade) || "g3");
    var nodesMap = {};
    ((model && model.nodes) || []).forEach(function (n) { nodesMap[n.id] = n; });

    var prices = Object.assign({
      steelColTon: 6600,     // 实腹/箱形钢柱制安综合单价 元/t
      steelBeamTon: 6200,    // 钢主次梁制安综合单价 元/t
      steelBraceTon: 6300,   // 钢支撑制安综合单价 元/t
      steelConnTon: 6800,    // 钢节点板/加劲肋/补强板制安 元/t
      steelTon: 6400,        // 综合参考单价 元/t
      hsBoltSet: 8.5,        // 10.9级高强螺栓综合单价 元/套
      anchorBoltSet: 45.0,   // 地脚锚栓(含双螺母垫板) 元/套
      studEach: 5.5,         // Φ19 圆柱头栓钉 元/个
      deckM2: 145,           // 压型钢板/钢筋桁架楼承板 元/m²
      firePaintM2: 68,       // 防火涂料涂装 元/m²
      antiRustM2: 32         // 抛丸除锈与防腐涂装 元/m²
    }, args.prices || {});

    var floorZs = [];
    var minZAll = Infinity;
    if (model && Array.isArray(model.nodes)) {
      var zSetMap = {};
      model.nodes.forEach(function (nd) {
        var zr = Math.round(num(nd.z, 0) * 100) / 100;
        if (zr < minZAll) { minZAll = zr; }
        if (zr > 0.1) { zSetMap[zr] = zr; }
      });
      floorZs = Object.keys(zSetMap).map(Number).sort(function (a, b) { return a - b; });
    }
    if (!isFinite(minZAll)) { minZAll = 0; }
    var nStories = Math.max(1, floorZs.length);

    var inferStoryNo = function (m, nA, nB) {
      if (m.storyNo) { return m.storyNo; }
      if (m.meta && m.meta.storyNo) { return m.meta.storyNo; }
      if (floorZs.length && nA && nB) {
        var zTop = Math.max(num(nA.z, 0), num(nB.z, 0));
        var bestIdx = 0, bestD = Infinity;
        for (var zi = 0; zi < floorZs.length; zi++) {
          var d = Math.abs(floorZs[zi] - zTop);
          if (d < bestD) { bestD = d; bestIdx = zi; }
        }
        return bestIdx + 1;
      }
      return 1;
    };

    // 预扫描：记录每个节点相连的钢柱截面尺寸与钢梁，用于 GB/T 50854-2024 净长扣减与逐节点实算
    var nodeColInfo = {};
    var nodeRigidBeams = {};
    var nodeMainBeamInfo = {};
    var steelItems = [];
    ((model && model.members) || []).forEach(function (m) {
      var matObj = memMat[m.id] || {};
      var sec = memSec[m.id];
      var isS = isSteelLabel(matObj.label) || (sec && (sec.type === "I" || sec.type === "box" || sec.type === "pipe"));
      if (!isS || !sec) { return; }
      var nA = nodesMap[m.a], nB = nodesMap[m.b];
      var Lcl = num(m.L, 0);
      if (Lcl <= 0 && nA && nB) {
        Lcl = Math.hypot((nB.x || 0) - (nA.x || 0), (nB.y || 0) - (nA.y || 0), (nB.z || 0) - (nA.z || 0));
      }
      var rel = memReleases[m.id] || {};
      var kind = memDK[m.id] || m.designKind || m.type || "beam";
      if (nA && nB && Math.abs((nB.z || 0) - (nA.z || 0)) > 0.5 && Math.hypot((nB.x || 0) - (nA.x || 0), (nB.y || 0) - (nA.y || 0)) < 0.2) {
        kind = "col";
      }
      var isSub = (kind === "beam") && !!(m.role === "sub" || (m.meta && m.meta.role === "sub") || (rel.startM && rel.endM));
      var sp = steelSecPropsMm(sec);
      var grade = steelGradeName(matObj.label);
      var stNo = inferStoryNo(m, nA, nB);

      var item = {
        m: m, nA: nA, nB: nB, Lcl: Lcl, kind: kind, isSub: isSub,
        sec: sec, sp: sp, grade: grade, stNo: stNo, rel: rel
      };
      steelItems.push(item);

      if (kind === "col") {
        [m.a, m.b].forEach(function (nid) {
          if (!nodeColInfo[nid] || sp.h > nodeColInfo[nid].sp.h) {
            nodeColInfo[nid] = item;
          }
        });
      } else if (kind === "beam" && !isSub) {
        if (!rel.startM) { (nodeRigidBeams[m.a] = nodeRigidBeams[m.a] || []).push({ item: item, end: "a" }); }
        if (!rel.endM)   { (nodeRigidBeams[m.b] = nodeRigidBeams[m.b] || []).push({ item: item, end: "b" }); }
        [m.a, m.b].forEach(function (nid) {
          if (!nodeMainBeamInfo[nid] || sp.h > nodeMainBeamInfo[nid].sp.h) { nodeMainBeamInfo[nid] = item; }
        });
      }
    });

    // 1. 钢构件本体净重统计（按 YJK / 广联达 GJG / GB/T 50854-2024 扣减柱外皮与节点重叠）
    var byKind = { col: 0, mainBeam: 0, subBeam: 0, brace: 0 }; // 净长实算重 kg
    var byKindCenterline = { col: 0, mainBeam: 0, subBeam: 0, brace: 0 }; // 轴线中心距毛重 kg（供对比）
    var byStory = {};
    var bySectionMap = {};
    var steelComponents = []; // 逐构件/逐节点核准拆分清单（供预算「构件拆分」白盒核准）
    var memberCompMap = {};
    var fireAreaM2 = 0;
    var antiRustAreaM2 = 0;
    var studCount = 0;
    var colFootprintM2PerStory = {};
    var steelCount = steelItems.length;

    var ensureStory = function (stNo) {
      var sk = String(stNo) + "F";
      if (!byStory[sk]) {
        byStory[sk] = {
          storyNo: stNo, name: sk,
          colKg: 0, mainBeamKg: 0, subBeamKg: 0, beamKg: 0, braceKg: 0,
          connKg: 0, totalKg: 0, boltCount: 0, studCount: 0, fireAreaM2: 0
        };
      }
      return byStory[sk];
    };

    steelItems.forEach(function (it) {
      var sp = it.sp;
      var Lcl = it.Lcl;
      var Lnet = Lcl;
      var colA = nodeColInfo[it.m.a], colB = nodeColInfo[it.m.b];

      var dedA = 0, dedB = 0, dedDescA = "无扣减", dedDescB = "无扣减";
      var ruleClause = "GB/T 50854-2024 / YJK-Steel / 广联达 GJG";
      if (it.kind === "col") {
        // 钢柱通算至楼层顶面（不扣减梁高，与 YJK / 广联达一致）
        Lnet = Lcl;
        dedDescA = "通算不扣梁"; dedDescB = "通算不扣梁";
        colFootprintM2PerStory[it.stNo] = (colFootprintM2PerStory[it.stNo] || 0) + (sp.h * sp.b / 1e6);
      } else if (it.kind === "beam" && !it.isSub) {
        // 主梁按柱外皮净跨计算（两端各扣柱截面半宽 Hc/2）
        dedA = colA ? (colA.sp.h / 2000) : 0;
        dedB = colB ? (colB.sp.h / 2000) : 0;
        dedDescA = colA ? ("A端柱半宽 Hc/2=" + Math.round(colA.sp.h / 2) + "mm") : "A端无柱(0)";
        dedDescB = colB ? ("B端柱半宽 Hc/2=" + Math.round(colB.sp.h / 2) + "mm") : "B端无柱(0)";
        Lnet = Math.max(0.3, Lcl - dedA - dedB);
      } else if (it.kind === "beam" && it.isSub) {
        // 次梁算至主梁腹板边留 10mm 安装间隙（每端扣 主梁腹板半厚 + 10mm，与 YJK / 广联达 GJG 一致）
        var mbA = nodeMainBeamInfo[it.m.a], mbB = nodeMainBeamInfo[it.m.b];
        dedA = (mbA ? (mbA.sp.tw / 2000) : 0.005) + 0.010;
        dedB = (mbB ? (mbB.sp.tw / 2000) : 0.005) + 0.010;
        dedDescA = "A端主梁tw/2+10=" + Math.round(dedA * 1000) + "mm";
        dedDescB = "B端主梁tw/2+10=" + Math.round(dedB * 1000) + "mm";
        Lnet = Math.max(0.3, Lcl - dedA - dedB);
      } else if (it.kind === "brace") {
        // 中心支撑扣除两端柱梁节点核心区及节点板重叠（按节点端柱半高与梁半高合成投影扣减）
        dedA = colA ? Math.min(0.45, 0.5 * (colA.sp.h / 1000) + 0.20) : 0.25;
        dedB = colB ? Math.min(0.45, 0.5 * (colB.sp.h / 1000) + 0.20) : 0.25;
        dedDescA = "A端节点区扣" + Math.round(dedA * 1000) + "mm";
        dedDescB = "B端节点区扣" + Math.round(dedB * 1000) + "mm";
        Lnet = Math.max(0.5, Lcl - dedA - dedB);
      }
      it.Lnet = Lnet;
      it.dedA = dedA;
      it.dedB = dedB;

      var wClKg = (sp.A / 1e6) * Lcl * 7850;
      var wNetKg = (sp.A / 1e6) * Lnet * 7850;
      it.wNetKg = wNetKg;
      it.wClKg = wClKg;

      // GB/T 50854-2024 涂装与防火面积：钢梁上翼缘顶面贴楼承板处不涂防火涂料（扣 1 个 Bb）
      var firePerimM = (it.kind === "beam") ? Math.max(0.2, sp.perimeterM - (sp.b / 1000)) : sp.perimeterM;
      var fireA = firePerimM * Lnet;
      var rustA = sp.perimeterM * Lnet;
      fireAreaM2 += fireA;
      antiRustAreaM2 += rustA;

      var st = ensureStory(it.stNo);
      st.fireAreaM2 += fireA;

      var memStuds = 0;
      if (it.kind === "col") {
        byKind.col += wNetKg; byKindCenterline.col += wClKg;
        st.colKg += wNetKg;
      } else if (it.kind === "brace") {
        byKind.brace += wNetKg; byKindCenterline.brace += wClKg;
        st.braceKg += wNetKg;
      } else if (it.isSub) {
        byKind.subBeam += wNetKg; byKindCenterline.subBeam += wClKg;
        st.subBeamKg += wNetKg; st.beamKg += wNetKg;
        memStuds = Math.ceil(Lnet / 0.20) * (sp.b >= 250 ? 2 : 1);
        studCount += memStuds; st.studCount += memStuds;
      } else {
        byKind.mainBeam += wNetKg; byKindCenterline.mainBeam += wClKg;
        st.mainBeamKg += wNetKg; st.beamKg += wNetKg;
        memStuds = Math.ceil(Lnet / 0.20) * (sp.b >= 250 ? 2 : 1);
        studCount += memStuds; st.studCount += memStuds;
      }
      st.totalKg += wNetKg;

      // 按 类别 + 牌号 + 截面规格归并（供预算规格汇总表）
      var catCode = it.kind === "col" ? "GZ" : (it.kind === "brace" ? "ZC" : (it.isSub ? "GCL" : "GL"));
      var catSlug = it.kind === "col" ? "steel_col" : (it.kind === "brace" ? "steel_brace" : (it.isSub ? "steel_sub" : "steel_beam"));
      var secStr = formatSteelSecStr(it.sec);
      var unitWtKgM = (sp.A / 1e6) * 7850;
      var lenFormula = (it.kind === "col")
        ? ("L净 = L轴线 = " + fx(Lcl, 3) + " m（钢柱通算不扣梁高）")
        : ("L净 = " + fx(Lcl, 3) + " − " + fx(dedA, 3) + " − " + fx(dedB, 3) + " = " + fx(Lnet, 3) + " m");
      var wtFormula = "W = A(" + fx(sp.A / 1e6, 5) + " m²) × L净(" + fx(Lnet, 3) + " m) × 7850 = " + fx(wNetKg, 2) + " kg（轴线毛重 " + fx(wClKg, 2) + " kg，扣减省 " + fx(wClKg - wNetKg, 2) + " kg）";
      var memRows = [
        {
          no: 1, role: it.kind === "col" ? "钢柱本体(通长)" : (it.kind === "brace" ? "支撑本体(扣节点)" : (it.isSub ? "次梁本体(净跨)" : "主梁本体(净跨)")),
          spec: secStr + " / " + it.grade, formula: lenFormula + "；" + wtFormula,
          clause: ruleClause, qty: 1, unitLenMm: Math.round(Lnet * 1000), clLenMm: Math.round(Lcl * 1000),
          dedMm: Math.round((dedA + dedB) * 1000), weightKg: wNetKg, clWeightKg: wClKg, fasteners: "—"
        },
        {
          no: 2, role: "防火涂料外露面积",
          spec: "展开周长 " + fx(firePerimM, 3) + " m",
          formula: (it.kind === "beam")
            ? ("S防火 = (展开周长 " + fx(sp.perimeterM, 3) + " − 上翼缘宽 " + fx(sp.b / 1000, 3) + ") × " + fx(Lnet, 3) + " = " + fx(fireA, 2) + " m²（防锈全周 " + fx(rustA, 2) + " m²）")
            : ("S防火 = 全周长 " + fx(sp.perimeterM, 3) + " × " + fx(Lnet, 3) + " = " + fx(fireA, 2) + " m²"),
          clause: "GB/T 50854-2024 涂装计量", qty: Number(fireA.toFixed(2)), unitLenMm: Math.round(Lnet * 1000), clLenMm: 0,
          dedMm: (it.kind === "beam") ? Math.round(sp.b) : 0, weightKg: 0, clWeightKg: 0, fasteners: "面积 " + fx(fireA, 2) + " m²"
        }
      ];
      if (memStuds > 0) {
        memRows.push({
          no: 3, role: "楼承板剪力栓钉",
          spec: "M19×100 @200",
          formula: "N = ceil(" + fx(Lnet, 3) + "/0.20) × " + (sp.b >= 250 ? "2排" : "1排") + " = " + memStuds + " 个",
          clause: "GB 50017 §14.3 / 组合楼盖", qty: memStuds, unitLenMm: 100, clLenMm: 0, dedMm: 0,
          weightKg: 0, clWeightKg: 0, fasteners: "栓钉×" + memStuds
        });
      }
      var mcObj = {
        compId: "ST_M" + it.m.id,
        isSteel: true,
        isConn: false,
        category: catSlug,
        catCode: catCode,
        storyNo: it.stNo,
        storyLabel: it.stNo + "F",
        code: catCode + "-M" + it.m.id,
        dimText: secStr + " " + it.grade,
        grade: it.grade,
        secStr: secStr,
        unitWtKgM: unitWtKgM,
        memberIds: [it.m.id],
        LclM: Lcl, LnetM: Lnet, dedAM: dedA, dedBM: dedB,
        dedDescA: dedDescA, dedDescB: dedDescB,
        weightKg: wNetKg, clWeightKg: wClKg, savedKg: Math.max(0, wClKg - wNetKg),
        fireAreaM2: fireA, rustAreaM2: rustA, studCount: memStuds,
        boltCount: 0, anchorCount: 0,
        secProps: { type: sp.type, h: sp.h, b: sp.b, tw: sp.tw, tf: sp.tf, A: sp.A, perimeterM: sp.perimeterM },
        rows: memRows
      };
      steelComponents.push(mcObj);
      memberCompMap[it.m.id] = mcObj;

      var secKey = catCode + "|" + it.grade + "|" + secStr;
      if (!bySectionMap[secKey]) {
        bySectionMap[secKey] = {
          cat: catCode,
          catName: catCode === "GZ" ? "钢柱" : (catCode === "GL" ? "框架主梁" : (catCode === "GCL" ? "钢次梁" : "中心支撑")),
          grade: it.grade, secStr: secStr, unitWtKgM: (sp.A / 1e6) * 7850,
          count: 0, totalClLenM: 0, totalNetLenM: 0, netWeightKg: 0, fireAreaM2: 0
        };
      }
      var bs = bySectionMap[secKey];
      bs.count++;
      bs.totalClLenM += Lcl;
      bs.totalNetLenM += Lnet;
      bs.netWeightKg += wNetKg;
      bs.fireAreaM2 += fireA;
    });

    // 2. 钢节点用钢量逐项实算 + 高强螺栓/地脚锚栓分规格精准统计（对齐 YJK & 广联达外接矩形不扣孔口径）
    var rho = 7.85e-6; // kg/mm³
    var connBreakdown = {
      beamCol:     { code: "JD", name: "梁柱栓焊刚接节点(剪切板+内隔板/加劲肋+补强板+衬板)", count: 0, weightKg: 0, boltCount: 0, singleShearCnt: 0, doubleShearCnt: 0 },
      subPin:      { code: "CJ", name: "主次梁剪切板铰接节点(单剪切板)",                     count: 0, weightKg: 0, boltCount: 0 },
      braceGusset: { code: "ZC", name: "中心支撑节点板与拼接夹板(外接矩形)",                   count: 0, weightKg: 0, boltCount: 0 },
      colBase:     { code: "ZJ", name: "钢柱柱脚节点(底板+加劲靴板+锚栓垫板)",                count: 0, weightKg: 0, anchorCount: 0, anchorSteelKg: 0 },
      colSplice:   { code: "GJ", name: "钢柱现场拼接节点(每2~3层设一道耳板/拼接板)",           count: 0, weightKg: 0, boltCount: 0 }
    };
    var hsBoltsByDia = {};    // { "M20": { total, beamCol, subPin, brace, colSplice } }
    var anchorBoltsByDia = {}; // { "M30": { count, weightKg } }
    var connPlatesAreaM2 = 0;

    var addHsBolt = function (dia, cnt, bucket, stNo) {
      if (!cnt || cnt <= 0) { return; }
      var dk = "M" + Math.round(dia);
      if (!hsBoltsByDia[dk]) { hsBoltsByDia[dk] = { dia: Math.round(dia), label: dk + " (10.9级)", total: 0, beamCol: 0, subPin: 0, brace: 0, colSplice: 0 }; }
      hsBoltsByDia[dk].total += cnt;
      if (hsBoltsByDia[dk][bucket] != null) { hsBoltsByDia[dk][bucket] += cnt; }
      if (stNo != null) { ensureStory(stNo).boltCount += cnt; }
    };

    // 2.1 梁柱栓焊刚接节点（逐柱节点，按自动阶梯优选配置实算）
    var bwCache = {};
    Object.keys(nodeRigidBeams).forEach(function (nidStr) {
      var colIt = nodeColInfo[nidStr];
      var bList = nodeRigidBeams[nidStr] || [];
      if (!colIt || !bList.length) { return; }
      var cp = colIt.sp;
      var stNo = bList[0].item.stNo;
      var stObj = ensureStory(stNo);
      var isDoubleSide = bList.length >= 3;

      // 柱内隔板/水平加劲肋按柱节点计一次（每层柱梁交汇处上下2道）
      var maxTfb = 12, maxHb = 300;
      bList.forEach(function (be) {
        if (be.item.sp.tf > maxTfb) { maxTfb = be.item.sp.tf; }
        if (be.item.sp.h > maxHb) { maxHb = be.item.sp.h; }
      });
      var stiffT = Math.max(maxTfb, 16);
      var isBoxC = cp.type === "box";
      // 箱形柱含上下2道内隔板 + 电渣焊衬条(4条/道×25×25mm)；H柱含上下4块水平加劲肋
      var innerW = Math.max(60, cp.h - 2 * cp.tf);
      var innerB = Math.max(60, cp.b - 2 * cp.tw);
      var stiffKg = isBoxC
        ? ((2 * innerW * innerB * stiffT + 2 * 4 * (innerW + innerB) * 0.5 * 25 * 25) * rho)
        : (4 * Math.max(40, (cp.b - cp.tw) / 2) * innerW * stiffT * rho);
      connBreakdown.beamCol.weightKg += stiffKg;
      stObj.connKg += stiffKg;
      stObj.totalKg += stiffKg;
      connPlatesAreaM2 += (stiffKg / (stiffT * rho)) * 2 / 1e6;

      var maxDoublerKgAtNode = 0;
      // 每根接入该柱的刚接主梁端：实算剪切板 + 衬板 + 腹板高强螺栓
      bList.forEach(function (be) {
        var bm = be.item;
        var bp = bm.sp;
        var dr = desMems[bm.m.id];
        var mEnd = Math.max(45, dr && dr.ctrl ? Math.abs(num(dr.ctrl.M, 0)) : 120);
        var vEnd = Math.max(35, dr && dr.ctrl ? Math.abs(num(dr.ctrl.V, 0)) : 80);
        var cKey = colIt.grade + "|" + cp.type + "|" + Math.round(cp.h) + "|" + Math.round(cp.tw) + "|" +
                   Math.round(bp.h) + "|" + Math.round(bp.b) + "|" + Math.round(bp.tw) + "|" + Math.round(bp.tf) + "|" +
                   Math.round(mEnd / 20) + "|" + Math.round(vEnd / 15) + "|" + (isDoubleSide ? 1 : 0);
        var bwRes = bwCache[cKey];
        if (!bwRes) {
          bwRes = autoConfigBoltWeldJoint({
            colSecType: isBoxC ? "box" : "I",
            grade: colIt.grade,
            Hc: cp.h, Bc: cp.b, twc: cp.tw, tfc: cp.tf,
            Hb: bp.h, Bb: bp.b, twb: bp.tw, tfb: bp.tf,
            M: mEnd, V: vEnd, Mb2: isDoubleSide ? mEnd * 0.75 : 0,
            seismicId: sid, isDoubleSide: isDoubleSide
          });
          bwCache[cKey] = bwRes;
        }
        var tabAndBackKg = (bwRes.steelBreakdownKg.shearTabKg || 0) + (bwRes.steelBreakdownKg.backingBarKg || 0);
        connBreakdown.beamCol.count++;
        connBreakdown.beamCol.weightKg += tabAndBackKg;
        connBreakdown.beamCol.boltCount += bwRes.nBolts;
        if (bwRes.nPlates >= 2) { connBreakdown.beamCol.doubleShearCnt++; } else { connBreakdown.beamCol.singleShearCnt++; }
        stObj.connKg += tabAndBackKg;
        stObj.totalKg += tabAndBackKg;
        connPlatesAreaM2 += (bwRes.hTab * bwRes.wTab * bwRes.nPlates * 2) / 1e6;
        addHsBolt(bwRes.boltD, bwRes.nBolts, "beamCol", stNo);
        if (bwRes.steelBreakdownKg.doublerKg > maxDoublerKgAtNode) {
          maxDoublerKgAtNode = bwRes.steelBreakdownKg.doublerKg;
        }
      });
      if (maxDoublerKgAtNode > 0) {
        connBreakdown.beamCol.weightKg += maxDoublerKgAtNode;
        stObj.connKg += maxDoublerKgAtNode;
        stObj.totalKg += maxDoublerKgAtNode;
      }
      // 记录该梁柱节点拆解明细（供人工逐项核准）
      var jdRows = [
        {
          no: 1, role: isBoxC ? "箱形柱内隔板+衬条(上下2道)" : "H型柱水平加劲肋(上下4块)",
          spec: isBoxC ? ("2×" + Math.round(innerW) + "×" + Math.round(innerB) + "×" + stiffT + "mm") : ("4×" + Math.round(Math.max(40, (cp.b - cp.tw) / 2)) + "×" + Math.round(innerW) + "×" + stiffT + "mm"),
          formula: isBoxC
            ? ("2×" + Math.round(innerW) + "×" + Math.round(innerB) + "×" + stiffT + " + 衬条25×25 → " + fx(stiffKg, 2) + " kg")
            : ("4×" + Math.round(Math.max(40, (cp.b - cp.tw) / 2)) + "×" + Math.round(innerW) + "×" + stiffT + " → " + fx(stiffKg, 2) + " kg"),
          clause: "GB 50011 §8.3 / 外接矩形不扣孔", qty: isBoxC ? 2 : 4, unitLenMm: Math.round(innerW), clLenMm: 0, dedMm: 0,
          weightKg: stiffKg, clWeightKg: stiffKg, fasteners: "一级坡口焊"
        }
      ];
      var jdTotKg = stiffKg, jdBolts = 0, jdSampleBw = null;
      bList.forEach(function (be, bIdx) {
        var bm = be.item, bp = bm.sp, dr = desMems[bm.m.id];
        var mEnd = Math.max(45, dr && dr.ctrl ? Math.abs(num(dr.ctrl.M, 0)) : 120);
        var vEnd = Math.max(35, dr && dr.ctrl ? Math.abs(num(dr.ctrl.V, 0)) : 80);
        var cKey2 = colIt.grade + "|" + cp.type + "|" + Math.round(cp.h) + "|" + Math.round(cp.tw) + "|" +
                    Math.round(bp.h) + "|" + Math.round(bp.b) + "|" + Math.round(bp.tw) + "|" + Math.round(bp.tf) + "|" +
                    Math.round(mEnd / 20) + "|" + Math.round(vEnd / 15) + "|" + (isDoubleSide ? 1 : 0);
        var bwr = bwCache[cKey2];
        if (!bwr) { return; }
        if (!jdSampleBw) { jdSampleBw = bwr; }
        var tabKg2 = bwr.steelBreakdownKg.shearTabKg || 0;
        var backKg2 = bwr.steelBreakdownKg.backingBarKg || 0;
        jdTotKg += tabKg2 + backKg2;
        jdBolts += bwr.nBolts;
        jdRows.push({
          no: jdRows.length + 1,
          role: "M" + bm.m.id + " 梁端剪切板" + (bwr.nPlates >= 2 ? "(双板双剪)" : "(单板单剪)") + "+衬板",
          spec: bwr.nPlates + "×" + Math.round(bwr.hTab) + "×" + Math.round(bwr.wTab) + "×" + bwr.tTab + "mm",
          formula: bwr.nPlates + "×" + Math.round(bwr.hTab) + "×" + Math.round(bwr.wTab) + "×" + bwr.tTab + "×7.85e-6 + 衬板" + fx(backKg2, 2) + " = " + fx(tabKg2 + backKg2, 2) + " kg",
          clause: "GB 50017 §12.3 / 四级自动优选", qty: bwr.nPlates, unitLenMm: Math.round(bwr.hTab), clLenMm: 0, dedMm: 0,
          weightKg: tabKg2 + backKg2, clWeightKg: tabKg2 + backKg2, fasteners: bwr.nBolts + "×M" + bwr.boltD + "(10.9S)"
        });
      });
      if (maxDoublerKgAtNode > 0) {
        jdTotKg += maxDoublerKgAtNode;
        jdRows.push({
          no: jdRows.length + 1, role: "节点域贴焊补强板",
          spec: "按抗剪需求实算",
          formula: "节点域腹板/壁厚不足贴焊补强板 = " + fx(maxDoublerKgAtNode, 2) + " kg",
          clause: "GB 50011 §8.2.5-2", qty: 1, unitLenMm: Math.round(maxHb), clLenMm: 0, dedMm: 0,
          weightKg: maxDoublerKgAtNode, clWeightKg: maxDoublerKgAtNode, fasteners: "周边角焊/塞焊"
        });
      }
      steelComponents.push({
        compId: "ST_JD_" + stNo + "F_N" + nidStr,
        isSteel: true, isConn: true, connMode: "bolt_weld",
        category: "steel_conn", catCode: "JD",
        storyNo: stNo, storyLabel: stNo + "F",
        code: "JD-N" + nidStr,
        dimText: (isDoubleSide ? "中柱" : "边柱") + "栓焊刚接 (" + bList.length + "梁)",
        grade: colIt.grade, secStr: formatSteelSecStr(colIt.sec),
        nodeId: Number(nidStr),
        memberIds: [colIt.m.id].concat(bList.map(function (be) { return be.item.m.id; })),
        LclM: 0, LnetM: 0, dedAM: 0, dedBM: 0,
        weightKg: jdTotKg, clWeightKg: jdTotKg, savedKg: 0,
        fireAreaM2: 0, rustAreaM2: 0, studCount: 0,
        boltCount: jdBolts, anchorCount: 0,
        bwRes: jdSampleBw,
        rows: jdRows
      });
    });

    // 2.2 主次梁铰接节点（每根次梁 2 端：剪切连接板 + 主梁腹板对应处竖向加劲肋）
    steelItems.filter(function (it) { return it.isSub; }).forEach(function (sb) {
      var dr = desMems[sb.m.id];
      var V = Math.max(30, dr && dr.ctrl ? Math.abs(num(dr.ctrl.V, 0)) : 55);
      var hwS = Math.max(100, sb.sp.h - 2 * sb.sp.tf - 30);
      var minR = sb.sp.h >= 300 ? 3 : 2;
      var maxR = Math.max(minR, Math.floor((hwS - 70) / 65) + 1);
      var nRows = clamp(Math.ceil(V / 40), minR, maxR);
      var tPl = Math.max(10, Math.ceil((sb.sp.tw + 2) / 2) * 2);
      var hPl = (nRows - 1) * 65 + 80;
      var wPl = 110;
      var tabKg = hPl * wPl * tPl * rho;
      // 主梁腹板处竖向连接加劲肋（单侧，按连接主梁腹板高度与半翼缘宽计）
      var mbRef = nodeMainBeamInfo[sb.m.a] || nodeMainBeamInfo[sb.m.b];
      var mbH = mbRef ? Math.max(200, mbRef.sp.h - 2 * mbRef.sp.tf) : Math.max(280, sb.sp.h + 100);
      var mbHalfB = mbRef ? Math.max(60, (mbRef.sp.b - mbRef.sp.tw) / 2) : 95;
      var mbStiffKg = mbH * mbHalfB * 10 * rho;
      var twoEndsKg = 2 * (tabKg + mbStiffKg);
      var stObj = ensureStory(sb.stNo);
      connBreakdown.subPin.count += 2;
      connBreakdown.subPin.weightKg += twoEndsKg;
      connBreakdown.subPin.boltCount += 2 * nRows;
      stObj.connKg += twoEndsKg;
      stObj.totalKg += twoEndsKg;
      connPlatesAreaM2 += (2 * (hPl * wPl + mbH * mbHalfB) * 2) / 1e6;
      addHsBolt(20, 2 * nRows, "subPin", sb.stNo);
      steelComponents.push({
        compId: "ST_CJ_M" + sb.m.id,
        isSteel: true, isConn: true, connMode: "sub_pin",
        category: "steel_conn", catCode: "CJ",
        storyNo: sb.stNo, storyLabel: sb.stNo + "F",
        code: "CJ-M" + sb.m.id,
        dimText: "次梁两端铰接 (2端)",
        grade: sb.grade, secStr: formatSteelSecStr(sb.sec),
        memberIds: [sb.m.id],
        LclM: 0, LnetM: 0, dedAM: 0, dedBM: 0,
        weightKg: twoEndsKg, clWeightKg: twoEndsKg, savedKg: 0,
        fireAreaM2: 0, rustAreaM2: 0, studCount: 0,
        boltCount: 2 * nRows, anchorCount: 0,
        rows: [
          {
            no: 1, role: "单剪连接板(两端共2块)",
            spec: "2×" + hPl + "×" + wPl + "×" + tPl + "mm",
            formula: "2 × " + hPl + " × " + wPl + " × " + tPl + " × 7.85e-6 = " + fx(2 * tabKg, 2) + " kg",
            clause: "GB 50017 §11.4.2 / 外接矩形", qty: 2, unitLenMm: hPl, clLenMm: 0, dedMm: 0,
            weightKg: 2 * tabKg, clWeightKg: 2 * tabKg, fasteners: (2 * nRows) + "×M20(10.9S)"
          },
          {
            no: 2, role: "主梁腹板竖向连接加劲肋(2处)",
            spec: "2×" + Math.round(mbH) + "×" + Math.round(mbHalfB) + "×10mm",
            formula: "2 × " + Math.round(mbH) + " × " + Math.round(mbHalfB) + " × 10 × 7.85e-6 = " + fx(2 * mbStiffKg, 2) + " kg",
            clause: "GB 50017 §6.3.2 集中荷载处加劲肋", qty: 2, unitLenMm: Math.round(mbH), clLenMm: 0, dedMm: 0,
            weightKg: 2 * mbStiffKg, clWeightKg: 2 * mbStiffKg, fasteners: "双面角焊 hf=6"
          }
        ]
      });
    });

    // 2.3 中心支撑节点板与拼接板（每根支撑 2 端，按抗震等强连接与外接矩形计重）
    steelItems.filter(function (it) { return it.kind === "brace"; }).forEach(function (br) {
      var dr = desMems[br.m.id];
      var matBr = steelGradeObj(br.grade);
      var Ncap = (br.sp.A * matBr.fy) / 1000 * 0.45; // 抗震承载力包络（受压屈曲承载力约 0.45~0.6 Ny）
      var N = Math.max(220, Ncap, dr && dr.ctrl ? Math.abs(num(dr.ctrl.N, 0)) : 320);
      var bDia = N > 900 ? 24 : (N > 500 ? 22 : 20);
      var nPerEnd = clamp(Math.ceil(N / (0.9 * 2 * 0.45 * (BOLT_109_P[bDia] || 155) / 0.75)) * 2, 6, 16);
      var gT = Math.max(14, Math.ceil((br.sp.tf + 4) / 2) * 2);
      var gL = Math.max(460, br.sp.h + 260);
      var gW = Math.max(380, br.sp.b + 180);
      // 每端 1 块节点板 + 2 块拼接夹板 + 2 块节点板边加劲肋
      var oneEndKg = (gL * gW * gT + 2 * 320 * Math.max(160, br.sp.h * 0.75) * Math.max(12, gT - 2) + 2 * 220 * 100 * 12) * rho;
      var twoEndsKg = 2 * oneEndKg;
      var stObj = ensureStory(br.stNo);
      connBreakdown.braceGusset.count += 2;
      connBreakdown.braceGusset.weightKg += twoEndsKg;
      connBreakdown.braceGusset.boltCount += 2 * nPerEnd;
      stObj.connKg += twoEndsKg;
      stObj.totalKg += twoEndsKg;
      connPlatesAreaM2 += (2 * gL * gW * 2) / 1e6;
      addHsBolt(bDia, 2 * nPerEnd, "brace", br.stNo);
      steelComponents.push({
        compId: "ST_ZC_M" + br.m.id,
        isSteel: true, isConn: true, connMode: "brace_gusset",
        category: "steel_conn", catCode: "ZC",
        storyNo: br.stNo, storyLabel: br.stNo + "F",
        code: "ZC-M" + br.m.id,
        dimText: "支撑节点板+夹板 (2端)",
        grade: br.grade, secStr: formatSteelSecStr(br.sec),
        memberIds: [br.m.id],
        LclM: 0, LnetM: 0, dedAM: 0, dedBM: 0,
        weightKg: twoEndsKg, clWeightKg: twoEndsKg, savedKg: 0,
        fireAreaM2: 0, rustAreaM2: 0, studCount: 0,
        boltCount: 2 * nPerEnd, anchorCount: 0,
        rows: [
          {
            no: 1, role: "支撑端节点板+双面拼接夹板+边肋(2端)",
            spec: "2×" + Math.round(gL) + "×" + Math.round(gW) + "×" + gT + "mm",
            formula: "节点板+2夹板+2边肋 × 2端 = " + fx(twoEndsKg, 2) + " kg",
            clause: "GB 50011 §8.2.6 / 外接矩形", qty: 2, unitLenMm: Math.round(gL), clLenMm: 0, dedMm: 0,
            weightKg: twoEndsKg, clWeightKg: twoEndsKg, fasteners: (2 * nPerEnd) + "×M" + bDia + "(双剪)"
          }
        ]
      });
    });

    // 2.4 钢柱柱脚节点（底层每根柱）
    var isPinBase = !!(args.overallCfg && args.overallCfg.steelSupport === "pin");
    steelItems.filter(function (it) {
      if (it.kind !== "col" || !it.nA || !it.nB) { return false; }
      return Math.min(num(it.nA.z, 0), num(it.nB.z, 0)) <= minZAll + 0.15;
    }).forEach(function (col) {
      var cp = col.sp;
      var Lp = Math.round(cp.h + (isPinBase ? 180 : 260));
      var Bp = Math.round(cp.b + (isPinBase ? 180 : 260));
      var tp = isPinBase ? 22 : Math.max(28, Math.ceil((cp.tf * 1.8) / 2) * 2);
      var basePlateKg = Lp * Bp * tp * rho;
      var nRibs = isPinBase ? 4 : 8;
      var ribsKg = nRibs * 160 * 240 * 14 * rho; // 加劲靴板/肋板外接矩形
      var ancD = isPinBase ? 24 : (cp.h >= 450 ? 36 : 30);
      var ancN = isPinBase ? 4 : 8;
      var washerKg = ancN * 80 * 80 * 14 * rho;
      var shearKeyKg = isPinBase ? 0 : 6.5; // 刚接柱脚底面抗剪键 (H150×150×7×10×200mm)
      var oneBaseKg = basePlateKg + ribsKg + washerKg + shearKeyKg;
      // 锚栓本体钢材重量：按 25d 埋深 + 150mm 露头长度计
      var ancLenMm = 25 * ancD + 150;
      var ancSteelKg = ancN * (Math.PI * ancD * ancD / 4) * ancLenMm * rho;

      var stObj = ensureStory(1);
      connBreakdown.colBase.count++;
      connBreakdown.colBase.weightKg += oneBaseKg;
      connBreakdown.colBase.anchorCount += ancN;
      connBreakdown.colBase.anchorSteelKg += ancSteelKg;
      stObj.connKg += oneBaseKg;
      stObj.totalKg += oneBaseKg;
      connPlatesAreaM2 += ((Lp * Bp + nRibs * 160 * 240) * 2) / 1e6;

      var ak = "M" + ancD;
      if (!anchorBoltsByDia[ak]) { anchorBoltsByDia[ak] = { dia: ancD, label: ak + " 地脚锚栓(Q355B/8.8级)", count: 0, weightKg: 0 }; }
      anchorBoltsByDia[ak].count += ancN;
      anchorBoltsByDia[ak].weightKg += ancSteelKg;
      steelComponents.push({
        compId: "ST_ZJ_M" + col.m.id,
        isSteel: true, isConn: true, connMode: "col_base",
        category: "steel_conn", catCode: "ZJ",
        storyNo: 1, storyLabel: "1F",
        code: "ZJ-M" + col.m.id,
        dimText: (isPinBase ? "铰接" : "刚接") + "柱脚 " + Lp + "×" + Bp + "×" + tp,
        grade: col.grade, secStr: formatSteelSecStr(col.sec),
        memberIds: [col.m.id],
        LclM: 0, LnetM: 0, dedAM: 0, dedBM: 0,
        weightKg: oneBaseKg, clWeightKg: oneBaseKg, savedKg: 0,
        fireAreaM2: 0, rustAreaM2: 0, studCount: 0,
        boltCount: 0, anchorCount: ancN,
        rows: [
          {
            no: 1, role: "柱脚底板",
            spec: Lp + "×" + Bp + "×" + tp + "mm",
            formula: Lp + " × " + Bp + " × " + tp + " × 7.85e-6 = " + fx(basePlateKg, 2) + " kg",
            clause: "GB 50017 §12.7 / 外接矩形", qty: 1, unitLenMm: Lp, clLenMm: 0, dedMm: 0,
            weightKg: basePlateKg, clWeightKg: basePlateKg, fasteners: "—"
          },
          {
            no: 2, role: "加劲靴板/肋板 + 垫板 + 抗剪键",
            spec: nRibs + "块肋板 + " + ancN + "垫板",
            formula: "靴板" + fx(ribsKg, 1) + " + 垫板" + fx(washerKg, 1) + " + 抗剪键" + fx(shearKeyKg, 1) + " = " + fx(ribsKg + washerKg + shearKeyKg, 2) + " kg",
            clause: "GB 50017 §12.7 / 01SG519", qty: nRibs, unitLenMm: 240, clLenMm: 0, dedMm: 0,
            weightKg: ribsKg + washerKg + shearKeyKg, clWeightKg: ribsKg + washerKg + shearKeyKg, fasteners: "—"
          },
          {
            no: 3, role: "地脚锚栓（单列统计，不重复计板重）",
            spec: ancN + "×M" + ancD + " L=" + ancLenMm + "mm",
            formula: ancN + " × π×" + ancD + "²/4 × (25d+150=" + ancLenMm + ") × 7.85e-6 = " + fx(ancSteelKg, 2) + " kg",
            clause: "GB/T 50854-2024 锚栓单独列项", qty: ancN, unitLenMm: ancLenMm, clLenMm: 0, dedMm: 0,
            weightKg: 0, clWeightKg: 0, fasteners: "锚栓×" + ancN + "(" + fx(ancSteelKg, 1) + "kg)"
          }
        ]
      });
    });

    // 2.5 钢柱现场拼接节点（≥3层时每2层设一道拼接，按 01SG519 计入四面拼接/耳板+内衬圈+高强螺栓）
    if (nStories >= 3) {
      steelItems.filter(function (it) { return it.kind === "col" && it.stNo >= 3 && (it.stNo % 2 === 1); }).forEach(function (col) {
        var cp = col.sp;
        var isBoxC = cp.type === "box";
        var tSp = Math.max(14, Math.ceil((cp.tf * 0.8) / 2) * 2);
        // 箱形柱：4面安装连接板(320×200×tSp) + 坡口全熔透内衬钢圈(周长×60×8)；H型柱：双面翼缘拼接板+腹板双面拼接板
        var spPlateKg = isBoxC
          ? ((4 * 320 * Math.min(220, cp.h * 0.55) * tSp + 2 * (cp.h + cp.b - 4 * cp.tf) * 60 * 8) * rho)
          : ((4 * 420 * cp.b * Math.max(12, Math.ceil(cp.tf * 0.65)) + 2 * 340 * Math.max(180, cp.h - 2 * cp.tf - 40) * Math.max(10, cp.tw)) * rho);
        var spBolts = isBoxC ? 16 : 24;
        var spDia = cp.h >= 450 ? 22 : 20;
        var stObj = ensureStory(col.stNo);
        connBreakdown.colSplice.count++;
        connBreakdown.colSplice.weightKg += spPlateKg;
        connBreakdown.colSplice.boltCount += spBolts;
        stObj.connKg += spPlateKg;
        stObj.totalKg += spPlateKg;
        connPlatesAreaM2 += (spPlateKg / (tSp * rho)) * 2 / 1e6;
        addHsBolt(spDia, spBolts, "colSplice", col.stNo);
        steelComponents.push({
          compId: "ST_GJ_M" + col.m.id,
          isSteel: true, isConn: true, connMode: "col_splice",
          category: "steel_conn", catCode: "GJ",
          storyNo: col.stNo, storyLabel: col.stNo + "F",
          code: "GJ-M" + col.m.id,
          dimText: (isBoxC ? "箱柱" : "H柱") + "现场拼接 (" + spBolts + "×M" + spDia + ")",
          grade: col.grade, secStr: formatSteelSecStr(col.sec),
          memberIds: [col.m.id],
          LclM: 0, LnetM: 0, dedAM: 0, dedBM: 0,
          weightKg: spPlateKg, clWeightKg: spPlateKg, savedKg: 0,
          fireAreaM2: 0, rustAreaM2: 0, studCount: 0,
          boltCount: spBolts, anchorCount: 0,
          rows: [
            {
              no: 1, role: isBoxC ? "4面安装耳板+坡口内衬钢圈" : "双面翼缘/腹板拼接板",
              spec: isBoxC ? ("4×320×" + Math.round(Math.min(220, cp.h * 0.55)) + "×" + tSp + "mm") : ("t=" + tSp + "mm"),
              formula: "按 01SG519 外接矩形实算 = " + fx(spPlateKg, 2) + " kg",
              clause: "01SG519 / GB/T 50854-2024", qty: isBoxC ? 4 : 6, unitLenMm: isBoxC ? 320 : 420, clLenMm: 0, dedMm: 0,
              weightKg: spPlateKg, clWeightKg: spPlateKg, fasteners: spBolts + "×M" + spDia + "(10.9S)"
            }
          ]
        });
      });
    }

    // 2.6 主梁腹板竖向构造加劲肋 (GB 50017 §6.3.2，跨中约每 2.5m 设一对，计入节点/加劲肋项) + 顶层柱顶封口板
    steelItems.filter(function (it) { return it.kind === "beam" && !it.isSub; }).forEach(function (bm) {
      var bp = bm.sp;
      var nPairs = Math.max(1, Math.floor(bm.Lnet / 2.5) - 1);
      var stiffH = Math.max(160, bp.h - 2 * bp.tf);
      var stiffW = Math.max(55, (bp.b - bp.tw) / 2);
      var stiffT = Math.max(8, Math.ceil((bp.tw) / 2) * 2);
      var bmStiffKg = nPairs * 2 * stiffH * stiffW * stiffT * rho;
      var stObj = ensureStory(bm.stNo);
      connBreakdown.beamCol.weightKg += bmStiffKg;
      stObj.connKg += bmStiffKg;
      stObj.totalKg += bmStiffKg;
      connPlatesAreaM2 += (nPairs * 2 * stiffH * stiffW * 2) / 1e6;
    });
    steelItems.filter(function (it) { return it.kind === "col" && it.stNo === nStories; }).forEach(function (col) {
      var cp = col.sp;
      var capKg = (cp.h + 20) * (cp.b + 20) * Math.max(16, cp.tf) * rho;
      var stObj = ensureStory(col.stNo);
      connBreakdown.colSplice.weightKg += capKg;
      stObj.connKg += capKg;
      stObj.totalKg += capKg;
      connPlatesAreaM2 += ((cp.h + 20) * (cp.b + 20) * 2) / 1e6;
    });

    antiRustAreaM2 += connPlatesAreaM2;

    // 3. 统计楼板建筑面积与楼承板净投影面积 (m²)
    var floorAreaM2 = 0;
    ((model && model.areas) || []).forEach(function (a) {
      if (!a || (a.role === "wall" || a.isWall)) { return; }
      var pts = (a.nodes || []).map(function (id) { return nodesMap[id]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var s = 0;
      for (var i = 0; i < pts.length; i++) {
        var p1 = pts[i], p2 = pts[(i + 1) % pts.length];
        s += (p1.x || 0) * (p2.y || 0) - (p2.x || 0) * (p1.y || 0);
      }
      floorAreaM2 += Math.abs(0.5 * s);
    });
    if (floorAreaM2 <= 1 && args && num(args.floorAreaM2, 0) > 1) {
      floorAreaM2 = num(args.floorAreaM2, 0);
    }
    if (floorAreaM2 <= 1 && model && Array.isArray(model.nodes) && model.nodes.length >= 4) {
      var zLevels = {};
      model.nodes.forEach(function (nd) {
        var zKey = Math.round((nd.z || 0) * 10) / 10;
        if (zKey <= minZAll + 0.1) { return; }
        if (!zLevels[zKey]) {
          zLevels[zKey] = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, count: 0 };
        }
        var lv = zLevels[zKey];
        var x = nd.x || 0, y = nd.y || 0;
        if (x < lv.minX) lv.minX = x;
        if (x > lv.maxX) lv.maxX = x;
        if (y < lv.minY) lv.minY = y;
        if (y > lv.maxY) lv.maxY = y;
        lv.count++;
      });
      Object.keys(zLevels).forEach(function (zk) {
        var lv = zLevels[zk];
        if (lv.count >= 4 && lv.maxX > lv.minX && lv.maxY > lv.minY) {
          floorAreaM2 += (lv.maxX - lv.minX) * (lv.maxY - lv.minY);
        }
      });
    }
    var totalColFootprintM2 = Object.keys(colFootprintM2PerStory).reduce(function (s, k) { return s + colFootprintM2PerStory[k]; }, 0);
    var deckAreaM2 = Math.max(0, floorAreaM2 - totalColFootprintM2); // 广联达规则：楼承板扣柱截面

    // 4. 汇总吨位、节点实算占比与分部分项估算造价
    var netSteelKg = byKind.col + byKind.mainBeam + byKind.subBeam + byKind.brace;
    var centerlineSteelKg = byKindCenterline.col + byKindCenterline.mainBeam + byKindCenterline.subBeam + byKindCenterline.brace;
    var deductionSavedKg = Math.max(0, centerlineSteelKg - netSteelKg);
    var connActualKg = connBreakdown.beamCol.weightKg + connBreakdown.subPin.weightKg +
                       connBreakdown.braceGusset.weightKg + connBreakdown.colBase.weightKg +
                       connBreakdown.colSplice.weightKg;
    var actualConnFactor = netSteelKg > 1 ? (connActualKg / netSteelKg) : 0;
    var grossSteelKg = netSteelKg + connActualKg;
    var grossSteelTon = grossSteelKg / 1000;
    var kgPerM2 = floorAreaM2 > 1 ? (grossSteelKg / floorAreaM2) : 0;

    var hsBoltList = Object.keys(hsBoltsByDia).map(function (k) { return hsBoltsByDia[k]; }).sort(function (a, b) { return a.dia - b.dia; });
    var hsBoltsTotal = hsBoltList.reduce(function (s, r) { return s + r.total; }, 0);
    var anchorBoltList = Object.keys(anchorBoltsByDia).map(function (k) { return anchorBoltsByDia[k]; }).sort(function (a, b) { return a.dia - b.dia; });
    var anchorBoltsTotal = anchorBoltList.reduce(function (s, r) { return s + r.count; }, 0);
    var anchorSteelKgTotal = anchorBoltList.reduce(function (s, r) { return s + r.weightKg; }, 0);

    var costCol = (byKind.col / 1000) * prices.steelColTon;
    var costBeam = ((byKind.mainBeam + byKind.subBeam) / 1000) * prices.steelBeamTon;
    var costBrace = (byKind.brace / 1000) * prices.steelBraceTon;
    var costConn = (connActualKg / 1000) * prices.steelConnTon;
    var costSteel = costCol + costBeam + costBrace + costConn;
    var costBolts = hsBoltsTotal * 1.02 * prices.hsBoltSet + anchorBoltsTotal * prices.anchorBoltSet;
    var costDeck = deckAreaM2 * prices.deckM2;
    var costStud = studCount * prices.studEach;
    var costFire = fireAreaM2 * prices.firePaintM2;
    var costAntiRust = antiRustAreaM2 * prices.antiRustM2;
    var totalCost = costSteel + costBolts + costDeck + costStud + costFire + costAntiRust;

    var storyList = Object.keys(byStory).map(function (k) { return byStory[k]; })
      .sort(function (a, b) { return a.storyNo - b.storyNo; });
    var avgStoryArea = storyList.length > 0 ? (floorAreaM2 / storyList.length) : 0;
    storyList.forEach(function (st) {
      st.areaM2 = avgStoryArea;
      st.kgPerM2 = avgStoryArea > 1 ? (st.totalKg / avgStoryArea) : 0;
    });

    var bySection = Object.keys(bySectionMap).map(function (k) { return bySectionMap[k]; })
      .sort(function (a, b) {
        var ord = { GZ: 1, GL: 2, GCL: 3, ZC: 4 };
        return (ord[a.cat] || 9) - (ord[b.cat] || 9) || b.netWeightKg - a.netWeightKg;
      });

    return {
      hasSteel: steelCount > 0,
      steelCount: steelCount,
      byKindKg: byKind,
      byKindCenterlineKg: byKindCenterline,
      deductionSavedKg: deductionSavedKg,
      netSteelTon: netSteelKg / 1000,
      centerlineSteelTon: centerlineSteelKg / 1000,
      connFactor: actualConnFactor,
      connAllowanceTon: connActualKg / 1000,
      connActualKg: connActualKg,
      connBreakdown: connBreakdown,
      grossSteelTon: grossSteelTon,
      floorAreaM2: floorAreaM2,
      kgPerM2: kgPerM2,
      deckAreaM2: deckAreaM2,
      deckConcM3: Number((function () {
        var meta = (args.yjkModel && args.yjkModel.steelMultiMeta) || (args.overallCfg) || {};
        var slabSys = meta.slabSystem || "composite_deck";
        var slabT = 0.12;
        if (args.yjkModel && args.yjkModel.stdFloors && args.yjkModel.stdFloors[0] && args.yjkModel.stdFloors[0].slabs && args.yjkModel.stdFloors[0].slabs[0]) {
          slabT = num(args.yjkModel.stdFloors[0].slabs[0].t, 0.12);
        }
        // GB/T 50854-2024：钢筋桁架楼承板按全厚计混凝土，压型钢板组合楼板扣除波谷按 0.85*t 计有效厚度
        var effFactor = (slabSys === "composite_deck" || slabSys === "profiled_deck") ? 0.85 : 1.0;
        return deckAreaM2 * slabT * effFactor;
      })().toFixed(2)),
      deckSlabRebarKg: Number((function () {
        var meta = (args.yjkModel && args.yjkModel.steelMultiMeta) || (args.overallCfg) || {};
        var slabSys = meta.slabSystem || "composite_deck";
        // 附加支座负筋与构造分布筋：钢筋桁架楼承板约 4.5 kg/m²，压型钢板组合楼板约 7.5 kg/m²，普通现浇板约 11 kg/m²
        var kgPerM2 = slabSys === "truss_deck" ? 4.5 : (slabSys === "cast_slab" ? 11.0 : 7.5);
        return deckAreaM2 * kgPerM2;
      })().toFixed(1)),
      studCount: studCount,
      fireAreaM2: fireAreaM2,
      antiRustAreaM2: antiRustAreaM2,
      bolts: {
        hsTotal: hsBoltsTotal,
        hsWithLoss: Math.ceil(hsBoltsTotal * 1.02),
        hsByDia: hsBoltList,
        anchorTotal: anchorBoltsTotal,
        anchorSteelKg: anchorSteelKgTotal,
        anchorByDia: anchorBoltList
      },
      bySection: bySection,
      storyList: storyList,
      steelComponents: steelComponents,
      rulesMeta: {
        standard: "GB/T 50854-2024 / YJK-Steel / 广联达 GJG",
        densityKgM3: 7850,
        colRule: "钢柱按全高通算，不扣减梁柱节点重叠",
        beamRule: "主梁扣两端柱半宽(柱外皮净跨)，次梁扣主梁腹板+10mm间隙",
        braceRule: "支撑扣两端节点区与节点板重叠净长",
        plateRule: "节点板/加劲肋/柱脚靴板按最大外接矩形计重，不扣螺栓孔与过焊孔，不另加焊缝重",
        fireRule: "防火涂料按外露展开面积计(钢梁顶面贴楼承板处扣除上翼缘宽 Bb)"
      },
      cost: {
        col: costCol, beam: costBeam, brace: costBrace, conn: costConn,
        steel: costSteel, bolts: costBolts, deck: costDeck, stud: costStud,
        fire: costFire, antiRust: costAntiRust,
        total: totalCost, perM2: floorAreaM2 > 1 ? (totalCost / floorAreaM2) : 0
      }
    };
  }

  /* ==================== 7. 多高层钢结构专项数检规则 (ST-*) ==================== */

  function runSteelMultiModelChecks(model, ctx) {
    ctx = ctx || {};
    var findings = [];
    if (!model || !Array.isArray(model.members)) { return findings; }
    var memMat = ctx.memMat || {};
    var memSec = ctx.memSec || {};
    var memReleases = ctx.memReleases || {};
    var areaMat = ctx.areaMat || {};
    var cfg = ctx.overallCfg || {};

    var steelMems = model.members.filter(function (m) {
      return isSteelLabel(memMat[m.id] && memMat[m.id].label);
    });
    if (!steelMems.length) { return findings; }

    var nodesMap = {};
    (model.nodes || []).forEach(function (n) { nodesMap[n.id] = n; });
    var zs = (model.nodes || []).map(function (n) { return num(n.z, 0); });
    var maxZ = zs.length ? Math.max.apply(null, zs) : 0;
    var minZ = zs.length ? Math.min.apply(null, zs) : 0;
    var totalH = Math.max(0, maxZ - minZ);
    var xs = (model.nodes || []).map(function (n) { return num(n.x, 0); });
    var ys = (model.nodes || []).map(function (n) { return num(n.y, 0); });
    var minB = Math.max(1, Math.min(Math.max.apply(null, xs) - Math.min.apply(null, xs), Math.max.apply(null, ys) - Math.min.apply(null, ys)));

    // ST-MAT-01: 楼板误设为钢材自重核查
    var steelSlabs = (model.areas || []).filter(function (a) {
      if (!a || a.role === "wall" || a.isWall) { return false; }
      var am = areaMat[a.id] || a.mat;
      return am && isSteelLabel(am.label);
    });
    if (steelSlabs.length) {
      findings.push({
        code: "ST-MAT-01", severity: "error", category: "prop",
        title: "楼板材料误设为钢材（自重偏大 ~3.1 倍）",
        detail: "检测到 " + steelSlabs.length + " 块楼板材料为钢材（γ=78.5 kN/m³），多高层钢结构楼板应设为混凝土/组合楼板（如 C30）。",
        ids: steelSlabs.map(function (a) { return a.id; })
      });
    }

    // ST-SYS-01: 纯钢框架高宽比 / 高度预警
    var braceMems = steelMems.filter(function (m) { return m.designKind === "brace" || m.type === "brace"; });
    if (!braceMems.length && totalH > 30 && (totalH / minB) > 4.0) {
      findings.push({
        code: "ST-SYS-01", severity: "warning", category: "code",
        title: "纯钢框架高宽比偏大（建议改为钢框架-中心支撑）",
        detail: "建筑总高 " + fx(totalH, 1) + "m，高宽比 H/B=" + fx(totalH / minB, 2) + " > 4.0，纯钢框架抗侧刚度偏柔，建议增设中心支撑形成钢框撑体系。",
        ids: []
      });
    }

    // ST-BR-01: 中心支撑未设两端铰接释放提示
    var rigidBraces = braceMems.filter(function (m) {
      var rel = memReleases[m.id] || {};
      return !rel.startM || !rel.endM;
    });
    if (rigidBraces.length) {
      findings.push({
        code: "ST-BR-01", severity: "warning", category: "bc",
        title: "钢支撑未设两端铰接释放",
        detail: "共 " + rigidBraces.length + " 根支撑未勾选两端弯矩释放，建议对中心支撑设两端铰接以符合轴心拉压受力假定。",
        ids: rigidBraces.map(function (m) { return m.id; })
      });
    }

    // ST-SEC-01: 钢柱/主梁板厚偏薄预警 (JGJ 99 常规抗震柱壁厚/翼缘厚 >= 8mm)
    var thinCols = steelMems.filter(function (m) {
      if (m.designKind !== "col") { return false; }
      var s = memSec[m.id];
      return s && ((s.tw && s.tw < 0.008) || (s.t && s.t < 0.008));
    });
    if (thinCols.length) {
      findings.push({
        code: "ST-SEC-01", severity: "warning", category: "prop",
        title: "钢柱腹板/管壁厚度偏薄 (<8mm)",
        detail: "共 " + thinCols.length + " 根钢柱板厚小于 8mm，多高层钢结构柱腹板/壁厚不宜过薄以防局部失稳与焊接变形。",
        ids: thinCols.map(function (m) { return m.id; })
      });
    }

    // ST-DAMP-01: 阻尼比与高度不匹配提示 (GB 50011 §8.2.2)
    if (totalH > 5) {
      var rec = recommendedSteelDamping(totalH);
      var curZ = num(cfg.dampingRatio, 0.04);
      if (Math.abs(curZ - rec.zeta) > 0.008) {
        findings.push({
          code: "ST-DAMP-01", severity: "info", category: "code",
          title: "多高层钢结构阻尼比与总高度建议值不一致",
          detail: "结构总高 " + fx(totalH, 1) + "m（" + rec.band + "），GB 50011 §8.2.2 建议多遇地震阻尼比取 " + rec.zeta + "（当前为 " + fx(curZ, 3) + "）。",
          ids: []
        });
      }
    }

    // ST-CONN-01: 梁柱连接构造说明（栓焊刚接）
    findings.push({
      code: "ST-CONN-01", severity: "info", category: "code",
      title: "梁柱刚接节点采用栓焊混合连接（非端板/法兰）",
      detail: "多高层钢框架主梁-柱刚接节点按 GB 50011 §8.2.8 采用翼缘全熔透一级对接焊缝 + 腹板高强螺栓剪切板连接，并同步校核柱节点域抗剪与水平加劲肋/内隔板。",
      ids: []
    });

    return findings;
  }

  /* ==================== 8. 报告与计算书输出 (HTML / Markdown) ==================== */

  function renderSteelMultiReportHTML(sm, takeoff, extras) {
    if (!sm || !sm.enabled) { return ""; }
    var h = [];
    h.push('<div class="or-sec" id="or-steel-multi"><h3>多高层钢结构专项抗震与工程量汇总 (GB 50017 / GB 50011 / JGJ 99)</h3>');

    if (extras && extras.isSteelSys) {
      h.push('<p style="font-size:12px;color:#475569">结构总高 <b>' + fx(extras.totalHeightM, 1) + ' m</b> · 推荐阻尼比 <b>' + extras.dampingRec.zeta +
        '</b>（' + extras.dampingRec.band + '，' + extras.dampingRec.clause + '）· 弹性层间位移角限值 <b>1/' + extras.driftElasticLimDen +
        '</b>（罕遇弹塑性 1/' + extras.driftPlasticLimDen + '）· 梁柱节点形式：<b>栓焊混合刚接</b>（非端板/法兰）。</p>');
    }

    // 1. 强柱弱梁 & 节点域 & 支撑 & 挠度 指标卡
    h.push('<table class="or-tbl"><thead><tr><th>专项验算项</th><th>规范条文</th><th>校核总数</th><th>超限数</th><th>最大应力/需求比</th><th>结论</th></tr></thead><tbody>');
    h.push('<tr><td>钢框架强柱弱梁</td><td>GB 50011 §8.2.5-1</td><td>' + sm.scwb.total + '</td><td>' + sm.scwb.failed + '</td><td>' + fx(sm.scwb.maxRatio, 3) + '</td><td>' + (sm.scwb.failed === 0 ? "✓ 满足" : "✗ 超限") + '</td></tr>');
    h.push('<tr><td>钢柱节点域抗剪</td><td>GB 50011 §8.2.5-2</td><td>' + sm.panelZones.total + '</td><td>' + sm.panelZones.failed + '</td><td>' + fx(sm.panelZones.maxEta, 3) + '</td><td>' + (sm.panelZones.failed === 0 ? "✓ 满足" : ("需贴焊补强 " + sm.panelZones.needDoubler + " 处")) + '</td></tr>');
    if (sm.braces.total > 0) {
      h.push('<tr><td>中心支撑抗震验算</td><td>GB 50011 §8.2.6</td><td>' + sm.braces.total + '</td><td>' + sm.braces.failed + '</td><td>' + fx(sm.braces.maxEta, 3) + '</td><td>' + (sm.braces.failed === 0 ? "✓ 满足" : "✗ 超限") + '</td></tr>');
    }
    h.push('<tr><td>钢梁挠度验算 (SLS)</td><td>GB 50017 附录B</td><td>' + sm.deflections.total + '</td><td>' + sm.deflections.failed + '</td><td>' + fx(sm.deflections.maxRatio, 3) + '</td><td>' + (sm.deflections.failed === 0 ? "✓ 满足" : "✗ 超限") + '</td></tr>');
    if (sm.boltWeldSummary) {
      var bw = sm.boltWeldSummary;
      h.push('<tr><td>最不利梁柱栓焊刚接节点</td><td>GB 50011 §8.2.8</td><td>' + bw.checks.length + ' 项</td><td>' + bw.failCount + '</td><td>' + fx(bw.maxEta, 3) + '</td><td>' + (bw.ok ? "✓ 满足" : "✗ 需加强") + '</td></tr>');
    }
    h.push('</tbody></table>');

    // 1b. 嵌入最不利梁柱栓焊刚接节点 SVG 详图
    if (sm.boltWeldSummary) {
      h.push('<h4>最不利梁柱栓焊刚接节点详图（' + esc(sm.boltWeldSummary.connTitle || "") + '）</h4>');
      h.push('<div style="display:flex;gap:14px;flex-wrap:wrap;align-items:flex-start;margin:8px 0">');
      h.push('<div style="flex:1;min-width:300px">' + renderBoltWeldSVG(sm.boltWeldSummary) + '</div>');
      h.push('<div style="flex:1;min-width:260px"><table class="or-tbl"><thead><tr><th>验算项目</th><th>规范</th><th>计算值</th><th>限值</th><th>η</th></tr></thead><tbody>');
      (sm.boltWeldSummary.checks || []).forEach(function (ck) {
        h.push('<tr><td>' + esc(ck.name) + '</td><td>' + esc(ck.clause) + '</td><td>' + esc(ck.val) + '</td><td>' + esc(ck.lim) + '</td><td>' + fx(ck.eta, 2) + (ck.ok ? ' ✓' : ' ✗') + '</td></tr>');
      });
      h.push('</tbody></table></div></div>');
    }

    // 2. 钢框撑 0.25V0 剪力调整表
    if (extras && extras.v25Adjustment && extras.v25Adjustment.enabled && extras.v25Adjustment.rows.length) {
      h.push('<h4>钢框撑二道防线 0.25V0 地震剪力调整（' + extras.v25Adjustment.clause + '）</h4>');
      h.push('<table class="or-tbl"><thead><tr><th>楼层</th><th>层总剪力 V0 (kN)</th><th>框架剪力 Vf (kN)</th><th>框架占比</th><th>目标 Vf,req (kN)</th><th>放大系数</th></tr></thead><tbody>');
      extras.v25Adjustment.rows.forEach(function (r) {
        h.push('<tr><td>' + esc(r.name) + '</td><td>' + fx(r.Vtotal, 1) + '</td><td>' + fx(r.Vframe, 1) + '</td><td>' + fx(r.frameSharePct, 1) + '%</td><td>' + fx(r.VfReq, 1) + '</td><td>' + fx(r.ampFactor, 2) + '</td></tr>');
      });
      h.push('</tbody></table>');
    }

    // 3. 钢构件归并表 (GZ / GL / GCL / ZC)
    h.push('<h4>钢结构构件归并表 (GZ / GL / GCL / ZC)</h4>');
    h.push('<table class="or-tbl"><thead><tr><th>编号</th><th>截面规格</th><th>材质</th><th>数量</th><th>累计长度 (m)</th><th>最大应力比</th></tr></thead><tbody>');
    ["GZ", "GL", "GCL", "ZC"].forEach(function (cat) {
      (sm.schedule[cat] || []).forEach(function (row) {
        h.push('<tr><td><b>' + esc(row.code) + '</b></td><td>' + esc(row.secStr) + '</td><td>' + esc(row.grade) + '</td><td>' + row.count + '</td><td>' + fx(row.totalLenM, 1) + '</td><td>' + fx(row.maxEta, 3) + '</td></tr>');
      });
    });
    h.push('</tbody></table>');

    // 4. 用钢量与造价估算
    if (takeoff && takeoff.hasSteel) {
      h.push('<h4>用钢量与造价估算</h4>');
      h.push('<p style="font-size:12px">主体净重 <b>' + fx(takeoff.netSteelTon, 2) + ' t</b> + 节点/加劲肋系数(' + Math.round(takeoff.connFactor * 100) + '%) = 总用钢量 <b>' +
        fx(takeoff.grossSteelTon, 2) + ' t</b>；楼面面积 <b>' + fx(takeoff.floorAreaM2, 1) + ' m²</b>；单位含钢量 <b>' +
        fx(takeoff.kgPerM2, 1) + ' kg/m²</b>；栓钉约 <b>' + takeoff.studCount + ' 个</b>；防火涂料面积 <b>' +
        fx(takeoff.fireAreaM2, 1) + ' m²</b>；综合造价估算 <b>¥' + Math.round(takeoff.cost.total).toLocaleString() +
        '</b>（约 ¥' + Math.round(takeoff.cost.perM2) + '/m²）。</p>');
    }
    h.push('</div>');
    return h.join("");
  }

  function renderSteelMultiCalcBookMD(sm, takeoff, extras) {
    if (!sm || !sm.enabled) { return ""; }
    var lines = [
      "## 多高层钢结构专项抗震与工程量计算书 (GB 50017-2017 / GB 50011-2010 / JGJ 99-2015)",
      ""
    ];
    if (extras && extras.isSteelSys) {
      lines.push("- **建筑总高**：" + fx(extras.totalHeightM, 1) + " m；推荐阻尼比：" + extras.dampingRec.zeta + "（" + extras.dampingRec.clause + "）");
      lines.push("- **弹性层间位移角限值**：1/" + extras.driftElasticLimDen + "（罕遇弹塑性 1/" + extras.driftPlasticLimDen + "）");
      lines.push("- **梁柱刚接节点形式**：栓焊混合连接（翼缘全熔透一级坡口对接焊缝 + 腹板高强螺栓剪切板，非端板/法兰）");
      lines.push("");
    }
    lines.push("### 1. 专项验算汇总");
    lines.push("| 验算项 | 规范条文 | 校核数 | 超限数 | 最大比值 | 结论 |");
    lines.push("| --- | --- | ---: | ---: | ---: | --- |");
    lines.push("| 钢框架强柱弱梁 | GB 50011 §8.2.5-1 | " + sm.scwb.total + " | " + sm.scwb.failed + " | " + fx(sm.scwb.maxRatio, 3) + " | " + (sm.scwb.failed === 0 ? "满足" : "超限") + " |");
    lines.push("| 钢柱节点域抗剪 | GB 50011 §8.2.5-2 | " + sm.panelZones.total + " | " + sm.panelZones.failed + " | " + fx(sm.panelZones.maxEta, 3) + " | " + (sm.panelZones.failed === 0 ? "满足" : "需贴焊补强") + " |");
    if (sm.braces.total > 0) {
      lines.push("| 中心支撑抗震 | GB 50011 §8.2.6 | " + sm.braces.total + " | " + sm.braces.failed + " | " + fx(sm.braces.maxEta, 3) + " | " + (sm.braces.failed === 0 ? "满足" : "超限") + " |");
    }
    lines.push("| 钢梁挠度 (SLS) | GB 50017 附录B | " + sm.deflections.total + " | " + sm.deflections.failed + " | " + fx(sm.deflections.maxRatio, 3) + " | " + (sm.deflections.failed === 0 ? "满足" : "超限") + " |");
    if (sm.boltWeldSummary) {
      var bw = sm.boltWeldSummary;
      lines.push("| 最不利栓焊节点 | GB 50011 §8.2.8 | " + bw.checks.length + " | " + bw.failCount + " | " + fx(bw.maxEta, 3) + " | " + (bw.ok ? "满足" : "需加强") + " |");
    }
    if (takeoff && takeoff.hasSteel) {
      lines.push("");
      lines.push("### 2. 用钢量与造价指标");
      lines.push("- 主体净重：" + fx(takeoff.netSteelTon, 2) + " t；含节点系数总用钢量：**" + fx(takeoff.grossSteelTon, 2) + " t**");
      lines.push("- 楼面面积：" + fx(takeoff.floorAreaM2, 1) + " m²；单位含钢量：**" + fx(takeoff.kgPerM2, 1) + " kg/m²**");
      lines.push("- 栓钉估算：" + takeoff.studCount + " 个；防火涂料展开面积：" + fx(takeoff.fireAreaM2, 1) + " m²；造价估算：¥" + Math.round(takeoff.cost.total));
    }
    return lines.join("\n");
  }

  var api = {
    STEEL_GRADES: STEEL_GRADES,
    STEEL_MULTI_DEFAULTS: STEEL_MULTI_DEFAULTS,
    SLAB_SYSTEM_INFO: SLAB_SYSTEM_INFO,
    isSteelLabel: isSteelLabel,
    steelGradeObj: steelGradeObj,
    steelGradeName: steelGradeName,
    parseSteelSecStr: parseSteelSecStr,
    formatSteelSecStr: formatSteelSecStr,
    steelSecPropsMm: steelSecPropsMm,
    calcSlabEffectiveSelfWeight: calcSlabEffectiveSelfWeight,
    applySteelMultiToYJKProject: applySteelMultiToYJKProject,
    recommendedSteelDamping: recommendedSteelDamping,
    calcSteelOverallExtras: calcSteelOverallExtras,
    defaultBoltWeldParams: defaultBoltWeldParams,
    calcBoltWeldJoint: calcBoltWeldJoint,
    autoConfigBoltWeldJoint: autoConfigBoltWeldJoint,
    renderBoltWeldSVG: renderBoltWeldSVG,
    runSteelMultiChecks: runSteelMultiChecks,
    buildSteelSchedule: buildSteelSchedule,
    calcSteelTakeoff: calcSteelTakeoff,
    runSteelMultiModelChecks: runSteelMultiModelChecks,
    renderSteelMultiReportHTML: renderSteelMultiReportHTML,
    renderSteelMultiCalcBookMD: renderSteelMultiCalcBookMD
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameSteelMulti = api;
})(typeof window !== "undefined" ? window : globalThis);
