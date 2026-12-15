# FrameLab 多选批量操作缺陷排查报告

- **排查日期**：2026-12-15
- **排查范围**：`yjk_ui.js`、`yjk_model.js`、`index.html`、`model_ui.js`
- **背景**：项目中多次出现“多选后操作仅对第一个对象生效”或“多选后无法批量编辑”的问题。本次对全仓所有基于选区（`ui.selSet`、`ui.sel`、`ui.selSpace`、`selNodes`、`selMembers`、`selAreas`、`selCuts`）的交互入口与事件处理器做了一次全量静态审计，共定位 **12 处** 缺陷/缺口。

---

## 一、缺陷总览

| 编号 | 严重度 | 所属模块 | 简述 | 关键位置 | 状态 |
| --- | --- | --- | --- | --- | --- |
| **BUG-01** | 高 | YJK 标准层 | 多选剪力墙无法批量改墙厚与材料 | `yjk_ui.js:1491-1526, 2600-2611` | 待修复 |
| **BUG-02** | 高 | YJK 标准层 | 多选层内斜撑无法批量改截面与材料 | `yjk_ui.js:1491-1526, 2637-2649` | 待修复 |
| **BUG-03** | 中 | YJK 标准层 | 多选标准层节点无法批量改顶高差 `dzTop` | `yjk_ui.js:1491-1526, 2481-2495` | 待修复 |
| **BUG-04** | 高 | YJK 标准层 | 多选柱批量面板缺失柱底支座、偏心、顶高差、端铰接 | `yjk_ui.js:1491-1496, 2680-2694` | 待修复 |
| **BUG-05** | 高 | YJK 标准层 | 多选梁批量面板缺失 A/B 端铰接与批量等分打断 | `yjk_ui.js:1497-1509, 2585-2599, 2695-2709` | 待修复 |
| **BUG-06** | 高 | YJK 标准层 | 框选 1 根构件带出端点导致 `nSel > 1`，退化为多选/混合多选 | `yjk_ui.js:1489-1526` | 待修复 |
| **BUG-07** | 中 | YJK 标准层 | 多选不同厚度/导荷方式的楼板改荷载时会强制覆盖首块板参数 | `yjk_ui.js:2650-2678` | 待修复 |
| **BUG-08** | 中 | YJK 3D 视图 | 3D 视图多选杆件时「分离到空间层」不可用（仅认单选） | `index.html:20884-20889`, `yjk_ui.js:1389-1404, 2384-2396` | 待修复 |
| **BUG-09** | 低 | YJK 空间层 | 空间层仅支持单选（`ui.selSpace`），无法批量改属性或删除 | `yjk_ui.js:1183-1240, 4420-4435, 5165-5175` | 待修复 |
| **BUG-10** | 高 | 自由/3D 模式 | 旧属性弹窗「复制 (`op-copy`)」后 `selNodes` 误保留原节点 ID | `index.html:14066-14067` | 待修复 |
| **BUG-11** | 中 | 自由模式 | 多选不同厚度/类型面单元改材料时，厚度与类型被首块面覆盖 | `model_ui.js:1376-1406` | 待修复 |
| **BUG-12** | 低 | 自由/3D 模式 | 多选壳剖面线 (`selCuts`) 删除/重置/对齐仅处理第一条 | `index.html:17256-17279, 14070-14098` | 待修复 |

---

## 二、逐项详细分析与修复建议

### 1. YJK 标准层平面（`yjk_ui.js`）

#### BUG-01：多选剪力墙无法批量修改墙厚与材料
- **文件位置**：`yjk_ui.js:1491-1526`（`renderPropTabHTML`）、`yjk_ui.js:2600-2611`（`#yp-apply-wl`）
- **复现步骤**：YJK 平面视图下 Shift+点选或框选 2 片及以上剪力墙，查看左侧「属性」页。
- **实际行为**：未进入墙批量分支，落入 `else` 显示「当前为混合多选…」，无法批量修改墙厚 `t` 和材料 `mat`；且 `#yp-apply-wl` 事件只取 `ui.sel.id` 一片墙。
- **修复建议**：
  - 在 `renderPropTabHTML` 中新增 `s.walls.length > 0` 专属批量分支，展示墙厚 `t` 与材料 `mat` 编辑器。
  - `#yp-apply-wl` 改为从 `ui.selSet.walls`（兜底 `ui.sel`）读取全部选中剪力墙并批量赋值。

#### BUG-02：多选层内斜撑无法批量修改截面与材料
- **文件位置**：`yjk_ui.js:1491-1526`、`yjk_ui.js:2637-2649`（`#yp-apply-br`）
- **复现步骤**：YJK 平面视图下多选 2 根及以上层内斜撑，查看「属性」页。
- **实际行为**：落入 `else` 显示「当前为混合多选…」，无法批量改截面和材料；`#yp-apply-br` 仅修改 `ui.sel.id` 一根斜撑。
- **修复建议**：
  - 在 `renderPropTabHTML` 中新增 `s.braces.length > 0` 批量分支，提供紧凑截面与材料编辑。
  - `#yp-apply-br` 改为遍历 `ui.selSet.braces` 全部选中斜撑并深拷贝截面对象（`cloneSecObj`）。

#### BUG-03：多选标准层节点无法批量修改顶高差 `dzTop`
- **文件位置**：`yjk_ui.js:1491-1526`、`yjk_ui.js:2481-2495`（`#yp-apply-nd`）
- **复现步骤**：YJK 平面视图下多选 2 个及以上节点，查看「属性」页。
- **实际行为**：落入 `else` 显示「混合多选」，无法批量设置顶高差 `dzTop`；`#yp-apply-nd` 仅处理 `ui.sel.id`。
- **修复建议**：
  - 在 `renderPropTabHTML` 中新增纯节点多选分支（`s.nodes.length > 1` 且无其他构件），支持批量设置 `dzTop`。

#### BUG-04：多选柱批量面板缺失柱底支座、偏心、顶高差与柱端铰接
- **文件位置**：`yjk_ui.js:1491-1496`、`yjk_ui.js:2680-2694`（`#yp-apply-bcol`）
- **对比单选柱**（`yjk_ui.js:1651-1688`）：单柱可修改 `sec`、`mat`、`dzTop`、`eccX`、`eccY`、`柱底支座`、`releaseBot`、`releaseTop`。
- **实际行为**：多选柱面板只暴露 `sec` 和 `mat`，无法批量设置柱底铰接/固定支座、偏心、顶高差或柱端释放。
- **修复建议**：
  - 在批量柱面板中补齐 `dzTop`、`eccX`/`eccY`、`柱底支座`（含“保持不变”选项避免误覆盖）、`底/顶端铰接`（支持留空/不变或勾选应用），并在 `#yp-apply-bcol` 中遍历 `ui.selSet.cols` 批量写入。

#### BUG-05：多选梁批量面板缺失 A/B 端铰接与批量等分打断梁
- **文件位置**：`yjk_ui.js:1497-1509`、`yjk_ui.js:2585-2599`（`#yp-bm-subdiv`）、`yjk_ui.js:2695-2709`（`#yp-apply-bbm`）
- **实际行为**：
  - 批量梁属性面板只修改 `sec`、`mat`，无法批量设置 `releaseA` / `releaseB`（两端铰接，常用于次梁批量设铰）。
  - `#yp-bm-subdiv` 只对 `ui.sel.id` 一根梁调用 `FrameYJK.subdivideStdBeam`，无法一次等分打断多根梁。
- **修复建议**：
  - 批量梁面板增加「A端铰接 / B端铰接」与「等分插点打断」控件。
  - `#yp-bm-subdiv` 改为遍历 `ui.selSet.beams` 对每根选中梁执行 `subdivideStdBeam` 并将所有新段加入选区。

#### BUG-06：框选 1 根构件同时框中端点导致退化为多选/混合多选
- **文件位置**：`yjk_ui.js:1489-1526`
- **根因**：框选包含节点后，框选 1 根梁会产生 `beams: [B1], nodes: [N1, N2]`（`nSel = 3`）；框选 1 片墙会产生 `walls: [W1], nodes: [N1, N2]`（`nSel = 3`）；框选 1 根柱会产生 `cols: [C1], nodes: [N1]`（`nSel = 2`）。
- **实际行为**：由于条件写死 `if (nSel === 1 && ui.sel)`，框选单根构件无法进入单构件详情面板（`renderSingleItemInspectorHTML`），导致单墙开洞、单梁楼板导荷明细、单柱完整属性等功能消失。
- **修复建议**：
  - 判定单一构件编辑时，优先按“主构件总数（`cols + beams + walls + braces + slabs`）是否为 1”判断：若仅选中 1 个主构件（其余仅为附带 `nodes`/`axes`），直接显示该主构件的单选详情面板（上方类型胶囊仍保留，便于一键切到纯节点编辑或整体移动）。

#### BUG-07：多选楼板批量改荷载时会强制覆盖各板原有厚度与导荷模式
- **文件位置**：`yjk_ui.js:927-955`、`yjk_ui.js:1510-1523`、`yjk_ui.js:2650-2678`（`#yp-apply-sl`）
- **实际行为**：预填值为首块楼板 `selSlabIdsL[0]` 的 `D`、`L`、`t`、`loadMode`。若多选了不同厚度（如 100mm 与 150mm）或不同导荷方式的楼板，只改活载 `L` 点应用，会把所有板厚一并改成 100mm。
- **修复建议**：
  - 检测所选楼板的 `D`、`L`、`t`、`loadMode` 是否一致；不一致的字段支持留空/显示「（混合，保持原值）」，仅在用户输入新值或显式修改时覆写对应属性。

---

### 2. YJK 3D 视图 & 空间层（`yjk_ui.js` / `index.html`）

#### BUG-08：YJK 3D 视图多选构件时「分离到空间层」不可用
- **文件位置**：`index.html:20884-20889`（`getSelectedCompiledMember`）、`yjk_ui.js:1389-1404`、`yjk_ui.js:2384-2396`（`#yjk-detach-mem`）
- **实际行为**：`getSelectedCompiledMember()` 强制 `if (ids.length !== 1) return null;`，在 3D 视图多选多根杆件时，左侧「分离到空间层」卡片直接消失。
- **修复建议**：
  - 新增/扩展 `getSelectedCompiledMembers()` 返回全部选中的已编译杆件列表；多选时显示「将已选 N 根构件批量分离到空间层」，点击后循环调用 `FrameYJK.detachMemberToSpace` 并统一重编译。

#### BUG-09：YJK 空间层不支持多选
- **文件位置**：`yjk_ui.js:1183-1240`、`yjk_ui.js:1407-1445`、`yjk_ui.js:4420-4435`、`yjk_ui.js:5165-5175`
- **实际行为**：空间层只维护单个对象 `ui.selSpace = { kind, id }`，无法 Shift+点选或框选多个空间点/空间杆进行批量改截面、改材料或批量删除。
- **修复建议**：
  - 将 `ui.selSpace` 升级为 `ui.selSpaceSet = { nodes: [], members: [], areas: [] }`（兼容保留 `ui.selSpace` 指向首项），3D 点击支持 Shift 加选/减选，属性页与 Delete 快捷键遍历全部选中空间实体。

---

### 3. 自由模式 / 全楼 3D 视图（`index.html` & `model_ui.js`）

#### BUG-10：旧属性弹窗「复制 (`op-copy`)」后节点选区错指原节点
- **文件位置**：`index.html:14066-14067`
- **代码片段**：
  ```js
  selNodes = {}; selMembers = newMembers; selAreas = newAreas;
  Object.keys(map).forEach(function (k) { selNodes[k] = true; }); // BUG：k 是原节点 ID，应为 map[k]
  ```
- **实际行为**：复制完成后，选中的杆件/面是新复制出来的，但选中的节点仍然是**原位置旧节点**；若紧接着再次移动或删除，会误操作原模型节点。
- **修复建议**：改为 `selNodes[map[k]] = true;`（与 `copySelectionArray` 的 `index.html:20761` 保持一致）。

#### BUG-11：自由模式多选不同厚度/类型面单元改材料时被首块面覆盖
- **文件位置**：`model_ui.js:1164-1197`、`model_ui.js:1376-1406`（`#mui-sa-apply`）
- **实际行为**：`mui-sa-sec` 和 `mui-sa-mat` 已支持 `__mixed__`（混合保持不变），但 `mui-sa-t`（板厚）和 `mui-sa-etype`（单元类型）未做混合态保护，多选不同厚度的墙和板仅修改材料时，会把所有面的厚度和类型覆写成首块面。
- **修复建议**：对 `t` 和 `etype` 同样检测多选是否一致，混合时展示「保持原值」占位，仅在用户修改后覆写。

#### BUG-12：多选壳剖面线 (`selCuts`) 时删除/重置/对齐仅处理第一条
- **文件位置**：`index.html:17256-17279`（`#cut-del`、`#cut-restore`、`#cut-mid`）、`index.html:14070-14098`（`#pp-del`）
- **实际行为**：`selCutId()` 只取 `Object.keys(selCuts)[0]`，选中多条壳剖面线后点删除或恢复仅作用于第一条；且通用删除按钮 `#pp-del` 未处理 `selCuts`。
- **修复建议**：改为遍历 `Object.keys(selCuts).filter(k => selCuts[k]).map(Number)` 批量删除/恢复/对齐，并在 `#pp-del` 中同步支持删除选中的 `selCuts`。

---

## 三、已核查确认正常（无需修改）的多选入口

以下入口均已核查确认遍历全部选中项：
- **自由模式 / 3D 视图（`index.html`）**：`nd-coord`、`nd-bc-apply`、`nd-bc-reset`、`op-move`、`pp-del`（点/杆/面）、`st-apply`、`area-apply`、`th-apply`、`dv-apply`、`dv-clear`、`dv-aapply`、`dv-aclear`、`dv-mesh`、`dv-amesh`、`nl-apply`、`nl-clear`、`ml-apply`、`ml-clear`、`al-apply`、`al-clear`、`mt-apply`、`sc-apply`、`rel-apply`、`rib-clear-loads`、`moveSelection`、`copySelectionArray`、`mirrorSelection`。
- **自由模式属性与编辑面板（`model_ui.js`）**：`mui-sn-coord`、`mui-sn-bcapply`、`mui-sm-apply`、`mui-sm-relapply`、`mui-sm-divapply`、`mui-sm-divsplit`、`mui-sm-stapply`、`mui-sa-divapply`、`mui-ed-exec`、`mui-topo-split`。
- **YJK 模式（近期已修复）**：
  - 框选带节点及 `moveStdSelection` 同步平移防碰撞（`yjk_ui.js`、`yjk_model.js`）。
  - YJK 多选梁批量施加附加荷载（`yjk_ui.js` 荷载面板及属性页）。

---

## 四、建议修复优先级

1. **P0（直接影响日常建模与正确性）**：BUG-06、BUG-01、BUG-02、BUG-04、BUG-05、BUG-10
2. **P1（多选体验与防误覆盖）**：BUG-03、BUG-07、BUG-08、BUG-11
3. **P2（低频场景完善）**：BUG-09、BUG-12
