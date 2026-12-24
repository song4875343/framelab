import { createRequire } from "module";
const require = createRequire(import.meta.url);
const assert = require("assert");

const FrameSolver = require("../solver.js");
const FrameCompute = require("../compute_client.js");
const FrameOverallReport = require("../overall_report.js");
const FrameYJK = require("../yjk_model.js");

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log("  PASS:", name, detail ? `(${detail})` : "");
    pass++;
  } else {
    console.error("  FAIL:", name, detail ? `(${detail})` : "");
    fail++;
  }
}

console.log("=== 1. 总信息默认配置与计算控制信息页 ===");
const defCfg = FrameOverallReport.defaultConfig();
check("defaultConfig 包含 wallMeshHmax=1.0", defCfg.wallMeshHmax === 1.0, `got=${defCfg.wallMeshHmax}`);
check("defaultConfig 包含 slabMeshHmax=1.0", defCfg.slabMeshHmax === 1.0, `got=${defCfg.slabMeshHmax}`);

console.log("=== 2. buildAreaMeshPreview 与 solve 3D 细分完全等价（含超 900 DOF 大规模细网格） ===");
const fineModel = {
  nodes: [
    { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 3, x: 6, y: 6, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 4, x: 0, y: 6, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } }
  ],
  members: [],
  areas: [{ id: 1, nodes: [1, 2, 3, 4], etype: "shell" }]
};
const estFine = FrameCompute.estimateDof(fineModel, "3d", 1, 2, 0.5, {});
check("6x6 壳 @ HMAX=0.5m 超过 900 核心 DOF 阈值", estFine.coreDof > 900, `coreDof=${estFine.coreDof}`);
check("smart 模式下 shouldAutoSolve 返回 false（延迟求解）",
  FrameCompute.shouldAutoSolve(fineModel, "3d", "smart", 1, 2, 0.5, {}) === false);

const prevFine = FrameSolver.buildAreaMeshPreview({
  model: fineModel,
  HMAX: 0.5,
  AMESH: 2,
  areaDiv: {},
  areaSec: { 1: { t: 0.2, kind: "shell-thick" } }
});
check("延迟求解时 buildAreaMeshPreview 仍生成完整 12x12=144 壳子单元",
  prevFine.areaElems.length === 144 && prevFine.areaGrid[1].nx === 12 && prevFine.areaGrid[1].ny === 12,
  `elems=${prevFine.areaElems.length}, grid=${prevFine.areaGrid[1].nx}x${prevFine.areaGrid[1].ny}`);
check("preview 节点总数 = 13x13 = 169", prevFine.all3.length === 169, `nodes=${prevFine.all3.length}`);

// 2D 预览测试
const model2d = {
  nodes: [
    { id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
    { id: 2, x: 6, z: 0, bc: { ux: true, uz: true, ry: true } },
    { id: 3, x: 6, z: 3.6, bc: {} },
    { id: 4, x: 0, z: 3.6, bc: {} }
  ],
  members: [],
  areas: [{ id: 1, nodes: [1, 2, 3, 4], etype: "shell" }]
};
const prev2d = FrameSolver.buildAreaMeshPreview({ model: model2d, HMAX: 1.0, AMESH: 2, areaDiv: {} });
const sol2d = FrameSolver.solve({
  model: model2d, HMAX: 1.0, AMESH: 2, areaDiv: {},
  areaMat: { 1: { E: 3e7, nu: 0.2 } }, areaSec: { 1: { t: 0.2, kind: "stress" } },
  nodeLoads: { 4: { fx: 10, fz: 0, my: 0 } }
});
check("2D 预览与真实求解的子单元数与网格一致",
  prev2d.areaElems.length === sol2d.areaElems.length &&
  prev2d.areaGrid[1].nx === sol2d.areaGrid[1].nx &&
  prev2d.areaGrid[1].ny === sol2d.areaGrid[1].ny,
  `prev=${prev2d.areaElems.length}, sol=${sol2d.areaElems.length}`);

console.log("=== 3. estimateDof 过滤导荷板并识别单面 areaDiv 覆写 ===");
const slabModel = {
  nodes: fineModel.nodes,
  members: [],
  areas: [{ id: 1, nodes: [1, 2, 3, 4], etype: "slab" }]
};
const estSlab = FrameCompute.estimateDof(slabModel, "3d", 1, 2, 0.5, {});
check("导荷板不计入壳细分自由度", estSlab.coreDof === 24, `coreDof=${estSlab.coreDof}`);

const estOv = FrameCompute.estimateDof(fineModel, "3d", 1, 2, 1.0, { 1: { nx: 0, ny: 0, hmax: 0.5 } });
check("单面 areaDiv.hmax=0.5 正确反映在 estimateDof 中", estOv.coreDof > 900, `coreDof=${estOv.coreDof}`);

console.log("=== 4. YJK 层模型全局墙/板细分 + 标准层局部细分 + L3 单层覆写优先级 ===");
const proj = FrameYJK.createDefaultProject();
const sf = proj.stdFloors[1] || proj.stdFloors[0];
// 添加一片剪力墙（跨两个标准层节点）
const n0 = sf.nodes[0], n1 = sf.nodes[1];
const wl = FrameYJK.addStdWall(sf, n0.id, n1.id, { t: 0.25 });
// 把第一块板设为 femShell
sf.slabs[0].loadMode = "femShell";

// 4a) 仅总信息默认：wallMeshHmax=1.5, slabMeshHmax=1.2
const c1 = FrameYJK.compile(proj, { wallMeshHmax: 1.5, slabMeshHmax: 1.2 });
const wallAreaIds1 = Object.keys(c1.compileMap.areas).filter(aid => c1.compileMap.areas[aid].source === "stdWall");
const slabAreaIds1 = Object.keys(c1.compileMap.areas).filter(aid => c1.compileMap.areas[aid].source === "stdSlab");
check("YJK 编译墙体继承总信息 wallMeshHmax=1.5",
  wallAreaIds1.length > 0 && wallAreaIds1.every(aid => c1.areaDiv[aid] && c1.areaDiv[aid].hmax === 1.5),
  `walls=${wallAreaIds1.length}, hmax=${c1.areaDiv[wallAreaIds1[0]]?.hmax}`);
check("YJK 编译 femShell 楼板继承总信息 slabMeshHmax=1.2",
  slabAreaIds1.length > 0 && slabAreaIds1.every(aid => c1.areaDiv[aid] && c1.areaDiv[aid].hmax === 1.2),
  `slabs=${slabAreaIds1.length}, hmax=${c1.areaDiv[slabAreaIds1[0]]?.hmax}`);

// 4b) 标准层局部覆写 > 总信息
wl.meshHmax = 0.8;
sf.slabs[0].meshHmax = 0.7;
const c2 = FrameYJK.compile(proj, { wallMeshHmax: 1.5, slabMeshHmax: 1.2 });
const wallAreaIds2 = Object.keys(c2.compileMap.areas).filter(aid => c2.compileMap.areas[aid].source === "stdWall");
const slabAreaIds2 = Object.keys(c2.compileMap.areas).filter(aid => c2.compileMap.areas[aid].source === "stdSlab");
check("YJK 标准层墙局部 meshHmax=0.8 优先于总信息",
  wallAreaIds2.every(aid => c2.areaDiv[aid] && c2.areaDiv[aid].hmax === 0.8),
  `hmax=${c2.areaDiv[wallAreaIds2[0]]?.hmax}`);
check("YJK 标准层壳板局部 meshHmax=0.7 优先于总信息",
  slabAreaIds2.every(aid => c2.areaDiv[aid] && c2.areaDiv[aid].hmax === 0.7),
  `hmax=${c2.areaDiv[slabAreaIds2[0]]?.hmax}`);

// 4c) Layer 3 单层覆写 > 标准层局部覆写
const sharedStories = proj.storyAssembly.filter(st => st.stdFloorId === sf.id);
const st1 = sharedStories[0];
const st2 = sharedStories[1];
FrameYJK.setStoryWallOverride(proj, st1.id, wl.id, { meshHmax: 0.4 });
FrameYJK.setStorySlabOverride(proj, st1.id, sf.slabs[0].id, { meshHmax: 0.5 });
const c3 = FrameYJK.compile(proj, { wallMeshHmax: 1.5, slabMeshHmax: 1.2 });
const wSt1 = Object.keys(c3.compileMap.areas).find(aid => c3.compileMap.areas[aid].source === "stdWall" && c3.compileMap.areas[aid].storyId === st1.id);
const wSt2 = Object.keys(c3.compileMap.areas).find(aid => c3.compileMap.areas[aid].source === "stdWall" && c3.compileMap.areas[aid].storyId === st2.id);
const sSt1 = Object.keys(c3.compileMap.areas).find(aid => c3.compileMap.areas[aid].source === "stdSlab" && c3.compileMap.areas[aid].storyId === st1.id);
const sSt2 = Object.keys(c3.compileMap.areas).find(aid => c3.compileMap.areas[aid].source === "stdSlab" && c3.compileMap.areas[aid].storyId === st2.id);
check("YJK Layer 3 单层墙覆写 meshHmax=0.4 不影响其他楼层 (2F=0.8)",
  c3.areaDiv[wSt1]?.hmax === 0.4 && c3.areaDiv[wSt2]?.hmax === 0.8,
  `1F=${c3.areaDiv[wSt1]?.hmax}, 2F=${c3.areaDiv[wSt2]?.hmax}`);
check("YJK Layer 3 单层壳板覆写 meshHmax=0.5 不影响其他楼层 (2F=0.7)",
  c3.areaDiv[sSt1]?.hmax === 0.5 && c3.areaDiv[sSt2]?.hmax === 0.7,
  `1F=${c3.areaDiv[sSt1]?.hmax}, 2F=${c3.areaDiv[sSt2]?.hmax}`);

console.log(`\n汇总：${pass} PASS / ${fail} FAIL`);
if (fail > 0) process.exit(1);
