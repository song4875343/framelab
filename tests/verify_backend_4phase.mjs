// tests/verify_backend_4phase.mjs
// 4阶段前后端架构全流程端到端验证：
// 1. Dual SQLite (model.db + result.db WAL) 读写与 model_version 绑定
// 2. 后端内部细分 (backend/mesher.py) + 64位原生 Rust faer 后端 (libframelab_faer_native.so)
// 3. 1秒异步监控 + 取消保护 + 全基本工况 BLOB（位移 + 12分量杆端内力，完整保留非仅包络）
// 4. 静力平衡校验 + 特征值模态校验 + 跨库对比接口
// 5. 12层 3D 框剪模型实测（耗时、峰值 RSS、result.db 体积）

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const REPO = process.cwd();
const PORT = 18007;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const PROJ_FRAME = "verify_3d_frame";
const PROJ_WALL = "verify_frame_wall";

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) {
    console.log(`  [PASS] ${msg}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${msg}`);
    failed++;
  }
}

async function waitForHealth(timeoutMs = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`);
      if (r.ok) return await r.json();
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("xara_server.py 启动超时");
}

function loadResultStore() {
  const code = fs.readFileSync(path.join(REPO, "result_store.js"), "utf8");
  const sandbox = {
    window: {},
    fetch,
    Float32Array,
    Uint32Array,
    Int32Array,
    DataView,
    ArrayBuffer,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox, { filename: "result_store.js" });
  return sandbox.FrameResultStore;
}

// 构造标准 FrameLab 快照格式：2层 3D 框架（3个基本工况 D/L/Wx）
function build3DFrameSnapshot() {
  const nodes = [];
  const members = [];
  const memMat = {};
  const memSec = {};
  const E = 3.0e7;
  const nu = 0.2;
  const G = E / (2 * (1 + nu));
  const xs = [0, 6];
  const ys = [0, 6];
  const zs = [0, 4, 8];
  const nid = (ix, iy, iz) => iz * 4 + iy * 2 + ix + 1;

  for (let iz = 0; iz < zs.length; iz++) {
    for (let iy = 0; iy < ys.length; iy++) {
      for (let ix = 0; ix < xs.length; ix++) {
        const id = nid(ix, iy, iz);
        nodes.push({
          id,
          x: xs[ix],
          y: ys[iy],
          z: zs[iz],
          bc: iz === 0
            ? { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true }
            : { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false },
        });
      }
    }
  }

  let mid = 1;
  // Columns (first 4 are 1st-story columns)
  for (let iz = 0; iz < zs.length - 1; iz++) {
    for (let iy = 0; iy < ys.length; iy++) {
      for (let ix = 0; ix < xs.length; ix++) {
        const id = mid++;
        members.push({ id, a: nid(ix, iy, iz), b: nid(ix, iy, iz + 1), type: "column" });
        memMat[String(id)] = { E, nu, G, gamma: 25.0 };
        memSec[String(id)] = { shape: "rect", b: 0.5, h: 0.5 };
      }
    }
  }
  // Beams
  for (let iz = 1; iz < zs.length; iz++) {
    for (let iy = 0; iy < ys.length; iy++) {
      const id = mid++;
      members.push({ id, a: nid(0, iy, iz), b: nid(1, iy, iz), type: "beam" });
      memMat[String(id)] = { E, nu, G, gamma: 25.0 };
      memSec[String(id)] = { shape: "rect", b: 0.3, h: 0.6 };
    }
    for (let ix = 0; ix < xs.length; ix++) {
      const id = mid++;
      members.push({ id, a: nid(ix, 0, iz), b: nid(ix, 1, iz), type: "beam" });
      memMat[String(id)] = { E, nu, G, gamma: 25.0 };
      memSec[String(id)] = { shape: "rect", b: 0.3, h: 0.6 };
    }
  }

  const nodeLoadsD = {};
  const nodeLoadsL = {};
  const nodeLoadsWx = {};
  for (let iz = 1; iz < zs.length; iz++) {
    for (let iy = 0; iy < ys.length; iy++) {
      for (let ix = 0; ix < xs.length; ix++) {
        const id = String(nid(ix, iy, iz));
        nodeLoadsD[id] = { fx: 0, fy: 0, fz: -100, mx: 0, my: 0, mz: 0 };
        nodeLoadsL[id] = { fx: 0, fy: 0, fz: -40, mx: 0, my: 0, mz: 0 };
        if (ix === 0) {
          nodeLoadsWx[id] = { fx: iz === 2 ? 30 : 20, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 };
        }
      }
    }
  }

  return {
    D: { dim: "3d", NSUB: 1, AMESH: 1, HMAX: 2.0 },
    model: { nodes, members, areas: [] },
    memMat,
    memSec,
    areaMat: {},
    areaSec: {},
    loadCaseStore: {
      cases: {
        D: { name: "恒载", nodeLoads: nodeLoadsD, memLoads: {} },
        L: { name: "活载", nodeLoads: nodeLoadsL, memLoads: {} },
        Wx: { name: "X向风载", nodeLoads: nodeLoadsWx, memLoads: {} },
      },
    },
  };
}

// 构造 12 层 3D 框剪模型（含核心剪力墙 + 后端 HMAX=1.0m 壳元细分 + 刚性楼板）
function buildMultiStoryFrameWallSnapshot(nStories = 12, hmax = 1.0) {
  const nodes = [];
  const members = [];
  const areas = [];
  const memMat = {};
  const memSec = {};
  const areaMat = {};
  const areaSec = {};

  const xs = [0, 6, 12];
  const ys = [0, 6, 12];
  const h = 3.3;
  const nu = 0.2;
  const E = 3.25e7;
  const G = E / (2 * (1 + nu));
  const nid = (ix, iy, iz) => iz * 9 + iy * 3 + ix + 1;

  for (let iz = 0; iz <= nStories; iz++) {
    for (let iy = 0; iy < 3; iy++) {
      for (let ix = 0; ix < 3; ix++) {
        nodes.push({
          id: nid(ix, iy, iz),
          x: xs[ix],
          y: ys[iy],
          z: iz * h,
          bc: iz === 0
            ? { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true }
            : { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false },
        });
      }
    }
  }

  let mid = 1;
  let aid = 1;
  for (let iz = 0; iz < nStories; iz++) {
    for (let iy = 0; iy < 3; iy++) {
      for (let ix = 0; ix < 3; ix++) {
        const id = mid++;
        members.push({ id, a: nid(ix, iy, iz), b: nid(ix, iy, iz + 1), type: "column" });
        memMat[String(id)] = { E, nu, G, gamma: 25.0 };
        memSec[String(id)] = { shape: "rect", b: 0.6, h: 0.6 };
      }
    }
    for (let iy = 0; iy < 3; iy++) {
      for (let ix = 0; ix < 2; ix++) {
        const id = mid++;
        members.push({ id, a: nid(ix, iy, iz + 1), b: nid(ix + 1, iy, iz + 1), type: "beam" });
        memMat[String(id)] = { E, nu, G, gamma: 25.0 };
        memSec[String(id)] = { shape: "rect", b: 0.3, h: 0.6 };
      }
    }
    for (let ix = 0; ix < 3; ix++) {
      for (let iy = 0; iy < 2; iy++) {
        const id = mid++;
        members.push({ id, a: nid(ix, iy, iz + 1), b: nid(ix, iy + 1, iz + 1), type: "beam" });
        memMat[String(id)] = { E, nu, G, gamma: 25.0 };
        memSec[String(id)] = { shape: "rect", b: 0.3, h: 0.6 };
      }
    }
    // 2 core shear walls
    const w1 = aid++;
    areas.push({ id: w1, type: "wall", storyId: String(iz + 1), nodes: [nid(1, 0, iz), nid(2, 0, iz), nid(2, 0, iz + 1), nid(1, 0, iz + 1)] });
    areaMat[String(w1)] = { E, nu, gamma: 25.0 };
    areaSec[String(w1)] = { t: 0.25 };

    const w2 = aid++;
    areas.push({ id: w2, type: "wall", storyId: String(iz + 1), nodes: [nid(0, 1, iz), nid(0, 2, iz), nid(0, 2, iz + 1), nid(0, 1, iz + 1)] });
    areaMat[String(w2)] = { E, nu, gamma: 25.0 };
    areaSec[String(w2)] = { t: 0.25 };
  }

  const nodeLoadsD = {};
  const nodeLoadsL = {};
  const nodeLoadsWx = {};
  for (let iz = 1; iz <= nStories; iz++) {
    for (let iy = 0; iy < 3; iy++) {
      for (let ix = 0; ix < 3; ix++) {
        const id = String(nid(ix, iy, iz));
        nodeLoadsD[id] = { fx: 0, fy: 0, fz: -200, mx: 0, my: 0, mz: 0 };
        nodeLoadsL[id] = { fx: 0, fy: 0, fz: -80, mx: 0, my: 0, mz: 0 };
      }
    }
    nodeLoadsWx[String(nid(1, 1, iz))] = { fx: 50 + iz * 5, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 };
  }

  return {
    D: { dim: "3d", NSUB: 1, AMESH: 1, HMAX: hmax, rigidDiaphragm: true },
    model: { nodes, members, areas },
    memMat,
    memSec,
    areaMat,
    areaSec,
    loadCaseStore: {
      cases: {
        D: { name: "恒载", nodeLoads: nodeLoadsD, memLoads: {} },
        L: { name: "活载", nodeLoads: nodeLoadsL, memLoads: {} },
        Wx: { name: "X向风载", nodeLoads: nodeLoadsWx, memLoads: {} },
      },
    },
  };
}

async function main() {
  console.log("=== 启动 xara_server.py 本地测试实例 (port " + PORT + ") ===");
  const serverProc = spawn("python3", ["xara_server.py", "--port", String(PORT)], {
    cwd: REPO,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverErr = "";
  serverProc.stderr.on("data", (d) => { serverErr += d.toString(); });

  try {
    const health = await waitForHealth(10000);
    console.log("Health:", JSON.stringify(health));
    assert(health.ok === true, "GET /api/health 返回 ok=true");
    assert(health.jobs_api === true, "v2 异步作业接口 jobs_api=true");
    assert(health.db_api === true, "v2 双 SQLite 接口 db_api=true");
    assert(health.native_faer_ready === true, "64位原生 Rust faer 动态库已就绪 (native_faer_ready=true)");

    const FrameResultStore = loadResultStore();
    assert(FrameResultStore.isBackendEngine("opensees") === true, "isBackendEngine('opensees') === true");
    assert(FrameResultStore.isBackendEngine("faer_native") === true, "isBackendEngine('faer_native') === true");
    assert(FrameResultStore.isBackendEngine("faer_wasm") === false, "isBackendEngine('faer_wasm') === false");
    assert(FrameResultStore.isBackendEngine("js_skyline") === false, "isBackendEngine('js_skyline') === false");

    const store = FrameResultStore.createRemoteStore(BASE_URL);

    // Test 1: Dual SQLite Model Save / Load + model_version determinism
    console.log("\n=== 测试 1：双 SQLite model.db 读写与 model_version 校验 ===");
    const frameSnap = build3DFrameSnapshot();
    const save1 = await store.saveModel(PROJ_FRAME, frameSnap);
    const save2 = await store.saveModel(PROJ_FRAME, frameSnap);
    assert(save1.ok === true && typeof save1.model_version === "string" && save1.model_version.length >= 16, `model.db 保存成功并生成 model_version (${save1.model_version.slice(0, 12)}...)`);
    assert(save1.model_version === save2.model_version, "相同模型重复保存 model_version 完全一致");
    const loaded = await store.loadModel(PROJ_FRAME);
    assert(loaded.ok === true && loaded.snapshot.model.nodes.length === 12 && loaded.snapshot.model.members.length === 16, "GET /api/db/model/load 完整还原宏观模型");

    // Test 2: Run 64-bit native faer job with 1s monitoring + verify ALL basic cases BLOBs
    console.log("\n=== 测试 2：64位原生 faer 异步求解 + 1秒实时监控 + 全基本工况 BLOB ===");
    const progressEvents = [];
    const run1 = store.runJobMonitored(PROJ_FRAME, "faer_native", null, { nEigen: 3, autoSw: false }, (st) => {
      progressEvents.push(st);
    });
    const finalSt1 = await run1.promise;
    assert(finalSt1.state === "completed", `faer_native 作业完成 (elapsed=${finalSt1.elapsedSec}s, peakRss=${finalSt1.peakRssMb}MB)`);
    assert(progressEvents.length >= 1, `收到监控进度心跳 (${progressEvents.length} 次)`);

    const summary1 = await store.getSummary(PROJ_FRAME);
    assert(summary1.ok === true, "GET /api/db/result/summary 成功");
    assert(summary1.meta.model_version === save1.model_version, "result.db 的 model_version 与 model.db 严格绑定");
    assert(summary1.meta.engine === "faer_native", `result.db 记录 engine=${summary1.meta.engine}`);
    assert(summary1.cases.length === 3, "保留全部 3 个基本工况 (D, L, Wx)，非仅包络");

    const mesh1 = await store.getMesh(PROJ_FRAME);
    assert(mesh1.nodesXyz.data instanceof Float32Array && mesh1.nodesXyz.data.length === 12 * 3, `mesh.nodes_xyz Float32Array 长度正确 (${mesh1.nodesXyz.data.length})`);
    assert(mesh1.beamConn.data instanceof Uint32Array && mesh1.beamConn.data.length === 16 * 3, `mesh.beam_conn Uint32Array 长度正确 (${mesh1.beamConn.data.length})`);

    // Check ALL 3 basic load cases raw disp + raw 12-component member forces
    for (const cid of ["D", "L", "Wx"]) {
      const disp = await store.getCaseDisp(PROJ_FRAME, cid);
      const mf = await store.getCaseMemberForces(PROJ_FRAME, cid);
      assert(disp.data instanceof Float32Array && disp.data.length === 12 * 6, `工况 ${cid} 位移 BLOB (${disp.data.length} f32) 读取成功`);
      assert(mf.data instanceof Float32Array && mf.data.length === 16 * 12, `工况 ${cid} 全杆件 12 分量原始内力 BLOB (${mf.data.length} f32) 读取成功`);
    }

    // Equilibrium check on D case (autoSw=false -> 8 upper nodes × -100 kN = -800 kN)
    const caseDSum = summary1.cases.find((c) => c.caseId === "D");
    const eqErr = Math.abs(Math.abs(caseDSum.rz) - 800) / 800;
    console.log(`  [INFO] 工况 D 支座总竖向反力 ΣRz = ${caseDSum.rz.toFixed(3)} kN (理论 800.000 kN, 相对误差 ${(eqErr * 100).toFixed(5)}%)`);
    assert(eqErr < 1e-4, "工况 D 竖向静力平衡误差 < 0.01%");

    // Eigenmodes check
    assert(summary1.modes.length === 3, `特征值模态求解返回 3 阶振型 (${summary1.modes.map((m) => `T${m.mode}=${m.T.toFixed(4)}s`).join(", ")})`);
    assert(summary1.modes[0].T > 0 && summary1.modes[0].T >= summary1.modes[1].T - 1e-6, "自振周期 T1 >= T2 > 0 单调合理");
    const mode1Shape = await store.getModeShape(PROJ_FRAME, 1);
    assert(mode1Shape.data instanceof Float32Array && mode1Shape.data.length === 12 * 6, "第1阶振型向量 BLOB 读取成功");

    // Test 3: Multi-story 12F Frame-Shear Wall (Backend Meshing + Rigid Diaphragm + 64-bit Native faer)
    console.log("\n=== 测试 3：12层 3D 框剪模型（后端内部细分 + 刚性楼板凝聚 + 64位原生 faer） ===");
    const wallSnap = buildMultiStoryFrameWallSnapshot(12, 1.0);
    const saveW = await store.saveModel(PROJ_WALL, wallSnap);
    assert(saveW.ok === true, "12层框剪宏观模型写入 model.db 成功");

    const tWall0 = Date.now();
    const runW = store.runJobMonitored(PROJ_WALL, "faer_native", null, { nEigen: 6, autoSw: true }, null);
    const finalW = await runW.promise;
    const wallTotalMs = Date.now() - tWall0;
    assert(finalW.state === "completed", `12层框剪模型 64位原生 faer 求解完成 (总耗时 ${(wallTotalMs / 1000).toFixed(2)}s, 峰值RSS=${finalW.peakRssMb}MB)`);

    const sumW = await store.getSummary(PROJ_WALL);
    const meshW = await store.getMesh(PROJ_WALL);
    const resultDbPath = path.join(REPO, "projects", PROJ_WALL, "result.db");
    const resultDbKb = fs.existsSync(resultDbPath) ? (fs.statSync(resultDbPath).size / 1024).toFixed(1) : "?";
    const ovW = sumW.summaries.overview || sumW.meta;
    console.log(`  [INFO] 12层框剪细分规模: 节点=${ovW.n_nodes || sumW.cases[0]?.nNodes}, 梁柱单元=${ovW.n_beams || meshW.beamConn?.count}, 壳单元=${meshW.shellConn?.count}, 总DOF=${ovW.ndof || sumW.meta.ndof}`);
    console.log(`  [INFO] 6阶自振周期: ${sumW.modes.map((m) => `T${m.mode}=${m.T.toFixed(4)}s`).join(", ")}`);
    console.log(`  [INFO] result.db 体积: ${resultDbKb} KB (含网格 + 3个基本工况全量位移/杆端内力 + 6阶振型)`);
    assert(meshW.shellConn.count > 200, `后端内部细分生成大量 Q4 墙壳单元 (${meshW.shellConn.count} 个)`);
    assert(meshW.shellConn.data instanceof Uint32Array && meshW.shellConn.data.length === meshW.shellConn.count * 5, "mesh.shell_conn 细分拓扑 BLOB 完整");
    assert(sumW.cases.length === 3, "12层框剪保留全部 3 个基本工况 (D, L, Wx)");
    assert(sumW.modes.length === 6 && sumW.modes[0].T > 0.05, "12层框剪 6 阶特征值周期物理合理");

    const dispWx = await store.getCaseDisp(PROJ_WALL, "Wx");
    let maxUx = 0;
    for (let i = 0; i < dispWx.data.length; i += 6) {
      if (Math.abs(dispWx.data[i]) > Math.abs(maxUx)) maxUx = dispWx.data[i];
    }
    console.log(`  [INFO] 12层框剪 Wx 顶层最大 X 向位移 = ${(maxUx * 1000).toFixed(3)} mm`);
    assert(maxUx > 0 && maxUx < 0.5, "Wx 水平风载顶层 X 向侧移物理合理 (>0 且 <500mm)");

    // Test 4: Compare API (self-compare returns 0 max diff)
    console.log("\n=== 测试 4：结果对比接口 /api/db/result/compare ===");
    const cmp = await store.compareResults(PROJ_FRAME, PROJ_FRAME);
    assert(cmp.ok === true && cmp.cases && cmp.cases.D && cmp.cases.D.dispRelErr === 0 && cmp.cases.D.rzRelErr === 0, "同库对比 dispRelErr === 0 且 rzRelErr === 0");

    // Test 5: Cancel API safety check
    console.log("\n=== 测试 5：取消任务与原子替换保护 ===");
    const started = await store.startJob(PROJ_WALL, "faer_native", null, { nEigen: 6 });
    const cancelResp = await store.cancelJob(started.jobId);
    assert(cancelResp.ok === true, "POST /api/jobs/<id>/cancel 返回 ok=true");
    const sumAfterCancel = await store.getSummary(PROJ_WALL);
    assert(sumAfterCancel.ok === true && sumAfterCancel.cases.length === 3, "取消任务后旧 result.db 完好无损（原子写保护生效）");

    console.log(`\n=== 四阶段全流程验证汇总: ${passed} PASS, ${failed} FAIL ===`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    serverProc.kill("SIGTERM");
    if (serverErr.trim() && failed > 0) {
      console.error("[server stderr]\n" + serverErr);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
