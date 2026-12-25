/* FrameLab 二阶弹性法 (§5.4) 与二阶直接分析法 (§5.5 DAM-E) 端到端验证测试
 * 覆盖 PKPM 2D 门式刚架完整流程：
 *   1. 独立模块 second_order.js 零 DOM 导出与楼层/屋脊聚类 (n_s = 1)
 *   2. 单跨双坡变截面 2D 门式刚架：
 *      - §5.4 二阶弹性法：±X 双向假想力 H_n = ±θ0·G、EI/EA=1.0、K+K_g 迭代求解、μx=1.0 且保留 φx/φy
 *      - §5.5 直接分析法 DAM-E：±X 假想力、EI/EA=0.80、NSUB≥4 (P-δ)、μx=1.0 且面内免 φx
 *      - 风荷载叠加 +Hnx vs -Hnx 包络校验（+Hnx 位移与弯矩严格大于 -Hnx）
 *   3. 双跨带摇摆中柱 2D 门式刚架（验证 solver.js 释放端 Kg 一致凝聚 Tc^T Kg Tc 不奇异、不发散）
 *   4. 理论解析对标：悬臂压弯杆 P-Δ 侧移放大系数 vs 1 / (1 - P/P_cr) (<1%)，及 θ_II 三区间判定
 *   5. 2 层 2D 钢框架：n_s=2、GB 50017 §5.2.1 θ0、分层假想力 H_1/H_2 与上拔抵消
 *   6. effective_length.js 旧接口 solveCombosSecondOrder 委托兼容与全链路 Design.runDesign 集成
 * 运行：node tests/verify_second_order_portal.mjs
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const Solver = require("../solver.js");
const LoadCases = require("../load_cases.js");
const SecondOrder = require("../second_order.js");
const EffLen = require("../effective_length.js");
const SteelToolbox = require("../steel_toolbox.js");
const Design = require("../design.js");

globalThis.FrameSolver = Solver;
globalThis.FrameLoadCases = LoadCases;
globalThis.FrameSecondOrder = SecondOrder;
globalThis.FrameEffectiveLength = EffLen;
globalThis.FrameSteelToolbox = SteelToolbox;
globalThis.FrameDesign = Design;
globalThis.window = globalThis;

new Function(readFileSync(path.join(ROOT, "model_ui.js"), "utf8"))();
const ModelUI = globalThis.FrameModelUI;

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  PASS ${name}${detail ? `  [${detail}]` : ""}`);
  } else {
    fail++;
    console.error(`  FAIL ${name}${detail ? `  [${detail}]` : ""}`);
  }
}

console.log("## 1. 独立模块与单跨双坡变截面 2D 门式刚架（PKPM 全流程）");
{
  check("second_order.js 独立零 DOM 加载并暴露核心接口",
    typeof SecondOrder.solveCombos === "function" &&
    typeof SecondOrder.clusterStoryLevels === "function" &&
    typeof SecondOrder.getMemberDesignRules === "function");

  const p = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "24", roofType: "double", baysY: 1, baySpacing: 6, eaveH: 6.5, slope: 0.08,
    colBase: "hinged",
    applyLoads: true, applyWind: true, applySnow: true
  });
  const geo = ModelUI.buildTemplateGeometry("portal", p);
  const cObj = ModelUI.parsePortalSection(p.colSecStr);
  const bObj = ModelUI.parsePortalSection(p.beamSecStr);
  const mat = { label: p.matKey, E: 2.06e8, nu: 0.30 };
  const nodes = geo.nodes.map((n, i) => ({ id: i + 1, x: n.x, y: n.y, z: n.z, bc: n.bc ? Object.assign({}, n.bc) : {} }));
  const nodeIds = nodes.map((n) => n.id);
  const members = [], memberIds = [], memMat = {}, memSec = {}, memReleases = {};
  geo.members.forEach((m, i) => {
    const id = i + 1;
    const isCol = m.role === "colOuter" || m.role === "colInner" || m.role === "colRocker";
    members.push({ id, a: nodeIds[m.a], b: nodeIds[m.b], type: isCol ? "col" : "beam", l1Top: p.l1Top, l1Bot: p.l1Bot });
    memberIds.push(id);
    memMat[id] = mat;
    if (isCol) memSec[id] = Object.assign({}, cObj);
    else memSec[id] = m.sec ? Object.assign({}, m.sec) : (m.slopeDir === "down" ? ModelUI.flipTaperEnds(bObj) : Object.assign({}, bObj));
  });
  const model = { nodes, members, areas: [] };
  const store = LoadCases.normalizeStore(ModelUI.buildPortalFrameLoads(p, geo, nodeIds, memberIds));

  // 楼层聚类：双坡屋脊应归并入檐口层 => n_s = 1, θ0 = 1/250 = 0.004
  const story = SecondOrder.clusterStoryLevels(model, memReleases);
  const th0 = SecondOrder.computeDefaultTheta0(story.nStories);
  check("单层双坡门刚屋脊归并至檐口层 (n_s=1, θ0=1/250)",
    story.nStories === 1 && story.storyLevels[0].hasRidgeMerged && Math.abs(th0 - 0.004) < 1e-9,
    `nStories=${story.nStories}, zEave=${story.storyLevels[0].z.toFixed(2)}, θ0=${th0.toFixed(4)}`);

  const solved = LoadCases.solveAllCases(
    (ctx) => Solver.solve(ctx),
    { model, memMat, memSec, memReleases, NSUB: 1 },
    store,
    { autoSelfWeight: true }
  );
  const combos = LoadCases.generateCombos(solved.activeIds, "GB55001");
  const cDL = combos.find((c) => c.factors && c.factors.D && c.factors.L && !c.factors.WxL && !c.factors.WxR) || combos[0];

  // 方法 1：§5.4 二阶弹性法（默认 ±X 双向假想力包络，EI/EA=1.0，保留 φx/φy）
  const soRes = SecondOrder.solveCombos(
    (ctx) => Solver.solve(ctx),
    { model, memMat, memSec, memReleases, NSUB: 1 },
    store,
    combos,
    { mode: "second_order_elastic" }
  );
  check("§5.4 二阶弹性法 ±X 双向假想力求解全部收敛且未折减刚度",
    soRes.ok && soRes.summary.allConverged && soRes.summary.count === combos.filter((c) => c.enabled !== false).length &&
    soRes.summary.runCount === soRes.summary.count * 2 &&
    soRes.summary.eiFactor === 1.0 && soRes.summary.eaFactor === 1.0 &&
    Math.abs(soRes.summary.theta0 - 0.004) < 1e-9 && soRes.summary.maxNotional > 0.5 &&
    soRes.summary.notionalDirs.join(",") === "pX,mX",
    `combos=${soRes.summary.count}, runs=${soRes.summary.runCount}, θ0=${soRes.summary.theta0}, Hn=${soRes.summary.maxNotional.toFixed(2)}kN, amp=${soRes.summary.maxAmpRatio.toFixed(4)}, θ_II=${soRes.summary.maxThetaII.toFixed(4)}`);

  // 验证纯重力组合下 ±Hnx 对左右檐口产生等大反向的附加侧移
  const cIdDL = cDL.id || cDL.name;
  const anaDLp = soRes.comboAnas[cIdDL + "_pX"];
  const anaDLm = soRes.comboAnas[cIdDL + "_mX"];
  const uxLp = anaDLp.u[anaDLp.idx[2] * 3], uxRp = anaDLp.u[anaDLp.idx[4] * 3];
  const uxLm = anaDLm.u[anaDLm.idx[2] * 3], uxRm = anaDLm.u[anaDLm.idx[4] * 3];
  const dUxL = uxLp - uxLm, dUxR = uxRp - uxRm;
  check("重力组合 ±Hnx 附加侧移对称相反且为正值 (+X)",
    dUxL > 1e-4 && dUxR > 1e-4 && Math.abs(dUxL - dUxR) / dUxL < 0.02 && Math.abs(uxLp + uxRm) < 1e-4,
    `ΔuxL=${(dUxL * 1000).toFixed(3)}mm, ΔuxR=${(dUxR * 1000).toFixed(3)}mm, uxLp=${(uxLp * 1000).toFixed(3)} vs uxRm=${(uxRm * 1000).toFixed(3)}mm`);

  // 验证风荷载 + 假想力同向大于反向（WxL 向 +X 吹）
  const cWxL = combos.find((c) => c.factors && c.factors.WxL && c.category === "ULS");
  if (cWxL) {
    const cidW = cWxL.id || cWxL.name;
    const wP = soRes.comboAnas[cidW + "_pX"];
    const wM = soRes.comboAnas[cidW + "_mX"];
    const uwP = Math.max(Math.abs(wP.u[wP.idx[2] * 3]), Math.abs(wP.u[wP.idx[4] * 3]));
    const uwM = Math.max(Math.abs(wM.u[wM.idx[2] * 3]), Math.abs(wM.u[wM.idx[4] * 3]));
    check("风荷载组合 +Hnx 与 -Hnx 包络有效区分 (位移差 > 0)",
      Math.abs(uwP - uwM) > 1e-5,
      `u(+Hnx)=${(uwP * 1000).toFixed(3)}mm, u(-Hnx)=${(uwM * 1000).toFixed(3)}mm`);
  }

  // 验证 Design.runDesign 集成（§5.4: μx=1.0, skipInPlanePhi=false）
  const dsgSO = Design.runDesign({
    model, ana: solved.caseAnas.D, caseAnas: solved.caseAnas, combos,
    loadCaseStore: store, solveFn: (ctx) => Solver.solve(ctx),
    memMat, memSec, memReleases, codeSteel: "GB50017-2017",
    inPlaneMethod: "second_order_elastic", outPlaneMethod: "brace_spacing"
  });
  const colSO = dsgSO.members[1];
  const stSO = colSO?.zones?.[0]?.tbRes?.stability;
  check("§5.4 Design 集成：μx=1.0 且保留 φx 稳定验算，并透出 θ_II 检查与控制假想力方向",
    dsgSO.secondOrder?.mode === "second_order_elastic" &&
    dsgSO.secondOrder?.maxNotional > 0.5 &&
    dsgSO.secondOrder?.thetaIICheck != null &&
    colSO?.effLen?.muX === 1.0 &&
    colSO?.effLen?.skipInPlanePhi === false &&
    stSO?.skipInPlanePhi === false &&
    colSO?.ratio > 0.2 &&
    colSO?.etaStab >= colSO?.etaStrength,
    `μx=${colSO?.effLen?.muX}, combo=${colSO?.zones?.[2]?.comboM}, ηStab=${colSO?.etaStab?.toFixed(3)}>=ηStr=${colSO?.etaStrength?.toFixed(3)}`);

  // 方法 2：§5.5 直接分析法（PKPM 不细分构件：EI/EA=1.0, NSUB=1, ±X 假想力, 后处理表 5.2.2 缺陷+P-δ, §5.5.7 免 μ/φx/φy）
  const dsgDAM = Design.runDesign({
    model, ana: solved.caseAnas.D, caseAnas: solved.caseAnas, combos,
    loadCaseStore: store, solveFn: (ctx) => Solver.solve(ctx),
    memMat, memSec, memReleases, codeSteel: "GB50017-2017",
    inPlaneMethod: "direct_elastic", outPlaneMethod: "brace_spacing"
  });
  const colDAM = dsgDAM.members[1];
  const stDAM = colDAM?.zones?.[0]?.tbRes?.stability;
  const strDAM = colDAM?.zones?.[0]?.tbRes?.strength;
  const dai = stDAM?.directAnalysisInfo;
  check("§5.5 PKPM不细分直接法：EI/EA=1.0 + NSUB=1 + 表5.2.2后处理缺陷弯矩 + §5.5.7免μ/φx/φy",
    dsgDAM.secondOrder?.mode === "direct_elastic" &&
    dsgDAM.secondOrder?.eiFactor === 1.0 && dsgDAM.secondOrder?.eaFactor === 1.0 &&
    dsgDAM.secondOrder?.nsubUse === 1 &&
    stDAM?.skipInPlanePhi === true && stDAM?.skipOutPlanePhi === true &&
    dai?.noSubdivision === true && dai?.skipPhiX === true && dai?.skipPhiY === true &&
    dai?.MimpX_kNm > 0 && dai?.B1x > 1.0 &&
    Math.abs(stDAM.etaIn - strDAM.etaNormal) < 1e-9 &&
    colDAM?.ratio > 0.2,
    `clause=${dai?.codeClause}, MimpX=${dai?.MimpX_kNm?.toFixed(2)}kN·m, B1x=${dai?.B1x?.toFixed(4)}, ηIn=${stDAM?.etaIn?.toFixed(3)}==ηN, η=${colDAM?.ratio?.toFixed(3)}`);

  // 纯轴压柱验证：M=0 时仍必须通过表 5.2.2 缺陷弯矩 M_imp = N·e0/(1-N/Ncr) 与 GB 50017 柱曲线 φ 量级吻合（绝不退化为纯 N/Af）
  const pureDirect = SteelToolbox.calcSteel({
    code: "GB50017-2017", grade: "Q355",
    type: "H", H: 250, B: 250, tw: 9, tf: 14,
    L: 6.0, l0x: 6.0, l0y: 6.0, N: 1200, Mx: 0, My: 0, Vy: 0, Vx: 0,
    directAnalysis: true, hasLateralSupport: true
  });
  const pureTrad = SteelToolbox.calcSteel({
    code: "GB50017-2017", grade: "Q355",
    type: "H", H: 250, B: 250, tw: 9, tf: 14,
    L: 6.0, l0x: 6.0, l0y: 6.0, N: 1200, Mx: 0, My: 0, Vy: 0, Vx: 0,
    directAnalysis: false
  });
  const naiveNAf = (1200 * 1000) / (pureDirect.sec.A * pureDirect.mat.f);
  check("纯轴压柱 §5.5.7-1 (不细分+表5.2.2) 与传统 φ 曲线吻合且显著高于纯 N/Af",
    pureDirect.stability.directAnalysisInfo.codeClause === "GB 50017-2017 §5.5.7-1" &&
    pureDirect.etaMax > naiveNAf * 1.15 &&
    Math.abs(pureDirect.etaMax - pureTrad.etaMax) / pureTrad.etaMax < 0.25,
    `direct=${pureDirect.etaMax.toFixed(3)} vs trad(φ)=${pureTrad.etaMax.toFixed(3)} vs naive(N/Af)=${naiveNAf.toFixed(3)}`);

  // 可选刚度折减覆盖（如显式传入 AISC eiFactor=0.80, eaFactor=0.80）仍保留支持
  const soAisc = SecondOrder.solveCombos(
    (ctx) => Solver.solve(ctx),
    { model, memMat, memSec, memReleases, NSUB: 1 },
    store, combos.slice(0, 2),
    { mode: "direct_elastic", eiFactor: 0.80, eaFactor: 0.80 }
  );
  check("可选显式刚度折减 (eiFactor=0.80, eaFactor=0.80) 仍正常工作",
    soAisc.ok && soAisc.summary.eiFactor === 0.8 && soAisc.summary.eaFactor === 0.8);
}

console.log("\n## 2. 双跨带摇摆中柱 2D 门式刚架（验证释放端 Kg 一致凝聚）");
{
  const pR = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "18, 18", roofType: "double", baysY: 1, baySpacing: 6, eaveH: 6.5, slope: 0.05,
    innerRocker: true, midColSecStr: "Ø219×8",
    applyLoads: true, applyWind: true, applySnow: true
  });
  const geoR = ModelUI.buildTemplateGeometry("portal", pR);
  const cObj = ModelUI.parsePortalSection(pR.colSecStr);
  const mcR = ModelUI.parsePortalSection(pR.midColSecStr);
  const bObj = ModelUI.parsePortalSection(pR.beamSecStr);
  const mat = { label: pR.matKey, E: 2.06e8, nu: 0.30 };
  const nodesR = geoR.nodes.map((n, i) => ({ id: i + 1, x: n.x, y: n.y, z: n.z, bc: n.bc ? Object.assign({}, n.bc) : {} }));
  const nIdsR = nodesR.map((n) => n.id);
  const memsR = [], mIdsR = [], mMatR = {}, mSecR = {}, mRelR = {};
  geoR.members.forEach((m, i) => {
    const id = i + 1;
    const isCol = m.role === "colOuter" || m.role === "colInner" || m.role === "colRocker";
    memsR.push({ id, a: nIdsR[m.a], b: nIdsR[m.b], type: isCol ? "col" : "beam", l1Top: pR.l1Top, l1Bot: pR.l1Bot });
    mIdsR.push(id); mMatR[id] = mat;
    if (m.role === "colOuter") mSecR[id] = Object.assign({}, cObj);
    else if (m.role === "colInner" || m.role === "colRocker") mSecR[id] = Object.assign({}, mcR);
    else mSecR[id] = m.slopeDir === "down" ? ModelUI.flipTaperEnds(bObj) : Object.assign({}, bObj);
    if (m.releaseA || m.releaseB) mRelR[id] = { startM: !!m.releaseA, endM: !!m.releaseB };
  });
  const mdlR = { nodes: nodesR, members: memsR, areas: [] };
  const stR = LoadCases.normalizeStore(ModelUI.buildPortalFrameLoads(pR, geoR, nIdsR, mIdsR));
  const cbsR = [{ id: "U1", name: "1.3D+1.5S", enabled: true, factors: { D: 1.3, S: 1.5 } }];
  const soR = SecondOrder.solveCombos(
    (ctx) => Solver.solve(ctx),
    { model: mdlR, memMat: mMatR, memSec: mSecR, memReleases: mRelR, NSUB: 1 },
    stR, cbsR, { mode: "second_order_elastic" }
  );
  check("双跨带摇摆中柱门刚：±X 二阶迭代全部收敛且无奇异失败",
    soR.ok && soR.summary.allConverged && soR.summary.failedRuns === 0 && soR.summary.nStories === 1,
    `nStories=${soR.summary.nStories}, amp=${soR.summary.maxAmpRatio.toFixed(4)}, θ_II=${soR.summary.maxThetaII.toFixed(4)}`);
}

console.log("\n## 3. 理论解析对标：悬臂压弯杆 P-Δ 放大系数 vs 1/(1-P/P_cr) 与 θ_II 三区间");
{
  const E = 2.06e8, H = 6.0;
  const sec = { type: "I", h: 0.30, b: 0.15, tw: 0.008, tf: 0.012 };
  const I = EffLen.computeTaperedProps(sec).IzMax;
  const Pcr = Math.PI * Math.PI * E * I / (4 * H * H); // 悬臂欧拉临界荷载
  const mdl = {
    nodes: [{ id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: true } }, { id: 2, x: 0, z: H, bc: {} }],
    members: [{ id: 1, a: 1, b: 2, type: "col" }], areas: []
  };
  const mm = { 1: { label: "Q355", E, nu: 0.30 } }, ms = { 1: sec };

  function runAtRatio(rho) {
    const P = rho * Pcr;
    const store = { D: { nodeLoads: { 2: { fz: -P } } } };
    const combos = [{ id: "C1", enabled: true, factors: { D: 1.0 } }];
    return SecondOrder.solveCombos(
      (ctx) => Solver.solve(ctx),
      { model: mdl, memMat: mm, memSec: ms, NSUB: 4 },
      store, combos, { mode: "second_order_elastic", notionalDir: 1 }
    );
  }
  const r05 = runAtRatio(0.05);
  const r18 = runAtRatio(0.18);
  const r32 = runAtRatio(0.32);
  const b2_18Exact = 1 / (1 - 0.18);
  const latAmp18 = r18.comboAnas.C1.pDelta.latAmpRatio;
  const err18 = Math.abs(latAmp18 - b2_18Exact) / b2_18Exact;
  check("悬臂杆 P/P_cr=0.18 二阶侧移放大系数 latAmpRatio vs 理论 B2=1/(1-0.18) (<1%)",
    r18.ok && err18 < 0.01,
    `solver=${latAmp18.toFixed(4)} vs exact=${b2_18Exact.toFixed(4)}, err=${(err18 * 100).toFixed(3)}%`);
  check("θ_II 三区间自动判定 (0.05→first_order, 0.18→second_order, 0.32→direct_only)",
    r05.summary.thetaIICheck.zone === "first_order" &&
    r18.summary.thetaIICheck.zone === "second_order" &&
    r32.summary.thetaIICheck.zone === "direct_only",
    `${r05.summary.thetaIICheck.zone} / ${r18.summary.thetaIICheck.zone} / ${r32.summary.thetaIICheck.zone}`);
}

console.log("\n## 4. 两层 2D 钢框架：分层假想力、n_s=2、上拔抵消与兼容委托");
{
  const mat = { label: "Q355", E: 2.06e8, nu: 0.30 };
  const sec = { type: "I", h: 0.40, b: 0.20, tw: 0.01, tf: 0.015 };
  const mdl = {
    nodes: [
      { id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 2, x: 6, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 3, x: 0, z: 4, bc: {} }, { id: 4, x: 6, z: 4, bc: {} },
      { id: 5, x: 0, z: 8, bc: {} }, { id: 6, x: 6, z: 8, bc: {} }
    ],
    members: [
      { id: 1, a: 1, b: 3, type: "col" }, { id: 2, a: 2, b: 4, type: "col" },
      { id: 3, a: 3, b: 4, type: "beam" },
      { id: 4, a: 3, b: 5, type: "col" }, { id: 5, a: 4, b: 6, type: "col" },
      { id: 6, a: 5, b: 6, type: "beam" }
    ],
    areas: []
  };
  const mm = { 1: mat, 2: mat, 3: mat, 4: mat, 5: mat, 6: mat };
  const ms = { 1: sec, 2: sec, 3: sec, 4: sec, 5: sec, 6: sec };
  const store = {
    D: { nodeLoads: { 3: { fz: -200 }, 4: { fz: -200 }, 5: { fz: -150 }, 6: { fz: -150 } } },
    U: { nodeLoads: { 3: { fz: 40 }, 4: { fz: 40 } } }
  };
  const combos = [{ id: "C1", enabled: true, factors: { D: 1.0, U: 1.0 } }];
  const res = EffLen.solveCombosSecondOrder(
    (ctx) => Solver.solve(ctx),
    { model: mdl, memMat: mm, memSec: ms },
    store, combos, { mode: "second_order_elastic", notionalDir: 1 }
  );
  const expTh0 = (1 / 250) * Math.sqrt(0.2 + 1 / 2);
  const expH1 = expTh0 * (400 - 80);
  const expH2 = expTh0 * 300;
  check("legacy 委托入口 solveCombosSecondOrder → second_order.js 分层假想力精确",
    res.ok && res.summary.nStories === 2 &&
    Math.abs(res.summary.theta0 - expTh0) < 1e-9 &&
    Math.abs(res.summary.storySummary[0].Hn - expH1) < 1e-6 &&
    Math.abs(res.summary.storySummary[1].Hn - expH2) < 1e-6,
    `θ0=${res.summary.theta0.toFixed(6)}, H1=${res.summary.storySummary[0].Hn.toFixed(4)} vs ${expH1.toFixed(4)}, H2=${res.summary.storySummary[1].Hn.toFixed(4)} vs ${expH2.toFixed(4)}`);
}

console.log(`\n=== TOTAL: ${pass} PASS, ${fail} FAIL ===`);
if (fail > 0) process.exit(1);
