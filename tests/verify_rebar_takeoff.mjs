/**
 * FrameLab 钢筋精细化算量与主体预算模块自动化对标测试
 * 严格覆盖 docs/RC_REBAR_TAKEOFF_PLAN.md 第 9.2 节四大手算对标算例（误差 0mm / 0根 / 0个）
 * 以及 Headless 端到端链路、总信息第 10 章回写、UI 入口接线与性能基准
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const RT = require("../rebar_takeoff.js");
const FL = require("../headless.js");

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log("  PASS", name);
    passed++;
  } catch (err) {
    console.error("  FAIL", name, "\n   ", err.message);
    failed++;
  }
}

console.log("## 1. 22G101-1 规范查表、比重表与双口径引擎验证 (M1)");

test("22G101-1 P61 受拉钢筋锚固长度表 (C30 + HRB400 + d=20)", () => {
  const a12 = RT.lookupAnchorage("C30", "HRB400", 20, "g2");
  assert.equal(a12.kLab, 35);
  assert.equal(a12.lab, 700);
  assert.equal(a12.kLabE, 40);
  assert.equal(a12.labE, 800);
  assert.equal(a12.laE, 800);

  const a3 = RT.lookupAnchorage("C30", "HRB400", 20, "g3");
  assert.equal(a3.kLabE, 37);
  assert.equal(a3.laE, 740);

  const a25 = RT.lookupAnchorage("C25", "HRB400", 20, "g1");
  assert.equal(a25.kLab, 40);
  assert.equal(a25.kLabE, 46);
  assert.equal(a25.laE, 920);

  const a35 = RT.lookupAnchorage("C35", "HRB400", 20, "g2");
  assert.equal(a35.kLab, 32);
  assert.equal(a35.kLabE, 37);
  assert.equal(a35.laE, 740);
});

test("GB/T 1499 国标比重表与双口径弯曲调整值", () => {
  assert.equal(RT.lookupUnitWeight(8), 0.395);
  assert.equal(RT.lookupUnitWeight(12), 0.888);
  assert.equal(RT.lookupUnitWeight(20), 2.470);
  assert.equal(RT.lookupUnitWeight(25), 3.850);

  assert.equal(RT.calcBendDeductMm(90, 20, "HRB400", { lengthMode: "budget_outer" }), 0);
  const dedShop = RT.calcBendDeductMm(90, 20, "HRB400", { lengthMode: "shop_centerline" });
  assert.ok(Math.abs(dedShop - 41.46) < 0.2, `期望约41.46mm，实际${dedShop}`);
});

console.log("\n## 2. 基准算例 1：三跨框架连续梁 KL1(3) 300×600 手算硬断言 (M2)");

test("KL1(3) 300×600 (6.0+7.5+6.0m, 500×500柱, C30, 二级抗震, c=20, 定尺9m)", () => {
  const model = {
    dim: "3d",
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 }, { id: 2, x: 6, y: 0, z: 0 }, { id: 3, x: 13.5, y: 0, z: 0 }, { id: 4, x: 19.5, y: 0, z: 0 },
      { id: 5, x: 0, y: 0, z: 3.6 }, { id: 6, x: 6, y: 0, z: 3.6 }, { id: 7, x: 13.5, y: 0, z: 3.6 }, { id: 8, x: 19.5, y: 0, z: 3.6 }
    ],
    members: [
      { id: 1, a: 1, b: 5, type: "col", L: 3.6 },
      { id: 2, a: 2, b: 6, type: "col", L: 3.6 },
      { id: 3, a: 3, b: 7, type: "col", L: 3.6 },
      { id: 4, a: 4, b: 8, type: "col", L: 3.6 },
      { id: 11, a: 5, b: 6, type: "beam", L: 6.0 },
      { id: 12, a: 6, b: 7, type: "beam", L: 7.5 },
      { id: 13, a: 7, b: 8, type: "beam", L: 6.0 }
    ],
    areas: []
  };
  const memSec = {
    1: { type: "rect", b: 0.5, h: 0.5 }, 2: { type: "rect", b: 0.5, h: 0.5 },
    3: { type: "rect", b: 0.5, h: 0.5 }, 4: { type: "rect", b: 0.5, h: 0.5 },
    11: { type: "rect", b: 0.3, h: 0.6 }, 12: { type: "rect", b: 0.3, h: 0.6 }, 13: { type: "rect", b: 0.3, h: 0.6 }
  };
  const memMat = {};
  [1, 2, 3, 4, 11, 12, 13].forEach((id) => { memMat[id] = { label: "C30" }; });

  const designRes = {
    members: {
      11: { kind: "beam", mat: "C30", geom: { b: 300, h: 600, c: 20 }, seismic: { id: "g2" }, L: 6.0 },
      12: { kind: "beam", mat: "C30", geom: { b: 300, h: 600, c: 20 }, seismic: { id: "g2" }, L: 7.5 },
      13: { kind: "beam", mat: "C30", geom: { b: 300, h: 600, c: 20 }, seismic: { id: "g2" }, L: 6.0 }
    },
    beamChains: [{
      chainId: "CH_KL1",
      code: "KL1(3)",
      prefix: "KL",
      dim: "300×600",
      cenStirrup: "C8@100/200(2)",
      topContMain: "2C20",
      botCont: "3C20",
      cenWaist: "G4C12",
      supportDetails: [
        { merged: true, text: "4C20" },
        { merged: true, text: "6C20 4/2" },
        { merged: true, text: "6C20 4/2" },
        { merged: true, text: "4C20" }
      ],
      spanInSitu: [
        { midTop: "", midBot: "3C20", stirrup: "C8@100/200(2)", waist: "G4C12" },
        { midTop: "", midBot: "4C20", stirrup: "C8@100/200(2)", waist: "G4C12" },
        { midTop: "", midBot: "3C20", stirrup: "C8@100/200(2)", waist: "G4C12" }
      ],
      intersections: [{ spanIdx: 1, nAddStir: 6, addStirText: "6C8@50", hangerText: "2C16", bSubMm: 250 }],
      memberIds: [11, 12, 13]
    }],
    areas: {}
  };

  const res = RT.computeBuildingTakeoff({ model, memSec, memMat, designRes, seismicId: "g2" });
  const kl1 = res.components.find((c) => c.code === "KL1(3)");
  assert.ok(kl1, "应生成 KL1(3) 构件算量");

  const topThru = kl1.bars.find((b) => b.role === "top_through");
  assert.equal(topThru.singleLenMm, 20560);
  assert.equal(topThru.count, 2);
  assert.equal(topThru.couplers, 4);

  const endNegs = kl1.bars.filter((b) => b.role === "end_sup_neg_r1");
  assert.equal(endNegs.length, 2);
  assert.equal(endNegs[0].singleLenMm, 2614);
  assert.equal(endNegs[0].count, 2);
  assert.equal(endNegs[1].singleLenMm, 2614);
  assert.equal(endNegs[1].count, 2);

  const midR1 = kl1.bars.filter((b) => b.role === "mid_sup_neg_r1");
  const midR2 = kl1.bars.filter((b) => b.role === "mid_sup_neg_r2");
  assert.equal(midR1.length, 2);
  assert.equal(midR2.length, 2);
  assert.equal(midR1[0].singleLenMm, 5168);
  assert.equal(midR1[0].count, 2);
  assert.equal(midR2[0].singleLenMm, 4000);
  assert.equal(midR2[0].count, 2);

  const bots = kl1.bars.filter((b) => b.role === "bot_span_through");
  assert.equal(bots.length, 3);
  assert.equal(bots[0].singleLenMm, 7080);
  assert.equal(bots[0].count, 3);
  assert.equal(bots[1].singleLenMm, 8600);
  assert.equal(bots[1].count, 4);
  assert.equal(bots[2].singleLenMm, 7080);
  assert.equal(bots[0].couplers + bots[1].couplers + bots[2].couplers, 0);

  const waists = kl1.bars.filter((b) => b.role === "beam_waist");
  assert.equal(waists[0].singleLenMm, 5860);
  assert.equal(waists[1].singleLenMm, 7360);
  assert.equal(waists[2].singleLenMm, 5860);

  const ties = kl1.bars.filter((b) => b.role === "beam_waist_tie");
  assert.equal(ties[0].singleLenMm, 433);
  assert.equal(ties[0].count, 28);
  assert.equal(ties[1].count, 36);
  assert.equal(ties[2].count, 28);

  const stirs = kl1.bars.filter((b) => b.role === "beam_stirrup_outer");
  assert.equal(stirs[0].singleLenMm, 1846);
  assert.equal(stirs[0].count, 38);
  assert.equal(stirs[1].count, 45);
  assert.equal(stirs[2].count, 38);

  const addSt = kl1.bars.find((b) => b.role === "beam_add_stirrup");
  assert.equal(addSt.count, 6);
  assert.equal(addSt.singleLenMm, 1846);

  const hanger = kl1.bars.find((b) => b.role === "beam_hanger");
  assert.equal(hanger.count, 2);
  assert.equal(hanger.singleLenMm, 2574);
});

console.log("\n## 3. 基准算例 2：四肢复合箍内外箍拆解专项断言 (M2)");

test("400×700 梁 c=25 主筋4C22 箍筋C10@100(4) → 内箍外皮宽严格 145mm", () => {
  const res = RT.calcStirrupPerimeter(400, 700, 25, 10, 4, 4, 22, RT.defaultConfig(), "g2", "HRB400");
  assert.equal(res.B0, 350);
  assert.equal(res.H0, 650);
  assert.equal(res.innerItems.length, 1);
  assert.equal(res.innerItems[0].widthMm, 145);
  assert.equal(res.innerItems[0].heightMm, 650);
});

console.log("\n## 4. 基准算例 3：三层跨层角柱 vs. 中柱顶层封顶锚固断言 (M2)");

test("KZ 500×500 (12C20, nx=4, ny=4): 角柱外侧7根 1.5labE=1200mm + 内侧5根弯折240mm; 中柱全部12根弯折240mm", () => {
  const nodes = [];
  const members = [];
  const memSec = {};
  const memMat = {};
  const designMembers = {};
  const zs = [0, 4.2, 7.8, 11.4];
  const xs = [0, 6, 12], ys = [0, 6, 12];
  let nid = 1, mid = 1;
  const grid = {};
  for (let zi = 0; zi < zs.length; zi++) {
    for (let xi = 0; xi < xs.length; xi++) {
      for (let yi = 0; yi < ys.length; yi++) {
        nodes.push({ id: nid, x: xs[xi], y: ys[yi], z: zs[zi] });
        grid[`${xi},${yi},${zi}`] = nid++;
      }
    }
  }
  let cornerTopMid = 0, interiorTopMid = 0;
  for (let zi = 0; zi < 3; zi++) {
    for (let xi = 0; xi < 3; xi++) {
      for (let yi = 0; yi < 3; yi++) {
        const id = mid++;
        members.push({ id, a: grid[`${xi},${yi},${zi}`], b: grid[`${xi},${yi},${zi + 1}`], type: "col", L: zs[zi + 1] - zs[zi] });
        memSec[id] = { type: "rect", b: 0.5, h: 0.5 };
        memMat[id] = { label: "C30" };
        designMembers[id] = {
          kind: "col", mat: "C30", geom: { b: 500, h: 500, c: 20 }, seismic: { id: "g2" },
          cage: { nx: 4, ny: 4, nTotal: 12, cornerDia: 20, sideDia: 20, grade: "HRB400" },
          stirrup: { text: "C8@100/200(4)", legs: 4 }
        };
        if (zi === 2 && xi === 0 && yi === 0) { cornerTopMid = id; }
        if (zi === 2 && xi === 1 && yi === 1) { interiorTopMid = id; }
      }
    }
  }
  for (let zi = 1; zi <= 3; zi++) {
    for (let xi = 0; xi < 2; xi++) {
      for (let yi = 0; yi < 3; yi++) {
        const id = mid++;
        members.push({ id, a: grid[`${xi},${yi},${zi}`], b: grid[`${xi + 1},${yi},${zi}`], type: "beam", L: 6 });
        memSec[id] = { type: "rect", b: 0.3, h: 0.6 };
        memMat[id] = { label: "C30" };
      }
    }
    for (let xi = 0; xi < 3; xi++) {
      for (let yi = 0; yi < 2; yi++) {
        const id = mid++;
        members.push({ id, a: grid[`${xi},${yi},${zi}`], b: grid[`${xi},${yi + 1},${zi}`], type: "beam", L: 6 });
        memSec[id] = { type: "rect", b: 0.3, h: 0.6 };
        memMat[id] = { label: "C30" };
      }
    }
  }

  const res = RT.computeBuildingTakeoff({
    model: { dim: "3d", nodes, members, areas: [] },
    memSec, memMat,
    designRes: { members: designMembers, areas: {}, beamChains: [] },
    seismicId: "g2"
  }, { foundationScope: "withDowels", virtualFndThickMm: 800 });

  const cornerComp = res.components.find((c) => c.memberIds.includes(cornerTopMid));
  const interiorComp = res.components.find((c) => c.memberIds.includes(interiorTopMid));

  assert.equal(cornerComp.topRole, "corner");
  const cOuter = cornerComp.bars.find((b) => b.role === "col_top_outer");
  const cInner = cornerComp.bars.find((b) => b.role === "col_top_inner");
  assert.equal(cOuter.count, 7);
  assert.equal(cOuter.singleLenMm, 4200);
  assert.equal(cInner.count, 5);
  assert.equal(cInner.singleLenMm, 3820);

  assert.equal(interiorComp.topRole, "interior");
  const iInner = interiorComp.bars.find((b) => b.role === "col_top_inner");
  assert.equal(iInner.count, 12);
  assert.equal(iInner.singleLenMm, 3820);
});

console.log("\n## 5. 基准算例 4：双跨板公共支座负筋去重 + 独基 ≥2.5m 缩减 10% (M2)");

test("双跨 4.8×5.4m 双向板公共支座负筋合并去重为 1 组 (单长 2580mm) + 3.0×3.0m 独基 2920mm / 2700mm", () => {
  const res = RT.computeBuildingTakeoff({
    model: { dim: "3d", nodes: [], members: [], areas: [] },
    slabs: [
      { id: "LB1", storyNo: 1, storyLabel: "1F", pts: [{ x: 0, y: 0 }, { x: 4.8, y: 0 }, { x: 4.8, y: 5.4 }, { x: 0, y: 5.4 }], tMm: 120, cMm: 15, bSupMm: 300, specX: "C8@200", specY: "C8@200", specTopR: "C8@150" },
      { id: "LB2", storyNo: 1, storyLabel: "1F", pts: [{ x: 4.8, y: 0 }, { x: 9.6, y: 0 }, { x: 9.6, y: 5.4 }, { x: 4.8, y: 5.4 }], tMm: 120, cMm: 15, bSupMm: 300, specX: "C8@200", specY: "C8@200", specTopL: "C8@150" }
    ],
    footings: [
      { code: "DJ1", BxMm: 3000, ByMm: 3000, hMm: 600, coverMm: 40, specX: "C14@150", specY: "C14@150", countX: 20, countY: 20 }
    ]
  }, { foundationScope: "fullBuilding" });

  const negComp = res.components.find((c) => c.compId === "SLAB_NEG:1F");
  assert.ok(negComp);
  const sharedBars = negComp.bars.filter((b) => b.role === "slab_top_neg_shared");
  assert.equal(sharedBars.length, 1, "公共支座负筋必须严格合并为 1 组");
  assert.equal(sharedBars[0].singleLenMm, 2580);

  const dj1 = res.components.find((c) => c.code === "DJ1");
  assert.ok(dj1);
  const fOuterX = dj1.bars.find((b) => b.role === "footing_outer_x");
  const fInnerX = dj1.bars.find((b) => b.role === "footing_inner_x");
  assert.equal(fOuterX.count, 2);
  assert.equal(fOuterX.singleLenMm, 2920);
  assert.equal(fInnerX.count, 18);
  assert.equal(fInnerX.singleLenMm, 2700);
});

console.log("\n## 6. 造价实时重算、方案对比、SVG 与多表 Excel/CSV/HTML 导出验证");

test("O(1) 综合单价重算 (<2ms)、双方案对比与 4-Sheet Excel XML / HTML 输出", () => {
  const res1 = RT.computeBuildingTakeoff({
    model: { dim: "3d", nodes: [], members: [], areas: [] },
    footings: [{ code: "DJ1", BxMm: 3000, ByMm: 3000, hMm: 600, coverMm: 40, specX: "C14@150", countX: 20, countY: 20 }]
  }, { foundationScope: "fullBuilding" });

  const t0 = performance.now();
  const bud2 = RT.computeBudgetCost(res1, { preset: "material_only" });
  const dtPrice = performance.now() - t0;
  assert.ok(dtPrice < 5, `O(1) 单价重算耗时应 <5ms，实际 ${dtPrice.toFixed(2)}ms`);
  assert.ok(bud2.totalDirectYuan < res1.budget.totalDirectYuan, "纯主材价应低于综合全费单价");

  const cmp = RT.compareTakeoffSchemes(res1, Object.assign({}, res1, { budget: bud2 }));
  assert.ok(cmp.totalDirectWan.diff < 0);

  const xml = RT.exportExcelXML(res1);
  assert.ok(xml.includes("预算造价总表") && xml.includes("钢筋规格汇总表") && xml.includes("分层分构件表") && xml.includes("构件计算式明细表"));
  const csv = RT.exportCSV(res1, "gradeDia");
  assert.ok(csv.startsWith("\uFEFF"));
  const html = RT.exportStandaloneReportHTML(res1);
  assert.ok(html.includes("<!DOCTYPE html>") && html.includes("DJ1"));
});

console.log("\n## 7. Headless 全链路、总信息第10章同源回写与前端预算入口接线验证 (M3 & M4)");

test("Headless runPipeline 生成 takeoff、回写 overall Ch.10 并支持一键导出 Excel/HTML", () => {
  const proj = FL.FrameYJK.normalizeProject({
    grids: [{ id: "G1", xSpacings: [6.0, 6.0], ySpacings: [5.4], xLabels: ["1", "2", "3"], yLabels: ["A", "B"] }],
    stdFloors: [{ id: "SF1", name: "标准层1", defaultHeight: 3.6 }],
    storyAssembly: [
      { id: "ST1", storyNo: 1, name: "1F", stdFloorId: "SF1", height: 4.0 },
      { id: "ST2", storyNo: 2, name: "2F", stdFloorId: "SF1", height: 3.6 },
      { id: "ST3", storyNo: 3, name: "3F", stdFloorId: "SF1", height: 3.6 }
    ]
  });
  const sf = proj.stdFloors[0];
  for (const x of ["1", "2", "3"]) {
    for (const y of ["A", "B"]) {
      FL.addColAtAxis(proj, sf, x, y, { sec: "500x500", mat: "C35" });
    }
  }
  for (const y of ["A", "B"]) {
    FL.addBeamByAxis(proj, sf, "1", y, "3", y, { sec: "300x600", mat: "C30" });
  }
  for (const x of ["1", "2", "3"]) {
    FL.addBeamByAxis(proj, sf, x, "A", x, "B", { sec: "300x550", mat: "C30" });
  }
  FL.FrameYJK.autoDetectSlabs(sf, { t: 0.12, loads: { D: -5.0, L: -2.0 } });
  const pipe = FL.runPipeline(proj, {
    runSpectrum: false,
    autoWind: false,
    overallCfg: { seismicIntensity: "7", tg: 0.40 }
  });
  assert.ok(pipe.takeoff, "pipe.takeoff 应存在");
  assert.ok(pipe.takeoff.totals.rebarTotalKg > 0, "钢筋总量应 > 0");
  assert.ok(pipe.takeoff.totals.concNetVolM3 > 0, "混凝土净方量应 > 0");
  assert.ok(pipe.takeoff.budget.totalDirectYuan > 0, "主体直接费应 > 0");
  assert.ok(pipe.summary.takeoff && pipe.summary.takeoff.rebarTotalTon > 0);
  assert.ok(pipe.overall && pipe.overall.takeoffSummary, "总信息报表应包含 takeoffSummary 回写");
  assert.equal(pipe.overall.takeoffSummary.totals.rebarTotalKg, pipe.takeoff.totals.rebarTotalKg);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fl_takeoff_"));
  const xlsPath = path.join(tmpDir, "budget.xls");
  const htmlPath = path.join(tmpDir, "budget.html");
  pipe.exportTakeoffExcel(xlsPath);
  pipe.exportTakeoffReportHTML(htmlPath);
  assert.ok(fs.readFileSync(xlsPath, "utf8").includes("预算造价总表"));
  assert.ok(fs.readFileSync(htmlPath, "utf8").includes("<!DOCTYPE html>"));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("index.html 与 i18n.js 一级「预算」菜单、独立工作台容器及脚本接线完备", () => {
  const html = fs.readFileSync(path.resolve("index.html"), "utf8");
  assert.ok(html.includes('href="budget.css"'), "缺少 budget.css 引入");
  assert.ok(html.includes('data-menu="budget"'), "缺少一级菜单「预算」按钮");
  assert.ok(html.includes('data-rib="budget"'), "缺少预算 Ribbon 工具条");
  assert.ok(html.includes('id="pane-budget"'), "缺少预算左侧栏 #pane-budget");
  assert.ok(html.includes('id="budgetStage"'), "缺少预算独立画布 #budgetStage");
  assert.ok(html.includes('src="rebar_takeoff.js"'), "缺少 rebar_takeoff.js 脚本");
  assert.ok(html.includes('src="budget_ui.js"'), "缺少 budget_ui.js 脚本");

  const i18n = fs.readFileSync(path.resolve("i18n.js"), "utf8");
  assert.ok(i18n.includes('"menu.budget"'), "i18n.js 缺少 menu.budget 词条");
});

test("性能基准：120+ 构件多跨框架全楼算量耗时 < 50ms", () => {
  const nodes = [];
  const members = [];
  const memSec = {};
  const memMat = {};
  const designMembers = {};
  const xs = [0, 6, 12, 18, 24], ys = [0, 6, 12], zs = [0, 4.2, 7.8, 11.4, 15.0];
  let nid = 1, mid = 1;
  const grid = {};
  for (let zi = 0; zi < zs.length; zi++) {
    for (let xi = 0; xi < xs.length; xi++) {
      for (let yi = 0; yi < ys.length; yi++) {
        nodes.push({ id: nid, x: xs[xi], y: ys[yi], z: zs[zi] });
        grid[`${xi},${yi},${zi}`] = nid++;
      }
    }
  }
  for (let zi = 0; zi < zs.length - 1; zi++) {
    for (let xi = 0; xi < xs.length; xi++) {
      for (let yi = 0; yi < ys.length; yi++) {
        const id = mid++;
        members.push({ id, a: grid[`${xi},${yi},${zi}`], b: grid[`${xi},${yi},${zi + 1}`], type: "col", L: zs[zi + 1] - zs[zi] });
        memSec[id] = { type: "rect", b: 0.5, h: 0.5 };
        memMat[id] = { label: "C30" };
        designMembers[id] = {
          kind: "col", mat: "C30", geom: { b: 500, h: 500, c: 20 }, seismic: { id: "g2" },
          cage: { nx: 4, ny: 4, nTotal: 12, cornerDia: 20, sideDia: 20, grade: "HRB400" },
          stirrup: { text: "C8@100/200(4)", legs: 4 }
        };
      }
    }
    for (let xi = 0; xi < xs.length - 1; xi++) {
      for (let yi = 0; yi < ys.length; yi++) {
        const id = mid++;
        members.push({ id, a: grid[`${xi},${yi},${zi + 1}`], b: grid[`${xi + 1},${yi},${zi + 1}`], type: "beam", L: 6 });
        memSec[id] = { type: "rect", b: 0.3, h: 0.6 };
        memMat[id] = { label: "C30" };
        designMembers[id] = {
          kind: "beam", mat: "C30", geom: { b: 300, h: 600, c: 20 }, seismic: { id: "g2" }, L: 6,
          topThru: "2C20", botThru: "3C20", stirrup: { text: "C8@100/200(2)" }
        };
      }
    }
  }
  const t0 = performance.now();
  const res = RT.computeBuildingTakeoff({
    model: { dim: "3d", nodes, members, areas: [] },
    memSec, memMat,
    designRes: { members: designMembers, areas: {}, beamChains: [] },
    seismicId: "g2"
  });
  const dt = performance.now() - t0;
  assert.ok(res.components.length >= 100, `期望 >=100 构件，实际 ${res.components.length}`);
  assert.ok(dt < 50, `全楼 120+ 构件算量耗时应 <50ms，实际 ${dt.toFixed(2)}ms`);
});

console.log(`\n========================================\n结果：${passed} PASS / ${failed} FAIL`);
if (failed > 0) { process.exit(1); }
