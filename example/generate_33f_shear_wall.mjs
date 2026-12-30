/* 生成 FrameLab 33 层百米全剪力墙住宅标准算例 JSON
 * 模型规模：36m × 15m，33 层总高 100.2m（首层 4.2m + 标准层 3.0m），C40，1,122 片剪力墙 + 3,069 根梁，刚性楼板，8度(0.20g)
 * 用法：node example/generate_33f_shear_wall.mjs
 * 输出：example/33层百米全剪力墙住宅.json（可直接在 FrameLab 界面导入打开）
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

for (const rel of ["load_cases.js", "overall_report.js", "yjk_model.js"]) {
  (0, eval)(readFileSync(path.join(ROOT, rel), "utf8"));
}

const { FrameYJK, FrameLoadCases, FrameOverallReport } = globalThis;

const xSpacings = [4.0, 4.0, 4.0, 4.0, 4.0, 4.0, 4.0, 4.0, 4.0];
const ySpacings = [3.75, 3.75, 3.75, 3.75];

const proj33 = FrameYJK.createDefaultProject({
  xSpacings,
  ySpacings,
  stories: 33,
  firstHeight: 4.2,
  typicalHeight: 3.0,
  slabD: -5.0,
  slabL: -2.0,
  slabLoadMode: "twoWay"
});

(proj33.storyAssembly || proj33.storyInstances || proj33.stories || []).forEach(st => {
  st.diaphragm = "rigid";
});

const sfs33 = proj33.stdFloors || proj33.standardFloors || proj33.floors;
const xs = [0];
xSpacings.forEach(s => xs.push(xs[xs.length - 1] + s));
const ys = [0];
ySpacings.forEach(s => ys.push(ys[ys.length - 1] + s));

const wallPairs = [];
// 四道通长山墙/分户剪力墙
for (const ix of [0, 3, 6, 9]) {
  wallPairs.push([ix, 0, ix, 1], [ix, 1, ix, 2], [ix, 3, ix, 4]);
}
// 中部核心筒（电梯/楼梯间）
wallPairs.push(
  [4, 1, 4, 2], [4, 2, 4, 3],
  [5, 1, 5, 2], [5, 2, 5, 3],
  [4, 1, 5, 1], [4, 3, 5, 3]
);
// 纵横翼缘及室内剪力墙
for (const [x1, y1, x2, y2] of [
  [0, 0, 1, 0], [2, 0, 3, 0], [6, 0, 7, 0], [8, 0, 9, 0],
  [0, 4, 1, 4], [2, 4, 3, 4], [6, 4, 7, 4], [8, 4, 9, 4],
  [1, 2, 2, 2], [2, 2, 3, 2], [6, 2, 7, 2], [7, 2, 8, 2],
  [1, 1, 1, 2], [2, 3, 2, 4], [7, 1, 7, 2], [8, 3, 8, 4]
]) {
  wallPairs.push([x1, y1, x2, y2]);
}

for (const sf of sfs33) {
  const nodeAt = (ix, iy) => sf.nodes.find(n => Math.abs(n.x - xs[ix]) < 1e-3 && Math.abs(n.y - ys[iy]) < 1e-3);
  for (const [x1, y1, x2, y2] of wallPairs) {
    const na = nodeAt(x1, y1), nb = nodeAt(x2, y2);
    if (na && nb) {
      FrameYJK.addStdWall(sf, na.id, nb.id, { t: 0.25, mat: { label: "C40", E: 3.25e7, nu: 0.2 } });
    }
  }
  const wallNodeIds = new Set();
  sf.walls.forEach(w => { wallNodeIds.add(w.a); wallNodeIds.add(w.b); });
  sf.columns = sf.columns.filter(c => !wallNodeIds.has(c.nodeId));
}

const comp = FrameYJK.compile(proj33);
const overallCfg = FrameOverallReport.defaultConfig();
overallCfg.seismicIntensity = "8(0.20g)";
overallCfg.eigenCount = 15;
overallCfg.spectrumMethod = "CQC";

const snap = {
  app: "FrameLab",
  ver: 3,
  D: {
    bays: 9, stories: 33, W: 36, h: 3.0,
    NSUB: 1, AMESH: 1, HMAX: 1.0,
    dim: "3d", modelMode: "yjk",
    baysX: 9, baysY: 4, WX: 36, WY: 15,
    view: "design", menu: "design", colorMode: "sec",
    winAssign: ["persp", "plan", "secX", "secY"],
    planeZ: 100.2, secX0: 0, secY0: 0,
    lenUnit: "m", forceUnit: "kN", light: true,
    autoComputeMode: "manual",
    overallCfg
  },
  model: comp.model,
  memStiff: comp.memStiff || {},
  memReleases: comp.memReleases || {},
  memEcc: comp.memEcc || {},
  memMat: comp.memMat || {},
  memSec: comp.memSec || {},
  memLoads: (comp.loadCaseStore && comp.loadCaseStore.D && comp.loadCaseStore.D.memLoads) || {},
  nodeLoads: (comp.loadCaseStore && comp.loadCaseStore.D && comp.loadCaseStore.D.nodeLoads) || {},
  areaMat: comp.areaMat || {},
  areaSec: comp.areaSec || {},
  areaLoads: (comp.loadCaseStore && comp.loadCaseStore.D && comp.loadCaseStore.D.areaLoads) || {},
  loadCaseStore: comp.loadCaseStore,
  activeEditCase: "D",
  loadCombos: FrameLoadCases.defaultCombos ? FrameLoadCases.defaultCombos() : [],
  combosCustom: false,
  memDesignKind: comp.memDesignKind || {},
  memDesignOverrides: {},
  memDiv: comp.memDiv || {},
  areaDiv: comp.areaDiv || {},
  memRebar: {},
  areaRebar: {},
  yjkProject: proj33,
  savedAt: new Date().toISOString(),
  projectMeta: {
    name: "33层百米全剪力墙住宅算例",
    description: "36m×15m，33层总高100.2m（首层4.2m+标准层3.0m），C40全剪力墙（1122片墙+3069根梁），刚性楼板，8度0.20g"
  }
};

const outPath = path.join(HERE, "33层百米全剪力墙住宅.json");
writeFileSync(outPath, JSON.stringify(snap), "utf8");
console.log(`已生成 ${outPath} (${(Buffer.byteLength(JSON.stringify(snap)) / 1024).toFixed(1)} KB)`);
console.log(`节点数: ${comp.model.nodes.length}, 梁柱杆件数: ${comp.model.members.length}, 剪力墙面单元数: ${comp.model.areas.length}`);
