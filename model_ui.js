/* ============================================================================
 * FrameLab 模型模式 UI 重构模块 (model_ui.js)
 * - 左侧 3 子面板：定义 (材料/截面/面库) · 属性 (上下文驱动) · 编辑 (平移/复制/镜像/拓扑)
 * - 模板向导弹窗 (SAP2000 / PKPM 风格)：门式刚架 · 平面框架 · 3D框架 · 网架 + 实时预览画布
 * ============================================================================ */
(function (global) {
  "use strict";

  var B = null; // bridge from index.html
  var ui = {
    editOp: "move",      // "move" | "copy" | "mirror"
    ctxFocus: "auto",    // "auto" | "node" | "member" | "area"
    defEditMat: null,    // mat id being edited or "__new__"
    defEditSec: null,    // sec id being edited or "__new__"
    defEditArea: null,   // area sec id being edited or "__new__"
    tplType: "portal",   // "portal" | "frame2d" | "frame3d" | "truss"
    tplReplace: true,
    tplApplyPreset: true,
    tplPresetMap: { portal: "portal", frame2d: "rc_multi", frame3d: "rc_multi", truss: "space_steel" },
    tplYaw: -0.62,
    tplPitch: 0.36,
    tplDrag: null
  };

  var TPL_PARAMS = {
    portal: {
      span: 18,         // 跨度 L (m)
      baySpacing: 6,    // 柱距 S (m)
      baysY: 1,         // 开间数 (1=单榀2D, >=2=3D门刚)
      eaveH: 6.5,       // 檐口高度 H (m)
      slope: 0.1,       // 屋面坡度 (1:10 = 0.1)
      midCol: false,    // 是否设摇摆中柱
      support: "pin",   // "pin" | "fixed"
      colSec: "H500×250×8×14",
      beamSec: "H450×220×8×12"
    },
    frame2d: {
      spans: "6, 6, 6", // 各跨跨度 (m)
      stories: 3,       // 层数
      storyH: 3.6,      // 标准层高 (m)
      firstH: 4.2,      // 首层层高 (m)
      support: "fixed", // "fixed" | "pin"
      colB: 0.5, colH: 0.5,
      beamB: 0.3, beamH: 0.6
    },
    frame3d: {
      xSpacings: "6, 6, 6",
      ySpacings: "6, 4.5, 6",
      stories: 4,
      firstH: 4.2,
      storyH: 3.6,
      slabAssumption: "rigid",
      colSecStr: "0.5x0.5",
      beamSecStr: "0.3x0.6",
      slabD: -2.0,
      slabL: -2.0,
      autoSlabSelfWeight: true,
      slabLoadMode: "twoWay",
      matKey: "C30",
      support: "fixed",
      slabT: 0.12
    },
    truss: {
      pattern: "square", // "square" 正放四角锥 | "diag" 斜放四角锥
      nx: 6, ny: 4,
      gridSize: 3.0,     // 网格尺寸 (m)
      depth: 2.0,        // 网架高度 (m)
      support: "perimBot", // "perimBot" 周边下弦 | "cornerBot" 四角下弦 | "perimTop" 周边上弦
      pipeD: 0.14
    }
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function numVal(v, def) {
    var n = parseFloat(v);
    return isFinite(n) ? n : def;
  }
  function round3(v) { return Math.round((+v || 0) * 1000) / 1000; }

  /* ==================== 工程库初始化与读写 ==================== */
  function ensureLibraries() {
    if (!B) { return; }
    var D = B.D;
    if (!Array.isArray(D.matLib) || !D.matLib.length) {
      D.matLib = [
        { id: "C30",   name: "C30",   E: 3.00e7, nu: 0.20, isConc: true,  rebar: "HRB400" },
        { id: "C35",   name: "C35",   E: 3.15e7, nu: 0.20, isConc: true,  rebar: "HRB400" },
        { id: "C40",   name: "C40",   E: 3.25e7, nu: 0.20, isConc: true,  rebar: "HRB400" },
        { id: "Q235",  name: "Q235",  E: 2.06e8, nu: 0.30, isConc: false, rebar: "" },
        { id: "Q345",  name: "Q345",  E: 2.06e8, nu: 0.30, isConc: false, rebar: "" },
        { id: "Q355",  name: "Q355",  E: 2.06e8, nu: 0.30, isConc: false, rebar: "" },
        { id: "AL6061",name: "AL6061",E: 6.90e7, nu: 0.33, isConc: false, rebar: "" }
      ];
    }
    if (!Array.isArray(D.secLib) || !D.secLib.length) {
      D.secLib = [
        { id: "C400x400", name: "C400×400", type: "rect", b: 0.4, h: 0.4 },
        { id: "B300x600", name: "B300×600", type: "rect", b: 0.3, h: 0.6 },
        { id: "B300x500", name: "B300×500", type: "rect", b: 0.3, h: 0.5 },
        { id: "H400x200", name: "H400×200×8×12", type: "I", h: 0.4, b: 0.2, tw: 0.008, tf: 0.012 },
        { id: "BOX300x10", name: "□300×300×10", type: "box", h: 0.3, b: 0.3, tw: 0.010, tf: 0.010 },
        { id: "BOX400x250x10", name: "□400×250×10", type: "box", h: 0.4, b: 0.25, tw: 0.010, tf: 0.010 },
        { id: "PIPE299x10", name: "Ø299×10", type: "pipe", d: 0.299, t: 0.010 },
        { id: "D300",     name: "Ø300(实心)", type: "circle", d: 0.3 }
      ];
    }
    if (!Array.isArray(D.areaLib) || !D.areaLib.length) {
      D.areaLib = [
        { id: "S120", name: "S120 (壳120mm)", kind: "shell-thick", t: 0.12 },
        { id: "W200", name: "W200 (墙200mm)", kind: "shell-thick", t: 0.20 },
        { id: "P200", name: "P200 (平面200mm)", kind: "stress", t: 0.20 }
      ];
    }
    if (!D.createDefaults) {
      D.createDefaults = {
        nodeBc: { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false },
        memSecId: D.secLib[1] ? D.secLib[1].id : D.secLib[0].id,
        memMatId: D.matLib[0].id,
        memRelStart: false,
        memRelEnd: false,
        memEcc: { ax: 0, ay: 0, az: 0 },
        memDivN: 0,
        areaSecId: D.areaLib[0].id,
        areaMatId: D.matLib[0].id,
        slabT: 0.12,
        slabLoadMode: "twoWay",
        slabD: -2.0,
        slabL: -2.0,
        areaHmax: 0
      };
    }
    // 同步自定义材料到 index.html MATERIALS 字典，便于求解/设计读取
    if (B.MATERIALS) {
      D.matLib.forEach(function (m) {
        B.MATERIALS[m.id] = { label: m.name, short: m.name, E: m.E, nu: m.nu };
      });
    }
  }

  function findMat(id) {
    ensureLibraries();
    return B.D.matLib.find(function (x) { return x.id === id; }) || null;
  }
  function findSec(id) {
    ensureLibraries();
    return B.D.secLib.find(function (x) { return x.id === id; }) || null;
  }
  function findAreaSec(id) {
    ensureLibraries();
    return B.D.areaLib.find(function (x) { return x.id === id; }) || null;
  }

  function secDesc(s) {
    if (!s) { return "—"; }
    if (s.type === "rect") { return Math.round(s.b * 1000) + "×" + Math.round(s.h * 1000) + "mm"; }
    if (s.type === "circle") { return "Ø" + Math.round(s.d * 1000) + "mm"; }
    if (s.type === "box") {
      var twB = Math.round((s.tw || s.t || 0.01) * 1000), tfB = Math.round((s.tf || s.t || s.tw || 0.01) * 1000);
      return "□" + Math.round(s.h * 1000) + "×" + Math.round(s.b * 1000) + "×" + (twB === tfB ? twB : (twB + "×" + tfB));
    }
    if (s.type === "pipe") {
      return "Ø" + Math.round(s.d * 1000) + "×" + Math.round((s.t || 0.008) * 1000);
    }
    return "H" + Math.round(s.h * 1000) + "×" + Math.round(s.b * 1000) + "×" + Math.round(s.tw * 1000) + "×" + Math.round(s.tf * 1000);
  }

  function matchSecIdForObj(secObj) {
    if (!secObj) { return ""; }
    if (secObj.libId && findSec(secObj.libId)) { return secObj.libId; }
    ensureLibraries();
    var eps = 1e-4;
    for (var i = 0; i < B.D.secLib.length; i++) {
      var s = B.D.secLib[i];
      if (s.type !== secObj.type) { continue; }
      if (s.type === "rect" && Math.abs(s.b - secObj.b) < eps && Math.abs(s.h - secObj.h) < eps) { return s.id; }
      if (s.type === "circle" && Math.abs(s.d - secObj.d) < eps) { return s.id; }
      if (s.type === "I" && Math.abs(s.h - secObj.h) < eps && Math.abs(s.b - secObj.b) < eps &&
          Math.abs(s.tw - secObj.tw) < eps && Math.abs(s.tf - secObj.tf) < eps) { return s.id; }
      if (s.type === "box" && Math.abs(s.h - secObj.h) < eps && Math.abs(s.b - secObj.b) < eps &&
          Math.abs((s.tw || s.t || 0) - (secObj.tw || secObj.t || 0)) < eps &&
          Math.abs((s.tf || s.t || s.tw || 0) - (secObj.tf || secObj.t || secObj.tw || 0)) < eps) { return s.id; }
      if (s.type === "pipe" && Math.abs(s.d - secObj.d) < eps && Math.abs((s.t || 0) - (secObj.t || 0)) < eps) { return s.id; }
    }
    return "";
  }

  function matchMatIdForObj(matObj) {
    if (!matObj) { return ""; }
    ensureLibraries();
    if (matObj.libId && findMat(matObj.libId)) { return matObj.libId; }
    if (matObj.label && findMat(matObj.label)) { return matObj.label; }
    for (var i = 0; i < B.D.matLib.length; i++) {
      var m = B.D.matLib[i];
      if (m.name === matObj.label || (Math.abs(m.E - matObj.E) / Math.max(1, m.E) < 1e-3 && Math.abs(m.nu - matObj.nu) < 1e-3)) {
        return m.id;
      }
    }
    return "";
  }

  function matchAreaSecIdForObj(aSec) {
    if (!aSec) { return ""; }
    ensureLibraries();
    if (aSec.libId && findAreaSec(aSec.libId)) { return aSec.libId; }
    for (var i = 0; i < B.D.areaLib.length; i++) {
      var s = B.D.areaLib[i];
      if (s.kind === aSec.kind && Math.abs(s.t - aSec.t) < 1e-4) { return s.id; }
    }
    return "";
  }

  function makeMemSecPayload(s) {
    if (s.type === "rect") { return { type: "rect", b: s.b, h: s.h, libId: s.id }; }
    if (s.type === "circle") { return { type: "circle", d: s.d, libId: s.id }; }
    if (s.type === "box") { return { type: "box", h: s.h, b: s.b, tw: s.tw || s.t || 0.01, tf: s.tf || s.t || s.tw || 0.01, libId: s.id }; }
    if (s.type === "pipe") { return { type: "pipe", d: s.d, t: s.t || 0.008, libId: s.id }; }
    return { type: "I", h: s.h, b: s.b, tw: s.tw, tf: s.tf, libId: s.id };
  }

  function makeMatPayload(m) {
    var out = { label: m.name, E: m.E, nu: m.nu, libId: m.id, isConc: !!m.isConc };
    if (Number(m.fc) > 0) { out.fc = Number(m.fc); }
    if (Number(m.ft) > 0) { out.ft = Number(m.ft); }
    if (Number(m.ftk) > 0) { out.ftk = Number(m.ftk); }
    if (Number(m.f) > 0) { out.f = Number(m.f); }
    return out;
  }

  function matDesignPreview(m) {
    var fd = global.FrameDesign;
    if (!fd) { return ""; }
    if (m.isConc) {
      var cc = fd.concOf(m.name, m);
      var custTag = (Number(m.fc) > 0 || Number(m.ft) > 0) ? "自定义" : "GB 50010 自动";
      return custTag + "：fc=" + cc.fc + " · ft=" + cc.ft + " · ftk=" + cc.ftk + " MPa";
    }
    if (fd.steelF && (/(?:^|[^A-Z0-9])Q\d{3}|钢|STEEL/i.test(m.name) || Number(m.f) > 0)) {
      var fVal = fd.steelF(m.name, "GB50017-2017", m);
      var sTag = (Number(m.f) > 0) ? "自定义" : "GB 50017 自动";
      return sTag + "：强度设计值 f=" + fVal + " MPa";
    }
    return "非标准结构材料（仅弹性分析）";
  }

  function ensureSecInLib(spec) {
    ensureLibraries();
    var existing = matchSecIdForObj(spec);
    if (existing) { return existing; }
    var id = spec.id || ("S_" + (B.D.secLib.length + 1) + "_" + Math.floor(Math.random() * 900 + 100));
    var item = Object.assign({ id: id, name: spec.name || secDesc(spec) }, spec);
    item.id = id;
    B.D.secLib.push(item);
    return id;
  }

  function ensureMatInLib(spec) {
    ensureLibraries();
    var ex = findMat(spec.id) || B.D.matLib.find(function (m) { return m.name === spec.name; });
    if (ex) { return ex.id; }
    var id = spec.id || ("M_" + (B.D.matLib.length + 1));
    var item = Object.assign({ id: id }, spec);
    B.D.matLib.push(item);
    if (B.MATERIALS) { B.MATERIALS[item.id] = { label: item.name, short: item.name, E: item.E, nu: item.nu }; }
    return item.id;
  }

  /* ==================== 创建默认值挂钩 ==================== */
  function getDefaultNodeBc() {
    ensureLibraries();
    var bc = B.D.createDefaults.nodeBc || {};
    var any = bc.ux || bc.uy || bc.uz || bc.rx || bc.ry || bc.rz;
    return any ? Object.assign({}, bc) : null;
  }

  function applyCreateDefaultsForMember(m) {
    if (!B || !m || B.D.modelMode === "yjk") { return false; }
    ensureLibraries();
    var cd = B.D.createDefaults;
    var sec = (cd.memSecId === "__custom__" && cd.memSecCustom) ? cd.memSecCustom : (findSec(cd.memSecId) || B.D.secLib[0]);
    var mat = findMat(cd.memMatId) || B.D.matLib[0];
    var maps = B.getMaps();
    if (sec) { maps.memSec[m.id] = makeMemSecPayload(sec); }
    if (mat) {
      maps.memMat[m.id] = makeMatPayload(mat);
      if (mat.isConc) {
        var rb = B.REBARS[mat.rebar || "HRB400"] || { fyk: 400, fy: 360 };
        maps.memRebar[m.id] = { grade: mat.rebar || "HRB400", fyk: rb.fyk, fd: rb.fy };
      }
    }
    if (cd.memRelStart || cd.memRelEnd) {
      maps.memReleases[m.id] = { startM: !!cd.memRelStart, endM: !!cd.memRelEnd };
    }
    var ec = cd.memEcc || {};
    if (ec.ax || ec.ay || ec.az) {
      maps.memEcc[m.id] = { dxA: +ec.ax || 0, dyA: +ec.ay || 0, dzA: +ec.az || 0, dxB: +ec.ax || 0, dyB: +ec.ay || 0, dzB: +ec.az || 0 };
    }
    if (cd.memDivN && cd.memDivN > 0) {
      maps.memDiv[m.id] = { n: cd.memDivN, lmax: 0 };
    }
    return true;
  }

  function applyCreateDefaultsForArea(a) {
    if (!B || !a || B.D.modelMode === "yjk") { return false; }
    ensureLibraries();
    var cd = B.D.createDefaults;
    var asec = findAreaSec(cd.areaSecId) || B.D.areaLib[0];
    var mat = findMat(cd.areaMatId) || B.D.matLib[0];
    var maps = B.getMaps();
    if (a.etype === "slab") {
      a.loadMode = a.loadMode || cd.slabLoadMode || "twoWay";
      var tSl = Math.max(0.05, numVal(cd.slabT, 0.12));
      maps.areaSec[a.id] = { t: tSl, kind: "slab-transfer" };
      if (B.applyFreeSlabDefaultLoads) {
        B.applyFreeSlabDefaultLoads(a.id, numVal(cd.slabD, -2.0), numVal(cd.slabL, -2.0));
      }
    } else if (asec) {
      var kind = a.etype === "shell" ? (asec.kind.indexOf("shell") === 0 ? asec.kind : "shell-thick") : (asec.kind.indexOf("shell") === 0 ? "stress" : asec.kind);
      maps.areaSec[a.id] = { t: asec.t, kind: kind, libId: asec.id };
    }
    if (mat) {
      maps.areaMat[a.id] = makeMatPayload(mat);
      if (mat.isConc) {
        var rb = B.REBARS[mat.rebar || "HRB400"] || { fyk: 400, fy: 360 };
        maps.areaRebar[a.id] = { grade: mat.rebar || "HRB400", fyk: rb.fyk, fd: rb.fy };
      }
    }
    if (a.etype !== "slab" && cd.areaHmax && cd.areaHmax > 0) {
      maps.areaDiv[a.id] = { nx: 0, ny: 0, hmax: cd.areaHmax, tri: "n2" };
    }
    return true;
  }

  /* ==================== 1. 「定义」子面板 ==================== */
  var _defineTargetHost = null;
  var _defineOnChange = null;

  function renderDefineInto(hostEl, onChange) {
    _defineTargetHost = hostEl || $("host-model-define");
    _defineOnChange = typeof onChange === "function" ? onChange : null;
    renderDefineTab(_defineTargetHost);
  }

  function renderDefineTab(targetEl) {
    var host = targetEl || (_defineTargetHost && _defineTargetHost.isConnected ? _defineTargetHost : null) || $("host-model-define");
    if (!host || !B) { return; }
    var otherId = host.id === "yjkDefineHost" ? "host-model-define" : "yjkDefineHost";
    var otherEl = $(otherId);
    if (otherEl && otherEl !== host && otherEl.innerHTML) { otherEl.innerHTML = ""; }
    ensureLibraries();
    var D = B.D;
    var h = [];

    // ---- 1. 材料库 ----
    h.push('<div class="prop-sec">');
    h.push('<div class="sec-head"><span class="sec-ttl">材料库</span>');
    h.push('<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-add-mat">＋ 新增</button></span></div>');
    h.push('<div class="sec-body">');
    h.push('<div class="mui-lib-list">');
    D.matLib.forEach(function (m) {
      var act = ui.defEditMat === m.id ? " active" : "";
      var fd = global.FrameDesign;
      var strengthTag = "";
      if (fd && m.isConc) {
        var ccM = fd.concOf(m.name, m);
        strengthTag = " · fc=" + ccM.fc;
      } else if (fd && fd.steelF && (/(?:^|[^A-Z0-9])Q\d{3}|钢|STEEL/i.test(m.name) || Number(m.f) > 0)) {
        strengthTag = " · f=" + fd.steelF(m.name, "GB50017-2017", m);
      }
      h.push('<div class="mui-lib-row' + act + '" data-mat-id="' + esc(m.id) + '">' +
        '<span class="mui-lib-name">' + esc(m.name) + '</span>' +
        '<span class="mui-lib-meta">E=' + (m.E / 1e6).toFixed(1) + 'G · ν=' + m.nu + strengthTag + '</span>' +
        '<span class="mui-lib-acts">' +
          '<button type="button" class="mui-icbtn mui-mat-edit" data-id="' + esc(m.id) + '" title="编辑材料">✎</button>' +
          (D.matLib.length > 1 ? '<button type="button" class="mui-icbtn del mui-mat-del" data-id="' + esc(m.id) + '" title="删除">×</button>' : '') +
        '</span></div>');
    });
    h.push('</div>');

    if (ui.defEditMat) {
      var em = ui.defEditMat === "__new__"
        ? { id: "", name: "C35", E: 3.15e7, nu: 0.20, isConc: true, rebar: "HRB400" }
        : (findMat(ui.defEditMat) || D.matLib[0]);
      h.push('<div class="mui-form-box">');
      h.push('<div class="mui-form-ttl">' + (ui.defEditMat === "__new__" ? "新增材料" : ("编辑材料 · " + esc(em.name))) + '</div>');
      h.push('<div class="pp-grid2">' +
        '<label>名称<input type="text" id="mui-mf-name" placeholder="如 C35 / C50 / Q355" value="' + esc(em.name) + '" /></label>' +
        '<label>类型<select id="mui-mf-conc">' +
          '<option value="1"' + (em.isConc ? " selected" : "") + '>混凝土</option>' +
          '<option value="0"' + (!em.isConc ? " selected" : "") + '>钢材/其他</option>' +
        '</select></label>' +
        '<label>E (kPa)<input type="number" id="mui-mf-E" step="1e6" value="' + em.E + '" /></label>' +
        '<label>泊松比 ν<input type="number" id="mui-mf-nu" step="0.01" value="' + em.nu + '" /></label>' +
      '</div>');
      h.push('<div id="mui-mf-conc-str" class="pp-grid2' + (!em.isConc ? ' hidden' : '') + '" style="margin-top:4px">' +
        '<label title="留空即按牌号（C20~C80）自动查 GB 50010 规范表或线性插值；填写则覆盖设计值">fc (MPa, 可选)<input type="number" id="mui-mf-fc" step="0.1" placeholder="自动查表" value="' + (Number(em.fc) > 0 ? em.fc : '') + '" /></label>' +
        '<label title="留空即按牌号自动查 GB 50010 规范表；填写则覆盖设计值">ft (MPa, 可选)<input type="number" id="mui-mf-ft" step="0.01" placeholder="自动查表" value="' + (Number(em.ft) > 0 ? em.ft : '') + '" /></label>' +
      '</div>');
      h.push('<div id="mui-mf-steel-str" class="pp-grid2' + (em.isConc ? ' hidden' : '') + '" style="margin-top:4px">' +
        '<label title="留空即按牌号（Q235~Q460）自动查 GB 50017 规范表；填写则覆盖设计值">强度 f (MPa, 可选)<input type="number" id="mui-mf-f" step="5" placeholder="自动查表" value="' + (Number(em.f) > 0 ? em.f : '') + '" /></label>' +
      '</div>');
      h.push('<div id="mui-mf-preview" style="margin-top:4px;font-size:11px;color:var(--muted,#94a3b8);line-height:1.4">' + esc(matDesignPreview(em)) + '</div>');
      h.push('<div class="mui-form-acts">' +
        '<button type="button" class="ibtn pri" id="mui-mf-save">保存材料</button>' +
        '<button type="button" class="ibtn ghost" id="mui-mf-cancel">取消</button>' +
      '</div></div>');
    }
    h.push('</div></div>');

    // ---- 2. 杆件截面库 ----
    h.push('<div class="prop-sec">');
    h.push('<div class="sec-head"><span class="sec-ttl">杆件截面库</span>');
    h.push('<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-add-sec">＋ 新增</button></span></div>');
    h.push('<div class="sec-body">');
    h.push('<div class="mui-lib-list">');
    D.secLib.forEach(function (s) {
      var act = ui.defEditSec === s.id ? " active" : "";
      h.push('<div class="mui-lib-row' + act + '" data-sec-id="' + esc(s.id) + '">' +
        '<span class="mui-lib-name">' + esc(s.name) + '</span>' +
        '<span class="mui-lib-meta">' + esc(secDesc(s)) + '</span>' +
        '<span class="mui-lib-acts">' +
          '<button type="button" class="mui-icbtn mui-sec-edit" data-id="' + esc(s.id) + '" title="编辑截面（联动更新关联杆件）">✎</button>' +
          (D.secLib.length > 1 ? '<button type="button" class="mui-icbtn del mui-sec-del" data-id="' + esc(s.id) + '" title="删除">×</button>' : '') +
        '</span></div>');
    });
    h.push('</div>');

    if (ui.defEditSec) {
      var es = ui.defEditSec === "__new__"
        ? { id: "", name: "", type: "rect", b: 0.3, h: 0.5, d: 0.4, tw: 0.010, tf: 0.012, t: 0.010 }
        : Object.assign({ b: 0.3, h: 0.5, d: 0.4, tw: 0.010, tf: 0.012, t: 0.010 }, findSec(ui.defEditSec) || D.secLib[0]);
      h.push('<div class="mui-form-box">');
      h.push('<div class="mui-form-ttl">' + (ui.defEditSec === "__new__" ? "新增截面" : ("编辑截面 · " + esc(es.name))) + '</div>');
      h.push('<div class="pp-grid2">' +
        '<label>名称<input type="text" id="mui-sf-name" placeholder="留空自动命名" value="' + esc(es.name) + '" /></label>' +
        '<label>形状<select id="mui-sf-type">' +
          '<option value="rect"' + (es.type === "rect" ? " selected" : "") + '>矩形 b×h</option>' +
          '<option value="I"' + (es.type === "I" ? " selected" : "") + '>工字形 H</option>' +
          '<option value="box"' + (es.type === "box" ? " selected" : "") + '>矩形钢管 □</option>' +
          '<option value="pipe"' + (es.type === "pipe" ? " selected" : "") + '>圆钢管 Ø×t</option>' +
          '<option value="circle"' + (es.type === "circle" ? " selected" : "") + '>实心圆 Ø</option>' +
        '</select></label>' +
      '</div>');
      h.push('<div id="mui-sf-rect" class="pp-grid2' + (es.type !== "rect" ? " hidden" : "") + '" style="margin-top:4px">' +
        '<label>宽 b (m)<input type="number" id="mui-sf-b" step="0.05" value="' + es.b + '" /></label>' +
        '<label>高 h (m)<input type="number" id="mui-sf-h" step="0.05" value="' + es.h + '" /></label>' +
      '</div>');
      h.push('<div id="mui-sf-circle" class="pp-grid2' + (es.type !== "circle" ? " hidden" : "") + '" style="margin-top:4px">' +
        '<label>直径 d (m)<input type="number" id="mui-sf-d" step="0.05" value="' + es.d + '" /></label>' +
      '</div>');
      h.push('<div id="mui-sf-I" class="pp-grid2' + (es.type !== "I" && es.type !== "box" ? " hidden" : "") + '" style="margin-top:4px">' +
        '<label>高 h (m)<input type="number" id="mui-sf-Ih" step="0.05" value="' + es.h + '" /></label>' +
        '<label>宽 b (m)<input type="number" id="mui-sf-Ib" step="0.02" value="' + es.b + '" /></label>' +
        '<label>腹板/侧壁 tw<input type="number" id="mui-sf-Itw" step="0.002" value="' + es.tw + '" /></label>' +
        '<label>翼缘/顶底 tf<input type="number" id="mui-sf-Itf" step="0.002" value="' + es.tf + '" /></label>' +
      '</div>');
      h.push('<div id="mui-sf-pipe" class="pp-grid2' + (es.type !== "pipe" ? " hidden" : "") + '" style="margin-top:4px">' +
        '<label>外径 D (m)<input type="number" id="mui-sf-pd" step="0.02" value="' + es.d + '" /></label>' +
        '<label>壁厚 t (m)<input type="number" id="mui-sf-pt" step="0.002" value="' + (es.t || 0.010) + '" /></label>' +
      '</div>');
      h.push('<div class="mui-form-acts">' +
        '<button type="button" class="ibtn pri" id="mui-sf-save">保存截面</button>' +
        '<button type="button" class="ibtn ghost" id="mui-sf-cancel">取消</button>' +
      '</div></div>');
    }
    h.push('</div></div>');

    // ---- 3. 面/壳截面库 ----
    h.push('<div class="prop-sec">');
    h.push('<div class="sec-head"><span class="sec-ttl">面 / 壳截面库</span>');
    h.push('<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-add-area">＋ 新增</button></span></div>');
    h.push('<div class="sec-body">');
    h.push('<div class="mui-lib-list">');
    D.areaLib.forEach(function (a) {
      var act = ui.defEditArea === a.id ? " active" : "";
      var kTxt = { stress: "平面应力", strain: "平面应变", "shell-thin": "薄壳", "shell-thick": "厚壳" }[a.kind] || a.kind;
      h.push('<div class="mui-lib-row' + act + '" data-asec-id="' + esc(a.id) + '">' +
        '<span class="mui-lib-name">' + esc(a.name) + '</span>' +
        '<span class="mui-lib-meta">' + kTxt + ' · ' + Math.round(a.t * 1000) + 'mm</span>' +
        '<span class="mui-lib-acts">' +
          '<button type="button" class="mui-icbtn mui-asec-edit" data-id="' + esc(a.id) + '" title="编辑">✎</button>' +
          (D.areaLib.length > 1 ? '<button type="button" class="mui-icbtn del mui-asec-del" data-id="' + esc(a.id) + '" title="删除">×</button>' : '') +
        '</span></div>');
    });
    h.push('</div>');
    if (ui.defEditArea) {
      var ea = ui.defEditArea === "__new__"
        ? { id: "", name: "", kind: "shell-thick", t: 0.15 }
        : (findAreaSec(ui.defEditArea) || D.areaLib[0]);
      h.push('<div class="mui-form-box">');
      h.push('<div class="mui-form-ttl">' + (ui.defEditArea === "__new__" ? "新增面/壳截面" : ("编辑 · " + esc(ea.name))) + '</div>');
      h.push('<div class="pp-grid2">' +
        '<label>名称<input type="text" id="mui-af-name" placeholder="留空自动命名" value="' + esc(ea.name) + '" /></label>' +
        '<label>厚度 t (m)<input type="number" id="mui-af-t" step="0.02" value="' + ea.t + '" /></label>' +
        '<label style="grid-column:1/-1">力学假设<select id="mui-af-kind">' +
          '<option value="shell-thick"' + (ea.kind === "shell-thick" ? " selected" : "") + '>壳 - 厚板 (Mindlin)</option>' +
          '<option value="shell-thin"' + (ea.kind === "shell-thin" ? " selected" : "") + '>壳 - 薄板 (Kirchhoff)</option>' +
          '<option value="stress"' + (ea.kind === "stress" ? " selected" : "") + '>平面应力</option>' +
          '<option value="strain"' + (ea.kind === "strain" ? " selected" : "") + '>平面应变</option>' +
        '</select></label>' +
      '</div>');
      h.push('<div class="mui-form-acts">' +
        '<button type="button" class="ibtn pri" id="mui-af-save">保存</button>' +
        '<button type="button" class="ibtn ghost" id="mui-af-cancel">取消</button>' +
      '</div></div>');
    }
    h.push('</div></div>');

    host.innerHTML = h.join("");
    bindDefineEvents(host);
  }

  function bindDefineEvents(host) {
    var D = B.D;
    if ($("mui-add-mat")) { $("mui-add-mat").onclick = function () { ui.defEditMat = "__new__"; renderDefineTab(); }; }
    if ($("mui-add-sec")) { $("mui-add-sec").onclick = function () { ui.defEditSec = "__new__"; renderDefineTab(); }; }
    if ($("mui-add-area")) { $("mui-add-area").onclick = function () { ui.defEditArea = "__new__"; renderDefineTab(); }; }

    host.querySelectorAll(".mui-mat-edit").forEach(function (b) {
      b.onclick = function (e) { e.stopPropagation(); ui.defEditMat = b.getAttribute("data-id"); renderDefineTab(); };
    });
    host.querySelectorAll(".mui-mat-del").forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        var id = b.getAttribute("data-id");
        D.matLib = D.matLib.filter(function (x) { return x.id !== id; });
        if (ui.defEditMat === id) { ui.defEditMat = null; }
        renderAll();
      };
    });
    if ($("mui-mf-cancel")) { $("mui-mf-cancel").onclick = function () { ui.defEditMat = null; renderDefineTab(); }; }
    function refreshMatFormPreview() {
      var prevEl = $("mui-mf-preview");
      if (!prevEl) { return; }
      var isC = $("mui-mf-conc") && $("mui-mf-conc").value === "1";
      if ($("mui-mf-conc-str")) { $("mui-mf-conc-str").classList.toggle("hidden", !isC); }
      if ($("mui-mf-steel-str")) { $("mui-mf-steel-str").classList.toggle("hidden", isC); }
      var fcV = $("mui-mf-fc") ? parseFloat($("mui-mf-fc").value) : NaN;
      var ftV = $("mui-mf-ft") ? parseFloat($("mui-mf-ft").value) : NaN;
      var fV = $("mui-mf-f") ? parseFloat($("mui-mf-f").value) : NaN;
      var ev = $("mui-mf-E") ? parseFloat($("mui-mf-E").value) : NaN;
      var mock = {
        name: ($("mui-mf-name") ? $("mui-mf-name").value : "").trim() || "C30",
        isConc: isC,
        E: isFinite(ev) && ev > 0 ? ev : undefined,
        fc: isFinite(fcV) && fcV > 0 ? fcV : undefined,
        ft: isFinite(ftV) && ftV > 0 ? ftV : undefined,
        f: isFinite(fV) && fV > 0 ? fV : undefined
      };
      prevEl.textContent = matDesignPreview(mock);
    }
    if ($("mui-mf-name")) {
      $("mui-mf-name").oninput = function () {
        var nm = ($("mui-mf-name").value || "").trim().toUpperCase();
        var fd = global.FrameDesign;
        if (ui.defEditMat === "__new__" && fd) {
          if (/^C\d{2}$/.test(nm)) {
            var ccAuto = fd.concOf(nm);
            if ($("mui-mf-conc")) { $("mui-mf-conc").value = "1"; }
            if ($("mui-mf-E")) { $("mui-mf-E").value = ccAuto.Ec * 1000; }
            if ($("mui-mf-nu")) { $("mui-mf-nu").value = 0.20; }
          } else if (/^Q\d{3}$/.test(nm)) {
            if ($("mui-mf-conc")) { $("mui-mf-conc").value = "0"; }
            if ($("mui-mf-E")) { $("mui-mf-E").value = 2.06e8; }
            if ($("mui-mf-nu")) { $("mui-mf-nu").value = 0.30; }
          }
        }
        refreshMatFormPreview();
      };
    }
    ["mui-mf-conc", "mui-mf-fc", "mui-mf-ft", "mui-mf-f", "mui-mf-E"].forEach(function (id) {
      if ($(id)) { $(id).oninput = refreshMatFormPreview; $(id).onchange = refreshMatFormPreview; }
    });
    if ($("mui-mf-save")) {
      $("mui-mf-save").onclick = function () {
        var name = ($("mui-mf-name").value || "").trim() || "MAT";
        var E = Math.max(1, numVal($("mui-mf-E").value, 3e7));
        var nu = Math.max(0, Math.min(0.49, numVal($("mui-mf-nu").value, 0.2)));
        var isConc = $("mui-mf-conc").value === "1";
        var fcRaw = $("mui-mf-fc") ? parseFloat($("mui-mf-fc").value) : NaN;
        var ftRaw = $("mui-mf-ft") ? parseFloat($("mui-mf-ft").value) : NaN;
        var fRaw = $("mui-mf-f") ? parseFloat($("mui-mf-f").value) : NaN;
        var fcVal = (isConc && isFinite(fcRaw) && fcRaw > 0) ? fcRaw : undefined;
        var ftVal = (isConc && isFinite(ftRaw) && ftRaw > 0) ? ftRaw : undefined;
        var fVal = (!isConc && isFinite(fRaw) && fRaw > 0) ? fRaw : undefined;
        if (ui.defEditMat === "__new__") {
          var nid = name.replace(/\s+/g, "_");
          if (findMat(nid)) { nid += "_" + (D.matLib.length + 1); }
          var newMat = { id: nid, name: name, E: E, nu: nu, isConc: isConc, rebar: isConc ? "HRB400" : "" };
          if (fcVal !== undefined) { newMat.fc = fcVal; }
          if (ftVal !== undefined) { newMat.ft = ftVal; }
          if (fVal !== undefined) { newMat.f = fVal; }
          D.matLib.push(newMat);
        } else {
          var item = findMat(ui.defEditMat);
          if (item) {
            item.name = name; item.E = E; item.nu = nu; item.isConc = isConc;
            if (fcVal !== undefined) { item.fc = fcVal; } else { delete item.fc; }
            if (ftVal !== undefined) { item.ft = ftVal; } else { delete item.ft; }
            if (fVal !== undefined) { item.f = fVal; } else { delete item.f; }
            // 联动更新已引用该材料的杆件与面
            var maps = B.getMaps();
            Object.keys(maps.memMat).forEach(function (k) {
              if (matchMatIdForObj(maps.memMat[k]) === item.id) {
                maps.memMat[k] = makeMatPayload(item);
                delete maps.memStiff[k];
              }
            });
            Object.keys(maps.areaMat).forEach(function (k) {
              if (matchMatIdForObj(maps.areaMat[k]) === item.id) {
                maps.areaMat[k] = makeMatPayload(item);
              }
            });
            B.rebuild();
          }
        }
        ensureLibraries();
        ui.defEditMat = null;
        renderAll();
      };
    }

    host.querySelectorAll(".mui-sec-edit").forEach(function (b) {
      b.onclick = function (e) { e.stopPropagation(); ui.defEditSec = b.getAttribute("data-id"); renderDefineTab(); };
    });
    host.querySelectorAll(".mui-sec-del").forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        var id = b.getAttribute("data-id");
        D.secLib = D.secLib.filter(function (x) { return x.id !== id; });
        if (ui.defEditSec === id) { ui.defEditSec = null; }
        renderAll();
      };
    });
    if ($("mui-sf-type")) {
      $("mui-sf-type").onchange = function () {
        var t = $("mui-sf-type").value;
        $("mui-sf-rect").classList.toggle("hidden", t !== "rect");
        $("mui-sf-circle").classList.toggle("hidden", t !== "circle");
        $("mui-sf-I").classList.toggle("hidden", t !== "I" && t !== "box");
        if ($("mui-sf-pipe")) { $("mui-sf-pipe").classList.toggle("hidden", t !== "pipe"); }
      };
    }
    if ($("mui-sf-cancel")) { $("mui-sf-cancel").onclick = function () { ui.defEditSec = null; renderDefineTab(); }; }
    if ($("mui-sf-save")) {
      $("mui-sf-save").onclick = function () {
        var t = $("mui-sf-type").value;
        var spec = { type: t };
        if (t === "rect") {
          spec.b = Math.max(0.01, numVal($("mui-sf-b").value, 0.3));
          spec.h = Math.max(0.01, numVal($("mui-sf-h").value, 0.5));
        } else if (t === "circle") {
          spec.d = Math.max(0.01, numVal($("mui-sf-d").value, 0.4));
        } else if (t === "pipe") {
          spec.d = Math.max(0.02, numVal($("mui-sf-pd").value, 0.299));
          spec.t = Math.max(0.002, Math.min(spec.d * 0.45, numVal($("mui-sf-pt").value, 0.010)));
        } else {
          spec.h = Math.max(0.02, numVal($("mui-sf-Ih").value, t === "box" ? 0.3 : 0.4));
          spec.b = Math.max(0.02, numVal($("mui-sf-Ib").value, t === "box" ? 0.3 : 0.2));
          spec.tw = Math.max(0.002, numVal($("mui-sf-Itw").value, 0.010));
          spec.tf = Math.max(0.002, numVal($("mui-sf-Itf").value, t === "box" ? spec.tw : 0.012));
        }
        var name = ($("mui-sf-name").value || "").trim() || secDesc(spec);
        if (ui.defEditSec === "__new__") {
          var sid = "SEC_" + (D.secLib.length + 1) + "_" + Math.floor(Math.random() * 900 + 100);
          D.secLib.push(Object.assign({ id: sid, name: name }, spec));
        } else {
          var item = findSec(ui.defEditSec);
          if (item) {
            item.name = name; item.type = spec.type;
            item.b = spec.b; item.h = spec.h; item.d = spec.d; item.tw = spec.tw; item.tf = spec.tf; item.t = spec.t;
            // 联动更新已引用该截面的所有杆件
            var maps = B.getMaps();
            Object.keys(maps.memSec).forEach(function (k) {
              if (maps.memSec[k] && maps.memSec[k].libId === item.id) {
                maps.memSec[k] = makeMemSecPayload(item);
                delete maps.memStiff[k];
              }
            });
            B.rebuild();
          }
        }
        ui.defEditSec = null;
        renderAll();
      };
    }

    host.querySelectorAll(".mui-asec-edit").forEach(function (b) {
      b.onclick = function (e) { e.stopPropagation(); ui.defEditArea = b.getAttribute("data-id"); renderDefineTab(); };
    });
    host.querySelectorAll(".mui-asec-del").forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        var id = b.getAttribute("data-id");
        D.areaLib = D.areaLib.filter(function (x) { return x.id !== id; });
        if (ui.defEditArea === id) { ui.defEditArea = null; }
        renderAll();
      };
    });
    if ($("mui-af-cancel")) { $("mui-af-cancel").onclick = function () { ui.defEditArea = null; renderDefineTab(); }; }
    if ($("mui-af-save")) {
      $("mui-af-save").onclick = function () {
        var t = Math.max(0.01, numVal($("mui-af-t").value, 0.15));
        var kind = $("mui-af-kind").value || "shell-thick";
        var prefix = kind.indexOf("shell") === 0 ? "S" : "P";
        var name = ($("mui-af-name").value || "").trim() || (prefix + Math.round(t * 1000));
        if (ui.defEditArea === "__new__") {
          var aid = "ASEC_" + (D.areaLib.length + 1) + "_" + Math.floor(Math.random() * 900 + 100);
          D.areaLib.push({ id: aid, name: name, kind: kind, t: t });
        } else {
          var item = findAreaSec(ui.defEditArea);
          if (item) {
            item.name = name; item.kind = kind; item.t = t;
            var maps = B.getMaps();
            Object.keys(maps.areaSec).forEach(function (k) {
              if (maps.areaSec[k] && maps.areaSec[k].libId === item.id) {
                maps.areaSec[k] = { t: item.t, kind: item.kind, libId: item.id };
              }
            });
            B.rebuild();
          }
        }
        ui.defEditArea = null;
        renderAll();
      };
    }
  }

  /* ==================== 2. 「属性」子面板（上下文驱动） ==================== */
  function bcPresetOptionsHTML(curKey) {
    var opts = [
      ["free", "自由（无约束）"],
      ["fixed", "2D 固结 (Ux,Uz,Ry)"],
      ["fixed3d", "3D 全固结 (6DOF)"],
      ["pin", "2D 铰支 (Ux,Uz)"],
      ["pin3d", "3D 铰支 (Ux,Uy,Uz)"],
      ["rollerZ", "竖向滚轴 (Uz)"],
      ["rollerX", "水平滚轴 (Ux)"],
      ["custom", "自定义 6DOF"]
    ];
    return opts.map(function (o) {
      return '<option value="' + o[0] + '"' + (curKey === o[0] ? " selected" : "") + '>' + o[1] + '</option>';
    }).join("");
  }

  /* -------------------- 共享节点边界条件卡片（自由模式 & YJK 全楼3D 共用） -------------------- */
  function renderNodeBcCardHTML(prefix, bc, opts) {
    opts = opts || {};
    var b = bc || {};
    var bcKeySel = (B && B.bcKeyOf) ? B.bcKeyOf(b) : "free";
    var title = opts.title || "边界条件 (支座约束)";
    var applyText = opts.applyText || "应用";
    var acts = '';
    if (opts.resetText) {
      acts += '<button type="button" class="ibtn" id="' + esc(prefix) + '-bcreset" style="margin-right:4px">' + esc(opts.resetText) + '</button>';
    }
    acts += '<button type="button" class="ibtn pri" id="' + esc(prefix) + '-bcapply">' + esc(applyText) + '</button>';
    var html = '<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">' + esc(title) + '</span>' +
      '<span class="sec-acts">' + acts + '</span></div>' +
      '<div class="sec-body">';
    if (opts.noteHtml) {
      html += '<div style="font-size:10.5px;color:var(--tx-3);margin-bottom:5px">' + opts.noteHtml + '</div>';
    }
    html += '<select id="' + esc(prefix) + '-bc" style="width:100%;margin-bottom:6px">' + bcPresetOptionsHTML(bcKeySel) + '</select>' +
      '<div class="bc-dof-grid">' +
        ["ux", "uy", "uz", "rx", "ry", "rz"].map(function (k) {
          return '<label class="chk"><input type="checkbox" class="' + esc(prefix) + '-dof" data-dof="' + k + '"' + (b[k] ? " checked" : "") + ' /> ' + k.toUpperCase() + '</label>';
        }).join("") +
      '</div></div></div>';
    return html;
  }

  function bindNodeBcCardEvents(prefix, container, opts) {
    opts = opts || {};
    var rootEl = container || document;
    var selEl = rootEl.querySelector("#" + prefix + "-bc") || $(prefix + "-bc");
    var dofs = rootEl.querySelectorAll("." + prefix + "-dof");
    var applyEl = rootEl.querySelector("#" + prefix + "-bcapply") || $(prefix + "-bcapply");
    var resetEl = rootEl.querySelector("#" + prefix + "-bcreset") || $(prefix + "-bcreset");
    function readDofs() {
      var bc = { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false };
      dofs.forEach(function (cb) { bc[cb.getAttribute("data-dof")] = !!cb.checked; });
      return bc;
    }
    if (selEl) {
      selEl.onchange = function () {
        var p = B && B.BC_PRESETS && B.BC_PRESETS[this.value];
        if (p) {
          dofs.forEach(function (cb) { cb.checked = !!p[cb.getAttribute("data-dof")]; });
        }
      };
    }
    dofs.forEach(function (cb) {
      cb.onchange = function () {
        if (selEl && B && B.bcKeyOf) { selEl.value = B.bcKeyOf(readDofs()); }
      };
    });
    if (applyEl && opts.onApply) {
      applyEl.onclick = function () { opts.onApply(readDofs()); };
    }
    if (resetEl && opts.onReset) {
      resetEl.onclick = function () { opts.onReset(); };
    }
  }

  function matOptionsHTML(selId, allowMixed) {
    ensureLibraries();
    var h = [];
    if (allowMixed) { h.push('<option value="__mixed__"' + (selId === "__mixed__" ? " selected" : "") + '>&lt;多种材料&gt;</option>'); }
    if (!selId && !allowMixed) { h.push('<option value="" selected>— 选择材料 —</option>'); }
    B.D.matLib.forEach(function (m) {
      h.push('<option value="' + esc(m.id) + '"' + (selId === m.id ? " selected" : "") + '>' + esc(m.name) + ' (' + (m.E / 1e6).toFixed(1) + 'G)</option>');
    });
    return h.join("");
  }

  function secOptionsHTML(selId, allowMixed) {
    ensureLibraries();
    var h = [];
    if (allowMixed) { h.push('<option value="__mixed__"' + (selId === "__mixed__" ? " selected" : "") + '>&lt;多种截面&gt;</option>'); }
    if (!selId && !allowMixed) { h.push('<option value="" selected>— 自定义/选择截面 —</option>'); }
    B.D.secLib.forEach(function (s) {
      h.push('<option value="' + esc(s.id) + '"' + (selId === s.id ? " selected" : "") + '>' + esc(s.name) + ' · ' + esc(secDesc(s)) + '</option>');
    });
    return h.join("");
  }

  function areaSecOptionsHTML(selId, allowMixed) {
    ensureLibraries();
    var h = [];
    if (allowMixed) { h.push('<option value="__mixed__"' + (selId === "__mixed__" ? " selected" : "") + '>&lt;多种面截面&gt;</option>'); }
    if (!selId && !allowMixed) { h.push('<option value="" selected>— 自定义厚度 —</option>'); }
    B.D.areaLib.forEach(function (a) {
      h.push('<option value="' + esc(a.id) + '"' + (selId === a.id ? " selected" : "") + '>' + esc(a.name) + '</option>');
    });
    return h.join("");
  }


  /* -------------------- 紧凑内联截面参数表（模型模式 & YJK 模式共用） -------------------- */
  function normalizeSecObj(secObj) {
    var s = secObj || {};
    var type = (s.type === "I" || s.type === "circle" || s.type === "box" || s.type === "pipe") ? s.type : "rect";
    return {
      type: type,
      b: numVal(s.b, type === "I" ? 0.20 : 0.30),
      h: numVal(s.h, type === "I" ? 0.40 : (type === "box" ? 0.30 : 0.50)),
      d: numVal(s.d, type === "pipe" ? 0.299 : 0.40),
      tw: numVal(s.tw, 0.010),
      tf: numVal(s.tf, type === "box" ? numVal(s.tw, 0.010) : 0.012),
      t: numVal(s.t, 0.010)
    };
  }

  function renderCompactSecHTML(prefix, secObj, opts) {
    opts = opts || {};
    ensureLibraries();
    var s = normalizeSecObj(secObj);
    var libId = opts.libId != null ? opts.libId : matchSecIdForObj(secObj);
    var isMixed = !!opts.isMixed;
    var showSaveBtn = opts.showSaveBtn !== false;
    var secSelOpts = '';
    if (isMixed) { secSelOpts += '<option value="__mixed__" selected>&lt;多种&gt;</option>'; }
    secSelOpts += '<option value="__custom__"' + (!isMixed && !libId ? ' selected' : '') + '>(零星修改 / 自定义)</option>';
    B.D.secLib.forEach(function (item) {
      secSelOpts += '<option value="' + esc(item.id) + '"' + (!isMixed && libId === item.id ? ' selected' : '') + '>' + esc(item.name) + ' · ' + esc(secDesc(item)) + '</option>';
    });
    var h = [];
    h.push('<div class="mui-sec-wrap" data-sec-prefix="' + esc(prefix) + '">');
    h.push('<label class="mui-row-lab">' + esc(opts.label || "截面") + '<select id="' + esc(prefix) + '-sec">' + secSelOpts + '</select></label>');
    h.push('<div class="mui-sec-inline">');
    h.push('<div class="mui-sec-head">' +
      '<select id="' + esc(prefix) + '-stype" class="mui-sec-type">' +
        '<option value="rect"' + (s.type === "rect" ? ' selected' : '') + '>矩形 b×h</option>' +
        '<option value="I"' + (s.type === "I" ? ' selected' : '') + '>工字 H</option>' +
        '<option value="box"' + (s.type === "box" ? ' selected' : '') + '>矩形钢管 □</option>' +
        '<option value="pipe"' + (s.type === "pipe" ? ' selected' : '') + '>圆钢管 Ø×t</option>' +
        '<option value="circle"' + (s.type === "circle" ? ' selected' : '') + '>实心圆 Ø</option>' +
      '</select>' +
      (showSaveBtn ? '<button type="button" class="mui-sec-savebtn" id="' + esc(prefix) + '-ssave" title="将当前参数保存到「定义」截面库">＋存库</button>' : '') +
    '</div>');
    h.push('<div class="mui-sec-dims" id="' + esc(prefix) + '-dims-rect"' + (s.type !== "rect" ? ' style="display:none"' : '') + '>' +
      '<label>b(m)<input type="number" step="0.05" min="0.02" id="' + esc(prefix) + '-sb" value="' + s.b + '" /></label>' +
      '<label>h(m)<input type="number" step="0.05" min="0.02" id="' + esc(prefix) + '-sh" value="' + s.h + '" /></label>' +
    '</div>');
    h.push('<div class="mui-sec-dims mui-sec-dims1" id="' + esc(prefix) + '-dims-circle"' + (s.type !== "circle" ? ' style="display:none"' : '') + '>' +
      '<label>直径 d(m)<input type="number" step="0.05" min="0.02" id="' + esc(prefix) + '-sd" value="' + s.d + '" /></label>' +
    '</div>');
    h.push('<div class="mui-sec-dims mui-sec-dims4" id="' + esc(prefix) + '-dims-I"' + (s.type !== "I" && s.type !== "box" ? ' style="display:none"' : '') + '>' +
      '<label>h(m)<input type="number" step="0.05" min="0.05" id="' + esc(prefix) + '-sIh" value="' + s.h + '" /></label>' +
      '<label>b(m)<input type="number" step="0.02" min="0.03" id="' + esc(prefix) + '-sIb" value="' + s.b + '" /></label>' +
      '<label>tw<input type="number" step="0.002" min="0.002" id="' + esc(prefix) + '-sItw" value="' + s.tw + '" /></label>' +
      '<label>tf<input type="number" step="0.002" min="0.002" id="' + esc(prefix) + '-sItf" value="' + s.tf + '" /></label>' +
    '</div>');
    h.push('<div class="mui-sec-dims" id="' + esc(prefix) + '-dims-pipe"' + (s.type !== "pipe" ? ' style="display:none"' : '') + '>' +
      '<label>D(m)<input type="number" step="0.02" min="0.03" id="' + esc(prefix) + '-spd" value="' + s.d + '" /></label>' +
      '<label>t(m)<input type="number" step="0.002" min="0.002" id="' + esc(prefix) + '-spt" value="' + s.t + '" /></label>' +
    '</div>');
    h.push('</div></div>');
    return h.join("");
  }

  function readCompactSec(prefix) {
    var selEl = $(prefix + "-sec");
    var tEl = $(prefix + "-stype");
    if (!tEl) { return null; }
    var type = tEl.value || "rect";
    var sec = { type: type };
    if (type === "rect") {
      sec.b = Math.max(0.02, numVal($(prefix + "-sb") && $(prefix + "-sb").value, 0.3));
      sec.h = Math.max(0.02, numVal($(prefix + "-sh") && $(prefix + "-sh").value, 0.5));
    } else if (type === "circle") {
      sec.d = Math.max(0.02, numVal($(prefix + "-sd") && $(prefix + "-sd").value, 0.4));
    } else if (type === "pipe") {
      sec.d = Math.max(0.03, numVal($(prefix + "-spd") && $(prefix + "-spd").value, 0.299));
      sec.t = Math.max(0.002, Math.min(sec.d * 0.45, numVal($(prefix + "-spt") && $(prefix + "-spt").value, 0.010)));
    } else {
      sec.h = Math.max(0.05, numVal($(prefix + "-sIh") && $(prefix + "-sIh").value, type === "box" ? 0.3 : 0.4));
      sec.b = Math.max(0.03, numVal($(prefix + "-sIb") && $(prefix + "-sIb").value, type === "box" ? 0.3 : 0.2));
      sec.tw = Math.max(0.002, numVal($(prefix + "-sItw") && $(prefix + "-sItw").value, 0.010));
      sec.tf = Math.max(0.002, numVal($(prefix + "-sItf") && $(prefix + "-sItf").value, type === "box" ? sec.tw : 0.012));
    }
    var sv = selEl ? selEl.value : "";
    if (sv && sv !== "__custom__" && sv !== "__mixed__") {
      var found = findSec(sv);
      if (found && matchSecIdForObj(sec) === found.id) { sec.libId = found.id; }
    }
    return sec;
  }

  function fillCompactSecInputs(prefix, secObj) {
    var s = normalizeSecObj(secObj);
    if ($(prefix + "-stype")) { $(prefix + "-stype").value = s.type; }
    if ($(prefix + "-dims-rect")) { $(prefix + "-dims-rect").style.display = s.type === "rect" ? "" : "none"; }
    if ($(prefix + "-dims-circle")) { $(prefix + "-dims-circle").style.display = s.type === "circle" ? "" : "none"; }
    if ($(prefix + "-dims-I")) { $(prefix + "-dims-I").style.display = (s.type === "I" || s.type === "box") ? "" : "none"; }
    if ($(prefix + "-dims-pipe")) { $(prefix + "-dims-pipe").style.display = s.type === "pipe" ? "" : "none"; }
    if ($(prefix + "-sb")) { $(prefix + "-sb").value = s.b; }
    if ($(prefix + "-sh")) { $(prefix + "-sh").value = s.h; }
    if ($(prefix + "-sd")) { $(prefix + "-sd").value = s.d; }
    if ($(prefix + "-sIh")) { $(prefix + "-sIh").value = s.h; }
    if ($(prefix + "-sIb")) { $(prefix + "-sIb").value = s.b; }
    if ($(prefix + "-sItw")) { $(prefix + "-sItw").value = s.tw; }
    if ($(prefix + "-sItf")) { $(prefix + "-sItf").value = s.tf; }
    if ($(prefix + "-spd")) { $(prefix + "-spd").value = s.d; }
    if ($(prefix + "-spt")) { $(prefix + "-spt").value = s.t; }
  }

  function bindCompactSecEvents(prefix, opts) {
    opts = opts || {};
    var selEl = $(prefix + "-sec");
    var tEl = $(prefix + "-stype");
    var saveBtn = $(prefix + "-ssave");

    function fireChange(fromLibId) {
      var sec = readCompactSec(prefix);
      if (opts.onChange && sec) { opts.onChange(sec, fromLibId || sec.libId || null); }
    }

    if (selEl) {
      selEl.addEventListener("change", function () {
        var v = this.value;
        if (v && v !== "__custom__" && v !== "__mixed__") {
          var s = findSec(v);
          if (s) {
            fillCompactSecInputs(prefix, s);
            fireChange(s.id);
          }
        }
      });
    }
    if (tEl) {
      tEl.addEventListener("change", function () {
        var tp = this.value;
        if ($(prefix + "-dims-rect")) { $(prefix + "-dims-rect").style.display = tp === "rect" ? "" : "none"; }
        if ($(prefix + "-dims-circle")) { $(prefix + "-dims-circle").style.display = tp === "circle" ? "" : "none"; }
        if ($(prefix + "-dims-I")) { $(prefix + "-dims-I").style.display = (tp === "I" || tp === "box") ? "" : "none"; }
        if ($(prefix + "-dims-pipe")) { $(prefix + "-dims-pipe").style.display = tp === "pipe" ? "" : "none"; }
        var sec = readCompactSec(prefix);
        var mid = matchSecIdForObj(sec);
        if (selEl) { selEl.value = mid || "__custom__"; }
        fireChange(mid || null);
      });
    }
    ["-sb", "-sh", "-sd", "-sIh", "-sIb", "-sItw", "-sItf", "-spd", "-spt"].forEach(function (suf) {
      var el = $(prefix + suf);
      if (el) {
        el.addEventListener("change", function () {
          var sec = readCompactSec(prefix);
          var mid = matchSecIdForObj(sec);
          if (selEl) { selEl.value = mid || "__custom__"; }
          fireChange(mid || null);
        });
      }
    });
    if (saveBtn) {
      saveBtn.addEventListener("click", function () {
        var sec = readCompactSec(prefix);
        if (!sec) { return; }
        var id = ensureSecInLib({
          name: secDesc(sec),
          type: sec.type,
          b: sec.b, h: sec.h, d: sec.d, tw: sec.tw, tf: sec.tf, t: sec.t
        });
        if (selEl) {
          var optsHtml = '<option value="__custom__">(零星修改 / 自定义)</option>';
          B.D.secLib.forEach(function (item) {
            optsHtml += '<option value="' + esc(item.id) + '"' + (item.id === id ? ' selected' : '') + '>' + esc(item.name) + ' · ' + esc(secDesc(item)) + '</option>';
          });
          selEl.innerHTML = optsHtml;
          selEl.value = id;
        }
        renderDefineTab();
        fireChange(id);
        if (opts.onSavedToLib) { opts.onSavedToLib(id, findSec(id)); }
      });
    }
  }

  function renderPropTab() {
    var host = $("host-model-prop");
    if (!host || !B) { return; }
    ensureLibraries();
    var D = B.D;
    var mode = D.mode || "select";
    var cd = D.createDefaults;
    var h = [];

    // ===== 分支 A：新建模式（点选顶栏 节点 / 杆件 / 平面 / 壳 / 导荷板 时） =====
    if (mode === "node" || mode === "member" || mode === "plane" || mode === "shell" || mode === "slab" || mode === "slabSelect") {
      var modeNames = { node: "新建节点", member: "新建杆件", plane: "新建平面", shell: "新建壳单元", slab: "手动布板", slabSelect: "选择生板" };
      h.push('<div class="mui-ctx-banner create"><span>✦ ' + modeNames[mode] + ' · 默认属性</span>' +
        '<button type="button" class="ibtn ghost" id="mui-exit-create" title="返回选择模式">完成</button></div>');

      if (mode === "node") {
        var bcKey = B.bcKeyOf(cd.nodeBc);
        h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">快速坐标输入 (m)</span>' +
          '<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-cn-add">＋ 添加节点</button></span></div>' +
          '<div class="sec-body"><div class="pp-grid3">' +
            '<label>X<input type="number" id="mui-cn-x" step="0.5" value="0" /></label>' +
            '<label>Y<input type="number" id="mui-cn-y" step="0.5" value="0" /></label>' +
            '<label>Z<input type="number" id="mui-cn-z" step="0.5" value="0" /></label>' +
          '</div><div class="mui-hint">也可直接在画布左键点击放置节点。</div></div></div>');
        h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">新建节点默认边界条件</span></div>' +
          '<div class="sec-body">' +
            '<select id="mui-cn-bc" style="width:100%;margin-bottom:6px">' + bcPresetOptionsHTML(bcKey) + '</select>' +
            '<div class="bc-dof-grid">' +
              ["ux", "uy", "uz", "rx", "ry", "rz"].map(function (k) {
                return '<label class="chk"><input type="checkbox" class="mui-cn-dof" data-dof="' + k + '"' + (cd.nodeBc[k] ? " checked" : "") + ' /> ' + k.toUpperCase() + '</label>';
              }).join("") +
            '</div>' +
          '</div></div>');
      } else if (mode === "member") {
        var cmSecCur = (cd.memSecId === "__custom__" && cd.memSecCustom) ? cd.memSecCustom : (findSec(cd.memSecId) || B.D.secLib[0]);
        h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">截面与材料（新画杆件生效）</span></div>' +
          '<div class="sec-body">' +
            renderCompactSecHTML("mui-cm", cmSecCur, { libId: cd.memSecId === "__custom__" ? "" : cd.memSecId }) +
            '<label class="mui-row-lab" style="margin-top:4px">材料<select id="mui-cm-mat">' + matOptionsHTML(cd.memMatId, false) + '</select></label>' +
          '</div></div>');
        h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">杆端释放与偏心</span></div>' +
          '<div class="sec-body">' +
            '<div class="pp-grid2" style="margin-bottom:5px">' +
              '<label class="chk"><input type="checkbox" id="mui-cm-rs"' + (cd.memRelStart ? " checked" : "") + ' /> A端铰接</label>' +
              '<label class="chk"><input type="checkbox" id="mui-cm-re"' + (cd.memRelEnd ? " checked" : "") + ' /> B端铰接</label>' +
            '</div>' +
            '<div class="pp-grid3">' +
              '<label>ex(m)<input type="number" id="mui-cm-ex" step="0.05" value="' + (cd.memEcc.ax || 0) + '" /></label>' +
              '<label>ey(m)<input type="number" id="mui-cm-ey" step="0.05" value="' + (cd.memEcc.ay || 0) + '" /></label>' +
              '<label>ez(m)<input type="number" id="mui-cm-ez" step="0.05" value="' + (cd.memEcc.az || 0) + '" /></label>' +
            '</div>' +
          '</div></div>');
        h.push('<details class="mui-adv"><summary>细分设置（可选）</summary>' +
          '<div class="mui-adv-body"><label class="mui-row-lab">默认分段数 n (0=沿用全局)<input type="number" id="mui-cm-divn" min="0" max="50" value="' + (cd.memDivN || 0) + '" /></label></div></details>');
      } else if (mode === "slab" || mode === "slabSelect") {
        var autoSwF = !!(B.D && B.D.autoSlabSelfWeight !== false);
        h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">导荷板默认属性（45° 导荷至梁）</span></div>' +
          '<div class="sec-body">' +
            '<div class="pp-grid2">' +
              '<label>板厚 t (m)<input type="number" id="mui-cs-t" step="0.01" min="0.06" max="0.8" value="' + (cd.slabT != null ? cd.slabT : 0.12) + '" /></label>' +
              '<label>导荷模式<select id="mui-cs-mode">' +
                '<option value="twoWay"' + ((cd.slabLoadMode || "twoWay") === "twoWay" ? " selected" : "") + '>双向导荷 (45°)</option>' +
                '<option value="oneWayX"' + (cd.slabLoadMode === "oneWayX" ? " selected" : "") + '>单向导荷 (沿X跨)</option>' +
                '<option value="oneWayY"' + (cd.slabLoadMode === "oneWayY" ? " selected" : "") + '>单向导荷 (沿Y跨)</option>' +
              '</select></label>' +
            '</div>' +
            '<label class="mui-row-lab" style="margin-top:4px">材料<select id="mui-ca-mat">' + matOptionsHTML(cd.areaMatId, false) + '</select></label>' +
            '<div class="pp-grid2" style="margin-top:4px">' +
              '<label>' + (autoSwF ? '附加恒 D(kN/m²)' : '总恒载 D(kN/m²)') + '<input type="number" id="mui-cs-d" step="0.5" value="' + (cd.slabD != null ? cd.slabD : -2.0) + '" /></label>' +
              '<label>活载 L(kN/m²)<input type="number" id="mui-cs-l" step="0.5" value="' + (cd.slabL != null ? cd.slabL : -2.0) + '" /></label>' +
            '</div>' +
            '<div class="mui-hint">' + (mode === "slabSelect"
              ? '在画布点击闭合水平梁格内部生成单块板，或拉框自动查找封闭区域生板（已有板不覆盖）；悬停顶栏「▣ 板」可切换「手动布板」或「全楼重新生板」。'
              : '在画布依次点击 3~4 个节点，右键完成；悬停顶栏「▣ 板」可切换「选择生板」或「全楼重新生板」。') + '</div>' +
          '</div></div>');
      } else {
        h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">面 / 壳默认属性</span></div>' +
          '<div class="sec-body">' +
            '<label class="mui-row-lab">面截面<select id="mui-ca-sec">' + areaSecOptionsHTML(cd.areaSecId, false) + '</select></label>' +
            '<label class="mui-row-lab">材料<select id="mui-ca-mat">' + matOptionsHTML(cd.areaMatId, false) + '</select></label>' +
            '<label class="mui-row-lab">局部网格最大尺寸 (m, 0=全局)<input type="number" id="mui-ca-hmax" min="0" max="20" step="0.1" value="' + (cd.areaHmax || 0) + '" /></label>' +
            '<div class="mui-hint">在画布依次点击 3~4 个节点，右键完成生成。</div>' +
          '</div></div>');
      }

      host.innerHTML = h.join("");
      bindCreatePropEvents();
      return;
    }

    // ===== 分支 B：选择模式（随选中对象动态呈现对应属性） =====
    var sel = B.getSelection();
    var nIds = Object.keys(sel.nodes).map(Number);
    var mIds = Object.keys(sel.members).map(Number);
    var aIds = Object.keys(sel.areas).map(Number);
    var total = nIds.length + mIds.length + aIds.length;

    if (total === 0) {
      var stats = B.getModelStats();
      h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">属性检查器</span></div>' +
        '<div class="sec-body">' +
          '<div class="mui-empty-box">' +
            '<div style="font-weight:600;color:var(--tx-1);margin-bottom:4px">未选中任何对象</div>' +
            '<div>• 在画布点选或框选 <b>节点 / 杆件 / 面</b> 查看并修改属性</div>' +
            '<div>• 点击顶栏 <b>节点 / 杆件 / 平面 / 壳</b> 设置新建默认参数</div>' +
            '<div class="mui-stat-bar">当前模型：<b>' + stats.n + '</b> 节点 · <b>' + stats.m + '</b> 杆件 · <b>' + stats.a + '</b> 面</div>' +
          '</div>' +
        '</div></div>');
      host.innerHTML = h.join("");
      return;
    }

    // 决定当前展示的对象类型（混合选择时提供切换胶囊）
    var typesPresent = [];
    if (nIds.length) { typesPresent.push({ k: "node", label: "节点 " + nIds.length }); }
    if (mIds.length) { typesPresent.push({ k: "member", label: "杆件 " + mIds.length }); }
    if (aIds.length) { typesPresent.push({ k: "area", label: "面 " + aIds.length }); }

    var activeType = ui.ctxFocus;
    if (!typesPresent.some(function (t) { return t.k === activeType; })) {
      // 优先展示杆件 > 面 > 节点（更符合框选后改构件属性的直觉）
      activeType = mIds.length ? "member" : (aIds.length ? "area" : "node");
      ui.ctxFocus = activeType;
    }

    if (typesPresent.length > 1) {
      h.push('<div class="mui-pill-bar">');
      typesPresent.forEach(function (t) {
        h.push('<button type="button" class="mui-pill' + (activeType === t.k ? " active" : "") + '" data-ctxk="' + t.k + '">' + t.label + '</button>');
      });
      h.push('</div>');
    }

    var maps = B.getMaps();

    if (mIds.length > 0 && nIds.length > 0) {
      h.push('<div class="prop-sec" style="border-color:rgba(16,185,129,0.45);background:rgba(16,185,129,0.06)">' +
        '<div class="sec-body" style="padding:7px 8px">' +
          '<div style="font-size:11px;color:var(--tx-2);margin-bottom:5px">已同时选中 <b>' + mIds.length + '</b> 根杆件与 <b>' + nIds.length + '</b> 个节点</div>' +
          '<button type="button" class="ibtn pri" id="mui-ctx-split-by-nodes" style="width:100%">✂ 按已选节点打断杆件（保留截面与荷载）</button>' +
        '</div></div>');
    }

    if (activeType === "node") {
      var nObjs = nIds.map(function (id) { return B.nodeById(id); }).filter(Boolean);
      var n0 = nObjs[0] || B.nodeById(nIds[0]);
      var bc = (n0 && n0.bc) ? n0.bc : {};
      var bcKeySel = B.bcKeyOf(bc);
      var nxSame = nObjs.length <= 1 || nObjs.every(function (n) { return Math.abs(B.lenO(n.x) - B.lenO(n0.x)) < 1e-6; });
      var nySame = nObjs.length <= 1 || nObjs.every(function (n) { return Math.abs(B.lenO(B.nyo(n)) - B.lenO(B.nyo(n0))) < 1e-6; });
      var nzSame = nObjs.length <= 1 || nObjs.every(function (n) { return Math.abs(B.lenO(B.nv(n)) - B.lenO(B.nv(n0))) < 1e-6; });
      h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">节点坐标 (m)' + (nIds.length > 1 ? ' · ' + nIds.length + '个' : ' · N' + nIds[0]) + '</span>' +
        '<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-sn-coord">应用</button></span></div>' +
        '<div class="sec-body"><div class="pp-grid3">' +
          '<label>X<input type="number" id="mui-sn-x" step="0.1" value="' + (nxSame && n0 ? round3(B.lenO(n0.x)) : '') + '"' + (nxSame ? '' : ' placeholder="混合"') + ' /></label>' +
          '<label>Y<input type="number" id="mui-sn-y" step="0.1" value="' + (nySame && n0 ? round3(B.lenO(B.nyo(n0))) : '') + '"' + (nySame ? '' : ' placeholder="混合"') + ' /></label>' +
          '<label>Z<input type="number" id="mui-sn-z" step="0.1" value="' + (nzSame && n0 ? round3(B.lenO(B.nv(n0))) : '') + '"' + (nzSame ? '' : ' placeholder="混合"') + ' /></label>' +
        '</div>' + (nIds.length > 1 ? '<div style="font-size:10px;color:var(--tx-3);margin-top:3px">留空坐标轴保持各节点原值，仅修改填写的轴</div>' : '') + '</div></div>');

      h.push(renderNodeBcCardHTML("mui-sn", bc, { title: "边界条件 (支座约束)" }));
      h.push('<div style="margin-top:6px"><button type="button" class="ibtn" id="mui-sn-del" style="width:100%;color:#ef4444;border-color:rgba(239,68,68,0.35)">✕ 删除已选 ' + nIds.length + ' 个节点（含相连杆件）</button></div>');
    } else if (activeType === "member") {
      // 检查多选截面/材料是否一致
      var secIds = mIds.map(function (id) { return matchSecIdForObj(maps.memSec[id]); });
      var matIds = mIds.map(function (id) { return matchMatIdForObj(maps.memMat[id]); });
      var secVal = secIds.every(function (v) { return v === secIds[0]; }) ? secIds[0] : "__mixed__";
      var matVal = matIds.every(function (v) { return v === matIds[0]; }) ? matIds[0] : "__mixed__";
      var m0 = B.memberById(mIds[0]);
      function _rRel(id) {
        var r = maps.memReleases[id] || {};
        return { startM: !!(r.startM || r.start || r.releaseA), endM: !!(r.endM || r.end || r.releaseB) };
      }
      function _rEcc(id) {
        var e = maps.memEcc[id] || {};
        return {
          dxA: +(e.dxA != null ? e.dxA : e.ax) || 0,
          dyA: +(e.dyA != null ? e.dyA : e.ay) || 0,
          dzA: +(e.dzA != null ? e.dzA : e.az) || 0
        };
      }
      var rel0 = _rRel(mIds[0]);
      var ecc0 = _rEcc(mIds[0]);
      var rsSame = mIds.every(function (id) { return _rRel(id).startM === rel0.startM; });
      var reSame = mIds.every(function (id) { return _rRel(id).endM === rel0.endM; });
      var exSame = mIds.every(function (id) { return Math.abs(_rEcc(id).dxA - ecc0.dxA) < 1e-6; });
      var eySame = mIds.every(function (id) { return Math.abs(_rEcc(id).dyA - ecc0.dyA) < 1e-6; });
      var ezSame = mIds.every(function (id) { return Math.abs(_rEcc(id).dzA - ecc0.dzA) < 1e-6; });
      var div0 = maps.memDiv[mIds[0]] || {};
      var st0 = m0 ? B.stiffOf(m0) : { EA: 0, EI: 0, GA: 0 };

      var smSec0 = maps.memSec[mIds[0]] || findSec(secVal) || B.D.secLib[0];
      h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">截面与材料' + (mIds.length > 1 ? ' · ' + mIds.length + '根杆' : ' · M' + mIds[0]) + '</span>' +
        '<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-sm-apply">应用</button></span></div>' +
        '<div class="sec-body">' +
          renderCompactSecHTML("mui-sm", smSec0, { libId: secVal === "__mixed__" ? "" : secVal, isMixed: secVal === "__mixed__" }) +
          '<label class="mui-row-lab" style="margin-top:4px">材料<select id="mui-sm-mat">' + matOptionsHTML(matVal, matVal === "__mixed__") + '</select></label>' +
        '</div></div>');

      h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">杆端铰接释放与偏心</span>' +
        '<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-sm-relapply">应用</button></span></div>' +
        '<div class="sec-body">' +
          '<div class="pp-grid2" style="margin-bottom:5px">' +
            '<label class="chk"><input type="checkbox" id="mui-sm-rs"' + (rsSame && rel0.startM ? " checked" : "") + (rsSame ? "" : ' data-mixed="1"') + ' /> A端铰接' + (rsSame ? '' : ' (混合)') + '</label>' +
            '<label class="chk"><input type="checkbox" id="mui-sm-re"' + (reSame && rel0.endM ? " checked" : "") + (reSame ? "" : ' data-mixed="1"') + ' /> B端铰接' + (reSame ? '' : ' (混合)') + '</label>' +
          '</div>' +
          '<div class="pp-grid3">' +
            '<label>eAx(m)<input type="number" id="mui-sm-ex" step="0.05" value="' + (exSame ? ecc0.dxA : '') + '"' + (exSame ? '' : ' placeholder="混合"') + ' /></label>' +
            '<label>eAy(m)<input type="number" id="mui-sm-ey" step="0.05" value="' + (eySame ? ecc0.dyA : '') + '"' + (eySame ? '' : ' placeholder="混合"') + ' /></label>' +
            '<label>eAz(m)<input type="number" id="mui-sm-ez" step="0.05" value="' + (ezSame ? ecc0.dzA : '') + '"' + (ezSame ? '' : ' placeholder="混合"') + ' /></label>' +
          '</div>' +
        '</div></div>');

      h.push('<details class="mui-adv"><summary>细分与刚度覆盖（高级）</summary><div class="mui-adv-body">' +
        '<div class="pp-grid2" style="margin-bottom:6px">' +
          '<label>分段数 n<input type="number" id="mui-sm-divn" min="0" max="50" value="' + (div0.n || 0) + '" /></label>' +
          '<label>最大段长(m)<input type="number" id="mui-sm-lmax" min="0" step="0.5" value="' + (div0.lmax || 0) + '" /></label>' +
        '</div>' +
        '<div style="display:flex;gap:4px;margin-bottom:8px">' +
          '<button type="button" class="ibtn pri" id="mui-sm-divapply" style="flex:1">应用细分</button>' +
          '<button type="button" class="ibtn" id="mui-sm-divsplit" style="flex:1">物理分割</button>' +
        '</div>' +
        '<div class="pp-grid3" style="margin-bottom:5px">' +
          '<label>EA<input type="number" id="mui-sm-ea" value="' + Math.round(B.fO(st0.EA)) + '" /></label>' +
          '<label>EI<input type="number" id="mui-sm-ei" value="' + Math.round(B.fO(st0.EI)) + '" /></label>' +
          '<label>GA<input type="number" id="mui-sm-ga" value="' + Math.round(B.fO(st0.GA)) + '" /></label>' +
        '</div>' +
        '<button type="button" class="ibtn" id="mui-sm-stapply" style="width:100%">覆盖刚度 (EA/EI/GA)</button>' +
      '</div></details>');
      h.push('<div style="margin-top:6px"><button type="button" class="ibtn" id="mui-sm-break" style="width:100%">✂ 打断已选 ' + mIds.length + ' 根杆件（按节点/等分/距离）</button></div>');
    } else if (activeType === "area") {
      var a0 = B.areaById(aIds[0]);
      var asecIds = aIds.map(function (id) { return matchAreaSecIdForObj(maps.areaSec[id]); });
      var amatIds = aIds.map(function (id) { return matchMatIdForObj(maps.areaMat[id]); });
      var asecVal = asecIds.every(function (v) { return v === asecIds[0]; }) ? asecIds[0] : "__mixed__";
      var amatVal = amatIds.every(function (v) { return v === amatIds[0]; }) ? amatIds[0] : "__mixed__";
      var asec0 = maps.areaSec[aIds[0]] || { t: 0.2, kind: (a0 && a0.etype === "shell") ? "shell-thick" : "stress" };
      var adiv0 = maps.areaDiv[aIds[0]] || { nx: 0, ny: 0, hmax: 0 };
      function _areaTypeOf(id) {
        var ao = B.areaById(id);
        return (ao && ao.etype === "slab") ? ("slab:" + (ao.loadMode || "twoWay")) : ((ao && ao.etype) || "plane");
      }
      var curTypeVal = _areaTypeOf(aIds[0]);
      var aTypeSame = aIds.every(function (id) { return _areaTypeOf(id) === curTypeVal; });
      var at0 = numVal(asec0.t, 0.2);
      var aThickSame = aIds.every(function (id) {
        var sc = maps.areaSec[id];
        return Math.abs(numVal(sc && sc.t, 0.2) - at0) < 1e-6;
      });
      h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">面 / 壳 / 导荷板属性' + (aIds.length > 1 ? ' · ' + aIds.length + '个' : ' · A' + aIds[0]) + '</span>' +
        '<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-sa-apply">应用</button></span></div>' +
        '<div class="sec-body">' +
          '<label class="mui-row-lab">面截面库<select id="mui-sa-sec">' + areaSecOptionsHTML(asecVal, asecVal === "__mixed__") + '</select></label>' +
          '<label class="mui-row-lab">材料<select id="mui-sa-mat">' + matOptionsHTML(amatVal, amatVal === "__mixed__") + '</select></label>' +
          '<div class="pp-grid2" style="margin-top:4px">' +
            '<label>厚度 t (m)<input type="number" id="mui-sa-t" step="0.02" value="' + (aThickSame ? at0 : '') + '"' + (aThickSame ? '' : ' placeholder="混合(留空不变)"') + ' /></label>' +
            '<label>类型 / 导荷模式<select id="mui-sa-etype">' +
              (aTypeSame ? '' : '<option value="__mixed__" selected>（混合 · 保持原值）</option>') +
              '<option value="slab:twoWay"' + (aTypeSame && curTypeVal === "slab:twoWay" ? " selected" : "") + '>双向导荷板 (45°)</option>' +
              '<option value="slab:oneWayX"' + (aTypeSame && curTypeVal === "slab:oneWayX" ? " selected" : "") + '>单向X导荷板</option>' +
              '<option value="slab:oneWayY"' + (aTypeSame && curTypeVal === "slab:oneWayY" ? " selected" : "") + '>单向Y导荷板</option>' +
              '<option value="shell"' + (aTypeSame && curTypeVal === "shell" ? " selected" : "") + '>有限元壳单元</option>' +
              '<option value="plane"' + (aTypeSame && curTypeVal === "plane" ? " selected" : "") + '>平面应力/应变</option>' +
            '</select></label>' +
          '</div>' +
        '</div></div>');

      h.push('<details class="mui-adv"><summary>面网格细分（高级）</summary><div class="mui-adv-body">' +
        '<div class="pp-grid3" style="margin-bottom:6px">' +
          '<label>nx<input type="number" id="mui-sa-nx" min="0" max="50" value="' + (adiv0.nx || 0) + '" /></label>' +
          '<label>ny<input type="number" id="mui-sa-ny" min="0" max="50" value="' + (adiv0.ny || 0) + '" /></label>' +
          '<label>最大尺寸<input type="number" id="mui-sa-hmax" min="0" step="0.1" value="' + (adiv0.hmax || 0) + '" /></label>' +
        '</div>' +
        '<button type="button" class="ibtn pri" id="mui-sa-divapply" style="width:100%">应用面细分</button>' +
      '</div></details>');
    }

    host.innerHTML = h.join("");
    bindSelectPropEvents(host, nIds, mIds, aIds);
  }

  function bindCreatePropEvents() {
    var cd = B.D.createDefaults;
    if ($("mui-exit-create")) { $("mui-exit-create").onclick = function () { B.setMode("select"); }; }
    if ($("mui-cn-bc")) {
      $("mui-cn-bc").onchange = function () {
        var preset = B.BC_PRESETS[$("mui-cn-bc").value];
        if (preset) {
          cd.nodeBc = Object.assign({}, preset);
          renderPropTab();
        }
      };
    }
    document.querySelectorAll(".mui-cn-dof").forEach(function (cb) {
      cb.onchange = function () {
        cd.nodeBc[cb.getAttribute("data-dof")] = cb.checked;
        if ($("mui-cn-bc")) { $("mui-cn-bc").value = B.bcKeyOf(cd.nodeBc); }
      };
    });
    if ($("mui-cn-add")) {
      $("mui-cn-add").onclick = function () {
        var x = B.lenI(numVal($("mui-cn-x").value, 0));
        var y = B.lenI(numVal($("mui-cn-y").value, 0));
        var z = B.lenI(numVal($("mui-cn-z").value, 0));
        var nn = B.addNode(x, z, getDefaultNodeBc(), y);
        if (nn) { B.selectOnly("node", [nn.id]); B.rebuild(); }
      };
    }
    if ($("mui-cm-sec")) {
      bindCompactSecEvents("mui-cm", {
        onChange: function (secObj, libId) {
          if (libId) { cd.memSecId = libId; cd.memSecCustom = null; }
          else { cd.memSecId = "__custom__"; cd.memSecCustom = secObj; }
        }
      });
    }
    if ($("mui-cm-mat")) { $("mui-cm-mat").onchange = function () { cd.memMatId = this.value; }; }
    if ($("mui-cm-rs")) { $("mui-cm-rs").onchange = function () { cd.memRelStart = this.checked; }; }
    if ($("mui-cm-re")) { $("mui-cm-re").onchange = function () { cd.memRelEnd = this.checked; }; }
    ["ex", "ey", "ez"].forEach(function (k, idx) {
      var el = $("mui-cm-" + k);
      if (el) {
        var prop = ["ax", "ay", "az"][idx];
        el.onchange = function () { cd.memEcc[prop] = numVal(this.value, 0); };
      }
    });
    if ($("mui-cm-divn")) { $("mui-cm-divn").onchange = function () { cd.memDivN = Math.max(0, parseInt(this.value, 10) || 0); }; }
    if ($("mui-ca-sec")) { $("mui-ca-sec").onchange = function () { cd.areaSecId = this.value; }; }
    if ($("mui-ca-mat")) { $("mui-ca-mat").onchange = function () { cd.areaMatId = this.value; }; }
    if ($("mui-ca-hmax")) { $("mui-ca-hmax").onchange = function () { cd.areaHmax = Math.max(0, numVal(this.value, 0)); }; }
    if ($("mui-cs-t")) { $("mui-cs-t").onchange = function () { cd.slabT = Math.max(0.05, numVal(this.value, 0.12)); }; }
    if ($("mui-cs-mode")) { $("mui-cs-mode").onchange = function () { cd.slabLoadMode = this.value || "twoWay"; }; }
    if ($("mui-cs-d")) { $("mui-cs-d").onchange = function () { cd.slabD = numVal(this.value, -2.0); }; }
    if ($("mui-cs-l")) { $("mui-cs-l").onchange = function () { cd.slabL = numVal(this.value, -2.0); }; }
  }

  function bindSelectPropEvents(host, nIds, mIds, aIds) {
    var maps = B.getMaps();
    host.querySelectorAll(".mui-pill[data-ctxk]").forEach(function (b) {
      b.onclick = function () { ui.ctxFocus = b.getAttribute("data-ctxk"); renderPropTab(); };
    });

    // 节点编辑
    if ($("mui-sn-coord")) {
      $("mui-sn-coord").onclick = function () {
        var rawX = String($("mui-sn-x").value || "").trim();
        var rawY = String($("mui-sn-y").value || "").trim();
        var rawZ = String($("mui-sn-z").value || "").trim();
        var hasX = rawX !== "" && isFinite(parseFloat(rawX));
        var hasY = rawY !== "" && isFinite(parseFloat(rawY));
        var hasZ = rawZ !== "" && isFinite(parseFloat(rawZ));
        if (!hasX && !hasY && !hasZ) { return; }
        var x = hasX ? B.lenI(parseFloat(rawX)) : 0;
        var y = hasY ? B.lenI(parseFloat(rawY)) : 0;
        var z = hasZ ? B.lenI(parseFloat(rawZ)) : 0;
        nIds.forEach(function (id) {
          var n = B.nodeById(id);
          if (n) {
            if (hasX) { n.x = x; }
            if (hasY) { n.y = y; }
            if (hasZ) { n.z = z; }
          }
        });
        B.mergeDuplicateNodes();
        B.rebuild();
      };
    }
    if ($("mui-ctx-split-by-nodes")) {
      $("mui-ctx-split-by-nodes").onclick = function () {
        if (B.breakSelectedMembers) { B.breakSelectedMembers({ useSelectedNodesOnly: true }); }
      };
    }
    bindNodeBcCardEvents("mui-sn", host, {
      onApply: function (bc) {
        nIds.forEach(function (id) {
          var n = B.nodeById(id);
          if (n) { n.bc = Object.assign({}, bc); }
        });
        B.rebuild();
      }
    });
    if ($("mui-sn-del")) {
      $("mui-sn-del").onclick = function () {
        if (B.deleteSelectedNodes) { B.deleteSelectedNodes(); }
      };
    }
    if ($("mui-sm-break")) {
      $("mui-sm-break").onclick = function () {
        if (B.breakSelectedMembers) { B.breakSelectedMembers(); }
      };
    }

    // 杆件编辑
    var smSecTouched = false;
    if ($("mui-sm-sec")) {
      bindCompactSecEvents("mui-sm", {
        onChange: function () { smSecTouched = true; }
      });
    }
    if ($("mui-sm-apply")) {
      $("mui-sm-apply").onclick = function () {
        var sv = $("mui-sm-sec").value;
        var mv = $("mui-sm-mat").value;
        var sec = null;
        if (sv && sv !== "__mixed__") {
          sec = (sv === "__custom__") ? readCompactSec("mui-sm") : (findSec(sv) || readCompactSec("mui-sm"));
        } else if (smSecTouched) {
          sec = readCompactSec("mui-sm");
        }
        var mat = (mv && mv !== "__mixed__") ? findMat(mv) : null;
        mIds.forEach(function (id) {
          if (sec) { maps.memSec[id] = makeMemSecPayload(sec); delete maps.memStiff[id]; }
          if (mat) {
            maps.memMat[id] = makeMatPayload(mat); delete maps.memStiff[id];
            if (mat.isConc) {
              var rb = B.REBARS[mat.rebar || "HRB400"] || { fyk: 400, fy: 360 };
              maps.memRebar[id] = { grade: mat.rebar || "HRB400", fyk: rb.fyk, fd: rb.fy };
            } else { delete maps.memRebar[id]; }
          }
        });
        B.rebuild();
      };
    }
    var rsEl = $("mui-sm-rs"), reEl = $("mui-sm-re");
    var rsTouched = false, reTouched = false;
    var exTouched = false, eyTouched = false, ezTouched = false;
    if (rsEl) {
      if (rsEl.getAttribute("data-mixed") === "1") { rsEl.indeterminate = true; }
      rsEl.onchange = function () { rsTouched = true; rsEl.indeterminate = false; rsEl.removeAttribute("data-mixed"); };
    }
    if (reEl) {
      if (reEl.getAttribute("data-mixed") === "1") { reEl.indeterminate = true; }
      reEl.onchange = function () { reTouched = true; reEl.indeterminate = false; reEl.removeAttribute("data-mixed"); };
    }
    if ($("mui-sm-ex")) { $("mui-sm-ex").oninput = function () { exTouched = true; }; }
    if ($("mui-sm-ey")) { $("mui-sm-ey").oninput = function () { eyTouched = true; }; }
    if ($("mui-sm-ez")) { $("mui-sm-ez").oninput = function () { ezTouched = true; }; }
    if ($("mui-sm-relapply")) {
      $("mui-sm-relapply").onclick = function () {
        var rsMixed = !!(rsEl && rsEl.getAttribute("data-mixed") === "1");
        var reMixed = !!(reEl && reEl.getAttribute("data-mixed") === "1");
        var applyRs = rsTouched || (mIds.length === 1) || (!rsMixed && !exTouched && !eyTouched && !ezTouched && !reTouched);
        var applyRe = reTouched || (mIds.length === 1) || (!reMixed && !exTouched && !eyTouched && !ezTouched && !rsTouched);
        var rawEx = String($("mui-sm-ex").value || "").trim();
        var rawEy = String($("mui-sm-ey").value || "").trim();
        var rawEz = String($("mui-sm-ez").value || "").trim();
        var applyEx = rawEx !== "" && isFinite(parseFloat(rawEx)) && (exTouched || mIds.length === 1 || (!rsTouched && !reTouched));
        var applyEy = rawEy !== "" && isFinite(parseFloat(rawEy)) && (eyTouched || mIds.length === 1 || (!rsTouched && !reTouched));
        var applyEz = rawEz !== "" && isFinite(parseFloat(rawEz)) && (ezTouched || mIds.length === 1 || (!rsTouched && !reTouched));
        var rsVal = !!(rsEl && rsEl.checked), reVal = !!(reEl && reEl.checked);
        var exVal = applyEx ? parseFloat(rawEx) : 0;
        var eyVal = applyEy ? parseFloat(rawEy) : 0;
        var ezVal = applyEz ? parseFloat(rawEz) : 0;
        mIds.forEach(function (id) {
          if (applyRs || applyRe) {
            var prevR = maps.memReleases[id] || {};
            var curS = applyRs ? rsVal : !!(prevR.startM || prevR.start || prevR.releaseA);
            var curE = applyRe ? reVal : !!(prevR.endM || prevR.end || prevR.releaseB);
            if (curS || curE) { maps.memReleases[id] = { startM: curS, endM: curE }; }
            else { delete maps.memReleases[id]; }
          }
          if (applyEx || applyEy || applyEz) {
            var prevE = maps.memEcc[id] || {};
            var curX = applyEx ? exVal : (+(prevE.dxA != null ? prevE.dxA : prevE.ax) || 0);
            var curY = applyEy ? eyVal : (+(prevE.dyA != null ? prevE.dyA : prevE.ay) || 0);
            var curZ = applyEz ? ezVal : (+(prevE.dzA != null ? prevE.dzA : prevE.az) || 0);
            var curBx = applyEx ? exVal : (+(prevE.dxB != null ? prevE.dxB : prevE.bx) || 0);
            var curBy = applyEy ? eyVal : (+(prevE.dyB != null ? prevE.dyB : prevE.by) || 0);
            var curBz = applyEz ? ezVal : (+(prevE.dzB != null ? prevE.dzB : prevE.bz) || 0);
            if (curX || curY || curZ || curBx || curBy || curBz) {
              maps.memEcc[id] = { dxA: curX, dyA: curY, dzA: curZ, dxB: curBx, dyB: curBy, dzB: curBz };
            } else { delete maps.memEcc[id]; }
          }
        });
        B.rebuild();
      };
    }
    if ($("mui-sm-divapply")) {
      $("mui-sm-divapply").onclick = function () {
        var n = Math.max(0, parseInt($("mui-sm-divn").value, 10) || 0);
        var lm = Math.max(0, numVal($("mui-sm-lmax").value, 0));
        mIds.forEach(function (id) {
          if (n > 0 || lm > 0) { maps.memDiv[id] = { n: n || 1, lmax: lm }; } else { delete maps.memDiv[id]; }
        });
        B.rebuild();
      };
    }
    if ($("mui-sm-divsplit")) {
      $("mui-sm-divsplit").onclick = function () {
        mIds.forEach(function (id) { B.physicalMeshMember(id); });
        B.rebuild();
      };
    }
    if ($("mui-sm-stapply")) {
      $("mui-sm-stapply").onclick = function () {
        var EA = B.fI(numVal($("mui-sm-ea").value, 0));
        var EI = B.fI(numVal($("mui-sm-ei").value, 0));
        var GA = B.fI(numVal($("mui-sm-ga").value, 0));
        if (EA > 0 && EI > 0 && GA > 0) {
          mIds.forEach(function (id) { maps.memStiff[id] = { EA: EA, EI: EI, GA: GA }; });
          B.rebuild();
        }
      };
    }

    // 面/壳编辑
    if ($("mui-sa-sec")) {
      $("mui-sa-sec").onchange = function () {
        var as = findAreaSec(this.value);
        if (as && $("mui-sa-t")) { $("mui-sa-t").value = as.t; }
      };
    }
    if ($("mui-sa-apply")) {
      $("mui-sa-apply").onclick = function () {
        var asv = $("mui-sa-sec").value;
        var mv = $("mui-sa-mat").value;
        var as = (asv && asv !== "__mixed__") ? findAreaSec(asv) : null;
        var mat = (mv && mv !== "__mixed__") ? findMat(mv) : null;
        var rawT = String($("mui-sa-t").value || "").trim();
        var hasT = rawT !== "" && isFinite(parseFloat(rawT));
        var tVal = hasT ? Math.max(0.01, parseFloat(rawT)) : null;
        var rawType = $("mui-sa-etype").value || "__mixed__";
        var hasType = rawType !== "__mixed__";
        var isSlabMode = hasType && rawType.indexOf("slab:") === 0;
        var etype = isSlabMode ? "slab" : rawType;
        var lMode = isSlabMode ? rawType.slice(5) : null;
        aIds.forEach(function (id) {
          var a = B.areaById(id);
          if (a && hasType) {
            a.etype = etype;
            if (isSlabMode) { a.loadMode = lMode || "twoWay"; }
            else { delete a.loadMode; }
          }
          var prevSec = maps.areaSec[id] || { t: 0.2, kind: (a && a.etype === "shell") ? "shell-thick" : "stress" };
          var curIsSlab = a && a.etype === "slab";
          var effT = (tVal !== null) ? tVal : numVal(prevSec.t, 0.2);
          var kind = hasType
            ? (isSlabMode ? "slab-transfer" : (as ? as.kind : (etype === "shell" ? "shell-thick" : "stress")))
            : (as ? (curIsSlab ? "slab-transfer" : as.kind) : prevSec.kind);
          var libId = as ? (curIsSlab ? undefined : as.id) : (hasType && isSlabMode ? undefined : prevSec.libId);
          if (hasT || hasType || as) {
            maps.areaSec[id] = { t: effT, kind: kind, libId: libId };
          }
          if (mat) {
            maps.areaMat[id] = makeMatPayload(mat);
            if (mat.isConc) {
              var rb = B.REBARS[mat.rebar || "HRB400"] || { fyk: 400, fy: 360 };
              maps.areaRebar[id] = { grade: mat.rebar || "HRB400", fyk: rb.fyk, fd: rb.fy };
            } else { delete maps.areaRebar[id]; }
          }
        });
        B.rebuild();
      };
    }
    if ($("mui-sa-divapply")) {
      $("mui-sa-divapply").onclick = function () {
        var nx = Math.max(0, parseInt($("mui-sa-nx").value, 10) || 0);
        var ny = Math.max(0, parseInt($("mui-sa-ny").value, 10) || 0);
        var hm = Math.max(0, numVal($("mui-sa-hmax").value, 0));
        aIds.forEach(function (id) {
          if (nx > 0 || ny > 0 || hm > 0) { maps.areaDiv[id] = { nx: nx, ny: ny, hmax: hm, tri: "n2" }; }
          else { delete maps.areaDiv[id]; }
        });
        B.rebuild();
      };
    }
  }

  /* ==================== 3. 「编辑」子面板（平移 / 复制 / 镜像 / 拓扑） ==================== */
  function syncEditRibbonBtns() {
    var inEdit = B && B.D.menu === "model" && B.D.modelMode !== "yjk" && B.D.modelSub === "edit";
    document.querySelectorAll('#ribbonBar [data-medit]').forEach(function (btn) {
      btn.classList.toggle("active", inEdit && btn.getAttribute("data-medit") === ui.editOp);
    });
  }

  function openEditOp(op) {
    ui.editOp = op || "move";
    if (B) {
      if (B.D.menu !== "model") { B.setMenu("model"); }
      if (B.D.mode !== "select") { B.setMode("select"); }
      B.setModelSub("edit");
    }
    renderEditTab();
    syncEditRibbonBtns();
  }

  function renderEditTab() {
    var host = $("host-model-edit");
    if (!host || !B) { return; }
    var sel = B.getSelection();
    var cnt = Object.keys(sel.nodes).length + Object.keys(sel.members).length + Object.keys(sel.areas).length;
    var h = [];

    h.push('<div class="prop-sec">');
    h.push('<div class="sec-head"><span class="sec-ttl">几何变换</span></div>');
    h.push('<div class="sec-body">');
    h.push('<div class="mui-seg3" id="mui-edit-seg">' +
      '<button type="button" data-op="move"' + (ui.editOp === "move" ? " class=\"active\"" : "") + '>✥ 平移</button>' +
      '<button type="button" data-op="copy"' + (ui.editOp === "copy" ? " class=\"active\"" : "") + '>❐ 复制</button>' +
      '<button type="button" data-op="mirror"' + (ui.editOp === "mirror" ? " class=\"active\"" : "") + '>⇄ 镜像</button>' +
    '</div>');

    if (ui.editOp === "move" || ui.editOp === "copy") {
      h.push('<div class="pp-grid3" style="margin-top:8px">' +
        '<label>Δx (m)<input type="number" id="mui-ed-dx" step="0.5" value="0" /></label>' +
        '<label>Δy (m)<input type="number" id="mui-ed-dy" step="0.5" value="0" /></label>' +
        '<label>Δz (m)<input type="number" id="mui-ed-dz" step="0.5" value="0" /></label>' +
      '</div>');
      if (ui.editOp === "copy") {
        h.push('<label class="mui-row-lab" style="margin-top:6px">复制数量 N (阵列份数)<input type="number" id="mui-ed-count" min="1" max="50" step="1" value="1" /></label>');
      }
      h.push('<button type="button" class="ibtn pri" id="mui-ed-exec" style="width:100%;margin-top:8px">' +
        (ui.editOp === "move" ? "应用平移" : "应用复制") + (cnt ? ("（当前已选 " + cnt + " 项）") : "（请先选中对象）") + '</button>');
    } else {
      var ctr = B.getSelectionCenter();
      h.push('<div class="pp-grid2" style="margin-top:8px">' +
        '<label>对称面/轴<select id="mui-mir-axis">' +
          '<option value="x">X = 基准值 (左右镜像)</option>' +
          '<option value="y">Y = 基准值 (前后镜像)</option>' +
          '<option value="z">Z = 基准值 (上下镜像)</option>' +
        '</select></label>' +
        '<label>基准坐标 (m)<input type="number" id="mui-mir-val" step="0.5" value="' + round3(B.lenO(ctr.x)) + '" /></label>' +
      '</div>');
      h.push('<div style="display:flex;align-items:center;justify-content:space-between;margin-top:6px">' +
        '<label class="chk" style="margin:0"><input type="checkbox" id="mui-mir-keep" checked /> 保留原对象（镜像复制）</label>' +
        '<button type="button" class="ibtn ghost" id="mui-mir-ctr" title="填入当前选区几何中心">取中心</button>' +
      '</div>');
      h.push('<button type="button" class="ibtn pri" id="mui-ed-exec" style="width:100%;margin-top:8px">应用镜像' +
        (cnt ? ("（当前已选 " + cnt + " 项）") : "（请先选中对象）") + '</button>');
    }
    h.push('</div></div>');

    // 拓扑维护卡片（承接从顶栏移出的消重与打断）
    h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">拓扑维护</span></div>' +
      '<div class="sec-body">' +
        '<div style="display:flex;gap:5px">' +
          '<button type="button" class="ibtn" id="mui-topo-merge" style="flex:1" title="按容差合并重合节点并清理零长杆">节点消重</button>' +
          '<button type="button" class="ibtn" id="mui-topo-split" style="flex:1" title="按分段数将选中杆件物理打断">杆件打断</button>' +
        '</div>' +
      '</div></div>');

    host.innerHTML = h.join("");
    bindEditEvents(host);
    syncEditRibbonBtns();
  }

  function bindEditEvents(host) {
    host.querySelectorAll("#mui-edit-seg button").forEach(function (b) {
      b.onclick = function () { ui.editOp = b.getAttribute("data-op"); renderEditTab(); };
    });
    if ($("mui-mir-axis")) {
      $("mui-mir-axis").onchange = function () {
        var ctr = B.getSelectionCenter();
        var ax = this.value;
        $("mui-mir-val").value = round3(B.lenO(ctr[ax] || 0));
      };
    }
    if ($("mui-mir-ctr")) {
      $("mui-mir-ctr").onclick = function () {
        var ctr = B.getSelectionCenter();
        var ax = $("mui-mir-axis").value;
        $("mui-mir-val").value = round3(B.lenO(ctr[ax] || 0));
      };
    }
    if ($("mui-ed-exec")) {
      $("mui-ed-exec").onclick = function () {
        if (ui.editOp === "move") {
          var dx = B.lenI(numVal($("mui-ed-dx").value, 0));
          var dy = B.lenI(numVal($("mui-ed-dy").value, 0));
          var dz = B.lenI(numVal($("mui-ed-dz").value, 0));
          B.moveSelection(dx, dy, dz);
        } else if (ui.editOp === "copy") {
          var cx = B.lenI(numVal($("mui-ed-dx").value, 0));
          var cy = B.lenI(numVal($("mui-ed-dy").value, 0));
          var cz = B.lenI(numVal($("mui-ed-dz").value, 0));
          var count = Math.max(1, Math.min(50, parseInt($("mui-ed-count").value, 10) || 1));
          B.copySelectionArray(cx, cy, cz, count);
        } else {
          var ax = $("mui-mir-axis").value;
          var val = B.lenI(numVal($("mui-mir-val").value, 0));
          var keep = $("mui-mir-keep").checked;
          B.mirrorSelection(ax, val, keep);
        }
        renderEditTab();
      };
    }
    if ($("mui-topo-merge")) {
      $("mui-topo-merge").onclick = function () { B.mergeDuplicateNodes(); B.rebuild(); };
    }
    if ($("mui-topo-split")) {
      $("mui-topo-split").onclick = function () {
        var sel = B.getSelection();
        Object.keys(sel.members).forEach(function (k) { B.physicalMeshMember(+k); });
        B.rebuild();
      };
    }
  }

  /* ==================== 4. 模板向导弹窗（SAP2000 / PKPM 风格） ==================== */
  function parseSpansList(str, fallback) {
    var arr = String(str || "").split(/[,，\s]+/).map(function (s) { return parseFloat(s); }).filter(function (v) { return isFinite(v) && v > 0.2; });
    return arr.length ? arr : fallback;
  }

  function buildTemplateGeometry(type, p) {
    var nodes = []; // { x, y, z, bc }
    var members = []; // { a, b, role }
    var areas = []; // { ids: [a,b,c,d], role }
    var is3d = false;

    function addN(x, y, z, bc) {
      for (var i = 0; i < nodes.length; i++) {
        var q = nodes[i];
        if (Math.abs(q.x - x) < 1e-4 && Math.abs(q.y - y) < 1e-4 && Math.abs(q.z - z) < 1e-4) {
          if (bc) { q.bc = bc; }
          return i;
        }
      }
      nodes.push({ x: x, y: y, z: z, bc: bc || null });
      return nodes.length - 1;
    }
    function addM(a, b, role) {
      if (a === b) { return; }
      for (var i = 0; i < members.length; i++) {
        var m = members[i];
        if ((m.a === a && m.b === b) || (m.a === b && m.b === a)) { return; }
      }
      members.push({ a: a, b: b, role: role || "beam" });
    }

    if (type === "portal") {
      var L = Math.max(4, numVal(p.span, 18));
      var S = Math.max(2, numVal(p.baySpacing, 6));
      var nBay = Math.max(1, Math.min(12, parseInt(p.baysY, 10) || 1));
      var H = Math.max(2.5, numVal(p.eaveH, 6.5));
      var slp = Math.max(0, Math.min(0.5, numVal(p.slope, 0.1)));
      var ridgeH = H + (L / 2) * slp;
      is3d = nBay > 1;
      var bc = p.support === "fixed"
        ? (is3d ? { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } : { ux: true, uz: true, ry: true })
        : (is3d ? { ux: true, uy: true, uz: true } : { ux: true, uz: true });
      var frames = [];
      var fCount = is3d ? (nBay + 1) : 1;
      for (var fi = 0; fi < fCount; fi++) {
        var y = fi * S;
        var nBL = addN(0, y, 0, bc);
        var nBR = addN(L, y, 0, bc);
        var nTL = addN(0, y, H, null);
        var nTR = addN(L, y, H, null);
        var nPeak = addN(L / 2, y, ridgeH, null);
        addM(nBL, nTL, "col");
        addM(nBR, nTR, "col");
        addM(nTL, nPeak, "beam");
        addM(nPeak, nTR, "beam");
        var rec = { nBL: nBL, nBR: nBR, nTL: nTL, nTR: nTR, nPeak: nPeak };
        if (p.midCol) {
          var nBM = addN(L / 2, y, 0, is3d ? { ux: true, uy: true, uz: true } : { ux: true, uz: true });
          addM(nBM, nPeak, "col");
          rec.nBM = nBM;
        }
        frames.push(rec);
      }
      if (is3d) {
        for (var j = 0; j < frames.length - 1; j++) {
          addM(frames[j].nTL, frames[j + 1].nTL, "tie");
          addM(frames[j].nTR, frames[j + 1].nTR, "tie");
          addM(frames[j].nPeak, frames[j + 1].nPeak, "tie");
        }
      }
    } else if (type === "frame2d") {
      var spans = parseSpansList(p.spans, [6, 6, 6]);
      var S2 = Math.max(1, Math.min(15, parseInt(p.stories, 10) || 3));
      var h1 = Math.max(1.5, numVal(p.firstH, 4.2));
      var hs = Math.max(1.5, numVal(p.storyH, 3.6));
      var bc2 = p.support === "pin" ? { ux: true, uz: true } : { ux: true, uz: true, ry: true };
      var xs = [0];
      spans.forEach(function (w) { xs.push(xs[xs.length - 1] + w); });
      var zs = [0];
      for (var r = 1; r <= S2; r++) { zs.push(zs[r - 1] + (r === 1 ? h1 : hs)); }
      var g = [];
      for (var r2 = 0; r2 <= S2; r2++) {
        g[r2] = [];
        for (var c = 0; c < xs.length; c++) {
          g[r2][c] = addN(xs[c], 0, zs[r2], r2 === 0 ? bc2 : null);
        }
      }
      for (var r3 = 0; r3 < S2; r3++) {
        for (var c2 = 0; c2 < xs.length; c2++) { addM(g[r3][c2], g[r3 + 1][c2], "col"); }
      }
      for (var r4 = 1; r4 <= S2; r4++) {
        for (var c3 = 0; c3 < xs.length - 1; c3++) { addM(g[r4][c3], g[r4][c3 + 1], "beam"); }
      }
    } else if (type === "frame3d") {
      is3d = true;
      var xList = String(p.xSpacings || "6, 6, 6").split(/[,，\s]+/).map(Number).filter(function (v) { return isFinite(v) && v >= 0.5; });
      var yList = String(p.ySpacings || "6, 4.5, 6").split(/[,，\s]+/).map(Number).filter(function (v) { return isFinite(v) && v >= 0.5; });
      if (!xList.length) { xList = [6, 6]; }
      if (!yList.length) { yList = [6, 6]; }
      var xs3 = [0], ys3 = [0];
      xList.forEach(function (v) { xs3.push(xs3[xs3.length - 1] + v); });
      yList.forEach(function (v) { ys3.push(ys3[ys3.length - 1] + v); });
      var st = Math.max(1, Math.min(30, parseInt(p.stories, 10) || 4));
      var h13 = Math.max(0.5, numVal(p.firstH, 4.2));
      var sh3 = Math.max(0.5, numVal(p.storyH, 3.6));
      var zs3 = [0];
      for (var zr = 1; zr <= st; zr++) { zs3.push(zs3[zr - 1] + (zr === 1 ? h13 : sh3)); }
      var bc3 = p.support === "pin"
        ? { ux: true, uy: true, uz: true }
        : { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true };
      var grid = [];
      for (var kz = 0; kz <= st; kz++) {
        grid[kz] = [];
        for (var iy = 0; iy < ys3.length; iy++) {
          grid[kz][iy] = [];
          for (var ix = 0; ix < xs3.length; ix++) {
            grid[kz][iy][ix] = addN(xs3[ix], ys3[iy], zs3[kz], kz === 0 ? bc3 : null);
          }
        }
      }
      for (var kz2 = 0; kz2 < st; kz2++) {
        for (var iy2 = 0; iy2 < ys3.length; iy2++) {
          for (var ix2 = 0; ix2 < xs3.length; ix2++) {
            addM(grid[kz2][iy2][ix2], grid[kz2 + 1][iy2][ix2], "col");
          }
        }
      }
      for (var kz3 = 1; kz3 <= st; kz3++) {
        for (var iy3 = 0; iy3 < ys3.length; iy3++) {
          for (var ix3 = 0; ix3 < xs3.length - 1; ix3++) { addM(grid[kz3][iy3][ix3], grid[kz3][iy3][ix3 + 1], "beam"); }
        }
        for (var iy4 = 0; iy4 < ys3.length - 1; iy4++) {
          for (var ix4 = 0; ix4 < xs3.length; ix4++) { addM(grid[kz3][iy4][ix4], grid[kz3][iy4 + 1][ix4], "beam"); }
        }
        if (p.slabLoadMode !== "none") {
          for (var iy5 = 0; iy5 < ys3.length - 1; iy5++) {
            for (var ix5 = 0; ix5 < xs3.length - 1; ix5++) {
              areas.push({ ids: [grid[kz3][iy5][ix5], grid[kz3][iy5][ix5 + 1], grid[kz3][iy5 + 1][ix5 + 1], grid[kz3][iy5 + 1][ix5]], role: "slab" });
            }
          }
        }
      }
    } else if (type === "truss") {
      is3d = true;
      var nx = Math.max(2, Math.min(12, parseInt(p.nx, 10) || 6));
      var ny = Math.max(2, Math.min(12, parseInt(p.ny, 10) || 4));
      var gs = Math.max(1.0, numVal(p.gridSize, 3.0));
      var dep = Math.max(0.5, numVal(p.depth, 2.0));
      var sup = p.support || "perimBot";
      var pinBc = { ux: true, uy: true, uz: true };

      // 正放四角锥（下弦 nx×ny 节点，上弦 (nx+1)×(ny+1) 节点错半格）
      var top = [], bot = [];
      for (var j1 = 0; j1 <= ny; j1++) {
        top[j1] = [];
        for (var i1 = 0; i1 <= nx; i1++) {
          var isPerimT = (i1 === 0 || i1 === nx || j1 === 0 || j1 === ny);
          top[j1][i1] = addN(i1 * gs, j1 * gs, dep, (sup === "perimTop" && isPerimT) ? pinBc : null);
        }
      }
      for (var j2 = 0; j2 < ny; j2++) {
        bot[j2] = [];
        for (var i2 = 0; i2 < nx; i2++) {
          var isPerimB = (i2 === 0 || i2 === nx - 1 || j2 === 0 || j2 === ny - 1);
          var isCornerB = (i2 === 0 || i2 === nx - 1) && (j2 === 0 || j2 === ny - 1);
          var bbc = (sup === "perimBot" && isPerimB) || (sup === "cornerBot" && isCornerB) ? pinBc : null;
          bot[j2][i2] = addN((i2 + 0.5) * gs, (j2 + 0.5) * gs, 0, bbc);
        }
      }
      // 上弦网格
      for (var j3 = 0; j3 <= ny; j3++) {
        for (var i3 = 0; i3 < nx; i3++) { addM(top[j3][i3], top[j3][i3 + 1], "chord"); }
      }
      for (var j4 = 0; j4 < ny; j4++) {
        for (var i4 = 0; i4 <= nx; i4++) { addM(top[j4][i4], top[j4 + 1][i4], "chord"); }
      }
      // 下弦网格
      for (var j5 = 0; j5 < ny; j5++) {
        for (var i5 = 0; i5 < nx - 1; i5++) { addM(bot[j5][i5], bot[j5][i5 + 1], "chord"); }
      }
      for (var j6 = 0; j6 < ny - 1; j6++) {
        for (var i6 = 0; i6 < nx; i6++) { addM(bot[j6][i6], bot[j6 + 1][i6], "chord"); }
      }
      // 腹杆（每个下弦节点连向四周 4 个上弦节点；斜放模式交错跳格）
      for (var j7 = 0; j7 < ny; j7++) {
        for (var i7 = 0; i7 < nx; i7++) {
          if (p.pattern === "diag" && ((i7 + j7) % 2 === 1)) { continue; }
          var bn = bot[j7][i7];
          addM(bn, top[j7][i7], "web");
          addM(bn, top[j7][i7 + 1], "web");
          addM(bn, top[j7 + 1][i7], "web");
          addM(bn, top[j7 + 1][i7 + 1], "web");
        }
      }
    }

    return { nodes: nodes, members: members, areas: areas, is3d: is3d };
  }

  function renderTemplatePreview() {
    var cv = $("tplPreviewCanvas");
    if (!cv) { return; }
    var dpr = window.devicePixelRatio || 1;
    var rect = cv.getBoundingClientRect();
    var W = Math.max(280, Math.round(rect.width || 420));
    var H = Math.max(220, Math.round(rect.height || 320));
    if (cv.width !== W * dpr || cv.height !== H * dpr) {
      cv.width = W * dpr; cv.height = H * dpr;
    }
    var ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    var light = document.body.classList.contains("light");
    ctx.fillStyle = light ? "#f8fafc" : "#11161f";
    ctx.fillRect(0, 0, W, H);

    var geo = buildTemplateGeometry(ui.tplType, TPL_PARAMS[ui.tplType]);
    if (!geo.nodes.length) { return; }

    // 投影计算
    var yaw = geo.is3d ? ui.tplYaw : 0;
    var pitch = geo.is3d ? ui.tplPitch : 0;
    var cy = Math.cos(yaw), sy = Math.sin(yaw);
    var cp = Math.cos(pitch), sp = Math.sin(pitch);

    var cx = 0, cy0 = 0, cz = 0;
    geo.nodes.forEach(function (n) { cx += n.x; cy0 += n.y; cz += n.z; });
    cx /= geo.nodes.length; cy0 /= geo.nodes.length; cz /= geo.nodes.length;

    function projRaw(n) {
      var x = n.x - cx, y = n.y - cy0, z = n.z - cz;
      if (!geo.is3d) { return { u: x, v: z }; }
      var rx = x * cy - y * sy;
      var ry = x * sy + y * cy;
      return { u: rx, v: z * cp - ry * sp };
    }

    var pts = geo.nodes.map(projRaw);
    var minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    pts.forEach(function (p) {
      if (p.u < minU) minU = p.u; if (p.u > maxU) maxU = p.u;
      if (p.v < minV) minV = p.v; if (p.v > maxV) maxV = p.v;
    });
    var spanU = Math.max(1, maxU - minU), spanV = Math.max(1, maxV - minV);
    var pad = 42;
    var scale = Math.min((W - pad * 2) / spanU, (H - pad * 2) / spanV);
    var offU = W / 2 - ((minU + maxU) / 2) * scale;
    var offV = H / 2 + ((minV + maxV) / 2) * scale;

    var spts = pts.map(function (p) { return { x: p.u * scale + offU, y: -p.v * scale + offV }; });

    // 面单元预览
    if (geo.areas.length) {
      ctx.fillStyle = light ? "rgba(37,99,235,0.12)" : "rgba(96,165,250,0.15)";
      geo.areas.forEach(function (a) {
        ctx.beginPath();
        a.ids.forEach(function (id, idx) {
          var q = spts[id];
          if (idx === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
        });
        ctx.closePath();
        ctx.fill();
      });
    }

    // 杆件预览
    geo.members.forEach(function (m) {
      var pa = spts[m.a], pb = spts[m.b];
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      if (m.role === "col") { ctx.strokeStyle = light ? "#1d4ed8" : "#60a5fa"; ctx.lineWidth = 2.2; }
      else if (m.role === "web") { ctx.strokeStyle = light ? "#64748b" : "#94a3b8"; ctx.lineWidth = 1.1; }
      else if (m.role === "tie") { ctx.strokeStyle = light ? "#0d9488" : "#2dd4bf"; ctx.lineWidth = 1.4; }
      else { ctx.strokeStyle = light ? "#d97706" : "#fbbf24"; ctx.lineWidth = 1.9; }
      ctx.stroke();
    });

    // 节点与支座符号
    geo.nodes.forEach(function (n, idx) {
      var q = spts[idx];
      if (n.bc) {
        ctx.fillStyle = "#10b981";
        ctx.beginPath();
        ctx.moveTo(q.x, q.y + 1);
        ctx.lineTo(q.x - 5, q.y + 9);
        ctx.lineTo(q.x + 5, q.y + 9);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = light ? "#0f172a" : "#e2e8f0";
      ctx.beginPath();
      ctx.arc(q.x, q.y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    });

    // 右下角统计角标
    var meta = $("tplPreviewMeta");
    if (meta) {
      meta.textContent = (geo.is3d ? "3D 预览（可拖拽旋转） · " : "2D 立面预览 · ") +
        geo.nodes.length + " 节点 · " + geo.members.length + " 杆件" + (geo.areas.length ? (" · " + geo.areas.length + " 面") : "");
    }
  }

  function renderTemplateParams() {
    var body = $("tplParamBody");
    if (!body) { return; }
    var p = TPL_PARAMS[ui.tplType];
    var h = [];

    if (ui.tplType === "portal") {
      h.push('<div class="tpl-sec-ttl">门式刚架几何参数（PKPM 风格）</div>');
      h.push('<div class="pp-grid2">' +
        '<label>跨度 L (m)<input type="number" data-tp="span" step="1" min="4" value="' + p.span + '" /></label>' +
        '<label>檐口高度 H (m)<input type="number" data-tp="eaveH" step="0.5" min="2.5" value="' + p.eaveH + '" /></label>' +
        '<label>屋面坡度 i<input type="number" data-tp="slope" step="0.02" min="0" max="0.5" value="' + p.slope + '" /></label>' +
        '<label>纵向开间数<input type="number" data-tp="baysY" step="1" min="1" max="12" value="' + p.baysY + '" /></label>' +
        '<label>柱距 S (m)<input type="number" data-tp="baySpacing" step="0.5" min="2" value="' + p.baySpacing + '" /></label>' +
        '<label>柱脚支座<select data-tp="support">' +
          '<option value="pin"' + (p.support === "pin" ? " selected" : "") + '>铰接柱脚</option>' +
          '<option value="fixed"' + (p.support === "fixed" ? " selected" : "") + '>刚接柱脚</option>' +
        '</select></label>' +
      '</div>');
      h.push('<label class="chk" style="margin-top:8px"><input type="checkbox" data-tp="midCol"' + (p.midCol ? " checked" : "") + ' /> 跨中增设摇摆柱</label>');
      h.push('<div class="mui-hint" style="margin-top:6px">开间数 = 1 时生成单榀 2D 刚架；≥ 2 时自动生成 3D 门式刚架含屋面系杆，并自动向「定义」库写入工字钢截面。</div>');
    } else if (ui.tplType === "frame2d") {
      h.push('<div class="tpl-sec-ttl">平面框架几何与截面参数</div>');
      h.push('<label class="mui-row-lab">各跨跨度 (m，逗号分隔支持不等跨)<input type="text" data-tp="spans" value="' + esc(p.spans) + '" /></label>');
      h.push('<div class="pp-grid2" style="margin-top:6px">' +
        '<label>总层数<input type="number" data-tp="stories" min="1" max="15" value="' + p.stories + '" /></label>' +
        '<label>首层高 (m)<input type="number" data-tp="firstH" step="0.3" value="' + p.firstH + '" /></label>' +
        '<label>标准层高 (m)<input type="number" data-tp="storyH" step="0.3" value="' + p.storyH + '" /></label>' +
        '<label>柱底支座<select data-tp="support">' +
          '<option value="fixed"' + (p.support === "fixed" ? " selected" : "") + '>固结</option>' +
          '<option value="pin"' + (p.support === "pin" ? " selected" : "") + '>铰支</option>' +
        '</select></label>' +
        '<label>柱宽×高 (m)<input type="number" data-tp="colB" step="0.05" value="' + p.colB + '" /></label>' +
        '<label>梁高 h (m)<input type="number" data-tp="beamH" step="0.05" value="' + p.beamH + '" /></label>' +
      '</div>');
    } else if (ui.tplType === "frame3d") {
      var matOpts3 = ["C25", "C30", "C35", "C40", "C45", "C50", "Q235", "Q345", "Q355", "AL6061"].map(function (mk) {
        return '<option value="' + mk + '"' + ((p.matKey || "C30") === mk ? " selected" : "") + '>' + mk + '</option>';
      }).join("");
      var sdLab3 = p.autoSlabSelfWeight ? "楼面附加恒载 D (kN/m²)" : "楼面总恒载 D (含自重)";
      h.push('<div class="tpl-sec-ttl">YJK 轴网与 3D 框架参数</div>');
      h.push('<div class="pp-grid2">' +
        '<label>X 向开间序列 (m，逗号分隔)<input type="text" data-tp="xSpacings" value="' + esc(p.xSpacings) + '" /></label>' +
        '<label>Y 向进深序列 (m，逗号分隔)<input type="text" data-tp="ySpacings" value="' + esc(p.ySpacings) + '" /></label>' +
        '<label>自然层数<input type="number" data-tp="stories" min="1" max="30" value="' + p.stories + '" /></label>' +
        '<label>首层层高 (m)<input type="number" data-tp="firstH" step="0.1" value="' + p.firstH + '" /></label>' +
        '<label>标准层层高 (m)<input type="number" data-tp="storyH" step="0.1" value="' + p.storyH + '" /></label>' +
        '<label>楼板假定<select data-tp="slabAssumption">' +
          '<option value="rigid"' + (p.slabAssumption === "rigid" ? " selected" : "") + '>刚性楼板 (Diaphragm)</option>' +
          '<option value="elastic"' + (p.slabAssumption === "elastic" ? " selected" : "") + '>弹性楼板</option>' +
          '<option value="none"' + (p.slabAssumption === "none" ? " selected" : "") + '>不设隔板</option>' +
        '</select></label>' +
        '<label>柱截面 b×h (m)<input type="text" data-tp="colSecStr" value="' + esc(p.colSecStr) + '" /></label>' +
        '<label>主梁截面 b×h (m)<input type="text" data-tp="beamSecStr" value="' + esc(p.beamSecStr) + '" /></label>' +
        '<label id="tpl-sd-lab">' + sdLab3 + '<input type="number" data-tp="slabD" step="0.5" value="' + p.slabD + '" /></label>' +
        '<label>楼面活载 L (kN/m²)<input type="number" data-tp="slabL" step="0.5" value="' + p.slabL + '" /></label>' +
      '</div>');
      h.push('<label class="chk" style="margin-top:6px"><input type="checkbox" data-tp="autoSlabSelfWeight" id="tpl-autosw"' + (p.autoSlabSelfWeight ? " checked" : "") + ' /> 自动考虑板自重（按 γ·t 计入 D，120mm C30 板自重 -3.0 kN/m²）</label>');
      h.push('<div class="pp-grid2" style="margin-top:6px">' +
        '<label>楼板导荷策略<select data-tp="slabLoadMode">' +
          '<option value="twoWay"' + (p.slabLoadMode === "twoWay" ? " selected" : "") + '>双向板 45° 导荷 (推荐)</option>' +
          '<option value="oneWayX"' + (p.slabLoadMode === "oneWayX" ? " selected" : "") + '>单向板 X</option>' +
          '<option value="oneWayY"' + (p.slabLoadMode === "oneWayY" ? " selected" : "") + '>单向板 Y</option>' +
          '<option value="femShell"' + (p.slabLoadMode === "femShell" ? " selected" : "") + '>有限元壳板 (shell)</option>' +
        '</select></label>' +
        '<label>主体材料<select data-tp="matKey">' + matOpts3 + '</select></label>' +
      '</div>');
    } else if (ui.tplType === "truss") {
      h.push('<div class="tpl-sec-ttl">空间网架参数</div>');
      h.push('<div class="pp-grid2">' +
        '<label>网架形式<select data-tp="pattern">' +
          '<option value="square"' + (p.pattern === "square" ? " selected" : "") + '>正放四角锥</option>' +
          '<option value="diag"' + (p.pattern === "diag" ? " selected" : "") + '>斜放四角锥</option>' +
        '</select></label>' +
        '<label>支承方式<select data-tp="support">' +
          '<option value="perimBot"' + (p.support === "perimBot" ? " selected" : "") + '>周边下弦支承</option>' +
          '<option value="cornerBot"' + (p.support === "cornerBot" ? " selected" : "") + '>四角下弦支承</option>' +
          '<option value="perimTop"' + (p.support === "perimTop" ? " selected" : "") + '>周边上弦支承</option>' +
        '</select></label>' +
        '<label>X 向网格数<input type="number" data-tp="nx" min="2" max="12" value="' + p.nx + '" /></label>' +
        '<label>Y 向网格数<input type="number" data-tp="ny" min="2" max="12" value="' + p.ny + '" /></label>' +
        '<label>网格尺寸 (m)<input type="number" data-tp="gridSize" step="0.5" value="' + p.gridSize + '" /></label>' +
        '<label>网架高度 (m)<input type="number" data-tp="depth" step="0.2" value="' + p.depth + '" /></label>' +
      '</div>');
    }

    // 自动关联总信息「0. 常用模式」预设
    var curModeId = ui.tplPresetMap[ui.tplType] || "rc_multi";
    var modesList = (window.FrameOverallReport && FrameOverallReport.listCommonModes)
      ? FrameOverallReport.listCommonModes()
      : [
          { id: "portal", name: "门刚" },
          { id: "rc_multi", name: "混凝土多高层" },
          { id: "steel_multi", name: "钢构多高层" },
          { id: "space_steel", name: "空间钢构" }
        ];
    var mOpts = modesList.map(function (m) {
      return '<option value="' + esc(m.id) + '"' + (m.id === curModeId ? ' selected' : '') + '>' + esc(m.name) + (m.tag ? (' (' + esc(m.tag) + ')') : '') + '</option>';
    }).join("");
    h.push('<div class="tpl-preset-box">' +
      '<div class="tpl-sec-ttl" style="margin-bottom:4px">⚙ 关联总信息常用模式</div>' +
      '<select id="tplPresetSelect" style="width:100%">' + mOpts + '</select>' +
      '<label class="chk" style="margin-top:5px"><input type="checkbox" id="tplApplyPresetChk"' + (ui.tplApplyPreset ? ' checked' : '') + ' /> 生成模型时自动应用该总信息预设（同步更新1~10页）</label>' +
    '</div>');

    body.innerHTML = h.join("");
    if ($("tplPresetSelect")) {
      $("tplPresetSelect").addEventListener("change", function () {
        ui.tplPresetMap[ui.tplType] = this.value;
      });
    }
    if ($("tplApplyPresetChk")) {
      $("tplApplyPresetChk").addEventListener("change", function () {
        ui.tplApplyPreset = this.checked;
      });
    }
    body.querySelectorAll("[data-tp]").forEach(function (inp) {
      var ev = (inp.tagName === "SELECT" || inp.type === "checkbox") ? "change" : "input";
      inp.addEventListener(ev, function () {
        var k = inp.getAttribute("data-tp");
        if (inp.type === "checkbox") {
          p[k] = inp.checked;
          if (k === "autoSlabSelfWeight" && ui.tplType === "frame3d") {
            var sdInp = body.querySelector('[data-tp="slabD"]');
            var sdLab = $("tpl-sd-lab");
            if (inp.checked && Math.abs(numVal(p.slabD, -5) - (-5)) < 1e-6) { p.slabD = -2.0; if (sdInp) { sdInp.value = "-2"; } }
            else if (!inp.checked && Math.abs(numVal(p.slabD, -2) - (-2)) < 1e-6) { p.slabD = -5.0; if (sdInp) { sdInp.value = "-5"; } }
            if (sdLab && sdLab.firstChild && sdLab.firstChild.nodeType === 3) {
              sdLab.firstChild.textContent = inp.checked ? "楼面附加恒载 D (kN/m²)" : "楼面总恒载 D (含自重)";
            }
          }
        }
        else if (inp.type === "number") { p[k] = parseFloat(inp.value); }
        else { p[k] = inp.value; }
        renderTemplatePreview();
      });
    });
    renderTemplatePreview();
  }

  function applyTemplateToModel() {
    if (!B) { return; }
    var p = TPL_PARAMS[ui.tplType];
    if (ui.tplType === "frame3d" && global.FrameYJK && typeof B.enterYJKWithProject === "function") {
      var parseList3 = function (s, fb) {
        var a = String(s || "").split(/[,，\s]+/).map(Number).filter(function (v) { return isFinite(v) && v >= 0.5; });
        return a.length ? a : fb;
      };
      var parseBxH3 = function (s, db, dh) {
        var parts = String(s || "").toLowerCase().split(/[x×*,，\s]+/).map(Number).filter(function (v) { return isFinite(v) && v > 0.05; });
        if (parts.length >= 2) { return { b: parts[0], h: parts[1] }; }
        if (parts.length === 1) { return { b: parts[0], h: parts[0] }; }
        return { b: db, h: dh };
      };
      var matSpecOf3 = function (k) {
        var key = String(k || "C30").toUpperCase();
        if (key === "Q235" || key === "Q345" || key === "Q355") { return { label: key, E: 2.06e8, nu: 0.30 }; }
        if (key === "AL6061") { return { label: "AL6061", E: 6.9e7, nu: 0.33 }; }
        if (key === "C25") { return { label: "C25", E: 2.80e7, nu: 0.20 }; }
        if (key === "C35") { return { label: "C35", E: 3.15e7, nu: 0.20 }; }
        if (key === "C40") { return { label: "C40", E: 3.25e7, nu: 0.20 }; }
        if (key === "C45") { return { label: "C45", E: 3.35e7, nu: 0.20 }; }
        if (key === "C50") { return { label: "C50", E: 3.45e7, nu: 0.20 }; }
        return { label: "C30", E: 3.0e7, nu: 0.20 };
      };
      var colS3 = parseBxH3(p.colSecStr, 0.5, 0.5);
      var bmS3 = parseBxH3(p.beamSecStr, 0.3, 0.6);
      var autoSw3 = !!p.autoSlabSelfWeight;
      var np3 = global.FrameYJK.createDefaultProject({
        xSpacings: parseList3(p.xSpacings, [6, 6]),
        ySpacings: parseList3(p.ySpacings, [6, 6]),
        stories: Math.max(1, parseInt(p.stories, 10) || 4),
        firstHeight: Math.max(0.5, numVal(p.firstH, 4.2)),
        typicalHeight: Math.max(0.5, numVal(p.storyH, 3.6)),
        colSec: { type: "rect", b: colS3.b, h: colS3.h },
        beamSec: { type: "rect", b: bmS3.b, h: bmS3.h },
        mat: matSpecOf3(p.matKey),
        slabD: numVal(p.slabD, autoSw3 ? -2.0 : -5.0),
        slabL: numVal(p.slabL, -2.0),
        autoSlabSelfWeight: autoSw3,
        slabLoadMode: p.slabLoadMode || "twoWay",
        slabAssumption: p.slabAssumption || "rigid"
      });
      if (ui.tplApplyPreset && typeof B.applyOverallPresetMode === "function") {
        B.applyOverallPresetMode(ui.tplPresetMap[ui.tplType] || "rc_multi");
      }
      closeTemplateModal();
      B.enterYJKWithProject(np3, "已按模板生成 " + np3.storyAssembly.length + " 层 YJK 模型。");
      renderAll();
      return;
    }
    if (B.D.modelMode === "yjk" && typeof B.setModelMode === "function") {
      B.setModelMode("free");
    }
    var geo = buildTemplateGeometry(ui.tplType, p);
    var targetDim = geo.is3d ? "3d" : "2d";

    if (ui.tplReplace) {
      B.resetFreeModel(targetDim);
    } else if (geo.is3d && B.D.dim !== "3d") {
      B.setDim("3d");
    }

    ensureLibraries();
    var maps = B.getMaps();

    // 为对应模板写入规范材料与截面到「定义」库
    var matId, colSecId, beamSecId, webSecId;
    if (ui.tplType === "portal") {
      matId = ensureMatInLib({ id: "Q345", name: "Q345", E: 2.06e8, nu: 0.30, isConc: false, rebar: "" });
      colSecId = ensureSecInLib({ name: "H500×250×8×14", type: "I", h: 0.50, b: 0.25, tw: 0.008, tf: 0.014 });
      beamSecId = ensureSecInLib({ name: "H450×220×8×12", type: "I", h: 0.45, b: 0.22, tw: 0.008, tf: 0.012 });
      webSecId = ensureSecInLib({ name: "Ø140", type: "circle", d: 0.14 });
    } else if (ui.tplType === "truss") {
      matId = ensureMatInLib({ id: "Q345", name: "Q345", E: 2.06e8, nu: 0.30, isConc: false, rebar: "" });
      colSecId = ensureSecInLib({ name: "Ø140", type: "circle", d: numVal(p.pipeD, 0.14) });
      beamSecId = colSecId;
      webSecId = ensureSecInLib({ name: "Ø114", type: "circle", d: Math.max(0.06, numVal(p.pipeD, 0.14) * 0.8) });
    } else {
      matId = ensureMatInLib({ id: "C30", name: "C30", E: 3.00e7, nu: 0.20, isConc: true, rebar: "HRB400" });
      var cb = Math.max(0.2, numVal(p.colB, 0.5));
      var bh = Math.max(0.25, numVal(p.beamH, 0.6));
      var bb = Math.max(0.15, numVal(p.beamB, 0.3));
      colSecId = ensureSecInLib({ name: "C" + Math.round(cb * 1000) + "×" + Math.round(cb * 1000), type: "rect", b: cb, h: cb });
      beamSecId = ensureSecInLib({ name: "B" + Math.round(bb * 1000) + "×" + Math.round(bh * 1000), type: "rect", b: bb, h: bh });
      webSecId = beamSecId;
    }

    var matObj = findMat(matId);
    var colSec = findSec(colSecId), beamSec = findSec(beamSecId), webSec = findSec(webSecId);

    var idMap = geo.nodes.map(function (n) {
      return B.addNode(n.x, n.z, n.bc, n.y).id;
    });

    geo.members.forEach(function (m) {
      var role = (m.role === "col") ? "col" : "beam";
      var nm = B.addMemberById(idMap[m.a], idMap[m.b], role);
      if (!nm) { return; }
      var useSec = (m.role === "col") ? colSec : ((m.role === "web" || m.role === "tie") ? webSec : beamSec);
      if (useSec) { maps.memSec[nm.id] = makeMemSecPayload(useSec); }
      if (matObj) {
        maps.memMat[nm.id] = makeMatPayload(matObj);
        if (matObj.isConc) {
          var rb = B.REBARS[matObj.rebar || "HRB400"] || { fyk: 400, fy: 360 };
          maps.memRebar[nm.id] = { grade: matObj.rebar || "HRB400", fyk: rb.fyk, fd: rb.fy };
        } else { delete maps.memRebar[nm.id]; }
      }
      if (ui.tplType === "truss") {
        maps.memReleases[nm.id] = { startM: true, endM: true };
      }
    });

    geo.areas.forEach(function (a) {
      var na = B.addAreaByIds(a.ids.map(function (idx) { return idMap[idx]; }), "shell");
      if (na && matObj) {
        maps.areaMat[na.id] = makeMatPayload(matObj);
        maps.areaSec[na.id] = { t: numVal(p.slabT, 0.12), kind: "shell-thick", libId: "S120" };
      }
    });

    if (ui.tplApplyPreset && typeof B.applyOverallPresetMode === "function") {
      var linkedMode = ui.tplPresetMap[ui.tplType] || "rc_multi";
      B.applyOverallPresetMode(linkedMode);
    }
    closeTemplateModal();
    B.rebuild();
    B.fitView();
    renderAll();
  }

  function openTemplateModal(initialType) {
    if (initialType && TPL_PARAMS[initialType]) { ui.tplType = initialType; }
    else if (B && B.D && B.D.modelMode === "yjk") { ui.tplType = "frame3d"; }
    var m = $("tplModal");
    if (!m) { return; }
    m.classList.remove("hidden");
    m.querySelectorAll("#tplTypeTabs button").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-tpl") === ui.tplType);
    });
    if ($("tplReplaceChk")) { $("tplReplaceChk").checked = ui.tplReplace; }
    renderTemplateParams();
  }

  function closeTemplateModal() {
    var m = $("tplModal");
    if (m) { m.classList.add("hidden"); }
  }

  function wireTemplateModal() {
    var m = $("tplModal");
    if (!m) { return; }
    if ($("tplModalClose")) { $("tplModalClose").onclick = closeTemplateModal; }
    if ($("btnTplCancel")) { $("btnTplCancel").onclick = closeTemplateModal; }
    if ($("btnTplApply")) { $("btnTplApply").onclick = applyTemplateToModel; }
    if ($("tplReplaceChk")) {
      $("tplReplaceChk").onchange = function () { ui.tplReplace = this.checked; };
    }
    m.querySelectorAll("#tplTypeTabs button").forEach(function (b) {
      b.onclick = function () {
        ui.tplType = b.getAttribute("data-tpl");
        m.querySelectorAll("#tplTypeTabs button").forEach(function (x) {
          x.classList.toggle("active", x === b);
        });
        renderTemplateParams();
      };
    });
    // 拖拽旋转 3D 预览
    var cv = $("tplPreviewCanvas");
    if (cv) {
      cv.addEventListener("mousedown", function (e) {
        ui.tplDrag = { x: e.clientX, y: e.clientY, yaw: ui.tplYaw, pitch: ui.tplPitch };
      });
      window.addEventListener("mousemove", function (e) {
        if (!ui.tplDrag) { return; }
        ui.tplYaw = ui.tplDrag.yaw + (e.clientX - ui.tplDrag.x) * 0.01;
        ui.tplPitch = Math.max(-1.2, Math.min(1.2, ui.tplDrag.pitch + (e.clientY - ui.tplDrag.y) * 0.01));
        renderTemplatePreview();
      });
      window.addEventListener("mouseup", function () { ui.tplDrag = null; });
    }
  }

  function renderAll() {
    if (!B) { return; }
    if (B.D.modelMode !== "yjk") {
      _defineTargetHost = $("host-model-define");
      _defineOnChange = null;
      renderDefineTab(_defineTargetHost);
    } else if (_defineTargetHost && _defineTargetHost.isConnected) {
      renderDefineTab(_defineTargetHost);
    }
    renderPropTab();
    renderEditTab();
    syncEditRibbonBtns();
    if (_defineOnChange) { try { _defineOnChange(); } catch (e) {} }
  }

  function onModeChange(mode) {
    if (!B || B.D.modelMode === "yjk" || B.D.menu !== "model") { return; }
    if (mode === "node" || mode === "member" || mode === "plane" || mode === "shell") {
      if (B.D.modelSub !== "prop") { B.setModelSub("prop"); }
    }
    renderPropTab();
    syncEditRibbonBtns();
  }

  function onSelectionChange() {
    if (!B || B.D.modelMode === "yjk") { return; }
    renderPropTab();
    if (B.D.modelSub === "edit") { renderEditTab(); }
  }

  function init(bridge) {
    B = bridge;
    ensureLibraries();
    wireTemplateModal();

    // 绑定左侧「模板」按钮
    if ($("btn-model-template")) {
      $("btn-model-template").addEventListener("click", function () { openTemplateModal(); });
    }
    // 绑定顶栏「移动 / 复制 / 镜像」快捷按钮（直达编辑子面板）
    document.querySelectorAll('#ribbonBar [data-medit]').forEach(function (btn) {
      btn.addEventListener("click", function () {
        openEditOp(btn.getAttribute("data-medit"));
      });
    });

    renderAll();
  }

  global.FrameModelUI = {
    init: init,
    renderAll: renderAll,
    renderDefineTab: renderDefineTab,
    renderPropTab: renderPropTab,
    renderEditTab: renderEditTab,
    openEditOp: openEditOp,
    openTemplateModal: openTemplateModal,
    closeTemplateModal: closeTemplateModal,
    onModeChange: onModeChange,
    onSelectionChange: onSelectionChange,
    getDefaultNodeBc: getDefaultNodeBc,
    applyCreateDefaultsForMember: applyCreateDefaultsForMember,
    applyCreateDefaultsForArea: applyCreateDefaultsForArea,
    syncEditRibbonBtns: syncEditRibbonBtns,
    ensureLibraries: ensureLibraries,
    renderDefineInto: renderDefineInto,
    renderCompactSecHTML: renderCompactSecHTML,
    bindCompactSecEvents: bindCompactSecEvents,
    readCompactSec: readCompactSec,
    secOptionsHTML: secOptionsHTML,
    matOptionsHTML: matOptionsHTML,
    areaSecOptionsHTML: areaSecOptionsHTML,
    bcPresetOptionsHTML: bcPresetOptionsHTML,
    renderNodeBcCardHTML: renderNodeBcCardHTML,
    bindNodeBcCardEvents: bindNodeBcCardEvents,
    findSec: findSec,
    findMat: findMat,
    findAreaSec: findAreaSec,
    ensureSecInLib: ensureSecInLib,
    ensureMatInLib: ensureMatInLib,
    makeMemSecPayload: makeMemSecPayload,
    makeMatPayload: makeMatPayload,
    matchSecIdForObj: matchSecIdForObj,
    matchMatIdForObj: matchMatIdForObj,
    secDesc: secDesc
  };
})(window);
