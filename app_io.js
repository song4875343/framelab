/* ============================================================================
 * FrameLab 工程输入输出与配筋简图导出模块 (app_io.js)
 * - 工程拆分保存 / 打开 / 自动保存草稿 / ZIP & 文件夹 & OpenSees 导入
 * - 全楼平面配筋简图浮动控制条与 SVG / DXF / HTML / PDF 导出
 * 约定：对宿主 index.html 仅做只读状态访问（通过 FrameAppIO.init(host) 注入），不直接篡改宿主变量。
 * ============================================================================ */
(function (global) {
  "use strict";

  function init(H) {
    var $ = function (id) { return document.getElementById(id); };
    var qAll = function (sel) { return (document && document.querySelectorAll) ? document.querySelectorAll(sel) : []; };

    // 钢结构项目（门刚/多高层钢框架/空间钢构）：配筋导出中「实配钢筋」图模式切换为杆件计算长度
    function isSteelProjIO() {
      var c = (H.D && H.D.overallCfg) || {};
      return c.structMat === "steel" ||
        c.structSys === "portal_frame" || c.structSys === "steel_frame" || c.structSys === "steel_brace";
    }

    /* ================= 工程拆分保存/打开（主模型 JSON + 同名结果文件夹） ================= */
    function pioEscHtml(s) {
      return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }
    var _projToastTimer = null;
    function showProjToast(msg, isWarn, durationMs) {
      var el = $("projToast");
      if (!el) { return; }
      el.textContent = msg;
      el.classList.toggle("warn", !!isWarn);
      el.classList.remove("hidden");
      if (_projToastTimer) { clearTimeout(_projToastTimer); }
      _projToastTimer = setTimeout(function () {
        el.classList.add("hidden");
      }, durationMs || 4200);
    }

    function closeProjIoModal() {
      var m = $("projIoModal");
      if (m) { m.classList.add("hidden"); }
    }
    if ($("projIoClose")) { $("projIoClose").addEventListener("click", closeProjIoModal); }
    if ($("projIoModal")) {
      $("projIoModal").addEventListener("click", function (ev) {
        if (ev.target === $("projIoModal")) { closeProjIoModal(); }
      });
    }

    function collectResultsState(opts) {
      opts = opts || {};
      var hasStatic = !!(H.caseAnas && Object.keys(H.caseAnas).some(function (k) { return H.caseAnas[k] && H.caseAnas[k].ok; }));
      var hasXara = !!(H.anaSource === "xara" && H.ana && H.ana.ok);
      var hasRs = !!(H.rsRes && H.rsRes.ok);
      var hasDesign = !!H.designRes;
      var hasOverall = !!H.overallRes;
      if (opts.onlyIfAny && !hasStatic && !hasXara && !hasRs && !hasDesign && !hasOverall && !H.extModalSpectrum) {
        return null;
      }
      return {
        ana: H.ana,
        caseAnas: H.caseAnas,
        anaSource: H.anaSource,
        anaXaraMeta: H.anaXaraMeta,
        rsRes: H.rsRes,
        rsRunMeta: H.rsRunMeta,
        rsOwnedModal: H.rsOwnedModal,
        extModalSpectrum: H.extModalSpectrum,
        rsCrossCheck: H.rsCrossCheck,
        rsOsRes: H.rsOsRes,
        designRes: H.designRes,
        overallRes: H.overallRes,
        dirtyFlags: {
          static: !!H.dirtyFlags.static,
          spectrum: !!H.dirtyFlags.spectrum,
          design: !!H.dirtyFlags.design
        },
        lastComputeMeta: H.lastComputeMeta ? Object.assign({}, H.lastComputeMeta) : null,
        lastExecSource: H.lastExecSource || ""
      };
    }

    function formatModuleTagsHtml(mods) {
      var labels = { static: "静力结果", spectrum: "模态/反应谱", design: "配筋设计", overall: "综合指标" };
      if (!mods || !mods.length) {
        return '<span class="pio-tag">仅模型（尚无计算结果）</span>';
      }
      return mods.map(function (m) {
        return '<span class="pio-tag ok">✔ ' + (labels[m] || m) + '</span>';
      }).join("");
    }

    function downloadBlob(blob, filename) {
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 250);
    }

    function buildCurrentProjectBundle(nameOverride) {
      var curDoc = H.docById(H.activeDocId);
      var rawName = nameOverride || (curDoc && curDoc.io && curDoc.io.projectName) || (curDoc && curDoc.name) || "";
      var snap = H.buildSnapshot();
      var resState = collectResultsState();
      if (window.FrameProjectIO && FrameProjectIO.buildProjectBundle) {
        return FrameProjectIO.buildProjectBundle(rawName, snap, resState);
      }
      return null;
    }

    function applyLoadedProjectBundle(parsed, fallbackName, ioBinding) {
      if (!parsed || !parsed.snapshot) { return; }
      var name = (parsed.snapshot.projectMeta && parsed.snapshot.projectMeta.name) || fallbackName || "导入的工程";
      H.openDocument(name, parsed.snapshot, {
        results: parsed.results || null,
        io: ioBinding || null
      });
      var st = parsed.status || {};
      var modNames = { static: "静力", spectrum: "反应谱", design: "设计", overall: "综合指标" };
      if (st.restoredModules && st.restoredModules.length) {
        var restoredTxt = st.restoredModules.map(function (m) { return modNames[m] || m; }).join(" / ");
        var warnTxt = (st.warnings && st.warnings.length) ? ("；提示：" + st.warnings[0]) : "";
        showProjToast("✔ 已打开「" + name + "」并恢复结果：" + restoredTxt + warnTxt, !!(st.warnings && st.warnings.length), 5000);
      } else if (st.warnings && st.warnings.length) {
        showProjToast("⚠ 已打开「" + name + "」：" + st.warnings[0], true, 5500);
      } else {
        showProjToast("已打开模型「" + name + "」（未附带结果文件夹）", false, 3200);
      }
    }

    var AUTO_SAVE_DRAFT_KEY = "fl_autosave_draft_v1";
    var AUTO_SAVE_PREF_KEY = "fl_autosave_enabled";
    var autoSaveEnabled = true;
    try {
      var _asPref = localStorage.getItem(AUTO_SAVE_PREF_KEY);
      if (_asPref === "0" || _asPref === "false") { autoSaveEnabled = false; }
    } catch (eAs) {}
    var _autoSaveTimer = null;
    var _autoSaveBusy = false;

    function fmtAutoSaveTime(d) {
      var dt = d instanceof Date ? d : new Date();
      return String(dt.getHours()).padStart(2, "0") + ":" + String(dt.getMinutes()).padStart(2, "0");
    }
    function updateAutoSaveStatusUI(txt, isWarn) {
      var sb = $("sb-autosave");
      var inf = $("autosave-info");
      if (sb) {
        sb.textContent = txt || "";
        sb.style.color = isWarn ? "var(--danger-tx, #ef4444)" : "var(--tx-3)";
      }
      if (inf) {
        inf.textContent = txt || (autoSaveEnabled ? "自动保存已开启" : "自动保存已关闭");
      }
    }
    function readAutoSaveDraft() {
      try {
        var raw = localStorage.getItem(AUTO_SAVE_DRAFT_KEY);
        if (!raw) { return null; }
        var obj = JSON.parse(raw);
        if (!obj || !obj.snap || !obj.snap.model) { return null; }
        return obj;
      } catch (e) { return null; }
    }
    function clearAutoSaveDraft() {
      try { localStorage.removeItem(AUTO_SAVE_DRAFT_KEY); } catch (e) {}
    }
    async function runAutoSave(opts) {
      opts = opts || {};
      if (!autoSaveEnabled && !opts.force) { return false; }
      if (_autoSaveBusy) { return false; }
      if (!H.model || (!H.model.nodes.length && !H.model.members.length && !H.model.areas.length)) { return false; }
      var curDoc = H.docById(H.activeDocId);
      _autoSaveBusy = true;
      try {
        if (curDoc && curDoc.io && window.FrameProjectIO) {
          var io = curDoc.io;
          if (io.kind === "fsa" && io.dirHandle) {
            var canWrite = true;
            if (typeof io.dirHandle.queryPermission === "function") {
              var qPerm = await io.dirHandle.queryPermission({ mode: "readwrite" });
              canWrite = (qPerm === "granted");
            }
            if (canWrite) {
              var bundleF = buildCurrentProjectBundle(io.projectName || curDoc.name);
              if (bundleF) {
                await FrameProjectIO.saveBundleToFsaDir(io.dirHandle, bundleF);
                updateAutoSaveStatusUI("已自动保存 " + fmtAutoSaveTime());
                return true;
              }
            }
          } else if (io.kind === "server" && io.baseUrl) {
            var bundleS = buildCurrentProjectBundle(io.projectName || curDoc.name);
            if (bundleS) {
              await FrameProjectIO.saveBundleToServer(io.baseUrl, bundleS);
              updateAutoSaveStatusUI("已自动保存 " + fmtAutoSaveTime());
              return true;
            }
          } else if (io.kind === "neutralino" && io.filePath && FrameProjectIO.hasNeutralinoFS()) {
            var bundleN = buildCurrentProjectBundle(io.projectName || curDoc.name);
            if (bundleN) {
              await FrameProjectIO.saveBundleToNeutralino(io.filePath, bundleN);
              updateAutoSaveStatusUI("已自动保存 " + fmtAutoSaveTime());
              return true;
            }
          }
        }
        // 未绑定磁盘位置时自动保存轻量化模型草稿到浏览器本地
        var snap = H.buildSnapshot();
        var payload = JSON.stringify({
          name: (curDoc && curDoc.name) || "未命名工程",
          savedAt: new Date().toISOString(),
          nodeCount: (H.model.nodes || []).length,
          memberCount: (H.model.members || []).length,
          snap: snap
        });
        if (payload.length < 3.5 * 1024 * 1024) {
          localStorage.setItem(AUTO_SAVE_DRAFT_KEY, payload);
          updateAutoSaveStatusUI("草稿已自动保存 " + fmtAutoSaveTime());
          return true;
        }
      } catch (e) {
        if (!opts.silent) { updateAutoSaveStatusUI("自动保存跳过", true); }
      } finally {
        _autoSaveBusy = false;
      }
      return false;
    }
    function scheduleAutoSave(delayMs) {
      if (!autoSaveEnabled) { return; }
      if (!H.model || (!H.model.nodes.length && !H.model.members.length && !H.model.areas.length)) { return; }
      if (_autoSaveTimer) { clearTimeout(_autoSaveTimer); }
      _autoSaveTimer = setTimeout(function () {
        _autoSaveTimer = null;
        runAutoSave({ silent: true });
      }, delayMs != null ? delayMs : 2500);
    }
    if ($("chk-autosave")) {
      $("chk-autosave").checked = !!autoSaveEnabled;
      $("chk-autosave").addEventListener("change", function () {
        autoSaveEnabled = !!this.checked;
        try { localStorage.setItem(AUTO_SAVE_PREF_KEY, autoSaveEnabled ? "1" : "0"); } catch (e) {}
        updateAutoSaveStatusUI(autoSaveEnabled ? "自动保存已开启" : "自动保存已关闭");
        if (autoSaveEnabled) { scheduleAutoSave(600); }
      });
    }
    updateAutoSaveStatusUI(autoSaveEnabled ? "自动保存已开启" : "自动保存已关闭");

    async function saveActiveToBoundTarget(curDoc) {
      if (!curDoc || !curDoc.io || !window.FrameProjectIO) { return false; }
      var io = curDoc.io;
      var bundle = buildCurrentProjectBundle(io.projectName || curDoc.name);
      if (!bundle) { return false; }
      try {
        if (io.kind === "fsa" && io.dirHandle) {
          if (typeof io.dirHandle.requestPermission === "function") {
            var perm = await io.dirHandle.requestPermission({ mode: "readwrite" });
            if (perm !== "granted") { showProjToast("未获得目录写入权限，请重新选择保存目录。", true); return false; }
          }
          await FrameProjectIO.saveBundleToFsaDir(io.dirHandle, bundle);
          curDoc.name = bundle.projectName;
          io.projectName = bundle.projectName;
          H.renderDocTabs();
          var s = bundle.summary;
          showProjToast("✔ 已原地保存 " + bundle.jsonFileName + (s.hasResults ? (" + " + bundle.resultsDirName + "/（" + s.modules.join("/") + "，" + FrameProjectIO.formatBytes(s.totalBytes) + "）") : "（仅模型）"));
          return true;
        }
        if (io.kind === "server" && io.baseUrl) {
          await FrameProjectIO.saveBundleToServer(io.baseUrl, bundle);
          curDoc.name = bundle.projectName;
          io.projectName = bundle.projectName;
          H.renderDocTabs();
          var s2 = bundle.summary;
          showProjToast("✔ 已保存到本地服务 projects/" + bundle.jsonFileName + (s2.hasResults ? (" + projects/" + bundle.resultsDirName + "/（" + FrameProjectIO.formatBytes(s2.totalBytes) + "）") : ""));
          return true;
        }
        if (io.kind === "neutralino" && io.filePath && FrameProjectIO.hasNeutralinoFS()) {
          await FrameProjectIO.saveBundleToNeutralino(io.filePath, bundle);
          var s3 = bundle.summary;
          showProjToast("✔ 已保存 " + bundle.jsonFileName + (s3.hasResults ? (" + " + bundle.resultsDirName + "/（" + FrameProjectIO.formatBytes(s3.totalBytes) + "）") : ""));
          return true;
        }
      } catch (e) {
        showProjToast("保存失败：" + ((e && e.message) || e), true, 5500);
        return false;
      }
      return false;
    }

    function openSaveProjectModal() {
      if (!window.FrameProjectIO) { H.saveModelToFile(); return; }
      var m = $("projIoModal"), ttl = $("projIoTitle"), body = $("projIoBody");
      if (!m || !body) { H.saveModelToFile(); return; }
      var curDoc = H.docById(H.activeDocId);
      var defName = FrameProjectIO.sanitizeProjectName((curDoc && curDoc.io && curDoc.io.projectName) || (curDoc && curDoc.name) || "", "framelab");
      var bundlePreview = buildCurrentProjectBundle(defName);
      var sm = bundlePreview.summary;

      ttl.textContent = "另存工程（模型 JSON + 同名结果文件夹）";
      var hasFSA = FrameProjectIO.supportsFSA();
      var hasNeu = FrameProjectIO.hasNeutralinoFS();
      var boundNote = "";
      if (curDoc && curDoc.io) {
        var lbl = curDoc.io.kind === "fsa" ? ("已绑定目录 · " + curDoc.io.projectName)
          : (curDoc.io.kind === "server" ? ("已绑定本地服务 projects/" + curDoc.io.projectName)
            : (curDoc.io.filePath || curDoc.io.projectName));
        boundNote = '<div class="pio-note">当前文档位置：<b>' + pioEscHtml(lbl) + '</b>（已开启自动保存，也可按 Ctrl+S 立即落盘；此处可另存到新位置或导出包）</div>';
      } else {
        boundNote = '<div class="pio-note">💡 编辑过程中已自动保存本地草稿；选择下方本地目录保存后，后续修改将自动同步落盘到该目录。</div>';
      }

      body.innerHTML =
        '<div class="pio-summary">' +
          '<div><b>当前可保存内容</b>：主模型 JSON <b>' + FrameProjectIO.formatBytes(sm.mainBytes) + '</b>' +
          (sm.hasResults ? (' ＋ 同名结果文件夹 <b>' + FrameProjectIO.formatBytes(sm.resultBytes) + '</b>（共 ' + sm.fileCount + ' 个纯 JSON 文件）') : '（当前尚无计算结果，仅保存模型与荷载）') + '</div>' +
          '<div class="pio-tags">' + formatModuleTagsHtml(sm.modules) + '</div>' +
        '</div>' +
        boundNote +
        '<div class="pio-field">' +
          '<label for="pio-save-name">工程名称</label>' +
          '<input type="text" id="pio-save-name" value="' + pioEscHtml(defName) + '" placeholder="例如：办公楼A" />' +
        '</div>' +
        '<div class="pio-cards" id="pio-save-cards">' +
          (hasNeu ? (
            '<button type="button" class="pio-card primary" id="pio-btn-save-neu">' +
              '<div class="pio-card-main"><div class="pio-card-ttl">💾 保存到本地路径（&lt;工程名&gt;.json + 同名结果文件夹）</div>' +
              '<div class="pio-card-desc">选择保存位置后自动写出主 JSON，并在同级自动创建同名结果文件夹。</div></div>' +
              '<span class="ibtn solid">选择路径</span>' +
            '</button>'
          ) : '') +
          (hasFSA ? (
            '<button type="button" class="pio-card primary" id="pio-btn-save-fsa">' +
              '<div class="pio-card-main"><div class="pio-card-ttl">📁 保存到本地文件夹（推荐：&lt;工程名&gt;.json + &lt;工程名&gt;/）</div>' +
              '<div class="pio-card-desc">选择磁盘上任意目录，自动写入纯文本模型 JSON 与同名纯 JSON 结果文件夹；后续按 Ctrl+S 可一键原地更新。</div></div>' +
              '<span class="ibtn solid">选目录保存</span>' +
            '</button>'
          ) : '') +
          '<div id="pio-server-save-slot"></div>' +
          '<button type="button" class="pio-card' + (!hasFSA && !hasNeu ? ' primary' : '') + '" id="pio-btn-save-zip">' +
            '<div class="pio-card-main"><div class="pio-card-ttl">📦 导出完整工程包 .framelab.zip（含 &lt;工程名&gt;.json + &lt;工程名&gt;/）</div>' +
            '<div class="pio-card-desc">适用于直接双击 index.html（file://）或发给同事；解压后就是标准「.json + 同名结果文件夹」，也可直接用「打开」读取。</div></div>' +
            '<span class="ibtn">下载 ZIP</span>' +
          '</button>' +
          '<button type="button" class="pio-card" id="pio-btn-save-json">' +
            '<div class="pio-card-main"><div class="pio-card-ttl">📄 仅导出模型与荷载 .json（轻量化单文件）</div>' +
            '<div class="pio-card-desc">只保存几何、属性、荷载、风载配置、总信息与 YJK 源模型（' + FrameProjectIO.formatBytes(sm.mainBytes) + '），不含结果文件夹。</div></div>' +
            '<span class="ibtn">下载 JSON</span>' +
          '</button>' +
        '</div>' +
        (!hasFSA && !hasNeu ? '<div class="pio-note">💡 提示：浏览器在 <code>file://</code> 直开模式下禁止网页直接创建磁盘文件夹；若通过 <code>start_server.bat</code> 启动（<code>http://127.0.0.1:8007</code>），即可直接选择任意磁盘文件夹读写，或直连下方本地服务工程库。</div>' : '');

      m.classList.remove("hidden");

      function getChosenName() {
        var inp = $("pio-save-name");
        return FrameProjectIO.sanitizeProjectName((inp && inp.value) || defName, "framelab");
      }

      if ($("pio-btn-save-fsa")) {
        $("pio-btn-save-fsa").addEventListener("click", async function () {
          try {
            var name = getChosenName();
            var dirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
            var bundle = buildCurrentProjectBundle(name);
            await FrameProjectIO.saveBundleToFsaDir(dirHandle, bundle);
            if (curDoc) {
              curDoc.name = bundle.projectName;
              curDoc.io = { kind: "fsa", dirHandle: dirHandle, projectName: bundle.projectName };
              H.renderDocTabs();
            }
            closeProjIoModal();
            showProjToast("✔ 已保存 " + bundle.jsonFileName + (bundle.summary.hasResults ? (" + " + bundle.resultsDirName + "/（" + FrameProjectIO.formatBytes(bundle.summary.totalBytes) + "）") : ""));
          } catch (e) {
            if (e && e.name === "AbortError") { return; }
            alert("保存失败：" + ((e && e.message) || e));
          }
        });
      }

      if ($("pio-btn-save-neu")) {
        $("pio-btn-save-neu").addEventListener("click", async function () {
          try {
            var name = getChosenName();
            var fp = await window.Neutralino.os.showSaveDialog("保存 FrameLab 工程", {
              defaultPath: name + ".json",
              filters: [{ name: "FrameLab 工程", extensions: ["json"] }]
            });
            if (!fp) { return; }
            var bn = fp.replace(/^.*[\\/]/, "").replace(/\.json$/i, "");
            var bundle = buildCurrentProjectBundle(bn || name);
            await FrameProjectIO.saveBundleToNeutralino(fp, bundle);
            if (curDoc) {
              curDoc.name = bundle.projectName;
              curDoc.io = { kind: "neutralino", filePath: fp, projectName: bundle.projectName };
              H.renderDocTabs();
            }
            closeProjIoModal();
            showProjToast("✔ 已保存 " + bundle.jsonFileName + (bundle.summary.hasResults ? (" + " + bundle.resultsDirName + "/") : ""));
          } catch (e) {
            alert("保存失败：" + ((e && e.message) || e));
          }
        });
      }

      $("pio-btn-save-zip").addEventListener("click", function () {
        try {
          var name = getChosenName();
          var bundle = buildCurrentProjectBundle(name);
          var zipBytes = FrameProjectIO.encodeBundleToZip(bundle);
          downloadBlob(new Blob([zipBytes], { type: "application/zip" }), bundle.projectName + ".framelab.zip");
          if (curDoc) { curDoc.name = bundle.projectName; H.renderDocTabs(); }
          closeProjIoModal();
          showProjToast("✔ 已导出工程包 " + bundle.projectName + ".framelab.zip（" + FrameProjectIO.formatBytes(zipBytes.length) + "）");
        } catch (e) {
          alert("导出 ZIP 失败：" + ((e && e.message) || e));
        }
      });

      $("pio-btn-save-json").addEventListener("click", function () {
        var name = getChosenName();
        var bundle = buildCurrentProjectBundle(name);
        downloadBlob(new Blob([bundle.mainText], { type: "application/json" }), bundle.jsonFileName);
        if (curDoc) { curDoc.name = bundle.projectName; H.renderDocTabs(); }
        closeProjIoModal();
        showProjToast("✔ 已导出模型文件 " + bundle.jsonFileName + "（" + FrameProjectIO.formatBytes(bundle.summary.mainBytes) + "）");
      });

      // 异步探测本地桥接服务（http://127.0.0.1:8007），即使在 file:// 下也能直接写盘到 projects/
      FrameProjectIO.probeServerBridge().then(function (srv) {
        var slot = $("pio-server-save-slot");
        if (!srv || !slot || m.classList.contains("hidden")) { return; }
        slot.innerHTML =
          '<button type="button" class="pio-card' + (!hasFSA && !hasNeu ? ' primary' : '') + '" id="pio-btn-save-srv">' +
            '<div class="pio-card-main"><div class="pio-card-ttl">🖥️ 保存到本地服务工程库（projects/&lt;工程名&gt;.json + 同名目录）</div>' +
            '<div class="pio-card-desc">通过已运行的 xara_server.py 直接落盘到 <code>' + pioEscHtml(srv.projectsDir) + '</code>（纯 JSON 文件）。</div></div>' +
            '<span class="ibtn solid">直存本机</span>' +
          '</button>';
        $("pio-btn-save-srv").addEventListener("click", async function () {
          try {
            var name = getChosenName();
            var bundle = buildCurrentProjectBundle(name);
            await FrameProjectIO.saveBundleToServer(srv.baseUrl, bundle);
            if (curDoc) {
              curDoc.name = bundle.projectName;
              curDoc.io = { kind: "server", baseUrl: srv.baseUrl, projectName: bundle.projectName };
              H.renderDocTabs();
            }
            closeProjIoModal();
            showProjToast("✔ 已保存到 projects/" + bundle.jsonFileName + (bundle.summary.hasResults ? (" + projects/" + bundle.resultsDirName + "/（" + FrameProjectIO.formatBytes(bundle.summary.totalBytes) + "）") : ""));
          } catch (e) {
            alert("保存到本地服务失败：" + ((e && e.message) || e));
          }
        });
      });
    }

    function renderProjectPickerInsideModal(titleText, projects, onPick, hintHtml) {
      var m = $("projIoModal"), ttl = $("projIoTitle"), body = $("projIoBody");
      if (!m || !body) { return; }
      ttl.textContent = titleText;
      var rows = projects.map(function (p, idx) {
        var tStr = p.savedAt ? String(p.savedAt).replace("T", " ").slice(0, 19) : "";
        var badge = p.hasResults
          ? '<span class="pio-tag ok">✔ 含同名结果目录' + (p.modules && p.modules.length ? ('：' + p.modules.join('/')) : '') + '</span>'
          : '<span class="pio-tag">仅模型 JSON</span>';
        return '<div class="pio-list-row" data-pidx="' + idx + '">' +
          '<div><div style="font-weight:600;color:var(--tx-1)">' + pioEscHtml(p.name) + '.json</div>' +
          '<div style="font-size:10.5px;color:var(--tx-2);margin-top:2px">' + (tStr ? pioEscHtml(tStr) + ' · ' : '') + badge + '</div></div>' +
          '<button type="button" class="ibtn pri">打开</button>' +
        '</div>';
      }).join("");
      body.innerHTML = (hintHtml || "") + '<div class="pio-list">' + rows + '</div>';
      m.classList.remove("hidden");
      var rowEls = body.querySelectorAll(".pio-list-row");
      for (var i = 0; i < rowEls.length; i++) {
        (function (el) {
          el.addEventListener("click", function () {
            var idx = parseInt(el.getAttribute("data-pidx"), 10);
            if (projects[idx]) { onPick(projects[idx]); }
          });
        })(rowEls[i]);
      }
    }

    function openLoadProjectModal() {
      if (!window.FrameProjectIO) { $("fileInput").click(); return; }
      var m = $("projIoModal"), ttl = $("projIoTitle"), body = $("projIoBody");
      if (!m || !body) { $("fileInput").click(); return; }
      var hasFSA = FrameProjectIO.supportsFSA();
      var hasNeu = FrameProjectIO.hasNeutralinoFS();

      var draftObj = readAutoSaveDraft();
      var draftHtml = "";
      if (draftObj && draftObj.snap) {
        var dtStr = draftObj.savedAt ? String(draftObj.savedAt).replace("T", " ").slice(0, 19) : "";
        draftHtml =
          '<div class="pio-card" id="pio-card-draft" style="cursor:default">' +
            '<div class="pio-card-main"><div class="pio-card-ttl">🕒 恢复上次自动保存草稿：' + pioEscHtml(draftObj.name || "未命名工程") + '</div>' +
            '<div class="pio-card-desc">保存时间：' + pioEscHtml(dtStr) + ' · ' + (draftObj.nodeCount || 0) + ' 节点 / ' + (draftObj.memberCount || 0) + ' 杆件</div></div>' +
            '<div style="display:flex;gap:5px;flex-shrink:0">' +
              '<button type="button" class="ibtn solid" id="pio-btn-restore-draft">恢复</button>' +
              '<button type="button" class="ibtn ghost" id="pio-btn-clear-draft">清除</button>' +
            '</div>' +
          '</div>';
      }

      ttl.textContent = "打开工程（自动读取模型 JSON + 同名结果文件夹）";
      body.innerHTML =
        '<div class="pio-cards">' +
          draftHtml +
          (hasNeu ? (
            '<button type="button" class="pio-card primary" id="pio-btn-open-neu">' +
              '<div class="pio-card-main"><div class="pio-card-ttl">📂 打开本地工程（.json + 自动载入同名结果文件夹）</div>' +
              '<div class="pio-card-desc">选择工程主 JSON 文件，自动检测并加载同级同名文件夹里的静力、反应谱、设计与综合指标结果。</div></div>' +
              '<span class="ibtn solid">选择文件</span>' +
            '</button>'
          ) : '') +
          (hasFSA ? (
            '<button type="button" class="pio-card primary" id="pio-btn-open-fsa">' +
              '<div class="pio-card-main"><div class="pio-card-ttl">📁 打开工程目录（推荐：读取 .json + 同名结果目录，并绑定原地保存）</div>' +
              '<div class="pio-card-desc">选择存放 <code>&lt;工程名&gt;.json</code> 与 <code>&lt;工程名&gt;/</code> 的目录，自动配对加载全部计算与设计结果，后续可直接 Ctrl+S 原地保存。</div></div>' +
              '<span class="ibtn solid">选目录打开</span>' +
            '</button>'
          ) : (
            '<button type="button" class="pio-card primary" id="pio-btn-open-dir">' +
              '<div class="pio-card-main"><div class="pio-card-ttl">📁 打开工程文件夹（读取 .json + 同名结果目录）</div>' +
              '<div class="pio-card-desc">选择包含 <code>&lt;工程名&gt;.json</code> 与同名结果文件夹的目录，即可在 file:// 模式下完整恢复所有计算与设计结果。</div></div>' +
              '<span class="ibtn solid">选文件夹</span>' +
            '</button>'
          )) +
          '<button type="button" class="pio-card" id="pio-btn-open-file">' +
            '<div class="pio-card-main"><div class="pio-card-ttl">📄 打开单个文件（.framelab.zip 工程包 或 .json 模型）</div>' +
            '<div class="pio-card-desc">打开 <code>.framelab.zip</code> 将自动解压并恢复全部计算/设计结果；打开普通 <code>.json</code> 则仅加载前处理模型（兼容旧版文件）。</div></div>' +
            '<span class="ibtn">选文件</span>' +
          '</button>' +
        '</div>' +
        '<div id="pio-server-open-slot"></div>';

      m.classList.remove("hidden");

      if ($("pio-btn-restore-draft") && draftObj && draftObj.snap) {
        $("pio-btn-restore-draft").addEventListener("click", function () {
          closeProjIoModal();
          H.openDocument(draftObj.name || "恢复的草稿", draftObj.snap);
          showProjToast("✔ 已恢复自动保存草稿「" + (draftObj.name || "未命名工程") + "」");
        });
      }
      if ($("pio-btn-clear-draft")) {
        $("pio-btn-clear-draft").addEventListener("click", function () {
          clearAutoSaveDraft();
          var card = $("pio-card-draft");
          if (card) { card.remove(); }
        });
      }

      if ($("pio-btn-open-fsa")) {
        $("pio-btn-open-fsa").addEventListener("click", async function () {
          try {
            var dirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
            var scan = await FrameProjectIO.scanFsaDir(dirHandle);
            if (scan.pickedResultsSubdir) {
              alert("您选中的是结果子文件夹（内含 manifest.json）。请选择包含「<工程名>.json」和同名结果文件夹的上一级目录。");
              return;
            }
            if (!scan.projects.length) {
              alert("该目录下未找到 FrameLab 工程 .json 文件。");
              return;
            }
            async function doLoadFsa(p) {
              try {
                var parsed = await FrameProjectIO.loadBundleFromFsaDir(dirHandle, p.name);
                closeProjIoModal();
                applyLoadedProjectBundle(parsed, p.name, { kind: "fsa", dirHandle: dirHandle, projectName: p.name });
              } catch (eL) {
                alert("读取工程失败：" + ((eL && eL.message) || eL));
              }
            }
            if (scan.projects.length === 1) {
              await doLoadFsa(scan.projects[0]);
            } else {
              renderProjectPickerInsideModal("选择该目录中的工程", scan.projects, doLoadFsa,
                '<div class="pio-note">在所选目录中发现 <b>' + scan.projects.length + '</b> 个工程文件，点击即可载入：</div>');
            }
          } catch (e) {
            if (e && e.name === "AbortError") { return; }
            alert("打开目录失败：" + ((e && e.message) || e));
          }
        });
      }

      if ($("pio-btn-open-dir")) {
        $("pio-btn-open-dir").addEventListener("click", function () {
          var di = $("dirInput");
          if (di) { di.click(); }
        });
      }

      if ($("pio-btn-open-neu")) {
        $("pio-btn-open-neu").addEventListener("click", async function () {
          try {
            var res = await window.Neutralino.os.showOpenDialog("打开 FrameLab 工程", {
              filters: [{ name: "FrameLab 工程", extensions: ["json"] }]
            });
            var fp = Array.isArray(res) ? res[0] : res;
            if (!fp) { return; }
            var bn = fp.replace(/^.*[\\/]/, "").replace(/\.json$/i, "");
            var parsed = await FrameProjectIO.loadBundleFromNeutralino(fp);
            closeProjIoModal();
            applyLoadedProjectBundle(parsed, bn, { kind: "neutralino", filePath: fp, projectName: bn });
          } catch (e) {
            alert("读取工程失败：" + ((e && e.message) || e));
          }
        });
      }

      $("pio-btn-open-file").addEventListener("click", function () {
        closeProjIoModal();
        $("fileInput").click();
      });

      // 探测本地服务工程库
      FrameProjectIO.probeServerBridge().then(function (srv) {
        var slot = $("pio-server-open-slot");
        if (!srv || !slot || m.classList.contains("hidden")) { return; }
        FrameProjectIO.listServerProjects(srv.baseUrl).then(function (info) {
          if (m.classList.contains("hidden")) { return; }
          var list = info.projects || [];
          if (!list.length) {
            slot.innerHTML = '<div class="pio-note">🖥️ 本地服务工程库（<code>' + pioEscHtml(info.projectsDir || srv.projectsDir) + '</code>）目前为空。</div>';
            return;
          }
          var rows = list.map(function (p, idx) {
            var tStr = p.savedAt ? String(p.savedAt).replace("T", " ").slice(0, 19) : "";
            var badge = p.hasResults
              ? '<span class="pio-tag ok">✔ ' + (p.modules && p.modules.length ? p.modules.join("/") : "含结果") + '</span>'
              : '<span class="pio-tag">仅模型</span>';
            return '<div class="pio-list-row" data-sidx="' + idx + '">' +
              '<div><div style="font-weight:600;color:var(--tx-1)">' + pioEscHtml(p.name) + '.json</div>' +
              '<div style="font-size:10.5px;color:var(--tx-2);margin-top:2px">' + pioEscHtml(tStr) + ' · ' + badge + '</div></div>' +
              '<button type="button" class="ibtn pri">打开</button>' +
            '</div>';
          }).join("");
          slot.innerHTML =
            '<div class="pio-note" style="margin-bottom:4px"><b>🖥️ 本地服务工程库</b>（<code>' + pioEscHtml(info.projectsDir || srv.projectsDir) + '</code>）：</div>' +
            '<div class="pio-list">' + rows + '</div>';
          var rEls = slot.querySelectorAll(".pio-list-row");
          for (var i = 0; i < rEls.length; i++) {
            (function (el) {
              el.addEventListener("click", async function () {
                var idx = parseInt(el.getAttribute("data-sidx"), 10);
                var p = list[idx]; if (!p) { return; }
                try {
                  var parsed = await FrameProjectIO.loadBundleFromServer(srv.baseUrl, p.name);
                  closeProjIoModal();
                  applyLoadedProjectBundle(parsed, p.name, { kind: "server", baseUrl: srv.baseUrl, projectName: p.name });
                } catch (eS) {
                  alert("加载本地服务工程失败：" + ((eS && eS.message) || eS));
                }
              });
            })(rEls[i]);
          }
        }).catch(function () {});
      });
    }

    function doQuickSaveProject() {
      var curDoc = H.docById(H.activeDocId);
      if (curDoc && curDoc.io && window.FrameProjectIO) {
        saveActiveToBoundTarget(curDoc).then(function (ok) {
          if (!ok) { openSaveProjectModal(); }
        });
        return;
      }
      openSaveProjectModal();
    }
    (function wireSaveMenuDropdown() {
      var btn = $("btnSave");
      var pop = $("saveMenuPopover");
      var btnDirect = $("btnSaveDirect");
      var btnAs = $("btnSaveAs");
      if (!btn || !pop) { return; }
      var hideTimer = null;
      function cancelHide() { if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; } }
      function closePop() {
        cancelHide();
        pop.classList.add("hidden");
        btn.setAttribute("aria-expanded", "false");
      }
      function openPop() {
        cancelHide();
        pop.classList.remove("hidden");
        btn.setAttribute("aria-expanded", "true");
        var r = btn.getBoundingClientRect();
        var vw = window.innerWidth || 1280;
        var pw = pop.offsetWidth || 228;
        var left = Math.max(8, Math.min(r.right - pw, vw - pw - 8));
        pop.style.left = Math.round(left) + "px";
        pop.style.top = Math.round(r.bottom + 3) + "px";
      }
      function scheduleClose() {
        cancelHide();
        hideTimer = setTimeout(closePop, 160);
      }
      btn.addEventListener("mouseenter", openPop);
      btn.addEventListener("mouseleave", scheduleClose);
      pop.addEventListener("mouseenter", cancelHide);
      pop.addEventListener("mouseleave", scheduleClose);
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        closePop();
        doQuickSaveProject();
      });
      if (btnDirect) {
        btnDirect.addEventListener("click", function (ev) {
          ev.stopPropagation();
          closePop();
          doQuickSaveProject();
        });
      }
      if (btnAs) {
        btnAs.addEventListener("click", function (ev) {
          ev.stopPropagation();
          closePop();
          openSaveProjectModal();
        });
      }
      document.addEventListener("click", function (ev) {
        if (!pop.classList.contains("hidden") && !pop.contains(ev.target) && !btn.contains(ev.target)) {
          closePop();
        }
      });
      document.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape" && !pop.classList.contains("hidden")) { closePop(); }
      });
    })();
    $("btnOpen").addEventListener("click", openLoadProjectModal);
    window.addEventListener("keydown", function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && (ev.key === "s" || ev.key === "S")) {
        ev.preventDefault();
        if (ev.shiftKey) { openSaveProjectModal(); return; }
        var curDoc = H.docById(H.activeDocId);
        if (curDoc && curDoc.io && window.FrameProjectIO) {
          saveActiveToBoundTarget(curDoc).then(function (ok) { if (!ok) { openSaveProjectModal(); } });
        } else {
          openSaveProjectModal();
        }
      }
    });
    $("fileInput").addEventListener("change", function (ev) {
      var f = ev.target.files && ev.target.files[0]; if (!f) { return; }
      var isZip = /\.zip$/i.test(f.name || "");
      if (isZip && window.FrameProjectIO) {
        var rz = new FileReader();
        rz.onload = function () {
          FrameProjectIO.decodeZipToProjects(rz.result).then(function (zipRes) {
            if (zipRes.pickedResultsSubdir) {
              alert("该压缩包仅包含结果子目录（manifest.json），缺少主模型 .json 文件。");
              return;
            }
            if (!zipRes.projects.length) {
              alert("ZIP 中未找到 FrameLab 工程 .json 文件。");
              return;
            }
            function openZipEntry(p) {
              try {
                var parsed = zipRes.extractProject(p);
                closeProjIoModal();
                applyLoadedProjectBundle(parsed, p.name, null);
              } catch (eZ) {
                alert("解析工程包失败：" + ((eZ && eZ.message) || eZ));
              }
            }
            if (zipRes.projects.length === 1) {
              openZipEntry(zipRes.projects[0]);
            } else {
              renderProjectPickerInsideModal("选择工程包内的项目", zipRes.projects, openZipEntry,
                '<div class="pio-note">在 ZIP 中找到 <b>' + zipRes.projects.length + '</b> 个工程，请选择：</div>');
            }
          }).catch(function (err) {
            alert("读取 ZIP 失败：" + ((err && err.message) || err));
          });
        };
        rz.readAsArrayBuffer(f);
        ev.target.value = "";
        return;
      }
      var r = new FileReader();
      r.onload = function () { H.loadModelFromText(String(r.result), (f.name || "").replace(/\.[^.]+$/, "")); };
      r.readAsText(f);
      ev.target.value = "";
    });
    if ($("dirInput")) {
      $("dirInput").addEventListener("change", function (ev) {
        var files = ev.target.files;
        if (!files || !files.length || !window.FrameProjectIO) { return; }
        var scan = FrameProjectIO.scanFileList(files);
        if (scan.pickedResultsSubdir) {
          alert("您选中的是结果子文件夹（内含 manifest.json）。请选择包含「<工程名>.json」和同名结果文件夹的上一级目录。");
          ev.target.value = "";
          return;
        }
        if (!scan.projects.length) {
          alert("所选文件夹中未找到 FrameLab 工程 .json 文件。");
          ev.target.value = "";
          return;
        }
        async function openDirEntry(p) {
          try {
            var parsed = await FrameProjectIO.loadBundleFromFileList(scan, p);
            closeProjIoModal();
            applyLoadedProjectBundle(parsed, p.name, null);
          } catch (eD) {
            alert("读取工程文件夹失败：" + ((eD && eD.message) || eD));
          }
        }
        if (scan.projects.length === 1) {
          openDirEntry(scan.projects[0]);
        } else {
          renderProjectPickerInsideModal("选择文件夹中的工程", scan.projects, openDirEntry,
            '<div class="pio-note">在所选目录中找到 <b>' + scan.projects.length + '</b> 个工程文件，点击载入：</div>');
        }
        ev.target.value = "";
      });
    }

    // 读取 OpenSees 文件（OpenSeesPy .py / Tcl .tcl）→ 解析为快照 → 作为新计算文件打开
    function importOsText(txt, name) {
      if (!window.FrameOpenSees) { alert("导入模块未加载（opensees_import.js 缺失）"); return; }
      var r;
      try { r = window.FrameOpenSees.parse(txt, name); }
      catch (e) { alert("读取失败：" + e.message); return; }
      H.openDocument(name || "OpenSees 导入", r.snapshot);
      var msg = "已导入" + (r.format === "tcl" ? " Tcl " : " OpenSeesPy ") + "模型：节点 " + r.summary.nodes +
        " / 杆件 " + r.summary.members + " / 荷载 " + r.summary.loads + " 条（已用内置求解器求解）。";
      if (r.warnings.length) { msg += "<br/>注意：" + r.warnings.slice(0, 3).join("<br/>"); }
      var st = $("xara-status"); if (st) { st.innerHTML = msg; }
    }
    function loadOsExample(file, name) {
      H.fetchLocalText("example/" + file).then(function (t) { importOsText(t, name); }).catch(function () {
        alert("示例文件读取失败：直连与桥接（http://127.0.0.1:8007）都不可用。请用 start_server.bat 启动求解服务器后重试，或用 http 方式打开页面。");
      });
    }
    $("btn-os-import").addEventListener("click", function () { $("osFileInput").click(); });
    $("osFileInput").addEventListener("change", function (ev) {
      var f = ev.target.files && ev.target.files[0]; if (!f) { return; }
      var r = new FileReader();
      r.onload = function () { importOsText(String(r.result), (f.name || "").replace(/\.[^.]+$/, "")); };
      r.readAsText(f);
      ev.target.value = "";
    });
    $("btn-os-demo-py").addEventListener("click", function () { loadOsExample("openseespy_portal_frame.py", "Py 示例·门式刚架"); });
    $("btn-os-demo-tcl").addEventListener("click", function () { loadOsExample("tcl_simple_beam.tcl", "Tcl 示例·简支梁"); });


    /* ================= 平面配筋简图总览控制条与矢量导出 ================= */
    var rebarPlanLayers = { grid: true, beams: true, columns: true, walls: true, joints: true, slabs: false, beamDir: "both" };
    var rebarPlanPrevFrame = { beams: true, columns: true, walls: true, joints: true };
    var _rpAutoSnapped = false;
    var _rpLastSig = "";

    function getActiveRebarPlanLayers() {
      var isYjkRP = !!(window.FrameYJKUI && FrameYJKUI.isDesignPlanActive && FrameYJKUI.isDesignPlanActive());
      return (isYjkRP && FrameYJKUI.getRebarLayers) ? FrameYJKUI.getRebarLayers() : rebarPlanLayers;
    }

    function isFreeDesignPlanActive() {
      if (window.FrameYJKUI && FrameYJKUI.isDesignPlanActive && FrameYJKUI.isDesignPlanActive()) { return false; }
      return H.D.view === "design" && (H.D.dim || "2d") === "3d" && H.viewKindOf(0) === "plan";
    }

    function syncRebarPlanBar() {
      var bar = $("rebarPlanBar");
      if (!bar || !window.FrameRebarPlan) { return; }
      var isYjkRP = !!(window.FrameYJKUI && FrameYJKUI.isDesignPlanActive && FrameYJKUI.isDesignPlanActive());
      var isFreeRP = isFreeDesignPlanActive();
      if (!isYjkRP && !isFreeRP) {
        bar.classList.add("hidden");
        if (H.D.view !== "design") { _rpAutoSnapped = false; }
        return;
      }
      bar.classList.remove("hidden");
      var sel = $("rp-story");
      if (!sel) { return; }

      var opts = [], curVal = "";
      if (isYjkRP && H.yjkProject) {
        var sts = H.yjkProject.storyAssembly || H.yjkProject.stories || [];
        var curTgt = FrameYJKUI.getRebarTarget ? FrameYJKUI.getRebarTarget() : null;
        var supInfoRP = (FrameYJKUI.getSupportLayerInfo) ? FrameYJKUI.getSupportLayerInfo() : null;
        var zSupRP = supInfoRP ? Number(supInfoRP.minZ || 0) : 0;
        var supCntRP = supInfoRP ? supInfoRP.count : 0;
        opts.push({
          val: "support:base",
          label: "支座层 / 基础 (Z=" + zSupRP.toFixed(2) + "m" + (supCntRP ? (" · " + supCntRP + "基") : "") + ")"
        });
        sts.forEach(function (st, idx) {
          var sf = (H.yjkProject.stdFloors || []).find(function (f) { return f.id === st.stdFloorId; });
          var zTop = st.topElev != null ? st.topElev : ((st.baseElev != null ? st.baseElev : (st.botElev || 0)) + (st.height || 3.6));
          var sfShort = sf ? String(sf.name || "").replace(/^标准层\d+\s*[·\-]?\s*/, "") : "";
          opts.push({
            val: "story:" + st.id,
            label: (st.name || ((idx + 1) + "F")) + (sfShort ? "·" + sfShort : "") + " (" + Number(zTop).toFixed(1) + "m)"
          });
        });
        (H.yjkProject.stdFloors || []).forEach(function (sf) {
          var shared = sts.filter(function (st) { return st.stdFloorId === sf.id; });
          if (shared.length >= 2) {
            var rng = (shared[0].name || "1F") + "~" + (shared[shared.length - 1].name || (shared.length + "F"));
            var sfShort2 = String(sf.name || "").replace(/^标准层\d+\s*[·\-]?\s*/, "") || sf.name;
            opts.push({
              val: "env:" + sf.id,
              label: "包络·" + sfShort2 + " (" + rng + ")"
            });
          }
        });
        if (curTgt && curTgt.kind === "support") { curVal = "support:base"; }
        else if (curTgt && curTgt.kind === "envelope" && curTgt.stdFloorId) { curVal = "env:" + curTgt.stdFloorId; }
        else if (curTgt && curTgt.kind === "story" && curTgt.storyId) { curVal = "story:" + curTgt.storyId; }
        else if (opts.length) { curVal = (opts.length > 1 && opts[0].val === "support:base") ? opts[1].val : opts[0].val; }
      } else if (isFreeRP) {
        var mStories = FrameRebarPlan.listModelStories(H.model);
        if (!_rpAutoSnapped && Math.abs(Number(H.D.planeZ) || 0) < 1e-6 && mStories.length > 0 && mStories[0].topElev > 0.1) {
          _rpAutoSnapped = true;
          H.D.planeZ = mStories[0].topElev;
          var inpZ = $("in-planeZ");
          if (inpZ) { inpZ.value = String(Number(H.D.planeZ.toFixed(3))); }
          // 用新楼层重新绘制一次
          setTimeout(function () { H.draw(); }, 0);
        }
        var zCur = Number(H.D.planeZ) || 0;
        var supMinZ = Infinity, supCntF = 0;
        (H.model && H.model.nodes || []).forEach(function (n) {
          var bc = n && n.bc;
          if (bc && (bc.ux || bc.uy || bc.uz || bc.rx || bc.ry || bc.rz)) {
            supCntF++;
            var zn = H.nz(n);
            if (zn < supMinZ) { supMinZ = zn; }
          }
        });
        if (isFinite(supMinZ)) {
          opts.push({
            val: "z:" + supMinZ.toFixed(4),
            label: (H.D.modelMode === "yjk" ? "支座层 / 基础" : "基础顶") + " (Z=" + supMinZ.toFixed(2) + "m" + (H.D.modelMode === "yjk" && supCntF ? (" · " + supCntF + "基") : "") + ")"
          });
        } else {
          var hasZero = (H.model && H.model.nodes || []).some(function (n) { return Math.abs(H.nz(n)) < 0.08; });
          if (hasZero) {
            opts.push({ val: "z:0", label: "基础顶 (Z=0.00m)" });
          }
        }
        mStories.forEach(function (st) {
          opts.push({ val: "z:" + st.topElev.toFixed(4), label: st.name + " (Z=" + st.topElev.toFixed(2) + "m)" });
        });
        // 找到最接近当前 planeZ 的选项
        var bestVal = opts.length ? opts[0].val : "", bestDist = Infinity;
        opts.forEach(function (o) {
          var zv = parseFloat(o.val.slice(2));
          var d = Math.abs(zv - zCur);
          if (d < bestDist) { bestDist = d; bestVal = o.val; }
        });
        if (bestDist > 0.12) {
          var customVal = "z:" + zCur.toFixed(4);
          opts.push({ val: customVal, label: "当前切片 (Z=" + zCur.toFixed(2) + "m)" });
          curVal = customVal;
        } else {
          curVal = bestVal;
        }
      }

      var sig = opts.map(function (o) { return o.val + "=" + o.label; }).join("|");
      if (sig !== _rpLastSig) {
        _rpLastSig = sig;
        sel.innerHTML = opts.map(function (o) {
          return '<option value="' + o.val.replace(/"/g, "&quot;") + '">' + o.label + "</option>";
        }).join("");
      }
      if (curVal && sel.value !== curVal) { sel.value = curVal; }

      // 同步图层与梁方向过滤按钮状态
      var activeLayers = (isYjkRP && FrameYJKUI.getRebarLayers) ? FrameYJKUI.getRebarLayers() : rebarPlanLayers;
      qAll("#rebarPlanBar [data-rplayer]").forEach(function (btn) {
        var k = btn.getAttribute("data-rplayer");
        btn.classList.toggle("on", activeLayers[k] !== false);
      });
      var curDir = activeLayers.beamDir || rebarPlanLayers.beamDir || "both";
      qAll("#rebarPlanBar [data-rpdir]").forEach(function (btn) {
        var d = btn.getAttribute("data-rpdir");
        btn.classList.toggle("on", d === curDir);
      });
    }

    function attachLoadDataToScene(sc) {
      if (!sc) { return sc; }
      var dStore = (H.loadCaseStore && H.loadCaseStore.D) || {};
      var lStore = (H.loadCaseStore && H.loadCaseStore.L) || {};
      var mLD = dStore.memLoads || {}, mLL = lStore.memLoads || {};
      var aLD = dStore.areaLoads || {}, aLL = lStore.areaLoads || {};
      sc.autoSlabSelfWeight = !!(H.D.modelMode === "yjk" && H.yjkProject && H.yjkProject.autoSlabSelfWeight);
      function sumUdl(arr) {
        var q = 0;
        if (!Array.isArray(arr)) { return 0; }
        arr.forEach(function (ld) {
          if (!ld || ld._fromSlab) { return; }
          if (ld.type === "udl") { q += Math.abs(Number(ld.q) || 0); }
          else if (ld.type === "trap") { q = Math.max(q, Math.abs(Number(ld.q1) || 0), Math.abs(Number(ld.q2) || 0)); }
        });
        return q;
      }
      var sfObj = null, xferMap = null;
      if (H.D.modelMode === "yjk" && H.yjkProject && H.yjkProject.stdFloors) {
        var stRef = (sc.storyId && H.yjkProject.storyAssembly) ? H.yjkProject.storyAssembly.filter(function (s) { return s.id === sc.storyId; })[0] : null;
        sfObj = stRef ? H.yjkProject.stdFloors.filter(function (f) { return f.id === stRef.stdFloorId; })[0] : null;
        if (sfObj && window.FrameYJK && FrameYJK.computeStdFloorSlabTransfer) {
          try { xferMap = FrameYJK.computeStdFloorSlabTransfer(sfObj, { proj: H.yjkProject }); } catch (eX) {}
        }
      }
      function matchYjkBeamId(b) {
        if (!sfObj || !sfObj.beams || !sfObj.nodes) { return null; }
        var nMap = {};
        sfObj.nodes.forEach(function (n) { nMap[n.id] = n; });
        var mx = 0.5 * ((b.x1 || 0) + (b.x2 || 0)), my = 0.5 * ((b.y1 || 0) + (b.y2 || 0));
        var best = null, bd = 0.15;
        sfObj.beams.forEach(function (yb) {
          var A = nMap[yb.a], B = nMap[yb.b];
          if (!A || !B) { return; }
          var d = Math.hypot(0.5 * (A.x + B.x) - mx, 0.5 * (A.y + B.y) - my);
          if (d < bd) { bd = d; best = yb; }
        });
        return best;
      }
      (sc.beams || []).forEach(function (b) {
        var qD = 0, qL = 0;
        if (b.memberId != null) {
          qD = sumUdl(mLD[b.memberId]);
          qL = sumUdl(mLL[b.memberId]);
        }
        var yb = matchYjkBeamId(b);
        if (yb) {
          if (qD <= 1e-6 && yb.loads && Array.isArray(yb.loads.D)) { qD = sumUdl(yb.loads.D); }
          if (qL <= 1e-6 && yb.loads && Array.isArray(yb.loads.L)) { qL = sumUdl(yb.loads.L); }
          if (xferMap && xferMap[yb.id]) {
            b.xferLoad = xferMap[yb.id];
          }
        }
        b.directLoad = { qD: qD, qL: qL };
      });
      (sc.slabs || []).forEach(function (sl) {
        if (sl.loads && (sl.loads.D != null || sl.loads.L != null)) { return; }
        if (sl.areaId != null) {
          var ldD = aLD[sl.areaId], ldL = aLL[sl.areaId];
          if (ldD || ldL) {
            var qDs = ldD ? (ldD.qz != null ? ldD.qz : (ldD.qy != null ? ldD.qy : 0)) : 0;
            var qLs = ldL ? (ldL.qz != null ? ldL.qz : (ldL.qy != null ? ldL.qy : 0)) : 0;
            sl.loads = { D: Number(qDs) || 0, L: Number(qLs) || 0 };
          }
        }
      });
      return sc;
    }

    function buildCurrentRebarSceneForExport(opts) {
      opts = opts || {};
      if (!window.FrameRebarPlan) { return null; }
      var sc = null;
      if (H.D.modelMode === "yjk" && H.yjkProject && H.yjkCompileMap) {
        var lastY = window.FrameYJKUI && FrameYJKUI.getLastRebarScene && FrameYJKUI.getLastRebarScene();
        if (lastY && !opts.storyId && !opts.stdFloorId) { sc = lastY; }
        else {
          var tgt = opts.target || (opts.stdFloorId ? { kind: "envelope", stdFloorId: opts.stdFloorId }
            : (opts.storyId ? { kind: "story", storyId: opts.storyId }
              : (window.FrameYJKUI && FrameYJKUI.getRebarTarget ? FrameYJKUI.getRebarTarget() : null)));
          sc = FrameRebarPlan.buildFloorRebarSceneFromYJK(H.yjkProject, H.yjkCompileMap, H.model, H.designRes, tgt, {
            memSec: H.memSec, areaSec: H.areaSec
          });
        }
      } else if (window.__lastPlanRebar && window.__lastPlanRebar.scene && opts.zElev == null) {
        sc = window.__lastPlanRebar.scene;
      } else {
        var zE = opts.zElev != null ? Number(opts.zElev) : (Number(H.D.planeZ) || 0);
        if (zE === 0 && opts.zElev == null) {
          var ms = FrameRebarPlan.listModelStories(H.model);
          if (ms.length) { zE = ms[0].topElev; }
        }
        sc = FrameRebarPlan.buildFloorRebarSceneFromModel(H.model, H.designRes, zE, { memSec: H.memSec, areaSec: H.areaSec });
      }
      return attachLoadDataToScene(sc);
    }

    function collectAllFloorRebarScenes() {
      var scenes = [];
      if (!window.FrameRebarPlan) { return scenes; }
      var yStories = (H.yjkProject && (H.yjkProject.storyAssembly || H.yjkProject.stories)) || [];
      if (H.D.modelMode === "yjk" && H.yjkProject && H.yjkCompileMap && yStories.length) {
        yStories.forEach(function (st) {
          scenes.push(attachLoadDataToScene(FrameRebarPlan.buildFloorRebarSceneFromYJK(H.yjkProject, H.yjkCompileMap, H.model, H.designRes,
            { kind: "story", storyId: st.id }, { memSec: H.memSec, areaSec: H.areaSec })));
        });
      } else {
        var mStories = FrameRebarPlan.listModelStories(H.model);
        if (!mStories.length) {
          scenes.push(attachLoadDataToScene(FrameRebarPlan.buildFloorRebarSceneFromModel(H.model, H.designRes, Number(H.D.planeZ) || 0, { memSec: H.memSec, areaSec: H.areaSec })));
        } else {
          mStories.forEach(function (st) {
            scenes.push(attachLoadDataToScene(FrameRebarPlan.buildFloorRebarSceneFromModel(H.model, H.designRes, st.topElev, {
              memSec: H.memSec, areaSec: H.areaSec,
              title: st.name + " 平面配筋简图 · Z=" + st.topElev.toFixed(2) + "m"
            })));
          });
        }
      }
      return scenes.filter(Boolean);
    }

    var REBAR_EXPORT_KIND_DEFS = [
      { key: "section", label: "截面" },
      { key: "load", label: "荷载" },
      { key: "rebar", label: "配筋简图" },
      { key: "real", label: "实配图" },
      { key: "crack_only", label: "裂缝图" },
      { key: "defl", label: "挠度图" }
    ];
    var rebarExportSelectedKinds = ["section", "load", "rebar", "real", "crack_only", "defl"];

    function getSharedRebarExportBounds(opts) {
      if (opts && opts.bounds) { return opts.bounds; }
      var allSc = collectAllFloorRebarScenes();
      if (allSc && allSc.length && window.FrameRebarPlan && FrameRebarPlan.computeSharedBounds) {
        return FrameRebarPlan.computeSharedBounds(allSc);
      }
      return null;
    }

    function getSelectedRebarExportKinds(opts) {
      var raw = (opts && Array.isArray(opts.kinds) && opts.kinds.length) ? opts.kinds : rebarExportSelectedKinds;
      var valid = REBAR_EXPORT_KIND_DEFS.map(function (d) { return d.key; });
      var out = [];
      raw.forEach(function (k) {
        var nk = (k === "crack") ? "crack_only" : String(k || "");
        if (valid.indexOf(nk) >= 0 && out.indexOf(nk) < 0) { out.push(nk); }
      });
      return out;
    }

    function exportCurrentRebarPlanSVG(opts) {
      opts = opts || {};
      if (!window.FrameRebarPlan) { return ""; }
      var sc = buildCurrentRebarSceneForExport(opts);
      if (!sc) { return ""; }
      var curDoc = H.docById(H.activeDocId);
      var pName = opts.projectName || (curDoc && curDoc.name) || "FrameLab";
      var activeExportLayers = opts.layers || getActiveRebarPlanLayers();
      var kinds = getSelectedRebarExportKinds(opts);
      var svg = FrameRebarPlan.exportMatrixRebarSVG
        ? FrameRebarPlan.exportMatrixRebarSVG([sc], {
            projectName: pName,
            kinds: kinds,
            layers: activeExportLayers,
            bounds: getSharedRebarExportBounds(opts),
            showAxes: false,
            effLenMode: isSteelProjIO(),
            width: opts.width || 1120,
            height: opts.height || 780
          })
        : FrameRebarPlan.exportFloorRebarSVG(sc, {
            mode: opts.mode || H.D.designMode || "rebar",
            layers: activeExportLayers,
            showAxes: false,
            effLenMode: isSteelProjIO(),
            width: opts.width || 1120,
            height: opts.height || 780
          });
      if (opts.download && typeof Blob !== "undefined") {
        var blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
        var safeName = String(sc.storyName || "floor").replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, "_");
        downloadBlob(blob, "FrameLab_单层计算图_" + safeName + ".svg");
      }
      return svg;
    }

    function exportCurrentRebarPlanDXF(opts) {
      opts = opts || {};
      if (!window.FrameDXF) { alert("缺少 dxf_io.js"); return ""; }
      var sc = buildCurrentRebarSceneForExport(opts);
      var activeExportLayers = opts.layers || getActiveRebarPlanLayers();
      var kinds = getSelectedRebarExportKinds(opts);
      var dxf = (sc && FrameDXF.exportMatrixRebarDXF)
        ? FrameDXF.exportMatrixRebarDXF([sc], {
            kinds: kinds,
            layers: activeExportLayers,
            bounds: getSharedRebarExportBounds(opts),
            showAxes: false,
            textHeight: 300
          })
        : ((sc && FrameDXF.exportSceneDXF)
          ? FrameDXF.exportSceneDXF(sc, { mode: opts.mode || H.D.designMode || "rebar", layers: activeExportLayers, showAxes: false, textHeight: 300 })
          : FrameDXF.exportRebarPlanDXF({ model: H.model, designRes: H.designRes, memSec: H.memSec, storyZ: sc ? sc.zElev : undefined }));
      if (opts.download !== false) {
        var safeName = String((sc && sc.storyName) || "floor").replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, "_");
        FrameDXF.downloadTextFile("FrameLab_单层计算图_" + safeName + ".dxf", dxf);
      }
      return dxf;
    }

    function exportCurrentRebarPlanPDF(opts) {
      opts = opts || {};
      if (!window.FrameRebarPlan) { return ""; }
      var sc = buildCurrentRebarSceneForExport(opts);
      if (!sc) { return ""; }
      var curDoc = H.docById(H.activeDocId);
      var pName = opts.projectName || (curDoc && curDoc.name) || "FrameLab 结构工程";
      var activeExportLayers = opts.layers || getActiveRebarPlanLayers();
      var kinds = getSelectedRebarExportKinds(opts);
      var html = FrameRebarPlan.exportMultiKindRebarHTML
        ? FrameRebarPlan.exportMultiKindRebarHTML([sc], {
            projectName: pName,
            title: pName + " · " + (sc.storyName || "单层") + " 计算图纸",
            kinds: kinds,
            layers: activeExportLayers,
            bounds: getSharedRebarExportBounds(opts),
            showAxes: false,
            effLenMode: isSteelProjIO(),
            autoPrint: opts.autoPrint !== false
          })
        : FrameRebarPlan.exportSingleFloorRebarHTML(sc, {
            title: pName + " · " + (sc.title || sc.storyName || "单层平面配筋简图"),
            mode: opts.mode || H.D.designMode || "rebar",
            layers: activeExportLayers,
            showAxes: false,
            effLenMode: isSteelProjIO(),
            autoPrint: opts.autoPrint !== false
          });
      var win = window.open("", "_blank");
      if (win && win.document) {
        win.document.open(); win.document.write(html); win.document.close();
      } else if (typeof Blob !== "undefined") {
        var safeName = String(sc.storyName || "floor").replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, "_");
        downloadBlob(new Blob([html], { type: "text/html;charset=utf-8" }), "FrameLab_单层计算图_" + safeName + "_打印PDF.html");
      }
      return html;
    }

    function exportAllFloorsRebarPlanSVG(opts) {
      opts = opts || {};
      if (!window.FrameRebarPlan) { return ""; }
      var scenes = collectAllFloorRebarScenes();
      var curDoc = H.docById(H.activeDocId);
      var pName = opts.projectName || (curDoc && curDoc.name) || "FrameLab 结构工程";
      var activeAllLayers = opts.layers || getActiveRebarPlanLayers();
      var kinds = getSelectedRebarExportKinds(opts);
      var svg = FrameRebarPlan.exportMatrixRebarSVG
        ? FrameRebarPlan.exportMatrixRebarSVG(scenes, {
            projectName: pName,
            kinds: kinds,
            layers: activeAllLayers,
            showAxes: false,
            effLenMode: isSteelProjIO(),
            width: opts.width || 1120,
            height: opts.height || 780
          })
        : FrameRebarPlan.exportAllFloorsRebarSVG(scenes, {
            projectName: pName,
            mode: opts.mode || H.D.designMode || "rebar",
            layers: activeAllLayers,
            showAxes: false,
            effLenMode: isSteelProjIO(),
            width: opts.width || 1120,
            height: opts.height || 780
          });
      if (opts.download !== false && typeof Blob !== "undefined") {
        var safeProj = String(pName).replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, "_");
        downloadBlob(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), safeProj + "_全楼计算图.svg");
      }
      return svg;
    }

    function exportAllFloorsRebarPlanDXF(opts) {
      opts = opts || {};
      if (!window.FrameDXF) { alert("缺少 dxf_io.js"); return ""; }
      var scenes = collectAllFloorRebarScenes();
      var curDoc = H.docById(H.activeDocId);
      var pName = opts.projectName || (curDoc && curDoc.name) || "FrameLab";
      var activeAllLayers = opts.layers || getActiveRebarPlanLayers();
      var kinds = getSelectedRebarExportKinds(opts);
      var dxf = (scenes.length && FrameDXF.exportMatrixRebarDXF)
        ? FrameDXF.exportMatrixRebarDXF(scenes, {
            projectName: pName,
            kinds: kinds,
            layers: activeAllLayers,
            showAxes: false,
            textHeight: 300
          })
        : FrameDXF.exportRebarPlanDXF({ model: H.model, designRes: H.designRes, memSec: H.memSec });
      if (opts.download !== false) {
        var safeProj = String(pName).replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, "_");
        FrameDXF.downloadTextFile(safeProj + "_全楼计算图.dxf", dxf);
      }
      return dxf;
    }

    function exportAllFloorsRebarPlanHTML(opts) {
      opts = opts || {};
      if (!window.FrameRebarPlan) { return ""; }
      var scenes = collectAllFloorRebarScenes();
      var curDoc = H.docById(H.activeDocId);
      var pName = opts.projectName || (curDoc && curDoc.name) || "FrameLab 结构工程";
      var activeAllLayers = opts.layers || getActiveRebarPlanLayers();
      var kinds = getSelectedRebarExportKinds(opts);
      var html = FrameRebarPlan.exportMultiKindRebarHTML
        ? FrameRebarPlan.exportMultiKindRebarHTML(scenes, {
            projectName: pName,
            kinds: kinds,
            layers: activeAllLayers,
            showAxes: false,
            effLenMode: isSteelProjIO(),
            autoPrint: !!opts.autoPrint
          })
        : FrameRebarPlan.exportAllFloorsRebarHTML(scenes, {
            projectName: pName,
            mode: opts.mode || H.D.designMode || "rebar",
            layers: activeAllLayers,
            showAxes: false,
            effLenMode: isSteelProjIO(),
            autoPrint: !!opts.autoPrint
          });
      if (opts.openPrint) {
        var win = window.open("", "_blank");
        if (win && win.document) {
          win.document.open(); win.document.write(html); win.document.close();
        } else if (typeof Blob !== "undefined") {
          downloadBlob(new Blob([html], { type: "text/html;charset=utf-8" }), "FrameLab_全楼计算图_打印PDF.html");
        }
      }
      return html;
    }

    function closeRebarExportModal() {
      var m = $("rebarExportModal");
      if (m) { m.classList.add("hidden"); }
    }
    if ($("rebarExportClose")) { $("rebarExportClose").addEventListener("click", closeRebarExportModal); }
    if ($("rebarExportModal")) {
      $("rebarExportModal").addEventListener("click", function (ev) {
        if (ev.target === $("rebarExportModal")) { closeRebarExportModal(); }
      });
    }

    function openRebarExportModal(initialScope) {
      var m = $("rebarExportModal"), ttl = $("rebarExportTitle"), body = $("rebarExportBody");
      if (!m || !body) { return; }
      var scope = (initialScope === "all") ? "all" : "single";

      function describeLayers(ly) {
        if (!ly) { return "梁 / 柱 / 墙 / 核"; }
        if (ly.slabs && !ly.beams && !ly.columns && !ly.walls) { return "楼板配筋"; }
        var arr = [];
        if (ly.beams !== false) { arr.push("梁"); }
        if (ly.columns !== false) { arr.push("柱"); }
        if (ly.walls !== false) { arr.push("墙"); }
        if (ly.joints !== false) { arr.push("核"); }
        if (ly.slabs) { arr.push("板"); }
        return arr.length ? arr.join(" / ") : "无";
      }

      function readCheckedKinds() {
        var list = [];
        REBAR_EXPORT_KIND_DEFS.forEach(function (d) {
          var el = body.querySelector('input[data-rexp-kind="' + d.key + '"]');
          if (el && el.checked) { list.push(d.key); }
        });
        return list;
      }

      function render() {
        var isAll = (scope === "all");
        var sc = buildCurrentRebarSceneForExport({});
        var allScenes = collectAllFloorRebarScenes();
        var ly = getActiveRebarPlanLayers();
        var nStories = isAll ? allScenes.length : (sc ? 1 : 0);
        var scopeInfo = isAll
          ? ("全楼共 <b>" + allScenes.length + "</b> 层计算图纸")
          : ("当前楼层：<b>" + pioEscHtml((sc && (sc.title || sc.storyName)) || "当前层") + "</b>");

        var checksHtml = REBAR_EXPORT_KIND_DEFS.map(function (d) {
          var checked = rebarExportSelectedKinds.indexOf(d.key) >= 0 ? " checked" : "";
          return '<label style="display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;cursor:pointer;font-size:12.5px;user-select:none">' +
            '<input type="checkbox" data-rexp-kind="' + d.key + '"' + checked + ' style="margin:0;cursor:pointer"/>' +
            '<span>' + d.label + '</span></label>';
        }).join("");

        ttl.textContent = isAll ? "全楼计算图纸输出" : "单层计算图纸输出";
        body.innerHTML =
          '<div style="display:flex;gap:6px">' +
            '<button type="button" class="ibtn' + (!isAll ? ' solid' : '') + '" id="rexp-tab-single" style="flex:1">单层</button>' +
            '<button type="button" class="ibtn' + (isAll ? ' solid' : '') + '" id="rexp-tab-all" style="flex:1">全楼（' + allScenes.length + ' 层）</button>' +
          '</div>' +
          '<div class="pio-summary">' +
            '<div>' + scopeInfo + '</div>' +
            '<div class="pio-tags">' +
              '<span class="pio-tag">字高 300mm 细文字</span>' +
              '<span class="pio-tag">不显示轴线</span>' +
              '<span class="pio-tag">图层：' + pioEscHtml(describeLayers(ly)) + '</span>' +
              (H.designRes ? '<span class="pio-tag ok">✔ 已完成规范设计</span>' : '<span class="pio-tag warn">⚠ 尚未设计（将仅导出几何/截面）</span>') +
            '</div>' +
          '</div>' +
          '<div style="padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc">' +
            '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-size:12.5px;color:#334155">' +
              '<b>输出图种（共 <span id="rexp-cnt">' + (rebarExportSelectedKinds.length * nStories) + '</span> 张）</b>' +
              '<span style="display:inline-flex;gap:6px">' +
                '<button type="button" class="ibtn" id="rexp-all-kinds" style="padding:2px 8px;font-size:11.5px">全选</button>' +
                '<button type="button" class="ibtn" id="rexp-clr-kinds" style="padding:2px 8px;font-size:11.5px">清空</button>' +
              '</span>' +
            '</div>' +
            '<div style="display:flex;flex-wrap:wrap;gap:6px">' + checksHtml + '</div>' +
          '</div>' +
          '<div class="pio-cards">' +
            '<button type="button" class="pio-card primary" id="rexp-btn-pdf">' +
              '<div class="pio-card-main"><div class="pio-card-ttl">📄 输出 PDF 矢量图纸（打印 / 另存 PDF）</div>' +
              '<div class="pio-card-desc">按图种依次分页：先输出所选楼层的全部截面，再输出荷载、配筋简图、实配图、裂缝图、挠度图；300mm 细文字、无轴线。</div></div>' +
              '<span class="ibtn solid">输出 PDF</span>' +
            '</button>' +
            '<button type="button" class="pio-card" id="rexp-btn-dxf">' +
              '<div class="pio-card-main"><div class="pio-card-ttl">📐 输出 DXF 单文件（PKPM 矩阵排版 .dxf）</div>' +
              '<div class="pio-card-desc">合并为单个 DXF（单位 mm，300mm 字高，无轴线）：每张图适度矩形框包裹，从下到上为楼层、从左到右为图种。</div></div>' +
              '<span class="ibtn">输出 DXF</span>' +
            '</button>' +
            '<button type="button" class="pio-card" id="rexp-btn-svg">' +
              '<div class="pio-card-main"><div class="pio-card-ttl">🖼 输出 SVG 单文件（矩阵矢量图 .svg）</div>' +
              '<div class="pio-card-desc">合并为单个无损矢量 SVG：每张图矩形框包裹，从下到上为楼层、从左到右为图种，300mm 细文字、无轴线。</div></div>' +
              '<span class="ibtn">输出 SVG</span>' +
            '</button>' +
          '</div>';

        function syncCount() {
          rebarExportSelectedKinds = readCheckedKinds();
          var cntEl = $("rexp-cnt");
          if (cntEl) { cntEl.textContent = String(rebarExportSelectedKinds.length * nStories); }
        }
        body.querySelectorAll('input[data-rexp-kind]').forEach(function (inp) {
          inp.addEventListener("change", syncCount);
        });
        $("rexp-all-kinds").addEventListener("click", function () {
          rebarExportSelectedKinds = REBAR_EXPORT_KIND_DEFS.map(function (d) { return d.key; });
          render();
        });
        $("rexp-clr-kinds").addEventListener("click", function () {
          rebarExportSelectedKinds = [];
          render();
        });
        $("rexp-tab-single").addEventListener("click", function () { scope = "single"; render(); });
        $("rexp-tab-all").addEventListener("click", function () { scope = "all"; render(); });

        function ensureKinds() {
          var ks = readCheckedKinds();
          rebarExportSelectedKinds = ks;
          if (!ks.length) {
            showProjToast("⚠ 请至少勾选一种图纸（截面 / 荷载 / 配筋简图 / 实配图 / 裂缝图 / 挠度图）");
            return null;
          }
          return ks;
        }

        $("rexp-btn-svg").addEventListener("click", function () {
          var ks = ensureKinds();
          if (!ks) { return; }
          closeRebarExportModal();
          if (scope === "all") { exportAllFloorsRebarPlanSVG({ download: true, kinds: ks }); }
          else { exportCurrentRebarPlanSVG({ download: true, kinds: ks }); }
          showProjToast("✔ 已导出" + (scope === "all" ? "全楼" : "单层") + "计算图纸 SVG");
        });
        $("rexp-btn-dxf").addEventListener("click", function () {
          var ks = ensureKinds();
          if (!ks) { return; }
          closeRebarExportModal();
          if (scope === "all") { exportAllFloorsRebarPlanDXF({ download: true, kinds: ks }); }
          else { exportCurrentRebarPlanDXF({ download: true, kinds: ks }); }
          showProjToast("✔ 已导出" + (scope === "all" ? "全楼" : "单层") + "计算图纸 DXF");
        });
        $("rexp-btn-pdf").addEventListener("click", function () {
          var ks = ensureKinds();
          if (!ks) { return; }
          closeRebarExportModal();
          if (scope === "all") { exportAllFloorsRebarPlanHTML({ openPrint: true, autoPrint: true, kinds: ks }); }
          else { exportCurrentRebarPlanPDF({ autoPrint: true, kinds: ks }); }
        });
      }

      render();
      m.classList.remove("hidden");
    }

    function initRebarPlanUI() {
      var sel = $("rp-story");
      if (sel && !sel._wired) {
        sel._wired = true;
        function applyStoryVal(v) {
          if (!v) { return; }
          if (v === "support:base" && window.FrameYJKUI && FrameYJKUI.setRebarTarget) {
            var sInfoA = FrameYJKUI.getSupportLayerInfo ? FrameYJKUI.getSupportLayerInfo() : null;
            var zSupA = sInfoA ? Number(sInfoA.minZ || 0) : 0;
            H.D.planeZ = Number(zSupA.toFixed(3));
            var inpZSupA = $("in-planeZ");
            if (inpZSupA) { inpZSupA.value = String(H.D.planeZ); }
            FrameYJKUI.setRebarTarget({ kind: "support" });
            return;
          }
          if (v.indexOf("story:") === 0 && window.FrameYJKUI && FrameYJKUI.setRebarTarget) {
            var sidRP = v.slice(6);
            FrameYJKUI.setRebarTarget({ kind: "story", storyId: sidRP });
            if (H.yjkProject && H.yjkProject.storyAssembly) {
              var stRP = H.yjkProject.storyAssembly.filter(function (s) { return s.id === sidRP; })[0];
              if (stRP) {
                var zRP = isFinite(stRP.topElev) ? stRP.topElev : (Number(stRP.baseElev || 0) + Number(stRP.height || 3.6));
                H.D.planeZ = Number(zRP.toFixed(3));
                var inpZRP = $("in-planeZ");
                if (inpZRP) { inpZRP.value = String(H.D.planeZ); }
              }
            }
            H.draw();
          } else if (v.indexOf("env:") === 0 && window.FrameYJKUI && FrameYJKUI.setRebarTarget) {
            var envSfId = v.slice(4);
            FrameYJKUI.setRebarTarget({ kind: "envelope", stdFloorId: envSfId });
            if (H.yjkProject && H.yjkProject.storyAssembly) {
              var stEnv = H.yjkProject.storyAssembly.filter(function (s) { return s.stdFloorId === envSfId; })[0];
              if (stEnv) {
                var zEnv = isFinite(stEnv.topElev) ? stEnv.topElev : (Number(stEnv.baseElev || 0) + Number(stEnv.height || 3.6));
                H.D.planeZ = Number(zEnv.toFixed(3));
                var inpZEnv = $("in-planeZ");
                if (inpZEnv) { inpZEnv.value = String(H.D.planeZ); }
              }
            }
            H.draw();
          } else if (v.indexOf("z:") === 0) {
            var zv = parseFloat(v.slice(2));
            if (isFinite(zv)) {
              _rpAutoSnapped = true;
              H.D.planeZ = zv;
              var inpZ = $("in-planeZ");
              if (inpZ) { inpZ.value = String(Number(zv.toFixed(3))); }
              H.draw();
            }
          }
        }
        sel.addEventListener("change", function () { applyStoryVal(sel.value); });
        var bPrev = $("rp-prev"), bNext = $("rp-next");
        if (bPrev) {
          bPrev.addEventListener("click", function () {
            if (sel.selectedIndex > 0) { sel.selectedIndex -= 1; applyStoryVal(sel.value); }
          });
        }
        if (bNext) {
          bNext.addEventListener("click", function () {
            if (sel.selectedIndex < sel.options.length - 1) { sel.selectedIndex += 1; applyStoryVal(sel.value); }
          });
        }
      }
      qAll("#rebarPlanBar [data-rplayer]").forEach(function (btn) {
        if (btn._wired) { return; }
        btn._wired = true;
        btn.addEventListener("click", function () {
          var k = btn.getAttribute("data-rplayer");
          var active = null;
          if (window.FrameYJKUI && FrameYJKUI.toggleRebarLayer) {
            active = FrameYJKUI.toggleRebarLayer(k);
            if (active) {
              rebarPlanLayers = {
                grid: active.grid !== false,
                beams: !!active.beams,
                columns: !!active.columns,
                walls: !!active.walls,
                joints: !!active.joints,
                slabs: !!active.slabs,
                beamDir: active.beamDir || rebarPlanLayers.beamDir || "both"
              };
            }
          } else if (window.FrameRebarPlan && FrameRebarPlan.toggleRebarLayer) {
            rebarPlanLayers = FrameRebarPlan.toggleRebarLayer(rebarPlanLayers, k, rebarPlanPrevFrame);
            active = rebarPlanLayers;
            H.draw();
          } else {
            rebarPlanLayers[k] = !rebarPlanLayers[k];
            active = rebarPlanLayers;
            H.draw();
          }
          active = active || getActiveRebarPlanLayers();
          qAll("#rebarPlanBar [data-rplayer]").forEach(function (b2) {
            var k2 = b2.getAttribute("data-rplayer");
            b2.classList.toggle("on", !!active[k2]);
          });
        });
      });
      qAll("#rebarPlanBar [data-rpdir]").forEach(function (btn) {
        if (btn._wired) { return; }
        btn._wired = true;
        btn.addEventListener("click", function () {
          var dir = btn.getAttribute("data-rpdir") || "both";
          rebarPlanLayers.beamDir = dir;
          if (window.FrameYJKUI && FrameYJKUI.setRebarBeamDir) {
            FrameYJKUI.setRebarBeamDir(dir);
          } else {
            H.draw();
          }
          qAll("#rebarPlanBar [data-rpdir]").forEach(function (b2) {
            b2.classList.toggle("on", b2.getAttribute("data-rpdir") === dir);
          });
        });
      });
      var bSvg = $("rp-svg");
      if (bSvg && !bSvg._wired) {
        bSvg._wired = true;
        bSvg.addEventListener("click", function () { openRebarExportModal("single"); });
      }
      var bPrint = $("rp-print-all");
      if (bPrint && !bPrint._wired) {
        bPrint._wired = true;
        bPrint.addEventListener("click", function () { openRebarExportModal("all"); });
      }
    }

    return {
      pioEscHtml: pioEscHtml,
      showProjToast: showProjToast,
      downloadBlob: downloadBlob,
      collectResultsState: collectResultsState,
      buildCurrentProjectBundle: buildCurrentProjectBundle,
      applyLoadedProjectBundle: applyLoadedProjectBundle,
      scheduleAutoSave: scheduleAutoSave,
      readAutoSaveDraft: readAutoSaveDraft,
      clearAutoSaveDraft: clearAutoSaveDraft,
      openSaveProjectModal: openSaveProjectModal,
      openLoadProjectModal: openLoadProjectModal,
      doQuickSaveProject: doQuickSaveProject,
      getRebarPlanLayers: function () { return rebarPlanLayers; },
      syncRebarPlanBar: syncRebarPlanBar,
      exportCurrentRebarPlanSVG: exportCurrentRebarPlanSVG,
      exportAllFloorsRebarPlanHTML: exportAllFloorsRebarPlanHTML,
      initRebarPlanUI: initRebarPlanUI
    };
  }

  global.FrameAppIO = { init: init };
})(typeof window !== 'undefined' ? window : globalThis);
