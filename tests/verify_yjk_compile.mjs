/* FrameLab YJK 平面组装 + 空间层编译与逆向转换验证（纯 Node 运行）
 * 运行：node tests/verify_yjk_compile.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

function loadLib(rel) {
  const code = readFileSync(path.join(ROOT, rel), "utf8");
  (0, eval)(code); // eslint-disable-line no-eval
}
loadLib("load_cases.js");
loadLib("solver.js");
loadLib("column_pmm.js");
loadLib("steel_toolbox.js");
loadLib("design.js");
loadLib("response_spectrum.js");
loadLib("overall_report.js");
loadLib("yjk_model.js");

const { FrameYJK, FrameSolver, FrameLoadCases, FrameDesign, FrameOverallReport, FrameResponseSpectrum } = globalThis;
if (!FrameYJK || !FrameSolver || !FrameLoadCases) {
  console.error("FAIL: 依赖模块加载失败");
  process.exit(2);
}

let nPass = 0, nFail = 0;
function check(name, cond, detail) {
  if (cond) { nPass++; console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

function solveCase(compiled, caseId) {
  const bucket = compiled.loadCaseStore[caseId] || { memLoads: {}, nodeLoads: {}, areaLoads: {} };
  return FrameSolver.solve({
    model: compiled.model,
    NSUB: 4, AMESH: 2,
    memMat: compiled.memMat,
    memSec: compiled.memSec,
    memStiff: compiled.memStiff,
    memDiv: compiled.memDiv,
    memLoads: bucket.memLoads,
    nodeLoads: bucket.nodeLoads,
    areaMat: compiled.areaMat,
    areaSec: compiled.areaSec,
    areaDiv: compiled.areaDiv,
    areaLoads: bucket.areaLoads
  });
}

console.log("FrameLab YJK 内核与编译器验证 (FrameYJK " + FrameYJK.version + ")");

// ==================== Case 1：3 层 2x2 跨框架 + 45° 双向板导荷守恒 ====================
console.log("\n## Case 1：默认 3 层 2x2 框架编译与静力平衡");
{
  const proj = FrameYJK.createDefaultProject({
    xSpacings: [8, 4], ySpacings: [6, 5], stories: 3,
    firstHeight: 4.2, typicalHeight: 3.6,
    slabD: -5.0, slabL: -2.0, slabLoadMode: "twoWay"
  });
  const c = FrameYJK.compile(proj);
  // 节点数：3x3 = 9 点/层 × (3+1) 标高 = 36 个节点（柱上下共节点，无重节点）
  check("节点连续合并无重复", c.model.nodes.length === 36, "nNodes=" + c.model.nodes.length);
  // 杆件数：每层 9 柱 + 12 梁 = 21 根 × 3 层 = 63 根
  check("柱梁展开数量正确", c.model.members.length === 63, "nMembers=" + c.model.members.length);
  check("storyMeta 生成 3 个自然层", c.storyMeta.stories.length === 3 && Math.abs(c.storyMeta.stories[2].topElev - 11.4) < 1e-6,
    "topElev=" + c.storyMeta.stories[2].topElev);

  // 总面积 = (8+4)*(6+5) = 132 m² × 3 层 = 396 m²
  const expectD = 132 * 3 * 5.0; // 1980 kN
  const expectL = 132 * 3 * 2.0; // 792 kN
  check("恒载导荷总量精确守恒", Math.abs(c.stats.slabLoadTotalD - expectD) < 1e-3,
    "got=" + c.stats.slabLoadTotalD + " expect=" + expectD);
  check("活载导荷总量精确守恒", Math.abs(c.stats.slabLoadTotalL - expectL) < 1e-3,
    "got=" + c.stats.slabLoadTotalL + " expect=" + expectL);

  const anaD = solveCase(c, "D");
  check("D 工况 3D 求解成功", anaD.ok && anaD.is3D, "maxDisp=" + (anaD.res.maxDisp || 0).toFixed(3) + "mm");
  check("D 工况基底竖向反力 = 总楼面恒载 (误差 < 0.01%)",
    Math.abs(anaD.reactions.rz - expectD) / expectD < 1e-4,
    "Rz=" + anaD.reactions.rz.toFixed(3) + " expect=" + expectD.toFixed(3));

  const anaL = solveCase(c, "L");
  check("L 工况基底竖向反力 = 总楼面活载 (误差 < 0.01%)",
    Math.abs(anaL.reactions.rz - expectL) / expectL < 1e-4,
    "Rz=" + anaL.reactions.rz.toFixed(3) + " expect=" + expectL.toFixed(3));
}

// ==================== Case 2：单向板与 femShell 导荷守恒 ====================
console.log("\n## Case 2：单向板 (oneWayX / oneWayY) 与有限元壳板 (femShell)");
{
  for (const mode of ["oneWayX", "oneWayY", "femShell"]) {
    const proj = FrameYJK.createDefaultProject({
      xSpacings: [6], ySpacings: [4], stories: 1, firstHeight: 4.0,
      slabD: -6.0, slabL: -3.0, slabLoadMode: mode
    });
    const c = FrameYJK.compile(proj);
    const ana = solveCase(c, "D");
    const expect = 6 * 4 * 6.0; // 144 kN
    check("loadMode=" + mode + " 求解成功且反力守恒",
      ana.ok && Math.abs(ana.reactions.rz - expect) / expect < 1e-4,
      "Rz=" + ana.reactions.rz.toFixed(3) + " areas=" + c.model.areas.length);
  }
}

// ==================== Case 3：空间层 AnchorRef 随层高动态联动 ====================
console.log("\n## Case 3：空间层屋盖网架 AnchorRef 随下部层高自动联动");
{
  const proj = FrameYJK.createDefaultProject({
    xSpacings: [6], ySpacings: [6], stories: 2, firstHeight: 4.0, typicalHeight: 3.5,
    slabD: -4.0, slabL: -1.5
  });
  // 在 2F 四根柱顶之上建立一个金字塔空间屋盖（顶点在 (3, 3, 10.5)）
  const apex = FrameYJK.addSpaceNode(proj, 3, 3, 10.5, null);
  const sf2 = FrameYJK.stdFloorById(proj, proj.storyAssembly[1].stdFloorId);
  sf2.nodes.forEach((sn) => {
    FrameYJK.addSpaceMember(
      proj,
      { kind: "story", storyId: "ST2", stdNodeId: sn.id, zEnd: "top", dz: 0 },
      { kind: "space", nodeId: apex.id },
      { kind: "brace" }
    );
  });
  proj.spaceLayer.nodeLoads.D[apex.id] = { fx: 10, fy: 0, fz: -40, mx: 0, my: 0, mz: 0 };

  const c1 = FrameYJK.compile(proj);
  const ana1 = solveCase(c1, "D");
  const expectRz = 36 * 2 * 4.0 + 40; // 两层楼板 + 顶点 40kN = 328 kN
  check("含屋顶空间网架求解成功且竖向反力守恒",
    ana1.ok && Math.abs(ana1.reactions.rz - expectRz) < 0.05 && Math.abs(ana1.reactions.rx + 10) < 0.05,
    "Rz=" + ana1.reactions.rz.toFixed(2) + " Rx=" + ana1.reactions.rx.toFixed(2));
  check("空间层构件标记 isSpace=true",
    c1.storyMeta.spaceMemberIds.length === 4 && c1.storyMeta.spaceNodeIds.length === 1,
    "spaceM=" + c1.storyMeta.spaceMemberIds.length);

  // 修改首层层高 4.0 -> 5.0m，重新编译，检查空间网架支座是否自动升高到 z=8.5m 且仍严格共节点
  proj.storyAssembly[0].height = 5.0;
  const c2 = FrameYJK.compile(proj);
  const spMid = c2.storyMeta.spaceMemberIds[0];
  const spM = c2.model.members.find((m) => m.id === spMid);
  const nA = c2.model.nodes.find((n) => n.id === spM.a);
  const ana2 = solveCase(c2, "D");
  check("调整首层层高后 AnchorRef 自动跟踪至 z=8.5m 并共节点",
    Math.abs(nA.z - 8.5) < 1e-6 && ana2.ok && Math.abs(ana2.reactions.rz - expectRz) < 0.05,
    "anchorZ=" + nA.z + " Rz=" + ana2.reactions.rz.toFixed(2));
}

// ==================== Case 4：单构件从标准层脱离至空间层 ====================
console.log("\n## Case 4：单构件脱离至空间层（不影响同标准层其他楼层）");
{
  const proj = FrameYJK.createDefaultProject({
    xSpacings: [6], ySpacings: [6], stories: 3, firstHeight: 4.0, typicalHeight: 3.6,
    slabD: -5.0, slabL: -2.0
  });
  const c1 = FrameYJK.compile(proj);
  // 找一根 2F 的梁（属于 SF2，2F 和 3F 共用）
  const beam2F = c1.model.members.find((m) => {
    const cm = c1.compileMap.members[m.id];
    return cm && cm.source === "stdBeam" && cm.storyId === "ST2";
  });
  const spm = FrameYJK.detachMemberToSpace(proj, c1.compileMap, beam2F.id);
  const c2 = FrameYJK.compile(proj);
  check("脱离成功且总杆件数不变",
    !!spm && c2.model.members.length === c1.model.members.length && c2.storyMeta.spaceMemberIds.length === 1,
    "before=" + c1.model.members.length + " after=" + c2.model.members.length + " spaceM=" + c2.storyMeta.spaceMemberIds.length);
  const beam3FCount = c2.model.members.filter((m) => {
    const cm = c2.compileMap.members[m.id];
    return cm && cm.source === "stdBeam" && cm.storyId === "ST3";
  }).length;
  check("3F 仍保留完整 4 根标准层梁", beam3FCount === 4, "3F beams=" + beam3FCount);
}

// ==================== Case 5：自由 3D 模型逆向归并 → YJK（空间层零丢失 + 往返求解一致） ====================
console.log("\n## Case 5：自由 3D 模型（框架+剪力墙+跨层斜撑+屋顶网架）逆向转 YJK 与往返等价");
{
  // 先构造一个复杂自由 3D 模型（3 层框架 + 1 片竖向剪力墙 + 1 根跨两层斜撑 + 屋顶网架）
  const projOrig = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6], stories: 3, firstHeight: 4.0, typicalHeight: 3.6,
    slabD: 0, slabL: 0 // 用纯杆/节点荷载以便精确比对往返
  });
  // 给 2F/3F 共用的标准层加 1 片剪力墙和均布梁荷载
  const sf1 = FrameYJK.stdFloorById(projOrig, "SF1");
  const sf2 = FrameYJK.stdFloorById(projOrig, "SF2");
  sf1.slabs = []; sf2.slabs = [];
  FrameYJK.addStdWall(sf1, sf1.nodes[0].id, sf1.nodes[1].id, { t: 0.25 });
  sf1.beams.forEach((b) => { b.loads.D = [{ type: "udl", q: -15 }]; });
  sf2.beams.forEach((b) => { b.loads.D = [{ type: "udl", q: -12 }]; });
  // 屋顶网架（顶点在 z=14m，不在任何自然层标高）
  const apex = FrameYJK.addSpaceNode(projOrig, 6, 3, 14.0, null);
  sf2.nodes.forEach((sn) => {
    FrameYJK.addSpaceMember(projOrig,
      { kind: "story", storyId: "ST3", stdNodeId: sn.id, zEnd: "top", dz: 0 },
      { kind: "space", nodeId: apex.id },
      { kind: "brace" }
    );
  });
  // 跨两层斜撑（从 1F 底到 2F 顶，不满足单层规则，应自动收入空间层）
  FrameYJK.addSpaceMember(projOrig,
    { kind: "story", storyId: "ST1", stdNodeId: sf1.nodes[0].id, zEnd: "bot", dz: 0 },
    { kind: "story", storyId: "ST2", stdNodeId: sf2.nodes[sf2.nodes.length - 1].id, zEnd: "top", dz: 0 },
    { kind: "brace" }
  );
  projOrig.spaceLayer.nodeLoads.D[apex.id] = { fx: 20, fy: 10, fz: -50, mx: 0, my: 0, mz: 0 };

  const freeBaked = FrameYJK.compile(projOrig);
  // 删除 storyMeta，模拟纯自由 SAP2000 3D 模型
  const pureFreeState = {
    model: Object.assign({}, freeBaked.model, { storyMeta: undefined }),
    memMat: freeBaked.memMat,
    memSec: freeBaked.memSec,
    memRebar: freeBaked.memRebar,
    memStiff: freeBaked.memStiff,
    memDesignKind: freeBaked.memDesignKind,
    areaMat: freeBaked.areaMat,
    areaSec: freeBaked.areaSec,
    areaRebar: freeBaked.areaRebar,
    loadCaseStore: freeBaked.loadCaseStore
  };

  const anaOrig = solveCase(freeBaked, "D");
  const rev = FrameYJK.fromFreeModel(pureFreeState);
  check("逆向识别 3 个自然层", rev.summary.nStories === 3, "stories=" + rev.summary.nStories);
  check("2F 与 3F 同构自动合并为同一标准层 (共 2 个标准层)",
    rev.summary.nStdFloors === 2, "stdFloors=" + rev.summary.nStdFloors);
  check("屋顶网架 (6 杆) + 跨层斜撑 (1 杆) 自动收入空间层",
    rev.summary.nSpaceMembers === 7 && rev.summary.nSpaceNodes === 1,
    "spaceM=" + rev.summary.nSpaceMembers + " spaceN=" + rev.summary.nSpaceNodes);
  check("空间层端点自动建立 AnchorRef 锚定到楼层",
    rev.yjkProject.spaceLayer.members.every((sm) => sm.aRef.kind === "story" || sm.bRef.kind === "story"),
    "anchors ok");

  const recompiled = FrameYJK.compile(rev.yjkProject);
  const anaRecomp = solveCase(recompiled, "D");
  check("往返重编译节点/杆件/面数零丢失",
    recompiled.model.nodes.length === freeBaked.model.nodes.length &&
    recompiled.model.members.length === freeBaked.model.members.length &&
    recompiled.model.areas.length === freeBaked.model.areas.length,
    `N:${recompiled.model.nodes.length}/${freeBaked.model.nodes.length} M:${recompiled.model.members.length}/${freeBaked.model.members.length} A:${recompiled.model.areas.length}/${freeBaked.model.areas.length}`);
  const dispErr = Math.abs(anaRecomp.res.maxDisp - anaOrig.res.maxDisp) / Math.max(anaOrig.res.maxDisp, 1e-9);
  const rzErr = Math.abs(anaRecomp.reactions.rz - anaOrig.reactions.rz) / Math.max(Math.abs(anaOrig.reactions.rz), 1e-9);
  const rxErr = Math.abs(anaRecomp.reactions.rx - anaOrig.reactions.rx) / Math.max(Math.abs(anaOrig.reactions.rx), 1e-9);
  check("往返求解最大位移与基底反力完全等价 (误差 < 1e-4)",
    anaRecomp.ok && dispErr < 1e-4 && rzErr < 1e-4 && rxErr < 1e-4,
    `dispErr=${dispErr.toExponential(2)} rzErr=${rzErr.toExponential(2)} rxErr=${rxErr.toExponential(2)}`);
}

// ==================== Case 6：3D 刚性楼板隔板约束 (Diaphragm) 运动学与反应谱联动 ====================
console.log("\n## Case 6：3D 刚性楼板 (Diaphragm) 运动学刚体检验 + 反应谱联动");
{
  const projRigid = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6, 6], stories: 2, firstHeight: 4.0, typicalHeight: 3.6,
    slabD: -5.0, slabL: -2.0, slabAssumption: "rigid"
  });
  // 在 2F 单角点施加偏心水平集中荷载 Fx = 100 kN（强迫产生平动 + 扭转）
  const sf2 = FrameYJK.stdFloorById(projRigid, projRigid.storyAssembly[1].stdFloorId);
  sf2.nodeLoads.Wx[sf2.nodes[0].id] = { fx: 100, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 };

  const cRigid = FrameYJK.compile(projRigid);
  const anaW = solveCase(cRigid, "Wx");
  const anaD = solveCase(cRigid, "D");
  check("刚性楼板偏心水平荷载 3D 求解成功且基底水平反力守恒",
    anaW.ok && Math.abs(anaW.reactions.rx + 100) < 0.05,
    "Rx=" + anaW.reactions.rx.toFixed(3));

  // 检查 2F 所有楼层节点严格满足平面刚体运动学：ux_i = ux_0 - (y_i - y_0)*rz_0, uy_i = uy_0 + (x_i - x_0)*rz_0
  const st2Nodes = cRigid.storyMeta.stories[1].nodeIds.map((id) => cRigid.model.nodes.find((n) => n.id === id));
  const mNode = st2Nodes[0];
  const gm = anaW.idx[mNode.id];
  const uxm = anaW.u[6 * gm], uym = anaW.u[6 * gm + 1], rzm = anaW.u[6 * gm + 5];
  let maxKinErr = 0;
  let maxU = 0;
  st2Nodes.forEach((n) => {
    const g = anaW.idx[n.id];
    const ux = anaW.u[6 * g], uy = anaW.u[6 * g + 1];
    maxU = Math.max(maxU, Math.hypot(ux, uy));
    const ex = ux - (uxm - (n.y - mNode.y) * rzm);
    const ey = uy - (uym + (n.x - mNode.x) * rzm);
    maxKinErr = Math.max(maxKinErr, Math.hypot(ex, ey));
  });
  check("2F 全楼节点满足平面刚体运动学 (相对误差 < 1e-3)",
    maxU > 1e-6 && (maxKinErr / maxU) < 1e-3,
    "kinRelErr=" + (maxKinErr / Math.max(maxU, 1e-12)).toExponential(2));

  // 确认竖向自由度 uz 保持自由（重力下梁跨中存在正常挠度）
  check("刚性楼板不锁死竖向变形 uz (重力下正常弯曲)",
    anaD.ok && anaD.res.maxDisp > 0.1 && Math.abs(anaD.reactions.rz - 144 * 2 * 5) < 0.1,
    "maxDispD=" + anaD.res.maxDisp.toFixed(3) + "mm");

  // 检验 response_spectrum.js 在刚性楼板模型下正常求解 3D 模态与 CQC
  const rs = FrameResponseSpectrum.run({
    model: cRigid.model, NSUB: 2, AMESH: 1,
    memMat: cRigid.memMat, memSec: cRigid.memSec, memStiff: cRigid.memStiff, memDiv: cRigid.memDiv,
    areaMat: cRigid.areaMat, areaSec: cRigid.areaSec, areaDiv: cRigid.areaDiv,
    loadCaseStore: cRigid.loadCaseStore,
    cfg: { nModes: 6, method: "CQC", intensity: 7, siteClass: "II", seismicGroup: 1 }
  });
  check("刚性楼板模型 3D 振型分解反应谱 (CQC) 求解成功",
    rs && rs.ok && rs.modes && rs.modes.length >= 3 && rs.modes[0].T > 0.05,
    "T1=" + (rs && rs.modes && rs.modes[0] ? rs.modes[0].T.toFixed(4) + "s" : "fail"));
}

// ==================== Case 7：overall_report.js & design.js 优先消费 storyMeta 与空间层分列 ====================
console.log("\n## Case 7：综合指标报表与设计模块读取 storyMeta（不被空间层顶点干扰层数）");
{
  const proj = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6, 6], stories: 3, firstHeight: 4.2, typicalHeight: 3.6,
    slabD: -5.0, slabL: -2.0, slabAssumption: "rigid"
  });
  // 添加屋顶空间网架（顶点 z = 15.0m，高于 3F 顶标高 11.4m）
  const apex = FrameYJK.addSpaceNode(proj, 6, 6, 15.0, null);
  const sf2 = FrameYJK.stdFloorById(proj, proj.storyAssembly[2].stdFloorId);
  sf2.nodes.forEach((sn) => {
    FrameYJK.addSpaceMember(proj,
      { kind: "story", storyId: "ST3", stdNodeId: sn.id, zEnd: "top", dz: 0 },
      { kind: "space", nodeId: apex.id },
      { kind: "brace", mat: FrameYJK.DEFAULT_MAT_STEEL, sec: FrameYJK.DEFAULT_BRACE_SEC }
    );
  });
  sf2.nodeLoads.Wx[sf2.nodes[0].id] = { fx: 30, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 };

  const c = FrameYJK.compile(proj);
  const baseCtx = {
    model: c.model, NSUB: 3, AMESH: 2,
    memMat: c.memMat, memSec: c.memSec, memStiff: c.memStiff, memDiv: c.memDiv,
    areaMat: c.areaMat, areaSec: c.areaSec, areaDiv: c.areaDiv
  };
  const solved = FrameLoadCases.solveAllCases(FrameSolver.solve, baseCtx, c.loadCaseStore, { autoSelfWeight: true });
  const combos = FrameLoadCases.generateCombos(solved.activeIds, "GB55001");
  const ana0 = FrameLoadCases.combineAnas(solved.caseAnas, combos[0].factors, solved.template);
  const des = FrameDesign.runDesign({
    model: c.model, memMat: c.memMat, memSec: c.memSec, memRebar: c.memRebar, memDesignKind: c.memDesignKind,
    ana: ana0, caseAnas: solved.caseAnas, combos: combos, codeConc: "GB50010-2010", codeSteel: "GB50017-2017"
  });
  const rep = FrameOverallReport.evaluate({
    model: c.model, dim: "3d",
    memMat: c.memMat, memSec: c.memSec, memRebar: c.memRebar, memDesignKind: c.memDesignKind,
    areaMat: c.areaMat, areaSec: c.areaSec,
    loadCaseStore: c.loadCaseStore, caseAnas: solved.caseAnas, combos: combos,
    ana: ana0, designRes: des, cfg: FrameOverallReport.defaultConfig()
  });
  const html = FrameOverallReport.renderHtml(rep, { reportMode: "detail" });
  const txt = FrameOverallReport.toYjkPlainText(rep);

  check("design.storyDrift 严格按 3 个自然层计算（不被 15m 空间顶点误判为第 4 层）",
    Array.isArray(des.stories) && des.stories.length === 3 && des.stories[2].name === "3F",
    "driftStories=" + (des.stories && des.stories.length));
  check("overall_report.geometry.stories === 3 且独立记录空间层 9 根型钢杆件",
    rep.geometry.stories === 3 && rep.spaceLayerStats && rep.spaceLayerStats.hasSpace &&
    rep.spaceLayerStats.nMembers === 9 && rep.spaceLayerStats.steelKg > 0,
    "stories=" + rep.geometry.stories + " spM=" + (rep.spaceLayerStats && rep.spaceLayerStats.nMembers) + " steelKg=" + (rep.spaceLayerStats && rep.spaceLayerStats.steelKg.toFixed(0)));
  check("综合指标 HTML 与文本报告包含空间层分列统计",
    html.includes("空间层构件分列统计") && txt.includes("YJK 自然层元数据"),
    "html+txt ok");
}

console.log(`\n汇总：${nPass} PASS / ${nFail} FAIL`);
process.exit(nFail > 0 ? 1 : 0);
