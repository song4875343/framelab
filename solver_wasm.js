/* FrameLab Rust faer WASM 稀疏求解器与全 Rust 有限元装配适配层（零依赖、支持浏览器/Worker/Node）
 * 暴露 globalThis.FrameSolverWasm:
 *   - init(wasmUrlOrBytes?) -> Promise<boolean>
 *   - initSyncFromBytes(bytes) -> boolean
 *   - isReady() -> boolean
 *   - hasFeAssembly() -> boolean
 *   - getStatus() -> { ready, hasFeAssembly, error, url, memBytes }
 *   - factorizeSparseSym(Ksp, free, stride, ndof) -> factor | null
 *   - createFeSystem(spec) -> feSystem | null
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

  function hasFeAssembly() {
    if (!isReady()) { return false; }
    return typeof _inst.exports.fe_create === "function";
  }

  function getMemBytes() {
    return (_inst && _inst.exports && _inst.exports.memory && _inst.exports.memory.buffer)
      ? _inst.exports.memory.buffer.byteLength : 0;
  }

  function getStatus() {
    return {
      ready: isReady(),
      hasFeAssembly: hasFeAssembly(),
      error: _lastError,
      url: _loadedUrl,
      memBytes: getMemBytes()
    };
  }

  function _readFeErrorMsg() {
    if (!_inst || !_inst.exports || typeof _inst.exports.fe_last_error_len !== "function") {
      return "";
    }
    var ex = _inst.exports;
    var len = ex.fe_last_error_len();
    if (!len) { return ""; }
    var ptr = ex.fe_last_error_ptr();
    try {
      var u8 = new Uint8Array(ex.memory.buffer, ptr, len);
      if (typeof TextDecoder === "function") {
        return new TextDecoder("utf-8").decode(u8);
      }
      var s = "";
      for (var i = 0; i < len; i++) { s += String.fromCharCode(u8[i]); }
      return s;
    } catch (_) {
      return "";
    }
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

  function _allocCopy(ex, typedArr, allocs) {
    if (!typedArr || typedArr.byteLength === 0) { return 0; }
    var bytes = typedArr.byteLength;
    var ptr = ex.wasm_alloc(bytes);
    if (!ptr) { throw new Error("WASM OOM allocating " + bytes + " bytes"); }
    allocs.push([ptr, bytes]);
    new Uint8Array(ex.memory.buffer, ptr, bytes).set(
      new Uint8Array(typedArr.buffer, typedArr.byteOffset, bytes)
    );
    return ptr;
  }

  function _freeAll(ex, allocs) {
    for (var i = allocs.length - 1; i >= 0; i--) {
      try { ex.wasm_free(allocs[i][0], allocs[i][1]); } catch (_) {}
    }
    allocs.length = 0;
  }

  /**
   * 全 Rust WASM 有限元装配 + 刚性隔板直接凝聚 + faer 超节点 Cholesky 分解。
   * JS 侧零单元刚度阵 (kl/T/R) 与零 SparseSym 堆分配！
   */
  function createFeSystem(spec) {
    if (!hasFeAssembly()) { return null; }
    var ex = _inst.exports;
    var nNodes = Math.floor(spec.nodesXyz.length / 3);
    var nBeams = spec.beamConn ? Math.floor(spec.beamConn.length / 2) : 0;
    var nShells = spec.shellConn ? Math.floor(spec.shellConn.length / 4) : 0;
    var nDiaph = spec.diaphMasters ? spec.diaphMasters.length : 0;
    var dSlvLen = spec.diaphSlaves ? spec.diaphSlaves.length : 0;
    var useAllmanQm6 = spec.useAllmanQm6 !== false ? 1 : 0;

    var allocs = [];
    var handle = 0;
    try {
      var pNodes = _allocCopy(ex, spec.nodesXyz, allocs);
      var pBConn = nBeams > 0 ? _allocCopy(ex, spec.beamConn, allocs) : 0;
      var pBProp = nBeams > 0 ? _allocCopy(ex, spec.beamProps, allocs) : 0;
      var pSConn = nShells > 0 ? _allocCopy(ex, spec.shellConn, allocs) : 0;
      var pSProp = nShells > 0 ? _allocCopy(ex, spec.shellProps, allocs) : 0;
      var pFixed = _allocCopy(ex, spec.fixedMask, allocs);
      var pDOff = nDiaph > 0 ? _allocCopy(ex, spec.diaphOffsets, allocs) : 0;
      var pDMas = nDiaph > 0 ? _allocCopy(ex, spec.diaphMasters, allocs) : 0;
      var pDSlv = (nDiaph > 0 && dSlvLen > 0) ? _allocCopy(ex, spec.diaphSlaves, allocs) : 0;

      handle = ex.fe_create(
        nNodes, pNodes,
        nBeams, pBConn, pBProp,
        nShells, pSConn, pSProp,
        pFixed,
        nDiaph, pDOff, pDMas, dSlvLen, pDSlv,
        useAllmanQm6
      );
      _freeAll(ex, allocs);
    } catch (e) {
      _freeAll(ex, allocs);
      _lastError = String(e && e.message ? e.message : e);
      return null;
    }

    if (!handle) {
      var em = _readFeErrorMsg();
      _lastError = "fe_create failed (code=" + ex.faer_last_error() + (em ? ": " + em : "") + ")";
      return null;
    }

    var ndof = ex.fe_ndof(handle);
    var nf = ex.fe_nf(handle);
    var nnzLower = ex.fe_nnz(handle);
    var disposed = false;

    function _checkAlive() {
      if (disposed) { throw new Error("faer WASM FeSystem already disposed"); }
    }

    function solveFullCases(fColMajor, nrhs) {
      _checkAlive();
      var len = ndof * nrhs;
      var bytes = len * 8;
      var fPtr = ex.wasm_alloc(bytes);
      var uPtr = ex.wasm_alloc(bytes);
      if (!fPtr || !uPtr) {
        if (fPtr) { ex.wasm_free(fPtr, bytes); }
        if (uPtr) { ex.wasm_free(uPtr, bytes); }
        throw new Error("WASM OOM in fe_solve_full_cases");
      }
      new Float64Array(ex.memory.buffer, fPtr, len).set(fColMajor);
      var rc = ex.fe_solve_full_cases(handle, fPtr, nrhs, uPtr);
      ex.wasm_free(fPtr, bytes);
      if (rc !== 0) {
        ex.wasm_free(uPtr, bytes);
        throw new Error("fe_solve_full_cases failed: " + rc + " " + _readFeErrorMsg());
      }
      var out = new Float64Array(len);
      out.set(new Float64Array(ex.memory.buffer, uPtr, len));
      ex.wasm_free(uPtr, bytes);
      return out;
    }

    function solveFull(fFull) {
      return solveFullCases(fFull, 1);
    }

    function solveRedBatch(rhsRedColMajor, nrhs) {
      _checkAlive();
      var len = nf * nrhs;
      var bytes = len * 8;
      var ptr = ex.wasm_alloc(bytes);
      if (!ptr) { throw new Error("WASM OOM in fe_solve_red_batch"); }
      new Float64Array(ex.memory.buffer, ptr, len).set(rhsRedColMajor);
      var rc = ex.fe_solve_red_batch(handle, ptr, nrhs);
      if (rc !== 0) {
        ex.wasm_free(ptr, bytes);
        throw new Error("fe_solve_red_batch failed: " + rc + " " + _readFeErrorMsg());
      }
      var out = new Float64Array(len);
      out.set(new Float64Array(ex.memory.buffer, ptr, len));
      ex.wasm_free(ptr, bytes);
      return out;
    }

    function condenseF(fFull) {
      _checkAlive();
      var fBytes = ndof * 8, rBytes = nf * 8;
      var fPtr = ex.wasm_alloc(fBytes);
      var rPtr = ex.wasm_alloc(rBytes);
      if (!fPtr || !rPtr) {
        if (fPtr) { ex.wasm_free(fPtr, fBytes); }
        if (rPtr) { ex.wasm_free(rPtr, rBytes); }
        throw new Error("WASM OOM in fe_condense_f");
      }
      new Float64Array(ex.memory.buffer, fPtr, ndof).set(fFull);
      var rc = ex.fe_condense_f(handle, fPtr, rPtr);
      ex.wasm_free(fPtr, fBytes);
      if (rc !== 0) {
        ex.wasm_free(rPtr, rBytes);
        throw new Error("fe_condense_f failed: " + rc);
      }
      var out = new Float64Array(nf);
      out.set(new Float64Array(ex.memory.buffer, rPtr, nf));
      ex.wasm_free(rPtr, rBytes);
      return out;
    }

    function expandU(uRed) {
      _checkAlive();
      var rBytes = nf * 8, uBytes = ndof * 8;
      var rPtr = ex.wasm_alloc(rBytes);
      var uPtr = ex.wasm_alloc(uBytes);
      if (!rPtr || !uPtr) {
        if (rPtr) { ex.wasm_free(rPtr, rBytes); }
        if (uPtr) { ex.wasm_free(uPtr, uBytes); }
        throw new Error("WASM OOM in fe_expand_u");
      }
      new Float64Array(ex.memory.buffer, rPtr, nf).set(uRed);
      var rc = ex.fe_expand_u(handle, rPtr, uPtr);
      ex.wasm_free(rPtr, rBytes);
      if (rc !== 0) {
        ex.wasm_free(uPtr, uBytes);
        throw new Error("fe_expand_u failed: " + rc);
      }
      var out = new Float64Array(ndof);
      out.set(new Float64Array(ex.memory.buffer, uPtr, ndof));
      ex.wasm_free(uPtr, uBytes);
      return out;
    }

    function beamLocalForces(uFull, nB) {
      _checkAlive();
      var nb = nB != null ? nB : nBeams;
      if (nb === 0) { return new Float64Array(0); }
      var uBytes = ndof * 8, oLen = nb * 12, oBytes = oLen * 8;
      var uPtr = ex.wasm_alloc(uBytes);
      var oPtr = ex.wasm_alloc(oBytes);
      if (!uPtr || !oPtr) {
        if (uPtr) { ex.wasm_free(uPtr, uBytes); }
        if (oPtr) { ex.wasm_free(oPtr, oBytes); }
        throw new Error("WASM OOM in fe_beam_local_forces_f64");
      }
      new Float64Array(ex.memory.buffer, uPtr, ndof).set(uFull);
      var rc = ex.fe_beam_local_forces_f64(handle, uPtr, oPtr, nb);
      ex.wasm_free(uPtr, uBytes);
      if (rc !== 0) {
        ex.wasm_free(oPtr, oBytes);
        throw new Error("fe_beam_local_forces_f64 failed: " + rc);
      }
      var out = new Float64Array(oLen);
      out.set(new Float64Array(ex.memory.buffer, oPtr, oLen));
      ex.wasm_free(oPtr, oBytes);
      return out;
    }

    function shellCenterStresses(uFull, nS) {
      _checkAlive();
      var ns = nS != null ? nS : nShells;
      if (ns === 0) { return new Float64Array(0); }
      var uBytes = ndof * 8, oLen = ns * 8, oBytes = oLen * 8;
      var uPtr = ex.wasm_alloc(uBytes);
      var oPtr = ex.wasm_alloc(oBytes);
      if (!uPtr || !oPtr) {
        if (uPtr) { ex.wasm_free(uPtr, uBytes); }
        if (oPtr) { ex.wasm_free(oPtr, oBytes); }
        throw new Error("WASM OOM in fe_shell_center_stresses_f64");
      }
      new Float64Array(ex.memory.buffer, uPtr, ndof).set(uFull);
      var rc = ex.fe_shell_center_stresses_f64(handle, uPtr, oPtr, ns);
      ex.wasm_free(uPtr, uBytes);
      if (rc !== 0) {
        ex.wasm_free(oPtr, oBytes);
        throw new Error("fe_shell_center_stresses_f64 failed: " + rc);
      }
      var out = new Float64Array(oLen);
      out.set(new Float64Array(ex.memory.buffer, oPtr, oLen));
      ex.wasm_free(oPtr, oBytes);
      return out;
    }

    function fixedReactionSums(uFull, fFull) {
      _checkAlive();
      var bytes = ndof * 8;
      var uPtr = ex.wasm_alloc(bytes);
      var fPtr = ex.wasm_alloc(bytes);
      var oPtr = ex.wasm_alloc(24);
      if (!uPtr || !fPtr || !oPtr) {
        if (uPtr) { ex.wasm_free(uPtr, bytes); }
        if (fPtr) { ex.wasm_free(fPtr, bytes); }
        if (oPtr) { ex.wasm_free(oPtr, 24); }
        throw new Error("WASM OOM in fe_fixed_reaction_sums");
      }
      var buf = ex.memory.buffer;
      new Float64Array(buf, uPtr, ndof).set(uFull);
      new Float64Array(buf, fPtr, ndof).set(fFull);
      var rc = ex.fe_fixed_reaction_sums(handle, uPtr, fPtr, oPtr);
      var res = [0, 0, 0];
      if (rc === 0) {
        var o = new Float64Array(ex.memory.buffer, oPtr, 3);
        res = [o[0], o[1], o[2]];
      }
      ex.wasm_free(uPtr, bytes);
      ex.wasm_free(fPtr, bytes);
      ex.wasm_free(oPtr, 24);
      if (rc !== 0) { throw new Error("fe_fixed_reaction_sums failed: " + rc); }
      return res;
    }

    function fixedReactionVec(uFull, fFull) {
      _checkAlive();
      var bytes = ndof * 8;
      var uPtr = ex.wasm_alloc(bytes);
      var fPtr = ex.wasm_alloc(bytes);
      var rPtr = ex.wasm_alloc(bytes);
      if (!uPtr || !fPtr || !rPtr) {
        if (uPtr) { ex.wasm_free(uPtr, bytes); }
        if (fPtr) { ex.wasm_free(fPtr, bytes); }
        if (rPtr) { ex.wasm_free(rPtr, bytes); }
        throw new Error("WASM OOM in fe_fixed_reaction_vec");
      }
      var buf = ex.memory.buffer;
      new Float64Array(buf, uPtr, ndof).set(uFull);
      new Float64Array(buf, fPtr, ndof).set(fFull);
      var rc = ex.fe_fixed_reaction_vec(handle, uPtr, fPtr, rPtr);
      ex.wasm_free(uPtr, bytes);
      ex.wasm_free(fPtr, bytes);
      if (rc !== 0) {
        ex.wasm_free(rPtr, bytes);
        throw new Error("fe_fixed_reaction_vec failed: " + rc);
      }
      var out = new Float64Array(ndof);
      out.set(new Float64Array(ex.memory.buffer, rPtr, ndof));
      ex.wasm_free(rPtr, bytes);
      return out;
    }

    function matmulMred(mNodal, vColMajor, nrhs) {
      _checkAlive();
      var mBytes = mNodal.length * 8;
      var len = nf * nrhs, vBytes = len * 8;
      var mPtr = ex.wasm_alloc(mBytes);
      var vPtr = ex.wasm_alloc(vBytes);
      var oPtr = ex.wasm_alloc(vBytes);
      if (!mPtr || !vPtr || !oPtr) {
        if (mPtr) { ex.wasm_free(mPtr, mBytes); }
        if (vPtr) { ex.wasm_free(vPtr, vBytes); }
        if (oPtr) { ex.wasm_free(oPtr, vBytes); }
        throw new Error("WASM OOM in fe_matmul_mred");
      }
      var buf = ex.memory.buffer;
      new Float64Array(buf, mPtr, mNodal.length).set(mNodal);
      new Float64Array(buf, vPtr, len).set(vColMajor);
      var rc = ex.fe_matmul_mred(handle, mPtr, vPtr, nrhs, oPtr);
      ex.wasm_free(mPtr, mBytes);
      ex.wasm_free(vPtr, vBytes);
      if (rc !== 0) {
        ex.wasm_free(oPtr, vBytes);
        throw new Error("fe_matmul_mred failed: " + rc);
      }
      var out = new Float64Array(len);
      out.set(new Float64Array(ex.memory.buffer, oPtr, len));
      ex.wasm_free(oPtr, vBytes);
      return out;
    }

    function getFreeRed() {
      _checkAlive();
      var bytes = nf * 4;
      var ptr = ex.wasm_alloc(bytes);
      if (!ptr) { throw new Error("WASM OOM in fe_write_free_red"); }
      var rc = ex.fe_write_free_red(handle, ptr);
      if (rc !== 0) {
        ex.wasm_free(ptr, bytes);
        throw new Error("fe_write_free_red failed: " + rc);
      }
      var out = new Int32Array(nf);
      out.set(new Int32Array(ex.memory.buffer, ptr, nf));
      ex.wasm_free(ptr, bytes);
      return out;
    }

    function solveModesRitz(mNodal, nModes) {
      _checkAlive();
      if (typeof ex.fe_solve_modes_ritz !== "function") { return null; }
      var nm = Math.max(1, Math.round(nModes || 15));
      var mBytes = mNodal.length * 8;
      var sBytes = nm * 8;
      var modeLen = nm * ndof;
      var modeBytes = modeLen * 4;
      var allocs = [];
      try {
        var mPtr = _allocCopy(ex, mNodal, allocs);
        var pPtr = ex.wasm_alloc(sBytes); if (!pPtr) { throw new Error("WASM OOM periods"); } allocs.push([pPtr, sBytes]);
        var fPtr = ex.wasm_alloc(sBytes); if (!fPtr) { throw new Error("WASM OOM freqs"); } allocs.push([fPtr, sBytes]);
        var exPtr = ex.wasm_alloc(sBytes); if (!exPtr) { throw new Error("WASM OOM emX"); } allocs.push([exPtr, sBytes]);
        var eyPtr = ex.wasm_alloc(sBytes); if (!eyPtr) { throw new Error("WASM OOM emY"); } allocs.push([eyPtr, sBytes]);
        var ezPtr = ex.wasm_alloc(sBytes); if (!ezPtr) { throw new Error("WASM OOM emRZ"); } allocs.push([ezPtr, sBytes]);
        var phiPtr = ex.wasm_alloc(modeBytes); if (!phiPtr) { throw new Error("WASM OOM modesF32"); } allocs.push([phiPtr, modeBytes]);

        var cnt = ex.fe_solve_modes_ritz(handle, mPtr, nm, pPtr, fPtr, exPtr, eyPtr, ezPtr, phiPtr);
        if (cnt < 0) {
          throw new Error("fe_solve_modes_ritz failed: " + cnt + " " + _readFeErrorMsg());
        }
        var buf = ex.memory.buffer;
        var periods = new Float64Array(cnt); periods.set(new Float64Array(buf, pPtr, cnt));
        var freqs = new Float64Array(cnt); freqs.set(new Float64Array(buf, fPtr, cnt));
        var emX = new Float64Array(cnt); emX.set(new Float64Array(buf, exPtr, cnt));
        var emY = new Float64Array(cnt); emY.set(new Float64Array(buf, eyPtr, cnt));
        var emRZ = new Float64Array(cnt); emRZ.set(new Float64Array(buf, ezPtr, cnt));
        var modesF32 = new Float32Array(cnt * ndof);
        modesF32.set(new Float32Array(buf, phiPtr, cnt * ndof));
        _freeAll(ex, allocs);
        return { count: cnt, periods: periods, freqs: freqs, emX: emX, emY: emY, emRZ: emRZ, modesF32: modesF32 };
      } catch (e) {
        _freeAll(ex, allocs);
        _lastError = String(e && e.message ? e.message : e);
        return null;
      }
    }

    var feObj = {
      ndof: ndof,
      nf: nf,
      nnzLower: nnzLower,
      engine: "faer_wasm",
      _disposed: false,
      memoryBytes: getMemBytes,
      solveFull: solveFull,
      solveFullCases: solveFullCases,
      solveRedBatch: solveRedBatch,
      condenseF: condenseF,
      expandU: expandU,
      beamLocalForces: beamLocalForces,
      shellCenterStresses: shellCenterStresses,
      fixedReactionSums: fixedReactionSums,
      fixedReactionVec: fixedReactionVec,
      matmulMred: matmulMred,
      getFreeRed: getFreeRed,
      solveModesRitz: solveModesRitz,
      dispose: function () {
        if (!disposed) {
          disposed = true;
          feObj._disposed = true;
          try { ex.fe_free(handle); } catch (_) {}
        }
      }
    };
    return feObj;
  }

  global.FrameSolverWasm = {
    init: init,
    initSyncFromBytes: initSyncFromBytes,
    isReady: isReady,
    hasFeAssembly: hasFeAssembly,
    getStatus: getStatus,
    getMemBytes: getMemBytes,
    factorizeSparseSym: factorizeSparseSym,
    createFeSystem: createFeSystem
  };

  // 浏览器/Worker 环境下异步预加载，Node 下按需同步加载
  if (typeof window !== "undefined" && typeof fetch === "function") {
    init().catch(function () {});
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
