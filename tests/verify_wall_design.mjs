import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const FL = require("../headless.js");
const WD = FL.FrameWallDesign;

console.log("=== [M1] 拓扑识别、张量旋转不变性与悬臂墙剖面积分平衡测试 ===");
assert.ok(WD, "FrameWallDesign 应已加载到 headless.js");

// 1) 张量旋转不变性：X向、Y向、45°斜墙在相同局部应力 (s_ss=0, s_zz=-1000 kPa, tau_sz=300 kPa) 下积分结果应完全一致
{
  const angles = [0, 90, 45, 137];
  const baseResults = [];
  for (const deg of angles) {
    const rad = deg * Math.PI / 180;
    const ux = Math.cos(rad), uy = Math.sin(rad);
    const fr = { e1: [ux, uy, 0], e2: [0, 0, 1], e3: [-uy, ux, 0] };
    const r = WD.rotateMembraneToWall(0, -200, 60, 0, 0, 0, fr, ux, uy);
    baseResults.push(r);
  }
  for (let i = 1; i < baseResults.length; i++) {
    assert.ok(Math.abs(baseResults[i].nzz - baseResults[0].nzz) < 1e-9, "nzz 旋转不变");
    assert.ok(Math.abs(baseResults[i].nsz - baseResults[0].nsz) < 1e-9, "nsz 旋转不变");
    assert.ok(Math.abs(baseResults[i].nss - baseResults[0].nss) < 1e-9, "nss 旋转不变");
  }
  // 任意节点绕序（e1 与 e2 交换/旋转 90°）也必须一致
  const ux = Math.cos(Math.PI / 4), uy = Math.sin(Math.PI / 4);
  const frSwapped = { e1: [0, 0, 1], e2: [ux, uy, 0], e3: [uy, -ux, 0] };
  const rSw = WD.rotateMembraneToWall(-200, 0, 60, 0, 0, 0, frSwapped, ux, uy);
  assert.ok(Math.abs(rSw.nzz - (-200)) < 1e-9, "交换 e1/e2 后 nzz 仍为 -200");
  assert.ok(Math.abs(rSw.nsz - 60) < 1e-9, "交换 e1/e2 后 nsz 仍为 60");
  console.log("  ✔ 张量旋转不变性 (0°/90°/45°/137° & 乱序 e1/e2) 通过");
}

// 2) 悬臂剪力墙静力平衡：底部固定，顶部水平力 P=200kN、竖向压力 N=600kN
{
  const angles = [0, 90, 45];
  const refN = 600, refV = 200, L = 3.0, H = 4.0;
  for (const deg of angles) {
    const rad = deg * Math.PI / 180;
    const ux = Math.cos(rad), uy = Math.sin(rad);
    const model = {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
        { id: 2, x: ux * L, y: uy * L, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
        { id: 3, x: ux * L, y: uy * L, z: H },
        { id: 4, x: 0, y: 0, z: H }
      ],
      members: [],
      areas: [{ id: 1, etype: "shell", nodes: [1, 2, 3, 4], meta: { source: "stdWall", subKind: "pier" } }],
      cuts: []
    };
    const areaMat = { 1: { label: "C30", E: 3.0e7, nu: 0.2 } };
    const areaSec = { 1: { kind: "shell-thin", t: 0.25 } };
    const nodeLoads = {
      3: { fx: ux * refV * 0.5, fy: uy * refV * 0.5, fz: -refN * 0.5 },
      4: { fx: ux * refV * 0.5, fy: uy * refV * 0.5, fz: -refN * 0.5 }
    };
    const ana = FL.FrameSolver.solve({
      model, areaMat, areaSec, nodeLoads, HMAX: 0.5, AMESH: 4, dim: "3d",
      MATERIALS: FL.MATERIALS, DEF_STIFF: FL.DEF_STIFF
    });
    assert.ok(ana && ana.ok, "悬臂墙求解应成功");
    const topo = WD.buildWallTopology(model, { areaSec, areaMat });
    assert.equal(topo.piers.length, 1, "单墙应识别为 1 片墙肢");
    const pr = topo.piers[0];
    const pts = ana.all3 || ana.all;
    const prof = WD.integratePierProfile(pr, ana.areaElems, pts, true, 11);
    const mid = prof[5]; // z = 2.0m (Saint-Venant 远场精确平衡区)
    const errN = Math.abs(mid.N - refN) / refN;
    const errV = Math.abs(Math.abs(mid.V) - refV) / refV;
    assert.ok(errN < 0.05, `${deg}° 墙中截轴力平衡误差过大: ${mid.N} vs ${refN}`);
    assert.ok(errV < 0.05, `${deg}° 墙中截剪力平衡误差过大: ${mid.V} vs ${refV}`);
    // 0° / 90° / 45° 三个方向的结果必须相互严格一致
    if (deg === 0) {
      globalThis.__refWallMid = mid;
    } else {
      assert.ok(Math.abs(mid.N - globalThis.__refWallMid.N) < 0.5, `${deg}° 与 0° 轴力不一致: ${mid.N} vs ${globalThis.__refWallMid.N}`);
      assert.ok(Math.abs(Math.abs(mid.V) - Math.abs(globalThis.__refWallMid.V)) < 0.5, `${deg}° 与 0° 剪力不一致`);
      assert.ok(Math.abs(Math.abs(mid.M) - Math.abs(globalThis.__refWallMid.M)) < 1.0, `${deg}° 与 0° 弯矩不一致`);
    }
    const expM = refV * (H - 2.25); // 该半开区间命中的单元行形心 z=2.25m
    const errM = Math.abs(Math.abs(mid.M) - expM) / expM;
    assert.ok(errM < 0.08, `${deg}° 墙中截弯矩误差过大: ${mid.M} vs ${expM}`);
  }
  console.log("  ✔ 悬臂墙 0°/90°/45° 壳柱积分静力平衡 (N/V/M) 通过");
}

console.log("=== [M2 & M3] 规范公式对标与边缘构件组装测试 ===");
{
  // 轴压比限值区分 9度一级(0.40) 与 6~8度一级(0.50)
  assert.equal(WD.getWallLimits("1", 9, false, false).muLim, 0.40);
  assert.equal(WD.getWallLimits("1", 8, false, false).muLim, 0.50);
  assert.equal(WD.getWallLimits("2", 7, false, false).muLim, 0.60);
  assert.equal(WD.getWallLimits("1", 7, true, false).muLim, 0.45);
  assert.equal(WD.getWallLimits("1", 7, true, true).muLim, 0.35);

  // JGJ 3 大偏压 / 小偏压 / 偏拉 / 受剪公式
  const lg = WD.solveWallEccCompression(200, 3000, 200, 14.3, 1.0, 0.8, 360, 200000, 360, 0.0025, 1200, 3500, 0.85);
  assert.equal(lg.mode, "large_comp");
  assert.ok(lg.asCalc > 0 && isFinite(lg.asCalc), "大偏压 As 应为有限正值");

  const sm = WD.solveWallEccCompression(200, 2000, 160, 14.3, 1.0, 0.8, 360, 200000, 360, 0.0025, 5500, 500, 0.85);
  assert.equal(sm.mode, "small_comp");
  assert.ok(isFinite(sm.asCalc) && sm.asCalc >= 0, "小偏压 As 应为有限非负值");

  const tn = WD.solveWallEccTension(200, 3000, 200, 360, 360, 0.0025, 800, 1500, 0.85);
  assert.ok((tn.mode === "large_tens" || tn.mode === "small_tens") && tn.asCalc > 0);

  // 受剪构造最小值验证：bw=200mm, ρmin=0.25%, Swh=200mm -> Ash = 1.0 cm²
  const lim2 = WD.getWallLimits("2", 7, false, false);
  const shMin = WD.solveWallShear(200, 3000, 2760, 14.3, 1.43, 1.0, 360, 1000, 50, 100, 50, 100, lim2, 200);
  assert.ok(Math.abs(shMin.ashSwhCm2 - 1.0) < 1e-6, `构造控制 H Ash 应为 1.0 cm², 实测 ${shMin.ashSwhCm2}`);

  // 稳定性验算
  const stRes = WD.checkWallStability({ hw: 3.0, Hw: 3.0, bwMm: 200 }, WD.CONC.C30, { type: "END" }, { type: "END" }, 400);
  assert.ok(stRes.ok && stRes.qLimKnPerM > 400);
  console.log("  ✔ JGJ 3 轴压比限值/大偏压/小偏压/偏拉/受剪(H1.0)/稳定 测试通过");
}

console.log("=== [M4 & M5 & M6] 全楼 YJK 框剪模型无头端到端测试 ===");
{
  const proj = FL.FrameYJK.normalizeProject({
    grids: [{
      id: "G1",
      xSpacings: [6.0, 6.0],
      ySpacings: [6.0],
      xLabels: ["1", "2", "3"],
      yLabels: ["A", "B"]
    }],
    stdFloors: [{ id: "SF1", name: "标准层1", defaultHeight: 3.3 }],
    storyAssembly: [
      { id: "ST1", storyNo: 1, name: "1F", stdFloorId: "SF1", height: 3.6 },
      { id: "ST2", storyNo: 2, name: "2F", stdFloorId: "SF1", height: 3.3 },
      { id: "ST3", storyNo: 3, name: "3F", stdFloorId: "SF1", height: 3.3 }
    ]
  });
  const sf = proj.stdFloors[0];
  FL.addColAtAxis(proj, sf, "1", "B", { sec: "500x500", mat: "C35" });
  FL.addColAtAxis(proj, sf, "2", "B", { sec: "500x500", mat: "C35" });
  FL.addColAtAxis(proj, sf, "3", "B", { sec: "500x500", mat: "C35" });
  FL.addBeamByAxis(proj, sf, "1", "B", "3", "B", { sec: "300x600", mat: "C30" });
  FL.addBeamByAxis(proj, sf, "1", "A", "1", "B", { sec: "300x600", mat: "C30" });
  FL.addBeamByAxis(proj, sf, "2", "A", "2", "B", { sec: "300x600", mat: "C30" });
  FL.addBeamByAxis(proj, sf, "3", "A", "3", "B", { sec: "300x600", mat: "C30" });
  // L 形剪力墙 (1,A)-(2,A) + 带洞口深连梁剪力墙 (2,A)-(3,A)
  FL.addWallByAxis(proj, sf, "1", "A", "2", "A", { t: 250, mat: "C30" });
  FL.addWallByAxis(proj, sf, "2", "A", "3", "A", { t: 250, mat: "C30", openings: [{ xOff: 1.8, width: 1.5, zBot: 0, height: 2.1, shellCoupling: true }] });
  FL.FrameYJK.autoDetectSlabs(sf, { t: 0.12, loads: { D: -1.5, L: -2.0 } });

  const res = FL.runPipeline(proj, {
    autoWind: true,
    runSpectrum: true,
    runDesign: true,
    runOverall: true,
    runTakeoff: true,
    overallCfg: {
      structSys: "frame_wall",
      frameSeismicGrade: "g2",
      wallSeismicGrade: "g2",
      seismicIntensity: "7",
      v02qAdj: true,
      wallDesignMode: "composite",
      edgeCombineMode: "sum",
      wallHorizSpacing: 200
    }
  });
  assert.ok(res.ok, "端到端框剪模型运行应成功");
  assert.ok(res.design && res.design.wallPiers.length > 0, "应输出墙肢设计结果 wallPiers");
  assert.ok(res.design.edgeMembers.length > 0, "应输出边缘构件结果 edgeMembers");
  assert.ok(res.design.spandrels.length > 0, "shellCoupling 应生成并设计深连梁壳梁 spandrels");
  assert.ok(res.spectrum && res.spectrum.directions.Ex && res.spectrum.directions.Ex.ana.pierForces, "反应谱应输出逐振型积分 CQC pierForces");
  assert.ok(res.design.v02qSummary.usedRealWallShear, "0.2V0 调整应使用真实积分墙剪力 ΣVw");

  // 验证 C30 下 fcEff >= 16.7 MPa（JGJ 3 §7.2.15 注 3）
  for (const em of res.design.edgeMembers) {
    assert.ok(em.fcEff >= 16.7 - 1e-6, "C30 边缘构件 ρv 必须按 C35 fc=16.7MPa 计算");
    assert.ok(em.code && /^(YBZ|GBZ|DZ)/.test(em.code), "边缘构件编号应合法: " + em.code);
  }

  // 验证 5 种模式 SVG 导出与无 NaN
  for (const mode of ["rebar", "real", "uc", "info", "section"]) {
    const svg = res.renderRebarSVG(0, mode, { layers: { beams: true, columns: true, walls: true, edges: true, joints: true } });
    assert.ok(svg && svg.includes("<svg"), `${mode} SVG 应有效生成`);
    assert.ok(!svg.includes("NaN"), `${mode} SVG 不应含 NaN`);
    assert.ok(!svg.includes("undefined"), `${mode} SVG 不应含 undefined`);
    if (mode === "rebar") {
      assert.ok(svg.includes("H") && svg.includes("V"), "rebar SVG 应含 H 与 V 标注");
    }
    if (mode === "uc") {
      assert.ok(svg.includes("Uc="), "uc SVG 应含轴压比 Uc=");
    }
  }

  // 验证 DXF 含 WALL_EDGE 图层与 uc 模式
  const scene0 = FL.FrameRebarPlan.buildFloorRebarSceneFromYJK(
    res.state.yjkProject, res.state.compileMap, res.state.model, res.design,
    { kind: "story", storyId: FL.FrameRebarPlan.listModelStories(res.state.model)[0].storyId },
    { memSec: res.state.memSec, areaSec: res.state.areaSec }
  );
  const DXF = FL.FrameDXF || globalThis.FrameDXF;
  const dxfRebar = DXF.exportSceneDXF(scene0, { mode: "rebar" });
  const dxfUc = DXF.exportSceneDXF(scene0, { mode: "uc" });
  assert.ok(dxfRebar.includes("WALL_EDGE"), "DXF 应包含 WALL_EDGE 图层");
  assert.ok(dxfUc.includes("Uc="), "DXF uc 模式应包含 Uc= 文字");

  // 验证详情面板 SVG 与计算书 HTML
  const wp0 = res.design.wallPiers[0];
  const em0 = res.design.edgeMembers[0];
  assert.ok(WD.renderPierPMSVG(wp0).includes("<svg"), "PM 曲线 SVG 应生成");
  assert.ok(WD.renderPierProfileSVG(wp0).includes("<svg"), "沿高剖面曲线 SVG 应生成");
  assert.ok(WD.renderEdgeDetailSVG(em0).includes("<svg"), "边缘构件大样 SVG 应生成");
  assert.ok(FL.FrameCalcBook.renderWallPierHtml(wp0, em0, null).includes(wp0.code), "墙肢计算书 HTML 应生成");

  // 验证 M6 组合墙肢（T形不对称二维纤维双向偏压包络 + 局部指定回写）
  {
    const parsed = WD.parseCompositeWallSets("CW_L: W1,W2; CW_T: A3,A4,A5");
    assert.equal(parsed.length, 2);
    assert.deepEqual(parsed[0].wallItemIds, ["W1", "W2"]);
    assert.deepEqual(parsed[1].areaIds, [3, 4, 5]);

    // 构造 T 形组合墙：腹板沿 +X (0..4m, y=0)，翼缘沿 Y (-1.5..1.5m, x=0)
    const tPiers = [
      { id: "WP_W", code: "Q1-W", cx: 2.0, cy: 0, ux: 1, uy: 0, bw: 0.25, hw: 4.0, matLabel: "C30", rebarGrade: "HRB400", grade: "2", intensity: 7, Ng: 1500 },
      { id: "WP_F", code: "Q1-F", cx: 0, cy: 0, ux: 0, uy: 1, bw: 0.25, hw: 3.0, matLabel: "C30", rebarGrade: "HRB400", grade: "2", intensity: 7, Ng: 1200 }
    ];
    const tEdges = [
      { jointId: "J1", code: "YBZ1", x: 0, y: 0, Ac: 150000, asMinCm2: 18, asCalcCm2: 18, rebarGrade: "HRB400" },
      { jointId: "J2", code: "YBZ2", x: 4.0, y: 0, Ac: 120000, asMinCm2: 14, asCalcCm2: 14, rebarGrade: "HRB400" },
      { jointId: "J3", code: "GBZ1", x: 0, y: -1.5, Ac: 100000, asMinCm2: 10, asCalcCm2: 10, rebarGrade: "HRB400" },
      { jointId: "J4", code: "GBZ2", x: 0, y: 1.5, Ac: 100000, asMinCm2: 10, asCalcCm2: 10, rebarGrade: "HRB400" }
    ];
    const fibT = WD.buildCompositeFibers(tPiers, tEdges, 0.0025);
    const slT = WD.solveCompositeSliceContour(fibT, tEdges.map((e) => e.asMinCm2 * 100), 2500, 0.85, 36);
    assert.ok(slT.feasible && slT.pts.length === 36, "T形组合墙二维纤维轮廓应成功求解");
    const maxMyPos = Math.max(...slT.pts.map((p) => p.My));
    const maxMyNeg = Math.min(...slT.pts.map((p) => p.My));
    assert.ok(Math.abs(Math.abs(maxMyPos) - Math.abs(maxMyNeg)) > 200, `T形组合墙正反 My 承载力应显著不对称: +${maxMyPos.toFixed(0)} vs ${maxMyNeg.toFixed(0)}`);

    // 局部指定模式验证（在 3 层框剪模型上仅将 W1 与 W2 指定为局部组合墙）
    const resSel = FL.runPipeline(proj, {
      autoWind: true, runSpectrum: true, runDesign: true, runOverall: true, runTakeoff: false,
      overallCfg: {
        structSys: "frame_wall", frameSeismicGrade: "g2", wallSeismicGrade: "g2", seismicIntensity: "7",
        wallDesignMode: "selected",
        compositeWallSets: "CW_LOC: W1,W2"
      }
    });
    assert.ok(resSel.design.compositeGroups.length >= 1, "selected 模式应仅生成局部指定组合墙肢");
    const cg0 = resSel.design.compositeGroups[0];
    assert.ok(cg0.isCustom && cg0.code === "CW_LOC", "局部指定组合墙标识应匹配 CW_LOC");
    assert.ok(cg0.contourPts && cg0.contourPts.length >= 16 && isFinite(cg0.maxEtaPmm), "应输出完整二维纤维包络轮廓与利用率");
    assert.ok(cg0.asReqTotCm2 > 0 && cg0.asSingleSumCm2 > 0 && isFinite(cg0.deltaPct), "应输出组合总筋与单肢之和对比");
    const cgSvg = WD.renderCompositeContourSVG(cg0);
    assert.ok(cgSvg.includes("<svg") && !cgSvg.includes("NaN"), "组合墙 Mx-My 包络 SVG 应合法生成");
    const htmlOv = resSel.exportOverallReportHTML();
    assert.ok(htmlOv && htmlOv.includes("组合墙肢") && htmlOv.includes("CW_LOC"), "总体报告应含组合墙肢二维纤维汇总表");
    const svgSel = resSel.renderRebarSVG(0, "rebar", { layers: { beams: true, columns: true, walls: true, edges: true, joints: true } });
    assert.ok(svgSel.includes("[CW_LOC]"), "rebar SVG 应标注局部组合墙 [CW_LOC]");
    const scSel = FL.FrameRebarPlan.buildFloorRebarSceneFromYJK(
      resSel.state.yjkProject, resSel.state.compileMap, resSel.state.model, resSel.design,
      { kind: "story", storyId: FL.FrameRebarPlan.listModelStories(resSel.state.model)[0].storyId },
      { memSec: resSel.state.memSec, areaSec: resSel.state.areaSec }
    );
    const dxfSel = DXF.exportSceneDXF(scSel, { mode: "rebar" });
    assert.ok(dxfSel.includes("[CW_LOC]"), "DXF 应包含局部组合墙标记 [CW_LOC]");
    console.log(`  ✔ 组合墙二维纤维 PMM: T形不对称(+${maxMyPos.toFixed(0)}/${maxMyNeg.toFixed(0)}kN·m), 局部指定=${resSel.design.compositeGroups.length}组, η=${cg0.maxEtaPmm}, SVG/DXF/报告回写全通过`);
  }

  console.log(`  ✔ 框剪端到端: 墙肢=${res.design.wallPiers.length}, 边缘=${res.design.edgeMembers.length}, 壳连梁=${res.design.spandrels.length}, 真实0.2V0=${res.design.v02qSummary.usedRealWallShear}, 5模式SVG/DXF/算量/报告 全通过`);
}

console.log("\n✅ tests/verify_wall_design.mjs 全部通过！");
