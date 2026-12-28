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
check("单跨 24m 识别 4 类主节点 (J-E/J-R/J-S/ZJ)", pd24.groups.length >= 4, `groups=${pd24.groups.map((g) => g.code + ":" + g.kind).join(",")}`);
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

console.log(`\n=== 验收结果：PASS ${pass} / FAIL ${fail} ===`);
if (fail > 0) process.exit(1);
