/* FrameLab 门式刚架专项检查系统验证脚本（GB 51022-2015 · 独立于多高层体系）
 * 运行：node tests/verify_portal_check.mjs
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const MC = require("../model_check.js");
const LoadCases = require("../load_cases.js");
const Solver = require("../solver.js");
const SteelToolbox = require("../steel_toolbox.js");
const Design = require("../design.js");

globalThis.window = globalThis;
globalThis.FrameModelCheck = MC;
globalThis.FrameLoadCases = LoadCases;
globalThis.FrameSolver = Solver;
globalThis.FrameSteelToolbox = SteelToolbox;
globalThis.FrameDesign = Design;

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

function buildPortalCtx(overrides = {}, cfgOverrides = {}, dOverrides = {}) {
  const p = Object.assign({}, ModelUI.TPL_PARAMS.portal, {
    spans: "18, 24, 18",
    roofType: "double",
    baysY: 1,
    baySpacing: 6,
    eaveH: 6.5,
    slope: 0.05,
    outerSupport: "pin",
    innerSupport: "pin",
    applyLoads: true,
    applyWind: true,
    applySnow: true,
    windBothDir: true,
    snowUni: true,
    snowLeft: true,
    snowRight: true,
    snowValley: true
  }, overrides);

  const geo = ModelUI.buildTemplateGeometry("portal", p);
  const cObj = ModelUI.parsePortalSection(p.colSecStr, { type: "I", h: 0.50, b: 0.25, tw: 0.008, tf: 0.014 });
  const mcObj = ModelUI.parsePortalSection(p.midColSecStr, { type: "I", h: 0.35, b: 0.20, tw: 0.008, tf: 0.012 });
  const bObj = ModelUI.parsePortalSection(p.beamSecStr, { type: "I", h: 0.45, b: 0.22, tw: 0.008, tf: 0.012 });
  const hObj = ModelUI.parsePortalSection(p.haunchSecStr, { type: "I", h: 0.65, b: 0.22, tw: 0.008, tf: 0.012 });
  const tObj = ModelUI.parsePortalSection(p.tieSecStr, { type: "pipe", d: 0.14, t: 0.005 });
  const mat = { label: p.matKey || "Q355", E: 2.06e8, nu: 0.30 };

  const nodes = geo.nodes.map((n, i) => ({ id: i + 1, x: n.x, y: n.y, z: n.z, bc: n.bc ? Object.assign({}, n.bc) : {} }));
  const nodeIds = nodes.map((n) => n.id);
  const members = [], memberIds = [];
  const memMat = {}, memSec = {}, memReleases = {};

  geo.members.forEach((m, i) => {
    const id = i + 1;
    const isCol = m.role === "col" || m.role === "colOuter" || m.role === "colInner" || m.role === "colRocker";
    const mRec = { id, a: nodeIds[m.a], b: nodeIds[m.b], type: isCol ? "col" : "beam" };
    if (m.role === "rafter" || m.role === "colOuter" || m.role === "colInner") {
      mRec.l1Top = p.l1Top || 1.5;
      mRec.l1Bot = p.l1Bot || 3.0;
    }
    members.push(mRec);
    memberIds.push(id);
    memMat[id] = Object.assign({}, mat);
    if (m.sec) memSec[id] = Object.assign({}, m.sec);
    else if (m.role === "colOuter" || m.role === "col") memSec[id] = Object.assign({}, cObj);
    else if (m.role === "colInner" || m.role === "colRocker") memSec[id] = Object.assign({}, mcObj);
    else if (m.role === "haunch") memSec[id] = Object.assign({}, hObj);
    else if (m.role === "tie" || m.role === "brace") memSec[id] = Object.assign({}, tObj);
    else memSec[id] = Object.assign({}, bObj);
    if (m.releaseA || m.releaseB) {
      memReleases[id] = { startM: !!m.releaseA, endM: !!m.releaseB };
    }
  });

  const rawBuckets = p.applyLoads ? ModelUI.buildPortalFrameLoads(p, geo, nodeIds, memberIds) : {};
  const loadCaseStore = LoadCases.normalizeStore(rawBuckets);
  const activeIds = LoadCases.activeCaseIds(loadCaseStore, { autoSelfWeight: false });
  const loadCombos = LoadCases.generateCombos(activeIds, "GB55001");

  return {
    geo,
    model: { nodes, members, areas: [] },
    memMat, memSec, memReleases, memEcc: {}, memDesignKind: {},
    areaMat: {}, areaSec: {},
    loadCaseStore, loadCombos,
    overallCfg: Object.assign({
      structSys: "portal_frame",
      structMat: "steel",
      codeSteel: "GB51022-2015",
      presetMode: "portal",
      inPlaneMethod: p.inPlaneMethod || "gb51022_a08",
      rigidFloor: false,
      seismicIntensity: "7",
      vertSeismic: false
    }, cfgOverrides),
    D: Object.assign({ dim: geo.is3d ? "3d" : "2d", autoSelfWeight: false }, dOverrides)
  };
}

console.log("## 1. 门刚专属规则库与体系分流");
{
  check("PORTAL_RULE_CATALOG 独立且全部以 PF- 开头、含三阶段分类",
    MC.PORTAL_RULE_CATALOG.length >= 40 &&
    MC.PORTAL_RULE_CATALOG.every((r) => r.code.startsWith("PF-") && ["data", "param", "model"].includes(r.stage)),
    `portalRules=${MC.PORTAL_RULE_CATALOG.length}`);
  check("默认 RULE_CATALOG 未被门刚规则污染",
    MC.RULE_CATALOG.every((r) => !r.code.startsWith("PF-")),
    `multiRules=${MC.RULE_CATALOG.length}`);

  const ctx = buildPortalCtx();
  const rpt = MC.checkAll(ctx);
  const codes = rpt.issues.map((x) => x.code);
  const hasMultiNoise = codes.some((c) => !c.startsWith("PF-"));
  check("2D 多跨门刚自动路由到 portal 体系（zero 多高层规则）",
    rpt.isPortal === true && rpt.checkSystem === "portal" && !hasMultiNoise,
    `codes=[${codes.join(",")}]`);
  check("干净 2D 多跨双坡门刚 0 错误 0 警告且不伪造楼层",
    rpt.counts.error === 0 && rpt.counts.warning === 0 && rpt.loadStats.stories.length === 0,
    `score=${rpt.score}, err=${rpt.counts.error}, warn=${rpt.counts.warning}, info=${rpt.counts.info}`);
  check("modelStats 使用门刚角色中文名（边柱/中柱/屋面斜梁）",
    rpt.modelStats.roles.some((r) => r.label === "刚架边柱") &&
    rpt.modelStats.roles.some((r) => r.label === "刚架中柱") &&
    rpt.modelStats.roles.some((r) => r.label === "屋面斜梁"),
    rpt.modelStats.roles.map((r) => r.label).join(","));
  const pls = rpt.loadStats.portalLoadSummary;
  check("loadStats 完整覆盖 WxL/WxR/S1~S4 且屋面等效荷载精确 (D=0.3, L=0.5, S1=0.4)",
    pls && pls.cases.length === 8 &&
    Math.abs(pls.roofEquivD - 0.3) < 0.01 &&
    Math.abs(pls.roofEquivL - 0.5) < 0.01 &&
    Math.abs(pls.roofEquivS1 - 0.4) < 0.01,
    `D=${pls.roofEquivD}, L=${pls.roofEquivL}, S1=${pls.roofEquivS1}`);
  check("隐式识别：仅设置 codeSteel=GB51022-2015 或含 WxL/S1 钢架自动启用门刚检查",
    MC.detectPortalMode({ model: ctx.model, memMat: ctx.memMat, overallCfg: { codeSteel: "GB51022-2015" }, D: { dim: "2d" } }) === true &&
    MC.detectPortalMode({ model: ctx.model, memMat: ctx.memMat, loadCaseStore: ctx.loadCaseStore, overallCfg: {}, D: { dim: "2d" } }) === true);
}

console.log("\n## 2. 几何、边界与变截面方向规则（PF-GEO / PF-BC）");
{
  // 坡度过缓 + 超常规单跨
  const cSlope = buildPortalCtx({ spans: "40", slope: 0.02, eaveH: 7.0 });
  const rSlope = MC.checkAll(cSlope);
  const sCodes = new Set(rSlope.issues.map((x) => x.code));
  check("检出 PF-GEO-06(坡度过缓) 与 PF-GEO-07(跨度>36m)",
    sCodes.has("PF-GEO-06") && sCodes.has("PF-GEO-07"), [...sCodes].join(","));

  // 变截面斜梁/钢柱倒置
  const cInv = buildPortalCtx({ spans: "18", outerSupport: "pin", colSecStr: "H(600~350)×220×8×12" });
  // 翻转第一根斜梁使其小端接柱顶
  const r0 = cInv.model.members.find((m) => m.type === "beam");
  cInv.memSec[r0.id] = { type: "I", h: 0.35, hEnd: 0.65, b: 0.22, tw: 0.008, tf: 0.012 };
  const rInv = MC.checkAll(cInv);
  const iCodes = new Set(rInv.issues.map((x) => x.code));
  check("检出 PF-GEO-08(变截面斜梁倒置) 与 PF-GEO-09(铰接变截面钢柱倒置)",
    iCodes.has("PF-GEO-08") && iCodes.has("PF-GEO-09"), [...iCodes].join(","));

  // 3D 缺少柱间支撑 + 选用 A.0.8 / buckling
  const c3dNoBr = buildPortalCtx({ spans: "18, 18", baysY: 3, hasBracing: false, innerRocker: true, inPlaneMethod: "gb51022_a08" });
  const r3dNoBr = MC.checkAll(c3dNoBr);
  const b3Codes = new Set(r3dNoBr.issues.map((x) => x.code));
  check("3D 无柱间支撑门刚检出 PF-BC-06 与 PF-CODE-02(A.0.8超范围)",
    b3Codes.has("PF-BC-06") && b3Codes.has("PF-CODE-02"), [...b3Codes].join(","));

  // 缺支座 / 全铰机构 / 多标高支座
  const cNoSup = buildPortalCtx({ spans: "18" });
  cNoSup.model.nodes.forEach((n) => { n.bc = {}; });
  check("缺失柱脚支座检出 PF-BC-01(阻断错误)",
    MC.checkAll(cNoSup).issues.some((x) => x.code === "PF-BC-01" && x.severity === "error"));

  const cAllHinge = buildPortalCtx({ spans: "18", outerSupport: "pin" });
  cAllHinge.model.members.forEach((m) => {
    if (m.type === "col") cAllHinge.memReleases[m.id] = { startM: true, endM: true };
  });
  check("全部柱两端铰接(全摇摆柱机构)检出 PF-BC-03(阻断错误)",
    MC.checkAll(cAllHinge).issues.some((x) => x.code === "PF-BC-03" && x.severity === "error"));

  const cStep = buildPortalCtx({ spans: "18, 18" });
  cStep.model.nodes[0].z = -0.8; // 左侧柱脚下沉
  check("不同标高柱脚检出 PF-BC-02",
    MC.checkAll(cStep).issues.some((x) => x.code === "PF-BC-02"));
}

console.log("\n## 3. 截面、宽厚比、荷载方向与组合规则（PF-PROP / PF-LOAD / PF-CODE / PF-ABN）");
{
  // 超限腹板/翼缘、薄板、误用混凝土、楔形斜率过大
  const cProp = buildPortalCtx({ spans: "18" });
  const cMem = cProp.model.members.find((m) => m.type === "col");
  const rMem = cProp.model.members.find((m) => m.type === "beam");
  cProp.memSec[cMem.id] = { type: "I", h: 0.90, hEnd: 0.90, b: 0.30, tw: 0.003, tf: 0.005 }; // hw/tw=296 > 250ek, b1/tf=29.7 > 15ek, tw<4, tf<6
  cProp.memMat[rMem.id] = { label: "C30", E: 3.0e7, nu: 0.2 }; // 误用混凝土
  const cMem2 = cProp.model.members.filter((m) => m.type === "col")[1];
  cProp.memSec[cMem2.id] = { type: "I", h: 0.30, hEnd: 1.60, b: 0.22, tw: 0.008, tf: 0.012 }; // 楔形斜率 1.3/6.5 = 0.2 > 1/6
  const rProp = MC.checkAll(cProp);
  const pCodes = new Set(rProp.issues.map((x) => x.code));
  check("检出 PF-PROP-02(混凝土误配) / PF-PROP-03(楔形斜率) / PF-PROP-04(宽厚比超限) / PF-PROP-05(薄板)",
    pCodes.has("PF-PROP-02") && pCodes.has("PF-PROP-03") && pCodes.has("PF-PROP-04") && pCodes.has("PF-PROP-05"),
    [...pCodes].filter((c) => c.startsWith("PF-PROP")).join(","));

  // 风方向反向 / 缺谷线雪 S4 / 组合 L+S 违规 & 缺防上拔
  const cLoad = buildPortalCtx({ spans: "18, 18", roofType: "double", snowValley: false });
  // 翻转 WxL 全部风载方向（变反向）
  Object.keys(cLoad.loadCaseStore.WxL.memLoads).forEach((mid) => {
    cLoad.loadCaseStore.WxL.memLoads[mid].forEach((ld) => { if (ld.type === "udl") ld.q = -ld.q; });
  });
  cLoad.loadCombos = [
    { id: "BAD1", name: "错误L+S1", category: "ULS", enabled: true, factors: { D: 1.3, L: 1.5, S1: 1.0 } },
    { id: "BAD2", name: "错误负WxL", category: "ULS", enabled: true, factors: { D: 1.3, WxL: -1.5 } }
  ];
  const rLoad = MC.checkAll(cLoad);
  const lCodes = new Set(rLoad.issues.map((x) => x.code));
  check("检出 PF-LOAD-04(风方向反向) / PF-LOAD-07(互斥/负系数/缺防上拔) / PF-LOAD-08(缺谷线雪S4)",
    lCodes.has("PF-LOAD-04") && lCodes.has("PF-LOAD-07") && lCodes.has("PF-LOAD-08"),
    [...lCodes].filter((c) => c.startsWith("PF-LOAD")).join(","));

  // 缺风载 + 缺活雪载
  const cNoWS = buildPortalCtx({ spans: "18", applyWind: false, applySnow: false, roofL: 0 });
  const rNoWS = MC.checkAll(cNoWS);
  check("检出 PF-LOAD-02(缺活雪载) 与 PF-LOAD-03(缺风荷载)",
    rNoWS.issues.some((x) => x.code === "PF-LOAD-02") && rNoWS.issues.some((x) => x.code === "PF-LOAD-03"));

  // 规范参数：非 GB51022 / 8度未开竖向地震 / 误开刚性楼板
  const cCode = buildPortalCtx({ spans: "18", baysY: 2, hasBracing: true, inPlaneMethod: "buckling" },
    { codeSteel: "GB50017-2017", seismicIntensity: "8", vertSeismic: false, rigidFloor: true });
  const rCode = MC.checkAll(cCode);
  const cCodes = new Set(rCode.issues.map((x) => x.code));
  check("检出 PF-CODE-01 / PF-CODE-02(3D禁buckling) / PF-CODE-03(8度竖向地震) / PF-CODE-05(误开刚性楼板)",
    cCodes.has("PF-CODE-01") && cCodes.has("PF-CODE-02") && cCodes.has("PF-CODE-03") && cCodes.has("PF-CODE-05"),
    [...cCodes].filter((c) => c.startsWith("PF-CODE")).join(","));

  // 规则禁用 + 门刚探针 + 摘要 + HTML 报告
  const rMuted = MC.checkAll(Object.assign({}, buildPortalCtx(), { ruleConfig: { disabled: { "PF-PROP-04": true, "PF-ABN-05": true } } }));
  check("取消勾选 PF-PROP-04 / PF-ABN-05 立即生效",
    !rMuted.issues.some((x) => x.code === "PF-PROP-04" || x.code === "PF-ABN-05") && rMuted.ruleSummary.disabled === 2);

  const probeCtx = buildPortalCtx();
  const probeRpt = MC.checkAll(probeCtx);
  const probeMem = MC.inspectEntity("member", probeCtx.model.members[0].id, probeCtx, probeRpt);
  check("构件探针返回门刚专属信息（角色/变截面/腹板宽厚比/全工况荷载）",
    probeMem && probeMem.isPortal === true && probeMem.portalExtras && probeMem.portalExtras.webSlend > 0);

  const digest = MC.buildModelDigestForLLM(probeCtx, probeRpt);
  check("LLM 摘要输出门刚专属结构（不含楼层与楼板导荷）",
    digest.isPortal === true && digest.checkSystem === "portal" && digest.portalMeta && digest.cases.length === 8 && !digest.stories);

  const htmlRpt = MC.buildCheckReportHTML(probeRpt);
  check("HTML 报告导出为门式刚架专项报告（含 WxL/WxR/S1~S4 且无多高层楼层表）",
    htmlRpt.includes("门式刚架专项检查") && htmlRpt.includes("WxL") && htmlRpt.includes("S4") && !htmlRpt.includes("重力代表值GE"));

  // 求解后静力平衡闭环
  const solveCtx = buildPortalCtx({ spans: "18, 18" });
  const solved = LoadCases.solveAllCases(
    (x) => Solver.solve(x),
    { model: solveCtx.model, memMat: solveCtx.memMat, memSec: solveCtx.memSec, memReleases: solveCtx.memReleases, NSUB: 1 },
    solveCtx.loadCaseStore, { autoSelfWeight: false }
  );
  solveCtx.ana = solved.caseAnas.D;
  const rPost = MC.checkAll(solveCtx);
  check("门刚求解后静力平衡校核通过 (errPct < 0.1%)",
    rPost.counts.error === 0 && rPost.loadStats.balance.available && rPost.loadStats.balance.errPct < 0.1,
    `errPct=${rPost.loadStats.balance.errPct}%`);
}

console.log(`\n=== TOTAL: ${pass} PASS, ${fail} FAIL ===`);
if (fail > 0) process.exit(1);
