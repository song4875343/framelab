/* FrameLab 上部结构四大高阶工程补全专项验证（纯 Node 运行）
 * 覆盖：
 *   1. 剪力墙开洞 + 自动连梁拆分 + 连梁刚度折减 + 连梁规范设计（跨高比、剪压比、交叉斜筋建议）
 *   2. 现浇楼板刚度放大（中梁/边梁）+ 梁扭矩折减 + 梁柱刚域（静力与反应谱自振周期验证）
 *   3. 梁弯剪扭联合配筋（GB 50010 §6.4）+ 梁柱节点核心区抗剪验算（GB 50011 附录 D）+ 报告汇总
 *   4. 高层核心力学：二阶 P-Δ 几何刚度解析对标（2D/3D）+ 模拟施工加载 3（差异沉降减小与支座反力守恒）+ 地下室 m 法土弹簧与嵌固端刚度比判定（GB 50011 §6.1.14）
 * 运行：node tests/verify_yjk_superstructure.mjs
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

console.log("FrameLab 上部结构四大高阶工程补全验证");

// ==================== 1. 剪力墙开洞 + 自动连梁 + 连梁规范设计 ====================
console.log("\n## 1. 剪力墙开洞、自动连梁折减与连梁设计（GB 50011 §6.4.7）");
{
  const yjk = FrameYJK.createDefaultProject({
    xSpacings: [6], ySpacings: [4], stories: 2,
    firstHeight: 3.0, typicalHeight: 3.0,
    slabD: 0, slabL: 0, slabLoadMode: "twoWay"
  });
  const sf = yjk.stdFloors[0];
  yjk.storyAssembly.forEach((st) => { st.stdFloorId = sf.id; });
  // 去掉沿 Y=0 的梁，改为 6m 长剪力墙并在中间开 1.8m×2.2m 门洞（zBot=0, height=2.2 -> 洞顶连梁高 0.8m）
  const n00 = FrameYJK.findOrAddStdNode(sf, 0, 0);
  const n10 = FrameYJK.findOrAddStdNode(sf, 6, 0);
  sf.beams = sf.beams.filter((b) => !((b.a === n00.id && b.b === n10.id) || (b.a === n10.id && b.b === n00.id)));
  const wl = FrameYJK.addStdWall(sf, n00.id, n10.id, {
    t: 0.25, mat: { label: "C35", E: 3.15e7, nu: 0.2 }
  });
  // xOff 是洞口左侧距墙起点距离：墙长 6m，居左 2.1m，宽 1.8m（对称留左右 2.1m 墙肢）；不设单洞覆盖以跟随全局连梁折减
  const op = FrameYJK.addWallOpening(sf, wl.id, {
    xOff: 2.1, zBot: 0, width: 1.8, height: 2.2
  });
  check("addWallOpening 成功写入洞口定义", !!op && wl.openings.length === 1,
    `xOff=${op && op.xOff}, w=${op && op.width}, h=${op && op.height}`);

  const compiled = FrameYJK.compile(yjk);
  const cBeams = compiled.model.members.filter((m) => m.isCouplingBeam);
  const wallAreas = compiled.model.areas.filter((a) => {
    const meta = compiled.compileMap && compiled.compileMap.areas && compiled.compileMap.areas[a.id];
    return meta && meta.source === "stdWall";
  });
  check("开洞墙自动拆分为每层 2 片墙肢 + 1 根连梁（2 层共 4 片墙肢 + 2 根连梁）",
    wallAreas.length === 4 && cBeams.length === 2,
    `wallAreas=${wallAreas.length}, couplingBeams=${cBeams.length}`);

  const cb1 = cBeams[0];
  const cbSec = compiled.memSec[cb1.id];
  check("连梁截面自动取墙厚×洞顶余高（0.25×0.80m）且标记设计类别 coupling",
    cbSec && Math.abs(cbSec.b - 0.25) < 1e-6 && Math.abs(cbSec.h - 0.80) < 1e-6 && compiled.memDesignKind[cb1.id] === "coupling",
    `b=${cbSec && cbSec.b}, h=${cbSec && cbSec.h}, kind=${compiled.memDesignKind[cb1.id]}`);

  // 在顶部施加较大水平力比较连梁折减系数 0.55 vs 1.0 对侧移的影响
  const topNodes = compiled.model.nodes.filter((n) => Math.abs(n.z - 6.0) < 1e-4);
  const nodeLoads = {};
  topNodes.forEach((n) => { nodeLoads[n.id] = { fx: 150, fy: 0, fz: 0 }; });

  const anaFull = FrameSolver.solve({
    model: compiled.model, NSUB: 4, AMESH: 2,
    memMat: compiled.memMat, memSec: compiled.memSec,
    areaMat: compiled.areaMat, areaSec: compiled.areaSec,
    stiffMods: { couplingBeamFactor: 1.0 },
    nodeLoads
  });
  const anaRed = FrameSolver.solve({
    model: compiled.model, NSUB: 4, AMESH: 2,
    memMat: compiled.memMat, memSec: compiled.memSec,
    areaMat: compiled.areaMat, areaSec: compiled.areaSec,
    stiffMods: { couplingBeamFactor: 0.55 },
    nodeLoads
  });
  const maxUx = (ana) => {
    let mx = 0;
    topNodes.forEach((n) => {
      const gi = ana.idx[n.id];
      if (gi !== undefined) { mx = Math.max(mx, Math.abs(ana.u[6 * gi])); }
    });
    return mx;
  };
  const uxFull = maxUx(anaFull), uxRed = maxUx(anaRed);
  check("连梁刚度折减 (0.55 vs 1.0) 增大剪力墙侧向位移",
    anaFull.ok && anaRed.ok && uxRed > uxFull * 1.005,
    `ux(1.0)=${(uxFull * 1000).toFixed(4)}mm, ux(0.55)=${(uxRed * 1000).toFixed(4)}mm (+${((uxRed / uxFull - 1) * 100).toFixed(2)}%)`);

  // 触发连梁设计（加大水平荷载以检验剪压比及交叉斜筋提示）
  const heavyLoads = {};
  topNodes.forEach((n) => { heavyLoads[n.id] = { fx: 600, fy: 0, fz: 0 }; });
  const anaHeavy = FrameSolver.solve({
    model: compiled.model, NSUB: 4, AMESH: 2,
    memMat: compiled.memMat, memSec: compiled.memSec,
    areaMat: compiled.areaMat, areaSec: compiled.areaSec,
    stiffMods: { couplingBeamFactor: 0.55 },
    nodeLoads: heavyLoads
  });
  const des = FrameDesign.runDesign({
    model: compiled.model, memMat: compiled.memMat, memSec: compiled.memSec,
    memDesignKind: compiled.memDesignKind, ana: anaHeavy,
    codeConc: "GB50010-2010", seismicId: "II"
  });
  const cbRes = des.members[cb1.id];
  check("连梁规范设计输出 couplingInfo（跨高比 ln/h、剪压比 vRatio、斜筋建议）",
    cbRes && cbRes.couplingInfo && Math.abs(cbRes.couplingInfo.spanDepthRatio - (1.8 / 0.8)) < 0.05 && cbRes.couplingInfo.vRatio > 0,
    cbRes && cbRes.couplingInfo ? `ln/h=${cbRes.couplingInfo.spanDepthRatio.toFixed(2)}, vRatio=${cbRes.couplingInfo.vRatio.toFixed(3)}, diag="${cbRes.couplingInfo.diagText}"` : "missing");
}

// ==================== 2. 现浇楼板刚度放大 + 梁扭矩折减 + 梁柱刚域 ====================
console.log("\n## 2. 梁刚度放大、梁扭矩折减与梁柱刚域（静力与反应谱验证）");
{
  const yjk = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6, 6], stories: 2,
    firstHeight: 3.6, typicalHeight: 3.6,
    colSec: { type: "rect", b: 0.6, h: 0.6 },
    beamSec: { type: "rect", b: 0.3, h: 0.6 },
    slabD: -5.0, slabL: -2.0, slabLoadMode: "twoWay"
  });
  const comp = FrameYJK.compile(yjk);

  const topNodes = comp.model.nodes.filter((n) => Math.abs(n.z - 7.2) < 1e-4);
  const nodeLoads = {};
  topNodes.forEach((n) => { nodeLoads[n.id] = { fx: 30, fy: 0, fz: -50 }; });

  const baseCtx = {
    model: comp.model, NSUB: 4, AMESH: 1,
    memMat: comp.memMat, memSec: comp.memSec,
    areaMat: comp.areaMat, areaSec: comp.areaSec,
    nodeLoads
  };
  const anaBase = FrameSolver.solve(Object.assign({}, baseCtx, {
    stiffMods: { beamStiffAmp: 1.0, beamTorsionFactor: 1.0, rigidEndZone: false }
  }));
  const anaAmp = FrameSolver.solve(Object.assign({}, baseCtx, {
    stiffMods: { beamStiffAmp: 2.0, beamTorsionFactor: 1.0, rigidEndZone: false }
  }));
  const anaRigid = FrameSolver.solve(Object.assign({}, baseCtx, {
    stiffMods: { beamStiffAmp: 1.0, beamTorsionFactor: 1.0, rigidEndZone: true }
  }));

  const driftX = (ana) => {
    const gi = ana.idx[topNodes[0].id];
    return Math.abs(ana.u[6 * gi]);
  };
  const dBase = driftX(anaBase), dAmp = driftX(anaAmp), dRigid = driftX(anaRigid);
  check("现浇板中梁刚度放大 (2.0×) 明显减小框架侧移",
    anaBase.ok && anaAmp.ok && dAmp < dBase * 0.90,
    `ux(1.0)=${(dBase * 1000).toFixed(3)}mm, ux(2.0)=${(dAmp * 1000).toFixed(3)}mm`);
  check("梁柱刚域 (rigidEndZone=true) 合理提高框架侧向刚度（缩短净跨且无数值病态）",
    anaRigid.ok && dRigid < dBase * 0.96 && dRigid > dBase * 0.65,
    `ux(noRigid)=${(dBase * 1000).toFixed(3)}mm, ux(rigid)=${(dRigid * 1000).toFixed(3)}mm`);

  // 反应谱基本周期验证：梁刚度放大+刚域后 T1 严格缩短
  const rsBase = FrameResponseSpectrum.run({
    solver: FrameSolver,
    solverCtx: Object.assign({}, baseCtx, { stiffMods: { beamStiffAmp: 1.0, rigidEndZone: false } }),
    model: comp.model, memMat: comp.memMat, memSec: comp.memSec,
    areaMat: comp.areaMat, areaSec: comp.areaSec,
    loadCaseStore: comp.loadCaseStore,
    overallCfg: { seismicIntensity: "7", siteClass: "II", designGroup: "1", dampingRatio: 0.05 },
    numModes: 6
  });
  const rsAmp = FrameResponseSpectrum.run({
    solver: FrameSolver,
    solverCtx: Object.assign({}, baseCtx, { stiffMods: { beamStiffAmp: 2.0, rigidEndZone: true } }),
    model: comp.model, memMat: comp.memMat, memSec: comp.memSec,
    areaMat: comp.areaMat, areaSec: comp.areaSec,
    loadCaseStore: comp.loadCaseStore,
    overallCfg: { seismicIntensity: "7", siteClass: "II", designGroup: "1", dampingRatio: 0.05 },
    numModes: 6
  });
  check("反应谱模态分析联动刚度修正：beamStiffAmp=2.0+刚域 使基本周期 T1 缩短",
    rsBase.ok && rsAmp.ok && rsAmp.modes[0].T < rsBase.modes[0].T * 0.90,
    `T1(base)=${rsBase.modes[0].T.toFixed(4)}s, T1(amp+rigid)=${rsAmp.modes[0].T.toFixed(4)}s`);

  // 边梁扭矩折减验证：单跨边梁中部受正交梁端弯矩产生协调扭转，比较 GJ=1.0 vs GJ=0.4
  const torModel = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 3, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 3, y: 0, z: 3 },
      { id: 3, x: 6, y: 0, z: 3, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 4, x: 3, y: 4, z: 3, bc: { ux: true, uy: true, uz: true, rx: false, ry: false, rz: false } }
    ],
    members: [
      { id: 1, a: 1, b: 2, type: "beam" },
      { id: 2, a: 2, b: 3, type: "beam" },
      { id: 3, a: 2, b: 4, type: "beam" }
    ],
    areas: [], cuts: []
  };
  const torMat = { 1: { label: "C30", E: 3e7, nu: 0.2 }, 2: { label: "C30", E: 3e7, nu: 0.2 }, 3: { label: "C30", E: 3e7, nu: 0.2 } };
  const torSec = { 1: { type: "rect", b: 0.3, h: 0.6 }, 2: { type: "rect", b: 0.3, h: 0.6 }, 3: { type: "rect", b: 0.25, h: 0.5 } };
  const torLoads = { 3: [{ type: "udl", q: -40 }] };
  const anaT1 = FrameSolver.solve({ model: torModel, NSUB: 4, memMat: torMat, memSec: torSec, memLoads: torLoads, stiffMods: { beamTorsionFactor: 1.0 } });
  const anaT04 = FrameSolver.solve({ model: torModel, NSUB: 4, memMat: torMat, memSec: torSec, memLoads: torLoads, stiffMods: { beamTorsionFactor: 0.4 } });
  const getMaxT = (ana, mid) => {
    let mx = 0;
    (ana.elems || []).forEach((e) => { if ((e.key === mid || e.mid === mid) && e.forces) { e.forces.forEach((f) => { mx = Math.max(mx, Math.abs(f.T || 0)); }); } });
    return mx;
  };
  const T1 = getMaxT(anaT1, 1), T04 = getMaxT(anaT04, 1);
  check("梁扭矩折减 (0.4 vs 1.0) 降低边梁协调扭转扭矩",
    anaT1.ok && anaT04.ok && T1 > 1.0 && T04 < T1 * 0.75,
    `T(1.0)=${T1.toFixed(2)}kN·m, T(0.4)=${T04.toFixed(2)}kN·m (比值 ${(T04 / T1).toFixed(2)})`);
}

// ==================== 3. 梁弯剪扭联合配筋 + 梁柱节点核心区抗剪验算 ====================
console.log("\n## 3. 梁弯剪扭联合配筋（GB 50010 §6.4）与梁柱节点核心区抗剪（GB 50011 附录 D）");
{
  const tRes = FrameDesign.designBeamTorsion({ type: "rect", b: 0.3, h: 0.6 }, "C30", "HRB400", 35, 180, "II");
  check("designBeamTorsion (GB 50010 §6.4): 大扭矩下非可忽略，βt∈[0.5,1.0]，输出受扭纵筋与抗扭腰筋",
    tRes && !tRes.isMinor && tRes.betaT >= 0.5 && tRes.betaT <= 1.0 && tRes.Astl > 0 && /^N\d/.test(tRes.waistText),
    `Wt=${(tRes.Wt / 1e6).toFixed(2)}e6, Tcrit=${tRes.Tcrit.toFixed(1)}, betaT=${tRes.betaT.toFixed(3)}, Astl=${tRes.Astl.toFixed(0)}mm², waist=${tRes.waistText}`);

  const tMinor = FrameDesign.designBeamTorsion({ type: "rect", b: 0.3, h: 0.6 }, "C30", "HRB400", 2.0, 80, "II");
  check("designBeamTorsion: 微小扭矩 (T <= 0.175 ft Wt) 正确判定 isMinor=true",
    tMinor && tMinor.isMinor === true,
    `T=2.0 <= Tcrit=${tMinor.Tcrit.toFixed(2)}`);

  const yjk = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6, 6], stories: 2,
    firstHeight: 3.6, typicalHeight: 3.6,
    colSec: { type: "rect", b: 0.5, h: 0.5 },
    beamSec: { type: "rect", b: 0.3, h: 0.6 },
    slabD: -5.0, slabL: -2.0, slabLoadMode: "twoWay"
  });
  const comp = FrameYJK.compile(yjk);

  const memLoads = {};
  comp.model.members.forEach((m) => {
    if (m.type === "beam") { memLoads[m.id] = [{ type: "udl", q: -35 }]; }
  });
  const nodeLoads = {};
  comp.model.nodes.forEach((n) => {
    if (n.z > 0.5) { nodeLoads[n.id] = { fx: 45, fy: 15, fz: 0 }; }
  });
  const ana = FrameSolver.solve({
    model: comp.model, NSUB: 4, AMESH: 1,
    memMat: comp.memMat, memSec: comp.memSec,
    memLoads, nodeLoads
  });
  const des = FrameDesign.runDesign({
    model: comp.model, memMat: comp.memMat, memSec: comp.memSec,
    ana, codeConc: "GB50010-2010", seismicId: "II"
  });
  const jList = des.joints || [];
  const interior4Side = jList.find((j) => j.is4Side);
  const edgeJoint = jList.find((j) => !j.is4Side);
  check("梁柱节点核心区抗剪验算覆盖全部梁柱节点，区分四边正交约束 (ηj=1.35) 与边角节点 (ηj=1.0)",
    jList.length >= 9 && !!interior4Side && interior4Side.etaJ === 1.35 && !!edgeJoint && edgeJoint.etaJ === 1.0,
    `totalJoints=${jList.length}, 4Side ηj=${interior4Side && interior4Side.etaJ}, edge ηj=${edgeJoint && edgeJoint.etaJ}`);
  check("节点核心区输出有效 Vj、剪压比 etaSec 及核心区箍筋配置",
    interior4Side && interior4Side.Vj > 10 && isFinite(interior4Side.etaSec) && interior4Side.hoopText && interior4Side.hoopText.length > 0,
    interior4Side ? `Vj=${interior4Side.Vj.toFixed(1)}kN, etaSec=${interior4Side.etaSec.toFixed(3)}, hoop=${interior4Side.hoopText}` : "missing");

  const rep = FrameOverallReport.evaluate({
    model: comp.model, memMat: comp.memMat, memSec: comp.memSec,
    areaMat: comp.areaMat, areaSec: comp.areaSec,
    ana, design: des, overallCfg: { seismicGrade: "II" }
  });
  const html = FrameOverallReport.renderHtml(rep);
  check("总体报告 HTML 完整呈现梁柱节点核心区抗剪验算汇总表",
    rep.jointSummary && rep.jointSummary.total === jList.length && html.indexOf("梁柱节点核心区抗剪验算汇总") >= 0,
    `jointSummary.total=${rep.jointSummary && rep.jointSummary.total}`);
}

// ==================== 4. 高层核心力学：P-Δ + 模拟施工加载 3 + 地下室土弹簧与嵌固比 ====================
console.log("\n## 4. 二阶 P-Δ 解析对标、模拟施工加载 3 与地下室土弹簧/嵌固端刚度比");
{
  // 4A: 悬臂柱二阶 P-Δ 解析解对标（3D 与 2D）
  const H = 4.0, E = 3e7, b = 0.4, h = 0.4;
  const I = b * Math.pow(h, 3) / 12, EI = E * I;
  const P = 2500, Fx = 10;
  const uArg = H * Math.sqrt(P / EI);
  const exactAmp = 3 * (Math.tan(uArg) - uArg) / Math.pow(uArg, 3);
  const approxAmp = 1 / (1 - P / (Math.PI * Math.PI * EI / (4 * H * H)));

  // 3D 悬臂柱
  const col3D = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 0, y: 0, z: H }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "col" }],
    areas: [], cuts: []
  };
  const ana3First = FrameSolver.solve({
    model: col3D, NSUB: 8,
    memMat: { 1: { label: "C30", E, nu: 0.2 } },
    memSec: { 1: { type: "rect", b, h } },
    nodeLoads: { 2: { fx: Fx, fy: 0, fz: -P } },
    pDelta: false
  });
  const ana3PDelta = FrameSolver.solve({
    model: col3D, NSUB: 8,
    memMat: { 1: { label: "C30", E, nu: 0.2 } },
    memSec: { 1: { type: "rect", b, h } },
    nodeLoads: { 2: { fx: Fx, fy: 0, fz: -P } },
    pDelta: true
  });
  const u1_3d = Math.abs(ana3First.u[6 * ana3First.idx[2]]);
  const u2_3d = Math.abs(ana3PDelta.u[6 * ana3PDelta.idx[2]]);
  const ratio3D = u2_3d / u1_3d;
  const err3D = Math.abs(ratio3D - exactAmp) / exactAmp;
  check("3D 悬臂柱二阶 P-Δ 几何刚度位移放大系数与弹性稳定解析解吻合 (< 1%)",
    ana3PDelta.ok && ana3PDelta.pDelta && ana3PDelta.pDelta.enabled && err3D < 0.01,
    `ratio=${ratio3D.toFixed(5)}, exact=${exactAmp.toFixed(5)}, approx=${approxAmp.toFixed(5)}, err=${(err3D * 100).toFixed(3)}%`);

  // 2D 悬臂柱
  const col2D = {
    nodes: [
      { id: 1, x: 0, y: 0, bc: { ux: true, uy: true, rz: true } },
      { id: 2, x: 0, y: H }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "col" }],
    areas: [], cuts: []
  };
  const ana2First = FrameSolver.solve({
    model: col2D, NSUB: 8,
    memMat: { 1: { label: "C30", E, nu: 0.2 } },
    memSec: { 1: { type: "rect", b, h } },
    nodeLoads: { 2: { fx: Fx, fy: -P } },
    pDelta: false
  });
  const ana2PDelta = FrameSolver.solve({
    model: col2D, NSUB: 8,
    memMat: { 1: { label: "C30", E, nu: 0.2 } },
    memSec: { 1: { type: "rect", b, h } },
    nodeLoads: { 2: { fx: Fx, fy: -P } },
    pDelta: true
  });
  const u1_2d = Math.abs(ana2First.u[3 * ana2First.idx[2]]);
  const u2_2d = Math.abs(ana2PDelta.u[3 * ana2PDelta.idx[2]]);
  const ratio2D = u2_2d / u1_2d;
  const err2D = Math.abs(ratio2D - exactAmp) / exactAmp;
  check("2D 悬臂柱二阶 P-Δ 几何刚度位移放大系数与弹性稳定解析解吻合 (< 1%)",
    ana2PDelta.ok && ana2PDelta.pDelta && ana2PDelta.pDelta.enabled && err2D < 0.01,
    `ratio=${ratio2D.toFixed(5)}, exact=${exactAmp.toFixed(5)}, err=${(err2D * 100).toFixed(3)}%`);

  // 4B: 模拟施工加载 3（逐层施工找平 vs 一次性加载）
  // 4 层 2×1 跨 3D 框架：中柱截面极大 (1.0×1.0m), 边柱截面较小 (0.35×0.35m)
  const yjkC = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6], stories: 4,
    firstHeight: 3.6, typicalHeight: 3.6,
    colSec: { type: "rect", b: 0.35, h: 0.35 },
    beamSec: { type: "rect", b: 0.3, h: 0.6 },
    slabD: 0, slabL: 0, slabLoadMode: "twoWay"
  });
  const sfC = yjkC.stdFloors[0];
  // 将中柱 (x=6) 截面改为 1.0×1.0m（模拟核心筒轴向刚度远大于外框柱）
  sfC.columns.forEach((c) => {
    const nd = sfC.nodes.find((n) => n.id === c.nodeId);
    if (nd && Math.abs(nd.x - 6) < 0.1) { c.sec = { type: "rect", b: 1.0, h: 1.0 }; }
  });
  const compC = FrameYJK.compile(yjkC);
  const deadMemLoads = {};
  compC.model.members.forEach((m) => {
    if (m.type === "beam") { deadMemLoads[m.id] = [{ type: "udl", q: -30 }]; }
  });
  const deadNodeLoads = {};
  compC.model.nodes.forEach((n) => {
    if (n.z > 0.5) {
      deadNodeLoads[n.id] = { fx: 0, fy: 0, fz: Math.abs(n.x - 6) < 0.1 ? -120 : -200 };
    }
  });
  const storeC = { D: { memLoads: deadMemLoads, nodeLoads: deadNodeLoads, areaLoads: {} } };
  const baseCtxC = {
    model: compC.model, NSUB: 4, AMESH: 1,
    memMat: compC.memMat, memSec: compC.memSec,
    areaMat: compC.areaMat, areaSec: compC.areaSec
  };
  const solvedOneShot = FrameLoadCases.solveAllCases(FrameSolver.solve, baseCtxC, storeC, { constructionSim: false });
  const solvedStaged = FrameLoadCases.solveAllCases(FrameSolver.solve, baseCtxC, storeC, { constructionSim: true });
  const anaOne = solvedOneShot.caseAnas.D, anaStg = solvedStaged.caseAnas.D;

  const topBeams = compC.model.members.filter((m) => {
    const na = compC.model.nodes.find((n) => n.id === m.a);
    const nb = compC.model.nodes.find((n) => n.id === m.b);
    return m.type === "beam" && Math.abs(na.z - 14.4) < 0.1 && Math.abs(nb.z - 14.4) < 0.1 && Math.abs(na.y) < 0.1 && Math.abs(nb.y) < 0.1;
  });
  const maxTopM = (ana) => {
    let mx = 0;
    topBeams.forEach((m) => {
      const s0 = FrameLoadCases.sampleMemberFromAna(ana, m.id, 0);
      const s1 = FrameLoadCases.sampleMemberFromAna(ana, m.id, m.L || 6);
      mx = Math.max(mx, Math.abs(s0.M), Math.abs(s1.M));
    });
    return mx;
  };
  const mTopOne = maxTopM(anaOne), mTopStg = maxTopM(anaStg);
  const rzOne = anaOne.reactions ? anaOne.reactions.rz : 0;
  const rzStg = anaStg.reactions ? anaStg.reactions.rz : 0;
  const rzErr = Math.abs(rzStg - rzOne) / Math.max(1, Math.abs(rzOne));

  check("模拟施工加载 3：逐层找平显著减小顶层框架梁差异沉降附加弯矩",
    anaStg.ok && anaStg.constructionSim && anaStg.constructionSim.stages === 4 && mTopStg < mTopOne * 0.98,
    `stages=${anaStg.constructionSim && anaStg.constructionSim.stages}, M_top(oneShot)=${mTopOne.toFixed(2)}, M_top(staged)=${mTopStg.toFixed(2)}`);
  check("模拟施工加载 3：总竖向支座反力 ΣRz 与一次性加载精确守恒 (< 1e-4)",
    rzErr < 1e-4,
    `ΣRz(oneShot)=${rzOne.toFixed(2)}kN, ΣRz(staged)=${rzStg.toFixed(2)}kN, err=${rzErr.toExponential(2)}`);

  // 4C: 地下室 m 法侧向土弹簧 + 地下室与首层侧向刚度比判定（GB 50011 §6.1.14）
  const yjkB = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6, 6], stories: 4,
    firstHeight: 4.0, typicalHeight: 3.6,
    colSec: { type: "rect", b: 0.6, h: 0.6 },
    beamSec: { type: "rect", b: 0.3, h: 0.6 },
    slabD: 0, slabL: 0, slabLoadMode: "twoWay"
  });
  const sfUp = yjkB.stdFloors[0];
  const sfBsmt = FrameYJK.cloneStdFloor(yjkB, sfUp.id, { name: "地下室标准层" });
  // 地下室四周沿 X 向加 300mm 剪力挡土墙
  const pt = (x, y) => FrameYJK.findOrAddStdNode(sfBsmt, x, y).id;
  FrameYJK.addStdWall(sfBsmt, pt(0, 0), pt(6, 0), { t: 0.3 });
  FrameYJK.addStdWall(sfBsmt, pt(6, 0), pt(12, 0), { t: 0.3 });
  FrameYJK.addStdWall(sfBsmt, pt(0, 12), pt(6, 12), { t: 0.3 });
  FrameYJK.addStdWall(sfBsmt, pt(6, 12), pt(12, 12), { t: 0.3 });

  // 第 1 层设为地下室 B1（isBasement: true），2-4 层用地上标准层
  yjkB.storyAssembly[0].stdFloorId = sfBsmt.id;
  yjkB.storyAssembly[0].name = "B1";
  yjkB.storyAssembly[0].isBasement = true;
  yjkB.storyAssembly[1].name = "1F";
  yjkB.storyAssembly[2].name = "2F";
  yjkB.storyAssembly[3].name = "3F";

  const compB = FrameYJK.compile(yjkB);
  const eqLoads = {};
  compB.model.nodes.forEach((n) => {
    if (n.z > 0.5) { eqLoads[n.id] = { fx: 25 * (n.z / 3.6), fy: 0, fz: 0 }; }
  });
  const anaNoSoil = FrameSolver.solve({
    model: compB.model, NSUB: 3, AMESH: 1,
    memMat: compB.memMat, memSec: compB.memSec,
    areaMat: compB.areaMat, areaSec: compB.areaSec,
    nodeLoads: eqLoads, soilM: 0
  });
  const anaSoil = FrameSolver.solve({
    model: compB.model, NSUB: 3, AMESH: 1,
    memMat: compB.memMat, memSec: compB.memSec,
    areaMat: compB.areaMat, areaSec: compB.areaSec,
    nodeLoads: eqLoads, soilM: 15000
  });
  const b1Node = compB.model.nodes.find((n) => Math.abs(n.z - 4.0) < 0.1 && Math.abs(n.x) < 0.1 && Math.abs(n.y) < 0.1);
  const uxB1NoSoil = Math.abs(anaNoSoil.u[6 * anaNoSoil.idx[b1Node.id]]);
  const uxB1Soil = Math.abs(anaSoil.u[6 * anaSoil.idx[b1Node.id]]);

  check("地下室 m 法侧向土弹簧 (soilM=15000) 成功施加并减小地下室顶板侧移",
    anaSoil.ok && anaSoil.soilSpringsApplied > 0 && uxB1Soil < uxB1NoSoil * 0.99,
    `springs=${anaSoil.soilSpringsApplied}, ux_B1(m=0)=${(uxB1NoSoil * 1000).toFixed(4)}mm, ux_B1(m=15000)=${(uxB1Soil * 1000).toFixed(4)}mm`);

  const repB = FrameOverallReport.evaluate({
    model: compB.model, memMat: compB.memMat, memSec: compB.memSec,
    areaMat: compB.areaMat, areaSec: compB.areaSec,
    ana: anaSoil, caseAnas: { Ex: anaSoil },
    loadCaseStore: { Ex: { nodeLoads: eqLoads, memLoads: {}, areaLoads: {} } },
    overallCfg: { seismicGrade: "II" }
  });
  const htmlB = FrameOverallReport.renderHtml(repB);
  check("总体报告自动计算地下室与首层侧向刚度比（GB 50011 §6.1.14）并判定满足嵌固条件 (>=2.0)",
    repB.basementEmbed && repB.basementEmbed.ratio >= 2.0 && repB.basementEmbed.ok === true && htmlB.indexOf("地下室嵌固端刚度比判定") >= 0,
    repB.basementEmbed ? `K_bsmt/K_1F=${repB.basementEmbed.ratio.toFixed(2)}, ok=${repB.basementEmbed.ok}` : "missing");
}

console.log(`\n汇总：${nPass} PASS, ${nFail} FAIL`);
if (nFail > 0) { process.exit(1); }
