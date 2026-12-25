/* FrameLab 专业工程扩展工具集：
 * 1) GB 50007 柱下独立基础简算与选型闭环
 * 2) 设计面板超限构件排行（点击直达高亮+计算书）
 * 3) SAP2000 风格表格化批量编辑 + Excel TSV 复制/粘贴 + 审图数据包导出
 * 4) 设计方案快照 A/B 对比（周期/位移角/超限数/含钢量增量 Diff）
 */
(function (global) {
  "use strict";

  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function fx(v, d) {
    return isFinite(v) ? Number(v).toFixed(d == null ? 2 : d) : "—";
  }

  function downloadCsv(filename, rows) {
    var lines = rows.map(function (r) {
      return r.map(function (cell) {
        var s = String(cell == null ? "" : cell);
        if (s.indexOf(",") >= 0 || s.indexOf('"') >= 0 || s.indexOf("\n") >= 0) {
          return '"' + s.replace(/"/g, '""') + '"';
        }
        return s;
      }).join(",");
    });
    var bom = "\uFEFF" + lines.join("\r\n");
    var blob = new Blob([bom], { type: "text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 200);
  }

  /* ================= 1. GB 50007-2011 柱下独立基础设计、设置、详算书与批量输出 ================= */
  var CONC_FT = { C25: 1.27, C30: 1.43, C35: 1.57, C40: 1.71, C45: 1.80 };
  var CONC_FC = { C25: 11.9, C30: 14.3, C35: 16.7, C40: 19.1, C45: 21.1 };
  var REBAR_FY = { HRB335: 300, HRB400: 360, HRB500: 435 };

  function defaultFoundationConfig(cfg) {
    cfg = cfg || {};
    var numOr = function (v, d) { var n = Number(v); return (v === "" || v == null || !isFinite(n)) ? d : n; };
    return {
      fa: Math.max(50, numOr(cfg.fa, 180)),                    // 地基承载力特征值 fak (kPa)
      depth: Math.max(0.4, numOr(cfg.depth, 1.5)),             // 基础埋深 d (m，自室外地坪至基底)
      groundElev: numOr(cfg.groundElev, 0.0),                  // 室外地坪标高 (m，相对±0.00)
      pedTopElev: numOr(cfg.pedTopElev, 0.30),                 // 短柱顶标高 / 钢柱荷载作用标高 (m)
      pedMargin: Math.max(0.05, numOr(cfg.pedMargin, 0.15)),   // 短柱每侧外包余量 (m，用于自动估算短柱截面)
      cushionT: Math.max(0, numOr(cfg.cushionT, 100)),         // 素砼垫层厚度 (mm)
      gammaG: Math.max(15, numOr(cfg.gammaG, 20.0)),           // 基础及回填土平均重度 (kN/m³)
      useBearingCorr: cfg.useBearingCorr !== false,            // 是否启用 GB 50007 §5.2.4 深度宽度修正（默认启用，与工具箱一致）
      gammaM: Math.max(10, numOr(cfg.gammaM, 18.2)),           // 基底以上土加权平均重度 (kN/m³)
      gammaW: Math.max(10, numOr(cfg.gammaW, 19.0)),           // 基底以下土重度 (kN/m³)
      etaB: Math.max(0, numOr(cfg.etaB, 0.3)),                 // 宽度修正系数 ηb
      etaD: Math.max(0, numOr(cfg.etaD, 1.6)),                 // 埋深修正系数 ηd
      zetaA: Math.max(1.0, numOr(cfg.zetaA, 1.0)),             // 地震承载力调整系数 ζa (GB 50011 §4.2.3)
      maxUtil: Math.max(0.5, Math.min(1.0, numOr(cfg.maxUtil, 0.95))), // 自动选型目标最大利用率（默认0.95，验算限值仍为1.0）
      conc: CONC_FT[cfg.conc] ? cfg.conc : "C30",              // 基础混凝土等级
      rebar: REBAR_FY[cfg.rebar] ? cfg.rebar : "HRB400",       // 底板受力筋等级
      cover: Math.max(35, numOr(cfg.cover, 40)),               // 底板保护层厚度 (mm，有垫层40~50)
      loadFactor: Math.max(1.0, numOr(cfg.loadFactor, 1.35)),  // 标准值->基本组合系数（无独立ULS时）
      footingType: cfg.footingType === "sloped" ? "sloped" : "stepped", // 阶梯型 / 锥型
      hEdge: Math.max(0.20, numOr(cfg.hEdge, 0.25)),           // 锥形边缘高度 (m)
      minH: Math.max(0.30, numOr(cfg.minH, 0.40)),             // 最小基础高度 (m)
      stepSize: Math.max(0.05, numOr(cfg.stepSize, 0.10)),     // 平面尺寸模数 (m)
      allowZeroStress: cfg.allowZeroStress === "25pct" ? "25pct" : "none", // "none"不允许 | "25pct"允许≤25%
      limitAspect: cfg.limitAspect !== false,                  // 是否限制基础长宽比（默认启用）
      maxAspect: Math.max(1.0, Math.min(5.0, numOr(cfg.maxAspect, 2.0))), // 最大允许长宽比 max(B/L,L/B)，默认 2:1
      extraNk: numOr(cfg.extraNk, 0),                          // 附加竖向力标准值 (kN，如窗下坎墙/地梁)
      extraMxk: numOr(cfg.extraMxk, 0),                        // 附加 X 向弯矩 (kN·m)
      extraMyk: numOr(cfg.extraMyk, 0),                        // 附加 Y 向弯矩 (kN·m)
      extraVxk: numOr(cfg.extraVxk, 0),                        // 附加 X 向水平力 (kN)
      extraVyk: numOr(cfg.extraVyk, 0),                        // 附加 Y 向水平力 (kN)
      useEnvelope: cfg.useEnvelope !== false
    };
  }

  function pickFootingBar(asNeedMm2PerM, manualSpec) {
    var dias = [10, 12, 14, 16, 18, 20, 22, 25];
    var gaps = [200, 180, 150, 140, 120, 100];
    if (manualSpec && manualSpec.d > 0 && manualSpec.s > 0) {
      var md = Number(manualSpec.d), ms = Number(manualSpec.s);
      var ma = (Math.PI * md * md / 4) * (1000 / ms);
      return { d: md, s: ms, area: ma, text: "Φ" + md + "@" + ms, manual: true };
    }
    var need = Math.max(asNeedMm2PerM || 0, 300); // 构造下限约 Φ10@200~Φ12@200
    for (var i = 1; i < dias.length; i++) {
      for (var j = 0; j < gaps.length; j++) {
        var area = (Math.PI * dias[i] * dias[i] / 4) * (1000 / gaps[j]);
        if (area >= need) {
          return { d: dias[i], s: gaps[j], area: area, text: "Φ" + dias[i] + "@" + gaps[j], manual: false };
        }
      }
    }
    return { d: 25, s: 100, area: (Math.PI * 625 / 4) * 10, text: "Φ25@100", manual: false };
  }

  // 解析某节点在单个求解结果 ana 中的带符号「柱脚作用于基础」内力
  // solver.js 2D/3D 已统一为 SAP2000 右手系 (X右 / Y里 / Z上, reactions.coordSys="RHS-XYZ")：
  //   N=+rz, Vx=-rx, Vy=-ry, Mx=-rmx, My=-rmy；剪力至基底附加弯矩统一满足 r×F：ΔMx = -Vy·h臂，ΔMy = +Vx·h臂
  function readNodeReaction(r, is3D) {
    if (!r || typeof r !== "object") { return null; }
    var rx = Number(r.rx != null ? r.rx : (r.Rx != null ? r.Rx : (r.Fx || 0)));
    var ry = Number(r.ry != null ? r.ry : (r.Ry != null ? r.Ry : 0));
    var rz = Number(r.rz != null ? r.rz : (r.Rz != null ? r.Rz : (r.Fz != null ? r.Fz : 0)));
    var rmx = Number(r.rmx != null ? r.rmx : (r.Mx || 0));
    var rmy = Number(r.rmy != null ? r.rmy : (r.My || 0));
    var rmz = Number(r.rmz != null ? r.rmz : (r.Mz != null ? r.Mz : (r.M || 0)));
    var N_vert = is3D ? rz : (Math.abs(rz) >= Math.abs(ry) ? rz : ry);
    var Vx_val = -rx;
    var Vy_val = is3D ? -ry : 0;
    var Mx_val = is3D ? -rmx : 0;
    var My_val = is3D ? -rmy : (Math.abs(rmy) >= Math.abs(rmz) ? -rmy : -rmz);
    if (!is3D && Math.abs(rmx) > Math.abs(My_val)) { My_val = -rmx; }
    return {
      N: N_vert, Vx: Vx_val, Vy: Vy_val, Mx: Mx_val, My: My_val,
      Mxk: Math.abs(Mx_val), Myk: Math.abs(My_val),
      raw: r
    };
  }

  function extractBaseReactions(model, ana, memSec, caseAnas, combos, dimHint) {
    var list = [];
    if (!model || !model.nodes) { return list; }
    // 修复：2D X-Z 门式刚架节点同样有 z>0（檐高），不能仅靠 z≠0 判 3D！
    var is3D;
    if (dimHint === true || dimHint === "3d") { is3D = true; }
    else if (dimHint === false || dimHint === "2d") { is3D = false; }
    else if (model.is3D != null) { is3D = !!model.is3D; }
    else if (model.dim === "3d" || model.dim === "2d") { is3D = model.dim === "3d"; }
    else {
      var hasY = model.nodes.some(function (n) { return Math.abs(Number(n.y || 0)) > 1e-6; });
      var hasZ = model.nodes.some(function (n) { return Math.abs(Number(n.z || 0)) > 1e-6; });
      is3D = hasY && hasZ;
    }

    function reacMapOf(oneAna) {
      if (!oneAna) { return {}; }
      if (oneAna.reactions && oneAna.reactions.byNode) { return oneAna.reactions.byNode; }
      if (oneAna.reac) {
        if (Array.isArray(oneAna.reac)) {
          var mm = {};
          oneAna.reac.forEach(function (rr) { if (rr && rr.id != null) { mm[rr.id] = rr; } });
          return mm;
        }
        return oneAna.reac;
      }
      return {};
    }

    var primaryMap = reacMapOf(ana);
    var colSecByNode = {};
    (model.members || []).forEach(function (m) {
      var s = (memSec || {})[m.id];
      if (!s) { return; }
      var na = m.i != null ? m.i : m.a;
      var nb = m.j != null ? m.j : m.b;
      if (na != null) { colSecByNode[na] = colSecByNode[na] || s; }
      if (nb != null) { colSecByNode[nb] = colSecByNode[nb] || s; }
    });

    // 读取所有启用的规范组合：SLS-k 用于承载力/零应力区，ULS 用于冲切/受弯配筋/短柱受压
    var allEnabled = (combos || []).filter(function (cb) { return cb && cb.enabled !== false && cb.factors; });
    var slsCombos = allEnabled.filter(function (cb) { return cb.category === "SLS-k"; });
    var ulsCombos = allEnabled.filter(function (cb) { return cb.category === "ULS"; });
    var caseKeys = (caseAnas && typeof caseAnas === "object") ? Object.keys(caseAnas).filter(function (k) {
      return caseAnas[k] && (caseAnas[k].reactions || caseAnas[k].reac);
    }) : [];

    // 展开某个规范组合在该支座节点上的带符号反力候选（含反应谱 ± 展开）
    function evalComboAtNode(cb, nodeId) {
      var sRx = 0, sRy = 0, sRz = 0, sMx = 0, sMy = 0, sMz = 0;
      var spTerms = [];
      var hit = false;
      Object.keys(cb.factors).forEach(function (ck) {
        var fac = Number(cb.factors[ck]) || 0;
        if (!fac || !caseAnas[ck]) { return; }
        var rm = reacMapOf(caseAnas[ck])[nodeId];
        if (!rm) { return; }
        hit = true;
        var aRx = fac * Number(rm.rx || 0), aRy = fac * Number(rm.ry || 0), aRz = fac * Number(rm.rz || 0);
        var aMx = fac * Number(rm.rmx || 0), aMy = fac * Number(rm.rmy || 0), aMz = fac * Number(rm.rmz || 0);
        if (caseAnas[ck].isSpectrum) {
          spTerms.push({ rx: Math.abs(aRx), ry: Math.abs(aRy), rz: Math.abs(aRz), rmx: Math.abs(aMx), rmy: Math.abs(aMy), rmz: Math.abs(aMz), ck: ck });
        } else {
          sRx += aRx; sRy += aRy; sRz += aRz; sMx += aMx; sMy += aMy; sMz += aMz;
        }
      });
      if (!hit) { return []; }
      var baseName = cb.name || cb.id || cb.category || "组合";
      var out = [];
      if (!spTerms.length) {
        var rc = readNodeReaction({ rx: sRx, ry: sRy, rz: sRz, rmx: sMx, rmy: sMy, rmz: sMz }, is3D);
        rc.caseName = baseName;
        rc.comboId = cb.id || baseName;
        rc.category = cb.category || "SLS-k";
        rc.seismic = !!cb.seismic;
        rc.isFallback = false;
        out.push(rc);
      } else {
        // 反应谱无符号：取主方向 ± 展开，并同步考虑竖向 ± 组合以覆盖最大受压、最大弯矩与上拔
        var signs = [
          { sv: 1, sh: 1, tag: "(+E)" },
          { sv: -1, sh: -1, tag: "(-E)" },
          { sv: -1, sh: 1, tag: "(+Eh,-Ev)" },
          { sv: 1, sh: -1, tag: "(-Eh,+Ev)" }
        ];
        signs.forEach(function (sg) {
          var tRx = sRx, tRy = sRy, tRz = sRz, tMx = sMx, tMy = sMy, tMz = sMz;
          spTerms.forEach(function (sp) {
            tRx += sg.sh * sp.rx; tRy += sg.sh * sp.ry; tRz += sg.sv * sp.rz;
            tMx += sg.sh * sp.rmx; tMy += sg.sh * sp.rmy; tMz += sg.sh * sp.rmz;
          });
          var rcS = readNodeReaction({ rx: tRx, ry: tRy, rz: tRz, rmx: tMx, rmy: tMy, rmz: tMz }, is3D);
          rcS.caseName = baseName + sg.tag;
          rcS.comboId = cb.id || baseName;
          rcS.category = cb.category || "ULS";
          rcS.seismic = true;
          rcS.isFallback = false;
          out.push(rcS);
        });
      }
      return out;
    }

    model.nodes.forEach(function (n) {
      var sup = n.sup || n.support;
      var bc = n.bc || n.fix || null;
      var hasSup = (sup && sup !== "free" && sup !== "none") ||
        !!(bc && (bc.ux || bc.uy || bc.uz || bc.rx || bc.ry || bc.rz || bc.z || bc.y)) ||
        !!primaryMap[n.id];
      if (!hasSup) { return; }

      var slsCands = [];
      if (slsCombos.length && caseKeys.length) {
        slsCombos.forEach(function (cb) {
          evalComboAtNode(cb, n.id).forEach(function (rc) { slsCands.push(rc); });
        });
      }
      var hasRealSls = slsCands.length > 0;
      if (!slsCands.length && caseKeys.length) {
        caseKeys.forEach(function (ck) {
          if (caseAnas[ck].isSpectrum) { return; }
          var rm = reacMapOf(caseAnas[ck])[n.id];
          if (!rm) { return; }
          var rc = readNodeReaction(rm, is3D);
          rc.caseName = ck; rc.comboId = ck; rc.category = "CASE"; rc.seismic = false; rc.isFallback = true;
          slsCands.push(rc);
        });
      }
      if (!slsCands.length) {
        var rc0 = readNodeReaction(primaryMap[n.id] || {}, is3D) || { N: 0, Vx: 0, Vy: 0, Mx: 0, My: 0, Mxk: 0, Myk: 0 };
        rc0.caseName = "当前工况"; rc0.comboId = "CUR"; rc0.category = "CUR"; rc0.seismic = false; rc0.isFallback = true;
        slsCands.push(rc0);
      }

      var ulsCands = [];
      if (ulsCombos.length && caseKeys.length) {
        ulsCombos.forEach(function (cb) {
          evalComboAtNode(cb, n.id).forEach(function (rc) { ulsCands.push(rc); });
        });
      }
      var hasRealUls = ulsCands.length > 0;

      // 初始摘要控制点（后续 designFoundations 会逐组做真实应力/冲切/配筋包络并覆盖！）
      var ctrl = slsCands[0];
      var minN = slsCands[0].N;
      slsCands.forEach(function (cd) {
        if (cd.N < minN) { minN = cd.N; }
        var scCd = Math.max(0, cd.N) + Math.hypot(cd.Mx, cd.My) * 1.5;
        var scCt = Math.max(0, ctrl.N) + Math.hypot(ctrl.Mx, ctrl.My) * 1.5;
        if (scCd > scCt) { ctrl = cd; }
      });
      var sec = colSecByNode[n.id] || { b: 0.4, h: 0.4 };
      list.push({
        nodeId: n.id,
        x: Number(n.x || 0), y: Number(n.y || 0), z: Number(n.z || 0),
        is3D: is3D,
        isFixed: !!(bc && (bc.rx || bc.ry || bc.rz)),
        Nk: Math.max(10, Math.abs(ctrl.N)),
        Nraw: ctrl.N,
        isUplift: minN < -1e-3,
        minN: minN,
        Mxk: Math.abs(ctrl.Mx),
        Myk: Math.abs(ctrl.My),
        Vk: Math.hypot(ctrl.Vx, ctrl.Vy),
        Vxk: ctrl.Vx,
        Vyk: ctrl.Vy,
        ctrlCase: ctrl.caseName,
        candidates: slsCands,
        slsCandidates: slsCands,
        ulsCandidates: ulsCands,
        hasRealSls: hasRealSls,
        hasRealUls: hasRealUls,
        colB: Math.max(0.15, Number(sec.b || sec.d || 0.4)),
        colH: Math.max(0.15, Number(sec.h || sec.d || 0.4))
      });
    });
    return list;
  }

  // GB 50007 §5.2.2 基底压应力与零应力区精确求解（支持单向解析解 + 双向偏心 24×24 无拉力数值积分）
  function solveBasePressure(Ftot, Mxk, Myk, B, L) {
    var A = B * L;
    var Wx = B * L * L / 6;   // 绕 X 轴（Mx 作用方向沿 L）
    var Wy = L * B * B / 6;   // 绕 Y 轴（My 作用方向沿 B）
    var absMx = Math.abs(Mxk), absMy = Math.abs(Myk);
    if (Ftot <= 1e-6) {
      return {
        method: "uplift", pk: Ftot / A, Wx: Wx, Wy: Wy, ex: 99, ey: 99,
        pmax: 0, pmin: 0, zeroStressPct: 100, aEff: 0, lComp: 0, bComp: 0,
        fullContact: false, converged: false,
        plane: { p0: 0, gx: 0, gy: 0 }
      };
    }
    var pk = Ftot / A;
    var ex = absMy / Ftot; // 沿 B 方向偏心
    var ey = absMx / Ftot; // 沿 L 方向偏心
    var pmaxLin = pk + absMx / Wx + absMy / Wy;
    var pminLin = pk - absMx / Wx - absMy / Wy;

    if (pminLin >= -1e-6) {
      return {
        method: "linear", pk: pk, Wx: Wx, Wy: Wy, ex: ex, ey: ey,
        pmax: pmaxLin, pmin: Math.max(0, pminLin),
        zeroStressPct: 0, aEff: null, lComp: L, bComp: B,
        fullContact: true, converged: true,
        plane: {
          p0: pk,
          gx: absMy / (L * B * B * B / 12),
          gy: absMx / (B * L * L * L / 12)
        }
      };
    }

    // 单向偏心解析解（三角形重分布：pkmax = 2·Ftot/(3·b_perp·a)，零应力区 = (dim - 3a)/dim）
    if (ex < 1e-4 || ey < 1e-4) {
      var isAlongL = ey >= ex;
      var dimMain = isAlongL ? L : B;
      var dimPerp = isAlongL ? B : L;
      var eMain = isAlongL ? ey : ex;
      var a = dimMain * 0.5 - eMain;
      if (a <= 1e-4) {
        return {
          method: "uniaxial_uplift", pk: pk, Wx: Wx, Wy: Wy, ex: ex, ey: ey,
          pmax: 99999, pmin: 0, zeroStressPct: 100, aEff: 0,
          lComp: isAlongL ? 0 : L, bComp: isAlongL ? B : 0,
          fullContact: false, converged: false, axis: isAlongL ? "L" : "B",
          plane: { p0: 0, gx: 0, gy: 0 }
        };
      }
      var lComp = Math.min(dimMain, 3 * a);
      var z0Pct = Math.max(0, (dimMain - 3 * a) / dimMain * 100);
      var pmaxTri = (2 * Ftot) / (3 * dimPerp * a);
      var gSlope = pmaxTri / lComp;
      var p0Tri = pmaxTri - gSlope * (dimMain * 0.5);
      return {
        method: "uniaxial_uplift", pk: pk, Wx: Wx, Wy: Wy, ex: ex, ey: ey,
        pmax: pmaxTri, pmin: 0, zeroStressPct: z0Pct, aEff: a,
        lComp: isAlongL ? lComp : L, bComp: isAlongL ? B : lComp,
        fullContact: false, converged: true, axis: isAlongL ? "L" : "B",
        plane: {
          p0: p0Tri,
          gx: isAlongL ? 0 : gSlope,
          gy: isAlongL ? gSlope : 0
        }
      };
    }

    // 双向偏心无拉力接触平面求解：p(x,y) = max(0, p0 + gx·x + gy·y)
    var NX = 24, NY = 24;
    var dx = B / NX, dy = L / NY, dA = dx * dy;
    var p0 = pk, gx = absMy / (L * B * B * B / 12), gy = absMx / (B * L * L * L / 12);
    var targetX = absMy, targetY = absMx;
    var converged = false, pMaxOut = pmaxLin, zPct = 0;

    function solve3x3(J, rhs) {
      var M = [
        [J[0][0], J[0][1], J[0][2], rhs[0]],
        [J[1][0], J[1][1], J[1][2], rhs[1]],
        [J[2][0], J[2][1], J[2][2], rhs[2]]
      ];
      for (var k = 0; k < 3; k++) {
        var piv = k;
        for (var r = k + 1; r < 3; r++) { if (Math.abs(M[r][k]) > Math.abs(M[piv][k])) { piv = r; } }
        if (Math.abs(M[piv][k]) < 1e-12) { return null; }
        var tmp = M[k]; M[k] = M[piv]; M[piv] = tmp;
        for (var r2 = k + 1; r2 < 3; r2++) {
          var f = M[r2][k] / M[k][k];
          for (var c2 = k; c2 < 4; c2++) { M[r2][c2] -= f * M[k][c2]; }
        }
      }
      var sol = [0, 0, 0];
      for (var i = 2; i >= 0; i--) {
        var s = M[i][3];
        for (var j = i + 1; j < 3; j++) { s -= M[i][j] * sol[j]; }
        sol[i] = s / M[i][i];
      }
      return sol;
    }

    for (var it = 0; it < 40; it++) {
      var sF = 0, sMx = 0, sMy = 0, zeroCnt = 0, pm = 0;
      var j00 = 0, j01 = 0, j02 = 0, j11 = 0, j12 = 0, j22 = 0;
      for (var ix = 0; ix < NX; ix++) {
        var x = -B * 0.5 + (ix + 0.5) * dx;
        for (var iy = 0; iy < NY; iy++) {
          var y = -L * 0.5 + (iy + 0.5) * dy;
          var p = p0 + gx * x + gy * y;
          if (p > 0) {
            if (p > pm) { pm = p; }
            sF += p * dA; sMx += p * x * dA; sMy += p * y * dA;
            j00 += dA; j01 += x * dA; j02 += y * dA;
            j11 += x * x * dA; j12 += x * y * dA; j22 += y * y * dA;
          } else {
            zeroCnt++;
          }
        }
      }
      pMaxOut = pm;
      zPct = zeroCnt / (NX * NY) * 100;
      var r0 = Ftot - sF, r1 = targetX - sMx, r2 = targetY - sMy;
      var relErr = Math.max(Math.abs(r0) / Math.max(Ftot, 1), Math.abs(r1) / Math.max(targetX, Ftot * 0.05), Math.abs(r2) / Math.max(targetY, Ftot * 0.05));
      if (relErr < 0.005) { converged = true; break; }
      var sol = solve3x3([[j00, j01, j02], [j01, j11, j12], [j02, j12, j22]], [r0, r1, r2]);
      if (!sol) { break; }
      p0 += 0.85 * sol[0]; gx += 0.85 * sol[1]; gy += 0.85 * sol[2];
    }
    return {
      method: "biaxial_uplift", pk: pk, Wx: Wx, Wy: Wy, ex: ex, ey: ey,
      pmax: pMaxOut, pmin: 0, zeroStressPct: zPct, aEff: null,
      lComp: null, bComp: null,
      fullContact: false, converged: converged,
      plane: { p0: p0, gx: gx, gy: gy }
    };
  }

  // 根据无拉力压力分布平面 press.plane 精确数值积分任意受压梯形冲切力与悬挑弯矩（GB 50007 §8.2.8 / §8.2.11）
  // offsetStress = γG·d：当传含自重总压应力平面时，净反力取 max(0, p_tot(x,y) - γG·d)
  function integrateFootingEffects(press, B, L, effColB, effColH, h0, offsetStress) {
    var pl = (press && press.plane) ? press.plane : { p0: 0, gx: 0, gy: 0 };
    var off = offsetStress > 0 ? offsetStress : 0;
    function pAt(x, y) { var v = pl.p0 + pl.gx * x + pl.gy * y; if (v <= 0) { return 0; } var vn = v - off; return vn > 0 ? vn : 0; }
    var N = 16;

    // 冲切力 FlX（x ∈ [effColB/2 + h0, B/2]，45° 展开梯形）
    var xStart = effColB * 0.5 + h0, FlX = 0, AlX = 0;
    var atX = Math.min(L, effColH + 2 * h0), abX = effColH, amX = 0.5 * (atX + abX);
    if (xStart < B * 0.5 - 1e-6) {
      var dxP = (B * 0.5 - xStart) / N;
      for (var i = 0; i < N; i++) {
        var xi = xStart + (i + 0.5) * dxP;
        var halfW = Math.min(L * 0.5, effColH * 0.5 + (xi - effColB * 0.5));
        var dyP = (2 * halfW) / N;
        for (var j = 0; j < N; j++) {
          var yj = -halfW + (j + 0.5) * dyP;
          FlX += pAt(xi, yj) * dxP * dyP;
          AlX += dxP * dyP;
        }
      }
    }
    // 冲切力 FlY（y ∈ [effColH/2 + h0, L/2]，45° 展开梯形）
    var yStart = effColH * 0.5 + h0, FlY = 0, AlY = 0;
    var atY = Math.min(B, effColB + 2 * h0), abY = effColB, amY = 0.5 * (atY + abY);
    if (yStart < L * 0.5 - 1e-6) {
      var dyQ = (L * 0.5 - yStart) / N;
      for (var j2 = 0; j2 < N; j2++) {
        var yj2 = yStart + (j2 + 0.5) * dyQ;
        var halfWX = Math.min(B * 0.5, effColB * 0.5 + (yj2 - effColH * 0.5));
        var dxQ = (2 * halfWX) / N;
        for (var i2 = 0; i2 < N; i2++) {
          var xi2 = -halfWX + (i2 + 0.5) * dxQ;
          FlY += pAt(xi2, yj2) * dxQ * dyQ;
          AlY += dxQ * dyQ;
        }
      }
    }

    // 柱墩/短柱外缘单位宽度悬挑弯矩（沿 L 向受弯 Mx1 → 配沿 L 筋；沿 B 向受弯 My1 → 配沿 B 筋）
    var cantX = Math.max(0.05, (L - effColH) * 0.5);
    var cantY = Math.max(0.05, (B - effColB) * 0.5);
    var Mx1Sum = 0, My1Sum = 0;
    if (L > effColH + 1e-6) {
      var dyM = cantX / N, dxM = B / N;
      for (var jm = 0; jm < N; jm++) {
        var ym = effColH * 0.5 + (jm + 0.5) * dyM;
        var armY = ym - effColH * 0.5;
        for (var im = 0; im < N; im++) {
          var xm = -B * 0.5 + (im + 0.5) * dxM;
          Mx1Sum += pAt(xm, ym) * armY * dxM * dyM;
        }
      }
    }
    if (B > effColB + 1e-6) {
      var dxN = cantY / N, dyN = L / N;
      for (var in2 = 0; in2 < N; in2++) {
        var xn = effColB * 0.5 + (in2 + 0.5) * dxN;
        var armX = xn - effColB * 0.5;
        for (var jn = 0; jn < N; jn++) {
          var yn = -L * 0.5 + (jn + 0.5) * dyN;
          My1Sum += pAt(xn, yn) * armX * dxN * dyN;
        }
      }
    }
    return {
      FlX: FlX, AlX: AlX, amX: amX, atX: atX, abX: abX, pnAvgX: AlX > 1e-6 ? (FlX / AlX) : 0,
      FlY: FlY, AlY: AlY, amY: amY, atY: atY, abY: abY, pnAvgY: AlY > 1e-6 ? (FlY / AlY) : 0,
      cantX: cantX, cantY: cantY,
      Mx1: B > 1e-6 ? (Mx1Sum / B) : 0,
      My1: L > 1e-6 ? (My1Sum / L) : 0
    };
  }

  function designFoundations(args) {
    args = args || {};
    var gCfg = defaultFoundationConfig(args);
    var ovMap = (args.overrides && typeof args.overrides === "object") ? args.overrides : {};
    var dimHint = args.is3D != null ? args.is3D : (args.dim != null ? args.dim : (args.state && args.state.dim));
    var bases = extractBaseReactions(args.model, args.ana, args.memSec, args.caseAnas, args.combos, dimHint);
    var ceil50 = function (m) { return +(Math.ceil(Math.max(0.05, m) / 0.05) * 0.05).toFixed(2); };

    var results = bases.map(function (b) {
      var ov = ovMap[b.nodeId] || {};
      var ovNum = function (v, def) { var n = Number(v); return (v === "" || v == null || !isFinite(n)) ? def : n; };
      var fak = Math.max(50, ovNum(ov.fa, gCfg.fa));
      var depth = Math.max(0.4, ovNum(ov.depth, gCfg.depth));
      var groundElev = ovNum(ov.groundElev, gCfg.groundElev);
      var baseElev = groundElev - depth;
      var pedTopElev = ovNum(ov.pedTopElev, gCfg.pedTopElev);
      var hArm = Math.max(0, pedTopElev - baseElev); // 剪力至基底力臂 (m)
      var gammaG = gCfg.gammaG;
      var conc = CONC_FT[ov.conc] ? ov.conc : gCfg.conc;
      var rebar = REBAR_FY[ov.rebar] ? ov.rebar : gCfg.rebar;
      var cover = Math.max(35, ovNum(ov.cover, gCfg.cover));
      var ft = CONC_FT[conc] || 1.43;
      var fc = CONC_FC[conc] || 14.3;
      var fy = REBAR_FY[rebar] || 360;
      var loadFactor = gCfg.loadFactor;
      var footingType = (ov.footingType === "sloped" || ov.footingType === "stepped") ? ov.footingType : gCfg.footingType;
      var allowZero = (ov.allowZeroStress === "25pct" || ov.allowZeroStress === "none") ? ov.allowZeroStress : gCfg.allowZeroStress;
      var maxZeroLim = allowZero === "25pct" ? 25.0 : 0.0;
      var locked = !!(ov.locked && Number(ov.B) > 0.3 && Number(ov.L) > 0.3);
      var mod = gCfg.stepSize;

      // 短柱尺寸（按钢/砼柱截面 + 每侧外包余量自动估算，最小 400×400，可单独调整）
      var pedBAuto = Math.max(0.40, ceil50(b.colB + 2 * gCfg.pedMargin));
      var pedHAuto = Math.max(0.40, ceil50(b.colH + 2 * gCfg.pedMargin));
      var pedB = (ov.pedB != null && Number(ov.pedB) > 0.15) ? Number(ov.pedB) : pedBAuto;
      var pedH = (ov.pedH != null && Number(ov.pedH) > 0.15) ? Number(ov.pedH) : pedHAuto;
      var pedManual = (ov.pedB != null && Number(ov.pedB) > 0.15) || (ov.pedH != null && Number(ov.pedH) > 0.15);
      // 冲切与受弯临界截面按短柱外缘尺寸计算（PKPM JCCAD 口径）
      var effColB = Math.max(b.colB, pedB);
      var effColH = Math.max(b.colH, pedH);

      // 附加荷载（模拟门刚窗下坎墙、地梁、设备荷载等，默认按永久荷载处理）
      var extraNk = ovNum(ov.extraNk, gCfg.extraNk);
      var extraMxk = ovNum(ov.extraMxk, gCfg.extraMxk);
      var extraMyk = ovNum(ov.extraMyk, gCfg.extraMyk);
      var extraVxk = ovNum(ov.extraVxk, gCfg.extraVxk);
      var extraVyk = ovNum(ov.extraVyk, gCfg.extraVyk);

      // 将某个组合的柱脚带符号内力换算到基底 -d（含附加荷载与剪力力臂弯矩 r × F）
      function transferToBase(cand, extraFac) {
        var eF = extraFac != null ? extraFac : 1.0;
        var exN = extraNk >= 0 ? extraNk * eF : extraNk;
        var NkC = cand.N + exN;
        var VxTot = cand.Vx + extraVxk * eF;
        var VyTot = cand.Vy + extraVyk * eF;
        var dMxC = -VyTot * hArm; // +Y 剪力产生 -X 弯矩 (r × F)
        var dMyC = +VxTot * hArm; // +X 剪力产生 +Y 弯矩 (r × F)
        var MxBase = cand.Mx + extraMxk * eF + dMxC;
        var MyBase = cand.My + extraMyk * eF + dMyC;
        return {
          cand: cand,
          caseName: cand.caseName || "组合",
          seismic: !!cand.seismic,
          NkRaw: cand.N, MxkRaw: cand.Mx, MykRaw: cand.My, VxkRaw: cand.Vx, VykRaw: cand.Vy,
          VxTot: VxTot, VyTot: VyTot, dMx: dMxC, dMy: dMyC,
          Nk: NkC, Mx: MxBase, My: MyBase,
          extraFac: eF
        };
      }

      // 构建 SLS-k 全组合候选集 & ULS 全组合候选集
      var slsTransferred = (b.slsCandidates || []).map(function (c) { return transferToBase(c, 1.0); });
      if (!slsTransferred.length) {
        slsTransferred = [transferToBase({ N: b.Nraw, Vx: b.Vxk, Vy: b.Vyk, Mx: 0, My: b.Myk, caseName: b.ctrlCase || "当前工况", seismic: false }, 1.0)];
      }
      var hasRealUls = !!(b.hasRealUls && b.ulsCandidates && b.ulsCandidates.length);
      var hasRealSls = !!b.hasRealSls;
      var ulsTransferred = hasRealUls
        ? b.ulsCandidates.map(function (c) { return transferToBase(c, 1.3); })
        : slsTransferred.map(function (t) {
            return {
              cand: t.cand,
              caseName: t.caseName + "×" + loadFactor.toFixed(2),
              seismic: t.seismic,
              NkRaw: t.NkRaw * loadFactor, MxkRaw: t.MxkRaw * loadFactor, MykRaw: t.MykRaw * loadFactor,
              VxkRaw: t.VxkRaw * loadFactor, VykRaw: t.VykRaw * loadFactor,
              VxTot: t.VxTot * loadFactor, VyTot: t.VyTot * loadFactor,
              dMx: t.dMx * loadFactor, dMy: t.dMy * loadFactor,
              Nk: t.Nk * loadFactor, Mx: t.Mx * loadFactor, My: t.My * loadFactor,
              extraFac: loadFactor, isScaledFallback: true
            };
          });

      // 地基承载力深度/宽度修正（GB 50007 §5.2.4）+ 按组合是否抗震分别应用 ζa (GB 50011 §4.2.3)
      function effFaFor(curB, curL, isSeismic) {
        var fUse = fak;
        if (gCfg.useBearingCorr) {
          var bCorr = Math.max(3.0, Math.min(6.0, Math.min(curB, curL)));
          var dCorr = Math.max(0.0, depth - 0.5);
          fUse = fak + gCfg.etaB * gCfg.gammaW * (bCorr - 3.0) + gCfg.etaD * gCfg.gammaM * dCorr;
        }
        return isSeismic ? (fUse * gCfg.zetaA) : fUse;
      }

      // 在给定 B×L 下逐组遍历全部 SLS-k 组合，分别包络 pk/fa、pmax/1.2fa、零应力区%、最大上拔
      var maxUtil = gCfg.maxUtil;
      function evalAllSls(curB, curL) {
        var GkC = gammaG * depth * curB * curL;
        var faStatic = effFaFor(curB, curL, false);
        var faSeis = effFaFor(curB, curL, true);
        var rows = [];
        var ctrlAvg = null, ctrlMax = null, ctrlZero = null, ctrlUplift = null, ctrlMain = null, ctrlTarget = null;
        var allOk = true, allTargetOk = true;
        slsTransferred.forEach(function (t) {
          var faUse = t.seismic ? faSeis : faStatic;
          var FtotC = t.Nk + GkC;
          var pr = solveBasePressure(FtotC, t.Mx, t.My, curB, curL);
          var rAvg = faUse > 1e-6 ? (pr.pk / faUse) : 99;
          var rMax = faUse > 1e-6 ? (pr.pmax / (1.2 * faUse)) : 99;
          var okAvgC = FtotC > 0 && pr.pk <= faUse + 1e-6;
          var okMaxC = FtotC > 0 && pr.converged && pr.pmax <= 1.2 * faUse + 1e-6;
          var okZeroC = allowZero === "25pct" ? (FtotC > 0 && pr.zeroStressPct <= 25.0 + 1e-6) : (FtotC > 0 && (pr.fullContact || pr.zeroStressPct <= 1e-6));
          var okC = okAvgC && okMaxC && okZeroC;
          var targetOkC = FtotC > 0 && rAvg <= maxUtil + 1e-6 && pr.converged && rMax <= maxUtil + 1e-6 && okZeroC;
          if (!okC) { allOk = false; }
          if (!targetOkC) { allTargetOk = false; }
          var zScore = allowZero === "25pct" ? (pr.zeroStressPct / 25.0) : (pr.zeroStressPct > 1e-6 ? (1.0 + pr.zeroStressPct / 100.0) : 0);
          var govScore = Math.max(rAvg, rMax, zScore);
          var rec = {
            t: t, caseName: t.caseName, seismic: t.seismic, fa: faUse,
            Gk: GkC, Ftot: FtotC, pr: pr,
            rAvg: rAvg, rMax: rMax, govScore: govScore,
            okAvg: okAvgC, okMax: okMaxC, okZero: okZeroC, ok: okC, targetOk: targetOkC
          };
          rows.push(rec);
          if (!ctrlAvg || rAvg > ctrlAvg.rAvg) { ctrlAvg = rec; }
          if (!ctrlMax || rMax > ctrlMax.rMax) { ctrlMax = rec; }
          if (!ctrlZero || pr.zeroStressPct > ctrlZero.pr.zeroStressPct || (Math.abs(pr.zeroStressPct - ctrlZero.pr.zeroStressPct) < 1e-6 && rMax > ctrlZero.rMax)) { ctrlZero = rec; }
          if (!ctrlUplift || FtotC < ctrlUplift.Ftot) { ctrlUplift = rec; }
          if (!ctrlMain || (okC !== ctrlMain.ok ? !okC : govScore > ctrlMain.govScore)) { ctrlMain = rec; }
          if (!ctrlTarget || (targetOkC !== ctrlTarget.targetOk ? !targetOkC : govScore > ctrlTarget.govScore)) { ctrlTarget = rec; }
        });
        return {
          allOk: allOk, allTargetOk: allTargetOk, rows: rows, Gk: GkC, faStatic: faStatic, faSeis: faSeis,
          ctrlAvg: ctrlAvg, ctrlMax: ctrlMax, ctrlZero: ctrlZero, ctrlUplift: ctrlUplift, ctrlMain: ctrlMain, ctrlTarget: ctrlTarget
        };
      }

      // 给定 B×L 检查全部 ULS 基本组合抗倾覆（含基础与回填土自重 1.0·Gk 抵抗上拔与偏心）
      function evalUlsStability(curB, curL) {
        var GkC = gammaG * depth * curB * curL;
        var bad = null;
        for (var ui = 0; ui < ulsTransferred.length; ui++) {
          var t = ulsTransferred[ui];
          var FtotD = t.Nk + GkC;
          var prTot = FtotD > 1e-6 ? solveBasePressure(FtotD, t.Mx, t.My, curB, curL) : solveBasePressure(0, 0, 0, curB, curL);
          var isOv = FtotD <= 1e-6 || !prTot.converged || prTot.ex >= curB * 0.5 - 1e-4 || prTot.ey >= curL * 0.5 - 1e-4;
          if (isOv && !bad) { bad = { t: t, caseName: t.caseName, pr: prTot, FtotD: FtotD }; }
        }
        return { ok: !bad, bad: bad, Gk: GkC };
      }

      function enforceAspectStep(curB, curL) {
        if (!gCfg.limitAspect) { return [curB, curL]; }
        var ar = gCfg.maxAspect;
        var nB = curB, nL = curL;
        if (nB / nL > ar + 1e-6) { nL = +(Math.ceil((nB / ar) / mod) * mod).toFixed(2); }
        if (nL / nB > ar + 1e-6) { nB = +(Math.ceil((nL / ar) / mod) * mod).toFixed(2); }
        return [nB, nL];
      }

      var B, L, slsEnv = null, okBear = false;
      if (locked) {
        B = Math.max(0.6, Number(ov.B));
        L = Math.max(0.6, Number(ov.L));
        slsEnv = evalAllSls(B, L);
        okBear = slsEnv.allOk;
      } else {
        // 与工具箱 footing_toolbox.js 完全一致的自动选型算法：按 sqrt(Mx/My) 分配初始长宽比 + 单边 +mod 步进 + 按 maxUtil 控制目标余量
        var maxNkPos = slsTransferred.reduce(function (m, t) { return Math.max(m, t.Nk); }, 10);
        var maxAbsMx = slsTransferred.reduce(function (m, t) { return Math.max(m, Math.abs(t.Mx)); }, 0);
        var maxAbsMy = slsTransferred.reduce(function (m, t) { return Math.max(m, Math.abs(t.My)); }, 0);
        var fa0 = effFaFor(2.0, 2.0, false);
        var Areq = Math.max(0.64, maxNkPos / Math.max(fa0 * maxUtil - gammaG * depth, 20));
        var arLim = gCfg.limitAspect ? gCfg.maxAspect : 5.0;
        var aspectInit = Math.max(1 / arLim, Math.min(arLim, Math.sqrt(Math.max(maxAbsMx, 5) / Math.max(maxAbsMy, 5))));
        B = +(Math.ceil(Math.max(effColB + 0.4, Math.sqrt(Areq / aspectInit)) / mod) * mod).toFixed(2);
        L = +(Math.ceil(Math.max(effColH + 0.4, B * aspectInit) / mod) * mod).toFixed(2);
        var p0BL = enforceAspectStep(B, L);
        B = p0BL[0]; L = p0BL[1];

        for (var iter = 0; iter < 120; iter++) {
          slsEnv = evalAllSls(B, L);
          var ulsStab = evalUlsStability(B, L);
          if (slsEnv.allTargetOk && ulsStab.ok) {
            if (gCfg.limitAspect && Math.max(B / L, L / B) > gCfg.maxAspect + 1e-6) {
              if (B < L) { B = +(B + mod).toFixed(2); } else { L = +(L + mod).toFixed(2); }
              continue;
            }
            break;
          }
          var gm = !slsEnv.allTargetOk ? (slsEnv.ctrlTarget || slsEnv.ctrlMain) : ulsStab.bad;
          var gmMx = gm && gm.t ? Math.abs(gm.t.Mx) : maxAbsMx;
          var gmMy = gm && gm.t ? Math.abs(gm.t.My) : maxAbsMy;
          var ratioL = gmMx / Math.max(L, 0.2);
          var ratioB = gmMy / Math.max(B, 0.2);
          var growL = Math.abs(ratioL - ratioB) <= 1e-4 ? (L < B) : (ratioL > ratioB);
          if (gCfg.limitAspect) {
            if (growL && L / B >= gCfg.maxAspect - 1e-4) { growL = false; }
            else if (!growL && B / L >= gCfg.maxAspect - 1e-4) { growL = true; }
          }
          if (growL) { L = +(L + mod).toFixed(2); } else { B = +(B + mod).toFixed(2); }
        }
        slsEnv = evalAllSls(B, L);
        okBear = slsEnv.allOk;
      }

      var aspectRatio = Math.max(B / Math.max(L, 1e-6), L / Math.max(B, 1e-6));
      var okAspect = !gCfg.limitAspect || aspectRatio <= gCfg.maxAspect + 1e-4;

      var cm = slsEnv.ctrlMain;
      var press = cm.pr;
      var fa = cm.fa;
      var Gk = slsEnv.Gk;
      var Ftot = cm.Ftot;
      var okAvg = slsEnv.ctrlAvg.okAvg;
      var okMax = slsEnv.ctrlMax.okMax;
      var okZero = slsEnv.ctrlZero.okZero;

      // 柱墩/柱边冲切验算（GB 50007-2011 §8.2.8）：逐组遍历全部 ULS 基本组合并对真实净反力面积分！
      // 抗倾覆判断计入基础与回填土自重 1.0·Gk；净反力取 p_net(x,y) = max(0, p_tot(x,y) - γG·d)
      var hMinConstruct = Math.max(gCfg.minH, Math.max(L - effColH, B - effColB) / 4.5);
      var H = (locked && Number(ov.H) >= 0.25) ? Number(ov.H) : gCfg.minH;
      var h0 = H - (cover + 14) / 1000;
      var okPunch = false, punchRatio = 0, punchDetail = {};
      var ulsRowsAtH = [];
      var ulsOverturnCase = null;

      function evalAllUlsAt(curH) {
        var curH0 = Math.max(0.15, curH - (cover + 14) / 1000);
        var betaHp = 1.0;
        if (curH > 0.8) { betaHp = curH >= 2.0 ? 0.90 : (1.0 - 0.10 * (curH - 0.8) / 1.2); }
        var rows = [];
        var bestPunch = null, bestBendX = null, bestBendY = null, bestPed = null, overturnCase = null;
        var soilP = gammaG * depth;
        ulsTransferred.forEach(function (t) {
          var gammaRE = t.seismic ? 0.85 : 1.0; // GB 50011 抗震承载力调整系数（冲切/受弯 0.85）
          var FtotD = t.Nk + Gk;
          var prU = FtotD > 1e-6 ? solveBasePressure(FtotD, t.Mx, t.My, B, L) : solveBasePressure(0, 0, 0, B, L);
          var isOverturn = FtotD <= 1e-6 || !prU.converged || prU.ex >= B * 0.5 - 1e-4 || prU.ey >= L * 0.5 - 1e-4;
          if (isOverturn && !overturnCase) { overturnCase = t.caseName; }
          var eff = integrateFootingEffects(prU, B, L, effColB, effColH, curH0, soilP);
          var pmaxNetU = Math.max(0, prU.pmax - soilP);
          var FrX = (0.7 * betaHp * (ft * 1000) * eff.amX * curH0) / gammaRE;
          var FrY = (0.7 * betaHp * (ft * 1000) * eff.amY * curH0) / gammaRE;
          var ratX = FrX > 1e-6 ? (eff.FlX / FrX) : 9.99;
          var ratY = FrY > 1e-6 ? (eff.FlY / FrY) : 9.99;
          var useX = ratX >= ratY;
          var pRat = useX ? ratX : ratY;
          var pedRat = Math.max(0, t.NkRaw) / Math.max(1, (fc * 1000 * pedB * pedH) / gammaRE);
          var rec = {
            t: t, caseName: t.caseName, seismic: t.seismic, gammaRE: gammaRE,
            prU: prU, pmaxNet: pmaxNetU, eff: eff, isOverturn: isOverturn,
            h0: curH0, betaHp: betaHp,
            at: useX ? eff.atX : eff.atY, ab: useX ? eff.abX : eff.abY, am: useX ? eff.amX : eff.amY,
            Al: useX ? eff.AlX : eff.AlY, Fl: useX ? eff.FlX : eff.FlY, Fr: useX ? FrX : FrY,
            ratio: pRat, dir: useX ? "X侧(平行L)" : "Y侧(平行B)",
            ratX: ratX, ratY: ratY, FlX: eff.FlX, FrX: FrX, FlY: eff.FlY, FrY: FrY,
            amX: eff.amX, amY: eff.amY, AlX: eff.AlX, AlY: eff.AlY,
            pnAvgX: eff.pnAvgX, pnAvgY: eff.pnAvgY,
            Mx1: eff.Mx1, My1: eff.My1, cantX: eff.cantX, cantY: eff.cantY,
            pedCompRatio: pedRat
          };
          rows.push(rec);
          if (!bestPunch || rec.ratio > bestPunch.ratio) { bestPunch = rec; }
          if (!bestBendX || rec.Mx1 > bestBendX.Mx1) { bestBendX = rec; }
          if (!bestBendY || rec.My1 > bestBendY.My1) { bestBendY = rec; }
          if (!bestPed || rec.pedCompRatio > bestPed.pedCompRatio) { bestPed = rec; }
        });
        return { rows: rows, bestPunch: bestPunch, bestBendX: bestBendX, bestBendY: bestBendY, bestPed: bestPed, overturnCase: overturnCase };
      }

      var ulsEnv = null;
      if (locked && Number(ov.H) >= 0.25) {
        ulsEnv = evalAllUlsAt(H);
        punchDetail = ulsEnv.bestPunch;
        punchRatio = punchDetail.ratio;
        h0 = punchDetail.h0;
        okPunch = punchRatio <= 1.0 + 1e-6 && H >= hMinConstruct - 1e-6;
      } else {
        for (var hi = 0; hi < 50; hi++) {
          ulsEnv = evalAllUlsAt(H);
          punchDetail = ulsEnv.bestPunch;
          punchRatio = punchDetail.ratio;
          h0 = punchDetail.h0;
          if (punchRatio <= maxUtil + 1e-6 && H >= hMinConstruct - 1e-6) { break; }
          H = +(H + 0.05).toFixed(2);
        }
        okPunch = punchRatio <= 1.0 + 1e-6 && H >= hMinConstruct - 1e-6;
      }
      ulsRowsAtH = ulsEnv.rows;
      ulsOverturnCase = ulsEnv.overturnCase;

      // 短柱净高与受压包络
      var hPed = Math.max(0, pedTopElev - (baseElev + H));
      var pedCompRatio = ulsEnv.bestPed.pedCompRatio;

      // 柱墩外缘受弯计算与双向配筋（GB 50007-2011 §8.2.11，取各向 ULS 真包络最大弯矩！）
      var bX = ulsEnv.bestBendX, bY = ulsEnv.bestBendY;
      var cantX = bX.cantX, cantY = bY.cantY;
      var Mx1 = bX.Mx1, My1 = bY.My1;
      var asMin = Math.max(0.0015 * 1000 * (H * 1000), 300);
      var asX = (Mx1 * 1e6 * bX.gammaRE) / (0.9 * fy * (h0 * 1000));
      var asY = (My1 * 1e6 * bY.gammaRE) / (0.9 * fy * (h0 * 1000));
      var barX = pickFootingBar(Math.max(asX, asMin), ov.barX);
      var barY = pickFootingBar(Math.max(asY, asMin), ov.barY);
      var MuX = (0.9 * fy * barX.area * (h0 * 1000)) / (1e6 * bX.gammaRE);
      var MuY = (0.9 * fy * barY.area * (h0 * 1000)) / (1e6 * bY.gammaRE);
      var etaMX = MuX > 1e-6 ? (Mx1 / MuX) : 0;
      var etaMY = MuY > 1e-6 ? (My1 / MuY) : 0;
      var okBend = (etaMX <= 1.0 + 1e-6) && (etaMY <= 1.0 + 1e-6) && (barX.area >= asMin - 1) && (barY.area >= asMin - 1);

      var concVolBase = footingType === "sloped"
        ? ((B * L * Math.min(H, gCfg.hEdge)) + (Math.max(0, H - gCfg.hEdge) / 3) * (B * L + effColB * effColH + Math.sqrt(B * L * effColB * effColH)))
        : (B * L * H);
      var concVolPed = pedB * pedH * hPed;
      var concVol = +(concVolBase + concVolPed).toFixed(3);
      // 单位换算：bar.area(mm²/m) × 1e-6(m²/m) × B(m) × L(m) × 7850(kg/m³) × 1.05(锚固余量)
      var rebarKg = +(((barX.area * B * L) + (barY.area * L * B)) * 7.85e-3 * 1.05).toFixed(1);

      var tMain = cm.t;
      var pn_k = Math.max(0, press.pmax - gammaG * depth);
      var pn = punchDetail.prU ? punchDetail.prU.pmax : pn_k * loadFactor;

      // 全部 SLS-k 与 ULS 候选包络明细（按不利程度排序，不截断，便于逐组人工核查最小反力 pmin 与抗倾覆）
      var slsMinFtot = slsEnv.ctrlUplift ? slsEnv.ctrlUplift.Ftot : Infinity;
      var slsTable = slsEnv.rows.slice().sort(function (a, c) { return c.govScore - a.govScore; }).map(function (r) {
        return {
          caseName: r.caseName, seismic: r.seismic,
          Nk: r.t.Nk, Ftot: r.Ftot, Vx: r.t.VxTot, Vy: r.t.VyTot, Mx: r.t.Mx, My: r.t.My,
          fa: r.fa, pk: r.pr.pk, pmin: r.pr.pmin, pmax: r.pr.pmax, zeroStressPct: r.pr.zeroStressPct,
          exRel: B > 1e-6 ? r.pr.ex / B : 0, eyRel: L > 1e-6 ? r.pr.ey / L : 0,
          isMinF: Math.abs(r.Ftot - slsMinFtot) < 1e-4,
          rAvg: r.rAvg, rMax: r.rMax, ok: r.ok
        };
      });
      var ulsMinFtot = Infinity;
      ulsRowsAtH.forEach(function (r) { if (r.t.Nk + Gk < ulsMinFtot) { ulsMinFtot = r.t.Nk + Gk; } });
      var ulsTable = ulsRowsAtH.slice().sort(function (a, c) { return Math.max(c.ratio, c.Mx1 / Math.max(Mx1, 1e-3), c.My1 / Math.max(My1, 1e-3)) - Math.max(a.ratio, a.Mx1 / Math.max(Mx1, 1e-3), a.My1 / Math.max(My1, 1e-3)); }).map(function (r) {
        var fTotD = r.t.Nk + Gk;
        return {
          caseName: r.caseName, seismic: r.seismic, gammaRE: r.gammaRE, isOverturn: r.isOverturn,
          Nd: r.t.Nk, FtotD: fTotD, Mx: r.t.Mx, My: r.t.My,
          pminTot: r.prU.pmin, pmaxNet: r.pmaxNet != null ? r.pmaxNet : r.prU.pmax,
          zeroPctTot: r.prU.zeroStressPct,
          exRel: B > 1e-6 ? r.prU.ex / B : 0, eyRel: L > 1e-6 ? r.prU.ey / L : 0,
          isMinF: Math.abs(fTotD - ulsMinFtot) < 1e-4,
          punchRatio: r.ratio, punchDir: r.dir, Mx1: r.Mx1, My1: r.My1
        };
      });

      return {
        nodeId: b.nodeId,
        x: b.x, y: b.y, z: b.z,
        is3D: b.is3D, isFixed: b.isFixed,
        ctrlCase: cm.caseName,
        ctrlCases: {
          avg: slsEnv.ctrlAvg.caseName,
          max: slsEnv.ctrlMax.caseName,
          zero: slsEnv.ctrlZero.caseName,
          uplift: slsEnv.ctrlUplift.caseName,
          punch: punchDetail.caseName,
          bendX: bX.caseName,
          bendY: bY.caseName,
          ped: ulsEnv.bestPed.caseName
        },
        envelopeInfo: {
          hasRealSls: hasRealSls,
          hasRealUls: hasRealUls,
          slsCount: slsTransferred.length,
          ulsCount: ulsTransferred.length,
          slsTable: slsTable,
          ulsTable: ulsTable
        },
        isUplift: slsEnv.ctrlUplift.Ftot < 0 || b.isUplift,
        minN: slsEnv.ctrlUplift.t.Nk,
        minFtot: slsEnv.ctrlUplift.Ftot,
        colB: b.colB, colH: b.colH,
        pedB: pedB, pedH: pedH, pedBAuto: pedBAuto, pedHAuto: pedHAuto, pedManual: pedManual,
        pedTopElev: pedTopElev, groundElev: groundElev, baseElev: baseElev, hArm: hArm, hPed: hPed,
        pedCompRatio: pedCompRatio,
        effColB: effColB, effColH: effColH,
        NkRaw: tMain.NkRaw, MxkRaw: Math.abs(tMain.MxkRaw), MykRaw: Math.abs(tMain.MykRaw),
        VxkRaw: Math.abs(tMain.VxkRaw), VykRaw: Math.abs(tMain.VykRaw),
        MxkRawSigned: tMain.MxkRaw, MykRawSigned: tMain.MykRaw,
        VxkRawSigned: tMain.VxkRaw, VykRawSigned: tMain.VykRaw,
        extraNk: extraNk, extraMxk: extraMxk, extraMyk: extraMyk, extraVxk: extraVxk, extraVyk: extraVyk,
        VxkTot: tMain.VxTot, VykTot: tMain.VyTot, dMx: tMain.dMx, dMy: tMain.dMy,
        Nk: tMain.Nk, Mxk: Math.abs(tMain.Mx), Myk: Math.abs(tMain.My),
        MxSigned: tMain.Mx, MySigned: tMain.My,
        Vk: Math.hypot(tMain.VxTot, tMain.VyTot), Gk: Gk, Ftot: Ftot,
        B: B, L: L, H: H, h0: h0, hMinConstruct: hMinConstruct,
        depth: depth, cushionT: gCfg.cushionT,
        fak: fak, fa: fa, useBearingCorr: gCfg.useBearingCorr, zetaA: gCfg.zetaA, maxUtil: maxUtil,
        gammaG: gammaG, loadFactor: loadFactor,
        conc: conc, rebar: rebar, ft: ft, fc: fc, fy: fy, cover: cover,
        footingType: footingType, hEdge: gCfg.hEdge,
        allowZeroStress: allowZero, maxZeroLim: maxZeroLim,
        locked: locked, remark: String(ov.remark || ""),
        hasOverride: Object.keys(ov).length > 0,
        pk: slsEnv.ctrlAvg.pr.pk, pmax: slsEnv.ctrlMax.pr.pmax, pmin: press.pmin,
        zeroStressPct: slsEnv.ctrlZero.pr.zeroStressPct,
        pressure: press,
        okAvg: okAvg, okMax: okMax, okZero: okZero, okBear: okBear,
        pn_k: pn_k, pn: pn,
        punchRatio: punchRatio, okPunch: okPunch, punch: punchDetail,
        cantX: cantX, cantY: cantY, Mx1: Mx1, My1: My1,
        asMin: asMin, asX: asX, asY: asY,
        barXObj: barX, barYObj: barY,
        barX: barX.text, barY: barY.text,
        MuX: MuX, MuY: MuY, etaMX: etaMX, etaMY: etaMY, okBend: okBend,
        ulsOverturnCase: ulsOverturnCase,
        aspectRatio: aspectRatio, maxAspect: gCfg.maxAspect, limitAspect: gCfg.limitAspect, okAspect: okAspect,
        concVolBase: +concVolBase.toFixed(3), concVolPed: +concVolPed.toFixed(3),
        concVol: concVol, rebarKg: rebarKg,
        ok: okBear && okPunch && okBend && !ulsOverturnCase && okAspect
      };
    });

    return {
      params: gCfg,
      overrides: ovMap,
      items: results,
      totalVol: results.reduce(function (s, r) { return s + r.concVol; }, 0),
      totalRebarKg: results.reduce(function (s, r) { return s + r.rebarKg; }, 0),
      failCount: results.filter(function (r) { return !r.ok; }).length
    };
  }

  /* ================= 1B. 独立基础矢量 SVG（平面 + 剖面/基底应力） ================= */
  function fndPalette(isLight) {
    return isLight
      ? { bg: "#f8fafc", border: "#cbd5e6", text: "#1e293b", muted: "#64748b", conc: "#e2e8f0", stroke: "#334155", rebar: "#dc2626", press: "rgba(14,165,233,0.22)", pressLine: "#0284c7", uplift: "rgba(239,68,68,0.18)", upliftLine: "#dc2626", ok: "#15803d", dim: "#475569" }
      : { bg: "#1f2536", border: "#424c68", text: "#e8edf7", muted: "#9aa5c2", conc: "#2e374e", stroke: "#cbd5e1", rebar: "#ff6b6b", press: "rgba(96,165,250,0.24)", pressLine: "#60a5fa", uplift: "rgba(255,107,107,0.22)", upliftLine: "#ff6b6b", ok: "#4ade80", dim: "#9aa5c2" };
  }

  function drawFootingPlanSVG(it, isLight) {
    var p = fndPalette(isLight);
    var W = 320, H = 236, pad = 38;
    var scale = Math.min((W - 2 * pad) / Math.max(it.B, 0.5), (H - 2 * pad - 18) / Math.max(it.L, 0.5));
    var bw = it.B * scale, lh = it.L * scale;
    var x0 = (W - bw) * 0.5, y0 = (H - lh - 14) * 0.5 + 12;
    var cx = x0 + bw * 0.5, cy = y0 + lh * 0.5;
    var pb = Math.max(14, (it.pedB || it.colB) * scale), ph = Math.max(14, (it.pedH || it.colH) * scale);
    var cb = Math.max(8, Math.min(pb - 3, it.colB * scale)), ch = Math.max(8, Math.min(ph - 3, it.colH * scale));
    var pr = it.pressure || {};
    var svg = ['<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'];
    svg.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="4" fill="' + p.bg + '" stroke="' + p.border + '"/>');
    svg.push('<text x="' + (W / 2) + '" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="' + p.text + '">平面图（N' + it.nodeId + ' · ' + fx(it.B, 2) + '×' + fx(it.L, 2) + 'm · 短柱 ' + Math.round((it.pedB || it.colB) * 1000) + '×' + Math.round((it.pedH || it.colH) * 1000) + '）</text>');
    // 垫层外扩虚线
    if (it.cushionT > 0) {
      svg.push('<rect x="' + (x0 - 4).toFixed(1) + '" y="' + (y0 - 4).toFixed(1) + '" width="' + (bw + 8).toFixed(1) + '" height="' + (lh + 8).toFixed(1) + '" fill="none" stroke="' + p.muted + '" stroke-width="0.9" stroke-dasharray="4,3"/>');
    }
    // 基础底板
    svg.push('<rect x="' + x0.toFixed(1) + '" y="' + y0.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + lh.toFixed(1) + '" fill="' + p.conc + '" stroke="' + p.stroke + '" stroke-width="1.6"/>');
    // 零应力脱空区填充示意
    if (it.zeroStressPct > 0.1) {
      svg.push('<defs><pattern id="zhat' + it.nodeId + '" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="' + p.upliftLine + '" stroke-width="1.4" stroke-opacity="0.65"/></pattern></defs>');
      if (pr.method === "uniaxial_uplift") {
        var frac = Math.min(1, it.zeroStressPct / 100);
        if (pr.axis === "B") {
          svg.push('<rect x="' + x0.toFixed(1) + '" y="' + y0.toFixed(1) + '" width="' + (bw * frac).toFixed(1) + '" height="' + lh.toFixed(1) + '" fill="url(#zhat' + it.nodeId + ')" stroke="' + p.upliftLine + '" stroke-dasharray="3,2"/>');
        } else {
          svg.push('<rect x="' + x0.toFixed(1) + '" y="' + y0.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + (lh * frac).toFixed(1) + '" fill="url(#zhat' + it.nodeId + ')" stroke="' + p.upliftLine + '" stroke-dasharray="3,2"/>');
        }
      } else {
        var zc = Math.sqrt(Math.min(1, it.zeroStressPct / 100) * 2);
        svg.push('<polygon points="' + x0.toFixed(1) + ',' + y0.toFixed(1) + ' ' + (x0 + Math.min(bw, bw * zc)).toFixed(1) + ',' + y0.toFixed(1) + ' ' + x0.toFixed(1) + ',' + (y0 + Math.min(lh, lh * zc)).toFixed(1) + '" fill="url(#zhat' + it.nodeId + ')" stroke="' + p.upliftLine + '" stroke-dasharray="3,2"/>');
      }
      svg.push('<text x="' + (x0 + 4).toFixed(1) + '" y="' + (y0 + 12).toFixed(1) + '" font-size="8.5" font-weight="700" fill="' + p.upliftLine + '">零应力 ' + fx(it.zeroStressPct, 1) + '%</text>');
    }
    // 双向钢筋网格示意（各画 2 根代表线）
    svg.push('<line x1="' + (x0 + 5).toFixed(1) + '" y1="' + (y0 + lh - 10).toFixed(1) + '" x2="' + (x0 + bw - 5).toFixed(1) + '" y2="' + (y0 + lh - 10).toFixed(1) + '" stroke="' + p.rebar + '" stroke-width="1.5"/>');
    svg.push('<line x1="' + (x0 + 5).toFixed(1) + '" y1="' + (y0 + lh - 17).toFixed(1) + '" x2="' + (x0 + bw - 5).toFixed(1) + '" y2="' + (y0 + lh - 17).toFixed(1) + '" stroke="' + p.rebar + '" stroke-width="0.9" stroke-opacity="0.7"/>');
    svg.push('<line x1="' + (x0 + bw - 10).toFixed(1) + '" y1="' + (y0 + 5).toFixed(1) + '" x2="' + (x0 + bw - 10).toFixed(1) + '" y2="' + (y0 + lh - 5).toFixed(1) + '" stroke="' + p.pressLine + '" stroke-width="1.5"/>');
    svg.push('<line x1="' + (x0 + bw - 17).toFixed(1) + '" y1="' + (y0 + 5).toFixed(1) + '" x2="' + (x0 + bw - 17).toFixed(1) + '" y2="' + (y0 + lh - 5).toFixed(1) + '" stroke="' + p.pressLine + '" stroke-width="0.9" stroke-opacity="0.7"/>');
    // 短柱墩（实线外框）
    svg.push('<rect x="' + (cx - pb / 2).toFixed(1) + '" y="' + (cy - ph / 2).toFixed(1) + '" width="' + pb.toFixed(1) + '" height="' + ph.toFixed(1) + '" fill="' + p.stroke + '" fill-opacity="0.18" stroke="' + p.stroke + '" stroke-width="1.5"/>');
    // 钢/砼柱截面（虚线内框）
    svg.push('<rect x="' + (cx - cb / 2).toFixed(1) + '" y="' + (cy - ch / 2).toFixed(1) + '" width="' + cb.toFixed(1) + '" height="' + ch.toFixed(1) + '" fill="' + p.stroke + '" fill-opacity="0.42" stroke="' + p.stroke + '" stroke-width="1" stroke-dasharray="2,1.5"/>');
    // 合力偏心点
    var exPx = Math.min(bw * 0.48, (pr.ex || 0) * scale);
    var eyPx = Math.min(lh * 0.48, (pr.ey || 0) * scale);
    if (exPx > 1 || eyPx > 1) {
      svg.push('<circle cx="' + (cx + exPx).toFixed(1) + '" cy="' + (cy + eyPx).toFixed(1) + '" r="3.6" fill="' + p.upliftLine + '"/>');
      svg.push('<line x1="' + cx.toFixed(1) + '" y1="' + cy.toFixed(1) + '" x2="' + (cx + exPx).toFixed(1) + '" y2="' + (cy + eyPx).toFixed(1) + '" stroke="' + p.upliftLine + '" stroke-width="1.1" stroke-dasharray="2,2"/>');
    }
    svg.push('<text x="' + cx.toFixed(1) + '" y="' + (y0 + lh + 15).toFixed(1) + '" text-anchor="middle" font-size="9.5" fill="' + p.text + '">B = ' + fx(it.B, 2) + ' m · 沿B向：' + esc(it.barY) + '</text>');
    svg.push('<text x="' + cx.toFixed(1) + '" y="' + (y0 + lh + 27).toFixed(1) + '" text-anchor="middle" font-size="9" fill="' + p.pressLine + '">沿L向：' + esc(it.barX) + '</text>');
    svg.push('<text x="' + (x0 - 8).toFixed(1) + '" y="' + cy.toFixed(1) + '" text-anchor="end" font-size="9.5" fill="' + p.text + '">L=' + fx(it.L, 2) + '</text>');
    svg.push('<text x="' + cx.toFixed(1) + '" y="' + (cy + ph / 2 + 10).toFixed(1) + '" text-anchor="middle" font-size="7.5" fill="' + p.text + '">柱/墩</text>');
    svg.push('</svg>');
    return svg.join("");
  }

  function drawFootingSectionSVG(it, isLight) {
    var p = fndPalette(isLight);
    var W = 380, H = 264;
    var baseY = 172;
    var fH = Math.max(26, Math.min(48, it.H * 62));
    var fW = 200, x0 = 96, cx = x0 + fW * 0.5;
    var pedW = Math.max(30, Math.min(78, fW * ((it.pedB || it.colB) / Math.max(it.B, 0.5))));
    var colW = Math.max(16, Math.min(pedW - 8, fW * (it.colB / Math.max(it.B, 0.5))));
    var edgeH = it.footingType === "sloped" ? Math.max(12, fH * (it.hEdge / Math.max(it.H, 0.25))) : fH * 0.54;
    var topY = baseY - fH;
    var pedTopElev = it.pedTopElev != null ? it.pedTopElev : 0.3;
    var baseElev = it.baseElev != null ? it.baseElev : -it.depth;
    var hArm = it.hArm != null ? it.hArm : Math.max(0.1, pedTopElev - baseElev);
    var pedTopY = Math.max(52, Math.min(topY - 22, baseY - Math.min(108, hArm * 54)));
    var gElev = it.groundElev != null ? it.groundElev : 0;
    var gFrac = hArm > 0.05 ? Math.max(0.05, Math.min(0.95, (gElev - baseElev) / hArm)) : 0.8;
    var groundY = baseY - gFrac * (baseY - pedTopY);
    var cTpx = it.cushionT > 0 ? 7 : 0;

    var svg = ['<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'];
    svg.push('<defs>'
      + '<marker id="fArrLoad' + it.nodeId + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 1 L9 5 L0 9 z" fill="' + p.upliftLine + '"/></marker>'
      + '<marker id="fArrV' + it.nodeId + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 1 L9 5 L0 9 z" fill="#f59e0b"/></marker>'
      + '<marker id="fArrM' + it.nodeId + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto"><path d="M0 1 L9 5 L0 9 z" fill="' + p.pressLine + '"/></marker>'
      + '</defs>');
    svg.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="4" fill="' + p.bg + '" stroke="' + p.border + '"/>');
    svg.push('<text x="' + (W / 2) + '" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="' + p.text + '">剖面图：控制荷载作用位置 · 双向钢筋 · 基底压应力</text>');

    // 室外地坪线
    var gLbl = Math.abs(gElev) < 1e-3 ? '±0.00' : ((gElev > 0 ? '+' : '') + fx(gElev, 2) + 'm');
    svg.push('<line x1="26" y1="' + groundY.toFixed(1) + '" x2="' + (W - 24) + '" y2="' + groundY.toFixed(1) + '" stroke="' + p.dim + '" stroke-dasharray="5,3"/>');
    svg.push('<text x="28" y="' + (groundY - 4).toFixed(1) + '" font-size="8.2" fill="' + p.text + '">' + gLbl + '</text>');

    // 钢柱/上柱短段（短柱顶以上）
    svg.push('<rect x="' + (cx - colW / 2).toFixed(1) + '" y="' + (pedTopY - 14).toFixed(1) + '" width="' + colW.toFixed(1) + '" height="14" fill="' + p.stroke + '" fill-opacity="0.32" stroke="' + p.stroke + '" stroke-width="1.2"/>');
    // 柱脚底板横线
    svg.push('<line x1="' + (cx - pedW * 0.42).toFixed(1) + '" y1="' + pedTopY.toFixed(1) + '" x2="' + (cx + pedW * 0.42).toFixed(1) + '" y2="' + pedTopY.toFixed(1) + '" stroke="' + p.stroke + '" stroke-width="2.4"/>');
    // 短柱墩
    svg.push('<rect x="' + (cx - pedW / 2).toFixed(1) + '" y="' + pedTopY.toFixed(1) + '" width="' + pedW.toFixed(1) + '" height="' + (topY - pedTopY).toFixed(1) + '" fill="' + p.conc + '" stroke="' + p.stroke + '" stroke-width="1.5"/>');

    // 基础底板轮廓（阶梯型或锥型）
    if (it.footingType === "sloped") {
      svg.push('<polygon points="' + (cx - pedW / 2 - 4).toFixed(1) + ',' + topY.toFixed(1) + ' ' + (cx + pedW / 2 + 4).toFixed(1) + ',' + topY.toFixed(1) + ' ' + (x0 + fW).toFixed(1) + ',' + (baseY - edgeH).toFixed(1) + ' ' + (x0 + fW).toFixed(1) + ',' + baseY + ' ' + x0.toFixed(1) + ',' + baseY + ' ' + x0.toFixed(1) + ',' + (baseY - edgeH).toFixed(1) + '" fill="' + p.conc + '" stroke="' + p.stroke + '" stroke-width="1.5"/>');
    } else {
      var stW = Math.min(fW * 0.62, pedW + 44);
      svg.push('<polygon points="' + (cx - stW / 2).toFixed(1) + ',' + topY.toFixed(1) + ' ' + (cx + stW / 2).toFixed(1) + ',' + topY.toFixed(1) + ' ' + (cx + stW / 2).toFixed(1) + ',' + (baseY - edgeH).toFixed(1) + ' ' + (x0 + fW).toFixed(1) + ',' + (baseY - edgeH).toFixed(1) + ' ' + (x0 + fW).toFixed(1) + ',' + baseY + ' ' + x0.toFixed(1) + ',' + baseY + ' ' + x0.toFixed(1) + ',' + (baseY - edgeH).toFixed(1) + ' ' + (cx - stW / 2).toFixed(1) + ',' + (baseY - edgeH).toFixed(1) + '" fill="' + p.conc + '" stroke="' + p.stroke + '" stroke-width="1.5"/>');
    }
    // 素砼垫层
    if (cTpx > 0) {
      svg.push('<rect x="' + (x0 - 8).toFixed(1) + '" y="' + baseY + '" width="' + (fW + 16).toFixed(1) + '" height="' + cTpx + '" fill="' + p.muted + '" fill-opacity="0.22" stroke="' + p.muted + '" stroke-width="0.9"/>');
    }
    // 45°冲切线
    svg.push('<line x1="' + (cx - pedW / 2).toFixed(1) + '" y1="' + topY.toFixed(1) + '" x2="' + Math.max(x0, cx - pedW / 2 - fH * 0.85).toFixed(1) + '" y2="' + baseY + '" stroke="' + p.dim + '" stroke-dasharray="3,2"/>');
    svg.push('<line x1="' + (cx + pedW / 2).toFixed(1) + '" y1="' + topY.toFixed(1) + '" x2="' + Math.min(x0 + fW, cx + pedW / 2 + fH * 0.85).toFixed(1) + '" y2="' + baseY + '" stroke="' + p.dim + '" stroke-dasharray="3,2"/>');

    // === 底板双向钢筋（纵向水平主筋 + 端部弯钩 + 横向圆点钢筋！） ===
    var yRebar = baseY - 6;
    svg.push('<polyline points="' + (x0 + 7).toFixed(1) + ',' + (yRebar - 9).toFixed(1) + ' ' + (x0 + 7).toFixed(1) + ',' + yRebar.toFixed(1) + ' ' + (x0 + fW - 7).toFixed(1) + ',' + yRebar.toFixed(1) + ' ' + (x0 + fW - 7).toFixed(1) + ',' + (yRebar - 9).toFixed(1) + '" fill="none" stroke="' + p.rebar + '" stroke-width="2.1"/>');
    var nDots = 11;
    for (var di = 0; di < nDots; di++) {
      var dx = x0 + 13 + di * (fW - 26) / (nDots - 1);
      svg.push('<circle cx="' + dx.toFixed(1) + '" cy="' + (yRebar - 3.2).toFixed(1) + '" r="2.2" fill="' + p.pressLine + '" stroke="' + p.bg + '" stroke-width="0.4"/>');
    }
    svg.push('<text x="' + (x0 + fW + 8) + '" y="' + (yRebar - 3).toFixed(1) + '" font-size="8" font-weight="700" fill="' + p.pressLine + '">● ' + esc(it.barX) + '</text>');
    svg.push('<text x="' + (x0 + fW + 8) + '" y="' + (yRebar + 8).toFixed(1) + '" font-size="8" font-weight="700" fill="' + p.rebar + '">— ' + esc(it.barY) + '</text>');

    // === 控制荷载及作用位置（全部标在短柱顶 pedTopY 处！） ===
    var nLoadTxt = 'Fk=' + fx(it.NkRaw != null ? it.NkRaw : it.Nk, 0) + 'kN' + (Math.abs(it.extraNk || 0) > 0.1 ? ('+' + fx(it.extraNk, 0)) : '');
    svg.push('<line x1="' + cx.toFixed(1) + '" y1="24" x2="' + cx.toFixed(1) + '" y2="' + (pedTopY - 2).toFixed(1) + '" stroke="' + p.upliftLine + '" stroke-width="2.1" marker-end="url(#fArrLoad' + it.nodeId + ')"/>');
    svg.push('<text x="' + (cx + 7).toFixed(1) + '" y="34" font-size="8.8" font-weight="700" fill="' + p.upliftLine + '">' + nLoadTxt + '</text>');
    // 水平剪力 Vk 作用在短柱顶（含附加剪力标注，使用原始剪力 + 附加剪力避免重复累加）
    var vkRawShow = Math.hypot(it.VxkRaw || 0, it.VykRaw || 0);
    var exVShow = Math.hypot(it.extraVxk || 0, it.extraVyk || 0);
    var vLoadTxt = 'V=' + fx(vkRawShow, 1) + (exVShow > 0.1 ? ('+' + fx(exVShow, 1)) : '') + 'kN';
    svg.push('<line x1="' + (cx - pedW / 2 - 42).toFixed(1) + '" y1="' + pedTopY.toFixed(1) + '" x2="' + (cx - pedW / 2 - 2).toFixed(1) + '" y2="' + pedTopY.toFixed(1) + '" stroke="#f59e0b" stroke-width="2" marker-end="url(#fArrV' + it.nodeId + ')"/>');
    svg.push('<text x="' + (cx - pedW / 2 - 44).toFixed(1) + '" y="' + (pedTopY - 4).toFixed(1) + '" text-anchor="end" font-size="8.3" font-weight="700" fill="#f59e0b">' + vLoadTxt + '</text>');
    // 弯矩 Mk 作用在短柱顶（含附加弯矩标注）
    var useYAxisM = (it.MykRaw || 0) >= (it.MxkRaw || 0);
    var mkShow = useYAxisM ? (it.MykRaw || 0) : (it.MxkRaw || 0);
    var exMShow = useYAxisM ? Math.abs(it.extraMyk || 0) : Math.abs(it.extraMxk || 0);
    var mLoadTxt = 'M=' + fx(mkShow, 1) + (exMShow > 0.1 ? ('+' + fx(exMShow, 1)) : '') + 'kN·m';
    svg.push('<path d="M ' + (cx + pedW / 2 + 18).toFixed(1) + ' ' + (pedTopY - 20).toFixed(1) + ' A 14 14 0 0 1 ' + (cx + pedW / 2 + 24).toFixed(1) + ' ' + (pedTopY + 3).toFixed(1) + '" fill="none" stroke="' + p.pressLine + '" stroke-width="1.6" marker-end="url(#fArrM' + it.nodeId + ')"/>');
    svg.push('<text x="' + (cx + pedW / 2 + 28).toFixed(1) + '" y="' + (pedTopY - 8).toFixed(1) + '" font-size="8.1" font-weight="700" fill="' + p.pressLine + '">' + mLoadTxt + '</text>');

    // 标高与剪力力臂尺寸标注（左侧）
    var dimX = 48;
    svg.push('<line x1="' + dimX + '" y1="' + pedTopY.toFixed(1) + '" x2="' + dimX + '" y2="' + baseY + '" stroke="' + p.dim + '" stroke-width="1"/>');
    svg.push('<line x1="' + (dimX - 4) + '" y1="' + pedTopY.toFixed(1) + '" x2="' + (dimX + 4) + '" y2="' + pedTopY.toFixed(1) + '" stroke="' + p.dim + '" stroke-width="1.1"/>');
    svg.push('<line x1="' + (dimX - 4) + '" y1="' + baseY + '" x2="' + (dimX + 4) + '" y2="' + baseY + '" stroke="' + p.dim + '" stroke-width="1.1"/>');
    svg.push('<text x="' + (dimX - 5) + '" y="' + ((pedTopY + baseY) / 2 + 3).toFixed(1) + '" text-anchor="end" font-size="8.2" font-weight="700" fill="' + p.text + '">h臂=' + fx(hArm, 2) + 'm</text>');
    svg.push('<text x="' + (cx + pedW / 2 + 6).toFixed(1) + '" y="' + (pedTopY + 12).toFixed(1) + '" font-size="7.8" fill="' + p.text + '">顶标高 ' + (pedTopElev >= 0 ? '+' : '') + fx(pedTopElev, 2) + 'm</text>');
    svg.push('<text x="20" y="' + (baseY + 10).toFixed(1) + '" font-size="7.8" fill="' + p.text + '">' + fx(baseElev, 2) + 'm</text>');

    // 基底反力分布图（梯形或三角形带零应力区）
    var maxBarH = 42, pMaxD = Math.max(it.pmax, 1), yBaseP = baseY + cTpx + 10;
    if (it.zeroStressPct > 0.1) {
      var xStart = x0 + fW * Math.min(0.85, it.zeroStressPct / 100);
      svg.push('<polygon points="' + xStart.toFixed(1) + ',' + yBaseP + ' ' + (x0 + fW).toFixed(1) + ',' + yBaseP + ' ' + (x0 + fW).toFixed(1) + ',' + (yBaseP + maxBarH) + '" fill="' + p.press + '" stroke="' + p.pressLine + '" stroke-width="1.4"/>');
      svg.push('<line x1="' + x0.toFixed(1) + '" y1="' + yBaseP + '" x2="' + xStart.toFixed(1) + '" y2="' + yBaseP + '" stroke="' + p.upliftLine + '" stroke-width="2" stroke-dasharray="4,2"/>');
      svg.push('<text x="' + ((x0 + xStart) / 2).toFixed(1) + '" y="' + (yBaseP + 13) + '" text-anchor="middle" font-size="8.5" fill="' + p.upliftLine + '">零应力 ' + fx(it.zeroStressPct, 1) + '%</text>');
      svg.push('<text x="' + (x0 + fW).toFixed(1) + '" y="' + (yBaseP + maxBarH + 12) + '" text-anchor="end" font-size="9" font-weight="700" fill="' + p.pressLine + '">pmax=' + fx(it.pmax, 1) + ' kPa</text>');
    } else {
      var hL = Math.max(4, maxBarH * (it.pmin / pMaxD));
      svg.push('<polygon points="' + x0.toFixed(1) + ',' + yBaseP + ' ' + (x0 + fW).toFixed(1) + ',' + yBaseP + ' ' + (x0 + fW).toFixed(1) + ',' + (yBaseP + maxBarH) + ' ' + x0.toFixed(1) + ',' + (yBaseP + hL).toFixed(1) + '" fill="' + p.press + '" stroke="' + p.pressLine + '" stroke-width="1.4"/>');
      svg.push('<text x="' + x0.toFixed(1) + '" y="' + (yBaseP + hL + 12).toFixed(1) + '" font-size="8.5" fill="' + p.pressLine + '">pmin=' + fx(it.pmin, 1) + '</text>');
      svg.push('<text x="' + (x0 + fW).toFixed(1) + '" y="' + (yBaseP + maxBarH + 12) + '" text-anchor="end" font-size="9" font-weight="700" fill="' + p.pressLine + '">pmax=' + fx(it.pmax, 1) + ' kPa</text>');
    }
    svg.push('<text x="' + (x0 + fW + 8) + '" y="' + (topY - 8).toFixed(1) + '" font-size="8.4" fill="' + p.text + '">H=' + fx(it.H, 2) + 'm</text>');
    svg.push('<text x="' + (x0 + fW + 8) + '" y="' + (topY + 4).toFixed(1) + '" font-size="8" fill="' + p.text + '">h₀=' + fx(it.h0, 2) + 'm</text>');
    svg.push('</svg>');
    return svg.join("");
  }

  /* ================= 1C. 独立基础详细计算书 HTML 与批量打印/导出 ================= */
  function fndBadge(ok, tOk, tFail) {
    return ok
      ? '<span class="cb-badge ok">' + esc(tOk || "✔ 满足") + '</span>'
      : '<span class="cb-badge fail">' + esc(tFail || "✘ 不满足") + '</span>';
  }

  function fndStep(title, clause, lines) {
    var body = lines.filter(Boolean).map(function (ln) {
      return '<div class="cb-eq" style="font-size:12.2px;line-height:1.75;color:var(--tx-1,#e6ecf8)">' + ln + '</div>';
    }).join("");
    return '<div class="cb-step"><div class="cb-step-head"><span class="cb-step-title" style="font-size:12.2px">' + esc(title) + '</span><span class="cb-clause">' + esc(clause) + '</span></div><div class="cb-step-body" style="padding:8px 11px;gap:4px">' + body + '</div></div>';
  }

  function renderSingleFootingCalcBody(it, opts) {
    opts = opts || {};
    var isLight = !!opts.isLight;
    var pr = it.pressure || {};
    var pu = it.punch || {};
    var cc = it.ctrlCases || {};
    var ei = it.envelopeInfo || { hasRealSls: false, hasRealUls: false, slsCount: 1, ulsCount: 1, slsTable: [], ulsTable: [] };
    var envBadgeTxt = (ei.hasRealSls || ei.hasRealUls)
      ? ('全组合真包络：SLS-k × ' + ei.slsCount + ' 组' + (ei.hasRealUls ? (' · ULS × ' + ei.ulsCount + ' 组') : (' · ULS 按 ×' + fx(it.loadFactor, 2) + ' 回退')))
      : ('单工况试算（ULS 按 ×' + fx(it.loadFactor, 2) + ' 放大）');
    var zeroModeTxt = it.allowZeroStress === "25pct" ? "允许 ≤25% 零应力区（局部脱空重分布）" : "不允许零应力区（全截面受压 pmin ≥ 0）";
    var h = [];
    h.push('<div class="cb-header-card ' + (it.ok ? 'ok' : 'fail') + '">');
    h.push('<div class="cb-hc-top"><div><div class="cb-hc-title">柱下独立基础详细计算书 · 支座 N' + it.nodeId + (it.locked ? '（手动尺寸）' : '') + '</div>');
    h.push('<div class="cb-hc-sub">GB 50007-2011《建筑地基基础设计规范》 · ' + (it.footingType === "sloped" ? "锥型独基" : "阶梯型独基") + ' · ' + esc(it.conc) + ' / ' + esc(it.rebar) + ' · ' + esc(envBadgeTxt) + '</div></div>');
    h.push(fndBadge(it.ok, "✔ 验算通过", "✘ 存在超限"));
    h.push('</div><div class="cb-kv-grid">');
    h.push('<div><span>基础尺寸 B × L × H</span><b>' + fx(it.B, 2) + ' × ' + fx(it.L, 2) + ' × ' + fx(it.H, 2) + ' m</b></div>');
    h.push('<div><span>短柱截面 / 顶标高</span><b>' + Math.round((it.pedB || it.colB) * 1000) + '×' + Math.round((it.pedH || it.colH) * 1000) + ' mm / ' + (it.pedTopElev >= 0 ? '+' : '') + fx(it.pedTopElev, 2) + ' m</b></div>');
    h.push('<div><span>埋深 d / 基底标高</span><b>' + fx(it.depth, 2) + ' m / ' + fx(it.baseElev, 2) + ' m</b></div>');
    h.push('<div><span>fa / 零应力控制</span><b>' + fx(it.fa, 0) + ' kPa / ' + (it.allowZeroStress === "25pct" ? "≤25%" : "0%") + '</b></div>');
    h.push('<div><span>pk / pmax / 零应力区</span><b>' + fx(it.pk, 1) + ' / ' + fx(it.pmax, 1) + ' kPa / ' + fx(it.zeroStressPct, 1) + '%</b></div>');
    h.push('<div><span>冲切比 / 双向配筋</span><b>' + fx(it.punchRatio, 3) + ' · ' + esc(it.barX) + ' / ' + esc(it.barY) + '</b></div>');
    h.push('</div></div>');

    h.push('<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:10px;margin:10px 0">' + drawFootingPlanSVG(it, isLight) + drawFootingSectionSVG(it, isLight) + '</div>');

    // 1. 参数与标高
    h.push('<div class="cb-sec"><h3>1. 设计依据、基本参数、短柱与垫层</h3><div class="cb-tbl-wrap"><table class="cb-tbl" style="font-size:12px"><tbody>');
    h.push('<tr><th>支座 / 类型</th><td style="text-align:left">N' + it.nodeId + '（' + (it.isFixed ? "刚接柱脚" : "铰接柱脚") + '，' + (it.is3D ? "3D" : "2D") + '）</td><th>荷载包络来源</th><td style="text-align:left">' + esc(envBadgeTxt) + (it.isUplift ? (' <span class="or-txt-fail">（上拔 minN=' + fx(it.minN, 1) + ' kN）</span>') : '') + '</td></tr>');
    h.push('<tr><th>标高与力臂</th><td style="text-align:left">室外地坪 ' + fx(it.groundElev, 2) + ' m · 基底 ' + fx(it.baseElev, 2) + ' m · 短柱顶 ' + (it.pedTopElev >= 0 ? '+' : '') + fx(it.pedTopElev, 2) + ' m（剪力力臂 <b>h臂=' + fx(it.hArm, 2) + ' m</b>）</td><th>短柱尺寸</th><td style="text-align:left"><b>' + Math.round(it.pedB * 1000) + '×' + Math.round(it.pedH * 1000) + ' mm</b>（净高 ' + fx(it.hPed, 2) + ' m，' + (it.pedManual ? '手动调整' : '按柱外包自动估算') + '，柱截面 ' + Math.round(it.colB * 1000) + '×' + Math.round(it.colH * 1000) + ' mm）</td></tr>');
    h.push('<tr><th>混凝土 / 钢筋</th><td style="text-align:left">' + esc(it.conc) + '（ft=' + fx(it.ft, 2) + ' MPa, fc=' + fx(it.fc, 1) + ' MPa）；' + esc(it.rebar) + '（fy=' + fx(it.fy, 0) + ' MPa）</td><th>保护层 / 垫层</th><td style="text-align:left">c=' + it.cover + ' mm；h₀=' + fx(it.h0, 3) + ' m；垫层 ' + it.cushionT + ' mm</td></tr>');
    h.push('<tr><th>承载力修正</th><td style="text-align:left">fak=' + fx(it.fak, 1) + ' kPa' + (it.useBearingCorr ? ('（已按 GB 50007 §5.2.4 修正）') : '（未深宽修正）') + ' · 抗震 ζa=' + fx(it.zetaA, 2) + ' → <b>fa=' + fx(it.fa, 1) + ' kPa</b></td><th>零应力区 / 长宽比</th><td style="text-align:left">' + esc(zeroModeTxt) + '；长宽比 ' + fx(it.aspectRatio || 1, 2) + ':1' + (it.limitAspect ? ('（≤' + fx(it.maxAspect || 2, 1) + ':1 ' + fndBadge(it.okAspect !== false, "✔", "✘") + '）') : '（不限）') + '</td></tr>');
    if (it.remark) { h.push('<tr><th>备注说明</th><td colspan="3" style="text-align:left">' + esc(it.remark) + '</td></tr>'); }
    h.push('</tbody></table></div></div>');

    // 2. 控制反力合成（带符号 r×F，含短柱顶剪力附加弯矩 + 附加荷载）
    var mx0S = it.MxkRawSigned != null ? it.MxkRawSigned : it.MxkRaw;
    var my0S = it.MykRawSigned != null ? it.MykRawSigned : it.MykRaw;
    var vx0S = it.VxkRawSigned != null ? it.VxkRawSigned : it.VxkRaw;
    var vy0S = it.VykRawSigned != null ? it.VykRawSigned : it.VykRaw;
    var mxBS = it.MxSigned != null ? it.MxSigned : it.Mxk;
    var myBS = it.MySigned != null ? it.MySigned : it.Myk;
    h.push('<div class="cb-sec"><h3>2. 各验算项控制组合汇总与基底内力带符号合成</h3><div class="cb-steps">');
    h.push(fndStep("主控标准组合内力换算（作用点：短柱顶 → 换算至基底 -d，按带符号 r×F 叠加）", "PKPM JCCAD 口径", [
      '承载力主控标准组合：<b>' + esc(it.ctrlCase || "CUR") + '</b>（注：各单项均独立遍历全部组合并各自取最不利控制值）',
      '柱脚作用于基础（带符号）：<code>Nk=' + fx(it.NkRaw, 2) + ' kN</code>，<code>Vx=' + fx(vx0S, 2) + ' kN</code>，<code>Vy=' + fx(vy0S, 2) + ' kN</code>，<code>Mx,0=' + fx(mx0S, 2) + ' kN·m</code>，<code>My,0=' + fx(my0S, 2) + ' kN·m</code>',
      '附加荷载（标准值）：<code>ΔNk=' + fx(it.extraNk, 2) + ' kN</code>，<code>ΔVx=' + fx(it.extraVxk, 2) + ' kN</code>，<code>ΔVy=' + fx(it.extraVyk, 2) + ' kN</code>，<code>ΔMx=' + fx(it.extraMxk, 2) + ' kN·m</code>，<code>ΔMy=' + fx(it.extraMyk, 2) + ' kN·m</code>',
      '剪力至基底附加弯矩（力臂 <code>h臂 = ' + fx(it.pedTopElev, 2) + ' - (' + fx(it.baseElev, 2) + ') = ' + fx(it.hArm, 2) + ' m</code>）：<code>ΔMx,V = -Vy总×h臂 = <b>' + fx(it.dMx, 2) + ' kN·m</b></code>；<code>ΔMy,V = +Vx总×h臂 = <b>' + fx(it.dMy, 2) + ' kN·m</b></code>',
      '基底合成标准内力：<b>Fk = ' + fx(it.Nk, 2) + ' kN</b>，<b>Mxk = ' + fx(mxBS, 2) + ' kN·m</b>，<b>Myk = ' + fx(myBS, 2) + ' kN·m</b>'
    ]));
    h.push('</div></div>');

    // 3. 地基承载力与零应力区（SLS-k 全组合独立包络）
    var bearLines = [
      '基础及回填土自重：<code>Gk = γG·d·B·L</code> = ' + fx(it.gammaG, 1) + '×' + fx(it.depth, 2) + '×' + fx(it.B, 2) + '×' + fx(it.L, 2) + ' = <b>' + fx(it.Gk, 2) + ' kN</b>；主控总竖向力 <code>Fk + Gk</code> = <b>' + fx(it.Ftot, 2) + ' kN</b>',
      '平均压应力包络（控：<code>' + esc(cc.avg || it.ctrlCase) + '</code>）：<b>pk = ' + fx(it.pk, 2) + ' kPa</b> ' + (it.okAvg ? '≤' : '&gt;') + ' fa = ' + fx(it.fa, 1) + ' kPa ' + fndBadge(it.okAvg),
      '抵抗矩与主控偏心距：<code>Wx = B·L²/6</code> = ' + fx(pr.Wx, 3) + ' m³，<code>Wy = L·B²/6</code> = ' + fx(pr.Wy, 3) + ' m³；<code>ex = |My|/(Fk+Gk)</code> = <b>' + fx(pr.ex, 3) + ' m</b>（B/6=' + fx(it.B / 6, 3) + 'm），<code>ey = |Mx|/(Fk+Gk)</code> = <b>' + fx(pr.ey, 3) + ' m</b>（L/6=' + fx(it.L / 6, 3) + 'm）'
    ];
    if (pr.method === "linear") {
      bearLines.push('主控分布（梯形全截面受压）：<code>pmin = ' + fx(it.pmin, 2) + ' kPa ≥ 0</code>');
    } else if (pr.method === "uniaxial_uplift") {
      var dimU = pr.axis === "L" ? it.L : it.B;
      bearLines.push('主控分布（单向偏心三角形重分布，式5.2.2-3）：<code>a = ' + fx(dimU, 2) + '/2 - e = ' + fx(pr.aEff, 3) + ' m</code>，受压区长 <code>3a = ' + fx(3 * pr.aEff, 3) + ' m</code>');
    } else if (pr.method === "uplift") {
      bearLines.push('主控分布：<b>存在整体净上拔（Fk+Gk ≤ 0），请核查抗拔锚栓或加大配重/基础自重！</b>');
    } else {
      bearLines.push('主控分布（双向偏心无拉力 24×24 积分平衡平面）：' + (pr.converged ? '已收敛' : '偏心过大未收敛'));
    }
    bearLines.push('边缘最大压应力包络（控：<code>' + esc(cc.max || it.ctrlCase) + '</code>）：<b>pmax = ' + fx(it.pmax, 2) + ' kPa</b> ' + (it.okMax ? '≤' : '&gt;') + ' 1.2fa = ' + fx(it.fa * 1.2, 1) + ' kPa ' + fndBadge(it.okMax));
    bearLines.push('零应力区占比包络（控：<code>' + esc(cc.zero || it.ctrlCase) + '</code>）：<b>' + fx(it.zeroStressPct, 1) + '%</b> ' + (it.okZero ? '≤' : '&gt;') + ' 允许值 <b>' + fx(it.maxZeroLim, 0) + '%</b> ' + fndBadge(it.okZero));
    if (cc.uplift) {
      bearLines.push('最小竖向力/抗浮校核（控：<code>' + esc(cc.uplift) + '</code>）：<code>min(Fk+Gk) = ' + fx(it.minFtot, 1) + ' kN</code> ' + (it.minFtot >= 0 ? fndBadge(true, "✔ 无净上拔") : fndBadge(false, "✘ 净上拔风险")));
    }
    h.push('<div class="cb-sec"><h3>3. 基底面积、偏心距、零应力区与地基承载力包络验算</h3><div class="cb-steps">' + fndStep("SLS-k 全组合独立包络核验", "GB 50007 §5.2.2 / §5.2.3", bearLines) + '</div></div>');

    // 4. 抗冲切验算（ULS 全组合 + 净反力面积分）
    h.push('<div class="cb-sec"><h3>4. 柱墩/柱边抗冲切承载力验算（ULS 全组合净反力面积分）</h3><div class="cb-steps">' + fndStep("双向冲切核验（短柱外缘 " + Math.round(it.effColB * 1000) + "×" + Math.round(it.effColH * 1000) + " mm）", "GB 50007 §8.2.8", [
      '控制基本组合：<b>' + esc(cc.punch || it.ctrlCase) + '</b>' + (pu.seismic ? ('（抗震调整系数 <code>γRE=' + fx(pu.gammaRE, 2) + '</code>）') : '') + '；抗倾覆计入 <code>1.0·Gk</code>，净反力按 <code>p_net(x,y) = max(0, p_tot - γG·d)</code> 面积分',
      '有效高度 <code>h₀ = H - c - 14</code> = <b>' + fx(pu.h0, 3) + ' m</b>，高度影响系数 <code>βhp = ' + fx(pu.betaHp, 3) + '</code>',
      'X 侧冲切（平行 L）：<code>am=' + fx(pu.amX, 3) + 'm, Al=' + fx(pu.AlX, 3) + 'm², pn均=' + fx(pu.pnAvgX, 1) + 'kPa</code> → <code>Fl=' + fx(pu.FlX, 2) + ' kN</code>，<code>Fr=' + fx(pu.FrX, 2) + ' kN</code>，比值 = <b>' + fx(pu.ratX, 3) + '</b>',
      'Y 侧冲切（平行 B）：<code>am=' + fx(pu.amY, 3) + 'm, Al=' + fx(pu.AlY, 3) + 'm², pn均=' + fx(pu.pnAvgY, 1) + 'kPa</code> → <code>Fl=' + fx(pu.FlY, 2) + ' kN</code>，<code>Fr=' + fx(pu.FrY, 2) + ' kN</code>，比值 = <b>' + fx(pu.ratY, 3) + '</b>',
      '控制结论（' + esc(pu.dir) + '）：<code>Fl / Fr = ' + fx(it.punchRatio, 3) + '</code> ' + (it.okPunch ? '≤' : '&gt;') + ' 1.000；基础总高 H=' + fx(it.H, 2) + ' m ' + (it.H >= it.hMinConstruct - 1e-6 ? '≥' : '&lt;') + ' 构造要求 ' + fx(it.hMinConstruct, 2) + ' m ' + fndBadge(it.okPunch)
    ]) + '</div></div>');

    // 5. 底板受弯与双向配筋（ULS 分向独立包络）
    h.push('<div class="cb-sec"><h3>5. 基础底板受弯计算、双向配筋与工程量（GB 50007 §8.2.11）</h3><div class="cb-tbl-wrap"><table class="cb-tbl" style="font-size:11.8px"><thead><tr><th>配筋方向</th><th>控制 ULS 组合</th><th>悬挑 l(m)</th><th>弯矩(kN·m/m)</th><th>需求 As</th><th>最小 As</th><th>实配钢筋</th><th>抗弯 Mu</th><th>利用比</th><th>结论</th></tr></thead><tbody>');
    h.push('<tr><td style="text-align:center"><b>沿 L 向（X截面）</b></td><td style="text-align:left;font-size:11px">' + esc(cc.bendX || "—") + '</td><td>' + fx(it.cantX, 3) + '</td><td>' + fx(it.Mx1, 2) + '</td><td>' + fx(it.asX, 0) + '</td><td>' + fx(it.asMin, 0) + '</td><td style="text-align:center"><b>' + esc(it.barX) + '</b></td><td>' + fx(it.MuX, 2) + '</td><td>' + fx(it.etaMX, 3) + '</td><td style="text-align:center">' + fndBadge(it.etaMX <= 1 + 1e-6 && it.barXObj.area >= it.asMin - 1) + '</td></tr>');
    h.push('<tr><td style="text-align:center"><b>沿 B 向（Y截面）</b></td><td style="text-align:left;font-size:11px">' + esc(cc.bendY || "—") + '</td><td>' + fx(it.cantY, 3) + '</td><td>' + fx(it.My1, 2) + '</td><td>' + fx(it.asY, 0) + '</td><td>' + fx(it.asMin, 0) + '</td><td style="text-align:center"><b>' + esc(it.barY) + '</b></td><td>' + fx(it.MuY, 2) + '</td><td>' + fx(it.etaMY, 3) + '</td><td style="text-align:center">' + fndBadge(it.etaMY <= 1 + 1e-6 && it.barYObj.area >= it.asMin - 1) + '</td></tr>');
    h.push('</tbody></table></div>' + fndStep("单基工程量与短柱参考校核", "参考统计", [
      '短柱轴压参考比（控：<code>' + esc(cc.ped || "—") + '</code>）：<code>Nd / (fc·pedB·pedH)</code> = <b>' + fx(it.pedCompRatio, 3) + '</b>（≤ 0.85 为宜）',
      '混凝土用量：底板 <b>' + fx(it.concVolBase, 3) + ' m³</b> + 短柱 <b>' + fx(it.concVolPed, 3) + ' m³</b> = <b>' + fx(it.concVol, 3) + ' m³</b>（未计素砼垫层）',
      '底板双向受力钢筋估算：<b>' + fx(it.rebarKg, 1) + ' kg</b>（含 5% 锚固搭接余量）'
    ]));

    // 可折叠候选组合包络比选明细（SLS-k + ULS 全部组合，含总竖向力、最小基底压应力 pmin、偏心比 e/b）
    if (ei.slsTable && ei.slsTable.length) {
      h.push('<details class="cb-details" style="margin-top:8px"><summary style="cursor:pointer;font-size:11.8px;font-weight:600;color:var(--tx-1)">查看全部参与包络比选的 SLS-k / ULS 组合明细（SLS-k 共 ' + ei.slsCount + ' 组 · ULS 共 ' + ei.ulsCount + ' 组，含最小反力 pmin）</summary>');
      h.push('<div style="margin-top:6px;font-weight:600;font-size:11.5px;color:var(--tx-1)">① SLS-k 标准组合承载力、最小反力与零应力区明细（Gk=' + fx(it.Gk, 1) + ' kN，共 ' + ei.slsTable.length + ' 组）</div>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl" style="font-size:11.2px"><thead><tr><th>组合名称</th><th>Fk(kN)</th><th>Fk+Gk</th><th>Vx/Vy</th><th>Mx/My(基底)</th><th>e/b(大)</th><th>fa</th><th>pk</th><th>pmin</th><th>pmax</th><th>零应力%</th><th>态</th></tr></thead><tbody>');
      ei.slsTable.forEach(function (r) {
        var eMax = Math.max(r.exRel || 0, r.eyRel || 0);
        h.push('<tr' + (!r.ok ? ' class="or-row-fail"' : (r.isMinF ? ' style="background:rgba(245,158,11,0.10)"' : '')) + '><td style="text-align:left">' + esc(r.caseName) + (r.isMinF ? ' <span style="color:#d97706;font-size:10px">[最小F]</span>' : '') + '</td><td>' + fx(r.Nk, 1) + '</td><td>' + fx(r.Ftot != null ? r.Ftot : (r.Nk + it.Gk), 1) + '</td><td>' + fx(r.Vx, 1) + '/' + fx(r.Vy, 1) + '</td><td>' + fx(r.Mx, 1) + '/' + fx(r.My, 1) + '</td><td>' + fx(eMax, 3) + '</td><td>' + fx(r.fa, 0) + '</td><td>' + fx(r.pk, 1) + '</td><td>' + fx(r.pmin != null ? r.pmin : 0, 1) + '</td><td>' + fx(r.pmax, 1) + '</td><td>' + fx(r.zeroStressPct, 1) + '%</td><td style="text-align:center">' + fndBadge(r.ok, "✔", "✘") + '</td></tr>');
      });
      h.push('</tbody></table></div>');
      if (ei.ulsTable && ei.ulsTable.length) {
        h.push('<div style="margin-top:6px;font-weight:600;font-size:11.5px;color:var(--tx-1)">② ULS 基本组合抗倾覆、净反力、冲切与双向受弯明细（共 ' + ei.ulsTable.length + ' 组）</div>');
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl" style="font-size:11.2px"><thead><tr><th>组合名称</th><th>Nd(kN)</th><th>Nd+Gk</th><th>Mx/My(基底)</th><th>e/b(大)</th><th>总pmin</th><th>零应力%</th><th>净pmax</th><th>冲切比</th><th>Mx1</th><th>My1</th></tr></thead><tbody>');
        ei.ulsTable.forEach(function (r) {
          var eMaxU = Math.max(r.exRel || 0, r.eyRel || 0);
          h.push('<tr' + (r.isOverturn ? ' class="or-row-fail"' : (r.isMinF ? ' style="background:rgba(245,158,11,0.10)"' : '')) + '><td style="text-align:left">' + esc(r.caseName) + (r.isMinF ? ' <span style="color:#d97706;font-size:10px">[最小F]</span>' : '') + (r.isOverturn ? ' <span class="or-txt-fail">[倾覆]</span>' : '') + '</td><td>' + fx(r.Nd, 1) + '</td><td>' + fx(r.FtotD != null ? r.FtotD : (r.Nd + it.Gk), 1) + '</td><td>' + fx(r.Mx, 1) + '/' + fx(r.My, 1) + '</td><td>' + (eMaxU > 10 ? '&gt;10' : fx(eMaxU, 3)) + '</td><td>' + fx(r.pminTot != null ? r.pminTot : 0, 1) + '</td><td>' + fx(r.zeroPctTot != null ? r.zeroPctTot : 0, 1) + '%</td><td>' + fx(r.pmaxNet, 1) + '</td><td>' + fx(r.punchRatio, 3) + '</td><td>' + fx(r.Mx1, 2) + '</td><td>' + fx(r.My1, 2) + '</td></tr>');
        });
        h.push('</tbody></table></div>');
      }
      h.push('</details>');
    }
    h.push('</div>');

    if (it.ulsOverturnCase) {
      h.push('<div class="cb-conclusion fail" style="margin-bottom:8px"><div class="cb-con-t">⚠ 警告：基本组合 <b>' + esc(it.ulsOverturnCase) + '</b> 下基底净反力偏心距超过 B/2 或 L/2（e &gt; b/2），存在倾覆风险！请加大基础尺寸、核查荷载组合或补充抗拔/配重措施。</div></div>');
    }
    h.push('<div class="cb-conclusion ' + (it.ok ? 'ok' : 'fail') + '"><div class="cb-con-t">' + (it.ok ? '✔ 结论：支座 N' + it.nodeId + ' 独立基础满足地基承载力、零应力区、抗冲切及双向受弯配筋全部要求。' : '✘ 结论：支座 N' + it.nodeId + ' 独立基础存在超限项，请加大基础尺寸/高度、调整配筋或检查零应力区与标高设置。') + '</div></div>');
    return h.join("");
  }

  function renderFoundationCalcHtml(it, res, opts) {
    opts = opts || {};
    var h = ['<div class="cb-doc">'];
    if (!opts.forPrint && !opts.hideToolbar) {
      h.push('<div class="cb-toolbar cb-no-print">');
      h.push('<button type="button" class="cb-btn-reset" data-fcb-act="backTable">← 返回基础表</button>');
      h.push('<button type="button" class="cb-btn-reset" data-fcb-act="printOne">🖨 打印本基础</button>');
      h.push('<button type="button" class="cb-btn-reset" data-fcb-act="exportOneHtml">📄 导出 HTML</button>');
      h.push('<button type="button" class="cb-btn-reset" data-fcb-act="exportOneWord">📝 导出 Word</button>');
      h.push('<button type="button" class="cb-btn-reset" data-fcb-act="exportAllHtml">📚 一键导出全部基础</button>');
      h.push('</div>');
    }
    h.push(renderSingleFootingCalcBody(it, opts));
    h.push('</div>');
    return h.join("");
  }

  function renderAllFoundationsBodyHtml(res, opts) {
    opts = opts || {};
    var isLight = opts.isLight !== false;
    var p = res.params || {};
    var h = ['<div class="cb-doc">'];
    // 汇总封面与一览表
    h.push('<div class="cb-header-card ' + (res.failCount === 0 ? 'ok' : 'fail') + '">');
    h.push('<div class="cb-hc-top"><div><div class="cb-hc-title">柱下独立基础计算书汇总（全楼共 ' + res.items.length + ' 个柱基）</div>');
    h.push('<div class="cb-hc-sub">GB 50007-2011 · fa=' + fx(p.fa, 0) + ' kPa · 埋深 d=' + fx(p.depth, 2) + ' m · ' + esc(p.conc) + '/' + esc(p.rebar) + ' · 零应力区控制：' + (p.allowZeroStress === "25pct" ? "允许≤25%" : "不允许(pmin≥0)") + '</div></div>');
    h.push(fndBadge(res.failCount === 0, "✔ 全部通过", "✘ 超限 " + res.failCount + " 个"));
    h.push('</div><div class="cb-kv-grid">');
    h.push('<div><span>基础总数量</span><b>' + res.items.length + ' 个</b></div>');
    h.push('<div><span>混凝土总量</span><b>' + fx(res.totalVol, 2) + ' m³</b></div>');
    h.push('<div><span>估算受力钢筋总重</span><b>' + fx(res.totalRebarKg, 1) + ' kg</b></div>');
    h.push('</div></div>');

    h.push('<div class="cb-sec"><h3>基础选型与验算汇总一览表</h3><div class="cb-tbl-wrap"><table class="cb-tbl" style="font-size:11.8px"><thead><tr><th>支座</th><th>控制工况</th><th>Nk(kN)</th><th>Mxk/Myk</th><th>B×L×H(m)</th><th>pmax/1.2fa</th><th>零应力区%</th><th>冲切比</th><th>底板配筋 X/Y</th><th>砼量(m³)</th><th>结论</th></tr></thead><tbody>');
    res.items.forEach(function (it) {
      h.push('<tr' + (!it.ok ? ' class="or-row-fail"' : '') + '><td style="text-align:center"><b>N' + it.nodeId + '</b></td><td style="text-align:center">' + esc(it.ctrlCase || "CUR") + '</td><td>' + fx(it.Nk, 1) + '</td><td style="text-align:center">' + fx(it.Mxk, 1) + '/' + fx(it.Myk, 1) + '</td><td style="text-align:center"><b>' + fx(it.B, 2) + '×' + fx(it.L, 2) + '×' + fx(it.H, 2) + '</b></td><td style="text-align:center">' + fx(it.pmax, 1) + '/' + fx(it.fa * 1.2, 0) + '</td><td style="text-align:center">' + fx(it.zeroStressPct, 1) + '%</td><td style="text-align:center">' + fx(it.punchRatio, 2) + '</td><td style="text-align:center">' + esc(it.barX) + ' / ' + esc(it.barY) + '</td><td>' + fx(it.concVol, 2) + '</td><td style="text-align:center">' + fndBadge(it.ok, "✔", "✘") + '</td></tr>');
    });
    h.push('</tbody></table></div></div>');

    res.items.forEach(function (it) {
      h.push('<div style="page-break-before:always;margin-top:18px;padding-top:12px;border-top:2px dashed #94a3b8">' + renderSingleFootingCalcBody(it, { isLight: isLight, forPrint: true }) + '</div>');
    });
    h.push('</div>');
    return h.join("");
  }

  function buildFoundationExportHtml(res, opts) {
    opts = opts || {};
    var asWord = !!opts.asWord;
    var singleItem = null;
    if (opts.nodeId != null && res && res.items) {
      singleItem = res.items.filter(function (x) { return String(x.nodeId) === String(opts.nodeId); })[0] || null;
    }
    var title = singleItem
      ? ("FrameLab 独立基础计算书 - 支座 N" + singleItem.nodeId)
      : ("FrameLab 柱下独立基础计算书汇总（共 " + (res ? res.items.length : 0) + " 个）");
    var body = singleItem
      ? ('<div class="cb-doc">' + renderSingleFootingCalcBody(singleItem, { isLight: true, forPrint: true }) + '</div>')
      : renderAllFoundationsBodyHtml(res, { isLight: true, forPrint: true });
    var nsAttr = asWord ? ' xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"' : '';
    var css = [
      'body{margin:18px auto;max-width:980px;padding:0 16px;font-family:"Microsoft YaHei","PingFang SC",sans-serif;font-size:12px;color:#1e293b;background:#fff;line-height:1.55}',
      '.cb-header-card{border:1px solid #cbd5e6;border-left:4px solid #15803d;border-radius:6px;padding:12px 14px;background:#f8fafc;margin-bottom:10px}',
      '.cb-header-card.fail{border-left-color:#dc2626}',
      '.cb-hc-top{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:8px}',
      '.cb-hc-title{font-size:15.5px;font-weight:700;color:#0f172a}.cb-hc-sub{font-size:11px;color:#475569;margin-top:2px}',
      '.cb-kv-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px 12px;font-size:11px}',
      '.cb-kv-grid span{display:block;color:#64748b;font-size:10px}.cb-kv-grid b{color:#0f172a}',
      '.cb-sec{margin:12px 0;page-break-inside:avoid}',
      '.cb-sec h3{font-size:13px;margin:0 0 6px;padding:4px 8px;background:#eef3fa;border-left:3px solid #0b7fa8;color:#0f172a}',
      '.cb-step{border:1px solid #cbd5e6;border-radius:4px;overflow:hidden;margin-bottom:6px;background:#fff}',
      '.cb-step-head{display:flex;justify-content:space-between;align-items:center;padding:5px 10px;background:#eef3fa;border-bottom:1px solid #cbd5e6;font-size:12px}',
      '.cb-step-title{font-weight:700;color:#0f172a}.cb-clause{font-size:10.5px;color:#475569;font-family:Consolas,monospace}',
      '.cb-step-body{padding:8px 11px}.cb-eq{font-size:12px;line-height:1.75;color:#0f172a;margin-bottom:3px}',
      '.cb-eq code{font-family:Consolas,monospace;background:#eef2f7;color:#0369a1;padding:1px 4px;border-radius:3px;font-size:11.5px}',
      '.cb-tbl{width:100%;border-collapse:collapse;font-size:11.8px;margin-bottom:6px}',
      '.cb-tbl th,.cb-tbl td{border:1px solid #cbd5e6;padding:5px 7px;text-align:right;color:#0f172a}',
      '.cb-tbl th{background:#f1f5f9;color:#334155;font-weight:600;text-align:center}',
      '.or-row-fail td{background:#fef2f2;color:#991b1b}.or-txt-fail{color:#dc2626;font-weight:700}',
      '.cb-badge{display:inline-block;padding:1px 6px;border-radius:10px;font-size:10px;font-weight:700}',
      '.cb-badge.ok{background:#dcfce7;color:#166534}.cb-badge.fail{background:#fee2e2;color:#b91c1c}',
      '.cb-conclusion{margin-top:10px;padding:8px 12px;border-radius:6px;border:1px solid #86efac;background:#f0fdf4;color:#14532d;font-weight:700}',
      '.cb-conclusion.fail{border-color:#fca5a5;background:#fef2f2;color:#991b1b}',
      '.cb-svg{max-width:100%;height:auto;display:block}',
      'code{font-family:Consolas,monospace;background:#eef2f7;padding:1px 4px;border-radius:3px;font-size:11px}',
      '@media print{body{margin:6mm;max-width:none}.cb-no-print{display:none}}'
    ].join("\n");
    return '<!DOCTYPE html><html lang="zh-CN"' + nsAttr + '><head><meta charset="utf-8"/><title>' + esc(title) + '</title><style>' + css + '</style></head><body>' + body + '</body></html>';
  }

  function downloadTextFile(filename, content, mime) {
    var blob = new Blob(["\uFEFF" + content], { type: mime || "text/html;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 200);
  }

  /* ================= 2. 设计面板超限构件排行 ================= */
  function getRankedMembers(designRes, model) {
    if (!designRes || !designRes.members) { return []; }
    var arr = [];
    Object.keys(designRes.members).forEach(function (k) {
      var mid = +k;
      var r = designRes.members[mid];
      if (!r) { return; }
      var eta = (r.planInfo && r.planInfo.maxEta != null) ? Number(r.planInfo.maxEta) :
        (r.type === "steel" ? Number(r.ratio || 0) : (r.ok ? 0.65 : 1.15));
      var tags = (r.planInfo && r.planInfo.failTags) ? r.planInfo.failTags.slice() : [];
      if (!r.ok && !tags.length) { tags.push("超限"); }
      var kindLbl = (r.cls && r.cls.label) || (r.kind === "col" ? "柱" : r.kind === "brace" ? "斜撑" : "梁");
      arr.push({ mid: mid, ok: !!r.ok, eta: eta, tags: tags, kind: kindLbl, type: r.type });
    });
    arr.sort(function (a, b) {
      if (a.ok !== b.ok) { return a.ok ? 1 : -1; }
      return b.eta - a.eta;
    });
    return arr;
  }

  function renderOverlimitList(container, designRes, model, onSelectMember) {
    if (!container) { return; }
    var ranked = getRankedMembers(designRes, model);
    if (!ranked.length) {
      container.innerHTML = '<div style="font-size:11px;color:var(--tx-3);padding:4px 0">运行设计后此处自动按利用比 η 排行超限构件。</div>';
      return;
    }
    var fails = ranked.filter(function (x) { return !x.ok; });
    var topList = (fails.length ? fails : ranked).slice(0, 10);
    var head = fails.length
      ? '<div style="font-size:11px;color:#ef4444;font-weight:600;margin-bottom:4px">检出 ' + fails.length + ' 根超限构件（点击居中定位并开计算书）</div>'
      : '<div style="font-size:11px;color:#16a34a;font-weight:600;margin-bottom:4px">全部通过 · 利用比 Top ' + topList.length + '（点击直达计算书）</div>';

    var rows = topList.map(function (it) {
      var bg = it.ok ? "rgba(22,163,74,0.08)" : "rgba(239,68,68,0.12)";
      var bd = it.ok ? "rgba(22,163,74,0.28)" : "rgba(239,68,68,0.40)";
      var fg = it.ok ? "var(--tx-1)" : "#ef4444";
      var tagTxt = it.tags.length ? it.tags.join("·") : "正常";
      return '<button type="button" data-ol-mid="' + it.mid + '" style="display:flex;align-items:center;justify-content:space-between;width:100%;padding:4px 7px;margin-bottom:3px;border-radius:4px;border:1px solid ' + bd + ';background:' + bg + ';color:' + fg + ';font-size:11px;cursor:pointer;text-align:left">'
        + '<span><b>M' + it.mid + '</b> ' + esc(it.kind) + ' <span style="opacity:0.85">' + esc(tagTxt) + '</span></span>'
        + '<span style="font-family:monospace;font-weight:700">η=' + fx(it.eta, 2) + '</span>'
        + '</button>';
    }).join("");

    container.innerHTML = head + rows;
    var btns = container.querySelectorAll("[data-ol-mid]");
    for (var i = 0; i < btns.length; i++) {
      btns[i].addEventListener("click", function () {
        var mid = parseInt(this.getAttribute("data-ol-mid"), 10);
        if (typeof onSelectMember === "function") { onSelectMember(mid); }
      });
    }
  }

  /* ================= 3. 通用弹窗容器（表格批改 / 方案快照对比） + 可拖动独立基础浮动窗口 ================= */
  var _snapshots = [];

  function ensureModalRoot() {
    var m = document.getElementById("proToolsModal");
    if (m) { return m; }
    m = document.createElement("div");
    m.id = "proToolsModal";
    m.className = "modal-mask hidden";
    m.style.cssText = "position:fixed;inset:0;z-index:9999;background:rgba(10,14,22,0.58);display:flex;align-items:center;justify-content:center;padding:18px;";
    m.innerHTML = '<div style="width:min(1040px,96vw);max-height:88vh;display:flex;flex-direction:column;background:var(--bg-panel,#1b2030);color:var(--tx-1,#e6ecf8);border:1px solid var(--bd-strong,#3a4460);border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.45);overflow:hidden">'
      + '<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--bd,#2e364e);background:var(--bg-card,rgba(255,255,255,0.03))">'
      + '<b id="proModalTitle" style="font-size:13.5px">专业工具</b>'
      + '<button type="button" id="proModalClose" style="border:1px solid var(--bd-ctrl,#3e4866);background:transparent;color:var(--tx-1,#e6ecf8);border-radius:4px;padding:2px 9px;cursor:pointer;font-size:13px">×</button>'
      + '</div>'
      + '<div id="proModalBody" style="padding:12px 14px;overflow:auto;flex:1;font-size:12px"></div>'
      + '</div>';
    document.body.appendChild(m);
    m.addEventListener("click", function (ev) { if (ev.target === m) { m.classList.add("hidden"); m.style.display = "none"; } });
    document.getElementById("proModalClose").addEventListener("click", function () { m.classList.add("hidden"); m.style.display = "none"; });
    return m;
  }

  function showModal(title, html) {
    var m = ensureModalRoot();
    document.getElementById("proModalTitle").textContent = title;
    document.getElementById("proModalBody").innerHTML = html;
    m.classList.remove("hidden");
    m.style.display = "flex";
    return document.getElementById("proModalBody");
  }

  function ensureFoundationFloatWin() {
    var win = document.getElementById("fndFloatWin");
    if (win) { return win; }
    win = document.createElement("div");
    win.id = "fndFloatWin";
    win.style.cssText = "position:fixed;right:20px;bottom:24px;width:min(940px,94vw);max-height:76vh;z-index:9950;display:flex;flex-direction:column;background:var(--bg-panel,#1b2030);color:var(--tx-1,#e6ecf8);border:1px solid var(--bd-strong,#4a5678);border-radius:8px;box-shadow:0 16px 42px rgba(0,0,0,0.48);overflow:hidden;resize:both;min-width:420px;min-height:180px;";
    win.innerHTML =
      '<div id="fndFloatHead" style="display:flex;align-items:center;gap:6px;padding:7px 10px;border-bottom:1px solid var(--bd,#2e364e);background:var(--bg-card,rgba(255,255,255,0.05));cursor:move;user-select:none">'
      + '<b style="font-size:12.5px">🏗 柱下独立基础设计（GB 50007）</b>'
      + '<span id="fndDragHint" style="font-size:10.5px;opacity:0.7">（可拖动标题栏 · 单击高亮联动 / 双击打开计算书）</span>'
      + '<span style="flex:1"></span>'
      + '<button type="button" id="fndWinDock" title="停靠图形区底部 / 还原浮窗" style="border:1px solid var(--bd-ctrl,#3e4866);background:transparent;color:var(--tx-1,#e6ecf8);border-radius:4px;padding:1px 7px;cursor:pointer;font-size:11px">📌 停靠底部</button>'
      + '<button type="button" id="fndWinMin" title="折叠/展开" style="border:1px solid var(--bd-ctrl,#3e4866);background:transparent;color:var(--tx-1,#e6ecf8);border-radius:4px;padding:1px 8px;cursor:pointer;font-size:12px">—</button>'
      + '<button type="button" id="fndWinClose" title="关闭" style="border:1px solid var(--bd-ctrl,#3e4866);background:transparent;color:var(--tx-1,#e6ecf8);border-radius:4px;padding:1px 8px;cursor:pointer;font-size:13px">×</button>'
      + '</div>'
      + '<div id="fndFloatBody" style="padding:8px 10px;overflow:auto;flex:1;font-size:12px"></div>';
    document.body.appendChild(win);

    var head = win.querySelector("#fndFloatHead");
    var dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
    head.addEventListener("pointerdown", function (ev) {
      if (ev.target && ev.target.tagName === "BUTTON") { return; }
      if (win._fndDocked) { return; }
      var rect = win.getBoundingClientRect();
      win.style.left = rect.left + "px"; win.style.top = rect.top + "px";
      win.style.right = "auto"; win.style.bottom = "auto";
      dragging = true; sx = ev.clientX; sy = ev.clientY; ox = rect.left; oy = rect.top;
      if (head.setPointerCapture) { try { head.setPointerCapture(ev.pointerId); } catch (e) {} }
    });
    head.addEventListener("pointermove", function (ev) {
      if (!dragging) { return; }
      var vw = window.innerWidth || 1280, vh = window.innerHeight || 720;
      win.style.left = Math.max(4, Math.min(vw - 120, ox + ev.clientX - sx)) + "px";
      win.style.top = Math.max(4, Math.min(vh - 44, oy + ev.clientY - sy)) + "px";
    });
    function endDrag() { dragging = false; }
    head.addEventListener("pointerup", endDrag);
    head.addEventListener("pointercancel", endDrag);

    win._applyDockLayout = function (dock) {
      win._fndDocked = !!dock;
      var dockBtn = win.querySelector("#fndWinDock");
      var hint = win.querySelector("#fndDragHint");
      if (dock) {
        var cv = document.getElementById("cvwrap") || document.getElementById("stagePanel");
        var r = cv ? cv.getBoundingClientRect() : null;
        var vw = window.innerWidth || 1280, vh = window.innerHeight || 720;
        if (r && r.width > 160) {
          win.style.left = Math.max(0, Math.round(r.left)) + "px";
          win.style.width = Math.max(320, Math.round(r.width)) + "px";
          win.style.top = "auto";
          win.style.right = "auto";
          win.style.bottom = Math.max(0, Math.round(vh - r.bottom)) + "px";
          win.style.maxHeight = Math.max(150, Math.min(230, Math.round(r.height * 0.42))) + "px";
        } else {
          win.style.left = "8px"; win.style.right = "8px"; win.style.width = "auto";
          win.style.top = "auto"; win.style.bottom = "8px"; win.style.maxHeight = "210px";
        }
        win.style.minWidth = "300px";
        win.style.minHeight = "120px";
        win.style.resize = "vertical";
        win.style.borderRadius = "6px 6px 0 0";
        head.style.cursor = "default";
        if (dockBtn) { dockBtn.textContent = "🗗 还原浮窗"; }
        if (hint) { hint.textContent = "（已停靠主图底部 · 单击高亮联动 / 双击打开计算书）"; }
      } else {
        win.style.width = "min(940px,94vw)";
        win.style.maxHeight = "76vh";
        win.style.left = "auto"; win.style.top = "auto";
        win.style.right = "20px"; win.style.bottom = "24px";
        win.style.minWidth = "420px";
        win.style.minHeight = "180px";
        win.style.resize = "both";
        win.style.borderRadius = "8px";
        head.style.cursor = "move";
        if (dockBtn) { dockBtn.textContent = "📌 停靠底部"; }
        if (hint) { hint.textContent = "（可拖动标题栏 · 单击高亮联动 / 双击打开计算书）"; }
      }
    };

    window.addEventListener("resize", function () {
      if (win._fndDocked && win.style.display !== "none") { win._applyDockLayout(true); }
    });

    var body = win.querySelector("#fndFloatBody");
    var minBtn = win.querySelector("#fndWinMin");
    minBtn.addEventListener("click", function () {
      var collapsed = body.style.display === "none";
      body.style.display = collapsed ? "block" : "none";
      win.style.height = collapsed ? "" : "auto";
      win.style.resize = collapsed ? (win._fndDocked ? "vertical" : "both") : "none";
      minBtn.textContent = collapsed ? "—" : "▢";
    });
    win.querySelector("#fndWinClose").addEventListener("click", function () { win.style.display = "none"; });
    return win;
  }

  /* 3A. 可拖动/可停靠柱下独立基础交互窗口（含PKPM完整参数、单基独立设置、支座高亮、详算书与一键批量输出） */
  function openFoundationModal(ctx, opts) {
    ctx = ctx || {};
    opts = opts || {};
    var state = ctx.state || {};
    if (!state.foundationCfg) { state.foundationCfg = defaultFoundationConfig({}); }
    if (!state.foundationOverrides) { state.foundationOverrides = {}; }
    var gCfg = defaultFoundationConfig(state.foundationCfg);
    var ovMap = state.foundationOverrides;
    var showSettings = false;
    var editNodeId = null;
    var selectedNodeId = opts.selectedNodeId != null ? opts.selectedNodeId : null;
    var lastRes = null;

    var win = ensureFoundationFloatWin();
    var dockSlotInit = document.getElementById("fndDockSlot");
    var wantDock = opts.dock !== undefined ? !!opts.dock : !!dockSlotInit;
    win._applyDockLayout(wantDock);
    var body = win.querySelector("#fndFloatBody");
    body.style.display = "block";
    if (!wantDock) { win.style.display = "flex"; }

    var dockBtn = win.querySelector("#fndWinDock");
    if (dockBtn) {
      dockBtn.onclick = function () {
        win._applyDockLayout(!win._fndDocked);
        render();
      };
    }

    function notifyResize() {
      if (typeof ctx.onResize === "function") { ctx.onResize(); }
    }

    function syncDockCompact(dockSlot) {
      if (!dockSlot || dockSlot.classList.contains("hidden")) { return; }
      var w = dockSlot.clientWidth || (dockSlot.getBoundingClientRect ? dockSlot.getBoundingClientRect().width : 0) || 1000;
      dockSlot.classList.toggle("fnd-compact", w < 860);
    }

    function ensureDockObservers(dockSlot) {
      if (!dockSlot || dockSlot._fndObserved) { return; }
      dockSlot._fndObserved = true;
      if (typeof ResizeObserver === "function") {
        var ro = new ResizeObserver(function () { syncDockCompact(dockSlot); });
        ro.observe(dockSlot);
        dockSlot._fndRO = ro;
      }
      window.addEventListener("resize", function () { syncDockCompact(dockSlot); });
    }

    function applyDockHeight(dockSlot, hasExpandedPanel) {
      if (!dockSlot) { return; }
      var baseH = win._fndDockHeight;
      if (!(baseH > 0)) {
        var rszEl = dockSlot.querySelector(".fnd-dock-resizer");
        var headEl = dockSlot.querySelector(".fnd-dock-head");
        var theadEl = dockSlot.querySelector("thead");
        var firstRow = dockSlot.querySelector("tbody tr");
        var rszH = (rszEl && rszEl.offsetHeight) ? rszEl.offsetHeight : 6;
        var headH = (headEl && headEl.offsetHeight) ? headEl.offsetHeight : 28;
        var theadH = (theadEl && theadEl.offsetHeight) ? theadEl.offsetHeight : 26;
        var rowH = (firstRow && firstRow.offsetHeight) ? firstRow.offsetHeight : 26;
        baseH = Math.max(120, Math.min(240, Math.round(rszH + headH + theadH + rowH * 3 + 2)));
        win._fndDefaultDockHeight = baseH;
      }
      if (hasExpandedPanel) {
        var parentH = (dockSlot.parentNode && dockSlot.parentNode.clientHeight) ? dockSlot.parentNode.clientHeight : (window.innerHeight || 720);
        var expH = Math.min(Math.round(parentH * 0.68), Math.max(baseH, 360));
        dockSlot.style.height = expH + "px";
      } else {
        dockSlot.style.height = baseH + "px";
      }
    }

    function bindDockResizer(dockSlot) {
      var resizer = dockSlot && dockSlot.querySelector(".fnd-dock-resizer");
      if (!resizer) { return; }
      var dragging = false, sy = 0, sh = 0, rafId = 0;
      resizer.addEventListener("pointerdown", function (ev) {
        ev.preventDefault();
        dragging = true;
        sy = ev.clientY;
        sh = dockSlot.getBoundingClientRect ? dockSlot.getBoundingClientRect().height : (dockSlot.offsetHeight || 196);
        resizer.classList.add("dragging");
        if (resizer.setPointerCapture) { try { resizer.setPointerCapture(ev.pointerId); } catch (e) {} }
      });
      resizer.addEventListener("pointermove", function (ev) {
        if (!dragging) { return; }
        var parentH = (dockSlot.parentNode && dockSlot.parentNode.clientHeight) ? dockSlot.parentNode.clientHeight : (window.innerHeight || 720);
        var maxH = Math.max(220, Math.round(parentH * 0.72));
        var nextH = Math.max(110, Math.min(maxH, Math.round(sh + (sy - ev.clientY))));
        dockSlot.style.height = nextH + "px";
        win._fndDockHeight = nextH;
        if (!rafId && typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(function () {
            rafId = 0;
            notifyResize();
          });
        }
      });
      function endDrag() {
        if (!dragging) { return; }
        dragging = false;
        resizer.classList.remove("dragging");
        notifyResize();
      }
      resizer.addEventListener("pointerup", endDrag);
      resizer.addEventListener("pointercancel", endDrag);
    }

    function persistCfg() {
      state.foundationCfg = Object.assign({}, gCfg);
      state.foundationOverrides = ovMap;
    }

    function printHtmlDoc(html, isPdf) {
      if (typeof ctx.onPrintHtml === "function") { ctx.onPrintHtml(html, isPdf); return; }
      var pa = document.getElementById("printArea");
      if (pa) { pa.innerHTML = html; window.print(); return; }
      var w = window.open("", "_blank");
      if (w) { w.document.write(html); w.document.close(); setTimeout(function () { w.print(); }, 250); }
    }

    function compute() {
      lastRes = designFoundations(Object.assign({}, gCfg, {
        model: ctx.model, ana: ctx.ana, memSec: ctx.memSec,
        caseAnas: ctx.caseAnas, combos: ctx.combos,
        state: ctx.state,
        is3D: ctx.state && ctx.state.dim === "3d" ? true : (ctx.state && ctx.state.dim === "2d" ? false : undefined),
        overrides: ovMap
      }));
      return lastRes;
    }

    function renderSettingsPanelHtml(p) {
      var sh = [];
      sh.push('<div style="padding:8px 10px;border:1px solid #0b7fa8;border-radius:6px;background:rgba(11,127,168,0.07)">');
      sh.push('<div style="font-weight:700;margin-bottom:6px;font-size:12px">全局独立基础设计参数设置（PKPM JCCAD / GB 50007-2011）</div>');
      sh.push('<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(148px,1fr));gap:7px;font-size:11px">');
      sh.push('<label>承载力特征值 fak (kPa)<br/><input id="fs-fa" type="number" value="' + p.fa + '" min="50" max="1000" step="10" style="width:100%" /></label>');
      sh.push('<label>基础埋深 d (m)<br/><input id="fs-d" type="number" value="' + p.depth + '" min="0.4" max="8" step="0.1" style="width:100%" /></label>');
      sh.push('<label>室外地坪标高 (m)<br/><input id="fs-ge" type="number" value="' + p.groundElev + '" step="0.05" style="width:100%" /></label>');
      sh.push('<label><b>短柱顶标高 (m)</b><br/><input id="fs-pt" type="number" value="' + p.pedTopElev + '" step="0.05" title="钢柱柱脚荷载作用标高，用于计算剪力附加弯矩 Vk×h臂" style="width:100%" /></label>');
      sh.push('<label>短柱每侧外包余量 (m)<br/><input id="fs-pm" type="number" value="' + p.pedMargin + '" min="0.05" max="0.5" step="0.05" style="width:100%" /></label>');
      sh.push('<label>土与基础重度 γG<br/><input id="fs-gg" type="number" value="' + p.gammaG + '" min="15" max="25" step="0.5" style="width:100%" /></label>');
      sh.push('<label>混凝土等级<br/><select id="fs-conc" style="width:100%">' + Object.keys(CONC_FT).map(function (c) { return '<option value="' + c + '"' + (p.conc === c ? ' selected' : '') + '>' + c + ' (ft=' + CONC_FT[c] + ')</option>'; }).join("") + '</select></label>');
      sh.push('<label>底板钢筋等级<br/><select id="fs-rebar" style="width:100%">' + Object.keys(REBAR_FY).map(function (r) { return '<option value="' + r + '"' + (p.rebar === r ? ' selected' : '') + '>' + r + ' (fy=' + REBAR_FY[r] + ')</option>'; }).join("") + '</select></label>');
      sh.push('<label>保护层 c (mm)<br/><input id="fs-cov" type="number" value="' + p.cover + '" min="35" max="100" step="5" style="width:100%" /></label>');
      sh.push('<label>垫层厚度 (mm)<br/><input id="fs-cush" type="number" value="' + p.cushionT + '" min="0" max="200" step="20" style="width:100%" /></label>');
      sh.push('<label>基础形式<br/><select id="fs-type" style="width:100%"><option value="stepped"' + (p.footingType === "stepped" ? ' selected' : '') + '>阶梯型独基</option><option value="sloped"' + (p.footingType === "sloped" ? ' selected' : '') + '>锥型独基</option></select></label>');
      sh.push('<label>最小基础高 Hmin (m)<br/><input id="fs-minh" type="number" value="' + p.minH + '" min="0.3" max="1.5" step="0.05" style="width:100%" /></label>');
      sh.push('<label>荷载基本组合系数<br/><input id="fs-lf" type="number" value="' + p.loadFactor + '" min="1.0" max="1.6" step="0.05" style="width:100%" /></label>');
      sh.push('<label>抗震承载力系数 ζa<br/><input id="fs-za" type="number" value="' + p.zetaA + '" min="1.0" max="1.6" step="0.1" style="width:100%" /></label>');
      sh.push('<label style="grid-column:span 2">基底零应力区控制模式（GB 50007 §5.2.2）<br/><select id="fs-zero" style="width:100%">'
        + '<option value="none"' + (p.allowZeroStress === "none" ? ' selected' : '') + '>不允许零应力区（pmin ≥ 0 / e ≤ b/6）</option>'
        + '<option value="25pct"' + (p.allowZeroStress === "25pct" ? ' selected' : '') + '>允许 ≤25% 零应力区（三角形/双向积分重分布）</option>'
        + '</select></label>');
      sh.push('<label style="display:flex;align-items:center;gap:4px;align-self:end"><input id="fs-limar" type="checkbox"' + (p.limitAspect !== false ? ' checked' : '') + ' /><b>限制长宽比</b></label>');
      sh.push('<label>最大长宽比 (:1)<br/><input id="fs-maxar" type="number" value="' + fx(p.maxAspect || 2.0, 1) + '" min="1.0" max="5.0" step="0.1" title="自动选型与验算时要求 max(B/L, L/B) ≤ 该值（默认 2:1）" style="width:100%" /></label>');
      sh.push('<label><b>最大利用率</b> (自动选型)<br/><input id="fs-maxu" type="number" value="' + fx(p.maxUtil != null ? p.maxUtil : 0.95, 2) + '" min="0.50" max="1.00" step="0.05" title="自动选型时控制 pk/fa、pmax/1.2fa、冲切比 ≤ 该值以预留余量；锁定尺寸验算仍按 1.00 规范限值" style="width:100%" /></label>');
      sh.push('</div>');
      sh.push('<div style="margin-top:8px;padding-top:6px;border-top:1px dashed var(--bd);display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:6px;font-size:11px">');
      sh.push('<label style="grid-column:1/-1;font-weight:700">附加荷载（模拟门刚窗下坎墙 / 地梁 / 设备，全局默认值，单基可独立覆写）</label>');
      sh.push('<label>附加竖向力 ΔNk (kN)<br/><input id="fs-enk" type="number" value="' + p.extraNk + '" step="5" style="width:100%" /></label>');
      sh.push('<label>附加弯矩 ΔMxk<br/><input id="fs-emx" type="number" value="' + p.extraMxk + '" step="2" style="width:100%" /></label>');
      sh.push('<label>附加弯矩 ΔMyk<br/><input id="fs-emy" type="number" value="' + p.extraMyk + '" step="2" style="width:100%" /></label>');
      sh.push('<label>附加剪力 ΔVxk<br/><input id="fs-evx" type="number" value="' + p.extraVxk + '" step="1" style="width:100%" /></label>');
      sh.push('<label>附加剪力 ΔVyk<br/><input id="fs-evy" type="number" value="' + p.extraVyk + '" step="1" style="width:100%" /></label>');
      sh.push('</div>');
      sh.push('<div style="margin-top:8px;padding-top:6px;border-top:1px dashed var(--bd);display:grid;grid-template-columns:repeat(auto-fill,minmax(125px,1fr));gap:6px;font-size:11px;align-items:end">');
      sh.push('<label style="display:flex;align-items:center;gap:4px;grid-column:span 2"><input id="fs-corr" type="checkbox"' + (p.useBearingCorr ? ' checked' : '') + ' /><b>启用承载力深宽修正</b> (GB 50007 §5.2.4)</label>');
      sh.push('<label>ηb<br/><input id="fs-eb" type="number" value="' + p.etaB + '" step="0.1" style="width:100%" /></label>');
      sh.push('<label>ηd<br/><input id="fs-ed" type="number" value="' + p.etaD + '" step="0.1" style="width:100%" /></label>');
      sh.push('<label>γm (kN/m³)<br/><input id="fs-gm" type="number" value="' + p.gammaM + '" step="0.5" style="width:100%" /></label>');
      sh.push('<label>γw (kN/m³)<br/><input id="fs-gw" type="number" value="' + p.gammaW + '" step="0.5" style="width:100%" /></label>');
      sh.push('</div>');
      sh.push('<div style="display:flex;gap:8px;margin-top:8px">');
      sh.push('<button type="button" id="fs-apply" class="ibtn solid">应用设置并重新计算</button>');
      sh.push('<button type="button" id="fs-reset-all" class="ibtn">恢复默认并清除单基覆写</button>');
      sh.push('<button type="button" id="fs-hide" class="ibtn" style="margin-left:auto">收起</button>');
      sh.push('</div></div>');
      return sh.join("");
    }

    function renderEditPanelHtml(editItem, ovE) {
      var eh = [];
      eh.push('<div style="padding:8px 9px;border:1px solid #d97706;border-radius:6px;background:rgba(217,119,6,0.08)">');
      eh.push('<div style="display:flex;align-items:center;margin-bottom:5px"><b style="font-size:12px">单独设置 · N' + editItem.nodeId + '</b><span style="margin-left:auto;font-size:10.5px;opacity:0.85">原反力 Nk=' + fx(editItem.NkRaw, 1) + 'kN · Vx=' + fx(editItem.VxkRaw, 1) + ' · h臂=' + fx(editItem.hArm, 2) + 'm</span></div>');
      eh.push('<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(118px,1fr));gap:6px;font-size:11px">');
      eh.push('<label style="display:flex;align-items:center;gap:4px;grid-column:span 2"><input id="fe-lock" type="checkbox"' + (ovE.locked ? ' checked' : '') + ' /><b>锁定尺寸 B/L/H</b></label>');
      eh.push('<label>宽 B (m)<br/><input id="fe-B" type="number" step="0.1" value="' + fx(ovE.B || editItem.B, 2) + '" style="width:100%" /></label>');
      eh.push('<label>长 L (m)<br/><input id="fe-L" type="number" step="0.1" value="' + fx(ovE.L || editItem.L, 2) + '" style="width:100%" /></label>');
      eh.push('<label>高 H (m)<br/><input id="fe-H" type="number" step="0.05" value="' + fx(ovE.H || editItem.H, 2) + '" style="width:100%" /></label>');
      eh.push('<label>短柱宽 pedB (m)<br/><input id="fe-pb" type="number" step="0.05" placeholder="自动' + fx(editItem.pedBAuto, 2) + '" value="' + (ovE.pedB != null ? ovE.pedB : '') + '" style="width:100%" /></label>');
      eh.push('<label>短柱长 pedH (m)<br/><input id="fe-ph" type="number" step="0.05" placeholder="自动' + fx(editItem.pedHAuto, 2) + '" value="' + (ovE.pedH != null ? ovE.pedH : '') + '" style="width:100%" /></label>');
      eh.push('<label>短柱顶标高 (m)<br/><input id="fe-pt" type="number" step="0.05" placeholder="全局" value="' + (ovE.pedTopElev != null ? ovE.pedTopElev : '') + '" style="width:100%" /></label>');
      eh.push('<label>附加竖向力 ΔNk<br/><input id="fe-enk" type="number" step="5" placeholder="全局" value="' + (ovE.extraNk != null ? ovE.extraNk : '') + '" style="width:100%" /></label>');
      eh.push('<label>附加 ΔMxk<br/><input id="fe-emx" type="number" step="2" placeholder="全局" value="' + (ovE.extraMxk != null ? ovE.extraMxk : '') + '" style="width:100%" /></label>');
      eh.push('<label>附加 ΔMyk<br/><input id="fe-emy" type="number" step="2" placeholder="全局" value="' + (ovE.extraMyk != null ? ovE.extraMyk : '') + '" style="width:100%" /></label>');
      eh.push('<label>埋深 d (m)<br/><input id="fe-d" type="number" step="0.1" placeholder="全局" value="' + (ovE.depth != null ? ovE.depth : '') + '" style="width:100%" /></label>');
      eh.push('<label>fak (kPa)<br/><input id="fe-fa" type="number" step="10" placeholder="全局" value="' + (ovE.fa != null ? ovE.fa : '') + '" style="width:100%" /></label>');
      eh.push('<label>零应力区<br/><select id="fe-zero" style="width:100%"><option value="">继承全局</option><option value="none"' + (ovE.allowZeroStress === "none" ? ' selected' : '') + '>不允许(0%)</option><option value="25pct"' + (ovE.allowZeroStress === "25pct" ? ' selected' : '') + '>允许≤25%</option></select></label>');
      eh.push('<label>混凝土<br/><select id="fe-conc" style="width:100%"><option value="">继承全局</option>' + Object.keys(CONC_FT).map(function (c) { return '<option value="' + c + '"' + (ovE.conc === c ? ' selected' : '') + '>' + c + '</option>'; }).join("") + '</select></label>');
      eh.push('<label>基础形式<br/><select id="fe-type" style="width:100%"><option value="">继承全局</option><option value="stepped"' + (ovE.footingType === "stepped" ? ' selected' : '') + '>阶梯型</option><option value="sloped"' + (ovE.footingType === "sloped" ? ' selected' : '') + '>锥型</option></select></label>');
      eh.push('<label style="grid-column:span 2">备注<br/><input id="fe-rem" type="text" value="' + esc(ovE.remark || '') + '" placeholder="如：靠近窗下坎墙" style="width:100%" /></label>');
      eh.push('</div><div style="display:flex;gap:8px;margin-top:7px">');
      eh.push('<button type="button" id="fe-save" class="ibtn solid">保存并重算 N' + editItem.nodeId + '</button>');
      eh.push('<button type="button" id="fe-reset" class="ibtn">清除覆写</button>');
      eh.push('<button type="button" id="fe-calc" class="ibtn pri">📄 查看详算书</button>');
      eh.push('<button type="button" id="fe-close" class="ibtn" style="margin-left:auto">关闭</button>');
      eh.push('</div></div>');
      return eh.join("");
    }

    function bindSettingsAndEdit(root, openCalcFn) {
      if (showSettings && root.querySelector("#fs-apply")) {
        root.querySelector("#fs-hide").addEventListener("click", function () { showSettings = false; render(); });
        root.querySelector("#fs-apply").addEventListener("click", function () {
          gCfg = defaultFoundationConfig({
            fa: root.querySelector("#fs-fa").value,
            depth: root.querySelector("#fs-d").value,
            groundElev: root.querySelector("#fs-ge").value,
            pedTopElev: root.querySelector("#fs-pt").value,
            pedMargin: root.querySelector("#fs-pm").value,
            gammaG: root.querySelector("#fs-gg").value,
            conc: root.querySelector("#fs-conc").value,
            rebar: root.querySelector("#fs-rebar").value,
            cover: root.querySelector("#fs-cov").value,
            cushionT: root.querySelector("#fs-cush").value,
            footingType: root.querySelector("#fs-type").value,
            minH: root.querySelector("#fs-minh").value,
            loadFactor: root.querySelector("#fs-lf").value,
            zetaA: root.querySelector("#fs-za").value,
            allowZeroStress: root.querySelector("#fs-zero").value,
            limitAspect: root.querySelector("#fs-limar") ? root.querySelector("#fs-limar").checked : true,
            maxAspect: root.querySelector("#fs-maxar") ? root.querySelector("#fs-maxar").value : 2.0,
            maxUtil: root.querySelector("#fs-maxu") ? root.querySelector("#fs-maxu").value : 0.95,
            extraNk: root.querySelector("#fs-enk").value,
            extraMxk: root.querySelector("#fs-emx").value,
            extraMyk: root.querySelector("#fs-emy").value,
            extraVxk: root.querySelector("#fs-evx").value,
            extraVyk: root.querySelector("#fs-evy").value,
            useBearingCorr: root.querySelector("#fs-corr").checked,
            etaB: root.querySelector("#fs-eb").value,
            etaD: root.querySelector("#fs-ed").value,
            gammaM: root.querySelector("#fs-gm").value,
            gammaW: root.querySelector("#fs-gw").value
          });
          persistCfg();
          showSettings = false;
          render();
        });
        root.querySelector("#fs-reset-all").addEventListener("click", function () {
          gCfg = defaultFoundationConfig({});
          Object.keys(ovMap).forEach(function (k) { delete ovMap[k]; });
          editNodeId = null;
          persistCfg();
          render();
        });
      }
      if (editNodeId != null && root.querySelector("#fe-save")) {
        root.querySelector("#fe-close").addEventListener("click", function () { editNodeId = null; render(); });
        root.querySelector("#fe-calc").addEventListener("click", function () { openCalcFn(editNodeId); });
        root.querySelector("#fe-reset").addEventListener("click", function () {
          delete ovMap[editNodeId]; editNodeId = null; persistCfg(); render();
        });
        root.querySelector("#fe-save").addEventListener("click", function () {
          var ovNew = {
            locked: !!root.querySelector("#fe-lock").checked,
            B: Number(root.querySelector("#fe-B").value) || undefined,
            L: Number(root.querySelector("#fe-L").value) || undefined,
            H: Number(root.querySelector("#fe-H").value) || undefined,
            remark: root.querySelector("#fe-rem").value.trim()
          };
          var putNum = function (sel, key) { var v = root.querySelector(sel).value; if (v !== "" && v != null && isFinite(Number(v))) { ovNew[key] = Number(v); } };
          putNum("#fe-pb", "pedB"); putNum("#fe-ph", "pedH"); putNum("#fe-pt", "pedTopElev");
          putNum("#fe-enk", "extraNk"); putNum("#fe-emx", "extraMxk"); putNum("#fe-emy", "extraMyk");
          putNum("#fe-d", "depth"); putNum("#fe-fa", "fa");
          var cv = root.querySelector("#fe-conc").value; if (cv) { ovNew.conc = cv; }
          var zv = root.querySelector("#fe-zero").value; if (zv) { ovNew.allowZeroStress = zv; }
          var tv = root.querySelector("#fe-type").value; if (tv) { ovNew.footingType = tv; }
          ovMap[editNodeId] = ovNew;
          persistCfg();
          render();
        });
      }
    }

    function bindCommonExports(root, res) {
      var bRec = root.querySelector("#fnd-recalc");
      if (bRec) { bRec.addEventListener("click", function () { render(); }); }
      var bPrn = root.querySelector("#fnd-print-all");
      if (bPrn) { bPrn.addEventListener("click", function () { if (res.items.length) { printHtmlDoc(buildFoundationExportHtml(res, { asWord: false }), false); } }); }
      var bExp = root.querySelector("#fnd-exp-all-html");
      if (bExp) { bExp.addEventListener("click", function () { if (res.items.length) { downloadTextFile("FrameLab_独立基础计算书汇总.html", buildFoundationExportHtml(res, { asWord: false }), "text/html;charset=utf-8"); } }); }
      var bWord = root.querySelector("#fnd-exp-all-word");
      if (bWord) { bWord.addEventListener("click", function () { if (res.items.length) { downloadTextFile("FrameLab_独立基础计算书汇总.doc", buildFoundationExportHtml(res, { asWord: true }), "application/msword;charset=utf-8"); } }); }
      var bCsv = root.querySelector("#fnd-csv");
      if (bCsv) {
        bCsv.addEventListener("click", function () {
          var rows = [["支座", "工况", "Fk总(kN)", "Vk总(kN)", "Mxk总", "Myk总", "短柱pedB", "短柱pedH", "短柱顶标高", "B(m)", "L(m)", "H(m)", "pk(kPa)", "pmax(kPa)", "零应力%", "冲切比", "X向配筋", "Y向配筋", "砼量(m3)", "结论"]];
          res.items.forEach(function (it) {
            rows.push(["N" + it.nodeId, it.ctrlCase, fx(it.Nk, 1), fx(it.Vk, 1), fx(it.Mxk, 1), fx(it.Myk, 1), fx(it.pedB, 2), fx(it.pedH, 2), fx(it.pedTopElev, 2), fx(it.B, 2), fx(it.L, 2), fx(it.H, 2), fx(it.pk, 1), fx(it.pmax, 1), fx(it.zeroStressPct, 1), fx(it.punchRatio, 2), it.barX, it.barY, fx(it.concVol, 2), it.ok ? "通过" : "超限"]);
          });
          downloadCsv("framelab_foundations.csv", rows);
        });
      }
    }

    function render() {
      var res = compute();
      var p = res.params;
      var isDocked = !!win._fndDocked;
      var h = [];

      var dockSlot = document.getElementById("fndDockSlot");
      // 默认嵌入式底栏（#fndDockSlot）：顶部拖拽调高条 + 单行工具栏 + 全列结果表（窄宽自动切简略列模式）+ 默认显示 5 行
      if (isDocked && dockSlot) {
        var wasHidden = dockSlot.classList.contains("hidden");
        win.style.display = "none";
        dockSlot.classList.remove("hidden");
        var dh = [];
        dh.push('<div class="fnd-dock-resizer" id="fnd-dock-resizer" title="上下拖拽调整基础表高度"></div>');
        var paramsPlain = 'fa=' + p.fa + 'kPa' + (p.useBearingCorr ? '(深宽修正)' : '') + ' · 埋深 d=' + fx(p.depth, 2) + 'm · 短柱顶=' + (p.pedTopElev >= 0 ? '+' : '') + fx(p.pedTopElev, 2) + 'm · 附加 N=' + fx(p.extraNk, 0) + 'kN · ' + p.conc + '/' + p.rebar + ' · ' + (p.footingType === "sloped" ? "锥型" : "阶梯型") + ' · 零应力: ' + (p.allowZeroStress === "25pct" ? "≤25%" : "0%") + (p.limitAspect !== false ? (' · 长宽比≤' + fx(p.maxAspect || 2.0, 1) + ':1') : '') + ' · 利用率≤' + Math.round((p.maxUtil != null ? p.maxUtil : 0.95) * 100) + '%';
        var paramsHtml = 'fa=<b>' + p.fa + 'kPa</b>' + (p.useBearingCorr ? '(深宽修正)' : '') + ' · 埋深 d=<b>' + fx(p.depth, 2) + 'm</b> · 短柱顶=<b>' + (p.pedTopElev >= 0 ? '+' : '') + fx(p.pedTopElev, 2) + 'm</b> · 附加 N=<b>' + fx(p.extraNk, 0) + 'kN</b> · '
          + esc(p.conc) + '/' + esc(p.rebar) + ' · ' + (p.footingType === "sloped" ? "锥型" : "阶梯型") + ' · 零应力：<b>' + (p.allowZeroStress === "25pct" ? "≤25%" : "0%") + '</b>' + (p.limitAspect !== false ? (' · 长宽比≤<b>' + fx(p.maxAspect || 2.0, 1) + ':1</b>') : '') + ' · 利用率≤<b>' + Math.round((p.maxUtil != null ? p.maxUtil : 0.95) * 100) + '%</b>';
        dh.push('<div class="fnd-dock-head">');
        dh.push('<span class="fnd-dock-title"><b>独立基础</b>'
          + '<span style="font-weight:400;font-size:11px;color:var(--tx-2);flex:0 0 auto">' + res.items.length + '基 · 超限 <b style="color:' + (res.failCount ? '#ef4444' : '#16a34a') + '">' + res.failCount + '</b></span>'
          + '<span class="fnd-dock-meta">· 砼 <b>' + fx(res.totalVol, 2) + 'm³</b> · 钢 <b>' + fx(res.totalRebarKg, 0) + 'kg</b></span>'
          + '<span class="fnd-dock-params" title="' + esc(paramsPlain) + '">' + paramsHtml + '</span>'
          + '</span>');
        dh.push('<span class="fnd-dock-acts">'
          + '<button type="button" id="fnd-btn-settings" class="' + (showSettings ? 'solid' : '') + '" title="全局独立基础设计参数设置">⚙ 设置</button>'
          + '<button type="button" id="fnd-recalc" title="重新计算所有基础">↻ 重算</button>'
          + '<button type="button" id="fnd-print-all" class="fnd-act-opt" title="打印全部基础计算书">🖨 打印</button>'
          + '<button type="button" id="fnd-exp-all-html" class="pri fnd-act-opt" title="导出全部独立基础 HTML 计算书">📚 导出</button>'
          + '<button type="button" id="fnd-exp-all-word" class="fnd-act-opt" title="导出 Word 计算书">Word</button>'
          + '<button type="button" id="fnd-csv" class="fnd-act-opt" title="导出 CSV 明细">CSV</button>'
          + '<button type="button" id="fnd-dock-undock" title="切换为可拖动浮窗">浮窗</button>'
          + '<button type="button" id="fnd-dock-close" title="关闭基础表">×</button>'
          + '</span>');
        dh.push('</div>');
        if (showSettings) {
          dh.push('<div class="fnd-dock-panel">' + renderSettingsPanelHtml(p) + '</div>');
        }
        if (editNodeId != null) {
          var editItemD = res.items.filter(function (x) { return String(x.nodeId) === String(editNodeId); })[0];
          if (editItemD) {
            dh.push('<div class="fnd-dock-panel">' + renderEditPanelHtml(editItemD, ovMap[editNodeId] || {}) + '</div>');
          }
        }
        dh.push('<div class="fnd-dock-body">');
        if (!res.items.length) {
          dh.push('<div style="padding:14px;text-align:center;color:var(--tx-3);font-size:11px">未检出带约束的底层支座节点，请先完成静力求解。</div>');
        } else {
          dh.push('<table><thead><tr>'
            + '<th>支座</th>'
            + '<th class="fnd-col-opt">工况</th>'
            + '<th class="fnd-col-opt">Fk / Vk</th>'
            + '<th class="fnd-col-opt">Mx/My(含剪臂)</th>'
            + '<th>短柱</th>'
            + '<th>尺寸 B×L×H (m)</th>'
            + '<th>pmax/1.2fa</th>'
            + '<th>零应力%</th>'
            + '<th>冲切比</th>'
            + '<th class="fnd-col-opt">配筋 X/Y</th>'
            + '<th>结论</th>'
            + '<th>操作</th>'
            + '</tr></thead><tbody>');
          res.items.forEach(function (it) {
            var isSel = String(selectedNodeId) === String(it.nodeId);
            var rowBg = isSel ? "background:rgba(255,159,67,0.22);" : (!it.ok ? "background:rgba(239,68,68,0.10);" : "");
            dh.push('<tr data-fnd-row="' + it.nodeId + '" data-fnd-ok="' + (it.ok ? '1' : '0') + '" style="' + rowBg + '">'
              + '<td><b>N' + it.nodeId + '</b>' + (it.hasOverride ? ' <span title="已单独设置" style="color:#f59e0b">★</span>' : '') + (it.isUplift ? ' <span title="存在上拔" style="color:#ef4444">▲</span>' : '') + '</td>'
              + '<td class="fnd-col-opt" style="font-size:10.5px">' + esc(it.ctrlCase || "CUR") + '</td>'
              + '<td class="fnd-col-opt" style="text-align:right">' + fx(it.Nk, 0) + ' / ' + fx(it.Vk, 1) + '</td>'
              + '<td class="fnd-col-opt" style="text-align:right">' + fx(it.Mxk, 1) + '/' + fx(it.Myk, 1) + '</td>'
              + '<td>' + Math.round(it.pedB * 1000) + '×' + Math.round(it.pedH * 1000) + '</td>'
              + '<td><b>' + fx(it.B, 2) + '×' + fx(it.L, 2) + '×' + fx(it.H, 2) + '</b></td>'
              + '<td style="text-align:right">' + fx(it.pmax, 1) + '/' + fx(it.fa * 1.2, 0) + '</td>'
              + '<td style="color:' + (it.okZero ? 'inherit' : '#ef4444') + ';font-weight:' + (it.zeroStressPct > 0.1 ? '700' : '400') + '">' + fx(it.zeroStressPct, 1) + '%</td>'
              + '<td style="color:' + (it.okPunch ? 'inherit' : '#ef4444') + '">' + fx(it.punchRatio, 2) + '</td>'
              + '<td class="fnd-col-opt">' + esc(it.barX) + ' / ' + esc(it.barY) + '</td>'
              + '<td style="color:' + (it.ok ? '#16a34a' : '#ef4444') + ';font-weight:700">' + (it.ok ? '✔' : '✘') + '</td>'
              + '<td><button type="button" class="fnd-mini-btn" data-fnd-edit="' + it.nodeId + '">设</button> <button type="button" class="fnd-mini-btn" data-fnd-calc="' + it.nodeId + '">书</button></td>'
              + '</tr>');
          });
          dh.push('</tbody></table>');
        }
        dh.push('</div>');
        dockSlot.innerHTML = dh.join("");
        syncDockCompact(dockSlot);
        ensureDockObservers(dockSlot);
        applyDockHeight(dockSlot, showSettings || editNodeId != null);
        bindDockResizer(dockSlot);
        if (wasHidden) { notifyResize(); }

        var bSetD = dockSlot.querySelector("#fnd-btn-settings");
        if (bSetD) { bSetD.addEventListener("click", function () { showSettings = !showSettings; render(); }); }
        bindCommonExports(dockSlot, res);
        var bUndock = dockSlot.querySelector("#fnd-dock-undock");
        if (bUndock) {
          bUndock.addEventListener("click", function () {
            dockSlot.classList.add("hidden");
            win._applyDockLayout(false);
            win.style.display = "flex";
            render();
            notifyResize();
          });
        }
        var bClose = dockSlot.querySelector("#fnd-dock-close");
        if (bClose) {
          bClose.addEventListener("click", function () {
            dockSlot.classList.add("hidden");
            win._fndDocked = false;
            win.style.display = "none";
            notifyResize();
          });
        }
        dockSlot.querySelectorAll("tr[data-fnd-row]").forEach(function (tr) {
          tr.addEventListener("click", function (ev) {
            if (ev.target && ev.target.tagName === "BUTTON") { return; }
            var nidRaw = this.getAttribute("data-fnd-row");
            var nid = isNaN(+nidRaw) ? nidRaw : +nidRaw;
            highlightNode(nid);
            paintSelectedFndRow(dockSlot, nid, true, false);
          });
          tr.addEventListener("dblclick", function (ev) {
            if (ev.target && ev.target.tagName === "BUTTON") { return; }
            var nidRaw = this.getAttribute("data-fnd-row");
            var nid = isNaN(+nidRaw) ? nidRaw : +nidRaw;
            openCalc(nid);
          });
        });
        dockSlot.querySelectorAll("button[data-fnd-edit]").forEach(function (btn) {
          btn.addEventListener("click", function (ev) {
            ev.stopPropagation();
            var nidRaw = this.getAttribute("data-fnd-edit");
            editNodeId = isNaN(+nidRaw) ? nidRaw : +nidRaw;
            highlightNode(editNodeId);
            render();
          });
        });
        dockSlot.querySelectorAll("button[data-fnd-calc]").forEach(function (btn) {
          btn.addEventListener("click", function (ev) {
            ev.stopPropagation();
            var nidRaw = this.getAttribute("data-fnd-calc");
            openCalc(isNaN(+nidRaw) ? nidRaw : +nidRaw);
          });
        });
        bindSettingsAndEdit(dockSlot, openCalc);
        registerFndCtrl();
        return;
      }

      if (dockSlot) { dockSlot.classList.add("hidden"); }
      win.style.display = "flex";

      // 顶部工具栏（浮窗模式）
      h.push('<div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-bottom:6px;padding:4px 6px;border:1px solid var(--bd,#2e364e);border-radius:6px;background:rgba(128,128,128,0.06)">');
      h.push('<button type="button" id="fnd-btn-settings" class="ibtn ' + (showSettings ? 'solid' : '') + '">⚙ 基础设置</button>');
      h.push('<button type="button" id="fnd-recalc" class="ibtn">↻ 重算</button>');
      h.push('<button type="button" id="fnd-print-all" class="ibtn">🖨 打印全部</button>');
      h.push('<button type="button" id="fnd-exp-all-html" class="ibtn pri">📚 导出全部</button>');
      if (!isDocked) {
        h.push('<button type="button" id="fnd-exp-all-word" class="ibtn">📝 Word</button>');
        h.push('<button type="button" id="fnd-csv" class="ibtn">📊 CSV</button>');
      }
      h.push('<span style="margin-left:auto;font-size:11px;color:var(--tx-2)"><b>' + res.items.length + '</b> 基 · 超限 <b style="color:' + (res.failCount ? '#ef4444' : '#16a34a') + '">' + res.failCount + '</b>' + (isDocked ? '' : (' · 砼 <b>' + fx(res.totalVol, 2) + 'm³</b> · 钢 <b>' + fx(res.totalRebarKg, 0) + 'kg</b>')) + '</span>');
      h.push('</div>');

      if (!isDocked) {
        h.push('<div style="font-size:11px;opacity:0.9;margin-bottom:6px;padding:3px 7px;border-left:3px solid #0b7fa8;background:rgba(11,127,168,0.08)">'
          + 'fa=<b>' + p.fa + 'kPa</b>' + (p.useBearingCorr ? '(深宽修正)' : '') + ' · 埋深 d=<b>' + fx(p.depth, 2) + 'm</b> · 短柱顶=<b>' + (p.pedTopElev >= 0 ? '+' : '') + fx(p.pedTopElev, 2) + 'm</b> · 附加荷载 N=<b>' + fx(p.extraNk, 0) + 'kN</b> · '
          + esc(p.conc) + '/' + esc(p.rebar) + ' · ' + (p.footingType === "sloped" ? "锥型" : "阶梯型") + ' · 零应力：<b>' + (p.allowZeroStress === "25pct" ? "允许≤25%" : "0%") + '</b>' + (p.limitAspect !== false ? (' · 长宽比≤<b>' + fx(p.maxAspect || 2.0, 1) + ':1</b>') : '') + ' · 目标利用率≤<b>' + Math.round((p.maxUtil != null ? p.maxUtil : 0.95) * 100) + '%</b>'
          + '</div>');
      }

      // 全局「基础设置」面板（补齐 PKPM JCCAD 核心参数）
      if (showSettings) {
        h.push('<div style="margin-bottom:8px">' + renderSettingsPanelHtml(p) + '</div>');
      }

      // 单个基础独立设置面板（含短柱尺寸/标高/附加荷载）
      if (editNodeId != null) {
        var editItem = res.items.filter(function (x) { return String(x.nodeId) === String(editNodeId); })[0];
        if (editItem) {
          h.push('<div style="margin-bottom:8px">' + renderEditPanelHtml(editItem, ovMap[editNodeId] || {}) + '</div>');
        }
      }

      // 基础结果一览表（停靠底部时自动切换为窄列摘要模式，始终保留基础尺寸 B×L×H）
      if (!res.items.length) {
        h.push('<div style="padding:18px;text-align:center;color:var(--tx-3)">未检出带约束的底层支座节点，请先完成静力求解。</div>');
      } else if (isDocked) {
        h.push('<div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:11px"><thead><tr style="background:rgba(128,128,128,0.14)">'
          + '<th style="padding:3px 4px;border:1px solid var(--bd)">支座</th>'
          + '<th style="padding:3px 4px;border:1px solid var(--bd)">基础尺寸 B×L×H</th>'
          + '<th style="padding:3px 4px;border:1px solid var(--bd)">短柱</th>'
          + '<th style="padding:3px 4px;border:1px solid var(--bd)">pmax/1.2fa</th>'
          + '<th style="padding:3px 4px;border:1px solid var(--bd)">零应力</th>'
          + '<th style="padding:3px 4px;border:1px solid var(--bd)">冲切</th>'
          + '<th style="padding:3px 4px;border:1px solid var(--bd)">态</th>'
          + '<th style="padding:3px 4px;border:1px solid var(--bd)">操作</th>'
          + '</tr></thead><tbody>');
        res.items.forEach(function (it) {
          var isSel = String(selectedNodeId) === String(it.nodeId);
          var rowBg = isSel ? "rgba(255,159,67,0.22)" : (!it.ok ? "rgba(239,68,68,0.10)" : "");
          h.push('<tr data-fnd-row="' + it.nodeId + '" data-fnd-ok="' + (it.ok ? '1' : '0') + '" style="cursor:pointer;' + (rowBg ? ('background:' + rowBg + ';') : '') + '">');
          h.push('<td style="padding:3px 4px;border:1px solid var(--bd);text-align:center"><b>N' + it.nodeId + '</b>' + (it.hasOverride ? '★' : '') + '</td>');
          h.push('<td style="padding:3px 4px;border:1px solid var(--bd);text-align:center"><b>' + fx(it.B, 2) + '×' + fx(it.L, 2) + '×' + fx(it.H, 2) + 'm</b></td>');
          h.push('<td style="padding:3px 4px;border:1px solid var(--bd);text-align:center">' + Math.round(it.pedB * 1000) + '×' + Math.round(it.pedH * 1000) + '</td>');
          h.push('<td style="padding:3px 4px;border:1px solid var(--bd);text-align:center">' + fx(it.pmax, 0) + '/' + fx(it.fa * 1.2, 0) + '</td>');
          h.push('<td style="padding:3px 4px;border:1px solid var(--bd);text-align:center">' + fx(it.zeroStressPct, 1) + '%</td>');
          h.push('<td style="padding:3px 4px;border:1px solid var(--bd);text-align:center">' + fx(it.punchRatio, 2) + '</td>');
          h.push('<td style="padding:3px 4px;border:1px solid var(--bd);text-align:center;color:' + (it.ok ? '#16a34a' : '#ef4444') + ';font-weight:700">' + (it.ok ? '✔' : '✘') + '</td>');
          h.push('<td style="padding:2px 4px;border:1px solid var(--bd);text-align:center;white-space:nowrap">'
            + '<button type="button" class="ibtn" data-fnd-edit="' + it.nodeId + '" style="padding:1px 5px;font-size:10.5px">设</button> '
            + '<button type="button" class="ibtn" data-fnd-calc="' + it.nodeId + '" style="padding:1px 5px;font-size:10.5px">书</button></td></tr>');
        });
        h.push('</tbody></table></div>');
      } else {
        h.push('<div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:11.5px"><thead><tr style="background:rgba(128,128,128,0.14)">'
          + '<th style="padding:5px;border:1px solid var(--bd)">支座</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">工况</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">Fk / Vk</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">Mx/My(含剪臂)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">短柱尺寸</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">尺寸 B×L×H (m)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">pmax/1.2fa</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">零应力%</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">冲切比</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">配筋 X/Y</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">结论</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">操作</th>'
          + '</tr></thead><tbody>');
        res.items.forEach(function (it) {
          var isSel = String(selectedNodeId) === String(it.nodeId);
          var rowBg = isSel ? "rgba(255,159,67,0.20)" : (!it.ok ? "rgba(239,68,68,0.10)" : "");
          h.push('<tr data-fnd-row="' + it.nodeId + '" data-fnd-ok="' + (it.ok ? '1' : '0') + '" style="cursor:pointer;' + (rowBg ? ('background:' + rowBg + ';') : '') + '">');
          h.push('<td style="padding:4px 5px;border:1px solid var(--bd);text-align:center"><b>N' + it.nodeId + '</b>' + (it.hasOverride ? ' <span title="已单独设置" style="color:#f59e0b">★</span>' : '') + (it.isUplift ? ' <span title="存在上拔" style="color:#ef4444">▲</span>' : '') + '</td>');
          h.push('<td style="padding:4px 4px;border:1px solid var(--bd);text-align:center;font-size:10.5px">' + esc(it.ctrlCase || "CUR") + '</td>');
          h.push('<td style="padding:4px 5px;border:1px solid var(--bd);text-align:right">' + fx(it.Nk, 0) + ' / ' + fx(it.Vk, 1) + '</td>');
          h.push('<td style="padding:4px 5px;border:1px solid var(--bd);text-align:right">' + fx(it.Mxk, 1) + '/' + fx(it.Myk, 1) + '</td>');
          h.push('<td style="padding:4px 5px;border:1px solid var(--bd);text-align:center">' + Math.round(it.pedB * 1000) + '×' + Math.round(it.pedH * 1000) + '</td>');
          h.push('<td style="padding:4px 5px;border:1px solid var(--bd);text-align:center"><b>' + fx(it.B, 2) + '×' + fx(it.L, 2) + '×' + fx(it.H, 2) + '</b></td>');
          h.push('<td style="padding:4px 5px;border:1px solid var(--bd);text-align:right">' + fx(it.pmax, 1) + '/' + fx(it.fa * 1.2, 0) + '</td>');
          h.push('<td style="padding:4px 5px;border:1px solid var(--bd);text-align:center;color:' + (it.okZero ? 'inherit' : '#ef4444') + ';font-weight:' + (it.zeroStressPct > 0.1 ? '700' : '400') + '">' + fx(it.zeroStressPct, 1) + '%</td>');
          h.push('<td style="padding:4px 5px;border:1px solid var(--bd);text-align:center;color:' + (it.okPunch ? 'inherit' : '#ef4444') + '">' + fx(it.punchRatio, 2) + '</td>');
          h.push('<td style="padding:4px 5px;border:1px solid var(--bd);text-align:center">' + esc(it.barX) + ' / ' + esc(it.barY) + '</td>');
          h.push('<td style="padding:4px 5px;border:1px solid var(--bd);text-align:center;color:' + (it.ok ? '#16a34a' : '#ef4444') + ';font-weight:700">' + (it.ok ? '✔' : '✘') + '</td>');
          h.push('<td style="padding:3px 5px;border:1px solid var(--bd);text-align:center;white-space:nowrap">'
            + '<button type="button" class="ibtn" data-fnd-edit="' + it.nodeId + '" style="padding:1px 6px;font-size:11px">设置</button> '
            + '<button type="button" class="ibtn" data-fnd-calc="' + it.nodeId + '" style="padding:1px 6px;font-size:11px">计算书</button>'
            + '</td></tr>');
        });
        h.push('</tbody></table></div>');
      }

      body.innerHTML = h.join("");

      function paintSelectedFndRow(container, nid, isDockBg, scrollInto) {
        if (!container) { return false; }
        var matched = null;
        container.querySelectorAll("tr[data-fnd-row]").forEach(function (r2) {
          var rowNid = r2.getAttribute("data-fnd-row");
          var isMatch = nid != null && String(rowNid) === String(nid);
          if (isMatch) {
            r2.style.background = isDockBg ? "rgba(255,159,67,0.22)" : "rgba(255,159,67,0.20)";
            matched = r2;
          } else {
            r2.style.background = r2.getAttribute("data-fnd-ok") === "0" ? "rgba(239,68,68,0.10)" : "";
          }
        });
        if (matched && scrollInto) {
          var scroller = (container.querySelector && container.querySelector(".fnd-dock-body")) || container;
          var scrolled = false;
          if (scroller && scroller.getBoundingClientRect && matched.getBoundingClientRect) {
            var scrR = scroller.getBoundingClientRect();
            var rowR = matched.getBoundingClientRect();
            if (scrR && rowR && scrR.height > 0 && rowR.height > 0) {
              var thead = scroller.querySelector ? scroller.querySelector("thead") : null;
              var theadH = (thead && thead.getBoundingClientRect) ? (thead.getBoundingClientRect().height || 0) : 0;
              var visTop = scrR.top + theadH;
              var visBot = scrR.bottom;
              var visH = Math.max(rowR.height, visBot - visTop);
              if (rowR.top < visTop + 1 || rowR.bottom > visBot - 1) {
                var delta = (rowR.top + rowR.height * 0.5) - (visTop + visH * 0.5);
                var nextTop = Math.max(0, (scroller.scrollTop || 0) + delta);
                var maxTop = (scroller.scrollHeight > scroller.clientHeight) ? (scroller.scrollHeight - scroller.clientHeight) : nextTop;
                nextTop = Math.min(nextTop, maxTop);
                if (typeof scroller.scrollTo === "function") {
                  try { scroller.scrollTo({ top: nextTop, behavior: "smooth" }); } catch (eTo) { scroller.scrollTop = nextTop; }
                } else {
                  scroller.scrollTop = nextTop;
                }
              }
              scrolled = true;
            }
          }
          if (!scrolled && typeof matched.scrollIntoView === "function") {
            try { matched.scrollIntoView({ block: "center" }); } catch (eScr) {
              try { matched.scrollIntoView(); } catch (eScr2) {}
            }
          }
        }
        return !!matched;
      }

      function highlightNode(nid) {
        selectedNodeId = nid;
        if (typeof ctx.onSelectNode === "function") { ctx.onSelectNode(nid); }
      }

      function openCalc(nid, calcOpts) {
        calcOpts = calcOpts || {};
        selectedNodeId = nid;
        if (!calcOpts.skipHighlightNode) { highlightNode(nid); }
        var item = res.items.filter(function (x) { return String(x.nodeId) === String(nid); })[0];
        if (!item) { return; }
        if (typeof ctx.onOpenFoundationCalc === "function") {
          ctx.onOpenFoundationCalc(item, res, {
            onBackTable: function () { openFoundationModal(ctx, { dock: !!document.getElementById("fndDockSlot"), selectedNodeId: nid }); },
            onPrintOne: function () { printHtmlDoc(buildFoundationExportHtml(res, { nodeId: item.nodeId }), false); },
            onExportOneHtml: function () { downloadTextFile("FrameLab_独基计算书_N" + item.nodeId + ".html", buildFoundationExportHtml(res, { nodeId: item.nodeId, asWord: false }), "text/html;charset=utf-8"); },
            onExportOneWord: function () { downloadTextFile("FrameLab_独基计算书_N" + item.nodeId + ".doc", buildFoundationExportHtml(res, { nodeId: item.nodeId, asWord: true }), "application/msword;charset=utf-8"); },
            onExportAllHtml: function () { downloadTextFile("FrameLab_独立基础计算书汇总.html", buildFoundationExportHtml(res, { asWord: false }), "text/html;charset=utf-8"); }
          });
          // 自动停靠/嵌入到图形主界面底部，彻底避免遮挡计算书！
          if (!isDocked) {
            setTimeout(function () {
              win._applyDockLayout(true);
              showSettings = false;
              editNodeId = null;
              render();
            }, 20);
          } else {
            render();
          }
        } else {
          var mb = showModal("独立基础详细计算书 · N" + item.nodeId, renderFoundationCalcHtml(item, res, { isLight: !!ctx.isLight }));
          var bPrint = mb.querySelector('[data-fcb-act="printOne"]');
          if (bPrint) { bPrint.addEventListener("click", function () { printHtmlDoc(buildFoundationExportHtml(res, { nodeId: item.nodeId }), false); }); }
          var bH = mb.querySelector('[data-fcb-act="exportOneHtml"]');
          if (bH) { bH.addEventListener("click", function () { downloadTextFile("FrameLab_独基计算书_N" + item.nodeId + ".html", buildFoundationExportHtml(res, { nodeId: item.nodeId, asWord: false }), "text/html;charset=utf-8"); }); }
          var bW = mb.querySelector('[data-fcb-act="exportOneWord"]');
          if (bW) { bW.addEventListener("click", function () { downloadTextFile("FrameLab_独基计算书_N" + item.nodeId + ".doc", buildFoundationExportHtml(res, { nodeId: item.nodeId, asWord: true }), "application/msword;charset=utf-8"); }); }
          var bA = mb.querySelector('[data-fcb-act="exportAllHtml"]');
          if (bA) { bA.addEventListener("click", function () { downloadTextFile("FrameLab_独立基础计算书汇总.html", buildFoundationExportHtml(res, { asWord: false }), "text/html;charset=utf-8"); }); }
        }
      }

      function registerFndCtrl() {
        win._fndCtrl = {
          getLastRes: function () { return lastRes; },
          getSelectedNodeId: function () { return selectedNodeId; },
          isOpen: function () {
            var ds = document.getElementById("fndDockSlot");
            var dockVis = !!(win._fndDocked && ds && !ds.classList.contains("hidden"));
            var winVis = win.style.display !== "none";
            return dockVis || winVis;
          },
          syncSelection: function (nid, sOpts) {
            sOpts = sOpts || {};
            if (!this.isOpen()) { return false; }
            var ds = document.getElementById("fndDockSlot");
            var dockVis = !!(win._fndDocked && ds && !ds.classList.contains("hidden"));
            selectedNodeId = nid;
            var hit = paintSelectedFndRow(dockVis ? ds : body, nid, dockVis, true);
            if (hit && dockVis && nid != null && typeof ctx.onOpenFoundationCalc === "function" && sOpts.openCalc === true) {
              openCalc(nid, { skipHighlightNode: true });
              var dsAfter = document.getElementById("fndDockSlot");
              paintSelectedFndRow(dsAfter || ds, nid, true, true);
            }
            return hit;
          }
        };
      }

      registerFndCtrl();

      // 工具栏事件（浮窗模式）
      body.querySelector("#fnd-btn-settings").addEventListener("click", function () {
        if (win._fndDocked) { win._applyDockLayout(false); }
        showSettings = !showSettings;
        render();
      });
      bindCommonExports(body, res);
      bindSettingsAndEdit(body, openCalc);

      body.querySelectorAll("tr[data-fnd-row]").forEach(function (tr) {
        tr.addEventListener("click", function (ev) {
          if (ev.target && ev.target.tagName === "BUTTON") { return; }
          var nidRaw = this.getAttribute("data-fnd-row");
          var nid = isNaN(+nidRaw) ? nidRaw : +nidRaw;
          highlightNode(nid);
          paintSelectedFndRow(body, nid, false, false);
        });
        tr.addEventListener("dblclick", function (ev) {
          if (ev.target && ev.target.tagName === "BUTTON") { return; }
          var nidRaw = this.getAttribute("data-fnd-row");
          var nid = isNaN(+nidRaw) ? nidRaw : +nidRaw;
          openCalc(nid);
        });
      });
      body.querySelectorAll("button[data-fnd-edit]").forEach(function (btn) {
        btn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          var nidRaw = this.getAttribute("data-fnd-edit");
          editNodeId = isNaN(+nidRaw) ? nidRaw : +nidRaw;
          if (win._fndDocked) { win._applyDockLayout(false); }
          highlightNode(editNodeId);
          render();
        });
      });
      body.querySelectorAll("button[data-fnd-calc]").forEach(function (btn) {
        btn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          var nidRaw = this.getAttribute("data-fnd-calc");
          openCalc(isNaN(+nidRaw) ? nidRaw : +nidRaw);
        });
      });
    }
    render();
  }

  /* 3B. SAP2000 风格表格化批量编辑器（Ctrl+T）+ 审图数据包导出 */
  function openTableEditor(ctx) {
    var activeTab = "members";
    var filterFailOnly = false;
    function render() {
      var model = ctx.model || { nodes: [], members: [] };
      var memSec = ctx.memSec || {};
      var memMat = ctx.memMat || {};
      var designRes = ctx.designRes || null;

      var tabsHtml = '<div style="display:flex;gap:6px;align-items:center;margin-bottom:10px;flex-wrap:wrap">'
        + '<button type="button" class="ibtn ' + (activeTab === "members" ? "solid" : "") + '" data-ptab="members">杆件与截面 (' + model.members.length + ')</button>'
        + '<button type="button" class="ibtn ' + (activeTab === "nodes" ? "solid" : "") + '" data-ptab="nodes">节点坐标 (' + model.nodes.length + ')</button>'
        + '<button type="button" class="ibtn ' + (activeTab === "design" ? "solid" : "") + '" data-ptab="design">设计结果包络</button>'
        + '<button type="button" class="ibtn ' + (activeTab === "reac" ? "solid" : "") + '" data-ptab="reac">支座反力表</button>'
        + '<span style="flex:1"></span>'
        + (activeTab === "design" ? '<label style="font-size:11.5px;display:inline-flex;align-items:center;gap:4px"><input type="checkbox" id="pt-failonly"' + (filterFailOnly ? ' checked' : '') + ' />仅看超限</label>' : '')
        + '<button type="button" class="ibtn" id="pt-copy-tsv" title="复制为制表符分隔文本，可直接粘贴到 Excel">📋 复制到 Excel</button>'
        + (activeTab === "members" ? '<button type="button" class="ibtn" id="pt-paste-tsv" title="从 Excel 粘贴（列：ID, b(m), h(m), 材料）批量修改">📥 Excel 粘贴批改</button>' : '')
        + '<button type="button" class="ibtn pri" id="pt-export-csv">📊 导出审图 CSV</button>'
        + '</div>';

      var tbl = "", exportRows = [];
      if (activeTab === "members") {
        exportRows.push(["杆件ID", "起点", "终点", "长度(m)", "截面宽b(m)", "截面高h(m)", "材料", "只拉杆"]);
        tbl = '<table style="width:100%;border-collapse:collapse;font-size:11.5px"><thead><tr style="background:rgba(128,128,128,0.12)">'
          + '<th style="padding:5px;border:1px solid var(--bd)">ID</th><th style="padding:5px;border:1px solid var(--bd)">i → j</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">L (m)</th><th style="padding:5px;border:1px solid var(--bd)">宽 b (m)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">高 h (m)</th><th style="padding:5px;border:1px solid var(--bd)">材料</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">只拉杆</th><th style="padding:5px;border:1px solid var(--bd)">操作</th></tr></thead><tbody>';
        model.members.forEach(function (m) {
          var s = memSec[m.id] || { type: "rect", b: 0.3, h: 0.5 };
          var matLbl = (memMat[m.id] && memMat[m.id].label) || "C30";
          exportRows.push([m.id, m.i, m.j, fx(m.L, 3), fx(s.b || s.d || 0.3, 3), fx(s.h || s.d || 0.5, 3), matLbl, m.tensionOnly ? "是" : "否"]);
          tbl += '<tr>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center"><b>M' + m.id + '</b></td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center">' + m.i + ' → ' + m.j + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(m.L, 2) + '</td>'
            + '<td style="padding:3px 4px;border:1px solid var(--bd)"><input data-edit-b="' + m.id + '" type="number" step="0.05" value="' + fx(s.b || s.d || 0.3, 3) + '" style="width:68px" /></td>'
            + '<td style="padding:3px 4px;border:1px solid var(--bd)"><input data-edit-h="' + m.id + '" type="number" step="0.05" value="' + fx(s.h || s.d || 0.5, 3) + '" style="width:68px" /></td>'
            + '<td style="padding:3px 4px;border:1px solid var(--bd)"><input data-edit-mat="' + m.id + '" type="text" value="' + esc(matLbl) + '" style="width:74px" /></td>'
            + '<td style="padding:3px 4px;border:1px solid var(--bd);text-align:center"><input data-edit-to="' + m.id + '" type="checkbox"' + (m.tensionOnly ? " checked" : "") + ' /></td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center"><button type="button" class="ibtn" data-jump-m="' + m.id + '">定位</button></td>'
            + '</tr>';
        });
        tbl += '</tbody></table><div style="margin-top:8px;text-align:right"><button type="button" class="ibtn solid" id="pt-apply-mems">✔ 应用表格修改并重算</button></div>';
      } else if (activeTab === "nodes") {
        exportRows.push(["节点ID", "X(m)", "Y(m)", "Z(m)", "支座"]);
        tbl = '<table style="width:100%;border-collapse:collapse;font-size:11.5px"><thead><tr style="background:rgba(128,128,128,0.12)">'
          + '<th style="padding:5px;border:1px solid var(--bd)">ID</th><th style="padding:5px;border:1px solid var(--bd)">X (m)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">Y (m)</th><th style="padding:5px;border:1px solid var(--bd)">Z (m)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">约束状态</th></tr></thead><tbody>';
        model.nodes.forEach(function (n) {
          var bc = n.bc || n.fix; var sup = n.sup || n.support || (bc && (bc.ux || bc.uy || bc.uz || bc.rx || bc.ry || bc.rz) ? "约束" : "自由");
          exportRows.push([n.id, fx(n.x, 3), fx(n.y, 3), fx(n.z || 0, 3), sup]);
          tbl += '<tr><td style="padding:3px 6px;border:1px solid var(--bd);text-align:center">N' + n.id + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(n.x, 3) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(n.y, 3) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(n.z || 0, 3) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center">' + esc(sup) + '</td></tr>';
        });
        tbl += '</tbody></table>';
      } else if (activeTab === "design") {
        var ranked = getRankedMembers(designRes, model);
        if (filterFailOnly) { ranked = ranked.filter(function (x) { return !x.ok; }); }
        exportRows.push(["杆件ID", "类型", "利用比η", "状态", "超限项", "配筋/应力摘要"]);
        tbl = '<table style="width:100%;border-collapse:collapse;font-size:11.5px"><thead><tr style="background:rgba(128,128,128,0.12)">'
          + '<th style="padding:5px;border:1px solid var(--bd)">构件</th><th style="padding:5px;border:1px solid var(--bd)">类型</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">最大利用比 η</th><th style="padding:5px;border:1px solid var(--bd)">结论</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">超限/提示</th><th style="padding:5px;border:1px solid var(--bd)">操作</th></tr></thead><tbody>';
        ranked.forEach(function (it) {
          var r = designRes.members[it.mid];
          var summary = r.type === "steel" ? ("η=" + (r.yjkEta || fx(it.eta, 2))) :
            (r.cage ? r.cage.shortText : ((r.yjkTop || "") + " / " + (r.yjkBot || "")));
          exportRows.push(["M" + it.mid, it.kind, fx(it.eta, 3), it.ok ? "通过" : "超限", it.tags.join("/"), summary]);
          tbl += '<tr style="' + (it.ok ? "" : "background:rgba(239,68,68,0.08)") + '">'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center"><b>M' + it.mid + '</b></td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center">' + esc(it.kind) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right;font-weight:700">' + fx(it.eta, 3) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center;color:' + (it.ok ? '#16a34a' : '#ef4444') + ';font-weight:700">' + (it.ok ? '✔ 通过' : '✘ 超限') + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd)">' + esc(it.tags.join(" · ") || summary) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center"><button type="button" class="ibtn" data-jump-m="' + it.mid + '">计算书</button></td>'
            + '</tr>';
        });
        tbl += '</tbody></table>';
      } else if (activeTab === "reac") {
        var bases = extractBaseReactions(model, ctx.ana, memSec, ctx.caseAnas, ctx.combos, ctx.state && ctx.state.dim);
        exportRows.push(["支座节点", "X(m)", "Y(m)", "Z(m)", "竖向反力Nk(kN)", "Mxk(kN·m)", "Myk(kN·m)", "水平剪力Vk(kN)"]);
        tbl = '<table style="width:100%;border-collapse:collapse;font-size:11.5px"><thead><tr style="background:rgba(128,128,128,0.12)">'
          + '<th style="padding:5px;border:1px solid var(--bd)">支座节点</th><th style="padding:5px;border:1px solid var(--bd)">坐标 (X,Y,Z)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">竖向 Nk (kN)</th><th style="padding:5px;border:1px solid var(--bd)">Mxk (kN·m)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">Myk (kN·m)</th><th style="padding:5px;border:1px solid var(--bd)">剪力 Vk (kN)</th></tr></thead><tbody>';
        bases.forEach(function (b) {
          exportRows.push(["N" + b.nodeId, fx(b.x, 2), fx(b.y, 2), fx(b.z, 2), fx(b.Nk, 2), fx(b.Mxk, 2), fx(b.Myk, 2), fx(b.Vk, 2)]);
          tbl += '<tr><td style="padding:3px 6px;border:1px solid var(--bd);text-align:center"><b>N' + b.nodeId + '</b></td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center">' + fx(b.x, 1) + ', ' + fx(b.y, 1) + ', ' + fx(b.z, 1) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(b.Nk, 2) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(b.Mxk, 2) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(b.Myk, 2) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(b.Vk, 2) + '</td></tr>';
        });
        tbl += '</tbody></table>';
      }

      var body = showModal("表格化批量编辑与审图数据表（Ctrl+T）", tabsHtml + tbl);
      body.querySelectorAll("[data-ptab]").forEach(function (btn) {
        btn.addEventListener("click", function () { activeTab = this.getAttribute("data-ptab"); render(); });
      });
      var fo = body.querySelector("#pt-failonly");
      if (fo) { fo.addEventListener("change", function () { filterFailOnly = this.checked; render(); }); }
      body.querySelector("#pt-export-csv").addEventListener("click", function () {
        downloadCsv("framelab_" + activeTab + ".csv", exportRows);
      });
      body.querySelector("#pt-copy-tsv").addEventListener("click", function () {
        var tsv = exportRows.map(function (r) { return r.join("\t"); }).join("\n");
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(tsv).then(function () { alert("已复制 " + exportRows.length + " 行（可直接 Ctrl+V 粘贴到 Excel）"); });
        } else {
          prompt("复制以下制表符数据到 Excel：", tsv);
        }
      });
      var btnPaste = body.querySelector("#pt-paste-tsv");
      if (btnPaste) {
        btnPaste.addEventListener("click", function () {
          var raw = prompt("请粘贴 Excel 行数据（每行格式：杆件ID[Tab]宽b(m)[Tab]高h(m)[Tab]材料，例如：1\t0.3\t0.6\tC35）：");
          if (!raw) { return; }
          var cnt = 0;
          raw.split(/\r?\n/).forEach(function (ln) {
            var cols = ln.trim().split(/\t|,|\s+/);
            if (cols.length < 3) { return; }
            var mid = parseInt(cols[0].replace(/^M/i, ""), 10);
            var b = parseFloat(cols[1]), h = parseFloat(cols[2]);
            if (!isFinite(mid) || !isFinite(b) || !isFinite(h)) { return; }
            if (memSec[mid]) { memSec[mid].b = b; memSec[mid].h = h; cnt++; }
            if (cols[3] && memMat[mid]) { memMat[mid].label = cols[3]; }
          });
          if (cnt > 0 && typeof ctx.onMutate === "function") { ctx.onMutate(); }
          alert("已批量更新 " + cnt + " 根杆件！");
          render();
        });
      }
      var btnApply = body.querySelector("#pt-apply-mems");
      if (btnApply) {
        btnApply.addEventListener("click", function () {
          model.members.forEach(function (m) {
            var eb = body.querySelector('[data-edit-b="' + m.id + '"]');
            var eh = body.querySelector('[data-edit-h="' + m.id + '"]');
            var em = body.querySelector('[data-edit-mat="' + m.id + '"]');
            var eto = body.querySelector('[data-edit-to="' + m.id + '"]');
            if (eb && eh && memSec[m.id]) {
              var vb = parseFloat(eb.value), vh = parseFloat(eh.value);
              if (vb > 0.02) { memSec[m.id].b = vb; }
              if (vh > 0.02) { memSec[m.id].h = vh; }
            }
            if (em && memMat[m.id] && em.value.trim()) { memMat[m.id].label = em.value.trim(); }
            if (eto) { m.tensionOnly = !!eto.checked; }
          });
          if (typeof ctx.onMutate === "function") { ctx.onMutate(); }
          document.getElementById("proToolsModal").style.display = "none";
        });
      }
      body.querySelectorAll("[data-jump-m]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var mid = parseInt(this.getAttribute("data-jump-m"), 10);
          document.getElementById("proToolsModal").style.display = "none";
          if (typeof ctx.onSelectMember === "function") { ctx.onSelectMember(mid); }
        });
      });
    }
    render();
  }

  /* 3C. 设计方案快照对比（A/B Diff） */
  function captureSnapshot(name, ctx) {
    var model = ctx.model || { nodes: [], members: [] };
    var dr = ctx.designRes || null;
    var ov = ctx.overallRes || null;
    var T1 = (ov && ov.modal && (ov.modal.T1red || ov.modal.T1)) || 0;
    var maxDrift = (dr && dr.maxDrift) || 0;
    var snap = {
      id: Date.now(),
      name: name || ("方案 " + (_snapshots.length + 1)),
      time: new Date().toLocaleTimeString(),
      nodes: model.nodes.length,
      members: model.members.length,
      T1: T1,
      maxDriftDen: maxDrift > 1e-6 ? Math.round(1 / maxDrift) : 0,
      unsafe: dr ? (dr.unsafe || 0) : 0,
      concVol: dr ? (dr.concVol || 0) : 0,
      rebarWt: dr ? (dr.rebarWt || 0) : 0,
      steelWt: dr ? (dr.steelWt || 0) : 0
    };
    _snapshots.push(snap);
    return snap;
  }

  function openSnapshotModal(ctx) {
    function render() {
      var cur = {
        name: "当前状态（实时）",
        nodes: (ctx.model && ctx.model.nodes.length) || 0,
        members: (ctx.model && ctx.model.members.length) || 0,
        T1: (ctx.overallRes && ctx.overallRes.modal && (ctx.overallRes.modal.T1red || ctx.overallRes.modal.T1)) || 0,
        maxDriftDen: (ctx.designRes && ctx.designRes.maxDrift > 1e-6) ? Math.round(1 / ctx.designRes.maxDrift) : 0,
        unsafe: ctx.designRes ? (ctx.designRes.unsafe || 0) : 0,
        concVol: ctx.designRes ? (ctx.designRes.concVol || 0) : 0,
        rebarWt: ctx.designRes ? (ctx.designRes.rebarWt || 0) : 0,
        steelWt: ctx.designRes ? (ctx.designRes.steelWt || 0) : 0
      };
      var h = '<div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">'
        + '<input id="snap-name" type="text" placeholder="方案名称（如：原方案 / 柱加宽至500）" style="flex:1;height:28px;padding:0 8px" />'
        + '<button type="button" class="ibtn solid" id="snap-save">📸 保存当前快照</button>'
        + '<button type="button" class="ibtn" id="snap-clear">清空快照</button>'
        + '</div>';
      var list = _snapshots.concat([cur]);
      var base = _snapshots.length ? _snapshots[0] : cur;
      function diffTag(val, baseVal, lowerIsBetter, unit) {
        if (!isFinite(val) || !isFinite(baseVal) || Math.abs(val - baseVal) < 1e-4) { return ""; }
        var dv = val - baseVal;
        var good = lowerIsBetter ? (dv < 0) : (dv > 0);
        return ' <span style="font-size:10.5px;color:' + (good ? '#16a34a' : '#ef4444') + '">(' + (dv > 0 ? '+' : '') + fx(dv, 2) + (unit || '') + ')</span>';
      }
      h += '<table style="width:100%;border-collapse:collapse;font-size:11.5px"><thead><tr style="background:rgba(128,128,128,0.12)">'
        + '<th style="padding:5px;border:1px solid var(--bd)">方案版本</th>'
        + '<th style="padding:5px;border:1px solid var(--bd)">节点 / 杆件</th>'
        + '<th style="padding:5px;border:1px solid var(--bd)">基本周期 T1 (s)</th>'
        + '<th style="padding:5px;border:1px solid var(--bd)">最大位移角</th>'
        + '<th style="padding:5px;border:1px solid var(--bd)">超限构件数</th>'
        + '<th style="padding:5px;border:1px solid var(--bd)">砼方量 (m³)</th>'
        + '<th style="padding:5px;border:1px solid var(--bd)">钢筋 / 用钢量 (t)</th>'
        + '</tr></thead><tbody>';
      list.forEach(function (s, idx) {
        var isBase = (idx === 0);
        h += '<tr style="' + (idx === list.length - 1 ? 'background:rgba(37,99,235,0.08);font-weight:600' : '') + '">'
          + '<td style="padding:5px 7px;border:1px solid var(--bd)">' + esc(s.name) + (s.time ? ' <span style="opacity:0.6;font-size:10px">' + s.time + '</span>' : '') + '</td>'
          + '<td style="padding:5px 7px;border:1px solid var(--bd);text-align:center">' + s.nodes + ' / ' + s.members + '</td>'
          + '<td style="padding:5px 7px;border:1px solid var(--bd);text-align:right">' + fx(s.T1, 3) + (isBase ? '' : diffTag(s.T1, base.T1, true, 's')) + '</td>'
          + '<td style="padding:5px 7px;border:1px solid var(--bd);text-align:center">' + (s.maxDriftDen ? ('1/' + s.maxDriftDen) : '—') + '</td>'
          + '<td style="padding:5px 7px;border:1px solid var(--bd);text-align:center;color:' + (s.unsafe ? '#ef4444' : '#16a34a') + '">' + s.unsafe + (isBase ? '' : diffTag(s.unsafe, base.unsafe, true, '')) + '</td>'
          + '<td style="padding:5px 7px;border:1px solid var(--bd);text-align:right">' + fx(s.concVol, 2) + (isBase ? '' : diffTag(s.concVol, base.concVol, true, '')) + '</td>'
          + '<td style="padding:5px 7px;border:1px solid var(--bd);text-align:right">' + fx((s.rebarWt + s.steelWt) / 1000, 2) + (isBase ? '' : diffTag((s.rebarWt + s.steelWt) / 1000, (base.rebarWt + base.steelWt) / 1000, true, 't')) + '</td>'
          + '</tr>';
      });
      h += '</tbody></table>';
      var body = showModal("设计方案快照对比（A/B Diff）", h);
      body.querySelector("#snap-save").addEventListener("click", function () {
        var nm = (body.querySelector("#snap-name").value || "").trim() || ("方案 " + (_snapshots.length + 1));
        captureSnapshot(nm, ctx);
        render();
      });
      body.querySelector("#snap-clear").addEventListener("click", function () {
        _snapshots = [];
        render();
      });
    }
    render();
  }

  function syncFoundationSelection(nid, opts) {
    var win = document.getElementById("fndFloatWin");
    if (!win || !win._fndCtrl || typeof win._fndCtrl.syncSelection !== "function") { return false; }
    return win._fndCtrl.syncSelection(nid, opts);
  }

  function getLastFoundationRes() {
    var win = document.getElementById("fndFloatWin");
    if (!win || !win._fndCtrl || typeof win._fndCtrl.getLastRes !== "function") { return null; }
    return win._fndCtrl.getLastRes();
  }

  var _ptApi = {
    defaultFoundationConfig: defaultFoundationConfig,
    solveBasePressure: solveBasePressure,
    extractBaseReactions: extractBaseReactions,
    designFoundations: designFoundations,
    drawFootingPlanSVG: drawFootingPlanSVG,
    drawFootingSectionSVG: drawFootingSectionSVG,
    renderFoundationCalcHtml: renderFoundationCalcHtml,
    renderAllFoundationsBodyHtml: renderAllFoundationsBodyHtml,
    buildFoundationExportHtml: buildFoundationExportHtml,
    openFoundationModal: openFoundationModal,
    syncFoundationSelection: syncFoundationSelection,
    getLastFoundationRes: getLastFoundationRes,
    getRankedMembers: getRankedMembers,
    renderOverlimitList: renderOverlimitList,
    openTableEditor: openTableEditor,
    captureSnapshot: captureSnapshot,
    openSnapshotModal: openSnapshotModal
  };
  global.FrameProTools = _ptApi;
  if (typeof module !== "undefined" && module.exports) { module.exports = _ptApi; }
})(typeof window !== "undefined" ? window : global);
