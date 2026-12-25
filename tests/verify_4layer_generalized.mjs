import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const FL = require("../headless.js");
const { FrameYJK, FrameSolver, FrameModelCheck } = FL;

console.log("=== 1. 严格 L1 -> L2 -> L3 -> L4 单向编译、replace 保板导荷、L4 打断继承与模型/荷载分场元数据 ===");
{
  const proj = FrameYJK.createDefaultProject();
  proj.autoSlabSelfWeight = true;
  proj.grids = [FrameYJK.createGrid({ id: "G1", xSpacings: [6], ySpacings: [6] })];
  proj.stdFloors = [FrameYJK.createEmptyStdFloor("SF1", "标准层1", 3.6)];
  const sf = proj.stdFloors[0];
  FrameYJK.populateStdFloorFromGrid(proj, sf.id, {
    addColumns: true, addBeams: true, addSlabs: true,
    slabD: -3.0, slabL: -2.0, slabT: 0.12
  });
  // 给标准层梁 bm0 加一条自身墙线载 -8 kN/m
  const bm0 = sf.beams[0];
  bm0.loads.D.push({ type: "udl", q: -8 });
  const n00 = sf.nodes.find((n) => Math.abs(n.x) < 1e-3 && Math.abs(n.y) < 1e-3);
  const n60 = sf.nodes.find((n) => Math.abs(n.x - 6) < 1e-3 && Math.abs(n.y) < 1e-3);
  const wall1 = FrameYJK.addStdWall(sf, n00.id, n60.id, { t: 0.25 });

  proj.storyAssembly = [
    { id: "ST1", storyNo: 1, name: "1F", stdFloorId: sf.id, height: 3.6, exclusions: { columns: [], beams: [], walls: [], braces: [], slabs: [] } },
    { id: "ST2", storyNo: 2, name: "2F", stdFloorId: sf.id, height: 3.6, exclusions: { columns: [], beams: [], walls: [], braces: [], slabs: [] } },
    { id: "ST3", storyNo: 3, name: "3F", stdFloorId: sf.id, height: 3.6, exclusions: { columns: [], beams: [], walls: [], braces: [], slabs: [] } }
  ];
  FrameYJK.computeStoryElevations(proj);

  const sl0 = sf.slabs[0];
  // 2F bm0：覆写截面/材质/释放 + 用 replace 替换自身墙线载为 -20 kN/m（但 L4.1 仍必须保留 45° 板导荷！）
  FrameYJK.setStoryMemberOverride(proj, "ST2", bm0.id, {
    sec: { type: "rect", b: 0.35, h: 0.70 },
    mat: { label: "C40", E: 3.25e7, nu: 0.2, rho: 25 },
    releaseA: true, releaseB: true
  });
  FrameYJK.setStoryMemberLoadOverride(proj, "ST2", bm0.id, "D", [{ type: "udl", q: -20 }], "replace");

  // 2F 楼板：改厚 180mm + 改面载 D=-6, L=-5；3F 楼板：单层切换 femShell (h=150mm)
  FrameYJK.setStorySlabOverride(proj, "ST2", sl0.id, { t: 0.18, loads: { D: -6.0, L: -5.0 } });
  FrameYJK.setStorySlabOverride(proj, "ST3", sl0.id, { t: 0.15, loadMode: "femShell" });
  FrameYJK.setStoryWallOverride(proj, "ST2", wall1.id, { t: 0.35 });

  // Layer 2 空间节点落于 2F bm0 中点 -> 触发 Layer 4 自动打断
  const bmNA = sf.nodes.find((n) => n.id === bm0.a);
  const bmNB = sf.nodes.find((n) => n.id === bm0.b);
  const spNode = FrameYJK.addSpaceNode(proj, 0.5 * (bmNA.x + bmNB.x), 0.5 * (bmNA.y + bmNB.y), 7.2, null);
  FrameYJK.addSpaceMember(proj, { kind: "space", nodeId: spNode.id }, { kind: "story", storyId: "ST3", stdNodeId: bm0.a, zEnd: "top", dz: 0 }, { kind: "brace" });

  const projRT = FrameYJK.normalizeProject(JSON.parse(JSON.stringify(proj)));
  const res = FrameYJK.compile(projRT, { tol: 1e-3, splitTol: 0.01 });

  const findMems = (stId, itemId) =>
    res.model.members.filter((m) => {
      const ci = res.compileMap.members[m.id];
      return ci && ci.storyId === stId && ci.itemId === itemId;
    });
  const m1F = findMems("ST1", bm0.id);
  const m2F = findMems("ST2", bm0.id);
  const m3F = findMems("ST3", bm0.id);

  assert.equal(m1F.length, 1);
  assert.equal(m2F.length, 2, "2F 梁应被 Layer 4 空间节点打断为 2 段");
  assert.equal(m3F.length, 1);

  // 验证 2F bm0 使用 replace 后：自身荷载为 -20 kN/m（共 -120 kN），且仍完整保留了 2F 45° 板导荷（_fromSlab，三角形合力 94.5 kN）！
  const integrateLoads = (mids) => {
    let tot = 0, hasSlab = false;
    for (const seg of mids) {
      const nA = res.model.nodes.find((n) => n.id === seg.a);
      const nB = res.model.nodes.find((n) => n.id === seg.b);
      const L = Math.hypot(nB.x - nA.x, nB.y - nA.y, nB.z - nA.z);
      for (const ld of (res.loadCaseStore.D.memLoads[seg.id] || [])) {
        if (ld._fromSlab) { hasSlab = true; }
        if (ld.type === "udl") { tot += ld.q * L; }
        else if (ld.type === "trap") { tot += 0.5 * (ld.q1 + ld.q2) * (ld.d - ld.c); }
        else if (ld.type === "point") { tot += ld.P; }
      }
    }
    return { tot, hasSlab };
  };
  const int2F = integrateLoads(m2F);
  assert.equal(int2F.hasSlab, true, "严格 L3->L4 顺序下，replace 杆载不得冲掉 L4.1 45° 楼板导荷");
  // 2F 板总恒载 = (-6 - 4.5)*36 = -378 kN, 4 边均分 -> 每边 -94.5 kN; 自身 replace -20*6 = -120 kN => 总计 -214.5 kN
  assert.ok(Math.abs(int2F.tot - (-214.5)) < 0.2, `2F bm0 D 荷载合力应为 -214.5 kN (replace -120 + 板导荷 -94.5), 实际 ${int2F.tot}`);

  // 验证建模/荷载分场标记与汇总清单
  const ci2F0 = res.compileMap.members[m2F[0].id];
  assert.equal(ci2F0.l3Override.hasModelOverride, true);
  assert.equal(ci2F0.l3Override.hasLoadOverride, true);
  assert.equal(ci2F0.l4Split, true);
  assert.equal(res.memReleases[m2F[0].id]?.startM, true);
  assert.equal(res.memReleases[m2F[0].id]?.endM, undefined);
  assert.equal(res.memReleases[m2F[1].id]?.endM, true);

  const sum = FrameYJK.getStoryOverridesSummary(projRT);
  assert.ok(sum.modelCount >= 4 && sum.loadCount >= 2, `汇总应分列建模(${sum.modelCount})与荷载(${sum.loadCount})`);
  assert.ok(sum.items.some((x) => x.scope === "model" && x.diffText.includes("350×700")), "建模差异应含 原值→现值");
  console.log("  PASS: 严格 L1->L2->L3->L4 顺序、replace 保留板导荷、打断继承与分场清单全部通过");
}

console.log("=== 2. 高级次级影响①：空间节点/柱落入 2D 四边形壳面内部 -> us×vs 自动共节点 + 3D 求解精确平衡 ===");
{
  const proj = FrameYJK.createDefaultProject();
  proj.autoSlabSelfWeight = false;
  proj.grids = [FrameYJK.createGrid({ id: "G1", xSpacings: [6], ySpacings: [6] })];
  proj.stdFloors = [FrameYJK.createEmptyStdFloor("SF1", "标准层1", 3.6)];
  const sf = proj.stdFloors[0];
  FrameYJK.populateStdFloorFromGrid(proj, sf.id, {
    addColumns: true, addBeams: true, addSlabs: true,
    slabD: 0, slabL: 0, slabT: 0.15, slabLoadMode: "femShell"
  });
  proj.storyAssembly = [
    { id: "ST1", storyNo: 1, name: "1F", stdFloorId: sf.id, height: 3.6, slabAssumption: "elastic", exclusions: { columns: [], beams: [], walls: [], braces: [], slabs: [] } }
  ];
  FrameYJK.computeStoryElevations(proj);

  // 在 6m×6m femShell 楼板正内部 (2.4, 3.0, 3.6) 放一个空间节点并施加 -100 kN 竖向集中荷载（模拟板上立柱/设备底座）
  const spIn = FrameYJK.addSpaceNode(proj, 2.4, 3.0, 3.6, null);
  proj.spaceLayer.nodeLoads.D[spIn.id] = { fx: 0, fy: 0, fz: -100, mx: 0, my: 0, mz: 0 };

  const comp = FrameYJK.compile(proj, { tol: 1e-3, splitTol: 0.01 });
  const nMap = {};
  comp.model.nodes.forEach((n) => { nMap[n.id] = n; });
  const plan = FrameSolver.buildConformingMeshPlan(
    comp.model,
    (id) => nMap[id],
    (n) => [n.x, n.y, n.z],
    () => ({ nx: 4, ny: 4, hmaxUsed: 1.5 }),
    () => 1
  );
  assert.equal(plan.interiorNodeConforms.length, 1, "应识别到 1 处空间节点落入 femShell 内部");
  assert.ok(Math.abs(plan.interiorNodeConforms[0].u - 0.4) < 1e-4 && Math.abs(plan.interiorNodeConforms[0].v - 0.5) < 1e-4, "双线性逆映射应精确得到 (u=0.4, v=0.5)");

  // 运行真 3D 求解，验证无奇异、内部节点有效下挠且支座总反力 Rz = +100 kN 严格平衡！
  const ana = FrameSolver.solve({
    model: comp.model,
    dim: "3d", NSUB: 1, HMAX: 1.5,
    memMat: comp.memMat, memSec: comp.memSec,
    areaMat: comp.areaMat, areaSec: comp.areaSec,
    nodeLoads: comp.loadCaseStore.D.nodeLoads,
    memLoads: comp.loadCaseStore.D.memLoads,
    areaLoads: comp.loadCaseStore.D.areaLoads,
    autoSelfWeight: false
  });
  assert.ok(ana && !ana.err, `3D 壳内落点求解不得失败: ${ana && ana.err}`);
  const spNid = comp.compileMap.spaceNodes[spIn.id];
  const spIdx = ana.idx[spNid];
  const uzMm = ana.u[6 * spIdx + 2] * 1000;
  assert.ok(uzMm < -0.1 && uzMm > -50, `板内落点竖向挠度应合理向下 (实际 ${uzMm.toFixed(3)} mm)`);
  const sumRz = ana.reactions ? (ana.reactions.rz || 0) : 0;
  assert.ok(Math.abs(sumRz - 100) < 1e-4, `基底总竖向反力应精确平衡 100 kN (实际 ${sumRz.toFixed(6)})`);
  // 同时验证 GEO-12 精准识别该壳内共节点
  const rptIn = FrameModelCheck.checkAll({
    D: { modelMode: "yjk", dim: "3d", autoSelfWeight: false },
    model: comp.model,
    memMat: comp.memMat, memSec: comp.memSec, memReleases: comp.memReleases, memEcc: comp.memEcc,
    areaMat: comp.areaMat, areaSec: comp.areaSec,
    loadCaseStore: comp.loadCaseStore,
    yjkProject: proj,
    yjkCompileMap: comp.compileMap,
    loadCombos: []
  });
  assert.ok((rptIn.issues || []).some((it) => it.code === "GEO-12"), "应触发 GEO-12 壳面内部落点共节点确认");
  console.log(`  PASS: 2D 壳面内部落点自动共节点 (u=0.4, v=0.5), 挠度=${uzMm.toFixed(3)}mm, 基底反力 Rz=${sumRz.toFixed(4)}kN`);
}

console.log("=== 3. 高级次级影响②：单层删板把楼面切为两翼 -> 刚性隔板按连通分量分岛 + 检查规则 GEO-09~12 / PROP-05 / LOAD-08 / L4-AUDIT ===");
{
  const proj = FrameYJK.createDefaultProject();
  proj.autoSlabSelfWeight = true;
  proj.grids = [FrameYJK.createGrid({ id: "G1", xSpacings: [6, 6, 6], ySpacings: [6] })];
  proj.stdFloors = [FrameYJK.createEmptyStdFloor("SF1", "标准层1", 3.6)];
  const sf = proj.stdFloors[0];
  FrameYJK.populateStdFloorFromGrid(proj, sf.id, {
    addColumns: true, addBeams: true, addSlabs: true,
    slabD: -3.0, slabL: -2.0, slabT: 0.12
  });
  proj.storyAssembly = [
    { id: "ST1", storyNo: 1, name: "1F", stdFloorId: sf.id, height: 3.6, slabAssumption: "rigid", exclusions: { columns: [], beams: [], walls: [], braces: [], slabs: [] } },
    { id: "ST2", storyNo: 2, name: "2F", stdFloorId: sf.id, height: 3.6, slabAssumption: "rigid", exclusions: { columns: [], beams: [], walls: [], braces: [], slabs: [] } }
  ];
  FrameYJK.computeStoryElevations(proj);

  // 按 X 坐标排序找到中间跨楼板（x in [6,12]）
  const nByIdSf = {};
  sf.nodes.forEach((n) => { nByIdSf[n.id] = n; });
  const slabsSorted = sf.slabs.slice().sort((a, b) => {
    const cxA = a.nodeIds.reduce((s, id) => s + nByIdSf[id].x, 0) / a.nodeIds.length;
    const cxB = b.nodeIds.reduce((s, id) => s + nByIdSf[id].x, 0) / b.nodeIds.length;
    return cxA - cxB;
  });
  assert.equal(slabsSorted.length, 3, "应有 3 块并排楼板");
  const midSlab = slabsSorted[1];

  // 仅在 2F 排除中间楼板 -> 2F 分裂为左右 2 个不连通板岛；1F 仍保持 1 个整层隔板
  FrameYJK.toggleStoryItemExclusion(proj, "ST2", "slabs", midSlab.id, true);

  // 额外制造触发各项四层专项检查规则的场景：
  // 1) PROP-05: 2F 某柱截面骤减 > 25% 且柱顶铰接
  const col0 = sf.columns[0];
  FrameYJK.setStoryMemberOverride(proj, "ST2", col0.id, { sec: { type: "rect", b: 0.25, h: 0.25 }, releaseB: true });
  // 2) LOAD-08: 2F 某梁 replace 清空荷载 + 单层删去 1F 一根边梁
  FrameYJK.setStoryMemberLoadOverride(proj, "ST2", sf.beams[0].id, "D", [], "replace");
  FrameYJK.toggleStoryItemExclusion(proj, "ST1", "beams", sf.beams[1].id, true);
  // 3) GEO-10: 塞入一条孤儿 Layer 3 覆写（指向不存在的 ST99:B99）
  proj.storyOverrides.members["ST99:B99"] = { sec: { type: "rect", b: 0.3, h: 0.6 } };
  // 4) GEO-09: 在 2F 排除 colLast 及其相邻梁，同时把空间杆锚定到该角节点
  const lastCol = sf.columns[sf.columns.length - 1];
  FrameYJK.toggleStoryItemExclusion(proj, "ST2", "columns", lastCol.id, true);
  sf.beams.forEach((b) => {
    if (b.a === lastCol.nodeId || b.b === lastCol.nodeId) {
      FrameYJK.toggleStoryItemExclusion(proj, "ST2", "beams", b.id, true);
    }
  });
  const spTop = FrameYJK.addSpaceNode(proj, 20, 6, 9.0, null);
  FrameYJK.addSpaceMember(proj, { kind: "story", storyId: "ST2", stdNodeId: lastCol.nodeId, zEnd: "top", dz: 0 }, { kind: "space", nodeId: spTop.id }, { kind: "brace" });

  const comp = FrameYJK.compile(proj, { tol: 1e-3, splitTol: 0.01 });
  const d1 = comp.storyMeta.diaphragms.filter((d) => d.storyId === "ST1");
  const d2 = comp.storyMeta.diaphragms.filter((d) => d.storyId === "ST2");
  assert.equal(d1.length, 1, "1F 未删板应保持 1 个完整刚性隔板");
  assert.equal(d2.length, 2, "2F 删去中间楼板后应自动拆分为 2 个独立刚性隔板（绝不跨空气连桥）");
  assert.equal(comp.compileMap.storyDiaphragmIslands.ST2.count, 2);
  // 确认 2F 两个岛屿无任何节点重叠
  const setA = new Set(d2[0].nodeIds);
  for (const nid of d2[1].nodeIds) {
    assert.equal(setA.has(nid), false, "2F 左右两个刚性隔板岛屿不得共享节点");
  }
  // 确认 excludedItems 包含 3D 幽灵轮廓供红虚线绘制
  assert.ok(comp.compileMap.excludedItems.some((e) => e.category === "slabs" && e.storyId === "ST2" && e.pts3.length >= 4), "excludedItems 应包含 2F 被排除楼板的 3D 轮廓");

  // 运行 model_check.js 自动体检，确认新增四层规则全部精准命中！
  const rpt = FrameModelCheck.checkAll({
    D: { modelMode: "yjk", dim: "3d", autoSelfWeight: true },
    model: comp.model,
    memMat: comp.memMat, memSec: comp.memSec, memReleases: comp.memReleases, memEcc: comp.memEcc,
    areaMat: comp.areaMat, areaSec: comp.areaSec,
    loadCaseStore: comp.loadCaseStore,
    yjkProject: proj,
    yjkCompileMap: comp.compileMap,
    loadCombos: []
  });
  const codes = new Set((rpt.issues || []).map((it) => it.code));
  assert.ok(codes.has("GEO-09"), "应触发 GEO-09 (Layer 3 排除导致 Layer 2 锚定失支)");
  assert.ok(codes.has("GEO-10"), "应触发 GEO-10 (孤儿 Layer 3 覆写)");
  assert.ok(codes.has("GEO-11"), "应触发 GEO-11 (2F 删板导致隔板分裂)");
  assert.ok(codes.has("PROP-05"), "应触发 PROP-05 (2F 柱截面骤减与柱铰接)");
  assert.ok(codes.has("LOAD-08"), "应触发 LOAD-08 (replace 清空荷载与单层删梁落空导荷)");
  assert.ok(codes.has("L4-AUDIT"), "应生成 L4-AUDIT 四层审图台账");
  assert.ok(rpt.l4Audit && rpt.l4Audit.excludedCount >= 3, "report.l4Audit 应输出结构化台账");

  // 验证一键清理孤儿覆写
  const cleaned = FrameYJK.cleanupOrphanStoryOverrides(proj);
  assert.equal(cleaned, 1, "cleanupOrphanStoryOverrides 应清理 1 条孤儿覆写");
  console.log("  PASS: 分岛刚性隔板 (1F=1岛, 2F=2岛零重叠) + GEO-09/10/11 + PROP-05 + LOAD-08 + L4-AUDIT 全命中");
}

console.log("\nALL PASS: verify_4layer_generalized.mjs");
