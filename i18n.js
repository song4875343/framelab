/* FrameLab 多语言引擎（i18n）
 * 架构说明：
 *  - 零外部依赖，兼容 file://、本地 HTTP 服务与 Neutralino 桌面环境
 *  - 内置简体中文（zh-CN）与英文（en）工程专业词典
 *  - 后续扩展其他语言（如 ja / de / zh-TW）只需新增脚本并调用：
 *      window.FrameI18n.register("ja", { name: "日本語", shortName: "JA", messages: { ... } });
 *    顶栏语言下拉框会自动发现并展示所有已注册语言。
 */
(function (global) {
  "use strict";

  var STORAGE_KEY = "fl_lang";
  var FALLBACK_LOCALE = "zh-CN";
  var locales = {};
  var currentLocale = FALLBACK_LOCALE;
  var listeners = [];

  var ZH_CN = {
    "app.title": "FrameLab · 结构设计分析器",
    "top.scale": "显示比例",
    "top.save": "保存",
    "top.saveAs": "另存为",
    "top.saveDesc": "保存至当前绑定位置（未绑定则弹出选择）",
    "top.saveAsDesc": "另存为工程目录 / 工程包 ZIP / 单文件 JSON",
    "top.open": "打开",
    "top.panel": "面板",
    "top.panelShow": "展开面板",
    "top.panelTip": "折叠/展开左侧面板",
    "top.themeLight": "亮色主题",
    "top.themeDark": "暗色主题",
    "top.themeToggle": "切换主题",
    "top.langTip": "切换界面语言 / Language",

    "menu.model": "建模",
    "menu.load": "荷载",
    "menu.check": "检查",
    "menu.analyze": "分析",
    "menu.result": "结果",
    "menu.design": "设计",
    "menu.raft": "筏板",
    "menu.budget": "预算",
    "menu.settings": "设置",

    "rib.select": "▸ 选择",
    "rib.selectTip": "选择模式（左键多选 / 右键取消）",
    "rib.fit": "⊞ 适应",
    "rib.fitTip": "适应窗口",
    "rib.dimTip": "切换 2D 平面 / 3D 空间视图",
    "rib.node": "● 节点",
    "rib.member": "╱ 杆件",
    "rib.plane": "▭ 平面",
    "rib.shell": "◇ 壳",
    "rib.grid": "⊞ 网格",
    "rib.demoFrame": "框架例",
    "rib.demoShell": "壳例",
    "rib.merge": "消重",
    "rib.del": "✕ 删除",
    "rib.display": "显示",
    "rib.ids": "编号",
    "rib.mat": "材料",
    "rib.sec": "截面",
    "idPop.title": "编号显示对象",
    "idPop.node": "节点",
    "idPop.beam": "梁",
    "idPop.col": "柱",
    "idPop.wall": "墙",
    "secPop.title": "截面显示构件",
    "secPop.col": "柱",
    "secPop.beam": "梁",
    "secPop.wall": "墙",
    "secPop.slab": "板",
    "secPop.brace": "撑",
    "secPop.all": "全选",
    "secPop.none": "清空",
    "rib.shrink": "收缩",
    "rib.extrude": "拉伸3D",
    "rib.aiSkill": "🤖 AI Skill",

    "rib.loadNode": "↓ 节点荷载",
    "rib.loadUdl": "⇊ 杆均布",
    "rib.loadPoint": "↓ 杆集中",
    "rib.loadTrap": "⊿ 梯形",
    "rib.loadArea": "▤ 面荷载",
    "rib.clearLoads": "清空选中荷载",
    "rib.loadSym": "符号",
    "rib.loadVal": "数值",
    "loadPop.title": "荷载显示类型",
    "loadPop.nodeBeam": "节点/梁荷载",
    "loadPop.slab": "板面与板自重",
    "loadPop.trib": "板导荷线",
    "loadPop.slabTransfer": "板导荷到梁",
    "rib.scale": "比例",

    "rib.chkRun": "体检",
    "rib.chkFixAll": "修复",
    "rib.chkRules": "检查",
    "rib.chkReport": "报告",
    "rib.chkVizIssues": "问题",
    "rib.chkVizSec": "截面",
    "rib.chkVizMat": "材料",
    "rib.chkVizRole": "角色",
    "rib.chkVizConn": "连接",
    "rib.chkVizLoad": "导荷",
    "rib.chkIsolate": "聚焦",

    "rib.rebuild": "▶ 静力计算（内置）",
    "rib.osRun": "OpenSees 求解",
    "rib.osBack": "回到内置",
    "rib.osImport": "读取 .py/.tcl",
    "rib.osCopy": "复制脚本",
    "rib.osDemoPy": "Py示例",
    "rib.osDemoTcl": "Tcl示例",
    "rib.solverBuiltin": "求解：内置",
    "rib.solverOs": "求解：OpenSees",

    "rib.viewDisp": "位移",
    "rib.viewForce": "内力",
    "rib.axial": "轴力N",
    "rib.shear": "剪力V",
    "rib.moment": "弯矩M",
    "rib.forceVals": "内力值",
    "rib.areaCloud": "面应力",
    "rib.cutAdd": "+壳剖面",
    "rib.anim": "▶ 动画",
    "rib.extreme": "极值",
    "rib.areaMesh": "细分显示",

    "rib.designRun": "▶ 开始设计",
    "rib.designFull": "⚡ 全过程",
    "rib.dRebar": "配筋简图",
    "rib.dReal": "实配钢筋",
    "rib.dLen": "计算长度",
    "rib.dLenTip": "显示杆件面内 / 面外计算长度 l0（括号内为计算长度系数 μ）",
    "rib.dCrack": "挠度裂缝",
    "rib.dInfo": "整体指标",
    "rib.designCfg": "⚙ 总信息·设计",
    "rib.autoWind": "风 自动风载",
    "rib.autoSpectrum": "震 反应谱地震",
    "rib.rsRun": "▶ 计算反应谱",
    "rib.rsReport": "📊 反应谱报告",
    "rib.overallCfg": "⚙ 总信息",
    "rib.overallReport": "指标报表",
    "rib.calcBook": "计算书",
    "rib.toolbox": "工具箱",

    "rib.resetDisp": "↺ 恢复默认显示",
    "rib.mergeNow": "立即消重",
    "rib.settingsHint": "节点消重、计算调度与操作说明",

    "sel.prefix": "已选：",
    "sel.del": "✕ 删除",
    "sel.delTip": "删除选中的节点、杆件或面",
    "sel.clear": "取消",
    "sel.clearTip": "取消当前选择",
    "sel.summary": "{n} 节点 / {m} 杆件",
    "sel.areaPart": " / {a} 面",
    "sel.cutPart": " / {c} 剖面",

    "sub.unit": "单元",
    "sub.mat": "材料",
    "sub.sec": "截面",
    "sub.div": "细分",
    "sub.grid": "网格",
    "sub.chkAuto": "自动体检",
    "sub.chkModel": "模型核查",
    "sub.chkLoad": "荷载校核",
    "sub.force": "杆件内力",
    "sub.cut": "壳剖面",
    "sub.display": "云图/比例",

    "act.apply": "应用",
    "act.chkRun": "▶ 体检",
    "act.chkFixAll": "修复",
    "act.chkRules": "⚙ 规则",
    "act.add": "添加",
    "act.clearShort": "清",
    "act.delShort": "删",
    "act.move": "移动",
    "act.copy": "复制",
    "act.split": "分割",
    "act.reset": "重置",
    "act.regen": "重生成",
    "act.solve": "求解",
    "act.builtin": "内置",
    "act.import": "导入",
    "act.copyShort": "复制",
    "act.pyDemo": "Py例",
    "act.tclDemo": "Tcl例",
    "act.merge": "消重",
    "act.addCut": "＋新增",
    "act.restore": "恢复",
    "act.center": "居中",
    "act.align": "对齐",
    "act.calcBookShort": "计算书",
    "act.toolboxShort": "工具箱",
    "act.animShort": "动画",
    "act.print": "打印",
    "act.pdf": "输出PDF",
    "act.closeSplit": "关闭分栏",
    "act.genCalcBook": "生成详细计算书",
    "act.overallCfg": "⚙ 总信息参数设置",
    "act.designCfg": "⚙ 设计参数",
    "act.overallReport": "📊 总体指标报表",

    "sec.modelStats": "模型统计",
    "sec.autoLoads": "自动荷载（参数取自总信息）",
    "sec.chkSummary": "自动数检总览",
    "sec.chkIssues": "诊断明细（点击定位高亮）",
    "sec.chkModelViz": "图面着色与分类核查",
    "sec.chkConn": "支座 / 铰接 / 偏心核查清单",
    "sec.chkProbe": "构件核查探针（点选画布构件）",
    "sec.chkLoadFilter": "荷载校核显示控制",
    "sec.chkStoryMass": "楼层荷载与单位面积质量",
    "sec.chkBalance": "导荷守恒 & 静力平衡核验",
    "sec.chkRulesModal": "检查项配置（含超常规预警）与自然语言(LLM)规则接口",
    "sec.aiSkillModal": "🤖 AI / LLM 无头建模 Skill 使用指南",
    "sec.dispScale": "变形与图形比例",
    "sec.cloudForce": "云图分量与内力项",
    "sec.scaleSettings": "图形比例与缩放",
    "sec.geoSettings": "几何与标注显示",
    "sec.forceSettings": "内力与云图显示",
    "sec.tolSettings": "节点消重与计算调度",
    "sec.noteToggle": "操作说明与计算假设",
    "sec.grid": "参数化框架网格",
    "sec.xara": "OpenSees / xara 求解器",
    "sec.designCtrl": "设计规范与结果总览",
    "sec.overallCfg": "总信息设置（YJK / PKPM）",
    "sec.nodeCoord": "节点坐标 ({u})",
    "sec.xform": "平移 / 复制",
    "sec.stiff": "杆件刚度覆盖",
    "sec.area": "面单元属性",
    "sec.divFrame": "杆件细分",
    "sec.divArea": "面细分 (nx × ny)",
    "sec.loadNode": "节点荷载 ({fu}, {mu})",
    "sec.loadMem": "杆件荷载 (局部+z)",
    "sec.loadArea": "面荷载 ({au})",
    "sec.memForce": "杆件内力图（点选杆件）",
    "sec.areaForce": "面内力 / 应力",
    "sec.matAssign": "材料指派 (杆/面)",
    "sec.rebar": "设计钢筋 (混凝土)",
    "sec.memSec": "杆件截面",
    "sec.areaThk": "面厚度 / 假设",
    "sec.cutList": "壳剖面",
    "sec.cutStress": "沿线应力",
    "sec.cutLoc": "剖面定位",
    "sec.designSel": "构件设计结果",
    "sec.designInfo": "设计信息",

    "stat.nodes": "节点",
    "stat.members": "杆件",
    "stat.areas": "面/壳",
    "stat.solverBuiltin": "当前求解器：内置直接刚度法 ({dim})",
    "stat.solverOs": "当前求解器：OpenSees (xara)",

    "lab.bays": "跨数",
    "lab.stories": "层数",
    "lab.span": "跨度 L ({u})",
    "lab.storyH": "层高 h ({u})",
    "lab.nsub": "段数/杆",
    "lab.amesh": "面细分",
    "lab.baysX": "X跨数",
    "lab.baysY": "Y跨数",
    "lab.spanX": "X向跨度 ({u})",
    "lab.spanY": "Y向跨度 ({u})",
    "lab.mag": "变形放大（0=原位，1=真实）",
    "lab.dscale": "内力图比例",
    "lab.lscale": "荷载图比例",
    "lab.dispCloud": "位移云图",
    "lab.areaCloud": "面应力图",
    "lab.steelCode": "钢结构规范",
    "lab.concCode": "混凝土规范",
    "lab.nodeTol": "消重容差(mm)",
    "lab.support": "支座",
    "lab.type": "类型",
    "lab.thk": "厚度 t ({u})",
    "lab.divN": "等分数 n",
    "lab.lmax": "最大段长({u})",
    "lab.nx": "nx (u向)",
    "lab.ny": "ny (v向)",
    "lab.hmax": "最大尺寸({u})",
    "lab.tri": "三角形",
    "lab.matE": "弹性模量 E ({su})",
    "lab.matNu": "泊松比 ν",
    "lab.secB": "宽 b ({u})",
    "lab.secH": "高 h ({u})",
    "lab.secD": "直径 d ({u})",
    "lab.secIb": "翼缘宽 b ({u})",
    "lab.secItw": "腹板厚 tw ({u})",
    "lab.secItf": "翼缘厚 tf ({u})",
    "lab.assumption": "假设",
    "lab.posA": "位置 a ({u})",
    "lab.startC": "起点 c ({u})",
    "lab.endD": "终点 d ({u})",
    "lab.cutX0": "起点 X",
    "lab.cutZ0": "起点 Z",
    "lab.cutX1": "终点 X",
    "lab.cutZ1": "终点 Z",
    "lab.cutCx": "中轴 X",
    "lab.cutCz": "中轴 Z",
    "lab.unitLen": "长度",
    "lab.unitForce": "力",
    "sb.color": "显色",
    "sb.showNodes": "显示节点",
    "sb.showNodesDesc": "显示图面节点圆点（默认开启，可取消）",
    "sb.showAxes": "显示轴线",
    "sb.showAxesDesc": "显示平面轴网线与轴号（默认开启，可取消）",
    "sb.colorTitle": "构件显色模式（选中后持续生效）",
    "sb.colorDefault": "默认(云图)",
    "sb.colorRole": "按类型",
    "sb.colorSec": "按截面",
    "sb.colorMat": "按材料",
    "sb.colorDefaultDesc": "按当前视图常规配色",
    "sb.colorRoleDesc": "柱 / 梁 / 撑 / 墙 / 板分类着色",
    "sb.colorSecDesc": "相同截面规格同色",
    "sb.colorMatDesc": "相同材料标号同色（如 C30 / Q355）",
    "sb.execAutoDone": "已自动执行",
    "sb.execManualDone": "已手动执行",
    "sb.execManualPending": "待手动执行",
    "sb.execAutoRunning": "自动执行中...",
    "sb.execRunning": "执行中...",
    "lab.planeZ": "平面Z",
    "lab.secY": "X剖面Y",
    "lab.secX": "Y剖面X",

    "chk.ids": "节点编号",
    "chk.loads": "荷载符号",
    "chk.loadVals": "荷载数值",
    "chk.mat": "显示材料",
    "chk.sec": "显示截面",
    "chk.shrink": "收缩（杆件 / 面单元）",
    "chk.areaMesh": "细分显示（杆分段 / 面网格）",
    "chk.extreme": "显示极值位置",
    "chk.shellBeam": "壳梁参考线（X向中线）",
    "chk.shellCol": "壳柱参考线（Z向中线）",
    "chk.extrude": "拉伸截面（3D实体）",
    "chk.axial": "轴力 N",
    "chk.moment": "弯矩 M",
    "chk.shear": "剪力 V",
    "chk.cuts": "剖面符号",
    "chk.forceVals": "内力数值",
    "chk.areaCloud": "面应力云图",
    "chk.shellBeamF": "壳梁内力",
    "chk.shellColF": "壳柱内力",
    "chk.cutSnap": "画线角度磁吸 15°",

    "opt.dMag": "总位移",
    "opt.dUx": "Ux（X向位移）",
    "opt.dUz": "Uz（Z向位移）",
    "opt.dUy": "Uy（Y向，3D）",
    "opt.cS1": "σ1 (最大主应力)",
    "opt.cNx": "Nx (壳膜内力)",
    "opt.bcFixed": "固定端 (UxUz+Ry)",
    "opt.bcFixed3d": "3D固定 (6自由度)",
    "opt.bcPin": "铰支座 (Ux, Uz)",
    "opt.bcPin3d": "3D铰支 (UxUyUz)",
    "opt.bcRollerZ": "竖向辊轴 (Uz)",
    "opt.bcRollerX": "水平辊轴 (Ux)",
    "opt.bcClampZ": "Z向固接 (UxUyUz+Ry)",
    "opt.bcFree": "自由",
    "opt.areaPlane": "平面 Plane",
    "opt.areaShell": "壳 Shell",
    "opt.triN2": "每边等分 n",
    "opt.mlUdl": "均布荷载 q",
    "opt.mlPoint": "集中荷载 P",
    "opt.mlTrap": "梯形局部荷载",
    "opt.secRect": "矩形",
    "opt.secCircle": "圆形",
    "opt.secI": "工字形",
    "opt.thStress": "平面应力",
    "opt.thStrain": "平面应变",
    "opt.thShellThin": "壳-薄板",
    "opt.thShellThick": "壳-厚板",

    "msg.ready": "就绪",
    "msg.xaraProbing": "正在探测求解服务器…",
    "msg.xaraNote": "支持导出 xara 脚本调用 OpenSees 求解回填，或直接读取 .py / .tcl 模型。",
    "msg.designEmpty": "尚未设计，点击上方工具栏「▶ 开始设计」或「⚡ 全过程」按所选规范计算。",
    "msg.designBriefEmpty": "点选一根杆件查看配筋/应力比详情。",
    "msg.noArea": "未选中面单元",
    "msg.pickMember": "请选择一根杆件",
    "msg.pickArea": "请选择一个面单元",
    "msg.nodeTolHint": "同一位置容差内只保留一个节点（默认 2mm）。",
    "msg.cloudTitle": "云图色标",
    "msg.calcTitle": "详细计算书",
    "msg.splitSideTip": "拖拽调节左侧面板宽度（双击恢复默认）",
    "msg.split3dTip": "拖拽调节 3D 左侧三小窗宽度（双击恢复默认）",
    "msg.collapseLeft": "折叠 1、2、3 号小窗口",
    "msg.expandLeft": "展开 1、2、3 号小窗口",
    "msg.dblCollapse": "双击：双折叠（隐藏小窗 + 左侧面板）",
    "msg.dblExpand": "双击：恢复双展开（小窗 + 左侧面板）",

    "mode.node": "模式：新增节点（右键或 Esc 退出）",
    "mode.member1": "模式：新增杆件 — 点击第一个节点",
    "mode.member2": "模式：新增杆件 — 点击第二个节点（右键/Esc 退出）",
    "mode.cut1": "模式：壳剖面 — 点击起点（近节点吸附，右键/Esc 退出）",
    "mode.cut2": "模式：壳剖面 — 点击终点（近节点吸附，右键/Esc 退出）",
    "mode.cutSnap": "磁吸15°（含X/Y轴）",

    "win.prefix": "{i}号 ",
    "win.plan": "XY平面 Z={v}",
    "win.secX": "X向剖面 Y={v}",
    "win.secY": "Y向剖面 X={v}",
    "win.persp": "3D结构",

    "note.geo": "<b>操作：</b>顶栏选阶段，命令条直达常用操作；选择模式下左键多选、右键取消，在数值框按 <b>Enter</b> 可直接应用当前分组。<br /><b>说明：</b>2D 为平面分析（Timoshenko 梁 + Q4/CST）；3D 为空间 6 自由度杆系 + 共面膜墙。四窗口支持滚轮缩放、中键平移、Shift+中键拖动旋转、双击互换；左键支持点选与框选（左→右全包、右→左相交，Shift 加选、Ctrl 减选）。<br /><b>壳梁/壳柱：</b>矩形壳中线积分生成参考线内力；3D 下可开启拉伸截面实体显示。"
  };

  var EN = {
    "app.title": "FrameLab · Structural Analysis & Design",
    "top.scale": "Scale",
    "top.save": "Save",
    "top.saveAs": "Save As",
    "top.saveDesc": "Save to bound project target (or choose one)",
    "top.saveAsDesc": "Save as folder / .framelab.zip / JSON",
    "top.open": "Open",
    "top.panel": "Panel",
    "top.panelShow": "Show Panel",
    "top.panelTip": "Toggle left inspector panel",
    "top.themeLight": "Light",
    "top.themeDark": "Dark",
    "top.themeToggle": "Switch Theme",
    "top.langTip": "Switch Language / 切换语言",

    "menu.model": "Model",
    "menu.load": "Loads",
    "menu.check": "Check",
    "menu.analyze": "Analyze",
    "menu.result": "Results",
    "menu.design": "Design",
    "menu.raft": "Raft",
    "menu.budget": "Budget",
    "menu.settings": "Settings",

    "rib.select": "▸ Select",
    "rib.selectTip": "Select mode (Left-click multi-select / Right-click cancel)",
    "rib.fit": "⊞ Fit",
    "rib.fitTip": "Fit to view",
    "rib.dimTip": "Switch 2D Planar / 3D Space view",
    "rib.node": "● Node",
    "rib.member": "╱ Member",
    "rib.plane": "▭ Plane",
    "rib.shell": "◇ Shell",
    "rib.grid": "⊞ Grid",
    "rib.demoFrame": "Frame Demo",
    "rib.demoShell": "Shell Demo",
    "rib.merge": "Merge",
    "rib.del": "✕ Delete",
    "rib.display": "Display",
    "rib.ids": "IDs",
    "rib.mat": "Material",
    "rib.sec": "Section",
    "idPop.title": "ID Labels",
    "idPop.node": "Nodes",
    "idPop.beam": "Beams",
    "idPop.col": "Columns",
    "idPop.wall": "Walls",
    "secPop.title": "Section Tags",
    "secPop.col": "Columns",
    "secPop.beam": "Beams",
    "secPop.wall": "Walls",
    "secPop.slab": "Slabs",
    "secPop.brace": "Braces",
    "secPop.all": "All",
    "secPop.none": "Clear",
    "rib.shrink": "Shrink",
    "rib.extrude": "Extrude",
    "rib.aiSkill": "🤖 AI Skill",

    "rib.loadNode": "↓ Nodal",
    "rib.loadUdl": "⇊ UDL",
    "rib.loadPoint": "↓ Point",
    "rib.loadTrap": "⊿ Trap",
    "rib.loadArea": "▤ Area",
    "rib.clearLoads": "Clear Loads",
    "rib.loadSym": "Arrows",
    "rib.loadVal": "Values",
    "loadPop.title": "Load Display",
    "loadPop.nodeBeam": "Node / Beam",
    "loadPop.slab": "Slab & Self-Wt",
    "loadPop.trib": "Yield Lines",
    "loadPop.slabTransfer": "Slab→Beam",
    "rib.scale": "Scale",

    "rib.chkRun": "Full Check",
    "rib.chkFixAll": "Auto-Fix",
    "rib.chkRules": "Rules",
    "rib.chkReport": "Check Report",
    "rib.chkVizIssues": "Issues",
    "rib.chkVizSec": "Section",
    "rib.chkVizMat": "Material",
    "rib.chkVizRole": "Role",
    "rib.chkVizConn": "Conn",
    "rib.chkVizLoad": "Transfer",
    "rib.chkIsolate": "Isolate",

    "rib.rebuild": "▶ Static Solve (Built-in)",
    "rib.osRun": "Run OpenSees",
    "rib.osBack": "Built-in",
    "rib.osImport": "Import .py/.tcl",
    "rib.osCopy": "Copy Script",
    "rib.osDemoPy": "Py Demo",
    "rib.osDemoTcl": "Tcl Demo",
    "rib.solverBuiltin": "Solver: Built-in",
    "rib.solverOs": "Solver: OpenSees",

    "rib.viewDisp": "Displacement",
    "rib.viewForce": "Forces",
    "rib.axial": "Axial N",
    "rib.shear": "Shear V",
    "rib.moment": "Moment M",
    "rib.forceVals": "Values",
    "rib.areaCloud": "Stress",
    "rib.cutAdd": "＋ Section Cut",
    "rib.anim": "▶ Animate",
    "rib.extreme": "Extrema",
    "rib.areaMesh": "Sub-mesh",

    "rib.designRun": "▶ Run Design",
    "rib.designFull": "⚡ Full Process",
    "rib.dRebar": "Rebar Req",
    "rib.dReal": "Rebar Prov",
    "rib.dLen": "Eff. Length",
    "rib.dLenTip": "Show member in-plane / out-of-plane effective length l0 (buckling factor μ in brackets)",
    "rib.dCrack": "Defl / Crack",
    "rib.dInfo": "Overall Metrics",
    "rib.designCfg": "⚙ General · Design",
    "rib.autoWind": "Wind Auto",
    "rib.autoSpectrum": "Seismic RS",
    "rib.rsRun": "▶ Run Spectrum",
    "rib.rsReport": "📊 Spectrum Report",
    "rib.overallCfg": "⚙ Parameters",
    "rib.overallReport": "Overall Report",
    "rib.calcBook": "Calc Report",
    "rib.toolbox": "Toolbox",

    "rib.resetDisp": "↺ Reset Display",
    "rib.mergeNow": "Merge Nodes",
    "rib.settingsHint": "Node merge tolerance, compute scheduling & notes",

    "sel.prefix": "Sel: ",
    "sel.del": "✕ Del",
    "sel.delTip": "Delete selected nodes, members, or areas",
    "sel.clear": "Clear",
    "sel.clearTip": "Clear selection",
    "sel.summary": "{n} N / {m} M",
    "sel.areaPart": " / {a} A",
    "sel.cutPart": " / {c} Cut",

    "sub.unit": "Element",
    "sub.mat": "Material",
    "sub.sec": "Section",
    "sub.div": "Mesh",
    "sub.grid": "Grid",
    "sub.chkAuto": "Auto Check",
    "sub.chkModel": "Model Audit",
    "sub.chkLoad": "Load Audit",
    "sub.force": "Member Force",
    "sub.cut": "Section Cut",
    "sub.display": "Contour",

    "act.apply": "Apply",
    "act.chkRun": "▶ Check",
    "act.chkFixAll": "Fix",
    "act.chkRules": "⚙ Rules",
    "act.add": "Add",
    "act.clearShort": "Clr",
    "act.delShort": "Del",
    "act.move": "Move",
    "act.copy": "Copy",
    "act.split": "Split",
    "act.reset": "Reset",
    "act.regen": "Rebuild",
    "act.solve": "Solve",
    "act.builtin": "Built-in",
    "act.import": "Import",
    "act.copyShort": "Copy",
    "act.pyDemo": "Py",
    "act.tclDemo": "Tcl",
    "act.merge": "Merge",
    "act.addCut": "＋Add",
    "act.restore": "Reset",
    "act.center": "Center",
    "act.align": "Align",
    "act.calcBookShort": "Report",
    "act.toolboxShort": "Toolbox",
    "act.animShort": "Anim",
    "act.print": "Print",
    "act.pdf": "Export PDF",
    "act.closeSplit": "Close",
    "act.genCalcBook": "Generate Calc Report",
    "act.overallCfg": "⚙ Parameters",
    "act.designCfg": "⚙ Design Params",
    "act.overallReport": "📊 Overall Report",

    "sec.modelStats": "Model Summary",
    "sec.autoLoads": "Auto Loads (from Parameters)",
    "sec.chkSummary": "Auto-Check Overview",
    "sec.chkIssues": "Diagnostics (Click to Locate)",
    "sec.chkModelViz": "Color-Coded Model Audit",
    "sec.chkConn": "Supports / Hinges / Eccentricity",
    "sec.chkProbe": "Entity Inspector Probe",
    "sec.chkLoadFilter": "Load Audit Display",
    "sec.chkStoryMass": "Story Loads & Unit Mass",
    "sec.chkBalance": "Transfer & Equilibrium Check",
    "sec.chkRulesModal": "Check Rules (Incl. Unconventional Warnings) & LLM Rule API",
    "sec.aiSkillModal": "🤖 AI / LLM Headless Modeling Skill Guide",
    "sec.dispScale": "Deformation & Diagram Scale",
    "sec.cloudForce": "Contour & Force Items",
    "sec.scaleSettings": "Scales & Amplification",
    "sec.geoSettings": "Geometry & Annotations",
    "sec.forceSettings": "Forces & Contours",
    "sec.tolSettings": "Node Merge & Compute Scheduling",
    "sec.noteToggle": "Controls & Analysis Notes",
    "sec.grid": "Parametric Frame Grid",
    "sec.xara": "OpenSees / xara Solver",
    "sec.designCtrl": "Design Codes & Summary",
    "sec.overallCfg": "Overall Parameters (YJK / PKPM)",
    "sec.nodeCoord": "Node Coords ({u})",
    "sec.xform": "Move / Copy",
    "sec.stiff": "Stiffness Override",
    "sec.area": "Area Element",
    "sec.divFrame": "Member Subdivision",
    "sec.divArea": "Area Mesh (nx × ny)",
    "sec.loadNode": "Nodal Load ({fu}, {mu})",
    "sec.loadMem": "Member Load (Local +z)",
    "sec.loadArea": "Area Load ({au})",
    "sec.memForce": "Member Diagram (Pick 1)",
    "sec.areaForce": "Area Force / Stress",
    "sec.matAssign": "Material (Member / Area)",
    "sec.rebar": "Rebar Grade (Concrete)",
    "sec.memSec": "Member Section",
    "sec.areaThk": "Area Thickness / Type",
    "sec.cutList": "Section Cuts",
    "sec.cutStress": "Stress Along Cut",
    "sec.cutLoc": "Cut Coordinates",
    "sec.designSel": "Member Design Result",
    "sec.designInfo": "Design Summary",

    "stat.nodes": "Nodes",
    "stat.members": "Members",
    "stat.areas": "Areas",
    "stat.solverBuiltin": "Solver: Built-in DSM ({dim})",
    "stat.solverOs": "Solver: OpenSees (xara)",

    "lab.bays": "Bays",
    "lab.stories": "Stories",
    "lab.span": "Span L ({u})",
    "lab.storyH": "Height h ({u})",
    "lab.nsub": "Seg/Mem",
    "lab.amesh": "Area Div",
    "lab.baysX": "Bays X",
    "lab.baysY": "Bays Y",
    "lab.spanX": "Span X ({u})",
    "lab.spanY": "Span Y ({u})",
    "lab.mag": "Deformation Scale (0=Off, 1=True)",
    "lab.dscale": "Force Diagram Scale",
    "lab.lscale": "Load Display Scale",
    "lab.dispCloud": "Disp Map",
    "lab.areaCloud": "Stress Map",
    "lab.steelCode": "Steel Code",
    "lab.concCode": "Concrete Code",
    "lab.nodeTol": "Merge Tol (mm)",
    "lab.support": "Support",
    "lab.type": "Type",
    "lab.thk": "Thick t ({u})",
    "lab.divN": "Divisions n",
    "lab.lmax": "Max Len ({u})",
    "lab.nx": "nx (u-dir)",
    "lab.ny": "ny (v-dir)",
    "lab.hmax": "Max Size ({u})",
    "lab.tri": "Triangle",
    "lab.matE": "Modulus E ({su})",
    "lab.matNu": "Poisson ν",
    "lab.secB": "Width b ({u})",
    "lab.secH": "Depth h ({u})",
    "lab.secD": "Dia d ({u})",
    "lab.secIb": "Flange b ({u})",
    "lab.secItw": "Web tw ({u})",
    "lab.secItf": "Flange tf ({u})",
    "lab.assumption": "Theory",
    "lab.posA": "Pos a ({u})",
    "lab.startC": "Start c ({u})",
    "lab.endD": "End d ({u})",
    "lab.cutX0": "Start X",
    "lab.cutZ0": "Start Z",
    "lab.cutX1": "End X",
    "lab.cutZ1": "End Z",
    "lab.cutCx": "Axis X",
    "lab.cutCz": "Axis Z",
    "lab.unitLen": "Len",
    "lab.unitForce": "Force",
    "sb.color": "Color",
    "sb.showNodes": "Show Nodes",
    "sb.showNodesDesc": "Display node dots on canvas (on by default)",
    "sb.showAxes": "Show Grid Axes",
    "sb.showAxesDesc": "Display plan grid lines and axis labels (on by default)",
    "sb.colorTitle": "Persistent Object Color Mode",
    "sb.colorDefault": "Default (Contour)",
    "sb.colorRole": "By Type",
    "sb.colorSec": "By Section",
    "sb.colorMat": "By Material",
    "sb.colorDefaultDesc": "Standard view colors",
    "sb.colorRoleDesc": "Color by Col / Beam / Brace / Wall / Slab",
    "sb.colorSecDesc": "Color by section profile",
    "sb.colorMatDesc": "Color by material grade (e.g. C30 / Q355)",
    "sb.execAutoDone": "Auto Executed",
    "sb.execManualDone": "Manually Executed",
    "sb.execManualPending": "Manual Run Needed",
    "sb.execAutoRunning": "Auto Running...",
    "sb.execRunning": "Running...",
    "lab.planeZ": "Plan Z",
    "lab.secY": "SecX Y",
    "lab.secX": "SecY X",

    "chk.ids": "Node IDs",
    "chk.loads": "Load Arrows",
    "chk.loadVals": "Load Values",
    "chk.mat": "Material Tag",
    "chk.sec": "Section Tag",
    "chk.shrink": "Shrink Objects (Member & Area)",
    "chk.areaMesh": "Show Sub-mesh (Rod & Area)",
    "chk.extreme": "Show Extrema",
    "chk.shellBeam": "Shell Beam Ref Line (X)",
    "chk.shellCol": "Shell Col Ref Line (Z)",
    "chk.extrude": "Extrude Sections (3D)",
    "chk.axial": "Axial N",
    "chk.moment": "Moment M",
    "chk.shear": "Shear V",
    "chk.cuts": "Cut Lines",
    "chk.forceVals": "Force Values",
    "chk.areaCloud": "Stress Contour",
    "chk.shellBeamF": "Shell Beam Force",
    "chk.shellColF": "Shell Col Force",
    "chk.cutSnap": "Snap Cut Angle 15°",

    "opt.dMag": "Total |U|",
    "opt.dUx": "Ux (X-Disp)",
    "opt.dUz": "Uz (Z-Disp)",
    "opt.dUy": "Uy (Y-Disp, 3D)",
    "opt.cS1": "σ1 (Max Principal)",
    "opt.cNx": "Nx (Membrane Force)",
    "opt.bcFixed": "Fixed (UxUz+Ry)",
    "opt.bcFixed3d": "3D Fixed (6 DOF)",
    "opt.bcPin": "Pinned (Ux, Uz)",
    "opt.bcPin3d": "3D Pinned (UxUyUz)",
    "opt.bcRollerZ": "Roller Z (Uz)",
    "opt.bcRollerX": "Roller X (Ux)",
    "opt.bcClampZ": "Clamp Z (UxUyUz+Ry)",
    "opt.bcFree": "Free",
    "opt.areaPlane": "Plane",
    "opt.areaShell": "Shell",
    "opt.triN2": "Edge div n",
    "opt.mlUdl": "Uniform Load q",
    "opt.mlPoint": "Point Load P",
    "opt.mlTrap": "Trapezoidal Load",
    "opt.secRect": "Rectangular",
    "opt.secCircle": "Circular",
    "opt.secI": "I-Section",
    "opt.thStress": "Plane Stress",
    "opt.thStrain": "Plane Strain",
    "opt.thShellThin": "Thin Shell",
    "opt.thShellThick": "Thick Shell",

    "msg.ready": "Ready",
    "msg.xaraProbing": "Probing local solver server…",
    "msg.xaraNote": "Export xara script for OpenSees analysis or import .py / .tcl models directly.",
    "msg.designEmpty": "Not designed yet. Click '▶ Run Design' or '⚡ Full Process' in the toolbar.",
    "msg.designBriefEmpty": "Select a member to view rebar / utilization details.",
    "msg.noArea": "No area selected",
    "msg.pickMember": "Select a member",
    "msg.pickArea": "Select an area element",
    "msg.nodeTolHint": "Nodes within tolerance are merged automatically (default 2 mm).",
    "msg.cloudTitle": "Contour Scale",
    "msg.calcTitle": "Calculation Report",
    "msg.splitSideTip": "Drag to resize left panel (double-click to reset)",
    "msg.split3dTip": "Drag to resize 3D viewports (double-click to reset)",
    "msg.collapseLeft": "Collapse sub-viewports 1-3",
    "msg.expandLeft": "Expand sub-viewports 1-3",
    "msg.dblCollapse": "Double-click: collapse panel & sub-views",
    "msg.dblExpand": "Double-click: restore panel & sub-views",

    "mode.node": "Mode: Add Node (Right-click or Esc to exit)",
    "mode.member1": "Mode: Add Member — click first node",
    "mode.member2": "Mode: Add Member — click second node (Right-click / Esc to exit)",
    "mode.cut1": "Mode: Section Cut — click start point (Right-click / Esc to exit)",
    "mode.cut2": "Mode: Section Cut — click end point (Right-click / Esc to exit)",
    "mode.cutSnap": "Snap 15° (X/Y)",

    "win.prefix": "Win {i} · ",
    "win.plan": "XY Plan Z={v}",
    "win.secX": "X-Sec Y={v}",
    "win.secY": "Y-Sec X={v}",
    "win.persp": "3D View",

    "note.geo": "<b>Controls:</b> Switch workflow stages in the top bar; left-click to multi-select, right-click to cancel. Press <b>Enter</b> in any field to apply its section.<br /><b>Solver:</b> 2D planar Timoshenko beam + Q4/CST; 3D 6-DOF frame + membrane/shell. Scroll to zoom, middle-drag to pan, Shift+middle-drag to orbit, double-click sub-view to swap; left-drag for box select (L→R enclose, R→L cross; Shift add, Ctrl remove).<br /><b>Shell Ref:</b> Rectangular shell centerline integration generates beam/column reference forces; 3D supports section extrusion."
  };

  function register(code, def) {
    if (!code || !def) { return; }
    if (!locales[code]) {
      locales[code] = {
        code: code,
        name: def.name || code,
        shortName: def.shortName || code,
        dir: def.dir || "ltr",
        messages: {}
      };
    } else {
      if (def.name) { locales[code].name = def.name; }
      if (def.shortName) { locales[code].shortName = def.shortName; }
      if (def.dir) { locales[code].dir = def.dir; }
    }
    var src = def.messages || {};
    for (var k in src) {
      if (Object.prototype.hasOwnProperty.call(src, k)) {
        locales[code].messages[k] = src[k];
      }
    }
  }

  function list() {
    var out = [];
    for (var k in locales) {
      if (Object.prototype.hasOwnProperty.call(locales, k)) {
        out.push({ code: k, name: locales[k].name, shortName: locales[k].shortName });
      }
    }
    return out;
  }

  function t(key, vars) {
    var pack = locales[currentLocale] && locales[currentLocale].messages;
    var fb = locales[FALLBACK_LOCALE] && locales[FALLBACK_LOCALE].messages;
    var str = (pack && pack[key] !== undefined) ? pack[key] : ((fb && fb[key] !== undefined) ? fb[key] : key);
    if (vars && typeof str === "string") {
      str = str.replace(/\{(\w+)\}/g, function (_, k) {
        return vars[k] !== undefined ? String(vars[k]) : "{" + k + "}";
      });
    }
    return str;
  }

  function setElementText(el, text) {
    // 保留 <label> 内嵌的 <input>/<select>/<b> 等子元素，仅更新文本节点
    if (!el.children || el.children.length === 0) {
      el.textContent = text;
      return;
    }
    var isChk = el.classList && el.classList.contains("chk");
    var nodes = el.childNodes;
    if (isChk) {
      for (var i = nodes.length - 1; i >= 0; i--) {
        if (nodes[i].nodeType === 3) {
          nodes[i].nodeValue = " " + text;
          return;
        }
      }
      el.appendChild(document.createTextNode(" " + text));
      return;
    }
    for (var j = 0; j < nodes.length; j++) {
      if (nodes[j].nodeType === 3 && nodes[j].nodeValue.trim().length > 0) {
        nodes[j].nodeValue = text;
        return;
      }
    }
    if (nodes.length > 0 && nodes[0].nodeType === 3) {
      nodes[0].nodeValue = text;
    } else {
      el.insertBefore(document.createTextNode(text), el.firstChild);
    }
  }

  function apply(root) {
    var doc = root || (typeof document !== "undefined" ? document : null);
    if (!doc || !doc.querySelectorAll) { return; }
    var els = doc.querySelectorAll("[data-i18n]");
    for (var i = 0; i < els.length; i++) {
      var k = els[i].getAttribute("data-i18n");
      if (k) { setElementText(els[i], t(k)); }
    }
    var htmlEls = doc.querySelectorAll("[data-i18n-html]");
    for (var h = 0; h < htmlEls.length; h++) {
      var hk = htmlEls[h].getAttribute("data-i18n-html");
      if (hk) { htmlEls[h].innerHTML = t(hk); }
    }
    var tipEls = doc.querySelectorAll("[data-i18n-title]");
    for (var j = 0; j < tipEls.length; j++) {
      var tk = tipEls[j].getAttribute("data-i18n-title");
      if (tk) { tipEls[j].setAttribute("title", t(tk)); }
    }
    var phEls = doc.querySelectorAll("[data-i18n-placeholder]");
    for (var p = 0; p < phEls.length; p++) {
      var pk = phEls[p].getAttribute("data-i18n-placeholder");
      if (pk) { phEls[p].setAttribute("placeholder", t(pk)); }
    }
    if (typeof document !== "undefined") {
      if (document.documentElement) {
        document.documentElement.lang = currentLocale;
        document.documentElement.dir = (locales[currentLocale] && locales[currentLocale].dir) || "ltr";
      }
      document.title = t("app.title");
    }
  }

  function setLocale(code, silent) {
    if (!locales[code]) { code = FALLBACK_LOCALE; }
    currentLocale = code;
    try {
      if (typeof localStorage !== "undefined") { localStorage.setItem(STORAGE_KEY, code); }
    } catch (e) {}
    apply();
    if (!silent) {
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](code); } catch (err) {}
      }
    }
    return code;
  }

  function getLocale() { return currentLocale; }

  function onChange(fn) {
    if (typeof fn === "function" && listeners.indexOf(fn) === -1) {
      listeners.push(fn);
    }
  }

  function bindSelect(sel) {
    if (!sel) { return; }
    function rebuildOpts() {
      var items = list();
      sel.innerHTML = "";
      for (var i = 0; i < items.length; i++) {
        var opt = document.createElement("option");
        opt.value = items[i].code;
        opt.textContent = items[i].shortName;
        opt.title = items[i].name;
        if (items[i].code === currentLocale) { opt.selected = true; }
        sel.appendChild(opt);
      }
    }
    rebuildOpts();
    if (!sel._i18nBound) {
      sel._i18nBound = true;
      sel.addEventListener("change", function () { setLocale(sel.value); });
      onChange(function (code) { if (sel.value !== code) { sel.value = code; } });
    }
  }

  register("zh-CN", { name: "简体中文", shortName: "中文", messages: ZH_CN });
  register("en", { name: "English", shortName: "EN", messages: EN });

  // 初始化读取持久化语言（默认简体中文）
  try {
    if (typeof localStorage !== "undefined") {
      var saved = localStorage.getItem(STORAGE_KEY);
      if (saved && locales[saved]) { currentLocale = saved; }
    }
  } catch (e) {}

  global.FrameI18n = {
    register: register,
    list: list,
    t: t,
    apply: apply,
    setLocale: setLocale,
    getLocale: getLocale,
    onChange: onChange,
    bindSelect: bindSelect
  };
})(typeof window !== "undefined" ? window : globalThis);
