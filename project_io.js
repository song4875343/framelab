/* FrameLab 工程拆分存储与结果持久化引擎（零外部依赖，兼容浏览器 / Node.js / Neutralino）
 *
 * 存储结构（与 YJK / PKPM 一致的「轻量化主 JSON + 同名结果文件夹」模式）：
 *   <工作目录>/
 *     ├── <工程名>.json                （模型几何、属性、荷载、组合、总信息、YJK 源数据，~50~300 KB）
 *     └── <工程名>/                    （纯 JSON 结果目录，可删可重建，不影响主模型）
 *         ├── manifest.json            （元数据清单、四层输入指纹 hash、模块状态、视图记忆）
 *         ├── static/
 *         │   ├── D.json / L.json / Wx.json / Wy.json ...  （去重瘦身后的静力单工况结果）
 *         │   └── xara.json            （可选：OpenSees/xara 外部求解结果）
 *         ├── spectrum.json            （模态与反应谱结果 rsRes、方向响应与元信息）
 *         ├── design.json              （规范配筋与构件验算结果 designRes）
 *         └── overall.json             （10 章综合指标评判结果 overallRes）
 *
 * 兼容四种载体：
 *   1. File System Access API（Chrome/Edge 在 http://127.0.0.1 或 localhost 下直接读写任意磁盘目录）
 *   2. 本地桥接服务（xara_server.py /api/project/*，支持浏览器与 file:// 跨源直连本地 projects/ 目录）
 *   3. 浏览器纯文件降级（webkitdirectory 读取本地目录 + 零依赖 ZIP 打包/解包 .framelab.zip + 单文件 .json）
 *   4. Neutralino 桌面版原生 filesystem API / Node.js fs API
 */
(function (global) {
  "use strict";

  var FORMAT_VER = 3;
  var RESULTS_VER = 1;
  var SPECTRUM_AUTO_CASES = { Ex: true, Ey: true, "Ex+": true, "Ex-": true, "Ey+": true, "Ey-": true };

  /* ================= 1. 名称规范与确定性四层指纹 ================= */

  function sanitizeProjectName(raw, fallbackPrefix) {
    var s = String(raw || "").trim();
    s = s.replace(/\.(framelab\.zip|framelab\.json|json|zip)$/i, "");
    s = s.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").replace(/[. ]+$/g, "").trim();
    if (!s || s === "." || s === "..") {
      var ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      return (fallbackPrefix || "framelab") + "-" + ts;
    }
    if (s.length > 80) { s = s.slice(0, 80).replace(/[. ]+$/g, ""); }
    return s || "framelab-project";
  }

  function canonicalStringify(val) {
    if (val === null || val === undefined) { return "null"; }
    var t = typeof val;
    if (t === "number") {
      if (!isFinite(val)) { return "null"; }
      return Object.is(val, -0) ? "0" : String(val);
    }
    if (t === "boolean" || t === "string") { return JSON.stringify(val); }
    if (Array.isArray(val)) {
      var parts = new Array(val.length);
      for (var i = 0; i < val.length; i++) {
        parts[i] = val[i] === undefined ? "null" : canonicalStringify(val[i]);
      }
      return "[" + parts.join(",") + "]";
    }
    if (t === "object") {
      var keys = Object.keys(val).sort();
      var out = [];
      for (var j = 0; j < keys.length; j++) {
        var k = keys[j];
        var v = val[k];
        if (v === undefined || typeof v === "function") { continue; }
        out.push(JSON.stringify(k) + ":" + canonicalStringify(v));
      }
      return "{" + out.join(",") + "}";
    }
    return "null";
  }

  // 双通道 32-bit FNV-1a（64-bit 十六进制指纹，同步且无需 crypto.subtle，file:// 下 100% 可用）
  function hashText(str) {
    var h1 = 0x811c9dc5;
    var h2 = 0x050c5d1f;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      h1 ^= c & 0xff;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (c >>> 8) ^ (c & 0xff);
      h2 = Math.imul(h2, 0x01000193);
    }
    var a = (h1 >>> 0).toString(16).padStart(8, "0");
    var b = (h2 >>> 0).toString(16).padStart(8, "0");
    return a + b;
  }

  function hashObject(obj) {
    return hashText(canonicalStringify(obj));
  }

  function pickOverallSpectrumFields(cfg) {
    cfg = cfg || {};
    return {
      seismicIntensity: cfg.seismicIntensity,
      seismicLevel: cfg.seismicLevel,
      siteClass: cfg.siteClass,
      seismicGroup: cfg.seismicGroup,
      tg: cfg.tg,
      dampingRatio: cfg.dampingRatio,
      periodFactor: cfg.periodFactor,
      spectrumMethod: cfg.spectrumMethod,
      eigenCount: cfg.eigenCount,
      accEccRatio: cfg.accEccRatio,
      considerAccEcc: cfg.considerAccEcc,
      eccentricity: cfg.eccentricity,
      biSeismic: cfg.biSeismic,
      horizAngle: cfg.horizAngle,
      effMassLim: cfg.effMassLim,
      vertSeismic: cfg.vertSeismic,
      gravityDeadCoef: cfg.gravityDeadCoef,
      liveCombPsiQ: cfg.liveCombPsiQ,
      shearWeightAdj: cfg.shearWeightAdj,
      shearWeightLim: cfg.shearWeightLim,
      spectrumAutoInject: cfg.spectrumAutoInject,
      structSystem: cfg.structSystem,
      structMat: cfg.structMat
    };
  }

  function computeInputHashes(snap) {
    snap = snap || {};
    var D = snap.D || {};
    var modelInput = {
      model: snap.model || null,
      memStiff: snap.memStiff || {},
      memReleases: snap.memReleases || {},
      memEcc: snap.memEcc || {},
      memMat: snap.memMat || {},
      memSec: snap.memSec || {},
      areaMat: snap.areaMat || {},
      areaSec: snap.areaSec || {},
      memDiv: snap.memDiv || {},
      areaDiv: snap.areaDiv || {},
      dim: D.dim || "2d",
      modelMode: D.modelMode || "free",
      NSUB: D.NSUB,
      AMESH: D.AMESH,
      HMAX: D.HMAX,
      nodeTolMm: D.nodeTolMm,
      beamStiffAmp: D.beamStiffAmp,
      beamTorsionFactor: D.beamTorsionFactor,
      couplingBeamFactor: D.couplingBeamFactor,
      rigidEndZone: !!D.rigidEndZone,
      pDelta: !!D.pDelta,
      constructionSim: !!D.constructionSim,
      soilM: Number(D.soilM) || 0,
      autoSelfWeight: !!D.autoSelfWeight,
      livePatterning: !!D.livePatterning
    };
    var loadInput = {
      loadCaseStore: snap.loadCaseStore || null,
      loadCombos: snap.loadCombos || [],
      combosCustom: !!snap.combosCustom,
      loadCode: D.loadCode || "GB55001",
      autoSelfWeight: !!D.autoSelfWeight,
      livePatterning: !!D.livePatterning,
      autoLoads: D.autoLoads ? { wind: !!D.autoLoads.wind, spectrum: !!D.autoLoads.spectrum } : null,
      autoWindMeta: D.autoWindMeta ? {
        source: D.autoWindMeta.source,
        w0: D.autoWindMeta.w0,
        roughness: D.autoWindMeta.roughness,
        muS: D.autoWindMeta.muS,
        betaZ: D.autoWindMeta.betaZ
      } : null
    };
    var spectrumCfgInput = {
      dim: D.dim || "2d",
      autoSpectrum: D.autoLoads ? !!D.autoLoads.spectrum : true,
      spectrum: pickOverallSpectrumFields(D.overallCfg)
    };
    var designCfgInput = {
      designSteel: D.designSteel,
      designConc: D.designConc,
      designEnv: D.designEnv,
      designSeismic: D.designSeismic,
      enableSeismicAdj: D.enableSeismicAdj !== false,
      beamNegFactor: D.beamNegFactor,
      overallCfg: D.overallCfg || null,
      memRebar: snap.memRebar || {},
      areaRebar: snap.areaRebar || {},
      memDesignKind: snap.memDesignKind || {},
      memDesignOverrides: snap.memDesignOverrides || {}
    };
    return {
      model: hashObject(modelInput),
      load: hashObject(loadInput),
      spectrumCfg: hashObject(spectrumCfgInput),
      designCfg: hashObject(designCfgInput)
    };
  }

  /* ================= 2. 结果无损脱水与极速还原 ================= */

  function hasEccentricity(memEcc, key) {
    if (!memEcc || key == null) { return false; }
    var ec = memEcc[key];
    if (!ec) { return false; }
    return !!(ec.dxA || ec.dyA || ec.dzA || ec.dxB || ec.dyB || ec.dzB || ec.exA || ec.ezA || ec.exB || ec.ezB);
  }

  function dehydrateElem(el, memEcc) {
    if (!el || typeof el !== "object") { return el; }
    var keepRot = hasEccentricity(memEcc, el.key);
    var out = {};
    var keys = Object.keys(el);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === "kl" || k === "klRaw" || k === "Rt" || k === "Tt" ||
          k === "pLocal" || k === "p" || k === "pRaw" || k === "pLocalRaw") {
        continue;
      }
      if (!keepRot && (k === "R" || k === "T")) {
        continue;
      }
      out[k] = el[k];
    }
    return out;
  }

  function dehydrateAreaElem(ae) {
    if (!ae || typeof ae !== "object") { return ae; }
    var out = {};
    var keys = Object.keys(ae);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === "kl" || k === "T") { continue; }
      out[k] = ae[k];
    }
    return out;
  }

  function dehydrateAna(anaObj, memEcc) {
    if (!anaObj || typeof anaObj !== "object") { return null; }
    var out = {};
    var keys = Object.keys(anaObj);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === "byMember") { continue; }
      if (k === "elems" && Array.isArray(anaObj.elems)) {
        out.elems = anaObj.elems.map(function (el) { return dehydrateElem(el, memEcc); });
      } else if (k === "areaElems" && Array.isArray(anaObj.areaElems)) {
        out.areaElems = anaObj.areaElems.map(dehydrateAreaElem);
      } else {
        out[k] = anaObj[k];
      }
    }
    return out;
  }

  function hydrateAna(anaObj) {
    if (!anaObj || typeof anaObj !== "object") { return null; }
    var byMember = {};
    var elems = Array.isArray(anaObj.elems) ? anaObj.elems : [];
    for (var i = 0; i < elems.length; i++) {
      var el = elems[i];
      if (!el) { continue; }
      var k = el.key;
      if (k != null) {
        if (!byMember[k]) { byMember[k] = []; }
        byMember[k].push(el);
      }
    }
    anaObj.elems = elems;
    anaObj.byMember = byMember;
    if (!Array.isArray(anaObj.nodes)) { anaObj.nodes = []; }
    if (!Array.isArray(anaObj.u)) { anaObj.u = []; }
    if (!Array.isArray(anaObj.areaElems)) { anaObj.areaElems = []; }
    if (!anaObj.idx) { anaObj.idx = {}; }
    if (!anaObj.reactions) { anaObj.reactions = {}; }
    if (!anaObj.cutResults) { anaObj.cutResults = {}; }
    return anaObj;
  }

  function dehydrateRsRes(rsRes, memEcc) {
    if (!rsRes || typeof rsRes !== "object") { return null; }
    var out = {};
    var keys = Object.keys(rsRes);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === "modeAnas") { continue; } // 振型 ana 由 _unitModeFast 按需懒构造
      if (k === "directions" && rsRes.directions && typeof rsRes.directions === "object") {
        var dirs = {};
        Object.keys(rsRes.directions).forEach(function (dk) {
          var dObj = rsRes.directions[dk];
          if (!dObj || typeof dObj !== "object") { dirs[dk] = dObj; return; }
          var dClone = Object.assign({}, dObj);
          if (dObj.ana) { dClone.ana = dehydrateAna(dObj.ana, memEcc); }
          dirs[dk] = dClone;
        });
        out.directions = dirs;
      } else {
        out[k] = rsRes[k];
      }
    }
    return out;
  }

  function hydrateRsRes(rsRes) {
    if (!rsRes || typeof rsRes !== "object") { return null; }
    var nModes = Array.isArray(rsRes.modes) ? rsRes.modes.length : 0;
    rsRes.modeAnas = new Array(nModes);
    if (rsRes.directions && typeof rsRes.directions === "object") {
      Object.keys(rsRes.directions).forEach(function (dk) {
        var dObj = rsRes.directions[dk];
        if (dObj && dObj.ana) { hydrateAna(dObj.ana); }
      });
    }
    return rsRes;
  }

  function bucketHasAnyLoad(bucket) {
    if (!bucket || typeof bucket !== "object") { return false; }
    if (global.FrameLoadCases && typeof global.FrameLoadCases.hasCaseLoads === "function") {
      return global.FrameLoadCases.hasCaseLoads(bucket);
    }
    var n1 = Object.keys(bucket.nodeLoads || {}).length;
    var n2 = Object.keys(bucket.memLoads || {}).length;
    var n3 = Object.keys(bucket.areaLoads || {}).length;
    return (n1 + n2 + n3) > 0;
  }

  /* ================= 3. 工程文件包组装与校验还原 ================= */

  function buildProjectBundle(projectName, snap, resState) {
    var name = sanitizeProjectName(projectName);
    var savedAt = new Date().toISOString();
    var hashes = computeInputHashes(snap);
    var memEcc = (snap && snap.memEcc) || {};
    var store = (snap && snap.loadCaseStore) || {};
    resState = resState || {};

    var resultFiles = {};
    var savedModules = [];
    var staticCases = [];
    var staticFileMap = {};

    var rsRes = resState.rsRes || null;
    var hasValidRs = !!(rsRes && rsRes.ok);
    var caseAnas = resState.caseAnas || {};
    var isStaticDirty = !!(resState.dirtyFlags && resState.dirtyFlags.static);

    // 1) 静力单工况（排除反应谱自动注入的方向工况，避免与 spectrum.json 重复存储）
    if (!isStaticDirty && caseAnas && typeof caseAnas === "object") {
      Object.keys(caseAnas).forEach(function (cid) {
        var ca = caseAnas[cid];
        if (!ca || !ca.ok || ca.placeholder) { return; }
        if (SPECTRUM_AUTO_CASES[cid] && hasValidRs && !bucketHasAnyLoad(store[cid])) {
          return;
        }
        var safeCid = cid.replace(/[^A-Za-z0-9_+-]/g, "_");
        var relPath = "static/" + safeCid + ".json";
        resultFiles[relPath] = JSON.stringify(dehydrateAna(ca, memEcc));
        staticCases.push(cid);
        staticFileMap[cid] = relPath;
      });
    }

    // 1b) 外部 OpenSees/xara 求解结果
    var hasXara = false;
    if (resState.anaSource === "xara" && resState.ana && resState.ana.ok) {
      resultFiles["static/xara.json"] = JSON.stringify({
        ana: dehydrateAna(resState.ana, memEcc),
        anaSource: "xara",
        anaXaraMeta: resState.anaXaraMeta || null
      });
      hasXara = true;
    }
    if (staticCases.length || hasXara) {
      savedModules.push("static");
    }

    // 2) 模态与反应谱
    var hasSpectrum = false;
    if (hasValidRs || resState.extModalSpectrum || resState.rsCrossCheck || resState.rsOsRes) {
      var specPack = {
        rsRes: hasValidRs ? dehydrateRsRes(rsRes, memEcc) : null,
        rsRunMeta: resState.rsRunMeta || null,
        rsOwnedModal: !!resState.rsOwnedModal,
        extModalSpectrum: resState.rsOwnedModal ? null : (resState.extModalSpectrum || null),
        rsCrossCheck: resState.rsCrossCheck || null,
        rsOsRes: resState.rsOsRes || null
      };
      resultFiles["spectrum.json"] = JSON.stringify(specPack);
      hasSpectrum = true;
      savedModules.push("spectrum");
    }

    // 3) 构件规范配筋设计结果
    var hasDesign = false;
    if (resState.designRes && typeof resState.designRes === "object") {
      resultFiles["design.json"] = JSON.stringify({ designRes: resState.designRes });
      hasDesign = true;
      savedModules.push("design");
    }

    // 4) 10 章综合指标报告
    var hasOverall = false;
    if (resState.overallRes && typeof resState.overallRes === "object") {
      resultFiles["overall.json"] = JSON.stringify({ overallRes: resState.overallRes });
      hasOverall = true;
      savedModules.push("overall");
    }

    var hasResults = savedModules.length > 0;
    var manifest = {
      app: "FrameLabResults",
      ver: RESULTS_VER,
      projectName: name,
      projectFile: name + ".json",
      savedAt: savedAt,
      hashes: hashes,
      dirtyFlags: resState.dirtyFlags ? Object.assign({}, resState.dirtyFlags) : { static: !staticCases.length, spectrum: !hasSpectrum, design: !hasDesign },
      lastComputeMeta: resState.lastComputeMeta || null,
      anaSource: resState.anaSource || "builtin",
      viewCase: (snap && snap.D && snap.D.viewCase) || "ALL_SUM",
      modules: {
        static: { cases: staticCases, files: staticFileMap, hasXara: hasXara },
        spectrum: hasSpectrum ? {
          file: "spectrum.json",
          ok: hasValidRs,
          method: (rsRes && rsRes.method) || null,
          nModes: (rsRes && Array.isArray(rsRes.modes)) ? rsRes.modes.length : 0
        } : null,
        design: hasDesign ? { file: "design.json", ok: true } : null,
        overall: hasOverall ? { file: "overall.json", ok: true } : null
      }
    };

    if (hasResults) {
      resultFiles["manifest.json"] = JSON.stringify(manifest, null, 2);
    }

    var mainSnap = JSON.parse(JSON.stringify(snap));
    mainSnap.app = "FrameLab";
    mainSnap.ver = FORMAT_VER;
    mainSnap.savedAt = savedAt;
    mainSnap.projectMeta = {
      name: name,
      resultsDir: name,
      hashes: hashes,
      hasResults: hasResults,
      savedModules: savedModules.slice()
    };

    var mainText = JSON.stringify(mainSnap, null, 1);
    var mainBytes = byteLengthUtf8(mainText);
    var resultBytes = 0;
    var rKeys = Object.keys(resultFiles);
    for (var ri = 0; ri < rKeys.length; ri++) {
      resultBytes += byteLengthUtf8(resultFiles[rKeys[ri]]);
    }

    return {
      projectName: name,
      jsonFileName: name + ".json",
      resultsDirName: name,
      hashes: hashes,
      mainSnap: mainSnap,
      mainText: mainText,
      manifest: manifest,
      resultFiles: resultFiles,
      summary: {
        hasResults: hasResults,
        modules: savedModules,
        staticCases: staticCases,
        fileCount: rKeys.length,
        mainBytes: mainBytes,
        resultBytes: resultBytes,
        totalBytes: mainBytes + resultBytes
      }
    };
  }

  function parseJsonSafe(raw) {
    if (raw == null) { return null; }
    if (typeof raw === "object") { return raw; }
    try { return JSON.parse(String(raw)); } catch (e) { return null; }
  }

  function parseProjectBundle(mainJsonRaw, resultFilesMap) {
    var snap = parseJsonSafe(mainJsonRaw);
    if (!snap || !snap.model || !Array.isArray(snap.model.nodes)) {
      throw new Error("主模型 JSON 格式不正确（缺少 model.nodes）");
    }
    var status = {
      found: false,
      restoredModules: [],
      staleModules: [],
      warnings: [],
      savedAt: null
    };
    var emptyOut = { snapshot: snap, results: null, status: status };
    if (!resultFilesMap || typeof resultFilesMap !== "object") {
      return emptyOut;
    }

    // 规范化路径键（反斜杠转正斜杠、去掉前导 ./）
    var normMap = {};
    Object.keys(resultFilesMap).forEach(function (k) {
      var nk = String(k).replace(/\\/g, "/").replace(/^\.\//, "");
      normMap[nk] = resultFilesMap[k];
    });

    var manifest = parseJsonSafe(normMap["manifest.json"]);
    if (!manifest || manifest.app !== "FrameLabResults") {
      return emptyOut;
    }
    status.found = true;
    status.savedAt = manifest.savedAt || null;

    var liveHashes = computeInputHashes(snap);
    var mHashes = manifest.hashes || {};
    var modelOk = !!(mHashes.model && mHashes.model === liveHashes.model);
    var loadOk = !!(mHashes.load && mHashes.load === liveHashes.load);
    var specCfgOk = !!(mHashes.spectrumCfg && mHashes.spectrumCfg === liveHashes.spectrumCfg);
    var desCfgOk = !!(mHashes.designCfg && mHashes.designCfg === liveHashes.designCfg);

    var staticValid = modelOk && loadOk;
    var spectrumValid = modelOk && loadOk && specCfgOk;
    var designValid = spectrumValid && desCfgOk;

    if (!staticValid) {
      status.staleModules = ["static", "spectrum", "design", "overall"];
      status.warnings.push("模型或荷载已变更，结果文件夹中的旧计算结果已过期，未自动载入。");
      return emptyOut;
    }

    var results = {
      caseAnas: {},
      ana: null,
      anaSource: "builtin",
      anaXaraMeta: null,
      rsRes: null,
      rsRunMeta: null,
      rsOwnedModal: false,
      extModalSpectrum: null,
      rsCrossCheck: null,
      rsOsRes: null,
      designRes: null,
      overallRes: null,
      lastComputeMeta: manifest.lastComputeMeta || null,
      dirtyFlags: {
        static: true,
        spectrum: true,
        design: true
      }
    };

    var mods = manifest.modules || {};

    // 1) 静力结果
    if (mods.static && mods.static.files) {
      var loadedCount = 0;
      Object.keys(mods.static.files).forEach(function (cid) {
        var fp = mods.static.files[cid];
        var parsed = parseJsonSafe(normMap[fp]);
        if (parsed && parsed.ok) {
          results.caseAnas[cid] = hydrateAna(parsed);
          loadedCount++;
        }
      });
      if (mods.static.hasXara) {
        var xData = parseJsonSafe(normMap["static/xara.json"]);
        if (xData && xData.ana && xData.ana.ok) {
          results.ana = hydrateAna(xData.ana);
          results.anaSource = xData.anaSource || "xara";
          results.anaXaraMeta = xData.anaXaraMeta || null;
          loadedCount++;
        }
      }
      if (loadedCount > 0) {
        results.dirtyFlags.static = !!(manifest.dirtyFlags && manifest.dirtyFlags.static);
        status.restoredModules.push("static");
      }
    }

    // 2) 反应谱结果
    if (mods.spectrum && mods.spectrum.file) {
      if (spectrumValid) {
        var spData = parseJsonSafe(normMap[mods.spectrum.file]);
        if (spData) {
          if (spData.rsRes && spData.rsRes.ok) {
            results.rsRes = hydrateRsRes(spData.rsRes);
            results.rsRunMeta = spData.rsRunMeta || null;
            results.rsOwnedModal = !!spData.rsOwnedModal;
            results.extModalSpectrum = results.rsOwnedModal
              ? (results.rsRes.modalSpectrum || null)
              : (spData.extModalSpectrum || null);
            results.dirtyFlags.spectrum = !!(manifest.dirtyFlags && manifest.dirtyFlags.spectrum);
            status.restoredModules.push("spectrum");
          } else if (spData.extModalSpectrum) {
            results.extModalSpectrum = spData.extModalSpectrum;
          }
          results.rsCrossCheck = spData.rsCrossCheck || null;
          results.rsOsRes = spData.rsOsRes || null;
        }
      } else {
        status.staleModules.push("spectrum");
        status.warnings.push("抗震/反应谱参数已变更，反应谱结果已标脏待重算。");
      }
    }

    // 3) 设计与综合指标
    if (mods.design && mods.design.file) {
      if (designValid) {
        var dData = parseJsonSafe(normMap[mods.design.file]);
        if (dData && dData.designRes) {
          results.designRes = dData.designRes;
          results.dirtyFlags.design = !!(manifest.dirtyFlags && manifest.dirtyFlags.design);
          status.restoredModules.push("design");
        }
      } else {
        status.staleModules.push("design");
        status.warnings.push("设计规范或配筋参数已变更，设计结果已标脏待重算。");
      }
    }

    if (mods.overall && mods.overall.file) {
      if (designValid) {
        var oData = parseJsonSafe(normMap[mods.overall.file]);
        if (oData && oData.overallRes) {
          results.overallRes = oData.overallRes;
          status.restoredModules.push("overall");
        }
      } else {
        status.staleModules.push("overall");
      }
    }

    return {
      snapshot: snap,
      results: status.restoredModules.length ? results : null,
      status: status
    };
  }

  /* ================= 4. 零依赖 UTF-8 / CRC32 / ZIP 编解码 ================= */

  var _textEncoder = (typeof TextEncoder !== "undefined") ? new TextEncoder() : null;
  var _textDecoder = (typeof TextDecoder !== "undefined") ? new TextDecoder("utf-8") : null;

  function toUtf8Bytes(str) {
    if (str instanceof Uint8Array) { return str; }
    if (_textEncoder) { return _textEncoder.encode(String(str)); }
    if (typeof Buffer !== "undefined") { return new Uint8Array(Buffer.from(String(str), "utf8")); }
    var s = unescape(encodeURIComponent(String(str)));
    var arr = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) { arr[i] = s.charCodeAt(i); }
    return arr;
  }

  function fromUtf8Bytes(bytes) {
    if (_textDecoder) { return _textDecoder.decode(bytes); }
    if (typeof Buffer !== "undefined") { return Buffer.from(bytes).toString("utf8"); }
    var bin = "";
    for (var i = 0; i < bytes.length; i++) { bin += String.fromCharCode(bytes[i]); }
    return decodeURIComponent(escape(bin));
  }

  function byteLengthUtf8(str) {
    return toUtf8Bytes(str).length;
  }

  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var i = 0; i < 256; i++) {
      var c = i;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function dosTimeDate(dt) {
    dt = dt || new Date();
    var yr = Math.max(1980, dt.getFullYear()) - 1980;
    var dosDate = ((yr & 0x7f) << 9) | (((dt.getMonth() + 1) & 0x0f) << 5) | (dt.getDate() & 0x1f);
    var dosTime = ((dt.getHours() & 0x1f) << 11) | ((dt.getMinutes() & 0x3f) << 5) | ((dt.getSeconds() >> 1) & 0x1f);
    return { time: dosTime, date: dosDate };
  }

  // 生成标准 ZIP（STORE 无压缩，UTF-8 文件名，Windows/macOS/Linux/7-Zip/Python 通用）
  function encodeZip(entries) {
    var now = dosTimeDate(new Date());
    var locals = [];
    var centrals = [];
    var offset = 0;

    for (var i = 0; i < entries.length; i++) {
      var ent = entries[i];
      var nameBytes = toUtf8Bytes(String(ent.path).replace(/\\/g, "/").replace(/^\/+/, ""));
      var dataBytes = toUtf8Bytes(ent.data);
      var crc = crc32(dataBytes);
      var sz = dataBytes.length;

      var lh = new Uint8Array(30 + nameBytes.length);
      var ldv = new DataView(lh.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true);          // version needed: 2.0
      ldv.setUint16(6, 0x0800, true);      // UTF-8 filename flag
      ldv.setUint16(8, 0, true);           // method: STORE
      ldv.setUint16(10, now.time, true);
      ldv.setUint16(12, now.date, true);
      ldv.setUint32(14, crc, true);
      ldv.setUint32(18, sz, true);
      ldv.setUint32(22, sz, true);
      ldv.setUint16(26, nameBytes.length, true);
      ldv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      locals.push(lh, dataBytes);

      var ch = new Uint8Array(46 + nameBytes.length);
      var cdv = new DataView(ch.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 20, true);
      cdv.setUint16(6, 20, true);
      cdv.setUint16(8, 0x0800, true);
      cdv.setUint16(10, 0, true);
      cdv.setUint16(12, now.time, true);
      cdv.setUint16(14, now.date, true);
      cdv.setUint32(16, crc, true);
      cdv.setUint32(20, sz, true);
      cdv.setUint32(24, sz, true);
      cdv.setUint16(28, nameBytes.length, true);
      cdv.setUint16(30, 0, true);
      cdv.setUint16(32, 0, true);
      cdv.setUint16(34, 0, true);
      cdv.setUint16(36, 0, true);
      cdv.setUint32(38, 0, true);
      cdv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centrals.push(ch);

      offset += lh.length + dataBytes.length;
    }

    var cdSize = 0;
    for (var c = 0; c < centrals.length; c++) { cdSize += centrals[c].length; }

    var eocd = new Uint8Array(22);
    var edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(4, 0, true);
    edv.setUint16(6, 0, true);
    edv.setUint16(8, entries.length, true);
    edv.setUint16(10, entries.length, true);
    edv.setUint32(12, cdSize, true);
    edv.setUint32(16, offset, true);
    edv.setUint16(20, 0, true);

    var totalLen = offset + cdSize + eocd.length;
    var out = new Uint8Array(totalLen);
    var pos = 0;
    for (var a = 0; a < locals.length; a++) { out.set(locals[a], pos); pos += locals[a].length; }
    for (var b = 0; b < centrals.length; b++) { out.set(centrals[b], pos); pos += centrals[b].length; }
    out.set(eocd, pos);
    return out;
  }

  function inflateRawBytes(compBytes) {
    if (typeof DecompressionStream !== "undefined") {
      var ds = new DecompressionStream("deflate-raw");
      var writer = ds.writable.getWriter();
      writer.write(compBytes);
      writer.close();
      return new Response(ds.readable).arrayBuffer().then(function (ab) {
        return new Uint8Array(ab);
      });
    }
    if (typeof require === "function") {
      try {
        var zlib = require("zlib");
        return Promise.resolve(new Uint8Array(zlib.inflateRawSync(Buffer.from(compBytes))));
      } catch (e) {}
    }
    return Promise.reject(new Error("当前环境不支持解压 DEFLATE 压缩的 ZIP，请先解压后再用「打开工程文件夹」读取。"));
  }

  // 解析标准 ZIP（支持 STORE=0 与 DEFLATE=8，兼容 Windows/7-Zip 手动打包的工程）
  function decodeZip(buf) {
    var u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    // 从末尾向前查找 EOCD (0x06054b50)
    var eocdPos = -1;
    var minPos = Math.max(0, u8.length - 65557);
    for (var p = u8.length - 22; p >= minPos; p--) {
      if (dv.getUint32(p, true) === 0x06054b50) { eocdPos = p; break; }
    }
    if (eocdPos < 0) {
      return Promise.reject(new Error("无效的 ZIP 文件（未找到目录尾记录）"));
    }
    var totalEntries = dv.getUint16(eocdPos + 10, true);
    var cdOffset = dv.getUint32(eocdPos + 16, true);
    var files = {};
    var tasks = [];
    var cur = cdOffset;

    for (var i = 0; i < totalEntries; i++) {
      if (cur + 46 > u8.length || dv.getUint32(cur, true) !== 0x02014b50) { break; }
      var method = dv.getUint16(cur + 10, true);
      var compSize = dv.getUint32(cur + 20, true);
      var nameLen = dv.getUint16(cur + 28, true);
      var extraLen = dv.getUint16(cur + 30, true);
      var commentLen = dv.getUint16(cur + 32, true);
      var localOff = dv.getUint32(cur + 42, true);
      var nameBytes = u8.subarray(cur + 46, cur + 46 + nameLen);
      var fileName = fromUtf8Bytes(nameBytes).replace(/\\/g, "/").replace(/^\/+/, "");
      cur += 46 + nameLen + extraLen + commentLen;

      if (!fileName || fileName.endsWith("/")) { continue; }
      if (localOff + 30 > u8.length || dv.getUint32(localOff, true) !== 0x04034b50) { continue; }
      var lNameLen = dv.getUint16(localOff + 26, true);
      var lExtraLen = dv.getUint16(localOff + 28, true);
      var dataStart = localOff + 30 + lNameLen + lExtraLen;
      var slice = u8.slice(dataStart, dataStart + compSize);

      (function (fn, mth, sl) {
        if (mth === 0) {
          files[fn] = sl;
        } else if (mth === 8) {
          tasks.push(inflateRawBytes(sl).then(function (plain) { files[fn] = plain; }));
        } else {
          tasks.push(Promise.reject(new Error("不支持的 ZIP 压缩方式：" + mth)));
        }
      })(fileName, method, slice);
    }

    return Promise.all(tasks).then(function () { return files; });
  }

  function encodeBundleToZip(bundle) {
    var entries = [{ path: bundle.jsonFileName, data: bundle.mainText }];
    Object.keys(bundle.resultFiles || {}).forEach(function (rel) {
      entries.push({ path: bundle.resultsDirName + "/" + rel, data: bundle.resultFiles[rel] });
    });
    return encodeZip(entries);
  }

  // 从任意扁平路径集合（ZIP 或 webkitdirectory）中识别工程列表
  function discoverProjectsInPathMap(paths) {
    var pathSet = {};
    var normList = paths.map(function (p) {
      var np = String(p).replace(/\\/g, "/").replace(/^\/+/, "");
      pathSet[np] = true;
      return np;
    });

    // 若所有文件共享同一个顶层前缀目录（如 webkitdirectory 选了父目录），剥离公共前缀
    var prefix = "";
    var firstSegs = {};
    normList.forEach(function (p) {
      var idx = p.indexOf("/");
      if (idx > 0) { firstSegs[p.slice(0, idx)] = true; }
      else { firstSegs[""] = true; }
    });
    var segKeys = Object.keys(firstSegs);
    if (segKeys.length === 1 && segKeys[0] !== "") {
      var candPrefix = segKeys[0] + "/";
      // 仅当该顶层目录内确实直接包含 .json 文件时剥离（否则可能是直接选了结果目录）
      var hasTopJson = normList.some(function (p) {
        var rest = p.slice(candPrefix.length);
        return rest.indexOf("/") < 0 && /\.json$/i.test(rest) && rest.toLowerCase() !== "manifest.json";
      });
      if (hasTopJson) { prefix = candPrefix; }
    }

    var projects = [];
    var onlyManifest = false;
    normList.forEach(function (full) {
      var rel = prefix ? full.slice(prefix.length) : full;
      if (rel.indexOf("/") >= 0) { return; }
      if (rel.toLowerCase() === "manifest.json") { onlyManifest = true; return; }
      if (!/\.json$/i.test(rel)) { return; }
      var baseName = rel.replace(/\.json$/i, "");
      var resPrefix = prefix + baseName + "/";
      var hasManifest = !!pathSet[resPrefix + "manifest.json"];
      var resPaths = normList.filter(function (p) { return p.indexOf(resPrefix) === 0; });
      projects.push({
        name: baseName,
        jsonPath: full,
        resultsPrefix: resPrefix,
        hasResults: hasManifest,
        resultFilePaths: resPaths
      });
    });

    // 如果选中的直接是某个结果目录（顶层只有 manifest.json），给出明确提示标记
    if (!projects.length && !onlyManifest && segKeys.length === 1 && segKeys[0] !== "") {
      var p2 = segKeys[0] + "/";
      if (pathSet[p2 + "manifest.json"]) { onlyManifest = true; }
    }

    projects.sort(function (a, b) {
      if (a.hasResults !== b.hasResults) { return a.hasResults ? -1 : 1; }
      return a.name.localeCompare(b.name, "zh-CN");
    });
    return { projects: projects, pickedResultsSubdir: onlyManifest && !projects.length };
  }

  function decodeZipToProjects(arrayBuf) {
    return decodeZip(arrayBuf).then(function (rawFiles) {
      var keys = Object.keys(rawFiles);
      var disc = discoverProjectsInPathMap(keys);
      return {
        rawFiles: rawFiles,
        projects: disc.projects,
        pickedResultsSubdir: disc.pickedResultsSubdir,
        extractProject: function (projEntry) {
          var mainText = fromUtf8Bytes(rawFiles[projEntry.jsonPath]);
          var resMap = {};
          (projEntry.resultFilePaths || []).forEach(function (fp) {
            var rel = fp.slice(projEntry.resultsPrefix.length);
            resMap[rel] = fromUtf8Bytes(rawFiles[fp]);
          });
          return parseProjectBundle(mainText, Object.keys(resMap).length ? resMap : null);
        }
      };
    });
  }

  /* ================= 5. 浏览器 File System Access API 适配器 ================= */

  function supportsFSA() {
    return typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
  }

  async function writeTextToDir(rootHandle, relPath, text) {
    var parts = relPath.replace(/\\/g, "/").split("/").filter(Boolean);
    var dir = rootHandle;
    for (var i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i], { create: true });
    }
    var fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
    var wr = await fh.createWritable();
    await wr.write(text);
    await wr.close();
  }

  async function readTextFromDir(rootHandle, relPath) {
    var parts = relPath.replace(/\\/g, "/").split("/").filter(Boolean);
    var dir = rootHandle;
    for (var i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i]);
    }
    var fh = await dir.getFileHandle(parts[parts.length - 1]);
    var f = await fh.getFile();
    return await f.text();
  }

  async function cleanupStaleFsaResults(resDirHandle, expectedSet) {
    async function walk(dh, prefix) {
      for await (var pair of dh.entries()) {
        var name = pair[0], handle = pair[1];
        var rel = prefix ? (prefix + "/" + name) : name;
        if (handle.kind === "directory") {
          await walk(handle, rel);
        } else if (!expectedSet[rel]) {
          try { await dh.removeEntry(name); } catch (e) {}
        }
      }
    }
    try { await walk(resDirHandle, ""); } catch (e) {}
  }

  async function saveBundleToFsaDir(dirHandle, bundle) {
    await writeTextToDir(dirHandle, bundle.jsonFileName, bundle.mainText);
    var rKeys = Object.keys(bundle.resultFiles || {});
    if (rKeys.length) {
      var resDir = await dirHandle.getDirectoryHandle(bundle.resultsDirName, { create: true });
      var expected = {};
      for (var i = 0; i < rKeys.length; i++) {
        var rel = rKeys[i];
        expected[rel] = true;
        await writeTextToDir(resDir, rel, bundle.resultFiles[rel]);
      }
      await cleanupStaleFsaResults(resDir, expected);
    }
    return {
      ok: true,
      projectName: bundle.projectName,
      jsonFileName: bundle.jsonFileName,
      resultsDirName: bundle.resultsDirName,
      summary: bundle.summary
    };
  }

  async function scanFsaDir(dirHandle) {
    var jsonFiles = [];
    var dirs = {};
    var hasRootManifest = false;
    for await (var pair of dirHandle.entries()) {
      var name = pair[0], handle = pair[1];
      if (handle.kind === "directory") {
        dirs[name] = handle;
      } else if (handle.kind === "file") {
        if (name.toLowerCase() === "manifest.json") { hasRootManifest = true; }
        else if (/\.json$/i.test(name)) { jsonFiles.push({ name: name, handle: handle }); }
      }
    }
    var projects = [];
    for (var i = 0; i < jsonFiles.length; i++) {
      var jf = jsonFiles[i];
      var baseName = jf.name.replace(/\.json$/i, "");
      var hasResults = false;
      var savedAt = null;
      var modules = [];
      if (dirs[baseName]) {
        try {
          var mTxt = await readTextFromDir(dirs[baseName], "manifest.json");
          var mf = parseJsonSafe(mTxt);
          if (mf && mf.app === "FrameLabResults") {
            hasResults = true;
            savedAt = mf.savedAt || null;
            if (mf.modules) {
              if (mf.modules.static && ((mf.modules.static.cases || []).length || mf.modules.static.hasXara)) { modules.push("static"); }
              if (mf.modules.spectrum) { modules.push("spectrum"); }
              if (mf.modules.design) { modules.push("design"); }
              if (mf.modules.overall) { modules.push("overall"); }
            }
          }
        } catch (e) {}
      }
      var fObj = null;
      try { fObj = await jf.handle.getFile(); } catch (e2) {}
      projects.push({
        name: baseName,
        jsonFileName: jf.name,
        hasResults: hasResults,
        savedAt: savedAt || (fObj ? new Date(fObj.lastModified).toISOString() : null),
        size: fObj ? fObj.size : 0,
        modules: modules
      });
    }
    projects.sort(function (a, b) {
      if (a.hasResults !== b.hasResults) { return a.hasResults ? -1 : 1; }
      return String(b.savedAt || "").localeCompare(String(a.savedAt || ""));
    });
    return { projects: projects, pickedResultsSubdir: hasRootManifest && !projects.length };
  }

  async function loadBundleFromFsaDir(dirHandle, projectName) {
    var baseName = sanitizeProjectName(projectName);
    var mainText = await readTextFromDir(dirHandle, baseName + ".json");
    var resMap = null;
    try {
      var resDir = await dirHandle.getDirectoryHandle(baseName);
      var mfText = await readTextFromDir(resDir, "manifest.json");
      var mf = parseJsonSafe(mfText);
      if (mf && mf.app === "FrameLabResults") {
        resMap = { "manifest.json": mfText };
        var toRead = [];
        var mods = mf.modules || {};
        if (mods.static && mods.static.files) {
          Object.keys(mods.static.files).forEach(function (cid) { toRead.push(mods.static.files[cid]); });
          if (mods.static.hasXara) { toRead.push("static/xara.json"); }
        }
        if (mods.spectrum && mods.spectrum.file) { toRead.push(mods.spectrum.file); }
        if (mods.design && mods.design.file) { toRead.push(mods.design.file); }
        if (mods.overall && mods.overall.file) { toRead.push(mods.overall.file); }
        for (var i = 0; i < toRead.length; i++) {
          var rel = toRead[i];
          try { resMap[rel] = await readTextFromDir(resDir, rel); } catch (eR) {}
        }
      }
    } catch (eNoDir) {}
    return parseProjectBundle(mainText, resMap);
  }

  /* ================= 6. webkitdirectory FileList 适配器（file:// 通用） ================= */

  function scanFileList(fileList) {
    var byPath = {};
    var paths = [];
    for (var i = 0; i < fileList.length; i++) {
      var f = fileList[i];
      var rp = String(f.webkitRelativePath || f.name).replace(/\\/g, "/").replace(/^\/+/, "");
      byPath[rp] = f;
      paths.push(rp);
    }
    var disc = discoverProjectsInPathMap(paths);
    return {
      byPath: byPath,
      projects: disc.projects,
      pickedResultsSubdir: disc.pickedResultsSubdir
    };
  }

  function readFileAsText(file) {
    return new Promise(function (resolve, reject) {
      if (typeof file.text === "function") {
        file.text().then(resolve, reject);
        return;
      }
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result)); };
      r.onerror = function () { reject(new Error("文件读取失败：" + file.name)); };
      r.readAsText(file);
    });
  }

  async function loadBundleFromFileList(scanRes, projEntry) {
    var mainFile = scanRes.byPath[projEntry.jsonPath];
    if (!mainFile) { throw new Error("未找到主模型文件：" + projEntry.jsonPath); }
    var mainText = await readFileAsText(mainFile);
    var resMap = null;
    if (projEntry.hasResults && projEntry.resultFilePaths && projEntry.resultFilePaths.length) {
      resMap = {};
      for (var i = 0; i < projEntry.resultFilePaths.length; i++) {
        var fp = projEntry.resultFilePaths[i];
        var rel = fp.slice(projEntry.resultsPrefix.length);
        var f = scanRes.byPath[fp];
        if (f && /\.json$/i.test(rel)) {
          try { resMap[rel] = await readFileAsText(f); } catch (eR) {}
        }
      }
    }
    return parseProjectBundle(mainText, resMap);
  }

  /* ================= 7. 本地桥接服务 (xara_server.py) 适配器 ================= */

  function detectServerBases() {
    var list = [];
    if (typeof location !== "undefined" && /^https?:$/i.test(location.protocol || "")) {
      list.push(location.origin);
    }
    if (list.indexOf("http://127.0.0.1:8007") < 0) {
      list.push("http://127.0.0.1:8007");
    }
    return list;
  }

  async function probeServerBridge() {
    if (typeof fetch !== "function") { return null; }
    var bases = detectServerBases();
    for (var i = 0; i < bases.length; i++) {
      var base = bases[i];
      try {
        var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        var tid = ctrl ? setTimeout(function () { ctrl.abort(); }, 1200) : null;
        var r = await fetch(base + "/api/health", ctrl ? { signal: ctrl.signal } : undefined);
        if (tid) { clearTimeout(tid); }
        if (r && r.ok) {
          var j = await r.json();
          if (j && j.ok && j.projects_api) {
            return { baseUrl: base, projectsDir: j.projects_dir || "projects" };
          }
        }
      } catch (e) {}
    }
    return null;
  }

  async function listServerProjects(baseUrl) {
    var r = await fetch(baseUrl + "/api/projects");
    var j = await r.json();
    if (!r.ok || !j.ok) { throw new Error((j && j.error) || "获取工程列表失败"); }
    return j;
  }

  async function saveBundleToServer(baseUrl, bundle) {
    var r = await fetch(baseUrl + "/api/project/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: bundle.projectName,
        mainText: bundle.mainText,
        resultFiles: bundle.resultFiles
      })
    });
    var j = await r.json();
    if (!r.ok || !j.ok) { throw new Error((j && j.error) || "保存到本地服务失败"); }
    return j;
  }

  async function loadBundleFromServer(baseUrl, projectName) {
    var r = await fetch(baseUrl + "/api/project/load?name=" + encodeURIComponent(projectName));
    var j = await r.json();
    if (!r.ok || !j.ok) { throw new Error((j && j.error) || "从本地服务读取失败"); }
    return parseProjectBundle(j.mainText, j.resultFiles || null);
  }

  /* ================= 8. Neutralino 桌面版适配器 ================= */

  function hasNeutralinoFS() {
    return typeof window !== "undefined" && window.Neutralino && window.Neutralino.filesystem && window.Neutralino.os;
  }

  function joinPath(a, b) {
    var sep = (a.indexOf("\\") >= 0 && a.indexOf("/") < 0) ? "\\" : "/";
    return a.replace(/[\\/]+$/, "") + sep + b.replace(/^[\\/]+/, "").replace(/\//g, sep);
  }

  function splitDirBase(filePath) {
    var s = String(filePath || "");
    var idx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
    var dir = idx >= 0 ? s.slice(0, idx) : ".";
    var base = idx >= 0 ? s.slice(idx + 1) : s;
    return { dir: dir, base: base, name: base.replace(/\.json$/i, "") };
  }

  async function saveBundleToNeutralino(filePath, bundle) {
    var fs = window.Neutralino.filesystem;
    var sp = splitDirBase(filePath);
    var jsonPath = /\.json$/i.test(filePath) ? filePath : (filePath + ".json");
    await fs.writeFile(jsonPath, bundle.mainText);
    var rKeys = Object.keys(bundle.resultFiles || {});
    if (rKeys.length) {
      var resRoot = joinPath(sp.dir, sp.name);
      try { await fs.createDirectory(resRoot); } catch (e1) {}
      var createdDirs = {};
      for (var i = 0; i < rKeys.length; i++) {
        var rel = rKeys[i];
        var slash = rel.lastIndexOf("/");
        if (slash > 0) {
          var subDir = joinPath(resRoot, rel.slice(0, slash));
          if (!createdDirs[subDir]) {
            try { await fs.createDirectory(subDir); } catch (e2) {}
            createdDirs[subDir] = true;
          }
        }
        await fs.writeFile(joinPath(resRoot, rel), bundle.resultFiles[rel]);
      }
    }
    return { ok: true, jsonPath: jsonPath, resultsDir: joinPath(sp.dir, sp.name), summary: bundle.summary };
  }

  async function loadBundleFromNeutralino(filePath) {
    var fs = window.Neutralino.filesystem;
    var sp = splitDirBase(filePath);
    var mainText = await fs.readFile(filePath);
    var resMap = null;
    try {
      var resRoot = joinPath(sp.dir, sp.name);
      var mfText = await fs.readFile(joinPath(resRoot, "manifest.json"));
      var mf = parseJsonSafe(mfText);
      if (mf && mf.app === "FrameLabResults") {
        resMap = { "manifest.json": mfText };
        var toRead = [];
        var mods = mf.modules || {};
        if (mods.static && mods.static.files) {
          Object.keys(mods.static.files).forEach(function (cid) { toRead.push(mods.static.files[cid]); });
          if (mods.static.hasXara) { toRead.push("static/xara.json"); }
        }
        if (mods.spectrum && mods.spectrum.file) { toRead.push(mods.spectrum.file); }
        if (mods.design && mods.design.file) { toRead.push(mods.design.file); }
        if (mods.overall && mods.overall.file) { toRead.push(mods.overall.file); }
        for (var i = 0; i < toRead.length; i++) {
          try { resMap[toRead[i]] = await fs.readFile(joinPath(resRoot, toRead[i])); } catch (eR) {}
        }
      }
    } catch (eNo) {}
    return parseProjectBundle(mainText, resMap);
  }

  /* ================= 9. Node.js 文件系统适配器 ================= */

  function saveBundleToNodeFs(dirPath, bundle) {
    if (typeof require !== "function") { throw new Error("Node fs 仅在 Node.js 环境可用"); }
    var fs = require("fs");
    var path = require("path");
    fs.mkdirSync(dirPath, { recursive: true });
    var jsonPath = path.join(dirPath, bundle.jsonFileName);
    fs.writeFileSync(jsonPath, bundle.mainText, "utf8");
    var resDir = path.join(dirPath, bundle.resultsDirName);
    var rKeys = Object.keys(bundle.resultFiles || {});
    if (rKeys.length) {
      fs.mkdirSync(resDir, { recursive: true });
      var expected = {};
      rKeys.forEach(function (rel) {
        expected[rel] = true;
        var dst = path.join(resDir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, bundle.resultFiles[rel], "utf8");
      });
      // 清理旧的过期子文件
      (function clean(dir, prefix) {
        fs.readdirSync(dir, { withFileTypes: true }).forEach(function (ent) {
          var rel = prefix ? (prefix + "/" + ent.name) : ent.name;
          var full = path.join(dir, ent.name);
          if (ent.isDirectory()) { clean(full, rel); }
          else if (!expected[rel]) { try { fs.unlinkSync(full); } catch (e) {} }
        });
      })(resDir, "");
    }
    return { ok: true, jsonPath: jsonPath, resultsDir: resDir, summary: bundle.summary };
  }

  function loadBundleFromNodeFs(jsonFilePath) {
    if (typeof require !== "function") { throw new Error("Node fs 仅在 Node.js 环境可用"); }
    var fs = require("fs");
    var path = require("path");
    var mainText = fs.readFileSync(jsonFilePath, "utf8");
    var dir = path.dirname(jsonFilePath);
    var baseName = path.basename(jsonFilePath).replace(/\.json$/i, "");
    var resDir = path.join(dir, baseName);
    var resMap = null;
    var mfPath = path.join(resDir, "manifest.json");
    if (fs.existsSync(mfPath)) {
      var mfText = fs.readFileSync(mfPath, "utf8");
      var mf = parseJsonSafe(mfText);
      if (mf && mf.app === "FrameLabResults") {
        resMap = { "manifest.json": mfText };
        var toRead = [];
        var mods = mf.modules || {};
        if (mods.static && mods.static.files) {
          Object.keys(mods.static.files).forEach(function (cid) { toRead.push(mods.static.files[cid]); });
          if (mods.static.hasXara) { toRead.push("static/xara.json"); }
        }
        if (mods.spectrum && mods.spectrum.file) { toRead.push(mods.spectrum.file); }
        if (mods.design && mods.design.file) { toRead.push(mods.design.file); }
        if (mods.overall && mods.overall.file) { toRead.push(mods.overall.file); }
        toRead.forEach(function (rel) {
          var fp = path.join(resDir, rel);
          if (fs.existsSync(fp)) {
            resMap[rel] = fs.readFileSync(fp, "utf8");
          }
        });
      }
    }
    return parseProjectBundle(mainText, resMap);
  }

  function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) { return n + " B"; }
    if (n < 1024 * 1024) { return (n / 1024).toFixed(1) + " KB"; }
    return (n / (1024 * 1024)).toFixed(2) + " MB";
  }

  var api = {
    FORMAT_VER: FORMAT_VER,
    RESULTS_VER: RESULTS_VER,
    sanitizeProjectName: sanitizeProjectName,
    computeInputHashes: computeInputHashes,
    dehydrateAna: dehydrateAna,
    hydrateAna: hydrateAna,
    dehydrateRsRes: dehydrateRsRes,
    hydrateRsRes: hydrateRsRes,
    buildProjectBundle: buildProjectBundle,
    parseProjectBundle: parseProjectBundle,
    encodeZip: encodeZip,
    decodeZip: decodeZip,
    encodeBundleToZip: encodeBundleToZip,
    decodeZipToProjects: decodeZipToProjects,
    discoverProjectsInPathMap: discoverProjectsInPathMap,
    supportsFSA: supportsFSA,
    saveBundleToFsaDir: saveBundleToFsaDir,
    scanFsaDir: scanFsaDir,
    loadBundleFromFsaDir: loadBundleFromFsaDir,
    scanFileList: scanFileList,
    loadBundleFromFileList: loadBundleFromFileList,
    probeServerBridge: probeServerBridge,
    listServerProjects: listServerProjects,
    saveBundleToServer: saveBundleToServer,
    loadBundleFromServer: loadBundleFromServer,
    hasNeutralinoFS: hasNeutralinoFS,
    saveBundleToNeutralino: saveBundleToNeutralino,
    loadBundleFromNeutralino: loadBundleFromNeutralino,
    saveBundleToNodeFs: saveBundleToNodeFs,
    loadBundleFromNodeFs: loadBundleFromNodeFs,
    formatBytes: formatBytes
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (global) {
    global.FrameProjectIO = api;
  }
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this));
