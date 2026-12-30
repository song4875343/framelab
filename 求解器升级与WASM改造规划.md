# FrameLab 求解器升级与 Rust `faer` WASM 改造规划

本文档记录 FrameLab 求解器双引擎改造（**现有纯 JS 求解器三步安全优化 + 独立 Rust `faer` WASM 超节点稀疏求解器**）的工程背景、实测依据、技术架构、实施步骤与验收标准。

---

## 一、改造前因后果（问题缘起与实测数据）

### 1. 工程规模定位
按大型甲级设计院常规民用项目口径：
- 单栋 33 层百米住宅剪力墙（刚性楼板）：网格 `HMAX = 1.5 m` 时约 **4.65 万 DOF**，默认 `HMAX = 1.0 m` 时约 **9.0 万 DOF**。
- 2~3 塔带大底盘地下室（或设缝后的独立结构单元）：**95% 以上日常民用项目集中在 2 万 ~ 15 万 DOF 区间**。
- 极少数 5 塔 + $100\text{ m}\times 150\text{ m}$ 顶格大底盘项目也在 25 万 ~ 60 万 DOF 封顶。

### 2. 现有纯 JS 求解器实测暴露的瓶颈
直接基于 `raft-foundation` 分支代码，构造一栋典型 **33 层百米全剪力墙住宅**（平面 $36\text{ m}\times 15\text{ m}$，首层 $4.2\text{ m}$ + 32 层 $\times 3.0\text{ m}$ = 总高 $100.2\text{ m}$；每层 34 片 250 mm 剪力墙，全楼 1,122 片剪力墙、3,069 根梁/连梁，C40，刚性楼板假定，`NSUB=1`），在 Node v18 下的实测基准如下：

| 网格设置 | 总 DOF / 核心 DOF | 阶段1凝聚 `nElim` | RCM 半带宽 `bw` | 单次 `prepare` 分解 | 静力 (D/L/Wx/Wy) + 15阶 CQC | 峰值 RSS 内存 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `HMAX = 1.5 m` | 46,512 / 46,212 | 0 | 1,991 | 33.74 s | 127.0 s（~2.1 min） | 1,326.5 MB |
| `HMAX = 1.0 m`（默认） | 89,760 / 89,460 | 0 | 3,448 | **206.02 s（3.4 min）** | **~10~11 min** | **1,846 MB（单次）→ 2.5~3.0 GB（峰值）** |

> 力学精度验证：`HMAX = 1.5 m` 下算得前三阶周期 $T_1 = 1.607\text{ s}$、$T_2 = 1.359\text{ s}$、$T_3 = 1.082\text{ s}$（$T_3/T_1 = 0.673$），物理特征准确。

### 3. 三大根因
1. **Skyline 变带宽存储零元过多**：剪力墙壳单元节点度 $\ge 4$，现有阶段 1 静态凝聚（仅消度 $\le 2$ 链节点）不起作用（`nElim = 0`），全模型进入阶段 2 `RCM + Skyline LDLᵀ`。Skyline 内存按 $O(N\cdot b)$ 存满包络内所有零元、计算量按 $O(N\cdot b^2)$ 膨胀；`HMAX` 从 `1.5 m` 加密到 `1.0 m` 时，分解时间直接放大 **6.11 倍**，仅下三角因子 `sky` 就占 ~1.35 GB。
2. **中间对象驻留 + 重复分解造成内存尖峰**：装配期 `Ksp.rows` 与 `rowsA` 两套 9 万个 JS `Map` 对象在分解期间未及时释放（多占 ~400 MB V8 堆）；同时静力 `solveAllCases` 与反应谱 `FrameResponseSpectrum.run` 各自独立调用 `prepare()`，不仅白跑一遍 206 秒分解，还容易在 GC 回收间隙出现两份 `sky` 叠加，把峰值 RSS 推向 **2.5~3.0 GB**，逼近 Chrome/Edge 单标签页 2~4 GB 内存红线。
3. **刚性楼板采用罚函数而非主从消元**：现有实现通过 $10^4 \times K_{\max}$ 罚刚度约束从节点，保留了全部从节点的平面内自由度，既增加了总 DOF 与带宽，又使矩阵条件数恶化 $10^4$ 倍。

### 4. 为什么选择“保留优化版纯 JS + 新增 Rust `faer` WASM（默认）”
- **保留纯前端敏捷优势**：零安装、双击/浏览器即开即用，中小项目自动秒算，不强迫用户配置 Python/本地后端。
- **不手搓纯 JS 稀疏 CSC**：在纯 JS 里手写 AMD + 消元树 + 符号分解 + 超节点维护成本极高，且标量间接寻址受 V8 Cache 限制提速有限；直接将成熟开源 Rust 稀疏线性代数库 **`faer`**（MIT 协议、自带 AMD 降填充重排 + 超节点稀疏 $LDL^T$ + WASM SIMD）编译成单个 `.wasm` 文件，可同时拿到 **60%~75% 内存下降**与 **5~10 倍分解提速**。
- **双引擎可切换与安全兜底**：保留现有纯 JS Skyline 求解器并做三步安全优化，作为可切换对照引擎及环境不支持 WASM（或非正定/奇异矩阵）时的自动回退兜底。

---

## 二、总体技术架构

```text
  建模/荷载/网格装配（现有 solver.js，不改单元刚度与后处理）
                          │
                          ▼
             [三步安全优化：公共预处理层]
    ① 刚性楼板精确主从自由度消元 (K_red = Tᵀ K T, u = T u_red)
    ② 刚度指纹缓存（静力 / 反应谱复用同一份 factor，零重复分解）
    ③ 装配中间 Map 及时置空释放（削峰 400+ MB）
                          │
                          ▼
              [统一稀疏求解路由：solverEngine]
          ┌───────────────┴───────────────┐
          ▼                               ▼
  faer WASM（默认）                内置 JS Skyline（保留）
  - 独立 Rust crate (wasm_solver/) - 现有 factorizeSparseSym
  - AMD 重排 + 超节点稀疏 LDLᵀ     - 零外部依赖 / 离线兜底
  - 单线程 WASM + SIMD128          - 奇异/不定矩阵兜底
  - 失败/非正定自动回退至 JS       - 双引擎交叉对账基准
          └───────────────┬───────────────┘
                          ▼
     统一 Factor 契约：{ ndof, nf, nCore, nElim, bandwidth,
                        engine, solve(F), solveFree(Ff), dispose() }
```

---

## 三、分模块详细设计

### 模块 A：现有纯 JS 求解器三步安全优化（`solver.js` / `load_cases.js` / `response_spectrum.js`）

1. **优化 1：释放装配期中间 `Map` / `Set` 内存**
   - 在 `factorizeSparseSym` 填充完 `sky`（或导出给 WASM 的三元组）后，立即将 `rowsA`、`nodeAdj`、`nodeDofsMap`、`elimStack` 之外的临时容器置为 `null` 或清空，避免在 `Float64Array` 分配与分解期间长期驻留 V8 堆。
   - 在 `factor.dispose()` 中支持显式释放 `sky` / WASM 句柄。

2. **优化 2：静力与反应谱复用同一份 `factor`**
   - `FrameLoadCases.solveAllCases` 返回结果中透出 `prepared`（包含 `factor` 与刚度参数指纹）。
   - `FrameResponseSpectrum.run` 接收可选 `prepared` / `preFactor`（或在 `solver.js` 内维护单槽位刚度指纹缓存，命中同一模型刚度时直接复用 `factor`），消除静力与 15 阶 CQC 之间的重复 $LDL^T$ 分解，立省 50% 分解耗时并彻底消除双份 `sky` 叠加尖峰。

3. **优化 3：刚性楼板精确主从自由度消元**
   - 对每个 `diaph.mode === "rigid"` 楼层，选定楼层质心最近节点为刚体主节点 $m$（主自由度 $u_{xm}, u_{ym}, \theta_{zm}$），其余自由从节点 $i$ 的平面内 3 个自由度满足精确刚体约束：
     $$u_{xi} = u_{xm} - \Delta y_i \theta_{zm}, \quad u_{yi} = u_{ym} + \Delta x_i \theta_{zm}, \quad \theta_{zi} = \theta_{zm}$$
   - 将原自由度矩阵经稀疏变换矩阵 $T$ 凝聚为缩减矩阵 $K_{\text{red}} = T^T K T$，从自由度集合中直接剔除全部 $3m$ 个从节点平面内自由度；求解阶段计算 $F_{\text{red}} = T^T F$，解得 $u_{\text{red}}$ 后回代 $u = T u_{\text{red}}$。
   - **收益**：彻底移除 $10^4$ 罚刚度带来的条件数恶化；楼层控制节点平面内自由度直接减少，同时惠及 JS Skyline 与 `faer` WASM 两个后端。

### 模块 B：独立 Rust `faer` WASM 稀疏求解器

1. **目录结构**
   - `wasm_solver/Cargo.toml`：独立 Rust crate（`crate-type = ["cdylib"]`），依赖 `faer`（启用 `sparse` + `std`，MIT 协议）与 `wasm-bindgen`。
   - `wasm_solver/src/lib.rs`：导出简洁的内存安全句柄 API：
     - `create_ldlt_factor(n: usize, rows: &[u32], cols: &[u32], vals: &[f64]) -> Result<u32, JsValue>`：按上/下三角构建 CSC 对称稀疏矩阵，内部执行 AMD 重排 + 符号分解 + 超节点数值 $LDL^T$（若对称正定走 `SpCholesky` / 通用对称走 `Ldlt`），返回句柄 ID 及统计信息（`nnz_l`）。
     - `solve_ldlt(handle: u32, rhs: &[f64]) -> Vec<f64>`：复用已分解因子执行前代/回代，返回解向量。
     - `free_ldlt(handle: u32)`：释放 Rust 侧因子内存，防止多次计算后 WASM 堆持续增长。
   - `wasm_solver/build_wasm.sh` & `wasm_solver/build_wasm.bat`：一键编译脚本（启用 `RUSTFLAGS="-C target-feature=+simd128"` 与 `opt-level = 3` + LTO），产物输出至 `faer_wasm/`。
   - `solver_wasm.js`：前端轻量封装模块（`window.FrameSolverWasm`），负责异步初始化 `.wasm`、把 `Ksp` + `free` 转为紧凑三元组送入 WASM、封装成与 `factorizeSparseSym` 完全一致的 `factor` 对象，并在加载失败或分解返回奇异/非正定时自动回退到纯 JS。

2. **默认策略与回退边界**
   - 全局配置 `solverEngine`: `"faer_wasm"`（默认） | `"js_skyline"`。
   - 极小模型（如 `nf <= 60`）可直接走纯 JS 避免跨边界拷贝开销；常规及大型模型在 `"faer_wasm"` 模式下优先走 WASM。
   - 当 WASM 未就绪（如离线 `file://` 无响应或未编译产物）或遇到非正定/机构矩阵时，自动降级为 `"js_skyline"` 并记录实际执行引擎标识 `factor.engine`。

### 模块 C：前端 UI 切换选项与双语支持
- 在分析工具栏/求解设置区域新增求解器引擎选择项：
  - `faer WASM（推荐·默认）`
  - `内置 JS（Skyline）`
- 状态栏 `st-solver-info` 与后台引擎徽章实时显示当前生效的求解后端（如 `内置 (faer WASM)` 或 `内置 (JS Skyline)`，若发生自动回退亦明确提示）。
- `compute_client.js`、`compute_worker.js`、`headless.js` 与 `i18n.js` 同步支持 `solverEngine` 透传与持久化。

---

## 四、分阶段实施与验收计划

| 阶段 | 交付内容 | 验收标准 |
| --- | --- | --- |
| **阶段 1** | 纯 JS 三步安全优化（`Map` 释放 + 静力/反应谱 `factor` 复用 + 刚性板精确主从消元） | 现有全套回归测试（含 `verify_true3d`、`verify_response_spectrum`、`verify_yjk_superstructure`、`verify_bridge`、`bench_scale`）100% 通过；33 层 `1.0 m` 剪力墙实测内存与总耗时明显下降。 |
| **阶段 2** | 独立 Rust `faer` WASM 工程 (`wasm_solver/`) + 编译产物 (`faer_wasm/`) + `solver_wasm.js` 适配层 | `faer` WASM 在 Node 与浏览器均可加载运行，支持 `factorize / solve / free` 完整生命周期与自动回退。 |
| **阶段 3** | 双求解器切换选项（默认 `faer` WASM）+ 交叉验证测试 (`tests/verify_wasm_solver.mjs`) + 33 层实测报告 | `faer` WASM 与纯 JS Skyline 在框架、壳、刚性板、反应谱上数值误差 $< 10^{-8}$；33 层 `1.0 m` 剪力墙分解耗时与内存均大幅下降并稳定跑通。 |
