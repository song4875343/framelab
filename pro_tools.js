/* FrameLab 专业工程扩展工具集：
 * 1) GB 50007 柱下独立基础简算与选型闭环
 * 2) 设计面板超限构件排行（点击直达高亮+计算书）
 * 3) SAP2000 风格表格化批量编辑 + Excel TSV 复制/粘贴 + 审图数据包导出
 * 4) 设计方案快照 A/B 对比（周期/位移角/超限数/含钢量增量 Diff）
 */
(function (global) {
  "use strict";

  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function fx(v, d) {
    return isFinite(v) ? Number(v).toFixed(d == null ? 2 : d) : "—";
  }

  function downloadCsv(filename, rows) {
    var lines = rows.map(function (r) {
      return r.map(function (cell) {
        var s = String(cell == null ? "" : cell);
        if (s.indexOf(",") >= 0 || s.indexOf('"') >= 0 || s.indexOf("\n") >= 0) {
          return '"' + s.replace(/"/g, '""') + '"';
        }
        return s;
      }).join(",");
    });
    var bom = "\uFEFF" + lines.join("\r\n");
    var blob = new Blob([bom], { type: "text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 200);
  }

  /* ================= 1. GB 50007 柱下独立基础自动选型与验算 ================= */
  var CONC_FT = { C25: 1.27, C30: 1.43, C35: 1.57, C40: 1.71, C45: 1.80 };
  var REBAR_FY = { HRB400: 360, HRB500: 435, HRB335: 300 };

  function pickFootingBar(asNeedMm2PerM) {
    var need = Math.max(asNeedMm2PerM, 300); // 构造下限约 Φ10@200~Φ12@200
    var dias = [12, 14, 16, 18, 20, 22];
    var gaps = [200, 180, 150, 120, 100];
    for (var i = 0; i < dias.length; i++) {
      for (var j = 0; j < gaps.length; j++) {
        var area = (Math.PI * dias[i] * dias[i] / 4) * (1000 / gaps[j]);
        if (area >= need) {
          return { d: dias[i], s: gaps[j], area: area, text: "Φ" + dias[i] + "@" + gaps[j] };
        }
      }
    }
    return { d: 22, s: 100, area: 3801, text: "Φ22@100" };
  }

  function extractBaseReactions(model, ana, memSec) {
    var list = [];
    if (!model || !model.nodes) { return list; }
    var reacMap = {};
    if (ana && ana.reactions && ana.reactions.byNode) {
      reacMap = ana.reactions.byNode;
    } else if (ana && ana.reac) {
      if (Array.isArray(ana.reac)) {
        ana.reac.forEach(function (r) { if (r && r.id != null) { reacMap[r.id] = r; } });
      } else {
        reacMap = ana.reac;
      }
    }
    // 找每个支座相连的柱截面
    var colSecByNode = {};
    (model.members || []).forEach(function (m) {
      var s = (memSec || {})[m.id];
      if (!s) { return; }
      colSecByNode[m.i] = colSecByNode[m.i] || s;
      colSecByNode[m.j] = colSecByNode[m.j] || s;
    });

    model.nodes.forEach(function (n) {
      var sup = n.sup || n.support;
      var bc = n.bc || n.fix || null;
      var hasSup = (sup && sup !== "free" && sup !== "none") ||
        !!(bc && (bc.ux || bc.uy || bc.uz || bc.rx || bc.ry || bc.rz || bc.z || bc.y)) ||
        !!reacMap[n.id];
      if (!hasSup) { return; }
      var r = reacMap[n.id] || {};
      var N_raw = (r.rz != null) ? r.rz : ((r.Rz != null) ? r.Rz : ((r.Fz != null) ? r.Fz : ((r.ry != null) ? r.ry : (r.Ry || 0))));
      var Mx_raw = (r.rmx != null) ? r.rmx : (r.Mx || r.M || 0);
      var My_raw = (r.rmy != null) ? r.rmy : (r.My || 0);
      var Vx_raw = (r.rx != null) ? r.rx : (r.Rx || r.Fx || 0);
      var sec = colSecByNode[n.id] || { b: 0.4, h: 0.4 };
      list.push({
        nodeId: n.id,
        x: Number(n.x || 0), y: Number(n.y || 0), z: Number(n.z || 0),
        Nk: Math.max(10, Math.abs(N_raw)),
        Mxk: Math.abs(Mx_raw),
        Myk: Math.abs(My_raw),
        Vk: Math.abs(Vx_raw),
        colB: Number(sec.b || sec.d || 0.4),
        colH: Number(sec.h || sec.d || 0.4)
      });
    });
    return list;
  }

  function designFoundations(args) {
    args = args || {};
    var fa = Math.max(50, Number(args.fa || 180));      // 地基承载力特征值 kPa
    var depth = Math.max(0.5, Number(args.depth || 1.5)); // 基础埋深 m
    var gammaG = 20.0; // 基础及回填土平均重度 kN/m^3
    var conc = args.conc || "C30";
    var rebar = args.rebar || "HRB400";
    var ft = CONC_FT[conc] || 1.43; // MPa
    var fy = REBAR_FY[rebar] || 360; // MPa
    var loadFactor = 1.35;

    var bases = extractBaseReactions(args.model, args.ana, args.memSec);
    var results = bases.map(function (b) {
      var Nk = b.Nk, Mxk = b.Mxk, Myk = b.Myk;
      var effFa = Math.max(20, fa - gammaG * depth);
      var Areq = Nk / effFa;
      var side = Math.ceil(Math.max(1.0, Math.sqrt(Areq * 1.12)) * 10) / 10;
      var B = side, L = side;
      var pk = 0, pmax = 0, pmin = 0, okBear = false;

      // 迭代放大底面积直到满足承载力与偏心要求
      for (var iter = 0; iter < 30; iter++) {
        var A = B * L;
        var Wx = B * L * L / 6, Wy = L * B * B / 6;
        pk = (Nk + gammaG * depth * A) / A;
        pmax = pk + Mxk / Wx + Myk / Wy;
        pmin = pk - Mxk / Wx - Myk / Wy;
        if (pk <= fa + 1e-6 && pmax <= 1.2 * fa + 1e-6 && pmin >= 0) {
          okBear = true;
          break;
        }
        B = +(B + 0.2).toFixed(2);
        L = +(L + 0.2).toFixed(2);
      }

      // 柱边冲切验算试算基础高度 H（GB 50007 §8.2.8）
      var Nd = Nk * loadFactor;
      var pn = (Nd / (B * L)) + (Mxk * loadFactor) / (B * L * L / 6) + (Myk * loadFactor) / (L * B * B / 6);
      var H = 0.40, h0 = 0.35, okPunch = false, punchRatio = 0;
      for (var hi = 0; hi < 24; hi++) {
        h0 = H - 0.05;
        var at = Math.min(B, b.colB + 2 * h0);
        var ab = b.colB;
        var am = (at + ab) * 0.5;
        var Fl = Math.max(0, pn * (B * L - (b.colB + 2 * h0) * (b.colH + 2 * h0)) * 0.25);
        var Fr = 0.7 * 1.0 * (ft * 1000) * am * h0; // kN
        punchRatio = Fr > 1e-6 ? (Fl / Fr) : 9.99;
        if (punchRatio <= 1.0 && H >= Math.max(0.35, (L - b.colH) / 4.5)) {
          okPunch = true;
          break;
        }
        H = +(H + 0.05).toFixed(2);
      }

      // 柱边弯矩与底板双向配筋（GB 50007 §8.2.11）
      var cantX = Math.max(0.05, (L - b.colH) * 0.5);
      var cantY = Math.max(0.05, (B - b.colB) * 0.5);
      var Mx1 = (pn * cantX * cantX / 2); // kN·m/m
      var My1 = (pn * cantY * cantY / 2); // kN·m/m
      var asX = (Mx1 * 1e6) / (0.9 * fy * (h0 * 1000)); // mm^2/m
      var asY = (My1 * 1e6) / (0.9 * fy * (h0 * 1000)); // mm^2/m
      var barX = pickFootingBar(asX);
      var barY = pickFootingBar(asY);

      return {
        nodeId: b.nodeId,
        Nk: Nk, Mxk: Mxk, Myk: Myk,
        B: B, L: L, H: H,
        pk: pk, pmax: pmax, pmin: pmin, fa: fa,
        punchRatio: punchRatio,
        asX: asX, asY: asY,
        barX: barX.text, barY: barY.text,
        concVol: +(B * L * H).toFixed(2),
        ok: okBear && okPunch
      };
    });

    return {
      params: { fa: fa, depth: depth, conc: conc, rebar: rebar },
      items: results,
      totalVol: results.reduce(function (s, r) { return s + r.concVol; }, 0),
      failCount: results.filter(function (r) { return !r.ok; }).length
    };
  }

  /* ================= 2. 设计面板超限构件排行 ================= */
  function getRankedMembers(designRes, model) {
    if (!designRes || !designRes.members) { return []; }
    var arr = [];
    Object.keys(designRes.members).forEach(function (k) {
      var mid = +k;
      var r = designRes.members[mid];
      if (!r) { return; }
      var eta = (r.planInfo && r.planInfo.maxEta != null) ? Number(r.planInfo.maxEta) :
        (r.type === "steel" ? Number(r.ratio || 0) : (r.ok ? 0.65 : 1.15));
      var tags = (r.planInfo && r.planInfo.failTags) ? r.planInfo.failTags.slice() : [];
      if (!r.ok && !tags.length) { tags.push("超限"); }
      var kindLbl = (r.cls && r.cls.label) || (r.kind === "col" ? "柱" : r.kind === "brace" ? "斜撑" : "梁");
      arr.push({ mid: mid, ok: !!r.ok, eta: eta, tags: tags, kind: kindLbl, type: r.type });
    });
    arr.sort(function (a, b) {
      if (a.ok !== b.ok) { return a.ok ? 1 : -1; }
      return b.eta - a.eta;
    });
    return arr;
  }

  function renderOverlimitList(container, designRes, model, onSelectMember) {
    if (!container) { return; }
    var ranked = getRankedMembers(designRes, model);
    if (!ranked.length) {
      container.innerHTML = '<div style="font-size:11px;color:var(--tx-3);padding:4px 0">运行设计后此处自动按利用比 η 排行超限构件。</div>';
      return;
    }
    var fails = ranked.filter(function (x) { return !x.ok; });
    var topList = (fails.length ? fails : ranked).slice(0, 10);
    var head = fails.length
      ? '<div style="font-size:11px;color:#ef4444;font-weight:600;margin-bottom:4px">检出 ' + fails.length + ' 根超限构件（点击居中定位并开计算书）</div>'
      : '<div style="font-size:11px;color:#16a34a;font-weight:600;margin-bottom:4px">全部通过 · 利用比 Top ' + topList.length + '（点击直达计算书）</div>';

    var rows = topList.map(function (it) {
      var bg = it.ok ? "rgba(22,163,74,0.08)" : "rgba(239,68,68,0.12)";
      var bd = it.ok ? "rgba(22,163,74,0.28)" : "rgba(239,68,68,0.40)";
      var fg = it.ok ? "var(--tx-1)" : "#ef4444";
      var tagTxt = it.tags.length ? it.tags.join("·") : "正常";
      return '<button type="button" data-ol-mid="' + it.mid + '" style="display:flex;align-items:center;justify-content:space-between;width:100%;padding:4px 7px;margin-bottom:3px;border-radius:4px;border:1px solid ' + bd + ';background:' + bg + ';color:' + fg + ';font-size:11px;cursor:pointer;text-align:left">'
        + '<span><b>M' + it.mid + '</b> ' + esc(it.kind) + ' <span style="opacity:0.85">' + esc(tagTxt) + '</span></span>'
        + '<span style="font-family:monospace;font-weight:700">η=' + fx(it.eta, 2) + '</span>'
        + '</button>';
    }).join("");

    container.innerHTML = head + rows;
    var btns = container.querySelectorAll("[data-ol-mid]");
    for (var i = 0; i < btns.length; i++) {
      btns[i].addEventListener("click", function () {
        var mid = parseInt(this.getAttribute("data-ol-mid"), 10);
        if (typeof onSelectMember === "function") { onSelectMember(mid); }
      });
    }
  }

  /* ================= 3. 通用弹窗容器（表格批改 / 基础设计 / 方案快照对比） ================= */
  var _snapshots = [];

  function ensureModalRoot() {
    var m = document.getElementById("proToolsModal");
    if (m) { return m; }
    m = document.createElement("div");
    m.id = "proToolsModal";
    m.className = "modal-mask hidden";
    m.style.cssText = "position:fixed;inset:0;z-index:9999;background:rgba(10,14,22,0.58);display:flex;align-items:center;justify-content:center;padding:18px;";
    m.innerHTML = '<div style="width:min(1040px,96vw);max-height:88vh;display:flex;flex-direction:column;background:var(--bg-panel,#1b2030);color:var(--tx-1,#e6ecf8);border:1px solid var(--bd-strong,#3a4460);border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.45);overflow:hidden">'
      + '<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--bd,#2e364e);background:var(--bg-card,rgba(255,255,255,0.03))">'
      + '<b id="proModalTitle" style="font-size:13.5px">专业工具</b>'
      + '<button type="button" id="proModalClose" style="border:1px solid var(--bd-ctrl,#3e4866);background:transparent;color:var(--tx-1,#e6ecf8);border-radius:4px;padding:2px 9px;cursor:pointer;font-size:13px">×</button>'
      + '</div>'
      + '<div id="proModalBody" style="padding:12px 14px;overflow:auto;flex:1;font-size:12px"></div>'
      + '</div>';
    document.body.appendChild(m);
    m.addEventListener("click", function (ev) { if (ev.target === m) { m.classList.add("hidden"); m.style.display = "none"; } });
    document.getElementById("proModalClose").addEventListener("click", function () { m.classList.add("hidden"); m.style.display = "none"; });
    return m;
  }

  function showModal(title, html) {
    var m = ensureModalRoot();
    document.getElementById("proModalTitle").textContent = title;
    document.getElementById("proModalBody").innerHTML = html;
    m.classList.remove("hidden");
    m.style.display = "flex";
    return document.getElementById("proModalBody");
  }

  /* 3A. 基础简算交互弹窗 */
  function openFoundationModal(ctx) {
    var curFa = 180, curDepth = 1.5, curConc = "C30";
    function render() {
      var res = designFoundations({
        model: ctx.model, ana: ctx.ana, memSec: ctx.memSec,
        fa: curFa, depth: curDepth, conc: curConc
      });
      var h = '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:10px;padding:8px 10px;border:1px solid var(--bd);border-radius:6px">'
        + '<label>地基承载力 fa (kPa) <input id="fnd-fa" type="number" value="' + curFa + '" min="60" max="800" step="10" style="width:72px" /></label>'
        + '<label>基础埋深 d (m) <input id="fnd-d" type="number" value="' + curDepth + '" min="0.5" max="6" step="0.1" style="width:62px" /></label>'
        + '<label>基础混凝土 <select id="fnd-c"><option value="C25"' + (curConc === "C25" ? " selected" : "") + '>C25</option><option value="C30"' + (curConc === "C30" ? " selected" : "") + '>C30</option><option value="C35"' + (curConc === "C35" ? " selected" : "") + '>C35</option><option value="C40"' + (curConc === "C40" ? " selected" : "") + '>C40</option></select></label>'
        + '<button type="button" id="fnd-recalc" class="ibtn solid">重新计算</button>'
        + '<button type="button" id="fnd-csv" class="ibtn">导出基础表 CSV</button>'
        + '<span style="margin-left:auto;font-size:11.5px;color:var(--tx-2)">共 ' + res.items.length + ' 个柱基 · 总砼量 <b>' + fx(res.totalVol, 2) + ' m³</b></span>'
        + '</div>';
      if (!res.items.length) {
        h += '<div style="padding:18px;text-align:center;color:var(--tx-3)">未检出带约束的底层支座节点，请先完成静力求解。</div>';
      } else {
        h += '<table style="width:100%;border-collapse:collapse;font-size:11.5px"><thead><tr style="background:rgba(128,128,128,0.12)">'
          + '<th style="padding:5px;border:1px solid var(--bd)">支座节点</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">Nk (kN)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">Mxk / Myk (kN·m)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">推荐尺寸 B×L×H (m)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">pmax / 1.2fa (kPa)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">冲切比</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">底板双向配筋</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">结论</th>'
          + '</tr></thead><tbody>';
        res.items.forEach(function (it) {
          h += '<tr>'
            + '<td style="padding:4px 6px;border:1px solid var(--bd);text-align:center"><b>N' + it.nodeId + '</b></td>'
            + '<td style="padding:4px 6px;border:1px solid var(--bd);text-align:right">' + fx(it.Nk, 1) + '</td>'
            + '<td style="padding:4px 6px;border:1px solid var(--bd);text-align:right">' + fx(it.Mxk, 1) + ' / ' + fx(it.Myk, 1) + '</td>'
            + '<td style="padding:4px 6px;border:1px solid var(--bd);text-align:center"><b>' + fx(it.B, 1) + '×' + fx(it.L, 1) + '×' + fx(it.H, 2) + '</b></td>'
            + '<td style="padding:4px 6px;border:1px solid var(--bd);text-align:right">' + fx(it.pmax, 1) + ' / ' + fx(it.fa * 1.2, 0) + '</td>'
            + '<td style="padding:4px 6px;border:1px solid var(--bd);text-align:center">' + fx(it.punchRatio, 2) + '</td>'
            + '<td style="padding:4px 6px;border:1px solid var(--bd);text-align:center">' + esc(it.barX) + ' / ' + esc(it.barY) + '</td>'
            + '<td style="padding:4px 6px;border:1px solid var(--bd);text-align:center;color:' + (it.ok ? '#16a34a' : '#ef4444') + ';font-weight:700">' + (it.ok ? '✔ 通过' : '✘ 超限') + '</td>'
            + '</tr>';
        });
        h += '</tbody></table>';
      }
      var body = showModal("GB 50007 柱下独立基础自动选型与验算", h);
      body.querySelector("#fnd-recalc").addEventListener("click", function () {
        curFa = Number(body.querySelector("#fnd-fa").value) || 180;
        curDepth = Number(body.querySelector("#fnd-d").value) || 1.5;
        curConc = body.querySelector("#fnd-c").value || "C30";
        render();
      });
      body.querySelector("#fnd-csv").addEventListener("click", function () {
        var rows = [["支座节点", "Nk(kN)", "Mxk(kN·m)", "Myk(kN·m)", "B(m)", "L(m)", "H(m)", "pmax(kPa)", "冲切比", "X向配筋", "Y向配筋", "砼量(m3)", "结论"]];
        res.items.forEach(function (it) {
          rows.push(["N" + it.nodeId, fx(it.Nk, 1), fx(it.Mxk, 1), fx(it.Myk, 1), fx(it.B, 1), fx(it.L, 1), fx(it.H, 2), fx(it.pmax, 1), fx(it.punchRatio, 2), it.barX, it.barY, fx(it.concVol, 2), it.ok ? "通过" : "超限"]);
        });
        downloadCsv("framelab_foundations.csv", rows);
      });
    }
    render();
  }

  /* 3B. SAP2000 风格表格化批量编辑器（Ctrl+T）+ 审图数据包导出 */
  function openTableEditor(ctx) {
    var activeTab = "members";
    var filterFailOnly = false;
    function render() {
      var model = ctx.model || { nodes: [], members: [] };
      var memSec = ctx.memSec || {};
      var memMat = ctx.memMat || {};
      var designRes = ctx.designRes || null;

      var tabsHtml = '<div style="display:flex;gap:6px;align-items:center;margin-bottom:10px;flex-wrap:wrap">'
        + '<button type="button" class="ibtn ' + (activeTab === "members" ? "solid" : "") + '" data-ptab="members">杆件与截面 (' + model.members.length + ')</button>'
        + '<button type="button" class="ibtn ' + (activeTab === "nodes" ? "solid" : "") + '" data-ptab="nodes">节点坐标 (' + model.nodes.length + ')</button>'
        + '<button type="button" class="ibtn ' + (activeTab === "design" ? "solid" : "") + '" data-ptab="design">设计结果包络</button>'
        + '<button type="button" class="ibtn ' + (activeTab === "reac" ? "solid" : "") + '" data-ptab="reac">支座反力表</button>'
        + '<span style="flex:1"></span>'
        + (activeTab === "design" ? '<label style="font-size:11.5px;display:inline-flex;align-items:center;gap:4px"><input type="checkbox" id="pt-failonly"' + (filterFailOnly ? ' checked' : '') + ' />仅看超限</label>' : '')
        + '<button type="button" class="ibtn" id="pt-copy-tsv" title="复制为制表符分隔文本，可直接粘贴到 Excel">📋 复制到 Excel</button>'
        + (activeTab === "members" ? '<button type="button" class="ibtn" id="pt-paste-tsv" title="从 Excel 粘贴（列：ID, b(m), h(m), 材料）批量修改">📥 Excel 粘贴批改</button>' : '')
        + '<button type="button" class="ibtn pri" id="pt-export-csv">📊 导出审图 CSV</button>'
        + '</div>';

      var tbl = "", exportRows = [];
      if (activeTab === "members") {
        exportRows.push(["杆件ID", "起点", "终点", "长度(m)", "截面宽b(m)", "截面高h(m)", "材料", "只拉杆"]);
        tbl = '<table style="width:100%;border-collapse:collapse;font-size:11.5px"><thead><tr style="background:rgba(128,128,128,0.12)">'
          + '<th style="padding:5px;border:1px solid var(--bd)">ID</th><th style="padding:5px;border:1px solid var(--bd)">i → j</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">L (m)</th><th style="padding:5px;border:1px solid var(--bd)">宽 b (m)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">高 h (m)</th><th style="padding:5px;border:1px solid var(--bd)">材料</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">只拉杆</th><th style="padding:5px;border:1px solid var(--bd)">操作</th></tr></thead><tbody>';
        model.members.forEach(function (m) {
          var s = memSec[m.id] || { type: "rect", b: 0.3, h: 0.5 };
          var matLbl = (memMat[m.id] && memMat[m.id].label) || "C30";
          exportRows.push([m.id, m.i, m.j, fx(m.L, 3), fx(s.b || s.d || 0.3, 3), fx(s.h || s.d || 0.5, 3), matLbl, m.tensionOnly ? "是" : "否"]);
          tbl += '<tr>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center"><b>M' + m.id + '</b></td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center">' + m.i + ' → ' + m.j + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(m.L, 2) + '</td>'
            + '<td style="padding:3px 4px;border:1px solid var(--bd)"><input data-edit-b="' + m.id + '" type="number" step="0.05" value="' + fx(s.b || s.d || 0.3, 3) + '" style="width:68px" /></td>'
            + '<td style="padding:3px 4px;border:1px solid var(--bd)"><input data-edit-h="' + m.id + '" type="number" step="0.05" value="' + fx(s.h || s.d || 0.5, 3) + '" style="width:68px" /></td>'
            + '<td style="padding:3px 4px;border:1px solid var(--bd)"><input data-edit-mat="' + m.id + '" type="text" value="' + esc(matLbl) + '" style="width:74px" /></td>'
            + '<td style="padding:3px 4px;border:1px solid var(--bd);text-align:center"><input data-edit-to="' + m.id + '" type="checkbox"' + (m.tensionOnly ? " checked" : "") + ' /></td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center"><button type="button" class="ibtn" data-jump-m="' + m.id + '">定位</button></td>'
            + '</tr>';
        });
        tbl += '</tbody></table><div style="margin-top:8px;text-align:right"><button type="button" class="ibtn solid" id="pt-apply-mems">✔ 应用表格修改并重算</button></div>';
      } else if (activeTab === "nodes") {
        exportRows.push(["节点ID", "X(m)", "Y(m)", "Z(m)", "支座"]);
        tbl = '<table style="width:100%;border-collapse:collapse;font-size:11.5px"><thead><tr style="background:rgba(128,128,128,0.12)">'
          + '<th style="padding:5px;border:1px solid var(--bd)">ID</th><th style="padding:5px;border:1px solid var(--bd)">X (m)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">Y (m)</th><th style="padding:5px;border:1px solid var(--bd)">Z (m)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">约束状态</th></tr></thead><tbody>';
        model.nodes.forEach(function (n) {
          var bc = n.bc || n.fix; var sup = n.sup || n.support || (bc && (bc.ux || bc.uy || bc.uz || bc.rx || bc.ry || bc.rz) ? "约束" : "自由");
          exportRows.push([n.id, fx(n.x, 3), fx(n.y, 3), fx(n.z || 0, 3), sup]);
          tbl += '<tr><td style="padding:3px 6px;border:1px solid var(--bd);text-align:center">N' + n.id + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(n.x, 3) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(n.y, 3) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(n.z || 0, 3) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center">' + esc(sup) + '</td></tr>';
        });
        tbl += '</tbody></table>';
      } else if (activeTab === "design") {
        var ranked = getRankedMembers(designRes, model);
        if (filterFailOnly) { ranked = ranked.filter(function (x) { return !x.ok; }); }
        exportRows.push(["杆件ID", "类型", "利用比η", "状态", "超限项", "配筋/应力摘要"]);
        tbl = '<table style="width:100%;border-collapse:collapse;font-size:11.5px"><thead><tr style="background:rgba(128,128,128,0.12)">'
          + '<th style="padding:5px;border:1px solid var(--bd)">构件</th><th style="padding:5px;border:1px solid var(--bd)">类型</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">最大利用比 η</th><th style="padding:5px;border:1px solid var(--bd)">结论</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">超限/提示</th><th style="padding:5px;border:1px solid var(--bd)">操作</th></tr></thead><tbody>';
        ranked.forEach(function (it) {
          var r = designRes.members[it.mid];
          var summary = r.type === "steel" ? ("η=" + (r.yjkEta || fx(it.eta, 2))) :
            (r.cage ? r.cage.shortText : ((r.yjkTop || "") + " / " + (r.yjkBot || "")));
          exportRows.push(["M" + it.mid, it.kind, fx(it.eta, 3), it.ok ? "通过" : "超限", it.tags.join("/"), summary]);
          tbl += '<tr style="' + (it.ok ? "" : "background:rgba(239,68,68,0.08)") + '">'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center"><b>M' + it.mid + '</b></td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center">' + esc(it.kind) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right;font-weight:700">' + fx(it.eta, 3) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center;color:' + (it.ok ? '#16a34a' : '#ef4444') + ';font-weight:700">' + (it.ok ? '✔ 通过' : '✘ 超限') + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd)">' + esc(it.tags.join(" · ") || summary) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center"><button type="button" class="ibtn" data-jump-m="' + it.mid + '">计算书</button></td>'
            + '</tr>';
        });
        tbl += '</tbody></table>';
      } else if (activeTab === "reac") {
        var bases = extractBaseReactions(model, ctx.ana, memSec);
        exportRows.push(["支座节点", "X(m)", "Y(m)", "Z(m)", "竖向反力Nk(kN)", "Mxk(kN·m)", "Myk(kN·m)", "水平剪力Vk(kN)"]);
        tbl = '<table style="width:100%;border-collapse:collapse;font-size:11.5px"><thead><tr style="background:rgba(128,128,128,0.12)">'
          + '<th style="padding:5px;border:1px solid var(--bd)">支座节点</th><th style="padding:5px;border:1px solid var(--bd)">坐标 (X,Y,Z)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">竖向 Nk (kN)</th><th style="padding:5px;border:1px solid var(--bd)">Mxk (kN·m)</th>'
          + '<th style="padding:5px;border:1px solid var(--bd)">Myk (kN·m)</th><th style="padding:5px;border:1px solid var(--bd)">剪力 Vk (kN)</th></tr></thead><tbody>';
        bases.forEach(function (b) {
          exportRows.push(["N" + b.nodeId, fx(b.x, 2), fx(b.y, 2), fx(b.z, 2), fx(b.Nk, 2), fx(b.Mxk, 2), fx(b.Myk, 2), fx(b.Vk, 2)]);
          tbl += '<tr><td style="padding:3px 6px;border:1px solid var(--bd);text-align:center"><b>N' + b.nodeId + '</b></td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:center">' + fx(b.x, 1) + ', ' + fx(b.y, 1) + ', ' + fx(b.z, 1) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(b.Nk, 2) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(b.Mxk, 2) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(b.Myk, 2) + '</td>'
            + '<td style="padding:3px 6px;border:1px solid var(--bd);text-align:right">' + fx(b.Vk, 2) + '</td></tr>';
        });
        tbl += '</tbody></table>';
      }

      var body = showModal("表格化批量编辑与审图数据表（Ctrl+T）", tabsHtml + tbl);
      body.querySelectorAll("[data-ptab]").forEach(function (btn) {
        btn.addEventListener("click", function () { activeTab = this.getAttribute("data-ptab"); render(); });
      });
      var fo = body.querySelector("#pt-failonly");
      if (fo) { fo.addEventListener("change", function () { filterFailOnly = this.checked; render(); }); }
      body.querySelector("#pt-export-csv").addEventListener("click", function () {
        downloadCsv("framelab_" + activeTab + ".csv", exportRows);
      });
      body.querySelector("#pt-copy-tsv").addEventListener("click", function () {
        var tsv = exportRows.map(function (r) { return r.join("\t"); }).join("\n");
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(tsv).then(function () { alert("已复制 " + exportRows.length + " 行（可直接 Ctrl+V 粘贴到 Excel）"); });
        } else {
          prompt("复制以下制表符数据到 Excel：", tsv);
        }
      });
      var btnPaste = body.querySelector("#pt-paste-tsv");
      if (btnPaste) {
        btnPaste.addEventListener("click", function () {
          var raw = prompt("请粘贴 Excel 行数据（每行格式：杆件ID[Tab]宽b(m)[Tab]高h(m)[Tab]材料，例如：1\t0.3\t0.6\tC35）：");
          if (!raw) { return; }
          var cnt = 0;
          raw.split(/\r?\n/).forEach(function (ln) {
            var cols = ln.trim().split(/\t|,|\s+/);
            if (cols.length < 3) { return; }
            var mid = parseInt(cols[0].replace(/^M/i, ""), 10);
            var b = parseFloat(cols[1]), h = parseFloat(cols[2]);
            if (!isFinite(mid) || !isFinite(b) || !isFinite(h)) { return; }
            if (memSec[mid]) { memSec[mid].b = b; memSec[mid].h = h; cnt++; }
            if (cols[3] && memMat[mid]) { memMat[mid].label = cols[3]; }
          });
          if (cnt > 0 && typeof ctx.onMutate === "function") { ctx.onMutate(); }
          alert("已批量更新 " + cnt + " 根杆件！");
          render();
        });
      }
      var btnApply = body.querySelector("#pt-apply-mems");
      if (btnApply) {
        btnApply.addEventListener("click", function () {
          model.members.forEach(function (m) {
            var eb = body.querySelector('[data-edit-b="' + m.id + '"]');
            var eh = body.querySelector('[data-edit-h="' + m.id + '"]');
            var em = body.querySelector('[data-edit-mat="' + m.id + '"]');
            var eto = body.querySelector('[data-edit-to="' + m.id + '"]');
            if (eb && eh && memSec[m.id]) {
              var vb = parseFloat(eb.value), vh = parseFloat(eh.value);
              if (vb > 0.02) { memSec[m.id].b = vb; }
              if (vh > 0.02) { memSec[m.id].h = vh; }
            }
            if (em && memMat[m.id] && em.value.trim()) { memMat[m.id].label = em.value.trim(); }
            if (eto) { m.tensionOnly = !!eto.checked; }
          });
          if (typeof ctx.onMutate === "function") { ctx.onMutate(); }
          document.getElementById("proToolsModal").style.display = "none";
        });
      }
      body.querySelectorAll("[data-jump-m]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var mid = parseInt(this.getAttribute("data-jump-m"), 10);
          document.getElementById("proToolsModal").style.display = "none";
          if (typeof ctx.onSelectMember === "function") { ctx.onSelectMember(mid); }
        });
      });
    }
    render();
  }

  /* 3C. 设计方案快照对比（A/B Diff） */
  function captureSnapshot(name, ctx) {
    var model = ctx.model || { nodes: [], members: [] };
    var dr = ctx.designRes || null;
    var ov = ctx.overallRes || null;
    var T1 = (ov && ov.modal && (ov.modal.T1red || ov.modal.T1)) || 0;
    var maxDrift = (dr && dr.maxDrift) || 0;
    var snap = {
      id: Date.now(),
      name: name || ("方案 " + (_snapshots.length + 1)),
      time: new Date().toLocaleTimeString(),
      nodes: model.nodes.length,
      members: model.members.length,
      T1: T1,
      maxDriftDen: maxDrift > 1e-6 ? Math.round(1 / maxDrift) : 0,
      unsafe: dr ? (dr.unsafe || 0) : 0,
      concVol: dr ? (dr.concVol || 0) : 0,
      rebarWt: dr ? (dr.rebarWt || 0) : 0,
      steelWt: dr ? (dr.steelWt || 0) : 0
    };
    _snapshots.push(snap);
    return snap;
  }

  function openSnapshotModal(ctx) {
    function render() {
      var cur = {
        name: "当前状态（实时）",
        nodes: (ctx.model && ctx.model.nodes.length) || 0,
        members: (ctx.model && ctx.model.members.length) || 0,
        T1: (ctx.overallRes && ctx.overallRes.modal && (ctx.overallRes.modal.T1red || ctx.overallRes.modal.T1)) || 0,
        maxDriftDen: (ctx.designRes && ctx.designRes.maxDrift > 1e-6) ? Math.round(1 / ctx.designRes.maxDrift) : 0,
        unsafe: ctx.designRes ? (ctx.designRes.unsafe || 0) : 0,
        concVol: ctx.designRes ? (ctx.designRes.concVol || 0) : 0,
        rebarWt: ctx.designRes ? (ctx.designRes.rebarWt || 0) : 0,
        steelWt: ctx.designRes ? (ctx.designRes.steelWt || 0) : 0
      };
      var h = '<div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">'
        + '<input id="snap-name" type="text" placeholder="方案名称（如：原方案 / 柱加宽至500）" style="flex:1;height:28px;padding:0 8px" />'
        + '<button type="button" class="ibtn solid" id="snap-save">📸 保存当前快照</button>'
        + '<button type="button" class="ibtn" id="snap-clear">清空快照</button>'
        + '</div>';
      var list = _snapshots.concat([cur]);
      var base = _snapshots.length ? _snapshots[0] : cur;
      function diffTag(val, baseVal, lowerIsBetter, unit) {
        if (!isFinite(val) || !isFinite(baseVal) || Math.abs(val - baseVal) < 1e-4) { return ""; }
        var dv = val - baseVal;
        var good = lowerIsBetter ? (dv < 0) : (dv > 0);
        return ' <span style="font-size:10.5px;color:' + (good ? '#16a34a' : '#ef4444') + '">(' + (dv > 0 ? '+' : '') + fx(dv, 2) + (unit || '') + ')</span>';
      }
      h += '<table style="width:100%;border-collapse:collapse;font-size:11.5px"><thead><tr style="background:rgba(128,128,128,0.12)">'
        + '<th style="padding:5px;border:1px solid var(--bd)">方案版本</th>'
        + '<th style="padding:5px;border:1px solid var(--bd)">节点 / 杆件</th>'
        + '<th style="padding:5px;border:1px solid var(--bd)">基本周期 T1 (s)</th>'
        + '<th style="padding:5px;border:1px solid var(--bd)">最大位移角</th>'
        + '<th style="padding:5px;border:1px solid var(--bd)">超限构件数</th>'
        + '<th style="padding:5px;border:1px solid var(--bd)">砼方量 (m³)</th>'
        + '<th style="padding:5px;border:1px solid var(--bd)">钢筋 / 用钢量 (t)</th>'
        + '</tr></thead><tbody>';
      list.forEach(function (s, idx) {
        var isBase = (idx === 0);
        h += '<tr style="' + (idx === list.length - 1 ? 'background:rgba(37,99,235,0.08);font-weight:600' : '') + '">'
          + '<td style="padding:5px 7px;border:1px solid var(--bd)">' + esc(s.name) + (s.time ? ' <span style="opacity:0.6;font-size:10px">' + s.time + '</span>' : '') + '</td>'
          + '<td style="padding:5px 7px;border:1px solid var(--bd);text-align:center">' + s.nodes + ' / ' + s.members + '</td>'
          + '<td style="padding:5px 7px;border:1px solid var(--bd);text-align:right">' + fx(s.T1, 3) + (isBase ? '' : diffTag(s.T1, base.T1, true, 's')) + '</td>'
          + '<td style="padding:5px 7px;border:1px solid var(--bd);text-align:center">' + (s.maxDriftDen ? ('1/' + s.maxDriftDen) : '—') + '</td>'
          + '<td style="padding:5px 7px;border:1px solid var(--bd);text-align:center;color:' + (s.unsafe ? '#ef4444' : '#16a34a') + '">' + s.unsafe + (isBase ? '' : diffTag(s.unsafe, base.unsafe, true, '')) + '</td>'
          + '<td style="padding:5px 7px;border:1px solid var(--bd);text-align:right">' + fx(s.concVol, 2) + (isBase ? '' : diffTag(s.concVol, base.concVol, true, '')) + '</td>'
          + '<td style="padding:5px 7px;border:1px solid var(--bd);text-align:right">' + fx((s.rebarWt + s.steelWt) / 1000, 2) + (isBase ? '' : diffTag((s.rebarWt + s.steelWt) / 1000, (base.rebarWt + base.steelWt) / 1000, true, 't')) + '</td>'
          + '</tr>';
      });
      h += '</tbody></table>';
      var body = showModal("设计方案快照对比（A/B Diff）", h);
      body.querySelector("#snap-save").addEventListener("click", function () {
        var nm = (body.querySelector("#snap-name").value || "").trim() || ("方案 " + (_snapshots.length + 1));
        captureSnapshot(nm, ctx);
        render();
      });
      body.querySelector("#snap-clear").addEventListener("click", function () {
        _snapshots = [];
        render();
      });
    }
    render();
  }

  global.FrameProTools = {
    designFoundations: designFoundations,
    openFoundationModal: openFoundationModal,
    getRankedMembers: getRankedMembers,
    renderOverlimitList: renderOverlimitList,
    openTableEditor: openTableEditor,
    captureSnapshot: captureSnapshot,
    openSnapshotModal: openSnapshotModal
  };
})(typeof window !== "undefined" ? window : global);
