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
  for (const detailMode of ["detail", "simple"]) {
    assertCleanHtml(`beam-${isLight}-${detailMode}`, calcbook.renderHtml(model.members[6], rBeam, { isLight, detailMode, combos }));
    assertCleanHtml(`col-${isLight}-${detailMode}`, calcbook.renderHtml(model.members[1], rCol, { isLight, detailMode, combos }));
    assertCleanHtml(`steel-${isLight}-${detailMode}`, calcbook.renderHtml(model.members[9], rSteel, { isLight, detailMode, combos }));
  }
}

// 检查 Markdown 兼容输出无 NaN/undefined
[6, 1, 9].forEach((mid) => {
  const md = design.mdCalcBook(model.members[mid], memSec[mid], memMat[mid].label, memRebar[mid], dRes.members[mid]);
  assert.ok(md.length > 200 && !/\bNaN\b|\bInfinity\b|\bundefined\b/.test(md), `mdCalcBook M${mid} invalid`);
});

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
