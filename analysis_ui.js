/* ============================================================================
 * FrameLab 检查、反应谱、设计流程与组合管理模块 (analysis_ui.js)
 * - 模型检查提示中心（已知晓状态、状态栏浮窗、显色模式菜单）
 * - 模型与荷载检查控制器（YJK/PKPM 数检、手动核查、守门、3D 叠加）
 * - 设计模块入口与总信息计算参数对话框
 * - YJK 振型分解反应谱分析（CQC / SRSS）、全流程自动设计与计算书
 * - 工况切换条 & YJK 荷载组合管理弹窗
 * 通过 FrameAnalysisUI.init(_H) 注入宿主桥接对象。
 * ============================================================================ */
(function (global) {
  "use strict";

  function init(_H) {
    var $ = function (id) { return document.getElementById(id); };
    var qAll = function (sel) { return (document && document.querySelectorAll) ? document.querySelectorAll(sel) : []; };

    /* ================= 模型检查提示中心（基础不同标高等，支持“已知晓”归零） ================= */
    var currentModelNotices = [];
    var currentDesignNotice = null;
    // (shared state moved to index.html: lastDesignStatusInfo)
    // (shared state moved to index.html: designProcessRecords)
    function setDesignStatusNotice(info) {
      _H.lastDesignStatusInfo = info || null;
      currentDesignNotice = (info && info.noticeCard) ? info.noticeCard : null;
      var el = $("sb-design-status");
      if (el) {
        if (!info || !info.text) {
          el.textContent = "";
          el.title = "点击查看设计检查与重算记录";
          el.classList.add("hidden");
          el.classList.remove("warn", "ok");
        } else {
          el.textContent = info.text;
          el.title = info.detail || info.text;
          el.classList.remove("hidden", "warn", "ok");
          el.classList.add(info.level === "warn" ? "warn" : "ok");
        }
      }
      refreshModelNotices();
    }
    function getAckNoticeStore() {
      if (_H.D.modelMode === "yjk" && _H.yjkProject) {
        if (!_H.yjkProject.acknowledgedNotices || typeof _H.yjkProject.acknowledgedNotices !== "object") {
          _H.yjkProject.acknowledgedNotices = {};
        }
        return _H.yjkProject.acknowledgedNotices;
      }
      if (!_H.D.acknowledgedNotices || typeof _H.D.acknowledgedNotices !== "object") {
        _H.D.acknowledgedNotices = {};
      }
      return _H.D.acknowledgedNotices;
    }
    function isNoticeAcknowledged(notice) {
      if (!notice) { return false; }
      var store = getAckNoticeStore();
      var rec = store[notice.id];
      return !!(rec && rec.fingerprint === notice.fingerprint);
    }
    function setNoticeAcknowledged(noticeId, fingerprint, ack) {
      var store = getAckNoticeStore();
      if (ack) {
        store[noticeId] = { fingerprint: fingerprint, at: Date.now() };
      } else {
        delete store[noticeId];
      }
      updateNoticeBadgeUI();
      renderNoticePopover();
    }
    function updateNoticeBadgeUI() {
      var btn = $("sb-notice-btn");
      if (!btn) { return; }
      var activeCount = 0;
      currentModelNotices.forEach(function (n) { if (!isNoticeAcknowledged(n)) { activeCount++; } });
      if (activeCount > 0) {
        btn.textContent = "⚠ 提示 " + activeCount;
        btn.classList.add("has-warn");
        btn.title = "有 " + activeCount + " 条未确认的模型提示，点击查看细节";
      } else {
        btn.textContent = "✓ 提示 0";
        btn.classList.remove("has-warn");
        btn.title = currentModelNotices.length
          ? ("共有 " + currentModelNotices.length + " 条提示已标记知晓，点击查看")
          : "模型基础/支座检查正常，无提示信息";
      }
    }
    function refreshModelNotices() {
      var list = [];
      try {
        if (window.FrameModelCheck && typeof FrameModelCheck.checkAll === "function" && _H.model) {
          var rpt = runModelCheck({ silent: true, skipNoticeRefresh: true });
          if (rpt && Array.isArray(rpt.issues)) {
            rpt.issues.forEach(function (it) {
              if (it.severity === "error" || it.severity === "warning") {
                // 避免与 currentDesignNotice 重复展示风载/反应谱条目
                if (currentDesignNotice && (it.id === "check_wind_stale" || it.id === "check_rs_stale")) { return; }
                list.push(it);
              }
            });
          }
        } else if (window.FrameYJK && typeof FrameYJK.diagnoseModel === "function" && _H.model) {
          list = FrameYJK.diagnoseModel(_H.model, _H.yjkCompileMap) || [];
        }
      } catch (eN) { list = []; }
      if (currentDesignNotice) {
        list.push(currentDesignNotice);
      }
      currentModelNotices = list;
      updateNoticeBadgeUI();
      var pop = $("noticePopover");
      if (pop && !pop.classList.contains("hidden")) { renderNoticePopover(); }
      return currentModelNotices;
    }
    function renderNoticePopover() {
      var body = $("noticePopBody");
      if (!body) { return; }
      var activeCnt = 0;
      currentModelNotices.forEach(function (n) { if (!isNoticeAcknowledged(n)) { activeCnt++; } });
      if ($("noticePopTitle")) {
        $("noticePopTitle").textContent = "模型与设计检查提示（未确认 " + activeCnt + " / 共 " + currentModelNotices.length + " 条）";
      }
      if (!currentModelNotices.length && !_H.designProcessRecords.length && !_H.lastDesignStatusInfo) {
        body.innerHTML = '<div style="color:var(--tx-2);padding:8px 2px">当前模型支座标高一致，暂无异常提示。</div>';
        return;
      }
      body.innerHTML = "";
      if (_H.lastDesignStatusInfo && _H.lastDesignStatusInfo.text && !_H.lastDesignStatusInfo.noticeCard) {
        var stCard = document.createElement("div");
        stCard.className = "notice-card" + (_H.lastDesignStatusInfo.level === "warn" ? "" : " acked");
        var stTtl = document.createElement("div");
        stTtl.className = "notice-card-ttl";
        stTtl.innerHTML = "<span>" + (_H.lastDesignStatusInfo.level === "warn" ? "⚠ " : "✓ ") + "最近全过程执行状态</span>";
        stCard.appendChild(stTtl);
        var stDesc = document.createElement("div");
        stDesc.className = "notice-card-desc";
        stDesc.textContent = _H.lastDesignStatusInfo.detail || _H.lastDesignStatusInfo.text;
        stCard.appendChild(stDesc);
        body.appendChild(stCard);
      } else if (!currentModelNotices.length) {
        var okDiv = document.createElement("div");
        okDiv.style.cssText = "color:var(--tx-2);padding:4px 2px";
        okDiv.textContent = (_H.lastDesignStatusInfo && _H.lastDesignStatusInfo.text)
          ? _H.lastDesignStatusInfo.text
          : "当前模型支座标高一致，暂无异常提示。";
        body.appendChild(okDiv);
      }
      currentModelNotices.forEach(function (n) {
        var acked = isNoticeAcknowledged(n);
        var card = document.createElement("div");
        card.className = "notice-card" + (acked ? " acked" : "");
        var ttl = document.createElement("div");
        ttl.className = "notice-card-ttl";
        ttl.innerHTML = "<span>" + (acked ? "✓ " : "⚠ ") + n.title + "</span>" +
          '<span style="font-size:10.5px;font-weight:400;color:var(--tx-3)">' + (acked ? "已知晓" : "待核实") + "</span>";
        card.appendChild(ttl);
        var desc = document.createElement("div");
        desc.className = "notice-card-desc";
        desc.textContent = n.summary;
        card.appendChild(desc);
        if (Array.isArray(n.lines) && n.lines.length) {
          n.lines.forEach(function (lineText) {
            var row = document.createElement("div");
            row.className = "notice-elev-row";
            var txt = document.createElement("span");
            txt.textContent = String(lineText);
            row.appendChild(txt);
            card.appendChild(row);
          });
        }
        if (Array.isArray(n.details) && n.details.length) {
          n.details.forEach(function (d) {
            if (!d || d.z == null || !Array.isArray(d.nodeIds)) { return; }
            var row = document.createElement("div");
            row.className = "notice-elev-row";
            var txt = document.createElement("span");
            txt.textContent = "标高 Z=" + Number(d.z).toFixed(2) + "m · " + d.count + " 个支座" +
              (d.autoSteppedCount > 0 ? ("（含 " + d.autoSteppedCount + " 处自动分台阶判定）") : "") +
              " · 节点 #" + d.nodeIds.slice(0, 8).join(", #") + (d.nodeIds.length > 8 ? "…" : "");
            row.appendChild(txt);
            var btnSel = document.createElement("button");
            btnSel.type = "button";
            btnSel.className = "ibtn";
            btnSel.textContent = "选中高亮";
            btnSel.addEventListener("click", function () {
              _H.selNodes = {}; _H.selMembers = {}; _H.selAreas = {}; _H.selCuts = {}; _H.selYjkSlab = null;
              d.nodeIds.forEach(function (nid) { _H.selNodes[nid] = true; });
              _H.draw(); _H.updatePopup();
            });
            row.appendChild(btnSel);
            card.appendChild(row);
          });
        }
        var ackRow = document.createElement("div");
        ackRow.className = "notice-ack-row";
        var lab = document.createElement("label");
        lab.className = "chk";
        lab.style.margin = "0";
        var cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = acked;
        cb.setAttribute("data-notice-ack", n.id);
        cb.addEventListener("change", function () {
          setNoticeAcknowledged(n.id, n.fingerprint, cb.checked);
        });
        lab.appendChild(cb);
        lab.appendChild(document.createTextNode(n.ackLabel || " 已知晓（勾选后状态栏提示计数归 0；标高变化时自动重提示）"));
        ackRow.appendChild(lab);
        card.appendChild(ackRow);
        body.appendChild(card);
      });
      if (_H.designProcessRecords.length) {
        var recCard = document.createElement("div");
        recCard.className = "notice-card";
        var recTtl = document.createElement("div");
        recTtl.className = "notice-card-ttl";
        recTtl.innerHTML = '<span>📝 全过程按总信息重算记录</span><span style="font-size:10.5px;font-weight:400;color:var(--tx-3)">最近 ' + _H.designProcessRecords.length + " 条</span>";
        recCard.appendChild(recTtl);
        _H.designProcessRecords.slice().reverse().slice(0, 6).forEach(function (rec) {
          var rRow = document.createElement("div");
          rRow.className = "notice-elev-row";
          var rTxt = document.createElement("span");
          rTxt.textContent = "[" + rec.time + "] " + rec.summary;
          rRow.appendChild(rTxt);
          recCard.appendChild(rRow);
        });
        body.appendChild(recCard);
      }
    }
    if ($("sb-notice-btn")) {
      $("sb-notice-btn").addEventListener("click", function () {
        var pop = $("noticePopover");
        if (!pop) { return; }
        var willShow = pop.classList.contains("hidden");
        if (willShow) {
          refreshModelNotices();
          renderNoticePopover();
          pop.classList.remove("hidden");
        } else {
          pop.classList.add("hidden");
        }
      });
    }
    if ($("sb-design-status")) {
      $("sb-design-status").addEventListener("click", function () {
        var pop = $("noticePopover");
        if (!pop) { return; }
        var willShow = pop.classList.contains("hidden");
        if (willShow) {
          refreshModelNotices();
          renderNoticePopover();
          pop.classList.remove("hidden");
        } else {
          pop.classList.add("hidden");
        }
      });
    }
    if ($("sb-exec-status")) {
      $("sb-exec-status").addEventListener("click", function () {
        var el = $("sb-exec-status");
        if (!el || el.getAttribute("data-exec-state") !== "manual-pending") { return; }
        var btn = $("top-full-process") || $("btn-design-full");
        if (btn) { btn.click(); }
        else if (typeof runFullDesignProcess === "function") { runFullDesignProcess(); }
      });
    }
    if ($("noticePopClose")) {
      $("noticePopClose").addEventListener("click", function () {
        var pop = $("noticePopover");
        if (pop) { pop.classList.add("hidden"); }
      });
    }
    (function initColorModePopover() {
      var btn = $("sb-colormode-btn"), pop = $("colorModePopover");
      if (!btn || !pop) { return; }
      btn.addEventListener("mouseenter", function () { openColorModePop(false); });
      btn.addEventListener("mouseleave", function () { scheduleCloseColorModePop(); });
      btn.addEventListener("click", function (ev) {
        if (ev && ev.stopPropagation) { ev.stopPropagation(); }
        if (!pop.classList.contains("hidden") && _cmPinned) {
          closeColorModePop(true);
        } else {
          openColorModePop(true);
        }
      });
      pop.addEventListener("mouseenter", function () {
        if (_cmHoverTimer) { clearTimeout(_cmHoverTimer); _cmHoverTimer = null; }
      });
      pop.addEventListener("mouseleave", function () { scheduleCloseColorModePop(); });
      var ndChk = $("cmShowNodesChk");
      if (ndChk) {
        ndChk.addEventListener("change", function () {
          _H.D.showNodes = !!ndChk.checked;
          _H.draw();
        });
      }
      var axChk = $("cmShowAxesChk");
      if (axChk) {
        axChk.addEventListener("change", function () {
          _H.D.showAxes = !!axChk.checked;
          _H.draw();
        });
      }
      var dmChk = $("cmShowDimsChk");
      if (dmChk) {
        dmChk.addEventListener("change", function () {
          if (window.FrameYJKUI && FrameYJKUI.setShowDims) { FrameYJKUI.setShowDims(!!dmChk.checked); }
        });
      }
      var bdChk = $("cmShowBeamDoubleChk");
      if (bdChk) {
        bdChk.addEventListener("change", function () {
          if (window.FrameYJKUI && FrameYJKUI.setBeamDouble) { FrameYJKUI.setBeamDouble(!!bdChk.checked); }
        });
      }
      pop.addEventListener("click", function (ev) {
        var t = ev && ev.target;
        while (t && t !== pop) {
          if (t.getAttribute && t.getAttribute("data-onion")) {
            var om = t.getAttribute("data-onion");
            if (window.FrameYJKUI && FrameYJKUI.setOnionSkin) { FrameYJKUI.setOnionSkin(om); }
            syncColorModeUI();
            return;
          }
          if (t.getAttribute && t.getAttribute("data-colormode")) {
            setColorMode(t.getAttribute("data-colormode"));
            closeColorModePop(true);
            return;
          }
          t = t.parentNode;
        }
      });
      document.addEventListener("click", function (ev) {
        if (pop.classList.contains("hidden")) { return; }
        var n = ev && ev.target;
        while (n) {
          if (n === pop || n === btn) { return; }
          n = n.parentNode;
        }
        closeColorModePop(true);
      });
      document.addEventListener("keydown", function (ev) {
        if (ev && ev.key === "Escape" && !pop.classList.contains("hidden")) {
          closeColorModePop(true);
        }
      });
    })();


    /* ================= 模型与荷载检查控制器（YJK/PKPM 数检 + 手动核查 + 守门） ================= */
    // (shared state moved to index.html: lastCheckReport)
    // (shared state moved to index.html: checkCatFilter)
    // (shared state moved to index.html: checkSevFilter)
    // (shared state moved to index.html: checkOnlyUnacked)
    var checkModelGroupKey = null;
    // (shared state moved to index.html: checkHighlight)
    // (shared state moved to index.html: checkGateDismissedFp)
    var checkDebounceTimer = null;
    // (shared state moved to index.html: checkRulesModalCat)
    // (shared state moved to index.html: checkRulesModalQuery)
    var CHECK_RULES_STORAGE_KEY = "fl_check_rules_v1";

    function ensureCheckRuleConfig() {
      if (!_H.D.checkRuleConfig || typeof _H.D.checkRuleConfig !== "object") {
        _H.D.checkRuleConfig = { disabled: {}, customRules: [] };
      }
      if (!_H.D.checkRuleConfig.disabled || typeof _H.D.checkRuleConfig.disabled !== "object") {
        _H.D.checkRuleConfig.disabled = {};
      }
      if (!Array.isArray(_H.D.checkRuleConfig.customRules)) {
        _H.D.checkRuleConfig.customRules = [];
      }
      return _H.D.checkRuleConfig;
    }

    function loadCheckRuleConfigFromStorage() {
      try {
        var raw = localStorage.getItem(CHECK_RULES_STORAGE_KEY);
        if (!raw) { return; }
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          var cfg = ensureCheckRuleConfig();
          if (parsed.disabled && typeof parsed.disabled === "object") { cfg.disabled = parsed.disabled; }
          if (Array.isArray(parsed.customRules)) {
            cfg.customRules = parsed.customRules;
            if (window.FrameModelCheck && FrameModelCheck.setCustomRules) {
              FrameModelCheck.setCustomRules(parsed.customRules);
            }
          }
        }
      } catch (eLs) {}
    }

    function saveCheckRuleConfigToStorage() {
      try {
        var cfg = ensureCheckRuleConfig();
        if (window.FrameModelCheck && FrameModelCheck.getCustomRules) {
          cfg.customRules = FrameModelCheck.getCustomRules().map(function (r) {
            return {
              id: r.id, code: r.code, name: r.name, category: r.category,
              severity: r.severity, enabled: r.enabled, source: r.source,
              naturalLanguage: r.naturalLanguage, desc: r.desc, spec: r.spec,
              script: r.script || null
            };
          });
        }
        localStorage.setItem(CHECK_RULES_STORAGE_KEY, JSON.stringify(cfg));
      } catch (eLs2) {}
    }
    loadCheckRuleConfigFromStorage();

    function setCheckRuleEnabled(code, enabled) {
      var cfg = ensureCheckRuleConfig();
      if (enabled) { delete cfg.disabled[code]; }
      else { cfg.disabled[code] = true; }
      saveCheckRuleConfigToStorage();
      runModelCheck({ silent: false });
      if ($("checkRulesModal") && !$("checkRulesModal").classList.contains("hidden")) {
        renderCheckRulesModal();
      }
    }

    function isPortalCheckActive() {
      if (_H.lastCheckReport && typeof _H.lastCheckReport.isPortal === "boolean") {
        return _H.lastCheckReport.isPortal;
      }
      if (window.FrameModelCheck && typeof FrameModelCheck.detectPortalMode === "function") {
        return !!FrameModelCheck.detectPortalMode(buildCheckCtx());
      }
      return false;
    }

    function setCheckCategoryEnabled(cat, enabled) {
      if (!window.FrameModelCheck || !FrameModelCheck.listAllRules) { return; }
      var cfg = ensureCheckRuleConfig();
      var rules = FrameModelCheck.listAllRules(cfg, { isPortal: isPortalCheckActive() });
      rules.forEach(function (r) {
        if (cat === "all" || r.category === cat) {
          if (enabled) { delete cfg.disabled[r.code]; }
          else { cfg.disabled[r.code] = true; }
        }
      });
      saveCheckRuleConfigToStorage();
      runModelCheck({ silent: false });
      renderCheckRulesModal();
    }

    function resetCheckRulesDefault() {
      var cfg = ensureCheckRuleConfig();
      cfg.disabled = {};
      saveCheckRuleConfigToStorage();
      runModelCheck({ silent: false });
      renderCheckRulesModal();
    }

    function openCheckRulesModal() {
      var m = $("checkRulesModal");
      if (!m) { return; }
      m.classList.remove("hidden");
      renderCheckRulesModal();
    }

    function closeCheckRulesModal() {
      var m = $("checkRulesModal");
      if (m) { m.classList.add("hidden"); }
    }

    function renderCheckRulesModal() {
      if (!window.FrameModelCheck || !FrameModelCheck.listAllRules) { return; }
      var cfg = ensureCheckRuleConfig();
      var isPortalNow = isPortalCheckActive();
      var allRules = FrameModelCheck.listAllRules(cfg, { isPortal: isPortalNow });
      var modalTitleEl = document.querySelector("#checkRulesModal .modal-head span");
      if (modalTitleEl) {
        modalTitleEl.textContent = isPortalNow
          ? "门式刚架专项检查项配置（GB 51022-2015 · 独立于多高层体系）"
          : "检查项配置（含超常规预警）与自然语言(LLM)规则接口";
      }
      var enabledAll = allRules.filter(function (r) { return r.enabled; }).length;
      if ($("crCountBadge")) {
        $("crCountBadge").textContent = "已启用 " + enabledAll + " / " + allRules.length;
      }
      var catBtns = qAll("#crCatTabs button[data-crcat]");
      var catNameMap = { all: "全部", abnormal: "超常规预警", geo: "几何拓扑", bc: "边界稳定", prop: "截面属性", load: "荷载导荷", code: "规范平衡", custom: "自定义/AI" };
      for (var i = 0; i < catBtns.length; i++) {
        var c = catBtns[i].getAttribute("data-crcat");
        var sub = c === "all" ? allRules : allRules.filter(function (r) { return r.category === c; });
        catBtns[i].textContent = (catNameMap[c] || c) + " (" + sub.length + ")";
        catBtns[i].classList.toggle("active", c === _H.checkRulesModalCat);
      }
      var llmSt = $("crLlmStatus");
      if (llmSt) {
        var hasLlm = !!(FrameModelCheck.hasLLMRuleTranslator && FrameModelCheck.hasLLMRuleTranslator());
        llmSt.textContent = hasLlm ? "⚡ 规则转译: 已接入" : "🔌 规则转译: 待接入";
        llmSt.classList.toggle("ready", hasLlm);
      }
      var revSt = $("crRevStatus");
      if (revSt) {
        var hasRev = !!(FrameModelCheck.hasLLMModelReviewer && FrameModelCheck.hasLLMModelReviewer());
        revSt.textContent = hasRev ? "⚡ 宏观审图: 已接入" : "🔌 宏观审图: 待接入";
        revSt.classList.toggle("ready", hasRev);
      }
      var q = String(_H.checkRulesModalQuery || "").trim().toLowerCase();
      var filtered = allRules.filter(function (r) {
        if (_H.checkRulesModalCat !== "all" && r.category !== _H.checkRulesModalCat) { return false; }
        if (q) {
          var hay = (r.code + " " + r.name + " " + r.desc + " " + (r.naturalLanguage || "")).toLowerCase();
          if (hay.indexOf(q) < 0) { return false; }
        }
        return true;
      });
      var listEl = $("chkRuleList");
      if (!listEl) { return; }
      listEl.innerHTML = "";
      if (!filtered.length) {
        listEl.innerHTML = '<div style="padding:14px;text-align:center;color:var(--tx-2);font-size:11.5px">无匹配的检查规则项</div>';
        return;
      }
      filtered.forEach(function (r) {
        var row = document.createElement("div");
        row.className = "cr-row";
        var cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = !!r.enabled;
        cb.setAttribute("data-rule-code", r.code);
        cb.addEventListener("change", function () {
          setCheckRuleEnabled(r.code, cb.checked);
        });
        var main = document.createElement("div");
        main.className = "cr-row-main";
        var top = document.createElement("div");
        top.className = "cr-row-top";
        var codeEl = document.createElement("span");
        codeEl.className = "chk-code";
        codeEl.textContent = r.code;
        var sevEl = document.createElement("span");
        sevEl.className = "cr-sev " + (r.severity === "error" ? "err" : (r.severity === "warning" ? "warn" : "info"));
        sevEl.textContent = r.severity === "error" ? "错误" : (r.severity === "warning" ? (r.category === "abnormal" ? "超常规" : "警告") : "提示");
        var nameEl = document.createElement("span");
        nameEl.className = "cr-row-name";
        nameEl.textContent = r.name;
        top.appendChild(codeEl);
        top.appendChild(sevEl);
        if (r.source === "llm" || r.source === "custom") {
          var aiEl = document.createElement("span");
          aiEl.className = "cr-sev ai";
          aiEl.textContent = r.script ? (r.source === "llm" ? "AI沙箱JS" : "沙箱JS") : (r.source === "llm" ? "AI规则" : "自定义");
          top.appendChild(aiEl);
        }
        top.appendChild(nameEl);
        main.appendChild(top);
        var descEl = document.createElement("div");
        descEl.className = "cr-row-desc";
        descEl.textContent = r.desc + (r.naturalLanguage ? (" ｜ 原句：「" + r.naturalLanguage + "」") : "");
        main.appendChild(descEl);

        row.appendChild(cb);
        row.appendChild(main);
        if (r.source === "llm" || r.source === "custom") {
          var delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "ibtn";
          delBtn.textContent = "删";
          delBtn.addEventListener("click", function () {
            FrameModelCheck.unregisterCustomRule(r.code);
            saveCheckRuleConfigToStorage();
            runModelCheck({ silent: false });
            renderCheckRulesModal();
          });
          row.appendChild(delBtn);
        }
        listEl.appendChild(row);
      });
    }

    function buildCheckCtx() {
      var cfg = null;
      try { cfg = ensureOverallCfg(); } catch (eC) { cfg = _H.D.overallCfg || {}; }
      var wc = null, rc = null;
      try { wc = checkAutoWindAgainstOverall(cfg); } catch (eW) { wc = null; }
      try { rc = checkRsAgainstOverall(cfg); } catch (eR) { rc = null; }
      return {
        model: _H.model,
        memMat: _H.memMat,
        memSec: _H.memSec,
        memReleases: _H.memReleases,
        memEcc: _H.memEcc,
        memRebar: _H.memRebar,
        memDesignKind: _H.memDesignKind,
        areaMat: _H.areaMat,
        areaSec: _H.areaSec,
        loadCaseStore: _H.loadCaseStore,
        loadCombos: _H.loadCombos,
        overallCfg: cfg,
        ana: _H.ana,
        rsRes: _H.rsRes,
        autoLoads: _H.D.autoLoads ? Object.assign({}, _H.D.autoLoads) : { wind: false, spectrum: true },
        windCheck: wc,
        rsCheck: Object.assign(rc || {}, { enabled: !_H.D.autoLoads || !!_H.D.autoLoads.spectrum }),
        yjkProject: _H.yjkProject,
        yjkCompileMap: _H.yjkCompileMap,
        ruleConfig: ensureCheckRuleConfig(),
        D: _H.D
      };
    }

    function runModelCheck(opts) {
      opts = opts || {};
      if (!window.FrameModelCheck || !_H.model) { return null; }
      _H.lastCheckReport = FrameModelCheck.checkAll(buildCheckCtx());
      if (!opts.skipNoticeRefresh) {
        refreshModelNotices();
      }
      if (_H.D.menu === "check") {
        renderCheckPanel();
        updateCheckLegend();
        if (!opts.silent) { _H.draw(); }
      } else if (_H.D.menu === "result" || _H.D.menu === "design") {
        updateCheckGateBanner(_H.D.menu);
      }
      return _H.lastCheckReport;
    }

    function scheduleModelCheck() {
      if (checkDebounceTimer) { clearTimeout(checkDebounceTimer); }
      checkDebounceTimer = setTimeout(function () {
        checkDebounceTimer = null;
        runModelCheck({ silent: true });
      }, 320);
    }

    function setCheckSub(sub) {
      _H.D.checkSub = sub || "auto";
      var btns = qAll("#checkSubTabs button[data-csub]");
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle("active", btns[i].getAttribute("data-csub") === _H.D.checkSub);
      }
      ["auto", "model", "load"].forEach(function (k) {
        var h = $("host-chk-" + k);
        if (h) { h.classList.toggle("hidden", k !== _H.D.checkSub); }
      });
      if (_H.D.checkSub === "auto" && _H.D.checkViz !== "issues") { setCheckViz("issues", true); }
      else if (_H.D.checkSub === "model" && (_H.D.checkViz === "issues" || _H.D.checkViz === "load")) { setCheckViz("sec", true); }
      else if (_H.D.checkSub === "load" && _H.D.checkViz !== "load") { setCheckViz("load", true); }
      renderCheckPanel();
      updateCheckLegend();
      _H.draw();
    }

    function setCheckViz(mode, skipSubSync) {
      _H.D.checkViz = mode || "issues";
      var seg = qAll("#rib-chk-viz button[data-cviz]");
      for (var i = 0; i < seg.length; i++) {
        seg[i].classList.toggle("active", seg[i].getAttribute("data-cviz") === _H.D.checkViz);
      }
      var mp = qAll("#chkModelModePills button[data-cmode]");
      for (var j = 0; j < mp.length; j++) {
        mp[j].classList.toggle("active", mp[j].getAttribute("data-cmode") === _H.D.checkViz);
      }
      if (!skipSubSync) {
        if (_H.D.checkViz === "issues" && _H.D.checkSub !== "auto") {
          _H.D.checkSub = "auto";
          setCheckSub("auto");
          return;
        } else if ((_H.D.checkViz === "sec" || _H.D.checkViz === "mat" || _H.D.checkViz === "role" || _H.D.checkViz === "conn" || _H.D.checkViz === "l4diff") && _H.D.checkSub !== "model") {
          _H.D.checkSub = "model";
          setCheckSub("model");
          return;
        } else if (_H.D.checkViz === "load" && _H.D.checkSub !== "load") {
          _H.D.checkSub = "load";
          setCheckSub("load");
          return;
        }
      }
      if (_H.D.checkViz === "load" && !_H.D.showLoads) {
        _H.D.showLoads = true;
        if ($("showLoads")) { $("showLoads").checked = true; }
        _H.syncRibbonToggles();
      }
      checkModelGroupKey = null;
      if (_H.D.menu === "check") {
        renderCheckModelTab();
        updateCheckLegend();
        _H.draw();
      }
    }

    function resolveEffectiveCheckHighlight() {
      var hasExplicit = !!(_H.checkHighlight && (
        (_H.checkHighlight.nodeIds && _H.checkHighlight.nodeIds.length) ||
        (_H.checkHighlight.memberIds && _H.checkHighlight.memberIds.length) ||
        (_H.checkHighlight.areaIds && _H.checkHighlight.areaIds.length) ||
        (_H.checkHighlight.yjkTargets && _H.checkHighlight.yjkTargets.length)
      ));
      if (hasExplicit) { return _H.checkHighlight; }
      if (!_H.D.checkIsolate) { return null; }
      // 1) 若 3D/自由画布已选中构件/节点/面，聚焦优先作用于当前选中集合
      var sN = Object.keys(_H.selNodes || {}).filter(function (k) { return _H.selNodes[k]; }).map(Number);
      var sM = Object.keys(_H.selMembers || {}).filter(function (k) { return _H.selMembers[k]; }).map(Number);
      var sA = Object.keys(_H.selAreas || {}).filter(function (k) { return _H.selAreas[k]; }).map(Number);
      if (sN.length || sM.length || sA.length) {
        return { nodeIds: sN, memberIds: sM, areaIds: sA, label: "当前选中", severity: "info", yjkTargets: null, _auto: true };
      }
      // 1b) 若处于 YJK 标准层 2D 平面且选中了平面构件/节点，纳入聚焦
      if (_H.D.modelMode === "yjk" && window.FrameYJKUI && FrameYJKUI.getPlanSelectionHighlight) {
        var ySelHl = FrameYJKUI.getPlanSelectionHighlight();
        if (ySelHl) { return ySelHl; }
      }
      var viz = _H.D.checkViz || "issues";
      if (viz === "l4diff") { return null; }
      var nSet = {}, mSet = {}, aSet = {}, yTgts = [];
      if (_H.lastCheckReport && viz === "issues") {
        return { nodeIds: [], memberIds: [], areaIds: [], yjkTargets: null, label: "请点击左侧问题「定位」", severity: "info", _auto: true, _emptyFocus: true };
      }
      if (_H.lastCheckReport && viz === "conn") {
        var cn = (_H.lastCheckReport.modelStats && _H.lastCheckReport.modelStats.connections) || {};
        (cn.supportGroups || []).forEach(function (sg) { (sg.nodeIds || []).forEach(function (id) { nSet[id] = true; }); });
        (cn.cantileverNodeIds || []).forEach(function (id) { nSet[id] = true; });
        (cn.hingedMemberIds || []).forEach(function (id) { mSet[id] = true; });
        (cn.eccMemberIds || []).forEach(function (id) { mSet[id] = true; });
        var cN = Object.keys(nSet).map(Number), cM = Object.keys(mSet).map(Number);
        if (cN.length || cM.length) {
          return { nodeIds: cN, memberIds: cM, areaIds: [], label: "连接透视对象", severity: "info", yjkTargets: null, _auto: true };
        }
        return { nodeIds: [], memberIds: [], areaIds: [], yjkTargets: null, label: "当前无连接特征构件", severity: "info", _auto: true, _emptyFocus: true };
      }
      if (_H.lastCheckReport && viz === "load") {
        (_H.lastCheckReport.issues || []).forEach(function (it) {
          if (it.code !== "LOAD-03" && it.code !== "ABN-12") { return; }
          (it.areaIds || []).forEach(function (id) { aSet[id] = true; });
          if (Array.isArray(it.yjkTargets)) { yTgts = yTgts.concat(it.yjkTargets); }
        });
        var lA = Object.keys(aSet).map(Number);
        if (lA.length || yTgts.length) {
          return { nodeIds: [], memberIds: [], areaIds: lA, label: "漏输/缺荷载楼板", severity: "warning", yjkTargets: yTgts.length ? yTgts : null, _auto: true };
        }
      }
      // 截面 / 材料 / 角色 / 无缺载导荷：尚无目标时依然灰化全局并提示用户点选分类行或画布构件
      return { nodeIds: [], memberIds: [], areaIds: [], yjkTargets: null, label: "请点选左侧分类行或画布构件", severity: "info", _auto: true, _emptyFocus: true };
    }

    function focusCheckTargets(opts) {
      opts = opts || {};
      var nextLabel = opts.label || "";
      var nextIssueId = opts.issueId || null;
      var nextIssueCode = opts.issueCode || null;
      // 重复点击同一条目的「定位」时取消定位状态
      if (_H.checkHighlight && (
        (nextIssueId && _H.checkHighlight.issueId === nextIssueId) ||
        (!nextIssueId && nextLabel && !_H.checkHighlight.issueId && _H.checkHighlight.label === nextLabel)
      )) {
        clearCheckHighlight();
        return false;
      }
      var nids = opts.nodeIds || [], mids = opts.memberIds || [], aids = opts.areaIds || [];
      _H.checkHighlight = {
        issueId: nextIssueId,
        issueCode: nextIssueCode,
        nodeIds: nids.slice(),
        memberIds: mids.slice(),
        areaIds: aids.slice(),
        label: nextLabel,
        severity: opts.severity || "warning",
        yjkTargets: opts.yjkTargets || null
      };
      _H.selNodes = {}; _H.selMembers = {}; _H.selAreas = {}; _H.selCuts = {}; _H.selYjkSlab = null;
      nids.forEach(function (id) { _H.selNodes[id] = true; });
      mids.forEach(function (id) { _H.selMembers[id] = true; });
      aids.forEach(function (id) { _H.selAreas[id] = true; });
      if (_H.D.modelMode === "yjk" && window.FrameYJKUI && opts.yjkTargets && opts.yjkTargets.length && opts.yjkTargets[0].stdFloorId) {
        var tgtSfId = opts.yjkTargets[0].stdFloorId;
        var inPlan2dNow = !!(FrameYJKUI.isPlan2DActive && FrameYJKUI.isPlan2DActive());
        if (inPlan2dNow && FrameYJKUI.setViewTarget) {
          FrameYJKUI.setViewTarget("std", tgtSfId, { keepCam: true });
        } else if (typeof _H.yjkProject !== "undefined" && _H.yjkProject && Array.isArray(_H.yjkProject.storyAssembly)) {
          var tgtStId = opts.yjkTargets[0].storyId || null;
          var stMatch = tgtStId
            ? _H.yjkProject.storyAssembly.filter(function (s) { return s && s.id === tgtStId; })[0]
            : _H.yjkProject.storyAssembly.filter(function (s) { return s && s.stdFloorId === tgtSfId; })[0];
          if (stMatch) {
            var zTgt = isFinite(stMatch.topElev) ? stMatch.topElev : (Number(stMatch.baseElev || 0) + Number(stMatch.height || 3.6));
            _H.D.planeZ = Number(zTgt.toFixed(3));
            if ($("in-planeZ")) { $("in-planeZ").value = String(_H.D.planeZ); }
          }
        }
      }
      if (_H.D.menu === "check" && _H.D.checkSub === "auto" && typeof renderCheckAutoTab === "function") {
        renderCheckAutoTab();
      }
      _H.updatePopup();
      _H.draw();
      return true;
    }

    function clearCheckHighlight() {
      _H.checkHighlight = null;
      checkModelGroupKey = null;
      _H.selNodes = {}; _H.selMembers = {}; _H.selAreas = {};
      if (_H.D.menu === "check") {
        if (typeof renderCheckAutoTab === "function") { renderCheckAutoTab(); }
        renderCheckModelTab();
      }
      _H.draw();
    }

    function executeCheckFix(action, opts) {
      opts = opts || {};
      if (!action || !_H.model) { return { fixed: 0, desc: "" }; }
      var ctx = buildCheckCtx();
      var count = 0, desc = "";
      if (action === "merge_duplicate_nodes") {
        count = _H.mergeDuplicateNodes();
        desc = count > 0 ? ("合并重合节点 " + count + " 个") : "";
      } else if (action === "delete_zero_members" && window.FrameModelCheck) {
        count = FrameModelCheck.fixZeroLengthMembers(_H.model, ctx);
        desc = count > 0 ? ("清理零长/无效杆 " + count + " 根") : "";
      } else if (action === "dedupe_members" && window.FrameModelCheck) {
        count = FrameModelCheck.fixDuplicateMembers(_H.model, ctx);
        desc = count > 0 ? ("去除重复杆件 " + count + " 根") : "";
      } else if (action === "prune_orphan_nodes" && window.FrameModelCheck) {
        count = FrameModelCheck.fixOrphanNodes(_H.model, ctx);
        desc = count > 0 ? ("清理孤立节点 " + count + " 个") : "";
      } else if (action === "split_t_intersections" && window.FrameModelCheck) {
        count = FrameModelCheck.fixSplitTIntersections(_H.model, ctx, _H.splitTol());
        desc = count > 0 ? ("自动打断 T 形交点 " + count + " 处") : "";
      } else if (action === "enable_self_weight") {
        if (!_H.D.autoSelfWeight) {
          _H.D.autoSelfWeight = true;
      _H.D.autoSlabSelfWeight = true;
          if ($("chk-selfweight")) { $("chk-selfweight").checked = true; }
          count = 1;
          desc = "已开启构件自重";
        }
      } else if (action === "cleanup_orphan_l3_overrides") {
        if (_H.yjkProject && window.FrameYJK && FrameYJK.cleanupOrphanStoryOverrides) {
          count = FrameYJK.cleanupOrphanStoryOverrides(_H.yjkProject);
          if (count > 0) {
            _H.compileYJKProject({ rebuild: false });
            desc = "已清理 " + count + " 处失效 Layer 3 局部覆写";
          }
        }
      } else if (action === "reset_combos") {
        _H.combosCustom = false;
        _H.ensureCombosUpToDate(true);
        if (typeof refreshLoadCaseUI === "function") { refreshLoadCaseUI(); }
        count = 1;
        desc = "已按规范重置荷载组合";
      } else if (action === "recalc_wind") {
        var cfgW = ensureOverallCfg() || {};
        var wRes = applyGeneratedWindLoads(
          Number(cfgW.windW0 != null ? cfgW.windW0 : 0.40),
          String(cfgW.windRoughness || "B").toUpperCase(),
          Number(cfgW.windShapeCoef != null ? cfgW.windShapeCoef : 1.30)
        );
        if (wRes) { count = 1; desc = "已按总信息重算自动风荷载"; }
      } else if (action === "recalc_rs") {
        runResponseSpectrumAsync({ silent: !!opts.silent, keepView: true }).then(function () {
          runModelCheck({ silent: !!opts.silent });
        });
        return { fixed: 1, desc: "已触发反应谱重算", async: true };
      }
      if (count > 0 && !opts.deferRebuild) {
        _H.dirtyFlags.static = true;
        _H.rebuild({ sync: !!opts.sync });
        runModelCheck({ silent: !!opts.silent });
      }
      return { fixed: count, desc: desc };
    }

    function executeBatchSafeFix(opts) {
      opts = opts || {};
      var safeOrder = [
        "merge_duplicate_nodes",
        "delete_zero_members",
        "dedupe_members",
        "split_t_intersections",
        "prune_orphan_nodes",
        "cleanup_orphan_l3_overrides"
      ];
      var report0 = runModelCheck({ silent: true, skipNoticeRefresh: true });
      var activeFixes = {};
      (report0 && report0.issues || []).forEach(function (it) {
        if (it.fixAction) { activeFixes[it.fixAction] = true; }
      });
      if (activeFixes.enable_self_weight) { safeOrder.push("enable_self_weight"); }
      if (activeFixes.reset_combos) { safeOrder.push("reset_combos"); }

      var actions = [], totalFixed = 0;
      safeOrder.forEach(function (act) {
        if (!activeFixes[act]) { return; }
        var r = executeCheckFix(act, { deferRebuild: true, silent: true });
        if (r && r.fixed > 0) {
          totalFixed += r.fixed;
          if (r.desc) { actions.push(r.desc); }
        }
      });
      if (totalFixed > 0) {
        _H.dirtyFlags.static = true;
        _H.rebuild({ sync: !!opts.sync });
      }
      var afterReport = runModelCheck({ silent: !!opts.silent });
      return { totalFixed: totalFixed, actions: actions, report: afterReport };
    }

    function renderCheckAutoTab() {
      var rpt = _H.lastCheckReport;
      if (!rpt) { return; }
      if ($("chk-cnt-err")) { $("chk-cnt-err").textContent = String(rpt.counts.error || 0); }
      if ($("chk-cnt-warn")) { $("chk-cnt-warn").textContent = String(rpt.counts.warning || 0); }
      if ($("chk-cnt-info")) { $("chk-cnt-info").textContent = String(rpt.counts.info || 0); }
      if ($("chk-score-txt")) {
        $("chk-score-txt").textContent = (rpt.isPortal ? "门刚健康分：" : "健康分：") + rpt.score + " / 100";
      }
      if ($("chk-rules-cnt") && rpt.ruleSummary) {
        $("chk-rules-cnt").textContent = (rpt.isPortal ? "门刚规则 " : "规则 ") + rpt.ruleSummary.enabled + "/" + rpt.ruleSummary.total;
      }
      if ($("chk-time-txt")) { $("chk-time-txt").textContent = "耗时 " + rpt.elapsedMs + "ms"; }

      // 分类胶囊计数
      var pillBtns = qAll("#chkCatPills button[data-ccat]");
      var catNames = { all: "全部", abnormal: "超常规", geo: "几何", bc: "边界", prop: "属性", load: "荷载", code: "规范", custom: "自定义" };
      for (var i = 0; i < pillBtns.length; i++) {
        var c = pillBtns[i].getAttribute("data-ccat");
        var cnt = c === "all" ? rpt.counts.total : (rpt.byCategory[c] || 0);
        pillBtns[i].textContent = (catNames[c] || c) + (cnt > 0 ? (" " + cnt) : "");
        pillBtns[i].classList.toggle("active", c === _H.checkCatFilter);
      }

      // 批量修复按钮计数提示
      var fixableSafe = (rpt.issues || []).filter(function (it) {
        return it.fixAction && it.fixAction !== "recalc_wind" && it.fixAction !== "recalc_rs";
      }).length;
      if ($("rib-chk-fixall")) {
        $("rib-chk-fixall").textContent = fixableSafe > 0 ? ("修复 (" + fixableSafe + ")") : "修复";
      }

      var listEl = $("chk-issue-list");
      if (!listEl) { return; }
      listEl.innerHTML = "";
      var filtered = (rpt.issues || []).filter(function (it) {
        if (_H.checkCatFilter !== "all" && it.category !== _H.checkCatFilter) { return false; }
        if (_H.checkSevFilter !== "all" && it.severity !== _H.checkSevFilter) { return false; }
        if (_H.checkOnlyUnacked && isNoticeAcknowledged(it)) { return false; }
        return true;
      });
      if (!filtered.length) {
        var emp = document.createElement("div");
        emp.className = "chk-empty";
        emp.textContent = rpt.counts.error === 0 && rpt.counts.warning === 0
          ? "✓ 体检通过，模型与荷载无异常"
          : "当前筛选条件下无匹配条目";
        listEl.appendChild(emp);
        return;
      }

      var stageOrder = ["data", "param", "model"];
      var stageMetaMap = (window.FrameModelCheck && FrameModelCheck.STAGE_META) || {
        data: { name: "数据完整性" }, param: { name: "参数一致性" }, model: { name: "模型合理性" }
      };
      var groupedStages = { data: [], param: [], model: [] };
      filtered.forEach(function (it) {
        var sg = it.stage || "model";
        if (!groupedStages[sg]) { groupedStages[sg] = []; }
        groupedStages[sg].push(it);
      });
      var renderList = [];
      stageOrder.forEach(function (sg) {
        if (groupedStages[sg] && groupedStages[sg].length) {
          renderList.push({ _stageHeader: true, stage: sg, name: (stageMetaMap[sg] && stageMetaMap[sg].name) || sg, count: groupedStages[sg].length });
          groupedStages[sg].forEach(function (it) { renderList.push(it); });
        }
      });
      renderList.forEach(function (it) {
        if (it._stageHeader) {
          var hdr = document.createElement("div");
          hdr.className = "chk-stage-hdr";
          hdr.setAttribute("data-stage", it.stage);
          hdr.innerHTML = "<span>" + it.name + "</span><span>" + it.count + " 项</span>";
          listEl.appendChild(hdr);
          return;
        }
        var acked = isNoticeAcknowledged(it);
        var card = document.createElement("div");
        card.className = "chk-card " + (it.severity === "error" ? "err" : (it.severity === "warning" ? "warn" : "info")) + (acked ? " acked" : "");
        var top = document.createElement("div");
        top.className = "chk-card-top";
        var codeEl = document.createElement("span");
        codeEl.className = "chk-code";
        codeEl.textContent = it.code;
        var ttlEl = document.createElement("span");
        ttlEl.className = "chk-ttl";
        ttlEl.textContent = (acked ? "✓ " : "") + it.title;
        top.appendChild(codeEl);
        top.appendChild(ttlEl);
        card.appendChild(top);

        var descEl = document.createElement("div");
        descEl.className = "chk-desc";
        descEl.textContent = it.summary;
        card.appendChild(descEl);

        if (Array.isArray(it.lines) && it.lines.length) {
          var sl = document.createElement("div");
          sl.className = "chk-sublines";
          it.lines.slice(0, 5).forEach(function (ln) {
            var row = document.createElement("div");
            row.textContent = "• " + ln;
            sl.appendChild(row);
          });
          card.appendChild(sl);
        }

        var acts = document.createElement("div");
        acts.className = "chk-acts";
        var hasTgt = (it.nodeIds && it.nodeIds.length) || (it.memberIds && it.memberIds.length) || (it.areaIds && it.areaIds.length) || (it.yjkTargets && it.yjkTargets.length);
        if (hasTgt) {
          var itLbl = it.code + " " + it.title;
          var isLocated = !!(_H.checkHighlight && (
            (_H.checkHighlight.issueId && it.id && _H.checkHighlight.issueId === it.id) ||
            (!_H.checkHighlight.issueId && _H.checkHighlight.label === itLbl)
          ));
          var btnLoc = document.createElement("button");
          btnLoc.type = "button";
          btnLoc.className = "ibtn " + (isLocated ? "solid" : "pri");
          btnLoc.textContent = isLocated ? "✓ 已定位" : "🎯 定位";
          btnLoc.title = isLocated ? "再次点击取消当前定位标识" : "仅在画布上高亮定位此问题（点击其他问题自动切换）";
          btnLoc.addEventListener("click", function () {
            focusCheckTargets({
              issueId: it.id || null,
              issueCode: it.code || null,
              nodeIds: it.nodeIds, memberIds: it.memberIds, areaIds: it.areaIds,
              yjkTargets: it.yjkTargets, label: itLbl, severity: it.severity
            });
          });
          acts.appendChild(btnLoc);
        }
        if (it.fixAction) {
          var btnFix = document.createElement("button");
          btnFix.type = "button";
          btnFix.className = "ibtn";
          btnFix.textContent = "🔧 " + (it.fixLabel || "一键修复");
          btnFix.addEventListener("click", function () { executeCheckFix(it.fixAction); });
          acts.appendChild(btnFix);
        }
        if (it.severity === "warning") {
          var btnAck = document.createElement("button");
          btnAck.type = "button";
          btnAck.className = "ibtn ghost";
          btnAck.textContent = acked ? "取消知晓" : "✓ 已知晓";
          btnAck.addEventListener("click", function () {
            setNoticeAcknowledged(it.id, it.fingerprint, !acked);
            renderCheckAutoTab();
          });
          acts.appendChild(btnAck);
        }
        if (acts.children.length) { card.appendChild(acts); }
        listEl.appendChild(card);
      });
    }

    function renderCheckModelTab() {
      var rpt = _H.lastCheckReport;
      if (!rpt || !rpt.modelStats) { return; }
      var ms = rpt.modelStats;
      var mode = (_H.D.checkViz === "mat" || _H.D.checkViz === "role" || _H.D.checkViz === "conn" || _H.D.checkViz === "l4diff") ? _H.D.checkViz : "sec";
      var mp = qAll("#chkModelModePills button[data-cmode]");
      for (var i = 0; i < mp.length; i++) {
        mp[i].classList.toggle("active", mp[i].getAttribute("data-cmode") === mode);
      }

      var wrap = $("chk-model-table-wrap");
      if (wrap) {
        wrap.innerHTML = "";
        var list = mode === "mat" ? ms.materials : (mode === "role" ? ms.roles : ms.sections);
        if (mode === "l4diff") {
          var aud = rpt.l4Audit;
          var note4 = document.createElement("div");
          note4.className = "pp-sel";
          note4.style.marginTop = "0";
          if (!aud || _H.D.modelMode !== "yjk") {
            note4.textContent = (rpt && rpt.isPortal)
              ? "四层差异透视仅适用于 YJK 多高层建模模式；门式刚架请使用「按截面 / 按材料 / 按角色 / 连接透视」。"
              : "四层差异透视仅适用于 YJK 四层建模模式（注：第四层实为处理流程）。";
            wrap.appendChild(note4);
          } else {
            note4.innerHTML = "未改动标准层主体已半透明灰显：<b>青蓝</b>=L2 空间(" + (aud.spaceMemberCount + aud.spaceAreaCount) + ") · <b>琥珀</b>=L3 建模覆写(" + aud.modelCount + ") · <b>红虚线</b>=本层排除(" + aud.excludedCount + ") · <b>紫菱</b>=L4 打断(" + aud.splitNodeCount + ")";
            wrap.appendChild(note4);
            if (aud.items && aud.items.length) {
              var tbl4 = document.createElement("table");
              tbl4.className = "chk-tbl";
              tbl4.style.marginTop = "5px";
              tbl4.innerHTML = '<thead><tr><th>楼层·构件</th><th>类别</th><th>原值 → 现值</th></tr></thead>';
              var tb4 = document.createElement("tbody");
              aud.items.forEach(function (it) {
                var tr4 = document.createElement("tr");
                tr4.className = "clickable";
                var swCol = it.kind === "exclusion" ? "#ef4444" : (it.scope === "load" ? "#10b981" : "#f59e0b");
                tr4.innerHTML = '<td><span class="chk-swatch" style="background:' + swCol + '"></span>' + it.storyName + '·' + it.itemId + '</td><td>' + it.label + '</td><td>' + (it.diffText || "—") + '</td>';
                tr4.addEventListener("click", function () {
                  var mk = (it.kind === "member" || it.kind === "memberLoad") ? "member"
                    : ((it.kind === "slab" || it.kind === "slabLoad") ? "slab"
                    : ((it.kind === "wall" || it.kind === "wallLoad") ? "wall" : null));
                  if (mk && _H.yjkCompileMap) {
                    var mIds = [], aIds = [];
                    if (mk === "member" && _H.yjkCompileMap.members) {
                      Object.keys(_H.yjkCompileMap.members).forEach(function (mid) {
                        var ci = _H.yjkCompileMap.members[mid];
                        if (ci && ci.storyId === it.storyId && ci.itemId === it.itemId) { mIds.push(+mid); }
                      });
                    } else if ((mk === "wall" || mk === "slab") && _H.yjkCompileMap.areas) {
                      Object.keys(_H.yjkCompileMap.areas).forEach(function (aid) {
                        var ci = _H.yjkCompileMap.areas[aid];
                        if (ci && ci.storyId === it.storyId && ci.itemId === it.itemId) { aIds.push(+aid); }
                      });
                    }
                    if (mIds.length || aIds.length) {
                      focusCheckTargets({ memberIds: mIds, areaIds: aIds, label: it.storyName + "·" + it.itemId + " " + it.label, severity: "warning" });
                    }
                  }
                });
                tb4.appendChild(tr4);
              });
              tbl4.appendChild(tb4);
              wrap.appendChild(tbl4);
            } else {
              var emp4 = document.createElement("div");
              emp4.className = "pp-sel";
              emp4.textContent = "当前模型无 Layer 3 单层局部覆写或排除项。";
              wrap.appendChild(emp4);
            }
          }
        } else if (mode === "conn") {
          var note = document.createElement("div");
          note.className = "pp-sel";
          note.style.marginTop = "0";
          note.textContent = "连接透视已开启：画布高亮支座标高圈、杆端铰接释放 (○)、刚性偏心矢量与悬挑端。点击下方清单可单独高亮。";
          wrap.appendChild(note);
        } else if (list && list.length) {
          var tbl = document.createElement("table");
          tbl.className = "chk-tbl";
          tbl.innerHTML = '<thead><tr><th>分类（点选高亮）</th><th class="r">数量</th><th class="r">总长/面</th></tr></thead>';
          var tb = document.createElement("tbody");
          list.forEach(function (g) {
            var tr = document.createElement("tr");
            tr.className = "clickable" + (checkModelGroupKey === g.key ? " sel-row" : "");
            var metric = g.totalLen > 0 ? (g.totalLen + "m") : (g.totalArea > 0 ? (g.totalArea + "m²") : "—");
            tr.innerHTML = '<td><span class="chk-swatch" style="background:' + g.color + '"></span>' + g.label + '</td><td class="r">' + g.count + '</td><td class="r">' + metric + '</td>';
            tr.addEventListener("click", function () {
              if (checkModelGroupKey === g.key) {
                clearCheckHighlight();
              } else {
                checkModelGroupKey = g.key;
                focusCheckTargets({ memberIds: g.memberIds, areaIds: g.areaIds, label: g.label, severity: "info" });
                renderCheckModelTab();
              }
            });
            tb.appendChild(tr);
          });
          tbl.appendChild(tb);
          wrap.appendChild(tbl);
        } else {
          wrap.innerHTML = '<div class="pp-sel" style="margin-top:0">当前模型无构件</div>';
        }
      }

      var cWrap = $("chk-conn-table-wrap");
      if (cWrap) {
        cWrap.innerHTML = "";
        var cn = ms.connections;
        var cTbl = document.createElement("table");
        cTbl.className = "chk-tbl";
        var cTb = document.createElement("tbody");
        function addConnRow(label, val, onClick, swatch) {
          var tr = document.createElement("tr");
          if (onClick) { tr.className = "clickable"; tr.addEventListener("click", onClick); }
          tr.innerHTML = "<td>" + (swatch ? '<span class="chk-swatch" style="background:' + swatch + '"></span>' : "") + label + '</td><td class="r">' + val + "</td>";
          cTb.appendChild(tr);
        }
        (cn.supportGroups || []).forEach(function (sg) {
          addConnRow("支座 Z=" + sg.z.toFixed(2) + "m", sg.count + " 点", function () {
            focusCheckTargets({ nodeIds: sg.nodeIds, label: "支座 Z=" + sg.z.toFixed(2) + "m", severity: "info" });
          }, sg.color);
        });
        if (!cn.supportGroups || !cn.supportGroups.length) {
          addConnRow("支座节点", "0 点（缺失！）", null, "#ef4444");
        }
        addConnRow("杆端铰接释放", cn.hingedMemberIds.length + " 根", cn.hingedMemberIds.length ? function () {
          focusCheckTargets({ memberIds: cn.hingedMemberIds, label: "杆端铰接释放构件", severity: "warning" });
        } : null, "#f59e0b");
        addConnRow("刚性偏心杆件", cn.eccMemberIds.length + " 根", cn.eccMemberIds.length ? function () {
          focusCheckTargets({ memberIds: cn.eccMemberIds, label: "刚性偏心杆件", severity: "info" });
        } : null, "#a78bfa");
        addConnRow("悬挑/自由端节点", cn.cantileverNodeIds.length + " 点", cn.cantileverNodeIds.length ? function () {
          focusCheckTargets({ nodeIds: cn.cantileverNodeIds, label: "悬挑/自由端节点", severity: "info" });
        } : null, "#38bdf8");
        if (cn.spaceAnchorCount > 0) {
          addConnRow("YJK 空间层锚定", cn.spaceAnchorCount + " 处", null, "#34d399");
        }
        cTbl.appendChild(cTb);
        cWrap.appendChild(cTbl);
      }

      updateCheckProbe();
    }

    function updateCheckProbe() {
      var box = $("chk-probe-card");
      if (!box || !window.FrameModelCheck || !_H.model) { return; }
      var nIds = Object.keys(_H.selNodes || {}).map(Number);
      var mIds = Object.keys(_H.selMembers || {}).map(Number);
      var aIds = Object.keys(_H.selAreas || {}).map(Number);
      var kind = null, id = null;
      if (mIds.length) { kind = "member"; id = mIds[0]; }
      else if (aIds.length) { kind = "area"; id = aIds[0]; }
      else if (nIds.length) { kind = "node"; id = nIds[0]; }
      if (!kind) {
        box.innerHTML = '<div class="pp-sel" style="margin-top:0">在画布点选任意节点、杆件或面单元，查看其几何、属性、连接、荷载及命中问题。</div>';
        return;
      }
      var info = FrameModelCheck.inspectEntity(kind, id, buildCheckCtx(), _H.lastCheckReport);
      if (!info) { return; }
      var lines = [];
      if (kind === "member") {
        lines.push("<b>" + info.title + "</b>（节点 #" + info.nodeA + " → #" + info.nodeB + "）");
        lines.push("长度 " + info.length + "m · 截面 " + info.section + " · 材料 " + info.material);
        if (info.portalExtras) {
          var pe = info.portalExtras;
          if (pe.isTapered) { lines.push("变截面：起端 h=" + pe.hStartMm + "mm → 末端 h=" + pe.hEndMm + "mm"); }
          if (pe.webSlend != null) { lines.push("腹板 hw/tw = " + pe.webSlend + "（限值 " + pe.webLimNoStiff + " / " + pe.webLimMax + "）"); }
          if (pe.flgSlend != null) { lines.push("翼缘 b1/tf = " + pe.flgSlend + "（限值 " + pe.flgLim + "）"); }
          if (pe.l1Top || pe.l1Bot) { lines.push("面外侧撑：l1Top=" + (pe.l1Top || "默认") + "m · l1Bot=" + (pe.l1Bot || "默认") + "m"); }
        } else {
          if (info.hOverL) { lines.push("梁高跨比 h/L = " + info.hOverL); }
          if (info.slenderness) { lines.push("柱高厚比 L/b = " + info.slenderness); }
        }
        lines.push("端连接：" + info.releases + (info.hasEcc ? " · 含刚性偏心" : ""));
        lines.push("相连杆件：" + (info.connectedMemberIds.length ? ("#" + info.connectedMemberIds.slice(0, 6).join(", #")) : "无"));
        var lcKeys = Object.keys(info.loadsByCase || {});
        lines.push("所受工况荷载：" + (lcKeys.length ? lcKeys.map(function (k) { return k + "(" + info.loadsByCase[k].length + "项)"; }).join(" / ") : "无手动/导荷"));
      } else if (kind === "node") {
        lines.push("<b>" + info.title + "</b> · (" + info.coord.join(", ") + ") m");
        lines.push("边界约束：" + info.bcText);
        lines.push("相连构件：" + info.connectedMemberIds.length + " 根杆 / " + info.connectedAreaIds.length + " 个面");
      } else if (kind === "area") {
        lines.push("<b>" + info.title + "</b> · 面积 " + info.area + " m²");
        lines.push("厚度 " + info.thicknessMm + "mm · 材料 " + info.material + " · 长宽比 " + info.aspect);
        lines.push("角点：#" + info.nodeIds.join(", #"));
      }
      if (info.issues && info.issues.length) {
        lines.push('<span style="color:#f87171;font-weight:600">命中检测：' + info.issues.map(function (x) { return x.code; }).join(", ") + "</span>");
      } else {
        lines.push('<span style="color:#22c55e">✓ 该构件未命中异常</span>');
      }
      box.innerHTML = '<div class="pp-sel" style="margin-top:0;line-height:1.6">' + lines.join("<br/>") + "</div>";
    }

    function renderCheckLoadTab() {
      var rpt = _H.lastCheckReport;
      if (!rpt || !rpt.loadStats) { return; }
      var ls = rpt.loadStats;
      var isPortal = !!(rpt.isPortal || ls.isPortal);
      var storySecTtl = document.querySelector("#host-chk-load .prop-sec:nth-of-type(2) .sec-ttl");
      if (storySecTtl) {
        storySecTtl.textContent = isPortal ? "门式刚架几何与屋面等效荷载" : "楼层荷载与单位面积质量";
      }
      var balSecTtl = document.querySelector("#host-chk-load .prop-sec:nth-of-type(3) .sec-ttl");
      if (balSecTtl) {
        balSecTtl.textContent = isPortal ? "静力平衡核验（GB 51022）" : "导荷守恒 & 静力平衡核验";
      }
      ["chk-src-slab", "chk-show-trib"].forEach(function (cid) {
        var el = $(cid);
        if (el && el.parentElement) { el.parentElement.style.display = isPortal ? "none" : ""; }
      });
      var csWrap = $("chk-case-summary");
      if (csWrap) {
        if (isPortal && ls.portalLoadSummary && Array.isArray(ls.portalLoadSummary.cases)) {
          var pRows = ls.portalLoadSummary.cases.map(function (cs) {
            var hasVal = cs.items > 0 || Math.abs(cs.fx) > 1e-3 || Math.abs(cs.fy) > 1e-3 || Math.abs(cs.fz) > 1e-3;
            var valStr = (cs.caseId === "D" || cs.caseId === "L" || /^S\d$/.test(cs.caseId))
              ? ("Fz=" + cs.fz + " kN")
              : ("Fx=" + cs.fx + (cs.upliftFz > 0 ? (" / ↑" + cs.upliftFz) : ""));
            return "<tr><td><b>" + cs.caseId + "</b></td><td class=\"r\">" + (hasVal ? valStr : "—") + "</td><td class=\"r\">" + cs.items + "项</td></tr>";
          }).join("");
          csWrap.innerHTML = '<table class="chk-tbl"><thead><tr><th>门刚工况</th><th class="r">合力 (kN)</th><th class="r">条目</th></tr></thead><tbody>' + pRows + "</tbody></table>";
        } else {
          var rows = ["D", "L", "Wx", "Wy", "Ex", "Ey"].map(function (cid) {
            var cs = ls.caseSummary[cid];
            if (!cs) { return ""; }
            var hasVal = cs.items > 0 || Math.abs(cs.fz) > 1e-3 || Math.abs(cs.fx) > 1e-3 || Math.abs(cs.fy) > 1e-3;
            var valStr = (cid === "D" || cid === "L")
              ? (Math.round(-cs.fz * 10) / 10 + " kN")
              : ("Fx=" + Math.round(cs.fx * 10) / 10 + " Fy=" + Math.round(cs.fy * 10) / 10);
            return "<tr><td><b>" + cid + "</b></td><td class=\"r\">" + (hasVal ? valStr : "—") + "</td><td class=\"r\">" + cs.items + "项</td></tr>";
          }).join("");
          csWrap.innerHTML = '<table class="chk-tbl"><thead><tr><th>工况</th><th class="r">合力</th><th class="r">条目</th></tr></thead><tbody>' + rows + "</tbody></table>";
        }
      }

      var stWrap = $("chk-story-table-wrap");
      if (stWrap) {
        stWrap.innerHTML = "";
        if (isPortal && ls.portalLoadSummary) {
          var pls = ls.portalLoadSummary;
          var roofTxt = pls.roofType === "single" ? "单坡屋面" : (pls.roofType === "flat" ? "平坡" : "双坡屋面");
          var pTbl = document.createElement("table");
          pTbl.className = "chk-tbl";
          pTbl.innerHTML = '<tbody>' +
            '<tr><td>屋面形式 / 跨数</td><td class="r">' + roofTxt + ' · ' + (pls.spans || []).length + ' 跨</td></tr>' +
            '<tr><td>跨度序列 (m)</td><td class="r">' + ((pls.spans || []).join(" + ") || "—") + '</td></tr>' +
            '<tr><td>檐高 / 脊高 / 坡度</td><td class="r">' + pls.eaveH + 'm / ' + pls.ridgeH + 'm / ' + pls.slopeDeg + '°</td></tr>' +
            '<tr><td>柱脚（刚 / 铰 / 摇摆）</td><td class="r">' + pls.fixedBaseCount + ' / ' + pls.pinnedBaseCount + ' / ' + pls.rockerCount + '</td></tr>' +
            '<tr><td>屋面等效面载 D / L / S1</td><td class="r">' + pls.roofEquivD + ' / ' + pls.roofEquivL + ' / ' + pls.roofEquivS1 + ' kN/m²</td></tr>' +
            '<tr><td>估算主钢架用钢量</td><td class="r">' + pls.steelKg + ' kg（' + pls.steelPerM2 + ' kg/m²' + (pls.isRefSpacing ? "·按6m" : "") + '）</td></tr>' +
          '</tbody>';
          stWrap.appendChild(pTbl);
        } else if (ls.stories && ls.stories.length) {
          var tbl = document.createElement("table");
          tbl.className = "chk-tbl";
          tbl.innerHTML = '<thead><tr><th>楼层</th><th class="r">恒载D</th><th class="r">活载L</th><th class="r">kN/m²</th></tr></thead>';
          var tb = document.createElement("tbody");
          ls.stories.slice().reverse().forEach(function (st) {
            var tr = document.createElement("tr");
            tr.className = "clickable";
            tr.title = "点击高亮该层（面积 " + st.areaM2 + "m² · 重力代表值 GE=" + st.geTotal + "kN · 风 Vx=" + st.windFx + "kN）";
            tr.innerHTML = "<td>" + st.name + '</td><td class="r">' + st.deadTotal + '</td><td class="r">' + st.liveTotal +
              '</td><td class="r">' + (st.unitTotal != null ? st.unitTotal : "—") + "</td>";
            tr.addEventListener("click", function () {
              focusCheckTargets({
                nodeIds: st.nodeIds, memberIds: st.memberIds, areaIds: st.areaIds,
                yjkTargets: st.stdFloorId ? [{ stdFloorId: st.stdFloorId }] : null,
                label: st.name + " 荷载核查", severity: "info"
              });
            });
            tb.appendChild(tr);
          });
          tbl.appendChild(tb);
          stWrap.appendChild(tbl);
        } else {
          stWrap.innerHTML = '<div class="pp-sel" style="margin-top:0">暂无楼层荷载数据</div>';
        }
      }

      var balWrap = $("chk-balance-card");
      if (balWrap) {
        var bal = ls.balance || {};
        var stc = ls.slabTransferCheck || {};
        var h = '<table class="chk-tbl"><tbody>';
        if (stc.hasSlabs) {
          h += '<tr><td>楼板总荷载(D+L)</td><td class="r">' + (Math.round((stc.totalSlabDead + stc.totalSlabLive) * 100) / 100) + ' kN</td></tr>';
          h += '<tr><td>导出至梁(D+L)</td><td class="r">' + (Math.round((stc.totalBeamDead + stc.totalBeamLive) * 100) / 100) + ' kN</td></tr>';
          h += '<tr><td>导荷折损率</td><td class="r ' + (stc.lossPct > 5 ? "chk-bal-err" : "chk-bal-ok") + '">' + stc.lossPct + '%</td></tr>';
        }
        if (bal.available) {
          h += '<tr><td>外载竖向 ΣFz</td><td class="r">' + bal.sumFz + ' kN</td></tr>';
          h += '<tr><td>基底反力 ΣRz</td><td class="r">' + bal.rz + ' kN</td></tr>';
          h += '<tr><td>水平合力 ΣFx/Rx</td><td class="r">' + bal.sumFx + ' / ' + bal.rx + '</td></tr>';
          h += '<tr><td>静力平衡误差</td><td class="r ' + (bal.ok ? "chk-bal-ok" : "chk-bal-err") + '">' + bal.errPct + '% ' + (bal.ok ? "✓" : "⚠") + '</td></tr>';
        } else {
          h += '<tr><td colspan="2" style="color:var(--tx-2)">尚未执行静力求解或无外载，求解后自动校验外载与反力平衡。</td></tr>';
        }
        h += "</tbody></table>";
        balWrap.innerHTML = h;
      }
    }

    function renderCheckPanel() {
      if (!_H.lastCheckReport && window.FrameModelCheck && _H.model) {
        _H.lastCheckReport = FrameModelCheck.checkAll(buildCheckCtx());
      }
      if (!_H.lastCheckReport) { return; }
      renderCheckAutoTab();
      renderCheckModelTab();
      renderCheckLoadTab();
    }

    /* ---- 底部状态栏持续显色模式（SAP2000 风格：默认 / 按类型 / 按截面 / 按材料） ---- */
    // (shared state moved to index.html: _pColorStatsFrameCache)
    function normalizeColorMode(m) {
      return (m === "sec" || m === "mat" || m === "role" || m === "special") ? m : "default";
    }
    function getEffectiveColorMode() {
      if (_H.D.menu === "check" && (_H.D.checkViz === "sec" || _H.D.checkViz === "mat" || _H.D.checkViz === "role")) {
        return _H.D.checkViz;
      }
      var cm = normalizeColorMode(_H.D.colorMode);
      return cm === "default" ? null : cm;
    }
    function buildFallbackModelStats() {
      var PAL = ["#38bdf8", "#f59e0b", "#34d399", "#a78bfa", "#fb7185", "#2dd4bf", "#facc15", "#60a5fa", "#f472b6", "#4ade80"];
      var RM = {
        col:   { label: "框架柱", color: "#f59e0b" },
        beam:  { label: "框架梁", color: "#38bdf8" },
        brace: { label: "斜撑/支撑", color: "#a78bfa" },
        wall:  { label: "剪力墙/壳", color: "#34d399" },
        slab:  { label: "楼板/水平壳", color: "#2dd4bf" },
        plane: { label: "平面单元", color: "#fb7185" }
      };
      var MC_MAP = {
        C20: "#2dd4bf", C25: "#22d3ee", C30: "#38bdf8", C35: "#60a5fa", C40: "#818cf8", C45: "#6366f1", C50: "#3b82f6", C55: "#0284c7", C60: "#0ea5e9",
        Q235: "#f59e0b", Q345: "#fb923c", Q355: "#f97316", Q390: "#fb7185", Q420: "#ef4444", Q460: "#e879f9", AL6061: "#34d399"
      };
      function fbMatCol(lbl) {
        var s = String(lbl || "").trim().toUpperCase();
        if (MC_MAP[s]) { return MC_MAP[s]; }
        var ms = s.match(/Q(\d{3})/); if (ms) { return MC_MAP["Q" + ms[1]] || "#f59e0b"; }
        var mc = s.match(/(?:^|[^A-Z0-9])C(\d{2})(?:$|[^0-9])/); if (mc) { return MC_MAP["C" + mc[1]] || "#38bdf8"; }
        if (/钢|STEEL/.test(s)) { return "#f59e0b"; }
        if (/铝|AL\d|6061/.test(s)) { return "#34d399"; }
        if (/混凝土|CONC/.test(s)) { return "#38bdf8"; }
        return null;
      }
      var secMap = {}, matMap = {}, roleMap = {};
      var mSec = {}, mMat = {}, mRole = {}, aSec = {}, aMat = {}, aRole = {};
      function ensureG(map, key, label, fc) {
        if (!map[key]) {
          var idx = Object.keys(map).length;
          map[key] = { key: key, label: label, color: fc || PAL[idx % PAL.length], count: 0 };
        }
        return map[key];
      }
      ((_H.model && _H.model.members) || []).forEach(function (m) {
        var A = _H.nodeById(m.a), B = _H.nodeById(m.b);
        var dz = (A && B) ? Math.abs(_H.nz(B) - _H.nz(A)) : 0;
        var dxy = (A && B) ? Math.hypot(B.x - A.x, (B.y || 0) - (A.y || 0)) : 1;
        var role = (_H.memDesignKind && _H.memDesignKind[m.id] && _H.memDesignKind[m.id] !== "auto") ? _H.memDesignKind[m.id]
          : (dz > 1e-6 && dxy / Math.max(dz, 1e-9) < 0.45 ? "col" : (dz > 1e-6 && dxy > 1e-6 && Math.atan2(dz, dxy) > 0.42 && Math.atan2(dz, dxy) < 1.15 ? "brace" : "beam"));
        var rm = RM[role] || RM.beam;
        var sec = (_H.memSec && _H.memSec[m.id]) || { type: "rect", b: 0.3, h: 0.5 };
        var sl = typeof _H.secShort === "function" ? _H.secShort(sec) : ((Math.round((sec.b || 0.3) * 1000)) + "×" + (Math.round((sec.h || 0.5) * 1000)));
        var sg = ensureG(secMap, role + ":" + sl, (role === "col" ? "柱 " : (role === "brace" ? "撑 " : "梁 ")) + sl);
        sg.count++; mSec[m.id] = sg.color;
        var mat = (_H.memMat && _H.memMat[m.id]) || { label: "C30" };
        var mk = String(mat.label || "C30");
        var mg = ensureG(matMap, mk, mk, fbMatCol(mk));
        mg.count++; mMat[m.id] = mg.color;
        var rg = ensureG(roleMap, role, rm.label, rm.color);
        rg.count++; mRole[m.id] = rg.color;
      });
      ((_H.model && _H.model.areas) || []).forEach(function (a) {
        var role = a.etype === "slab" ? "slab" : (a.etype === "shell" ? "wall" : "plane");
        var rm = RM[role] || RM.wall;
        var as = (_H.areaSec && _H.areaSec[a.id]) || { t: 0.2 };
        var tMm = Math.round((as.t || 0.2) * 1000);
        var sg = ensureG(secMap, role + ":t" + tMm, (role === "slab" ? "板 t=" : (role === "wall" ? "墙 t=" : "面 t=")) + tMm);
        sg.count++; aSec[a.id] = sg.color;
        var am = (_H.areaMat && _H.areaMat[a.id]) || { label: "C30" };
        var mk = String(am.label || "C30");
        var mg = ensureG(matMap, mk, mk, fbMatCol(mk));
        mg.count++; aMat[a.id] = mg.color;
        var rg = ensureG(roleMap, role, rm.label, rm.color);
        rg.count++; aRole[a.id] = rg.color;
      });
      function toL(mp) { return Object.keys(mp).map(function (k) { return mp[k]; }).sort(function (a, b) { return b.count - a.count; }); }
      return {
        sections: toL(secMap), materials: toL(matMap), roles: toL(roleMap),
        colors: { sec: { member: mSec, area: aSec }, mat: { member: mMat, area: aMat }, role: { member: mRole, area: aRole } }
      };
    }
    function getPersistentColorStats() {
      if (_H._pColorStatsFrameCache) { return _H._pColorStatsFrameCache; }
      if (!_H.model) { return null; }
      var st = (window.FrameModelCheck && typeof FrameModelCheck.buildModelStats === "function")
        ? FrameModelCheck.buildModelStats(buildCheckCtx())
        : buildFallbackModelStats();
      _H._pColorStatsFrameCache = st;
      return st;
    }
    function syncColorModeUI() {
      var cm = normalizeColorMode(_H.D.colorMode);
      _H.D.colorMode = cm;
      var btn = $("sb-colormode-btn");
      var lbl = $("sb-colormode-lbl");
      var modeMap = {
        default: _H._t("sb.colorDefault") !== "sb.colorDefault" ? _H._t("sb.colorDefault") : "默认(云图)",
        role: _H._t("sb.colorRole") !== "sb.colorRole" ? _H._t("sb.colorRole") : "按类型",
        sec: _H._t("sb.colorSec") !== "sb.colorSec" ? _H._t("sb.colorSec") : "按截面",
        mat: _H._t("sb.colorMat") !== "sb.colorMat" ? _H._t("sb.colorMat") : "按材料",
        special: "特殊构件"
      };
      var pref = _H._t("sb.color") !== "sb.color" ? _H._t("sb.color") : "显色";
      if (lbl) { lbl.textContent = pref + ": " + (modeMap[cm] || "默认(云图)"); }
      if (btn) { btn.classList.toggle("active", cm !== "default"); }
      var pop = $("colorModePopover");
      if (pop) {
        var ndChk = $("cmShowNodesChk");
        if (ndChk) { ndChk.checked = (_H.D.showNodes !== false); }
        var axChk = $("cmShowAxesChk");
        if (axChk) { axChk.checked = (_H.D.showAxes !== false); }
        var dmChk = $("cmShowDimsChk");
        if (dmChk && window.FrameYJKUI && FrameYJKUI.getShowDims) { dmChk.checked = (FrameYJKUI.getShowDims() !== false); }
        var bdChk = $("cmShowBeamDoubleChk");
        if (bdChk && window.FrameYJKUI && FrameYJKUI.getShowBeamDouble) { bdChk.checked = !!FrameYJKUI.getShowBeamDouble(); }
        var onionVal = (window.FrameYJKUI && FrameYJKUI.getOnionSkin) ? (FrameYJKUI.getOnionSkin() || "off") : "off";
        var onionBtns = pop.querySelectorAll("button[data-onion]");
        for (var oi = 0; oi < onionBtns.length; oi++) {
          onionBtns[oi].classList.toggle("active", onionBtns[oi].getAttribute("data-onion") === onionVal);
        }
        var items = pop.querySelectorAll("button[data-colormode]");
        for (var i = 0; i < items.length; i++) {
          var on = items[i].getAttribute("data-colormode") === cm;
          items[i].classList.toggle("active", on);
          items[i].setAttribute("aria-checked", on ? "true" : "false");
        }
      }
    }
    function setColorMode(mode) {
      var cm = normalizeColorMode(mode);
      _H.D.colorMode = cm;
      _H._pColorStatsFrameCache = null;
      if (_H.D.menu === "check") {
        if (cm === "sec" || cm === "mat" || cm === "role") {
          setCheckViz(cm, true);
        } else if (_H.D.checkViz === "sec" || _H.D.checkViz === "mat" || _H.D.checkViz === "role") {
          setCheckViz("issues", true);
        }
      }
      syncColorModeUI();
      updateCheckLegend();
      _H.draw();
    }
    var _cmHoverTimer = null;
    var _cmPinned = false;
    function positionColorModePop() {
      var btn = $("sb-colormode-btn"), pop = $("colorModePopover");
      if (!btn || !pop || !btn.getBoundingClientRect) { return; }
      var r = btn.getBoundingClientRect();
      var popW = pop.offsetWidth || 226;
      var winW = window.innerWidth || 1200;
      var left = Math.max(8, Math.min(winW - popW - 8, (r.right || (r.left + popW)) - popW));
      var bottom = Math.max(28, (window.innerHeight || 800) - r.top + 4);
      pop.style.left = Math.round(left) + "px";
      pop.style.bottom = Math.round(bottom) + "px";
    }
    function openColorModePop(pinned) {
      var btn = $("sb-colormode-btn"), pop = $("colorModePopover");
      if (!btn || !pop) { return; }
      if (_cmHoverTimer) { clearTimeout(_cmHoverTimer); _cmHoverTimer = null; }
      if (pinned) { _cmPinned = true; }
      syncColorModeUI();
      positionColorModePop();
      pop.classList.remove("hidden");
      btn.classList.add("open");
      btn.setAttribute("aria-expanded", "true");
    }
    function closeColorModePop(force) {
      var btn = $("sb-colormode-btn"), pop = $("colorModePopover");
      if (_cmHoverTimer) { clearTimeout(_cmHoverTimer); _cmHoverTimer = null; }
      if (!force && _cmPinned) { return; }
      _cmPinned = false;
      if (pop) { pop.classList.add("hidden"); }
      if (btn) { btn.classList.remove("open"); btn.setAttribute("aria-expanded", "false"); }
    }
    function scheduleCloseColorModePop() {
      if (_cmPinned) { return; }
      if (_cmHoverTimer) { clearTimeout(_cmHoverTimer); }
      _cmHoverTimer = setTimeout(function () {
        _cmHoverTimer = null;
        closeColorModePop(false);
      }, 180);
    }

    function updateCheckLegend() {
      var leg = $("checkLegendOverlay");
      if (!leg) { return; }
      if (_H.D.menu !== "check" || !_H.lastCheckReport) {
        leg.classList.add("hidden");
        return;
      }
      var viz = _H.D.checkViz || "issues";
      var ms = _H.lastCheckReport.modelStats || {};
      var items = [];
      if (viz === "sec") {
        items = (ms.sections || []).slice(0, 8).map(function (g) { return { color: g.color, label: g.label + "(" + g.count + ")" }; });
      } else if (viz === "mat") {
        items = (ms.materials || []).slice(0, 8).map(function (g) { return { color: g.color, label: g.label + "(" + g.count + ")" }; });
      } else if (viz === "role") {
        items = (ms.roles || []).slice(0, 8).map(function (g) { return { color: g.color, label: g.label + "(" + g.count + ")" }; });
      } else if (viz === "conn") {
        items = [
          { color: "#38bdf8", label: "支座标高圈" },
          { color: "#f59e0b", label: "○ 杆端铰接" },
          { color: "#a78bfa", label: "⤍ 刚性偏心" },
          { color: "#2dd4bf", label: "◆ 悬挑自由端" }
        ];
      } else if (viz === "issues") {
        items = [
          { color: "#ef4444", label: "错误 (" + _H.lastCheckReport.counts.error + ")" },
          { color: "#f59e0b", label: "警告 (" + _H.lastCheckReport.counts.warning + ")" },
          { color: "#38bdf8", label: "提示 (" + _H.lastCheckReport.counts.info + ")" }
        ];
      } else if (viz === "load") {
        items = [
          { color: "#38bdf8", label: "45° 导荷分区" },
          { color: "#ef4444", label: "漏输/落空楼板" }
        ];
      }
      if (!items.length) { leg.classList.add("hidden"); return; }
      var isYjkPlan = !!(window.FrameYJKUI && FrameYJKUI.isPlan2DActive && FrameYJKUI.isPlan2DActive());
      leg.classList.remove("top-pos");
      leg.classList.toggle("yjk-pos", isYjkPlan);
      leg.innerHTML = items.map(function (it) {
        return '<span><span class="chk-swatch" style="background:' + it.color + '"></span>' + it.label + "</span>";
      }).join("");
      leg.classList.remove("hidden");
    }

    function updateCheckGateBanner(targetMenu) {
      var ban = $("checkGateBanner");
      if (!ban) { return; }
      var isEmptyM = !_H.model || (!(_H.model.nodes && _H.model.nodes.length) && !(_H.model.members && _H.model.members.length) && !(_H.model.areas && _H.model.areas.length));
      if (isEmptyM || !_H.D.checkGateEnable || (targetMenu !== "result" && targetMenu !== "design")) {
        ban.classList.add("hidden");
        return;
      }
      var rpt = _H.lastCheckReport || (window.FrameModelCheck && _H.model ? FrameModelCheck.checkAll(buildCheckCtx()) : null);
      if (!rpt || !rpt.counts || rpt.counts.error <= 0) {
        ban.classList.add("hidden");
        return;
      }
      var errs = rpt.issues.filter(function (x) { return x.severity === "error"; });
      var fp = errs.map(function (x) { return x.fingerprint; }).join("|");
      if (fp === _H.checkGateDismissedFp) {
        ban.classList.add("hidden");
        return;
      }
      var fixableCnt = errs.filter(function (x) { return !!x.fixAction; }).length;
      if ($("cg-txt")) {
        $("cg-txt").textContent = "⚠ 预检发现 " + errs.length + " 项阻断级错误：" +
          errs.slice(0, 2).map(function (x) { return x.code + " " + x.title; }).join("；") +
          (errs.length > 2 ? " 等" : "");
      }
      if ($("cg-fix")) {
        $("cg-fix").classList.toggle("hidden", fixableCnt === 0);
      }
      ban.classList.remove("hidden");
    }

    function exportCheckReport() {
      var rpt = runModelCheck({ silent: true }) || _H.lastCheckReport;
      if (!rpt || !window.FrameModelCheck) { return null; }
      var htmlStr = FrameModelCheck.buildCheckReportHTML(rpt, { title: "FrameLab 模型与荷载数检报告" });
      try {
        var blob = new Blob([htmlStr], { type: "text/html;charset=utf-8" });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = "FrameLab_数检报告.html";
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { try { document.body.removeChild(a); URL.revokeObjectURL(url); } catch (e) {} }, 200);
      } catch (eExp) {}
      return htmlStr;
    }

    function normYjkTargetKind(k) {
      var s = String(k || "").toLowerCase();
      if (s === "slab" || s === "slabs" || s === "stdslab") { return "slab"; }
      if (s === "beam" || s === "beams" || s === "stdbeam") { return "beam"; }
      if (s === "col" || s === "cols" || s === "column" || s === "columns" || s === "stdcol") { return "col"; }
      if (s === "wall" || s === "walls" || s === "stdwall") { return "wall"; }
      if (s === "brace" || s === "braces" || s === "stdbrace") { return "brace"; }
      if (s === "node" || s === "nodes" || s === "stdnode") { return "node"; }
      return s;
    }

    function matchYjkSlabTargets(ys, yTgts) {
      if (!ys || !Array.isArray(yTgts) || !yTgts.length) { return false; }
      for (var i = 0; i < yTgts.length; i++) {
        var yt = yTgts[i];
        if (!yt || normYjkTargetKind(yt.kind) !== "slab") { continue; }
        var idOk = !yt.itemId || yt.itemId === ys.slabId;
        if (!idOk) { continue; }
        if (yt.storyId && ys.storyId !== yt.storyId) { continue; }
        if (yt.stdFloorId && ys.stdFloorId && ys.stdFloorId !== yt.stdFloorId) { continue; }
        return true;
      }
      return false;
    }

    function expandYjkTargetsToIds(yTgts, nMapOut, mMapOut, aMapOut) {
      if (!Array.isArray(yTgts) || !yTgts.length || typeof _H.yjkCompileMap === "undefined" || !_H.yjkCompileMap) { return; }
      var tgtList = yTgts.map(function (yt) {
        return yt ? { k: normYjkTargetKind(yt.kind), sid: yt.storyId || null, sfid: yt.stdFloorId || null, id: yt.itemId || null } : null;
      }).filter(Boolean);
      if (!tgtList.length) { return; }
      var matchCi = function (ci, wantSrcs, wantKind) {
        if (!ci || wantSrcs.indexOf(ci.source) < 0) { return false; }
        for (var i = 0; i < tgtList.length; i++) {
          var t = tgtList[i];
          if (t.k !== wantKind) { continue; }
          if (t.id && ci.itemId !== t.id) { continue; }
          if (t.sid && ci.storyId !== t.sid) { continue; }
          if (t.sfid && ci.stdFloorId !== t.sfid) { continue; }
          return true;
        }
        return false;
      };
      if (_H.yjkCompileMap.members) {
        Object.keys(_H.yjkCompileMap.members).forEach(function (mid) {
          var ci = _H.yjkCompileMap.members[mid];
          if (matchCi(ci, ["stdCol"], "col") || matchCi(ci, ["stdBeam"], "beam") || matchCi(ci, ["stdBrace"], "brace")) {
            mMapOut[mid] = true;
          }
        });
      }
      if (_H.yjkCompileMap.areas) {
        Object.keys(_H.yjkCompileMap.areas).forEach(function (aid) {
          var ci = _H.yjkCompileMap.areas[aid];
          if (matchCi(ci, ["stdWall", "stdWallEmbed", "stdWallCoupling"], "wall") || matchCi(ci, ["stdSlab"], "slab")) {
            aMapOut[aid] = true;
          }
        });
      }
      if (_H.yjkCompileMap.storyNodes) {
        var projRef = (typeof _H.yjkProject !== "undefined" && _H.yjkProject) ? _H.yjkProject : null;
        var stToSf = {};
        if (projRef && Array.isArray(projRef.storyAssembly)) {
          projRef.storyAssembly.forEach(function (st) { if (st && st.id) { stToSf[st.id] = st.stdFloorId; } });
        }
        var nodeTgts = tgtList.filter(function (t) { return t.k === "node"; });
        if (nodeTgts.length) {
          Object.keys(_H.yjkCompileMap.storyNodes).forEach(function (sid) {
            var sfIdOf = stToSf[sid] || null;
            var sn = _H.yjkCompileMap.storyNodes[sid];
            if (!sn) { return; }
            nodeTgts.forEach(function (t) {
              if (t.sid && t.sid !== sid) { return; }
              if (t.sfid && sfIdOf && sfIdOf !== t.sfid) { return; }
              ["top", "bot"].forEach(function (tb) {
                if (!sn[tb]) { return; }
                if (t.id && sn[tb][t.id] != null) { nMapOut[sn[tb][t.id]] = true; }
              });
            });
          });
        }
      }
    }

    /* ---- 2D / 3D 画布检查覆盖层渲染（着色 / 连接透视 / 问题气泡 / 隔离灰化） ---- */
    function drawCheckOverlay3D(ctx, env) {
      if (!_H.lastCheckReport || !_H.model || !env || !env.nodeScreen) { return; }
      var viz = _H.D.checkViz || "issues";
      var ms = _H.lastCheckReport.modelStats || {};
      var nodeScreen = env.nodeScreen;
      var isolate = !!_H.D.checkIsolate;
      var extrudeOn = !!(env.extrudeOn != null ? env.extrudeOn : _H.D.showExtrude);
      var isSlice = !!env.isSlice;
      function memVisible(m) {
        if (!isSlice || typeof env.visMember !== "function") { return true; }
        try { return env.visMember(m) === 2; } catch (eV) { return true; }
      }
      function areaVisible(a) {
        return !(isSlice && env.hiddenAid && env.hiddenAid[a.id]);
      }
      function nodeVisible(nid) {
        if (!isSlice || typeof env.nodeVis !== "function") { return true; }
        var nd = _H.nodeById(nid);
        if (!nd) { return false; }
        try { return !!env.nodeVis(nd.x, nd.y, _H.nz(nd)); } catch (eV) { return true; }
      }
      var hl = (typeof resolveEffectiveCheckHighlight === "function") ? resolveEffectiveCheckHighlight() : _H.checkHighlight;
      var hasHl = !!(hl && (hl._emptyFocus || (hl.nodeIds && hl.nodeIds.length) || (hl.memberIds && hl.memberIds.length) || (hl.areaIds && hl.areaIds.length) || (hl.yjkTargets && hl.yjkTargets.length)));
      var hlN = {}, hlM = {}, hlA = {};
      var hlYTgts = (hl && Array.isArray(hl.yjkTargets) && hl.yjkTargets.length) ? hl.yjkTargets : null;
      if (hasHl) {
        (hl.nodeIds || []).forEach(function (id) { hlN[id] = true; });
        (hl.memberIds || []).forEach(function (id) { hlM[id] = true; });
        (hl.areaIds || []).forEach(function (id) { hlA[id] = true; });
        if (hlYTgts) { expandYjkTargetsToIds(hlYTgts, hlN, hlM, hlA); }
      }
      var yjkSlabsEnv = Array.isArray(env.yjkSlabs) ? env.yjkSlabs : [];
      var drawSlabPoly3 = function (ys, col, fillHexA, lw) {
        if (!ys || !ys.pts3 || ys.pts3.length < 3 || typeof env.scr3 !== "function") { return null; }
        var spts = ys.pts3.map(env.scr3).filter(Boolean);
        if (spts.length < 3) { return null; }
        ctx.beginPath();
        spts.forEach(function (p, i) { if (i === 0) { ctx.moveTo(p[0], p[1]); } else { ctx.lineTo(p[0], p[1]); } });
        ctx.closePath();
        ctx.fillStyle = col + fillHexA;
        ctx.strokeStyle = col;
        ctx.lineWidth = lw;
        ctx.fill(); ctx.stroke();
        var ax = 0, ay = 0;
        spts.forEach(function (p) { ax += p[0]; ay += p[1]; });
        return [ax / spts.length, ay / spts.length];
      };
      var light = !!_H.D.light;
      var chkScale = _H.D.displayScale || 1;
      var chkSymK = _H.clamp(chkScale, 0.55, 2.4);
      var chkFontZ = +(_H.clamp(9.5 * chkScale, 6, 28)).toFixed(1);
      var chkPinFont = +(_H.clamp(10 * chkScale, 6.5, 28)).toFixed(1);

      // 1. 隔离暗化底罩（线框模式下压暗无关背景；3D 拉伸模式下已由拉伸实体自身灰化半透明实现，不再盖全屏雾层）
      if (isolate && hasHl && !extrudeOn) {
        ctx.save();
        ctx.fillStyle = light ? "rgba(248,250,252,0.72)" : "rgba(18,20,26,0.72)";
        ctx.fillRect(0, 0, env.cw, env.ch);
        ctx.restore();
      }

      // 2. 截面 / 材料 / 角色分类着色重绘（仅线框模式叠画；3D 拉伸模式下已直接按对应色着色拉伸体，避免在拉伸体内画彩线）
      if (!extrudeOn && (viz === "sec" || viz === "mat" || viz === "role")) {
        var colMap = ms.colors && ms.colors[viz];
        if (colMap) {
          ctx.save();
          (_H.model.areas || []).forEach(function (a) {
            if (!areaVisible(a)) { return; }
            if (isolate && hasHl && !hlA[a.id]) { return; }
            var c = colMap.area[a.id];
            if (!c) { return; }
            var pts = (a.nodes || []).map(nodeScreen).filter(Boolean);
            if (pts.length < 3) { return; }
            ctx.beginPath();
            pts.forEach(function (p, i) { if (i === 0) { ctx.moveTo(p[0], p[1]); } else { ctx.lineTo(p[0], p[1]); } });
            ctx.closePath();
            ctx.fillStyle = c + (hlA[a.id] ? "55" : "2c");
            ctx.strokeStyle = c;
            ctx.lineWidth = hlA[a.id] ? 2.6 : 1.4;
            ctx.fill(); ctx.stroke();
          });
          (_H.model.members || []).forEach(function (m) {
            if (!memVisible(m)) { return; }
            if (isolate && hasHl && !hlM[m.id]) { return; }
            var c = colMap.member[m.id];
            if (!c) { return; }
            var pA = nodeScreen(m.a), pB = nodeScreen(m.b);
            if (!pA || !pB) { return; }
            ctx.strokeStyle = c;
            ctx.lineWidth = hlM[m.id] ? 5.2 : 3.2;
            ctx.lineCap = "round";
            ctx.beginPath(); ctx.moveTo(pA[0], pA[1]); ctx.lineTo(pB[0], pB[1]); ctx.stroke();
          });
          ctx.restore();
        }
      }

      // 3. 连接透视（支座标高圈 + 杆端铰接空心圆 + 偏心矢量 + 悬挑端；标记大小随全局显示比例缩放）
      if (viz === "conn") {
        ctx.save();
        var cn = ms.connections || {};
        var supRingR = _H.clamp(9 * chkSymK, 5, 24);
        var hingeR = _H.clamp(4.5 * chkSymK, 2.8, 12);
        var cantR = _H.clamp(6 * chkSymK, 3.5, 16);
        (cn.supportGroups || []).forEach(function (sg) {
          sg.nodeIds.forEach(function (nid) {
            if (isolate && hasHl && !hlN[nid]) { return; }
            if (!nodeVisible(nid)) { return; }
            var p = nodeScreen(nid);
            if (!p) { return; }
            ctx.strokeStyle = sg.color;
            ctx.fillStyle = sg.color + "33";
            ctx.lineWidth = 2;
            ctx.beginPath(); ctx.arc(p[0], p[1], supRingR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            if (env.isMain) {
              ctx.fillStyle = light ? "#0f172a" : "#f8fafc";
              ctx.font = "600 " + chkFontZ + "px Consolas, Segoe UI";
              ctx.textAlign = "center"; ctx.textBaseline = "top";
              ctx.fillText("Z=" + sg.z.toFixed(1), p[0], p[1] + supRingR + 2);
            }
          });
        });
        (_H.model.members || []).forEach(function (m) {
          if (isolate && hasHl && !hlM[m.id]) { return; }
          if (!memVisible(m)) { return; }
          // 杆端铰接释放圆圈已由 drawOneView 统一在柱边位置绘制（线框与 3D 拉伸同步显示），此处仅绘制偏心虚线
          var ecc = _H.memEcc[m.id];
          if (!extrudeOn && ecc && (Math.abs(ecc.dxA || 0) + Math.abs(ecc.dyA || 0) + Math.abs(ecc.dzA || 0) + Math.abs(ecc.dxB || 0) + Math.abs(ecc.dyB || 0) + Math.abs(ecc.dzB || 0) > 1e-6)) {
            var pA = nodeScreen(m.a), pB = nodeScreen(m.b);
            if (!pA || !pB) { return; }
            ctx.strokeStyle = "#a78bfa"; ctx.lineWidth = 2.6; ctx.setLineDash([5, 3]);
            ctx.beginPath(); ctx.moveTo(pA[0], pA[1]); ctx.lineTo(pB[0], pB[1]); ctx.stroke();
            ctx.setLineDash([]);
          }
        });
        (cn.cantileverNodeIds || []).forEach(function (nid) {
          if (isolate && hasHl && !hlN[nid]) { return; }
          if (!nodeVisible(nid)) { return; }
          var p = nodeScreen(nid);
          if (!p) { return; }
          ctx.fillStyle = "#2dd4bf";
          ctx.beginPath();
          ctx.moveTo(p[0], p[1] - cantR); ctx.lineTo(p[0] + cantR, p[1]);
          ctx.lineTo(p[0], p[1] + cantR); ctx.lineTo(p[0] - cantR, p[1]);
          ctx.closePath(); ctx.fill();
        });
        ctx.restore();
      }

      // 4. 问题标示 & 选中高亮聚焦圈
      if (viz === "issues" || hasHl) {
        ctx.save();
        // 「问题」视图仅渲染当前被「定位」的单个问题，不再一股脑显示全部问题
        var drawIssues = [];
        if (viz === "issues" && hl && !hl._auto && !hl._emptyFocus) {
          drawIssues = (_H.lastCheckReport.issues || []).filter(function (it) {
            if (hl.issueId && it.id) { return it.id === hl.issueId; }
            if (hl.issueCode) { return it.code === hl.issueCode; }
            if (hl.label) { return it.code === String(hl.label).split(/\s+/)[0]; }
            return false;
          });
        }
        var pinCount = 0;
        drawIssues.forEach(function (it) {
          var col = it.severity === "error" ? "#ef4444" : (it.severity === "warning" ? "#f59e0b" : "#38bdf8");
          var itNMap = {}, itMMap = {}, itAMap = {};
          (it.nodeIds || []).forEach(function (nid) { itNMap[nid] = true; });
          (it.memberIds || []).forEach(function (mid) { itMMap[mid] = true; });
          (it.areaIds || []).forEach(function (aid) { itAMap[aid] = true; });
          if (Array.isArray(it.yjkTargets) && it.yjkTargets.length) {
            expandYjkTargetsToIds(it.yjkTargets, itNMap, itMMap, itAMap);
          }
          var itNodes = Object.keys(itNMap).map(Number).filter(function (nid) { return !(isolate && hasHl) || !!hlN[nid]; });
          var itMems = Object.keys(itMMap).map(Number).filter(function (mid) { return !(isolate && hasHl) || !!hlM[mid]; });
          var itAreas = Object.keys(itAMap).map(Number).filter(function (aid) { return !(isolate && hasHl) || !!hlA[aid]; });
          var itYjkSlabs = (Array.isArray(it.yjkTargets) && it.yjkTargets.length && yjkSlabsEnv.length)
            ? yjkSlabsEnv.filter(function (ys) {
                return matchYjkSlabTargets(ys, it.yjkTargets) && (!(isolate && hasHl) || !hlYTgts || matchYjkSlabTargets(ys, hlYTgts));
              })
            : [];
          if (isolate && hasHl && !itNodes.length && !itMems.length && !itAreas.length && !itYjkSlabs.length) { return; }
          var firstYjkSlabAnchor = null;
          if (!extrudeOn) {
            itYjkSlabs.forEach(function (ys) {
              var ac = drawSlabPoly3(ys, col, "30", 2.0);
              if (!firstYjkSlabAnchor && ac) { firstYjkSlabAnchor = ac; }
            });
            itAreas.forEach(function (aid) {
              var aaI = (_H.model.areas || []).filter(function (x) { return x.id === aid; })[0];
              if (!aaI || !areaVisible(aaI)) { return; }
              var aptsI = (aaI.nodes || []).map(nodeScreen).filter(Boolean);
              if (aptsI.length < 3) { return; }
              ctx.beginPath();
              aptsI.forEach(function (p, i) { if (i === 0) { ctx.moveTo(p[0], p[1]); } else { ctx.lineTo(p[0], p[1]); } });
              ctx.closePath();
              ctx.fillStyle = col + "30";
              ctx.strokeStyle = col;
              ctx.lineWidth = 2.4;
              ctx.fill(); ctx.stroke();
            });
            itMems.forEach(function (mid) {
              var m = _H.memberById(mid);
              if (!m || !memVisible(m)) { return; }
              var pA = nodeScreen(m.a), pB = nodeScreen(m.b);
              if (!pA || !pB) { return; }
              ctx.strokeStyle = col;
              ctx.lineWidth = 4.6;
              ctx.beginPath(); ctx.moveTo(pA[0], pA[1]); ctx.lineTo(pB[0], pB[1]); ctx.stroke();
            });
          }
          itNodes.forEach(function (nid) {
            if (!nodeVisible(nid)) { return; }
            var p = nodeScreen(nid);
            if (!p) { return; }
            ctx.fillStyle = col + "33";
            ctx.strokeStyle = col;
            ctx.lineWidth = 2;
            ctx.beginPath(); ctx.arc(p[0], p[1], _H.clamp(10 * chkSymK, 5.5, 26), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          });
          // 在主窗绘制最多 6 个简明规则气泡
          if (env.isMain && pinCount < 6) {
            var anchor = null;
            if (itNodes.length) {
              for (var ni = 0; ni < itNodes.length && !anchor; ni++) {
                if (nodeVisible(itNodes[ni])) { anchor = nodeScreen(itNodes[ni]); }
              }
            } else if (itMems.length) {
              for (var mi = 0; mi < itMems.length && !anchor; mi++) {
                var mm = _H.memberById(itMems[mi]);
                if (mm && memVisible(mm)) {
                  var qA = nodeScreen(mm.a), qB = nodeScreen(mm.b);
                  if (qA && qB) { anchor = [(qA[0] + qB[0]) / 2, (qA[1] + qB[1]) / 2]; }
                }
              }
            } else if (itAreas.length) {
              for (var ai = 0; ai < itAreas.length && !anchor; ai++) {
                var aa = (_H.model.areas || []).filter(function (x) { return x.id === itAreas[ai]; })[0];
                if (aa && areaVisible(aa)) {
                  var apts = (aa.nodes || []).map(nodeScreen).filter(Boolean);
                  if (apts.length >= 3) {
                    var ax = 0, ay = 0;
                    apts.forEach(function (q) { ax += q[0]; ay += q[1]; });
                    anchor = [ax / apts.length, ay / apts.length];
                  }
                }
              }
            } else if (itYjkSlabs.length) {
              if (firstYjkSlabAnchor) {
                anchor = firstYjkSlabAnchor;
              } else if (typeof env.scr3 === "function") {
                var sptsA = (itYjkSlabs[0].pts3 || []).map(env.scr3).filter(Boolean);
                if (sptsA.length >= 3) {
                  var sxA = 0, syA = 0;
                  sptsA.forEach(function (q) { sxA += q[0]; syA += q[1]; });
                  anchor = [sxA / sptsA.length, syA / sptsA.length];
                }
              }
            }
            if (anchor) {
              pinCount++;
              var txt = (it.severity === "error" ? "✕ " : (it.severity === "warning" ? "⚠ " : "ℹ ")) + it.code;
              ctx.font = "700 " + chkPinFont + "px Consolas, Segoe UI";
              var tw = ctx.measureText(txt).width + Math.round(chkPinFont), th = Math.round(chkPinFont * 1.7);
              var bx = anchor[0] - tw / 2, by = anchor[1] - th - Math.round(9 * chkSymK);
              ctx.fillStyle = col;
              ctx.beginPath();
              if (ctx.roundRect) { ctx.roundRect(bx, by, tw, th, 4); } else { ctx.rect(bx, by, tw, th); }
              ctx.fill();
              ctx.fillStyle = it.severity === "error" ? "#ffffff" : (it.severity === "info" ? "#0f172a" : "#111827");
              ctx.textAlign = "center"; ctx.textBaseline = "middle";
              ctx.fillText(txt, anchor[0], by + th / 2);
            }
          }
        });

        // 当前聚焦目标脉冲外环（3D 拉伸模式下杆/面已由拉伸实体自身高亮，仅保留节点脉冲环）
        if (hasHl) {
          var hlCol = hl.severity === "error" ? "#ef4444" : (hl.severity === "warning" ? "#f59e0b" : "#38bdf8");
          if (!extrudeOn) {
            if (hlYTgts && yjkSlabsEnv.length) {
              ctx.globalAlpha = 0.90;
              yjkSlabsEnv.forEach(function (ys) {
                if (matchYjkSlabTargets(ys, hlYTgts)) { drawSlabPoly3(ys, hlCol, "3a", 2.2); }
              });
            }
            Object.keys(hlA).map(Number).forEach(function (aid) {
              var aaH = (_H.model.areas || []).filter(function (x) { return x.id === aid; })[0];
              if (!aaH || !areaVisible(aaH)) { return; }
              var aptsH = (aaH.nodes || []).map(nodeScreen).filter(Boolean);
              if (aptsH.length < 3) { return; }
              ctx.beginPath();
              aptsH.forEach(function (p, i) { if (i === 0) { ctx.moveTo(p[0], p[1]); } else { ctx.lineTo(p[0], p[1]); } });
              ctx.closePath();
              ctx.fillStyle = hlCol + "38";
              ctx.strokeStyle = hlCol;
              ctx.lineWidth = 2.6;
              ctx.globalAlpha = 0.85;
              ctx.fill(); ctx.stroke();
            });
            Object.keys(hlM).map(Number).forEach(function (mid) {
              var m = _H.memberById(mid);
              if (!m || !memVisible(m)) { return; }
              var pA = nodeScreen(m.a), pB = nodeScreen(m.b);
              if (!pA || !pB) { return; }
              ctx.strokeStyle = hlCol; ctx.lineWidth = 6; ctx.globalAlpha = 0.85;
              ctx.beginPath(); ctx.moveTo(pA[0], pA[1]); ctx.lineTo(pB[0], pB[1]); ctx.stroke();
            });
          }
          Object.keys(hlN).map(Number).forEach(function (nid) {
            if (!nodeVisible(nid)) { return; }
            var p = nodeScreen(nid);
            if (!p) { return; }
            ctx.strokeStyle = hlCol; ctx.lineWidth = 2.6; ctx.globalAlpha = 0.95;
            ctx.beginPath(); ctx.arc(p[0], p[1], _H.clamp(13 * chkSymK, 7, 30), 0, Math.PI * 2); ctx.stroke();
          });
        }
        ctx.restore();
      }
      if (isolate && hasHl && env.isMain && hl && hl.label) {
        ctx.save();
        var isoCol = hl._emptyFocus ? "#f59e0b" : (hl.severity === "error" ? "#ef4444" : (hl.severity === "warning" ? "#f59e0b" : "#38bdf8"));
        var isoTxt = "已聚焦 · " + hl.label;
        ctx.font = "600 12px Segoe UI, Microsoft YaHei";
        var isoW = ctx.measureText(isoTxt).width + 24;
        var isoX = (env.cw - isoW) / 2, isoY = 14;
        ctx.fillStyle = light ? "rgba(255,255,255,0.92)" : "rgba(15,23,42,0.90)";
        ctx.strokeStyle = isoCol; ctx.lineWidth = 1.3;
        ctx.beginPath();
        if (ctx.roundRect) { ctx.roundRect(isoX, isoY, isoW, 26, 13); } else { ctx.rect(isoX, isoY, isoW, 26); }
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = hl._emptyFocus ? (light ? "#b45309" : "#fbbf24") : (light ? "#0f172a" : "#f8fafc");
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(isoTxt, env.cw / 2, isoY + 13);
        ctx.restore();
      }
    }


    /* ================= 设计模块（YJK/PKPM 多工况包络 + 总信息整体指标报表 + 交互式图文详细计算书） ================= */
    // (shared state moved to index.html: designRes, overallRes, extModalSpectrum, designKeep)
    // (shared state moved to index.html: rsRes, rsRunMeta, rsOwnedModal, rsCrossCheck, rsOsRes)
    // (shared state moved to index.html: currentCalcMid, currentCalcSlab, selectedSlabItem, slabDesignOverrides, calcPaneMode)

    function buildNodesMap() {
      var mp = {};
      (_H.model && _H.model.nodes || []).forEach(function (n) { mp[n.id] = n; });
      return mp;
    }

    function ensureOverallCfg() {
      if (!_H.D.overallCfg && window.FrameOverallReport) {
        _H.D.overallCfg = FrameOverallReport.defaultConfig();
      } else if (window.FrameOverallReport) {
        var defCfg = FrameOverallReport.defaultConfig(_H.D.overallCfg);
        Object.keys(defCfg).forEach(function (k) { if (_H.D.overallCfg[k] === undefined) { _H.D.overallCfg[k] = defCfg[k]; } });
      }
      if (_H.D.overallCfg) {
        _H.D.overallCfg.codeConc = _H.D.designConc || _H.D.overallCfg.codeConc;
        _H.D.overallCfg.codeSteel = _H.D.designSteel || _H.D.overallCfg.codeSteel;
        _H.D.overallCfg.frameSeismicGrade = _H.D.designSeismic || _H.D.overallCfg.frameSeismicGrade;
        _H.D.overallCfg.envId = _H.D.designEnv || _H.D.overallCfg.envId;
        _H.D.overallCfg.loadCode = _H.D.loadCode || _H.D.overallCfg.loadCode;
      }
      return _H.D.overallCfg;
    }

    function updateAnaMechBrief() {
      var el = $("ana-mech-brief");
      if (!el) { return; }
      var cfg = ensureOverallCfg() || {};
      var fmtN = function (v) { return Number(v).toFixed(2).replace(/\.?0+$/, ""); };
      var parts = [
        "中梁放大 " + fmtN(_H.D.beamStiffAmp != null ? _H.D.beamStiffAmp : (cfg.beamStiffAmp || 1.0)),
        "扭矩折减 " + fmtN(_H.D.beamTorsionFactor != null ? _H.D.beamTorsionFactor : (cfg.beamTorReduce != null ? cfg.beamTorReduce : 1.0)),
        "连梁折减 " + fmtN(_H.D.couplingBeamFactor != null ? _H.D.couplingBeamFactor : (cfg.cbStiffReduce != null ? cfg.cbStiffReduce : 0.6)),
        "刚域 " + (_H.D.rigidEndZone ? "开" : "关"),
        "P-Δ " + (_H.D.pDelta ? "开" : "关"),
        "施工3 " + (_H.D.constructionSim ? "开" : "关")
      ];
      if (Number(_H.D.soilM) > 0) { parts.push("土弹簧 m=" + Number(_H.D.soilM)); }
      if (_H.D.livePatterning) { parts.push("活载不利布置 开"); }
      el.textContent = parts.join(" · ");
    }

    function syncSolverFromOverall() {
      var cfg = ensureOverallCfg();
      if (!cfg) { return; }
      _H.D.beamStiffAmp = Math.max(1.0, Number(cfg.beamStiffAmp != null ? cfg.beamStiffAmp : 1.0));
      _H.D.beamTorsionFactor = Math.max(0.1, Math.min(1.0, Number(cfg.beamTorReduce != null ? cfg.beamTorReduce : 1.0)));
      _H.D.couplingBeamFactor = Math.max(0.2, Math.min(1.0, Number(cfg.cbStiffReduce != null ? cfg.cbStiffReduce : 0.6)));
      _H.D.rigidEndZone = !!cfg.rigidZone;
      _H.D.pDelta = !!cfg.calcPDelta;
      _H.D.soilM = Math.max(0, Number(cfg.soilM) || 0);
      _H.D.constructionSim = (cfg.floorLoadMethod === "sim3");
      _H.D.livePatterning = !!cfg.livePattern;
      _H.D.beamNegFactor = Math.max(0.5, Math.min(1.0, Number(cfg.beamEndMReduce != null ? cfg.beamEndMReduce : 0.85)));
      if (cfg.wallMeshHmax != null && isFinite(Number(cfg.wallMeshHmax))) {
        _H.D.HMAX = Math.max(0, Math.min(20, Number(cfg.wallMeshHmax)));
        if ($("in-HMAX")) { $("in-HMAX").value = _H.roundN(_H.lenO(_H.D.HMAX), 4); }
        if ($("in-HMAX3")) { $("in-HMAX3").value = _H.roundN(_H.lenO(_H.D.HMAX), 4); }
      }
      if ($("chk-livepat")) { $("chk-livepat").checked = !!_H.D.livePatterning; }
      updateAnaMechBrief();
    }

    function updateOverallCfgBrief() {
      if (!window.FrameOverallReport) { return; }
      var cfg = ensureOverallCfg();
      var txt = FrameOverallReport.summaryText(cfg);
      var el = $("overallCfgBrief");
      if (el) { el.textContent = txt; }
      var btnOv = $("btn-model-overall-cfg");
      if (btnOv) {
        var w0 = cfg && cfg.windW0 != null ? cfg.windW0 : 0.40;
        btnOv.title = "总信息（唯一参数源）：" + txt + " · w₀=" + w0;
      }
      var topOv = $("top-overall-cfg");
      if (topOv) {
        topOv.title = "总信息（唯一参数源）：" + txt;
      }
      updateAnaMechBrief();
    }

    function readOverallCfgFromUI() {
      return ensureOverallCfg() || {};
    }

    function applyOverallCfgToUI() {
      ensureOverallCfg();
      syncSolverFromOverall();
      updateOverallCfgBrief();
    }

    var activeOvTab = "presets";
    function applyOverallPresetMode(modeId) {
      if (!window.FrameOverallReport || !FrameOverallReport.applyCommonMode) { return; }
      var prev = ensureOverallCfg();
      var next = FrameOverallReport.applyCommonMode(modeId, prev);
      _H.D.overallCfg = next;
      _H.D.designConc = next.codeConc;
      _H.D.designSteel = next.codeSteel;
      _H.D.designSeismic = next.frameSeismicGrade;
      _H.D.designEnv = next.envId;
      _H.D.loadCode = next.loadCode;
      syncSolverFromOverall();
      if (_H.toolboxApi && typeof _H.toolboxApi.setCodeConc === "function") { _H.toolboxApi.setCodeConc(_H.D.designConc); }
      if (!_H.combosCustom && window.FrameLoadCases) { _H.ensureCombosUpToDate(true); }
      updateOverallCfgBrief();
      syncRsUI();
      updateAutoLoadsUI();
      _H.syncRibbonToggles();
    }
    function closeOverallDialog() {
      var m = $("overallModal");
      if (m) { m.classList.add("hidden"); }
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }
    }
    function openOverallModal(pageId) {
      return openOverallDialog(pageId);
    }
    window.openOverallModal = openOverallModal;
    function openOverallDialog(initialTab) {
      if (!window.FrameOverallReport) { alert("缺少 overall_report.js"); return; }
      if (typeof initialTab === "string" && initialTab) { activeOvTab = initialTab; }
      var modal = $("overallModal"), body = $("overallModalBody"), help = $("overallHelpBar");
      if (!modal || !body) { return; }
      var cfg = ensureOverallCfg();
      body.innerHTML = FrameOverallReport.renderParamDialog(cfg, activeOvTab);
      modal.classList.remove("hidden");
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }

      function showHelpFor(el) {
        if (!help || !el) { return; }
        var fld = el.closest ? el.closest(".yjk-field") : null;
        if (!fld) { return; }
        var lbl = fld.getAttribute("data-yjk-lbl") || "参数说明";
        var txt = fld.getAttribute("data-yjk-help") || "";
        if (txt) { help.innerHTML = "<b>" + lbl + "</b>" + txt; }
      }

      var tabs = body.querySelectorAll("[data-yjk-tab]");
      var panes = body.querySelectorAll("[data-yjk-pane]");
      for (var i = 0; i < tabs.length; i++) {
        (function (tb) {
          tb.addEventListener("click", function () {
            activeOvTab = tb.getAttribute("data-yjk-tab") || "general";
            for (var j = 0; j < tabs.length; j++) { tabs[j].classList.toggle("active", tabs[j] === tb); }
            for (var k = 0; k < panes.length; k++) { panes[k].classList.toggle("active", panes[k].getAttribute("data-yjk-pane") === activeOvTab); }
          });
        })(tabs[i]);
      }

      var fields = body.querySelectorAll(".yjk-field");
      for (var fi = 0; fi < fields.length; fi++) {
        (function (f) {
          f.addEventListener("mouseenter", function () { showHelpFor(f); });
          f.addEventListener("focusin", function () { showHelpFor(f); });
        })(fields[fi]);
      }

      var dialogPresetState = { presetMode: cfg.presetMode || "rc_multi", presetModeName: cfg.presetModeName || "混凝土多高层" };
      body._presetState = dialogPresetState;

      function bindPresetPaneEvents() {
        var pane = body.querySelector("#ovPresetsPane");
        if (!pane) { return; }
        pane.querySelectorAll(".ov-mode-card[data-ov-mode]").forEach(function (card) {
          card.addEventListener("click", function (ev) {
            if (ev.target && ev.target.closest && ev.target.closest(".ov-mc-del")) { return; }
            var mid = card.getAttribute("data-ov-mode");
            var cur = FrameOverallReport.readParamDialog(body, cfg);
            var merged = FrameOverallReport.applyCommonMode(mid, cur);
            dialogPresetState.presetMode = merged.presetMode;
            dialogPresetState.presetModeName = merged.presetModeName;
            FrameOverallReport.writeParamDialog(body, merged);
            pane.querySelectorAll(".ov-mode-card[data-ov-mode]").forEach(function (c2) {
              c2.classList.toggle("active", c2.getAttribute("data-ov-mode") === mid);
            });
            if (help) {
              help.innerHTML = "<b>已切换常用模式：" + merged.presetModeName + "</b>已联动更新 1~10 页全部总信息参数（" + FrameOverallReport.summaryText(merged) + "），点击「确定」生效。";
            }
          });
        });
        pane.querySelectorAll(".ov-mc-del[data-ov-del-mode]").forEach(function (btn) {
          btn.addEventListener("click", function (ev) {
            ev.stopPropagation();
            var mid = btn.getAttribute("data-ov-del-mode");
            FrameOverallReport.deleteCustomMode(mid);
            if (dialogPresetState.presetMode === mid) {
              dialogPresetState.presetMode = "";
              dialogPresetState.presetModeName = "";
            }
            var cur = FrameOverallReport.readParamDialog(body, cfg);
            cur.presetMode = dialogPresetState.presetMode;
            cur.presetModeName = dialogPresetState.presetModeName;
            pane.innerHTML = FrameOverallReport.renderCommonModesPaneHTML(cur);
            var tabBadge = body.querySelector('[data-yjk-tab="presets"] span');
            if (tabBadge) { tabBadge.textContent = String(FrameOverallReport.listCommonModes().length); }
            bindPresetPaneEvents();
          });
        });
        var addBtn = pane.querySelector("#ov-btn-add-mode");
        if (addBtn) {
          addBtn.addEventListener("click", function () {
            var nmEl = pane.querySelector("#ov-new-mode-name");
            var dsEl = pane.querySelector("#ov-new-mode-desc");
            var nm = nmEl ? nmEl.value.trim() : "";
            if (!nm) {
              if (help) { help.innerHTML = "<b>请输入模式名称</b>先填写新模式名称（如：8度剪力墙住宅），再点击保存。"; }
              if (nmEl) { nmEl.focus(); }
              return;
            }
            var cur = FrameOverallReport.readParamDialog(body, cfg);
            var created = FrameOverallReport.saveCustomMode(nm, dsEl ? dsEl.value.trim() : "", cur);
            if (created) {
              dialogPresetState.presetMode = created.id;
              dialogPresetState.presetModeName = created.name;
              cur.presetMode = created.id;
              cur.presetModeName = created.name;
              pane.innerHTML = FrameOverallReport.renderCommonModesPaneHTML(cur);
              var tabBadge = body.querySelector('[data-yjk-tab="presets"] span');
              if (tabBadge) { tabBadge.textContent = String(FrameOverallReport.listCommonModes().length); }
              bindPresetPaneEvents();
              if (help) { help.innerHTML = "<b>已新增常用模式：" + created.name + "</b>已保存当前 1~10 页参数到本地预设库，后续可在总信息及模板向导中直接选用。"; }
            }
          });
        }
      }
      bindPresetPaneEvents();

      var trigEls = body.querySelectorAll("[data-yjk-trig]");
      for (var ti = 0; ti < trigEls.length; ti++) {
        (function (el) {
          el.addEventListener("change", function () {
            var key = el.getAttribute("data-yjk-key");
            if (key) {
              var peers = body.querySelectorAll('[data-yjk-key="' + key + '"]');
              for (var pi = 0; pi < peers.length; pi++) {
                if (peers[pi] === el) { continue; }
                if (peers[pi].type === "checkbox") { peers[pi].checked = !!el.checked; }
                else { peers[pi].value = el.value; }
              }
            }
            var trig = el.getAttribute("data-yjk-trig");
            var cur = FrameOverallReport.readParamDialog(body, cfg);
            var pre = null;
            if (trig === "sys" || trig === "intensity") {
              pre = FrameOverallReport.presetsForSystem(cur.structSys, cur.seismicIntensity, null, cur.siteClass, cur.seismicGroup, null);
            } else if (trig === "tg") {
              pre = { tg: FrameOverallReport.lookupTg(cur.siteClass, cur.seismicGroup) };
            } else if (trig === "grade") {
              pre = FrameOverallReport.presetsForSystem(cur.structSys, cur.seismicIntensity, cur.frameSeismicGrade, null, null, null);
              pre = { colAxialLimAdj: pre.colAxialLimAdj, strongColCoef: pre.strongColCoef, colRhoMin: pre.colRhoMin };
            } else if (trig === "env") {
              pre = FrameOverallReport.presetsForSystem(cur.structSys, cur.seismicIntensity, null, null, null, cur.envId);
              pre = { beamCover: pre.beamCover, colCover: pre.colCover, wallCover: pre.wallCover, crackLim: pre.crackLim };
            }
            if (pre) {
              Object.keys(pre).forEach(function (k) { cur[k] = pre[k]; });
              FrameOverallReport.writeParamDialog(body, cur);
            }
            showHelpFor(el);
          });
        })(trigEls[ti]);
      }
    }

    function applyOverallDialogChanges() {
      var body = $("overallModalBody");
      if (!body || !window.FrameOverallReport) { closeOverallDialog(); return; }
      var prev = ensureOverallCfg();
      var next = FrameOverallReport.readParamDialog(body, prev);
      if (body._presetState) {
        next.presetMode = body._presetState.presetMode || "";
        next.presetModeName = body._presetState.presetModeName || "";
      }
      var designCodeChanged = (next.codeConc !== _H.D.designConc || next.codeSteel !== _H.D.designSteel ||
        next.frameSeismicGrade !== _H.D.designSeismic || next.envId !== _H.D.designEnv || next.loadCode !== _H.D.loadCode);
      var mechChanged = (
        Number(next.beamStiffAmp) !== Number(prev.beamStiffAmp) ||
        Number(next.beamTorReduce) !== Number(prev.beamTorReduce) ||
        Number(next.cbStiffReduce) !== Number(prev.cbStiffReduce) ||
        !!next.rigidZone !== !!prev.rigidZone ||
        !!next.calcPDelta !== !!prev.calcPDelta ||
        Number(next.soilM || 0) !== Number(prev.soilM || 0) ||
        next.floorLoadMethod !== prev.floorLoadMethod ||
        !!next.livePattern !== !!prev.livePattern ||
        Number(next.wallMeshHmax != null ? next.wallMeshHmax : 1.0) !== Number(prev.wallMeshHmax != null ? prev.wallMeshHmax : 1.0) ||
        Number(next.slabMeshHmax != null ? next.slabMeshHmax : 1.0) !== Number(prev.slabMeshHmax != null ? prev.slabMeshHmax : 1.0)
      );
      var meshSizeChanged = (
        Number(next.wallMeshHmax != null ? next.wallMeshHmax : 1.0) !== Number(prev.wallMeshHmax != null ? prev.wallMeshHmax : 1.0) ||
        Number(next.slabMeshHmax != null ? next.slabMeshHmax : 1.0) !== Number(prev.slabMeshHmax != null ? prev.slabMeshHmax : 1.0)
      );
      var designParamChanged = designCodeChanged ||
        Number(next.beamEndMReduce) !== Number(prev.beamEndMReduce) ||
        Number(next.beamCover) !== Number(prev.beamCover) ||
        Number(next.colCover) !== Number(prev.colCover) ||
        Number(next.beamMaxRho) !== Number(prev.beamMaxRho) ||
        Number(next.crackLim) !== Number(prev.crackLim) ||
        Number(next.minBarDia) !== Number(prev.minBarDia) ||
        Number(next.maxBarDia) !== Number(prev.maxBarDia) ||
        (next.slsControlRebar !== false) !== (prev.slsControlRebar !== false);
      _H.D.overallCfg = next;
      _H.D.designConc = next.codeConc;
      _H.D.designSteel = next.codeSteel;
      _H.D.designSeismic = next.frameSeismicGrade;
      _H.D.designEnv = next.envId;
      _H.D.loadCode = next.loadCode;
      syncSolverFromOverall();
      if (_H.toolboxApi && typeof _H.toolboxApi.setCodeConc === "function") { _H.toolboxApi.setCodeConc(_H.D.designConc); }
      if (!_H.D.autoLoads) { _H.D.autoLoads = { wind: false, spectrum: true }; }
      var windRebuilt = false;
      if (_H.D.autoLoads.wind) {
        refreshAutoWindFromOverall({ silent: true, rebuild: true });
        windRebuilt = true;
      }
      if ((designCodeChanged || !!next.livePattern !== !!prev.livePattern) && !_H.combosCustom && window.FrameLoadCases) {
        _H.ensureCombosUpToDate(true);
      }
      updateOverallCfgBrief();
      syncRsUI();
      updateAutoLoadsUI();
      _H.syncRibbonToggles();
      closeOverallDialog();
      if (mechChanged) {
        _H.dirtyFlags.static = true;
        _H.dirtyFlags.design = true;
        _H.syncDirtyUI();
        if (meshSizeChanged && _H.D.modelMode === "yjk" && _H.yjkProject && typeof compileYjkAndSync === "function") {
          compileYjkAndSync({ preserveSelection: true });
        } else if (!windRebuilt) {
          if (typeof _H.rebuildAsync === "function" && window.FrameCompute) { _H.rebuildAsync(); }
          else { _H.rebuild(); }
        }
      } else if (_H.designRes) {
        if (designParamChanged) {
          _H.dirtyFlags.design = true;
          _H.syncDirtyUI();
        }
        evaluateOverallFromUI();
        updateDesignSummary();
        if (_H.calcPaneMode === "overall" && !$("calcPane").classList.contains("hidden")) { openOverallReport(true); }
        _H.draw();
      }
    }


    /* ================= YJK 振型分解反应谱分析（CQC / SRSS） ================= */

    function computeSpectrumInputSig() {
      if (window.FrameProjectIO && typeof FrameProjectIO.computeInputHashes === "function" && typeof captureModelSnapshot === "function") {
        try {
          var h = FrameProjectIO.computeInputHashes(captureModelSnapshot());
          if (h && h.model && h.spectrumCfg) { return h.model + "|" + h.spectrumCfg; }
        } catch (e) {}
      }
      return JSON.stringify(snapshotRsCfg(ensureOverallCfg()));
    }
    function rsHasPrescribedDispRatio(res) {
      if (!res || !res.ok || !res.directions) { return false; }
      var dKeys = ["Ex", "Ey", "Ex+", "Ex-", "Ey+", "Ey-"];
      var foundAnyStory = false;
      for (var i = 0; i < dKeys.length; i++) {
        var d = res.directions[dKeys[i]];
        if (d && Array.isArray(d.stories) && d.stories.length) {
          foundAnyStory = true;
          if (d.stories[0].dispRatioPrescribed != null && isFinite(d.stories[0].dispRatioPrescribed)) {
            return true;
          }
        }
      }
      return !foundAnyStory;
    }
    function getSpectrumStatus() {
      if (!_H.D.autoLoads) { _H.D.autoLoads = { wind: false, spectrum: true }; }
      if (!_H.D.autoLoads.spectrum) { return { code: "disabled", label: "未启用", cls: "none", valid: false, stale: false, present: !!(_H.rsRes && _H.rsRes.ok) }; }
      if (!_H.rsRes || !_H.rsRes.ok) { return { code: "uncomputed", label: "未计算", cls: "none", valid: false, stale: false, present: false }; }
      var cfgNow = ensureOverallCfg() || {};
      var curSig = computeSpectrumInputSig();
      var recSig = (_H.rsRunMeta && _H.rsRunMeta.inputSig) ? _H.rsRunMeta.inputSig : null;
      var cfgCheck = checkRsAgainstOverall(cfgNow);
      var isStale = recSig ? (recSig !== curSig) : !cfgCheck.consistent;
      var needPrescribed = (_H.D.dim === "3d") && ((cfgNow.dispRatioMethod || "prescribed") !== "cqc") && !rsHasPrescribedDispRatio(_H.rsRes);
      if (isStale || needPrescribed) {
        var diffsOut = (cfgCheck.diffs || []).slice();
        if (needPrescribed) { diffsOut.push("当前反应谱缓存缺少「规定水平力法」位移比，需重算更新"); }
        return { code: "stale", label: "已过期", cls: "stale", valid: false, stale: true, present: true, diffs: diffsOut };
      }
      return { code: "valid", label: "有效", cls: "ok", valid: true, stale: false, present: true };
    }
    function updateAutoLoadsUI() {
      if (!_H.D.autoLoads) { _H.D.autoLoads = { wind: false, spectrum: true }; }
      var cfg = ensureOverallCfg() || {};
      if ($("chk-auto-wind")) { $("chk-auto-wind").checked = !!_H.D.autoLoads.wind; }
      if ($("chk-auto-spectrum")) { $("chk-auto-spectrum").checked = !!_H.D.autoLoads.spectrum; }
      if ($("rib-auto-wind")) { $("rib-auto-wind").classList.toggle("on", !!_H.D.autoLoads.wind); }
      if ($("yjk-rib-auto-wind")) { $("yjk-rib-auto-wind").classList.toggle("on", !!_H.D.autoLoads.wind); }
      if ($("rib-auto-spectrum")) { $("rib-auto-spectrum").classList.toggle("on", !!_H.D.autoLoads.spectrum); }
      if ($("yjk-rib-auto-spectrum")) { $("yjk-rib-auto-spectrum").classList.toggle("on", !!_H.D.autoLoads.spectrum); }
      var w0 = cfg.windW0 != null ? cfg.windW0 : 0.40;
      var rough = String(cfg.windRoughness || "B").toUpperCase();
      var muS = cfg.windShapeCoef != null ? cfg.windShapeCoef : 1.30;
      if ($("auto-wind-brief")) {
        $("auto-wind-brief").textContent = "w₀=" + w0 + " kN/m² · " + rough + "类 · 体型 μs=" + muS;
      }
      var lvMap = { frequent: "多遇", moderate: "设防", rare: "罕遇" };
      var rsText = (cfg.seismicIntensity || "7") + "度 · " + (lvMap[cfg.seismicLevel || "frequent"] || "多遇") + " · " + (cfg.eigenCount || 15) + "阶 · " + ((cfg.spectrumMethod === "SRSS") ? "SRSS" : "CQC");
      if ($("auto-spectrum-brief")) { $("auto-spectrum-brief").textContent = rsText; }
      if ($("rs-cfg-brief")) { $("rs-cfg-brief").textContent = rsText; }
      var st = getSpectrumStatus();
      ["auto-spectrum-status", "rs-status-badge-ana"].forEach(function (bid) {
        var b = $(bid);
        if (b) { b.textContent = st.label; b.className = "rs-st-badge " + st.cls; }
      });
      if ($("auto-loads-summary")) {
        $("auto-loads-summary").textContent = (_H.D.autoLoads.wind ? "风开" : "风关") + " · " + (_H.D.autoLoads.spectrum ? "震开" : "震关");
      }
    }
    function setAutoLoads(patch, opts) {
      opts = opts || {};
      if (!_H.D.autoLoads) { _H.D.autoLoads = { wind: false, spectrum: true }; }
      var cfg = ensureOverallCfg() || {};
      var changed = false;
      if (patch && patch.wind !== undefined && !!patch.wind !== !!_H.D.autoLoads.wind) {
        _H.D.autoLoads.wind = !!patch.wind;
        changed = true;
        if (_H.D.autoLoads.wind) {
          refreshAutoWindFromOverall({ silent: !!opts.silent, rebuild: false });
        } else {
          clearAutoWindLoads({ silent: !!opts.silent, rebuild: false });
        }
      } else if (patch && patch.wind === true && _H.D.autoLoads.wind) {
        refreshAutoWindFromOverall({ silent: !!opts.silent, rebuild: false });
      }
      if (patch && patch.spectrum !== undefined && !!patch.spectrum !== !!_H.D.autoLoads.spectrum) {
        _H.D.autoLoads.spectrum = !!patch.spectrum;
        cfg.spectrumAutoInject = !!_H.D.autoLoads.spectrum;
        changed = true;
        if (!_H.combosCustom && window.FrameLoadCases) { _H.ensureCombosUpToDate(true); }
      }
      updateAutoLoadsUI();
      if (typeof refreshLoadCaseUI === "function") { refreshLoadCaseUI(); }
      if (changed && opts.rebuild !== false) { _H.rebuild(); }
      return Object.assign({}, _H.D.autoLoads);
    }
    window.setAutoLoads = setAutoLoads;
    window.getSpectrumStatus = getSpectrumStatus;
    function syncRsUI() {
      updateAutoLoadsUI();
    }

    function updateRsSummary() {
      var el = $("rs-summary-box");
      if (!el) { return; }
      if (!_H.rsRes || !_H.rsRes.ok) {
        el.textContent = (_H.rsRes && _H.rsRes.error)
          ? ("✘ 反应谱计算失败：" + _H.rsRes.error)
          : "尚未运行反应谱分析；点击「计算反应谱」按 GB 50011 求解模态与 CQC/SRSS 响应。";
        return;
      }
      var s = _H.rsRes.summary;
      var parts = [
        _H.rsRes.method + " · " + s.nModes + "阶",
        "T1=" + s.T1.toFixed(3) + "s",
        (s.periodRatio != null ? ("Tt/T1=" + s.periodRatio.toFixed(3)) : "2D"),
        "有效质量X=" + s.cumMassX.toFixed(1) + "%" + (_H.rsRes.is3D ? ("/Y=" + s.cumMassY.toFixed(1) + "%") : ""),
        "V0x=" + s.baseShearEx.toFixed(1) + "kN(" + s.baseShearWeightEx.toFixed(2) + "%)"
      ];
      if (_H.rsRes.is3D) {
        parts.push("V0y=" + s.baseShearEy.toFixed(1) + "kN(" + s.baseShearWeightEy.toFixed(2) + "%)");
      }
      el.textContent = (s.effMassOk ? "✔ " : "⚠ ") + parts.join(" · ");
    }

    function applyRsResult(res, opts, elapsedMs) {
      opts = opts || {};
      _H.rsRes = res;
      if (res && res.ok) {
        _H.dirtyFlags.spectrum = false;
        _H.rsRunMeta = opts._rsSnapshot || snapshotRsCfg(ensureOverallCfg());
        _H.rsRunMeta.inputSig = computeSpectrumInputSig();
        if (isFinite(elapsedMs)) { _H.lastComputeMeta = { text: "反应谱 " + Math.round(elapsedMs) + "ms", ms: elapsedMs }; }
        _H.extModalSpectrum = res.modalSpectrum;
        _H.rsOwnedModal = true;
        if (!_H.combosCustom && window.FrameLoadCases) { _H.ensureCombosUpToDate(true); }
        if (!opts.keepView && res.directions && res.directions.Ex) {
          if (!_H.D.viewCase || _H.D.viewCase === "ALL_SUM") { _H.D.viewCase = "SPEC:Ex"; }
        }
        _H.injectSpectrumIntoCaseAnas();
        if (!opts.skipViewRefresh) {
          _H.designKeep = true;
          _H.applyViewCaseFromCache();
        }
        if (_H.designRes) {
          evaluateOverallFromUI();
          updateDesignSummary();
        }
        if (!$("calcPane").classList.contains("hidden")) {
          if (_H.calcPaneMode === "spectrum") { openResponseSpectrumReport(true); }
          else if (_H.calcPaneMode === "overall") { openOverallReport(true); }
        }
      } else if (!opts.silent) {
        alert("反应谱分析失败：" + ((res && res.error) || "未知错误"));
      }
      _H.syncDirtyUI();
      updateRsSummary();
      refreshLoadCaseUI();
      return res;
    }

    function buildRsPayload(opts) {
      opts = opts || {};
      var cfg = ensureOverallCfg() || {};
      if (opts.method) { cfg.spectrumMethod = (String(opts.method).toUpperCase() === "SRSS") ? "SRSS" : "CQC"; }
      if (opts.seismicLevel) { cfg.seismicLevel = opts.seismicLevel; }
      if (opts.numModes != null && isFinite(opts.numModes)) { cfg.eigenCount = Math.max(1, Math.min(60, Math.round(Number(opts.numModes)))); }
      syncRsUI();
      _H.syncActiveCaseRefs();
      return {
        solverCtx: _H.collectSolverContext(),
        model: _H.model, memMat: _H.memMat, memSec: _H.memSec, memStiff: _H.memStiff,
        areaMat: _H.areaMat, areaSec: _H.areaSec, memDiv: _H.memDiv, areaDiv: _H.areaDiv,
        loadCaseStore: _H.loadCaseStore,
        overallCfg: cfg,
        method: cfg.spectrumMethod || "CQC",
        seismicLevel: cfg.seismicLevel || "frequent",
        numModes: cfg.eigenCount || 15,
        NSUB: _H.D.NSUB, AMESH: _H.D.AMESH, HMAX: _H.D.HMAX != null ? _H.D.HMAX : 1.0
      };
    }

    function runResponseSpectrumFromUI(opts) {
      opts = opts || {};
      if (!window.FrameResponseSpectrum || typeof FrameResponseSpectrum.run !== "function") {
        if (!opts.silent) { alert("缺少 response_spectrum.js，请确认文件与本页面同目录。"); }
        return null;
      }
      var t0 = Date.now();
      var payload = buildRsPayload(opts);
      var snap = snapshotRsCfg(payload.overallCfg);
      payload.solver = window.FrameSolver;
      var res = FrameResponseSpectrum.run(payload);
      return applyRsResult(res, Object.assign({}, opts, { _rsSnapshot: snap }), Date.now() - t0);
    }

    function runResponseSpectrumAsync(opts) {
      opts = opts || {};
      if (!window.FrameResponseSpectrum) {
        if (!opts.silent) { alert("缺少 response_spectrum.js，请确认文件与本页面同目录。"); }
        return Promise.resolve(null);
      }
      if (!window.FrameCompute || opts.sync) {
        return Promise.resolve(runResponseSpectrumFromUI(opts));
      }
      var myRev = _H.modelRev;
      var payload = buildRsPayload(opts);
      var snap = snapshotRsCfg(payload.overallCfg);
      return FrameCompute.run("responseSpectrum", payload, {
        slot: "spectrum",
        label: "振型分解反应谱 (" + payload.method + ")"
      }).then(function (pack) {
        if (myRev !== _H.modelRev) { return _H.rsRes; }
        return applyRsResult(pack && pack.result, Object.assign({}, opts, { _rsSnapshot: snap }), pack && pack.elapsedMs);
      }, function (err) {
        if (err && err.cancelled) { return _H.rsRes; }
        if (!opts.silent) { alert("反应谱分析失败：" + ((err && err.message) || err)); }
        return null;
      });
    }

    function previewModeShape(modeNum) {
      if (!_H.rsRes || !_H.rsRes.ok) {
        runResponseSpectrumFromUI({ silent: true, keepView: true });
        if (!_H.rsRes || !_H.rsRes.ok) { return null; }
      }
      var m = Math.max(1, Math.min(_H.rsRes.modes.length, parseInt(modeNum, 10) || 1));
      _H.D.viewCase = "MODE:" + m;
      _H.D.view = "disp";
      _H.D.menu = "result";
      _H.setMenu("result", true);
      _H.designKeep = true;
      _H.applyViewCaseFromCache();
      return _H.rsRes.modes[m - 1];
    }

    function previewSpectrumDirection(dirKey) {
      if (!_H.rsRes || !_H.rsRes.ok) {
        runResponseSpectrumFromUI({ silent: true, keepView: true });
        if (!_H.rsRes || !_H.rsRes.ok) { return null; }
      }
      var dk = (dirKey && _H.rsRes.directions && _H.rsRes.directions[dirKey]) ? dirKey : "Ex";
      _H.D.viewCase = "SPEC:" + dk;
      _H.D.view = "disp";
      _H.D.menu = "result";
      _H.setMenu("result", true);
      _H.designKeep = true;
      _H.applyViewCaseFromCache();
      return _H.rsRes.directions[dk];
    }

    function openResponseSpectrumReport(keepScroll) {
      if (!window.FrameResponseSpectrum) { alert("缺少 response_spectrum.js，请与本页面放在同一目录"); return; }
      if (_H.toolboxOpen) { _H.closeToolbox(); }
      if (!_H.rsRes || !_H.rsRes.ok) {
        runResponseSpectrumFromUI({ silent: false, keepView: true });
        if (!_H.rsRes || !_H.rsRes.ok) { return; }
      }
      _H.calcPaneMode = "spectrum";
      _H.currentCalcMid = null;
      _H.currentCalcSlab = null;
      var body = $("calcBody");
      var prevScroll = keepScroll ? body.scrollTop : 0;
      _H.lastCalcTitle = "振型分解反应谱分析报告（" + _H.rsRes.method + "法 · " + _H.rsRes.spectrum.levelLabel + " · " + _H.rsRes.summary.nModes + "阶）";
      _H.lastCalcMd = "";
      var cmpHtml = (_H.rsCrossCheck && window.FrameXara && FrameXara.renderCompareHtml) ? FrameXara.renderCompareHtml(_H.rsCrossCheck) : "";
      _H.lastCalcHtml = FrameResponseSpectrum.renderReportHtml(_H.rsRes, { isLight: !!_H.D.light, crossCheckHtml: cmpHtml });
      $("calcTitle").textContent = _H.lastCalcTitle;
      body.innerHTML = _H.lastCalcHtml;
      function downloadRsDoc(filename, content, mime) {
        var blob = new Blob(["\ufeff" + content], { type: mime });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click();
        setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100);
      }
      FrameResponseSpectrum.bindReportInteractions(body, {
        onMethodChange: function (newMethod) {
          _H.rsCrossCheck = null; _H.rsOsRes = null;
          if (window.FrameCompute) {
            runResponseSpectrumAsync({ method: newMethod, keepView: true }).then(function (r) {
              if (r && r.ok) { openResponseSpectrumReport(false); }
            });
          } else {
            runResponseSpectrumFromUI({ method: newMethod, keepView: true });
            openResponseSpectrumReport(false);
          }
        },
        onLevelChange: function (newLevel) {
          _H.rsCrossCheck = null; _H.rsOsRes = null;
          if (window.FrameCompute) {
            runResponseSpectrumAsync({ seismicLevel: newLevel, keepView: true }).then(function (r) {
              if (r && r.ok) { openResponseSpectrumReport(false); }
            });
          } else {
            runResponseSpectrumFromUI({ seismicLevel: newLevel, keepView: true });
            openResponseSpectrumReport(false);
          }
        },
        onPreviewMode: function (mNum) {
          previewModeShape(mNum);
        },
        onPreviewDir: function (dk) {
          previewSpectrumDirection(dk);
        },
        onExportHtml: function () {
          var doc = FrameResponseSpectrum.buildExportHtml(_H.rsRes, { asWord: false });
          downloadRsDoc("FrameLab_反应谱报告_" + _H.rsRes.method + ".html", doc, "text/html;charset=utf-8");
        },
        onExportWord: function () {
          var doc = FrameResponseSpectrum.buildExportHtml(_H.rsRes, { asWord: true });
          downloadRsDoc("FrameLab_反应谱报告_" + _H.rsRes.method + ".doc", doc, "application/msword;charset=utf-8");
        },
        onCopyText: function () {
          var txt = FrameResponseSpectrum.toYjkPlainText(_H.rsRes);
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(txt).then(function () { alert("已复制 YJK WZQ.OUT 风格反应谱文本报告到剪贴板。"); }, function () { alert(txt.slice(0, 1200)); });
          } else {
            try {
              var ta = document.createElement("textarea"); ta.value = txt; document.body.appendChild(ta); ta.select();
              document.execCommand("copy"); document.body.removeChild(ta);
              alert("已复制 YJK WZQ.OUT 风格反应谱文本报告到剪贴板。");
            } catch (eC) { alert("复制失败，请使用「导出 HTML / Word」。"); }
          }
        },
        onCrossCheck: function () {
          if (window.FrameXara && FrameXara.runSpectrumFromUI) {
            FrameXara.runSpectrumFromUI({}).catch(function () {});
          } else {
            alert("缺少 xara.js，请确认文件与本页面同目录。");
          }
        },
        onOpenOverall: function () {
          openOverallReport(false);
        }
      });
      $("calcPane").classList.remove("hidden");
      $("stagePanel").classList.add("split");
      if (keepScroll) { body.scrollTop = prevScroll; }
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }
      _H.draw();
    }


    // =========================================================================
    // 弹性特征值屈曲模态分析（与反应谱分析平齐的一级分析模块）
    // =========================================================================
    function getBucklingCfg() {
      var raw = _H.D.bucklingCfg || {};
      if (window.FrameBuckling && typeof FrameBuckling.normalizeCfg === "function") {
        return FrameBuckling.normalizeCfg(raw);
      }
      return Object.assign({
        numModes: 6, refMode: "single", refCaseKey: "AUTO_GRAVITY",
        localEnergyThresh: 0.65, selectedModes: [],
        imperfectionMode: "auto", imperfectionBase: "auto",
        imperfectionDenom: 300, imperfectionBidirectional: true
      }, raw);
    }

    function needsBucklingForDesign() {
      var cfg = _H.D.overallCfg || {};
      var inM = cfg.inPlaneMethod || "gb51022_a08";
      var outM = cfg.outPlaneMethod || "brace_spacing";
      if (inM === "buckling" || outM === "buckling_3d") { return true; }
      if (inM === "second_order_elastic" || inM === "direct_elastic") {
        var bcfg = getBucklingCfg();
        if (bcfg.imperfectionMode === "buckling_mode" || bcfg.imperfectionMode === "auto") { return true; }
      }
      return false;
    }

    function updateBuckleSummary() {
      var cfg = getBucklingCfg();
      var brief = $("buckle-cfg-brief");
      if (brief) {
        var refTxt = cfg.refMode === "all_uls" ? "多ULS扫描" : (cfg.refCaseKey === "AUTO_GRAVITY" ? "自动重力组合" : cfg.refCaseKey);
        var impTxt = cfg.imperfectionMode === "buckling_mode" ? "一致缺陷模态" : (cfg.imperfectionMode === "notional" ? "假想力" : "自动缺陷");
        brief.textContent = cfg.numModes + "阶 · " + refTxt + " · " + impTxt;
      }
      var badge = $("buckle-status-badge-ana");
      var box = $("buckle-summary-box");
      if (!_H.buckleRes) {
        if (badge) { badge.className = "rs-st-badge none"; badge.textContent = "未计算"; }
        if (box) { box.textContent = "尚未运行屈曲分析；点击上方工具栏「▶ 屈曲分析」求解 2D/3D 多阶屈曲系数 λcr 与失稳模态（联动计算长度/二阶/直接分析法）。"; }
        return;
      }
      if (!_H.buckleRes.ok) {
        if (badge) { badge.className = "rs-st-badge stale"; badge.textContent = "失败"; }
        if (box) { box.textContent = "✘ 屈曲分析失败：" + (_H.buckleRes.error || "求解未收敛"); }
        return;
      }
      var isStale = !!(_H.dirtyFlags && _H.dirtyFlags.buckling);
      if (badge) {
        badge.className = "rs-st-badge " + (isStale ? "stale" : "ok");
        badge.textContent = isStale ? "待重算" : "已计算";
      }
      if (box) {
        var gov = _H.buckleRes.modes && _H.buckleRes.modes[(_H.buckleRes.governingGlobalMode || 1) - 1];
        var lam = gov ? gov.lambdaCr : _H.buckleRes.governingLambdaCr;
        var st = (window.FrameBuckling && FrameBuckling.classifyStabilityByLambda)
          ? FrameBuckling.classifyStabilityByLambda(lam)
          : { label: "" };
        var parts = [
          (_H.buckleRes.is3D ? "3D" : "2D") + " · " + (_H.buckleRes.modes ? _H.buckleRes.modes.length : 0) + "阶",
          "整体控制 M" + (_H.buckleRes.governingGlobalMode || 1) + " λcr=" + (isFinite(lam) ? lam.toFixed(3) : "—"),
          st.label || "",
          "参考:" + (_H.buckleRes.refCaseLabel || _H.buckleRes.refCaseKey || "—")
        ];
        if (_H.buckleRes.localCount > 0) {
          parts.push("已识别局部模态 " + _H.buckleRes.localCount + " 阶");
        }
        box.textContent = (isFinite(lam) && lam >= 4.0 ? "✔ " : "⚠ ") + parts.filter(Boolean).join(" · ");
      }
    }

    function applyBuckleResult(res, opts, elapsedMs) {
      opts = opts || {};
      _H.buckleRes = res;
      if (res && res.ok) {
        if (_H.dirtyFlags) { _H.dirtyFlags.buckling = false; }
        _H.buckleRunMeta = { cfg: getBucklingCfg(), modelRev: _H.modelRev, time: Date.now() };
        if (isFinite(elapsedMs)) { _H.lastComputeMeta = { text: "屈曲 " + Math.round(elapsedMs) + "ms", ms: elapsedMs }; }
        refreshLoadCaseUI();
        if (!opts.keepView && !opts.skipViewRefresh) {
          var gm = res.governingGlobalMode || 1;
          _H.D.viewCase = "BUCKLE:" + gm;
          _H.D.view = "disp";
          if ($("view-lc-rib")) { $("view-lc-rib").value = _H.D.viewCase; }
          _H.applyViewCaseFromCache();
        }
      }
      updateBuckleSummary();
      _H.syncDirtyUI();
      if (!opts.skipViewRefresh) { _H.draw(); }
      if (!$("calcPane").classList.contains("hidden") && _H.calcPaneMode === "buckling") {
        openBucklingReport(true);
      }
      if (typeof _H.scheduleAutoSave === "function") { _H.scheduleAutoSave(); }
      return res;
    }

    function buildBucklingRunArgs(opts) {
      opts = opts || {};
      if (typeof _H.syncActiveCaseRefs === "function") { _H.syncActiveCaseRefs(); }
      _H.ensureCombosUpToDate(false);
      var useCaseAnas = (_H.caseAnas && Object.keys(_H.caseAnas).length) ? _H.caseAnas : (_H.ana ? { D: _H.ana } : {});
      var useCombos = (_H.loadCombos && _H.loadCombos.length) ? _H.loadCombos
        : (window.FrameLoadCases ? FrameLoadCases.generateCombos(Object.keys(useCaseAnas), _H.D.loadCode || "GB55001") : []);
      var cfg = Object.assign({}, getBucklingCfg(), opts.cfgOverride || {});
      return {
        model: _H.model,
        dim: _H.D.dim || "2d",
        loadCaseStore: _H.loadCaseStore,
        caseAnas: useCaseAnas,
        combos: useCombos,
        memReleases: (typeof _H.memReleases !== "undefined") ? _H.memReleases : {},
        memMat: _H.memMat,
        memSec: _H.memSec,
        memStiff: _H.memStiff,
        memEcc: _H.memEcc,
        stiffMods: _H.stiffMods,
        memMods: _H.memMods,
        soilM: _H.soilM,
        areaMat: _H.areaMat,
        areaSec: _H.areaSec,
        memDiv: _H.memDiv,
        areaDiv: _H.areaDiv,
        rigidDiaphragm: _H.D.rigidDiaphragm,
        NSUB: _H.D.NSUB,
        AMESH: _H.D.AMESH,
        HMAX: _H.D.HMAX != null ? _H.D.HMAX : 1.0,
        autoSelfWeight: !!_H.D.autoSelfWeight,
        autoSlabSelfWeight: !!(_H.D.modelMode === "yjk" && _H.yjkProject ? _H.yjkProject.autoSlabSelfWeight : _H.D.autoSlabSelfWeight),
        cfg: cfg
      };
    }

    function runBucklingFromUI(opts) {
      opts = opts || {};
      if (!window.FrameBuckling) {
        if (!opts.silent) { alert("缺少 buckling_analysis.js，请与本页面放在同一目录"); }
        return null;
      }
      if (_H.dirtyFlags.static || !_H.ana || !_H.ana.ok) {
        _H.designKeep = true;
        _H.rebuild({ sync: true, skipAutoChain: true });
      }
      if (!_H.ana || !_H.ana.ok) {
        if (!opts.silent) { alert("静力模型不稳定，无法运行屈曲分析"); }
        return null;
      }
      var t0 = performance.now();
      var res = FrameBuckling.run(buildBucklingRunArgs(opts));
      var dt = performance.now() - t0;
      _H.buckleOsRes = null; _H.buckleCrossCheck = null;
      return applyBuckleResult(res, opts, dt);
    }

    function runBucklingAsync(opts) {
      opts = opts || {};
      if (!window.FrameBuckling) {
        if (!opts.silent) { alert("缺少 buckling_analysis.js，请与本页面放在同一目录"); }
        return Promise.resolve(null);
      }
      if (!window.FrameCompute || opts.sync) {
        return Promise.resolve(runBucklingFromUI(opts));
      }
      var prepPromise = (_H.dirtyFlags.static || !_H.ana || !_H.ana.ok || !_H.caseAnas || !Object.keys(_H.caseAnas).length)
        ? _H.rebuildAsync({ skipAutoChain: true })
        : Promise.resolve(_H.ana);
      return prepPromise.then(function () {
        if (!_H.ana || !_H.ana.ok) {
          if (!opts.silent) { alert("静力模型不稳定，无法运行屈曲分析"); }
          return null;
        }
        var myRev = _H.modelRev;
        var t0 = performance.now();
        var args = buildBucklingRunArgs(opts);
        return FrameCompute.run("bucklingAnalysis", args, {
          slot: "buckling",
          label: "弹性特征值屈曲模态分析"
        }).then(function (pack) {
          if (myRev !== _H.modelRev) { return null; }
          _H.buckleOsRes = null; _H.buckleCrossCheck = null;
          var res = (pack && pack.result !== undefined) ? pack.result : pack;
          var dt = (pack && isFinite(pack.elapsedMs)) ? pack.elapsedMs : (performance.now() - t0);
          return applyBuckleResult(res, opts, dt);
        }).catch(function (err) {
          if (err && err.cancelled) { return null; }
          if (!opts.silent) { alert("屈曲分析失败：" + (err && err.message ? err.message : err)); }
          return null;
        });
      });
    }

    function previewBuckleMode(modeNum) {
      if (!_H.buckleRes || !_H.buckleRes.ok) {
        runBucklingFromUI({ silent: true, keepView: true });
        if (!_H.buckleRes || !_H.buckleRes.ok) { return null; }
      }
      var m = Math.max(1, Math.min(_H.buckleRes.modes.length, parseInt(modeNum, 10) || 1));
      _H.D.viewCase = "BUCKLE:" + m;
      _H.D.view = "disp";
      _H.D.menu = "result";
      _H.setMenu("result", true);
      if ($("view-lc-rib")) { $("view-lc-rib").value = _H.D.viewCase; }
      _H.designKeep = true;
      _H.applyViewCaseFromCache();
      return _H.buckleRes.modes[m - 1];
    }

    function openBucklingReport(keepScroll) {
      if (!window.FrameBuckling) { alert("缺少 buckling_analysis.js，请与本页面放在同一目录"); return; }
      if (_H.toolboxOpen) { _H.closeToolbox(); }
      if (!_H.buckleRes || !_H.buckleRes.ok) {
        runBucklingFromUI({ silent: false, keepView: true });
        if (!_H.buckleRes || !_H.buckleRes.ok) { return; }
      }
      _H.calcPaneMode = "buckling";
      _H.currentCalcMid = null;
      _H.currentCalcSlab = null;
      var body = $("calcBody");
      var prevScroll = keepScroll ? body.scrollTop : 0;
      var nModes = _H.buckleRes.modes ? _H.buckleRes.modes.length : 0;
      _H.lastCalcTitle = "弹性特征值屈曲模态分析报告（" + (_H.buckleRes.is3D ? "3D" : "2D") + " · " + nModes + "阶 · " + (_H.buckleRes.refCaseLabel || _H.buckleRes.refCaseKey || "") + "）";
      _H.lastCalcMd = "";
      var cmpHtml = (_H.buckleCrossCheck && window.FrameXara && FrameXara.renderBucklingCompareHtml)
        ? FrameXara.renderBucklingCompareHtml(_H.buckleCrossCheck) : "";
      _H.lastCalcHtml = FrameBuckling.renderReportHtml(_H.buckleRes, { isLight: !!_H.D.light, interactive: true, crossCheckHtml: cmpHtml });
      $("calcTitle").textContent = _H.lastCalcTitle;
      body.innerHTML = _H.lastCalcHtml;
      var btns = body.querySelectorAll(".bk-preview-btn");
      btns.forEach(function (btn) {
        btn.addEventListener("click", function () {
          var m = parseInt(btn.getAttribute("data-bk-preview") || btn.getAttribute("data-bk-mode"), 10) || 1;
          previewBuckleMode(m);
        });
      });
      var modeChks = body.querySelectorAll(".bk-mode-sel");
      modeChks.forEach(function (chk) {
        chk.addEventListener("change", function () {
          var selList = [];
          body.querySelectorAll(".bk-mode-sel").forEach(function (c) {
            if (c.checked) {
              var mn = parseInt(c.getAttribute("data-bk-mode"), 10);
              if (mn >= 1) { selList.push(mn); }
            }
          });
          if (_H.buckleRes && _H.buckleRes.ok) {
            _H.buckleRes.selectedModes = selList;
            if (selList.length) {
              _H.buckleRes.governingGlobalMode = selList[0];
              var gObj = _H.buckleRes.modes[selList[0] - 1];
              if (gObj) { _H.buckleRes.governingLambdaCr = gObj.lambdaCr; }
            }
            if (!_H.D.bucklingCfg) { _H.D.bucklingCfg = getBucklingCfg(); }
            _H.D.bucklingCfg.selectedModes = selList;
            updateBuckleSummary();
          }
        });
      });
      var btnXara = body.querySelector("#bk-run-xara-btn");
      if (btnXara && window.FrameXara && typeof FrameXara.runBucklingFromUI === "function") {
        btnXara.addEventListener("click", function () { FrameXara.runBucklingFromUI(); });
      }
      $("calcPane").classList.remove("hidden");
      if (keepScroll) { body.scrollTop = prevScroll; } else { body.scrollTop = 0; }
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }
    }

    function previewGlobalImperfection(modeNum, sign) {
      if (!_H.buckleRes || !_H.buckleRes.ok) {
        runBucklingFromUI({ silent: true, keepView: true });
        if (!_H.buckleRes || !_H.buckleRes.ok) { return null; }
      }
      var m = Math.max(1, Math.min(_H.buckleRes.modes.length, parseInt(modeNum, 10) || _H.buckleRes.governingGlobalMode || 1));
      var sTag = (sign === "neg" || sign === "-" || Number(sign) < 0) ? "neg" : "pos";
      _H.D.viewCase = "IMPERF:" + m + ":" + sTag;
      _H.D.view = "disp";
      _H.D.showDispVals = true;
      if (!(_H.D.dispScale > 5)) {
        _H.D.dispScale = 20;
        if ($("s-dispScale")) { $("s-dispScale").value = "20"; }
        if ($("v-dispScale")) { $("v-dispScale").textContent = "×20"; }
      }
      _H.D.menu = "result";
      _H.setMenu("result", true);
      if (_H.D.dim === "3d") {
        var btnPersp = document.querySelector('#mainViewSwitch button[data-vswitch="persp"]');
        if (btnPersp && !btnPersp.classList.contains("on")) { btnPersp.click(); }
      }
      if ($("f-dispvals")) { $("f-dispvals").checked = true; }
      if ($("view-lc-rib")) { $("view-lc-rib").value = _H.D.viewCase; }
      _H.designKeep = true;
      _H.applyViewCaseFromCache();
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }
      return _H.buckleRes.modes[m - 1];
    }

    function openStabilityAuditReport(keepScroll) {
      if (!window.FrameCalcBook || typeof FrameCalcBook.renderStabilityAuditHtml !== "function") {
        alert("缺少 calcbook.js 中的稳定校验书渲染函数");
        return;
      }
      if (_H.toolboxOpen) { _H.closeToolbox(); }
      if (!_H.designRes || _H.dirtyFlags.design) {
        runDesignFromUI();
        if (!_H.designRes) { return; }
      }
      _H.calcPaneMode = "stability_audit";
      _H.currentCalcMid = null;
      _H.currentCalcSlab = null;
      var body = $("calcBody");
      var prevScroll = keepScroll ? body.scrollTop : 0;
      var mthMap = {
        buckling: "特征值屈曲法",
        second_order_elastic: "二阶弹性法 §5.4",
        direct_elastic: "二阶直接分析法 §5.5",
        gb51022_a08: "门刚附录 A.0.8",
        gb51022_a: "门刚附录 A"
      };
      var mthLabel = mthMap[_H.designRes.inPlaneMethod] || _H.designRes.inPlaneMethod || "钢结构稳定";
      _H.lastCalcTitle = "钢结构稳定计算中间过程与手工校验书（" + mthLabel + "）";
      _H.lastCalcMd = "";
      _H.lastCalcHtml = FrameCalcBook.renderStabilityAuditHtml({
        model: _H.model,
        designRes: _H.designRes,
        buckleRes: _H.buckleRes,
        memMat: _H.memMat,
        memSec: _H.memSec,
        overallCfg: _H.D.overallCfg,
        autoWindStories: (_H.D.autoWindMeta && Array.isArray(_H.D.autoWindMeta.stories)) ? _H.D.autoWindMeta.stories : [],
        isLight: !!_H.D.light
      });
      $("calcTitle").textContent = _H.lastCalcTitle;
      body.innerHTML = _H.lastCalcHtml;
      body.querySelectorAll("[data-imp-preview]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var modeN = parseInt(btn.getAttribute("data-imp-mode"), 10) || 1;
          var sgn = btn.getAttribute("data-imp-preview") || "pos";
          previewGlobalImperfection(modeN, sgn);
        });
      });
      body.querySelectorAll("[data-stab-mid]").forEach(function (a) {
        a.addEventListener("click", function () {
          var mid = parseInt(a.getAttribute("data-stab-mid"), 10);
          if (mid && _H.designRes && _H.designRes.members && _H.designRes.members[mid]) {
            _H.selNodes = {}; _H.selMembers = {}; _H.selAreas = {};
            _H.selMembers[mid] = true;
            renderCalcBookForMember(mid, false);
            _H.draw();
          }
        });
      });
      $("calcPane").classList.remove("hidden");
      if (keepScroll) { body.scrollTop = prevScroll; } else { body.scrollTop = 0; }
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }
    }

    function openBuckleCfgModal() {
      var modal = $("buckleCfgModal");
      if (!modal) { return; }
      var cfg = getBucklingCfg();
      if ($("bk-cfg-nmodes")) { $("bk-cfg-nmodes").value = String(cfg.numModes); }
      if ($("bk-cfg-refmode")) { $("bk-cfg-refmode").value = cfg.refMode || "single"; }
      if ($("bk-cfg-locthresh")) { $("bk-cfg-locthresh").value = String(cfg.localEnergyThresh); }
      if ($("bk-cfg-impmode")) { $("bk-cfg-impmode").value = cfg.imperfectionMode || "auto"; }
      if ($("bk-cfg-impbase")) { $("bk-cfg-impbase").value = cfg.imperfectionBase || "auto"; }
      if ($("bk-cfg-impdenom")) { $("bk-cfg-impdenom").value = String(cfg.imperfectionDenom || 300); }
      if ($("bk-cfg-bidir")) { $("bk-cfg-bidir").checked = cfg.imperfectionBidirectional !== false; }
      // 填充参考荷载下拉选项（ULS 组合 + 基础工况）
      var sel = $("bk-cfg-refcase");
      if (sel) {
        _H.ensureCombosUpToDate(false);
        var html = '<option value="AUTO_GRAVITY">自动选取重力控制 ULS 组合</option>';
        (_H.loadCombos || []).forEach(function (c) {
          if (c.enabled === false) { return; }
          html += '<option value="COMBO:' + c.id + '">' + c.id + ' (' + c.category + '): ' + c.formula + '</option>';
        });
        var cids = Object.keys(_H.caseAnas || {});
        cids.forEach(function (cid) {
          html += '<option value="CASE:' + cid + '">单工况 ' + cid + '</option>';
        });
        sel.innerHTML = html;
        sel.value = cfg.refCaseKey || "AUTO_GRAVITY";
        if (sel.value !== (cfg.refCaseKey || "AUTO_GRAVITY")) { sel.value = "AUTO_GRAVITY"; }
      }
      var row = $("bk-cfg-refcase-row");
      if (row) { row.style.display = (cfg.refMode === "all_uls") ? "none" : ""; }
      modal.classList.remove("hidden");
    }

    function closeBuckleCfgModal() {
      var modal = $("buckleCfgModal");
      if (modal) { modal.classList.add("hidden"); }
    }

    function saveBuckleCfgFromModal() {
      var next = {
        numModes: Math.max(1, Math.min(30, parseInt(($("bk-cfg-nmodes") && $("bk-cfg-nmodes").value) || "6", 10) || 6)),
        refMode: ($("bk-cfg-refmode") && $("bk-cfg-refmode").value) || "single",
        refCaseKey: ($("bk-cfg-refcase") && $("bk-cfg-refcase").value) || "AUTO_GRAVITY",
        localEnergyThresh: Math.max(0.3, Math.min(0.98, parseFloat(($("bk-cfg-locthresh") && $("bk-cfg-locthresh").value) || "0.65") || 0.65)),
        imperfectionMode: ($("bk-cfg-impmode") && $("bk-cfg-impmode").value) || "auto",
        imperfectionBase: ($("bk-cfg-impbase") && $("bk-cfg-impbase").value) || "auto",
        imperfectionDenom: Math.max(50, Math.min(2000, parseInt(($("bk-cfg-impdenom") && $("bk-cfg-impdenom").value) || "300", 10) || 300)),
        imperfectionBidirectional: !!($("bk-cfg-bidir") && $("bk-cfg-bidir").checked)
      };
      _H.D.bucklingCfg = window.FrameBuckling ? FrameBuckling.normalizeCfg(next) : next;
      if (_H.dirtyFlags) { _H.dirtyFlags.buckling = true; }
      updateBuckleSummary();
      _H.syncDirtyUI();
      if (typeof _H.scheduleAutoSave === "function") { _H.scheduleAutoSave(); }
      return _H.D.bucklingCfg;
    }

    var _staleBuckleResolver = null;
    function resolveStaleBucklingModal(choice) {
      var modal = $("staleBucklingModal");
      if (modal) { modal.classList.add("hidden"); }
      if (_staleBuckleResolver) {
        var r = _staleBuckleResolver;
        _staleBuckleResolver = null;
        r(choice);
      }
    }

    function promptStaleBucklingIfNeeded(opts) {
      opts = opts || {};
      if (opts.silent || opts.skipBucklePrompt || !needsBucklingForDesign()) {
        return Promise.resolve("continue");
      }
      var hasValid = !!(_H.buckleRes && _H.buckleRes.ok && !(_H.dirtyFlags && _H.dirtyFlags.buckling));
      if (hasValid) { return Promise.resolve("continue"); }
      var modal = $("staleBucklingModal");
      if (!modal) { return Promise.resolve("recalc"); }
      var msg = $("staleBuckleMsg");
      if (msg) {
        msg.textContent = (!_H.buckleRes || !_H.buckleRes.ok)
          ? "当前钢结构稳定分析方法（屈曲反算法或一致缺陷模态法）依赖屈曲模态结果，但尚未运行屈曲分析。建议先计算屈曲模态再执行设计。"
          : "模型或屈曲参数已修改，当前屈曲模态缓存已过期。建议先重算屈曲模态再执行设计。";
      }
      modal.classList.remove("hidden");
      return new Promise(function (resolve) { _staleBuckleResolver = resolve; });
    }

    function evaluateOverallFromUI() {
      if (!window.FrameOverallReport || !_H.designRes) { _H.overallRes = null; return null; }
      readOverallCfgFromUI();
      var useCaseAnas = (_H.caseAnas && Object.keys(_H.caseAnas).length) ? _H.caseAnas : (_H.ana ? { D: _H.ana } : {});
      var lbInfo = null;
      if (window.FrameModelCheck && typeof FrameModelCheck.buildLoadStats === "function") {
        try {
          var staticAnaForLb = (useCaseAnas.D && useCaseAnas.D.ok && useCaseAnas.D.reactions &&
            (useCaseAnas.D.reactions.rz != null || useCaseAnas.D.reactions.rx != null)) ? useCaseAnas.D : _H.ana;
          var lsTmp = FrameModelCheck.buildLoadStats({ model: _H.model, memMat: _H.memMat, memSec: _H.memSec, areaMat: _H.areaMat, areaSec: _H.areaSec, loadCaseStore: _H.loadCaseStore, ana: staticAnaForLb, autoSelfWeight: !!_H.D.autoSelfWeight, yjkProject: _H.yjkProject, dim: _H.D.dim || "2d" });
          if (lsTmp && lsTmp.balance && lsTmp.balance.available) { lbInfo = lsTmp.balance; }
        } catch (eLb) {}
      }
      _H.overallRes = FrameOverallReport.evaluate({
        model: _H.model, memMat: _H.memMat, memSec: _H.memSec,
        areaMat: _H.areaMat, areaSec: _H.areaSec,
        ana: _H.ana, caseAnas: useCaseAnas, loadCaseStore: _H.loadCaseStore,
        combos: (_H.designRes && _H.designRes.combos) || _H.loadCombos,
        designRes: _H.designRes, overallCfg: _H.D.overallCfg,
        modalSpectrum: _H.extModalSpectrum,
        buckleRes: _H.buckleRes,
        loadBalance: lbInfo,
        dim: _H.D.dim || "2d", autoSelfWeight: !!_H.D.autoSelfWeight
      });
      return _H.overallRes;
    }

    function runDesignFromUI() {
      if (!window.FrameDesign) { alert("缺少 design.js，请与本页面放在同一目录"); return; }
      if (!_H.ana || !_H.ana.ok) { alert("结构不稳定/机构，无法进行设计"); return; }
      _H.ensureCombosUpToDate(false);
      readOverallCfgFromUI();
      var useCaseAnas = (_H.caseAnas && Object.keys(_H.caseAnas).length) ? _H.caseAnas : { D: _H.ana };
      var useCombos = (_H.loadCombos && _H.loadCombos.length) ? _H.loadCombos
        : (window.FrameLoadCases ? FrameLoadCases.generateCombos(Object.keys(useCaseAnas), _H.D.loadCode || "GB55001") : null);

      var secForces = {};
      _H.model.members.forEach(function (m) {
        if (m.L == null) { return; }
        try {
          secForces[m.id] = [_H.sampleMember(m.id, 0), _H.sampleMember(m.id, m.L / 2), _H.sampleMember(m.id, m.L)];
        } catch (e) { secForces[m.id] = null; }
      });
      _H.designRes = window.FrameDesign.runDesign({
        model: _H.model, memMat: _H.memMat, memSec: _H.memSec, memRebar: _H.memRebar,
        areaMat: _H.areaMat, areaSec: _H.areaSec, areaRebar: _H.areaRebar,
        memDesignKind: _H.memDesignKind, memDesignOverrides: _H.memDesignOverrides,
        loadCaseStore: _H.loadCaseStore, caseAnas: useCaseAnas, combos: useCombos,
        autoSlabSelfWeight: !!(_H.D.modelMode === "yjk" && _H.yjkProject ? _H.yjkProject.autoSlabSelfWeight : _H.D.autoSlabSelfWeight),
        ana: _H.ana, codeConc: _H.D.designConc, codeSteel: _H.D.designSteel,
        envId: _H.D.designEnv || "1", seismicId: _H.D.designSeismic || "none",
        enableSeismicAdj: _H.D.enableSeismicAdj !== false,
        beamNegFactor: _H.D.beamNegFactor != null ? _H.D.beamNegFactor : 0.85,
        beamCover: (_H.D.overallCfg && _H.D.overallCfg.beamCover != null) ? Number(_H.D.overallCfg.beamCover) : undefined,
        colCover: (_H.D.overallCfg && _H.D.overallCfg.colCover != null) ? Number(_H.D.overallCfg.colCover) : undefined,
        minBarDia: (_H.D.overallCfg && _H.D.overallCfg.minBarDia != null) ? Number(_H.D.overallCfg.minBarDia) : undefined,
        maxBarDia: (_H.D.overallCfg && _H.D.overallCfg.maxBarDia != null) ? Number(_H.D.overallCfg.maxBarDia) : undefined,
        slsControlRebar: !(_H.D.overallCfg && _H.D.overallCfg.slsControlRebar === false),
        beamMaxRho: (_H.D.overallCfg && _H.D.overallCfg.beamMaxRho != null) ? Number(_H.D.overallCfg.beamMaxRho) : undefined,
        crackLim: (_H.D.overallCfg && _H.D.overallCfg.crackLim != null) ? Number(_H.D.overallCfg.crackLim) : undefined,
        pingfaBotContMode: (_H.D.overallCfg && _H.D.overallCfg.pingfaBotContMode) || "both",
        pingfaAllowMixedDia: !(_H.D.overallCfg && _H.D.overallCfg.pingfaAllowMixedDia === false),
        pingfaMaxDiaStep: (_H.D.overallCfg && _H.D.overallCfg.pingfaMaxDiaStep != null) ? Number(_H.D.overallCfg.pingfaMaxDiaStep) : 2,
        pingfaMergeSupport: !(_H.D.overallCfg && _H.D.overallCfg.pingfaMergeSupport === false),
        pingfaErectDia: (_H.D.overallCfg && _H.D.overallCfg.pingfaErectDia != null) ? Number(_H.D.overallCfg.pingfaErectDia) : 12,
        pingfaWaistAuto: !(_H.D.overallCfg && _H.D.overallCfg.pingfaWaistAuto === false),
        pingfaColDiaLimit: !(_H.D.overallCfg && _H.D.overallCfg.pingfaColDiaLimit === false),
        pingfaBotCutoff: !!(_H.D.overallCfg && _H.D.overallCfg.pingfaBotCutoff),
        pingfaMergeEnable: !(_H.D.overallCfg && _H.D.overallCfg.pingfaMergeEnable === false),
        pingfaMergeFactor: (_H.D.overallCfg && _H.D.overallCfg.pingfaMergeFactor != null) ? Number(_H.D.overallCfg.pingfaMergeFactor) : 0.15,
        pingfaMergeSpanTol: (_H.D.overallCfg && _H.D.overallCfg.pingfaMergeSpanTol != null) ? Number(_H.D.overallCfg.pingfaMergeSpanTol) : 0.20,
        pingfaMergeCompactDup: !(_H.D.overallCfg && _H.D.overallCfg.pingfaMergeCompactDup === false),
        liveColReduce: !!(_H.D.overallCfg && _H.D.overallCfg.liveColReduce),
        v02qAdj: !!(_H.D.overallCfg && _H.D.overallCfg.v02qAdj),
        structSys: (_H.D.overallCfg && _H.D.overallCfg.structSys) || "frame",
        steelSwayMode: (_H.D.overallCfg && _H.D.overallCfg.steelSwayMode) || "sway",
        inPlaneMethod: (_H.D.overallCfg && _H.D.overallCfg.inPlaneMethod) || "gb51022_a08",
        outPlaneMethod: (_H.D.overallCfg && _H.D.overallCfg.outPlaneMethod) || "brace_spacing",
        damProtocol: (_H.D.overallCfg && _H.D.overallCfg.damProtocol) || "gb50017_table522",
        damEiFactor: (_H.D.overallCfg && _H.D.overallCfg.damEiFactor != null) ? Number(_H.D.overallCfg.damEiFactor) : undefined,
        damEaFactor: (_H.D.overallCfg && _H.D.overallCfg.damEaFactor != null) ? Number(_H.D.overallCfg.damEaFactor) : undefined,
        damUseTauB: !!(_H.D.overallCfg && _H.D.overallCfg.damUseTauB),
        damNsubMin: (_H.D.overallCfg && _H.D.overallCfg.damNsubMin != null) ? Number(_H.D.overallCfg.damNsubMin) : undefined,
        pDeltaMaxIter: (_H.D.overallCfg && _H.D.overallCfg.pDeltaMaxIter != null) ? Number(_H.D.overallCfg.pDeltaMaxIter) : undefined,
        pDeltaTol: (_H.D.overallCfg && _H.D.overallCfg.pDeltaTol != null) ? Number(_H.D.overallCfg.pDeltaTol) : undefined,
        dim: _H.D.dim || "2d",
        autoSelfWeight: !!_H.D.autoSelfWeight,
        overallCfg: _H.D.overallCfg,
        memReleases: (typeof _H.memReleases !== "undefined") ? _H.memReleases : {},
        buckleRes: _H.buckleRes,
        bucklingCfg: getBucklingCfg(),
        secForces: secForces
      });
      _H.dirtyFlags.design = false;
      if (!_H._autoChainRunning && !_H._manualExecRunning) {
        _H.lastExecSource = "manual";
        _H.lastExecRev = _H.modelRev;
      }
      _H.syncDirtyUI();
      evaluateOverallFromUI();
      updateDesignSummary();
      updateDesignBrief();
      if (!$("calcPane").classList.contains("hidden")) {
        if (_H.calcPaneMode === "overall") { openOverallReport(true); }
        else if (_H.calcPaneMode === "stability_audit") { openStabilityAuditReport(true); }
        else if (_H.calcPaneMode === "slab" && _H.currentCalcSlab) { renderCalcBookForSlab(_H.currentCalcSlab, true); }
        else if (_H.currentCalcMid != null && _H.designRes.members[_H.currentCalcMid]) { renderCalcBookForMember(_H.currentCalcMid, true); }
      }
      _H.draw();
      if (typeof _H.scheduleAutoSave === "function") { _H.scheduleAutoSave(); }
    }

    function runDesignAsync(opts) {
      opts = opts || {};
      if (!window.FrameDesign) { alert("缺少 design.js，请与本页面放在同一目录"); return Promise.resolve(null); }
      if (!window.FrameCompute || opts.sync) {
        if (!opts.skipStaticPrep && (_H.dirtyFlags.static || !_H.ana || !_H.ana.ok)) { _H.designKeep = true; _H.rebuild({ sync: true, skipAutoChain: true }); }
        runDesignFromUI();
        return Promise.resolve(_H.designRes);
      }
      var prepPromise = (!opts.skipStaticPrep && (_H.dirtyFlags.static || !_H.ana || !_H.ana.ok || !_H.caseAnas || !Object.keys(_H.caseAnas).length))
        ? _H.rebuildAsync({ skipAutoChain: true })
        : Promise.resolve(_H.ana);
      return prepPromise.then(function () {
        if (!_H.ana || !_H.ana.ok) {
          if (!opts.silent) { alert("结构不稳定/机构，无法进行设计"); }
          return null;
        }
        var myRev = _H.modelRev;
        _H.ensureCombosUpToDate(false);
        readOverallCfgFromUI();
        var useCaseAnas = (_H.caseAnas && Object.keys(_H.caseAnas).length) ? _H.caseAnas : { D: _H.ana };
        var useCombos = (_H.loadCombos && _H.loadCombos.length) ? _H.loadCombos
          : (window.FrameLoadCases ? FrameLoadCases.generateCombos(Object.keys(useCaseAnas), _H.D.loadCode || "GB55001") : null);
        var secForces = {};
        _H.model.members.forEach(function (m) {
          if (m.L == null) { return; }
          try { secForces[m.id] = [_H.sampleMember(m.id, 0), _H.sampleMember(m.id, m.L / 2), _H.sampleMember(m.id, m.L)]; }
          catch (e) { secForces[m.id] = null; }
        });
        var designArgs = {
          model: _H.model, memMat: _H.memMat, memSec: _H.memSec, memRebar: _H.memRebar,
          areaMat: _H.areaMat, areaSec: _H.areaSec, areaRebar: _H.areaRebar,
          memDesignKind: _H.memDesignKind, memDesignOverrides: _H.memDesignOverrides,
          loadCaseStore: _H.loadCaseStore, caseAnas: useCaseAnas, combos: useCombos,
          autoSlabSelfWeight: !!(_H.D.modelMode === "yjk" && _H.yjkProject ? _H.yjkProject.autoSlabSelfWeight : _H.D.autoSlabSelfWeight),
          ana: _H.ana, codeConc: _H.D.designConc, codeSteel: _H.D.designSteel,
          envId: _H.D.designEnv || "1", seismicId: _H.D.designSeismic || "none",
          enableSeismicAdj: _H.D.enableSeismicAdj !== false,
          beamNegFactor: _H.D.beamNegFactor != null ? _H.D.beamNegFactor : 0.85,
          beamCover: (_H.D.overallCfg && _H.D.overallCfg.beamCover != null) ? Number(_H.D.overallCfg.beamCover) : undefined,
          colCover: (_H.D.overallCfg && _H.D.overallCfg.colCover != null) ? Number(_H.D.overallCfg.colCover) : undefined,
          minBarDia: (_H.D.overallCfg && _H.D.overallCfg.minBarDia != null) ? Number(_H.D.overallCfg.minBarDia) : undefined,
          maxBarDia: (_H.D.overallCfg && _H.D.overallCfg.maxBarDia != null) ? Number(_H.D.overallCfg.maxBarDia) : undefined,
          slsControlRebar: !(_H.D.overallCfg && _H.D.overallCfg.slsControlRebar === false),
          beamMaxRho: (_H.D.overallCfg && _H.D.overallCfg.beamMaxRho != null) ? Number(_H.D.overallCfg.beamMaxRho) : undefined,
          crackLim: (_H.D.overallCfg && _H.D.overallCfg.crackLim != null) ? Number(_H.D.overallCfg.crackLim) : undefined,
          pingfaBotContMode: (_H.D.overallCfg && _H.D.overallCfg.pingfaBotContMode) || "both",
          pingfaAllowMixedDia: !(_H.D.overallCfg && _H.D.overallCfg.pingfaAllowMixedDia === false),
          pingfaMaxDiaStep: (_H.D.overallCfg && _H.D.overallCfg.pingfaMaxDiaStep != null) ? Number(_H.D.overallCfg.pingfaMaxDiaStep) : 2,
          pingfaMergeSupport: !(_H.D.overallCfg && _H.D.overallCfg.pingfaMergeSupport === false),
          pingfaErectDia: (_H.D.overallCfg && _H.D.overallCfg.pingfaErectDia != null) ? Number(_H.D.overallCfg.pingfaErectDia) : 12,
          pingfaWaistAuto: !(_H.D.overallCfg && _H.D.overallCfg.pingfaWaistAuto === false),
          pingfaColDiaLimit: !(_H.D.overallCfg && _H.D.overallCfg.pingfaColDiaLimit === false),
          pingfaBotCutoff: !!(_H.D.overallCfg && _H.D.overallCfg.pingfaBotCutoff),
          pingfaMergeEnable: !(_H.D.overallCfg && _H.D.overallCfg.pingfaMergeEnable === false),
          pingfaMergeFactor: (_H.D.overallCfg && _H.D.overallCfg.pingfaMergeFactor != null) ? Number(_H.D.overallCfg.pingfaMergeFactor) : 0.15,
          pingfaMergeSpanTol: (_H.D.overallCfg && _H.D.overallCfg.pingfaMergeSpanTol != null) ? Number(_H.D.overallCfg.pingfaMergeSpanTol) : 0.20,
          pingfaMergeCompactDup: !(_H.D.overallCfg && _H.D.overallCfg.pingfaMergeCompactDup === false),
          liveColReduce: !!(_H.D.overallCfg && _H.D.overallCfg.liveColReduce),
          v02qAdj: !!(_H.D.overallCfg && _H.D.overallCfg.v02qAdj),
          structSys: (_H.D.overallCfg && _H.D.overallCfg.structSys) || "frame",
          steelSwayMode: (_H.D.overallCfg && _H.D.overallCfg.steelSwayMode) || "sway",
        inPlaneMethod: (_H.D.overallCfg && _H.D.overallCfg.inPlaneMethod) || "gb51022_a08",
        outPlaneMethod: (_H.D.overallCfg && _H.D.overallCfg.outPlaneMethod) || "brace_spacing",
        damProtocol: (_H.D.overallCfg && _H.D.overallCfg.damProtocol) || "gb50017_table522",
        damEiFactor: (_H.D.overallCfg && _H.D.overallCfg.damEiFactor != null) ? Number(_H.D.overallCfg.damEiFactor) : undefined,
        damEaFactor: (_H.D.overallCfg && _H.D.overallCfg.damEaFactor != null) ? Number(_H.D.overallCfg.damEaFactor) : undefined,
        damUseTauB: !!(_H.D.overallCfg && _H.D.overallCfg.damUseTauB),
        damNsubMin: (_H.D.overallCfg && _H.D.overallCfg.damNsubMin != null) ? Number(_H.D.overallCfg.damNsubMin) : undefined,
        pDeltaMaxIter: (_H.D.overallCfg && _H.D.overallCfg.pDeltaMaxIter != null) ? Number(_H.D.overallCfg.pDeltaMaxIter) : undefined,
        pDeltaTol: (_H.D.overallCfg && _H.D.overallCfg.pDeltaTol != null) ? Number(_H.D.overallCfg.pDeltaTol) : undefined,
        dim: _H.D.dim || "2d",
        autoSelfWeight: !!_H.D.autoSelfWeight,
        overallCfg: _H.D.overallCfg,
        memReleases: (typeof _H.memReleases !== "undefined") ? _H.memReleases : {},
          buckleRes: _H.buckleRes,
          bucklingCfg: getBucklingCfg(),
          secForces: secForces
        };
        var overallArgs = window.FrameOverallReport ? {
          model: _H.model, memMat: _H.memMat, memSec: _H.memSec,
          areaMat: _H.areaMat, areaSec: _H.areaSec,
          ana: _H.ana, caseAnas: useCaseAnas, loadCaseStore: _H.loadCaseStore,
          combos: useCombos, overallCfg: _H.D.overallCfg,
          modalSpectrum: _H.extModalSpectrum,
          buckleRes: _H.buckleRes,
          dim: _H.D.dim || "2d", autoSelfWeight: !!_H.D.autoSelfWeight
        } : null;
        return FrameCompute.run("runDesign", { designArgs: designArgs, overallArgs: overallArgs }, {
          slot: "design",
          label: "规范配筋与总体指标设计"
        }).then(function (pack) {
          if (myRev !== _H.modelRev) { return _H.designRes; }
          var out = pack && pack.result;
          if (out && out.designRes) {
            _H.designRes = out.designRes;
            _H.overallRes = out.overallRes || _H.overallRes;
            _H.dirtyFlags.design = false;
            if (!_H._autoChainRunning && !_H._manualExecRunning) {
              _H.lastExecSource = "manual";
              _H.lastExecRev = myRev;
            }
            if (isFinite(pack.elapsedMs)) { _H.lastComputeMeta = { text: "设计 " + Math.round(pack.elapsedMs) + "ms", ms: pack.elapsedMs }; }
            _H.syncDirtyUI();
            updateDesignSummary();
            updateDesignBrief();
            if (!$("calcPane").classList.contains("hidden")) {
              if (_H.calcPaneMode === "overall") { openOverallReport(true); }
              else if (_H.calcPaneMode === "stability_audit") { openStabilityAuditReport(true); }
              else if (_H.calcPaneMode === "slab" && _H.currentCalcSlab) { renderCalcBookForSlab(_H.currentCalcSlab, true); }
              else if (_H.currentCalcMid != null && _H.designRes.members[_H.currentCalcMid]) { renderCalcBookForMember(_H.currentCalcMid, true); }
            }
            _H.draw();
            if (typeof _H.scheduleAutoSave === "function") { _H.scheduleAutoSave(); }
          }
          return _H.designRes;
        }, function (err) {
          if (err && err.cancelled) { return _H.designRes; }
          if (!opts.silent) { alert("规范设计失败：" + ((err && err.message) || err)); }
          return null;
        });
      });
    }

    function fnvHashStr(str) {
      var h = 2166136261;
      for (var i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
      }
      return h.toString(36);
    }

    function computeWindGeomSig() {
      var ns = (_H.model && _H.model.nodes) || [];
      var st = (_H.model && _H.model.storyMeta && _H.model.storyMeta.stories) || [];
      var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (var i = 0; i < ns.length; i++) {
        var n = ns[i];
        if (n.x < minX) { minX = n.x; } if (n.x > maxX) { maxX = n.x; }
        var yy = Number(n.y) || 0, zz = Number(n.z) || 0;
        if (yy < minY) { minY = yy; } if (yy > maxY) { maxY = yy; }
        if (zz < minZ) { minZ = zz; } if (zz > maxZ) { maxZ = zz; }
      }
      var stSig = st.map(function (s) {
        return (s.storyNo || "") + ":" + Number(s.topElev || 0).toFixed(3) + ":" + Number(s.baseElev || 0).toFixed(3);
      }).join(",");
      return fnvHashStr([
        _H.D.dim || "2d", ns.length, ((_H.model && _H.model.members) || []).length,
        isFinite(minX) ? minX.toFixed(3) : 0, isFinite(maxX) ? maxX.toFixed(3) : 0,
        isFinite(minY) ? minY.toFixed(3) : 0, isFinite(maxY) ? maxY.toFixed(3) : 0,
        isFinite(minZ) ? minZ.toFixed(3) : 0, isFinite(maxZ) ? maxZ.toFixed(3) : 0,
        stSig
      ].join("|"));
    }

    function computeRsStructSig() {
      var sCtx = _H.collectSolverContext();
      var payload = {
        dim: _H.D.dim || "2d",
        autoSelfWeight: !!_H.D.autoSelfWeight,
        NSUB: _H.D.NSUB, AMESH: _H.D.AMESH, HMAX: _H.D.HMAX != null ? _H.D.HMAX : 1.0,
        stiffMods: sCtx.stiffMods,
        pDelta: !!_H.D.pDelta, soilM: Number(_H.D.soilM) || 0,
        nodes: ((_H.model && _H.model.nodes) || []).map(function (n) { return [n.id, n.x, n.y || 0, n.z || 0, n.bc || null]; }),
        members: ((_H.model && _H.model.members) || []).map(function (m) { return [m.id, m.a, m.b]; }),
        areas: ((_H.model && _H.model.areas) || []).map(function (a) { return [a.id, a.nodes, a.etype]; }),
        memMat: _H.memMat, memSec: _H.memSec, memStiff: _H.memStiff, memReleases: _H.memReleases, memEcc: _H.memEcc,
        areaMat: _H.areaMat, areaSec: _H.areaSec, memDiv: _H.memDiv, areaDiv: _H.areaDiv,
        D: (_H.loadCaseStore && _H.loadCaseStore.D) || null,
        L: (_H.loadCaseStore && _H.loadCaseStore.L) || null
      };
      return fnvHashStr(JSON.stringify(payload));
    }

    function snapshotRsCfg(cfg) {
      cfg = cfg || ensureOverallCfg() || {};
      return {
        seismicIntensity: String(cfg.seismicIntensity != null ? cfg.seismicIntensity : "7"),
        seismicLevel: String(cfg.seismicLevel || "frequent"),
        tg: Number(cfg.tg != null ? cfg.tg : 0.40),
        dampingRatio: Number(cfg.dampingRatio != null ? cfg.dampingRatio : 0.05),
        periodFactor: Number(cfg.periodFactor != null ? cfg.periodFactor : 0.70),
        spectrumMethod: (String(cfg.spectrumMethod || "CQC").toUpperCase() === "SRSS") ? "SRSS" : "CQC",
        eigenCount: Math.max(1, Math.min(60, Math.round(Number(cfg.eigenCount || 15)))),
        effMassLim: Number(cfg.effMassLim != null ? cfg.effMassLim : 90),
        horizAngle: Number(cfg.horizAngle != null ? cfg.horizAngle : 0),
        eccentricity: cfg.eccentricity !== false,
        biSeismic: !!cfg.biSeismic,
        vertSeismic: !!cfg.vertSeismic,
        gravityDeadCoef: Number(cfg.gravityDeadCoef != null ? cfg.gravityDeadCoef : 1.0),
        liveCombPsiQ: Number(cfg.liveCombPsiQ != null ? cfg.liveCombPsiQ : 0.50),
        shearWeightAdj: !!cfg.shearWeightAdj,
        shearWeightLim: Number(cfg.shearWeightLim != null ? cfg.shearWeightLim : 1.6),
        spectrumAutoInject: cfg.spectrumAutoInject !== false,
        is3D: (_H.D.dim || "2d") === "3d",
        structSig: computeRsStructSig()
      };
    }

    function applyGeneratedWindLoads(w0, roughness, muS) {
      if (!window.FrameLoadCases || !FrameLoadCases.generateWindLoads || !_H.model) { return null; }
      var cfg = ensureOverallCfg() || {};
      var useW0 = Math.max(0.05, Number(w0 != null ? w0 : (cfg.windW0 != null ? cfg.windW0 : 0.40)) || 0.40);
      var useRough = String(roughness || cfg.windRoughness || "B").toUpperCase();
      var useMuS = Number(muS != null ? muS : (cfg.windShapeCoef != null ? cfg.windShapeCoef : 1.30)) > 0 ? Number(muS != null ? muS : cfg.windShapeCoef) : 1.30;
      var useBetaZ = Number(cfg.windBetaZ) > 0 ? Number(cfg.windBetaZ) : 1.0;
      var wRes = FrameLoadCases.generateWindLoads(_H.model, {
        w0: useW0, roughness: useRough, muS: useMuS, betaZ: useBetaZ, dir: "both"
      });
      if (typeof FrameLoadCases.setAutoWindBucket === "function") {
        _H.loadCaseStore.Wx = FrameLoadCases.setAutoWindBucket(_H.loadCaseStore.Wx || FrameLoadCases.emptyBucket(), wRes.Wx);
        _H.loadCaseStore.Wy = FrameLoadCases.setAutoWindBucket(_H.loadCaseStore.Wy || FrameLoadCases.emptyBucket(), wRes.Wy);
      } else {
        _H.loadCaseStore.Wx = wRes.Wx;
        _H.loadCaseStore.Wy = FrameLoadCases.hasCaseLoads(wRes.Wy) ? wRes.Wy : FrameLoadCases.emptyBucket();
      }
      if (!_H.D.autoLoads) { _H.D.autoLoads = { wind: true, spectrum: true }; }
      _H.D.autoLoads.wind = true;
      _H.D.autoWindMeta = {
        source: "auto",
        w0: useW0,
        roughness: useRough,
        muS: useMuS,
        betaZ: 1.0,
        geomSig: computeWindGeomSig(),
        wxCount: FrameLoadCases.countCaseItems(_H.loadCaseStore.Wx),
        wyCount: FrameLoadCases.countCaseItems(_H.loadCaseStore.Wy),
        stories: Array.isArray(wRes.stories) ? wRes.stories : [],
        at: Date.now()
      };
      if (_H.D.modelMode === "yjk" && _H.yjkProject) {
        _H.yjkProject.windAutoCfg = { enabled: true, w0: useW0, roughness: useRough, muS: useMuS, betaZ: 1.0 };
      }
      _H.syncActiveCaseRefs();
      _H.combosCustom = false;
      _H.ensureCombosUpToDate(true);
      updateAutoLoadsUI();
      if (typeof refreshLoadCaseUI === "function") { refreshLoadCaseUI(); }
      return wRes;
    }
    function refreshAutoWindFromOverall(opts) {
      opts = opts || {};
      var cfg = ensureOverallCfg() || {};
      var wRes = applyGeneratedWindLoads(cfg.windW0 != null ? cfg.windW0 : 0.40, cfg.windRoughness || "B", cfg.windShapeCoef != null ? cfg.windShapeCoef : 1.30);
      if (wRes && opts.rebuild) { _H.rebuild(); }
      return wRes;
    }
    function clearAutoWindLoads(opts) {
      opts = opts || {};
      if (window.FrameLoadCases && typeof FrameLoadCases.clearAutoWindBucket === "function") {
        _H.loadCaseStore.Wx = FrameLoadCases.clearAutoWindBucket(_H.loadCaseStore.Wx);
        _H.loadCaseStore.Wy = FrameLoadCases.clearAutoWindBucket(_H.loadCaseStore.Wy);
      }
      if (!_H.D.autoLoads) { _H.D.autoLoads = { wind: false, spectrum: true }; }
      _H.D.autoLoads.wind = false;
      _H.D.autoWindMeta = null;
      if (_H.yjkProject) { _H.yjkProject.windAutoCfg = null; }
      _H.syncActiveCaseRefs();
      _H.combosCustom = false;
      _H.ensureCombosUpToDate(true);
      updateAutoLoadsUI();
      if (typeof refreshLoadCaseUI === "function") { refreshLoadCaseUI(); }
      if (opts.rebuild) { _H.rebuild(); }
    }

    function checkAutoWindAgainstOverall(cfg) {
      cfg = cfg || ensureOverallCfg() || {};
      var hasWx = !!(window.FrameLoadCases && _H.loadCaseStore && FrameLoadCases.hasCaseLoads(_H.loadCaseStore.Wx));
      var hasWy = !!(window.FrameLoadCases && _H.loadCaseStore && FrameLoadCases.hasCaseLoads(_H.loadCaseStore.Wy));
      var hasAnyWind = hasWx || hasWy;
      var meta = _H.D.autoWindMeta;
      var hasAutoMeta = !!(meta && meta.source === "auto");
      var targetW0 = Number(cfg.windW0 != null ? cfg.windW0 : 0.40);
      var targetRough = String(cfg.windRoughness || "B").toUpperCase();
      var targetMuS = Number(cfg.windShapeCoef != null ? cfg.windShapeCoef : 1.30);

      if (!hasAnyWind) {
        return {
          present: false, hasAnyWind: false, hasAuto: false, consistent: false, diffs: [],
          target: { w0: targetW0, roughness: targetRough, muS: targetMuS }
        };
      }
      if (!hasAutoMeta) {
        return {
          present: false, hasAnyWind: true, hasAuto: false, consistent: false,
          diffs: ["当前 Wx/Wy 为手动或示例风荷载，非按总信息自动生成"],
          target: { w0: targetW0, roughness: targetRough, muS: targetMuS }
        };
      }
      var diffs = [];
      if (Math.abs(Number(meta.w0) - targetW0) > 1e-6) {
        diffs.push("基本风压 w₀: " + meta.w0 + " → " + targetW0 + " kN/m²");
      }
      if (String(meta.roughness || "B").toUpperCase() !== targetRough) {
        diffs.push("地面粗糙度: " + (meta.roughness || "?") + "类 → " + targetRough + "类");
      }
      if (Math.abs(Number(meta.muS) - targetMuS) > 1e-6) {
        diffs.push("体型系数 μs: " + meta.muS + " → " + targetMuS);
      }
      if (meta.geomSig !== computeWindGeomSig()) {
        diffs.push("结构几何/楼层已变化");
      }
      var curWxCnt = FrameLoadCases.countCaseItems(_H.loadCaseStore.Wx);
      var curWyCnt = FrameLoadCases.countCaseItems(_H.loadCaseStore.Wy);
      if (curWxCnt !== meta.wxCount || curWyCnt !== meta.wyCount) {
        diffs.push("风荷载工况数据已手动修改");
      }
      return {
        present: true, hasAnyWind: true, hasAuto: true,
        consistent: diffs.length === 0, diffs: diffs,
        current: meta,
        target: { w0: targetW0, roughness: targetRough, muS: targetMuS }
      };
    }

    function checkRsAgainstOverall(cfg) {
      cfg = cfg || ensureOverallCfg() || {};
      var target = snapshotRsCfg(cfg);
      if (!_H.rsRes || !_H.rsRes.ok) {
        return { present: false, consistent: false, diffs: [], target: target };
      }
      var diffs = [];
      var meta = _H.rsRunMeta;
      var lvNames = { frequent: "多遇", moderate: "设防", rare: "罕遇" };
      if (meta) {
        if (String(meta.seismicIntensity) !== String(target.seismicIntensity)) {
          diffs.push("抗震烈度: " + meta.seismicIntensity + "度 → " + target.seismicIntensity + "度");
        }
        if (meta.seismicLevel !== target.seismicLevel) {
          diffs.push("地震水准: " + (lvNames[meta.seismicLevel] || meta.seismicLevel) + " → " + (lvNames[target.seismicLevel] || target.seismicLevel));
        }
        if (Math.abs(Number(meta.tg) - Number(target.tg)) > 1e-6) {
          diffs.push("特征周期 Tg: " + meta.tg + "s → " + target.tg + "s");
        }
        if (Math.abs(Number(meta.dampingRatio) - Number(target.dampingRatio)) > 1e-6) {
          diffs.push("阻尼比 ζ: " + meta.dampingRatio + " → " + target.dampingRatio);
        }
        if (Math.abs(Number(meta.periodFactor) - Number(target.periodFactor)) > 1e-6) {
          diffs.push("周期折减 ψT: " + meta.periodFactor + " → " + target.periodFactor);
        }
        if (meta.spectrumMethod !== target.spectrumMethod) {
          diffs.push("振型组合: " + meta.spectrumMethod + " → " + target.spectrumMethod);
        }
        if (Number(meta.eigenCount) !== Number(target.eigenCount)) {
          diffs.push("振型个数: " + meta.eigenCount + " → " + target.eigenCount);
        }
        if (Math.abs(Number(meta.horizAngle) - Number(target.horizAngle)) > 1e-6) {
          diffs.push("水平力夹角: " + meta.horizAngle + "° → " + target.horizAngle + "°");
        }
        if (!!meta.eccentricity !== !!target.eccentricity) {
          diffs.push("偶然偏心: " + (meta.eccentricity ? "是" : "否") + " → " + (target.eccentricity ? "是" : "否"));
        }
        if (!!meta.biSeismic !== !!target.biSeismic) {
          diffs.push("双向地震: " + (meta.biSeismic ? "是" : "否") + " → " + (target.biSeismic ? "是" : "否"));
        }
        if (!!meta.vertSeismic !== !!target.vertSeismic) {
          diffs.push("竖向地震: " + (meta.vertSeismic ? "是" : "否") + " → " + (target.vertSeismic ? "是" : "否"));
        }
        if (Math.abs(Number(meta.gravityDeadCoef) - Number(target.gravityDeadCoef)) > 1e-6) {
          diffs.push("重力代表恒载系数: " + meta.gravityDeadCoef + " → " + target.gravityDeadCoef);
        }
        if (Math.abs(Number(meta.liveCombPsiQ) - Number(target.liveCombPsiQ)) > 1e-6) {
          diffs.push("活载组合系数 ψq: " + meta.liveCombPsiQ + " → " + target.liveCombPsiQ);
        }
        if (!!meta.shearWeightAdj !== !!target.shearWeightAdj) {
          diffs.push("剪重比放大: " + (meta.shearWeightAdj ? "是" : "否") + " → " + (target.shearWeightAdj ? "是" : "否"));
        }
        if (Math.abs(Number(meta.shearWeightLim) - Number(target.shearWeightLim)) > 1e-6) {
          diffs.push("最小剪重比限值: " + meta.shearWeightLim + "% → " + target.shearWeightLim + "%");
        }
        if (Math.abs(Number(meta.effMassLim) - Number(target.effMassLim)) > 1e-6) {
          diffs.push("有效质量限值: " + meta.effMassLim + "% → " + target.effMassLim + "%");
        }
        if (!!meta.is3D !== !!target.is3D) {
          diffs.push("分析维度: " + (meta.is3D ? "3D" : "2D") + " → " + (target.is3D ? "3D" : "2D"));
        }
        if (meta.structSig !== target.structSig) {
          diffs.push("结构模型或质量(D/L)已变更");
        }
      } else {
        var sp = _H.rsRes.spectrum || {};
        if (sp.intensity != null && String(sp.intensity) !== String(target.seismicIntensity)) {
          diffs.push("抗震烈度: " + sp.intensity + "度 → " + target.seismicIntensity + "度");
        }
        if (sp.level && sp.level !== target.seismicLevel) {
          diffs.push("地震水准: " + (lvNames[sp.level] || sp.level) + " → " + (lvNames[target.seismicLevel] || target.seismicLevel));
        }
        var targetTgEff = target.tg + (target.seismicLevel === "rare" ? 0.05 : 0);
        if (sp.tg != null && Math.abs(Number(sp.tg) - targetTgEff) > 1e-6) {
          diffs.push("特征周期 Tg: " + sp.tg + "s → " + targetTgEff + "s");
        }
        if (sp.zeta != null && Math.abs(Number(sp.zeta) - target.dampingRatio) > 1e-6) {
          diffs.push("阻尼比 ζ: " + sp.zeta + " → " + target.dampingRatio);
        }
        if (sp.periodFactor != null && Math.abs(Number(sp.periodFactor) - target.periodFactor) > 1e-6) {
          diffs.push("周期折减 ψT: " + sp.periodFactor + " → " + target.periodFactor);
        }
        if (_H.rsRes.method && _H.rsRes.method !== target.spectrumMethod) {
          diffs.push("振型组合: " + _H.rsRes.method + " → " + target.spectrumMethod);
        }
        if (!!_H.rsRes.is3D !== !!target.is3D) {
          diffs.push("分析维度: " + (_H.rsRes.is3D ? "3D" : "2D") + " → " + (target.is3D ? "3D" : "2D"));
        }
      }
      return {
        present: true,
        consistent: diffs.length === 0,
        diffs: diffs,
        current: meta || null,
        target: target
      };
    }

    function checkDesignStartNotice() {
      var cfg = ensureOverallCfg();
      var windCheck = checkAutoWindAgainstOverall(cfg);
      var rsCheck = checkRsAgainstOverall(cfg);
      var missingNames = [];
      var missingLines = [];
      if (!windCheck.present) {
        missingNames.push(windCheck.hasAnyWind ? "自动风荷载(仅含手动/示例风载)" : "自动风荷载");
        missingLines.push(windCheck.hasAnyWind
          ? "• 当前荷载 Wx/Wy 为手动或示例荷载，尚未按总信息生成自动风荷载（可在荷载面板点击「生成风载」或直接点击「全过程」）。"
          : "• 荷载中未检测到自动风荷载（可在荷载面板点击「生成风载」或直接点击「全过程」按总信息自动添加）。");
      }
      if (!rsCheck.present) {
        missingNames.push("反应谱计算");
        missingLines.push("• 尚未进行反应谱计算（可在分析面板点击「计算反应谱」或直接点击「全过程」补充计算）。");
      }
      if (!missingNames.length) {
        setDesignStatusNotice(null);
        return { ok: true, missing: [], windCheck: windCheck, rsCheck: rsCheck };
      }
      var shortTxt = "⚠ 未检测到" + missingNames.join("、") + "（已继续设计）";
      setDesignStatusNotice({
        level: "warn",
        text: shortTxt,
        detail: shortTxt + "\n" + missingLines.join("\n"),
        noticeCard: {
          id: "design_missing_prereqs",
          fingerprint: fnvHashStr(missingNames.join("|")),
          title: "开始设计前置检查提示",
          summary: "以下工况/分析尚未完成，已按当前已有荷载继续执行设计：",
          lines: missingLines,
          ackLabel: " 已知晓（勾选后状态栏提示计数归 0）"
        }
      });
      return { ok: false, missing: missingNames, windCheck: windCheck, rsCheck: rsCheck };
    }

    var _pendingStaleSpecResolve = null;
    function promptStaleSpectrumIfNeeded(opts) {
      opts = opts || {};
      var st = getSpectrumStatus();
      if (!_H.D.autoLoads || !_H.D.autoLoads.spectrum || st.valid) { return Promise.resolve("continue"); }
      if (opts.silent || opts.skipStalePrompt || !$("staleSpectrumModal")) { return Promise.resolve("continue"); }
      var msgEl = $("staleSpecMsg");
      if (msgEl) {
        msgEl.textContent = st.stale
          ? "已启用反应谱地震，但模型或总信息地震参数已变更，当前反应谱结果已过期。请选择先重算反应谱再设计，或直接按当前结果继续设计。"
          : "已启用反应谱地震，但尚未运行反应谱计算。请选择先计算反应谱再设计，或直接按当前荷载继续设计。";
      }
      $("staleSpectrumModal").classList.remove("hidden");
      return new Promise(function (resolve) { _pendingStaleSpecResolve = resolve; });
    }
    function resolveStaleSpectrumModal(choice) {
      if ($("staleSpectrumModal")) { $("staleSpectrumModal").classList.add("hidden"); }
      var fn = _pendingStaleSpecResolve;
      _pendingStaleSpecResolve = null;
      if (typeof fn === "function") { fn(choice); }
    }
    function runDesignWithCheck(opts) {
      opts = opts || {};
      return promptStaleSpectrumIfNeeded(opts).then(function (choice) {
        if (choice === "cancel") { return null; }
        var pre = (choice === "recalc")
          ? runResponseSpectrumAsync({ silent: !!opts.silent, keepView: true, skipViewRefresh: true, sync: !!opts.sync })
          : Promise.resolve(null);
        return pre.then(function () {
          return promptStaleBucklingIfNeeded(opts).then(function (bChoice) {
            if (bChoice === "cancel") { return null; }
            var bPre = (bChoice === "recalc")
              ? runBucklingAsync({ silent: !!opts.silent, keepView: true, skipViewRefresh: true, sync: !!opts.sync })
              : Promise.resolve(null);
            return bPre.then(function () {
              var checkRes = checkDesignStartNotice();
              return runDesignAsync(opts).then(function (res) {
                if (checkRes && !checkRes.ok) { refreshModelNotices(); }
                return res;
              });
            });
          });
        });
      });
    }

    // (shared state moved to index.html: lastFullProcessCheck)

    function runFullDesignProcess(opts) {
      opts = opts || {};
      if (!window.FrameDesign) { alert("缺少 design.js，请与本页面放在同一目录"); return Promise.resolve(null); }

      // 0. 全过程前置：自动执行模型与荷载体检（可安全自动修复项先自动修复；若仍有阻断错误则中止并提示）
      var autoCheckFixed = [];
      var preCheck = null;
      if (window.FrameModelCheck && typeof runModelCheck === "function") {
        preCheck = runModelCheck({ silent: true, skipNoticeRefresh: true });
        if (preCheck && preCheck.counts && preCheck.counts.error > 0 && opts.autoFix !== false) {
          var fixRes = executeBatchSafeFix({ silent: true, sync: !!opts.sync });
          if (fixRes && fixRes.actions && fixRes.actions.length) {
            autoCheckFixed = fixRes.actions.slice();
          }
          preCheck = (fixRes && fixRes.report) || runModelCheck({ silent: true, skipNoticeRefresh: true });
        }
        _H.lastFullProcessCheck = { preCheck: preCheck, postCheck: null, autoFixed: autoCheckFixed.slice() };
        if (preCheck && preCheck.counts && preCheck.counts.error > 0) {
          var blockErrs = preCheck.issues.filter(function (x) { return x.severity === "error"; });
          var nowBlk = new Date().toLocaleTimeString("zh-CN", { hour12: false });
          var blkShort = blockErrs.slice(0, 2).map(function (x) { return x.code + " " + x.title; }).join("；");
          var blkLines = blockErrs.map(function (x) { return "• [" + x.code + "] " + x.title + "：" + x.summary; });
          _H.designProcessRecords.push({
            time: nowBlk,
            items: blockErrs.map(function (x) { return { item: x.code, diffs: [x.title], applied: "待修复" }; }),
            added: autoCheckFixed.slice(),
            summary: "自动检查未通过（" + blockErrs.length + " 项阻断错误）：" + blkShort
          });
          if (_H.designProcessRecords.length > 20) { _H.designProcessRecords.shift(); }
          setDesignStatusNotice({
            level: "warn",
            text: "⚠ 全过程自动检查未通过（" + blockErrs.length + " 项阻断错误）：" + blkShort,
            detail: "全过程自动检查发现阻断级错误，已中止设计：\n" + blkLines.join("\n"),
            noticeCard: {
              id: "design_full_check_blocked",
              fingerprint: fnvHashStr(nowBlk + "|" + blkShort),
              title: "全过程自动检查发现阻断错误（已中止设计）",
              summary: "请先修复以下致命模型/边界问题后再执行全过程设计：",
              lines: blkLines,
              ackLabel: " 已知晓"
            }
          });
          updateCheckGateBanner("design");
          if (!opts.silent) {
            _H.setMenu("check");
            setCheckSub("auto");
          }
          return Promise.resolve(null);
        }
      }

      if (typeof _H.cancelAutoChain === "function") { _H.cancelAutoChain(); }
      _H._manualExecRunning = true;
      _H.syncDirtyUI();
      var cfg = ensureOverallCfg() || {};
      if (!_H.D.autoLoads) { _H.D.autoLoads = { wind: false, spectrum: true }; }
      var stepsDone = [];

      // 1. 勾选了自动风荷载时，强制按最新总信息与各层包络宽度刷新风荷载
      if (_H.D.autoLoads.wind) {
        var wFresh = refreshAutoWindFromOverall({ silent: true, rebuild: false });
        if (wFresh) {
          stepsDone.push("自动风荷载(w₀=" + (cfg.windW0 != null ? cfg.windW0 : 0.40) + "kN/m²," + (cfg.windRoughness || "B") + "类)");
        }
      }

      // 2. 全过程强制重新执行静力计算（不管之前是否自动计算过）
      var staticStepPromise = (!window.FrameCompute || opts.sync)
        ? (function () { _H.rebuild({ sync: true, deferIfLarge: false, skipAutoChain: true }); return Promise.resolve(_H.ana); })()
        : _H.rebuildAsync({ skipAutoChain: true });

      return staticStepPromise.then(function (stAna) {
        if (!stAna || !stAna.ok) {
          _H._manualExecRunning = false;
          _H.syncDirtyUI();
          var stErr = (stAna && stAna.error) || "静力求解奇异或未收敛，请检查模型约束与几何连接。";
          setDesignStatusNotice({
            level: "warn",
            text: "⚠ 全过程静力计算失败：" + stErr,
            detail: "全过程静力计算失败：" + stErr,
            noticeCard: {
              id: "design_full_static_fail",
              fingerprint: fnvHashStr(stErr),
              title: "全过程静力计算失败（已中止设计）",
              summary: stErr,
              lines: ["• 请检查模型支座约束、局部铰接机构或构件连接后重试。"],
              ackLabel: " 已知晓"
            }
          });
          return null;
        }
        stepsDone.push("静力计算");

        // 3. 勾选了反应谱地震时，全过程无条件重新计算反应谱
        var rsStepPromise;
        if (_H.D.autoLoads.spectrum) {
          rsStepPromise = runResponseSpectrumAsync({
            silent: !!opts.silent,
            keepView: true,
            skipViewRefresh: true,
            sync: !!opts.sync
          }).then(function (r) {
            if (!r || !r.ok) {
              var errTxt = (r && r.error) || "反应谱计算失败";
              setDesignStatusNotice({
                level: "warn",
                text: "⚠ 全过程反应谱计算失败：" + errTxt,
                detail: "全过程反应谱计算失败：" + errTxt,
                noticeCard: {
                  id: "design_full_rs_fail",
                  fingerprint: fnvHashStr(errTxt),
                  title: "全过程反应谱计算失败",
                  summary: errTxt,
                  lines: ["• 请检查模型支座约束与质量配置后重试。"],
                  ackLabel: " 已知晓"
                }
              });
              return { ok: false, error: errTxt };
            }
            stepsDone.push("反应谱(" + (cfg.spectrumMethod || "CQC") + "," + (cfg.seismicIntensity || "7") + "度)");
            return { ok: true };
          });
        } else {
          rsStepPromise = Promise.resolve({ ok: true });
        }

        // 3.5 稳定分析依赖屈曲模态时，全过程自动计算屈曲模态
        var bkStepPromise = rsStepPromise.then(function (rsStep) {
          if (!rsStep || !rsStep.ok) { return rsStep; }
          if (!needsBucklingForDesign() || !window.FrameBuckling) { return { ok: true }; }
          return runBucklingAsync({
            silent: !!opts.silent,
            keepView: true,
            skipViewRefresh: true,
            sync: !!opts.sync
          }).then(function (br) {
            if (br && br.ok) {
              var gm = br.governingGlobalMode || 1;
              var gObj = br.modes && br.modes[gm - 1];
              stepsDone.push("屈曲模态(M" + gm + ",λcr=" + (gObj && isFinite(gObj.lambdaCr) ? gObj.lambdaCr.toFixed(2) : "—") + ")");
            }
            return { ok: true };
          });
        });

        // 4. 执行规范配筋设计并刷新指标报表（含第 11 章结果合理性判断）
        return bkStepPromise.then(function (rsStep) {
          if (!rsStep || !rsStep.ok) {
            _H._manualExecRunning = false;
            _H.syncDirtyUI();
            return null;
          }
          return runDesignAsync({ silent: !!opts.silent, sync: !!opts.sync, skipStaticPrep: true }).then(function (dRes) {
          _H._manualExecRunning = false;
          if (!dRes) {
            _H.syncDirtyUI();
            return null;
          }
          _H.lastExecSource = "manual";
          _H.lastExecRev = _H.modelRev;
          evaluateOverallFromUI();
          updateAutoLoadsUI();
          _H.syncDirtyUI();
          var postCheck = (window.FrameModelCheck && typeof runModelCheck === "function")
            ? runModelCheck({ silent: true, skipNoticeRefresh: true }) : null;
          if (_H.lastFullProcessCheck) { _H.lastFullProcessCheck.postCheck = postCheck; }
          var chkTag = autoCheckFixed.length
            ? ("自动检查并修复(" + autoCheckFixed.join("、") + ")")
            : "自动检查通过";
          var nowStr = new Date().toLocaleTimeString("zh-CN", { hour12: false });
          var okTxt = "✓ 全过程" + chkTag + (stepsDone.length ? ("，已完成" + stepsDone.join("、")) : "") + "并更新指标报表";
          _H.designProcessRecords.push({
            time: nowStr,
            items: [],
            added: stepsDone.slice(),
            autoFixed: autoCheckFixed.slice(),
            summary: okTxt
          });
          if (_H.designProcessRecords.length > 20) { _H.designProcessRecords.shift(); }
          setDesignStatusNotice({
            level: "ok",
            text: okTxt,
            detail: okTxt,
            noticeCard: null
          });
          return dRes;
        });
        });
      }).catch(function (err) {
        _H._manualExecRunning = false;
        _H.syncDirtyUI();
        throw err;
      });
    }

    function redesignSingleMember(mid) {
      if (!window.FrameDesign || !_H.designRes || !_H.model) { return; }
      var m = _H.memberById(mid);
      if (!m) { return; }
      var prev = _H.designRes.members[mid];
      var nodesMap = buildNodesMap();
      var sec = _H.memSec[mid] || { type: "rect", b: 0.3, h: 0.5 };
      var mat = (_H.memMat[mid] || {}).label || "C30";
      var rb = _H.memRebar[mid] || { grade: "HRB400" };
      var ov = _H.memDesignOverrides[mid] || {};
      var sf = null;
      try { sf = [_H.sampleMember(mid, 0), _H.sampleMember(mid, m.L / 2), _H.sampleMember(mid, m.L)]; } catch (e) {}
      var ctrl = (prev && prev.ctrl) || { N: 0, V: 0, M: 0 };
      var manualKind = _H.memDesignKind[mid] || "auto";
      var effSeismic = ov.seismicId || _H.D.designSeismic || "none";
      var prof = prev ? prev.profile : null;
      var nextCls = window.FrameDesign.classifyMember(m, nodesMap, manualKind);
      var prevSeismic = (prev && prev.seismic && prev.seismic.id) || "none";
      var needResample = !!(prof && prof._compact && ((prev && nextCls.kind !== prev.kind) || effSeismic !== prevSeismic));
      if (needResample && window.FrameLoadCases && _H.caseAnas && Object.keys(_H.caseAnas).length && _H.loadCombos && _H.loadCombos.length && m.L > 0) {
        var extraXs = [];
        if (_H.loadCaseStore) {
          Object.keys(_H.loadCaseStore).forEach(function (cid) {
            var ml = _H.loadCaseStore[cid] && _H.loadCaseStore[cid].memLoads && _H.loadCaseStore[cid].memLoads[mid];
            if (Array.isArray(ml)) {
              ml.forEach(function (ld) {
                if (ld.type === "point" && isFinite(ld.a)) { extraXs.push(ld.a); }
                if (ld.type === "trap") { if (isFinite(ld.c)) { extraXs.push(ld.c); } if (isFinite(ld.d)) { extraXs.push(ld.d); } }
              });
            }
          });
        }
        prof = window.FrameLoadCases.sampleMemberCombinations(_H.caseAnas, _H.loadCombos, mid, m.L, extraXs, 24, { omitByCase: true, compactSLS: true });
      }
      var elDeflK = (prev && prev.deflDetail) ? prev.deflDetail.elasticDeflK : 0;

      var rNew = window.FrameDesign.designMember(mid, m.type || "user", m.L || 4, sec, mat, rb, ctrl,
        _H.D.designConc, _H.D.designSteel, sf, {
          member: m, model: _H.model, nodesMap: nodesMap, memMat: _H.memMat, memSec: _H.memSec,
          manualKind: manualKind,
          profile: prof, elasticDeflK_mm: elDeflK,
          envId: ov.envId || _H.D.designEnv || "1",
          seismicId: effSeismic,
          steelSwayMode: (_H.D.overallCfg && _H.D.overallCfg.steelSwayMode) || "sway",
        inPlaneMethod: (_H.D.overallCfg && _H.D.overallCfg.inPlaneMethod) || "gb51022_a08",
        outPlaneMethod: (_H.D.overallCfg && _H.D.overallCfg.outPlaneMethod) || "brace_spacing",
        memReleases: (typeof _H.memReleases !== "undefined") ? _H.memReleases : {},
          minBarDia: (_H.D.overallCfg && _H.D.overallCfg.minBarDia != null) ? Number(_H.D.overallCfg.minBarDia) : undefined,
          maxBarDia: (_H.D.overallCfg && _H.D.overallCfg.maxBarDia != null) ? Number(_H.D.overallCfg.maxBarDia) : undefined,
          slsControlRebar: !(_H.D.overallCfg && _H.D.overallCfg.slsControlRebar === false),
          beamMaxRho: (_H.D.overallCfg && _H.D.overallCfg.beamMaxRho != null) ? Number(_H.D.overallCfg.beamMaxRho) : undefined,
          crackLim: (_H.D.overallCfg && _H.D.overallCfg.crackLim != null) ? Number(_H.D.overallCfg.crackLim) : undefined,
          pingfaBotContMode: (_H.D.overallCfg && _H.D.overallCfg.pingfaBotContMode) || "both",
          pingfaAllowMixedDia: !(_H.D.overallCfg && _H.D.overallCfg.pingfaAllowMixedDia === false),
          pingfaMaxDiaStep: (_H.D.overallCfg && _H.D.overallCfg.pingfaMaxDiaStep != null) ? Number(_H.D.overallCfg.pingfaMaxDiaStep) : 2,
          pingfaMergeSupport: !(_H.D.overallCfg && _H.D.overallCfg.pingfaMergeSupport === false),
          pingfaErectDia: (_H.D.overallCfg && _H.D.overallCfg.pingfaErectDia != null) ? Number(_H.D.overallCfg.pingfaErectDia) : 12,
          pingfaWaistAuto: !(_H.D.overallCfg && _H.D.overallCfg.pingfaWaistAuto === false),
          pingfaColDiaLimit: !(_H.D.overallCfg && _H.D.overallCfg.pingfaColDiaLimit === false),
          pingfaBotCutoff: !!(_H.D.overallCfg && _H.D.overallCfg.pingfaBotCutoff),
          pingfaMergeEnable: !(_H.D.overallCfg && _H.D.overallCfg.pingfaMergeEnable === false),
          pingfaMergeFactor: (_H.D.overallCfg && _H.D.overallCfg.pingfaMergeFactor != null) ? Number(_H.D.overallCfg.pingfaMergeFactor) : 0.15,
          pingfaMergeSpanTol: (_H.D.overallCfg && _H.D.overallCfg.pingfaMergeSpanTol != null) ? Number(_H.D.overallCfg.pingfaMergeSpanTol) : 0.20,
          pingfaMergeCompactDup: !(_H.D.overallCfg && _H.D.overallCfg.pingfaMergeCompactDup === false),
          l0Factor: ov.l0Factor || 1.0,
          overrides: ov
        });
      _H.designRes.members[mid] = rNew;
      var unsafe = 0;
      Object.keys(_H.designRes.members).forEach(function (k) { if (!_H.designRes.members[k].ok) { unsafe++; } });
      _H.designRes.unsafe = unsafe;
      evaluateOverallFromUI();
      updateDesignSummary();
      updateDesignBrief();
      _H.draw();
      return rNew;
    }

    function designBriefText(mid) {
      if (!_H.designRes || !_H.designRes.members[mid]) { return "尚未设计：请点击「开始设计」。"; }
      var r = _H.designRes.members[mid];
      var cls = r.cls || { label: r.kind === "col" ? "柱" : r.kind === "brace" ? "斜撑" : "梁", manual: false, angleDeg: 0 };
      var L = [];
      L.push("构件 M" + mid + "（" + cls.label + (cls.manual ? "·手改" : "·自动") + "，" + r.mat + "）");
      if (r.type === "steel") {
        L.push("三区段应力比 η(左-中-右)=" + r.yjkEta);
        L.push("最大 σ=" + r.stress.toFixed(1) + "MPa / f=" + r.allow.toFixed(0) + "MPa");
      } else if (r.kind === "col" || r.kind === "brace") {
        var wz = r.worstZone || (r.zones && r.zones[0]);
        if (r.cage) { L.push("实配纵筋：" + r.cage.text); }
        L.push("实配箍筋：" + r.stirrup.text);
        if (wz) {
          L.push("最不利截面：" + wz.name + "（μN=" + wz.muN.toFixed(2) + "/" + wz.muLim.toFixed(2) + "，ηPMM=" + wz.etaPMM.toFixed(3) + "）");
        }
      } else {
        L.push("上部 Asu(左-中-右)=" + r.yjkTop + " cm²");
        L.push("下部 Asd(左-中-右)=" + r.yjkBot + " cm²");
        L.push("箍筋 " + r.yjkG + " cm²/100mm（加密-非加密）");
        if (r.pingfa && r.pingfa.centerLine) {
          L.push("平法集中：" + r.pingfa.centerLine);
          if (r.pingfa.inSituText) { L.push("平法原位：" + r.pingfa.inSituText); }
          if (r.pingfa.mergeInfo && r.pingfa.mergeInfo.count > 1) {
            var miB = r.pingfa.mergeInfo;
            L.push("YJK 归并：" + miB.code + " 共 " + miB.count + " 根归并" + (miB.enveloped ? ("（取大包络，最大差异 " + miB.maxDiffPct + "% ≤ " + Math.round(miB.mergeFactor * 100) + "%）") : "（完全一致归并）"));
          }
        } else if (r.zones && r.zones.length === 3) {
          L.push("上筋实配：" + r.zones.map(function (z) { return z.top.bar.text || z.top.bar.shortText; }).join(" / "));
          L.push("下筋实配：" + r.zones.map(function (z) { return z.bot.bar.text || z.bot.bar.shortText; }).join(" / "));
        }
        L.push("挠度 " + r.defl.toFixed(2) + " / 允许 " + r.deflAllow.toFixed(2) + " mm");
        L.push("裂缝 " + r.crack.toFixed(3) + " / 允许 " + r.crackAllow.toFixed(2) + " mm");
      }
      L.push("结论：" + (r.ok ? "✔ 安全通过" : "✘ 不满足要求"));
      return L.join("\n");
    }
    function updateDesignBrief() {
      var el = $("design-brief");
      var ids = Object.keys(_H.selMembers);
      var selKind = $("ds-mem-kind"), infoKind = $("ds-mem-kind-info");
      if (!ids.length) {
        if (_H.selectedSlabItem && window.FrameRebarPlan && FrameRebarPlan.formatSlabBriefText) {
          if (el) { el.textContent = FrameRebarPlan.formatSlabBriefText(_H.selectedSlabItem); }
        } else if (el) {
          el.textContent = "请选择一根杆件或一块楼板后查看扼要设计结果。";
        }
        if (selKind) { selKind.value = "auto"; }
        if (infoKind) { infoKind.textContent = "选中杆件后自动识别倾角，支持手动切换。"; }
        return;
      }
      var mid = +ids[0];
      if (el) { el.textContent = designBriefText(mid); }
      if (selKind) { selKind.value = _H.memDesignKind[mid] || "auto"; }
      if (infoKind && window.FrameDesign) {
        var m = _H.memberById(mid);
        var cls = FrameDesign.classifyMember(m, buildNodesMap(), _H.memDesignKind[mid]);
        infoKind.textContent = "M" + mid + " 倾角 " + cls.angleDeg.toFixed(1) + "° → " + (cls.manual ? ("手动指定：" + cls.label) : ("自动识别：" + cls.label));
      }
    }
    function updateDesignSummary() {
      var el = $("designSummary"); if (!el) { return; }
      if (!_H.designRes) { _H.overallRes = null; el.textContent = "尚未设计，点击「开始设计」按所选规范计算。"; return; }
      var d = _H.designRes;
      var nCmb = (d.combos || []).filter(function (c) { return c.enabled !== false; }).length;
      var designedCnt = Object.keys(d.members || {}).length;
      var ovLine = "";
      if (_H.overallRes && _H.overallRes.itemStats) {
        var st = _H.overallRes.itemStats;
        ovLine = "\n总体指标（共" + st.total + "项）：通过" + st.pass + " · 超限" + st.fail + " · 提示" + st.info;
      }
      el.textContent = "已按 " + d.codeConc + " / " + d.codeSteel + "（" + (nCmb || 1) + "组组合包络）完成：\n" +
        "共" + d.total + "根构件，已设计" + designedCnt + "根，超限" + d.unsafe + "根；位移角 1/" + (d.maxDrift > 1e-7 ? Math.round(1 / d.maxDrift) : "∞") +
        ovLine + "\n混凝土 " + d.concVol.toFixed(2) + "m³，钢筋约 " + (d.rebarWt / 1000).toFixed(2) + "t，钢材约 " + (d.steelWt / 1000).toFixed(2) + "t";
      if (window.FrameProTools && $("designOverlimitList")) {
        FrameProTools.renderOverlimitList($("designOverlimitList"), _H.designRes, _H.model, function (mid) {
          _H.selNodes = {}; _H.selMembers = {}; _H.selAreas = {}; _H.selCuts = {}; _H.selYjkSlab = null;
          _H.selMembers[mid] = true;
          _H.draw(); _H.updatePopup(); updateDesignBrief();
          if (_H.designRes && _H.designRes.members && _H.designRes.members[mid]) {
            renderCalcBookForMember(mid, false);
          }
        });
      }
    }
    // 设计视图绘制（YJK/PKPM 风格：骨架 + 杆件多行标注）
    function drawDesign(ctx, cw, ch, small, sx, sy, elems) {
      ctx.lineCap = "round"; ctx.strokeStyle = _H.TH().skel; ctx.lineWidth = Math.max(3, Math.min(cw, ch) * 0.005);
      elems.forEach(function (e) { ctx.beginPath(); ctx.moveTo(sx[e.a], sy[e.a]); ctx.lineTo(sx[e.b], sy[e.b]); ctx.stroke(); });
      ctx.save();
      var fs = Math.max(9, small - 1);
      ctx.font = "600 " + fs + "px Segoe UI, Microsoft YaHei";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      _H.outlineForText(ctx);
      _H.model.members.forEach(function (m) {
        if (m.L == null) { return; }
        var mid = _H.memScreenPoint(m, m.L / 2), nd = _H.memDirNormal(m);
        // 视觉上侧：上部筋/箍筋始终画在杆件视觉上方，不随单元 a→b 方向翻转
        var up = (nd.y > 0) ? { x: -nd.x, y: -nd.y } : nd;
        var r = _H.designRes ? _H.designRes.members[m.id] : null;
        if (!r) {
          ctx.fillStyle = _H.TH().textMid;
          ctx.strokeText("M" + m.id + "（未设计）", mid[0], mid[1] - 12);
          ctx.fillText("M" + m.id + "（未设计）", mid[0], mid[1] - 12);
          return;
        }
        var bad = !r.ok;
        function line(t, off, color) {
          ctx.fillStyle = bad ? "#ff5252" : color;
          ctx.strokeText(t, mid[0] + up.x * off, mid[1] + up.y * off);
          ctx.fillText(t, mid[0] + up.x * off, mid[1] + up.y * off);
        }
        // YJK 布局：箍筋G在最上面，上一排配筋紧贴杆件上侧，下一排配筋在杆件下侧
        var OFF_FAR = 27, OFF_NEAR = 13;
        // 竖向（近竖直）杆件：文字横排时沿法向偏移会叠在一起，改为在杆件右侧逐行竖向排列
        var steep = Math.abs(nd.x) > Math.abs(nd.y);
        function stack(items) {
          var lh = fs + 4, x0 = mid[0] + 8, y0 = mid[1] - (items.length - 1) * lh / 2;
          ctx.save(); ctx.textAlign = "left";
          items.forEach(function (it, i) {
            ctx.fillStyle = bad ? "#ff5252" : it[1];
            ctx.strokeText(it[0], x0, y0 + i * lh);
            ctx.fillText(it[0], x0, y0 + i * lh);
          });
          ctx.restore();
        }
        if (steep && r.type === "conc" && (_H.D.designMode === "rebar" || (_H.D.designMode === "real" && r.kind === "col" && r.colBars))) {
          var cTxt = _H.D.light ? "#7a5100" : "#f2f3f7";
          if (_H.D.designMode === "rebar") {
            stack([[r.yjkG, cTxt], [r.yjkTop, "#63e06a"], [r.yjkBot, "#63e06a"]]);
          } else {
            stack([["角筋" + r.colBars.corner.text, cTxt], ["中筋" + r.colBars.side.text, cTxt], [r.stirrup.text, cTxt]]);
          }
        } else if (_H.D.designMode === "rebar" && r.type === "conc") {
          line(r.yjkG, OFF_FAR, _H.D.light ? "#7a5100" : "#f2f3f7");
          line(r.yjkTop, OFF_NEAR, "#63e06a");
          line(r.yjkBot, -OFF_NEAR, "#63e06a");
        } else if (_H.D.designMode === "real" && r.type === "conc") {
          if ((r.kind === "col" || r.kind === "brace") && r.colBars) {
            var lh = fs + 4, ccx = mid[0] + up.x * 16, ccy = mid[1] - lh;
            ctx.fillStyle = bad ? "#ff5252" : (_H.D.light ? "#7a5100" : "#f2f3f7");
            ctx.fillText("角筋" + r.colBars.corner.text, ccx, ccy);
            ctx.fillText("中筋" + r.colBars.side.text, ccx, ccy + lh);
            ctx.fillText(r.stirrup.text, ccx, ccy + lh * 2);
          } else {
            var pf2D = r.pingfa || null;
            var tb = r.topBars3 || [], bb = r.botBars3 || [];
            var pL = _H.memScreenPoint(m, m.L * 0.12), pM = _H.memScreenPoint(m, m.L * 0.5), pR = _H.memScreenPoint(m, m.L * 0.88);
            ctx.fillStyle = bad ? "#ff5252" : (_H.D.light ? "#1d4ed8" : "#93c5fd");
            if (pf2D && pf2D.contLine) {
              if (pf2D.leftTop) { ctx.fillText(pf2D.leftTop, pL[0] + up.x * OFF_NEAR, pL[1] + up.y * OFF_NEAR); }
              ctx.fillText(pf2D.midTop || pf2D.topCont || pf2D.contLine, pM[0] + up.x * OFF_NEAR, pM[1] + up.y * OFF_NEAR);
              if (pf2D.rightTop) { ctx.fillText(pf2D.rightTop, pR[0] + up.x * OFF_NEAR, pR[1] + up.y * OFF_NEAR); }
              ctx.fillStyle = bad ? "#ff5252" : (_H.D.light ? "#0f766e" : "#5eead4");
              var bot2DTxt = pf2D.midBot || pf2D.botCont || (r.asRealBot && (r.asRealBot.text || r.asRealBot.shortText)) || "";
              if (bot2DTxt) { ctx.fillText(bot2DTxt, pM[0] - up.x * OFF_NEAR, pM[1] - up.y * OFF_NEAR); }
              ctx.fillStyle = bad ? "#ff5252" : (_H.D.light ? "#0369a1" : "#38bdf8");
              ctx.fillText([pf2D.stirrup, pf2D.extraLine].filter(Boolean).join(" "), pM[0] + up.x * OFF_FAR, pM[1] + up.y * OFF_FAR);
            } else {
              ctx.fillText(tb[0] ? tb[0].text || tb[0].shortText : r.asRealTop.text, pL[0] + up.x * OFF_NEAR, pL[1] + up.y * OFF_NEAR);
              ctx.fillText(tb[1] ? tb[1].text || tb[1].shortText : r.asRealTop.text, pM[0] + up.x * OFF_NEAR, pM[1] + up.y * OFF_NEAR);
              ctx.fillText(tb[2] ? tb[2].text || tb[2].shortText : r.asRealTop.text, pR[0] + up.x * OFF_NEAR, pR[1] + up.y * OFF_NEAR);
              var sameBot = bb.length === 3 && bb[0].text === bb[1].text && bb[1].text === bb[2].text;
              if (sameBot || bb.length < 3) {
                ctx.fillText(r.asRealBot.text || r.asRealBot.shortText, pM[0] - up.x * OFF_NEAR, pM[1] - up.y * OFF_NEAR);
              } else {
                ctx.fillText(bb[0].text || bb[0].shortText, pL[0] - up.x * OFF_NEAR, pL[1] - up.y * OFF_NEAR);
                ctx.fillText(bb[1].text || bb[1].shortText, pM[0] - up.x * OFF_NEAR, pM[1] - up.y * OFF_NEAR);
                ctx.fillText(bb[2].text || bb[2].shortText, pR[0] - up.x * OFF_NEAR, pR[1] - up.y * OFF_NEAR);
              }
              ctx.fillText(r.stirrup.text, pM[0] + up.x * OFF_FAR, pM[1] + up.y * OFF_FAR);
            }
          }
        } else {
          var col2 = _H.TH().textMid, txt = "M" + m.id;
          if (r.type === "steel") {
            var _spi = r.planInfo || {};
            var _es = isFinite(_spi.etaStrength) ? _spi.etaStrength : (Number(r.etaStrength || r.ratio) || 0);
            var _se = isFinite(_spi.etaStab) ? _spi.etaStab : (Number(r.etaStab || r.ratio) || 0);
            var _sOk = (_spi.strengthOk !== undefined) ? !!_spi.strengthOk : (_es <= 1.0 + 1e-6);
            var _stOk = (_spi.stabOk !== undefined) ? !!_spi.stabOk : (_se <= 1.0 + 1e-6);
            var _lOk = !(_spi.lamOk === false);
            line((_sOk ? "" : "✘") + (_spi.strLabel || ("强" + _es.toFixed(2))), 26, !_sOk ? "#ff5252" : (_es > 0.90 ? "#ffd166" : (_H.D.light ? "#15803d" : "#63e06a")));
            line((_stOk ? "" : "✘") + (_spi.stabLabel || ("稳" + _se.toFixed(2))), 12, !_stOk ? "#ff5252" : (_se > 0.90 ? "#ffd166" : (_H.D.light ? "#15803d" : "#63e06a")));
            if (_spi.lamLabel) { line((_lOk ? "" : "✘") + _spi.lamLabel, -14, !_lOk ? "#ff5252" : (_H.D.light ? "#0369a1" : "#60a5fa")); }
          } else {
            if (_H.D.designMode === "crack") { txt = "f" + r.defl.toFixed(1) + "/" + r.deflAllow.toFixed(1) + " w" + r.crack.toFixed(2); col2 = "#ffd166"; }
            line(txt, 14, col2);
          }
        }
        if (bad) {
          ctx.strokeStyle = "#ff5252"; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(mid[0], mid[1], 7, 0, Math.PI * 2); ctx.stroke();
        }
      });
      ctx.restore();
      ctx.textBaseline = "alphabetic";
      // 总信息：层间位移比 + 顶点位移（旧 drift/top 模式自动归入）
      if (_H.designRes && (_H.D.designMode === "info" || _H.D.designMode === "drift" || _H.D.designMode === "top")) {
        ctx.save();
        ctx.font = "600 " + (small + 1) + "px Segoe UI, Microsoft YaHei"; ctx.textAlign = "left";
        var rows = ["层间位移比（限值 1/550）："];
        _H.designRes.stories.forEach(function (s, i) {
          rows.push("层" + (i + 1) + "  Δ=" + s.drift.toFixed(2) + "mm  1/" + (s.ratio > 0 ? Math.round(1 / s.ratio) : "∞") + (s.ratio > 1 / 550 ? " ✘" : " ✔"));
        });
        rows.push("顶点位移 " + Number(_H.designRes.topDisp).toFixed(2) + " mm，总高 " + _H.designRes.height.toFixed(2) + " m");
        rows.push("顶点位移角 " + _H.designRes.topRatio.toExponential(2) + "（限值约 1/500）" + (_H.designRes.topRatio > 1 / 500 ? " ✘" : " ✔"));
        rows.forEach(function (t, i) {
          ctx.fillStyle = /✘/.test(t) ? "#ff6b6b" : _H.TH().res;
          ctx.fillText(t, 12, ch - 12 - (rows.length - 1 - i) * (small + 6) - 90);
        });
        ctx.restore();
      }
      ctx.font = "600 " + (small + 1) + "px Segoe UI, Microsoft YaHei"; ctx.textAlign = "center";
      ctx.fillStyle = _H.TH().textMid;
      var titles = { rebar: "配筋简图（上 Asu / 下 Asd / 箍筋G，cm²）", real: "实配钢筋图（上/下/箍筋）", crack: "挠度裂缝图（f挠度 / w裂缝）", info: "总信息（层间位移比+顶点位移）", drift: "总信息", top: "总信息" };
      ctx.fillText("设计：" + (titles[_H.D.designMode] || "") + (_H.designRes ? "" : "（未设计）"), cw / 2, ch - small * 2.0);
    }
    // Markdown 简易渲染（标题/加粗/代码块/表格/换行）
    function mdToHtml(md) {
      var esc = md.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      var blocks = esc.split("```"), html = "";
      blocks.forEach(function (b, i) {
        if (i % 2 === 1) { html += "<pre>" + b + "</pre>"; return; }
        b = b.replace(/^## (.*)$/gm, "<h2>$1</h2>").replace(/^### (.*)$/gm, "<h3>$1</h3>");
        b = b.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
        b = b.replace(/`(.+?)`/g, "<code>$1</code>");
        var lines = b.split("\n"), out = [], ti;
        function isTLine(s) { return /^\s*\|.*\|\s*$/.test(s); }
        function isSep(s) { return /^\s*\|[\s:\-|]+\|\s*$/.test(s); }
        for (ti = 0; ti < lines.length; ti++) {
          var ln = lines[ti];
          if (isTLine(ln) && !isSep(ln)) {
            // 收集连续表格行
            var rows = [ln], k = ti + 1;
            if (k < lines.length && isSep(lines[k])) { k++; } // 跳过分隔行
            while (k < lines.length && isTLine(lines[k]) && !isSep(lines[k])) { rows.push(lines[k]); k++; }
            var hcells = rows[0].split("|").slice(1, -1).map(function (c) { return c.trim(); });
            var th = "<tr>" + hcells.map(function (c) { return "<th>" + c + "</th>"; }).join("") + "</tr>";
            var tb = rows.slice(1).map(function (r) {
              return "<tr>" + r.split("|").slice(1, -1).map(function (c) { return "<td>" + c.trim() + "</td>"; }).join("") + "</tr>";
            }).join("");
            out.push("<table>" + th + tb + "</table>");
            ti = k - 1;
            continue;
          }
          if (isSep(ln)) { continue; }
          if (/^<h|^<pre|^<table|^<tr|^$/.test(ln)) { out.push(ln); continue; }
          if (/^\- /.test(ln)) { out.push("• " + ln.slice(2) + "<br/>"); continue; }
          if (/^---+$/.test(ln.trim())) { out.push("<hr/>"); continue; }
          out.push(ln + "<br/>");
        }
        html += out.join("\n");
      });
      return html;
    }
    // (shared state moved to index.html: lastCalcMd, lastCalcTitle, lastCalcHtml)
    function openCalcBook(title, md) {
      if (_H.toolboxOpen) { _H.closeToolbox(); }
      _H.lastCalcTitle = title; _H.lastCalcMd = md; _H.lastCalcHtml = mdToHtml(md);
      $("calcTitle").textContent = title;
      $("calcBody").innerHTML = _H.lastCalcHtml;
      $("calcPane").classList.remove("hidden");
      $("stagePanel").classList.add("split");
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }
      _H.draw();
    }
    function renderCalcBookForMember(mid, keepScroll) {
      if (!_H.designRes || !_H.designRes.members[mid]) { return; }
      var m = _H.memberById(mid), r = _H.designRes.members[mid];
      if (!m || !r) { return; }
      if (_H.toolboxOpen) { _H.closeToolbox(); }
      _H.calcPaneMode = "member";
      _H.currentCalcMid = mid;
      _H.currentCalcSlab = null;
      var body = $("calcBody");
      var prevScroll = keepScroll ? body.scrollTop : 0;
      var kindLbl = (r.cls && r.cls.label) || (r.kind === "col" ? "柱" : r.kind === "brace" ? "斜撑" : "梁");
      var isDetM = (_H.D.calcDetailMode || "detail") !== "simple";
      _H.lastCalcTitle = "构件 M" + mid + "（" + kindLbl + (isDetM ? "）详细计算书" : "）简明计算书");
      _H.lastCalcMd = window.FrameDesign.mdCalcBook(m, _H.memSec[mid], (_H.memMat[mid] || {}).label || "C30", _H.memRebar[mid], r);
      $("calcTitle").textContent = _H.lastCalcTitle;

      if (window.FrameCalcBook && FrameCalcBook.renderHtml) {
        _H.lastCalcHtml = FrameCalcBook.renderHtml(m, r, {
          isLight: !!_H.D.light,
          detailMode: _H.D.calcDetailMode || "detail",
          combos: (_H.designRes && _H.designRes.combos) || _H.loadCombos
        });
        body.innerHTML = _H.lastCalcHtml;
        FrameCalcBook.bindInteractions(body, {
          onKindChange: function (val) {
            if (val === "auto") { delete _H.memDesignKind[mid]; } else { _H.memDesignKind[mid] = val; }
            redesignSingleMember(mid);
            renderCalcBookForMember(mid, true);
          },
          onEnvChange: function (val) {
            var ov = _H.memDesignOverrides[mid] || (_H.memDesignOverrides[mid] = {});
            ov.envId = val;
            redesignSingleMember(mid);
            renderCalcBookForMember(mid, true);
          },
          onSeismicChange: function (val) {
            var ov = _H.memDesignOverrides[mid] || (_H.memDesignOverrides[mid] = {});
            ov.seismicId = val;
            redesignSingleMember(mid);
            renderCalcBookForMember(mid, true);
          },
          onL0Change: function (val) {
            var ov = _H.memDesignOverrides[mid] || (_H.memDesignOverrides[mid] = {});
            ov.l0Factor = val;
            redesignSingleMember(mid);
            renderCalcBookForMember(mid, true);
          },
          onModeChange: function (mode) {
            _H.D.calcDetailMode = mode;
            renderCalcBookForMember(mid, true);
          },
          onResetOverrides: function () {
            delete _H.memDesignOverrides[mid];
            redesignSingleMember(mid);
            renderCalcBookForMember(mid, true);
          },
          onBeamZoneTune: function (zoneKey, field, val) {
            var ov = _H.memDesignOverrides[mid] || (_H.memDesignOverrides[mid] = {});
            if (!ov.zones) { ov.zones = {}; }
            var curZone = (r.zones || []).filter(function (z) { return z.key === zoneKey; })[0];
            var oz = ov.zones[zoneKey] || (ov.zones[zoneKey] = {
              topN: curZone ? curZone.top.bar.n : 2, topD: curZone ? curZone.top.bar.d : 16,
              botN: curZone ? curZone.bot.bar.n : 2, botD: curZone ? curZone.bot.bar.d : 16,
              stirLegs: curZone ? curZone.shear.stir.legs : 2,
              stirD: curZone ? curZone.shear.stir.d : 8,
              stirS: curZone ? curZone.shear.stir.s : 150
            });
            oz[field] = val;
            redesignSingleMember(mid);
            renderCalcBookForMember(mid, true);
          },
          onColTune: function (field, val) {
            var ov = _H.memDesignOverrides[mid] || (_H.memDesignOverrides[mid] = {});
            var cg = r.cage || { cornerDia: 18, sideDia: 18, nx: 3, ny: 3 };
            var st = r.stirrup || { legs: 2, d: 8, s: 100 };
            if (field === "stirLegs" || field === "stirD" || field === "stirS") {
              var os = ov.colStir || (ov.colStir = { legs: st.legs, d: st.d, s: st.s });
              if (field === "stirLegs") { os.legs = val; }
              if (field === "stirD") { os.d = val; }
              if (field === "stirS") { os.s = val; }
            } else {
              var oc = ov.colCage || (ov.colCage = { cornerDia: cg.cornerDia, sideDia: cg.sideDia, nx: cg.nx, ny: cg.ny });
              oc[field] = val;
            }
            redesignSingleMember(mid);
            renderCalcBookForMember(mid, true);
          }
        });
      } else {
        _H.lastCalcHtml = mdToHtml(_H.lastCalcMd);
        body.innerHTML = _H.lastCalcHtml;
      }

      $("calcPane").classList.remove("hidden");
      $("stagePanel").classList.add("split");
      if (keepScroll) { body.scrollTop = prevScroll; }
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }
      _H.draw();
    }

    function slabOverrideKey(sl) {
      if (!sl) { return ""; }
      if (sl.areaId != null) { return "A" + sl.areaId; }
      return "Y" + (sl.yjkSlabId || sl.label || "slab");
    }

    function resolveSlabDesignResult(sl) {
      if (!sl || !window.FrameDesign) { return null; }
      var key = slabOverrideKey(sl);
      var ov = _H.slabDesignOverrides[key] || {};
      var envId = ov.envId || _H.D.designEnv || "1";
      var codeConc = _H.D.designConc || "GB50010-2020";
      if (sl.areaId != null && _H.model && _H.model.areas) {
        var aObj = _H.model.areas.filter(function (a) { return a.id === sl.areaId; })[0];
        if (aObj && aObj.etype !== "slab") {
          var subElems = ((_H.ana && _H.ana.areaElems) || []).filter(function (ae) { return ae && ae.aid === aObj.id && ae.s; });
          var resShell = FrameDesign.designSlab(
            aObj, subElems,
            _H.areaSec[aObj.id] || { t: sl.t || 0.12 },
            _H.areaMat[aObj.id] || sl.mat || { label: "C30" },
            _H.areaRebar[aObj.id] || { grade: "HRB400" },
            { seismicId: _H.D.designSeismic || "none", envId: envId, codeConc: codeConc, overrides: ov, nodesMap: buildNodesMap() }
          );
          if (_H.designRes && _H.designRes.areas) { _H.designRes.areas[aObj.id] = resShell; }
          sl.r = resShell; sl.pi = resShell.planInfo; sl.ok = resShell.ok;
          return resShell;
        }
        if (aObj && aObj.etype === "slab") {
          var lcD0 = _H.loadCaseStore && _H.loadCaseStore.D && _H.loadCaseStore.D.areaLoads && _H.loadCaseStore.D.areaLoads[aObj.id];
          var lcL0 = _H.loadCaseStore && _H.loadCaseStore.L && _H.loadCaseStore.L.areaLoads && _H.loadCaseStore.L.areaLoads[aObj.id];
          var aSec0 = _H.areaSec[aObj.id] || { t: sl.t || 0.12 };
          var aMat0 = _H.areaMat[aObj.id] || sl.mat || { label: "C30" };
          var tM0 = Number(aSec0.t || 0.12);
          var qD0 = (lcD0 && isFinite(lcD0.qz)) ? Number(lcD0.qz) : 0;
          var qL0 = (lcL0 && isFinite(lcL0.qz)) ? Number(lcL0.qz) : 0;
          var effAutoSw0 = (_H.D.modelMode === "yjk" && _H.yjkProject) ? !!_H.yjkProject.autoSlabSelfWeight : !!_H.D.autoSlabSelfWeight;
          if (effAutoSw0 && !(lcD0 && lcD0._includesSlabSW)) {
            var gM0 = (aMat0 && aMat0.label && /^Q/i.test(aMat0.label)) ? 78.5 : 25.0;
            qD0 -= gM0 * tM0;
          }
          var resClsFree = FrameDesign.designClassicSlab({
            pts: sl.pts || (aObj.nodes || []).map(function (nid) { var nd = _H.nodeById(nid); return nd ? { x: nd.x, y: _H.nyo(nd) } : null; }).filter(Boolean),
            lx: sl.lx, ly: sl.ly, t: tM0, mat: aMat0,
            rebar: _H.areaRebar[aObj.id] || { grade: "HRB400" },
            loadMode: aObj.loadMode || sl.loadMode || "twoWay",
            loads: { D: qD0, L: qL0 },
            fixedEdges: sl.fixedEdges || (sl.r && sl.r.fixedEdges) || { L: false, R: false, B: false, T: false }
          }, { envId: envId, codeConc: codeConc, crackLim: (_H.D.overallCfg && _H.D.overallCfg.crackLim != null) ? Number(_H.D.overallCfg.crackLim) : undefined, slsControlRebar: !(_H.D.overallCfg && _H.D.overallCfg.slsControlRebar === false), overrides: ov });
          resClsFree.aid = aObj.id;
          resClsFree.loads = { D: qD0, L: qL0 };
          if (_H.designRes && _H.designRes.areas) { _H.designRes.areas[aObj.id] = resClsFree; }
          sl.r = resClsFree; sl.pi = resClsFree.planInfo; sl.ok = resClsFree.ok;
          return resClsFree;
        }
        if (_H.designRes && _H.designRes.areas && _H.designRes.areas[sl.areaId]) {
          return _H.designRes.areas[sl.areaId];
        }
      }
      var resCls = FrameDesign.designClassicSlab({
        pts: sl.pts, lx: sl.lx, ly: sl.ly, t: sl.t || 0.12,
        mat: sl.mat || { label: "C30" },
        loadMode: sl.loadMode || "twoWay",
        loads: sl.loads || { D: -5, L: -2 },
        fixedEdges: sl.fixedEdges || (sl.r && sl.r.fixedEdges) || { L: false, R: false, B: false, T: false }
      }, { envId: envId, codeConc: codeConc, crackLim: (_H.D.overallCfg && _H.D.overallCfg.crackLim != null) ? Number(_H.D.overallCfg.crackLim) : undefined, slsControlRebar: !(_H.D.overallCfg && _H.D.overallCfg.slsControlRebar === false), overrides: ov });
      sl.r = resCls; sl.pi = resCls.planInfo; sl.ok = resCls.ok;
      return resCls;
    }

    function findSelectedSlabForCalcBook() {
      if (_H.selectedSlabItem) { return _H.selectedSlabItem; }
      // 1. 自由 3D 或弹性壳板选中了面单元
      var aIds = Object.keys(_H.selAreas || {}).filter(function (k) { return _H.selAreas[k]; });
      if (aIds.length) {
        var aid = +aIds[0];
        var scNow = (window.FrameYJKUI && FrameYJKUI.getLastRebarScene && FrameYJKUI.getLastRebarScene())
          || (window.__lastPlanRebar && window.__lastPlanRebar.scene) || null;
        if (scNow && scNow.slabs) {
          var hitS = scNow.slabs.filter(function (s) { return s.areaId === aid; })[0];
          if (hitS) { return hitS; }
        }
        if (_H.designRes && _H.designRes.areas && _H.designRes.areas[aid] && _H.designRes.areas[aid].kind === "slab") {
          var ar = _H.designRes.areas[aid];
          var aRef = _H.areaById(aid);
          return {
            areaId: aid, label: "S" + aid, t: ar.t || 0.12, lx: ar.lx, ly: ar.ly,
            loadMode: ar.loadMode || (aRef && aRef.etype === "slab" ? (aRef.loadMode || "twoWay") : "femShell"),
            loads: ar.loads || null, fixedEdges: ar.fixedEdges || null,
            r: ar, pi: ar.planInfo, ok: ar.ok
          };
        }
      }
      // 2. YJK 2D 建模视图选中了标准层楼板
      if (window.FrameYJKUI && FrameYJKUI.getSelSet && _H.yjkProject) {
        var ySel = FrameYJKUI.getSelSet();
        if (ySel && Array.isArray(ySel.slabs) && ySel.slabs.length) {
          var sid = ySel.slabs[0];
          var scY = FrameYJKUI.getLastRebarScene && FrameYJKUI.getLastRebarScene();
          if (scY && scY.slabs) {
            var hitY = scY.slabs.filter(function (s) { return s.yjkSlabId === sid || s.label === sid; })[0];
            if (hitY) { return hitY; }
          }
          var sfList = _H.yjkProject.stdFloors || [];
          for (var fi = 0; fi < sfList.length; fi++) {
            var sf = sfList[fi];
            var slRaw = (sf.slabs || []).filter(function (s) { return s.id === sid; })[0];
            if (slRaw) {
              var nMp = {}; (sf.nodes || []).forEach(function (n) { nMp[n.id] = n; });
              var pts = (slRaw.nodeIds || []).map(function (id) { return nMp[id]; }).filter(Boolean).map(function (p) { return { x: p.x, y: p.y }; });
              return { areaId: null, yjkSlabId: slRaw.id, label: slRaw.id, pts: pts, t: slRaw.t || 0.12, mat: slRaw.mat || { label: "C30" }, loadMode: slRaw.loadMode || "twoWay", loads: slRaw.loads || { D: -5, L: -2 } };
            }
          }
        }
      }
      return null;
    }

    function renderCalcBookForSlab(sl, keepScroll) {
      if (!sl || !window.FrameDesign) { return; }
      var r = resolveSlabDesignResult(sl);
      if (!r) { return; }
      if (_H.toolboxOpen) { _H.closeToolbox(); }
      _H.calcPaneMode = "slab";
      _H.currentCalcMid = null;
      _H.currentCalcSlab = sl;
      _H.selectedSlabItem = sl;
      var body = $("calcBody");
      var prevScroll = keepScroll ? body.scrollTop : 0;
      var lbl = sl.label || (sl.areaId != null ? ("S" + sl.areaId) : "楼板");
      var isDetail = (_H.D.calcDetailMode || "detail") !== "simple";
      _H.lastCalcTitle = "楼板 " + lbl + (isDetail ? " 详细计算书" : " 简明计算书");
      _H.lastCalcMd = FrameDesign.mdSlabCalcBook ? FrameDesign.mdSlabCalcBook(sl, r) : "";
      $("calcTitle").textContent = _H.lastCalcTitle;

      if (window.FrameCalcBook && FrameCalcBook.renderSlabHtml) {
        _H.lastCalcHtml = FrameCalcBook.renderSlabHtml(sl, r, {
          isLight: !!_H.D.light,
          detailMode: _H.D.calcDetailMode || "detail"
        });
        body.innerHTML = _H.lastCalcHtml;
        var sKey = slabOverrideKey(sl);
        FrameCalcBook.bindInteractions(body, {
          onEnvChange: function (val) {
            var ov = _H.slabDesignOverrides[sKey] || (_H.slabDesignOverrides[sKey] = {});
            ov.envId = val;
            renderCalcBookForSlab(sl, true);
          },
          onModeChange: function (mode) {
            _H.D.calcDetailMode = mode;
            renderCalcBookForSlab(sl, true);
          },
          onResetOverrides: function () {
            delete _H.slabDesignOverrides[sKey];
            renderCalcBookForSlab(sl, true);
          },
          onSlabBarTune: function (posKey, field, val) {
            var ov = _H.slabDesignOverrides[sKey] || (_H.slabDesignOverrides[sKey] = {});
            if (!ov.bars) { ov.bars = {}; }
            var curSec = (r.sections || []).filter(function (s) { return s.key === posKey; })[0];
            var ob = ov.bars[posKey] || (ov.bars[posKey] = {
              dia: curSec ? curSec.spec.dia : 8,
              gap: curSec ? curSec.spec.gap : 150
            });
            ob[field] = val;
            renderCalcBookForSlab(sl, true);
          }
        });
      } else {
        _H.lastCalcHtml = mdToHtml(_H.lastCalcMd);
        body.innerHTML = _H.lastCalcHtml;
      }

      $("calcPane").classList.remove("hidden");
      $("stagePanel").classList.add("split");
      if (keepScroll) { body.scrollTop = prevScroll; }
      updateDesignBrief();
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }
      _H.draw();
    }
    function openOverallReport(keepScroll) {
      if (!window.FrameOverallReport) { alert("缺少 overall_report.js，请与本页面放在同一目录"); return; }
      if (_H.toolboxOpen) { _H.closeToolbox(); }
      if (!_H.designRes) {
        _H.designKeep = true; _H.rebuild({ sync: true, skipAutoChain: true }); runDesignFromUI();
        if (!_H.designRes) { return; }
      }
      var rep = evaluateOverallFromUI();
      if (!rep) { return; }
      _H.calcPaneMode = "overall";
      _H.currentCalcMid = null;
      _H.currentCalcSlab = null;
      var body = $("calcBody");
      var prevScroll = keepScroll ? body.scrollTop : 0;
      var rMode = (_H.D.overallReportMode === "brief") ? "brief" : "detail";
      _H.lastCalcTitle = (rMode === "brief" ? "结构综合指标汇总表（简洁版 · " : "结构综合指标详细计算书（11章 · ") + rep.itemStats.total + "项）";
      _H.lastCalcMd = "";
      _H.lastCalcHtml = FrameOverallReport.renderHtml(rep, { isLight: !!_H.D.light, reportMode: rMode });
      $("calcTitle").textContent = _H.lastCalcTitle;
      body.innerHTML = _H.lastCalcHtml;
      function downloadReportDoc(filename, content, mime) {
        var blob = new Blob(["\ufeff" + content], { type: mime });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click();
        setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100);
      }
      FrameOverallReport.bindInteractions(body, {
        onOpenMember: function (mid) {
          _H.selNodes = {}; _H.selMembers = {}; _H.selAreas = {}; _H.selCuts = {}; _H.selYjkSlab = null;
          _H.selMembers[mid] = true;
          updateDesignBrief();
          renderCalcBookForMember(mid, false);
        },
        onModeChange: function (newMode) {
          _H.D.overallReportMode = (newMode === "brief") ? "brief" : "detail";
          openOverallReport(false);
        },
        onOpenParams: function () {
          openOverallDialog();
        },
        onExportHtml: function () {
          var doc = FrameOverallReport.buildExportHtml(rep, { reportMode: rMode, asWord: false });
          downloadReportDoc("FrameLab_综合指标计算书_" + (rMode === "brief" ? "简洁版" : "详细版") + ".html", doc, "text/html;charset=utf-8");
        },
        onExportWord: function () {
          var doc = FrameOverallReport.buildExportHtml(rep, { reportMode: rMode, asWord: true });
          downloadReportDoc("FrameLab_综合指标计算书_" + (rMode === "brief" ? "简洁版" : "详细版") + ".doc", doc, "application/msword;charset=utf-8");
        },
        onCopyText: function () {
          var txt = FrameOverallReport.toYjkPlainText(rep);
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(txt).then(function () { alert("已复制结构综合指标纯文本摘要到剪贴板。"); }, function () { alert(txt.slice(0, 1200)); });
          } else {
            try {
              var ta = document.createElement("textarea"); ta.value = txt; document.body.appendChild(ta); ta.select();
              document.execCommand("copy"); document.body.removeChild(ta);
              alert("已复制结构综合指标纯文本摘要到剪贴板。");
            } catch (eC) { alert("复制失败，请使用「导出 HTML / Word」。"); }
          }
        }
      });
      $("calcPane").classList.remove("hidden");
      $("stagePanel").classList.add("split");
      if (keepScroll) { body.scrollTop = prevScroll; }
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }
      _H.draw();
    }
    function printCalcBook(isPdf) {
      if (!_H.lastCalcHtml && !_H.lastCalcMd) { alert("请先生成详细计算书或总体指标报表"); return; }
      var printHtml = _H.lastCalcHtml;
      if (_H.calcPaneMode === "foundation" && window._activeFndCalc && window.FrameProTools) {
        printHtml = FrameProTools.renderFoundationCalcHtml(window._activeFndCalc.item, window._activeFndCalc.res, {
          isLight: true, forPrint: true
        });
      } else if (_H.calcPaneMode === "overall" && _H.overallRes && window.FrameOverallReport) {
        printHtml = FrameOverallReport.renderHtml(_H.overallRes, {
          isLight: true, forPrint: true,
          reportMode: (_H.D.overallReportMode === "brief") ? "brief" : "detail"
        });
      } else if (_H.calcPaneMode === "spectrum" && _H.rsRes && window.FrameResponseSpectrum) {
        printHtml = FrameResponseSpectrum.renderReportHtml(_H.rsRes, { isLight: true, forPrint: true });
      } else if (_H.calcPaneMode === "slab" && _H.currentCalcSlab && window.FrameCalcBook && FrameCalcBook.renderSlabHtml) {
        var rSlPrint = resolveSlabDesignResult(_H.currentCalcSlab);
        if (rSlPrint) {
          printHtml = FrameCalcBook.renderSlabHtml(_H.currentCalcSlab, rSlPrint, {
            isLight: true, detailMode: _H.D.calcDetailMode || "detail"
          });
        }
      } else if (_H.currentCalcMid != null && _H.designRes && _H.designRes.members[_H.currentCalcMid] && window.FrameCalcBook) {
        var m = _H.memberById(_H.currentCalcMid);
        if (m) {
          printHtml = FrameCalcBook.renderHtml(m, _H.designRes.members[_H.currentCalcMid], {
            isLight: true, detailMode: _H.D.calcDetailMode || "detail",
            combos: (_H.designRes && _H.designRes.combos) || _H.loadCombos
          });
        }
      }
      $("printArea").innerHTML = printHtml;
      if (isPdf) {
        try { alert("在打印对话框的目的地中选择“另存为 PDF”即可输出高清矢量图 PDF。"); } catch (e) {}
      }
      window.print();
    }
    function closeCalcBook() {
      _H.currentCalcMid = null;
      _H.currentCalcSlab = null;
      _H.calcPaneMode = "member";
      $("calcPane").classList.add("hidden");
      $("stagePanel").classList.remove("split");
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }
      _H.draw();
    }
    function isCalcPaneOpen() {
      var cp = $("calcPane");
      return !!(cp && !cp.classList.contains("hidden"));
    }
    function openBookForSelected(opts) {
      if (!window.FrameDesign) { alert("缺少 design.js"); return; }
      var forceOpen = !!(opts && opts.forceOpen);
      var paneOpen = isCalcPaneOpen();
      var ids = Object.keys(_H.selMembers);
      if (ids.length) {
        var mid = +ids[0];
        if (!forceOpen && paneOpen && _H.calcPaneMode === "member" && _H.currentCalcMid === mid) {
          closeCalcBook();
          return;
        }
        if (!_H.designRes) { runDesignFromUI(); if (!_H.designRes) { return; } }
        var m = _H.memberById(mid), r = _H.designRes.members[mid];
        if (!m || !r) { return; }
        renderCalcBookForMember(mid, false);
        _H.showTab("design");
        return;
      }
      var slItem = findSelectedSlabForCalcBook();
      if (slItem) {
        if (!forceOpen && paneOpen && _H.calcPaneMode === "slab" && _H.currentCalcSlab && slabOverrideKey(_H.currentCalcSlab) === slabOverrideKey(slItem)) {
          closeCalcBook();
          return;
        }
        if (!_H.designRes) { runDesignFromUI(); }
        renderCalcBookForSlab(slItem, false);
        _H.showTab("design");
        return;
      }
      if (!forceOpen && paneOpen && (_H.calcPaneMode === "member" || _H.calcPaneMode === "slab")) {
        closeCalcBook();
        return;
      }
      alert("请先选中一根杆件或一块楼板");
    }


    /* ================= 工况切换条 & YJK 荷载组合管理弹窗 ================= */

    function refreshLoadCaseUI() {
      if (!window.FrameLoadCases) { return; }
      var bar = $("lc-edit-bar");
      if (bar) {
        var dispIds = FrameLoadCases.listDisplayCaseIds ? FrameLoadCases.listDisplayCaseIds(_H.loadCaseStore) : FrameLoadCases.CASE_ORDER;
        bar.innerHTML = dispIds.map(function (cid) {
          var meta = FrameLoadCases.STANDARD_CASES[cid] || { short: cid, name: cid, desc: cid };
          var cnt = FrameLoadCases.countCaseItems(_H.loadCaseStore[cid]);
          var extra = (cid === "D" && _H.D.autoSelfWeight) ? "+自重" : "";
          return '<button type="button" class="lc-pill' + (_H.activeEditCase === cid ? " active" : "") + '" data-lc="' + cid + '" title="' + meta.desc + '">'
            + meta.short + ' ' + meta.name + '<span class="lc-cnt">' + cnt + extra + '</span></button>';
        }).join("");
      }
      var info = $("lc-edit-info");
      if (info) {
        var curMeta = FrameLoadCases.STANDARD_CASES[_H.activeEditCase] || { short: _H.activeEditCase, name: "" };
        info.textContent = "当前编辑工况：" + curMeta.short + " " + curMeta.name + "（设计时自动包络全部非空工况）";
      }
      var ribLc = $("rib-lc-seg");
      if (ribLc) {
        var rbs = ribLc.querySelectorAll("button[data-rlc]");
        for (var ri = 0; ri < rbs.length; ri++) {
          rbs[ri].classList.toggle("active", rbs[ri].getAttribute("data-rlc") === _H.activeEditCase);
        }
      }
      if (typeof _H.renderLoadStorySummary3D === "function") { _H.renderLoadStorySummary3D(); }
      var sw = $("chk-selfweight");
      if (sw) { sw.checked = !!_H.D.autoSelfWeight; }
      var slSwWrap = $("chk-slab-selfweight-wrap");
      var slSwChk = $("chk-slab-selfweight");
      if (slSwWrap) {
        slSwWrap.classList.remove("hidden");
        if (slSwChk) { slSwChk.checked = _H.effectiveAutoSlabSW(); }
      }

      var opts = ['<option value="ALL_SUM">全部工况叠加 (1.0×各工况)</option>'];
      var activeIds = FrameLoadCases.activeCaseIds(_H.loadCaseStore, { autoSelfWeight: !!_H.D.autoSelfWeight });
      opts.push('<optgroup label="单荷载工况">');
      activeIds.forEach(function (cid) {
        var meta = FrameLoadCases.STANDARD_CASES[cid] || { name: cid };
        opts.push('<option value="CASE:' + cid + '">工况 ' + cid + '（' + meta.name + '）</option>');
      });
      opts.push('</optgroup>');
      if (_H.loadCombos && _H.loadCombos.length) {
        opts.push('<optgroup label="规范荷载组合 (YJK)">');
        _H.loadCombos.filter(function (c) { return c.enabled !== false; }).forEach(function (c) {
          opts.push('<option value="COMBO:' + c.id + '">' + c.name + '</option>');
        });
        opts.push('</optgroup>');
      }
      if (_H.rsRes && _H.rsRes.ok) {
        var rsDirs = Object.keys(_H.rsRes.directions || {});
        if (rsDirs.length) {
          opts.push('<optgroup label="反应谱地震工况 (' + _H.rsRes.method + ')">');
          rsDirs.forEach(function (dk) {
            var dObj = _H.rsRes.directions[dk];
            opts.push('<option value="SPEC:' + dk + '">' + (dObj.label || dk) + '（V0=' + dObj.baseShear.toFixed(1) + 'kN）</option>');
          });
          opts.push('</optgroup>');
        }
        if (_H.rsRes.modes && _H.rsRes.modes.length) {
          opts.push('<optgroup label="自振模态振型 (Modal)">');
          _H.rsRes.modes.forEach(function (md) {
            var modeTag = md.isTorsion ? "扭转" : (md.isVertOnly ? "竖向" : (md.uxFactor >= md.uyFactor ? "X平动" : "Y平动"));
            opts.push('<option value="MODE:' + md.mode + '">振型 M' + md.mode + '（T=' + md.T.toFixed(3) + 's · ' + modeTag + '）</option>');
          });
          opts.push('</optgroup>');
        }
      }
      if (_H.buckleRes && _H.buckleRes.ok && _H.buckleRes.modes && _H.buckleRes.modes.length) {
        opts.push('<optgroup label="屈曲失稳模态 (Buckling)">');
        _H.buckleRes.modes.forEach(function (md) {
          var locTag = md.isLocal ? " · 局部" : (md.mode === _H.buckleRes.governingGlobalMode ? " · 控制" : "");
          var dirTag = md.domDir || "";
          opts.push('<option value="BUCKLE:' + md.mode + '">屈曲 M' + md.mode + '（λcr=' + (isFinite(md.lambdaCr) ? md.lambdaCr.toFixed(3) : "—") + (dirTag ? (' · ' + dirTag) : "") + locTag + '）</option>');
        });
        opts.push('</optgroup>');
        var impModes = (_H.buckleRes.selectedModes && _H.buckleRes.selectedModes.length)
          ? _H.buckleRes.selectedModes.slice(0, 3)
          : [_H.buckleRes.governingGlobalMode || 1];
        var impAmpMm = (_H.designRes && _H.designRes.secondOrder && _H.designRes.secondOrder.imperfectionAmp > 0)
          ? (_H.designRes.secondOrder.imperfectionAmp * 1000)
          : (function () {
              var bcfg = getBucklingCfg();
              var gd = (window.FrameSecondOrder && FrameSecondOrder.computeModelSpanAndHeight)
                ? FrameSecondOrder.computeModelSpanAndHeight(_H.model, _H.D.dim === "3d")
                : { span: 10, height: 10 };
              if (bcfg.imperfectionBase === "L_300") { return (gd.span / 300) * 1000; }
              if (bcfg.imperfectionBase === "custom") { return (gd.height / Math.max(50, Number(bcfg.imperfectionDenom) || 250)) * 1000; }
              return (gd.height / 250) * 1000;
            })();
        opts.push('<optgroup label="整体初始几何缺陷 (一致缺陷模态法)">');
        impModes.forEach(function (mNo) {
          opts.push('<option value="IMPERF:' + mNo + ':pos">初始缺陷 B' + mNo + ' (+Δ0 = ' + impAmpMm.toFixed(1) + 'mm)</option>');
          opts.push('<option value="IMPERF:' + mNo + ':neg">初始缺陷 B' + mNo + ' (-Δ0 = ' + impAmpMm.toFixed(1) + 'mm)</option>');
        });
        opts.push('</optgroup>');
      }
      var htmlOpts = opts.join("");
      ["view-lc-rib", "chk-lc-rib"].forEach(function (sid) {
        var sel = $(sid);
        if (!sel) { return; }
        sel.innerHTML = htmlOpts;
        var want = _H.D.viewCase || "ALL_SUM";
        sel.value = want;
        if (sel.value !== want) { sel.value = "ALL_SUM"; }
      });
    }

    function renderComboModalTable() {
      if (!window.FrameLoadCases) { return; }
      var activeIds = FrameLoadCases.activeCaseIds(_H.loadCaseStore, { autoSelfWeight: !!_H.D.autoSelfWeight });
      var info = $("comboActiveInfo");
      if (info) {
        info.textContent = "活跃工况：" + activeIds.map(function (id) {
          var m = FrameLoadCases.STANDARD_CASES[id];
          return id + "(" + (m ? m.name : id) + ")";
        }).join("、") + " ｜ 规范：" + (_H.D.loadCode || "GB55001");
      }
      var wrap = $("comboTableWrap");
      if (!wrap) { return; }
      var rows = _H.loadCombos.map(function (c, idx) {
        return '<tr>'
          + '<td style="text-align:center"><input type="checkbox" data-cmb-toggle="' + idx + '"' + (c.enabled !== false ? " checked" : "") + '/></td>'
          + '<td><b>' + c.id + '</b></td>'
          + '<td style="text-align:center">' + c.category + '</td>'
          + '<td style="text-align:left"><code>' + c.formula + '</code></td>'
          + '<td style="text-align:left">' + (c.note || "") + '</td>'
          + '<td style="text-align:center"><button type="button" class="ibtn" data-cmb-del="' + idx + '">删</button></td>'
          + '</tr>';
      }).join("");
      wrap.innerHTML = '<div class="cb-tbl-wrap"><table class="cb-tbl"><thead><tr><th>启用</th><th>编号</th><th>类别</th><th>组合系数公式</th><th>说明</th><th>操作</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    }
    function openComboModal() {
      _H.ensureCombosUpToDate(false);
      renderComboModalTable();
      $("comboModal").classList.remove("hidden");
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }
    }
    function closeComboModal() {
      $("comboModal").classList.add("hidden");
      if (typeof _H.syncRibbonToggles === "function") { _H.syncRibbonToggles(); }
    }

    if ($("lc-edit-bar")) {
      $("lc-edit-bar").addEventListener("click", function (ev) {
        var b = ev.target;
        while (b && b !== $("lc-edit-bar") && !b.getAttribute("data-lc")) { b = b.parentNode; }
        if (!b || !b.getAttribute || !b.getAttribute("data-lc")) { return; }
        _H.activeEditCase = b.getAttribute("data-lc");
        _H.syncActiveCaseRefs();
        // 若查看工况当前处于单工况模式，联动切到同工况
        if (_H.D.viewCase && _H.D.viewCase.indexOf("CASE:") === 0) {
          _H.D.viewCase = "CASE:" + _H.activeEditCase;
          if (_H.caseAnas && _H.caseAnas[_H.activeEditCase] && _H.caseAnas[_H.activeEditCase].ok) {
            _H.ana = _H.caseAnas[_H.activeEditCase];
          }
        }
        refreshLoadCaseUI();
        _H.updatePopup();
        _H.draw();
      });
    }
    if ($("rib-lc-seg")) {
      $("rib-lc-seg").addEventListener("click", function (ev) {
        var b = ev.target && ev.target.closest ? ev.target.closest("button[data-rlc]") : null;
        if (!b) { return; }
        var cid = b.getAttribute("data-rlc");
        if (!cid || !_H.loadCaseStore || !_H.loadCaseStore[cid]) { return; }
        _H.activeEditCase = cid;
        _H.syncActiveCaseRefs();
        if (_H.D.viewCase && _H.D.viewCase.indexOf("CASE:") === 0) {
          _H.D.viewCase = "CASE:" + _H.activeEditCase;
          if (_H.caseAnas && _H.caseAnas[_H.activeEditCase] && _H.caseAnas[_H.activeEditCase].ok) {
            _H.ana = _H.caseAnas[_H.activeEditCase];
          }
        }
        refreshLoadCaseUI();
        _H.updatePopup();
        _H.draw();
      });
    }
    if ($("chk-selfweight")) {
      $("chk-selfweight").addEventListener("change", function () {
        _H.D.autoSelfWeight = $("chk-selfweight").checked;
        _H.ensureCombosUpToDate(false);
        _H.rebuild();
      });
    }
    if ($("chk-slab-selfweight")) {
      $("chk-slab-selfweight").addEventListener("change", function () {
        var on = !!this.checked;
        _H.D.autoSlabSelfWeight = on;
        if (_H.D.modelMode === "yjk" && window.FrameYJKUI && FrameYJKUI.setAutoSlabSelfWeight) {
          FrameYJKUI.setAutoSlabSelfWeight(on);
        } else {
          if (_H.D.createDefaults) {
            if (on && Math.abs((_H.D.createDefaults.slabD || 0) - (-5)) < 1e-6) { _H.D.createDefaults.slabD = -2.0; }
            else if (!on && Math.abs((_H.D.createDefaults.slabD || 0) - (-2)) < 1e-6) { _H.D.createDefaults.slabD = -5.0; }
          }
          _H.ensureCombosUpToDate(false);
          refreshLoadCaseUI();
          _H.rebuild();
        }
      });
    }
    if ($("autoLoadsToggle") && $("load-card-auto-body")) {
      $("autoLoadsToggle").addEventListener("click", function () {
        var b = $("load-card-auto-body");
        var willOpen = b.classList.contains("hidden");
        b.classList.toggle("hidden", !willOpen);
        this.classList.toggle("open", willOpen);
      });
    }
    if ($("view-lc-rib")) {
      $("view-lc-rib").addEventListener("change", function () {
        _H.D.viewCase = $("view-lc-rib").value;
        if ($("chk-lc-rib")) { $("chk-lc-rib").value = _H.D.viewCase; }
        // 切换到单荷载工况查看时，同步更新编辑工况以联动 3D/2D 荷载符号与明细面板
        if (_H.D.viewCase && _H.D.viewCase.indexOf("CASE:") === 0) {
          var cidSync = _H.D.viewCase.slice(5);
          if (_H.loadCaseStore && _H.loadCaseStore[cidSync]) {
            _H.activeEditCase = cidSync;
            _H.syncActiveCaseRefs();
          }
        }
        _H.applyViewCaseFromCache();
      });
    }
    if ($("chk-lc-rib")) {
      $("chk-lc-rib").addEventListener("change", function () {
        _H.D.viewCase = $("chk-lc-rib").value;
        if ($("view-lc-rib")) { $("view-lc-rib").value = _H.D.viewCase; }
        if (_H.D.viewCase && _H.D.viewCase.indexOf("CASE:") === 0) {
          var cidSync2 = _H.D.viewCase.slice(5);
          if (_H.loadCaseStore && _H.loadCaseStore[cidSync2]) {
            _H.activeEditCase = cidSync2;
            _H.syncActiveCaseRefs();
          }
        }
        _H.applyViewCaseFromCache();
        if (_H.D.menu === "check") { runModelCheck({ silent: false }); }
      });
    }
    if ($("btn-rs-run")) {
      $("btn-rs-run").addEventListener("click", function () {
        var selEng = $("sel-solver-engine");
        if (selEng && selEng.value === "opensees") {
          if (window.FrameXara && typeof FrameXara.runSpectrumFromUI === "function") {
            FrameXara.runSpectrumFromUI({}).catch(function () {});
          } else if ($("btn-rs-xara")) {
            $("btn-rs-xara").click();
          }
          return;
        }
        runResponseSpectrumAsync({ silent: false });
      });
    }
    if ($("btn-rs-report")) {
      $("btn-rs-report").addEventListener("click", function () {
        if (isCalcPaneOpen() && _H.calcPaneMode === "spectrum") {
          closeCalcBook();
          return;
        }
        if ((!_H.rsRes || !_H.rsRes.ok) && window.FrameCompute) {
          runResponseSpectrumAsync({ silent: false, keepView: true }).then(function (r) {
            if (r && r.ok) { openResponseSpectrumReport(false); }
          });
        } else {
          openResponseSpectrumReport(false);
        }
      });
    }
    if ($("btn-rs-cfg")) {
      $("btn-rs-cfg").addEventListener("click", function () {
        openOverallDialog("seismic");
      });
    }
    if ($("btn-buckle-run")) {
      $("btn-buckle-run").addEventListener("click", function () {
        var selEng = $("sel-solver-engine");
        if (selEng && selEng.value === "opensees") {
          if (window.FrameXara && typeof FrameXara.runBucklingFromUI === "function") {
            FrameXara.runBucklingFromUI({}).catch(function () {});
          } else if ($("btn-buckle-xara")) {
            $("btn-buckle-xara").click();
          }
          return;
        }
        runBucklingAsync({ silent: false });
      });
    }
    if ($("btn-buckle-report")) {
      $("btn-buckle-report").addEventListener("click", function () {
        if (isCalcPaneOpen() && _H.calcPaneMode === "buckling") {
          closeCalcBook();
          return;
        }
        if ((!_H.buckleRes || !_H.buckleRes.ok) && window.FrameCompute) {
          runBucklingAsync({ silent: false, keepView: true }).then(function (r) {
            if (r && r.ok) { openBucklingReport(false); }
          });
        } else {
          openBucklingReport(false);
        }
      });
    }
    if ($("btn-buckle-cfg")) {
      $("btn-buckle-cfg").addEventListener("click", function () {
        openBuckleCfgModal();
      });
    }

    if ($("buckleCfgClose")) { $("buckleCfgClose").addEventListener("click", closeBuckleCfgModal); }
    if ($("bk-cfg-refmode")) {
      $("bk-cfg-refmode").addEventListener("change", function () {
        var row = $("bk-cfg-refcase-row");
        if (row) { row.style.display = ($("bk-cfg-refmode").value === "all_uls") ? "none" : ""; }
      });
    }
    if ($("btnBuckleCfgSave")) {
      $("btnBuckleCfgSave").addEventListener("click", function () {
        saveBuckleCfgFromModal();
        closeBuckleCfgModal();
      });
    }
    if ($("btnBuckleCfgRun")) {
      $("btnBuckleCfgRun").addEventListener("click", function () {
        saveBuckleCfgFromModal();
        closeBuckleCfgModal();
        runBucklingAsync({ silent: false });
      });
    }
    if ($("staleBuckleClose")) { $("staleBuckleClose").addEventListener("click", function () { resolveStaleBucklingModal("cancel"); }); }
    if ($("btnStaleBuckleContinue")) { $("btnStaleBuckleContinue").addEventListener("click", function () { resolveStaleBucklingModal("continue"); }); }
    if ($("btnStaleBuckleRecalc")) { $("btnStaleBuckleRecalc").addEventListener("click", function () { resolveStaleBucklingModal("recalc"); }); }
    window.__onXaraBucklingResult = function (osRes, cmp) {
      _H.buckleOsRes = osRes;
      _H.buckleCrossCheck = cmp || ((_H.buckleRes && _H.buckleRes.ok && window.FrameXara && FrameXara.compareBuckling)
        ? FrameXara.compareBuckling(_H.buckleRes, osRes) : null);
      if (!$("calcPane").classList.contains("hidden") && _H.calcPaneMode === "buckling") {
        openBucklingReport(true);
      } else if (_H.buckleRes && _H.buckleRes.ok) {
        openBucklingReport(false);
      }
    };
    if ($("ds-mem-kind")) {
      $("ds-mem-kind").addEventListener("change", function () {
        var val = $("ds-mem-kind").value;
        var ids = Object.keys(_H.selMembers);
        if (!ids.length) { return; }
        ids.forEach(function (k) {
          if (val === "auto") { delete _H.memDesignKind[+k]; }
          else { _H.memDesignKind[+k] = val; }
        });
        if (_H.designRes) {
          ids.forEach(function (k) { redesignSingleMember(+k); });
          if (_H.currentCalcMid != null && _H.selMembers[_H.currentCalcMid]) {
            renderCalcBookForMember(_H.currentCalcMid, true);
          }
        } else {
          updateDesignBrief();
        }
      });
    }
    if ($("btn-combos")) { $("btn-combos").addEventListener("click", openComboModal); }
    if ($("btn-combos-load")) { $("btn-combos-load").addEventListener("click", openComboModal); }
    if ($("comboModalClose")) { $("comboModalClose").addEventListener("click", closeComboModal); }
    if ($("btnComboRegen")) {
      $("btnComboRegen").addEventListener("click", function () {
        _H.ensureCombosUpToDate(true);
        renderComboModalTable();
      });
    }
    if ($("comboTableWrap")) {
      $("comboTableWrap").addEventListener("change", function (ev) {
        var idx = ev.target && ev.target.getAttribute("data-cmb-toggle");
        if (idx != null && _H.loadCombos[+idx]) {
          _H.loadCombos[+idx].enabled = ev.target.checked;
          _H.combosCustom = true;
        }
      });
      $("comboTableWrap").addEventListener("click", function (ev) {
        var idx = ev.target && ev.target.getAttribute("data-cmb-del");
        if (idx != null) {
          _H.loadCombos.splice(+idx, 1);
          _H.combosCustom = true;
          renderComboModalTable();
        }
      });
    }
    if ($("btnComboAdd")) {
      $("btnComboAdd").addEventListener("click", function () {
        if (!window.FrameLoadCases) { return; }
        var cat = $("cmb-add-cat").value;
        var fac = {};
        FrameLoadCases.CASE_ORDER.forEach(function (cid) {
          var v = parseFloat($("cmb-f-" + cid).value) || 0;
          if (Math.abs(v) > 1e-9) { fac[cid] = v; }
        });
        if (!Object.keys(fac).length) { alert("请至少输入一个非零荷载系数"); return; }
        var formula = FrameLoadCases.formatComboFormula(fac);
        var id = (cat === "ULS" ? "UC" : cat === "SLS-k" ? "KC" : "QC") + (_H.loadCombos.length + 1);
        _H.loadCombos.push({
          id: id, name: "自定义 " + id + ": " + formula, category: cat,
          enabled: true, seismic: !!(fac.Ex || fac.Ey), note: "用户自定义", factors: fac, formula: formula
        });
        _H.combosCustom = true;
        renderComboModalTable();
      });
    }
    if ($("btnComboApply")) {
      $("btnComboApply").addEventListener("click", function () {
        closeComboModal();
        refreshLoadCaseUI();
        if (_H.ana && _H.ana.ok) { runDesignFromUI(); }
      });
    }


    return {
      applyOverallCfgToUI: applyOverallCfgToUI,
      applyOverallDialogChanges: applyOverallDialogChanges,
      applyOverallPresetMode: applyOverallPresetMode,
      buildCheckCtx: buildCheckCtx,
      checkAutoWindAgainstOverall: checkAutoWindAgainstOverall,
      checkRsAgainstOverall: checkRsAgainstOverall,
      clearAutoWindLoads: clearAutoWindLoads,
      clearCheckHighlight: clearCheckHighlight,
      closeCalcBook: closeCalcBook,
      closeCheckRulesModal: closeCheckRulesModal,
      closeOverallDialog: closeOverallDialog,
      computeWindGeomSig: computeWindGeomSig,
      drawCheckOverlay3D: drawCheckOverlay3D,
      ensureCheckRuleConfig: ensureCheckRuleConfig,
      ensureOverallCfg: ensureOverallCfg,
      evaluateOverallFromUI: evaluateOverallFromUI,
      executeBatchSafeFix: executeBatchSafeFix,
      executeCheckFix: executeCheckFix,
      expandYjkTargetsToIds: expandYjkTargetsToIds,
      exportCheckReport: exportCheckReport,
      getEffectiveColorMode: getEffectiveColorMode,
      getPersistentColorStats: getPersistentColorStats,
      getSpectrumStatus: getSpectrumStatus,
      isCalcPaneOpen: isCalcPaneOpen,
      matchYjkSlabTargets: matchYjkSlabTargets,
      normalizeColorMode: normalizeColorMode,
      openBookForSelected: openBookForSelected,
      openCheckRulesModal: openCheckRulesModal,
      openOverallModal: openOverallModal,
      openOverallReport: openOverallReport,
      openStabilityAuditReport: openStabilityAuditReport,
      openResponseSpectrumReport: openResponseSpectrumReport,
      previewModeShape: previewModeShape,
      previewSpectrumDirection: previewSpectrumDirection,
      printCalcBook: printCalcBook,
      refreshAutoWindFromOverall: refreshAutoWindFromOverall,
      refreshLoadCaseUI: refreshLoadCaseUI,
      refreshModelNotices: refreshModelNotices,
      renderCalcBookForMember: renderCalcBookForMember,
      renderCalcBookForSlab: renderCalcBookForSlab,
      renderCheckAutoTab: renderCheckAutoTab,
      renderCheckRulesModal: renderCheckRulesModal,
      resetCheckRulesDefault: resetCheckRulesDefault,
      resolveEffectiveCheckHighlight: resolveEffectiveCheckHighlight,
      resolveStaleSpectrumModal: resolveStaleSpectrumModal,
      runDesignAsync: runDesignAsync,
      runDesignFromUI: runDesignFromUI,
      runDesignWithCheck: runDesignWithCheck,
      runFullDesignProcess: runFullDesignProcess,
      runModelCheck: runModelCheck,
      runResponseSpectrumAsync: runResponseSpectrumAsync,
      runResponseSpectrumFromUI: runResponseSpectrumFromUI,
      saveCheckRuleConfigToStorage: saveCheckRuleConfigToStorage,
      setAutoLoads: setAutoLoads,
      setCheckCategoryEnabled: setCheckCategoryEnabled,
      setCheckRuleEnabled: setCheckRuleEnabled,
      setCheckSub: setCheckSub,
      setCheckViz: setCheckViz,
      setColorMode: setColorMode,
      syncColorModeUI: syncColorModeUI,
      syncRsUI: syncRsUI,
      syncSolverFromOverall: syncSolverFromOverall,
      updateAnaMechBrief: updateAnaMechBrief,
      updateAutoLoadsUI: updateAutoLoadsUI,
      updateCheckGateBanner: updateCheckGateBanner,
      updateCheckLegend: updateCheckLegend,
      updateCheckProbe: updateCheckProbe,
      updateDesignBrief: updateDesignBrief,
      updateDesignSummary: updateDesignSummary,
      updateOverallCfgBrief: updateOverallCfgBrief,
      updateRsSummary: updateRsSummary,
      getBucklingCfg: getBucklingCfg,
      updateBuckleSummary: updateBuckleSummary,
      runBucklingAsync: runBucklingAsync,
      runBucklingFromUI: runBucklingFromUI,
      previewBuckleMode: previewBuckleMode,
      previewGlobalImperfection: previewGlobalImperfection,
      openBucklingReport: openBucklingReport,
      openBuckleCfgModal: openBuckleCfgModal,
      resolveStaleBucklingModal: resolveStaleBucklingModal
    };
  }

  global.FrameAnalysisUI = { init: init };
})(typeof window !== 'undefined' ? window : globalThis);
