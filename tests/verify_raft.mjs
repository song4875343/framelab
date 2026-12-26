/* FrameLab 筏板基础模块综合验收测试（严格对齐《筏板基础模块规划.md》D1/D2 验收标准） */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FL = require(path.join(ROOT, "headless.js"));
const RF = FL.FrameRaft;

let passCount = 0, failCount = 0;
function check(name, fn) {
  try {
    const info = fn();
    passCount++;
    console.log("  PASS " + name + (info ? "  [" + info + "]" : ""));
  } catch (err) {
    failCount++;
    console.error("  FAIL " + name + " -> " + (err && err.message ? err.message : err));
  }
}

console.log("## 1. 模块加载与 UI 接入检查");
check("headless.js 零 DOM 导出 FrameRaft 核心引擎", () => {
  assert.ok(RF && typeof RF.createFoundation === "function" && typeof RF.solveRaft === "function");
  return "ver=" + RF.version;
});

check("index.html 已接入顶部「筏板」菜单、专属工具条、6步面板与舞台画布", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf-8");
  assert.ok(html.includes('data-menu="raft"'));
  assert.ok(html.includes('data-rib="raft"'));
  assert.ok(html.includes('id="pane-raft"'));
  assert.ok(html.includes('id="raftStage"'));
  assert.ok(html.includes('<script src="raft_model.js"></script>'));
  assert.ok(html.includes('<script src="raft_ui.js"></script>'));
  assert.ok(html.includes('foundation:'));
});

console.log("\n## 2. D1 验收：9m×9m 柱网 3×3 跨、自动外包外挑 1m、h=1000、k=20000 静力平衡");
let fndD1 = null;
let resD1 = null;
check("构建 3×3 跨 9m 柱网并自动外包外挑 1m（29m×29m），强制柱底为节点划分网格", () => {
  fndD1 = RF.createFoundation({
    params: { conc: "C35", rebar: "HRB400", k: 20000, fak: 180, embedDepth: 2.0, includeSelfWeight: false, overburden: 0 }
  });
  const pts = [];
  let idx = 1;
  for (let iy = 0; iy < 4; iy++) {
    for (let ix = 0; ix < 4; ix++) {
      pts.push({
        id: "C" + idx++, label: "柱 C" + idx, kind: "col",
        x: ix * 9, y: iy * 9, bx: 0.6, by: 0.6,
        cases: { D: { N: 1500, Mx: 0, My: 0, Vx: 0, Vy: 0 }, L: { N: 300, Mx: 0, My: 0, Vx: 0, Vy: 0 } }
      });
    }
  }
  fndD1.loads.superPoints = pts;
  const raft = RF.autoOutlineFromLoads(fndD1, 1.0, { h: 1.0 });
  assert.ok(raft);
  const bb = RF.polyBBox(raft.pts);
  assert.ok(Math.abs(bb.w - 29.0) < 1e-6 && Math.abs(bb.h - 29.0) < 1e-6, "尺寸应为 29m×29m");
  const mr = RF.generateMesh(fndD1, { size: 1.5 });
  assert.ok(mr.ok);
  Object.values(mr.mesh.colNodeMap).forEach((m) => assert.ok(m.dist < 1e-4, "柱底点必须强制为节点"));
  return `nodes=${mr.mesh.stats.nNodes}, elems=${mr.mesh.stats.nElems}, A=${mr.mesh.stats.totalArea}m²`;
});

check("总基底反力 = 总荷载（误差 < 0.5%）且均布柱荷载下平均反力 ≈ ΣN/A（误差 < 5%）", () => {
  resD1 = RF.solveRaft(fndD1);
  assert.ok(resD1.ok, resD1.error || "求解失败");
  const sls = resD1.combos.SLS.data;
  const expectedN = 16 * (1500 + 300); // 28800 kN
  assert.ok(Math.abs(sls.sumLoad - expectedN) < 1.0, `ΣLoad=${sls.sumLoad} != ${expectedN}`);
  assert.ok(sls.eqErrPct < 0.5, `平衡误差 ${sls.eqErrPct}% 超过 0.5%`);
  const avgExpected = expectedN / (29 * 29);
  const avgErrPct = Math.abs(resD1.verifications.bearing.pkAvg - avgExpected) / avgExpected * 100;
  assert.ok(avgErrPct < 5.0, `平均反力误差 ${avgErrPct.toFixed(2)}% >= 5%`);
  return `ΣN=${sls.sumLoad}kN, ΣR=${sls.sumRTotal}kN, err=${sls.eqErrPct}%, avgPk=${resD1.verifications.bearing.pkAvg}kPa`;
});

console.log("\n## 3. D2 验收：对称模型结果云图对称性 + 剖切线 + 规范验算 + 配筋出图");
check("对称模型四个象限精确对称单元位移、反力、弯矩完全对称（误差 < 0.1%）", () => {
  const md = fndD1.mesh.data;
  const slsElems = resD1.combos.SLS.data.elems;
  const ulsElems = resD1.combos.ULS.data.elems;
  // 中心为 (13.5, 13.5)，找距 (3.75, 3.75) 及其四象限精确镜像点最近的单元
  const findClosest = (x, y) => {
    let best = -1, bd = Infinity;
    md.elems.forEach((e, idx) => { const d = Math.hypot(e.cx - x, e.cy - y); if (d < bd) { bd = d; best = idx; } });
    return best;
  };
  const i1 = findClosest(3.75, 3.75), i2 = findClosest(23.25, 3.75), i3 = findClosest(3.75, 23.25), i4 = findClosest(23.25, 23.25);
  assert.ok(i1 >= 0 && i2 >= 0 && i3 >= 0 && i4 >= 0);
  const ws = [slsElems[i1].w, slsElems[i2].w, slsElems[i3].w, slsElems[i4].w];
  const pks = [slsElems[i1].pk, slsElems[i2].pk, slsElems[i3].pk, slsElems[i4].pk];
  const mxs = [ulsElems[i1].mx, ulsElems[i2].mx, ulsElems[i3].mx, ulsElems[i4].mx];
  const spread = (arr) => (Math.max(...arr) - Math.min(...arr)) / Math.max(1e-6, Math.abs(arr[0])) * 100;
  assert.ok(spread(ws) < 0.1, `沉降不对称: ${ws}`);
  assert.ok(spread(pks) < 0.1, `反力不对称: ${pks}`);
  assert.ok(spread(mxs) < 0.1, `弯矩不对称: ${mxs}`);
  return `w=${ws[0].toFixed(3)}mm, pk=${pks[0].toFixed(2)}kPa, mx=${mxs[0].toFixed(2)}kN·m/m, spread<0.1%`;
});

check("规范验算（承载力/偏心距/冲切/受剪/抗浮/沉降）与配筋归并/SVG/计算书导出", () => {
  const v = resD1.verifications;
  assert.ok(v.bearing.fa > 200, "深宽修正 fa 应大于 fak");
  assert.ok(Math.abs(v.eccentricity.ex) < 0.01 && Math.abs(v.eccentricity.ey) < 0.01, "对称模型偏心距应接近 0");
  assert.equal(v.punching.rows.length, 16);
  assert.equal(v.shear.rows.length, 16);
  const cut = RF.sampleSectionCut(fndD1, -1, 13.5, 28, 13.5, "SLS", 30);
  assert.ok(cut && cut.samples.length >= 20);
  const gr = resD1.rebar.grouped;
  assert.ok(gr && gr.base.xBot.text && gr.base.yBot.text);
  const svg = RF.exportRebarSVG(fndD1);
  assert.ok(svg.includes("<svg") && svg.includes("筏板基础平面配筋图"));
  const htmlBrief = RF.exportCalcBookHTML(fndD1, "brief");
  const htmlDetail = RF.exportCalcBookHTML(fndD1, "detail");
  assert.ok(htmlBrief.includes("简洁版") && htmlDetail.includes("逐柱冲切验算明细"));
  return `fa=${v.bearing.fa}kPa, punchMax=${v.punching.maxRatio}, baseRebar=${gr.base.xBot.text}`;
});

console.log("\n## 4. 局部构件（柱墩/加厚区/集水坑/开洞/地基梁/桩/分区k）与模型检查规则");
check("柱墩、局部加厚、集水坑、板洞、分区 k、地基梁与布桩均可正常参与网格与求解", () => {
  const fnd2 = RF.createFoundation({ params: { conc: "C35", k: 20000, includeSelfWeight: true, overburden: 10 } });
  fnd2.loads.superPoints = [
    { id: "C1", label: "柱 C1", kind: "col", x: 0, y: 0, bx: 0.5, by: 0.5, cases: { D: { N: 1000, Mx: 20, My: 0, Vx: 0, Vy: 0 } } },
    { id: "C2", label: "柱 C2", kind: "col", x: 6, y: 0, bx: 0.5, by: 0.5, cases: { D: { N: 1000, Mx: 0, My: 0, Vx: 0, Vy: 0 } } },
    { id: "C3", label: "柱 C3", kind: "col", x: 0, y: 6, bx: 0.5, by: 0.5, cases: { D: { N: 1000, Mx: 0, My: 0, Vx: 0, Vy: 0 } } },
    { id: "C4", label: "柱 C4", kind: "col", x: 6, y: 6, bx: 0.5, by: 0.5, cases: { D: { N: 1000, Mx: 0, My: 0, Vx: 0, Vy: 0 } } }
  ];
  const r = RF.autoOutlineFromLoads(fnd2, 1.0, { h: 0.8 });
  r.holes.push({ id: "H1", pts: RF.rectPoly(2.5, 2.5, 3.5, 3.5) });
  fnd2.piers.push({ id: "PD1", name: "柱墩 PD1", x: 0, y: 0, bx: 2.0, by: 2.0, hd: 0.4, dir: "down", slope: true });
  fnd2.sumps.push({ id: "JS1", name: "集水坑 JS1", x: 5.0, y: 5.0, lx: 1.0, ly: 1.0, depth: 1.0, wallT: 0.25 });
  fnd2.kZones.push({ id: "KZ1", name: "高刚度区", pts: RF.rectPoly(-1, -1, 3, 3), k: 35000 });
  fnd2.beams.push({ id: "DL1", name: "地基梁 DL1", x1: 0, y1: 0, x2: 6, y2: 0, b: 0.5, h: 1.0, dir: "up" });
  fnd2.piles.push({ id: "P1", name: "桩 P1", kind: "pile", x: 0, y: 0, d: 0.6, L: 18, Ra: 1500, Rta: 500, Kp: 80000 });

  const sr = RF.solveRaft(fnd2);
  assert.ok(sr.ok, sr.error);
  assert.ok(sr.combos.SLS.data.eqErrPct < 0.5);
  assert.equal(sr.verifications.pierBearing.rows.length, 1);
  assert.equal(sr.verifications.piles.count, 1);
  return `elems=${fnd2.mesh.data.stats.nElems}, eqErr=${sr.combos.SLS.data.eqErrPct}%, pileNp=${sr.verifications.piles.rows[0].Np}kN`;
});

check("模型检查规则：柱不在筏板内=错误，k<=0=错误，板厚<400mm=警告", () => {
  const fndBad = RF.createFoundation({ params: { k: 0 } });
  fndBad.rafts.push({ id: "R1", name: "R1", pts: RF.rectPoly(0, 0, 4, 4), h: 0.3, zBottom: -2, holes: [] });
  fndBad.loads.superPoints = [{ id: "C1", label: "柱 C1", kind: "col", x: 10, y: 10, bx: 0.5, by: 0.5, cases: { D: { N: 500 } } }];
  const chk = RF.checkModel(fndBad);
  assert.ok(!chk.ok && chk.nErr >= 2 && chk.nWarn >= 1);
  const codes = chk.items.map((x) => x.code);
  assert.ok(codes.includes("RF-02") && codes.includes("RF-05") && codes.includes("RF-07"));
  return `codes=${codes.join(",")}`;
});

console.log("\n## 5. 上部 YJK 模型反力自动读取 + .framelab.json 快照往返");
check("从 YJK 2 层框架模型一键提取柱底反力，ΣN 与上部总反力误差 < 0.1%，且快照往返完整", () => {
  const proj = FL.FrameYJK.normalizeProject({
    axes: {
      x: [{ label: "1", pos: 0 }, { label: "2", pos: 6 }, { label: "3", pos: 12 }],
      y: [{ label: "A", pos: 0 }, { label: "B", pos: 6 }, { label: "C", pos: 12 }]
    },
    stdFloors: [{ id: "SF1", name: "标准层1", nodes: [], columns: [], beams: [], walls: [], braces: [], slabs: [] }],
    storyAssembly: [
      { id: "F1", name: "1F", stdFloorId: "SF1", h: 3.6 },
      { id: "F2", name: "2F", stdFloorId: "SF1", h: 3.6 }
    ]
  });
  const sf = proj.stdFloors[0];
  ["1", "2", "3"].forEach((x) => {
    ["A", "B", "C"].forEach((y) => FL.addColAtAxis(proj, sf, x, y, { sec: "500x500", mat: "C35" }));
  });
  ["A", "B", "C"].forEach((y) => FL.addBeamByAxis(proj, sf, "1", y, "3", y, { sec: "300x600", mat: "C30" }));
  ["1", "2", "3"].forEach((x) => FL.addBeamByAxis(proj, sf, x, "A", x, "C", { sec: "300x550", mat: "C30" }));
  FL.FrameYJK.autoDetectSlabs(sf, { t: 0.12, loads: { D: -5.0, L: -2.0 } });

  const pipe = FL.runPipeline(proj, { autoWind: false, runSpectrum: false, runDesign: false, runOverall: false });
  assert.ok(pipe && pipe.ok && pipe.caseAnas && pipe.caseAnas.D, "上部模型求解失败");

  const fnd3 = RF.createFoundation();
  const ex = RF.extractSuperLoads(fnd3, {
    model: pipe.state.model, caseAna: pipe.caseAnas, memSec: pipe.state.memSec, areaSec: pipe.state.areaSec, yjkProject: proj
  });
  assert.ok(ex.ok && ex.count === 9, `提取柱点数=${ex.count}`);
  assert.ok(ex.diffPct < 0.1, `反力总和偏差=${ex.diffPct}%`);
  RF.autoOutlineFromLoads(fnd3, 1.0, { h: 0.9 });
  const sr3 = RF.solveRaft(fnd3);
  assert.ok(sr3.ok && sr3.combos.SLS.data.eqErrPct < 0.5);

  const snap = FL.toSnapshot(Object.assign({}, pipe.state, { foundation: fnd3 }));
  assert.ok(snap.foundation && snap.foundation.rafts.length === 1 && snap.foundation.loads.superPoints.length === 9);
  const restored = RF.createFoundation(snap.foundation);
  const sr4 = RF.solveRaft(restored);
  assert.ok(sr4.ok && Math.abs(sr4.summary.maxW_mm - sr3.summary.maxW_mm) < 1e-4);
  return `cols=${ex.count}, ΣN=${ex.sumN}kN, diff=${ex.diffPct}%, maxW=${sr3.summary.maxW_mm}mm`;
});

console.log("\n## 6. SAFE 板带设计、连通域附加筋、实配裂缝迭代、策略切换与 CSV/计算书增强");
check("自动划分 SAFE 柱上板带与跨中板带，沿程宽度积分弯矩与实配包络完整", () => {
  const strips = RF.autoGenerateStrips(fndD1);
  assert.ok(strips.length >= 10, `3×3柱网应生成不少于10条板带，实际=${strips.length}`);
  const hasColX = strips.some((s) => s.dir === "X" && s.kind === "column");
  const hasMidX = strips.some((s) => s.dir === "X" && s.kind === "middle");
  const hasColY = strips.some((s) => s.dir === "Y" && s.kind === "column");
  assert.ok(hasColX && hasMidX && hasColY, "应同时包含 X/Y 柱上板带与跨中板带");
  const sRes = fndD1.results.rebar.strips;
  assert.equal(sRes.length, strips.length);
  sRes.forEach((s) => {
    assert.ok(s.stations.length >= 10, `板带 ${s.id} 站点数不足`);
    assert.ok(s.botSpec && s.botSpec.text && s.topSpec && s.topSpec.text);
  });
  return `strips=${sRes.length}, first=${sRes[0].name} M底max=${sRes[0].maxMBot}kN·m/m ${sRes[0].botSpec.text}`;
});

check("连通域附加筋分区（含锚固外延 la）、钢筋用量统计、峰值削峰与策略切换（minRho/optimal/custom）", () => {
  // 切换为 minRho 策略，确保产生多个独立柱下附加筋连通域
  fndD1.rebarPlan.strategy = "minRho";
  const rMin = RF.recomputeRebar(fndD1);
  assert.ok(rMin && rMin.grouped && rMin.grouped.steelSummary);
  assert.ok(rMin.grouped.steelSummary.totalTon > 0 && rMin.grouped.steelSummary.kgPerSqm > 0);
  if (rMin.grouped.addZones.length) {
    const z0 = rMin.grouped.addZones[0];
    assert.ok(z0.la >= 0.5 && z0.barLength > 0 && z0.extBbox && z0.weightKg > 0);
  }
  // 验证总钢量最优策略
  fndD1.rebarPlan.strategy = "optimal";
  const rOpt = RF.recomputeRebar(fndD1);
  assert.ok(rOpt.grouped.steelSummary.totalKg <= rMin.grouped.steelSummary.totalKg + 50,
    `optimal (${rOpt.grouped.steelSummary.totalKg}kg) 不应显著高于 minRho (${rMin.grouped.steelSummary.totalKg}kg)`);
  // 验证峰值削峰开关可正常运行
  fndD1.rebarPlan.peakReduction = true;
  const rPeak = RF.recomputeRebar(fndD1);
  assert.ok(rPeak.maxAs.xBot <= rOpt.maxAs.xBot + 1e-3 && rPeak.maxAs.xTop <= rOpt.maxAs.xTop + 1e-3);
  // 验证自定义通长策略与实配/富余差值字段
  fndD1.rebarPlan.peakReduction = false;
  fndD1.rebarPlan.strategy = "custom";
  fndD1.rebarPlan.customBase = {
    xBot: { dia: 14, spacing: 200 }, yBot: { dia: 14, spacing: 200 },
    xTop: { dia: 12, spacing: 200 }, yTop: { dia: 12, spacing: 200 }
  };
  const rCust = RF.recomputeRebar(fndD1);
  assert.equal(rCust.grouped.base.xBot.text, "C14@200");
  assert.ok(rCust.elems[0].asProvXBot >= rCust.grouped.base.xBot.area - 0.1);
  assert.ok(isFinite(rCust.elems[0].marginXBot));
  return `opt=${rOpt.grouped.steelSummary.totalTon}t (${rOpt.grouped.steelSummary.kgPerSqm}kg/m²), addZones=${rCust.grouped.addZones.length}, wmax=${rCust.grouped.crackMax}mm`;
});

check("剖切线配筋双曲线字段、增强 SVG/CSV/计算书导出与板带序列化往返", () => {
  const cut = RF.sampleSectionCut(fndD1, -1, 13.5, 28, 13.5, "ENV_ULS", 24);
  assert.ok(cut && cut.samples.length >= 15);
  assert.ok(cut.samples[0].asXBot > 0 && cut.samples[0].asProvXBot > 0);
  const csv = RF.exportRebarCSV(fndD1);
  assert.ok(csv.includes("SAFE 设计板带") && csv.includes("逐网格单元配筋明细") && csv.includes("单位含钢量"));
  const htmlDetail = RF.exportCalcBookHTML(fndD1, "detail");
  assert.ok(htmlDetail.includes("SAFE 设计板带") && htmlDetail.includes("钢筋用量统计") && htmlDetail.includes("代表单元"));
  const ser = RF.serializeFoundation(fndD1);
  assert.equal(ser.strips.length, fndD1.strips.length);
  const restored = RF.createFoundation(ser);
  assert.equal(restored.strips.length, fndD1.strips.length);
  return `cutPts=${cut.samples.length}, csvBytes=${csv.length}, stripsSaved=${ser.strips.length}`;
});

console.log("\n## 7. 非线性脱空、变基床系数、柱刚域、上部刚度、开裂挠度、全冲切体系、地基梁配筋与 DXF 双向交互");
check("基底只压不拉脱空迭代、高水位局部抗浮与 ULS_AF 反向受弯包络", () => {
  const fndNL = RF.createFoundation({
    params: {
      conc: "C35", k: 20000, zBottom: -3.0, waterLevel: -0.5,
      includeSelfWeight: true, includeBuoyancy: true, noTensionSoil: true
    }
  });
  fndNL.loads.superPoints = [
    { id: "C1", label: "柱 C1", kind: "col", x: 0, y: 0, bx: 0.6, by: 0.6, cases: { D: { N: 400, Mx: 0, My: 0 }, Wx: { N: -350, Mx: 0, My: 1800 } } },
    { id: "C2", label: "柱 C2", kind: "col", x: 8, y: 0, bx: 0.6, by: 0.6, cases: { D: { N: 400, Mx: 0, My: 0 }, Wx: { N: 350, Mx: 0, My: 1800 } } },
    { id: "C3", label: "柱 C3", kind: "col", x: 0, y: 8, bx: 0.6, by: 0.6, cases: { D: { N: 400, Mx: 0, My: 0 }, Wx: { N: -350, Mx: 0, My: 1800 } } },
    { id: "C4", label: "柱 C4", kind: "col", x: 8, y: 8, bx: 0.6, by: 0.6, cases: { D: { N: 400, Mx: 0, My: 0 }, Wx: { N: 350, Mx: 0, My: 1800 } } }
  ];
  RF.autoOutlineFromLoads(fndNL, 1.0, { h: 0.8 });
  const sr = RF.solveRaft(fndNL);
  assert.ok(sr.ok, sr.error);
  assert.ok(sr.combos.AF && sr.combos.ULS_AF, "应生成抗浮组合 AF 与反向受弯 ULS_AF");
  assert.ok(sr.nonlinear.upliftCombos.length >= 1, "强倾覆/水浮力工况应触发只压不拉脱空迭代");
  const minPkWx = Math.min(...sr.combos.ULS_WX.data.pNodes);
  assert.ok(minPkWx >= -0.5, `脱空迭代后不应有显著受拉反力，实际 minPk=${minPkWx}`);
  assert.ok(sr.verifications.crackedDeflection && sr.verifications.crackedDeflection.maxWCracked >= 0);
  return `upliftCombos=${sr.nonlinear.upliftCombos.length}, minPkWx=${minPkWx.toFixed(2)}kPa, Kw=${sr.verifications.antiFloat.Kw}`;
});

check("柱下刚域分布荷载 + 上部结构刚度共同作用 + 分层总和法变基床系数试算 + 长期开裂挠度", () => {
  const fndAdv = RF.createFoundation({
    params: {
      conc: "C35", k: 20000, Es: 12.0, znDepth: 15.0,
      colRigidZone: true, varSubgradeK: true, considerSuperStiff: true, includeSelfWeight: true
    }
  });
  fndAdv.loads.superPoints = [
    { id: "C1", label: "柱 C1", kind: "col", x: 0, y: 0, bx: 0.8, by: 0.8, cases: { D: { N: 1800 }, L: { N: 400 } } },
    { id: "C2", label: "柱 C2", kind: "col", x: 7, y: 0, bx: 0.8, by: 0.8, cases: { D: { N: 2200 }, L: { N: 500 } } },
    { id: "C3", label: "柱 C3", kind: "col", x: 0, y: 7, bx: 0.8, by: 0.8, cases: { D: { N: 1800 }, L: { N: 400 } } },
    { id: "C4", label: "柱 C4", kind: "col", x: 7, y: 7, bx: 0.8, by: 0.8, cases: { D: { N: 2200 }, L: { N: 500 } } }
  ];
  RF.autoOutlineFromLoads(fndAdv, 1.0, { h: 0.9 });
  RF.generateMesh(fndAdv, { size: 1.0 });
  const sr = RF.solveRaft(fndAdv);
  assert.ok(sr.ok, sr.error);
  const vk = sr.nonlinear.varSubgradeK;
  assert.ok(vk.enabled && vk.iterations >= 1 && vk.kMax >= vk.kMin && vk.kMin > 0);
  assert.ok(sr.verifications.settlement.maxLayeredW > 0);
  assert.ok(sr.verifications.crackedDeflection.maxWCracked > sr.verifications.settlement.maxW * 0.9);
  return `varK=${vk.kMin}~${vk.kMax}kN/m³ (${vk.iterations}次), wEl=${sr.verifications.settlement.maxW}mm, wCr=${sr.verifications.crackedDeflection.maxWCracked}mm`;
});

check("洞口周长扣除、双柱联合冲切、柱墩二次冲切、桩冲切、抗冲切箍筋设计与地基梁配筋", () => {
  const fndChk = RF.createFoundation({ params: { conc: "C30", k: 20000, includeSelfWeight: true } });
  // 放置两根近距重荷载柱触发双柱联合冲切与超限抗冲切箍筋，并加板洞、柱墩、桩、地基梁
  fndChk.loads.superPoints = [
    { id: "C1", label: "柱 C1", kind: "col", x: 2.0, y: 3.0, bx: 0.5, by: 0.5, cases: { D: { N: 4500, Mx: 120, My: 0 } } },
    { id: "C2", label: "柱 C2", kind: "col", x: 3.0, y: 3.0, bx: 0.5, by: 0.5, cases: { D: { N: 4500, Mx: 0, My: 0 } } },
    { id: "W1", label: "墙 W1", kind: "wall", x: 8.0, y: 3.0, bx: 0.3, by: 1.2, cases: { D: { N: 2000 } } }
  ];
  const r = RF.autoOutlineFromLoads(fndChk, 1.5, { h: 0.6 });
  r.holes.push({ id: "H1", pts: RF.rectPoly(1.0, 1.4, 2.0, 2.2) }); // 近 C1 板洞
  fndChk.piers.push({ id: "PD1", name: "柱墩 PD1", x: 8.0, y: 3.0, bx: 1.8, by: 2.2, hd: 0.4, dir: "down" });
  fndChk.piles.push({ id: "P1", name: "桩 P1", kind: "pile", x: 2.0, y: 3.0, d: 0.6, L: 18, Ra: 2000, Rta: 600, Kp: 90000 });
  fndChk.beams.push({ id: "DL1", name: "地基梁 DL1", x1: 2.0, y1: 3.0, x2: 8.0, y2: 3.0, b: 0.5, h: 1.0, dir: "up" });

  const sr = RF.solveRaft(fndChk);
  assert.ok(sr.ok, sr.error);
  const v = sr.verifications;
  const c1 = v.punching.rows.find((x) => x.id === "C1");
  assert.ok(c1.umHoleDeduct > 0, "C1 近板洞应扣除冲切周长 umHoleDeduct");
  assert.ok(c1.stirrup && c1.stirrup.needed && c1.stirrup.Asvu_mm2 > 0, "C1 超限应输出抗冲切箍筋/栓钉设计");
  assert.ok(v.groupPunching.rows.length >= 1, "近距双柱 C1+C2 应触发联合冲切验算");
  assert.equal(v.pierPunching.rows.length, 1, "应输出柱墩外缘二次冲切验算");
  assert.equal(v.pilePunching.rows.length, 1, "应输出桩对筏板冲切验算");
  assert.equal(v.beamDesign.rows.length, 1, "应输出地基梁内力与配筋设计");
  assert.ok(v.beamDesign.rows[0].botSpec && v.beamDesign.rows[0].stirrupSpec);
  return `holeDeduct=${c1.umHoleDeduct}m, group=${v.groupPunching.rows.length}, pierP=${v.pierPunching.maxRatio}, pileP=${v.pilePunching.maxRatio}, beam=${v.beamDesign.rows[0].botSpec}`;
});

check("交互式编辑/删除附加筋区实时重算差值 + 分层 CAD DXF 导出与 DXF 轮廓导入（mm自动转m）", () => {
  // 删除或缩小一个附加筋分区，验证实时重算配筋差值与手动附加筋生效
  fndD1.rebarPlan.strategy = "minRho";
  const r0 = RF.recomputeRebar(fndD1);
  if (r0.grouped.addZones.length) {
    const targetId = r0.grouped.addZones[0].id;
    fndD1.rebarPlan.userZoneEdits = { [targetId]: { deleted: true } };
    const rDel = RF.recomputeRebar(fndD1);
    assert.ok(rDel.grouped.deficitElemCount > 0, "删除附加筋区后应检测到配筋不足单元");
    fndD1.rebarPlan.userZoneEdits = {};
    RF.recomputeRebar(fndD1);
  }
  fndD1.rebarPlan.manualZones = [{ id: "MZ1", key: "asXBot", dir: "X", dia: 20, spacing: 150, bbox: { minX: 0, maxX: 5, minY: 0, maxY: 4, w: 5, h: 4 } }];
  const rMan = RF.recomputeRebar(fndD1);
  assert.ok(rMan.grouped.addZones.some((z) => z.id === "MZ1" && z.tag === "C20@150"));

  // 分层 DXF 施工图导出
  const dxf = RF.exportRebarDXF(fndD1);
  assert.ok(dxf.includes("RAFT_OUTLINE") && dxf.includes("RAFT_REBAR_BOT") && dxf.includes("RAFT_STRIP") && dxf.includes("EOF"));

  // DXF 轮廓导入（含 mm 单位外轮廓 + 内板洞 LWPOLYLINE）
  const sampleDXF = [
    "0", "SECTION", "2", "ENTITIES",
    "0", "LWPOLYLINE", "8", "RAFT",
    "10", "0", "20", "0", "10", "12000", "20", "0", "10", "12000", "20", "10000", "10", "0", "20", "10000",
    "0", "LWPOLYLINE", "8", "HOLE",
    "10", "4000", "20", "4000", "10", "6000", "20", "4000", "10", "6000", "20", "6000", "10", "4000", "20", "6000",
    "0", "ENDSEC", "0", "EOF"
  ].join("\n");
  const fndImp = RF.createFoundation();
  const imp = RF.importOutlineFromDXF(fndImp, sampleDXF);
  assert.ok(imp.ok && imp.scale === 0.001 && fndImp.rafts.length === 1 && fndImp.rafts[0].holes.length === 1);
  const bb = RF.polyBBox(fndImp.rafts[0].pts);
  assert.ok(Math.abs(bb.w - 12.0) < 1e-4 && Math.abs(bb.h - 10.0) < 1e-4);
  return `dxfBytes=${dxf.length}, impSize=${bb.w}x${bb.h}m, holes=${fndImp.rafts[0].holes.length}`;
});

console.log("\n## 8. 异形筏板非结构化网格（RaftMesher: all-quad / quad-dominant）与 3 节点三角形全链路兼容验收");
check("L形凹多边形筏板自动启用 RaftMesher (all-quad)，含自重/覆土/水浮力求解与配筋零 NaN", () => {
  const fL = RF.createFoundation({
    params: { conc: "C35", rebar: "HRB400", k: 20000, fak: 180, embedDepth: 2.0, zBottom: -2.0, waterLevel: -1.0, includeSelfWeight: true, overburden: 10 }
  });
  fL.rafts = [{ id: "R1", pts: [[0, 0], [18, 0], [18, 9], [9, 9], [9, 18], [0, 18]], holes: [], h: 0.8, zBottom: -2.0, conc: "C35" }];
  fL.loads.superPoints = [
    { id: "C1", x: 3, y: 3, bx: 0.6, by: 0.6, cases: { D: { N: 1200 }, L: { N: 300 } } },
    { id: "C2", x: 15, y: 3, bx: 0.6, by: 0.6, cases: { D: { N: 1200 }, L: { N: 300 } } },
    { id: "C3", x: 3, y: 15, bx: 0.6, by: 0.6, cases: { D: { N: 1200 }, L: { N: 300 } } },
    { id: "C4", x: 7, y: 7, bx: 0.6, by: 0.6, cases: { D: { N: 1500 }, L: { N: 400 } } }
  ];
  const mr = RF.generateMesh(fL, { size: 1.5 });
  assert.ok(mr.ok && mr.mesh.unstructured);
  assert.equal(mr.mesh.stats.nTris, 0, "自动异形模式应为全四边形 all-quad");
  assert.ok(mr.mesh.stats.areaErrPct < 0.5, "面积误差应 < 0.5%");
  const sr = RF.solveRaft(fL);
  assert.ok(sr.ok, sr.error || "L形求解失败");
  assert.ok(sr.combos.SLS.data.eqErrPct < 0.5, "L形平衡误差超限");
  assert.ok(sr.combos.SLS.data.elems.every((e) => Number.isFinite(e.w) && Number.isFinite(e.pk) && Number.isFinite(e.mx)));
  return `Q4=${mr.mesh.stats.nQuads}, minJ=${mr.mesh.stats.minJacobian}, eqErr=${sr.combos.SLS.data.eqErrPct}%`;
});

check("U形带洞口筏板 quad-dominant 混合网格（含原生3节点T3）荷载分摊/后处理/验算/配筋零 NaN", () => {
  const fU = RF.createFoundation({
    params: { conc: "C35", rebar: "HRB400", k: 20000, fak: 180, embedDepth: 2.0, zBottom: -2.0, waterLevel: -1.2, includeSelfWeight: true, overburden: 12 }
  });
  fU.rafts = [{
    id: "R1",
    pts: [[0, 0], [20, 0], [20, 14], [14, 14], [14, 6], [6, 6], [6, 14], [0, 14]],
    holes: [{ id: "H1", pts: [[8, 1.5], [12, 1.5], [12, 4.5], [8, 4.5]] }],
    h: 0.8, zBottom: -2.0, conc: "C35"
  }];
  fU.loads.superPoints = [
    { id: "C1", x: 3, y: 3, bx: 0.6, by: 0.6, cases: { D: { N: 1000 }, L: { N: 200 } } },
    { id: "C2", x: 17, y: 3, bx: 0.6, by: 0.6, cases: { D: { N: 1000 }, L: { N: 200 } } },
    { id: "C3", x: 3, y: 11, bx: 0.6, by: 0.6, cases: { D: { N: 1000 }, L: { N: 200 } } },
    { id: "C4", x: 17, y: 11, bx: 0.6, by: 0.6, cases: { D: { N: 1000 }, L: { N: 200 } } }
  ];
  fU.loads.extra = [{ id: "A1", type: "area", caseId: "L", q: 15, pts: [] }];
  const mr = RF.generateMesh(fU, { size: 1.5, mode: "quad-dominant" });
  assert.ok(mr.ok && mr.mesh.stats.nTris > 0, "quad-dominant 应产生原生 3 节点三角形");
  const sr = RF.solveRaft(fU);
  assert.ok(sr.ok, sr.error || "U形混合网格求解失败");
  assert.ok(sr.combos.SLS.data.eqErrPct < 0.5, "含T3混合网格平衡误差超限: " + sr.combos.SLS.data.eqErrPct);
  assert.ok(sr.combos.SLS.data.elems.every((e) => Number.isFinite(e.w) && Number.isFinite(e.pk) && Number.isFinite(e.kEff)));
  assert.ok(sr.rebar && Number.isFinite(sr.rebar.grouped.steelSummary.totalKg));
  return `Q4=${mr.mesh.stats.nQuads}, T3=${mr.mesh.stats.nTris}, eqErr=${sr.combos.SLS.data.eqErrPct}%, steel=${sr.rebar.grouped.steelSummary.totalKg}kg`;
});

console.log("\n========================================");
console.log(`结果：${passCount} PASS / ${failCount} FAIL`);
if (failCount > 0) process.exit(1);
