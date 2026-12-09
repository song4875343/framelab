/* FrameLab 荷载工况与规范荷载组合引擎（仿照 YJK / GB 55001 / GB 50009）
 * 零 DOM 依赖，可同时在浏览器 (window.FrameLoadCases) 与 Node (module.exports) 中使用。
 *
 * 核心能力：
 *   1. 标准工况定义：D(恒载)、L(活载)、Wx/Wy(风载)、Ex/Ey(水平地震)
 *   2. 构件自重自动计算（归入 D 工况：横向分量加到杆件均布荷载，轴向分量等效分配到两端节点）
 *   3. 规范组合自动生成：基本组合 (ULS)、标准组合 (SLS-k)、准永久组合 (SLS-q)，支持自定义增删改
 *   4. 多工况线性叠加：瞬间合成任意组合的完整 ana 结果对象（与 FrameSolver.solve 完全同形）
 *   5. 杆件加密站位全组合采样：为 design.js 三区段包络计算提供精确的 (N, Vy, Vz, My, Mz, T) 与控制组合号
 */
(function (global) {
  "use strict";

  var CASE_ORDER = ["D", "L", "Wx", "Wy", "Ex", "Ey"];
  var EXTRA_CASE_KEYS = ["L_A", "L_B", "Ex+", "Ex-", "Ey+", "Ey-"];
  var ALL_COMBO_KEYS = CASE_ORDER.concat(EXTRA_CASE_KEYS);

  var STANDARD_CASES = {
    D:  { id: "D",  name: "恒载",    short: "D",  kind: "dead",  color: "#e5b567", desc: "永久荷载（结构自重、楼面恒载等）" },
    L:  { id: "L",  name: "活载",    short: "L",  kind: "live",  color: "#4fd1ff", desc: "楼面/屋面可变活荷载" },
    Wx: { id: "Wx", name: "X向风载", short: "Wx", kind: "wind",  color: "#63e06a", desc: "X方向水平风荷载（组合时自动考虑 ± 双向）" },
    Wy: { id: "Wy", name: "Y向风载", short: "Wy", kind: "wind",  color: "#80ed99", desc: "Y方向水平风荷载（3D，组合时自动考虑 ± 双向）" },
    Ex: { id: "Ex", name: "X向地震", short: "Ex", kind: "quake", color: "#ff7b7b", desc: "X方向水平地震作用（组合时自动考虑 ± 双向）" },
    Ey: { id: "Ey", name: "Y向地震", short: "Ey", kind: "quake", color: "#ffa8a8", desc: "Y方向水平地震作用（3D，组合时自动考虑 ± 双向）" }
  };

  function emptyBucket() {
    return { memLoads: {}, nodeLoads: {}, areaLoads: {} };
  }

  function createEmptyStore() {
    var store = {};
    CASE_ORDER.forEach(function (id) { store[id] = emptyBucket(); });
    return store;
  }

  function normalizeStore(raw) {
    var store = createEmptyStore();
    if (!raw || typeof raw !== "object") { return store; }
    CASE_ORDER.forEach(function (id) {
      var b = raw[id];
      if (b && typeof b === "object") {
        store[id] = {
          memLoads: b.memLoads ? JSON.parse(JSON.stringify(b.memLoads)) : {},
          nodeLoads: b.nodeLoads ? JSON.parse(JSON.stringify(b.nodeLoads)) : {},
          areaLoads: b.areaLoads ? JSON.parse(JSON.stringify(b.areaLoads)) : {}
        };
      }
    });
    return store;
  }

  function hasNonZeroNodeLoad(nl) {
    if (!nl) { return false; }
    return Math.abs(nl.fx || 0) > 1e-12 || Math.abs(nl.fy || 0) > 1e-12 ||
           Math.abs(nl.fz || 0) > 1e-12 || Math.abs(nl.mx || 0) > 1e-12 ||
           Math.abs(nl.my || 0) > 1e-12 || Math.abs(nl.mz || 0) > 1e-12;
  }

  function hasNonZeroMemLoad(arr) {
    if (!Array.isArray(arr) || !arr.length) { return false; }
    return arr.some(function (ld) {
      if (!ld) { return false; }
      if (ld.type === "udl") { return Math.abs(ld.q || 0) > 1e-12; }
      if (ld.type === "point") { return Math.abs(ld.P || 0) > 1e-12; }
      if (ld.type === "trap") { return Math.abs(ld.q1 || 0) > 1e-12 || Math.abs(ld.q2 || 0) > 1e-12; }
      return false;
    });
  }

  function hasNonZeroAreaLoad(al) {
    if (!al) { return false; }
    return Math.abs(al.qx || 0) > 1e-12 || Math.abs(al.qz != null ? al.qz : (al.qy || 0)) > 1e-12;
  }

  function countCaseItems(bucket) {
    if (!bucket) { return 0; }
    var c = 0;
    Object.keys(bucket.nodeLoads || {}).forEach(function (k) {
      if (hasNonZeroNodeLoad(bucket.nodeLoads[k])) { c++; }
    });
    Object.keys(bucket.memLoads || {}).forEach(function (k) {
      var arr = bucket.memLoads[k];
      if (Array.isArray(arr)) {
        arr.forEach(function (ld) { if (hasNonZeroMemLoad([ld])) { c++; } });
      }
    });
    Object.keys(bucket.areaLoads || {}).forEach(function (k) {
      if (hasNonZeroAreaLoad(bucket.areaLoads[k])) { c++; }
    });
    return c;
  }

  function hasCaseLoads(bucket) {
    return countCaseItems(bucket) > 0;
  }

  function activeCaseIds(store, opts) {
    var ids = [];
    CASE_ORDER.forEach(function (id) {
      if ((id === "D" && opts && opts.autoSelfWeight) || hasCaseLoads(store && store[id])) {
        ids.push(id);
      }
    });
    if (!ids.length) { ids.push("D"); }
    return ids;
  }

  /* ---------------- 截面面积与材料重度（自重用） ---------------- */

  function sectionArea(sec) {
    if (!sec) { return 0.12; }
    if (sec.type === "rect") { return Math.max(0, (sec.b || 0.3) * (sec.h || 0.5)); }
    if (sec.type === "circle") { var d = sec.d || 0.4; return Math.PI * d * d / 4; }
    if (sec.type === "I") {
      var h = sec.h || 0.4, b = sec.b || 0.2, tw = sec.tw || 0.008, tf = sec.tf || 0.012;
      return Math.max(0, 2 * b * tf + Math.max(0, h - 2 * tf) * tw);
    }
    return 0.12;
  }

  function materialUnitWeight(mat) {
    var lbl = String((mat && mat.label) || "C30").toUpperCase();
    if (/^Q\d|STEEL|钢/.test(lbl)) { return 78.5; }
    if (/^AL|铝/.test(lbl)) { return 27.0; }
    return 25.0; // 钢筋混凝土 25 kN/m³
  }

  function cloneBucket(bucket) {
    return {
      memLoads: JSON.parse(JSON.stringify((bucket && bucket.memLoads) || {})),
      nodeLoads: JSON.parse(JSON.stringify((bucket && bucket.nodeLoads) || {})),
      areaLoads: JSON.parse(JSON.stringify((bucket && bucket.areaLoads) || {}))
    };
  }

  // 将构件自重叠加到 D 工况副本中（不修改用户原始输入）
  function applySelfWeightToBucket(bucket, model, memMat, memSec) {
    var out = cloneBucket(bucket);
    if (!model || !model.members || !model.nodes) { return out; }
    var nmap = {};
    model.nodes.forEach(function (n) { nmap[n.id] = n; });
    model.members.forEach(function (m) {
      var A = nmap[m.a], B = nmap[m.b];
      if (!A || !B) { return; }
      var az = isFinite(A.z) ? A.z : (A.y || 0);
      var bz = isFinite(B.z) ? B.z : (B.y || 0);
      var ay = isFinite(A.z) ? (A.y || 0) : 0;
      var by = isFinite(B.z) ? (B.y || 0) : 0;
      var dx = B.x - A.x, dy = by - ay, dz = bz - az;
      var L = Math.hypot(dx, dy, dz);
      if (L < 1e-9) { return; }
      var area = sectionArea((memSec || {})[m.id]);
      var gamma = materialUnitWeight((memMat || {})[m.id]);
      var gLine = gamma * area; // kN/m，竖直向下
      if (gLine <= 1e-9) { return; }
      var horiz = Math.hypot(dx, dy);
      var cosT = horiz / L; // 水平投影比
      var sinT = Math.abs(dz) / L;
      // 垂直杆轴分量加为杆件均布荷载（水平梁 cosT=1, q=-gLine）
      if (cosT > 1e-3) {
        var qTrans = -gLine * cosT;
        if (!out.memLoads[m.id]) { out.memLoads[m.id] = []; }
        out.memLoads[m.id].push({ type: "udl", q: qTrans, _selfWeight: true });
      }
      // 沿杆轴方向的自重分量等效分配到两端节点（竖柱 sinT=1, 各分 -gLine*L/2）
      if (sinT > 1e-3) {
        var fzHalf = -0.5 * gLine * L * sinT * sinT;
        var fxHalf = (dz !== 0 ? -0.5 * gLine * L * (dx * dz) / (L * L) : 0);
        var fyHalf = (dz !== 0 ? -0.5 * gLine * L * (dy * dz) / (L * L) : 0);
        // 对纯竖柱，fxHalf=fyHalf=0，fzHalf=-0.5*gLine*L
        [m.a, m.b].forEach(function (nid) {
          var nl = out.nodeLoads[nid] || (out.nodeLoads[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
          nl.fz = (nl.fz || 0) + fzHalf;
          if (Math.abs(fxHalf) > 1e-9) { nl.fx = (nl.fx || 0) + fxHalf; }
          if (Math.abs(fyHalf) > 1e-9) { nl.fy = (nl.fy || 0) + fyHalf; }
        });
      }
    });
    return out;
  }

  /* ---------------- YJK 风格规范荷载组合生成器 ---------------- */

  function formatComboFormula(factors) {
    var parts = [];
    ALL_COMBO_KEYS.forEach(function (id) {
      var k = factors[id];
      if (!k || Math.abs(k) < 1e-9) { return; }
      var sign = k < 0 ? "-" : (parts.length ? "+" : "");
      var ak = Math.abs(k);
      var ks = (Math.abs(ak - Math.round(ak * 100) / 100) < 1e-6) ? Number(ak.toFixed(2)).toString() : ak.toFixed(2);
      parts.push(sign + ks + id);
    });
    return parts.length ? parts.join(" ") : "0";
  }

  /**
   * 按中国规范自动生成荷载组合：
   *   loadCode: "GB55001" (默认，恒1.3/活1.5/风1.5/地震1.4) | "GB50009-2012" (恒1.2/活1.4/风1.4/地震1.3)
   * 返回数组：[{ id, name, category: "ULS"|"SLS-k"|"SLS-q", enabled, seismic, factors:{D,L,...}, formula }]
   */
  function generateCombos(activeIds, loadCode) {
    var ids = (activeIds && activeIds.length) ? activeIds.slice() : ["D"];
    var has = {};
    ids.forEach(function (k) { has[k] = true; });
    var is2012 = (loadCode === "GB50009-2012");
    var gD = is2012 ? 1.2 : 1.3;
    var gD_fav = 1.0;
    var gL = is2012 ? 1.4 : 1.5;
    var gW = is2012 ? 1.4 : 1.5;
    var gE = is2012 ? 1.3 : 1.4;
    var gGE = is2012 ? 1.2 : 1.3;
    var psiCL = 0.7, psiQL = 0.5, psiCW = 0.6;

    var list = [], idxU = 1, idxK = 1, idxQ = 1;
    function pushCombo(cat, factors, seismic, note) {
      var clean = {};
      ALL_COMBO_KEYS.forEach(function (k) {
        if (factors[k] && Math.abs(factors[k]) > 1e-9) {
          clean[k] = Math.round(factors[k] * 1000) / 1000;
        }
      });
      if (!Object.keys(clean).length) { return; }
      var formula = formatComboFormula(clean);
      // 去重（避免相同系数组合重复出现）
      if (list.some(function (c) { return c.category === cat && c.formula === formula; })) { return; }
      var id, name;
      if (cat === "ULS") { id = "U" + (idxU++); name = "基本" + (idxU - 1) + ": " + formula; }
      else if (cat === "SLS-k") { id = "K" + (idxK++); name = "标准" + (idxK - 1) + ": " + formula; }
      else { id = "Q" + (idxQ++); name = "准永久" + (idxQ - 1) + ": " + formula; }
      list.push({
        id: id, name: name, category: cat, enabled: true,
        seismic: !!seismic, note: note || "", factors: clean, formula: formula
      });
    }

    // ---- 1. 基本组合 (ULS) ----
    if (has.D && !has.L) {
      pushCombo("ULS", { D: gD }, false, "永久荷载控制");
    }
    if (has.D && has.L) {
      pushCombo("ULS", { D: gD, L: gL }, false, "恒+活主导");
      pushCombo("ULS", { D: gD }, false, "恒载单控（活载有利时）");
      if (has.L_A) { pushCombo("ULS", { D: gD, L_A: gL }, false, "活载棋盘不利布置 A"); }
      if (has.L_B) { pushCombo("ULS", { D: gD, L_B: gL }, false, "活载棋盘不利布置 B"); }
    } else if (!has.D && has.L) {
      pushCombo("ULS", { L: gL }, false, "活载主导");
      if (has.L_A) { pushCombo("ULS", { L_A: gL }, false, "活载棋盘不利布置 A"); }
      if (has.L_B) { pushCombo("ULS", { L_B: gL }, false, "活载棋盘不利布置 B"); }
    }

    // 风荷载基本组合（Wx / Wy）
    ["Wx", "Wy"].forEach(function (w) {
      if (!has[w]) { return; }
      [1, -1].forEach(function (sgn) {
        var f1 = {}; if (has.D) { f1.D = gD; } f1[w] = sgn * gW;
        pushCombo("ULS", f1, false, "恒+风(" + (sgn > 0 ? "+" : "-") + ")");
        if (has.D) {
          var fFav = { D: gD_fav }; fFav[w] = sgn * gW;
          pushCombo("ULS", fFav, false, "恒(有利)+风(" + (sgn > 0 ? "+" : "-") + ")");
        }
        if (has.L) {
          var fLw = {}; if (has.D) { fLw.D = gD; } fLw.L = gL; fLw[w] = sgn * gW * psiCW;
          pushCombo("ULS", fLw, false, "恒+活主导+风");
          var fWl = {}; if (has.D) { fWl.D = gD; } fWl.L = gL * psiCL; fWl[w] = sgn * gW;
          pushCombo("ULS", fWl, false, "恒+风主导+活");
        }
      });
    });

    // 地震基本组合（Ex / Ey 及 ±5% 偶然偏心 Ex+/Ex-/Ey+/Ey-）：重力荷载代表值 GE = D + 0.5L
    ["Ex", "Ey", "Ex+", "Ex-", "Ey+", "Ey-"].forEach(function (eq) {
      if (!has[eq]) { return; }
      var isEcc = /[+-]$/.test(eq);
      [1, -1].forEach(function (sgn) {
        var fE = {};
        if (has.D) { fE.D = gGE; }
        if (has.L) { fE.L = gGE * 0.5; }
        fE[eq] = sgn * gE;
        pushCombo("ULS", fE, true, (isEcc ? "偶然偏心5%地震 " : "重力代表值+地震") + "(" + (sgn > 0 ? "+" : "-") + ")");
        if (has.D && !isEcc) {
          var fEFav = { D: gD_fav };
          fEFav[eq] = sgn * gE;
          pushCombo("ULS", fEFav, true, "恒(有利)+地震(" + (sgn > 0 ? "+" : "-") + ")");
        }
      });
    });

    // ---- 2. 标准组合 (SLS-k) ----
    if (has.D && has.L) {
      pushCombo("SLS-k", { D: 1.0, L: 1.0 }, false, "标准组合（恒+活）");
      pushCombo("SLS-k", { D: 1.0 }, false, "标准组合（恒）");
    } else if (has.D) {
      pushCombo("SLS-k", { D: 1.0 }, false, "标准组合（恒）");
    } else if (has.L) {
      pushCombo("SLS-k", { L: 1.0 }, false, "标准组合（活）");
    }
    ["Wx", "Wy"].forEach(function (w) {
      if (!has[w]) { return; }
      [1, -1].forEach(function (sgn) {
        var fk = {}; if (has.D) { fk.D = 1.0; } if (has.L) { fk.L = 1.0; } fk[w] = sgn * psiCW;
        pushCombo("SLS-k", fk, false, "标准组合（含风）");
        var fk2 = {}; if (has.D) { fk2.D = 1.0; } fk2[w] = sgn * 1.0;
        pushCombo("SLS-k", fk2, false, "标准组合（恒+风）");
      });
    });

    // ---- 3. 准永久组合 (SLS-q) ----
    if (has.D && has.L) {
      pushCombo("SLS-q", { D: 1.0, L: psiQL }, false, "准永久组合（1.0D+0.5L）");
    } else if (has.D) {
      pushCombo("SLS-q", { D: 1.0 }, false, "准永久组合（1.0D）");
    } else if (has.L) {
      pushCombo("SLS-q", { L: psiQL }, false, "准永久组合（0.5L）");
    }

    // 兜底：若模型全为风/震（无恒活），仍需提供标准/准永久基准
    if (!list.some(function (c) { return c.category === "SLS-k"; })) {
      var fallback = {}; fallback[ids[0]] = 1.0;
      pushCombo("SLS-k", fallback, false, "标准基准");
    }
    if (!list.some(function (c) { return c.category === "SLS-q"; })) {
      var fbQ = {}; fbQ[ids[0]] = 1.0;
      pushCombo("SLS-q", fbQ, false, "准永久基准");
    }
    return list;
  }

  /* ---------------- GB 50009-2012 自动风荷载生成 + 活载棋盘不利布置 ---------------- */

  /**
   * GB 50009-2012 表 8.2.1 风压高度变化系数 μz(z)
   * roughness: "A" | "B" | "C" | "D"
   */
  function windHeightFactor(z, roughness) {
    var cat = String(roughness || "B").toUpperCase();
    var tbl = {
      A: { c: 1.284, alpha: 0.24, zMin: 5,  zMax: 300 },
      B: { c: 1.000, alpha: 0.30, zMin: 10, zMax: 350 },
      C: { c: 0.544, alpha: 0.44, zMin: 15, zMax: 450 },
      D: { c: 0.262, alpha: 0.60, zMin: 30, zMax: 550 }
    }[cat] || { c: 1.000, alpha: 0.30, zMin: 10, zMax: 350 };
    var zz = Math.max(tbl.zMin, Math.min(tbl.zMax, Number(z) || 0));
    return tbl.c * Math.pow(zz / 10.0, tbl.alpha);
  }

  /**
   * 按 GB 50009-2012 §8.1.1 自动生成各楼层 X/Y 向风荷载 (wk = βz·μs·μz·w0)
   * cfg: { w0: 0.45, roughness: "B", muS: 1.3, betaZ: 1.0, dir: "both"|"x"|"y" }
   * 返回：{ Wx: bucket, Wy: bucket, stories: [{ storyNo, name, z, hTrib, muZ, wk, Fwx, Fwy }] }
   */
  function generateWindLoads(model, cfg) {
    cfg = cfg || {};
    var w0 = Math.max(0.05, Number(cfg.w0) || 0.45);
    var roughness = String(cfg.roughness || "B").toUpperCase();
    var muS = Number(cfg.muS) > 0 ? Number(cfg.muS) : 1.3;
    var betaZ = Number(cfg.betaZ) > 0 ? Number(cfg.betaZ) : 1.0;
    var dir = cfg.dir || "both";
    var outWx = emptyBucket(), outWy = emptyBucket(), storyLogs = [];
    if (!model || !model.nodes || !model.nodes.length) {
      return { Wx: outWx, Wy: outWy, stories: storyLogs };
    }

    var nodes = model.nodes;
    var hasZ = nodes.some(function (n) { return Math.abs(n.z || 0) > 1e-9; });
    function nZ(n) { return hasZ ? (n.z || 0) : (n.y || 0); }
    function nY(n) { return hasZ ? (n.y || 0) : 0; }
    var nMap = {};
    nodes.forEach(function (n) { nMap[n.id] = n; });

    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
    nodes.forEach(function (n) {
      if (n.x < minX) { minX = n.x; } if (n.x > maxX) { maxX = n.x; }
      var yy = nY(n), zz = nZ(n);
      if (yy < minY) { minY = yy; } if (yy > maxY) { maxY = yy; }
      if (zz < minZ) { minZ = zz; }
    });
    var Bx = Math.max(1.0, maxX - minX);
    var By = Math.max(1.0, maxY - minY);
    var is3D = (maxY - minY) > 1e-6;
    // 2D 平面框架（By≈0）按标准迎风面宽度（默认 6m 或 cfg.bTrib）计
    var windWidthX = is3D ? By : (Number(cfg.bTrib) > 0 ? Number(cfg.bTrib) : 6.0);
    var windWidthY = is3D ? Bx : 0;

    // 优先采用 YJK storyMeta，否则按 Z 标高 0.05m 聚类
    var storyLevels = [];
    if (model.storyMeta && Array.isArray(model.storyMeta.stories) && model.storyMeta.stories.length) {
      model.storyMeta.stories.forEach(function (st) {
        storyLevels.push({ storyNo: st.storyNo, name: st.name, z: st.topElev, baseZ: st.baseElev, nodeIds: (st.nodeIds || []).slice() });
      });
    } else {
      var sorted = nodes.map(function (n) { return { id: n.id, z: nZ(n) }; }).sort(function (a, b) { return a.z - b.z; });
      var lvls = [];
      sorted.forEach(function (it) {
        if (!lvls.length || Math.abs(it.z - lvls[lvls.length - 1].z) > 0.05) { lvls.push({ z: it.z, nodeIds: [it.id] }); }
        else { lvls[lvls.length - 1].nodeIds.push(it.id); }
      });
      for (var i = 1; i < lvls.length; i++) {
        storyLevels.push({ storyNo: i, name: i + "F", z: lvls[i].z, baseZ: lvls[i - 1].z, nodeIds: lvls[i].nodeIds });
      }
    }

    for (var s = 0; s < storyLevels.length; s++) {
      var cur = storyLevels[s];
      var hBelow = Math.max(0.5, cur.z - cur.baseZ);
      var hAbove = (s + 1 < storyLevels.length) ? Math.max(0.5, storyLevels[s + 1].z - cur.z) : 0;
      var hTrib = 0.5 * hBelow + 0.5 * hAbove; // 屋面层取半层高，中间层取上下各半层高
      var zAboveGround = Math.max(0, cur.z - minZ);
      var muZ = windHeightFactor(zAboveGround, roughness);
      var wk = betaZ * muS * muZ * w0; // kN/m²
      var Fwx = (dir === "both" || dir === "x") ? (wk * windWidthX * hTrib) : 0;
      var Fwy = (is3D && (dir === "both" || dir === "y")) ? (wk * windWidthY * hTrib) : 0;

      // X 向风载施加到迎风面节点（x ≈ minX），若无则均分至该层全部节点
      var lvNodes = cur.nodeIds.map(function (id) { return nMap[id]; }).filter(Boolean);
      if (Fwx > 1e-9 && lvNodes.length) {
        var minLx = Math.min.apply(null, lvNodes.map(function (n) { return n.x; }));
        var wfX = lvNodes.filter(function (n) { return Math.abs(n.x - minLx) <= 0.1; });
        if (!wfX.length) { wfX = lvNodes; }
        var fxEach = Math.round((Fwx / wfX.length) * 1e4) / 1e4;
        wfX.forEach(function (n) {
          var nl = outWx.nodeLoads[n.id] || (outWx.nodeLoads[n.id] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
          nl.fx = Math.round(((nl.fx || 0) + fxEach) * 1e4) / 1e4;
        });
      }
      if (Fwy > 1e-9 && lvNodes.length) {
        var minLy = Math.min.apply(null, lvNodes.map(function (n) { return nY(n); }));
        var wfY = lvNodes.filter(function (n) { return Math.abs(nY(n) - minLy) <= 0.1; });
        if (!wfY.length) { wfY = lvNodes; }
        var fyEach = Math.round((Fwy / wfY.length) * 1e4) / 1e4;
        wfY.forEach(function (n) {
          var nl = outWy.nodeLoads[n.id] || (outWy.nodeLoads[n.id] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
          nl.fy = Math.round(((nl.fy || 0) + fyEach) * 1e4) / 1e4;
        });
      }
      storyLogs.push({
        storyNo: cur.storyNo, name: cur.name, z: zAboveGround, hTrib: hTrib,
        muZ: Math.round(muZ * 1000) / 1000, wk: Math.round(wk * 1000) / 1000,
        Fwx: Math.round(Fwx * 100) / 100, Fwy: Math.round(Fwy * 100) / 100
      });
    }
    return { Wx: outWx, Wy: outWy, stories: storyLogs };
  }

  /**
   * 活载棋盘式不利布置划分：将活载 L 拆为两个互补棋盘工况 L_A / L_B（满足 L_A + L_B === L）
   * 跨中最大正弯矩由棋盘隔跨加载控制，支座最大负弯矩由满布 L 控制。
   */
  function buildLiveLoadPatterns(model, liveBucket) {
    var patA = emptyBucket(), patB = emptyBucket();
    if (!model || !liveBucket) { return { L_A: patA, L_B: patB, hasPattern: false }; }
    var nMap = {};
    (model.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var hasZ = (model.nodes || []).some(function (n) { return Math.abs(n.z || 0) > 1e-9; });
    function nZ(n) { return hasZ ? (n.z || 0) : (n.y || 0); }
    function nY(n) { return hasZ ? (n.y || 0) : 0; }

    function uniqAxis(vals) {
      var arr = vals.slice().sort(function (a, b) { return a - b; }), u = [];
      arr.forEach(function (v) { if (!u.length || Math.abs(v - u[u.length - 1]) > 0.1) { u.push(v); } });
      return u;
    }
    var xs = uniqAxis((model.nodes || []).map(function (n) { return n.x; }));
    var ys = uniqAxis((model.nodes || []).map(function (n) { return nY(n); }));
    var zs = uniqAxis((model.nodes || []).map(function (n) { return nZ(n); }));
    function idxIn(arr, v) {
      var bi = 0, bd = Infinity;
      for (var i = 0; i < arr.length; i++) { var d = Math.abs(arr[i] - v); if (d < bd) { bd = d; bi = i; } }
      return bi;
    }

    var cntA = 0, cntB = 0;
    var mMap = {};
    (model.members || []).forEach(function (m) { mMap[m.id] = m; });
    Object.keys(liveBucket.memLoads || {}).forEach(function (mid) {
      var arr = liveBucket.memLoads[mid];
      if (!hasNonZeroMemLoad(arr)) { return; }
      var m = mMap[+mid] || mMap[mid];
      var parity = 0;
      if (m && nMap[m.a] && nMap[m.b]) {
        var A = nMap[m.a], B = nMap[m.b];
        var mx = 0.5 * (A.x + B.x), my = 0.5 * (nY(A) + nY(B)), mz = 0.5 * (nZ(A) + nZ(B));
        var ix = idxIn(xs, Math.min(A.x, B.x));
        var iy = idxIn(ys, Math.min(nY(A), nY(B)));
        var iz = idxIn(zs, mz);
        // 沿主跨方向交替排布（跨序号 + 层序号 奇偶交替）
        var isYBeam = Math.abs(nY(B) - nY(A)) > Math.abs(B.x - A.x);
        parity = ((isYBeam ? iy : ix) + iz) & 1;
      }
      if (parity === 0) { patA.memLoads[mid] = JSON.parse(JSON.stringify(arr)); cntA++; }
      else { patB.memLoads[mid] = JSON.parse(JSON.stringify(arr)); cntB++; }
    });
    // 活载面荷载同样按面心格网奇偶分配
    var aMap = {};
    (model.areas || []).forEach(function (a) { aMap[a.id] = a; });
    Object.keys(liveBucket.areaLoads || {}).forEach(function (aid) {
      var ld = liveBucket.areaLoads[aid];
      if (!hasNonZeroAreaLoad(ld)) { return; }
      var a = aMap[+aid] || aMap[aid];
      var parity = 0;
      if (a && a.nodes && a.nodes.length) {
        var pts = a.nodes.map(function (id) { return nMap[id]; }).filter(Boolean);
        var minAx = Math.min.apply(null, pts.map(function (p) { return p.x; }));
        var minAy = Math.min.apply(null, pts.map(function (p) { return nY(p); }));
        var avgAz = pts.reduce(function (s, p) { return s + nZ(p); }, 0) / pts.length;
        parity = (idxIn(xs, minAx) + idxIn(ys, minAy) + idxIn(zs, avgAz)) & 1;
      }
      if (parity === 0) { patA.areaLoads[aid] = JSON.parse(JSON.stringify(ld)); cntA++; }
      else { patB.areaLoads[aid] = JSON.parse(JSON.stringify(ld)); cntB++; }
    });
    return { L_A: patA, L_B: patB, hasPattern: cntA > 0 && cntB > 0 };
  }

  /**
   * 模拟施工加载（YJK 经典“模拟施工加载 3”逐层找平累加算法）：
   * 逐自然层 1..N 搭建子结构并仅施加当层新增恒载，将各施工阶段增量内力（N/V/M/T 与面应力）
   * 及增量位移叠加到全楼结构上，消除高层中柱/核心筒与外框柱预压缩差带来的虚假恒载附加弯矩。
   */
  function solveConstructionStages(solverFn, baseCtx, deadBucket) {
    var model = baseCtx && baseCtx.model;
    if (!model || !model.nodes || !model.nodes.length) {
      return solverFn(Object.assign({}, baseCtx, {
        memLoads: deadBucket.memLoads, nodeLoads: deadBucket.nodeLoads, areaLoads: deadBucket.areaLoads
      }));
    }
    var hasZ = model.nodes.some(function (n) { return Math.abs(n.z || 0) > 1e-9; });
    function nZ(n) { return hasZ ? (n.z || 0) : (n.y || 0); }
    var nMap = {};
    model.nodes.forEach(function (n) { nMap[n.id] = n; });

    var levelZs = [];
    if (model.storyMeta && Array.isArray(model.storyMeta.stories) && model.storyMeta.stories.length >= 2) {
      levelZs.push(model.storyMeta.stories[0].baseElev);
      model.storyMeta.stories.forEach(function (st) { levelZs.push(st.topElev); });
    } else {
      var zs = model.nodes.map(nZ).sort(function (a, b) { return a - b; });
      zs.forEach(function (z) { if (!levelZs.length || Math.abs(z - levelZs[levelZs.length - 1]) > 0.05) { levelZs.push(z); } });
    }
    var nStages = levelZs.length - 1;
    if (nStages < 2) {
      return solverFn(Object.assign({}, baseCtx, {
        memLoads: deadBucket.memLoads, nodeLoads: deadBucket.nodeLoads, areaLoads: deadBucket.areaLoads
      }));
    }

    var fullZero = solverFn(Object.assign({}, baseCtx, { memLoads: {}, nodeLoads: {}, areaLoads: {} }));
    if (!fullZero || !fullZero.ok) {
      return solverFn(Object.assign({}, baseCtx, {
        memLoads: deadBucket.memLoads, nodeLoads: deadBucket.nodeLoads, areaLoads: deadBucket.areaLoads
      }));
    }
    var st = fullZero.is3D ? 6 : 3;
    var uAcc = new Array(fullZero.u.length).fill(0);
    var elemAcc = (fullZero.elems || []).map(function (el) {
      return {
        axial: 0, torsion: 0,
        forces: (el.forces || []).map(function (p) {
          return Object.assign({}, p, { S: 0, M: 0, Vy: 0, Vz: 0, My: 0, Mz: 0, T: 0, V2: 0, V3: 0, M2: 0, M3: 0 });
        })
      };
    });
    var elemIdxMap = {}, subCntByM = {};
    (fullZero.elems || []).forEach(function (el, gi) {
      var k = subCntByM[el.key] || 0;
      subCntByM[el.key] = k + 1;
      elemIdxMap[el.key + ":" + k] = gi;
    });
    var areaAcc = (fullZero.areaElems || []).map(function () {
      return { sx: 0, sz: 0, txz: 0, nx: 0, nz: 0, nxz: 0, mx: 0, my: 0, mxy: 0, vx: 0, vy: 0 };
    });
    var areaIdxMap = {}, subCntByA = {};
    (fullZero.areaElems || []).forEach(function (ae, gi) {
      var k = subCntByA[ae.aid] || 0;
      subCntByA[ae.aid] = k + 1;
      areaIdxMap[ae.aid + ":" + k] = gi;
    });

    var rxSum = 0, rySum = 0, rzSum = 0, extFx = 0, extFy = 0, extFz = 0, reactByNode = {};
    var stagesOk = 0;

    for (var s = 1; s <= nStages; s++) {
      var zPrev = levelZs[s - 1], zTop = levelZs[s];
      var isLastStage = (s === nStages);
      var stageNodeSet = {};
      var stageNodes = model.nodes.filter(function (n) {
        var keep = isLastStage || (nZ(n) <= zTop + 0.05);
        if (keep) { stageNodeSet[n.id] = true; }
        return keep;
      });
      var stageMembers = (model.members || []).filter(function (m) {
        return stageNodeSet[m.a] && stageNodeSet[m.b];
      });
      var stageAreas = (model.areas || []).filter(function (a) {
        return (a.nodes || []).every(function (id) { return stageNodeSet[id]; });
      });

      var stMemLoads = {}, stNodeLoads = {}, stAreaLoads = {};
      stageNodes.forEach(function (n) {
        var z = nZ(n);
        var inNew = (s === 1 && z <= zTop + 0.05) || (z > zPrev + 0.05 && (isLastStage || z <= zTop + 0.05));
        if (inNew && deadBucket.nodeLoads && deadBucket.nodeLoads[n.id]) {
          stNodeLoads[n.id] = deadBucket.nodeLoads[n.id];
        }
      });
      stageMembers.forEach(function (m) {
        var A = nMap[m.a], B = nMap[m.b];
        if (!A || !B) { return; }
        var zHi = Math.max(nZ(A), nZ(B));
        var inNew = (zHi > zPrev + 0.05 && (isLastStage || zHi <= zTop + 0.05));
        if (inNew && deadBucket.memLoads && deadBucket.memLoads[m.id]) {
          stMemLoads[m.id] = deadBucket.memLoads[m.id];
        }
      });
      stageAreas.forEach(function (a) {
        var zsA = (a.nodes || []).map(function (id) { return nMap[id] ? nZ(nMap[id]) : 0; });
        var zHiA = Math.max.apply(null, zsA);
        var inNew = (zHiA > zPrev + 0.05 && (isLastStage || zHiA <= zTop + 0.05));
        if (inNew && deadBucket.areaLoads && deadBucket.areaLoads[a.id]) {
          stAreaLoads[a.id] = deadBucket.areaLoads[a.id];
        }
      });

      var stageModel = Object.assign({}, model, {
        nodes: stageNodes, members: stageMembers, areas: stageAreas,
        storyMeta: model.storyMeta ? Object.assign({}, model.storyMeta, {
          diaphragms: (model.storyMeta.diaphragms || []).filter(function (d) { return isLastStage || d.z <= zTop + 0.05; })
        }) : undefined
      });
      var stAna = solverFn(Object.assign({}, baseCtx, {
        model: stageModel, memLoads: stMemLoads, nodeLoads: stNodeLoads, areaLoads: stAreaLoads
      }));
      if (!stAna || !stAna.ok) { continue; }
      stagesOk++;

      stageNodes.forEach(function (n) {
        var giSrc = stAna.idx[n.id], giDst = fullZero.idx[n.id];
        if (giSrc === undefined || giDst === undefined) { return; }
        for (var d = 0; d < st; d++) { uAcc[st * giDst + d] += (stAna.u[st * giSrc + d] || 0); }
      });

      var stSubCnt = {};
      (stAna.elems || []).forEach(function (sel) {
        var k = stSubCnt[sel.key] || 0;
        stSubCnt[sel.key] = k + 1;
        var gIdx = elemIdxMap[sel.key + ":" + k];
        if (gIdx === undefined) { return; }
        var dst = elemAcc[gIdx];
        dst.axial += (sel.axial || 0);
        dst.torsion += (sel.torsion || 0);
        (sel.forces || []).forEach(function (p, pi) {
          var dp = dst.forces[pi];
          if (!dp) { return; }
          dp.S += (p.S || 0); dp.M += (p.M || 0);
          dp.Vy += (p.Vy != null ? p.Vy : (p.S || 0));
          dp.Vz += (p.Vz || 0);
          dp.My += (p.My || 0);
          dp.Mz += (p.Mz != null ? p.Mz : (p.M || 0));
          dp.T += (p.T || 0);
          dp.V2 = dp.Vy; dp.V3 = dp.Vz; dp.M2 = dp.My; dp.M3 = dp.Mz;
        });
      });

      var stSubCntA = {};
      (stAna.areaElems || []).forEach(function (sae) {
        var k = stSubCntA[sae.aid] || 0;
        stSubCntA[sae.aid] = k + 1;
        var gIdx = areaIdxMap[sae.aid + ":" + k];
        if (gIdx === undefined || !sae.s) { return; }
        var dst = areaAcc[gIdx], ss = sae.s;
        dst.sx += ss.sx || 0; dst.sz += (ss.sz != null ? ss.sz : (ss.sy || 0));
        dst.txz += (ss.txz != null ? ss.txz : (ss.txy || 0));
        dst.nx += ss.nx || 0; dst.nz += (ss.nz != null ? ss.nz : (ss.ny || 0));
        dst.nxz += (ss.nxz != null ? ss.nxz : (ss.nxy || 0));
        dst.mx += ss.mx || 0; dst.my += ss.my || 0; dst.mxy += ss.mxy || 0;
        dst.vx += ss.vx || 0; dst.vy += ss.vy || 0;
      });

      if (stAna.reactions) {
        extFx += stAna.reactions.extFx || 0; extFy += stAna.reactions.extFy || 0; extFz += stAna.reactions.extFz || 0;
        rxSum += stAna.reactions.rx || 0; rySum += stAna.reactions.ry || 0; rzSum += stAna.reactions.rz || 0;
        Object.keys(stAna.reactions.byNode || {}).forEach(function (nid) {
          var sr = stAna.reactions.byNode[nid];
          var dr = reactByNode[nid] || (reactByNode[nid] = { rx: 0, ry: 0, rz: 0, rmx: 0, rmy: 0, rmz: 0 });
          dr.rx += sr.rx || 0; dr.ry += sr.ry || 0; dr.rz += sr.rz || 0;
          dr.rmx += sr.rmx || 0; dr.rmy += sr.rmy || 0; dr.rmz += sr.rmz || 0;
        });
      }
    }

    var maxM = 0, maxV = 0, maxN = 0, maxT = 0, byMember = {};
    var elemsOut = (fullZero.elems || []).map(function (el, gi) {
      var acc = elemAcc[gi];
      maxN = Math.max(maxN, Math.abs(acc.axial));
      maxT = Math.max(maxT, Math.abs(acc.torsion));
      acc.forces.forEach(function (p) {
        maxM = Math.max(maxM, Math.abs(p.Mz), Math.abs(p.My));
        maxV = Math.max(maxV, Math.abs(p.Vy), Math.abs(p.Vz));
      });
      var outEl = Object.assign({}, el, { axial: acc.axial, torsion: acc.torsion, forces: acc.forces });
      if (!byMember[outEl.key]) { byMember[outEl.key] = []; }
      byMember[outEl.key].push(outEl);
      return outEl;
    });
    var areaElemsOut = (fullZero.areaElems || []).map(function (ae, gi) {
      var a = areaAcc[gi];
      var vm = Math.sqrt(Math.max(0, a.sx * a.sx - a.sx * a.sz + a.sz * a.sz + 3 * a.txz * a.txz));
      var avg = 0.5 * (a.sx + a.sz), rad = Math.hypot(0.5 * (a.sx - a.sz), a.txz);
      return Object.assign({}, ae, {
        s: {
          sx: a.sx, sz: a.sz, sy: a.sz, txz: a.txz, txy: a.txz,
          nx: a.nx, nz: a.nz, ny: a.nz, nxz: a.nxz, nxy: a.nxz,
          mx: a.mx, my: a.my, mxy: a.mxy, vx: a.vx, vy: a.vy,
          vm: vm, s1: avg + rad, s2: avg - rad
        }
      });
    });
    var maxDisp = 0, nPts = fullZero.is3D ? fullZero.all3.length : fullZero.all.length;
    for (var ii = 0; ii < nPts; ii++) {
      maxDisp = Math.max(maxDisp, fullZero.is3D ? Math.hypot(uAcc[6 * ii], uAcc[6 * ii + 1], uAcc[6 * ii + 2]) : Math.hypot(uAcc[3 * ii], uAcc[3 * ii + 1]));
    }
    return Object.assign({}, fullZero, {
      u: uAcc, ok: stagesOk === nStages, elems: elemsOut, byMember: byMember, areaElems: areaElemsOut,
      constructionSim: { enabled: true, stages: nStages },
      reactions: {
        extFx: extFx, extFy: extFy, extFz: extFz, rx: rxSum, ry: rySum, rz: rzSum,
        errFx: extFx + rxSum, errFy: extFy + rySum, errFz: extFz + rzSum, byNode: reactByNode
      },
      res: Object.assign({}, fullZero.res, { maxDisp: maxDisp * 1000, maxM: maxM, maxV: maxV, maxN: maxN, maxT: maxT })
    });
  }

  /* ---------------- 多工况求解与线性叠加 ---------------- */

  function solveAllCases(solverFn, baseCtx, store, opts) {
    var active = activeCaseIds(store, opts);
    var caseAnas = {};
    var firstOk = null;

    // 一次刚度组装 + 一次稀疏 Skyline LDL^T 分解，全部线弹性工况复用（5~8× 提速）
    var solverMod = (opts && opts.solverMod) || global.FrameSolver || null;
    var usePrepared = !!(solverMod && typeof solverMod.prepare === "function" &&
      typeof solverMod.solvePrepared === "function" && solverFn === solverMod.solve);
    var prep = null;
    function getPrep() {
      if (!prep && usePrepared) {
        // 确保与 3D 判定一致（若仅有面外荷载导致 3D，合并全部荷载的 3D 标志给 prepare）
        var probeLoads = {};
        active.forEach(function (cid) {
          var b = store && store[cid];
          if (b && b.nodeLoads) {
            Object.keys(b.nodeLoads).forEach(function (k) {
              var nl = b.nodeLoads[k];
              if (!nl) { return; }
              var dst = probeLoads[k] || (probeLoads[k] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
              dst.fx += Math.abs(nl.fx || 0); dst.fy += Math.abs(nl.fy || 0); dst.fz += Math.abs(nl.fz || 0);
              dst.mx += Math.abs(nl.mx || 0); dst.my += Math.abs(nl.my || 0); dst.mz += Math.abs(nl.mz || 0);
            });
          }
        });
        prep = solverMod.prepare(Object.assign({}, baseCtx, { nodeLoads: probeLoads }));
      }
      return prep;
    }

    function runOne(bucket) {
      if (usePrepared) {
        var pr = getPrep();
        if (pr) {
          return solverMod.solvePrepared(pr, {
            memLoads: bucket.memLoads,
            nodeLoads: bucket.nodeLoads,
            areaLoads: bucket.areaLoads
          });
        }
      }
      return solverFn(Object.assign({}, baseCtx, {
        memLoads: bucket.memLoads,
        nodeLoads: bucket.nodeLoads,
        areaLoads: bucket.areaLoads
      }));
    }

    active.forEach(function (cid) {
      var bucket = (store && store[cid]) ? store[cid] : emptyBucket();
      if (cid === "D" && opts && opts.autoSelfWeight) {
        bucket = applySelfWeightToBucket(bucket, baseCtx.model, baseCtx.memMat, baseCtx.memSec);
      }
      var res;
      if (cid === "D" && opts && opts.constructionSim) {
        res = solveConstructionStages(solverFn, baseCtx, bucket);
      } else {
        res = runOne(bucket);
      }
      caseAnas[cid] = res;
      if (!firstOk && res && res.ok) { firstOk = res; }
    });
    // 活载棋盘不利布置（L_A / L_B）：当开启 livePatterning 且 L 工况存在多跨活载时自动求解
    if (opts && opts.livePatterning && store && hasCaseLoads(store.L)) {
      var pats = buildLiveLoadPatterns(baseCtx.model, store.L);
      if (pats.hasPattern) {
        ["L_A", "L_B"].forEach(function (pid) {
          var pb = pats[pid];
          var resP = runOne(pb);
          if (resP && resP.ok) {
            caseAnas[pid] = resP;
            if (active.indexOf(pid) < 0) { active.push(pid); }
          }
        });
      }
    }
    return { activeIds: active, caseAnas: caseAnas, template: firstOk };
  }

  function combineAnas(caseAnas, factors, templateAna) {
    var keys = Object.keys(factors || {}).filter(function (k) {
      return Math.abs(factors[k] || 0) > 1e-12 && caseAnas && caseAnas[k] && caseAnas[k].ok;
    });
    var base = templateAna || (keys.length ? caseAnas[keys[0]] : null);
    if (!base) { return null; }

    var uLen = (base.u || []).length;
    var u = new Array(uLen).fill(0);
    keys.forEach(function (k) {
      var c = factors[k], src = caseAnas[k].u || [];
      for (var i = 0; i < uLen; i++) { u[i] += c * (src[i] || 0); }
    });

    // 合成杆件单元内力
    var elems = (base.elems || []).map(function (be, ei) {
      var axial = 0;
      var fLen = (be.forces || []).length;
      var forces = new Array(fLen);
      for (var fi = 0; fi < fLen; fi++) {
        var bf = be.forces[fi];
        var nf = { t: bf.t, S: 0, M: 0 };
        if (bf.Vy != null) { nf.Vy = 0; }
        if (bf.Vz != null) { nf.Vz = 0; }
        if (bf.My != null) { nf.My = 0; }
        if (bf.Mz != null) { nf.Mz = 0; }
        if (bf.M2 != null) { nf.M2 = 0; }
        if (bf.M3 != null) { nf.M3 = 0; }
        if (bf.T != null) { nf.T = 0; }
        forces[fi] = nf;
      }
      keys.forEach(function (k) {
        var c = factors[k];
        var se = caseAnas[k].elems && caseAnas[k].elems[ei];
        if (!se) { return; }
        axial += c * (se.axial || 0);
        for (var fi2 = 0; fi2 < fLen; fi2++) {
          var sf = se.forces && se.forces[fi2];
          if (!sf) { continue; }
          var dst = forces[fi2];
          dst.S += c * (sf.S || 0);
          dst.M += c * (sf.M || 0);
          if (dst.Vy != null) { dst.Vy += c * (sf.Vy || 0); }
          if (dst.Vz != null) { dst.Vz += c * (sf.Vz || 0); }
          if (dst.My != null) { dst.My += c * (sf.My || 0); }
          if (dst.Mz != null) { dst.Mz += c * (sf.Mz || 0); }
          if (dst.M2 != null) { dst.M2 += c * (sf.M2 || 0); }
          if (dst.M3 != null) { dst.M3 += c * (sf.M3 || 0); }
          if (dst.T != null) { dst.T += c * (sf.T || 0); }
        }
      });
      return Object.assign({}, be, { axial: axial, forces: forces });
    });

    var byMember = {};
    elems.forEach(function (el) {
      if (!byMember[el.key]) { byMember[el.key] = []; }
      byMember[el.key].push(el);
    });

    // 合成面单元应力与 6DOF 壳板弯矩/剪力（如有，solver.js 存在 ae.s 上）
    var areaElems = (base.areaElems || []).map(function (ae, ai) {
      var sx = 0, sz = 0, txz = 0, nx = 0, nz = 0, nxz = 0;
      var mx = 0, my = 0, mxy = 0, vx = 0, vy = 0;
      keys.forEach(function (k) {
        var c = factors[k];
        var sa = caseAnas[k].areaElems && caseAnas[k].areaElems[ai];
        var ss = sa && (sa.s || sa);
        if (!ss) { return; }
        sx += c * (ss.sx || 0);
        sz += c * (ss.sz != null ? ss.sz : (ss.sy || 0));
        txz += c * (ss.txz != null ? ss.txz : (ss.txy || 0));
        nx += c * (ss.nx || 0);
        nz += c * (ss.nz != null ? ss.nz : (ss.ny || 0));
        nxz += c * (ss.nxz != null ? ss.nxz : (ss.nxy || 0));
        mx += c * (ss.mx || 0);
        my += c * (ss.my || 0);
        mxy += c * (ss.mxy || 0);
        vx += c * (ss.vx || 0);
        vy += c * (ss.vy || 0);
      });
      var vm = Math.sqrt(Math.max(0, sx * sx - sx * sz + sz * sz + 3 * txz * txz));
      var avg = 0.5 * (sx + sz), rad = Math.hypot(0.5 * (sx - sz), txz);
      var sObj = {
        sx: sx, sz: sz, sy: sz, txz: txz, txy: txz,
        nx: nx, nz: nz, ny: nz, nxz: nxz, nxy: nxz,
        mx: mx, my: my, mxy: mxy, vx: vx, vy: vy,
        vm: vm, s1: avg + rad, s2: avg - rad
      };
      return Object.assign({}, ae, { s: sObj });
    });
    var areaNodal = (base.areaNodal || []).map(function (an, ni) {
      if (!an) { return an; }
      var sx = 0, sz = 0, txz = 0, nx = 0, nz = 0, nxz = 0;
      keys.forEach(function (k) {
        var c = factors[k];
        var sn = caseAnas[k].areaNodal && caseAnas[k].areaNodal[ni];
        if (!sn) { return; }
        sx += c * (sn.sx || 0);
        sz += c * (sn.sz != null ? sn.sz : (sn.sy || 0));
        txz += c * (sn.txz != null ? sn.txz : (sn.txy || 0));
        nx += c * (sn.nx || 0);
        nz += c * (sn.nz != null ? sn.nz : (sn.ny || 0));
        nxz += c * (sn.nxz != null ? sn.nxz : (sn.nxy || 0));
      });
      var vm = Math.sqrt(Math.max(0, sx * sx - sx * sz + sz * sz + 3 * txz * txz));
      var avg = 0.5 * (sx + sz), rad = Math.hypot(0.5 * (sx - sz), txz);
      return Object.assign({}, an, {
        sx: sx, sz: sz, sy: sz, txz: txz, txy: txz,
        nx: nx, nz: nz, ny: nz, nxz: nxz, nxy: nxz,
        vm: vm, s1: avg + rad, s2: avg - rad
      });
    });

    // 统计极值 res
    var st = (base.all && base.all.length && uLen >= base.all.length * 6 - 1e-9) ? 6 : 3;
    var maxDisp = 0, roof = 0, maxZ = -1e18;
    (base.nodes || []).forEach(function (n) {
      var z = isFinite(n.z) ? n.z : (n.y || 0);
      if (z > maxZ) { maxZ = z; }
    });
    (base.nodes || []).forEach(function (n) {
      var gi = base.idx[n.id];
      if (gi === undefined) { return; }
      var ux = u[st * gi] || 0;
      var uy = st === 6 ? (u[st * gi + 1] || 0) : 0;
      var uz = st === 6 ? (u[st * gi + 2] || 0) : (u[st * gi + 1] || 0);
      var dmm = Math.hypot(ux, uy, uz) * 1000;
      if (dmm > maxDisp) { maxDisp = dmm; }
      var z = isFinite(n.z) ? n.z : (n.y || 0);
      if (Math.abs(z - maxZ) < 1e-6 && Math.abs(ux * 1000) > Math.abs(roof)) {
        roof = ux * 1000;
      }
    });
    var maxM = 0, maxV = 0, maxN = 0, maxVM = 0, maxSX = 0;
    elems.forEach(function (el) {
      if (Math.abs(el.axial || 0) > maxN) { maxN = Math.abs(el.axial || 0); }
      (el.forces || []).forEach(function (p) {
        var mAbs = Math.max(Math.abs(p.M || 0), Math.abs(p.My || 0), Math.abs(p.Mz || 0));
        var vAbs = Math.max(Math.abs(p.S || 0), Math.abs(p.Vy || 0), Math.abs(p.Vz || 0));
        if (mAbs > maxM) { maxM = mAbs; }
        if (vAbs > maxV) { maxV = vAbs; }
      });
    });
    areaElems.forEach(function (ae) {
      var ss = ae.s || ae;
      if (Math.abs(ss.vm || 0) > maxVM) { maxVM = Math.abs(ss.vm || 0); }
      if (Math.abs(ss.sx || 0) > maxSX) { maxSX = Math.abs(ss.sx || 0); }
    });

    // 线性叠加支座反力与外荷载静力平衡（如有）
    var reactions = null;
    if (keys.some(function (k) { return caseAnas[k] && caseAnas[k].reactions; })) {
      reactions = { extFx: 0, extFy: 0, extFz: 0, rx: 0, ry: 0, rz: 0, rmx: 0, rmy: 0, rmz: 0, errFx: 0, errFy: 0, errFz: 0, byNode: {} };
      keys.forEach(function (k) {
        var c = factors[k], sr = caseAnas[k] && caseAnas[k].reactions;
        if (!sr) { return; }
        ["extFx", "extFy", "extFz", "rx", "ry", "rz", "rmx", "rmy", "rmz"].forEach(function (f) {
          reactions[f] += c * (sr[f] || 0);
        });
        if (sr.byNode) {
          Object.keys(sr.byNode).forEach(function (nid) {
            if (!reactions.byNode[nid]) { reactions.byNode[nid] = { rx: 0, ry: 0, rz: 0, rmx: 0, rmy: 0, rmz: 0 }; }
            var bn = sr.byNode[nid], dst = reactions.byNode[nid];
            ["rx", "ry", "rz", "rmx", "rmy", "rmz"].forEach(function (f) { dst[f] += c * (bn[f] || 0); });
          });
        }
      });
      reactions.errFx = reactions.extFx + reactions.rx;
      reactions.errFy = reactions.extFy + reactions.ry;
      reactions.errFz = reactions.extFz + reactions.rz;
    }

    return Object.assign({}, base, {
      u: u, elems: elems, byMember: byMember, areaElems: areaElems, areaNodal: areaNodal,
      reactions: reactions || base.reactions,
      res: Object.assign({}, base.res || {}, {
        roof: roof, maxDisp: maxDisp, maxM: maxM, maxV: maxV, maxN: maxN, maxVM: maxVM, maxSX: maxSX
      })
    });
  }

  /* ---------------- 杆件加密站位全组合采样 ---------------- */

  function sampleMemberFromAna(anaObj, mid, x) {
    var els = anaObj && anaObj.byMember ? anaObj.byMember[mid] : null;
    if (!els || !els.length) { return { N: 0, V: 0, M: 0, Vy: 0, Vz: 0, My: 0, Mz: 0, T: 0 }; }
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (x >= el.xa - 1e-7 && x <= el.xa + el.Lsub + 1e-7) {
        var t = Math.max(0, Math.min(el.Lsub, x - el.xa));
        var f = el.forces || [];
        var nSeg = Math.max(1, f.length - 1);
        var tt = (el.Lsub > 1e-12 ? t / el.Lsub : 0) * nSeg;
        var i0 = Math.floor(tt), i1 = Math.min(nSeg, i0 + 1), fr = tt - i0;
        var p0 = f[i0] || {}, p1 = f[i1] || p0;
        function lin(g) { return (p0[g] || 0) + ((p1[g] || 0) - (p0[g] || 0)) * fr; }
        var Mz = (p0.Mz != null) ? lin("Mz") : ((p0.M3 != null) ? lin("M3") : lin("M"));
        var My = (p0.My != null) ? lin("My") : ((p0.M2 != null) ? lin("M2") : 0);
        var Vy = (p0.Vy != null) ? lin("Vy") : lin("S");
        var Vz = (p0.Vz != null) ? lin("Vz") : 0;
        var T = (p0.T != null) ? lin("T") : 0;
        return { N: el.axial || 0, V: Vy, M: Mz, Vy: Vy, Vz: Vz, My: My, Mz: Mz, T: T };
      }
    }
    return { N: 0, V: 0, M: 0, Vy: 0, Vz: 0, My: 0, Mz: 0, T: 0 };
  }

  // 采样杆件局部横向相对挠度（相对于两端连线，mm；支持 2D/3D 任意空间方向），用于规范挠度校核参考
  function sampleMemberMaxRelDeflMm(anaObj, m, nodesMap) {
    if (!anaObj || !anaObj.idx || !anaObj.u || !m) { return 0; }
    var els = anaObj.byMember && anaObj.byMember[m.id];
    if (!els || !els.length) { return 0; }
    var A = nodesMap[m.a], B = nodesMap[m.b];
    if (!A || !B) { return 0; }
    var ay = isFinite(A.z) ? (A.y || 0) : 0, by = isFinite(B.z) ? (B.y || 0) : 0;
    var az = isFinite(A.z) ? A.z : (A.y || 0), bz = isFinite(B.z) ? B.z : (B.y || 0);
    var dx = B.x - A.x, dy = by - ay, dz = bz - az, L = Math.hypot(dx, dy, dz);
    if (L < 1e-9) { return 0; }
    var ex = dx / L, ey = dy / L, ez = dz / L;
    var st = (anaObj.all && anaObj.all.length && anaObj.u.length >= anaObj.all.length * 6 - 1e-9) ? 6 : 3;
    function nodeDisp(gid) {
      if (gid === undefined || gid === null) { return [0, 0, 0]; }
      var ux = anaObj.u[st * gid] || 0;
      var uy = st === 6 ? (anaObj.u[st * gid + 1] || 0) : 0;
      var uz = st === 6 ? (anaObj.u[st * gid + 2] || 0) : (anaObj.u[st * gid + 1] || 0);
      return [ux, uy, uz];
    }
    var dA = nodeDisp(anaObj.idx[m.a]), dB = nodeDisp(anaObj.idx[m.b]);
    var maxRel = 0;
    els.forEach(function (el) {
      [el.a, el.b].forEach(function (gid, idx) {
        var x = idx === 0 ? el.xa : (el.xa + el.Lsub);
        var t = x / L;
        var dd = nodeDisp(gid);
        var rx = dd[0] - (dA[0] + (dB[0] - dA[0]) * t);
        var ry = dd[1] - (dA[1] + (dB[1] - dA[1]) * t);
        var rz = dd[2] - (dA[2] + (dB[2] - dA[2]) * t);
        var axial = rx * ex + ry * ey + rz * ez;
        var tx = rx - axial * ex, ty = ry - axial * ey, tz = rz - axial * ez;
        var rel = Math.hypot(tx, ty, tz) * 1000;
        if (rel > maxRel) { maxRel = rel; }
      });
    });
    return maxRel;
  }

  /**
   * 为单根杆件生成加密采样站位（默认 25 站，确保包含 0, 0.25L, 0.5L, 0.75L, L 及所有集中力点）
   * 返回：{ xs:[...], stations:[{ x, ratio, zone:"L"|"M"|"R", uls:[{comboId,comboName,seismic,N,V,M,Vy,Vz,My,Mz,T}], slsk:[...], slsq:[...], env:{Mmax,Mmin,Vmax,Nmax,Nmin,...} }] }
   */
  function sampleMemberCombinations(caseAnas, combos, mid, L, extraXs, nSamples) {
    var N = Math.max(12, nSamples || 24);
    var rawXs = [0, 0.25 * L, 0.5 * L, 0.75 * L, L];
    for (var i = 0; i <= N; i++) { rawXs.push(L * i / N); }
    (extraXs || []).forEach(function (x) {
      if (isFinite(x) && x >= 0 && x <= L) {
        rawXs.push(Math.max(0, x - 1e-4));
        rawXs.push(x);
        rawXs.push(Math.min(L, x + 1e-4));
      }
    });
    rawXs.sort(function (a, b) { return a - b; });
    var xs = [];
    rawXs.forEach(function (x) {
      if (!xs.length || Math.abs(x - xs[xs.length - 1]) > 1e-5) { xs.push(x); }
    });

    var caseKeys = Object.keys(caseAnas || {}).filter(function (k) { return caseAnas[k] && caseAnas[k].ok; });
    var activeCombos = (combos || []).filter(function (c) { return c.enabled !== false; });
    var stations = xs.map(function (x) {
      var ratio = L > 1e-9 ? x / L : 0;
      // 方案 A：左 [0, 0.25L]，中 [0.25L, 0.75L]，右 [0.75L, L]（边界点归入两端和跨中时在分区筛选时精确处理）
      var zone = ratio <= 0.25 + 1e-7 ? "L" : (ratio >= 0.75 - 1e-7 ? "R" : "M");
      var byCase = {};
      caseKeys.forEach(function (cid) { byCase[cid] = sampleMemberFromAna(caseAnas[cid], mid, x); });

      function evalCombo(cb) {
        var Nv = 0, Vy = 0, Vz = 0, My = 0, Mz = 0, T = 0;
        var fac = cb.factors || {};
        caseKeys.forEach(function (cid) {
          var k = fac[cid];
          if (!k) { return; }
          var s = byCase[cid];
          Nv += k * s.N; Vy += k * s.Vy; Vz += k * s.Vz;
          My += k * s.My; Mz += k * s.Mz; T += k * s.T;
        });
        return {
          comboId: cb.id, comboName: cb.name, formula: cb.formula, seismic: !!cb.seismic,
          N: Nv, V: Vy, M: Mz, Vy: Vy, Vz: Vz, My: My, Mz: Mz, T: T
        };
      }

      var uls = [], slsk = [], slsq = [];
      activeCombos.forEach(function (cb) {
        var v = evalCombo(cb);
        if (cb.category === "ULS") { uls.push(v); }
        else if (cb.category === "SLS-k") { slsk.push(v); }
        else if (cb.category === "SLS-q") { slsq.push(v); }
      });

      // ULS 包络
      var Mmax = -1e18, Mmin = 1e18, Vmax = 0, Vpos = 0, Vneg = 0, Nmax = -1e18, Nmin = 1e18;
      var MmaxC = null, MminC = null, VmaxC = null;
      uls.forEach(function (v) {
        if (v.M > Mmax) { Mmax = v.M; MmaxC = v; }
        if (v.M < Mmin) { Mmin = v.M; MminC = v; }
        if (Math.abs(v.V) >= Vmax) { Vmax = Math.abs(v.V); VmaxC = v; }
        if (v.V > Vpos) { Vpos = v.V; }
        if (v.V < Vneg) { Vneg = v.V; }
        if (v.N > Nmax) { Nmax = v.N; }
        if (v.N < Nmin) { Nmin = v.N; }
      });
      if (!uls.length) { Mmax = 0; Mmin = 0; Nmax = 0; Nmin = 0; }

      // SLS-k / SLS-q 包络（用于挠度裂缝）
      var MkMax = 0, MkMin = 0, MqMax = 0, MqMin = 0;
      slsk.forEach(function (v) { if (v.M > MkMax) { MkMax = v.M; } if (v.M < MkMin) { MkMin = v.M; } });
      slsq.forEach(function (v) { if (v.M > MqMax) { MqMax = v.M; } if (v.M < MqMin) { MqMin = v.M; } });

      return {
        x: x, ratio: ratio, zone: zone, byCase: byCase,
        uls: uls, slsk: slsk, slsq: slsq,
        env: {
          Mmax: Mmax, Mmin: Mmin, MmaxCombo: MmaxC, MminCombo: MminC,
          Vmax: Vmax, Vpos: Vpos, Vneg: Vneg, VmaxCombo: VmaxC,
          Nmax: Nmax, Nmin: Nmin,
          MkMax: MkMax, MkMin: MkMin, MqMax: MqMax, MqMin: MqMin
        }
      };
    });

    return { xs: xs, stations: stations };
  }

  var api = {
    CASE_ORDER: CASE_ORDER,
    STANDARD_CASES: STANDARD_CASES,
    emptyBucket: emptyBucket,
    createEmptyStore: createEmptyStore,
    normalizeStore: normalizeStore,
    countCaseItems: countCaseItems,
    hasCaseLoads: hasCaseLoads,
    activeCaseIds: activeCaseIds,
    applySelfWeightToBucket: applySelfWeightToBucket,
    windHeightFactor: windHeightFactor,
    generateWindLoads: generateWindLoads,
    buildLiveLoadPatterns: buildLiveLoadPatterns,
    solveConstructionStages: solveConstructionStages,
    formatComboFormula: formatComboFormula,
    generateCombos: generateCombos,
    solveAllCases: solveAllCases,
    combineAnas: combineAnas,
    sampleMemberFromAna: sampleMemberFromAna,
    sampleMemberMaxRelDeflMm: sampleMemberMaxRelDeflMm,
    sampleMemberCombinations: sampleMemberCombinations
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameLoadCases = api;
})(typeof window !== "undefined" ? window : globalThis);
