/* FrameLab 后台计算 Web Worker（零主线程阻塞）
 * ----------------------------------------------------------------------------
 * 独立承载重计算任务：
 *   1. solveAllCases    —— 多工况稀疏 Skyline LDL^T 静力分析（一次分解，多工况复用）
 *   2. responseSpectrum —— 移频子空间迭代模态 + CQC / SRSS 反应谱（支持流式进度上报）
 *   3. runDesign        —— 全楼三区段包络配筋 + 柱双向 PMM + 10 章综合指标评估
 *   4. evaluateOverall  —— 10 章综合指标独立重算
 *
 * 支持即时取消（主线程调用 worker.terminate() 毫秒级打断重计算并拉起干净实例）。
 */
"use strict";

var _loaded = false;
function ensureScriptsLoaded() {
  if (_loaded) { return; }
  importScripts(
    "faer_wasm/framelab_faer_wasm.b64.js",
    "solver_wasm.js",
    "solver.js",
    "load_cases.js",
    "response_spectrum.js",
    "buckling_analysis.js",
    "column_pmm.js",
    "steel_toolbox.js",
    "second_order.js",
    "effective_length.js",
    "design.js",
    "overall_report.js"
  );
  _loaded = true;
}

self.onmessage = function (ev) {
  var msg = ev && ev.data;
  if (!msg || !msg.jobId) { return; }
  var jobId = msg.jobId;
  var kind = msg.kind;
  var payload = msg.payload || {};

  function postProgress(pct, detail) {
    try {
      self.postMessage({ type: "progress", jobId: jobId, kind: kind, pct: pct, detail: detail || "" });
    } catch (e) {}
  }

  (async function () {
  try {
    ensureScriptsLoaded();
    if (self.FrameSolver && payload.solverEngine) {
      self.FrameSolver.setSolverEngine(payload.solverEngine);
    }
    if (self.FrameSolver && payload.shellFormulation && self.FrameSolver.setShellFormulation) {
      self.FrameSolver.setShellFormulation(payload.shellFormulation);
    }
    if (self.FrameResponseSpectrum && payload.modalMethod && self.FrameResponseSpectrum.setModalMethod) {
      self.FrameResponseSpectrum.setModalMethod(payload.modalMethod);
    }
    if (self.FrameSolver && self.FrameSolver.getSolverEngine() === "faer_wasm" &&
        self.FrameSolverWasm && typeof self.FrameSolverWasm.init === "function" && !self.FrameSolverWasm.isReady()) {
      try { await self.FrameSolverWasm.init(); } catch (_) {}
    }
    var t0 = Date.now();
    var result = null;

    if (kind === "solveAllCases") {
      postProgress(4, "准备多工况与稀疏刚度阵...");
      var solved = self.FrameLoadCases.solveAllCases(
        self.FrameSolver.solve,
        payload.baseCtx,
        payload.loadCaseStore,
        Object.assign({}, payload.opts || {}, {
          solverMod: self.FrameSolver,
          onProgress: function (pct, detail) { postProgress(pct, detail); }
        })
      );
      postProgress(99, "整理多工况位移与内力结果...");
      result = solved;

    } else if (kind === "responseSpectrum") {
      var rsArgs = Object.assign({}, payload, {
        solver: self.FrameSolver,
        onProgress: function (pct, detail) { postProgress(pct, detail); }
      });
      result = self.FrameResponseSpectrum.run(rsArgs);

    } else if (kind === "bucklingAnalysis") {
      var bkArgs = Object.assign({}, payload, {
        solver: self.FrameSolver,
        onProgress: function (pct, detail) { postProgress(pct, detail); }
      });
      result = self.FrameBuckling.run(bkArgs);

    } else if (kind === "runDesign") {
      postProgress(5, "准备荷载组合与构件截面参数...");
      var designArgs = Object.assign({}, payload.designArgs || {}, {
        onProgress: function (pct, detail) { postProgress(pct, detail); }
      });
      var designRes = self.FrameDesign.runDesign(designArgs);
      var overallRes = null;
      if (payload.overallArgs && self.FrameOverallReport) {
        postProgress(90, "核算 10 章总体综合指标与七大比...");
        overallRes = self.FrameOverallReport.evaluate(
          Object.assign({}, payload.overallArgs, { designRes: designRes })
        );
      }
      postProgress(98, "生成全楼设计结果...");
      result = { designRes: designRes, overallRes: overallRes };

    } else if (kind === "evaluateOverall") {
      postProgress(30, "核算总体综合指标...");
      result = self.FrameOverallReport.evaluate(payload);

    } else {
      throw new Error("未知后台计算任务类型：" + kind);
    }

    var elapsedMs = Date.now() - t0;
    var ranSolver = (kind === "solveAllCases" || kind === "responseSpectrum" || kind === "bucklingAnalysis");
    var lastUsedEngine = (ranSolver && self.FrameSolver && self.FrameSolver.getLastUsedEngine)
      ? self.FrameSolver.getLastUsedEngine()
      : null;
    self.postMessage({ type: "done", jobId: jobId, kind: kind, result: result, elapsedMs: elapsedMs, lastUsedEngine: lastUsedEngine });
  } catch (err) {
    self.postMessage({
      type: "error",
      jobId: jobId,
      kind: kind,
      error: (err && err.message) ? err.message : String(err)
    });
  }
  })();
};
