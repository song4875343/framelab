import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const FrameDXF = require("../dxf_io.js");
const FrameSolver = require("../solver.js");
const FrameLoadCases = require("../load_cases.js");
const FrameBuckling = require("../buckling_analysis.js");
const FrameSecondOrder = require("../second_order.js");
const FrameEffectiveLength = require("../effective_length.js");
const FrameSteelToolbox = require("../steel_toolbox.js");
const FrameDesign = require("../design.js");
const FrameCalcBook = require("../calcbook.js");

globalThis.FrameDXF = FrameDXF;
globalThis.FrameSolver = FrameSolver;
globalThis.FrameLoadCases = FrameLoadCases;
globalThis.FrameBuckling = FrameBuckling;
globalThis.FrameSecondOrder = FrameSecondOrder;
globalThis.FrameEffectiveLength = FrameEffectiveLength;
globalThis.FrameSteelToolbox = FrameSteelToolbox;
globalThis.FrameDesign = FrameDesign;
globalThis.FrameCalcBook = FrameCalcBook;

console.log("=== 1. 测试内置二阶树形分叉结构 DXF 生成与 3D DXF 解析 ===");
const treeDxf = FrameDXF.buildTreeBifurcationDXF({
  trunkH: 4.2, branch1H: 3.2, branch2H: 2.6,
  branch1R: 2.8, branch2R: 5.6,
  nBranch1: 4, treeUnits: 1, includeCanopy: true
});
assert.ok(treeDxf.includes("ENTITIES") && treeDxf.includes("TRUNK") && treeDxf.includes("BRANCH_1") && treeDxf.includes("BRANCH_2"), "标准 3D DXF 应包含实体段与树形图层");

const parsed = FrameDXF.parseDXF(treeDxf, { unitMode: "auto", tol: 0.02, normalizeBaseZ: true, centerXY: true });
console.log(`DXF 解析结果: ${parsed.nodes.length} 节点, ${parsed.members.length} 杆件, ${parsed.layers.length} 图层, is3D=${parsed.is3D}, 高度=${parsed.bounds.height}m`);
assert.equal(parsed.is3D, true, "二阶树形分叉结构应为 3D 空间结构");
assert.equal(parsed.nodes.length, 15, "1+1+4+8+1(屋顶中心) = 15 节点");
assert.equal(parsed.members.length, 29, "1主干 + 4一级枝 + 8二级枝 + 8环梁 + 8联系杆 = 29 杆");
assert.equal(parsed.layers.length, 5, "应包含 5 个结构图层");
assert.ok(Math.abs(parsed.bounds.height - 10.0) < 0.05, "屋面共面后总高应为 4.2+3.2+2.6=10.0m");

// 同步验证 3D POLYLINE + VERTEX 解析
const poly3dDxf = [
  "0", "SECTION", "2", "ENTITIES",
  "0", "POLYLINE", "8", "ARCH", "70", "0",
  "0", "VERTEX", "10", "0", "20", "0", "30", "0",
  "0", "VERTEX", "10", "3000", "20", "1000", "30", "4000",
  "0", "VERTEX", "10", "6000", "20", "0", "30", "0",
  "0", "SEQEND",
  "0", "ENDSEC", "0", "EOF"
].join("\r\n");
const p3 = FrameDXF.parseDXF(poly3dDxf, { unitMode: "auto", normalizeBaseZ: true });
assert.equal(p3.nodes.length, 3, "3D POLYLINE 应解析出 3 节点");
assert.equal(p3.members.length, 2, "3D POLYLINE 应解析出 2 杆件");
assert.equal(p3.members[0].layer, "ARCH", "3D POLYLINE 图层名应保留");

console.log("=== 2. 组装 3D 二阶树形分叉钢结构模型 + 自动风荷载 (GB 50009) ===");
const layerSecMap = {
  TRUNK:     { type: "pipe", d: 0.550, t: 0.018 },
  BRANCH_1:  { type: "pipe", d: 0.377, t: 0.014 },
  BRANCH_2:  { type: "pipe", d: 0.273, t: 0.010 },
  ROOF_RING: { type: "I", h: 0.350, b: 0.200, tw: 0.008, tf: 0.012 },
  ROOF_TIE:  { type: "pipe", d: 0.245, t: 0.010 }
};
const zMin = parsed.bounds.minZ;
const zMax = parsed.bounds.maxZ;
const nodes = parsed.nodes.map((dn) => {
  const isSup = Math.abs(dn.z - zMin) <= 0.08;
  return {
    id: dn.id, x: dn.x, y: dn.y, z: dn.z,
    bc: isSup ? { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } : {}
  };
});
const nMap = Object.fromEntries(nodes.map((n) => [n.id, n]));
const members = [];
const memMat = {};
const memSec = {};
const memReleases = {};
parsed.members.forEach((dm) => {
  const nA = nMap[dm.i], nB = nMap[dm.j];
  const L = Math.hypot(nB.x - nA.x, nB.y - nA.y, nB.z - nA.z);
  const role = (dm.layer === "TRUNK" || dm.layer === "BRANCH_1" || dm.layer === "BRANCH_2") ? "col" : "beam";
  members.push({ id: dm.id, a: dm.i, b: dm.j, L, type: role, dxfLayer: dm.layer });
  memMat[dm.id] = { label: "Q355", E: 2.06e8, nu: 0.30, rho: 78.5, fy: 355 };
  memSec[dm.id] = Object.assign({}, layerSecMap[dm.layer] || { type: "pipe", d: 0.273, t: 0.010 });
});
const model = { nodes, members, areas: [] };

// 树冠恒活荷载（加大竖向荷载使轴力与二阶效应明显可验算）
const loadCaseStore = {
  D: { nodeLoads: {}, memLoads: {}, areaLoads: {} },
  L: { nodeLoads: {}, memLoads: {}, areaLoads: {} }
};
const topNodes = nodes.filter((n) => (zMax - n.z) <= 0.6);
topNodes.forEach((n) => {
  loadCaseStore.D.nodeLoads[n.id] = { fx: 0, fy: 0, fz: -22.0, mx: 0, my: 0, mz: 0 };
  loadCaseStore.L.nodeLoads[n.id] = { fx: 0, fy: 0, fz: -16.0, mx: 0, my: 0, mz: 0 };
});

// GB 50009 自动风荷载
const windRes = FrameLoadCases.generateWindLoads(model, { w0: 0.45, roughness: "B", muS: 1.30, betaZ: 1.20, dir: "both" });
assert.ok(windRes.stories.length >= 2, "自动风荷载应按标高分层生成");
assert.ok(Object.keys(windRes.Wx.nodeLoads).length > 0 && Object.keys(windRes.Wy.nodeLoads).length > 0, "自动风 Wx/Wy 节点荷载应非空");
loadCaseStore.Wx = windRes.Wx;
loadCaseStore.Wy = windRes.Wy;
const sumFwx = windRes.stories.reduce((s, r) => s + r.Fwx, 0);
const sumFwy = windRes.stories.reduce((s, r) => s + r.Fwy, 0);
console.log(`自动风荷载: ${windRes.stories.length} 标高层, 基底总风剪力 Fwx=${sumFwx.toFixed(2)} kN, Fwy=${sumFwy.toFixed(2)} kN`);

const baseCtx = { model, dim: "3d", memMat, memSec, memReleases, NSUB: 1 };
const solvedCases = FrameLoadCases.solveAllCases(FrameSolver.solve, baseCtx, loadCaseStore, { autoSelfWeight: true, dim: "3d" });
assert.ok(solvedCases.caseAnas.D && solvedCases.caseAnas.D.ok, "恒载静力求解应成功");
assert.ok(solvedCases.caseAnas.Wx && solvedCases.caseAnas.Wx.ok, "自动风 Wx 静力求解应成功");

const combos = [
  { id: "U1", name: "1.3D+1.5L", category: "ULS", formula: "1.3D + 1.5L", factors: { D: 1.3, L: 1.5 } },
  { id: "U2", name: "1.3D+1.5Wx+1.05L", category: "ULS", formula: "1.3D + 1.5Wx + 1.05L", factors: { D: 1.3, Wx: 1.5, L: 1.05 } },
  { id: "U3", name: "1.3D+1.5Wy+1.05L", category: "ULS", formula: "1.3D + 1.5Wy + 1.05L", factors: { D: 1.3, Wy: 1.5, L: 1.05 } }
];

const commonDesignArgs = {
  model, dim: "3d", memMat, memSec, memReleases,
  loadCaseStore, caseAnas: solvedCases.caseAnas, combos,
  ana: solvedCases.caseAnas.D,
  autoSelfWeight: true,
  codeSteel: "GB50017-2017",
  bucklingCfg: {
    numModes: 6, refMode: "single", refCaseKey: "COMBO:U1",
    localEnergyThresh: 0.65,
    imperfectionMode: "buckling_mode",
    imperfectionBase: "H_250",
    imperfectionDenom: 250,
    imperfectionBidirectional: true
  }
};

// ---------------- 方法 1：特征值屈曲法 (3D Buckling) ----------------
console.log("\n=== 3. 方法 1：特征值屈曲法 (buckling + buckling_3d) 手工公式核验 ===");
const resBuckling = FrameDesign.runDesign(Object.assign({}, commonDesignArgs, {
  inPlaneMethod: "buckling",
  outPlaneMethod: "buckling_3d"
}));
assert.ok(resBuckling.bucklingDetail && resBuckling.bucklingDetail.modes.length >= 3, "应自动完成 3D 屈曲模态提取");
const lCr1 = resBuckling.bucklingDetail.governingLambdaCr;
assert.ok(lCr1 > 1.0 && isFinite(lCr1), "屈曲临界系数 λcr 应为正有限值");
const trunkM = members.find((m) => m.dxfLayer === "TRUNK");
const b1M = members.find((m) => m.dxfLayer === "BRANCH_1");
const trunkRes1 = resBuckling.members[trunkM.id];
const b1Res1 = resBuckling.members[b1M.id];
assert.ok(trunkRes1 && trunkRes1.effLen && trunkRes1.effLen.lambdaCr > 0, "主干柱应有屈曲反算 effLen");
assert.ok(b1Res1 && b1Res1.effLen && b1Res1.effLen.lambdaCr > 0, "倾斜一级分叉枝也应正确获得 3D 屈曲反算 effLen");

// 独立手算校验主干柱欧拉反算公式 μx = sqrt(π² E I / (λcr N L²))
const elT = trunkRes1.effLen;
const handNEx = (Math.PI * Math.PI * elT.bucklingE * elT.bucklingIref) / (trunkM.L * trunkM.L);
const handPcr = elT.lambdaCr * elT.bucklingN;
const handMuRaw = Math.sqrt(handNEx / handPcr);
console.log(`主干柱 M${trunkM.id}: λcr=${elT.lambdaCr.toFixed(3)}, Nref=${elT.bucklingN.toFixed(2)}kN, NE,x=${handNEx.toFixed(1)}kN, Pcr=${handPcr.toFixed(1)}kN, μx(raw)=${handMuRaw.toFixed(4)}, μx=${elT.muX.toFixed(4)}, μy=${elT.muY.toFixed(4)}, η内=${trunkRes1.etaStabIn.toFixed(3)}`);
console.log(`一级枝 M${b1M.id}: λcr=${b1Res1.effLen.lambdaCr.toFixed(3)}, Nref=${b1Res1.effLen.bucklingN.toFixed(2)}kN, μx=${b1Res1.effLen.muX.toFixed(4)}, μy=${b1Res1.effLen.muY.toFixed(4)}, η内=${b1Res1.etaStabIn.toFixed(3)}`);
assert.ok(Math.abs(handNEx - elT.NEx) / handNEx < 1e-6, "NE,x 手算公式应与程序严格一致");
assert.ok(Math.abs(handMuRaw - elT.muXRaw) < 1e-6, "μx 欧拉反算公式应与手算严格一致");

const auditHtml1 = FrameCalcBook.renderStabilityAuditHtml({
  model, designRes: resBuckling, memMat, memSec, autoWindStories: windRes.stories, isLight: true
});
assert.ok(auditHtml1.includes("全局特征值屈曲求解") && auditHtml1.includes("逐杆欧拉反算计算长度") && auditHtml1.includes("自动风荷载分层计算明细"), "屈曲法校验书 HTML 应包含全部中间过程表");

// ---------------- 方法 2：二阶弹性分析法 (GB 50017 §5.4) ----------------
console.log("\n=== 4. 方法 2：二阶弹性分析法 (second_order_elastic · GB 50017 §5.4) 核验 ===");
const resSO = FrameDesign.runDesign(Object.assign({}, commonDesignArgs, {
  inPlaneMethod: "second_order_elastic",
  outPlaneMethod: "brace_spacing"
}));
assert.ok(resSO.secondOrder && resSO.secondOrder.allConverged, "二阶弹性法所有组合应迭代收敛");
assert.equal(resSO.secondOrder.imperfectionSource, "buckling_mode", "无楼层树形结构应自动启用一致缺陷模态法");
const expectedAmpMm = (parsed.bounds.height / 250.0) * 1000;
assert.ok(Math.abs(resSO.secondOrder.imperfectionAmp * 1000 - expectedAmpMm) < 0.2, `一致缺陷幅值应等于 H/250 ≈ ${expectedAmpMm.toFixed(1)}mm`);
assert.ok(resSO.secondOrder.byCombo.every((c) => Array.isArray(c.iterHistory) && c.iterHistory.length >= 2), "每个二阶组合均应记录完整 iterHistory 迭代日志");

const trunkRes2 = resSO.members[trunkM.id];
assert.equal(trunkRes2.effLen.muX, 1.0, "二阶弹性法强制 μx = 1.0");
assert.equal(trunkRes2.effLen.skipInPlanePhi, false, "二阶弹性法必须保留 φ 整体稳定验算");
assert.ok(trunkRes2.firstOrderForce && isFinite(trunkRes2.firstOrderForce.Mx1) && isFinite(trunkRes2.firstOrderForce.Mx2), "应提供一阶 vs 二阶内力对比");
console.log(`二阶弹性法: 缺陷=${resSO.secondOrder.imperfectionBaseLabel}, 工况向=${resSO.secondOrder.runCount}, maxAmp=${resSO.secondOrder.maxAmpRatio.toFixed(4)}, θ_II=${resSO.secondOrder.maxThetaII.toFixed(4)}`);
console.log(`主干柱 M${trunkM.id}: μx=${trunkRes2.effLen.muX}, 一阶→二阶 Mx: ${trunkRes2.firstOrderForce.Mx1.toFixed(2)} → ${trunkRes2.firstOrderForce.Mx2.toFixed(2)} kN·m, η内=${trunkRes2.etaStabIn.toFixed(3)}`);

const auditHtml2 = FrameCalcBook.renderStabilityAuditHtml({
  model, designRes: resSO, memMat, memSec, autoWindStories: windRes.stories, isLight: true
});
assert.ok(auditHtml2.includes("非线性迭代收敛日志") && auditHtml2.includes("逐次迭代收敛过程") && auditHtml2.includes("一阶 vs 二阶内力对比"), "二阶弹性法校验书 HTML 应包含迭代收敛日志与一二阶对比表");

// ---------------- 方法 3A：二阶直接分析法 - GB 50017 表 5.2.2 口径 ----------------
console.log("\n=== 5. 方法 3A：二阶直接分析法 (direct_elastic · GB 50017 §5.5 表5.2.2) 核验 ===");
const resDamGB = FrameDesign.runDesign(Object.assign({}, commonDesignArgs, {
  inPlaneMethod: "direct_elastic",
  outPlaneMethod: "brace_spacing",
  damProtocol: "gb50017_table522"
}));
assert.ok(resDamGB.secondOrder && resDamGB.secondOrder.allConverged, "DAM-E (GB50017) 应全部收敛");
assert.equal(resDamGB.secondOrder.eiFactor, 1.0, "GB 50017 表 5.2.2 口径刚度不折减 (EI×1.0)");
const trunkRes3A = resDamGB.members[trunkM.id];
const sb3A = trunkRes3A.memberStabRes.stability;
assert.ok(sb3A && sb3A.directAnalysisInfo, "直接分析法应输出 directAnalysisInfo 中间参数");
assert.equal(sb3A.directAnalysisInfo.skipPhiX, true, "直接分析法应免算 φx");
assert.equal(sb3A.directAnalysisInfo.skipPhiY, true, "直接分析法应免算 φy");

// 独立手算校验表 5.2.2 缺陷弯矩与 B1 放大系数
const daiA = sb3A.directAnalysisInfo;
const N_N = trunkRes3A.memberStabMeta.N * 1000;
const Mx_Nmm = trunkRes3A.memberStabMeta.Mx * 1e6;
const Lmm = trunkM.L * 1000;
const scA = trunkRes3A.memberStabRes.sec;
const handE0x = daiA.e0RatioX * Lmm;
const handMimpX = (N_N * handE0x) / 1e6;
const handNcrX = (Math.PI * Math.PI * 206000 * scA.Ix) / (Lmm * Lmm) / 1000;
const handB1x = 1 / (1 - (trunkRes3A.memberStabMeta.N / handNcrX));
const handMxEff = (trunkRes3A.memberStabMeta.Mx + handMimpX) * handB1x;
console.log(`主干柱 M${trunkM.id} (GB50017 表5.2.2): 类别=${daiA.clsX}, e0/l=1/${Math.round(1 / daiA.e0RatioX)}, e0=${daiA.e0xMm.toFixed(2)}mm, Mimp=${daiA.MimpX_kNm.toFixed(2)}kN·m, Ncr=${daiA.NcrX_kN.toFixed(1)}kN, B1=${daiA.B1x.toFixed(4)}, Mx,eff=${daiA.MxEff_kNm.toFixed(2)}kN·m, η=${sb3A.etaIn.toFixed(3)}`);
assert.ok(Math.abs(handE0x - daiA.e0xMm) < 1e-4, "e0x 手算应与程序完全一致");
assert.ok(Math.abs(handMimpX - daiA.MimpX_kNm) < 1e-4, "Mimp,x = N·e0 手算应完全一致");
assert.ok(Math.abs(handNcrX - daiA.NcrX_kN) < 1e-2, "Ncr,x = π²EI/L² 手算应完全一致");
assert.ok(Math.abs(handB1x - daiA.B1x) < 1e-4, "B1x = 1/(1-N/Ncr) 手算应完全一致");
assert.ok(Math.abs(handMxEff - daiA.MxEff_kNm) < 1e-3, "Mx,eff = B1(|M|+Mimp) 手算应完全一致");

const auditHtml3 = FrameCalcBook.renderStabilityAuditHtml({
  model, designRes: resDamGB, memMat, memSec, autoWindStories: windRes.stories, isLight: true
});
assert.ok(auditHtml3.includes("缺陷弯矩 Mimp、P-δ 放大 B1 与 §5.5.7 免 μ/φ 验算"), "直接分析法校验书 HTML 应包含 Mimp / B1 / §5.5.7 逐杆表");

// ---------------- 方法 3B：二阶直接分析法 - AISC 360-16 0.80 EI/EA + l/1000 口径 ----------------
console.log("\n=== 6. 方法 3B：二阶直接分析法 (direct_elastic · AISC 0.80 EI/EA + l/1000) 核验 ===");
const resDamAISC = FrameDesign.runDesign(Object.assign({}, commonDesignArgs, {
  inPlaneMethod: "direct_elastic",
  outPlaneMethod: "brace_spacing",
  damProtocol: "aisc_080_l1000",
  damUseTauB: true
}));
assert.ok(resDamAISC.secondOrder && resDamAISC.secondOrder.allConverged, "DAM-E (AISC) 应全部收敛");
assert.equal(resDamAISC.secondOrder.eiFactor, 0.80, "AISC 口径 EI 折减系数应为 0.80");
assert.equal(resDamAISC.secondOrder.eaFactor, 0.80, "AISC 口径 EA 折减系数应为 0.80");
assert.ok(resDamAISC.secondOrder.nsubUse >= 4, "AISC 口径应自动提升 NSUB ≥ 4 以显式捕捉 P-δ");
const daiB = resDamAISC.members[trunkM.id].memberStabRes.stability.directAnalysisInfo;
assert.ok(Math.abs(daiB.e0RatioX - 1 / 1000) < 1e-9, "AISC 口径构件初弯曲应严格锁定为 l/1000（绝不与表5.2.2混用）");
console.log(`主干柱 M${trunkM.id} (AISC 0.80): EI×${resDamAISC.secondOrder.eiFactor}, NSUB=${resDamAISC.secondOrder.nsubUse}, e0/l=1/${Math.round(1 / daiB.e0RatioX)}, maxAmp=${resDamAISC.secondOrder.maxAmpRatio.toFixed(4)}, η=${resDamAISC.members[trunkM.id].memberStabRes.stability.etaIn.toFixed(3)}`);

// 单杆详细计算书渲染验证（3 种方法均无异常且含详版中间公式）
const cb1 = FrameCalcBook.renderHtml(trunkM, trunkRes1, { detailMode: "detail", isLight: true, memSec, memMat });
const cb2 = FrameCalcBook.renderHtml(trunkM, trunkRes2, { detailMode: "detail", isLight: true, memSec, memMat });
const cb3 = FrameCalcBook.renderHtml(trunkM, trunkRes3A, { detailMode: "detail", isLight: true, memSec, memMat });
assert.ok(cb1.includes("NE,x") && cb1.includes("Pcr,x"), "屈曲法单杆计算书应含 NE,x / Pcr,x 推导");
assert.ok(cb2.includes("一阶 vs 二阶控制内力对比"), "二阶弹性法单杆计算书应含一二阶内力对比");
assert.ok(cb3.includes("Mimp,x") && cb3.includes("B1x"), "直接分析法单杆计算书应含 Mimp / B1 推导");
assert.ok(cb3.includes("初始弯曲缺陷示意图") && cb3.includes("<svg"), "直接分析法单杆计算书应含杆件初始弯曲缺陷 SVG 示意图");
assert.ok(auditHtml2.includes("整体初始几何缺陷示意") && auditHtml2.includes("data-imp-preview"), "二阶弹性法校验书应含整体初始几何缺陷 SVG 与 3D 视口预览按钮");
assert.ok(auditHtml3.includes("整体初始几何缺陷示意") && auditHtml3.includes("初始弯曲缺陷示意图"), "直接分析法校验书应同时含整体初始几何缺陷 SVG 与杆件初始弯曲缺陷 SVG");

// 验证 3D 视口初始几何缺陷位移场生成（精确缩放至 ±Δ0）
const buckleFull = FrameBuckling.run({
  model, dim: "3d", memMat, memSec, memReleases,
  loadCaseStore, caseAnas: solvedCases.caseAnas, combos,
  numModes: 4, refMode: "single", refCaseKey: "COMBO:U1"
});
assert.ok(buckleFull && buckleFull.ok, "独立 3D 屈曲求解应成功");
const impAnaPos = FrameBuckling.getImperfectionAna(buckleFull, 0, 0.04, 1);
const impAnaNeg = FrameBuckling.getImperfectionAna(buckleFull, 0, 0.04, -1);
assert.ok(impAnaPos && impAnaPos.isImperfectionShape && Math.abs(impAnaPos.imperfectionAmp - 0.04) < 1e-9, "getImperfectionAna 应生成有效初始缺陷位移场");
let maxImpDisp = 0;
for (let i = 0; i < impAnaPos.u.length; i += 6) {
  const m = Math.hypot(impAnaPos.u[i], impAnaPos.u[i + 1], impAnaPos.u[i + 2]);
  if (m > maxImpDisp) maxImpDisp = m;
}
assert.ok(Math.abs(maxImpDisp - 0.04) < 1e-4, `初始缺陷最大平动位移应精确等于 0.04m (实际 ${maxImpDisp.toFixed(6)}m)`);
assert.ok(Math.abs(impAnaPos.u[6] + impAnaNeg.u[6]) < 1e-9, "+Δ0 与 -Δ0 位移场应严格反号");

console.log("\n✅ 全部 3 种钢结构稳定计算方法（含 GB50017/AISC 双口径）+ DXF 树形模型 + 自动风荷载 + 整体/杆件缺陷可视化校验 100% 通过！");
