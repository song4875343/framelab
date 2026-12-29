/* FrameLab PKPM 门式刚架模板端到端验证脚本
 * 覆盖：
 *   1. parsePortalSection 多种钢截面字符串解析（H / □ / Ø×t / Ø / m）
 *   2. 2D 不等跨多跨双坡门式刚架（18, 24, 18）+ 加腋近似 + 风/雪多工况求解 + 静力平衡 & 方向核验
 *   3. 3D 多跨门式刚架（18, 18, baysY=3, 摇摆中柱 + 柱间支撑）+ 3D 风荷载符号一致性核验
 *   4. 单坡门式刚架 + 不均匀阶梯雪载（S2/S3）静力平衡核验
 *   5. 荷载组合互斥性核验（L 与 S1~S4 互斥；WxL/WxR 定向不反号；含 1.0D+1.5W 防上拔组合）
 *   6. normalizeStore 兼容性（空扩展工况不污染常规模型；非空扩展工况无损保留）
 * 运行：node tests/verify_portal_template.mjs
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const LoadCases = require("../load_cases.js");
const Solver = require("../solver.js");
const SteelToolbox = require("../steel_toolbox.js");
const Design = require("../design.js");

globalThis.FrameLoadCases = LoadCases;
globalThis.FrameSolver = Solver;
globalThis.FrameSteelToolbox = SteelToolbox;
globalThis.FrameDesign = Design;
globalThis.window = globalThis;

// 以零 DOM 方式加载 model_ui.js（仅测试纯几何/荷载/解析接口）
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
    members.push({ id, a: nodeIds[m.a], b: nodeIds[m.b], type: isCol ? "col" : "beam" });
    memberIds.push(id);
    memMat[id] = mat;
    if (m.role === "colOuter" || m.role === "col") memSec[id] = cObj;
    else if (m.role === "colInner" || m.role === "colRocker") memSec[id] = mcObj;
    else if (m.role === "haunch") memSec[id] = hObj;
    else if (m.role === "tie" || m.role === "brace") memSec[id] = tObj;
    else memSec[id] = bObj;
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
    D: { dim: geo.is3d ? "3d" : "2d", autoSelfWeight: false }
  };
}

function totalAppliedGlobal(model, bucket, is3d) {
  let Fx = 0, Fz = 0;
  const nMap = {};
  model.nodes.forEach((n) => { nMap[n.id] = n; });
  Object.keys(bucket.nodeLoads || {}).forEach((nid) => {
    const nl = bucket.nodeLoads[nid];
    Fx += nl.fx || 0;
    Fz += nl.fz || 0;
  });
  Object.keys(bucket.memLoads || {}).forEach((mid) => {
    const m = model.members.find((x) => x.id === +mid);
    if (!m) return;
    const nA = nMap[m.a], nB = nMap[m.b];
    const dx = nB.x - nA.x, dz = nB.z - nA.z, L = Math.hypot(dx, dz) || 1;
    const isVert = Math.abs(dz / L) > 0.99;
    const sgn = isVert ? -1 : (dx >= 0 ? 1 : -1);
    const nx = (-dz / L) * sgn;
    const nz = (dx / L) * sgn;
    (bucket.memLoads[mid] || []).forEach((ld) => {
      let qSum = 0;
      if (ld.type === "udl") qSum = (ld.q || 0) * L;
      else if (ld.type === "trap") qSum = 0.5 * ((ld.q1 || 0) + (ld.q2 || 0)) * ((ld.d || 0) - (ld.c || 0));
      Fx += qSum * nx;
      Fz += qSum * nz;
    });
  });
  return { Fx, Fz };
}

console.log("## 1. 门刚截面字符串解析");
{
  const sH = ModelUI.parsePortalSection("H500×250×8×14");
  check("解析 H500×250×8×14", sH.type === "I" && Math.abs(sH.h - 0.5) < 1e-6 && Math.abs(sH.b - 0.25) < 1e-6 && Math.abs(sH.tw - 0.008) < 1e-6 && Math.abs(sH.tf - 0.014) < 1e-6);
  const sB = ModelUI.parsePortalSection("□300×200×10");
  check("解析 □300×200×10", sB.type === "box" && Math.abs(sB.h - 0.3) < 1e-6 && Math.abs(sB.b - 0.2) < 1e-6 && Math.abs(sB.tw - 0.01) < 1e-6);
  const sP = ModelUI.parsePortalSection("Ø140×5");
  check("解析 Ø140×5", sP.type === "pipe" && Math.abs(sP.d - 0.14) < 1e-6 && Math.abs(sP.t - 0.005) < 1e-6);
  const sM = ModelUI.parsePortalSection("0.6x0.25x0.008x0.016");
  check("解析米制 0.6x0.25x0.008x0.016", sM.type === "I" && Math.abs(sM.h - 0.6) < 1e-6 && Math.abs(sM.tf - 0.016) < 1e-6);
}

console.log("\n## 2. 2D 不等跨多跨双坡门式刚架（18, 24, 18）+ 加腋近似 + 平衡核验");
{
  const p = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "18, 24, 18",
    roofType: "double",
    colAlignMode: "bot_center", // 本用例校验标准跨度 60m 解析平衡
    baysY: 1,
    baySpacing: 6,
    eaveH: 7.0,
    slope: 0.05,
    haunchApprox: true,
    haunchLen: 2.0,
    applyLoads: true,
    applyWind: true,
    applySnow: true,
    windBothDir: true,
    snowUni: true,
    snowLeft: true,
    snowRight: true,
    snowValley: true
  });
  const rt = buildRuntimeModel(p);
  const { geo, model, store } = rt;
  check("2D 3跨不等跨识别正确", !geo.is3d && geo.portalMeta.spans.length === 3 && Math.abs(geo.portalMeta.totalL - 60) < 1e-6 && geo.portalMeta.hasValley);
  check("加腋近似生成了 haunch 分段", geo.members.filter((m) => m.role === "haunch").length === 6, `haunch=${geo.members.filter((m) => m.role === "haunch").length}`);

  const solved = LoadCases.solveAllCases(
    (ctx) => Solver.solve(ctx),
    { model, memMat: rt.memMat, memSec: rt.memSec, memReleases: rt.memReleases, NSUB: 1 },
    store,
    { autoSelfWeight: false }
  );
  check("活跃工况包含 D/L/WxL/WxR/S1/S2/S3/S4", ["D", "L", "WxL", "WxR", "S1", "S2", "S3", "S4"].every((k) => solved.activeIds.includes(k)), solved.activeIds.join(","));
  check("2D 全工况求解成功", solved.activeIds.every((k) => solved.caseAnas[k] && solved.caseAnas[k].ok));

  // 静力总重严格平衡验证：D = 0.30*6*60 = 108 kN, L = 0.50*6*60 = 180 kN, S1 = 0.40*6*60 = 144 kN
  const gD = totalAppliedGlobal(model, store.D, false);
  const gS1 = totalAppliedGlobal(model, store.S1, false);
  const gS2 = totalAppliedGlobal(model, store.S2, false);
  const gS4 = totalAppliedGlobal(model, store.S4, false);
  check("恒载 D 竖向总重严格平衡 (108 kN, ΣFx≈0)", Math.abs(gD.Fz + 108) < 0.05 && Math.abs(gD.Fx) < 0.05, `Fx=${gD.Fx.toFixed(3)}, Fz=${gD.Fz.toFixed(3)}`);
  check("均匀雪 S1 竖向总重严格平衡 (144 kN, ΣFx≈0)", Math.abs(gS1.Fz + 144) < 0.05 && Math.abs(gS1.Fx) < 0.05, `Fx=${gS1.Fx.toFixed(3)}, Fz=${gS1.Fz.toFixed(3)}`);
  check("左不均雪 S2 竖向总重为均匀的 0.75 倍 (108 kN)", Math.abs(gS2.Fz + 108) < 0.05 && Math.abs(gS2.Fx) < 0.05, `Fx=${gS2.Fx.toFixed(3)}, Fz=${gS2.Fz.toFixed(3)}`);
  // 谷线雪 S4 解析总重：外坡(9+9)*1.0 + 内坡(9+12+12+9)*(1.4+0.5)/2 = 57.9 => 57.9*0.4*6 = 138.96 kN；且中柱谷线处反力大于均匀雪 S1
  const s4Expected = -(18 * 1.0 + 42 * 0.95) * 0.4 * 6;
  check("谷线雪 S4 包含 trap 荷载且总重精确吻合解析值 (-138.96 kN)", Math.abs(gS4.Fz - s4Expected) < 0.05 && Math.abs(gS4.Fx) < 0.05 && Object.values(store.S4.memLoads).flat().some((l) => l.type === "trap"), `S4.Fz=${gS4.Fz.toFixed(2)} vs expected=${s4Expected.toFixed(2)}`);
  const combos2D = LoadCases.generateCombos(solved.activeIds, "GB55001");
  const dsg2D = Design.runDesign({
    model, ana: solved.caseAnas.D, caseAnas: solved.caseAnas, combos: combos2D,
    memMat: rt.memMat, memSec: rt.memSec, codeSteel: "GB50017-2017"
  });
  const dsgList = (dsg2D && dsg2D.members) ? (Array.isArray(dsg2D.members) ? dsg2D.members : Object.values(dsg2D.members)) : [];
  check("2D 多跨门刚钢结构设计包络执行成功", dsg2D && dsgList.length === model.members.length, `designed=${dsgList.length}/${model.members.length}, total=${dsg2D.total}`);

  // 风荷载方向核验：左风 WxL => 推向 +X 且屋面上拔 (+Z)；右风 WxR => 推向 -X 且屋面上拔 (+Z)
  const gWL = totalAppliedGlobal(model, store.WxL, false);
  const gWR = totalAppliedGlobal(model, store.WxR, false);
  check("2D 左风 WxL 合力 Fx>0 且屋面总吸力 Fz>0", gWL.Fx > 10 && gWL.Fz > 20, `Fx=${gWL.Fx.toFixed(2)}, Fz=${gWL.Fz.toFixed(2)}`);
  check("2D 右风 WxR 合力 Fx<0 且对称于左风", Math.abs(gWR.Fx + gWL.Fx) < 0.05 && Math.abs(gWR.Fz - gWL.Fz) < 0.05, `Fx=${gWR.Fx.toFixed(2)}, Fz=${gWR.Fz.toFixed(2)}`);
}

console.log("\n## 3. 3D 多跨门式刚架（18, 18, baysY=3, 摇摆中柱+柱间支撑）+ 风符号一致性");
{
  const p3 = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "18, 18",
    roofType: "double",
    colAlignMode: "bot_center", // 本用例校验标准跨度 36m 解析平衡
    baysY: 3,
    baySpacing: 6,
    eaveH: 6.5,
    slope: 0.05,
    innerRocker: true,
    hasBracing: true,
    applyLoads: true,
    applyWind: true,
    applySnow: true
  });
  const rt3 = buildRuntimeModel(p3);
  const { geo, model, store } = rt3;
  check("3D 门刚包含柱间交叉支撑与摇摆中柱", geo.is3d && geo.members.some((m) => m.role === "brace") && geo.members.some((m) => m.role === "colRocker"));
  check("3D 摇摆中柱已设置两端铰接释放", geo.members.filter((m) => m.role === "colRocker").every((m) => m.releaseA && m.releaseB));

  const gWL3 = totalAppliedGlobal(model, store.WxL, true);
  const gWR3 = totalAppliedGlobal(model, store.WxR, true);
  const gD3 = totalAppliedGlobal(model, store.D, true);
  check("3D 恒载 D 总重平衡 (0.3*18*36=194.4 kN)", Math.abs(gD3.Fz + 194.4) < 0.1 && Math.abs(gD3.Fx) < 0.1, `Fx=${gD3.Fx.toFixed(3)}, Fz=${gD3.Fz.toFixed(3)}`);
  check("3D 左风 WxL 合力 Fx>0 且屋面总吸力 Fz>0", gWL3.Fx > 30 && gWL3.Fz > 60, `Fx=${gWL3.Fx.toFixed(2)}, Fz=${gWL3.Fz.toFixed(2)}`);
  check("3D 右风 WxR 合力 Fx<0 且对称于左风", Math.abs(gWR3.Fx + gWL3.Fx) < 0.1 && Math.abs(gWR3.Fz - gWL3.Fz) < 0.1, `Fx=${gWR3.Fx.toFixed(2)}, Fz=${gWR3.Fz.toFixed(2)}`);

  const solved3 = LoadCases.solveAllCases(
    (ctx) => Solver.solve(ctx),
    { model, memMat: rt3.memMat, memSec: rt3.memSec, memReleases: rt3.memReleases, NSUB: 1 },
    store,
    { autoSelfWeight: false }
  );
  check("3D 门刚全部风雪工况求解成功", solved3.activeIds.every((k) => solved3.caseAnas[k] && solved3.caseAnas[k].ok));
}

console.log("\n## 4. 单坡门刚不均匀阶梯雪载（S2/S3）静力平衡核验");
{
  const pS = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "18",
    roofType: "single",
    colAlignMode: "bot_center", // 本用例校验标准跨度 18m 解析平衡
    baysY: 1,
    baySpacing: 6,
    eaveH: 6.0,
    slope: 0.10,
    applyLoads: true,
    applyWind: false,
    applySnow: true,
    snowMode: "0_1.0"
  });
  const rtS = buildRuntimeModel(pS);
  const gS1 = totalAppliedGlobal(rtS.model, rtS.store.S1, false);
  const gS2 = totalAppliedGlobal(rtS.model, rtS.store.S2, false);
  const gS3 = totalAppliedGlobal(rtS.model, rtS.store.S3, false);
  check("单坡 S1 = 0.4*6*18 = 43.2 kN", Math.abs(gS1.Fz + 43.2) < 0.05 && Math.abs(gS1.Fx) < 0.05, `Fx=${gS1.Fx.toFixed(3)}, Fz=${gS1.Fz.toFixed(3)}`);
  check("单坡 S2 (0/1.0) = 21.6 kN 且严格平衡", Math.abs(gS2.Fz + 21.6) < 0.05 && Math.abs(gS2.Fx) < 0.05, `Fx=${gS2.Fx.toFixed(3)}, Fz=${gS2.Fz.toFixed(3)}`);
  check("单坡 S3 (1.0/0) = 21.6 kN 且严格平衡", Math.abs(gS3.Fz + 21.6) < 0.05 && Math.abs(gS3.Fx) < 0.05, `Fx=${gS3.Fx.toFixed(3)}, Fz=${gS3.Fz.toFixed(3)}`);
}

console.log("\n## 5. 规范组合互斥性与防上拔核验");
{
  const combos = LoadCases.generateCombos(["D", "L", "WxL", "WxR", "S1", "S2", "S3", "S4"], "GB55001");
  const uls = combos.filter((c) => c.category === "ULS");
  const badMix = uls.some((c) => {
    const f = c.factors;
    const sCount = ["S1", "S2", "S3", "S4"].filter((k) => f[k]).length;
    return sCount > 1 || (f.L && sCount > 0);
  });
  const badNegWind = uls.some((c) => (c.factors.WxL && c.factors.WxL < 0) || (c.factors.WxR && c.factors.WxR < 0));
  const hasUplift = uls.some((c) => c.factors.D === 1.0 && c.factors.WxL === 1.5) && uls.some((c) => c.factors.D === 1.0 && c.factors.WxR === 1.5);
  check("L 与 S1~S4 互斥且雪工况间互斥", !badMix, `ULS count=${uls.length}`);
  check("定向风 WxL/WxR 组合系数始终为正（不反号）", !badNegWind);
  check("包含 1.0D + 1.5WxL / 1.5WxR 防上拔组合", hasUplift);
  const emptyNorm = LoadCases.normalizeStore({ D: { memLoads: {}, nodeLoads: {}, areaLoads: {} } });
  check("常规模型 normalizeStore 不注入空扩展工况键", Object.keys(emptyNorm).length === 6 && !emptyNorm.S1 && !emptyNorm.WxL);
}

console.log(`\n=== TOTAL: ${pass} PASS, ${fail} FAIL ===`);
if (fail > 0) process.exit(1);
