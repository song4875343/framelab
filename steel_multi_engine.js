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

  /* ==================== 4. 梁柱栓焊刚接节点精算 (GB 50017 §12.3 / GB 50011 §8.2.8) ==================== */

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
      boltCols: 1,             // 腹板螺栓列数（水平，1 或 2）
      boltPitch: 70,           // 螺栓竖向间距 mm
      boltGauge: 70,           // 螺栓水平列距 mm（boltCols=2时）
      muFric: 0.40,            // 抗滑移系数 μ (喷砂 Q355 取 0.40)
      shearTabT: 12,           // 腹板剪切连接板厚度 mm
      shearTabE0: 65,          // 剪切板螺栓中心距柱翼缘/焊缝偏心距 e0 mm
      weldHf: 8,               // 剪切板与柱翼缘双面角焊缝焊脚 hf mm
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
    // 翼缘承担弯矩 Mf = M * (If / I)，抗震按等强/极限受弯校核
    var hbf = Math.max(50, Hb - tfb);
    var If = 2 * Bb * tfb * Math.pow(hbf / 2, 2);
    var flangeShare = clamp(If / Math.max(beamSec.Ix, 1), 0.65, 0.95);
    var Mf = M * flangeShare;
    var Nf = (Mf * 1e6) / hbf / 1000; // 翼缘拉力/压力 kN
    var Af = Bb * tfb;                // mm²
    var sigmaWeld = (Nf * 1000) / Math.max(Af, 1); // MPa
    var fwt = mat.f / gammaRE;        // 一级全熔透对接焊缝与母材等强 f_t^w = f
    var etaFlangeWeld = sigmaWeld / Math.max(fwt, 1);

    // 抗震极限受弯承载力验算 Mu >= 1.2 Mp（GB 50011 §8.2.8-2：栓焊连接翼缘极限受拉 + 腹板螺栓极限抗弯）
    var MpBeam = beamSec.Wpx * mat.fy / 1e6; // kN·m
    var MuFlange = (Af * mat.fu * hbf) / 1e6; // kN·m (翼缘按 fu 计)

    // 2) 梁腹板高强摩擦型螺栓剪切板连接验算（非端板/法兰）
    var boltD = clamp(Math.round(num(p.boltD, 20)), 16, 30);
    var Ppre = BOLT_109_P[boltD] || 155; // kN
    var muF = clamp(num(p.muFric, 0.40), 0.25, 0.55);
    var nfSurf = 1; // 单剪切板单面摩擦
    var Nvb = 0.9 * nfSurf * muF * Ppre; // 单栓抗剪承载力设计值 kN
    var NvbSeis = Nvb / gammaRE;

    var nRows = clamp(Math.round(num(p.boltRows, 4)), 2, 10);
    var nCols = clamp(Math.round(num(p.boltCols, 1)), 1, 2);
    var nBolts = nRows * nCols;
    var sY = Math.max(3 * boltD, num(p.boltPitch, 70));
    var sX = nCols > 1 ? Math.max(3 * boltD, num(p.boltGauge, 70)) : 0;
    var e0 = Math.max(40, num(p.shearTabE0, 65)) + (nCols > 1 ? sX * 0.5 : 0);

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

    // 腹板螺栓抗震极限承载力贡献 Mu_web
    var sumYabs = coords.reduce(function (s, c) { return s + Math.abs(c.y); }, 0);
    var MuWeb = (Nvb * 1.35 * sumYabs) / 1e3; // kN·m (近似极限滑移/承压)
    var MuTotal = MuFlange + MuWeb;
    var etaSeisUlt = isSeismic ? ((1.2 * MpBeam) / Math.max(MuTotal, 1e-6)) : 0;

    // 3) 剪切连接板净截面抗剪 + 与柱翼缘双面角焊缝验算
    var tTab = Math.max(8, num(p.shearTabT, Math.max(twb + 2, 10)));
    var endDist = Math.max(1.5 * (boltD + 2), 40);
    var hTab = (nRows - 1) * sY + 2 * endDist;
    var hwAvail = Math.max(100, Hb - 2 * tfb - 2 * num(p.accessHoleR, 30));
    var tabFitOk = hTab <= hwAvail + 5;
    var d0 = boltD <= 16 ? boltD + 1.5 : (boltD <= 24 ? boltD + 2.0 : boltD + 3.0);
    var AnTab = Math.max(10, (hTab - nRows * d0) * tTab);
    var tauTab = (V * 1000) / AnTab;
    var etaTabShear = tauTab / (mat.fv / gammaRE);

    var hfW = Math.max(6, num(p.weldHf, Math.min(tTab, 10)));
    var heW = 0.7 * hfW;
    var lwW = Math.max(60, hTab - 2 * hfW);
    var ffw = (mat.fy >= 345 ? 200 : 160) / gammaRE; // E50/E43 角焊缝强度设计值
    var tauW_V = (V * 1000) / (2 * heW * lwW);
    var sigW_M = (Mw * 1e6) / (2 * heW * lwW * lwW / 6);
    var etaTabWeld = Math.sqrt(sigW_M * sigW_M + tauW_V * tauW_V) / Math.max(ffw, 1);

    // 4) 柱节点域抗剪承载力验算 (GB 50011 §8.2.5-2 / GB 50017 §12.3.3)
    var hb1 = Math.max(100, Hb - tfb);
    var hc1 = Math.max(100, Hc - tfc);
    var twPz = isBox ? (2 * twc) : twc;
    var Vp = hb1 * hc1 * twPz; // mm³
    var sumMbPz = M + Mb2;
    var psiPz = p.isDoubleSide ? 1.0 : 1.0;
    var tauPz = (psiPz * sumMbPz * 1e6) / Math.max(Vp, 1); // MPa
    var fvPzLim = (4 / 3) * mat.fv / gammaRE_pz;
    var etaPanelZone = tauPz / Math.max(fvPzLim, 1);
    var twPzMinGeo = (Hc + Hb) / 90; // GB 50011 §8.3.3 节点域腹板厚度构造要求
    var twPzReqStrength = (psiPz * sumMbPz * 1e6) / Math.max(hb1 * hc1 * fvPzLim, 1);
    var twPzReq = Math.max(twPzMinGeo, twPzReqStrength);
    var doublerMm = twPzReq > twPz ? Math.ceil((twPzReq - twPz) / (isBox ? 2 : 1) / 2) * 2 : 0;

    // 5) 柱水平加劲肋 / 箱形柱内隔板构造
    var stiffenerMinT = Math.max(tfb, 12);
    var accessHoleOk = (num(p.accessHoleR, 30) >= 25 && num(p.accessHoleR, 30) <= 35);

    var checks = [
      { id: "flange_weld", name: "梁翼缘全熔透一级对接焊缝", clause: "GB 50017 §11.2.1", val: fx(sigmaWeld, 1) + " MPa", lim: fx(fwt, 1) + " MPa", eta: etaFlangeWeld, ok: etaFlangeWeld <= 1.0 + 1e-6 },
      { id: "web_bolts",   name: "梁腹板高强螺栓群偏心受剪", clause: "GB 50017 §11.4.2", val: fx(maxBoltV, 1) + " kN",   lim: fx(NvbSeis, 1) + " kN", eta: etaBolt, ok: etaBolt <= 1.0 + 1e-6 },
      { id: "tab_shear",   name: "腹板剪切连接板净截面抗剪", clause: "GB 50017 §7.1.2",  val: fx(tauTab, 1) + " MPa",    lim: fx(mat.fv / gammaRE, 1) + " MPa", eta: etaTabShear, ok: etaTabShear <= 1.0 + 1e-6 && tabFitOk },
      { id: "tab_weld",    name: "剪切板与柱翼缘双面角焊缝", clause: "GB 50017 §11.2.2", val: fx(etaTabWeld * ffw, 1) + " MPa", lim: fx(ffw, 1) + " MPa", eta: etaTabWeld, ok: etaTabWeld <= 1.0 + 1e-6 },
      { id: "panel_zone",  name: "柱节点域抗剪承载力",       clause: "GB 50011 §8.2.5-2", val: fx(tauPz, 1) + " MPa",    lim: fx(fvPzLim, 1) + " MPa", eta: etaPanelZone, ok: etaPanelZone <= 1.0 + 1e-6 && twPz >= twPzMinGeo }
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
      connTitle: (isBox ? "箱形钢柱" : "H型钢柱") + " — 梁柱栓焊混合刚接节点（翼缘全熔透焊 + 腹板高强螺栓）",
      params: p,
      mat: mat,
      isBoxCol: isBox,
      isSeismic: isSeismic,
      flangeShare: flangeShare,
      Mf: Mf, Mw: Mw, Nf: Nf,
      MpBeam: MpBeam, MuTotal: MuTotal,
      nBolts: nBolts, boltD: boltD, Nvb: Nvb, NvbSeis: NvbSeis, maxBoltV: maxBoltV,
      hTab: hTab, tTab: tTab, tabFitOk: tabFitOk,
      Vp: Vp, tauPz: tauPz, fvPzLim: fvPzLim, twPz: twPz, twPzMinGeo: twPzMinGeo,
      doublerMm: doublerMm,
      stiffenerMinT: stiffenerMinT,
      accessHoleOk: accessHoleOk,
      checks: checks,
      maxEta: maxEta,
      failCount: failCount,
      ok: failCount === 0
    };
  }

  function renderBoltWeldSVG(res) {
    if (!res || !res.params) { return ""; }
    var p = res.params;
    var W = 520, H = 340;
    var colX = 80, colW = 110, colY = 24, colH = 292;
    var bmX = colX + colW, bmY = 85, bmH = 170, bmW = 280;
    var tfPx = 16, stPx = 12;
    var tabX = bmX, tabW = 78, tabY = bmY + tfPx + 14, tabH = bmH - 2 * tfPx - 28;
    var nRows = clamp(Math.round(num(p.boltRows, 4)), 2, 10);
    var nCols = clamp(Math.round(num(p.boltCols, 1)), 1, 2);

    var boltsSvg = "";
    for (var ri = 0; ri < nRows; ri++) {
      var by = tabY + 16 + (nRows > 1 ? ri * (tabH - 32) / (nRows - 1) : (tabH - 32) / 2);
      for (var ci = 0; ci < nCols; ci++) {
        var bx = tabX + (nCols === 1 ? 42 : (28 + ci * 28));
        boltsSvg += '<circle cx="' + bx.toFixed(1) + '" cy="' + by.toFixed(1) + '" r="5" fill="#1e293b" stroke="#f8fafc" stroke-width="1.5"/>';
      }
    }
    var statusColor = res.ok ? "#16a34a" : "#dc2626";
    var colTypeLbl = res.isBoxCol ? "箱形柱内隔板 t≥" + res.stiffenerMinT + "mm" : "H柱水平加劲肋 t≥" + res.stiffenerMinT + "mm";

    return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" style="max-width:520px;background:#0f172a;border-radius:8px;border:1px solid #334155">' +
      // 钢柱主体
      '<rect x="' + colX + '" y="' + colY + '" width="' + colW + '" height="' + colH + '" fill="#1e3a5f" stroke="#60a5fa" stroke-width="2"/>' +
      '<rect x="' + colX + '" y="' + colY + '" width="12" height="' + colH + '" fill="#2563eb" opacity="0.6"/>' +
      '<rect x="' + (colX + colW - 12) + '" y="' + colY + '" width="12" height="' + colH + '" fill="#2563eb" opacity="0.6"/>' +
      // 节点域阴影
      '<rect x="' + (colX + 12) + '" y="' + bmY + '" width="' + (colW - 24) + '" height="' + bmH + '" fill="' + (res.doublerMm > 0 ? "#dc2626" : "#38bdf8") + '" opacity="0.22"/>' +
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
      // 腹板剪切连接板 + 高强螺栓
      '<rect x="' + tabX + '" y="' + tabY + '" width="' + tabW + '" height="' + tabH + '" fill="#64748b" stroke="#e2e8f0" stroke-width="1.5" opacity="0.9"/>' +
      boltsSvg +
      // 标注文字
      '<text x="16" y="20" fill="#e2e8f0" font-size="12" font-weight="600">梁柱栓焊混合刚接节点（翼缘全熔透焊 + 腹板高强螺栓）</text>' +
      '<text x="410" y="20" fill="' + statusColor + '" font-size="12" font-weight="700">' + (res.ok ? "✓ 验算通过" : "✗ 超限 " + res.failCount + " 项") + '</text>' +
      '<text x="' + (bmX + 16) + '" y="' + (bmY - 10) + '" fill="#fca5a5" font-size="11">翼缘全熔透一级坡口焊缝 (η=' + fx(res.checks[0].eta, 2) + ')</text>' +
      '<text x="' + (tabX + tabW + 8) + '" y="' + (bmY + bmH / 2 + 4) + '" fill="#e2e8f0" font-size="11">腹板剪切板 ' + res.tTab + 'mm + ' + res.nBolts + '×M' + res.boltD + '(10.9)</text>' +
      '<text x="' + (colX - 64) + '" y="' + (bmY + bmH / 2) + '" fill="#7dd3fc" font-size="11">节点域</text>' +
      '<text x="' + (colX - 68) + '" y="' + (bmY + bmH / 2 + 15) + '" fill="#7dd3fc" font-size="10">η=' + fx(res.checks[4].eta, 2) + (res.doublerMm > 0 ? (" +" + res.doublerMm + "mm") : "") + '</text>' +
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
      // 按梁腹板净高与过焊孔严格计算可容许最大螺栓行数，避免剪切板超出腹板净高
      var hwAvailAuto = Math.max(100, worstJointForConn.Hb - 2 * worstJointForConn.tfb - 60);
      var autoRows = clamp(Math.floor((hwAvailAuto - 80) / 70) + 1, 2, 8);
      var candParams = Object.assign({}, worstJointForConn, { boltRows: autoRows, boltCols: 1, boltD: 20 });
      var tryRes = calcBoltWeldJoint(candParams);
      if (!tryRes.ok && tryRes.checks.some(function (c) { return c.id === "web_bolts" && !c.ok; })) {
        candParams.boltCols = 2;
        tryRes = calcBoltWeldJoint(candParams);
        if (!tryRes.ok && tryRes.checks.some(function (c) { return c.id === "web_bolts" && !c.ok; })) {
          candParams.boltD = 24;
          tryRes = calcBoltWeldJoint(candParams);
        }
      }
      out.boltWeldSummary = tryRes;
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

  /* ==================== 6. 用钢量与造价统计 (t, kg/m², 楼承板, 栓钉, 防火涂料) ==================== */

  function calcSteelTakeoff(model, args) {
    args = args || {};
    var memSec = args.memSec || {};
    var memMat = args.memMat || {};
    var memReleases = args.memReleases || {};
    var nodesMap = {};
    ((model && model.nodes) || []).forEach(function (n) { nodesMap[n.id] = n; });

    var nodeFactor = num(args.connFactor, 0.12); // 节点板/加劲肋/螺栓加权系数 12%
    var prices = Object.assign({
      steelTon: 6200,      // 钢构件制作安装综合单价 元/t
      deckM2: 145,         // 压型钢板/楼承板 元/m²
      studEach: 6.5,       // 栓钉 元/个
      firePaintM2: 65      // 防火涂料 元/m²
    }, args.prices || {});

    var byKind = { col: 0, mainBeam: 0, subBeam: 0, brace: 0 }; // kg
    var byStory = {};
    var fireAreaM2 = 0;
    var beamTotalLenM = 0;
    var steelCount = 0;

    var floorZs = [];
    if (model && Array.isArray(model.nodes)) {
      var zSetMap = {};
      model.nodes.forEach(function (nd) {
        var zr = Math.round(num(nd.z, 0) * 100) / 100;
        if (zr > 0.1) { zSetMap[zr] = zr; }
      });
      floorZs = Object.keys(zSetMap).map(Number).sort(function (a, b) { return a - b; });
    }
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

    ((model && model.members) || []).forEach(function (m) {
      var matObj = memMat[m.id] || {};
      var sec = memSec[m.id];
      var isS = isSteelLabel(matObj.label) || (sec && (sec.type === "I" || sec.type === "box" || sec.type === "pipe"));
      if (!isS || !sec) { return; }
      steelCount++;
      var nA = nodesMap[m.a], nB = nodesMap[m.b];
      var L = num(m.L, 0);
      if (L <= 0 && nA && nB) {
        L = Math.hypot((nB.x || 0) - (nA.x || 0), (nB.y || 0) - (nA.y || 0), (nB.z || 0) - (nA.z || 0));
      }
      var sp = steelSecPropsMm(sec);
      var wKg = (sp.A / 1e6) * L * 7850; // kg
      fireAreaM2 += sp.perimeterM * L;

      var rel = memReleases[m.id] || {};
      var memDK = (args && args.memDesignKind) || {};
      var kind = memDK[m.id] || m.designKind || m.type || "beam";
      if (nA && nB && Math.abs((nB.z || 0) - (nA.z || 0)) > 0.5 && Math.hypot((nB.x || 0) - (nA.x || 0), (nB.y || 0) - (nA.y || 0)) < 0.2) {
        kind = "col";
      }
      if (kind === "col") { byKind.col += wKg; }
      else if (kind === "brace") { byKind.brace += wKg; }
      else if (m.role === "sub" || (m.meta && m.meta.role === "sub") || (rel.startM && rel.endM)) {
        byKind.subBeam += wKg;
        beamTotalLenM += L;
      } else {
        byKind.mainBeam += wKg;
        beamTotalLenM += L;
      }

      var stNo = inferStoryNo(m, nA, nB);
      var sk = String(stNo) + "F";
      if (!byStory[sk]) { byStory[sk] = { storyNo: stNo, name: sk, colKg: 0, beamKg: 0, braceKg: 0, totalKg: 0 }; }
      if (kind === "col") { byStory[sk].colKg += wKg; }
      else if (kind === "brace") { byStory[sk].braceKg += wKg; }
      else { byStory[sk].beamKg += wKg; }
      byStory[sk].totalKg += wKg;
    });

    // 统计楼板面积 (m²)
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
      // 当楼板按双向/单向导荷不生成壳单元时，按各楼层节点包络面积估算建筑面积
      var zLevels = {};
      model.nodes.forEach(function (nd) {
        var zKey = Math.round((nd.z || 0) * 10) / 10;
        if (zKey <= 0.1) { return; }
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

    var netSteelKg = byKind.col + byKind.mainBeam + byKind.subBeam + byKind.brace;
    var connAllowanceKg = netSteelKg * nodeFactor;
    var grossSteelKg = netSteelKg + connAllowanceKg;
    var grossSteelTon = grossSteelKg / 1000;
    var kgPerM2 = floorAreaM2 > 1 ? (grossSteelKg / floorAreaM2) : 0;
    var studCount = Math.ceil(beamTotalLenM / 0.20); // 常规 @200 栓钉估算

    var costSteel = grossSteelTon * prices.steelTon;
    var costDeck = floorAreaM2 * prices.deckM2;
    var costStud = studCount * prices.studEach;
    var costFire = fireAreaM2 * prices.firePaintM2;
    var totalCost = costSteel + costDeck + costStud + costFire;

    var storyList = Object.keys(byStory).map(function (k) { return byStory[k]; })
      .sort(function (a, b) { return a.storyNo - b.storyNo; });

    return {
      hasSteel: steelCount > 0,
      steelCount: steelCount,
      byKindKg: byKind,
      netSteelTon: netSteelKg / 1000,
      connFactor: nodeFactor,
      connAllowanceTon: connAllowanceKg / 1000,
      grossSteelTon: grossSteelTon,
      floorAreaM2: floorAreaM2,
      kgPerM2: kgPerM2,
      deckAreaM2: floorAreaM2,
      studCount: studCount,
      fireAreaM2: fireAreaM2,
      storyList: storyList,
      cost: {
        steel: costSteel, deck: costDeck, stud: costStud, fire: costFire,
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
