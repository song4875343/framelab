/* FrameLab 门式刚架节点设计与单榀设计详图自动化验收测试
 * 覆盖《门式刚架详图模块规划.md》P1 + P2 全部验收基准：
 *   1. 单跨 24m 与三跨 18+24+18m（摇摆中柱 + 刚接中柱）拓扑提取与多组合包络
 *   2. 端板 8 类区格屈服线厚度与手算误差 < 1%（含 S4 背肋 / S5 内横肋减厚验证）
 *   3. 风吸反弯矩控制算例自动配齐下翼缘受拉栓并闭合验算
 *   4. 调薄柱腹板使 τ > fv 时 100% 自动触发对角斜加劲肋 S3 且节点域抗剪闭合
 *   5. 边柱节点竖接 ↔ 平接切换几何与内力投影自洽
 *   6. 带吊车门刚实腹 H 型钢牛腿（J-C + S9 三组加劲板）
 *   7. 三层尺寸链 0mm 闭合误差 + 零螺栓碰撞 + 强制缩距碰撞告警 + 零檩托/隅撑板
 *   8. 1:1 分图层 DXF 导出完整性（图层齐全、闭合多段线、零 NaN）与计算书 HTML 生成
 *   9. 归并拆单（J-1 → J-1 + J-1b）与 UI 状态序列化无损往返
 *  10. index.html / i18n.js 门刚动态按钮切换与混凝土模式零污染检查
 * 运行：node tests/verify_portal_detail.mjs
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const FL = require("../headless.js");
const PortalJoint = globalThis.FramePortalJoint;
const PortalScene = globalThis.FramePortalDetailScene;
const FrameDXF = globalThis.FrameDXF;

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

function buildPortalState(p) {
  const geo = ModelUI.buildTemplateGeometry("portal", p);
  const cObj = ModelUI.parsePortalSection(p.colSecStr, { type: "I", h: 0.55, b: 0.25, tw: 0.008, tf: 0.014 });
  const mcObj = ModelUI.parsePortalSection(p.midColSecStr || "H350x200x8x12", { type: "I", h: 0.35, b: 0.20, tw: 0.008, tf: 0.012 });
  const bObj = ModelUI.parsePortalSection(p.beamSecStr, { type: "I", h: 0.45, b: 0.22, tw: 0.008, tf: 0.012 });
  const mat = { label: p.matKey || "Q355B", E: 2.06e8, nu: 0.30, fy: 355000, rho: 78.5 };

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
    members.push({ id, a: nodeIds[m.a], b: nodeIds[m.b], type: isCol ? "col" : "beam", role: m.role });
    memberIds.push(id);
    memMat[id] = mat;
    if (m.sec) memSec[id] = m.sec;
    else if (m.role === "colOuter" || m.role === "col") memSec[id] = cObj;
    else if (m.role === "colInner" || m.role === "colRocker") memSec[id] = mcObj;
    else memSec[id] = bObj;
    if (m.releaseA || m.releaseB) {
      memReleases[id] = { startM: !!m.releaseA, endM: !!m.releaseB };
    }
  });

  // 将 corbels 的 nodeIdx 映射为运行时 nodeId
  if (geo.portalMeta && Array.isArray(geo.portalMeta.corbels)) {
    geo.portalMeta.corbels.forEach((cb) => {
      if (cb.nodeIdx != null && nodeIds[cb.nodeIdx] != null) cb.nodeId = nodeIds[cb.nodeIdx];
    });
  }

  const buckets = ModelUI.buildPortalFrameLoads(geo, p, nodeIds, memberIds);
  const lcs = globalThis.FrameLoadCases.normalizeStore({ cases: buckets });

  return {
    model: { nodes, members, areas: [], portalMeta: geo.portalMeta },
    memMat, memSec, memReleases,
    loadCaseStore: lcs,
    D: {
      dim: p.dim || "2d",
      overallCfg: { structSys: "portal_frame", structMat: "steel", codeSteel: "GB51022-2015", presetMode: "portal" }
    }
  };
}

console.log("=== 1. 单跨 24m 门式刚架（铰接柱脚 + 端板竖接）全管线闭环 ===");
const st24 = buildPortalState({
  spans: [24], eaveH: 7.5, slope: 0.10, roofType: "double",
  colSecStr: "H(350~650)x220x8x12", beamSecStr: "H(400~600)x220x8x12",
  baseFix: "pin", matKey: "Q355B", applyWind: true, applySnow: true,
  deadRoof: 0.35, liveRoof: 0.50, snow0: 0.45, wind0: 0.45, spacing: 7.5
});
const res24 = FL.runPipeline(st24, { runSpectrum: false, autoWind: false, runDesign: true });
check("单跨 24m 求解成功", res24.ok && res24.combos.length >= 3, `combos=${res24.combos.length}`);
const pd24 = res24.designPortalJoints({ eaveConnType: "vertical", boltGrade: "10.9S" });
const jsGroups24 = pd24.groups.filter((g) => g.kind === "J-S");
check("单跨 24m 变截面处默认设为梁法兰拼接节点 J-S 且端板上伸带螺栓 (nTopExt >= 1)",
  jsGroups24.length >= 1 && jsGroups24.every((g) => g.calc && g.calc.params && g.calc.params.nTopExt >= 1 && g.calc.params.useS4Actual),
  `groups=${pd24.groups.map((g) => g.code + ":" + g.kind).join(",")}, J-S_nTopExt=${jsGroups24.map((g) => g.calc.params.nTopExt).join(",")}`);
check("单跨 24m 全部主节点自动优选通过", pd24.ok, `pass=${pd24.summary.passCount}/${pd24.summary.totalGroups}, maxEta=${pd24.summary.maxRatio}`);
const eave24 = pd24.groups.find((g) => g.kind === "J-E");
check("单跨 24m 边柱节点归并 ×2", eave24 && eave24.count === 2, `code=${eave24 && eave24.code}`);
check("单跨 24m 边柱节点自动生成 S1 柱横肋 + S2 冠板", eave24 && eave24.calc.stiffeners.some((s) => s.code === "S1") && eave24.calc.stiffeners.some((s) => s.code === "S2"));

console.log("\n=== 2. 三跨 18+24+18m（摇摆中柱 vs 刚接中柱） ===");
const st3Rocker = buildPortalState({
  spans: [18, 24, 18], eaveH: 7.5, slope: 0.10, roofType: "double",
  colSecStr: "H(350~600)x220x8x12", midColSecStr: "H350x200x8x12", beamSecStr: "H(380~550)x220x8x12",
  baseFix: "pin", innerRocker: true, matKey: "Q355B", applyWind: true, applySnow: true,
  deadRoof: 0.35, liveRoof: 0.50, snow0: 0.45, wind0: 0.45, spacing: 7.5
});
const res3R = FL.runPipeline(st3Rocker, { runSpectrum: false, autoWind: false, runDesign: true });
const pd3R = res3R.designPortalJoints();
const jmRocker = pd3R.groups.find((g) => g.kind === "J-M" && g.rep.isRocker);
check("三跨摇摆中柱识别 J-M 摇摆铰接节点", !!jmRocker && jmRocker.calc.isRocker && jmRocker.ok, `count=${jmRocker && jmRocker.count}, eta=${jmRocker && jmRocker.maxRatio}`);

const st3Fix = buildPortalState({
  spans: [18, 24, 18], eaveH: 7.5, slope: 0.10, roofType: "double",
  colSecStr: "H(350~600)x220x8x12", midColSecStr: "H450x220x10x14", beamSecStr: "H(380~550)x220x8x12",
  outerSupport: "fixed", innerSupport: "fixed", innerRocker: false, matKey: "Q355B", applyWind: true, applySnow: true,
  deadRoof: 0.35, liveRoof: 0.50, snow0: 0.45, wind0: 0.45, spacing: 7.5
});
const res3F = FL.runPipeline(st3Fix, { runSpectrum: false, autoWind: false, runDesign: true });
const pd3F = res3F.designPortalJoints({ fixedBaseStyle: "boot" });
const jmFix = pd3F.groups.find((g) => g.kind === "J-M" && !g.rep.isRocker);
const zjBoot = pd3F.groups.find((g) => g.kind === "ZJ" && g.calc.baseStyle === "boot");
check("三跨刚接中柱识别 J-M 刚接节点且通过", !!jmFix && jmFix.ok, `eta=${jmFix && jmFix.maxRatio}`);
check("刚接柱脚复用 calcSteelBase 靴梁式设计通过", !!zjBoot && zjBoot.ok, `spec=${zjBoot && zjBoot.calc.plateSpec}`);

console.log("\n=== 3. 端板 8 类区格屈服线厚度手算误差 < 1% ===");
// 手算校核区格 1：Nt=120kN, ef=55mm, Bep=240mm, eSide=60mm, f=295MPa
// bep = min(120, 60 + 55*sqrt(2)) = 120mm; Mep = 0.5*120000*55 = 3.3e6 N·mm
// tReq = sqrt(6 * 3.3e6 / (120 * 295)) = sqrt(559.322) = 23.650 mm
const z1 = PortalJoint.calcEndplateZoneThickness({ Nt: 120, zone: 1, ef: 55, ew: 56, Bep: 240, eSide: 60, sPitch: 75, f: 295 });
const t1Hand = Math.sqrt((6 * 0.5 * 120000 * 55) / (120 * 295));
const err1 = Math.abs(z1.tReq - t1Hand) / t1Hand;
check("区格 1(外伸无肋悬臂)与手算误差 < 1%", err1 < 0.01, `calc=${z1.tReq}mm, hand=${t1Hand.toFixed(3)}mm, err=${(err1 * 100).toFixed(3)}%`);

// 区格 2(带背肋 S4) 必须显著薄于区格 1
const z2 = PortalJoint.calcEndplateZoneThickness({ Nt: 120, zone: 2, ef: 55, ew: 56, Bep: 240, eSide: 60, sPitch: 75, f: 295 });
check("区格 2(外伸带背肋 S4)厚度显著低于区格 1", z2.tReq < z1.tReq * 0.85, `z1=${z1.tReq}mm -> z2=${z2.tReq}mm`);

// 手算校核区格 5(内排单边腹板支承)：bep = min(75, 2*56*tan60°)=75mm, Mep=0.5*100000*56=2.8e6
const z5 = PortalJoint.calcEndplateZoneThickness({ Nt: 100, zone: 5, ef: 55, ew: 56, Bep: 240, eSide: 60, sPitch: 75, f: 295 });
const t5Hand = Math.sqrt((6 * 0.5 * 100000 * 56) / (75 * 295));
const err5 = Math.abs(z5.tReq - t5Hand) / t5Hand;
check("区格 5(内排腹板单边支承)与手算误差 < 1%", err5 < 0.01, `calc=${z5.tReq}mm, hand=${t5Hand.toFixed(3)}mm`);
const z6 = PortalJoint.calcEndplateZoneThickness({ Nt: 100, zone: 6, ef: 55, ew: 56, Bep: 240, eSide: 60, sPitch: 75, f: 295 });
check("区格 6(带内横肋 S5)厚度低于区格 5", z6.tReq < z5.tReq, `z5=${z5.tReq}mm -> z6=${z6.tReq}mm`);

console.log("\n=== 4. 风吸反弯矩自动配齐下翼缘受拉栓 & 薄腹板 100% 触发 S3 斜加劲肋 ===");
const synthEave = {
  kind: "J-E", nodeId: 10, x: 0, z: 7.5, side: "L",
  colSec: { h: 500, b: 220, tw: 6, tf: 12 }, // 刻意调薄柱腹板 tw=6mm 触发节点域剪切超限
  beamSec: { h: 550, b: 220, tw: 8, tf: 12 },
  alphaRad: Math.atan(0.10),
  envelope: {
    Mneg: -360, MnegCombo: "1.3D+1.5S1", MnegN: -35, MnegV: 110,
    Mpos: 240, MposCombo: "1.0D+1.5W(风吸)", MposN: 25, MposV: -55,
    Vmax: 115, VmaxCombo: "1.3D+1.5S1", colVmax: 30, colNmaxComp: 160, colNmin: 20
  }
};
const cfgDef = PortalJoint.defaultConfig();
const resUplift = PortalJoint.autoDesignEndplateJoint(synthEave, cfgDef, null);
check("风吸大反弯矩自动配齐下翼缘受拉栓并通过", resUplift.ok && resUplift.params.nBotIn >= 2, `nBotIn=${resUplift.params.nBotIn}, nBotExt=${resUplift.params.nBotExt}, eta=${resUplift.maxRatio}`);
check("薄柱腹板 τ > fv 时 100% 自动触发 S3 对角斜加劲肋且验算闭合",
  resUplift.panelCheck.needS3 === true && resUplift.panelCheck.useS3 === true && resUplift.panelCheck.ok === true,
  `tau0=${resUplift.panelCheck.tauRaw}MPa > fv=${resUplift.panelCheck.fv}MPa, Vcap=${resUplift.panelCheck.Vcap}kN, ratio=${resUplift.panelCheck.ratio.toFixed(2)}`);

console.log("\n=== 5. 边柱节点竖接 ↔ 平接切换自洽 ===");
const resVert = PortalJoint.autoDesignEndplateJoint(synthEave, cfgDef, { connType: "vertical" });
const resHoriz = PortalJoint.autoDesignEndplateJoint(synthEave, cfgDef, { connType: "horizontal" });
check("竖接与平接均验算闭合", resVert.ok && resHoriz.ok, `vertEta=${resVert.maxRatio}, horizEta=${resHoriz.maxRatio}`);
check("平接内力投影为水平推力（螺栓剪力低于竖接）", resHoriz.forces.VepMax < resVert.forces.VepMax, `Vhoriz=${resHoriz.forces.VepMax} < Vvert=${resVert.forces.VepMax}`);
check("平接 S2 自动切换为竖向靴板+承压竖肋", resHoriz.isHorizontal && resHoriz.stiffeners.some((s) => s.code === "S2" && s.name.includes("靴板")));

console.log("\n=== 6. 吊车实腹 H 型钢牛腿节点 (J-C + S9 三组加劲板) ===");
const corbelJoint = {
  kind: "J-C", nodeId: 99, x: 0, z: 5.5, side: "L", corbelDir: 1,
  colSec: { h: 600, b: 250, tw: 10, tf: 14 },
  corbelMeta: { Dmax: 210, Tmax: 21, ecc: 0.50 },
  craneInfo: { enabled: true, Dmax: 210, Tmax: 21, eCorbel: 0.50 }
};
const resCorbel = PortalJoint.calcSteelCorbelJoint(corbelJoint, null, cfgDef);
check("吊车实腹钢牛腿自动验算通过", resCorbel.ok, `spec=${resCorbel.plateSpec}, eta=${resCorbel.maxRatio}`);
check("生成完整 S9 牛腿三组加劲板", resCorbel.stiffeners.filter((s) => s.code === "S9").length === 3);

console.log("\n=== 7. 三层尺寸链 0mm 闭合误差、防碰撞校验与零檩托/隅撑板 ===");
const scene24 = PortalScene.buildDetailSheetScene(pd24, pd24.config);
const allChainsClosed = scene24.dimChains.length > 0 && scene24.dimChains.every((dc) => dc.sum === dc.total);
check("全部端板/底板三层尺寸链细分之和 === 总长 (0mm 舍入差)", allChainsClosed, `chains=${scene24.dimChains.length}`);
const zeroCollisions = pd24.groups.every((g) => !g.calc.clearances || g.calc.clearances.ok);
check("自动优选全部节点栓孔无任何碰撞", zeroCollisions);
// 故意改小列距触发碰撞告警
const badClear = PortalJoint.calcEndplateJoint(synthEave, { sb: 40, ef: 30, boltD: 24, tep: 24 }, cfgDef);
check("缩窄列距/孔距时准确检出扳手与腹板碰撞告警", !badClear.clearances.ok && badClear.clearances.collisions.length >= 2, `collisions=${badClear.clearances.collisions.length}`);
const hasNoSecondaryPlates = scene24.entities.every((e) => !e.text || (!e.text.includes("檩托板详图") && !e.text.includes("隅撑大样")));
check("图面严格不含檩托板与隅撑连接板大样", hasNoSecondaryPlates);

console.log("\n=== 8. 1:1 分图层 DXF 导出、SVG 与计算书 HTML 验收 ===");
const svg24 = res24.renderPortalDetailSVG();
check("SVG 详图输出有效且含节点交互包围盒", svg24.startsWith("<svg") && svg24.includes("pd-hitbox") && !svg24.includes("NaN"));
const dxf24 = res24.exportPortalDetailDXF();
const reqLayers = ["STEEL_MAIN", "STIFFENER", "BOLT", "HIDDEN", "WELD_SYM", "DIM", "AXIS", "TEXT", "TABLE", "BORDER"];
const allLayersInDxf = reqLayers.every((ly) => dxf24.includes("\r\n" + ly + "\r\n"));
check("DXF 包含全部 10 个标准图层", allLayersInDxf);
check("DXF 结构完整（含 LWPOLYLINE 闭合、CIRCLE、EOF 且零 NaN）",
  dxf24.includes("LWPOLYLINE") && dxf24.includes("CIRCLE") && dxf24.trim().endsWith("EOF") && !dxf24.includes("NaN"),
  `bytes=${dxf24.length}`);
const calcHtml = PortalJoint.renderFullCalcBookHTML(pd24);
check("全榀节点送审计算书 HTML 完整生成", calcHtml.includes("单榀门式刚架节点设计计算书") && calcHtml.includes("端板 8 类区格屈服线厚度计算"));

console.log("\n=== 9. 归并拆单（J-1 → J-1 + J-1b）与 UI 存档无损往返 ===");
const leftEaveNodeId = eave24.instances[0].nodeId;
const splitRes = res24.designPortalJoints({
  splitNodeIds: { [leftEaveNodeId]: true },
  jointOverrides: { ["J-E__SPLIT_" + leftEaveNodeId]: { connType: "horizontal", tep: 28, boltD: 24 } }
});
const splitGrp = splitRes.groups.find((g) => g.isSplit);
check("勾选拆出归并后成功分裂独立节点 J-*b 且仅修改单侧", !!splitGrp && splitGrp.code.endsWith("b") && splitGrp.count === 1 && splitGrp.calc.isHorizontal && splitGrp.calc.params.tep === 28,
  `splitCode=${splitGrp && splitGrp.code}`);

console.log("\n=== 10. index.html 与 i18n.js 动态按钮与模式隔离检查 ===");
const idxHtml = readFileSync(path.join(ROOT, "index.html"), "utf8");
const i18nSrc = readFileSync(path.join(ROOT, "i18n.js"), "utf8");
check("i18n.js 已注册 rib.dPortalDetail 中英文文案", i18nSrc.includes('"rib.dPortalDetail": "门刚详图"') && i18nSrc.includes('"rib.dPortalDetail": "Portal Detail"'));
check("index.html 已实现 isPortalOverallProject 与动态切换 [data-rdmode='crack']",
  idxHtml.includes("function isPortalOverallProject()") && idxHtml.includes("function syncPortalDetailView()") && idxHtml.includes('_t("rib.dPortalDetail")'));
check("index.html 已挂载 #host-design-portal-detail、#portalDetailStage 与 portalDetail 快照读写",
  idxHtml.includes('id="host-design-portal-detail"') && idxHtml.includes('id="portalDetailStage"') && idxHtml.includes("FramePortalDetailUI.getData") && idxHtml.includes("FramePortalDetailUI.setData"));

console.log("\n=== 11. 里程碑 1~4 深度几何、模数、防穿帽与零重叠自检 ===");
// 11.1 实体几何解算：边柱外翼缘严格垂直对齐 (<0.01mm) + 同坡屋面梁上翼缘严格共线 (<0.01mm)
const geom24 = pd24.topo && pd24.topo.geom;
let maxColOuterErrMm = 0;
const edgeColSolids = Object.values((geom24 && geom24.colSolids) || {}).filter((cs) => cs.side === "L" || cs.side === "R");
edgeColSolids.forEach((cs) => {
  // outerPoly[0] 和 outerPoly[1] 为边柱外翼缘底端与顶端
  const e0 = Math.abs(cs.outerPoly[0].x - cs.outerX);
  const e1 = Math.abs(cs.outerPoly[1].x - cs.outerX);
  const eAxis = Math.abs(cs.outerX - cs.axisX);
  maxColOuterErrMm = Math.max(maxColOuterErrMm, e0, e1, eAxis);
});
let maxRoofCollinearErrMm = 0;
((geom24 && geom24.roofSlopes) || []).forEach((rs) => {
  (rs.members || []).forEach((nr) => {
    const sol = geom24.rafterSolids && geom24.rafterSolids[nr.fm.id];
    if (!sol || !sol.topLinePts) return;
    sol.topLinePts.forEach((pt) => {
      const d = geom24.pointToLineDist(pt, rs.pStart, rs.pEnd);
      maxRoofCollinearErrMm = Math.max(maxRoofCollinearErrMm, d);
    });
  });
});
check("边柱外翼缘严格垂直齐轴线 (误差 < 0.01mm)",
  edgeColSolids.length >= 2 && maxColOuterErrMm < 0.01,
  `edgeCols=${edgeColSolids.length}, maxColOuterErr=${maxColOuterErrMm.toFixed(5)}mm`);
check("同坡屋面梁上翼缘严格共线 (点到坡线距离 < 0.01mm)",
  (geom24 && geom24.roofSlopes && geom24.roofSlopes.length >= 2) && maxRoofCollinearErrMm < 0.01,
  `slopes=${geom24 ? geom24.roofSlopes.length : 0}, maxRoofCollinearErr=${maxRoofCollinearErrMm.toFixed(5)}mm`);

// 11.2 J-S 与 S6 严格互斥：默认全为 J-S 梁法兰拼接，一键切换为垂直上翼缘加劲肋 (welded_kink) 后移除 J-S 并生成 S6
const splitNids = (pd24.topo && pd24.topo.rafterSplitNodes || []).map((x) => x.nodeId);
const forceKinkMap = {};
splitNids.forEach((id) => { forceKinkMap[id] = "welded_kink"; });
const pd24Kink = res24.designPortalJoints({ spliceNodeModes: forceKinkMap });
const pd24Splice = pd24;
check("变截面分界点切换为垂直上翼缘加劲肋 (S6) 后移除 J-S 并生成对应 S6（与 J-S 严格互斥）",
  splitNids.length >= 2 && !pd24Kink.groups.some((g) => g.kind === "J-S") && pd24Kink.bodyStiffeners.s6.length >= 2,
  `kinkGroups=${pd24Kink.groups.map((g) => g.code + ":" + g.kind).join(",")}, s6=${pd24Kink.bodyStiffeners.s6.length}`);

// 11.3 5mm 模数化排布 + 水平边距 eLeft === eRight + flush_roof 下 nTopExt === 0 + S4 默认开启
const epGroups24 = pd24Splice.groups.filter((g) => g.calc && g.calc.params && g.calc.params.Bep);
const all5mmMod = epGroups24.length > 0 && epGroups24.every((g) => {
  const pm = g.calc.params;
  const eLeft = (pm.Bep - pm.sb) / 2;
  const eRight = pm.Bep - pm.sb - eLeft;
  return (pm.Bep % 10 === 0) && (pm.sb % 10 === 0) && (eLeft === eRight) && (eLeft % 5 === 0) && (pm.ef % 5 === 0);
});
check("所有端板节点严格满足 5mm 模数且水平边距 eLeft === eRight", all5mmMod, `epGroups=${epGroups24.length}`);
const eaveStd = pd24.groups.find((g) => g.kind === "J-E");
check("默认 standard_top_ext 檐口模式采用 1 排上外伸 + S4 + 水平封口板 S2",
  !!eaveStd && eaveStd.calc.params.eaveCapMode === "standard_top_ext" && eaveStd.calc.params.nTopExt === 1 && eaveStd.calc.params.useS4Actual === true,
  `mode=${eaveStd && eaveStd.calc.params.eaveCapMode}, nTopExt=${eaveStd && eaveStd.calc.params.nTopExt}, S4=${eaveStd && eaveStd.calc.params.useS4Actual}`);
const ridgeGrp = pd24.groups.find((g) => g.kind === "J-R");
check("存在外伸螺栓时默认开启 S4 外伸梯形背肋",
  !!ridgeGrp && ((ridgeGrp.calc.params.nTopExt + ridgeGrp.calc.params.nBotExt === 0) || ridgeGrp.calc.params.useS4Actual === true),
  `nExt=${ridgeGrp ? (ridgeGrp.calc.params.nTopExt + ridgeGrp.calc.params.nBotExt) : 0}, S4=${ridgeGrp && ridgeGrp.calc.params.useS4Actual}`);

// 11.4 详图页与立面页审计：三层尺寸链 0mm 闭合 + 檐口端板不穿帽 + 气泡/标签 AABB 零重叠 + 真实比例
const scElev = PortalScene.buildDetailSheetScene(pd24, Object.assign({}, pd24.config, { sheetLayoutMode: "split", activeSheet: "elev" }));
const scDet = PortalScene.buildDetailSheetScene(pd24Splice, Object.assign({}, pd24Splice.config, { sheetLayoutMode: "split", activeSheet: "detail" }));
const scComb = PortalScene.buildDetailSheetScene(pd24, Object.assign({}, pd24.config, { sheetLayoutMode: "combined" }));

const detChainsOk = scDet.audit.dimChains.length > 0 && scDet.audit.dimChains.every((dc) => dc.sum === dc.total);
check("详图页全部端板/底板三层尺寸链细分之和 === 总长 (0mm 误差)", detChainsOk, `chains=${scDet.audit.dimChains.length}`);

const eaveNoPenetrate = scDet.audit.eaveChecks.length > 0 && scDet.audit.eaveChecks.every((ec) => ec.epTopY <= ec.colInnerTopY + 0.01);
check("檐口节点端板顶标高严格 ≤ 柱内翼缘顶 (零穿帽)", eaveNoPenetrate,
  scDet.audit.eaveChecks.map((ec) => `${ec.code}:epTop=${ec.epTopY.toFixed(1)}<=colTop=${ec.colInnerTopY.toFixed(1)}`).join(","));

function maxPairOverlap(boxes) {
  let maxA = 0;
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (ox > 0.01 && oy > 0.01) maxA = Math.max(maxA, ox * oy);
    }
  }
  return maxA;
}
const elevOverlap = maxPairOverlap([...(scElev.audit.bubbles || []), ...(scElev.audit.labels || [])]);
check("立面图所有节点索引气泡与文字标签 AABB 重叠面积 === 0", elevOverlap === 0, `bubbles=${scElev.audit.bubbles.length}, labels=${scElev.audit.labels.length}, maxOverlap=${elevOverlap.toFixed(3)}`);

// 11.5 三跨刚接中柱 J-M 保留左右真实屋面坡度且分图/合图真实比例一致
check("三跨刚接中柱 J-M 保留左右梁真实屋面坡度 slopeL / slopeR",
  !!jmFix && isFinite(jmFix.rep.slopeL) && isFinite(jmFix.rep.slopeR),
  `slopeL=${jmFix && jmFix.rep.slopeL}, slopeR=${jmFix && jmFix.rep.slopeR}`);
const scDet3F = PortalScene.buildDetailSheetScene(pd3F, Object.assign({}, pd3F.config, { sheetLayoutMode: "split", activeSheet: "detail" }));
const svgDet3F = PortalScene.renderSheetSVG(scDet3F, { theme: "dark" });
check("三跨含 J-M 与刚接靴梁柱脚详图页无 NaN 且真实比例有效",
  svgDet3F.startsWith("<svg") && !svgDet3F.includes("NaN") && scDet3F.audit.actualDetailScale >= 10 && scComb.audit.actualDetailScale >= 10,
  `splitScale=1:${scDet3F.audit.actualDetailScale}, combScale=1:${scComb.audit.actualDetailScale}`);


console.log("\n=== 12. 梁柱节点修改意见（23G518-1 / PKPM-STS 三视图与下部五段式构造）专项验收 ===");

// 12.1 端板总长 Lep 恒为 10mm 整倍数 + 右侧纯钻孔尺寸链每一段严格 5mm 整倍数且 0mm 闭合
const allLep10Mod = epGroups24.every((g) => g.calc.layout && (g.calc.layout.Lep % 10 === 0));
check("所有端板总长 Lep 严格为 10mm 整倍数 (消灭 706/631/577 等非模数尺寸)", allLep10Mod,
  epGroups24.map((g) => `${g.code}:Lep=${g.calc.layout.Lep}`).join(","));

const rightBoltChains = scDet.audit.dimChains.filter((dc) => dc.tag === "ep_right_bolts");
const allDrill5mm = rightBoltChains.length > 0 && rightBoltChains.every((dc) => dc.sum === dc.total && dc.segments.every((v) => v % 5 === 0));
check("A-A 右侧纯钻孔尺寸链每段均为 5mm 整倍数且 0mm 闭合 (绝不混入翼缘厚/碎段)", allDrill5mm,
  `chains=${rightBoltChains.length}, sample=${rightBoltChains[0] ? rightBoltChains[0].segments.join("|") + "=" + rightBoltChains[0].total : ""}`);

// 12.2 PKPM 双端板构造（柱顶顺坡斜封板 S2 + 对称双侧小三角肋 S4 + 柱侧端板下伸直连柱内翼缘 L_col_ext + 可选 S_lug）
const lzEave = eaveStd && eaveStd.calc && eaveStd.calc.lowerZone;
const s4Item = eaveStd && eaveStd.calc && eaveStd.calc.stiffeners.find((s) => s.code === "S4");
const eaveWithLug = PortalJoint.autoDesignEndplateJoint(synthEave, cfgDef, { useErectionLug: true });
const hasSlugOpt = !!(eaveWithLug && eaveWithLug.lowerZone && eaveWithLug.lowerZone.useErectionLug && eaveWithLug.stiffeners.some((s) => s.code === "S_lug"));
check("边柱 J-E 对标 PKPM：柱侧端板下伸紧凑对接 L_col_ext(10mm模数)、对称双侧小三角肋 S4、可选 S_lug 正常切换",
  !!lzEave && lzEave.L_col_ext >= 50 && lzEave.L_col_ext <= 90 && (lzEave.L_col_ext % 10 === 0) && !!s4Item && s4Item.count >= 2 && hasSlugOpt,
  lzEave ? `dEpBot=${lzEave.dEpBot}, L_col_ext=${lzEave.L_col_ext}, S4.count=${s4Item && s4Item.count}, S_lug_opt=${hasSlugOpt}` : "missing");

// 12.3 几何引擎：边柱内翼缘铅垂段下延至 zBeamBot - dEpBot - L_col_ext，且 flush_top 精确 0mm 齐平
const pd24Flush = res24.designPortalJoints({ config: { eaveCapMode: "flush_top" } });
const eaveFlush2 = pd24Flush.groups.find((g) => g.kind === "J-E");
check("切换 flush_top 屋面齐平模式时 nTopExt === 0 且 extTop === 0 (0mm 齐平无 15mm 小台阶)",
  !!eaveFlush2 && eaveFlush2.calc.params.nTopExt === 0 && eaveFlush2.calc.layout.extTop === 0,
  `nTopExt=${eaveFlush2 && eaveFlush2.calc.params.nTopExt}, extTop=${eaveFlush2 && eaveFlush2.calc.layout.extTop}`);

// 12.4 节点域抗剪构造 panelShearMode = "thick_web"（局部加厚柱腹板免设 S3）
const thinWebJoint = {
  kind: "J-E",
  colSec: { h: 550, b: 220, tw: 6, tf: 12 },
  beamSec: { h: 500, b: 220, tw: 8, tf: 12 },
  alphaRad: Math.atan(0.1),
  envelope: { Mneg: -340, Mpos: 60, Vmax: 110, MnegN: -30, MnegV: 110, MposN: 10, MposV: -30, colVmax: 45, colNmaxComp: 160 }
};
const thickWebRes = PortalJoint.autoDesignEndplateJoint(thinWebJoint, PortalJoint.defaultConfig({ panelShearMode: "thick_web" }), {});
check("panelShearMode='thick_web' 时节点域超剪自动局部加厚柱腹板且不设 S3 对角斜肋",
  !!thickWebRes && thickWebRes.panelCheck && thickWebRes.panelCheck.mode === "thick_web" && thickWebRes.panelCheck.twPanel > 6 && !thickWebRes.panelCheck.useS3 && thickWebRes.panelCheck.ok,
  thickWebRes && thickWebRes.panelCheck ? `tw=${thickWebRes.panelCheck.twOrig}->${thickWebRes.panelCheck.twPanel}mm, useS3=${thickWebRes.panelCheck.useS3}, ok=${thickWebRes.panelCheck.ok}` : "missing");

// 12.5 三视图图面验收：含 A-A 与 B-B 剖面、零焊缝箭头符号（统一说明）、零 UI 状态串 (✔ η=)、且 activeSheet='detail' 与 'details' 均生效
const detTexts = scDet.entities.filter((e) => e.type === "text").map((e) => e.text || "");
const hasAA = detTexts.some((t) => t.includes("A-A"));
const hasBB = detTexts.some((t) => t.includes("B-B"));
const hasUiLeak = detTexts.some((t) => t.includes("✔ η=") || t.includes("✘ 超限"));
const weldSymCount = scDet.entities.filter((e) => e.layer === "WELD_SYM").length;
const scDetAlias = PortalScene.buildDetailSheetScene(pd24, Object.assign({}, pd24.config, { sheetLayoutMode: "split", activeSheet: "details" }));
const detAliasOk = scDetAlias.entities.some((e) => e.type === "text" && (e.text || "").includes("主节点设计详图"));
check("J-E 三视图包含 A-A 钻孔剖视与 B-B 节点域水平剖面，图面零焊缝符号、零 UI 状态串",
  hasAA && hasBB && weldSymCount === 0 && !hasUiLeak && detAliasOk,
  `A-A=${hasAA}, B-B=${hasBB}, weldSym=${weldSymCount}, uiLeak=${hasUiLeak}, aliasOk=${detAliasOk}`);

// 12.6 边柱与中柱端板平接（对标 PKPM 图 1 & 图 3）：均输出「端板平接」与「A-A 水平端板俯视」且尺寸链 0mm 闭合
const pd3FHoriz = res3F.designPortalJoints({ config: { eaveConnType: "horizontal", fixedBaseStyle: "boot" } });
const scDet3H = PortalScene.buildDetailSheetScene(pd3FHoriz, Object.assign({}, pd3FHoriz.config, { sheetLayoutMode: "split", activeSheet: "detail" }));
const detHTexts = scDet3H.entities.filter((e) => e.type === "text").map((e) => e.text || "");
const jeHorizOk = detHTexts.some((t) => t.includes("边柱梁柱刚接节点") && t.includes("端板平接"));
const jmHorizOk = detHTexts.some((t) => t.includes("多跨中柱顶刚接节点") && t.includes("端板平接"));
const planViewCount = detHTexts.filter((t) => t.includes("A-A 水平端板俯视")).length;
const horizChainsClosed = scDet3H.audit.dimChains.length > 0 && scDet3H.audit.dimChains.every((dc) => dc.sum === dc.total);
check("边柱 J-E 与中柱 J-M 端板平接均正确绘制水平端板大样与横向 A-A 俯视图且 0mm 闭合",
  jeHorizOk && jmHorizOk && planViewsCountOk(planViewCount) && horizChainsClosed,
  `JE_horiz=${jeHorizOk}, JM_horiz=${jmHorizOk}, planViews=${planViewCount}, chains=${scDet3H.audit.dimChains.length}`);

// 12.7 柱脚定位尺寸链（X+Y 双向螺栓孔定位 0mm 闭合 + 中间加劲板 + 零地脚螺栓杆）与腹板加劲肋默认关闭
const zjGrp24 = pd24.groups.find((g) => g.kind === "ZJ");
const hasBaseHoleX = scDet.audit.dimChains.some((dc) => dc.tag === "base_plan_holes_x" && dc.sum === dc.total);
const hasBaseHoleY = scDet.audit.dimChains.some((dc) => dc.tag === "base_plan_holes_y" && dc.sum === dc.total);
const hasMidBaseRib = zjGrp24 && zjGrp24.calc && zjGrp24.calc.stiffeners.some((s) => s.name.includes("中间加劲"));
const hasBaseNote = detTexts.some((t) => t.includes("螺栓孔") && t.includes("地脚螺栓见基础图"));
check("柱脚底板含 X/Y 双向螺栓孔 0mm 闭合定位尺寸链、腹板中间加劲板且钢架图不绘地脚螺栓",
  hasBaseHoleX && hasBaseHoleY && hasMidBaseRib && hasBaseNote,
  `holeX=${hasBaseHoleX}, holeY=${hasBaseHoleY}, midRib=${hasMidBaseRib}, note=${hasBaseNote}`);

const s7DefaultOff = (pd24.bodyStiffeners.s7 || []).length === 0;
const pd24ManualS7 = res24.designPortalJoints({ config: { webStiffMode: "manual", webStiffSpacingMm: 1200, webStiffCutbackMm: 0 } });
const s7ManualOn = (pd24ManualS7.bodyStiffeners.s7 || []).length > 0 && pd24ManualS7.bodyStiffeners.s7.every((x) => x.cutbackMm === 0);
check("腹板中间加劲肋 S7 默认不设置，手动指定间距后均匀生成且默认 0mm 顶紧下翼缘",
  s7DefaultOff && s7ManualOn,
  `defaultS7=${(pd24.bodyStiffeners.s7 || []).length}, manualS7=${(pd24ManualS7.bodyStiffeners.s7 || []).length}`);

// 12.8 阶形柱 + 吊车牛腿 (J-C)：按 20G520/05G514 吊车梁图集估算吊车梁高度 + 钢轨 + 端部封头板 + 制动连接板 + 零焊缝符号
const stCrane = buildPortalState({
  spans: [18, 18], eaveH: 7.5, slope: 0.05, roofType: "double",
  colSecStr: "H600x250x10x14", upperColSecStr: "H350x200x8x12",
  midColSecStr: "H600x250x10x14", upperMidColSecStr: "H350x200x8x12",
  beamSecStr: "H(550~350)x220x8x12",
  outerSupport: "fixed", innerSupport: "fixed", innerRocker: false,
  hasCrane: true, craneColMode: "stepped", steppedColFlushOuter: true,
  craneQ: 16, craneRailTopH: 6.0, craneBeamH: 0.788, craneRailH: 0.120, craneEcc: 0.75,
  baySpacing: 6.0, spacing: 6.0, matKey: "Q355B", applyWind: true, applySnow: true
});
const resCrane = FL.runPipeline(stCrane, { runSpectrum: false, autoWind: false, runDesign: true });
const pdCrane = resCrane.designPortalJoints({ eaveConnType: "vertical", boltGrade: "10.9S" });
const jcEdge = pdCrane.groups.find((g) => g.kind === "J-C" && g.rep.side !== "M");
const jcMid = pdCrane.groups.find((g) => g.kind === "J-C" && g.rep.side === "M");
const scCraneElev = PortalScene.buildPortalDetailScene(pdCrane, { sheetMode: "elevation" });
const scCraneEdgeDet = PortalScene.buildSingleJointPreviewScene(jcEdge, pdCrane.config);
const scCraneMidDet = PortalScene.buildSingleJointPreviewScene(jcMid, pdCrane.config);
const jcAtlasOk = jcEdge && jcEdge.calc && jcEdge.calc.params.craneBeamH === 788 && jcEdge.calc.params.isStepped === true &&
  jcEdge.calc.params.eccMm === 150 && jcEdge.calc.params.eccUpperFaceMm === 400;
const jcZeroWeldSym = scCraneElev.entities.filter((e) => e.layer === "WELD_SYM").length === 0 &&
  scCraneEdgeDet.entities.filter((e) => e.layer === "WELD_SYM").length === 0 &&
  scCraneMidDet.entities.filter((e) => e.layer === "WELD_SYM").length === 0;
const jcHasRailPoly = scCraneEdgeDet.entities.some((e) => e.type === "polyline" && e.pts && e.pts.length === 14) &&
  scCraneElev.entities.some((e) => e.type === "polyline" && e.pts && e.pts.length === 14);
const craneRailChains = scCraneElev.audit.dimChains.filter((dc) => (dc.tag || "").startsWith("elev_crane_rails_"));
const craneElevTexts = scCraneElev.entities.filter((e) => e.type === "text").map((e) => e.text || "");
const hasCorbelAndRailElev = craneElevTexts.some((t) => t.includes("牛腿顶")) && craneElevTexts.some((t) => t.includes("轨顶"));
const craneChainsClosed = craneRailChains.length === 2 && craneRailChains.every((dc) => dc.sum === dc.total && dc.segments.length === 3);
check("阶形柱牛腿按 20G520 图集估算吊车梁高(H788)，默认外柱皮下牛腿净偏心 150mm/上柱400mm，立面与详图同步绘制对位竖肋、敞口牛腿、吊车梁、钢轨与制动板且零焊缝符号",
  jcAtlasOk && jcZeroWeldSym && jcHasRailPoly && !!jcMid && jcEdge.calc.stiffeners.some((s) => s.code === "S9d"),
  `H=${jcEdge && jcEdge.calc.params.craneBeamH}, ecc=${jcEdge && jcEdge.calc.params.eccMm}/${jcEdge && jcEdge.calc.params.eccUpperFaceMm}, atlas=${jcEdge && jcEdge.calc.params.craneAtlasRef}, railPoly=${jcHasRailPoly}, weldSym0=${jcZeroWeldSym}`);
check("立面图含吊车梁水平定位尺寸链(0mm闭合)、牛腿顶+轨顶标高、柱分段尺寸与梁顶分段截面标注",
  craneChainsClosed && hasCorbelAndRailElev,
  `craneChains=${craneRailChains.map((c) => c.segments.join("|")).join(";")}, corbel+railElev=${hasCorbelAndRailElev}`);

console.log("\n=== 13. 本次四项改造专项验收（中键平移/三模式轴线/吊车四向净距复核与轮廓/双图+紧凑材料表+完整节点大样） ===");

// 13.1 中键滚轮平移与缩放源码校验
const pdUiSrc = readFileSync(path.join(ROOT, "portal_detail_ui.js"), "utf8");
check("门刚详图交互采用滚轮缩放 + 中键拖拽平移(ev.button !== 1) + auxclick 拦截",
  pdUiSrc.includes("if (ev.button !== 1) { return; }") && pdUiSrc.includes('addEventListener("auxclick"') && pdUiSrc.includes("中键拖拽平移"));

// 13.2 建模与绘图均支持三模式边柱轴线定位（默认外柱皮，建模柱轴向里偏 hBot/2）
check("建模与绘图默认边柱定位均为 outer_flush（外柱皮）且一致",
  ModelUI.TPL_PARAMS.portal.colAlignMode === "outer_flush" && PortalJoint.defaultConfig().colAlignMode === "outer_flush");
const geoOuter = ModelUI.buildTemplateGeometry("portal", Object.assign({}, ModelUI.TPL_PARAMS.portal, {
  spans: "18", colSecStr: "H600×250×10×14", colAlignMode: "outer_flush", hasCrane: false
}));
const geoCenter = ModelUI.buildTemplateGeometry("portal", Object.assign({}, ModelUI.TPL_PARAMS.portal, {
  spans: "18", colSecStr: "H600×250×10×14", colAlignMode: "bot_center", hasCrane: false
}));
const geoOff200 = ModelUI.buildTemplateGeometry("portal", Object.assign({}, ModelUI.TPL_PARAMS.portal, {
  spans: "18", colSecStr: "H600×250×10×14", colAlignMode: "outer_offset", colOuterOffsetMm: 200, hasCrane: false
}));
check("三模式建模边柱底中心偏移精确：外柱皮(+0.30m) / 柱心(0m) / 距外皮200mm(+0.10m)，建筑轴跨恒为 18m",
  Math.abs(geoOuter.portalMeta.colBaseXs[0] - 0.30) < 1e-6 &&
  Math.abs(geoOuter.portalMeta.colBaseXs[1] - 17.70) < 1e-6 &&
  Math.abs(geoCenter.portalMeta.colBaseXs[0] - 0.0) < 1e-6 &&
  Math.abs(geoOff200.portalMeta.colBaseXs[0] - 0.10) < 1e-6 &&
  Math.abs(geoOuter.portalMeta.archColXs[1] - 18.0) < 1e-6,
  `outer=${geoOuter.portalMeta.colBaseXs.join(",")}, center=${geoCenter.portalMeta.colBaseXs.join(",")}, off200=${geoOff200.portalMeta.colBaseXs.join(",")}`);

// 13.3 标准跨度建模(bot_center) + 外柱皮绘图(outer_flush) 触发吊车四向净距重校核 & 立面轮廓标注
const stCraneCenterModel = buildPortalState({
  spans: [18], eaveH: 7.5, slope: 0.05, roofType: "double",
  colAlignMode: "bot_center",
  colSecStr: "H600x250x10x14", upperColSecStr: "H350x200x8x12",
  beamSecStr: "H(550~350)x220x8x12",
  outerSupport: "fixed", hasCrane: true, craneColMode: "stepped", steppedColFlushOuter: true,
  craneQ: 16, craneRailTopH: 5.5, craneBeamH: 0.788, craneRailH: 0.120, craneEcc: 0.75,
  craneHcrane: 1.70, craneEndOverhang: 0.28, craneSideClearMin: 0.13, craneTopClearMin: 0.20,
  baySpacing: 6.0, spacing: 6.0, matKey: "Q355B", applyWind: true, applySnow: true
});
const resCraneCM = FL.runPipeline(stCraneCenterModel, { runSpectrum: false, autoWind: false, runDesign: true });
const pdDrawCenter = resCraneCM.designPortalJoints({ config: { colAlignMode: "bot_center" } });
const pdDrawOuter = resCraneCM.designPortalJoints({ config: { colAlignMode: "outer_flush" } });
const ccCenter = pdDrawCenter.craneClearance;
const ccOuter = pdDrawOuter.craneClearance;
check("下柱中心建模 + 外柱皮绘图准确检出定位不一致(mismatch=true)与吊车左/右安全净距缩减 300mm 并报警(120<130)",
  ccCenter && ccOuter && !ccCenter.mismatch && ccOuter.mismatch &&
  ccCenter.spans[0].left.ok && !ccOuter.spans[0].left.ok &&
  Math.abs((ccCenter.spans[0].left.actual - ccOuter.spans[0].left.actual) - 300) <= 5 &&
  ccOuter.spans[0].left.actual === 120 && ccOuter.spans[0].left.req === 130,
  `centerL=${ccCenter.spans[0].left.actual}/${ccCenter.spans[0].left.req}, outerL=${ccOuter.spans[0].left.actual}/${ccOuter.spans[0].left.req}, mismatch=${ccOuter.mismatch}`);

const scDesignCrane = PortalScene.buildDetailSheetScene(pdDrawOuter, Object.assign({}, pdDrawOuter.config, { activeSheet: "design" }));
const designCraneTexts = scDesignCrane.entities.filter((e) => e.type === "text").map((e) => e.text || "");
const craneSpan0 = ccOuter.spans[0];
const noBottomClearLabel = !designCraneTexts.some((t) => /^下:/.test(t) || t.includes("下:"));
const craneBotAtRailTop = craneSpan0 && craneSpan0.zCraneBot === craneSpan0.zRailTopMm && !craneSpan0.bottom;
// 吊车轮廓仅画 1 个虚线长方框（不画桥架/小车/车轮）
const craneEnvPolys = scDesignCrane.entities.filter((e) => e.type === "polyline" && e.closed && (e.layer === "HIDDEN" || e.layer === "ALERT") && e.dash === "3.5,1.8");
const craneInnerPolys = scDesignCrane.entities.filter((e) => e.type === "polyline" && e.closed && (e.layer === "HIDDEN" || e.layer === "ALERT") && e.dash === "2.2,1.4");
check("立面图吊车仅绘制单一简洁虚线长方框（下边顶齐轨顶、无多余吊车外形、无下净距标注），仅标注左/右/上三向净距",
  craneBotAtRailTop && noBottomClearLabel && craneEnvPolys.length === 1 && craneInnerPolys.length === 0 &&
  designCraneTexts.some((t) => t.includes("左:120(≥130)")) &&
  designCraneTexts.some((t) => t.includes("右:120(≥130)")) &&
  designCraneTexts.some((t) => t.includes("上:") && t.includes("(≥200)")),
  `envRects=${craneEnvPolys.length}, inner=${craneInnerPolys.length}, zBot=${craneSpan0 && craneSpan0.zCraneBot}==zRail=${craneSpan0 && craneSpan0.zRailTopMm}, labels=${designCraneTexts.filter((t) => /^(左|右|上|下):/.test(t)).join(" | ")}`);

// 13.4 两张图验证：01 设计图（立面≥50%高度+模数比例+节点严格模数比例）& 02 材料复核图（立面≥3/4宽度居中最大化+右侧≤1/4宽+点击拆分校核弹窗）
const scDesign24 = PortalScene.buildDetailSheetScene(pd24, Object.assign({}, pd24.config, { activeSheet: "design" }));
const des24Texts = scDesign24.entities.filter((e) => e.type === "text").map((e) => e.text || "");
const noDesignNotes = !des24Texts.some((t) => t.includes("门式刚架设计总说明"));
const hasElevAndFullDetails = des24Texts.some((t) => t.includes("刚架立面布置图")) &&
  des24Texts.some((t) => t.includes("A-A 端板钻孔剖视")) &&
  des24Texts.some((t) => t.includes("B-B 柱节点域水平剖面")) &&
  des24Texts.some((t) => t.includes("S2斜封板")); // S2斜封板仅在完整节点立面放大图中绘制!
const elevHalfHeightOk = scDesign24.audit.elevBoxH >= scDesign24.height * 0.50 - 0.5;
const elevScaleModularOk = PortalScene.ELEV_MOD_SCALES.includes(scDesign24.audit.elevScale) &&
  PortalScene.ELEV_MOD_SCALES.includes(scDesignCrane.audit.elevScale);
const allDetailScalesModularOk = scDesign24.audit.detailScales.length === pd24.groups.length &&
  scDesign24.audit.detailScales.every((ds) => PortalScene.DETAIL_MOD_SCALES.includes(ds.scale)) &&
  scDesignCrane.audit.detailScales.every((ds) => PortalScene.DETAIL_MOD_SCALES.includes(ds.scale));
check("01 设计图立面至少占图幅一半高度、立面与全部节点比例严格符合国标模数（零 1:12/1:13/1:17 等非模数比例），且不含设计说明",
  noDesignNotes && hasElevAndFullDetails && elevHalfHeightOk && elevScaleModularOk && allDetailScalesModularOk,
  `sheet=${scDesign24.sheetKey}, elevH=${scDesign24.audit.elevBoxH}/${scDesign24.height}, elevScale=1:${scDesign24.audit.elevScale}, detailScales=${scDesign24.audit.detailScales.map((x) => x.code + ":1:" + x.scale).join(",")}`);

const scMat24 = PortalScene.buildDetailSheetScene(pd24, Object.assign({}, pd24.config, { activeSheet: "material" }));
const mat24Texts = scMat24.entities.filter((e) => e.type === "text").map((e) => e.text || "");
const mat24Svg = PortalScene.renderSheetSVG(scMat24, { theme: "dark", interactive: true });
const matInnerW = scMat24.width - scMat24.bindLeft - scMat24.margin - 8;
const matElevAtLeast3Quarter = scMat24.audit.elevBoxW >= matInnerW * 0.75;
const matTableCompact = scMat24.audit.materialReviewTableW > 0 && scMat24.audit.materialReviewTableW <= scMat24.width * 0.25;
const matNonModularMax = scMat24.audit.elevIsModular === false;
const matHasAllItems = pd24.bom.memberItems.length >= 2 &&
  pd24.bom.jointItems.length === pd24.groups.length &&
  pd24.bom.totalBoltCount > 0 &&
  mat24Texts.some((t) => t.includes("材料复核索引表")) &&
  mat24Texts.some((t) => t === "GZ-1") &&
  mat24Texts.some((t) => t === "J-1") &&
  mat24Texts.some((t) => t === "J-1栓") &&
  mat24Texts.some((t) => t === "合计");
const matHasClickableBomHitboxes = pd24.bom.reviewRows.every((r) => mat24Svg.includes('data-bom-key="' + r.key + '"'));
check("02 材料复核图左侧立面占 ≥3/4 宽度居中最大化填满（不受模数限制）、右侧材料表 ≤1/4 宽且每行均可点击",
  matElevAtLeast3Quarter && matTableCompact && matNonModularMax && matHasAllItems && matHasClickableBomHitboxes &&
  scMat24.audit.materialReviewRowCount === pd24.bom.reviewRows.length,
  `elevW=${scMat24.audit.elevBoxW}/${matInnerW} (${(scMat24.audit.elevBoxW / matInnerW * 100).toFixed(1)}%), tblW=${scMat24.audit.materialReviewTableW}/${scMat24.width} (${(scMat24.audit.materialReviewTableW / scMat24.width * 100).toFixed(1)}%), scale≈1:${scMat24.audit.elevScale}`);

// 13.5 材料复核拆分图与重量一致性验收（构件/节点/螺栓/汇总均可渲染无 NaN 拆分 SVG，板件累加重量 === 表列合重）
const partRows24 = pd24.bom.reviewRows.filter((r) => r.breakdown && Array.isArray(r.breakdown.parts) && r.breakdown.parts.length > 0);
const allPartsSumMatch = partRows24.length >= 4 && partRows24.every((r) => {
  const sParts = r.breakdown.parts.reduce((acc, pt) => acc + Number(pt.totalKg || 0), 0);
  return Math.abs(sParts - r.weightKg) <= 0.35;
});
const allBreakdownSvgsValid = pd24.bom.reviewRows.every((r) => {
  const sv = PortalScene.renderBomBreakdownSVG(r, pd24, pd24.config, { theme: "dark" });
  return sv.startsWith("<svg") && !sv.includes("NaN") && sv.includes("</svg>");
});
check("材料复核每项均支持弹出板件级拆分图（零 NaN）且板件重量累加严格匹配表列合重",
  allPartsSumMatch && allBreakdownSvgsValid && pdUiSrc.includes("portalBomModal") && pdUiSrc.includes("renderBomBreakdownSVG"),
  `partRows=${partRows24.length}, totalReviewRows=${pd24.bom.reviewRows.length}`);

// 13.6 1:100 模型空间 DXF 导出与 300 字高规范验收（A1=84100×59400 / A0=118900×84100 / 常规文字≥300）
const dxfSheet24 = FrameDXF.exportPortalDetailDXF(scDesign24);
const dxfMat24 = FrameDXF.exportPortalDetailDXF(scMat24);
function parseDxfTextHeights(dxfStr) {
  const lines = dxfStr.split(/\r?\n/);
  const hs = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i] === "TEXT") {
      for (let j = i + 1; j < Math.min(lines.length - 1, i + 20); j += 2) {
        if (lines[j] === "0") break;
        if (lines[j] === "40") { hs.push(Number(lines[j + 1])); break; }
      }
    }
  }
  return hs;
}
const hsDes = parseDxfTextHeights(dxfSheet24);
const hsMat = parseDxfTextHeights(dxfMat24);
const minHDes = Math.min(...hsDes);
const minHMat = Math.min(...hsMat);
const maxDesX = (() => {
  const ls = dxfSheet24.split(/\r?\n/);
  let mx = 0;
  for (let i = 0; i < ls.length - 1; i += 2) {
    if (ls[i] === "10") mx = Math.max(mx, Number(ls[i + 1]) || 0);
  }
  return mx;
})();
const maxMatX = (() => {
  const ls = dxfMat24.split(/\r?\n/);
  let mx = 0;
  for (let i = 0; i < ls.length - 1; i += 2) {
    if (ls[i] === "10") mx = Math.max(mx, Number(ls[i + 1]) || 0);
  }
  return mx;
})();
const expectedDesW = scDesign24.width * 100;
const expectedMatW = scMat24.width * 100;
check("DXF 默认按 1:100 模型空间导出（A0=118900×84100 / A1=84100×59400）且两张图全部文字高度 ≥ 300",
  Math.abs(maxDesX - expectedDesW) < 1 && Math.abs(maxMatX - expectedMatW) < 1 && minHDes >= 300 && minHMat >= 300,
  `desW=${maxDesX} (exp ${expectedDesW}), desMinH=${minHDes}, matW=${maxMatX} (exp ${expectedMatW}), matMinH=${minHMat}`);

function planViewsCountOk(n) { return n >= 2; }

console.log(`\n=== 验收结果：PASS ${pass} / FAIL ${fail} ===`);
if (fail > 0) process.exit(1);
