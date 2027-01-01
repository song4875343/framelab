/* FrameLab 阶段 3：统一结果存取抽象 (FrameResultStore)
 * ----------------------------------------------------------------------------
 * - 保持原有前端两个求解器模式 (faer_wasm / js_skyline) 100% 不变；
 * - 为后端求解模式 (opensees / faer_native) 提供双库 SQLite 读写、1 秒动态监控 (SSE/轮询)、
 *   一键强杀、二进制 BLOB 切片读取与 3 工况 LRU 缓存（浏览器常驻堆稳控在 300MB 内）；
 * - 完整保留各基本工况原始位移与宏观杆件 12 分量端内力，兼容现有荷载组合与配筋设计。
 */
(function (global) {
  "use strict";

  function defaultBaseUrl() {
    if (typeof window !== "undefined" && window.location && /^https?:$/i.test(window.location.protocol)) {
      return window.location.origin;
    }
    return "http://127.0.0.1:8007";
  }

  function _typedArrayFromBuffer(buf, dtype) {
    if (dtype === "u32") { return new Uint32Array(buf); }
    if (dtype === "i32") { return new Int32Array(buf); }
    if (dtype === "f64") { return new Float64Array(buf); }
    return new Float32Array(buf);
  }

  /**
   * 3 工况 LRU 缓存，避免切换工况时全量位移数组无限堆积在浏览器内存。
   */
  function createLRU(maxItems) {
    var limit = Math.max(1, maxItems || 3);
    var map = new Map();
    return {
      get: function (k) {
        if (!map.has(k)) { return undefined; }
        var v = map.get(k);
        map.delete(k);
        map.set(k, v);
        return v;
      },
      set: function (k, v) {
        if (map.has(k)) { map.delete(k); }
        map.set(k, v);
        if (map.size > limit) {
          var oldest = map.keys().next().value;
          map.delete(oldest);
        }
      },
      clear: function () { map.clear(); },
      size: function () { return map.size; }
    };
  }

  function createRemoteStore(baseUrl) {
    var base = (baseUrl || defaultBaseUrl()).replace(/\/+$/, "");
    var dispCache = createLRU(3);
    var forceCache = createLRU(12); // 宏观杆件单工况仅 ~0.8MB，可缓存 12 个基本工况供组合配筋
    var meshCache = {};

    async function fetchJson(path, init) {
      var resp = await fetch(base + path, init);
      var data = await resp.json();
      if (!resp.ok || (data && data.ok === false)) {
        throw new Error((data && data.error) || ("HTTP " + resp.status));
      }
      return data;
    }

    async function fetchBlob(kind, projectName, extraQuery) {
      var qs = "name=" + encodeURIComponent(projectName) + "&kind=" + encodeURIComponent(kind);
      if (extraQuery) { qs += "&" + extraQuery; }
      var resp = await fetch(base + "/api/db/result/blob?" + qs);
      if (!resp.ok) {
        throw new Error("拉取二进制切片失败 (" + kind + "): HTTP " + resp.status);
      }
      var buf = await resp.arrayBuffer();
      var dtype = resp.headers.get("X-Dtype") || "f32";
      var count = Number(resp.headers.get("X-Count") || 0);
      var stride = Number(resp.headers.get("X-Stride") || 1);
      var modelVersion = resp.headers.get("X-Model-Version") || "";
      return {
        data: _typedArrayFromBuffer(buf, dtype),
        dtype: dtype,
        count: count,
        stride: stride,
        modelVersion: modelVersion,
        maxDisp: Number(resp.headers.get("X-Max-Disp") || 0),
        rz: Number(resp.headers.get("X-Rz") || 0),
        period: Number(resp.headers.get("X-Period") || 0)
      };
    }

    async function probeHealth() {
      return fetchJson("/api/health");
    }

    async function saveModel(projectName, snapshot) {
      dispCache.clear();
      forceCache.clear();
      delete meshCache[projectName];
      return fetchJson("/api/db/model/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: projectName, snapshot: snapshot })
      });
    }

    async function loadModel(projectName) {
      return fetchJson("/api/db/model/load?name=" + encodeURIComponent(projectName));
    }

    async function startJob(projectName, engine, snapshot, opts) {
      dispCache.clear();
      forceCache.clear();
      delete meshCache[projectName];
      return fetchJson("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project: projectName,
          engine: engine || "opensees",
          snapshot: snapshot || null,
          opts: opts || {}
        })
      });
    }

    async function getJob(jobId) {
      return fetchJson("/api/jobs/" + encodeURIComponent(jobId));
    }

    async function cancelJob(jobId) {
      return fetchJson("/api/jobs/" + encodeURIComponent(jobId) + "/cancel", { method: "POST" });
    }

    /**
     * 启动异步求解并每秒监控进度（优先 SSE，降级 1s 轮询），返回 { jobId, cancel, promise }。
     */
    function runJobMonitored(projectName, engine, snapshot, opts, onTick) {
      var activeJobId = null;
      var stopped = false;

      var promise = (async function () {
        var started = await startJob(projectName, engine, snapshot, opts);
        activeJobId = started.jobId;
        if (typeof onTick === "function") {
          onTick({ jobId: activeJobId, state: "running", stage: "starting", progress: 0, message: "任务已提交…", rssMb: 0, elapsedSec: 0 });
        }

        // 使用 1s 轮询（兼容 Node/浏览器/代理环境，且不占长连接上限）
        while (!stopped) {
          var st = await getJob(activeJobId);
          if (typeof onTick === "function") { onTick(st); }
          if (st.state === "completed") { return st; }
          if (st.state === "failed" || st.state === "cancelled") {
            throw new Error(st.error || st.message || ("任务状态：" + st.state));
          }
          await new Promise(function (resolve) { setTimeout(resolve, 1000); });
        }
        throw new Error("监控已中止");
      })();

      return {
        getJobId: function () { return activeJobId; },
        cancel: function () {
          stopped = true;
          return activeJobId ? cancelJob(activeJobId) : Promise.resolve({ ok: true });
        },
        promise: promise
      };
    }

    async function getSummary(projectName) {
      return fetchJson("/api/db/result/summary?name=" + encodeURIComponent(projectName));
    }

    async function getMesh(projectName) {
      if (meshCache[projectName]) { return meshCache[projectName]; }
      var nodesXyz = await fetchBlob("nodes_xyz", projectName);
      var nodeIds = await fetchBlob("node_ids", projectName);
      var beamConn = null, shellConn = null;
      try { beamConn = await fetchBlob("beam_conn", projectName); } catch (_) {}
      try { shellConn = await fetchBlob("shell_conn", projectName); } catch (_) {}
      var mesh = { nodesXyz: nodesXyz, nodeIds: nodeIds, beamConn: beamConn, shellConn: shellConn };
      meshCache[projectName] = mesh;
      return mesh;
    }

    async function getCaseDisp(projectName, caseId) {
      var k = projectName + "|" + caseId;
      var cached = dispCache.get(k);
      if (cached) { return cached; }
      var res = await fetchBlob("disp", projectName, "case=" + encodeURIComponent(caseId));
      dispCache.set(k, res);
      return res;
    }

    async function getCaseMemberForces(projectName, caseId) {
      var k = projectName + "|" + caseId;
      var cached = forceCache.get(k);
      if (cached) { return cached; }
      var res = await fetchBlob("member_force", projectName, "case=" + encodeURIComponent(caseId));
      forceCache.set(k, res);
      return res;
    }

    async function getModeShape(projectName, modeNo) {
      return fetchBlob("mode", projectName, "mode=" + encodeURIComponent(String(modeNo)));
    }

    async function compareResults(nameA, nameB) {
      return fetchJson("/api/db/result/compare?name=" + encodeURIComponent(nameA) + "&other=" + encodeURIComponent(nameB));
    }

    return {
      mode: "remote",
      baseUrl: base,
      probeHealth: probeHealth,
      saveModel: saveModel,
      loadModel: loadModel,
      startJob: startJob,
      getJob: getJob,
      cancelJob: cancelJob,
      runJobMonitored: runJobMonitored,
      getSummary: getSummary,
      getMesh: getMesh,
      getCaseDisp: getCaseDisp,
      getCaseMemberForces: getCaseMemberForces,
      getModeShape: getModeShape,
      compareResults: compareResults,
      clearCaches: function () { dispCache.clear(); forceCache.clear(); meshCache = {}; }
    };
  }

  function isBackendEngine(eng) {
    return eng === "opensees" || eng === "opensees_umfpack" || eng === "faer_native";
  }

  var api = {
    createRemoteStore: createRemoteStore,
    isBackendEngine: isBackendEngine
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameResultStore = api;
})(typeof window !== "undefined" ? window : globalThis);
