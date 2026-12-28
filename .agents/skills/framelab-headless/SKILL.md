---
name: framelab-headless
description: >-
  Build, verify, analyze, and design 2D/3D structural engineering models headlessly in Node.js using FrameLab (headless.js).
  Activate when the user provides structural floor plans (images, CAD/DXF, PDF) or natural-language structural descriptions and wants to build a FrameLab model, run 53-rule model/load checks, wind, CQC/SRSS response spectrum, normative RC/steel design, 10-chapter overall indicators, or export a .framelab.json file for the FrameLab UI.
---

# FrameLab 无头建模与计算 Skill（`headless.js`）

FrameLab 的全部核心引擎（YJK 标准层建模、51 项三阶段自动体检、荷载工况与组合、稀疏静力求解、振型分解反应谱、规范配筋设计、11 章总体指标（含第 11 章结果合理性判断）、平面配筋简图 SVG）均为**零 DOM 纯 JS**，通过根目录 [headless.js](../../../headless.js) 即可在 Node.js 中直接编排并导出浏览器完全兼容的 `.framelab.json` 工程文件。

## 1. 核心单位、坐标与正负号约定（务必遵守）

| 项目 | 约定 | 示例 |
| :--- | :--- | :--- |
| **长度** | `m`（`parseSection` 支持 `mm` 简写如 `"300x600"` 自动转米） | 跨度 `6.0`，层高 `3.6`，板厚 `t: 0.12` |
| **力 / 弯矩 / 应力** | `kN` / `kN·m` / `kN/m² (kPa)` | C30 `E = 3.0e7`，面载 `-5.0` kN/m² |
| **坐标系** | **X-Y 水平平面，Z 竖直向上**（2D 视图为 X-Z 平面，`y=0`） | 底部支座 `z = 0`，1F 顶 `z = 3.6` |
| **重力荷载方向** | **负值向下**（楼板 `loads.D / L`、梁 `udl.q`、节点 `fz`） | `loads: { D: -5.0, L: -2.0 }`，`q: -15` |

## 2. 推荐端到端工作流（图片 / CAD / PDF / 文字 → 模型与结果）

1. **前置提取（使用你自带的工具/Harness）**：
   - **图片 / 扫描 PDF**：用视觉能力读取轴网跨度（X/Y 开间进深）、轴号、柱网、主次梁、剪力墙、开洞房间、层数/层高、材料与荷载描述。
   - **CAD (DXF) / 矢量 PDF**：优先用 Python (`ezdxf` / `pymupdf`) 抽取精确轴线、标注文本与构件几何，避免纯目测误差。
2. **选择建模模式**：
   - **多层建筑（框架 / 框剪 / 剪力墙 / 空间屋盖）** → 优先使用 **YJK 模式** + `headless.js` 轴号寻址辅助（`addColAtAxis` / `addBeamByAxis` / `addWallByAxis` / `autoDetectSlabs`），自动处理梁墙交点打断、闭合找板、45° 双向导荷与底层自动固接，几乎零拓扑错误。
   - **非建筑杆壳（桁架 / 桥梁 / 刚架 / 异形壳）** → 构造自由模型 `{ model: { nodes, members, areas }, memMat, memSec, loadCaseStore, D: { dim: "2d"|"3d" } }`。
3. **一行运行全流程**：调用 `FL.runPipeline(input, opts)`，自动完成：
   `编译 → 51项三阶段自动体检(+自动修复) → 自动风载 → CQC/SRSS反应谱 → 多工况静力求解 → 规范配筋 → 11章总体指标（含结果合理性判断） → 静力平衡复核`。
4. **读取紧凑结果并自检迭代**：
   - 检查 `res.summary`（含 `check.score / issues`、`spectrum` 周期与剪重比、`overall.checks`、`design.overLimitMembers`）。
   - 如存在致命错误、超常规预警或超限构件（位移角/轴压比/超筋），调整截面/布置后重跑。
   - 如需核对图纸一致性，可调用 `res.renderRebarSVG(0, "rebar")` 导出平面图对比原图。
5. **落盘供界面查看**：调用 `res.saveSnapshot("out/project.framelab.json")`，用户可在 `index.html` 点击「打开」直接浏览 3D 模型、内力云图、配筋简图与详细计算书。

## 3. 完整范例 A：YJK 多层框剪结构（按轴号建模）

```js
const fs = require("node:fs");
const FL = require("./headless.js");

// 1. 定义轴网与空标准层（不自动铺满，按图纸精确布置）
const proj = FL.FrameYJK.normalizeProject({
  grids: [{
    id: "G1",
    xSpacings: [6.0, 6.0, 6.0],       // 1-2, 2-3, 3-4 轴跨度 (m)
    ySpacings: [5.4, 2.4, 5.4],       // A-B, B-C, C-D 轴进深 (m)
    xLabels: ["1", "2", "3", "4"],
    yLabels: ["A", "B", "C", "D"]
  }],
  stdFloors: [{ id: "SF1", name: "标准层1", defaultHeight: 3.6 }],
  storyAssembly: [
    { id: "ST1", storyNo: 1, name: "1F", stdFloorId: "SF1", height: 4.2 },
    { id: "ST2", storyNo: 2, name: "2F", stdFloorId: "SF1", height: 3.6 },
    { id: "ST3", storyNo: 3, name: "3F", stdFloorId: "SF1", height: 3.6 }
  ]
});
const sf = proj.stdFloors[0];

// 2. 按轴号交点布柱、梁、剪力墙（自动交点打断）
for (const x of ["1", "2", "3", "4"]) {
  for (const y of ["A", "B", "C", "D"]) {
    FL.addColAtAxis(proj, sf, x, y, { sec: "500x500", mat: "C35" });
  }
}
for (const y of ["A", "B", "C", "D"]) {
  FL.addBeamByAxis(proj, sf, "1", y, "4", y, { sec: "300x600", mat: "C30" });
}
for (const x of ["1", "2", "3", "4"]) {
  FL.addBeamByAxis(proj, sf, x, "A", x, "D", { sec: "300x550", mat: "C30" });
}
// 在 2 轴 B-C 间布一片 250mm 剪力墙
FL.addWallByAxis(proj, sf, "2", "B", "2", "C", { t: 250, mat: "C35" });

// 3. 自动识别闭合梁格生成楼板并设置恒/活面载（向下为负）
FL.FrameYJK.autoDetectSlabs(sf, { t: 0.12, loads: { D: -5.0, L: -2.0 } });

// 4. 一键运行全流程（体检 + 风载 + 反应谱 + 静力 + 配筋 + 10章指标）
const res = FL.runPipeline(proj, {
  overallCfg: { seismicIntensity: "7", tg: 0.40, windW0: 0.45, windRoughness: "B" }
});

console.log(JSON.stringify(res.summary, null, 2));
res.saveSnapshot("out/demo_building.framelab.json");
fs.writeFileSync("out/plan_1f.svg", res.renderRebarSVG(0, "rebar"), "utf8");
fs.writeFileSync("out/check_report.html", res.exportCheckReportHTML(), "utf8");
```

## 4. 完整范例 B：自由 2D/3D 杆系模型（桁架 / 框架 / 壳）

```js
const FL = require("./headless.js");
const store = FL.FrameLoadCases.createEmptyStore();
store.D.memLoads[3] = [{ type: "udl", q: -20 }];
store.L.memLoads[3] = [{ type: "udl", q: -8 }];

const res = FL.runPipeline({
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
}, { runSpectrum: true, autoWind: true });

console.log(res.summary);
res.saveSnapshot("out/frame2d.framelab.json");
```

## 5. `headless.js` API 速查

- **轴号与属性辅助**：
  - `FL.parseSection("300x600" | "D600" | "H400x200x8x12")`
  - `FL.parseMaterial("C30" | "C35" | "C40" | "Q235" | "Q355")`
  - `FL.axisPoint(proj, "1", "A")` / `FL.nodeAtAxis(proj, sf, "1", "A")`
  - `FL.addColAtAxis(proj, sf, x, y, { sec, mat })`
  - `FL.addBeamByAxis(proj, sf, x1, y1, x2, y2, { sec, mat, releaseA?, releaseB?, loads? })`
  - `FL.addWallByAxis(proj, sf, x1, y1, x2, y2, { t, mat, openings? })`
- **全流程执行**：
  - `FL.setAutoLoads(proj, { wind, spectrum })` / `FL.runSpectrum(proj, opts)` / `FL.getOverallReport(res)` / `FL.runFullProcess(input, opts)` — 与重构后 UI 自动荷载/全过程体系对齐的快捷编排接口
  - `FL.runPipeline(input, opts)` — `opts`: `{ overallCfg, autoFix=true, autoWind=true, runSpectrum=true, runDesign=true, runOverall=true, ignoreCheckErrors=false, ruleConfig }`
  - 返回 `res`：`{ ok, blockedByCheck, summary, preCheck, postCheck, digest, ana, caseAnas, combos, spectrum, design, overall, snapshot, saveSnapshot(fp), renderRebarSVG(storyIdx, mode), exportCheckReportHTML(), exportOverallReportHTML() }`
- **文件读写**：
  - `FL.loadSnapshotFile(fp)` — 读取已有 `.framelab.json` 进行增量修改再重算
  - `FL.saveSnapshot(stateOrSnap, fp)` — 导出浏览器 100% 兼容的工程文件
- **底层引擎直调**：`FL.FrameYJK`、`FL.FrameModelCheck`、`FL.FrameLoadCases`、`FL.FrameSolver`、`FL.FrameResponseSpectrum`、`FL.FrameDesign`、`FL.FrameOverallReport`、`FL.FrameRebarPlan`、`FL.FrameCalcBook`。


## 精细化钢筋算量与主体预算 (22G101 / 广联达 GTJ 对标)

`FL.runPipeline(...)` 在配筋设计完成后自动运行 `FrameRebarTakeoff.computeBuildingTakeoff(...)`：

- `res.takeoff`：完整算量与预算结果（`totals` / `byCategory` / `byGradeDia` / `byQuotaBand` / `byStory` / `components` / `budget`）。
- `res.summary.takeoff`：`{ rebarTotalTon, rebarKgPerM2, concNetVolM3, couplersTotal, totalDirectCostWan }`。
- `res.exportTakeoffExcel("out/takeoff.xls")`：导出 4 工作表原生 Excel 预算与计算式清单。
- `res.exportTakeoffReportHTML("out/takeoff.html")`：导出可打印送审的独立 HTML 预算与计算式手册。
- `FL.runRebarTakeoff(res, takeoffCfg, priceCfg)`：按自定义口径（如 `lengthMode: "shop_centerline"`、`foundationScope: "superOnly"`）重算。
