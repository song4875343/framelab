/* FrameLab 四大工程补强专项验证（纯 Node 运行）
 * 覆盖：
 *   1. 杆端铰接释放（2D/3D 简支梁、悬臂铰接）+ 3D 刚性偏心
 *   2. 真 3D 6DOF Mindlin-Reissner SRI 弯曲壳（Navier 四边简支方板解析解对标 + 3D 倾斜屋面壳）
 *   3. GB 50011 抗震内力调整全链条（调幅/强柱弱梁/强剪弱弯/角柱/薄弱层）+ 剪力墙与楼板规范配筋设计
 *   4. GB 50009 自动风荷载 + 活载棋盘不利布置 + 3D 反应谱 ±5% 偶然偏心包络
 * 运行：node tests/verify_yjk_engineering.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

function loadLib(rel) {
  (0, eval)(readFileSync(path.join(ROOT, rel), "utf8")); // eslint-disable-line no-eval
}
loadLib("load_cases.js");
loadLib("solver.js");
loadLib("column_pmm.js");
loadLib("steel_toolbox.js");
loadLib("design.js");
loadLib("response_spectrum.js");
loadLib("overall_report.js");
loadLib("yjk_model.js");

const { FrameSolver, FrameLoadCases, FrameDesign, FrameResponseSpectrum, FrameOverallReport, FrameYJK } = globalThis;

let nPass = 0, nFail = 0;
function check(name, cond, detail) {
  if (cond) { nPass++; console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

console.log("FrameLab 四大工程补强验证");

// ==================== 1. 杆端铰接释放 + 刚性偏心 ====================
console.log("\n## 1. 杆端铰接释放（2D/3D 静力凝聚）与 3D 刚性偏心");
{
  // 1A: 2D 与 3D 两端固定梁施加双端铰接释放 -> 退化为精确简支梁 (M_end=0, M_mid=qL²/8=45, w_mid=5qL⁴/384EI)
  const L = 6, q = -10, E = 3e7, b = 0.3, h = 0.6;
  const I = b * h * h * h / 12;
  const EI = E * I;
  const expectMmid = Math.abs(q) * L * L / 8; // 45 kN·m
  const expectW = 5 * Math.abs(q) * Math.pow(L, 4) / (384 * EI); // m

  // 3D 两端固接梁 + 双端铰接释放
  const m3 = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: L, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "beam" }],
    areas: [], cuts: []
  };
  const ana3 = FrameSolver.solve({
    model: m3, NSUB: 6,
    memMat: { 1: { label: "C30", E, nu: 0.2 } },
    memSec: { 1: { type: "rect", b, h } },
    memReleases: { 1: { startM: true, endM: true } },
    memLoads: { 1: [{ type: "udl", q }] }
  });
  const sA = FrameLoadCases.sampleMemberFromAna(ana3, 1, 0);
  const sM = FrameLoadCases.sampleMemberFromAna(ana3, 1, L / 2);
  const sB = FrameLoadCases.sampleMemberFromAna(ana3, 1, L);
  // 跨中节点竖向挠度
  const midNodeGi = ana3.all3.findIndex((p) => Math.abs(p[0] - L / 2) < 1e-6);
  const wMid3 = Math.abs(ana3.u[6 * midNodeGi + 2]);
  check("3D 双端释放梁两端弯矩严格为 0",
    ana3.ok && Math.abs(sA.M) < 1e-6 && Math.abs(sB.M) < 1e-6,
    `M(0)=${sA.M.toExponential(2)} M(L)=${sB.M.toExponential(2)}`);
  check("3D 双端释放梁跨中弯矩 = qL²/8 = 45.00 kN·m",
    Math.abs(Math.abs(sM.M) - expectMmid) / expectMmid < 1e-4,
    `M_mid=${Math.abs(sM.M).toFixed(4)} expect=${expectMmid}`);
  check("3D 双端释放梁跨中挠度 = 5qL⁴/(384EI)",
    Math.abs(wMid3 - expectW) / expectW < 1e-3,
    `w_mid=${(wMid3 * 1000).toFixed(4)}mm expect=${(expectW * 1000).toFixed(4)}mm`);

  // 1B: 3D 单端释放（左端固接、右端铰接）-> 左端弯矩 = qL²/8 = 45, 右端弯矩 = 0
  const anaProp = FrameSolver.solve({
    model: m3, NSUB: 6,
    memMat: { 1: { label: "C30", E, nu: 0.2 } },
    memSec: { 1: { type: "rect", b, h } },
    memReleases: { 1: { startM: false, endM: true } },
    memLoads: { 1: [{ type: "udl", q }] }
  });
  const pA = FrameLoadCases.sampleMemberFromAna(anaProp, 1, 0);
  const pB = FrameLoadCases.sampleMemberFromAna(anaProp, 1, L);
  check("3D 单端释放（一固一铰）：固端 |M|=qL²/8=45, 铰端 M=0",
    anaProp.ok && Math.abs(Math.abs(pA.M) - 45) < 1e-3 && Math.abs(pB.M) < 1e-6,
    `M(0)=${pA.M.toFixed(3)} M(L)=${pB.M.toExponential(2)}`);

  // 1C: 3D 刚性偏心：竖柱底部固接，柱顶偏心 e=(0.5, 0, 0) 承受竖向集中力 Fz=-100kN -> 柱底附加弯矩 My=50 kN·m
  const mEcc = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 0, y: 0, z: 4, bc: {} }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "col" }],
    areas: [], cuts: []
  };
  const anaEcc = FrameSolver.solve({
    model: mEcc, NSUB: 2,
    memMat: { 1: { label: "C30", E, nu: 0.2 } },
    memSec: { 1: { type: "rect", b: 0.5, h: 0.5 } },
    memEcc: { 1: { dxA: 0, dyA: 0, dzA: 0, dxB: 0.5, dyB: 0, dzB: 0 } },
    nodeLoads: { 2: { fx: 0, fy: 0, fz: -100, mx: 0, my: 0, mz: 0 } }
  });
  const react1 = anaEcc.reactions.byNode[1];
  check("3D 偏心柱在竖向荷载下产生精确偏心弯矩 M=F·e=50 kN·m",
    anaEcc.ok && Math.abs(Math.abs(react1.rmy) - 50) < 0.05 && Math.abs(react1.rz - 100) < 1e-3,
    `Rmy=${react1.rmy.toFixed(3)} Rz=${react1.rz.toFixed(3)}`);
}

// ==================== 2. 真 3D 6DOF Mindlin-Reissner 弯曲壳 ====================
console.log("\n## 2. 真 3D 6DOF 弯曲壳（Navier 四边简支方板解析解 + 3D 倾斜壳）");
{
  // 2A: 四边简支方板 a=6m, t=0.2m, E=3e7 kPa, nu=0.2, qz=-10 kN/m²
  const a = 6.0, t = 0.20, E = 3e7, nu = 0.20, qz = -10.0;
  const Dplate = E * t * t * t / (12 * (1 - nu * nu));
  const wNavier = 0.004062 * Math.abs(qz) * Math.pow(a, 4) / Dplate; // 薄板解析中心挠度
  const mNavier = 0.0454 * Math.abs(qz) * a * a; // nu=0.2 四边简支方板中心弯矩 kN·m/m

  // 构造 6x6 网格四边简支（四边所有边界节点 uz=0；角点约束面内防止刚体漂移）
  const N = 6;
  const nodes = [], grid = [];
  let nid = 1;
  for (let iy = 0; iy <= N; iy++) {
    grid[iy] = [];
    for (let ix = 0; ix <= N; ix++) {
      const onEdge = (ix === 0 || ix === N || iy === 0 || iy === N);
      const bc = {
        ux: (ix === 0 && iy === 0) || (ix === 0 && iy === N),
        uy: (ix === 0 && iy === 0),
        uz: onEdge, rx: false, ry: false, rz: false
      };
      nodes.push({ id: nid, x: a * ix / N, y: a * iy / N, z: 0, bc });
      grid[iy][ix] = nid++;
    }
  }
  const areas = [], areaMat = {}, areaSec = {}, areaLoads = {};
  let aid = 1;
  for (let iy = 0; iy < N; iy++) {
    for (let ix = 0; ix < N; ix++) {
      areas.push({ id: aid, nodes: [grid[iy][ix], grid[iy][ix + 1], grid[iy + 1][ix + 1], grid[iy + 1][ix]], etype: "shell" });
      areaMat[aid] = { label: "C30", E, nu };
      areaSec[aid] = { kind: "shell-thin", t };
      areaLoads[aid] = { qx: 0, qy: 0, qz, isSurface: true };
      aid++;
    }
  }
  const anaPlate = FrameSolver.solve({
    model: { nodes, members: [], areas, cuts: [] },
    AMESH: 1, areaMat, areaSec, areaLoads
  });
  const centerId = grid[N / 2][N / 2];
  const wCenter = Math.abs(anaPlate.u[6 * anaPlate.idx[centerId] + 2]);
  const maxMx = Math.max(...anaPlate.areaElems.map((ae) => Math.abs(ae.s.mx || 0)));
  const errW = Math.abs(wCenter - wNavier) / wNavier;
  const errM = Math.abs(maxMx - mNavier) / mNavier;
  check("四边简支方板 6DOF 壳总竖向反力 = q·a² = 360 kN",
    anaPlate.ok && Math.abs(anaPlate.reactions.rz - 360) < 0.05,
    `Rz=${anaPlate.reactions.rz.toFixed(3)}`);
  check("四边简支方板中心挠度逼近 Navier 解析解 (误差 < 5%)",
    errW < 0.05,
    `got=${(wCenter * 1000).toFixed(4)}mm navier=${(wNavier * 1000).toFixed(4)}mm err=${(errW * 100).toFixed(2)}%`);
  check("四边简支方板中心弯矩逼近 Navier 解析解 (误差 < 8%)",
    errM < 0.08,
    `got=${maxMx.toFixed(3)} navier=${mNavier.toFixed(3)} kN·m/m err=${(errM * 100).toFixed(2)}%`);

  // 2B: 3D 倾斜屋面壳体（任意空间倾角，原生求解不跳过）
  const mTilt = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 4, y: 0, z: 2, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 3, x: 4, y: 4, z: 2, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 4, x: 0, y: 4, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } }
    ],
    members: [],
    areas: [{ id: 1, nodes: [1, 2, 3, 4], etype: "shell" }],
    cuts: []
  };
  const area3D = Math.hypot(4, 2) * 4;
  const anaTilt = FrameSolver.solve({
    model: mTilt, AMESH: 3,
    areaMat: { 1: { label: "C30", E, nu } },
    areaSec: { 1: { kind: "shell-thin", t: 0.15 } },
    areaLoads: { 1: { qx: 0, qy: 0, qz: -5.0, isSurface: true } }
  });
  check("3D 倾斜壳体原生求解 (skipped=0) 且竖向平衡精确守恒",
    anaTilt.ok && anaTilt.skippedArea3D === 0 && Math.abs(anaTilt.reactions.rz - 5.0 * area3D) < 0.1,
    `Rz=${anaTilt.reactions.rz.toFixed(2)} expect=${(5.0 * area3D).toFixed(2)}`);
}

// ==================== 3. GB 50011 抗震内力调整链条 + 剪力墙/楼板规范配筋 ====================
console.log("\n## 3. GB 50011 抗震内力调整全链条 + 剪力墙与楼板配筋设计");
{
  const proj = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6], stories: 2, firstHeight: 4.0, typicalHeight: 3.6,
    slabD: -5.0, slabL: -2.0, slabLoadMode: "femShell"
  });
  const sf1 = FrameYJK.stdFloorById(proj, "SF1");
  FrameYJK.addStdWall(sf1, sf1.nodes[0].id, sf1.nodes[1].id, { t: 0.25 });
  const c = FrameYJK.compile(proj);
  // 施加一个 X 向地震工况测试抗震放大系数
  const st2TopIds = c.storyMeta.stories[1].nodeIds;
  st2TopIds.forEach((nid) => {
    c.loadCaseStore.Ex.nodeLoads[nid] = { fx: 40, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 };
  });
  const baseCtx = {
    model: c.model, NSUB: 4, AMESH: 2,
    memMat: c.memMat, memSec: c.memSec, memStiff: c.memStiff, memDiv: c.memDiv,
    memReleases: c.memReleases, memEcc: c.memEcc,
    areaMat: c.areaMat, areaSec: c.areaSec, areaDiv: c.areaDiv
  };
  const solved = FrameLoadCases.solveAllCases(FrameSolver.solve, baseCtx, c.loadCaseStore, { autoSelfWeight: true });
  const combos = FrameLoadCases.generateCombos(solved.activeIds, "GB55001");
  const ana0 = FrameLoadCases.combineAnas(solved.caseAnas, combos[0].factors, solved.template);

  // 对比关闭抗震调整 vs 开启二级抗震+薄弱层1F调整
  const desNoAdj = FrameDesign.runDesign({
    model: c.model, memMat: c.memMat, memSec: c.memSec, memRebar: c.memRebar, memDesignKind: c.memDesignKind,
    areaMat: c.areaMat, areaSec: c.areaSec, areaRebar: c.areaRebar,
    ana: ana0, caseAnas: solved.caseAnas, combos, codeConc: "GB50010-2010", codeSteel: "GB50017-2017",
    seismicId: "2", enableSeismicAdj: false
  });
  const desAdj = FrameDesign.runDesign({
    model: c.model, memMat: c.memMat, memSec: c.memSec, memRebar: c.memRebar, memDesignKind: c.memDesignKind,
    areaMat: c.areaMat, areaSec: c.areaSec, areaRebar: c.areaRebar,
    ana: ana0, caseAnas: solved.caseAnas, combos, codeConc: "GB50010-2010", codeSteel: "GB50017-2017",
    seismicId: "2", enableSeismicAdj: true, beamNegFactor: 0.85, weakStories: [1]
  });

  // 找一根底层角柱核对强柱弱梁 + 角柱 + 薄弱层放大系数
  const cornerCol = Object.values(desAdj.members).find((r) => r.kind === "col" && r.seismicAdj && r.seismicAdj.isCorner && r.seismicAdj.isBottomCol);
  const beamSample = Object.values(desAdj.members).find((r) => r.kind === "beam" && r.seismicAdj);
  check("底层角柱自动识别并施加二级强柱弱梁(1.5)×角柱(1.1)=1.65 与剪力放大",
    !!cornerCol && Math.abs(cornerCol.seismicAdj.totalMAmp - 1.65) < 1e-3 &&
    Math.abs(cornerCol.seismicAdj.totalVAmp - 1.3 * 1.1 * 1.15) < 1e-2,
    cornerCol ? `M×${cornerCol.seismicAdj.totalMAmp} V×${cornerCol.seismicAdj.totalVAmp}` : "missing");
  check("框架梁施加负弯矩调幅 β=0.85 与抗震剪力增大 ηvb=1.20",
    !!beamSample && Math.abs(beamSample.seismicAdj.beamNegFactor - 0.85) < 1e-6 && Math.abs(beamSample.seismicAdj.etaV - 1.2) < 1e-6,
    beamSample ? `beta=${beamSample.seismicAdj.beamNegFactor} etaVb=${beamSample.seismicAdj.etaV}` : "missing");

  const wallDes = Object.values(desAdj.areas || {}).filter((x) => x.kind === "wall");
  const slabDes = Object.values(desAdj.areas || {}).filter((x) => x.kind === "slab");
  check("剪力墙规范配筋设计产出轴压比/水平竖向分布筋/边缘构件",
    wallDes.length === 1 && wallDes[0].horizSpec && wallDes[0].edgeText.includes("边缘构件"),
    wallDes[0] ? `${wallDes[0].horizSpec.text} / ${wallDes[0].edgeText}` : "none");
  check("楼板规范配筋设计产出双向板筋与冲切比验算",
    slabDes.length === 4 && slabDes.every((s) => s.mxMax > 0 && s.specX && s.specY && isFinite(s.punchRatio)),
    slabDes[0] ? `Mx*=${slabDes[0].mxMax.toFixed(2)} ${slabDes[0].specX.text} punch=${slabDes[0].punchRatio.toFixed(2)}` : "none");

  const rep = FrameOverallReport.evaluate({
    model: c.model, dim: "3d", memMat: c.memMat, memSec: c.memSec, memRebar: c.memRebar, memDesignKind: c.memDesignKind,
    areaMat: c.areaMat, areaSec: c.areaSec, loadCaseStore: c.loadCaseStore, caseAnas: solved.caseAnas, combos,
    ana: ana0, designRes: desAdj, cfg: FrameOverallReport.defaultConfig()
  });
  const html = FrameOverallReport.renderHtml(rep, { reportMode: "detail" });
  check("综合指标第 9 章输出剪力墙与楼板配筋汇总表",
    html.includes("剪力墙与楼板规范配筋设计汇总") && html.includes("边缘构件"),
    "ch9 html ok");
}

// ==================== 4. GB 50009 自动风荷载 + 活载棋盘不利布置 + 3D ±5% 偶然偏心 ====================
console.log("\n## 4. 自动风荷载 (GB 50009) + 活载棋盘不利布置 + 3D ±5% 偶然偏心包络");
{
  // 4A: GB 50009 风压高度变化系数精度
  check("GB 50009 B类 10m μz = 1.000, 50m μz = 1.621",
    Math.abs(FrameLoadCases.windHeightFactor(10, "B") - 1.0) < 1e-6 &&
    Math.abs(FrameLoadCases.windHeightFactor(50, "B") - Math.pow(5, 0.30)) < 1e-6,
    `muZ(50)=${FrameLoadCases.windHeightFactor(50, "B").toFixed(4)}`);

  const proj = FrameYJK.createDefaultProject({
    xSpacings: [6, 6, 6], ySpacings: [6], stories: 3, firstHeight: 4.0, typicalHeight: 3.6,
    slabD: -5.0, slabL: -4.0, slabLoadMode: "twoWay"
  });
  const c = FrameYJK.compile(proj);
  const wRes = FrameLoadCases.generateWindLoads(c.model, { w0: 0.45, roughness: "B", muS: 1.3, betaZ: 1.0, dir: "both" });
  check("自动生成 3 层 X/Y 向风荷载且随高度递增",
    wRes.stories.length === 3 && wRes.stories[2].wk >= wRes.stories[0].wk && wRes.stories[1].Fwx > 0 && wRes.stories[1].Fwy > 0,
    `1F Fwx=${wRes.stories[0].Fwx}kN, 2F Fwx=${wRes.stories[1].Fwx}kN, 3F wk=${wRes.stories[2].wk}`);

  // 4B: 活载棋盘不利布置（L_A + L_B === L，且跨中正弯矩大于满布活载！）
  const baseCtx = {
    model: c.model, NSUB: 6, AMESH: 2,
    memMat: c.memMat, memSec: c.memSec, memStiff: c.memStiff, memDiv: c.memDiv,
    areaMat: c.areaMat, areaSec: c.areaSec, areaDiv: c.areaDiv
  };
  const solvedPat = FrameLoadCases.solveAllCases(FrameSolver.solve, baseCtx, c.loadCaseStore, { autoSelfWeight: false, livePatterning: true });
  check("活载棋盘不利布置自动求解 L_A 与 L_B 子工况",
    solvedPat.caseAnas.L && solvedPat.caseAnas.L_A && solvedPat.caseAnas.L_B,
    `active=${solvedPat.activeIds.join(",")}`);
  // 验证叠加精确性：max|u(L_A) + u(L_B) - u(L)| < 1e-9
  const uL = solvedPat.caseAnas.L.u, uA = solvedPat.caseAnas.L_A.u, uB = solvedPat.caseAnas.L_B.u;
  let maxSupErr = 0;
  for (let i = 0; i < uL.length; i++) { maxSupErr = Math.max(maxSupErr, Math.abs((uA[i] + uB[i]) - uL[i])); }
  check("棋盘分解严格满足线性叠加 L_A + L_B === L", maxSupErr < 1e-9, `err=${maxSupErr.toExponential(2)}`);
  // 验证棋盘格活载下至少存在一跨的跨中正弯矩大于满布活载（经典连续梁力学现象！）
  let anyPatternExceedsFull = false;
  c.model.members.filter((m) => m.type === "beam").forEach((m) => {
    const fFull = FrameLoadCases.sampleMemberFromAna(solvedPat.caseAnas.L, m.id, m.L / 2).M;
    const fA = FrameLoadCases.sampleMemberFromAna(solvedPat.caseAnas.L_A, m.id, m.L / 2).M;
    const fB = FrameLoadCases.sampleMemberFromAna(solvedPat.caseAnas.L_B, m.id, m.L / 2).M;
    if (Math.max(fA, fB) > fFull + 0.05) { anyPatternExceedsFull = true; }
  });
  check("活载棋盘不利布置显著增大连续梁跨中正弯矩 (> 满布活载)", anyPatternExceedsFull);

  // 4C: 3D 反应谱默认生成 ±5% 偶然偏心 Ex+/Ex-/Ey+/Ey- 并进入规范组合
  const rs3 = FrameResponseSpectrum.run({
    model: c.model, NSUB: 2, AMESH: 1,
    memMat: c.memMat, memSec: c.memSec, memStiff: c.memStiff, memDiv: c.memDiv,
    areaMat: c.areaMat, areaSec: c.areaSec, areaDiv: c.areaDiv,
    loadCaseStore: c.loadCaseStore,
    cfg: { nModes: 6, method: "CQC", intensity: 7, siteClass: "II", seismicGroup: 1 }
  });
  const hasEccDirs = rs3 && rs3.ok && rs3.directions &&
    rs3.directions["Ex+"] && rs3.directions["Ex-"] && rs3.directions["Ey+"] && rs3.directions["Ey-"];
  const combosEcc = FrameLoadCases.generateCombos(["D", "L", "Ex", "Ey", "Ex+", "Ex-", "Ey+", "Ey-"], "GB55001");
  check("3D 反应谱默认生成 Ex+/Ex-/Ey+/Ey- (±5% 偶然偏心) 并并入规范地震组合",
    !!hasEccDirs && combosEcc.some((cb) => cb.factors["Ex+"] && cb.seismic),
    `dirs=${rs3 && rs3.directions ? Object.keys(rs3.directions).join(",") : "none"} combos=${combosEcc.length}`);
}

console.log(`\n汇总：${nPass} PASS / ${nFail} FAIL`);
process.exit(nFail > 0 ? 1 : 0);
