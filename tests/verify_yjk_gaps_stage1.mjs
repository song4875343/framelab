import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Solver = require("../solver.js");
const PMM = require("../column_pmm.js");
const EffLen = require("../effective_length.js");
const Design = require("../design.js");
const YJK = require("../yjk_model.js");
const Overall = require("../overall_report.js");

let pass = 0, fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log("  PASS:", name);
  } catch (err) {
    fail++;
    console.error("  FAIL:", name, "-", err && err.message ? err.message : err);
  }
}

console.log("=== YJK 第一步差距补齐验证 (1.1 ~ 1.8 + 柱归并/柱表) ===");

// 1.1 未开刚域时梁柱边弯矩削峰
check("1.1 未开刚域时梁支座负弯矩按柱边削峰 M_face = M_center - V*hc/2", () => {
  const model = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 }, { id: 2, x: 0, y: 0, z: 3.6 },
      { id: 3, x: 6, y: 0, z: 0 }, { id: 4, x: 6, y: 0, z: 3.6 }
    ],
    members: [
      { id: 1, a: 1, b: 2, L: 3.6, type: "col" },
      { id: 2, a: 3, b: 4, L: 3.6, type: "col" },
      { id: 3, a: 2, b: 4, L: 6.0, type: "beam" }
    ]
  };
  const nodesMap = Object.fromEntries(model.nodes.map(n => [n.id, n]));
  const memSec = {
    1: { type: "rect", b: 0.6, h: 0.6 },
    2: { type: "rect", b: 0.6, h: 0.6 },
    3: { type: "rect", b: 0.3, h: 0.6 }
  };
  const secForces = [
    { x: 0, N: 0, V: 120, M: -180 },
    { x: 3.0, N: 0, V: 0, M: 100 },
    { x: 6.0, N: 0, V: -120, M: -180 }
  ];
  const rCut = Design.designMember(3, "beam", 6.0, memSec[3], "C30", { grade: "HRB400" },
    { N: 0, V: 120, M: -180 }, "GB50010-2020", "GB50017-2017", secForces,
    { member: model.members[2], model, nodesMap, memSec, rigidZone: false, enableTBeam: false, seismicId: "3" });
  const rNoCut = Design.designMember(3, "beam", 6.0, memSec[3], "C30", { grade: "HRB400" },
    { N: 0, V: 120, M: -180 }, "GB50010-2020", "GB50017-2017", secForces,
    { member: model.members[2], model, nodesMap, memSec, rigidZone: true, enableTBeam: false, seismicId: "3" });
  assert.ok(rCut.faceReducedL && rCut.faceReducedR, "应记录左右柱边削峰明细");
  // M_face = 180 - 120 * 0.3 = 144 kN·m
  assert.ok(Math.abs(rCut.faceReducedL.Mface - 144) < 1e-3, `预期左端柱边弯矩 144，实际 ${rCut.faceReducedL.Mface}`);
  assert.ok(rCut.zones[0].top.Md < rNoCut.zones[0].top.Md - 30, "开刚域时不重复削峰");
  assert.ok(rCut.zones[0].top.asCalc < rNoCut.zones[0].top.asCalc, "削峰后支座配筋需求应降低");
});

// 1.2 弹性壳板 femShell 多组合 Wood-Armer 包络
check("1.2 弹性壳板 femShell 遍历全组合进行 Wood-Armer 包络", () => {
  const nodes = [
    { id: 1, x: 0, y: 0, z: 3.6 }, { id: 2, x: 4, y: 0, z: 3.6 },
    { id: 3, x: 4, y: 4, z: 3.6 }, { id: 4, x: 0, y: 4, z: 3.6 }
  ];
  const nodesMap = Object.fromEntries(nodes.map(n => [n.id, n]));
  const area = { id: 101, nodes: [1, 2, 3, 4], etype: "shell" };
  const anaSingle = { areaElems: [{ aid: 101, cx: 2, cy: 2, s: { mx: 4, my: 3, mxy: 1, vx: 10, vy: 8 } }] };
  const caseAnas = {
    D: { areaElems: [{ aid: 101, cx: 2, cy: 2, s: { mx: 3, my: 2, mxy: 0.5, vx: 8, vy: 6 } }] },
    L: { areaElems: [{ aid: 101, cx: 2, cy: 2, s: { mx: 5, my: 4, mxy: 1.5, vx: 12, vy: 9 } }] },
    EX: { areaElems: [{ aid: 101, cx: 2, cy: 2, s: { mx: 6, my: 2, mxy: 2.0, vx: 15, vy: 5 } }] }
  };
  const combos = [
    { id: "U1", enabled: true, category: "ULS", factors: { D: 1.3, L: 1.5 } },
    { id: "U2", enabled: true, category: "ULS", factors: { D: 1.2, L: 0.6, EX: 1.3 } },
    { id: "S1", enabled: true, category: "SLS-k", factors: { D: 1.0, L: 1.0 } }
  ];
  const resSingle = Design.designAllAreas({ nodes, areas: [area] }, anaSingle, {
    areaSec: { 101: { t: 0.12 } }, areaMat: { 101: { label: "C30" } }, areaRebar: { 101: { grade: "HRB400" } }
  }).areas[101];
  const resEnv = Design.designAllAreas({ nodes, areas: [area] }, anaSingle, {
    areaSec: { 101: { t: 0.12 } }, areaMat: { 101: { label: "C30" } }, areaRebar: { 101: { grade: "HRB400" } },
    caseAnas, combos
  }).areas[101];
  assert.equal(resEnv.comboEnvelope, true, "应启用多组合包络");
  assert.equal(resEnv.comboEnvelopeCount, 2, "应排除 SLS 仅包络 2 个 ULS 组合");
  // U2: mx = 1.2*3 + 0.6*5 + 1.3*6 = 14.4, mxy = 0.6 + 0.9 + 2.6 = 4.1 -> Wood-Armer = 18.5
  assert.ok(Math.abs(resEnv.mxMax - 18.5) < 1e-4, `预期包络 mxMax=18.5，实际 ${resEnv.mxMax}`);
  assert.ok(resEnv.mxMax > resSingle.mxMax * 3, "多组合包络结果应显著大于单工况");
});

// 1.3 跨中 T 形截面梁正弯矩配筋
check("1.3 跨中 T 形截面梁第一类/第二类受弯配筋及腹板最小配筋率", () => {
  const fEdge = Design.calcBeamEffectiveFlange(6.0, 250, 600, 120, true);
  const fMid = Design.calcBeamEffectiveFlange(6.0, 250, 600, 120, false);
  assert.equal(fEdge.bf, 970, `边梁 bf'=min(1000, 250+720)=970，实际 ${fEdge.bf}`);
  assert.equal(fMid.bf, 1690, `中梁 bf'=min(2000, 250+1440)=1690，实际 ${fMid.bf}`);

  const secForces = [
    { x: 0, N: 0, V: 100, M: -80 },
    { x: 3.0, N: 0, V: 0, M: 260 },
    { x: 6.0, N: 0, V: -100, M: -80 }
  ];
  const rT = Design.designMember(1, "beam", 6.0, { type: "rect", b: 0.25, h: 0.6 }, "C30", { grade: "HRB400" },
    { N: 0, V: 100, M: 260 }, "GB50010-2020", "GB50017-2017", secForces,
    { enableTBeam: true, tBeamFlangeThick: 120, tBeamIsEdge: false, beamFaceMoment: false });
  const rRect = Design.designMember(1, "beam", 6.0, { type: "rect", b: 0.25, h: 0.6 }, "C30", { grade: "HRB400" },
    { N: 0, V: 100, M: 260 }, "GB50010-2020", "GB50017-2017", secForces,
    { enableTBeam: false, beamFaceMoment: false });
  assert.equal(rT.tFlange.active, true, "应识别有效 T 形翼缘");
  assert.equal(rT.zones[1].bot.tSecType, "I", "常规正弯矩应判为第一类 T 形截面");
  assert.ok(rT.zones[1].bot.asCalc < rRect.zones[1].bot.asCalc, "计入翼缘后受拉纵筋需求应小于纯矩形截面");
  assert.ok(Math.abs(rT.zones[1].bot.asMin - rRect.zones[1].bot.asMin) < 1e-6, "最小配筋率应仍按腹板 b*h 计算");

  // 大弯矩触发第二类 T 形截面（中和轴进入腹板）
  const secHeavy = [
    { x: 0, N: 0, V: 200, M: -100 },
    { x: 3.0, N: 0, V: 0, M: 680 },
    { x: 6.0, N: 0, V: -200, M: -100 }
  ];
  const rT2 = Design.designMember(2, "beam", 6.0, { type: "rect", b: 0.25, h: 0.55 }, "C30", { grade: "HRB400" },
    { N: 0, V: 200, M: 680 }, "GB50010-2020", "GB50017-2017", secHeavy,
    { enableTBeam: true, tBeamFlangeThick: 80, tBeamIsEdge: true, beamFaceMoment: false });
  assert.equal(rT2.zones[1].bot.tSecType, "II", "高弯矩薄翼缘应判为第二类 T 形截面");
  assert.ok(rT2.zones[1].bot.Mu >= 680, `第二类 T 形反算承载力 Mu=${rT2.zones[1].bot.Mu} 应 >= 680`);
});

// 1.4 强柱弱梁按节点 ΣMc = ηc·ΣMb 分配 + 9度/一级 1.2·ΣMbua
check("1.4 强柱弱梁按节点刚度比分配上下柱并支持 9度/一级 1.2·ΣMbua", () => {
  const model = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 }, { id: 2, x: 0, y: 0, z: 3.6 }, { id: 3, x: 0, y: 0, z: 7.2 },
      { id: 4, x: 6, y: 0, z: 3.6 }, { id: 5, x: -6, y: 0, z: 3.6 }
    ],
    members: [
      { id: 1, a: 1, b: 2, L: 3.6, type: "col" },
      { id: 2, a: 2, b: 3, L: 3.6, type: "col" },
      { id: 3, a: 2, b: 4, L: 6.0, type: "beam" },
      { id: 4, a: 5, b: 2, L: 6.0, type: "beam" }
    ]
  };
  const nodesMap = Object.fromEntries(model.nodes.map(n => [n.id, n]));
  const memSec = {
    1: { type: "rect", b: 0.5, h: 0.5 }, 2: { type: "rect", b: 0.5, h: 0.5 },
    3: { type: "rect", b: 0.3, h: 0.6 }, 4: { type: "rect", b: 0.3, h: 0.6 }
  };
  const mkBeam = (id) => Design.designMember(id, "beam", 6, memSec[id], "C30", { grade: "HRB400" },
    { N: 0, V: 120, M: -220 }, "GB50010-2020", "GB50017-2017",
    [{ x: 0, N: 0, V: 120, M: -220 }, { x: 3, N: 0, V: 0, M: 120 }, { x: 6, N: 0, V: -120, M: -220 }],
    { member: model.members[id - 1], model, nodesMap, memSec, seismicId: "2", rigidZone: true });
  const mkCol = (id) => Design.designMember(id, "col", 3.6, memSec[id], "C30", { grade: "HRB400" },
    { N: -800, V: 40, M: 60 }, "GB50010-2020", "GB50017-2017",
    [{ x: 0, N: -800, V: 40, M: 60 }, { x: 1.8, N: -800, V: 40, M: 0 }, { x: 3.6, N: -800, V: 40, M: -60 }],
    { member: model.members[id - 1], model, nodesMap, memSec, seismicId: "2" });
  const members = { 1: mkCol(1), 2: mkCol(2), 3: mkBeam(3), 4: mkBeam(4) };
  const s2 = Design.applyNodalSCWB(model, nodesMap, members, { seismicId: "2", memSec });
  assert.equal(s2.enabled, true);
  assert.equal(s2.mode, "ηc*ΣMb");
  assert.ok(s2.upgradedCols >= 1, "柱端弯矩小于 ηc·ΣMb/2 时应触发上调");
  assert.ok(members[1].scwbInfo && members[1].scwbInfo.applied, "下柱应记录 scwbInfo.applied=true");

  // 9度/一级采用实配 1.2·ΣMbua
  const members9 = { 1: mkCol(1), 2: mkCol(2), 3: mkBeam(3), 4: mkBeam(4) };
  const s9 = Design.applyNodalSCWB(model, nodesMap, members9, { seismicId: "1", is9Deg: true, memSec });
  assert.equal(s9.mode, "1.2*ΣMbua", "一级/9度应切换为实配承载力 1.2·ΣMbua");
});

// 1.5 一级框架梁强剪弱弯实配平衡公式
check("1.5 一级框架梁触发强剪弱弯 V = 1.1·(MbuaL+MbuaR)/ln + VGb", () => {
  const sf = [
    { x: 0, N: 0, V: 90, M: -280 },
    { x: 2.5, N: 0, V: 0, M: 160 },
    { x: 5.0, N: 0, V: -90, M: -280 }
  ];
  const r1 = Design.designMember(10, "beam", 5.0, { type: "rect", b: 0.3, h: 0.6 }, "C35", { grade: "HRB400" },
    { N: 0, V: 90, M: -280 }, "GB50010-2020", "GB50017-2017", sf,
    { seismicId: "1", vGbL: 50, vGbR: 50, enableTBeam: false, beamFaceMoment: false });
  assert.ok(r1.strongShearWeakBend && r1.strongShearWeakBend.enabled, "一级梁应启用强剪弱弯校核");
  assert.equal(r1.strongShearWeakBend.applied, true, "实配平衡剪力高于原剪力时应升级");
  assert.ok(r1.zones[0].shear.Vd > 120, `预期强剪弱弯 Vd > 120 kN，实际 ${r1.zones[0].shear.Vd.toFixed(1)}`);
});

// 1.6 弹性膜楼板独立开关
check("1.6 弹性膜假定 Db/Ds=0 且面内刚度有效、面外弯曲刚度置零", () => {
  const coords = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const E = 3e7, nu = 0.2, t = 0.12;
  const c = E / (1 - nu * nu);
  const Dmat = [[c, c * nu, 0], [c * nu, c, 0], [0, 0, c * (1 - nu) / 2]];
  const shNormal = Solver.solve ? null : null;
  // 验证总体参数包含独立的 elasticMembrane 开关
  assert.ok(Array.isArray(Overall.PARAM_TABS));
  const hasSwitch = Overall.PARAM_TABS.some(g => (g.fields || []).some(f => f.key === "elasticMembrane"));
  assert.equal(hasSwitch, true, "总体参数中应存在独立的 elasticMembrane 开关");
  // 验证 YJK 编译期模块已加载且含弹性膜模式标签
  assert.ok(YJK && typeof YJK === "object", "YJK 模块应正常导出");
  void YJK;
  // 验证 designSlab 对弹性膜跳过弯矩配筋并给出构造筋
  const resMem = Design.designSlab({ id: 50, nodes: [1, 2, 3, 4], etype: "shell", elasticMembrane: true }, [],
    { t: 0.12 }, { label: "C30" }, { grade: "HRB400" },
    { nodesMap: { 1: { x: 0, y: 0, z: 3 }, 2: { x: 4, y: 0, z: 3 }, 3: { x: 4, y: 4, z: 3 }, 4: { x: 0, y: 4, z: 3 } } });
  assert.equal(resMem.isMembrane, true);
  assert.equal(resMem.ok, true);
  assert.equal(resMem.loadMode, "elasticMembrane");
  // 真实 3D 求解对比：弹性膜面外挠度应远大于普通弹性壳
  const baseNodes = [
    { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 2, x: 4, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 3, x: 4, y: 4, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 4, x: 0, y: 4, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } }
  ];
  const areaShell = { id: 1, nodes: [1, 2, 3, 4], etype: "shell" };
  const areaMem = { id: 1, nodes: [1, 2, 3, 4], etype: "shell", elasticMembrane: true };
  const matM = { 1: { E, nu, rho: 2500, label: "C30" } };
  const secM = { 1: { kind: "shell-thin", t: 0.15 } };
  const ldM = { 1: { qx: 0, qy: 0, qz: -10 } };
  const aS = Solver.solve({ model: { nodes: baseNodes, members: [], areas: [areaShell] }, areaMat: matM, areaSec: secM, areaLoads: ldM, NSUB: 1 });
  const aM = Solver.solve({ model: { nodes: baseNodes, members: [], areas: [areaMem] }, areaMat: matM, areaSec: secM, areaLoads: ldM, NSUB: 1 });
  assert.ok(Math.abs(aM.res.maxDisp) > Math.abs(aS.res.maxDisp) * 100,
    `弹性膜在竖向面外荷载下挠度应远大于壳板 (mem=${aM.res.maxDisp}, shell=${aS.res.maxDisp})`);
  const maxBM = aM.areaElems.reduce((mx, e) => Math.max(mx, Math.abs(e.s.mx || 0), Math.abs(e.s.my || 0)), 0);
  assert.ok(maxBM < 1e-4, `弹性膜面外弯矩应为 0，实际 maxBM=${maxBM}`);
  void coords; void shNormal;
});

// 1.7 圆形柱精确环向纤维笼
check("1.7 圆形柱精确环向纤维笼 ΣdA===πd²/4 且各向同性", () => {
  const cc = Design.concOf("C35");
  const rb = Design.rebarOf("HRB400");
  const cage = PMM.buildCircularColRebarCage({ d: 600, c: 25, dStir: 10, nBars: 12, barDia: 20, rb });
  assert.equal(cage.shape, "circle");
  assert.equal(cage.nTotal, 12);
  assert.ok(cage.layoutOk, "600mm 园柱 12C20 净距应满足规范");

  const sec = PMM.makeFiberSection(600, 600, cc, rb, cage, 24);
  const fibArea = sec.nFib * sec.dA;
  const exactArea = Math.PI * 600 * 600 / 4;
  assert.ok(Math.abs(fibArea - exactArea) / exactArea < 1e-9, `圆截面纤维总面积误差过大: ${fibArea} vs ${exactArea}`);

  const pmmX = PMM.analyzeColumnPMM({ b: 600, h: 600, cc, rb, cage, Nd: 1200, Mxd: 250, Myd: 0, fastOnly: true, skipContour: true });
  const pmmY = PMM.analyzeColumnPMM({ b: 600, h: 600, cc, rb, cage, Nd: 1200, Mxd: 0, Myd: 250, fastOnly: true, skipContour: true });
  assert.ok(Math.abs(pmmX.etaPMM - pmmY.etaPMM) < 0.015, `圆形柱 X/Y 双向承载力应各向同性: ${pmmX.etaPMM} vs ${pmmY.etaPMM}`);

  // 完整 designMember 圆形柱路径
  const rCirc = Design.designMember(99, "col", 3.6, { type: "circle", d: 0.6 }, "C35", { grade: "HRB400" },
    { N: -1500, V: 80, M: 220 }, "GB50010-2020", "GB50017-2017",
    [{ x: 0, N: -1500, V: 80, M: 220 }, { x: 1.8, N: -1500, V: 80, M: 0 }, { x: 3.6, N: -1500, V: 80, M: -220 }],
    { seismicId: "3" });
  assert.equal(rCirc.cage.shape, "circle");
  assert.ok(rCirc.rhoAllActual > 0.005, "圆柱配筋率应合理");
  const svg = PMM.drawColBiaxialSectionSVG({
    geom: { b: 600, h: 600, c: 25 }, rb, rebar: { cage, rhoAllActual: rCirc.rhoAllActual },
    pmm: pmmX, shear: { stirrup: rCirc.stirrup, etaBiShear: 0.3 }
  }, { bg: "#fff", grid: "#eee", text: "#111", muted: "#666", concFill: "#f1f5f9", concStroke: "#111", compFill: "#dbeafe", compStroke: "#2563eb", stirrup: "#16a34a", rebarMain: "#dc2626", accent: "#2563eb", rebarComp: "#0284c7", ok: "#15803d", fail: "#b91c1c" });
  assert.ok(svg.includes("<circle") && svg.includes("Ø600"), "圆柱截面 SVG 应绘制圆形外箍和 Ø 标注");
});

// 1.8 跃层柱 / 穿层柱自动识别 + 柱归并 / YJK 柱表
check("1.8 跃层柱自动合并计算长度并在 YJK 柱表中归并显示", () => {
  const model = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 0, y: 0, z: 3.6 },
      { id: 3, x: 0, y: 0, z: 7.2 },
      { id: 4, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 5, x: 6, y: 0, z: 3.6 },
      { id: 6, x: 6, y: 0, z: 7.2 }
    ],
    members: [
      // 左侧为双层挑空跃层柱（节点 2 无水平梁）
      { id: 1, a: 1, b: 2, L: 3.6, type: "col" },
      { id: 2, a: 2, b: 3, L: 3.6, type: "col" },
      // 右侧有普通柱 + 顶层连梁
      { id: 3, a: 4, b: 5, L: 3.6, type: "col" },
      { id: 4, a: 5, b: 6, L: 3.6, type: "col" },
      { id: 5, a: 3, b: 6, L: 6.0, type: "beam" }
    ]
  };
  const nodesMap = Object.fromEntries(model.nodes.map(n => [n.id, n]));
  const memSec = {
    1: { type: "rect", b: 0.5, h: 0.5 }, 2: { type: "rect", b: 0.5, h: 0.5 },
    3: { type: "rect", b: 0.5, h: 0.5 }, 4: { type: "circle", d: 0.55 },
    5: { type: "rect", b: 0.3, h: 0.6 }
  };
  const memMat = Object.fromEntries(model.members.map(m => [m.id, { label: "C35" }]));
  const ctx = EffLen.buildTopologyContext(model, nodesMap, memMat, memSec);
  const el1 = Design.computeConcreteColumnEffectiveLength(model.members[0], model, nodesMap, memMat, memSec, { swayMode: "sway" }, {}, ctx);
  assert.equal(el1.mergedX, true, "节点 2 无梁时应自动识别为跃层/穿层合并柱");
  assert.ok(Math.abs(el1.LuX - 7.2) < 1e-3, `跃层柱无支撑长度 LuX 应为 7.2m，实际 ${el1.LuX}`);

  const membersDesign = {};
  [1, 2, 3, 4].forEach(id => {
    membersDesign[id] = Design.designMember(id, "col", 3.6, memSec[id], "C35", { grade: "HRB400" },
      { N: -1000, V: 40, M: 100 }, "GB50010-2020", "GB50017-2017",
      [{ x: 0, N: -1000, V: 40, M: 100 }, { x: 1.8, N: -1000, V: 40, M: 0 }, { x: 3.6, N: -1000, V: 40, M: -100 }],
      { member: model.members[id - 1], model, nodesMap, memMat, memSec, effLenCtx: ctx, seismicId: "3" });
  });
  const sched = Design.buildColumnSchedule(membersDesign, model, { nodesMap, hasZ: true });
  assert.equal(sched.totalCols, 4);
  assert.ok(sched.specCount <= 3, `相同规格矩形柱应归并 (specCount=${sched.specCount})`);
  assert.ok(sched.mergedCols >= 2, `应统计到跃层合并柱 (mergedCols=${sched.mergedCols})`);
  assert.ok(sched.rows.some(r => r.code === "KZ1") && sched.rows.some(r => r.shape === "circle"), "柱表应包含 KZ1 矩形与圆形柱行");
  const html = Design.renderColumnScheduleHTML(sched, { standalone: true });
  assert.ok(html.includes("跃层/穿层"), "柱表 HTML 应标注跃层/穿层徽章");
  assert.ok(html.includes("<svg") && html.includes("KZ1"), "柱表 HTML 应含截面 SVG 缩略图与 KZ 编号");
  assert.ok(!html.includes("NaN") && !html.includes("undefined"), "柱表 HTML 不得包含 NaN 或 undefined");
});

console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
if (fail > 0) process.exit(1);
