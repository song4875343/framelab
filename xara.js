/* FrameLab -> OpenSees/xara 集成模块（独立文件）
 * ------------------------------------------------------------------
 * 把当前模型导出为 xara (https://github.com/peer-open-source/xara)
 * 的 Python 脚本（Model API），经本地桥接服务调用 OpenSees 求解，
 * 再把结果读回并映射为 FrameLab ana 结构进行后处理显示。
 *
 * 对外接口（window.FrameXara）：
 *   buildScript(state, opts)   state -> { script, meta, kind, ndf }（xara .py 文本 + 对照表）
 *   exportMeta(state, opts)    导出对照表（节点/单元标签映射，供结果回填用）
 *   runOnBridge(script, url)   POST 脚本到桥接服务，返回 Promise<resultsJSON>
 *   importResults(res, meta)   resultsJSON + meta -> ana 兼容对象
 *   runFromUI()                一键流程（按钮调用）：检查->导出->求解->回填->显示
 *   downloadScript()           下载 .py 脚本（离线/手动运行用）
 *   backend()                  当前求解器标识 "builtin" | "xara"
 *
 * 单位：直接沿用 FrameLab 内部单位（m / kN / kN*m / kPa），自洽。
 * 映射要点（均经真机 xara 0.0.34 实测）：
 *   纯框架 -> elasticBeamColumn(tag,[i,j],A,E,Iz,transf)，ndm=2,ndf=3；
 *             杆均布 beamUniform(q)、集中力 beamPoint(P,a/L)、梯形 20 点离散；
 *             杆件按 NSUB/memDiv 等分 + 杆上节点投影切分为杆段（与内置求解器
 *             同规则），逐段下单元与荷载、逐段回填 13 站内力；
 *   纯连续体 -> Quad(tag,nodes,(t,type,mat)) / Tri31(tag,n1,n2,n3,t,type,mat)，
 *             ndm=2,ndf=2；逆时针节点序
 *   混合模型 -> 走 3D 退化平面路径（ndm=3,ndf=6，z=0 平面内建模）：
 *             框架为 3D elasticBeamColumn（定向向量取 +Z，保证局部 y 在面内），
 *             连续体为 ASDShellQ4 / ASDShellT3 + ElasticMembranePlateSection 膜截面；
 *             全部节点约束面外自由度（uz,rx,ry），只施加面内荷载，退化为平面问题。
 *             杆件荷载不走 eleLoad（OpenSeesRT 的 3D 梁单元荷载向量有误，已实测），
 *             一律转为与内置求解器同式的一致等效节点力；面荷载同理。
 *             注意：膜壳的 drilling 刚度约等于零，梁以“点”方式接入墙面时转角
 *             基本不传递（相当于铰接）；共边（逐节点共享）的平动耦合是精确的，
 *             框架自身的梁-梁刚接不受影响。连梁等点连接场景的刚接处理另行立项。
 *   无框架连接的节点自动约束 rz（对应内置求解器的零刚度钻孔自由度处理）
 *   轴力（拉+）= -N1；剪力 S = V1 + A(x)；弯矩（下缘受拉+）= -(M1-V1*x-J(x))；
 *   其中 N1/V1/M1 取自 eleResponse 'localForces'（单元局部坐标）。
 *   注意：OpenSeesRT 的 'forces' 返回的是整体坐标端力，仅水平杆与局部坐标一致，
 *   故必须用 'localForces'，否则竖向/斜杆的轴力与剪力会被互换。
 */
(function (global) {
  "use strict";

  var VERSION = "1.0.0";
  var backend = "builtin";

  /* ---------------- 小工具（自包含，不依赖 index.html） ---------------- */
  var TAPER_MIN_SEG = 12;
  var TAPER_MIN_SUB_LEN = 0.25; // 与 solver.js 同步：极短变截面杆自动细分最小子段长度下限 (m)
  function isTaperedSec(sec) {
    if (!sec) { return false; }
    if (sec.type !== "I" && sec.type !== "rect" && sec.type !== "box") { return false; }
    var h0 = Number(sec.h), h1 = Number(sec.hEnd);
    if (isFinite(h0) && isFinite(h1) && h1 > 1e-6 && Math.abs(h1 - h0) > 1e-4) { return true; }
    var b0 = Number(sec.b), b1 = Number(sec.bEnd);
    if (isFinite(b0) && isFinite(b1) && b1 > 1e-6 && Math.abs(b1 - b0) > 1e-4) { return true; }
    return false;
  }
  function sectionAtT(sec, t) {
    if (!sec || !isTaperedSec(sec)) { return sec; }
    var tt = Math.max(0, Math.min(1, Number(t) || 0));
    var out = Object.assign({}, sec);
    if (isFinite(Number(sec.hEnd)) && Number(sec.hEnd) > 1e-6) {
      out.h = Number(sec.h) + (Number(sec.hEnd) - Number(sec.h)) * tt;
    }
    if (isFinite(Number(sec.bEnd)) && Number(sec.bEnd) > 1e-6) {
      out.b = Number(sec.b) + (Number(sec.bEnd) - Number(sec.b)) * tt;
    }
    delete out.hEnd;
    delete out.bEnd;
    return out;
  }
  function sectionProps(sec) {
    if (!sec) { return null; }
    if (sec.type === "rect") {
      var A = sec.b * sec.h;
      return { A: A, I: sec.b * Math.pow(sec.h, 3) / 12, As: 5 / 6 * A };
    }
    if (sec.type === "circle") {
      var d = sec.d, A2 = Math.PI * d * d / 4;
      return { A: A2, I: Math.PI * Math.pow(d, 4) / 64, As: 0.9 * A2 };
    }
    if (sec.type === "I") {
      var h = sec.h, b = sec.b, tw = sec.tw, tf = sec.tf;
      return { A: 2 * b * tf + (h - 2 * tf) * tw, I: (b * Math.pow(h, 3) - (b - tw) * Math.pow(h - 2 * tf, 3)) / 12, As: h * tw };
    }
    if (sec.type === "box") {
      var hb = sec.h, bb = sec.b, twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || twb;
      var bi = Math.max(0, bb - 2 * twb), hi = Math.max(0, hb - 2 * tfb);
      return { A: bb * hb - bi * hi, I: (bb * Math.pow(hb, 3) - bi * Math.pow(hi, 3)) / 12, As: 2 * hb * twb };
    }
    if (sec.type === "pipe") {
      var dp = sec.d, tp = Math.min(sec.t || 0.008, dp * 0.49), di = Math.max(0, dp - 2 * tp);
      var Ap = Math.PI * (dp * dp - di * di) / 4;
      return { A: Ap, I: Math.PI * (Math.pow(dp, 4) - Math.pow(di, 4)) / 64, As: 0.5 * Ap };
    }
    return null;
  }
  function clampInt(v, lo, hi) { v = Math.round(v); return v < lo ? lo : (v > hi ? hi : v); }
  // 杆件有效细分数（与内置求解器 effFrameDiv 同规则）：memDiv 覆盖优先，否则 NSUB；
  // 取值顺序与两处调用形状兼容：顶层 NSUB（collectSolverContext 形状）优先，D.NSUB 兜底
  function effNSUB(state) {
    if (state && state.NSUB != null) { return state.NSUB; }
    var D = (state && state.D) || {};
    return D.NSUB != null ? D.NSUB : 1;
  }
  function effFrameDiv(state, mid, L) {
    var n = clampInt(effNSUB(state), 1, 50);
    var o = (state && state.memDiv || {})[mid];
    if (o) {
      n = clampInt(o.n || n, 1, 50);
      if (o.lmax > 0 && L > 0) { n = Math.max(n, Math.ceil(L / o.lmax)); }
      n = clampInt(n, 1, 50);
    }
    var sec = (state && state.memSec || {})[mid];
    if (isTaperedSec(sec)) {
      var tapAuto = TAPER_MIN_SEG;
      if (L > 0 && TAPER_MIN_SUB_LEN > 0) {
        tapAuto = Math.max(1, Math.min(TAPER_MIN_SEG, Math.floor(L / TAPER_MIN_SUB_LEN + 1e-9)));
      }
      n = Math.max(n, tapAuto);
    }
    return n;
  }
  function signedArea(P) {
    var s = 0, i;
    for (i = 0; i < P.length; i++) { var p = P[i], q = P[(i + 1) % P.length]; s += p[0] * q[1] - q[0] * p[1]; }
    return s / 2;
  }
  function quadSubCells(corners, nx, ny) {
    var P = corners, cells = [], r, c, grid = [];
    for (r = 0; r <= ny; r++) {
      grid[r] = [];
      for (c = 0; c <= nx; c++) {
        var s = c / nx, t = r / ny;
        grid[r][c] = [(1 - s) * (1 - t) * P[0][0] + s * (1 - t) * P[1][0] + s * t * P[2][0] + (1 - s) * t * P[3][0],
                      (1 - s) * (1 - t) * P[0][1] + s * (1 - t) * P[1][1] + s * t * P[2][1] + (1 - s) * t * P[3][1]];
      }
    }
    for (r = 0; r < ny; r++) {
      for (c = 0; c < nx; c++) {
        cells.push([r * (nx + 1) + c, r * (nx + 1) + c + 1, (r + 1) * (nx + 1) + c + 1, (r + 1) * (nx + 1) + c]);
      }
    }
    return { grid: grid, cells: cells };
  }
  function triSubCells(corners, n) {
    n = Math.max(1, Math.min(50, n));
    var A = corners[0], B = corners[1], C = corners[2], map = {}, pts = [], tris = [];
    function key(i, j, k) { return i + "," + j + "," + k; }
    function idx(i, j, k) {
      var kk = key(i, j, k);
      if (map[kk] === undefined) {
        map[kk] = pts.length;
        pts.push([(A[0] * i + B[0] * j + C[0] * k) / n, (A[1] * i + B[1] * j + C[1] * k) / n]);
      }
      return map[kk];
    }
    var i, j, k;
    for (k = 0; k <= n; k++) { for (j = 0; j <= n - k; j++) { i = n - j - k; idx(i, j, k); } }
    for (k = 0; k < n; k++) {
      for (j = 0; j < n - k; j++) {
        i = n - j - k;
        tris.push([idx(i, j, k), idx(i - 1, j + 1, k), idx(i - 1, j, k + 1)]);
        if (j + k < n - 1) { tris.push([idx(i - 1, j + 1, k), idx(i - 2, j + 1, k + 1), idx(i - 1, j, k + 1)]); }
      }
    }
    var clean = [];
    tris.forEach(function (t) {
      if (t[0] !== undefined && t[1] !== undefined && t[2] !== undefined && t[0] !== t[1] && t[1] !== t[2] && t[0] !== t[2]) { clean.push(t); }
    });
    return { pts: pts, tris: clean.length ? clean : [[idx(n, 0, 0), idx(0, n, 0), idx(0, 0, n)]] };
  }
  function num(n) {
    if (!isFinite(n)) { return "0.0"; }
    var s = String(n);
    if (s.indexOf("e") < 0 && s.indexOf(".") < 0) { s += ".0"; }
    return s;
  }
  function pyStr(s) { return "'" + String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'"; }
  /* 2D X-Z 统一：竖向 nvX（z 优先，兼容旧 y）；面外 nyX（y，缺省 0）；整体竖向力/弯矩兼容读取 */
  function nvX(n) { return (n && isFinite(n.z)) ? n.z : ((n && isFinite(n.y)) ? n.y : 0); }
  function nyX(n) { return (n && isFinite(n.y)) ? n.y : 0; }
  function bcUZx(bc) { bc = bc || {}; return (bc.uz != null) ? bc.uz : ((bc.uy != null) ? bc.uy : false); }
  function bcRYx(bc) { bc = bc || {}; return (bc.ry != null) ? bc.ry : ((bc.rz != null) ? bc.rz : false); }
  function nlFZx(nl) { nl = nl || {}; return (nl.fz != null) ? nl.fz : (nl.fy || 0); }
  function nlMYx(nl) { nl = nl || {}; return (nl.my != null) ? nl.my : (nl.mz || 0); }
  function alQZx(ld) { ld = ld || {}; return (ld.qz != null) ? ld.qz : (ld.qy || 0); }

  /* ---------------- 公共高阶工程参数解析（与 solver.js 完全同口径） ---------------- */
  function resolveEngOptsX(state, opts) {
    state = state || {}; opts = opts || {};
    var D = state.D || {};
    var smIn = opts.stiffMods || state.stiffMods || null;
    var stiffMods = smIn ? Object.assign({}, smIn) : {
      beamStiffAmp: D.beamStiffAmp != null ? Number(D.beamStiffAmp) : 1.0,
      beamTorsionFactor: D.beamTorsionFactor != null ? Number(D.beamTorsionFactor) : 1.0,
      couplingBeamFactor: D.couplingBeamFactor != null ? Number(D.couplingBeamFactor) : 0.6,
      rigidEndZone: !!D.rigidEndZone,
      rigidZoneFactor: D.rigidZoneFactor != null ? Number(D.rigidZoneFactor) : 0.5
    };
    return {
      stiffMods: stiffMods,
      memMods: opts.memMods || state.memMods || {},
      pDelta: !!(opts.pDelta != null ? opts.pDelta : (state.pDelta != null ? state.pDelta : D.pDelta)),
      soilM: Number(opts.soilM != null ? opts.soilM : (state.soilM != null ? state.soilM : D.soilM)) || 0,
      constructionSim: !!(opts.constructionSim != null ? opts.constructionSim : (state.constructionSim != null ? state.constructionSim : D.constructionSim))
    };
  }

  function computeMemberModifiersX(model, state, opts) {
    var eng = resolveEngOptsX(state, opts);
    var sm = eng.stiffMods || {}, memMods = eng.memMods || {};
    var out = {}, nodes = (model && model.nodes) || [], members = (model && model.members) || [];
    var memSec = (state && state.memSec) || {}, memMat = (state && state.memMat) || {};
    var nMap = {};
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    nodes.forEach(function (n) {
      nMap[n.id] = n;
      if (n.x < minX) { minX = n.x; } if (n.x > maxX) { maxX = n.x; }
      var y = isFinite(n.z) ? (n.y || 0) : 0;
      if (y < minY) { minY = y; } if (y > maxY) { maxY = y; }
    });
    var is3DPlan = (maxY - minY) > 1e-6;
    var colSizeAtNode = {};
    members.forEach(function (m) {
      if (m.type !== "col") { return; }
      var sec = memSec[m.id] || { type: "rect", b: 0.4, h: 0.4 };
      var sz = (sec.type === "circle" || sec.type === "pipe") ? (sec.d || 0.4) : Math.max(sec.b || 0.4, sec.h || 0.4);
      colSizeAtNode[m.a] = Math.max(colSizeAtNode[m.a] || 0, sz);
      colSizeAtNode[m.b] = Math.max(colSizeAtNode[m.b] || 0, sz);
    });
    var rzOn = !!sm.rigidEndZone;
    var rzFac = sm.rigidZoneFactor != null ? Math.max(0, Math.min(1, Number(sm.rigidZoneFactor))) : 0.5;
    var beamAmp = sm.beamStiffAmp != null ? Math.max(1.0, Number(sm.beamStiffAmp)) : 1.0;
    var edgeAmp = sm.edgeBeamStiffAmp != null ? Math.max(1.0, Number(sm.edgeBeamStiffAmp)) : (1.0 + 0.5 * (beamAmp - 1.0));
    var torFac = sm.beamTorsionFactor != null ? Math.max(0.05, Math.min(1.0, Number(sm.beamTorsionFactor))) : 1.0;
    var cplFac = sm.couplingBeamFactor != null ? Math.max(0.1, Math.min(1.0, Number(sm.couplingBeamFactor))) : 0.6;
    members.forEach(function (m) {
      var A = nMap[m.a], B = nMap[m.b];
      var mat = memMat[m.id];
      var isConc = !mat || /^C\d/i.test(String(mat.label || "C30"));
      var ov = memMods[m.id] || {};
      var eiF = ov.eiFactor != null ? Number(ov.eiFactor) : 1.0;
      var gjF = ov.gjFactor != null ? Number(ov.gjFactor) : 1.0;
      var rA = ov.rigidA != null ? Number(ov.rigidA) : 0;
      var rB = ov.rigidB != null ? Number(ov.rigidB) : 0;
      if (m.isCouplingBeam || m.kind === "coupling") {
        if (ov.eiFactor == null) { eiF = (m.couplingFactor != null ? Number(m.couplingFactor) : cplFac); }
        if (ov.gjFactor == null) { gjF = Math.min(gjF, torFac); }
      } else if (m.type === "beam" && isConc && A && B) {
        var yA = isFinite(A.z) ? (A.y || 0) : 0, yB = isFinite(B.z) ? (B.y || 0) : 0;
        var isEdge = is3DPlan && (
          (Math.abs(A.x - minX) < 0.1 && Math.abs(B.x - minX) < 0.1) ||
          (Math.abs(A.x - maxX) < 0.1 && Math.abs(B.x - maxX) < 0.1) ||
          (Math.abs(yA - minY) < 0.1 && Math.abs(yB - minY) < 0.1) ||
          (Math.abs(yA - maxY) < 0.1 && Math.abs(yB - maxY) < 0.1)
        );
        if (ov.eiFactor == null && beamAmp > 1.0 + 1e-6) { eiF = isEdge ? edgeAmp : beamAmp; }
        if (ov.gjFactor == null && torFac < 1.0 - 1e-6) { gjF = torFac; }
        if (rzOn && ov.rigidA == null && colSizeAtNode[m.a]) { rA = 0.5 * colSizeAtNode[m.a] * rzFac; }
        if (rzOn && ov.rigidB == null && colSizeAtNode[m.b]) { rB = 0.5 * colSizeAtNode[m.b] * rzFac; }
      }
      out[m.id] = { eiFactor: eiF, gjFactor: gjF, rigidA: rA, rigidB: rB, isCoupling: !!(m.isCouplingBeam || m.kind === "coupling") };
    });
    return out;
  }

  function memberReleaseOf(state, m) {
    var rel = ((state && state.memReleases) || {})[m.id] || m.releases || null;
    var sAll = !!((rel && (rel.startM || rel.releaseA)) || m.releaseA);
    var eAll = !!((rel && (rel.endM || rel.releaseB)) || m.releaseB);
    var sMy = sAll || !!(rel && rel.startMy), sMz = sAll || !!(rel && rel.startMz);
    var eMy = eAll || !!(rel && rel.endMy), eMz = eAll || !!(rel && rel.endMz);
    return { startMy: sMy, startMz: sMz, endMy: eMy, endMz: eMz, startAny: sMy || sMz, endAny: eMy || eMz };
  }

  function memberEccOf(state, m) {
    var ecc = ((state && state.memEcc) || {})[m.id] || m.ecc || null;
    if (!ecc) { return { eA: [0, 0, 0], eB: [0, 0, 0], hasA: false, hasB: false }; }
    var eA = [Number(ecc.dxA) || 0, Number(ecc.dyA) || 0, Number(ecc.dzA) || 0];
    var eB = [Number(ecc.dxB) || 0, Number(ecc.dyB) || 0, Number(ecc.dzB) || 0];
    return {
      eA: eA, eB: eB,
      hasA: !!(eA[0] || eA[1] || eA[2]),
      hasB: !!(eB[0] || eB[1] || eB[2])
    };
  }

  function collectSpringsX(model, idx, soilM, is3D) {
    var byAi = {}, soilSpringsApplied = 0;
    function addSp(ai, dir1, k) {
      if (!(k > 0) || ai === undefined) { return; }
      var m = byAi[ai] || (byAi[ai] = {});
      m[dir1] = (m[dir1] || 0) + k;
    }
    var nodes = (model && model.nodes) || [];
    var nodeById = function (id) { return nodes.find(function (n) { return n.id === id; }); };
    var SP3 = ["kx", "ky", "kz", "krx", "kry", "krz"];
    nodes.forEach(function (n) {
      var ai = idx[n.id], sp = n.springs;
      if (ai === undefined || !sp) { return; }
      if (is3D) {
        for (var d = 0; d < 6; d++) { if (sp[SP3[d]] > 0) { addSp(ai, d + 1, sp[SP3[d]]); } }
      } else {
        if (sp.kx > 0) { addSp(ai, 1, sp.kx); }
        if (sp.kz > 0) { addSp(ai, 2, sp.kz); }
        if (sp.kry > 0) { addSp(ai, 3, sp.kry); }
      }
    });
    if (is3D && soilM > 0 && model && model.storyMeta && Array.isArray(model.storyMeta.stories)) {
      var bsmtStories = model.storyMeta.stories.filter(function (s) { return s.isBasement; });
      if (bsmtStories.length) {
        var groundZ = bsmtStories[bsmtStories.length - 1].topElev;
        var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        nodes.forEach(function (n) {
          if (n.x < minX) { minX = n.x; } if (n.x > maxX) { maxX = n.x; }
          if ((n.y || 0) < minY) { minY = (n.y || 0); } if ((n.y || 0) > maxY) { maxY = (n.y || 0); }
        });
        var BxS = Math.max(1, maxX - minX), ByS = Math.max(1, maxY - minY);
        bsmtStories.forEach(function (bst) {
          var zDepth = Math.max(0.5, groundZ - (bst.baseElev + 0.5 * bst.h));
          var nList = (bst.nodeIds || []).map(nodeById).filter(Boolean);
          var perimX = nList.filter(function (n) { return Math.abs(n.x - minX) < 0.1 || Math.abs(n.x - maxX) < 0.1; });
          var perimY = nList.filter(function (n) { return Math.abs((n.y || 0) - minY) < 0.1 || Math.abs((n.y || 0) - maxY) < 0.1; });
          if (perimX.length) {
            var kxEach = soilM * zDepth * (2 * ByS * bst.h) / perimX.length;
            perimX.forEach(function (n) { addSp(idx[n.id], 1, kxEach); soilSpringsApplied++; });
          }
          if (perimY.length) {
            var kyEach = soilM * zDepth * (2 * BxS * bst.h) / perimY.length;
            perimY.forEach(function (n) { addSp(idx[n.id], 2, kyEach); soilSpringsApplied++; });
          }
        });
      }
    }
    var entries = Object.keys(byAi).map(function (ai) {
      var m = byAi[ai];
      var dofs = Object.keys(m).map(function (d) { return [+d, m[d]]; });
      return { ai: +ai, dofs: dofs };
    });
    return { entries: entries, soilSpringsApplied: soilSpringsApplied };
  }

  function collectRigidDiaphragmsX(model, all3, idx, segs, fixMergeT) {
    var out = [];
    if (!model || !model.storyMeta || !Array.isArray(model.storyMeta.diaphragms)) { return out; }
    model.storyMeta.diaphragms.forEach(function (diaph) {
      if (!diaph || diaph.mode !== "rigid" || !Array.isArray(diaph.nodeIds) || diaph.nodeIds.length < 2) { return; }
      var idSet = {};
      diaph.nodeIds.forEach(function (nid) { idSet[nid] = true; });
      var gSet = {};
      diaph.nodeIds.forEach(function (nid) {
        var gi = idx[nid];
        if (gi === undefined) { return; }
        var fm = fixMergeT[gi];
        if (fm && (fm.ux || fm.uy)) { return; }
        gSet[gi] = true;
      });
      var mById = {};
      (model.members || []).forEach(function (m) { mById[m.id] = m; });
      (segs || []).forEach(function (sg) {
        var mm = mById[sg.mid];
        if (mm && idSet[mm.a] && idSet[mm.b]) {
          var fa = fixMergeT[sg.i], fb = fixMergeT[sg.j];
          if (!fa || (!fa.ux && !fa.uy)) { gSet[sg.i] = true; }
          if (!fb || (!fb.ux && !fb.uy)) { gSet[sg.j] = true; }
        }
      });
      var gList = Object.keys(gSet).map(Number);
      if (gList.length < 2) { return; }
      var zRef = all3[gList[0]][2];
      // OpenSees rigidDiaphragm 严格要求所有从节点与主节点共平面（同一 Z 标高）
      gList = gList.filter(function (gi) { return Math.abs(all3[gi][2] - zRef) < 1e-4; });
      if (gList.length < 2) { return; }
      var cx = 0, cy = 0;
      gList.forEach(function (gi) { cx += all3[gi][0]; cy += all3[gi][1]; });
      cx /= gList.length; cy /= gList.length;
      out.push({ cx: cx, cy: cy, cz: zRef, slaves: gList });
    });
    return out;
  }

  /* ---------------- 导出：FrameLab state -> 中间表示 meta ---------------- */
  function _getSolverMeshMod() {
    if (global.FrameSolver && typeof global.FrameSolver.buildConformingMeshPlan === "function") {
      return global.FrameSolver;
    }
    if (typeof require === "function") {
      try {
        var s = require("./solver.js");
        if (s && typeof s.buildConformingMeshPlan === "function") { return s; }
      } catch (e) {}
    }
    return null;
  }
  function _resolveHmaxX(D) {
    if (D && D.HMAX != null) { return Number(D.HMAX); }
    if (D && D.AMESH != null) { return 0; }
    return 1.0;
  }
  function effAreaDiv(a, nodeById, D, areaDiv) {
    var sm = _getSolverMeshMod();
    var gH = _resolveHmaxX(D);
    var am = clampInt(D && D.AMESH != null ? D.AMESH : 2, 1, 50);
    var o = (areaDiv || {})[a.id];
    var pts = (a.nodes || []).map(nodeById).filter(Boolean).map(function (n) { return [n.x, 0, nvX(n)]; });
    if (sm && sm.computeAreaDivSpec) {
      return sm.computeAreaDivSpec(pts, o, gH, am);
    }
    var nx = am, ny = am;
    if (o) { nx = clampInt(o.nx || nx, 1, 50); ny = clampInt(o.ny || ny, 1, 50); }
    return { nx: nx, ny: ny, hmaxUsed: 0 };
  }

  function exportMeta(state, opts) {
    opts = opts || {};
    var model = state.model || { nodes: [], members: [], areas: [] };
    var D = state.D || {};
    var nodeById = function (id) { return (model.nodes || []).find(function (n) { return n.id === id; }); };
    var hasFrame = (model.members || []).length > 0;
    var hasCont = (model.areas || []).length > 0;
    var kind = (!hasFrame && !hasCont) ? "empty" : (hasFrame && hasCont ? "mixed" : (hasFrame ? "frame" : "continuum"));

    // 分析节点合并（与内置求解器相同的 1e-6 容差）
    var all = [], reg = {}, idx = {};
    function ensureNode(x, y) {
      var k = (Math.round(x * 1e6) / 1e6) + "," + (Math.round(y * 1e6) / 1e6);
      if (reg[k] !== undefined) { return reg[k]; }
      reg[k] = all.length; all.push([x, y]); return reg[k];
    }
    (model.nodes || []).forEach(function (n) { idx[n.id] = ensureNode(n.x, nvX(n)); });
    var xnode = all.map(function (_, i) { return i + 1; }); // 分析节点序号 -> xara 节点号

    // 与内置求解器同源的共节点剖分规划（双向 hmax 近似 1:1 + 面-面/杆-面共边协调 + 边上节点插线）
    var sm2 = _getSolverMeshMod();
    var gH2 = _resolveHmaxX(D), am2 = clampInt(D.AMESH != null ? D.AMESH : 2, 1, 50);
    var meshPlan2 = (sm2 && sm2.buildConformingMeshPlan) ? sm2.buildConformingMeshPlan(
      model, nodeById,
      function (n) { return [n.x, 0, nvX(n)]; },
      function (a, P3) { return sm2.computeAreaDivSpec(P3, (state.areaDiv || {})[a.id], gH2, am2); },
      function (m) {
        var nA = nodeById(m.a), nB = nodeById(m.b);
        var L = (nA && nB) ? Math.hypot(nB.x - nA.x, nvX(nB) - nvX(nA)) : (m.L || 0);
        return effFrameDiv(state, m.id, L);
      }
    ) : null;

    // 材料去重
    var matMap = {}, materials = [];
    function matTagOf(E, nu) {
      var k = E.toPrecision(12) + "|" + nu.toPrecision(12);
      if (!matMap[k]) { matMap[k] = materials.length + 1; materials.push({ tag: matMap[k], E: E, nu: nu }); }
      return matMap[k];
    }

    // 框架杆件刚度（零长杆件跳过，与内置求解器一致）；
    // 杆段切分（与内置求解器同规则）：NSUB/memDiv 等分 + 共边规划 + 落在杆上的分析节点投影切分
    var DEF = { col: { EA: 4.5e6, EI: 93750, GA: 1.0e9 }, beam: { EA: 4.5e6, EI: 150000, GA: 1.0e9 }, user: { EA: 4.5e6, EI: 150000, GA: 1.0e9 } };
    var mMods2 = computeMemberModifiersX(model, state, opts);
    var members = [];
    (model.members || []).forEach(function (m) {
      if (idx[m.a] === undefined || idx[m.b] === undefined) { return; }
      var A = all[idx[m.a]], B = all[idx[m.b]];
      var L = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (!(L > 1e-9)) { return; }
      var ux = (B[0] - A[0]) / L, uy = (B[1] - A[1]) / L, uz = uy;
      var st = (state.memStiff || {})[m.id], mat = (state.memMat || {})[m.id], sec = (state.memSec || {})[m.id];
      var E = (mat && mat.E) || 3.0e7, nu = (mat && mat.nu != null) ? mat.nu : 0.3;
      var G = E / (2 * (1 + nu)), Asec = 0, Isec = 0, AsSec = 0;
      if (st) { Asec = st.EA / E; Isec = st.EI / E; AsSec = (st.GA > 0) ? (st.GA / G) : 0; }
      else if (mat && sec) { var p = sectionProps(sec); if (p) { Asec = p.A; Isec = p.I; AsSec = p.As || 0; } }
      else { var d0 = DEF[m.type] || DEF.user; Asec = d0.EA / E; Isec = d0.EI / E; AsSec = (d0.GA > 0) ? (d0.GA / G) : 0; }
      var mod = mMods2[m.id] || { eiFactor: 1, gjFactor: 1, rigidA: 0, rigidB: 0 };
      var rel = memberReleaseOf(state, m);
      var rA = Math.min(mod.rigidA || 0, 0.25 * L), rB = Math.min(mod.rigidB || 0, 0.25 * L);
      var ts = [], ss;
      var plTs2 = meshPlan2 && meshPlan2.memPlan[m.id];
      if (plTs2 && plTs2.length >= 2) {
        for (ss = 0; ss < plTs2.length; ss++) { ts.push(plTs2[ss]); }
      } else {
        var nDiv = effFrameDiv(state, m.id, L);
        for (ss = 0; ss <= nDiv; ss++) { ts.push(ss / nDiv); }
      }
      if (rA > 1e-4) { ts.push(rA / L); }
      if (rB > 1e-4) { ts.push(1 - rB / L); }
      var gi;
      for (gi = 0; gi < all.length; gi++) {
        var px = all[gi][0] - A[0], py = all[gi][1] - A[1];
        var proj = px * ux + py * uy;
        if (proj <= 1e-7 || proj >= L - 1e-7) { continue; }
        if (Math.abs(px * (-uy) + py * ux) < 1e-6) { ts.push(proj / L); }
      }
      ts.sort(function (x, y) { return x - y; });
      var tu = [];
      ts.forEach(function (v) { if (!tu.length || v - tu[tu.length - 1] > 1e-7) { tu.push(v); } });
      tu[0] = 0; tu[tu.length - 1] = 1;
      var ids2 = tu.map(function (tt) { return ensureNode(A[0] + (B[0] - A[0]) * tt, A[1] + (B[1] - A[1]) * tt); });
      for (var k = 0; k + 1 < ids2.length; k++) {
        if (ids2[k] === ids2[k + 1]) { continue; }
        var tMid = 0.5 * (tu[k] + tu[k + 1]);
        var xm = tMid * L;
        var isRz = (rA > 1e-4 && xm < rA - 1e-6) || (rB > 1e-4 && xm > L - rB + 1e-6);
        var rzMul = isRz ? 100 : 1;
        var Ause = Asec, Iuse = Isec, AsUse = AsSec;
        if (!st && mat && sec && isTaperedSec(sec)) {
          var pTap = sectionProps(sectionAtT(sec, tMid));
          if (pTap) { Ause = pTap.A; Iuse = pTap.I; AsUse = pTap.As || 0; }
        }
        members.push({
          mid: m.id, type: m.type, i: ids2[k], j: ids2[k + 1], L: L,
          xa: tu[k] * L, Lsub: (tu[k + 1] - tu[k]) * L, ux: ux, uy: uy, uz: uy,
          E: E, G: G, nu: nu, A: Ause * rzMul, I: Iuse * (mod.eiFactor || 1) * rzMul,
          As: AsUse > 0 ? AsUse * rzMul : 0,
          isFirst: k === 0, isLast: (k + 1 === ids2.length - 1),
          isRigidZone: isRz, releaseA: (k === 0) && rel.startAny, releaseB: (k + 1 === ids2.length - 1) && rel.endAny
        });
      }
    });

    // 连续体剖分（与内置求解器同规则；节点逆时针化）
    var quads = [], areaGrid = {};
    (model.areas || []).forEach(function (a) {
      if (!a || a.etype === "slab") { return; }
      var corners = a.nodes.map(nodeById).filter(Boolean);
      if (corners.length < 3) { return; }
      var mat = (state.areaMat || {})[a.id] || { E: 3.0e7, nu: 0.2 };
      var sec = (state.areaSec || {})[a.id] || {};
      var t = Math.max(1e-6, sec.t || 0.2);
      var ptype = (sec.kind === "strain" || sec.kind === "shell-thick") ? "PlaneStrain" : "PlaneStress";
      var mtag = matTagOf(mat.E, mat.nu == null ? 0.2 : mat.nu);
      var dv = (meshPlan2 && meshPlan2.areaPlan[a.id]) || effAreaDiv(a, nodeById, D, state.areaDiv);
      var nx = dv.nx, ny = dv.ny;
      if (corners.length >= 4) {
        var P = [corners[0], corners[1], corners[2], corners[3]].map(function (n) { return [n.x, nvX(n)]; });
        var us = dv.us, vs = dv.vs;
        if (!us || us.length < 2) { us = []; for (var u2i = 0; u2i <= nx; u2i++) { us.push(u2i / nx); } }
        if (!vs || vs.length < 2) { vs = []; for (var v2i = 0; v2i <= ny; v2i++) { vs.push(v2i / ny); } }
        nx = us.length - 1; ny = vs.length - 1;
        areaGrid[a.id] = { nx: nx, ny: ny, us: us, vs: vs, P: P, t: t };
        var sub = (sm2 && sm2.quadSubCellsUV) ? sm2.quadSubCellsUV(P, us, vs) : quadSubCells(P, nx, ny);
        var gid = [], r, c;
        for (r = 0; r <= ny; r++) {
          gid[r] = [];
          for (c = 0; c <= nx; c++) {
            var onC = (r === 0 && c === 0) ? 0 : (r === 0 && c === nx) ? 1 : (r === ny && c === nx) ? 2 : (r === ny && c === 0) ? 3 : -1;
            gid[r][c] = onC >= 0 ? idx[a.nodes[onC]] : ensureNode(sub.grid[r][c][0], sub.grid[r][c][1]);
          }
        }
        sub.cells.forEach(function (cell) {
          var g = [gid[Math.floor(cell[0] / (nx + 1))][cell[0] % (nx + 1)], gid[Math.floor(cell[1] / (nx + 1))][cell[1] % (nx + 1)],
                   gid[Math.floor(cell[2] / (nx + 1))][cell[2] % (nx + 1)], gid[Math.floor(cell[3] / (nx + 1))][cell[3] % (nx + 1)]];
          var cp = g.map(function (gi) { return all[gi]; });
          if (signedArea(cp) < 0) { g = [g[0], g[3], g[2], g[1]]; }
          quads.push({ aid: a.id, etype: a.etype, kind: "q4", g: g, t: t, ptype: ptype, mtag: mtag });
        });
      } else {
        var P3 = [corners[0], corners[1], corners[2]].map(function (n) { return [n.x, nvX(n)]; });
        var sub3 = triSubCells(P3, nx), gmap = [];
        sub3.pts.forEach(function (p) {
          var gi = -1, k;
          for (k = 0; k < 3; k++) {
            if (Math.hypot(p[0] - P3[k][0], p[1] - P3[k][1]) < 1e-9) { gi = idx[a.nodes[k]]; break; }
          }
          gmap.push(gi >= 0 ? gi : ensureNode(p[0], p[1]));
        });
        sub3.tris.forEach(function (tr) {
          var g = [gmap[tr[0]], gmap[tr[1]], gmap[tr[2]]];
          var cp = g.map(function (gi) { return all[gi]; });
          if (signedArea(cp) < 0) { g = [g[0], g[2], g[1]]; }
          quads.push({ aid: a.id, etype: a.etype, kind: "cst", g: g, t: t, ptype: ptype, mtag: mtag });
        });
      }
    });

    // 面荷载 -> 一致等效节点力（与内置求解器同式，保证合力一致）
    var extraNodal = {};
    function addN(aindex, fx, fy) {
      var e = extraNodal[aindex] || (extraNodal[aindex] = { fx: 0, fy: 0 });
      e.fx += fx; e.fy += fy;
    }
    function q4shape(xi, et) {
      return [(1 - xi) * (1 - et) / 4, (1 + xi) * (1 - et) / 4, (1 + xi) * (1 + et) / 4, (1 - xi) * (1 + et) / 4];
    }
    quads.forEach(function (qc) {
      var ld = (state.areaLoads || {})[qc.aid];
      if (!ld || (!ld.qx && !ld.qy && !ld.qz)) { return; }
      var qx = ld.qx || 0, qy = alQZx(ld);
      if (qc.kind === "q4") {
        var coords = qc.g.map(function (gi) { return all[gi]; });
        var g = 1 / Math.sqrt(3);
        [[-g, -g, 1], [g, -g, 1], [g, g, 1], [-g, g, 1]].forEach(function (gp) {
          var xi = gp[0], et = gp[1], w = gp[2], N = q4shape(xi, et);
          var J = [[0, 0], [0, 0]], a;
          for (a = 0; a < 4; a++) {
            var dNx = [-(1 - et) / 4, (1 - et) / 4, (1 + et) / 4, -(1 + et) / 4][a];
            var dNe = [-(1 - xi) / 4, -(1 + xi) / 4, (1 + xi) / 4, (1 - xi) / 4][a];
            J[0][0] += dNx * coords[a][0]; J[0][1] += dNx * coords[a][1];
            J[1][0] += dNe * coords[a][0]; J[1][1] += dNe * coords[a][1];
          }
          var det = Math.abs(J[0][0] * J[1][1] - J[0][1] * J[1][0]);
          for (a = 0; a < 4; a++) { addN(qc.g[a], N[a] * qx * qc.t * det * w, N[a] * qy * qc.t * det * w); }
        });
      } else {
        var p1 = all[qc.g[0]], p2 = all[qc.g[1]], p3 = all[qc.g[2]];
        var Ar = Math.abs((p2[0] - p1[0]) * (p3[1] - p1[1]) - (p3[0] - p1[0]) * (p2[1] - p1[1])) / 2;
        for (var a3 = 0; a3 < 3; a3++) { addN(qc.g[a3], qx * qc.t * Ar / 3, qy * qc.t * Ar / 3); }
      }
    });

    // 杆端集中力（a≈端点）转节点力（局部+y -> 整体）
    var endNodal = {};
    function addEndN(modelId, fx, fz) {
      var e = endNodal[modelId] || (endNodal[modelId] = { fx: 0, fy: 0, fz: 0 });
      e.fx += fx; e.fy += fz; e.fz += fz;
    }
    // 单元关联（按分析节点序号，约束判断用；重复/共边节点合并到同一分析节点，
    // 故必须按分析节点记录，否则副本节点会被误判为孤立而多加约束）
    var aiFrame = {}, aiQuad = {}, aiMids = {};
    Object.keys(idx).forEach(function (k) { (aiMids[idx[k]] = aiMids[idx[k]] || []).push(k); });
    members.forEach(function (mb) { aiFrame[mb.i] = true; aiFrame[mb.j] = true; });
    quads.forEach(function (qc) { qc.g.forEach(function (gi) { aiQuad[gi] = true; }); });

    return {
      kind: kind, all: all, idx: idx, xnode: xnode, materials: materials,
      members: members, quads: quads, areaGrid: areaGrid,
      aiMids: aiMids, aiFrame: aiFrame, aiQuad: aiQuad,
      extraNodal: extraNodal, endNodal: endNodal,
      nNode: (model.nodes || []).length, nMember: (model.members || []).length, nArea: (model.areas || []).length
    };
  }  /* ---------------- 导出：meta -> xara .py 脚本 ---------------- */
  function buildScript(state, opts) {
    opts = opts || {};
    // 真 3D 判定优先：任一节点 z≠0 / 杆件跨越 z / 6 自由度边界与荷载分量 → 真 3D 路径（ndm=3,ndf=6，真实坐标）
    if (isTrue3D(state, opts)) {
      return buildScriptTrue3D(state, opts);
    }
    var meta = exportMeta(state, opts);
    if (meta.kind === "empty") { throw new Error("模型为空，无可导出的内容。"); }
    if (meta.kind === "mixed" || opts.force3D) {
      return buildScript3D(state, opts);
    }
    var model = state.model || {};
    var ndf = meta.kind === "frame" ? 3 : 2;
    var L = [];
    L.push("# -*- coding: utf-8 -*-");
    L.push("# FrameLab -> xara 导出脚本（OpenSees 线弹性静力分析）");
    L.push("# 杆件 " + meta.nMember + "（杆段 " + meta.members.length + "，NSUB/memDiv 等分 + 杆上节点投影切分） / 面剖分子单元 " + meta.quads.length + " / 分析节点 " + meta.all.length);
    L.push("# 单位：m / kN / kN*m / kPa（与 FrameLab 内部一致）");
    L.push("import os, sys, json");
    L.push("def _bootstrap_dll():");
    L.push("    try:");
    L.push("        import site");
    L.push("        sps = list(site.getsitepackages()) + [site.getusersitepackages()]");
    L.push("    except Exception:");
    L.push("        sps = []");
    L.push("    for sp in sps:");
    L.push("        base = os.path.dirname(os.path.dirname(sp))");
    L.push("        for d in (os.path.join(base, 'Library', 'bin'), os.path.join(base, 'bin'),");
    L.push("                os.path.join(sys.prefix, 'Library', 'bin')):");
    L.push("            if os.path.isdir(d):");
    L.push("                os.environ['PATH'] = d + os.pathsep + os.environ.get('PATH', '')");
    L.push("                try:");
    L.push("                    os.add_dll_directory(d)");
    L.push("                except Exception:");
    L.push("                    pass");
    L.push("_bootstrap_dll()");
    L.push("import xara");
    L.push("model = xara.Model(ndm=2, ndf=" + ndf + ")");
    meta.materials.forEach(function (mt) {
      var nu = mt.nu == null ? 0.3 : mt.nu;
      L.push("model.material('ElasticIsotropic', " + mt.tag + ", " + num(mt.E) + ", " + num(nu) + ")");
    });
    meta.all.forEach(function (p, i) {
      L.push("model.node(" + (i + 1) + ", " + num(p[0]) + ", " + num(p[1]) + ")");
    });
    function bcOf(modelId) {
      var n = (model.nodes || []).find(function (nn) { return nn.id === modelId; });
      return (n && n.bc) || {};
    }
    // 约束按分析节点合并（或逻辑）：共边/重复建模会产生同坐标多模型节点，
    // 若逐个下 fix，同一自由度会被约束两次而报错；合并后与内置求解器一致。
    // 关联性同样按分析节点判定（某副本有关联即视为有关联），否则副本会被
    // 误判孤立而多加全约束，把共边界面钉死（曾实测悬臂墙刚度偏大 84 倍）。
    var fixMerge = {};
    Object.keys(meta.aiMids || {}).forEach(function (ai) {
      var e = fixMerge[ai] || (fixMerge[ai] = { fx: 0, fy: 0, fz: 0, rz: 0, ry: 0 });
      // 孤立分析节点（无任何单元关联）全部约束，避免刚度奇异；
      // 无框架连接节点的 rz 自动约束（对应内置的零刚度钻孔自由度处理）
      var isolated = !meta.aiFrame[ai] && !meta.aiQuad[ai];
      if (isolated) { e.fx = 1; e.fy = 1; }
      (meta.aiMids[ai] || []).forEach(function (mid) {
        var bc = bcOf(+mid);
        if (bc.ux || isolated) { e.fx = 1; }
        if (bcUZx(bc) || isolated) { e.fy = 1; e.fz = 1; }
        if (ndf === 3 && (bcRYx(bc) || isolated || !meta.aiFrame[ai])) { e.rz = 1; e.ry = 1; }
      });
    });
    Object.keys(fixMerge).forEach(function (ai) {
      var xt = (+ai) + 1, e = fixMerge[ai];
      if (ndf === 3) {
        L.push("model.fix(" + xt + ", " + e.fx + ", " + e.fy + ", " + e.rz + ")");
      } else {
        L.push("model.fix(" + xt + ", " + e.fx + ", " + e.fy + ")");
      }
    });
    var eng2 = resolveEngOptsX(state, opts);
    var nextAuxNode2 = meta.all.length + 1;
    var nextAuxMat2 = 90001;
    var hasMp2 = false;
    var eleTag = 0;
    if (meta.kind === "frame") {
      L.push("model.geomTransf(" + (eng2.pDelta ? "'PDelta'" : "'Linear'") + ", 1)");
    }
    meta.members.forEach(function (mb) {
      eleTag += 1; mb.eleTag = eleTag;
      var niTag = mb.i + 1, njTag = mb.j + 1;
      if (ndf === 3 && mb.releaseA) {
        var dupA = nextAuxNode2++;
        var pA = meta.all[mb.i];
        L.push("model.node(" + dupA + ", " + num(pA[0]) + ", " + num(pA[1]) + ")");
        L.push("model.equalDOF(" + niTag + ", " + dupA + ", 1, 2)");
        niTag = dupA; hasMp2 = true;
      }
      if (ndf === 3 && mb.releaseB) {
        var dupB = nextAuxNode2++;
        var pB = meta.all[mb.j];
        L.push("model.node(" + dupB + ", " + num(pB[0]) + ", " + num(pB[1]) + ")");
        L.push("model.equalDOF(" + njTag + ", " + dupB + ", 1, 2)");
        njTag = dupB; hasMp2 = true;
      }
      mb.nodeI = niTag; mb.nodeJ = njTag;
      if (mb.As > 0 && mb.G > 0) {
        L.push("model.element('ElasticTimoshenkoBeam', " + eleTag + ", " + niTag + ", " + njTag + ", " +
          num(mb.E) + ", " + num(mb.G) + ", " + num(mb.A) + ", " + num(mb.I) + ", " + num(mb.As) + ", 1)");
      } else {
        L.push("model.element('elasticBeamColumn', " + eleTag + ", [" + niTag + ", " + njTag + "], " +
          num(mb.A) + ", " + num(mb.E) + ", " + num(mb.I) + ", 1)");
      }
    });
    meta.quads.forEach(function (qc) {
      eleTag += 1; qc.eleTag = eleTag;
      var tags = qc.g.map(function (gi) { return gi + 1; });
      if (qc.kind === "q4") {
        L.push("model.element('Quad', " + eleTag + ", [" + tags.join(", ") + "], (" + num(qc.t) + ", " + pyStr(qc.ptype) + ", " + qc.mtag + "))");
      } else {
        L.push("model.element('Tri31', " + eleTag + ", [" + tags.join(", ") + "], " + num(qc.t) + ", " + pyStr(qc.ptype) + ", " + qc.mtag + ")");
      }
    });
    var sp2 = collectSpringsX(model, meta.idx, 0, false);
    sp2.entries.forEach(function (ent) {
      var pS = meta.all[ent.ai], gTag = nextAuxNode2++;
      L.push("model.node(" + gTag + ", " + num(pS[0]) + ", " + num(pS[1]) + ")");
      L.push(ndf === 3 ? ("model.fix(" + gTag + ", 1, 1, 1)") : ("model.fix(" + gTag + ", 1, 1)"));
      var mTags = [], dTags = [];
      ent.dofs.forEach(function (dk) {
        if (dk[0] > ndf) { return; }
        var mt = nextAuxMat2++;
        L.push("model.uniaxialMaterial('Elastic', " + mt + ", " + num(dk[1]) + ")");
        mTags.push(mt); dTags.push(dk[0]);
      });
      if (mTags.length) {
        eleTag += 1;
        L.push("model.element('zeroLength', " + eleTag + ", " + gTag + ", " + (ent.ai + 1) + ", '-mat', " + mTags.join(", ") + ", '-dir', " + dTags.join(", ") + ")");
      }
    });
    L.push("model.pattern('Plain', 1, 'Linear')");
    // 杆件荷载：ElasticTimoshenkoBeam2d 的 eleLoad -beamPoint 未实现（会静默丢荷载），
    // 故 2D 与 3D 统一转为 Timoshenko 一致等效节点力（施加到 nodeI/nodeJ，精确兼容杆端释放）。
    var byMid = {};
    meta.members.forEach(function (mb) { (byMid[mb.mid] = byMid[mb.mid] || []).push(mb); });
    Object.keys(byMid).forEach(function (k) {
      byMid[k].sort(function (a, b) { return a.xa - b.xa; });
    });
    var auxLoadByTag = {};
    function addLoadTag2(tag, fx, fy, mz) {
      if (!fx && !fy && !mz) { return; }
      var e = auxLoadByTag[tag] || (auxLoadByTag[tag] = { fx: 0, fy: 0, mz: 0 });
      e.fx += fx; e.fy += fy; e.mz += mz;
    }
    var eleLines = [];
    Object.keys((state.memLoads || {})).forEach(function (mid) {
      var segs = byMid[mid];
      if (!segs || !segs.length || !(segs[0].L > 1e-12)) { return; }
      var Lfull = segs[0].L;
      (state.memLoads[mid] || []).forEach(function (ld) {
        if (ld.type === "point" && (ld.a <= 1e-9 * Lfull || ld.a >= Lfull * (1 - 1e-9))) {
          if (Math.abs(ld.P) < 1e-12) { return; }
          var mm = (model.members || []).find(function (m) { return m.id === +mid; });
          var nodeModelId = mm ? ((ld.a <= 1e-9 * Lfull) ? mm.a : mm.b) : null;
          if (nodeModelId != null) {
            var ee = meta.endNodal[nodeModelId] || (meta.endNodal[nodeModelId] = { fx: 0, fy: 0, fz: 0 });
            var _uz0 = (segs[0].uz != null ? segs[0].uz : segs[0].uy);
            var sgn0 = loadSign2DX(segs[0].ux, _uz0);
            ee.fx += -_uz0 * ld.P * sgn0; ee.fy += segs[0].ux * ld.P * sgn0; ee.fz += segs[0].ux * ld.P * sgn0;
          }
          return;
        }
        segs.forEach(function (sg) {
          if (ld.type === "point" && !(ld.a > sg.xa - 1e-9 * Lfull && (ld.a < sg.xa + sg.Lsub - 1e-9 * Lfull || sg.xa + sg.Lsub >= Lfull - 1e-9 * Lfull))) { return; }
          var p = segLoadVector(sg, [ld]);
          var _uz = (sg.uz != null ? sg.uz : sg.uy);
          var sgn = loadSign2DX(sg.ux, _uz);
          addLoadTag2(sg.nodeI != null ? sg.nodeI : (sg.i + 1), -_uz * p[1] * sgn, sg.ux * p[1] * sgn, p[2] * sgn);
          addLoadTag2(sg.nodeJ != null ? sg.nodeJ : (sg.j + 1), -_uz * p[4] * sgn, sg.ux * p[4] * sgn, p[5] * sgn);
        });
      });
    });
    // 节点荷载（含面荷载等效节点力与杆端集中力折算）
    Object.keys(meta.idx).forEach(function (mid) {
      var ai = meta.idx[mid], xt = ai + 1;
      var nl = (state.nodeLoads || {})[mid] || {};
      var ex = (meta.extraNodal[ai] || { fx: 0, fy: 0 });
      var en = (meta.endNodal[mid] || { fx: 0, fy: 0 });
      var eq = auxLoadByTag[xt] || { fx: 0, fy: 0, mz: 0 };
      delete auxLoadByTag[xt];
      var fx = (nl.fx || 0) + ex.fx + en.fx + eq.fx, fy = nlFZx(nl) + ex.fy + en.fy + eq.fy, mz = nlMYx(nl) + eq.mz;
      if (Math.abs(fx) < 1e-12 && Math.abs(fy) < 1e-12 && Math.abs(mz) < 1e-12) { return; }
      if (ndf === 3) { L.push("model.load(" + xt + ", " + num(fx) + ", " + num(fy) + ", " + num(mz) + ", pattern=1)"); }
      else { L.push("model.load(" + xt + ", " + num(fx) + ", " + num(fy) + ", pattern=1)"); }
    });
    // 内部细分节点与释放副本节点上的等效荷载
    Object.keys(auxLoadByTag).forEach(function (tagStr) {
      var eq = auxLoadByTag[tagStr];
      if (Math.abs(eq.fx) < 1e-12 && Math.abs(eq.fy) < 1e-12 && Math.abs(eq.mz) < 1e-12) { return; }
      if (ndf === 3) { L.push("model.load(" + tagStr + ", " + num(eq.fx) + ", " + num(eq.fy) + ", " + num(eq.mz) + ", pattern=1)"); }
      else { L.push("model.load(" + tagStr + ", " + num(eq.fx) + ", " + num(eq.fy) + ", pattern=1)"); }
    });
    // 单元荷载行（节点荷载之后施加，同属 pattern 1）
    eleLines.forEach(function (ln) { L.push(ln); });
    L.push("model.system(" + ((hasMp2 || eng2.pDelta) ? "'BandGeneral'" : "'BandSPD'") + ")");
    L.push("model.numberer('RCM')");
    L.push("model.constraints(" + (hasMp2 ? "'Transformation'" : "'Plain'") + ")");
    L.push("def _gf_to_lf2(gf, c, s):");
    L.push("    return [c*gf[0]+s*gf[1], -s*gf[0]+c*gf[1], gf[2], c*gf[3]+s*gf[4], -s*gf[3]+c*gf[4], gf[5]]");
    if (eng2.pDelta) {
      L.push("model.test('NormDispIncr', 1e-8, 12)");
      L.push("model.integrator('LoadControl', 0.5)");
      L.push("model.algorithm('Newton')");
      L.push("model.analysis('Static')");
      L.push("out = {'analyze': None, 'ok': False, 'error': None, 'pDelta': {'enabled': True}, 'disps': {}, 'reactions': {}, 'beams': {}, 'conts': {}}");
      L.push("try:");
      L.push("    out['analyze'] = int(model.analyze(2))");
    } else {
      L.push("model.integrator('LoadControl', 1.0)");
      L.push("model.algorithm('Linear')");
      L.push("model.analysis('Static')");
      L.push("out = {'analyze': None, 'ok': False, 'error': None, 'pDelta': {'enabled': False}, 'disps': {}, 'reactions': {}, 'beams': {}, 'conts': {}}");
      L.push("try:");
      L.push("    out['analyze'] = int(model.analyze(1))");
    }
    L.push("    model.reactions()");
    for (var qi = 0; qi < meta.all.length; qi++) {
      var xt2 = qi + 1;
      L.push("    out['disps'][" + xt2 + "] = [float(v) for v in model.nodeDisp(" + xt2 + ")]");
      L.push("    out['reactions'][" + xt2 + "] = [float(v) for v in model.nodeReaction(" + xt2 + ")]");
    }
    meta.members.forEach(function (mb) {
      L.push("    out['beams'][" + mb.eleTag + "] = [float(v) for v in _gf_to_lf2(model.eleResponse(" + mb.eleTag + ", 'globalForce'), " + num(mb.ux) + ", " + num(mb.uz != null ? mb.uz : mb.uy) + ")]");
    });
    meta.quads.forEach(function (qc) {
      L.push("    _s" + qc.eleTag + " = [float(v) for v in model.eleResponse(" + qc.eleTag + ", 'stresses')]");
      L.push("    _n" + qc.eleTag + " = len(_s" + qc.eleTag + ") // 3");
      L.push("    out['conts'][" + qc.eleTag + "] = [sum(_s" + qc.eleTag + "[i::3]) / max(1, _n" + qc.eleTag + ") for i in range(3)]");
    });
    L.push("    out['ok'] = (out['analyze'] == 0)");
    L.push("    if out['analyze'] != 0:");
    L.push("        out['error'] = 'analyze returned ' + str(out['analyze'])");
    L.push("except Exception as _ex:");
    L.push("    out['ok'] = False");
    L.push("    out['error'] = str(_ex)");
    L.push("print('FRAMELAB_JSON_BEGIN')");
    L.push("print(json.dumps(out))");
    L.push("print('FRAMELAB_JSON_END')");
    return { script: L.join("\n") + "\n", meta: meta, kind: meta.kind, ndf: ndf };
  }

  /* ============ 3D 退化平面路径（混合模型；纯模型加 opts.force3D 也可走） ============
   * ndm=3, ndf=6，2D 平面为 X-Z（全部节点 y=0）；uy/rx/rz 逐节点约束，仅面内荷载
   * （Fx、Fz、My，其中 My 正向为 X-Z 视图逆时针，即整体 -Ry 方向）。
   * 关键实测结论（xara 0.0.34 + opensees 0.1.31）：
   * - ShellMITC4 的 stresses/strains 查询返回全零，ShellDKGQ 在膜截面下奇异；
   *   采用 ASDShellQ4 / ASDShellT3 + ElasticMembranePlateSection(E,nu,t)。
   * - ASDShell 'stresses' 返回每高斯点 8 个截面广义力，前 3 个为
   *   [Nyy, Nxx, Nxy]（X/Y 向拉伸标定：Xtension 下 [8k+1]=P/H，Ytension 下 [8k]=P/W）；
   *   膜应力 = N/t。三角形单元为 3 高斯点 × 8。
   * - 3D elasticBeamColumn 的 eleLoad（beamUniform/beamPoint）结果错误
   *   （总量对、分布错：悬臂 UDL 下固端弯矩≈0、方向反），故杆件荷载一律转为
   *   一致等效节点力（与内置求解器同式，Euler 梁 + 等截面下为精确等效）。
   * - 3D 梁 localForces 为 12 分量 [N1,Vy1,Vz1,T1,My1,Mz1,N2,...]；
   *   面内映射：axial=-N1，S=Vy1+A(x)，M=-(Mz1-Vy1*x-J(x))，与 2D 同式。
   * - 平面应变 (E,nu) 按等效平面应力 (E/(1-nu^2), nu/(1-nu)) 折算。
   * - drilling 刚度≈0：点连接只传平动（铰接），此处不做刚域加强（另行立项）。
   */
  var GP4 = [-0.8611363116, -0.3399810436, 0.3399810436, 0.8611363116];
  var GW4 = [0.3478548451, 0.6521451549, 0.6521451549, 0.3478548451];
  function timoShapesX(x, L, phi) {
    var t = x / L, t2 = t * t, t3 = t2 * t;
    if (!phi || !(phi > 0)) {
      return [1 - 3 * t2 + 2 * t3, L * (t - 2 * t2 + t3), 3 * t2 - 2 * t3, L * (-t2 + t3)];
    }
    var d1 = 1 + phi;
    return [
      (1 - 3 * t2 + 2 * t3 + (1 - t) * phi) / d1,
      L * (t - 2 * t2 + t3 + 0.5 * (t - t2) * phi) / d1,
      (3 * t2 - 2 * t3 + t * phi) / d1,
      L * (-t2 + t3 - 0.5 * (t - t2) * phi) / d1
    ];
  }
  // 与 solver.js loadSign2D 严格一致：非竖杆 + 始终向上(+Z)，竖杆 + 始终向右(+X)
  function loadSign2DX(dx, dz) {
    var L = Math.hypot(dx, dz) || 1, ex = dx / L, ez = dz / L;
    return Math.abs(ez) <= 0.99 ? (ex >= 0 ? 1 : -1) : (ez >= 0 ? -1 : 1);
  }
  function hermite3(x, L) { return timoShapesX(x, L, 0); }
  function sideQ3(ld, x) {
    if (ld.type === "udl") { return ld.q; }
    if (ld.type === "trap") {
      if (x < ld.c || x > ld.d) { return 0; }
      return ld.q1 + (ld.q2 - ld.q1) * (x - ld.c) / ((ld.d - ld.c) || 1);
    }
    return 0;
  }
  function segLoadVector(seg, loads) {
    var p = [0, 0, 0, 0, 0, 0], xa = seg.xa, Ls = seg.Lsub, Lm = seg.L;
    var EI = (seg.E || 0) * (seg.Iz != null ? seg.Iz : (seg.I || 0));
    var GA = (seg.G || 0) * (seg.Asy != null ? seg.Asy : (seg.As || 0));
    var phi = (GA > 1e-12 && EI > 1e-12 && Ls > 1e-12) ? (12 * EI / (GA * Ls * Ls)) : 0;
    (loads || []).forEach(function (ld) {
      var k;
      if (ld.type === "point") {
        if ((ld.a >= xa - 1e-9) && (ld.a < xa + Ls - 1e-9 || xa + Ls >= Lm - 1e-9)) {
          var xx = Math.min(Math.max(ld.a - xa, 0), Ls), N = timoShapesX(xx, Ls, phi);
          for (k = 0; k < 6; k++) { p[k] += [0, N[0] * ld.P, N[1] * ld.P, 0, N[2] * ld.P, N[3] * ld.P][k]; }
        }
      } else {
        var s0 = xa, s1 = xa + Ls;
        if (ld.type === "trap") { s0 = Math.max(ld.c, xa); s1 = Math.min(ld.d, xa + Ls); }
        if (s1 <= s0) { return; }
        for (k = 0; k < 4; k++) {
          var x = 0.5 * (s1 - s0) * GP4[k] + 0.5 * (s0 + s1), jac = 0.5 * (s1 - s0), q = sideQ3(ld, x);
          if (q === 0) { continue; }
          var Nh = timoShapesX(x - xa, Ls, phi), wj = q * jac * GW4[k];
          p[1] += Nh[0] * wj; p[2] += Nh[1] * wj; p[4] += Nh[2] * wj; p[5] += Nh[3] * wj;
        }
      }
    });
    return p;
  }
  function segResultants(mid, Lfull, x0, x1, memLoads) {
    var A = 0, Bb = 0, loads = (memLoads || {})[mid] || [];
    loads.forEach(function (ld) {
      var k;
      if (ld.type === "point") { if (ld.a > x0 && ld.a <= x1) { A += ld.P; Bb += ld.P * ld.a; } return; }
      var s0, s1;
      if (ld.type === "udl") { s0 = Math.max(0, x0); s1 = Math.min(Lfull, x1); }
      else { s0 = Math.max(ld.c, x0); s1 = Math.min(ld.d, x1); }
      if (s1 <= s0) { return; }
      for (k = 0; k < 4; k++) {
        var x = 0.5 * (s1 - s0) * GP4[k] + 0.5 * (s0 + s1), jac = 0.5 * (s1 - s0), q = sideQ3(ld, x);
        A += q * jac * GW4[k]; Bb += q * x * jac * GW4[k];
      }
    });
    return { A: A, Bb: Bb };
  }

  /* ============ 真 3D 判定与导出（ndm=3, ndf=6，真实 x/y/z 坐标） ============
   * 触发：任一节点 z≠0、任一杆件跨越 z、任一 ux…rz 扩展边界分量 (uz/rx/ry)、
   * 任一节点荷载 fz/mx/my。杆件为 3D elasticBeamColumn（双 transf：1:+Z 给
   * 非竖向杆，2:+X 给近竖向杆），杆件横向荷载（局部 +y，与内置同语义）一律
   * 转一致等效节点力；面单元走 ASDShell（真实 3D 坐标，膜截面），应力回填
   * 与 mixed3d 同式。位移 u stride=6，站内力含 N/Vy/Vz/T/My/Mz（S=Vy、M=Mz 兼容）。
   */
  function nzX(n) { return (n && isFinite(n.z)) ? n.z : 0; }
  function isTrue3D(state, opts) {
    var model = (state && state.model) || { nodes: [], members: [], areas: [] };
    var i, n;
    // 新方案（节点含 z，2D 平面为 X-Z）：面外 Y 相关（y 坐标、bc.uy/rx/rz、荷载 fy/mx/mz）才走真 3D；
    // 旧方案（节点无 z，y 为竖向）：沿用旧判据。
    var schemeNew = (model.nodes || []).some(function (t) { return t && isFinite(t.z); });
    function yOut(t) { return schemeNew ? (((t) && isFinite(t.y)) ? t.y : 0) : (((t) && isFinite(t.z)) ? t.z : 0); }
    for (i = 0; i < (model.nodes || []).length; i++) {
      n = model.nodes[i];
      if (Math.abs(yOut(n)) > 1e-9) { return true; }
      var bc = n.bc || {};
      if (schemeNew) { if (bc.uy || bc.rx || bc.rz) { return true; } }
      else if (bc.uz || bc.rx || bc.ry) { return true; }
    }
    var nl;
    var NL = (state && state.nodeLoads) || {};
    for (var k in NL) {
      nl = NL[k] || {};
      if (schemeNew) { if ((nl.fy || 0) || (nl.mx || 0) || (nl.mz || 0)) { return true; } }
      else if ((nl.fz || 0) || (nl.mx || 0) || (nl.my || 0)) { return true; }
    }
    function nb(id) { return (model.nodes || []).find(function (x) { return x.id === id; }); }
    for (i = 0; i < (model.members || []).length; i++) {
      var m = model.members[i], A = nb(m.a), B = nb(m.b);
      if (A && B && Math.abs(yOut(A) - yOut(B)) > 1e-9) { return true; }
    }
    return false;
  }
  function sectionProps3(sec) {
    if (!sec) { return null; }
    if (sec.type === "rect") {
      var b = sec.b, h = sec.h, Ar = b * h, AsR = 5 / 6 * Ar;
      var mx = Math.max(b, h), mn = Math.min(b, h);
      return { A: Ar, Iy: h * Math.pow(b, 3) / 12, Iz: b * Math.pow(h, 3) / 12, J: mx * Math.pow(mn, 3) * (1 / 3 - 0.21 * mn / mx), Asy: AsR, Asz: AsR };
    }
    if (sec.type === "circle") {
      var d = sec.d, A2 = Math.PI * d * d / 4, I2 = Math.PI * Math.pow(d, 4) / 64, AsC = 0.9 * A2;
      return { A: A2, Iy: I2, Iz: I2, J: 2 * I2, Asy: AsC, Asz: AsC };
    }
    if (sec.type === "I") {
      var h2 = sec.h, b2 = sec.b, tw = sec.tw, tf = sec.tf;
      return {
        A: 2 * b2 * tf + (h2 - 2 * tf) * tw,
        Iy: (2 * tf * Math.pow(b2, 3) + (h2 - 2 * tf) * Math.pow(tw, 3)) / 12,
        Iz: (b2 * Math.pow(h2, 3) - (b2 - tw) * Math.pow(h2 - 2 * tf, 3)) / 12,
        J: (2 * b2 * Math.pow(tf, 3) + (h2 - 2 * tf) * Math.pow(tw, 3)) / 3,
        Asy: h2 * tw,
        Asz: (5 / 6) * (2 * b2 * tf)
      };
    }
    if (sec.type === "box") {
      var hb2 = sec.h, bb2 = sec.b, twb2 = sec.tw || sec.t || 0.01, tfb2 = sec.tf || sec.t || twb2;
      var bi2 = Math.max(0, bb2 - 2 * twb2), hi2 = Math.max(0, hb2 - 2 * tfb2);
      var bm2 = Math.max(1e-6, bb2 - twb2), hm2 = Math.max(1e-6, hb2 - tfb2);
      return {
        A: bb2 * hb2 - bi2 * hi2,
        Iy: (hb2 * Math.pow(bb2, 3) - hi2 * Math.pow(bi2, 3)) / 12,
        Iz: (bb2 * Math.pow(hb2, 3) - bi2 * Math.pow(hi2, 3)) / 12,
        J: (2 * twb2 * tfb2 * bm2 * bm2 * hm2 * hm2) / Math.max(bb2 * twb2 + hb2 * tfb2 - twb2 * twb2 - tfb2 * tfb2, 1e-12),
        Asy: 2 * hb2 * twb2,
        Asz: 2 * bb2 * tfb2
      };
    }
    if (sec.type === "pipe") {
      var dp2 = sec.d, tp2 = Math.min(sec.t || 0.008, dp2 * 0.49), di2 = Math.max(0, dp2 - 2 * tp2);
      var Ap2 = Math.PI * (dp2 * dp2 - di2 * di2) / 4, AsP = 0.5 * Ap2;
      var Ip2 = Math.PI * (Math.pow(dp2, 4) - Math.pow(di2, 4)) / 64;
      return { A: Ap2, Iy: Ip2, Iz: Ip2, J: 2 * Ip2, Asy: AsP, Asz: AsP };
    }
    return null;
  }
  function beamAxesX(ax, ay, az, bx, by, bz) {
    var ex = bx - ax, ey = by - ay, ez = bz - az;
    var L = Math.hypot(ex, ey, ez) || 1;
    ex /= L; ey /= L; ez /= L;
    var yx, yy, yz;
    if (Math.abs(ez) <= 0.99) {
      var s = ez;
      yx = 0 - s * ex; yy = 0 - s * ey; yz = 1 - s * ez;
    } else {
      var up = [0, 1, 0];
      if (Math.abs(ex * up[0] + ey * up[1] + ez * up[2]) > 0.99) { up = [1, 0, 0]; }
      yx = up[1] * ez - up[2] * ey; yy = up[2] * ex - up[0] * ez; yz = up[0] * ey - up[1] * ex;
      // 与 solver.js beamAxes3D 严格一致：竖柱无论下→上或上→下建模，+y 始终指向 +X
      if (ez < 0) { yx = -yx; yy = -yy; yz = -yz; }
    }
    var yl = Math.hypot(yx, yy, yz) || 1;
    yx /= yl; yy /= yl; yz /= yl;
    return { x: [ex, ey, ez], y: [yx, yy, yz], z: [ey * yz - ez * yy, ez * yx - ex * yz, ex * yy - ey * yx], L: L, vertical: Math.abs(ez) > 0.99 };
  }
  function quadSubCells3D(corners, nx, ny) {
    var cells = [], grid = [], r, c;
    for (r = 0; r <= ny; r++) {
      grid[r] = [];
      for (c = 0; c <= nx; c++) {
        var s = c / nx, t = r / ny, d;
        var p = [0, 0, 0];
        for (d = 0; d < 3; d++) {
          p[d] = (1 - s) * (1 - t) * corners[0][d] + s * (1 - t) * corners[1][d] + s * t * corners[2][d] + (1 - s) * t * corners[3][d];
        }
        grid[r][c] = p;
      }
    }
    for (r = 0; r < ny; r++) {
      for (c = 0; c < nx; c++) {
        cells.push([r * (nx + 1) + c, r * (nx + 1) + c + 1, (r + 1) * (nx + 1) + c + 1, (r + 1) * (nx + 1) + c]);
      }
    }
    return { grid: grid, cells: cells };
  }

  function exportMetaTrue3D(state, opts) {
    opts = opts || {};
    var model = state.model || { nodes: [], members: [], areas: [] };
    var D = state.D || {};
    var nodeById = function (id) { return (model.nodes || []).find(function (n) { return n.id === id; }); };
    var all = [], reg = {};
    function ensureNode(x, y, z) {
      var zz = isFinite(z) ? z : 0;
      var k = (Math.round(x * 1e6) / 1e6) + "," + (Math.round(y * 1e6) / 1e6) + "," + (Math.round(zz * 1e6) / 1e6);
      if (reg[k] !== undefined) { return reg[k]; }
      reg[k] = all.length; all.push([x, y, zz]); return reg[k];
    }
    var idx = {};
    (model.nodes || []).forEach(function (n) { idx[n.id] = ensureNode(n.x, nyX(n), nzX(n)); });

    var secMap = {}, sections = [];
    function secTagOf(E, nu, t, kind) {
      var e2 = E, n2 = (nu == null ? 0.2 : nu);
      if (kind === "strain" || kind === "shell-thick") { e2 = E / (1 - n2 * n2); n2 = n2 / (1 - n2); }
      var k = e2.toPrecision(12) + "|" + n2.toPrecision(12) + "|" + t.toPrecision(12);
      if (!secMap[k]) { secMap[k] = sections.length + 1; sections.push({ tag: secMap[k], E: e2, nu: n2, t: t }); }
      return secMap[k];
    }
    var sm3 = _getSolverMeshMod();
    var gH3 = _resolveHmaxX(D), am3 = clampInt(D.AMESH != null ? D.AMESH : 2, 1, 50);
    function effAreaDivT(a) {
      var pts = (a.nodes || []).map(nodeById).filter(Boolean).map(function (n) { return [n.x, nyX(n), nzX(n)]; });
      if (sm3 && sm3.computeAreaDivSpec) {
        return sm3.computeAreaDivSpec(pts, (state.areaDiv || {})[a.id], gH3, am3);
      }
      var nx = am3, ny = am3, o = (state.areaDiv || {})[a.id];
      if (o) { nx = clampInt(o.nx || nx, 1, 50); ny = clampInt(o.ny || ny, 1, 50); }
      return { nx: nx, ny: ny, hmaxUsed: 0 };
    }
    var meshPlan3 = (sm3 && sm3.buildConformingMeshPlan) ? sm3.buildConformingMeshPlan(
      model, nodeById,
      function (n) { return [n.x, nyX(n), nzX(n)]; },
      function (a, P3) { return sm3.computeAreaDivSpec(P3, (state.areaDiv || {})[a.id], gH3, am3); },
      function (m) {
        var nA = nodeById(m.a), nB = nodeById(m.b);
        var L = (nA && nB) ? Math.hypot(nB.x - nA.x, nyX(nB) - nyX(nA), nzX(nB) - nzX(nA)) : (m.L || 0);
        return effFrameDiv(state, m.id, L);
      }
    ) : null;
    var quads = [], areaGrid = {};
    (model.areas || []).forEach(function (a) {
      if (!a || a.etype === "slab") { return; }
      var corners = a.nodes.map(nodeById).filter(Boolean);
      if (corners.length < 3) { return; }
      var mat = (state.areaMat || {})[a.id] || { E: 3.0e7, nu: 0.2 };
      var sec = (state.areaSec || {})[a.id] || {};
      var t = Math.max(1e-6, sec.t || 0.2);
      var stag = secTagOf(mat.E, mat.nu == null ? 0.2 : mat.nu, t, sec.kind);
      var dv = (meshPlan3 && meshPlan3.areaPlan[a.id]) || effAreaDivT(a), nx = dv.nx, ny = dv.ny;
      if (corners.length >= 4) {
        var P = [corners[0], corners[1], corners[2], corners[3]].map(function (n) { return [n.x, nyX(n), nzX(n)]; });
        var us = dv.us, vs = dv.vs;
        if (!us || us.length < 2) { us = []; for (var u3i = 0; u3i <= nx; u3i++) { us.push(u3i / nx); } }
        if (!vs || vs.length < 2) { vs = []; for (var v3i = 0; v3i <= ny; v3i++) { vs.push(v3i / ny); } }
        nx = us.length - 1; ny = vs.length - 1;
        areaGrid[a.id] = { nx: nx, ny: ny, us: us, vs: vs, P: P, t: t };
        var sub = (sm3 && sm3.quadSubCellsUV) ? sm3.quadSubCellsUV(P, us, vs) : quadSubCells3D(P, nx, ny);
        var gid = [], r, c;
        for (r = 0; r <= ny; r++) {
          gid[r] = [];
          for (c = 0; c <= nx; c++) {
            var onC = (r === 0 && c === 0) ? 0 : (r === 0 && c === nx) ? 1 : (r === ny && c === nx) ? 2 : (r === ny && c === 0) ? 3 : -1;
            gid[r][c] = onC >= 0 ? idx[a.nodes[onC]] : ensureNode(sub.grid[r][c][0], sub.grid[r][c][1], sub.grid[r][c][2]);
          }
        }
        sub.cells.forEach(function (cell) {
          var g = [gid[Math.floor(cell[0] / (nx + 1))][cell[0] % (nx + 1)], gid[Math.floor(cell[1] / (nx + 1))][cell[1] % (nx + 1)],
                   gid[Math.floor(cell[2] / (nx + 1))][cell[2] % (nx + 1)], gid[Math.floor(cell[3] / (nx + 1))][cell[3] % (nx + 1)]];
          var cp = g.map(function (gi) { return [all[gi][0], all[gi][1]]; });
          if (signedArea(cp) < 0) { g = [g[0], g[3], g[2], g[1]]; }
          quads.push({ aid: a.id, etype: a.etype, kind: "q4", g: g, t: t, stag: stag });
        });
      } else {
        // 3D 重心坐标直接插值 x/y/z：竖向/斜三角面在 XY 投影退化时仍能正确细分
        //（拓扑只与 n 有关，用哑元三角形取 tris；角点按权重判定，不用 2D 距离匹配）
        var C3 = [corners[0], corners[1], corners[2]].map(function (n) { return [n.x, nyX(n), nzX(n)]; });
        var topo3 = triSubCells([[0, 0], [1, 0], [0, 1]], nx).tris;
        var wts3 = [], ii3, jj3, kk3;
        for (kk3 = 0; kk3 <= nx; kk3++) {
          for (jj3 = 0; jj3 <= nx - kk3; jj3++) {
            ii3 = nx - jj3 - kk3;
            wts3.push([ii3, jj3, kk3]);
          }
        }
        var gmap = wts3.map(function (w) {
          if (w[0] === nx) { return idx[a.nodes[0]]; }
          if (w[1] === nx) { return idx[a.nodes[1]]; }
          if (w[2] === nx) { return idx[a.nodes[2]]; }
          return ensureNode(
            (C3[0][0] * w[0] + C3[1][0] * w[1] + C3[2][0] * w[2]) / nx,
            (C3[0][1] * w[0] + C3[1][1] * w[1] + C3[2][1] * w[2]) / nx,
            (C3[0][2] * w[0] + C3[1][2] * w[1] + C3[2][2] * w[2]) / nx);
        });
        topo3.forEach(function (tr) {
          var g = [gmap[tr[0]], gmap[tr[1]], gmap[tr[2]]];
          var cp = g.map(function (gi) { return [all[gi][0], all[gi][1]]; });
          if (signedArea(cp) < 0) { g = [g[0], g[2], g[1]]; }
          quads.push({ aid: a.id, etype: a.etype, kind: "cst", g: g, t: t, stag: stag });
        });
      }
    });

    var DEF3 = { col: { EA: 4.5e6, EI: 93750 }, beam: { EA: 4.5e6, EI: 150000 }, user: { EA: 4.5e6, EI: 150000 } };
    var mMods3 = computeMemberModifiersX(model, state, opts);
    var segs = [];
    (model.members || []).forEach(function (m) {
      var A = nodeById(m.a), B = nodeById(m.b);
      if (!A || !B) { return; }
      var ecc = memberEccOf(state, m);
      var dx = (B.x + ecc.eB[0]) - (A.x + ecc.eA[0]);
      var dy = (nyX(B) + ecc.eB[1]) - (nyX(A) + ecc.eA[1]);
      var dz = (nzX(B) + ecc.eB[2]) - (nzX(A) + ecc.eA[2]);
      var L = Math.hypot(dx, dy, dz);
      if (!(L > 1e-9)) { return; }
      var st = (state.memStiff || {})[m.id], mat = (state.memMat || {})[m.id], sec = (state.memSec || {})[m.id];
      var E, Asec, Iy, Iz, J, nu, AsySec = 0, AszSec = 0;
      if (st) { E = 1.0; Asec = st.EA; Iz = st.EI; Iy = st.EI; J = 0.77 * st.EI; nu = 0.3; }
      else if (mat && sec) {
        var p = sectionProps3(sec);
        if (!p) { return; }
        E = mat.E; Asec = p.A; Iy = p.Iy; Iz = p.Iz; J = p.J; nu = (mat.nu == null ? 0.3 : mat.nu);
        AsySec = p.Asy || 0; AszSec = p.Asz || 0;
      }
      else { var d0 = DEF3[m.type] || DEF3.user; E = 1.0; Asec = d0.EA; Iz = d0.EI; Iy = d0.EI; J = 0.77 * d0.EI; nu = 0.3; }
      var G = E / (2 * (1 + nu));
      if (st && st.GA > 0) { AsySec = st.GA / G; AszSec = st.GA / G; }
      else if (!st && !(mat && sec)) { var d0g = DEF3[m.type] || DEF3.user; if (d0g.GA > 0) { AsySec = d0g.GA / G; AszSec = d0g.GA / G; } }
      var ax = beamAxesX(A.x + ecc.eA[0], nyX(A) + ecc.eA[1], nzX(A) + ecc.eA[2], B.x + ecc.eB[0], nyX(B) + ecc.eB[1], nzX(B) + ecc.eB[2]);
      var mod = mMods3[m.id] || { eiFactor: 1, gjFactor: 1, rigidA: 0, rigidB: 0, isCoupling: false };
      var rel = memberReleaseOf(state, m);
      var rA = Math.min(mod.rigidA || 0, 0.25 * L), rB = Math.min(mod.rigidB || 0, 0.25 * L);
      var ts = [], sDiv;
      var plTs3 = meshPlan3 && meshPlan3.memPlan[m.id];
      if (plTs3 && plTs3.length >= 2) {
        for (sDiv = 0; sDiv < plTs3.length; sDiv++) { ts.push(plTs3[sDiv]); }
      } else {
        var nDiv = effFrameDiv(state, m.id, L);
        for (sDiv = 0; sDiv <= nDiv; sDiv++) { ts.push(sDiv / nDiv); }
      }
      if (rA > 1e-4) { ts.push(rA / L); }
      if (rB > 1e-4) { ts.push(1 - rB / L); }
      var gi;
      for (gi = 0; gi < all.length; gi++) {
        var px = all[gi][0] - A.x, py = all[gi][1] - nyX(A), pz = all[gi][2] - nzX(A);
        var proj = px * ax.x[0] + py * ax.x[1] + pz * ax.x[2];
        if (proj <= 1e-7 || proj >= L - 1e-7) { continue; }
        var qx = px - proj * ax.x[0], qy = py - proj * ax.x[1], qz = pz - proj * ax.x[2];
        if (Math.hypot(qx, qy, qz) < 1e-6) { ts.push(proj / L); }
      }
      ts.sort(function (x, y) { return x - y; });
      var tu = [];
      ts.forEach(function (v) { if (!tu.length || v - tu[tu.length - 1] > 1e-7) { tu.push(v); } });
      tu[0] = 0; tu[tu.length - 1] = 1;
      var hasEccM = ecc.hasA || ecc.hasB;
      var ids2 = tu.map(function (tt) {
        if (tt <= 1e-7) { return ensureNode(A.x, nyX(A), nzX(A)); }
        if (tt >= 1 - 1e-7) { return ensureNode(B.x, nyX(B), nzX(B)); }
        // 含杆端偏心时，中间细分节点沿真实偏心轴线 (A+eA) + t*(B+eB - (A+eA)) 布置，避免 OpenSees -jntOffset 把杆件折成曲杆
        var px = (A.x + ecc.eA[0]) + dx * tt;
        var py = (nyX(A) + ecc.eA[1]) + dy * tt;
        var pz = (nzX(A) + ecc.eA[2]) + dz * tt;
        return ensureNode(px, py, pz);
      });
      var maxZm = Math.max(nzX(A), nzX(B));
      for (var k = 0; k + 1 < ids2.length; k++) {
        if (ids2[k] === ids2[k + 1]) { continue; }
        var tMid3 = 0.5 * (tu[k] + tu[k + 1]);
        var xm = tMid3 * L;
        var isRz = (rA > 1e-4 && xm < rA - 1e-6) || (rB > 1e-4 && xm > L - rB + 1e-6);
        var rzMul = isRz ? 100 : 1;
        var isFirst = (k === 0), isLast = (k + 1 === ids2.length - 1);
        var Ause3 = Asec, IyUse3 = Iy, IzUse3 = Iz, Juse3 = J, AsyUse3 = AsySec, AszUse3 = AszSec;
        if (!st && mat && sec && isTaperedSec(sec)) {
          var pTap3 = sectionProps3(sectionAtT(sec, tMid3));
          if (pTap3) { Ause3 = pTap3.A; IyUse3 = pTap3.Iy; IzUse3 = pTap3.Iz; Juse3 = pTap3.J; AsyUse3 = pTap3.Asy || 0; AszUse3 = pTap3.Asz || 0; }
        }
        segs.push({
          mid: m.id, type: m.type, i: ids2[k], j: ids2[k + 1], L: L,
          xa: tu[k] * L, Lsub: (tu[k + 1] - tu[k]) * L, maxZ: maxZm,
          E: E, A: Ause3 * rzMul,
          Iy: IyUse3 * (mod.isCoupling ? (mod.eiFactor || 1) : 1) * rzMul,
          Iz: IzUse3 * (mod.eiFactor || 1) * rzMul,
          G: G, J: Juse3 * (mod.gjFactor || 1) * rzMul, nu: nu, axes: ax,
          Asy: AsyUse3 > 0 ? AsyUse3 * rzMul : 0,
          Asz: AszUse3 > 0 ? AszUse3 * rzMul : 0,
          isFirst: isFirst, isLast: isLast, isRigidZone: isRz,
          relA: (isFirst && rel.startAny) ? { my: rel.startMy, mz: rel.startMz } : null,
          relB: (isLast && rel.endAny) ? { my: rel.endMy, mz: rel.endMz } : null,
          eccA: (isFirst && ecc.hasA) ? ecc.eA : null,
          eccB: (isLast && ecc.hasB) ? ecc.eB : null
        });
      }
    });

    /* 为杆端铰接释放分配独立 OpenSees 副本节点号（1-based，紧接主节点之后） */
    var nextDupTag = all.length + 1;
    var releaseDups = [];
    segs.forEach(function (sg) {
      sg.nodeI = sg.i + 1;
      sg.nodeJ = sg.j + 1;
      if (sg.relA) {
        var dupA = nextDupTag++;
        releaseDups.push({ dupTag: dupA, origAi: sg.i, p: all[sg.i], axes: sg.axes, relMy: sg.relA.my, relMz: sg.relA.mz, maxZ: sg.maxZ });
        sg.nodeI = dupA;
      }
      if (sg.relB) {
        var dupB = nextDupTag++;
        releaseDups.push({ dupTag: dupB, origAi: sg.j, p: all[sg.j], axes: sg.axes, relMy: sg.relB.my, relMz: sg.relB.mz, maxZ: sg.maxZ });
        sg.nodeJ = dupB;
      }
    });

    /* 荷载 → 一致等效节点力（6 分量，按 1-based OpenSees 节点号聚合，并保留 stageZ 供模拟施工加载 3 分层施加） */
    var nodal = {};
    var stagedLoads = [];
    function addN6Tag(xt, fx, fy, fz, mx, my, mz, stageZ) {
      if (!fx && !fy && !fz && !mx && !my && !mz) { return; }
      var e = nodal[xt] || (nodal[xt] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
      e.fx += fx; e.fy += fy; e.fz += fz; e.mx += mx; e.my += my; e.mz += mz;
      stagedLoads.push({ xt: xt, fx: fx, fy: fy, fz: fz, mx: mx, my: my, mz: mz, stageZ: stageZ });
    }
    function addN6(ai, fx, fy, fz, mx, my, mz, stageZ) {
      var zUse = isFinite(stageZ) ? stageZ : (all[ai] ? all[ai][2] : 0);
      addN6Tag(ai + 1, fx, fy, fz, mx, my, mz, zUse);
    }
    Object.keys(idx).forEach(function (mid) {
      var nl = (state.nodeLoads || {})[mid] || {};
      if ((nl.fx || 0) || (nl.fy || 0) || (nl.fz || 0) || (nl.mx || 0) || (nl.my || 0) || (nl.mz || 0)) {
        addN6(idx[mid], nl.fx || 0, nl.fy || 0, nl.fz || 0, nl.mx || 0, nl.my || 0, nl.mz || 0);
      }
    });
    var byMid = {};
    segs.forEach(function (sg) { (byMid[sg.mid] = byMid[sg.mid] || []).push(sg); });
    Object.keys((state.memLoads || {})).forEach(function (mid) {
      var mm = (model.members || []).find(function (x) { return x.id === +mid; });
      var list = byMid[mid] || [];
      if (!mm || !list.length) { return; }
      var Lm = list[0].L, mZ = list[0].maxZ;
      (state.memLoads[mid] || []).forEach(function (ld) {
        var isEnd = (ld.type === "point" && (ld.a <= 1e-9 * Lm || ld.a >= Lm * (1 - 1e-9)));
        if (isEnd) {
          var nm = (ld.a <= 1e-9 * Lm) ? mm.a : mm.b;
          var sg0 = list[0], ax0 = sg0.axes;
          if (nm != null && idx[nm] !== undefined) {
            addN6(idx[nm], ax0.y[0] * ld.P, ax0.y[1] * ld.P, ax0.y[2] * ld.P, 0, 0, 0, mZ);
          }
          return;
        }
        list.forEach(function (sg) {
          if (ld.type === "point" && !(ld.a > sg.xa - 1e-9 * Lm && (ld.a < sg.xa + sg.Lsub - 1e-9 * Lm || sg.xa + sg.Lsub >= Lm - 1e-9 * Lm))) { return; }
          var p = segLoadVector(sg, [ld]);
          var loc = [0, p[1] || 0, 0, 0, 0, p[2] || 0, 0, p[4] || 0, 0, 0, 0, p[5] || 0];
          var ax = sg.axes, R = [ax.x, ax.y, ax.z];
          function toG(lx, ly, lz) {
            return [R[0][0] * lx + R[1][0] * ly + R[2][0] * lz, R[0][1] * lx + R[1][1] * ly + R[2][1] * lz, R[0][2] * lx + R[1][2] * ly + R[2][2] * lz];
          }
          var f1 = toG(loc[0], loc[1], loc[2]), m1 = toG(loc[3], loc[4], loc[5]);
          var f2 = toG(loc[6], loc[7], loc[8]), m2 = toG(loc[9], loc[10], loc[11]);
          // 若存在杆端偏心 jntOffset，附加偏心静力矩 e × F 保持与 solver.js eccMat3D 完全一致
          if (sg.eccA) {
            m1[0] += sg.eccA[1] * f1[2] - sg.eccA[2] * f1[1];
            m1[1] += sg.eccA[2] * f1[0] - sg.eccA[0] * f1[2];
            m1[2] += sg.eccA[0] * f1[1] - sg.eccA[1] * f1[0];
          }
          if (sg.eccB) {
            m2[0] += sg.eccB[1] * f2[2] - sg.eccB[2] * f2[1];
            m2[1] += sg.eccB[2] * f2[0] - sg.eccB[0] * f2[2];
            m2[2] += sg.eccB[0] * f2[1] - sg.eccB[1] * f2[0];
          }
          addN6Tag(sg.nodeI, f1[0], f1[1], f1[2], m1[0], m1[1], m1[2], mZ);
          addN6Tag(sg.nodeJ, f2[0], f2[1], f2[2], m2[0], m2[1], m2[2], mZ);
        });
      });
    });
    function q4shapeT(xi, et) {
      return [(1 - xi) * (1 - et) / 4, (1 + xi) * (1 - et) / 4, (1 + xi) * (1 + et) / 4, (1 - xi) * (1 + et) / 4];
    }
    quads.forEach(function (qc) {
      qc.maxZ = Math.max.apply(null, qc.g.map(function (gi) { return all[gi][2] || 0; }));
      var ld = (state.areaLoads || {})[qc.aid];
      if (!ld || (!ld.qx && !ld.qy && !ld.qz)) { return; }
      var isHorizSlab = qc.g.every(function (gi) { return Math.abs((all[gi][2] || 0) - (all[qc.g[0]][2] || 0)) < 1e-4; });
      var qx = (ld.qx || 0) * (ld.isSurface ? 1.0 : qc.t);
      var qy = (ld.qy || 0) * (ld.isSurface ? 1.0 : qc.t);
      var qz = (ld.qz || 0) * ((ld.isSurface || (qc.etype === "shell" && isHorizSlab)) ? 1.0 : qc.t);
      function triArea3D(p1, p2, p3) {
        var ux = p2[0] - p1[0], uy = p2[1] - p1[1], uz = (p2[2] || 0) - (p1[2] || 0);
        var vx = p3[0] - p1[0], vy = p3[1] - p1[1], vz = (p3[2] || 0) - (p1[2] || 0);
        var cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
        return Math.hypot(cx, cy, cz) / 2;
      }
      if (qc.kind === "q4") {
        var p3c = qc.g.map(function (gi) { return [all[gi][0], all[gi][1], all[gi][2] || 0]; });
        var g = 1 / Math.sqrt(3);
        [[-g, -g, 1], [g, -g, 1], [g, g, 1], [-g, g, 1]].forEach(function (gp) {
          var xi = gp[0], et = gp[1], w = gp[2], NN = q4shapeT(xi, et);
          var dXi = [0, 0, 0], dEt = [0, 0, 0], a;
          for (a = 0; a < 4; a++) {
            var dNx = [-(1 - et) / 4, (1 - et) / 4, (1 + et) / 4, -(1 + et) / 4][a];
            var dNe = [-(1 - xi) / 4, -(1 + xi) / 4, (1 + xi) / 4, (1 - xi) / 4][a];
            dXi[0] += dNx * p3c[a][0]; dXi[1] += dNx * p3c[a][1]; dXi[2] += dNx * p3c[a][2];
            dEt[0] += dNe * p3c[a][0]; dEt[1] += dNe * p3c[a][1]; dEt[2] += dNe * p3c[a][2];
          }
          var cx = dXi[1] * dEt[2] - dXi[2] * dEt[1];
          var cy = dXi[2] * dEt[0] - dXi[0] * dEt[2];
          var cz = dXi[0] * dEt[1] - dXi[1] * dEt[0];
          var det = Math.hypot(cx, cy, cz);
          for (a = 0; a < 4; a++) {
            addN6(qc.g[a], NN[a] * qx * det * w, NN[a] * qy * det * w, NN[a] * qz * det * w, 0, 0, 0, qc.maxZ);
          }
        });
      } else {
        var Ar = triArea3D(all[qc.g[0]], all[qc.g[1]], all[qc.g[2]]);
        for (var a3 = 0; a3 < 3; a3++) { addN6(qc.g[a3], qx * Ar / 3, qy * Ar / 3, qz * Ar / 3, 0, 0, 0, qc.maxZ); }
      }
    });

    var ai2mid = {};
    Object.keys(idx).forEach(function (k) { ai2mid[idx[k]] = k; });
    return {
      kind: "true3d", all: all, idx: idx, ai2mid: ai2mid, sections: sections,
      members: segs, quads: quads, areaGrid: areaGrid,
      nodal: nodal, stagedLoads: stagedLoads, releaseDups: releaseDups, nextAuxTag: nextDupTag,
      nNode: (model.nodes || []).length, nMember: (model.members || []).length, nArea: (model.areas || []).length
    };
  }

  function buildScriptTrue3D(state, opts) {
    opts = opts || {};
    var meta = exportMetaTrue3D(state, opts);
    if (!meta.members.length && !meta.quads.length) { throw new Error("模型为空，无可导出的内容。"); }
    var model = state.model || {};
    var eng3 = resolveEngOptsX(state, opts);

    function bcOfT(modelId) {
      var n = (model.nodes || []).find(function (nn) { return nn.id === modelId; });
      return (n && n.bc) || {};
    }
    var usedT = {};
    (meta.members || []).forEach(function (sg) { usedT[sg.i] = true; usedT[sg.j] = true; });
    (meta.quads || []).forEach(function (qc) { qc.g.forEach(function (gi) { usedT[gi] = true; }); });
    var fixMergeT = {};
    Object.keys(meta.idx).forEach(function (mid) {
      var ai = meta.idx[mid], bc = bcOfT(+mid);
      var e = fixMergeT[ai] || (fixMergeT[ai] = { ux: 0, uy: 0, uz: 0, rx: 0, ry: 0, rz: 0 });
      if (usedT[ai] !== true) { e.ux = 1; e.uy = 1; e.uz = 1; e.rx = 1; e.ry = 1; e.rz = 1; }
      if (bc.ux) { e.ux = 1; } if (bc.uy) { e.uy = 1; } if (bc.uz) { e.uz = 1; }
      if (bc.rx) { e.rx = 1; } if (bc.ry) { e.ry = 1; } if (bc.rz) { e.rz = 1; }
    });

    // 预分配单元号与几何变换号（常规求解与分阶段施工加载共用同一套标签映射）
    var eleTag = 0;
    meta.members.forEach(function (sg) {
      eleTag += 1; sg.eleTag = eleTag; sg.trTag = 1000 + eleTag;
    });
    meta.quads.forEach(function (qc) {
      eleTag += 1; qc.eleTag = eleTag;
    });

    var sp3 = collectSpringsX(model, meta.idx, eng3.soilM, true);
    var diaphragms3 = collectRigidDiaphragmsX(model, meta.all, meta.idx, meta.members, fixMergeT);
    var relDups = meta.releaseDups || [];
    var hasMp3 = relDups.length > 0 || diaphragms3.length > 0;
    meta.soilSpringsApplied = sp3.soilSpringsApplied;
    meta.activeDiaphragms = diaphragms3.length;
    meta.pDeltaEnabled = !!eng3.pDelta;

    // 判定是否走模拟施工加载 3（至少 2 个楼层标高）
    var stageZs = [];
    if (eng3.constructionSim) {
      if (model.storyMeta && Array.isArray(model.storyMeta.stories) && model.storyMeta.stories.length >= 2) {
        stageZs = model.storyMeta.stories.map(function (s) { return Number(s.topElev); }).filter(isFinite).sort(function (a, b) { return a - b; });
      } else {
        var minZ3 = Infinity;
        meta.all.forEach(function (p) { if (p[2] < minZ3) { minZ3 = p[2]; } });
        var zRaw = meta.all.map(function (p) { return p[2]; }).filter(function (z) { return z > minZ3 + 0.05; }).sort(function (a, b) { return a - b; });
        zRaw.forEach(function (z) { if (!stageZs.length || z - stageZs[stageZs.length - 1] > 0.1) { stageZs.push(z); } });
      }
    }
    var useStaged = eng3.constructionSim && stageZs.length >= 2;
    meta.constructionStages = useStaged ? stageZs.length : 0;

    var L = [];
    L.push("# -*- coding: utf-8 -*-");
    L.push("# FrameLab -> xara 导出脚本（真 3D：ndm=3, ndf=6" +
      (eng3.pDelta ? "，二阶 P-Delta" : "，线弹性") +
      (useStaged ? ("，模拟施工加载 3 × " + stageZs.length + " 层") : "") + "）");
    L.push("# 杆段 " + meta.members.length + " / 面剖分子单元 " + meta.quads.length + " / 分析节点 " + meta.all.length +
      " / 刚性隔板 " + diaphragms3.length + " / 释放端 " + relDups.length + " / 土弹簧 " + sp3.soilSpringsApplied);
    L.push("# 单位：m / kN / kN*m / kPa（与 FrameLab 内部一致）；杆件荷载已转一致等效节点力");
    L.push("import os, sys, json");
    L.push("def _bootstrap_dll():");
    L.push("    try:");
    L.push("        import site");
    L.push("        sps = list(site.getsitepackages()) + [site.getusersitepackages()]");
    L.push("    except Exception:");
    L.push("        sps = []");
    L.push("    for sp in sps:");
    L.push("        base = os.path.dirname(os.path.dirname(sp))");
    L.push("        for d in (os.path.join(base, 'Library', 'bin'), os.path.join(base, 'bin'),");
    L.push("                os.path.join(sys.prefix, 'Library', 'bin')):");
    L.push("            if os.path.isdir(d):");
    L.push("                os.environ['PATH'] = d + os.pathsep + os.environ.get('PATH', '')");
    L.push("                try:");
    L.push("                    os.add_dll_directory(d)");
    L.push("                except Exception:");
    L.push("                    pass");
    L.push("_bootstrap_dll()");
    L.push("import xara");

    // 将单阶段或多阶段建模与求解封装为通用函数，确保常规路径与模拟施工加载 3 完全共享同一套单元/约束逻辑
    var nextAuxTag = meta.nextAuxTag || (meta.all.length + 1);
    var nextAuxMat = 90001;
    var nextAuxEle = eleTag + 10000;

    function emitModelLines(lines, indent, zCap) {
      var filterZ = (zCap != null);
      var zLim = filterZ ? (zCap + 0.05) : 1e18;
      var activeAi = {};
      meta.all.forEach(function (p, i) { if (!filterZ || p[2] <= zLim) { activeAi[i] = true; } });
      var activeSegs = meta.members.filter(function (sg) { return !filterZ || (sg.maxZ <= zLim && activeAi[sg.i] && activeAi[sg.j]); });
      var activeQuads = meta.quads.filter(function (qc) { return !filterZ || (qc.maxZ <= zLim && qc.g.every(function (gi) { return activeAi[gi]; })); });
      var usedStage = {};
      activeSegs.forEach(function (sg) { usedStage[sg.i] = true; usedStage[sg.j] = true; });
      activeQuads.forEach(function (qc) { qc.g.forEach(function (gi) { usedStage[gi] = true; }); });

      lines.push(indent + "model = xara.Model(ndm=3, ndf=6)");
      meta.sections.forEach(function (s) {
        lines.push(indent + "model.section('ElasticMembranePlateSection', " + s.tag + ", " + num(s.E) + ", " + num(s.nu) + ", " + num(s.t) + ")");
      });
      meta.all.forEach(function (p, i) {
        if (!activeAi[i]) { return; }
        lines.push(indent + "model.node(" + (i + 1) + ", " + num(p[0]) + ", " + num(p[1]) + ", " + num(p[2]) + ")");
      });
      // 边界约束（未参与当前阶段单元的孤立节点全约束防奇异）
      meta.all.forEach(function (p, i) {
        if (!activeAi[i]) { return; }
        var e = fixMergeT[i];
        if (!usedStage[i]) {
          lines.push(indent + "model.fix(" + (i + 1) + ", 1, 1, 1, 1, 1, 1)");
        } else if (e && (e.ux || e.uy || e.uz || e.rx || e.ry || e.rz)) {
          lines.push(indent + "model.fix(" + (i + 1) + ", " + e.ux + ", " + e.uy + ", " + e.uz + ", " + e.rx + ", " + e.ry + ", " + e.rz + ")");
        }
      });

      var localAuxTag = nextAuxTag;
      var localAuxMat = nextAuxMat;
      var localAuxEle = nextAuxEle;
      var stageMp = false;

      // 杆端铰接释放：同坐标副本节点 + equalDOF(1,2,3) + 局部坐标系 zeroLength(仅耦合未释放转动与扭转)
      var activeDups = relDups.filter(function (rd) { return !filterZ || (rd.maxZ <= zLim && activeAi[rd.origAi]); });
      if (activeDups.length) {
        var kRigidMat = localAuxMat++;
        lines.push(indent + "model.uniaxialMaterial('Elastic', " + kRigidMat + ", 1.0e10)");
        activeDups.forEach(function (rd) {
          lines.push(indent + "model.node(" + rd.dupTag + ", " + num(rd.p[0]) + ", " + num(rd.p[1]) + ", " + num(rd.p[2]) + ")");
          lines.push(indent + "model.equalDOF(" + (rd.origAi + 1) + ", " + rd.dupTag + ", 1, 2, 3)");
          var rotDirs = [4]; // 始终耦合局部扭转自由度，防自转奇异
          if (!rd.relMy) { rotDirs.push(5); }
          if (!rd.relMz) { rotDirs.push(6); }
          var mats = rotDirs.map(function () { return kRigidMat; });
          var ax = rd.axes;
          lines.push(indent + "model.element('zeroLength', " + (localAuxEle++) + ", " + (rd.origAi + 1) + ", " + rd.dupTag +
            ", '-mat', " + mats.join(", ") + ", '-dir', " + rotDirs.join(", ") +
            ", '-orient', " + num(ax.x[0]) + ", " + num(ax.x[1]) + ", " + num(ax.x[2]) + ", " + num(ax.y[0]) + ", " + num(ax.y[1]) + ", " + num(ax.y[2]) + ")");
          stageMp = true;
        });
      }

      // 几何变换（含 PDelta 与 杆端偏心 -jntOffset）
      var trKind = eng3.pDelta ? "'PDelta'" : "'Linear'";
      activeSegs.forEach(function (sg) {
        var ax = sg.axes;
        var extraOff = "";
        if (sg.eccA || sg.eccB) {
          var ea = sg.eccA || [0, 0, 0], eb = sg.eccB || [0, 0, 0];
          extraOff = ", '-jntOffset', " + num(ea[0]) + ", " + num(ea[1]) + ", " + num(ea[2]) + ", " + num(eb[0]) + ", " + num(eb[1]) + ", " + num(eb[2]);
        }
        lines.push(indent + "model.geomTransf(" + trKind + ", " + sg.trTag + ", " + num(ax.y[0]) + ", " + num(ax.y[1]) + ", " + num(ax.y[2]) + extraOff + ")");
      });
      activeSegs.forEach(function (sg) {
        if (sg.Asy > 0 && sg.Asz > 0 && sg.G > 0) {
          // OpenSees 定向 vecxz = ax.y => z_OS = ax.y(Iz_fl/Asy_fl), y_OS = -ax.z(Iy_fl/Asz_fl)
          lines.push(indent + "model.element('ElasticTimoshenkoBeam', " + sg.eleTag + ", " + sg.nodeI + ", " + sg.nodeJ + ", " +
            num(sg.E) + ", " + num(sg.G) + ", " + num(sg.A) + ", " + num(sg.J) + ", " + num(sg.Iz) + ", " + num(sg.Iy) + ", " +
            num(sg.Asz) + ", " + num(sg.Asy) + ", " + sg.trTag + ")");
        } else {
          lines.push(indent + "model.element('elasticBeamColumn', " + sg.eleTag + ", [" + sg.nodeI + ", " + sg.nodeJ + "], " +
            num(sg.A) + ", " + num(sg.E) + ", " + num(sg.G) + ", " + num(sg.J) + ", " + num(sg.Iz) + ", " + num(sg.Iy) + ", " + sg.trTag + ")");
        }
      });
      activeQuads.forEach(function (qc) {
        var tags = qc.g.map(function (gi) { return gi + 1; });
        if (qc.kind === "q4") {
          lines.push(indent + "model.element('ASDShellQ4', " + qc.eleTag + ", [" + tags.join(", ") + "], " + qc.stag + ")");
        } else {
          lines.push(indent + "model.element('ASDShellT3', " + qc.eleTag + ", " + tags.join(", ") + ", " + qc.stag + ")");
        }
      });

      // 节点弹性弹簧与地下室 m 法侧向土弹簧
      sp3.entries.forEach(function (ent) {
        if (!activeAi[ent.ai] || !usedStage[ent.ai]) { return; }
        var pS = meta.all[ent.ai], gTag = localAuxTag++;
        lines.push(indent + "model.node(" + gTag + ", " + num(pS[0]) + ", " + num(pS[1]) + ", " + num(pS[2]) + ")");
        lines.push(indent + "model.fix(" + gTag + ", 1, 1, 1, 1, 1, 1)");
        var mTags = [], dTags = [];
        ent.dofs.forEach(function (dk) {
          var mt = localAuxMat++;
          lines.push(indent + "model.uniaxialMaterial('Elastic', " + mt + ", " + num(dk[1]) + ")");
          mTags.push(mt); dTags.push(dk[0]);
        });
        if (mTags.length) {
          lines.push(indent + "model.element('zeroLength', " + (localAuxEle++) + ", " + gTag + ", " + (ent.ai + 1) +
            ", '-mat', " + mTags.join(", ") + ", '-dir', " + dTags.join(", ") + ")");
        }
      });

      // YJK 刚性楼板隔板（rigidDiaphragm 垂直轴 3=Z）
      diaphragms3.forEach(function (dp) {
        if (filterZ && dp.cz > zLim) { return; }
        var slv = dp.slaves.filter(function (gi) { return activeAi[gi] && usedStage[gi]; });
        if (slv.length < 2) { return; }
        var mTag = localAuxTag++;
        lines.push(indent + "model.node(" + mTag + ", " + num(dp.cx) + ", " + num(dp.cy) + ", " + num(dp.cz) + ")");
        lines.push(indent + "model.fix(" + mTag + ", 0, 0, 1, 1, 1, 0)");
        lines.push(indent + "model.rigidDiaphragm(3, " + mTag + ", " + slv.map(function (gi) { return gi + 1; }).join(", ") + ")");
        stageMp = true;
      });

      return { activeAi: activeAi, activeSegs: activeSegs, activeQuads: activeQuads, stageMp: stageMp };
    }

    L.push("def _gf_to_lf3(gf, xx, xy, xz, yx, yy, yz, zx, zy, zz):");
    L.push("    return [");
    L.push("        gf[0]*xx+gf[1]*xy+gf[2]*xz, -(gf[0]*zx+gf[1]*zy+gf[2]*zz), gf[0]*yx+gf[1]*yy+gf[2]*yz,");
    L.push("        gf[3]*xx+gf[4]*xy+gf[5]*xz, -(gf[3]*zx+gf[4]*zy+gf[5]*zz), gf[3]*yx+gf[4]*yy+gf[5]*yz,");
    L.push("        gf[6]*xx+gf[7]*xy+gf[8]*xz, -(gf[6]*zx+gf[7]*zy+gf[8]*zz), gf[6]*yx+gf[7]*yy+gf[8]*yz,");
    L.push("        gf[9]*xx+gf[10]*xy+gf[11]*xz, -(gf[9]*zx+gf[10]*zy+gf[11]*zz), gf[9]*yx+gf[10]*yy+gf[11]*yz,");
    L.push("    ]");
    if (!useStaged) {
      var stInfo = emitModelLines(L, "", null);
      L.push("model.pattern('Plain', 1, 'Linear')");
      Object.keys(meta.nodal).forEach(function (xtStr) {
        var e = meta.nodal[xtStr], xt = +xtStr;
        if (!e.fx && !e.fy && !e.fz && !e.mx && !e.my && !e.mz) { return; }
        L.push("model.load(" + xt + ", " + num(e.fx) + ", " + num(e.fy) + ", " + num(e.fz) + ", " + num(e.mx) + ", " + num(e.my) + ", " + num(e.mz) + ", pattern=1)");
      });
      var useGen = stInfo.stageMp || eng3.pDelta || sp3.entries.length > 0;
      L.push("model.system(" + (useGen ? "'BandGeneral'" : "'BandSPD'") + ")");
      L.push("model.numberer('RCM')");
      L.push("model.constraints(" + (stInfo.stageMp ? "'Transformation'" : "'Plain'") + ")");
      if (eng3.pDelta) {
        L.push("model.test('NormDispIncr', 1e-8, 12)");
        L.push("model.integrator('LoadControl', 0.5)");
        L.push("model.algorithm('Newton')");
      } else {
        L.push("model.integrator('LoadControl', 1.0)");
        L.push("model.algorithm('Linear')");
      }
      L.push("model.analysis('Static')");
      L.push("out = {'analyze': None, 'ok': False, 'error': None, 'pDelta': {'enabled': " + (eng3.pDelta ? "True" : "False") + "}, 'soilSpringsApplied': " + sp3.soilSpringsApplied + ", 'activeDiaphragms': " + diaphragms3.length + ", 'disps': {}, 'reactions': {}, 'beams': {}, 'conts': {}}");
      L.push("try:");
      L.push("    out['analyze'] = int(model.analyze(" + (eng3.pDelta ? 2 : 1) + "))");
      L.push("    model.reactions()");
      for (var qi = 0; qi < meta.all.length; qi++) {
        var xt2 = qi + 1;
        L.push("    out['disps'][" + xt2 + "] = [float(v) for v in model.nodeDisp(" + xt2 + ")]");
        L.push("    out['reactions'][" + xt2 + "] = [float(v) for v in model.nodeReaction(" + xt2 + ")]");
      }
      meta.members.forEach(function (sg) {
        var ax = sg.axes;
        L.push("    out['beams'][" + sg.eleTag + "] = [float(v) for v in _gf_to_lf3(model.eleResponse(" + sg.eleTag + ", 'globalForce'), " +
          num(ax.x[0]) + ", " + num(ax.x[1]) + ", " + num(ax.x[2]) + ", " +
          num(ax.y[0]) + ", " + num(ax.y[1]) + ", " + num(ax.y[2]) + ", " +
          num(ax.z[0]) + ", " + num(ax.z[1]) + ", " + num(ax.z[2]) + ")]");
      });
      meta.quads.forEach(function (qc) {
        L.push("    out['conts'][" + qc.eleTag + "] = [float(v) for v in model.eleResponse(" + qc.eleTag + ", 'stresses')]");
      });
      L.push("    out['ok'] = (out['analyze'] == 0)");
      L.push("    if out['analyze'] != 0:");
      L.push("        out['error'] = 'analyze returned ' + str(out['analyze'])");
      L.push("except Exception as _ex:");
      L.push("    out['ok'] = False");
      L.push("    out['error'] = str(_ex)");
    } else {
      // 模拟施工加载 3：逐层建模型、逐层施加工况荷载、增量叠加位移/内力/应力/反力（高层每层施工自动找平）
      L.push("out = {'analyze': 0, 'ok': False, 'error': None, 'pDelta': {'enabled': " + (eng3.pDelta ? "True" : "False") + "}, 'soilSpringsApplied': " + sp3.soilSpringsApplied + ", 'activeDiaphragms': " + diaphragms3.length + ", 'constructionSim': {'enabled': True, 'stages': " + stageZs.length + "}, 'disps': {}, 'reactions': {}, 'beams': {}, 'conts': {}}");
      L.push("def _acc_vec(dst, key, vals):");
      L.push("    if key not in dst:");
      L.push("        dst[key] = [float(v) for v in vals]");
      L.push("    else:");
      L.push("        cur = dst[key]");
      L.push("        for i in range(min(len(cur), len(vals))): cur[i] += float(vals[i])");
      L.push("try:");
      L.push("    stages_ok = 0");
      for (var si = 0; si < stageZs.length; si++) {
        var zCap = stageZs[si];
        var zPrev = si === 0 ? -1e9 : stageZs[si - 1];
        L.push("    # ---- 施工阶段 " + (si + 1) + " / " + stageZs.length + " (z <= " + zCap.toFixed(3) + " m) ----");
        var stS = emitModelLines(L, "    ", zCap);
        // 汇总本阶段新增荷载
        var stageNodal = {};
        (meta.stagedLoads || []).forEach(function (ld) {
          var inStage = (si === 0) ? (ld.stageZ <= zCap + 0.05) : (ld.stageZ > zPrev + 0.05 && ld.stageZ <= zCap + 0.05);
          if (!inStage) { return; }
          var e = stageNodal[ld.xt] || (stageNodal[ld.xt] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
          e.fx += ld.fx; e.fy += ld.fy; e.fz += ld.fz; e.mx += ld.mx; e.my += ld.my; e.mz += ld.mz;
        });
        L.push("    model.pattern('Plain', 1, 'Linear')");
        var hasStgLoad = false;
        Object.keys(stageNodal).forEach(function (xtStr) {
          var e = stageNodal[xtStr], xt = +xtStr;
          if (!e.fx && !e.fy && !e.fz && !e.mx && !e.my && !e.mz) { return; }
          hasStgLoad = true;
          L.push("    model.load(" + xt + ", " + num(e.fx) + ", " + num(e.fy) + ", " + num(e.fz) + ", " + num(e.mx) + ", " + num(e.my) + ", " + num(e.mz) + ", pattern=1)");
        });
        if (!hasStgLoad) {
          L.push("    stages_ok += 1");
          continue;
        }
        var useGenS = stS.stageMp || eng3.pDelta || sp3.entries.length > 0;
        L.push("    model.system(" + (useGenS ? "'BandGeneral'" : "'BandSPD'") + ")");
        L.push("    model.numberer('RCM')");
        L.push("    model.constraints(" + (stS.stageMp ? "'Transformation'" : "'Plain'") + ")");
        if (eng3.pDelta) {
          L.push("    model.test('NormDispIncr', 1e-8, 12)");
          L.push("    model.integrator('LoadControl', 0.5)");
          L.push("    model.algorithm('Newton')");
        } else {
          L.push("    model.integrator('LoadControl', 1.0)");
          L.push("    model.algorithm('Linear')");
        }
        L.push("    model.analysis('Static')");
        L.push("    _rc = int(model.analyze(" + (eng3.pDelta ? 2 : 1) + "))");
        L.push("    if _rc != 0: raise RuntimeError('stage " + (si + 1) + " analyze=' + str(_rc))");
        L.push("    model.reactions()");
        L.push("    stages_ok += 1");
        Object.keys(stS.activeAi).forEach(function (aiStr) {
          var xtS = (+aiStr) + 1;
          L.push("    _acc_vec(out['disps'], " + xtS + ", model.nodeDisp(" + xtS + "))");
          L.push("    _acc_vec(out['reactions'], " + xtS + ", model.nodeReaction(" + xtS + "))");
        });
        stS.activeSegs.forEach(function (sg) {
          var ax = sg.axes;
          L.push("    _acc_vec(out['beams'], " + sg.eleTag + ", _gf_to_lf3(model.eleResponse(" + sg.eleTag + ", 'globalForce'), " +
            num(ax.x[0]) + ", " + num(ax.x[1]) + ", " + num(ax.x[2]) + ", " +
            num(ax.y[0]) + ", " + num(ax.y[1]) + ", " + num(ax.y[2]) + ", " +
            num(ax.z[0]) + ", " + num(ax.z[1]) + ", " + num(ax.z[2]) + "))");
        });
        stS.activeQuads.forEach(function (qc) {
          L.push("    _acc_vec(out['conts'], " + qc.eleTag + ", model.eleResponse(" + qc.eleTag + ", 'stresses'))");
        });
      }
      L.push("    out['ok'] = (stages_ok == " + stageZs.length + ")");
      L.push("except Exception as _ex:");
      L.push("    out['ok'] = False");
      L.push("    out['error'] = str(_ex)");
    }

    L.push("print('FRAMELAB_JSON_BEGIN')");
    L.push("print(json.dumps(out))");
    L.push("print('FRAMELAB_JSON_END')");
    return { script: L.join("\n") + "\n", meta: meta, kind: meta.kind, ndf: 6 };
  }

  function buildSegStationsX(sg, memLoads, baseN) {
    var N = baseN || 12, Ls = sg.Lsub || 0, xa = sg.xa || 0;
    var loads = (memLoads && memLoads[sg.mid]) || null;
    var hasExtra = false, extra = [];
    if (loads && loads.length && Ls > 1e-9) {
      for (var i = 0; i < loads.length; i++) {
        var ld = loads[i];
        if (!ld) { continue; }
        if (ld.type === "point") {
          var tP = (ld.a || 0) - xa;
          if (tP > 1e-6 && tP < Ls - 1e-6) {
            extra.push(Math.max(0, tP - 1e-6), tP, Math.min(Ls, tP + 1e-6));
            hasExtra = true;
          }
        } else if (ld.type === "trap") {
          var tC = (ld.c || 0) - xa, tD = (ld.d || 0) - xa;
          if (tC > 1e-6 && tC < Ls - 1e-6) { extra.push(tC); hasExtra = true; }
          if (tD > 1e-6 && tD < Ls - 1e-6) { extra.push(tD); hasExtra = true; }
        }
      }
    }
    var ts = [];
    for (var k = 0; k <= N; k++) { ts.push(Ls * k / N); }
    if (!hasExtra) { return ts; }
    for (var j = 0; j < extra.length; j++) { ts.push(extra[j]); }
    ts.sort(function (a, b) { return a - b; });
    var out = [ts[0]];
    for (var m = 1; m < ts.length; m++) {
      if (ts[m] - out[out.length - 1] > 5e-7) { out.push(ts[m]); }
    }
    out[0] = 0; out[out.length - 1] = Ls;
    return out;
  }

  function importResultsTrue3D(res, meta, state) {
    if (!res || !res.ok) { throw new Error("xara 求解失败：" + ((res && res.error) || "未知错误")); }
    var model = (state && state.model) || { nodes: [], members: [], areas: [] };
    var all = meta.all.map(function (p) { return [p[0], p[2]]; });
    var all3 = meta.all;
    var u = new Array(all.length * 6).fill(0);
    Object.keys(res.disps || {}).forEach(function (xt) {
      var ai = (+xt) - 1, d = res.disps[xt] || [];
      if (ai < 0 || ai >= all.length) { return; }
      u[6 * ai] = d[0] || 0; u[6 * ai + 1] = d[1] || 0; u[6 * ai + 2] = d[2] || 0;
      u[6 * ai + 3] = d[3] || 0; u[6 * ai + 4] = d[4] || 0; u[6 * ai + 5] = d[5] || 0;
    });
    var idx = {};
    Object.keys(meta.idx || {}).forEach(function (mid) { idx[mid] = meta.idx[mid]; });
    var memLoads = (state && state.memLoads) || {};
    var elems = [], byMember = {}, maxM = 0, maxV = 0, maxN = 0, maxT = 0;
    (meta.members || []).forEach(function (sg) {
      var f = (res.beams || {})[sg.eleTag];
      if (!f || f.length < 12) { return; }
      // 定向映射（见 buildScriptTrue3D）：z_OS=my_y、y_OS=-my_z，故
      // my_Vy=OS_Vz=f2、my_Vz=-OS_Vy=-f1、my_My=OS_Mz=f5、my_Mz=-OS_My=-f4
      var N1 = f[0], Vy1 = f[2], Vz1 = -f[1], T1 = f[3], My1 = f[5], Mz1 = -f[4];
      var m = (model.members || []).find(function (mm) { return mm.id === sg.mid; });
      var el = {
        key: sg.mid, member: m || { id: sg.mid, L: sg.L }, a: sg.i, b: sg.j,
        xa: sg.xa, Lsub: sg.Lsub, axial: -N1, torsion: T1, forces: [], fromXara: true
      };
      maxN = Math.max(maxN, Math.abs(el.axial)); maxT = Math.max(maxT, Math.abs(T1));
      var pseg = segLoadVector(sg, memLoads[sg.mid] || []);
      var Vy1a = Vy1 - (pseg[1] || 0), Mz1a = Mz1 - (pseg[2] || 0);
      var stTsT3 = buildSegStationsX(sg, memLoads, 12);
      for (var k = 0; k < stTsT3.length; k++) {
        var t = stTsT3[k];
        var R2 = segResultants(sg.mid, sg.L, sg.xa, sg.xa + t, memLoads);
        var Vy = Vy1a + R2.A;
        var J = (sg.xa + t) * R2.A - R2.Bb;
        var Mz = -(Mz1a - Vy1a * t - J);
        // 与内置求解同式：右手系下 My 取 + 号（见 solver solve3D 注释），否则子单元交界跳变
        var My = -(My1 + Vz1 * t);
        // M2=My(绕局部2轴), M3=Mz(绕局部3轴)；M/S 仅 2D 兼容别名，3D 显示用 M2/M3
        el.forces.push({ t: t, S: Vy, M: Mz, Vy: Vy, Vz: Vz1, My: My, Mz: Mz, T: T1, V2: Vy, V3: Vz1, M2: My, M3: Mz });
        maxM = Math.max(maxM, Math.abs(Mz), Math.abs(My)); maxV = Math.max(maxV, Math.abs(Vy), Math.abs(Vz1));
      }
      elems.push(el);
      if (!byMember[el.key]) { byMember[el.key] = []; }
      byMember[el.key].push(el);
    });
    Object.keys(byMember).forEach(function (k) {
      byMember[k].sort(function (a, b) { return a.xa - b.xa; });
    });
    var areaElems = [], areaNodal = [], maxVM = 0, maxSX = 0;
    function nodalAcc(i) {
      if (!areaNodal[i]) { areaNodal[i] = { sx: 0, sz: 0, txz: 0, vm: 0, s1: 0, nx: 0, n: 0, sy: 0, txy: 0, nz: 0, nxz: 0, ny: 0, nxy: 0 }; }
      return areaNodal[i];
    }
    (meta.quads || []).forEach(function (qc) {
      var s = (res.conts || {})[qc.eleTag];
      if (!s || s.length < 8) { return; }
      var nGP = Math.floor(s.length / 8), k, Nxx = 0, Nyy = 0, Nxy = 0, Mxx = 0, Myy = 0, Mxy = 0, Vx = 0, Vy = 0;
      for (k = 0; k < nGP; k++) {
        Nyy += s[8 * k] || 0; Nxx += s[8 * k + 1] || 0; Nxy += s[8 * k + 2] || 0;
        Myy += -(s[8 * k + 3] || 0); Mxx += -(s[8 * k + 4] || 0); Mxy += s[8 * k + 5] || 0;
        Vy += s[8 * k + 6] || 0; Vx += -(s[8 * k + 7] || 0);
      }
      var sx = Nxx / nGP / qc.t, sy = Nyy / nGP / qc.t, txy = -Nxy / nGP / qc.t;
      var mx = Mxx / nGP, my = Myy / nGP, mxy = Mxy / nGP, vx = Vx / nGP, vy = Vy / nGP;
      var avg = (sx + sy) / 2, R = Math.hypot((sx - sy) / 2, txy);
      var s1 = avg + R, s2 = avg - R;
      var vm = Math.sqrt(sx * sx - sx * sy + sy * sy + 3 * txy * txy);
      var ae = {
        aid: qc.aid, etype: qc.etype, kind: qc.kind, g: qc.g.slice(), B: null, Dmat: null, t: qc.t,
        s: {
          sx: sx, sy: sy, sz: sy, txy: txy, txz: txy, s1: s1, s2: s2, vm: vm,
          nx: sx * qc.t, ny: sy * qc.t, nz: sy * qc.t, nxy: txy * qc.t, nxz: txy * qc.t,
          mx: mx, my: my, mxy: mxy, vx: vx, vy: vy
        },
        cx: 0, cy: 0, fromXara: true
      };
      qc.g.forEach(function (gi) { ae.cx += all[gi][0]; ae.cy += all[gi][1]; });
      ae.cx /= qc.g.length; ae.cy /= qc.g.length;
      maxVM = Math.max(maxVM, Math.abs(vm)); maxSX = Math.max(maxSX, Math.abs(sx), Math.abs(sy));
      qc.g.forEach(function (gi) {
        var acc = nodalAcc(gi);
        acc.sx += sx; acc.sy += sy; acc.sz += sy; acc.txy += txy; acc.txz += txy;
        acc.vm += vm; acc.s1 += s1; acc.nx += sx * qc.t; acc.ny += sy * qc.t; acc.nz += sy * qc.t;
        acc.nxy += txy * qc.t; acc.nxz += txy * qc.t; acc.n++;
      });
      areaElems.push(ae);
    });
    // 汇总支座反力（与 solver.js ana.reactions 结构一致）
    var rxSum = 0, rySum = 0, rzSum = 0, reactByNode = {};
    var nodes = model.nodes || [];
    nodes.forEach(function (n) {
      var ai = idx[n.id], bc = n.bc || {};
      if (ai === undefined) { return; }
      var rv = (res.reactions || {})[ai + 1] || [];
      var rvx = bc.ux ? (rv[0] || 0) : 0, rvy = bc.uy ? (rv[1] || 0) : 0, rvz = bc.uz ? (rv[2] || 0) : 0;
      var rmx = bc.rx ? (rv[3] || 0) : 0, rmy = bc.ry ? (rv[4] || 0) : 0, rmz = bc.rz ? (rv[5] || 0) : 0;
      if (bc.ux || bc.uy || bc.uz || bc.rx || bc.ry || bc.rz) {
        rxSum += rvx; rySum += rvy; rzSum += rvz;
        reactByNode[n.id] = { rx: rvx, ry: rvy, rz: rvz, mx: rmx, my: rmy, mz: rmz };
      }
    });
    var maxDisp = 0;
    for (var i2 = 0; i2 < all.length; i2++) { maxDisp = Math.max(maxDisp, Math.hypot(u[6 * i2], u[6 * i2 + 1], u[6 * i2 + 2])); }
    var hasZ = nodes.some(function (n) { return Math.abs(nzX(n)) > 1e-9; });
    var hl = nodes.map(function (n) { return hasZ ? nzX(n) : nyX(n); });
    var hmax = hl.length ? Math.max.apply(null, hl) : 0;
    var roof = 0, nr = 0;
    nodes.forEach(function (n) {
      var h = hasZ ? nzX(n) : nyX(n);
      if (Math.abs(h - hmax) < 1e-6 && idx[n.id] !== undefined) { roof += u[6 * idx[n.id]]; nr++; }
    });
    roof = nr ? roof / nr : 0;
    return {
      nodes: nodes, all: all, all3: all3, elems: elems, u: u, ok: true, idx: idx, byMember: byMember,
      areaElems: areaElems, areaNodal: areaNodal, areaGrid: meta.areaGrid || {},
      shellCuts: [], cutResults: {}, dof: 6, is3D: true,
      pDelta: res.pDelta || { enabled: !!meta.pDeltaEnabled },
      soilSpringsApplied: res.soilSpringsApplied != null ? res.soilSpringsApplied : (meta.soilSpringsApplied || 0),
      activeDiaphragms: res.activeDiaphragms != null ? res.activeDiaphragms : (meta.activeDiaphragms || 0),
      constructionSim: res.constructionSim || (meta.constructionStages ? { enabled: true, stages: meta.constructionStages } : null),
      reactions: { rx: rxSum, ry: rySum, rz: rzSum, byNode: reactByNode },
      fromXara: true, xaraLog: res,
      res: { roof: roof * 1000, maxDisp: maxDisp * 1000, maxM: maxM, maxV: maxV, maxN: maxN, maxT: maxT, maxVM: maxVM, maxSX: maxSX, nNode: nodes.length, nMember: (model.members || []).length, nArea: (model.areas || []).length }
    };
  }

  function exportMeta3D(state, opts) {
    opts = opts || {};
    var model = state.model || { nodes: [], members: [], areas: [] };
    var D = state.D || {};
    var nodeById = function (id) { return (model.nodes || []).find(function (n) { return n.id === id; }); };
    var all = [], reg = {};
    function ensureNode(x, y) {
      var k = (Math.round(x * 1e6) / 1e6) + "," + (Math.round(y * 1e6) / 1e6);
      if (reg[k] !== undefined) { return reg[k]; }
      reg[k] = all.length; all.push([x, y]); return reg[k];
    }
    var idx = {};
    (model.nodes || []).forEach(function (n) { idx[n.id] = ensureNode(n.x, nvX(n)); });

    // 截面去重：(E,nu,t)；平面应变折算为等效平面应力
    var secMap = {}, sections = [];
    function secTagOf(E, nu, t, kind) {
      var e2 = E, n2 = (nu == null ? 0.2 : nu);
      if (kind === "strain" || kind === "shell-thick") { e2 = E / (1 - n2 * n2); n2 = n2 / (1 - n2); }
      var k = e2.toPrecision(12) + "|" + n2.toPrecision(12) + "|" + t.toPrecision(12);
      if (!secMap[k]) { secMap[k] = sections.length + 1; sections.push({ tag: secMap[k], E: e2, nu: n2, t: t }); }
      return secMap[k];
    }

    // 连续体剖分（与 2D/3D 统一遵循 computeAreaDivSpec：单面覆写 > 全局 HMAX > 全局 AMESH）
    var smM3 = _getSolverMeshMod();
    var gHM3 = _resolveHmaxX(D), amM3 = clampInt(D.AMESH != null ? D.AMESH : 2, 1, 50);
    function effAreaDiv3(a) {
      var pts = (a.nodes || []).map(nodeById).filter(Boolean).map(function (n) { return [n.x, 0, nvX(n)]; });
      if (smM3 && smM3.computeAreaDivSpec) {
        return smM3.computeAreaDivSpec(pts, (state.areaDiv || {})[a.id], gHM3, amM3);
      }
      var nx = amM3, ny = amM3, o = (state.areaDiv || {})[a.id];
      if (o) { nx = clampInt(o.nx || nx, 1, 50); ny = clampInt(o.ny || ny, 1, 50); }
      var hUse = (o && o.hmax > 0) ? o.hmax : ((!o || !(o.nx > 0 || o.ny > 0)) && gHM3 > 0 ? gHM3 : 0);
      if (hUse > 0 && pts.length >= 2) {
        var Lmax = 0, i;
        for (i = 0; i < pts.length; i++) {
          var p = pts[i], q = pts[(i + 1) % pts.length];
          Lmax = Math.max(Lmax, Math.hypot(q[0] - p[0], q[2] - p[2]));
        }
        if (Lmax > 0) { var k = Math.min(50, Math.ceil(Lmax / hUse)); nx = Math.max(nx, k); ny = Math.max(ny, k); }
      }
      return { nx: nx, ny: ny };
    }
    var quads = [], areaGrid = {};
    (model.areas || []).forEach(function (a) {
      if (!a || a.etype === "slab") { return; }
      var corners = a.nodes.map(nodeById).filter(Boolean);
      if (corners.length < 3) { return; }
      if (corners.length === 3) {
        throw new Error("混合模型的三角形面单元（面" + a.id + "）暂不支持 3D 路径：OpenSeesRT 的 ASDShellT3 单元在细分网格下偏软约 2~3 倍（已实测），为保正确请改为四边形面，或使用内置求解器。");
      }
      var mat = (state.areaMat || {})[a.id] || { E: 3.0e7, nu: 0.2 };
      var sec = (state.areaSec || {})[a.id] || {};
      var t = Math.max(1e-6, sec.t || 0.2);
      var stag = secTagOf(mat.E, mat.nu == null ? 0.2 : mat.nu, t, sec.kind);
      var dv = effAreaDiv3(a), nx = dv.nx, ny = dv.ny;
      if (corners.length >= 4) {
        var P = [corners[0], corners[1], corners[2], corners[3]].map(function (n) { return [n.x, nvX(n)]; });
        areaGrid[a.id] = { nx: nx, ny: ny, P: P, t: t };
        var sub = quadSubCells(P, nx, ny), gid = [], r, c;
        for (r = 0; r <= ny; r++) {
          gid[r] = [];
          for (c = 0; c <= nx; c++) {
            var onC = (r === 0 && c === 0) ? 0 : (r === 0 && c === nx) ? 1 : (r === ny && c === nx) ? 2 : (r === ny && c === 0) ? 3 : -1;
            gid[r][c] = onC >= 0 ? idx[a.nodes[onC]] : ensureNode(sub.grid[r][c][0], sub.grid[r][c][1]);
          }
        }
        sub.cells.forEach(function (cell) {
          var g = [gid[Math.floor(cell[0] / (nx + 1))][cell[0] % (nx + 1)], gid[Math.floor(cell[1] / (nx + 1))][cell[1] % (nx + 1)],
                   gid[Math.floor(cell[2] / (nx + 1))][cell[2] % (nx + 1)], gid[Math.floor(cell[3] / (nx + 1))][cell[3] % (nx + 1)]];
          var cp = g.map(function (gi) { return all[gi]; });
          if (signedArea(cp) < 0) { g = [g[0], g[3], g[2], g[1]]; }
          quads.push({ aid: a.id, etype: a.etype, kind: "q4", g: g, t: t, stag: stag });
        });
      } else {
        var P3 = [corners[0], corners[1], corners[2]].map(function (n) { return [n.x, nvX(n)]; });
        var sub3 = triSubCells(P3, nx), gmap = [];
        sub3.pts.forEach(function (p) {
          var gi = -1, k;
          for (k = 0; k < 3; k++) {
            if (Math.hypot(p[0] - P3[k][0], p[1] - P3[k][1]) < 1e-9) { gi = idx[a.nodes[k]]; break; }
          }
          gmap.push(gi >= 0 ? gi : ensureNode(p[0], p[1]));
        });
        sub3.tris.forEach(function (tr) {
          var g = [gmap[tr[0]], gmap[tr[1]], gmap[tr[2]]];
          var cp = g.map(function (gi) { return all[gi]; });
          if (signedArea(cp) < 0) { g = [g[0], g[2], g[1]]; }
          quads.push({ aid: a.id, etype: a.etype, kind: "cst", g: g, t: t, stag: stag });
        });
      }
    });

    // 杆件刚度（与 2D 同规则）+ 在落于杆上的分析节点处切分（与连续体逐节点共享）
    var DEF3 = { col: { EA: 4.5e6, EI: 93750 }, beam: { EA: 4.5e6, EI: 150000 }, user: { EA: 4.5e6, EI: 150000 } };
    var segs = [];
    (model.members || []).forEach(function (m) {
      if (idx[m.a] === undefined || idx[m.b] === undefined) { return; }
      var A = all[idx[m.a]], B = all[idx[m.b]];
      var L = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (!(L > 1e-9)) { return; }
      var ux = (B[0] - A[0]) / L, uy = (B[1] - A[1]) / L, uz = uy;
      var st = (state.memStiff || {})[m.id], mat = (state.memMat || {})[m.id], sec = (state.memSec || {})[m.id];
      var E, Asec, Isec, nu;
      if (st) { E = 1.0; Asec = st.EA; Isec = st.EI; nu = 0.3; }
      else if (mat && sec) {
        var p = sectionProps(sec);
        if (!p) { return; }
        E = mat.E; Asec = p.A; Isec = p.I; nu = (mat.nu == null ? 0.3 : mat.nu);
      }
      else { var d0 = DEF3[m.type] || DEF3.user; E = 1.0; Asec = d0.EA; Isec = d0.EI; nu = 0.3; }
      var G2m = E / (2 * (1 + nu)), AsSec2m = 0;
      if (st) { AsSec2m = (st.GA > 0) ? (st.GA / G2m) : 0; }
      else if (mat && sec) { var pm2 = sectionProps(sec); AsSec2m = (pm2 && pm2.As) || 0; }
      var nDiv = effFrameDiv(state, m.id, L), ts = [], sDiv;
      for (sDiv = 0; sDiv <= nDiv; sDiv++) { ts.push(sDiv / nDiv); }
      var gi;
      for (gi = 0; gi < all.length; gi++) {
        var px = all[gi][0] - A[0], py = all[gi][1] - A[1];
        var proj = px * ux + py * uy;
        if (proj <= 1e-7 || proj >= L - 1e-7) { continue; }
        if (Math.abs(px * (-uy) + py * ux) < 1e-6) { ts.push(proj / L); }
      }
      ts.sort(function (x, y) { return x - y; });
      var tu = [];
      ts.forEach(function (v) { if (!tu.length || v - tu[tu.length - 1] > 1e-7) { tu.push(v); } });
      tu[0] = 0; tu[tu.length - 1] = 1;
      var ids2 = tu.map(function (tt) { return ensureNode(A[0] + (B[0] - A[0]) * tt, A[1] + (B[1] - A[1]) * tt); });
      for (var k = 0; k + 1 < ids2.length; k++) {
        if (ids2[k] === ids2[k + 1]) { continue; }
        var tMid2m = 0.5 * (tu[k] + tu[k + 1]);
        var Am = Asec, Im = Isec, Asm = AsSec2m;
        if (!st && mat && sec && isTaperedSec(sec)) {
          var pTap2m = sectionProps(sectionAtT(sec, tMid2m));
          if (pTap2m) { Am = pTap2m.A; Im = pTap2m.I; Asm = pTap2m.As || 0; }
        }
        segs.push({
          mid: m.id, type: m.type, i: ids2[k], j: ids2[k + 1], L: L,
          xa: tu[k] * L, Lsub: (tu[k + 1] - tu[k]) * L, ux: ux, uy: uy, uz: uy,
          E: E, G: G2m, A: Am, I: Im, As: Asm, nu: nu
        });
      }
    });

    // 荷载 -> 一致等效节点力（面内 Fx, Fz, My；My 正向为 X-Z 视图逆时针）
    var nodal = {};
    function addN3(ai, fx, fz, my) {
      var e = nodal[ai] || (nodal[ai] = { fx: 0, fy: 0, fz: 0, mz: 0, my: 0 });
      e.fx += fx; e.fz += fz; e.my += my; e.fy += fz; e.mz += my;
    }
    Object.keys(idx).forEach(function (mid) {
      var nl = (state.nodeLoads || {})[mid] || {};
      if ((nl.fx || 0) || nlFZx(nl) || nlMYx(nl)) { addN3(idx[mid], nl.fx || 0, nlFZx(nl), nlMYx(nl)); }
    });
    var byMid = {};
    segs.forEach(function (sg) { (byMid[sg.mid] = byMid[sg.mid] || []).push(sg); });
    Object.keys((state.memLoads || {})).forEach(function (mid) {
      var mm = (model.members || []).find(function (x) { return x.id === +mid; });
      var list = byMid[mid] || [];
      if (!mm || !list.length) { return; }
      var Lm = list[0].L;
      (state.memLoads[mid] || []).forEach(function (ld) {
        var isEnd = (ld.type === "point" && (ld.a <= 1e-9 * Lm || ld.a >= Lm * (1 - 1e-9)));
        if (isEnd) {
          // 端点集中力折为等效节点力（统一对齐行业坐标：beam +Z，col +X）
          var nm = (ld.a <= 1e-9 * Lm) ? mm.a : mm.b;
          var sg0 = list[0];
          var _uz0 = (sg0.uz != null ? sg0.uz : sg0.uy);
          var sgn0 = loadSign2DX(sg0.ux, _uz0);
          if (nm != null && idx[nm] !== undefined) { addN3(idx[nm], -_uz0 * ld.P * sgn0, sg0.ux * ld.P * sgn0, 0); }
          return;
        }
        list.forEach(function (sg) {
          if (ld.type === "point" && !(ld.a > sg.xa - 1e-9 * Lm && (ld.a < sg.xa + sg.Lsub - 1e-9 * Lm || sg.xa + sg.Lsub >= Lm - 1e-9 * Lm))) { return; }
          var p = segLoadVector(sg, [ld]);
          // 局部 (0,Fz1,M1,0,Fz2,M2) -> 整体
          var _uz = (sg.uz != null ? sg.uz : sg.uy);
          var sgn = loadSign2DX(sg.ux, _uz);
          addN3(sg.i, -_uz * p[1] * sgn, sg.ux * p[1] * sgn, p[2] * sgn);
          addN3(sg.j, -_uz * p[4] * sgn, sg.ux * p[4] * sgn, p[5] * sgn);
        });
      });
    });
    function q4shape3(xi, et) {
      return [(1 - xi) * (1 - et) / 4, (1 + xi) * (1 - et) / 4, (1 + xi) * (1 + et) / 4, (1 - xi) * (1 + et) / 4];
    }
    quads.forEach(function (qc) {
      var ld = (state.areaLoads || {})[qc.aid];
      if (!ld || (!ld.qx && !ld.qy)) { return; }
      var qx = ld.qx || 0, qy = ld.qy || 0;
      if (qc.kind === "q4") {
        var coords = qc.g.map(function (gi) { return all[gi]; });
        var g = 1 / Math.sqrt(3);
        [[-g, -g, 1], [g, -g, 1], [g, g, 1], [-g, g, 1]].forEach(function (gp) {
          var xi = gp[0], et = gp[1], w = gp[2], NN = q4shape3(xi, et);
          var J = [[0, 0], [0, 0]], a;
          for (a = 0; a < 4; a++) {
            var dNx = [-(1 - et) / 4, (1 - et) / 4, (1 + et) / 4, -(1 + et) / 4][a];
            var dNe = [-(1 - xi) / 4, -(1 + xi) / 4, (1 + xi) / 4, (1 - xi) / 4][a];
            J[0][0] += dNx * coords[a][0]; J[0][1] += dNx * coords[a][1];
            J[1][0] += dNe * coords[a][0]; J[1][1] += dNe * coords[a][1];
          }
          var det = Math.abs(J[0][0] * J[1][1] - J[0][1] * J[1][0]);
          for (a = 0; a < 4; a++) { addN3(qc.g[a], NN[a] * qx * qc.t * det * w, NN[a] * qy * qc.t * det * w, 0); } // qy 即竖向 qz
        });
      } else {
        var p1 = all[qc.g[0]], p2 = all[qc.g[1]], p3 = all[qc.g[2]];
        var Ar = Math.abs((p2[0] - p1[0]) * (p3[1] - p1[1]) - (p3[0] - p1[0]) * (p2[1] - p1[1])) / 2;
        for (var a3 = 0; a3 < 3; a3++) { addN3(qc.g[a3], qx * qc.t * Ar / 3, qy * qc.t * Ar / 3, 0); }
      }
    });

    var ai2mid = {};
    Object.keys(idx).forEach(function (k) { ai2mid[idx[k]] = k; });
    return {
      kind: "mixed3d", all: all, idx: idx, ai2mid: ai2mid, sections: sections,
      members: segs, quads: quads, areaGrid: areaGrid, nodal: nodal,
      nNode: (model.nodes || []).length, nMember: (model.members || []).length, nArea: (model.areas || []).length
    };
  }

  function buildScript3D(state, opts) {
    opts = opts || {};
    var meta = exportMeta3D(state, opts);
    if (!meta.members.length && !meta.quads.length) { throw new Error("模型为空，无可导出的内容。"); }
    var model = state.model || {};
    var L = [];
    L.push("# -*- coding: utf-8 -*-");
    L.push("# FrameLab -> xara 导出脚本（3D 退化平面：混合模型专用，线弹性静力）");
    L.push("# 杆段 " + meta.members.length + " / 面剖分子单元 " + meta.quads.length + " / 分析节点 " + meta.all.length);
    L.push("# 单位：m / kN / kN*m / kPa（与 FrameLab 内部一致）；y=0 平面（2D 即 X-Z，Y 为面外），面外自由度全约束");
    L.push("import os, sys, json");
    L.push("def _bootstrap_dll():");
    L.push("    try:");
    L.push("        import site");
    L.push("        sps = list(site.getsitepackages()) + [site.getusersitepackages()]");
    L.push("    except Exception:");
    L.push("        sps = []");
    L.push("    for sp in sps:");
    L.push("        base = os.path.dirname(os.path.dirname(sp))");
    L.push("        for d in (os.path.join(base, 'Library', 'bin'), os.path.join(base, 'bin'),");
    L.push("                os.path.join(sys.prefix, 'Library', 'bin')):");
    L.push("            if os.path.isdir(d):");
    L.push("                os.environ['PATH'] = d + os.pathsep + os.environ.get('PATH', '')");
    L.push("                try:");
    L.push("                    os.add_dll_directory(d)");
    L.push("                except Exception:");
    L.push("                    pass");
    L.push("_bootstrap_dll()");
    L.push("import xara");
    L.push("model = xara.Model(ndm=3, ndf=6)");
    meta.sections.forEach(function (s) {
      L.push("model.section('ElasticMembranePlateSection', " + s.tag + ", " + num(s.E) + ", " + num(s.nu) + ", " + num(s.t) + ")");
    });
    meta.all.forEach(function (p, i) {
      L.push("model.node(" + (i + 1) + ", " + num(p[0]) + ", 0.0, " + num(p[1]) + ")");
    });
    function bcOf3(modelId) {
      var n = (model.nodes || []).find(function (nn) { return nn.id === modelId; });
      return (n && n.bc) || {};
    }
    // 约束按分析节点合并（或逻辑），同 2D 路径：重复节点不再重复下 fix；
    // 无任何单元关联的孤立模型节点全约束，避免刚度奇异。
    var used3 = {};
    (meta.members || []).forEach(function (sg) { used3[sg.i] = true; used3[sg.j] = true; });
    (meta.quads || []).forEach(function (qc) { qc.g.forEach(function (gi) { used3[gi] = true; }); });
    var fixMerge3 = {};
    Object.keys(meta.idx).forEach(function (mid) {
      var ai = meta.idx[mid], bc = bcOf3(+mid);
      var e = fixMerge3[ai] || (fixMerge3[ai] = { fx: 0, fy: 0, fz: 0, rz: 0, ry: 0 });
      if (used3[ai] !== true) { e.fx = 1; e.fz = 1; e.ry = 1; }
      if (bc.ux) { e.fx = 1; }
      if (bcUZx(bc)) { e.fz = 1; }
      if (bcRYx(bc)) { e.ry = 1; }
    });
    Object.keys(fixMerge3).forEach(function (ai) {
      var xt = (+ai) + 1, e = fixMerge3[ai];
      L.push("model.fix(" + xt + ", " + e.fx + ", 1, " + e.fz + ", 1, " + e.ry + ", 1)");
    });
    // 非模型节点（细分/投影新增）：面内自由，面外全约束
    var inIdx = {};
    Object.keys(meta.idx).forEach(function (k) { inIdx[meta.idx[k]] = true; });
    for (var ai0 = 0; ai0 < meta.all.length; ai0++) {
      if (!inIdx[ai0]) { L.push("model.fix(" + (ai0 + 1) + ", 0, 1, 0, 1, 0, 1)"); }
    }
    var eleTag = 0;
    L.push("model.geomTransf('Linear', 1, 0.0, -1.0, 0.0)");
    meta.members.forEach(function (sg) {
      eleTag += 1; sg.eleTag = eleTag;
      var G = sg.G || (sg.E / (2 * (1 + sg.nu)));
      if (sg.As > 0 && G > 0) {
        L.push("model.element('ElasticTimoshenkoBeam', " + eleTag + ", " + (sg.i + 1) + ", " + (sg.j + 1) + ", " +
          num(sg.E) + ", " + num(G) + ", " + num(sg.A) + ", " + num(sg.I) + ", " + num(sg.I) + ", " + num(sg.I) + ", " + num(sg.As) + ", " + num(sg.As) + ", 1)");
      } else {
        L.push("model.element('elasticBeamColumn', " + eleTag + ", [" + (sg.i + 1) + ", " + (sg.j + 1) + "], " +
          num(sg.A) + ", " + num(sg.E) + ", " + num(G) + ", " + num(sg.I) + ", " + num(sg.I) + ", " + num(sg.I) + ", 1)");
      }
    });
    meta.quads.forEach(function (qc) {
      eleTag += 1; qc.eleTag = eleTag;
      var tags = qc.g.map(function (gi) { return gi + 1; });
      if (qc.kind === "q4") {
        L.push("model.element('ASDShellQ4', " + eleTag + ", [" + tags.join(", ") + "], " + qc.stag + ")");
      } else {
        // ASDShellT3 只接受散参节点（列表形式报 unknown type），与 Q4 不同
        L.push("model.element('ASDShellT3', " + eleTag + ", " + tags.join(", ") + ", " + qc.stag + ")");
      }
    });
    L.push("model.pattern('Plain', 1, 'Linear')");
    Object.keys(meta.nodal).forEach(function (ai) {
      var e = meta.nodal[ai], xt = (+ai) + 1;
      if (!e.fx && !e.fz && !e.my) { return; }
      // My(整体+Ry右手系) = -my(2D逆时针正)，故取反
      L.push("model.load(" + xt + ", " + num(e.fx) + ", 0.0, " + num(e.fz) + ", 0.0, " + num(-e.my) + ", 0.0, pattern=1)");
    });
    L.push("model.system('BandSPD')");
    L.push("model.numberer('RCM')");
    L.push("model.constraints('Plain')");
    L.push("model.integrator('LoadControl', 1.0)");
    L.push("model.algorithm('Linear')");
    L.push("model.analysis('Static')");
    L.push("def _gf_to_lf3(gf, xx, xy, xz, yx, yy, yz, zx, zy, zz):");
    L.push("    return [");
    L.push("        gf[0]*xx+gf[1]*xy+gf[2]*xz, -(gf[0]*zx+gf[1]*zy+gf[2]*zz), gf[0]*yx+gf[1]*yy+gf[2]*yz,");
    L.push("        gf[3]*xx+gf[4]*xy+gf[5]*xz, -(gf[3]*zx+gf[4]*zy+gf[5]*zz), gf[3]*yx+gf[4]*yy+gf[5]*yz,");
    L.push("        gf[6]*xx+gf[7]*xy+gf[8]*xz, -(gf[6]*zx+gf[7]*zy+gf[8]*zz), gf[6]*yx+gf[7]*yy+gf[8]*yz,");
    L.push("        gf[9]*xx+gf[10]*xy+gf[11]*xz, -(gf[9]*zx+gf[10]*zy+gf[11]*zz), gf[9]*yx+gf[10]*yy+gf[11]*yz,");
    L.push("    ]");
    L.push("out = {'analyze': None, 'ok': False, 'error': None, 'disps': {}, 'reactions': {}, 'beams': {}, 'conts': {}}");
    L.push("try:");
    L.push("    out['analyze'] = int(model.analyze(1))");
    L.push("    model.reactions()");
    for (var qi = 0; qi < meta.all.length; qi++) {
      var xt2 = qi + 1;
      L.push("    out['disps'][" + xt2 + "] = [float(v) for v in model.nodeDisp(" + xt2 + ")]");
      L.push("    out['reactions'][" + xt2 + "] = [float(v) for v in model.nodeReaction(" + xt2 + ")]");
    }
    meta.members.forEach(function (sg) {
      var _uz = (sg.uz != null ? sg.uz : sg.uy);
      // mixed3d vecxz = (0,-1,0) => x=(ux,0,uz), y=(0,-1,0), z=(uz,0,-ux)
      L.push("    out['beams'][" + sg.eleTag + "] = [float(v) for v in _gf_to_lf3(model.eleResponse(" + sg.eleTag + ", 'globalForce'), " +
        num(sg.ux) + ", 0.0, " + num(_uz) + ", 0.0, -1.0, 0.0, " + num(_uz) + ", 0.0, " + num(-sg.ux) + ")]");
    });
    meta.quads.forEach(function (qc) {
      L.push("    out['conts'][" + qc.eleTag + "] = [float(v) for v in model.eleResponse(" + qc.eleTag + ", 'stresses')]");
    });
    L.push("    out['ok'] = (out['analyze'] == 0)");
    L.push("    if out['analyze'] != 0:");
    L.push("        out['error'] = 'analyze returned ' + str(out['analyze'])");
    L.push("except Exception as _ex:");
    L.push("    out['ok'] = False");
    L.push("    out['error'] = str(_ex)");
    L.push("print('FRAMELAB_JSON_BEGIN')");
    L.push("print(json.dumps(out))");
    L.push("print('FRAMELAB_JSON_END')");
    return { script: L.join("\n") + "\n", meta: meta, kind: meta.kind, ndf: 6 };
  }

  function importResults3D(res, meta, state) {
    if (!res || !res.ok) { throw new Error("xara 求解失败：" + ((res && res.error) || "未知错误")); }
    var model = (state && state.model) || { nodes: [], members: [], areas: [] };
    var all = meta.all;
    var u = new Array(all.length * 3).fill(0);
    var leakD = 0;
    Object.keys(res.disps || {}).forEach(function (xt) {
      var ai = (+xt) - 1, d = res.disps[xt] || [];
      if (ai < 0 || ai >= all.length) { return; }
      // 面内：ux=d0, uz=d2, ry(2D逆时针正)=-d4(Ry右手正)；面外泄漏：uy=d1, rx=d3, rz=d5
      u[3 * ai] = d[0] || 0; u[3 * ai + 1] = d[2] || 0; u[3 * ai + 2] = -(d[4] || 0);
      leakD = Math.max(leakD, Math.abs(d[1] || 0), Math.abs(d[3] || 0), Math.abs(d[5] || 0));
    });
    var idx = {};
    Object.keys(meta.idx || {}).forEach(function (mid) { idx[mid] = meta.idx[mid]; });
    var memLoads = (state && state.memLoads) || {};

    var elems = [], byMember = {}, maxM = 0, maxV = 0, maxN = 0, leakB = 0;
    (meta.members || []).forEach(function (sg) {
      var f = (res.beams || {})[sg.eleTag];
      if (!f || f.length < 12) { return; }
      var N1 = f[0], V1 = f[1], M1 = f[5];
      leakB = Math.max(leakB, Math.abs(f[2] || 0), Math.abs(f[3] || 0), Math.abs(f[4] || 0),
        Math.abs(f[8] || 0), Math.abs(f[9] || 0), Math.abs(f[10] || 0));
      var m = (model.members || []).find(function (mm) { return mm.id === sg.mid; });
      var el = {
        key: sg.mid, member: m || { id: sg.mid, L: sg.L }, a: sg.i, b: sg.j,
        xa: sg.xa, Lsub: sg.Lsub, axial: -N1, forces: [], fromXara: true
      };
      maxN = Math.max(maxN, Math.abs(el.axial));
      // 3D 路径杆件荷载以节点力施加（无 eleLoad），单元端力量测 q=k·u 未扣除
      // 分布荷载固端力 p，故站内力须补扣并统一乘 sgn 对齐行业方向
      var _uzM = (sg.uz != null ? sg.uz : sg.uy);
      var sgnM = loadSign2DX(sg.ux, _uzM);
      var pseg = segLoadVector(sg, memLoads[sg.mid] || []);
      var V1a = V1 - (pseg[1] || 0) * sgnM, M1a = M1 - (pseg[2] || 0) * sgnM;
      var stTsM3 = buildSegStationsX(sg, memLoads, 12);
      for (var k = 0; k < stTsM3.length; k++) {
        var t = stTsM3[k];
        var R2 = segResultants(sg.mid, sg.L, sg.xa, sg.xa + t, memLoads);
        var dA = R2.A * sgnM, dBb = R2.Bb * sgnM;
        var S = (V1a + dA) * sgnM;
        var J = (sg.xa + t) * dA - dBb;
        var Mo = -(M1a - V1a * t - J) * sgnM;
        el.forces.push({ t: t, S: S, M: Mo });
        maxM = Math.max(maxM, Math.abs(Mo)); maxV = Math.max(maxV, Math.abs(S));
      }
      elems.push(el);
      if (!byMember[el.key]) { byMember[el.key] = []; }
      byMember[el.key].push(el);
    });
    // 杆段按 xa 排序，保证 byMember 内顺序与内置一致
    Object.keys(byMember).forEach(function (k) {
      byMember[k].sort(function (a, b) { return a.xa - b.xa; });
    });

    var areaElems = [], areaNodal = [], maxVM = 0, maxSX = 0;
    function nodalAcc(i) {
      if (!areaNodal[i]) { areaNodal[i] = { sx: 0, sz: 0, txz: 0, vm: 0, s1: 0, nx: 0, n: 0, sy: 0, txy: 0, nz: 0, nxz: 0, ny: 0, nxy: 0 }; }
      return areaNodal[i];
    }
    (meta.quads || []).forEach(function (qc) {
      var s = (res.conts || {})[qc.eleTag];
      if (!s || s.length < 8) { return; }
      var nGP = Math.floor(s.length / 8), k, Nxx = 0, Nzz = 0, Nxz = 0;
      for (k = 0; k < nGP; k++) { Nzz += s[8 * k] || 0; Nxx += s[8 * k + 1] || 0; Nxz += s[8 * k + 2] || 0; }
      // 注意：X-Z 平面下 s[8k] 标定为 Nzz（原 X-Y 平面下标定为 Nyy）；
      // Nxz 符号沿用取反（与 2D 等参元对齐，待 verify_bridge 实测确认）
      var sx = Nxx / nGP / qc.t, sy = Nzz / nGP / qc.t, txy = -Nxz / nGP / qc.t;
      var avg = (sx + sy) / 2, R = Math.hypot((sx - sy) / 2, txy);
      var s1 = avg + R, s2 = avg - R;
      var vm = Math.sqrt(sx * sx - sx * sy + sy * sy + 3 * txy * txy);
      var ae = {
        aid: qc.aid, etype: qc.etype, kind: qc.kind, g: qc.g.slice(), B: null, Dmat: null, t: qc.t,
        s: { sx: sx, sz: sy, txz: txy, s1: s1, s2: s2, vm: vm, nx: sx * qc.t, nz: sy * qc.t, nxz: txy * qc.t,
             sy: sy, txy: txy, ny: sy * qc.t, nxy: txy * qc.t },
        cx: 0, cy: 0, cz: 0, fromXara: true
      };
      qc.g.forEach(function (gi) { ae.cx += all[gi][0]; ae.cy += all[gi][1]; });
      ae.cx /= qc.g.length; ae.cy /= qc.g.length; ae.cz = ae.cy;
      maxVM = Math.max(maxVM, Math.abs(vm)); maxSX = Math.max(maxSX, Math.abs(sx), Math.abs(sy));
      qc.g.forEach(function (gi) {
        var acc = nodalAcc(gi);
        acc.sx += sx; acc.sz += sy; acc.txz += txy; acc.vm += vm; acc.s1 += s1; acc.nx += sx * qc.t;
        acc.sy += sy; acc.txy += txy; acc.nz += sy * qc.t; acc.nxz += txy * qc.t; acc.ny += sy * qc.t; acc.nxy += txy * qc.t; acc.n++;
      });
      areaElems.push(ae);
    });

    var maxDisp = 0;
    for (var i2 = 0; i2 < all.length; i2++) { maxDisp = Math.max(maxDisp, Math.hypot(u[3 * i2], u[3 * i2 + 1])); }
    var nodes = model.nodes || [];
    var ys = nodes.map(function (n) { return nvX(n); });
    var ymax = ys.length ? Math.max.apply(null, ys) : 0;
    var roof = 0, nr = 0;
    nodes.forEach(function (n) { if (Math.abs(nvX(n) - ymax) < 1e-6 && idx[n.id] !== undefined) { roof += u[3 * idx[n.id]]; nr++; } });
    roof = nr ? roof / nr : 0;
    var scaleL = Math.max(1e-12, maxDisp / 1000, maxM / 1e4);
    var leak = Math.max(leakD / Math.max(1e-12, maxDisp / 1000), leakB / scaleL);

    return {
      nodes: nodes, all: all, elems: elems, u: u, ok: true, idx: idx, byMember: byMember,
      areaElems: areaElems, areaNodal: areaNodal, areaGrid: meta.areaGrid || {},
      shellCuts: [], cutResults: {},
      fromXara: true, xaraLog: res, leak: leak,
      res: { roof: roof * 1000, maxDisp: maxDisp * 1000, maxM: maxM, maxV: maxV, maxN: maxN, maxVM: maxVM, maxSX: maxSX, nNode: nodes.length, nMember: (model.members || []).length, nArea: (model.areas || []).length }
    };
  }
  /* ---------------- 回填：resultsJSON + meta -> ana ---------------- */
  function importResults(res, meta, state) {
    if (meta && meta.kind === "true3d") { return importResultsTrue3D(res, meta, state); }
    if (meta && meta.kind === "mixed3d") { return importResults3D(res, meta, state); }
    if (!res || !res.ok) { throw new Error("xara 求解失败：" + ((res && res.error) || "未知错误")); }
    var model = (state && state.model) || { nodes: [], members: [], areas: [] };
    var all = meta.all;
    var u = new Array(all.length * 3).fill(0);
    Object.keys(res.disps || {}).forEach(function (xt) {
      var ai = (+xt) - 1, d = res.disps[xt] || [];
      if (ai < 0 || ai >= all.length) { return; }
      u[3 * ai] = d[0] || 0; u[3 * ai + 1] = d[1] || 0; u[3 * ai + 2] = d[2] || 0;
    });
    var idx = {};
    Object.keys(meta.idx || {}).forEach(function (mid) { idx[mid] = meta.idx[mid]; });

    // 杆件：按杆段端力 + 分布荷载积分 -> 每段 13 站内力（与内置求解器同符号、同分段结构）
    var elems = [], byMember = {}, maxM = 0, maxV = 0, maxN = 0;
    function loadAB(loads, L, x) {
      var A = 0, Bb = 0;
      loads.forEach(function (ld) {
        // 端点集中力在导出时已折为等效节点力，此处跳过（判据与导出一致）
        if (ld.type === "point") { if (ld.a > 1e-9 * L && ld.a < L * (1 - 1e-9) && ld.a <= x) { A += ld.P; Bb += ld.P * ld.a; } return; }
        var s0, s1;
        if (ld.type === "udl") { s0 = 0; s1 = x; }
        else { s0 = Math.max(ld.c, 0); s1 = Math.min(ld.d, x); }
        if (s1 <= s0) { return; }
        // 梯形/均布：解析积分（线性分布精确）
        if (ld.type === "udl") { var q = ld.q || 0; A += q * (s1 - s0); Bb += q * (s1 * s1 - s0 * s0) / 2; }
        else {
          var span = (ld.d - ld.c) || 1, g0 = Math.max(s0, ld.c), g1 = Math.min(s1, ld.d);
          if (g1 > g0) {
            var qa = ld.q1 + (ld.q2 - ld.q1) * (g0 - ld.c) / span, qb = ld.q1 + (ld.q2 - ld.q1) * (g1 - ld.c) / span;
            A += (qa + qb) / 2 * (g1 - g0);
            Bb += (qa * (2 * g0 + g1) + qb * (g0 + 2 * g1)) / 6 * (g1 - g0);
          }
        }
      });
      return { A: A, Bb: Bb };
    }
    var segsByMid = {};
    (meta.members || []).forEach(function (mb) { (segsByMid[mb.mid] = segsByMid[mb.mid] || []).push(mb); });
    Object.keys(segsByMid).forEach(function (mid) {
      var segs = segsByMid[mid];
      segs.sort(function (a, b) { return a.xa - b.xa; });
      var m = (model.members || []).find(function (mm) { return mm.id === +mid; });
      var Lfull = segs[0].L;
      var loads = (state.memLoads || {})[mid] || [];
      segs.forEach(function (sg) {
        var f = (res.beams || {})[sg.eleTag];
        if (!f || f.length < 6) { return; }
        var interiorLoads = loads.filter(function (ld) {
          return !(ld.type === "point" && (ld.a <= 1e-9 * Lfull || ld.a >= Lfull * (1 - 1e-9)));
        });
        var _uzS = (sg.uz != null ? sg.uz : sg.uy);
        var sgnS = loadSign2DX(sg.ux, _uzS);
        var pseg = segLoadVector(sg, interiorLoads);
        var N1 = f[0], V1 = f[1] - (pseg[1] || 0) * sgnS, M1 = f[2] - (pseg[2] || 0) * sgnS;
        var el = {
          key: sg.mid, member: m || { id: sg.mid, L: Lfull }, a: sg.i, b: sg.j,
          xa: sg.xa, Lsub: sg.Lsub, axial: -N1, forces: [], fromXara: true
        };
        maxN = Math.max(maxN, Math.abs(el.axial));
        var R0 = loadAB(loads, Lfull, sg.xa);
        var stTs2 = buildSegStationsX(sg, (state && state.memLoads) || {}, 12);
        for (var k = 0; k < stTs2.length; k++) {
          var t = stTs2[k];
          var R1 = loadAB(loads, Lfull, sg.xa + t);
          var dA = (R1.A - R0.A) * sgnS, dBb = (R1.Bb - R0.Bb) * sgnS;
          // 端点集中力已折为节点力，不再重复计入；
          // 统一乘 sgnS 对齐 3D/行业方向（beam +Z, col +X, M>0 为 -y 侧受拉）
          var S = (V1 + dA) * sgnS;
          var J = (sg.xa + t) * dA - dBb;
          var Mo = -(M1 - V1 * t - J) * sgnS;
          el.forces.push({ t: t, S: S, M: Mo });
          maxM = Math.max(maxM, Math.abs(Mo)); maxV = Math.max(maxV, Math.abs(S));
        }
        elems.push(el);
        if (!byMember[el.key]) { byMember[el.key] = []; }
        byMember[el.key].push(el);
      });
    });

    // 连续体：子单元应力直接回填
    var areaElems = [], areaNodal = [], maxVM = 0, maxSX = 0;
    function nodalAcc(i) {
      if (!areaNodal[i]) { areaNodal[i] = { sx: 0, sy: 0, txy: 0, vm: 0, s1: 0, nx: 0, n: 0 }; }
      return areaNodal[i];
    }
    (meta.quads || []).forEach(function (qc) {
      var s = (res.conts || {})[qc.eleTag];
      if (!s) { return; }
      var sx = s[0] || 0, sy = s[1] || 0, txy = s[2] || 0;
      var avg = (sx + sy) / 2, R = Math.hypot((sx - sy) / 2, txy);
      var s1 = avg + R, s2 = avg - R;
      var vm = Math.sqrt(sx * sx - sx * sy + sy * sy + 3 * txy * txy);
      var ae = {
        aid: qc.aid, etype: qc.etype, kind: qc.kind, g: qc.g.slice(), B: null, Dmat: null, t: qc.t,
        s: { sx: sx, sz: sy, txz: txy, s1: s1, s2: s2, vm: vm, nx: sx * qc.t, nz: sy * qc.t, nxz: txy * qc.t,
             sy: sy, txy: txy, ny: sy * qc.t, nxy: txy * qc.t },
        cx: 0, cy: 0, cz: 0, fromXara: true
      };
      qc.g.forEach(function (gi) { ae.cx += all[gi][0]; ae.cy += all[gi][1]; });
      ae.cx /= qc.g.length; ae.cy /= qc.g.length; ae.cz = ae.cy;
      maxVM = Math.max(maxVM, Math.abs(vm)); maxSX = Math.max(maxSX, Math.abs(sx), Math.abs(sy));
      qc.g.forEach(function (gi) {
        var acc = nodalAcc(gi);
        acc.sx += sx; acc.sz += sy; acc.txz += txy; acc.vm += vm; acc.s1 += s1; acc.nx += sx * qc.t;
        acc.sy += sy; acc.txy += txy; acc.nz += sy * qc.t; acc.nxz += txy * qc.t; acc.ny += sy * qc.t; acc.nxy += txy * qc.t; acc.n++;
      });
      areaElems.push(ae);
    });

    var maxDisp = 0;
    for (var i2 = 0; i2 < all.length; i2++) { maxDisp = Math.max(maxDisp, Math.hypot(u[3 * i2], u[3 * i2 + 1])); }
    var nodes = model.nodes || [];
    var ys = nodes.map(function (n) { return nvX(n); });
    var ymax = ys.length ? Math.max.apply(null, ys) : 0;
    var roof = 0, nr = 0;
    nodes.forEach(function (n) { if (Math.abs(nvX(n) - ymax) < 1e-6 && idx[n.id] !== undefined) { roof += u[3 * idx[n.id]]; nr++; } });
    roof = nr ? roof / nr : 0;

    return {
      nodes: nodes, all: all, elems: elems, u: u, ok: true, idx: idx, byMember: byMember,
      areaElems: areaElems, areaNodal: areaNodal, areaGrid: meta.areaGrid || {},
      shellCuts: [], cutResults: {},
      fromXara: true, xaraLog: res,
      res: { roof: roof * 1000, maxDisp: maxDisp * 1000, maxM: maxM, maxV: maxV, maxN: maxN, maxVM: maxVM, maxSX: maxSX, nNode: nodes.length, nMember: (model.members || []).length, nArea: (model.areas || []).length }
    };
  }  /* ---------------- 桥接调用 ---------------- */
  var BRIDGE_DEFAULT = "http://127.0.0.1:8007";
  var BRIDGE_OLD_DEFAULT = "http://127.0.0.1:8000";
  function bridgeUrl() {
    try {
      var v = (typeof localStorage !== "undefined") && localStorage.getItem("framelab_xara_url");
      if (v && v.replace(/\/+$/, "") === BRIDGE_OLD_DEFAULT) {
        // 旧版本默认端口迁移：8000 -> 8007（8000 易与其它程序冲突）
        try { localStorage.removeItem("framelab_xara_url"); } catch (e2) { /* ignore */ }
        v = null;
      }
      if (v) { return v.replace(/\/+$/, ""); }
    } catch (e) { /* ignore */ }
    return BRIDGE_DEFAULT;
  }
  function runOnBridge(script, url) {
    url = (url || bridgeUrl()).replace(/\/+$/, "");
    return fetch(url + "/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ script: script })
    }).then(function (resp) {
      if (!resp.ok) { throw new Error("桥接服务 HTTP " + resp.status); }
      return resp.json();
    }).then(function (data) {
      if (!data.ok) {
        var tail = ((data.stderr || "") + "\n" + (data.stdout || "")).split("\n").filter(function (ln) {
          return ln && ln.indexOf("FRAMELAB_JSON") < 0;
        }).slice(-6).join("\n");
        throw new Error("桥接执行失败：" + (data.error || "未知错误") + (tail ? " ｜ " + tail.slice(-400) : ""));
      }
      return data.results;
    });
  }
  function checkBridge(url) {
    url = (url || bridgeUrl()).replace(/\/+$/, "");
    return fetch(url + "/api/health").then(function (r) { return r.json(); });
  }

  /* ---------------- UI ---------------- */
  function $(id) { return (typeof document !== "undefined") ? document.getElementById(id) : null; }
  function setStatus(html) {
    var el = $("xara-status");
    if (el) { el.innerHTML = html; }
  }
  function currentState() {
    if (!global.FrameLab || !global.FrameLab.state) { throw new Error("FrameLab 未就绪。"); }
    return global.FrameLab.state();
  }
  function runFromUI() {
    var st;
    try { st = currentState(); }
    catch (e) { setStatus("采集模型失败：" + e.message); return; }
    var built;
    try {
      built = buildScript(st, {});
    } catch (e) { setStatus("无法走 xara 路径：" + e.message); return; }
    setStatus("已导出 xara 脚本（" + built.script.split("\n").length + " 行），正在调用 OpenSees 求解…");
    runOnBridge(built.script).then(function (res) {
      var ana;
      try { ana = importResults(res, built.meta, st); }
      catch (e) { setStatus("结果回填失败：" + e.message); return; }
      if (global.FrameLab.setExternalAna) {
        global.FrameLab.setExternalAna(ana, { backend: "xara", ndf: built.ndf, kind: built.kind, log: "analyze=" + res.analyze });
        backend = "xara";
        var tag3d = built.kind === "true3d" ? "（真 3D）" : built.kind === "mixed3d" ? "（3D 退化平面）" : "";
        setStatus("xara 求解完成" + tag3d + "：analyze=" + res.analyze + "，最大位移 " + ana.res.maxDisp.toFixed(3) +
          " mm，最大弯矩 " + ana.res.maxM.toFixed(2) + " kN·m。点“回到内置求解器”可切回。");
      } else {
        setStatus("结果已取回，但页面缺少 setExternalAna 接口（请更新 index.html）。");
      }
    }).catch(function (e) {
      setStatus("调用失败：" + e.message + "。请确认已在项目目录执行 <code>uv run --no-sync xara_server.py --port 8007</code> 启动桥接（" + bridgeUrl() + "），或用“复制脚本”离线运行。");
    });
  }
  function backToBuiltin() {
    if (global.FrameLab && global.FrameLab.clearExternalAna) { global.FrameLab.clearExternalAna(); }
    backend = "builtin";
    setStatus("已切回内置求解器（默认）。");
  }
  function downloadScript() {
    var st = currentState();
    var built = buildScript(st, {});
    var blob = new Blob([built.script], { type: "text/x-python;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "framelab_xara.py";
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    setStatus("已下载 framelab_xara.py（可用 <code>uv run --no-sync run_xara.py framelab_xara.py</code> 运行）。");
  }
  function copyScript() {
    var st = currentState();
    var built = buildScript(st, {});
    function done() { setStatus("脚本已复制到剪贴板。"); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(built.script).then(done, function () { setStatus("复制失败，请用下载方式。"); });
    } else { setStatus("浏览器不支持剪贴板，请用下载方式。"); }
  }
  function probeServer() {
    // 只探测固定地址（8007），不在界面暴露地址输入
    setStatus("正在探测求解服务器…");
    checkBridge().then(function (h) {
      if (h && h.xara_ready) {
        setStatus("OpenSees 求解服务器连接成功（" + bridgeUrl() + (h.xara ? "，xara " + h.xara : "") + "）。默认使用内置求解器，点击“用 OpenSees 分析”切换。");
      } else if (h) {
        setStatus("求解服务器有响应，但 xara 未就绪（未安装 xara 包），请检查服务器环境。");
      }
    }).catch(function () {
      setStatus("求解服务器未开启；请在项目目录执行 <code>uv run --no-sync xara_server.py --port 8007</code> 启动（首次需先 <code>uv pip install -r requirements-xara.txt</code>）。");
    });
  }
  /* ---------------- OpenSees / xara 模态分析与反应谱（CQC / SRSS）交叉印证引擎 ---------------- */

  var G_ACC_RS = 9.80665;

  function _rsMatUnitWeight(mat) {
    var lb = String((mat && mat.label) || "").toUpperCase();
    if (/^Q\d/.test(lb) || lb.indexOf("STEEL") >= 0) { return 78.5; }
    if (lb.indexOf("AL") >= 0) { return 27.0; }
    return 25.0;
  }
  function _rsSecArea(sec) {
    if (!sec) { return 0.12; }
    if (sec.type === "rect") { return Math.max(0, (sec.b || 0.3) * (sec.h || 0.5)); }
    if (sec.type === "circle") { var d = sec.d || 0.4; return Math.PI * d * d / 4; }
    if (sec.type === "I") {
      var h = sec.h || 0.4, b = sec.b || 0.2, tw = sec.tw || 0.008, tf = sec.tf || 0.012;
      return Math.max(0, 2 * b * tf + Math.max(0, h - 2 * tf) * tw);
    }
    if (sec.type === "box") {
      var hb3 = sec.h || 0.3, bb3 = sec.b || 0.3, tw3 = sec.tw || sec.t || 0.01, tf3 = sec.tf || sec.t || tw3;
      return Math.max(0, bb3 * hb3 - Math.max(0, bb3 - 2 * tw3) * Math.max(0, hb3 - 2 * tf3));
    }
    if (sec.type === "pipe") {
      var dp3 = sec.d || 0.219, tp3 = Math.min(sec.t || 0.008, dp3 * 0.49), di3 = Math.max(0, dp3 - 2 * tp3);
      return Math.max(0, Math.PI * (dp3 * dp3 - di3 * di3) / 4);
    }
    return 0.12;
  }
  function _rsPolyArea3D(pts) {
    if (!pts || pts.length < 3) { return 0; }
    var area = 0;
    for (var j = 1; j < pts.length - 1; j++) {
      var u0 = pts[j][0] - pts[0][0], u1 = pts[j][1] - pts[0][1], u2 = pts[j][2] - pts[0][2];
      var v0 = pts[j + 1][0] - pts[0][0], v1 = pts[j + 1][1] - pts[0][1], v2 = pts[j + 1][2] - pts[0][2];
      area += Math.hypot(u1 * v2 - u2 * v1, u2 * v0 - u0 * v2, u0 * v1 - u1 * v0) * 0.5;
    }
    return area;
  }

  // 按与 response_spectrum.js 完全一致的 GB 50011 §5.1.3 规则装配各分析节点重力 W_i (kN)
  function _rsAssembleNodeWeights(state, meta, is3D, cfg) {
    var model = state.model || { nodes: [], members: [], areas: [] };
    var all3 = is3D ? meta.all : meta.all.map(function (p) { return [p[0], 0, p[1]]; });
    var idx = meta.idx || {};
    var nodeW = new Array(all3.length).fill(0);
    var memMat = state.memMat || {}, memSec = state.memSec || {};
    var areaMat = state.areaMat || {}, areaSec = state.areaSec || {};
    var dCoef = isFinite(cfg.gravityDeadCoef) ? Number(cfg.gravityDeadCoef) : 1.0;
    var qCoef = isFinite(cfg.liveCombPsiQ) ? Number(cfg.liveCombPsiQ) : 0.5;

    (model.members || []).forEach(function (m) {
      var ia = idx[m.a], ib = idx[m.b];
      if (ia === undefined || ib === undefined) { return; }
      var pA = all3[ia], pB = all3[ib];
      var L = m.L || Math.hypot(pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]);
      var w = _rsSecArea(memSec[m.id]) * _rsMatUnitWeight(memMat[m.id]) * L * dCoef;
      nodeW[ia] += w * 0.5; nodeW[ib] += w * 0.5;
    });
    (model.areas || []).forEach(function (a) {
      var gids = (a.nodes || []).map(function (id) { return idx[id]; }).filter(function (g) { return g !== undefined; });
      if (gids.length < 3) { return; }
      var A = _rsPolyArea3D(gids.map(function (g) { return all3[g]; }));
      var secA = areaSec[a.id] || { t: 0.2 };
      var w = A * (secA.t || 0.2) * _rsMatUnitWeight(areaMat[a.id]) * dCoef;
      for (var k = 0; k < gids.length; k++) { nodeW[gids[k]] += w / gids.length; }
    });

    var lcStore = state.loadCaseStore || { D: { nodeLoads: state.nodeLoads || {}, memLoads: state.memLoads || {}, areaLoads: state.areaLoads || {} } };
    function addCase(caseId, factor) {
      var b = lcStore[caseId];
      if (!b || factor <= 0) { return; }
      Object.keys(b.nodeLoads || {}).forEach(function (nid) {
        var nl = b.nodeLoads[nid], gi = idx[+nid];
        if (!nl || gi === undefined) { return; }
        var fz = (nl.fz != null ? nl.fz : nl.fy) || 0;
        if (Math.abs(fz) > 1e-12) { nodeW[gi] += Math.abs(fz) * factor; }
      });
      Object.keys(b.memLoads || {}).forEach(function (mid) {
        var arr = b.memLoads[mid], m = null;
        var ms = model.members || [];
        for (var j = 0; j < ms.length; j++) { if (String(ms[j].id) === String(mid)) { m = ms[j]; break; } }
        if (!m || !Array.isArray(arr)) { return; }
        var ia = idx[m.a], ib = idx[m.b];
        if (ia === undefined || ib === undefined) { return; }
        var pA = all3[ia], pB = all3[ib];
        var L = m.L || Math.hypot(pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]);
        var dZ = Math.abs(pB[2] - pA[2]);
        var cosSlope = L > 1e-9 ? Math.sqrt(Math.max(0, 1 - (dZ / L) * (dZ / L))) : 1;
        var sumW = 0;
        arr.forEach(function (ld) {
          if (!ld) { return; }
          if (ld.type === "udl") { sumW += Math.abs(ld.q || 0) * L * cosSlope; }
          else if (ld.type === "point") { sumW += Math.abs(ld.P || 0) * cosSlope; }
          else if (ld.type === "trap") {
            var span = Math.max(0, (ld.d == null ? L : ld.d) - (ld.c || 0));
            sumW += Math.abs(((ld.q1 || 0) + (ld.q2 || 0)) * 0.5) * span * cosSlope;
          }
        });
        if (sumW > 0) { nodeW[ia] += sumW * factor * 0.5; nodeW[ib] += sumW * factor * 0.5; }
      });
      Object.keys(b.areaLoads || {}).forEach(function (aid) {
        var al = b.areaLoads[aid], a = null;
        var as = model.areas || [];
        for (var j = 0; j < as.length; j++) { if (String(as[j].id) === String(aid)) { a = as[j]; break; } }
        if (!a || !al) { return; }
        var qz = (al.qz != null ? al.qz : al.qy) || 0;
        if (Math.abs(qz) <= 1e-12) { return; }
        var gids = (a.nodes || []).map(function (id) { return idx[id]; }).filter(function (g) { return g !== undefined; });
        if (gids.length < 3) { return; }
        var A = _rsPolyArea3D(gids.map(function (g) { return all3[g]; }));
        var w = Math.abs(qz) * A * factor;
        for (var k = 0; k < gids.length; k++) { nodeW[gids[k]] += w / gids.length; }
      });
    }
    addCase("D", dCoef);
    addCase("L", qCoef);
    return nodeW;
  }

  /**
   * 导出 OpenSees/xara 模态特征值 + 原生 responseSpectrumAnalysis（CQC & SRSS）Python 脚本。
   * 支持 2D 框架/连续体 与 真 3D 空间结构，与自研 response_spectrum.js 使用相同质量/谱参数定义，便于严格交叉印证。
   */
  function buildSpectrumScript(state, opts) {
    opts = opts || {};
    var cfg = Object.assign({}, (state && (state.overallCfg || (state.D && state.D.overallCfg))) || {}, opts.overallCfg || {});
    var method = (String(opts.method || cfg.spectrumMethod || "CQC").toUpperCase() === "SRSS") ? "SRSS" : "CQC";
    var level = opts.seismicLevel || cfg.seismicLevel || "frequent";
    var inten = String(cfg.seismicIntensity != null ? cfg.seismicIntensity : "7");
    var alphaTbl = {
      "0":   { frequent: 0,    moderate: 0,    rare: 0 },
      "6":   { frequent: 0.04, moderate: 0.12, rare: 0.28 },
      "7":   { frequent: 0.08, moderate: 0.23, rare: 0.50 },
      "7.5": { frequent: 0.12, moderate: 0.34, rare: 0.72 },
      "8":   { frequent: 0.16, moderate: 0.45, rare: 0.90 },
      "8.5": { frequent: 0.24, moderate: 0.68, rare: 1.20 },
      "9":   { frequent: 0.32, moderate: 0.90, rare: 1.40 }
    };
    var row = alphaTbl[inten] || alphaTbl["7"];
    var alphaMax = isFinite(opts.alphaMax) ? Number(opts.alphaMax) : (row[level] != null ? row[level] : row.frequent);
    var zeta = isFinite(opts.dampingRatio) ? Number(opts.dampingRatio) : (isFinite(cfg.dampingRatio) ? Number(cfg.dampingRatio) : 0.05);
    zeta = Math.max(0.005, Math.min(0.30, zeta));
    var tgBase = isFinite(opts.tg) ? Number(opts.tg) : (isFinite(cfg.tg) ? Number(cfg.tg) : 0.40);
    var tg = tgBase + (level === "rare" && !isFinite(opts.tg) ? 0.05 : 0);
    var psiT = isFinite(cfg.periodFactor) ? Number(cfg.periodFactor) : 1.0;
    var nModesReq = Math.max(1, Math.min(60, Number(opts.numModes || cfg.eigenCount || 15)));

    var use3D = isTrue3D(state, opts);
    var meta = use3D ? exportMetaTrue3D(state, opts) : exportMeta(state, opts);
    if (!use3D && meta.kind === "mixed") {
      throw new Error("2D 混合框架-墙模型请切换 3D 模式或使用内置反应谱求解。");
    }
    if (!meta.members.length && !(meta.quads || []).length) {
      throw new Error("模型为空，无法导出 OpenSees 反应谱脚本。");
    }
    var model = state.model || {};
    var ndm = use3D ? 3 : 2;
    var ndf = use3D ? 6 : (meta.kind === "frame" ? 3 : 2);
    var nodeW = _rsAssembleNodeWeights(state, meta, use3D, cfg);

    var L = [];
    L.push("# -*- coding: utf-8 -*-");
    L.push("# FrameLab -> xara/OpenSees 模态特征值 + 振型分解反应谱（CQC & SRSS）交叉印证脚本");
    L.push("# 维度: " + (use3D ? "3D (ndm=3, ndf=6)" : "2D (ndm=2, ndf=" + ndf + ")") + " | 组合法: " + method + " | 烈度: " + inten + "度 (" + level + ")");
    L.push("# 单位: m / kN / kN*m / kPa / t(质量=kN/g)");
    L.push("import os, sys, json, math");
    L.push("def _bootstrap_dll():");
    L.push("    try:");
    L.push("        import site");
    L.push("        sps = list(site.getsitepackages()) + [site.getusersitepackages()]");
    L.push("    except Exception:");
    L.push("        sps = []");
    L.push("    for sp in sps:");
    L.push("        base = os.path.dirname(os.path.dirname(sp))");
    L.push("        for d in (os.path.join(base, 'Library', 'bin'), os.path.join(base, 'bin'),");
    L.push("                os.path.join(sys.prefix, 'Library', 'bin')):");
    L.push("            if os.path.isdir(d):");
    L.push("                os.environ['PATH'] = d + os.pathsep + os.environ.get('PATH', '')");
    L.push("                try: os.add_dll_directory(d)");
    L.push("                except Exception: pass");
    L.push("_bootstrap_dll()");
    L.push("import xara");
    L.push("model = xara.Model(ndm=" + ndm + ", ndf=" + ndf + ")");

    if (use3D) {
      (meta.sections || []).forEach(function (s) {
        L.push("model.section('ElasticMembranePlateSection', " + s.tag + ", " + num(s.E) + ", " + num(s.nu) + ", " + num(s.t) + ")");
      });
      meta.all.forEach(function (p, i) {
        L.push("model.node(" + (i + 1) + ", " + num(p[0]) + ", " + num(p[1]) + ", " + num(p[2]) + ")");
      });
    } else {
      (meta.materials || []).forEach(function (mt) {
        var nu = mt.nu == null ? 0.3 : mt.nu;
        L.push("model.material('ElasticIsotropic', " + mt.tag + ", " + num(mt.E) + ", " + num(nu) + ")");
      });
      meta.all.forEach(function (p, i) {
        L.push("model.node(" + (i + 1) + ", " + num(p[0]) + ", " + num(p[1]) + ")");
      });
    }

    function bcOf(modelId) {
      var n = (model.nodes || []).find(function (nn) { return nn.id === modelId; });
      return (n && n.bc) || {};
    }
    var fixFlags = {}; // ai -> [0/1, ...]
    if (use3D) {
      var usedT = {};
      (meta.members || []).forEach(function (sg) { usedT[sg.i] = true; usedT[sg.j] = true; });
      (meta.quads || []).forEach(function (qc) { qc.g.forEach(function (gi) { usedT[gi] = true; }); });
      Object.keys(meta.idx).forEach(function (mid) {
        var ai = meta.idx[mid], bc = bcOf(+mid);
        var e = fixFlags[ai] || (fixFlags[ai] = [0, 0, 0, 0, 0, 0]);
        if (usedT[ai] !== true) { e[0] = e[1] = e[2] = e[3] = e[4] = e[5] = 1; }
        if (bc.ux) { e[0] = 1; } if (bc.uy) { e[1] = 1; } if (bc.uz) { e[2] = 1; }
        if (bc.rx) { e[3] = 1; } if (bc.ry) { e[4] = 1; } if (bc.rz) { e[5] = 1; }
      });
      Object.keys(fixFlags).forEach(function (ai) {
        var e = fixFlags[ai];
        if (e.some(function (v) { return v; })) {
          L.push("model.fix(" + ((+ai) + 1) + ", " + e.join(", ") + ")");
        }
      });
    } else {
      Object.keys(meta.aiMids || {}).forEach(function (ai) {
        var e = fixFlags[ai] || (fixFlags[ai] = ndf === 3 ? [0, 0, 0] : [0, 0]);
        var isolated = !meta.aiFrame[ai] && !meta.aiQuad[ai];
        if (isolated) { e[0] = 1; e[1] = 1; }
        (meta.aiMids[ai] || []).forEach(function (mid) {
          var bc = bcOf(+mid);
          if (bc.ux || isolated) { e[0] = 1; }
          if (bcUZx(bc) || isolated) { e[1] = 1; }
          if (ndf === 3 && (bcRYx(bc) || isolated || !meta.aiFrame[ai])) { e[2] = 1; }
        });
      });
      Object.keys(fixFlags).forEach(function (ai) {
        var e = fixFlags[ai];
        if (e.some(function (v) { return v; })) {
          L.push("model.fix(" + ((+ai) + 1) + ", " + e.join(", ") + ")");
        }
      });
    }

    // 若所有质量节点全被支座约束（如单跨简支梁），回退为按杆段均分自重
    function countFreeMassDofs(wArr) {
      var c = 0;
      for (var i = 0; i < wArr.length; i++) {
        if (wArr[i] <= 1e-12) { continue; }
        var fl = fixFlags[i] || [];
        if (!fl[0]) { c++; }
        if (!fl[1]) { c++; }
        if (use3D && !fl[2]) { c++; }
      }
      return c;
    }
    var nFreeMassDof = countFreeMassDofs(nodeW);
    if (nFreeMassDof === 0 && (meta.members || []).length > 0) {
      nodeW.fill(0);
      var memMat0 = state.memMat || {}, memSec0 = state.memSec || {};
      var dCoef0 = isFinite(cfg.gravityDeadCoef) ? Number(cfg.gravityDeadCoef) : 1.0;
      meta.members.forEach(function (sg) {
        var wSub = _rsSecArea(memSec0[sg.mid]) * _rsMatUnitWeight(memMat0[sg.mid]) * (sg.Lsub || sg.L || 1) * dCoef0;
        if (wSub <= 0) { wSub = 1.0 * (sg.Lsub || 1); }
        nodeW[sg.i] += wSub * 0.5; nodeW[sg.j] += wSub * 0.5;
      });
      nFreeMassDof = countFreeMassDofs(nodeW);
    }
    if (nFreeMassDof === 0) {
      throw new Error("无自由平动质量自由度，无法进行模态分析。");
    }

    // 施加集中质量（单位 t = kN / g）
    var massEntries = [];
    for (var ni = 0; ni < meta.all.length; ni++) {
      var wi = nodeW[ni] || 0;
      if (wi <= 1e-12) { continue; }
      var mi = wi / G_ACC_RS;
      var xt = ni + 1;
      if (use3D) {
        L.push("model.mass(" + xt + ", " + num(mi) + ", " + num(mi) + ", " + num(mi) + ", 0.0, 0.0, 0.0)");
      } else if (ndf === 3) {
        L.push("model.mass(" + xt + ", " + num(mi) + ", " + num(mi) + ", 0.0)");
      } else {
        L.push("model.mass(" + xt + ", " + num(mi) + ", " + num(mi) + ")");
      }
      var p3 = use3D ? meta.all[ni] : [meta.all[ni][0], 0.0, meta.all[ni][1]];
      massEntries.push([xt, mi, p3[0], p3[1], p3[2]]);
    }

    // 单元装配（完全复用静态路径几何变换、截面刚度修正、杆端释放/偏心、土弹簧与刚性楼板隔板）
    var engRs = resolveEngOptsX(state, opts);
    var eleTag = 0;
    var beamTags = [];
    var hasMpRs = false;
    var nextAuxTagRs = (meta.nextAuxTag || (meta.all.length + 1));
    var nextAuxMatRs = 90001;
    var nextAuxEleRs = 50000;
    var beamAxesRs = {};
    if (use3D) {
      var relDupsRs = meta.releaseDups || [];
      if (relDupsRs.length) {
        var kRigRs = nextAuxMatRs++;
        L.push("model.uniaxialMaterial('Elastic', " + kRigRs + ", 1.0e10)");
        relDupsRs.forEach(function (rd) {
          L.push("model.node(" + rd.dupTag + ", " + num(rd.p[0]) + ", " + num(rd.p[1]) + ", " + num(rd.p[2]) + ")");
          L.push("model.equalDOF(" + (rd.origAi + 1) + ", " + rd.dupTag + ", 1, 2, 3)");
          var rotDirs = [4];
          if (!rd.relMy) { rotDirs.push(5); }
          if (!rd.relMz) { rotDirs.push(6); }
          var mats = rotDirs.map(function () { return kRigRs; });
          var ax = rd.axes;
          L.push("model.element('zeroLength', " + (nextAuxEleRs++) + ", " + (rd.origAi + 1) + ", " + rd.dupTag +
            ", '-mat', " + mats.join(", ") + ", '-dir', " + rotDirs.join(", ") +
            ", '-orient', " + num(ax.x[0]) + ", " + num(ax.x[1]) + ", " + num(ax.x[2]) + ", " + num(ax.y[0]) + ", " + num(ax.y[1]) + ", " + num(ax.y[2]) + ")");
          hasMpRs = true;
        });
      }
      meta.members.forEach(function (sg) {
        eleTag += 1; sg.eleTag = eleTag; sg.trTag = 1000 + eleTag;
        var ax = sg.axes;
        var extraOff = "";
        if (sg.eccA || sg.eccB) {
          var ea = sg.eccA || [0, 0, 0], eb = sg.eccB || [0, 0, 0];
          extraOff = ", '-jntOffset', " + num(ea[0]) + ", " + num(ea[1]) + ", " + num(ea[2]) + ", " + num(eb[0]) + ", " + num(eb[1]) + ", " + num(eb[2]);
        }
        L.push("model.geomTransf('Linear', " + sg.trTag + ", " + num(ax.y[0]) + ", " + num(ax.y[1]) + ", " + num(ax.y[2]) + extraOff + ")");
      });
      meta.members.forEach(function (sg) {
        var niTag = sg.nodeI != null ? sg.nodeI : (sg.i + 1);
        var njTag = sg.nodeJ != null ? sg.nodeJ : (sg.j + 1);
        if (sg.Asy > 0 && sg.Asz > 0 && sg.G > 0) {
          L.push("model.element('ElasticTimoshenkoBeam', " + sg.eleTag + ", " + niTag + ", " + njTag + ", " +
            num(sg.E) + ", " + num(sg.G) + ", " + num(sg.A) + ", " + num(sg.J) + ", " + num(sg.Iz) + ", " + num(sg.Iy) + ", " +
            num(sg.Asz) + ", " + num(sg.Asy) + ", " + sg.trTag + ")");
        } else {
          L.push("model.element('elasticBeamColumn', " + sg.eleTag + ", [" + niTag + ", " + njTag + "], " +
            num(sg.A) + ", " + num(sg.E) + ", " + num(sg.G) + ", " + num(sg.J) + ", " + num(sg.Iz) + ", " + num(sg.Iy) + ", " + sg.trTag + ")");
        }
        beamTags.push(sg.eleTag);
        beamAxesRs[sg.eleTag] = [sg.axes.x[0], sg.axes.x[1], sg.axes.x[2], sg.axes.y[0], sg.axes.y[1], sg.axes.y[2], sg.axes.z[0], sg.axes.z[1], sg.axes.z[2]];
      });
      (meta.quads || []).forEach(function (qc) {
        eleTag += 1; qc.eleTag = eleTag;
        var tags = qc.g.map(function (gi) { return gi + 1; });
        if (qc.kind === "q4") { L.push("model.element('ASDShellQ4', " + eleTag + ", [" + tags.join(", ") + "], " + qc.stag + ")"); }
        else { L.push("model.element('ASDShellT3', " + eleTag + ", " + tags.join(", ") + ", " + qc.stag + ")"); }
      });
      // 3D 节点弹簧与地下室 m 法侧向土弹簧
      var spRs3 = collectSpringsX(model, meta.idx, engRs.soilM, true);
      spRs3.entries.forEach(function (ent) {
        var pS = meta.all[ent.ai], gTag = nextAuxTagRs++;
        L.push("model.node(" + gTag + ", " + num(pS[0]) + ", " + num(pS[1]) + ", " + num(pS[2]) + ")");
        L.push("model.fix(" + gTag + ", 1, 1, 1, 1, 1, 1)");
        var mTags = [], dTags = [];
        ent.dofs.forEach(function (dk) {
          var mt = nextAuxMatRs++;
          L.push("model.uniaxialMaterial('Elastic', " + mt + ", " + num(dk[1]) + ")");
          mTags.push(mt); dTags.push(dk[0]);
        });
        if (mTags.length) {
          L.push("model.element('zeroLength', " + (nextAuxEleRs++) + ", " + gTag + ", " + (ent.ai + 1) +
            ", '-mat', " + mTags.join(", ") + ", '-dir', " + dTags.join(", ") + ")");
        }
      });
      // 3D 刚性楼板隔板（fixFlags -> fixMerge 对象格式）
      var fixObjRs = {};
      Object.keys(fixFlags).forEach(function (ai) {
        var fl = fixFlags[ai];
        fixObjRs[ai] = { ux: fl[0], uy: fl[1], uz: fl[2], rx: fl[3], ry: fl[4], rz: fl[5] };
      });
      var diaphsRs = collectRigidDiaphragmsX(model, meta.all, meta.idx, meta.members, fixObjRs);
      diaphsRs.forEach(function (dp) {
        var mTag = nextAuxTagRs++;
        L.push("model.node(" + mTag + ", " + num(dp.cx) + ", " + num(dp.cy) + ", " + num(dp.cz) + ")");
        L.push("model.fix(" + mTag + ", 0, 0, 1, 1, 1, 0)");
        L.push("model.rigidDiaphragm(3, " + mTag + ", " + dp.slaves.map(function (gi) { return gi + 1; }).join(", ") + ")");
        hasMpRs = true;
      });
    } else {
      if (meta.kind === "frame") { L.push("model.geomTransf('Linear', 1)"); }
      meta.members.forEach(function (mb) {
        eleTag += 1; mb.eleTag = eleTag;
        var niTag = mb.i + 1, njTag = mb.j + 1;
        if (ndf === 3 && mb.releaseA) {
          var dupA = nextAuxTagRs++, pA = meta.all[mb.i];
          L.push("model.node(" + dupA + ", " + num(pA[0]) + ", " + num(pA[1]) + ")");
          L.push("model.equalDOF(" + niTag + ", " + dupA + ", 1, 2)");
          niTag = dupA; hasMpRs = true;
        }
        if (ndf === 3 && mb.releaseB) {
          var dupB = nextAuxTagRs++, pB = meta.all[mb.j];
          L.push("model.node(" + dupB + ", " + num(pB[0]) + ", " + num(pB[1]) + ")");
          L.push("model.equalDOF(" + njTag + ", " + dupB + ", 1, 2)");
          njTag = dupB; hasMpRs = true;
        }
        if (mb.As > 0 && mb.G > 0) {
          L.push("model.element('ElasticTimoshenkoBeam', " + eleTag + ", " + niTag + ", " + njTag + ", " +
            num(mb.E) + ", " + num(mb.G) + ", " + num(mb.A) + ", " + num(mb.I) + ", " + num(mb.As) + ", 1)");
        } else {
          L.push("model.element('elasticBeamColumn', " + eleTag + ", [" + niTag + ", " + njTag + "], " +
            num(mb.A) + ", " + num(mb.E) + ", " + num(mb.I) + ", 1)");
        }
        beamTags.push(mb.eleTag);
        beamAxesRs[mb.eleTag] = [mb.ux, mb.uz != null ? mb.uz : mb.uy];
      });
      (meta.quads || []).forEach(function (qc) {
        eleTag += 1; qc.eleTag = eleTag;
        var tags = qc.g.map(function (gi) { return gi + 1; });
        if (qc.kind === "q4") {
          L.push("model.element('Quad', " + eleTag + ", [" + tags.join(", ") + "], (" + num(qc.t) + ", " + pyStr(qc.ptype) + ", " + qc.mtag + "))");
        } else {
          L.push("model.element('Tri31', " + eleTag + ", [" + tags.join(", ") + "], " + num(qc.t) + ", " + pyStr(qc.ptype) + ", " + qc.mtag + ")");
        }
      });
      var spRs2 = collectSpringsX(model, meta.idx, 0, false);
      spRs2.entries.forEach(function (ent) {
        var pS = meta.all[ent.ai], gTag = nextAuxTagRs++;
        L.push("model.node(" + gTag + ", " + num(pS[0]) + ", " + num(pS[1]) + ")");
        L.push(ndf === 3 ? ("model.fix(" + gTag + ", 1, 1, 1)") : ("model.fix(" + gTag + ", 1, 1)"));
        var mTags = [], dTags = [];
        ent.dofs.forEach(function (dk) {
          if (dk[0] > ndf) { return; }
          var mt = nextAuxMatRs++;
          L.push("model.uniaxialMaterial('Elastic', " + mt + ", " + num(dk[1]) + ")");
          mTags.push(mt); dTags.push(dk[0]);
        });
        if (mTags.length) {
          L.push("model.element('zeroLength', " + (nextAuxEleRs++) + ", " + gTag + ", " + (ent.ai + 1) +
            ", '-mat', " + mTags.join(", ") + ", '-dir', " + dTags.join(", ") + ")");
        }
      });
    }
    if (hasMpRs) {
      L.push("model.constraints('Transformation')");
    }

    var supTags = Object.keys(fixFlags).filter(function (ai) { return fixFlags[ai].some(function (v) { return v; }); }).map(function (ai) { return (+ai) + 1; });
    var allTags = meta.all.map(function (_, i) { return i + 1; });
    var allCoords = meta.all.map(function (p) { return use3D ? [p[0], p[1], p[2]] : [p[0], 0.0, p[1]]; });
    var nEigReq = Math.min(nFreeMassDof, nModesReq);

    // 写入 Python 模态分析 + OpenSees 原生 responseSpectrumAnalysis + CQC/SRSS 组合逻辑
    L.push("G_ACC = 9.80665");
    L.push("IS_3D = " + (use3D ? "True" : "False"));
    L.push("NDF = " + ndf);
    L.push("METHOD = " + pyStr(method));
    L.push("ALPHA_MAX = " + num(alphaMax));
    L.push("TG = " + num(tg));
    L.push("ZETA = " + num(zeta));
    L.push("PSI_T = " + num(psiT));
    L.push("VERT_SEISMIC = " + ((cfg.vertSeismic || opts.includeVertical) ? "True" : "False"));
    L.push("ECC_ENABLED = " + ((use3D && cfg.eccentricity !== false) ? "True" : "False"));
    L.push("N_EIG = " + nEigReq);
    L.push("MASS_LIST = " + JSON.stringify(massEntries));
    L.push("ALL_TAGS = " + JSON.stringify(allTags));
    L.push("ALL_COORDS = " + JSON.stringify(allCoords));
    L.push("SUP_TAGS = " + JSON.stringify(supTags));
    L.push("BEAM_TAGS = " + JSON.stringify(beamTags));
    L.push("FIX_MAP = " + JSON.stringify(fixFlags));
    L.push("");
    L.push("gamma_sp = 0.9 + (0.05 - ZETA) / (0.3 + 6.0 * ZETA)");
    L.push("eta1_sp = max(0.0, 0.02 + (0.05 - ZETA) / (4.0 + 32.0 * ZETA))");
    L.push("eta2_sp = max(0.55, 1.0 + (0.05 - ZETA) / (0.08 + 1.6 * ZETA))");
    L.push("def gb_alpha(T):");
    L.push("    if ALPHA_MAX <= 0: return 0.0");
    L.push("    t = max(0.0, float(T))");
    L.push("    if t < 0.1: return (0.45 + (eta2_sp - 0.45) * (t / 0.1)) * ALPHA_MAX");
    L.push("    if t <= TG: return eta2_sp * ALPHA_MAX");
    L.push("    if t <= 5.0 * TG: return ((TG / t) ** gamma_sp) * eta2_sp * ALPHA_MAX");
    L.push("    a5 = (0.2 ** gamma_sp) * eta2_sp");
    L.push("    return max(0.0, (a5 - eta1_sp * (t - 5.0 * TG)) * ALPHA_MAX)");
    L.push("def cqc_rho(Ti, Tj, z):");
    L.push("    if Ti <= 1e-12 or Tj <= 1e-12: return 0.0");
    L.push("    r = (Tj / Ti) if Tj <= Ti else (Ti / Tj)");
    L.push("    num_v = 8.0 * z * z * (1.0 + r) * (r ** 1.5)");
    L.push("    den_v = (1.0 - r * r) ** 2 + 4.0 * z * z * r * ((1.0 + r) ** 2)");
    L.push("    return 1.0 if den_v < 1e-18 else max(0.0, min(1.0, num_v / den_v))");
    L.push("def combine_vals(vals, use_cqc, rho_m):");
    L.push("    m = len(vals)");
    L.push("    if m == 0: return 0.0");
    L.push("    if not use_cqc:");
    L.push("        return math.sqrt(max(0.0, sum(v * v for v in vals)))");
    L.push("    s = 0.0");
    L.push("    for i in range(m):");
    L.push("        vi = vals[i]");
    L.push("        if not vi: continue");
    L.push("        s += vi * vi");
    L.push("        for j in range(i + 1, m):");
    L.push("            vj = vals[j]");
    L.push("            if vj and rho_m[i][j]: s += 2.0 * rho_m[i][j] * vi * vj");
    L.push("    return math.sqrt(max(0.0, s))");
    L.push("");
    L.push("out = {'ok': False, 'engine': 'OpenSees/xara', 'is3D': IS_3D, 'method': METHOD, 'error': None}");
    L.push("try:");
    L.push("    try:");
    L.push("        raw_eigs = model.eigen('-fullGenLapack', N_EIG)");
    L.push("    except Exception:");
    L.push("        raw_eigs = model.eigen(N_EIG)");
    L.push("    if isinstance(raw_eigs, (int, float)): raw_eigs = [float(raw_eigs)]");
    L.push("    else: raw_eigs = [float(v) for v in raw_eigs]");
    L.push("    model.eval('modalProperties -unorm')");
    L.push("    tot_mx = sum(m for (xt, m, x, y, z) in MASS_LIST if not FIX_MAP.get(str(xt - 1), [0]*6)[0])");
    L.push("    tot_my = sum(m for (xt, m, x, y, z) in MASS_LIST if IS_3D and not FIX_MAP.get(str(xt - 1), [0]*6)[1])");
    L.push("    tot_mz = sum(m for (xt, m, x, y, z) in MASS_LIST if not FIX_MAP.get(str(xt - 1), [0]*6)[2 if IS_3D else 1])");
    L.push("    z_levels = sorted(set(round(c[2], 2) for c in ALL_COORDS))");
    L.push("    z_top = max(z_levels) if z_levels else 0.0");
    L.push("    top_tags = [ALL_TAGS[i] for i, c in enumerate(ALL_COORDS) if abs(c[2] - z_top) <= 0.05]");
    L.push("    modes = []");
    L.push("    valid_os_modes = []");
    L.push("    for idx_m, lam in enumerate(raw_eigs, 1):");
    L.push("        if not math.isfinite(lam) or lam <= 1e-10 or lam > 1e14: continue");
    L.push("        omega_raw = math.sqrt(lam)");
    L.push("        T_raw = 2.0 * math.pi / omega_raw");
    L.push("        T_red = T_raw * PSI_T");
    L.push("        gm = 0.0; Lx = 0.0; Ly = 0.0; Lz = 0.0");
    L.push("        evs = {}");
    L.push("        for (xt, m, x, y, z) in MASS_LIST:");
    L.push("            ev = [float(v) for v in model.nodeEigenvector(xt, idx_m)]");
    L.push("            evs[xt] = ev");
    L.push("            if IS_3D:");
    L.push("                gm += m * (ev[0]*ev[0] + ev[1]*ev[1] + ev[2]*ev[2])");
    L.push("                Lx += m * ev[0]; Ly += m * ev[1]; Lz += m * ev[2]");
    L.push("            else:");
    L.push("                gm += m * (ev[0]*ev[0] + ev[1]*ev[1])");
    L.push("                Lx += m * ev[0]; Lz += m * ev[1]");
    L.push("        if gm <= 1e-18: continue");
    L.push("        mp_x = ((Lx*Lx / gm) / tot_mx * 100.0) if tot_mx > 1e-12 else 0.0");
    L.push("        mp_y = ((Ly*Ly / gm) / tot_my * 100.0) if (IS_3D and tot_my > 1e-12) else 0.0");
    L.push("        mp_z = ((Lz*Lz / gm) / tot_mz * 100.0) if tot_mz > 1e-12 else 0.0");
    L.push("        ex = 0.0; ey = 0.0; erot = 0.0; ez = 0.0");
    L.push("        if not IS_3D:");
    L.push("            for (xt, m, x, y, z) in MASS_LIST:");
    L.push("                ev = evs[xt]; ex += m*ev[0]*ev[0]; ez += m*ev[1]*ev[1]");
    L.push("        else:");
    L.push("            by_z = {}");
    L.push("            for (xt, m, x, y, z) in MASS_LIST:");
    L.push("                zk = round(z, 2); ev = evs[xt]");
    L.push("                b = by_z.setdefault(zk, [0.0, 0.0, 0.0])");
    L.push("                b[0] += m; b[1] += m * ev[0]; b[2] += m * ev[1]");
    L.push("            for (xt, m, x, y, z) in MASS_LIST:");
    L.push("                zk = round(z, 2); ev = evs[xt]; b = by_z[zk]");
    L.push("                ax = b[1]/b[0] if b[0] > 1e-12 else 0.0; ay = b[2]/b[0] if b[0] > 1e-12 else 0.0");
    L.push("                ex += m*ax*ax; ey += m*ay*ay; erot += m*((ev[0]-ax)**2 + (ev[1]-ay)**2); ez += m*ev[2]*ev[2]");
    L.push("        eh = ex + ey + erot");
    L.push("        uxf = ex/eh if eh > 1e-14 else 0.0; uyf = ey/eh if eh > 1e-14 else 0.0; rzf = erot/eh if eh > 1e-14 else 0.0");
    L.push("        alp = gb_alpha(T_red)");
    L.push("        valid_os_modes.append(idx_m)");
    L.push("        modes.append({'mode': len(modes)+1, 'osMode': idx_m, 'Traw': T_raw, 'T': T_red, 'freq': 1.0/max(1e-9, T_red),");
    L.push("                      'uxFactor': uxf, 'uyFactor': uyf, 'rzFactor': rzf, 'isTorsion': rzf >= 0.50,");
    L.push("                      'isVertOnly': (ez > 4.0*eh and mp_x < 1.0 and mp_y < 1.0),");
    L.push("                      'massPartX': mp_x, 'massPartY': mp_y, 'massPartZ': mp_z, 'alpha': alp})");
    L.push("    n_m = len(modes)");
    L.push("    rho_mat = [[1.0 if i == j else cqc_rho(modes[i]['T'], modes[j]['T'], ZETA) for j in range(n_m)] for i in range(n_m)]");
    L.push("    # 构造严格递增的 GB 50011 谱曲线点（精确含所有折点与各阶原始周期 T_raw，确保 OpenSees 插值零误差）");
    L.push("    t_knots = [0.0, 0.1 / max(1e-6, PSI_T), TG / max(1e-6, PSI_T), (5.0 * TG) / max(1e-6, PSI_T)]");
    L.push("    t_knots.extend(m['Traw'] for m in modes)");
    L.push("    t_knots.extend([0.2 * k for k in range(1, 31)])");
    L.push("    t_knots.append(max(10.0, (max(m['Traw'] for m in modes) if modes else 1.0) + 1.0))");
    L.push("    t_knots = sorted(t for t in t_knots if t >= 0.0 and math.isfinite(t))");
    L.push("    tn_u = []");
    L.push("    for t in t_knots:");
    L.push("        if not tn_u or t - tn_u[-1] > 1e-7: tn_u.append(t)");
    L.push("    sa_h = [gb_alpha(t * PSI_T) * G_ACC for t in tn_u]");
    L.push("    sa_v = [0.65 * v for v in sa_h]");
    L.push("    tn_str = ' '.join(f'{t:.12g}' for t in tn_u)");
    L.push("    sah_str = ' '.join(f'{v:.12g}' for v in sa_h)");
    L.push("    sav_str = ' '.join(f'{v:.12g}' for v in sa_v)");
    L.push("    dir_specs = [('Ex', 1, sah_str)]");
    L.push("    if IS_3D: dir_specs.append(('Ey', 2, sah_str))");
    L.push("    if VERT_SEISMIC: dir_specs.append(('Ez', 3 if IS_3D else 2, sav_str))");
    L.push("    directions = {}");
    L.push("    BEAM_AXES = " + JSON.stringify(beamAxesRs));
    L.push("    def _gf_to_lf_rs(gf, ax):");
    L.push("        if IS_3D:");
    L.push("            xx,xy,xz,yx,yy,yz,zx,zy,zz = ax");
    L.push("            return [gf[0]*xx+gf[1]*xy+gf[2]*xz, -(gf[0]*zx+gf[1]*zy+gf[2]*zz), gf[0]*yx+gf[1]*yy+gf[2]*yz, gf[3]*xx+gf[4]*xy+gf[5]*xz, -(gf[3]*zx+gf[4]*zy+gf[5]*zz), gf[3]*yx+gf[4]*yy+gf[5]*yz, gf[6]*xx+gf[7]*xy+gf[8]*xz, -(gf[6]*zx+gf[7]*zy+gf[8]*zz), gf[6]*yx+gf[7]*yy+gf[8]*yz, gf[9]*xx+gf[10]*xy+gf[11]*xz, -(gf[9]*zx+gf[10]*zy+gf[11]*zz), gf[9]*yx+gf[10]*yy+gf[11]*yz]");
    L.push("        c, s = ax");
    L.push("        return [c*gf[0]+s*gf[1], -s*gf[0]+c*gf[1], gf[2], c*gf[3]+s*gf[4], -s*gf[3]+c*gf[4], gf[5]]");
    L.push("    for (dkey, did, sa_str) in dir_specs:");
    L.push("        m_base = []");
    L.push("        m_disp = {xt: [[] for _ in range(NDF)] for xt in ALL_TAGS}");
    L.push("        m_beam = {et: [[] for _ in range(12 if IS_3D else 6)] for et in BEAM_TAGS}");
    L.push("        for os_m in valid_os_modes:");
    L.push("            model.eval(f'responseSpectrumAnalysis {did} -Tn {{{tn_str}}} -Sa {{{sa_str}}} -mode {os_m}')");
    L.push("            model.reactions()");
    L.push("            vb = 0.0");
    L.push("            for st in SUP_TAGS:");
    L.push("                rr = model.nodeReaction(st)");
    L.push("                if did - 1 < len(rr): vb += -float(rr[did - 1])");
    L.push("            m_base.append(vb)");
    L.push("            for xt in ALL_TAGS:");
    L.push("                dd = model.nodeDisp(xt)");
    L.push("                for c in range(NDF): m_disp[xt][c].append(float(dd[c]) if c < len(dd) else 0.0)");
    L.push("            for et in BEAM_TAGS:");
    L.push("                lf = _gf_to_lf_rs(model.eleResponse(et, 'globalForce'), BEAM_AXES[str(et)])");
    L.push("                for c in range(len(m_beam[et])): m_beam[et][c].append(float(lf[c]) if c < len(lf) else 0.0)");
    L.push("        vb_cqc = combine_vals(m_base, True, rho_mat)");
    L.push("        vb_srss = combine_vals(m_base, False, rho_mat)");
    L.push("        roof_cqc = 0.0; roof_srss = 0.0; maxd_cqc = 0.0; maxd_srss = 0.0");
    L.push("        for xt in ALL_TAGS:");
    L.push("            dc = [combine_vals(m_disp[xt][c], True, rho_mat) for c in range(NDF)]");
    L.push("            ds = [combine_vals(m_disp[xt][c], False, rho_mat) for c in range(NDF)]");
    L.push("            if IS_3D:");
    L.push("                mc = math.sqrt(dc[0]*dc[0] + dc[1]*dc[1] + dc[2]*dc[2]) * 1000.0");
    L.push("                ms = math.sqrt(ds[0]*ds[0] + ds[1]*ds[1] + ds[2]*ds[2]) * 1000.0");
    L.push("            else:");
    L.push("                mc = math.hypot(dc[0], dc[1]) * 1000.0");
    L.push("                ms = math.hypot(ds[0], ds[1]) * 1000.0");
    L.push("            if mc > maxd_cqc: maxd_cqc = mc");
    L.push("            if ms > maxd_srss: maxd_srss = ms");
    L.push("            if xt in top_tags:");
    L.push("                rc = dc[did - 1] * 1000.0; rs_v = ds[did - 1] * 1000.0");
    L.push("                if rc > roof_cqc: roof_cqc = rc");
    L.push("                if rs_v > roof_srss: roof_srss = rs_v");
    L.push("        maxM_cqc = 0.0; maxM_srss = 0.0; maxV_cqc = 0.0; maxV_srss = 0.0; maxN_cqc = 0.0; maxN_srss = 0.0");
    L.push("        for et in BEAM_TAGS:");
    L.push("            fc = [combine_vals(m_beam[et][c], True, rho_mat) for c in range(len(m_beam[et]))]");
    L.push("            fs = [combine_vals(m_beam[et][c], False, rho_mat) for c in range(len(m_beam[et]))]");
    L.push("            if IS_3D:");
    L.push("                maxN_cqc = max(maxN_cqc, fc[0], fc[6]); maxN_srss = max(maxN_srss, fs[0], fs[6])");
    L.push("                maxV_cqc = max(maxV_cqc, fc[1], fc[2], fc[7], fc[8]); maxV_srss = max(maxV_srss, fs[1], fs[2], fs[7], fs[8])");
    L.push("                maxM_cqc = max(maxM_cqc, fc[4], fc[5], fc[10], fc[11]); maxM_srss = max(maxM_srss, fs[4], fs[5], fs[10], fs[11])");
    L.push("            else:");
    L.push("                maxN_cqc = max(maxN_cqc, fc[0], fc[3]); maxN_srss = max(maxN_srss, fs[0], fs[3])");
    L.push("                maxV_cqc = max(maxV_cqc, fc[1], fc[4]); maxV_srss = max(maxV_srss, fs[1], fs[4])");
    L.push("                maxM_cqc = max(maxM_cqc, fc[2], fc[5]); maxM_srss = max(maxM_srss, fs[2], fs[5])");
    L.push("        use_cqc = (METHOD == 'CQC')");
    L.push("        directions[dkey] = {");
    L.push("            'baseShearCQC': vb_cqc, 'baseShearSRSS': vb_srss, 'baseShear': vb_cqc if use_cqc else vb_srss,");
    L.push("            'roofDispMmCQC': roof_cqc, 'roofDispMmSRSS': roof_srss, 'roofDispMm': roof_cqc if use_cqc else roof_srss,");
    L.push("            'maxDispMmCQC': maxd_cqc, 'maxDispMmSRSS': maxd_srss, 'maxDispMm': maxd_cqc if use_cqc else maxd_srss,");
    L.push("            'maxM_CQC': maxM_cqc, 'maxM_SRSS': maxM_srss, 'maxM': maxM_cqc if use_cqc else maxM_srss,");
    L.push("            'maxV_CQC': maxV_cqc, 'maxV_SRSS': maxV_srss, 'maxV': maxV_cqc if use_cqc else maxV_srss,");
    L.push("            'maxN_CQC': maxN_cqc, 'maxN_SRSS': maxN_srss, 'maxN': maxN_cqc if use_cqc else maxN_srss");
    L.push("        }");
    L.push("    if IS_3D and ECC_ENABLED and len(modes) > 0:");
    L.push("        xs_a = [c[0] for c in ALL_COORDS]; ys_a = [c[1] for c in ALL_COORDS]");
    L.push("        Bx_a = (max(xs_a) - min(xs_a)) if xs_a else 0.0; By_a = (max(ys_a) - min(ys_a)) if ys_a else 0.0");
    L.push("        cm_by_z = {}");
    L.push("        for (xt, m, x, y, z) in MASS_LIST:");
    L.push("            zk = round(z, 2); b = cm_by_z.setdefault(zk, [0.0, 0.0, 0.0])");
    L.push("            b[0] += m; b[1] += m * x; b[2] += m * y");
    L.push("        I_r = 0.0; M_tot_e = max(1e-9, 0.5 * (tot_mx + tot_my))");
    L.push("        for (xt, m, x, y, z) in MASS_LIST:");
    L.push("            b = cm_by_z[round(z, 2)]; xm = b[1]/b[0] if b[0] > 1e-12 else 0.0; ym = b[2]/b[0] if b[0] > 1e-12 else 0.0");
    L.push("            I_r += m * ((x - xm)**2 + (y - ym)**2)");
    L.push("        mode_eig_info = []");
    L.push("        for mi_e, md_e in enumerate(modes):");
    L.push("            os_m = md_e['osMode']; om_r = 2.0 * math.pi / max(1e-9, md_e['Traw'])");
    L.push("            gm_e = 0.0; Lx_e = 0.0; Ly_e = 0.0; Lth_e = 0.0; ev_all = {}");
    L.push("            for xt in ALL_TAGS:");
    L.push("                ev_all[xt] = [float(v) for v in model.nodeEigenvector(xt, os_m)]");
    L.push("            for (xt, m, x, y, z) in MASS_LIST:");
    L.push("                ev = ev_all[xt]; b = cm_by_z[round(z, 2)]");
    L.push("                xm = b[1]/b[0] if b[0] > 1e-12 else 0.0; ym = b[2]/b[0] if b[0] > 1e-12 else 0.0");
    L.push("                gm_e += m * (ev[0]*ev[0] + ev[1]*ev[1] + ev[2]*ev[2])");
    L.push("                Lx_e += m * ev[0]; Ly_e += m * ev[1]; Lth_e += m * (-(y - ym) * ev[0] + (x - xm) * ev[1])");
    L.push("            gm_e = max(1e-18, gm_e)");
    L.push("            mode_eig_info.append((om_r, md_e['alpha'], Lx_e / gm_e, Ly_e / gm_e, Lth_e / gm_e, ev_all))");
    L.push("        ecc_specs = [('Ex+', 1, +1, By_a), ('Ex-', 1, -1, By_a), ('Ey+', 2, +1, Bx_a), ('Ey-', 2, -1, Bx_a)]");
    L.push("        use_cqc = (METHOD == 'CQC')");
    L.push("        for (ekey, edid, esgn, lperp) in ecc_specs:");
    L.push("            if lperp <= 1e-6: continue");
    L.push("            ea = esgn * 0.05 * lperp");
    L.push("            rGy2 = (I_r / M_tot_e) if I_r > 1e-9 else max(1.0, lperp * lperp / 12.0)");
    L.push("            m_base_e = []; m_disp_e = {xt: [[] for _ in range(3)] for xt in ALL_TAGS}");
    L.push("            for (om_r, alp_e, gx_e, gy_e, gth_e, ev_all) in mode_eig_info:");
    L.push("                g_dir = gx_e if edid == 1 else gy_e");
    L.push("                g_ecc = g_dir + (ea / max(1e-6, rGy2)) * gth_e");
    L.push("                sc = g_ecc * alp_e * G_ACC / max(1e-12, om_r * om_r)");
    L.push("                vb_m = 0.0");
    L.push("                for (xt, m, x, y, z) in MASS_LIST:");
    L.push("                    vb_m += alp_e * G_ACC * g_ecc * ev_all[xt][edid - 1] * m");
    L.push("                m_base_e.append(vb_m)");
    L.push("                for xt in ALL_TAGS:");
    L.push("                    ev = ev_all[xt]");
    L.push("                    for c in range(3): m_disp_e[xt][c].append(sc * ev[c])");
    L.push("            vb_c = combine_vals(m_base_e, True, rho_mat); vb_s = combine_vals(m_base_e, False, rho_mat)");
    L.push("            rc_e = 0.0; rs_e = 0.0; md_c = 0.0; md_s = 0.0");
    L.push("            for xt in ALL_TAGS:");
    L.push("                dc = [combine_vals(m_disp_e[xt][c], True, rho_mat) for c in range(3)]");
    L.push("                ds = [combine_vals(m_disp_e[xt][c], False, rho_mat) for c in range(3)]");
    L.push("                mc = math.sqrt(dc[0]*dc[0] + dc[1]*dc[1] + dc[2]*dc[2]) * 1000.0");
    L.push("                ms = math.sqrt(ds[0]*ds[0] + ds[1]*ds[1] + ds[2]*ds[2]) * 1000.0");
    L.push("                if mc > md_c: md_c = mc");
    L.push("                if ms > md_s: md_s = ms");
    L.push("                if xt in top_tags:");
    L.push("                    if dc[edid - 1] * 1000.0 > rc_e: rc_e = dc[edid - 1] * 1000.0");
    L.push("                    if ds[edid - 1] * 1000.0 > rs_e: rs_e = ds[edid - 1] * 1000.0");
    L.push("            directions[ekey] = {");
    L.push("                'eccSign': esgn, 'baseShearCQC': vb_c, 'baseShearSRSS': vb_s, 'baseShear': vb_c if use_cqc else vb_s,");
    L.push("                'roofDispMmCQC': rc_e, 'roofDispMmSRSS': rs_e, 'roofDispMm': rc_e if use_cqc else rs_e,");
    L.push("                'maxDispMmCQC': md_c, 'maxDispMmSRSS': md_s, 'maxDispMm': md_c if use_cqc else md_s");
    L.push("            }");
    L.push("    T1 = 0.0; T1m = 0; Tt = 0.0; Ttm = 0");
    L.push("    for md in modes:");
    L.push("        if not T1 and not md['isTorsion'] and not md['isVertOnly']: T1 = md['T']; T1m = md['mode']");
    L.push("        if not Tt and md['isTorsion']: Tt = md['T']; Ttm = md['mode']");
    L.push("    if not T1 and modes: T1 = modes[0]['T']; T1m = modes[0]['mode']");
    L.push("    out['ok'] = len(modes) > 0");
    L.push("    out['modes'] = modes");
    L.push("    out['directions'] = directions");
    L.push("    out['summary'] = {");
    L.push("        'nModes': len(modes), 'T1': T1, 'T1Mode': T1m, 'Tt': Tt, 'TtMode': Ttm,");
    L.push("        'periodRatio': (Tt / T1) if (T1 > 1e-9 and Tt > 1e-9) else None,");
    L.push("        'cumMassX': sum(m['massPartX'] for m in modes), 'cumMassY': sum(m['massPartY'] for m in modes),");
    L.push("        'baseShearExCQC': directions['Ex']['baseShearCQC'] if 'Ex' in directions else 0.0,");
    L.push("        'baseShearExSRSS': directions['Ex']['baseShearSRSS'] if 'Ex' in directions else 0.0,");
    L.push("        'baseShearEyCQC': directions['Ey']['baseShearCQC'] if 'Ey' in directions else 0.0,");
    L.push("        'baseShearEySRSS': directions['Ey']['baseShearSRSS'] if 'Ey' in directions else 0.0");
    L.push("    }");
    L.push("except Exception as _ex:");
    L.push("    out['ok'] = False");
    L.push("    out['error'] = str(_ex)");
    L.push("print('FRAMELAB_JSON_BEGIN')");
    L.push("print(json.dumps(out))");
    L.push("print('FRAMELAB_JSON_END')");

    return { script: L.join("\n") + "\n", meta: meta, is3D: use3D, ndf: ndf, method: method, nEig: nEigReq };
  }

  // 自研 response_spectrum.js vs OpenSees/xara 交叉印证对比
  function compareSpectrum(builtinRes, osRes) {
    if (!builtinRes || !builtinRes.ok || !osRes || !osRes.ok) {
      return { ok: false, error: (!builtinRes || !builtinRes.ok) ? "缺少自研反应谱结果" : ("OpenSees 反应谱失败：" + ((osRes && osRes.error) || "")) };
    }
    function pctDiff(a, b) {
      var den = Math.max(Math.abs(a || 0), Math.abs(b || 0), 1e-9);
      return Math.abs((a || 0) - (b || 0)) / den * 100;
    }
    var nComp = Math.min((builtinRes.modes || []).length, (osRes.modes || []).length);
    var modeRows = [], maxPeriodDiffPct = 0;
    for (var i = 0; i < nComp; i++) {
      var bm = builtinRes.modes[i], om = osRes.modes[i];
      var dp = pctDiff(bm.T, om.T);
      if (i < 6 && dp > maxPeriodDiffPct) { maxPeriodDiffPct = dp; }
      modeRows.push({
        mode: i + 1,
        T_builtin: bm.T, T_os: om.T, diffPct: dp,
        mx_builtin: bm.massPartX, mx_os: om.massPartX,
        my_builtin: bm.massPartY, my_os: om.massPartY
      });
    }
    var dirRows = [], maxShearDiffPct = 0;
    ["Ex", "Ey", "Ez"].forEach(function (dk) {
      var bd = builtinRes.directions && builtinRes.directions[dk];
      var od = osRes.directions && osRes.directions[dk];
      if (!bd || !od) { return; }
      var cqcDiff = pctDiff(bd.baseShearCQC, od.baseShearCQC);
      var srssDiff = pctDiff(bd.baseShearSRSS, od.baseShearSRSS);
      if (dk !== "Ez") { maxShearDiffPct = Math.max(maxShearDiffPct, cqcDiff, srssDiff); }
      var bRoof = (bd.stories && bd.stories.length) ? bd.stories[bd.stories.length - 1].maxDispMm : (bd.ana && bd.ana.res ? bd.ana.res.roof : 0);
      var oRoof = (builtinRes.method === "SRSS") ? od.roofDispMmSRSS : od.roofDispMmCQC;
      var roofDiff = pctDiff(bRoof, oRoof);
      var bMaxM = bd.ana && bd.ana.res ? bd.ana.res.maxM : 0;
      var oMaxM = (builtinRes.method === "SRSS") ? od.maxM_SRSS : od.maxM_CQC;
      dirRows.push({
        dir: dk,
        cqc_builtin: bd.baseShearCQC, cqc_os: od.baseShearCQC, cqcDiffPct: cqcDiff,
        srss_builtin: bd.baseShearSRSS, srss_os: od.baseShearSRSS, srssDiffPct: srssDiff,
        roof_builtin: bRoof, roof_os: oRoof, roofDiffPct: roofDiff,
        maxM_builtin: bMaxM, maxM_os: oMaxM, maxMDiffPct: pctDiff(bMaxM, oMaxM)
      });
    });
    return {
      ok: true,
      method: builtinRes.method,
      is3D: !!builtinRes.is3D,
      maxPeriodDiffPct: maxPeriodDiffPct,
      maxShearDiffPct: maxShearDiffPct,
      consistent: maxPeriodDiffPct < 3.0 && maxShearDiffPct < 5.0,
      summary: {
        T1_builtin: builtinRes.summary.T1, T1_os: osRes.summary.T1, T1_diffPct: pctDiff(builtinRes.summary.T1, osRes.summary.T1),
        TtRatio_builtin: builtinRes.summary.periodRatio, TtRatio_os: osRes.summary.periodRatio,
        cumMassX_builtin: builtinRes.summary.cumMassX, cumMassX_os: osRes.summary.cumMassX,
        cumMassY_builtin: builtinRes.summary.cumMassY, cumMassY_os: osRes.summary.cumMassY
      },
      modeRows: modeRows,
      dirRows: dirRows
    };
  }

  function renderCompareHtml(cmp) {
    if (!cmp || !cmp.ok) {
      return '<div class="cb-sec"><h3>六、自研引擎 vs OpenSees (xara) 模态/反应谱交叉印证</h3><div class="cb-subcell">✘ 对标失败：' + String((cmp && cmp.error) || "未知错误").replace(/</g, "&lt;") + '</div></div>';
    }
    function fx(v, d) { return (v != null && isFinite(v)) ? Number(v).toFixed(d == null ? 2 : d) : "—"; }
    var h = ['<div class="cb-sec" id="rs-xara-cmp"><h3>六、自研引擎 vs OpenSees (xara) 真机交叉印证（' + (cmp.consistent ? '✔ 高度吻合' : '⚠ 存在理论差异，2D梁含剪切变形差异属正常') + '）</h3>'];
    h.push('<div class="cb-subcell" style="margin-bottom:6px">注：OpenSees 侧运行原生 <code>eigen(\'-fullGenLapack\')</code> + <code>modalProperties</code> + <code>responseSpectrumAnalysis</code>（Euler-Bernoulli 梁，未做 §5.2.5 最小剪重比放大，与自研原值逐项直比）。前 6 阶周期最大偏差 <b>' + fx(cmp.maxPeriodDiffPct, 3) + '%</b>，基底剪力最大偏差 <b>' + fx(cmp.maxShearDiffPct, 3) + '%</b>。</div>');

    h.push('<div class="cb-tbl-wrap" style="margin-bottom:8px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>方向</th><th>自研 CQC(kN)</th><th>OpenSees CQC(kN)</th><th>CQC 偏差</th><th>自研 SRSS(kN)</th><th>OpenSees SRSS(kN)</th><th>SRSS 偏差</th><th>自研顶位移(mm)</th><th>OS 顶位移(mm)</th><th>位移偏差</th></tr></thead><tbody>');
    cmp.dirRows.forEach(function (r) {
      h.push('<tr><td style="text-align:center"><b>' + r.dir + '</b></td>');
      h.push('<td>' + fx(r.cqc_builtin, 2) + '</td><td>' + fx(r.cqc_os, 2) + '</td><td><b>' + fx(r.cqcDiffPct, 2) + '%</b></td>');
      h.push('<td>' + fx(r.srss_builtin, 2) + '</td><td>' + fx(r.srss_os, 2) + '</td><td><b>' + fx(r.srssDiffPct, 2) + '%</b></td>');
      h.push('<td>' + fx(r.roof_builtin, 3) + '</td><td>' + fx(r.roof_os, 3) + '</td><td>' + fx(r.roofDiffPct, 2) + '%</td></tr>');
    });
    h.push('</tbody></table></div>');

    h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>振型</th><th>自研周期 T(s)</th><th>OpenSees T(s)</th><th>周期偏差</th><th>自研质量X%</th><th>OS 质量X%</th>' + (cmp.is3D ? '<th>自研质量Y%</th><th>OS 质量Y%</th>' : '') + '</tr></thead><tbody>');
    cmp.modeRows.slice(0, 12).forEach(function (r) {
      h.push('<tr><td style="text-align:center"><b>M' + r.mode + '</b></td><td>' + fx(r.T_builtin, 4) + '</td><td>' + fx(r.T_os, 4) + '</td><td><b>' + fx(r.diffPct, 3) + '%</b></td>');
      h.push('<td>' + fx(r.mx_builtin, 2) + '</td><td>' + fx(r.mx_os, 2) + '</td>' + (cmp.is3D ? ('<td>' + fx(r.my_builtin, 2) + '</td><td>' + fx(r.my_os, 2) + '</td>') : '') + '</tr>');
    });
    h.push('</tbody></table></div></div>');
    return h.join("");
  }

  function runSpectrumFromUI(opts) {
    opts = opts || {};
    var st;
    try { st = currentState(); }
    catch (e) { setStatus("采集模型失败：" + e.message); return Promise.reject(e); }
    var built;
    try { built = buildSpectrumScript(st, opts); }
    catch (e) {
      setStatus("无法导出 OpenSees 反应谱脚本：" + e.message);
      if (!opts.silent && typeof alert === "function") { alert("无法导出 OpenSees 反应谱脚本：" + e.message); }
      return Promise.reject(e);
    }
    setStatus("已导出 OpenSees 反应谱脚本（" + built.script.split("\n").length + " 行），正在调用 OpenSees eigen + responseSpectrumAnalysis…");
    var rsSummaryEl = $("rs-summary-box");
    if (rsSummaryEl) { rsSummaryEl.textContent = "⏳ 正在调用 OpenSees (xara) 进行模态与反应谱交叉印证…"; }
    return runOnBridge(built.script).then(function (osRes) {
      var builtinRes = (global.FrameLab && global.FrameLab.runResponseSpectrum)
        ? global.FrameLab.runResponseSpectrum({ silent: true, keepView: true })
        : null;
      var cmp = compareSpectrum(builtinRes, osRes);
      if (global.FrameLab && global.FrameLab.setSpectrumCrossCheck) {
        global.FrameLab.setSpectrumCrossCheck(cmp, osRes);
      }
      setStatus("✔ OpenSees 模态/反应谱对标完成：前6阶周期最大偏差 " + cmp.maxPeriodDiffPct.toFixed(3) + "%，基底剪力最大偏差 " + cmp.maxShearDiffPct.toFixed(3) + "%。");
      if (global.FrameLab && global.FrameLab.openResponseSpectrumReport) {
        global.FrameLab.openResponseSpectrumReport();
      }
      return { osRes: osRes, builtinRes: builtinRes, compare: cmp };
    }).catch(function (e) {
      setStatus("OpenSees 反应谱调用失败：" + e.message + "。请确认已启动 <code>uv run --no-sync xara_server.py --port 8007</code>。");
      if (!opts.silent && typeof alert === "function") {
        alert("OpenSees 反应谱对标失败：" + e.message + "\n\n请先在项目目录启动桥接服务：uv run --no-sync xara_server.py --port 8007");
      }
      throw e;
    });
  }

  function copySpectrumScript(opts) {
    var st = currentState();
    var built = buildSpectrumScript(st, opts || {});
    function done() { setStatus("OpenSees 模态/反应谱脚本已复制到剪贴板。"); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(built.script).then(done, function () { setStatus("复制失败。"); });
    }
    return built.script;
  }

  function init() {
    if (typeof document === "undefined") { return; }
    function on(id, fn) {
      var el = document.getElementById(id);
      if (el && !el._xaraWired) { el._xaraWired = true; el.addEventListener("click", fn); }
    }
    on("btn-xara-run", function () { runFromUI(); });
    on("btn-xara-back", function () { backToBuiltin(); });
    on("btn-xara-dl", function () { try { downloadScript(); } catch (e) { setStatus("导出失败：" + e.message); } });
    on("btn-xara-copy", function () { try { copyScript(); } catch (e) { setStatus("导出失败：" + e.message); } });
    on("btn-rs-xara", function () { runSpectrumFromUI({}).catch(function () {}); });
    on("btn-buckle-xara", function () { runBucklingFromUI({}).catch(function () {}); });
    probeServer();
  }


  function buildBucklingScript(ctx, opts) {
    opts = opts || {};
    var nModes = Math.max(1, Math.min(20, Number(opts.numModes || 6)));
    var base = isTrue3D(ctx) ? buildScriptTrue3D(ctx) : buildScript(ctx);
    var extra = [
      "",
      "# === FrameLab 线性特征值屈曲分析（OpenSees / xara，P-Delta 几何刚度口径） ===",
      "import json as _json",
      "ops.wipeAnalysis()",
      "ops.constraints('Transformation')",
      "ops.numberer('RCM')",
      "ops.system('FullGeneral')",
      "ops.algorithm('Linear')",
      "ops.integrator('LoadControl', 1.0)",
      "ops.analysis('Static')",
      "ops.analyze(1)",
      "try:",
      "    eig_vals = ops.eigen('-fullGenLapack', " + nModes + ")",
      "except Exception:",
      "    eig_vals = ops.eigen(" + nModes + ")",
      "pos_lams = [float(v) for v in (eig_vals or []) if v is not None and float(v) > 1e-9]",
      "print('=== 特征值屈曲模态 (λ_cr) ===')",
      "for idx, lam in enumerate(pos_lams, 1):",
      "    print(f'Mode {idx}: lambda = {lam:.4f}')",
      "print('__FRAMELAB_BUCKLE_JSON__' + _json.dumps({'ok': True, 'lambdas': pos_lams}))"
    ].join("\n");
    return base + extra + "\n";
  }

  function compareBuckling(builtinRes, osRes) {
    if (!builtinRes || !builtinRes.ok || !osRes || !Array.isArray(osRes.lambdas)) {
      return { ok: false, rows: [], maxErrPct: null };
    }
    var rows = [];
    var maxErr = 0;
    var n = Math.min((builtinRes.modes || []).length, osRes.lambdas.length);
    for (var i = 0; i < n; i++) {
      var bLam = builtinRes.modes[i].lambdaCr;
      var oLam = Number(osRes.lambdas[i]);
      var errPct = (oLam > 1e-9) ? (Math.abs(bLam - oLam) / oLam * 100) : null;
      if (errPct != null && errPct > maxErr) { maxErr = errPct; }
      rows.push({ mode: i + 1, builtinLambda: bLam, osLambda: oLam, errPct: errPct });
    }
    return { ok: true, rows: rows, maxErrPct: maxErr };
  }

  function renderBucklingCompareHtml(cmp) {
    if (!cmp || !cmp.ok || !cmp.rows || !cmp.rows.length) { return ""; }
    var h = ['<h4 style="margin:12px 0 6px;font-size:13.5px">三、OpenSees / xara 特征值屈曲交叉印证</h4>'];
    h.push('<table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr style="background:#f1f5f9;border-bottom:1px solid #cbd5e1">' +
      '<th style="padding:6px;text-align:center">阶号</th><th style="padding:6px;text-align:right">内置 FrameBuckling λcr</th><th style="padding:6px;text-align:right">OpenSees / xara λcr</th><th style="padding:6px;text-align:right">相对误差 (%)</th></tr></thead><tbody>');
    cmp.rows.forEach(function (r) {
      h.push('<tr style="border-bottom:1px solid #e2e8f0"><td style="padding:5px 6px;text-align:center">B' + r.mode + '</td>' +
        '<td style="padding:5px 6px;text-align:right">' + r.builtinLambda.toFixed(3) + '</td>' +
        '<td style="padding:5px 6px;text-align:right">' + r.osLambda.toFixed(3) + '</td>' +
        '<td style="padding:5px 6px;text-align:right;font-weight:600">' + (r.errPct != null ? r.errPct.toFixed(2) + '%' : '—') + '</td></tr>');
    });
    h.push('</tbody></table>');
    return h.join("");
  }

  function runBucklingFromUI(opts) {
    opts = opts || {};
    var ctx = (typeof window !== "undefined" && window.__getXaraCtx) ? window.__getXaraCtx() : null;
    if (!ctx) { setStatus("未获取到当前模型上下文"); return Promise.resolve(null); }
    var numModes = (ctx.bucklingCfg && ctx.bucklingCfg.numModes) || opts.numModes || 6;
    var script = buildBucklingScript(ctx, { numModes: numModes });
    setStatus("正在通过本地 xara_server.py 执行 OpenSees 特征值屈曲对标...");
    return runOnBridge(script).then(function (resp) {
      var stdout = (resp && (resp.stdout || resp.output || "")) || "";
      var marker = "__FRAMELAB_BUCKLE_JSON__";
      var pos = stdout.indexOf(marker);
      if (pos < 0) {
        setStatus("OpenSees 屈曲对标未返回特征值 JSON，已将脚本复制到剪贴板");
        copyAdvancedScript("buckling");
        return null;
      }
      var line = stdout.slice(pos + marker.length).split(/\r?\n/)[0];
      var parsed = JSON.parse(line);
      if (typeof window !== "undefined" && window.__onXaraBucklingResult) {
        window.__onXaraBucklingResult(parsed);
      }
      setStatus("OpenSees 屈曲对标完成（共 " + (parsed.lambdas || []).length + " 阶）");
      return parsed;
    }).catch(function (err) {
      setStatus("本地 xara 服务未连接（" + ((err && err.message) || "离线") + "），已自动复制 OpenSees 屈曲脚本");
      copyAdvancedScript("buckling");
      return null;
    });
  }

  function buildPushoverScript(ctx) {
    var base = isTrue3D(ctx) ? buildScriptTrue3D(ctx) : buildScript(ctx);
    var extra = [
      "",
      "# === FrameLab 静力弹塑性推覆分析 Pushover（OpenSees / xara） ===",
      "ops.loadConst('-time', 0.0)",
      "ops.timeSeries('Linear', 99)",
      "ops.pattern('Plain', 99, 99)",
      "# 沿水平 X 向施加倒三角侧向推覆荷载模式（可在上方节点列表按需调整控制节点）",
      "all_tags = ops.getNodeTags()",
      "ctrl_node = max(all_tags, key=lambda t: ops.nodeCoord(t)[-1]) if all_tags else 1",
      "max_h = max([ops.nodeCoord(t)[-1] for t in all_tags]) if all_tags else 1.0",
      "for t in all_tags:",
      "    h = ops.nodeCoord(t)[-1]",
      "    if h > 1e-3:",
      "        ops.load(t, 10.0 * (h / max(max_h, 1e-3)), 0.0, 0.0, 0.0, 0.0, 0.0) if len(ops.nodeCoord(t)) == 3 else ops.load(t, 10.0 * (h / max(max_h, 1e-3)), 0.0, 0.0)",
      "ops.wipeAnalysis()",
      "ops.constraints('Transformation')",
      "ops.numberer('RCM')",
      "ops.system('BandGeneral')",
      "ops.test('NormDispIncr', 1e-4, 30)",
      "ops.algorithm('Newton')",
      "ops.integrator('DisplacementControl', ctrl_node, 1, 0.002)",
      "ops.analysis('Static')",
      "print('Step,RoofDisp_mm,BaseShear_kN')",
      "for step in range(1, 51):",
      "    ok = ops.analyze(1)",
      "    if ok != 0: break",
      "    u_roof = ops.nodeDisp(ctrl_node, 1) * 1000.0",
      "    ops.reactions()",
      "    vb = sum(abs(ops.nodeReaction(t, 1)) for t in all_tags if ops.nodeCoord(t)[-1] <= 1e-3)",
      "    print(f'{step},{u_roof:.3f},{vb:.2f}')"
    ].join("\n");
    return base + extra + "\n";
  }

  function copyAdvancedScript(kind) {
    var ctx = (typeof window !== "undefined" && window.__getXaraCtx) ? window.__getXaraCtx() : null;
    if (!ctx) { setStatus("未获取到当前模型上下文"); return; }
    var code = (kind === "pushover") ? buildPushoverScript(ctx) : buildBucklingScript(ctx);
    var lbl = (kind === "pushover") ? "Pushover 静力推覆" : "线性特征值屈曲";
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(function () { setStatus("已复制 OpenSees " + lbl + "脚本（" + code.length + " 字符）"); });
    } else {
      prompt("复制 OpenSees " + lbl + "脚本：", code);
    }
  }

  var apiXara = {
    version: VERSION, backend: function () { return backend; },
    exportMeta: exportMeta, buildScript: buildScript, importResults: importResults,
    exportMeta3D: exportMeta3D, buildScript3D: buildScript3D, importResults3D: importResults3D,
    isTrue3D: isTrue3D, exportMetaTrue3D: exportMetaTrue3D, buildScriptTrue3D: buildScriptTrue3D, importResultsTrue3D: importResultsTrue3D,
    buildSpectrumScript: buildSpectrumScript, compareSpectrum: compareSpectrum, renderCompareHtml: renderCompareHtml,
    runSpectrumFromUI: runSpectrumFromUI, copySpectrumScript: copySpectrumScript,
    runOnBridge: runOnBridge, checkBridge: checkBridge, bridgeUrl: bridgeUrl, probeServer: probeServer,
    runFromUI: runFromUI, backToBuiltin: backToBuiltin,
    downloadScript: downloadScript, copyScript: copyScript, buildBucklingScript: buildBucklingScript, compareBuckling: compareBuckling, renderBucklingCompareHtml: renderBucklingCompareHtml, runBucklingFromUI: runBucklingFromUI, buildPushoverScript: buildPushoverScript, copyAdvancedScript: copyAdvancedScript, init: init
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = apiXara; }
  global.FrameXara = apiXara;
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", init); }
    else { init(); }
  }
})(typeof window !== "undefined" ? window : globalThis);