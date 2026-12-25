import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");

const solverMod = require(path.join(root, "solver.js"));
const solver = (solverMod && solverMod.solve) ? solverMod : globalThis.FrameSolver;
const lc = require(path.join(root, "load_cases.js"));
const pmm = require(path.join(root, "column_pmm.js"));
const steelTb = require(path.join(root, "steel_toolbox.js"));
const design = require(path.join(root, "design.js"));
const calcbook = require(path.join(root, "calcbook.js"));

globalThis.FrameLoadCases = lc;
globalThis.FrameColumnPMM = pmm;
globalThis.FrameSteelToolbox = steelTb;
globalThis.FrameDesign = design;
globalThis.FrameCalcBook = calcbook;

function assertCleanHtml(label, html) {
  assert.ok(typeof html === "string" && html.length > 500, `${label}: html too short`);
  assert.ok(html.includes("<svg") && html.includes("</svg>"), `${label}: missing SVG`);
  assert.ok(!/\bNaN\b|\bInfinity\b|\bundefined\b/.test(html), `${label}: contains invalid token (NaN/Infinity/undefined)`);
}

// ---------- 1. 工况组合生成与自重检查 ----------
{
  const combos55001 = lc.generateCombos(["D", "L", "Wx", "Ex"], "GB55001");
  assert.ok(combos55001.some((c) => c.category === "ULS" && c.factors.D === 1.3 && c.factors.L === 1.5), "GB55001 should include 1.3D+1.5L");
  assert.ok(combos55001.some((c) => c.category === "ULS" && c.factors.D === 1.0 && c.factors.Wx === -1.5), "Should include favorable 1.0D-1.5Wx");
  assert.ok(combos55001.some((c) => c.category === "ULS" && c.seismic && c.factors.Ex === 1.4), "Should include seismic 1.4Ex");
  assert.ok(combos55001.some((c) => c.category === "SLS-k" && c.factors.D === 1.0 && c.factors.L === 1.0), "Should include SLS-k 1.0D+1.0L");
  assert.ok(combos55001.some((c) => c.category === "SLS-q" && c.factors.D === 1.0 && c.factors.L === 0.5), "Should include SLS-q 1.0D+0.5L");

  const combos2012 = lc.generateCombos(["D", "L"], "GB50009-2012");
  assert.ok(combos2012.some((c) => c.category === "ULS" && c.factors.D === 1.2 && c.factors.L === 1.4), "GB50009-2012 should include 1.2D+1.4L");
}

// ---------- 2. 多工况线性叠加精确性校验（2跨2层框架：D + L + Wx + 偏心集中力） ----------
const model = {
  nodes: [
    { id: 0, x: 0,  y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
    { id: 1, x: 6,  y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
    { id: 2, x: 12, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
    { id: 3, x: 0,  y: 0, z: 4, bc: { ux: false, uz: false, ry: false } },
    { id: 4, x: 6,  y: 0, z: 4, bc: { ux: false, uz: false, ry: false } },
    { id: 5, x: 12, y: 0, z: 4, bc: { ux: false, uz: false, ry: false } },
    { id: 6, x: 0,  y: 0, z: 8, bc: { ux: false, uz: false, ry: false } },
    { id: 7, x: 6,  y: 0, z: 8, bc: { ux: false, uz: false, ry: false } },
    { id: 8, x: 12, y: 0, z: 8, bc: { ux: false, uz: false, ry: false } }
  ],
  members: [
    // 刻意全部设成 "user"，检验自动识别是否准确判出 6 根柱和 4 根梁
    { id: 0, a: 0, b: 3, type: "user" },
    { id: 1, a: 1, b: 4, type: "user" },
    { id: 2, a: 2, b: 5, type: "user" },
    { id: 3, a: 3, b: 6, type: "user" },
    { id: 4, a: 4, b: 7, type: "user" },
    { id: 5, a: 5, b: 8, type: "user" },
    { id: 6, a: 3, b: 4, type: "user" }, // 1层左梁
    { id: 7, a: 4, b: 5, type: "user" }, // 1层右梁
    { id: 8, a: 6, b: 7, type: "user" }, // 2层左梁
    { id: 9, a: 7, b: 8, type: "user" }  // 2层右梁
  ],
  areas: [],
  cuts: []
};
const memMat = {}, memSec = {}, memRebar = {};
model.members.forEach((m) => {
  const isCol = m.id < 6;
  memMat[m.id] = { label: "C30", E: 3.0e7, nu: 0.2 };
  memSec[m.id] = isCol ? { type: "rect", b: 0.45, h: 0.45 } : { type: "rect", b: 0.25, h: 0.55 };
  memRebar[m.id] = { grade: "HRB400", fyk: 400, fd: 360 };
});
// 放一根钢梁测试钢构件计算书
memMat[9] = { label: "Q345", E: 2.06e8, nu: 0.3 };
memSec[9] = { type: "I", h: 0.4, b: 0.2, tw: 0.008, tf: 0.012 };

const store = lc.createEmptyStore();
store.D.memLoads[6] = [{ type: "udl", q: -18 }, { type: "point", P: -65, a: 2.1 }]; // 偏心集中力 x=0.35L
store.D.memLoads[7] = [{ type: "udl", q: -18 }];
store.D.memLoads[8] = [{ type: "udl", q: -15 }];
store.D.memLoads[9] = [{ type: "udl", q: -14 }];
store.L.memLoads[6] = [{ type: "udl", q: -10 }];
store.L.memLoads[7] = [{ type: "udl", q: -10 }];
store.L.memLoads[8] = [{ type: "udl", q: -6 }];
store.L.memLoads[9] = [{ type: "udl", q: -6 }];
store.Wx.nodeLoads[3] = { fx: 18, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 };
store.Wx.nodeLoads[6] = { fx: 28, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 };

const baseCtx = {
  model, NSUB: 6, AMESH: 2,
  memStiff: {}, memMat, memSec, memDiv: {}, areaDiv: {},
  areaMat: {}, areaSec: {},
  memLoads: {}, nodeLoads: {}, areaLoads: {}
};

const solved = lc.solveAllCases(solver.solve, baseCtx, store, { autoSelfWeight: true });
assert.deepEqual(solved.activeIds, ["D", "L", "Wx"]);
const combos = lc.generateCombos(solved.activeIds, "GB55001");
const uCombo = combos.find((c) => c.factors.D === 1.3 && c.factors.L === 1.5 && c.factors.Wx > 0);
assert.ok(uCombo, "Expected combined D+L+Wx ULS combo");

// 对比线性叠加与直接单次求解的一致性
const combAna = lc.combineAnas(solved.caseAnas, uCombo.factors, solved.template);
const combDispOnly = lc.combineDisplacements(solved.caseAnas, uCombo.factors, solved.template);
assert.equal(combDispOnly.u.length, combAna.u.length, "combineDisplacements u length must match combineAnas");
for (let i = 0; i < combAna.u.length; i++) {
  assert.ok(Math.abs(combDispOnly.u[i] - combAna.u[i]) < 1e-12, `combineDisplacements u[${i}] mismatch`);
}
assert.ok(Math.abs(combDispOnly.res.roof - combAna.res.roof) < 1e-12, "combineDisplacements roof mismatch");
const swD = lc.applySelfWeightToBucket(store.D, model, memMat, memSec);
const directMem = {}, directNode = {};
model.members.forEach((m) => {
  const arr = [];
  (swD.memLoads[m.id] || []).forEach((ld) => {
    const c = JSON.parse(JSON.stringify(ld));
    if (c.type === "udl") c.q *= uCombo.factors.D;
    if (c.type === "point") c.P *= uCombo.factors.D;
    arr.push(c);
  });
  (store.L.memLoads[m.id] || []).forEach((ld) => {
    const c = JSON.parse(JSON.stringify(ld));
    if (c.type === "udl") c.q *= uCombo.factors.L;
    arr.push(c);
  });
  if (arr.length) directMem[m.id] = arr;
});
model.nodes.forEach((n) => {
  const dN = swD.nodeLoads[n.id] || {};
  const wN = store.Wx.nodeLoads[n.id] || {};
  directNode[n.id] = {
    fx: (dN.fx || 0) * uCombo.factors.D + (wN.fx || 0) * uCombo.factors.Wx,
    fz: (dN.fz || 0) * uCombo.factors.D + (wN.fz || 0) * uCombo.factors.Wx,
    my: (dN.my || 0) * uCombo.factors.D + (wN.my || 0) * uCombo.factors.Wx
  };
});
const directAna = solver.solve({ ...baseCtx, memLoads: directMem, nodeLoads: directNode });
for (let i = 0; i < directAna.u.length; i++) {
  assert.ok(Math.abs(combAna.u[i] - directAna.u[i]) < 1e-8, `Superposition u[${i}] mismatch: ${combAna.u[i]} vs ${directAna.u[i]}`);
}

// ---------- 3. 自动识别梁/柱/斜撑 + 手动覆盖 ----------
const nodesMap = Object.fromEntries(model.nodes.map((n) => [n.id, n]));
assert.equal(design.classifyMember(model.members[0], nodesMap).kind, "col");
assert.equal(design.classifyMember(model.members[6], nodesMap).kind, "beam");
assert.equal(design.classifyMember(model.members[6], nodesMap, "col").kind, "col");
assert.equal(design.classifyMember(model.members[6], nodesMap, "col").manual, true);
assert.equal(
  design.classifyMember({ id: 99, a: 0, b: 4 }, nodesMap).kind,
  "brace",
  "Diagonal member (33.7 deg) should auto-classify as brace"
);

// ---------- 4. 运行全楼多工况包络设计 ----------
const dRes = design.runDesign({
  model, memMat, memSec, memRebar,
  loadCaseStore: store, caseAnas: solved.caseAnas, combos,
  ana: combAna, codeConc: "GB50010-2020", codeSteel: "GB50017-2017",
  envId: "1", seismicId: "g3"
});

// 检查梁 M6（含 x=2.1m 偏心集中力）
const rBeam = dRes.members[6];
assert.equal(rBeam.kind, "beam");
assert.equal(rBeam.zones.length, 3);
assert.equal(rBeam.zones[0].rangeText, "[0, 0.25L]");
assert.equal(rBeam.zones[1].rangeText, "[0.25L, 0.75L]");
assert.equal(rBeam.zones[2].rangeText, "[0.75L, L]");
// 跨中正弯矩极值位置应被偏心集中力拉向 2.1m 附近（非死板 L/2=3.0m）
assert.ok(rBeam.zones[1].forces.bot.x < 2.6, `Mid-span max M+ should capture eccentric point load near 2.1m, got x=${rBeam.zones[1].forces.bot.x}`);
assert.ok(rBeam.zones[0].top.Md > 20, "Left support should have significant negative moment");
assert.ok(rBeam.zones[1].bot.Md > 40, "Mid-span should have significant positive moment");
assert.ok(rBeam.zones.every((z) => z.top.Mu >= z.top.Md && z.bot.Mu >= z.bot.Md && z.shear.Vu >= z.shear.Vd), "Auto-selected beam rebars must satisfy Mu>=Md & Vu>=Vd");

// 测试梁手动微调反算（故意调小跨中下筋为 2C12，验证超限且裂缝/挠度恶化；再调大到 5C25，验证富裕且裂缝/挠度改善）
const rBeamWeak = design.designMember(6, "user", model.members[6].L, memSec[6], "C30", memRebar[6], rBeam.ctrl,
  "GB50010-2020", "GB50017-2017", null, {
    member: model.members[6], nodesMap, profile: rBeam.profile,
    elasticDeflK_mm: rBeam.deflDetail.elasticDeflK, envId: "1",
    overrides: { zones: { M: { topN: 2, topD: 14, botN: 2, botD: 12, stirLegs: 2, stirD: 8, stirS: 200 } } }
  });
const rBeamStrong = design.designMember(6, "user", model.members[6].L, memSec[6], "C30", memRebar[6], rBeam.ctrl,
  "GB50010-2020", "GB50017-2017", null, {
    member: model.members[6], nodesMap, profile: rBeam.profile,
    elasticDeflK_mm: rBeam.deflDetail.elasticDeflK, envId: "1",
    overrides: { zones: { M: { topN: 3, topD: 18, botN: 5, botD: 25, stirLegs: 2, stirD: 10, stirS: 100 } } }
  });
assert.ok(rBeamWeak.zones[1].bot.etaM > rBeamStrong.zones[1].bot.etaM, "Smaller rebar must yield higher etaM");
assert.ok(rBeamWeak.zones[1].crackBot.wmax > rBeamStrong.zones[1].crackBot.wmax, "Smaller rebar must yield wider crack");
assert.ok(rBeamWeak.defl > rBeamStrong.defl, "Smaller mid-span rebar must yield larger deflection");

// 测试双筋矩形截面触发（小梁承受极大弯矩）
const rDouble = design.designMember(99, "beam", 6, { type: "rect", b: 0.25, h: 0.45 }, "C30", { grade: "HRB400" },
  { N: 0, V: 220, M: 380 }, "GB50010-2010", "GB50017-2017", [
    { N: 0, V: 220, M: -380 }, { N: 0, V: 40, M: 320 }, { N: 0, V: -220, M: -380 }
  ], { member: { id: 99, type: "beam" } });
assert.equal(rDouble.zones[0].top.isDouble, true, "Large negative moment on small section must trigger double reinforcement");
assert.ok(rDouble.zones[0].top.asCompReq > 0, "Double reinforcement must compute required compression steel As'");

// 检查柱 M1（底层中柱，接入 ColumnPMM）
const rCol = dRes.members[1];
assert.equal(rCol.kind, "col");
assert.equal(rCol.zones.length, 3);
assert.ok(rCol.cage && rCol.cage.asTotal > 0, "Column must have auto rebar cage");
assert.ok(rCol.zones.every((z) => z.pmm && isFinite(z.etaPMM)), "All 3 column zones must compute PMM");
assert.ok(rCol.zones[0].NmaxComp > 0, "Ground column must be in compression");

// 检查钢梁 M9
const rSteel = dRes.members[9];
assert.equal(rSteel.type, "steel");
assert.equal(rSteel.zones.length, 3);
assert.ok(rSteel.zones.every((z) => isFinite(z.ratio)), "Steel zones must compute valid stress ratio");

// 检查紧凑 profile 内存防爆机制：无全组合明细滞留，且梁/柱微调反算保持精确
for (const rr of [rBeam, rCol, rSteel]) {
  assert.equal(rr.profile._compact, true, `M${rr.mid} profile should be compacted`);
  assert.ok(rr.profile.stations.length >= 25, `M${rr.mid} compact profile should preserve full station envelopes`);
  for (const st of rr.profile.stations) {
    assert.equal(st.uls, undefined, `M${rr.mid} compact station must not retain raw uls array`);
    assert.equal(st.slsk, undefined, `M${rr.mid} compact station must not retain raw slsk array`);
    assert.equal(st.slsq, undefined, `M${rr.mid} compact station must not retain raw slsq array`);
    assert.equal(st.byCase, undefined, `M${rr.mid} compact station must not retain raw byCase map`);
  }
}
const rColTuned = design.designMember(1, "user", model.members[1].L, memSec[1], "C30", memRebar[1], rCol.ctrl,
  "GB50010-2020", "GB50017-2017", null, {
    member: model.members[1], nodesMap, profile: rCol.profile,
    envId: "1", seismicId: "g3",
    overrides: { colCage: { cornerDia: 25, sideDia: 25, nx: 4, ny: 4 } }
  });
assert.ok(Math.abs(rColTuned.zones[0].Nd - rCol.zones[0].Nd) < 1e-9, "Column redesign from compact profile must preserve exact Nd");
assert.ok(Math.abs(rColTuned.zones[0].Mx - rCol.zones[0].Mx) < 1e-9, "Column redesign from compact profile must preserve exact Mx");
assert.ok(rColTuned.worstZone.etaPMM < rCol.worstZone.etaPMM, "Upgraded column cage must lower etaPMM");

// ---------- 5. 计算书 HTML + SVG 渲染质量检查（亮/暗主题 + 详细/简明 + 梁/柱/钢） ----------
for (const isLight of [false, true]) {
  const beamDet = calcbook.renderHtml(model.members[6], rBeam, { isLight, detailMode: "detail", combos });
  const beamSim = calcbook.renderHtml(model.members[6], rBeam, { isLight, detailMode: "simple", combos });
  assertCleanHtml(`beam-${isLight}-detail`, beamDet);
  assertCleanHtml(`beam-${isLight}-simple`, beamSim);
  assert.equal((beamSim.match(/<svg /g) || []).length, 4, "Beam simple mode must include envelope + 3 section SVGs");
  assert.ok(!beamSim.includes('class="cb-step"') && !beamSim.includes('class="cb-sign-row"') && beamSim.includes('class="cb-meter"'),
    "Beam simple mode must use toolbox-level summary without formula steps or sign row");
  assert.ok(beamDet.length > beamSim.length + 3000, "Beam detail mode must be substantially longer than simple mode");

  const colDet = calcbook.renderHtml(model.members[1], rCol, { isLight, detailMode: "detail", combos });
  const colSim = calcbook.renderHtml(model.members[1], rCol, { isLight, detailMode: "simple", combos });
  assertCleanHtml(`col-${isLight}-detail`, colDet);
  assertCleanHtml(`col-${isLight}-simple`, colSim);
  assert.equal((colSim.match(/<svg /g) || []).length, 4, "Column simple mode must include envelope + 3 PMM SVGs");
  assert.ok(!colSim.includes('class="cb-step"') && !colSim.includes('class="cb-sign-row"') && colSim.includes('class="cb-meter"'),
    "Column simple mode must use toolbox-level summary without formula steps or sign row");
  assert.ok(colDet.length > colSim.length + 2500, "Column detail mode must be substantially longer than simple mode");

  const steelDet = calcbook.renderHtml(model.members[9], rSteel, { isLight, detailMode: "detail", combos });
  const steelSim = calcbook.renderHtml(model.members[9], rSteel, { isLight, detailMode: "simple", combos });
  assertCleanHtml(`steel-${isLight}-detail`, steelDet);
  assertCleanHtml(`steel-${isLight}-simple`, steelSim);
  assert.equal((steelSim.match(/<svg /g) || []).length, 3, "Steel simple mode must include envelope + elevation/meter + section SVGs");
  assert.ok(!steelSim.includes('class="cb-step"') && !steelSim.includes('class="cb-sign-row"') && steelSim.includes('class="cb-meter"'),
    "Steel simple mode must use toolbox-level summary without formula steps or sign row");
  assert.ok(steelDet.length > steelSim.length + 1000, "Steel detail mode must be longer than simple mode");
}

// 检查 Markdown 兼容输出无 NaN/undefined
[6, 1, 9].forEach((mid) => {
  const md = design.mdCalcBook(model.members[mid], memSec[mid], memMat[mid].label, memRebar[mid], dRes.members[mid]);
  assert.ok(md.length > 200 && !/\bNaN\b|\bInfinity\b|\bundefined\b/.test(md), `mdCalcBook M${mid} invalid`);
});

// ---------- 6. 楼板详细/简明计算书 + 手算公式闭环 + 实配微调反算 + 矢量简图验证 ----------
{
  const slabMeta = {
    label: "S1", yjkSlabId: "S1", ctrlStory: "1F",
    lx: 6.0, ly: 5.0, t: 0.12, mat: { label: "C30" },
    loadMode: "twoWay", loads: { D: -5.0, L: -2.0 },
    fixedEdges: { L: true, R: true, B: false, T: true }
  };
  const rSlab = design.designClassicSlab(slabMeta, { envId: "1", codeConc: "GB50010-2020" });
  assert.equal(rSlab.sections.length, 6, "Slab must produce 6 control sections (botX, botY, topL/R/B/T)");
  assert.ok(Math.abs(rSlab.loadDetail.qUls - (1.3 * 5.0 + 1.5 * 2.0)) < 1e-9, "qUls must equal 1.3D+1.5L=9.5 kN/m²");

  // 逐截面手算数值等价性校验（确保计算书中每一步公式与代入结果 100% 可手算复核）
  for (const sec of rSlab.sections) {
    const expAlphaS = (sec.Md * 1e6) / (sec.a1 * rSlab.cc.fc * 1000 * sec.h0 * sec.h0);
    assert.ok(Math.abs(sec.alphaS - expAlphaS) < 1e-9, `${sec.key}: alphaS hand check mismatch`);
    const expAsCalc = (sec.a1 * rSlab.cc.fc * 1000 * sec.x) / rSlab.rb.fy;
    assert.ok(Math.abs(sec.asCalc - expAsCalc) < 1e-6, `${sec.key}: As,calc hand check mismatch`);
    const expXReal = (rSlab.rb.fy * sec.asReal) / (sec.a1 * rSlab.cc.fc * 1000);
    assert.ok(Math.abs(sec.xReal - expXReal) < 1e-6, `${sec.key}: xReal hand check mismatch`);
    const expMu = sec.a1 * rSlab.cc.fc * 1000 * sec.xRealEff * (sec.h0 - 0.5 * sec.xRealEff) * 1e-6;
    assert.ok(Math.abs(sec.Mu - expMu) < 1e-9, `${sec.key}: Mu hand check mismatch`);
    assert.ok(sec.Mu + 1e-6 >= sec.Md, `${sec.key}: auto-selected slab bar must satisfy Mu >= Md`);
  }

  // 实配板筋微调反算验证（调弱 vs 调强）
  const rSlabWeak = design.designClassicSlab(slabMeta, {
    envId: "1", overrides: { bars: { botX: { dia: 6, gap: 200 }, botY: { dia: 6, gap: 200 } } }
  });
  const rSlabStrong = design.designClassicSlab(slabMeta, {
    envId: "1", overrides: { bars: { botX: { dia: 12, gap: 100 }, botY: { dia: 12, gap: 100 } } }
  });
  assert.ok(rSlabWeak.sections[1].etaM > rSlabStrong.sections[1].etaM, "Smaller slab bars must yield higher etaM");
  assert.ok(rSlabWeak.deflDetail.val > rSlabStrong.deflDetail.val, "Smaller slab bars must yield larger deflection");

  // 渲染亮/暗 × 详细/简明 4 组楼板计算书，核对双矢量简图、规范条款、代入公式及详简差异
  for (const isLight of [false, true]) {
    const htmlDet = calcbook.renderSlabHtml(slabMeta, rSlab, { isLight, detailMode: "detail" });
    const htmlSim = calcbook.renderSlabHtml(slabMeta, rSlab, { isLight, detailMode: "simple" });
    assertCleanHtml(`slab-classic-${isLight}-detail`, htmlDet);
    assertCleanHtml(`slab-classic-${isLight}-simple`, htmlSim);
    assert.equal((htmlDet.match(/<svg /g) || []).length, 2, "Slab detail calcbook must include 2 vector SVGs (plan + section)");
    assert.equal((htmlSim.match(/<svg /g) || []).length, 2, "Slab simple calcbook must include 2 vector SVGs");
    assert.ok(htmlDet.includes("GB 55001-2021") && htmlDet.includes("GB 50010 §6.2.10") &&
      htmlDet.includes("GB 50010 §7.1.2") && htmlDet.includes("GB 50010 §7.2.2") &&
      htmlDet.includes("αs = Md·10⁶") && htmlDet.includes("x实 = fy·As,real"),
      "Slab detail calcbook must include norm clauses, formulas and substitutions");
    assert.ok(!htmlSim.includes("三、六控制截面正截面受弯配筋与承载力反算") && !htmlSim.includes('class="cb-step"') &&
      !htmlSim.includes('class="cb-sign-row"') && htmlSim.includes('class="cb-meter"') && htmlDet.length > htmlSim.length + 3000,
      "Slab simple mode must be concise (no eqSteps/sign row) while detail mode includes full 6-section derivations");
  }

  // 弹性壳板（femShell）计算书同样支持（含 Wood-Armer 折算与冲切验算）
  const rShellSlab = design.designSlab(
    { id: 88, nodes: [1, 2, 3, 4] },
    [{ aid: 88, cx: 2, cy: 2, s: { mx: 9.2, my: 7.6, mxy: 1.8, vx: 32, vy: 28 } }],
    { t: 0.14 }, { label: "C30" }, { grade: "HRB400" },
    { envId: "1", nodesMap: { 1: { x: 0, y: 0, z: 3.6 }, 2: { x: 6, y: 0, z: 3.6 }, 3: { x: 6, y: 5, z: 3.6 }, 4: { x: 0, y: 5, z: 3.6 } } }
  );
  const htmlShellDet = calcbook.renderHtml({ label: "S88", areaId: 88 }, rShellSlab, { isLight: true, detailMode: "detail" });
  const htmlShellSim = calcbook.renderHtml({ label: "S88", areaId: 88 }, rShellSlab, { isLight: true, detailMode: "simple" });
  assertCleanHtml("slab-shell-detail", htmlShellDet);
  assertCleanHtml("slab-shell-simple", htmlShellSim);
  assert.equal((htmlShellSim.match(/<svg /g) || []).length, 2, "Shell slab simple calcbook must include 2 vector SVGs");
  assert.ok(!htmlShellSim.includes('class="cb-step"') && htmlShellSim.includes('class="cb-meter"'), "Shell slab simple calcbook must be concise");
  assert.ok(htmlShellDet.includes("Wood-Armer") && htmlShellDet.includes("GB 50010 §6.5.1"), "Shell slab calcbook must include Wood-Armer and punching shear check");

  const mdSlab = design.mdSlabCalcBook(slabMeta, rSlab);
  assert.ok(mdSlab.length > 200 && !/\bNaN\b|\bInfinity\b|\bundefined\b/.test(mdSlab), "mdSlabCalcBook invalid");
}

// 验证零分配 Float64Array 流式采样路径与传统 sampleMemberCombinations + applySeismicAdjustmentsToProfile 完全数值等价
{
  const profilesRef = {};
  model.members.forEach((m) => {
    if (m.L > 0) profilesRef[m.id] = lc.sampleMemberCombinations(solved.caseAnas, combos, m.id, m.L, m.id === 6 ? [2.1] : [], 24);
  });
  const dRef = design.runDesign({
    model, memMat, memSec, memRebar,
    loadCaseStore: store, caseAnas: solved.caseAnas, combos,
    profiles: profilesRef,
    ana: combAna, codeConc: "GB50010-2020", codeSteel: "GB50017-2017",
    envId: "1", seismicId: "2", enableSeismicAdj: true, beamNegFactor: 0.85
  });
  const dFast = design.runDesign({
    model, memMat, memSec, memRebar,
    loadCaseStore: store, caseAnas: solved.caseAnas, combos,
    ana: combAna, codeConc: "GB50010-2020", codeSteel: "GB50017-2017",
    envId: "1", seismicId: "2", enableSeismicAdj: true, beamNegFactor: 0.85
  });
  model.members.forEach((m) => {
    const a = dRef.members[m.id], b = dFast.members[m.id];
    assert.equal(b.kind, a.kind, `M${m.id} kind parity`);
    assert.equal(b.ok, a.ok, `M${m.id} ok parity`);
    assert.equal(b.zones.length, a.zones.length, `M${m.id} zones count parity`);
    for (let zi = 0; zi < a.zones.length; zi++) {
      if (a.type === "steel") {
        assert.ok(Math.abs(b.zones[zi].ratio - a.zones[zi].ratio) < 1e-10, `M${m.id} steel z${zi} ratio parity`);
      } else if (a.kind === "col" || a.kind === "brace") {
        assert.ok(Math.abs(b.zones[zi].Nd - a.zones[zi].Nd) < 1e-10, `M${m.id} col z${zi} Nd parity`);
        assert.ok(Math.abs(b.zones[zi].Mx - a.zones[zi].Mx) < 1e-10, `M${m.id} col z${zi} Mx parity`);
        assert.ok(Math.abs(b.zones[zi].etaPMM - a.zones[zi].etaPMM) < 1e-10, `M${m.id} col z${zi} etaPMM parity`);
      } else {
        assert.ok(Math.abs(b.zones[zi].top.Md - a.zones[zi].top.Md) < 1e-10, `M${m.id} beam z${zi} top.Md parity`);
        assert.ok(Math.abs(b.zones[zi].bot.Md - a.zones[zi].bot.Md) < 1e-10, `M${m.id} beam z${zi} bot.Md parity`);
        assert.ok(Math.abs(b.zones[zi].shear.Vd - a.zones[zi].shear.Vd) < 1e-10, `M${m.id} beam z${zi} shear.Vd parity`);
        assert.equal(b.zones[zi].top.bar.text, a.zones[zi].top.bar.text, `M${m.id} beam z${zi} top bar parity`);
        assert.equal(b.zones[zi].bot.bar.text, a.zones[zi].bot.bar.text, `M${m.id} beam z${zi} bot bar parity`);
      }
    }
  });
}

// ---------- 6. 双筋矩形截面自洽收敛 + 抗震等级对应最大配筋率 + 2.5% 双控验算 ----------
{
  const overallMod = require(path.join(root, "overall_report.js"));
  // 总信息第 1 页（结构总体信息）与第 7 页（设计信息）均包含抗震等级（框架）且汇总条显示抗震等级
  const tab1 = overallMod.PARAM_TABS.find((t) => t.id === "general");
  const tab7 = overallMod.PARAM_TABS.find((t) => t.id === "design");
  assert.ok(tab1 && tab1.fields.some((f) => f.key === "frameSeismicGrade"), "总信息第1页应包含抗震等级（框架）");
  assert.ok(tab7 && tab7.fields.some((f) => f.key === "frameSeismicGrade"), "总信息第7页应包含框架抗震等级");
  assert.ok(overallMod.summaryText({ frameSeismicGrade: "g2" }).includes("二级抗震"), "总信息摘要应显示抗震等级");

  // 复现真实高弯矩大梁 b=400, h=900, c=20, C30, HRB400, Md=1970.48 kN·m（双筋截面）
  const s3Big = [{ N: 0, V: 1060.4, M: -1970.48 }, { N: 0, V: 0, M: 300 }, { N: 0, V: -1060.4, M: -1970.48 }];
  const rNone = design.designMember(801, "beam", 6, { type: "rect", b: 0.4, h: 0.9 }, "C30", { grade: "HRB400" },
    { N: 0, V: 1060.4, M: -1970.48 }, "GB50010-2010", "GB50017-2017", s3Big,
    { member: { id: 801, type: "beam" }, envId: "1", seismicId: "none", slsControlRebar: false });
  const zNone = rNone.zones[0];
  assert.equal(zNone.top.isDouble, true, "High moment beam must trigger double reinforcement");
  assert.equal(zNone.top.capOk, true, "Auto-selected doubly-reinforced beam must satisfy Mu >= Md (no false capacity failure)");
  assert.ok(zNone.top.Mu >= zNone.top.Md && zNone.top.etaM <= 1.0 + 1e-6, `Expected Mu>=Md, got Mu=${zNone.top.Mu}, Md=${zNone.top.Md}`);
  assert.equal(zNone.top.xiLimOk, true, "Auto-selected doubly-reinforced beam must satisfy xRaw <= xiLim*h0");
  assert.ok(zNone.top.rhoEffReal > 0.025, `Expected rhoEff > 2.5%, got ${(zNone.top.rhoEffReal * 100).toFixed(2)}%`);
  assert.equal(zNone.top.rhoMax25Ok, false, "rhoEff > 2.5% must fail the 2.5% max rebar ratio check");
  assert.equal(zNone.top.ok, false, "Section exceeding 2.5% max rebar ratio must fail overall ok");
  assert.equal(rNone.bendCapOk, true, "Beam flexural capacity flag bendCapOk must remain true");

  // 二/三级抗震梁端：ξlim = 0.35，底顶比 ≥ 0.30；跨中仍取 ξb
  const rG3 = design.designMember(802, "beam", 6, { type: "rect", b: 0.4, h: 0.9 }, "C30", { grade: "HRB400" },
    { N: 0, V: 1060.4, M: -1970.48 }, "GB50010-2010", "GB50017-2017", s3Big,
    { member: { id: 802, type: "beam" }, envId: "1", seismicId: "g3", slsControlRebar: false });
  assert.equal(rG3.zones[0].top.xiLim, 0.35, "g3 beam end must use xiLim=0.35");
  assert.ok(rG3.zones[1].bot.xiLim > 0.50, "g3 mid-span must still use xiB");
  assert.equal(rG3.zones[0].top.capOk, true);
  assert.equal(rG3.zones[0].top.xiLimOk, true);
  assert.equal(rG3.zones[0].top.rhoMax25Ok, true);
  assert.ok(rG3.zones[0].botTopRatio >= 0.30 - 1e-6 && rG3.zones[0].botTopOk, "g3 beam end bot/top >= 0.30");

  // 一级抗震梁端：ξlim = 0.25，底顶比 ≥ 0.50
  const rG1 = design.designMember(803, "beam", 6, { type: "rect", b: 0.4, h: 0.9 }, "C30", { grade: "HRB400" },
    { N: 0, V: 1060.4, M: -1970.48 }, "GB50010-2010", "GB50017-2017", s3Big,
    { member: { id: 803, type: "beam" }, envId: "1", seismicId: "g1", slsControlRebar: false });
  assert.equal(rG1.zones[0].top.xiLim, 0.25, "g1 beam end must use xiLim=0.25");
  assert.equal(rG1.zones[0].top.capOk, true);
  assert.equal(rG1.zones[0].top.xiLimOk, true);
  assert.equal(rG1.zones[0].top.rhoMax25Ok, true);
  assert.ok(rG1.zones[0].botTopRatio >= 0.50 - 1e-6 && rG1.zones[0].botTopOk, "g1 beam end bot/top >= 0.50");

  // 手动调小一级抗震梁端受压底筋 => 必须准确检出受压区超限与底顶比不足
  const rG1Bad = design.designMember(804, "beam", 6, { type: "rect", b: 0.4, h: 0.9 }, "C30", { grade: "HRB400" },
    { N: 0, V: 1060.4, M: -1970.48 }, "GB50010-2010", "GB50017-2017", s3Big,
    {
      member: { id: 804, type: "beam" }, envId: "1", seismicId: "g1", slsControlRebar: false,
      overrides: { zones: { L: { topN: 16, topD: 25, botN: 2, botD: 16, stirLegs: 4, stirD: 12, stirS: 100 } } }
    });
  assert.equal(rG1Bad.zones[0].top.xiLimOk, false, "Undersized compression steel under g1 must fail xiLimOk");
  assert.equal(rG1Bad.zones[0].botTopOk, false, "Undersized bottom steel under g1 must fail botTopOk");

  // 对称加大受压筋（xRaw = 0 < 2as'）必须按 GB 50010 §6.2.10-4 取 Mu = fy·As·(h0 - as')，不可被单筋承载力错误截断；
  // 且超 3 排上限排布必须始终外排优先排满（r0>=r1>=r2，如 6/5/5 而非 5/5/6），最紧排净距与判定一致；
  // 且微调底筋时，自动选出的箍筋直径已同步，顶筋排布与 h0 绝不发生跳变！
  const rSym16 = design.designMember(805, "beam", 6, { type: "rect", b: 0.4, h: 0.9 }, "C30", { grade: "HRB400" },
    { N: 0, V: 1207.3, M: -1979.17 }, "GB50010-2010", "GB50017-2017",
    [{ N: 0, V: 1207.3, M: -1979.17 }, { N: 0, V: 0, M: 300 }, { N: 0, V: -1207.3, M: -1979.17 }],
    {
      member: { id: 805, type: "beam" }, envId: "1", seismicId: "g3", slsControlRebar: false,
      overrides: { zones: { L: { topN: 16, topD: 25, botN: 16, botD: 25, stirLegs: 4, stirD: 12, stirS: 100 } } }
    });
  const zSym = rSym16.zones[0];
  assert.deepEqual(zSym.top.bar.rows, [6, 5, 5], "Over-3-row top bars must fill outer rows first (6/5/5, never 5/5/6)");
  assert.ok(zSym.top.bar.sn < zSym.top.bar.snMin && !zSym.top.bar.spacingOk, "Tightest row spacing must be consistent with spacingOk=false");
  assert.equal(zSym.top.shallowCompMode, true, "Symmetrical 16C25/16C25 must enter GB 50010 §6.2.10-4 shallow compression branch");
  assert.equal(zSym.top.xReal, 0, "Symmetrical As=As' must report xReal=0");
  assert.equal(zSym.top.capOk, true, "Symmetrical 16C25/16C25 Mu = fy*As*(h0-as') must satisfy Md=1979.17 kN·m");
  assert.ok(zSym.top.Mu > 2000, `Expected Mu > 2000 kN·m via GB 50010 §6.2.10-4, got ${zSym.top.Mu}`);

  // 仅微调自动设计梁的底筋为 16C25：顶筋排布与净距不得因箍筋直径跳变而改变，且抗弯承载力 Mu 应随受压筋增大而提升
  const zG3Auto = rG3.zones[0];
  const rG3TuneBot = design.designMember(806, "beam", 6, { type: "rect", b: 0.4, h: 0.9 }, "C30", { grade: "HRB400" },
    { N: 0, V: 1060.4, M: -1970.48 }, "GB50010-2010", "GB50017-2017", s3Big,
    {
      member: { id: 806, type: "beam" }, envId: "1", seismicId: "g3", slsControlRebar: false,
      overrides: {
        zones: {
          L: {
            topN: zG3Auto.top.bar.n, topD: zG3Auto.top.bar.d,
            botN: 16, botD: 25,
            stirLegs: zG3Auto.shear.stir.legs, stirD: zG3Auto.shear.stir.d, stirS: zG3Auto.shear.stir.s
          }
        }
      }
    });
  assert.equal(rG3TuneBot.zones[0].top.bar.text, zG3Auto.top.bar.text, "Tuning only bottom bars must never mutate top bar row layout");
  assert.ok(Math.abs(rG3TuneBot.zones[0].top.h0 - zG3Auto.top.h0) < 1e-6, "Tuning only bottom bars must keep top h0 unchanged");
  assert.ok(rG3TuneBot.zones[0].top.Mu >= zG3Auto.top.Mu - 1e-6, "Increasing bottom compression bars must not reduce Mu");

  // 验证计算书 HTML（详细/简明）正确输出抗震等级下拉、抗震最大配筋率及 2.5% 验算
  const detHtml = calcbook.renderHtml({ id: 801, a: 1, b: 2 }, rNone, { isLight: false, detailMode: "detail" });
  const simHtml = calcbook.renderHtml({ id: 803, a: 1, b: 2 }, rG1, { isLight: true, detailMode: "simple" });
  const symHtml = calcbook.renderHtml({ id: 805, a: 1, b: 2 }, rSym16, { isLight: false, detailMode: "detail" });
  assertCleanHtml("double-rebar-detail", detHtml);
  assertCleanHtml("double-rebar-g1-simple", simHtml);
  assertCleanHtml("sym-16c25-detail", symHtml);
  assert.ok(detHtml.includes('data-cb-act="seismic"'), "Beam calcbook toolbar must include seismic grade selector");
  assert.ok(detHtml.includes("承载力满足") && detHtml.includes("ρmax,抗震") && detHtml.includes("2.50%"), "Detail calcbook must show capacity pass, seismic max rho, and 2.5% check");
  assert.ok(simHtml.includes("一级抗震") && simHtml.includes("ρmax,抗震") && simHtml.includes("2.50%"), "Simple calcbook must show seismic grade, seismic max rho, and 2.5% check");
  assert.ok(symHtml.includes("GB 50010 §6.2.10-4") && symHtml.includes("6/5/5"), "Symmetrical detail calcbook must cite GB 50010 §6.2.10-4 and show outer-first 6/5/5");
}

console.log("✔ verify_calcbook.mjs ALL PASSED:", {
  activeCases: solved.activeIds,
  comboCount: combos.length,
  beamZones: rBeam.zones.map((z) => ({
    zone: z.name, xBot: +z.forces.bot.x.toFixed(2), MdTop: +z.top.Md.toFixed(1), MdBot: +z.bot.Md.toFixed(1),
    topBar: z.top.bar.text, botBar: z.bot.bar.text, stir: z.shear.stir.text, wmax: +z.crack.wmax.toFixed(3)
  })),
  colCage: rCol.cage.text,
  colWorstEtaPMM: +rCol.worstZone.etaPMM.toFixed(3),
  steelEta: rSteel.yjkEta
});
