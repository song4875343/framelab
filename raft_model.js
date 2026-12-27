/* FrameLab 筏板基础核心引擎（零 DOM，支持浏览器与 Node.js 无头运行）
 * ------------------------------------------------------------------
 * 依据规范：
 *   - GB 50007-2011《建筑地基基础设计规范》（承载力深宽修正 §5.2.4、沉降 §5.3、抗浮 §5.4.3）
 *   - JGJ 6-2011《高层建筑筏形与箱形基础技术规范》（偏心距 §5.1.3、受冲切 §6.2.2~6.2.3、受剪 §6.2.4）
 *   - JGJ 94-2008《建筑桩基技术规范》（单桩承载力与桩筏刚度）
 *   - GB 50010-2010(2015)《混凝土结构设计规范》（配筋、局部受压 §6.6、裂缝宽度 §7.1）
 *   - GB 55003-2021《建筑与市政地基基础通用规范》
 *
 * 力学模型：
 *   - 复用 FrameSolver 3D 6-DOF Mindlin-Reissner 厚板壳单元 + Winkler 面弹簧（叠加桩/锚杆点弹簧）
 *   - 可选地基梁（与筏板共节点连接）
 *   - 单位统一：长度 m，力 kN，弯矩 kN·m（板弯矩 kN·m/m），剪力 kN/m，应力/反力 kPa，基床系数 kN/m³，沉降 mm
 */
(function (global) {
  "use strict";

  var VERSION = "1.0.0";

  var CONC = {
    C25: { label: "C25", fcu: 25, fc: 11.9, ft: 1.27, ftk: 1.78, E: 2.80e7, nu: 0.20 },
    C30: { label: "C30", fcu: 30, fc: 14.3, ft: 1.43, ftk: 2.01, E: 3.00e7, nu: 0.20 },
    C35: { label: "C35", fcu: 35, fc: 16.7, ft: 1.57, ftk: 2.20, E: 3.15e7, nu: 0.20 },
    C40: { label: "C40", fcu: 40, fc: 19.1, ft: 1.71, ftk: 2.39, E: 3.25e7, nu: 0.20 },
    C45: { label: "C45", fcu: 45, fc: 21.1, ft: 1.80, ftk: 2.51, E: 3.35e7, nu: 0.20 },
    C50: { label: "C50", fcu: 50, fc: 23.1, ft: 1.89, ftk: 2.64, E: 3.45e7, nu: 0.20 },
    C55: { label: "C55", fcu: 55, fc: 25.3, ft: 1.96, ftk: 2.74, E: 3.55e7, nu: 0.20 },
    C60: { label: "C60", fcu: 60, fc: 27.5, ft: 2.04, ftk: 2.85, E: 3.60e7, nu: 0.20 }
  };

  var REBAR = {
    HRB335: { label: "HRB335", fy: 300, Es: 2.0e5, tag: "B" },
    HRB400: { label: "HRB400", fy: 360, Es: 2.0e5, tag: "C" },
    HRB500: { label: "HRB500", fy: 435, Es: 2.0e5, tag: "E" }
  };

  var SOIL_PRESETS = {
    fill:     { label: "素填土",   k: 8000,   fak: 90,  etaB: 0.0, etaD: 1.0, gamma: 17.5, gammaM: 17.5, Es: 4.0 },
    softClay: { label: "软粘土",   k: 10000,  fak: 110, etaB: 0.0, etaD: 1.0, gamma: 18.0, gammaM: 18.0, Es: 5.5 },
    clay:     { label: "粉质粘土", k: 20000,  fak: 180, etaB: 0.3, etaD: 1.6, gamma: 18.5, gammaM: 18.0, Es: 10.0 },
    silt:     { label: "粉土",     k: 25000,  fak: 200, etaB: 0.5, etaD: 2.0, gamma: 18.8, gammaM: 18.5, Es: 12.0 },
    sand:     { label: "中粗砂",   k: 35000,  fak: 260, etaB: 2.0, etaD: 3.0, gamma: 19.5, gammaM: 19.0, Es: 18.0 },
    gravel:   { label: "卵砾石",   k: 55000,  fak: 360, etaB: 3.0, etaD: 4.4, gamma: 20.5, gammaM: 19.5, Es: 28.0 },
    rock:     { label: "强风化岩", k: 100000, fak: 500, etaB: 0.0, etaD: 0.0, gamma: 22.5, gammaM: 20.0, Es: 65.0 }
  };

  var BAR_DIAS = [12, 14, 16, 18, 20, 22, 25, 28, 32];
  var BAR_SPACINGS = [100, 120, 150, 180, 200];

  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clone(x) { return x == null ? null : JSON.parse(JSON.stringify(x)); }
  function round2(v) { return Math.round(v * 100) / 100; }
  function round3(v) { return Math.round(v * 1000) / 1000; }
  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  /* ================= 1. 数据结构与参数计算 ================= */

  function computeBearingCapacity(params) {
    var p = params || {};
    var fak = Math.max(0, num(p.fak, 180));
    var etaB = Math.max(0, num(p.etaB, 0.3));
    var etaD = Math.max(0, num(p.etaD, 1.6));
    var gamma = Math.max(0, num(p.gamma, 18.5));
    var gammaM = Math.max(0, num(p.gammaM, 18.0));
    var bRaw = Math.max(0.5, num(p.bRef, 6.0));
    var bUse = clamp(bRaw, 3.0, 6.0);
    var dUse = Math.max(0.5, num(p.embedDepth, 2.0));
    var fa = fak + etaB * gamma * (bUse - 3.0) + etaD * gammaM * (dUse - 0.5);
    var formula = "fa = fak + ηb·γ·(b-3) + ηd·γm·(d-0.5) = " +
      fak.toFixed(1) + " + " + etaB.toFixed(2) + "×" + gamma.toFixed(1) + "×(" + bUse.toFixed(1) + "-3) + " +
      etaD.toFixed(2) + "×" + gammaM.toFixed(1) + "×(" + dUse.toFixed(2) + "-0.5) = " + fa.toFixed(1) + " kPa";
    return { fa: round2(fa), faMax: round2(fa * 1.2), bUse: bUse, dUse: dUse, formula: formula };
  }

  function defaultParams() {
    var p = {
      conc: "C35",
      rebar: "HRB400",
      coverBottom: 50,
      coverTop: 25,
      embedDepth: 2.0,
      groundElev: 0.0,
      zBottom: -2.0,
      soilType: "clay",
      fak: 180,
      etaB: 0.3,
      etaD: 1.6,
      gamma: 18.5,
      gammaM: 18.0,
      bRef: 6.0,
      fa: 0,
      k: 20000,
      waterLevel: -1.5,
      kwMin: 1.05,
      overburden: 15.0,
      includeSelfWeight: true,
      includeBuoyancy: false,
      considerSuperStiff: false,
      superStiffRatio: 0.3,
      noTensionSoil: false,
      colRigidZone: false,
      varSubgradeK: false,
      psiS: 0.4,
      combos: { sls: true, uls: true, quasi: true, antiFloat: true },
      psiQ: 0.5,
      gammaG: 1.3,
      gammaQ: 1.5,
      gammaW: 1.5,
      gammaE: 1.4,
      crackLimit: 0.30,
      Es: 10.0,
      znDepth: 15.0,
      solverEngine: "local"
    };
    p.fa = computeBearingCapacity(p).fa;
    return p;
  }

  function createFoundation(init) {
    var base = {
      version: 1,
      params: defaultParams(),
      rafts: [],
      piers: [],
      thickenZones: [],
      sumps: [],
      postPourStrips: [],
      kZones: [],
      beams: [],
      piles: [],
      strips: [],
      loads: {
        fromSuper: true,
        superSumN: 0,
        superPoints: [],
        extra: []
      },
      mesh: {
        size: 1.0,
        mode: "auto",
        forceColNodes: true,
        elemOverrides: {},
        data: null
      },
      cuts: [],
      rebarPlan: {
        strategy: "p70",
        peakReduction: false,
        crackAutoIterate: true,
        baseXBot: { dia: 16, spacing: 150 },
        baseYBot: { dia: 16, spacing: 150 },
        baseXTop: { dia: 14, spacing: 150 },
        baseYTop: { dia: 14, spacing: 150 },
        customBase: {
          xBot: { dia: 16, spacing: 150 },
          yBot: { dia: 16, spacing: 150 },
          xTop: { dia: 14, spacing: 150 },
          yTop: { dia: 14, spacing: 150 }
        },
        userZoneEdits: {},
        manualZones: [],
        grouped: null
      },
      stepState: {
        activeStep: 1,
        completed: {},
        dirtyFrom: null
      },
      checks: null,
      results: null
    };
    if (init && typeof init === "object") {
      if (init.params) { Object.assign(base.params, init.params); }
      base.params.fa = computeBearingCapacity(base.params).fa;
      ["rafts", "piers", "thickenZones", "sumps", "postPourStrips", "kZones", "beams", "piles", "strips", "cuts"].forEach(function (k) {
        if (Array.isArray(init[k])) { base[k] = clone(init[k]); }
      });
      if (init.loads) {
        base.loads = Object.assign(base.loads, clone(init.loads));
        if (!Array.isArray(base.loads.superPoints)) { base.loads.superPoints = []; }
        if (!Array.isArray(base.loads.extra)) { base.loads.extra = []; }
      }
      if (init.mesh) { base.mesh = Object.assign(base.mesh, clone(init.mesh)); }
      if (init.rebarPlan) { base.rebarPlan = Object.assign(base.rebarPlan, clone(init.rebarPlan)); }
      if (init.stepState) { base.stepState = Object.assign(base.stepState, clone(init.stepState)); }
      if (init.checks) { base.checks = clone(init.checks); }
      if (init.results) { base.results = clone(init.results); }
    }
    return base;
  }

  function markDirty(fnd, fromStep) {
    if (!fnd) { return; }
    if (!fnd.stepState) { fnd.stepState = { activeStep: 1, completed: {}, dirtyFrom: null }; }
    var cur = fnd.stepState.dirtyFrom;
    if (cur == null || fromStep < cur) { fnd.stepState.dirtyFrom = fromStep; }
    for (var s = fromStep; s <= 6; s++) {
      if (fnd.stepState.completed) { delete fnd.stepState.completed[s]; }
    }
    if (fromStep <= 4 && fnd.mesh) { fnd.mesh.data = null; }
    if (fromStep <= 5) { fnd.results = null; }
  }

  function getActiveSuperPoints(fnd) {
    return ((fnd && fnd.loads && fnd.loads.superPoints) || []).filter(function (sp) { return !sp.deleted; });
  }

  function recalcSuperSumN(fnd, refCaseId) {
    if (!fnd || !fnd.loads) { return 0; }
    var cid = refCaseId || "D";
    var sumN = 0;
    getActiveSuperPoints(fnd).forEach(function (sp) {
      var c = sp.cases && (sp.cases[cid] || sp.cases.D);
      if (c) { sumN += num(c.N, 0); }
    });
    fnd.loads.extractedSumN = round2(sumN);
    var sup = num(fnd.loads.superSumN, 0);
    fnd.loads.sumNDiffPct = Math.abs(sup) > 1e-6 ? round3(Math.abs(sumN - sup) / Math.abs(sup) * 100) : 0;
    return fnd.loads.extractedSumN;
  }

  function getFoundationComboDefs(fnd) {
    var p = (fnd && fnd.params) || defaultParams();
    var gG = num(p.gammaG, 1.3), gQ = num(p.gammaQ, 1.5), psiQ = num(p.psiQ, 0.5);
    var gW = num(p.gammaW, 1.5), gE = num(p.gammaE, 1.4);
    var defs = [
      { id: "SLS", name: "标准组合 (D+L)", kind: "sls", terms: [{ caseId: "D", factor: 1.0 }, { caseId: "L", factor: 1.0 }] },
      { id: "QP", name: "准永久组合 (D+" + psiQ + "L)", kind: "quasi", terms: [{ caseId: "D", factor: 1.0 }, { caseId: "L", factor: psiQ }] },
      { id: "ULS", name: "基本组合 (" + gG + "D+" + gQ + "L)", kind: "uls", terms: [{ caseId: "D", factor: gG }, { caseId: "L", factor: gQ }] },
      { id: "ULS_WX", name: "基本组合+Wx (" + gG + "D+" + round2(gQ * 0.7) + "L+" + gW + "Wx)", kind: "uls", terms: [{ caseId: "D", factor: gG }, { caseId: "L", factor: round3(gQ * 0.7) }, { caseId: "Wx", factor: gW }] },
      { id: "ULS_WY", name: "基本组合+Wy (" + gG + "D+" + round2(gQ * 0.7) + "L+" + gW + "Wy)", kind: "uls", terms: [{ caseId: "D", factor: gG }, { caseId: "L", factor: round3(gQ * 0.7) }, { caseId: "Wy", factor: gW }] },
      { id: "ULS_EX", name: "地震组合+Ex (1.2D+0.6L+" + gE + "Ex)", kind: "uls", terms: [{ caseId: "D", factor: 1.2 }, { caseId: "L", factor: 0.6 }, { caseId: "Ex", factor: gE }] },
      { id: "ULS_EY", name: "地震组合+Ey (1.2D+0.6L+" + gE + "Ey)", kind: "uls", terms: [{ caseId: "D", factor: 1.2 }, { caseId: "L", factor: 0.6 }, { caseId: "Ey", factor: gE }] },
      { id: "AF", name: "抗浮组合 (1.0D+1.0浮)", kind: "af", terms: [{ caseId: "D", factor: 1.0 }, { caseId: "BUOY", factor: 1.0 }] },
      { id: "ULS_AF", name: "抗浮基本组合 (1.0D+1.35浮)", kind: "uls", terms: [{ caseId: "D", factor: 1.0 }, { caseId: "BUOY", factor: 1.35 }] }
    ];
    return defs;
  }

  function evalSuperPointCombo(sp, comboDef) {
    var out = { N: 0, Mx: 0, My: 0, Vx: 0, Vy: 0 };
    if (!sp || !comboDef || !Array.isArray(comboDef.terms)) { return out; }
    comboDef.terms.forEach(function (tm) {
      if (!tm || !tm.factor || tm.caseId === "BUOY") { return; }
      var c = sp.cases && sp.cases[tm.caseId];
      if (!c) { return; }
      out.N += num(c.N, 0) * tm.factor;
      out.Mx += num(c.Mx, 0) * tm.factor;
      out.My += num(c.My, 0) * tm.factor;
      out.Vx += num(c.Vx, 0) * tm.factor;
      out.Vy += num(c.Vy, 0) * tm.factor;
    });
    out.N = round2(out.N); out.Mx = round2(out.Mx); out.My = round2(out.My);
    out.Vx = round2(out.Vx); out.Vy = round2(out.Vy);
    return out;
  }

  function modifySuperPointLoad(fnd, spId, caseId, patch) {
    if (!fnd || !fnd.loads || !fnd.loads.superPoints) { return null; }
    var sp = fnd.loads.superPoints.find(function (x) { return x.id === spId; });
    if (!sp) { return null; }
    var cid = caseId || "D";
    sp.cases = sp.cases || {};
    sp.origCases = sp.origCases || {};
    sp.modifiedCases = sp.modifiedCases || {};
    var prev = sp.cases[cid] || { N: 0, Mx: 0, My: 0, Vx: 0, Vy: 0 };
    if (!sp.origCases[cid]) {
      sp.origCases[cid] = { N: num(prev.N, 0), Mx: num(prev.Mx, 0), My: num(prev.My, 0), Vx: num(prev.Vx, 0), Vy: num(prev.Vy, 0) };
    }
    sp.cases[cid] = {
      N: patch.N != null ? round2(num(patch.N, prev.N)) : num(prev.N, 0),
      Mx: patch.Mx != null ? round2(num(patch.Mx, prev.Mx)) : num(prev.Mx, 0),
      My: patch.My != null ? round2(num(patch.My, prev.My)) : num(prev.My, 0),
      Vx: patch.Vx != null ? round2(num(patch.Vx, prev.Vx)) : num(prev.Vx, 0),
      Vy: patch.Vy != null ? round2(num(patch.Vy, prev.Vy)) : num(prev.Vy, 0)
    };
    sp.modifiedCases[cid] = true;
    recalcSuperSumN(fnd);
    markDirty(fnd, 5);
    return sp;
  }

  function resetSuperPointLoad(fnd, spId, caseId) {
    if (!fnd || !fnd.loads || !fnd.loads.superPoints) { return null; }
    var sp = fnd.loads.superPoints.find(function (x) { return x.id === spId; });
    if (!sp || !sp.origCases) { return null; }
    var cid = caseId || "D";
    if (sp.origCases[cid]) {
      sp.cases = sp.cases || {};
      sp.cases[cid] = clone(sp.origCases[cid]);
      if (sp.modifiedCases) { delete sp.modifiedCases[cid]; }
      recalcSuperSumN(fnd);
      markDirty(fnd, 5);
    }
    return sp;
  }

  function setSuperPointDeleted(fnd, spIds, deleted) {
    if (!fnd || !fnd.loads || !fnd.loads.superPoints) { return 0; }
    var idSet = {};
    (Array.isArray(spIds) ? spIds : [spIds]).forEach(function (id) { idSet[id] = true; });
    var cnt = 0;
    fnd.loads.superPoints.forEach(function (sp) {
      if (idSet[sp.id]) {
        sp.deleted = !!deleted;
        cnt++;
      }
    });
    if (cnt > 0) {
      recalcSuperSumN(fnd);
      markDirty(fnd, 4);
    }
    return cnt;
  }

  function addCustomSuperPoint(fnd, spec) {
    if (!fnd || !spec) { return null; }
    fnd.loads = fnd.loads || { fromSuper: false, superSumN: 0, superPoints: [], extra: [] };
    fnd.loads.superPoints = fnd.loads.superPoints || [];
    var kind = spec.kind === "wall" ? "wall" : "col";
    var prefix = kind === "wall" ? "W" : "C";
    var maxNum = 0;
    fnd.loads.superPoints.forEach(function (sp) {
      var m = String(sp.id || "").match(/^[A-Za-z]+(\d+)$/);
      if (m) { maxNum = Math.max(maxNum, Number(m[1])); }
    });
    var id = spec.id || (prefix + (maxNum + 1));
    var cid = spec.caseId || "D";
    var cases = spec.cases ? clone(spec.cases) : {};
    if (!cases[cid]) {
      cases[cid] = {
        N: round2(num(spec.N, 1000)),
        Mx: round2(num(spec.Mx, 0)),
        My: round2(num(spec.My, 0)),
        Vx: round2(num(spec.Vx, 0)),
        Vy: round2(num(spec.Vy, 0))
      };
    }
    var sp = null;
    if (kind === "wall") {
      var x1 = round3(num(spec.x1, num(spec.x, 0) - 1.5));
      var y1 = round3(num(spec.y1, num(spec.y, 0)));
      var x2 = round3(num(spec.x2, num(spec.x, 0) + 1.5));
      var y2 = round3(num(spec.y2, num(spec.y, 0)));
      var t = Math.max(0.15, round3(num(spec.t, 0.25)));
      var L = Math.max(0.2, Math.hypot(x2 - x1, y2 - y1));
      var isHoriz = Math.abs(x2 - x1) >= Math.abs(y2 - y1);
      sp = {
        id: id,
        label: spec.label || ("新建墙 " + id),
        kind: "wall",
        isCustom: true,
        deleted: false,
        x: round3(0.5 * (x1 + x2)),
        y: round3(0.5 * (y1 + y2)),
        x1: x1, y1: y1, x2: x2, y2: y2,
        t: t, len: round3(L),
        bx: round3(isHoriz ? Math.max(t, Math.abs(x2 - x1)) : t),
        by: round3(isHoriz ? t : Math.max(t, Math.abs(y2 - y1))),
        cases: cases,
        modifiedCases: {}
      };
    } else {
      sp = {
        id: id,
        label: spec.label || ("新建柱 " + id),
        kind: "col",
        isCustom: true,
        deleted: false,
        x: round3(num(spec.x, 0)),
        y: round3(num(spec.y, 0)),
        bx: Math.max(0.2, round3(num(spec.bx, 0.5))),
        by: Math.max(0.2, round3(num(spec.by, 0.5))),
        cases: cases,
        modifiedCases: {}
      };
    }
    fnd.loads.superPoints.push(sp);
    if (fnd.stepState && fnd.stepState.completed) { fnd.stepState.completed[2] = true; }
    recalcSuperSumN(fnd);
    markDirty(fnd, 4);
    return sp;
  }

  function recomputeMeshNodalK(meshData, fallbackK) {
    if (!meshData || !Array.isArray(meshData.nodes) || !Array.isArray(meshData.elems)) { return; }
    var nodeById = {};
    meshData.nodes.forEach(function (n) {
      n.areaTrib = 0;
      n.kSum = 0;
      nodeById[n.id] = n;
    });
    meshData.elems.forEach(function (el) {
      var ns = el.nodes || [];
      var nn = Math.max(1, ns.length);
      var aPart = num(el.area, 0) / nn;
      var kPart = num(el.k, fallbackK || 20000) * aPart;
      for (var i = 0; i < ns.length; i++) {
        var nd = nodeById[ns[i]];
        if (nd) {
          nd.areaTrib += aPart;
          nd.kSum += kPart;
        }
      }
    });
    meshData.nodes.forEach(function (n) {
      n.kEff = n.areaTrib > 1e-9 ? n.kSum / n.areaTrib : num(fallbackK, 20000);
    });
  }

  function applyMeshElemOverride(fnd, elemIds, patch) {
    if (!fnd || !fnd.mesh || !fnd.mesh.data || !patch) { return 0; }
    var idSet = {};
    (Array.isArray(elemIds) ? elemIds : [elemIds]).forEach(function (id) { idSet[id] = true; });
    fnd.mesh.elemOverrides = fnd.mesh.elemOverrides || {};
    var cnt = 0;
    fnd.mesh.data.elems.forEach(function (el) {
      if (!idSet[el.id]) { return; }
      var ov = fnd.mesh.elemOverrides[el.id] || {};
      if (patch.k != null && isFinite(Number(patch.k)) && Number(patch.k) > 0) {
        el.k = round2(Number(patch.k));
        ov.k = el.k;
      }
      if (patch.h != null && isFinite(Number(patch.h)) && Number(patch.h) > 0.05) {
        el.h = round3(Number(patch.h));
        ov.h = el.h;
      }
      if (patch.zBottom != null && isFinite(Number(patch.zBottom))) {
        el.zBottom = round3(Number(patch.zBottom));
        ov.zBottom = el.zBottom;
      }
      if (patch.qAdd != null && isFinite(Number(patch.qAdd))) {
        el.qAdd = round2(Number(patch.qAdd));
        ov.qAdd = el.qAdd;
      }
      if (patch.qAddCase) {
        el.qAddCase = String(patch.qAddCase);
        ov.qAddCase = el.qAddCase;
      }
      if (patch.conc && CONC[patch.conc]) {
        el.conc = patch.conc;
        ov.conc = el.conc;
      }
      el.customOverride = true;
      fnd.mesh.elemOverrides[el.id] = ov;
      cnt++;
    });
    if (cnt > 0) {
      recomputeMeshNodalK(fnd.mesh.data, fnd.params && fnd.params.k);
      markDirty(fnd, 5);
    }
    return cnt;
  }

  function resetMeshElemOverride(fnd, elemIds) {
    if (!fnd || !fnd.mesh || !fnd.mesh.data) { return 0; }
    var idSet = {};
    (Array.isArray(elemIds) ? elemIds : [elemIds]).forEach(function (id) { idSet[id] = true; });
    fnd.mesh.elemOverrides = fnd.mesh.elemOverrides || {};
    var cnt = 0;
    fnd.mesh.data.elems.forEach(function (el) {
      if (!idSet[el.id]) { return; }
      var hostRaft = (fnd.rafts || []).find(function (r) { return r.id === el.raftId; }) || (fnd.rafts && fnd.rafts[0]);
      var lp = queryLocalProps(fnd, el.cx, el.cy, hostRaft);
      el.h = round3(lp.h);
      el.zBottom = round3(lp.zBottom);
      el.k = lp.k;
      el.conc = lp.conc;
      el.qAdd = 0;
      el.qAddCase = "D";
      el.customOverride = false;
      delete fnd.mesh.elemOverrides[el.id];
      cnt++;
    });
    if (cnt > 0) {
      recomputeMeshNodalK(fnd.mesh.data, fnd.params && fnd.params.k);
      markDirty(fnd, 5);
    }
    return cnt;
  }

  /* ================= 2. 几何工具（多边形/面积/点内判定/外包/偏移） ================= */

  function polyArea(pts) {
    if (!pts || pts.length < 3) { return 0; }
    var s = 0;
    for (var i = 0; i < pts.length; i++) {
      var a = pts[i], b = pts[(i + 1) % pts.length];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return 0.5 * s;
  }

  function ensureCCW(pts) {
    if (!pts || pts.length < 3) { return pts || []; }
    var copy = pts.map(function (p) { return [Number(p[0]), Number(p[1])]; });
    if (polyArea(copy) < 0) { copy.reverse(); }
    return copy;
  }

  function polyCentroid(pts) {
    var a = polyArea(pts);
    if (Math.abs(a) < 1e-12) {
      var sx = 0, sy = 0;
      for (var k = 0; k < pts.length; k++) { sx += pts[k][0]; sy += pts[k][1]; }
      return [sx / Math.max(1, pts.length), sy / Math.max(1, pts.length)];
    }
    var cx = 0, cy = 0;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i], q = pts[(i + 1) % pts.length];
      var cr = p[0] * q[1] - q[0] * p[1];
      cx += (p[0] + q[0]) * cr;
      cy += (p[1] + q[1]) * cr;
    }
    return [cx / (6 * a), cy / (6 * a)];
  }

  function polyBBox(pts) {
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    (pts || []).forEach(function (p) {
      if (p[0] < minX) { minX = p[0]; }
      if (p[0] > maxX) { maxX = p[0]; }
      if (p[1] < minY) { minY = p[1]; }
      if (p[1] > maxY) { maxY = p[1]; }
    });
    return { minX: minX, maxX: maxX, minY: minY, maxY: maxY, w: maxX - minX, h: maxY - minY };
  }

  function pointOnSegment(px, py, ax, ay, bx, by, tol) {
    tol = tol == null ? 1e-6 : tol;
    var dx = bx - ax, dy = by - ay;
    var len2 = dx * dx + dy * dy;
    if (len2 < 1e-14) { return Math.hypot(px - ax, py - ay) <= tol; }
    var t = ((px - ax) * dx + (py - ay) * dy) / len2;
    if (t < -1e-6 || t > 1 + 1e-6) { return false; }
    var projX = ax + clamp(t, 0, 1) * dx, projY = ay + clamp(t, 0, 1) * dy;
    return Math.hypot(px - projX, py - projY) <= tol;
  }

  function pointInPoly(px, py, pts, includeBoundary) {
    if (!pts || pts.length < 3) { return false; }
    if (includeBoundary !== false) {
      for (var e = 0; e < pts.length; e++) {
        var a = pts[e], b = pts[(e + 1) % pts.length];
        if (pointOnSegment(px, py, a[0], a[1], b[0], b[1], 1e-5)) { return true; }
      }
    }
    var inside = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i][0], yi = pts[i][1];
      var xj = pts[j][0], yj = pts[j][1];
      var intersect = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi + 1e-18) + xi);
      if (intersect) { inside = !inside; }
    }
    return inside;
  }

  function pointInRaft(px, py, raft) {
    if (!raft || !pointInPoly(px, py, raft.pts, true)) { return false; }
    var holes = raft.holes || [];
    for (var i = 0; i < holes.length; i++) {
      if (pointInPoly(px, py, holes[i].pts, false)) { return false; }
    }
    return true;
  }

  function rectPoly(x1, y1, x2, y2) {
    var loX = Math.min(x1, x2), hiX = Math.max(x1, x2);
    var loY = Math.min(y1, y2), hiY = Math.max(y1, y2);
    return [[loX, loY], [hiX, loY], [hiX, hiY], [loX, hiY]];
  }

  /**
   * 清理多边形：去除重复点、零长度边及近似共线冗余顶点
   */
  function cleanPolygon(pts, colSinTol) {
    if (!pts || pts.length < 3) { return pts || []; }
    var sinTol = colSinTol != null ? colSinTol : 0.02;
    var dedup = [];
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      var prev = dedup.length ? dedup[dedup.length - 1] : null;
      if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-4) {
        dedup.push([round3(p[0]), round3(p[1])]);
      }
    }
    while (dedup.length > 2 && Math.hypot(dedup[0][0] - dedup[dedup.length - 1][0], dedup[0][1] - dedup[dedup.length - 1][1]) <= 1e-4) {
      dedup.pop();
    }
    if (dedup.length < 3) { return dedup; }
    var changed = true, guard = 0;
    while (changed && dedup.length > 3 && guard++ < 8) {
      changed = false;
      var next = [];
      var n = dedup.length;
      for (var k = 0; k < n; k++) {
        var a = dedup[(k - 1 + n) % n], b = dedup[k], c = dedup[(k + 1) % n];
        var v1x = b[0] - a[0], v1y = b[1] - a[1];
        var v2x = c[0] - b[0], v2y = c[1] - b[1];
        var l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
        if (l1 < 1e-4 || l2 < 1e-4) { changed = true; continue; }
        var sinA = Math.abs(v1x * v2y - v1y * v2x) / (l1 * l2);
        var dotA = (v1x * v2x + v1y * v2y) / (l1 * l2);
        if (sinA < sinTol && dotA > 0) { changed = true; continue; }
        next.push(b);
      }
      if (next.length >= 3) { dedup = next; } else { break; }
    }
    return dedup;
  }

  /**
   * 沿多边形外法线等距偏移（支持尖角斜接截断与自交清理）
   */
  function offsetPolygon(pts, dist, opts) {
    opts = opts || {};
    var ccw = cleanPolygon(ensureCCW(pts), 0.01);
    var n = ccw.length;
    if (n < 3 || Math.abs(dist) < 1e-9) { return ccw; }
    var miterLimit = Math.max(1.2, num(opts.miterLimit, 2.0));
    var out = [];
    for (var i = 0; i < n; i++) {
      var prev = ccw[(i - 1 + n) % n];
      var curr = ccw[i];
      var next = ccw[(i + 1) % n];
      var e1x = curr[0] - prev[0], e1y = curr[1] - prev[1];
      var l1 = Math.hypot(e1x, e1y) || 1;
      var n1x = e1y / l1, n1y = -e1x / l1; // CCW 外法线
      var e2x = next[0] - curr[0], e2y = next[1] - curr[1];
      var l2 = Math.hypot(e2x, e2y) || 1;
      var n2x = e2y / l2, n2y = -e2x / l2;
      var crossE = (e1x * e2y - e1y * e2x) / (l1 * l2);
      var bx = n1x + n2x, by = n1y + n2y;
      var bl = Math.hypot(bx, by);
      if (bl < 1e-6) {
        out.push([round3(curr[0] + n1x * dist), round3(curr[1] + n1y * dist)]);
      } else {
        bx /= bl; by /= bl;
        var cosHalf = bx * n1x + by * n1y;
        var isSharpOut = (dist > 0 && crossE > 0) || (dist < 0 && crossE < 0);
        if (isSharpOut && (cosHalf < 1 / miterLimit)) {
          // 锐角处改为斜切倒角，避免尖刺
          out.push([round3(curr[0] + n1x * dist), round3(curr[1] + n1y * dist)]);
          out.push([round3(curr[0] + n2x * dist), round3(curr[1] + n2y * dist)]);
        } else {
          var scale = dist / Math.max(0.25, cosHalf);
          out.push([round3(curr[0] + bx * scale), round3(curr[1] + by * scale)]);
        }
      }
    }
    return cleanPolygon(ensureCCW(out), 0.015);
  }

  /**
   * 消除多边形微小锯齿/浅凹口（保守向外拉平，绝不裁切已有竖向构件）
   */
  function simplifyMicroJogs(pts, jogTol) {
    var tol = Math.max(0, num(jogTol, 0));
    var poly = cleanPolygon(ensureCCW(pts), 0.02);
    if (tol <= 1e-4 || poly.length <= 4) { return poly; }

    function lineIntersect2D(p1, p2, p3, p4) {
      var d1x = p2[0] - p1[0], d1y = p2[1] - p1[1];
      var d2x = p4[0] - p3[0], d2y = p4[1] - p3[1];
      var den = d1x * d2y - d1y * d2x;
      if (Math.abs(den) < 1e-9) { return null; }
      var t = ((p3[0] - p1[0]) * d2y - (p3[1] - p1[1]) * d2x) / den;
      return [round3(p1[0] + t * d1x), round3(p1[1] + t * d1y)];
    }

    for (var pass = 0; pass < 8; pass++) {
      var changed = false;
      var n = poly.length;
      if (n <= 4) { break; }

      // 1. 浅 U 形凹槽（连续 3 边形成向内凹口且深度或开口宽度 <= tol）直接外侧拉直
      for (var u = 0; u < n && n > 4; u++) {
        var p0 = poly[(u - 1 + n) % n];
        var p1 = poly[u];
        var p2 = poly[(u + 1) % n];
        var p3 = poly[(u + 2) % n];
        var p4 = poly[(u + 3) % n];
        var eA = [p1[0] - p0[0], p1[1] - p0[1]], lA = Math.hypot(eA[0], eA[1]) || 1;
        var eD = [p4[0] - p3[0], p4[1] - p3[1]], lD = Math.hypot(eD[0], eD[1]) || 1;
        var dotAD = (eA[0] * eD[0] + eA[1] * eD[1]) / (lA * lD);
        var l12 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
        var l23 = Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
        var l13 = Math.hypot(p3[0] - p1[0], p3[1] - p1[1]);
        // 判定 p1->p2 为内凹、p2->p3 顺行或转回
        var c1 = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]);
        var c2 = (p2[0] - p1[0]) * (p3[1] - p2[1]) - (p2[1] - p1[1]) * (p3[0] - p2[0]);
        if (dotAD > 0.85 && c1 < 0 && c2 > 0 && Math.min(l12, l23, l13) <= tol) {
          var candU = poly.slice();
          var rmA = (u + 1) % n, rmB = (u + 2) % n;
          var hi = Math.max(rmA, rmB), lo = Math.min(rmA, rmB);
          candU.splice(hi, 1);
          candU.splice(lo, 1);
          if (candU.length >= 3 && polyArea(candU) >= polyArea(poly) - 1e-3) {
            poly = cleanPolygon(ensureCCW(candU), 0.02);
            changed = true;
            break;
          }
        }
      }
      if (changed) { continue; }

      // 2. 阶梯小错台（短边 e_i <= tol 且前后两条边近似平行）：将内缩边向外平推对齐外凸边
      n = poly.length;
      for (var i = 0; i < n && n > 4; i++) {
        var a = poly[(i - 1 + n) % n];
        var b = poly[i];
        var c = poly[(i + 1) % n];
        var d = poly[(i + 2) % n];
        var ePrev = [b[0] - a[0], b[1] - a[1]], lPrev = Math.hypot(ePrev[0], ePrev[1]) || 1;
        var eCur = [c[0] - b[0], c[1] - b[1]], lCur = Math.hypot(eCur[0], eCur[1]) || 1;
        var eNext = [d[0] - c[0], d[1] - c[1]], lNext = Math.hypot(eNext[0], eNext[1]) || 1;
        if (lCur > tol) { continue; }
        var dotPN = (ePrev[0] * eNext[0] + ePrev[1] * eNext[1]) / (lPrev * lNext);
        if (dotPN > 0.88) {
          // 计算 eCur 沿 ePrev 外法线方向的投影：>0 表示 eNext 更靠外，<0 表示 ePrev 更靠外
          var nPrevX = ePrev[1] / lPrev, nPrevY = -ePrev[0] / lPrev;
          var stepOut = eCur[0] * nPrevX + eCur[1] * nPrevY;
          if (Math.abs(stepOut) <= tol + 1e-6) {
            var candS = poly.map(function (pt) { return [pt[0], pt[1]]; });
            if (stepOut > 0) {
              // eNext 在外侧：把 a 沿 prev-prev 方向投影/或把边 (a->b) 外推到与 c->d 共线
              var pPrev2 = poly[(i - 2 + n) % n];
              var ix1 = lineIntersect2D(pPrev2, a, c, d);
              if (ix1 && Math.hypot(ix1[0] - a[0], ix1[1] - a[1]) <= tol * 2.5) {
                candS[(i - 1 + n) % n] = ix1;
              } else {
                candS[(i - 1 + n) % n] = [round3(a[0] + nPrevX * stepOut), round3(a[1] + nPrevY * stepOut)];
              }
              var hiS = Math.max(i, (i + 1) % n), loS = Math.min(i, (i + 1) % n);
              candS.splice(hiS, 1);
              candS.splice(loS, 1);
            } else {
              // ePrev 在外侧：把边 (c->d) 外推到与 a->b 共线
              var pNext2 = poly[(i + 3) % n];
              var ix2 = lineIntersect2D(a, b, d, pNext2);
              if (ix2 && Math.hypot(ix2[0] - d[0], ix2[1] - d[1]) <= tol * 2.5) {
                candS[(i + 2) % n] = ix2;
              } else {
                candS[(i + 2) % n] = [round3(d[0] - nPrevX * stepOut), round3(d[1] - nPrevY * stepOut)];
              }
              var hiS2 = Math.max(i, (i + 1) % n), loS2 = Math.min(i, (i + 1) % n);
              candS.splice(hiS2, 1);
              candS.splice(loS2, 1);
            }
            if (candS.length >= 3 && polyArea(candS) >= polyArea(poly) - 1e-3) {
              poly = cleanPolygon(ensureCCW(candS), 0.02);
              changed = true;
              break;
            }
          }
        }
      }
      if (changed) { continue; }

      // 3. 单个浅凹顶点（删除该顶点会略微增大面积，且顶点到邻边连线距离 <= tol）
      n = poly.length;
      for (var v = 0; v < n && n > 3; v++) {
        var pa = poly[(v - 1 + n) % n], pb = poly[v], pc = poly[(v + 1) % n];
        var crossV = (pb[0] - pa[0]) * (pc[1] - pb[1]) - (pb[1] - pa[1]) * (pc[0] - pb[0]);
        if (crossV < 0) {
          var acL = Math.hypot(pc[0] - pa[0], pc[1] - pa[1]) || 1;
          var perpD = Math.abs((pc[0] - pa[0]) * (pa[1] - pb[1]) - (pa[0] - pb[0]) * (pc[1] - pa[1])) / acL;
          var minSide = Math.min(Math.hypot(pb[0] - pa[0], pb[1] - pa[1]), Math.hypot(pc[0] - pb[0], pc[1] - pb[1]));
          if (perpD <= tol * 0.65 && minSide <= tol) {
            var candV = poly.slice();
            candV.splice(v, 1);
            if (candV.length >= 3 && polyArea(candV) >= polyArea(poly)) {
              poly = cleanPolygon(ensureCCW(candV), 0.02);
              changed = true;
              break;
            }
          }
        }
      }
      if (!changed) { break; }
    }
    return poly;
  }

  /**
   * 单调链凸包（CCW）
   */
  function computeConvexHull(pts) {
    if (!pts || pts.length < 3) { return pts || []; }
    var sorted = pts.slice().sort(function (a, b) { return a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]; });
    function crossH(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
    var lower = [], upper = [];
    for (var i = 0; i < sorted.length; i++) {
      while (lower.length >= 2 && crossH(lower[lower.length - 2], lower[lower.length - 1], sorted[i]) <= 0) { lower.pop(); }
      lower.push(sorted[i]);
    }
    for (var j = sorted.length - 1; j >= 0; j--) {
      while (upper.length >= 2 && crossH(upper[upper.length - 2], upper[upper.length - 1], sorted[j]) <= 0) { upper.pop(); }
      upper.push(sorted[j]);
    }
    upper.pop(); lower.pop();
    return cleanPolygon(ensureCCW(lower.concat(upper)), 0.005);
  }

  /**
   * 最小面积旋转外接矩形（OBB）
   */
  function computeOBB(pts) {
    var hull = computeConvexHull(pts);
    if (hull.length < 3) {
      var bb0 = polyBBox(pts);
      return rectPoly(bb0.minX, bb0.minY, bb0.maxX, bb0.maxY);
    }
    var bestArea = Infinity, bestRect = null;
    for (var i = 0; i < hull.length; i++) {
      var a = hull[i], b = hull[(i + 1) % hull.length];
      var ux = b[0] - a[0], uy = b[1] - a[1];
      var L = Math.hypot(ux, uy);
      if (L < 1e-6) { continue; }
      ux /= L; uy /= L;
      var vx = -uy, vy = ux;
      var minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (var j = 0; j < hull.length; j++) {
        var pu = hull[j][0] * ux + hull[j][1] * uy;
        var pv = hull[j][0] * vx + hull[j][1] * vy;
        if (pu < minU) { minU = pu; } if (pu > maxU) { maxU = pu; }
        if (pv < minV) { minV = pv; } if (pv > maxV) { maxV = pv; }
      }
      var area = (maxU - minU) * (maxV - minV);
      if (area < bestArea) {
        bestArea = area;
        bestRect = [
          [round3(minU * ux + minV * vx), round3(minU * uy + minV * vy)],
          [round3(maxU * ux + minV * vx), round3(maxU * uy + minV * vy)],
          [round3(maxU * ux + maxV * vx), round3(maxU * uy + maxV * vy)],
          [round3(minU * ux + maxV * vx), round3(minU * uy + maxV * vy)]
        ];
      }
    }
    return ensureCCW(bestRect || rectPoly(0, 0, 1, 1));
  }

  /**
   * 轻量 Bowyer-Watson Delaunay 三角剖分（返回顶点索引三元组 [[i,j,k], ...]）
   */
  function delaunayTriangulate(pts) {
    var n = pts.length;
    if (n < 3) { return []; }
    var bb = polyBBox(pts);
    var span = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY, 1.0);
    var mx = 0.5 * (bb.minX + bb.maxX), my = 0.5 * (bb.minY + bb.maxY);
    var st = [
      [mx - 20 * span, my - 10 * span],
      [mx + 20 * span, my - 10 * span],
      [mx, my + 20 * span]
    ];
    var all = pts.concat(st);
    var tris = [{ a: n, b: n + 1, c: n + 2 }];

    function inCircumcircle(t, px, py) {
      var ax = all[t.a][0], ay = all[t.a][1];
      var bx = all[t.b][0], by = all[t.b][1];
      var cx = all[t.c][0], cy = all[t.c][1];
      var d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
      if (Math.abs(d) < 1e-12) { return false; }
      var a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
      var ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
      var uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
      var r2 = (ax - ux) * (ax - ux) + (ay - uy) * (ay - uy);
      var dp2 = (px - ux) * (px - ux) + (py - uy) * (py - uy);
      return dp2 <= r2 + 1e-9;
    }

    for (var i = 0; i < n; i++) {
      var px = pts[i][0], py = pts[i][1];
      var bad = [], good = [];
      for (var ti = 0; ti < tris.length; ti++) {
        if (inCircumcircle(tris[ti], px, py)) { bad.push(tris[ti]); }
        else { good.push(tris[ti]); }
      }
      var edgeCount = {};
      function addEdge(u, v) {
        var key = u < v ? (u + "_" + v) : (v + "_" + u);
        if (!edgeCount[key]) { edgeCount[key] = { u: u, v: v, cnt: 0 }; }
        edgeCount[key].cnt++;
      }
      bad.forEach(function (t) {
        addEdge(t.a, t.b); addEdge(t.b, t.c); addEdge(t.c, t.a);
      });
      Object.keys(edgeCount).forEach(function (k) {
        if (edgeCount[k].cnt === 1) {
          var u = edgeCount[k].u, v = edgeCount[k].v;
          var cr = (all[v][0] - all[u][0]) * (py - all[u][1]) - (all[v][1] - all[u][1]) * (px - all[u][0]);
          if (cr > 1e-9) { good.push({ a: u, b: v, c: i }); }
          else if (cr < -1e-9) { good.push({ a: v, b: u, c: i }); }
        }
      });
      tris = good;
    }

    var res = [];
    for (var fi = 0; fi < tris.length; fi++) {
      var tr = tris[fi];
      if (tr.a < n && tr.b < n && tr.c < n) {
        var area2 = (pts[tr.b][0] - pts[tr.a][0]) * (pts[tr.c][1] - pts[tr.a][1]) -
                    (pts[tr.b][1] - pts[tr.a][1]) * (pts[tr.c][0] - pts[tr.a][0]);
        if (Math.abs(area2) > 1e-6) {
          res.push(area2 > 0 ? [tr.a, tr.b, tr.c] : [tr.a, tr.c, tr.b]);
        }
      }
    }
    return res;
  }

  /**
   * 估算竖向构件特征跨距（基于最小生成树 MST 边长 90 分位，不受墙段加密采样干扰）
   */
  function estimateBaySpan(pts) {
    var n = pts.length;
    if (n < 2) { return 6.0; }
    var used = new Array(n).fill(false);
    var minDist = new Array(n).fill(Infinity);
    minDist[0] = 0;
    var mstEdges = [];
    for (var step = 0; step < n; step++) {
      var u = -1, best = Infinity;
      for (var i = 0; i < n; i++) {
        if (!used[i] && minDist[i] < best) { best = minDist[i]; u = i; }
      }
      if (u < 0) { break; }
      used[u] = true;
      if (step > 0 && isFinite(best)) { mstEdges.push(best); }
      for (var v = 0; v < n; v++) {
        if (!used[v]) {
          var d = Math.hypot(pts[u][0] - pts[v][0], pts[u][1] - pts[v][1]);
          if (d < minDist[v]) { minDist[v] = d; }
        }
      }
    }
    var major = mstEdges.filter(function (d) { return d >= 0.8; }).sort(function (a, b) { return a - b; });
    if (!major.length) { major = mstEdges.sort(function (a, b) { return a - b; }); }
    if (!major.length) { return 6.0; }
    var p85 = major[Math.min(major.length - 1, Math.floor(major.length * 0.85))];
    return Math.max(1.5, p85);
  }

  /**
   * 从边界有向半边追踪封闭环（支持多外环与内洞口，处理共点捏合顶点）
   */
  function traceDirectedLoops(edges, pts) {
    var adj = {};
    edges.forEach(function (e, idx) {
      if (!adj[e.u]) { adj[e.u] = []; }
      adj[e.u].push({ u: e.u, v: e.v, idx: idx, used: false });
    });
    var loops = [];
    var allOut = [];
    Object.keys(adj).forEach(function (k) { adj[k].forEach(function (it) { allOut.push(it); }); });

    for (var i = 0; i < allOut.length; i++) {
      if (allOut[i].used) { continue; }
      var cur = allOut[i];
      var loopIdx = [cur.u];
      var guard = 0;
      while (cur && !cur.used && guard++ < edges.length + 5) {
        cur.used = true;
        var nextNode = cur.v;
        if (nextNode === loopIdx[0]) { break; }
        loopIdx.push(nextNode);
        var cands = (adj[nextNode] || []).filter(function (e) { return !e.used; });
        if (!cands.length) { break; }
        if (cands.length === 1) {
          cur = cands[0];
        } else {
          // 捏合顶点：选择最贴合右侧（最小顺时针转角）的出边避免环交叉
          var inAng = Math.atan2(pts[cur.u][1] - pts[nextNode][1], pts[cur.u][0] - pts[nextNode][0]);
          var bestE = cands[0], bestDelta = Infinity;
          for (var ci = 0; ci < cands.length; ci++) {
            var ce = cands[ci];
            var outAng = Math.atan2(pts[ce.v][1] - pts[nextNode][1], pts[ce.v][0] - pts[nextNode][0]);
            var delta = (outAng - inAng + Math.PI * 4) % (Math.PI * 2);
            if (delta < 1e-6) { delta = Math.PI * 2; }
            if (delta < bestDelta) { bestDelta = delta; bestE = ce; }
          }
          cur = bestE;
        }
      }
      if (loopIdx.length >= 3) {
        loops.push(loopIdx.map(function (id) { return [round3(pts[id][0]), round3(pts[id][1])]; }));
      }
    }
    return loops;
  }

  /**
   * Delaunay + α-Shape 凹包外轮廓（支持 L/U/T/H/斜交/多塔与中庭洞口）
   */
  function computeConcaveHullsAlpha(rawPts, alphaFactor, detectHoles, holeMinArea) {
    // 1. 点集去重（容差 0.05m）
    var pts = [];
    for (var i = 0; i < rawPts.length; i++) {
      var p = rawPts[i], dup = false;
      for (var j = 0; j < pts.length; j++) {
        if (Math.hypot(p[0] - pts[j][0], p[1] - pts[j][1]) < 0.05) { dup = true; break; }
      }
      if (!dup) { pts.push([p[0], p[1]]); }
    }
    var estSpan = estimateBaySpan(pts);
    if (pts.length < 3) {
      var bb0 = polyBBox(rawPts);
      return { items: [{ pts: rectPoly(bb0.minX, bb0.minY, bb0.maxX, bb0.maxY), holes: [] }], estSpan: estSpan };
    }
    var tris = delaunayTriangulate(pts);
    if (!tris.length) {
      return { items: [{ pts: computeConvexHull(pts), holes: [] }], estSpan: estSpan };
    }

    var af = clamp(num(alphaFactor, 1.55), 1.02, 4.0);
    var maxEdge = estSpan * af;
    var kept = [];
    var touched = new Array(pts.length).fill(false);

    for (var ti = 0; ti < tris.length; ti++) {
      var tr = tris[ti];
      var d0 = Math.hypot(pts[tr[0]][0] - pts[tr[1]][0], pts[tr[0]][1] - pts[tr[1]][1]);
      var d1 = Math.hypot(pts[tr[1]][0] - pts[tr[2]][0], pts[tr[1]][1] - pts[tr[2]][1]);
      var d2 = Math.hypot(pts[tr[2]][0] - pts[tr[0]][0], pts[tr[2]][1] - pts[tr[0]][1]);
      if (Math.max(d0, d1, d2) <= maxEdge) {
        kept.push(tr);
        touched[tr[0]] = touched[tr[1]] = touched[tr[2]] = true;
      }
    }
    if (!kept.length) { kept = tris.slice(); }

    // 提取边界有向半边（只出现一次的边）
    var edgeMap = {};
    kept.forEach(function (tr) {
      var pairs = [[tr[0], tr[1]], [tr[1], tr[2]], [tr[2], tr[0]]];
      pairs.forEach(function (pr) {
        var u = pr[0], v = pr[1];
        var revKey = v + "_" + u;
        if (edgeMap[revKey]) { delete edgeMap[revKey]; }
        else { edgeMap[u + "_" + v] = { u: u, v: v }; }
      });
    });
    var bEdges = Object.keys(edgeMap).map(function (k) { return edgeMap[k]; });
    var rawLoops = traceDirectedLoops(bEdges, pts);

    var outers = [], inners = [];
    rawLoops.forEach(function (lp) {
      var a = polyArea(lp);
      if (a > 0.25) {
        outers.push({ pts: cleanPolygon(lp, 0.015), holes: [] });
      } else if (a < -0.25) {
        inners.push({ pts: cleanPolygon(lp.slice().reverse(), 0.015), area: Math.abs(a) });
      }
    });

    if (!outers.length) {
      return { items: [{ pts: computeConvexHull(pts), holes: [] }], estSpan: estSpan };
    }
    outers.sort(function (a, b) { return polyArea(b.pts) - polyArea(a.pts); });

    // 将中庭内洞归属到包含它的外轮廓
    var minHoleA = num(holeMinArea, 12.0);
    if (detectHoles) {
      inners.forEach(function (hl) {
        if (hl.area < minHoleA || hl.pts.length < 3) { return; }
        var hbb = polyBBox(hl.pts);
        var cx = 0.5 * (hbb.minX + hbb.maxX), cy = 0.5 * (hbb.minY + hbb.maxY);
        for (var oi = 0; oi < outers.length; oi++) {
          if (pointInPoly(cx, cy, outers[oi].pts, false)) {
            outers[oi].holes.push(hl.pts);
            break;
          }
        }
      });
    }
    return { items: outers, estSpan: estSpan };
  }

  /**
   * 正交阶梯外包（90°折角，适合规整 L/U/T/H/回字形框架）
   */
  function computeOrthoEnvelopes(rawPts, alphaFactor, detectHoles, holeMinArea) {
    var concave = computeConcaveHullsAlpha(rawPts, alphaFactor, detectHoles, holeMinArea);
    function cluster1D(vals, tol) {
      var s = vals.slice().sort(function (a, b) { return a - b; });
      var out = [];
      for (var i = 0; i < s.length; i++) {
        if (!out.length || s[i] - out[out.length - 1].sum / out[out.length - 1].cnt > tol) {
          out.push({ sum: s[i], cnt: 1 });
        } else {
          out[out.length - 1].sum += s[i];
          out[out.length - 1].cnt += 1;
        }
      }
      return out.map(function (g) { return round3(g.sum / g.cnt); });
    }
    var xs = cluster1D(rawPts.map(function (p) { return p[0]; }), 0.6);
    var ys = cluster1D(rawPts.map(function (p) { return p[1]; }), 0.6);
    if (xs.length < 2 || ys.length < 2) {
      return concave;
    }
    var nx = xs.length - 1, ny = ys.length - 1;
    var occ = [];
    for (var ix = 0; ix < nx; ix++) {
      occ[ix] = new Array(ny).fill(false);
      for (var iy = 0; iy < ny; iy++) {
        var x0 = xs[ix], x1 = xs[ix + 1], y0 = ys[iy], y1 = ys[iy + 1];
        var cx = 0.5 * (x0 + x1), cy = 0.5 * (y0 + y1);
        var ox = (x1 - x0) * 0.22, oy = (y1 - y0) * 0.22;
        var probes = [[cx - ox, cy - oy], [cx + ox, cy - oy], [cx + ox, cy + oy], [cx - ox, cy + oy]];
        var inside = false;
        for (var ci = 0; ci < concave.items.length; ci++) {
          var it = concave.items[ci];
          var allIn = true;
          for (var pi = 0; pi < 4; pi++) {
            if (!pointInPoly(probes[pi][0], probes[pi][1], it.pts, false)) { allIn = false; break; }
          }
          if (allIn) {
            var inHole = false;
            if (detectHoles && it.holes) {
              for (var hi = 0; hi < it.holes.length; hi++) {
                if (pointInPoly(cx, cy, it.holes[hi], false)) { inHole = true; break; }
              }
            }
            if (!inHole) { inside = true; break; }
          }
        }
        occ[ix][iy] = inside;
      }
    }
    // 构造网格顶点数组与边界有向边
    var gPts = [];
    function gId(ix, iy) { return iy * xs.length + ix; }
    for (var jy = 0; jy < ys.length; jy++) {
      for (var jx = 0; jx < xs.length; jx++) {
        gPts.push([xs[jx], ys[jy]]);
      }
    }
    var eMap = {};
    function toggleEdge(u, v) {
      var rev = v + "_" + u;
      if (eMap[rev]) { delete eMap[rev]; }
      else { eMap[u + "_" + v] = { u: u, v: v }; }
    }
    for (var gx = 0; gx < nx; gx++) {
      for (var gy = 0; gy < ny; gy++) {
        if (!occ[gx][gy]) { continue; }
        var v00 = gId(gx, gy), v10 = gId(gx + 1, gy), v11 = gId(gx + 1, gy + 1), v01 = gId(gx, gy + 1);
        toggleEdge(v00, v10); toggleEdge(v10, v11); toggleEdge(v11, v01); toggleEdge(v01, v00);
      }
    }
    var bEdges = Object.keys(eMap).map(function (k) { return eMap[k]; });
    if (!bEdges.length) { return concave; }
    var loops = traceDirectedLoops(bEdges, gPts);
    var outers = [], inners = [];
    loops.forEach(function (lp) {
      var a = polyArea(lp);
      if (a > 0.25) { outers.push({ pts: cleanPolygon(lp, 0.01), holes: [] }); }
      else if (a < -0.25) { inners.push({ pts: cleanPolygon(lp.slice().reverse(), 0.01), area: Math.abs(a) }); }
    });
    if (!outers.length) { return concave; }
    outers.sort(function (a, b) { return polyArea(b.pts) - polyArea(a.pts); });
    var minHoleA = num(holeMinArea, 12.0);
    if (detectHoles) {
      inners.forEach(function (hl) {
        if (hl.area < minHoleA || hl.pts.length < 3) { return; }
        var hbb = polyBBox(hl.pts);
        var cx = 0.5 * (hbb.minX + hbb.maxX), cy = 0.5 * (hbb.minY + hbb.maxY);
        for (var oi = 0; oi < outers.length; oi++) {
          if (pointInPoly(cx, cy, outers[oi].pts, false)) {
            outers[oi].holes.push(hl.pts);
            break;
          }
        }
      });
    }
    return { items: outers, estSpan: concave.estSpan };
  }

  /**
   * 收集有效竖向构件（柱+墙）采样点
   */
  function collectOutlineSamples(fnd, fromCenter) {
    var centerPts = [], cornerPts = [];
    getActiveSuperPoints(fnd).forEach(function (sp) {
      if (sp.kind === "wall" && sp.x1 != null && sp.x2 != null) {
        var dx = sp.x2 - sp.x1, dy = sp.y2 - sp.y1;
        var L = Math.hypot(dx, dy);
        var t = Math.max(0.15, num(sp.t, 0.25));
        var nSeg = Math.max(1, Math.ceil(L / 1.5));
        for (var s = 0; s <= nSeg; s++) {
          var wt = s / nSeg;
          centerPts.push([round3(sp.x1 + dx * wt), round3(sp.y1 + dy * wt)]);
        }
        if (L > 1e-4) {
          var nx = -dy / L * (t * 0.5), ny = dx / L * (t * 0.5);
          cornerPts.push(
            [sp.x1 + nx, sp.y1 + ny], [sp.x2 + nx, sp.y2 + ny],
            [sp.x2 - nx, sp.y2 - ny], [sp.x1 - nx, sp.y1 - ny]
          );
        } else {
          cornerPts.push([sp.x, sp.y]);
        }
      } else {
        centerPts.push([sp.x, sp.y]);
        var hbx = (num(sp.bx, 0.5)) * 0.5;
        var hby = (num(sp.by, 0.5)) * 0.5;
        cornerPts.push(
          [sp.x - hbx, sp.y - hby], [sp.x + hbx, sp.y - hby],
          [sp.x + hbx, sp.y + hby], [sp.x - hbx, sp.y + hby]
        );
      }
    });
    return { centerPts: centerPts, cornerPts: cornerPts, activePts: fromCenter !== false ? centerPts : cornerPts };
  }

  /**
   * 预览自动外包轮廓（纯计算，不修改 fnd.rafts，供实时滑块拖动预览）
   * mode: "concave" (α-Shape) | "ortho" (90°正交阶梯) | "convex" (凸包) | "obb" (旋转外接矩形) | "rect" (轴对齐矩形)
   */
  function previewAutoOutline(fnd, cantilever, opts) {
    opts = opts || {};
    var c = Math.max(0, num(cantilever, 1.0));
    var mode = opts.mode || "concave";
    var alphaFactor = clamp(num(opts.alphaFactor, 1.55), 1.02, 4.0);
    var jogTol = Math.max(0, num(opts.jogTol, 1.0));
    var detectHoles = opts.detectHoles !== false;
    var holeMinArea = num(opts.holeMinArea, 12.0);

    var samp = collectOutlineSamples(fnd, opts.fromCenter);
    if (!samp.centerPts.length) {
      return { ok: false, error: "无有效柱/墙荷载点", items: [], stats: { nRafts: 0, nHoles: 0, totalArea: 0, nVerts: 0, estSpan: 0 } };
    }

    var baseItems = [];
    var estSpan = estimateBaySpan(samp.centerPts);

    if (mode === "concave") {
      var resC = computeConcaveHullsAlpha(samp.centerPts, alphaFactor, detectHoles, holeMinArea);
      baseItems = resC.items;
      estSpan = resC.estSpan;
    } else if (mode === "ortho") {
      var resO = computeOrthoEnvelopes(samp.centerPts, alphaFactor, detectHoles, holeMinArea);
      baseItems = resO.items;
      estSpan = resO.estSpan;
    } else if (mode === "convex") {
      baseItems = [{ pts: computeConvexHull(samp.activePts), holes: [] }];
    } else if (mode === "obb") {
      baseItems = [{ pts: computeOBB(samp.activePts), holes: [] }];
    } else {
      var rbb = polyBBox(samp.activePts);
      baseItems = [{ pts: rectPoly(round3(rbb.minX - c), round3(rbb.minY - c), round3(rbb.maxX + c), round3(rbb.maxY + c)), holes: [], alreadyOffset: true }];
    }

    var finalItems = [];
    var totalArea = 0, totalVerts = 0, totalHoles = 0;

    baseItems.forEach(function (it) {
      var p = it.pts;
      var expanded;
      if (it.alreadyOffset) {
        expanded = p;
      } else if (!p || p.length < 3 || Math.abs(polyArea(p)) < 1e-4) {
        // 单柱或共线柱/墙兜底：按外包框直接外扩 c
        var fb = polyBBox(samp.activePts);
        expanded = rectPoly(round3(fb.minX - c), round3(fb.minY - c), round3(fb.maxX + c), round3(fb.maxY + c));
      } else {
        if (jogTol > 0 && (mode === "concave" || mode === "ortho")) {
          p = simplifyMicroJogs(p, jogTol);
        }
        expanded = offsetPolygon(p, c, { miterLimit: 2.0 });
        if (jogTol > 0 && (mode === "concave" || mode === "ortho")) {
          expanded = simplifyMicroJogs(expanded, jogTol);
        }
      }
      if (!expanded || expanded.length < 3) { return; }

      var holesOut = [];
      if (detectHoles && it.holes && it.holes.length) {
        it.holes.forEach(function (hp) {
          var hpClean = jogTol > 0 ? simplifyMicroJogs(hp, jogTol * 0.8) : hp;
          // 内洞口向内收缩 c（保证洞边柱子外侧留出挑板宽度 c）
          var shrunk = offsetPolygon(hpClean, -c, { miterLimit: 2.0 });
          if (shrunk && shrunk.length >= 3 && polyArea(shrunk) >= Math.max(4.0, holeMinArea * 0.4)) {
            holesOut.push(shrunk);
          }
        });
      }
      var area = Math.max(0, polyArea(expanded) - holesOut.reduce(function (s, h) { return s + polyArea(h); }, 0));
      totalArea += area;
      totalVerts += expanded.length;
      totalHoles += holesOut.length;
      finalItems.push({ pts: expanded, holes: holesOut, area: round2(area) });
    });

    return {
      ok: finalItems.length > 0,
      mode: mode,
      items: finalItems,
      stats: {
        nRafts: finalItems.length,
        nHoles: totalHoles,
        totalArea: round2(totalArea),
        nVerts: totalVerts,
        estSpan: round2(estSpan)
      }
    };
  }

  /**
   * 单边偏移（将多边形第 edgeIdx 条边沿外法线平移 dist）
   */
  function offsetEdge(pts, edgeIdx, dist) {
    var ccw = ensureCCW(pts);
    var n = ccw.length;
    if (n < 3 || edgeIdx < 0 || edgeIdx >= n) { return ccw; }
    var a = ccw[edgeIdx], b = ccw[(edgeIdx + 1) % n];
    var dx = b[0] - a[0], dy = b[1] - a[1];
    var len = Math.hypot(dx, dy) || 1;
    var nx = dy / len, ny = -dx / len;
    var res = ccw.map(function (p) { return [p[0], p[1]]; });
    res[edgeIdx] = [round3(a[0] + nx * dist), round3(a[1] + ny * dist)];
    res[(edgeIdx + 1) % n] = [round3(b[0] + nx * dist), round3(b[1] + ny * dist)];
    return res;
  }

  /**
   * 沿底层柱/墙自动外包生成筏板轮廓（支持凹包/正交阶梯/凸包/OBB/矩形、多块筏板与中庭洞口）
   */
  function autoOutlineFromLoads(fnd, cantilever, opts) {
    opts = opts || {};
    var prev = previewAutoOutline(fnd, cantilever, Object.assign({ mode: "rect" }, opts));
    if (!prev.ok || !prev.items.length) { return null; }

    var h = num(opts.h, 1.0);
    var zBot = num(fnd.params && fnd.params.zBottom, -2.0);
    var startIdx = opts.replace !== false ? 1 : ((fnd.rafts || []).length + 1);
    var created = prev.items.map(function (it, idx) {
      var id = "R" + (startIdx + idx);
      return {
        id: id,
        name: "筏板 " + id,
        pts: it.pts,
        h: h,
        zBottom: zBot,
        conc: null,
        k: null,
        holes: (it.holes || []).map(function (hpts, hidx) {
          return { id: "H" + (hidx + 1), name: "洞口 " + (hidx + 1), pts: hpts };
        })
      };
    });

    if (opts.replace !== false) {
      fnd.rafts = created;
    } else {
      fnd.rafts = (fnd.rafts || []).concat(created);
    }
    markDirty(fnd, 4);
    return created[0];
  }

  /* ================= 3. 上部荷载读取 ================= */

  /**
   * 从上部结构模型与已求解结果读取底层柱/墙底反力
   * @param {Object} fnd - foundation 对象
   * @param {Object} superCtx - { model, caseAna, ana, memSec, areaSec, yjkProject }
   */
  function extractSuperLoads(fnd, superCtx) {
    if (!fnd || !superCtx || !superCtx.model) {
      return { ok: false, error: "无可用上部结构模型", count: 0, sumN: 0, diffPct: 0 };
    }
    var model = superCtx.model;
    var nodes = model.nodes || [];
    if (!nodes.length) {
      return { ok: false, error: "上部结构无节点", count: 0, sumN: 0, diffPct: 0 };
    }
    var minZ = Infinity;
    nodes.forEach(function (n) {
      var z = isFinite(n.z) ? n.z : 0;
      if (z < minZ) { minZ = z; }
    });
    // 找底层支座节点（z 接近 minZ 且有竖向约束）
    var baseNodes = nodes.filter(function (n) {
      var z = isFinite(n.z) ? n.z : 0;
      var bc = n.bc || {};
      var hasSupport = !!(bc.uz || bc.ux || bc.uy);
      return hasSupport && Math.abs(z - minZ) <= 0.25;
    });
    if (!baseNodes.length) {
      baseNodes = nodes.filter(function (n) {
        var bc = n.bc || {};
        return !!(bc.uz || bc.ux || bc.uy);
      });
    }
    // 推断每个底层节点的柱/墙截面尺寸
    var memSec = superCtx.memSec || {};
    var areaSec = superCtx.areaSec || {};
    var secByNode = {};
    (model.members || []).forEach(function (m) {
      var sec = memSec[m.id] || {};
      var bx = 0.5, by = 0.5;
      if (sec.type === "circle") { bx = by = num(sec.d, 0.5); }
      else if (sec.type === "I") { bx = num(sec.b, 0.3); by = num(sec.h, 0.5); }
      else { bx = num(sec.b, 0.5); by = num(sec.h, 0.5); }
      if (!secByNode[m.a]) { secByNode[m.a] = { kind: "col", bx: bx, by: by, mid: m.id }; }
      if (!secByNode[m.b]) { secByNode[m.b] = { kind: "col", bx: bx, by: by, mid: m.id }; }
    });
    (model.areas || []).forEach(function (a) {
      if (a.etype !== "shell") { return; }
      var sec = areaSec[a.id] || {};
      var t = num(sec.t, 0.25);
      (a.nodes || []).forEach(function (nid) {
        if (!secByNode[nid]) { secByNode[nid] = { kind: "wall", bx: t, by: t, aid: a.id }; }
      });
    });

    // 整理各工况求解结果
    var caseMap = {};
    if (superCtx.caseAna && typeof superCtx.caseAna === "object") {
      Object.keys(superCtx.caseAna).forEach(function (cid) {
        var ca = superCtx.caseAna[cid];
        if (ca && ca.reactions && ca.reactions.byNode) { caseMap[cid] = ca; }
      });
    }
    if (!Object.keys(caseMap).length && superCtx.ana && superCtx.ana.reactions && superCtx.ana.reactions.byNode) {
      caseMap.D = superCtx.ana;
    }
    var caseIds = Object.keys(caseMap);
    var superPoints = [];
    var sumND = 0, superTotalD = 0;

    if (caseIds.length) {
      var refCase = caseMap.D || caseMap[caseIds[0]];
      if (refCase && refCase.reactions) {
        Object.keys(refCase.reactions.byNode || {}).forEach(function (nid) {
          superTotalD += num(refCase.reactions.byNode[nid].rz, 0);
        });
      }
    }

    baseNodes.forEach(function (n, idx) {
      var info = secByNode[n.id] || { kind: "col", bx: 0.5, by: 0.5 };
      var cases = {};
      caseIds.forEach(function (cid) {
        var rb = (caseMap[cid].reactions && caseMap[cid].reactions.byNode && caseMap[cid].reactions.byNode[n.id]) || null;
        if (rb) {
          // 支座反力 rz>0 向上，柱传递给基础的竖向力 N = rz 向下
          cases[cid] = {
            N: round2(num(rb.rz, 0)),
            Mx: round2(-num(rb.rmx, 0)),
            My: round2(-num(rb.rmy, 0)),
            Vx: round2(-num(rb.rx, 0)),
            Vy: round2(-num(rb.ry, 0))
          };
        } else {
          cases[cid] = { N: 0, Mx: 0, My: 0, Vx: 0, Vy: 0 };
        }
      });
      var refCid = cases.D ? "D" : (caseIds[0] || "D");
      if (cases[refCid]) { sumND += cases[refCid].N; }
      superPoints.push({
        id: (info.kind === "wall" ? "W" : "C") + (idx + 1),
        label: (info.kind === "wall" ? "墙底 " : "柱 ") + "N" + n.id,
        kind: info.kind,
        nodeId: n.id,
        x: round3(num(n.x, 0)),
        y: round3(num(n.y, 0)),
        bx: round3(info.bx),
        by: round3(info.by),
        cases: cases
      });
    });

    var diffPct = Math.abs(superTotalD) > 1e-6 ? Math.abs(sumND - superTotalD) / Math.abs(superTotalD) * 100 : 0;
    fnd.loads.fromSuper = true;
    fnd.loads.superPoints = superPoints;
    fnd.loads.superSumN = round2(superTotalD);
    fnd.loads.extractedSumN = round2(sumND);
    fnd.loads.sumNDiffPct = round3(diffPct);
    if (fnd.stepState && fnd.stepState.completed) { fnd.stepState.completed[2] = true; }
    markDirty(fnd, 4);
    return {
      ok: true,
      count: superPoints.length,
      caseIds: caseIds,
      sumN: round2(sumND),
      superSumN: round2(superTotalD),
      diffPct: round3(diffPct),
      warnDiff: diffPct > 1.0
    };
  }

  /* ================= 4. 局部厚度与基床系数查询 ================= */

  function queryLocalProps(fnd, x, y, raft) {
    var h = raft ? num(raft.h, 1.0) : 1.0;
    var zBot = raft ? num(raft.zBottom, num(fnd.params.zBottom, -2.0)) : num(fnd.params.zBottom, -2.0);
    var k = (raft && isFinite(raft.k) && raft.k > 0) ? raft.k : num(fnd.params.k, 20000);
    var conc = (raft && raft.conc) || fnd.params.conc || "C35";

    // 柱墩加厚
    (fnd.piers || []).forEach(function (pd) {
      if (Math.abs(x - pd.x) <= pd.bx * 0.5 + 1e-5 && Math.abs(y - pd.y) <= pd.by * 0.5 + 1e-5) {
        h = Math.max(h, num(raft.h, 1.0) + num(pd.hd, 0.5));
        if (pd.dir !== "up") { zBot = Math.min(zBot, num(raft.zBottom, -2.0) - num(pd.hd, 0.5)); }
      }
    });
    // 局部加厚区 / 下沉区
    (fnd.thickenZones || []).forEach(function (tz) {
      if (pointInPoly(x, y, tz.pts, true)) {
        if (num(tz.h, 0) > 0) { h = Math.max(h, num(tz.h, h)); }
        zBot += num(tz.dzBottom, 0);
      }
    });
    // 集水坑（下沉区，壁厚范围）
    (fnd.sumps || []).forEach(function (sp) {
      var hx = sp.lx * 0.5 + num(sp.wallT, 0.3);
      var hy = sp.ly * 0.5 + num(sp.wallT, 0.3);
      if (Math.abs(x - sp.x) <= hx + 1e-5 && Math.abs(y - sp.y) <= hy + 1e-5) {
        zBot -= num(sp.depth, 1.0);
      }
    });
    // 区域基床系数覆写
    (fnd.kZones || []).forEach(function (kz) {
      if (pointInPoly(x, y, kz.pts, true) && num(kz.k, 0) > 0) {
        k = num(kz.k, k);
      }
    });
    return { h: h, zBottom: zBot, k: k, conc: conc };
  }

  /* ================= 5. 网格划分（强制柱墙底点为节点） ================= */

  function buildCoordAxis(keyCoords, maxStep, forcedCoords) {
    var forced = (forcedCoords || []).slice().sort(function (a, b) { return a - b; });
    // 去重 forced
    var fUniq = [];
    forced.forEach(function (v) {
      if (!fUniq.length || Math.abs(v - fUniq[fUniq.length - 1]) > 1e-4) { fUniq.push(v); }
    });
    var tol = Math.min(0.12, maxStep * 0.18);
    var merged = fUniq.slice();
    (keyCoords || []).forEach(function (v) {
      var near = false;
      for (var i = 0; i < merged.length; i++) {
        if (Math.abs(v - merged[i]) <= tol) { near = true; break; }
      }
      if (!near) { merged.push(v); }
    });
    merged.sort(function (a, b) { return a - b; });
    if (merged.length < 2) { return merged; }
    var out = [merged[0]];
    for (var j = 0; j < merged.length - 1; j++) {
      var a = merged[j], b = merged[j + 1];
      var span = b - a;
      if (span < 1e-5) { continue; }
      var nSeg = Math.max(1, Math.ceil(span / maxStep - 1e-6));
      for (var s = 1; s <= nSeg; s++) {
        out.push(round3(a + span * s / nSeg));
      }
    }
    return out;
  }

  function isSimpleAxisAlignedRectRafts(fnd) {
    var rafts = fnd.rafts || [];
    if (!rafts.length) { return false; }
    for (var i = 0; i < rafts.length; i++) {
      var r = rafts[i];
      if ((r.holes || []).length > 0) { return false; }
      var pts = r.pts || [];
      if (pts.length !== 4) { return false; }
      for (var k = 0; k < 4; k++) {
        var a = pts[k], b = pts[(k + 1) % 4];
        if (Math.abs(a[0] - b[0]) > 1e-4 && Math.abs(a[1] - b[1]) > 1e-4) { return false; }
      }
    }
    var beams = fnd.beams || [];
    for (var bi = 0; bi < beams.length; bi++) {
      var bm = beams[bi];
      if (Math.abs(bm.x1 - bm.x2) > 1e-4 && Math.abs(bm.y1 - bm.y2) > 1e-4) { return false; }
    }
    return true;
  }

  function generateMesh(fnd, opts) {
    opts = opts || {};
    var rafts = fnd.rafts || [];
    if (!rafts.length) {
      return { ok: false, error: "尚未布置筏板轮廓" };
    }
    var targetSize = clamp(num(opts.size != null ? opts.size : (fnd.mesh && fnd.mesh.size), 1.0), 0.25, 4.0);
    var forceCol = (fnd.mesh && fnd.mesh.forceColNodes !== false);
    if (fnd.mesh) { fnd.mesh.size = targetSize; fnd.mesh.elemOverrides = {}; }

    var reqMode = opts.mode || (fnd.mesh && fnd.mesh.mode) || "auto";
    var useMesher = !!opts.unstructured || (reqMode !== "auto" && reqMode !== "structured") || !isSimpleAxisAlignedRectRafts(fnd);
    var Mesher = global.RaftMesher || (typeof require === "function" ? (function () { try { return require("./raft_mesher.js"); } catch (_e) { return null; } })() : null);
    if (useMesher && Mesher && typeof Mesher.generateMesh === "function") {
      var effMode = (reqMode === "auto" || reqMode === "structured") ? "all-quad" : reqMode;
      var mOpts = Object.assign({}, opts, {
        size: targetSize,
        mode: effMode,
        queryLocalProps: queryLocalProps
      });
      var mRes = Mesher.generateMesh(fnd, mOpts);
      if (mRes && mRes.ok) {
        if (fnd.mesh) { fnd.mesh.mode = reqMode; }
        markDirty(fnd, 5);
        return mRes;
      }
    }

    var keyX = [], keyY = [], forcedX = [], forcedY = [];
    rafts.forEach(function (r) {
      (r.pts || []).forEach(function (p) { keyX.push(p[0]); keyY.push(p[1]); });
      (r.holes || []).forEach(function (h) {
        (h.pts || []).forEach(function (p) { keyX.push(p[0]); keyY.push(p[1]); });
      });
    });
    (fnd.piers || []).forEach(function (pd) {
      keyX.push(pd.x - pd.bx * 0.5, pd.x + pd.bx * 0.5);
      keyY.push(pd.y - pd.by * 0.5, pd.y + pd.by * 0.5);
    });
    (fnd.thickenZones || []).forEach(function (tz) {
      (tz.pts || []).forEach(function (p) { keyX.push(p[0]); keyY.push(p[1]); });
    });
    (fnd.sumps || []).forEach(function (sp) {
      var hx = sp.lx * 0.5 + num(sp.wallT, 0.3), hy = sp.ly * 0.5 + num(sp.wallT, 0.3);
      keyX.push(sp.x - hx, sp.x + hx); keyY.push(sp.y - hy, sp.y + hy);
    });
    (fnd.kZones || []).forEach(function (kz) {
      (kz.pts || []).forEach(function (p) { keyX.push(p[0]); keyY.push(p[1]); });
    });
    (fnd.beams || []).forEach(function (bm) {
      keyX.push(bm.x1, bm.x2); keyY.push(bm.y1, bm.y2);
    });
    if (forceCol) {
      getActiveSuperPoints(fnd).forEach(function (sp) {
        forcedX.push(sp.x); forcedY.push(sp.y);
        if (sp.kind === "wall" && sp.x1 != null && sp.x2 != null) {
          forcedX.push(sp.x1, sp.x2); forcedY.push(sp.y1, sp.y2);
        }
      });
      (fnd.loads && fnd.loads.extra || []).forEach(function (ex) {
        if (ex.type === "point") { forcedX.push(ex.x); forcedY.push(ex.y); }
      });
      (fnd.piles || []).forEach(function (pl) {
        forcedX.push(pl.x); forcedY.push(pl.y);
      });
    }

    var xs = buildCoordAxis(keyX, targetSize, forcedX);
    var ys = buildCoordAxis(keyY, targetSize, forcedY);

    // 防止网格过密（浏览器内保持响应速度）
    if (xs.length * ys.length > 3600) {
      var scale = Math.sqrt((xs.length * ys.length) / 3000);
      targetSize = round2(targetSize * scale);
      xs = buildCoordAxis(keyX, targetSize, forcedX);
      ys = buildCoordAxis(keyY, targetSize, forcedY);
    }

    var nodeMap = {};
    var nodes = [];
    var elems = [];
    var nextNid = 1, nextEid = 1;

    function getOrAddNode(ix, iy) {
      var key = ix + "_" + iy;
      if (nodeMap[key]) { return nodeMap[key]; }
      var n = { id: nextNid++, ix: ix, iy: iy, x: xs[ix], y: ys[iy], areaTrib: 0, kSum: 0 };
      nodeMap[key] = n;
      nodes.push(n);
      return n;
    }

    var totalArea = 0, worstAspect = 1.0;

    for (var j = 0; j < ys.length - 1; j++) {
      for (var i = 0; i < xs.length - 1; i++) {
        var x0 = xs[i], x1 = xs[i + 1], y0 = ys[j], y1 = ys[j + 1];
        var dx = x1 - x0, dy = y1 - y0;
        if (dx < 1e-4 || dy < 1e-4) { continue; }
        var cx = 0.5 * (x0 + x1), cy = 0.5 * (y0 + y1);
        var hostRaft = null;
        for (var r = 0; r < rafts.length; r++) {
          if (pointInRaft(cx, cy, rafts[r])) { hostRaft = rafts[r]; break; }
        }
        if (!hostRaft) { continue; }
        var lp = queryLocalProps(fnd, cx, cy, hostRaft);
        var n0 = getOrAddNode(i, j);
        var n1 = getOrAddNode(i + 1, j);
        var n2 = getOrAddNode(i + 1, j + 1);
        var n3 = getOrAddNode(i, j + 1);
        var area = dx * dy;
        totalArea += area;
        var aspect = Math.max(dx / dy, dy / dx);
        if (aspect > worstAspect) { worstAspect = aspect; }
        // 节点从属面积与 Winkler 弹簧累加
        var a4 = 0.25 * area;
        var k4 = lp.k * a4;
        [n0, n1, n2, n3].forEach(function (nd) {
          nd.areaTrib += a4;
          nd.kSum += k4;
        });
        elems.push({
          id: nextEid++,
          raftId: hostRaft.id,
          nodes: [n0.id, n1.id, n2.id, n3.id],
          cx: round3(cx), cy: round3(cy),
          dx: round3(dx), dy: round3(dy),
          area: round3(area),
          h: round3(lp.h),
          zBottom: round3(lp.zBottom),
          k: lp.k,
          conc: lp.conc,
          qAdd: 0,
          qAddCase: "D",
          customOverride: false,
          aspect: round2(aspect)
        });
      }
    }

    // 计算节点平均基床系数与柱/桩节点映射
    var nodeById = {};
    nodes.forEach(function (n) {
      n.kEff = n.areaTrib > 1e-9 ? n.kSum / n.areaTrib : num(fnd.params.k, 20000);
      nodeById[n.id] = n;
    });

    function findNearestNode(px, py) {
      var best = null, bestD = Infinity;
      for (var k = 0; k < nodes.length; k++) {
        var d = Math.hypot(nodes[k].x - px, nodes[k].y - py);
        if (d < bestD) { bestD = d; best = nodes[k]; }
      }
      return { node: best, dist: bestD };
    }

    var colNodeMap = {};
    getActiveSuperPoints(fnd).forEach(function (sp) {
      var hit = findNearestNode(sp.x, sp.y);
      if (hit.node) { colNodeMap[sp.id] = { nodeId: hit.node.id, dist: round3(hit.dist) }; }
    });

    var meshData = {
      xs: xs, ys: ys,
      nodes: nodes,
      elems: elems,
      colNodeMap: colNodeMap,
      stats: {
        nNodes: nodes.length,
        nElems: elems.length,
        totalArea: round2(totalArea),
        worstAspect: round2(worstAspect),
        effectiveSize: targetSize
      }
    };
    fnd.mesh.data = meshData;
    markDirty(fnd, 5);
    return { ok: true, mesh: meshData };
  }

  /* ================= 6. 模型检查（沿用 model_check 规则风格） ================= */

  function checkModel(fnd) {
    var items = [];
    function push(code, sev, title, detail, loc) {
      items.push({ code: code, severity: sev, title: title, detail: detail, loc: loc || null });
    }
    var p = fnd.params || {};
    var rafts = fnd.rafts || [];
    var superPts = getActiveSuperPoints(fnd);

    if (!rafts.length) {
      push("RF-01", "error", "未布置筏板轮廓", "请在第 3 步「布置」中使用自动外包、矩形或多边形绘制至少一块筏板。");
    }
    if (num(p.k, 0) <= 0) {
      push("RF-02", "error", "基床系数 k 未赋值或 ≤ 0", "当前全局基床系数 k = " + p.k + " kN/m³，须 > 0。");
    }
    if (num(p.fak, 0) <= 0) {
      push("RF-03", "error", "地基承载力特征值 fak ≤ 0", "请在第 1 步「参数」中输入有效的 fak。");
    }

    // 筏板几何与构造检查
    rafts.forEach(function (r) {
      var area = Math.abs(polyArea(r.pts));
      if (area < 0.5) {
        push("RF-04", "error", "筏板面积异常", r.name + " 面积仅 " + area.toFixed(2) + " m²，请检查轮廓点。", polyCentroid(r.pts));
      }
      if (num(r.h, 0) < 0.4) {
        push("RF-05", "warn", "平板式筏板厚度偏薄 (h < 400mm)", r.name + " 板厚 h=" + Math.round(num(r.h, 0) * 1000) + "mm，JGJ 6 建议平板式筏板不宜小于 400mm。", polyCentroid(r.pts));
      }
      if (r.k != null && num(r.k, 0) <= 0) {
        push("RF-06", "error", "筏板覆写基床系数无效", r.name + " 的 k ≤ 0。", polyCentroid(r.pts));
      }
    });

    // 柱/墙底点是否落在筏板内 + 外挑检查
    if (rafts.length && superPts.length) {
      var allPts = [];
      rafts.forEach(function (r) { allPts = allPts.concat(r.pts || []); });
      var rbb = polyBBox(allPts);
      var cbb = polyBBox(superPts.map(function (sp) { return [sp.x, sp.y]; }));
      superPts.forEach(function (sp) {
        var inside = rafts.some(function (r) { return pointInRaft(sp.x, sp.y, r); });
        if (!inside) {
          push("RF-07", "error", "柱/墙底点未落在任何筏板内", sp.label + " (" + sp.x + ", " + sp.y + ") 位于筏板轮廓外或板洞内。", [sp.x, sp.y]);
        }
      });
      var cantMin = Math.min(cbb.minX - rbb.minX, rbb.maxX - cbb.maxX, cbb.minY - rbb.minY, rbb.maxY - cbb.maxY);
      var cantMax = Math.max(cbb.minX - rbb.minX, rbb.maxX - cbb.maxX, cbb.minY - rbb.minY, rbb.maxY - cbb.maxY);
      if (cantMin < 0.3 && cantMin >= 0) {
        push("RF-08", "warn", "筏板外挑长度偏小", "最小外挑约 " + Math.round(cantMin * 1000) + "mm，建议满足柱边外挑与抗冲切构造要求。");
      }
      if (cantMax > 3.5) {
        push("RF-09", "warn", "筏板外挑长度偏大", "最大外挑约 " + cantMax.toFixed(2) + "m，请复核外挑悬臂弯矩与地基反力分布。");
      }
    }

    // 局部加厚区标高连续性 & 柱墩尺寸
    (fnd.piers || []).forEach(function (pd) {
      if (num(pd.hd, 0) < 0.2) {
        push("RF-10", "warn", "柱墩高度偏小", pd.name + " 墩高 hd=" + Math.round(num(pd.hd, 0) * 1000) + "mm。", [pd.x, pd.y]);
      }
    });
    (fnd.thickenZones || []).forEach(function (tz) {
      var c = polyCentroid(tz.pts);
      var onRaft = rafts.some(function (r) { return pointInRaft(c[0], c[1], r); });
      if (!onRaft) {
        push("RF-11", "warn", "局部加厚区中心不在筏板内", tz.name + " 与筏板位置可能不连续。", c);
      }
    });

    // 荷载校核
    if (!superPts.length && !(fnd.loads && fnd.loads.extra && fnd.loads.extra.length)) {
      push("RF-12", "warn", "尚未读取上部荷载或施加附加荷载", "请在第 2 步「荷载」点击读取上部荷载或添加附加荷载。");
    }
    if (fnd.loads && num(fnd.loads.sumNDiffPct, 0) > 1.0) {
      push("RF-13", "warn", "上部反力总和偏差 > 1%", "提取 ΣN=" + fnd.loads.extractedSumN + " kN 与上部总反力 " + fnd.loads.superSumN + " kN 偏差 " + fnd.loads.sumNDiffPct + "%。");
    }

    // 网格检查
    if (fnd.mesh && fnd.mesh.data && fnd.mesh.data.stats) {
      if (fnd.mesh.data.stats.worstAspect > 6.0) {
        push("RF-14", "warn", "网格存在狭长单元", "最差单元长宽比 = " + fnd.mesh.data.stats.worstAspect + "，建议调整目标网格尺寸。");
      }
    }

    var nErr = items.filter(function (x) { return x.severity === "error"; }).length;
    var nWarn = items.filter(function (x) { return x.severity === "warn"; }).length;
    var summary = { ok: nErr === 0, nErr: nErr, nWarn: nWarn, items: items };
    fnd.checks = summary;
    if (fnd.stepState && fnd.stepState.completed && nErr === 0 && fnd.mesh && fnd.mesh.data) {
      fnd.stepState.completed[4] = true;
    }
    return summary;
  }

  /* ================= 7. 有限元求解（弹性/非线性地基板 + 变k + 刚域 + 上部刚度 + 开裂挠度） ================= */

  /**
   * 分层总和法节点沉降计算（GB 50007 §5.3.5，Boussinesq 附加应力扩散）
   */
  function computeLayeredSettlement(fnd, mesh, elemPks) {
    var p = fnd.params || {};
    var Es_kPa = Math.max(1000, num(p.Es, 10.0) * 1000); // MPa -> kPa
    var zn = clamp(num(p.znDepth, 15.0), 3.0, 60.0);
    var psiS = clamp(num(p.psiS, 0.4), 0.2, 1.4);
    var nLayers = 6;
    var dz = zn / nLayers;
    var mNodes = mesh.nodes;
    var mElems = mesh.elems;
    var sNodes = new Array(mNodes.length);

    // 预计算每个网格单元的附加净压力合力 P_e = max(0, pk_e) * area_e
    var loads = [];
    for (var e = 0; e < mElems.length; e++) {
      var pk = Math.max(0, num(elemPks[e], 0));
      if (pk > 1e-4) {
        var el = mElems[e];
        loads.push({ cx: el.cx, cy: el.cy, P: pk * el.area, r0: Math.sqrt(el.area / Math.PI) });
      }
    }

    for (var i = 0; i < mNodes.length; i++) {
      var nd = mNodes[i];
      var sSum = 0;
      for (var lay = 0; lay < nLayers; lay++) {
        var z = (lay + 0.5) * dz;
        var sigZ = 0;
        for (var j = 0; j < loads.length; j++) {
          var ld = loads[j];
          var r2 = (nd.x - ld.cx) * (nd.x - ld.cx) + (nd.y - ld.cy) * (nd.y - ld.cy);
          // 圆形均布荷载中心等效平滑化 Boussinesq 应力（避免 r=0 奇异）
          var rEff2 = r2 + 0.35 * ld.r0 * ld.r0;
          var coeff = (1.5 / Math.PI) * Math.pow(z, 3) / Math.pow(rEff2 + z * z, 2.5);
          sigZ += ld.P * coeff;
        }
        sSum += (sigZ / Es_kPa) * dz;
      }
      sNodes[i] = round3(psiS * sSum * 1000); // mm
    }
    return sNodes;
  }

  function solveRaft(fnd, opts) {
    opts = opts || {};
    var Solver = (opts.solver) || global.FrameSolver || (typeof require === "function" ? require("./solver.js") : null);
    if (!Solver || typeof Solver.prepare !== "function") {
      return { ok: false, error: "未找到 FrameSolver 求解引擎" };
    }
    if (!fnd.mesh || !fnd.mesh.data || !fnd.mesh.data.elems.length) {
      var mr = generateMesh(fnd);
      if (!mr.ok) { return mr; }
    }
    var chk = checkModel(fnd);
    if (chk.nErr > 0 && !opts.ignoreErrors) {
      return { ok: false, error: "模型检查存在 " + chk.nErr + " 项阻断错误，请先修复", checks: chk };
    }

    var p = fnd.params;
    var faInfo = computeBearingCapacity(p);
    p.fa = faInfo.fa;
    var mesh = fnd.mesh.data;
    var mNodes = mesh.nodes;
    var mElems = mesh.elems;
    var concMap = CONC;
    var superPts = getActiveSuperPoints(fnd);

    var nodeIdxById = {};
    mNodes.forEach(function (n, idx) { nodeIdxById[n.id] = idx; });

    var pileSpringByNode = {};
    var pileNodeMap = {};
    (fnd.piles || []).forEach(function (pl) {
      var best = null, bestD = Infinity;
      for (var k = 0; k < mNodes.length; k++) {
        var d = Math.hypot(mNodes[k].x - pl.x, mNodes[k].y - pl.y);
        if (d < bestD) { bestD = d; best = mNodes[k]; }
      }
      if (best) {
        var kp = Math.max(0, num(pl.Kp, 80000));
        pileSpringByNode[best.id] = (pileSpringByNode[best.id] || 0) + kp;
        pileNodeMap[pl.id] = {
          nodeId: best.id, Kp: kp,
          Ra: num(pl.Ra, 1800), Rta: num(pl.Rta, 600),
          d: num(pl.d, 0.6), kind: pl.kind || "pile",
          x: pl.x, y: pl.y, name: pl.name || pl.id
        };
      }
    });

    // 柱/墙下刚域单元标记（SAFE Stiff Slab 属性，消除柱底奇异尖峰）
    var rigidElemMask = new Array(mElems.length);
    if (p.colRigidZone && superPts.length) {
      for (var reI = 0; reI < mElems.length; reI++) {
        var rel = mElems[reI];
        for (var spI = 0; spI < superPts.length; spI++) {
          var spR = superPts[spI];
          var hbx = Math.max(0.25, num(spR.bx, 0.5)) * 0.5;
          var hby = Math.max(0.25, num(spR.by, 0.5)) * 0.5;
          if (Math.abs(rel.cx - spR.x) <= hbx + rel.dx * 0.25 && Math.abs(rel.cy - spR.y) <= hby + rel.dy * 0.25) {
            rigidElemMask[reI] = true;
            break;
          }
        }
      }
    }

    // 预构建地基梁段（含映射回原始地基梁 ID）与可选上部刚度凝聚等代梁
    var baseMembers = [], baseMemMat = {}, baseMemSec = {}, baseMemDiv = {};
    var beamSegToParent = {};
    var nextMid = 1;
    var cmB = concMap[p.conc] || concMap.C35;
    (fnd.beams || []).forEach(function (bm) {
      var dx = bm.x2 - bm.x1, dy = bm.y2 - bm.y1;
      var L = Math.hypot(dx, dy);
      if (L < 0.1) { return; }
      var hitNodes = [];
      mNodes.forEach(function (n) {
        if (pointOnSegment(n.x, n.y, bm.x1, bm.y1, bm.x2, bm.y2, 0.08)) {
          var t = ((n.x - bm.x1) * dx + (n.y - bm.y1) * dy) / (L * L);
          hitNodes.push({ id: n.id, t: t });
        }
      });
      hitNodes.sort(function (a, b) { return a.t - b.t; });
      for (var k = 0; k < hitNodes.length - 1; k++) {
        if (hitNodes[k + 1].t - hitNodes[k].t < 1e-4) { continue; }
        var mid = nextMid++;
        baseMembers.push({ id: mid, a: hitNodes[k].id, b: hitNodes[k + 1].id, type: "beam" });
        baseMemMat[mid] = { label: cmB.label, E: cmB.E, nu: cmB.nu };
        baseMemSec[mid] = { type: "rect", b: num(bm.b, 0.5), h: num(bm.h, 1.2) };
        baseMemDiv[mid] = { n: 1 };
        beamSegToParent[mid] = bm.id;
      }
    });

    // 上部结构刚度共同作用（凝聚为相邻柱底间的等效连梁刚度，降低差异沉降与柱下弯矩）
    if (p.considerSuperStiff && superPts.length >= 2) {
      var stiffRatio = clamp(num(p.superStiffRatio, 0.3), 0.05, 1.5);
      var linked = {};
      for (var ia = 0; ia < superPts.length; ia++) {
        var sa = superPts[ia];
        var nA = (mesh.colNodeMap[sa.id] && mesh.colNodeMap[sa.id].nodeId);
        if (nA == null) { continue; }
        // 分别寻找 +X 和 +Y 方向最近的同轴相邻柱
        var bestX = null, bestDX = 14.0, bestY = null, bestDY = 14.0;
        for (var ib = 0; ib < superPts.length; ib++) {
          if (ia === ib) { continue; }
          var sb = superPts[ib];
          var ddx = sb.x - sa.x, ddy = sb.y - sa.y;
          if (ddx > 0.5 && Math.abs(ddy) < 0.6 && ddx < bestDX) { bestDX = ddx; bestX = sb; }
          if (ddy > 0.5 && Math.abs(ddx) < 0.6 && ddy < bestDY) { bestDY = ddy; bestY = sb; }
        }
        [bestX, bestY].forEach(function (nb) {
          if (!nb) { return; }
          var nB = mesh.colNodeMap[nb.id] && mesh.colNodeMap[nb.id].nodeId;
          if (nB == null || nB === nA) { return; }
          var key = nA < nB ? (nA + "_" + nB) : (nB + "_" + nA);
          if (linked[key]) { return; }
          linked[key] = true;
          var smid = nextMid++;
          baseMembers.push({ id: smid, a: nA, b: nB, type: "beam" });
          baseMemMat[smid] = { label: "SUPER_EQ", E: cmB.E * stiffRatio, nu: cmB.nu };
          baseMemSec[smid] = { type: "rect", b: 0.4, h: 0.9 };
          baseMemDiv[smid] = { n: 1 };
        });
      }
    }

    // 当前每个节点的有效基床系数数组（变 k 试算时更新）
    var nodalK = mNodes.map(function (n) { return Math.max(1e-3, n.kEff); });

    function prepareSolver(kNodeArr, elemStiffMult, soilActiveMask) {
      var sNodes = [];
      for (var i = 0; i < mNodes.length; i++) {
        var n = mNodes[i];
        var active = (!soilActiveMask || soilActiveMask[i] !== false);
        var kzSoil = active ? Math.max(1e-3, kNodeArr[i] * n.areaTrib) : 1e-4;
        var kzPile = pileSpringByNode[n.id] || 0;
        var kz = kzSoil + kzPile;
        var kh = Math.max(10, Math.max(1e-3, kNodeArr[i] * n.areaTrib) * 0.05);
        sNodes.push({
          id: n.id, x: n.x, y: n.y, z: 0,
          bc: { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false },
          springs: { kx: kh, ky: kh, kz: kz, krx: 0, kry: 0, krz: 0 }
        });
      }
      var sAreas = [], areaMat = {}, areaSec = {}, areaDiv = {};
      for (var e = 0; e < mElems.length; e++) {
        var el = mElems[e];
        var cm = concMap[el.conc] || concMap[p.conc] || concMap.C35;
        var mult = (elemStiffMult && elemStiffMult[e] != null) ? elemStiffMult[e] : 1.0;
        if (rigidElemMask[e]) { mult *= 8.0; }
        sAreas.push({ id: el.id, nodes: el.nodes.slice(), etype: "shell" });
        areaMat[el.id] = { label: cm.label, E: cm.E * mult, nu: cm.nu };
        areaSec[el.id] = { kind: "shell-thick", t: el.h };
        areaDiv[el.id] = { nx: 1, ny: 1 };
      }
      return Solver.prepare({
        model: { nodes: sNodes, members: baseMembers, areas: sAreas },
        AMESH: 1, NSUB: 1,
        areaMat: areaMat, areaSec: areaSec, areaDiv: areaDiv,
        memMat: baseMemMat, memSec: baseMemSec, memDiv: baseMemDiv
      });
    }

    // 2. 组装各基础工况的节点荷载（支持柱/墙刚域面分布荷载）
    var caseSet = { D: true };
    superPts.forEach(function (sp) {
      Object.keys(sp.cases || {}).forEach(function (cid) { caseSet[cid] = true; });
    });
    (fnd.loads.extra || []).forEach(function (ex) {
      if (ex.caseId) { caseSet[ex.caseId] = true; }
    });
    mElems.forEach(function (el) {
      if (Math.abs(num(el.qAdd, 0)) > 1e-6) { caseSet[el.qAddCase || "D"] = true; }
    });
    var baseCases = Object.keys(caseSet);

    function addNodeLoad(nlMap, nid, fx, fy, fz, mx, my) {
      if (!nlMap[nid]) { nlMap[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 }; }
      nlMap[nid].fx += fx || 0;
      nlMap[nid].fy += fy || 0;
      nlMap[nid].fz += fz || 0;
      nlMap[nid].mx += mx || 0;
      nlMap[nid].my += my || 0;
    }

    function nearestNodeId(x, y) {
      var best = mNodes[0], bestD = Infinity;
      for (var k = 0; k < mNodes.length; k++) {
        var d = Math.hypot(mNodes[k].x - x, mNodes[k].y - y);
        if (d < bestD) { bestD = d; best = mNodes[k]; }
      }
      return best ? best.id : null;
    }

    function addColumnLoad(nl, sp, c) {
      var N = num(c.N, 0), Mx = num(c.Mx, 0), My = num(c.My, 0), Vx = num(c.Vx, 0), Vy = num(c.Vy, 0);
      if (sp.kind === "wall" && sp.x1 != null && sp.x2 != null) {
        var L = Math.hypot(sp.x2 - sp.x1, sp.y2 - sp.y1);
        if (L > 0.1) {
          var nSeg = Math.max(2, Math.ceil(L / (mesh.stats.effectiveSize || 1.0)));
          var segNodes = [];
          for (var ws = 0; ws <= nSeg; ws++) {
            var wt = ws / nSeg;
            var wnid = nearestNodeId(sp.x1 + (sp.x2 - sp.x1) * wt, sp.y1 + (sp.y2 - sp.y1) * wt);
            if (wnid != null && segNodes.indexOf(wnid) < 0) { segNodes.push(wnid); }
          }
          if (segNodes.length >= 2) {
            var invW = 1 / segNodes.length;
            segNodes.forEach(function (wnid) {
              addNodeLoad(nl, wnid, Vx * invW, Vy * invW, -N * invW, Mx * invW, My * invW);
            });
            return;
          }
        }
      }
      if (p.colRigidZone) {
        var hbx = Math.max(0.25, num(sp.bx, 0.5)) * 0.5;
        var hby = Math.max(0.25, num(sp.by, 0.5)) * 0.5;
        var foot = [];
        for (var k = 0; k < mNodes.length; k++) {
          var nd = mNodes[k];
          if (Math.abs(nd.x - sp.x) <= hbx + 0.15 && Math.abs(nd.y - sp.y) <= hby + 0.15) {
            foot.push(nd);
          }
        }
        if (foot.length >= 2) {
          var invN = 1 / foot.length;
          // 按静力等效分配竖向力与弯矩
          var sX2 = 0, sY2 = 0;
          foot.forEach(function (nd) {
            sX2 += (nd.x - sp.x) * (nd.x - sp.x);
            sY2 += (nd.y - sp.y) * (nd.y - sp.y);
          });
          var remMx = sY2 > 1e-4 ? 0 : Mx;
          var remMy = sX2 > 1e-4 ? 0 : My;
          foot.forEach(function (nd) {
            var dFz = -N * invN;
            if (sX2 > 1e-4) { dFz += (-My * (nd.x - sp.x) / sX2); }
            if (sY2 > 1e-4) { dFz += (Mx * (nd.y - sp.y) / sY2); }
            addNodeLoad(nl, nd.id, Vx * invN, Vy * invN, dFz, remMx * invN, remMy * invN);
          });
          return;
        }
      }
      var nid = (mesh.colNodeMap[sp.id] && mesh.colNodeMap[sp.id].nodeId) || nearestNodeId(sp.x, sp.y);
      if (nid != null) {
        addNodeLoad(nl, nid, Vx, Vy, -N, Mx, My);
      }
    }

    var caseNodeLoads = {};
    var caseTotalFz = {};
    baseCases.forEach(function (cid) {
      var nl = {};
      superPts.forEach(function (sp) {
        var c = sp.cases && sp.cases[cid];
        if (c) { addColumnLoad(nl, sp, c); }
      });
      (fnd.loads.extra || []).forEach(function (ex) {
        if ((ex.caseId || "D") !== cid) { return; }
        if (ex.type === "point") {
          var nid = nearestNodeId(ex.x, ex.y);
          if (nid != null) { addNodeLoad(nl, nid, 0, 0, -num(ex.N, 0), num(ex.Mx, 0), num(ex.My, 0)); }
        } else if (ex.type === "line") {
          var L = Math.hypot(ex.x2 - ex.x1, ex.y2 - ex.y1);
          var nSeg = Math.max(2, Math.ceil(L / (mesh.stats.effectiveSize || 1.0)));
          var q = num(ex.q, 0);
          var dF = q * L / nSeg;
          for (var s = 0; s < nSeg; s++) {
            var t = (s + 0.5) / nSeg;
            var nidL = nearestNodeId(ex.x1 + (ex.x2 - ex.x1) * t, ex.y1 + (ex.y2 - ex.y1) * t);
            if (nidL != null) { addNodeLoad(nl, nidL, 0, 0, -dF, 0, 0); }
          }
        } else if (ex.type === "area") {
          var qa = num(ex.q, 0);
          mElems.forEach(function (el) {
            if (!ex.pts || !ex.pts.length || pointInPoly(el.cx, el.cy, ex.pts, true)) {
              var fN = -qa * el.area / Math.max(1, el.nodes.length);
              el.nodes.forEach(function (nidA) { addNodeLoad(nl, nidA, 0, 0, fN, 0, 0); });
            }
          });
        }
      });
      mElems.forEach(function (el) {
        var qAdd = num(el.qAdd, 0);
        if (Math.abs(qAdd) > 1e-6 && (el.qAddCase || "D") === cid) {
          var fN = -qAdd * el.area / Math.max(1, el.nodes.length);
          el.nodes.forEach(function (nidQ) { addNodeLoad(nl, nidQ, 0, 0, fN, 0, 0); });
        }
      });
      if (cid === "D") {
        var swOn = !!p.includeSelfWeight;
        var ob = Math.max(0, num(p.overburden, 0));
        if (swOn || ob > 0) {
          mElems.forEach(function (el) {
            var qSw = swOn ? 25.0 * el.h : 0;
            var fN = -(qSw + ob) * el.area / Math.max(1, el.nodes.length);
            el.nodes.forEach(function (nidS) { addNodeLoad(nl, nidS, 0, 0, fN, 0, 0); });
          });
        }
      }
      var sumFz = 0;
      Object.keys(nl).forEach(function (nid) { sumFz += nl[nid].fz; });
      caseNodeLoads[cid] = nl;
      caseTotalFz[cid] = round2(-sumFz);
    });

    // 水浮力独立工况（向上，fz > 0）
    var waterHead = Math.max(0, num(p.waterLevel, -1.5) - num(p.zBottom, -2.0));
    var qBuoy = 10.0 * waterHead;
    var buoyNL = {};
    var totalBuoyancy = 0;
    if (qBuoy > 0) {
      mElems.forEach(function (el) {
        var wh = Math.max(0, num(p.waterLevel, -1.5) - el.zBottom);
        var nnB = Math.max(1, el.nodes.length);
        var fN = 10.0 * wh * el.area / nnB;
        totalBuoyancy += nnB * fN;
        el.nodes.forEach(function (nidB) { addNodeLoad(buoyNL, nidB, 0, 0, fN, 0, 0); });
      });
    }

    // 3. 求解辅助函数（含地基梁内力提取）
    function solveWithPrep(prepObj, nl, kNodeArr, soilActiveMask) {
      var ana = Solver.solvePrepared(prepObj, { nodeLoads: nl });
      var wNodes = new Array(mNodes.length);
      var pNodes = new Array(mNodes.length);
      var sumRSoil = 0, sumRPile = 0;
      for (var i = 0; i < mNodes.length; i++) {
        var uz = ana.u[6 * i + 2];
        var wMm = -uz * 1000;
        var n = mNodes[i];
        var active = (!soilActiveMask || soilActiveMask[i] !== false);
        var kEffI = active ? kNodeArr[i] : 0;
        var pSoil = kEffI * (-uz);
        wNodes[i] = wMm;
        pNodes[i] = pSoil;
        sumRSoil += kEffI * n.areaTrib * (-uz);
        sumRPile += (pileSpringByNode[n.id] || 0) * (-uz);
      }
      var elemRes = new Array(mElems.length);
      var aeByAid = {};
      (ana.areaElems || []).forEach(function (ae) { aeByAid[ae.aid] = ae; });
      for (var e = 0; e < mElems.length; e++) {
        var el = mElems[e];
        var ae = aeByAid[el.id];
        var s = (ae && ae.s) || {};
        var wC = 0, pC = 0, kC = 0;
        var nnE = Math.max(1, el.nodes.length);
        for (var c = 0; c < nnE; c++) {
          var ni = nodeIdxById[el.nodes[c]];
          wC += wNodes[ni]; pC += pNodes[ni]; kC += kNodeArr[ni];
        }
        var invNnE = 1 / nnE;
        wC *= invNnE; pC *= invNnE; kC *= invNnE;
        var mxV = num(s.mx, 0), myV = num(s.my, 0), mxyV = num(s.mxy, 0);
        var abMxy = Math.abs(mxyV);
        elemRes[e] = {
          id: el.id, w: wC, pk: pC, kEff: round2(kC),
          mx: mxV, my: myV, mxy: mxyV,
          qx: num(s.vx, 0), qy: num(s.vy, 0),
          mxStarBot: Math.max(0, mxV + abMxy), myStarBot: Math.max(0, myV + abMxy),
          mxStarTop: Math.max(0, -mxV + abMxy), myStarTop: Math.max(0, -myV + abMxy)
        };
      }
      // 提取地基梁段内力包络
      var beamSegForces = {};
      (ana.elems || []).forEach(function (me) {
        var parentId = beamSegToParent[me.member];
        if (!parentId) { return; }
        if (!beamSegForces[parentId]) { beamSegForces[parentId] = { mPos: 0, mNeg: 0, vMax: 0 }; }
        var bf = beamSegForces[parentId];
        (me.pts || []).forEach(function (pt) {
          var mDom = Math.abs(num(pt.My, 0)) >= Math.abs(num(pt.Mz, 0)) ? num(pt.My, 0) : num(pt.Mz, 0);
          var vDom = Math.max(Math.abs(num(pt.Vy, 0)), Math.abs(num(pt.Vz, 0)));
          if (mDom > bf.mPos) { bf.mPos = mDom; }
          if (mDom < bf.mNeg) { bf.mNeg = mDom; }
          if (vDom > bf.vMax) { bf.vMax = vDom; }
        });
      });
      return {
        wNodes: wNodes, pNodes: pNodes, elems: elemRes,
        beamForces: beamSegForces,
        sumRSoil: sumRSoil, sumRPile: sumRPile
      };
    }

    function combineNodeLoads(terms) {
      var nl = {};
      var sumLoad = 0;
      terms.forEach(function (tm) {
        if (!tm.factor) { return; }
        var src = tm.caseId === "BUOY" ? buoyNL : caseNodeLoads[tm.caseId];
        if (!src) { return; }
        sumLoad += (tm.caseId === "BUOY" ? -totalBuoyancy : num(caseTotalFz[tm.caseId], 0)) * tm.factor;
        Object.keys(src).forEach(function (nid) {
          var v = src[nid];
          addNodeLoad(nl, Number(nid), v.fx * tm.factor, v.fy * tm.factor, v.fz * tm.factor, v.mx * tm.factor, v.my * tm.factor);
        });
      });
      return { nl: nl, sumLoad: sumLoad };
    }

    // 3a. 变基床系数迭代（分层总和法反算节点 k_i = pk_i / s_i，对标 YJK 沉降试算）
    var varKInfo = { enabled: !!p.varSubgradeK, iterations: 0, kMin: 0, kMax: 0, maxLayeredW: 0 };
    var prep = prepareSolver(nodalK, null, null);
    var layeredSettleNodes = null;
    if (p.varSubgradeK) {
      var slsInitTerms = [{ caseId: "D", factor: 1.0 }];
      if (caseNodeLoads.L) { slsInitTerms.push({ caseId: "L", factor: 1.0 }); }
      var slsCombNL = combineNodeLoads(slsInitTerms).nl;
      for (var vkIt = 0; vkIt < 3; vkIt++) {
        var rTmp = solveWithPrep(prep, slsCombNL, nodalK, null);
        var ePks = rTmp.elems.map(function (er) { return er.pk; });
        layeredSettleNodes = computeLayeredSettlement(fnd, mesh, ePks);
        var maxDeltaK = 0;
        for (var niK = 0; niK < mNodes.length; niK++) {
          var pkN = Math.max(1.0, rTmp.pNodes[niK]);
          var sM = Math.max(0.0005, layeredSettleNodes[niK] / 1000);
          var k0 = Math.max(1000, mNodes[niK].kEff);
          var kNew = clamp(pkN / sM, k0 * 0.25, k0 * 4.0);
          var kBlend = 0.45 * nodalK[niK] + 0.55 * kNew;
          maxDeltaK = Math.max(maxDeltaK, Math.abs(kBlend - nodalK[niK]) / Math.max(1, nodalK[niK]));
          nodalK[niK] = round2(kBlend);
        }
        varKInfo.iterations = vkIt + 1;
        prep = prepareSolver(nodalK, null, null);
        if (maxDeltaK < 0.03) { break; }
      }
      var kMinV = Infinity, kMaxV = -Infinity, maxLW = 0;
      nodalK.forEach(function (kv, idx) {
        if (kv < kMinV) { kMinV = kv; }
        if (kv > kMaxV) { kMaxV = kv; }
        if (layeredSettleNodes && layeredSettleNodes[idx] > maxLW) { maxLW = layeredSettleNodes[idx]; }
      });
      varKInfo.kMin = round2(kMinV); varKInfo.kMax = round2(kMaxV); varKInfo.maxLayeredW = round2(maxLW);
    }

    // 3b. 求解基础工况
    var solvedCases = {};
    baseCases.forEach(function (cid) {
      solvedCases[cid] = solveWithPrep(prep, caseNodeLoads[cid], nodalK, null);
    });
    if (qBuoy > 0) {
      solvedCases.BUOY = solveWithPrep(prep, buoyNL, nodalK, null);
    }

    // 4. 构造规范荷载组合（支持基底只压不拉非线性脱空迭代）
    var nonlinearSummary = {
      noTensionSoil: !!p.noTensionSoil,
      colRigidZone: !!p.colRigidZone,
      varSubgradeK: varKInfo,
      considerSuperStiff: !!p.considerSuperStiff,
      upliftCombos: []
    };

    function linearCombine(terms, comboTag) {
      var wNodes = new Array(mNodes.length).fill(0);
      var pNodes = new Array(mNodes.length).fill(0);
      var elems = mElems.map(function (el) {
        return { id: el.id, w: 0, pk: 0, kEff: el.k, mx: 0, my: 0, mxy: 0, qx: 0, qy: 0 };
      });
      var beamForces = {};
      var sumRSoil = 0, sumRPile = 0, sumLoad = 0;
      terms.forEach(function (tm) {
        var sc = solvedCases[tm.caseId];
        if (!sc || !tm.factor) { return; }
        var f = tm.factor;
        sumRSoil += sc.sumRSoil * f;
        sumRPile += sc.sumRPile * f;
        sumLoad += (tm.caseId === "BUOY" ? -totalBuoyancy : num(caseTotalFz[tm.caseId], 0)) * f;
        for (var i = 0; i < mNodes.length; i++) {
          wNodes[i] += sc.wNodes[i] * f;
          pNodes[i] += sc.pNodes[i] * f;
        }
        for (var e = 0; e < mElems.length; e++) {
          var dst = elems[e], src = sc.elems[e];
          dst.w += src.w * f; dst.pk += src.pk * f; dst.kEff = src.kEff;
          dst.mx += src.mx * f; dst.my += src.my * f; dst.mxy += src.mxy * f;
          dst.qx += src.qx * f; dst.qy += src.qy * f;
        }
        Object.keys(sc.beamForces || {}).forEach(function (bid) {
          var sb = sc.beamForces[bid];
          if (!beamForces[bid]) { beamForces[bid] = { mPos: 0, mNeg: 0, vMax: 0 }; }
          var m1 = sb.mPos * f, m2 = sb.mNeg * f;
          beamForces[bid].mPos += Math.max(m1, m2);
          beamForces[bid].mNeg += Math.min(m1, m2);
          beamForces[bid].vMax += sb.vMax * Math.abs(f);
        });
      });

      // 基底只压不拉（脱空迭代）：若组合出现受拉节点 (pk < 0)，释放受拉区土弹簧重新迭代求解
      var upliftInfo = { iterated: false, iterations: 0, tensionNodes: 0 };
      if (p.noTensionSoil) {
        var hasTension = false;
        for (var ti = 0; ti < pNodes.length; ti++) {
          if (pNodes[ti] < -1e-3) { hasTension = true; break; }
        }
        if (hasTension) {
          var combLoad = combineNodeLoads(terms);
          var activeMask = pNodes.map(function (pv) { return pv >= -1e-3; });
          var curRes = null;
          for (var uIt = 0; uIt < 8; uIt++) {
            // 至少保留 3 个受压节点避免整体刚体失稳（除非有抗拔桩）
            var activeCnt = activeMask.filter(Boolean).length;
            var hasPiles = Object.keys(pileSpringByNode).length > 0;
            if (activeCnt < 3 && !hasPiles) { break; }
            var nlPrep = prepareSolver(nodalK, null, activeMask);
            curRes = solveWithPrep(nlPrep, combLoad.nl, nodalK, activeMask);
            upliftInfo.iterated = true;
            upliftInfo.iterations = uIt + 1;
            var changed = false;
            var tCnt = 0;
            for (var ni = 0; ni < mNodes.length; ni++) {
              var shouldActive = curRes.wNodes[ni] >= -1e-4; // w >= 0 受压
              if (!shouldActive) { tCnt++; }
              if (shouldActive !== activeMask[ni]) {
                activeMask[ni] = shouldActive;
                changed = true;
              }
            }
            upliftInfo.tensionNodes = tCnt;
            if (!changed) { break; }
          }
          if (curRes) {
            wNodes = curRes.wNodes; pNodes = curRes.pNodes;
            elems = curRes.elems; beamForces = curRes.beamForces;
            sumRSoil = curRes.sumRSoil; sumRPile = curRes.sumRPile;
            sumLoad = combLoad.sumLoad;
            nonlinearSummary.upliftCombos.push({ combo: comboTag || "COMBO", iterations: upliftInfo.iterations, tensionNodes: upliftInfo.tensionNodes });
          }
        }
      }

      for (var e2 = 0; e2 < elems.length; e2++) {
        var er = elems[e2];
        var abMxy = Math.abs(er.mxy);
        er.mxStarBot = Math.max(0, er.mx + abMxy);
        er.myStarBot = Math.max(0, er.my + abMxy);
        er.mxStarTop = Math.max(0, -er.mx + abMxy);
        er.myStarTop = Math.max(0, -er.my + abMxy);
      }
      return {
        wNodes: wNodes, pNodes: pNodes, elems: elems, beamForces: beamForces,
        upliftInfo: upliftInfo,
        sumRSoil: round2(sumRSoil), sumRPile: round2(sumRPile),
        sumRTotal: round2(sumRSoil + sumRPile),
        sumLoad: round2(sumLoad),
        eqErrPct: Math.abs(sumLoad) > 1e-6 ? round3(Math.abs(sumRSoil + sumRPile - sumLoad) / Math.abs(sumLoad) * 100) : 0
      };
    }

    var gG = num(p.gammaG, 1.3), gQ = num(p.gammaQ, 1.5), psiQ = num(p.psiQ, 0.5);
    var gW = num(p.gammaW, 1.5), gE = num(p.gammaE, 1.4);
    var hasL = !!solvedCases.L;
    var hasWx = !!solvedCases.Wx, hasWy = !!solvedCases.Wy;
    var hasEx = !!solvedCases.Ex, hasEy = !!solvedCases.Ey;
    var hasBuoy = !!solvedCases.BUOY && !!p.includeBuoyancy;

    var combos = {};
    var slsTerms = [{ caseId: "D", factor: 1.0 }];
    if (hasL) { slsTerms.push({ caseId: "L", factor: 1.0 }); }
    if (hasBuoy) { slsTerms.push({ caseId: "BUOY", factor: 1.0 }); }
    combos.SLS = { id: "SLS", name: "标准组合 (D+L)", kind: "sls", data: linearCombine(slsTerms, "SLS") };

    var qpTerms = [{ caseId: "D", factor: 1.0 }];
    if (hasL) { qpTerms.push({ caseId: "L", factor: psiQ }); }
    combos.QP = { id: "QP", name: "准永久组合 (D+" + psiQ + "L)", kind: "quasi", data: linearCombine(qpTerms, "QP") };

    var ulsTerms = [{ caseId: "D", factor: gG }];
    if (hasL) { ulsTerms.push({ caseId: "L", factor: gQ }); }
    combos.ULS = { id: "ULS", name: "基本组合 (" + gG + "D+" + gQ + "L)", kind: "uls", data: linearCombine(ulsTerms, "ULS") };

    var ulsList = [combos.ULS];
    if (hasWx) {
      combos.ULS_WX = { id: "ULS_WX", name: "基本组合+Wx", kind: "uls",
        data: linearCombine([{ caseId: "D", factor: gG }, { caseId: "L", factor: hasL ? gQ * 0.7 : 0 }, { caseId: "Wx", factor: gW }], "ULS_WX") };
      ulsList.push(combos.ULS_WX);
    }
    if (hasWy) {
      combos.ULS_WY = { id: "ULS_WY", name: "基本组合+Wy", kind: "uls",
        data: linearCombine([{ caseId: "D", factor: gG }, { caseId: "L", factor: hasL ? gQ * 0.7 : 0 }, { caseId: "Wy", factor: gW }], "ULS_WY") };
      ulsList.push(combos.ULS_WY);
    }
    if (hasEx) {
      combos.ULS_EX = { id: "ULS_EX", name: "地震组合+Ex", kind: "uls",
        data: linearCombine([{ caseId: "D", factor: 1.2 }, { caseId: "L", factor: hasL ? 0.6 : 0 }, { caseId: "Ex", factor: gE }], "ULS_EX") };
      ulsList.push(combos.ULS_EX);
    }
    if (hasEy) {
      combos.ULS_EY = { id: "ULS_EY", name: "地震组合+Ey", kind: "uls",
        data: linearCombine([{ caseId: "D", factor: 1.2 }, { caseId: "L", factor: hasL ? 0.6 : 0 }, { caseId: "Ey", factor: gE }], "ULS_EY") };
      ulsList.push(combos.ULS_EY);
    }
    // 抗浮专用组合（标准抗浮 AF 与反向受弯基本组合 ULS_AF）
    if (solvedCases.BUOY && totalBuoyancy > 1e-3) {
      combos.AF = {
        id: "AF", name: "抗浮组合 (1.0D+1.0浮)", kind: "af",
        data: linearCombine([{ caseId: "D", factor: 1.0 }, { caseId: "BUOY", factor: 1.0 }], "AF")
      };
      if (p.includeBuoyancy) {
        combos.ULS_AF = {
          id: "ULS_AF", name: "抗浮基本组合 (1.0D+1.35浮)", kind: "uls",
          data: linearCombine([{ caseId: "D", factor: 1.0 }, { caseId: "BUOY", factor: 1.35 }], "ULS_AF")
        };
        ulsList.push(combos.ULS_AF);
      }
    }

    // 包络组合（取所有 ULS 组合绝对值最大包络）
    var envElems = mElems.map(function (el, idx) {
      var ref = ulsList[0].data.elems[idx];
      var out = Object.assign({}, ref);
      for (var c = 1; c < ulsList.length; c++) {
        var cur = ulsList[c].data.elems[idx];
        if (Math.abs(cur.w) > Math.abs(out.w)) { out.w = cur.w; }
        if (Math.abs(cur.pk) > Math.abs(out.pk)) { out.pk = cur.pk; }
        if (Math.abs(cur.mx) > Math.abs(out.mx)) { out.mx = cur.mx; }
        if (Math.abs(cur.my) > Math.abs(out.my)) { out.my = cur.my; }
        if (Math.abs(cur.qx) > Math.abs(out.qx)) { out.qx = cur.qx; }
        if (Math.abs(cur.qy) > Math.abs(out.qy)) { out.qy = cur.qy; }
        out.mxStarBot = Math.max(out.mxStarBot, cur.mxStarBot);
        out.myStarBot = Math.max(out.myStarBot, cur.myStarBot);
        out.mxStarTop = Math.max(out.mxStarTop, cur.mxStarTop);
        out.myStarTop = Math.max(out.myStarTop, cur.myStarTop);
      }
      return out;
    });
    var envBeamForces = {};
    ulsList.forEach(function (uc) {
      Object.keys(uc.data.beamForces || {}).forEach(function (bid) {
        var bf = uc.data.beamForces[bid];
        if (!envBeamForces[bid]) { envBeamForces[bid] = { mPos: 0, mNeg: 0, vMax: 0 }; }
        envBeamForces[bid].mPos = Math.max(envBeamForces[bid].mPos, bf.mPos);
        envBeamForces[bid].mNeg = Math.min(envBeamForces[bid].mNeg, bf.mNeg);
        envBeamForces[bid].vMax = Math.max(envBeamForces[bid].vMax, bf.vMax);
      });
    });
    combos.ENV_ULS = {
      id: "ENV_ULS", name: "基本组合包络", kind: "env",
      data: {
        wNodes: combos.ULS.data.wNodes.slice(),
        pNodes: combos.ULS.data.pNodes.slice(),
        elems: envElems,
        beamForces: envBeamForces,
        sumRSoil: combos.ULS.data.sumRSoil,
        sumRPile: combos.ULS.data.sumRPile,
        sumRTotal: combos.ULS.data.sumRTotal,
        sumLoad: combos.ULS.data.sumLoad,
        eqErrPct: combos.ULS.data.eqErrPct
      }
    };

    // 若未开启变 k 试算，也补充一次分层总和沉降参考值
    if (!layeredSettleNodes) {
      layeredSettleNodes = computeLayeredSettlement(fnd, mesh, combos.SLS.data.elems.map(function (e) { return e.pk; }));
    }

    // 5. 规范验算（含全冲切体系、局部抗浮、地基梁配筋等）
    var checksRes = runDesignChecks(fnd, mesh, combos, faInfo, totalBuoyancy, pileNodeMap, layeredSettleNodes);

    // 6. 配筋计算、连通域附加筋、实配裂缝迭代与板带设计
    var rebarRes = computeRebarAndCrack(fnd, mesh, combos);

    // 7. 长期开裂挠度估算（GB 50010 §7.2.3，对标 SAFE Cracked Long-Term Deflection）
    var cmCr = CONC[p.conc] || CONC.C35;
    var rbCr = REBAR[p.rebar] || REBAR.HRB400;
    var qpElems = combos.QP.data.elems;
    var crackStiffMult = new Array(mElems.length);
    var crackedCount = 0;
    for (var ec = 0; ec < mElems.length; ec++) {
      var elC = mElems[ec];
      var reC = rebarRes.elems[ec];
      var qC = qpElems[ec];
      var Mqp = Math.max(qC.mxStarBot, qC.myStarBot, qC.mxStarTop, qC.myStarTop);
      var Mcr = 1.55 * cmCr.ftk * (1000 * elC.h * elC.h * 1e6 / 6) / 1e6; // kN·m/m
      if (Mqp > Mcr * 0.85) {
        crackedCount++;
        var asProvAvg = Math.max(reC.asProvXBot, reC.asProvYBot, reC.asProvXTop, reC.asProvYTop);
        var h0mm = Math.max(100, elC.h * 1000 - num(p.coverBottom, 50) - 10);
        var rho = asProvAvg / (1000 * h0mm);
        var alphaE = rbCr.Es / (cmCr.E / 1000);
        var BsRatio = clamp(0.85 * alphaE * rho * 12 / (1.15 + 6 * alphaE * rho), 0.28, 0.85);
        var theta = 1.6; // 准永久荷载长期徐变挠度增长系数
        crackStiffMult[ec] = clamp(BsRatio / theta, 0.22, 0.80);
      } else {
        crackStiffMult[ec] = 1.0 / 1.35; // 未开裂截面长期徐变折减
      }
    }
    var crPrep = prepareSolver(nodalK, crackStiffMult, null);
    var qpLoadComb = combineNodeLoads(qpTerms);
    var crSol = solveWithPrep(crPrep, qpLoadComb.nl, nodalK, null);
    var maxWCracked = 0;
    for (var ec2 = 0; ec2 < mElems.length; ec2++) {
      var wc = round3(crSol.elems[ec2].w);
      rebarRes.elems[ec2].wCracked = wc;
      combos.QP.data.elems[ec2].wCracked = wc;
      if (wc > maxWCracked) { maxWCracked = wc; }
    }
    checksRes.crackedDeflection = {
      maxWElastic: checksRes.settlement.maxW,
      maxWCracked: round2(maxWCracked),
      crackedElemPct: round2(crackedCount / Math.max(1, mElems.length) * 100),
      ampRatio: checksRes.settlement.maxW > 1e-3 ? round2(maxWCracked / checksRes.settlement.maxW) : 1.0,
      pass: maxWCracked <= 200
    };

    var result = {
      ok: true,
      solvedAt: new Date().toISOString(),
      faInfo: faInfo,
      baseCases: baseCases,
      combos: combos,
      nonlinear: nonlinearSummary,
      verifications: checksRes,
      rebar: rebarRes,
      summary: {
        totalArea: mesh.stats.totalArea,
        sumLoadSLS: combos.SLS.data.sumLoad,
        sumRTotalSLS: combos.SLS.data.sumRTotal,
        eqErrPctSLS: combos.SLS.data.eqErrPct,
        maxW_mm: checksRes.settlement.maxW,
        maxWCracked_mm: checksRes.crackedDeflection.maxWCracked,
        minW_mm: checksRes.settlement.minW,
        maxPk_kPa: checksRes.bearing.pkMax,
        avgPk_kPa: checksRes.bearing.pkAvg,
        fa_kPa: faInfo.fa,
        allPass: checksRes.allPass
      }
    };
    fnd.results = result;
    if (fnd.stepState) {
      fnd.stepState.completed[5] = true;
      fnd.stepState.dirtyFrom = null;
    }
    return result;
  }

  /* ================= 8. 规范验算（GB 50007 / JGJ 6 / JGJ 94 / GB 50010） ================= */

  /**
   * 冲切抗剪箍筋/栓钉设计（GB 50010 §6.5.3）：当混凝土单靠冲切超限时计算配筋
   */
  function calcPunchingStirrup(Fl_kN, tauMax_kPa, tauLim_kPa, um_m, h0_m, betaH, ft_kPa, fy_MPa) {
    if (tauMax_kPa <= tauLim_kPa + 1e-6) {
      return { needed: false, sectionOk: true, Asvu_mm2: 0, text: "混凝土满足，无需抗冲切筋" };
    }
    var tauCap = 1.2 * betaH * ft_kPa; // 配抗冲切箍筋/栓钉的截面承载力上限
    var sectionOk = tauMax_kPa <= tauCap + 1e-6;
    // GB 50010 §6.5.3: Fl <= 0.5*ft*eta*um*h0 + 0.8*fyv*Asvu
    // 等效按剪应力差计算每圈所需箍筋/栓钉总截面积 Asvu (mm²)
    var dTau = Math.max(0, tauMax_kPa - 0.5 * tauLim_kPa / 0.7);
    var Fneed_N = dTau * um_m * h0_m * 1000;
    var fyv = Math.min(360, num(fy_MPa, 360));
    var Asvu = Fneed_N / Math.max(1, 0.8 * fyv); // mm²
    var dia = Asvu > 2200 ? 12 : 10;
    var a1 = Math.PI * dia * dia / 4;
    var nLegs = Math.max(8, Math.ceil(Asvu / a1));
    var sp = clamp(Math.round((um_m * 1000) / Math.max(4, nLegs) / 10) * 10, 80, 150);
    var nRings = Math.max(3, Math.ceil(1.5 * h0_m / Math.max(0.1, h0_m * 0.35)));
    return {
      needed: true,
      sectionOk: sectionOk,
      tauCap: round2(tauCap),
      Asvu_mm2: round2(Asvu),
      text: sectionOk
        ? ("需配抗冲切箍筋/栓钉：C" + dia + "@" + sp + " (" + nRings + "圈, Asvu=" + Math.round(Asvu) + "mm²)")
        : ("截面超限 (τ=" + round2(tauMax_kPa) + ">" + round2(tauCap) + "kPa)，须加厚筏板或增设柱墩")
    };
  }

  /**
   * 估算板洞对柱下冲切临界截面周长 um 的有效扣除长度（GB 50010 §6.5.1）
   */
  function calcHoleUmDeduction(cx, cy, h0, umRaw, rafts) {
    var deduct = 0;
    var rMax = 6.0 * h0;
    var rCrit = Math.max(0.3, umRaw / (2 * Math.PI));
    (rafts || []).forEach(function (r) {
      (r.holes || []).forEach(function (h) {
        if (!h.pts || h.pts.length < 3) { return; }
        var hc = polyCentroid(h.pts);
        var dist = Math.hypot(hc[0] - cx, hc[1] - cy);
        if (dist > rMax || dist < 1e-4) { return; }
        // 统计板洞顶点相对柱心的最大张角
        var baseAng = Math.atan2(hc[1] - cy, hc[0] - cx);
        var minDa = 0, maxDa = 0;
        h.pts.forEach(function (pt) {
          var a = Math.atan2(pt[1] - cy, pt[0] - cx) - baseAng;
          while (a > Math.PI) { a -= 2 * Math.PI; }
          while (a < -Math.PI) { a += 2 * Math.PI; }
          if (a < minDa) { minDa = a; }
          if (a > maxDa) { maxDa = a; }
        });
        var spanAng = Math.min(Math.PI, maxDa - minDa);
        deduct += spanAng * rCrit;
      });
    });
    return Math.min(umRaw * 0.45, round3(deduct));
  }

  function runDesignChecks(fnd, mesh, combos, faInfo, totalBuoyancy, pileNodeMap, layeredSettleNodes) {
    var p = fnd.params;
    var cm = CONC[p.conc] || CONC.C35;
    var rbMat = REBAR[p.rebar] || REBAR.HRB400;
    var sls = combos.SLS.data;
    var qp = combos.QP.data;
    var uls = combos.ENV_ULS.data;
    var mElems = mesh.elems;
    var mNodes = mesh.nodes;
    var totalArea = Math.max(1e-6, mesh.stats.totalArea);

    // 8.1 地基承载力验算 (GB 50007 §5.2)
    var pkMax = -Infinity, pkMin = Infinity, pkSumArea = 0, zeroStressArea = 0;
    var exceedElems = [];
    var pkMaxLoc = [0, 0];
    mElems.forEach(function (el, idx) {
      var pk = sls.elems[idx].pk;
      pkSumArea += pk * el.area;
      if (pk > pkMax) { pkMax = pk; pkMaxLoc = [el.cx, el.cy]; }
      if (pk < pkMin) { pkMin = pk; }
      if (pk <= 1e-4) { zeroStressArea += el.area; }
      if (pk > faInfo.faMax) { exceedElems.push(el.id); }
    });
    var pkAvg = pkSumArea / totalArea;
    var bearingPass = (pkAvg <= faInfo.fa + 1e-6) && (pkMax <= faInfo.faMax + 1e-6);

    // 8.2 偏心距验算 (JGJ 6 §5.1.3，准永久组合 e <= 0.1 W/A)
    var cxGeo = 0, cyGeo = 0;
    mElems.forEach(function (el) { cxGeo += el.cx * el.area; cyGeo += el.cy * el.area; });
    cxGeo /= totalArea; cyGeo /= totalArea;
    var Ix = 0, Iy = 0, xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
    mElems.forEach(function (el) {
      var dx = el.cx - cxGeo, dy = el.cy - cyGeo;
      Iy += el.area * (dx * dx + el.dx * el.dx / 12);
      Ix += el.area * (dy * dy + el.dy * el.dy / 12);
      if (el.cx - el.dx * 0.5 < xMin) { xMin = el.cx - el.dx * 0.5; }
      if (el.cx + el.dx * 0.5 > xMax) { xMax = el.cx + el.dx * 0.5; }
      if (el.cy - el.dy * 0.5 < yMin) { yMin = el.cy - el.dy * 0.5; }
      if (el.cy + el.dy * 0.5 > yMax) { yMax = el.cy + el.dy * 0.5; }
    });
    var Wx = Ix / Math.max(0.1, Math.max(Math.abs(yMax - cyGeo), Math.abs(cyGeo - yMin)));
    var Wy = Iy / Math.max(0.1, Math.max(Math.abs(xMax - cxGeo), Math.abs(cxGeo - xMin)));
    var sumNqp = 0, sumMxQp = 0, sumMyQp = 0;
    mElems.forEach(function (el, idx) {
      var f = qp.elems[idx].pk * el.area;
      sumNqp += f;
      sumMxQp += f * (el.cy - cyGeo);
      sumMyQp += f * (el.cx - cxGeo);
    });
    var ex = Math.abs(sumNqp) > 1e-6 ? sumMyQp / sumNqp : 0;
    var ey = Math.abs(sumNqp) > 1e-6 ? sumMxQp / sumNqp : 0;
    var eLimX = 0.1 * Wy / totalArea;
    var eLimY = 0.1 * Wx / totalArea;
    var eccPass = Math.abs(ex) <= eLimX + 1e-6 && Math.abs(ey) <= eLimY + 1e-6;

    // 8.3 柱/墙下冲切验算 (含洞口周长扣除、不平衡弯矩、抗冲切配筋设计) & h0 受剪
    var punchingRows = [];
    var shearRows = [];
    var pierBearingRows = [];
    var pierPunchRows = [];
    var groupPunchRows = [];
    var pilePunchRows = [];
    var gG = num(p.gammaG, 1.3), gQ = num(p.gammaQ, 1.5);
    var coverBotM = num(p.coverBottom, 50) / 1000;
    var ft_kPa = cm.ft * 1000;
    var fc_kPa = cm.fc * 1000;
    var rbbAll = polyBBox(fnd.rafts.reduce(function (a, r) { return a.concat(r.pts || []); }, []));
    var superPts = getActiveSuperPoints(fnd);

    superPts.forEach(function (sp) {
      var hostRaft = fnd.rafts.find(function (r) { return pointInRaft(sp.x, sp.y, r); }) || fnd.rafts[0];
      var lp = queryLocalProps(fnd, sp.x, sp.y, hostRaft);
      var h = lp.h;
      var h0 = Math.max(0.15, h - coverBotM - 0.02);
      var bx = Math.max(0.2, num(sp.bx, 0.5));
      var by = Math.max(0.2, num(sp.by, 0.5));
      var isWall = sp.kind === "wall";

      var cD = (sp.cases && sp.cases.D) || {};
      var cL = (sp.cases && sp.cases.L) || {};
      var Nd = gG * num(cD.N, 0) + gQ * num(cL.N, 0);
      var Mxd = gG * num(cD.Mx, 0) + gQ * num(cL.Mx, 0);
      var Myd = gG * num(cD.My, 0) + gQ * num(cL.My, 0);

      var dL = sp.x - rbbAll.minX, dR = rbbAll.maxX - sp.x;
      var dB = sp.y - rbbAll.minY, dT = rbbAll.maxY - sp.y;
      var nearX = (dL < bx * 0.5 + h0 * 0.5 + 0.1) || (dR < bx * 0.5 + h0 * 0.5 + 0.1);
      var nearY = (dB < by * 0.5 + h0 * 0.5 + 0.1) || (dT < by * 0.5 + h0 * 0.5 + 0.1);
      var posType = isWall ? (nearX || nearY ? "wall-corner" : "wall-end")
        : ((nearX && nearY) ? "corner" : ((nearX || nearY) ? "edge" : "interior"));
      var alphaS = (posType === "interior") ? 40 : ((posType === "edge" || posType === "wall-end") ? 30 : 20);

      var cx1 = bx + h0, cy1 = by + h0;
      var umRaw = (posType === "interior") ? 2 * (cx1 + cy1)
        : ((posType === "edge" || posType === "wall-end") ? (nearX ? (2 * cx1 + cy1) : (cx1 + 2 * cy1)) : (cx1 + cy1));
      var umHoleDeduct = calcHoleUmDeduction(sp.x, sp.y, h0, umRaw, fnd.rafts);
      var um = Math.max(0.3, umRaw - umHoleDeduct);
      var Al = cx1 * cy1;
      var nid = mesh.colNodeMap[sp.id] && mesh.colNodeMap[sp.id].nodeId;
      var ni = nid != null ? mNodes.findIndex(function (n) { return n.id === nid; }) : -1;
      var pNetUls = ni >= 0 ? Math.max(0, uls.pNodes[ni] - (p.includeSelfWeight ? 25 * h * gG : 0)) : 0;
      var Fl = Math.max(0, Nd - pNetUls * Al);

      var betaH = h0 <= 0.8 ? 1.0 : (h0 >= 2.0 ? 0.9 : 1.0 - 0.1 * (h0 - 0.8) / 1.2);
      var betaS = Math.max(2, Math.max(bx / by, by / bx));
      var eta1 = 0.4 + 1.2 / betaS;
      var eta2 = 0.5 + alphaS * h0 / (4 * um);
      var etaUse = Math.min(eta1, eta2, 1.0);
      var tauLim = 0.7 * betaH * ft_kPa * etaUse;

      var alphaMx = 1 - 1 / (1 + (2 / 3) * Math.sqrt(cy1 / cx1));
      var alphaMy = 1 - 1 / (1 + (2 / 3) * Math.sqrt(cx1 / cy1));
      var Isx = (h0 * Math.pow(cy1, 3) / 6) + (cy1 * Math.pow(h0, 3) / 6) + (h0 * cx1 * cy1 * cy1 / 2);
      var Isy = (h0 * Math.pow(cx1, 3) / 6) + (cx1 * Math.pow(h0, 3) / 6) + (h0 * cy1 * cx1 * cx1 / 2);
      var tauV = Fl / (um * h0);
      var tauM = (alphaMx * Math.abs(Mxd) * (cy1 * 0.5) / Math.max(1e-6, Isx)) +
                 (alphaMy * Math.abs(Myd) * (cx1 * 0.5) / Math.max(1e-6, Isy));
      var tauMax = tauV + tauM;
      var ratio = tauLim > 1e-6 ? tauMax / tauLim : 0;
      var stirrup = calcPunchingStirrup(Fl, tauMax, tauLim, um, h0, betaH, ft_kPa, rbMat.fy);

      punchingRows.push({
        id: sp.id, label: sp.label, kind: sp.kind || "col", x: sp.x, y: sp.y, bx: bx, by: by,
        posType: posType, h: round3(h), h0: round3(h0),
        Nd: round2(Nd), Fl: round2(Fl), um: round2(um), umHoleDeduct: round2(umHoleDeduct),
        cx1: round3(cx1), cy1: round3(cy1),
        tauV: round2(tauV), tauM: round2(tauM), tauMax: round2(tauMax),
        tauLim: round2(tauLim), ratio: round3(ratio),
        stirrup: stirrup,
        pass: ratio <= 1.0
      });

      // 距柱边 h0 处斜截面受剪验算 (JGJ 6 §6.2.4)
      var maxQ = 0;
      var rSearch = Math.max(bx, by) * 0.5 + h0 + 0.5;
      mElems.forEach(function (el, idx) {
        if (Math.hypot(el.cx - sp.x, el.cy - sp.y) <= rSearch) {
          var qv = Math.hypot(uls.elems[idx].qx, uls.elems[idx].qy);
          if (qv > maxQ) { maxQ = qv; }
        }
      });
      var vLim = 0.7 * betaH * ft_kPa * h0;
      var vRatio = vLim > 1e-6 ? maxQ / vLim : 0;
      shearRows.push({
        id: sp.id, label: sp.label, x: sp.x, y: sp.y, h0: round3(h0),
        Vmax: round2(maxQ), Vlim: round2(vLim), ratio: round3(vRatio), pass: vRatio <= 1.0
      });
    });

    // 8.3b 双柱近距联合冲切自动识别与验算
    for (var ga = 0; ga < punchingRows.length; ga++) {
      for (var gb = ga + 1; gb < punchingRows.length; gb++) {
        var pa = punchingRows[ga], pb = punchingRows[gb];
        var dxG = Math.abs(pa.x - pb.x), dyG = Math.abs(pa.y - pb.y);
        if (dxG < 0.5 * (pa.cx1 + pb.cx1) && dyG < 0.5 * (pa.cy1 + pb.cy1)) {
          var minXG = Math.min(pa.x - pa.cx1 * 0.5, pb.x - pb.cx1 * 0.5);
          var maxXG = Math.max(pa.x + pa.cx1 * 0.5, pb.x + pb.cx1 * 0.5);
          var minYG = Math.min(pa.y - pa.cy1 * 0.5, pb.y - pb.cy1 * 0.5);
          var maxYG = Math.max(pa.y + pa.cy1 * 0.5, pb.y + pb.cy1 * 0.5);
          var umG = 2 * ((maxXG - minXG) + (maxYG - minYG));
          var h0G = Math.min(pa.h0, pb.h0);
          var FlG = pa.Fl + pb.Fl;
          var betaHG = h0G <= 0.8 ? 1.0 : (h0G >= 2.0 ? 0.9 : 1.0 - 0.1 * (h0G - 0.8) / 1.2);
          var tauG = FlG / Math.max(1e-4, umG * h0G);
          var tauLimG = 0.7 * betaHG * ft_kPa;
          var ratioG = tauLimG > 1e-6 ? tauG / tauLimG : 0;
          groupPunchRows.push({
            id: pa.id + "+" + pb.id,
            label: "联合冲切 " + pa.id + "+" + pb.id,
            x: round2(0.5 * (pa.x + pb.x)), y: round2(0.5 * (pa.y + pb.y)),
            um: round2(umG), h0: round3(h0G), Fl: round2(FlG),
            tauMax: round2(tauG), tauLim: round2(tauLimG), ratio: round3(ratioG),
            stirrup: calcPunchingStirrup(FlG, tauG, tauLimG, umG, h0G, betaHG, ft_kPa, rbMat.fy),
            pass: ratioG <= 1.0
          });
        }
      }
    }

    // 8.3c 柱墩局部受压 (GB 50010 §6.6) 与柱墩外边缘二次冲切 (JGJ 6 §6.2.3)
    (fnd.piers || []).forEach(function (pd) {
      var sp = superPts.find(function (c) {
        return Math.hypot(c.x - pd.x, c.y - pd.y) < Math.max(pd.bx, pd.by) * 0.5;
      });
      var cD = (sp && sp.cases && sp.cases.D) || {};
      var cL = (sp && sp.cases && sp.cases.L) || {};
      var Nd = gG * num(cD.N, 0) + gQ * num(cL.N, 0);
      var Al = sp ? Math.max(0.04, num(sp.bx, 0.5) * num(sp.by, 0.5)) : 0.25;
      var Ab = Math.max(Al, pd.bx * pd.by);
      var betaL = Math.min(Math.sqrt(Ab / Al), 2.0);
      var FlLim = 1.35 * 1.0 * betaL * fc_kPa * Al;
      var ratio = FlLim > 1e-6 ? Nd / FlLim : 0;
      pierBearingRows.push({
        id: pd.id, name: pd.name, x: pd.x, y: pd.y,
        Nd: round2(Nd), FlLim: round2(FlLim), betaL: round2(betaL),
        ratio: round3(ratio), pass: ratio <= 1.0
      });

      // 柱墩外边缘二次冲切（以基础平板有效高度 h0_slab 验算）
      var hostRaftP = fnd.rafts.find(function (r) { return pointInRaft(pd.x, pd.y, r); }) || fnd.rafts[0];
      var hSlab = hostRaftP ? num(hostRaftP.h, 1.0) : 1.0;
      var h0Slab = Math.max(0.15, hSlab - coverBotM - 0.02);
      var px1 = pd.bx + h0Slab, py1 = pd.by + h0Slab;
      var umP = 2 * (px1 + py1);
      var pIdx = mNodes.findIndex(function (n) { return Math.hypot(n.x - pd.x, n.y - pd.y) < 1.5; });
      var pNetP = pIdx >= 0 ? Math.max(0, uls.pNodes[pIdx] - (p.includeSelfWeight ? 25 * hSlab * gG : 0)) : 0;
      var FlP = Math.max(0, Nd - pNetP * px1 * py1);
      var betaHP = h0Slab <= 0.8 ? 1.0 : (h0Slab >= 2.0 ? 0.9 : 1.0 - 0.1 * (h0Slab - 0.8) / 1.2);
      var tauP = FlP / Math.max(1e-4, umP * h0Slab);
      var tauLimP = 0.7 * betaHP * ft_kPa;
      var ratioP = tauLimP > 1e-6 ? tauP / tauLimP : 0;
      pierPunchRows.push({
        id: pd.id, name: pd.name + " 外缘二次冲切", x: pd.x, y: pd.y,
        h0: round3(h0Slab), um: round2(umP), Fl: round2(FlP),
        tauMax: round2(tauP), tauLim: round2(tauLimP), ratio: round3(ratioP),
        stirrup: calcPunchingStirrup(FlP, tauP, tauLimP, umP, h0Slab, betaHP, ft_kPa, rbMat.fy),
        pass: ratioP <= 1.0
      });
    });

    // 8.4 整体抗浮与局部抗浮验算 (GB 50007 §5.4.3 / JGJ 476)
    var G_total = Math.max(0, combos.SLS.data.sumLoad + (p.includeBuoyancy ? totalBuoyancy : 0));
    var kwVal = totalBuoyancy > 1e-3 ? G_total / totalBuoyancy : 99.9;
    var kwLim = num(p.kwMin, 1.05);
    var maxUpliftMm = 0, upliftArea = 0;
    if (combos.AF && combos.AF.data) {
      combos.AF.data.elems.forEach(function (er, idx) {
        if (er.w < -1e-4) {
          upliftArea += mElems[idx].area;
          if (-er.w > maxUpliftMm) { maxUpliftMm = -er.w; }
        }
      });
    }
    var upliftAreaPct = round2(upliftArea / totalArea * 100);
    var localAntiFloatPass = totalBuoyancy <= 1e-3 || maxUpliftMm <= 0.5;
    var antiFloatPass = (totalBuoyancy <= 1e-3 || kwVal >= kwLim) && localAntiFloatPass;

    // 8.5 沉降、倾斜与分层总和法沉降参考 (GB 50007 §5.3)
    var maxW = -Infinity, minW = Infinity, maxWLoc = [0, 0], minWLoc = [0, 0];
    mNodes.forEach(function (n, idx) {
      var w = qp.wNodes[idx];
      if (w > maxW) { maxW = w; maxWLoc = [n.x, n.y]; }
      if (w < minW) { minW = w; minWLoc = [n.x, n.y]; }
    });
    var maxLayeredW = layeredSettleNodes && layeredSettleNodes.length
      ? Math.max.apply(null, layeredSettleNodes) : 0;
    var spanDiag = Math.max(1.0, Math.hypot(xMax - xMin, yMax - yMin));
    var diffW = Math.max(0, maxW - minW);
    var tilt = (diffW / 1000) / spanDiag;
    var tiltLim = 0.002;
    var settlePass = maxW <= 200 && tilt <= tiltLim;

    // 8.6 桩承载力与桩对筏板冲切验算 (JGJ 94 §5.9.7)
    var pileRows = [];
    (fnd.piles || []).forEach(function (pl) {
      var pm = pileNodeMap[pl.id];
      if (!pm) { return; }
      var ni = mNodes.findIndex(function (n) { return n.id === pm.nodeId; });
      if (ni < 0) { return; }
      var wM = sls.wNodes[ni] / 1000;
      var Np = pm.Kp * wM;
      var lim = Np >= 0 ? pm.Ra : pm.Rta;
      var ratio = lim > 1e-6 ? Math.abs(Np) / lim : 0;
      pileRows.push({
        id: pl.id, name: pl.name, kind: pl.kind || "pile", x: pl.x, y: pl.y,
        Np: round2(Np), Ra: pm.Ra, Rta: pm.Rta, ratio: round3(ratio), pass: ratio <= 1.0
      });

      // 桩顶向上冲切筏板验算 (基本组合 Np_d = 1.35 * |Np|)
      var hostRaftPl = fnd.rafts.find(function (r) { return pointInRaft(pl.x, pl.y, r); }) || fnd.rafts[0];
      var lpPl = queryLocalProps(fnd, pl.x, pl.y, hostRaftPl);
      var h0Pl = Math.max(0.15, lpPl.h - coverBotM - 0.02);
      var dPile = Math.max(0.25, num(pl.d, 0.6));
      var umPl = Math.PI * (dPile + h0Pl);
      var Npd = Math.abs(Np) * gG;
      var betaHPl = h0Pl <= 0.8 ? 1.0 : (h0Pl >= 2.0 ? 0.9 : 1.0 - 0.1 * (h0Pl - 0.8) / 1.2);
      var tauPl = Npd / Math.max(1e-4, umPl * h0Pl);
      var tauLimPl = 0.7 * betaHPl * ft_kPa;
      var ratioPl = tauLimPl > 1e-6 ? tauPl / tauLimPl : 0;
      pilePunchRows.push({
        id: pl.id, name: (pl.name || pl.id) + " 桩冲切", x: pl.x, y: pl.y,
        d: dPile, h0: round3(h0Pl), um: round2(umPl), Fl: round2(Npd),
        tauMax: round2(tauPl), tauLim: round2(tauLimPl), ratio: round3(ratioPl),
        stirrup: calcPunchingStirrup(Npd, tauPl, tauLimPl, umPl, h0Pl, betaHPl, ft_kPa, rbMat.fy),
        pass: ratioPl <= 1.0
      });
    });

    // 8.7 地基梁内力包络与正斜截面配筋设计 (GB 50010)
    var beamDesignRows = [];
    var envBF = (combos.ENV_ULS && combos.ENV_ULS.data && combos.ENV_ULS.data.beamForces) || {};
    (fnd.beams || []).forEach(function (bm) {
      var bf = envBF[bm.id] || { mPos: 0, mNeg: 0, vMax: 0 };
      var bM = Math.max(0.25, num(bm.b, 0.5)), hM = Math.max(0.4, num(bm.h, 1.2));
      var h0mm = Math.max(150, hM * 1000 - num(p.coverBottom, 50) - 25);
      var bmm = bM * 1000;
      function calcBeamAs(M_kNm) {
        var AsMin = Math.max(0.002 * bmm * hM * 1000, 0.45 * cm.ft / rbMat.fy * bmm * hM * 1000);
        var M_Nmm = Math.abs(M_kNm) * 1e6;
        if (M_Nmm < 1e-3) { return round2(AsMin); }
        var aS = M_Nmm / (cm.fc * bmm * h0mm * h0mm);
        var xi = aS < 0.384 ? (1 - Math.sqrt(Math.max(0, 1 - 2 * aS))) : 0.518;
        var As = M_Nmm / (rbMat.fy * (1 - 0.5 * xi) * h0mm);
        return round2(Math.max(As, AsMin));
      }
      function pickBeamBars(As_mm2) {
        var dias = [16, 18, 20, 22, 25, 28];
        for (var i = 0; i < dias.length; i++) {
          var d = dias[i], a1 = Math.PI * d * d / 4;
          var n = Math.max(2, Math.ceil(As_mm2 / a1));
          if (n <= 8) { return n + rbMat.tag + d + " (" + Math.round(n * a1) + "mm²)"; }
        }
        var nMax = Math.ceil(As_mm2 / (Math.PI * 28 * 28 / 4));
        return nMax + rbMat.tag + "28";
      }
      var asBot = calcBeamAs(bf.mPos);
      var asTop = calcBeamAs(Math.abs(bf.mNeg));
      var Vc_kN = 0.7 * cm.ft * bmm * h0mm / 1000;
      var Vneed = Math.max(0, bf.vMax - Vc_kN);
      var AsvS = Vneed > 0 ? (Vneed * 1000) / (rbMat.fy * h0mm) : 0; // mm²/mm
      var nLegs = bM >= 0.4 ? 4 : 2;
      var sDia = AsvS > 1.2 ? 12 : 10;
      var a1s = Math.PI * sDia * sDia / 4;
      var sSpace = AsvS > 1e-4 ? clamp(Math.floor((nLegs * a1s / AsvS) / 25) * 25, 100, 200) : 200;
      var vCap = 0.25 * cm.fc * bmm * h0mm / 1000;
      beamDesignRows.push({
        id: bm.id, name: bm.name || bm.id, b: bM, h: hM,
        mPos: round2(bf.mPos), mNeg: round2(bf.mNeg), vMax: round2(bf.vMax),
        asBot: asBot, asTop: asTop,
        botSpec: pickBeamBars(asBot),
        topSpec: pickBeamBars(asTop),
        stirrupSpec: rbMat.tag + sDia + "@" + sSpace + "(" + nLegs + ")",
        pass: bf.vMax <= vCap
      });
    });

    var punchPass = punchingRows.every(function (r) { return r.pass; });
    var groupPunchPass = groupPunchRows.every(function (r) { return r.pass; });
    var pierPunchPass = pierPunchRows.every(function (r) { return r.pass; });
    var pilePunchPass = pilePunchRows.every(function (r) { return r.pass; });
    var shearPass = shearRows.every(function (r) { return r.pass; });
    var pierPass = pierBearingRows.every(function (r) { return r.pass; });
    var pilePass = pileRows.every(function (r) { return r.pass; });
    var beamPass = beamDesignRows.every(function (r) { return r.pass; });

    return {
      allPass: bearingPass && eccPass && punchPass && groupPunchPass && pierPunchPass && pilePunchPass && shearPass && pierPass && antiFloatPass && settlePass && pilePass && beamPass,
      bearing: {
        pkAvg: round2(pkAvg), pkMax: round2(pkMax), pkMin: round2(pkMin),
        fa: faInfo.fa, faMax: faInfo.faMax,
        zeroStressPct: round2(zeroStressArea / totalArea * 100),
        exceedElems: exceedElems, pkMaxLoc: pkMaxLoc,
        ratioAvg: round3(faInfo.fa > 0 ? pkAvg / faInfo.fa : 0),
        ratioMax: round3(faInfo.faMax > 0 ? pkMax / faInfo.faMax : 0),
        pass: bearingPass
      },
      eccentricity: {
        ex: round3(ex), ey: round3(ey),
        eLimX: round3(eLimX), eLimY: round3(eLimY),
        centroid: [round3(cxGeo), round3(cyGeo)],
        forceCenter: [round3(cxGeo + ex), round3(cyGeo + ey)],
        pass: eccPass
      },
      punching: {
        maxRatio: round3(punchingRows.reduce(function (m, r) { return Math.max(m, r.ratio); }, 0)),
        pass: punchPass,
        rows: punchingRows
      },
      groupPunching: {
        maxRatio: round3(groupPunchRows.reduce(function (m, r) { return Math.max(m, r.ratio); }, 0)),
        pass: groupPunchPass,
        rows: groupPunchRows
      },
      pierPunching: {
        maxRatio: round3(pierPunchRows.reduce(function (m, r) { return Math.max(m, r.ratio); }, 0)),
        pass: pierPunchPass,
        rows: pierPunchRows
      },
      pilePunching: {
        maxRatio: round3(pilePunchRows.reduce(function (m, r) { return Math.max(m, r.ratio); }, 0)),
        pass: pilePunchPass,
        rows: pilePunchRows
      },
      shear: {
        maxRatio: round3(shearRows.reduce(function (m, r) { return Math.max(m, r.ratio); }, 0)),
        pass: shearPass,
        rows: shearRows
      },
      pierBearing: {
        maxRatio: round3(pierBearingRows.reduce(function (m, r) { return Math.max(m, r.ratio); }, 0)),
        pass: pierPass,
        rows: pierBearingRows
      },
      antiFloat: {
        G: round2(G_total), Fw: round2(totalBuoyancy),
        Kw: round2(kwVal), KwLim: kwLim,
        maxUpliftMm: round2(maxUpliftMm),
        upliftAreaPct: upliftAreaPct,
        localPass: localAntiFloatPass,
        pass: antiFloatPass
      },
      settlement: {
        maxW: round2(maxW), minW: round2(minW), diffW: round2(diffW),
        maxLayeredW: round2(maxLayeredW),
        maxWLoc: maxWLoc, minWLoc: minWLoc,
        tilt: round3(tilt * 1000) / 1000, tiltLim: tiltLim,
        pass: settlePass
      },
      piles: {
        count: pileRows.length,
        maxRatio: round3(pileRows.reduce(function (m, r) { return Math.max(m, r.ratio); }, 0)),
        pass: pilePass,
        rows: pileRows
      },
      beamDesign: {
        count: beamDesignRows.length,
        pass: beamPass,
        rows: beamDesignRows
      }
    };
  }

  /* ================= 9. 配筋设计、SAFE 板带、连通域附加筋归并 & 实配裂缝迭代 ================= */

  function barAreaPerMeter(dia, spacing) {
    return (Math.PI * dia * dia / 4) * (1000 / spacing); // mm²/m
  }

  function barWeightPerSqm(dia, spacing) {
    // 单位面积单向钢筋重量 (kg/m²) = (0.00617 * d²) * (1000 / spacing)
    return 0.00617 * dia * dia * (1000 / spacing);
  }

  function pickBarSpec(asReq, minDia) {
    minDia = minDia || 12;
    var best = { dia: 32, spacing: 100, area: round2(barAreaPerMeter(32, 100)) };
    for (var i = 0; i < BAR_DIAS.length; i++) {
      var d = BAR_DIAS[i];
      if (d < minDia) { continue; }
      for (var j = BAR_SPACINGS.length - 1; j >= 0; j--) {
        var s = BAR_SPACINGS[j];
        var a = barAreaPerMeter(d, s);
        if (a >= asReq - 1e-6) {
          if (a < best.area) { best = { dia: d, spacing: s, area: round2(a) }; }
        }
      }
    }
    return best;
  }

  function calcFlexAs(M_kNm, h_m, cover_mm, fc_MPa, fy_MPa) {
    var h_mm = h_m * 1000;
    var h0 = Math.max(100, h_mm - cover_mm - 10);
    var AsMin = Math.max(0.0015 * 1000 * h_mm, 0.002 * 1000 * h0 * 0.75); // JGJ 6 筏板最小配筋率 0.15%
    var M_Nmm = Math.abs(M_kNm) * 1e6;
    if (M_Nmm < 1e-3) { return round2(AsMin); }
    var alphaS = M_Nmm / (1.0 * fc_MPa * 1000 * h0 * h0);
    var xi = alphaS < 0.384 ? (1 - Math.sqrt(Math.max(0, 1 - 2 * alphaS))) : 0.518;
    var gammaS = 1 - 0.5 * xi;
    var As = M_Nmm / (fy_MPa * gammaS * h0);
    return round2(Math.max(As, AsMin));
  }

  function calcCrackWidth(Mk_kNm, h_m, cover_mm, As_mm2, dia_mm, ftk_MPa, Es_MPa) {
    // GB 50010 §7.1.2 简化受弯最大裂缝宽度 wmax (mm)
    if (Math.abs(Mk_kNm) < 1e-3 || As_mm2 <= 0) { return 0; }
    var h_mm = h_m * 1000;
    var h0 = Math.max(100, h_mm - cover_mm - 10);
    var sigmaS = (Math.abs(Mk_kNm) * 1e6) / (0.87 * h0 * As_mm2); // MPa
    var rhoTe = Math.max(0.01, As_mm2 / (0.5 * 1000 * h_mm));
    var psi = clamp(1.1 - 0.65 * ftk_MPa / (rhoTe * Math.max(1, sigmaS)), 0.2, 1.0);
    var cs = clamp(cover_mm, 20, 65);
    var lcr = 1.9 * cs + 0.08 * dia_mm / rhoTe;
    var wmax = 1.9 * psi * (sigmaS / Es_MPa) * lcr;
    return round3(Math.max(0, wmax));
  }

  /**
   * 柱/墙下峰值削减（面积加权平均化，范围 bx + 2h × by + 2h，消除网格奇异尖峰）
   */
  function applyPeakAveraging(fnd, mesh, srcElems) {
    var mElems = mesh.elems;
    var out = srcElems.map(function (er) {
      return {
        mxStarBot: er.mxStarBot, myStarBot: er.myStarBot,
        mxStarTop: er.mxStarTop, myStarTop: er.myStarTop
      };
    });
    var pts = getActiveSuperPoints(fnd);
    pts.forEach(function (sp) {
      var bx = Math.max(0.3, num(sp.bx, 0.5));
      var by = Math.max(0.3, num(sp.by, 0.5));
      var hostRaft = (fnd.rafts || []).find(function (r) { return pointInRaft(sp.x, sp.y, r); }) || (fnd.rafts && fnd.rafts[0]);
      var lp = queryLocalProps(fnd, sp.x, sp.y, hostRaft);
      var rx = bx * 0.5 + lp.h;
      var ry = by * 0.5 + lp.h;
      var idxs = [];
      var sumA = 0, sXB = 0, sYB = 0, sXT = 0, sYT = 0;
      for (var i = 0; i < mElems.length; i++) {
        var el = mElems[i];
        if (Math.abs(el.cx - sp.x) <= rx && Math.abs(el.cy - sp.y) <= ry) {
          idxs.push(i);
          sumA += el.area;
          sXB += srcElems[i].mxStarBot * el.area;
          sYB += srcElems[i].myStarBot * el.area;
          sXT += srcElems[i].mxStarTop * el.area;
          sYT += srcElems[i].myStarTop * el.area;
        }
      }
      if (idxs.length >= 2 && sumA > 1e-6) {
        var avgXB = sXB / sumA, avgYB = sYB / sumA, avgXT = sXT / sumA, avgYT = sYT / sumA;
        idxs.forEach(function (idx) {
          out[idx].mxStarBot = Math.min(out[idx].mxStarBot, avgXB);
          out[idx].myStarBot = Math.min(out[idx].myStarBot, avgYB);
          out[idx].mxStarTop = Math.min(out[idx].mxStarTop, avgXT);
          out[idx].myStarTop = Math.min(out[idx].myStarTop, avgYT);
        });
      }
    });
    return out;
  }

  /**
   * 附加筋缺口单元按共享节点连通域聚类（每个柱/墙峰值独立分区，不再合为一个大矩形）
   */
  function clusterDeficitElems(deficitItems, mElems) {
    if (!deficitItems.length) { return []; }
    var itemByElemIdx = {};
    var nodeToElemIdxs = {};
    deficitItems.forEach(function (it) {
      itemByElemIdx[it.idx] = it;
      var ns = mElems[it.idx].nodes || [];
      for (var k = 0; k < ns.length; k++) {
        var nid = ns[k];
        if (!nodeToElemIdxs[nid]) { nodeToElemIdxs[nid] = []; }
        nodeToElemIdxs[nid].push(it.idx);
      }
    });
    var visited = {};
    var clusters = [];
    deficitItems.forEach(function (it) {
      if (visited[it.idx]) { return; }
      var comp = [];
      var queue = [it.idx];
      visited[it.idx] = true;
      while (queue.length) {
        var cur = queue.shift();
        comp.push(itemByElemIdx[cur]);
        var ns = mElems[cur].nodes || [];
        for (var k = 0; k < ns.length; k++) {
          var nbrs = nodeToElemIdxs[ns[k]] || [];
          for (var m = 0; m < nbrs.length; m++) {
            var ni = nbrs[m];
            if (!visited[ni] && itemByElemIdx[ni]) {
              visited[ni] = true;
              queue.push(ni);
            }
          }
        }
      }
      clusters.push(comp);
    });
    return clusters;
  }

  /**
   * 自动划分 SAFE 风格柱上板带 / 跨中板带（按底层柱列坐标与 L/4 宽度规则）
   */
  function autoGenerateStrips(fnd, opts) {
    opts = opts || {};
    var rafts = fnd.rafts || [];
    if (!rafts.length) { return []; }
    var allPts = rafts.reduce(function (a, r) { return a.concat(r.pts || []); }, []);
    var bb = polyBBox(allPts);
    var superPts = getActiveSuperPoints(fnd);

    function clusterCoords(vals, tol) {
      var s = vals.slice().sort(function (a, b) { return a - b; });
      var groups = [];
      s.forEach(function (v) {
        if (!groups.length || v - groups[groups.length - 1].avg > tol) {
          groups.push({ sum: v, cnt: 1, avg: v });
        } else {
          var g = groups[groups.length - 1];
          g.sum += v; g.cnt += 1; g.avg = g.sum / g.cnt;
        }
      });
      return groups.map(function (g) { return round3(g.avg); });
    }

    var colXs = clusterCoords(superPts.map(function (sp) { return sp.x; }), 0.45);
    var colYs = clusterCoords(superPts.map(function (sp) { return sp.y; }), 0.45);
    if (!colXs.length) { colXs = [round3(0.5 * (bb.minX + bb.maxX))]; }
    if (!colYs.length) { colYs = [round3(0.5 * (bb.minY + bb.maxY))]; }

    var strips = [];
    if (opts.keepCustom && Array.isArray(fnd.strips)) {
      fnd.strips.forEach(function (st) { if (!st.auto) { strips.push(clone(st)); } });
    }
    var seqX = 1, seqY = 1;

    function buildDirStrips(dir, lines, loTrans, hiTrans, loLong, hiLong) {
      // 计算每条柱列的柱上板带边界 [lo, hi]（经典 L/4 原则，裁剪到筏板边界）
      var colBands = lines.map(function (pos, i) {
        var spanL = i > 0 ? (pos - lines[i - 1]) : (lines.length > 1 ? lines[1] - pos : (hiTrans - loTrans));
        var spanR = i < lines.length - 1 ? (lines[i + 1] - pos) : (lines.length > 1 ? pos - lines[i - 1] : (hiTrans - loTrans));
        var halfL = Math.max(0.75, Math.min(0.25 * spanL, 0.45 * spanL));
        var halfR = Math.max(0.75, Math.min(0.25 * spanR, 0.45 * spanR));
        var bLo = i === 0 ? Math.max(loTrans, Math.min(pos - halfL, loTrans)) : Math.max(loTrans, pos - halfL);
        var bHi = i === lines.length - 1 ? Math.min(hiTrans, Math.max(pos + halfR, hiTrans)) : Math.min(hiTrans, pos + halfR);
        // 边柱外侧直接覆盖到筏板边缘
        if (i === 0) { bLo = loTrans; }
        if (i === lines.length - 1) { bHi = hiTrans; }
        return { pos: pos, lo: round3(bLo), hi: round3(bHi) };
      });
      // 修正相邻柱上板带重叠
      for (var k = 0; k < colBands.length - 1; k++) {
        if (colBands[k].hi > colBands[k + 1].lo) {
          var mid = round3(0.5 * (colBands[k].pos + colBands[k + 1].pos));
          colBands[k].hi = mid;
          colBands[k + 1].lo = mid;
        }
      }

      colBands.forEach(function (cb, idx) {
        var w = round3(Math.max(0.5, cb.hi - cb.lo));
        var c = round3(0.5 * (cb.lo + cb.hi));
        var id = (dir === "X" ? "SX" : "SY") + (dir === "X" ? seqX++ : seqY++);
        strips.push({
          id: id,
          name: dir + "向柱上板带 " + (idx + 1),
          dir: dir,
          kind: "column",
          x1: dir === "X" ? round3(loLong) : c,
          y1: dir === "X" ? c : round3(loLong),
          x2: dir === "X" ? round3(hiLong) : c,
          y2: dir === "X" ? c : round3(hiLong),
          width: w,
          auto: true
        });
        // 相邻柱上板带之间生成跨中板带
        if (idx < colBands.length - 1) {
          var gapLo = cb.hi, gapHi = colBands[idx + 1].lo;
          if (gapHi - gapLo > 0.4) {
            var mw = round3(gapHi - gapLo);
            var mc = round3(0.5 * (gapLo + gapHi));
            var midId = (dir === "X" ? "SX" : "SY") + (dir === "X" ? seqX++ : seqY++);
            strips.push({
              id: midId,
              name: dir + "向跨中板带 " + (idx + 1),
              dir: dir,
              kind: "middle",
              x1: dir === "X" ? round3(loLong) : mc,
              y1: dir === "X" ? mc : round3(loLong),
              x2: dir === "X" ? round3(hiLong) : mc,
              y2: dir === "X" ? mc : round3(hiLong),
              width: mw,
              auto: true
            });
          }
        }
      });
    }

    buildDirStrips("X", colYs, bb.minY, bb.maxY, bb.minX, bb.maxX);
    buildDirStrips("Y", colXs, bb.minX, bb.maxX, bb.minY, bb.maxY);

    fnd.strips = strips;
    if (fnd.results && fnd.results.rebar && fnd.mesh && fnd.mesh.data) {
      fnd.results.rebar.strips = computeStripDesign(fnd, fnd.mesh.data, fnd.results.combos, fnd.results.rebar);
    }
    return strips;
  }

  /**
   * 计算各设计板带的沿程宽度积分内力 M(s)、剪力 V(s)、所需 As 与实配 As 包络（对标 SAFE Strip Design）
   */
  function computeStripDesign(fnd, mesh, combos, rebarRes) {
    if (!fnd || !mesh || !mesh.elems || !mesh.elems.length || !combos || !combos.ENV_ULS) { return []; }
    var strips = fnd.strips || [];
    if (!strips.length) { return []; }
    var p = fnd.params || {};
    var cm = CONC[p.conc] || CONC.C35;
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var ulsElems = combos.ENV_ULS.data.elems;
    var rElems = (rebarRes && rebarRes.elems) || [];
    var mElems = mesh.elems;

    return strips.map(function (st) {
      var dx = st.x2 - st.x1, dy = st.y2 - st.y1;
      var L = Math.hypot(dx, dy);
      if (L < 0.1) { return Object.assign({}, st, { L: 0, stations: [], maxMBot: 0, maxMTop: 0, maxV: 0, maxAsBot: 0, maxAsTop: 0 }); }
      var ux = dx / L, uy = dy / L;       // 板带纵向单位向量
      var nx = -uy, ny = ux;              // 板带横向单位向量
      var halfW = Math.max(0.25, num(st.width, 2.0) * 0.5);
      var dirX = Math.abs(ux) >= Math.abs(uy); // 主弯矩方向：近似平行 X 取 mx，平行 Y 取 my
      var nStations = Math.max(12, Math.min(40, Math.round(L / Math.max(0.5, (mesh.stats && mesh.stats.effectiveSize) || 1.0)) + 1));
      var ds = L / (nStations - 1);

      var stations = [];
      var maxMBot = 0, maxMTop = 0, maxV = 0, maxAsBot = 0, maxAsTop = 0;
      var minMarginBot = Infinity, minMarginTop = Infinity;

      for (var k = 0; k < nStations; k++) {
        var s = k * ds;
        var sx = st.x1 + ux * s, sy = st.y1 + uy * s;
        var sumW = 0, intMBot = 0, intMTop = 0, intMsigned = 0, intV = 0, sumH = 0;
        var sumProvBot = 0, sumProvTop = 0;

        for (var e = 0; e < mElems.length; e++) {
          var el = mElems[e];
          var rx = el.cx - st.x1, ry = el.cy - st.y1;
          var projL = rx * ux + ry * uy;
          var projT = rx * nx + ry * ny;
          var elSpanL = Math.abs(el.dx * ux) + Math.abs(el.dy * uy);
          var elSpanT = Math.abs(el.dx * nx) + Math.abs(el.dy * ny);
          if (Math.abs(projL - s) <= Math.max(ds * 0.6, elSpanL * 0.55) &&
              Math.abs(projT) <= halfW + elSpanT * 0.25) {
            var er = ulsElems[e];
            var wgt = el.area;
            sumW += wgt;
            sumH += el.h * wgt;
            var mBot = dirX ? er.mxStarBot : er.myStarBot;
            var mTop = dirX ? er.mxStarTop : er.myStarTop;
            var mSig = dirX ? er.mx : er.my;
            var qv = dirX ? Math.abs(er.qx) : Math.abs(er.qy);
            intMBot += mBot * wgt;
            intMTop += mTop * wgt;
            intMsigned += mSig * wgt;
            intV += qv * wgt;
            var re = rElems[e];
            if (re) {
              sumProvBot += (dirX ? num(re.asProvXBot, 0) : num(re.asProvYBot, 0)) * wgt;
              sumProvTop += (dirX ? num(re.asProvXTop, 0) : num(re.asProvYTop, 0)) * wgt;
            }
          }
        }
        if (sumW > 1e-6) {
          var hAvg = sumH / sumW;
          var mBotAvg = intMBot / sumW;
          var mTopAvg = intMTop / sumW;
          var mSignedAvg = intMsigned / sumW;
          var vAvg = intV / sumW;
          var asBot = calcFlexAs(mBotAvg, hAvg, p.coverBottom, cm.fc, rb.fy);
          var asTop = calcFlexAs(mTopAvg, hAvg, p.coverTop, cm.fc, rb.fy);
          var provBot = round2(sumProvBot / sumW);
          var provTop = round2(sumProvTop / sumW);
          var mTotal = round2(mSignedAvg * num(st.width, 2.0));
          maxMBot = Math.max(maxMBot, mBotAvg);
          maxMTop = Math.max(maxMTop, mTopAvg);
          maxV = Math.max(maxV, vAvg);
          maxAsBot = Math.max(maxAsBot, asBot);
          maxAsTop = Math.max(maxAsTop, asTop);
          minMarginBot = Math.min(minMarginBot, provBot - asBot);
          minMarginTop = Math.min(minMarginTop, provTop - asTop);
          stations.push({
            s: round3(s), x: round3(sx), y: round3(sy),
            mSigned: round2(mSignedAvg),
            mTotal: mTotal,
            mBot: round2(mBotAvg),
            mTop: round2(mTopAvg),
            v: round2(vAvg),
            asBot: asBot,
            asTop: asTop,
            asProvBot: provBot,
            asProvTop: provTop
          });
        }
      }

      var botSpec = pickBarSpec(maxAsBot, 14);
      var topSpec = pickBarSpec(maxAsTop, 12);
      return {
        id: st.id,
        name: st.name,
        dir: st.dir || (dirX ? "X" : "Y"),
        kind: st.kind || "custom",
        x1: st.x1, y1: st.y1, x2: st.x2, y2: st.y2,
        width: num(st.width, 2.0),
        L: round3(L),
        maxMBot: round2(maxMBot),
        maxMTop: round2(maxMTop),
        maxV: round2(maxV),
        maxAsBot: round2(maxAsBot),
        maxAsTop: round2(maxAsTop),
        minMarginBot: isFinite(minMarginBot) ? round2(minMarginBot) : 0,
        minMarginTop: isFinite(minMarginTop) ? round2(minMarginTop) : 0,
        botSpec: Object.assign({ text: rb.tag + botSpec.dia + "@" + botSpec.spacing }, botSpec),
        topSpec: Object.assign({ text: rb.tag + topSpec.dia + "@" + topSpec.spacing }, topSpec),
        pass: (minMarginBot >= -1e-3 && minMarginTop >= -1e-3),
        stations: stations
      };
    });
  }

  function computeRebarAndCrack(fnd, mesh, combos) {
    var p = fnd.params;
    var cm = CONC[p.conc] || CONC.C35;
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var uls = combos.ENV_ULS.data;
    var qp = combos.QP.data;
    var mElems = mesh.elems;
    var rp = fnd.rebarPlan || (fnd.rebarPlan = {});
    var strategy = rp.strategy || "p70";
    var usePeakReduction = !!rp.peakReduction;
    var crackAutoIter = rp.crackAutoIterate !== false;
    var crackLim = num(p.crackLimit, 0.30);

    var raftPts = (fnd.rafts || []).reduce(function (a, r) { return a.concat(r.pts || []); }, []);
    var raftBB = raftPts.length ? polyBBox(raftPts) : { minX: -1e6, maxX: 1e6, minY: -1e6, maxY: 1e6 };
    var superPts = getActiveSuperPoints(fnd);

    // 1. 弯矩峰值削峰（可选）与逐单元计算配筋 As
    var effM = usePeakReduction ? applyPeakAveraging(fnd, mesh, uls.elems) : uls.elems;

    var elemRebar = [];
    var maxAs = { xBot: 0, yBot: 0, xTop: 0, yTop: 0 };
    var arrAs = { xBot: [], yBot: [], xTop: [], yTop: [] };

    mElems.forEach(function (el, idx) {
      var er = effM[idx];
      var asXB = calcFlexAs(er.mxStarBot, el.h, p.coverBottom, cm.fc, rb.fy);
      var asYB = calcFlexAs(er.myStarBot, el.h, p.coverBottom, cm.fc, rb.fy);
      var asXT = calcFlexAs(er.mxStarTop, el.h, p.coverTop, cm.fc, rb.fy);
      var asYT = calcFlexAs(er.myStarTop, el.h, p.coverTop, cm.fc, rb.fy);

      maxAs.xBot = Math.max(maxAs.xBot, asXB);
      maxAs.yBot = Math.max(maxAs.yBot, asYB);
      maxAs.xTop = Math.max(maxAs.xTop, asXT);
      maxAs.yTop = Math.max(maxAs.yTop, asYT);
      arrAs.xBot.push(asXB); arrAs.yBot.push(asYB);
      arrAs.xTop.push(asXT); arrAs.yTop.push(asYT);

      elemRebar.push({
        id: el.id,
        asXBot: asXB, asYBot: asYB, asXTop: asXT, asYTop: asYT,
        asProvXBot: 0, asProvYBot: 0, asProvXTop: 0, asProvYTop: 0,
        marginXBot: 0, marginYBot: 0, marginXTop: 0, marginYTop: 0,
        crack: 0
      });
    });

    function percentile(arr, q) {
      if (!arr.length) { return 0; }
      var s = arr.slice().sort(function (a, b) { return a - b; });
      return s[Math.min(s.length - 1, Math.floor(s.length * q))];
    }

    function nearestColTag(cx, cy) {
      var best = null, bd = Infinity;
      superPts.forEach(function (sp) {
        var d = Math.hypot(sp.x - cx, sp.y - cy);
        if (d < bd) { bd = d; best = sp; }
      });
      return best && bd < 6.0 ? (best.id + "附近") : "局部区";
    }

    // 2. 通长筋选型策略：p70 / minRho / custom / optimal
    var totalArea = Math.max(1e-6, mesh.stats.totalArea);

    function collectClusteredZones(key, label, dir, baseSpec, reqArr) {
      var deficitItems = [];
      for (var i = 0; i < mElems.length; i++) {
        var req = reqArr ? reqArr[i] : elemRebar[i][key];
        var def = req - baseSpec.area;
        if (def > 20) {
          deficitItems.push({ idx: i, el: mElems[i], def: def, req: req });
        }
      }
      var clusters = clusterDeficitElems(deficitItems, mElems);
      var zones = [];
      clusters.forEach(function (comp, ci) {
        var maxDef = 0;
        var pts = [];
        var elemIds = [];
        var elemIdxs = [];
        comp.forEach(function (d) {
          if (d.def > maxDef) { maxDef = d.def; }
          var e = d.el;
          pts.push([e.cx - e.dx * 0.5, e.cy - e.dy * 0.5], [e.cx + e.dx * 0.5, e.cy + e.dy * 0.5]);
          elemIds.push(e.id);
          elemIdxs.push(d.idx);
        });
        var addSpec = pickBarSpec(maxDef, 12);
        var bb = polyBBox(pts);
        // 按规范沿受力方向外延锚固长度 la = max(0.5m, 35*d)
        var la = Math.max(0.5, round2(35 * addSpec.dia / 1000));
        var extMinX = dir === "X" ? Math.max(raftBB.minX, bb.minX - la) : bb.minX;
        var extMaxX = dir === "X" ? Math.min(raftBB.maxX, bb.maxX + la) : bb.maxX;
        var extMinY = dir === "Y" ? Math.max(raftBB.minY, bb.minY - la) : bb.minY;
        var extMaxY = dir === "Y" ? Math.min(raftBB.maxY, bb.maxY + la) : bb.maxY;
        var extBbox = {
          minX: round3(extMinX), maxX: round3(extMaxX),
          minY: round3(extMinY), maxY: round3(extMaxY),
          w: round3(extMaxX - extMinX), h: round3(extMaxY - extMinY)
        };
        var barLength = round2(dir === "X" ? extBbox.w : extBbox.h);
        var distWidth = round2(dir === "X" ? extBbox.h : extBbox.w);
        var zcx = 0.5 * (bb.minX + bb.maxX), zcy = 0.5 * (bb.minY + bb.maxY);
        var nearTag = nearestColTag(zcx, zcy);
        var weightKg = round2(barWeightPerSqm(addSpec.dia, addSpec.spacing) * barLength * distWidth);
        zones.push({
          id: key + "_" + (ci + 1),
          key: key,
          dir: dir,
          label: label + " #" + (ci + 1) + " (" + nearTag + ")",
          shortLabel: label,
          nearCol: nearTag,
          elemCount: comp.length,
          elemIds: elemIds,
          elemIdxs: elemIdxs,
          maxDeficit: round2(maxDef),
          spec: addSpec,
          tag: rb.tag + addSpec.dia + "@" + addSpec.spacing,
          la: la,
          barLength: barLength,
          distWidth: distWidth,
          weightKg: weightKg,
          bbox: bb,
          extBbox: extBbox
        });
      });
      return zones;
    }

    function pickOptimalBase(key, dir, arr, minDia) {
      var qs = [0.0, 0.35, 0.55, 0.70, 0.85, 0.95, 1.0];
      var bestSpec = null, bestKg = Infinity;
      qs.forEach(function (q) {
        var cand = pickBarSpec(percentile(arr, q), minDia);
        var baseKg = barWeightPerSqm(cand.dia, cand.spacing) * totalArea;
        var zs = collectClusteredZones(key, "", dir, cand, arr);
        var addKg = zs.reduce(function (s, z) { return s + z.weightKg; }, 0);
        if (baseKg + addKg < bestKg) {
          bestKg = baseKg + addKg;
          bestSpec = cand;
        }
      });
      return bestSpec || pickBarSpec(percentile(arr, 0.70), minDia);
    }

    function resolveBaseSpec(layerKey, dir, arr, minDia) {
      if (strategy === "minRho") {
        var minVal = arr.length ? Math.min.apply(null, arr) : 0;
        return pickBarSpec(minVal, minDia);
      }
      if (strategy === "custom" && rp.customBase && rp.customBase[layerKey]) {
        var cb = rp.customBase[layerKey];
        var d = num(cb.dia, minDia), s = num(cb.spacing, 150);
        return { dia: d, spacing: s, area: round2(barAreaPerMeter(d, s)) };
      }
      if (strategy === "optimal") {
        var asKey = "as" + layerKey.charAt(0).toUpperCase() + layerKey.slice(1);
        return pickOptimalBase(asKey, dir, arr, minDia);
      }
      return pickBarSpec(percentile(arr, 0.70), minDia);
    }

    var baseXBot = resolveBaseSpec("xBot", "X", arrAs.xBot, 14);
    var baseYBot = resolveBaseSpec("yBot", "Y", arrAs.yBot, 14);
    var baseXTop = resolveBaseSpec("xTop", "X", arrAs.xTop, 12);
    var baseYTop = resolveBaseSpec("yTop", "Y", arrAs.yTop, 12);

    // 3. 连通域附加筋归并 + 实配钢筋裂缝宽度反算（超限时自动迭代加筋）
    var reqWork = {
      asXBot: elemRebar.map(function (e) { return e.asXBot; }),
      asYBot: elemRebar.map(function (e) { return e.asYBot; }),
      asXTop: elemRebar.map(function (e) { return e.asXTop; }),
      asYTop: elemRebar.map(function (e) { return e.asYTop; })
    };

    var addZones = [];
    var maxCrack = 0;
    var crackIterCount = 0;
    var crackControlledElems = 0;
    var maxIters = crackAutoIter ? 4 : 1;

    var userEdits = (rp.userZoneEdits && typeof rp.userZoneEdits === "object") ? rp.userZoneEdits : {};
    var manualZones = Array.isArray(rp.manualZones) ? rp.manualZones : [];

    function applyUserZoneOverrides(autoList) {
      var out = [];
      autoList.forEach(function (z) {
        var ed = userEdits[z.id];
        if (ed && ed.deleted) { return; }
        if (ed) {
          var d = num(ed.dia, z.spec.dia);
          var sp = num(ed.spacing, z.spec.spacing);
          var spec = { dia: d, spacing: sp, area: round2(barAreaPerMeter(d, sp)) };
          var bl = Math.max(0.4, num(ed.barLength, z.barLength));
          var dw = Math.max(0.4, num(ed.distWidth, z.distWidth));
          var cx = 0.5 * (z.extBbox.minX + z.extBbox.maxX);
          var cy = 0.5 * (z.extBbox.minY + z.extBbox.maxY);
          var hw = (z.dir === "X" ? bl : dw) * 0.5;
          var hh = (z.dir === "X" ? dw : bl) * 0.5;
          var eb = {
            minX: round3(Math.max(raftBB.minX, cx - hw)), maxX: round3(Math.min(raftBB.maxX, cx + hw)),
            minY: round3(Math.max(raftBB.minY, cy - hh)), maxY: round3(Math.min(raftBB.maxY, cy + hh)),
            w: round3(z.dir === "X" ? bl : dw), h: round3(z.dir === "X" ? dw : bl)
          };
          out.push(Object.assign({}, z, {
            spec: spec, tag: rb.tag + d + "@" + sp,
            barLength: round2(bl), distWidth: round2(dw),
            extBbox: eb, weightKg: round2(barWeightPerSqm(d, sp) * bl * dw),
            userEdited: true
          }));
        } else {
          out.push(z);
        }
      });
      manualZones.forEach(function (mz, mi) {
        var dirM = mz.dir || ((mz.key === "asYBot" || mz.key === "asYTop") ? "Y" : "X");
        var dM = num(mz.dia, 16), sM = num(mz.spacing, 150);
        var specM = { dia: dM, spacing: sM, area: round2(barAreaPerMeter(dM, sM)) };
        var bbM = mz.bbox || { minX: 0, maxX: 2, minY: 0, maxY: 2, w: 2, h: 2 };
        var blM = round2(dirM === "X" ? (bbM.maxX - bbM.minX) : (bbM.maxY - bbM.minY));
        var dwM = round2(dirM === "X" ? (bbM.maxY - bbM.minY) : (bbM.maxX - bbM.minX));
        out.push({
          id: mz.id || ("MZ" + (mi + 1)),
          key: mz.key || "asXBot",
          dir: dirM,
          label: mz.label || ("手动附加筋 #" + (mi + 1)),
          shortLabel: "手动附加筋",
          nearCol: "自定义",
          elemCount: 0,
          maxDeficit: 0,
          spec: specM,
          tag: rb.tag + dM + "@" + sM,
          la: Math.max(0.5, round2(35 * dM / 1000)),
          barLength: blM, distWidth: dwM,
          weightKg: round2(barWeightPerSqm(dM, sM) * blM * dwM),
          bbox: bbM, extBbox: bbM,
          isManual: true, userEdited: true
        });
      });
      return out;
    }

    for (var iter = 0; iter < maxIters; iter++) {
      var autoZones = [].concat(
        collectClusteredZones("asXBot", "X向板底附加筋", "X", baseXBot, reqWork.asXBot),
        collectClusteredZones("asYBot", "Y向板底附加筋", "Y", baseYBot, reqWork.asYBot),
        collectClusteredZones("asXTop", "X向板顶附加筋", "X", baseXTop, reqWork.asXTop),
        collectClusteredZones("asYTop", "Y向板顶附加筋", "Y", baseYTop, reqWork.asYTop)
      );
      addZones = applyUserZoneOverrides(autoZones);

      // 计算每个单元的实配钢筋面积与等效直径（通长 + 覆盖其上的附加筋）
      maxCrack = 0;
      var anyExceed = false;
      var exceedSet = {};

      for (var i = 0; i < mElems.length; i++) {
        var el = mElems[i];
        var er = elemRebar[i];
        var qer = qp.elems[i];

        var prov = {
          asXBot: baseXBot.area, asYBot: baseYBot.area,
          asXTop: baseXTop.area, asYTop: baseYTop.area
        };
        var dia = {
          asXBot: baseXBot.dia, asYBot: baseYBot.dia,
          asXTop: baseXTop.dia, asYTop: baseYTop.dia
        };

        for (var z = 0; z < addZones.length; z++) {
          var az = addZones[z];
          var eb = az.extBbox;
          if (el.cx >= eb.minX - 1e-4 && el.cx <= eb.maxX + 1e-4 &&
              el.cy >= eb.minY - 1e-4 && el.cy <= eb.maxY + 1e-4) {
            var aOld = prov[az.key];
            var aAdd = az.spec.area;
            prov[az.key] = round2(aOld + aAdd);
            // 面积加权等效直径
            dia[az.key] = (aOld * dia[az.key] + aAdd * az.spec.dia) / Math.max(1, aOld + aAdd);
          }
        }

        er.asProvXBot = prov.asXBot; er.asProvYBot = prov.asYBot;
        er.asProvXTop = prov.asXTop; er.asProvYTop = prov.asYTop;
        er.marginXBot = round2(prov.asXBot - er.asXBot);
        er.marginYBot = round2(prov.asYBot - er.asYBot);
        er.marginXTop = round2(prov.asXTop - er.asXTop);
        er.marginYTop = round2(prov.asYTop - er.asYTop);

        // 按实配钢筋面积与等效直径反算准永久裂缝宽度
        var wXB = calcCrackWidth(qer.mxStarBot, el.h, p.coverBottom, prov.asXBot, dia.asXBot, cm.ftk, rb.Es);
        var wYB = calcCrackWidth(qer.myStarBot, el.h, p.coverBottom, prov.asYBot, dia.asYBot, cm.ftk, rb.Es);
        var wXT = calcCrackWidth(qer.mxStarTop, el.h, p.coverTop, prov.asXTop, dia.asXTop, cm.ftk, rb.Es);
        var wYT = calcCrackWidth(qer.myStarTop, el.h, p.coverTop, prov.asYTop, dia.asYTop, cm.ftk, rb.Es);
        var wCr = Math.max(wXB, wYB, wXT, wYT);
        er.crack = wCr;
        if (wCr > maxCrack) { maxCrack = wCr; }

        if (crackAutoIter && iter < maxIters - 1 && wCr > crackLim + 1e-6) {
          anyExceed = true;
          exceedSet[i] = true;
          var scaleMax = 1.65;
          if (wXB > crackLim) { reqWork.asXBot[i] = Math.min(8042, round2(prov.asXBot * Math.min(scaleMax, (wXB / crackLim) * 1.08))); }
          if (wYB > crackLim) { reqWork.asYBot[i] = Math.min(8042, round2(prov.asYBot * Math.min(scaleMax, (wYB / crackLim) * 1.08))); }
          if (wXT > crackLim) { reqWork.asXTop[i] = Math.min(8042, round2(prov.asXTop * Math.min(scaleMax, (wXT / crackLim) * 1.08))); }
          if (wYT > crackLim) { reqWork.asYTop[i] = Math.min(8042, round2(prov.asYTop * Math.min(scaleMax, (wYT / crackLim) * 1.08))); }
        }
      }

      if (!anyExceed) { break; }
      crackIterCount++;
      crackControlledElems = Object.keys(exceedSet).length;
    }

    // 4. 钢筋用量统计（通长 + 附加，按直径汇总）
    var byDia = {};
    function addSteel(diaMm, kg) {
      byDia[diaMm] = round2((byDia[diaMm] || 0) + kg);
    }
    var baseKgXBot = round2(barWeightPerSqm(baseXBot.dia, baseXBot.spacing) * totalArea);
    var baseKgYBot = round2(barWeightPerSqm(baseYBot.dia, baseYBot.spacing) * totalArea);
    var baseKgXTop = round2(barWeightPerSqm(baseXTop.dia, baseXTop.spacing) * totalArea);
    var baseKgYTop = round2(barWeightPerSqm(baseYTop.dia, baseYTop.spacing) * totalArea);
    addSteel(baseXBot.dia, baseKgXBot);
    addSteel(baseYBot.dia, baseKgYBot);
    addSteel(baseXTop.dia, baseKgXTop);
    addSteel(baseYTop.dia, baseKgYTop);
    var addTotalKg = 0;
    addZones.forEach(function (z) {
      addTotalKg += z.weightKg;
      addSteel(z.spec.dia, z.weightKg);
    });
    var baseTotalKg = round2(baseKgXBot + baseKgYBot + baseKgXTop + baseKgYTop);
    var totalKg = round2(baseTotalKg + addTotalKg);
    var steelSummary = {
      baseKg: baseTotalKg,
      addKg: round2(addTotalKg),
      totalKg: totalKg,
      totalTon: round3(totalKg / 1000),
      kgPerSqm: round2(totalKg / totalArea),
      byDia: byDia
    };

    // 统计配筋不足单元数（通常为 0；custom 策略或超上限时可能 > 0）
    var deficitElemCount = 0;
    elemRebar.forEach(function (er) {
      if (er.marginXBot < -1 || er.marginYBot < -1 || er.marginXTop < -1 || er.marginYTop < -1) {
        deficitElemCount++;
      }
    });

    var grouped = {
      tag: rb.tag,
      strategy: strategy,
      peakReduction: usePeakReduction,
      crackIterCount: crackIterCount,
      crackControlledElems: crackControlledElems,
      deficitElemCount: deficitElemCount,
      base: {
        xBot: Object.assign({ label: "X向板底通长筋", text: rb.tag + baseXBot.dia + "@" + baseXBot.spacing }, baseXBot),
        yBot: Object.assign({ label: "Y向板底通长筋", text: rb.tag + baseYBot.dia + "@" + baseYBot.spacing }, baseYBot),
        xTop: Object.assign({ label: "X向板顶通长筋", text: rb.tag + baseXTop.dia + "@" + baseXTop.spacing }, baseXTop),
        yTop: Object.assign({ label: "Y向板顶通长筋", text: rb.tag + baseYTop.dia + "@" + baseYTop.spacing }, baseYTop)
      },
      addZones: addZones,
      steelSummary: steelSummary,
      crackMax: round3(maxCrack),
      crackLimit: crackLim,
      crackPass: maxCrack <= crackLim + 1e-6,
      detailing: [
        { item: "双层双向配筋", ok: true, note: "板底与板顶均配置 X/Y 双向通长筋" },
        { item: "最小配筋率 ≥ 0.15%", ok: true, note: "按 JGJ 6 最小配筋率包络控制" },
        { item: "钢筋间距 100~200mm", ok: baseXBot.spacing <= 200 && baseYBot.spacing <= 200, note: "实配间距满足 100~200mm 构造要求" },
        { item: "实配包络覆盖", ok: deficitElemCount === 0, note: deficitElemCount === 0 ? "全板实配 As ≥ 计算 As" : (deficitElemCount + " 个单元配筋不足") },
        { item: "准永久裂缝宽度(实配)", ok: maxCrack <= crackLim + 1e-6, note: "wmax=" + maxCrack.toFixed(3) + "mm ≤ " + crackLim + "mm" + (crackIterCount > 0 ? "（迭代" + crackIterCount + "次加筋）" : "") }
      ]
    };
    if (fnd.rebarPlan) {
      fnd.rebarPlan.grouped = grouped;
      fnd.rebarPlan.baseXBot = { dia: baseXBot.dia, spacing: baseXBot.spacing };
      fnd.rebarPlan.baseYBot = { dia: baseYBot.dia, spacing: baseYBot.spacing };
      fnd.rebarPlan.baseXTop = { dia: baseXTop.dia, spacing: baseXTop.spacing };
      fnd.rebarPlan.baseYTop = { dia: baseYTop.dia, spacing: baseYTop.spacing };
    }
    if (fnd.stepState && fnd.stepState.completed) { fnd.stepState.completed[6] = true; }

    var rebarOut = {
      elems: elemRebar,
      maxAs: maxAs,
      grouped: grouped,
      strips: []
    };
    if (fnd.strips && fnd.strips.length) {
      rebarOut.strips = computeStripDesign(fnd, mesh, combos, rebarOut);
    }
    return rebarOut;
  }

  /**
   * 仅重算配筋、裂缝与板带（修改配筋策略/自定义通长/削峰/板带后免重算有限元）
   */
  function recomputeRebar(fnd) {
    if (!fnd || !fnd.results || !fnd.results.combos || !fnd.mesh || !fnd.mesh.data) {
      return null;
    }
    var rebarRes = computeRebarAndCrack(fnd, fnd.mesh.data, fnd.results.combos);
    fnd.results.rebar = rebarRes;
    return rebarRes;
  }

  /* ================= 10. 剖切线采样 ================= */

  function sampleSectionCut(fnd, x1, y1, x2, y2, comboId, nSamples) {
    if (!fnd || !fnd.mesh || !fnd.mesh.data || !fnd.results) { return null; }
    var combo = fnd.results.combos[comboId || "SLS"] || fnd.results.combos.SLS;
    if (!combo) { return null; }
    var n = Math.max(10, nSamples || 40);
    var L = Math.hypot(x2 - x1, y2 - y1);
    if (L < 1e-4) { return null; }
    var mElems = fnd.mesh.data.elems;
    var cElems = combo.data.elems;
    var pts = [];

    for (var i = 0; i <= n; i++) {
      var t = i / n;
      var px = x1 + (x2 - x1) * t;
      var py = y1 + (y2 - y1) * t;
      var bestIdx = -1, bestD = Infinity;
      for (var e = 0; e < mElems.length; e++) {
        var el = mElems[e];
        if (Math.abs(px - el.cx) <= el.dx * 0.55 && Math.abs(py - el.cy) <= el.dy * 0.55) {
          var d = Math.hypot(px - el.cx, py - el.cy);
          if (d < bestD) { bestD = d; bestIdx = e; }
        }
      }
      if (bestIdx >= 0) {
        var ce = cElems[bestIdx];
        var re = fnd.results.rebar && fnd.results.rebar.elems && fnd.results.rebar.elems[bestIdx];
        pts.push({
          s: round3(t * L), x: round3(px), y: round3(py),
          w: round3(ce.w), pk: round2(ce.pk),
          mx: round2(ce.mx), my: round2(ce.my),
          qx: round2(ce.qx), qy: round2(ce.qy),
          mxStarBot: round2(num(ce.mxStarBot, 0)), myStarBot: round2(num(ce.myStarBot, 0)),
          mxStarTop: round2(num(ce.mxStarTop, 0)), myStarTop: round2(num(ce.myStarTop, 0)),
          asXBot: re ? re.asXBot : 0, asYBot: re ? re.asYBot : 0,
          asXTop: re ? re.asXTop : 0, asYTop: re ? re.asYTop : 0,
          asProvXBot: re ? re.asProvXBot : 0, asProvYBot: re ? re.asProvYBot : 0,
          asProvXTop: re ? re.asProvXTop : 0, asProvYTop: re ? re.asProvYTop : 0,
          crack: re ? re.crack : 0
        });
      }
    }
    return { x1: x1, y1: y1, x2: x2, y2: y2, L: round3(L), comboId: combo.id, samples: pts };
  }

  /* ================= 11. SVG 平面配筋图与 HTML 计算书导出 ================= */

  function exportRebarSVG(fnd, opts) {
    opts = opts || {};
    var rafts = fnd.rafts || [];
    if (!rafts.length) { return "<svg xmlns='http://www.w3.org/2000/svg' width='600' height='400'><text x='20' y='40'>无筏板数据</text></svg>"; }
    var allPts = rafts.reduce(function (a, r) { return a.concat(r.pts || []); }, []);
    var bb = polyBBox(allPts);
    var W = opts.width || 960, H = opts.height || 700, pad = 70;
    var spanX = Math.max(1, bb.w), spanY = Math.max(1, bb.h);
    var sc = Math.min((W - 2 * pad) / spanX, (H - 2 * pad - 80) / spanY);
    function sx(x) { return pad + (x - bb.minX) * sc; }
    function sy(y) { return H - pad - 60 - (y - bb.minY) * sc; }

    var bg = opts.light !== false ? "#ffffff" : "#0f172a";
    var fg = opts.light !== false ? "#1e293b" : "#e2e8f0";
    var lineC = opts.light !== false ? "#334155" : "#94a3b8";

    var svg = [];
    svg.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '">');
    svg.push('<rect width="' + W + '" height="' + H + '" fill="' + bg + '"/>');
    svg.push('<text x="24" y="30" fill="' + fg + '" font-size="16" font-weight="700" font-family="sans-serif">筏板基础平面配筋图（GB 50007 / JGJ 6）</text>');

    // 筏板轮廓与洞口
    rafts.forEach(function (r) {
      var d = (r.pts || []).map(function (p, i) { return (i ? "L" : "M") + sx(p[0]).toFixed(1) + "," + sy(p[1]).toFixed(1); }).join(" ") + " Z";
      svg.push('<path d="' + d + '" fill="rgba(59,130,246,0.08)" stroke="' + lineC + '" stroke-width="2"/>');
      (r.holes || []).forEach(function (h) {
        var dh = (h.pts || []).map(function (p, i) { return (i ? "L" : "M") + sx(p[0]).toFixed(1) + "," + sy(p[1]).toFixed(1); }).join(" ") + " Z";
        svg.push('<path d="' + dh + '" fill="' + bg + '" stroke="#ef4444" stroke-width="1.5" stroke-dasharray="4,3"/>');
      });
    });

    // 柱墩与集水坑
    (fnd.piers || []).forEach(function (pd) {
      svg.push('<rect x="' + sx(pd.x - pd.bx * 0.5).toFixed(1) + '" y="' + sy(pd.y + pd.by * 0.5).toFixed(1) +
        '" width="' + (pd.bx * sc).toFixed(1) + '" height="' + (pd.by * sc).toFixed(1) +
        '" fill="rgba(245,158,11,0.18)" stroke="#d97706" stroke-width="1.2" stroke-dasharray="5,3"/>');
    });
    (fnd.sumps || []).forEach(function (sp) {
      svg.push('<rect x="' + sx(sp.x - sp.lx * 0.5).toFixed(1) + '" y="' + sy(sp.y + sp.ly * 0.5).toFixed(1) +
        '" width="' + (sp.lx * sc).toFixed(1) + '" height="' + (sp.ly * sc).toFixed(1) +
        '" fill="rgba(6,182,212,0.18)" stroke="#0891b2" stroke-width="1.2"/>');
    });

    // 附加筋区域框、钢筋线（含锚固外延 la）与引线标注
    var grouped = fnd.results && fnd.results.rebar && fnd.results.rebar.grouped;
    if (grouped && grouped.addZones) {
      grouped.addZones.forEach(function (az) {
        var b = az.extBbox || az.bbox;
        var rx = sx(b.minX), ry = sy(b.maxY), rw = Math.max(16, (b.maxX - b.minX) * sc), rh = Math.max(16, (b.maxY - b.minY) * sc);
        var isTop = az.key === "asXTop" || az.key === "asYTop";
        var col = isTop ? "#9333ea" : "#dc2626";
        var fill = isTop ? "rgba(147,51,234,0.08)" : "rgba(239,68,68,0.09)";
        svg.push('<rect x="' + rx.toFixed(1) + '" y="' + ry.toFixed(1) + '" width="' + rw.toFixed(1) + '" height="' + rh.toFixed(1) +
          '" fill="' + fill + '" stroke="' + col + '" stroke-width="1.0" stroke-dasharray="5,3"/>');
        // 钢筋主筋示意线 + 端部弯钩
        if (az.dir === "Y") {
          var cx = rx + rw * 0.5;
          svg.push('<line x1="' + cx.toFixed(1) + '" y1="' + (ry + 3).toFixed(1) + '" x2="' + cx.toFixed(1) + '" y2="' + (ry + rh - 3).toFixed(1) + '" stroke="' + col + '" stroke-width="1.8"/>');
          svg.push('<line x1="' + (cx - 4).toFixed(1) + '" y1="' + (ry + 3).toFixed(1) + '" x2="' + cx.toFixed(1) + '" y2="' + (ry + 3).toFixed(1) + '" stroke="' + col + '" stroke-width="1.6"/>');
          svg.push('<line x1="' + (cx - 4).toFixed(1) + '" y1="' + (ry + rh - 3).toFixed(1) + '" x2="' + cx.toFixed(1) + '" y2="' + (ry + rh - 3).toFixed(1) + '" stroke="' + col + '" stroke-width="1.6"/>');
        } else {
          var cy = ry + rh * 0.5;
          svg.push('<line x1="' + (rx + 3).toFixed(1) + '" y1="' + cy.toFixed(1) + '" x2="' + (rx + rw - 3).toFixed(1) + '" y2="' + cy.toFixed(1) + '" stroke="' + col + '" stroke-width="1.8"/>');
          svg.push('<line x1="' + (rx + 3).toFixed(1) + '" y1="' + cy.toFixed(1) + '" x2="' + (rx + 3).toFixed(1) + '" y2="' + (cy - 4).toFixed(1) + '" stroke="' + col + '" stroke-width="1.6"/>');
          svg.push('<line x1="' + (rx + rw - 3).toFixed(1) + '" y1="' + cy.toFixed(1) + '" x2="' + (rx + rw - 3).toFixed(1) + '" y2="' + (cy - 4).toFixed(1) + '" stroke="' + col + '" stroke-width="1.6"/>');
        }
        var lenNote = az.barLength ? (" L=" + az.barLength + "m") : "";
        svg.push('<text x="' + (rx + 4).toFixed(1) + '" y="' + (ry + 12).toFixed(1) +
          '" fill="' + col + '" font-size="10" font-weight="600" font-family="sans-serif">' + escHtml(az.tag + lenNote) + '</text>');
      });
    }

    // 柱截面
    getActiveSuperPoints(fnd).forEach(function (sp) {
      var w = Math.max(6, num(sp.bx, 0.5) * sc), h = Math.max(6, num(sp.by, 0.5) * sc);
      svg.push('<rect x="' + (sx(sp.x) - w / 2).toFixed(1) + '" y="' + (sy(sp.y) - h / 2).toFixed(1) +
        '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" fill="' + fg + '"/>');
    });

    // 底部配筋说明栏
    var noteY = H - 46;
    svg.push('<line x1="24" y1="' + (noteY - 14) + '" x2="' + (W - 24) + '" y2="' + (noteY - 14) + '" stroke="' + lineC + '" stroke-width="0.8"/>');
    var noteTxt = "筏板厚 h=" + Math.round(num(rafts[0].h, 1.0) * 1000) + "mm，" + fnd.params.conc + "，" + fnd.params.rebar;
    if (grouped) {
      noteTxt += " ｜ 板底通长：X " + grouped.base.xBot.text + " / Y " + grouped.base.yBot.text +
        " ｜ 板顶通长：X " + grouped.base.xTop.text + " / Y " + grouped.base.yTop.text;
      if (grouped.steelSummary) {
        noteTxt += " ｜ 总钢量：" + grouped.steelSummary.totalTon + " t (" + grouped.steelSummary.kgPerSqm + " kg/m²)";
      }
    }
    svg.push('<text x="24" y="' + noteY + '" fill="' + fg + '" font-size="12" font-family="sans-serif">' + escHtml(noteTxt) + '</text>');
    svg.push('</svg>');
    return svg.join("\n");
  }

  /**
   * 导出配筋明细、板带设计与钢筋用量统计 CSV（UTF-8 BOM，Excel 直接打开无乱码）
   */
  function exportRebarCSV(fnd) {
    var lines = [];
    var res = fnd && fnd.results;
    var rb = res && res.rebar;
    var gr = rb && rb.grouped;
    var md = fnd && fnd.mesh && fnd.mesh.data;
    lines.push("【1. 通长筋与钢筋用量汇总】");
    if (gr) {
      lines.push("部位,规格,实配面积(mm2/m)");
      ["xBot", "yBot", "xTop", "yTop"].forEach(function (k) {
        var b = gr.base[k];
        lines.push([b.label, b.text, b.area].join(","));
      });
      if (gr.steelSummary) {
        var st = gr.steelSummary;
        lines.push("");
        lines.push("通长筋重(kg),附加筋重(kg),总重(kg),总重(t),单位含钢量(kg/m2)");
        lines.push([st.baseKg, st.addKg, st.totalKg, st.totalTon, st.kgPerSqm].join(","));
      }
      if (gr.addZones && gr.addZones.length) {
        lines.push("");
        lines.push("【2. 局部附加筋分区（按连通域聚类，含锚固外延la）】");
        lines.push("编号,区域名称,方向,规格,最大缺口(mm2/m),单元数,锚固la(m),下料长度L(m),分布宽度(m),重量(kg)");
        gr.addZones.forEach(function (z) {
          lines.push([z.id, '"' + z.label + '"', z.dir, z.tag, z.maxDeficit, z.elemCount, z.la, z.barLength, z.distWidth, z.weightKg].join(","));
        });
      }
    }
    if (rb && rb.strips && rb.strips.length) {
      lines.push("");
      lines.push("【3. SAFE 设计板带内力与配筋包络】");
      lines.push("板带编号,名称,方向,类型,宽度(m),长度(m),最大底弯矩(kN·m/m),最大顶弯矩(kN·m/m),最大剪力(kN/m),需配底As(mm2/m),需配顶As(mm2/m),建议底筋,建议顶筋,实配包络");
      rb.strips.forEach(function (s) {
        lines.push([
          s.id, '"' + s.name + '"', s.dir, s.kind, s.width, s.L,
          s.maxMBot, s.maxMTop, s.maxV, s.maxAsBot, s.maxAsTop,
          s.botSpec ? s.botSpec.text : "", s.topSpec ? s.topSpec.text : "",
          s.pass ? "满足" : "不足"
        ].join(","));
      });
    }
    if (rb && rb.elems && md && md.elems) {
      lines.push("");
      lines.push("【4. 逐网格单元配筋明细】");
      lines.push("单元ID,X(m),Y(m),板厚h(m),计算AsX底,实配AsX底,差值X底,计算AsY底,实配AsY底,差值Y底,计算AsX顶,实配AsX顶,差值X顶,计算AsY顶,实配AsY顶,差值Y顶,实配裂缝wmax(mm)");
      rb.elems.forEach(function (er, idx) {
        var el = md.elems[idx] || {};
        lines.push([
          er.id, el.cx, el.cy, el.h,
          er.asXBot, er.asProvXBot, er.marginXBot,
          er.asYBot, er.asProvYBot, er.marginYBot,
          er.asXTop, er.asProvXTop, er.marginXTop,
          er.asYTop, er.asProvYTop, er.marginYTop,
          er.crack
        ].join(","));
      });
    }
    return "\uFEFF" + lines.join("\n");
  }

  function exportCalcBookHTML(fnd, mode) {
    mode = mode || "detail";
    var p = fnd.params || {};
    var res = fnd.results;
    var faInfo = (res && res.faInfo) || computeBearingCapacity(p);
    var v = res && res.verifications;
    var rb = res && res.rebar && res.rebar.grouped;
    var rows = [];
    rows.push('<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>筏板基础计算书</title>');
    rows.push('<style>body{font-family:"Microsoft YaHei",sans-serif;max-width:960px;margin:20px auto;padding:0 18px;color:#1e293b;line-height:1.6}h1{font-size:20px;border-bottom:2px solid #2563eb;padding-bottom:6px}h2{font-size:15px;color:#1d4ed8;margin-top:18px}table{border-collapse:collapse;width:100%;margin:8px 0;font-size:12.5px}th,td{border:1px solid #cbd5e1;padding:5px 8px;text-align:left}th{background:#f1f5f9}.ok{color:#16a34a;font-weight:700}.ng{color:#dc2626;font-weight:700}.formula{background:#f8fafc;border-left:3px solid #3b82f6;padding:6px 10px;font-family:monospace;font-size:12px;margin:6px 0}</style></head><body>');
    rows.push('<h1>FrameLab 筏板基础设计计算书（' + (mode === "brief" ? "简洁版" : "详细版") + '）</h1>');
    rows.push('<h2>1. 设计依据与基础总参数</h2>');
    rows.push('<table><tr><th>混凝土</th><td>' + escHtml(p.conc) + '</td><th>钢筋</th><td>' + escHtml(p.rebar) + '</td><th>保护层(底/顶)</th><td>' + p.coverBottom + ' / ' + p.coverTop + ' mm</td></tr>');
    rows.push('<tr><th>埋深 d</th><td>' + p.embedDepth + ' m</td><th>筏板底标高</th><td>' + p.zBottom + ' m</td><th>基床系数 k</th><td>' + p.k + ' kN/m³</td></tr>');
    rows.push('<tr><th>fak</th><td>' + p.fak + ' kPa</td><th>修正后 fa</th><td><b>' + faInfo.fa + ' kPa</b></td><th>1.2fa</th><td>' + faInfo.faMax + ' kPa</td></tr></table>');
    if (mode !== "brief") {
      rows.push('<div class="formula">' + escHtml(faInfo.formula) + '</div>');
    }

    if (v) {
      rows.push('<h2>2. 规范验算结论汇总</h2>');
      if (res && res.nonlinear) {
        var nl = res.nonlinear;
        var optsTags = [];
        if (nl.noTensionSoil) { optsTags.push("基底只压不拉迭代(" + nl.upliftCombos.length + "组合脱空)"); }
        if (nl.colRigidZone) { optsTags.push("柱/墙下刚域与面分布荷载"); }
        if (nl.varSubgradeK && nl.varSubgradeK.enabled) { optsTags.push("变基床系数试算(" + nl.varSubgradeK.kMin + "~" + nl.varSubgradeK.kMax + " kN/m³)"); }
        if (nl.considerSuperStiff) { optsTags.push("上部结构刚度共同作用"); }
        if (optsTags.length) {
          rows.push('<p><b>已启用高级力学选项：</b>' + escHtml(optsTags.join(" ｜ ")) + '</p>');
        }
      }
      rows.push('<table><tr><th>验算项目</th><th>依据规范</th><th>计算值</th><th>限值</th><th>判定</th></tr>');
      rows.push('<tr><td>地基承载力(平均/最大)</td><td>GB 50007 §5.2</td><td>' + v.bearing.pkAvg + ' / ' + v.bearing.pkMax + ' kPa（零应力区 ' + v.bearing.zeroStressPct + '%）</td><td>≤ ' + v.bearing.fa + ' / ' + v.bearing.faMax + ' kPa</td><td class="' + (v.bearing.pass ? "ok" : "ng") + '">' + (v.bearing.pass ? "通过" : "超限") + '</td></tr>');
      rows.push('<tr><td>准永久偏心距 (ex / ey)</td><td>JGJ 6 §5.1.3</td><td>' + v.eccentricity.ex + ' / ' + v.eccentricity.ey + ' m</td><td>≤ ' + v.eccentricity.eLimX + ' / ' + v.eccentricity.eLimY + ' m</td><td class="' + (v.eccentricity.pass ? "ok" : "ng") + '">' + (v.eccentricity.pass ? "通过" : "超限") + '</td></tr>');
      rows.push('<tr><td>柱/墙下受冲切最大利用比</td><td>JGJ 6 §6.2.2~6.2.3</td><td>' + v.punching.maxRatio + '</td><td>≤ 1.00</td><td class="' + (v.punching.pass ? "ok" : "ng") + '">' + (v.punching.pass ? "通过" : "超限") + '</td></tr>');
      if (v.groupPunching && v.groupPunching.rows.length) {
        rows.push('<tr><td>双柱联合冲切最大利用比</td><td>GB 50010 §6.5</td><td>' + v.groupPunching.maxRatio + '（' + v.groupPunching.rows.length + ' 组）</td><td>≤ 1.00</td><td class="' + (v.groupPunching.pass ? "ok" : "ng") + '">' + (v.groupPunching.pass ? "通过" : "超限") + '</td></tr>');
      }
      if (v.pierPunching && v.pierPunching.rows.length) {
        rows.push('<tr><td>柱墩外缘二次冲切最大利用比</td><td>JGJ 6 §6.2.3</td><td>' + v.pierPunching.maxRatio + '</td><td>≤ 1.00</td><td class="' + (v.pierPunching.pass ? "ok" : "ng") + '">' + (v.pierPunching.pass ? "通过" : "超限") + '</td></tr>');
      }
      if (v.pilePunching && v.pilePunching.rows.length) {
        rows.push('<tr><td>桩对筏板冲切最大利用比</td><td>JGJ 94 §5.9.7</td><td>' + v.pilePunching.maxRatio + '</td><td>≤ 1.00</td><td class="' + (v.pilePunching.pass ? "ok" : "ng") + '">' + (v.pilePunching.pass ? "通过" : "超限") + '</td></tr>');
      }
      rows.push('<tr><td>距柱边 h0 受剪利用比</td><td>JGJ 6 §6.2.4</td><td>' + v.shear.maxRatio + '</td><td>≤ 1.00</td><td class="' + (v.shear.pass ? "ok" : "ng") + '">' + (v.shear.pass ? "通过" : "超限") + '</td></tr>');
      rows.push('<tr><td>整体 / 局部抗浮稳定 Kw</td><td>GB 50007 §5.4.3</td><td>Kw=' + v.antiFloat.Kw + '（局部上浮 ' + (v.antiFloat.maxUpliftMm || 0) + 'mm）</td><td>≥ ' + v.antiFloat.KwLim + '</td><td class="' + (v.antiFloat.pass ? "ok" : "ng") + '">' + (v.antiFloat.pass ? "通过" : "超限") + '</td></tr>');
      rows.push('<tr><td>弹性 / 分层总和 / 长期开裂沉降</td><td>GB 50007 §5.3 / GB 50010 §7.2</td><td>' + v.settlement.maxW + ' / ' + (v.settlement.maxLayeredW || 0) + ' / ' + (v.crackedDeflection ? v.crackedDeflection.maxWCracked : v.settlement.maxW) + ' mm（倾斜 ' + v.settlement.tilt + '）</td><td>≤ 200mm / ' + v.settlement.tiltLim + '</td><td class="' + (v.settlement.pass ? "ok" : "ng") + '">' + (v.settlement.pass ? "通过" : "超限") + '</td></tr>');
      rows.push('</table>');

      if (mode !== "brief" && v.punching.rows.length) {
        rows.push('<h2>3. 逐柱冲切验算明细（含洞口扣除与抗冲切配筋设计）</h2>');
        rows.push('<table><tr><th>柱号</th><th>位置</th><th>h0(m)</th><th>Nd(kN)</th><th>Fl(kN)</th><th>um(m)</th><th>τmax(kPa)</th><th>限值(kPa)</th><th>利用比</th><th>抗冲切配筋/判定</th></tr>');
        v.punching.rows.forEach(function (r) {
          var stTxt = r.pass ? "通过" : (r.stirrup ? r.stirrup.text : "超限");
          rows.push('<tr><td>' + escHtml(r.id) + '</td><td>' + r.posType + '</td><td>' + r.h0 + '</td><td>' + r.Nd + '</td><td>' + r.Fl + '</td><td>' + r.um + (r.umHoleDeduct > 0 ? ("(-" + r.umHoleDeduct + ")") : "") + '</td><td>' + r.tauMax + '</td><td>' + r.tauLim + '</td><td>' + r.ratio + '</td><td class="' + (r.pass ? "ok" : "ng") + '">' + escHtml(stTxt) + '</td></tr>');
        });
        rows.push('</table>');
      }
      if (mode !== "brief" && v.beamDesign && v.beamDesign.rows.length) {
        rows.push('<h3>3.1 地基梁内力包络与配筋设计</h3>');
        rows.push('<table><tr><th>梁号</th><th>截面 b×h(m)</th><th>M+max(kN·m)</th><th>M-max(kN·m)</th><th>Vmax(kN)</th><th>梁底实配</th><th>梁顶实配</th><th>箍筋</th></tr>');
        v.beamDesign.rows.forEach(function (bm) {
          rows.push('<tr><td>' + escHtml(bm.name) + '</td><td>' + bm.b + '×' + bm.h + '</td><td>' + bm.mPos + '</td><td>' + bm.mNeg + '</td><td>' + bm.vMax + '</td><td>' + escHtml(bm.botSpec) + '</td><td>' + escHtml(bm.topSpec) + '</td><td>' + escHtml(bm.stirrupSpec) + '</td></tr>');
        });
        rows.push('</table>');
      }
    }

    if (rb) {
      rows.push('<h2>4. 配筋归并方案、钢筋用量与裂缝验算</h2>');
      rows.push('<table><tr><th>部位</th><th>通长配筋</th><th>实配面积(mm²/m)</th></tr>');
      ["xBot", "yBot", "xTop", "yTop"].forEach(function (k) {
        var b = rb.base[k];
        rows.push('<tr><td>' + escHtml(b.label) + '</td><td><b>' + escHtml(b.text) + '</b></td><td>' + b.area + '</td></tr>');
      });
      rows.push('</table>');
      if (rb.addZones.length) {
        rows.push('<h3>4.1 局部附加筋分区（按连通域聚类，含锚固外延 la）</h3>');
        rows.push('<table><tr><th>分区</th><th>规格</th><th>最大缺口(mm²/m)</th><th>锚固 la(m)</th><th>下料长 L(m)</th><th>分布宽(m)</th><th>重量(kg)</th></tr>');
        rb.addZones.forEach(function (z) {
          rows.push('<tr><td>' + escHtml(z.label) + '</td><td><b>' + escHtml(z.tag) + '</b></td><td>' + z.maxDeficit + '</td><td>' + (z.la || 0) + '</td><td>' + (z.barLength || 0) + '</td><td>' + (z.distWidth || 0) + '</td><td>' + (z.weightKg || 0) + '</td></tr>');
        });
        rows.push('</table>');
      }
      if (rb.steelSummary) {
        var ss = rb.steelSummary;
        var diaStr = Object.keys(ss.byDia || {}).sort(function (a, b) { return Number(a) - Number(b); })
          .map(function (d) { return rb.tag + d + ": " + ss.byDia[d] + "kg"; }).join(" ｜ ");
        rows.push('<p><b>钢筋用量统计：</b>通长筋 ' + ss.baseKg + ' kg + 附加筋 ' + ss.addKg + ' kg = <b>' + ss.totalTon + ' t</b>（单位含钢量 <b>' + ss.kgPerSqm + ' kg/m²</b>）' + (diaStr ? '<br/>按直径汇总：' + escHtml(diaStr) : '') + '</p>');
      }
      rows.push('<p>准永久组合最大裂缝宽度（按实配钢筋与等效直径反算）：<b>' + rb.crackMax + ' mm</b>（限值 ' + rb.crackLimit + ' mm，' + (rb.crackPass ? "通过" : "超限") + (rb.crackIterCount ? '，自动迭代 ' + rb.crackIterCount + ' 次' : '') + '）</p>');
      var stripList = res && res.rebar && res.rebar.strips;
      if (stripList && stripList.length) {
        rows.push('<h2>5. SAFE 设计板带积分内力与配筋包络</h2>');
        rows.push('<table><tr><th>板带</th><th>方向/类型</th><th>宽×长(m)</th><th>M底max(kN·m/m)</th><th>M顶max(kN·m/m)</th><th>需配底/顶 As</th><th>建议规格(底/顶)</th><th>实配包络</th></tr>');
        stripList.forEach(function (s) {
          rows.push('<tr><td>' + escHtml(s.name) + '</td><td>' + s.dir + '/' + s.kind + '</td><td>' + s.width + '×' + s.L + '</td><td>' + s.maxMBot + '</td><td>' + s.maxMTop + '</td><td>' + s.maxAsBot + ' / ' + s.maxAsTop + '</td><td>' + escHtml((s.botSpec ? s.botSpec.text : "") + " / " + (s.topSpec ? s.topSpec.text : "")) + '</td><td class="' + (s.pass ? "ok" : "ng") + '">' + (s.pass ? "满足" : "不足") + '</td></tr>');
        });
        rows.push('</table>');
      }
      if (mode !== "brief" && res && res.rebar && res.rebar.elems && res.rebar.elems.length && fnd.mesh && fnd.mesh.data) {
        // 输出最大配筋代表单元的详细算例
        var bestI = 0, bestVal = -1;
        res.rebar.elems.forEach(function (er, idx) {
          var mv = Math.max(er.asXBot, er.asYBot, er.asXTop, er.asYTop);
          if (mv > bestVal) { bestVal = mv; bestI = idx; }
        });
        var repEl = fnd.mesh.data.elems[bestI];
        var repUls = res.combos.ENV_ULS.data.elems[bestI];
        var repRe = res.rebar.elems[bestI];
        rows.push('<h2>6. 代表单元（最大配筋单元 #' + repEl.id + '）详细配筋算例</h2>');
        rows.push('<div class="formula">位置：(' + repEl.cx + ', ' + repEl.cy + ') m，板厚 h=' + Math.round(repEl.h * 1000) + ' mm<br/>' +
          '基本组合包络 Wood-Armer 弯矩：Mx*底=' + round2(repUls.mxStarBot) + '，My*底=' + round2(repUls.myStarBot) + '，Mx*顶=' + round2(repUls.mxStarTop) + '，My*顶=' + round2(repUls.myStarTop) + ' kN·m/m<br/>' +
          '计算配筋 As：X底=' + repRe.asXBot + ' / Y底=' + repRe.asYBot + ' / X顶=' + repRe.asXTop + ' / Y顶=' + repRe.asYTop + ' mm²/m<br/>' +
          '实配面积 As,prov：X底=' + repRe.asProvXBot + ' / Y底=' + repRe.asProvYBot + ' / X顶=' + repRe.asProvXTop + ' / Y顶=' + repRe.asProvYTop + ' mm²/m ｜ 实配裂缝 wmax=' + repRe.crack + ' mm</div>');
      }
    }
    rows.push('</body></html>');
    return rows.join("\n");
  }

  /* ================= 11b. CAD 分层 DXF 施工图导出 & DXF 轮廓导入 ================= */

  function exportRebarDXF(fnd) {
    var out = [];
    function pair(code, val) { out.push(String(code), String(val)); }
    function addLayer(name, color) {
      pair(0, "LAYER"); pair(2, name); pair(70, 0); pair(62, color); pair(6, "CONTINUOUS");
    }
    function addLine(layer, x1, y1, x2, y2) {
      pair(0, "LINE"); pair(8, layer);
      pair(10, round3(x1)); pair(20, round3(y1)); pair(30, 0);
      pair(11, round3(x2)); pair(21, round3(y2)); pair(31, 0);
    }
    function addPoly(layer, pts, closed) {
      if (!pts || pts.length < 2) { return; }
      for (var i = 0; i < pts.length - 1; i++) {
        addLine(layer, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
      }
      if (closed && pts.length >= 3) {
        addLine(layer, pts[pts.length - 1][0], pts[pts.length - 1][1], pts[0][0], pts[0][1]);
      }
    }
    function addRect(layer, x1, y1, x2, y2) {
      addPoly(layer, [[x1, y1], [x2, y1], [x2, y2], [x1, y2]], true);
    }
    function addText(layer, x, y, h, txt) {
      pair(0, "TEXT"); pair(8, layer);
      pair(10, round3(x)); pair(20, round3(y)); pair(30, 0);
      pair(40, round3(h)); pair(1, String(txt || ""));
    }

    // 导出单位：mm（乘 1000，符合国内结构施工图 CAD 习惯）
    var S = 1000;
    pair(0, "SECTION"); pair(2, "HEADER");
    pair(9, "$ACADVER"); pair(1, "AC1009");
    pair(9, "$INSUNITS"); pair(70, 4); // mm
    pair(0, "ENDSEC");

    pair(0, "SECTION"); pair(2, "TABLES");
    pair(0, "TABLE"); pair(2, "LAYER"); pair(70, 7);
    addLayer("RAFT_OUTLINE", 7);
    addLayer("RAFT_COL", 3);
    addLayer("RAFT_STRIP", 5);
    addLayer("RAFT_REBAR_BOT", 1);
    addLayer("RAFT_REBAR_TOP", 6);
    addLayer("RAFT_TEXT", 2);
    pair(0, "ENDTAB");
    pair(0, "ENDSEC");

    pair(0, "SECTION"); pair(2, "ENTITIES");

    // 1. 筏板轮廓与板洞
    var allPts = [];
    (fnd.rafts || []).forEach(function (r) {
      var pts = (r.pts || []).map(function (pt) { allPts.push(pt); return [pt[0] * S, pt[1] * S]; });
      addPoly("RAFT_OUTLINE", pts, true);
      (r.holes || []).forEach(function (h) {
        addPoly("RAFT_OUTLINE", (h.pts || []).map(function (pt) { return [pt[0] * S, pt[1] * S]; }), true);
      });
    });

    // 2. 柱/墙、柱墩、集水坑、地基梁、桩
    getActiveSuperPoints(fnd).forEach(function (sp) {
      var hx = num(sp.bx, 0.5) * 0.5 * S, hy = num(sp.by, 0.5) * 0.5 * S;
      addRect("RAFT_COL", sp.x * S - hx, sp.y * S - hy, sp.x * S + hx, sp.y * S + hy);
      addText("RAFT_TEXT", sp.x * S + hx + 80, sp.y * S + hy + 80, 220, sp.id);
    });
    (fnd.piers || []).forEach(function (pd) {
      addRect("RAFT_COL", (pd.x - pd.bx * 0.5) * S, (pd.y - pd.by * 0.5) * S, (pd.x + pd.bx * 0.5) * S, (pd.y + pd.by * 0.5) * S);
    });
    (fnd.sumps || []).forEach(function (sp) {
      addRect("RAFT_COL", (sp.x - sp.lx * 0.5) * S, (sp.y - sp.ly * 0.5) * S, (sp.x + sp.lx * 0.5) * S, (sp.y + sp.ly * 0.5) * S);
    });
    (fnd.beams || []).forEach(function (bm) {
      addLine("RAFT_COL", bm.x1 * S, bm.y1 * S, bm.x2 * S, bm.y2 * S);
    });
    (fnd.piles || []).forEach(function (pl) {
      pair(0, "CIRCLE"); pair(8, "RAFT_COL");
      pair(10, round3(pl.x * S)); pair(20, round3(pl.y * S)); pair(30, 0);
      pair(40, round3(num(pl.d, 0.6) * 0.5 * S));
    });

    // 3. SAFE 设计板带
    (fnd.strips || []).forEach(function (st) {
      var dx = st.x2 - st.x1, dy = st.y2 - st.y1, L = Math.hypot(dx, dy);
      if (L < 0.1) { return; }
      var hw = num(st.width, 2.0) * 0.5;
      var nx = -dy / L * hw, ny = dx / L * hw;
      addPoly("RAFT_STRIP", [
        [(st.x1 + nx) * S, (st.y1 + ny) * S], [(st.x2 + nx) * S, (st.y2 + ny) * S],
        [(st.x2 - nx) * S, (st.y2 - ny) * S], [(st.x1 - nx) * S, (st.y1 - ny) * S]
      ], true);
      addText("RAFT_STRIP", 0.5 * (st.x1 + st.x2) * S, 0.5 * (st.y1 + st.y2) * S, 240, st.id + " w=" + st.width + "m");
    });

    // 4. 连通域附加筋（分底/顶层，绘制分布框 + 主筋弯钩线 + 标注）
    var gr = fnd.results && fnd.results.rebar && fnd.results.rebar.grouped;
    if (gr && gr.addZones) {
      gr.addZones.forEach(function (az) {
        var eb = az.extBbox || az.bbox;
        var isTop = az.key === "asXTop" || az.key === "asYTop";
        var lyr = isTop ? "RAFT_REBAR_TOP" : "RAFT_REBAR_BOT";
        addRect(lyr, eb.minX * S, eb.minY * S, eb.maxX * S, eb.maxY * S);
        var hook = 250;
        if (az.dir === "Y") {
          var cx = 0.5 * (eb.minX + eb.maxX) * S;
          addLine(lyr, cx, eb.minY * S, cx, eb.maxY * S);
          addLine(lyr, cx, eb.minY * S, cx - hook, eb.minY * S);
          addLine(lyr, cx, eb.maxY * S, cx - hook, eb.maxY * S);
          addText(lyr, cx + 120, 0.5 * (eb.minY + eb.maxY) * S, 240, az.tag + " L=" + Math.round(az.barLength * S));
        } else {
          var cy = 0.5 * (eb.minY + eb.maxY) * S;
          addLine(lyr, eb.minX * S, cy, eb.maxX * S, cy);
          addLine(lyr, eb.minX * S, cy, eb.minX * S, cy + hook);
          addLine(lyr, eb.maxX * S, cy, eb.maxX * S, cy + hook);
          addText(lyr, 0.5 * (eb.minX + eb.maxX) * S, cy + 120, 240, az.tag + " L=" + Math.round(az.barLength * S));
        }
      });
    }

    // 5. 图名与通长配筋/钢量说明
    var bb = allPts.length ? polyBBox(allPts) : { minX: 0, maxX: 10, minY: 0, maxY: 10 };
    var noteY = bb.minY * S - 1200;
    addText("RAFT_TEXT", bb.minX * S, noteY, 350, "FrameLab Raft Foundation Rebar Plan (mm)  " + (fnd.params.conc || "C35") + " / " + (fnd.params.rebar || "HRB400"));
    if (gr) {
      addText("RAFT_TEXT", bb.minX * S, noteY - 550, 280,
        "Base Bot: X=" + gr.base.xBot.text + " Y=" + gr.base.yBot.text +
        " | Base Top: X=" + gr.base.xTop.text + " Y=" + gr.base.yTop.text +
        (gr.steelSummary ? (" | Steel: " + gr.steelSummary.totalTon + "t (" + gr.steelSummary.kgPerSqm + " kg/m2)") : ""));
    }

    pair(0, "ENDSEC");
    pair(0, "EOF");
    return out.join("\n");
  }

  /**
   * 从 ASCII DXF 文本解析闭合 LWPOLYLINE / POLYLINE 生成筏板轮廓（自动识别 mm / m 单位）
   */
  function importOutlineFromDXF(fnd, dxfText, opts) {
    opts = opts || {};
    if (!dxfText || typeof dxfText !== "string") {
      return { ok: false, error: "DXF 文本为空" };
    }
    var rawLines = dxfText.replace(/\r\n/g, "\n").split("\n");
    var pairs = [];
    for (var i = 0; i + 1 < rawLines.length; i += 2) {
      pairs.push([rawLines[i].trim(), rawLines[i + 1].trim()]);
    }
    var loops = [];
    for (var p = 0; p < pairs.length; p++) {
      var code = pairs[p][0], val = pairs[p][1];
      if (code === "0" && val === "LWPOLYLINE") {
        var pts = [], curX = null;
        for (var q = p + 1; q < pairs.length; q++) {
          if (pairs[q][0] === "0") { p = q - 1; break; }
          if (pairs[q][0] === "10") { curX = parseFloat(pairs[q][1]); }
          else if (pairs[q][0] === "20" && curX != null) {
            var yv = parseFloat(pairs[q][1]);
            if (isFinite(curX) && isFinite(yv)) { pts.push([curX, yv]); }
            curX = null;
          }
        }
        if (pts.length >= 3) { loops.push(pts); }
      } else if (code === "0" && val === "POLYLINE") {
        var vpts = [];
        for (var r = p + 1; r < pairs.length; r++) {
          if (pairs[r][0] === "0" && pairs[r][1] === "SEQEND") { p = r; break; }
          if (pairs[r][0] === "0" && pairs[r][1] === "VERTEX") {
            var vx = null, vy = null;
            for (var s = r + 1; s < pairs.length; s++) {
              if (pairs[s][0] === "0") { r = s - 1; break; }
              if (pairs[s][0] === "10") { vx = parseFloat(pairs[s][1]); }
              if (pairs[s][0] === "20") { vy = parseFloat(pairs[s][1]); }
            }
            if (isFinite(vx) && isFinite(vy)) { vpts.push([vx, vy]); }
          }
        }
        if (vpts.length >= 3) { loops.push(vpts); }
      }
    }
    if (!loops.length) {
      return { ok: false, error: "未在 DXF 中识别到闭合多段线 (LWPOLYLINE / POLYLINE)" };
    }
    // 自动判断单位：若轮廓跨度 > 500，视为 mm 自动除以 1000 转为 m
    var allRaw = loops.reduce(function (a, l) { return a.concat(l); }, []);
    var bb = polyBBox(allRaw);
    var scale = (opts.scale != null) ? opts.scale : ((Math.max(bb.w, bb.h) > 500) ? 0.001 : 1.0);
    var scaled = loops.map(function (l) {
      var clean = [];
      l.forEach(function (pt) {
        var sx = round3(pt[0] * scale), sy = round3(pt[1] * scale);
        if (!clean.length || Math.hypot(sx - clean[clean.length - 1][0], sy - clean[clean.length - 1][1]) > 1e-3) {
          clean.push([sx, sy]);
        }
      });
      if (clean.length >= 2 && Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) < 1e-3) {
        clean.pop();
      }
      return ensureCCW(clean);
    }).filter(function (l) { return l.length >= 3 && Math.abs(polyArea(l)) > 0.25; });

    if (!scaled.length) {
      return { ok: false, error: "解析到的多段线面积过小" };
    }
    // 按面积降序：最大轮廓为筏板外轮廓，若较小轮廓完全包含于内则识别为板洞
    scaled.sort(function (a, b) { return Math.abs(polyArea(b)) - Math.abs(polyArea(a)); });
    var h = num(opts.h, 1.0);
    var newRafts = [];
    scaled.forEach(function (poly) {
      var c = polyCentroid(poly);
      var parent = newRafts.find(function (r) { return pointInPoly(c[0], c[1], r.pts, false); });
      if (parent) {
        parent.holes.push({ id: "H" + (parent.holes.length + 1), pts: poly });
      } else {
        var id = "R" + ((opts.replace !== false ? 0 : fnd.rafts.length) + newRafts.length + 1);
        newRafts.push({
          id: id, name: "DXF筏板 " + id, pts: poly, h: h,
          zBottom: num(fnd.params && fnd.params.zBottom, -2.0), conc: null, k: null, holes: []
        });
      }
    });
    if (opts.replace !== false) { fnd.rafts = newRafts; }
    else { fnd.rafts = (fnd.rafts || []).concat(newRafts); }
    markDirty(fnd, 4);
    return { ok: true, count: newRafts.length, scale: scale, rafts: newRafts };
  }

  /* ================= 12. 序列化（不含冗余大缓存结果以减小 .framelab.json 体积） ================= */

  function serializeFoundation(fnd) {
    if (!fnd) { return null; }
    return {
      version: fnd.version || 1,
      params: clone(fnd.params),
      rafts: clone(fnd.rafts || []),
      piers: clone(fnd.piers || []),
      thickenZones: clone(fnd.thickenZones || []),
      sumps: clone(fnd.sumps || []),
      postPourStrips: clone(fnd.postPourStrips || []),
      kZones: clone(fnd.kZones || []),
      beams: clone(fnd.beams || []),
      piles: clone(fnd.piles || []),
      strips: clone(fnd.strips || []),
      loads: clone(fnd.loads || { fromSuper: true, superSumN: 0, superPoints: [], extra: [] }),
      mesh: { size: num(fnd.mesh && fnd.mesh.size, 1.0), mode: (fnd.mesh && fnd.mesh.mode) || "auto", forceColNodes: !(fnd.mesh && fnd.mesh.forceColNodes === false), elemOverrides: clone((fnd.mesh && fnd.mesh.elemOverrides) || {}), data: null },
      cuts: clone(fnd.cuts || []),
      rebarPlan: clone(fnd.rebarPlan || {}),
      stepState: clone(fnd.stepState || { activeStep: 1, completed: {}, dirtyFrom: null })
    };
  }

  var api = {
    version: VERSION,
    CONC: CONC,
    REBAR: REBAR,
    SOIL_PRESETS: SOIL_PRESETS,
    BAR_DIAS: BAR_DIAS,
    BAR_SPACINGS: BAR_SPACINGS,
    defaultParams: defaultParams,
    createFoundation: createFoundation,
    computeBearingCapacity: computeBearingCapacity,
    markDirty: markDirty,
    polyArea: polyArea,
    polyCentroid: polyCentroid,
    polyBBox: polyBBox,
    pointInPoly: pointInPoly,
    pointInRaft: pointInRaft,
    rectPoly: rectPoly,
    offsetPolygon: offsetPolygon,
    offsetEdge: offsetEdge,
    autoOutlineFromLoads: autoOutlineFromLoads,
    previewAutoOutline: previewAutoOutline,
    simplifyMicroJogs: simplifyMicroJogs,
    computeConvexHull: computeConvexHull,
    computeOBB: computeOBB,
    extractSuperLoads: extractSuperLoads,
    queryLocalProps: queryLocalProps,
    generateMesh: generateMesh,
    checkModel: checkModel,
    solveRaft: solveRaft,
    computeLayeredSettlement: computeLayeredSettlement,
    autoGenerateStrips: autoGenerateStrips,
    computeStripDesign: computeStripDesign,
    recomputeRebar: recomputeRebar,
    sampleSectionCut: sampleSectionCut,
    exportRebarSVG: exportRebarSVG,
    exportRebarCSV: exportRebarCSV,
    exportRebarDXF: exportRebarDXF,
    importOutlineFromDXF: importOutlineFromDXF,
    exportCalcBookHTML: exportCalcBookHTML,
    getActiveSuperPoints: getActiveSuperPoints,
    recalcSuperSumN: recalcSuperSumN,
    getFoundationComboDefs: getFoundationComboDefs,
    evalSuperPointCombo: evalSuperPointCombo,
    modifySuperPointLoad: modifySuperPointLoad,
    resetSuperPointLoad: resetSuperPointLoad,
    setSuperPointDeleted: setSuperPointDeleted,
    addCustomSuperPoint: addCustomSuperPoint,
    recomputeMeshNodalK: recomputeMeshNodalK,
    applyMeshElemOverride: applyMeshElemOverride,
    resetMeshElemOverride: resetMeshElemOverride,
    serializeFoundation: serializeFoundation
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameRaft = api;
})(typeof window !== "undefined" ? window : globalThis);
