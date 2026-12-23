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

console.log("ALL TOOLBOX VERIFICATION TESTS PASSED ✔");
