/* FrameLab 异步计算调度客户端（Web Worker + file:// 自动降级 + 任务取消 + 智能规模判定）
 * ----------------------------------------------------------------------------
 * 对外接口（window.FrameCompute）：
 *   run(kind, payload, opts) -> Promise<result>   （异步提交重计算，支持进度回调与自动取消同槽位旧任务）
 *   cancelSlot(slot)                              （立即取消某类任务；Worker 模式下立刻 terminate 中断 CPU）
 *   cancelAll()                                   （取消全部进行中任务）
 *   onStatus(fn)                                  （订阅任务状态/进度，驱动非阻塞进度浮条）
 *   estimateDof(model, dim, NSUB, AMESH)          （O(1) 估算分析自由度，供智能自动/手动计算判定）
 *   shouldAutoSolve(model, dim, autoMode, NSUB, AMESH)
 *   getBackend()                                  （"worker" | "async-fallback"）
 */
(function (global) {
  "use strict";

  var VERSION = "1.0.0";
  var _jobSeq = 0;
  var _worker = null;
  var _workerFailed = false;
  var _activeJob = null; // { jobId, slot, kind, label, startedAt, pct, detail, resolve, reject, onProgress }
  var _queue = [];       // 同时间 Worker 串行执行，避免多任务抢占内存；新同槽任务自动替换旧排队任务
  var _listeners = [];
  var _timerHandle = null;

  var KIND_LABELS = {
    solveAllCases: "多工况静力分析",
    responseSpectrum: "振型分解反应谱",
    bucklingAnalysis: "弹性特征值屈曲",
    runDesign: "规范配筋与综合指标设计",
    evaluateOverall: "总体综合指标核算"
  };

  function canUseWorker() {
    if (_workerFailed) { return false; }
    if (typeof Worker !== "function") { return false; }
    try {
      if (global.location && global.location.protocol === "file:") {
        // Chrome/Edge 在 file:// 协议下会拒绝外部脚本 Worker，自动走主线程异步让帧降级
        return false;
      }
    } catch (e) {}
    return true;
  }

  function getBackend() {
    return canUseWorker() ? "worker" : "async-fallback";
  }

  function emitStatus() {
    var st = _activeJob ? {
      busy: true,
      jobId: _activeJob.jobId,
      slot: _activeJob.slot,
      kind: _activeJob.kind,
      label: _activeJob.label,
      pct: _activeJob.pct || 0,
      detail: _activeJob.detail || "",
      elapsedMs: Date.now() - _activeJob.startedAt,
      queued: _queue.length,
      backend: getBackend()
    } : {
      busy: false,
      jobId: 0,
      slot: "",
      kind: "",
      label: "",
      pct: 0,
      detail: "",
      elapsedMs: 0,
      queued: 0,
      backend: getBackend()
    };
    _listeners.forEach(function (fn) { try { fn(st); } catch (e) {} });
  }

  function startElapsedTicker() {
    if (_timerHandle) { return; }
    _timerHandle = setInterval(function () {
      if (!_activeJob) { stopElapsedTicker(); return; }
      emitStatus();
    }, 150);
  }
  function stopElapsedTicker() {
    if (_timerHandle) { clearInterval(_timerHandle); _timerHandle = null; }
  }

  function ensureWorker() {
    if (_worker) { return _worker; }
    if (!canUseWorker()) { return null; }
    try {
      var w = new Worker("compute_worker.js");
      w.onmessage = function (ev) {
        var msg = ev && ev.data;
        if (!msg || !_activeJob || msg.jobId !== _activeJob.jobId) { return; }
        if (msg.type === "progress") {
          _activeJob.pct = Math.max(0, Math.min(100, msg.pct || 0));
          _activeJob.detail = msg.detail || "";
          if (_activeJob.onProgress) { try { _activeJob.onProgress(_activeJob.pct, _activeJob.detail); } catch (e) {} }
          emitStatus();
          return;
        }
        var doneJob = _activeJob;
        _activeJob = null;
        if (msg.type === "done") {
          if (msg.lastUsedEngine && global.FrameSolver && typeof global.FrameSolver.setLastUsedEngine === "function") {
            global.FrameSolver.setLastUsedEngine(msg.lastUsedEngine);
          }
          doneJob.resolve({ result: msg.result, elapsedMs: msg.elapsedMs || (Date.now() - doneJob.startedAt), backend: "worker" });
        } else {
          doneJob.reject(new Error(msg.error || "后台计算失败"));
        }
        pumpQueue();
      };
      w.onerror = function (err) {
        // Worker 脚本加载失败（例如受限沙盒/离线打包）时平滑降级为异步分片执行，不丢当前任务
        _workerFailed = true;
        try { w.terminate(); } catch (e) {}
        _worker = null;
        if (_activeJob) {
          var retryJob = _activeJob;
          _activeJob = null;
          runJobLocalAsync(retryJob);
        } else {
          pumpQueue();
        }
      };
      _worker = w;
      return w;
    } catch (e) {
      _workerFailed = true;
      return null;
    }
  }

  function resetWorker() {
    if (_worker) {
      try { _worker.terminate(); } catch (e) {}
      _worker = null;
    }
  }

  // 主线程异步让帧降级（用于 file:// 双击打开或无 Worker 环境；执行前先让出一帧渲染进度条）
  function runJobLocalAsync(job) {
    _activeJob = job;
    job.pct = 8;
    job.detail = "准备计算...";
    emitStatus();
    startElapsedTicker();

    setTimeout(function () {
      if (!_activeJob || _activeJob.jobId !== job.jobId || job.cancelled) { return; }
      var t0 = Date.now();
      var onProg = function (pct, detail) {
        if (_activeJob && _activeJob.jobId === job.jobId && !job.cancelled) {
          _activeJob.pct = Math.max(0, Math.min(100, pct || 0));
          _activeJob.detail = detail || "";
          if (job.onProgress) { try { job.onProgress(_activeJob.pct, detail); } catch (e) {} }
          emitStatus();
        }
      };
      var isCancelledFn = function () {
        return !!job.cancelled || !_activeJob || _activeJob.jobId !== job.jobId;
      };
      function finishOk(result) {
        if (!_activeJob || _activeJob.jobId !== job.jobId || job.cancelled) { return; }
        _activeJob = null;
        job.resolve({ result: result, elapsedMs: Date.now() - t0, backend: "async-fallback" });
        pumpQueue();
      }
      function finishErr(err) {
        if (_activeJob && _activeJob.jobId === job.jobId) {
          _activeJob = null;
          job.reject(err);
          pumpQueue();
        }
      }
      try {
        var kind = job.kind, payload = job.payload || {};
        if (kind === "solveAllCases") {
          if (global.FrameLoadCases && typeof global.FrameLoadCases.solveAllCasesAsync === "function") {
            global.FrameLoadCases.solveAllCasesAsync(
              global.FrameSolver.solve,
              payload.baseCtx,
              payload.loadCaseStore,
              Object.assign({}, payload.opts || {}, {
                solverMod: global.FrameSolver,
                onProgress: onProg,
                isCancelled: isCancelledFn
              })
            ).then(finishOk, finishErr);
            return;
          }
          finishOk(global.FrameLoadCases.solveAllCases(
            global.FrameSolver.solve,
            payload.baseCtx,
            payload.loadCaseStore,
            Object.assign({}, payload.opts || {}, { solverMod: global.FrameSolver, onProgress: onProg })
          ));
        } else if (kind === "responseSpectrum") {
          finishOk(global.FrameResponseSpectrum.run(
            Object.assign({}, payload, { solver: global.FrameSolver, onProgress: onProg })
          ));
        } else if (kind === "bucklingAnalysis") {
          finishOk(global.FrameBuckling.run(
            Object.assign({}, payload, { solver: global.FrameSolver, onProgress: onProg })
          ));
        } else if (kind === "runDesign") {
          var dRes = global.FrameDesign.runDesign(Object.assign({}, payload.designArgs || {}, { onProgress: onProg }));
          var oRes = (payload.overallArgs && global.FrameOverallReport)
            ? global.FrameOverallReport.evaluate(Object.assign({}, payload.overallArgs, { designRes: dRes }))
            : null;
          finishOk({ designRes: dRes, overallRes: oRes });
        } else if (kind === "evaluateOverall") {
          finishOk(global.FrameOverallReport.evaluate(payload));
        } else {
          throw new Error("未知计算任务：" + kind);
        }
      } catch (err) {
        finishErr(err);
      }
    }, 16);
  }

  function pumpQueue() {
    if (_activeJob) { return; }
    if (!_queue.length) {
      stopElapsedTicker();
      emitStatus();
      return;
    }
    var nextJob = _queue.shift();
    var w = ensureWorker();
    if (!w) {
      runJobLocalAsync(nextJob);
      return;
    }
    _activeJob = nextJob;
    _activeJob.pct = 5;
    _activeJob.detail = "已派发至后台线程...";
    emitStatus();
    startElapsedTicker();
    try {
      var _pEng = Object.assign({}, nextJob.payload, {
        solverEngine: (global.FrameSolver && global.FrameSolver.getSolverEngine) ? global.FrameSolver.getSolverEngine() : 'faer_wasm',
        shellFormulation: (global.FrameSolver && global.FrameSolver.getShellFormulation) ? global.FrameSolver.getShellFormulation() : 'allman_qm6',
        modalMethod: (global.FrameResponseSpectrum && global.FrameResponseSpectrum.getModalMethod) ? global.FrameResponseSpectrum.getModalMethod() : 'ritz'
      });
      w.postMessage({ jobId: nextJob.jobId, kind: nextJob.kind, payload: _pEng });
    } catch (err) {
      // 若 payload 含不可克隆字段或 Worker 异常，自动降级本地异步
      _activeJob = null;
      runJobLocalAsync(nextJob);
    }
  }

  function makeCancelErr(slot) {
    var e = new Error("已取消计算");
    e.cancelled = true;
    e.slot = slot || "";
    return e;
  }

  function cancelSlot(slot) {
    // 清理队列中同槽位任务
    var kept = [];
    for (var i = 0; i < _queue.length; i++) {
      if (!slot || _queue[i].slot === slot) {
        _queue[i].reject(makeCancelErr(_queue[i].slot));
      } else {
        kept.push(_queue[i]);
      }
    }
    _queue = kept;

    // 若当前正在运行的是该槽位任务，立即终止 Worker 释放 CPU！
    if (_activeJob && (!slot || _activeJob.slot === slot)) {
      var killed = _activeJob;
      killed.cancelled = true;
      _activeJob = null;
      resetWorker();
      killed.reject(makeCancelErr(killed.slot));
      pumpQueue();
    } else {
      emitStatus();
    }
  }

  function cancelAll() {
    cancelSlot(null);
    if (global.FrameLabBackend && typeof global.FrameLabBackend.cancelActive === "function") {
      try { global.FrameLabBackend.cancelActive(); } catch (_) {}
    }
  }

  function run(kind, payload, opts) {
    opts = opts || {};
    var slot = opts.slot || kind;
    var replaceSameSlot = opts.replace !== false;
    if (replaceSameSlot) {
      cancelSlot(slot);
    }
    var jobId = ++_jobSeq;
    var label = opts.label || KIND_LABELS[kind] || kind;
    return new Promise(function (resolve, reject) {
      var job = {
        jobId: jobId,
        slot: slot,
        kind: kind,
        label: label,
        payload: payload,
        startedAt: Date.now(),
        pct: 0,
        detail: "排队等待中...",
        onProgress: typeof opts.onProgress === "function" ? opts.onProgress : null,
        resolve: resolve,
        reject: reject
      };
      _queue.push(job);
      pumpQueue();
    });
  }

  function onStatus(fn) {
    if (typeof fn === "function") { _listeners.push(fn); }
    return function unsubscribe() {
      var idx = _listeners.indexOf(fn);
      if (idx >= 0) { _listeners.splice(idx, 1); }
    };
  }

  // O(1) 估算核心结构自由度（经链凝聚后，主要取决于几何节点与壳细分节点；自动排除导荷板并识别单面 areaDiv 覆写）
  function estimateDof(model, dim, NSUB, AMESH, HMAX, areaDiv) {
    if (!model) { return 0; }
    var is3D = (dim === "3d") || (model.nodes || []).some(function (n) { return Math.abs(n.y || 0) > 1e-9; });
    var st = is3D ? 6 : 3;
    var nNodes = (model.nodes || []).length;
    var feAreas = (model.areas || []).filter(function (a) { return a && a.etype !== "slab"; });
    var am = Math.max(1, Number(AMESH) || 2);
    var gH = (HMAX != null && isFinite(Number(HMAX))) ? Number(HMAX) : 0;
    var aDiv = (areaDiv && typeof areaDiv === "object") ? areaDiv : null;
    var areaExtra = 0;
    if (feAreas.length > 0) {
      var nMap = {};
      (model.nodes || []).forEach(function (n) { nMap[n.id] = n; });
      var d3 = function (p, q) { return Math.hypot(q.x - p.x, (q.y || 0) - (p.y || 0), (isFinite(q.z) ? q.z : 0) - (isFinite(p.z) ? p.z : 0)); };
      feAreas.forEach(function (a) {
        var ov = aDiv ? aDiv[a.id] : null;
        var hUse = (ov && ov.hmax > 0) ? Number(ov.hmax) : ((!ov || !(ov.nx > 0 || ov.ny > 0)) && gH > 0 ? gH : 0);
        var pts = (a.nodes || []).map(function (id) { return nMap[id]; }).filter(Boolean);
        if (pts.length >= 4) {
          var nx, ny;
          if (hUse > 0) {
            var lu = Math.max(d3(pts[0], pts[1]), d3(pts[3], pts[2]));
            var lv = Math.max(d3(pts[1], pts[2]), d3(pts[0], pts[3]));
            nx = Math.min(50, Math.max((ov && ov.nx > 0) ? ov.nx : 1, Math.ceil(lu / hUse)));
            ny = Math.min(50, Math.max((ov && ov.ny > 0) ? ov.ny : 1, Math.ceil(lv / hUse)));
          } else if (ov && (ov.nx > 0 || ov.ny > 0)) {
            nx = Math.min(50, Math.max(1, ov.nx > 0 ? ov.nx : am));
            ny = Math.min(50, Math.max(1, ov.ny > 0 ? ov.ny : am));
          } else {
            nx = am; ny = am;
          }
          areaExtra += Math.max(0, (nx + 1) * (ny + 1) - 4);
        } else {
          var nt = am;
          if (ov && (ov.nx > 0 || ov.ny > 0)) { nt = Math.max(ov.nx || 1, ov.ny || 1); }
          areaExtra += Math.max(0, Math.round((nt + 1) * (nt + 2) / 2) - 3);
        }
      });
    }
    var coreDof = (nNodes + areaExtra) * st;
    var nSub = Math.max(1, Number(NSUB) || 1);
    var rawDof = (nNodes + (model.members || []).length * Math.max(0, nSub - 1) + areaExtra) * st;
    return { coreDof: coreDof, rawDof: rawDof, is3D: is3D };
  }

  // 智能计算策略：
  //   "auto"   —— 始终编辑后自动重算
  //   "manual" —— 编辑时不自动重算，仅标脏待点「计算」
  //   "smart"  —— 核心自由度 <= 900 且总自由度 <= 4500 时自动重算，中大模型切为标脏按需算（保证 60fps 建模）
  function _isBackendEngineSelected() {
    try {
      var el = global.document && global.document.getElementById("sel-solver-engine");
      var v = el ? el.value : "";
      return v === "opensees" || v === "opensees_umfpack" || v === "faer_native";
    } catch (_) { return false; }
  }

  function shouldAutoSolve(model, dim, autoMode, NSUB, AMESH, HMAX, areaDiv) {
    if (_isBackendEngineSelected()) { return false; }
    var mode = autoMode || "smart";
    if (mode === "auto") { return true; }
    if (mode === "manual") { return false; }
    var est = estimateDof(model, dim, NSUB, AMESH, HMAX, areaDiv);
    return est.coreDof <= 900 && est.rawDof <= 4500;
  }

  var api = {
    version: VERSION,
    run: run,
    cancelSlot: cancelSlot,
    cancelAll: cancelAll,
    onStatus: onStatus,
    getBackend: getBackend,
    estimateDof: estimateDof,
    shouldAutoSolve: shouldAutoSolve,
    isBusy: function () { return !!_activeJob; }
  };



  // Phase 3/4 后端引擎（OpenSees Mumps+AMD / UmfPack+AMD / faer 64位原生后端）无侵入集成
  (function initBackendEnginesUI() {
    if (!global.document) { return; }
    var _activeBackendCancel = null;
    var _remoteStore = null;

    function ensureResultStoreScript(cb) {
      if (global.FrameResultStore) { cb(global.FrameResultStore); return; }
      var sc = global.document.createElement("script");
      sc.src = "result_store.js";
      sc.onload = function () { cb(global.FrameResultStore || null); };
      sc.onerror = function () { cb(null); };
      (global.document.head || global.document.body || global.document.documentElement).appendChild(sc);
    }

    function getRemoteStore() {
      if (!_remoteStore && global.FrameResultStore) {
        var baseUrl = (global.FrameXara && global.FrameXara.getServerUrl) ? global.FrameXara.getServerUrl() : "http://127.0.0.1:8007";
        _remoteStore = global.FrameResultStore.createRemoteStore(baseUrl);
      }
      return _remoteStore;
    }

    function badgeLabelFor(eng) {
      if (eng === "faer_native") { return "faer 原生后端"; }
      if (eng === "opensees_umfpack") { return "OpenSees UmfPack+AMD"; }
      return "OpenSees Mumps+AMD";
    }

    global.FrameLabBackend = {
      getStore: getRemoteStore,
      cancelActive: function () {
        if (_activeBackendCancel) { try { _activeBackendCancel(); } catch (_) {} _activeBackendCancel = null; }
      },
      runFromUI: function (engine) {
        ensureResultStoreScript(async function (frs) {
          var badge = global.document.getElementById("rib-solver-badge");
          var store = frs ? getRemoteStore() : null;
          var projName = (global.FrameLab && global.FrameLab.getProjectName) ? (global.FrameLab.getProjectName() || "default") : "default";
          if (!store) {
            if (engine === "opensees" && global.FrameXara && global.FrameXara.runFromUI) { global.FrameXara.runFromUI(); }
            return;
          }
          var engDisp = badgeLabelFor(engine);
          try {
            var health = await store.probeHealth();
            if (!health || !health.jobs_api) {
              if (engine === "opensees" && global.FrameXara && global.FrameXara.runFromUI) { global.FrameXara.runFromUI(); return; }
              throw new Error("后端服务不支持 v2 异步作业接口");
            }
            if (engine === "faer_native" && !health.native_faer_ready) {
              throw new Error("64位原生 faer 动态库未编译，请先运行 native_solver/build_native.bat");
            }
            var m = global.FrameLab && global.FrameLab.getModel ? global.FrameLab.getModel() : null;
            if (!m) { throw new Error("当前无可求解模型"); }
            if (badge) { badge.textContent = engDisp + " 写入模型库..."; }
            var saveRes = await store.saveModel(projName, m);
            var apiEng = (engine === "opensees_umfpack") ? "opensees" : engine;
            var jobOpts = {
              nEigen: 0,
              shellFormulation: (global.FrameSolver && global.FrameSolver.getShellFormulation) ? global.FrameSolver.getShellFormulation() : "allman_qm6",
              modalMethod: (global.FrameResponseSpectrum && global.FrameResponseSpectrum.getModalMethod) ? global.FrameResponseSpectrum.getModalMethod() : "ritz"
            };
            if (engine === "opensees") { jobOpts.sparseSolver = "Mumps"; jobOpts.numberer = "AMD"; }
            else if (engine === "opensees_umfpack") { jobOpts.sparseSolver = "UmfPack"; jobOpts.numberer = "AMD"; }
            var run = store.runJobMonitored(projName, apiEng, null, jobOpts, function (st) {
              if (!badge) { return; }
              var pct = Math.round((st.progress || 0) * 100);
              var rss = st.rssMb ? (" · " + st.rssMb + "MB") : "";
              var warn = st.memWarning ? " ⚠内存高" : "";
              badge.textContent = engDisp + " " + pct + "%" + rss + warn;
              badge.title = (st.message || st.stage || "") + " (耗时 " + (st.elapsedSec || 0) + "s)";
            });
            _activeBackendCancel = run.cancel;
            var finalSt = await run.promise;
            _activeBackendCancel = null;
            var summary = await store.getSummary(projName);
            if (badge) {
              badge.textContent = engDisp + " 完成 (" + (finalSt.elapsedSec || 0) + "s)";
              badge.title = "模型版本 " + (saveRes.model_version || "").slice(0, 8) + " · 工况 " + (summary.cases || []).length;
            }
            global.__lastBackendSummary = summary;
            global.__lastBackendStore = store;
          } catch (err) {
            _activeBackendCancel = null;
            if (badge) {
              badge.textContent = engDisp + " 失败";
              badge.title = String((err && err.message) || err);
            }
            if (typeof console !== "undefined" && console.error) { console.error("[FrameLabBackend]", err); }
          }
        });
      }
    };

    function mountUI() {
      var sel = global.document.getElementById("sel-solver-engine");
      if (!sel || sel.__framelabBackendMounted) { return; }
      sel.__framelabBackendMounted = true;
      ensureResultStoreScript(function () {});

      // 更新下拉选项：保留 faer_wasm / js_skyline 不变，OpenSees 默认 Mumps+AMD，新增 UmfPack+AMD 与 faer 原生后端
      for (var i = 0; i < sel.options.length; i++) {
        if (sel.options[i].value === "opensees") {
          sel.options[i].textContent = "OpenSees (Mumps+AMD)";
        }
      }
      if (!sel.querySelector('option[value="opensees_umfpack"]')) {
        var optUmf = global.document.createElement("option");
        optUmf.value = "opensees_umfpack";
        optUmf.textContent = "OpenSees (UmfPack+AMD)";
        sel.appendChild(optUmf);
      }
      if (!sel.querySelector('option[value="faer_native"]')) {
        var optFaer = global.document.createElement("option");
        optFaer.value = "faer_native";
        optFaer.textContent = "faer 原生后端 (64位)";
        sel.appendChild(optFaer);
      }

      // 异步探测后端 OpenSees 实际编译内置求解器，若未装 Mumps 则诚实提示回退 UmfPack+AMD
      try {
        var _hUrl = ((global.FrameXara && global.FrameXara.getServerUrl) ? global.FrameXara.getServerUrl() : "http://127.0.0.1:8007").replace(/\/+$/, "") + "/api/health";
        if (typeof fetch === "function") {
          fetch(_hUrl).then(function (r) { return r.ok ? r.json() : null; }).then(function (h) {
            if (!h || h.opensees_mumps_ready !== false) { return; }
            for (var j = 0; j < sel.options.length; j++) {
              if (sel.options[j].value === "opensees") {
                sel.options[j].textContent = "OpenSees (Mumps未装→UmfPack+AMD)";
                sel.options[j].title = "当前本机 OpenSees/xara 未编译内置 Mumps，运行时将自动回退为 UmfPack+AMD";
              }
            }
          }).catch(function () {});
        }
      } catch (_) {}

      // 恢复上次选择的后端引擎（若有）
      try {
        var saved = global.localStorage && global.localStorage.getItem("framelab_solver_engine");
        if (saved === "opensees_umfpack" || saved === "faer_native") {
          sel.value = saved;
          var b0 = global.document.getElementById("rib-solver-badge");
          if (b0) { b0.textContent = badgeLabelFor(saved) + "（待计算）"; }
        }
      } catch (_) {}

      // 捕获阶段拦截后端引擎切换，避免触发前端自动求解
      sel.addEventListener("change", function (ev) {
        var v = sel.value;
        if (v === "opensees" || v === "opensees_umfpack" || v === "faer_native") {
          try { if (global.localStorage) { global.localStorage.setItem("framelab_solver_engine", v); } } catch (_) {}
          ev.stopImmediatePropagation();
          var b = global.document.getElementById("rib-solver-badge");
          if (b) {
            b.textContent = badgeLabelFor(v) + "（待计算）";
            b.title = "已选择 " + badgeLabelFor(v) + "（自动求解已关闭）；点击「静力计算」手动触发";
          }
        }
      }, true);

      // 捕获阶段拦截「静力计算」按钮：后端引擎走双 SQLite + 1秒实时监控，原前端双模式完全透传
      var btn = global.document.getElementById("rib-rebuild");
      if (btn) {
        btn.addEventListener("click", function (ev) {
          var v = sel.value;
          if (v === "opensees" || v === "opensees_umfpack" || v === "faer_native") {
            ev.stopImmediatePropagation();
            ev.preventDefault();
            global.FrameLabBackend.runFromUI(v);
          }
        }, true);
      }
    }

    if (global.document.readyState === "loading") {
      global.document.addEventListener("DOMContentLoaded", mountUI);
    } else {
      setTimeout(mountUI, 0);
    }
  })();

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameCompute = api;
})(typeof window !== "undefined" ? window : globalThis);
