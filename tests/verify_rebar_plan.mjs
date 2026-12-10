/* FrameLab 全楼平面配筋简图总览图专项验证（纯 Node 运行）
 * 覆盖：
 *   1. design.js planInfo 标准化输出（梁+抗扭腰筋、连梁+交叉斜筋、柱轴压比与角/边筋、墙 YBZ/GBZ、板双向配筋、钢构件）
 *   2. YJK 平面模式适配器（buildFloorRebarSceneFromYJK）：3层含剪力墙开洞连梁 + 经典传荷板 + 弹性壳板，
 *      验证 1F vs 3F 逐自然层独立结果（无跨层污染）、标准层多楼层最不利包络（含 @1F 控制层标记）
 *   3. 自由 3D 模型模式适配器（buildFloorRebarSceneFromModel + listModelStories）：
 *      剥离 storyMeta 模拟手工建模，验证自动标高聚类、全量梁/柱/墙/板/节点提取（彻底解决竖柱在平面切片中消失的问题）
 *   4. 柱四象限自动避让（pickColumnQuadrant）：角柱、边柱、十字中柱均自动落入最大净空象限
 *   5. Canvas2D 渲染器（drawFloorRebarPlan）：全 4 种设计模式（rebar / real / crack / info）、超限红字与节点核心区警示框
 *   6. 点击命中反查（hitTestRebarPlan）：精确命中柱、梁、剪力墙、楼板并返回 memberId / areaId
 *   7. 矢量 SVG 导出（exportFloorRebarSVG）与全楼多页可打印 HTML 导出（exportAllFloorsRebarHTML）
 * 运行：node tests/verify_rebar_plan.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

function loadLib(rel) {
  (0, eval)(readFileSync(path.join(ROOT, rel), "utf8")); // eslint-disable-line no-eval
}
loadLib("load_cases.js");
loadLib("solver.js");
loadLib("column_pmm.js");
loadLib("steel_toolbox.js");
loadLib("design.js");
loadLib("response_spectrum.js");
loadLib("overall_report.js");
loadLib("yjk_model.js");
loadLib("rebar_plan.js");

const {
  FrameSolver, FrameLoadCases, FrameDesign, FrameYJK, FrameRebarPlan
} = globalThis;

let nPass = 0, nFail = 0;
function check(name, cond, detail) {
  if (cond) { nPass++; console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

console.log("FrameLab 全楼平面配筋简图总览图专项验证");

// ==================== 构造公共 3 层 YJK 框剪模型（含开洞连梁 + 混合楼板 + 水平荷载） ====================
const yjk = FrameYJK.createDefaultProject({
  xSpacings: [6, 6],
  ySpacings: [5],
  stories: 3,
  firstHeight: 3.6,
  typicalHeight: 3.6,
  slabD: -5.0,
  slabL: -2.0,
  slabLoadMode: "twoWay"
});
const sf = yjk.stdFloors[0];
yjk.storyAssembly.forEach((st) => { st.stdFloorId = sf.id; });

// 左跨楼板保持 classic twoWay，右跨楼板改为 femShell（弹性壳板），测试双模式楼板同时展示
if (sf.slabs && sf.slabs.length >= 2) {
  sf.slabs[1].loadMode = "femShell";
}

// 沿 Y=0 左跨（X: 0->6）改设为剪力墙并开 1.8m×2.4m 门洞，自动生成墙肢 + 连梁
const n00 = FrameYJK.findOrAddStdNode(sf, 0, 0);
const n10 = FrameYJK.findOrAddStdNode(sf, 6, 0);
sf.beams = sf.beams.filter((b) => !((b.a === n00.id && b.b === n10.id) || (b.a === n10.id && b.b === n00.id)));
const wl = FrameYJK.addStdWall(sf, n00.id, n10.id, {
  t: 0.25, mat: { label: "C35", E: 3.15e7, nu: 0.2 }
});
FrameYJK.addWallOpening(sf, wl.id, { xOff: 2.1, zBot: 0, width: 1.8, height: 2.4 });

const compiled = FrameYJK.compile(yjk);
const { model, memMat, memSec, memRebar, memStiff, memDesignKind, areaMat, areaSec, areaRebar, compileMap } = compiled;

// 施加重力（来自 loadCaseStore.D / L）及顶部水平风/地震力，确保弯剪扭、柱轴压比、剪力墙均有充分受力
const caseStore = FrameLoadCases.normalizeStore(compiled.loadCaseStore);
const wxCase = { nodeLoads: {}, memLoads: {}, areaLoads: {} };
model.nodes.forEach((n) => {
  if (n.z > 0.1) {
    wxCase.nodeLoads[n.id] = { fx: 18 * (n.z / 3.6), fy: 0, fz: 0 };
  }
});
caseStore.Wx = wxCase;

const activeCases = ["D", "L", "Wx"];
const caseAnas = {};
for (const cid of activeCases) {
  const cLoads = caseStore[cid] || { nodeLoads: {}, memLoads: {}, areaLoads: {} };
  caseAnas[cid] = FrameSolver.solve({
    model, NSUB: 4, AMESH: 2,
    memMat, memSec, memStiff,
    areaMat, areaSec,
    nodeLoads: cLoads.nodeLoads,
    memLoads: cLoads.memLoads,
    areaLoads: cLoads.areaLoads
  });
}
const combos = FrameLoadCases.generateCombos(caseStore, { code: "GB50009" });
const designRes = FrameDesign.runDesign({
  model,
  ana: caseAnas.D,
  caseAnas,
  combos,
  memMat, memSec, memRebar, memDesignKind,
  areaMat, areaSec, areaRebar,
  codeConc: "GB50010",
  codeSteel: "GB50017",
  seismicId: "grade2",
  envId: "1"
});

// ==================== 1. design.js planInfo 标准化字段验证 ====================
console.log("\n## 1. design.js planInfo 标准化字段验证");
{
  const beamIds = Object.keys(designRes.members).filter((id) => {
    const r = designRes.members[id];
    return r && r.kind === "beam" && !r.isCouplingBeam;
  });
  const cplIds = Object.keys(designRes.members).filter((id) => {
    const r = designRes.members[id];
    return r && r.isCouplingBeam;
  });
  const colIds = Object.keys(designRes.members).filter((id) => {
    const r = designRes.members[id];
    return r && r.kind === "col";
  });
  const wallIds = Object.keys(designRes.areas || {}).filter((id) => designRes.areas[id].kind === "wall");
  const slabIds = Object.keys(designRes.areas || {}).filter((id) => designRes.areas[id].kind === "slab");

  const rBeam = designRes.members[beamIds[0]];
  const rCpl = designRes.members[cplIds[0]];
  const rCol = designRes.members[colIds[0]];
  const rWall = designRes.areas[wallIds[0]];
  const rSlab = designRes.areas[slabIds[0]];

  check("梁 planInfo 含 3 区段上/下铁面积、实配、箍筋、maxEta",
    !!(rBeam && rBeam.planInfo && Array.isArray(rBeam.planInfo.asTop3Cm2) && rBeam.planInfo.asTop3Cm2.length === 3 &&
       Array.isArray(rBeam.planInfo.asBot3Cm2) && rBeam.planInfo.gText && rBeam.planInfo.stirrupText && isFinite(rBeam.planInfo.maxEta)),
    rBeam && rBeam.planInfo ? `top=${rBeam.planInfo.asTop3Cm2.join("-")}, G=${rBeam.planInfo.gText}` : "missing");

  check("连梁 planInfo 标记 isCoupling=true 并输出剪压比",
    !!(rCpl && rCpl.planInfo && rCpl.planInfo.isCoupling === true && isFinite(rCpl.planInfo.couplingRatio)),
    rCpl && rCpl.planInfo ? `vRatio=${rCpl.planInfo.couplingRatio.toFixed(3)}, top=${rCpl.planInfo.asTop3Cm2.join("-")}` : "missing");

  check("柱 planInfo 含轴压比 muN/muNLim、总纵筋 asTotCm2、角筋/边筋、箍筋",
    !!(rCol && rCol.planInfo && isFinite(rCol.planInfo.muN) && rCol.planInfo.muNLim > 0 &&
       rCol.planInfo.asTotCm2 > 0 && rCol.planInfo.stirrupText),
    rCol && rCol.planInfo ? `Uc=${rCol.planInfo.muN.toFixed(3)}/${rCol.planInfo.muNLim}, As=${rCol.planInfo.asTotCm2}cm²` : "missing");

  check("剪力墙 planInfo 含边缘构件类型 YBZ/GBZ、水平/竖向分布筋、轴压比",
    !!(rWall && rWall.planInfo && (rWall.planInfo.edgeTag === "YBZ" || rWall.planInfo.edgeTag === "GBZ") &&
       rWall.planInfo.horizText && rWall.planInfo.vertText && isFinite(rWall.planInfo.muN)),
    rWall && rWall.planInfo ? `tag=${rWall.planInfo.edgeTag}, H=${rWall.planInfo.horizText}, Uc=${rWall.planInfo.muN.toFixed(3)}` : "missing");

  check("弹性壳楼板 planInfo 含 X/Y 向实配面积与配筋文字",
    !!(rSlab && rSlab.planInfo && rSlab.planInfo.asXcm2m > 0 && rSlab.planInfo.asYcm2m > 0 &&
       rSlab.planInfo.specXText && rSlab.planInfo.specYText),
    rSlab && rSlab.planInfo ? `X=${rSlab.planInfo.specXText}, Y=${rSlab.planInfo.specYText}` : "missing");

  // 独立验证弯剪扭明显受扭梁生成 waistText 与 torsionCm2
  const torTest = FrameDesign.designBeamTorsion({ type: "rect", b: 0.3, h: 0.6 }, "C30", "HRB400", 45, 140, "grade2");
  check("受扭梁弯剪扭计算生成抗扭纵筋与腰筋标注",
    !!(torTest && !torTest.isMinor && torTest.Astl > 0 && /N\d+/.test(torTest.waistText || "")),
    torTest ? `Astl=${(torTest.Astl / 100).toFixed(1)}cm², waist=${torTest.waistText}` : "missing");
}

// ==================== 2. YJK 平面模式适配器（逐自然层 + 标准层包络） ====================
console.log("\n## 2. YJK 平面模式适配器（1F vs 3F 隔离 & 标准层最不利包络）");
{
  const s1 = yjk.storyAssembly[0];
  const s3 = yjk.storyAssembly[2];
  const sc1F = FrameRebarPlan.buildFloorRebarSceneFromYJK(yjk, compileMap, model, designRes,
    { kind: "story", storyId: s1.id }, { memSec, areaSec });
  const sc3F = FrameRebarPlan.buildFloorRebarSceneFromYJK(yjk, compileMap, model, designRes,
    { kind: "story", storyId: s3.id }, { memSec, areaSec });
  const scEnv = FrameRebarPlan.buildFloorRebarSceneFromYJK(yjk, compileMap, model, designRes,
    { kind: "envelope", stdFloorId: sf.id }, { memSec, areaSec });

  check("1F YJK 平面场景包含轴网、普通梁、连梁、全量柱、剪力墙肢、混合楼板（femShell + classic）",
    sc1F.gridLines.length >= 4 && sc1F.beams.length >= 5 &&
    sc1F.beams.some((b) => b.isCoupling) && sc1F.columns.length >= 4 &&
    sc1F.walls.length === 2 && sc1F.slabs.length === 2,
    `grids=${sc1F.gridLines.length}, beams=${sc1F.beams.length}(LL=${sc1F.stats.coupling}), cols=${sc1F.columns.length}, walls=${sc1F.walls.length}, slabs=${sc1F.slabs.length}`);

  check("双模式楼板同时展示且均已完成全量配筋设计：femShell + classic twoWay 均含板底与支座负筋",
    sc1F.slabs.some((s) => s.loadMode === "femShell" && s.pi && s.pi.asBotXcm2m > 0 && s.pi.asTopLcm2m > 0) &&
    sc1F.slabs.some((s) => s.loadMode === "twoWay" && !s.areaId && s.pi && s.pi.asBotXcm2m > 0 && s.pi.asTopRcm2m > 0),
    sc1F.slabs.map((s) => `${s.label}:${s.loadMode}(底X=${s.pi && s.pi.asBotXcm2m},右负=${s.pi && s.pi.asTopRcm2m})`).join(", "));

  // 同一柱位（X=12, Y=5）在 1F 与 3F 轴压比应严格不同（1F > 3F，验证绝无跨层污染）
  const col1 = sc1F.columns.find((c) => Math.abs(c.x - 12) < 0.1 && Math.abs(c.y - 5) < 0.1);
  const col3 = sc3F.columns.find((c) => Math.abs(c.x - 12) < 0.1 && Math.abs(c.y - 5) < 0.1);
  const colE = scEnv.columns.find((c) => Math.abs(c.x - 12) < 0.1 && Math.abs(c.y - 5) < 0.1);
  check("1F 柱轴压比严格大于 3F 柱轴压比（逐自然层独立映射，无跨层串层）",
    !!(col1 && col3 && col1.pi && col3.pi && col1.pi.muN > col3.pi.muN * 1.5),
    col1 && col3 ? `1F Uc=${col1.pi.muN.toFixed(3)} vs 3F Uc=${col3.pi.muN.toFixed(3)}` : "missing");

  check("标准层包络自动取 1F~3F 最不利值并标注控制层 @1F",
    !!(colE && col1 && colE.pi && Math.abs(colE.pi.muN - col1.pi.muN) < 1e-4 && colE.ctrlStory === s1.name && scEnv.isEnvelope === true),
    colE ? `env Uc=${colE.pi.muN.toFixed(3)}, ctrl=@${colE.ctrlStory}` : "missing");
}

// ==================== 3. 自由 3D 模型模式适配器（无 storyMeta 自动标高聚类） ====================
console.log("\n## 3. 自由 3D 模型模式适配器（剥离 storyMeta + 竖柱零遗漏验证）");
{
  const freeModel = Object.assign({}, model, { storyMeta: null });
  const autoStories = FrameRebarPlan.listModelStories(freeModel);
  check("无 storyMeta 时自动按节点 Z 聚类识别 3 个楼层标高（3.6 / 7.2 / 10.8m）",
    autoStories.length === 3 &&
    Math.abs(autoStories[0].topElev - 3.6) < 0.05 &&
    Math.abs(autoStories[1].topElev - 7.2) < 0.05 &&
    Math.abs(autoStories[2].topElev - 10.8) < 0.05,
    autoStories.map((s) => `${s.name}@${s.topElev.toFixed(2)}`).join(", "));

  const sc2Free = FrameRebarPlan.buildFloorRebarSceneFromModel(freeModel, designRes, 7.2, { memSec, areaSec });
  check("自由 3D 模型 2F 平面提取全量梁、连梁、竖柱（零丢失）、剪力墙肢、壳楼板",
    sc2Free.beams.length >= 5 && sc2Free.columns.length >= 4 &&
    sc2Free.walls.length === 2 && sc2Free.slabs.length >= 1,
    `beams=${sc2Free.beams.length}, cols=${sc2Free.columns.length}, walls=${sc2Free.walls.length}, slabs=${sc2Free.slabs.length}`);
}

// ==================== 4. 柱四象限自动避让验证 ====================
console.log("\n## 4. 柱四象限自动避让算法（pickColumnQuadrant）");
{
  // 左下角柱：梁沿 +X (0) 与 +Y (+π/2)，屏幕坐标下 +X 是右、+Y 是上(-π/2)，故最大净空在 SW（dx=-1, dy=+1）
  const qCorner = FrameRebarPlan.pickColumnQuadrant({ x: 0, y: 0 }, [0, Math.PI / 2]);
  check("左下角柱（梁在 0° 和 +90°）自动选择 SW 象限避开两根相邻梁",
    qCorner && qCorner.dx === -1 && qCorner.dy === 1,
    qCorner ? `chosen=${qCorner.id} (dx=${qCorner.dx}, dy=${qCorner.dy})` : "missing");

  // 十字中柱（0°, 90°, 180°, 270°）：四象限均在对角 45° 净空处，应选 NE/NW/SE/SW 之一
  const qCross = FrameRebarPlan.pickColumnQuadrant({ x: 6, y: 5 }, [0, Math.PI / 2, Math.PI, -Math.PI / 2]);
  check("十字中柱自动落在 45° 对角净空象限",
    qCross && Math.abs(qCross.dx) === 1 && Math.abs(qCross.dy) === 1,
    qCross ? `chosen=${qCross.id}` : "missing");

  // 左边柱（梁沿 0°, +90°, -90°）：外侧为 NW/SW，绝不塞进内部 NE/SE 压盖梁端
  const qLeftEdge = FrameRebarPlan.pickColumnQuadrant({ x: 0, y: 5 }, [0, Math.PI / 2, -Math.PI / 2]);
  check("左边柱自动选择外侧开放象限（NW/SW），绝不压盖内部梁端",
    qLeftEdge && qLeftEdge.dx === -1,
    qLeftEdge ? `chosen=${qLeftEdge.id}` : "missing");

  // 竖向梁/墙统一字头朝左（-90°）：无论起点在上还是在下，规范角一律为 -π/2
  const caUp = FrameRebarPlan.canonicalLineAngle(100, 300, 100, 100);
  const caDown = FrameRebarPlan.canonicalLineAngle(100, 100, 100, 300);
  const caLeft = FrameRebarPlan.canonicalLineAngle(300, 100, 100, 100);
  check("竖向梁无论方向一律统一为 -90°（字头朝左），且反向时正确设置 flipped=true",
    Math.abs(caUp.ang + Math.PI / 2) < 1e-6 && caUp.flipped === false &&
    Math.abs(caDown.ang + Math.PI / 2) < 1e-6 && caDown.flipped === true &&
    Math.abs(caLeft.ang) < 1e-6 && caLeft.flipped === true,
    `up=(${(caUp.ang * 180 / Math.PI).toFixed(0)}°,flip=${caUp.flipped}), down=(${(caDown.ang * 180 / Math.PI).toFixed(0)}°,flip=${caDown.flipped})`);

  // 板与梁柱墙核互斥状态机验证
  const prevRef = { beams: true, columns: true, walls: true, joints: true };
  let lay = FrameRebarPlan.createDefaultLayers();
  const defOk = lay.beams && lay.columns && lay.walls && lay.joints && !lay.slabs;
  lay = FrameRebarPlan.toggleRebarLayer(lay, "slabs", prevRef);
  const slabOnOk = lay.slabs && !lay.beams && !lay.columns && !lay.walls && !lay.joints;
  lay = FrameRebarPlan.toggleRebarLayer(lay, "slabs", prevRef);
  const slabOffRestoreOk = !lay.slabs && lay.beams && lay.columns && lay.walls && lay.joints;
  lay = FrameRebarPlan.toggleRebarLayer(lay, "slabs", prevRef);
  lay = FrameRebarPlan.toggleRebarLayer(lay, "beams", prevRef);
  const beamFromSlabOk = !lay.slabs && lay.beams && !lay.columns && !lay.walls && !lay.joints;
  check("板与梁柱墙核互斥逻辑完备（默认板关 → 点板全关梁柱墙核 → 再点板恢复 → 板态点梁切梁关板）",
    defOk && slabOnOk && slabOffRestoreOk && beamFromSlabOk,
    `def=${defOk}, slabOn=${slabOnOk}, restore=${slabOffRestoreOk}, beamFromSlab=${beamFromSlabOk}`);
}

// ==================== 5. Canvas2D 渲染器 4 模式 + 超限红字警示验证 ====================
console.log("\n## 5. Canvas2D 渲染器全 4 模式与超限红字验证");
{
  function makeMockCtx() {
    const texts = [];
    const strokes = [];
    const fills = [];
    const rotations = [];
    let fillRectCount = 0;
    let fillCount = 0;
    const ctx = {
      fillStyle: "#000", strokeStyle: "#000", lineWidth: 1, font: "", textAlign: "left", textBaseline: "alphabetic",
      save() {}, restore() {}, translate() {}, scale() {},
      rotate(rad) { rotations.push(rad); },
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {}, rect() {},
      setLineDash() {},
      fill() { fillCount++; fills.push(this.fillStyle); },
      stroke() { strokes.push(this.strokeStyle); },
      fillRect() { fillRectCount++; },
      strokeRect() { strokes.push(this.strokeStyle); },
      strokeText() {},
      fillText(t, x, y) { texts.push({ text: String(t), color: this.fillStyle, x, y }); },
      measureText(t) { return { width: String(t).length * 6.5 }; }
    };
    return { ctx, texts, strokes, fills, rotations, get fillRectCount() { return fillRectCount; }, get fillCount() { return fillCount; } };
  }

  const sc1F = FrameRebarPlan.buildFloorRebarSceneFromYJK(yjk, compileMap, model, designRes,
    { kind: "story", storyId: yjk.storyAssembly[0].id }, { memSec, areaSec });
  // 注入一个人工超限梁与超限节点核心区，并翻转一根竖向梁起终点以验证竖向文字统一朝左
  if (sc1F.beams.length) {
    sc1F.beams[0] = Object.assign({}, sc1F.beams[0], {
      ok: false,
      pi: Object.assign({}, sc1F.beams[0].pi, { maxEta: 1.35, failTags: ["受弯超筋"], torsionCm2: 4.2, waistText: "N4Φ14" })
    });
  }
  const vBeamIdx = sc1F.beams.findIndex((b) => Math.abs(b.x1 - b.x2) < 0.05 && Math.abs(b.y1 - b.y2) > 1);
  if (vBeamIdx >= 0) {
    const vb = sc1F.beams[vBeamIdx];
    sc1F.beams[vBeamIdx] = Object.assign({}, vb, { x1: vb.x2, y1: vb.y2, x2: vb.x1, y2: vb.y1 });
  }
  sc1F.joints.push({
    nodeId: 1, x: 12, y: 5, ok: false, eta: 1.28, etaSec: 1.15, ctrlStory: "1F"
  });

  const tf = {
    toX: (x) => 120 + x * 60,
    toY: (y) => 520 - y * 60,
    bs: 60
  };

  // 默认模式（梁柱墙核开启、板互斥关闭）
  const mRebar = makeMockCtx();
  FrameRebarPlan.drawFloorRebarPlan(mRebar.ctx, sc1F, tf, { mode: "rebar", light: false, cw: 1000, ch: 660, showTitle: true });
  const joinedRebar = mRebar.texts.map((x) => x.text).join(" | ");
  const hasRedRebar = mRebar.texts.some((x) => /#ef4444|#dc2626/i.test(x.color));
  const hasWrongVertRot = mRebar.rotations.some((r) => r > Math.PI / 2 - 1e-3 || r < -Math.PI / 2 - 1e-3);
  check("rebar 模式输出梁3区段/箍筋G(cm²/100mm)/抗扭N/连梁LL/柱Uc与B-H/墙YBZ或GBZ/节点核心区红字且竖向无朝右旋转",
    /G0\.\d-0\.\d/.test(joinedRebar) && /N4\.2/.test(joinedRebar) && /LL /.test(joinedRebar) &&
    /Uc=/.test(joinedRebar) && /B\d+\.\d\/H\d+\.\d/.test(joinedRebar) &&
    /(YBZ|GBZ)/.test(joinedRebar) && /核✘1\.15/.test(joinedRebar) && hasRedRebar && !hasWrongVertRot,
    `texts=${mRebar.texts.length}, redHit=${hasRedRebar}, wrongVertRot=${hasWrongVertRot}`);

  // 验证中缩放（lod=1，bs=22）下所有梁（含正常绿梁）常态显示箍筋 G，且上下铁始终完整 3 数不折叠
  const tfLod1 = { toX: (x) => 100 + x * 22, toY: (y) => 360 - y * 22, bs: 22 };
  const mLod1 = makeMockCtx();
  FrameRebarPlan.drawFloorRebarPlan(mLod1.ctx, sc1F, tfLod1, {
    mode: "rebar", light: true, cw: 1000, ch: 660, showTitle: false,
    layers: { beams: true, columns: false, walls: false, slabs: false, joints: false, grids: false }
  });
  const gTextsLod1 = mLod1.texts.filter((x) => /G\d+\.\d-\d+\.\d/.test(x.text));
  const beamTextsCount = mLod1.texts.length;
  check("lod=1 中缩放下所有梁（含正常绿梁）均常态显示箍筋 G 且底筋完整三段不省略",
    gTextsLod1.length === sc1F.beams.length && beamTextsCount >= sc1F.beams.length * 3,
    `gCount=${gTextsLod1.length}/${sc1F.beams.length}, totalBeamTexts=${beamTextsCount}`);

  // 验证楼板专属配筋模式（点击「板」：仅显板底双向正筋+跨梁支座负筋，隐藏梁柱墙核配筋文字，保留结构几何骨架）
  const mSlabOnly = makeMockCtx();
  FrameRebarPlan.drawFloorRebarPlan(mSlabOnly.ctx, sc1F, tf, {
    mode: "rebar", light: true, cw: 1000, ch: 660, showTitle: true,
    layers: { beams: false, columns: false, walls: false, joints: false, slabs: true }
  });
  const joinedSlabOnly = mSlabOnly.texts.map((x) => x.text).join(" | ");
  const mergedSupports = FrameRebarPlan.collectMergedSlabSupports(sc1F.slabs);
  check("楼板模式全量显示板底双向正筋+公共支座去重负筋，且隐藏所有梁/柱/墙/核配筋文字",
    !/G0\./.test(joinedSlabOnly) && !/Uc=/.test(joinedSlabOnly) && !/(YBZ|GBZ)/.test(joinedSlabOnly) &&
    /楼板计算配筋简图/.test(joinedSlabOnly) && /h=120/.test(joinedSlabOnly) &&
    mergedSupports.length === 7 && mSlabOnly.fillRectCount >= sc1F.columns.length,
    `slabTexts=${mSlabOnly.texts.length}, mergedSupports=${mergedSupports.length}, colWireframes=${mSlabOnly.fillRectCount}`);

  const mSlabReal = makeMockCtx();
  FrameRebarPlan.drawFloorRebarPlan(mSlabReal.ctx, sc1F, tf, {
    mode: "real", light: true, cw: 1000, ch: 660, showTitle: false,
    layers: { beams: false, columns: false, walls: false, joints: false, slabs: true }
  });
  const joinedSlabReal = mSlabReal.texts.map((x) => x.text).join(" | ");
  check("楼板 real 模式输出双向底筋与四边支座实配规格（Φ/C/@）",
    /[ΦC]\d+@\d+/.test(joinedSlabReal) && mSlabReal.texts.length >= 10,
    `slabRealTexts=${mSlabReal.texts.length}`);

  // 验证超限楼板在点选状态与未选中状态有明确视觉区分（蓝底+蓝实框+红虚警示边）
  const scFailSlab = Object.assign({}, sc1F, {
    slabs: sc1F.slabs.map((s, idx) => idx === 0 ? Object.assign({}, s, { ok: false }) : s)
  });
  const failTarget = scFailSlab.slabs[0];
  const mFailUnsel = makeMockCtx();
  FrameRebarPlan.drawFloorRebarPlan(mFailUnsel.ctx, scFailSlab, tf, {
    mode: "rebar", light: true, cw: 1000, ch: 660, showTitle: false,
    layers: { beams: false, columns: false, walls: false, joints: false, slabs: true, grids: false }
  });
  const mFailSel = makeMockCtx();
  FrameRebarPlan.drawFloorRebarPlan(mFailSel.ctx, scFailSlab, tf, {
    mode: "rebar", light: true, cw: 1000, ch: 660, showTitle: false,
    selAreaId: failTarget.areaId, selSlabId: failTarget.yjkSlabId,
    layers: { beams: false, columns: false, walls: false, joints: false, slabs: true, grids: false }
  });
  const unselHasBlueFill = mFailUnsel.fills.some((f) => /37,99,235/i.test(f));
  const selHasBlueFill = mFailSel.fills.some((f) => /37,99,235/i.test(f));
  const selHasBlueStroke = mFailSel.strokes.some((st) => /#2563eb/i.test(st));
  const selHasRedStroke = mFailSel.strokes.some((st) => /#ef4444/i.test(st));
  check("超限楼板被选中时以蓝底+蓝实框明确区分于未选中红底状态，并保留红色超限警示",
    !unselHasBlueFill && selHasBlueFill && selHasBlueStroke && selHasRedStroke,
    `unselBlue=${unselHasBlueFill}, selBlueFill=${selHasBlueFill}, selBlueStroke=${selHasBlueStroke}, selRedWarn=${selHasRedStroke}`);

  const svgSlabOnly = FrameRebarPlan.exportFloorRebarSVG(sc1F, {
    mode: "rebar",
    layers: { beams: false, walls: false, columns: false, slabs: true, joints: false }
  });
  check("SVG 楼板模式导出含板底与支座负筋折线符号、楼板图例且无梁柱墙配筋文字",
    svgSlabOnly.includes("<polyline ") && svgSlabOnly.includes("楼板配筋简图") &&
    !svgSlabOnly.includes("Uc=") && !svgSlabOnly.includes("NaN"),
    `polylines=${(svgSlabOnly.match(/<polyline /g) || []).length}`);

  // 验证图层开关（关闭梁/柱/墙/板/核后仅隐藏钢筋标注，几何构件保留绘制）

  const mGeomOnly = makeMockCtx();
  FrameRebarPlan.drawFloorRebarPlan(mGeomOnly.ctx, sc1F, tf, {
    mode: "rebar", light: true, cw: 1000, ch: 660, showTitle: false,
    layers: { grids: false, beams: false, walls: false, columns: false, slabs: false, joints: false }
  });
  check("关闭全部配筋图层后仅隐藏钢筋文字，梁/柱/墙/板几何构件仍完整保留绘制",
    mGeomOnly.texts.length === 0 &&
    mGeomOnly.fillRectCount === sc1F.columns.length &&
    mGeomOnly.strokes.length >= sc1F.beams.length + sc1F.walls.length &&
    mGeomOnly.fillCount >= sc1F.slabs.length,
    `texts=${mGeomOnly.texts.length}, colRects=${mGeomOnly.fillRectCount}, strokes=${mGeomOnly.strokes.length}, fills=${mGeomOnly.fillCount}`);

  const svgGeomOnly = FrameRebarPlan.exportFloorRebarSVG(sc1F, {
    mode: "rebar",
    layers: { grids: false, beams: false, walls: false, columns: false, slabs: false, joints: false }
  });
  check("SVG 导出关闭全部配筋图层后保留柱/梁/墙/板几何图元，隐藏钢筋文字",
    (svgGeomOnly.match(/class="lbl"/g) || []).length === 0 &&
    (svgGeomOnly.match(/<polygon /g) || []).length === sc1F.slabs.length &&
    (svgGeomOnly.match(/<line /g) || []).length === sc1F.beams.length + sc1F.walls.length &&
    (svgGeomOnly.match(/<rect /g) || []).length >= sc1F.columns.length + 1,
    `lbls=${(svgGeomOnly.match(/class="lbl"/g) || []).length}, svgLen=${svgGeomOnly.length}`);

  const mReal = makeMockCtx();
  FrameRebarPlan.drawFloorRebarPlan(mReal.ctx, sc1F, tf, { mode: "real", light: true, cw: 1000, ch: 660, showTitle: true });
  const joinedReal = mReal.texts.map((x) => x.text).join(" | ");
  check("real 模式输出实配钢筋规格（含 Φ/C/@ 与抗扭腰筋 N4Φ14）",
    /[ΦC]\d+/.test(joinedReal) && /@/.test(joinedReal) && /N4Φ14/.test(joinedReal),
    `texts=${mReal.texts.length}`);

  const mCrack = makeMockCtx();
  FrameRebarPlan.drawFloorRebarPlan(mCrack.ctx, sc1F, tf, { mode: "crack", light: false, cw: 1000, ch: 660, showTitle: true });
  const joinedCrack = mCrack.texts.map((x) => x.text).join(" | ");
  check("crack 模式输出挠度与裂缝（f= / w=）",
    /f=/.test(joinedCrack) && /w=/.test(joinedCrack),
    `texts=${mCrack.texts.length}`);

  const mInfo = makeMockCtx();
  FrameRebarPlan.drawFloorRebarPlan(mInfo.ctx, sc1F, tf, { mode: "info", light: false, cw: 1000, ch: 660, showTitle: true });
  const joinedInfo = mInfo.texts.map((x) => x.text).join(" | ");
  check("info 模式输出验算结论（✔ / ✘ 与超限原因）",
    /✔/.test(joinedInfo) && /✘/.test(joinedInfo) && /受弯超筋/.test(joinedInfo),
    `texts=${mInfo.texts.length}`);

  // ==================== 6. 点击命中反查（hitTestRebarPlan） ====================
  console.log("\n## 6. 平面配筋简图点击命中反查（hitTestRebarPlan）");
  const targetCol = sc1F.columns[0];
  const hitCol = FrameRebarPlan.hitTestRebarPlan(sc1F, tf, tf.toX(targetCol.x), tf.toY(targetCol.y));
  check("点击柱位置精确命中对应柱 memberId",
    !!(hitCol && hitCol.kind === "col" && hitCol.memberId === targetCol.memberId),
    hitCol ? `kind=${hitCol.kind}, mid=${hitCol.memberId}` : "miss");

  const targetBeam = sc1F.beams.find((b) => !b.isCoupling);
  const bMx = 0.5 * (targetBeam.x1 + targetBeam.x2), bMy = 0.5 * (targetBeam.y1 + targetBeam.y2);
  const hitBeam = FrameRebarPlan.hitTestRebarPlan(sc1F, tf, tf.toX(bMx), tf.toY(bMy));
  check("点击梁中点精确命中对应梁 memberId",
    !!(hitBeam && hitBeam.kind === "beam" && hitBeam.memberId === targetBeam.memberId),
    hitBeam ? `kind=${hitBeam.kind}, mid=${hitBeam.memberId}` : "miss");

  const targetWall = sc1F.walls[0];
  const wMx = 0.5 * (targetWall.x1 + targetWall.x2), wMy = 0.5 * (targetWall.y1 + targetWall.y2);
  const hitWall = FrameRebarPlan.hitTestRebarPlan(sc1F, tf, tf.toX(wMx), tf.toY(wMy));
  check("点击剪力墙中点精确命中对应墙 areaId",
    !!(hitWall && hitWall.kind === "wall" && hitWall.areaId === targetWall.areaId),
    hitWall ? `kind=${hitWall.kind}, aid=${hitWall.areaId}` : "miss");

  const targetSlab = sc1F.slabs.find((s) => s.areaId != null);
  const hitSlab = FrameRebarPlan.hitTestRebarPlan(sc1F, tf, tf.toX(targetSlab.cx), tf.toY(targetSlab.cy));
  check("点击楼板中心精确命中对应楼板 areaId",
    !!(hitSlab && hitSlab.kind === "slab" && hitSlab.areaId === targetSlab.areaId),
    hitSlab ? `kind=${hitSlab.kind}, aid=${hitSlab.areaId}` : "miss");

  const classicSlab = sc1F.slabs.find((s) => !s.areaId && s.yjkSlabId);
  const hitClassic = FrameRebarPlan.hitTestRebarPlan(sc1F, tf, tf.toX(classicSlab.cx), tf.toY(classicSlab.cy), { slabs: true, beams: false, columns: false, walls: false });
  const hitHiddenBeam = FrameRebarPlan.hitTestRebarPlan(sc1F, tf, tf.toX(bMx), tf.toY(bMy), { slabs: true, beams: false, columns: false, walls: false });
  check("楼板图层模式下点击经典导荷板精确命中 yjkSlabId，且不误命中已隐藏的梁",
    !!(hitClassic && hitClassic.kind === "slab" && hitClassic.yjkSlabId === classicSlab.yjkSlabId) &&
    !(hitHiddenBeam && hitHiddenBeam.kind === "beam"),
    hitClassic ? `yjkSlabId=${hitClassic.yjkSlabId}` : "miss");

  // ==================== 7. 矢量 SVG 与全楼多页打印 HTML 导出 ====================
  console.log("\n## 7. 矢量 SVG 与全楼多页可打印 HTML 导出");
  const svg1 = FrameRebarPlan.exportFloorRebarSVG(sc1F, { mode: "rebar" });
  check("单层导出 SVG 结构合法、含轴网/旋转文字/图例且无 NaN/undefined",
    svg1.startsWith("<svg ") && svg1.trim().endsWith("</svg>") &&
    svg1.includes("rotate(") && svg1.includes("图例") &&
    !svg1.includes("NaN") && !svg1.includes("undefined"),
    `length=${svg1.length} chars`);

  const allScenes = yjk.storyAssembly.map((st) =>
    FrameRebarPlan.buildFloorRebarSceneFromYJK(yjk, compileMap, model, designRes,
      { kind: "story", storyId: st.id }, { memSec, areaSec })
  );
  const printHtml = FrameRebarPlan.exportAllFloorsRebarHTML(allScenes, { projectName: "3层框剪测试工程", mode: "rebar" });
  const svgCount = (printHtml.match(/<svg /g) || []).length;
  check("全楼打印 HTML 包含全部 3 层矢量 SVG、@media print 分页样式且无 NaN/undefined",
    printHtml.includes("<!DOCTYPE html>") && printHtml.includes("@media print") &&
    printHtml.includes("page-break-after") && svgCount === 3 &&
    !printHtml.includes("NaN") && !printHtml.includes("undefined"),
    `pages=${svgCount}, length=${printHtml.length} chars`);
}

console.log(`\n汇总：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) { process.exit(1); }
