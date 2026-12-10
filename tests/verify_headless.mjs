/* FrameLab 无头编排入口 (headless.js) 与 AI Skill 专项端到端验证（纯 Node 运行）
 * 运行：node tests/verify_headless.mjs
 */
import { createRequire } from "node:module";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

let nPass = 0, nFail = 0;
function check(name, cond, detail) {
  if (cond) { nPass++; console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

const FL = require(path.join(ROOT, "headless.js"));

console.log("## 1. 模块加载、Skill 文件与建模界面提示检查");
check("headless.js 零 DOM 导出全部核心引擎与编排函数",
  !!(FL.FrameYJK && FL.FrameLoadCases && FL.FrameModelCheck && FL.FrameSolver &&
     FL.FrameResponseSpectrum && FL.FrameDesign && FL.FrameOverallReport && FL.FrameRebarPlan &&
     typeof FL.runPipeline === "function" && typeof FL.addColAtAxis === "function"));

const skillPath = path.join(ROOT, ".agents", "skills", "framelab-headless", "SKILL.md");
const agentsPath = path.join(ROOT, "AGENTS.md");
const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
const i18nSrc = readFileSync(path.join(ROOT, "i18n.js"), "utf8");

check(".agents/skills/framelab-headless/SKILL.md 存在且含 YAML frontmatter 与 headless.js 示例",
  existsSync(skillPath) &&
  readFileSync(skillPath, "utf8").includes("name: framelab-headless") &&
  readFileSync(skillPath, "utf8").includes("require(\"./headless.js\")"));
check("根目录 AGENTS.md 存在并指向 framelab-headless Skill",
  existsSync(agentsPath) && readFileSync(agentsPath, "utf8").includes(".agents/skills/framelab-headless/SKILL.md"));
check("建模工具条（自由建模 + YJK 建模）与弹窗包含 AI Skill 提示入口",
  html.includes('id="rib-ai-skill"') &&
  html.includes('id="yjk-rib-ai-skill"') &&
  html.includes('id="aiSkillModal"') &&
  html.includes('id="btn-skill-copy-prompt"') &&
  i18nSrc.includes('"rib.aiSkill": "🤖 AI Skill"'));

console.log("\n## 2. 轴号寻址建模 + YJK 3 层框剪结构一键全流程管线");
{
  const proj = FL.FrameYJK.normalizeProject({
    grids: [{
      id: "G1",
      xSpacings: [6.0, 6.0],
      ySpacings: [5.4, 5.4],
      xLabels: ["1", "2", "3"],
      yLabels: ["A", "B", "C"]
    }],
    stdFloors: [{ id: "SF1", name: "标准层1", defaultHeight: 3.6 }],
    storyAssembly: [
      { id: "ST1", storyNo: 1, name: "1F", stdFloorId: "SF1", height: 4.0 },
      { id: "ST2", storyNo: 2, name: "2F", stdFloorId: "SF1", height: 3.6 },
      { id: "ST3", storyNo: 3, name: "3F", stdFloorId: "SF1", height: 3.6 }
    ]
  });
  const sf = proj.stdFloors[0];
  for (const x of ["1", "2", "3"]) {
    for (const y of ["A", "B", "C"]) {
      FL.addColAtAxis(proj, sf, x, y, { sec: "500x500", mat: "C35" });
    }
  }
  for (const y of ["A", "B", "C"]) {
    FL.addBeamByAxis(proj, sf, "1", y, "3", y, { sec: "300x600", mat: "C30" });
  }
  for (const x of ["1", "2", "3"]) {
    FL.addBeamByAxis(proj, sf, x, "A", x, "C", { sec: "300x550", mat: "C30" });
  }
  FL.addWallByAxis(proj, sf, "2", "A", "2", "B", { t: 250, mat: "C35" });
  FL.FrameYJK.autoDetectSlabs(sf, { t: 0.12, loads: { D: -5.0, L: -2.0 } });

  check("轴号寻址正确生成 9 柱、12 梁、1 片剪力墙与 4 块楼板",
    sf.columns.length === 9 && sf.beams.length === 12 && sf.walls.length === 1 && sf.slabs.length === 4,
    `cols=${sf.columns.length}, beams=${sf.beams.length}, walls=${sf.walls.length}, slabs=${sf.slabs.length}`);

  const res = FL.runPipeline(proj, {
    overallCfg: { seismicIntensity: "7", tg: 0.40, windW0: 0.45, windRoughness: "B", eigenCount: 9 }
  });

  check("YJK 3 层框剪结构全流程运行成功且 0 阻断错误、静力平衡误差 < 0.1%",
    res.ok && res.postCheck.ok &&
    res.summary.check.equilibriumErrPct != null && res.summary.check.equilibriumErrPct < 0.1,
    `score=${res.postCheck.score}, eqErr=${res.summary.check.equilibriumErrPct}%`);
  check("自动补齐风荷载与 3D CQC 反应谱并生成规范组合",
    res.spectrum && res.spectrum.ok && res.summary.spectrum.T1 > 0 &&
    res.summary.spectrum.baseShearEx > 0 && res.combos.length >= 4,
    `T1=${res.summary.spectrum && res.summary.spectrum.T1}s, combos=${res.combos.length}`);
  check("完成全部构件规范配筋设计与 10 章总体指标评估",
    res.design && Object.keys(res.design.members).length > 30 &&
    res.overall && Array.isArray(res.summary.overall.checks),
    `designed=${res.design && Object.keys(res.design.members).length}`);

  const svg = res.renderRebarSVG(0, "rebar");
  const chkHtml = res.exportCheckReportHTML("无头测试数检报告");
  check("无头导出 1F 平面配筋简图 SVG 与 HTML 数检报告",
    typeof svg === "string" && svg.includes("<svg") &&
    typeof chkHtml === "string" && chkHtml.includes("无头测试数检报告"));

  // 保存与回读 .framelab.json 快照（兼容 index.html 打开按钮）
  const tmpFile = path.join(os.tmpdir(), "framelab_headless_test_" + Date.now() + ".framelab.json");
  res.saveSnapshot(tmpFile);
  const loadedSnap = FL.loadSnapshotFile(tmpFile);
  unlinkSync(tmpFile);
  check("导出的 .framelab.json 快照符合 FrameLab ver=2 格式且含完整 yjkProject/model/loadCaseStore",
    loadedSnap.app === "FrameLab" && loadedSnap.ver === 2 &&
    !!loadedSnap.yjkProject && loadedSnap.model.nodes.length > 0 &&
    loadedSnap.loadCombos.length >= 4);

  const resRoundTrip = FL.runPipeline(loadedSnap, { runSpectrum: false, autoWind: false });
  check("读取保存的 .framelab.json 可直接再次无头重算（往返闭环）",
    resRoundTrip.ok && resRoundTrip.postCheck.ok);
}

console.log("\n## 3. 自由 2D 杆系模型与阻断错误拦截验证");
{
  const store = FL.FrameLoadCases.createEmptyStore();
  store.D.memLoads[3] = [{ type: "udl", q: -20 }];
  store.L.memLoads[3] = [{ type: "udl", q: -8 }];
  const freeInput = {
    model: {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
        { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
        { id: 3, x: 0, y: 0, z: 3.6, bc: {} },
        { id: 4, x: 6, y: 0, z: 3.6, bc: {} }
      ],
      members: [
        { id: 1, a: 1, b: 3, type: "col" },
        { id: 2, a: 2, b: 4, type: "col" },
        { id: 3, a: 3, b: 4, type: "beam" }
      ],
      areas: []
    },
    memMat: { 1: FL.parseMaterial("C30"), 2: FL.parseMaterial("C30"), 3: FL.parseMaterial("C30") },
    memSec: { 1: FL.parseSection("400x400"), 2: FL.parseSection("400x400"), 3: FL.parseSection("300x600") },
    loadCaseStore: store,
    D: { dim: "2d", autoSelfWeight: true }
  };
  const r2d = FL.runPipeline(freeInput);
  check("自由 2D 框架一键完成体检、风载、反应谱、静力与设计",
    r2d.ok && r2d.postCheck.ok && r2d.design && Object.keys(r2d.design.members).length === 3);

  // 删除支座测试自动体检阻断
  freeInput.model.nodes[0].bc = {};
  freeInput.model.nodes[1].bc = {};
  const rBad = FL.runPipeline(freeInput);
  check("缺失支座模型被自动体检安全拦截 (blockedByCheck=true, BC-01)",
    rBad.ok === false && rBad.blockedByCheck === true &&
    rBad.preCheck.issues.some((x) => x.code === "BC-01"));
}

console.log("\n========================================");
console.log(`结果：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) process.exit(1);
