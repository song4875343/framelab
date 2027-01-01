import { createRequire } from "module";
const require = createRequire(import.meta.url);

const SM = require("../steel_multi_engine.js");
const YJK = require("../yjk_model.js");
const Solver = require("../solver.js");
const Design = require("../design.js");
const SteelConn = require("../steel_conn_toolbox.js");
const ModelCheck = require("../model_check.js");

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  [PASS] ${name}`);
  } else {
    fail++;
    console.error(`  [FAIL] ${name}${detail ? " :: " + detail : ""}`);
  }
}

console.log("=== FrameLab 3D Steel Multi-Story 6-Phase Verification ===");

// Phase 1: Section parser
const sH = SM.parseSteelSecStr("H500×200×10×16");
const sBox = SM.parseSteelSecStr("□400×400×16");
const sPipe = SM.parseSteelSecStr("Ø400×14");
check("Parse H-section mm->m", sH.type === "I" && Math.abs(sH.h - 0.5) < 1e-6 && Math.abs(sH.tf - 0.016) < 1e-6);
check("Parse Box-section mm->m", sBox.type === "box" && Math.abs(sBox.h - 0.4) < 1e-6 && Math.abs(sBox.tw - 0.016) < 1e-6);
check("Parse Pipe-section mm->m", sPipe.type === "pipe" && Math.abs(sPipe.d - 0.4) < 1e-6 && Math.abs(sPipe.t - 0.014) < 1e-6);

// Phase 2: 3D Steel Frame-Brace YJK Project + Slab Material Decoupling Fix
const matSteel = { label: "Q355", E: 2.06e8, nu: 0.30 };
const matConc = { label: "C30", E: 3.0e7, nu: 0.20 };
const proj = YJK.createDefaultProject({
  xSpacings: [6, 6],
  ySpacings: [6, 6],
  stories: 3,
  firstHeight: 4.2,
  typicalHeight: 3.6,
  colSec: sBox,
  beamSec: sH,
  mat: matSteel,
  slabMat: matConc,
  slabT: 0.12,
  slabD: -2.0,
  slabL: -2.0,
  autoSlabSelfWeight: true,
  slabLoadMode: "twoWay",
  slabAssumption: "rigid"
});
SM.applySteelMultiToYJKProject(proj, {
  structSys: "steel_brace",
  mat: matSteel,
  slabMat: matConc,
  slabSystem: "composite_deck",
  subBeamCount: 1,
  subBeamDir: "X",
  subBeamSecStr: "H300×150×6.5×9",
  bracePattern: "X",
  braceLayout: "corners",
  braceSecStr: "H250×250×9×14",
  support: "fixed",
  compositeBeam: true
}, YJK);

const sf1 = proj.stdFloors[0];
check("Slabs decoupled to C30 (not Q355 steel)", sf1.slabs.length > 0 && sf1.slabs.every(sl => sl.mat && sl.mat.label === "C30"));
check("Secondary beams generated with hinged releases", sf1.beams.some(b => b.role === "sub" && b.releaseA && b.releaseB));
check("X-braces generated with hinged releases", sf1.braces.length > 0 && sf1.braces.every(br => br.releaseA && br.releaseB));
check("Meta records bolt_weld connection (not endplate)", proj.steelMultiMeta && proj.steelMultiMeta.connType === "bolt_weld");

const compiled = YJK.compile(proj);
const model = compiled.model;
check("YJK compiles 3D steel frame-brace model", model.nodes.length > 20 && model.members.length > 40);
const compiledBraces = model.members.filter(m => (compiled.memDesignKind && compiled.memDesignKind[m.id] === "brace") || m.designKind === "brace");
check("Compiled braces preserve end releases", compiledBraces.length > 0 && compiledBraces.every(m => compiled.memReleases[m.id]?.startM && compiled.memReleases[m.id]?.endM));

// Phase 3: Overall indicators (damping by height, drift limits, 0.25V0 shear adjustment)
const exLow = SM.calcSteelOverallExtras({ structMat: "steel", structSys: "steel_frame", dampingRatio: 0.04 }, [], 15);
const exMid = SM.calcSteelOverallExtras({ structMat: "steel", structSys: "steel_brace", dampingRatio: 0.035 }, [
  { storyNo: 1, Vtotal: 1000, Vframe: 150 },
  { storyNo: 2, Vtotal: 700, Vframe: 120 }
], 80);
const exHigh = SM.calcSteelOverallExtras({ structMat: "steel", structSys: "steel_brace", dampingRatio: 0.02 }, [], 220);
check("Damping rec ≤50m = 0.04", exLow.dampingRec.zeta === 0.04 && exLow.driftElasticLimDen === 250);
check("Damping rec 50~200m = 0.035 & steel_brace drift 1/300", exMid.dampingRec.zeta === 0.035 && exMid.driftElasticLimDen === 300);
check("Damping rec >200m = 0.02", exHigh.dampingRec.zeta === 0.02);
check("0.25V0 frame-brace shear adjustment active", exMid.v25Adjustment.enabled && exMid.v25Adjustment.needAdj && exMid.v25Adjustment.rows[0].ampFactor > 1.0);

// Phase 4: Solve & Run Design + Steel Multi-Story Checks
const anaD = Solver.solve({
  model,
  dim: "3d",
  memMat: compiled.memMat,
  memSec: compiled.memSec,
  memReleases: compiled.memReleases,
  memDesignKind: compiled.memDesignKind,
  areaMat: compiled.areaMat,
  areaSec: compiled.areaSec,
  nodeLoads: compiled.loadCaseStore.D.nodeLoads,
  memLoads: compiled.loadCaseStore.D.memLoads,
  areaLoads: compiled.loadCaseStore.D.areaLoads,
  rigidFloor: false
});
check("3D steel frame-brace static solve succeeds", anaD && anaD.ok);

const des = Design.runDesign({
  model,
  dim: "3d",
  ana: anaD,
  caseAnas: { D: anaD },
  combos: [{ id: "U1", name: "1.3D", category: "ULS", enabled: true, factors: { D: 1.3 } }],
  memMat: compiled.memMat,
  memSec: compiled.memSec,
  memRebar: compiled.memRebar,
  memReleases: compiled.memReleases,
  memDesignKind: compiled.memDesignKind,
  areaMat: compiled.areaMat,
  areaSec: compiled.areaSec,
  seismicId: "g3",
  codeSteel: "GB50017-2017",
  overallCfg: { structSys: "steel_brace", structMat: "steel", compositeBeam: true }
});
check("design.steelMulti populated", des && des.steelMulti && des.steelMulti.enabled);
check("Steel SCWB joints checked", des.steelMulti.scwb.total > 0);
check("Steel panel zones checked", des.steelMulti.panelZones.total > 0);
check("Steel braces seismic checked", des.steelMulti.braces.total > 0);
check("Steel beam deflections checked", des.steelMulti.deflections.total > 0);
check("Composite beam check populated", des.steelMulti.compositeBeams.enabled && des.steelMulti.compositeBeams.items.length > 0);
check("Auto bolted-welded joint check (NOT endplate)", des.steelMulti.boltWeldSummary && des.steelMulti.boltWeldSummary.connMode === "bolt_weld");
check("Steel schedule GZ/GL/GCL/ZC populated",
  des.steelMulti.schedule.GZ.length > 0 &&
  des.steelMulti.schedule.GL.length > 0 &&
  des.steelMulti.schedule.GCL.length > 0 &&
  des.steelMulti.schedule.ZC.length > 0
);

// Phase 5: Bolted-Welded Connection Toolbox + Steel Takeoff
const bwConn = SteelConn.calcSteelConn({
  connMode: "bolt_weld",
  colSecType: "box",
  grade: "Q355",
  Hc: 400, Bc: 400, twc: 16, tfc: 16,
  Hb: 500, Bb: 200, twb: 10, tfb: 16,
  M: 280, V: 180, seismicId: "g3",
  boltD: 20, boltRows: 4, boltCols: 1
});
check("SteelConn toolbox bolt_weld calculation", bwConn && bwConn.connMode === "bolt_weld" && bwConn.checks.length === 6);
const bwSvg = SM.renderBoltWeldSVG(bwConn);
check("Bolted-welded SVG renders flange weld + web shear tab", bwSvg.includes("翼缘全熔透") && bwSvg.includes("腹板剪切板"));

const tk = des.steelTakeoff;
check("Steel takeoff tonnage & kg/m² realistic",
  tk && tk.hasSteel && tk.grossSteelTon > 5 && tk.kgPerM2 > 15 && tk.kgPerM2 < 180 && tk.studCount > 0 && tk.fireAreaM2 > 50,
  tk ? `ton=${tk.grossSteelTon.toFixed(2)}, kg/m2=${tk.kgPerM2.toFixed(1)}` : "null"
);

// Phase 6: Model Check ST-* Rules & Report/CalcBook Renderers
const chkRes = ModelCheck.checkAll({
  model,
  dim: "3d",
  memMat: compiled.memMat,
  memSec: compiled.memSec,
  memReleases: compiled.memReleases,
  memDesignKind: compiled.memDesignKind,
  areaMat: compiled.areaMat,
  areaSec: compiled.areaSec,
  overallCfg: { structSys: "steel_brace", structMat: "steel", dampingRatio: 0.04 }
});
check("ModelCheck emits ST-CONN-01 bolted-welded confirmation", chkRes.issues.some(i => i.code === "ST-CONN-01"));
check("ModelCheck emits zero ST-MAT-01 on valid C30 slabs", !chkRes.issues.some(i => i.code === "ST-MAT-01"));

// Negative test: verify ST-MAT-01 catches steel-material slab bug (shell slab with Q355)
const badModel = Object.assign({}, model, {
  areas: (model.areas && model.areas.length) ? model.areas : [{ id: 999, role: "slab", nodes: [1, 2, 3, 4] }]
});
const badAreaMat = Object.assign({}, compiled.areaMat);
const firstAreaId = badModel.areas[0].id;
badAreaMat[firstAreaId] = { label: "Q355", E: 2.06e8, nu: 0.30 };
const badFinds = SM.runSteelMultiModelChecks(badModel, {
  memMat: compiled.memMat, memSec: compiled.memSec, memReleases: compiled.memReleases,
  memDesignKind: compiled.memDesignKind, areaMat: badAreaMat
});
check("ST-MAT-01 catches mistakenly steel-assigned slab", badFinds.some(i => i.code === "ST-MAT-01" && i.severity === "error"));

const repHtml = SM.renderSteelMultiReportHTML(des.steelMulti, tk, exMid);
const repMd = SM.renderSteelMultiCalcBookMD(des.steelMulti, tk, exMid);
check("Report HTML & CalcBook MD render steel multi-story summary", repHtml.includes("栓焊混合刚接") && repHtml.includes("kg/m²") && repMd.includes("GB 50011"));

// Phase 7: 4-Tier Bolted-Welded Auto-Config (1排单剪 -> 2排单剪 -> 双板双剪 + 节点域补强板)
const acLight = SM.autoConfigBoltWeldJoint({ colSecType: "box", grade: "Q355", Hc: 400, Bc: 400, twc: 16, tfc: 16, Hb: 400, Bb: 200, twb: 8, tfb: 13, M: 110, V: 80, seismicId: "none" });
check("AutoConfig Tier-1 non-seismic light passes in single-plate 1-col", acLight.ok && acLight.nPlates === 1 && acLight.boltCols === 1);
const acHeavy = SM.autoConfigBoltWeldJoint({ colSecType: "box", grade: "Q355", Hc: 500, Bc: 500, twc: 20, tfc: 20, Hb: 600, Bb: 250, twb: 14, tfb: 22, M: 650, V: 520, seismicId: "g2" });
check("AutoConfig heavy shear escalates to double-plate double-shear (nf=2) and passes", acHeavy.ok && acHeavy.nPlates === 2 && acHeavy.nfSurf === 2);
const acDoubler = SM.autoConfigBoltWeldJoint({ colSecType: "I", grade: "Q355", Hc: 400, Bc: 400, twc: 13, tfc: 21, Hb: 500, Bb: 200, twb: 10, tfb: 16, M: 460, V: 280, isDoubleSide: true, Mb2: 380, seismicId: "g2" });
check("AutoConfig thin H-col panel zone adds doublerT > 0 and passes", acDoubler.ok && acDoubler.doublerT > 0 && acDoubler.steelBreakdownKg.doublerKg > 0);
const svgDouble = SM.renderBoltWeldSVG(acHeavy);
check("Bolted-welded SVG renders double-shear plate annotation", svgDouble.includes("双剪双劲板"));

// Phase 8: YJK & Glodon (GB/T 50854-2024) Steel Takeoff + Budget + Excel XML
const RT = require("../rebar_takeoff.js");
const tkSteel = RT.computeBuildingTakeoff({
  model, dim: "3d", design: des,
  memMat: compiled.memMat, memSec: compiled.memSec,
  memDesignKind: compiled.memDesignKind, memReleases: compiled.memReleases,
  areaMat: compiled.areaMat, areaSec: compiled.areaSec,
  yjkModel: proj
});
const stTk = tkSteel.steelTakeoff;
check("Steel takeoff itemized connection breakdown (JD/CJ/ZC/ZJ) > 0", stTk && stTk.hasSteel && stTk.connActualKg > 0 && stTk.connBreakdown.beamCol.weightKg > 0 && stTk.connBreakdown.colBase.weightKg > 0);
check("Steel takeoff HS bolts & anchor bolts & studs populated", stTk.bolts.hsTotal > 0 && stTk.bolts.anchorTotal > 0 && stTk.studCount > 0 && stTk.bolts.hsByDia.length > 0);
check("Steel takeoff net-length deduction saves steel vs centerline", stTk.deductionSavedKg > 0 && stTk.netSteelTon < stTk.centerlineSteelTon);
check("Budget includes steel BOQ + C30 composite deck concrete + slab rebar", tkSteel.budget && tkSteel.budget.totalDirectYuan > 0 && tkSteel.budget.steelSharePct > 50 && tkSteel.totals.concNetVolM3 > 0 && tkSteel.totals.formworkAreaM2 === 0);
const xmlOut = RT.exportExcelXML(tkSteel);
check("Excel XML exports steel member/connection and bolt worksheets", xmlOut.includes("钢构构件与节点明细") && xmlOut.includes("高强螺栓与锚栓统计"));

console.log(`\n=== SUMMARY: ${pass} PASS, ${fail} FAIL ===`);
if (fail > 0) { process.exit(1); }
