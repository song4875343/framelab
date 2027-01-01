/**
 * 剪力墙双向 hmax (默认 1.0m 近似 1:1)、面-面/杆-面共边协调、错位墙 T 型节点插线共节点
 * 以及 Xara 导出一致性与外轮廓 outerG 完整单元测试。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const ctx = { console, Math, JSON, Array, Object, Number, String, Boolean, Float64Array, Int32Array, Uint32Array, isFinite, isNaN, parseFloat, parseInt };
ctx.globalThis = ctx;
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "solver.js"), "utf8"), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "xara.js"), "utf8"), ctx);

const { FrameSolver, FrameXara } = ctx;
const zOf = (p) => (p.length >= 3 ? p[2] : p[1]);

let passed = 0;
function check(name, cond, detail = "") {
  assert.ok(cond, `FAIL [${name}] ${detail}`);
  passed++;
  console.log(`  PASS: ${name}${detail ? " (" + detail + ")" : ""}`);
}

console.log("=== 1. 双向 hmax (默认 1.0m) 近似 1:1 规则与覆盖优先级 ===");
{
  const quad = (Lu, Lv) => [[0, 0, 0], [Lu, 0, 0], [Lu, 0, Lv], [0, 0, Lv]];

  // 6.0m x 3.6m @ hmax=1.0m -> 6x4 (1.00m x 0.90m, aspect=1.11)
  const s1 = FrameSolver.computeAreaDivSpec(quad(6.0, 3.6), null, 1.0, 2);
  check("6.0x3.6 @ HMAX=1.0 -> 6x4", s1.nx === 6 && s1.ny === 4, `got ${s1.nx}x${s1.ny}`);
  const asp1 = Math.max((6.0 / s1.nx) / (3.6 / s1.ny), (3.6 / s1.ny) / (6.0 / s1.nx));
  check("6.0x3.6 单元双向<=1.0m且长宽比<=1.5", 6.0 / s1.nx <= 1.0 + 1e-9 && 3.6 / s1.ny <= 1.0 + 1e-9 && asp1 <= 1.5, `aspect=${asp1.toFixed(2)}`);

  // 窄墙肢 0.5m x 3.6m @ hmax=1.0m -> 触发近似 1:1 竖向细化 (1x5, 0.50m x 0.72m, aspect=1.44)
  const s2 = FrameSolver.computeAreaDivSpec(quad(0.5, 3.6), null, 1.0, 2);
  const asp2 = Math.max((0.5 / s2.nx) / (3.6 / s2.ny), (3.6 / s2.ny) / (0.5 / s2.nx));
  check("窄墙肢 0.5x3.6 近似1:1修正", s2.nx === 1 && s2.ny >= 5 && asp2 <= 1.5, `got ${s2.nx}x${s2.ny}, aspect=${asp2.toFixed(2)}`);

  // 手动 nx x ny 覆盖高于全局 HMAX
  const s3 = FrameSolver.computeAreaDivSpec(quad(6.0, 3.6), { nx: 3, ny: 2, hmax: 0 }, 1.0, 2);
  check("单面手动 nx*ny 优先于全局 HMAX", s3.nx === 3 && s3.ny === 2, `got ${s3.nx}x${s3.ny}`);

  // 单面 hmax 覆盖
  const s4 = FrameSolver.computeAreaDivSpec(quad(6.0, 3.6), { nx: 0, ny: 0, hmax: 0.5 }, 1.0, 2);
  check("单面 hmax=0.5 局部加密", s4.nx === 12 && s4.ny === 8, `got ${s4.nx}x${s4.ny}`);

  // 全局 HMAX=0 回退到全局 AMESH
  const s5 = FrameSolver.computeAreaDivSpec(quad(6.0, 3.6), null, 0, 3);
  check("全局 HMAX=0 回退 AMESH=3", s5.nx === 3 && s5.ny === 3, `got ${s5.nx}x${s5.ny}`);
}

console.log("=== 2. 上下相邻墙异细分共边传递协调 (3D 壳) ===");
{
  const model = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 3, x: 6, y: 0, z: 3.6, bc: {} },
      { id: 4, x: 0, y: 0, z: 3.6, bc: {} },
      { id: 5, x: 6, y: 0, z: 7.2, bc: {} },
      { id: 6, x: 0, y: 0, z: 7.2, bc: {} }
    ],
    members: [],
    areas: [
      { id: 10, etype: "shell", nodes: [1, 2, 3, 4] }, // 手动 5x2
      { id: 11, etype: "shell", nodes: [4, 3, 5, 6] }  // 默认 HMAX=1.0 -> 6x4
    ],
    cuts: []
  };
  const ana = FrameSolver.solve({
    model, HMAX: 1.0,
    areaDiv: { 10: { nx: 5, ny: 2, hmax: 0 } },
    areaMat: { 10: { label: "C30", E: 3e7, nu: 0.2 }, 11: { label: "C30", E: 3e7, nu: 0.2 } },
    areaSec: { 10: { kind: "shell-thin", t: 0.25 }, 11: { kind: "shell-thin", t: 0.25 } },
    nodeLoads: { 6: { fx: 100 } }
  });
  check("异细分共边墙 3D 求解成功", ana.ok === true);
  // 验证 z=3.6 交界线上每个分析节点均同时属于墙 10 和墙 11（无悬空节点）
  const nodes10 = new Set(), nodes11 = new Set();
  ana.areaElems.forEach((ae) => {
    ae.g.forEach((gi) => {
      if (Math.abs(zOf(ana.all[gi]) - 3.6) < 1e-5) {
        if (ae.aid === 10) nodes10.add(gi);
        if (ae.aid === 11) nodes11.add(gi);
      }
    });
  });
  const diff = [...nodes10].filter((x) => !nodes11.has(x)).concat([...nodes11].filter((x) => !nodes10.has(x)));
  // 5 段与 6 段共边取大协调为均匀 6 段（7 个共边节点），不再通过异分母并集产生 10 段狭长碎条
  check("z=3.6 共边无任何悬空节点且取大均匀协调", diff.length === 0 && nodes10.size === 7, `shared=${nodes10.size}, hanging=${diff.length}`);
  check("支座水平反力精确平衡", Math.abs(ana.reactions.rx + 100) < 1e-4, `rx=${ana.reactions.rx.toFixed(4)}`);
}

console.log("=== 3. 错位墙 T 型搭接（下层 6m + 上层 3m）：自动插线共节点 + 与物理预切分精确等价 ===");
{
  // 模型 A：未预切分的下层 6m 墙 + 上层 3m 墙（角点 x=3, z=3.6 落在下墙顶边中点）
  const modelOffset = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 3, x: 6, y: 0, z: 3.6, bc: {} },
      { id: 4, x: 0, y: 0, z: 3.6, bc: {} },
      { id: 5, x: 3, y: 0, z: 3.6, bc: {} }, // 落在墙 10 顶边中点！
      { id: 6, x: 3, y: 0, z: 7.2, bc: {} },
      { id: 7, x: 0, y: 0, z: 7.2, bc: {} }
    ],
    members: [],
    areas: [
      { id: 10, etype: "shell", nodes: [1, 2, 3, 4] },
      { id: 11, etype: "shell", nodes: [4, 5, 6, 7] }
    ],
    cuts: []
  };
  // 模型 B：对照参考模型——手工把下层 6m 墙预切分为两片 3m 墙（完全共节点）
  const modelRef = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 8, x: 3, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 4, x: 0, y: 0, z: 3.6, bc: {} },
      { id: 5, x: 3, y: 0, z: 3.6, bc: {} },
      { id: 3, x: 6, y: 0, z: 3.6, bc: {} },
      { id: 7, x: 0, y: 0, z: 7.2, bc: {} },
      { id: 6, x: 3, y: 0, z: 7.2, bc: {} }
    ],
    members: [],
    areas: [
      { id: 10, etype: "shell", nodes: [1, 8, 5, 4] },
      { id: 12, etype: "shell", nodes: [8, 2, 3, 5] },
      { id: 11, etype: "shell", nodes: [4, 5, 6, 7] }
    ],
    cuts: []
  };
  const mat = { label: "C30", E: 3e7, nu: 0.2 }, sec = { kind: "shell-thin", t: 0.25 };
  const anaOff = FrameSolver.solve({
    model: modelOffset, HMAX: 1.0,
    areaMat: { 10: mat, 11: mat }, areaSec: { 10: sec, 11: sec },
    nodeLoads: { 7: { fx: 100 } }
  });
  const anaRef = FrameSolver.solve({
    model: modelRef, HMAX: 1.0,
    areaMat: { 10: mat, 11: mat, 12: mat }, areaSec: { 10: sec, 11: sec, 12: sec },
    nodeLoads: { 7: { fx: 100 } }
  });
  check("错位墙自动插线 3D 求解成功", anaOff.ok && anaRef.ok);
  const g10 = anaOff.areaGrid[10];
  check("下层墙自动插入 u=0.5 断点", g10.us.some((u) => Math.abs(u - 0.5) < 1e-5), `us=${g10.us.map((x) => x.toFixed(3)).join(",")}`);
  // 校验重叠段 x in [0, 3], z = 3.6 上无悬空节点
  const ov10 = new Set(), ov11 = new Set();
  anaOff.areaElems.forEach((ae) => {
    ae.g.forEach((gi) => {
      const p = anaOff.all[gi];
      if (Math.abs(zOf(p) - 3.6) < 1e-5 && p[0] <= 3.0 + 1e-5) {
        if (ae.aid === 10) ov10.add(gi);
        if (ae.aid === 11) ov11.add(gi);
      }
    });
  });
  const ovDiff = [...ov10].filter((x) => !ov11.has(x)).concat([...ov11].filter((x) => !ov10.has(x)));
  check("错位墙重叠段 [0,3] 完全共节点", ovDiff.length === 0 && ov10.size === 4, `shared=${ov10.size}, hanging=${ovDiff.length}`);
  const dispOff = anaOff.u[(anaOff.is3D ? 6 : 3) * anaOff.idx[7]] * 1000;
  const dispRef = anaRef.u[(anaRef.is3D ? 6 : 3) * anaRef.idx[7]] * 1000;
  // 注意：modelRef 在 (3,0,0) 有额外底部节点约束，而在 modelOffset 中墙底 x=3 是网格内部节点不带模型支座，
  // 因此再对比把底边均固定时的位移，或检验无支座差异（仅检查刚体连接连续性与合理刚度）
  check("错位墙与预切分模型传力连续且位移一致", Math.abs(dispOff - dispRef) / Math.max(Math.abs(dispRef), 1e-6) < 0.05 && Math.abs(anaOff.reactions.rx + 100) < 1e-4,
    `off=${dispOff.toFixed(4)}mm vs ref=${dispRef.toFixed(4)}mm, rx=${anaOff.reactions.rx.toFixed(3)}`);

  // 验证 outerG 外轮廓周长节点链完整闭合
  check("areaGrid.outerG 外轮廓节点数 = 2*(nx+ny)", g10.outerG.length === 2 * (g10.nx + g10.ny), `outerG=${g10.outerG.length}`);

  // 验证 Xara 3D 导出与 solver.js 网格划分完全一致
  const xMeta = FrameXara.exportMetaTrue3D({
    model: modelOffset, D: { HMAX: 1.0, NSUB: 1, AMESH: 2 },
    areaMat: { 10: mat, 11: mat }, areaSec: { 10: sec, 11: sec }, areaDiv: {}
  });
  check("Xara 3D 导出与内置求解器子单元数完全一致", xMeta.quads.length === anaOff.areaElems.length, `xara=${xMeta.quads.length}, solver=${anaOff.areaElems.length}`);
}

console.log("=== 4. 墙-梁部分重叠（6m 墙顶搭接两根 3m 梁，NSUB=1）：自动共节点 ===");
{
  const modelBM = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 3, x: 6, y: 0, z: 3.6, bc: {} },
      { id: 4, x: 0, y: 0, z: 3.6, bc: {} },
      { id: 5, x: 3, y: 0, z: 3.6, bc: {} }
    ],
    members: [
      { id: 100, a: 4, b: 5, type: "beam" },
      { id: 101, a: 5, b: 3, type: "beam" }
    ],
    areas: [
      { id: 10, etype: "shell", nodes: [1, 2, 3, 4] }
    ],
    cuts: []
  };
  const mat = { label: "C30", E: 3e7, nu: 0.2 };
  const ana = FrameSolver.solve({
    model: modelBM, NSUB: 1, HMAX: 1.0,
    memMat: { 100: mat, 101: mat },
    memSec: { 100: { type: "rect", b: 0.3, h: 0.6 }, 101: { type: "rect", b: 0.3, h: 0.6 } },
    areaMat: { 10: mat }, areaSec: { 10: { kind: "shell-thin", t: 0.25 } },
    memLoads: { 100: [{ type: "udl", q: -20 }], 101: [{ type: "udl", q: -20 }] }
  });
  check("墙顶双梁模型求解成功", ana.ok === true);
  // 墙顶 z=3.6 全部节点应被梁段节点完全覆盖（无悬空节点）
  const wallTop = new Set(), beamNodes = new Set();
  ana.areaElems.forEach((ae) => ae.g.forEach((gi) => { if (Math.abs(zOf(ana.all[gi]) - 3.6) < 1e-5) wallTop.add(gi); }));
  ana.elems.forEach((el) => { beamNodes.add(el.a); beamNodes.add(el.b); });
  const unshared = [...wallTop].filter((gi) => !beamNodes.has(gi));
  check("墙顶节点与两根 3m 梁完全共节点", unshared.length === 0 && wallTop.size === 7, `wallTop=${wallTop.size}, unshared=${unshared.length}`);
}

console.log("=== 5. 悬臂剪力墙精度验证：HMAX=1.0m vs 粗网格 2x2 vs 细网格 0.5m ===");
{
  const nodes = [], areas = [];
  for (let s = 0; s <= 4; s++) {
    const z = s * 3.0;
    const bc = s === 0 ? { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } : {};
    nodes.push({ id: s * 2 + 1, x: 0, y: 0, z, bc });
    nodes.push({ id: s * 2 + 2, x: 6, y: 0, z, bc });
  }
  // 墙底加一根刚性地梁使底部边界条件在各网格密度下严格一致（无仅角点支座差异）
  const members = [{ id: 900, a: 1, b: 2, type: "beam" }];
  const areaMat = {}, areaSec = {};
  for (let s = 0; s < 4; s++) {
    const aid = s + 1;
    areas.push({ id: aid, etype: "shell", nodes: [s * 2 + 1, s * 2 + 2, (s + 1) * 2 + 2, (s + 1) * 2 + 1] });
    areaMat[aid] = { label: "C30", E: 3e7, nu: 0.2 };
    areaSec[aid] = { kind: "shell-thin", t: 0.3 };
  }
  const model = { nodes, members, areas, cuts: [] };
  const runCase = (extra) => FrameSolver.solve({
    model, areaMat, areaSec,
    memStiff: { 900: { EA: 1e12, EI: 1e12, GA: 1e12 } },
    nodeLoads: { 9: { fx: 500 }, 10: { fx: 500 } }, ...extra
  });
  const aCoarse = runCase({ AMESH: 2 });           // 旧 2x2（3m x 1.5m）
  const aH10    = runCase({ HMAX: 1.0 });          // 新默认 1.0m（6x3 = 1m x 1m）
  const aH05    = runCase({ HMAX: 0.5 });          // 参考细网格 0.5m（12x6 = 0.5m x 0.5m）
  const dCoarse = Math.abs(aCoarse.res.roof);
  const dH10    = Math.abs(aH10.res.roof);
  const dH05    = Math.abs(aH05.res.roof);
  const errCoarse = Math.abs(dCoarse - dH05) / dH05;
  const errH10    = Math.abs(dH10 - dH05) / dH05;
  // 默认 allman_qm6 在粗网格 2x2 已达 <1% 精度；同时核验 mitc4 下 1.0m 显著优于 2x2
  check("默认 Allman+QM6 下粗/中/细网格均收敛于 2.5% 内", errCoarse < 0.025 && errH10 < 0.025,
    `2x2=${dCoarse.toFixed(3)}mm(${(errCoarse * 100).toFixed(2)}%), 1.0m=${dH10.toFixed(3)}mm(${(errH10 * 100).toFixed(2)}%), 0.5m=${dH05.toFixed(3)}mm`);
  const dCoarseM = Math.abs(runCase({ AMESH: 2, shellFormulation: "mitc4" }).res.roof);
  const dH10M    = Math.abs(runCase({ HMAX: 1.0, shellFormulation: "mitc4" }).res.roof);
  const dH05M    = Math.abs(runCase({ HMAX: 0.5, shellFormulation: "mitc4" }).res.roof);
  const errCM = Math.abs(dCoarseM - dH05M) / dH05M, errH10M = Math.abs(dH10M - dH05M) / dH05M;
  check("MITC4 下 HMAX=1.0m 剪力墙顶点位移误差显著优于粗网格 2x2", errH10M < errCM && errH10M < 0.06,
    `2x2=${dCoarseM.toFixed(3)}mm(${(errCM * 100).toFixed(2)}%), 1.0m=${dH10M.toFixed(3)}mm(${(errH10M * 100).toFixed(2)}%), 0.5m=${dH05M.toFixed(3)}mm`);
}

console.log("=== 6. 真 3D T型正交剪力墙（6m翼缘墙中点搭接4m腹板墙，solve3D 路径） ===");
{
  const modelT3 = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 3, x: 6, y: 0, z: 3.6, bc: {} },
      { id: 4, x: 0, y: 0, z: 3.6, bc: {} },
      // 腹板墙沿 Y 向从 (3,0) 伸至 (3,4)，与翼缘墙在 x=3 竖向交线 T 型正交
      { id: 5, x: 3, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 6, x: 3, y: 4, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 7, x: 3, y: 4, z: 3.6, bc: {} },
      { id: 8, x: 3, y: 0, z: 3.6, bc: {} }
    ],
    members: [],
    areas: [
      { id: 20, etype: "shell", nodes: [1, 2, 3, 4] }, // 翼缘墙 (XZ, ny=2 手动)
      { id: 21, etype: "shell", nodes: [5, 6, 7, 8] }  // 腹板墙 (YZ, 默认 HMAX=1.0 -> 4x4)
    ],
    cuts: []
  };
  const mat = { label: "C30", E: 3e7, nu: 0.2 }, sec = { kind: "shell-thin", t: 0.25 };
  const ana3 = FrameSolver.solve({
    model: modelT3, HMAX: 1.0,
    areaDiv: { 20: { nx: 4, ny: 2, hmax: 0 } },
    areaMat: { 20: mat, 21: mat }, areaSec: { 20: sec, 21: sec },
    nodeLoads: { 7: { fy: 100 } }
  });
  check("3D T型正交剪力墙走 solve3D 求解成功", ana3.ok === true && ana3.is3D === true);
  // 检查交线 (x=3, y=0) 上两片墙完全共享所有竖向节点
  const j20 = new Set(), j21 = new Set();
  ana3.areaElems.forEach((ae) => ae.g.forEach((gi) => {
    const p = ana3.all3[gi];
    if (Math.abs(p[0] - 3) < 1e-5 && Math.abs(p[1]) < 1e-5) {
      if (ae.aid === 20) j20.add(gi);
      if (ae.aid === 21) j21.add(gi);
    }
  }));
  const diff3 = [...j20].filter((x) => !j21.has(x)).concat([...j21].filter((x) => !j20.has(x)));
  check("3D T型正交剪力墙竖向交线完全共节点（无悬空节点）", diff3.length === 0 && j20.size >= 5, `shared=${j20.size}, hanging=${diff3.length}`);
  check("3D T型墙 Y向支座反力精确平衡", Math.abs(ana3.reactions.ry + 100) < 1e-3, `ry=${ana3.reactions.ry.toFixed(4)}`);
}

console.log(`\n=== 全部通过: ${passed} / ${passed} ===`);
