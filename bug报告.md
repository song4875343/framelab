# FrameLab 多选批量操作缺陷排查报告（复核更新版）

- **初查日期**：2026-12-15
- **复核与全仓二次审计日期**：2026-12-15（基于 `space` 分支 `f5b0fe7`）
- **排查范围**：`yjk_ui.js`、`yjk_model.js`、`index.html`、`model_ui.js`、`solver.js` 及全仓其余 `.js` 模块
- **背景**：项目中多次出现“多选后操作仅对第一个对象生效”或“多选后无法批量编辑”的问题。原报告通过静态审计定位了 **12 处** 缺陷（BUG-01 ~ BUG-12）；二次复核确认这 12 处**全部属实**，同时在全仓深度扫描中**新发现 4 处同源/关联高危缺陷（BUG-13 ~ BUG-16）**，并对原报告中若干实现细节与“已核查正常”清单做了修正与应对方案补充，当前总计 **16 处**。

---

## 一、缺陷总览

| 编号 | 严重度 | 所属模块 | 简述 | 关键位置 | 复核结论 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| **BUG-01** | 高 | YJK 标准层 | 多选剪力墙无法批量改墙厚与材料 | `yjk_ui.js:1491-1526, 2600-2611` | 属实 | 已修复 |
| **BUG-02** | 高 | YJK 标准层 | 多选层内斜撑无法批量改截面与材料 | `yjk_ui.js:1491-1526, 2637-2649` | 属实 | 已修复 |
| **BUG-03** | 中 | YJK 标准层 | 多选标准层节点无法批量改顶高差 `dzTop` | `yjk_ui.js:1491-1526, 2481-2495` | 属实 | 已修复 |
| **BUG-04** | 高 | YJK 标准层 | 多选柱批量面板缺失柱底支座、偏心、顶高差、端铰接 | `yjk_ui.js:1491-1496, 2680-2694` | 属实（需防混合覆写） | 已修复 |
| **BUG-05** | 高 | YJK 标准层 | 多选梁批量面板缺失 A/B 端铰接与批量等分打断 | `yjk_ui.js:1497-1509, 2585-2599, 2695-2709` | 属实（需防混合覆写） | 已修复 |
| **BUG-06** | 高 | YJK 标准层 | 框选 1 根构件带出端点导致 `nSel > 1`，退化为多选/混合多选 | `yjk_ui.js:1489-1526` | 属实 | 已修复 |
| **BUG-07** | 中 | YJK 标准层 | 多选不同厚度/导荷方式的楼板改荷载时会强制覆盖首块板参数 | `yjk_ui.js:927-956, 1510-1523, 2650-2678` | 属实（两处 UI 入口） | 已修复 |
| **BUG-08** | 中 | YJK 3D 视图 | 3D 视图多选杆件时「分离到空间层」不可用（仅认单选） | `index.html:20884-20889`, `yjk_ui.js:1389-1404, 2384-2396` | 属实（底层可安全批处理） | 已修复 |
| **BUG-09** | 低 | YJK 空间层 | 空间层仅支持单选（`ui.selSpace`），无法批量改属性或删除 | `yjk_ui.js:1183-1240, 1407-1445, 4420-4435, 5165-5175` | 属实（改动面大，放 P2） | 已修复 |
| **BUG-10** | 高 | 自由/3D 模式 | 旧属性弹窗「复制 (`op-copy`)」后 `selNodes` 误保留原节点 ID | `index.html:14066-14067` | 属实（1 行笔误） | 已修复 |
| **BUG-11** | 中 | 自由模式 | 多选不同厚度/类型面单元改材料时，厚度与类型被首块面覆盖 | `model_ui.js:1164-1197, 1376-1406` | 属实 | 已修复 |
| **BUG-12** | 低 | 自由/3D 模式 | 多选壳剖面线 (`selCuts`) 删除/重置/对齐仅处理第一条 + 死代码 | `index.html:13675-13680, 17256-17285, 14070-14098` | 属实（补充 `#cut-align` 与 `selCutId` 死代码） | 已修复 |
| **BUG-13** | **高（新增）** | 自由模式 / 3D | 多选节点改单个坐标分量（如对齐 Z 标高）会把所有点合并坍缩成 1 个点 | `model_ui.js:1266-1278`, `index.html:13943-13950` | **二次审计新增** | 已修复 |
| **BUG-14** | **中（新增）** | YJK 标准层 | 多选柱/梁改属性及多选梁改附加荷载时，未修改字段被首项强行覆盖 | `yjk_ui.js:1491-1509, 2568-2575, 2680-2709` | **二次审计新增** | 已修复 |
| **BUG-15** | **高（新增）** | 自由模式 / 求解器 | `#mui-sm-relapply` 与 `#rel-apply` 铰接/偏心互相覆盖，且 `model_ui.js` 写入字段名与求解器不兼容导致失效 | `model_ui.js:289-293, 1330-1340, 2020`, `index.html:20928-20945`, `solver.js:2288, 2299, 2927, 2949` | **二次审计新增** | 已修复 |
| **BUG-16** | **中（新增）** | YJK 空间层 | 分离标准层柱到空间层写入 `kind: "col"`，与空间层属性页 `"column"` 不匹配 | `yjk_model.js:3342`, `yjk_ui.js:1217, 1432` | **二次审计新增** | 已修复 |

---

## 二、逐项详细分析与应对方案

### 1. YJK 标准层平面（`yjk_ui.js`）

#### BUG-01：多选剪力墙无法批量修改墙厚与材料
- **文件位置**：`yjk_ui.js:1491-1526`（`renderPropTabHTML`）、`yjk_ui.js:2600-2611`（`#yp-apply-wl`）
- **复现步骤**：YJK 平面视图下 Shift+点选或框选 2 片及以上剪力墙，查看左侧「属性」页。
- **实际行为**：未进入墙批量分支，落入 `else` 显示「当前为混合多选…」，无法批量修改墙厚 `t` 和材料 `mat`；且 `#yp-apply-wl` 事件只取 `ui.sel.id` 一片墙。
- **复核与应对**：
  - 确认属实。在 `renderPropTabHTML` 新增 `s.walls.length > 0` 纯墙多选分支，复用混合态保护（墙厚不一致时输入框留空并提示「混合，留空保持不变」，材料下拉框增加 `__mixed__` 选项）。
  - `#yp-apply-wl` 改为读取 `ui.selSet.walls`（兜底 `ui.sel`），仅覆写用户实际修改过的 `t` 或 `mat`。

#### BUG-02：多选层内斜撑无法批量修改截面与材料
- **文件位置**：`yjk_ui.js:1491-1526`、`yjk_ui.js:2637-2649`（`#yp-apply-br`）
- **复现步骤**：YJK 平面视图下多选 2 根及以上层内斜撑，查看「属性」页。
- **实际行为**：落入 `else` 显示「当前为混合多选…」，无法批量改截面和材料；`#yp-apply-br` 仅修改 `ui.sel.id` 一根斜撑。
- **复核与应对**：
  - 确认属实。新增 `s.braces.length > 0` 纯斜撑多选分支，截面控件加 `touched` 标记、材料加 `__mixed__` 保护。
  - `#yp-apply-br` 遍历 `ui.selSet.braces` 并通过 `cloneSecObj` 深拷贝写入截面，防止多根斜撑共享同一截面引用。

#### BUG-03：多选标准层节点无法批量修改顶高差 `dzTop`
- **文件位置**：`yjk_ui.js:1491-1526`、`yjk_ui.js:2481-2495`（`#yp-apply-nd`）
- **复现步骤**：YJK 平面视图下多选 2 个及以上节点，查看「属性」页。
- **实际行为**：落入 `else` 显示「混合多选」，无法批量设置顶高差 `dzTop`；`#yp-apply-nd` 仅处理 `ui.sel.id`。
- **复核与应对**：
  - 确认属实。新增纯节点多选分支（`s.nodes.length > 1` 且无其他构件），仅暴露 `dzTop` 批量修改（避免批量覆写平面 `x/y` 导致节点重叠坍缩，见 BUG-13）；`dzTop` 不一致时留空占位，仅在输入有效数值后批量写入。

#### BUG-04：多选柱批量面板缺失柱底支座、偏心、顶高差与柱端铰接
- **文件位置**：`yjk_ui.js:1491-1496`、`yjk_ui.js:2680-2694`（`#yp-apply-bcol`）
- **对比单选柱**（`yjk_ui.js:1651-1688`）：单柱可修改 `sec`、`mat`、`dzTop`、`eccX`、`eccY`、`柱底支座`、`releaseBot`、`releaseTop`。
- **实际行为**：多选柱面板只暴露 `sec` 和 `mat`，无法批量设置柱底铰接/固定支座、偏心、顶高差或柱端释放。
- **复核与应对**：
  - 确认属实，且必须与 **BUG-14** 一并处理：如果直接把所有字段平铺进去而不做混合态保护，改一个字段就会误覆盖其余全部字段。
  - 应对：批量柱面板采用统一的混合态机制——截面用 `touched` 标记，材料/柱底支座/底顶端铰接用三态下拉（「（混合，保持不变）」/ 具体值），数值字段（`dzTop`、`eccX`、`eccY`）不一致时留空占位，`#yp-apply-bcol` 仅写入用户改动或非混合的字段。

#### BUG-05：多选梁批量面板缺失 A/B 端铰接与批量等分打断梁
- **文件位置**：`yjk_ui.js:1497-1509`、`yjk_ui.js:2585-2599`（`#yp-bm-subdiv`）、`yjk_ui.js:2695-2709`（`#yp-apply-bbm`）
- **实际行为**：
  - 批量梁属性面板只修改 `sec`、`mat`，无法批量设置 `releaseA` / `releaseB`（两端铰接，常用于次梁批量设铰）。
  - `#yp-bm-subdiv` 只对 `ui.sel.id` 一根梁调用 `FrameYJK.subdivideStdBeam`，无法一次等分打断多根梁。
- **复核与应对**：
  - 确认属实，同样与 **BUG-14** 一并做混合态保护。
  - 批量梁面板增加「A端铰接 / B端铰接」（三态：保持不变 / 刚接 / 铰接）和「等分插点打断」控件。
  - `#yp-bm-subdiv` 先拷贝一份待打断梁 ID 数组 `ui.selSet.beams.slice()`，逐根调用 `FrameYJK.subdivideStdBeam`，汇总所有新生成梁段并一次性替换 `ui.selSet.beams` 后重编译。

#### BUG-06：框选 1 根构件同时框中端点导致退化为多选/混合多选
- **文件位置**：`yjk_ui.js:1489-1526`
- **根因**：框选包含节点后，框选 1 根梁会产生 `beams: [B1], nodes: [N1, N2]`（`nSel = 3`）；框选 1 片墙会产生 `walls: [W1], nodes: [N1, N2]`（`nSel = 3`）；框选 1 根柱会产生 `cols: [C1], nodes: [N1]`（`nSel = 2`）。
- **实际行为**：由于条件写死 `if (nSel === 1 && ui.sel)`，框选单根构件无法进入单构件详情面板（`renderSingleItemInspectorHTML`），导致单墙开洞、单梁楼板导荷明细、单柱完整属性等功能消失。
- **复核与应对**：
  - 高度认同（P0）。核查 `syncLegacySel()`（`yjk_ui.js:75`）确认主构件优先级排在 `nodes`/`axes` 之前，但为了彻底解耦，在 `renderPropTabHTML` 中显式计算主构件总数 `nPrimary = s.cols.length + s.beams.length + s.walls.length + s.braces.length + s.slabs.length`。
  - 当 `nPrimary === 1` 时直接构造对应的 `primarySel` 传给 `renderSingleItemInspectorHTML`（同时保留顶部类型胶囊，方便用户一键聚焦节点或切到「编辑」页整体平移/删除）。

#### BUG-07：多选楼板批量改荷载时会强制覆盖各板原有厚度与导荷模式
- **文件位置**：`yjk_ui.js:927-956`（荷载面板）、`yjk_ui.js:1510-1523`（属性页）、`yjk_ui.js:2650-2678`（`#yp-apply-sl`）
- **实际行为**：预填值为首块楼板 `selSlabIdsL[0]` 的 `D`、`L`、`t`、`loadMode`。若多选了不同厚度（如 100mm 与 150mm）或不同导荷方式的楼板，只改活载 `L` 点应用，会把所有板厚一并改成 100mm。
- **复核与应对**：
  - 确认属实。**特别注意**：`#yp-apply-sl` 在 `yjk_ui.js` 中被**荷载面板（933-956 行）**和**属性页（1510-1523 行）**两处共用，修复时必须两处 UI 同步改为混合态保护（不一致的 `D`/`L`/`t` 留空占位，`loadMode` 增加 `__mixed__` 选项）；同时荷载面板 942 行的板自重合计提示在多板不同厚时应改为提示「多块板厚不同，各按自身板厚计自重」，避免拿首块板自重误导。

#### BUG-14（二次审计新增）：YJK 批量柱/梁及梁附加荷载的混合态误覆盖
- **文件位置**：`yjk_ui.js:1491-1509`、`yjk_ui.js:2568-2575`（`#yp-apply-bm-load`）、`yjk_ui.js:2680-2709`（`#yp-apply-bcol`、`#yp-apply-bbm`）
- **实际行为**：原报告将「YJK 多选梁批量施加附加荷载」归为正常，但实测代码发现 `#yp-apply-bm-load` 同样拿首根梁预填 `qD`/`qL` 且无条件双写——多选不同恒载的梁仅改活载时会覆盖所有梁的恒载；`#yp-apply-bcol` 和 `#yp-apply-bbm` 同样在只改材料时无条件把所有选中柱/梁的截面覆盖成首根构件。
- **应对方案**：统一抽象一套 YJK 批量混合态辅助函数（对齐 `model_ui.js:1300-1326` 的 `touched + __mixed__` 模式），覆盖柱、梁、墙、斜撑、板及梁荷载全部批量入口。

---

### 2. YJK 3D 视图 & 空间层（`yjk_ui.js` / `yjk_model.js` / `index.html`）

#### BUG-08：YJK 3D 视图多选构件时「分离到空间层」不可用
- **文件位置**：`index.html:20884-20889`（`getSelectedCompiledMember`）、`yjk_ui.js:1389-1404`、`yjk_ui.js:2384-2396`（`#yjk-detach-mem`）
- **实际行为**：`getSelectedCompiledMember()` 强制 `if (ids.length !== 1) return null;`，在 3D 视图多选多根杆件时，左侧「分离到空间层」卡片直接消失。
- **复核与应对**：
  - 确认属实。已核查底层 `FrameYJK.detachMemberToSpace`（`yjk_model.js:3316-3356`），该函数仅读取 `compileMap.members[mid]` 并向 `st.exclusions` 和 `proj.spaceLayer.members` 追加，**不破坏 `compileMap` 中其他杆件的映射**，因此循环调用后统一 `recompileAndSync()` 在底层完全安全。
  - 新增 `getSelectedCompiledMembers()`，过滤出 `ci.source !== "space"` 的可分离标准层编译杆件列表，按钮显示「将已选 N 根标准层构件批量分离到空间层」，执行后汇报实际分离数量。

#### BUG-16（二次审计新增）：分离柱到空间层时 `kind` 键值不匹配
- **文件位置**：`yjk_model.js:3342`、`yjk_ui.js:1217, 1432`
- **实际行为**：`detachMemberToSpace` 分离标准层柱时写入 `kind: "col"`，而空间层属性页（`yjk_ui.js:1217, 1432`）的下拉框 option 值为 `"column"`，导致分离出来的柱在空间层属性页类型匹配失败、默认显示成首项「斜撑/网架」，一旦点保存会被改坏类型。
- **应对方案**：在 `yjk_model.js:3342` 改为写入 `kind: "column"`，并在 `yjk_ui.js` 渲染下拉框时兼容旧存档的 `sm.kind === "col" || sm.kind === "column"`。

#### BUG-09：YJK 空间层不支持多选
- **文件位置**：`yjk_ui.js:1183-1240`、`yjk_ui.js:1407-1445`、`yjk_ui.js:4420-4435`、`yjk_ui.js:5165-5175`
- **实际行为**：空间层只维护单个对象 `ui.selSpace = { kind, id }`，无法 Shift+点选或框选多个空间点/空间杆进行批量改截面、改材料或批量删除。
- **复核与应对**：
  - 确认属实。改动涉及 3D 拾取、框选、高亮渲染、属性面板及 Delete 快捷键，排在 **P2** 单独迭代：将 `ui.selSpace` 升级为 `ui.selSpaceSet = { nodes: [], members: [], areas: [] }` 并保留 `ui.selSpace` 兼容首项。

---

### 3. 自由模式 / 全楼 3D 视图（`index.html` / `model_ui.js` / `solver.js`）

#### BUG-10：旧属性弹窗「复制 (`op-copy`)」后节点选区错指原节点
- **文件位置**：`index.html:14066-14067`
- **代码片段**：
  ```js
  selNodes = {}; selMembers = newMembers; selAreas = newAreas;
  Object.keys(map).forEach(function (k) { selNodes[k] = true; }); // BUG：k 是原节点 ID，应为 map[k]
  ```
- **实际行为**：复制完成后，选中的杆件/面是新复制出来的，但选中的节点仍然是**原位置旧节点**；若紧接着再次移动或删除，会误操作原模型节点。
- **复核与应对**：确认属实，1 行直接改为 `selNodes[map[k]] = true;`。

#### BUG-11：自由模式多选不同厚度/类型面单元改材料时被首块面覆盖
- **文件位置**：`model_ui.js:1164-1197`、`model_ui.js:1376-1406`（`#mui-sa-apply`）
- **实际行为**：`mui-sa-sec` 和 `mui-sa-mat` 已支持 `__mixed__`（混合保持不变），但 `mui-sa-t`（板厚）和 `mui-sa-etype`（单元类型）未做混合态保护，多选不同厚度的墙和板仅修改材料时，会把所有面的厚度和类型覆写成首块面。
- **复核与应对**：确认属实。对 `mui-sa-t`（不一致时留空占位）和 `mui-sa-etype`（不一致时增加 `__mixed__` 选项）补齐混合态检测，仅在用户修改或选择非混合项时覆写对应属性。

#### BUG-12：多选壳剖面线 (`selCuts`) 时删除/重置/对齐仅处理第一条 + 死代码
- **文件位置**：`index.html:13675-13680`（`selCutId`）、`index.html:17256-17285`（`#cut-del`、`#cut-restore`、`#cut-mid`、`#cut-align`）、`index.html:14070-14098`（`#pp-del`）
- **实际行为**：
  - `selCutId()` 只取 `Object.keys(selCuts)[0]`，导致 `#cut-del`、`#cut-restore`、`#cut-mid` 以及原报告漏列的 **`#cut-align`（`17282`）** 均只处理第一条；`#pp-del` 未处理 `selCuts`。
  - **额外发现**：`selCutId()` 第 13678 行在 `selCuts` 为空时会兜底返回 `model.cuts[last]`，导致 `#cut-del` 第 17259 行的“未选中剖面，是否删除全部”实际成了**死代码**（未选中时点删除会直接静默删掉最后一条）。
- **复核与应对**：
  - 批量操作改用 `Object.keys(selCuts).filter(k => selCuts[k]).map(Number)` 遍历全部选中剖面（覆盖 `#cut-del`、`#cut-restore`、`#cut-mid`、`#cut-align` 和 `#pp-del`）；
  - `#cut-del` 仅在 `selCuts` 真正为空时走 `confirm` 全删分支，恢复原设计语义。

#### BUG-13（二次审计新增，高危）：自由模式多选节点修改单轴坐标会导致节点坍缩合并
- **文件位置**：`model_ui.js:1266-1278`（`#mui-sn-coord`）、`index.html:13943-13950`（`#nd-coord`）
- **实际行为**：两处均为预填首个选中节点 `n0` 的 `(x, y, z)`，点应用时无条件将所有选中节点的 `x`、`y`、`z` 全部写成同一组值，随后立即调用 `mergeDuplicateNodes()`。典型场景下，用户多选屋面 5 个节点只想把标高 `z` 统一拉平到 `6.0m`，点应用后会瞬间把 5 个节点全部挪到 `(n0.x, n0.y, 6.0)` 并合并成 1 个点，直接破坏模型几何。
- **应对方案**：
  - 渲染时分别检测所选节点的 `x`、`y`、`z` 是否一致；不一致的坐标轴输入框置空并提示「混合（留空不变）」。
  - 应用时仅更新非空且合法的坐标分量（例如只填 `z=6.0` 就只改所有节点的 `z`，保留各自 `x/y`），杜绝误坍缩。

#### BUG-15（二次审计新增，高危）：自由模式杆件释放/偏心互相覆写且 `model_ui.js` 字段名与求解器不兼容
- **文件位置**：`model_ui.js:289-293, 1330-1340, 2020`、`index.html:20928-20945`（`#rel-apply`）、`solver.js:2288, 2299, 2927, 2949`
- **实际行为**：
  1. **多选互覆**：`#mui-sm-relapply` 与 `#rel-apply` 都把端部铰接和刚性偏心绑在同一应用按钮里，多选不同偏心的杆件仅改端铰会覆盖/清空所有杆件的偏心（反之亦然）。
  2. **字段名不兼容导致求解器完全忽略**：`solver.js` 和 `index.html` 绘图/求解逻辑只认 `memReleases[id] = { startM, endM }` 和 `memEcc[id] = { dxA, dyA, dzA, dxB, dyB, dzB }`；但 `model_ui.js`（第 289、293、1335、1336、2020 行）写入的是 `{ start, end }` 和 `{ ax, ay, az, bx, by, bz }`！导致自由模式新版面板和模板生成的端铰/偏心实际上对求解器完全不生效。
- **应对方案**：
  - 统一 `model_ui.js` 所有读写 `memReleases` / `memEcc` 的字段名为 `{ startM, endM }` 和 `{ dxA, dyA, dzA, dxB, dyB, dzB }`（并兼容读取旧键）；
  - 将 `#mui-sm-relapply` 与 `#rel-apply` 的端铰与偏心应用拆开或做混合态保护，互不覆写。

---

## 三、已核查确认正常（无需修改）的多选入口

经过二次全仓扫描，以下入口均已核查确认正确遍历全部选中项且无混合态破坏问题（已将原报告中发现隐患的 `nd-coord`、`mui-sn-coord`、`mui-sm-relapply`、`rel-apply`、`yp-apply-bm-load` 移出本表并纳入缺陷清单）：
- **自由模式 / 3D 视图（`index.html`）**：`nd-bc-apply`、`nd-bc-reset`、`op-move`、`pp-del`（点/杆/面部分）、`st-apply`、`area-apply`、`th-apply`、`dv-apply`、`dv-clear`、`dv-aapply`、`dv-aclear`、`dv-mesh`、`dv-amesh`、`nl-apply`、`nl-clear`、`ml-apply`、`ml-clear`、`al-apply`、`al-clear`、`mt-apply`、`sc-apply`、`rib-clear-loads`、`moveSelection`、`copySelectionArray`、`mirrorSelection`。
- **自由模式属性与编辑面板（`model_ui.js`）**：`mui-sn-bcapply`、`mui-sm-apply`（已规范实现 `smSecTouched + __mixed__`，可作为全仓参考模板）、`mui-sm-divapply`、`mui-sm-divsplit`、`mui-sm-stapply`、`mui-sa-divapply`、`mui-ed-exec`、`mui-topo-split`。
- **YJK 模式（近期已修复）**：框选带节点及 `moveStdSelection` 同步平移防碰撞（`yjk_ui.js`、`yjk_model.js`）。
- **其余模块全仓扫描结论**：已检查 `pro_tools.js`、`rebar_plan.js`、`design.js`、`solver.js`、`steel_toolbox.js`、`toolbox.js`、`dxf_io.js`、`load_cases.js` 等其余全部 `.js` 文件，均不直接依赖画布选区全局变量（`selNodes`/`selMembers`/`selAreas`/`selCuts`/`selSet`/`selSpace`），不存在同类画布多选遗漏。

---

## 四、建议修复优先级与分批应对计划

1. **第一批 · P0（直接影响几何/计算正确性与日常高频建模）**：
   - **BUG-13**（多选节点单轴改坐标防坍缩）
   - **BUG-15**（`model_ui.js` 释放/偏心字段名对齐求解器 + 防互覆）
   - **BUG-10**（`#op-copy` 1 行笔误修复）
   - **BUG-06**（YJK 框选单构件带端点识别为主构件详情）
   - **BUG-01、BUG-02、BUG-04、BUG-05 + BUG-14**（补齐 YJK 墙/斜撑/柱/梁批量面板，并统一引入 `touched + __mixed__` 混合态保护）
2. **第二批 · P1（多选体验完善与防误覆盖）**：
   - **BUG-03**（YJK 多选节点批量改 `dzTop`）
   - **BUG-07**（YJK 荷载面板 + 属性页两处楼板混合态保护）
   - **BUG-11**（自由模式多选面单元 `t`/`etype` 混合态保护）
   - **BUG-08 + BUG-16**（YJK 3D 批量分离到空间层 + 修复柱 `col`/`column` 类型不匹配）
3. **第三批 · P2（低频场景完善）**：
   - **BUG-12**（`selCuts` 批量删除/重置/对齐及修复 `selCutId` 死代码）
   - **BUG-09**（YJK 空间层升级多选 `ui.selSpaceSet` 全链路改造）

---

## 五、修复与测试验证记录

- **修改文件**：`yjk_model.js`、`yjk_ui.js`、`model_ui.js`、`index.html`、`tests/verify_multiselect_bugs.mjs`
- **新增专项测试**：`node tests/verify_multiselect_bugs.mjs` → **32 PASS / 0 FAIL**（覆盖 BUG-01 ~ BUG-16 全部 16 项）
- **既有回归测试**：
  - `tests/verify_yjk_slab_load_display.mjs` → **18 PASS / 0 FAIL**
  - `tests/verify_yjk_free_roundtrip.mjs` → **13 PASS / 0 FAIL**
  - `tests/verify_hinge_save_autoslab.mjs` → **19 PASS / 0 FAIL**
  - `tests/verify_yjk_compile.mjs` → **29 PASS / 0 FAIL**
  - `tests/verify_yjk_engineering.mjs` → **20 PASS / 0 FAIL**
  - `tests/verify_ui_disp_extrude_yjk_bc.mjs` → **24 PASS / 0 FAIL**
