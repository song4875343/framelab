/**
 * FrameLab 构件无支撑长度与计算长度统一引擎 (effective_length.js)
 * -----------------------------------------------------------------------------
 * 两阶段解耦架构：
 *   阶段一 · 双向独立「无支撑长度 Lu」拓扑图搜索（searchUnbracedLengths）
 *     - 沿杆件局部主轴（强轴平面 x、弱轴平面 y）分别独立追踪共线连续柱段；
 *     - 有效侧向支撑判定：平动支座约束 / 水平楼板或刚性隔板 / 该方向非悬挑梁或斜撑；
 *     - 中间仅单向有梁（如第四层半层梁打断、错层、单向拉梁）时，另一主轴自动穿透打断节点，
 *       直搜至该方向真实支撑端点，彻底消除层高假定与单向打断失真。
 *   阶段二 · 混凝土 / 钢结构双套规范计算长度算法（l0 = μ · Lu）
 *     - 混凝土柱（computeConcreteEffectiveLength，GB 50010 §6.2.20）：
 *       基于真实单向无支撑长度 Lu,x / Lu,y，结合柱脚嵌固与悬臂自由端判定自动确定 μx / μy；
 *     - 钢框架柱（computeSteelEffectiveLength，GB 50017 §8.3.1 & 附录E）：
 *       在各主轴真实支撑端点处分别统计梁柱线刚度比 K1 / K2（柱线刚度严格按真实 Lu 计算，
 *       铰接梁仅提供侧向支撑点不计入抗转刚度），精确求解有/无侧移超越方程得 μx / μy。
 */
(function (global) {
  "use strict";

  var COLINEAR_COS_MIN = 0.996;   // 共线夹角容差约 5.1°
  var DIR_PROJ_MIN     = 0.50;    // 梁/斜撑方向投影阈值（夹角 <= 60° 视为有效侧向支撑）
  var SLAB_FLAT_TOL    = 0.05;    // 水平楼板标高差容差 (m)
  var MAX_CHAIN_HOPS   = 40;      // 防环路最大搜索段数

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function is3DNodes(nA, nB) {
    return !!(nA && nB && isFinite(nA.z) && isFinite(nB.z));
  }

  function getMemberVector(m, nodesMap, memEcc) {
    var nA = nodesMap && nodesMap[m.a];
    var nB = nodesMap && nodesMap[m.b];
    if (!nA || !nB) {
      return { is3D: false, dx: 0, dy: 0, dz: 1, L: Math.max(0.1, m.L || 1), ux: 0, uy: 0, uz: 1 };
    }
    var is3D = is3DNodes(nA, nB);
    var ecc = (memEcc && memEcc[m.id]) || m.ecc || null;
    var exA = ecc ? (Number(ecc.dxA != null ? ecc.dxA : ecc.ax) || 0) : 0;
    var eyA = ecc ? (Number(ecc.dyA != null ? ecc.dyA : ecc.ay) || 0) : 0;
    var ezA = ecc ? (Number(ecc.dzA != null ? ecc.dzA : ecc.az) || 0) : 0;
    var exB = ecc ? (Number(ecc.dxB != null ? ecc.dxB : ecc.bx) || 0) : 0;
    var eyB = ecc ? (Number(ecc.dyB != null ? ecc.dyB : ecc.by) || 0) : 0;
    var ezB = ecc ? (Number(ecc.dzB != null ? ecc.dzB : ecc.bz) || 0) : 0;
    var dx = ((nB.x || 0) + exB) - ((nA.x || 0) + exA);
    var dy = is3D ? (((nB.y || 0) + eyB) - ((nA.y || 0) + eyA)) : 0;
    var dz = (is3D ? ((nB.z || 0) + ezB) : ((nB.y || 0) + ezB)) - (is3D ? ((nA.z || 0) + ezA) : ((nA.y || 0) + ezA));
    var L = Math.hypot(dx, dy, dz);
    if (!(L > 1e-9)) {
      L = Math.max(0.1, m.L || 1);
      return { is3D: is3D, dx: 0, dy: 0, dz: L, L: L, ux: 0, uy: 0, uz: 1 };
    }
    return { is3D: is3D, dx: dx, dy: dy, dz: dz, L: L, ux: dx / L, uy: dy / L, uz: dz / L };
  }

  function classifyKind(m, vec) {
    if (m.manualKind === "col" || m.manualKind === "beam" || m.manualKind === "brace") {
      return m.manualKind;
    }
    var az = Math.abs(vec.uz);
    if (az >= 0.707) { return "col"; }
    if (az <= 0.15) { return "beam"; }
    return "brace";
  }

  function isSteelMat(matObj) {
    if (!matObj) { return false; }
    var nm = String(matObj.name || matObj.label || matObj.id || "").toUpperCase();
    if (/^Q[234]\d{2}|STEEL|钢/.test(nm)) { return true; }
    if (/^C\d{2}|CONC|混凝/.test(nm)) { return false; }
    return (matObj.E || 0) >= 1.5e8;
  }

  var IN_PLANE_METHODS = [
    {
      id: "gb51022_a08",
      name: "GB 51022 附录 A.0.8 整体侧向刚度法（默认 · 仅单层等高无阶形）",
      scope: "单层、等檐高、无高低跨、无夹层、无阶形柱变截面突变的常规门式刚架（可含摇摆柱）",
      pros: "计入多跨相互支援与摇摆柱侧向负担，较常规单柱更安全；单层等高门刚实测比屈曲基准系统性偏保守 +4%~+8%",
      cons: "不适用于带吊车阶形柱、高低跨、夹层及 3D 空间多开间框架（本引擎会自动检测并回退 A.0.1~A.0.6）；不含几何缺陷与二阶效应"
    },
    {
      id: "gb51022_a",
      name: "GB 51022 附录 A.0.1~A.0.6 局部法（含 A.0.5 阶形柱与 A.0.6 摇摆柱 η）",
      scope: "单跨对称门刚、带吊车二阶/三阶阶形柱（≤20t A1~A5）、常规多跨门刚",
      pros: "已完整实现 A.0.1~A.0.4(变截面Kz+屋脊反弯点)、A.0.5(阶形柱真实分段截面与轴力比特征值)及 A.0.6(摇摆柱放大系数η)；单跨误差 <0.3%，吊车阶形柱误差 <1.6%",
      cons: "多跨带摇摆柱时，若中柱全释放导致坡梁整体失去中支点转动约束，单跨 Kz 假定仍偏小（A.0.8 或屈曲法更安全）；高低跨低跨柱受高跨牵制误差约 -20%"
    },
    {
      id: "buckling",
      name: "一阶弹性屈曲模态反算法（2D/3D 通用 · 自动跳过局部模态）",
      scope: "复杂 2D 门刚、不等高高低跨、带吊车阶形柱、带摇摆柱及变截面刚架精确计算 μx",
      pros: "理论基准严格，原生计入 12 段变截面、牛腿截面突变、集中吊车荷载及摇摆柱耦合",
      cons: "当前仅实现 2D X-Z 平面（3D 空间结构须改用二阶/直接法或 3D 特征值工具）；不含初始缺陷、残余应力与非线性，需配合 φ 验算"
    },
    {
      id: "second_order_elastic",
      name: "GB 50017 §5.4 二阶弹性法（独立模块 second_order.js · 假想力 + K+K_g + μ=1.0）",
      scope: "中高钢框架、弱支撑框架、强/弱侧移敏感结构及门式刚架（支持 ±X 双向假想力包络）",
      pros: "按 GB 50017 §5.2.1 分层施加假想水平力 H_ni = ±θ0·G_i，逐组合用 K+K_g(N) 迭代求解并校核 θ_II；避免强行猜 μ",
      cons: "未显式折减残余应力刚度与构件初弯曲 P-δ，仍须保留 μ=1.0 及 φx/φy 验算；不可线性叠加，计算耗时较一阶法高"
    },
    {
      id: "direct_elastic",
      name: "GB 50017 §5.5 直接分析法（PKPM 不细分 · 表5.2.2缺陷+P-δ · §5.5.7免μ/φx/φy）",
      scope: "复杂门刚、多高层钢框架、大跨空间结构终审验算（替代传统 μ 法）",
      pros: "无需细分杆件：±X 假想力(DF1/DF2)+K+K_g 算整体 P-Δ，后处理按表 5.2.2 叠加构件初弯曲弯矩 M_imp=N·e0 与 P-δ 放大系数 B_1，免算 μ/φx/φy",
      cons: "开口截面无足够侧撑时按 §5.5.7-2 仍须核受弯侧扭 φb；不追踪弹塑性极限承载力拐点"
    },
    {
      id: "gb50017_e",
      name: "GB 50017 附录 E 框架柱计算长度系数法（多高层钢框架默认）",
      scope: "多高层 2D/3D 钢框架、钢框架-中心支撑体系",
      pros: "按柱上下端刚接梁柱线刚度比 K1/K2 精确求解 GB 50017 附录 E 表 E.0.1/E.0.2 超越方程，支持 3D X/Y 双向独立计算且自动贯通被次梁打断的主梁",
      cons: "不含整体二阶效应与初始缺陷（高柔或侧移敏感结构建议改用二阶弹性法或直接分析法复核）"
    },
    {
      id: "manual",
      name: "手动覆写 μx / l0x（需自行承担规范校核）",
      scope: "已有权威手算/PKPM/3D3S 阶形柱（GB 50017 附录 D）计算长度结果时人工指定",
      pros: "完全可控，便于与外部软件对标或复核特殊边界条件",
      cons: "程序不做拓扑与稳定性自动纠错，误填偏小值会导致严重偏不安全"
    }
  ];
  var OUT_PLANE_METHODS = [
    { id: "brace_spacing", name: "隅撑/墙梁侧向支承间距法（默认）" },
    { id: "buckling_3d",   name: "3D 弹性屈曲特征值法（双向反算 μx/μy）" },
    { id: "manual",        name: "手动覆写 μy / l0y" }
  ];

  function normalizeInPlaneMethod(raw) {
    if (!raw || raw === "first_order") { return "gb51022_a08"; }
    if (raw === "gb51022_table") { return "gb51022_a"; }
    if (raw === "gb51022_a08" || raw === "gb51022_a" || raw === "gb50017_e" || raw === "buckling" ||
        raw === "second_order_elastic" || raw === "direct_elastic" || raw === "manual") {
      return raw;
    }
    return "gb51022_a08";
  }

  function isTaperedSec(sec) {
    if (!sec) { return false; }
    var shape = sec.shape || sec.type || "rect";
    if (shape !== "I" && shape !== "H" && shape !== "i" && shape !== "rect" && shape !== "box") { return false; }
    var h0 = Number(sec.h), h1 = Number(sec.hEnd);
    if (isFinite(h0) && isFinite(h1) && h1 > 1e-6 && Math.abs(h1 - h0) > 1e-4) { return true; }
    var b0 = Number(sec.b), b1 = Number(sec.bEnd);
    if (isFinite(b0) && isFinite(b1) && b1 > 1e-6 && Math.abs(b1 - b0) > 1e-4) { return true; }
    return false;
  }

  function sectionAtT(sec, t) {
    if (!sec || !isTaperedSec(sec)) { return sec; }
    var tt = clamp(Number(t) || 0, 0, 1);
    var out = Object.assign({}, sec);
    if (isFinite(Number(sec.hEnd)) && Number(sec.hEnd) > 1e-6) {
      out.h = Number(sec.h) + (Number(sec.hEnd) - Number(sec.h)) * tt;
    }
    if (isFinite(Number(sec.bEnd)) && Number(sec.bEnd) > 1e-6) {
      out.b = Number(sec.b) + (Number(sec.bEnd) - Number(sec.b)) * tt;
    }
    delete out.hEnd;
    delete out.bEnd;
    delete out.I;
    delete out.Iz;
    delete out.Iy;
    delete out.A;
    return out;
  }

  // 12 点复合辛普森积分：计算变截面构件精确等效惯性矩与端转动刚度系数 (s11, s12, s22)
  function computeTaperedProps(sec) {
    var I0 = sectionInertia3D(sectionAtT(sec, 0));
    var I1 = sectionInertia3D(sectionAtT(sec, 1));
    var IzMin = Math.min(I0.Iz, I1.Iz), IzMax = Math.max(I0.Iz, I1.Iz);
    var IyMin = Math.min(I0.Iy, I1.Iy), IyMax = Math.max(I0.Iy, I1.Iy);
    var h0 = Number(sec && sec.h) || 0.4, h1 = (isTaperedSec(sec) && Number(sec.hEnd) > 1e-6) ? Number(sec.hEnd) : h0;
    var hMin = Math.min(h0, h1), hMax = Math.max(h0, h1);
    var gamma = hMin > 1e-6 ? (hMax - hMin) / hMin : 0;
    if (!isTaperedSec(sec)) {
      return {
        tapered: false, h0: h0, h1: h1, hMin: hMin, hMax: hMax, gamma: 0,
        Iz0: I0.Iz, Iz1: I1.Iz, IzMin: IzMin, IzMax: IzMax, IyMin: IyMin, IyMax: IyMax,
        IzEq: I0.Iz, IzEqSmall: I0.Iz, IzEqLarge: I0.Iz,
        IyEq: I0.Iy, s11: 4, s12: 2, s22: 4, kPin1: 3, kPin2: 3
      };
    }
    var N = 24;
    var f11 = 0, f12 = 0, f22 = 0, flexZ = 0, flexY = 0, wtCant1 = 0, wtCant2 = 0;
    // t=0 为始端(a)，t=1 为末端(b)；悬臂弯曲等效刚度按小端加载大端固结加权
    var bigAtEnd = (I1.Iz >= I0.Iz);
    for (var i = 0; i <= N; i++) {
      var w = (i === 0 || i === N) ? 1 : (i % 2 === 1 ? 4 : 2);
      var t = i / N;
      var sc = sectionAtT(sec, t);
      var Ii = sectionInertia3D(sc);
      var invIz = 1 / Math.max(Ii.Iz, 1e-12);
      var invIy = 1 / Math.max(Ii.Iy, 1e-12);
      flexZ += w * invIz;
      flexY += w * invIy;
      f11 += w * (1 - t) * (1 - t) * invIz;
      f12 += w * t * (1 - t) * invIz;
      f22 += w * t * t * invIz;
      // 从小端量起的距离 u (0..1) => 悬臂积分 ∫ u^2 / I(u) du
      var uSmall = bigAtEnd ? t : (1 - t);
      wtCant1 += w * uSmall * uSmall * invIz;
      wtCant2 += w * Math.sin(Math.PI * t) * Math.sin(Math.PI * t) * invIz;
    }
    var hStep = 1 / (3 * N);
    f11 *= hStep; f12 *= hStep; f22 *= hStep;
    flexZ *= hStep; flexY *= hStep;
    wtCant1 *= hStep; wtCant2 *= hStep;
    var det = f11 * f22 - f12 * f12;
    var s11 = det > 1e-24 ? f22 / det / Math.max(IzMax, 1e-12) : 4;
    var s22 = det > 1e-24 ? f11 / det / Math.max(IzMax, 1e-12) : 4;
    var s12 = det > 1e-24 ? f12 / det / Math.max(IzMax, 1e-12) : 2;
    var kPin1 = f11 > 1e-24 ? (1 / f11) / Math.max(IzMax, 1e-12) : 3;
    var kPin2 = f22 > 1e-24 ? (1 / f22) / Math.max(IzMax, 1e-12) : 3;
    var IzEqFlex = flexZ > 1e-24 ? 1 / flexZ : IzMin;
    var IyEqFlex = flexY > 1e-24 ? 1 / flexY : IyMin;
    // 正弦模态加权等效惯性矩（对于双端约束与有侧移屈曲均收敛至经典精确解附近）
    var IzEqMode = wtCant2 > 1e-24 ? 0.5 / wtCant2 : IzEqFlex;
    var IzEqCant = wtCant1 > 1e-24 ? (1 / 3) / wtCant1 : IzEqFlex;
    var IzEq = clamp(0.5 * (IzEqMode + IzEqCant), IzMin, IzMax);
    return {
      tapered: true, h0: h0, h1: h1, hMin: hMin, hMax: hMax, gamma: gamma,
      Iz0: I0.Iz, Iz1: I1.Iz, IzMin: IzMin, IzMax: IzMax, IyMin: IyMin, IyMax: IyMax,
      IzEq: IzEq, IzEqFlex: IzEqFlex, IzEqCant: IzEqCant, IzEqMode: IzEqMode,
      IyEq: IyEqFlex, s11: s11, s12: s12, s22: s22, kPin1: kPin1, kPin2: kPin2,
      taperRatio: hMin > 1e-6 ? hMax / hMin : 1.0,
      bigAtEnd: bigAtEnd
    };
  }

  function sectionInertia3D(sec) {
    if (!sec) { return { Iz: 1e-4, Iy: 1e-4 }; }
    var Iz = Number(sec.Iz || sec.I || 0);
    var Iy = Number(sec.Iy || 0);
    if (Iz > 0 && Iy > 0) { return { Iz: Iz, Iy: Iy }; }
    var shape = sec.shape || sec.type || "rect";
    if (shape === "circle" && sec.d > 0) {
      var Ic = Math.PI * Math.pow(sec.d, 4) / 64;
      return { Iz: Iz || Ic, Iy: Iy || Ic };
    }
    if (shape === "pipe" && sec.d > 0) {
      var di = Math.max(0, sec.d - 2 * (sec.t || sec.tw || 0.01));
      var Ip = Math.PI * (Math.pow(sec.d, 4) - Math.pow(di, 4)) / 64;
      return { Iz: Iz || Ip, Iy: Iy || Ip };
    }
    if ((shape === "I" || shape === "H" || shape === "i") && sec.h > 0 && sec.b > 0) {
      var h = sec.h, b = sec.b, tw = sec.tw || 0.01, tf = sec.tf || 0.015;
      var hw = Math.max(0, h - 2 * tf);
      var Iiz = (b * Math.pow(h, 3) - (b - tw) * Math.pow(hw, 3)) / 12;
      var Iiy = (2 * tf * Math.pow(b, 3) + hw * Math.pow(tw, 3)) / 12;
      return { Iz: Iz || Iiz, Iy: Iy || Iiy };
    }
    if (shape === "box" && sec.h > 0 && sec.b > 0) {
      var hb = sec.h, bb = sec.b, twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || 0.01;
      var bi = Math.max(0, bb - 2 * twb), hi = Math.max(0, hb - 2 * tfb);
      var Ibz = (bb * Math.pow(hb, 3) - bi * Math.pow(hi, 3)) / 12;
      var Iby = (hb * Math.pow(bb, 3) - hi * Math.pow(bi, 3)) / 12;
      return { Iz: Iz || Ibz, Iy: Iy || Iby };
    }
    var br = sec.b || 0.3, hr = sec.h || 0.4;
    return {
      Iz: Iz || (br * Math.pow(hr, 3) / 12),
      Iy: Iy || (hr * Math.pow(br, 3) / 12)
    };
  }

  function sectionArea(sec) {
    if (!sec) { return 0.3 * 0.4; }
    if (!isTaperedSec(sec) && Number(sec.A) > 0) { return Number(sec.A); }
    var shape = sec.shape || sec.type || "rect";
    if (shape === "circle" && sec.d > 0) {
      return Math.PI * sec.d * sec.d / 4;
    }
    if (shape === "pipe" && sec.d > 0) {
      var di = Math.max(0, sec.d - 2 * (sec.t || sec.tw || 0.01));
      return Math.PI * (sec.d * sec.d - di * di) / 4;
    }
    if ((shape === "I" || shape === "H" || shape === "i") && sec.h > 0 && sec.b > 0) {
      var tw = sec.tw || 0.01, tf = sec.tf || 0.015;
      return 2 * sec.b * tf + Math.max(0, sec.h - 2 * tf) * tw;
    }
    if (shape === "box" && sec.h > 0 && sec.b > 0) {
      var twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || 0.01;
      var bi = Math.max(0, sec.b - 2 * twb), hi = Math.max(0, sec.h - 2 * tfb);
      return Math.max(0, sec.b * sec.h - bi * hi);
    }
    return (sec.b || 0.3) * (sec.h || 0.4);
  }

  function getMemberEndReleases(om, memReleases) {
    if (!om) { return { rA: false, rB: false }; }
    var rel = (memReleases && memReleases[om.id]) || om.releases || null;
    var rA = !!(om.relStart || om.releaseA || (rel && (rel.startM || rel.startMz || rel.releaseA)));
    var rB = !!(om.relEnd || om.releaseB || (rel && (rel.endM || rel.endMz || rel.releaseB)));
    return { rA: rA, rB: rB };
  }

  function isEndMomentFree(om, nid, ctx, memReleases, is3D) {
    if (!om) { return false; }
    var rels = getMemberEndReleases(om, memReleases);
    var endRel = (om.a === nid) ? rels.rA : rels.rB;
    if (endRel) { return true; }
    var nd = ctx && ctx.nodesMap && ctx.nodesMap[nid];
    var bc = (nd && nd.bc) || {};
    var hasTrans = !!(bc.ux || bc.uy || bc.uz);
    var rotFix = is3D ? !!(bc.rx || bc.ry) : !!(bc.ry || bc.rz);
    if (hasTrans && !rotFix) {
      var adj = (ctx && ctx.adj && ctx.adj[nid]) || [];
      for (var i = 0; i < adj.length; i++) {
        var am = adj[i];
        if (am.id === om.id) { continue; }
        var ai = ctx.memInfo && ctx.memInfo[am.id];
        if (ai && ai.kind === "beam") {
          var ar = getMemberEndReleases(am, memReleases);
          var amRel = (am.a === nid) ? ar.rA : ar.rB;
          if (!amRel) { return false; }
        }
      }
      return true;
    }
    return false;
  }

  function isColumnChainRocker(topoAxis, ctx, memReleases, is3D) {
    if (!topoAxis || !ctx || !ctx.memInfo) { return false; }
    var botInfo = ctx.memInfo[topoAxis.botSegId];
    var topInfo = ctx.memInfo[topoAxis.topSegId];
    if (!botInfo || !topInfo) { return false; }
    if (topoAxis.chainIds && topoAxis.chainIds.length === 1 && isMemberBothEndsPinned(botInfo.m, memReleases)) {
      return true;
    }
    return isEndMomentFree(botInfo.m, topoAxis.botNodeId, ctx, memReleases, is3D) &&
           isEndMomentFree(topInfo.m, topoAxis.topNodeId, ctx, memReleases, is3D);
  }

  /* ---------------- 1. 拓扑上下文构建与缓存 ---------------- */

  function buildTopologyContext(model, nodesMap, memMat, memSec, memReleases, memEcc) {
    var nMap = nodesMap || {};
    if (!nodesMap && model && Array.isArray(model.nodes)) {
      for (var ni = 0; ni < model.nodes.length; ni++) {
        nMap[model.nodes[ni].id] = model.nodes[ni];
      }
    }
    var adj = {};
    var memInfo = {};
    var members = (model && Array.isArray(model.members)) ? model.members : [];
    for (var i = 0; i < members.length; i++) {
      var m = members[i];
      if (!m) { continue; }
      var vec = getMemberVector(m, nMap, memEcc);
      var kind = classifyKind(m, vec);
      var matObj = memMat && memMat[m.id];
      var secObj = memSec && memSec[m.id];
      var tp = computeTaperedProps(secObj);
      memInfo[m.id] = {
        m: m,
        vec: vec,
        kind: kind,
        isSteel: isSteelMat(matObj),
        E: (matObj && matObj.E > 0) ? matObj.E : (isSteelMat(matObj) ? 2.06e8 : 3.0e7),
        I: { Iz: tp.IzEq, Iy: tp.IyEq },
        Imax: { Iz: tp.IzMax, Iy: tp.IyMax },
        Imin: { Iz: tp.IzMin, Iy: tp.IyMin },
        taper: tp,
        sec: secObj,
        mat: matObj
      };
      if (!adj[m.a]) { adj[m.a] = []; }
      if (!adj[m.b]) { adj[m.b] = []; }
      adj[m.a].push(m);
      adj[m.b].push(m);
    }

    // 识别水平楼板与刚性楼板隔板节点（楼板平面内提供双向侧向不动点约束）
    var slabNodes = {};
    var areas = (model && Array.isArray(model.areas)) ? model.areas : [];
    for (var ai = 0; ai < areas.length; ai++) {
      var ar = areas[ai];
      var nids = ar && (ar.nodes || ar.nodeIds);
      if (!Array.isArray(nids) || nids.length < 3) { continue; }
      var zMin = Infinity, zMax = -Infinity, has3D = true;
      for (var k = 0; k < nids.length; k++) {
        var nd = nMap[nids[k]];
        if (!nd || !isFinite(nd.z)) { has3D = false; break; }
        if (nd.z < zMin) { zMin = nd.z; }
        if (nd.z > zMax) { zMax = nd.z; }
      }
      if (has3D && (zMax - zMin) <= SLAB_FLAT_TOL) {
        for (var k2 = 0; k2 < nids.length; k2++) {
          slabNodes[nids[k2]] = true;
        }
      }
    }
    var diaphragms = (model && Array.isArray(model.rigidDiaphragms)) ? model.rigidDiaphragms : [];
    for (var di = 0; di < diaphragms.length; di++) {
      var dg = diaphragms[di];
      var dnids = dg && (dg.nodes || dg.nodeIds);
      if (!Array.isArray(dnids)) { continue; }
      for (var dk = 0; dk < dnids.length; dk++) {
        slabNodes[dnids[dk]] = true;
      }
    }
    for (var nk in nMap) {
      if (Object.prototype.hasOwnProperty.call(nMap, nk)) {
        var nd0 = nMap[nk];
        if (nd0 && (nd0.diaphragmId != null || nd0.rigidDiaphragm)) {
          slabNodes[nd0.id] = true;
        }
      }
    }

    return {
      model: model,
      nodesMap: nMap,
      adj: adj,
      memInfo: memInfo,
      memReleases: memReleases || null,
      slabNodes: slabNodes,
      unbracedCache: {}
    };
  }

  // 计算柱的两个局部弯曲主轴方向向量（强轴弯曲平面 eX，弱轴弯曲平面 eY）
  function getColumnPrincipalAxes(m, vec) {
    // 统一将柱轴向量定向为向上 (uz >= 0)
    var sgn = (vec.uz < -1e-9) ? -1 : 1;
    var e1 = { x: vec.ux * sgn, y: vec.uy * sgn, z: vec.uz * sgn };
    if (!vec.is3D) {
      // 2D (X-Z 平面)：面内法向 eX 垂直于 e1
      return {
        is3D: false,
        e1: e1,
        eX: { x: e1.z, y: 0, z: -e1.x },
        eY: { x: 0, y: 1, z: 0 }
      };
    }
    // 3D：以整体 X 作为基准正交化得到 eX，再用 e1 × eX 得到 eY
    var ref = (Math.abs(e1.x) < 0.9) ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    var dot = ref.x * e1.x + ref.y * e1.y + ref.z * e1.z;
    var ex = { x: ref.x - dot * e1.x, y: ref.y - dot * e1.y, z: ref.z - dot * e1.z };
    var exL = Math.hypot(ex.x, ex.y, ex.z) || 1;
    ex.x /= exL; ex.y /= exL; ex.z /= exL;
    var ey = {
      x: e1.y * ex.z - e1.z * ex.y,
      y: e1.z * ex.x - e1.x * ex.z,
      z: e1.x * ex.y - e1.y * ex.x
    };
    var eyL = Math.hypot(ey.x, ey.y, ey.z) || 1;
    ey.x /= eyL; ey.y /= eyL; ey.z /= eyL;

    // 考虑杆件截面绕轴转角 beta / rotAngle（弧度或角度兼容：绝对值 > 2π 视为角度）
    var ang = Number(m.beta || m.rotAngle || 0);
    if (isFinite(ang) && Math.abs(ang) > 1e-6) {
      if (Math.abs(ang) > 2 * Math.PI + 1e-3) { ang = ang * Math.PI / 180; }
      var ca = Math.cos(ang), sa = Math.sin(ang);
      var rx = {
        x: ex.x * ca + ey.x * sa,
        y: ex.y * ca + ey.y * sa,
        z: ex.z * ca + ey.z * sa
      };
      var ry = {
        x: -ex.x * sa + ey.x * ca,
        y: -ex.y * sa + ey.y * ca,
        z: -ex.z * sa + ey.z * ca
      };
      ex = rx; ey = ry;
    }
    return { is3D: true, e1: e1, eX: ex, eY: ey };
  }

  function hasTranslationalSupportInDir(bc, dirVec, is3D) {
    if (!bc) { return false; }
    if (!is3D) {
      return !!(bc.ux && Math.abs(dirVec.x) >= 0.3) || !!(bc.uz && Math.abs(dirVec.z) >= 0.3);
    }
    return !!(
      (bc.ux && Math.abs(dirVec.x) >= 0.3) ||
      (bc.uy && Math.abs(dirVec.y) >= 0.3) ||
      (bc.uz && Math.abs(dirVec.z) >= 0.3)
    );
  }

  function isFreeCantileverMember(om, nearNid, ctx) {
    var farNid = (om.a === nearNid) ? om.b : om.a;
    var farAdj = ctx.adj[farNid] || [];
    if (farAdj.length > 1) { return false; }
    if (ctx.slabNodes[farNid]) { return false; }
    var farNd = ctx.nodesMap[farNid];
    var farBc = (farNd && farNd.bc) || {};
    if (farBc.ux || farBc.uy || farBc.uz) { return false; }
    return true;
  }

  // 判断节点 nid 在主轴方向 dirVec 上是否存在有效侧向不动点支撑
  function checkNodeRestraintInDir(nid, dirVec, colChainMap, is3D, ctx) {
    var nd = ctx.nodesMap[nid];
    var bc = (nd && nd.bc) || {};
    if (hasTranslationalSupportInDir(bc, dirVec, is3D)) {
      return { restrained: true, reason: "支座平动约束", bySupport: true, bySlab: false, byMember: false };
    }
    if (is3D && ctx.slabNodes[nid]) {
      return { restrained: true, reason: "楼板/刚性隔板", bySupport: false, bySlab: true, byMember: false };
    }
    var adj = ctx.adj[nid] || [];
    for (var i = 0; i < adj.length; i++) {
      var om = adj[i];
      if (colChainMap[om.id]) { continue; }
      var info = ctx.memInfo[om.id];
      if (!info) { continue; }
      if (info.kind !== "beam" && info.kind !== "brace") { continue; }
      if (isFreeCantileverMember(om, nid, ctx)) { continue; }
      var proj = Math.abs(info.vec.ux * dirVec.x + info.vec.uy * dirVec.y + info.vec.uz * dirVec.z);
      if (proj >= DIR_PROJ_MIN) {
        return {
          restrained: true,
          reason: info.kind === "brace" ? "方向斜撑拉结" : "方向框架梁拉结",
          bySupport: false,
          bySlab: false,
          byMember: true,
          memberId: om.id
        };
      }
    }
    return { restrained: false, reason: "", bySupport: false, bySlab: false, byMember: false };
  }

  function findContinuingCollinearCol(curNid, refVec, isSteelRef, visitedMap, ctx) {
    var adj = ctx.adj[curNid] || [];
    var best = null;
    var bestCos = COLINEAR_COS_MIN;
    for (var i = 0; i < adj.length; i++) {
      var om = adj[i];
      if (visitedMap[om.id]) { continue; }
      var info = ctx.memInfo[om.id];
      if (!info || info.kind !== "col") { continue; }
      // 跨材质不合并（如钢柱接混凝土柱）
      if (info.isSteel !== isSteelRef) { continue; }
      var cosA = Math.abs(info.vec.ux * refVec.ux + info.vec.uy * refVec.uy + info.vec.uz * refVec.uz);
      if (cosA >= bestCos) {
        bestCos = cosA;
        best = om;
      }
    }
    return best;
  }

  function traceAxisUnbraced(m, dirVec, is3D, ctx) {
    var info0 = ctx.memInfo[m.id] || { vec: getMemberVector(m, ctx.nodesMap), isSteel: false };
    var nA = ctx.nodesMap[m.a], nB = ctx.nodesMap[m.b];
    var zA = is3D ? (nA ? nA.z : 0) : (nA ? (nA.y || 0) : 0);
    var zB = is3D ? (nB ? nB.z : 0) : (nB ? (nB.y || 0) : 0);
    var botNodeId = (zA <= zB) ? m.a : m.b;
    var topNodeId = (zA <= zB) ? m.b : m.a;
    var botSeg = m, topSeg = m;

    var visited = {};
    visited[m.id] = true;
    var chainIds = [m.id];
    var totalLu = info0.vec.L;

    // 向柱底方向追踪
    var botRest = checkNodeRestraintInDir(botNodeId, dirVec, visited, is3D, ctx);
    var botFree = false;
    var hops = 0;
    while (!botRest.restrained && hops < MAX_CHAIN_HOPS) {
      var nextDown = findContinuingCollinearCol(botNodeId, info0.vec, info0.isSteel, visited, ctx);
      if (!nextDown) {
        botFree = true;
        botRest = { restrained: false, reason: "自由端（无侧向拉结）", bySupport: false, bySlab: false, byMember: false };
        break;
      }
      visited[nextDown.id] = true;
      chainIds.unshift(nextDown.id);
      totalLu += ctx.memInfo[nextDown.id].vec.L;
      botSeg = nextDown;
      botNodeId = (nextDown.a === botNodeId) ? nextDown.b : nextDown.a;
      botRest = checkNodeRestraintInDir(botNodeId, dirVec, visited, is3D, ctx);
      hops++;
    }

    // 向柱顶方向追踪
    var topRest = checkNodeRestraintInDir(topNodeId, dirVec, visited, is3D, ctx);
    var topFree = false;
    hops = 0;
    while (!topRest.restrained && hops < MAX_CHAIN_HOPS) {
      var nextUp = findContinuingCollinearCol(topNodeId, info0.vec, info0.isSteel, visited, ctx);
      if (!nextUp) {
        topFree = true;
        topRest = { restrained: false, reason: "自由端（无侧向拉结）", bySupport: false, bySlab: false, byMember: false };
        break;
      }
      visited[nextUp.id] = true;
      chainIds.push(nextUp.id);
      totalLu += ctx.memInfo[nextUp.id].vec.L;
      topSeg = nextUp;
      topNodeId = (nextUp.a === topNodeId) ? nextUp.b : nextUp.a;
      topRest = checkNodeRestraintInDir(topNodeId, dirVec, visited, is3D, ctx);
      hops++;
    }

    var botRels = getMemberEndReleases(botSeg, ctx && ctx.memReleases);
    var topRels = getMemberEndReleases(topSeg, ctx && ctx.memReleases);
    var botSegRel = (botSeg.a === botNodeId) ? botRels.rA : botRels.rB;
    var topSegRel = (topSeg.a === topNodeId) ? topRels.rA : topRels.rB;

    return {
      Lu: totalLu,
      chainIds: chainIds,
      isMerged: chainIds.length > 1,
      botNodeId: botNodeId,
      topNodeId: topNodeId,
      botSegId: botSeg.id,
      topSegId: topSeg.id,
      botColRel: botSegRel,
      topColRel: topSegRel,
      botReason: botRest.reason,
      topReason: topRest.reason,
      botBySupport: !!botRest.bySupport,
      topBySupport: !!topRest.bySupport,
      botFree: botFree,
      topFree: topFree,
      dirVec: dirVec
    };
  }

  /**
   * 双向独立搜索构件的无支撑长度（LuX, LuY）
   */
  function searchUnbracedLengths(m, ctx) {
    if (!m || !ctx || !ctx.nodesMap) {
      var L0 = Math.max(0.1, (m && m.L) || 4.0);
      return {
        is3D: false,
        segL: L0,
        x: { Lu: L0, chainIds: m ? [m.id] : [], isMerged: false, botFree: false, topFree: false, botReason: "默认", topReason: "默认" },
        y: { Lu: L0, chainIds: m ? [m.id] : [], isMerged: false, botFree: false, topFree: false, botReason: "默认", topReason: "默认" }
      };
    }
    if (ctx.unbracedCache[m.id]) {
      return ctx.unbracedCache[m.id];
    }
    var info = ctx.memInfo[m.id] || { vec: getMemberVector(m, ctx.nodesMap) };
    var axes = getColumnPrincipalAxes(m, info.vec);
    var resX = traceAxisUnbraced(m, axes.eX, axes.is3D, ctx);
    var resY;
    if (!axes.is3D) {
      // 2D 平面模型无面外梁，面外无支撑长度默认取该柱面内单段/无支撑长度
      resY = {
        Lu: info.vec.L,
        chainIds: [m.id],
        isMerged: false,
        botNodeId: resX.botNodeId,
        topNodeId: resX.topNodeId,
        botSegId: m.id,
        topSegId: m.id,
        botColRel: false,
        topColRel: false,
        botReason: "2D面外默认支承",
        topReason: "2D面外默认支承",
        botBySupport: resX.botBySupport,
        topBySupport: resX.topBySupport,
        botFree: false,
        topFree: false,
        dirVec: axes.eY
      };
    } else {
      resY = traceAxisUnbraced(m, axes.eY, true, ctx);
    }
    var out = {
      is3D: axes.is3D,
      segL: info.vec.L,
      axes: axes,
      x: resX,
      y: resY
    };
    ctx.unbracedCache[m.id] = out;
    return out;
  }

  /* ---------------- 2A. 混凝土柱计算长度算法（GB 50010-2010/2020 §6.2.20） ---------------- */

  function computeConcreteEffectiveLength(m, ctx, opts, overrides) {
    opts = opts || {};
    overrides = overrides || {};
    var L = Math.max(0.1, (m && m.L) || 4.0);
    var topo = searchUnbracedLengths(m, ctx);
    var LuX = topo.x.Lu;
    var LuY = topo.y.Lu;

    var isNonSway = (opts.swayMode === "nonsway");
    var relMapC = opts.memReleases || (ctx && ctx.memReleases) || null;
    function calcAxisMuConc(axRes, is3D) {
      if ((axRes.topFree && !axRes.botFree) || (axRes.botFree && !axRes.topFree)) {
        return { mu: 2.0, tag: "悬臂自由端 (μ=2.00)" };
      }
      if (axRes.botBySupport) {
        var botNd = ctx && ctx.nodesMap && ctx.nodesMap[axRes.botNodeId];
        var bc = (botNd && botNd.bc) || {};
        var dirV = axRes.dirVec || { x: 1, y: 0, z: 0 };
        var rotFix = is3D
          ? ((Math.abs(dirV.x) >= Math.abs(dirV.y)) ? !!bc.ry : !!bc.rx)
          : !!(bc.rz || bc.ry);
        var botSegM = (ctx && ctx.memInfo && ctx.memInfo[axRes.botSegId] && ctx.memInfo[axRes.botSegId].m) || null;
        var botColRel = axRes.botColRel;
        if (botSegM && relMapC) {
          var br = getMemberEndReleases(botSegM, relMapC);
          botColRel = (botSegM.a === axRes.botNodeId) ? br.rA : br.rB;
        }
        if (rotFix && !botColRel) {
          return { mu: 1.0, tag: "底层刚接柱脚 (GB50010 表6.2.20-2, μ=1.00)" };
        }
        return { mu: 1.25, tag: "底层铰接柱脚 (μ=1.25)" };
      }
      if (isNonSway) {
        return { mu: 1.0, tag: "无侧移框架柱 (μ=1.00)" };
      }
      return { mu: 1.25, tag: "现浇其余各层框架柱 (GB50010 表6.2.20-2, μ=1.25)" };
    }

    var hasManX = (overrides.l0FactorX != null && overrides.l0FactorX > 0);
    var hasManY = (overrides.l0FactorY != null && overrides.l0FactorY > 0);
    var hasManSingle = (overrides.l0Factor != null && overrides.l0Factor > 0);
    if (hasManX || hasManY || hasManSingle) {
      var rxFallback = (hasManX || hasManSingle) ? null : calcAxisMuConc(topo.x, topo.is3D);
      var muXM = hasManX ? Number(overrides.l0FactorX) : (hasManSingle ? Number(overrides.l0Factor) : rxFallback.mu);
      var ryFallback = (hasManY || hasManSingle) ? null : (topo.is3D ? calcAxisMuConc(topo.y, true) : { mu: muXM });
      var muYM = hasManY ? Number(overrides.l0FactorY) : (hasManSingle ? Number(overrides.l0Factor) : ryFallback.mu);
      // 手动覆写系数直接乘当前柱段几何长度 L；未覆写方向按自动计算结果兜底
      var l0xM = (hasManX || hasManSingle) ? (muXM * L) : (muXM * LuX);
      var l0yM = (hasManY || hasManSingle) ? (muYM * L) : (muYM * (topo.is3D ? LuY : LuY));
      return {
        material: "conc",
        codeRef: "GB 50010 §6.2.20（手动覆写）",
        manual: true,
        mechanism: false,
        segL: L,
        LuX: LuX, LuY: LuY,
        chainX: topo.x.chainIds, chainY: topo.y.chainIds,
        mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
        muX: muXM, muY: muYM,
        l0x: l0xM, l0y: l0yM,
        l0Max: Math.max(l0xM, l0yM),
        effFactorX: l0xM / L, effFactorY: l0yM / L,
        topo: topo,
        note: "采用用户手动覆写计算长度系数 l0x=" + l0xM.toFixed(2) + "m、l0y=" + l0yM.toFixed(2) + "m"
      };
    }

    var rx = calcAxisMuConc(topo.x, topo.is3D);
    var ry = topo.is3D ? calcAxisMuConc(topo.y, true) : { mu: rx.mu, tag: "2D面外同面内系数" };
    var l0x = rx.mu * LuX;
    var l0y = ry.mu * LuY;

    var notes = [];
    if (topo.x.isMerged) {
      notes.push("X向穿透打断合并" + topo.x.chainIds.length + "段（Lu,x=" + LuX.toFixed(2) + "m：" + topo.x.botReason + "→" + topo.x.topReason + "）");
    }
    if (topo.is3D && topo.y.isMerged) {
      notes.push("Y向穿透打断合并" + topo.y.chainIds.length + "段（Lu,y=" + LuY.toFixed(2) + "m：" + topo.y.botReason + "→" + topo.y.topReason + "）");
    }
    if (!notes.length) {
      notes.push("X向：" + rx.tag + (topo.is3D ? ("；Y向：" + ry.tag) : ""));
    }

    return {
      material: "conc",
      codeRef: "GB 50010-2010 §6.2.20",
      manual: false,
      mechanism: false,
      segL: L,
      LuX: LuX, LuY: LuY,
      chainX: topo.x.chainIds, chainY: topo.y.chainIds,
      mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
      muX: rx.mu, muY: ry.mu,
      l0x: l0x, l0y: l0y,
      l0Max: Math.max(l0x, l0y),
      effFactorX: l0x / L, effFactorY: l0y / L,
      topo: topo,
      note: notes.join("；")
    };
  }

  /* ---------------- 2B. 钢框架柱计算长度算法（GB 50017-2017 §8.3.1 & 附录E） ---------------- */

  function solveMuNonSway(K1, K2) {
    K1 = Math.max(0, Math.min(isFinite(K1) ? K1 : 0, 1e4));
    K2 = Math.max(0, Math.min(isFinite(K2) ? K2 : 0, 1e4));
    if (K1 < 1e-6 && K2 < 1e-6) { return 1.0; }
    var lo = Math.PI + 1e-7, hi = 2 * Math.PI - 1e-7;
    for (var it = 0; it < 60; it++) {
      var mid = 0.5 * (lo + hi);
      var sn = Math.sin(mid), cs = Math.cos(mid);
      var f = 4 * K1 * K2 * (2 * (1 - cs) - mid * sn) + 2 * (K1 + K2) * mid * (sn - mid * cs) + mid * mid * mid * sn;
      if (f > 0) { lo = mid; } else { hi = mid; }
    }
    return Math.PI / (0.5 * (lo + hi));
  }

  function solveMuSway(K1, K2) {
    K1 = Math.max(0, Math.min(isFinite(K1) ? K1 : 0, 1e4));
    K2 = Math.max(0, Math.min(isFinite(K2) ? K2 : 0, 1e4));
    if (K1 < 1e-6 && K2 < 1e-6) { return 99.0; }
    var lo = 1e-7, hi = Math.PI - 1e-7;
    for (var it = 0; it < 60; it++) {
      var mid = 0.5 * (lo + hi);
      var f = (36 * K1 * K2 - mid * mid) * Math.sin(mid) + 6 * (K1 + K2) * mid * Math.cos(mid);
      if (f > 0) { lo = mid; } else { hi = mid; }
    }
    return Math.PI / (0.5 * (lo + hi));
  }

  /**
   * 求解两端刚接/铰接/嵌固下变截面或等截面梁对近端柱顶的转动约束 Kz = M / θ (kN·m/rad)
   * 遵循 GB 51022-2015 附录 A.0.2 ~ A.0.3 与 GB 50017 附录 E：
   *   - farPinned=true（远端铰接或连摇摆柱）：取全跨 s，θ = ∫_0^s (1 - x/s)^2 / (EI(x)) dx （等截面 3EI/s）
   *   - farFixed=true（远端嵌固支座）：取全跨 s，按柔度矩阵消去远端转角得 Kz = f22 / (f11*f22 - f12^2) （等截面 4EI/s）
   *   - isSway=false（无侧移框架，远端刚接）：对称受弯（等弯矩），θ = ∫_0^s (1 - x/s) / (EI(x)) dx （等截面 2EI/s）
   *   - isSway=true（有侧移框架，远端刚接）：反弯点在跨中，取半跨 s/2，θ = ∫_0^(s/2) (1 - 2x/s)^2 / (EI(x)) dx （等截面 6EI/s）
   * 若近端为小端或大端，自动按 actualAtNearEnd（t=0 为近端）积分
   */
  function computeTaperedRafterKz(sec, E, L, farPinned, nearIsEndB, farFixed, isSway) {
    var s = Math.max(0.1, Number(L) || 1.0);
    var Em = Math.max(1.0, Number(E) || 2.06e8);
    var sway = (isSway !== false);
    var N = 24;
    var i, w, u, tSec, sc, Ii, invI;
    if (farPinned) {
      var sumP = 0;
      for (i = 0; i <= N; i++) {
        w = (i === 0 || i === N) ? 1 : (i % 2 === 1 ? 4 : 2);
        u = i / N;
        tSec = nearIsEndB ? (1.0 - u) : u;
        sc = sectionAtT(sec, tSec);
        Ii = sectionInertia3D(sc).Iz;
        sumP += w * (1 - u) * (1 - u) / Math.max(Ii, 1e-12);
      }
      var thetaP = (s / (3 * N * Em)) * sumP;
      return thetaP > 1e-18 ? (1.0 / thetaP) : 0;
    }
    if (farFixed) {
      var f11 = 0, f12 = 0, f22 = 0;
      for (i = 0; i <= N; i++) {
        w = (i === 0 || i === N) ? 1 : (i % 2 === 1 ? 4 : 2);
        u = i / N;
        tSec = nearIsEndB ? (1.0 - u) : u;
        sc = sectionAtT(sec, tSec);
        Ii = sectionInertia3D(sc).Iz;
        invI = 1.0 / Math.max(Ii, 1e-12);
        f11 += w * (1 - u) * (1 - u) * invI;
        f12 += w * u * (1 - u) * invI;
        f22 += w * u * u * invI;
      }
      var hF = s / (3 * N * Em);
      f11 *= hF; f12 *= hF; f22 *= hF;
      var det = f11 * f22 - f12 * f12;
      if (det > 1e-36 && f22 > 0) {
        return f22 / det;
      }
      return f11 > 1e-18 ? (1.0 / f11) : 0;
    }
    if (!sway) {
      var sumNS = 0;
      for (i = 0; i <= N; i++) {
        w = (i === 0 || i === N) ? 1 : (i % 2 === 1 ? 4 : 2);
        u = i / N;
        tSec = nearIsEndB ? (1.0 - u) : u;
        sc = sectionAtT(sec, tSec);
        Ii = sectionInertia3D(sc).Iz;
        sumNS += w * (1 - u) / Math.max(Ii, 1e-12);
      }
      var thetaNS = (s / (3 * N * Em)) * sumNS;
      return thetaNS > 1e-18 ? (1.0 / thetaNS) : 0;
    }
    var spanInt = 0.5 * s;
    var sum = 0;
    for (i = 0; i <= N; i++) {
      w = (i === 0 || i === N) ? 1 : (i % 2 === 1 ? 4 : 2);
      u = i / N; // 0 = 近端, 1 = 跨中
      tSec = 0.5 * u;
      if (nearIsEndB) { tSec = 1.0 - tSec; }
      sc = sectionAtT(sec, tSec);
      Ii = sectionInertia3D(sc).Iz;
      sum += w * (1 - u) * (1 - u) / Math.max(Ii, 1e-12);
    }
    var theta = (spanInt / (3 * N * Em)) * sum;
    return theta > 1e-18 ? (1.0 / theta) : 0;
  }

  /**
   * 计算多段共线连续斜梁（如 PKPM 2~3 段变-等-变斜梁）对近端柱顶的复合转动约束 Kz = M / θ (kN·m/rad)
   * chain: [{ sec, E, L, nearIsEndB }] 按近端 → 远端顺序排列
   */
  function computeCompositeRafterKz(chain, farPinned, farFixed, isSway) {
    if (!Array.isArray(chain) || !chain.length) { return 0; }
    if (chain.length === 1) {
      var s0 = chain[0];
      return computeTaperedRafterKz(s0.sec, s0.E, s0.L, farPinned, s0.nearIsEndB, farFixed, isSway);
    }
    var sway = (isSway !== false);
    var totalS = 0;
    for (var ci = 0; ci < chain.length; ci++) { totalS += Math.max(0.05, Number(chain[ci].L) || 0.05); }
    if (!(totalS > 1e-6)) { return 0; }
    var useHalf = !farPinned && !farFixed && sway;
    var spanInt = useHalf ? (0.5 * totalS) : totalS;
    var Nseg = 12;
    var f11 = 0, f12 = 0, f22 = 0, thetaNS = 0, thetaHalf = 0;
    var sStart = 0;
    for (var k = 0; k < chain.length; k++) {
      var seg = chain[k];
      var Ls = Math.max(0.05, Number(seg.L) || 0.05);
      var Em = Math.max(1.0, Number(seg.E) || 2.06e8);
      var sEnd = sStart + Ls;
      var segIntEnd = useHalf ? Math.min(sEnd, spanInt) : sEnd;
      if (segIntEnd > sStart + 1e-9) {
        var subL = segIntEnd - sStart;
        var hStep = subL / (3 * Nseg);
        for (var i = 0; i <= Nseg; i++) {
          var w = (i === 0 || i === Nseg) ? 1 : (i % 2 === 1 ? 4 : 2);
          var tSub = i / Nseg;
          var sPos = sStart + subL * tSub;
          var tLocal = (sPos - sStart) / Ls;
          var tSec = seg.nearIsEndB ? (1.0 - tLocal) : tLocal;
          var sc = sectionAtT(seg.sec, tSec);
          var Ii = sectionInertia3D(sc).Iz;
          var invEI = 1.0 / Math.max(Em * Ii, 1e-12);
          var u = sPos / totalS;
          if (farPinned) {
            f11 += w * hStep * (1 - u) * (1 - u) * invEI;
          } else if (farFixed) {
            f11 += w * hStep * (1 - u) * (1 - u) * invEI;
            f12 += w * hStep * u * (1 - u) * invEI;
            f22 += w * hStep * u * u * invEI;
          } else if (!sway) {
            thetaNS += w * hStep * (1 - u) * invEI;
          } else {
            var uH = sPos / spanInt;
            thetaHalf += w * hStep * (1 - uH) * (1 - uH) * invEI;
          }
        }
      }
      sStart = sEnd;
      if (useHalf && sStart >= spanInt - 1e-9) { break; }
    }
    if (farPinned) { return f11 > 1e-18 ? (1.0 / f11) : 0; }
    if (farFixed) {
      var det = f11 * f22 - f12 * f12;
      if (det > 1e-36 && f22 > 0) { return f22 / det; }
      return f11 > 1e-18 ? (1.0 / f11) : 0;
    }
    if (!sway) { return thetaNS > 1e-18 ? (1.0 / thetaNS) : 0; }
    return thetaHalf > 1e-18 ? (1.0 / thetaHalf) : 0;
  }

  /**
   * GB 51022-2015 附录 A.0.1 ~ A.0.6 单柱局部法精确求解（变截面 12 段离散 2-DOF 特征值法）
   * 参数：
   *   H: 柱高 (m)
   *   E: 弹性模量 (kN/m^2)
   *   sec: 截面（可含 hEnd/bEnd）
   *   bigAtTop: 不传则按 sec 的 t=0 为柱底、t=1 为柱顶；若传入 sec 已按柱底->柱顶对齐则自动处理
   *   KzTop: 柱顶转动约束 (kN·m/rad)
   *   KzBot: 柱底转动约束 (kN·m/rad)；botFixed=true 时视作无穷大刚接
   *   isSway: 是否有侧移（默认 true，门刚为有侧移）
   *   botFixed: 柱底是否刚接
   * 返回：{ muX, muXMin, Pcr, ic1, Imax, Imin, rTop, rBot }
   */
  function solveGB51022AColumn(H, E, sec, KzTop, KzBot, isSway, botFixed, secFlipped) {
    var Lm = Math.max(0.1, Number(H) || 6.0);
    var Em = Math.max(1.0, Number(E) || 2.06e8);
    var tp = computeTaperedProps(sec);
    var Imax = Math.max(tp.IzMax, 1e-12);
    var Imin = Math.max(tp.IzMin, 1e-12);
    var ic1 = Em * Imax / Lm;
    var kTop = Math.max(0, Number(KzTop) || 0);
    var kBot = Math.max(0, Number(KzBot) || 0);
    var sway = (isSway !== false);

    // 退化判断：有侧移且两端均无抗转约束 -> 机构
    if (sway && !botFixed && kTop < 1e-9 && kBot < 1e-9) {
      return { muX: 2.0, muXMin: 2.0 * Math.sqrt(Imin / Imax), Pcr: 0, ic1: ic1, Imax: Imax, Imin: Imin, rTop: 0, rBot: 0, mech: true };
    }

    var nSeg = tp.tapered ? 12 : 6;
    var nn = nSeg + 1;
    var ndof = nn * 2; // [v_0, th_0, v_1, th_1, ...]
    var fix = new Uint8Array(ndof);
    fix[0] = 1; // 柱底侧移约束
    if (botFixed) { fix[1] = 1; }
    if (!sway) { fix[(nn - 1) * 2] = 1; } // 无侧移柱顶侧移约束
    var free = [], d2f = new Int32Array(ndof);
    d2f.fill(-1);
    for (var d = 0; d < ndof; d++) { if (!fix[d]) { d2f[d] = free.length; free.push(d); } }
    var nf = free.length;
    if (nf < 1) {
      return { muX: 0.5, muXMin: 0.5, Pcr: Infinity, ic1: ic1, Imax: Imax, Imin: Imin, rTop: kTop / ic1, rBot: kBot / ic1, mech: false };
    }

    function zMat(n) { var M = new Array(n); for (var r = 0; r < n; r++) { M[r] = new Float64Array(n); } return M; }
    var Ke = zMat(nf), Kg = zMat(nf);
    var le = Lm / nSeg;
    for (var k = 0; k < nSeg; k++) {
      var tm = (k + 0.5) / nSeg;
      var tSec = secFlipped ? (1.0 - tm) : tm;
      var Ii = Math.max(sectionInertia3D(sectionAtT(sec, tSec)).Iz, 1e-12);
      var ei = Em * Ii;
      var a = 12 * ei / (le * le * le), b = 6 * ei / (le * le);
      var c1 = 4 * ei / le, c2 = 2 * ei / le;
      var ke = [
        [a, b, -a, b], [b, c1, -b, c2],
        [-a, -b, a, -b], [b, c2, -b, c1]
      ];
      var g = 1.0 / (30 * le);
      var kg = [
        [36 * g, 3 * le * g, -36 * g, 3 * le * g],
        [3 * le * g, 4 * le * le * g, -3 * le * g, -le * le * g],
        [-36 * g, -3 * le * g, 36 * g, -3 * le * g],
        [3 * le * g, -le * le * g, -3 * le * g, 4 * le * le * g]
      ];
      var map = [d2f[k * 2], d2f[k * 2 + 1], d2f[(k + 1) * 2], d2f[(k + 1) * 2 + 1]];
      for (var r = 0; r < 4; r++) {
        var mr = map[r]; if (mr < 0) { continue; }
        for (var c = 0; c < 4; c++) {
          var mc = map[c]; if (mc < 0) { continue; }
          Ke[mr][mc] += ke[r][c];
          Kg[mr][mc] += kg[r][c];
        }
      }
    }
    var thTopF = d2f[(nn - 1) * 2 + 1];
    if (thTopF >= 0 && kTop > 0) { Ke[thTopF][thTopF] += kTop; }
    var thBotF = d2f[1];
    if (thBotF >= 0 && !botFixed && kBot > 0) { Ke[thBotF][thBotF] += kBot; }

    // 稠密 LU 分解
    var LU = zMat(nf), piv = new Int32Array(nf);
    for (var i = 0; i < nf; i++) { piv[i] = i; LU[i].set(Ke[i]); }
    for (var k2 = 0; k2 < nf; k2++) {
      var pMax = k2, vMax = Math.abs(LU[k2][k2]);
      for (var r2 = k2 + 1; r2 < nf; r2++) {
        var av = Math.abs(LU[r2][k2]);
        if (av > vMax) { vMax = av; pMax = r2; }
      }
      if (vMax < 1e-18) {
        return { muX: 2.0, muXMin: 2.0 * Math.sqrt(Imin / Imax), Pcr: 0, ic1: ic1, Imax: Imax, Imin: Imin, rTop: kTop / ic1, rBot: kBot / ic1, mech: true };
      }
      if (pMax !== k2) {
        var tmp = LU[k2]; LU[k2] = LU[pMax]; LU[pMax] = tmp;
        var tpv = piv[k2]; piv[k2] = piv[pMax]; piv[pMax] = tpv;
      }
      var dv = LU[k2][k2];
      for (var r3 = k2 + 1; r3 < nf; r3++) {
        var fac = LU[r3][k2] / dv;
        LU[r3][k2] = fac;
        for (var c3 = k2 + 1; c3 < nf; c3++) { LU[r3][c3] -= fac * LU[k2][c3]; }
      }
    }
    function solveKeCol(rhs) {
      var x = new Float64Array(nf);
      for (var i2 = 0; i2 < nf; i2++) { x[i2] = rhs[piv[i2]]; }
      for (var i3 = 1; i3 < nf; i3++) {
        var s3 = x[i3], row3 = LU[i3];
        for (var j3 = 0; j3 < i3; j3++) { s3 -= row3[j3] * x[j3]; }
        x[i3] = s3;
      }
      for (var i4 = nf - 1; i4 >= 0; i4--) {
        var s4 = x[i4], row4 = LU[i4];
        for (var j4 = i4 + 1; j4 < nf; j4++) { s4 -= row4[j4] * x[j4]; }
        x[i4] = s4 / row4[i4];
      }
      return x;
    }

    var v = new Float64Array(nf);
    for (var vi = 0; vi < nf; vi++) { v[vi] = 1.0 + 0.17 * Math.sin(vi * 1.9 + 0.4); }
    var eig = 0, prevEig = -1, kgv = new Float64Array(nf);
    for (var it = 0; it < 100; it++) {
      for (var r4 = 0; r4 < nf; r4++) {
        var acc = 0, rKg = Kg[r4];
        for (var c4 = 0; c4 < nf; c4++) { acc += rKg[c4] * v[c4]; }
        kgv[r4] = acc;
      }
      var y = solveKeCol(kgv);
      var numR = 0, denR = 0, nrm = 0;
      for (var j5 = 0; j5 < nf; j5++) { numR += v[j5] * y[j5]; denR += v[j5] * v[j5]; nrm += y[j5] * y[j5]; }
      nrm = Math.sqrt(nrm) || 1;
      for (var j6 = 0; j6 < nf; j6++) { v[j6] = y[j6] / nrm; }
      var nextEig = denR > 1e-30 ? (numR / denR) : 0;
      if (it > 6 && Math.abs(nextEig - prevEig) <= 1e-7 * Math.max(1e-12, Math.abs(nextEig))) {
        eig = nextEig;
        break;
      }
      eig = nextEig;
      prevEig = nextEig;
    }
    if (!(eig > 1e-15) || !isFinite(eig)) {
      return { muX: 2.0, muXMin: 2.0, Pcr: 0, ic1: ic1, Imax: Imax, Imin: Imin, rTop: kTop / ic1, rBot: kBot / ic1, mech: true };
    }
    var Pcr = 1.0 / eig;
    var muX = Math.sqrt((Math.PI * Math.PI * Em * Imax) / Math.max(Pcr * Lm * Lm, 1e-9));
    var muXMin = Math.sqrt((Math.PI * Math.PI * Em * Imin) / Math.max(Pcr * Lm * Lm, 1e-9));
    return {
      muX: clamp(muX, 0.5, 10.0),
      muXMin: clamp(muXMin, 0.35, 10.0),
      Pcr: Pcr,
      ic1: ic1,
      Imax: Imax,
      Imin: Imin,
      rTop: kTop / ic1,
      rBot: botFixed ? Infinity : (kBot / ic1),
      mech: false
    };
  }

  /**
   * GB 51022-2015 附录 A.0.5 二阶柱/三阶柱（带吊车阶形柱）精确特征值求解
   * segments: 按柱底 → 柱顶顺序排列的柱段数组 [{ id, L, E, sec, flipped, N }]
   *   - 各段可使用不同截面（含变截面 hEnd/bEnd）、不同长度及不同设计轴压力 N（压+）
   *   - 当仅 1 段时与 solveGB51022AColumn 完全等价
   * 返回：{ ok, lambdaCr, byId:{ [id]:{ muX, muXMin, l0x, Pcr, ic1, Imax, Imin } }, mech }
   */
  function solveGB51022ASteppedColumn(segments, KzTop, KzBot, isSway, botFixed) {
    if (!Array.isArray(segments) || !segments.length) {
      return { ok: false, mech: true, byId: {}, byIndex: [] };
    }
    var kTop = Math.max(0, Number(KzTop) || 0);
    var kBot = Math.max(0, Number(KzBot) || 0);
    var sway = (isSway !== false);
    if (sway && !botFixed && kTop < 1e-9 && kBot < 1e-9) {
      return {
        ok: false, mech: true, lambdaCr: 0, byId: {},
        byIndex: segments.map(function (s) {
          var tp = computeTaperedProps(s.sec);
          return { id: s.id, muX: 2.0, muXMin: 2.0 * Math.sqrt(tp.IzMin / Math.max(tp.IzMax, 1e-12)), l0x: 2.0 * s.L, Pcr: 0, Imax: tp.IzMax, Imin: tp.IzMin };
        })
      };
    }

    // 检查是否存在有效轴压比（若全部未传或为 0，则按等轴压 1.0 处理）
    var hasPosN = segments.some(function (s) { return Number(s.N) > 1e-6; });
    var subElems = [];
    var nodeCount = 1;
    var segMeta = [];
    for (var si = 0; si < segments.length; si++) {
      var sg = segments[si];
      var Lm = Math.max(0.1, Number(sg.L) || 1.0);
      var Em = Math.max(1.0, Number(sg.E) || 2.06e8);
      var tp = computeTaperedProps(sg.sec);
      var Nuse = hasPosN ? Math.max(0, Number(sg.N) || 0) : 1.0;
      var nSub = tp.tapered ? 8 : 4;
      var le = Lm / nSub;
      var flipped = !!sg.flipped;
      for (var k = 0; k < nSub; k++) {
        var tm = (k + 0.5) / nSub;
        var tSec = flipped ? (1.0 - tm) : tm;
        var Ii = Math.max(sectionInertia3D(sectionAtT(sg.sec, tSec)).Iz, 1e-12);
        subElems.push({ a: nodeCount - 1, b: nodeCount, le: le, ei: Em * Ii, N: Nuse });
        nodeCount++;
      }
      segMeta.push({
        id: sg.id, L: Lm, E: Em, N: Nuse,
        Imax: Math.max(tp.IzMax, 1e-12), Imin: Math.max(tp.IzMin, 1e-12),
        ic1: Em * Math.max(tp.IzMax, 1e-12) / Lm
      });
    }

    var ndof = nodeCount * 2;
    var fix = new Uint8Array(ndof);
    fix[0] = 1; // 柱底侧移约束
    if (botFixed) { fix[1] = 1; }
    if (!sway) { fix[(nodeCount - 1) * 2] = 1; }
    var free = [], d2f = new Int32Array(ndof);
    d2f.fill(-1);
    for (var d = 0; d < ndof; d++) { if (!fix[d]) { d2f[d] = free.length; free.push(d); } }
    var nf = free.length;
    if (nf < 1) {
      return { ok: true, mech: false, lambdaCr: Infinity, byId: {}, byIndex: [] };
    }

    function zMat(n) { var M = new Array(n); for (var r = 0; r < n; r++) { M[r] = new Float64Array(n); } return M; }
    var Ke = zMat(nf), Kg = zMat(nf);
    for (var eiIdx = 0; eiIdx < subElems.length; eiIdx++) {
      var el = subElems[eiIdx];
      var le2 = el.le, ei2 = el.ei;
      var a = 12 * ei2 / (le2 * le2 * le2), b = 6 * ei2 / (le2 * le2);
      var c1 = 4 * ei2 / le2, c2 = 2 * ei2 / le2;
      var ke = [[a, b, -a, b], [b, c1, -b, c2], [-a, -b, a, -b], [b, c2, -b, c1]];
      var g = el.N / (30 * le2);
      var kg = [
        [36 * g, 3 * le2 * g, -36 * g, 3 * le2 * g],
        [3 * le2 * g, 4 * le2 * le2 * g, -3 * le2 * g, -le2 * le2 * g],
        [-36 * g, -3 * le2 * g, 36 * g, -3 * le2 * g],
        [3 * le2 * g, -le2 * le2 * g, -3 * le2 * g, 4 * le2 * le2 * g]
      ];
      var map = [d2f[el.a * 2], d2f[el.a * 2 + 1], d2f[el.b * 2], d2f[el.b * 2 + 1]];
      for (var r = 0; r < 4; r++) {
        var mr = map[r]; if (mr < 0) { continue; }
        for (var c = 0; c < 4; c++) {
          var mc = map[c]; if (mc < 0) { continue; }
          Ke[mr][mc] += ke[r][c];
          if (el.N !== 0) { Kg[mr][mc] += kg[r][c]; }
        }
      }
    }
    var thTopF = d2f[(nodeCount - 1) * 2 + 1];
    if (thTopF >= 0 && kTop > 0) { Ke[thTopF][thTopF] += kTop; }
    var thBotF = d2f[1];
    if (thBotF >= 0 && !botFixed && kBot > 0) { Ke[thBotF][thBotF] += kBot; }

    var LU = zMat(nf), piv = new Int32Array(nf);
    for (var i = 0; i < nf; i++) { piv[i] = i; LU[i].set(Ke[i]); }
    for (var k2 = 0; k2 < nf; k2++) {
      var pMax = k2, vMax = Math.abs(LU[k2][k2]);
      for (var r2 = k2 + 1; r2 < nf; r2++) {
        var av = Math.abs(LU[r2][k2]);
        if (av > vMax) { vMax = av; pMax = r2; }
      }
      if (vMax < 1e-18) { return { ok: false, mech: true, lambdaCr: 0, byId: {}, byIndex: [] }; }
      if (pMax !== k2) {
        var tmp = LU[k2]; LU[k2] = LU[pMax]; LU[pMax] = tmp;
        var tpv = piv[k2]; piv[k2] = piv[pMax]; piv[pMax] = tpv;
      }
      var dv = LU[k2][k2];
      for (var r3 = k2 + 1; r3 < nf; r3++) {
        var fac = LU[r3][k2] / dv;
        LU[r3][k2] = fac;
        for (var c3 = k2 + 1; c3 < nf; c3++) { LU[r3][c3] -= fac * LU[k2][c3]; }
      }
    }
    function solveKeStep(rhs) {
      var x = new Float64Array(nf);
      for (var i2 = 0; i2 < nf; i2++) { x[i2] = rhs[piv[i2]]; }
      for (var i3 = 1; i3 < nf; i3++) {
        var s3 = x[i3], row3 = LU[i3];
        for (var j3 = 0; j3 < i3; j3++) { s3 -= row3[j3] * x[j3]; }
        x[i3] = s3;
      }
      for (var i4 = nf - 1; i4 >= 0; i4--) {
        var s4 = x[i4], row4 = LU[i4];
        for (var j4 = i4 + 1; j4 < nf; j4++) { s4 -= row4[j4] * x[j4]; }
        x[i4] = s4 / row4[i4];
      }
      return x;
    }

    var v = new Float64Array(nf);
    for (var vi = 0; vi < nf; vi++) { v[vi] = 1.0 + 0.17 * Math.sin(vi * 1.9 + 0.4); }
    var eig = 0, prevEig = -1, kgv = new Float64Array(nf);
    for (var it = 0; it < 120; it++) {
      for (var r4 = 0; r4 < nf; r4++) {
        var acc = 0, rKg = Kg[r4];
        for (var c4 = 0; c4 < nf; c4++) { acc += rKg[c4] * v[c4]; }
        kgv[r4] = acc;
      }
      var y = solveKeStep(kgv);
      var numR = 0, denR = 0, nrm = 0;
      for (var j5 = 0; j5 < nf; j5++) { numR += v[j5] * y[j5]; denR += v[j5] * v[j5]; nrm += y[j5] * y[j5]; }
      nrm = Math.sqrt(nrm) || 1;
      for (var j6 = 0; j6 < nf; j6++) { v[j6] = y[j6] / nrm; }
      var nextEig = denR > 1e-30 ? (numR / denR) : 0;
      if (it > 6 && Math.abs(nextEig - prevEig) <= 1e-7 * Math.max(1e-12, Math.abs(nextEig))) {
        eig = nextEig;
        break;
      }
      eig = nextEig;
      prevEig = nextEig;
    }
    if (!(eig > 1e-15) || !isFinite(eig)) {
      return { ok: false, mech: true, lambdaCr: 0, byId: {}, byIndex: [] };
    }
    var lambdaCr = 1.0 / eig;
    var byId = {}, byIndex = [];
    for (var sm = 0; sm < segMeta.length; sm++) {
      var mt = segMeta[sm];
      var Pcr = mt.N > 1e-6 ? (lambdaCr * mt.N) : Infinity;
      var muX = isFinite(Pcr) ? clamp(Math.sqrt((Math.PI * Math.PI * mt.E * mt.Imax) / Math.max(Pcr * mt.L * mt.L, 1e-9)), 0.5, 10.0) : 1.0;
      var muXMin = isFinite(Pcr) ? clamp(Math.sqrt((Math.PI * Math.PI * mt.E * mt.Imin) / Math.max(Pcr * mt.L * mt.L, 1e-9)), 0.35, 10.0) : 1.0;
      var rec = { id: mt.id, L: mt.L, N: mt.N, muX: muX, muXMin: muXMin, l0x: muX * mt.L, Pcr: Pcr, ic1: mt.ic1, Imax: mt.Imax, Imin: mt.Imin };
      byIndex.push(rec);
      if (mt.id != null) { byId[mt.id] = rec; }
    }
    return {
      ok: true, mech: false, lambdaCr: lambdaCr,
      stepCount: segMeta.length, hasAxialRatio: hasPosN,
      byId: byId, byIndex: byIndex
    };
  }

  function isPlanar2DModel(ctx) {
    if (!ctx || !ctx.model || !Array.isArray(ctx.model.nodes)) { return true; }
    var yMin = Infinity, yMax = -Infinity;
    for (var i = 0; i < ctx.model.nodes.length; i++) {
      var n = ctx.model.nodes[i];
      if (n && isFinite(n.z) && isFinite(n.y)) {
        var yy = Number(n.y);
        if (yy < yMin) { yMin = yy; }
        if (yy > yMax) { yMax = yy; }
      }
    }
    return !(isFinite(yMin) && isFinite(yMax) && (yMax - yMin) > 0.35);
  }

  function isMemberBothEndsPinned(om, memReleases) {
    var rels = getMemberEndReleases(om, memReleases);
    return rels.rA && rels.rB;
  }

  /**
   * GB 51022-2015 附录 A.0.6 摇摆柱影响放大系数 η
   * 公式：η = sqrt(1 + Σ(Nj / hj) / Σ(Nf / hf))
   *   - Nj, hj: 摇摆柱（两端铰接或底铰支座+顶释放）轴压力设计值与柱全高（合并分段柱链避免重复计入）
   *   - Nf, hf: 刚架抗侧柱轴压力设计值与柱全高
   * 若模型中无摇摆柱或缺乏轴力上下文，返回 eta = 1.0
   */
  function computeRockerAmplificationA06(ctx, axialMap, is3D, memReleases) {
    if (!ctx || !ctx.model || !Array.isArray(ctx.model.members) || is3D) {
      return { eta: 1.0, rockerCount: 0, qFrame: 0, qRocker: 0, note: "" };
    }
    var members = ctx.model.members;
    var qFrame = 0, qRocker = 0, rockerCount = 0;
    var hasAnyN = false;
    var nFrameCnt = 0;
    var seenChains = {};
    for (var i = 0; i < members.length; i++) {
      var om = members[i];
      var info = ctx.memInfo && ctx.memInfo[om.id];
      if (!info || info.kind !== "col") { continue; }
      var topo = searchUnbracedLengths(om, ctx);
      var chainIds = (topo && topo.x && topo.x.chainIds && topo.x.chainIds.length) ? topo.x.chainIds : [om.id];
      var chainKey = chainIds.slice().sort().join("|");
      if (seenChains[chainKey]) { continue; }
      seenChains[chainKey] = true;

      var H = Math.max(0.1, (topo && topo.x && topo.x.Lu) || info.vec.L);
      // 沿连续柱链按长度加权平均轴压力 N_eq = Σ(N_k * L_k) / H，等轴力时严格等于 N/H，分段不重复累加
      var sumNL = 0;
      for (var ci = 0; ci < chainIds.length; ci++) {
        var cid = chainIds[ci];
        var cInfo = ctx.memInfo && ctx.memInfo[cid];
        var cL = cInfo ? cInfo.vec.L : H;
        var Nseg = (axialMap && axialMap[cid] != null) ? Math.max(0, Number(axialMap[cid])) : 0;
        if (Nseg > 1e-6) { hasAnyN = true; }
        sumNL += Nseg * cL;
      }
      var qCol = sumNL / (H * H);
      var isRocker = (chainIds.length === 1 && isMemberBothEndsPinned(om, memReleases)) ||
                     isColumnChainRocker(topo && topo.x, ctx, memReleases, false);
      if (isRocker) {
        rockerCount++;
        qRocker += qCol;
      } else {
        nFrameCnt++;
        qFrame += qCol;
      }
    }
    if (rockerCount === 0 || !hasAnyN || qFrame <= 1e-6) {
      return { eta: 1.0, rockerCount: rockerCount, qFrame: qFrame, qRocker: qRocker, note: "" };
    }
    var eta = Math.sqrt(1.0 + qRocker / qFrame);
    return {
      eta: clamp(eta, 1.0, 4.0),
      rockerCount: rockerCount,
      frameCount: nFrameCnt,
      qFrame: qFrame,
      qRocker: qRocker,
      note: "A.0.6 摇摆柱修正 η=" + eta.toFixed(3) + "（含" + rockerCount + "根摇摆柱，ΣNj/hj=" + qRocker.toFixed(1) + ", ΣNf/hf=" + qFrame.toFixed(1) + "）"
    };
  }

  /**
   * 兼容旧接口 solveMuGB51022Table（内部已升级为 GB 51022 附录 A.0.1~A.0.6 精确变截面单柱特征值法）
   * 参数：K1, K2 为 GB 50017 等效梁柱线刚度比 (有侧移 Kz=6*K*EI_max/H，无侧移 Kz=2*K*EI_max/H), gamma 为楔率 (h_max-h_min)/h_min
   */
  function solveMuGB51022Table(K1, K2, gamma, isSway) {
    var g = clamp(Number(gamma) || 0, 0, 4.0);
    var swayFlag = (isSway !== false);
    if (g < 1e-4) {
      return swayFlag ? solveMuSway(K1, K2) : solveMuNonSway(K1, K2);
    }
    // 构造等效楔形 I 截面（小端在底，大端在顶）与转动约束 Kz
    var h0 = 0.40, h1 = h0 * (1 + g);
    var secTmp = { type: "I", h: h0, hEnd: h1, b: 0.22, tw: 0.008, tf: 0.012 };
    var tp = computeTaperedProps(secTmp);
    var ic1 = 2.06e8 * tp.IzMax / 6.0;
    var k1Num = Math.max(0, Number(K1) || 0), k2Num = Math.max(0, Number(K2) || 0);
    var botFixed = k2Num >= 1e3;
    var kFac = swayFlag ? 6.0 : 2.0;
    var res = solveGB51022AColumn(6.0, 2.06e8, secTmp, kFac * k1Num * ic1, botFixed ? 0 : kFac * k2Num * ic1, swayFlag, botFixed, false);
    return res.muX;
  }

  /**
   * 内部共享 2D 平面（X-Z）弹性刚度 + 几何刚度组装器（变截面自动 12 段离散）
   */
  function assemble2DFrameSystem(model, memMat, memSec, memReleases, axialMap, needKg) {
    if (!model || !Array.isArray(model.nodes) || !Array.isArray(model.members) || !model.members.length) {
      return { ok: false, reason: "empty model" };
    }
    var nMap = {};
    var nodeIdx = {};
    var allPts = [];
    model.nodes.forEach(function (n) {
      nMap[n.id] = n;
      var z = isFinite(n.z) ? Number(n.z) : (isFinite(n.y) ? Number(n.y) : 0);
      nodeIdx[n.id] = allPts.length;
      allPts.push([Number(n.x) || 0, z]);
    });
    function addInternalPt(x, z) {
      allPts.push([x, z]);
      return allPts.length - 1;
    }

    var subElems = [];
    var memInfoMap = {};
    model.members.forEach(function (m) {
      var nA = nMap[m.a], nB = nMap[m.b];
      if (!nA || !nB) { return; }
      var zA = isFinite(nA.z) ? Number(nA.z) : (isFinite(nA.y) ? Number(nA.y) : 0);
      var zB = isFinite(nB.z) ? Number(nB.z) : (isFinite(nB.y) ? Number(nB.y) : 0);
      var dx = nB.x - nA.x, dz = zB - zA, Lm = Math.hypot(dx, dz);
      if (!(Lm > 1e-6)) { return; }
      var sec = (memSec && memSec[m.id]) || { type: "I", h: 0.4, b: 0.2, tw: 0.01, tf: 0.015 };
      var mat = (memMat && memMat[m.id]) || { E: 2.06e8, nu: 0.30 };
      var E = Number(mat.E) || 2.06e8;
      var tp = computeTaperedProps(sec);
      memInfoMap[m.id] = { m: m, L: Lm, E: E, taper: tp, dz: dz, dx: dx, zA: zA, zB: zB };
      var nSeg = tp.tapered ? 12 : 4;
      var rels = getMemberEndReleases(m, memReleases);
      var rA = rels.rA;
      var rB = rels.rB;
      // 仅端点共享模型节点 ID，内部分段节点独立分配，避免交叉 X 撑在中点被误焊在一起
      var pts = [];
      for (var s = 0; s <= nSeg; s++) {
        if (s === 0) {
          pts.push(nodeIdx[m.a]);
        } else if (s === nSeg) {
          pts.push(nodeIdx[m.b]);
        } else {
          var t = s / nSeg;
          pts.push(addInternalPt(nA.x + dx * t, zA + dz * t));
        }
      }
      var Nval = axialMap && axialMap[m.id] != null ? Number(axialMap[m.id]) : 0; // 压+ 拉-
      for (var k = 0; k < nSeg; k++) {
        var tm = (k + 0.5) / nSeg;
        var sc = sectionAtT(sec, tm);
        var Ii = sectionInertia3D(sc).Iz;
        var Ai = sectionArea(sc);
        subElems.push({
          mid: m.id, a: pts[k], b: pts[k + 1],
          E: E, A: Math.max(Ai, 1e-6), I: Math.max(Ii, 1e-9),
          Ncomp: Nval,
          relA: (k === 0) && rA, relB: (k === nSeg - 1) && rB
        });
      }
    });

    var isModel3D = model.nodes.some(function (n) { return n && isFinite(n.z); });
    var ndof = allPts.length * 3;
    var fix = new Uint8Array(ndof);
    model.nodes.forEach(function (n) {
      var ai = nodeIdx[n.id];
      var bc = n.bc || {};
      if (bc.ux) { fix[ai * 3] = 1; }
      if (isModel3D ? bc.uz : (bc.uz || bc.uy)) { fix[ai * 3 + 1] = 1; }
      if (isModel3D ? bc.ry : (bc.ry || bc.rz)) { fix[ai * 3 + 2] = 1; }
    });
    var free = [], dofToF = new Int32Array(ndof);
    dofToF.fill(-1);
    for (var d = 0; d < ndof; d++) {
      if (!fix[d]) { dofToF[d] = free.length; free.push(d); }
    }
    var nf = free.length;
    if (nf < 1 || nf > 600) {
      return { ok: false, reason: nf < 1 ? "no free dofs" : "model too large for dense matrix" };
    }

    function zerosM(n) {
      var M = new Array(n);
      for (var r = 0; r < n; r++) { M[r] = new Float64Array(n); }
      return M;
    }
    var Ke = zerosM(nf);
    var Kg = needKg ? zerosM(nf) : null;

    // 基于弹性刚度 Ke 构造静力凝聚变换矩阵 Tc，同步凝聚 Ke = Tc^T Ke Tc 与 Kg = Tc^T Kg Tc
    function condensePairElastic(kl, kgl, rA, rB) {
      var rIdx = [];
      if (rA) { rIdx.push(2); }
      if (rB) { rIdx.push(5); }
      if (!rIdx.length) { return { kl: kl, kgl: kgl }; }
      var isR = [false, false, false, false, false, false];
      var nr = rIdx.length;
      for (var ri = 0; ri < nr; ri++) { isR[rIdx[ri]] = true; }
      var fIdx = [];
      for (var d = 0; d < 6; d++) { if (!isR[d]) { fIdx.push(d); } }
      var nfLoc = fIdx.length;

      // 构造 Tc (6x6)：保留自由度列为单位阵，释放自由度行由 -Krr^-1 * Krf 决定，释放列置 0
      var Tc = [
        [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]
      ];
      for (var fi = 0; fi < nfLoc; fi++) { Tc[fIdx[fi]][fIdx[fi]] = 1; }

      if (nr === 1) {
        var idx0 = rIdx[0];
        var piv0 = kl[idx0][idx0];
        if (Math.abs(piv0) > 1e-18) {
          for (var c0 = 0; c0 < nfLoc; c0++) {
            var fc0 = fIdx[c0];
            Tc[idx0][fc0] = -kl[idx0][fc0] / piv0;
          }
        }
      } else {
        var r0 = rIdx[0], r1 = rIdx[1];
        var a00 = kl[r0][r0], a01 = kl[r0][r1], a10 = kl[r1][r0], a11 = kl[r1][r1];
        var detR = a00 * a11 - a01 * a10;
        if (Math.abs(detR) > 1e-24) {
          for (var c1 = 0; c1 < nfLoc; c1++) {
            var fc1 = fIdx[c1];
            var b0 = -kl[r0][fc1], b1 = -kl[r1][fc1];
            Tc[r0][fc1] = (a11 * b0 - a01 * b1) / detR;
            Tc[r1][fc1] = (-a10 * b0 + a00 * b1) / detR;
          }
        }
      }

      function applyCongruence(M) {
        if (!M) { return null; }
        var tmp = [
          [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]
        ];
        for (var i = 0; i < 6; i++) {
          for (var j = 0; j < 6; j++) {
            var s1 = 0;
            for (var k = 0; k < 6; k++) { s1 += M[i][k] * Tc[k][j]; }
            tmp[i][j] = s1;
          }
        }
        var out = [
          [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]
        ];
        for (var i2 = 0; i2 < 6; i2++) {
          for (var j2 = 0; j2 < 6; j2++) {
            var s2 = 0;
            for (var k2 = 0; k2 < 6; k2++) { s2 += Tc[k2][i2] * tmp[k2][j2]; }
            out[i2][j2] = s2;
          }
        }
        return out;
      }

      return { kl: applyCongruence(kl), kgl: applyCongruence(kgl) };
    }

    var anyComp = false;
    subElems.forEach(function (el) {
      var p1 = allPts[el.a], p2 = allPts[el.b];
      var dx = p2[0] - p1[0], dz = p2[1] - p1[1], L = Math.hypot(dx, dz);
      if (!(L > 1e-9)) { return; }
      var c = dx / L, s = dz / L;
      var ea = el.E * el.A / L;
      var a = 12 * el.E * el.I / (L * L * L), b = 6 * el.E * el.I / (L * L);
      var c1 = 4 * el.E * el.I / L, c2 = 2 * el.E * el.I / L;
      var kl = [
        [ea, 0, 0, -ea, 0, 0], [0, a, b, 0, -a, b], [0, b, c1, 0, -b, c2],
        [-ea, 0, 0, ea, 0, 0], [0, -a, -b, 0, a, -b], [0, b, c2, 0, -b, c1]
      ];
      var N = el.Ncomp;
      if (needKg && N > 1e-6) { anyComp = true; }
      var kgl = null;
      if (needKg && N !== 0) {
        var g = N / (30 * L);
        kgl = [
          [0, 0, 0, 0, 0, 0],
          [0, 36 * g, 3 * L * g, 0, -36 * g, 3 * L * g],
          [0, 3 * L * g, 4 * L * L * g, 0, -3 * L * g, -L * L * g],
          [0, 0, 0, 0, 0, 0],
          [0, -36 * g, -3 * L * g, 0, 36 * g, -3 * L * g],
          [0, 3 * L * g, -L * L * g, 0, -3 * L * g, 4 * L * L * g]
        ];
      }
      if (el.relA || el.relB) {
        var cnd = condensePairElastic(kl, kgl, el.relA, el.relB);
        kl = cnd.kl;
        kgl = cnd.kgl;
      }
      var T = [
        [c, s, 0, 0, 0, 0], [-s, c, 0, 0, 0, 0], [0, 0, 1, 0, 0, 0],
        [0, 0, 0, c, s, 0], [0, 0, 0, -s, c, 0], [0, 0, 0, 0, 0, 1]
      ];
      var map = [dofToF[el.a * 3], dofToF[el.a * 3 + 1], dofToF[el.a * 3 + 2],
                 dofToF[el.b * 3], dofToF[el.b * 3 + 1], dofToF[el.b * 3 + 2]];
      for (var r = 0; r < 6; r++) {
        var mr = map[r];
        if (mr < 0) { continue; }
        for (var col = 0; col < 6; col++) {
          var mc = map[col];
          if (mc < 0) { continue; }
          var se = 0, sg = 0;
          for (var p = 0; p < 6; p++) {
            var Tp = T[p][r];
            if (!Tp) { continue; }
            for (var q = 0; q < 6; q++) {
              var Tq = T[q][col];
              if (!Tq) { continue; }
              se += Tp * kl[p][q] * Tq;
              if (kgl) { sg += Tp * kgl[p][q] * Tq; }
            }
          }
          Ke[mr][mc] += se;
          if (kgl) { Kg[mr][mc] += sg; }
        }
      }
    });

    // 释放端孤立自由度（如摇摆柱两端释放后其独立支座转角）无刚度耦合，置单位对角元并清零对应 Kg 行列避免伪屈曲模态
    for (var zd = 0; zd < nf; zd++) {
      if (Math.abs(Ke[zd][zd]) < 1e-18) {
        var rowZero = true;
        for (var zc = 0; zc < nf; zc++) {
          if (zc !== zd && Math.abs(Ke[zd][zc]) > 1e-18) { rowZero = false; break; }
        }
        if (rowZero) {
          Ke[zd][zd] = 1.0;
          if (Kg) {
            for (var zc2 = 0; zc2 < nf; zc2++) { Kg[zd][zc2] = 0; Kg[zc2][zd] = 0; }
          }
        }
      }
    }

    // 稠密 LU 分解 Ke
    var LU = zerosM(nf);
    var piv = new Int32Array(nf);
    for (var i = 0; i < nf; i++) { piv[i] = i; LU[i].set(Ke[i]); }
    for (var k = 0; k < nf; k++) {
      var pMax = k, vMax = Math.abs(LU[k][k]);
      for (var r2 = k + 1; r2 < nf; r2++) {
        var av = Math.abs(LU[r2][k]);
        if (av > vMax) { vMax = av; pMax = r2; }
      }
      if (vMax < 1e-12) { return { ok: false, reason: "singular Ke" }; }
      if (pMax !== k) {
        var tmp = LU[k]; LU[k] = LU[pMax]; LU[pMax] = tmp;
        var tpv = piv[k]; piv[k] = piv[pMax]; piv[pMax] = tpv;
      }
      var dv = LU[k][k];
      for (var r3 = k + 1; r3 < nf; r3++) {
        var fac = LU[r3][k] / dv;
        LU[r3][k] = fac;
        for (var c3 = k + 1; c3 < nf; c3++) { LU[r3][c3] -= fac * LU[k][c3]; }
      }
    }
    function solveKe(rhs) {
      var x = new Float64Array(nf);
      for (var i2 = 0; i2 < nf; i2++) { x[i2] = rhs[piv[i2]]; }
      for (var i3 = 1; i3 < nf; i3++) {
        var s3 = x[i3], row3 = LU[i3];
        for (var j3 = 0; j3 < i3; j3++) { s3 -= row3[j3] * x[j3]; }
        x[i3] = s3;
      }
      for (var i4 = nf - 1; i4 >= 0; i4--) {
        var s4 = x[i4], row4 = LU[i4];
        for (var j4 = i4 + 1; j4 < nf; j4++) { s4 -= row4[j4] * x[j4]; }
        x[i4] = s4 / row4[i4];
      }
      return x;
    }

    return {
      ok: true, nf: nf, Ke: Ke, Kg: Kg, anyComp: anyComp,
      solveKe: solveKe, nodeIdx: nodeIdx, dofToF: dofToF,
      memInfoMap: memInfoMap, nMap: nMap, allPts: allPts
    };
  }

  /**
   * 一阶弹性屈曲特征值法（2D X-Z 平面，Ke·φ = λ·Kg·φ，原生支持变截面分段）
   * 返回 { ok, method:"buckling", lambdaCr, muByMember:{ [mid]:{ muX, muXMin, l0x, N, Pcr, Iref } }, note }
   */
  function solve2DBucklingEffectiveLengths(model, memMat, memSec, memReleases, axialMap, opts) {
    opts = opts || {};
    var sys = assemble2DFrameSystem(model, memMat, memSec, memReleases, axialMap, true);
    if (!sys.ok) { return { ok: false, method: "buckling", reason: sys.reason, muByMember: {} }; }
    if (!sys.anyComp) { return { ok: false, method: "buckling", reason: "no compression members", muByMember: {} }; }

    var nf = sys.nf, Kg = sys.Kg;
    var kgv = new Float64Array(nf);
    function mulA(vec) {
      for (var r4 = 0; r4 < nf; r4++) {
        var acc = 0, rKg = Kg[r4];
        for (var c4 = 0; c4 < nf; c4++) { acc += rKg[c4] * vec[c4]; }
        kgv[r4] = acc;
      }
      return sys.solveKe(kgv);
    }
    function runPowerIter(shift, maxIter) {
      var v = new Float64Array(nf);
      for (var vi = 0; vi < nf; vi++) { v[vi] = 1.0 + 0.13 * Math.sin(vi * 1.7 + 0.5); }
      var eig = 0, prevEig = -1;
      for (var it = 0; it < maxIter; it++) {
        var Av = mulA(v);
        var numR = 0, denR = 0, nrm = 0;
        var y = shift ? new Float64Array(nf) : Av;
        for (var j5 = 0; j5 < nf; j5++) {
          var yj = shift ? (Av[j5] + shift * v[j5]) : Av[j5];
          if (shift) { y[j5] = yj; }
          numR += v[j5] * Av[j5];
          denR += v[j5] * v[j5];
          nrm += yj * yj;
        }
        nrm = Math.sqrt(nrm) || 1;
        for (var j6 = 0; j6 < nf; j6++) { v[j6] = y[j6] / nrm; }
        var nextEig = denR > 1e-30 ? (numR / denR) : 0;
        if (it > 8 && Math.abs(nextEig - prevEig) <= 1e-6 * Math.max(1e-12, Math.abs(nextEig))) {
          eig = nextEig;
          break;
        }
        eig = nextEig;
        prevEig = nextEig;
      }
      return eig;
    }

    // 反幂法求解 (Ke^-1 * Kg) φ = (1/λ) φ，取最大正特征值 => 最小正屈曲系数 λ_cr
    // 若受拉杆件占优导致收敛到负特征值，自动执行正向谱移位 (A + sI) 以提取最大正特征值
    var eig = runPowerIter(0, 120);
    if (eig <= 1e-10 || !isFinite(eig)) {
      var shiftMag = (isFinite(eig) && eig < -1e-12) ? (1.05 * Math.abs(eig)) : 0;
      if (shiftMag > 0) {
        eig = runPowerIter(shiftMag, 300);
      }
    }
    if (!(eig > 1e-10) || !isFinite(eig)) {
      return { ok: false, method: "buckling", reason: "no positive buckling eigenvalue", muByMember: {} };
    }
    var lambdaCr = 1 / eig;
    var muByMember = {};
    Object.keys(sys.memInfoMap).forEach(function (mid) {
      var mi = sys.memInfoMap[mid];
      var N = axialMap && axialMap[mid] != null ? Number(axialMap[mid]) : 0;
      if (N > 1e-3) {
        var Pcr = lambdaCr * N;
        var Iref = mi.taper.IzMax;
        var muX = Math.sqrt((Math.PI * Math.PI * mi.E * Iref) / Math.max(Pcr * mi.L * mi.L, 1e-9));
        var muXMin = Math.sqrt((Math.PI * Math.PI * mi.E * mi.taper.IzMin) / Math.max(Pcr * mi.L * mi.L, 1e-9));
        muByMember[mid] = {
          muX: clamp(muX, 0.5, 10.0),
          muXMin: clamp(muXMin, 0.35, 10.0),
          l0x: clamp(muX, 0.5, 10.0) * mi.L,
          N: N, Pcr: Pcr, Iref: Iref, lambdaCr: lambdaCr
        };
      }
    });
    return {
      ok: true,
      method: "buckling",
      lambdaCr: lambdaCr,
      muByMember: muByMember,
      note: "一阶弹性屈曲模态反算法 λcr=" + lambdaCr.toFixed(3) + "（含变截面 12 段刚度离散）"
    };
  }


  /**
   * 由一级模块 FrameBuckling 的 2D/3D 多阶屈曲结果反算各受压构件计算长度系数（支持 2D 与 3D buckling_3d）
   * 优先采用用户选定或自动筛出的整体屈曲模态（跳过局部细杆伪模态）
   */
  function computeBucklingEffectiveLengthsFromRes(model, memMat, memSec, axialMap, buckleRes, opts) {
    opts = opts || {};
    if (!buckleRes || !buckleRes.ok || !Array.isArray(buckleRes.modes) || !buckleRes.modes.length) {
      return { ok: false, method: "buckling", reason: "no valid buckleRes", muByMember: {} };
    }
    var is3D = !!buckleRes.is3D;
    var selList = (Array.isArray(buckleRes.selectedModes) && buckleRes.selectedModes.length)
      ? buckleRes.selectedModes
      : [buckleRes.governingGlobalMode || 1];
    var modeMap = {};
    buckleRes.modes.forEach(function (md) { modeMap[md.mode] = md; });
    var primaryMode = modeMap[selList[0]] || buckleRes.modes[0];
    var lambdaPrimary = primaryMode ? primaryMode.lambdaCr : buckleRes.governingLambdaCr;
    if (!(lambdaPrimary > 1e-9) || !isFinite(lambdaPrimary)) {
      return { ok: false, method: "buckling", reason: "invalid lambdaCr", muByMember: {} };
    }

    // 3D 时分别尝试匹配 X / Y 主导整体模态，并记录是否存在更低的扭转控制模态 T
    var govByDir = buckleRes.governingByDir || {};
    var nonLocalModes = buckleRes.modes.filter(function (md) { return !md.isLocal; });
    var modeX = (govByDir.X && selList.indexOf(govByDir.X.mode) >= 0) ? modeMap[govByDir.X.mode] : primaryMode;
    var modeY = is3D
      ? ((govByDir.Y && selList.indexOf(govByDir.Y.mode) >= 0) ? modeMap[govByDir.Y.mode]
        : (govByDir.Y ? modeMap[govByDir.Y.mode] : primaryMode))
      : null;
    var torsionMode = (is3D && govByDir.T) ? modeMap[govByDir.T.mode] : null;
    var hasTorsionGov = !!(torsionMode && torsionMode.lambdaCr > 1e-9 &&
      torsionMode.lambdaCr <= Math.min((modeX ? modeX.lambdaCr : Infinity), (modeY ? modeY.lambdaCr : Infinity)) * 1.05);

    var lambdaX = (modeX && modeX.lambdaCr > 1e-9) ? modeX.lambdaCr : lambdaPrimary;
    var lambdaY = (modeY && modeY.lambdaCr > 1e-9) ? modeY.lambdaCr : lambdaPrimary;
    // 若扭转模态显著控制整体失稳，在 3D 下避免 X/Y 漏检，取保守较小特征值
    if (hasTorsionGov && torsionMode.lambdaCr < lambdaX) { lambdaX = torsionMode.lambdaCr; modeX = torsionMode; }
    if (hasTorsionGov && torsionMode.lambdaCr < lambdaY) { lambdaY = torsionMode.lambdaCr; modeY = torsionMode; }

    var refAx = buckleRes.refAxialByMember || {};
    var muByMember = {};
    var members = (model && model.members) || [];
    var nMap = {};
    ((model && model.nodes) || []).forEach(function (n) { nMap[n.id] = n; });

    members.forEach(function (m) {
      if (!m) { return; }
      var mid = m.id;
      var N = (refAx[String(mid)] != null && refAx[String(mid)] > 1e-3)
        ? Number(refAx[String(mid)])
        : ((axialMap && axialMap[mid] != null) ? Number(axialMap[mid]) : 0);
      if (!(N > 1e-3)) { return; }

      var nA = nMap[m.a], nB = nMap[m.b];
      var L = (m.L && m.L > 1e-6) ? Number(m.L)
        : ((nA && nB) ? Math.hypot((nB.x || 0) - (nA.x || 0), (nB.y || 0) - (nA.y || 0), (nB.z || 0) - (nA.z || 0)) : 4.0);
      if (!(L > 1e-6)) { return; }

      var mat = (memMat && memMat[mid]) || {};
      var E = (mat.E && mat.E > 0) ? Number(mat.E) : 2.06e8; // kN/m^2
      var sec = (memSec && memSec[mid]) || {};
      var tp = computeTaperedProps(sec);
      var IzMax = tp.IzMax || 1e-4;
      var IzMin = tp.IzMin || IzMax;
      var IyMax = tp.IyMax || tp.IzMax || 1e-4;
      var IyMin = tp.IyMin || IyMax;

      var NEx = (Math.PI * Math.PI * E * IzMax) / Math.max(L * L, 1e-9);
      var PcrX = lambdaX * N;
      var muXRaw = Math.sqrt(NEx / Math.max(PcrX, 1e-9));
      var muX = clamp(muXRaw, 0.5, 10.0);
      var muXMin = clamp(Math.sqrt((Math.PI * Math.PI * E * IzMin) / Math.max(PcrX * L * L, 1e-9)), 0.35, 10.0);
      var lowAxialWarn = (N < 0.02 * NEx) && (muXRaw > 2.2);
      var mXNo = modeX ? modeX.mode : primaryMode.mode;
      var mXDir = modeX ? (modeX.domDir || "") : "";
      // 按单杆应变能找出其在所有非局部模态中参与度最高的真实控制模态
      var govMemMode = null, govMemEnergy = -1;
      for (var gmI = 0; gmI < nonLocalModes.length; gmI++) {
        var gmObj = nonLocalModes[gmI];
        var eR = (gmObj.memberEnergyMap && gmObj.memberEnergyMap[String(mid)]) || 0;
        if (eR > govMemEnergy) { govMemEnergy = eR; govMemMode = gmObj; }
      }
      var rec = {
        muX: muX,
        muXRaw: muXRaw,
        muXMin: muXMin,
        l0x: muX * L,
        L: L,
        E: E,
        N: N, NEx: NEx, Pcr: PcrX, Iref: IzMax, lambdaCr: lambdaX,
        modeNo: mXNo,
        domDirX: mXDir,
        sourceTagX: "B" + mXNo + (mXDir ? ("(" + mXDir + ")") : ""),
        lowAxialWarn: lowAxialWarn,
        hasTorsionGov: hasTorsionGov,
        govMemberModeNo: govMemMode ? govMemMode.mode : mXNo,
        govMemberModeDir: govMemMode ? (govMemMode.domDir || "") : mXDir,
        govMemberEnergyPct: govMemEnergy > 0 ? Math.round(govMemEnergy * 1000) / 10 : 0,
        is3D: is3D,
        skippedLocalCount: buckleRes.localCount || 0,
        refCaseLabel: buckleRes.refCaseLabel || ""
      };
      if (is3D) {
        var NEy = (Math.PI * Math.PI * E * IyMax) / Math.max(L * L, 1e-9);
        var PcrY = lambdaY * N;
        var muYRaw = Math.sqrt(NEy / Math.max(PcrY, 1e-9));
        var muY = clamp(muYRaw, 0.5, 10.0);
        var muYMin = clamp(Math.sqrt((Math.PI * Math.PI * E * IyMin) / Math.max(PcrY * L * L, 1e-9)), 0.35, 10.0);
        var mYNo = modeY ? modeY.mode : primaryMode.mode;
        var mYDir = modeY ? (modeY.domDir || "") : "";
        rec.muY = muY;
        rec.muYRaw = muYRaw;
        rec.muYMin = muYMin;
        rec.l0y = rec.muY * L;
        rec.NEy = NEy;
        rec.PcrY = PcrY;
        rec.IyRef = IyMax;
        rec.lambdaCrY = lambdaY;
        rec.modeNoY = mYNo;
        rec.domDirY = mYDir;
        rec.sourceTagY = "B" + mYNo + (mYDir ? ("(" + mYDir + ")") : "");
        if (N < 0.02 * NEy && muYRaw > 2.2) { rec.lowAxialWarn = true; }
      }
      muByMember[mid] = rec;
    });

    return {
      ok: true,
      method: is3D ? "buckling_3d" : "buckling",
      is3D: is3D,
      lambdaCr: lambdaPrimary,
      governingMode: primaryMode ? primaryMode.mode : 1,
      skippedLocalCount: buckleRes.localCount || 0,
      refCaseLabel: buckleRes.refCaseLabel || "",
      muByMember: muByMember,
      note: (is3D ? "3D 弹性屈曲模态反算法" : "2D 弹性屈曲模态反算法") +
        " B" + (primaryMode ? primaryMode.mode : 1) + " λcr=" + lambdaPrimary.toFixed(3) +
        ((buckleRes.localCount > 0) ? ("（已自动跳过 " + buckleRes.localCount + " 阶局部伪模态）") : "")
    };
  }

  /**
   * GB 51022-2015 附录 A.0.8 一阶整体侧向刚度法（默认）
   * 核心流程：
   *   1) 检查是否满足单层等檐高门式刚架适用条件（无高低跨/夹层）；
   *   2) 在檐口高度施加单位总水平力 Fh = 1.0 kN，求解 2D 弹性刚度阵得整体抗侧刚度 K = Fh / Δu (kN/m)；
   *   3) 汇总各抗侧刚架柱与摇摆柱轴力需求 Q_all = Σ(Nj/hj) + Σ(Nk/hk)；
   *   4) 利用侧向刚度稳定临界系数 λ_K = (π²/12)·K / Q_all 修正各柱面内计算长度系数 μj（体现多跨相互支援），
   *      并按 A.0.8 强制规则：计算值 < 1.0 时取 1.0。
   */
  function solveGB51022A08EffectiveLengths(model, memMat, memSec, memReleases, axialMap, opts) {
    opts = opts || {};
    if (!model || !Array.isArray(model.nodes) || !Array.isArray(model.members) || !model.members.length) {
      return { ok: false, method: "gb51022_a08", applicable: false, reason: "empty model", muByMember: {} };
    }
    var nMap = {};
    model.nodes.forEach(function (n) { nMap[n.id] = n; });
    var ctx = buildTopologyContext(model, nMap, memMat, memSec, memReleases);

    // 收集全部柱构件与抗侧柱檐口节点（屋脊摇摆柱顶标高高于檐口，不纳入等檐高突变判定）
    var cols = [];
    var topZsFrame = [];
    var topZsAll = [];
    var eaveNodeSet = {};
    var eaveNodeSetAll = {};
    var hasMergedCol = false;
    model.members.forEach(function (m) {
      var info = ctx.memInfo[m.id];
      if (!info || info.kind !== "col") { return; }
      var topo = searchUnbracedLengths(m, ctx);
      var nBot = nMap[topo.x.botNodeId], nTop = nMap[topo.x.topNodeId];
      if (!nBot || !nTop) { return; }
      var zBot = isFinite(nBot.z) ? Number(nBot.z) : Number(nBot.y || 0);
      var zTop = isFinite(nTop.z) ? Number(nTop.z) : Number(nTop.y || 0);
      var isRocker = isMemberBothEndsPinned(m, memReleases) || isColumnChainRocker(topo.x, ctx, memReleases, false);
      if (!isRocker && topo.x.isMerged) { hasMergedCol = true; }
      cols.push({
        m: m, info: info, H: isRocker ? topo.x.Lu : info.vec.L, zBot: zBot, zTop: zTop,
        botNodeId: topo.x.botNodeId, topNodeId: topo.x.topNodeId,
        isRocker: isRocker,
        N: (axialMap && axialMap[m.id] != null) ? Math.max(0, Number(axialMap[m.id])) : 0
      });
      topZsAll.push(zTop);
      eaveNodeSetAll[topo.x.topNodeId] = true;
      if (!isRocker) {
        topZsFrame.push(zTop);
        eaveNodeSet[topo.x.topNodeId] = true;
      }
    });
    var topZs = topZsFrame.length ? topZsFrame : topZsAll;
    if (!Object.keys(eaveNodeSet).length) { eaveNodeSet = eaveNodeSetAll; }

    if (!cols.length) {
      return { ok: false, method: "gb51022_a08", applicable: false, reason: "no columns found", muByMember: {} };
    }
    // 3D 空间多开间框架不适用于 2D 平面 A.0.8 投射（避免不同 Y 轴线柱节点在 X-Z 投影下重合）
    var yMin = Infinity, yMax = -Infinity;
    model.nodes.forEach(function (n) {
      if (isFinite(n.z) && isFinite(n.y)) {
        var yy = Number(n.y);
        if (yy < yMin) { yMin = yy; }
        if (yy > yMax) { yMax = yy; }
      }
    });
    if (isFinite(yMin) && isFinite(yMax) && (yMax - yMin) > 0.35) {
      return {
        ok: false,
        method: "gb51022_a08",
        applicable: false,
        reason: "3d space frame (deltaY=" + (yMax - yMin).toFixed(2) + "m)",
        note: "检测到 3D 空间多开间框架（Δy=" + (yMax - yMin).toFixed(2) + "m），超出 GB 51022 附录 A.0.8 平面单层门刚适用范围；已自动回退双向单柱局部法(Kz/附录E)",
        muByMember: {}
      };
    }

    var zTopMin = Math.min.apply(null, topZs);
    var zTopMax = Math.max.apply(null, topZs);
    var zStep = zTopMax - zTopMin;
    var applicable = (!hasMergedCol && zStep <= 0.35);

    if (!applicable) {
      return {
        ok: false,
        method: "gb51022_a08",
        applicable: false,
        reason: hasMergedCol ? "multi-story / merged column" : ("stepped roof height diff=" + zStep.toFixed(2) + "m"),
        note: "检测到" + (hasMergedCol ? "多层/夹层柱" : ("高低跨屋面标高突变(Δh=" + zStep.toFixed(2) + "m)")) +
              "，超出 GB 51022 附录 A.0.8 单层等檐高适用范围；建议改用屈曲特征值法或二阶法，当前暂回退局部法(A.0.1~A.0.6)",
        muByMember: {}
      };
    }

    // 组装 2D 弹性刚度矩阵（含变截面 12 段离散与杆端释放）
    var sys = assemble2DFrameSystem(model, memMat, memSec, memReleases, axialMap, false);
    if (!sys.ok) {
      return { ok: false, method: "gb51022_a08", applicable: true, reason: sys.reason, muByMember: {} };
    }

    var eaveIds = Object.keys(eaveNodeSet);
    var activeEaveF = [];
    eaveIds.forEach(function (nid) {
      var idx = sys.nodeIdx[nid];
      if (idx == null) { return; }
      var fd = sys.dofToF[idx * 3]; // 整体 X 方向自由度
      if (fd >= 0) { activeEaveF.push(fd); }
    });
    if (!activeEaveF.length) {
      return { ok: false, method: "gb51022_a08", applicable: true, reason: "eave nodes laterally restrained", muByMember: {} };
    }

    // 在檐口节点均分施加单位总水平力 Fh = 1.0 kN
    var rhs = new Float64Array(sys.nf);
    var fi = 1.0 / activeEaveF.length;
    activeEaveF.forEach(function (fd) { rhs[fd] += fi; });
    var u = sys.solveKe(rhs);
    var sumUx = 0;
    activeEaveF.forEach(function (fd) { sumUx += u[fd]; });
    var drift = sumUx / activeEaveF.length;
    if (!(drift > 1e-12) || !isFinite(drift)) {
      return { ok: false, method: "gb51022_a08", applicable: true, reason: "invalid eave drift", muByMember: {} };
    }
    var Klat = 1.0 / drift; // 整体抗侧刚度 kN/m

    // 统计全部柱（含摇摆柱）的竖向荷载侧移刚度需求 Q_all = Σ(N_i / h_i)
    var Qframe = 0, Qrocker = 0, nFrameComp = 0, rockerCount = 0;
    var seenRockerA08 = {};
    cols.forEach(function (c) {
      if (c.isRocker) {
        var rTopo = searchUnbracedLengths(c.m, ctx);
        var rKey = ((rTopo && rTopo.x && rTopo.x.chainIds) ? rTopo.x.chainIds : [c.m.id]).slice().sort().join("|");
        if (seenRockerA08[rKey]) { return; }
        seenRockerA08[rKey] = true;
        rockerCount++;
        var rSumNL = 0;
        var rIds = (rTopo && rTopo.x && rTopo.x.chainIds) ? rTopo.x.chainIds : [c.m.id];
        rIds.forEach(function (rid) {
          var rInfo = ctx.memInfo && ctx.memInfo[rid];
          var rL = rInfo ? rInfo.vec.L : c.H;
          var rN = (axialMap && axialMap[rid] != null) ? Math.max(0, Number(axialMap[rid])) : 0;
          rSumNL += rN * rL;
        });
        Qrocker += rSumNL / (Math.max(0.1, c.H) * Math.max(0.1, c.H));
      } else {
        Qframe += c.N / Math.max(0.1, c.H);
        if (c.N > 1e-3) { nFrameComp++; }
      }
    });
    var Qall = Qframe + Qrocker;
    // GB 51022 A.0.8 刚度稳定临界系数（π²/12 ≈ 0.822467 为悬臂/双固结有侧移柱 K·H 与 Pcr 的精确比值）
    var lambdaK = Qall > 1e-6 ? ((Math.PI * Math.PI / 12.0) * Klat / Qall) : 0;

    var muByMember = {};
    cols.forEach(function (c) {
      if (c.isRocker) {
        muByMember[c.m.id] = {
          muX: 1.0, muXRaw: 1.0, muXMin: 1.0, l0x: c.H,
          isRocker: true, Klat: Klat, Qall: Qall, lambdaK: lambdaK, N: c.N
        };
        return;
      }
      var Imax = Math.max(c.info.taper.IzMax, 1e-12);
      var Imin = Math.max(c.info.taper.IzMin, 1e-12);
      if (lambdaK > 0 && c.N > 1e-3) {
        // 避免极小受压/受拉柱产生虚高 μ：对低于平均分担轴力 10% 的轻载柱以平均柱力兜底参考
        var nRef = Math.max(c.N, 0.1 * (Qframe / Math.max(1, nFrameComp)) * c.H);
        var PcrMod = lambdaK * nRef;
        var muRaw = Math.sqrt((Math.PI * Math.PI * c.info.E * Imax) / Math.max(PcrMod * c.H * c.H, 1e-9));
        var muClamped = clamp(Math.max(1.0, muRaw), 1.0, 10.0); // A.0.8 强制规定：小于 1.0 取 1.0
        var muMin = clamp(muClamped * Math.sqrt(Imin / Imax), 0.35, 10.0);
        muByMember[c.m.id] = {
          muX: muClamped, muXRaw: muRaw, muXMin: muMin,
          l0x: muClamped * c.H, isRocker: false,
          Klat: Klat, driftPerKN: drift, Qframe: Qframe, Qrocker: Qrocker, Qall: Qall, lambdaK: lambdaK,
          PcrMod: PcrMod, N: c.N, nRef: nRef, nFrameComp: nFrameComp,
          eaveNodeCount: activeEaveF.length, Imax: Imax, Imin: Imin, E: c.info.E, H: c.H,
          rockerCount: rockerCount
        };
      }
    });

    return {
      ok: true,
      method: "gb51022_a08",
      applicable: true,
      Klat: Klat,
      driftPerKN: drift,
      Qframe: Qframe,
      Qrocker: Qrocker,
      Qall: Qall,
      lambdaK: lambdaK,
      rockerCount: rockerCount,
      muByMember: muByMember,
      note: "GB 51022 附录 A.0.8 整体侧向刚度法 K=" + Klat.toFixed(1) + " kN/m，Q=" + Qall.toFixed(1) +
            " kN/m" + (rockerCount > 0 ? ("（含" + rockerCount + "根摇摆柱）") : "") +
            "，λK=" + lambdaK.toFixed(2)
    };
  }

  /**
   * 为二阶弹性法（GB 50017 §5.4）及直接分析法 4A（GB 50017 §5.5 DAM-E）执行按组合非线性求解
   * 参数：
   *   solveFn: 求解函数 (ctx) => ana
   *   baseCtx: { model, memMat, memSec, memReleases, ... }
   *   loadCaseStore: 分工况荷载桶
   *   combos: 组合列表
   *   opts: { mode:"second_order_elastic"|"direct_elastic", eiFactor, eaFactor, theta0, nsubMin, notionalDir }
   * 返回：{ ok, mode, comboAnas, summary:{ count, maxAmpRatio, eiFactor, eaFactor, theta0, nsubUse } }
   */
  function getSecondOrderEngine() {
    if (global.FrameSecondOrder) { return global.FrameSecondOrder; }
    if (typeof require === "function") {
      try { return require("./second_order.js"); } catch (e) {}
    }
    return null;
  }

  /**
   * 兼容委托入口：二阶弹性法 (§5.4) 与直接分析法 (§5.5 DAM-E) 已独立迁移至 second_order.js
   */
  function solveCombosSecondOrder(solveFn, baseCtx, loadCaseStore, combos, opts) {
    var soEng = getSecondOrderEngine();
    if (soEng && typeof soEng.solveCombos === "function") {
      return soEng.solveCombos(solveFn, baseCtx, loadCaseStore, combos, opts);
    }
    return { ok: false, mode: (opts && opts.mode) || "second_order_elastic", reason: "second_order.js not loaded", comboAnas: {}, effCombos: [] };
  }

  function resolveOutPlaneLengths(m, info, overrides, topo, outPlaneMethod, opts) {
    overrides = overrides || {};
    var L = Math.max(0.1, (m && m.L) || (info && info.vec && info.vec.L) || 4.0);
    var LuY = (topo && topo.y && topo.y.Lu) || L;
    var reqMethod = overrides.outPlaneMethod || outPlaneMethod || "brace_spacing";
    if (reqMethod === "manual" || (overrides.l0FactorY != null && overrides.l0FactorY > 0)) {
      var muYM = overrides.l0FactorY || overrides.l0Factor || 1.0;
      return { method: "manual", muY: muYM, l0y: muYM * L, l1Top: muYM * L, l1Bot: muYM * L, note: "面外手动覆写 μy=" + muYM.toFixed(2) };
    }
    var l1Top = (overrides.l1Top > 0 ? Number(overrides.l1Top) : (m && m.l1Top > 0 ? Number(m.l1Top) : 0));
    var l1Bot = (overrides.l1Bot > 0 ? Number(overrides.l1Bot) : (m && m.l1Bot > 0 ? Number(m.l1Bot) : 0));
    var l1Gen = (overrides.outPlaneLen > 0 ? Number(overrides.outPlaneLen) : (m && m.outPlaneLen > 0 ? Number(m.outPlaneLen) : 0));
    var effL1Bot = l1Bot > 0 ? Math.min(l1Bot, LuY) : (l1Gen > 0 ? Math.min(l1Gen, LuY) : 0);
    var effL1Top = l1Top > 0 ? Math.min(l1Top, LuY) : (l1Gen > 0 ? Math.min(l1Gen, LuY) : 0);
    if (effL1Bot > 0 || effL1Top > 0) {
      var gov = Math.max(effL1Bot || effL1Top, effL1Top || effL1Bot);
      var botUse = effL1Bot || gov;
      var topUse = effL1Top || gov;
      var b3dRec = (reqMethod === "buckling_3d" && opts && opts.bucklingRes && opts.bucklingRes.ok && m && opts.bucklingRes.muByMember && opts.bucklingRes.muByMember[m.id]) ? opts.bucklingRes.muByMember[m.id] : null;
      if (b3dRec && b3dRec.muY != null && isFinite(b3dRec.muY)) {
        var b3dL0y = b3dRec.l0y != null ? b3dRec.l0y : (b3dRec.muY * L);
        return {
          method: "buckling_3d",
          muY: b3dRec.muY,
          l0y: b3dL0y,
          l1Top: topUse,
          l1Bot: botUse,
          note: "3D 弹性屈曲模态反算 B" + (b3dRec.modeNoY || b3dRec.modeNo || 1) + " λcr,y=" + (b3dRec.lambdaCrY || b3dRec.lambdaCr).toFixed(2) + " → μy=" + b3dRec.muY.toFixed(3) + "（侧撑间距 " + gov.toFixed(2) + "m）"
        };
      }
      var useNote = "隅撑/侧撑间距法 l1,top=" + topUse.toFixed(2) + "m, l1,bot=" + botUse.toFixed(2) + "m";
      if (reqMethod === "buckling_3d") { useNote += "（未提供 3D 屈曲缓存，暂回退侧撑间距法）"; }
      return { method: reqMethod === "buckling_3d" ? "buckling_3d_fallback" : "brace_spacing", muY: gov / L, l0y: gov, l1Top: topUse, l1Bot: botUse, note: useNote };
    }
    var b3dRec2 = (reqMethod === "buckling_3d" && opts && opts.bucklingRes && opts.bucklingRes.ok && m && opts.bucklingRes.muByMember && opts.bucklingRes.muByMember[m.id]) ? opts.bucklingRes.muByMember[m.id] : null;
    if (b3dRec2 && b3dRec2.muY != null && isFinite(b3dRec2.muY)) {
      var b3dL0y2 = b3dRec2.l0y != null ? b3dRec2.l0y : (b3dRec2.muY * L);
      return {
        method: "buckling_3d",
        muY: b3dRec2.muY,
        l0y: b3dL0y2,
        l1Top: LuY,
        l1Bot: LuY,
        note: "3D 弹性屈曲模态反算 B" + (b3dRec2.modeNoY || b3dRec2.modeNo || 1) + " λcr,y=" + (b3dRec2.lambdaCrY || b3dRec2.lambdaCr).toFixed(2) + " → μy=" + b3dRec2.muY.toFixed(3)
      };
    }
    return { method: reqMethod === "buckling_3d" ? "buckling_3d_fallback" : "brace_spacing", muY: null, l0y: null, l1Top: LuY, l1Bot: LuY, note: "" };
  }

  function computeSteelEffectiveLength(m, ctx, swayModeOrOpts, overrides) {
    overrides = overrides || {};
    var optsObj = (swayModeOrOpts && typeof swayModeOrOpts === "object") ? swayModeOrOpts : { swayMode: swayModeOrOpts };
    var L = Math.max(0.1, (m && m.L) || 4.0);
    var mode = overrides.swayMode || optsObj.swayMode || "sway";
    var rawMethod = overrides.inPlaneMethod || optsObj.inPlaneMethod || "gb51022_a08";
    var inPlaneMethod = normalizeInPlaneMethod(rawMethod);
    var outPlaneMethod = overrides.outPlaneMethod || optsObj.outPlaneMethod || "brace_spacing";
    var isSway = (mode !== "nonsway");
    var topo = searchUnbracedLengths(m, ctx);
    var LuX = topo.x.Lu;
    var LuY = topo.y.Lu;
    var selfInfo = (ctx && m && ctx.memInfo && ctx.memInfo[m.id]) || null;
    var selfTaper = (selfInfo && selfInfo.taper) || { tapered: false, gamma: 0, IzEq: 1, IzMax: 1, IzMin: 1, taperRatio: 1 };
    var opRes = resolveOutPlaneLengths(m, selfInfo, overrides, topo, outPlaneMethod, optsObj);

    // 0. 手动覆写
    var hasManX = (inPlaneMethod === "manual") ||
                  (overrides.l0Factor != null && overrides.l0Factor > 0) ||
                  (overrides.l0FactorX != null && overrides.l0FactorX > 0);
    if (hasManX) {
      var muXM = overrides.l0FactorX || overrides.l0Factor || 1.0;
      var muYM = opRes.muY != null ? opRes.muY : (overrides.l0FactorY || overrides.l0Factor || 1.0);
      var l0yM = opRes.l0y != null ? opRes.l0y : (muYM * L);
      return {
        material: "steel",
        method: "manual", inPlaneMethod: "manual", outPlaneMethod: opRes.method,
        swayMode: isSway ? "sway" : "nonsway",
        swayLabel: isSway ? "有侧移框架（手动覆盖）" : "无侧移框架（手动覆盖）",
        manual: true, mechanism: false,
        skipInPlanePhi: false, directAnalysis: false,
        segL: L, LuX: LuX, LuY: LuY,
        chainX: topo.x.chainIds, chainY: topo.y.chainIds,
        mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
        K1x: null, K2x: null, K1y: null, K2y: null,
        muX: muXM, muY: muYM, l0x: muXM * L, l0y: l0yM,
        l1Top: opRes.l1Top, l1Bot: opRes.l1Bot,
        taperInfo: selfTaper, refEnd: selfTaper.tapered ? "large" : "uniform",
        availableMethods: IN_PLANE_METHODS,
        topo: topo,
        note: "采用用户手动覆写计算长度系数 μx=" + muXM.toFixed(2) + "、μy=" + muYM.toFixed(2)
      };
    }

    // 4. 钢标二阶弹性法（GB 50017-2017 §5.4：由独立模块 second_order.js 完成假想力 + K+K_g 求解，此处执行 μx = 1.0 规则）
    if (inPlaneMethod === "second_order_elastic") {
      var soEng2 = getSecondOrderEngine();
      var soRule2 = (soEng2 && soEng2.getMemberDesignRules) ? soEng2.getMemberDesignRules("second_order_elastic") : {
        muX: 1.0, skipInPlanePhi: false, directAnalysis: false,
        swayLabel: "GB 50017 §5.4 二阶弹性法（假想力 + K+K_g + μx=1.0）"
      };
      var muY2 = opRes.muY != null ? opRes.muY : 1.0;
      var l0y2 = opRes.l0y != null ? opRes.l0y : (muY2 * LuY);
      var soMeta = optsObj.secondOrderMeta || null;
      return {
        material: "steel",
        method: "second_order_elastic", inPlaneMethod: "second_order_elastic", outPlaneMethod: opRes.method,
        swayMode: isSway ? "sway" : "nonsway",
        swayLabel: soRule2.swayLabel,
        manual: false, mechanism: false,
        skipInPlanePhi: !!soRule2.skipInPlanePhi, directAnalysis: !!soRule2.directAnalysis, requireSecondOrder: true,
        secondOrderMeta: soMeta,
        segL: L, LuX: LuX, LuY: LuY,
        chainX: topo.x.chainIds, chainY: topo.y.chainIds,
        mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
        K1x: null, K2x: null, K1y: null, K2y: null,
        muX: soRule2.muX, muXMin: soRule2.muX, muY: muY2,
        l0x: soRule2.muX * LuX, l0y: l0y2,
        l1Top: opRes.l1Top, l1Bot: opRes.l1Bot,
        taperInfo: selfTaper, refEnd: selfTaper.tapered ? "large" : "uniform",
        availableMethods: IN_PLANE_METHODS,
        topo: topo,
        note: "GB 50017 §5.4 二阶弹性法：假想水平力(θ0=" +
              (soMeta && soMeta.theta0 != null ? ("1/" + Math.round(1 / Math.max(soMeta.theta0, 1e-6))) : "1/250") +
              ") + 按组合 K+K_g 迭代求解，面内柱计算长度系数取 μx=1.00（仍需验算 φx/φy 整体稳定）" +
              (soMeta && soMeta.maxAmpRatio > 1.0 ? ("；最大放大系数=" + soMeta.maxAmpRatio.toFixed(3)) : "") +
              (soMeta && soMeta.thetaIICheck ? ("；θ_II=" + soMeta.thetaIICheck.value.toFixed(4)) : "") +
              (opRes.note ? ("；" + opRes.note) : "")
      };
    }

    // 5. 钢标直接分析法（GB 50017-2017 §5.5：PKPM SATWE 不细分构件路线，表 5.2.2 缺陷+P-δ 后处理，§5.5.7 免 μ/φx/φy）
    if (inPlaneMethod === "direct_elastic") {
      var soEngD = getSecondOrderEngine();
      var soRuleD = (soEngD && soEngD.getMemberDesignRules) ? soEngD.getMemberDesignRules("direct_elastic") : {
        muX: 1.0, skipInPlanePhi: true, directAnalysis: true,
        swayLabel: "GB 50017 §5.5 直接分析法（PKPM 不细分 · 表5.2.2缺陷+P-δ · 免μ/φx/φy）"
      };
      var muYD = opRes.muY != null ? opRes.muY : 1.0;
      var l0yD = opRes.l0y != null ? opRes.l0y : (muYD * LuY);
      var damMeta = optsObj.secondOrderMeta || { eiFactor: 1.0, eaFactor: 1.0, theta0: 0.004, nsubUse: 1 };
      return {
        material: "steel",
        method: "direct_elastic", inPlaneMethod: "direct_elastic", outPlaneMethod: opRes.method,
        swayMode: isSway ? "sway" : "nonsway",
        swayLabel: soRuleD.swayLabel,
        manual: false, mechanism: false,
        skipInPlanePhi: !!soRuleD.skipInPlanePhi, directAnalysis: !!soRuleD.directAnalysis, requireSecondOrder: true,
        secondOrderMeta: damMeta,
        segL: L, LuX: LuX, LuY: LuY,
        chainX: topo.x.chainIds, chainY: topo.y.chainIds,
        mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
        K1x: null, K2x: null, K1y: null, K2y: null,
        muX: soRuleD.muX, muXMin: soRuleD.muX, muY: muYD,
        l0x: soRuleD.muX * LuX, l0y: l0yD,
        l1Top: opRes.l1Top, l1Bot: opRes.l1Bot,
        taperInfo: selfTaper, refEnd: selfTaper.tapered ? "large" : "uniform",
        availableMethods: IN_PLANE_METHODS,
        topo: topo,
        note: "GB 50017 §5.5 直接分析法（PKPM 不细分）：假想水平力(θ0=" +
              (damMeta.theta0 != null ? ("1/" + Math.round(1 / Math.max(damMeta.theta0, 1e-6))) : "1/250") +
              ") + K+K_g 整体 P-Δ + 后处理表 5.2.2 构件缺陷弯矩与 P-δ 放大，按 §5.5.7 免算 μ/φx/φy" +
              (damMeta.eiFactor != null && Math.abs(damMeta.eiFactor - 1.0) > 1e-6 ? ("（附加刚度折减 EI×" + damMeta.eiFactor.toFixed(2) + "/EA×" + (damMeta.eaFactor != null ? damMeta.eaFactor.toFixed(2) : "1.00") + "）") : "") +
              (damMeta && damMeta.thetaIICheck ? ("；θ_II=" + damMeta.thetaIICheck.value.toFixed(4)) : "") +
              (opRes.note ? ("；" + opRes.note) : "")
      };
    }

    // 3. 一阶弹性屈曲模态反算法（Ke·φ=λ·Kg·φ）
    if (inPlaneMethod === "buckling" && optsObj.bucklingRes && optsObj.bucklingRes.ok && m && optsObj.bucklingRes.muByMember && optsObj.bucklingRes.muByMember[m.id]) {
      var bRec = optsObj.bucklingRes.muByMember[m.id];
      var muYB = opRes.muY != null ? opRes.muY : (bRec.is3D && bRec.muY != null ? bRec.muY : 1.0);
      var l0yB = opRes.l0y != null ? opRes.l0y : (bRec.is3D && bRec.l0y != null ? bRec.l0y : (muYB * LuY));
      var outMethodB = (opRes.method === "buckling_3d" || (bRec.is3D && opRes.muY == null && bRec.muY != null)) ? "buckling_3d" : opRes.method;
      return {
        material: "steel",
        method: bRec.is3D ? "buckling_3d" : "buckling", inPlaneMethod: "buckling", outPlaneMethod: outMethodB,
        swayMode: isSway ? "sway" : "nonsway",
        swayLabel: (bRec.is3D ? "3D 弹性屈曲模态反算法" : "2D 弹性屈曲模态反算法") + "（B" + (bRec.modeNo || 1) + "，Ke·φ=λ·Kg·φ，参考大端截面）",
        bucklingModeNo: bRec.modeNo || 1,
        bucklingModeNoY: bRec.modeNoY || null,
        bucklingLambdaCrY: bRec.lambdaCrY || null,
        bucklingSkippedLocal: bRec.skippedLocalCount || 0,
        bucklingRefCaseLabel: bRec.refCaseLabel || "",
        is3DBuckling: !!bRec.is3D,
        manual: false, mechanism: false,
        skipInPlanePhi: false, directAnalysis: false,
        segL: L, LuX: LuX, LuY: LuY,
        chainX: topo.x.chainIds, chainY: topo.y.chainIds,
        mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
        K1x: null, K2x: null, K1y: null, K2y: null,
        muX: bRec.muX, muXRaw: bRec.muXRaw, muXMin: bRec.muXMin,
        muY: muYB, muYRaw: bRec.muYRaw != null ? bRec.muYRaw : muYB,
        l0x: bRec.muX * L, l0y: l0yB,
        l1Top: opRes.l1Top, l1Bot: opRes.l1Bot,
        lambdaCr: bRec.lambdaCr, Pcr: bRec.Pcr, NEx: bRec.NEx,
        PcrY: bRec.PcrY, NEy: bRec.NEy, bucklingIyRef: bRec.IyRef,
        bucklingDomDirX: bRec.domDirX || "", bucklingDomDirY: bRec.domDirY || "",
        bucklingSourceTagX: bRec.sourceTagX || "", bucklingSourceTagY: bRec.sourceTagY || "",
        bucklingLowAxialWarn: !!bRec.lowAxialWarn,
        bucklingHasTorsionGov: !!bRec.hasTorsionGov,
        bucklingGovMemberModeNo: bRec.govMemberModeNo || bRec.modeNo || 1,
        bucklingGovMemberModeDir: bRec.govMemberModeDir || bRec.domDirX || "",
        bucklingGovMemberEnergyPct: bRec.govMemberEnergyPct || 0,
        bucklingN: bRec.N, bucklingIref: bRec.Iref, bucklingE: bRec.E || (selfInfo ? selfInfo.E : null),
        taperInfo: selfTaper, refEnd: selfTaper.tapered ? "large" : "uniform",
        availableMethods: IN_PLANE_METHODS,
        topo: topo,
        note: "一阶弹性屈曲模态反算法 λcr=" + bRec.lambdaCr.toFixed(2) + " → μx(大端)=" + bRec.muX.toFixed(3) + (opRes.note ? ("；" + opRes.note) : "")
      };
    }

    // 1. GB 51022-2015 附录 A.0.8 整体侧向刚度法（默认）
    var a08FallbackNote = "";
    if (inPlaneMethod === "gb51022_a08") {
      var a08Res = optsObj.a08Res || null;
      if (a08Res && a08Res.ok && m && a08Res.muByMember && a08Res.muByMember[m.id]) {
        var r8 = a08Res.muByMember[m.id];
        var muY8 = opRes.muY != null ? opRes.muY : 1.0;
        var l0y8 = opRes.l0y != null ? opRes.l0y : (muY8 * LuY);
        var rawNote8 = r8.isRocker
          ? "摇摆柱（不参与抗侧，按 μx=1.00，轴力已计入整体 Q）"
          : ("K=" + r8.Klat.toFixed(1) + " kN/m, Q=" + r8.Qall.toFixed(1) + " kN/m, λK=" + r8.lambdaK.toFixed(2) +
             (r8.muXRaw < 1.0 ? ("，计算值 μ=" + r8.muXRaw.toFixed(3) + "<1.0 按 A.0.8 取 1.000") : (" → 大端 μx=" + r8.muX.toFixed(3))));
        return {
          material: "steel",
          method: "gb51022_a08", inPlaneMethod: "gb51022_a08", outPlaneMethod: opRes.method,
          swayMode: isSway ? "sway" : "nonsway",
          swayLabel: "GB 51022 附录 A.0.8 整体侧向刚度法" + (selfTaper.tapered ? "（参考大端）" : ""),
          manual: false, mechanism: false,
          skipInPlanePhi: false, directAnalysis: false,
          a08Applicable: true, Klat: r8.Klat, Qall: r8.Qall, lambdaK: r8.lambdaK,
          driftPerKN: r8.driftPerKN, Qframe: r8.Qframe, Qrocker: r8.Qrocker,
          eaveNodeCount: r8.eaveNodeCount, nFrameComp: r8.nFrameComp, rockerCount: r8.rockerCount || 0,
          a08N: r8.N, a08Nref: r8.nRef, a08PcrMod: r8.PcrMod,
          a08Imax: r8.Imax, a08Imin: r8.Imin, a08E: r8.E, a08H: r8.H,
          muXRaw: r8.muXRaw, isRocker: !!r8.isRocker,
          segL: L, LuX: LuX, LuY: LuY,
          chainX: topo.x.chainIds, chainY: topo.y.chainIds,
          mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
          K1x: null, K2x: null, K1y: null, K2y: null,
          muX: r8.muX, muXMin: r8.muXMin, muY: muY8,
          l0x: r8.muX * L, l0y: l0y8,
          l1Top: opRes.l1Top, l1Bot: opRes.l1Bot,
          taperInfo: selfTaper, refEnd: selfTaper.tapered ? "large" : "uniform",
          availableMethods: IN_PLANE_METHODS,
          topo: topo,
          note: "GB 51022 附录 A.0.8：" + rawNote8 + (opRes.note ? ("；" + opRes.note) : "")
        };
      }
      if (a08Res && a08Res.note) {
        a08FallbackNote = a08Res.note;
      } else {
        a08FallbackNote = "未提供整体轴力/抗侧刚度上下文，回退 GB 51022 附录 A.0.1~A.0.6 局部法";
      }
    }

    if (!m || !ctx || !ctx.nodesMap || !ctx.nodesMap[m.a] || !ctx.nodesMap[m.b]) {
      var defMu = isSway ? 1.25 : 0.80;
      return {
        material: "steel",
        method: inPlaneMethod, inPlaneMethod: inPlaneMethod, outPlaneMethod: opRes.method,
        swayMode: isSway ? "sway" : "nonsway",
        swayLabel: isSway ? "有侧移框架（GB50017 表E.0.2）" : "无侧移框架（GB50017 表E.0.1）",
        manual: false, mechanism: false,
        skipInPlanePhi: false, directAnalysis: false,
        segL: L, LuX: L, LuY: L,
        chainX: m ? [m.id] : [], chainY: m ? [m.id] : [],
        mergedX: false, mergedY: false,
        K1x: null, K2x: null, K1y: null, K2y: null,
        muX: defMu, muY: opRes.muY != null ? opRes.muY : defMu,
        l0x: defMu * L, l0y: opRes.l0y != null ? opRes.l0y : (defMu * L),
        l1Top: opRes.l1Top, l1Bot: opRes.l1Bot,
        taperInfo: selfTaper, refEnd: selfTaper.tapered ? "large" : "uniform",
        availableMethods: IN_PLANE_METHODS,
        topo: topo,
        note: "缺少拓扑上下文，按常规钢框架柱估算 μ=" + defMu.toFixed(2)
      };
    }

    var is3D = topo.is3D;
    var memRelA = optsObj.memReleases || (ctx && ctx.memReleases) || null;
    var botSegM0 = (ctx.memInfo[topo.x.botSegId] && ctx.memInfo[topo.x.botSegId].m) || m;
    var topSegM0 = (ctx.memInfo[topo.x.topSegId] && ctx.memInfo[topo.x.topSegId].m) || m;
    var botColRelX = (botSegM0.a === topo.x.botNodeId) ? getMemberEndReleases(botSegM0, memRelA).rA : getMemberEndReleases(botSegM0, memRelA).rB;
    var topColRelX = (topSegM0.a === topo.x.topNodeId) ? getMemberEndReleases(topSegM0, memRelA).rA : getMemberEndReleases(topSegM0, memRelA).rB;

    // 计算节点处相连梁对本柱的精确转动约束 Kz = M/θ (kN·m/rad，遵循 GB 51022-2015 A.0.2~A.0.3 与 GB 50017 附录 E)
    // 多层节点多柱共用梁约束时，按柱线刚度占比 (selfIc / sumCol) 分配至本柱
    function calcAxisEndKz(nid, axisKey, axRes, isColRelHere, isBottom) {
      if (isColRelHere) {
        return { Kz: 0, KzTotal: 0, K: 0, botFixed: false, fixNote: "柱端铰接 (Kz=0)" };
      }
      var dirVec = axRes.dirVec;
      var nd = ctx.nodesMap[nid];
      var bc = (nd && nd.bc) || {};
      var adj = ctx.adj[nid] || [];
      var chainSet = {};
      for (var ci = 0; ci < axRes.chainIds.length; ci++) { chainSet[axRes.chainIds[ci]] = true; }

      var sumCol = 0;
      var sumKz = 0;
      var sumBeamEq = 0;
      var otherColCnt = 0;
      var beamTraces = [];
      var selfImax = (axisKey === "x") ? selfInfo.Imax.Iz : selfInfo.Imax.Iy;
      var selfIc = selfInfo.E * selfImax / Math.max(0.1, axRes.Lu);
      var beamKFac = isSway ? 6.0 : 2.0;
      sumCol += selfIc;

      for (var i = 0; i < adj.length; i++) {
        var om = adj[i];
        if (chainSet[om.id]) { continue; }
        var oInfo = ctx.memInfo[om.id];
        if (!oInfo) { continue; }
        var oRels = getMemberEndReleases(om, memRelA);
        var nearRel = (om.a === nid) ? oRels.rA : oRels.rB;
        var farRel  = (om.a === nid) ? oRels.rB : oRels.rA;
        var farNid  = (om.a === nid) ? om.b : om.a;
        var farNd   = ctx.nodesMap[farNid];
        var farBc   = (farNd && farNd.bc) || {};

        if (oInfo.kind === "col") {
          otherColCnt++;
          if (!nearRel) {
            var oTopo = searchUnbracedLengths(om, ctx);
            var oLu = (axisKey === "x") ? oTopo.x.Lu : oTopo.y.Lu;
            var oI = (axisKey === "x") ? oInfo.Imax.Iz : oInfo.Imax.Iy;
            var kColO = oInfo.E * oI / Math.max(0.1, oLu);
            sumCol += kColO;
          }
        } else if (oInfo.kind === "beam") {
          if (nearRel) { continue; } // 近端铰接：Kz = 0 (A.0.2)
          // 沿共线连续梁段追踪至真实远端（支持 PKPM 2~3 段变-等-变斜梁复合刚度积分）
          var beamChain = [{ sec: oInfo.sec, E: oInfo.E, L: oInfo.vec.L, nearIsEndB: (om.b === nid) }];
          var curBeam = om;
          var curInfo = oInfo;
          var curFarNid = farNid;
          var curFarRel = farRel;
          var visitedBeams = {};
          visitedBeams[om.id] = true;
          var farAdj = ctx.adj[curFarNid] || [];
          var farNdC = ctx.nodesMap[curFarNid];
          var farBcC = (farNdC && farNdC.bc) || {};
          var farRotFix = false;
          var farPinSup = false;
          var farHasRocker = false;
          var farHasCol = false;
          var farIsRidge = false;
          for (var bHop = 0; bHop < MAX_CHAIN_HOPS; bHop++) {
            farAdj = ctx.adj[curFarNid] || [];
            farNdC = ctx.nodesMap[curFarNid];
            farBcC = (farNdC && farNdC.bc) || {};
            farRotFix = !is3D
              ? !!(farBcC.rz || farBcC.ry)
              : ((Math.abs(dirVec.x) >= Math.abs(dirVec.y)) ? !!farBcC.ry : !!farBcC.rx);
            farPinSup = !farRotFix && !!(farBcC.ux || farBcC.uy || farBcC.uz) && farAdj.length === 1;
            farHasRocker = false;
            farHasCol = false;
            var farOtherBeams = [];
            for (var fi = 0; fi < farAdj.length; fi++) {
              var fm = farAdj[fi];
              if (visitedBeams[fm.id]) { continue; }
              var fInfo = ctx.memInfo[fm.id];
              if (!fInfo) { continue; }
              if (fInfo.kind === "col") {
                farHasCol = true;
                var fTopo = searchUnbracedLengths(fm, ctx);
                var fAxis = (axisKey === "x") ? fTopo.x : fTopo.y;
                if (isMemberBothEndsPinned(fm, memRelA) || isColumnChainRocker(fAxis, ctx, memRelA, is3D)) {
                  farHasRocker = true;
                }
              } else if (fInfo.kind === "beam") {
                farOtherBeams.push({ m: fm, info: fInfo });
              }
            }
            if (!farHasCol && !farRotFix && !curFarRel && farOtherBeams.length >= 1) {
              var collinearBeams = farOtherBeams.filter(function (bw) {
                var ob2 = bw.info;
                var dot2 = Math.abs(ob2.vec.ux * curInfo.vec.ux + ob2.vec.uy * curInfo.vec.uy + ob2.vec.uz * curInfo.vec.uz);
                return dot2 >= 0.99;
              });
              if (collinearBeams.length === 1) {
                var obWrap = collinearBeams[0];
                var ob = obWrap.info;
                var obm = obWrap.m;
                var obRels = getMemberEndReleases(obm, memRelA);
                var obNearRel = (obm.a === curFarNid) ? obRels.rA : obRels.rB;
                if (!obNearRel) {
                  visitedBeams[obm.id] = true;
                  beamChain.push({ sec: ob.sec, E: ob.E, L: ob.vec.L, nearIsEndB: (obm.b === curFarNid) });
                  curFarRel = (obm.a === curFarNid) ? obRels.rB : obRels.rA;
                  curFarNid = (obm.a === curFarNid) ? obm.b : obm.a;
                  curBeam = obm;
                  curInfo = ob;
                  continue;
                }
                curFarRel = true;
              } else if (farOtherBeams.length === 1) {
                farIsRidge = true;
              }
            }
            break;
          }
          var farPinned = !!(curFarRel || farPinSup || farHasRocker || farIsRidge);
          var farFixed = !farPinned && farRotFix;
          var kzBeam = computeCompositeRafterKz(beamChain, farPinned, farFixed, isSway);
          if (is3D) {
            var proj = oInfo.vec.ux * dirVec.x + oInfo.vec.uy * dirVec.y + oInfo.vec.uz * dirVec.z;
            kzBeam *= proj * proj;
          }
          sumKz += kzBeam;
          // 等效 GB 50017 K = (Σ(Kz / beamKFac) / Σic)，有侧移 beamKFac=6，无侧移 beamKFac=2
          sumBeamEq += kzBeam / beamKFac;
          var chainTotalL = 0;
          for (var btc = 0; btc < beamChain.length; btc++) { chainTotalL += beamChain[btc].L; }
          beamTraces.push({
            ids: Object.keys(visitedBeams),
            segCount: beamChain.length,
            totalL: chainTotalL,
            farPinned: farPinned,
            farFixed: farFixed,
            farIsRidge: farIsRidge,
            kz: kzBeam,
            beamKFac: beamKFac,
            isSway: isSway
          });
        }
      }

      var colShare = sumCol > 1e-12 ? (selfIc / sumCol) : 1.0;
      var effKz = sumKz * colShare;
      var K = sumCol > 1e-12 ? (sumBeamEq / sumCol) : 0;
      var fixNote = "";
      var hasTransSup = !!(bc.ux || bc.uy || bc.uz);
      var rotFix = !is3D
        ? !!(bc.rz || bc.ry)
        : ((Math.abs(dirVec.x) >= Math.abs(dirVec.y)) ? !!bc.ry : !!bc.rx);
      if (rotFix) {
        K = Math.max(K, 10.0);
        fixNote = isBottom ? "刚接柱脚 (A.0.4/A.0.5)" : "刚接支座";
      } else if (hasTransSup && otherColCnt === 0 && sumKz < 1e-9) {
        K = 0;
        fixNote = isBottom ? "铰接柱脚 (A.0.1)" : "铰接支座";
      }
      return { Kz: effKz, KzTotal: sumKz, K: K, colShare: colShare, sumCol: sumCol, sumBeamEq: sumBeamEq, beamKFac: beamKFac, beamTraces: beamTraces, botFixed: !!rotFix, selfIc: selfIc, fixNote: fixNote };
    }

    var topKx = calcAxisEndKz(topo.x.topNodeId, "x", topo.x, topColRelX, false);
    var botKx = calcAxisEndKz(topo.x.botNodeId, "x", topo.x, botColRelX, true);
    var K1x = topKx.K, K2x = botKx.K;

    var K1y = null, K2y = null, topKy = null, botKy = null;
    if (is3D) {
      var botSegMy = (ctx.memInfo[topo.y.botSegId] && ctx.memInfo[topo.y.botSegId].m) || m;
      var topSegMy = (ctx.memInfo[topo.y.topSegId] && ctx.memInfo[topo.y.topSegId].m) || m;
      var botColRelY = (botSegMy.a === topo.y.botNodeId) ? getMemberEndReleases(botSegMy, memRelA).rA : getMemberEndReleases(botSegMy, memRelA).rB;
      var topColRelY = (topSegMy.a === topo.y.topNodeId) ? getMemberEndReleases(topSegMy, memRelA).rA : getMemberEndReleases(topSegMy, memRelA).rB;
      topKy = calcAxisEndKz(topo.y.topNodeId, "y", topo.y, topColRelY, false);
      botKy = calcAxisEndKz(topo.y.botNodeId, "y", topo.y, botColRelY, true);
      K1y = topKy.K; K2y = botKy.K;
    }

    // 1b. GB 50017-2017 附录 E 多高层框架柱计算长度系数法（K1/K2 超越方程 + 全链路白盒追溯）
    if (inPlaneMethod === "gb50017_e") {
      function evalAppendixEResidual(mu, K1, K2, swayFlag) {
        if (!isFinite(mu) || mu <= 1e-6) { return NaN; }
        var a = Math.PI / mu;
        var sn = Math.sin(a), cs = Math.cos(a);
        if (swayFlag) {
          return (36 * K1 * K2 - a * a) * sn + 6 * (K1 + K2) * a * cs;
        }
        return 4 * K1 * K2 * (2 * (1 - cs) - a * sn) + 2 * (K1 + K2) * a * (sn - a * cs) + a * a * a * sn;
      }
      var muXE = isSway ? solveMuSway(K1x, K2x) : solveMuNonSway(K1x, K2x);
      var mechXE = isSway && K1x < 1e-6 && K2x < 1e-6;
      if (mechXE) { muXE = 2.0; }
      var alphaXE = Math.PI / Math.max(muXE, 1e-6);
      var eqResXE = mechXE ? NaN : evalAppendixEResidual(muXE, Math.max(0, Math.min(K1x, 1e4)), Math.max(0, Math.min(K2x, 1e4)), isSway);
      var muYE, mechYE = false, alphaYE = null, eqResYE = null;
      if (opRes.muY != null) {
        muYE = opRes.muY;
      } else if (is3D) {
        muYE = isSway ? solveMuSway(K1y, K2y) : solveMuNonSway(K1y, K2y);
        mechYE = isSway && K1y < 1e-6 && K2y < 1e-6;
        if (mechYE) { muYE = 2.0; }
        alphaYE = Math.PI / Math.max(muYE, 1e-6);
        eqResYE = mechYE ? NaN : evalAppendixEResidual(muYE, Math.max(0, Math.min(K1y, 1e4)), Math.max(0, Math.min(K2y, 1e4)), isSway);
      } else {
        muYE = 1.0;
      }
      var l0xE = muXE * LuX;
      var l0yE = opRes.l0y != null ? opRes.l0y : (muYE * LuY);
      var tblRefE = isSway ? "表 E.0.2（有侧移框架）" : "表 E.0.1（无侧移框架）";
      var notesE = ["GB 50017 附录E（" + tblRefE + "）"];
      notesE.push("K1x=" + K1x.toFixed(2) + ", K2x=" + K2x.toFixed(2) + " → μx=" + muXE.toFixed(3));
      if (is3D && K1y != null && K2y != null) {
        notesE.push("K1y=" + K1y.toFixed(2) + ", K2y=" + K2y.toFixed(2) + " → μy=" + muYE.toFixed(3));
      }
      if (mechXE || mechYE) {
        notesE.push("⚠ 某主轴两端无抗转约束（建议核查支撑/框架梁连接）");
      }
      var mkTrace = function (tr) {
        return tr ? {
          Kz: tr.Kz, KzTotal: tr.KzTotal, K: tr.K, colShare: tr.colShare,
          sumCol: tr.sumCol, sumBeamEq: tr.sumBeamEq, beamKFac: tr.beamKFac,
          beamTraces: tr.beamTraces, botFixed: tr.botFixed, selfIc: tr.selfIc, fixNote: tr.fixNote
        } : null;
      };
      return {
        material: "steel",
        method: "gb50017_e",
        inPlaneMethod: "gb50017_e",
        requestedMethod: inPlaneMethod,
        outPlaneMethod: opRes.method,
        swayMode: isSway ? "sway" : "nonsway",
        swayLabel: "GB 50017 附录E " + (isSway ? "有侧移框架（表E.0.2）" : "无侧移框架（表E.0.1）"),
        tableRef: tblRefE,
        alphaX: alphaXE, eqResidualX: eqResXE,
        alphaY: alphaYE, eqResidualY: eqResYE,
        endTraceTop: mkTrace(topKx),
        endTraceBot: mkTrace(botKx),
        endTraceTopY: mkTrace(topKy),
        endTraceBotY: mkTrace(botKy),
        manual: false,
        mechanism: !!(mechXE || mechYE),
        skipInPlanePhi: false,
        directAnalysis: false,
        segL: L, LuX: LuX, LuY: LuY,
        chainX: topo.x.chainIds, chainY: topo.y.chainIds,
        mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
        K1x: K1x, K2x: K2x, K1y: K1y, K2y: K2y,
        muX: muXE, muXMin: muXE, muY: muYE,
        l0x: l0xE, l0y: l0yE,
        l1Top: opRes.l1Top, l1Bot: opRes.l1Bot,
        taperInfo: selfTaper,
        refEnd: selfTaper.tapered ? "large" : "uniform",
        availableMethods: IN_PLANE_METHODS,
        topo: topo,
        note: notesE.join("；")
      };
    }

    // 2. GB 51022-2015 附录 A.0.1~A.0.6 局部法
    //    - 单段柱：A.0.1 / A.0.4（变截面 12 段离散 + 变截面斜梁 Kz）
    //    - 多段阶形柱（如带吊车牛腿分上下段）：A.0.5（真实分段截面 I、高度 H 与分段轴力比 N 联合特征值求解）
    //    - 带摇摆柱门刚：A.0.6（刚架柱 μx 乘放大系数 η = √(1 + Σ(Nj/hj)/Σ(Nf/hf))）
    var axialMapA = optsObj.axialMap || null;
    var isPlanar2D = isPlanar2DModel(ctx);
    var sxA, isSteppedA05 = false, stepRecA05 = null;
    var rockerInfoA06 = { eta: 1.0, rockerCount: 0, note: "" };
    if (isPlanar2D && topo.x.chainIds && topo.x.chainIds.length > 1) {
      // 按柱底 -> 柱顶排列各段，并核验是否属于阶形柱（截面突变或轴力分段变化）
      var segObjs = [];
      var curBotId = topo.x.botNodeId;
      var remIds = topo.x.chainIds.slice();
      var orderedIds = [];
      var guard = 0;
      while (remIds.length && guard < 40) {
        guard++;
        var foundIdx = -1;
        for (var ri = 0; ri < remIds.length; ri++) {
          var cand = ctx.memInfo[remIds[ri]] && ctx.memInfo[remIds[ri]].m;
          if (cand && (cand.a === curBotId || cand.b === curBotId)) {
            foundIdx = ri;
            curBotId = (cand.a === curBotId) ? cand.b : cand.a;
            break;
          }
        }
        if (foundIdx < 0) { break; }
        orderedIds.push(remIds.splice(foundIdx, 1)[0]);
      }
      if (orderedIds.length === topo.x.chainIds.length) {
        var walkBot = topo.x.botNodeId;
        for (var oi = 0; oi < orderedIds.length; oi++) {
          var oiInfo = ctx.memInfo[orderedIds[oi]];
          var omS = oiInfo.m;
          var flippedS = (omS.b === walkBot);
          walkBot = (omS.a === walkBot) ? omS.b : omS.a;
          segObjs.push({
            id: omS.id, L: oiInfo.vec.L, E: oiInfo.E, sec: oiInfo.sec,
            flipped: flippedS,
            N: (axialMapA && axialMapA[omS.id] != null) ? Math.max(0, Number(axialMapA[omS.id])) : 0
          });
        }
        var stepRes = solveGB51022ASteppedColumn(segObjs, topKx.Kz, botKx.Kz, isSway, botKx.botFixed);
        if (stepRes && stepRes.ok && stepRes.byId[m.id]) {
          isSteppedA05 = true;
          stepRecA05 = stepRes.byId[m.id];
          sxA = {
            muX: stepRecA05.muX, muXMin: stepRecA05.muXMin,
            ic1: stepRecA05.ic1, rTop: topKx.Kz / stepRecA05.ic1,
            Pcr: stepRecA05.Pcr, mech: false, lambdaCr: stepRes.lambdaCr
          };
        }
      }
    }
    if (!sxA) {
      var secFlippedCol = (m.a === topo.x.topNodeId && m.b === topo.x.botNodeId);
      sxA = solveGB51022AColumn(
        LuX, selfInfo.E, selfInfo.sec,
        topKx.Kz, botKx.Kz, isSway, botKx.botFixed, secFlippedCol
      );
    }

    // A.0.6 摇摆柱放大系数 η（仅对非摇摆柱本身执行放大）
    var selfIsRocker = isMemberBothEndsPinned(m, memRelA) ||
                       isColumnChainRocker(topo.x, ctx, memRelA, is3D);
    if (isPlanar2D && !selfIsRocker && axialMapA) {
      rockerInfoA06 = computeRockerAmplificationA06(ctx, axialMapA, false, memRelA);
    }
    var muXBaseA = sxA.muX;
    var muXFinalA = selfIsRocker ? 1.0 : clamp(sxA.muX * rockerInfoA06.eta, 0.5, 10.0);
    var muXMinFinalA = selfIsRocker ? 1.0 : clamp(sxA.muXMin * rockerInfoA06.eta, 0.35, 10.0);
    var effL0xA = selfIsRocker ? LuX : (isSteppedA05 ? (muXFinalA * L) : (muXFinalA * LuX));

    var sx = {
      mu: muXFinalA, muMin: muXMinFinalA, mech: !!sxA.mech,
      note: (isSteppedA05
        ? ("GB 51022 附录 A.0.5 多阶阶形柱(段长 L=" + L.toFixed(2) + "m, 本段 μx=" + muXBaseA.toFixed(3) +
           ", l0x=" + effL0xA.toFixed(2) + "m, Kz=" + topKx.Kz.toFixed(0) + ")")
        : ("GB 51022 附录 A.0.1~A.0.4 局部法(Kz=" + topKx.Kz.toFixed(0) + " kN·m/rad, ic1=" +
           sxA.ic1.toFixed(0) + ", Kz/ic1=" + sxA.rTop.toFixed(2) +
           (selfTaper.tapered ? (", γ=" + selfTaper.gamma.toFixed(2) + ", 大端 μx=" + muXBaseA.toFixed(3)) : (", μx=" + muXBaseA.toFixed(3))) + ")")) +
        (rockerInfoA06.note ? ("；" + rockerInfoA06.note) : "")
    };

    var sy;
    if (opRes.muY != null) {
      sy = { mu: opRes.muY, muMin: opRes.muY, mech: false, note: opRes.note };
    } else if (is3D) {
      var muY3 = isSway ? solveMuSway(K1y, K2y) : solveMuNonSway(K1y, K2y);
      var mechY3 = isSway && K1y < 1e-6 && K2y < 1e-6;
      sy = { mu: mechY3 ? 2.0 : muY3, muMin: mechY3 ? 2.0 : muY3, mech: mechY3, note: mechY3 ? "有侧移状态下 Y 向两端 K=0" : "" };
    } else {
      sy = { mu: 1.0, muMin: 1.0, mech: false, note: "2D 模型面外默认按侧向支承取 μy=1.00" };
    }

    var notes = [];
    if (a08FallbackNote) { notes.push(a08FallbackNote); }
    if (topo.x.isMerged) { notes.push("X向穿透打断合并" + topo.x.chainIds.length + "段（Lu,x=" + LuX.toFixed(2) + "m）"); }
    if (is3D && topo.y.isMerged) { notes.push("Y向穿透打断合并" + topo.y.chainIds.length + "段（Lu,y=" + LuY.toFixed(2) + "m）"); }
    if (botKx.fixNote) { notes.push("下端：" + botKx.fixNote); }
    if (topKx.fixNote) { notes.push("上端：" + topKx.fixNote); }
    if (sx.note) { notes.push("X向：" + sx.note); }
    if (sy.note) { notes.push("Y向：" + sy.note); }
    if (sx.mech || sy.mech) {
      notes.push("⚠ 检测到有侧移状态下某主轴两端均无抗转约束（几何可变），请增设框架梁或支撑！");
    }

    var effL0y = opRes.l0y != null ? opRes.l0y : (sy.mu * LuY);
    var outMethod = "gb51022_a";
    return {
      material: "steel",
      method: outMethod,
      inPlaneMethod: outMethod,
      requestedMethod: inPlaneMethod,
      outPlaneMethod: opRes.method,
      swayMode: isSway ? "sway" : "nonsway",
      swayLabel: "GB 51022 附录 A.0.1~A.0.6 局部法（变截面 Kz 法" + (selfTaper.tapered ? "，参考大端" : "") + "）",
      manual: false,
      mechanism: !!(sx.mech || sy.mech),
      skipInPlanePhi: false, directAnalysis: false,
      a08Applicable: inPlaneMethod === "gb51022_a08" ? false : null,
      isSteppedA05: isSteppedA05,
      rockerEtaA06: rockerInfoA06.eta,
      rockerCountA06: rockerInfoA06.rockerCount,
      rockerInfoA06: rockerInfoA06,
      KzTop: topKx.Kz, KzBot: botKx.Kz, ic1: sxA.ic1,
      Pcr: sxA.Pcr, muXBase: muXBaseA,
      colE: selfInfo.E, colImax: selfTaper.IzMax, colImin: selfTaper.IzMin,
      endTraceTop: { Kz: topKx.Kz, KzTotal: topKx.KzTotal, colShare: topKx.colShare, sumCol: topKx.sumCol, sumBeamEq: topKx.sumBeamEq, beamKFac: topKx.beamKFac, beamTraces: topKx.beamTraces, botFixed: topKx.botFixed, selfIc: topKx.selfIc, fixNote: topKx.fixNote },
      endTraceBot: { Kz: botKx.Kz, KzTotal: botKx.KzTotal, colShare: botKx.colShare, sumCol: botKx.sumCol, sumBeamEq: botKx.sumBeamEq, beamKFac: botKx.beamKFac, beamTraces: botKx.beamTraces, botFixed: botKx.botFixed, selfIc: botKx.selfIc, fixNote: botKx.fixNote },
      segL: L,
      LuX: LuX, LuY: LuY,
      chainX: topo.x.chainIds, chainY: topo.y.chainIds,
      mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
      K1x: K1x, K2x: K2x, K1y: K1y, K2y: K2y,
      muX: sx.mu, muXMin: sx.muMin, muY: sy.mu,
      l0x: effL0xA, l0y: effL0y,
      l1Top: opRes.l1Top, l1Bot: opRes.l1Bot,
      taperInfo: selfTaper,
      refEnd: selfTaper.tapered ? "large" : "uniform",
      availableMethods: IN_PLANE_METHODS,
      topo: topo,
      note: notes.join("；")
    };
  }

  /**
   * 统一分发入口：按材质自动路由至混凝土或钢结构计算长度算法
   */
  function computeMemberEffectiveLength(m, ctx, opts, overrides) {
    opts = opts || {};
    var matType = opts.materialType;
    if (!matType && ctx && m && ctx.memInfo[m.id]) {
      matType = ctx.memInfo[m.id].isSteel ? "steel" : "conc";
    }
    if (matType === "steel") {
      var steelOpts = Object.assign({}, opts, {
        swayMode: opts.steelSwayMode || opts.swayMode || "sway"
      });
      return computeSteelEffectiveLength(m, ctx, steelOpts, overrides);
    }
    return computeConcreteEffectiveLength(m, ctx, opts, overrides);
  }

  var api = {
    IN_PLANE_METHODS: IN_PLANE_METHODS,
    OUT_PLANE_METHODS: OUT_PLANE_METHODS,
    normalizeInPlaneMethod: normalizeInPlaneMethod,
    isTaperedSec: isTaperedSec,
    sectionAtT: sectionAtT,
    computeTaperedProps: computeTaperedProps,
    computeTaperedRafterKz: computeTaperedRafterKz,
    solveGB51022AColumn: solveGB51022AColumn,
    solveGB51022ASteppedColumn: solveGB51022ASteppedColumn,
    computeRockerAmplificationA06: computeRockerAmplificationA06,
    solveGB51022A08EffectiveLengths: solveGB51022A08EffectiveLengths,
    solveCombosSecondOrder: solveCombosSecondOrder,
    buildTopologyContext: buildTopologyContext,
    searchUnbracedLengths: searchUnbracedLengths,
    solveMuNonSway: solveMuNonSway,
    solveMuSway: solveMuSway,
    solveMuGB51022Table: solveMuGB51022Table,
    solve2DBucklingEffectiveLengths: solve2DBucklingEffectiveLengths,
    computeBucklingEffectiveLengthsFromRes: computeBucklingEffectiveLengthsFromRes,
    resolveOutPlaneLengths: resolveOutPlaneLengths,
    computeConcreteEffectiveLength: computeConcreteEffectiveLength,
    computeSteelEffectiveLength: computeSteelEffectiveLength,
    computeMemberEffectiveLength: computeMemberEffectiveLength
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.FrameEffectiveLength = api;
})(typeof self !== "undefined" ? self : (typeof window !== "undefined" ? window : this));
