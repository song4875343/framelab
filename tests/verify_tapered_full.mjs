/* FrameLab 变截面全链路端到端验证测试
 * 覆盖：
 *   1. solver.js 2D/3D 变截面悬臂梁 vs 解析虚功积分挠度（精度 < 1%）
 *   2. xara.js OpenSees 2D/3D 脚本变截面 12 段离散及截面特性递增核验
 *   3. effective_length.js：
 *      - computeTaperedProps 退化与等效刚度范围核验
 *      - 弹性屈曲特征值法经典欧拉柱（简支 μ=1.000 / 悬臂 μ=2.000，<1%）
 *      - 4 种面内接口（first_order / buckling / gb51022_table / manual）
 *      - 面外 brace_spacing（l1Top / l1Bot）核验
 *   4. model_ui.js 变截面字符串解析 H(350~600)×220×8×12 + 左右对称翻转 + 提示转为 tip
 *   5. 全流程门刚（变截面柱/梁 + 多工况风雪 + GB51022-2015 设计）在 first_order & buckling 两种模式下跑通
 * 运行：node tests/verify_tapered_full.mjs
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const Solver = require("../solver.js");
const Xara = require("../xara.js");
const LoadCases = require("../load_cases.js");
const EffLen = require("../effective_length.js");
const SteelToolbox = require("../steel_toolbox.js");
const Design = require("../design.js");
const ModelCheck = require("../model_check.js");

globalThis.FrameSolver = Solver;
globalThis.FrameLoadCases = LoadCases;
globalThis.FrameEffectiveLength = EffLen;
globalThis.FrameSteelToolbox = SteelToolbox;
globalThis.FrameDesign = Design;
globalThis.window = globalThis;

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

console.log("## 1. 内置求解器 2D/3D 变截面悬臂梁 vs 解析虚功积分挠度");
{
  const L = 6.0, P = -50; // kN
  const mat = { label: "Q355", E: 2.06e8, nu: 0.30 };
  const secTap = { type: "I", h: 0.60, hEnd: 0.30, b: 0.20, tw: 0.008, tf: 0.012 };

  // 解析虚功积分 δ = ∫_0^L P*(L-x)^2 / (E*I(x)) dx （忽略微小剪切变形时与欧拉解精确吻合；加剪切项比较）
  const Nint = 128;
  let bendInt = 0, shearInt = 0;
  const G = mat.E / (2 * (1 + mat.nu));
  for (let i = 0; i <= Nint; i++) {
    const w = (i === 0 || i === Nint) ? 1 : (i % 2 === 1 ? 4 : 2);
    const t = i / Nint;
    const x = t * L;
    const sc = Solver.utils.sectionAtT(secTap, t);
    const sp = Solver.utils.sectionProps(sc);
    bendInt += w * (L - x) * (L - x) / (mat.E * sp.I);
    shearInt += w * 1.0 / (G * sp.As);
  }
  const dx = L / (3 * Nint);
  const deltaExact2D = Math.abs(P) * (bendInt + shearInt) * dx * 1000; // mm (Timoshenko)
  const deltaExact3D = deltaExact2D; // mm (3D 现已同步支持 Timoshenko 双向剪切变形)

  const res2 = Solver.solve({
    model: {
      nodes: [
        { id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
        { id: 2, x: L, z: 0, bc: {} }
      ],
      members: [{ id: 1, a: 1, b: 2, type: "beam" }],
      areas: []
    },
    memMat: { 1: mat },
    memSec: { 1: secTap },
    nodeLoads: { 2: { fx: 0, fz: P, my: 0 } },
    NSUB: 1
  });
  const uz2Mm = Math.abs(res2.u[res2.idx[2] * 3 + 1]) * 1000;
  const err2 = Math.abs(uz2Mm - deltaExact2D) / deltaExact2D;
  check("2D 变截面悬臂梁挠度 vs 精确虚功解 (<1%)", err2 < 0.01, `solver=${uz2Mm.toFixed(3)}mm, exact=${deltaExact2D.toFixed(3)}mm, err=${(err2 * 100).toFixed(3)}%`);

  const res3 = Solver.solve({
    model: {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
        { id: 2, x: L, y: 0, z: 0, bc: {} }
      ],
      members: [{ id: 1, a: 1, b: 2, type: "beam" }],
      areas: []
    },
    memMat: { 1: mat },
    memSec: { 1: secTap },
    nodeLoads: { 2: { fx: 0, fy: 0, fz: P, mx: 0, my: 0, mz: 0 } },
    NSUB: 1
  });
  const uz3Mm = Math.abs(res3.u[res3.idx[2] * 6 + 2]) * 1000;
  const err3 = Math.abs(uz3Mm - deltaExact3D) / deltaExact3D;
  check("3D 变截面悬臂梁挠度 vs 精确 Timoshenko 虚功解 (<1%)", err3 < 0.01, `solver=${uz3Mm.toFixed(3)}mm, exact=${deltaExact3D.toFixed(3)}mm, err=${(err3 * 100).toFixed(3)}%`);

  // 极短变截面杆自动细分最小子段长度下限核验（TAPER_MIN_SUB_LEN = 0.25m）
  const shortRes2 = Solver.solve({
    model: {
      nodes: [{ id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: true } }, { id: 2, x: 0.5, z: 0, bc: {} }],
      members: [{ id: 1, a: 1, b: 2, type: "beam" }], areas: []
    },
    memMat: { 1: mat }, memSec: { 1: secTap }, nodeLoads: { 2: { fz: P } }, NSUB: 1
  });
  const shortRes3 = Solver.solve({
    model: {
      nodes: [{ id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } }, { id: 2, x: 0.5, y: 0, z: 0, bc: {} }],
      members: [{ id: 1, a: 1, b: 2, type: "beam" }], areas: []
    },
    memMat: { 1: mat }, memSec: { 1: secTap }, nodeLoads: { 2: { fz: P } }, NSUB: 1
  });
  const ultraShortRes2 = Solver.solve({
    model: {
      nodes: [{ id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: true } }, { id: 2, x: 0.2, z: 0, bc: {} }],
      members: [{ id: 1, a: 1, b: 2, type: "beam" }], areas: []
    },
    memMat: { 1: mat }, memSec: { 1: secTap }, nodeLoads: { 2: { fz: P } }, NSUB: 1
  });
  const shortOverride2 = Solver.solve({
    model: {
      nodes: [{ id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: true } }, { id: 2, x: 0.5, z: 0, bc: {} }],
      members: [{ id: 1, a: 1, b: 2, type: "beam" }], areas: []
    },
    memMat: { 1: mat }, memSec: { 1: secTap }, memDiv: { 1: { n: 8 } }, nodeLoads: { 2: { fz: P } }, NSUB: 1
  });
  check("极短变截面杆(L=0.5m) 2D/3D 自动限制为 2 段(Lsub=0.25m)", shortRes2.elems.length === 2 && shortRes3.elems.length === 2, `2D=${shortRes2.elems.length}, 3D=${shortRes3.elems.length}`);
  check("超短变截面杆(L=0.2m) 自动退化为 1 段", ultraShortRes2.elems.length === 1, `n=${ultraShortRes2.elems.length}`);
  check("显式 memDiv.n=8 不受自动下限截断影响", shortOverride2.elems.length === 8, `n=${shortOverride2.elems.length}`);
  // 3D 深短梁双向剪切变形核验（强轴 y 与弱轴 z）
  const Ls = 2.0, bs = 0.3, hs = 0.6, Es = 3.0e7, nus = 0.2, Ps = -100;
  const Gs = Es / (2 * (1 + nus));
  const Izy = bs * hs ** 3 / 12, Iyz = hs * bs ** 3 / 12, Ass = (5 / 6) * bs * hs;
  const exactDeepY = (Math.abs(Ps) * Ls ** 3 / (3 * Es * Izy) + Math.abs(Ps) * Ls / (Gs * Ass)) * 1000;
  const exactDeepZ = (Math.abs(Ps) * Ls ** 3 / (3 * Es * Iyz) + Math.abs(Ps) * Ls / (Gs * Ass)) * 1000;
  const deepY = Solver.solve({
    model: { nodes: [{ id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } }, { id: 2, x: Ls, y: 0, z: 0, bc: {} }], members: [{ id: 1, a: 1, b: 2, type: "beam" }], areas: [] },
    memMat: { 1: { E: Es, nu: nus } }, memSec: { 1: { type: "rect", b: bs, h: hs } }, nodeLoads: { 2: { fz: Ps } }, NSUB: 1
  });
  const deepZ = Solver.solve({
    model: { nodes: [{ id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } }, { id: 2, x: Ls, y: 0, z: 0, bc: {} }], members: [{ id: 1, a: 1, b: 2, type: "beam" }], areas: [] },
    memMat: { 1: { E: Es, nu: nus } }, memSec: { 1: { type: "rect", b: bs, h: hs } }, nodeLoads: { 2: { fy: Ps } }, NSUB: 1
  });
  const gotDeepY = Math.abs(deepY.u[deepY.idx[2] * 6 + 2]) * 1000;
  const gotDeepZ = Math.abs(deepZ.u[deepZ.idx[2] * 6 + 1]) * 1000;
  check("3D 深短悬臂梁双向 Timoshenko 挠度与闭式解吻合 (<1e-6)",
    Math.abs(gotDeepY - exactDeepY) / exactDeepY < 1e-6 && Math.abs(gotDeepZ - exactDeepZ) / exactDeepZ < 1e-6,
    `强轴=${gotDeepY.toFixed(5)} vs ${exactDeepY.toFixed(5)}mm, 弱轴=${gotDeepZ.toFixed(5)} vs ${exactDeepZ.toFixed(5)}mm`);

  // 确认与等截面均高 H450 差异明显（验证变截面不是被误当成均高！）
  const resUniform = Solver.solve({
    model: {
      nodes: [{ id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: true } }, { id: 2, x: L, z: 0, bc: {} }],
      members: [{ id: 1, a: 1, b: 2, type: "beam" }], areas: []
    },
    memMat: { 1: mat },
    memSec: { 1: { type: "I", h: 0.45, b: 0.20, tw: 0.008, tf: 0.012 } },
    nodeLoads: { 2: { fx: 0, fz: P, my: 0 } },
    NSUB: 1
  });
  const uzUniMm = Math.abs(resUniform.u[resUniform.idx[2] * 3 + 1]) * 1000;
  check("变截面挠度显著小于均高 H450（根部刚度大）", uz2Mm < uzUniMm * 0.80, `taper=${uz2Mm.toFixed(2)}mm vs uniform=${uzUniMm.toFixed(2)}mm`);
}

console.log("\n## 2. OpenSees/Xara 2D & 3D 脚本变截面分段导出核验");
{
  const mat = { label: "Q355", E: 2.06e8, nu: 0.30 };
  const secTap = { type: "I", h: 0.35, hEnd: 0.65, b: 0.22, tw: 0.008, tf: 0.012 };
  const st2 = {
    model: {
      nodes: [{ id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: true } }, { id: 2, x: 0, z: 6, bc: {} }],
      members: [{ id: 1, a: 1, b: 2, type: "col" }], areas: []
    },
    memMat: { 1: mat }, memSec: { 1: secTap }, nodeLoads: { 2: { fx: 20, fz: 0, my: 0 } }, D: { dim: "2d", NSUB: 1 }
  };
  const x2 = Xara.buildScript(st2, {});
  const eleLines2 = x2.script.split("\n").filter((l) => l.includes("ElasticTimoshenkoBeam"));
  check("Xara 2D 自动将变截面柱离散为 12 段 ElasticTimoshenkoBeam", eleLines2.length === 12, `count=${eleLines2.length}`);
  const firstI2 = parseFloat(eleLines2[0].split(",")[7]);
  const lastI2 = parseFloat(eleLines2[11].split(",")[7]);
  check("Xara 2D 首末子段惯性矩 I 严格递增", lastI2 > firstI2 * 3.0, `I0=${firstI2.toExponential(3)} -> I11=${lastI2.toExponential(3)}`);

  const st3 = {
    model: {
      nodes: [{ id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } }, { id: 2, x: 0, y: 0, z: 6, bc: {} }, { id: 3, x: 0, y: 6, z: 0, bc: { ux: true, uy: true, uz: true } }],
      members: [{ id: 1, a: 1, b: 2, type: "col" }], areas: []
    },
    memMat: { 1: mat }, memSec: { 1: secTap }, nodeLoads: { 2: { fx: 20, fy: 0, fz: 0 } }, D: { dim: "3d", NSUB: 1 }
  };
  const x3 = Xara.buildScript(st3, {});
  const eleLines3 = x3.script.split("\n").filter((l) => l.includes("ElasticTimoshenkoBeam"));
  check("Xara 3D 自动将变截面柱离散为 12 段 ElasticTimoshenkoBeam", eleLines3.length === 12, `count=${eleLines3.length}`);
}

console.log("\n## 3. 计算长度引擎（多接口 + 变截面 + 欧拉屈曲特征值基准）");
{
  const uniSec = { type: "I", h: 0.40, b: 0.20, tw: 0.008, tf: 0.012 };
  const tapSec = { type: "I", h: 0.35, hEnd: 0.60, b: 0.22, tw: 0.008, tf: 0.012 };
  const tpU = EffLen.computeTaperedProps(uniSec);
  const tpT = EffLen.computeTaperedProps(tapSec);
  check("等截面 computeTaperedProps 退化精确 (s11=4,s12=2,Ieq=I)", !tpU.tapered && Math.abs(tpU.IzEq - tpU.IzMax) < 1e-12 && tpU.s11 === 4 && tpU.s12 === 2);
  check("变截面 IzMin < IzEq < IzMax 且 γ=(600-350)/350", tpT.tapered && tpT.IzEq > tpT.IzMin && tpT.IzEq < tpT.IzMax && Math.abs(tpT.gamma - 250 / 350) < 1e-4, `γ=${tpT.gamma.toFixed(3)}, Ieq/Imax=${(tpT.IzEq / tpT.IzMax).toFixed(3)}`);

  // 经典欧拉柱屈曲验证 1：两端铰接柱 μ_exact = 1.000
  const mat = { label: "Q355", E: 2.06e8, nu: 0.30 };
  const mPin = {
    nodes: [{ id: 1, x: 0, z: 0, bc: { ux: true, uz: true } }, { id: 2, x: 0, z: 6, bc: { ux: true } }],
    members: [{ id: 1, a: 1, b: 2, type: "col" }], areas: []
  };
  const bPin = EffLen.solve2DBucklingEffectiveLengths(mPin, { 1: mat }, { 1: uniSec }, {}, { 1: 100 });
  check("屈曲特征值法：两端铰接欧拉柱 μx=1.000 (<1%)", bPin.ok && Math.abs(bPin.muByMember[1].muX - 1.0) < 0.01, `μx=${bPin.muByMember[1]?.muX?.toFixed(4)}, λcr=${bPin.lambdaCr?.toFixed(2)}`);

  // 经典欧拉柱屈曲验证 2：悬臂柱 μ_exact = 2.000
  const mCant = {
    nodes: [{ id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: true } }, { id: 2, x: 0, z: 6, bc: {} }],
    members: [{ id: 1, a: 1, b: 2, type: "col" }], areas: []
  };
  const bCant = EffLen.solve2DBucklingEffectiveLengths(mCant, { 1: mat }, { 1: uniSec }, {}, { 1: 100 });
  check("屈曲特征值法：悬臂欧拉柱 μx=2.000 (<1%)", bCant.ok && Math.abs(bCant.muByMember[1].muX - 2.0) < 0.01, `μx=${bCant.muByMember[1]?.muX?.toFixed(4)}, λcr=${bCant.lambdaCr?.toFixed(2)}`);

  // 变截面公式法单调性（现已升级为 GB 51022-2015 附录 A.0.1~A.0.6 精确变截面特征值法）
  const g0 = EffLen.solveMuGB51022Table(1.0, 0.0, 0.0, true);
  const g1 = EffLen.solveMuGB51022Table(1.0, 0.0, 0.7, true);
  const g2 = EffLen.solveMuGB51022Table(1.0, 0.0, 1.5, true);
  check("GB51022 附录A.0.1~A.0.6 局部法 μ_max 随楔率 γ 严格递增", g0 < g1 && g1 < g2, `g0=${g0.toFixed(3)}, g1=${g1.toFixed(3)}, g2=${g2.toFixed(3)}`);

  // GB 51022-2015 A.0.2/A.0.3 转动约束 Kz 精确验证（等截面半跨 6EI/L、全跨 3EI/L）
  const kzRigid = EffLen.computeTaperedRafterKz(uniSec, mat.E, 18.0, false, false);
  const kzPinned = EffLen.computeTaperedRafterKz(uniSec, mat.E, 18.0, true, false);
  const Iuni = EffLen.computeTaperedProps(uniSec).IzMax;
  const kzExactR = 6 * mat.E * Iuni / 18.0;
  const kzExactP = 3 * mat.E * Iuni / 18.0;
  check("A.0.2/A.0.3 转动约束 Kz 等截面退化精确 (<0.1%)",
    Math.abs(kzRigid - kzExactR) / kzExactR < 0.001 && Math.abs(kzPinned - kzExactP) / kzExactP < 0.001,
    `rigid=${kzRigid.toFixed(1)} vs ${kzExactR.toFixed(1)}, pinned=${kzPinned.toFixed(1)} vs ${kzExactP.toFixed(1)}`);

  // A.0.1~A.0.6 单柱局部法基准验证：固定柱脚+自由顶 μ=2.0；铰接柱脚+刚性梁 μ=2.0；固定柱脚+刚性梁 μ=1.0
  const aCant = EffLen.solveGB51022AColumn(6.0, mat.E, uniSec, 0, 0, true, true, false);
  const aPinRigid = EffLen.solveGB51022AColumn(6.0, mat.E, uniSec, 1e12, 0, true, false, false);
  const aFixRigid = EffLen.solveGB51022AColumn(6.0, mat.E, uniSec, 1e12, 0, true, true, false);
  check("A.0.1~A.0.6 特征值单柱基准精确 (悬臂=2.00, 铰底刚顶=2.00, 固底刚顶=1.00)",
    Math.abs(aCant.muX - 2.0) < 0.005 && Math.abs(aPinRigid.muX - 2.0) < 0.005 && Math.abs(aFixRigid.muX - 1.0) < 0.005,
    `cant=${aCant.muX.toFixed(4)}, pinR=${aPinRigid.muX.toFixed(4)}, fixR=${aFixRigid.muX.toFixed(4)}`);

  // 旧接口别名兼容性检查
  check("旧接口别名 normalizeInPlaneMethod (first_order→gb51022_a08, gb51022_table→gb51022_a)",
    EffLen.normalizeInPlaneMethod("first_order") === "gb51022_a08" &&
    EffLen.normalizeInPlaneMethod("gb51022_table") === "gb51022_a");

  // 面外支撑间距接口
  const op = EffLen.resolveOutPlaneLengths({ id: 1, L: 9.0, l1Top: 1.5, l1Bot: 3.0 }, null, {}, null, "brace_spacing");
  check("面外支撑间距法正确区分 l1Top=1.5 / l1Bot=3.0", op.method === "brace_spacing" && op.l1Top === 1.5 && op.l1Bot === 3.0 && op.l0y === 3.0);
}

console.log("\n## 4. 变截面门刚模板解析、对称翻转、UI tip 及全流程 GB51022 设计");
{
  const sTap = ModelUI.parsePortalSection("H(350~600)×220×8×12");
  check("parsePortalSection 解析变截面 H(350~600)×220×8×12", sTap.type === "I" && Math.abs(sTap.h - 0.35) < 1e-6 && Math.abs(sTap.hEnd - 0.60) < 1e-6 && Math.abs(sTap.b - 0.22) < 1e-6);
  const sFlip = ModelUI.flipTaperEnds(sTap);
  check("flipTaperEnds 左右对称翻转正确 (600→350)", Math.abs(sFlip.h - 0.60) < 1e-6 && Math.abs(sFlip.hEnd - 0.35) < 1e-6);

  const p = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "18, 18", roofType: "double", baysY: 1, baySpacing: 6, eaveH: 6.5, slope: 0.05,
    applyLoads: true, applyWind: true, applySnow: true
  });
  const geo = ModelUI.buildTemplateGeometry("portal", p);
  const cObj = ModelUI.parsePortalSection(p.colSecStr);
  const mcObj = ModelUI.parsePortalSection(p.midColSecStr);
  const bObj = ModelUI.parsePortalSection(p.beamSecStr);
  const mat = { label: p.matKey, E: 2.06e8, nu: 0.30 };
  const nodes = geo.nodes.map((n, i) => ({ id: i + 1, x: n.x, y: n.y, z: n.z, bc: n.bc ? Object.assign({}, n.bc) : {} }));
  const nodeIds = nodes.map((n) => n.id);
  const members = [], memberIds = [], memMat = {}, memSec = {}, memReleases = {};
  geo.members.forEach((m, i) => {
    const id = i + 1;
    const isCol = m.role === "colOuter" || m.role === "colInner" || m.role === "colRocker";
    members.push({ id, a: nodeIds[m.a], b: nodeIds[m.b], type: isCol ? "col" : "beam", l1Top: p.l1Top, l1Bot: p.l1Bot });
    memberIds.push(id);
    memMat[id] = mat;
    if (m.role === "colOuter") memSec[id] = Object.assign({}, cObj);
    else if (m.role === "colInner" || m.role === "colRocker") memSec[id] = Object.assign({}, mcObj);
    else memSec[id] = m.sec ? Object.assign({}, m.sec) : (m.slopeDir === "down" ? ModelUI.flipTaperEnds(bObj) : Object.assign({}, bObj));
  });
  const store = LoadCases.normalizeStore(ModelUI.buildPortalFrameLoads(p, geo, nodeIds, memberIds));
  const model = { nodes, members, areas: [] };

  const solved = LoadCases.solveAllCases(
    (ctx) => Solver.solve(ctx),
    { model, memMat, memSec, memReleases, NSUB: 1 },
    store,
    { autoSelfWeight: true }
  );
  check("变截面双跨门刚（含自重+风+多工况雪）求解全通过", solved.activeIds.every((k) => solved.caseAnas[k]?.ok));

  const combos = LoadCases.generateCombos(solved.activeIds, "GB55001");

  // 方法 1：默认 gb51022_a08（整体侧向刚度法）
  const dsgA08 = Design.runDesign({
    model, ana: solved.caseAnas.D, caseAnas: solved.caseAnas, combos,
    memMat, memSec, memReleases, codeSteel: "GB51022-2015",
    outPlaneMethod: "brace_spacing"
  });
  const colA08 = dsgA08.members[1];
  check("方法1 [默认] GB51022 附录A.0.8 变截面双跨门刚设计成功",
    dsgA08.inPlaneMethod === "gb51022_a08" && colA08 && colA08.effLen &&
    colA08.effLen.inPlaneMethod === "gb51022_a08" && colA08.effLen.Klat > 0 && colA08.effLen.muX >= 1.0,
    `K=${colA08?.effLen?.Klat?.toFixed(1)}kN/m, μx=${colA08?.effLen?.muX?.toFixed(3)}, η=${colA08?.ratio?.toFixed(3)}`);

  // 方法 2：gb51022_a（附录 A.0.1~A.0.6 变截面 Kz 局部法）
  const dsgA = Design.runDesign({
    model, ana: solved.caseAnas.D, caseAnas: solved.caseAnas, combos,
    memMat, memSec, memReleases, codeSteel: "GB51022-2015",
    inPlaneMethod: "gb51022_a", outPlaneMethod: "brace_spacing"
  });
  const colA = dsgA.members[1];
  check("方法2 GB51022 附录A.0.1~A.0.6 局部法(Kz)设计成功",
    colA && colA.effLen && colA.effLen.inPlaneMethod === "gb51022_a" && colA.effLen.KzTop > 0 && colA.effLen.muX > 1.0,
    `Kz=${colA?.effLen?.KzTop?.toFixed(0)}, μx=${colA?.effLen?.muX?.toFixed(3)}, η=${colA?.ratio?.toFixed(3)}`);

  // 方法 3：buckling（屈曲模态反算法）
  const dsgB = Design.runDesign({
    model, ana: solved.caseAnas.D, caseAnas: solved.caseAnas, combos,
    memMat, memSec, memReleases, codeSteel: "GB51022-2015",
    inPlaneMethod: "buckling", outPlaneMethod: "brace_spacing"
  });
  const colB = dsgB.members[1];
  check("方法3 一阶弹性屈曲模态反算法设计成功",
    colB && colB.effLen && colB.effLen.inPlaneMethod === "buckling" && colB.effLen.lambdaCr > 0,
    `λcr=${colB?.effLen?.lambdaCr?.toFixed(2)}, μx=${colB?.effLen?.muX?.toFixed(3)}, η=${colB?.ratio?.toFixed(3)}`);

  // 方法 4：second_order_elastic（GB 50017 §5.4 二阶弹性法：按组合 P-Δ + μx=1.0）
  const dsgSO = Design.runDesign({
    model, ana: solved.caseAnas.D, caseAnas: solved.caseAnas, combos,
    loadCaseStore: store, solveFn: (ctx) => Solver.solve(ctx),
    memMat, memSec, memReleases, codeSteel: "GB50017-2017",
    inPlaneMethod: "second_order_elastic", outPlaneMethod: "brace_spacing"
  });
  const colSO = dsgSO.members[1];
  check("方法4 GB50017 §5.4 二阶弹性法(按组合 P-Δ + μx=1.0)设计成功",
    colSO && colSO.effLen && colSO.effLen.inPlaneMethod === "second_order_elastic" &&
    Math.abs(colSO.effLen.muX - 1.0) < 1e-9 && dsgSO.secondOrder && dsgSO.secondOrder.count > 0,
    `μx=${colSO?.effLen?.muX?.toFixed(2)}, amp=${dsgSO?.secondOrder?.maxAmpRatio?.toFixed(4)}, η=${colSO?.ratio?.toFixed(3)}`);

  // 方法 5：direct_elastic（GB 50017 §5.5 直接分析法：PKPM 不细分构件路线，假想力+K+K_g+表5.2.2缺陷弯矩与P-δ后处理，免 μ/φx/φy）
  const dsgDAM = Design.runDesign({
    model, ana: solved.caseAnas.D, caseAnas: solved.caseAnas, combos,
    loadCaseStore: store, solveFn: (ctx) => Solver.solve(ctx),
    memMat, memSec, memReleases, codeSteel: "GB50017-2017",
    inPlaneMethod: "direct_elastic", outPlaneMethod: "brace_spacing"
  });
  const colDAM = dsgDAM.members[1];
  const tbStabDAM = colDAM?.zones?.[0]?.tbRes?.stability;
  const tbStrDAM = colDAM?.zones?.[0]?.tbRes?.strength;
  check("方法5 GB50017 §5.5 直接分析法(PKPM不细分)设计成功且含表5.2.2缺陷+免μ/φx/φy",
    colDAM && colDAM.effLen && colDAM.effLen.inPlaneMethod === "direct_elastic" &&
    colDAM.effLen.skipInPlanePhi === true && dsgDAM.secondOrder &&
    dsgDAM.secondOrder.eiFactor === 1.0 && dsgDAM.secondOrder.eaFactor === 1.0 &&
    dsgDAM.secondOrder.nsubUse === 1 &&
    tbStabDAM?.skipInPlanePhi === true && tbStabDAM?.skipOutPlanePhi === true &&
    tbStabDAM?.directAnalysisInfo?.noSubdivision === true &&
    Math.abs(tbStabDAM.etaIn - tbStrDAM.etaNormal) < 1e-9,
    `Hn=${dsgDAM?.secondOrder?.maxNotional?.toFixed(2)}kN, amp=${dsgDAM?.secondOrder?.maxAmpRatio?.toFixed(4)}, clause=${tbStabDAM?.directAnalysisInfo?.codeClause}, ηIn=${tbStabDAM?.etaIn?.toFixed(3)}==ηN, η=${colDAM?.ratio?.toFixed(3)}`);

  // 摇摆柱 A.0.8 vs 屈曲特征值法 交叉校核（含内中柱铰接摇摆柱）
  const pRocker = Object.assign({}, p, { innerRocker: true, midColSecStr: "Ø219×8" });
  const geoR = ModelUI.buildTemplateGeometry("portal", pRocker);
  const mcR = ModelUI.parsePortalSection(pRocker.midColSecStr);
  const nodesR = geoR.nodes.map((n, i) => ({ id: i + 1, x: n.x, y: n.y, z: n.z, bc: n.bc ? Object.assign({}, n.bc) : {} }));
  const nIdsR = nodesR.map((n) => n.id);
  const memsR = [], mIdsR = [], mMatR = {}, mSecR = {}, mRelR = {};
  geoR.members.forEach((m, i) => {
    const id = i + 1;
    const isCol = m.role === "colOuter" || m.role === "colInner" || m.role === "colRocker";
    memsR.push({ id, a: nIdsR[m.a], b: nIdsR[m.b], type: isCol ? "col" : "beam", l1Top: pRocker.l1Top, l1Bot: pRocker.l1Bot });
    mIdsR.push(id); mMatR[id] = mat;
    if (m.role === "colOuter") mSecR[id] = Object.assign({}, cObj);
    else if (m.role === "colInner" || m.role === "colRocker") mSecR[id] = Object.assign({}, mcR);
    else mSecR[id] = m.slopeDir === "down" ? ModelUI.flipTaperEnds(bObj) : Object.assign({}, bObj);
    if (m.releaseA || m.releaseB) mRelR[id] = { startM: !!m.releaseA, endM: !!m.releaseB };
  });
  const stR = LoadCases.normalizeStore(ModelUI.buildPortalFrameLoads(pRocker, geoR, nIdsR, mIdsR));
  const mdlR = { nodes: nodesR, members: memsR, areas: [] };
  const solvR = LoadCases.solveAllCases((ctx) => Solver.solve(ctx), { model: mdlR, memMat: mMatR, memSec: mSecR, memReleases: mRelR, NSUB: 1 }, stR, { autoSelfWeight: true });
  const cbsR = LoadCases.generateCombos(solvR.activeIds, "GB55001");
  const dsgRA08 = Design.runDesign({ model: mdlR, ana: solvR.caseAnas.D, caseAnas: solvR.caseAnas, combos: cbsR, memMat: mMatR, memSec: mSecR, memReleases: mRelR, codeSteel: "GB51022-2015", inPlaneMethod: "gb51022_a08" });
  const dsgRB = Design.runDesign({ model: mdlR, ana: solvR.caseAnas.D, caseAnas: solvR.caseAnas, combos: cbsR, memMat: mMatR, memSec: mSecR, memReleases: mRelR, codeSteel: "GB51022-2015", inPlaneMethod: "buckling" });
  check("带摇摆柱双跨门刚：A.0.8 识别摇摆柱且 μx 与屈曲法量级一致",
    dsgRA08.a08Summary?.ok && dsgRA08.a08Summary?.rockerCount === 1 && dsgRB.bucklingSummary?.ok &&
    Math.abs(dsgRA08.members[1].effLen.muX - dsgRB.members[1].effLen.muX) / dsgRB.members[1].effLen.muX < 0.25,
    `rocker=${dsgRA08.a08Summary?.rockerCount}, μ_A08=${dsgRA08.members[1]?.effLen?.muX?.toFixed(3)} vs μ_buck=${dsgRB.members[1]?.effLen?.muX?.toFixed(3)}`);

  // A.0.5 带吊车二阶阶形柱验证（对比全框架 2D 屈曲基准 < 2%）
  {
    const secLow = { type: "I", h: 0.70, b: 0.30, tw: 0.010, tf: 0.016 };
    const secUp  = { type: "I", h: 0.40, b: 0.22, tw: 0.008, tf: 0.012 };
    const secBmL = { type: "I", h: 0.65, hEnd: 0.40, b: 0.22, tw: 0.008, tf: 0.012 };
    const secBmR = { type: "I", h: 0.40, hEnd: 0.65, b: 0.22, tw: 0.008, tf: 0.012 };
    const mdlStep = {
      nodes: [
        { id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: true } }, { id: 2, x: 0, z: 7, bc: {} }, { id: 3, x: 0, z: 10, bc: {} },
        { id: 4, x: 12, z: 11.2, bc: {} }, { id: 5, x: 24, z: 10, bc: {} }, { id: 6, x: 24, z: 7, bc: {} },
        { id: 7, x: 24, z: 0, bc: { ux: true, uz: true, ry: true } }
      ],
      members: [
        { id: 1, a: 1, b: 2, type: "col", L: 7 }, { id: 2, a: 2, b: 3, type: "col", L: 3 },
        { id: 3, a: 3, b: 4, type: "beam", L: 12.06 }, { id: 4, a: 4, b: 5, type: "beam", L: 12.06 },
        { id: 5, a: 6, b: 5, type: "col", L: 3 }, { id: 6, a: 7, b: 6, type: "col", L: 7 }
      ],
      areas: []
    };
    const mMatS = { 1: mat, 2: mat, 3: mat, 4: mat, 5: mat, 6: mat };
    const mSecS = { 1: secLow, 2: secUp, 3: secBmL, 4: secBmR, 5: secUp, 6: secLow };
    const axS = { 1: 420, 2: 120, 3: 60, 4: 60, 5: 120, 6: 420 };
    const bStep = EffLen.solve2DBucklingEffectiveLengths(mdlStep, mMatS, mSecS, {}, axS);
    const ctxS = EffLen.buildTopologyContext(mdlStep, null, mMatS, mSecS);
    const aLow = EffLen.computeSteelEffectiveLength(mdlStep.members[0], ctxS, { swayMode: "sway", inPlaneMethod: "gb51022_a", axialMap: axS });
    const aUp  = EffLen.computeSteelEffectiveLength(mdlStep.members[1], ctxS, { swayMode: "sway", inPlaneMethod: "gb51022_a", axialMap: axS });
    const errLow = Math.abs(aLow.l0x - bStep.muByMember[1].l0x) / bStep.muByMember[1].l0x;
    const errUp  = Math.abs(aUp.l0x - bStep.muByMember[2].l0x) / bStep.muByMember[2].l0x;
    check("A.0.5 带吊车阶形柱（刚接）上下柱 l0 vs 屈曲基准 (<2%)",
      aLow.isSteppedA05 && aUp.isSteppedA05 && errLow < 0.02 && errUp < 0.02,
      `下柱=${aLow.l0x.toFixed(2)} vs ${bStep.muByMember[1].l0x.toFixed(2)}m, 上柱=${aUp.l0x.toFixed(2)} vs ${bStep.muByMember[2].l0x.toFixed(2)}m`);
  }

  // A.0.6 摇摆柱放大系数 η = sqrt(1 + Σ(Nj/hj)/Σ(Nf/hf)) 验证
  {
    const dsgRA = Design.runDesign({ model: mdlR, ana: solvR.caseAnas.D, caseAnas: solvR.caseAnas, combos: cbsR, memMat: mMatR, memSec: mSecR, memReleases: mRelR, codeSteel: "GB51022-2015", inPlaneMethod: "gb51022_a" });
    const outerColA = dsgRA.members[1];
    const rockerColA = Object.values(dsgRA.members).find((mm) => mm.effLen && mm.effLen.muX === 1.0 && mm.kind === "col");
    check("A.0.6 双跨带摇摆柱：边柱自动乘放大系数 η>1 且摇摆柱本身 μx=1.0",
      outerColA && outerColA.effLen && outerColA.effLen.rockerEtaA06 > 1.1 && !!rockerColA,
      `η=${outerColA?.effLen?.rockerEtaA06?.toFixed(3)}, 边柱 μx=${outerColA?.effLen?.muX?.toFixed(3)}`);
  }

  // 高低跨/多层不适用性自动检测验证
  const mMulti = {
    nodes: [
      { id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 2, x: 6, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 3, x: 0, z: 4, bc: {} }, { id: 4, x: 6, z: 4, bc: {} },
      { id: 5, x: 0, z: 8, bc: {} }, { id: 6, x: 6, z: 8, bc: {} }
    ],
    members: [
      { id: 1, a: 1, b: 3, type: "col" }, { id: 2, a: 2, b: 4, type: "col" },
      { id: 3, a: 3, b: 4, type: "beam" },
      { id: 4, a: 3, b: 5, type: "col" }, { id: 5, a: 4, b: 6, type: "col" },
      { id: 6, a: 5, b: 6, type: "beam" }
    ],
    areas: []
  };
  const uniSecMulti = { type: "I", h: 0.40, b: 0.20, tw: 0.008, tf: 0.012 };
  const a08Multi = EffLen.solveGB51022A08EffectiveLengths(mMulti, { 1: mat, 2: mat, 3: mat, 4: mat, 5: mat, 6: mat }, { 1: uniSecMulti, 2: uniSecMulti, 3: uniSecMulti, 4: uniSecMulti, 5: uniSecMulti, 6: uniSecMulti }, {}, { 1: 100, 2: 100, 4: 50, 5: 50 });
  check("A.0.8 自动检测多层框架超出适用范围并给出提示", a08Multi.applicable === false && !a08Multi.ok && a08Multi.note.includes("A.0.8"));

  // 模型检查截面标签支持变截面 H(350~600)×...
  const chk = ModelCheck.runCheck ? ModelCheck.runCheck({ model, memMat, memSec, loadCaseStore: store, D: { dim: "2d" } }) : null;
  check("ModelCheck 与变截面自重/设计全链路兼容", !chk || chk.ok !== false);

  // UI tip 与 3D 放样源码检查
  const muiSrc = readFileSync(path.join(ROOT, "model_ui.js"), "utf8");
  const htmlSrc = readFileSync(path.join(ROOT, "index.html"), "utf8");
  check("模板门刚面板已移除冗长说明并转为 tipHTML", muiSrc.includes("tipHTML(") && !muiSrc.includes("tpl-warn"));
  check("3D 实体挤出支持变截面 hEnd/bEnd 线性放样", htmlSrc.includes("isTapExt") && htmlSrc.includes("secK.h"));
}

console.log(`\n=== TOTAL: ${pass} PASS, ${fail} FAIL ===`);
if (fail > 0) process.exit(1);
