/* FrameLab 吊车库（北起梁式 / 大起大重桥式）与门式刚架带吊车端到端验证脚本
 * 覆盖：
 *   1. crane_library.js 全部 125 个机型物理静力平衡与查询接口验证
 *   2. pkpm_steel_toolbox.js 吊车库选型联动计算（北起 LD / 大起大重 QD / 重级 QDY）
 *   3. solver.js 2D / 3D 弯矩 my 右手定则符号实测核验（验证牛腿偏心弯矩物理方向）
 *   4. 2D 单跨门刚 + 北起 LD 5t 牛腿柱（变截面连续拆分、标高反算、静力平衡、组合互斥、体检与设计）
 *   5. 2D 双跨门刚 + 大起大重 QD 16/3.2t 阶形柱（双跨内柱双牛腿、A.0.5 阶形柱稳定、体检识别）
 *   6. 3D 多开间门刚带吊车（端榀单侧 vs 中榀双侧影响线差异、全工况 3D 求解）
 *   7. LX 悬挂式吊车（不截断钢柱、屋面梁端施加荷载、净空校验）
 *   8. 屋面净空不足预警校验
 * 运行：node tests/verify_crane_and_portal.mjs
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const CraneLib = require("../crane_library.js");
const PkpmToolbox = require("../pkpm_steel_toolbox.js");
const LoadCases = require("../load_cases.js");
const Solver = require("../solver.js");
const SteelToolbox = require("../steel_toolbox.js");
const EffectiveLength = require("../effective_length.js");
const Design = require("../design.js");
const ModelCheck = require("../model_check.js");

globalThis.FrameCraneLibrary = CraneLib;
globalThis.FramePkpmSteelToolbox = PkpmToolbox;
globalThis.FrameLoadCases = LoadCases;
globalThis.FrameSolver = Solver;
globalThis.FrameSteelToolbox = SteelToolbox;
globalThis.FrameEffectiveLength = EffectiveLength;
globalThis.FrameDesign = Design;
globalThis.FrameModelCheck = ModelCheck;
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

function buildRuntimeModel(p) {
  const geo = ModelUI.buildTemplateGeometry("portal", p);
  const cObj = ModelUI.parsePortalSection(p.colSecStr, { type: "I", h: 0.50, b: 0.25, tw: 0.008, tf: 0.014 });
  const mcObj = ModelUI.parsePortalSection(p.midColSecStr, { type: "I", h: 0.35, b: 0.20, tw: 0.008, tf: 0.012 });
  const bObj = ModelUI.parsePortalSection(p.beamSecStr, { type: "I", h: 0.45, b: 0.22, tw: 0.008, tf: 0.012 });
  const hObj = ModelUI.parsePortalSection(p.haunchSecStr, { type: "I", h: 0.65, b: 0.22, tw: 0.008, tf: 0.012 });
  const tObj = ModelUI.parsePortalSection(p.tieSecStr, { type: "pipe", d: 0.14, t: 0.005 });
  const mat = { label: p.matKey || "Q355", E: 2.06e8, nu: 0.30 };

  const nodes = geo.nodes.map((n, i) => ({ id: i + 1, x: n.x, y: n.y, z: n.z, bc: n.bc ? Object.assign({}, n.bc) : {} }));
  const nodeIds = nodes.map((n) => n.id);
  const members = [];
  const memberIds = [];
  const memMat = {};
  const memSec = {};
  const memReleases = {};

  geo.members.forEach((m, i) => {
    const id = i + 1;
    const isCol = m.role === "col" || m.role === "colOuter" || m.role === "colInner" || m.role === "colRocker";
    members.push({ id, a: nodeIds[m.a], b: nodeIds[m.b], type: isCol ? "col" : "beam", portalRole: m.role });
    memberIds.push(id);
    memMat[id] = mat;
    if (m.sec) memSec[id] = Object.assign({}, m.sec);
    else if (m.role === "colOuter" || m.role === "col") memSec[id] = Object.assign({}, cObj);
    else if (m.role === "colInner" || m.role === "colRocker") memSec[id] = Object.assign({}, mcObj);
    else if (m.role === "haunch") memSec[id] = Object.assign({}, hObj);
    else if (m.role === "tie" || m.role === "brace") memSec[id] = Object.assign({}, tObj);
    else memSec[id] = Object.assign({}, bObj);
    if (m.releaseA || m.releaseB) {
      memReleases[id] = { startM: !!m.releaseA, endM: !!m.releaseB };
    }
  });

  const rawBuckets = ModelUI.buildPortalFrameLoads(p, geo, nodeIds, memberIds);
  const store = LoadCases.normalizeStore(rawBuckets);
  return {
    geo,
    model: { nodes, members, areas: [] },
    memMat, memSec, memReleases,
    store,
    D: { dim: geo.is3d ? "3d" : "2d", autoSelfWeight: !!p.autoSelfWeight, structSys: "portal_frame", designSteel: "GB51022-2015" }
  };
}

function sumNodeLoads(bucket, filterFn) {
  let fx = 0, fz = 0, my = 0;
  Object.keys((bucket && bucket.nodeLoads) || {}).forEach((nid) => {
    if (filterFn && !filterFn(+nid)) return;
    const nl = bucket.nodeLoads[nid];
    fx += nl.fx || 0;
    fz += nl.fz || 0;
    my += nl.my || 0;
  });
  return { fx, fz, my };
}

console.log("## 1. 吊车库数据完整性与静力平衡校验（北起梁式 + 大起大重桥式）");
{
  const bq = CraneLib.queryCranes({ vendor: "beiqi" });
  const dq = CraneLib.queryCranes({ vendor: "dqdz" });
  check("北起梁式吊车覆盖 LD / LX / LH 三个系列",
    ["LD", "LX", "LH"].every((s) => CraneLib.queryCranes({ vendor: "beiqi", series: s }).length >= 10),
    `beiqi=${bq.length}`);
  check("大起大重桥式吊车覆盖 QD(A5) / QD6(A6) / QDY(A7) 三个系列",
    ["QD", "QD6", "QDY"].every((s) => CraneLib.queryCranes({ vendor: "dqdz", series: s }).length >= 8),
    `dqdz=${dq.length}`);
  let maxEqErr = 0, badProps = 0;
  for (const c of CraneLib.CRANE_CATALOG) {
    const nps = c.wheelCount / 2;
    const err = Math.abs(nps * (c.Pmax + c.Pmin) - (c.Q + c.Gtotal) * 9.81) / ((c.Q + c.Gtotal) * 9.81);
    if (err > maxEqErr) maxEqErr = err;
    if (!(c.Pmax > c.Pmin && c.Pmin > 0 && c.K > 0 && c.B > c.K && c.dMin > 0 && c.Hcrane > 0 && c.hRail > 0)) {
      badProps++;
    }
  }
  check("全部机型满足轮压杠杆平衡且几何/轮压参数合法", badProps === 0 && maxEqErr < 0.02,
    `total=${CraneLib.CRANE_CATALOG.length}, maxErr=${(maxEqErr * 100).toFixed(2)}%`);
  check("findNearestCrane 精确匹配最近吨位/跨度",
    CraneLib.findNearestCrane({ vendor: "dqdz", Q: 20, S: 19.5 }).id === "DQDZ_QD_20_19p5");
}

console.log("\n## 2. 工具箱吊车梁模块联动吊车库计算");
{
  check("pkpm_steel_toolbox.getCraneLibrary() 可直接访问共用吊车库",
    PkpmToolbox.getCraneLibrary() && PkpmToolbox.getCraneLibrary().CRANE_CATALOG.length === CraneLib.CRANE_CATALOG.length);

  for (const id of ["BQ_LD_5_16p5", "DQDZ_QD_16_19p5", "DQDZ_QDY_32_22p5"]) {
    const c = CraneLib.getCraneById(id);
    const params = Object.assign(PkpmToolbox.defaultCraneParams(), {
      duty: c.duty, Q: c.Q, gTrolley: c.Gtrolley, Scr: c.S,
      Pmax: c.Pmax, Pmin: c.Pmin, Bw: c.K, Bd: c.dMin,
      phiDyn: c.phiDyn, alphaH: c.alphaH, isHardHook: c.isHardHook,
      hRail: c.hRail, gTrack: c.gTrack,
      L: c.Q >= 32 ? 9.0 : 6.0
    });
    const res = PkpmToolbox.calcCrane(params);
    check(`吊车梁计算 [${c.vendorName} ${c.model}] 输出完整且数值有限`,
      res && res.forces && isFinite(res.forces.MmaxD) && res.forces.MmaxD > 0 && res.checks.length >= 8,
      `MmaxD=${res.forces.MmaxD.toFixed(1)}kN·m, fatigue=${res.fatigue.enabled}`);
  }
}

console.log("\n## 3. 求解器 2D / 3D 弯矩 my 右手定则符号实测核验");
{
  const cantNodes2 = [{ id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } }, { id: 2, x: 0, y: 0, z: 4, bc: {} }];
  const cantMems = [{ id: 1, a: 1, b: 2, type: "col" }];
  const mat = { label: "Q355", E: 2.06e8, nu: 0.3 };
  const sec = { type: "I", h: 0.4, b: 0.2, tw: 0.01, tf: 0.014 };
  const nLoads = { 2: { fx: 0, fy: 0, fz: 0, mx: 0, my: 10, mz: 0 } };
  const a2 = Solver.solve({ model: { nodes: cantNodes2, members: cantMems, areas: [] }, memMat: { 1: mat }, memSec: { 1: sec }, nodeLoads: nLoads, NSUB: 1 });
  const a3 = Solver.solve({
    model: {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
        { id: 2, x: 0, y: 0, z: 4, bc: {} },
        { id: 3, x: 4, y: 3, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } }
      ],
      members: [{ id: 1, a: 1, b: 2, type: "col" }],
      areas: []
    },
    memMat: { 1: mat }, memSec: { 1: sec }, nodeLoads: nLoads, NSUB: 1
  });
  const ux2 = a2.u[3 * a2.idx[2]];
  const ux3 = a3.u[6 * a3.idx[2]];
  check("2D 悬臂柱顶受 +my=10kN·m 向 +X 侧移（顺时针）", ux2 > 1e-5, `ux2=${(ux2 * 1000).toFixed(3)}mm`);
  check("3D 悬臂柱顶受 +my=10kN·m 向 +X 侧移且与 2D 严格一致", ux3 > 1e-5 && Math.abs(ux3 - ux2) / ux2 < 0.01, `ux3=${(ux3 * 1000).toFixed(3)}mm`);
}

console.log("\n## 4. 2D 单跨门刚 + 北起 LD 5t 牛腿柱（变截面连续拆分 + 组合互斥 + 体检 + 设计）");
{
  const c = CraneLib.getCraneById("BQ_LD_5_16p5");
  const p = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "18", roofType: "double", colAlignMode: "bot_center", baysY: 1, baySpacing: 6, eaveH: 7.0, slope: 0.05,
    colSecStr: "H(350~600)×220×8×12",
    hasCrane: true, craneSpans: "all", craneColMode: "corbel",
    craneLibId: c.id, craneQ: c.Q, craneGtrolley: c.Gtrolley,
    cranePmax: c.Pmax, cranePmin: c.Pmin, craneWheelK: c.K, craneWheelD: c.dMin,
    craneHcrane: c.Hcrane, craneRailH: c.hRail / 1000,
    craneRailTopH: 5.0, craneBeamH: 0.60, craneEcc: 0.50, craneBeamG: 1.4,
    craneCount: 2, cranePhiInFrame: false, craneMultiFactor: 0.90, craneBrakeOn: true,
    applyLoads: true, applyWind: true, applySnow: true
  });
  const rt = buildRuntimeModel(p);
  const { geo, model, store } = rt;
  const cs = geo.portalMeta.crane;
  check("牛腿标高自动反算正确 (5.0 - 0.60 - 0.134 = 4.266m)", Math.abs(cs.corbelH - 4.266) < 0.002, `corbelH=${cs.corbelH.toFixed(3)}`);
  check("屋面净空校验通过", cs.clearanceOk && cs.clearance > 0.15, `clearance=${cs.clearance.toFixed(2)}m`);
  const leftCols = geo.members.filter((m) => m.role === "colOuter" && m.wallSide === "L");
  const loCol = leftCols.find((m) => m.colSeg === "lower");
  const upCol = leftCols.find((m) => m.colSeg === "upper");
  check("变截面边柱牛腿处连续拆分 (lower.hEnd === upper.h)",
    loCol && upCol && Math.abs(loCol.sec.hEnd - upCol.sec.h) < 1e-4,
    `lo.hEnd=${loCol && loCol.sec.hEnd}, up.h=${upCol && upCol.sec.h}`);

  const sCDL = sumNodeLoads(store.CDL);
  const sCDR = sumNodeLoads(store.CDR);
  const sCTL = sumNodeLoads(store.CTL);
  const sCTR = sumNodeLoads(store.CTR);
  check("CDL/CDR 竖向总重严格等于 -(Dmax+Dmin) 且偏心弯矩对称反号",
    Math.abs(sCDL.fz + (cs.DmaxInt + cs.DminInt)) < 0.05 &&
    Math.abs(sCDR.fz - sCDL.fz) < 0.05 &&
    Math.abs(sCDL.my - (cs.DmaxInt - cs.DminInt) * cs.ecc) < 0.05 &&
    Math.abs(sCDR.my + sCDL.my) < 0.05,
    `CDL.fz=${sCDL.fz.toFixed(2)}, CDL.my=${sCDL.my.toFixed(2)}`);
  check("CTL/CTR 横向刹车对称且含轨顶至牛腿弯矩",
    Math.abs(sCTL.fx + 2 * cs.TmaxInt) < 0.05 &&
    Math.abs(sCTR.fx + sCTL.fx) < 0.05 &&
    Math.abs(sCTR.my - 2 * cs.TmaxInt * cs.zArm) < 0.05,
    `CTR.fx=${sCTR.fx.toFixed(2)}, CTR.my=${sCTR.my.toFixed(2)}`);

  const solved = LoadCases.solveAllCases(
    (ctx) => Solver.solve(ctx),
    { model, memMat: rt.memMat, memSec: rt.memSec, memReleases: rt.memReleases, NSUB: 1 },
    store,
    { autoSelfWeight: false }
  );
  check("活跃工况包含 CDL/CDR/CTL/CTR 且全部求解成功",
    ["CDL", "CDR", "CTL", "CTR"].every((k) => solved.activeIds.includes(k) && solved.caseAnas[k].ok));

  const combos = LoadCases.generateCombos(solved.activeIds, "GB55001");
  const badMix = combos.some((c) => (c.factors.CDL && c.factors.CDR) || (c.factors.CTL && c.factors.CTR));
  const craneInQ = combos.some((c) => c.category === "SLS-q" && (c.factors.CDL || c.factors.CDR || c.factors.CTL || c.factors.CTR));
  const hasNoBrake = combos.some((c) => c.category === "ULS" && c.factors.CDL && !c.factors.CTL && !c.factors.CTR);
  const hasFavCrane = combos.some((c) => c.category === "ULS" && Math.abs((c.factors.D || 0) - 1.0) < 1e-6 && c.factors.CDL && c.factors.WxL);
  const has3VarWindLead = combos.some((c) => c.category === "ULS" && Math.abs((c.factors.WxL || 0) - 1.5) < 1e-6 && Math.abs((c.factors.L || 0) - 1.05) < 1e-6 && Math.abs((c.factors.CDL || 0) - 1.05) < 1e-6);
  const hasSlsCraneNoBrake = combos.some((c) => c.category === "SLS-k" && c.factors.CDL && !c.factors.CTL && !c.factors.CTR);
  check("荷载组合满足 PKPM 规则：互斥 + 无刹车 + 1.0D有利 + 三可变 + 无准永久",
    !badMix && !craneInQ && hasNoBrake && hasFavCrane && has3VarWindLead && hasSlsCraneNoBrake,
    `totalCombos=${combos.length}, noBrake=${hasNoBrake}, fav=${hasFavCrane}, 3var=${has3VarWindLead}`);

  // 验证硬钩/A8 ψc=0.95 且地震不叠加 CTL/CTR（GB 50011 §5.1.3）
  const cHard = LoadCases.generateCombos(["D", "L", "WxL", "Ex", "CDL", "CDR", "CTL", "CTR"], "GB55001", { craneIsHardHook: true, craneDuty: "A8" });
  const hasPsi095 = cHard.some((c) => c.category === "ULS" && Math.abs((c.factors.L || 0) - 1.5) < 1e-6 && Math.abs((c.factors.CDL || 0) - 1.425) < 1e-6);
  const badSeisBrake = cHard.some((c) => c.seismic && (c.factors.CTL || c.factors.CTR));
  const hasHardSeisVert = cHard.some((c) => c.seismic && Math.abs((c.factors.CDL || 0) - 1.3 * 0.3) < 1e-4);
  check("硬钩/A8 吊车 ψc=0.95、地震不计刹车 CTL/CTR 且计入 0.3 重力代表值",
    hasPsi095 && !badSeisBrake && hasHardSeisVert,
    `psi095=${hasPsi095}, noSeisBrake=${!badSeisBrake}, hardSeisVert=${hasHardSeisVert}`);

  const chk = ModelCheck.checkAll({
    model, memMat: rt.memMat, memSec: rt.memSec, memReleases: rt.memReleases,
    loadCaseStore: store, loadCombos: combos, autoSelfWeight: false,
    overallCfg: { structSys: "portal_frame", structMat: "steel", codeSteel: "GB51022-2015", presetMode: "portal", inPlaneMethod: "gb51022_a", outPlaneMethod: "brace_spacing", rigidFloor: false },
    D: rt.D
  });
  check("带吊车门刚通过专项体检（0 错误且不误报高低跨）",
    chk.counts.error === 0 && chk.isPortal && !chk.portalMeta.isUnevenEave,
    `err=${chk.counts.error}, warn=${chk.counts.warning}, isUnevenEave=${chk.portalMeta && chk.portalMeta.isUnevenEave}`);

  const dsg = Design.runDesign({
    model, ana: solved.caseAnas.D, caseAnas: solved.caseAnas, combos,
    memMat: rt.memMat, memSec: rt.memSec, codeSteel: "GB51022-2015"
  });
  check("带吊车门刚完成全工况包络钢结构设计", dsg && dsg.total === model.members.length);
}

console.log("\n## 5. 2D 双跨门刚 + 大起大重 QD 16/3.2t 阶形柱（内柱双牛腿 + A.0.5）");
{
  const c = CraneLib.getCraneById("DQDZ_QD_16_19p5");
  const p = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "18, 18", roofType: "double", baysY: 1, baySpacing: 6, eaveH: 8.5, slope: 0.05,
    outerSupport: "fixed", innerSupport: "fixed",
    colSecStr: "H650×280×10×14", midColSecStr: "H600×260×10×14", upperColSecStr: "H380×220×8×12",
    hasCrane: true, craneSpans: "1, 2", craneColMode: "stepped",
    craneLibId: c.id, craneDuty: c.duty, craneQ: c.Q, craneGtrolley: c.Gtrolley,
    cranePmax: c.Pmax, cranePmin: c.Pmin, craneWheelK: c.K, craneWheelD: c.dMin,
    craneHcrane: c.Hcrane, craneRailH: c.hRail / 1000,
    craneRailTopH: 6.2, craneBeamH: 0.80, craneEcc: 0.55, craneBeamG: 2.0,
    craneCount: 1, craneBrakeOn: true, inPlaneMethod: "gb51022_a"
  });
  const rt = buildRuntimeModel(p);
  const { geo, model, store } = rt;
  const cs = geo.portalMeta.crane;
  const midCorbel = geo.portalMeta.corbels.find((cb) => cb.colIdx === 1);
  check("双跨中柱识别为双侧牛腿 (hasLeft && hasRight)", midCorbel && midCorbel.hasLeft && midCorbel.hasRight);
  const midNodeId = midCorbel.nodeIdx + 1;
  const midCDL = store.CDL.nodeLoads[midNodeId];
  check("阶形中柱 CDL 受 -(Dmax+Dmin) 竖向力且含净偏心弯矩 (Dmax-Dmin)*e",
    midCDL && Math.abs(midCDL.fz + (cs.DmaxInt + cs.DminInt)) < 0.05 &&
    Math.abs(midCDL.my - (cs.DmaxInt - cs.DminInt) * cs.ecc) < 0.05,
    `fz=${midCDL && midCDL.fz.toFixed(1)}, my=${midCDL && midCDL.my.toFixed(1)}`);

  const solved = LoadCases.solveAllCases(
    (ctx) => Solver.solve(ctx),
    { model, memMat: rt.memMat, memSec: rt.memSec, memReleases: rt.memReleases, NSUB: 1 },
    store,
    { autoSelfWeight: false }
  );
  check("双跨阶形柱带吊车门刚全工况求解成功", solved.activeIds.every((k) => solved.caseAnas[k].ok));
  const combos2 = LoadCases.generateCombos(solved.activeIds, "GB55001");
  const chk = ModelCheck.checkAll({
    model, memMat: rt.memMat, memSec: rt.memSec, memReleases: rt.memReleases,
    loadCaseStore: store, loadCombos: combos2, autoSelfWeight: false,
    overallCfg: { structSys: "portal_frame", structMat: "steel", codeSteel: "GB51022-2015", presetMode: "portal", inPlaneMethod: "gb51022_a", outPlaneMethod: "brace_spacing", rigidFloor: false },
    D: rt.D
  });
  check("门刚体检正确识别阶形柱 hasSteppedCol=true 且 0 错误、不误报高低跨",
    chk.portalMeta && chk.portalMeta.hasSteppedCol === true && !chk.portalMeta.isUnevenEave && chk.counts.error === 0,
    `hasSteppedCol=${chk.portalMeta && chk.portalMeta.hasSteppedCol}, isUnevenEave=${chk.portalMeta && chk.portalMeta.isUnevenEave}, err=${chk.counts.error}`);

  const loOuter = model.members.find((m, i) => geo.members[i].role === "colOuter" && geo.members[i].colSeg === "lower");
  const elCtx = EffectiveLength.buildTopologyContext(model, null, rt.memMat, rt.memSec, rt.memReleases);
  const eff = EffectiveLength.computeMemberEffectiveLength(loOuter, elCtx, {
    materialType: "steel",
    inPlaneMethod: "gb51022_a",
    outPlaneMethod: "brace_spacing",
    steelSwayMode: "sway"
  });
  check("GB 51022 A.0.5 阶形柱计算长度自动生效",
    eff && isFinite(eff.muX) && eff.muX > 0.5 && /A\.0\.5/.test(eff.note || eff.reasonX || ""),
    `muX=${eff && eff.muX.toFixed(3)}, note=${eff && String(eff.note || "").slice(0, 60)}`);
}

console.log("\n## 6. 3D 多开间门刚带吊车（端榀 vs 中榀影响线区分 + 全工况求解）");
{
  const c = CraneLib.getCraneById("DQDZ_QD_10_19p5");
  const p3 = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "18", roofType: "double", baysY: 3, baySpacing: 6, eaveH: 7.8, slope: 0.05,
    hasBracing: true, hasCrane: true, craneSpans: "all", craneColMode: "corbel",
    craneLibId: c.id, craneQ: c.Q, craneGtrolley: c.Gtrolley,
    cranePmax: c.Pmax, cranePmin: c.Pmin, craneWheelK: c.K, craneWheelD: c.dMin,
    craneHcrane: c.Hcrane, craneRailTopH: 5.5, craneBeamH: 0.65, craneRailH: 0.14,
    craneCount: 2, craneMultiFactor: 0.90
  });
  const rt3 = buildRuntimeModel(p3);
  const cs3 = rt3.geo.portalMeta.crane;
  check("3D 中榀影响线反力大于端榀 (ySumInt > ySumEnd)", cs3.ySumInt > cs3.ySumEnd,
    `int=${cs3.ySumInt.toFixed(3)}, end=${cs3.ySumEnd.toFixed(3)}`);
  const solved3 = LoadCases.solveAllCases(
    (ctx) => Solver.solve(ctx),
    { model: rt3.model, memMat: rt3.memMat, memSec: rt3.memSec, memReleases: rt3.memReleases, NSUB: 1 },
    rt3.store,
    { autoSelfWeight: false }
  );
  check("3D 多开间带吊车门刚全工况求解成功",
    ["CDL", "CDR", "CTL", "CTR"].every((k) => solved3.caseAnas[k] && solved3.caseAnas[k].ok));
}

console.log("\n## 7. LX 悬挂吊车 + 净空不足预警 + 历史默认兼容");
{
  const lx = CraneLib.getCraneById("BQ_LX_3_12");
  const pLx = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "15", baysY: 1, eaveH: 6.5, hasCrane: true, craneIsSuspended: true,
    craneLibId: lx.id, craneQ: lx.Q, craneGtrolley: lx.Gtrolley,
    cranePmax: lx.Pmax, cranePmin: lx.Pmin, craneWheelK: lx.K, craneWheelD: lx.dMin,
    craneHcrane: lx.Hcrane, craneRailTopH: 5.8
  });
  const rtLx = buildRuntimeModel(pLx);
  check("LX 悬挂吊车不截断钢柱且生成挂点荷载",
    rtLx.geo.portalMeta.corbels.length === 0 &&
    rtLx.geo.portalMeta.suspensions.length === 1 &&
    Object.keys(rtLx.store.CDL.nodeLoads).length === 2);

  const pLow = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "20", eaveH: 6.5, hasCrane: true, craneRailTopH: 5.2, craneHcrane: 1.82
  });
  const sumLow = ModelUI.getPortalCraneSummary(pLow);
  check("屋面净空不足时正确报警并给出推荐檐高", !sumLow.clearanceOk && sumLow.recommendedEaveH >= 7.1,
    `clearance=${sumLow.clearance.toFixed(2)}m, rec>=${sumLow.recommendedEaveH}m`);

  const pSideBad = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "18", eaveH: 7.0, colAlignMode: "bot_center", hasCrane: true, craneColMode: "corbel",
    colSecStr: "H(350~600)×220×8×12", craneEcc: 0.50, craneEndOverhang: 0.18, craneSideClearMin: 0.10, craneRailTopH: 5.0
  });
  const sumSideBad = ModelUI.getPortalCraneSummary(pSideBad);
  check("宽柱+小偏心距正确检出柱边安全净距不足并推荐最小 e",
    !sumSideBad.sideClearOk && !sumSideBad.allClearanceOk && sumSideBad.recommendedEcc >= 0.55,
    `sideClear=${sumSideBad.sideClear.toFixed(3)}m, min=${sumSideBad.sideClearMin}m, recE>=${sumSideBad.recommendedEcc.toFixed(2)}m`);

  const pSideGood = Object.assign({}, pSideBad, {
    craneColMode: "stepped", upperColSecStr: "H350×200×8×12"
  });
  const sumSideGood = ModelUI.getPortalCraneSummary(pSideGood);
  check("阶形柱改用较小上柱后柱边安全净距满足 (≥0.10m)",
    sumSideGood.sideClearOk && sumSideGood.allClearanceOk && Math.abs(sumSideGood.sideClear - 0.145) < 0.002,
    `sideClear=${sumSideGood.sideClear.toFixed(3)}m, min=${sumSideGood.sideClearMin}m`);

  // 验证吊车库按吨位记录不同的柱边/顶部安全净距 (100/130/170/230mm)
  const c5 = CraneLib.getCraneById("BQ_LD_5_16p5");
  const c16 = CraneLib.getCraneById("DQDZ_QD_16_19p5");
  const c32 = CraneLib.getCraneById("DQDZ_QD_32_22p5");
  const c75 = CraneLib.getCraneById("DQDZ_QD_75_25p5");
  check("吊车库按系列/吨位记录对应柱边净距限值 (100/130/170/230mm)",
    c5.sideClearMin === 0.10 && c16.sideClearMin === 0.13 && c32.sideClearMin === 0.17 && c75.sideClearMin === 0.23,
    `5t=${c5.sideClearMin}, 16t=${c16.sideClearMin}, 32t=${c32.sideClearMin}, 75t=${c75.sideClearMin}`);

  const pOff = Object.assign({}, ModelUI.TPL_PARAMS.portal, { hasCrane: false });
  const rtOff = buildRuntimeModel(pOff);
  check("默认关闭吊车时不注入 CDL/CDR/CTL/CTR 工况键",
    ["CDL", "CDR", "CTL", "CTR"].every((k) => !(k in rtOff.store)));
}

console.log(`\n=== TOTAL: ${pass} PASS, ${fail} FAIL ===`);
process.exit(fail > 0 ? 1 : 0);
