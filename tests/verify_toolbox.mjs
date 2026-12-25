import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const tb = require(path.join(root, "toolbox.js"));

function assertCleanOutput(type, res) {
  for (const mode of ["simple", "detail"]) {
    const html = tb.renderCalcHtml(type, res, mode);
    const txt = tb.renderCalcText(type, res, mode);
    assert.ok(html.length > 200, `${type} ${mode} html should be non-empty`);
    assert.ok(!/\bNaN\b|\bInfinity\b|\bundefined\b/.test(html), `${type} ${mode} html contains invalid token`);
    assert.ok(!/\bNaN\b|\bInfinity\b|\bundefined\b/.test(txt), `${type} ${mode} text contains invalid token`);
  }
  for (const isLight of [false, true]) {
    for (const viewMode of ["both", "elev", "sec"]) {
      const svg = tb.renderSchematicSVG(type, res, isLight, viewMode);
      assert.ok(svg.includes("<svg") && svg.includes("</svg>"), `${type} svg invalid`);
      assert.ok(!/\bNaN\b|\bInfinity\b|\bundefined\b/.test(svg), `${type} svg contains invalid token`);
    }
  }
}

// 1. 梁：默认简支梁校验
{
  const r = tb.calcBeam({});
  // b=250, h=550 => sw = 25*0.25*0.55 = 3.4375; gkTot = 15.4375; qd = 1.2*15.4375 + 1.4*10 = 32.525
  // Md = 32.525 * 36 / 8 = 146.3625 kN·m
  assert.ok(Math.abs(r.loads.qd - 32.525) < 1e-3, `qd mismatch: ${r.loads.qd}`);
  assert.ok(Math.abs(r.forces.MdCtrl - 146.3625) < 1e-2, `Md mismatch: ${r.forces.MdCtrl}`);
  assert.ok(r.flex.asCalc > 700 && r.flex.asCalc < 1200, `unexpected As: ${r.flex.asCalc}`);
  assert.ok(r.rebar.mainBar.area >= r.rebar.asDesign, "auto rebar must satisfy asDesign");
  assert.ok(r.defl.val > 0 && r.defl.val < 30, `unexpected defl: ${r.defl.val}`);
  assert.ok(r.crack.val > 0 && r.crack.val < 0.5, `unexpected crack: ${r.crack.val}`);
  assertCleanOutput("beam", r);
}

// 2. 梁：悬臂梁（2*l0挠度限值 & 上部受拉）+ T形截面 + 双筋超限 + 零荷载边界
{
  const rc = tb.calcBeam({ bc: "cantilever", l0: 2.5, gk: 8, qk: 6, Pk: 15, h: 500 });
  assert.equal(rc.forces.ctrlSide, "top");
  assert.equal(rc.defl.effSpan, 5000);
  assertCleanOutput("beam", rc);

  const rt = tb.calcBeam({ useT: true, bf: 900, hf: 120, inputMode: "force", Md: 260, Mk: 190, Mq: 150, Vd: 140 });
  assert.equal(rt.flex.isT, true);
  assertCleanOutput("beam", rt);

  const rd = tb.calcBeam({ inputMode: "force", Md: 480, Mk: 350, Mq: 260, Vd: 240, b: 250, h: 450 });
  assert.equal(rd.flex.isDouble, true, "large M on small beam should trigger double reinforcement");
  assert.ok(rd.flex.asComp > 0);
  assertCleanOutput("beam", rd);

  const rz = tb.calcBeam({ inputMode: "force", Md: 0, Mk: 0, Mq: 0, Vd: 0 });
  assert.equal(rz.rebar.minControlled, true);
  assert.equal(rz.crack.val, 0);
  assertCleanOutput("beam", rz);
}

// 3. 板：双向板（全部 6 种边界条件 + 跨度自动交换）与单向板
{
  for (const bc of ["ssss", "fsss", "ffss", "fsfs", "fffs", "ffff"]) {
    const r = tb.calcSlab({ slabType: "twoway", bcTwoWay: bc, lx: 4.2, ly: 5.4, h: 120 });
    assert.ok(r.forces.Mx > r.forces.My, `short span Mx should exceed My for ${bc}`);
    assert.ok(r.defl.val > 0 && r.defl.val < 50);
    assertCleanOutput("slab", r);
  }
  const rSwap = tb.calcSlab({ slabType: "twoway", lx: 6.0, ly: 4.0 });
  assert.equal(rSwap.geom.swapped, true);
  assert.equal(rSwap.geom.lx, 4.0);
  assert.equal(rSwap.geom.ly, 6.0);

  const r1 = tb.calcSlab({ slabType: "oneway", bcOneWay: "simply", lx: 3.0, h: 100 });
  assert.ok(r1.forces.Mx > 0);
  assertCleanOutput("slab", r1);
}

// 4. 柱：大偏压、小偏压平衡校验、不开裂判别与轴压比超限校验
{
  // 大偏压
  const rLarge = tb.calcColumn({ Nd: 900, Md: 280, Nk: 700, Mk: 220, b: 450, h: 500, conc: "C35" });
  assert.equal(rLarge.ecc.eccType, "large");
  assert.equal(rLarge.crack.noCrack, false);
  assert.ok(rLarge.crack.val > 0);
  assertCleanOutput("column", rLarge);

  // 小偏压（大轴力小弯矩）
  const rSmall = tb.calcColumn({ Nd: 2800, Md: 120, Nk: 2100, Mk: 90, b: 450, h: 500, conc: "C35", seismic: "none" });
  assert.equal(rSmall.ecc.eccType, "small");
  assert.equal(rSmall.crack.noCrack, true, "e0k = 42.9mm <= 0.55*h0 should have no tensile crack");
  assert.equal(rSmall.crack.val, 0);
  // 校验小偏压轴力平衡残差
  const a1fc = rSmall.cc.a1 * rSmall.cc.fc;
  const Ncalc = a1fc * rSmall.geom.b * rSmall.ecc.x + (rSmall.rb.fyp - rSmall.ecc.sigmaS) * rSmall.rebar.asSideCalc;
  assert.ok(Math.abs(Ncalc - rSmall.forces.Nd * 1000) < 10, `small ecc force equilibrium residual: ${Ncalc - rSmall.forces.Nd * 1000}`);
  assertCleanOutput("column", rSmall);

  // 轴压比超限校验（一级抗震 μN <= 0.65）
  const rOverAx = tb.calcColumn({ Nd: 3200, Md: 100, b: 450, h: 500, conc: "C30", seismic: "g1" });
  assert.equal(rOverAx.axial.ok, false);
  assert.equal(rOverAx.ok, false);
  assertCleanOutput("column", rOverAx);
}

// 5. 钢筋直径范围（minDia ~ maxDia）与规范间距多排布筋（最多 3 排）专项验证
{
  // 5.1 直径范围严格限制（梁、板、柱）
  const rbRange = tb.calcBeam({ minDia: 16, maxDia: 20 });
  assert.ok(rbRange.rebar.mainBar.d >= 16 && rbRange.rebar.mainBar.d <= 20, `beam dia out of range: ${rbRange.rebar.mainBar.d}`);
  assert.ok(rbRange.rebar.compBar.d >= 16 && rbRange.rebar.compBar.d <= 20, `beam comp dia out of range: ${rbRange.rebar.compBar.d}`);

  const rsRange = tb.calcSlab({ minDia: 10, maxDia: 12 });
  assert.ok(rsRange.rebar.barX.d >= 10 && rsRange.rebar.barX.d <= 12, `slab dia out of range: ${rsRange.rebar.barX.d}`);

  const rcRange = tb.calcColumn({ minDia: 18, maxDia: 22 });
  assert.ok(rcRange.rebar.sideBar.d >= 18 && rcRange.rebar.sideBar.d <= 22, `col dia out of range: ${rcRange.rebar.sideBar.d}`);

  // 5.2 梁多排排布规则（GB 50010 §9.2.1）
  // b=250, c=25, dStir=8 => bNet=184mm; d=20 下部 snMin=25 => nMax1=4
  const lay1 = tb.layoutMultiRowBars(4, 20, 250, 25, 8, { isTop: false });
  assert.equal(lay1.rows, 1);
  assert.equal(lay1.rowsOk, true);
  assert.equal(lay1.clearOk, true);

  // 5 根 C20 => 2 排对称排为 [3, 2]，平法 2/3（避免 4/1）
  const lay2 = tb.layoutMultiRowBars(5, 20, 250, 25, 8, { isTop: false });
  assert.equal(lay2.rows, 2);
  assert.deepEqual(lay2.rowCounts, [3, 2]);
  assert.equal(lay2.pingfaRows, "2/3");
  assert.ok(lay2.asDist > 55, `2-row asDist should increase: ${lay2.asDist}`);

  // 上部纵筋净距更严：d=25 => snMin = max(30, 1.5*25) = 37.5mm => bNet=184 可放 floor(221.5/62.5)=3 根
  const layTop = tb.layoutMultiRowBars(5, 25, 250, 25, 8, { isTop: true });
  assert.equal(layTop.snMin, 37.5);
  assert.equal(layTop.nMax1, 3);
  assert.equal(layTop.rows, 2);
  assert.equal(layTop.pingfaRows, "3/2");

  // 大弯矩窄梁限定较小最大直径 => 触发 2~3 排且自洽折减 h0
  const rMulti = tb.calcBeam({ inputMode: "force", Md: 310, Mk: 230, Mq: 180, Vd: 160, b: 250, h: 600, minDia: 16, maxDia: 20 });
  assert.ok(rMulti.rebar.mainBar.rows >= 2 && rMulti.rebar.mainBar.rows <= 3, `expected 2-3 rows, got ${rMulti.rebar.mainBar.rows}`);
  assert.ok(rMulti.geom.asEst > 50, `multi-row asEst should exceed single-row: ${rMulti.geom.asEst}`);
  assert.equal(rMulti.detailing.rowsOk, true);
  assertCleanOutput("beam", rMulti);

  // 极端大弯矩 + 极窄梁 + 小直径上限 => 超过 3 排，必须判为不满足
  const rOver3 = tb.calcBeam({ inputMode: "force", Md: 520, Mk: 390, Mq: 300, Vd: 200, b: 200, h: 550, minDia: 14, maxDia: 16 });
  assert.ok(rOver3.rebar.mainBar.rows > 3, `expected >3 rows, got ${rOver3.rebar.mainBar.rows}`);
  assert.equal(rOver3.detailing.rowsOk, false);
  assert.equal(rOver3.detailing.ok, false);
  assert.equal(rOver3.ok, false);
  assertCleanOutput("beam", rOver3);

  // 5.3 柱四边纵筋净距规则（GB 50010 §9.3.1，净距 ≥ 50mm）
  const rColMulti = tb.calcColumn({ Nd: 1200, Md: 480, Nk: 900, Mk: 360, b: 350, h: 550, minDia: 16, maxDia: 20 });
  assert.ok(rColMulti.rebar.cage.nTotal >= 12, `expected dense 4-edge cage, got ${rColMulti.rebar.cage.nTotal}`);
  assert.equal(rColMulti.rebar.cage.snMin, 50);
  assert.ok(rColMulti.rebar.cage.clearX >= 50 && rColMulti.rebar.cage.clearY >= 50, "4-edge clear spacing >= 50mm");
  assertCleanOutput("column", rColMulti);
}

// 6. 连续梁精确矩阵位移法、图上边界点击切换、四边自由组合双向板、满足挠度/裂缝选筋
{
  // 6.1 两跨等跨连续梁（铰-铰-铰，q=10, L=6）：中支座 M=-qL²/8=-45，跨中 M=9/128 qL²=25.3125，V=5/8 qL=37.5
  const c2 = tb.solveBeamAnalysis(2, 6, 10, 0, "pin", "pin");
  assert.ok(Math.abs(c2.maxNegM - 45.0) < 0.05, `2-span Mneg: ${c2.maxNegM}`);
  assert.ok(Math.abs(c2.maxPosM - 25.3125) < 0.25, `2-span Mpos: ${c2.maxPosM}`);
  assert.ok(Math.abs(c2.maxV - 37.5) < 0.05, `2-span Vmax: ${c2.maxV}`);

  // 6.2 三跨等跨连续梁（铰-铰-铰-铰，q=10, L=6）：内支座 M=-0.10 qL²=-36，边跨 M=0.08 qL²=28.8，V=0.60 qL=36
  const c3 = tb.solveBeamAnalysis(3, 6, 10, 0, "pin", "pin");
  assert.ok(Math.abs(c3.maxNegM - 36.0) < 0.05, `3-span Mneg: ${c3.maxNegM}`);
  assert.ok(Math.abs(c3.maxPosM - 28.8) < 0.25, `3-span Mpos: ${c3.maxPosM}`);
  assert.ok(Math.abs(c3.maxV - 36.0) < 0.05, `3-span Vmax: ${c3.maxV}`);

  // 6.3 连续梁完整设计 + 不等跨理论验证 + 图上点击支座稳定性守卫
  // 不等跨两跨连续梁 [4, 6]（铰-铰-铰，q=10）：三弯矩方程精确解 M支 = -q(L1³+L2³)/(8(L1+L2)) = -10*(64+216)/80 = -35.0 kN·m
  const cu2 = tb.solveBeamAnalysis([4, 6], 6, 10, 0, "pin", "pin");
  assert.ok(Math.abs(cu2.maxNegM - 35.0) < 0.05, `unequal 2-span Mneg expected 35.0, got ${cu2.maxNegM}`);
  assert.equal(cu2.totalL, 10);

  const rCont = tb.calcBeam({ bc: "continuous", spans: 3, spanLengths: [4.5, 7.5, 2.0], bcL: "fixed", bcR: "free", gk: 10, qk: 8 });
  assert.equal(rCont.geom.isCont, true);
  assert.equal(rCont.geom.spans, 3);
  assert.deepEqual(rCont.geom.spanLengths, [4.5, 7.5, 2.0]);
  assert.equal(rCont.geom.totalL, 14.0);
  assertCleanOutput("beam", rCont);

  const pBeam = tb.defaultBeamParams();
  tb.cycleBeamEnd(pBeam, "left"); // pin -> fixed
  assert.equal(pBeam.bcL, "fixed");
  tb.cycleBeamEnd(pBeam, "left"); // fixed -> free => right auto-fixes to cantilever!
  assert.equal(pBeam.bcL, "free");
  assert.equal(pBeam.bcR, "fixed");

  // 6.4 双向板四边点击切换（固结/铰接/自由）全组合校验
  // 两对边自由 -> 精确退化为单向简支板 M = q*lx^2/8
  const sOppFree = tb.calcSlab({
    slabType: "twoway", lx: 4.0, ly: 5.0, h: 120, autoSW: false, gk: 5, qk: 5, gammaG: 1.0, gammaQ: 1.0,
    edges: { top: "pin", bottom: "pin", left: "free", right: "free" }
  });
  // qd = 10, lx = 4 => M = 10 * 16 / 8 = 20 kN·m/m
  assert.ok(Math.abs(sOppFree.forces.Mx - 20.0) < 0.1, `2-opp-free slab M=${sOppFree.forces.Mx}`);
  assertCleanOutput("slab", sOppFree);

  // 三边自由一边固结 -> 单向悬臂板 M = q*lx^2/2 = 80 kN·m/m
  const s3Free = tb.calcSlab({
    slabType: "twoway", lx: 2.0, ly: 4.0, h: 150, autoSW: false, gk: 5, qk: 5, gammaG: 1.0, gammaQ: 1.0,
    edges: { top: "fixed", bottom: "free", left: "free", right: "free" }
  });
  assert.ok(Math.abs(s3Free.forces.Mx - 20.0) < 0.1, `3-free cantilever slab M=${s3Free.forces.Mx}`);
  assertCleanOutput("slab", s3Free);

  // 一边自由 & 两邻边自由
  const s1Free = tb.calcSlab({ slabType: "twoway", edges: { top: "free", right: "fixed", bottom: "fixed", left: "pin" } });
  assertCleanOutput("slab", s1Free);
  const s2Adj = tb.calcSlab({ slabType: "twoway", edges: { top: "free", right: "free", bottom: "fixed", left: "fixed" } });
  assertCleanOutput("slab", s2Adj);

  // 稳定性守卫：从四边铰支点击不会产生失稳板
  let eTest = { top: "pin", right: "pin", bottom: "pin", left: "pin" };
  eTest = tb.cycleEdgeState(eTest, "top");    // top -> free (left & right still pin => stable)
  assert.equal(eTest.top, "free");
  eTest = tb.cycleEdgeState(eTest, "left");   // left -> free would leave only bottom & right adjacent pin (unstable) => skips to fixed!
  assert.equal(eTest.left, "fixed");

  // 6.5 选筋「满足裂缝」与「满足挠度」选项验证
  const bNoCr = tb.calcBeam({ inputMode: "force", Md: 190, Mk: 145, Mq: 115, Vd: 120, b: 250, h: 500, wLim: 0.20, satisfyCrack: false });
  const bYesCr = tb.calcBeam({ inputMode: "force", Md: 190, Mk: 145, Mq: 115, Vd: 120, b: 250, h: 500, wLim: 0.20, satisfyCrack: true });
  assert.equal(bNoCr.crack.ok, false, "baseline beam should exceed strict 0.20mm crack limit");
  assert.equal(bYesCr.crack.ok, true, "satisfyCrack=true should auto-pick crack-compliant rebar");
  assert.equal(bYesCr.rebar.serviceControlled, true);

  const bNoDf = tb.calcBeam({ bc: "simply", l0: 7.0, gk: 10, qk: 8, b: 250, h: 550, deflDenom: 300, satisfyDefl: false });
  const bYesDf = tb.calcBeam({ bc: "simply", l0: 7.0, gk: 10, qk: 8, b: 250, h: 550, deflDenom: 300, satisfyDefl: true });
  assert.equal(bNoDf.defl.ok, false, "baseline beam should exceed l0/300");
  assert.equal(bYesDf.defl.ok, true, "satisfyDefl=true should auto-pick deflection-compliant rebar");
  assert.equal(bYesDf.rebar.serviceControlled, true);

  // 当梁高确实过小、配筋率达到 2.5% 上限也无法满足挠度时，保持构造不超限并给出增大梁高提示
  const bTooShallow = tb.calcBeam({ bc: "simply", l0: 7.0, gk: 10, qk: 8, b: 250, h: 500, deflDenom: 300, satisfyDefl: true });
  assert.equal(bTooShallow.defl.ok, false);
  assert.ok(bTooShallow.advices.some((a) => a.includes("增大梁高")));

  const sNoCr = tb.calcSlab({ slabType: "oneway", bcOneWay: "simply", lx: 4.0, h: 120, gk: 2, qk: 4, wLim: 0.20, satisfyCrack: false });
  const sYesCr = tb.calcSlab({ slabType: "oneway", bcOneWay: "simply", lx: 4.0, h: 120, gk: 2, qk: 4, wLim: 0.20, satisfyCrack: true });
  assert.equal(sNoCr.crack.ok, false, "baseline slab should exceed 0.20mm crack limit");
  assert.equal(sYesCr.crack.ok, true, "slab satisfyCrack=true should auto-pick compliant bar/spacing");

  const cNoCr = tb.calcColumn({ Nd: 500, Md: 280, Nk: 400, Mk: 230, b: 400, h: 450, wLim: 0.20, satisfyCrack: false });
  const cYesCr = tb.calcColumn({ Nd: 500, Md: 280, Nk: 400, Mk: 230, b: 400, h: 450, wLim: 0.20, satisfyCrack: true });
  assert.equal(cNoCr.crack.ok, false, "baseline column should exceed 0.20mm crack limit");
  assert.equal(cYesCr.crack.ok, true, "column satisfyCrack=true should auto-pick compliant bars");
}

// 7. 钢梁/钢构件专业验算（三大规范 × 六类截面 × 轴弯剪扭 × 强度/整体稳/局稳/长细比）
{
  const st = require(path.join(root, "steel_toolbox.js"));
  assert.ok(st && typeof st.calcSteel === "function", "steel_toolbox exports calcSteel");
  assert.ok(typeof tb.calcSteel === "function", "toolbox exposes calcSteel");

  // 7.1 GB 50017-2017 附录D 柱子曲线精确抽查：b类截面 Q235 λ=100 → φ≈0.555；默认示例验算通过
  const rDefSteel = st.calcSteel(st.defaultSteelParams("GB50017-2017"));
  assert.equal(rDefSteel.ok, true, `default steel example should pass (etaMax=${rDefSteel.etaMax})`);
  const phi100b = st.calcPhi(100, 235, "b");
  assert.ok(Math.abs(phi100b - 0.555) < 0.004, `GB50017 b-curve phi(100, Q235) expected ~0.555, got ${phi100b}`);
  const phi50a = st.calcPhi(50, 235, "a");
  assert.ok(phi50a > 0.89 && phi50a < 0.93, `GB50017 a-curve phi(50, Q235) expected ~0.910, got ${phi50a}`);

  // 7.2 六类截面几何与抗扭特性遍历检查
  const secCases = [
    { secType: "H",       H: 400, B: 200, tw: 8,  tf: 13, N: 120, Mx: 160, My: 12, Vy: 95, Vx: 10, T: 4, l0x: 6.0, l0y: 3.0 },
    { secType: "channel", H: 250, B: 78,  tw: 7,  tf: 12, N: 50,  Mx: 45,  My: 5,  Vy: 40, Vx: 4,  T: 1.5, l0x: 4.5, l0y: 2.2 },
    { secType: "box",     H: 300, B: 150, tw: 8,  tf: 8,  N: 200, Mx: 120, My: 25, Vy: 80, Vx: 20, T: 18, l0x: 6.0, l0y: 4.0 },
    { secType: "pipe",    D: 219, t: 8,                   N: 180, Mx: 65,  My: 15, Vy: 50, Vx: 10, T: 15, l0x: 5.5, l0y: 5.5 },
    { secType: "c_cold",  H: 200, B: 70,  c: 20,  t: 2.5, N: 15,  Mx: 12,  My: 1.2, Vy: 15, Vx: 1, T: 0.3, l0x: 4.0, l0y: 1.5, code: "GB50018-2002" },
    { secType: "z_cold",  H: 200, B: 70,  c: 20,  t: 2.5, N: 15,  Mx: 12,  My: 1.2, Vy: 15, Vx: 1, T: 0.3, l0x: 4.0, l0y: 1.5, code: "GB50018-2002" }
  ];
  for (const sc of secCases) {
    const r = st.calcSteel(sc);
    assert.ok(r.sec.A > 0 && r.sec.Ix > 0 && r.sec.Iy > 0 && r.sec.Wx > 0 && r.sec.It > 0, `section ${sc.secType} props positive`);
    assert.ok(r.sec.ix > 0 && r.sec.iy > 0, `section ${sc.secType} radii positive`);
    if (sc.secType === "channel" || sc.secType === "c_cold") {
      assert.ok(r.sec.x0 > 0 && r.sec.Iw > 0, `${sc.secType} shear center & Iw > 0`);
      assert.ok(r.slender.lamYZ >= r.slender.lamY, `${sc.secType} flexural-torsional lamYZ >= lamY`);
    }
    if (sc.secType === "z_cold") {
      assert.ok(Math.abs(r.sec.thetaDeg) > 10 && r.sec.iv > 0 && r.sec.Iw > 0, `z_cold principal axis tilt & Iw`);
    }
    if (sc.secType === "box" || sc.secType === "pipe") {
      assert.equal(r.sec.open, false);
      assert.equal(r.strength.sigW, 0, `${sc.secType} closed section has zero warping normal stress`);
      assert.equal(r.stability.phiB, 1.0, `${sc.secType} closed section immune to LTB (phiB=1)`);
    }
    assertCleanOutput("steel", r);
    const txt = tb.renderCalcText("steel", r, "detail");
    assert.ok(txt.includes("钢梁/钢构件详细计算书") && !/NaN|Infinity|undefined/.test(txt));
  }

  // 7.3 三大规范核心差异验证
  // (a) GB 50018-2002 冷弯规范：Q235 强度设计值 f=205 MPa（对比 GB 50017 为 215 MPa），且对薄壁 C 型钢启用有效宽度法 Ae < A
  const rCold18 = st.calcSteel({ code: "GB50018-2002", secType: "c_cold", grade: "Q235", H: 250, B: 75, c: 20, t: 2.0, N: 40, Mx: 15, l0x: 4.0, l0y: 1.5 });
  const rStd17  = st.calcSteel({ code: "GB50017-2017", secType: "c_cold", grade: "Q235", H: 250, B: 75, c: 20, t: 2.0, N: 40, Mx: 15, l0x: 4.0, l0y: 1.5 });
  assert.equal(rCold18.mat.f, 205, "GB50018 Q235 f=205 MPa");
  assert.equal(rStd17.mat.f, 215, "GB50017 Q235 f=215 MPa");
  assert.ok(rCold18.local.Ae < rCold18.sec.A, `GB50018 slender C250x2.0 should reduce Ae (${rCold18.local.Ae} < ${rCold18.sec.A})`);

  // (b) GB 51022-2015 门刚规范：高柔腹板 H600×220×6×12 (hw/tw=96) 考虑屈曲后有效高度 he 及抗剪折减 chiV
  const rPortal = st.calcSteel({ code: "GB51022-2015", secType: "H", grade: "Q355", H: 600, B: 220, tw: 6, tf: 12, N: 80, Mx: 260, Vy: 160, l0x: 9.0, l0y: 3.0 });
  assert.ok(rPortal.local.postBucklingUsed, "GB51022 portal frame H600x6 uses web post-buckling");
  assert.ok(rPortal.local.localOk, "GB51022 allows hw/tw=96 <= 250*epsK");
  assert.ok(rPortal.strength.fvEff <= rPortal.mat.fv, "GB51022 web shear buckling check applied");
  assertCleanOutput("steel", rPortal);

  // 7.4 扭转对比：同尺寸闭口箱形 vs 开口H形承受相同扭矩 T=15 kN·m
  const rOpenT   = st.calcSteel({ secType: "H",   H: 300, B: 150, tw: 8, tf: 10, N: 0, Mx: 80, Vy: 40, T: 15, l0x: 5.0, l0y: 3.0 });
  const rClosedT = st.calcSteel({ secType: "box", H: 300, B: 150, tw: 8, tf: 10, N: 0, Mx: 80, Vy: 40, T: 15, l0x: 5.0, l0y: 3.0 });
  assert.ok(rOpenT.strength.sigW > 20, `open H-section under T=15 should develop warping stress sigW=${rOpenT.strength.sigW}`);
  assert.ok(rOpenT.strength.tauT > rClosedT.strength.tauT * 3, `open torsion tauT (${rOpenT.strength.tauT}) >> closed box tauT (${rClosedT.strength.tauT})`);

  // 7.5 面外计算长度 l0y 增大导致侧扭稳定 φb 降低、面外稳定应力比增大、长细比超限
  const rShortL0y = st.calcSteel({ secType: "H", H: 400, B: 200, tw: 8, tf: 13, N: 150, Mx: 220, l0x: 6.0, l0y: 2.0, lamLim: 150 });
  const rLongL0y  = st.calcSteel({ secType: "H", H: 400, B: 200, tw: 8, tf: 13, N: 150, Mx: 220, l0x: 6.0, l0y: 8.5, lamLim: 150 });
  assert.ok(rLongL0y.stability.phiB < rShortL0y.stability.phiB, "larger l0y lowers phiB");
  assert.ok(rLongL0y.stability.etaOut > rShortL0y.stability.etaOut, "larger l0y raises out-of-plane stability ratio");
  assert.equal(rLongL0y.slender.ok, false, "l0y=8.5m for HN400x200 exceeds lamLim=150");

  // 7.6 纯拉构件与零内力边界不产生 NaN/Infinity
  const rTens = st.calcSteel({ secType: "H", N: -300, Mx: 120, My: 0, Vy: 40, T: 0, l0x: 6.0, l0y: 3.0 });
  assert.ok(rTens.ok && isFinite(rTens.stability.etaIn) && isFinite(rTens.stability.etaOut));
  assertCleanOutput("steel", rTens);
  const rZero = st.calcSteel({ secType: "pipe", D: 219, t: 8, N: 0, Mx: 0, My: 0, Vy: 0, Vx: 0, T: 0, l0x: 4.0, l0y: 4.0 });
  assert.equal(rZero.ok, true);
  assertCleanOutput("steel", rZero);
}

// 8. 双向偏压柱 PMM 承载力包络面、双向弯剪耦合与自动/手动四边配筋验证
{
  const pmmMod = require(path.join(root, "column_pmm.js"));
  assert.ok(pmmMod && typeof pmmMod.analyzeColumnPMM === "function", "column_pmm exports analyzeColumnPMM");

  // 8.1 默认双向偏压柱示例：全部通过且荷载点位于三维 PMM 包络面内部
  const rColDef = tb.calcColumn(tb.defaultColParams("GB50010-2010"));
  assert.equal(rColDef.ok, true, `default biaxial column should pass (etaPMM=${rColDef.pmm.etaPMM})`);
  assert.equal(rColDef.pmm.ok, true);
  assert.ok(rColDef.rebar.cage.maxSpOk, "default auto-generated column cage should satisfy spacing <= 300mm");
  assert.ok(rColDef.pmm.nmX.pts.length > 30 && rColDef.pmm.contour.length >= 48, "envelope curves & 360 contour populated");

  // 8.2 包络面物理规律核对：界限破坏点 Mb > 纯弯 Mu0；轴压上限 NuMax > 0；纯拉 NtMax < 0
  assert.ok(rColDef.pmm.nmX.balanced.M > rColDef.pmm.nmX.Mu0, "balanced moment Mb must exceed pure-bending Mu0");
  assert.ok(rColDef.pmm.NuMax > 3000 && rColDef.pmm.NtMax < -500);
  // 360° Mx-My 包络面对称性核对
  const ct = rColDef.pmm.contour;
  assert.ok(Math.abs(ct[0].Mx - rColDef.pmm.MuxAtNd) < 0.2);
  assert.ok(Math.abs(ct[12].My - rColDef.pmm.MuyAtNd) < 0.2);
  assert.ok(Math.abs(ct[24].Mx + rColDef.pmm.MuxAtNd) < 0.2);

  // 8.3 荷载点位于包络面内 vs 包络面外 vs 轴力超上限 vs 偏心受拉
  const baseManual = { autoBar: false, b: 500, h: 550, conc: "C35", rebar: "HRB400", cornerDia: 20, sideDia: 18, nx: 4, ny: 3 };
  const rIn  = tb.calcColumn({ ...baseManual, Nd: 1500, Mxd: 190, Myd: 85,  Vyd: 80, Vxd: 40 });
  const rOut = tb.calcColumn({ ...baseManual, Nd: 1500, Mxd: 460, Myd: 260, Vyd: 80, Vxd: 40 });
  const rCap = tb.calcColumn({ ...baseManual, Nd: 7200, Mxd: 100, Myd: 50,  Vyd: 80, Vxd: 40 });
  const rTen = tb.calcColumn({ ...baseManual, Nd: -350, Mxd: 90,  Myd: 35,  Vyd: 40, Vxd: 20 });
  assert.equal(rIn.pmm.ok, true, `moderate load should be inside envelope (eta=${rIn.pmm.etaPMM})`);
  assert.equal(rOut.pmm.ok, false, `heavy biaxial load should lie outside envelope (eta=${rOut.pmm.etaPMM})`);
  assert.ok(rOut.pmm.etaPMM > 1.2);
  assert.equal(rCap.pmm.axialOutOfRange, true, "Nd=7200 exceeds NuMax");
  assert.equal(rCap.pmm.ok, false);
  assert.ok(isFinite(rTen.pmm.etaPMM) && rTen.pmm.etaPMM > 0, "tension-bending finite");
  assertCleanOutput("column", rTen);

  // 8.4 手动调大角筋/边筋直径与根数 => 包络面外扩、利用比显著下降
  const rBeefed = tb.calcColumn({ ...baseManual, cornerDia: 28, sideDia: 22, nx: 5, ny: 4, Nd: 1500, Mxd: 460, Myd: 260, Vyd: 80, Vxd: 40 });
  assert.ok(rBeefed.pmm.MuxAtNd > rOut.pmm.MuxAtNd * 1.35, "larger manual bars expand Mux envelope");
  assert.ok(rBeefed.pmm.MuyAtNd > rOut.pmm.MuyAtNd * 1.35, "larger manual bars expand Muy envelope");
  assert.ok(rBeefed.pmm.etaPMM < rOut.pmm.etaPMM, "manual reinforcement upgrade lowers etaPMM");

  // 8.5 双向受剪椭圆耦合验算：加入 Vx 后受剪利用比严格增大
  const rUniV = tb.calcColumn({ ...baseManual, Nd: 1200, Mxd: 180, Myd: 90, Vyd: 260, Vxd: 0 });
  const rBiV  = tb.calcColumn({ ...baseManual, Nd: 1200, Mxd: 180, Myd: 90, Vyd: 260, Vxd: 220 });
  assert.ok(rBiV.shear.etaShearSec > rUniV.shear.etaShearSec, "biaxial shear raises section limit ratio");
  assert.ok(rBiV.shear.etaBiShear > rUniV.shear.etaBiShear || rBiV.shear.stirrup.d >= rUniV.shear.stirrup.d);

  // 8.6 三种柱左视图（N-M包络 / Mx-My切片 / 立面）与双联包络计算书 + 纯文本复制无SVG残渣
  for (const lv of ["pm", "mxmy", "elev"]) {
    const svg = tb.renderSchematicSVG("column", rColDef, false, "both", lv);
    assert.ok(svg.includes("<svg") && !/NaN|Infinity|undefined/.test(svg), `col SVG view=${lv} clean`);
  }
  const htmlDetail = tb.renderCalcHtml("column", rColDef, "detail", true);
  assert.ok(htmlDetail.includes("tbx-pmm-grid") && htmlDetail.includes("压力-弯矩承载力包络图") && htmlDetail.includes("双向弯矩包络面"));
  const txtCol = tb.renderCalcText("column", rColDef, "detail");
  assert.ok(!txtCol.includes("<svg") && txtCol.includes("三维承载力包络图") && !/NaN|Infinity|undefined/.test(txtCol));
}

// 9. 四大模块「审核级详细计算书」逐项公式与参数代入完整性检验
{
  const st = require(path.join(root, "steel_toolbox.js"));
  const beamAudit = tb.renderCalcHtml("beam", tb.calcBeam(tb.defaultBeamParams("GB50010-2010")), "detail");
  const slabAudit = tb.renderCalcHtml("slab", tb.calcSlab(tb.defaultSlabParams("GB50010-2010")), "detail");
  const colAudit  = tb.renderCalcHtml("column", tb.calcColumn(tb.defaultColParams("GB50010-2010")), "detail", true);
  const steelAudit = tb.renderCalcHtml("steel", st.calcSteel(st.defaultSteelParams("GB50017-2017")), "detail");
  const steelPortalAudit = tb.renderCalcHtml("steel", st.calcSteel({ code: "GB51022-2015", secType: "H", grade: "Q355", H: 600, B: 220, tw: 6, tf: 12, N: 80, Mx: 260, Vy: 160, l0x: 9, l0y: 3 }), "detail");
  const steelColdAudit = tb.renderCalcHtml("steel", st.calcSteel({ code: "GB50018-2002", secType: "c_cold", grade: "Q235", H: 250, B: 75, c: 20, t: 2.0, N: 40, Mx: 15, T: 0.4, l0x: 4.0, l0y: 1.5 }), "detail");
  const beamTAudit = tb.renderCalcHtml("beam", tb.calcBeam({ useT: true, bf: 900, hf: 120, inputMode: "force", Md: 480, Mk: 360, Mq: 280, Vd: 180, b: 250, h: 550 }), "detail");

  for (const [name, html] of [
    ["beam", beamAudit], ["beamT", beamTAudit], ["slab", slabAudit],
    ["column", colAudit], ["steel", steelAudit], ["steelPortal", steelPortalAudit], ["steelCold", steelColdAudit]
  ]) {
    assert.ok(html.includes("tbx-audit-meta"), `${name} detail includes audit header`);
    assert.ok(html.includes("tbx-eq-step") && html.includes("tbx-clause"), `${name} detail includes formula steps & clauses`);
    assert.ok(html.includes("tbx-sign-bar"), `${name} detail includes sign-off bar`);
    assert.ok(!/NaN|Infinity|undefined/.test(html), `${name} detail free of NaN/Infinity/undefined`);
  }
  assert.ok(beamAudit.includes("ξb = β₁ / [1 + fy / (Es·εcu)]") && beamAudit.includes("Bs = Es·As·h₀² / D"));
  assert.ok(beamTAudit.includes("Mf = α₁·fc·bf'·hf'·(h₀ - hf'/2)"));
  assert.ok(slabAudit.includes("mx = mx0 + ν·my0") && slabAudit.includes("Vc = 0.7·βh·ft·b·h₀x"));
  assert.ok(colAudit.includes("ηns,x = 1 +") && colAudit.includes("ηV,xy = √[(Vy/Vuy)² + (Vx/Vux)²]"));
  assert.ok(steelAudit.includes("T = α₂ + α₃·λn + λn²") && steelAudit.includes("σeq = √(σj² + 3·τmax²)") && steelAudit.includes("η内 = N/(φx·Ae·f)"));
  assert.ok(steelColdAudit.includes("λyz = √{0.5·") && steelColdAudit.includes("λp = (b/t)/(28.4·εk·√kσ)"));
  assert.ok(steelPortalAudit.includes("χv ="));
}

// 10. 检查 index.html 集成点与内嵌脚本语法
{
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(html.includes('href="toolbox.css"'), "index.html should link toolbox.css");
  assert.ok(html.includes('src="steel_toolbox.js"'), "index.html should load steel_toolbox.js");
  assert.ok(html.includes('src="column_pmm.js"'), "index.html should load column_pmm.js");
  assert.ok(html.includes('src="toolbox.js"'), "index.html should load toolbox.js");
  assert.ok(html.includes('id="btn-design-toolbox"'), "index.html should include toolbox button");
  assert.ok(html.includes('id="toolboxView"'), "index.html should include toolboxView container");
  // 提取主 <script> 块用 Function 验证无语法错误
  const m = html.match(/<script>\s*\(function \(\) \{[\s\S]*?\}\)\(\);\s*<\/script>/);
  assert.ok(m, "main inline script found");
  const code = m[0].replace(/^<script>/, "").replace(/<\/script>$/, "");
  new Function(code);
}

// 11. 梁双筋截面精确承载力反算 + 抗震等级对应最大配筋率与 2.5% 双控专项验证
{
  const baseCfg = {
    inputMode: "force", b: 400, h: 900, c: 20, conc: "C30", rebar: "HRB400",
    Md: 1970.48, Mk: 1400, Mq: 1000, Vd: 1060.4, minDia: 14, maxDia: 28, isEndZone: true
  };
  const rNone = tb.calcBeam({ ...baseCfg, seismic: "none" });
  assert.equal(rNone.flex.isDouble, true);
  assert.equal(rNone.rebar.capOk, true, "Toolbox doubly-reinforced beam must satisfy MuProv >= MdCtrl");
  assert.ok(rNone.rebar.MuProv >= rNone.forces.MdCtrl && rNone.rebar.etaM <= 1.0 + 1e-6);
  assert.equal(rNone.detailing.xiLimOk, true);
  assert.equal(rNone.detailing.rhoMax25Ok, false, "rhoEff > 2.5% must fail 2.5% check");
  assert.equal(rNone.checks[0].ok, true, "Moment capacity check must pass even when max rebar ratio fails");
  assert.equal(rNone.checks[2].ok, false, "Detailing check must fail when rhoEff > 2.5%");
  assertCleanOutput("beam", rNone);

  const rG3 = tb.calcBeam({ ...baseCfg, seismic: "g3" });
  assert.equal(rG3.xiLim, 0.35);
  assert.equal(rG3.rebar.capOk, true);
  assert.equal(rG3.detailing.xiLimOk, true);
  assert.equal(rG3.detailing.rhoMax25Ok, true);
  assert.ok(rG3.rebar.botTopRatio >= 0.30 - 1e-6 && rG3.detailing.botTopOk);
  assertCleanOutput("beam", rG3);

  const rG1 = tb.calcBeam({ ...baseCfg, seismic: "g1" });
  assert.equal(rG1.xiLim, 0.25);
  assert.equal(rG1.rebar.capOk, true);
  assert.equal(rG1.detailing.xiLimOk, true);
  assert.equal(rG1.detailing.rhoMax25Ok, true);
  assert.ok(rG1.rebar.botTopRatio >= 0.50 - 1e-6 && rG1.detailing.botTopOk);
  assertCleanOutput("beam", rG1);

  // 手动配筋不足以控制受压区高度时必须报受压区超限
  const rG1ManualBad = tb.calcBeam({
    ...baseCfg, seismic: "g1", autoBar: false, barDia: 28, barNum: 12, compDia: 16, compNum: 2
  });
  assert.equal(rG1ManualBad.detailing.xiLimOk, false);
  assert.equal(rG1ManualBad.detailing.botTopOk, false);
  assert.equal(rG1ManualBad.ok, false);
  assertCleanOutput("beam", rG1ManualBad);

  // 对称加大受压筋 16C25/16C25（xRaw = 0 < 2as'）：按 GB 50010 §6.2.10-4 对受压筋取矩 Mu = fy·As·(h0 - as')
  const rSymTb = tb.calcBeam({
    ...baseCfg, Md: 1979.17, Vd: 1207.3, seismic: "g3", autoBar: false, barDia: 25, barNum: 16, compDia: 25, compNum: 16
  });
  assert.equal(rSymTb.rebar.compBar.n, 16, "Manual compNum=16 must not be clamped to 12");
  assert.equal(rSymTb.rebar.shallowCompMode, true);
  assert.equal(rSymTb.rebar.xReal, 0);
  assert.equal(rSymTb.rebar.capOk, true);
  assert.ok(rSymTb.rebar.MuProv > 2000, `Toolbox symmetrical 16C25/16C25 MuProv should exceed 2000 kN·m, got ${rSymTb.rebar.MuProv}`);
  assertCleanOutput("beam", rSymTb);

  // 超 3 排上限排布必须外排多内排少（r0 >= r1 >= r2）
  const layOver = tb.layoutMultiRowBars(16, 25, 400, 20, 12, { isTop: true, maxRows: 3 });
  assert.deepEqual(layOver.rowCounts, [6, 5, 5], "Toolbox over-3-row bars must fill outer rows first [6,5,5]");
  assert.ok(layOver.clear < layOver.snMin && !layOver.layoutOk);

  const detHtml = tb.renderCalcHtml("beam", rG1, "detail");
  const simHtml = tb.renderCalcHtml("beam", rG1, "simple");
  const symTbHtml = tb.renderCalcHtml("beam", rSymTb, "detail");
  assert.ok(detHtml.includes("ρmax,抗震") && detHtml.includes("2.500%") && detHtml.includes("一级抗震"));
  assert.ok(simHtml.includes("ρmax,抗震") && simHtml.includes("2.50%") && simHtml.includes("一级抗震"));
  assert.ok(symTbHtml.includes("GB 50010 §6.2.10-4"), "Toolbox detail calcbook must cite GB 50010 §6.2.10-4 when x < 2as'");
}

// 9. 新增五大工具箱模块验证（独立基础+沉降、檩条、墙梁、吊车梁、板式楼梯）与工具条拖动接线
{
  const ft = require(path.join(root, "footing_toolbox.js"));
  const pk = require(path.join(root, "pkpm_steel_toolbox.js"));
  const st = require(path.join(root, "stair_toolbox.js"));

  // 9.1 独立基础 + GB 50007 附录K角点应力系数与表5.3.5经验系数校验
  assert.ok(Math.abs(ft.boussinesqCornerAlpha(1, 1, 0) - 0.25) < 1e-4, "α(1,1,0) must be 0.25");
  assert.ok(Math.abs(ft.boussinesqCornerAlpha(1, 1, 1) - 0.1752) < 5e-4, "GB50007 K.0.1-1 α(1,1,1)≈0.1752");
  assert.ok(Math.abs(ft.boussinesqCornerAlpha(1, 1, 2) - 0.0840) < 5e-4, "GB50007 K.0.1-1 α(1,1,2)≈0.0840");
  assert.equal(ft.lookupPsiS(4.0, 150, 150), 1.3);
  assert.equal(ft.lookupPsiS(4.0, 112.5, 150), 1.0);
  const rFnd = tb.calcFooting({});
  assert.equal(rFnd.ok, true, "default isolated footing should pass");
  assert.ok(rFnd.settlement.enabled && rFnd.settlement.sFinal > 0 && rFnd.settlement.sFinal < rFnd.settlement.sAllow);
  assertCleanOutput("footing", rFnd);
  const rFndSloped = tb.calcFooting({ footingType: "sloped", soilInputMode: "bottomDepth", znMode: "simple" });
  assertCleanOutput("footing", rFndSloped);

  // 9.2 檩条（5类截面 × 简支/连续 + 多跨不等跨矩阵位移法精确校验 + 逐支座左右搭接）
  const s2p = pk.solveMultiSpanPurlin([6, 6], [0], [0], 0, 0, 10, 1.0);
  assert.ok(Math.abs(s2p.maxMSingle - 45.0) < 0.25, `2-span equal purlin max M expected ~45, got ${s2p.maxMSingle}`);
  const s3p = pk.solveMultiSpanPurlin([6, 6, 6], [0, 0], [0, 0], 0, 0, 10, 1.0);
  assert.ok(Math.abs(s3p.maxMSingle - 36.0) < 0.25, `3-span equal purlin max M expected ~36, got ${s3p.maxMSingle}`);

  const rPurDef = tb.calcPurlin({});
  assert.equal(rPurDef.ok, true, "default continuous Z purlin should pass");
  assert.equal(rPurDef.geom.nSpan, 3);
  for (const secType of ["c_cold", "z_cold", "double_c", "H", "channel"]) {
    for (const supportType of ["simply", "continuous"]) {
      const rp = tb.calcPurlin({ secType, supportType });
      assertCleanOutput("purlin", rp);
    }
  }
  const rPurUnequal = tb.calcPurlin({
    supportType: "continuous", nSpan: 4, spanLengths: [5.5, 6.5, 7.0, 5.5],
    lapLefts: [0.55, 0.75, 0.80], lapRights: [0.65, 0.85, 0.60],
    cantL: 0.6, cantR: 0.5, dk: 0.4, Pk: 1.0, lipAngle: 45, coldFormedEffect: true, secType: "z_cold"
  });
  assert.equal(rPurUnequal.geom.spanLengths.length, 4);
  assert.equal(rPurUnequal.geom.lapLefts.length, 3);
  assert.ok(rPurUnequal.geom.totalL > 25, "totalL must include cantilevers");
  assertCleanOutput("purlin", rPurUnequal);
  // 校验简洁版足够精炼、详细版含完整 8 章可手工复核推导与规范条文
  const pSimHtml = tb.renderCalcHtml("purlin", rPurUnequal, "simple");
  const pDetHtml = tb.renderCalcHtml("purlin", rPurUnequal, "detail");
  assert.ok(pSimHtml.includes("全部验算项目汇总") && pSimHtml.includes("tbx-meter"), "simple purlin report must include summary table with utilization meters");
  assert.ok(pSimHtml.length < pDetHtml.length * 0.55, `simple report (${pSimHtml.length}) should be significantly shorter than detail (${pDetHtml.length})`);
  for (const marker of ["一、设计依据、材料强度与截面毛/有效特性", "二、几何布置、坡度分解与荷载组合计算", "三、内力分析明细", "四、截面强度与腹板抗剪验算", "五、整体稳定验算", "六、构造要求与搭接连续性核查", "七、正常使用极限状态 — 挠度验算", "八、全部验算结论汇总", "Wex,net", "λp,f", "GB 50009-2012", "tbx-sign-bar", "支座2"]) {
    assert.ok(pDetHtml.includes(marker), `detail purlin report missing required section/token: ${marker}`);
  }
  assert.equal(rPurUnequal.checks.length, 10, "continuous purlin should report all 10 verification items");
  assert.ok(pk.windMuZ("A", 10) > pk.windMuZ("B", 10) && pk.windMuZ("B", 10) > pk.windMuZ("C", 10));

  // 9.3 墙梁（4类截面 × 简支/连续）
  const rGirtDef = tb.calcGirt({});
  assert.equal(rGirtDef.ok, true, "default girt C200x70x20x2.5 should pass");
  const rGirtFive = tb.calcGirt({ supportType: "continuous", nSpan: 5, spanLengths: [5, 6, 7, 6, 5], lapLefts: [0.4, 0.5, 0.5, 0.4], lapRights: [0.45, 0.55, 0.55, 0.45] });
  assert.equal(rGirtFive.geom.nSpan, 5, "girt should solve the requested five-span layout");
  assert.deepEqual(rGirtFive.geom.spanLengths, [5, 6, 7, 6, 5], "girt should retain actual unequal span lengths");
  assert.equal(rGirtFive.forces.solPos.supStats.length, 6, "five spans should render and analyze six column supports");
  assert.equal(rGirtFive.geom.lapRights[2], 0.55, "girt should retain independent lap dimensions at every support");
  const rGirtNoWall = tb.calcGirt({ wallWeightSupported: false });
  assert.ok(rGirtDef.loads.gLineK > rGirtNoWall.loads.gLineK, "wall-weight support toggle should remove wall dead load while retaining girt self-weight");
  const rGirtDoubleWall = tb.calcGirt({ wallSide: "double" });
  assert.ok(rGirtDoubleWall.loads.gLineK > rGirtDef.loads.gLineK, "two-sided wall cladding should double the supported wall dead load");
  const rGirtEdgeWind = tb.calcGirt({ supportType: "continuous", musPosEdge: 1.2, musPosInner: 0.7, musNegEdge: -0.8, musNegInner: -1.3 });
  assert.equal(rGirtEdgeWind.loads.musPos, 1.2, "edge-span positive wind coefficient should control when larger");
  assert.equal(rGirtEdgeWind.loads.musNeg, -1.3, "interior-span suction coefficient should control when more adverse");
  assert.notEqual(rGirtEdgeWind.forces.solPos.spanStats[0].mPos, rGirtEdgeWind.forces.solPos.spanStats[1].mPos, "edge and interior wind coefficients should produce different span-by-span response");
  assert.ok(rGirtEdgeWind.advices.some(x => x.includes("弯扭双力矩")), "single-sided continuous wall weight should report the PKPM torsional bimoment limitation");
  const rGirtTieOuter = tb.calcGirt({ tieAction: "outer", nTie: 1, outerRestrained: false });
  const rGirtTieNone = tb.calcGirt({ tieAction: "outer", nTie: 0, outerRestrained: false });
  assert.ok(rGirtTieOuter.stability.phiBOut > rGirtTieNone.stability.phiBOut, "outer-flange tie restraint should affect its stability calculation");
  const rGirtFiveSvg = pk.renderGirtSVG(rGirtFive, { bg: "#fff", text: "#111", dim: "#555", accent: "#00f", concFill: "#999", concStroke: "#777", load: "#f80", rebarMain: "#f00", ok: "#0a0" }, "both");
  assert.ok(rGirtFiveSvg.includes("支座6") && rGirtFiveSvg.includes("0.50+0.55m"), "continuous girt elevation should depict all supports and each actual lap");
  const rGirtRedistFull = tb.calcGirt({ supportType: "continuous", nSpan: 5, spanLengths: [5, 6, 7, 6, 5], lapLefts: [0.4, 0.5, 0.5, 0.4], lapRights: [0.45, 0.55, 0.55, 0.45], momentRedist: 1 });
  assert.ok(rGirtFive.forces.MxPos > rGirtRedistFull.forces.MxPos, "released support moment should be redistributed into adjacent span positive moments");
  assert.ok(rGirtFive.forces.MxSupPos < rGirtRedistFull.forces.MxSupPos, "support moment adjustment should be reflected in support design moments");
  assert.ok(!/NaN|Infinity|undefined/.test(rGirtFiveSvg), "five-span girt SVG should have valid values");
  for (const secType of ["c_cold", "z_cold", "H", "channel"]) {
    for (const supportType of ["simply", "continuous"]) {
      const rg = tb.calcGirt({ secType, supportType });
      assertCleanOutput("girt", rg);
    }
  }

  // 9.4 吊车梁（4级工作制 × 3种制动结构 + 1台/2台影响线解析精度校验）
  const ev1 = pk.solveCraneEnvelope(6.0, 1, 3.4, 1.1);
  assert.ok(Math.abs(ev1.mUnit - 1.5408333333) < 1e-6, `1-crane L=6 Bw=3.4 exact mUnit expected 1.540833, got ${ev1.mUnit}`);
  assert.ok(Math.abs(ev1.mWheels.reduce((s, w) => s + w.etaM, 0) - ev1.mUnit) < 1e-9, "sum of wheel ηM must equal mUnit");
  assert.ok(Math.abs(ev1.vWheels.reduce((s, w) => s + w.etaV, 0) - ev1.vUnit) < 1e-9, "sum of wheel ηV must equal vUnit");
  const ev2 = pk.solveCraneEnvelope(9.0, 2, 3.4, 1.1); // offsets=[0, 3.4, 4.5, 7.9] -> 3 wheels [0,3.4,4.5] govern!
  assert.ok(ev2.R === 3 && Math.abs(ev2.mUnit - 4.54898148) < 1e-6, `2-crane L=9 K=3.4 Bd=1.1 expected 3 active wheels mUnit=4.54898148, got R=${ev2.R}, mUnit=${ev2.mUnit}`);
  assert.ok(Math.abs(ev2.mWheels.reduce((s, w) => s + w.etaM, 0) - ev2.mUnit) < 1e-9, "2-crane sum of wheel ηM must equal mUnit");
  const ev2s6 = pk.solveCraneEnvelope(6.0, 2, 3.4, 1.1); // middle support: 1# on left [-3.4,0], 2# on right [1.1,4.5] -> ΣηR=2.5
  assert.ok(Math.abs(ev2s6.rUnit - 2.5) < 1e-6, `2-crane L=6 middle support rUnit expected 2.5, got ${ev2s6.rUnit}`);
  assert.ok(ev2s6.rWheels.some(w => w.crane === 1 && w.x < 0) && ev2s6.rWheels.some(w => w.crane === 2 && w.x > 0), "2-crane support influence line must place 1# and 2# on opposite sides of support");

  const rCraneDef = tb.calcCrane({});
  assert.equal(rCraneDef.ok, true, "default A4_A5 crane beam should pass");
  assert.equal(tb.calcCrane({ duty: "A6_A7", brakeType: "none" }).ok, false, "heavy duty without brake structure should fail lateral check");
  for (const duty of ["A1_A3", "A4_A5", "A6_A7", "A8"]) {
    const rc = tb.calcCrane({ duty, brakeType: "plate" });
    assertCleanOutput("crane", rc);
  }
  const rc2 = tb.calcCrane({ nCranes: 2, L: 9.0, Bw: 3.4, Bd: 1.1, hw: 1050, bt: 340, bb: 280 });
  assert.ok(rc2.forces.MmaxD > rCraneDef.forces.MmaxD);
  assert.ok(rc2.forces.MyD > rCraneDef.forces.MyD, "2 cranes should increase lateral braking moment MyD");
  assertCleanOutput("crane", rc2);
  const rc2Svg = tb.renderSchematicSVG("crane", rc2, false, "both");
  assert.ok(rc2Svg.includes("ηM") && rc2Svg.includes("ηR") && rc2Svg.includes("ΣηM=") && rc2Svg.includes("ΣηR=") && rc2Svg.includes("ΣηV="), "crane SVG must draw ηM and two-span ηR influence lines");
  const rc2Det = tb.renderCalcHtml("crane", rc2, "detail");
  assert.ok(rc2Det.includes("弯矩影响线逐轮核查表") && rc2Det.includes("剪力影响线逐轮核查表") && rc2Det.includes("相邻两跨中间支座反力影响线逐轮核查表") && rc2Det.includes("GB 50009-2012 §6.2.2"), "crane detail must include wheel-by-wheel influence line tables and §6.2.2 note");
  assert.ok(Array.isArray(pk.CRANE_ATLAS_PRESETS) && pk.CRANE_ATLAS_PRESETS.length >= 20, "crane atlas presets should cover 6/7.5/9/12m");
  const opt1 = pk.optimizeCraneSection({ L: 6.0, Q: 16, Pmax: 145, Bw: 3.4, nCranes: 1 });
  assert.ok(opt1.found && opt1.bestRes.ok, "crane optimizer should find compliant section for 6m 16t");
  assert.ok(opt1.optArea <= opt1.currentArea + 1e-6, "optimized crane section should not be heavier than default feasible section");
  const opt2 = pk.optimizeCraneSection({ L: 9.0, Q: 16, Pmax: 145, Bw: 3.4, Bd: 1.1, nCranes: 2, brakeType: "plate" });
  assert.ok(opt2.found && opt2.bestRes.ok, "crane optimizer should find compliant section for 2-crane 9m");

  // 9.5 板式楼梯（AT/BT/CT/DT × 3种支座条件）
  const rStairDef = tb.calcStair({});
  assert.equal(rStairDef.ok, true, "default AT stair h=120 should pass");
  for (const stairType of ["AT", "BT", "CT", "DT"]) {
    for (const supportMode of ["pin_pin", "elastic", "fix_fix"]) {
      const rs = tb.calcStair({ stairType, supportMode });
      assertCleanOutput("stair", rs);
    }
  }
  assert.ok(st.STAIR_TYPES.DT.hasLow && st.STAIR_TYPES.DT.hasHigh);

  // 9.6 index.html 与 toolbox.js 接线检查（脚本引入 + 标签条手拖动功能）
  const idxHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
  for (const f of ["footing_toolbox.js", "pkpm_steel_toolbox.js", "stair_toolbox.js"]) {
    assert.ok(idxHtml.includes(`src="${f}"`), `index.html missing script ${f}`);
  }
  assert.ok(idxHtml.includes('id="host-design-toolbox"'), "index.html missing left-panel toolbox host");
  assert.ok(idxHtml.includes("onRequestPick: startToolboxPick") && idxHtml.includes("buildFootingPayloadForToolbox") && idxHtml.includes("tbx-pick-banner"), "index.html missing interactive pick-to-import flow");
  const tbxJs = fs.readFileSync(path.join(root, "toolbox.js"), "utf8");
  assert.ok(tbxJs.includes("TOOL_GROUPS") && tbxJs.includes("hooks.navHost") && tbxJs.includes("tbx-side-nav"), "toolbox.js missing left-panel grouped nav");
  assert.ok(tbxJs.includes('id="tbx-close" title="返回模型视图">返回</button>'), "toolbox.js sidebar close button must be labeled 返回");
  assert.ok(!tbxJs.includes('tbx-side-btn close" id="tbx-close"'), "toolbox.js 返回 button must use normal button color (no .close red class)");
  assert.ok(tbxJs.includes("isTapered") && tbxJs.includes("hEnd") && tbxJs.includes("taperPos"), "toolbox.js missing tapered steel UI/import support");
  assert.ok(tbxJs.includes("function importPickedInfo(info)") && tbxJs.includes("importPicked: importPickedInfo") && tbxJs.includes('info.kind === "footing"') && tbxJs.includes('info.kind === "slab"'), "toolbox.js missing importPicked support for footing/slab");
  assert.ok(tbxJs.includes("openSvgZoomModal") && tbxJs.includes("tbx-svg-zoom-modal"), "toolbox.js missing SVG click-to-zoom lightbox");
  assert.ok(tbxJs.includes("tbx-pkpm-grid cols3") && tbxJs.includes("data-plapl-idx") && tbxJs.includes("data-pspan-idx"), "toolbox.js missing 3-col PKPM purlin table");
  assert.ok(tbxJs.includes('pkCell("wallMaterial"') && tbxJs.includes('pkCell("tieAction"') && tbxJs.includes('pkCell("wallWeightSupported"'), "wall beam form missing PKPM wall, tie-action, or wall-weight parameters");
  for (const tab of ["footing", "purlin", "girt", "crane", "stair"]) {
    assert.ok(tbxJs.includes(`id: "${tab}"`), `toolbox.js missing tool ${tab} in TOOL_GROUPS`);
  }
  const tbxCss = fs.readFileSync(path.join(root, "toolbox.css"), "utf8");
  assert.ok(tbxCss.includes(".tbx-side-nav") && tbxCss.includes(".tbx-side-item") && tbxCss.includes(".tbx-cur-tool"), "toolbox.css missing sidebar nav styles");
  assert.ok(tbxCss.includes(".tbx-pick-banner") && /flex:\s*1\s+0\s+212px/.test(tbxCss), "toolbox.css missing pick banner or flex-grow diagram card");
  assert.ok(tbxCss.includes("cursor: grab") && tbxCss.includes("cursor: grabbing"), "toolbox.css missing grab/grabbing cursors");
  assert.ok(tbxCss.includes("cursor: zoom-in") && tbxCss.includes(".tbx-zoom-card"), "toolbox.css missing SVG zoom lightbox styles");
  assert.ok(/\.tbx-left\s*\{[^}]*overflow-y:\s*auto/.test(tbxCss), ".tbx-left must scroll vertically so diagram scrolls with params");
  assert.ok(/\.tbx-params-scroll\s*\{[^}]*overflow:\s*visible/.test(tbxCss), ".tbx-params-scroll must use overflow: visible");

  for (const [mtype, res, markers] of [
    ["footing", rFnd, ["GB 50007-2011 §5.2.4", "GB 50007-2011 §8.2.8", "GB 50007-2011 §8.2.11", "表5.3.5", "分层", "tbx-sign-bar"]],
    ["girt", rGirtDef, ["一、材料强度与截面毛/有效特性推导", "二、布置几何、风荷载与竖向自重荷载推导", "三、内力分析明细", "四、截面强度与腹板抗剪验算", "五、整体稳定验算", "六、正常使用极限状态", "七、全部验算结论汇总", "Wex,net", "tbx-sign-bar"]],
    ["crane", rCraneDef, ["一、设计依据与材料强度参数", "二、焊接不等宽H型钢截面与制动结构特性推导", "三、移动轮压影响线包络与内力计算明细", "四、截面强度、局部承压与折算应力验算", "五、整体稳定与腹板局部稳定", "六、疲劳应力幅验算", "七、正常使用极限状态", "八、全部验算结论汇总", "tbx-sign-bar"]],
    ["stair", rStairDef, ["一、材料强度、几何尺寸与折算厚度", "二、非均布三段荷载与组合推导", "三、静力内力分析与支座弯矩分配", "四、正截面受弯配筋计算", "五、斜截面受剪验算", "六、短期/长期刚度与挠度验算", "七、最大裂缝宽度验算", "八、全部验算结论汇总", "tbx-sign-bar"]]
  ]) {
    const sHtml = tb.renderCalcHtml(mtype, res, "simple");
    const dHtml = tb.renderCalcHtml(mtype, res, "detail");
    assert.ok(sHtml.includes("全部验算项目汇总") && sHtml.includes("tbx-meter"), `${mtype} simple report must include summary table with meters`);
    assert.ok(!sHtml.includes("tbx-sign-bar"), `${mtype} simple report should stay concise without sign-off bar`);
    assert.ok(sHtml.length < dHtml.length * 0.65, `${mtype} simple (${sHtml.length}) must be significantly shorter than detail (${dHtml.length})`);
    for (const mk of markers) {
      assert.ok(dHtml.includes(mk), `${mtype} detail report missing marker: ${mk}`);
    }
    assert.ok(!/NaN|Infinity|undefined/.test(sHtml) && !/NaN|Infinity|undefined/.test(dHtml), `${mtype} reports free of NaN/Infinity/undefined`);
    const svg = tb.renderSchematicSVG(mtype, res, false, "both");
    assert.ok(!/font-size="(?:[1-9](?:\.\d+)?)"/.test(svg), `${mtype} SVG should not use tiny <10px fonts`);
  }
}

// 10. 挡土墙工具箱（1层/2层地下室挡墙 + 水池池壁 + 普通悬臂/重力挡墙）与工具面板纵向手拖动验证
{
  const rw = require(path.join(root, "retaining_wall_toolbox.js"));
  assert.ok(rw && typeof rw.calcRetainingWall === "function", "retaining_wall_toolbox exports calcRetainingWall");
  assert.ok(typeof tb.calcRetainingWall === "function", "toolbox exposes calcRetainingWall");

  // 10.1 矩阵位移法精确解析校核
  // (a) 悬臂墙三角形水压力 0→40 kPa, H=4m：M底 = -qH²/6 = -106.667, V底 = qH/2 = 80
  const sCant = rw.solveWallBeam([{ H: 4, t: 350 }], ["free", "fixed"], (z) => 10 * z, [], 31500);
  assert.ok(Math.abs(sCant.maxNegM - 40 * 16 / 6) < 0.05, `cantilever triangular M_base expected ${40*16/6}, got ${sCant.maxNegM}`);
  assert.ok(Math.abs(sCant.maxV - 80.0) < 0.05, `cantilever triangular V_base expected 80, got ${sCant.maxV}`);

  // (b) 顶铰底固均布荷载 q=10, H=4m：M底 = -qH²/8 = -20, M跨 = 9/128 qH² = 11.25, V底 = 5/8 qH = 25
  const sPropU = rw.solveWallBeam([{ H: 4, t: 350 }], ["pin", "fixed"], () => 10, [], 31500);
  assert.ok(Math.abs(sPropU.maxNegM - 20.0) < 0.05, `propped uniform M_base expected 20, got ${sPropU.maxNegM}`);
  assert.ok(Math.abs(sPropU.maxPosM - 11.25) < 0.1, `propped uniform M_pos expected 11.25, got ${sPropU.maxPosM}`);
  assert.ok(Math.abs(sPropU.maxV - 25.0) < 0.05, `propped uniform V_base expected 25, got ${sPropU.maxV}`);

  // (c) 顶铰底固三角形荷载 0→30, H=4m：M底 = -qH²/15 = -32, V底 = 2/5 qH = 48
  const sPropT = rw.solveWallBeam([{ H: 4, t: 350 }], ["pin", "fixed"], (z) => 7.5 * z, [], 31500);
  assert.ok(Math.abs(sPropT.maxNegM - 32.0) < 0.05, `propped triangular M_base expected 32, got ${sPropT.maxNegM}`);
  assert.ok(Math.abs(sPropT.maxV - 48.0) < 0.05, `propped triangular V_base expected 48, got ${sPropT.maxV}`);

  // (d) 土压力系数精确核查
  assert.ok(Math.abs(rw.calcEarthCoeff("K0", 30, 0, 0, true).K - 0.5) < 1e-4, "Jaky K0(30°) = 0.5");
  assert.ok(Math.abs(rw.calcEarthCoeff("rankine", 30, 0, 0, false).K - 1 / 3) < 1e-4, "Rankine Ka(30°) = 1/3");

  // 10.2 地下室挡墙（1层 / 2层 / 水土合算 / 分层土表 / 考虑轴力）
  const rB1 = tb.calcRetainingWall({ wallMode: "basement", nStories: 1 });
  assert.equal(rB1.wallMode, "basement");
  assert.equal(rB1.ok, true, `default 1-story basement wall should pass: ${JSON.stringify(rB1.checks.filter(c => !c.ok))}`);
  assertCleanOutput("retaining", rB1);

  const rB2 = tb.calcRetainingWall({ wallMode: "basement", nStories: 2, H1: 3.8, t1: 350, H2: 3.6, t2: 400, useMultiSoil: true, useAxial: true, Nk: 250 });
  assert.equal(rB2.geom.nStories, 2);
  assert.equal(rB2.solD.supStats.length, 3, "2-story basement wall must have 3 supports");
  assertCleanOutput("retaining", rB2);

  const rBComb = tb.calcRetainingWall({ wallMode: "basement", nStories: 1, waterSoilMode: "combined", earthMode: "Ka" });
  assert.equal(rBComb.earth.waterSoilMode, "combined");
  assertCleanOutput("retaining", rBComb);

  // 10.3 水池池壁（单向板 / 双向板 / GB 50069 αcr=2.1 / 抗浮 / 偏心受拉）
  const rPool1 = tb.calcRetainingWall({ wallMode: "pool", poolCalcType: "cantilever_1d", gammaW_load: 1.27, gammaG: 1.27, topBC: "free", botBC: "fixed", hWaterIn: 3.6, H1: 3.8, t1: 400 });
  assert.equal(rPool1.secIn.crack.alphaCr, 2.1, "GB 50069 pool flexure must use αcr=2.1");
  assertCleanOutput("retaining", rPool1);

  const rPool2 = tb.calcRetainingWall({ wallMode: "pool", poolCalcType: "twoway_plate", poolLen: 6.0, H1: 4.0, t1: 350, poolBuried: true, Ntk: 60, gammaW_load: 1.27, gammaG: 1.27 });
  assert.equal(rPool2.geom.isTwoWay, true);
  assert.ok(rPool2.antiFloat && rPool2.antiFloat.Kuf > 0, "buried pool should report anti-float Kuf");
  assert.ok(rPool2.secHoriz && rPool2.secHoriz.crack.alphaCr === 2.4, "horizontal tension pool wall uses αcr=2.4");
  assertCleanOutput("retaining", rPool2);

  // 水池抗浮挑趾参数 & 不满足自动伸长校验
  const rAfShort = tb.calcRetainingWall({ wallMode: "pool", poolBuried: true, H1: 4.0, t1: 350, poolLen: 8.0, poolWid: 6.0, poolBaseT: 350, dSoil: 0.0, dWater: 0.2, poolToeExt: 0.0, autoPoolToe: false, kufAllow: 1.05 });
  assert.equal(rAfShort.antiFloat.ok, false, "zero toe buried pool with shallow water should fail anti-float");
  assert.equal(rAfShort.antiFloat.autoExtended, false);
  const rAfAuto = tb.calcRetainingWall({ wallMode: "pool", poolBuried: true, H1: 4.0, t1: 350, poolLen: 8.0, poolWid: 6.0, poolBaseT: 350, dSoil: 0.0, dWater: 0.2, poolToeExt: 0.0, autoPoolToe: true, kufAllow: 1.05 });
  assert.equal(rAfAuto.antiFloat.autoExtended, true, "autoPoolToe should extend toe automatically when Kuf < kufAllow");
  assert.ok(rAfAuto.antiFloat.toeUsed > rAfAuto.antiFloat.toeInput, "extended toeUsed must exceed initial toeInput");
  assert.equal(rAfAuto.antiFloat.ok, true, "auto-extended pool toe must satisfy Kuf >= kufAllow");
  assert.ok(Math.abs(rAfAuto.antiFloat.Gtot / rAfAuto.antiFloat.Fbuoy - rAfAuto.antiFloat.Kuf) < 1e-6, "Kuf exact equilibrium");
  assertCleanOutput("retaining", rAfAuto);

  // 10.4 普通挡土墙（悬臂式 / 重力式 + 朗肯 / 库仑）
  const rRetC = tb.calcRetainingWall({ wallMode: "retaining", retType: "cantilever", earthTheory: "rankine" });
  assert.ok(rRetC.secStem && rRetC.secToe && rRetC.secHeel, "cantilever retaining wall must verify stem/toe/heel");
  assertCleanOutput("retaining", rRetC);

  const rRetG = tb.calcRetainingWall({ wallMode: "retaining", retType: "gravity", earthTheory: "coulomb", H_wall: 3.5, bTop: 500, bBot: 1900, deltaDeg: 15, fa: 200 });
  assert.ok(rRetG.gravStress && rRetG.stability.Ks > 0 && rRetG.stability.Kq > 0);
  assertCleanOutput("retaining", rRetG);

  // 10.5 简洁/详细计算书完整性 & SVG 字体>=10px & 左侧工具面板溢出纵向手拖动接线核查
  for (const [tag, res, markers] of [
    ["basement", rB2, ["逐深度侧向土压力", "矩阵位移法", "GB 50010 §7.1.2", "ξb", "αcr", "ρte", "tbx-sign-bar"]],
    ["pool", rPool2, ["GB 50069-2002 表4.3.2", "双向板", "αcr=2.1", "整体抗浮", "tbx-sign-bar"]],
    ["retaining", rRetC, ["主动土压力系数与合力", "抗滑移", "抗倾覆", "基底偏心距", "悬臂式三关键截面", "tbx-sign-bar"]]
  ]) {
    const sHtml = tb.renderCalcHtml("retaining", res, "simple");
    const dHtml = tb.renderCalcHtml("retaining", res, "detail");
    assert.ok(sHtml.includes("全部验算项目汇总") && sHtml.includes("tbx-meter"), `${tag} simple report must include summary table with meters`);
    assert.ok(!sHtml.includes("tbx-sign-bar"), `${tag} simple report should stay concise`);
    assert.ok(sHtml.length < dHtml.length * 0.65, `${tag} simple (${sHtml.length}) should be shorter than detail (${dHtml.length})`);
    for (const mk of markers) {
      assert.ok(dHtml.includes(mk), `${tag} detail report missing marker: ${mk}`);
    }
    const svg = tb.renderSchematicSVG("retaining", res, false, "both");
    assert.ok(!/font-size="(?:[1-9](?:\.\d+)?)"/.test(svg), `${tag} SVG should not use tiny <10px fonts`);
  }

  const idxHtml2 = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(idxHtml2.includes('src="retaining_wall_toolbox.js"'), "index.html missing retaining_wall_toolbox.js");
  const tbxJs2 = fs.readFileSync(path.join(root, "toolbox.js"), "utf8");
  assert.ok(tbxJs2.includes('id: "retaining"') && tbxJs2.includes("initSideNavDragScroll"), "toolbox.js missing retaining tool or side nav drag scroll");
  const tbxCss2 = fs.readFileSync(path.join(root, "toolbox.css"), "utf8");
  assert.ok(tbxCss2.includes(".tbx-side-nav.tbx-nav-overflow") && tbxCss2.includes(".tbx-side-nav.tbx-nav-dragging"), "toolbox.css missing side nav drag scroll styles");
}

// 11. 新增五大工具验证（预埋件+后锚固 / 钢柱脚 / 钢结构节点 / 桩基承台+单桩 / 牛腿）
{
  const ec = require(path.join(root, "embed_corbel_toolbox.js"));
  const sc = require(path.join(root, "steel_conn_toolbox.js"));
  const pc = require(path.join(root, "pile_cap_toolbox.js"));

  // 11.1 预埋件 (GB 50010 §9.7) & 后锚固 (JGJ 145)
  const rEmb = tb.calcEmbedAnchor({ mode: "embed" });
  assert.ok(rEmb.calc.alphaR === 1.0 && rEmb.calc.alphaV <= 0.7 && rEmb.calc.AsReq > 0);
  assertCleanOutput("embed_anchor", rEmb);
  const rEmbC = tb.calcEmbedAnchor({ mode: "embed", Nd: -100, Vd: 60, Md: 8, preventBend: true });
  assert.equal(rEmbC.calc.alphaB, 1.0);
  assertCleanOutput("embed_anchor", rEmbC);
  const rPost = tb.calcEmbedAnchor({ mode: "post", anchorType: "chemical", anchorGrade: "8.8", anchorDia: 20, Nd: 40, Vd: 30, Md: 6, hef: 170, c1: 200, c2: 200 });
  assert.ok(rPost.cap.NRdS > 0 && rPost.cap.NRdC > 0 && rPost.cap.VRdC > 0 && rPost.cap.VRdCp > 0);
  assertCleanOutput("embed_anchor", rPost);

  // 11.1b 后锚固抗震折减与剪撬破坏（JGJ 145 §7.1 / §6.2.4）
  const rPostSeis = tb.calcEmbedAnchor({ mode: "post", isSeismic: true, seismicGrade: "g2", cracked: false, hMem: 200, hef: 170 });
  assert.equal(rPostSeis.geom.isCr, true, "抗震区应强制按开裂混凝土考虑");
  assert.ok(rPostSeis.cap.eqN < 1 && rPostSeis.cap.NRdS < rPost.cap.NRdS, "抗震折减应降低钢材承载力");
  assert.equal(rPostSeis.checks[5].ok, false, "h=200 < 1.5*hef=255 应判不满足");
  assertCleanOutput("embed_anchor", rPostSeis);

  // 11.1c 植筋锚固多算法（GB 50367 §15.2 + JGJ 145）
  const rPlant = tb.calcEmbedAnchor({ mode: "plant", plantAlgo: "full", conc: "C30", rebar: "HRB400", glueGrade: "A", plantDia: 16, nPlant: 4, cEdge: 120, sSpace: 120, hMemPlant: 500 });
  assert.equal(rPlant.mode, "plant");
  assert.equal(rPlant.geom.d0, 20, "d<=25 时 d0=d+4");
  assert.equal(rPlant.geom.sMin, 80, "sMin=5d");
  assert.equal(rPlant.geom.cMin, 80, "cMin=5d");
  assert.equal(rPlant.geom.hMin, Math.max(100, rPlant.calc.ldUsed + 2 * 20), "hMin=ld+2d0");
  // GB 50367 式(15.2.3): ls = 0.2 * αspt * d * fy / fbd
  const expectedLs = 0.2 * rPlant.calc.alphaSpt * 16 * 360 / 3.8;
  assert.ok(Math.abs(rPlant.calc.ls - expectedLs) < 0.2, `ls mismatch: ${rPlant.calc.ls} vs ${expectedLs}`);
  assertCleanOutput("embed_anchor", rPlant);

  // 算法2：不充分利用强度·配筋面积比折减（纯拉工况：计算需 4Φ8，实配 4Φ12 短锚固）
  const rPlantRed = tb.calcEmbedAnchor({ mode: "plant", plantAlgo: "area_red", conc: "C30", rebar: "HRB400", glueGrade: "A", reqDia: 8, reqNum: 4, plantDia: 12, nPlant: 4, Nd: 40, Vd: 0, Md: 0, cEdge: 100, c1Plant: 100, sSpace: 100, hMemPlant: 200 });
  assert.ok(rPlantRed.calc.etaStress < 0.5, `4Φ8->4Φ12 应力利用比应 < 0.5: ${rPlantRed.calc.etaStress}`);
  assert.ok(rPlantRed.calc.ldReq < rPlantRed.calc.ldFullReq, "不充分利用折减后 ldReq 应显著小于满强度锚固深度");
  assert.equal(rPlantRed.ok, true, "200mm 薄构件经粗筋短锚折减后应满足全部验算");
  assertCleanOutput("embed_anchor", rPlantRed);

  // 算法3：按实际拉力浅埋多破坏模式验算（JGJ 145，含拉剪复合）
  const rPlantForce = tb.calcEmbedAnchor({ mode: "plant", plantAlgo: "force_cap", conc: "C30", rebar: "HRB400", glueGrade: "A", plantDia: 16, nPlant: 4, Nd: 50, Vd: 15, Md: 1.5, cEdge: 120, c1Plant: 160, sSpace: 120, hMemPlant: 260 });
  assert.ok(rPlantForce.calc.NRdCTot > 0 && rPlantForce.calc.NRdPTot > 0 && rPlantForce.calc.ldReq < rPlantForce.calc.ldFullReq);
  assertCleanOutput("embed_anchor", rPlantForce);

  // 算法4：穿孔贯通 + 背面机械锚板（解决薄墙厚度不足，含弯拉剪）
  const rPlantThru = tb.calcEmbedAnchor({ mode: "plant", plantAlgo: "through", conc: "C30", rebar: "HRB400", glueGrade: "A", plantDia: 16, nPlant: 4, Nd: 120, Vd: 15, Md: 2, cEdge: 100, c1Plant: 140, sSpace: 100, hMemPlant: 180, backPlateW: 100, backPlateT: 16 });
  assert.equal(rPlantThru.ok, true, "180mm 薄构件采用穿孔贯通+背面锚板应满足验算");
  assert.equal(rPlantThru.geom.backCover, 0);
  assertCleanOutput("embed_anchor", rPlantThru);

  const rPlantSeis = tb.calcEmbedAnchor({ mode: "plant", conc: "C30", rebar: "HRB400", glueGrade: "A", plantDia: 28, isSeismic: true, seismicGrade: "g1" });
  assert.equal(rPlantSeis.geom.d0, 34, "d>25 时 d0=d+6");
  assert.ok(rPlantSeis.calc.ldReq > rPlant.calc.ldReq, "一级抗震大直径植筋锚固深度应显著大于非抗震");
  const rPlantBadGlue = tb.calcEmbedAnchor({ mode: "plant", conc: "C30", glueGrade: "B", plantDia: 25, isSeismic: true, isCantilever: true });
  assert.equal(rPlantBadGlue.checks[3].ok, false, "d>22/悬挑/抗震采用B级胶应判强条不满足");
  assertCleanOutput("embed_anchor", rPlantSeis);
  assertCleanOutput("embed_anchor", rPlantBadGlue);
  // 校验 3 种锚固模式 SVG 均明确绘制了弯矩/剪力与钢筋至混凝土顺/垂剪边缘距离
  assert.ok(tb.renderSchematicSVG("embed_anchor", rPlant, true, "both").includes("c1=120") && tb.renderSchematicSVG("embed_anchor", rPlant, true, "both").includes("c2=120"), "植筋 SVG 应标注顺/垂剪边距 c1/c2");
  assert.ok(tb.renderSchematicSVG("embed_anchor", rPlantThru, true, "both").includes("全厚贯通"), "贯通植筋 SVG 应绘制贯通标注");
  const svgPostCheck = tb.renderSchematicSVG("embed_anchor", rPost, true, "both");
  assert.ok(svgPostCheck.includes("c1=200") && svgPostCheck.includes("c2=200") && svgPostCheck.includes("M=6.0"), "后锚固 SVG 应绘制顺剪 c1、垂剪 c2 与弯矩 M");
  const svgEmbCheck = tb.renderSchematicSVG("embed_anchor", rEmb, true, "both");
  assert.ok(svgEmbCheck.includes("c=100") && svgEmbCheck.includes("c1=140") && svgEmbCheck.includes("M=2.0"), "预埋件 SVG 应绘制垂剪 c、顺剪 c1 与弯矩 M");

  // 11.1d 预埋件/植筋/后锚固弯矩附加拉力、拉剪共同作用与顺剪边距 c1 ≥ 6d 校验
  assert.ok(rEmb.forces.NM_row > 0 && rEmb.checks.length === 5, "预埋件应计算弯矩附加拉力并含 5 项验算");
  const rEmbBadC1 = tb.calcEmbedAnchor({ mode: "embed", barDia: 20, Vd: 40, edgeDist: 80, edgeC1: 90 });
  assert.equal(rEmbBadC1.checks[2].ok, false, "预埋件受剪时顺剪边距 c1=90 < 6d=120 应判不满足");
  const rEmbCompBigM = tb.calcEmbedAnchor({ mode: "embed", Nd: -40, Vd: 20, Md: 25, zDist: 160 });
  assert.equal(rEmbCompBigM.forces.hasTensBar, true, "压弯大弯矩时外排受拉应识别为受拉锚固");
  assert.ok(rEmbCompBigM.geom.laMin > 15 * rEmbCompBigM.geom.d, "压弯大弯矩时锚固长度应按受拉 la 而非 15d");
  const rPlantBigV = tb.calcEmbedAnchor({ mode: "plant", plantAlgo: "force_cap", plantDia: 16, nPlant: 4, Nd: 40, Md: 4, Vd: 50, cEdge: 120, c1Plant: 120, sSpace: 120, hMemPlant: 350 });
  const rPlantZeroV = tb.calcEmbedAnchor({ mode: "plant", plantAlgo: "force_cap", plantDia: 16, nPlant: 4, Nd: 40, Md: 4, Vd: 0, cEdge: 120, c1Plant: 120, sSpace: 120, hMemPlant: 350 });
  assert.ok(rPlantBigV.forces.NM_addP > 0 && rPlantBigV.calc.ldReq >= rPlantZeroV.calc.ldReq, "拉剪共同作用应计入弯矩附加拉力且不减小所需锚固深度");
  assertCleanOutput("embed_anchor", rEmbBadC1);
  assertCleanOutput("embed_anchor", rEmbCompBigM);
  assertCleanOutput("embed_anchor", rPlantBigV);

  // 11.2 钢柱脚（PKPM/YJK：靴梁式刚接 / 平板式刚接 / 平板式铰接 · H型钢 vs 矩形钢管 · 弹性/极限法 · 柱底与抗剪键焊缝）
  const rBaseFix = tb.calcSteelBase({ baseType: "fixed" });
  assert.ok(rBaseFix.calc.pMax > 0 && rBaseFix.geom.laMin >= 200);
  assert.equal(rBaseFix.ok, true, "默认H型钢靴梁式刚接柱脚应全部通过");
  assert.equal(rBaseFix.baseStyle, "boot", "默认刚接柱脚应为靴梁式");
  assert.ok(Math.abs(rBaseFix.alphaE - 206000 / 30000) < 0.01, "C30 换算弹性模量比 αE 应为 Es/Ec=6.87");
  assert.ok(rBaseFix.calc.panels.length >= 3 && rBaseFix.calc.stiff && rBaseFix.calc.boot && rBaseFix.calc.colWeld, "默认靴梁式刚接柱脚应输出区格明细、靴梁/顶板验算与柱底焊缝验算");
  assert.equal(rBaseFix.calc.MbTens, 0, "靴梁式柱脚锚栓拉力由支承顶板承担，底板不再产生悬臂反弯");
  assertCleanOutput("steel_base", rBaseFix);
  const svgBoot = tb.renderSchematicSVG("steel_base", rBaseFix, false, "both");
  assert.ok(svgBoot.includes("靴梁式刚接") && svgBoot.includes("h靴=") && svgBoot.includes("顶板t"), "靴梁式刚接 SVG 应明确绘制靴梁与锚栓支承顶板");

  // 靴梁式柱脚 GB 51022 §10.2.15 强条：V > Vfric 且未设抗剪键必须判不满足（禁止锚栓抗剪）
  const rBaseBootNoKey = tb.calcSteelBase({ baseType: "fixed", baseStyle: "boot", N: 200, M: 120, V: 150, useShearKey: false });
  assert.equal(rBaseBootNoKey.calc.bootAnchorShearForbid, true, "靴梁式柱脚 V>Vfric 无抗剪键应触发禁锚栓抗剪强条");
  assert.equal(rBaseBootNoKey.ok, false);
  // 抗剪键大剪力时应同时验算抗剪键连接角焊缝
  const rBaseBigShear = tb.calcSteelBase({ baseType: "fixed", baseStyle: "boot", N: 200, M: 120, V: 260, useShearKey: true });
  assert.ok(rBaseBigShear.calc.tauKeyWeld > 0, "抗剪键受力时应计算抗剪键与底板连接角焊缝应力");

  // 平板式刚接柱脚（有肋 / 无肋）：锚栓压底板产生真实反弯 + 垫板验算，无靴梁顶板
  const rBasePlateRib = tb.calcSteelBase({ baseType: "fixed", baseStyle: "plate", useStiffener: true });
  assert.equal(rBasePlateRib.useBoot, false);
  assert.ok(rBasePlateRib.calc.MbTens > 0 && rBasePlateRib.calc.washer, "平板式刚接应计算底板受拉反弯与锚栓垫板厚度");
  const svgPlate = tb.renderSchematicSVG("steel_base", rBasePlateRib, false, "both");
  assert.ok(!svgPlate.includes("h靴=") && !svgPlate.includes("顶板t") && svgPlate.includes("垫板t"), "平板式刚接 SVG 不得画出靴梁与顶板，应绘制锚栓垫板");
  assertCleanOutput("steel_base", rBasePlateRib);

  // 11.2b 加劲板数量与锚栓数量联动防冲突验证（参数UI、计算引擎、SVG平面/立面与冲突告警完全一致）
  const tbxSrcBase = fs.readFileSync(path.join(root, "toolbox.js"), "utf8");
  assert.ok(tbxSrcBase.includes('pkCell("nStiffSide", "每侧肋数"') && tbxSrcBase.includes('"自动配栓"'), "toolbox.js 钢柱脚参数表应提供 nStiffSide 每侧加劲肋数量选择");
  // auto 模式：nSide=1 -> 2道夹栓；nSide=2(B=460) -> 1道中肋避栓；nSide=2(B=540,Bc=300) -> 3道肋；nSide=3 -> 2道栓间肋；nSide=4(B=560,Bc=300) -> 3道栓间肋
  const ribCases = [
    [{ nAnchorSide: 1, nStiffSide: "auto" }, 2, true],
    [{ nAnchorSide: 2, nStiffSide: "auto" }, 1, true],
    [{ nAnchorSide: 2, nStiffSide: "auto", Bc: 300, Bbase: 540 }, 3, true],
    [{ nAnchorSide: 3, nStiffSide: "auto" }, 2, true],
    [{ nAnchorSide: 4, nStiffSide: "auto", Bc: 300, Bbase: 560 }, 3, true],
    [{ nAnchorSide: 4, nStiffSide: "auto", anchorLayout: "four_side", Bc: 300, Bbase: 560 }, 3, true],
    [{ nAnchorSide: 1, nStiffSide: "1" }, 1, false],   // 手动1肋撞1栓
    [{ nAnchorSide: 1, nStiffSide: "2" }, 2, true],    // 手动2肋夹1栓
    [{ nAnchorSide: 3, nStiffSide: "3" }, 3, false],   // 手动3肋撞中间栓
    [{ nAnchorSide: 4, nStiffSide: "auto" }, 1, false] // 默认窄B=460放4栓+中肋净距不足55<56
  ];
  for (const [ovr, expRibs, expClrOk] of ribCases) {
    const rr = tb.calcSteelBase({ baseType: "fixed", baseStyle: "plate", useStiffener: true, colSecType: "H", ...ovr });
    const clr = rr.checks.find((ck) => ck.id === "clearance");
    assert.equal(rr.geom.ribYs.length, expRibs, `rib count mismatch for ${JSON.stringify(ovr)}: got ${rr.geom.ribYs.length}`);
    assert.equal(clr.ok, expClrOk, `clearance ok mismatch for ${JSON.stringify(ovr)}: ${clr.val} vs ${clr.lim}`);
    const svgR = tb.renderSchematicSVG("steel_base", rr, false, "both");
    const renderedRibYs = [...svgR.matchAll(/data-rib-y="([^"]+)"/g)].map((m) => Number(m[1]));
    assert.equal(renderedRibYs.length, expRibs * 2, `SVG 平面应按实际 ribYs 绘制左右各 ${expRibs} 道肋（而非硬编码）`);
    const renderedTransXs = [...svgR.matchAll(/data-rib-x="([^"]+)"/g)].map((m) => Number(m[1]));
    assert.equal(renderedTransXs.length, rr.geom.transRibXs.length * 2, "SVG 平面横向肋数量应与 transRibXs 完全一致");
    assert.ok(svgR.includes(`(${expRibs}道/侧)`), "SVG 立面脚注应标注实际加劲肋道数");
    if (!expClrOk) {
      assert.ok(svgR.includes("肋栓净距冲突"), `冲突工况 ${JSON.stringify(ovr)} SVG 应显示肋栓冲突告警`);
    } else {
      assert.ok(!svgR.includes("肋栓净距冲突"), `无冲突工况 ${JSON.stringify(ovr)} SVG 不应误报冲突`);
    }
    const htmlR = tb.renderCalcHtml("steel_base", rr, "detail");
    assert.ok(htmlR.includes(`实配每侧 <code>${expRibs} 道</code>`) && !htmlR.includes("9999 mm"), "详细计算书应列明实际加劲肋数量与有限净距");
    assertCleanOutput("steel_base", rr);
  }
  // H柱铰接内锚显式开启加劲肋：nSide=1 时无横向中肋（避免压内锚），净距为真实有限值
  const rPinRib1 = tb.calcSteelBase({ baseType: "pinned", colSecType: "H", useStiffener: true, anchorLayout: "inner_pin", nAnchorSide: 1 });
  assert.equal(rPinRib1.geom.transRibXs.length, 0, "inner_pin 单排内锚在 x=0 时不得布置 x=0 横肋");
  assert.ok(rPinRib1.geom.minBoltPlateClear > 20 && rPinRib1.geom.minBoltPlateClear < 1000, "inner_pin 开启加劲肋时应计算真实有限肋栓净距");
  assertCleanOutput("steel_base", rPinRib1);

  // 11.2c H柱平板式翼缘端外延加劲肋（消除翼缘外侧悬挑）& 根据内力自动优选算法
  assert.equal(rBasePlateRib.geom.flangeExtRibXs.length, 2, "H柱平板有肋且 B>Bc 时应在两翼缘端设置外延加劲肋");
  assert.ok(Math.abs(Math.abs(rBasePlateRib.geom.flangeExtRibXs[0]) - (rBasePlateRib.geom.Hc * 0.5 - rBasePlateRib.geom.tf * 0.5)) < 1, "翼缘外延肋应对齐柱翼缘中心线 ±(Hc/2-tf/2)");
  const flExtRects = [...svgPlate.matchAll(/data-flange-rib-x="([^"]+)"/g)];
  assert.equal(flExtRects.length, 4, "SVG 平面应绘制 4 段翼缘端至底板边 ±B/2 的外延加劲肋");
  assert.ok(tbxSrcBase.includes('data-base-opt="1"') && tbxSrcBase.includes('data-k="autoSize"'), "toolbox.js 钢柱脚应提供自动优选复选框与一键按内力优选按钮");
  assert.equal(typeof tb.autoDesignSteelBase, "function", "toolbox 应导出 autoDesignSteelBase");

  const oLight = tb.autoDesignSteelBase({ baseType: "fixed", baseStyle: "plate", N: 200, M: 30, V: 40 });
  const oMid   = tb.autoDesignSteelBase({ baseType: "fixed", baseStyle: "plate", N: 360, M: 120, V: 110 });
  const oHeavy = tb.autoDesignSteelBase({ baseType: "fixed", baseStyle: "plate", N: 500, M: 260, V: 160 });
  assert.ok(oLight.found && oMid.found && oHeavy.found && oLight.result.ok && oMid.result.ok && oHeavy.result.ok, "轻/中/重载平板柱脚自动优选均应全项通过");
  assert.ok(oLight.result.geom.L * oLight.result.geom.B <= oMid.result.geom.L * oMid.result.geom.B && oMid.result.geom.L * oMid.result.geom.B < oHeavy.result.geom.L * oHeavy.result.geom.B, "底板面积应随内力增大而递增");
  assert.ok(oHeavy.result.geom.nTotAnch >= oMid.result.geom.nTotAnch && oHeavy.result.geom.dA >= oMid.result.geom.dA && oMid.result.geom.dA >= oLight.result.geom.dA, "锚栓数量与直径应随内力增大而递增");

  const oLock2 = tb.autoDesignSteelBase({ baseType: "fixed", baseStyle: "plate", nAnchorSide: 1, lockAnchorSide: true, N: 240, M: 45, V: 40 });
  assert.ok(oLock2.found && oLock2.result.geom.nTotAnch === 2 && oLock2.result.geom.B <= 360, `2根锚栓时底板宽度 B 应紧凑收缩（实测 B=${oLock2.result.geom.B}）`);
  const oLock8 = tb.autoDesignSteelBase({ baseType: "fixed", baseStyle: "plate", nAnchorSide: 4, lockAnchorSide: true, N: 360, M: 120, V: 110 });
  assert.ok(oLock8.found && oLock8.result.geom.nTotAnch === 8 && oLock8.result.ok, "8根锚栓时底板宽度应自动放宽至全部净距满足");

  const rAutoInline = tb.calcSteelBase({ baseType: "fixed", baseStyle: "plate", autoSize: true, N: 360, M: 120, V: 110 });
  assert.equal(rAutoInline.autoDesigned, true);
  assert.equal(rAutoInline.ok, true);
  const oPinAuto = tb.autoDesignSteelBase({ baseType: "pinned", N: 280, V: 60 });
  const oBootAuto = tb.autoDesignSteelBase({ baseType: "fixed", baseStyle: "boot", N: 600, M: 350, V: 180 });
  const oBoxAuto = tb.autoDesignSteelBase({ baseType: "fixed", baseStyle: "plate", colSecType: "box", Hc: 360, Bc: 360, tf: 14, N: 400, M: 160, V: 120 });
  assert.ok(oPinAuto.found && oPinAuto.result.geom.B <= 360 && oBootAuto.found && oBoxAuto.found, "铰接/靴梁/矩形钢管柱脚自动优选均应通过");
  for (const ro of [oLight.result, oMid.result, oHeavy.result, oLock2.result, oLock8.result, oPinAuto.result, oBootAuto.result, oBoxAuto.result]) {
    assertCleanOutput("steel_base", ro);
  }

  const rBaseNoStiff = tb.calcSteelBase({ baseType: "fixed", useStiffener: false });
  assert.ok(rBaseNoStiff.calc.tReq > rBaseFix.calc.tReq, "取消加劲肋后底板计算所需厚度应明显增大");
  assert.ok(rBaseNoStiff.calc.tReq > rBasePlateRib.calc.tReq, "无肋纯平板刚接需厚应大于有肋平板刚接");
  assertCleanOutput("steel_base", rBaseNoStiff);

  // PKPM 极限平衡法（塑性矩形压区）、底板刚度适用条件与双主靴梁正立面/顶视图详图对齐验证
  const rBasePlastic = tb.calcSteelBase({ baseType: "fixed", baseStyle: "boot", calcMethod: "plastic" });
  assert.ok(rBasePlastic.calc.yComp > 0 && rBasePlastic.calc.pMax > 0 && rBasePlastic.calc.NtTotal > 0, "极限平衡法应正常求解矩形压区与锚栓拉力");
  assert.equal(rBasePlastic.calc.rigidity.ok, true, "高刚度靴梁应满足极限平衡法刚度条件");
  assert.ok(rBasePlastic.checks[0].ratio > 0.05 && rBasePlastic.checks[0].ratio < 0.95, "中等荷载下极限平衡法局压/压区饱和度不应虚标100%");
  const rBasePlCrush = tb.calcSteelBase({ baseType: "fixed", baseStyle: "boot", calcMethod: "plastic", N: 1200, M: 1600, Lbase: 600, Bbase: 400 });
  assert.equal(rBasePlCrush.checks[0].ok, false, "塑性压区超过界限高度 0.55h0 时应判定混凝土局压不满足");
  assertCleanOutput("steel_base", rBasePlastic);
  assertCleanOutput("steel_base", rBasePlCrush);

  // 刚度与算法适用边界：无肋纯平板禁用极限法；仅1道中肋平板禁用极限法；高刚度密肋厚平板放行极限法；薄长挑纯平板连平截面法也不满足
  const rPurePl = tb.calcSteelBase({ baseType: "fixed", baseStyle: "plate", useStiffener: false, calcMethod: "plastic", Lbase: 520, tBase: 36 });
  assert.equal(rPurePl.calc.rigidity.ok, false, "无肋纯平板必须禁止使用极限平衡法");
  const rPureElThick = tb.calcSteelBase({ baseType: "fixed", baseStyle: "plate", useStiffener: false, calcMethod: "elastic", Lbase: 520, tBase: 36 });
  const rPureElThin  = tb.calcSteelBase({ baseType: "fixed", baseStyle: "plate", useStiffener: false, calcMethod: "elastic", Lbase: 700, tBase: 24 });
  assert.equal(rPureElThick.calc.rigidity.ok, true, "短挑厚纯平板 c/t<=4.5 可按平截面弹性法计算");
  assert.equal(rPureElThin.calc.rigidity.ok, false, "大悬挑薄纯平板 c/t>4.5 不满足平截面刚性假定");
  const rPlate1RibPl = tb.calcSteelBase({ baseType: "fixed", baseStyle: "plate", useStiffener: true, calcMethod: "plastic", Bbase: 440, nAnchorSide: 2, tBase: 32 });
  assert.equal(rPlate1RibPl.geom.ribYs.length, 1);
  assert.equal(rPlate1RibPl.calc.rigidity.ok, false, "每侧仅 1 道中加劲肋的平板不应放行极限平衡法");
  const rPlate3RibPl = tb.calcSteelBase({ baseType: "fixed", baseStyle: "plate", useStiffener: true, calcMethod: "plastic", Bc: 300, Bbase: 540, Lbase: 620, tBase: 32, stiffH: 200, nAnchorSide: 2 });
  assert.equal(rPlate3RibPl.geom.ribYs.length, 3);
  assert.equal(rPlate3RibPl.calc.rigidity.ok, true, "每侧 3 道高刚度密肋厚平板应满足极限平衡法刚度门槛");
  const htmlBootDet = tb.renderCalcHtml("steel_base", rBaseFix, "detail");
  assert.ok(htmlBootDet.includes("3. 底板刚度与压弯算法适用条件校核") && htmlBootDet.includes("两道平行腹板贯通主靴梁"), "详细计算书应包含刚度适用条件专节与双贯通主靴梁验算");

  // 靴梁式双联 SVG 几何真实性断言：顶视图必须绘出两道水平贯通全长 L 的主靴梁（width >> height）+ 4处翼缘竖缝 + 匹配锚栓位置的顶盖板/外侧托座
  const topBootM = svgBoot.match(/<rect data-main-boot="top"[^>]*width="([^"]+)" height="([^"]+)"/);
  const botBootM = svgBoot.match(/<rect data-main-boot="bot"[^>]*width="([^"]+)" height="([^"]+)"/);
  assert.ok(topBootM && botBootM && Number(topBootM[1]) > Number(topBootM[2]) * 10, "靴梁顶视图必须绘制一上一下两道沿水平弯矩方向贯通全长 L 的主靴梁");
  assert.equal([...svgBoot.matchAll(/data-boot-weld4="1"/g)].length, 4, "靴梁顶视图应标出柱翼缘四角 4 处竖向连接焊缝");
  assert.ok(svgBoot.includes('data-boot-elev="main-beam"') && svgBoot.includes('data-boot-vweld="L"') && svgBoot.includes('data-boot-topcap="L"'), "靴梁正立面应绘制贯通梯形主靴梁、翼缘竖向连接焊缝与端部支承顶盖板");
  assert.equal([...svgBoot.matchAll(/data-boot-cap="between"/g)].length, 2, "靴梁间内锚栓工况应在顶视图绘制左右两块靴梁间支承顶盖板");
  const rBootMix = tb.calcSteelBase({ baseType: "fixed", baseStyle: "boot", Lbase: 760, Bbase: 540, nAnchorSide: 4 });
  const svgBootMix = tb.renderSchematicSVG("steel_base", rBootMix, false, "both");
  assert.ok(svgBootMix.includes('data-boot-cap="between"') && svgBootMix.includes('data-boot-cap="outside"'), "内外混合8栓靴梁顶视图应同时绘制靴梁间顶盖板与靴梁外侧成对托座");
  assertCleanOutput("steel_base", rBootMix);
  const rBaseUnmilled = tb.calcSteelBase({ baseType: "fixed", baseStyle: "boot", colWeldType: "fillet", milledEnd: false, N: 600, M: 40 });
  const rBaseMilled = tb.calcSteelBase({ baseType: "fixed", baseStyle: "boot", colWeldType: "fillet", milledEnd: true, N: 600, M: 40 });
  assert.ok(rBaseUnmilled.calc.colWeld.tauEq > rBaseMilled.calc.colWeld.tauEq, "柱端未铣平时周边角焊缝应力应显著高于铣平顶紧");

  // 矩形钢管靴梁式 & 无肋平板式
  const rBaseBox = tb.calcSteelBase({ baseType: "fixed", colSecType: "box", Hc: 360, Bc: 360, tf: 14, Lbase: 600, Bbase: 600, tBase: 28, anchorLayout: "four_side", nAnchorSide: 2 });
  assert.equal(rBaseBox.isBox, true);
  assert.ok(rBaseBox.geom.nTotAnch === 6 && rBaseBox.calc.panels.some((pn) => pn.type === "四边支承") && rBaseBox.calc.panels.some((pn) => pn.type === "两邻边支承"), "矩形钢管柱脚应含管腔四边支承与四角两邻边区格");
  assertCleanOutput("steel_base", rBaseBox);
  const rBaseBoxNoStiff = tb.calcSteelBase({ baseType: "fixed", colSecType: "box", Hc: 360, Bc: 360, tf: 14, Lbase: 600, Bbase: 600, tBase: 28, anchorLayout: "four_side", useStiffener: false });
  assert.ok(rBaseBoxNoStiff.calc.tReq > rBaseBox.calc.tReq, "矩形钢管柱脚取消加劲肋后底板需厚应显著增加");

  // 平板式铰接柱脚：强制无靴梁、默认无加劲肋、H柱默认翼缘内锚、不传弯矩、SVG 绝不画靴梁与弯矩
  const rBasePin = tb.calcSteelBase({ baseType: "pinned", N: 280, V: 90, M: 120 });
  assert.equal(rBasePin.calc.compMode, "uniform");
  assert.equal(rBasePin.forces.M, 0, "铰接柱脚应忽略弯矩 M=0");
  assert.equal(rBasePin.baseStyle, "plate", "铰接柱脚必须强制为平板式");
  assert.equal(rBasePin.useBoot, false, "铰接柱脚不得使用靴梁");
  assert.equal(rBasePin.useStiff, false, "铰接柱脚默认应为纯平板无加劲肋");
  assert.equal(rBasePin.layout, "inner_pin", "H型钢铰接柱脚默认应为翼缘内锚");
  const svgPin = tb.renderSchematicSVG("steel_base", rBasePin, false, "both");
  assert.ok(svgPin.includes("平板式铰接") && svgPin.includes("铰接(M=0)") && svgPin.includes("纯平板无肋") && !svgPin.includes("h靴=") && !svgPin.includes("顶板t") && !svgPin.includes("kN·m"), "铰接柱脚 SVG 必须为纯平板铰接详图，严禁出现靴梁或弯矩");
  assertCleanOutput("steel_base", rBasePin);

  // 11.3 钢结构节点（高强螺栓群 / 偏心角焊缝 / 刚接端板：H柱 vs 矩形钢管柱）
  const rConnB = tb.calcSteelConn({ connMode: "bolt_group", boltType: "friction" });
  const rConnBb = tb.calcSteelConn({ connMode: "bolt_group", boltType: "bearing", tPlate: 10 });
  assert.ok(rConnBb.calc.NcbBear > 0 && rConnBb.checks.length === 5, "承压型螺栓群应计入板件承压 Ncb 与端/边距构造");
  const rConnW2 = tb.calcSteelConn({ connMode: "weld_group", weldType: "double_side" });
  const rConnW = tb.calcSteelConn({ connMode: "weld_group", weldType: "three_side" });
  const rConnW4 = tb.calcSteelConn({ connMode: "weld_group", weldType: "four_side" });
  assert.ok(rConnW4.calc.tauSum < rConnW.calc.tauSum && rConnW.geom.A_w > 0, "四面围焊应力应低于三面围焊");
  const rConnE = tb.calcSteelConn({ connMode: "endplate", colSecType: "H", epType: "extended", useEpRib: true });
  const rConnENoRib = tb.calcSteelConn({ connMode: "endplate", colSecType: "H", epType: "extended", useEpRib: false });
  const rConnEBox = tb.calcSteelConn({ connMode: "endplate", colSecType: "box", epType: "extended", useEpRib: true, useColStiff: true });
  const rConnEFlush = tb.calcSteelConn({ connMode: "endplate", colSecType: "H", epType: "flush", epH: 430 });
  assert.ok(rConnENoRib.calc.tEpReq > rConnE.calc.tEpReq, "无端板加劲肋时端板需厚应大于有肋端板");
  assert.ok(rConnEBox.calc.tauPanel < rConnE.calc.tauPanel * 0.6, "矩形钢管柱双壁节点域剪应力应约为H柱单腹板一半");
  assert.ok(rConnEFlush.calc.NtBolt > rConnE.calc.NtBolt, "平齐端板有效力臂更小，受拉螺栓拉力应大于外伸端板");
  for (const r of [rConnB, rConnBb, rConnW2, rConnW, rConnW4, rConnE, rConnENoRib, rConnEBox, rConnEFlush]) { assertCleanOutput("steel_conn", r); }

  // 11.4 桩基承台（1/2/3/4 桩 + 单桩土表估算）
  for (const nP of [1, 2, 3, 4]) {
    const rPc = tb.calcPileCap({ pileCount: nP, useSoilEst: true });
    assert.equal(rPc.geom.nP, nP);
    assert.ok(rPc.pileEst && rPc.pileEst.Ra > 0 && rPc.pilesK.length === nP);
    assertCleanOutput("pile_cap", rPc);
  }
  const rPcMan = tb.calcPileCap({ pileCount: 4, useSoilEst: false, RaManual: 1000, Nk: 3200, Mxk: 150, Myk: 120 });
  assert.equal(rPcMan.pileEst, null);
  assert.equal(rPcMan.forces.Ra, 1000);
  assertCleanOutput("pile_cap", rPcMan);

  // 11.5 钢筋混凝土牛腿（GB 50010 §9.3.10~9.3.13 & 图9.3.10）
  const rCor1 = tb.calcCorbel({ corbelType: "crane" });
  const rCor2 = tb.calcCorbel({ corbelType: "other", Fvk: 300, Fhk: 30, Fv: 400, Fh: 40 });
  assert.equal(rCor1.geom.beta, 0.65);
  assert.equal(rCor2.geom.beta, 0.80);
  assert.equal(rCor1.checks.length, 8);
  assert.equal(rCor1.geom.installDev, 20);
  assert.equal(rCor1.geom.aRaw, rCor1.geom.a0 + 20);
  const expFvkCap = (0.65 * (1 - 0.5 * rCor1.forces.Fhk / rCor1.forces.Fvk) * rCor1.geom.b * rCor1.geom.h0 * rCor1.cc.ftk) / (0.5 + rCor1.geom.ah0) / 1000;
  assert.ok(Math.abs(rCor1.calc.FvkCapDiag - expFvkCap) < 0.2, `FvkCapDiag mismatch: ${rCor1.calc.FvkCapDiag} vs ${expFvkCap}`);
  assert.ok(rCor1.calc.bentRecommended && rCor1.calc.bentUsed && rCor1.checks[5].ok);
  assert.ok(rCor1.calc.bentGeom.sCrossRatio >= 1 / 6 - 1e-3 && rCor1.calc.bentGeom.sCrossRatio <= 0.5 + 1e-3, `bent cross ratio out of [l/6,l/2]: ${rCor1.calc.bentGeom.sCrossRatio}`);
  assert.ok(rCor1.calc.bentGeom.upperBendAngle >= 115 && rCor1.calc.bentGeom.lowerBendAngle >= 75, `bent angles too sharp: ${rCor1.calc.bentGeom.upperBendAngle}/${rCor1.calc.bentGeom.lowerBendAngle}`);
  // 荷载落入下柱截面内时 a = 0
  const rCorInCol = tb.calcCorbel({ a0: -30, installDev: 20 });
  assert.equal(rCorInCol.geom.aRaw, 0, "考虑安装偏差后仍位于下柱内时 a 应取 0");
  // 上柱宽度不足 0.4la 时锚固验算不通过
  const rCorNarrowCol = tb.calcCorbel({ colH: 180 });
  assert.equal(rCorNarrowCol.checks[7].ok, false, "hc-c < 0.4la 时上柱锚固应判不满足");
  // 陡倾角 α > 45° 截断校验
  const rCorSteep = tb.calcCorbel({ h: 900, h1: 300, cProj: 350 });
  assert.equal(rCorSteep.geom.alphaCapped, true, "tanα=600/350 > 1 应截断为 45°");
  assert.equal(rCorSteep.geom.alphaDegEff, 45);
  // 配筋率 ρv > 0.60% 超限与漏设斜弯筋判定
  const rCorOver = tb.calcCorbel({ Fv: 2000, Fvk: 1500, b: 300, h: 650, h1: 300, a0: 320, useBent: false });
  assert.equal(rCorOver.checks[0].ok, false, "斜裂缝控制截面应超限");
  assert.equal(rCorOver.checks[4].ok, false, "ρv > 0.60% 应判不满足");
  assert.equal(rCorOver.checks[5].ok, false, "a/h0>=0.30 且未设斜弯筋应判不满足");
  // SVG 多边形内点、最小弯折角 ≥ 70° 与斜标尺寸检验
  const corCases = [
    ["default",  {}],
    ["steep",    { h: 900, h1: 300, cProj: 350 }],
    ["wide",     { h: 550, h1: 300, cProj: 550, a0: 320 }],
    ["small_h1", { h: 750, h1: 250, cProj: 500, a0: 250 }],
    ["rect",     { h: 500, h1: 500, cProj: 400, a0: 200 }],
    ["huge",     { h: 1400, h1: 500, cProj: 750, a0: 400 }]
  ];
  const inPolyPts = (x, y, poly) => {
    let ins = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi)) ins = !ins;
    }
    return ins;
  };
  const parseRoundedVertices = (dStr) => {
    const pts = [];
    const tokens = dStr.match(/[MLQ][^MLQ]*/g) || [];
    for (const tk of tokens) {
      const cmd = tk[0];
      const nums = tk.slice(1).trim().split(/[\s,]+/).map(Number);
      if (cmd === "M") pts.push([nums[0], nums[1]]);
      else if (cmd === "Q") pts.push([nums[0], nums[1]]);
      else if (cmd === "L") pts.push([nums[0], nums[1]]);
    }
    // 合并近似共线的圆弧切入点，仅保留真实控制拐点
    const clean = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const prev = clean[clean.length - 1], cur = pts[i], nxt = pts[i + 1];
      const v1x = prev[0] - cur[0], v1y = prev[1] - cur[1], v2x = nxt[0] - cur[0], v2y = nxt[1] - cur[1];
      const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
      if (l1 < 1 || l2 < 1) continue;
      const cosA = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (cosA > -0.995) clean.push(cur);
    }
    clean.push(pts[pts.length - 1]);
    return clean;
  };
  for (const [cname, cp] of corCases) {
    const rc = tb.calcCorbel(cp);
    const svgC = tb.renderSchematicSVG("corbel", rc, true, "elev");
    assert.ok(svgC.includes(">l/6<") && svgC.includes(">l/2<") && svgC.includes(">150<"), `corbel ${cname} missing aligned dims l/6, l/2, 150`);
    const polyC = svgC.match(/<polygon points="([^"]+)"/)[1].trim().split(/\s+/).map(s => s.split(",").map(Number));
    const pathsC = [...svgC.matchAll(/<path d="([^"]+)" fill="none" stroke="[^"]+" stroke-width="([0-9.]+)"/g)];
    for (const [, dStr, sw] of pathsC) {
      if (parseFloat(sw) < 2) continue;
      const verts = parseRoundedVertices(dStr);
      for (let i = 0; i < verts.length; i++) {
        assert.ok(inPolyPts(verts[i][0], verts[i][1], polyC), `corbel ${cname} rebar vertex outside concrete: ${verts[i]}`);
        if (i > 0 && i < verts.length - 1) {
          const p0 = verts[i - 1], p1 = verts[i], p2 = verts[i + 1];
          const v1x = p0[0] - p1[0], v1y = p0[1] - p1[1], v2x = p2[0] - p1[0], v2y = p2[1] - p1[1];
          const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
          if (l1 > 2 && l2 > 2) {
            const angDeg = Math.acos(Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)))) * 180 / Math.PI;
            assert.ok(angDeg >= 70, `corbel ${cname} rebar bend angle too sharp: ${angDeg.toFixed(1)}°`);
          }
        }
      }
    }
  }
  assertCleanOutput("corbel", rCor1);
  assertCleanOutput("corbel", rCor2);
  assertCleanOutput("corbel", rCorInCol);
  assertCleanOutput("corbel", rCorNarrowCol);
  assertCleanOutput("corbel", rCorSteep);
  assertCleanOutput("corbel", rCorOver);

  // 11.6 接线、SVG >= 10px 与简洁/详细报告检验
  const idxHtml3 = fs.readFileSync(path.join(root, "index.html"), "utf8");
  for (const f of ["embed_corbel_toolbox.js", "steel_conn_toolbox.js", "pile_cap_toolbox.js", "retro_bond_toolbox.js", "retro_section_toolbox.js"]) {
    assert.ok(idxHtml3.includes(`src="${f}"`), `index.html missing ${f}`);
  }
  assert.ok(fs.existsSync(path.join(root, "加固工具箱后续工作清单.md")), "missing 加固工具箱后续工作清单.md");
  const tbxJs3 = fs.readFileSync(path.join(root, "toolbox.js"), "utf8");
  for (const id of ["embed_anchor", "corbel", "steel_base", "steel_conn", "pile_cap", "retro_cfrp", "retro_steelplate", "retro_enlarge", "retro_encase"]) {
    assert.ok(tbxJs3.includes(`id: "${id}"`), `toolbox.js missing tool ${id}`);
  }

  // 12. 结构加固工具箱前四项（GB 50367-2013 / PKPM-JG / YJK-JG）
  const rCfrpF = tb.calcRetroCfrp({ cfrpMode: "beam_flex" });
  const rCfrpF0 = tb.calcRetroCfrp({ cfrpMode: "beam_flex", M0k: 0 });
  const rCfrpS = tb.calcRetroCfrp({ cfrpMode: "beam_shear" });
  const rCfrpC = tb.calcRetroCfrp({ cfrpMode: "col_confine" });
  assert.ok(rCfrpF.calc.Mu > rCfrpF.calc.Mu0 && rCfrpF.calc.epsF0 > 0 && rCfrpF0.calc.epsF0 === 0, "碳纤维受弯应体现二次受力滞后应变与承载力提升");
  assert.ok(rCfrpF0.calc.psiF >= rCfrpF.calc.psiF, "完全卸载(M0k=0)时碳纤维强度利用系数 ψf 应不低于带载加固");
  assert.ok(rCfrpS.calc.Vu > rCfrpS.calc.Vb0, "碳纤维抗剪应提高斜截面承载力");
  assert.ok(rCfrpC.calc.fcc > rCfrpC.cc.fc && rCfrpC.calc.muN1 < rCfrpC.calc.muN0, "柱环向碳布约束应提高 fcc 并改善等效轴压比");

  const rSpF = tb.calcRetroSteelPlate({ spMode: "beam_flex" });
  const rSpThickBad = tb.calcRetroSteelPlate({ spMode: "beam_flex", bondMethod: "manual", tsp: 6 });
  const rSpS = tb.calcRetroSteelPlate({ spMode: "beam_shear" });
  assert.ok(rSpF.calc.Mu > rSpF.calc.Mu0 && rSpF.geom.laSp >= 500, "粘钢受弯应提升承载力并输出端锚长度 la");
  assert.equal(rSpThickBad.checks[2].ok, false, "人工涂胶钢板厚 6mm > 5mm 应判不满足 GB 50367 §9.4.2");
  assert.ok(rSpS.calc.Vu > rSpS.calc.Vb0, "粘钢U形箍应提升斜截面抗剪承载力");

  const rEnlCol = tb.calcRetroEnlarge({ enlMode: "col", colWrap: "four_side" });
  const rEnlColBadC = tb.calcRetroEnlarge({ enlMode: "col", conc0: "C30", conc1: "C30" });
  const rEnlBm = tb.calcRetroEnlarge({ enlMode: "beam", beamWrap: "bottom" });
  const rEnlBmTop = tb.calcRetroEnlarge({ enlMode: "beam", beamWrap: "top" });
  const rEnlSlab = tb.calcRetroEnlarge({ enlMode: "slab", slabSide: "top" });
  assert.ok(rEnlCol.calc.newCol.Nmax > rEnlCol.calc.origCol.Nmax && rEnlCol.calc.muN1 < rEnlCol.calc.muN0, "柱增大截面应提高承载力并降低轴压比");
  assert.equal(rEnlColBadC.checks[4].ok, false, "新增混凝土未比原柱高一级应判不满足 GB 50367 §5.6.1");
  assert.ok(rEnlBm.calc.Mu > rEnlBm.calc.Mu0 && rEnlBmTop.calc.Mu > rEnlBmTop.calc.Mu0 && rEnlSlab.calc.Mu > rEnlSlab.calc.Mu0, "梁板增大截面应显著提高抗弯承载力");

  const rEncCol = tb.calcRetroEncase({ encMode: "col", angleSpec: "L90x8", sBatten: 300 });
  const rEncColBadS = tb.calcRetroEncase({ encMode: "col", angleSpec: "L75x5", sBatten: 400 });
  const rEncBm = tb.calcRetroEncase({ encMode: "beam" });
  assert.ok(rEncCol.calc.newCol.Nmax > rEncCol.calc.origCol.Nmax && rEncCol.calc.Vu > rEncCol.calc.Vc0, "湿式外包型钢柱应提高组合偏压与缀板抗剪承载力");
  assert.equal(rEncColBadS.checks[3].ok, false, "L75×5(20r=298) 缀板间距 400mm 应判不满足 GB 50367 §8.3.5");
  assert.ok(rEncBm.calc.Mu > rEncBm.calc.Mu0 && rEncBm.calc.Vu > rEncBm.calc.Vc0, "湿式外包角钢梁应提高抗弯与U缀板抗剪承载力");

  for (const [mtype, res] of [
    ["embed_anchor", rEmb], ["embed_anchor", rPlant], ["embed_anchor", rPost],
    ["corbel", rCor1],
    ["steel_base", rBaseFix],
    ["steel_conn", rConnB], ["steel_conn", rConnW], ["steel_conn", rConnE],
    ["pile_cap", tb.calcPileCap({ pileCount: 4 })],
    ["retro_cfrp", rCfrpF], ["retro_cfrp", rCfrpS], ["retro_cfrp", rCfrpC],
    ["retro_steelplate", rSpF], ["retro_steelplate", rSpS],
    ["retro_enlarge", rEnlCol], ["retro_enlarge", rEnlBm], ["retro_enlarge", rEnlSlab],
    ["retro_encase", rEncCol], ["retro_encase", rEncBm]
  ]) {
    assertCleanOutput(mtype, res);
    const sHtml = tb.renderCalcHtml(mtype, res, "simple");
    const dHtml = tb.renderCalcHtml(mtype, res, "detail");
    assert.ok(!sHtml.includes("tbx-sign-bar") && dHtml.includes("tbx-sign-bar"), `${mtype} sign-bar separation`);
    assert.ok(dHtml.length > sHtml.length, `${mtype} detail report should be longer than simple`);
    const svg = tb.renderSchematicSVG(mtype, res, false, "both");
    assert.ok(!/font-size="(?:[1-9](?:\.\d+)?)"/.test(svg), `${mtype} SVG should not use tiny <10px fonts`);
  }
}

console.log("ALL TOOLBOX VERIFICATION TESTS PASSED ✔");
