/* FrameLab 22G101-1 & YJK 梁平法配筋精细化专项验证（纯 Node 运行）
 * 覆盖：
 *   1. 多排布筋规则（严禁 4/1、3/1 单根内排，上铁外/内、下铁内/外）与大小直径搭配精确截面参数（area/asDist/deq/sn）
 *   2. 集中标注两根通长筋与全部原位标注（支座负筋/跨中上下筋）严格匹配不变量校验
 *   3. 4 肢复合箍自动补齐架立筋 +(2C12) 且支座/跨中纵筋外排根数满足箍筋肢数
 *   4. GB 50011 一/二级抗震通长筋 ≥ 2C14 & ≥ 1/4 两端最大配筋、梁端底顶比 ≥ 0.5/0.3、抗震箍筋模数间距（无 @90/180）
 *   5. GB 50010 §9.2.13 腹板高度 hw ≥ 450mm 自动配置构造腰筋 G（300×600→G4C12，400×700→G4C14，300×500无G）与受扭腰筋 N
 *   6. YJK 各项平法设定切换：inSitu 下部逐跨原位模式、禁用异径搭配、非对称中间支座分侧标注、屋面 WKL / 楼层 KL / 悬挑 A
 *   7. 图算一致性校验：实配写回反算（Mu/裂缝/挠度）、手改截面保护、标准层包络协调、计算书 HTML、SVG 与 DXF 平法导出
 * 运行：node tests/verify_beam_pingfa.mjs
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
loadLib("rebar_plan.js");
loadLib("dxf_io.js");
loadLib("calcbook.js");

const {
  FrameSolver, FrameLoadCases, FrameDesign, FrameYJK, FrameRebarPlan, FrameDXF, FrameCalcBook, FrameOverallReport
} = globalThis;

let nPass = 0, nFail = 0;
function check(name, cond, detail) {
  if (cond) { nPass++; console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

// 辅助：校验原位纵筋表达式是否严格匹配集中标注通长筋（含角部 nCont C dCont 且级差 ≤ maxStep）
function assertMatchesCont(inSituTxt, contMainTxt, maxStep = 2) {
  if (!inSituTxt) { return true; }
  const cP = FrameDesign.parsePingfaBarExpr(contMainTxt);
  const iP = FrameDesign.parsePingfaBarExpr(inSituTxt);
  if (!cP.firstBar || !iP.firstBar) { return false; }
  const nC = cP.firstBar.n, dC = cP.firstBar.d;
  // 统计原位纵筋中直径等于 dC 的总根数，必须 >= nC，且单排异径时角部通长筋 dC 必须在排首（对于上铁）或外排首（对于下铁）
  let cntSameDia = 0;
  for (const b of iP.bars) {
    if (b.d === dC) { cntSameDia += b.n; }
  }
  if (cntSameDia < nC) { return false; }
  if (iP.mainArea <= cP.mainArea + 1e-3 && iP.mainN <= cP.mainN) { return false; } // 不应冗余重复
  // 校验直径级差 ≤ maxStep 且 ≤ 6mm
  const dias = FrameDesign.BEAM_DIAS;
  const iC = dias.indexOf(dC);
  for (const b of iP.bars) {
    const iB = dias.indexOf(b.d);
    if (iC >= 0 && iB >= 0 && Math.abs(iB - iC) > maxStep) { return false; }
    if (Math.abs(b.d - dC) > 6) { return false; }
  }
  return true;
}

function runYjkScenario(opts) {
  const yjk = FrameYJK.createDefaultProject({
    xSpacings: opts.xSpacings || [6, 7.5, 6],
    ySpacings: opts.ySpacings || [5],
    stories: opts.stories || 2,
    firstHeight: 3.6,
    typicalHeight: 3.6,
    slabD: opts.slabD != null ? opts.slabD : -18,
    slabL: opts.slabL != null ? opts.slabL : -10,
    slabLoadMode: "twoWay"
  });
  if (opts.beamSec) {
    yjk.stdFloors.forEach((sf) => sf.beams.forEach((b) => { b.sec = Object.assign({}, opts.beamSec); }));
  }
  if (opts.onProject) { opts.onProject(yjk); }
  const c = FrameYJK.compile(yjk);
  const cs = FrameLoadCases.normalizeStore(c.loadCaseStore);
  const anas = {};
  for (const k of ["D", "L"]) {
    anas[k] = FrameSolver.solve({
      model: c.model, NSUB: 4, AMESH: 2,
      memMat: c.memMat, memSec: c.memSec, memStiff: c.memStiff,
      areaMat: c.areaMat, areaSec: c.areaSec,
      nodeLoads: cs[k].nodeLoads, memLoads: cs[k].memLoads, areaLoads: cs[k].areaLoads
    });
  }
  const combos = FrameLoadCases.generateCombos(cs, { code: "GB55001" });
  const designRes = FrameDesign.runDesign(Object.assign({
    model: c.model, ana: anas.D, caseAnas: anas, combos,
    memMat: c.memMat, memSec: c.memSec, memRebar: c.memRebar, memDesignKind: c.memDesignKind,
    areaMat: c.areaMat, areaSec: c.areaSec, areaRebar: c.areaRebar,
    codeConc: "GB50010-2020", codeSteel: "GB50017-2017",
    seismicId: opts.seismicId || "g2", envId: "1"
  }, opts.designOpts || {}));
  return { yjk, compiled: c, designRes };
}

console.log("FrameLab 22G101-1 & YJK 梁平法配筋精细化专项验证");

// ==================== 1. 多排排布规则与混合直径精确模型 ====================
console.log("\n## 1. 22G101-1 多排排布（杜绝 4/1）与大小直径搭配精确截面参数");
{
  // b=250, c=20, dStir=8 => avail=194; d=20 上部 snMin=30 -> maxPerRow=4，下部 snMin=25 -> maxPerRow=4
  const top5 = FrameDesign.makeBeamBarSpec(5, 20, "C", 250, 20, 8, true);
  const bot5 = FrameDesign.makeBeamBarSpec(5, 20, "C", 250, 20, 8, false);
  const top6 = FrameDesign.makeBeamBarSpec(6, 20, "C", 250, 20, 8, true);
  const bot6 = FrameDesign.makeBeamBarSpec(6, 20, "C", 250, 20, 8, false);
  const top9 = FrameDesign.makeBeamBarSpec(9, 20, "C", 250, 20, 8, true);
  const bot9 = FrameDesign.makeBeamBarSpec(9, 20, "C", 250, 20, 8, false);
  check("5根双排严禁 4/1：上部 5C20 3/2、下部 5C20 2/3",
    top5.text === "5C20 3/2" && bot5.text === "5C20 2/3" && top5.rowRuleOk && bot5.rowRuleOk,
    `top=${top5.text}, bot=${bot5.text}`);
  check("6根双排上外下内：上部 6C20 4/2、下部 6C20 2/4",
    top6.text === "6C20 4/2" && bot6.text === "6C20 2/4",
    `top=${top6.text}, bot=${bot6.text}`);
  check("9根三排严禁 4/4/1：上部 9C20 4/3/2、下部 9C20 2/3/4",
    top9.text === "9C20 4/3/2" && bot9.text === "9C20 2/3/4",
    `top=${top9.text}, bot=${bot9.text}`);

  const mix1 = FrameDesign.makeMixedBeamBarSpec([[{ n: 2, d: 20, role: "cont" }, { n: 2, d: 22, role: "add" }]], "C", 300, 25, 8, true);
  const expArea1 = 2 * Math.PI * 100 + 2 * Math.PI * 121;
  const expDeq1 = (2 * 400 + 2 * 484) / (2 * 20 + 2 * 22);
  check("同排异径 2C20+2C22 精确计算面积、等效直径 deq 与水平净距",
    mix1.text === "2C20+2C22" && Math.abs(mix1.area - expArea1) < 0.5 && Math.abs(mix1.deq - expDeq1) < 0.01 && mix1.spacingOk,
    `text=${mix1.text}, As=${mix1.area.toFixed(1)}, deq=${mix1.deq.toFixed(2)}, sn=${mix1.sn.toFixed(1)}mm`);

  const mix2Top = FrameDesign.makeMixedBeamBarSpec([[{ n: 2, d: 20, role: "cont" }, { n: 2, d: 22, role: "add" }], [{ n: 2, d: 22, role: "add" }]], "C", 300, 25, 8, true);
  const mix2Bot = FrameDesign.makeMixedBeamBarSpec([[{ n: 2, d: 20, role: "cont" }, { n: 2, d: 22, role: "add" }], [{ n: 2, d: 22, role: "add" }]], "C", 300, 25, 8, false);
  check("双排异径自上而下分隔：上铁 2C20+2C22/2C22，下铁 2C22/2C20+2C22",
    mix2Top.text === "2C20+2C22/2C22" && mix2Bot.text === "2C22/2C20+2C22" && mix2Top.asDist > 45 && mix2Bot.asDist > 45,
    `top=${mix2Top.text} (as=${mix2Top.asDist.toFixed(1)}), bot=${mix2Bot.text}`);

  const p1 = FrameDesign.parsePingfaBarExpr("2C20+(2C12)");
  const p2 = FrameDesign.parsePingfaBarExpr("2C20+2C22/2C22");
  const p3 = FrameDesign.parsePingfaBarExpr("6C25 2(-2)/4");
  check("parsePingfaBarExpr 精确解析架立筋、多排异径与不伸入支座标记",
    p1.mainN === 2 && p1.erectN === 2 && p1.hasErect &&
    p2.mainN === 6 && Math.abs(p2.mainArea - mix2Top.area) < 0.5 &&
    p3.mainN === 6 && p3.dMax === 25,
    `p1=(main=${p1.mainN},erect=${p1.erectN}), p2=(n=${p2.mainN},A=${p2.mainArea.toFixed(0)}), p3=(n=${p3.mainN})`);
}

// ==================== 2. 集中标注两根通长筋 ↔ 原位标注严格匹配 ====================
console.log("\n## 2. 连续梁集中标注 2 根通长筋与全部原位标注严格匹配");
{
  const scHeavy = runYjkScenario({ beamSec: { type: "rect", b: 0.3, h: 0.6 }, slabD: -18, slabL: -10, seismicId: "g2" });
  const chains = scHeavy.designRes.beamChains || [];
  const kl3 = chains.filter((ch) => ch.code.includes("(3)"));
  let allTopMatched = true, allBotMatched = true, allRowsValid = true, noWeirdSpacing = true;
  chains.forEach((ch) => {
    ch.supportTops.forEach((sTxt) => {
      if (sTxt && !assertMatchesCont(sTxt, ch.topContMain, 2)) { allTopMatched = false; }
    });
    ch.spanInSitu.forEach((sp) => {
      if (sp.midTop && !assertMatchesCont(sp.midTop, ch.topContMain, 2)) { allTopMatched = false; }
      if (sp.midBot && ch.botCont && !assertMatchesCont(sp.midBot, ch.botCont, 2)) { allBotMatched = false; }
    });
    if (!ch.checks.rowRuleOk) { allRowsValid = false; }
    if (/@90|@180|@110|@130|@140|@160|@170|@190/.test(ch.cenStirrup)) { noWeirdSpacing = false; }
  });
  check("重荷载 3 跨连续梁识别 KL(3) 与屋面 WKL(3) 且全楼无超限",
    kl3.some((c) => c.prefix === "KL") && kl3.some((c) => c.prefix === "WKL") && scHeavy.designRes.unsafe === 0,
    kl3.map((c) => `${c.code}: ${c.cenStirrup} | ${c.contLine} | sup=${JSON.stringify(c.supportTops)} | bot=${JSON.stringify(c.spanInSitu.map((x) => x.midBot))}`).join(" ; "));
  check("全部支座负筋与跨中纵筋 100% 严格包含集中标注 2 根通长筋且级差 ≤ 2 级",
    allTopMatched && allBotMatched && allRowsValid,
    `topMatched=${allTopMatched}, botMatched=${allBotMatched}, rowsValid=${allRowsValid}`);
  check("箍筋间距严格采用工程标准模数（80/100/120/150/200，绝无 @90/180）",
    noWeirdSpacing,
    kl3[0] ? kl3[0].cenStirrup : "");
  check("300×600 梁（hw=480mm ≥ 450mm）自动配置 GB 50010 §9.2.13 构造腰筋 G4C12",
    kl3.every((c) => c.cenWaist === "G4C12"),
    kl3.map((c) => c.cenWaist).join(", "));
}

// ==================== 3. 四肢箍架立筋 +(2C12)、一级抗震 1/4 规则与腰筋 G4C14 ====================
console.log("\n## 3. 400×700 一级抗震四肢箍梁：架立筋 +(2C12)、1/4 通长筋规则与构造腰筋 G4C14");
{
  const sc4Leg = runYjkScenario({ beamSec: { type: "rect", b: 0.4, h: 0.7 }, slabD: -28, slabL: -15, seismicId: "g1" });
  const kl4 = (sc4Leg.designRes.beamChains || []).find((c) => c.prefix === "KL" && c.code.includes("(3)"));
  const topContParsed = FrameDesign.parsePingfaBarExpr(kl4.topCont);
  const maxSupArea = Math.max(...kl4.supportTops.map((s) => FrameDesign.parsePingfaBarExpr(s).mainArea), topContParsed.mainArea);
  const allSupGe4Bars = kl4.supportTops.filter(Boolean).every((s) => {
    const m = sc4Leg.designRes.members[kl4.memberIds[0]];
    const parsed = FrameDesign.parsePingfaBarExpr(s);
    return parsed.mainN >= 4;
  });
  const allBotGe4Bars = kl4.memberIds.every((mid) => sc4Leg.designRes.members[mid].zones[1].bot.bar.rows[0] >= 4);
  check("400×700 四肢箍集中标注自动生成架立筋 2Cxx+(2C12) 且最小箍径 ≥ C10",
    !!(kl4 && /\(4\)/.test(kl4.cenStirrup) && /^C1[024]@/.test(kl4.cenStirrup) && /\+\(2C12\)/.test(kl4.topCont)),
    kl4 ? `${kl4.code} ${kl4.dim} ${kl4.cenStirrup} ${kl4.contLine} ${kl4.cenExtra}` : "missing");
  check("一级抗震严格满足通长筋 ≥ 2C14 且 ≥ 1/4 梁端最大配筋面积（GB 50011 §6.3.4）",
    topContParsed.firstBar.d >= 14 && topContParsed.mainArea + 1e-3 >= 0.25 * maxSupArea && kl4.checks.topQuarterRuleOk && kl4.checks.botQuarterRuleOk,
    `topCont=${kl4.topCont} (${topContParsed.mainArea.toFixed(0)}mm²) vs 0.25*maxSup=${(0.25 * maxSupArea).toFixed(0)}mm²`);
  check("四肢箍梁支座负筋与跨中底筋外排均 ≥ 4 根（满足复合箍肢数构造）",
    allSupGe4Bars && allBotGe4Bars,
    `sup=${JSON.stringify(kl4.supportTops)}, bot=${JSON.stringify(kl4.spanInSitu.map((x) => x.midBot))}`);
  check("400×700（hw=580mm，0.1%bhw=232mm² > 2C12=226mm²）自动升级构造腰筋为 G4C14",
    kl4.cenWaist === "G4C14",
    `waist=${kl4.cenWaist}`);

  // 对比 300×500（hw = 500 - 120 = 380 < 450mm）不应配置构造腰筋 G
  const scShallow = runYjkScenario({ beamSec: { type: "rect", b: 0.3, h: 0.5 }, slabD: -6, slabL: -2, seismicId: "g2" });
  const klShallow = (scShallow.designRes.beamChains || []).find((c) => c.prefix === "KL");
  check("300×500（hw=380mm < 450mm）非受扭时不误配构造腰筋 G",
    !!(klShallow && !klShallow.cenWaist),
    klShallow ? `waist="${klShallow.cenWaist}"` : "missing");
}

// ==================== 4. YJK 平法参数可配置性验证 ====================
console.log("\n## 4. YJK 平法各项可配置参数验证（下部原位模式 / 纯等径模式 / 中间支座分侧标注）");
{
  const scInSitu = runYjkScenario({
    beamSec: { type: "rect", b: 0.3, h: 0.6 }, slabD: -18, slabL: -10, seismicId: "g2",
    designOpts: { pingfaBotContMode: "inSitu" }
  });
  const chIn = (scInSitu.designRes.beamChains || []).find((c) => c.prefix === "KL" && c.code.includes("(3)"));
  check("pingfaBotContMode='inSitu'：集中标注仅写上部通长筋，下部逐跨原位全标注",
    !!(chIn && !chIn.botCont && !chIn.contLine.includes(";") && chIn.spanInSitu.every((sp) => !!sp.midBot)),
    chIn ? `contLine="${chIn.contLine}", spanBots=${JSON.stringify(chIn.spanInSitu.map((x) => x.midBot))}` : "missing");

  const scNoMix = runYjkScenario({
    beamSec: { type: "rect", b: 0.3, h: 0.6 }, slabD: -18, slabL: -10, seismicId: "g2",
    designOpts: { pingfaAllowMixedDia: false }
  });
  const allNoPlus = (scNoMix.designRes.beamChains || []).every((ch) =>
    ch.supportTops.every((s) => !s.includes("+")) &&
    ch.spanInSitu.every((sp) => !sp.midBot.includes("+") && !sp.midTop.includes("+"))
  );
  check("pingfaAllowMixedDia=false：全楼禁止异径搭配（零 '+' 符号）且全部匹配通长筋",
    allNoPlus && scNoMix.designRes.unsafe === 0,
    `allNoPlus=${allNoPlus}, unsafe=${scNoMix.designRes.unsafe}`);

  // 构造极度不对称跨度（3m 走廊跨 + 9m 大跨）+ mergeSupport=false，验证中间支座支持左右分侧标注
  const scAsym = runYjkScenario({
    xSpacings: [2.8, 9.0], ySpacings: [5], stories: 1,
    beamSec: { type: "rect", b: 0.3, h: 0.6 }, slabD: -16, slabL: -8, seismicId: "g2",
    designOpts: { pingfaMergeSupport: false }
  });
  const chAsym = (scAsym.designRes.beamChains || []).find((c) => c.code.includes("(2)"));
  const midDet = chAsym && chAsym.supportDetails && chAsym.supportDetails[1];
  check("pingfaMergeSupport=false + 不对称跨（2.8m/9.0m）：中间支座左右均匹配 2 根通长筋且支持分侧标注",
    !!(midDet && assertMatchesCont(midDet.left, chAsym.topContMain) && assertMatchesCont(midDet.right, chAsym.topContMain)),
    midDet ? `cont=${chAsym.topContMain}, merged=${midDet.merged}, left=${midDet.left}, right=${midDet.right}` : "missing");

  // 确认 overall_report.js 默认配置与参数表含全套 13 项平法字段（含 YJK 梁归并参数）
  const defCfg = FrameOverallReport.defaultConfig();
  check("overall_report.defaultConfig 包含完整 13 项 YJK 平法与归并默认配置",
    defCfg.pingfaTopContCount === 2 && defCfg.pingfaBotContMode === "both" &&
    defCfg.pingfaAllowMixedDia === true && defCfg.pingfaMaxDiaStep === 2 &&
    defCfg.pingfaMergeSupport === true && defCfg.pingfaErectDia === 12 &&
    defCfg.pingfaWaistAuto === true && defCfg.pingfaColDiaLimit === true &&
    defCfg.pingfaBotCutoff === false && defCfg.pingfaMergeEnable === true &&
    defCfg.pingfaMergeFactor === 0.15 && defCfg.pingfaMergeSpanTol === 0.20 &&
    defCfg.pingfaMergeCompactDup === true,
    `mode=${defCfg.pingfaBotContMode}, merge=${defCfg.pingfaMergeEnable}, factor=${defCfg.pingfaMergeFactor}, spanTol=${defCfg.pingfaMergeSpanTol}`);
}

// ==================== 5. 手改保护、标准层包络 + 计算书 + SVG + DXF 全链路 ====================
console.log("\n## 5. 手改保护、标准层包络协调、计算书 HTML、SVG 与 DXF 平法导出");
{
  const sc = runYjkScenario({ beamSec: { type: "rect", b: 0.3, h: 0.6 }, slabD: -18, slabL: -10, seismicId: "g2" });
  const { yjk, compiled, designRes } = sc;
  const firstChain = (designRes.beamChains || []).find((c) => c.prefix === "KL" && c.code.includes("(3)"));
  const mid0 = firstChain.memberIds[0];
  const mObj = compiled.model.members.find((m) => m.id === mid0);
  const r0 = designRes.members[mid0];

  // 计算书 HTML 包含 22G101-1 集中标注、原位标注、平法核对徽章、规范构造锚固汇总与腰筋剖面圆点
  const htmlCb = FrameCalcBook.renderHtml(mObj, r0, { detailMode: "detail", light: true });
  check("梁计算书 HTML 包含 22G101-1 集中标注、原位标注、通长筋匹配核对徽章与规范构造参数",
    htmlCb.includes("22G101-1 集中标注") && htmlCb.includes("通长筋匹配") && htmlCb.includes(r0.pingfa.contLine) &&
    htmlCb.includes("加密区") && htmlCb.includes("laE=") && htmlCb.includes("0.4labE=") && htmlCb.includes("柱宽限径"),
    `summary="${r0.pingfa.summary}"`);

  // 单根重算手改保护（override left top = 4C22 必须保留）
  const rManual = FrameDesign.designMember(mid0, mObj.type, mObj.L, compiled.memSec[mid0], compiled.memMat[mid0].label, compiled.memRebar[mid0],
    r0.ctrl, "GB50010-2020", "GB50017-2017", null, {
      member: mObj, model: compiled.model, nodesMap: Object.fromEntries(compiled.model.nodes.map((n) => [n.id, n])),
      profile: r0.profile, seismicId: "g2", envId: "1",
      overrides: { zones: { L: { topN: 4, topD: 22 } } }
    });
  check("计算书微调手改截面（左支座上 4C22）在平法协调后严格保留不被覆盖",
    rManual.zones[0].top.bar.n === 4 && rManual.zones[0].top.bar.d === 22,
    `L.top=${rManual.zones[0].top.bar.text}`);

  // 标准层多楼层包络平面场景 + SVG + DXF 导出
  const scEnv = FrameRebarPlan.buildFloorRebarSceneFromYJK(yjk, compiled.compileMap, compiled.model, designRes,
    { kind: "envelope", stdFloorId: yjk.stdFloors[0].id }, { memSec: compiled.memSec, areaSec: compiled.areaSec });
  const envChains = FrameRebarPlan.groupContinuousBeams(scEnv);
  const envAllMatched = envChains.every((ch) => {
    const mainTop = FrameDesign.parsePingfaBarExpr(ch.topCont).firstBar;
    const topMainStr = mainTop ? (mainTop.n + "C" + mainTop.d) : ch.topCont;
    return ch.supportTops.every((s) => assertMatchesCont(s, topMainStr, 2)) &&
      ch.spanInSitu.every((sp) => !sp.midBot || !ch.botCont || assertMatchesCont(sp.midBot, ch.botCont, 2));
  });
  check("标准层包络场景 groupContinuousBeams 输出 100% 匹配通长筋的连续梁平法",
    envChains.length >= 2 && envAllMatched,
    `envChains=${envChains.length}, sample=${envChains[0] && envChains[0].summary}`);

  const svgReal = FrameRebarPlan.exportFloorRebarSVG(scEnv, { mode: "real" });
  check("SVG 实配平法图含集中标注引出线、通长筋、腰筋 G4C12 与 22G101-1 图例且无 NaN/undefined",
    svgReal.includes("G4C12") && svgReal.includes(envChains[0].contLine) && svgReal.includes("22G101-1 梁平法实配图") &&
    !svgReal.includes("NaN") && !svgReal.includes("undefined"),
    `svgLen=${svgReal.length}`);

  const dxfReal = FrameDXF.exportSceneDXF(scEnv, { mode: "real" });
  check("DXF 实配平法图导出 22G101-1 集中标注引出线、多行集中标注与原位标注且无 NaN",
    dxfReal.includes(envChains[0].code) && dxfReal.includes(envChains[0].contLine) && dxfReal.includes("G4C12") && !dxfReal.includes("NaN"),
    `dxfLen=${dxfReal.length}`);
}

// ==================== 6. 排布对齐、内排不粗于外排、中间筋最多大一级 ====================
console.log("\n## 6. 22G101-1 排布细则：内排不粗于外排、同排中间筋最多大1级、竖向对齐偏好");
{
  let innerNotThickerOk = true, midStepOk = true, noBadRowCount = true;
  const dias = FrameDesign.BEAM_DIAS;
  for (const b of [250, 300, 350, 400]) {
    for (const isTop of [true, false]) {
      for (const dCont of [16, 18, 20]) {
        for (const asReq of [900, 1400, 1900, 2500, 3200, 3800]) {
          const sp = FrameDesign.pickMatchedBeamBars(asReq, { n: 2, d: dCont }, {
            tag: "C", b, h: 600, c: 25, dStir: 8, isTop,
            allowMixedDia: true, maxDiaStep: 2,
            diaOpts: { minBarDia: 14, maxBarDia: 25 },
            stirLegs: b >= 400 ? 4 : 2
          });
          if (!sp) { continue; }
          if (!sp.rowRuleOk) { noBadRowCount = false; }
          if (sp.rowSpecs && sp.rowSpecs.length >= 2) {
            // 外排（rowSpecs[0]）最小直径 >= 内排（rowSpecs[1]）最大直径
            const outerMinD = Math.min(...sp.rowSpecs[0].map((g) => g.d));
            const innerMaxD = Math.max(...sp.rowSpecs[1].map((g) => g.d));
            if (innerMaxD > outerMinD) { innerNotThickerOk = false; }
          }
          if (sp.rowSpecs && sp.rowSpecs[0] && sp.rowSpecs[0].length > 1) {
            const iC = dias.indexOf(dCont);
            for (const g of sp.rowSpecs[0].slice(1)) {
              const iG = dias.indexOf(g.d);
              if (iG > iC + 1) { midStepOk = false; } // 中间纵筋严禁比角筋大 2 级及以上
            }
          }
        }
      }
    }
  }
  check("全截面/全配筋面积扫掠：内排直径绝不粗于外排（d_row2 ≤ d_row1_min）且无单根内排",
    innerNotThickerOk && noBadRowCount,
    `innerNotThickerOk=${innerNotThickerOk}, noBadRowCount=${noBadRowCount}`);
  check("同排异径中间纵筋直径最多比角部通长筋大 1 级（杜绝 2C18+2C25 跨级突增）",
    midStepOk,
    `midStepOk=${midStepOk}`);
}

// ==================== 7. 柱宽锚固限径（d ≤ hc/20 & 0.4labE）与箍筋-纵筋联动 ====================
console.log("\n## 7. GB 50011 §6.3.4-3 柱宽锚固限径与后处理箍筋加密/拉筋间距 2*sMid 联动");
{
  const anchG1 = FrameDesign.calcAnchorageLengths("C30", "HRB400", "g1", 20);
  const colLim400 = FrameDesign.calcMaxBarDiaForColumn(400, 400, 25, "C30", "HRB400", "g1", false);
  const colLim500 = FrameDesign.calcMaxBarDiaForColumn(500, 500, 25, "C30", "HRB400", "g1", false);
  check("calcAnchorageLengths 与 calcMaxBarDiaForColumn 精确计算 labE/laE/0.4labE 与 hc/20 限径",
    anchG1.labE > anchG1.lab && anchG1.bendStraight > 0 && colLim400.dMax === 20 && colLim500.dMax === 25,
    `C30/HRB400/g1: lab=${anchG1.lab}, labE=${anchG1.labE}, 0.4labE=${anchG1.bendStraight}, hc400->dMax=${colLim400.dMax}, hc500->dMax=${colLim500.dMax}`);

  // 400×400 小柱 + 重荷载一级抗震框架梁：纵筋最大直径应受柱宽限制 ≤ 20mm
  const scColLim = runYjkScenario({
    xSpacings: [7.2, 7.2], ySpacings: [5.5], stories: 2,
    beamSec: { type: "rect", b: 0.3, h: 0.65 }, slabD: -24, slabL: -12, seismicId: "g1",
    onProject(yjk) {
      yjk.stdFloors.forEach((sf) => sf.columns.forEach((col) => { col.sec = { type: "rect", b: 0.4, h: 0.4 }; }));
    }
  });
  const klLim = (scColLim.designRes.beamChains || []).find((c) => c.prefix === "KL" && c.code.includes("(2)"));
  const allBarsLe20 = klLim && klLim.memberIds.every((mid) => {
    const rm = scColLim.designRes.members[mid];
    return rm.zones.every((z) => z.top.bar.dMax <= 20 && z.bot.bar.dMax <= 20);
  });
  // 检查腰筋拉筋间距严格等于 2*sMid，且一级抗震加密区间距 <= 6*dLongMin
  const mLim = klLim && scColLim.designRes.members[klLim.memberIds[0]];
  const sMidLim = mLim && mLim.zones[1].shear.stir.s;
  const sEncLim = mLim && mLim.zones[0].shear.stir.s;
  let minLongD = 99;
  if (klLim) {
    klLim.memberIds.forEach((mid) => {
      scColLim.designRes.members[mid].zones.forEach((z) => {
        [z.top.bar, z.bot.bar].forEach((b) => {
          if (b && b.dMin > 0 && b.dMin < minLongD) { minLongD = b.dMin; }
        });
      });
    });
  }
  const expTieS = Math.min(400, 2 * (sMidLim || 200));
  check("400×400 一级抗震柱框架梁全链纵筋直径自动限径 ≤ 20mm 且柱宽锚固验算通过",
    !!(klLim && klLim.detailing && klLim.detailing.colAnchorage && klLim.detailing.colAnchorage.dMaxByCol === 20 &&
       klLim.detailing.colAnchorage.ok && allBarsLe20),
    klLim ? `dMaxByCol=${klLim.detailing.colAnchorage.dMaxByCol}, actualMaxDia=${klLim.detailing.colAnchorage.actualMaxDia}, sup=${JSON.stringify(klLim.supportTops)}` : "missing");
  check("定筋后反校加密箍筋（sEnc ≤ 6·dLongMin）与腰筋拉筋间距严格联动（2×sMid）",
    !!(mLim && minLongD < 99 && sEncLim <= 6 * minLongD && mLim.waist && mLim.waist.tieText && mLim.waist.tieText.includes("@" + expTieS)),
    mLim ? `dLongMin=${minLongD}, sEnc=${sEncLim}<=6*${minLongD}, sMid=${sMidLim}, tie=${mLim.waist && mLim.waist.tieText}` : "missing");
}

// ==================== 8. 次梁(L)非抗震构造、主次梁交点附加箍筋(3+3)与吊筋、底部(-n) ====================
console.log("\n## 8. 次梁(L)非抗震构造、主次梁交点附加箍筋(3+3)/吊筋(GB 50010 §9.2.11)与底部(-n)");
{
  // 2 跨主梁 (7.2m × 6.0m) 跨中各加 1 根沿 Y 向布置的次梁，重楼面荷载以触发 3+3 附加箍筋与吊筋
  const scSec = runYjkScenario({
    xSpacings: [7.2], ySpacings: [6.0], stories: 1,
    beamSec: { type: "rect", b: 0.3, h: 0.65 }, slabD: -12, slabL: -6, seismicId: "g2",
    designOpts: { pingfaBotCutoff: true, maxBarDia: 20 },
    onProject(yjk) {
      const sf = yjk.stdFloors[0];
      const nMidBot = FrameYJK.findOrAddStdNode(sf, 3.6, 0);
      const nMidTop = FrameYJK.findOrAddStdNode(sf, 3.6, 6.0);
      FrameYJK.addStdBeamAutoSplit(sf, nMidBot.id, nMidTop.id, {
        sec: { type: "rect", b: 0.25, h: 0.50 },
        loads: { D: [{ type: "udl", q: -20 }], L: [{ type: "udl", q: -12 }] }
      });
    }
  });
  const allCh = scSec.designRes.beamChains || [];
  const secL = allCh.find((c) => c.prefix === "L");
  const priWithInter = allCh.filter((c) => (c.prefix === "KL" || c.prefix === "WKL") && c.intersections && c.intersections.length > 0);
  const firstInter = priWithInter[0] && priWithInter[0].intersections[0];
  check("次梁自动识别为非框架梁 L 且采用非抗震配箍率下限（0.24ft/fyv）",
    !!(secL && secL.isNonFrame && scSec.designRes.members[secL.memberIds[0]].isNonFrame === true),
    secL ? `${secL.code} ${secL.dim} ${secL.cenStirrup} ${secL.contLine} | bot=${JSON.stringify(secL.spanInSitu.map((x) => x.midBot))}` : "missing");
  check("主梁精确检出主次梁交点并按 GB 50010 §9.2.11 配置 3+3 附加箍筋与吊筋",
    !!(firstInter && /^6C\d+@50$/.test(firstInter.addStirText) && firstInter.F_kN > 50),
    firstInter ? `${priWithInter[0].code}交点: F=${firstInter.F_kN}kN, ${firstInter.label}` : "missing");
  // 重荷载两排底筋的非框架次梁启用 pingfaBotCutoff=true 时应支持 (-n) 标注，而框架梁 KL/WKL 不出现 (-n)
  const klHasCutoff = allCh.filter((c) => c.prefix === "KL" || c.prefix === "WKL").some((c) =>
    c.spanInSitu.some((sp) => /\(-\d+\)/.test(sp.midBot || ""))
  );
  const lBotTxt = secL ? (secL.spanInSitu[0].midBot || secL.botCont || "") : "";
  check("非抗震次梁底部双排生成 (-n) 不伸入支座标记，抗震框架梁 KL/WKL 绝不误用 (-n)",
    !klHasCutoff && /\(-\d+\)/.test(lBotTxt),
    `L.bot="${lBotTxt}", klHasCutoff=${klHasCutoff}`);

  // 验证 SVG 与 DXF 均成功绘制主次梁交点附加箍筋/吊筋标注且无 NaN
  const sc1F = FrameRebarPlan.buildFloorRebarSceneFromYJK(scSec.yjk, scSec.compiled.compileMap, scSec.compiled.model, scSec.designRes,
    { kind: "story", storyId: scSec.yjk.storyAssembly[0].id }, { memSec: scSec.compiled.memSec, areaSec: scSec.compiled.areaSec });
  const svgInter = FrameRebarPlan.exportFloorRebarSVG(sc1F, { mode: "real" });
  const dxfInter = FrameDXF.exportSceneDXF(sc1F, { mode: "real" });
  check("主次梁交点附加箍筋/吊筋同步输出至实配 SVG 与 DXF 且无 NaN",
    !!(firstInter && svgInter.includes(firstInter.addStirText) && dxfInter.includes(firstInter.addStirText) &&
       !svgInter.includes("NaN") && !dxfInter.includes("NaN")),
    firstInter ? `addStir=${firstInter.addStirText}, hanger=${firstInter.hangerText || "none"}` : "missing");

  // 经典双侧次梁汇交中主梁工况（两侧次梁剪力叠加 F = V1+V2 > fStirCap）：验证 GB 50010 §9.2.11 自动增配吊筋 (2C14~2C25)
  const scHanger = runYjkScenario({
    xSpacings: [7.2], ySpacings: [6.0, 6.0], stories: 1,
    beamSec: { type: "rect", b: 0.30, h: 0.75 }, slabD: -14, slabL: -8, seismicId: "g2",
    onProject(yjk) {
      const sf = yjk.stdFloors[0];
      const n0 = FrameYJK.findOrAddStdNode(sf, 3.6, 0);
      const n1 = FrameYJK.findOrAddStdNode(sf, 3.6, 6.0);
      const n2 = FrameYJK.findOrAddStdNode(sf, 3.6, 12.0);
      FrameYJK.addStdBeamAutoSplit(sf, n0.id, n1.id, {
        sec: { type: "rect", b: 0.28, h: 0.60 },
        loads: { D: [{ type: "udl", q: -55 }], L: [{ type: "udl", q: -30 }] }
      });
      FrameYJK.addStdBeamAutoSplit(sf, n1.id, n2.id, {
        sec: { type: "rect", b: 0.28, h: 0.60 },
        loads: { D: [{ type: "udl", q: -55 }], L: [{ type: "udl", q: -30 }] }
      });
    }
  });
  const priH = (scHanger.designRes.beamChains || []).find((c) =>
    (c.prefix === "KL" || c.prefix === "WKL") && (c.intersections || []).some((ix) => !!ix.hangerText)
  );
  const interH = priH && priH.intersections.find((ix) => !!ix.hangerText);
  check("双侧次梁汇交大剪力主梁（F = V1+V2 > fStirCap）自动增配 GB 50010 §9.2.11 吊筋（2C14~2C25）",
    !!(interH && interH.secMids.length === 2 && interH.F_kN > interH.fStirCap_kN && /^2C(14|16|18|20|22|25)$/.test(interH.hangerText)),
    interH ? `secCount=${interH.secMids.length}, F=${interH.F_kN}kN > Fstir=${interH.fStirCap_kN}kN -> ${interH.label}` : "missing");
}

// ==================== 9. 连梁(LL)专项平法、悬挑梁(KL(1A)/XL)与梁顶标高高差(±0.xxx) ====================
console.log("\n## 9. 连梁(LL)通长全加密、悬挑跨(KL(2A)变高/XL自由端无负筋)与梁顶标高高差(-0.050)");
{
  // 9A: 剪力墙开洞连梁 LL
  const scLL = runYjkScenario({
    xSpacings: [5.4], ySpacings: [4.8], stories: 2,
    beamSec: { type: "rect", b: 0.3, h: 0.55 }, slabD: -10, slabL: -4, seismicId: "g2",
    onProject(yjk) {
      const sf = yjk.stdFloors[0];
      const n0 = sf.nodes.find((n) => Math.abs(n.x) < 0.01 && Math.abs(n.y) < 0.01);
      const n1 = sf.nodes.find((n) => Math.abs(n.x - 5.4) < 0.01 && Math.abs(n.y) < 0.01);
      const w = FrameYJK.addStdWall(sf, n0.id, n1.id, { t: 0.25 });
      FrameYJK.addWallOpening(sf, w.id, { xOff: 1.8, w: 1.8, h: 2.2 });
    }
  });
  const llChain = (scLL.designRes.beamChains || []).find((c) => c.prefix === "LL");
  check("连梁 LL 专项平法：上下纵筋通长对称/包络、全跨加密无'/'、支座无截断原位负筋、laE≥600mm",
    !!(llChain && llChain.topCont && llChain.botCont && !llChain.cenStirrup.includes("/") &&
       llChain.supportTops.every((s) => !s) && llChain.detailing && llChain.detailing.laE >= 600),
    llChain ? `${llChain.code} ${llChain.dim} ${llChain.cenStirrup} ${llChain.contLine} laE=${llChain.detailing.laE}` : "missing");

  // 9B: 2 跨主梁 + 右端变高悬挑跨（300×600 主梁 + 300×500 悬挑 1.8m）+ 降板梁 (-0.050)
  const scCant = runYjkScenario({
    xSpacings: [6.0, 6.0], ySpacings: [5.0], stories: 1,
    beamSec: { type: "rect", b: 0.3, h: 0.6 }, slabD: -14, slabL: -6, seismicId: "g2",
    onProject(yjk) {
      const sf = yjk.stdFloors[0];
      const nR0 = sf.nodes.find((n) => Math.abs(n.x - 12.0) < 0.01 && Math.abs(n.y) < 0.01);
      const nCant = FrameYJK.findOrAddStdNode(sf, 13.8, 0);
      FrameYJK.addStdBeam(sf, nR0.id, nCant.id, {
        sec: { type: "rect", b: 0.3, h: 0.5 },
        loads: { D: [{ type: "udl", q: -18 }], L: [{ type: "udl", q: -8 }] }
      });
      // 将 Y=5.0 轴上某跨标高降低 50mm 测试 22G101-1 第 5 项 (-0.050)
      const topLineBeams = sf.beams.filter((b) => {
        const na = sf.nodes.find((n) => n.id === b.a), nb = sf.nodes.find((n) => n.id === b.b);
        return na && nb && Math.abs(na.y - 5.0) < 0.01 && Math.abs(nb.y - 5.0) < 0.01;
      });
      topLineBeams.forEach((b) => { b.dzA = -0.05; b.dzB = -0.05; });
    }
  });
  const cantCh = (scCant.designRes.beamChains || []).find((c) => c.code.includes("(2A)"));
  const elevCh = (scCant.designRes.beamChains || []).find((c) => c.cenElev === "(-0.050)");
  const cantSpInSitu = cantCh && cantCh.spanInSitu[cantCh.spanInSitu.length - 1];
  const scCantScene = FrameRebarPlan.buildFloorRebarSceneFromYJK(scCant.yjk, scCant.compiled.compileMap, scCant.compiled.model, scCant.designRes,
    { kind: "story", storyId: scCant.yjk.storyAssembly[0].id }, { memSec: scCant.compiled.memSec, areaSec: scCant.compiled.areaSec });
  const cantPlanChains = FrameRebarPlan.groupContinuousBeams(scCantScene);
  const cantPlanMatch = cantPlanChains.find((c) => c.code.includes("(2A)"));
  check("变高悬挑连跨识别为 KL(2A)：自由端绝无负筋标注、悬挑跨无冗余跨中上筋、原位标截面 300×500 与全加密箍筋",
    !!(cantCh && cantCh.supportTops[cantCh.supportTops.length - 1] === "" &&
       cantSpInSitu && cantSpInSitu.midTop === "" && cantSpInSitu.dim === "300×500" &&
       cantSpInSitu.stirrup && !cantSpInSitu.stirrup.includes("/") &&
       cantPlanMatch && cantPlanMatch.spans.length === 3),
    cantCh ? `${cantCh.code} sup=${JSON.stringify(cantCh.supportTops)} cantSpan=${JSON.stringify(cantSpInSitu)}` : "missing");
  check("梁顶标高降低 50mm 自动生成 22G101-1 第 5 项标高高差 (-0.050) 并写入集中标注",
    !!(elevCh && elevCh.centralLines.some((l) => l.role === "elev" && l.text === "(-0.050)")),
    elevCh ? `${elevCh.code} cenElev=${elevCh.cenElev}` : "missing");

  // 9C: 纯单跨悬挑梁 XL（一端连柱，一端自由）
  const scXL = runYjkScenario({
    xSpacings: [5.0], ySpacings: [5.0], stories: 1,
    beamSec: { type: "rect", b: 0.3, h: 0.55 }, slabD: -10, slabL: -4, seismicId: "g2",
    onProject(yjk) {
      const sf = yjk.stdFloors[0];
      // 从右下角柱 (5, 0) 向外沿 -Y 悬挑 2.0m（与已有梁正交，形成纯单跨 XL）
      const nCorner = sf.nodes.find((n) => Math.abs(n.x - 5.0) < 0.01 && Math.abs(n.y) < 0.01);
      const nTip = FrameYJK.findOrAddStdNode(sf, 5.0, -2.0);
      // 去掉与它共线的 Y 梁上的悬挑归并可能：改为 45° 或在独立柱上悬挑；直接给 (5,0)->(5,-2) 更窄宽度 220×450 使其独立成 XL
      FrameYJK.addStdBeam(sf, nCorner.id, nTip.id, {
        sec: { type: "rect", b: 0.22, h: 0.45 },
        loads: { D: [{ type: "udl", q: -16 }], L: [{ type: "udl", q: -6 }] }
      });
    }
  });
  const xlCh = (scXL.designRes.beamChains || []).find((c) => c.prefix === "XL");
  check("纯单跨悬挑梁识别为 XL：上部受拉筋直入集中标注、全跨加密无'/'、自由端无原位负筋",
    !!(xlCh && !xlCh.cenStirrup.includes("/") && xlCh.supportTops.every((s) => !s)),
    xlCh ? `${xlCh.code} ${xlCh.dim} ${xlCh.cenStirrup} ${xlCh.contLine} sup=${JSON.stringify(xlCh.supportTops)}` : "missing");
}

// ==================== 10. YJK 梁归并编号与归并系数（完全一致归并 / 归并系数取大包络 / 超限拆分 / 禁用归并） ====================
console.log("\n## 10. YJK 梁归并编号与归并系数（pingfaMergeEnable / pingfaMergeFactor / 取大包络绝不降配）");
{
  // 10A: 对称框架中两根完全相同的 3 跨梁自动共用一个梁号 KL1(3)（不重编 KL2(3)）
  const scSame = runYjkScenario({
    xSpacings: [6, 7.5, 6], ySpacings: [5], stories: 2,
    beamSec: { type: "rect", b: 0.3, h: 0.6 }, slabD: -18, slabL: -10, seismicId: "g2"
  });
  const kl3Same = (scSame.designRes.beamChains || []).filter((c) => c.prefix === "KL" && c.spanTag === "(3)");
  const kl3Codes = [...new Set(kl3Same.map((c) => c.code))];
  const mSum = scSame.designRes.beamMergeSummary;
  check("截面与配筋完全相同的平行 3 跨梁自动共用同一梁号 KL1(3)（不重复新编梁号）",
    kl3Same.length === 2 && kl3Codes.length === 1 && kl3Same[0].mergeCount === 2 && kl3Same[1].isMergedDup === true &&
    mSum && mSum.mergedCodeCount < mSum.rawChainCount,
    `codes=${JSON.stringify(kl3Same.map((c) => c.code))}, mergeSummary=${mSum.rawChainCount}根->${mSum.mergedCodeCount}号`);

  // 10B: 禁用归并 (pingfaMergeEnable=false) 时各自独立编号 KL1(3) / KL2(3)
  const scNoMerge = runYjkScenario({
    xSpacings: [6, 7.5, 6], ySpacings: [5], stories: 2,
    beamSec: { type: "rect", b: 0.3, h: 0.6 }, slabD: -18, slabL: -10, seismicId: "g2",
    designOpts: { pingfaMergeEnable: false }
  });
  const kl3NoM = (scNoMerge.designRes.beamChains || []).filter((c) => c.prefix === "KL" && c.spanTag === "(3)");
  check("pingfaMergeEnable=false：关闭归并后各梁独立顺序编号",
    kl3NoM.length === 2 && kl3NoM[0].code !== kl3NoM[1].code && kl3NoM.every((c) => c.mergeCount === 1),
    `codes=${JSON.stringify(kl3NoM.map((c) => c.code))}`);

  // 10C: 两根同截面平行梁配筋略有差别（~10% <= 归并系数 15%）→ 自动取大包络归并为一个梁号；k=0 时分开编号
  const makeSlightlyDiff = (designOpts) => runYjkScenario({
    xSpacings: [6.8], ySpacings: [5.0], stories: 1,
    beamSec: { type: "rect", b: 0.3, h: 0.6 }, slabD: -12, slabL: -6, seismicId: "g2",
    designOpts,
    onProject(yjk) {
      const sf = yjk.stdFloors[0];
      // 两根沿 X 向的平行梁（y=0 与 y=5），给 y=5 梁额外施加轻度荷载使其配筋需求略大约 10%
      const xBeams = sf.beams.filter((b) => {
        const na = sf.nodes.find((n) => n.id === b.a), nb = sf.nodes.find((n) => n.id === b.b);
        return na && nb && Math.abs(na.y - nb.y) < 0.01;
      }).sort((a, b) => sf.nodes.find((n) => n.id === a.a).y - sf.nodes.find((n) => n.id === b.a).y);
      xBeams[0].loads = { D: [{ type: "udl", q: -16 }], L: [{ type: "udl", q: -8 }] };
      xBeams[1].loads = { D: [{ type: "udl", q: -20 }], L: [{ type: "udl", q: -9 }] };
    }
  });
  const scEnvMerge = makeSlightlyDiff({ pingfaMergeEnable: true, pingfaMergeFactor: 0.20 });
  const scStrict0 = makeSlightlyDiff({ pingfaMergeEnable: true, pingfaMergeFactor: 0 });
  const xChEnv = (scEnvMerge.designRes.beamChains || []).filter((c) => c.spanTag === "(1)").slice(0, 2);
  const xCh0 = (scStrict0.designRes.beamChains || []).filter((c) => c.spanTag === "(1)").slice(0, 2);
  const mObjEnv = scEnvMerge.compiled.model.members.find((m) => m.id === xChEnv[0].memberIds[0]);
  const rObjEnv = scEnvMerge.designRes.members[xChEnv[0].memberIds[0]];
  const cbEnvHtml = FrameCalcBook.renderHtml(mObjEnv, rObjEnv, { detailMode: "detail", light: true });
  check("配筋略有差别（≤归并系数）自动取大包络归并共用同一梁号，且全楼零超限、计算书含归并徽章",
    xChEnv.length === 2 && xChEnv[0].code === xChEnv[1].code && xChEnv[0].mergeCount === 2 &&
    xChEnv[0].contLine === xChEnv[1].contLine && JSON.stringify(xChEnv[0].supportTops) === JSON.stringify(xChEnv[1].supportTops) &&
    scEnvMerge.designRes.unsafe === 0 && cbEnvHtml.includes("YJK归并"),
    `k=0.20: codes=${JSON.stringify(xChEnv.map((c) => c.code))}, diff=${xChEnv[0].mergeMaxDiffPct}%, env=${xChEnv[0].mergeEnveloped}, k=0: codes=${JSON.stringify(xCh0.map((c) => c.code))}`);

  // 10D: 配筋差异显著超过归并系数（>15%）绝不强行归并
  const scBigDiff = runYjkScenario({
    xSpacings: [6.8], ySpacings: [5.0], stories: 1,
    beamSec: { type: "rect", b: 0.3, h: 0.6 }, slabD: -8, slabL: -4, seismicId: "g2",
    designOpts: { pingfaMergeEnable: true, pingfaMergeFactor: 0.15 },
    onProject(yjk) {
      const sf = yjk.stdFloors[0];
      const xBeams = sf.beams.filter((b) => {
        const na = sf.nodes.find((n) => n.id === b.a), nb = sf.nodes.find((n) => n.id === b.b);
        return na && nb && Math.abs(na.y - nb.y) < 0.01;
      }).sort((a, b) => sf.nodes.find((n) => n.id === a.a).y - sf.nodes.find((n) => n.id === b.a).y);
      xBeams[0].loads = { D: [{ type: "udl", q: -4 }], L: [{ type: "udl", q: -2 }] };
      xBeams[1].loads = { D: [{ type: "udl", q: -38 }], L: [{ type: "udl", q: -20 }] };
    }
  });
  const xChBig = (scBigDiff.designRes.beamChains || []).filter((c) => c.spanTag === "(1)").slice(0, 2);
  check("配筋差异超过归并系数（>15%）时自动分开编号，避免轻载梁过度超配",
    xChBig.length === 2 && xChBig[0].code !== xChBig[1].code,
    `codes=${JSON.stringify(xChBig.map((c) => c.code))}, cont=[${xChBig[0].contLine} vs ${xChBig[1].contLine}]`);

  // 10E: 标准层多楼层包络同样执行 YJK 梁归并
  const scEnvPlan = FrameRebarPlan.buildFloorRebarSceneFromYJK(scSame.yjk, scSame.compiled.compileMap, scSame.compiled.model, scSame.designRes,
    { kind: "envelope", stdFloorId: scSame.yjk.stdFloors[0].id }, { memSec: scSame.compiled.memSec, areaSec: scSame.compiled.areaSec });
  const envChSame = FrameRebarPlan.groupContinuousBeams(scEnvPlan).filter((c) => c.spanTag === "(3)");
  check("标准层多楼层包络视图同样自动执行 YJK 梁归并共用同一梁号",
    envChSame.length === 2 && envChSame[0].code === envChSame[1].code && envChSame[0].mergeCount === 2,
    `envCodes=${JSON.stringify(envChSame.map((c) => c.code))}`);
}

// ==================== 11. 梁配筋单向/双向显示过滤（both / x / y）与同编号简标 ====================
console.log("\n## 11. 梁配筋方向过滤显示（两向同显 / 仅X向 / 仅Y向）与 22G101-1 同编号简标");
{
  const scDir = runYjkScenario({
    xSpacings: [6, 7.5, 6], ySpacings: [5], stories: 2,
    beamSec: { type: "rect", b: 0.3, h: 0.6 }, slabD: -18, slabL: -10, seismicId: "g2"
  });
  const sc1F = FrameRebarPlan.buildFloorRebarSceneFromYJK(scDir.yjk, scDir.compiled.compileMap, scDir.compiled.model, scDir.designRes,
    { kind: "story", storyId: scDir.yjk.storyAssembly[0].id }, { memSec: scDir.compiled.memSec, areaSec: scDir.compiled.areaSec });
  const planChs = FrameRebarPlan.groupContinuousBeams(sc1F);
  const xCode = planChs.find((c) => c.isHoriz).code;   // e.g. KL1(3)
  const yCode = planChs.find((c) => !c.isHoriz).code;  // e.g. KL2(1)
  const xCont = planChs.find((c) => c.isHoriz).contLine;

  const svgBoth = FrameRebarPlan.exportFloorRebarSVG(sc1F, { mode: "real", beamDir: "both" });
  const svgX = FrameRebarPlan.exportFloorRebarSVG(sc1F, { mode: "real", beamDir: "x" });
  const svgY = FrameRebarPlan.exportFloorRebarSVG(sc1F, { mode: "real", beamDir: "y" });
  const svgFullDup = FrameRebarPlan.exportFloorRebarSVG(sc1F, { mode: "real", beamDir: "x", compactMergedDup: false });
  const countSub = (str, sub) => str.split(sub).length - 1;

  check("SVG 方向过滤：仅X向仅显示X向梁配筋与图题，仅Y向仅显示Y向梁配筋，两向同显均含",
    svgBoth.includes(xCode) && svgBoth.includes(yCode) &&
    svgX.includes("仅X向梁") && svgX.includes(xCode) && !svgX.includes(yCode) &&
    svgY.includes("仅Y向梁") && svgY.includes(yCode) && !svgY.includes(xCode) &&
    !svgX.includes("NaN") && !svgY.includes("NaN"),
    `xCode=${xCode}, yCode=${yCode}`);

  check("22G101-1 §4.2.1 同编号归并简标：默认仅首根标全集中标注（其余简标梁号），关闭时每根标全",
    countSub(svgX, xCont) === 1 && countSub(svgX, xCode) === 2 && countSub(svgFullDup, xCont) === 2,
    `compact: contCount=${countSub(svgX, xCont)}, codeCount=${countSub(svgX, xCode)} | full: contCount=${countSub(svgFullDup, xCont)}`);

  // 正方形对称单跨（X向与Y向梁归并为同一梁号 WKL1(1)）：切换仅Y向时，首根可见Y向梁必须自动完整标出集中标注（绝不孤立简标）
  const scSq = runYjkScenario({
    xSpacings: [6.0], ySpacings: [6.0], stories: 1,
    beamSec: { type: "rect", b: 0.3, h: 0.55 }, slabD: -12, slabL: -6, seismicId: "g2"
  });
  const scSq1F = FrameRebarPlan.buildFloorRebarSceneFromYJK(scSq.yjk, scSq.compiled.compileMap, scSq.compiled.model, scSq.designRes,
    { kind: "story", storyId: scSq.yjk.storyAssembly[0].id }, { memSec: scSq.compiled.memSec, areaSec: scSq.compiled.areaSec });
  const sqChs = FrameRebarPlan.groupContinuousBeams(scSq1F);
  const sqCode = sqChs[0].code, sqCont = sqChs[0].contLine;
  const svgSqY = FrameRebarPlan.exportFloorRebarSVG(scSq1F, { mode: "real", beamDir: "y" });
  check("X/Y 同号归并梁切换至「仅Y向」时，首根可见Y向梁自动升格为主标完整显示集中标注",
    sqChs.length === 4 && sqChs.every((c) => c.code === sqCode) && countSub(svgSqY, sqCont) === 1 && countSub(svgSqY, sqCode) === 2,
    `all4=${sqCode}, Y-only: contCount=${countSub(svgSqY, sqCont)}, codeCount=${countSub(svgSqY, sqCode)}`);

  // DXF 导出同样支持 beamDir X/Y 单向分图与同编号简标
  const dxfX = FrameDXF.exportSceneDXF(sc1F, { mode: "real", beamDir: "x" });
  const dxfY = FrameDXF.exportSceneDXF(sc1F, { mode: "real", beamDir: "y" });
  check("DXF 平法导出支持 beamDir='x'/'y' 分向出图且无 NaN",
    dxfX.includes(xCode) && !dxfX.includes(yCode) && dxfY.includes(yCode) && !dxfY.includes(xCode) &&
    !dxfX.includes("NaN") && !dxfY.includes("NaN"),
    `dxfX=${dxfX.length}, dxfY=${dxfY.length}`);

  // 界面控制条静态检查：index.html #rebarPlanBar 包含 双向 / X向 / Y向 切换按钮
  const htmlIdx = readFileSync(path.join(ROOT, "index.html"), "utf8");
  check("界面平面配筋控制条包含「双向 / X向 / Y向」三态切换按钮",
    htmlIdx.includes('data-rpdir="both"') && htmlIdx.includes('data-rpdir="x"') && htmlIdx.includes('data-rpdir="y"'),
    "index.html #rebarPlanBar wired");
}

console.log(`\n汇总：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) { process.exit(1); }
