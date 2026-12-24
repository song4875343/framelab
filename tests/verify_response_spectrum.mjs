/* 综合验证：独立反应谱模块 response_spectrum.js（全面对齐 YJK：CQC 法 + SRSS 法）
 *   1. 解析基准校核：单自由度悬臂柱精确自然周期 T1 = 2π√(m/k)、基底剪力 V0 = α(T1)G、有效质量 100%、单阶 CQC ≡ SRSS；
 *   2. GB 50011 §5.1.5 设计反应谱曲线（多遇/设防/罕遇、阻尼比调整、罕遇 Tg+0.05s）与 CQC 耦联相关系数 ρ_jk 精确公式；
 *   3. 2D 多层框架：Guyan 凝聚、周期折减 ψT、全模态质量参与=100%、GB 50011 §5.2.5 最小剪重比放大（内力放大/位移不放大）；
 *   4. 3D 偏心不对称空间框架：密频平扭耦联模态下 CQC vs SRSS 显著差异、扭转周期比 Tt/T1、±5% 偶然偏心、双向地震(0.85)、竖向地震(0.65α)；
 *   5. 报表与导出：SVG 曲线、逐层 CQC/SRSS 对照表、WZQ.OUT 纯文本、HTML/Word 导出；
 *   6. index.html + overall_report.js + load_cases.js + design.js 端到端集成（界面按钮、工况/振型切换、地震组合自动注入与 10 章综合指标联动）。
 * 运行：node tests/verify_response_spectrum.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const FrameSolver = require(path.join(ROOT, "solver.js"));
const FrameResponseSpectrum = require(path.join(ROOT, "response_spectrum.js"));
const FrameOverallReport = require(path.join(ROOT, "overall_report.js"));

let nFail = 0;
function check(name, cond, detail) {
  if (cond) { console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}
function relErr(a, b) {
  return Math.abs(b) > 1e-12 ? Math.abs(a - b) / Math.abs(b) : Math.abs(a - b);
}

console.log("## 1. GB 50011 §5.1.5 反应谱曲线与 CQC 相关系数 ρ_jk 精确公式校核");
{
  const sp7 = FrameResponseSpectrum.spectrumParams({ seismicIntensity: "7", tg: 0.40, dampingRatio: 0.05 }, { seismicLevel: "frequent" });
  check("7度多遇 ζ=0.05 参数精确 (αmax=0.08, γ=0.9, η1=0.02, η2=1.0)",
    Math.abs(sp7.alphaMax - 0.08) < 1e-9 && Math.abs(sp7.gamma - 0.9) < 1e-9 &&
    Math.abs(sp7.eta1 - 0.02) < 1e-9 && Math.abs(sp7.eta2 - 1.0) < 1e-9);
  check("α(0)=0.45αmax, α(0.2)=αmax, α(0.8)=(0.4/0.8)^0.9*αmax",
    Math.abs(FrameResponseSpectrum.spectrumAlpha(0, sp7) - 0.036) < 1e-9 &&
    Math.abs(FrameResponseSpectrum.spectrumAlpha(0.2, sp7) - 0.08) < 1e-9 &&
    Math.abs(FrameResponseSpectrum.spectrumAlpha(0.8, sp7) - Math.pow(0.5, 0.9) * 0.08) < 1e-9);

  const spRare = FrameResponseSpectrum.spectrumParams({ seismicIntensity: "7", tg: 0.40, dampingRatio: 0.05 }, { seismicLevel: "rare" });
  check("7度罕遇 αmax=0.50 且 Tg 自动 +0.05s = 0.45s",
    Math.abs(spRare.alphaMax - 0.50) < 1e-9 && Math.abs(spRare.tg - 0.45) < 1e-9);

  const spSteel = FrameResponseSpectrum.spectrumParams({ seismicIntensity: "8", tg: 0.40, dampingRatio: 0.04 }, { seismicLevel: "frequent" });
  check("钢结构 ζ=0.04 阻尼调整系数 η2 > 1.0", spSteel.eta2 > 1.05 && spSteel.eta2 < 1.10, `η2=${spSteel.eta2.toFixed(4)}`);

  const rhoSelf = FrameResponseSpectrum.cqcRho(0.8, 0.8, 0.05, 0.05);
  const rhoSymA = FrameResponseSpectrum.cqcRho(0.8, 0.76, 0.05, 0.05);
  const rhoSymB = FrameResponseSpectrum.cqcRho(0.76, 0.8, 0.05, 0.05);
  const r = 0.76 / 0.8, z = 0.05;
  const rhoExact = (8 * z * z * (1 + r) * Math.pow(r, 1.5)) / (Math.pow(1 - r * r, 2) + 4 * z * z * r * Math.pow(1 + r, 2));
  const rhoFar = FrameResponseSpectrum.cqcRho(1.0, 0.3, 0.05, 0.05);
  check("CQC 相关系数 ρ(T,T)=1.0，对称性精确，解析公式误差 <1e-12",
    Math.abs(rhoSelf - 1.0) < 1e-12 && Math.abs(rhoSymA - rhoSymB) < 1e-12 &&
    Math.abs(rhoSymA - rhoExact) < 1e-12 && rhoFar < 0.02,
    `ρ(0.8,0.76)=${rhoSymA.toFixed(4)}, ρ(1.0,0.3)=${rhoFar.toFixed(4)}`);
}

console.log("## 2. 单自由度悬臂柱精确解析基准校核（周期 T1、基底剪力 V0、单阶 CQC≡SRSS）");
{
  // 高度 H=4m，EI=150000 kN·m²，大 EA & 大 GA（忽略剪切与轴向变形，纯 Euler-Bernoulli 悬臂 k = 3EI/H³）
  const H = 4.0, EI = 150000, EA = 1e10, GA = 1e11;
  const Wtop = 200.0; // kN，通过节点 D 荷载施加，柱截面积极小以消除自重干扰
  const model = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 2, x: 0, y: 0, z: H, bc: {} }
    ],
    members: [{ id: 1, a: 1, b: 2, L: H, type: "col" }],
    areas: [], cuts: []
  };
  const memSec = { 1: { type: "rect", b: 0.001, h: 0.001 } };
  const memMat = { 1: { label: "C30", E: 3e7, nu: 0.2 } };
  const memStiff = { 1: { EA, EI, GA } };
  const loadCaseStore = { D: { nodeLoads: { 2: { fz: -Wtop } }, memLoads: {}, areaLoads: {} } };
  const cfg = FrameOverallReport.defaultConfig({
    seismicIntensity: "7", tg: 0.40, dampingRatio: 0.05, periodFactor: 1.0,
    shearWeightAdj: false, eigenCount: 6
  });

  const rsCQC = FrameResponseSpectrum.run({
    solver: FrameSolver, model, memMat, memSec, memStiff, loadCaseStore,
    overallCfg: cfg, method: "CQC", NSUB: 4
  });
  const rsSRSS = FrameResponseSpectrum.run({
    solver: FrameSolver, model, memMat, memSec, memStiff, loadCaseStore,
    overallCfg: cfg, method: "SRSS", NSUB: 4
  });

  const kExact = 3 * EI / Math.pow(H, 3);
  const mExact = Wtop / 9.80665;
  const T1Exact = 2 * Math.PI * Math.sqrt(mExact / kExact);
  const alphaExact = FrameResponseSpectrum.spectrumAlpha(T1Exact, rsCQC.spectrum);
  const V0Exact = alphaExact * Wtop;
  const uExactMm = (V0Exact / kExact) * 1000;

  check("悬臂柱一阶周期 T1 与解析解 2π√(m/(3EI/H³)) 误差 < 0.2%",
    rsCQC.ok && relErr(rsCQC.summary.T1, T1Exact) < 0.002,
    `calc=${rsCQC.summary.T1.toFixed(5)}s vs exact=${T1Exact.toFixed(5)}s`);
  check("悬臂柱 X 向有效质量参与系数 = 100%",
    Math.abs(rsCQC.summary.cumMassX - 100) < 0.01, `cumMassX=${rsCQC.summary.cumMassX.toFixed(3)}%`);
  check("基底剪力 V0 与 α(T1)·G 解析解误差 < 0.2%",
    relErr(rsCQC.directions.Ex.baseShear, V0Exact) < 0.002,
    `calc=${rsCQC.directions.Ex.baseShear.toFixed(3)}kN vs exact=${V0Exact.toFixed(3)}kN`);
  check("柱顶弹性位移与 V0/k 解析解误差 < 0.2%",
    relErr(rsCQC.directions.Ex.stories[0].maxDispMm, uExactMm) < 0.002,
    `calc=${rsCQC.directions.Ex.stories[0].maxDispMm.toFixed(3)}mm vs exact=${uExactMm.toFixed(3)}mm`);
  check("单平动主模态下 CQC 与 SRSS 基底剪力完全一致",
    relErr(rsCQC.directions.Ex.baseShear, rsSRSS.directions.Ex.baseShear) < 1e-6);
}

console.log("## 3. 2D 三层两跨框架：周期折减、全模态质量=100%、GB 50011 §5.2.5 最小剪重比放大");
{
  // 构造 2D 三层两跨框架
  const bays = 2, stories = 3, W = 6, h = 3.6;
  const nodes = [], members = [];
  let nid = 1, mid = 1;
  const grid = [];
  for (let s = 0; s <= stories; s++) {
    grid[s] = [];
    for (let b = 0; b <= bays; b++) {
      const id = nid++;
      grid[s][b] = id;
      nodes.push({ id, x: b * W, y: 0, z: s * h, bc: s === 0 ? { ux: true, uz: true, ry: true } : {} });
    }
  }
  const memMat = {}, memSec = {};
  for (let s = 0; s < stories; s++) {
    for (let b = 0; b <= bays; b++) {
      const id = mid++;
      members.push({ id, a: grid[s][b], b: grid[s + 1][b], L: h, type: "col" });
      memMat[id] = { label: "C30", E: 3e7, nu: 0.2 };
      memSec[id] = { type: "rect", b: 0.45, h: 0.45 };
    }
  }
  for (let s = 1; s <= stories; s++) {
    for (let b = 0; b < bays; b++) {
      const id = mid++;
      members.push({ id, a: grid[s][b], b: grid[s][b + 1], L: W, type: "beam" });
      memMat[id] = { label: "C30", E: 3e7, nu: 0.2 };
      memSec[id] = { type: "rect", b: 0.25, h: 0.55 };
    }
  }
  const loadCaseStore = { D: { nodeLoads: {}, memLoads: {}, areaLoads: {} }, L: { nodeLoads: {}, memLoads: {}, areaLoads: {} } };
  members.forEach((m) => {
    if (m.type === "beam") {
      loadCaseStore.D.memLoads[m.id] = [{ type: "udl", q: -25 }];
      loadCaseStore.L.memLoads[m.id] = [{ type: "udl", q: -10 }];
    }
  });
  const model = { nodes, members, areas: [], cuts: [] };
  const cfgNoAdj = FrameOverallReport.defaultConfig({
    seismicIntensity: "7", tg: 0.40, dampingRatio: 0.05, periodFactor: 0.70,
    shearWeightAdj: false, shearWeightLim: 1.6, eigenCount: 18
  });
  const cfgAdj = Object.assign({}, cfgNoAdj, { shearWeightAdj: true, shearWeightLim: 8.0 }); // 刻意设高限值触发 §5.2.5 调整

  const rNoAdj = FrameResponseSpectrum.run({ solver: FrameSolver, model, memMat, memSec, loadCaseStore, overallCfg: cfgNoAdj, method: "CQC", NSUB: 3 });
  const rAdj = FrameResponseSpectrum.run({ solver: FrameSolver, model, memMat, memSec, loadCaseStore, overallCfg: cfgAdj, method: "CQC", NSUB: 3 });

  check("2D 三层框架求解成功，周期折减 T = 0.70 × Traw 精确",
    rNoAdj.ok && Math.abs(rNoAdj.modes[0].T - 0.70 * rNoAdj.modes[0].Traw) < 1e-9,
    `Traw=${rNoAdj.modes[0].Traw.toFixed(4)}s -> T=${rNoAdj.modes[0].T.toFixed(4)}s`);
  check("全模态累计 X 向有效质量参与系数 ≈ 100% 且满足 ≥ 90%",
    rNoAdj.summary.effMassOk && rNoAdj.summary.cumMassX > 99.5,
    `cumMassX=${rNoAdj.summary.cumMassX.toFixed(2)}%`);
  check("最小剪重比 §5.2.5 调整：剪力与杆件内力按限值放大，而弹性层间位移角保持未放大 (YJK标准)",
    rAdj.directions.Ex.baseShearWeightPct >= 7.99 &&
    rAdj.directions.Ex.ana.res.maxM > rNoAdj.directions.Ex.ana.res.maxM * 1.1 &&
    Math.abs(rAdj.directions.Ex.stories[0].maxDispMm - rNoAdj.directions.Ex.stories[0].maxDispMm) < 1e-6,
    `swRaw=${rNoAdj.directions.Ex.baseShearWeightPct.toFixed(2)}% -> swAdj=${rAdj.directions.Ex.baseShearWeightPct.toFixed(2)}%, disp保持=${rAdj.directions.Ex.stories[0].maxDispMm.toFixed(2)}mm`);
}

console.log("## 4. 3D 偏心空间框架：密频平扭耦联下 CQC vs SRSS 差异、Tt/T1、偶然偏心、双向/竖向地震");
{
  // 构造 3D 两层单跨偏心框架：一侧柱截面加大，制造显著质心-刚心偏心与密频平扭耦联！
  const Wx = 6.0, Wy = 6.0, h = 3.6, stories = 2;
  const nodes = [], members = [];
  const memMat = {}, memSec = {};
  let nid = 1, mid = 1;
  const g3 = [];
  for (let s = 0; s <= stories; s++) {
    g3[s] = {};
    for (let ix = 0; ix <= 1; ix++) {
      for (let iy = 0; iy <= 1; iy++) {
        const id = nid++;
        g3[s][`${ix}_${iy}`] = id;
        nodes.push({
          id, x: ix * Wx, y: iy * Wy, z: s * h,
          bc: s === 0 ? { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } : {}
        });
      }
    }
  }
  for (let s = 0; s < stories; s++) {
    for (let ix = 0; ix <= 1; ix++) {
      for (let iy = 0; iy <= 1; iy++) {
        const id = mid++;
        members.push({ id, a: g3[s][`${ix}_${iy}`], b: g3[s + 1][`${ix}_${iy}`], L: h, type: "col" });
        memMat[id] = { label: "C30", E: 3e7, nu: 0.2 };
        // 非对称刚度分布：iy=0 侧柱刚度明显大于 iy=1 侧，形成强烈 X-Rz 耦联
        memSec[id] = (iy === 0) ? { type: "rect", b: 0.65, h: 0.65 } : { type: "rect", b: 0.35, h: 0.35 };
      }
    }
  }
  for (let s = 1; s <= stories; s++) {
    [[`0_0`, `1_0`, Wx], [`0_1`, `1_1`, Wx], [`0_0`, `0_1`, Wy], [`1_0`, `1_1`, Wy]].forEach(([ka, kb, L]) => {
      const id = mid++;
      members.push({ id, a: g3[s][ka], b: g3[s][kb], L, type: "beam" });
      memMat[id] = { label: "C30", E: 3e7, nu: 0.2 };
      memSec[id] = { type: "rect", b: 0.30, h: 0.55 };
    });
  }
  const loadCaseStore = { D: { nodeLoads: {}, memLoads: {}, areaLoads: {} }, L: { nodeLoads: {}, memLoads: {}, areaLoads: {} } };
  // 偏心质量分布
  for (let s = 1; s <= stories; s++) {
    loadCaseStore.D.nodeLoads[g3[s]["0_1"]] = { fz: -160 };
    loadCaseStore.D.nodeLoads[g3[s]["1_1"]] = { fz: -140 };
    loadCaseStore.D.nodeLoads[g3[s]["0_0"]] = { fz: -80 };
    loadCaseStore.D.nodeLoads[g3[s]["1_0"]] = { fz: -80 };
  }
  const model = { nodes, members, areas: [], cuts: [] };
  const cfg3 = FrameOverallReport.defaultConfig({
    seismicIntensity: "8", tg: 0.40, dampingRatio: 0.05, periodFactor: 0.85,
    eccentricity: true, biSeismic: true, vertSeismic: true,
    shearWeightAdj: false, eigenCount: 15
  });

  const rs3CQC = FrameResponseSpectrum.run({ solver: FrameSolver, model, memMat, memSec, loadCaseStore, overallCfg: cfg3, method: "CQC", NSUB: 2 });
  const rs3SRSS = FrameResponseSpectrum.run({ solver: FrameSolver, model, memMat, memSec, loadCaseStore, overallCfg: cfg3, method: "SRSS", NSUB: 2 });

  check("3D 偏心框架求解成功，检出真扭转模态与周期比 Tt/T1",
    rs3CQC.ok && rs3CQC.is3D && rs3CQC.summary.Tt > 0 && rs3CQC.summary.periodRatio > 0,
    `T1=${rs3CQC.summary.T1.toFixed(4)}s(M${rs3CQC.summary.T1Mode}), Tt=${rs3CQC.summary.Tt.toFixed(4)}s(M${rs3CQC.summary.TtMode}), Tt/T1=${rs3CQC.summary.periodRatio.toFixed(3)}`);
  check("3D 双向有效质量参与系数均 ≥ 90%",
    rs3CQC.summary.cumMassX >= 90 && rs3CQC.summary.cumMassY >= 90,
    `X=${rs3CQC.summary.cumMassX.toFixed(1)}%, Y=${rs3CQC.summary.cumMassY.toFixed(1)}%`);

  // 检查平扭耦联下 CQC 与 SRSS 的真实差异（检查柱端位移/弯矩或基底剪力差异）
  const dCQC = rs3CQC.directions.Ex.stories[1].maxDispMm;
  const dSRSS = rs3SRSS.directions.Ex.stories[1].maxDispMm;
  const vDiffPct = Math.abs(rs3CQC.directions.Ex.baseShearCQC - rs3CQC.directions.Ex.baseShearSRSS) / Math.max(1e-6, rs3CQC.directions.Ex.baseShearSRSS) * 100;
  const dispDiffPct = Math.abs(dCQC - dSRSS) / Math.max(1e-6, dSRSS) * 100;
  const maxOffRho = Math.max(rs3CQC.rhoMat[0][1], rs3CQC.rhoMat[0][2], rs3CQC.rhoMat[1][2]);
  check("密频平扭耦联模态下 CQC 相关系数显著 (ρ_jk > 0.05) 且 CQC ≠ SRSS",
    maxOffRho > 0.05 && (vDiffPct > 0.05 || dispDiffPct > 0.1),
    `maxOffRho=${maxOffRho.toFixed(3)}, V0 diff=${vDiffPct.toFixed(2)}%, topDisp diff=${dispDiffPct.toFixed(2)}%`);

  check("完整生成 YJK 9 个地震方向工况 (Ex/Ey/Ex±/Ey±/BiXY/BiYX/Ez)",
    ["Ex", "Ey", "Ex+", "Ex-", "Ey+", "Ey-", "BiXY", "BiYX", "Ez"].every(k => !!rs3CQC.directions[k]));

  const biExpected = Math.hypot(rs3CQC.directions.Ex.baseShear, 0.85 * rs3CQC.directions.Ey.baseShear);
  check("双向地震 BiXY = √(Ex² + (0.85·Ey)²) 精确对齐 GB 50011 §5.1.1",
    relErr(rs3CQC.directions.BiXY.baseShear, biExpected) < 1e-9,
    `BiXY=${rs3CQC.directions.BiXY.baseShear.toFixed(2)}kN`);

  check("±5% 偶然偏心 Ex+ / Ex- 增大了扭转位移比或边缘位移",
    Math.max(rs3CQC.directions["Ex+"].stories[1].dispRatio, rs3CQC.directions["Ex-"].stories[1].dispRatio) > 1.01,
    `dispRatio Ex=${rs3CQC.directions.Ex.stories[1].dispRatio.toFixed(3)}, Ex+=${rs3CQC.directions["Ex+"].stories[1].dispRatio.toFixed(3)}, Ex-=${rs3CQC.directions["Ex-"].stories[1].dispRatio.toFixed(3)}`);

  const repHtml = FrameResponseSpectrum.renderReportHtml(rs3CQC, { isLight: true });
  const wzqTxt = FrameResponseSpectrum.toYjkPlainText(rs3CQC);
  const expHtml = FrameResponseSpectrum.buildExportHtml(rs3CQC, { asWord: false });
  const expWord = FrameResponseSpectrum.buildExportHtml(rs3CQC, { asWord: true });
  check("反应谱专题报表包含 SVG 曲线、模态表、CQC/SRSS 对比、ρjk 矩阵与逐层明细表",
    repHtml.includes("<svg") && repHtml.includes("CQC 法") && repHtml.includes("SRSS 法") &&
    repHtml.includes("相关系数矩阵") && repHtml.includes("逐层地震剪力"));
  check("WZQ.OUT 纯文本与独立 HTML / Word 导出格式完整",
    wzqTxt.includes("WZQ.OUT") && wzqTxt.includes("CQC剪力") &&
    expHtml.includes("<!DOCTYPE html>") && expWord.includes("urn:schemas-microsoft-com:office:word"));
}

console.log("## 5. index.html 端到端集成（界面按钮 + 工况/振型切换 + 地震组合注入 + 10章综合指标联动）");
{
  const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
  check("index.html 引入独立模块 response_spectrum.js", html.includes('<script src="response_spectrum.js"></script>'));
  check("分析面板包含反应谱计算与报告按钮，且已移除重复的 CQC/SRSS 下拉框（统一归口总信息）",
    !html.includes('id="rib-rs-method"') && !html.includes('id="rs-method"') &&
    html.includes('id="btn-rs-run"') && html.includes('id="btn-rs-report"'));

  // 搭建仿真 DOM 环境运行 index.html 脚本
  function makeCtx() {
    const store = { font: "", fillStyle: "", strokeStyle: "" };
    return new Proxy(store, {
      get(t, k) {
        if (k === "measureText") return (s) => ({ width: String(s || "").length * 6 });
        if (k === "getImageData") return () => ({ data: [] });
        return (k in t) ? t[k] : (() => undefined);
      },
      set(t, k, v) { t[k] = v; return true; }
    });
  }
  function makeEl(id) {
    const cls = new Set();
    const el = {
      _id: id, value: "", checked: false, textContent: "", innerHTML: "", title: "",
      width: 900, height: 640, clientWidth: 900, clientHeight: 640, scrollTop: 0,
      style: {}, dataset: {}, children: [], childNodes: [], parentNode: null, nextSibling: null,
      classList: {
        add(c) { cls.add(c); }, remove(c) { cls.delete(c); },
        toggle(c, f) { if (f === undefined) { if (cls.has(c)) cls.delete(c); else cls.add(c); } else if (f) cls.add(c); else cls.delete(c); },
        contains(c) { return cls.has(c); }
      },
      _ls: {},
      addEventListener(ev, fn) { (this._ls[ev] = this._ls[ev] || []).push(fn); },
      removeEventListener() {}, appendChild(c) { this.children.push(c); return c; },
      insertBefore(c) { this.children.push(c); return c; }, remove() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 640 }; },
      getContext() { return makeCtx(); },
      getAttribute() { return null; }, setAttribute() {}, removeAttribute() {},
      querySelector() { return null; }, querySelectorAll() { return []; }, getElementsByTagName() { return []; },
      click() { (this._ls.click || []).forEach(f => f({ target: el })); },
      dispatchEvent(ev) { (this._ls[ev.type] || []).forEach(f => f({ target: el })); },
      scrollIntoView() {}, focus() {}
    };
    return el;
  }
  const els = new Map();
  const getEl = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  globalThis.window = globalThis;
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.devicePixelRatio = 1;
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.Event = class Event { constructor(t) { this.type = t; } };
  globalThis.alert = () => {};
  globalThis.document = {
    body: makeEl("body"), documentElement: makeEl("html"),
    getElementById: getEl, querySelector: () => null, querySelectorAll: () => [],
    createElement: (tag) => makeEl(tag),
    addEventListener: () => {}, removeEventListener: () => {}
  };

  for (const fn of ["load_cases.js", "column_pmm.js", "steel_toolbox.js", "design.js", "overall_report.js", "calcbook.js", "toolbox.js", "solver.js", "response_spectrum.js", "app_io.js", "viewport_panels.js", "analysis_ui.js", "render3d.js"]) {
    new Function(readFileSync(path.join(ROOT, fn), "utf8"))();
  }
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const mainJs = scripts.map(m => m[1]).sort((a, b) => b.length - a.length)[0];
  new Function(mainJs)();

  const FL = globalThis.FrameLab;
  FL.demo();
  check("FrameLab 暴露全部反应谱脚本接口",
    typeof FL.runResponseSpectrum === "function" &&
    typeof FL.getResponseSpectrum === "function" &&
    typeof FL.openResponseSpectrumReport === "function" &&
    typeof FL.previewMode === "function" &&
    typeof FL.previewSpectrumDir === "function");

  const rCQC = FL.runResponseSpectrum({ method: "CQC", silent: true });
  check("浏览器环境运行 CQC 反应谱成功并自动刷新 #view-lc-rib 与摘要",
    rCQC && rCQC.ok && rCQC.method === "CQC" &&
    getEl("view-lc-rib").innerHTML.includes("SPEC:Ex") &&
    getEl("view-lc-rib").innerHTML.includes("MODE:1") &&
    getEl("rs-summary-box").textContent.includes("CQC"));

  const rSRSS = FL.runResponseSpectrum({ method: "SRSS", silent: true });
  check("切换 SRSS 法成功并同步更新总信息 overallCfg.spectrumMethod 与报告",
    rSRSS && rSRSS.ok && rSRSS.method === "SRSS" && FL.state().overallCfg.spectrumMethod === "SRSS");

  FL.previewMode(1);
  check("previewMode(1) 将主画布切换为第 1 阶振型形态 ana",
    FL.state().ana && FL.state().ana.isModeShape === true && FL.state().ana.modeIndex === 1);

  FL.previewSpectrumDir("Ex");
  check("previewSpectrumDir('Ex') 将主画布切换为 Ex 反应谱组合结果",
    FL.state().ana && FL.state().ana.isSpectrum === true && FL.state().ana.spectrumDir === "Ex");

  FL.openResponseSpectrumReport();
  check("openResponseSpectrumReport() 正确渲染专题报告到 #calcBody",
    getEl("calcBody").innerHTML.includes("振型分解反应谱分析计算报告") &&
    getEl("calcBody").innerHTML.includes("SRSS"));

  const des = FL.runDesign();
  const hasSeismicCombo = (des && des.combos || []).some(c => c.seismic && c.factors && c.factors.Ex);
  check("反应谱 Ex 自动并入 YJK 抗震荷载组合并完成构件包络设计",
    des && des.ok !== false && hasSeismicCombo,
    `combos=${(des && des.combos || []).length}, seismicCombos=${(des && des.combos || []).filter(c => c.seismic).length}`);

  const rep = FL.openOverallReport("detail");
  check("10 章综合指标报表自动联动反应谱数据（第 4 章真模态 + 第 7 章 CQC/SRSS 基底剪力 + 第 8 章静力平衡无误报）",
    rep && rep.modal && rep.modal.connected && rep.modal.modes.length > 0 &&
    rep.equilibrium.every(e => e.ok) &&
    getEl("calcBody").innerHTML.includes("CQC剪力(kN)") &&
    getEl("calcBody").innerHTML.includes("SRSS剪力(kN)"));
}

console.log("\n总结：" + (nFail === 0 ? "ALL PASS" : nFail + " FAILED"));
process.exit(nFail === 0 ? 0 : 1);
