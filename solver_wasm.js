/* FrameLab Rust faer WASM 稀疏求解器适配层（零依赖、支持浏览器/Worker/Node）
 * 暴露 globalThis.FrameSolverWasm:
 *   - init(wasmUrlOrBytes?) -> Promise<boolean>
 *   - initSyncFromBytes(bytes) -> boolean
 *   - isReady() -> boolean
 *   - getStatus() -> { ready, error, url }
 *   - factorizeSparseSym(Ksp, free, stride, ndof) -> factor | null
 */
(function (global) {
  "use strict";

  var DEFAULT_WASM_URL = "faer_wasm/framelab_faer_wasm.wasm";
  var _inst = null;
  var _initPromise = null;
  var _lastError = null;
  var _loadedUrl = DEFAULT_WASM_URL;

  function _bindInstance(instance) {
    if (!instance || !instance.exports || !instance.exports.memory ||
        typeof instance.exports.faer_factor_create !== "function") {
      _lastError = "WASM exports missing required faer symbols";
      return false;
    }
    _inst = instance;
    _lastError = null;
    return true;
  }

  function initSyncFromBytes(bytes) {
    try {
      if (_inst) { return true; }
      var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      var mod = new WebAssembly.Module(u8);
      var inst = new WebAssembly.Instance(mod, {});
      return _bindInstance(inst);
    } catch (e) {
      _lastError = String(e && e.message ? e.message : e);
      return false;
    }
  }

  function decodeBase64ToBytes(b64) {
    if (typeof Buffer === "function") {
      return new Uint8Array(Buffer.from(b64, "base64"));
    }
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) { out[i] = bin.charCodeAt(i); }
    return out;
  }

  function tryAutoInitEmbedded() {
    if (_inst) { return true; }
    if (global.__FRAMELAB_FAER_WASM_B64__ && typeof global.__FRAMELAB_FAER_WASM_B64__ === "string") {
      _loadedUrl = "embedded:faer_wasm/framelab_faer_wasm.b64.js";
      var ok = initSyncFromBytes(decodeBase64ToBytes(global.__FRAMELAB_FAER_WASM_B64__));
      if (ok) { return true; }
    }
    return false;
  }

  function tryAutoInitNode() {
    if (_inst) { return true; }
    if (tryAutoInitEmbedded()) { return true; }
    if (typeof process !== "undefined" && process.versions && process.versions.node && typeof require === "function") {
      try {
        var fs = require("fs");
        var path = require("path");
        var cands = [
          path.resolve(process.cwd(), DEFAULT_WASM_URL),
          typeof __dirname !== "undefined" ? path.resolve(__dirname, DEFAULT_WASM_URL) : null
        ].filter(Boolean);
        for (var i = 0; i < cands.length; i++) {
          if (fs.existsSync(cands[i])) {
            _loadedUrl = cands[i];
            return initSyncFromBytes(fs.readFileSync(cands[i]));
          }
        }
      } catch (e) {
        _lastError = String(e && e.message ? e.message : e);
      }
    }
    return false;
  }

  function init(wasmUrlOrBytes) {
    if (_inst) { return Promise.resolve(true); }
    if (wasmUrlOrBytes && (wasmUrlOrBytes instanceof ArrayBuffer || ArrayBuffer.isView(wasmUrlOrBytes))) {
      var ok = initSyncFromBytes(wasmUrlOrBytes);
      return Promise.resolve(ok);
    }
    if (tryAutoInitNode()) { return Promise.resolve(true); }
    if (_initPromise && !wasmUrlOrBytes) { return _initPromise; }
    var url = typeof wasmUrlOrBytes === "string" ? wasmUrlOrBytes : DEFAULT_WASM_URL;
    _loadedUrl = url;
    _initPromise = (async function () {
      try {
        if (typeof fetch !== "function") {
          _lastError = "fetch unavailable for WASM load";
          return false;
        }
        var resp = await fetch(url);
        if (!resp.ok) {
          _lastError = "HTTP " + resp.status + " loading " + url;
          return false;
        }
        var buf = await resp.arrayBuffer();
        var res = await WebAssembly.instantiate(buf, {});
        return _bindInstance(res.instance || res);
      } catch (e) {
        _lastError = String(e && e.message ? e.message : e);
        return false;
      }
    })();
    return _initPromise;
  }

  function isReady() {
    if (!_inst) { tryAutoInitNode(); }
    return !!_inst;
  }

  function getStatus() {
    return { ready: isReady(), error: _lastError, url: _loadedUrl };
  }

  function factorizeSparseSym(Ksp, free, stride, ndof) {
    if (!isReady()) { return null; }
    var nf = free.length;
    if (nf === 0) {
      var emptyDof2f = new Int32Array(ndof);
      emptyDof2f.fill(-1);
      return {
        ndof: ndof, nf: 0, nCore: 0, nElim: 0, bandwidth: 0,
        engine: "faer_wasm",
        free: new Int32Array(0), dof2f: emptyDof2f,
        _disposed: false,
        solve: function () { return new Float64Array(ndof); },
        solveFree: function () { return new Float64Array(0); },
        dispose: function () {}
      };
    }

    var ex = _inst.exports;
    var dof2f = new Int32Array(ndof);
    dof2f.fill(-1);
    for (var fi = 0; fi < nf; fi++) { dof2f[free[fi]] = fi; }

    // 1. 统计下三角非零元数量（r >= c）
    var nnz = nf; // 主对角
    for (var i = 0; i < nf; i++) {
      var dOrig = free[i];
      var rowMap = Ksp.rows[dOrig];
      if (!rowMap) { continue; }
      rowMap.forEach(function (v, colOrig) {
        var fj = dof2f[colOrig];
        if (fj >= 0 && i > fj && v !== 0) { nnz++; }
      });
    }

    // 2. 在 WASM 线性内存中分配三元组缓冲并直接写入
    var rBytes = nnz * 4;
    var cBytes = nnz * 4;
    var vBytes = nnz * 8;
    var rPtr = ex.wasm_alloc(rBytes);
    var cPtr = ex.wasm_alloc(cBytes);
    var vPtr = ex.wasm_alloc(vBytes);
    if (!rPtr || !cPtr || !vPtr) {
      if (rPtr) { ex.wasm_free(rPtr, rBytes); }
      if (cPtr) { ex.wasm_free(cPtr, cBytes); }
      if (vPtr) { ex.wasm_free(vPtr, vBytes); }
      _lastError = "WASM OOM allocating triplets (" + nnz + " nnz)";
      return null;
    }

    var memBuf = ex.memory.buffer;
    var rowsU32 = new Uint32Array(memBuf, rPtr, nnz);
    var colsU32 = new Uint32Array(memBuf, cPtr, nnz);
    var valsF64 = new Float64Array(memBuf, vPtr, nnz);

    var idx = 0;
    for (var i2 = 0; i2 < nf; i2++) {
      var dOrig2 = free[i2];
      rowsU32[idx] = i2;
      colsU32[idx] = i2;
      valsF64[idx] = Ksp.diag[dOrig2];
      idx++;
      var rowMap2 = Ksp.rows[dOrig2];
      if (!rowMap2) { continue; }
      rowMap2.forEach(function (v, colOrig) {
        var fj = dof2f[colOrig];
        if (fj >= 0 && i2 > fj && v !== 0) {
          rowsU32[idx] = i2;
          colsU32[idx] = fj;
          valsF64[idx] = v;
          idx++;
        }
      });
    }

    // 3. 调用 Rust faer 执行 AMD + 超节点 Cholesky 分解
    var handle = ex.faer_factor_create(nf, idx, rPtr, cPtr, vPtr);
    ex.wasm_free(rPtr, rBytes);
    ex.wasm_free(cPtr, cBytes);
    ex.wasm_free(vPtr, vBytes);

    if (!handle) {
      _lastError = "faer_factor_create failed (code=" + ex.faer_last_error() + ")";
      return null;
    }

    var disposed = false;
    var freeCopy = new Int32Array(free);

    function solveFree(rhsFree) {
      if (disposed) { throw new Error("faer WASM factor already disposed"); }
      var bBytes = nf * 8;
      var bPtr = ex.wasm_alloc(bBytes);
      if (!bPtr) { throw new Error("WASM OOM allocating RHS"); }
      new Float64Array(ex.memory.buffer, bPtr, nf).set(rhsFree);
      var rc = ex.faer_factor_solve(handle, bPtr, nf);
      if (rc !== 0) {
        ex.wasm_free(bPtr, bBytes);
        throw new Error("faer_factor_solve failed: " + rc);
      }
      var out = new Float64Array(nf);
      out.set(new Float64Array(ex.memory.buffer, bPtr, nf));
      ex.wasm_free(bPtr, bBytes);
      return out;
    }

    function solve(Ffull) {
      var rf = new Float64Array(nf);
      for (var k = 0; k < nf; k++) { rf[k] = Ffull[freeCopy[k]] || 0; }
      var uf = solveFree(rf);
      var uFull = new Float64Array(ndof);
      for (var k2 = 0; k2 < nf; k2++) { uFull[freeCopy[k2]] = uf[k2]; }
      return uFull;
    }

    var facObj = {
      ndof: ndof,
      nf: nf,
      nCore: nf,
      nElim: 0,
      bandwidth: 0,
      nnzIn: idx,
      engine: "faer_wasm",
      free: freeCopy,
      dof2f: dof2f,
      _disposed: false,
      solve: solve,
      solveFree: solveFree,
      dispose: function () {
        if (!disposed) {
          disposed = true;
          facObj._disposed = true;
          try { ex.faer_factor_free(handle); } catch (_) {}
        }
      }
    };
    return facObj;
  }

  global.FrameSolverWasm = {
    init: init,
    initSyncFromBytes: initSyncFromBytes,
    isReady: isReady,
    getStatus: getStatus,
    factorizeSparseSym: factorizeSparseSym
  };

  // 浏览器/Worker 环境下异步预加载，Node 下按需同步加载
  if (typeof window !== "undefined" && typeof fetch === "function") {
    init().catch(function () {});
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
