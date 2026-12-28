# FrameLab 钢筋混凝土精细化算量与主体预算模块（对标 YJK-SMART & 广联达 GTJ）详细技术规格与实施计划书

> **文档状态**：实施蓝图 v2.1（四项顶层产品与架构决策全部确认，**含一级菜单「预算」完整 UI/UX 交互规范，暂不改写业务代码**）  
> **对标基准**：盈建科施工图钢筋统计 / YJK-SMART 智算工程量、广联达 GTJ（2021~2026）土建/钢筋算量  
> **遵循规范**：
> - 《混凝土结构施工图平面整体表示方法制图规则和构造详图》**22G101-1 / 22G101-2 / 22G101-3**（兼容切换 **16G101** 系列）
> - 《混凝土结构设计规范》**GB 50010-2010（2024 年版）** / 《建筑抗震设计规范》**GB 50011-2010（2016 年版）**
> - 《房屋建筑与装饰工程工程量计算规范》**GB 50854** / 《钢筋混凝土用钢》**GB/T 1499.1 & GB/T 1499.2**

---

## 目录

1. [模块定位、对标调研结论与四大已确认核心决策](#一模块定位对标调研结论与四大已确认核心决策)
2. [系统总体架构、数据流与现有代码衔接边界](#二系统总体架构数据流与现有代码衔接边界)
3. [22G101 / 16G101 规范基准参数表与基础数学模型](#三22g101--16g101-规范基准参数表与基础数学模型)
4. [三维拓扑识别、净跨/净高解算与混凝土净体积扣减算法](#四三维拓扑识别净跨净高解算与混凝土净体积扣减算法)
5. [五大类构件平法钢筋拆分与锚固长度完整公式库](#五五大类构件平法钢筋拆分与锚固长度完整公式库)
6. [主体结构直接工程费（预算造价）联动计价模型](#六主体结构直接工程费预算造价联动计价模型)
7. [标准化数据结构与公开 API 契约（`FrameRebarTakeoff`）](#七标准化数据结构与公开-api-契约framerebartakeoff)
8. [一级菜单「预算」UI 交互架构、跨模块联动与报表导出完整设计](#八一级菜单预算ui-交互架构跨模块联动与报表导出完整设计)
9. [分阶段开发里程碑、手算标准算例与自动化验收方案](#九分阶段开发里程碑手算标准算例与自动化验收方案)

---

## 一、模块定位、对标调研结论与四大已确认核心决策

### 1.1 YJK 算量模块 vs. 广联达 GTJ 深度对标矩阵

| 对标维度 | 广联达 GTJ（造价行业对量金标准） | YJK 施工图钢筋统计 / YJK-SMART | FrameLab 钢筋算量与预算模块设计方案 |
| :--- | :--- | :--- | :--- |
| **建模与配筋来源** | 造价员二次翻模或 CAD 导图识别，改设计方案需重新导图对位。 | **设计-算量同平台同源**：直接读取三维结构模型、材料强度、抗震等级与施工图平法归并配筋。 | **100% 同源直通**：零二次建模，直接消费 `FrameDesign.runDesign` 的平法成果（`beamChains` / `members` / `areas`）及 `FrameRaft` / 独基 / 承台数据；修改任意截面或配筋毫秒级重算全楼用钢量与造价。 |
| **几何扣减基准** | 三维布尔实体扣减（柱通高、梁断至柱/墙边、板断至梁/墙边）。 | 从结构计算轴线模型扣除支座截面尺寸，解算每跨净长 $l_n$ 与每层柱净高 $H_n$。 | 建立**三维节点-支座面几何扣减器（Net-Span Resolver）**：精确求取梁端柱/墙/主梁支座宽、偏心距与净跨 $l_n$，同时按 GB 50854 清单规则扣除节点重叠混凝土体积。 |
| **钢筋长度口径** | 默认采用**外皮预算长度**（直段外包尺寸 + 弯钩增加值，不扣弯曲量度差）；翻样软件（GQI）采用中心线长度。 | 默认遵循 22G/16G101 图集锚固搭接构造，支持调整算量参数与广联达对量。 | **双口径引擎（决策 1 已确认）**：默认**「外皮预算长度」**与广联达 GTJ 零偏差对齐；支持一键切换**「中心线翻样下料长度（扣除弯曲调整值）」**用于施工下料复核。 |
| **基础与插筋边界** | 建基础层则自动生成柱/墙基础插筋；不建基础则无插筋。 | 上部施工图模块可独立统计上部结构，也可接基础模块统计插筋与基础网片。 | **上部/含基础三态开关（决策 2 已确认）**：支持**「仅统计 ±0.000 以上上部结构」**、**「上部 + 基础插筋（实体或虚拟 800mm 基础）」**与**「全楼含实体基础网片」**。 |
| **定尺与接头计量** | 按直径阈值自动区分绑扎搭接（加长 $+l_{lE}$）与机械套筒/电渣压力焊（不加长，单独统计**接头个数**供套定额）。 | 支持定尺长度（9m/12m）断料与接头个数统计。 | **分方向+分直径连接策略**：水平筋与竖向筋独立设定绑扎/电渣压力焊/直螺纹套筒直径分界线，自动累计各直径规格**套筒与焊接接头个数**。 |
| **可核查性（计算式）** | 右键「查看计算式」列出每根钢筋中文算式与三维排布，是预算对量的核心依据。 | 提供分层分构件钢筋明细表、钢筋汇总表及「对比钢筋用量」方案比选。 | **逐根中文计算式 + 矢量钢筋简图 SVG + 22G101 图集页码索引 + 构件排布详图 SVG + 三维画布双向定位 + 方案对比**。 |
| **工程预算计价** | GTJ 导出工程量至 GCCP 云计价套定额组价。 | 侧重实物工程量（t、m³），不含直接造价合价。 | **内置主体直接工程费预算表（决策 3 已确认）**：内置可编辑综合单价表（分档钢筋 元/t、分标号砼 元/m³、分直径套筒/焊头 元/个、可选模板 元/m²），一键输出主体总造价（万元）与单方造价（元/m²）。 |
| **产品导航形态** | 独立算量桌面软件。 | 施工图模块内嵌统计 + 独立 YJK-SMART 一级平台。 | **独立一级菜单 `预算` + `设计` 同源回写联动（决策 4 已确认）**：排在 `筏板` 之后统一收口上部+下部工程量，并为后续门式刚架详图与钢结构预算预留统一造价中心。 |

### 1.2 FrameLab 现行代码工程量误差根源定位（精确到文件与行号）

1. **[design.js:7155-7166](file:///E:/app_scr/framelab/design.js#L7155-L7166)**：`runDesign` 汇总 `rebarWt` 时，对梁直接取 `(asRealTop.area + asRealBot.area) * L * 7850`，完全忽略了支座负筋在 $l_n/3$、$l_n/4$ 截断、通长筋端支座弯锚、腰筋拉筋、箍筋加密区、次梁吊筋与附加箍筋；对柱直接乘杆件轴线长 `L`，忽略了插筋、搭接与复合内箍。
2. **[overall_report.js:1945-1952](file:///E:/app_scr/framelab/overall_report.js#L1945-L1952) & [overall_report.js:2069](file:///E:/app_scr/framelab/overall_report.js#L2069)**：第 10 章对杆件按 `asReal.area * L * 7850 * 1.25`（无实配时按 `vol * 110`）粗估，对剪力墙与楼板一律硬编码 `vol * 95 kg/m³`，且混凝土体积 `A_m2 * L` 未扣除梁柱交接与梁板重叠区。
3. **[design.js:1200-1216](file:///E:/app_scr/framelab/design.js#L1200-L1216)**：`calcAnchorageLengths` 使用 `Math.ceil((alpha * (fy / ft) * d) / 5) * 5`。例如 `C30 + HRB400 + C20` 一级抗震：公式得 $l_{ab}=\lceil 0.14 \times \frac{360}{1.43} \times 20 / 5 \rceil \times 5 = 705\text{mm}$，$l_{aE}=\lceil 705 \times 1.15 / 5 \rceil \times 5 = 815\text{mm}$；而 **22G101-1 表**规定 `C30 + HRB400` 的 $l_{ab}=35d=700\text{mm}$，一二级抗震 $l_{aE}=40d=800\text{mm}$！每根锚固头差 `15mm`，全楼上万个锚固头就会产生显著系统性偏差。算量引擎必须严格采用 **22G101/16G101 官方查表法**。

### 1.3 已确认的四大顶层设计决策

- **决策 1（长度口径）**：默认主口径为**「广联达 GTJ 预算外皮长度」**（按外包直段尺寸 + 标准弯钩增加值，不扣减中间弯折处的弯曲量度差）；高级设置内提供**「施工翻样下料中心线长度」**切换开关（自动按钢筋弯弧内径 $D$ 扣减 45°/60°/90°/135° 弯曲调整值）。
- **决策 2（基础与插筋范围）**：提供清晰的统计范围三态控制：
  - `superOnly`（仅统计 $\pm 0.000$ 或嵌固面以上上部结构：不含基础本体与首层柱/墙基础插筋，专用于与纯上部算量表对量）；
  - `withDowels`（上部结构 + 首层柱/墙基础插筋：若已建实体筏板/独基/承台则自动读取各柱脚下的真实基础厚度 $h_f$ 与保护层 $c_f$；若未建基础模型，则采用可配置的**虚拟基础厚度 `virtualFndThickMm = 800mm`、`virtualFndCoverMm = 40mm`** 自动生成首层柱/墙插筋与基础内稳固箍）；
  - `fullBuilding`（全楼含实体基础：当工程包含 `FrameRaft` 筏板基础或独基/承台设计成果时，完整统计上部结构 + 基础插筋 + 基础底顶钢筋网片/附加筋/马凳支架）。
- **决策 3（预算直接费联动）**：在算量引擎与工作台内置**《主体结构钢筋混凝土直接工程费计价表》**，默认预置国内主流市场参考综合单价（支持用户逐项手改、保存本地单价库并随工程文件持久化），实时联动输出钢筋分规格合价、混凝土分标号合价、机械套筒/焊接头合价、模板参考合价、**主体结构总造价（万元）**与**单方造价（元/m²）**。
- **决策 4（一级菜单 `预算` + `设计` 同源回写与双向深链）**：
  - 将模块升格为与 `设计`、`筏板` 平级的**独立一级菜单 `预算`**，主菜单顺序定为：**`建模 → 荷载 → 检查 → 分析 → 结果 → 设计 → 筏板 → 预算 ｜ 设置`**；
  - 既符合「先上部设计 → 再下部基础 → 最后全楼造价汇总收口」的正向工程动线，避免挤爆已有 12 项按钮的 `设计` Ribbon，又为下一步接入**「门式刚架详图下料与钢结构预算（型钢、连接板、高强螺栓、檩条、涂装面积）」**提供统一的造价工作台容器；
  - 底层算量内核同时自动回写 `设计 → 指标报表第 10 章` 与 `单构件详细计算书尾部摘要`，确保全软件工程量数字 **100% 唯一同源**，并提供 **`设计 ↔ 预算` 一键双向深链跳转**。

---

## 二、系统总体架构、数据流与现有代码衔接边界

### 2.1 模块拆分（算法内核与 UI 控制器彻底解耦）

严格遵循仓库与 `raft_model.js` + `raft_ui.js` 一致的「零 DOM 纯计算内核 + 独立视图控制器」分层模式：
1. **零 DOM 纯 JS 算量与计价内核 [rebar_takeoff.js](file:///E:/app_scr/framelab/rebar_takeoff.js)**（挂载 `globalThis.FrameRebarTakeoff` 与 `module.exports`）：
   - 纯数学、拓扑、规范查表、构件钢筋拆分、定尺接头统计、直接工程费计价、纯字符串 SVG 图形生成与 Excel/CSV/HTML 导出；
   - 可在 **浏览器主线程**、**Web Worker（`compute_worker.js`）**、**Neutralino 桌面端**与 **Node.js 无头管线（`headless.js`）** 中零差异运行。
2. **一级菜单「预算」交互工作台控制器 [budget_ui.js](file:///E:/app_scr/framelab/budget_ui.js) + 样式表 [budget.css](file:///E:/app_scr/framelab/budget.css)**（挂载 `globalThis.FrameBudgetUI`，与 `raft_ui.js` 并列）：
   - 接管 `D.menu === "budget"` 时的专属 Ribbon（`[data-rib="budget"]`）、左侧分层/分构件导航树（`#pane-budget`）与右侧自适应工作舞台（`#budgetStage` + 原生 `#stageRight` 三维/平面画布分栏复用）；
   - 处理三维构件双向点选高亮、SVG 悬停闪烁联动、算式拆解浮卡、单价内联编辑、方案基准锁定对比及跨模块深链跳转（`FrameBudgetUI.openForComponent(...)`）。

### 2.2 全链路数据流架构图

```mermaid
flowchart TB
    subgraph Source["1. 同源结构与配筋输入层（只读消费，零侵入）"]
        S1["model (nodes/members/areas/storyMeta)\n+ memMat / memSec / areaMat / areaSec"]
        S2["yjkProject + compileMap\n(stdFloors / storyAssembly / 导荷板多边形与洞口)"]
        S3["designRes (FrameDesign.runDesign 输出)\nbeamChains / members(cage,stirrup,pingfa) / areas(wall,slab)"]
        S4["foundation (FrameRaft.results.rebar.grouped\n+ 独基 calcFooting / 承台 calcPileCap)"]
        S5["takeoffCfg (算量规则配置) + priceCfg (综合单价配置)"]
    end

    subgraph Core["2. FrameRebarTakeoff 零 DOM 算量内核 (rebar_takeoff.js)"]
        C1["NormativeTableEngine\n22G101/16G101 锚固搭接查表 · 国标比重表 · 外皮/中心线弯钩与量度差"]
        C2["TopologyAndNetSpanResolver\n梁端柱/墙/梁支座几何 · 梁净跨 ln · 跨层柱列 ColumnStack · 墙肢列 · 砼净体积扣减"]
        C3["BeamChainSplitter\nKL/WKL/L/XL/LL 10类钢筋拆分 + 复合箍拆解 + 立面排布坐标"]
        C4["ColumnStackSplitter\n基础插筋(实体/虚拟) + 层间连接/变截面 + 顶层边角中柱封顶 + 核心区箍筋"]
        C5["ShearWallSplitter\nYBZ/GBZ 边缘构件 + 扣暗柱净墙身水平/竖向分布筋 + 梅花拉筋 + 洞口补强"]
        C6["SlabAndFoundationSplitter\n板底筋 + 跨公共梁去重负筋 + 分布筋 + 马凳筋 + 筏板/独基(0.9缩减)/承台"]
        C7["StockSpliceAndAggregator\n9m/12m定尺断料 · 绑扎增量/套筒焊头计数 · 分层/分构件/分规格多维聚合"]
        C8["DirectCostEstimator\n钢筋分档合价 + 砼分标号合价 + 套筒/焊头合价 + 模板参考费 -> 总造价 & 元/m²"]
    end

    subgraph Consumers["3. 一级菜单『预算』工作台与跨模块联动层"]
        U1["一级菜单『预算』(budget_ui.js + budget.css)\n专属 Ribbon + 左侧构件树 + 三维画布/22G101排布SVG/计算式表同屏双向联动"]
        U2["单构件计算书 (calcbook.js)\n尾部构件用钢量摘要卡 + 『📊 在预算中查看拆分计算式 →』深链"]
        U3["总体指标报告第10章 (overall_report.js)\n同源回写精确用钢量、砼净体积与含钢量 kg/m² + 一键跳预算"]
        U4["工程导出与无头管线 (headless.js / project_io.js)\n多Sheet Excel(.xls) · CSV · 独立预算与计算式手册 HTML · takeoff.json"]
    end

    S1 & S2 & S3 & S4 & S5 --> C1 & C2
    C1 & C2 --> C3 & C4 & C5 & C6
    C3 & C4 & C5 & C6 --> C7 --> C8
    C7 & C8 --> U1 & U2 & U3 & U4
```

### 2.3 上游现有数据结构精确字段映射表

算量引擎严格读取现有代码已产出的真实字段，并针对自由 2D/3D 模型（无 `yjkProject`）提供完整回退：

| 构件类别 | 上游对象路径 | 读取的核心字段 | 自由模型（无 YJK 标准层）回退机制 |
| :--- | :--- | :--- | :--- |
| **连续梁整链** | `designRes.beamChains[k]`（[design.js:3981](file:///E:/app_scr/framelab/design.js#L3981)） | `chainId`, `code`, `prefix` (`KL`/`WKL`/`L`/`XL`/`LL`), `isNonFrame`, `isCoupling`, `isPureCant`, `dim`, `cenStirrup`, `topContMain`, `topContSpec`, `topErect`, `botCont`, `botContSpec`, `cenWaist`, `cenDiag`, `cenElev`, `supportDetails[]` (`merged`, `text`, `left`, `right`), `spanInSitu[]` (`midTop`, `midBot`, `stirrup`, `waist`, `dim`, `elev`), `intersections[]` (`spanIdx`, `nAddStir`, `addStirText`, `hangerText`, `bSubMm`), `memberIds[]` | `coordinateAllBeamChainsPingfa` 本身即基于三维 `model` 运行，YJK 模式与自由 3D 模式产出完全一致；若某单跨梁未入链，回退读取 `designRes.members[mid].pingfa`。 |
| **单跨梁明细** | `designRes.members[mid]`（[design.js:2905](file:///E:/app_scr/framelab/design.js#L2905)） | `L`, `mat`, `grade`, `geom` (`b`, `h`, `c`), `seismic` (`id`), `env` (`cBeam`, `cCol`), `zones[0..2]` (`top.bar`, `bot.bar`, `shear.stir`), `waist` (`kind`=`G`/`N`, `n`, `nPerSide`, `d`, `tag`, `tieText`), `couplingInfo` (`needDiagRebar`, `diagText`) | 直接可用。 |
| **框架柱** | `designRes.members[mid]`（`kind==="col"`, [design.js:2876](file:///E:/app_scr/framelab/design.js#L2876)） | `L`, `mat`, `grade`, `sec` (`type`, `b`, `h`, `d`), `geom` (`b`, `h`, `c`), `seismic` (`id`), `cage` (`cornerDia`, `sideDia`, `nx`, `ny`, `nTotal`, `asTotal`, `tag`), `colBars` (`corner`, `side`), `stirrup` (`legs`, `d`, `s`, `tag`, `text`) | 有 `storyMeta` 时按 `storyNo` + 顶底共享节点串联柱列；无 `storyMeta` 时按共节点 $(x,y)$ 容差 `20mm` 自下而上串联竖向柱列。 |
| **剪力墙** | `designRes.areas[aid]`（`kind==="wall"`, [design.js:5769](file:///E:/app_scr/framelab/design.js#L5769)） | `mat`, `t` (m), `hw` (墙长 m), `Hw` (层高 m), `isConstrainedEdge`, `lc` (边缘构件长 mm), `edgeText` / `planInfo.edgeBarText` (`nEdgeBars`+直径), `horizSpec` (`dia`, `gap`, `layers`), `vertSpec` (`dia`, `gap`, `layers`)；洞口从 `yjkProject.stdFloors[].walls[].openings` 经 `compileMap.areas[aid]` 反查 | 自由壳墙无 `compileMap` 时，从 `model.areas[aid].nodes` 三维顶点坐标解算墙片平面起止线段 $(x_1,y_1)\to(x_2,y_2)$ 与底顶标高 $[z_{\text{bot}}, z_{\text{top}}]$。 |
| **楼板** | ① YJK 导荷板：`FrameRebarPlan.buildFloorRebarSceneFromYJK` / `designClassicSlab`（[design.js:6165](file:///E:/app_scr/framelab/design.js#L6165)）<br>② 壳板：`designRes.areas[aid]`（`kind==="slab"`, [design.js:6211](file:///E:/app_scr/framelab/design.js#L6211)） | `t`, `mat`, `grade`, `env.cSlab`, `lx`, `ly`, `pts[]`, `fixedEdges` (`L/R/B/T`), `specX` (`botX`), `specY` (`botY`), `specTopL`, `specTopR`, `specTopB`, `specTopT`（均含 `dia`, `gap`, `layers`） | 若有 `yjkProject`，遍历每层非洞口 `stdFloor.slabs`（若为 `femShell` 优先读 `designRes.areas[aid]`，若为 `twoWay/oneWay` 调用 `designClassicSlab`）；若为自由模型，遍历 `model.areas` 中 `etype==="slab"` 或水平壳单元。 |
| **基础** | `state.foundation`（[raft_model.js:3866](file:///E:/app_scr/framelab/raft_model.js#L3866)）及可选 `state.footings` / `state.pileCaps` | `fnd.params` (`conc`, `rebar`, `cover`, `thick`), `fnd.rafts[].pts`, `fnd.piers[]`, `fnd.thickenZones[]`, `fnd.rebarPlan.grouped` (`base.xBot/yBot/xTop/yTop`, `addZones[]`) | 未建实体基础时，根据 `takeoffCfg.foundationScope` 决定跳过插筋或按虚拟基础厚 `800mm` 生成首层柱/墙基础插筋。 |

---

## 三、22G101 / 16G101 规范基准参数表与基础数学模型

### 3.1 受拉钢筋基本锚固长度 $l_{ab}$ 官方整数倍数表（22G101-1 P61）

算量模块内置精确查表矩阵 `LAB_MULT_TABLE[rebarGrade][concGrade]`（表中数值为直径倍数 $k$，即 $l_{ab} = k \cdot d$；当混凝土强度高于 `C60` 时一律按 `C60` 取值）：

| 钢筋牌号（代号） | 直径分档 | C20 | C25 | C30 | C35 | C40 | C45 | C50 | C55 | $\ge$C60 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **HPB300 (`A`)** | $d \le 25$ | `40` | `34` | `30` | `28` | `25` | `24` | `23` | `22` | `21` |
| **HRB400 (`C`)** | $d \le 25$ | `46` | `40` | `35` | `32` | `29` | `27` | `26` | `25` | `24` |
| **HRB400 (`C`)** | $d > 25$ | `51` | `44` | `39` | `35` | `32` | `30` | `29` | `27` | `26` |
| **HRB500 (`D`)** | $d \le 25$ | `58` | `50` | `43` | `40` | `36` | `34` | `32` | `31` | `30` |
| **HRB500 (`D`)** | $d > 25$ | `64` | `55` | `48` | `44` | `40` | `38` | `35` | `34` | `33` |

> **注（与广联达 GTJ 查表逻辑 100% 一致）**：
> 1. **抗震基本锚固长度 $l_{abE}$**：
>    - 一、二级抗震（`g1` / `g2`）：$\zeta_{aE} = 1.15$；
>    - 三级抗震（`g3`）：$\zeta_{aE} = 1.05$；
>    - 四级抗震及非抗震（`g4` / `none`）：$\zeta_{aE} = 1.00$；
>    - 22G101-1 表中 $l_{abE}$ 倍数定义为 $k_{abE} = \text{round}(k_{ab} \times \zeta_{aE})$（例如 `C30 + HRB400, d≤25`：一二级 $\text{round}(35 \times 1.15) = \text{round}(40.25) = 40 \rightarrow 40d$；三级 $\text{round}(35 \times 1.05) = \text{round}(36.75) = 37 \rightarrow 37d$；`C25 + HRB400, d≤25`：一二级 $40 \times 1.15 = 46d$；`C35 + HRB400, d≤25`：一二级 $\text{round}(32 \times 1.15) = \text{round}(36.8) = 37d$）。
>    - 配置项 `anchorageRoundingMode` 默认设为 `"table_kd"`（使用 22G101 印刷表的整数倍 $k_{abE} \cdot d$，与广联达 GTJ 默认表完全吻合），同时提供 `"exact_mm"`（$l_{ab} \times \zeta_{aE}$ 四舍五入至 `1mm`）供特殊地区审图核对。
> 2. **受拉钢筋锚固长度 $l_a / l_{aE}$**：
>    - $l_a = \max(\zeta_a \cdot l_{ab},\ 200\text{mm})$，$l_{aE} = \max(\zeta_a \cdot l_{abE},\ 200\text{mm})$（注：上表 $d>25$ 行已内置了 $1.10$ 直径修正系数；若用户勾选环氧树脂涂层钢筋则额外连乘 $1.25$）。
> 3. **弯锚平直段基准**：
>    - 22G101-1 规定梁/柱/板端支座弯锚最小平直段为 $0.4 l_{abE}$（非抗震为 $0.4 l_{ab}$），22G101 明确规定平直段与弯折段（$15d$）**均为包含弯弧在内的外包投影长度**。

### 3.2 纵向受拉钢筋搭接长度 $l_l / l_{lE}$ 模型

$$l_l = \max\big(\text{round}(\zeta_l \cdot l_a),\ 300\text{mm}\big), \qquad l_{lE} = \max\big(\text{round}(\zeta_l \cdot l_{aE}),\ 300\text{mm}\big)$$

- **接头面积百分率系数 $\zeta_l$**：
  - 接头率 $\le 25\%$（梁贯通筋默认）：$\zeta_l = 1.2$；
  - 接头率 $= 50\%$（柱纵筋、剪力墙竖向分布筋默认）：$\zeta_l = 1.4$；
  - 接头率 $= 100\%$：$\zeta_l = 1.6$。
- **异径钢筋搭接规则**：当两根不同直径钢筋（$d_1 \ne d_2$）绑扎搭接时，严格按**较细钢筋直径 $\min(d_1, d_2)$** 查取 $l_l / l_{lE}$。

### 3.3 GB/T 1499 国标公称线密度（理论比重）标准表

默认采用国家预算定额与广联达 GTJ 标准比重表 `NOMINAL_WEIGHT_KG_M`（并支持在设置中切换为精确公式 $\rho(d) = 0.00616538 \cdot d^2$）：

| 直径 $d$ (mm) | `6` | `6.5` | `8` | `10` | `12` | `14` | `16` | `18` | `20` | `22` | `25` | `28` | `32` | `36` | `40` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **国标比重 (kg/m)** | `0.222` | `0.260` | `0.395` | `0.617` | `0.888` | `1.210` | `1.580` | `2.000` | `2.470` | `2.980` | `3.850` | `4.830` | `6.310` | `7.990` | `9.870` |

### 3.4 双口径长度算法：外皮预算长度 vs. 中心线翻样下料长度

设钢筋直径为 $d$，规范规定的弯弧内直径为 $D$（按 GB 50010 / 22G101-1：HPB300 取 $D=2.5d$；HRB400 当 $d \le 25$ 取 $D=4d$、$d > 25$ 取 $D=6d$；HRB500 当 $d \le 25$ 取 $D=6d$、$d > 25$ 取 $D=7d$；箍筋/拉筋弯折当纵筋较粗时按规范取 $D=4d$ 或 $2.5d$）：

1. **模式一：广联达 GTJ 预算长度（`lengthMode = "budget_outer"`，默认）**
   - **纵筋 90° 弯折（如端支座弯锚 $15d$、顶层柱弯折 $12d$、板负筋弯折 $h_s - 2c$）**：直接将各段外包投影尺寸相加，**弯曲调整值 $= 0$**：
     $$L_{\text{budget}} = \sum L_{\text{outer,straight}}$$
   - **光圆钢筋（HPB300 `A`）末端 180° 半圆弯钩**：单侧增加值 $= 6.25d$（平直段 $3d$ + 半圆弯弧增量 $3.25d$）。
   - **抗震箍筋/拉筋末端 135° 弯钩单侧增加值 $\Delta_{\text{hook,135}}$**：
     - 设平直段 $l_{\text{st}} = \max(10d,\ 75\text{mm})$（非抗震箍筋可设 $\max(5d, 50\text{mm})$）；
     - **GTJ2021+ 精确模式（默认 `stirrupHookMode = "gtj_exact"`）**：
       - 对 HRB400（$D=4d$）：弯弧增量 $= 2.89d \implies \Delta_{\text{hook,135}} = \max(10d, 75) + 2.89d$（当 $d \ge 8$ 时即 **$12.89d$**）；
       - 对 HPB300（$D=2.5d$）：弯弧增量 $= 1.90d \implies \Delta_{\text{hook,135}} = \max(10d, 75) + 1.90d$（当 $d \ge 8$ 时即 **$11.90d$**；当 $d=6$ 时为 $75 + 1.9\times 6 = 86.4 \approx 86\text{mm}$）。
     - **经典预算定额模式（`stirrupHookMode = "classic_11_9d"`）**：不分钢筋级别统一取 $\max(10d, 75) + 1.9d$（$d \ge 8$ 时即经典 **$11.9d$**）。
   - **矩形封闭外箍预算单长**（梁/柱截面 $b \times h$，保护层为**至箍筋外皮**距离 $c$）：
     $$L_{\text{stir,outer}} = 2 \times \big((b - 2c) + (h - 2c)\big) + 2 \times \Delta_{\text{hook,135}}$$

2. **模式二：施工翻样中心线长度（`lengthMode = "shop_centerline"`，可选切换）**
   - 任意转角 $\theta$（弧度 $\theta_{\text{rad}} = \theta \cdot \pi / 180$，外包切线交点至切点长 $(D/2 + d) \tan(\theta/2)$，中心线弧长 $(D/2 + d/2) \theta_{\text{rad}}$）的**单处弯曲量度差（扣减值）$\delta(\theta)$**：
     $$\delta(\theta) = 2\left(\frac{D}{2} + d\right)\tan\frac{\theta}{2} - \left(\frac{D}{2} + \frac{d}{2}\right)\theta_{\text{rad}}$$
     - 对 HRB400（$D=4d$）：$\delta(90^\circ) = 6d - 2.25\pi d \approx \mathbf{2.29d}$（外包减中线：实际 $2(2d+d)\tan 45^\circ - 2.5d\frac{\pi}{2} = 6d - 3.927d = \mathbf{2.073d}$），$\delta(45^\circ) \approx \mathbf{0.52d}$，$\delta(60^\circ) \approx \mathbf{0.85d}$；
   - 翻样下料单长：
     $$L_{\text{shop}} = \sum L_{\text{outer,straight}} - \sum_{k} \delta(\theta_k) + \sum \Delta_{\text{end\_hook,center}}$$
   - 封闭矩形箍筋中心线单长（3 个 90° 转角 + 2 个 135° 弯钩）：
     $$L_{\text{stir,shop}} = 2\big((b - 2c - d) + (h - 2c - d)\big) - 3\delta_{\text{center}}(90^\circ) + 2\left[\frac{3\pi}{4}\left(\frac{D}{2}+\frac{d}{2}\right) + \max(10d, 75)\right]$$

### 3.5 原材料定尺断料与接头统计模型

针对连续通长钢筋（梁通长筋、剪力墙超长水平筋、筏板超长通长网片筋等，设不含搭接的几何连续展开长为 $L_{\text{raw}}$，定尺长度为 $L_{\text{stock}}$，默认水平筋 `9000mm`、竖向筋按自然层高一断或超定尺断料）：

1. **连接方式自动判定函数 `resolveSpliceMethod(dia, dir, cfg)`**：
   - 水平筋（`dir = "horiz"`）：
     - $d < \text{cfg.horizMechMinDia}$（默认 `16mm`） $\rightarrow$ **`"lap"`（绑扎搭接）**；
     - $d \ge \text{cfg.horizMechMinDia}$ $\rightarrow$ **`"coupler"`（直螺纹套筒机械连接）**。
   - 竖向筋（`dir = "vert"`，柱纵筋、暗柱纵筋、墙竖向筋）：
     - $d < \text{cfg.vertWeldMinDia}$（默认 `14mm`） $\rightarrow$ **`"lap"`（绑扎搭接）**；
     - $\text{cfg.vertWeldMinDia} \le d < \text{cfg.vertMechMinDia}$（默认 `14mm ~ 20mm`） $\rightarrow$ **`"esw"`（电渣压力焊，可配置直接全用套筒）**；
     - $d \ge \text{cfg.vertMechMinDia}$（默认 `22mm`） $\rightarrow$ **`"coupler"`（直螺纹套筒机械连接）**。
2. **超定尺接头个数与搭接加长精确公式**：
   - 若 $L_{\text{raw}} \le L_{\text{stock}}$：超定尺接头数 $n_{\text{sp}} = 0$，搭接加长 $\Delta L_{\text{lap}} = 0$；
   - 若 $L_{\text{raw}} > L_{\text{stock}}$：
     - 当采用**套筒（`coupler`）或焊接（`esw`）**时：钢筋无重叠损耗，每根钢筋定尺接头数 $n_{\text{sp}} = \lceil L_{\text{raw}} / L_{\text{stock}} \rceil - 1$，$\Delta L_{\text{lap}} = 0$，计入该直径接头台账 `count * n_sp` 个；
     - 当采用**绑扎搭接（`lap`）**时：每增加一个搭接头，有效推进长度为 $(L_{\text{stock}} - l_{lE})$，因此：
       $$n_{\text{sp}} = \left\lceil \frac{L_{\text{raw}} - L_{\text{stock}}}{L_{\text{stock}} - l_{lE}} \right\rceil, \qquad \Delta L_{\text{lap}} = n_{\text{sp}} \times l_{lE}$$

---

## 四、三维拓扑识别、净跨/净高解算与混凝土净体积扣减算法

### 4.1 梁端支座三维几何精确解算（`resolveBeamEndSupport`）

对模型中每一根水平/微倾混凝土梁杆件 $m$（起点节点 $A(x_A, y_A, z_A)$，终点节点 $B(x_B, y_B, z_B)$，轴线长 $L_{\text{axis}}$，沿梁单位方向向量 $\mathbf{u} = (u_x, u_y)$）：

1. **框架柱支座匹配**：
   - 若节点 $P \in \{A, B\}$ 连接有竖向混凝土柱（或距离柱中心在柱截面外包矩形内）：
   - 设柱截面在全局 X、Y 轴向尺寸为 $B_x, H_y$（支持任意柱旋转角 $\alpha_{\text{col}}$），沿梁轴线方向 $\mathbf{u}$ 射线与柱截面多边形求交：
     - 柱中心沿 $+\mathbf{u}$（伸向梁跨内侧）至柱面的距离为 $c_{\text{in}}$；
     - 柱中心沿 $-\mathbf{u}$（伸向梁端外侧背水面）至柱外皮的距离为 $c_{\text{out}}$；
     - 沿梁方向柱总宽 $h_c = c_{\text{in}} + c_{\text{out}}$（无偏心正交矩形柱时 $c_{\text{in}} = c_{\text{out}} = h_c / 2$；若梁柱存在偏心 `memEcc`，精确反映内侧扣减 $c_{\text{in}}$ 与外侧锚固可用宽度 $h_c - c_{\text{col}}$！）。
2. **剪力墙支座匹配**：
   - **顺墙方向锚入墙端**（梁与墙肢共线，如连梁 `LL` 或边框梁锚入墙肢）：支座深入可用长度 $= \text{墙肢全长 } h_w$（直锚条件充裕），净跨扣减节点嵌入墙内段 $c_{\text{in}}$；
   - **垂直/斜交搭在剪力墙平面外**（平面外搁置在墙厚 $b_w$ 上）：支座沿梁方向总宽 $h_c = b_w / |\sin\theta|$，$c_{\text{in}} = c_{\text{out}} = h_c / 2$（此时通常走弯锚 $(h_c - c_{\text{wall}}) + 15d$，并按非框架梁或铰接端构造校验）。
3. **主梁支座匹配（次梁 `L` 搭在主梁 `KL` 上）**：
   - 识别节点 $P$ 处与之相交的主梁（刚度/梁高更大或两端有柱墙支承）：沿次梁方向支座宽 $h_c = b_{\text{main}} / |\sin\theta|$，$c_{\text{in}} = c_{\text{out}} = h_c / 2$。
4. **悬挑自由端**：
   - 节点 $P$ 无柱、无墙、无相交主梁且无竖向位移约束：$h_c = 0, c_{\text{in}} = 0, c_{\text{out}} = 0$，标记 `supportType = "free_tip"`。
5. **本跨梁精确净长 $l_n$**：
   $$l_n = \max\big(100\text{mm},\ L_{\text{axis}} \times 1000 - c_{\text{in},A} - c_{\text{in},B}\big)$$

### 4.2 跨层竖向柱列（`ColumnStack`）串联与顶层「中柱 / 边柱 / 角柱」自动判别

1. **竖向柱列串联**：
   - 将全楼所有混凝土柱按水平中心坐标 $(x,y)$ 聚类（容差 `50mm`，兼容变截面柱偏心收进），按柱底标高 $z_{\text{bot}}$ 升序排列为连续柱列 `Stack = [col_1, col_2, ..., col_K]`。
   - 对每一层柱段 $k$：提取本层层高 $H_k = z_{\text{top},k} - z_{\text{bot},k}$，柱顶四面相连梁的最大梁高 $h_{\text{beam,max},k}$（无梁楼盖取板厚 $h_s$），得**本层柱净高 $H_{n,k} = H_k - h_{\text{beam,max},k}$**。
2. **顶层「角柱 / 边柱 / 中柱」平面拓扑精确分类算法**：
   - 在柱列最顶层节点 $P_{\text{top}}$ 处，统计从 $P_{\text{top}}$ 出发的所有本层屋面梁向量集合 $\{\mathbf{v}_1, \mathbf{v}_2, \dots, \mathbf{v}_m\}$，投影到柱截面局部正交轴 $(+\mathbf{e}_x, -\mathbf{e}_x, +\mathbf{e}_y, -\mathbf{e}_y)$ 四个象限方向：
     - 若 `+X / -X` 两侧均有框架梁 **且** `+Y / -Y` 两侧均有框架梁（四面有梁）$\rightarrow$ **`"interior"`（中柱）**；
     - 若一个主轴方向两侧均有梁，而另一主轴方向**仅单侧有梁**（三面有梁，如外墙柱）$\rightarrow$ **`"edge_x"` 或 `"edge_y"`（边柱）**，缺失梁的外法线侧标记为「柱外侧纵筋边」；
     - 若 X 方向仅单侧有梁 **且** Y 方向也仅单侧有梁（两面正交有梁，位于建筑转角）$\rightarrow$ **`"corner"`（角柱）**，缺失梁的两条相邻外边全部标记为「柱外侧纵筋边」！

### 4.3 混凝土净体积三维扣减规则（对齐 GB 50854 清单计价规范）

为使第 10 章与预算表中的混凝土工程量（$\text{m}^3$）同步达到广联达土建算量精度，严格执行以下优先级扣减链（**柱/墙 $\succ$ 梁 $\succ$ 板**）：
1. **柱混凝土净体积**：按层高全高贯通计算 $V_{\text{col}} = A_{\text{col}} \times H_{\text{story}}$（柱与梁、板相交节点核心区体积 100% 归柱）；
2. **剪力墙混凝土净体积**：$V_{\text{wall}} = (L_{\text{wall,net}} \times H_{\text{story}} - \sum A_{\text{opening}}) \times t_{\text{wall}}$（扣除与框架端柱重叠段及门窗洞口体积）；
3. **梁混凝土净体积**：长度严格取**扣除两端柱/墙后的净跨 $l_n$**；次梁长度取**扣除主梁宽度后的次梁净长**；高度方面提供两种定额口径配置：
   - 清单/定额主流「有梁板梁高算至板底」（默认）：当梁上附有现浇板时，梁腹板计入梁砼 $V_{\text{beam}} = b \times (h_b - h_s) \times l_n$（梁顶与板重叠的 $b \times h_s \times l_n$ 并入现浇板，总砼严格守恒不重算！）；若为独立无板单梁则取全高 $b \times h_b \times l_n$；
4. **现浇楼板混凝土净体积**：板多边形总面积扣除洞口面积、扣除穿板框架柱与剪力墙截面重叠面积后乘以板厚 $h_s$：$V_{\text{slab}} = (A_{\text{poly}} - A_{\text{open}} - A_{\text{col\_overlap}} - A_{\text{wall\_overlap}}) \times h_s$。

---

## 五、五大类构件平法钢筋拆分与锚固长度完整公式库

### 5.1 梁构件（`KL / WKL / L / XL / LL`）10 类钢筋拆分细则

设某连续梁链含 $m$ 跨（跨索引 $i = 0 \dots m-1$，净跨 $l_{n,i}$）与 $m+1$ 个支座节点（支座索引 $j = 0 \dots m$，支座宽 $h_{c,j}$，保护层 $c_{\text{sup},j}$）：

#### （1）端支座锚固长度通用求值子程序 `calcBeamEndAnchor(endRole, d, hc, cSup, hb, cBeam, anc, isRoof, isTopBar)`
- **Case A — 悬挑自由端（`endRole === "free_tip"`）**：
  - 上部纵筋：伸至悬挑端头扣保护层后下弯 $12d$（端头不计额外支座宽，弯折增量 $= +12d - c_{\text{beam}}$）；
  - 下部纵筋：伸至端头扣保护层（$-c_{\text{beam}}$）。
- **Case B — 屋面框架梁 `WKL` 端支座上部纵筋（`isRoof && isTopBar`）**：
  - 22G101-1 P85：无法直锚时，伸至柱外侧纵筋内侧后**向下弯折至梁底**，即：
    $$A_{\text{end}} = (h_c - c_{\text{sup}}) + (h_b - c_{\text{beam}})$$
    （若支座极宽满足 $h_c - c_{\text{sup}} \ge l_{aE}$，同样允许直锚 $\max(l_{aE}, 0.5h_c + 5d)$，可通过 `wklEndForceBendToBottom = true` 控制默认弯至梁底，对齐广联达默认节点）。
- **Case C — 楼层框架梁 `KL` 端支座（及 `WKL` 下部纵筋）**：
  - 判断直锚条件：$h_c - c_{\text{sup}} \ge l_{aE}$：
    - **满足直锚**：$A_{\text{end}} = \max(l_{aE},\ 0.5h_c + 5d)$（且不超过 $h_c - c_{\text{sup}}$）；
    - **不满足直锚（弯锚）**：校验 $h_c - c_{\text{sup}} \ge 0.4 l_{abE}$（若不足则在 `warnings` 标记需机械锚固头 $+5d$），弯锚总长：
      $$A_{\text{end}} = (h_c - c_{\text{sup}}) + 15d$$
- **Case D — 非框架次梁 `L` 端支座（搁置在主梁或墙平面外）**：
  - **下部纵筋**：22G101-1 P92 直锚入支座 **$A_{\text{end}} = 12d$**（若为弧形次梁则为 $l_a$）；
  - **上部纵筋**（支座负筋或通长筋）：
    - 当 $h_c - c_{\text{sup}} \ge l_a$：直锚 $l_a$；
    - 否则（主梁宽常见 $250 \sim 400\text{mm} < l_a$）：平直段伸至主梁对边扣保护层（设计按铰接满足 $\ge 0.35 l_{ab}$，充分性满足 $\ge 0.6 l_{ab}$），向下弯折 $15d$：
      $$A_{\text{end}} = (h_c - c_{\text{sup}}) + 15d$$

#### （2）10 类梁钢筋逐项拆分公式

1. **上部通长筋（`top_through`）**：
   - 解析 `chain.topContMain`（如 `"2C20"` $\rightarrow n_{\text{cont}}=2, d=20$）：
   - 若整链无大于 $50\text{mm}$ 的梁顶标高突变（`spanElev` 一致）：全链连续贯通：
     $$L_{\text{raw}} = \sum_{i=0}^{m-1} l_{n,i} + \sum_{j=1}^{m-1} h_{c,j} + A_{\text{left}}(j=0) + A_{\text{right}}(j=m)$$
   - 若某中间支座 $j$ 两侧存在梁顶高差 $|\Delta z| > 50\text{mm}$ 或截面宽度无法拉通：自动在该支座处断开为左右两段独立通长筋，分别按各自端锚 $A$ 计算！
   - 代入 3.5 节定尺函数求取绑扎搭接增量 $\Delta L_{\text{lap}}$ 或直螺纹套筒数。

2. **上部架立筋（`top_erect`）**：
   - 当 `chain.topErect` 非空（如 `"(2C12)"` $\rightarrow n_{\text{erect}}=2, d=12$）：
   - 对每一跨 $i$（跳过纯悬挑跨及已有跨中上部原位标注全覆盖的跨）：
     - 左支座一排负筋伸入本跨长 $l_{\text{neg},L} = \text{hasNeg}(i, \text{left}) ? (l_{\text{ref},L} / 3) : 0$；
     - 右支座一排负筋伸入本跨长 $l_{\text{neg},R} = \text{hasNeg}(i, \text{right}) ? (l_{\text{ref},R} / 3) : 0$；
     - 单根长（与两端支座负筋各搭接 $150\text{mm}$）：
       $$L_i = \max\big(300\text{mm},\ l_{n,i} - l_{\text{neg},L} - l_{\text{neg},R} + (\text{hasNeg}_L ? 150 : A_{\text{left}}) + (\text{hasNeg}_R ? 150 : A_{\text{right}})\big)$$

3. **端支座上部多排附加负筋（`end_sup_neg_r1 / r2 / r3`）**：
   - 读取左端支座 `supportDetails[0]`（非悬挑自由端）与右端支座 `supportDetails[m]` 的平法表达式（通过 `FrameDesign.parsePingfaBarExpr` 解析出逐排钢筋数组 `rows = [[{n,d}, ...], [{n,d}, ...]]`）：
   - **通长角筋精确剥离算法**：从第 1 排（外排）钢筋列表中扣除已在第 1 项计入的 `n_cont` 根直径为 `d_cont` 的通长筋！
   - 对剥离后剩余的第 $r$ 排附加负筋（$r=1, 2, 3$）：
     - 跨内延伸净长系数：第 1 排 $\alpha_1 = 1/3$，第 2 排 $\alpha_2 = 1/4$，第 3 排 $\alpha_3 = 1/5$；
     - 单根长：
       $$L_{r} = A_{\text{end}}(d) + \text{ceil}\big(\alpha_r \cdot l_{n,\text{adj}}\big)$$
   - **带悬挑端跨（如 `KL1(2A)` 的悬挑根部支座）专项规则（22G101-1 P95）**：
     - 悬挑跨第一排上部主筋：一端伸至悬挑自由端头下弯 $12d$，另一端越过根部支座伸入相邻主跨 $\max(l_{n,\text{adj}}/3,\ 1.2 l_{\text{cant}})$；
     - 悬挑跨第二排上部筋（若悬挑长 $l_{\text{cant}}$）：伸至 $0.75 l_{\text{cant}}$ 处下弯 $45^\circ$（或水平截断），后锚入相邻主跨 $l_{n,\text{adj}}/4$。

4. **中间支座上部多排附加负筋（`mid_sup_neg_r1 / r2 / r3`）**：
   - 对中间支座 $j \in [1, m-1]$：取两侧相邻跨较大净跨 $l_{n,\max} = \max(l_{n,j-1},\ l_{n,j})$：
   - **当 `supportDetails[j].merged === true`（常规左右合并拉通标注）**：
     - 剥离第一排 `n_cont` 根通长筋后，剩余第 $r$ 排附加筋贯通支座向左右两侧延伸：
       $$L_r = \text{ceil}(\alpha_r \cdot l_{n,\max}) + h_{c,j} + \text{ceil}(\alpha_r \cdot l_{n,\max})$$
   - **当 `supportDetails[j].merged === false`（两侧配筋悬殊分侧标注 `left | right`）**：
     - 两侧共有的附加筋按贯通支座算：$\text{ceil}(\alpha_r \cdot l_{n,\max}) + h_{c,j} + \text{ceil}(\alpha_r \cdot l_{n,\max})$；
     - 配筋较大一侧**多出的差额根数**，在支座内做单侧锚固（满足直锚取 $l_{aE}$，否则 $(h_{c,j} - c) + 15d$）：$L_{r,\text{diff}} = A_{\text{sup}}(d) + \text{ceil}(\alpha_r \cdot l_{n,\text{side}})$。

5. **跨中上部原位附加筋（`mid_span_top`）**：
   - 若 `spanInSitu[i].midTop` 非空，剥离通长筋后按该跨全跨贯通计：$L = l_{n,i} + A_{L,i} + A_{R,i}$。

6. **下部纵筋（`bot_span_through` & `bot_span_cutoff`）**：
   - 对第 $i$ 跨，取实配下部钢筋表达式 `botExpr = spanInSitu[i].midBot || chain.botCont`：
   - 解析各排根数、直径以及是否存在 `2(-2)/4` 这类**不伸入支座钢筋标记 `(-n_cut)`**：
     - **伸入支座的下部纵筋**（默认按工程主流**逐跨锚固**；配置项 `beamBotContinuousMode = "per_span" | "continuous"` 可选同直径拉通）：
       - 逐跨锚固单长：$L = l_{n,i} + A_{\text{bot},L} + A_{\text{bot},R}$，其中框架梁中间支座直锚 $A_{\text{bot,mid}} = \max(l_{aE},\ 0.5h_{c,j} + 5d)$，端支座按 `calcBeamEndAnchor`；非框架梁 `L` 两端均为 $12d$。
     - **不伸入支座的下部二排截断筋 `(-n_cut)`**（22G101-1 P90）：在距两端支座边缘各 $0.1 l_{n,i}$ 处截断：
       $$L_{\text{cut}} = \text{round}(0.8 \cdot l_{n,i})$$

7. **侧面纵向构造筋 `G` / 受扭筋 `N` 与拉筋（`beam_waist` & `beam_waist_tie`）**：
   - 对第 $i$ 跨有效腰筋（`spanInSitu[i].waist || chain.cenWaist`）：
     - 若为构造腰筋 **`G`**（如 `G4C12`）：每跨锚入两端支座各 **$15d$**，$L = l_{n,i} + 2 \times 15d$，根数 $= n_G$；
     - 若为抗扭腰筋 **`N`**（如 `N4C14`）：锚固同下部受拉纵筋，$L = l_{n,i} + A_{\text{bot},L} + A_{\text{bot},R}$，根数 $= n_N$；
   - **腰筋拉筋**：直径：$b \le 350 \rightarrow \text{A6}$，$b > 350 \rightarrow \text{A8}$；间距 $s_{\text{tie}} = 2 \times s_{\text{mid}}$（不超过 `400mm`）；竖向排数 $n_{\text{rows}} = n_{\text{waist}} / 2$；
     - 单根长：$L_{\text{tie}} = (b - 2c) + 2 \times \Delta_{\text{hook,135}}(d_{\text{tie}})$；
     - 本跨拉筋总根数：$N_{\text{tie}} = n_{\text{rows}} \times \left(\left\lfloor \frac{l_{n,i} - 2 \times s_0}{s_{\text{tie}}} \right\rfloor + 1\right)$。

8. **梁箍筋与多肢复合箍精确拆解（`beam_stirrup_outer` & `beam_stirrup_inner`）**：
   - 解析本跨箍筋 `C8@100/200(4)` $\rightarrow$ 直径 $d_s=8$、加密间距 $s_{\text{enc}}=100$、非加密间距 $s_{\text{mid}}=200$、肢数 $\text{legs}=4$：
   - **加密区长度 $l_{ne}$**：
     - 纯悬挑梁 `XL` / 连梁 `LL` / 标注无 `/` 单间距：全跨加密；
     - 非框架梁 `L`：无加密区（全跨按 $s_{\text{mid}}$）；
     - 抗震框架梁 `KL/WKL`：一级抗震 $l_{ne} = \max(2.0 h_b,\ 500\text{mm})$；二、三、四级抗震 $l_{ne} = \max(1.5 h_b,\ 500\text{mm})$。
   - **本跨箍筋道数（断面数）$N_{\text{sec}}$**（起步距离 $s_0 = 50\text{mm}$）：
     - 若全跨单一间距 $s$：$N_{\text{sec}} = \lceil (l_{n,i} - 2s_0) / s \rceil + 1$（或广联达向上取整加一规则，可在 `countRoundMode` 配置 `ceil+1` / `round+1`）；
     - 若两端加密 + 中间非加密：
       - 当 $2 l_{ne} \ge l_{n,i} - 2s_0$：全跨按加密间距 $s_{\text{enc}}$ 计算；
       - 否则：单侧加密道数 $N_{\text{enc},1} = \lceil (l_{ne} - s_0) / s_{\text{enc}} \rceil + 1$，两侧共 $2 N_{\text{enc},1}$ 道；中间剩余净空 $l_{\text{mid}} = l_{n,i} - 2 l_{ne}$，非加密道数 $N_{\text{mid}} = \max\big(0,\ \lceil l_{\text{mid}} / s_{\text{mid}} \rceil - 1\big)$；总道数 $N_{\text{sec}} = 2 N_{\text{enc},1} + N_{\text{mid}}$。
   - **多肢复合箍断面拆解公式（22G101-1 P91，严禁算成多个全宽大箍！）**：
     - 设本跨外排纵筋根数为 $n_{\text{outer}} = \max(\text{legs},\ \text{跨中外排纵筋数})$，外排角筋中心水平总距 $B_c = b - 2c - 2d_s - d_{\text{bar}}$，相邻纵筋中心步距 $\Delta x = B_c / (n_{\text{outer}} - 1)$：
     - **2 肢箍**：每道含 `1 个外包大箍`（宽 $B_0 = b - 2c$，高 $H_0 = h - 2c$）；
     - **3 肢箍**：每道含 `1 个外包大箍` + `1 根竖向单肢拉筋`（高 $H_0$，两端 135° 钩）；
     - **4 肢箍**：每道含 `1 个外包大箍` + `1 个内封闭小箍`：当 $n_{\text{outer}}=4$ 时，内小箍勾住中间第 2、3 根纵筋，**内箍外皮宽 $B_{\text{in}} = \Delta x + d_{\text{bar}} + 2d_s \approx \frac{b - 2c}{3} + \frac{2}{3}(d_{\text{bar}} + 2d_s)$**（仅约为大箍宽度的 1/3 ~ 2/5！）；
     - **6 肢箍**：每道含 `1 个外包大箍` + `2 个内封闭小箍`（按 $n_{\text{outer}}=6$ 等分步距取宽 $\Delta x + d_{\text{bar}} + 2d_s$）。

9. **主次梁交接附加箍筋与元宝吊筋（`beam_add_stirrup` & `beam_hanger`）**：
   - 遍历 `chain.intersections`：
     - **附加箍筋**（如 `6C8@50`）：规格与肢数同主梁该跨箍筋（同样拆外大箍+内小箍），道数 $= 6$，**不扣减主梁原正常箍筋**；
     - **吊筋**（如 `2C16`）：设次梁宽 $b_{\text{sub}}$，主梁高 $h_b$，斜弯倾角 $\alpha = (h_b \le 800\text{mm}) ? 45^\circ : 60^\circ$，上部两侧水平锚固平直段各 $20d$，底部水平托段 $b_{\text{sub}} + 2\times 50\text{mm}$：
       $$L_{\text{hanger}} = (b_{\text{sub}} + 100) + 2 \times \frac{h_b - 2c}{\sin\alpha} + 2 \times 20d$$

10. **剪力墙连梁 `LL` 专项拆分（22G101-1 P115）**：
    - 洞口净宽 $l_n$：上下贯通纵筋单长 $= l_n + 2 \times \max(l_{aE},\ 600\text{mm})$；
    - 连梁箍筋：洞口净宽范围按加密间距布置（若勾选顶层连梁锚固区配箍，则在两侧伸入墙内锚固段各按 `@150` 增配拉结箍）；
    - 对角斜筋 / 交叉暗撑（当 `chain.cenDiag` 非空，如 `2X4C18`）：斜向交叉角 $\tan\alpha = (h_b - 2c - 2d) / l_n$，单根斜长 $= \frac{l_n}{\cos\alpha} + 2 \times \max(l_{aE},\ 600\text{mm})$，共 2 组对称交叉斜筋。

---

### 5.2 柱构件（`KZ / BZ / XZ`）跨层柱列拆分细则

对串联后的每一条竖向柱列 `Stack = [col_1, ..., col_K]`（矩形截面 $B_x \times H_y$，纵筋由 `4` 根角筋 $d_{\text{cor}}$ + X 边中部 $(n_x - 2)\times 2$ 根 $d_{\text{side}}$ + Y 边中部 $(n_y - 2)\times 2$ 根 $d_{\text{side}}$ 组成；圆形柱按圆周均布 $n_{\text{total}}$ 根 + 圆形箍/螺旋箍计算）：

1. **基础插筋（`col_dowel`，仅当 `foundationScope !== "superOnly"` 时启用）**：
   - 取该柱脚下的基础高度 $h_f$ 与基础底保护层 $c_f$（优先读实体筏板/独基/承台厚度，无实体基础时取 `cfg.virtualFndThickMm = 800mm, c_f = 40mm`）：
   - **基础内锚固长度 $L_{\text{in\_fnd}}$（22G101-3 P66）**：
     - 当 $h_f - c_f - d_{\text{raft\_bot}} \ge l_{aE}$：**直锚到底弯折 $\max(6d, 150\text{mm})$**（当柱所有纵筋在基础内满足直锚且隔二下一时，外围纵筋到底弯折 $\max(6d, 150)$，内部纵筋可直锚 $l_{aE}$；默认对齐广联达常规全部插至底板网片上弯折）：
       - 弯折段 $a = (h_f - c_f \ge l_{aE}) ? \max(6d,\ 150\text{mm}) : 15d$；
       - $L_{\text{in\_fnd}} = (h_f - c_f) + a$；
   - **伸出基础顶面长度 $L_{\text{out\_fnd}}$（50% 错开连接构造）**：
     - 首层柱净高 $H_{n,1}$，嵌固端非连接区高度 $h_{\text{nc}} = H_{n,1} / 3$：
     - 若首层纵筋采用**机械连接/电渣压力焊**：第 1 批（$\lceil n/2 \rceil$ 根）伸出 $h_{\text{nc}}$，第 2 批（$\lfloor n/2 \rfloor$ 根）伸出 $h_{\text{nc}} + 35d$（错开 $35d$）；*(注：首层柱本层纵筋下端相应从 $h_{\text{nc}}$ 与 $h_{\text{nc}} + 35d$ 处接起，故「基础插筋伸出段 + 首层纵筋段」之和在机械连接下严格等于 $H_{\text{story},1}$，绝不虚增总长！)*
     - 若采用**绑扎搭接**：第 1 批伸出 $h_{\text{nc}} + l_{lE}$，第 2 批伸出 $h_{\text{nc}} + 2.3 l_{lE}$（首层纵筋从 $h_{\text{nc}}$ 与 $h_{\text{nc}} + 1.3 l_{lE}$ 起算，合计恰好每根多出 $1 \times l_{lE}$ 搭接长！）；
   - **基础内稳固箍筋**：间距 $\le 500\text{mm}$ 且不少于 `2` 道非复合外包大箍：$N_{\text{fnd\_stir}} = \max(2,\ \lceil (h_f - 100) / 500 \rceil)$。

2. **中间层柱纵筋与变截面/变配筋构造（22G101-1 P68）**：
   - 对比第 $k$ 层与上层 $k+1$ 层的截面与配筋：
     - **同截面连续通过**（或单侧收进 $\Delta c / h_{\text{beam}} \le 1/6$ 可斜弯通过，斜段增量 $\sqrt{h_{\text{beam}}^2 + \Delta c^2} - h_{\text{beam}}$）：
       - 机械/焊接连接：本层计长 $= H_{\text{story},k}$，计 `1 个接头/根`；
       - 绑扎搭接：本层计长 $= H_{\text{story},k} + l_{lE}$；
     - **大变截面无法斜弯通过**（$\Delta c / h_{\text{beam}} > 1/6$）或上层柱拔掉/根数减少：
       - 下层不收进的该侧纵筋：伸至本层梁顶 $- c$ 后水平弯折 $12d$（或自梁底起算满足 $\ge 0.5 l_{abE} + 12d$）；
       - 上层收进侧新起纵筋：从本层梁顶向下锚入下层柱内 **$1.2 l_{aE}$**（插筋构造）。

3. **顶层柱封顶锚固（22G101-1 P69~P70，按 4.2 节中柱/边柱/角柱精确分支）**：
   - **中柱（`interior`）**：
     - 当屋面梁高 $h_{\text{beam}} - c \ge l_{aE}$：直伸至柱顶 $- c$（不弯折）；
     - 当 $h_{\text{beam}} - c < l_{aE}$：全部纵筋伸至柱顶 $- c$ 后**水平向内弯折 $12d$**（即自本层底起长 $= H_{\text{story},K} - c + 12d - h_{\text{base\_offset}}$）。
   - **边柱（`edge_x` / `edge_y`）与角柱（`corner`）**：
     - 精确切分该柱截面的**外侧纵筋根数 $n_{\text{outer}}$** 与**内侧纵筋根数 $n_{\text{inner}}$**：
       - 边柱（如缺失 `-X` 侧梁）：位于 `-X` 边的全部纵筋（含 2 根角筋 + $(n_y - 2)$ 根 Y 向边筋，共 $n_y$ 根）为**外侧纵筋**；其余 $n_{\text{total}} - n_y$ 根为**内侧纵筋**；
       - 角柱（如缺失 `-X` 与 `+Y` 两侧梁）：位于这两条外边上的纵筋（共 $n_x + n_y - 1$ 根）为**外侧纵筋**；其余 $n_{\text{total}} - (n_x + n_y - 1)$ 根为**内侧纵筋**；
     - **外侧纵筋**（22G101-1 柱顶节点 B，梁锚柱）：自屋面梁底起算总锚固长度 $= \mathbf{1.5 l_{abE}}$（即越过梁底 $(h_{\text{beam}} - c)$ 后水平弯入屋面梁内 $1.5 l_{abE} - (h_{\text{beam}} - c)$；当外侧纵筋较多时第一批 65% 按 $1.5l_{abE}$，第二批 35% 再加 $20d$ 或统一按 $1.5l_{abE}$）；
     - **内侧纵筋**：同中柱，伸至柱顶 $- c$ 后水平弯折 **$12d$**。

4. **柱分段箍筋与梁柱节点核心区箍筋（22G101-1 P71）**：
   - **底部加密区高 $l_{\text{enc,bot}}$**：首层（或嵌固层）取 $\max(H_{n,1}/3,\ h_{c,\max},\ 500)$；其余层取 $\max(h_{c,\max},\ H_{n,k}/6,\ 500)$；
   - **顶部加密区 + 节点核心区高 $l_{\text{enc,top}}$**：$\max(h_{c,\max},\ H_{n,k}/6,\ 500) + h_{\text{beam,max},k}$；
   - 若刚性地面上下各 `500mm` 加密或短柱（$H_n / h_{c,\max} \le 4$）或框支柱：全高加密；
   - 复合箍断面拆解：根据矩形柱 $n_x \times n_y$ 排布与箍筋肢数 `legsX × legsY`，拆解为 `1 个外包矩形大箍` + `对应分肢数的内小箍 / 菱形箍 / 单肢拉筋`（圆柱则按螺旋箍 $\sqrt{(\pi(D - 2c))^2 + s^2}$ 或圆环形箍 $L = \pi(D - 2c) + 2\Delta_{\text{hook,135}}$ 计算）。

---

### 5.3 剪力墙（墙身 `Q` + 边缘构件 `YBZ/GBZ` + 洞口）拆分细则

1. **两端约束/构造边缘构件 `YBZ / GBZ`（暗柱/端柱）**：
   - 一片独立墙肢两端（若与邻墙相连共用转角暗柱，通过端点空间哈希**全局去重**，每个节点交汇处仅生成 1 个暗柱 `YBZ/GBZ`！绝不在两片相交墙上重复生成两个暗柱！）；
   - 边缘构件纵筋（如 `6C16` / `8C16`）：同柱纵筋计算基础插筋、各层竖向长及屋面顶层弯锚 $12d$；
   - 边缘构件箍筋與拉筋：截面尺寸 $b_w \times l_c$，`YBZ` 默认间距 `@100`（一二级）/ `@150`（三级），`GBZ` 默认 `@150` / `@200`，全层高贯通布置（含 `1 个外大箍` + 内部水平拉筋）。
2. **墙身净区 `Web` 竖向分布筋（防重叠严格扣减）**：
   - 扣除两端边缘构件后的**墙身净宽 $L_{\text{web}} = \max(0,\ h_w \times 1000 - \sum l_{c,\text{end}})$**；
   - 单排根数 $N_{v,1} = \lfloor (L_{\text{web}} - 2 s_0) / s_v \rfloor + 1$，双排总根数 $= 2 N_{v,1}$；
   - 单根长：
     - 基础插筋（启用插筋时）：$(h_f - c_f) + \max(6d, 150) + \text{搭接错开段}$；
     - 标准层：绑扎搭接时 $= H_{\text{story}} + 1.2 l_{aE}$（22G101-1 P78 剪力墙竖向分布筋可在同一部位搭接或 50% 错开 $1.2 l_{aE}$，可在配置中选 `1.2*laE` 或 `llE`）；套筒/焊接时 $= H_{\text{story}}$；
     - 顶层：$H_{\text{story}} - c_{\text{slab}} + 12d$（伸至屋面板顶弯折 $12d$）。
3. **墙身水平分布筋（全墙长贯通）**：
   - 竖向单排根数 $N_{h,1} = \lceil (H_{\text{story}} - 2 s_0) / s_h \rceil + 1$，双排总根数 $= 2 N_{h,1}$（穿过暗柱全高连续）；
   - 端部构造（按墙端拓扑自动识别）：
     - **一字独立端头**：伸至端头暗柱外侧纵筋内侧后水平弯折 **$10d$**（22G101-1 P75 端部无翼墙转角构造：$L = h_w \times 1000 - 2c + 2 \times 10d$，若为端部暗柱也可配置 $15d$）；
     - **L 形转角墙**：外排水平筋绕角连续通过（搭接 $1.2l_{aE}$），内排水平筋伸至对边 $- c$ 弯折 **$15d$**；
     - **T 形相交墙**：腹板墙水平筋直锚入翼墙 $\ge l_{aE}$（若翼墙厚 $b_{w,\text{flange}} - c < l_{aE}$，则伸至对边弯折 $15d$）。
4. **墙身拉筋（`wall_tie`）**：
   - 默认 `A6@600×600`（底部加强区可设 `@450×450`），单长 $= (b_w - 2c) + 2 \Delta_{\text{hook,135}}(6)$；
   - **矩形布置 vs. 梅花（双向错位）布置根数公式**：
     - 矩形双向：$N_{\text{rect}} = \left(\lfloor \frac{L_{\text{web}}}{s_{tx}} \rfloor + 1\right) \times \left(\lfloor \frac{H_{\text{net}}}{s_{ty}} \rfloor + 1\right)$；
     - 梅花布置（广联达 GTJ 默认常用）：$N_{\text{plum}} = 2 \times N_{\text{rect}}$（或按面积法 $\lceil \frac{L_{\text{web}} \cdot H_{\text{net}}}{s_{tx} \cdot s_{ty} / 2} \rceil$，提供枚举切换）。
5. **墙体门窗洞口扣减与洞边补强筋**：
   - 对每个洞口 $(w_o \times h_o)$：扣减穿过洞口的竖向分布筋长度与水平分布筋长度；
   - 当 $w_o > 300\text{mm}$ 或 $h_o > 300\text{mm}$（且洞顶非已单独建模设计的连梁 `LL`）：自动按 22G101-1 P117 在洞口两侧及上下边各补配 `2C16` 补强纵筋（长度 $= w_o + 2 l_{aE}$ 及 $h_o + 2 l_{aE}$）。

---

### 5.4 楼板（`LB / WB`）拆分与公共支座去重细则

对每一自然楼层的所有现浇板区格集合 $\{S_1, S_2, \dots, S_p\}$（板厚 $h_s$，保护层 $c_s$，四周支承梁/墙半宽分别为 $b_{L}/2, b_{R}/2, b_{B}/2, b_{T}/2$，扣梁宽后的板底净跨为 $l_{nx}, l_{ny}$）：

1. **板底双向受力正筋（`slab_bot_x` & `slab_bot_y`）**：
   - X 向底筋单长（22G101-1 P103 伸入支座 $\ge \max(5d,\ b_{\text{sup}}/2)$）：
     $$L_{\text{bot},x} = l_{nx} + \max\left(5d,\ \frac{b_L}{2}\right) + \max\left(5d,\ \frac{b_R}{2}\right)$$
   - X 向底筋根数（在 Y 向净跨距梁边 `50mm` 起步布置）：
     $$N_{\text{bot},x} = \left\lceil \frac{l_{ny} - 2 \times 50}{s_x} \right\rceil + 1$$
   - Y 向底筋单长 $L_{\text{bot},y}$ 与根数 $N_{\text{bot},y}$ 对称计算（若为异形多边形板，按间距条带切片求取每根真实割线平均长度！）。

2. **板顶支座负筋（`slab_top_neg`，跨梁合并去重！）**：
   - 升级 [rebar_plan.js:452](file:///E:/app_scr/framelab/rebar_plan.js#L452) 的 `collectMergedSlabSupports`：沿每条梁/墙支座边界分段求交，将所有板边划分为两类：
     - **A. 两块相邻板共用的内部公共支座段**（重叠段净长 $W_{\text{seg}}$，左板短跨 $l_{0,1}$，右板短跨 $l_{0,2}$，支座梁宽 $b_{\text{beam}}$，合并后取两侧较大配筋规格 `specMax`）：
       - 延伸长度基准 `slabNegMeasureFrom`：
         - `"beam_center"`（从支座中心线起算 $\alpha \cdot l_0$，图集标注主流，$\alpha = 1/4$ 或单向板 $1/3$）：两侧含支座总平直段 $= \text{ceil}(\alpha \cdot l_{0,1}) + \text{ceil}(\alpha \cdot l_{0,2})$；
         - `"beam_face"`（从梁边起算净伸入 $\alpha \cdot l_{n0}$）：两侧含支座总平直段 $= \text{ceil}(\alpha \cdot l_{n0,1}) + b_{\text{beam}} + \text{ceil}(\alpha \cdot l_{n0,2})$；
       - 两端向下直钩长 $= 2 \times (h_s - 2 c_s)$；
       - **公共支座单根跨梁负筋总长**：$L_{\text{neg,int}} = L_{\text{flat}} + 2(h_s - 2c_s)$，根数 $= \lceil (W_{\text{seg}} - 100) / s_{\text{neg}} \rceil + 1$（**仅计 1 次，彻底杜绝左右两块板重复算 2 遍！**）。
     - **B. 建筑外边梁/边墙端支座段**（无相邻板，悬挑板除外）：
       - 支座内锚固段 $A_{\text{edge}}$：当 $b_{\text{beam}} - c_b \ge l_a$ 时直锚 $l_a$；否则伸至边梁外侧纵筋内侧后下弯 $15d$（或弯至板底 $h_s - c_s$，可在配置中选 `15d` 或 `hs-cs`）：$A_{\text{edge}} = (b_{\text{beam}} - c_b) + 15d$；
       - 板内延伸段 + 一端直钩：$L_{\text{neg,edge}} = A_{\text{edge}} + l_{\text{ext}} + (h_s - 2c_s)$。

3. **板顶负筋分布筋（`slab_dist`）**：
   - 规格：$h_s \le 120\text{mm}$ 默认 `A6@250`，$h_s > 120\text{mm}$ 默认 `A8@250`（或 `C8@250`）；
   - 对每一道支座负筋的单侧板内净悬伸翼缘 $l_{\text{ext,face}}$：
     - 分布筋排数 $N_{\text{dist,rows}} = \max\big(1,\ \lfloor (l_{\text{ext,face}} - 50) / s_{\text{dist}} \rfloor + 1\big)$；
     - 单根分布筋长度（扣除两端正交方向支座负筋已覆盖的翼缘宽度 $l_{\text{ortho},1}, l_{\text{ortho},2}$，并与两侧正交负筋各搭接 $150\text{mm}$）：
       $$L_{\text{dist}} = \max\big(300\text{mm},\ W_{\text{seg}} - l_{\text{ortho},1} - l_{\text{ortho},2} + 2 \times 150\text{mm}\big)$$

4. **楼板措施马凳筋（`slab_chair`，归入「措施筋」分项，支持一键开关）**：
   - 布置区域：双层双向板按全板净面积；负筋板按四周负筋覆盖带面积 $A_{\text{top\_zone}}$；
   - 规格与几何（Ⅰ型几字形马凳）：$h_s \le 140 \rightarrow \text{C8}@1000\times 1000$，$h_s > 140 \rightarrow \text{C10}@1000\times 1000$；
   - 上平直段 $L_1 = 200\text{mm}$，两支腿高 $H_m = \max(40,\ h_s - 2c_s - 2d_{\text{main}})$，底部两侧立足平直段各 $L_3 = 100\text{mm}$：
     $$L_{\text{chair}} = L_1 + 2 H_m + 2 L_3, \qquad N_{\text{chair}} = \left\lceil \frac{A_{\text{top\_zone}}}{1.0 \times 1.0} \right\rceil$$

---

### 5.5 基础工程（筏板 / 独基 / 承台）拆分细则

1. **平板式/梁板式筏板基础（消费 `FrameRaft`）**：
   - **底板与顶板 X/Y 向通长钢筋网片**：读取 `fnd.rebarPlan.grouped.base`（`xBot, yBot, xTop, yTop`）：
     - 对任意多边形筏板轮廓 `raft.pts`：按间距 `@s` 进行平行线几何切片（Polygon Scanline Clipping），求取每一根网格钢筋的实际裁切净长（异形/L形筏板也能达到毫米级精度，绝非简单外包矩形乘系数！）；
     - 筏板侧面封边构造（22G101-3 P81）：底顶钢筋伸至板边 $- c_f$ 后相对弯折 $12d$（或按板厚交错搭接 $+ 150\text{mm}$）；
     - 代入 3.5 节定尺函数计算套筒数或绑扎搭接增量。
   - **柱墩 / 加厚区 / 人工附加区（`addZones`）**：读取每个附加区的包络尺寸 `(x1..x2, y1..y2)` 与实配 `dia@spacing`，计算附加短筋长度与根数。
   - **筏板重型措施马凳支架**：板厚 $h_f \le 800\text{mm}$ 采用 `C14~C18 @ 1000×1000` 几字马凳；$h_f > 800\text{mm}$ 采用排架式钢筋支架（立杆 + 横梁横担，按间距 `1200×1200` 自动折算）。
2. **柱下独立基础（消费 `FrameFootingToolbox.calcFooting`）**：
   - **22G101-3 P63 边长 $\ge 2500\text{mm}$ 缩减 10% 节能强条**（广联达独基对量必考规则）：
     - 当独基 X 或 Y 向边长 $B < 2500\text{mm}$：全部底筋长 $= B - 2 c_f$；
     - 当边长 $B \ge 2500\text{mm}$（非柱下条基交接）：**最外侧两端各 1 根钢筋按全长 $B - 2c_f$ 计算，其余中间 $(N - 2)$ 根钢筋长度全部缩减为 $\mathbf{0.9 B}$**！
3. **桩基承台（消费 `FramePileCapToolbox`）**：
   - 两桩条形承台：按深受弯梁拆分底部纵筋（两端弯折 $10d$）、上部架立纵筋、侧面腰筋及全长封闭箍筋；
   - 三桩/四桩及多桩矩形承台：双向底筋网片单长 $= (B - 2c_f) + 2 \times 10d$（两端向上弯折 $10d$）。

---

## 六、主体结构直接工程费（预算造价）联动计价模型

### 6.1 默认综合单价体系（`UnitPriceConfig`，支持用户编辑与模板保存）

为满足结构方案经济性比选与初步施工图预算需求，内置符合国内市场行情的默认综合单价表（含主材费 + 制作绑扎/浇筑人工机械综合参考价，用户可切换「纯主材市场价」与「含人工辅材综合全费用单价」两套预设）：

| 计价大类 | 细分计价子项（定额分档） | 计量单位 | 默认综合单价预设（元） | 对应工程量取值来源 |
| :--- | :--- | :---: | :---: | :--- |
| **一、钢筋工程** | HPB300 光圆钢筋（$d \le 10$） | `元 / t` | `5,150` | `byGradeAndBand["HPB300"]["d_le_10"].ton` |
| | HRB400 带肋细筋（$d \le 10$） | `元 / t` | `5,050` | `byGradeAndBand["HRB400"]["d_le_10"].ton` |
| | HRB400 带肋中筋（$d = 12 \sim 14$） | `元 / t` | `4,900` | `byGradeAndBand["HRB400"]["d_12_14"].ton` |
| | HRB400 带肋主筋（$d = 16 \sim 25$） | `元 / t` | `4,800` | `byGradeAndBand["HRB400"]["d_16_25"].ton` |
| | HRB400 带肋大直径筋（$d \ge 28$） | `元 / t` | `4,950` | `byGradeAndBand["HRB400"]["d_ge_28"].ton` |
| | HRB500 高强钢筋（全直径） | `元 / t` | `5,250` | `byGrade["HRB500"].ton` |
| | 钢筋措施损耗率（定额损耗，默认 `2.0%`，可设 `0%`） | `%` | `2.0%` | 计价时支持切换「净量计价」与「含定额损耗计价」 |
| **二、钢筋接头** | 直螺纹机械连接套筒（$d = 16 \sim 20$） | `元 / 个` | `8.5` | `couplersByBand["16_20"]` |
| | 直螺纹机械连接套筒（$d = 22 \sim 25$） | `元 / 个` | `12.0` | `couplersByBand["22_25"]` |
| | 直螺纹机械连接套筒（$d \ge 28$） | `元 / 个` | `18.0` | `couplersByBand["ge_28"]` |
| | 电渣压力焊接头（$d = 14 \sim 20$） | `元 / 个` | `4.5` | `weldsTotal` |
| **三、混凝土工程** | 商品混凝土 `C20 / C25 / C30 / C35 / C40 / C45 / C50+` | `元 / m³` | `410 / 430 / 450 / 475 / 505 / 540 / 585` | 第 4.3 节精确扣减重叠后的各标号混凝土**净体积**（含可选 `1.5%` 泵送损耗开关） |
| **四、型钢工程** | 混合结构钢骨/钢构件（`Q235 / Q355`） | `元 / t` | `7,600 / 8,100` | 模型中钢结构杆件净重（无缝兼容钢-砼混合结构！） |
| **五、模板参考项** | 混凝土接触面模板参考费（可选勾选计入总价） | `元 / m²` | `58.0` | 柱四侧 + 墙双侧 + 梁底及两帮 + 板底几何展开接触面积 |

### 6.2 预算经济指标计算公式

$$\begin{aligned}
C_{\text{rebar}} &= (1 + r_{\text{loss,rebar}}) \sum_{g,b} W_{g,b}(\text{t}) \times P_{\text{rebar}}(g,b) \\
C_{\text{joint}} &= \sum_{d} N_{\text{coupler}}(d) \times P_{\text{coupler}}(d) + \sum_{d} N_{\text{weld}}(d) \times P_{\text{weld}}(d) \\
C_{\text{conc}} &= (1 + r_{\text{loss,conc}}) \sum_{c} V_{\text{net}}(c) \times P_{\text{conc}}(c) \\
C_{\text{total}} &= C_{\text{rebar}} + C_{\text{joint}} + C_{\text{conc}} + C_{\text{steel}} + (\text{includeFormwork} ? C_{\text{formwork}} : 0)
\end{aligned}$$

同步输出**四大核心造价控制指标**（对标设计院限额设计指标卡）：
1. **单方钢筋含量**：$\text{kg/m}^2 = W_{\text{rebar,kg}} / A_{\text{building}}$（分列：地上含钢量、地下室含钢量、基础含钢量）；
2. **单方混凝土折算厚度**：$\text{m}^3/\text{m}^2 = V_{\text{conc,net}} / A_{\text{building}}$（即折算板厚 $\text{cm}$）；
3. **模板含模量（展开系数）**：$\text{m}^2/\text{m}^3 = A_{\text{formwork}} / V_{\text{conc,net}}$；
4. **主体结构单方直接造价**：$\text{元/m}^2 = C_{\text{total}} / A_{\text{building}}$（及钢筋造价占比 $\%$、混凝土造价占比 $\%$）。

---

## 七、标准化数据结构与公开 API 契约（`FrameRebarTakeoff`）

### 7.1 `TakeoffConfig` 全量参数规范

```js
{
  codeEdition: "22G101",              // "22G101" | "16G101"
  lengthMode: "budget_outer",         // "budget_outer" (广联达预算外皮，默认) | "shop_centerline" (翻样下料中心线)
  anchorageRoundingMode: "table_kd",  // "table_kd" (22G101整数倍d查表，默认) | "exact_mm"
  unitWeightMode: "gbt1499",          // "gbt1499" (国标公称比重表，默认) | "formula" (0.0061654*d²)
  stirrupHookMode: "gtj_exact",       // "gtj_exact" (HRB400 12.89d / HPB300 11.9d，默认) | "classic_11_9d"
  startOffsetMm: 50,                  // 梁柱箍筋/墙板分布筋起步距离：50 (mm，默认) | "half_s" (s/2)
  countRoundMode: "ceil_plus_1",      // "ceil_plus_1" (广联达默认向上取整+1) | "round_plus_1" (四舍五入+1)

  // 基础与措施筋统计范围（已确认决策 2）
  foundationScope: "withDowels",      // "superOnly" (仅±0.000以上) | "withDowels" (含首层柱墙基础插筋，默认) | "fullBuilding" (含实体基础全量)
  virtualFndThickMm: 800,             // 未建实体基础时的默认虚拟基础厚度 (mm)
  virtualFndCoverMm: 40,              // 基础底保护层厚度 (mm)
  includeMeasureBars: true,           // 是否计入板/筏板马凳筋等措施筋（可一键关闭纯对设计筋）

  // 定尺与连接方式设置
  stockLengthHorizMm: 9000,           // 水平钢筋定尺长度：9000 (默认) | 12000 | 0 (不计定尺接头)
  stockLengthVertMm: 9000,            // 竖向超长定尺上限：9000 | 12000
  horizMechMinDia: 16,                // 水平筋 ≥16mm 采用直螺纹套筒，<16mm 绑扎搭接
  vertWeldMinDia: 14,                 // 竖向筋 14~20mm 采用电渣压力焊（可设与 vertMechMinDia 相同则全用套筒）
  vertMechMinDia: 22,                 // 竖向筋 ≥22mm 采用直螺纹套筒
  beamLapRatioPct: 25,                // 梁绑扎搭接率：25 -> ζl=1.2
  vertLapRatioPct: 50,                // 柱/墙竖向绑扎搭接率：50 -> ζl=1.4

  // 构件专项细则开关
  beamBotContinuousMode: "per_span",  // "per_span" (底筋逐跨锚固，主流默认) | "continuous" (同径拉通)
  wklEndBendToBottom: true,           // 屋面框架梁 WKL 端支座上铁默认弯至梁底
  wallTieLayout: "plum",              // 墙身拉筋布置："plum" (梅花双向错位，默认) | "rect" (矩形)
  wallTieSpacingMm: 600,              // 墙身拉筋间距 600mm
  slabNegMeasureFrom: "beam_center",  // 板负筋延伸长起算点："beam_center" | "beam_face"
  slabNegRatioInterior: 0.25,         // 连续板支座负筋单侧延伸比例 1/4 (0.25) 或 1/3 (0.333)
  slabChairSpacingMm: 1000,           // 板马凳筋间距 1000×1000mm
  concBeamSlabRule: "beam_to_slab_bot"// 有梁板梁高扣板厚："beam_to_slab_bot" (清单规则，默认) | "beam_full_h"
}
```

### 7.2 单构件与全楼结果对象 Schema（`BuildingTakeoffResult`）

```js
{
  version: "1.0.0",
  timestamp: "2026-12-28T...",
  cfg: { /* TakeoffConfig 快照 */ },
  priceCfg: { /* UnitPriceConfig 快照 */ },

  // 1. 全楼顶层核心指标摘要
  totals: {
    floorAreaM2: 3888.0,              // 总建筑面积 (m²)
    rebarTotalKg: 186420.5,           // 全楼钢筋总净重 (kg)
    rebarTotalTon: 186.421,           // 全楼钢筋总净重 (t)
    rebarKgPerM2: 47.95,              // 全楼单方含钢量 (kg/m²)
    measureRebarKg: 4120.8,           // 其中：马凳等措施筋重 (kg)
    concNetVolM3: 1322.4,             // 精确三维扣减后的混凝土净总体积 (m³)
    concRawVolM3: 1418.9,             // 未扣节点重叠的粗体积 (m³，供对比核查扣减率)
    concM3PerM2: 0.340,               // 单方混凝土折算厚度 (m³/m²)
    steelProfileKg: 0,                // 型钢总重 (kg)
    formworkAreaM2: 8940.2,           // 模板接触总面积估算 (m²)
    couplersTotal: 3420,              // 直螺纹机械连接套筒总数 (个)
    weldsTotal: 1280,                 // 电渣压力焊接头总数 (个)
    couplersByDia: { "16": 840, "18": 620, "20": 1120, "22": 520, "25": 320 },
    weldsByDia: { "14": 320, "16": 640, "18": 320 }
  },

  // 2. 分构件类型汇总 (beam / col / wall / slab / foundation / measure)
  byCategory: {
    beam:       { label: "梁构件 (KL/WKL/L/XL/LL)", rebarKg: 78450.2, pct: 42.08, concM3: 412.5, couplers: 1980, welds: 0 },
    col:        { label: "柱构件 (KZ/BZ/XZ)",       rebarKg: 46210.4, pct: 24.79, concM3: 268.0, couplers: 1120, welds: 640 },
    wall:       { label: "剪力墙 (墙身+YBZ/GBZ)",    rebarKg: 24180.6, pct: 12.97, concM3: 195.4, couplers: 320,  welds: 640 },
    slab:       { label: "现浇楼板 (底筋+负筋+分布)", rebarKg: 33458.5, pct: 17.95, concM3: 446.5, couplers: 0,    welds: 0 },
    foundation: { label: "基础本体 (筏板/独基/承台)", rebarKg: 0,       pct: 0,     concM3: 0,     couplers: 0,    welds: 0 },
    measure:    { label: "措施钢筋 (板/基础马凳支架)", rebarKg: 4120.8,  pct: 2.21,  concM3: 0,     couplers: 0,    welds: 0 }
  },

  // 3. 分钢筋级别 × 直径明细矩阵（完美对标广联达《钢筋汇总表》）
  byGradeDia: [
    { grade: "HPB300", tag: "A", dia: 6,  band: "d_le_10", totalLenM: 18420.5, weightKg: 4089.35, couplers: 0, welds: 0 },
    { grade: "HRB400", tag: "C", dia: 8,  band: "d_le_10", totalLenM: 62400.0, weightKg: 24648.00, couplers: 0, welds: 0 },
    { grade: "HRB400", tag: "C", dia: 12, band: "d_12_14", totalLenM: 21500.2, weightKg: 19092.18, couplers: 0, welds: 0 },
    /* ... 14, 16, 18, 20, 22, 25 ... */
  ],

  // 4. 分楼层汇总数组 (1F .. RF + 基础层)
  byStory: [
    {
      storyNo: 1, storyId: "ST1", label: "1F (含基础插筋)", areaM2: 1296.0,
      beamKg: 26150.0, colKg: 18420.0, wallKg: 9120.0, slabKg: 11152.8, measureKg: 1373.6,
      totalRebarKg: 66216.4, rebarKgPerM2: 51.09,
      beamConcM3: 137.5, colConcM3: 98.2, wallConcM3: 72.1, slabConcM3: 148.8, totalConcM3: 456.6
    }
  ],

  // 5. 全量构件级拆分台账（按链/构件索引，支持通过 memberId / areaId / slabKey O(1) 反查！）
  components: [
    {
      compId: "BEAM_CHAIN:1F:KL1(3)",
      category: "beam",
      subType: "KL",
      code: "KL1(3)",
      dimText: "300×600",
      storyNo: 1,
      storyLabel: "1F",
      concGrade: "C30",
      seismicId: "g2",
      memberIds: [12, 13, 14],        // 关联三维杆件 ID，点击表格直接高亮 3D/平面图构件！
      areaIds: [],
      concNetVolM3: 2.61,
      formworkM2: 26.1,
      rebarTotalKg: 486.32,
      couplersTotal: 8,
      weldsTotal: 0,
      pingfaSummary: "KL1(3) 300×600  C8@100/200(2)  2C20; 3C20  G4C12 ｜ 左支座 4C20 · 中支座 6C20 4/2 ...",
      elevLayoutModel: { /* 供渲染连续梁立面纵筋截断/弯锚排布 SVG 的精确几何坐标数据 */ },
      bars: [
        {
          barNo: 1,
          role: "top_through",
          roleLabel: "上部通长筋",
          specText: "2C20",
          grade: "HRB400",
          tag: "C",
          dia: 20,
          shapeCode: "BEND_BOTH_90",
          shapeSegsMm: [
            { type: "v_down", len: 300, label: "15d=300" },
            { type: "h",      len: 19450, label: "19450" },
            { type: "v_down", len: 300, label: "15d=300" }
          ],
          rawLenMm: 20050,
          bendDeductMm: 0,            // 外皮模式下为 0；下料模式下为 2 * 41.5 = 83mm
          spliceMethod: "coupler",
          splicesPerBar: 2,
          lapAddMm: 0,
          singleLenMm: 20050,
          count: 2,
          totalLenM: 40.100,
          unitWeightKgM: 2.470,
          weightKg: 99.047,
          couplers: 4,
          welds: 0,
          clause: "22G101-1 P84 楼层KL端支座弯锚",
          formula: "净跨(5500+7000+5500) + 中柱宽(500+500) + 左弯锚(500-25+15×20=775) + 右弯锚(500-25+15×20=775) = 20550mm [定尺9m: 套筒2个/根]"
        }
        /* ... barNo 2..N ... */
      ]
    }
  ],

  // 6. 构件快速反查索引（供 calcbook.js 单构件计算书与视图悬停秒查）
  indexByMemberId: { "12": { compId: "BEAM_CHAIN:1F:KL1(3)", spanIndex: 0 } },
  indexByAreaId:   { "5":  { compId: "WALL:1F:Q3" } },

  // 7. 主体结构直接工程费预算结果（决策 3）
  budget: {
    rebarCostYuan: 928450.0,
    jointCostYuan: 39820.0,
    concCostYuan: 604120.0,
    steelCostYuan: 0,
    formworkCostYuan: 518531.6,
    totalDirectYuan: 1572390.0,       // 不含模板或含模板可切换
    totalDirectWithFormworkYuan: 2090921.6,
    costPerM2Yuan: 404.42,
    lineItems: [ /* 预算定额分项工程量×综合单价×合价明细行 */ ]
  },

  warnings: []                        // 如某端支座平直段 < 0.4labE 提示改细直径或机械锚固板
}
```

### 7.3 `FrameRebarTakeoff` 对外公开 API 清单

```js
FrameRebarTakeoff = {
  VERSION: "1.0.0",
  // 1. 默认配置与规范查表工具
  defaultConfig: function (overrides) {},
  defaultPriceConfig: function (overrides) {},
  lookupAnchorage: function (concGrade, rebarGrade, dia, seismicId, cfg) {}, // 返回 { lab, labE, la, laE, ll, llE, kLab, kLabE }
  lookupUnitWeight: function (dia, cfg) {},
  calcStirrupPerimeter: function (bMm, hMm, cMm, dia, legs, nOuterBars, dMainBar, cfg) {},

  // 2. 核心计算入口
  buildTopologyContext: function (ctx) {},
  computeBuildingTakeoff: function (ctx, cfg, priceCfg) {}, // ctx: { model, memMat, memSec, areaMat, areaSec, yjkProject, compileMap, designRes, foundation }
  computeBudgetCost: function (takeoffRes, priceCfg) {},    // 仅改综合单价时 O(1) 毫秒级重算造价，无需重跑拆分！
  compareTakeoffSchemes: function (baselineRes, currentRes) {}, // YJK 风格双方案钢筋与造价增减对比

  // 3. 可视化 SVG 与图文渲染器
  renderBarShapeSVG: function (barItem, opts) {},           // 单号钢筋带尺寸矢量简图 SVG（嵌入明细表「简图」列）
  renderBeamSplitElevationSVG: function (compTakeoff, opts) {}, // 连续梁立面纵筋拆分、截断点(ln/3,ln/4)与加密区详图 SVG
  renderComponentTakeoffHTML: function (compTakeoff, opts) {},  // 嵌入 calcbook.js 单构件计算书的钢筋算量章节 HTML
  renderWorkspaceHTML: function (takeoffRes, uiState) {},       // 全楼钢筋算量与预算工作台完整 HTML

  // 4. 导出器（对齐广联达/YJK 预算交底习惯）
  exportExcelXML: function (takeoffRes, opts) {},           // 原生多工作表 SpreadsheetML (.xls)，Excel 直接打开含「预算造价总表 / 钢筋规格汇总表 / 分层分构件表 / 构件计算式明细表」4个Sheet！
  exportCSV: function (takeoffRes, sheetKey) {},            // UTF-8 BOM CSV
  exportStandaloneReportHTML: function (takeoffRes, opts) {}// 可打印送审的独立 HTML 预算与计算式手册
};
```

---

## 八、一级菜单「预算」UI 交互架构、跨模块联动与报表导出完整设计

### 8.1 一级菜单定位与全局流程拓扑

1. **主导航栏（`#mainMenu`，[index.html:31-41](file:///E:/app_scr/framelab/index.html#L31-L41)）布局**：
   - 在 `筏板`（`data-menu="raft"`）右侧、分隔竖线 `<span class="m-sep"></span>` 左侧新增一级菜单按钮 **`预算`**（`data-menu="budget"`，`data-i18n="menu.budget"`）：
   ```
   [建模]  [荷载]  [检查]  [分析]  [结果]  [设计]  [筏板]  [预算]  ｜  [设置]
   ```
   - **工程逻辑闭环**：`建模/荷载/检查`（输入） $\rightarrow$ `分析/结果`（力学） $\rightarrow$ `设计`（上部配筋） $\rightarrow$ `筏板`（下部基础） $\rightarrow$ **`预算`（统合上部 RC + 钢结构 + 下部基础的精细化算量与造价收口）**。
2. **面向未来「门式刚架详图 & 钢结构预算」的一体化扩展架构**：
   - 一级菜单命名为 **`预算`**（英文 `Budget`），在数据模型与界面顶栏内置专业域选择器（`全部主体` / `钢筋混凝土` / `钢结构·门刚(二期扩展)`）：
     - **一期（本次实施）**：完整交付 RC 梁/柱/墙/板/基础钢筋拆分、套筒/焊头、混凝土净体积、模板面积与混合结构型钢净重计价；
     - **二期（门刚详图完成后无缝挂载）**：无需再改主导航栏，直接在 `预算` 下激活「钢结构详图算量」子域（变截面 H 型钢翼缘/腹板下料、端板/加劲肋、M20/M24 高强螺栓颗数、檩条/拉条/隅撑、除锈与防火涂料展开面积）。

---

### 8.2 顶部专属二级命令条（`data-rib="budget"`）完整控件定义

当用户点击一级菜单 `预算` 时，`setMenu("budget")` 自动隐藏建模/设计工具条（以及左侧通用 `SAP2000空间 / YJK层组装` 切换组，与 `raft` 模式保持一致的纯净头部），激活专属命令条 `<div class="rib-strip" data-rib="budget">`，从左至右划分为 **5 个逻辑功能组**（完全兼容现有 `__updateRibbonOverflowUI` 窄屏溢出折叠）：

| 分组 | 控件元素与 ID | 类型 | 交互行为与即时反馈 |
| :--- | :--- | :---: | :--- |
| **① 计算与状态** | `▶ 刷新算量` (`#rib-bgt-run`) | 主按钮 (`primary`) | 强制按最新设计/基础结果重新执行全楼拆分与组价；若上游配筋已过期，按钮呼吸灯高亮提示。 |
| **② 五大核心视图** | `预算总价` / `钢筋汇总` / `分层含钢` / `构件拆分` / `方案对比` (`#rib-bgt-views`) | 五段式胶囊切换 (`rib-seg`) | 一键切换主舞台核心业务子视图（详见 8.4 节）；切至 `构件拆分` 时自动开启三维+排布图联动分栏。 |
| **③ 高频对量拨盘** | `范围:[上部+插筋▾]` (`#rib-bgt-scope`)<br>`口径:[预算外皮▾]` (`#rib-bgt-lenmode`)<br>`定尺:[9m▾]` (`#rib-bgt-stock`) | 紧凑下拉 (`rib-select`) | 无需打开弹窗即可在顶栏一键切换最常核对的三大参数：`仅上部 / 含插筋 / 含实体基础`、`广联达外皮 / 翻样中心线`、`9m / 12m / 不限定尺`，切换后 `<50ms` 全表实时刷新。 |
| **④ 联动与参数库** | `👁 三维联动` (`#rib-bgt-3dlink`)<br>`⚙ 规则与单价` (`#rib-bgt-cfg`)<br>`📌 锁为基准` (`#rib-bgt-lock`) | 开关按钮 (`toggle`) / 命令按钮 | • `三维联动`：在任意报表视图下呼出/收起三维模型高亮视窗；<br>• `规则与单价`：打开双页签深度设置抽屉（22G101 细则预设 + 综合单价表）；<br>• `锁为基准`：将当前算量与造价快照存为对比基准（徽章显示已锁方案名），供调优后在 `方案对比` 查看增减额。 |
| **⑤ 成果导出与徽章** | `📥 导出Excel` (`#rib-bgt-xls`)<br>`🖨 预算手册` (`#rib-bgt-html`)<br>`22G101 · GTJ外皮` (`#rib-bgt-badge`) | 下拉导出 / 状态徽章 | • `导出Excel`：一键下载含 4 个工作表的原生 `.xls`（或选 CSV）；<br>• `预算手册`：新窗口打开可打印/转 PDF 的送审级《工程量预算与构件计算式手册》；<br>• 右侧徽章实时显示同步状态（`✔ 已同步 186.4t · ¥157.2万` 或 `▲ 配筋已变更待刷新`）。 |

---

### 8.3 主工作区双态响应式布局（复用原生三维画布 + 独立算量舞台）

沿用 FrameLab 统一的「左侧可拖拽检查器 `#sidePanel`（默认 `280px`，支持 `#sideFoldTab` 一键折叠）+ 右侧主舞台 `#stagePanel`」骨架。在 `#sidePanel` 内新增 `<div id="pane-budget" class="subpane hidden">`，在 `#stagePanel` 内新增 `<div id="budgetStage" class="hidden">`，并根据当前激活的视图自动呈现两种最佳工作空间形态：

#### 形态 A：宽屏全局报表形态（默认用于 `预算总价 / 钢筋汇总 / 分层含钢 / 方案对比`）
- **左侧面板 `#pane-budget`**：
  1. **全楼核心指标四宫格速览卡**：总用钢量（`t` & `kg/m²`）、混凝土净量（`m³` & 折算厚 `m`）、机械套筒/焊头总数（`个`）、主体直接总造价（`万元` & `元/m²`）；
  2. **全局筛选器**：楼层范围（`全楼 / 地下室 / 地上 / 指定单层`）、构件类别多选芯片（`梁 / 柱 / 墙 / 板 / 基础 / 措施`）、钢筋规格快速过滤（如点击 `C20` 仅统计与高亮含 `C20` 的构件）；
  3. **分层·分构件折叠树**（带实时重量 `kg/t` 与占比微条，点击任意构件节点自动切入形态 B 展开该构件算式）。
- **右侧主舞台 `#budgetStage`**：占满右侧 100% 宽度，提供极佳的多列财务预算表、钢筋牌号×直径交叉汇总矩阵与横向对比空间。

#### 形态 B：三窗同屏双向联动形态（默认用于 `构件拆分`，或点亮 `👁 三维联动` 时）
**核心架构亮点：零重复创建 WebGL/Canvas 实例，直接通过 CSS Grid/Flex 分栏将现有的 `#stageRight`（原生 3D/平面四视窗画布）嵌入右上左半区，与右上右半区的「22G101 构件钢筋排布 SVG 视窗」及下半区的「广联达式计算式明细表」同屏并列！**

```
+----------------------------------------------------------------------------------------------------------------+
| 顶栏菜单:  建模   荷载   检查   分析   结果   设计   筏板   [● 预算]  ｜  设置              ⚙总信息   ⚡全过程   保存 |
+----------------------------------------------------------------------------------------------------------------+
| 预算Ribbon: [▶刷新] | [总价][汇总][分层][●构件拆分][对比] | 范围[上部+插筋▾] 口径[预算外皮▾] | [👁三维联动] [⚙规则与单价] [📌锁基准] [📥Excel] |
+---------------------------+----------------------------------------+-------------------------------------------+
| 左侧导航树 (#pane-budget)  | 三维/平面空间定位窗 (复用 #stageRight)   | 22G101 构件钢筋拆分排布详图 (SVG 矢量视窗)    |
| [186.4t | 47.9kg/m² | ¥157万]|                                        | 构件: 1F·KL1(3) 300×600 C30 二级 [🔧回设计微调]|
| 🔍 搜构件号 (如 KL1, KZ2)...|    [全楼模型自动进入半透明淡灰聚焦态]      |  780      l_n1=5500       500    l_n2=7000  |
| [全部] [梁] [柱] [墙] [板]   |    [当前选中 1F·KL1(3) 三跨琥珀色高亮!]  |  ┌─────────────────────────┬──────────────  |
| ▼ 1F (66.22 t · 51.1kg/m²)|                                        |  │ #1 上通 2C20             │                |
|   ▼ 框架梁 KL (26.15 t)    |    * 支持鼠标旋转/缩放/切换[平面|3D]     |  ├───┐ #2 左负一排2C20(1834) ┌───┴───┐ #3 中负一排 |
|     ● KL1(3)     486.3 kg |    * 在画布直接点选任意其他梁/柱/墙/板，   |      (ln/3截断)         (2334+500+2334)      |
|     ○ KL2(3)     452.1 kg |      左侧树与下方计算式表同步秒切!        |  └───┴─────────────────────┘ #4 底筋 3C20    |
|   ▶ 次梁 L (4.12 t)       |                                        |  ||||||| 加密900@100 ||| 非加密@200 |||||||   |
|   ▶ 框架柱 KZ (18.42 t)   +----------------------------------------+-------------------------------------------+
|   ▶ 剪力墙 Q (9.12 t)     | ═══════════════ 水平可拖拽分割条 (双击恢复 45% : 55% 黄金比例) ═══════════════════ |
|   ▶ 现浇板 LB (11.15 t)   +------------------------------------------------------------------------------------+
| ▶ 2F (58.90 t · 45.4kg/m²)| 构件钢筋拆分与计算式明细表 (共 11 号钢筋 · 合计 486.32 kg · 直螺纹套筒 8 个 · 砼净量 2.61 m³) |
| ▶ 3F (61.30 t · 47.3kg/m²)| 编号 | 钢筋部位       | 规格 | 钢筋简图(SVG)       | 单长(mm) | 根数 | 重量(kg) | 接头   |
| ▶ 基础插筋与措施 (4.12 t)  | #1  | 上部通长筋     | C20  | ┏━━━━━━━━━━━━━━━┓ |  20,560  |  2   | 101.57  | 套筒×4 |
|                           |     | ↳ 计算式: 净跨(5500+7000+5500)+中柱(2×500)+左弯锚(480+300)+右弯锚(480+300)=20560 [🔍拆解] |
| [↑/↓ 方向键极速巡检对量]    | #2  | 左端一排附加筋 | C20  | ┏━━━━━━━          |   2,614  |  2   |  12.91  | —      |
|                           |     | ↳ 计算式: 原位4C20剥离2C20通长剩2C20; 左弯锚(480+15×20=780)+ln1/3(1834)=2614 [🔍拆解] |
+---------------------------+------------------------------------------------------------------------------------+
```

---

### 8.4 五大核心业务子视图与交互细节规范

1. **子视图 1：`预算总价`（主体直接工程费与经济指标看板）**
   - **顶部四大限额设计仪表卡**：单方含钢量 `kg/m²`（带结构体系经验合理区间对比刻度条，如多层框架 `42~60 kg/m²`，偏高自动标橙）、单方混凝土折算厚度 `cm`、含模量 `m²/m³`、主体单方直接造价 `元/m²`。
   - **交互式《主体结构直接工程费计价表》**：
     - 分五大分部（① 钢筋分牌号直径档位、② 机械套筒与电渣焊接头、③ 各标号商品混凝土净体积、④ 型钢构件、⑤ 可选模板接触面）；
     - **单价列支持表格内直接点击改数（Inline Input）**：输入新单价或修改损耗率（如钢筋损耗 `2% → 0%`）后，**`< 2ms` 即时刷新所有分部合价、总造价与元/m²**，无需重跑钢筋几何拆分；
     - 表头提供单价预设切换：`[综合包干参考价]` / `[纯主材采购价]` / **`[💾 保存为本地常用单价模板]`**（存入 `localStorage`，新建其他工程可一键套用）。

2. **子视图 2：`钢筋汇总`（广联达 GTJ 对量级《全楼钢筋规格汇总表》）**
   - 严格对齐国内预算员对量表格式：
     - **表 A — 按牌号与直径全明细**：`HPB300 (A6, A8, A10)`、`HRB400 (C8, C10, C12, C14, C16, C18, C20, C22, C25, C28, C32)`、`HRB500`，分列展示：`梁用钢(kg) | 柱用钢(kg) | 墙用钢(kg) | 板用钢(kg) | 基础/措施(kg) | 总长(m) | 总重(kg) | 总重(t) | 占比(%)`；
     - **表 B — 造价定额分档汇总行**：自动按清单定额口径小计 **`现浇构件圆钢 d≤10`**、**`现浇构件螺纹钢 d≤10`**、**`螺纹钢 d12~14`**、**`螺纹钢 d16~25`**、**`螺纹钢 d≥28`**；
     - **表 C — 机械连接与焊接接头规格统计表**：按 `C14 ~ C32` 逐直径列出直螺纹套筒个数与电渣压力焊个数。
   - **反向追踪交互**：点击汇总表中任意一行（如 `HRB400 · C25`），自动筛选并列出全楼所有使用了 `C25` 钢筋的构件清单及各自重量排名，极速定位大直径钢筋消耗大户！

3. **子视图 3：`分层含钢`（《分层·分构件工程量与单方指标热力表》）**
   - 自顶向下（RF $\rightarrow$ 1F $\rightarrow$ 地下室 $\rightarrow$ 基础层）列出每层建筑面积、各构件（梁/柱/墙/板/措施）混凝土净体积（`m³`）、钢筋净重（`kg`）、本层单方砼（`m³/m²`）、**本层单方含钢量（`kg/m²`）**与本层直接造价（`万元`）；
   - **异常楼层热力提示**：若某标准层含钢量显著高于全楼均值（`> 1.25×` 均值，常见于转换层、首层高柱或局部大跨梁），该行自动附带浅琥珀色底纹提示；**点击表格中任意交叉单元格（如 `2F × 框架梁`）**，立即跳转至 `构件拆分` 视图并自动过滤定位到 `2F` 的全部框架梁。

4. **子视图 4：`构件拆分`（三窗同屏对量核心利器）**
   - **四向全双工联动**：
     1. **树 $\rightarrow$ 三维画布 & SVG & 表**：在左侧树点击构件（或按键盘 **`↑ / ↓`** 键逐根快速巡检），三维主画布立即将该构件（如整条三跨 `KL1(3)` 或整根跨层柱列 `KZ1`）高亮聚焦、其余构件半透明淡化，右侧 SVG 重绘该构件排布详图，下表列出全部钢筋号；
     2. **三维画布 $\rightarrow$ 树 & SVG & 表**：在右上三维/平面画布中直接用鼠标点击任意一根梁、柱、墙或楼板，左侧导航树自动滚动展开选中该构件，右侧排布 SVG 与下方计算式表同步切换！
     3. **明细表行悬停 $\leftrightarrow$ 22G101 排布 SVG 闪烁高亮**：鼠标移入下方明细表的 `#3 中间支座二排附加负筋` 行时，右上方连续梁立面 SVG 中对应的那几段二排支座负筋线条**立即加粗变亮并浮动显示尺寸标签**；反之鼠标点击 SVG 中的某根钢筋线条，下方表格自动滚动高亮对应行！
     4. **`[🔍 拆解]` 锚固/弯钩判据白盒浮卡**：点击任意钢筋算式末尾的 `[🔍 拆解]` 徽章，弹出规范判据推导小卡片，把所有查表中间量摊开供对量核对：
        > 例：`C30 + HRB400 + 二级抗震 + d=20` $\rightarrow$ 查 22G101-1 P61 得 $l_{ab}=35d=700\text{mm}$，$l_{abE}=l_{aE}=40d=800\text{mm}$，$0.4l_{abE}=320\text{mm}$；左支座沿梁向柱宽 $h_c=500\text{mm}$，扣保护层 $c=20\text{mm}$ 得可用平直段 $480\text{mm}$；因 $320 \le 480 < 800$，不满足直锚、满足端支座弯锚条件 $\rightarrow$ 取平直段 $480 + 15d(300) = 780\text{mm}$。
   - **四类构件专属 22G101 排布 SVG 视窗自动适配**：
     - 选中**连续梁（`KL/WKL/L/XL/LL`）** $\rightarrow$ 绘制**连续梁立面纵筋拆分、支座截断点（`ln/3`、`ln/4`）、弯锚、吊筋与箍筋加密区详图 SVG**；
     - 选中**框架柱（`KZ`）** $\rightarrow$ 绘制**跨层柱列竖向插筋/错开连接/顶层边角柱 `1.5labE` 封顶立面图 + 柱截面多肢复合箍（外大箍+内小箍）拆解详图 SVG**；
     - 选中**剪力墙（`Q`）** $\rightarrow$ 绘制**两端 `YBZ/GBZ` 边缘构件暗柱区 `lc` + 中间净墙身 `L_web` 双排分布筋与洞口补强立面分区图 SVG**；
     - 选中**现浇板 / 筏板（`LB / JB`）** $\rightarrow$ 绘制**板底双向正筋 + 跨公共梁合并去重支座负筋 + 分布筋平面排布简图 SVG**。

5. **子视图 5：`方案对比`（仿 YJK「对比钢筋用量」+ 造价增减比选）**
   - 用户在方案 A（如全楼梁 `300×650`、`C35`）下点击顶栏 `📌 锁为基准`（支持命名如 `"方案A-C35大梁"`）；随后回建模/设计改为方案 B（如 `250×600`、`C30`）重算后切到 `方案对比`：
   - 顶栏并排对比两方案总用钢量差（`Δ = -12.4 t / -6.6%`）、混凝土差（`Δ = -38.2 m³`）、**主体直接造价总增减额（`Δ = -¥ 7.85 万元 / -20.2 元/m²`）**；
   - 下方对比矩阵逐层、逐构件类型列出 `基准方案 | 当前方案 | 差值(±kg) | 变化率(±%)`（节省标翠绿，增加标珊瑚红），直观支撑结构优化与限额设计汇报。

6. **深度设置抽屉：`⚙ 规则与单价`（双页签模态框）**
   - **页签 1「22G101 算量与对量规则」**：顶部提供 3 个一键预设按钮——`[广联达 GTJ 默认预算对量]`、`[施工现场中心线翻样下料]`、`[仅±0.000以上上部结构对量]`，下方分组展示 7.1 节全部 22 项精细参数并附规范条文提示；
   - **页签 2「综合单价与损耗费率」**：统一管理钢筋、混凝土、套筒/焊头、型钢、模板单价与损耗率，支持导入/导出 `.json` 单价模板。

---

### 8.5 空态/过期防呆门禁与跨模块双向深链闭环

1. **未设计态与过期态智能门禁（Zero-Dead-End UX）**：
   - **场景 A（尚未运行配筋设计即点击一级菜单 `预算`）**：主舞台居中显示友好引导卡：「当前工程尚未执行规范配筋设计，无法拆分平法钢筋」，提供主按钮 **`[⚡ 一键运行全过程并生成预算]`**（自动串联执行 `数检 → 静力/反应谱 → 规范平法配筋 → 钢筋算量与预算` 并在完成后原地展示完整预算表！）以及次按钮 `[仅统计当前几何混凝土净量与模板面积]`；
   - **场景 B（用户在 `建模/荷载` 改了模型，或在 `设计` 手改了某根梁实配 `overrides`，或在 `筏板` 更新了配筋后切入 `预算`）**：`FrameBudgetUI.onActivate()` 自动比对上游输入指纹：
     - 若仅配筋微调而内力未失效：**自动在 `< 50ms` 内静默重算算量**并刷新界面，右上角轻提示 `已按最新配筋自动更新工程量`；
     - 若模型几何/荷载已脏（`dirtyFlags.static === true`）：顶部显示黄色提示横幅 `模型已修改，当前展示为上一轮设计配筋的预算快照` + `[⚡ 重新分析设计并刷新预算]` 按钮。
2. **顶部全局 `⚡ 全过程` 按钮无缝纳管**：
   - 点击顶栏全局 `⚡ 全过程`（`#top-full-process`）时，在原有 `数检 → 风载 → 反应谱 → 设计 → 指标报告` 流水线末尾自动附加执行一次轻量级 `FrameRebarTakeoff.computeBuildingTakeoff`（耗时仅十余毫秒），使 `设计` 与 `预算` 一步全部就绪。
3. **`设计` $\leftrightarrow$ `预算` 双向控钢深链（打通设计优化微循环）**：
   - **从 `设计` 深入 `预算`**：
     - 在 `设计 → 详细计算书`（[calcbook.js](file:///E:/app_scr/framelab/calcbook.js)）末尾展示紧凑汇总条：`📦 本构件 22G101 精细算量：钢筋 486.32 kg · 砼净量 2.61 m³ · 套筒 8 个` + 按钮 **`[📊 在预算模块查看拆分排布与计算式 →]`** $\rightarrow$ 点击直接调用 `FrameBudgetUI.openForMember(mid)`，自动切到一级菜单 `预算 → 构件拆分` 并高亮选中该构件；
     - 在 `设计 → 指标报表`（[overall_report.js](file:///E:/app_scr/framelab/overall_report.js)）第 10 章标题右侧提供 **`[📊 打开全楼预算与广联达对量表 →]`** 按钮。
   - **从 `预算` 跳回 `设计` 调优**：
     - 在 `预算 → 构件拆分` 右上角提供 **`[🔧 返回设计微调配筋/截面]`** 按钮 $\rightarrow$ 点击自动切回一级菜单 `设计`、选中该构件并直接展开其交互微调计算书，修改配筋后一键切回 `预算` 查看降本效果。

---

### 8.6 模块化文件职责与现有仓库逐项衔接清单（零破坏原则）

| 文件路径 | 变更性质 | 具体改造触点与职责 |
| :--- | :---: | :--- |
| [rebar_takeoff.js](file:///E:/app_scr/framelab/rebar_takeoff.js) | **新建核心引擎（零 DOM）** | 承载 22G101/16G101 查表库、三维净跨与砼净体积扣减、梁柱墙板基础五大拆分器、定尺接头统计、直接工程费计价、单号钢筋简图 SVG、梁/柱/墙/板排布详图 SVG、多工作表 Excel(`.xls`)/CSV/独立手册 HTML 导出。 |
| [budget_ui.js](file:///E:/app_scr/framelab/budget_ui.js) & [budget.css](file:///E:/app_scr/framelab/budget.css) | **新建视图控制器（并列 `raft_ui.js`）** | 实现 `FrameBudgetUI`：管理一级菜单 `预算` 的专属 Ribbon、左侧构件树 `#pane-budget`、右侧双态舞台 `#budgetStage`、原生 `#stageRight` 三维画布分栏复用与聚焦高亮、SVG 悬停闪烁联动、算式白盒拆解浮卡、单价内联编辑、本地单价模板库及方案基准对比。 |
| [overall_report.js](file:///E:/app_scr/framelab/overall_report.js) | **同源回写升级** | 第 10 章 `storyMaterials` 与 `gradeMaterials`（约 L1902~L2072）优先调用 `FrameRebarTakeoff` 回写精确钢筋重量、扣减后混凝土净体积、套筒数及单方含钢量 `kg/m²`，彻底消除两处含钢量不一致，并增加跳转至一级菜单 `预算` 的深链按钮。 |
| [calcbook.js](file:///E:/app_scr/framelab/calcbook.js) | **轻量扩展** | 在混凝土梁、柱、板单构件详细计算书底部追加构件用钢量/砼量/套筒摘要卡、可展开的钢筋拆分简表及 `「在预算模块查看拆分排布与计算式 →」` 跳转动作。 |
| [headless.js](file:///E:/app_scr/framelab/headless.js) | **无头管线扩展** | `CORE_MODULES` 注册 `"rebar_takeoff.js"`；`FL.runPipeline` 自动产出 `res.takeoff` 并在 `res.summary` 暴露 `{ rebarTotalTon, rebarKgPerM2, concNetVolM3, couplersTotal, totalDirectCostWan }`，新增 `res.exportTakeoffExcel(fp)` 与 `res.exportTakeoffReportHTML(fp)`。 |
| [project_io.js](file:///E:/app_scr/framelab/project_io.js) & [app_io.js](file:///E:/app_scr/framelab/app_io.js) | **持久化适配** | 保存/读取 `D.takeoffCfg`、`D.takeoffPriceCfg`、已锁定的对比基准快照摘要及拆分存储 `takeoff.json` 缓存。 |
| [index.html](file:///E:/app_scr/framelab/index.html) & [i18n.js](file:///E:/app_scr/framelab/i18n.js) | **一级菜单挂载** | 1. `#mainMenu` 在 `筏板` 后新增 `预算` 一级按钮；<br>2. `#ribbonBar` 新增 `[data-rib="budget"]` 条；<br>3. `#sidePanel` 新增 `#pane-budget`、`#stagePanel` 新增 `#budgetStage`；<br>4. `setMenu()` 与 `syncViewOpts()` 增加 `m === "budget"` 分支（仅约 20 行胶水代码，其余全部封装在 `budget_ui.js`）；<br>5. 补齐中英文 `i18n` 词条。 |
| [.agents/skills/framelab-headless/SKILL.md](file:///E:/app_scr/framelab/.agents/skills/framelab-headless/SKILL.md) | **文档同步** | 补充无头精细化钢筋算量与预算清单导出的 API 示例。 |

---

## 九、分阶段开发里程碑、手算标准算例与自动化验收方案

### 9.1 四个实施里程碑（Phases M1 ~ M4）

| 阶段 | 里程碑名称 | 核心交付内容 | 阶段验收门槛 |
| :---: | :--- | :--- | :--- |
| **M1** | **规范查表与三维净跨拓扑内核** | 完成 `rebar_takeoff.js` 第 1~2 层：22G101/16G101 全矩阵 $l_{ab}/l_{abE}/l_{lE}$、GB/T 1499 比重表、外皮/中心线弯钩与量度差、定尺接头计算器；梁端三维支座宽度解算、净跨 $l_n$、跨层柱列串联（含顶层中/边/角柱分类）与 GB 50854 混凝土净体积扣减。 | 查表值与 22G101 印刷表 100% 零误差；正交/偏心/悬挑梁净跨与砼扣减体积手算断言全部通过。 |
| **M2** | **五大类构件钢筋精细化拆分器 + 预算计价** | 完成连续梁 10 类筋拆分（含多肢复合箍内小箍拆解与通长筋剥离）、跨层柱列（含实体/虚拟基础插筋与顶层边角柱 $1.5l_{abE}$）、剪力墙（暗柱全局去重+净墙身+拉筋+洞口）、楼板（公共支座负筋去重+分布筋+马凳）、基础（筏板多边形切片+独基 $0.9B$ 缩减+承台）以及综合单价预算计价器。 | 下方 **9.2 节四大手算对标算例** 单根长度误差 $= 0\text{ mm}$、根数误差 $= 0\text{ 根}$、套筒数误差 $= 0\text{ 个}$。 |
| **M3** | **排布详图 SVG、第10章/计算书同源回写与无头导出** | 完成单号钢筋矢量简图 SVG、梁/柱/墙/板四类 22G101 排布详图 SVG；打通 `overall_report.js` 第 10 章同源回写、`calcbook.js` 摘要卡、`headless.js` 管线集成及 4-Sheet 原生 `.xls` / `.csv` / 独立预算手册 `.html` 导出。 | 现有仓库全部 `tests/verify_*.mjs` 100% 零回归通过；无头一行导出完整多表 Excel 与计算式手册。 |
| **M4** | **一级菜单「预算」交互工作台交付（`budget_ui.js`）** | 完成 `index.html` 一级菜单 `预算` 及专属 Ribbon、左侧构件导航树、双态舞台（宽屏报表 + 三维画布复用/排布SVG/计算式表四向联动）、算式拆解浮卡、单价内联编辑与模板库、`设计 ↔ 预算` 双向深链及多方案用钢量/造价对比。 | 1000 杆件 + 300 墙板规模工程全楼重算 `< 50ms`，单价调整 `< 2ms`，三维聚焦高亮、深浅主题切换与打印排版完好。 |

---

### 9.2 自动化单元测试手算对标基准算例（`tests/verify_rebar_takeoff.mjs` 硬断言规格）

为确保代码实现不出现任何隐蔽算式偏差，测试脚本必须对以下 **4 个标准手工翻样算例**进行逐行硬断言：

#### 基准算例 1：三跨框架连续梁 `KL1(3) 300×600`（轴距 `6.0m + 7.5m + 6.0m`，四根 `500×500` 柱，板厚 `120mm`，`C30`，二级抗震，环境一类 $c=20\text{mm}$，定尺 `9000mm`）
- **输入平法标注**：集中标注 `KL1(3) 300×600  C8@100/200(2)  2C20+(2C12); 3C20  G4C12`（简化测试架立与附加：设集中 `2C20` 通长，左端支座原位 `4C20`，第 2 支座原位 `6C20 4/2`，右端支座 `4C20`，第 2 跨跨中底筋 `4C20`，第 2 跨中点有一道 `250×450` 次梁交点配 `6C8@50 + 2C16`）：
- **手算标准答案（外皮预算口径，`HRB400 + C30 + 二级抗震` $\Rightarrow l_{ab}=35d, l_{abE}=l_{aE}=40d$）**：
  1. **各跨净长**：柱正交无偏心 $c_{\text{in}}=250\text{mm} \implies l_{n1} = 5500\text{mm},\ l_{n2} = 7000\text{mm},\ l_{n3} = 5500\text{mm}$；端柱可用深 $500 - 20 = 480\text{mm} < l_{aE}(800\text{mm})$ 且 $\ge 0.4l_{abE}(320\text{mm}) \implies$ **弯锚** $A_{\text{end}} = 480 + 15\times 20 = \mathbf{780\text{mm}}$；
  2. **#1 上部通长筋 `2C20`**：单长 $= (5500 + 7000 + 5500) + 2\times 500 + 780 + 780 = \mathbf{20560\text{mm}}$，根数 $= \mathbf{2}$，定尺 9m 直螺纹套筒 $= \lceil 20560/9000 \rceil - 1 = 2\text{ 个/根} \implies$ 共 **4 个 C20 套筒**；
  3. **#2 左/右端支座一排附加负筋**：原位 `4C20` 剥离 `2C20` 通长筋后各剩 **`2C20`**，单长 $= 780 + \lceil 5500/3 \rceil = 780 + 1834 = \mathbf{2614\text{mm}}$，左右共 **4 根**；
  4. **#3 中间支座（第 2、3 支座）附加负筋**：原位 `6C20 4/2` 剥离第一排 `2C20` 通长筋后，剩**第一排 `2C20`** + **第二排 `2C20`**；邻跨最大净跨 $l_{n,\max} = \max(5500, 7000) = 7000\text{mm}$：
     - 一排单长 $= \lceil 7000/3 \rceil + 500 + \lceil 7000/3 \rceil = 2334 + 500 + 2334 = \mathbf{5168\text{mm}}$（每支座 2 根）；
     - 二排单长 $= \lceil 7000/4 \rceil + 500 + \lceil 7000/4 \rceil = 1750 + 500 + 1750 = \mathbf{4000\text{mm}}$（每支座 2 根）；
  5. **#4 下部纵筋（逐跨锚固）**：中柱支座直锚 $\max(l_{aE}, 0.5h_c+5d) = \max(800, 350) = 800\text{mm}$：
     - 第 1、3 跨（`3C20`）：单长 $= 5500 + 780(\text{端弯锚}) + 800(\text{中直锚}) = \mathbf{7080\text{mm}}$（各 3 根，$<9\text{m}$ 零接头）；
     - 第 2 跨（`4C20`）：单长 $= 7000 + 800 + 800 = \mathbf{8600\text{mm}}$（4 根，$<9\text{m}$ 零接头）；
  6. **#5 构造腰筋 `G4C12` 与拉筋 `A6@400`**：
     - 腰筋单长：第 1、3 跨 $= 5500 + 2\times 15\times 12 = \mathbf{5860\text{mm}}$（各 4 根）；第 2 跨 $= 7000 + 360 = \mathbf{7360\text{mm}}$（4 根）；
     - 拉筋（2 排，间距 $2\times 200=400\text{mm}$）：单长 $= (300 - 40) + 2\times(75 + 1.9\times 6) = 260 + 172.8 \rightarrow \mathbf{433\text{mm}}$；第 1、3 跨每排 $\lfloor (5500-100)/400 \rfloor + 1 = 14\text{ 根} \times 2\text{ 排} = \mathbf{28\text{ 根}}$；第 2 跨每排 $\lfloor (7000-100)/400 \rfloor + 1 = 18\text{ 根} \times 2\text{ 排} = \mathbf{36\text{ 根}}$；
  7. **#6 箍筋 `C8@100/200(2)`**（GTJ `12.89d` 精确钩）：
     - 单长 $= 2\times(260 + 560) + 2\times(12.89\times 8) = 1640 + 206.24 \rightarrow \mathbf{1846\text{mm}}$；
     - 二级抗震加密区 $l_{ne} = \max(1.5\times 600, 500) = 900\text{mm}$，单侧加密根数 $= \lceil (900-50)/100 \rceil + 1 = 9 + 1 = 10$，两侧 $20$ 道；
     - 第 1、3 跨非加密净空 $5500 - 1800 = 3700\text{mm}$，非加密道数 $= \lceil 3700/200 \rceil - 1 = 19 - 1 = 18 \implies$ 每跨 **$38$ 道**；
     - 第 2 跨非加密净空 $7000 - 1800 = 5200\text{mm}$，非加密道数 $= \lceil 5200/200 \rceil - 1 = 26 - 1 = 25 \implies$ **$45$ 道**；
  8. **#7 次梁交点附加箍筋 `6C8@50` 与吊筋 `2C16`**：
     - 附加箍筋：`6` 道 $\times 1846\text{mm}$；
     - 吊筋（$h_b=600 \le 800 \implies \alpha=45^\circ, \sin 45^\circ = 0.7071$）：单长 $= (250 + 100) + 2\times \frac{600 - 40}{0.7071} + 2\times(20\times 16) = 350 + 1583.9 + 640 \rightarrow \mathbf{2574\text{mm}}$（2 根）。

#### 基准算例 2：四肢复合箍内外箍拆解专项断言（`400×700` 梁，$c=25$，主筋 `4C22`，箍筋 `C10@100(4)`）
- 外包大箍宽 $B_{\text{out}} = 400 - 50 = 350\text{mm}$，高 $H_{\text{out}} = 700 - 50 = 650\text{mm}$；
- 4 根 `C22` 角筋中心总距 $= 400 - 50 - 20 - 22 = 308\text{mm}$，步距 $\Delta x = 308 / 3 = 102.67\text{mm}$；
- **内封闭小箍外皮宽** $B_{\text{in}} = 102.67 + 22 + 20 = \mathbf{145\text{mm}}$（断言：$B_{\text{in}}$ 严格为 `145mm` 而非 `350mm`，仅此一项即可消除传统粗略算法中复合箍多算 30% 重量的通病！）。

#### 基准算例 3：三层跨层角柱 vs. 中柱 `KZ 500×500`（首层高 `4.2m`，二三层 `3.6m`，梁高 `600mm`，`12C20` 即 `nx=4, ny=4`，虚拟基础厚 `800mm`）
- 断言角柱顶层**外侧 7 根纵筋**（$n_x + n_y - 1 = 4 + 4 - 1 = 7$ 根）锚固段自梁底起算严格为 $1.5 l_{abE} = 1.5 \times 800 = \mathbf{1200\text{mm}}$，**内侧 5 根纵筋**伸至柱顶 $-20\text{mm}$ 弯折 $12\times 20 = \mathbf{240\text{mm}}$；中柱顶层 **12 根纵筋**全部按柱顶 $-20\text{mm} + 240\text{mm}$ 计算。

#### 基准算例 4：双跨相邻双向板公共支座负筋合并去重 + 独基 $\ge 2.5\text{m}$ 缩减 10% 断言
- 两块相邻 `4.8m × 5.4m` 双向板共用中间一道 `300×600` 梁：断言该公共梁上的板顶负筋**总组数严格为 1 组**（单长 $= 1200 + 1200 + 2\times(120-30) = \mathbf{2580\text{mm}}$），并自动匹配双侧分布筋；
- `3.0m × 3.0m` 独立基础（$c_f=40\text{mm}$，配 `C14@150` 共 20 根/向）：断言每向外侧 **2 根**长为 $3000 - 80 = \mathbf{2920\text{mm}}$，中间 **18 根**长严格按 $0.9 \times 3000 = \mathbf{2700\text{mm}}$ 计算！

---

> **下一步执行说明**：本详细技术规格与实施计划书已完整写入 [docs/RC_REBAR_TAKEOFF_PLAN.md](file:///E:/app_scr/framelab/docs/RC_REBAR_TAKEOFF_PLAN.md)，未改动任何现有业务代码。若您审阅本计划无其他补充调整，只需回复**「按计划开始实施」**（或指定先实施哪几个阶段），我即可按 M1 → M4 顺序编码并通过全套手算对标测试交付。
