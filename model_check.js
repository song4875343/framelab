/* FrameLab 模型检查、荷载校核与自动体检引擎（对标 YJK / PKPM 数检与荷载校核）
 * 零 DOM 依赖，可同时在浏览器 (window.FrameModelCheck) 与 Node (module.exports) 中使用。
 *
 * 核心能力：
 *   1. 自动体检 5 大类 22 项工程规则（几何拓扑 / 边界稳定 / 截面属性 / 荷载导荷 / 规范平衡）
 *   2. 手动模型核查汇总（截面归类着色 / 材料归类着色 / 构件角色 / 连接与边界清单 / 构件核查探针）
 *   3. 手动荷载校核汇总（分来源工况分解 / 楼层荷载与单位面积质量 / 板导荷守恒 / 静力平衡核验）
 *   4. 安全自动修复纯函数（清理零长杆 / 去重杆件 / 清理孤立点 / T形交点打断）
 *   5. 打印/HTML 版《模型与荷载数检报告》生成
 */
(function (global) {
  "use strict";

  var PALETTE = [
    "#38bdf8", "#f59e0b", "#34d399", "#a78bfa", "#fb7185",
    "#2dd4bf", "#facc15", "#60a5fa", "#f472b6", "#4ade80",
    "#fb923c", "#818cf8", "#22d3ee", "#e879f9", "#a3e635"
  ];

  var ROLE_META = {
    col:   { label: "框架柱", color: "#f59e0b" },
    beam:  { label: "框架梁", color: "#38bdf8" },
    brace: { label: "斜撑/支撑", color: "#a78bfa" },
    wall:  { label: "剪力墙/壳", color: "#34d399" },
    slab:  { label: "楼板/水平壳", color: "#2dd4bf" },
    plane: { label: "平面单元", color: "#fb7185" }
  };

  var PORTAL_ROLE_META = {
    colOuter:  { label: "刚架边柱", color: "#f59e0b" },
    colInner:  { label: "刚架中柱", color: "#fb923c" },
    colRocker: { label: "摇摆柱",   color: "#facc15" },
    rafter:    { label: "屋面斜梁", color: "#38bdf8" },
    tie:       { label: "系杆",     color: "#2dd4bf" },
    brace:     { label: "柱间支撑", color: "#a78bfa" }
  };

  // 按材质固定语义色：混凝土采用冷蓝/青紫系，钢材采用暖橙/琥珀/玫红系，铝合金采用绿色系，
  // 保证任意标准层/单层2D平面与3D全楼视图下，钢结构与混凝土结构颜色绝对区分且前后一致。
  var MATERIAL_COLORS = {
    C20: "#2dd4bf", C25: "#22d3ee", C30: "#38bdf8", C35: "#60a5fa",
    C40: "#818cf8", C45: "#6366f1", C50: "#3b82f6", C55: "#0284c7", C60: "#0ea5e9",
    Q235: "#f59e0b", Q345: "#fb923c", Q355: "#f97316", Q390: "#fb7185", Q420: "#ef4444", Q460: "#e879f9",
    AL6061: "#34d399"
  };
  function materialColor(label, fallbackIdx) {
    var s = String(label || "").trim().toUpperCase();
    if (MATERIAL_COLORS[s]) { return MATERIAL_COLORS[s]; }
    var mSteel = s.match(/Q(\d{3})/);
    if (mSteel) {
      var sk = "Q" + mSteel[1];
      return MATERIAL_COLORS[sk] || "#f59e0b";
    }
    var mConc = s.match(/(?:^|[^A-Z0-9])C(\d{2})(?:$|[^0-9])/);
    if (mConc) {
      var ck = "C" + mConc[1];
      return MATERIAL_COLORS[ck] || "#38bdf8";
    }
    if (/钢|STEEL/.test(s)) { return "#f59e0b"; }
    if (/铝|AL\d|6061/.test(s)) { return "#34d399"; }
    if (/混凝土|CONC/.test(s)) { return "#38bdf8"; }
    if (fallbackIdx != null) { return PALETTE[fallbackIdx % PALETTE.length]; }
    return null;
  }

  var CATEGORY_META = {
    geo:      { id: "geo",      name: "几何拓扑",   order: 1 },
    bc:       { id: "bc",       name: "边界稳定",   order: 2 },
    prop:     { id: "prop",     name: "截面属性",   order: 3 },
    load:     { id: "load",     name: "荷载导荷",   order: 4 },
    code:     { id: "code",     name: "规范平衡",   order: 5 },
    abnormal: { id: "abnormal", name: "超常规预警", order: 6 },
    custom:   { id: "custom",   name: "自定义/AI",  order: 7 }
  };

  var STAGE_META = {
    data:  { id: "data",  name: "数据完整性", order: 1 },
    param: { id: "param", name: "参数一致性", order: 2 },
    model: { id: "model", name: "模型合理性", order: 3 }
  };

  /* ==================== 内置规则注册表（支持逐项勾选/取消） ==================== */
  var RULE_CATALOG = [
    // 1. 几何与拓扑
    { code: "GEO-01",  category: "geo", stage: "data",  severity: "error",   name: "重合节点 / 过近节点",       desc: "间距 ≤ 消重容差或 < 50mm 的节点", defaultEnabled: true },
    { code: "GEO-02",  category: "geo", stage: "data",  severity: "error",   name: "零长度 / 极短杆件",         desc: "长度 < 0.05m 或起终点相同的无效杆", defaultEnabled: true },
    { code: "GEO-03",  category: "geo", stage: "data",  severity: "error",   name: "重合重复杆件",             desc: "同起终点重复布置杆件导致刚度/自重双倍", defaultEnabled: true },
    { code: "GEO-04",  category: "geo", stage: "data",  severity: "warning", name: "孤立游离节点",             desc: "未连接任何杆件或面单元的节点", defaultEnabled: true },
    { code: "GEO-05",  category: "geo", stage: "data",  severity: "error",   name: "T 形未打断连接",           desc: "节点落在杆件内部未打断连接", defaultEnabled: true },
    { code: "GEO-05B", category: "geo", stage: "data",  severity: "warning", name: "同层梁无交点平面交叉",     desc: "同标高水平梁相交但缺少公共节点", defaultEnabled: true },
    { code: "GEO-06",  category: "geo", stage: "data",  severity: "error",   name: "退化/凹形/翘曲面单元",     desc: "面面积过小、凹四边形、严重翘曲或长宽比 > 5", defaultEnabled: true },
    { code: "GEO-07",  category: "geo", stage: "model", severity: "warning", name: "YJK 上下层柱位错位/悬空",  desc: "上层柱底在下层无承托或出现微量偏移", defaultEnabled: true },
    { code: "GEO-08",  category: "geo", stage: "data",  severity: "error",   name: "YJK 空间层锚定引用失效",   desc: "空间层构件锚定的楼层节点已不存在", defaultEnabled: true },
    { code: "GEO-09",  category: "geo", stage: "data",  severity: "error",   name: "YJK 层排除与空间层锚定冲突", desc: "Layer 3 单层排除柱/梁/墙后，Layer 2 空间构件仍锚定该位且失去支承", defaultEnabled: true },
    { code: "GEO-10",  category: "geo", stage: "data",  severity: "warning", name: "YJK 孤儿/失效 Layer 3 覆写", desc: "存在指向已删楼层或已删标准层构件的残留 Layer 3 覆写记录", defaultEnabled: true },
    { code: "GEO-11",  category: "geo", stage: "model", severity: "warning", name: "YJK 单层删板导致隔板分裂/大开洞", desc: "Layer 3 排除楼板使同层剩余板分裂为多个不连通岛屿或全层开洞", defaultEnabled: true },
    { code: "GEO-12",  category: "geo", stage: "model", severity: "info",    name: "空间节点落入 2D 壳面内部协调", desc: "检测到节点落在墙/壳板面内部，Layer 4（实为处理流程）已通过 us×vs 网格自动共节点", defaultEnabled: true },
    // 2. 边界与稳定
    { code: "BC-01",   category: "bc",  stage: "data",  severity: "error",   name: "缺失支座 / 整体约束不足",   desc: "无支座、自由度不足或 3D 铰支座共线失稳", defaultEnabled: true },
    { code: "BC-02",   category: "bc",  stage: "model", severity: "warning", name: "基础/支座不在同一标高",     desc: "支座分布于多个标高，核实是否为分台阶基础", defaultEnabled: true },
    { code: "BC-03",   category: "bc",  stage: "data",  severity: "error",   name: "局部机构 / 铰接超释放",     desc: "节点全铰释放无转动约束或悬臂根部铰接", defaultEnabled: true },
    { code: "BC-04",   category: "bc",  stage: "data",  severity: "error",   name: "孤立子结构检查",           desc: "与主结构断开且无支座的独立子块", defaultEnabled: true },
    { code: "BC-05",   category: "bc",  stage: "model", severity: "error",   name: "静力求解奇异 / 极大位移",   desc: "刚度矩阵奇异或最大位移超结构尺寸 1/20", defaultEnabled: true },
    // 3. 截面与属性
    { code: "PROP-01", category: "prop", stage: "data",  severity: "error",   name: "非法截面尺寸或材料参数",   desc: "尺寸/厚度/E ≤ 0、工字钢越界或泊松比非法", defaultEnabled: true },
    { code: "PROP-02", category: "prop", stage: "model", severity: "warning", name: "极端高跨比/细长比/墙厚比", desc: "梁 h/L < 1/24 或 > 1/2.5、柱 H/b > 25 等极端值", defaultEnabled: true },
    { code: "PROP-03", category: "prop", stage: "model", severity: "warning", name: "杆件刚性偏心量过大",       desc: "偏心 > 0.5m 或超过截面最大尺寸 60%", defaultEnabled: true },
    { code: "PROP-04", category: "prop", stage: "model", severity: "warning", name: "上下层柱截面/标号倒置",    desc: "上层柱截面面积或混凝土标号大于下层柱", defaultEnabled: true },
    { code: "PROP-05", category: "prop", stage: "model", severity: "warning", name: "YJK Layer 3 局部属性突变/柱铰接", desc: "单层覆写使柱截面面积骤减 > 25%、标号降低或对柱施加铰接释放", defaultEnabled: true },
    { code: "PROP-06", category: "prop", stage: "model", severity: "warning", name: "材料与截面类型不匹配", desc: "一般情况实心截面(矩形/圆形)应为混凝土材料，H型/工字型/钢管等应为钢结构材料", defaultEnabled: true },
    // 4. 荷载与导荷
    { code: "LOAD-01", category: "load", stage: "data",  severity: "error",   name: "全模型零荷载 / 恒载缺失",   desc: "未开启自重且恒载/全工况无输入", defaultEnabled: true },
    { code: "LOAD-02", category: "load", stage: "data",  severity: "warning", name: "活载工况 (L) 为空",         desc: "有楼层/楼板但活载工况无任何输入", defaultEnabled: true },
    { code: "LOAD-03", category: "load", stage: "data",  severity: "warning", name: "YJK 楼板全零荷载",         desc: "标准层楼板恒载与活载均为 0 kN/m²", defaultEnabled: true },
    { code: "LOAD-03B",category: "load", stage: "data",  severity: "warning", name: "楼板导荷不守恒 / 落空边",   desc: "楼板边缘缺少承托梁导致导荷折损 > 8%", defaultEnabled: true },
    { code: "LOAD-04", category: "load", stage: "data",  severity: "warning", name: "重力荷载方向疑似反向",     desc: "恒/活工况下水平梁荷载为正值（向上）", defaultEnabled: true },
    { code: "LOAD-04B",category: "load", stage: "data",  severity: "warning", name: "荷载量级极端超大",         desc: "线载 > 300 kN/m 或节点力 > 50,000 kN", defaultEnabled: true },
    { code: "LOAD-05", category: "load", stage: "model", severity: "warning", name: "楼层单位面积质量极端异常", desc: "楼层等效恒+活面载 < 2 或 > 30 kN/m²", defaultEnabled: true },
    { code: "LOAD-06", category: "load", stage: "param", severity: "warning", name: "同向自动与手动风载重复",   desc: "同一方向同时存在自动风荷载与手动风荷载，可能重复计入", defaultEnabled: true },
    { code: "LOAD-06B",category: "load", stage: "param", severity: "info",    name: "反应谱地震状态提示",       desc: "已启用反应谱地震但尚未计算或结果已过期", defaultEnabled: true },
    { code: "LOAD-07", category: "load", stage: "param", severity: "warning", name: "荷载组合覆盖完整性",       desc: "存在活跃工况未被规范荷载组合覆盖", defaultEnabled: true },
    { code: "LOAD-08", category: "load", stage: "data",  severity: "warning", name: "YJK Layer 3 荷载替换归零/落空导荷", desc: "单层 replace 荷载覆写将杆载清空，或单层删梁导致相邻导荷板失去支承边", defaultEnabled: true },
    { code: "LOAD-09", category: "load", stage: "model", severity: "warning", name: "闭自动自重时板恒载小于理论自重", desc: "未开启自动板自重时，楼板输入总恒载 D < 25×t (kN/m²)", defaultEnabled: true },
    { code: "LOAD-10", category: "load", stage: "model", severity: "warning", name: "长宽比≥2.0 仍设为双向导荷板", desc: "狭长楼板长宽比 ≥ 2.0，按规范宜改为单向导荷", defaultEnabled: true },
    { code: "LOAD-11", category: "load", stage: "model", severity: "info",    name: "外圈周边梁漏输外墙/幕墙线荷载", desc: "楼层包络边界上的梁无直接恒载，请确认是否有外墙或幕墙", defaultEnabled: true },
    { code: "LOAD-12", category: "load", stage: "model", severity: "warning", name: "同层楼板荷载离群突变", desc: "单块楼板恒/活载相对同标准层中位数偏差超过 2.5 倍", defaultEnabled: true },
    { code: "LOAD-13", category: "load", stage: "model", severity: "warning", name: "算前相邻层单位面积荷载比突变", desc: "相邻自然层单位面积恒+活荷载比值 > 1.45 或 < 0.65", defaultEnabled: true },
    { code: "LOAD-14", category: "load", stage: "data",  severity: "info",    name: "板洞/楼梯洞周边梁荷载核查", desc: "标记为板洞的楼板不计自重与面载，请核实楼梯/井道传导线荷载", defaultEnabled: true },
    // 5. 规范参数
    { code: "CODE-02", category: "code", stage: "param", severity: "info",    name: "倾斜杆件自动归类提醒",     desc: "25°~65° 斜杆自动归为斜撑，提请确认", defaultEnabled: true },
    { code: "CODE-02B",category: "code", stage: "param", severity: "warning", name: "地下室层数与总信息一致",   desc: "YJK 地下室层数与总信息嵌固设置不一致", defaultEnabled: true },
    { code: "L4-AUDIT",category: "code", stage: "model", severity: "info",    name: "YJK 四层架构局部修改审图台账", desc: "汇总全楼 Layer 2 空间层、Layer 3 单层覆写/排除与 Layer 4（其实叫第四层不妥，实为处理流程）自动打断清单供审图核对", defaultEnabled: true },
    // 6. 超常规预警（不一定是错的，提请设计人员重点核实）
    { code: "ABN-01",  category: "abnormal", stage: "model", severity: "warning", name: "梁跨高比过大（过柔梁）",     desc: "RC 梁 L/h > 18 或钢梁 L/h > 25，关注挠度裂缝与舒适度", defaultEnabled: true },
    { code: "ABN-02",  category: "abnormal", stage: "model", severity: "warning", name: "梁跨高比过小（深梁/短梁）",   desc: "L/h < 4.0 (L ≥ 1m)，平截面假定偏差大，需按深梁构造", defaultEnabled: true },
    { code: "ABN-03",  category: "abnormal", stage: "model", severity: "warning", name: "梁高宽比超常规",             desc: "RC 梁 h/b > 4.0（过窄高）或 h/b < 1.0（宽扁梁）", defaultEnabled: true },
    { code: "ABN-04",  category: "abnormal", stage: "model", severity: "warning", name: "特大跨度梁预警",             desc: "RC 梁跨度 > 12m 或钢梁 > 18m，关注起拱与竖向地震", defaultEnabled: true },
    { code: "ABN-05",  category: "abnormal", stage: "model", severity: "warning", name: "大悬挑构件预警",             desc: "悬挑长度 > 2.5m，关注倾覆抗拔、竖向地震与抗裂", defaultEnabled: true },
    { code: "ABN-06",  category: "abnormal", stage: "model", severity: "warning", name: "柱截面过小或细长柱预警",     desc: "RC 柱最小边 < 300mm 或柱细长比 H/b > 18", defaultEnabled: true },
    { code: "ABN-07",  category: "abnormal", stage: "model", severity: "warning", name: "短柱 / 超短柱剪跨比风险",    desc: "RC 柱净高比 H/hc < 4.0（剪跨比 < 2），抗震易脆性剪切", defaultEnabled: true },
    { code: "ABN-08",  category: "abnormal", stage: "model", severity: "warning", name: "柱截面扁平比过大",           desc: "矩形柱长宽比 max/min > 3.0，接近异形柱/短肢墙", defaultEnabled: true },
    { code: "ABN-09",  category: "abnormal", stage: "model", severity: "warning", name: "剪力墙过薄或超厚预警",       desc: "墙厚 < 160mm 或 > 600mm，提请核查规范限值与自重", defaultEnabled: true },
    { code: "ABN-10",  category: "abnormal", stage: "model", severity: "warning", name: "楼板厚度过薄或过厚",         desc: "现浇楼板厚度 < 100mm 或 > 250mm（厚板/转换板）", defaultEnabled: true },
    { code: "ABN-11",  category: "abnormal", stage: "model", severity: "warning", name: "楼板大跨度或跨厚比过大",     desc: "楼板短跨 > 6m 或跨厚比 > 40（双向）/ > 32（单向）", defaultEnabled: true },
    { code: "ABN-12",  category: "abnormal", stage: "model", severity: "warning", name: "楼面单项漏输恒载或活载",     desc: "YJK 楼板仅输恒载缺活载（或仅输活载缺恒载）", defaultEnabled: true },
    { code: "ABN-13",  category: "abnormal", stage: "model", severity: "warning", name: "楼面恒/活载异常偏大或偏小",  desc: "板恒载 < 2 或 > 15 kN/m²；板活载 < 0.5 或 > 12 kN/m²", defaultEnabled: true },
    { code: "ABN-14",  category: "abnormal", stage: "model", severity: "warning", name: "梁上线荷载异常偏大或极小",   desc: "手动线载 > 80 kN/m 或非零但极小 < 0.2 kN/m", defaultEnabled: true },
    { code: "ABN-15",  category: "abnormal", stage: "model", severity: "warning", name: "节点集中荷载异常偏大或极小", desc: "节点集中力 > 2000 kN 或非零但极小 < 0.1 kN", defaultEnabled: true },
    { code: "ABN-16",  category: "abnormal", stage: "model", severity: "warning", name: "楼层层高超常规",             desc: "层高 > 6.0m（高大空间）或 < 2.4m（极矮夹层）", defaultEnabled: true },
    { code: "ABN-17",  category: "abnormal", stage: "model", severity: "warning", name: "相邻楼层层高突变",           desc: "相邻楼层层高比 > 1.5，关注软弱层与刚度突变", defaultEnabled: true },
    { code: "ABN-18",  category: "abnormal", stage: "model", severity: "warning", name: "楼层等效面载偏轻或偏重",     desc: "含楼板模型楼层等效恒+活面载 < 6 或 > 22 kN/m²", defaultEnabled: true },
    { code: "ABN-19",  category: "abnormal", stage: "model", severity: "warning", name: "混凝土标号偏低或超高强",     desc: "混凝土强度等级 < C25 或 > C60，提请核查抗震与延性", defaultEnabled: true },
    { code: "ABN-20",  category: "abnormal", stage: "model", severity: "warning", name: "节点区梁柱截面悬殊",         desc: "梁宽 > 柱宽 + 50mm 或梁高 > 1.8×柱宽，关注锚固与偏心", defaultEnabled: true },
    { code: "ABN-21",  category: "abnormal", stage: "model", severity: "warning", name: "平面荷载重心显著偏心",       desc: "3D 多跨结构荷载重心偏离几何形心 > 15%，关注扭转不规则", defaultEnabled: true }
  ];

  var RULE_STAGE_MAP = {};
  RULE_CATALOG.forEach(function (r) { RULE_STAGE_MAP[r.code] = r.stage || "model"; });

  /* ==================== 门式刚架专项规则注册表（GB 51022-2015 / GB 50017-2017 / GB 50009-2012） ==================== */
  var PORTAL_RULE_CATALOG = [
    // 1. 几何与拓扑
    { code: "PF-GEO-01",  category: "geo",      stage: "data",  severity: "error",   name: "重合节点 / 过近节点",           desc: "间距 ≤ 消重容差或 < 50mm 的节点", defaultEnabled: true },
    { code: "PF-GEO-02",  category: "geo",      stage: "data",  severity: "error",   name: "零长度 / 极短杆件",             desc: "长度 < 0.05m 或起终点相同的无效杆", defaultEnabled: true },
    { code: "PF-GEO-03",  category: "geo",      stage: "data",  severity: "error",   name: "重合重复杆件",                 desc: "同起终点重复布置杆件导致刚度/自重双倍", defaultEnabled: true },
    { code: "PF-GEO-04",  category: "geo",      stage: "data",  severity: "warning", name: "孤立游离节点",                 desc: "未连接任何刚架构件的节点", defaultEnabled: true },
    { code: "PF-GEO-05",  category: "geo",      stage: "data",  severity: "error",   name: "T 形未打断连接",               desc: "节点落在斜梁或柱内部未打断连接", defaultEnabled: true },
    { code: "PF-GEO-06",  category: "geo",      stage: "model", severity: "warning", name: "屋面坡度超出常用范围",         desc: "GB 51022 §3.2.1 宜取 1/20~1/8（5%~12.5%），过缓不利排水、过陡增大风压与推力", defaultEnabled: true },
    { code: "PF-GEO-07",  category: "geo",      stage: "model", severity: "info",    name: "门刚跨度/檐高/总宽适用范围",   desc: "GB 51022 §1.0.2/§3.2：单跨 > 36m、檐口高 > 18m 或总宽 > 60m 时需核查规范适用性与温度缝", defaultEnabled: true },
    { code: "PF-GEO-08",  category: "geo",      stage: "model", severity: "warning", name: "变截面斜梁大/小端方向核查",    desc: "近柱变截面斜梁大端应靠檐口负弯矩区（柱顶），疑似反向布置时预警", defaultEnabled: true },
    { code: "PF-GEO-09",  category: "geo",      stage: "model", severity: "warning", name: "变截面钢柱大/小端方向核查",    desc: "铰接柱脚变截面边柱宜下小上大（大端靠檐口），若倒置则提醒核实", defaultEnabled: true },
    // 2. 边界与机构稳定
    { code: "PF-BC-01",   category: "bc",       stage: "data",  severity: "error",   name: "柱脚支座缺失 / 整体约束不足",  desc: "无支座、自由度不足或 3D 铰支座共线失稳", defaultEnabled: true },
    { code: "PF-BC-02",   category: "bc",       stage: "model", severity: "warning", name: "柱脚支座不在同一标高",         desc: "柱脚分布于多个标高，核实是否为台阶基础或高低跨", defaultEnabled: true },
    { code: "PF-BC-03",   category: "bc",       stage: "data",  severity: "error",   name: "局部机构 / 铰接超释放",        desc: "排除合法摇摆柱外，节点全铰释放、悬臂根部铰接或全柱脚+柱顶皆铰构成机构", defaultEnabled: true },
    { code: "PF-BC-04",   category: "bc",       stage: "data",  severity: "error",   name: "孤立子结构检查",               desc: "与主刚架断开且无支座的独立子块", defaultEnabled: true },
    { code: "PF-BC-05",   category: "bc",       stage: "model", severity: "error",   name: "静力求解奇异 / 极大位移",      desc: "刚度矩阵奇异或最大位移超刚架尺度 1/20", defaultEnabled: true },
    { code: "PF-BC-06",   category: "bc",       stage: "model", severity: "warning", name: "3D 门刚柱间支撑与系杆完整性",  desc: "3D 多开间门刚应设置柱间支撑与纵向系杆，确保纵向抗侧稳定", defaultEnabled: true },
    { code: "PF-BC-07",   category: "bc",       stage: "model", severity: "warning", name: "摇摆柱比例与抗侧柱负担核查",   desc: "GB 51022 A.0.6/A.0.8：全部为摇摆柱将失稳；比例 ≥ 50% 应重点复核抗侧边柱稳定", defaultEnabled: true },
    // 3. 截面、板件宽厚比与材料
    { code: "PF-PROP-01", category: "prop",     stage: "data",  severity: "error",   name: "非法截面尺寸或材料参数",       desc: "尺寸 ≤ 0、H型钢 2tf ≥ h 或 tw ≥ b、变截面小端越界或 E/ν 非法", defaultEnabled: true },
    { code: "PF-PROP-02", category: "prop",     stage: "model", severity: "warning", name: "材料与截面类型不匹配",         desc: "门刚主构件应为钢材+H型/箱型/圆管截面，防止误配混凝土或实心矩形", defaultEnabled: true },
    { code: "PF-PROP-03", category: "prop",     stage: "model", severity: "warning", name: "变截面楔形坡度/突变核查",      desc: "腹板高变化率 (hmax-hmin)/L > 1/6 或相邻斜梁/柱段截面高度突变 > 2.0 倍", defaultEnabled: true },
    { code: "PF-PROP-04", category: "prop",     stage: "model", severity: "warning", name: "腹板高厚比与翼缘宽厚比预检",   desc: "GB 51022 表7.1.1：翼缘 b1/tf > 15εk 或腹板 hw/tw > 250εk 预警；80εk~250εk 提示屈曲后强度", defaultEnabled: true },
    { code: "PF-PROP-05", category: "prop",     stage: "model", severity: "warning", name: "钢构件板厚偏薄预警",           desc: "主刚架腹板 tw < 4mm、翼缘 tf < 6mm 或系杆/支撑壁厚 t < 3mm", defaultEnabled: true },
    { code: "PF-PROP-06", category: "prop",     stage: "model", severity: "warning", name: "钢材牌号非常规核查",           desc: "未匹配常见国标结构钢（Q235/Q345/Q355/Q390/Q420/Q460）", defaultEnabled: true },
    { code: "PF-PROP-07", category: "prop",     stage: "model", severity: "warning", name: "杆件刚性偏心量过大",           desc: "偏心 > 0.5m 或超过截面最大尺寸 60%", defaultEnabled: true },
    // 4. 荷载、风雪方向与组合
    { code: "PF-LOAD-01", category: "load",     stage: "data",  severity: "error",   name: "全模型零荷载 / 恒载缺失",       desc: "未开启自重且恒载/全工况无输入", defaultEnabled: true },
    { code: "PF-LOAD-02", category: "load",     stage: "data",  severity: "warning", name: "屋面活载与雪荷载同时为空",     desc: "轻钢门刚应至少输入屋面活载 (L) 或雪荷载 (S1~S4)", defaultEnabled: true },
    { code: "PF-LOAD-03", category: "load",     stage: "data",  severity: "warning", name: "门刚缺少风荷载工况",           desc: "未输入左/右定向风 (WxL/WxR) 或常规风 (Wx/Wy)，风吸上拔常为控制工况", defaultEnabled: true },
    { code: "PF-LOAD-04", category: "load",     stage: "data",  severity: "warning", name: "定向风荷载方向与对称性核查",   desc: "WxL 应推向 +X、WxR 应推向 -X、屋面吸力 Fz > 0 且宜成对输入", defaultEnabled: true },
    { code: "PF-LOAD-05", category: "load",     stage: "data",  severity: "warning", name: "重力/雪荷载方向疑似反向",      desc: "D/L/S1~S4 工况下屋面斜梁荷载合力向上（正值）", defaultEnabled: true },
    { code: "PF-LOAD-06", category: "load",     stage: "data",  severity: "warning", name: "门刚荷载量级异常超大",         desc: "杆件线载 > 100 kN/m 或节点集中力 > 5,000 kN（不误报斜梁轴向补偿小节点力）", defaultEnabled: true },
    { code: "PF-LOAD-07", category: "load",     stage: "param", severity: "warning", name: "门刚组合完整性/互斥与防上拔",  desc: "核查工况覆盖、L 与 S1~S4 互斥、定向风不反号及 1.0D+1.5W 防风上拔组合", defaultEnabled: true },
    { code: "PF-LOAD-08", category: "load",     stage: "model", severity: "warning", name: "多跨天沟缺谷线堆积雪 (S4)",    desc: "GB 50009 表7.2.1：多跨双坡带天沟刚架宜补充谷线梯形堆积雪工况 S4", defaultEnabled: true },
    { code: "PF-LOAD-09", category: "load",     stage: "param", severity: "info",    name: "同向自动与手动风载重复",       desc: "Wx/Wy 同时存在自动生成风载与手动风载，可能重复计入", defaultEnabled: true },
    { code: "PF-LOAD-10", category: "load",     stage: "param", severity: "info",    name: "反应谱地震状态提示",           desc: "已启用反应谱地震但尚未计算或结果已过期", defaultEnabled: true },
    // 5. 规范参数与稳定分析方法
    { code: "PF-CODE-01", category: "code",     stage: "param", severity: "warning", name: "门刚钢结构设计规范一致性",     desc: "门式刚架推荐选用 GB 51022-2015 作为钢结构设计规范", defaultEnabled: true },
    { code: "PF-CODE-02", category: "code",     stage: "param", severity: "warning", name: "平面内稳定分析方法适用性",     desc: "A.0.8 仅适用单层等檐高 2D 无阶形柱刚架；屈曲模态法当前仅限 2D", defaultEnabled: true },
    { code: "PF-CODE-03", category: "code",     stage: "param", severity: "warning", name: "8/9 度抗震竖向地震核查",       desc: "GB 51022 §4.4.2：8/9 度设防区必须考虑竖向地震作用", defaultEnabled: true },
    { code: "PF-CODE-04", category: "code",     stage: "param", severity: "info",    name: "面外侧向支撑间距核查",         desc: "核查上翼缘檩条间距 l1Top 与下翼缘隅撑间距 l1Bot 配置（影响面外稳定）", defaultEnabled: true },
    { code: "PF-CODE-05", category: "code",     stage: "param", severity: "warning", name: "误开刚性楼板假定核查",         desc: "轻型门式刚架无现浇楼板，不应勾选刚性楼板假定", defaultEnabled: true },
    // 6. 门刚超常规预警
    { code: "PF-ABN-01",  category: "abnormal", stage: "model", severity: "warning", name: "屋面等效恒/活/雪荷载异常",     desc: "轻钢屋面常见附加恒载 0.15~1.5、活/雪载 0.3~1.5 kN/m²", defaultEnabled: true },
    { code: "PF-ABN-02",  category: "abnormal", stage: "model", severity: "warning", name: "刚架钢柱高厚比超常规",         desc: "H 型钢柱 H/hMax > 20（偏柔关注侧移）或 < 5（偏粗关注经济性）", defaultEnabled: true },
    { code: "PF-ABN-03",  category: "abnormal", stage: "model", severity: "warning", name: "屋面斜梁跨高比超常规",         desc: "跨度/斜梁大端高 L/hMax > 45（偏柔关注挠度）或 < 12（偏深关注用钢量）", defaultEnabled: true },
    { code: "PF-ABN-04",  category: "abnormal", stage: "model", severity: "warning", name: "较大悬挑雨篷/檐口预警",        desc: "门刚悬挑构件长度 > 2.5m，关注抗风上拔与节点刚度", defaultEnabled: true },
    { code: "PF-ABN-05",  category: "abnormal", stage: "model", severity: "info",    name: "大跨度全铰接柱脚提示",         desc: "最大跨度 ≥ 24m 且柱脚全部铰接，关注柱顶侧移 Δ/H ≤ H/60", defaultEnabled: true },
    { code: "PF-ABN-06",  category: "abnormal", stage: "model", severity: "warning", name: "多跨/双坡显著不对称预警",      desc: "相邻跨度比 > 2.0 或同跨两坡高度差显著，提请核查风雪分配与稳定计算", defaultEnabled: true }
  ];

  var PORTAL_RULE_STAGE_MAP = {};
  PORTAL_RULE_CATALOG.forEach(function (r) { PORTAL_RULE_STAGE_MAP[r.code] = r.stage || "model"; });

  /* ==================== 自定义规则 & LLM 双路径扩展接口 ==================== */
  var customRulesRegistry = [];
  var llmRuleTranslator = null; // 方案一：async (naturalLanguage, schema, contextMeta) => RuleDef | RuleDef[]
  var llmModelReviewer = null;  // 方案二：async (naturalLanguage, digest, contextMeta) => { summary, findings?, rawText? }

  var FORBIDDEN_SCRIPT_TOKENS = [
    /\bwindow\b/, /\bdocument\b/, /\bglobalThis\b/, /\bself\b/,
    /\bfetch\b/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bEventSource\b/,
    /\blocalStorage\b/, /\bsessionStorage\b/, /\bindexedDB\b/, /\bcookie\b/,
    /\beval\b/, /\bFunction\b/, /\bimportScripts\b/, /\bimport\s*\(/,
    /\brequire\b/, /\bprocess\b/, /\bchild_process\b/, /\bmodule\b/,
    /\b__proto__\b/, /\bconstructor\b/, /\bprototype\b/, /\bProxy\b/, /\bReflect\b/
  ];

  function deepFreezeSafe(obj, depth) {
    if (!obj || typeof obj !== "object" || depth > 5) { return obj; }
    try { Object.freeze(obj); } catch (e) {}
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      deepFreezeSafe(obj[keys[i]], (depth || 0) + 1);
    }
    return obj;
  }

  function validateRuleScript(script) {
    var src = String(script || "").trim();
    if (!src) { return { ok: false, error: "脚本内容为空" }; }
    if (src.length > 8000) { return { ok: false, error: "脚本长度超过 8000 字符安全上限" }; }
    for (var i = 0; i < FORBIDDEN_SCRIPT_TOKENS.length; i++) {
      if (FORBIDDEN_SCRIPT_TOKENS[i].test(src)) {
        return { ok: false, error: "脚本包含沙箱禁止访问的标识符：" + FORBIDDEN_SCRIPT_TOKENS[i].source };
      }
    }
    try {
      compileSandboxedEvaluator(src);
    } catch (eSyn) {
      return { ok: false, error: "脚本语法错误：" + (eSyn && eSyn.message ? eSyn.message : String(eSyn)) };
    }
    return { ok: true, script: src };
  }

  function compileSandboxedEvaluator(script) {
    // 严格模式 + 遮蔽宿主全局对象（eval/Function/constructor 已在 validateRuleScript 静态阻断），仅注入只读冻结数据快照 data 与纯工具 util
    var body = '"use strict";\n' +
      'var window, document, globalThis, self, fetch, XMLHttpRequest, WebSocket, localStorage, sessionStorage, Function, require, process, alert, setTimeout, setInterval;\n' +
      String(script || "");
    var fn = new Function("data", "util", body);
    return function runSandboxed(snapshot) {
      var ro = deepFreezeSafe(JSON.parse(JSON.stringify(snapshot || {})), 0);
      var util = Object.freeze({
        uniq: uniq, round2: round2, round3: round3, num: num,
        Math: Math
      });
      return fn.call(null, ro, util);
    };
  }

  var CUSTOM_RULE_SCHEMA = {
    version: "1.1",
    description: "FrameLab 双路径 LLM 检查规则 Schema：优先输出声明式 JSON spec（零代码注入）；复杂多构件拓扑/复合公式可输出受限只读沙箱 script（禁止 DOM/网络/全局对象，接收只读 data 与 util，返回 Issue 或 Issue[]）",
    modes: {
      declarativeSpec: "推荐用于 80% 阈值/比例/荷载范围类条目，声明 spec: { target, metric, op, value, where? }",
      sandboxScript: "用于 20% 复杂跨构件拓扑或规范复合公式，声明 script: JS函数体（接收冻结只读 data={beams,cols,braces,members,slabs,walls,areas,nodes,stories,model,modelStats,loadStats,overallCfg} 与 util，返回 { title, summary, lines?, memberIds?, nodeIds?, areaIds?, yjkTargets? } 或其数组）"
    },
    targets: [
      { id: "beam",   label: "梁构件",   metrics: ["length", "spanToDepth", "depthToWidth", "secMinMm", "secMaxMm", "concGrade", "memUdlMax", "memUdlMin", "eccMaxMm", "isCantilever"] },
      { id: "col",    label: "柱构件",   metrics: ["length", "slenderness", "secMinMm", "secMaxMm", "secAspect", "concGrade", "eccMaxMm"] },
      { id: "brace",  label: "斜撑构件", metrics: ["length", "slenderness", "secMinMm", "secMaxMm", "concGrade"] },
      { id: "member", label: "全部杆件", metrics: ["length", "spanToDepth", "depthToWidth", "slenderness", "secMinMm", "secMaxMm", "concGrade", "memUdlMax", "eccMaxMm"] },
      { id: "slab",   label: "YJK楼板",  metrics: ["thicknessMm", "shortSpan", "longSpan", "spanToThickness", "qDead", "qLive", "area"] },
      { id: "wall",   label: "剪力墙",   metrics: ["thicknessMm", "height", "heightToThickness", "area", "aspect"] },
      { id: "area",   label: "全部面单元", metrics: ["thicknessMm", "area", "aspect"] },
      { id: "node",   label: "节点",     metrics: ["z", "forceMax", "momentMax", "hasSupport"] },
      { id: "story",  label: "楼层",     metrics: ["height", "areaM2", "deadTotal", "liveTotal", "unitDead", "unitLive", "unitTotal", "windFx", "windFy", "isBasement"] },
      { id: "model",  label: "全模型",   metrics: ["nodeCount", "memberCount", "areaCount", "storyCount", "deadTotal", "liveTotal"] }
    ],
    operators: ["<", "<=", ">", ">=", "==", "!=", "between", "outside"],
    severities: ["error", "warning", "info"],
    examples: [
      {
        naturalLanguage: "当混凝土梁跨高比大于16时发出超常规预警",
        rule: {
          code: "AI-01",
          name: "混凝土梁跨高比 > 16 预警",
          category: "custom",
          severity: "warning",
          description: "自定义规则：梁跨高比超过 16 提请核查挠度",
          spec: { target: "beam", metric: "spanToDepth", op: ">", value: 16, where: { isConcrete: true } }
        }
      },
      {
        naturalLanguage: "检查长跨悬挑梁且线载大于25kN/m的复合工况（沙箱JS示例）",
        rule: {
          code: "AI-JS-01",
          name: "重荷载大悬挑梁复合预警",
          category: "custom",
          severity: "warning",
          description: "只读沙箱 JS 规则：悬挑梁挑长 > 2m 且线载 > 25 kN/m",
          script: "var hits = data.beams.filter(function(b){ return b.isCantilever && b.length > 2.0 && b.memUdlMax > 25; }); if (!hits.length) return null; return { title: '重荷载大悬挑梁 (' + hits.length + ' 根)', summary: '悬挑 > 2m 且线载 > 25 kN/m，提请重点复核抗裂与锚固。', memberIds: hits.map(function(x){ return x.id; }) };"
        }
      }
    ]
  };

  function validateCustomRule(raw) {
    if (!raw || typeof raw !== "object") { return { ok: false, error: "规则必须为 JSON 对象" }; }
    var name = String(raw.name || raw.title || "").trim();
    if (!name) { return { ok: false, error: "缺少规则名称 name" }; }
    var hasEval = typeof raw.evaluate === "function";
    var hasScript = typeof raw.script === "string" && raw.script.trim().length > 0;
    var sp = raw.spec;
    var compiledFn = null;
    if (hasScript) {
      var sv = validateRuleScript(raw.script);
      if (!sv.ok) { return { ok: false, error: sv.error }; }
      compiledFn = compileSandboxedEvaluator(sv.script);
    } else if (!hasEval) {
      if (!sp || typeof sp !== "object") { return { ok: false, error: "缺少声明式条件 spec、只读沙箱 script 或 evaluate 函数" }; }
      var validTgt = CUSTOM_RULE_SCHEMA.targets.some(function (t) { return t.id === sp.target; });
      if (!validTgt) { return { ok: false, error: "不支持的目标类型 target: " + sp.target }; }
      if (!sp.metric) { return { ok: false, error: "缺少检测指标 spec.metric" }; }
      if (CUSTOM_RULE_SCHEMA.operators.indexOf(sp.op) < 0) { return { ok: false, error: "不支持的运算符 spec.op: " + sp.op }; }
      if (sp.value === undefined || sp.value === null) { return { ok: false, error: "缺少阈值 spec.value" }; }
    }
    var sev = (raw.severity === "error" || raw.severity === "info") ? raw.severity : "warning";
    var cat = CATEGORY_META[raw.category] ? raw.category : "custom";
    var code = String(raw.code || ("USR-" + String(customRulesRegistry.length + 1).padStart(2, "0"))).trim();
    return {
      ok: true,
      rule: {
        id: String(raw.id || code),
        code: code,
        name: name,
        category: cat,
        severity: sev,
        enabled: raw.enabled !== false,
        source: raw.source || "custom",
        naturalLanguage: raw.naturalLanguage ? String(raw.naturalLanguage) : "",
        desc: String(raw.desc || raw.description || name),
        spec: sp ? JSON.parse(JSON.stringify(sp)) : null,
        script: hasScript ? String(raw.script).trim() : null,
        _compiledScript: compiledFn,
        evaluate: hasEval ? raw.evaluate : null
      }
    };
  }

  function registerCustomRule(raw) {
    var v = validateCustomRule(raw);
    if (!v.ok) { return v; }
    var idx = customRulesRegistry.findIndex(function (r) { return r.code === v.rule.code || r.id === v.rule.id; });
    if (idx >= 0) { customRulesRegistry[idx] = v.rule; }
    else { customRulesRegistry.push(v.rule); }
    return { ok: true, rule: v.rule };
  }

  function unregisterCustomRule(codeOrId) {
    var before = customRulesRegistry.length;
    customRulesRegistry = customRulesRegistry.filter(function (r) { return r.code !== codeOrId && r.id !== codeOrId; });
    return before - customRulesRegistry.length;
  }

  function getCustomRules() {
    return customRulesRegistry.map(function (r) {
      var o = Object.assign({}, r, { spec: r.spec ? JSON.parse(JSON.stringify(r.spec)) : null });
      delete o._compiledScript;
      return o;
    });
  }

  function setCustomRules(list) {
    customRulesRegistry = [];
    var added = 0;
    (Array.isArray(list) ? list : []).forEach(function (item) {
      if (registerCustomRule(item).ok) { added++; }
    });
    return added;
  }

  function registerLLMRuleTranslator(fn) {
    if (fn !== null && typeof fn !== "function") {
      throw new Error("LLM 规则转换器必须为函数 (prompt, schema, meta) => Promise<RuleDef|RuleDef[]>");
    }
    llmRuleTranslator = fn;
    return !!llmRuleTranslator;
  }

  function hasLLMRuleTranslator() {
    return typeof llmRuleTranslator === "function";
  }

  function getLLMRuleSchema() {
    return JSON.parse(JSON.stringify(CUSTOM_RULE_SCHEMA));
  }

  function parseNaturalLanguageRule(naturalText, opts) {
    opts = opts || {};
    var prompt = String(naturalText || "").trim();
    if (!prompt) {
      return Promise.resolve({ ok: false, error: "请输入自然语言规则描述" });
    }
    if (typeof llmRuleTranslator !== "function") {
      return Promise.resolve({
        ok: false,
        notConnected: true,
        mode: "interface_ready",
        prompt: prompt,
        message: "尚未接入 LLM 后端服务。规则接口已就绪：外部可通过 FrameModelCheck.registerLLMRuleTranslator(asyncFn) 接入任意大模型，自动将自然语言转译为标准声明式 JSON 规则并即时生效；当前也可通过 JSON 导入直接添加规则。",
        schema: getLLMRuleSchema(),
        exampleRule: CUSTOM_RULE_SCHEMA.examples[0].rule
      });
    }
    return Promise.resolve()
      .then(function () { return llmRuleTranslator(prompt, getLLMRuleSchema(), opts.contextMeta || {}); })
      .then(function (rawOut) {
        var arr = Array.isArray(rawOut) ? rawOut : (rawOut ? [rawOut] : []);
        var registered = [], errors = [];
        arr.forEach(function (item) {
          var tagged = Object.assign({}, item, { source: "llm", naturalLanguage: item.naturalLanguage || prompt });
          var res = registerCustomRule(tagged);
          if (res.ok) { registered.push(res.rule); }
          else { errors.push(res.error); }
        });
        if (!registered.length) {
          return { ok: false, mode: "llm", error: errors.join("；") || "LLM 未返回有效规则" };
        }
        return { ok: true, mode: "llm", rules: registered, errors: errors };
      })
      .catch(function (err) {
        return { ok: false, mode: "llm", error: String(err && err.message ? err.message : err) };
      });
  }

  function registerLLMModelReviewer(fn) {
    if (fn !== null && typeof fn !== "function") {
      throw new Error("LLM 宏观审图器必须为函数 (prompt, digest, meta) => Promise<{ summary, findings?, rawText? }>");
    }
    llmModelReviewer = fn;
    return !!llmModelReviewer;
  }

  function hasLLMModelReviewer() {
    return typeof llmModelReviewer === "function";
  }

  function buildModelDigestForLLM(ctx, existingReport) {
    var rpt = existingReport || checkAll(ctx || {});
    var ms = rpt.modelStats || {};
    var ls = rpt.loadStats || {};
    var cfg = (ctx && ctx.overallCfg) || {};
    var D = (ctx && ctx.D) || {};
    if (rpt.isPortal) {
      var pm = rpt.portalMeta || {};
      var pls = ls.portalLoadSummary || {};
      var pDigest = {
        schemaVersion: "1.0",
        checkSystem: "portal",
        isPortal: true,
        scale: {
          dim: ms.is3D ? "3D" : "2D",
          modelMode: "portal",
          nodes: (ms.counts && ms.counts.nodes) || 0,
          members: (ms.counts && ms.counts.members) || 0,
          spans: pm.spans || [],
          totalSpan: pm.totalSpan || 0,
          eaveH: pm.eaveH || 0,
          ridgeH: pm.ridgeH || 0,
          slopeDeg: pm.slopeDeg || 0,
          roofType: pm.roofType || "double"
        },
        portalMeta: {
          outerCols: pm.outerColCount || 0,
          innerCols: pm.innerColCount || 0,
          rockerCols: pm.rockerCount || 0,
          rafters: pm.rafterCount || 0,
          ties: pm.tieCount || 0,
          braces: pm.braceCount || 0,
          fixedBases: pm.fixedBaseCount || 0,
          pinnedBases: pm.pinnedBaseCount || 0,
          taperedMembers: pm.taperedCount || 0,
          isUnevenEave: !!pm.isUnevenEave,
          hasValley: !!pm.hasValley,
          steelKg: pm.steelKg || 0,
          steelPerM2: pm.steelPerM2 || 0
        },
        sections: (ms.sections || []).slice(0, 16).map(function (s) {
          return { label: s.label, count: s.count, totalLen: s.totalLen };
        }),
        materials: (ms.materials || []).map(function (m) { return { label: m.label, count: m.count }; }),
        cases: (pls.cases || []).map(function (c) {
          return { caseId: c.caseId, items: c.items, fx: c.fx, fy: c.fy, fz: c.fz };
        }),
        roofEquiv: {
          refSpacing: pls.refSpacing || null,
          refArea: pls.refArea || null,
          D: pls.roofEquivD || 0,
          L: pls.roofEquivL || 0,
          S1: pls.roofEquivS1 || 0
        },
        equilibrium: ls.balance || null,
        overallParams: {
          structSys: cfg.structSys || "portal_frame",
          codeSteel: cfg.codeSteel || "GB51022-2015",
          inPlaneMethod: cfg.inPlaneMethod || "gb51022_a08",
          seismicIntensity: cfg.seismicIntensity,
          vertSeismic: !!cfg.vertSeismic,
          windW0: cfg.windW0,
          windRoughness: cfg.windRoughness
        },
        autoCheck: {
          score: rpt.score,
          counts: rpt.counts,
          topIssues: (rpt.issues || []).slice(0, 20).map(function (it) {
            return { code: it.code, category: it.category, severity: it.severity, title: it.title };
          })
        }
      };
      pDigest.approxTokens = Math.ceil(JSON.stringify(pDigest).length / 3.2);
      return pDigest;
    }
    var digest = {
      schemaVersion: "1.0",
      scale: {
        dim: ms.is3D ? "3D" : "2D",
        modelMode: D.modelMode || "free",
        nodes: (ms.counts && ms.counts.nodes) || 0,
        members: (ms.counts && ms.counts.members) || 0,
        areas: (ms.counts && ms.counts.areas) || 0,
        stories: (ls.stories || []).length
      },
      sections: (ms.sections || []).slice(0, 16).map(function (s) {
        return { label: s.label, count: s.count, totalLen: s.totalLen, totalArea: s.totalArea };
      }),
      materials: (ms.materials || []).map(function (m) { return { label: m.label, count: m.count }; }),
      connections: {
        supportCount: (ms.connections && ms.connections.supportCount) || 0,
        supportElevations: ((ms.connections && ms.connections.supportGroups) || []).map(function (g) {
          return { z: g.z, count: g.count };
        }),
        hingedMembers: ((ms.connections && ms.connections.hingedMemberIds) || []).length,
        eccentricMembers: ((ms.connections && ms.connections.eccMemberIds) || []).length,
        cantileverNodes: ((ms.connections && ms.connections.cantileverNodeIds) || []).length
      },
      stories: (ls.stories || []).map(function (st) {
        return {
          name: st.name, z: st.z, areaM2: st.areaM2,
          deadKN: st.deadTotal, liveKN: st.liveTotal,
          unitTotalKNm2: st.unitTotal, geKN: st.geTotal,
          windFxKN: st.windFx, windFyKN: st.windFy
        };
      }),
      slabTransfer: (ls.slabTransferCheck && ls.slabTransferCheck.hasSlabs) ? {
        totalSlabDead: ls.slabTransferCheck.totalSlabDead,
        totalBeamDead: ls.slabTransferCheck.totalBeamDead,
        totalSlabLive: ls.slabTransferCheck.totalSlabLive,
        totalBeamLive: ls.slabTransferCheck.totalBeamLive,
        lossPct: ls.slabTransferCheck.lossPct,
        missingSlabs: ls.slabTransferCheck.missingSlabs.length
      } : null,
      equilibrium: ls.balance || null,
      overallParams: {
        seismicIntensity: cfg.seismicIntensity,
        tg: cfg.tg,
        spectrumMethod: cfg.spectrumMethod,
        windW0: cfg.windW0,
        windRoughness: cfg.windRoughness,
        basementStories: cfg.basementStories
      },
      autoCheck: {
        score: rpt.score,
        counts: rpt.counts,
        topIssues: (rpt.issues || []).slice(0, 20).map(function (it) {
          return { code: it.code, category: it.category, severity: it.severity, title: it.title };
        })
      }
    };
    var jsonLen = JSON.stringify(digest).length;
    digest.approxTokens = Math.ceil(jsonLen / 3.2);
    return digest;
  }

  function runLLMModelReview(naturalPrompt, ctx, opts) {
    opts = opts || {};
    var prompt = String(naturalPrompt || "").trim() || "请结合结构工程规范与经验，对本模型整体合理性、传力路径、荷载分布与薄弱部位给出宏观审图意见。";
    var digest = buildModelDigestForLLM(ctx, opts.report);
    if (typeof llmModelReviewer !== "function") {
      return Promise.resolve({
        ok: false,
        notConnected: true,
        mode: "interface_ready",
        prompt: prompt,
        digest: digest,
        message: "尚未接入 LLM 宏观审图后端。方案二接口已就绪：外部可通过 FrameLab.registerLLMModelReviewer(asyncFn) 接入任意大模型，系统会自动喂入压缩工程摘要（约 " + digest.approxTokens + " tokens，而非全量原始节点）并返回 AI 总工评审意见。"
      });
    }
    return Promise.resolve()
      .then(function () { return llmModelReviewer(prompt, digest, opts.contextMeta || {}); })
      .then(function (rawOut) {
        if (!rawOut) { return { ok: false, mode: "llm-review", error: "LLM 宏观审图未返回结果", digest: digest }; }
        var summary = typeof rawOut === "string" ? rawOut : String(rawOut.summary || rawOut.rawText || "");
        var findings = Array.isArray(rawOut.findings) ? rawOut.findings.map(function (f, idx) {
          return {
            code: String(f.code || ("REV-" + String(idx + 1).padStart(2, "0"))),
            category: "custom",
            severity: (f.severity === "error" || f.severity === "info") ? f.severity : "warning",
            title: String(f.title || "AI 宏观审图意见 #" + (idx + 1)),
            summary: String(f.summary || f.detail || ""),
            lines: Array.isArray(f.lines) ? f.lines : [],
            nodeIds: Array.isArray(f.nodeIds) ? f.nodeIds : [],
            memberIds: Array.isArray(f.memberIds) ? f.memberIds : [],
            areaIds: Array.isArray(f.areaIds) ? f.areaIds : []
          };
        }) : [];
        return {
          ok: true,
          mode: "llm-review",
          summary: summary,
          findings: findings,
          rawText: typeof rawOut === "string" ? rawOut : (rawOut.rawText || summary),
          digest: digest
        };
      })
      .catch(function (err) {
        return { ok: false, mode: "llm-review", error: String(err && err.message ? err.message : err), digest: digest };
      });
  }

  function listAllRules(ruleConfig, opts) {
    opts = opts || {};
    var isPortal = !!(opts.isPortal || opts.system === "portal");
    var catalog = isPortal ? PORTAL_RULE_CATALOG : RULE_CATALOG;
    var disabledMap = (ruleConfig && ruleConfig.disabled) || {};
    var extraCustom = (ruleConfig && Array.isArray(ruleConfig.customRules)) ? ruleConfig.customRules : [];
    var combinedCustom = customRulesRegistry.slice();
    extraCustom.forEach(function (cr) {
      if (cr && !combinedCustom.some(function (x) { return x.code === cr.code; })) {
        var v = validateCustomRule(cr);
        if (v.ok) { combinedCustom.push(v.rule); }
      }
    });
    var list = catalog.map(function (r) {
      var enabled = disabledMap[r.code] === true ? false : (disabledMap[r.code] === false ? true : (r.defaultEnabled !== false));
      return {
        code: r.code, category: r.category, stage: r.stage || "model", severity: r.severity,
        name: r.name, desc: r.desc, source: isPortal ? "portal" : "builtin", enabled: enabled
      };
    });
    combinedCustom.forEach(function (r) {
      var enabled = disabledMap[r.code] === true ? false : (r.enabled !== false);
      list.push({
        code: r.code, category: r.category, severity: r.severity,
        name: r.name, desc: r.desc, source: r.source || "custom",
        naturalLanguage: r.naturalLanguage || "", spec: r.spec || null,
        script: r.script || null,
        enabled: enabled
      });
    });
    return list;
  }

  function evalOp(actual, op, val) {
    if (actual == null || !isFinite(Number(actual))) { return false; }
    var a = Number(actual);
    if (op === "<") { return a < Number(val); }
    if (op === "<=") { return a <= Number(val); }
    if (op === ">") { return a > Number(val); }
    if (op === ">=") { return a >= Number(val); }
    if (op === "==") { return Math.abs(a - Number(val)) <= 1e-6; }
    if (op === "!=") { return Math.abs(a - Number(val)) > 1e-6; }
    if (op === "between" && Array.isArray(val) && val.length >= 2) { return a >= Number(val[0]) && a <= Number(val[1]); }
    if (op === "outside" && Array.isArray(val) && val.length >= 2) { return a < Number(val[0]) || a > Number(val[1]); }
    return false;
  }

  function matchWhere(rec, where) {
    if (!where || typeof where !== "object") { return true; }
    var keys = Object.keys(where);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i], want = where[k];
      if (rec[k] !== want) { return false; }
    }
    return true;
  }

  var CASE_IDS = ["D", "L", "Wx", "Wy", "Ex", "Ey"];
  var PORTAL_EXTRA_CASES = ["WxL", "WxR", "S1", "S2", "S3", "S4", "CDL", "CDR", "CTL", "CTR"];
  var PORTAL_CASE_IDS = ["D", "L", "WxL", "WxR", "S1", "S2", "S3", "S4", "CDL", "CDR", "CTL", "CTR", "Wx", "Wy", "Ex", "Ey"];
  var SNOW_CASE_IDS = ["S1", "S2", "S3", "S4"];
  var PORTAL_CASE_LABELS = {
    D: "恒载 D", L: "屋面活载 L",
    WxL: "左风 WxL", WxR: "右风 WxR",
    Wx: "X向风 Wx", Wy: "Y向风 Wy",
    S1: "均匀雪 S1", S2: "左不均雪 S2", S3: "右不均雪 S3", S4: "谷线雪 S4",
    CDL: "吊车左满 CDL", CDR: "吊车右满 CDR", CTL: "吊车左刹 CTL", CTR: "吊车右刹 CTR",
    Ex: "X向地震 Ex", Ey: "Y向地震 Ey"
  };

  function isSteelLabel(lbl) {
    var s = String(lbl || "").trim().toUpperCase();
    return /^(Q\d|S\d{3}|A\d{2,3}|STEEL|SS\d)/.test(s) || /钢/.test(s);
  }

  function steelYieldMPa(mat) {
    var lbl = String((mat && mat.label) || "").trim().toUpperCase();
    var m = lbl.match(/Q(\d{3})/);
    if (m) { return Math.max(180, Number(m[1])); }
    if (/S(\d{3})/.test(lbl)) { return Math.max(180, Number(RegExp.$1)); }
    if (/A36/.test(lbl)) { return 250; }
    if (/SS400/.test(lbl)) { return 245; }
    return 355;
  }

  function isTaperedSection(sec) {
    if (!sec) { return false; }
    var h0 = num(sec.h, 0), h1 = num(sec.hEnd, 0);
    return h0 > 0 && h1 > 0 && Math.abs(h1 - h0) > 1e-4;
  }

  function hasBucketAnyLoad(b) {
    if (!b || typeof b !== "object") { return false; }
    var nk = Object.keys(b.nodeLoads || {});
    for (var i = 0; i < nk.length; i++) {
      var nl = b.nodeLoads[nk[i]];
      if (nl && (Math.abs(num(nl.fx)) + Math.abs(num(nl.fy)) + Math.abs(num(nl.fz)) + Math.abs(num(nl.mx)) + Math.abs(num(nl.my)) + Math.abs(num(nl.mz)) > 1e-12)) {
        return true;
      }
    }
    var mk = Object.keys(b.memLoads || {});
    for (var j = 0; j < mk.length; j++) {
      var arr = b.memLoads[mk[j]];
      if (Array.isArray(arr) && arr.length) {
        for (var k = 0; k < arr.length; k++) {
          var ld = arr[k];
          if (!ld) { continue; }
          if (ld.type === "udl" && Math.abs(num(ld.q)) > 1e-12) { return true; }
          if (ld.type === "point" && Math.abs(num(ld.P)) > 1e-12) { return true; }
          if (ld.type === "trap" && (Math.abs(num(ld.q1)) + Math.abs(num(ld.q2)) > 1e-12)) { return true; }
        }
      }
    }
    var ak = Object.keys(b.areaLoads || {});
    for (var a = 0; a < ak.length; a++) {
      var al = b.areaLoads[ak[a]];
      if (al && (Math.abs(num(al.qx)) + Math.abs(num(al.qy)) + Math.abs(num(al.qz)) > 1e-12)) { return true; }
    }
    return false;
  }

  function detectPortalMode(ctx) {
    ctx = ctx || {};
    if (ctx.isPortal === true) { return true; }
    if (ctx.isPortal === false) { return false; }
    var D = ctx.D || {};
    if (D.modelMode === "yjk" && ctx.yjkProject) { return false; }
    var cfg = ctx.overallCfg || {};
    var model = ctx.model || {};
    var members = model.members || [];
    var areas = model.areas || [];
    var memMat = ctx.memMat || {};

    if (cfg.structSys === "portal_frame" || cfg.presetMode === "portal" || D.tplType === "portal" || D.structMode === "portal") {
      return true;
    }
    if (cfg.codeSteel === "GB51022-2015" &&
        members.length > 0 &&
        !areas.some(function (a) { return a && (a.etype === "wall" || a.etype === "slab"); }) &&
        members.every(function (m) { var mt = memMat[m.id]; return !mt || isSteelLabel(mt.label); })) {
      return true;
    }
    var store = ctx.loadCaseStore || {};
    var hasPortalCases = PORTAL_EXTRA_CASES.some(function (cid) { return hasBucketAnyLoad(store[cid]); });
    if (hasPortalCases && members.length > 0 &&
        !areas.some(function (a) { return a && a.etype === "wall"; }) &&
        members.every(function (m) { var mt = memMat[m.id]; return !mt || isSteelLabel(mt.label); })) {
      return true;
    }
    return false;
  }

  /* ---- 门式刚架构件角色与几何拓扑识别（不依赖多高层楼层聚类） ---- */
  function classifyPortalModel(ctx) {
    var model = (ctx && ctx.model) || { nodes: [], members: [], areas: [] };
    var nodes = model.nodes || [], members = model.members || [];
    var memMat = (ctx && ctx.memMat) || {}, memSec = (ctx && ctx.memSec) || {};
    var memReleases = (ctx && ctx.memReleases) || {};
    var is3D = inferIs3D(ctx || {});
    var nMap = {}, nCoord = {};
    nodes.forEach(function (n) { nMap[n.id] = n; nCoord[n.id] = nodeCoord(n); });

    var xs = nodes.map(function (n) { return nCoord[n.id][0]; });
    var ys = nodes.map(function (n) { return nCoord[n.id][1]; });
    var zs = nodes.map(function (n) { return nCoord[n.id][2]; });
    var minX = xs.length ? Math.min.apply(null, xs) : 0;
    var maxX = xs.length ? Math.max.apply(null, xs) : 0;
    var minY = ys.length ? Math.min.apply(null, ys) : 0;
    var maxY = ys.length ? Math.max.apply(null, ys) : 0;
    var minZ = zs.length ? Math.min.apply(null, zs) : 0;
    var maxZ = zs.length ? Math.max.apply(null, zs) : 0;

    // 识别柱脚支座节点
    var baseNodeSet = {}, fixedBaseIds = [], pinnedBaseIds = [];
    nodes.forEach(function (n) {
      var b = normBC(n.bc);
      var isSup = b.uz || (Math.abs(nCoord[n.id][2] - minZ) <= 0.15 && hasAnyBC(n.bc, is3D));
      if (isSup) {
        baseNodeSet[n.id] = true;
        if (b.ry) { fixedBaseIds.push(n.id); } else { pinnedBaseIds.push(n.id); }
      }
    });

    // 识别构件角色（边柱 / 中柱 / 摇摆柱 / 屋面斜梁 / 系杆 / 柱间支撑）
    var roleByMem = {};
    var outerCols = [], innerCols = [], rockerCols = [], rafters = [], ties = [], braces = [];
    var eaveNodeSet = {}, ridgeNodeSet = {}, colXs = [], frameYs = [];
    var taperedIds = [];
    var totalSteelKg = 0;

    members.forEach(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB) { return; }
      var dx = pB[0] - pA[0], dy = pB[1] - pA[1], dz = pB[2] - pA[2];
      var L = Math.hypot(dx, dy, dz);
      if (L < 1e-6) { return; }
      var dxy = Math.hypot(dx, dy);
      var rel = memReleases[m.id] || {};
      var relA = !!(rel.startM || m.releaseA || (m.releases && m.releases.start));
      var relB = !!(rel.endM || m.releaseB || (m.releases && m.releases.end));
      var sec = memSec[m.id] || null;
      var mat = memMat[m.id] || null;
      if (isTaperedSection(sec)) { taperedIds.push(m.id); }
      totalSteelKg += sectionArea(sec) * L * materialUnitWeight(mat) * 100;
      var isAlongY = is3D && Math.abs(dy) > Math.max(Math.abs(dx), Math.abs(dz), 1e-6) * 2.0;
      var isVert = (Math.abs(dz) > Math.max(dxy, 1e-6) * 2.0);
      var isDiagY = is3D && Math.abs(dy) > 0.3 && Math.abs(dz) > 0.3 && Math.abs(dx) < Math.max(Math.abs(dy), Math.abs(dz)) * 0.35;

      var role;
      if (m.portalRole && PORTAL_ROLE_META[m.portalRole]) {
        role = m.portalRole;
      } else if (isDiagY) {
        role = "brace";
      } else if (isAlongY && relA && relB) {
        role = "tie";
      } else if (isAlongY && (sec && sec.type === "pipe")) {
        role = "tie";
      } else if (m.type === "brace" && !isVert) {
        role = "brace";
      } else if (isVert || (m.type === "col" && Math.abs(dz) > Math.max(dxy, 1e-6) * 1.2)) {
        var xMid = 0.5 * (pA[0] + pB[0]);
        var isOuter = (Math.abs(xMid - minX) <= 0.25) || (Math.abs(xMid - maxX) <= 0.25);
        var botIsA = pA[2] <= pB[2];
        var botNid = botIsA ? m.a : m.b;
        var botBC = nMap[botNid] ? normBC(nMap[botNid].bc) : {};
        var botRel = botIsA ? relA : relB;
        var topRel = botIsA ? relB : relA;
        var isRocker = (relA && relB) ||
          (!isOuter && baseNodeSet[botNid] && !botBC.ry && topRel) ||
          (baseNodeSet[botNid] && !botBC.ry && botRel && topRel);
        if (isRocker) { role = "colRocker"; }
        else if (isOuter) { role = "colOuter"; }
        else { role = "colInner"; }
        colXs.push(xMid);
        frameYs.push(0.5 * (pA[1] + pB[1]));
        var topNid = botIsA ? m.b : m.a;
        if (!isRocker) { eaveNodeSet[topNid] = true; }
      } else {
        role = "rafter";
        frameYs.push(0.5 * (pA[1] + pB[1]));
      }

      roleByMem[m.id] = role;
      var rec = { id: m.id, m: m, pA: pA, pB: pB, L: L, dx: dx, dy: dy, dz: dz, relA: relA, relB: relB, sec: sec, mat: mat, role: role };
      if (role === "colOuter") { outerCols.push(rec); }
      else if (role === "colInner") { innerCols.push(rec); }
      else if (role === "colRocker") { rockerCols.push(rec); }
      else if (role === "rafter") { rafters.push(rec); }
      else if (role === "tie") { ties.push(rec); }
      else if (role === "brace") { braces.push(rec); }
    });

    // 聚合同列 X 轴线计算跨度序列
    colXs.sort(function (a, b) { return a - b; });
    var uniqColXs = [];
    colXs.forEach(function (xv) {
      if (!uniqColXs.length || Math.abs(xv - uniqColXs[uniqColXs.length - 1]) > 0.35) { uniqColXs.push(xv); }
    });
    var spans = [];
    for (var si = 1; si < uniqColXs.length; si++) { spans.push(round2(uniqColXs[si] - uniqColXs[si - 1])); }
    if (!spans.length && (maxX - minX) > 0.5) { spans.push(round2(maxX - minX)); }
    var totalSpan = round2(spans.reduce(function (a, b) { return a + b; }, 0) || (maxX - minX));
    var maxSpan = spans.length ? Math.max.apply(null, spans) : totalSpan;

    // 聚合 3D 榀 Y 坐标估算开间数与柱距
    frameYs.sort(function (a, b) { return a - b; });
    var uniqFrameYs = [];
    frameYs.forEach(function (yv) {
      if (!uniqFrameYs.length || Math.abs(yv - uniqFrameYs[uniqFrameYs.length - 1]) > 0.5) { uniqFrameYs.push(yv); }
    });
    var baysY = is3D && uniqFrameYs.length >= 2 ? (uniqFrameYs.length - 1) : 1;
    var baySpacing = is3D && baysY >= 1 ? round2((maxY - minY) / baysY) : 6.0;
    var refSpacing = is3D ? Math.max(0.5, maxY - minY) : 6.0;
    var refArea = Math.max(1, totalSpan * refSpacing);

    // 檐高、屋脊与坡度识别（排除阶形柱/牛腿中间截断点，仅取柱链真实柱顶标高）
    var colContinuingNodes = {};
    outerCols.concat(innerCols).forEach(function (c) {
      var botNid = (c.pA[2] <= c.pB[2]) ? c.m.a : c.m.b;
      colContinuingNodes[botNid] = true;
    });
    var eaveNodeIds = Object.keys(eaveNodeSet).map(function (k) { return nMap[k] ? nMap[k].id : Number(k); });
    var eaveZs = eaveNodeIds.map(function (nid) { return nCoord[nid][2] - minZ; });
    var outerColTopZs = outerCols.filter(function (c) {
      var topNid = (c.pA[2] >= c.pB[2]) ? c.m.a : c.m.b;
      return !colContinuingNodes[topNid];
    }).map(function (c) { return Math.max(c.pA[2], c.pB[2]) - minZ; });
    if (!outerColTopZs.length) {
      outerColTopZs = outerCols.map(function (c) { return Math.max(c.pA[2], c.pB[2]) - minZ; });
    }
    var eaveForDiff = outerColTopZs.length ? outerColTopZs : eaveZs;
    var minEaveH = eaveForDiff.length ? Math.min.apply(null, eaveForDiff) : (maxZ - minZ);
    var maxEaveH = eaveForDiff.length ? Math.max.apply(null, eaveForDiff) : (maxZ - minZ);
    var eaveH = round2(outerColTopZs.length ? Math.min.apply(null, outerColTopZs) : (eaveZs.length ? Math.min.apply(null, eaveZs) : (maxZ - minZ)));
    var ridgeH = round2(maxZ - minZ);

    // 屋面坡度与屋面形式（单坡 / 双坡 / 多跨双坡带天沟）
    var slopes = [], upCount = 0, downCount = 0;
    rafters.forEach(function (r) {
      var hLen = Math.abs(r.dx);
      if (hLen > 0.5 && Math.abs(r.dz) > 0.01) {
        var s = Math.abs(r.dz) / hLen;
        slopes.push(s);
        if (r.dx * r.dz > 0) { upCount++; } else { downCount++; }
      }
    });
    var avgSlope = slopes.length ? (slopes.reduce(function (a, b) { return a + b; }, 0) / slopes.length) : 0;
    var slopeDeg = round2(Math.atan(avgSlope) * 180 / Math.PI);
    var roofType = (upCount > 0 && downCount === 0) || (downCount > 0 && upCount === 0) ? "single" : "double";
    if (slopes.length === 0) { roofType = "flat"; }

    // 识别屋脊节点与天沟节点（slopeDir 由上升变下降为屋脊，下降变上升为天沟谷线）
    var nodeRafterDirs = {};
    rafters.forEach(function (r) {
      var leftIsA = r.pA[0] <= r.pB[0];
      var nL = leftIsA ? r.m.a : r.m.b;
      var nR = leftIsA ? r.m.b : r.m.a;
      var dir = (r.pB[0] - r.pA[0] !== 0) ? (((r.pB[2] - r.pA[2]) / (r.pB[0] - r.pA[0])) > 0.005 ? "up" : (((r.pB[2] - r.pA[2]) / (r.pB[0] - r.pA[0])) < -0.005 ? "down" : "flat")) : "flat";
      (nodeRafterDirs[nL] = nodeRafterDirs[nL] || []).push({ side: "right", dir: dir });
      (nodeRafterDirs[nR] = nodeRafterDirs[nR] || []).push({ side: "left", dir: dir });
    });
    var valleyNodeIds = [];
    Object.keys(nodeRafterDirs).forEach(function (nid) {
      var arr = nodeRafterDirs[nid];
      var hasLeftUp = arr.some(function (x) { return x.side === "left" && x.dir === "up"; });
      var hasRightDown = arr.some(function (x) { return x.side === "right" && x.dir === "down"; });
      var hasLeftDown = arr.some(function (x) { return x.side === "left" && x.dir === "down"; });
      var hasRightUp = arr.some(function (x) { return x.side === "right" && x.dir === "up"; });
      if (hasLeftUp && hasRightDown) { ridgeNodeSet[nid] = true; }
      if (hasLeftDown && hasRightUp) { valleyNodeIds.push(Number(nid)); }
    });
    var ridgeNodeIds = Object.keys(ridgeNodeSet).map(Number);
    var hasValley = valleyNodeIds.length > 0;
    var isUnevenEave = (roofType !== "single" && (maxEaveH - minEaveH) > 0.30);

    // 识别阶形柱（同 X、Y 轴线上竖向多段且截面不同）
    var allCols = outerCols.concat(innerCols);
    var hasSteppedCol = false;
    for (var ci = 0; ci < allCols.length; ci++) {
      for (var cj = ci + 1; cj < allCols.length; cj++) {
        var c1 = allCols[ci], c2 = allCols[cj];
        var x1 = 0.5 * (c1.pA[0] + c1.pB[0]), y1 = 0.5 * (c1.pA[1] + c1.pB[1]);
        var x2 = 0.5 * (c2.pA[0] + c2.pB[0]), y2 = 0.5 * (c2.pA[1] + c2.pB[1]);
        var z1Top = Math.max(c1.pA[2], c1.pB[2]), z1Bot = Math.min(c1.pA[2], c1.pB[2]);
        var z2Top = Math.max(c2.pA[2], c2.pB[2]), z2Bot = Math.min(c2.pA[2], c2.pB[2]);
        var sharesNodeC = (c1.m.a === c2.m.a || c1.m.a === c2.m.b || c1.m.b === c2.m.a || c1.m.b === c2.m.b);
        if ((sharesNodeC || Math.hypot(x1 - x2, y1 - y2) < 0.55) && (Math.abs(z1Top - z2Bot) < 0.15 || Math.abs(z2Top - z1Bot) < 0.15)) {
          hasSteppedCol = true;
        }
      }
    }

    return {
      is3D: is3D,
      minX: minX, maxX: maxX, minY: minY, maxY: maxY, minZ: minZ, maxZ: maxZ,
      spans: spans, totalSpan: totalSpan, maxSpan: maxSpan,
      eaveH: eaveH, minEaveH: round2(minEaveH), maxEaveH: round2(maxEaveH), ridgeH: ridgeH,
      avgSlope: round3(avgSlope), slopeDeg: slopeDeg, roofType: roofType,
      isUnevenEave: isUnevenEave, hasValley: hasValley, hasSteppedCol: hasSteppedCol,
      baysY: baysY, baySpacing: baySpacing, refSpacing: round2(refSpacing), refArea: round2(refArea), isRefSpacing: !is3D,
      baseNodeSet: baseNodeSet, fixedBaseIds: fixedBaseIds, pinnedBaseIds: pinnedBaseIds,
      fixedBaseCount: fixedBaseIds.length, pinnedBaseCount: pinnedBaseIds.length,
      eaveNodeIds: eaveNodeIds, ridgeNodeIds: ridgeNodeIds, valleyNodeIds: valleyNodeIds,
      colXs: uniqColXs, frameYs: uniqFrameYs,
      roleByMem: roleByMem,
      outerCols: outerCols, innerCols: innerCols, rockerCols: rockerCols,
      rafters: rafters, ties: ties, braces: braces,
      outerColCount: outerCols.length, innerColCount: innerCols.length, rockerCount: rockerCols.length,
      colCount: outerCols.length + innerCols.length + rockerCols.length,
      rafterCount: rafters.length, tieCount: ties.length, braceCount: braces.length,
      taperedIds: uniq(taperedIds), taperedCount: uniq(taperedIds).length,
      steelKg: round2(totalSteelKg), steelPerM2: round2(totalSteelKg / refArea)
    };
  }

  function num(v, fb) {
    var n = Number(v);
    return isFinite(n) ? n : (fb != null ? fb : 0);
  }
  function round2(v) { return Math.round(num(v, 0) * 100) / 100; }
  function round3(v) { return Math.round(num(v, 0) * 1000) / 1000; }
  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function fnvHash(str) {
    var s = String(str || ""), h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }
  function uniq(arr) {
    var seen = {}, out = [];
    (arr || []).forEach(function (x) {
      var k = String(x);
      if (!seen[k]) { seen[k] = true; out.push(x); }
    });
    return out;
  }

  /* ---- 坐标与几何工具（兼容 2D X-Z 与旧 y 竖向） ---- */
  function nodeCoord(n) {
    if (!n) { return [0, 0, 0]; }
    var hasZ = isFinite(Number(n.z)) && n.z !== null && n.z !== undefined;
    var x = num(n.x, 0);
    var y = hasZ ? num(n.y, 0) : 0;
    var z = hasZ ? num(n.z, 0) : num(n.y, 0);
    return [x, y, z];
  }
  function dist3(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }
  function normBC(bc) {
    bc = bc || {};
    var isNew = (bc.uz != null) || (bc.ry != null);
    if (isNew) {
      return { ux: !!bc.ux, uy: !!bc.uy, uz: !!bc.uz, rx: !!bc.rx, ry: !!bc.ry, rz: !!bc.rz };
    }
    return { ux: !!bc.ux, uy: false, uz: !!bc.uy, rx: false, ry: !!bc.rz, rz: false };
  }
  function hasAnyBC(bc, is3D) {
    var b = normBC(bc);
    if (is3D) { return !!(b.ux || b.uy || b.uz || b.rx || b.ry || b.rz); }
    return !!(b.ux || b.uz || b.ry);
  }

  function sectionArea(sec) {
    if (!sec) { return 0; }
    var hEff = (num(sec.hEnd, 0) > 0 && Math.abs(num(sec.hEnd, 0) - num(sec.h, 0)) > 1e-4) ? 0.5 * (num(sec.h, 0) + num(sec.hEnd, 0)) : num(sec.h, 0);
    var bEff = (num(sec.bEnd, 0) > 0 && Math.abs(num(sec.bEnd, 0) - num(sec.b, 0)) > 1e-4) ? 0.5 * (num(sec.b, 0) + num(sec.bEnd, 0)) : num(sec.b, 0);
    if (sec.type === "rect") { return Math.max(0, bEff * hEff); }
    if (sec.type === "circle") { var d = num(sec.d, 0); return Math.PI * d * d / 4; }
    if (sec.type === "I") {
      var h = hEff, b = bEff, tw = num(sec.tw, 0), tf = num(sec.tf, 0);
      return Math.max(0, 2 * b * tf + Math.max(0, h - 2 * tf) * tw);
    }
    if (sec.type === "box") {
      var hb = hEff, bb = bEff, twb = num(sec.tw || sec.t, 0), tfb = num(sec.tf || sec.t, twb);
      return Math.max(0, bb * hb - Math.max(0, bb - 2 * twb) * Math.max(0, hb - 2 * tfb));
    }
    if (sec.type === "pipe") {
      var dp = num(sec.d, 0), tp = num(sec.t, 0), di = Math.max(0, dp - 2 * tp);
      return Math.max(0, Math.PI * (dp * dp - di * di) / 4);
    }
    return 0;
  }

  function sectionLabel(sec) {
    if (!sec) { return "未指定截面"; }
    var isTap = num(sec.hEnd, 0) > 0 && Math.abs(num(sec.hEnd, 0) - num(sec.h, 0)) > 1e-4;
    if (sec.type === "rect") {
      var hTagR = isTap ? ("(" + Math.round(num(sec.h, 0.5) * 1000) + "~" + Math.round(num(sec.hEnd, 0.5) * 1000) + ")") : Math.round(num(sec.h, 0.5) * 1000);
      return Math.round(num(sec.b, 0.3) * 1000) + "×" + hTagR;
    }
    if (sec.type === "circle") {
      return "D" + Math.round(num(sec.d, 0.4) * 1000);
    }
    if (sec.type === "I") {
      var hTagI = isTap ? ("(" + Math.round(num(sec.h, 0.4) * 1000) + "~" + Math.round(num(sec.hEnd, 0.4) * 1000) + ")") : Math.round(num(sec.h, 0.4) * 1000);
      return "H" + hTagI + "×" + Math.round(num(sec.b, 0.2) * 1000) +
        "×" + Math.round(num(sec.tw, 0.008) * 1000) + "×" + Math.round(num(sec.tf, 0.012) * 1000);
    }
    if (sec.type === "box") {
      var twB = Math.round(num(sec.tw || sec.t, 0.01) * 1000), tfB = Math.round(num(sec.tf || sec.t, num(sec.tw, 0.01)) * 1000);
      var hTagB = isTap ? ("(" + Math.round(num(sec.h, 0.3) * 1000) + "~" + Math.round(num(sec.hEnd, 0.3) * 1000) + ")") : Math.round(num(sec.h, 0.3) * 1000);
      return "□" + hTagB + "×" + Math.round(num(sec.b, 0.3) * 1000) +
        "×" + (twB === tfB ? twB : (twB + "×" + tfB));
    }
    if (sec.type === "pipe") {
      return "Ø" + Math.round(num(sec.d, 0.219) * 1000) + "×" + Math.round(num(sec.t, 0.008) * 1000);
    }
    return String(sec.type || "自定义");
  }

  function sectionMaxDim(sec) {
    if (!sec) { return 0.5; }
    var hMax = Math.max(num(sec.h, 0), num(sec.hEnd, 0));
    var bMax = Math.max(num(sec.b, 0), num(sec.bEnd, 0));
    if (sec.type === "rect" || sec.type === "I" || sec.type === "box") { return Math.max(bMax, hMax); }
    if (sec.type === "circle" || sec.type === "pipe") { return num(sec.d, 0); }
    return 0.5;
  }
  function sectionMinDim(sec) {
    if (!sec) { return 0.3; }
    var hMin = (num(sec.hEnd, 0) > 0) ? Math.min(num(sec.h, 0), num(sec.hEnd, 0)) : num(sec.h, 0);
    var bMin = (num(sec.bEnd, 0) > 0) ? Math.min(num(sec.b, 0), num(sec.bEnd, 0)) : num(sec.b, 0);
    if (sec.type === "rect" || sec.type === "I" || sec.type === "box") { return Math.min(bMin, hMin); }
    if (sec.type === "circle" || sec.type === "pipe") { return num(sec.d, 0); }
    return 0.3;
  }

  function materialUnitWeight(mat) {
    var lbl = String((mat && mat.label) || "C30").toUpperCase();
    if (/^Q\d|STEEL|钢/.test(lbl)) { return 78.5; }
    if (/^AL|铝/.test(lbl)) { return 27.0; }
    return 25.0;
  }

  function concreteGradeNum(mat) {
    var lbl = String((mat && mat.label) || "");
    var m = /^C(\d+)/i.exec(lbl.trim());
    return m ? Number(m[1]) : 0;
  }

  function detectMemberRole(m, pA, pB, memDesignKind) {
    var ov = memDesignKind && memDesignKind[m.id];
    if (ov === "beam" || ov === "col" || ov === "brace") { return ov; }
    if (m.type === "col" || m.type === "column") { return "col"; }
    if (m.type === "brace") { return "brace"; }
    if (m.type === "beam") { return "beam"; }
    var dx = pB[0] - pA[0], dy = pB[1] - pA[1], dz = pB[2] - pA[2];
    var h = Math.hypot(dx, dy), v = Math.abs(dz);
    if (h < 1e-6 && v > 1e-6) { return "col"; }
    var angDeg = Math.atan2(v, h) * 180 / Math.PI;
    if (angDeg >= 65) { return "col"; }
    if (angDeg <= 25) { return "beam"; }
    return "brace";
  }

  function detectAreaRole(a, pts3) {
    if (!a) { return "plane"; }
    if (a.etype !== "shell") { return "plane"; }
    if (!pts3 || pts3.length < 3) { return "wall"; }
    var zMin = Infinity, zMax = -Infinity;
    pts3.forEach(function (p) { if (p[2] < zMin) { zMin = p[2]; } if (p[2] > zMax) { zMax = p[2]; } });
    if (zMax - zMin < 0.05) { return "slab"; }
    return "wall";
  }

  function polygonArea3D(pts) {
    if (!pts || pts.length < 3) { return 0; }
    var o = pts[0], area = 0;
    for (var i = 1; i < pts.length - 1; i++) {
      var u = [pts[i][0] - o[0], pts[i][1] - o[1], pts[i][2] - o[2]];
      var v = [pts[i + 1][0] - o[0], pts[i + 1][1] - o[1], pts[i + 1][2] - o[2]];
      var cx = u[1] * v[2] - u[2] * v[1];
      var cy = u[2] * v[0] - u[0] * v[2];
      var cz = u[0] * v[1] - u[1] * v[0];
      area += 0.5 * Math.hypot(cx, cy, cz);
    }
    return area;
  }

  function polygonNormal3D(pts) {
    if (!pts || pts.length < 3) { return [0, 0, 1]; }
    var u = [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]];
    var v = [pts[2][0] - pts[0][0], pts[2][1] - pts[0][1], pts[2][2] - pts[0][2]];
    var nx = u[1] * v[2] - u[2] * v[1];
    var ny = u[2] * v[0] - u[0] * v[2];
    var nz = u[0] * v[1] - u[1] * v[0];
    var len = Math.hypot(nx, ny, nz);
    return len > 1e-12 ? [nx / len, ny / len, nz / len] : [0, 0, 1];
  }

  function checkQuadGeometry(pts) {
    var n = pts.length;
    var area = polygonArea3D(pts);
    var edges = [];
    for (var i = 0; i < n; i++) {
      edges.push(dist3(pts[i], pts[(i + 1) % n]));
    }
    var minE = Math.min.apply(null, edges);
    var maxE = Math.max.apply(null, edges);
    var aspect = minE > 1e-9 ? (maxE / minE) : 999;
    var warped = false, concave = false;
    if (n === 4 && area > 1e-9) {
      var nrm = polygonNormal3D(pts);
      var d3 = Math.abs((pts[3][0] - pts[0][0]) * nrm[0] + (pts[3][1] - pts[0][1]) * nrm[1] + (pts[3][2] - pts[0][2]) * nrm[2]);
      var diag = Math.max(dist3(pts[0], pts[2]), dist3(pts[1], pts[3]), 1e-6);
      if (d3 / diag > 0.05) { warped = true; }
      // 投影到局部平面检验凹凸/自交
      var ex = [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]];
      var exL = Math.hypot(ex[0], ex[1], ex[2]) || 1;
      ex = [ex[0] / exL, ex[1] / exL, ex[2] / exL];
      var ey = [
        nrm[1] * ex[2] - nrm[2] * ex[1],
        nrm[2] * ex[0] - nrm[0] * ex[2],
        nrm[0] * ex[1] - nrm[1] * ex[0]
      ];
      var p2 = pts.map(function (p) {
        var r = [p[0] - pts[0][0], p[1] - pts[0][1], p[2] - pts[0][2]];
        return [r[0] * ex[0] + r[1] * ex[1] + r[2] * ex[2], r[0] * ey[0] + r[1] * ey[1] + r[2] * ey[2]];
      });
      var sign = 0;
      for (var k = 0; k < 4; k++) {
        var a0 = p2[k], a1 = p2[(k + 1) % 4], a2 = p2[(k + 2) % 4];
        var cr = (a1[0] - a0[0]) * (a2[1] - a1[1]) - (a1[1] - a0[1]) * (a2[0] - a1[0]);
        if (Math.abs(cr) > 1e-9) {
          var sg = cr > 0 ? 1 : -1;
          if (sign === 0) { sign = sg; }
          else if (sign !== sg) { concave = true; break; }
        }
      }
    }
    return { area: area, aspect: aspect, warped: warped, concave: concave, minEdge: minE };
  }

  function pointToSegment3D(p, a, b) {
    var vx = b[0] - a[0], vy = b[1] - a[1], vz = b[2] - a[2];
    var len2 = vx * vx + vy * vy + vz * vz;
    if (len2 < 1e-12) { return { t: 0, dist: dist3(p, a) }; }
    var t = ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy + (p[2] - a[2]) * vz) / len2;
    var tc = Math.max(0, Math.min(1, t));
    var px = a[0] + tc * vx, py = a[1] + tc * vy, pz = a[2] + tc * vz;
    return { t: t, dist: Math.hypot(p[0] - px, p[1] - py, p[2] - pz) };
  }

  function segIntersect2DStrict(a1, a2, b1, b2) {
    var d1x = a2[0] - a1[0], d1y = a2[1] - a1[1];
    var d2x = b2[0] - b1[0], d2y = b2[1] - b1[1];
    var denom = d1x * d2y - d1y * d2x;
    if (Math.abs(denom) < 1e-9) { return null; }
    var rx = b1[0] - a1[0], ry = b1[1] - a1[1];
    var t = (rx * d2y - ry * d2x) / denom;
    var u = (rx * d1y - ry * d1x) / denom;
    if (t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98) {
      return { t: t, u: u, x: a1[0] + t * d1x, y: a1[1] + t * d1y };
    }
    return null;
  }

  function inferIs3D(ctx) {
    if (ctx.D && ctx.D.dim === "3d") { return true; }
    if (ctx.D && ctx.D.modelMode === "yjk") { return true; }
    var nodes = (ctx.model && ctx.model.nodes) || [];
    for (var i = 0; i < nodes.length; i++) {
      var c = nodeCoord(nodes[i]);
      if (Math.abs(c[1]) > 1e-6) { return true; }
    }
    return false;
  }

  /* ==================== 手动核查统计（截面 / 材料 / 角色 / 连接） ==================== */

  function buildModelStats(ctx) {
    var model = ctx.model || { nodes: [], members: [], areas: [] };
    var nodes = model.nodes || [], members = model.members || [], areas = model.areas || [];
    var memMat = ctx.memMat || {}, memSec = ctx.memSec || {};
    var memReleases = ctx.memReleases || {}, memEcc = ctx.memEcc || {};
    var memDesignKind = ctx.memDesignKind || {};
    var areaMat = ctx.areaMat || {}, areaSec = ctx.areaSec || {};
    var is3D = inferIs3D(ctx);
    var isPortal = detectPortalMode(ctx);
    var portalInfo = isPortal ? classifyPortalModel(ctx) : null;

    var nMap = {}, nCoord = {};
    nodes.forEach(function (n) { nMap[n.id] = n; nCoord[n.id] = nodeCoord(n); });

    var secMap = {}, matMap = {}, roleMap = {};
    var memberColorBySec = {}, memberColorByMat = {}, memberColorByRole = {};
    var areaColorBySec = {}, areaColorByMat = {}, areaColorByRole = {};

    function ensureGroup(map, key, label, forcedColor) {
      if (!map[key]) {
        var idx = Object.keys(map).length;
        map[key] = {
          key: key, label: label,
          color: forcedColor || PALETTE[idx % PALETTE.length],
          count: 0, totalLen: 0, totalArea: 0,
          memberIds: [], areaIds: []
        };
      }
      return map[key];
    }

    var degMap = {};
    nodes.forEach(function (n) { degMap[n.id] = 0; });

    var hingedMemberIds = [], eccMemberIds = [];

    members.forEach(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB) { return; }
      degMap[m.a] = (degMap[m.a] || 0) + 1;
      degMap[m.b] = (degMap[m.b] || 0) + 1;
      var L = dist3(pA, pB);
      var role, rm, sLabel, mKey, sec, mat;
      if (isPortal && portalInfo) {
        role = portalInfo.roleByMem[m.id] || "rafter";
        rm = PORTAL_ROLE_META[role] || PORTAL_ROLE_META.rafter;
        sec = memSec[m.id] || { type: "I", h: 0.45, b: 0.22, tw: 0.008, tf: 0.012 };
        var sKeyP = role + ":" + sectionLabel(sec);
        sLabel = rm.label + " " + sectionLabel(sec);
        var sgP = ensureGroup(secMap, sKeyP, sLabel);
        sgP.count++; sgP.totalLen += L; sgP.memberIds.push(m.id);
        memberColorBySec[m.id] = sgP.color;

        mat = memMat[m.id] || { label: "Q355" };
        mKey = String(mat.label || "Q355");
      } else {
        role = detectMemberRole(m, pA, pB, memDesignKind);
        rm = ROLE_META[role] || ROLE_META.beam;
        sec = memSec[m.id] || { type: "rect", b: 0.3, h: 0.5 };
        var sKey = role + ":" + sectionLabel(sec);
        sLabel = (role === "col" ? "柱 " : (role === "brace" ? "撑 " : "梁 ")) + sectionLabel(sec);
        var sg = ensureGroup(secMap, sKey, sLabel);
        sg.count++; sg.totalLen += L; sg.memberIds.push(m.id);
        memberColorBySec[m.id] = sg.color;

        mat = memMat[m.id] || { label: "C30" };
        mKey = String(mat.label || "C30");
      }
      var mg = ensureGroup(matMap, mKey, mKey, materialColor(mKey));
      var mg = ensureGroup(matMap, mKey, mKey, materialColor(mKey));
      mg.count++; mg.totalLen += L; mg.memberIds.push(m.id);
      memberColorByMat[m.id] = mg.color;

      var rg = ensureGroup(roleMap, role, rm.label, rm.color);
      rg.count++; rg.totalLen += L; rg.memberIds.push(m.id);
      memberColorByRole[m.id] = rg.color;

      var rel = memReleases[m.id];
      if (rel && (rel.startM || rel.endM)) { hingedMemberIds.push(m.id); }
      var ecc = memEcc[m.id];
      if (ecc && (Math.abs(num(ecc.dxA)) > 1e-6 || Math.abs(num(ecc.dyA)) > 1e-6 || Math.abs(num(ecc.dzA)) > 1e-6 ||
          Math.abs(num(ecc.dxB)) > 1e-6 || Math.abs(num(ecc.dyB)) > 1e-6 || Math.abs(num(ecc.dzB)) > 1e-6)) {
        eccMemberIds.push(m.id);
      }
    });

    areas.forEach(function (a) {
      var pts = (a.nodes || []).map(function (nid) { return nCoord[nid]; }).filter(Boolean);
      (a.nodes || []).forEach(function (nid) { degMap[nid] = (degMap[nid] || 0) + 1; });
      var areaVal = polygonArea3D(pts);
      var role = detectAreaRole(a, pts);
      var rm = ROLE_META[role] || ROLE_META.wall;
      var asec = areaSec[a.id] || { kind: a.etype === "shell" ? "shell-thin" : "stress", t: 0.2 };
      var tMm = Math.round(num(asec.t, 0.2) * 1000);
      var sKey = role + ":t" + tMm;
      var sLabel = (role === "slab" ? "板 t=" : (role === "wall" ? "墙 t=" : "面 t=")) + tMm;
      var sg = ensureGroup(secMap, sKey, sLabel);
      sg.count++; sg.totalArea += areaVal; sg.areaIds.push(a.id);
      areaColorBySec[a.id] = sg.color;

      var amat = areaMat[a.id] || { label: "C30" };
      var mKey = String(amat.label || "C30");
      var mg = ensureGroup(matMap, mKey, mKey, materialColor(mKey));
      mg.count++; mg.totalArea += areaVal; mg.areaIds.push(a.id);
      areaColorByMat[a.id] = mg.color;

      var rg = ensureGroup(roleMap, role, rm.label, rm.color);
      rg.count++; rg.totalArea += areaVal; rg.areaIds.push(a.id);
      areaColorByRole[a.id] = rg.color;
    });

    // 支座按标高分组
    var supNodes = [];
    var cantileverNodeIds = [];
    nodes.forEach(function (n) {
      if (hasAnyBC(n.bc, is3D)) {
        var c = nCoord[n.id];
        supNodes.push({ id: n.id, x: c[0], y: c[1], z: c[2], bcSource: n._bcSource || "manual" });
      } else if (degMap[n.id] === 1) {
        cantileverNodeIds.push(n.id);
      }
    });
    supNodes.sort(function (a, b) { return a.z - b.z; });
    var supGroups = [];
    supNodes.forEach(function (sn) {
      var last = supGroups[supGroups.length - 1];
      if (!last || Math.abs(sn.z - last.z) > 1e-3) {
        supGroups.push({ zSum: sn.z, z: sn.z, nodes: [sn] });
      } else {
        last.zSum += sn.z;
        last.nodes.push(sn);
        last.z = last.zSum / last.nodes.length;
      }
    });
    var supportGroups = supGroups.map(function (g, idx) {
      return {
        z: round3(g.z),
        count: g.nodes.length,
        autoSteppedCount: g.nodes.filter(function (x) { return x.bcSource === "autoStepped"; }).length,
        nodeIds: g.nodes.map(function (x) { return x.id; }),
        color: PALETTE[idx % PALETTE.length]
      };
    });

    var spaceAnchorCount = 0;
    if (ctx.yjkProject && ctx.yjkProject.spaceLayer && Array.isArray(ctx.yjkProject.spaceLayer.members)) {
      ctx.yjkProject.spaceLayer.members.forEach(function (sm) {
        if (sm && sm.aRef && sm.aRef.kind === "storyNode") { spaceAnchorCount++; }
        if (sm && sm.bRef && sm.bRef.kind === "storyNode") { spaceAnchorCount++; }
      });
    }

    function toSortedList(map) {
      return Object.keys(map).map(function (k) {
        var g = map[k];
        g.totalLen = round2(g.totalLen);
        g.totalArea = round2(g.totalArea);
        return g;
      }).sort(function (a, b) { return b.count - a.count; });
    }

    return {
      is3D: is3D,
      isPortal: isPortal,
      counts: { nodes: nodes.length, members: members.length, areas: areas.length },
      sections: toSortedList(secMap),
      materials: toSortedList(matMap),
      roles: toSortedList(roleMap),
      colors: {
        sec: { member: memberColorBySec, area: areaColorBySec },
        mat: { member: memberColorByMat, area: areaColorByMat },
        role: { member: memberColorByRole, area: areaColorByRole }
      },
      connections: {
        supportCount: supNodes.length,
        supportGroups: supportGroups,
        hingedMemberIds: hingedMemberIds,
        eccMemberIds: eccMemberIds,
        cantileverNodeIds: cantileverNodeIds,
        spaceAnchorCount: spaceAnchorCount,
        fixedBaseNodeIds: portalInfo ? portalInfo.fixedBaseIds : [],
        pinnedBaseNodeIds: portalInfo ? portalInfo.pinnedBaseIds : [],
        rockerColIds: portalInfo ? portalInfo.rockerCols.map(function (c) { return c.id; }) : [],
        taperedMemberIds: portalInfo ? portalInfo.taperedIds : []
      }
    };
  }

  /* ==================== 手动荷载校核统计（分来源 / 楼层质量 / 导荷守恒 / 平衡） ==================== */

  function memberLoadResultant(m, pA, pB, ld) {
    var dx = pB[0] - pA[0], dy = pB[1] - pA[1], dz = pB[2] - pA[2];
    var L = Math.hypot(dx, dy, dz);
    if (L < 1e-9 || !ld) { return [0, 0, 0]; }
    var mag = 0;
    if (ld.type === "udl") { mag = num(ld.q, 0) * L; }
    else if (ld.type === "point") { mag = num(ld.P, 0); }
    else if (ld.type === "trap") {
      var c0 = Math.max(0, Math.min(L, num(ld.c, 0)));
      var d0 = Math.max(c0, Math.min(L, num(ld.d, L)));
      mag = 0.5 * (num(ld.q1, 0) + num(ld.q2, 0)) * (d0 - c0);
    }
    // 局部 +z 方向单位向量（对齐 solver.js beamAxes3D）
    var lx = dx / L, ly = dy / L, lz = dz / L;
    var horiz = Math.hypot(lx, ly);
    var zx, zy, zz;
    if (horiz < 1e-6) {
      // 竖柱：局部荷载法向严格对齐 solver.js beamAxes3D（ez>=0 指向 +X，ez<0 指向 -X）
      zx = lz >= 0 ? 1 : -1; zy = 0; zz = 0;
    } else {
      // 水平或斜梁：局部 z 位于竖直平面内并指向上 (+Z)
      zx = -lx * lz / horiz;
      zy = -ly * lz / horiz;
      zz = horiz;
    }
    return [mag * zx, mag * zy, mag * zz];
  }

  function computeCaseForceTotals(cid, bucket, model, nCoord, memMat, memSec, areaMat, areaSec, includeSelfWeight) {
    var out = {
      caseId: cid, items: 0,
      fx: 0, fy: 0, fz: 0,
      bySource: {
        selfWeight: { fx: 0, fy: 0, fz: 0, count: 0 },
        slabTransfer: { fx: 0, fy: 0, fz: 0, count: 0 },
        manualMem: { fx: 0, fy: 0, fz: 0, count: 0 },
        manualNode: { fx: 0, fy: 0, fz: 0, count: 0 },
        manualArea: { fx: 0, fy: 0, fz: 0, count: 0 }
      }
    };
    bucket = bucket || {};
    var members = (model && model.members) || [];
    var areas = (model && model.areas) || [];
    var mMap = {};
    members.forEach(function (m) { mMap[m.id] = m; });

    function addSrc(srcKey, fx, fy, fz) {
      out.fx += fx; out.fy += fy; out.fz += fz;
      out.bySource[srcKey].fx += fx;
      out.bySource[srcKey].fy += fy;
      out.bySource[srcKey].fz += fz;
      out.bySource[srcKey].count++;
    }

    // 节点荷载
    var nlMap = bucket.nodeLoads || {};
    Object.keys(nlMap).forEach(function (nid) {
      var nl = nlMap[nid];
      if (!nl) { return; }
      var fx = num(nl.fx, 0), fy = num(nl.fy, 0), fz = num(nl.fz, 0);
      if (Math.abs(fx) + Math.abs(fy) + Math.abs(fz) + Math.abs(num(nl.mx)) + Math.abs(num(nl.my)) + Math.abs(num(nl.mz)) > 1e-12) {
        out.items++;
        addSrc("manualNode", fx, fy, fz);
      }
    });

    // 杆件荷载
    var mlMap = bucket.memLoads || {};
    Object.keys(mlMap).forEach(function (mid) {
      var m = mMap[mid];
      var arr = mlMap[mid];
      if (!m || !Array.isArray(arr)) { return; }
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB) { return; }
      arr.forEach(function (ld) {
        if (!ld) { return; }
        var r = memberLoadResultant(m, pA, pB, ld);
        if (Math.abs(r[0]) + Math.abs(r[1]) + Math.abs(r[2]) > 1e-12) {
          out.items++;
          var sk = ld._selfWeight ? "selfWeight" : (ld._fromSlab ? "slabTransfer" : "manualMem");
          addSrc(sk, r[0], r[1], r[2]);
        }
      });
    });

    // 面荷载
    var alMap = bucket.areaLoads || {};
    var aMap = {};
    areas.forEach(function (a) { aMap[a.id] = a; });
    Object.keys(alMap).forEach(function (aid) {
      var a = aMap[aid], al = alMap[aid];
      if (!a || !al) { return; }
      var pts = (a.nodes || []).map(function (nid) { return nCoord[nid]; }).filter(Boolean);
      var ar = polygonArea3D(pts);
      var qx = num(al.qx, 0), qy = num(al.qy, 0), qz = (al.qz != null ? num(al.qz, 0) : 0);
      if (Math.abs(qx) + Math.abs(qy) + Math.abs(qz) > 1e-12 && ar > 1e-12) {
        out.items++;
        addSrc("manualArea", qx * ar, qy * ar, qz * ar);
      }
    });

    // 构件自动自重（仅 D 工况且未在 bucket 中已显式注入时累加统计）
    if (cid === "D" && includeSelfWeight && out.bySource.selfWeight.count === 0) {
      members.forEach(function (m) {
        var pA = nCoord[m.a], pB = nCoord[m.b];
        if (!pA || !pB) { return; }
        var L = dist3(pA, pB);
        var A = sectionArea((memSec || {})[m.id]);
        var g = materialUnitWeight((memMat || {})[m.id]);
        var w = g * A * L;
        if (w > 1e-9) { addSrc("selfWeight", 0, 0, -w); }
      });
      areas.forEach(function (a) {
        if (alMap[a.id] && alMap[a.id]._includesSlabSW) { return; }
        var pts = (a.nodes || []).map(function (nid) { return nCoord[nid]; }).filter(Boolean);
        var ar = polygonArea3D(pts);
        var asec = (areaSec || {})[a.id] || { t: 0.2 };
        var amat = (areaMat || {})[a.id] || { label: "C30" };
        var w = materialUnitWeight(amat) * num(asec.t, 0.2) * ar;
        if (w > 1e-9) { addSrc("selfWeight", 0, 0, -w); }
      });
    }

    return out;
  }

  function buildLoadStats(ctx) {
    var model = ctx.model || { nodes: [], members: [], areas: [] };
    var nodes = model.nodes || [], members = model.members || [], areas = model.areas || [];
    var store = ctx.loadCaseStore || {};
    var memMat = ctx.memMat || {}, memSec = ctx.memSec || {};
    var areaMat = ctx.areaMat || {}, areaSec = ctx.areaSec || {};
    var includeSW = !!(ctx.D && ctx.D.autoSelfWeight);
    var cfg = ctx.overallCfg || {};
    var psiQ = num(cfg.liveCombPsiQ, 0.5);

    var nCoord = {};
    nodes.forEach(function (n) { nCoord[n.id] = nodeCoord(n); });

    // 门式刚架专项荷载统计（不进行多高层标高聚层，完整统计 WxL/WxR/S1~S4 等 12 工况）
    if (detectPortalMode(ctx)) {
      var pInfoL = classifyPortalModel(ctx);
      var pCaseSummary = {};
      PORTAL_CASE_IDS.forEach(function (cid) {
        pCaseSummary[cid] = computeCaseForceTotals(cid, store[cid], model, nCoord, memMat, memSec, areaMat, areaSec, includeSW);
      });
      var pCasesList = [];
      PORTAL_CASE_IDS.forEach(function (cid) {
        var cs = pCaseSummary[cid];
        var isCore = (cid === "D" || cid === "L" || cid === "WxL" || cid === "WxR" || cid === "S1" || cid === "S2" || cid === "S3" || cid === "S4");
        var hasVal = cs.items > 0 || Math.abs(cs.fx) > 1e-3 || Math.abs(cs.fy) > 1e-3 || Math.abs(cs.fz) > 1e-3;
        if (isCore || hasVal) {
          pCasesList.push({
            caseId: cid,
            label: PORTAL_CASE_LABELS[cid] || cid,
            items: cs.items,
            fx: round2(cs.fx),
            fy: round2(cs.fy),
            fz: round2(cs.fz),
            upliftFz: (cid === "WxL" || cid === "WxR" || cid === "Wx" || cid === "Wy") ? round2(Math.max(0, cs.fz)) : 0,
            bySource: cs.bySource
          });
        }
      });

      // 屋面等效均布荷载（基于水平投影总面积 refArea）
      var dAddFz = -(pCaseSummary.D.bySource.manualMem.fz + pCaseSummary.D.bySource.manualNode.fz + pCaseSummary.D.bySource.manualArea.fz);
      var dSwFz = -pCaseSummary.D.bySource.selfWeight.fz;
      var roofEquivD = pInfoL.refArea > 1 ? round2(Math.max(0, dAddFz) / pInfoL.refArea) : 0;
      var roofEquivDTot = pInfoL.refArea > 1 ? round2(Math.max(0, dAddFz + dSwFz) / pInfoL.refArea) : 0;
      var roofEquivL = pInfoL.refArea > 1 ? round2(Math.max(0, -pCaseSummary.L.fz) / pInfoL.refArea) : 0;
      var roofEquivS1 = pInfoL.refArea > 1 ? round2(Math.max(0, -pCaseSummary.S1.fz) / pInfoL.refArea) : 0;

      // 静力平衡核验（基于最近一次求解 ana）
      var pBalance = {
        available: false, caseId: (ctx.D && ctx.D.viewCase) || "D",
        sumFx: 0, sumFy: 0, sumFz: 0,
        rx: 0, ry: 0, rz: 0, errPct: 0, ok: true
      };
      var pAna = ctx.ana;
      if (pAna && pAna.ok && pAna.reactions && typeof pAna.reactions === "object") {
        var prObj = pAna.reactions;
        var prx = 0, pry = 0, prz = 0, pfx = 0, pfy = 0, pfz = 0, pHasR = false;
        if (prObj.rx != null || prObj.ry != null || prObj.rz != null || prObj.extFz != null) {
          pHasR = true;
          prx = num(prObj.rx, 0); pry = num(prObj.ry, 0); prz = num(prObj.rz, 0);
          pfx = num(prObj.extFx, 0); pfy = num(prObj.extFy, 0); pfz = num(prObj.extFz, 0);
        } else {
          var pByN = prObj.byNode || prObj;
          Object.keys(pByN).forEach(function (nid) {
            var r = pByN[nid];
            if (!r || typeof r !== "object") { return; }
            if (r.rx == null && r.ry == null && r.rz == null && r.fx == null && r.fy == null && r.fz == null && r.Fx == null && r.Fy == null && r.Fz == null) { return; }
            pHasR = true;
            prx += num(r.rx != null ? r.rx : (r.Fx != null ? r.Fx : r.fx), 0);
            pry += num(r.ry != null ? r.ry : (r.Fy != null ? r.Fy : r.fy), 0);
            prz += num(r.rz != null ? r.rz : (r.Fz != null ? r.Fz : r.fz), 0);
          });
          var pvc = (ctx.D && ctx.D.viewCase) || "D";
          if (pHasR && pCaseSummary[pvc]) {
            pfx = pCaseSummary[pvc].fx; pfy = pCaseSummary[pvc].fy; pfz = pCaseSummary[pvc].fz;
          }
        }
        if (pHasR) {
          var pfNorm = Math.hypot(pfx, pfy, pfz);
          var prNorm = Math.hypot(prx, pry, prz);
          var presNorm = Math.hypot(pfx + prx, pfy + pry, pfz + prz);
          var pDenom = Math.max(pfNorm, prNorm, 1e-6);
          pBalance.available = (pfNorm > 1e-3 || prNorm > 1e-3);
          pBalance.sumFx = round2(pfx); pBalance.sumFy = round2(pfy); pBalance.sumFz = round2(pfz);
          pBalance.rx = round2(prx); pBalance.ry = round2(pry); pBalance.rz = round2(prz);
          pBalance.errPct = pBalance.available ? round3((presNorm / pDenom) * 100) : 0;
          pBalance.ok = !pBalance.available || pBalance.errPct <= 1.0;
        }
      }

      return {
        isPortal: true,
        caseSummary: pCaseSummary,
        stories: [],
        slabTransferCheck: {
          hasSlabs: false,
          totalSlabDead: 0, totalBeamDead: 0,
          totalSlabLive: 0, totalBeamLive: 0,
          lossPct: 0, missingSlabs: [], lossSlabs: [], slabs: []
        },
        portalLoadSummary: {
          cases: pCasesList,
          spans: pInfoL.spans,
          totalSpan: pInfoL.totalSpan,
          maxSpan: pInfoL.maxSpan,
          eaveH: pInfoL.eaveH,
          ridgeH: pInfoL.ridgeH,
          slopeDeg: pInfoL.slopeDeg,
          roofType: pInfoL.roofType,
          baysY: pInfoL.baysY,
          baySpacing: pInfoL.baySpacing,
          refSpacing: pInfoL.refSpacing,
          refArea: pInfoL.refArea,
          isRefSpacing: pInfoL.isRefSpacing,
          fixedBaseCount: pInfoL.fixedBaseCount,
          pinnedBaseCount: pInfoL.pinnedBaseCount,
          rockerCount: pInfoL.rockerCount,
          steelKg: pInfoL.steelKg,
          steelPerM2: pInfoL.steelPerM2,
          roofEquivD: roofEquivD,
          roofEquivDTot: roofEquivDTot,
          roofEquivL: roofEquivL,
          roofEquivS1: roofEquivS1
        },
        balance: pBalance
      };
    }

    // 1. 分工况总合力统计
    var caseSummary = {};
    CASE_IDS.forEach(function (cid) {
      caseSummary[cid] = computeCaseForceTotals(cid, store[cid], model, nCoord, memMat, memSec, areaMat, areaSec, includeSW);
    });

    // 2. 楼层荷载与单位面积质量汇总
    var stories = [];
    var isYJK = !!(ctx.D && ctx.D.modelMode === "yjk" && ctx.yjkProject && Array.isArray(ctx.yjkProject.storyAssembly));
    var storyBuckets = [];

    if (isYJK) {
      var proj = ctx.yjkProject;
      var sfById = {};
      (proj.stdFloors || []).forEach(function (sf) { sfById[sf.id] = sf; });
      (proj.storyAssembly || []).forEach(function (st) {
        var sf = sfById[st.stdFloorId];
        var slabArea = 0;
        if (sf && Array.isArray(sf.slabs)) {
          var snMap = {};
          (sf.nodes || []).forEach(function (sn) { snMap[sn.id] = sn; });
          sf.slabs.forEach(function (sl) {
            if (st.exclusions && Array.isArray(st.exclusions.slabs) && st.exclusions.slabs.indexOf(sl.id) >= 0) { return; }
            var pts = (sl.nodeIds || []).map(function (id) { var p = snMap[id]; return p ? [p.x, p.y, 0] : null; }).filter(Boolean);
            slabArea += polygonArea3D(pts);
          });
        }
        storyBuckets.push({
          id: st.id, name: st.name || (st.storyNo + "F"),
          z: round3(num(st.topElev, num(st.baseElev, 0) + num(st.height, 3.6))),
          zMin: num(st.baseElev, 0),
          zMax: num(st.topElev, num(st.baseElev, 0) + num(st.height, 3.6)),
          stdFloorId: st.stdFloorId,
          areaM2: slabArea,
          deadTotal: 0, deadSelf: 0, deadSlab: 0, deadManual: 0,
          liveTotal: 0, windFx: 0, windFy: 0,
          nodeIds: [], memberIds: [], areaIds: []
        });
      });
    } else {
      // 按标高聚层（排除底层基础 zMin）
      var zs = nodes.map(function (n) { return nCoord[n.id][2]; }).sort(function (a, b) { return a - b; });
      var zLevels = [];
      zs.forEach(function (z) {
        if (!zLevels.length || Math.abs(z - zLevels[zLevels.length - 1]) > 0.15) {
          zLevels.push(z);
        }
      });
      var elevList = zLevels.length > 1 ? zLevels.slice(1) : zLevels;
      elevList.forEach(function (zTop, idx) {
        var zBot = idx === 0 ? (zLevels[0] != null ? zLevels[0] : zTop - 3.6) : elevList[idx - 1];
        storyBuckets.push({
          id: "L" + (idx + 1), name: (idx + 1) + "F (" + round2(zTop) + "m)",
          z: round3(zTop), zMin: zBot, zMax: zTop,
          stdFloorId: null, areaM2: 0,
          deadTotal: 0, deadSelf: 0, deadSlab: 0, deadManual: 0,
          liveTotal: 0, windFx: 0, windFy: 0,
          nodeIds: [], memberIds: [], areaIds: []
        });
      });
    }

    function pickStoryForZ(z) {
      if (!storyBuckets.length) { return null; }
      var best = storyBuckets[0], bd = Infinity;
      for (var i = 0; i < storyBuckets.length; i++) {
        var b = storyBuckets[i];
        if (z >= b.zMin - 0.05 && z <= b.zMax + 0.05) {
          // 优先归属到顶标高最接近的楼层（楼面梁在 topElev）
          var d = Math.abs(z - b.z);
          if (d < bd) { bd = d; best = b; }
        }
      }
      if (bd < Infinity) { return best; }
      for (var j = 0; j < storyBuckets.length; j++) {
        var dj = Math.abs(z - storyBuckets[j].z);
        if (dj < bd) { bd = dj; best = storyBuckets[j]; }
      }
      return best;
    }

    // 统计各楼层面积（非 YJK 模式下用水平投影包络或水平壳面积估算）
    if (!isYJK) {
      areas.forEach(function (a) {
        var pts = (a.nodes || []).map(function (nid) { return nCoord[nid]; }).filter(Boolean);
        if (detectAreaRole(a, pts) === "slab") {
          var zAvg = pts.reduce(function (s, p) { return s + p[2]; }, 0) / (pts.length || 1);
          var sb = pickStoryForZ(zAvg);
          if (sb) { sb.areaM2 += polygonArea3D(pts); }
        }
      });
      // 若无显式楼板面单元，用同层节点 X-Y 跨度包络估算（仅当 3D 有二维平面展开时）
      storyBuckets.forEach(function (sb) {
        if (sb.areaM2 > 0.1) { return; }
        var xs = [], ys = [];
        nodes.forEach(function (n) {
          var c = nCoord[n.id];
          if (Math.abs(c[2] - sb.z) <= 0.15) { xs.push(c[0]); ys.push(c[1]); }
        });
        if (xs.length >= 4) {
          var dx = Math.max.apply(null, xs) - Math.min.apply(null, xs);
          var dy = Math.max.apply(null, ys) - Math.min.apply(null, ys);
          if (dx > 0.5 && dy > 0.5) { sb.areaM2 = dx * dy; }
        }
      });
    }

    // 将各工况荷载归集到楼层
    nodes.forEach(function (n) {
      var c = nCoord[n.id];
      var sb = pickStoryForZ(c[2]);
      if (!sb) { return; }
      sb.nodeIds.push(n.id);
      var nlD = store.D && store.D.nodeLoads && store.D.nodeLoads[n.id];
      if (nlD) {
        var fzD = -num(nlD.fz, 0);
        sb.deadTotal += fzD; sb.deadManual += fzD;
      }
      var nlL = store.L && store.L.nodeLoads && store.L.nodeLoads[n.id];
      if (nlL) { sb.liveTotal += -num(nlL.fz, 0); }
      var nlWx = store.Wx && store.Wx.nodeLoads && store.Wx.nodeLoads[n.id];
      if (nlWx) { sb.windFx += num(nlWx.fx, 0); }
      var nlWy = store.Wy && store.Wy.nodeLoads && store.Wy.nodeLoads[n.id];
      if (nlWy) { sb.windFy += num(nlWy.fy, 0); }
    });

    members.forEach(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB) { return; }
      var zMid = 0.5 * (pA[2] + pB[2]);
      var sb = pickStoryForZ(zMid);
      if (!sb) { return; }
      sb.memberIds.push(m.id);
      var L = dist3(pA, pB);
      var hasExplicitSW = false;
      var mlD = store.D && store.D.memLoads && store.D.memLoads[m.id];
      if (Array.isArray(mlD)) {
        mlD.forEach(function (ld) {
          var r = memberLoadResultant(m, pA, pB, ld);
          var down = -r[2];
          sb.deadTotal += down;
          if (ld._selfWeight) { sb.deadSelf += down; hasExplicitSW = true; }
          else if (ld._fromSlab) { sb.deadSlab += down; }
          else { sb.deadManual += down; }
        });
      }
      if (includeSW && !hasExplicitSW) {
        var w = materialUnitWeight(memMat[m.id]) * sectionArea(memSec[m.id]) * L;
        sb.deadTotal += w; sb.deadSelf += w;
      }
      var mlL = store.L && store.L.memLoads && store.L.memLoads[m.id];
      if (Array.isArray(mlL)) {
        mlL.forEach(function (ld) {
          var r = memberLoadResultant(m, pA, pB, ld);
          sb.liveTotal += -r[2];
        });
      }
      var mlWx = store.Wx && store.Wx.memLoads && store.Wx.memLoads[m.id];
      if (Array.isArray(mlWx)) {
        mlWx.forEach(function (ld) { sb.windFx += memberLoadResultant(m, pA, pB, ld)[0]; });
      }
      var mlWy = store.Wy && store.Wy.memLoads && store.Wy.memLoads[m.id];
      if (Array.isArray(mlWy)) {
        mlWy.forEach(function (ld) { sb.windFy += memberLoadResultant(m, pA, pB, ld)[1]; });
      }
    });

    areas.forEach(function (a) {
      var pts = (a.nodes || []).map(function (nid) { return nCoord[nid]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var zMid = pts.reduce(function (s, p) { return s + p[2]; }, 0) / pts.length;
      var sb = pickStoryForZ(zMid);
      if (!sb) { return; }
      sb.areaIds.push(a.id);
      var ar = polygonArea3D(pts);
      if (includeSW) {
        var asec = areaSec[a.id] || { t: 0.2 };
        var amat = areaMat[a.id] || { label: "C30" };
        var w = materialUnitWeight(amat) * num(asec.t, 0.2) * ar;
        sb.deadTotal += w; sb.deadSelf += w;
      }
      var alD = store.D && store.D.areaLoads && store.D.areaLoads[a.id];
      if (alD) { var fzD = -num(alD.qz, 0) * ar; sb.deadTotal += fzD; sb.deadManual += fzD; }
      var alL = store.L && store.L.areaLoads && store.L.areaLoads[a.id];
      if (alL) { sb.liveTotal += -num(alL.qz, 0) * ar; }
    });

    stories = storyBuckets.map(function (sb) {
      var ar = sb.areaM2 > 1e-3 ? sb.areaM2 : 0;
      var ge = sb.deadTotal + psiQ * sb.liveTotal;
      return {
        id: sb.id, name: sb.name, z: sb.z, stdFloorId: sb.stdFloorId,
        areaM2: round2(ar),
        deadTotal: round2(sb.deadTotal),
        deadSelf: round2(sb.deadSelf),
        deadSlab: round2(sb.deadSlab),
        deadManual: round2(sb.deadManual),
        liveTotal: round2(sb.liveTotal),
        geTotal: round2(ge),
        windFx: round2(sb.windFx),
        windFy: round2(sb.windFy),
        unitDead: ar > 0 ? round2(sb.deadTotal / ar) : null,
        unitLive: ar > 0 ? round2(sb.liveTotal / ar) : null,
        unitTotal: ar > 0 ? round2((sb.deadTotal + sb.liveTotal) / ar) : null,
        nodeIds: sb.nodeIds, memberIds: sb.memberIds, areaIds: sb.areaIds
      };
    });

    // 3. YJK 楼板导荷守恒校核
    var slabTransferCheck = {
      hasSlabs: false,
      totalSlabDead: 0, totalBeamDead: 0,
      totalSlabLive: 0, totalBeamLive: 0,
      lossPct: 0,
      missingSlabs: [],
      lossSlabs: [],
      slabs: []
    };
    if (isYJK && global.FrameYJK && typeof global.FrameYJK.computeStdFloorSlabTransfer === "function") {
      var proj2 = ctx.yjkProject;
      (proj2.stdFloors || []).forEach(function (sf) {
        if (!sf || !Array.isArray(sf.slabs) || !sf.slabs.length) { return; }
        slabTransferCheck.hasSlabs = true;
        var snMap = {};
        (sf.nodes || []).forEach(function (sn) { snMap[sn.id] = sn; });
        var tr = null;
        try { tr = global.FrameYJK.computeStdFloorSlabTransfer(sf, { includeSlabSelfWeight: false }); } catch (eTr) { tr = null; }
        var beamDBySlab = {}, beamLBySlab = {};
        if (tr && typeof tr === "object") {
          Object.keys(tr).forEach(function (bid) {
            var bInfo = tr[bid];
            if (!bInfo || !Array.isArray(bInfo.items)) { return; }
            bInfo.items.forEach(function (it) {
              if (!it || !it.slabId) { return; }
              beamDBySlab[it.slabId] = (beamDBySlab[it.slabId] || 0) + Math.abs(num(it.totalD, 0));
              beamLBySlab[it.slabId] = (beamLBySlab[it.slabId] || 0) + Math.abs(num(it.totalL, 0));
            });
          });
        }
        sf.slabs.forEach(function (sl) {
          if (sl && sl.isOpening) { return; }
          var pts = (sl.nodeIds || []).map(function (id) { var p = snMap[id]; return p ? [p.x, p.y, 0] : null; }).filter(Boolean);
          var ar = polygonArea3D(pts);
          var qDRaw = (sl.loads && sl.loads.D != null) ? num(sl.loads.D, 0) : num(sl.qDead, 0);
          var qLRaw = (sl.loads && sl.loads.L != null) ? num(sl.loads.L, 0) : num(sl.qLive, 0);
          var qD = Math.abs(qDRaw), qL = Math.abs(qLRaw);
          var pD = qD * ar, pL = qL * ar;
          var trD = beamDBySlab[sl.id] || 0, trL = beamLBySlab[sl.id] || 0;
          slabTransferCheck.totalSlabDead += pD;
          slabTransferCheck.totalSlabLive += pL;
          slabTransferCheck.totalBeamDead += trD;
          slabTransferCheck.totalBeamLive += trL;
          var rec = {
            stdFloorId: sf.id, stdFloorName: sf.name, slabId: sl.id,
            area: round2(ar), thickness: num(sl.t != null ? sl.t : sl.thickness, 0.12),
            qDead: qD, qLive: qL, loadMode: sl.loadMode || "twoWay",
            slabDead: round2(pD), beamDead: round2(trD),
            slabLive: round2(pL), beamLive: round2(trL)
          };
          slabTransferCheck.slabs.push(rec);
          if (qD <= 1e-6 && qL <= 1e-6) {
            slabTransferCheck.missingSlabs.push(rec);
          } else if (sl.loadMode !== "none" && sl.loadMode !== "femShell" && (pD + pL) > 1e-3 && (trD + trL) < (pD + pL) * 0.92) {
            slabTransferCheck.lossSlabs.push(rec);
          }
        });
      });
      var totS = slabTransferCheck.totalSlabDead + slabTransferCheck.totalSlabLive;
      var totB = slabTransferCheck.totalBeamDead + slabTransferCheck.totalBeamLive;
      slabTransferCheck.lossPct = totS > 1e-3 ? round2(Math.max(0, (totS - totB) / totS * 100)) : 0;
      slabTransferCheck.totalSlabDead = round2(slabTransferCheck.totalSlabDead);
      slabTransferCheck.totalBeamDead = round2(slabTransferCheck.totalBeamDead);
      slabTransferCheck.totalSlabLive = round2(slabTransferCheck.totalSlabLive);
      slabTransferCheck.totalBeamLive = round2(slabTransferCheck.totalBeamLive);
    } else {
      // 自由模型导荷板 (a.etype === "slab") 导荷与漏载校核（含非封闭区/悬挑/无支承识别）
      var freeSlabsMC = (areas || []).filter(function (a) { return a && a.etype === "slab" && a.nodes && a.nodes.length >= 3; });
      if (freeSlabsMC.length) {
        slabTransferCheck.hasSlabs = true;
        var dAlMap = (store && store.D && store.D.areaLoads) || {};
        var lAlMap = (store && store.L && store.L.areaLoads) || {};
        var freeSupRep = (global.FrameLoadCases && typeof global.FrameLoadCases.inspectFreeSlabSupports === "function")
          ? global.FrameLoadCases.inspectFreeSlabSupports(model) : null;
        freeSlabsMC.forEach(function (a) {
          var pts = a.nodes.map(function (nid) { return nCoord[nid]; }).filter(Boolean);
          if (pts.length < 3) { return; }
          var ar = polygonArea3D(pts);
          var asec = (areaSec || {})[a.id] || { t: a.t || 0.12 };
          var qD = Math.abs(num(dAlMap[a.id] && dAlMap[a.id].qz, 0));
          var qL = Math.abs(num(lAlMap[a.id] && lAlMap[a.id].qz, 0));
          var pD = qD * ar, pL = qL * ar;
          var sInf = freeSupRep && freeSupRep.byId ? freeSupRep.byId[a.id] : null;
          var isUnsup = !!(sInf && sInf.unsupported);
          slabTransferCheck.totalSlabDead += pD;
          slabTransferCheck.totalSlabLive += pL;
          if (!isUnsup) {
            slabTransferCheck.totalBeamDead += pD;
            slabTransferCheck.totalBeamLive += pL;
          }
          var rec = {
            areaId: a.id, stdFloorName: "自由模型", slabId: "S" + a.id,
            area: round2(ar), thickness: num(asec.t, 0.12),
            qDead: qD, qLive: qL, loadMode: a.loadMode || "twoWay",
            pattern: sInf ? sInf.pattern : "closed",
            unsupported: isUnsup,
            slabDead: round2(pD), beamDead: isUnsup ? 0 : round2(pD),
            slabLive: round2(pL), beamLive: isUnsup ? 0 : round2(pL)
          };
          slabTransferCheck.slabs.push(rec);
          if (isUnsup) {
            slabTransferCheck.lossSlabs.push(rec);
          } else if (qD <= 1e-6 && qL <= 1e-6) {
            slabTransferCheck.missingSlabs.push(rec);
          }
        });
        var totFS = slabTransferCheck.totalSlabDead + slabTransferCheck.totalSlabLive;
        var totFB = slabTransferCheck.totalBeamDead + slabTransferCheck.totalBeamLive;
        slabTransferCheck.lossPct = totFS > 1e-3 ? round2(Math.max(0, (totFS - totFB) / totFS * 100)) : (slabTransferCheck.lossSlabs.length ? 100 : 0);
        slabTransferCheck.totalSlabDead = round2(slabTransferCheck.totalSlabDead);
        slabTransferCheck.totalBeamDead = round2(slabTransferCheck.totalBeamDead);
        slabTransferCheck.totalSlabLive = round2(slabTransferCheck.totalSlabLive);
        slabTransferCheck.totalBeamLive = round2(slabTransferCheck.totalBeamLive);
      }
    }

    // 4. 静力平衡核验（基于最近一次求解 ana）
    var balance = {
      available: false, caseId: (ctx.D && ctx.D.viewCase) || "D",
      sumFx: 0, sumFy: 0, sumFz: 0,
      rx: 0, ry: 0, rz: 0, errPct: 0, ok: true
    };
    var ana = ctx.ana;
    if (ana && ana.ok && ana.reactions && typeof ana.reactions === "object") {
      var rObj = ana.reactions;
      var rx = 0, ry = 0, rz = 0, fx = 0, fy = 0, fz = 0;
      var hasReactionData = false;
      if (rObj.rx != null || rObj.ry != null || rObj.rz != null || rObj.extFz != null) {
        hasReactionData = true;
        rx = num(rObj.rx, 0);
        ry = num(rObj.ry, 0);
        rz = num(rObj.rz, 0);
        fx = num(rObj.extFx, 0);
        fy = num(rObj.extFy, 0);
        fz = num(rObj.extFz, 0);
      } else {
        var byN = rObj.byNode || rObj;
        Object.keys(byN).forEach(function (nid) {
          var r = byN[nid];
          if (!r || typeof r !== "object") { return; }
          if (r.rx == null && r.ry == null && r.rz == null && r.fx == null && r.fy == null && r.fz == null && r.Fx == null && r.Fy == null && r.Fz == null) { return; }
          hasReactionData = true;
          rx += num(r.rx != null ? r.rx : (r.Fx != null ? r.Fx : r.fx), 0);
          ry += num(r.ry != null ? r.ry : (r.Fy != null ? r.Fy : r.fy), 0);
          rz += num(r.rz != null ? r.rz : (r.Fz != null ? r.Fz : r.fz), 0);
        });
        var vc = (ctx.D && ctx.D.viewCase) || "D";
        if (hasReactionData && caseSummary[vc]) {
          fx = caseSummary[vc].fx; fy = caseSummary[vc].fy; fz = caseSummary[vc].fz;
        }
      }
      if (hasReactionData) {
        var fNorm = Math.hypot(fx, fy, fz);
        var rNorm = Math.hypot(rx, ry, rz);
        var resNorm = Math.hypot(fx + rx, fy + ry, fz + rz);
        var denom = Math.max(fNorm, rNorm, 1e-6);
        balance.available = (fNorm > 1e-3 || rNorm > 1e-3);
        balance.sumFx = round2(fx); balance.sumFy = round2(fy); balance.sumFz = round2(fz);
        balance.rx = round2(rx); balance.ry = round2(ry); balance.rz = round2(rz);
        balance.errPct = balance.available ? round3((resNorm / denom) * 100) : 0;
        balance.ok = !balance.available || balance.errPct <= 1.0;
      }
    }

    return {
      caseSummary: caseSummary,
      stories: stories,
      slabTransferCheck: slabTransferCheck,
      balance: balance
    };
  }

  /* ==================== 门式刚架专项体检引擎（独立体系，绝不套用多高层规则） ==================== */

  function checkPortalFrame(ctx) {
    var t0 = Date.now();
    ctx = ctx || {};
    var model = ctx.model || { nodes: [], members: [], areas: [] };
    var nodes = model.nodes || [], members = model.members || [], areas = model.areas || [];
    var memMat = ctx.memMat || {}, memSec = ctx.memSec || {};
    var memReleases = ctx.memReleases || {}, memEcc = ctx.memEcc || {};
    var store = ctx.loadCaseStore || {};
    var combos = ctx.loadCombos || [];
    var cfg = ctx.overallCfg || {};
    var D = ctx.D || {};
    var is3D = inferIs3D(ctx);
    var tol = Math.max(0.0005, num(D.nodeTolMm, 2) / 1000);

    var nMap = {}, nCoord = {};
    nodes.forEach(function (n) { nMap[n.id] = n; nCoord[n.id] = nodeCoord(n); });

    var ruleConfig = ctx.ruleConfig || (D && D.checkRuleConfig) || {};
    var disabledMap = (ruleConfig && ruleConfig.disabled) || {};
    var modelStats = buildModelStats(ctx);
    var loadStats = buildLoadStats(ctx);
    var pInfo = classifyPortalModel(ctx);
    var issues = [];

    if (nodes.length === 0 && members.length === 0 && areas.length === 0) {
      var emptyPRules = listAllRules(ruleConfig, { isPortal: true });
      var emptyPEnabled = emptyPRules.filter(function (r) { return r.enabled; }).length;
      return {
        ok: true,
        isEmptyModel: true,
        isPortal: true,
        checkSystem: "portal",
        checkSystemLabel: "门式刚架专项检查 (GB 51022-2015)",
        score: 100,
        elapsedMs: Math.max(1, Date.now() - t0),
        checkedAt: new Date().toISOString(),
        counts: { error: 0, warning: 0, info: 0, fixable: 0, total: 0 },
        byCategory: { geo: 0, bc: 0, prop: 0, load: 0, code: 0, abnormal: 0, custom: 0 },
        byStage: { data: 0, param: 0, model: 0 },
        issuesByStage: { data: [], param: [], model: [] },
        ruleSummary: {
          total: emptyPRules.length,
          enabled: emptyPEnabled,
          disabled: emptyPRules.length - emptyPEnabled,
          custom: (ruleConfig && Array.isArray(ruleConfig.customRules)) ? ruleConfig.customRules.length : 0
        },
        issues: [],
        portalMeta: pInfo,
        modelStats: modelStats,
        loadStats: loadStats,
        l4Audit: null
      };
    }

    function isRuleEnabled(code) {
      if (!code) { return true; }
      return disabledMap[code] !== true;
    }

    function pushIssue(spec) {
      if (!isRuleEnabled(spec.code)) { return; }
      var id = spec.id || (spec.code + ":" + fnvHash((spec.nodeIds || []).join(",") + "|" + (spec.memberIds || []).join(",") + "|" + (spec.areaIds || []).join(",") + "|" + spec.title));
      var fp = spec.fingerprint || fnvHash(spec.code + "|" + spec.severity + "|" + spec.summary + "|" + (spec.nodeIds || []).join(",") + "|" + (spec.memberIds || []).join(",") + "|" + (spec.areaIds || []).join(","));
      issues.push({
        id: id,
        code: spec.code,
        category: spec.category,
        stage: spec.stage || PORTAL_RULE_STAGE_MAP[spec.code] || RULE_STAGE_MAP[spec.code] || "model",
        severity: spec.severity,
        title: spec.title,
        summary: spec.summary,
        lines: spec.lines || [],
        details: spec.details || null,
        fingerprint: fp,
        nodeIds: uniq(spec.nodeIds || []),
        memberIds: uniq(spec.memberIds || []),
        areaIds: uniq(spec.areaIds || []),
        yjkTargets: null,
        fixAction: spec.fixAction || null,
        fixLabel: spec.fixLabel || null,
        ackLabel: spec.ackLabel || null
      });
    }

    /* ---------- 1. 门刚几何与拓扑 (PF-GEO-01 ~ PF-GEO-09) ---------- */

    // PF-GEO-01: 重合节点 / 过近节点
    var dupNodeIds = [], closeNodeIds = [], dupPairs = 0, closePairs = 0;
    for (var i = 0; i < nodes.length; i++) {
      var ci = nCoord[nodes[i].id];
      for (var j = i + 1; j < nodes.length; j++) {
        var cj = nCoord[nodes[j].id];
        var d = dist3(ci, cj);
        if (d <= tol + 1e-9) { dupPairs++; dupNodeIds.push(nodes[i].id, nodes[j].id); }
        else if (d < 0.05) { closePairs++; closeNodeIds.push(nodes[i].id, nodes[j].id); }
      }
    }
    if (dupPairs > 0) {
      pushIssue({
        code: "PF-GEO-01", category: "geo", severity: "error",
        title: "存在重合节点（" + dupPairs + " 对，间距 ≤ " + Math.round(tol * 1000 * 10) / 10 + "mm）",
        summary: "容差范围内的重合节点易导致刚架节点断开或刚度矩阵奇异，建议执行一键消重。",
        nodeIds: dupNodeIds,
        fixAction: "merge_duplicate_nodes", fixLabel: "一键消重"
      });
    } else if (closePairs > 0) {
      pushIssue({
        code: "PF-GEO-01", category: "geo", severity: "warning",
        title: "存在过近节点（" + closePairs + " 对，间距 < 50mm）",
        summary: "节点间距小于 50mm，可能产生极短杆件或节点偏心异常，请核查是否建模误差。",
        nodeIds: closeNodeIds
      });
    }

    // PF-GEO-02: 零长度 / 极短杆件
    var zeroMems = [], shortMems = [];
    members.forEach(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB || m.a === m.b) { zeroMems.push(m.id); return; }
      var L = dist3(pA, pB);
      if (L < 1e-4) { zeroMems.push(m.id); }
      else if (L < 0.05) { shortMems.push(m.id); }
    });
    if (zeroMems.length) {
      pushIssue({
        code: "PF-GEO-02", category: "geo", severity: "error",
        title: "存在零长度或无效杆件（" + zeroMems.length + " 根）",
        summary: "首尾节点重合或长度接近 0 的杆件会导致求解奇异：杆 #" + zeroMems.slice(0, 8).join(", #") + "。",
        memberIds: zeroMems,
        fixAction: "delete_zero_members", fixLabel: "清理零长杆"
      });
    }
    if (shortMems.length) {
      pushIssue({
        code: "PF-GEO-02", category: "geo", severity: "warning",
        title: "存在极短杆件（" + shortMems.length + " 根，L < 50mm）",
        summary: "极短杆件刚度极大，可能影响数值精度：杆 #" + shortMems.slice(0, 8).join(", #") + "。",
        memberIds: shortMems
      });
    }

    // PF-GEO-03: 重合重复杆件
    var pairSeen = {}, dupMemIds = [];
    members.forEach(function (m) {
      if (m.a === m.b) { return; }
      var k = Math.min(m.a, m.b) + "-" + Math.max(m.a, m.b);
      if (pairSeen[k] != null) { dupMemIds.push(m.id); }
      else { pairSeen[k] = m.id; }
    });
    if (dupMemIds.length) {
      pushIssue({
        code: "PF-GEO-03", category: "geo", severity: "error",
        title: "存在重合重复杆件（" + dupMemIds.length + " 根）",
        summary: "相同起终点重复布置了多根杆件，将导致刚度与自重双倍叠加：杆 #" + dupMemIds.slice(0, 8).join(", #") + "。",
        memberIds: dupMemIds,
        fixAction: "dedupe_members", fixLabel: "一键去重"
      });
    }

    // PF-GEO-04: 孤立游离节点
    var usedNodes = {};
    members.forEach(function (m) { usedNodes[m.a] = true; usedNodes[m.b] = true; });
    areas.forEach(function (a) { (a.nodes || []).forEach(function (nid) { usedNodes[nid] = true; }); });
    var orphanIds = nodes.filter(function (n) { return !usedNodes[n.id]; }).map(function (n) { return n.id; });
    if (orphanIds.length) {
      pushIssue({
        code: "PF-GEO-04", category: "geo", severity: "warning",
        title: "存在孤立游离节点（" + orphanIds.length + " 个）",
        summary: "未连接任何刚架构件的节点：#" + orphanIds.slice(0, 10).join(", #") + (orphanIds.length > 10 ? "…" : "") + "。",
        nodeIds: orphanIds,
        fixAction: "prune_orphan_nodes", fixLabel: "清理孤立点"
      });
    }

    // PF-GEO-05: T 形未打断连接
    var tHits = [], tNodeIds = [], tMemIds = [];
    var tTol = (ctx && isFinite(ctx.splitTol) && ctx.splitTol >= 0) ? Number(ctx.splitTol) : Math.max(tol, 0.01);
    members.forEach(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB || dist3(pA, pB) < 0.05) { return; }
      var mnX = Math.min(pA[0], pB[0]) - tTol, mxX = Math.max(pA[0], pB[0]) + tTol;
      var mnY = Math.min(pA[1], pB[1]) - tTol, mxY = Math.max(pA[1], pB[1]) + tTol;
      var mnZ = Math.min(pA[2], pB[2]) - tTol, mxZ = Math.max(pA[2], pB[2]) + tTol;
      for (var ni = 0; ni < nodes.length; ni++) {
        var nd = nodes[ni];
        if (nd.id === m.a || nd.id === m.b) { continue; }
        var p = nCoord[nd.id];
        if (p[0] < mnX || p[0] > mxX || p[1] < mnY || p[1] > mxY || p[2] < mnZ || p[2] > mxZ) { continue; }
        var ps = pointToSegment3D(p, pA, pB);
        if (ps.t > 0.01 && ps.t < 0.99 && ps.dist <= tTol) {
          tHits.push({ memberId: m.id, nodeId: nd.id, t: round3(ps.t) });
          tNodeIds.push(nd.id); tMemIds.push(m.id);
        }
      }
    });
    if (tHits.length) {
      pushIssue({
        code: "PF-GEO-05", category: "geo", severity: "error",
        title: "存在 T 形未打断连接（" + tHits.length + " 处）",
        summary: "节点落在刚架梁/柱内部但未打断杆件，传力路径断开：" +
          tHits.slice(0, 4).map(function (h) { return "节点#" + h.nodeId + "∈杆#" + h.memberId; }).join("、") + "。",
        nodeIds: tNodeIds, memberIds: tMemIds, details: tHits,
        fixAction: "split_t_intersections", fixLabel: "自动打断连接"
      });
    }

    // PF-GEO-06: 屋面坡度超出 GB 51022 §3.2.1 常用范围 (1/20 ~ 1/8, 极限提示 < 0.04 或 > 0.20)
    if (pInfo.rafterCount > 0 && pInfo.avgSlope > 0) {
      if (pInfo.avgSlope < 0.04) {
        pushIssue({
          code: "PF-GEO-06", category: "geo", severity: "warning",
          title: "屋面坡度偏缓（i=" + round3(pInfo.avgSlope) + "，" + pInfo.slopeDeg + "°）",
          summary: "GB 51022-2015 §3.2.1 推荐门式刚架屋面坡度取 1/20~1/8（5%~12.5%）。坡度 < 4% 不利于屋面排水与防积水，建议核实。"
        });
      } else if (pInfo.avgSlope > 0.20) {
        pushIssue({
          code: "PF-GEO-06", category: "geo", severity: "warning",
          title: "屋面坡度偏陡（i=" + round3(pInfo.avgSlope) + "，" + pInfo.slopeDeg + "°）",
          summary: "GB 51022-2015 §3.2.1 推荐门式刚架屋面坡度取 1/20~1/8（5%~12.5%）。坡度 > 20% 时需注意屋面正风压、水平推力及 GB 50009 雪载坡度折减系数。"
        });
      }
    }

    // PF-GEO-07: 门刚适用跨度/檐高/总宽核查 (GB 51022 §1.0.2 / §3.2)
    var scopeNotes = [];
    if (pInfo.maxSpan > 36.0) { scopeNotes.push("最大单跨 " + pInfo.maxSpan + "m > 36m"); }
    if (pInfo.maxEaveH > 18.0) { scopeNotes.push("檐口高度 " + pInfo.maxEaveH + "m > 18m"); }
    if (pInfo.totalSpan > 60.0) { scopeNotes.push("刚架总宽 " + pInfo.totalSpan + "m > 60m（建议核查温度伸缩缝或纵向水平支撑）"); }
    if (scopeNotes.length) {
      pushIssue({
        code: "PF-GEO-07", category: "geo", severity: "info",
        title: "门式刚架几何尺度超出常规轻钢范围",
        summary: scopeNotes.join("；") + "。GB 51022-2015 主要适用于常规单层轻型房屋钢结构，大跨/超高刚架请结合 GB 50017 复核。"
      });
    }

    // PF-GEO-08: 变截面斜梁大/小端方向核查（近柱节点应接大端）
    var colTopSet = {};
    pInfo.outerCols.concat(pInfo.innerCols).forEach(function (c) {
      var topNid = c.pA[2] >= c.pB[2] ? c.m.a : c.m.b;
      colTopSet[topNid] = true;
    });
    var badTaperRafters = [], badTaperRafterLines = [];
    pInfo.rafters.forEach(function (r) {
      if (!isTaperedSection(r.sec)) { return; }
      var hA = num(r.sec.h, 0), hB = num(r.sec.hEnd, 0);
      var aAtCol = !!colTopSet[r.m.a], bAtCol = !!colTopSet[r.m.b];
      if (aAtCol && !bAtCol && hA < hB * 0.95) {
        badTaperRafters.push(r.id);
        badTaperRafterLines.push("斜梁#" + r.id + "：接柱顶端 h=" + Math.round(hA * 1000) + "mm < 跨中端 h=" + Math.round(hB * 1000) + "mm（疑似大/小端倒置）");
      } else if (bAtCol && !aAtCol && hB < hA * 0.95) {
        badTaperRafters.push(r.id);
        badTaperRafterLines.push("斜梁#" + r.id + "：接柱顶端 h=" + Math.round(hB * 1000) + "mm < 跨中端 h=" + Math.round(hA * 1000) + "mm（疑似大/小端倒置）");
      }
    });
    if (badTaperRafters.length) {
      pushIssue({
        code: "PF-GEO-08", category: "geo", severity: "warning",
        title: "变截面斜梁近柱大/小端疑似倒置（" + badTaperRafters.length + " 根）",
        summary: "门式刚架檐口负弯矩最大，近柱变截面斜梁通常应大端接柱顶、小端指向跨中。请核实以下斜梁起终点方向。",
        lines: badTaperRafterLines.slice(0, 6),
        memberIds: badTaperRafters
      });
    }

    // PF-GEO-09: 铰接柱脚变截面钢柱大/小端方向核查（柱脚应小端、柱顶应大端）
    var badTaperCols = [], badTaperColLines = [];
    pInfo.outerCols.concat(pInfo.innerCols).forEach(function (c) {
      if (!isTaperedSection(c.sec)) { return; }
      var botIsA = c.pA[2] <= c.pB[2];
      var botNid = botIsA ? c.m.a : c.m.b;
      var botBC = nMap[botNid] ? normBC(nMap[botNid].bc) : {};
      if (botBC.ry) { return; } // 刚接柱脚允许柱脚大端
      var hBot = botIsA ? num(c.sec.h, 0) : num(c.sec.hEnd, 0);
      var hTop = botIsA ? num(c.sec.hEnd, 0) : num(c.sec.h, 0);
      if (hBot > hTop * 1.05) {
        badTaperCols.push(c.id);
        badTaperColLines.push("钢柱#" + c.id + "：铰接柱脚 h=" + Math.round(hBot * 1000) + "mm > 柱顶 h=" + Math.round(hTop * 1000) + "mm（疑似倒置）");
      }
    });
    if (badTaperCols.length) {
      pushIssue({
        code: "PF-GEO-09", category: "geo", severity: "warning",
        title: "铰接柱脚变截面钢柱疑似上下倒置（" + badTaperCols.length + " 根）",
        summary: "铰接柱脚弯矩为 0、柱顶檐口弯矩最大，变截面钢柱一般应下小上大（hBot < hTop）。请核查截面起终点顺序。",
        lines: badTaperColLines.slice(0, 6),
        memberIds: badTaperCols
      });
    }

    /* ---------- 2. 门刚边界与机构稳定 (PF-BC-01 ~ PF-BC-07) ---------- */

    // PF-BC-01: 柱脚支座缺失 / 整体约束不足
    var supCount = 0, dofCount = 0, hasUx = false, hasUy = false, hasUz = false, hasRot = false, supPts = [];
    nodes.forEach(function (n) {
      var b = normBC(n.bc);
      if (hasAnyBC(b, is3D)) {
        supCount++; supPts.push(nCoord[n.id]);
        if (b.ux) { hasUx = true; dofCount++; }
        if (b.uz) { hasUz = true; dofCount++; }
        if (b.ry) { hasRot = true; dofCount++; }
        if (is3D) {
          if (b.uy) { hasUy = true; dofCount++; }
          if (b.rx) { hasRot = true; dofCount++; }
          if (b.rz) { hasRot = true; dofCount++; }
        }
      }
    });
    var minDof = is3D ? 6 : 3;
    if (nodes.length > 0 && (supCount === 0 || dofCount < minDof || !hasUx || !hasUz || (is3D && !hasUy))) {
      var bcReasons = [];
      if (supCount === 0) { bcReasons.push("全模型无任何柱脚支座约束"); }
      else {
        if (dofCount < minDof) { bcReasons.push("有效约束自由度仅 " + dofCount + " 个（" + (is3D ? "3D 至少需 6 个" : "2D 至少需 3 个") + "）"); }
        if (!hasUx) { bcReasons.push("缺少 X 向平动约束"); }
        if (!hasUz) { bcReasons.push("缺少 Z 向竖向约束"); }
        if (is3D && !hasUy) { bcReasons.push("缺少 Y 向纵向约束"); }
      }
      pushIssue({
        code: "PF-BC-01", category: "bc", severity: "error",
        title: "柱脚支座约束不足，存在刚体位移机构",
        summary: bcReasons.join("；") + "。请为门式刚架柱脚节点设置铰接或刚接支座。",
        nodeIds: modelStats.connections.supportGroups.reduce(function (acc, g) { return acc.concat(g.nodeIds); }, [])
      });
    } else if (is3D && supPts.length >= 2 && !hasRot) {
      var p0 = supPts[0], p1 = null;
      for (var k = 1; k < supPts.length; k++) {
        if (dist3(p0, supPts[k]) > 1e-4) { p1 = supPts[k]; break; }
      }
      if (p1 && supPts.every(function (p) { return pointToSegment3D(p, p0, p1).dist < 1e-3; })) {
        pushIssue({
          code: "PF-BC-01", category: "bc", severity: "error",
          title: "3D 铰接柱脚全部共线，绕支座轴转动失稳",
          summary: "所有支座位于同一直线且无转动约束，结构将绕该直线自由翻转。",
          nodeIds: modelStats.connections.supportGroups.reduce(function (acc, g) { return acc.concat(g.nodeIds); }, [])
        });
      }
    }

    // PF-BC-02: 柱脚支座不在同一标高
    if (modelStats.connections.supportGroups.length > 1) {
      var sgs = modelStats.connections.supportGroups;
      var zMinS = sgs[0].z, zMaxS = sgs[sgs.length - 1].z;
      var zListTxt = sgs.map(function (dd) { return dd.z.toFixed(2) + "m(" + dd.count + "点)"; }).join(" / ");
      pushIssue({
        id: "multi_base_elev",
        code: "PF-BC-02", category: "bc", severity: "warning",
        title: "柱脚支座不在同一标高（" + sgs.length + " 个标高）",
        summary: "共 " + modelStats.connections.supportCount + " 个柱脚分布在 " + sgs.length + " 个标高：" + zListTxt + "，最大高差 " + (zMaxS - zMinS).toFixed(2) + "m。请核实是否为台阶基础或高低跨。",
        fingerprint: "multi_base:" + sgs.map(function (dd) { return dd.z.toFixed(3) + ":" + dd.count; }).join("|"),
        nodeIds: sgs.reduce(function (acc, g) { return acc.concat(g.nodeIds); }, []),
        details: sgs
      });
    }

    // PF-BC-03: 局部机构 / 铰接超释放（排除合法摇摆柱，并检验全柱铰接无抗侧机构）
    var nodeMemInc = {}, nodeHasArea = {};
    areas.forEach(function (a) { (a.nodes || []).forEach(function (nid) { nodeHasArea[nid] = true; }); });
    members.forEach(function (m) {
      var rel = memReleases[m.id] || {};
      (nodeMemInc[m.a] = nodeMemInc[m.a] || []).push({ mid: m.id, released: !!rel.startM, role: pInfo.roleByMem[m.id] });
      (nodeMemInc[m.b] = nodeMemInc[m.b] || []).push({ mid: m.id, released: !!rel.endM, role: pInfo.roleByMem[m.id] });
    });
    var hingeMechNodes = [], hingeMechMems = [];
    nodes.forEach(function (n) {
      var inc = nodeMemInc[n.id];
      if (!inc || inc.length === 0 || nodeHasArea[n.id]) { return; }
      var b = normBC(n.bc);
      var rotFixed = is3D ? (b.rx && b.ry && b.rz) : b.ry;
      if (!rotFixed && inc.length >= 2 && inc.every(function (x) { return x.released; })) {
        hingeMechNodes.push(n.id);
        inc.forEach(function (x) { hingeMechMems.push(x.mid); });
      }
    });
    var cantHingeMems = [];
    members.forEach(function (m) {
      var rel = memReleases[m.id];
      if (!rel || (!rel.startM && !rel.endM)) { return; }
      var degA = (nodeMemInc[m.a] ? nodeMemInc[m.a].length : 0) + (nodeHasArea[m.a] ? 2 : 0);
      var degB = (nodeMemInc[m.b] ? nodeMemInc[m.b].length : 0) + (nodeHasArea[m.b] ? 2 : 0);
      var supA = hasAnyBC(nMap[m.a] && nMap[m.a].bc, is3D);
      var supB = hasAnyBC(nMap[m.b] && nMap[m.b].bc, is3D);
      if ((degB === 1 && !supB && rel.startM) || (degA === 1 && !supA && rel.endM)) {
        cantHingeMems.push(m.id);
      }
    });
    var rigidFrameCols = pInfo.outerCols.concat(pInfo.innerCols);
    var allLateralFree = false;
    if (pInfo.colCount > 0 && rigidFrameCols.length === 0) {
      allLateralFree = true;
    } else if (rigidFrameCols.length > 0 && pInfo.fixedBaseCount === 0) {
      // 检查所有抗侧柱柱顶是否全部铰接释放
      var everyTopReleased = rigidFrameCols.every(function (c) {
        var botIsA = c.pA[2] <= c.pB[2];
        return botIsA ? c.relB : c.relA;
      });
      if (everyTopReleased) { allLateralFree = true; }
    }
    if (hingeMechNodes.length || cantHingeMems.length || allLateralFree) {
      var partsP3 = [];
      if (hingeMechNodes.length) { partsP3.push("节点 #" + hingeMechNodes.slice(0, 6).join(", #") + " 相连杆端全部弯矩铰接，局部转动刚度奇异"); }
      if (cantHingeMems.length) { partsP3.push("悬臂构件 #" + cantHingeMems.slice(0, 6).join(", #") + " 根部铰接，形成几何可变机构"); }
      if (allLateralFree) { partsP3.push("全部刚架柱脚与柱顶均为铰接（或全为摇摆柱），刚架平面内丧失抗侧刚度"); }
      pushIssue({
        code: "PF-BC-03", category: "bc", severity: "error",
        title: "存在铰接超释放 / 刚架机构失稳风险",
        summary: partsP3.join("；") + "。",
        nodeIds: hingeMechNodes,
        memberIds: hingeMechMems.concat(cantHingeMems)
      });
    }

    // PF-BC-04: 孤立子结构
    var adj = {};
    nodes.forEach(function (n) { if (usedNodes[n.id]) { adj[n.id] = []; } });
    members.forEach(function (m) {
      if (adj[m.a] && adj[m.b]) { adj[m.a].push(m.b); adj[m.b].push(m.a); }
    });
    areas.forEach(function (a) {
      var ns = a.nodes || [];
      for (var ak = 0; ak < ns.length; ak++) {
        var u = ns[ak], v = ns[(ak + 1) % ns.length];
        if (adj[u] && adj[v]) { adj[u].push(v); adj[v].push(u); }
      }
    });
    var vis = {}, comps = [];
    Object.keys(adj).forEach(function (kk) {
      var nid = Number(kk);
      if (vis[nid]) { return; }
      var q = [nid], comp = [], hasSup = false;
      vis[nid] = true;
      while (q.length) {
        var cur = q.shift(); comp.push(cur);
        if (nMap[cur] && hasAnyBC(nMap[cur].bc, is3D)) { hasSup = true; }
        (adj[cur] || []).forEach(function (nb) { if (!vis[nb]) { vis[nb] = true; q.push(nb); } });
      }
      comps.push({ nodes: comp, hasSup: hasSup });
    });
    if (comps.length > 1) {
      var floating = comps.filter(function (c) { return !c.hasSup; });
      if (floating.length) {
        var flNodes = floating.reduce(function (a, c) { return a.concat(c.nodes); }, []);
        pushIssue({
          code: "PF-BC-04", category: "bc", severity: "error",
          title: "存在无支座的孤立子结构（" + floating.length + " 块，共 " + flNodes.length + " 节点）",
          summary: "该部分构件与主刚架断开且无任何支座约束，必然导致求解奇异。",
          nodeIds: flNodes
        });
      } else {
        pushIssue({
          code: "PF-BC-04", category: "bc", severity: "info",
          title: "模型包含 " + comps.length + " 个互不相连的独立刚架子结构",
          summary: "各子结构均有柱脚支座，如为分缝独立厂房属正常，否则请检查连接是否断开。"
        });
      }
    }

    // PF-BC-05: 静力求解奇异 / 极大位移
    if (ctx.ana && ctx.ana.deferred) {
      pushIssue({
        code: "PF-BC-05", category: "bc", severity: "info",
        title: "模型超自动求解规模，尚未执行静力计算",
        summary: "请手动点击「静力计算（内置）」或「⚡ 全过程」完成计算。"
      });
    } else if (ctx.ana) {
      var ana = ctx.ana;
      var hasNaN = Array.isArray(ana.u) && ana.u.some(function (v) { return !isFinite(v); });
      if (ana.ok === false || ana.singular || hasNaN) {
        pushIssue({
          code: "PF-BC-05", category: "bc", severity: "error",
          title: "门式刚架静力求解奇异或未收敛",
          summary: (ana.error || "刚度矩阵奇异（存在机构或未约束自由度），请优先处理上方几何/柱脚支座错误。")
        });
      } else if (Array.isArray(ana.u) && ana.u.length && Array.isArray(ana.all) && ana.all.length) {
        var stride = ana.u.length >= ana.all.length * 6 - 1 ? 6 : 3;
        var maxDisp = 0, maxIdx = -1;
        for (var ui = 0; ui < ana.all.length; ui++) {
          var ux = ana.u[stride * ui] || 0;
          var uy = stride === 6 ? (ana.u[stride * ui + 1] || 0) : 0;
          var uz = stride === 6 ? (ana.u[stride * ui + 2] || 0) : (ana.u[stride * ui + 1] || 0);
          var dm = Math.hypot(ux, uy, uz);
          if (dm > maxDisp) { maxDisp = dm; maxIdx = ui; }
        }
        var scaleDim = Math.max(1, pInfo.totalSpan, pInfo.ridgeH, is3D ? (pInfo.maxY - pInfo.minY) : 0);
        if (maxDisp > Math.max(0.5, scaleDim * 0.05)) {
          var nidPeak = null;
          if (ana.nodes && ana.idx) {
            for (var pk = 0; pk < ana.nodes.length; pk++) {
              if (ana.idx[ana.nodes[pk].id] === maxIdx) { nidPeak = ana.nodes[pk].id; break; }
            }
          }
          pushIssue({
            code: "PF-BC-05", category: "bc", severity: "warning",
            title: "计算位移异常偏大（最大 " + round2(maxDisp * 1000) + " mm）",
            summary: "最大位移超过刚架特征尺度的 1/20，请核查荷载单位、钢材弹性模量 E 或柱脚/斜梁铰接设置。",
            nodeIds: nidPeak != null ? [nidPeak] : []
          });
        }
      }
    }

    // PF-BC-06: 3D 门刚柱间支撑与系杆完整性
    if (is3D && pInfo.baysY >= 2) {
      var missBr = [];
      if (pInfo.braceCount === 0) { missBr.push("未检测到柱间交叉支撑"); }
      if (pInfo.tieCount === 0) { missBr.push("未检测到檐口/屋脊纵向系杆"); }
      if (missBr.length) {
        pushIssue({
          code: "PF-BC-06", category: "bc", severity: "warning",
          title: "3D 门刚缺少纵向抗侧体系（" + missBr.join("、") + "）",
          summary: "GB 51022-2015 第 4.5 节要求多开间门式刚架设置柱间支撑及檐口/屋脊系杆以保证纵向稳定与传递风/地震力。"
        });
      }
    }

    // PF-BC-07: 摇摆柱比例核查
    if (pInfo.rockerCount > 0 && pInfo.colCount > 0) {
      var rockerPct = round2(pInfo.rockerCount / pInfo.colCount * 100);
      if (rockerPct >= 50 && rigidFrameCols.length > 0) {
        pushIssue({
          code: "PF-BC-07", category: "bc", severity: "warning",
          title: "摇摆柱占比较高（" + pInfo.rockerCount + "/" + pInfo.colCount + " 根，" + rockerPct + "%）",
          summary: "摇摆柱不提供抗侧刚度，需由刚架边柱共同承担其二阶效应负担；请优先采用 GB 51022 附录 A.0.8、屈曲模态法或直接分析法验算抗侧柱稳定。",
          memberIds: pInfo.rockerCols.map(function (c) { return c.id; })
        });
      }
    }

    /* ---------- 3. 门刚截面、板件宽厚比与材料 (PF-PROP-01 ~ PF-PROP-07) ---------- */

    var badPropMems = [], matSecMismatch = [], matSecLines = [];
    var taperWarnMems = [], taperWarnLines = [];
    var localErrMems = [], localErrLines = [], localInfoMems = [], localInfoLines = [];
    var thinPlateMems = [], thinPlateLines = [];
    var oddSteelMems = [], eccWarnMems = [];

    members.forEach(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB) { return; }
      var L = dist3(pA, pB);
      var sec = memSec[m.id], mat = memMat[m.id];
      var role = pInfo.roleByMem[m.id] || "rafter";
      var isMain = (role === "colOuter" || role === "colInner" || role === "rafter");

      // PF-PROP-01: 非法截面或材料
      var secOk = true, matOk = true;
      if (sec) {
        var h0 = num(sec.h, 0), h1 = num(sec.hEnd, h0);
        if (sec.type === "rect" && (!(num(sec.b) > 0) || !(h0 > 0) || (sec.hEnd != null && !(h1 > 0)))) { secOk = false; }
        else if (sec.type === "circle" && !(num(sec.d) > 0)) { secOk = false; }
        else if (sec.type === "I" && (!(h0 > 0) || !(num(sec.b) > 0) || !(num(sec.tw) > 0) || !(num(sec.tf) > 0) || 2 * num(sec.tf) >= h0 || (sec.hEnd != null && 2 * num(sec.tf) >= h1) || num(sec.tw) >= num(sec.b))) { secOk = false; }
        else if (sec.type === "box" && (!(h0 > 0) || !(num(sec.b) > 0) || !(num(sec.tw || sec.t) > 0) || !(num(sec.tf || sec.t) > 0) || 2 * num(sec.tf || sec.t) >= h0 || 2 * num(sec.tw || sec.t) >= num(sec.b))) { secOk = false; }
        else if (sec.type === "pipe" && (!(num(sec.d) > 0) || !(num(sec.t) > 0) || 2 * num(sec.t) >= num(sec.d))) { secOk = false; }
      }
      if (mat && (!(num(mat.E) > 0) || !(num(mat.nu, 0.3) > 0 && num(mat.nu, 0.3) < 0.5))) { matOk = false; }
      if (!secOk || !matOk) { badPropMems.push(m.id); return; }

      // PF-PROP-02: 材料与截面类型匹配（门刚要求钢材+钢截面）
      if (mat && mat.label) {
        var lblM = String(mat.label).trim().toUpperCase();
        var isConc = /^C\d/.test(lblM) || /混凝土|CONC/.test(lblM);
        var isSt = isSteelLabel(lblM);
        if (isConc) {
          matSecMismatch.push(m.id);
          matSecLines.push("杆#" + m.id + "（" + (PORTAL_ROLE_META[role] ? PORTAL_ROLE_META[role].label : role) + "）：误用了混凝土材料 " + mat.label);
        } else if (isSt && sec && (sec.type === "rect" || sec.type === "circle")) {
          matSecMismatch.push(m.id);
          matSecLines.push("杆#" + m.id + "：使用了实心截面 " + sectionLabel(sec) + "（钢门刚宜用 H型/箱型/圆管）");
        } else if (!isSt) {
          oddSteelMems.push(m.id);
        }
      }

      // PF-PROP-03: 变截面楔形坡度
      if (sec && isTaperedSection(sec) && L > 0.2) {
        var taperSlope = Math.abs(num(sec.hEnd, 0) - num(sec.h, 0)) / L;
        if (taperSlope > 1 / 6) {
          taperWarnMems.push(m.id);
          taperWarnLines.push("杆#" + m.id + " " + sectionLabel(sec) + "：楔形斜率=" + round3(taperSlope) + "（> 1/6 ≈ 0.167）");
        }
      }

      // PF-PROP-04 & PF-PROP-05: 板件宽厚比预检与最小板厚
      if (sec && (sec.type === "I" || sec.type === "H")) {
        var fy = steelYieldMPa(mat);
        var ek = Math.sqrt(235 / fy);
        var hMaxI = Math.max(num(sec.h, 0), num(sec.hEnd, 0));
        var twI = num(sec.tw, 0), tfI = num(sec.tf, 0), bI = num(sec.b, 0);
        var hwI = Math.max(0, hMaxI - 2 * tfI);
        var hwTw = twI > 1e-6 ? (hwI / twI) : 0;
        var b1Tf = tfI > 1e-6 ? ((bI - twI) * 0.5 / tfI) : 0;
        var limWebPost = 250 * ek;
        var limWebNoStiff = 80 * ek;
        var limFlg = 15 * ek;
        if (hwTw > limWebPost) {
          localErrMems.push(m.id);
          localErrLines.push("杆#" + m.id + "：腹板 hw/tw=" + round2(hwTw) + " > 250εk(" + round2(limWebPost) + ")，超过屈曲后强度上限");
        } else if (hwTw > limWebNoStiff) {
          localInfoMems.push(m.id);
          localInfoLines.push("杆#" + m.id + "：腹板 hw/tw=" + round2(hwTw) + "（80εk=" + round2(limWebNoStiff) + " ~ 250εk=" + round2(limWebPost) + "），设计需计入屈曲后强度或设横向加劲肋");
        }
        if (b1Tf > limFlg) {
          localErrMems.push(m.id);
          localErrLines.push("杆#" + m.id + "：翼缘 b1/tf=" + round2(b1Tf) + " > 15εk(" + round2(limFlg) + ")，局部易失稳");
        }
        if (isMain && (twI < 0.00395 || tfI < 0.00595)) {
          thinPlateMems.push(m.id);
          thinPlateLines.push("杆#" + m.id + "：tw=" + round2(twI * 1000) + "mm / tf=" + round2(tfI * 1000) + "mm（主刚架宜 tw≥4mm, tf≥6mm）");
        }
      } else if (sec && sec.type === "pipe") {
        if (num(sec.t, 0) < 0.00295) {
          thinPlateMems.push(m.id);
          thinPlateLines.push("杆#" + m.id + "：圆管壁厚 t=" + round2(num(sec.t, 0) * 1000) + "mm < 3mm");
        }
      } else if (sec && sec.type === "box") {
        var twB = num(sec.tw || sec.t, 0), tfB = num(sec.tf || sec.t, twB);
        if (isMain && (twB < 0.00395 || tfB < 0.00595)) {
          thinPlateMems.push(m.id);
          thinPlateLines.push("杆#" + m.id + "：箱型壁厚 " + round2(twB * 1000) + "/" + round2(tfB * 1000) + "mm 偏薄");
        }
      }

      // PF-PROP-07: 刚性偏心
      var ecc = memEcc[m.id];
      if (ecc) {
        var eMag = Math.max(
          Math.hypot(num(ecc.dxA), num(ecc.dyA), num(ecc.dzA)),
          Math.hypot(num(ecc.dxB), num(ecc.dyB), num(ecc.dzB))
        );
        if (eMag > Math.max(0.5, 0.6 * sectionMaxDim(sec))) { eccWarnMems.push(m.id); }
      }
    });

    // 相邻斜梁分段突变 > 2.0 倍核查（归入 PF-PROP-03）
    var raftersByNode = {};
    pInfo.rafters.forEach(function (r) {
      if (!r.sec) { return; }
      (raftersByNode[r.m.a] = raftersByNode[r.m.a] || []).push({ r: r, hAtNode: num(r.sec.h, 0) });
      (raftersByNode[r.m.b] = raftersByNode[r.m.b] || []).push({ r: r, hAtNode: num(r.sec.hEnd, num(r.sec.h, 0)) });
    });
    Object.keys(raftersByNode).forEach(function (nid) {
      var listR = raftersByNode[nid];
      if (listR.length === 2) {
        var h1 = listR[0].hAtNode, h2 = listR[1].hAtNode;
        if (h1 > 1e-4 && h2 > 1e-4 && Math.max(h1, h2) / Math.min(h1, h2) > 2.0) {
          taperWarnMems.push(listR[0].r.id, listR[1].r.id);
          taperWarnLines.push("节点#" + nid + " 处相邻斜梁截高突变：" + Math.round(h1 * 1000) + "mm ↔ " + Math.round(h2 * 1000) + "mm");
        }
      }
    });

    if (badPropMems.length) {
      pushIssue({
        code: "PF-PROP-01", category: "prop", severity: "error",
        title: "存在非法截面尺寸或材料参数（" + badPropMems.length + " 根）",
        summary: "检测到截面尺寸 ≤ 0、H型钢翼缘/腹板重叠、变截面小端越界或 E/ν 非法，请在属性面板修正。",
        memberIds: badPropMems
      });
    }
    if (matSecMismatch.length) {
      pushIssue({
        code: "PF-PROP-02", category: "prop", severity: "warning",
        title: "门刚材料与截面类型不匹配（" + uniq(matSecMismatch).length + " 根）",
        summary: "门式刚架主构件应采用钢材与 H型/箱型/圆管截面，防止误配混凝土或实心矩形。",
        lines: matSecLines.slice(0, 6),
        memberIds: matSecMismatch
      });
    }
    if (taperWarnMems.length) {
      pushIssue({
        code: "PF-PROP-03", category: "prop", severity: "warning",
        title: "变截面楔形坡度过大或相邻段突变（" + uniq(taperWarnMems).length + " 根）",
        summary: "腹板高变化斜率超过 1/6 或节点处相邻斜梁高度突变 > 2.0 倍，易引发局部应力集中。",
        lines: taperWarnLines.slice(0, 6),
        memberIds: taperWarnMems
      });
    }
    if (localErrMems.length) {
      pushIssue({
        code: "PF-PROP-04", category: "prop", severity: "warning",
        title: "板件宽厚比超过 GB 51022 限值（" + uniq(localErrMems).length + " 根）",
        summary: "腹板高厚比 > 250εk 或翼缘宽厚比 > 15εk，请加厚腹板/翼缘或增设纵向加劲肋。",
        lines: localErrLines.slice(0, 6),
        memberIds: localErrMems
      });
    }
    if (localInfoMems.length) {
      pushIssue({
        code: "PF-PROP-04", category: "prop", severity: "info",
        title: "细长腹板提示：需考虑屈曲后强度或加劲肋（" + uniq(localInfoMems).length + " 根）",
        summary: "GB 51022-2015 §7.1.1：腹板 hw/tw 介于 80εk~250εk 属轻钢门刚常见范围，设计阶段须计入有效宽度并核查横向加劲肋。",
        lines: localInfoLines.slice(0, 5),
        memberIds: localInfoMems
      });
    }
    if (thinPlateMems.length) {
      pushIssue({
        code: "PF-PROP-05", category: "prop", severity: "warning",
        title: "钢构件板厚偏薄预警（" + uniq(thinPlateMems).length + " 根）",
        summary: "焊接 H 型主刚架腹板宜 ≥ 4mm、翼缘宜 ≥ 6mm，支撑/系杆管壁宜 ≥ 3mm，请核查防腐与焊接变形。",
        lines: thinPlateLines.slice(0, 6),
        memberIds: thinPlateMems
      });
    }
    if (oddSteelMems.length) {
      pushIssue({
        code: "PF-PROP-06", category: "prop", severity: "warning",
        title: "检测到非常规钢材牌号（" + uniq(oddSteelMems).length + " 根）",
        summary: "未匹配常见国标结构钢（Q235/Q345/Q355/Q390/Q420/Q460），请确认材料强度与 εk 取值。",
        memberIds: oddSteelMems
      });
    }
    if (eccWarnMems.length) {
      pushIssue({
        code: "PF-PROP-07", category: "prop", severity: "warning",
        title: "杆件刚性偏心量过大（" + eccWarnMems.length + " 根）",
        summary: "刚性偏心超过 0.5m 或截面最大尺寸的 60%，易引发附加弯矩失真。",
        memberIds: eccWarnMems
      });
    }

    /* ---------- 4. 门刚荷载、风雪方向与组合 (PF-LOAD-01 ~ PF-LOAD-10) ---------- */

    var csMap = loadStats.caseSummary || {};
    var totalLoadItems = 0;
    PORTAL_CASE_IDS.forEach(function (cid) { if (csMap[cid]) { totalLoadItems += csMap[cid].items; } });
    var hasSW = !!(D.autoSelfWeight && members.length > 0);
    if (totalLoadItems === 0 && !hasSW) {
      pushIssue({
        code: "PF-LOAD-01", category: "load", severity: "error",
        title: "全模型无任何荷载且未开启构件自重",
        summary: "D/L/WxL/WxR/S1~S4/Ex/Ey 工况下均无荷载且未计自重，计算结果将全为零。",
        fixAction: "enable_self_weight", fixLabel: "开启构件自重"
      });
    } else if ((!csMap.D || csMap.D.items === 0) && !hasSW) {
      pushIssue({
        code: "PF-LOAD-01", category: "load", severity: "warning",
        title: "恒载工况 (D) 为空且未开启构件自重",
        summary: "建议开启构件自重或补充屋面附加恒载输入。",
        fixAction: "enable_self_weight", fixLabel: "开启构件自重"
      });
    }

    // PF-LOAD-02: 屋面活载 L 与雪载 S1~S4 同时为空
    var hasL = !!(csMap.L && csMap.L.items > 0);
    var activeSnowIds = SNOW_CASE_IDS.filter(function (cid) { return csMap[cid] && csMap[cid].items > 0; });
    if (!hasL && activeSnowIds.length === 0 && pInfo.rafterCount > 0) {
      pushIssue({
        code: "PF-LOAD-02", category: "load", severity: "warning",
        title: "屋面活载 (L) 与雪荷载 (S1~S4) 同时为空",
        summary: "轻型门式刚架应至少输入屋面活荷载或积雪荷载。"
      });
    }

    // PF-LOAD-03: 缺少风荷载工况
    var hasWxL = !!(csMap.WxL && csMap.WxL.items > 0);
    var hasWxR = !!(csMap.WxR && csMap.WxR.items > 0);
    var hasStdW = !!((csMap.Wx && csMap.Wx.items > 0) || (csMap.Wy && csMap.Wy.items > 0));
    if (!hasWxL && !hasWxR && !hasStdW && pInfo.colCount > 0) {
      pushIssue({
        code: "PF-LOAD-03", category: "load", severity: "warning",
        title: "门式刚架缺少风荷载工况",
        summary: "未检测到定向风 (WxL/WxR) 或常规风 (Wx/Wy)。轻钢屋面自重轻，风吸上拔往往是斜梁与柱脚锚栓的控制工况！"
      });
    }

    // PF-LOAD-04: 定向风荷载方向与对称性核查
    var windDirLines = [];
    if (hasWxL !== hasWxR) {
      windDirLines.push("仅输入了单向定向风（" + (hasWxL ? "WxL 缺 WxR" : "WxR 缺 WxL") + "），建议左右风成对输入以防漏包络");
    }
    if (hasWxL) {
      if (csMap.WxL.fx < -1e-2) { windDirLines.push("左风 WxL 水平合力 Fx=" + round2(csMap.WxL.fx) + " kN（应指向 +X 为正）"); }
      if (csMap.WxL.fz < -1e-2) { windDirLines.push("左风 WxL 屋面竖向合力 Fz=" + round2(csMap.WxL.fz) + " kN（向下，疑似风吸力符号反向）"); }
    }
    if (hasWxR) {
      if (csMap.WxR.fx > 1e-2) { windDirLines.push("右风 WxR 水平合力 Fx=" + round2(csMap.WxR.fx) + " kN（应指向 -X 为负）"); }
      if (csMap.WxR.fz < -1e-2) { windDirLines.push("右风 WxR 屋面竖向合力 Fz=" + round2(csMap.WxR.fz) + " kN（向下，疑似风吸力符号反向）"); }
    }
    if (windDirLines.length) {
      pushIssue({
        code: "PF-LOAD-04", category: "load", severity: "warning",
        title: "定向风荷载方向或对称性异常（" + windDirLines.length + " 项）",
        summary: "请核查左风 WxL / 右风 WxR 的迎/背风墙体型系数与屋面风吸力正负号。",
        lines: windDirLines
      });
    }

    // PF-LOAD-05: 重力/雪荷载方向疑似反向
    var gravCasesChk = ["D", "L", "S1", "S2", "S3", "S4"];
    var dirWarnMems = [];
    gravCasesChk.forEach(function (cid) {
      var b = store[cid];
      if (!b || !b.memLoads) { return; }
      Object.keys(b.memLoads).forEach(function (mid) {
        var m = members.find(function (x) { return String(x.id) === String(mid); });
        if (!m || pInfo.roleByMem[m.id] !== "rafter") { return; }
        (b.memLoads[mid] || []).forEach(function (ld) {
          if (!ld || ld._selfWeight) { return; }
          if (ld.type === "udl" && num(ld.q) > 0.05) { dirWarnMems.push(m.id); }
          else if (ld.type === "trap" && (num(ld.q1) > 0.05 || num(ld.q2) > 0.05)) { dirWarnMems.push(m.id); }
          else if (ld.type === "point" && num(ld.P) > 0.5) { dirWarnMems.push(m.id); }
        });
      });
    });
    if (dirWarnMems.length) {
      pushIssue({
        code: "PF-LOAD-05", category: "load", severity: "warning",
        title: "重力/雪荷载工况下屋面斜梁存在向上荷载（" + uniq(dirWarnMems).length + " 根）",
        summary: "D/L/S1~S4 工况下屋面斜梁局部荷载为正值（向上），常规重力与雪载应为负值（向下）。",
        memberIds: dirWarnMems
      });
    }

    // PF-LOAD-06: 荷载量级极端超大（不误报斜梁坡度轴向补偿小节点力 < 0.1 kN）
    var magWarnMems = [], magWarnNodes = [];
    PORTAL_CASE_IDS.forEach(function (cid) {
      var b = store[cid];
      if (!b) { return; }
      Object.keys(b.memLoads || {}).forEach(function (mid) {
        (b.memLoads[mid] || []).forEach(function (ld) {
          if (!ld || ld._selfWeight) { return; }
          if (ld.type === "udl" && Math.abs(num(ld.q)) > 100) { magWarnMems.push(Number(mid)); }
          else if (ld.type === "trap" && Math.max(Math.abs(num(ld.q1)), Math.abs(num(ld.q2))) > 100) { magWarnMems.push(Number(mid)); }
          else if (ld.type === "point" && Math.abs(num(ld.P)) > 2000) { magWarnMems.push(Number(mid)); }
        });
      });
      Object.keys(b.nodeLoads || {}).forEach(function (nid) {
        var nl = b.nodeLoads[nid];
        if (nl && Math.max(Math.abs(num(nl.fx)), Math.abs(num(nl.fy)), Math.abs(num(nl.fz))) > 5000) {
          magWarnNodes.push(Number(nid));
        }
      });
    });
    if (magWarnMems.length || magWarnNodes.length) {
      pushIssue({
        code: "PF-LOAD-06", category: "load", severity: "warning",
        title: "门刚荷载量级异常超大（疑似单位 N/kN 误输）",
        summary: "检测到轻钢构件线载 > 100 kN/m 或节点力 > 5,000 kN，请核对输入单位是否为 kN。",
        memberIds: magWarnMems, nodeIds: magWarnNodes
      });
    }

    // PF-LOAD-07: 门刚组合完整性 / 互斥性 (L vs S1~S4) / 定向风不反号 / 防上拔组合
    if (Array.isArray(combos)) {
      var activeIdsP = PORTAL_CASE_IDS.filter(function (cid) {
        return (cid === "D" && hasSW) || (csMap[cid] && csMap[cid].items > 0);
      });
      var coveredP = {};
      var badMixLS = [], badNegDirW = [];
      var hasUpliftL = false, hasUpliftR = false, hasUpliftStd = false;
      combos.forEach(function (c) {
        if (!c || c.enabled === false) { return; }
        var f = c.factors || {};
        Object.keys(f).forEach(function (k) {
          if (Math.abs(num(f[k], 0)) > 1e-9) { coveredP[k.replace(/[+-]$/, "")] = true; }
        });
        var sInC = SNOW_CASE_IDS.filter(function (sk) { return Math.abs(num(f[sk], 0)) > 1e-9; });
        if (sInC.length > 1 || (Math.abs(num(f.L, 0)) > 1e-9 && sInC.length > 0)) {
          badMixLS.push(c.name || c.id || "组合");
        }
        if ((Math.abs(num(f.CDL, 0)) > 1e-9 && Math.abs(num(f.CDR, 0)) > 1e-9) ||
            (Math.abs(num(f.CTL, 0)) > 1e-9 && Math.abs(num(f.CTR, 0)) > 1e-9)) {
          badMixLS.push((c.name || c.id || "组合") + "(吊车方向冲突)");
        }
        if (num(f.WxL, 0) < -1e-9 || num(f.WxR, 0) < -1e-9) {
          badNegDirW.push(c.name || c.id || "组合");
        }
        if (c.category === "ULS" || !c.category) {
          var dF = num(f.D, 0);
          if (dF > 0 && dF <= 1.05 && num(f.WxL, 0) >= 1.35) { hasUpliftL = true; }
          if (dF > 0 && dF <= 1.05 && num(f.WxR, 0) >= 1.35) { hasUpliftR = true; }
          if (dF > 0 && dF <= 1.05 && Math.abs(num(f.Wx, 0)) >= 1.35) { hasUpliftStd = true; }
        }
      });
      var uncoveredP = activeIdsP.filter(function (cid) { return !coveredP[cid]; });
      var cbProblems = [];
      if (combos.length === 0) { cbProblems.push("荷载组合列表为空"); }
      else {
        if (uncoveredP.length) { cbProblems.push("活跃工况未被组合覆盖：" + uncoveredP.join(", ")); }
        if (badMixLS.length) { cbProblems.push("活载 L 与雪载 S1~S4 或多雪工况违反互斥原则（" + badMixLS.slice(0, 3).join("、") + "）"); }
        if (badNegDirW.length) { cbProblems.push("定向风 WxL/WxR 出现负系数反号（" + badNegDirW.slice(0, 3).join("、") + "）"); }
        if (hasWxL && !hasUpliftL) { cbProblems.push("缺少左风防上拔不利组合（1.0D + 1.5WxL）"); }
        if (hasWxR && !hasUpliftR) { cbProblems.push("缺少右风防上拔不利组合（1.0D + 1.5WxR）"); }
        if (!hasWxL && !hasWxR && csMap.Wx && csMap.Wx.items > 0 && !hasUpliftStd) { cbProblems.push("建议核查是否包含防风上拔组合（1.0D + 1.5Wx）"); }
      }
      if (cbProblems.length) {
        pushIssue({
          code: "PF-LOAD-07", category: "load", severity: "warning",
          title: "门刚荷载组合完整性/规范性待修正（" + cbProblems.length + " 项）",
          summary: cbProblems.join("；") + "。",
          lines: cbProblems,
          fixAction: "reset_combos", fixLabel: "按规范重置组合"
        });
      }
    }

    // PF-LOAD-08: 多跨天沟双坡缺少谷线堆积雪 (S4)
    if (pInfo.hasValley && activeSnowIds.length > 0 && activeSnowIds.indexOf("S4") < 0) {
      pushIssue({
        code: "PF-LOAD-08", category: "load", severity: "warning",
        title: "多跨带天沟屋面缺少谷线堆积雪荷载 (S4)",
        summary: "检测到内部天沟/谷线节点（" + pInfo.valleyNodeIds.length + " 处）且已输入雪荷载，建议按 GB 50009 表7.2.1 补充谷线梯形堆积雪工况 S4。",
        nodeIds: pInfo.valleyNodeIds
      });
    }

    // PF-LOAD-09: 同向自动与手动风载重复
    (function () {
      var dupDirs = [];
      ["Wx", "Wy"].forEach(function (cid) {
        var b = store && store[cid];
        if (!b || !b._autoWind) { return; }
        var stW = (global.FrameLoadCases && typeof global.FrameLoadCases.inspectWindSources === "function")
          ? global.FrameLoadCases.inspectWindSources(b) : null;
        if (stW && stW.hasAuto && stW.hasManual) {
          dupDirs.push(cid + "(自动" + stW.autoCount + "项 + 手动" + stW.manualCount + "项)");
        }
      });
      if (dupDirs.length) {
        pushIssue({
          code: "PF-LOAD-09", category: "load", stage: "param", severity: "info",
          title: "同方向同时存在自动风荷载与手动风荷载",
          summary: "检测到 " + dupDirs.join("、") + " 同时包含自动与手动风荷载，请确认未重复计入。"
        });
      }
    })();

    // PF-LOAD-10: 反应谱状态提示（仅当设防 ≥ 6 度且开启反应谱时）
    var seiIntNum = parseFloat(cfg.seismicIntensity || "0") || 0;
    if (ctx.rsCheck && seiIntNum >= 6 && ctx.rsCheck.enabled !== false && (!ctx.autoLoads || ctx.autoLoads.spectrum !== false)) {
      var rc = ctx.rsCheck;
      if (!rc.present) {
        pushIssue({
          code: "PF-LOAD-10", category: "load", stage: "param", severity: "info",
          title: "已启用反应谱地震，但尚未运行计算 (Ex/Ey)",
          summary: "如本门刚需按反应谱验算抗震，可在分析面板点击「计算反应谱」。",
          fixAction: "recalc_rs", fixLabel: "立即计算反应谱"
        });
      } else if (!rc.consistent) {
        pushIssue({
          code: "PF-LOAD-10", category: "load", stage: "param", severity: "info",
          title: "反应谱结果已过期（模型或地震参数已变更）",
          summary: "可重算反应谱或运行「⚡ 全过程」自动刷新。",
          fixAction: "recalc_rs", fixLabel: "重算反应谱"
        });
      }
    }

    /* ---------- 5. 门刚规范参数与稳定方法 (PF-CODE-01 ~ PF-CODE-05) ---------- */

    // PF-CODE-01: 钢结构设计规范一致性
    if (cfg.codeSteel && cfg.codeSteel !== "GB51022-2015") {
      pushIssue({
        code: "PF-CODE-01", category: "code", severity: "warning",
        title: "钢结构设计规范未设为 GB 51022-2015",
        summary: "当前处于门式刚架检查体系，但总信息钢结构规范为「" + cfg.codeSteel + "」。门式刚架轻型房屋建议选用 GB 51022-2015（支持腹板屈曲后强度与附录 A 变截面稳定）。"
      });
    }

    // PF-CODE-02: 平面内稳定分析方法适用性
    var method = cfg.inPlaneMethod || "gb51022_a08";
    if (method === "gb51022_a08") {
      var a08Issues = [];
      if (pInfo.isUnevenEave) { a08Issues.push("存在高低跨（檐高差 " + round2(pInfo.maxEaveH - pInfo.minEaveH) + "m）"); }
      if (pInfo.hasSteppedCol) { a08Issues.push("存在阶形分段柱"); }
      if (is3D && pInfo.baysY >= 2) { a08Issues.push("为 3D 多开间空间刚架"); }
      if (a08Issues.length) {
        pushIssue({
          code: "PF-CODE-02", category: "code", severity: "warning",
          title: "当前模型超出 GB 51022 附录 A.0.8 适用范围",
          summary: a08Issues.join("、") + "。A.0.8 整体侧向刚度法仅适用于单层等檐高、无阶形柱的常规 2D 门式刚架，建议改用「弹性屈曲模态法」「二阶弹性法」或「直接分析法」。"
        });
      }
    } else if (method === "buckling" && is3D) {
      pushIssue({
        code: "PF-CODE-02", category: "code", severity: "warning",
        title: "一阶弹性屈曲模态法当前仅支持 2D X-Z 平面",
        summary: "当前为 3D 门式刚架模型，建议改用「二阶弹性法」或「直接分析法」进行整体稳定设计。"
      });
    } else if (method === "gb51022_a" && pInfo.isUnevenEave) {
      pushIssue({
        code: "PF-CODE-02", category: "code", severity: "warning",
        title: "附录 A.0.1~A.0.6 局部法用于高低跨低跨柱误差偏大",
        summary: "高低跨（檐高差 " + round2(pInfo.maxEaveH - pInfo.minEaveH) + "m）相互作用显著，建议改用「一阶弹性屈曲模态法」或「直接分析法」复核。"
      });
    }

    // PF-CODE-03: 8/9 度抗震竖向地震作用核查 (GB 51022 §4.4.2)
    if (seiIntNum >= 8 && !cfg.vertSeismic) {
      pushIssue({
        code: "PF-CODE-03", category: "code", severity: "warning",
        title: "8/9 度设防区未启用竖向地震作用（GB 51022 §4.4.2）",
        summary: "当前设防烈度 " + seiIntNum + " 度，规范要求必须计算竖向地震作用（8 度取 10%G，9 度取 20%G）。请在总信息中勾选「计算竖向地震」。"
      });
    }

    // PF-CODE-04: 面外侧向支撑间距 l1Top / l1Bot 核查
    var mainMembers = pInfo.outerCols.concat(pInfo.innerCols, pInfo.rafters);
    var badBraceMems = [], missingBraceCount = 0;
    mainMembers.forEach(function (rec) {
      var lTop = num(rec.m.l1Top, 0), lBot = num(rec.m.l1Bot, 0);
      if (lTop <= 0 && lBot <= 0) { missingBraceCount++; }
      else if (lTop > 2.5 || lBot > 4.5) { badBraceMems.push(rec.id); }
    });
    if (badBraceMems.length) {
      pushIssue({
        code: "PF-CODE-04", category: "code", severity: "info",
        title: "面外侧向支撑间距偏大（" + badBraceMems.length + " 根主构件）",
        summary: "部分斜梁/钢柱上翼缘檩条间距 l1Top > 2.5m 或下翼缘隅撑间距 l1Bot > 4.5m，请核查面外稳定计算长度。",
        memberIds: badBraceMems
      });
    } else if (mainMembers.length > 0 && missingBraceCount === mainMembers.length) {
      pushIssue({
        code: "PF-CODE-04", category: "code", severity: "info",
        title: "主构件未显式指定面外侧向支撑间距 (l1Top / l1Bot)",
        summary: "设计引擎将采用默认支撑间距校核面外稳定（斜梁重力看上翼缘檩条间距、风吸与檐口看下翼缘隅撑间距）。"
      });
    }

    // PF-CODE-05: 误开刚性楼板假定
    if (cfg.rigidFloor === true) {
      pushIssue({
        code: "PF-CODE-05", category: "code", severity: "warning",
        title: "门式刚架误开启了「刚性楼板假定」",
        summary: "轻型房屋门式刚架为轻钢压型板屋面，无现浇混凝土楼板，不应勾选刚性楼板假定。请在总信息中关闭 rigidFloor。"
      });
    }

    /* ---------- 6. 门刚超常规预警 (PF-ABN-01 ~ PF-ABN-06) ---------- */

    var pls = loadStats.portalLoadSummary || {};
    var abnLoadLines = [];
    if (pls.roofEquivD > 1e-3 && (pls.roofEquivD < 0.15 || pls.roofEquivD > 1.50)) {
      abnLoadLines.push("屋面等效附加恒载 D=" + pls.roofEquivD + " kN/m²（常规轻钢屋面 0.15~1.5 kN/m²）");
    }
    if (pls.roofEquivL > 1e-3 && (pls.roofEquivL < 0.30 || pls.roofEquivL > 1.50)) {
      abnLoadLines.push("屋面等效活载 L=" + pls.roofEquivL + " kN/m²（GB 51022 常取 0.5 kN/m²，范围 0.3~1.5）");
    }
    if (pls.roofEquivS1 > 1e-3 && pls.roofEquivS1 > 1.50) {
      abnLoadLines.push("均匀雪载 S1=" + pls.roofEquivS1 + " kN/m² > 1.5 kN/m²，请核查基本雪压与积雪分布");
    }
    if (abnLoadLines.length) {
      pushIssue({
        code: "PF-ABN-01", category: "abnormal", severity: "warning",
        title: "门刚超常规预警：屋面等效面载偏离常规范围",
        summary: (pls.isRefSpacing ? "2D 门刚按默认 6.0m 柱距估算：" : "") + abnLoadLines.join("；") + "。",
        lines: abnLoadLines
      });
    }

    // PF-ABN-02: 刚架钢柱高厚比 H/hMax
    var abnColIds = [], abnColLines = [];
    rigidFrameCols.forEach(function (c) {
      if (!c.sec || c.sec.type === "pipe" || c.sec.type === "circle") { return; }
      var hMaxC = Math.max(num(c.sec.h, 0), num(c.sec.hEnd, 0));
      if (hMaxC > 1e-4) {
        var ratC = c.L / hMaxC;
        if (ratC > 20 || ratC < 5) {
          abnColIds.push(c.id);
          abnColLines.push("钢柱#" + c.id + " H/hMax=" + round2(ratC) + " (H=" + round2(c.L) + "m, hMax=" + Math.round(hMaxC * 1000) + "mm)");
        }
      }
    });
    if (abnColIds.length) {
      pushIssue({
        code: "PF-ABN-02", category: "abnormal", severity: "warning",
        title: "门刚超常规预警：刚架钢柱高厚比异常（" + abnColIds.length + " 根）",
        summary: "H 型钢柱高与大端高比超出常规区间（5~20）：过高偏柔关注柱顶侧移 Δ/H，过低关注经济性。",
        lines: abnColLines.slice(0, 6),
        memberIds: abnColIds
      });
    }

    // PF-ABN-03: 屋面斜梁跨高比 Lspan / hMaxRafter
    var hMaxRafterAll = 0;
    pInfo.rafters.forEach(function (r) {
      if (r.sec) {
        var hm = Math.max(num(r.sec.h, 0), num(r.sec.hEnd, 0));
        if (hm > hMaxRafterAll) { hMaxRafterAll = hm; }
      }
    });
    if (pInfo.maxSpan > 1.0 && hMaxRafterAll > 1e-4) {
      var spanRat = pInfo.maxSpan / hMaxRafterAll;
      if (spanRat > 45 || spanRat < 12) {
        pushIssue({
          code: "PF-ABN-03", category: "abnormal", severity: "warning",
          title: "门刚超常规预警：屋面斜梁跨高比 " + round2(spanRat),
          summary: "最大跨度 " + pInfo.maxSpan + "m / 斜梁最大截面高度 " + Math.round(hMaxRafterAll * 1000) + "mm = " + round2(spanRat) +
            (spanRat > 45 ? "（> 45 偏柔，重点复核挠度 f/L ≤ L/180）" : "（< 12 偏深，核实用钢量经济性）") + "。"
        });
      }
    }

    // PF-ABN-04: 较大悬挑雨篷/檐口
    var degP = {};
    members.forEach(function (m) { degP[m.a] = (degP[m.a] || 0) + 1; degP[m.b] = (degP[m.b] || 0) + 1; });
    var cantIds = [], cantLines = [];
    pInfo.rafters.forEach(function (r) {
      var isCant = (degP[r.m.a] === 1 && !hasAnyBC(nMap[r.m.a] && nMap[r.m.a].bc, is3D)) ||
                   (degP[r.m.b] === 1 && !hasAnyBC(nMap[r.m.b] && nMap[r.m.b].bc, is3D));
      if (isCant && r.L > 2.5) {
        cantIds.push(r.id);
        cantLines.push("悬挑檐口/雨篷杆#" + r.id + " 挑长 " + round2(r.L) + "m");
      }
    });
    if (cantIds.length) {
      pushIssue({
        code: "PF-ABN-04", category: "abnormal", severity: "warning",
        title: "门刚超常规预警：存在较大悬挑雨篷/檐口（" + cantIds.length + " 根）",
        summary: "悬挑长度 > 2.5m，请重点复核抗风上拔、根部焊缝与连接节点刚度。",
        lines: cantLines.slice(0, 6),
        memberIds: cantIds
      });
    }

    // PF-ABN-05: 大跨度全铰接柱脚提示
    if (pInfo.maxSpan >= 24.0 && pInfo.fixedBaseCount === 0 && pInfo.pinnedBaseCount > 0) {
      pushIssue({
        code: "PF-ABN-05", category: "abnormal", severity: "info",
        title: "大跨度门刚采用全铰接柱脚（最大跨 " + pInfo.maxSpan + "m）",
        summary: "跨度 ≥ 24m 且无刚接柱脚，建议重点复核柱顶水平位移角 Δ/H ≤ H/60（GB 51022 表3.3.1）及抗风柱布置。",
        nodeIds: pInfo.pinnedBaseIds
      });
    }

    // PF-ABN-06: 多跨显著不对称
    if (pInfo.spans.length >= 2) {
      var minSp = Math.min.apply(null, pInfo.spans), maxSp = Math.max.apply(null, pInfo.spans);
      if (minSp > 0.5 && maxSp / minSp > 2.0) {
        pushIssue({
          code: "PF-ABN-06", category: "abnormal", severity: "warning",
          title: "多跨门刚相邻/各跨跨度显著不对称（" + pInfo.spans.join(" / ") + " m）",
          summary: "最大跨与最小跨之比 " + round2(maxSp / minSp) + " > 2.0，请核实风/雪不均匀工况及柱稳定计算长度。"
        });
      }
    }

    /* ---------- 7. 自定义 / LLM 规则评估（门刚数据快照） ---------- */
    var activeCustomRules = customRulesRegistry.slice();
    if (ruleConfig && Array.isArray(ruleConfig.customRules)) {
      ruleConfig.customRules.forEach(function (cr) {
        if (cr && !activeCustomRules.some(function (x) { return x.code === cr.code; })) {
          var v = validateCustomRule(cr);
          if (v.ok) { activeCustomRules.push(v.rule); }
        }
      });
    }
    if (activeCustomRules.length) {
      var pEvalMembers = members.map(function (m) {
        var pA = nCoord[m.a], pB = nCoord[m.b];
        var L = (pA && pB) ? dist3(pA, pB) : 0;
        var sec = memSec[m.id] || {};
        var mat = memMat[m.id] || {};
        var hMax = Math.max(num(sec.h, 0), num(sec.hEnd, 0));
        return {
          id: m.id, role: pInfo.roleByMem[m.id] || "rafter",
          material: String(mat.label || "Q355").toUpperCase(),
          isConcrete: false, isSteel: true,
          length: round3(L), spanToDepth: hMax > 1e-6 ? round2(L / hMax) : 0,
          secMinMm: Math.round(sectionMinDim(sec) * 1000), secMaxMm: Math.round(sectionMaxDim(sec) * 1000)
        };
      });
      var pSnapshot = {
        isPortal: true, portalMeta: pInfo, members: pEvalMembers,
        beams: pEvalMembers.filter(function (m) { return m.role === "rafter"; }),
        cols: pEvalMembers.filter(function (m) { return m.role === "colOuter" || m.role === "colInner" || m.role === "colRocker"; }),
        braces: pEvalMembers.filter(function (m) { return m.role === "brace" || m.role === "tie"; }),
        slabs: [], walls: [], areas: [], nodes: [], stories: [],
        model: { nodeCount: nodes.length, memberCount: members.length, areaCount: areas.length, storyCount: 1 },
        modelStats: modelStats, loadStats: loadStats, overallCfg: cfg
      };
      activeCustomRules.forEach(function (rule) {
        if (!rule || rule.enabled === false || !isRuleEnabled(rule.code)) { return; }
        if (rule.script) {
          try {
            var runner = rule._compiledScript || compileSandboxedEvaluator(rule.script);
            var resS = runner(pSnapshot);
            (Array.isArray(resS) ? resS : (resS ? [resS] : [])).forEach(function (it) {
              if (it && typeof it === "object") {
                pushIssue(Object.assign({ code: rule.code, category: rule.category || "custom", severity: rule.severity || "warning", title: rule.name, summary: rule.desc }, it));
              }
            });
          } catch (eScr) {
            pushIssue({ code: rule.code, category: "custom", severity: "info", title: rule.name + "（沙箱脚本执行异常）", summary: String(eScr && eScr.message ? eScr.message : eScr) });
          }
          return;
        }
        if (typeof rule.evaluate === "function") {
          try {
            var resE = rule.evaluate(ctx, { isPortal: true, portalMeta: pInfo, modelStats: modelStats, loadStats: loadStats, evalMembers: pEvalMembers });
            (Array.isArray(resE) ? resE : (resE ? [resE] : [])).forEach(function (it) {
              if (it) { pushIssue(Object.assign({ code: rule.code, category: rule.category || "custom", severity: rule.severity || "warning" }, it)); }
            });
          } catch (eCust) {}
          return;
        }
        var sp = rule.spec;
        if (!sp) { return; }
        var pool = sp.target === "beam" ? pSnapshot.beams
          : sp.target === "col" ? pSnapshot.cols
          : sp.target === "brace" ? pSnapshot.braces
          : sp.target === "member" ? pEvalMembers
          : sp.target === "model" ? [pSnapshot.model] : [];
        var hits = pool.filter(function (rec) { return matchWhere(rec, sp.where) && evalOp(rec[sp.metric], sp.op, sp.value); });
        if (!hits.length) { return; }
        pushIssue({
          code: rule.code, category: rule.category || "custom", severity: rule.severity || "warning",
          title: rule.name + (hits.length > 1 ? ("（" + hits.length + " 处）") : ""),
          summary: rule.desc,
          lines: hits.slice(0, 6).map(function (h) { return "杆#" + h.id + " · " + sp.metric + " = " + h[sp.metric]; }),
          memberIds: sp.target === "model" ? [] : hits.map(function (h) { return h.id; })
        });
      });
    }

    var sevRank = { error: 0, warning: 1, info: 2 };
    issues.sort(function (a, b) {
      var d = (sevRank[a.severity] - sevRank[b.severity]);
      if (d !== 0) { return d; }
      return ((CATEGORY_META[a.category] ? CATEGORY_META[a.category].order : 9) - (CATEGORY_META[b.category] ? CATEGORY_META[b.category].order : 9));
    });

    var counts = { error: 0, warning: 0, info: 0, fixable: 0, total: issues.length };
    var byCategory = { geo: 0, bc: 0, prop: 0, load: 0, code: 0, abnormal: 0, custom: 0 };
    var byStage = { data: 0, param: 0, model: 0 };
    var issuesByStage = { data: [], param: [], model: [] };
    issues.forEach(function (it) {
      counts[it.severity]++;
      if (it.fixAction) { counts.fixable++; }
      if (byCategory[it.category] != null) { byCategory[it.category]++; }
      var sg = it.stage || PORTAL_RULE_STAGE_MAP[it.code] || "model";
      it.stage = sg;
      if (byStage[sg] == null) { byStage[sg] = 0; issuesByStage[sg] = []; }
      byStage[sg]++;
      issuesByStage[sg].push(it);
    });

    var allPRulesSnap = listAllRules(ruleConfig, { isPortal: true });
    var enabledPCnt = allPRulesSnap.filter(function (r) { return r.enabled; }).length;
    var score = Math.max(0, 100 - counts.error * 25 - counts.warning * 6 - counts.info * 1);

    return {
      ok: counts.error === 0,
      isPortal: true,
      checkSystem: "portal",
      checkSystemLabel: "门式刚架专项检查 (GB 51022-2015)",
      score: score,
      elapsedMs: Math.max(1, Date.now() - t0),
      checkedAt: new Date().toISOString(),
      counts: counts,
      byCategory: byCategory,
      byStage: byStage,
      issuesByStage: issuesByStage,
      ruleSummary: {
        total: allPRulesSnap.length,
        enabled: enabledPCnt,
        disabled: allPRulesSnap.length - enabledPCnt,
        custom: activeCustomRules.length
      },
      issues: issues,
      portalMeta: pInfo,
      modelStats: modelStats,
      loadStats: loadStats,
      l4Audit: null
    };
  }

  /* ==================== 自动体检主流程（按体系分流：门式刚架 vs 多高层） ==================== */

  function checkAll(ctx) {
    if (detectPortalMode(ctx)) {
      return checkPortalFrame(ctx);
    }
    var t0 = Date.now();
    ctx = ctx || {};
    var model = ctx.model || { nodes: [], members: [], areas: [] };
    var nodes = model.nodes || [], members = model.members || [], areas = model.areas || [];
    var memMat = ctx.memMat || {}, memSec = ctx.memSec || {};
    var memReleases = ctx.memReleases || {}, memEcc = ctx.memEcc || {};
    var memDesignKind = ctx.memDesignKind || {};
    var areaMat = ctx.areaMat || {}, areaSec = ctx.areaSec || {};
    var store = ctx.loadCaseStore || {};
    var combos = ctx.loadCombos || [];
    var cfg = ctx.overallCfg || {};
    var D = ctx.D || {};
    var is3D = inferIs3D(ctx);
    var isYJK = !!(D.modelMode === "yjk" && ctx.yjkProject);
    var tol = Math.max(0.0005, num(D.nodeTolMm, 2) / 1000);

    var nMap = {}, nCoord = {};
    nodes.forEach(function (n) { nMap[n.id] = n; nCoord[n.id] = nodeCoord(n); });

    var modelStats = buildModelStats(ctx);
    var loadStats = buildLoadStats(ctx);
    var issues = [];
    var ruleConfig = ctx.ruleConfig || (D && D.checkRuleConfig) || {};
    var disabledMap = (ruleConfig && ruleConfig.disabled) || {};
    if (nodes.length === 0 && members.length === 0 && areas.length === 0) {
      var emptyRulesSnap = listAllRules(ruleConfig);
      var emptyEnabledCnt = emptyRulesSnap.filter(function (r) { return r.enabled; }).length;
      return {
        ok: true,
        isEmptyModel: true,
        score: 100,
        elapsedMs: Math.max(1, Date.now() - t0),
        checkedAt: new Date().toISOString(),
        counts: { error: 0, warning: 0, info: 0, fixable: 0, total: 0 },
        byCategory: { geo: 0, bc: 0, prop: 0, load: 0, code: 0, abnormal: 0, custom: 0 },
        byStage: { data: 0, param: 0, model: 0 },
        issuesByStage: { data: [], param: [], model: [] },
        ruleSummary: {
          total: emptyRulesSnap.length,
          enabled: emptyEnabledCnt,
          disabled: emptyRulesSnap.length - emptyEnabledCnt,
          custom: (ruleConfig && Array.isArray(ruleConfig.customRules)) ? ruleConfig.customRules.length : 0
        },
        issues: [],
        modelStats: modelStats,
        loadStats: loadStats
      };
    }
    function isRuleEnabled(code) {
      if (!code) { return true; }
      return disabledMap[code] !== true;
    }

    function pushIssue(spec) {
      if (!isRuleEnabled(spec.code)) { return; }
      var id = spec.id || (spec.code + ":" + fnvHash((spec.nodeIds || []).join(",") + "|" + (spec.memberIds || []).join(",") + "|" + (spec.areaIds || []).join(",") + "|" + spec.title));
      var fp = spec.fingerprint || fnvHash(spec.code + "|" + spec.severity + "|" + spec.summary + "|" + (spec.nodeIds || []).join(",") + "|" + (spec.memberIds || []).join(",") + "|" + (spec.areaIds || []).join(","));
      issues.push({
        id: id,
        code: spec.code,
        category: spec.category,
        stage: spec.stage || RULE_STAGE_MAP[spec.code] || "model",
        severity: spec.severity, // "error" | "warning" | "info"
        title: spec.title,
        summary: spec.summary,
        lines: spec.lines || [],
        details: spec.details || null,
        fingerprint: fp,
        nodeIds: uniq(spec.nodeIds || []),
        memberIds: uniq(spec.memberIds || []),
        areaIds: uniq(spec.areaIds || []),
        yjkTargets: spec.yjkTargets || null,
        fixAction: spec.fixAction || null,
        fixLabel: spec.fixLabel || null,
        ackLabel: spec.ackLabel || null
      });
    }

    /* ---------- 1. 几何与拓扑 (GEO-01 ~ GEO-08) ---------- */

    // GEO-01: 重合节点 / 过近节点
    var dupNodeIds = [], closeNodeIds = [], dupPairs = 0, closePairs = 0;
    for (var i = 0; i < nodes.length; i++) {
      var ci = nCoord[nodes[i].id];
      for (var j = i + 1; j < nodes.length; j++) {
        var cj = nCoord[nodes[j].id];
        var d = dist3(ci, cj);
        if (d <= tol + 1e-9) {
          dupPairs++;
          dupNodeIds.push(nodes[i].id, nodes[j].id);
        } else if (d < 0.05) {
          closePairs++;
          closeNodeIds.push(nodes[i].id, nodes[j].id);
        }
      }
    }
    if (dupPairs > 0) {
      pushIssue({
        code: "GEO-01", category: "geo", severity: "error",
        title: "存在重合节点（" + dupPairs + " 对，间距 ≤ " + Math.round(tol * 1000 * 10) / 10 + "mm）",
        summary: "容差范围内的重合节点易导致构件未真正连接或刚度矩阵奇异，建议执行一键消重。",
        nodeIds: dupNodeIds,
        fixAction: "merge_duplicate_nodes", fixLabel: "一键消重"
      });
    } else if (closePairs > 0) {
      pushIssue({
        code: "GEO-01", category: "geo", severity: "warning",
        title: "存在过近节点（" + closePairs + " 对，间距 < 50mm）",
        summary: "节点间距小于 50mm，可能产生极短杆或病态网格，请核查是否建模误差。",
        nodeIds: closeNodeIds
      });
    }

    // GEO-02: 零长度 / 极短杆件
    var zeroMems = [], shortMems = [];
    members.forEach(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB || m.a === m.b) { zeroMems.push(m.id); return; }
      var L = dist3(pA, pB);
      if (L < 1e-4) { zeroMems.push(m.id); }
      else if (L < 0.05) { shortMems.push(m.id); }
    });
    if (zeroMems.length) {
      pushIssue({
        code: "GEO-02", category: "geo", severity: "error",
        title: "存在零长度或无效杆件（" + zeroMems.length + " 根）",
        summary: "首尾节点重合或长度接近 0 的杆件会导致刚度矩阵奇异：杆 #" + zeroMems.slice(0, 8).join(", #") + "。",
        memberIds: zeroMems,
        fixAction: "delete_zero_members", fixLabel: "清理零长杆"
      });
    }
    if (shortMems.length) {
      pushIssue({
        code: "GEO-02", category: "geo", severity: "warning",
        title: "存在极短杆件（" + shortMems.length + " 根，L < 50mm）",
        summary: "极短杆件刚度极大，可能影响数值精度：杆 #" + shortMems.slice(0, 8).join(", #") + "。",
        memberIds: shortMems
      });
    }

    // GEO-03: 重合杆件 / 重复布置
    var pairSeen = {}, dupMemIds = [];
    members.forEach(function (m) {
      if (m.a === m.b) { return; }
      var k = Math.min(m.a, m.b) + "-" + Math.max(m.a, m.b);
      if (pairSeen[k] != null) { dupMemIds.push(m.id); }
      else { pairSeen[k] = m.id; }
    });
    if (dupMemIds.length) {
      pushIssue({
        code: "GEO-03", category: "geo", severity: "error",
        title: "存在重合重复杆件（" + dupMemIds.length + " 根）",
        summary: "相同起终点重复布置了多根杆件，将导致刚度与自重双倍叠加：杆 #" + dupMemIds.slice(0, 8).join(", #") + "。",
        memberIds: dupMemIds,
        fixAction: "dedupe_members", fixLabel: "一键去重"
      });
    }

    // GEO-04: 孤立节点
    var usedNodes = {};
    members.forEach(function (m) { usedNodes[m.a] = true; usedNodes[m.b] = true; });
    areas.forEach(function (a) { (a.nodes || []).forEach(function (nid) { usedNodes[nid] = true; }); });
    var orphanIds = nodes.filter(function (n) { return !usedNodes[n.id]; }).map(function (n) { return n.id; });
    if (orphanIds.length) {
      pushIssue({
        code: "GEO-04", category: "geo", severity: "warning",
        title: "存在孤立游离节点（" + orphanIds.length + " 个）",
        summary: "未连接任何杆件或面单元的节点：#" + orphanIds.slice(0, 10).join(", #") + (orphanIds.length > 10 ? "…" : "") + "。",
        nodeIds: orphanIds,
        fixAction: "prune_orphan_nodes", fixLabel: "清理孤立点"
      });
    }

    // GEO-05: T 形未打断交叉（节点落在杆件内部未连接 + 同标高水平梁交叉无交点）
    var tHits = [], tNodeIds = [], tMemIds = [];
    var tTol = (ctx && isFinite(ctx.splitTol) && ctx.splitTol >= 0) ? Number(ctx.splitTol) : Math.max(tol, 0.01);
    members.forEach(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB) { return; }
      var L = dist3(pA, pB);
      if (L < 0.05) { return; }
      var minX = Math.min(pA[0], pB[0]) - tTol, maxX = Math.max(pA[0], pB[0]) + tTol;
      var minY = Math.min(pA[1], pB[1]) - tTol, maxY = Math.max(pA[1], pB[1]) + tTol;
      var minZ = Math.min(pA[2], pB[2]) - tTol, maxZ = Math.max(pA[2], pB[2]) + tTol;
      for (var ni = 0; ni < nodes.length; ni++) {
        var nd = nodes[ni];
        if (nd.id === m.a || nd.id === m.b) { continue; }
        var p = nCoord[nd.id];
        if (p[0] < minX || p[0] > maxX || p[1] < minY || p[1] > maxY || p[2] < minZ || p[2] > maxZ) { continue; }
        var ps = pointToSegment3D(p, pA, pB);
        if (ps.t > 0.01 && ps.t < 0.99 && ps.dist <= tTol) {
          tHits.push({ memberId: m.id, nodeId: nd.id, t: round3(ps.t) });
          tNodeIds.push(nd.id); tMemIds.push(m.id);
        }
      }
    });
    if (tHits.length) {
      pushIssue({
        code: "GEO-05", category: "geo", severity: "error",
        title: "存在 T 形未打断连接（" + tHits.length + " 处）",
        summary: "节点落在杆件中间但未在节点处打断杆件，传力路径断开：" +
          tHits.slice(0, 4).map(function (h) { return "节点#" + h.nodeId + "∈杆#" + h.memberId; }).join("、") +
          (tHits.length > 4 ? " 等" : "") + "。",
        nodeIds: tNodeIds, memberIds: tMemIds,
        details: tHits,
        fixAction: "split_t_intersections", fixLabel: "自动打断连接"
      });
    }
    // 同标高水平梁无交点交叉检查
    var horizBeams = members.filter(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      return pA && pB && Math.abs(pA[2] - pB[2]) < 0.02 && dist3(pA, pB) > 0.05;
    });
    var crossBeamIds = [], crossCnt = 0;
    for (var bi = 0; bi < horizBeams.length; bi++) {
      var bm1 = horizBeams[bi], a1 = nCoord[bm1.a], a2 = nCoord[bm1.b];
      for (var bj = bi + 1; bj < horizBeams.length; bj++) {
        var bm2 = horizBeams[bj];
        if (bm1.a === bm2.a || bm1.a === bm2.b || bm1.b === bm2.a || bm1.b === bm2.b) { continue; }
        var b1 = nCoord[bm2.a], b2 = nCoord[bm2.b];
        if (Math.abs(a1[2] - b1[2]) > 0.02) { continue; }
        var hit = segIntersect2DStrict(a1, a2, b1, b2);
        if (hit) {
          crossCnt++;
          crossBeamIds.push(bm1.id, bm2.id);
        }
      }
    }
    if (crossCnt > 0) {
      pushIssue({
        code: "GEO-05B", category: "geo", severity: "warning",
        title: "同层梁平面交叉但无公共交点（" + crossCnt + " 处）",
        summary: "两根同标高水平梁在平面内交叉但未相交于同一节点，可能遗漏交点打断（共涉及 " + uniq(crossBeamIds).length + " 根梁）。",
        memberIds: crossBeamIds
      });
    }

    // GEO-06: 退化/畸形面单元
    var badAreaErrIds = [], badAreaWarnIds = [];
    areas.forEach(function (a) {
      var nids = a.nodes || [];
      if (nids.length < 3 || uniq(nids).length !== nids.length) { badAreaErrIds.push(a.id); return; }
      var pts = nids.map(function (nid) { return nCoord[nid]; }).filter(Boolean);
      if (pts.length !== nids.length) { badAreaErrIds.push(a.id); return; }
      var qg = checkQuadGeometry(pts);
      if (qg.area < 1e-4 || qg.concave) { badAreaErrIds.push(a.id); }
      else if (qg.warped || qg.aspect > 5.0) { badAreaWarnIds.push(a.id); }
    });
    if (badAreaErrIds.length) {
      pushIssue({
        code: "GEO-06", category: "geo", severity: "error",
        title: "存在退化或凹形/自交面单元（" + badAreaErrIds.length + " 个）",
        summary: "面单元面积接近 0、节点重复或呈凹四边形，有限元雅可比矩阵奇异：面 #" + badAreaErrIds.slice(0, 8).join(", #") + "。",
        areaIds: badAreaErrIds
      });
    }
    if (badAreaWarnIds.length) {
      pushIssue({
        code: "GEO-06", category: "geo", severity: "warning",
        title: "面单元翘曲或长宽比超限（" + badAreaWarnIds.length + " 个）",
        summary: "四边形面单元严重不共面或长宽比 > 5，可能降低应力精度：面 #" + badAreaWarnIds.slice(0, 8).join(", #") + "。",
        areaIds: badAreaWarnIds
      });
    }

    // GEO-07 & GEO-08: YJK 专属上下层对位与空间层锚定
    if (isYJK) {
      var proj = ctx.yjkProject;
      var sfMap = {};
      (proj.stdFloors || []).forEach(function (sf) { sfMap[sf.id] = sf; });
      var asm = proj.storyAssembly || [];
      var misalignLines = [], misalignTargets = [];
      for (var si = 1; si < asm.length; si++) {
        var upSt = asm[si], loSt = asm[si - 1];
        var upSf = sfMap[upSt.stdFloorId], loSf = sfMap[loSt.stdFloorId];
        if (!upSf || !loSf) { continue; }
        var upN = {}, loN = {};
        (upSf.nodes || []).forEach(function (n) { upN[n.id] = n; });
        (loSf.nodes || []).forEach(function (n) { loN[n.id] = n; });
        var loCols = (loSf.columns || []).map(function (c) { return loN[c.nodeId]; }).filter(Boolean);
        var loBeams = (loSf.beams || []).map(function (b) { return [loN[b.a], loN[b.b]]; }).filter(function (p) { return p[0] && p[1]; });
        var loWalls = (loSf.walls || []).map(function (w) { return [loN[w.a], loN[w.b]]; }).filter(function (p) { return p[0] && p[1]; });
        (upSf.columns || []).forEach(function (col) {
          var p = upN[col.nodeId];
          if (!p) { return; }
          var p3 = [p.x, p.y, 0];
          var supported = loCols.some(function (lc) { return Math.hypot(lc.x - p.x, lc.y - p.y) <= 0.03; }) ||
            loWalls.some(function (lw) { return pointToSegment3D(p3, [lw[0].x, lw[0].y, 0], [lw[1].x, lw[1].y, 0]).dist <= 0.05; }) ||
            loBeams.some(function (lb) { return pointToSegment3D(p3, [lb[0].x, lb[0].y, 0], [lb[1].x, lb[1].y, 0]).dist <= 0.05; });
          if (!supported) {
            var nearCol = loCols.find(function (lc) { var dd = Math.hypot(lc.x - p.x, lc.y - p.y); return dd > 0.03 && dd <= 0.35; });
            misalignLines.push(upSt.name + " 柱 " + col.id + " (" + round2(p.x) + "," + round2(p.y) + ") " +
              (nearCol ? "与下层柱微量错位" : "在下层无柱/墙/梁承托"));
            misalignTargets.push({ stdFloorId: upSf.id, storyId: upSt.id, kind: "columns", itemId: col.id });
          }
        });
      }
      if (misalignLines.length) {
        pushIssue({
          code: "GEO-07", category: "geo", severity: "warning",
          title: "YJK 上下层柱位错位或无下层承托（" + misalignLines.length + " 处）",
          summary: "上层柱底在下层未找到对位柱/墙/转换梁，请核查是否为错位建模或转换柱。",
          lines: misalignLines.slice(0, 8),
          yjkTargets: misalignTargets
        });
      }

      // GEO-08: 空间层锚定失效（兼容 story 与旧版 storyNode）
      var sp = proj.spaceLayer;
      if (sp) {
        var stSet = {};
        asm.forEach(function (st) { stSet[st.id] = sfMap[st.stdFloorId] || null; });
        var brokenAnchors = [];
        function checkRef(ref, owner) {
          if (!ref || (ref.kind !== "story" && ref.kind !== "storyNode")) { return; }
          var sfRef = stSet[ref.storyId];
          var okNode = sfRef && (sfRef.nodes || []).some(function (n) { return n.id === ref.stdNodeId; });
          if (!okNode) { brokenAnchors.push(owner + " → " + ref.storyId + "/" + ref.stdNodeId); }
        }
        (sp.nodes || []).forEach(function (sn) {
          if (sn && sn.anchor && sn.anchor.storyId && sn.anchor.stdNodeId) {
            checkRef({ kind: "story", storyId: sn.anchor.storyId, stdNodeId: sn.anchor.stdNodeId }, "空间点 " + sn.id);
          }
        });
        (sp.members || []).forEach(function (sm) { checkRef(sm.aRef, "空间杆 " + sm.id); checkRef(sm.bRef, "空间杆 " + sm.id); });
        (sp.areas || []).forEach(function (sa) { (sa.nodeRefs || []).forEach(function (rf) { checkRef(rf, "空间面 " + sa.id); }); });
        if (brokenAnchors.length) {
          pushIssue({
            code: "GEO-08", category: "geo", severity: "error",
            title: "YJK 空间层锚定引用失效（" + brokenAnchors.length + " 处）",
            summary: "空间层构件锚定的楼层或标准层节点已删除，请重新锚定或删除失效空间构件。",
            lines: brokenAnchors.slice(0, 8)
          });
        }
      }

      // GEO-09: Layer 3 单层排除与 Layer 2 空间层锚定冲突
      var cmY = ctx.yjkCompileMap || null;
      if (cmY && Array.isArray(cmY.excludedItems) && cmY.excludedItems.length && Array.isArray(cmY.spaceAnchorDeps) && cmY.spaceAnchorDeps.length) {
        var exclAtNode = {};
        cmY.excludedItems.forEach(function (ex) {
          if (ex.category === "slabs") { return; }
          (ex.stdNodeIds || []).forEach(function (snid) {
            var k = ex.storyId + ":" + snid;
            if (!exclAtNode[k]) { exclAtNode[k] = []; }
            exclAtNode[k].push(ex);
          });
        });
        var anchorConflicts = [];
        cmY.spaceAnchorDeps.forEach(function (dep) {
          var k = dep.storyId + ":" + dep.stdNodeId;
          var hits = exclAtNode[k];
          if (hits && hits.length) {
            var stMapC = cmY.storyNodes && cmY.storyNodes[dep.storyId];
            var nidC = stMapC && stMapC[dep.zEnd === "bot" ? "bot" : "top"] ? stMapC[dep.zEnd === "bot" ? "bot" : "top"][dep.stdNodeId] : null;
            // 检查该锚定节点是否仍有非空间层主体构件支承
            var hasMainSup = false;
            if (nidC != null) {
              members.forEach(function (m) {
                var cmi = cmY.members && cmY.members[m.id];
                if (cmi && cmi.source !== "space" && (m.a === nidC || m.b === nidC)) { hasMainSup = true; }
              });
              areas.forEach(function (a) {
                var cai = cmY.areas && cmY.areas[a.id];
                if (cai && cai.source !== "space" && (a.nodes || []).indexOf(nidC) >= 0) { hasMainSup = true; }
              });
            }
            if (!hasMainSup) {
              anchorConflicts.push(dep.ownerId + " 锚定于 " + dep.storyId + "/" + dep.stdNodeId + "，该处已被 Layer 3 排除 " + hits.map(function (x) { return x.itemId; }).join(","));
            }
          }
        });
        if (anchorConflicts.length) {
          pushIssue({
            code: "GEO-09", category: "geo", severity: "error",
            title: "YJK Layer 3 排除导致空间层锚定失支（" + anchorConflicts.length + " 处）",
            summary: "Layer 3 局部排除主结构构件后，依赖该节点的 Layer 2 空间构件已无主体承托，请恢复构件或修改空间锚定。",
            lines: anchorConflicts.slice(0, 8)
          });
        }
      }

      // GEO-10: 孤儿/失效 Layer 3 覆写检查（支持一键安全清理）
      (function checkOrphanL3Overrides() {
        var stLookup = {};
        asm.forEach(function (st) { stLookup[st.id] = st; });
        function existsInStory(stId, itemId, cats) {
          var st = stLookup[stId];
          var sf = st ? sfMap[st.stdFloorId] : null;
          if (!sf) { return false; }
          for (var ci = 0; ci < cats.length; ci++) {
            if ((sf[cats[ci]] || []).some(function (x) { return x && x.id === itemId; })) { return true; }
          }
          return false;
        }
        var orphans = [];
        var ov = proj.storyOverrides || {};
        if (ov.members) {
          Object.keys(ov.members).forEach(function (k) {
            var p = k.split(":");
            if (p.length < 2 || !existsInStory(p[0], p[1], ["columns", "beams", "braces"])) { orphans.push("杆件覆写 " + k); }
          });
        }
        if (ov.slabs) {
          Object.keys(ov.slabs).forEach(function (k) {
            var p = k.split(":");
            if (p.length < 2 || !existsInStory(p[0], p[1], ["slabs"])) { orphans.push("楼板覆写 " + k); }
          });
        }
        if (ov.walls) {
          Object.keys(ov.walls).forEach(function (k) {
            var p = k.split(":");
            if (p.length < 2 || !existsInStory(p[0], p[1], ["walls"])) { orphans.push("剪力墙覆写 " + k); }
          });
        }
        var lov = proj.storyLoadOverrides || {};
        if (lov.memberLoads) {
          Object.keys(lov.memberLoads).forEach(function (k) {
            var p = k.split(":");
            if (p.length < 2 || !existsInStory(p[0], p[1], ["columns", "beams", "braces"])) { orphans.push("杆件局部荷载 " + k); }
          });
        }
        if (lov.nodeLoads) {
          Object.keys(lov.nodeLoads).forEach(function (k) {
            var p = k.split(":");
            if (p.length < 3 || !existsInStory(p[0], p[1], ["nodes"])) { orphans.push("节点局部荷载 " + k); }
          });
        }
        if (orphans.length) {
          pushIssue({
            code: "GEO-10", category: "geo", severity: "warning",
            title: "存在孤儿/失效的 Layer 3 局部覆写（" + orphans.length + " 处）",
            summary: "部分 Layer 3 覆写指向已删除或更换标准层的构件，建议一键清理以免误导审图。",
            lines: orphans.slice(0, 8),
            fixAction: "cleanup_orphan_l3_overrides", fixLabel: "一键清理失效覆写"
          });
        }
      })();

      // GEO-11: 单层删板导致刚性楼板隔板分裂或全层开洞
      if (cmY && cmY.storyDiaphragmIslands) {
        var splitDiaphLines = [];
        Object.keys(cmY.storyDiaphragmIslands).forEach(function (stId) {
          var info = cmY.storyDiaphragmIslands[stId];
          var stObj = asm.filter(function (s) { return s.id === stId; })[0];
          var sName = stObj ? stObj.name : stId;
          if (!info || info.excludedSlabs <= 0) { return; }
          if (info.count > 1) {
            splitDiaphLines.push(sName + "：排除 " + info.excludedSlabs + " 块板后楼面分裂为 " + info.count + " 个不连通板岛（Layer 4 实为处理流程，已自动拆分刚性隔板，节点数 " + info.islandSizes.join("+") + "）");
          } else if (info.totalSlabs > 0 && info.activeSlabs === 0) {
            splitDiaphLines.push(sName + "：全层 " + info.totalSlabs + " 块楼板均被排除（全开洞中庭层，Layer 4 实为处理流程，已取消该层刚性隔板）");
          } else if (info.totalSlabs > 0 && info.excludedSlabs / info.totalSlabs >= 0.3) {
            splitDiaphLines.push(sName + "：Layer 3 排除 " + info.excludedSlabs + "/" + info.totalSlabs + " 块楼板（大开洞 ≥30%），请核查弹性楼板假定");
          }
        });
        if (splitDiaphLines.length) {
          pushIssue({
            code: "GEO-11", category: "geo", severity: "warning",
            title: "Layer 3 单层删板引发楼板隔板分裂或大开洞（" + splitDiaphLines.length + " 层）",
            summary: "Layer 4（其实叫第四层不妥，实为处理流程）已按楼板连通分量拆分刚性隔板以避免跨空气虚假连桥；大开洞楼层建议同步评估弹性楼板假定。",
            lines: splitDiaphLines.slice(0, 8)
          });
        }
      }
    }

    // GEO-12: 空间节点落入 2D 壳面内部共节点协调确认（2D/3D 通用）
    if (areas.length && global.FrameSolver && typeof global.FrameSolver.buildConformingMeshPlan === "function") {
      try {
        var nByIdC = {};
        nodes.forEach(function (n) { nByIdC[n.id] = n; });
        var planC = global.FrameSolver.buildConformingMeshPlan(
          model,
          function (id) { return nByIdC[id]; },
          function (n) { return nodeCoord(n); },
          function () { return { nx: 2, ny: 2, hmaxUsed: 1.0 }; },
          function () { return 1; }
        );
        if (planC && Array.isArray(planC.interiorNodeConforms) && planC.interiorNodeConforms.length) {
          var icLines = planC.interiorNodeConforms.slice(0, 8).map(function (c) {
            return "节点 #" + c.nodeId + " 落入面 #" + c.areaId + " 内部 (u=" + c.u.toFixed(3) + ", v=" + c.v.toFixed(3) + ") → 已自动插入共节点网格线";
          });
          pushIssue({
            code: "GEO-12", category: "geo", severity: "info",
            title: "检测到 " + planC.interiorNodeConforms.length + " 处节点落入 2D 壳面内部（已自动共节点）",
            summary: "Layer 4（实为处理流程）求解器网格协调器已对四边形壳面按双线性逆映射插入内部 (u, v) 网格线并向外传播，消除悬空节点。",
            nodeIds: planC.interiorNodeConforms.map(function (c) { return c.nodeId; }),
            areaIds: planC.interiorNodeConforms.map(function (c) { return c.areaId; }),
            lines: icLines
          });
        }
      } catch (eG12) {}
    }

    /* ---------- 2. 边界与机构稳定 (BC-01 ~ BC-05) ---------- */

    // BC-01: 缺失支座 / 整体约束不足
    var supCount = 0, dofCount = 0;
    var hasUx = false, hasUy = false, hasUz = false, hasRot = false;
    var supPts = [];
    nodes.forEach(function (n) {
      var b = normBC(n.bc);
      if (hasAnyBC(b, is3D)) {
        supCount++;
        supPts.push(nCoord[n.id]);
        if (b.ux) { hasUx = true; dofCount++; }
        if (b.uz) { hasUz = true; dofCount++; }
        if (b.ry) { hasRot = true; dofCount++; }
        if (is3D) {
          if (b.uy) { hasUy = true; dofCount++; }
          if (b.rx) { hasRot = true; dofCount++; }
          if (b.rz) { hasRot = true; dofCount++; }
        }
      }
    });
    var minDof = is3D ? 6 : 3;
    if (nodes.length > 0 && (supCount === 0 || dofCount < minDof || !hasUx || !hasUz || (is3D && !hasUy))) {
      var bcReasons = [];
      if (supCount === 0) { bcReasons.push("全模型无任何支座约束"); }
      else {
        if (dofCount < minDof) { bcReasons.push("有效约束自由度仅 " + dofCount + " 个（" + (is3D ? "3D 至少需 6 个" : "2D 至少需 3 个") + "）"); }
        if (!hasUx) { bcReasons.push("缺少 X 向平动约束"); }
        if (!hasUz) { bcReasons.push("缺少 Z 向竖向约束"); }
        if (is3D && !hasUy) { bcReasons.push("缺少 Y 向平动约束"); }
      }
      pushIssue({
        code: "BC-01", category: "bc", severity: "error",
        title: "支座约束不足，存在刚体位移机构",
        summary: bcReasons.join("；") + "。请在建模视图为底部基础节点设置支座约束。",
        nodeIds: modelStats.connections.supportGroups.reduce(function (acc, g) { return acc.concat(g.nodeIds); }, [])
      });
    } else if (is3D && supPts.length >= 2 && !hasRot) {
      // 检查所有支座是否共线（无转动约束时将绕该线自由旋转）
      var p0 = supPts[0], p1 = null;
      for (var k = 1; k < supPts.length; k++) {
        if (dist3(p0, supPts[k]) > 1e-4) { p1 = supPts[k]; break; }
      }
      if (p1) {
        var collinear = supPts.every(function (p) { return pointToSegment3D(p, p0, p1).dist < 1e-3; });
        if (collinear) {
          pushIssue({
            code: "BC-01", category: "bc", severity: "error",
            title: "3D 铰接支座全部共线，绕支座轴转动失稳",
            summary: "所有支座位于同一直线且无转动约束，结构将绕该直线自由翻转。",
            nodeIds: modelStats.connections.supportGroups.reduce(function (acc, g) { return acc.concat(g.nodeIds); }, [])
          });
        }
      }
    }

    // BC-02: 基础/支座不在同一标高（保持与 FrameYJK.diagnoseModel 完全兼容的 id 与 fingerprint）
    if (modelStats.connections.supportGroups.length > 1) {
      var sgs = modelStats.connections.supportGroups;
      var zMinS = sgs[0].z, zMaxS = sgs[sgs.length - 1].z;
      var zListTxt = sgs.map(function (d) { return d.z.toFixed(2) + "m(" + d.count + "点)"; }).join(" / ");
      var fpMulti = "multi_base:" + sgs.map(function (d) { return d.z.toFixed(3) + ":" + d.count; }).join("|");
      pushIssue({
        id: "multi_base_elev",
        code: "BC-02", category: "bc", severity: "warning",
        title: "基础/支座不在同一标高（" + sgs.length + " 个标高）",
        summary: "共 " + modelStats.connections.supportCount + " 个支座分布在 " + sgs.length + " 个标高：" + zListTxt + "，最大高差 " + (zMaxS - zMinS).toFixed(2) + "m。请核实是否为分台阶/错层基础或误设支座。",
        fingerprint: fpMulti,
        nodeIds: sgs.reduce(function (acc, g) { return acc.concat(g.nodeIds); }, []),
        details: sgs,
        ackLabel: " 已知晓（勾选后状态栏提示计数归 0；标高变化时自动重提示）"
      });
    }

    // BC-03: 局部机构 / 铰接超释放
    var nodeMemInc = {}, nodeHasArea = {};
    areas.forEach(function (a) { (a.nodes || []).forEach(function (nid) { nodeHasArea[nid] = true; }); });
    members.forEach(function (m) {
      var rel = memReleases[m.id] || {};
      (nodeMemInc[m.a] = nodeMemInc[m.a] || []).push({ mid: m.id, released: !!rel.startM });
      (nodeMemInc[m.b] = nodeMemInc[m.b] || []).push({ mid: m.id, released: !!rel.endM });
    });
    var hingeMechNodes = [], hingeMechMems = [];
    nodes.forEach(function (n) {
      var inc = nodeMemInc[n.id];
      if (!inc || inc.length === 0 || nodeHasArea[n.id]) { return; }
      var b = normBC(n.bc);
      var rotFixed = is3D ? (b.rx && b.ry && b.rz) : b.ry;
      if (!rotFixed && inc.length >= 2 && inc.every(function (x) { return x.released; })) {
        hingeMechNodes.push(n.id);
        inc.forEach(function (x) { hingeMechMems.push(x.mid); });
      }
    });
    // 悬臂根部铰接检查
    var cantHingeMems = [];
    members.forEach(function (m) {
      var rel = memReleases[m.id];
      if (!rel || (!rel.startM && !rel.endM)) { return; }
      var degA = (nodeMemInc[m.a] ? nodeMemInc[m.a].length : 0) + (nodeHasArea[m.a] ? 2 : 0);
      var degB = (nodeMemInc[m.b] ? nodeMemInc[m.b].length : 0) + (nodeHasArea[m.b] ? 2 : 0);
      var supA = hasAnyBC(nMap[m.a] && nMap[m.a].bc, is3D);
      var supB = hasAnyBC(nMap[m.b] && nMap[m.b].bc, is3D);
      if ((degB === 1 && !supB && rel.startM) || (degA === 1 && !supA && rel.endM)) {
        cantHingeMems.push(m.id);
      }
    });
    if (hingeMechNodes.length || cantHingeMems.length) {
      var partsBC3 = [];
      if (hingeMechNodes.length) { partsBC3.push("节点 #" + hingeMechNodes.slice(0, 6).join(", #") + " 相连杆端全部弯矩铰接，局部转动刚度奇异"); }
      if (cantHingeMems.length) { partsBC3.push("悬臂杆 #" + cantHingeMems.slice(0, 6).join(", #") + " 根部设为铰接，形成局部几何可变机构"); }
      pushIssue({
        code: "BC-03", category: "bc", severity: "error",
        title: "存在铰接超释放/局部机构风险（" + (hingeMechNodes.length + cantHingeMems.length) + " 处）",
        summary: partsBC3.join("；") + "。",
        nodeIds: hingeMechNodes,
        memberIds: hingeMechMems.concat(cantHingeMems)
      });
    }

    // BC-04: 孤立子结构（图连通分量）
    var adj = {};
    nodes.forEach(function (n) { if (usedNodes[n.id]) { adj[n.id] = []; } });
    members.forEach(function (m) {
      if (adj[m.a] && adj[m.b]) { adj[m.a].push(m.b); adj[m.b].push(m.a); }
    });
    areas.forEach(function (a) {
      var ns = a.nodes || [];
      for (var k = 0; k < ns.length; k++) {
        var u = ns[k], v = ns[(k + 1) % ns.length];
        if (adj[u] && adj[v]) { adj[u].push(v); adj[v].push(u); }
      }
    });
    var vis = {}, comps = [];
    Object.keys(adj).forEach(function (k) {
      var nid = Number(k);
      if (vis[nid]) { return; }
      var q = [nid], comp = [], hasSup = false;
      vis[nid] = true;
      while (q.length) {
        var cur = q.shift();
        comp.push(cur);
        if (nMap[cur] && hasAnyBC(nMap[cur].bc, is3D)) { hasSup = true; }
        (adj[cur] || []).forEach(function (nb) {
          if (!vis[nb]) { vis[nb] = true; q.push(nb); }
        });
      }
      comps.push({ nodes: comp, hasSup: hasSup });
    });
    if (comps.length > 1) {
      var floating = comps.filter(function (c) { return !c.hasSup; });
      if (floating.length) {
        var flNodes = floating.reduce(function (a, c) { return a.concat(c.nodes); }, []);
        pushIssue({
          code: "BC-04", category: "bc", severity: "error",
          title: "存在无支座的孤立子结构（" + floating.length + " 块，共 " + flNodes.length + " 节点）",
          summary: "该部分构件与主结构断开且自身没有任何支座约束，必然导致求解奇异。",
          nodeIds: flNodes
        });
      } else {
        pushIssue({
          code: "BC-04", category: "bc", severity: "info",
          title: "模型包含 " + comps.length + " 个互不相连的独立子结构",
          summary: "各子结构均有支座约束，如为多塔/分缝结构属正常，否则请检查连接是否断开。"
        });
      }
    }

    // BC-05: 求解奇异 / 极大位移预警（排除大模型延迟求解占位状态）
    if (ctx.ana && ctx.ana.deferred) {
      pushIssue({
        code: "BC-05", category: "bc", severity: "info",
        title: "模型超自动求解规模，尚未执行静力计算",
        summary: "当前模型自由度超过自动计算阈值，已暂停自动求解。请手动点击「静力计算（内置）」（以及反应谱、设计），或直接点击「⚡ 全过程」一键重新完成全部计算。"
      });
    } else if (ctx.ana) {
      var ana = ctx.ana;
      var hasNaN = Array.isArray(ana.u) && ana.u.some(function (v) { return !isFinite(v); });
      if (ana.ok === false || ana.singular || hasNaN) {
        pushIssue({
          code: "BC-05", category: "bc", severity: "error",
          title: "静力求解奇异或未收敛",
          summary: (ana.error || "刚度矩阵奇异（存在机构或未约束自由度），请优先处理上方几何/边界错误。")
        });
      } else if (Array.isArray(ana.u) && ana.u.length && Array.isArray(ana.all) && ana.all.length) {
        var stride = ana.u.length >= ana.all.length * 6 - 1 ? 6 : 3;
        var maxDisp = 0, maxIdx = -1;
        for (var ui = 0; ui < ana.all.length; ui++) {
          var ux = ana.u[stride * ui] || 0;
          var uy = stride === 6 ? (ana.u[stride * ui + 1] || 0) : 0;
          var uz = stride === 6 ? (ana.u[stride * ui + 2] || 0) : (ana.u[stride * ui + 1] || 0);
          var dm = Math.hypot(ux, uy, uz);
          if (dm > maxDisp) { maxDisp = dm; maxIdx = ui; }
        }
        var maxSpan = 10;
        if (nodes.length >= 2) {
          var xs = nodes.map(function (n) { return nCoord[n.id][0]; });
          var ys = nodes.map(function (n) { return nCoord[n.id][1]; });
          var zs = nodes.map(function (n) { return nCoord[n.id][2]; });
          maxSpan = Math.max(1, Math.hypot(
            Math.max.apply(null, xs) - Math.min.apply(null, xs),
            Math.max.apply(null, ys) - Math.min.apply(null, ys),
            Math.max.apply(null, zs) - Math.min.apply(null, zs)
          ));
        }
        if (maxDisp > Math.max(0.5, maxSpan * 0.05)) {
          var nidPeak = null;
          if (ana.nodes && ana.idx) {
            for (var pk = 0; pk < ana.nodes.length; pk++) {
              if (ana.idx[ana.nodes[pk].id] === maxIdx) { nidPeak = ana.nodes[pk].id; break; }
            }
          }
          pushIssue({
            code: "BC-05", category: "bc", severity: "warning",
            title: "计算位移异常偏大（最大 " + round2(maxDisp * 1000) + " mm）",
            summary: "最大位移超过结构尺寸的 1/20，请核查荷载单位（kN vs N）、材料弹性模量 E 或是否存在弱约束机构。",
            nodeIds: nidPeak != null ? [nidPeak] : []
          });
        }
      }
    }

    /* ---------- 3. 截面、材料与工程属性 (PROP-01 ~ PROP-04) ---------- */

    var badPropMems = [], badPropAreas = [];
    var ratioWarnMems = [], eccWarnMems = [];
    var colRecords = [];

    members.forEach(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB) { return; }
      var L = dist3(pA, pB);
      var sec = memSec[m.id], mat = memMat[m.id];
      var secOk = true, matOk = true;
      if (sec) {
        if (sec.type === "rect" && (!(num(sec.b) > 0) || !(num(sec.h) > 0))) { secOk = false; }
        else if (sec.type === "circle" && !(num(sec.d) > 0)) { secOk = false; }
        else if (sec.type === "I" && (!(num(sec.h) > 0) || !(num(sec.b) > 0) || !(num(sec.tw) > 0) || !(num(sec.tf) > 0) || 2 * num(sec.tf) >= num(sec.h) || num(sec.tw) >= num(sec.b))) { secOk = false; }
        else if (sec.type === "box" && (!(num(sec.h) > 0) || !(num(sec.b) > 0) || !(num(sec.tw || sec.t) > 0) || !(num(sec.tf || sec.t) > 0) || 2 * num(sec.tf || sec.t) >= num(sec.h) || 2 * num(sec.tw || sec.t) >= num(sec.b))) { secOk = false; }
        else if (sec.type === "pipe" && (!(num(sec.d) > 0) || !(num(sec.t) > 0) || 2 * num(sec.t) >= num(sec.d))) { secOk = false; }
      }
      if (mat && (!(num(mat.E) > 0) || !(num(mat.nu, 0.2) > 0 && num(mat.nu, 0.2) < 0.5))) { matOk = false; }
      if (!secOk || !matOk) { badPropMems.push(m.id); return; }

      var role = detectMemberRole(m, pA, pB, memDesignKind);
      if (sec && L > 0.5) {
        if (role === "beam" && L >= 1.5) {
          var hBeam = (sec.type === "circle" || sec.type === "pipe") ? num(sec.d) : num(sec.h);
          if (hBeam > 0 && (hBeam / L < 1 / 24 || hBeam / L > 1 / 2.5)) {
            ratioWarnMems.push(m.id);
          }
        } else if (role === "col") {
          var bMin = sectionMinDim(sec);
          if (bMin > 0 && L / bMin > 25) { ratioWarnMems.push(m.id); }
          colRecords.push({
            id: m.id,
            x: 0.5 * (pA[0] + pB[0]), y: 0.5 * (pA[1] + pB[1]),
            zBot: Math.min(pA[2], pB[2]), zTop: Math.max(pA[2], pB[2]),
            area: sectionArea(sec), grade: concreteGradeNum(mat),
            secLabel: sectionLabel(sec), matLabel: (mat && mat.label) || "C30"
          });
        }
      }

      var ecc = memEcc[m.id];
      if (ecc) {
        var eMag = Math.max(
          Math.hypot(num(ecc.dxA), num(ecc.dyA), num(ecc.dzA)),
          Math.hypot(num(ecc.dxB), num(ecc.dyB), num(ecc.dzB))
        );
        var lim = Math.max(0.5, 0.6 * sectionMaxDim(sec));
        if (eMag > lim) { eccWarnMems.push(m.id); }
      }
    });

    var wallThinAreas = [];
    var smallWallAreas = [];
    areas.forEach(function (a) {
      var asec = areaSec[a.id], amat = areaMat[a.id];
      if ((asec && !(num(asec.t) > 0)) || (amat && (!(num(amat.E) > 0) || !(num(amat.nu, 0.2) > 0 && num(amat.nu, 0.2) < 0.5)))) {
        badPropAreas.push(a.id);
        return;
      }
      var pts = (a.nodes || []).map(function (nid) { return nCoord[nid]; }).filter(Boolean);
      if (detectAreaRole(a, pts) === "wall" && asec) {
        var zMin = Math.min.apply(null, pts.map(function (p) { return p[2]; }));
        var zMax = Math.max.apply(null, pts.map(function (p) { return p[2]; }));
        var hw = zMax - zMin;
        var xsW = pts.map(function (p) { return p[0]; }), ysW = pts.map(function (p) { return p[1]; });
        var Lw = Math.hypot(Math.max.apply(null, xsW) - Math.min.apply(null, xsW), Math.max.apply(null, ysW) - Math.min.apply(null, ysW));
        var tW = num(asec.t);
        if (tW < 0.14 || (hw > 0.5 && hw / tW > 20)) {
          wallThinAreas.push(a.id);
        }
        if (Lw > 0.1 && tW > 0.05 && Lw / tW <= 4.0 && !(a.meta && (a.meta.subKind === "sill" || a.meta.subKind === "spandrel"))) {
          smallWallAreas.push(a.id);
        }
      }
    });
    if (smallWallAreas.length) {
      pushIssue({
        code: "ABN-09B", category: "abnormal", stage: "model", severity: "info",
        title: "检测到小墙肢（肢厚比 hw/bw ≤ 4，" + smallWallAreas.length + " 片）",
        desc: "JGJ 3-2010 §7.1.8：墙肢截面高度与厚度之比不大于 4 时宜按框架柱要求进行设计。",
        summary: "以下剪力墙肢高厚比 ≤ 4，建议核实是否按框架柱配筋构造控制。",
        areaIds: smallWallAreas
      });
    }

    if (badPropMems.length || badPropAreas.length) {
      pushIssue({
        code: "PROP-01", category: "prop", severity: "error",
        title: "存在非法截面尺寸或材料参数（" + (badPropMems.length + badPropAreas.length) + " 处）",
        summary: "检测到截面尺寸 ≤ 0、工字钢翼缘/腹板重叠或弹性模量/泊松比越界，请在建模属性面板修正。",
        memberIds: badPropMems, areaIds: badPropAreas
      });
    }
    if (ratioWarnMems.length || wallThinAreas.length) {
      pushIssue({
        code: "PROP-02", category: "prop", severity: "warning",
        title: "构件高跨比 / 细长比 / 墙厚高比超出常规范围（" + (ratioWarnMems.length + wallThinAreas.length) + " 处）",
        summary: "部分梁高跨比 (<1/24 或 >1/2.5)、柱长细比 (H/b>25) 或剪力墙厚高比 (t<140mm 或 H/t>25) 异常，建议核实截面尺寸。",
        memberIds: ratioWarnMems, areaIds: wallThinAreas
      });
    }
    if (eccWarnMems.length) {
      pushIssue({
        code: "PROP-03", category: "prop", severity: "warning",
        title: "杆件刚性偏心量过大（" + eccWarnMems.length + " 根）",
        summary: "刚性偏心超过 0.5m 或截面最大尺寸的 60%，易引发附加弯矩失真：杆 #" + eccWarnMems.slice(0, 8).join(", #") + "。",
        memberIds: eccWarnMems
      });
    }

    // PROP-04: 上下层柱截面或混凝土标号倒置
    var invertMems = [], invertLines = [];
    for (var ci1 = 0; ci1 < colRecords.length; ci1++) {
      var up = colRecords[ci1];
      for (var ci2 = 0; ci2 < colRecords.length; ci2++) {
        if (ci1 === ci2) { continue; }
        var lo = colRecords[ci2];
        if (Math.hypot(up.x - lo.x, up.y - lo.y) <= 0.05 && Math.abs(up.zBot - lo.zTop) <= 0.05) {
          if (up.area > lo.area * 1.02) {
            invertMems.push(up.id, lo.id);
            invertLines.push("上柱 #" + up.id + "(" + up.secLabel + ") > 下柱 #" + lo.id + "(" + lo.secLabel + ")");
          } else if (up.grade > 0 && lo.grade > 0 && up.grade > lo.grade) {
            invertMems.push(up.id, lo.id);
            invertLines.push("上柱 #" + up.id + "(" + up.matLabel + ") 标号高于下柱 #" + lo.id + "(" + lo.matLabel + ")");
          }
        }
      }
    }
    if (invertMems.length) {
      pushIssue({
        code: "PROP-04", category: "prop", severity: "warning",
        title: "上下层柱截面或标号倒置（" + invertLines.length + " 处）",
        summary: "检测到上层柱截面面积或混凝土标号大于下层柱，请核对楼层布置。",
        lines: invertLines.slice(0, 8),
        memberIds: invertMems
      });
    }

    // PROP-05: YJK Layer 3 单层局部属性突变 / 柱铰接释放核查
    if (isYJK && ctx.yjkProject && ctx.yjkProject.storyOverrides && ctx.yjkProject.storyOverrides.members) {
      var projP5 = ctx.yjkProject;
      var cmP5 = ctx.yjkCompileMap || null;
      var sfByIdP5 = {}, stByIdP5 = {};
      (projP5.stdFloors || []).forEach(function (sf) { sfByIdP5[sf.id] = sf; });
      (projP5.storyAssembly || []).forEach(function (st) { stByIdP5[st.id] = st; });
      var p5Lines = [], p5Mems = [];
      function secAreaOf(s) {
        if (!s) { return 0; }
        if (s.type === "circle") { var d = num(s.d, 0); return Math.PI * d * d / 4; }
        if (s.type === "i" || s.type === "h") {
          var b = num(s.b, 0), h = num(s.h, 0), tw = num(s.tw, 0.01), tf = num(s.tf, 0.015);
          return Math.max(0, 2 * b * tf + Math.max(0, h - 2 * tf) * tw);
        }
        return num(s.b, 0) * num(s.h, 0);
      }
      function concGradeOf(m) {
        var lbl = (m && m.label) ? String(m.label) : "";
        var mt = lbl.match(/C(\d+)/i);
        return mt ? Number(mt[1]) : 0;
      }
      Object.keys(projP5.storyOverrides.members).forEach(function (k) {
        var sp = projP5.storyOverrides.members[k];
        var parts = k.split(":");
        if (!sp || parts.length < 2) { return; }
        var st = stByIdP5[parts[0]], sf = st ? sfByIdP5[st.stdFloorId] : null;
        if (!st || !sf) { return; }
        var col = (sf.columns || []).filter(function (c) { return c.id === parts[1]; })[0];
        if (!col) { return; }
        var matchedMids = [];
        if (cmP5 && cmP5.members) {
          Object.keys(cmP5.members).forEach(function (mid) {
            var ci = cmP5.members[mid];
            if (ci && ci.storyId === st.id && ci.itemId === col.id) { matchedMids.push(+mid); }
          });
        }
        if (sp.sec) {
          var a0 = secAreaOf(col.sec), a1 = secAreaOf(sp.sec);
          if (a0 > 1e-6 && a1 < a0 * 0.75) {
            p5Lines.push(st.name + " · 柱 " + col.id + "：Layer 3 截面面积骤减 " + Math.round((1 - a1 / a0) * 100) + "%");
            p5Mems = p5Mems.concat(matchedMids);
          }
        }
        if (sp.mat) {
          var g0 = concGradeOf(col.mat), g1 = concGradeOf(sp.mat);
          if (g0 > 0 && g1 > 0 && g1 < g0) {
            p5Lines.push(st.name + " · 柱 " + col.id + "：Layer 3 混凝土标号降低 (C" + g0 + " → C" + g1 + ")");
            p5Mems = p5Mems.concat(matchedMids);
          }
        }
        if (sp.releaseA || sp.releaseB) {
          p5Lines.push(st.name + " · 柱 " + col.id + "：Layer 3 施加了柱端铰接释放 (" + (sp.releaseA ? "柱底" : "") + (sp.releaseA && sp.releaseB ? "+" : "") + (sp.releaseB ? "柱顶" : "") + ")，请核实抗侧刚度与稳定");
          p5Mems = p5Mems.concat(matchedMids);
        }
      });
      if (p5Lines.length) {
        pushIssue({
          code: "PROP-05", category: "prop", severity: "warning",
          title: "YJK Layer 3 单层柱属性突变或铰接释放（" + p5Lines.length + " 处）",
          summary: "单层局部修改缩小了柱截面/标号或对框架柱设置了铰接释放，提请重点复核该层竖向刚度连续性与稳定性。",
          lines: p5Lines.slice(0, 8),
          memberIds: p5Mems
        });
      }
    }

    // PROP-06: 材料与截面类型匹配检查（一般情况实心截面配混凝土，H型/工字型/钢管配钢结构）
    var p6Mems = [], p6Lines = [];
    members.forEach(function (m) {
      if (m && m.isWallEmbed) { return; }
      var sec = memSec[m.id], mat = memMat[m.id];
      if (!sec || !mat || !sec.type) { return; }
      var lbl = String(mat.label || "").toUpperCase();
      if (!lbl) { return; }
      var isConc = /^C\d/.test(lbl) || lbl.indexOf("混凝土") >= 0 || lbl.indexOf("CONC") >= 0;
      var isSteel = /^(Q\d|S\d{3}|A\d{2,3}|STEEL|SS\d)/.test(lbl) || lbl.indexOf("钢") >= 0;
      var sType = String(sec.type);
      var isSolidSec = (sType === "rect" || sType === "circle");
      var isSteelSec = (sType === "I" || sType === "H" || sType === "box" || sType === "pipe" || sType === "channel" || sType === "C" || sType === "Z");
      if (isSolidSec && isSteel) {
        p6Mems.push(m.id);
        p6Lines.push("M" + m.id + "：实心截面(" + sectionLabel(sec) + ")使用了钢材(" + mat.label + ")");
      } else if (isSteelSec && isConc) {
        p6Mems.push(m.id);
        p6Lines.push("M" + m.id + "：型钢/钢管截面(" + sectionLabel(sec) + ")使用了混凝土(" + mat.label + ")");
      }
    });
    if (p6Mems.length) {
      pushIssue({
        code: "PROP-06", category: "prop", severity: "warning",
        title: "材料与截面类型不匹配（" + p6Mems.length + " 处）",
        summary: "一般情况实心构件（矩形/圆形）应选用混凝土材料，H 型/工字型/矩形钢管/圆钢管等截面应选用钢结构材料；如确为特殊构件（如型钢混凝土/实心钢棒）可核实后忽略。",
        lines: p6Lines.slice(0, 8),
        memberIds: p6Mems
      });
    }

    /* ---------- 4. 荷载与导荷 (LOAD-01 ~ LOAD-07) ---------- */

    var totalLoadItems = 0;
    CASE_IDS.forEach(function (cid) { totalLoadItems += loadStats.caseSummary[cid].items; });
    var hasSW = !!(D.autoSelfWeight && (members.length > 0 || areas.length > 0));
    if (totalLoadItems === 0 && !hasSW) {
      pushIssue({
        code: "LOAD-01", category: "load", severity: "error",
        title: "全模型无任何荷载且未开启构件自重",
        summary: "当前模型在 D/L/W/E 工况下均无荷载且未计自重，计算结果将全为零。",
        fixAction: "enable_self_weight", fixLabel: "开启构件自重"
      });
    } else if (loadStats.caseSummary.D.items === 0 && !hasSW) {
      pushIssue({
        code: "LOAD-01", category: "load", severity: "warning",
        title: "恒载工况 (D) 为空且未开启构件自重",
        summary: "建议开启自动计入构件自重或补充恒载输入。",
        fixAction: "enable_self_weight", fixLabel: "开启构件自重"
      });
    }

    // LOAD-02: 活载工况为空（仅在 YJK 有板或常规建筑含多层且恒载存在时提醒）
    if (loadStats.caseSummary.L.items === 0 && (loadStats.slabTransferCheck.hasSlabs || (isYJK && members.length > 0))) {
      pushIssue({
        code: "LOAD-02", category: "load", severity: "warning",
        title: "活载工况 (L) 为空",
        summary: "已布置楼层/楼板但尚未输入任何楼面或杆件活荷载，请核实是否漏输活载。"
      });
    }

    // LOAD-03: YJK 楼板漏输荷载 / 导荷落空
    if (loadStats.slabTransferCheck.missingSlabs.length) {
      var ms = loadStats.slabTransferCheck.missingSlabs;
      pushIssue({
        code: "LOAD-03", category: "load", severity: "warning",
        title: "YJK 楼板未输入板面恒/活载（" + ms.length + " 块）",
        summary: "以下板块恒载与活载均为 0 kN/m²：" + ms.slice(0, 6).map(function (s) { return s.stdFloorName + "/" + s.slabId; }).join("、") + "。",
        yjkTargets: ms.map(function (s) { return { stdFloorId: s.stdFloorId, kind: "slabs", itemId: s.slabId }; })
      });
    }
    if (loadStats.slabTransferCheck.lossSlabs.length) {
      var ls = loadStats.slabTransferCheck.lossSlabs;
      var unsupFree = ls.filter(function (s) { return s.unsupported; });
      if (unsupFree.length) {
        pushIssue({
          code: "LOAD-03B", category: "load", severity: "error",
          title: "无支承导荷板（" + unsupFree.length + " 块）：无法传递荷载",
          summary: "以下导荷板四边均无梁/墙承托且角点均未连接柱或支座，板面荷载及自重无法导入结构，请补充承托梁、剪力墙或柱支承。",
          lines: unsupFree.slice(0, 6).map(function (s) {
            return s.slabId + "（面积 " + s.area + " m²）：周边 0 支承边、0 连通角点";
          }),
          areaIds: unsupFree.map(function (s) { return s.areaId; }).filter(function (x) { return x != null; })
        });
      }
      var otherLoss = ls.filter(function (s) { return !s.unsupported; });
      if (otherLoss.length) {
        pushIssue({
          code: "LOAD-03B", category: "load", severity: "warning",
          title: "楼板导荷不守恒/存在落空边（" + otherLoss.length + " 块，折损 " + loadStats.slabTransferCheck.lossPct + "%）",
          summary: "部分楼板边缘缺少承托梁导致板面荷载未能完整导至梁上，请核查楼板周边梁是否闭合。",
          lines: otherLoss.slice(0, 6).map(function (s) {
            return s.stdFloorName + "/" + s.slabId + "：板总载 " + round2(s.slabDead + s.slabLive) + " kN → 导梁 " + round2(s.beamDead + s.beamLive) + " kN";
          }),
          yjkTargets: otherLoss.map(function (s) { return { stdFloorId: s.stdFloorId, kind: "slabs", itemId: s.slabId }; })
        });
      }
    }

    // LOAD-04: 荷载方向疑似反向 / 量级异常
    var dirWarnMems = [], magWarnMems = [], magWarnNodes = [];
    ["D", "L"].forEach(function (cid) {
      var b = store[cid];
      if (!b) { return; }
      Object.keys(b.memLoads || {}).forEach(function (mid) {
        var m = members.find(function (x) { return String(x.id) === String(mid); });
        if (!m) { return; }
        var pA = nCoord[m.a], pB = nCoord[m.b];
        if (!pA || !pB) { return; }
        var isBeam = detectMemberRole(m, pA, pB, memDesignKind) === "beam";
        (b.memLoads[mid] || []).forEach(function (ld) {
          if (!ld || ld._selfWeight) { return; }
          if (ld.type === "udl") {
            if (isBeam && num(ld.q) > 1.0) { dirWarnMems.push(m.id); }
            if (Math.abs(num(ld.q)) > 300) { magWarnMems.push(m.id); }
          } else if (ld.type === "point") {
            if (isBeam && num(ld.P) > 5.0) { dirWarnMems.push(m.id); }
            if (Math.abs(num(ld.P)) > 5000) { magWarnMems.push(m.id); }
          } else if (ld.type === "trap") {
            if (isBeam && (num(ld.q1) > 1.0 || num(ld.q2) > 1.0)) { dirWarnMems.push(m.id); }
            if (Math.max(Math.abs(num(ld.q1)), Math.abs(num(ld.q2))) > 300) { magWarnMems.push(m.id); }
          }
        });
      });
      Object.keys(b.nodeLoads || {}).forEach(function (nid) {
        var nl = b.nodeLoads[nid];
        if (nl && Math.max(Math.abs(num(nl.fx)), Math.abs(num(nl.fy)), Math.abs(num(nl.fz))) > 50000) {
          magWarnNodes.push(Number(nid));
        }
      });
    });
    if (dirWarnMems.length) {
      pushIssue({
        code: "LOAD-04", category: "load", severity: "warning",
        title: "重力工况下存在向上荷载，疑似符号反向（" + uniq(dirWarnMems).length + " 根梁）",
        summary: "恒载/活载中水平梁局部荷载为正值（竖直向上），常规重力荷载应为负值（向下）：杆 #" + uniq(dirWarnMems).slice(0, 8).join(", #") + "。",
        memberIds: dirWarnMems
      });
    }
    if (magWarnMems.length || magWarnNodes.length) {
      pushIssue({
        code: "LOAD-04B", category: "load", severity: "warning",
        title: "荷载量级异常超大（疑似单位 N/kN 误输）",
        summary: "检测到杆件线载 > 300 kN/m 或节点集中力 > 50,000 kN，请核对输入单位是否为 kN。",
        memberIds: magWarnMems, nodeIds: magWarnNodes
      });
    }

    // LOAD-05: 单位面积质量异常（仅 YJK 有楼板或具有有效面积的多层楼层）
    if (loadStats.slabTransferCheck.hasSlabs) {
      var abnormalStories = loadStats.stories.filter(function (st) {
        return st.areaM2 > 4 && st.unitTotal != null && (st.unitTotal < 2.0 || st.unitTotal > 30.0);
      });
      if (abnormalStories.length) {
        pushIssue({
          code: "LOAD-05", category: "load", severity: "warning",
          title: "楼层单位面积荷载超出常见建筑范围（" + abnormalStories.length + " 层）",
          summary: "常见民用建筑楼面恒+活等效面载一般为 8~18 kN/m²，请核查：" +
            abnormalStories.map(function (s) { return s.name + "=" + s.unitTotal + "kN/m²"; }).join("、") + "。",
          nodeIds: abnormalStories.reduce(function (a, s) { return a.concat(s.nodeIds); }, [])
        });
      }
    }

    // LOAD-06: 同方向自动风荷载与手动风荷载同时存在（可能重复计入）
    (function () {
      function inspectBucketWind(b) {
        if (global.FrameLoadCases && typeof global.FrameLoadCases.inspectWindSources === "function") {
          return global.FrameLoadCases.inspectWindSources(b);
        }
        if (!b) { return { hasAuto: false, hasManual: false, autoCount: 0, manualCount: 0 }; }
        var autoNodes = (b._autoWind && b._autoWind.nodeLoads) || {};
        var autoCnt = 0, manCnt = 0;
        var cks = ["fx", "fy", "fz", "mx", "my", "mz"];
        Object.keys(autoNodes).forEach(function (nid) {
          var na = autoNodes[nid];
          if (na && cks.some(function (k) { return Math.abs(na[k] || 0) > 1e-12; })) { autoCnt++; }
        });
        Object.keys(b.nodeLoads || {}).forEach(function (nid) {
          var cur = b.nodeLoads[nid];
          if (!cur || !cks.some(function (k) { return Math.abs(cur[k] || 0) > 1e-12; })) { return; }
          var pa = autoNodes[nid];
          if (!pa || cks.some(function (k) { return Math.abs((cur[k] || 0) - (pa[k] || 0)) > 1e-6; })) { manCnt++; }
        });
        Object.keys(b.memLoads || {}).forEach(function (mid) {
          var arr = b.memLoads[mid];
          if (Array.isArray(arr) && arr.length) { manCnt += arr.length; }
        });
        Object.keys(b.areaLoads || {}).forEach(function (aid) {
          var al = b.areaLoads[aid];
          if (al && (Math.abs(al.qx || 0) > 1e-12 || Math.abs(al.qz != null ? al.qz : (al.qy || 0)) > 1e-12)) { manCnt++; }
        });
        return { hasAuto: autoCnt > 0, hasManual: manCnt > 0, autoCount: autoCnt, manualCount: manCnt };
      }
      var dupDirs = [];
      ["Wx", "Wy"].forEach(function (cid) {
        var st = inspectBucketWind(store && store[cid]);
        if (st.hasAuto && st.hasManual) {
          dupDirs.push(cid + "(自动" + st.autoCount + "项 + 手动" + st.manualCount + "项)");
        }
      });
      if (dupDirs.length) {
        pushIssue({
          id: "check_wind_dup_auto_manual",
          code: "LOAD-06", category: "load", stage: "param", severity: "warning",
          title: "同方向同时存在自动风荷载与手动风荷载，可能重复计入",
          summary: "检测到 " + dupDirs.join("、") + " 同时包含自动生成风荷载与手动输入风荷载；如非有意叠加，请取消勾选「自动风荷载」或清空手动风载。"
        });
      }
    })();

    // LOAD-06B: 反应谱地震状态提示（已启用但未计算或已过期时仅报 info，不阻断）
    if (ctx.rsCheck) {
      var rc = ctx.rsCheck;
      var specEnabled = (rc.enabled !== false) && (!ctx.autoLoads || ctx.autoLoads.spectrum !== false);
      if (specEnabled) {
        if (!rc.present) {
          pushIssue({
            id: "check_rs_missing",
            code: "LOAD-06B", category: "load", stage: "param", severity: "info",
            title: "已启用反应谱地震，但尚未运行反应谱计算 (Ex/Ey)",
            summary: "可在分析面板点击「计算反应谱」，或直接点击设计「⚡ 全过程」自动完成反应谱求解。",
            fixAction: "recalc_rs", fixLabel: "立即计算反应谱"
          });
        } else if (!rc.consistent) {
          pushIssue({
            id: "check_rs_stale",
            code: "LOAD-06B", category: "load", stage: "param", severity: "info",
            title: "反应谱结果已过期（模型或总信息地震参数已变更）",
            summary: (rc.diffs && rc.diffs.length ? ("差异项：" + rc.diffs.join("；") + "。") : "当前模型或地震参数与上次反应谱计算签名不一致。") + "可在分析面板重算或使用「⚡ 全过程」自动刷新。",
            fixAction: "recalc_rs", fixLabel: "重算反应谱"
          });
        }
      }
    }

    // LOAD-07: 荷载组合覆盖检查
    if (Array.isArray(combos)) {
      var activeIds = CASE_IDS.filter(function (cid) {
        return (cid === "D" && hasSW) || loadStats.caseSummary[cid].items > 0;
      });
      var covered = {};
      combos.forEach(function (c) {
        Object.keys((c && c.factors) || {}).forEach(function (k) {
          if (Math.abs(num(c.factors[k], 0)) > 1e-9) { covered[k.replace(/[+-]$/, "")] = true; }
        });
      });
      var uncovered = activeIds.filter(function (cid) { return !covered[cid]; });
      if (combos.length === 0 || uncovered.length > 0) {
        pushIssue({
          code: "LOAD-07", category: "load", severity: "warning",
          title: combos.length === 0 ? "荷载组合列表为空" : ("活跃工况未被任何荷载组合覆盖：" + uncovered.join(", ")),
          summary: "当前存在荷载但未参与规范组合，可能导致设计包络漏项。",
          fixAction: "reset_combos", fixLabel: "按规范重置组合"
        });
      }
    }

    // LOAD-08: YJK Layer 3 荷载替换归零 或 单层删梁引发楼板导荷边落空
    if (isYJK && ctx.yjkProject) {
      var l8Lines = [];
      var lov8 = ctx.yjkProject.storyLoadOverrides;
      if (lov8 && lov8.memberLoads) {
        Object.keys(lov8.memberLoads).forEach(function (k) {
          var byC = lov8.memberLoads[k];
          if (!byC) { return; }
          Object.keys(byC).forEach(function (cid) {
            var sp = byC[cid];
            if (sp && sp.mode === "replace" && (!Array.isArray(sp.loads) || sp.loads.length === 0)) {
              l8Lines.push(k + "（" + cid + " 工况）：Layer 3 采用 replace 模式将该杆标准层附加荷载清空，请确认非误操作");
            }
          });
        });
      }
      var cmL8 = ctx.yjkCompileMap || null;
      if (cmL8 && Array.isArray(cmL8.lostSlabSupportEdges) && cmL8.lostSlabSupportEdges.length) {
        // 仅报告因 Layer 3 单层排除梁或无梁导致的导荷边回退（按楼层+板汇总）
        var exclBeamsByStory = {};
        (cmL8.excludedItems || []).forEach(function (ex) {
          if (ex.category === "beams") { exclBeamsByStory[ex.storyId] = true; }
        });
        cmL8.lostSlabSupportEdges.forEach(function (le) {
          if (exclBeamsByStory[le.storyId]) {
            l8Lines.push(le.storyName + " · 楼板 " + le.slabId + " 边#" + (le.edgeIdx + 1) + " 缺少承托梁（疑似受本层删梁影响，D=" + le.forceD + "kN / L=" + le.forceL + "kN 已守恒回退至端节点）");
          }
        });
      }
      if (l8Lines.length) {
        pushIssue({
          code: "LOAD-08", category: "load", severity: "warning",
          title: "YJK Layer 3 荷载覆写/单层删梁导荷核查（" + l8Lines.length + " 处）",
          summary: "检测到单层 replace 荷载清空或因单层删梁导致的楼板导荷无梁边回退，请核实传力路径与荷载完整性。",
          lines: l8Lines.slice(0, 8)
        });
      }
    }

    // LOAD-09 ~ LOAD-14: YJK 工程经验级荷载校核规则
    if (isYJK && ctx.yjkProject && Array.isArray(ctx.yjkProject.stdFloors)) {
      var projE = ctx.yjkProject;
      var autoSwE = !!projE.autoSlabSelfWeight;
      var swTooLow = [], aspectBad = [], perimZero = [], outlierSlabs = [], openSlabs = [];
      projE.stdFloors.forEach(function (sfE) {
        var snMapE = {};
        (sfE.nodes || []).forEach(function (n) { snMapE[n.id] = n; });
        var xsAll = (sfE.nodes || []).map(function (n) { return n.x; });
        var ysAll = (sfE.nodes || []).map(function (n) { return n.y; });
        var minXE = xsAll.length ? Math.min.apply(null, xsAll) : 0;
        var maxXE = xsAll.length ? Math.max.apply(null, xsAll) : 0;
        var minYE = ysAll.length ? Math.min.apply(null, ysAll) : 0;
        var maxYE = ysAll.length ? Math.max.apply(null, ysAll) : 0;
        var slTotals = [];

        (sfE.slabs || []).forEach(function (sl) {
          var tgtS = { stdFloorId: sfE.id, kind: "slabs", itemId: sl.id };
          if (sl.isOpening) {
            openSlabs.push({ tgt: tgtS, desc: sfE.name + "/" + sl.id + "（板洞）" });
            return;
          }
          var ptsS = (sl.nodeIds || []).map(function (id) { return snMapE[id]; }).filter(Boolean);
          if (ptsS.length < 3) { return; }
          var tM = Math.max(0.04, num(sl.t, 0.12));
          var qD = Math.abs(num(sl.loads && sl.loads.D, 0));
          var qL = Math.abs(num(sl.loads && sl.loads.L, 0));
          var theoSW = 25 * tM;
          if (!autoSwE && qD > 1e-6 && qD < theoSW - 0.15) {
            swTooLow.push({ tgt: tgtS, desc: sfE.name + "/" + sl.id + " 总D=" + round2(qD) + " < 理论板自重" + round2(theoSW) });
          }
          if (global.FrameYJK && typeof global.FrameYJK.inspectSlabAspect === "function") {
            var asp = global.FrameYJK.inspectSlabAspect(ptsS);
            if ((sl.loadMode || "twoWay") === "twoWay" && asp.ratio >= 2.0) {
              aspectBad.push({ tgt: tgtS, desc: sfE.name + "/" + sl.id + " 长宽比=" + asp.ratio + "（建议改为 " + asp.suggestedMode + "）" });
            }
          }
          slTotals.push({ sl: sl, tgt: tgtS, tot: qD + qL, d: qD, l: qL });
        });

        // 同层板荷载离群检测（相对中位数 > 2.5×）
        if (slTotals.length >= 4) {
          var sortedT = slTotals.map(function (x) { return x.tot; }).sort(function (a, b) { return a - b; });
          var med = sortedT[Math.floor(sortedT.length / 2)];
          if (med > 1.0) {
            slTotals.forEach(function (x) {
              if (x.tot > med * 2.5 && x.tot - med > 3.0) {
                outlierSlabs.push({ tgt: x.tgt, desc: sfE.name + "/" + x.sl.id + " (D+L=" + round2(x.tot) + ", 中位=" + round2(med) + ")" });
              }
            });
          }
        }

        // 外圈周边梁无直接恒载（疑似漏输外墙/幕墙线荷载）
        if (maxXE - minXE > 2 && maxYE - minYE > 2) {
          (sfE.beams || []).forEach(function (bm) {
            var A = snMapE[bm.a], B = snMapE[bm.b];
            if (!A || !B) { return; }
            var onPerim = (Math.abs(A.x - minXE) < 0.08 && Math.abs(B.x - minXE) < 0.08) ||
                          (Math.abs(A.x - maxXE) < 0.08 && Math.abs(B.x - maxXE) < 0.08) ||
                          (Math.abs(A.y - minYE) < 0.08 && Math.abs(B.y - minYE) < 0.08) ||
                          (Math.abs(A.y - maxYE) < 0.08 && Math.abs(B.y - maxYE) < 0.08);
            if (!onPerim) { return; }
            var hasDirectD = (bm.loads && Array.isArray(bm.loads.D) ? bm.loads.D : []).some(function (ld) {
              return ld && !ld._fromSlab && !ld._selfWeight && (Math.abs(num(ld.q, 0)) > 1e-6 || Math.abs(num(ld.P, 0)) > 1e-6 || Math.abs(num(ld.q1, 0)) > 1e-6 || Math.abs(num(ld.q2, 0)) > 1e-6);
            });
            if (!hasDirectD) {
              perimZero.push({ tgt: { stdFloorId: sfE.id, kind: "beams", itemId: bm.id }, desc: sfE.name + "/" + bm.id });
            }
          });
        }
      });

      if (swTooLow.length) {
        pushIssue({
          code: "LOAD-09", category: "load", severity: "warning",
          title: "未开自动板自重，且板恒载低于理论自重（" + swTooLow.length + " 块）",
          summary: "当前未开启「自动考虑板自重」，但以下楼板输入恒载 D 小于 25×t，疑似只输了面层附加恒载，建议开启自动板自重或核对。",
          lines: swTooLow.slice(0, 8).map(function (x) { return x.desc; }),
          yjkTargets: swTooLow.map(function (x) { return x.tgt; })
        });
      }
      if (aspectBad.length) {
        pushIssue({
          code: "LOAD-10", category: "load", severity: "warning",
          title: "楼板长宽比 ≥ 2.0 仍设为双向导荷（" + aspectBad.length + " 块）",
          summary: "依据 GB 50010 经验判别，长宽比 ≥ 2.0 的狭长板宜按单向板导荷（oneWayX/oneWayY），否则可能低估长边支承梁荷载。",
          lines: aspectBad.slice(0, 8).map(function (x) { return x.desc; }),
          yjkTargets: aspectBad.map(function (x) { return x.tgt; })
        });
      }
      if (perimZero.length) {
        pushIssue({
          code: "LOAD-11", category: "load", severity: "info",
          title: "外圈周边梁未输入外墙/幕墙线荷载（" + perimZero.length + " 根）",
          summary: "建筑外围梁通常承担外填充墙、幕墙或女儿墙线荷载，请确认以下梁是否漏输（可在左侧使用「填充墙计算器」快捷布置）。",
          lines: perimZero.slice(0, 8).map(function (x) { return x.desc; }),
          yjkTargets: perimZero.map(function (x) { return x.tgt; })
        });
      }
      if (outlierSlabs.length) {
        pushIssue({
          code: "LOAD-12", category: "load", severity: "warning",
          title: "同标准层楼板荷载离群突变（" + outlierSlabs.length + " 块）",
          summary: "以下楼板面载相对同层中位数显著偏高（>2.5×），请核实是否误输单位或漏标机房/覆土。",
          lines: outlierSlabs.slice(0, 8).map(function (x) { return x.desc; }),
          yjkTargets: outlierSlabs.map(function (x) { return x.tgt; })
        });
      }
      if (global.FrameYJK && typeof global.FrameYJK.computeStoryLoadTable === "function") {
        var sltE = global.FrameYJK.computeStoryLoadTable(projE);
        var jumpRows = (sltE.rows || []).filter(function (r) { return r.isJump; });
        if (jumpRows.length) {
          pushIssue({
            code: "LOAD-13", category: "load", severity: "warning",
            title: "算前相邻层单位面积荷载比突变（" + jumpRows.length + " 层）",
            summary: "相邻自然层单位面积恒+活荷载比值超出 0.65~1.45 常规范围，请打开「荷载→逐层统计表」复核突变层。",
            lines: jumpRows.slice(0, 8).map(function (r) {
              return r.name + "：" + r.unitTotal + " kN/m²（较下层比值 " + r.ratioToPrev + "）";
            })
          });
        }
      }
      if (openSlabs.length) {
        pushIssue({
          code: "LOAD-14", category: "load", severity: "info",
          title: "存在板洞/楼梯洞区域（" + openSlabs.length + " 处）",
          summary: "已标记为板洞的区域已跳过板自重与面载导荷；如为楼梯间或设备井道，请确认洞边梁上是否已补输楼梯梯段/井道传导线荷载。",
          lines: openSlabs.slice(0, 8).map(function (x) { return x.desc; }),
          yjkTargets: openSlabs.map(function (x) { return x.tgt; })
        });
      }
    }

    // L4-AUDIT: 四层架构局部修改审图台账（其实叫第四层不妥，实为处理流程；供工程师与审图集中确认）
    var l4Audit = null;
    if (isYJK && ctx.yjkProject && global.FrameYJK && typeof global.FrameYJK.getStoryOverridesSummary === "function") {
      var l3SumA = global.FrameYJK.getStoryOverridesSummary(ctx.yjkProject);
      var cmA = ctx.yjkCompileMap || null;
      var spMCount = (ctx.yjkProject.spaceLayer && Array.isArray(ctx.yjkProject.spaceLayer.members)) ? ctx.yjkProject.spaceLayer.members.length : 0;
      var spACount = (ctx.yjkProject.spaceLayer && Array.isArray(ctx.yjkProject.spaceLayer.areas)) ? ctx.yjkProject.spaceLayer.areas.length : 0;
      var splitCnt = (cmA && cmA.splitNodes) ? Object.keys(cmA.splitNodes).length : 0;
      var exclCnt = (cmA && Array.isArray(cmA.excludedItems)) ? cmA.excludedItems.length : 0;
      l4Audit = {
        totalOverrides: l3SumA.total,
        modelCount: l3SumA.modelCount,
        loadCount: l3SumA.loadCount,
        excludedCount: exclCnt,
        spaceMemberCount: spMCount,
        spaceAreaCount: spACount,
        splitNodeCount: splitCnt,
        items: l3SumA.items
      };
      if (l3SumA.total > 0 || spMCount > 0 || spACount > 0 || splitCnt > 0) {
        var audLines = [
          "Layer 2 空间层补充：" + spMCount + " 根空间杆件 / " + spACount + " 块空间面",
          "Layer 3 单层局部修改：建模类 " + l3SumA.modelCount + " 处（含单层排除 " + exclCnt + " 处）、荷载类 " + l3SumA.loadCount + " 处",
          "Layer 4（实为处理流程）自动接触打断交点：" + splitCnt + " 处"
        ];
        l3SumA.items.slice(0, 8).forEach(function (it) {
          audLines.push("[" + (it.scope === "load" ? "荷载" : "建模") + "] " + it.storyName + " · " + it.itemId + " · " + it.label + (it.diffText ? (" (" + it.diffText + ")") : ""));
        });
        pushIssue({
          code: "L4-AUDIT", category: "code", severity: "info",
          title: "四层架构局部修改审图台账（L2:" + (spMCount + spACount) + " · L3:" + l3SumA.total + " · L4打断:" + splitCnt + "，注：L4实为处理流程）",
          summary: "本模型使用了空间层补充或单层局部覆写/排除，请在全楼 3D「👁 构件修改 / 👁 荷载修改」与模型核查「四层差异」中逐项确认。",
          lines: audLines
        });
      }
    }

    /* ---------- 5. 规范参数与平衡 (CODE-01 ~ CODE-02) ---------- */

    // CODE-01 已移入指标报告「合理性判断」章节（纯输入侧检查不再包含结果反力平衡）

    // CODE-02: 斜杆分类提醒 & 地下室参数一致性
    var inclinedAutoMems = [];
    members.forEach(function (m) {
      if (memDesignKind[m.id] && memDesignKind[m.id] !== "auto") { return; }
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB) { return; }
      var h = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]), v = Math.abs(pB[2] - pA[2]);
      if (h + v < 1e-4) { return; }
      var ang = Math.atan2(v, h) * 180 / Math.PI;
      if (ang > 25 && ang < 65) { inclinedAutoMems.push(m.id); }
    });
    if (inclinedAutoMems.length) {
      pushIssue({
        code: "CODE-02", category: "code", severity: "info",
        title: "存在倾斜杆件按默认规则自动归类（" + inclinedAutoMems.length + " 根）",
        summary: "倾角介于 25°~65° 的斜杆已自动识别为斜撑（杆 #" + inclinedAutoMems.slice(0, 8).join(", #") + "），如需按斜柱/斜梁设计请在属性面板手动指定。",
        memberIds: inclinedAutoMems
      });
    }
    if (isYJK && cfg.basementStories != null) {
      var yjkBaseCnt = (ctx.yjkProject.storyAssembly || []).filter(function (st) { return !!st.isBasement; }).length;
      if (Number(cfg.basementStories) !== yjkBaseCnt) {
        pushIssue({
          code: "CODE-02B", category: "code", severity: "warning",
          title: "地下室层数与总信息设置不一致",
          summary: "楼层组装表中标记为地下室的层数为 " + yjkBaseCnt + " 层，而总信息中为 " + Number(cfg.basementStories) + " 层，请核对嵌固端设置。"
        });
      }
    }

    /* ---------- 6. 超常规预警 (ABN-01 ~ ABN-22：不一定是错的，提请设计人员核实) ---------- */
    var abnSpanDepthHi = [], abnSpanDepthLo = [], abnDepthWidth = [], abnLongSpan = [], abnCantilever = [];
    var abnColSmallOrSlender = [], abnShortCol = [], abnFlatCol = [];
    var abnWallThk = [], abnSlabThk = [], abnSlabSpan = [];
    var abnSlabMissingOne = [], abnSlabLoadRange = [], abnMemLoadRange = [], abnNodeLoadRange = [];
    var abnConcGrade = [], abnBeamColMismatch = [];

    // 预构建用于自定义规则与 ABN 的构件指标快照
    var evalMembers = [];
    var evalAreas = [];
    var evalSlabs = [];
    var evalNodes = [];
    var degTotal = {};
    members.forEach(function (m) { degTotal[m.a] = (degTotal[m.a] || 0) + 1; degTotal[m.b] = (degTotal[m.b] || 0) + 1; });
    areas.forEach(function (a) { (a.nodes || []).forEach(function (nid) { degTotal[nid] = (degTotal[nid] || 0) + 1; }); });

    var colsByNode = {};
    members.forEach(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB) { return; }
      var L = dist3(pA, pB);
      if (L < 1e-4) { return; }
      var role = detectMemberRole(m, pA, pB, memDesignKind);
      var sec = memSec[m.id] || { type: "rect", b: 0.3, h: 0.5 };
      var mat = memMat[m.id] || { label: "C30" };
      var lblMat = String(mat.label || "C30").toUpperCase();
      var isSteel = /^Q\d|STEEL|钢/.test(lblMat);
      var isConc = !isSteel && (/^C\d/i.test(lblMat) || materialUnitWeight(mat) === 25.0);
      var cGrade = concreteGradeNum(mat);
      var hSec = (sec.type === "circle" || sec.type === "pipe") ? num(sec.d, 0.4) : num(sec.h, 0.5);
      var bSec = (sec.type === "circle" || sec.type === "pipe") ? num(sec.d, 0.4) : num(sec.b, 0.3);
      var minDim = sectionMinDim(sec), maxDim = sectionMaxDim(sec);
      var spanToDepth = (hSec > 1e-6) ? (L / hSec) : 0;
      var depthToWidth = (bSec > 1e-6) ? (hSec / bSec) : 0;
      var slenderness = (minDim > 1e-6) ? (L / minDim) : 0;
      var secAspect = (minDim > 1e-6) ? (maxDim / minDim) : 1;
      var isCant = (degTotal[m.a] === 1 && !hasAnyBC(nMap[m.a] && nMap[m.a].bc, is3D)) ||
                   (degTotal[m.b] === 1 && !hasAnyBC(nMap[m.b] && nMap[m.b].bc, is3D));

      var udlMax = 0, udlMinPos = Infinity;
      ["D", "L"].forEach(function (cid) {
        var arr = store[cid] && store[cid].memLoads && store[cid].memLoads[m.id];
        if (!Array.isArray(arr)) { return; }
        arr.forEach(function (ld) {
          if (!ld || ld._selfWeight || ld._fromSlab) { return; }
          var qv = ld.type === "udl" ? Math.abs(num(ld.q)) : (ld.type === "trap" ? Math.max(Math.abs(num(ld.q1)), Math.abs(num(ld.q2))) : 0);
          if (qv > 1e-9) {
            if (qv > udlMax) { udlMax = qv; }
            if (qv < udlMinPos) { udlMinPos = qv; }
          }
        });
      });
      var ecc = memEcc[m.id];
      var eccMaxMm = ecc ? Math.max(
        Math.hypot(num(ecc.dxA), num(ecc.dyA), num(ecc.dzA)),
        Math.hypot(num(ecc.dxB), num(ecc.dyB), num(ecc.dzB))
      ) * 1000 : 0;

      evalMembers.push({
        id: m.id, role: role, material: lblMat, isConcrete: isConc, isSteel: isSteel,
        length: round3(L), spanToDepth: round2(spanToDepth), depthToWidth: round2(depthToWidth),
        slenderness: round2(slenderness), secMinMm: Math.round(minDim * 1000), secMaxMm: Math.round(maxDim * 1000),
        secAspect: round2(secAspect), concGrade: cGrade,
        memUdlMax: round2(udlMax), memUdlMin: isFinite(udlMinPos) ? round3(udlMinPos) : 0,
        eccMaxMm: round2(eccMaxMm), isCantilever: isCant
      });

      // ABN-01 ~ ABN-05: 梁超常规检查
      if (role === "beam") {
        var maxSD = isSteel ? 25 : 18;
        if (L >= 1.5 && spanToDepth > maxSD) {
          abnSpanDepthHi.push({ id: m.id, desc: "梁#" + m.id + " L/h=" + round2(spanToDepth) + " (L=" + round2(L) + "m, h=" + Math.round(hSec * 1000) + "mm)" });
        }
        if (L >= 1.0 && spanToDepth > 0 && spanToDepth < 4.0) {
          abnSpanDepthLo.push({ id: m.id, desc: "梁#" + m.id + " L/h=" + round2(spanToDepth) + " (深梁/短梁)" });
        }
        if (isConc && sec.type === "rect" && (depthToWidth > 4.0 || depthToWidth < 1.0)) {
          abnDepthWidth.push({ id: m.id, desc: "梁#" + m.id + " " + Math.round(bSec * 1000) + "×" + Math.round(hSec * 1000) + " (h/b=" + round2(depthToWidth) + ")" });
        }
        if (L > (isSteel ? 18.0 : 12.0)) {
          abnLongSpan.push({ id: m.id, desc: "梁#" + m.id + " 跨度 " + round2(L) + "m" });
        }
        if (isCant && L > 2.5) {
          abnCantilever.push({ id: m.id, desc: "悬挑梁#" + m.id + " 挑长 " + round2(L) + "m" });
        }
      }
      // ABN-06 ~ ABN-08: 柱超常规检查
      if (role === "col") {
        (colsByNode[m.a] = colsByNode[m.a] || []).push({ id: m.id, bSec: bSec, hSec: hSec, minDim: minDim, maxDim: maxDim });
        (colsByNode[m.b] = colsByNode[m.b] || []).push({ id: m.id, bSec: bSec, hSec: hSec, minDim: minDim, maxDim: maxDim });
        if ((isConc && minDim < 0.299) || slenderness > 18) {
          abnColSmallOrSlender.push({ id: m.id, desc: "柱#" + m.id + " 最小边=" + Math.round(minDim * 1000) + "mm, H/b=" + round2(slenderness) });
        }
        if (isConc && maxDim > 0 && (L / maxDim) < 4.0) {
          abnShortCol.push({ id: m.id, desc: "短柱#" + m.id + " H/hc=" + round2(L / maxDim) + " (λ≈" + round2(L / (2 * maxDim)) + ")" });
        }
        if (sec.type === "rect" && secAspect > 3.0) {
          abnFlatCol.push({ id: m.id, desc: "柱#" + m.id + " 高宽比=" + round2(secAspect) });
        }
      }
      // ABN-14: 梁线荷载异常大或极小
      if (udlMax > 80 || (isFinite(udlMinPos) && udlMinPos < 0.2)) {
        abnMemLoadRange.push({
          id: m.id,
          desc: "杆#" + m.id + (udlMax > 80 ? (" 线载超大 " + round2(udlMax) + " kN/m") : (" 线载极小 " + round3(udlMinPos) + " kN/m"))
        });
      }
      // ABN-19: 混凝土标号偏低或超高强
      if (cGrade > 0 && (cGrade < 25 || cGrade > 60)) {
        abnConcGrade.push({ id: m.id, desc: "杆#" + m.id + " 标号 C" + cGrade });
      }
    });

    // ABN-20: 节点区梁柱截面悬殊
    members.forEach(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB || detectMemberRole(m, pA, pB, memDesignKind) !== "beam") { return; }
      var sec = memSec[m.id] || { type: "rect", b: 0.3, h: 0.5 };
      var bBeam = (sec.type === "circle" || sec.type === "pipe") ? num(sec.d) : num(sec.b, 0.3);
      var hBeam = (sec.type === "circle" || sec.type === "pipe") ? num(sec.d) : num(sec.h, 0.5);
      var colsEnd = (colsByNode[m.a] || []).concat(colsByNode[m.b] || []);
      for (var ci = 0; ci < colsEnd.length; ci++) {
        var col = colsEnd[ci];
        if (bBeam > col.maxDim + 0.05 || hBeam > col.maxDim * 1.8) {
          abnBeamColMismatch.push({
            id: m.id,
            desc: "梁#" + m.id + "(" + Math.round(bBeam * 1000) + "×" + Math.round(hBeam * 1000) + ") 与 柱#" + col.id + "(宽" + Math.round(col.maxDim * 1000) + "mm) 截面悬殊"
          });
          break;
        }
      }
    });

    // ABN-09 & ABN-10 (面单元：剪力墙与水平壳板)
    areas.forEach(function (a) {
      var pts = (a.nodes || []).map(function (nid) { return nCoord[nid]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var qg = checkQuadGeometry(pts);
      var asec = areaSec[a.id] || { t: 0.2 };
      var tVal = num(asec.t, 0.2);
      var tMm = Math.round(tVal * 1000);
      var role = detectAreaRole(a, pts);
      var zMinA = Math.min.apply(null, pts.map(function (p) { return p[2]; }));
      var zMaxA = Math.max.apply(null, pts.map(function (p) { return p[2]; }));
      var hw = zMaxA - zMinA;
      evalAreas.push({
        id: a.id, role: role, thicknessMm: tMm, area: round2(qg.area),
        aspect: round2(qg.aspect), height: round2(hw),
        heightToThickness: tVal > 1e-6 ? round2(hw / tVal) : 0
      });
      if (role === "wall" && (tMm < 160 || tMm > 600)) {
        abnWallThk.push({ id: a.id, desc: "剪力墙#" + a.id + " 墙厚 " + tMm + "mm" });
      }
      if (role === "slab" && (tMm < 100 || tMm > 250)) {
        abnSlabThk.push({ id: a.id, desc: "壳楼板#" + a.id + " 板厚 " + tMm + "mm" });
      }
    });

    // ABN-10 ~ ABN-13: YJK 楼板厚度、跨厚比、单项漏载与板载范围
    if (isYJK && ctx.yjkProject && Array.isArray(ctx.yjkProject.stdFloors)) {
      ctx.yjkProject.stdFloors.forEach(function (sf) {
        var snMap = {};
        (sf.nodes || []).forEach(function (sn) { snMap[sn.id] = sn; });
        (sf.slabs || []).forEach(function (sl) {
          if (sl && sl.isOpening) { return; }
          var pts = (sl.nodeIds || []).map(function (id) { return snMap[id]; }).filter(Boolean);
          if (pts.length < 3) { return; }
          var xs = pts.map(function (p) { return p.x; }), ys = pts.map(function (p) { return p.y; });
          var lx = Math.max.apply(null, xs) - Math.min.apply(null, xs);
          var ly = Math.max.apply(null, ys) - Math.min.apply(null, ys);
          var shortSpan = Math.min(lx, ly), longSpan = Math.max(lx, ly);
          var tM = num(sl.t != null ? sl.t : sl.thickness, 0.12);
          var tMm = Math.round(tM * 1000);
          var spanToThk = tM > 1e-6 ? (shortSpan / tM) : 0;
          var qD = Math.abs((sl.loads && sl.loads.D != null) ? num(sl.loads.D, 0) : num(sl.qDead, 0));
          var qL = Math.abs((sl.loads && sl.loads.L != null) ? num(sl.loads.L, 0) : num(sl.qLive, 0));
          var areaSl = polygonArea3D(pts.map(function (p) { return [p.x, p.y, 0]; }));
          var tgt = { stdFloorId: sf.id, kind: "slabs", itemId: sl.id };
          evalSlabs.push({
            id: sl.id, stdFloorId: sf.id, stdFloorName: sf.name,
            thicknessMm: tMm, shortSpan: round2(shortSpan), longSpan: round2(longSpan),
            spanToThickness: round2(spanToThk), qDead: round2(qD), qLive: round2(qL), area: round2(areaSl),
            loadMode: sl.loadMode || "twoWay"
          });
          if (tMm < 100 || tMm > 250) {
            abnSlabThk.push({ tgt: tgt, desc: sf.name + "/" + sl.id + " 板厚 " + tMm + "mm" });
          }
          var limST = (sl.loadMode === "oneWayX" || sl.loadMode === "oneWayY") ? 32 : 40;
          if (shortSpan > 6.0 || (shortSpan > 1.0 && spanToThk > limST)) {
            abnSlabSpan.push({ tgt: tgt, desc: sf.name + "/" + sl.id + " 短跨=" + round2(shortSpan) + "m, l0/h=" + round2(spanToThk) });
          }
          if ((qD <= 1e-6 && qL > 1e-6) || (qD > 1e-6 && qL <= 1e-6)) {
            abnSlabMissingOne.push({ tgt: tgt, desc: sf.name + "/" + sl.id + (qD <= 1e-6 ? " 漏输恒载(D=0)" : " 漏输活载(L=0)") });
          }
          if ((qD > 1e-6 && (qD < 2.0 || qD > 15.0)) || (qL > 1e-6 && (qL < 0.5 || qL > 12.0))) {
            abnSlabLoadRange.push({ tgt: tgt, desc: sf.name + "/" + sl.id + " D=" + round2(qD) + " / L=" + round2(qL) + " kN/m²" });
          }
        });
      });
    } else {
      // 自由模型导荷板 (a.etype === "slab") 的跨厚比、单项漏载与板载范围检查
      var dAlAbn = (store && store.D && store.D.areaLoads) || {};
      var lAlAbn = (store && store.L && store.L.areaLoads) || {};
      (areas || []).forEach(function (a) {
        if (!a || a.etype !== "slab" || !a.nodes || a.nodes.length < 3) { return; }
        var pts = a.nodes.map(function (nid) { return nCoord[nid]; }).filter(Boolean);
        if (pts.length < 3) { return; }
        var xs = pts.map(function (p) { return p[0]; }), ys = pts.map(function (p) { return p[1]; });
        var lx = Math.max.apply(null, xs) - Math.min.apply(null, xs);
        var ly = Math.max.apply(null, ys) - Math.min.apply(null, ys);
        var shortSpan = Math.min(lx, ly), longSpan = Math.max(lx, ly);
        var asec = (areaSec || {})[a.id] || { t: a.t || 0.12 };
        var tM = num(asec.t, 0.12);
        var tMm = Math.round(tM * 1000);
        var spanToThk = tM > 1e-6 ? (shortSpan / tM) : 0;
        var qD = Math.abs(num(dAlAbn[a.id] && dAlAbn[a.id].qz, 0));
        var qL = Math.abs(num(lAlAbn[a.id] && lAlAbn[a.id].qz, 0));
        var areaSl = polygonArea3D(pts);
        var lMode = a.loadMode || "twoWay";
        evalSlabs.push({
          id: "S" + a.id, areaId: a.id, stdFloorName: "自由模型",
          thicknessMm: tMm, shortSpan: round2(shortSpan), longSpan: round2(longSpan),
          spanToThickness: round2(spanToThk), qDead: round2(qD), qLive: round2(qL), area: round2(areaSl),
          loadMode: lMode
        });
        var limST = (lMode === "oneWayX" || lMode === "oneWayY") ? 32 : 40;
        if (shortSpan > 6.0 || (shortSpan > 1.0 && spanToThk > limST)) {
          abnSlabSpan.push({ id: a.id, desc: "导荷板#" + a.id + " 短跨=" + round2(shortSpan) + "m, l0/h=" + round2(spanToThk) });
        }
        if ((qD <= 1e-6 && qL > 1e-6) || (qD > 1e-6 && qL <= 1e-6)) {
          abnSlabMissingOne.push({ id: a.id, desc: "导荷板#" + a.id + (qD <= 1e-6 ? " 漏输恒载(D=0)" : " 漏输活载(L=0)") });
        }
        if ((qD > 1e-6 && (qD < 2.0 || qD > 15.0)) || (qL > 1e-6 && (qL < 0.5 || qL > 12.0))) {
          abnSlabLoadRange.push({ id: a.id, desc: "导荷板#" + a.id + " D=" + round2(qD) + " / L=" + round2(qL) + " kN/m²" });
        }
      });
    }

    // ABN-15: 节点集中荷载异常大或极小 + evalNodes 采集
    nodes.forEach(function (n) {
      var fMax = 0, mMax = 0, fMinPos = Infinity;
      CASE_IDS.forEach(function (cid) {
        var nl = store[cid] && store[cid].nodeLoads && store[cid].nodeLoads[n.id];
        if (!nl) { return; }
        var fm = Math.max(Math.abs(num(nl.fx)), Math.abs(num(nl.fy)), Math.abs(num(nl.fz)));
        var mm = Math.max(Math.abs(num(nl.mx)), Math.abs(num(nl.my)), Math.abs(num(nl.mz)));
        if (fm > fMax) { fMax = fm; }
        if (mm > mMax) { mMax = mm; }
        if (fm > 1e-9 && fm < fMinPos) { fMinPos = fm; }
      });
      evalNodes.push({
        id: n.id, z: round3(nCoord[n.id][2]),
        forceMax: round2(fMax), momentMax: round2(mMax),
        hasSupport: hasAnyBC(n.bc, is3D)
      });
      if (fMax > 2000 || (isFinite(fMinPos) && fMinPos < 0.1)) {
        abnNodeLoadRange.push({
          id: n.id,
          desc: "节点#" + n.id + (fMax > 2000 ? (" 集中力超大 " + round2(fMax) + " kN") : (" 集中力极小 " + round3(fMinPos) + " kN"))
        });
      }
    });

    // 推送 ABN-01 ~ ABN-15 & ABN-19 ~ ABN-20
    if (abnSpanDepthHi.length) {
      pushIssue({
        code: "ABN-01", category: "abnormal", severity: "warning",
        title: "超常规预警：梁跨高比过大（" + abnSpanDepthHi.length + " 根）",
        summary: "部分梁跨高比超出常规范围（RC 梁 L/h > 18 或钢梁 > 25），不一定是错误但易出现挠度/裂缝偏大，提请核实。",
        lines: abnSpanDepthHi.slice(0, 6).map(function (x) { return x.desc; }),
        memberIds: abnSpanDepthHi.map(function (x) { return x.id; })
      });
    }
    if (abnSpanDepthLo.length) {
      pushIssue({
        code: "ABN-02", category: "abnormal", severity: "warning",
        title: "超常规预警：梁跨高比过小 / 深梁（" + abnSpanDepthLo.length + " 根）",
        summary: "存在 L/h < 4.0 的深梁或短粗梁，普通梁平截面假定存在偏差，提请按深梁/短梁构造复核。",
        lines: abnSpanDepthLo.slice(0, 6).map(function (x) { return x.desc; }),
        memberIds: abnSpanDepthLo.map(function (x) { return x.id; })
      });
    }
    if (abnDepthWidth.length) {
      pushIssue({
        code: "ABN-03", category: "abnormal", severity: "warning",
        title: "超常规预警：梁截面高宽比异常（" + abnDepthWidth.length + " 根）",
        summary: "混凝土梁 h/b > 4.0（过瘦高）或 h/b < 1.0（宽扁梁），提请核查侧向稳定、施工振捣或扁梁锚固要求。",
        lines: abnDepthWidth.slice(0, 6).map(function (x) { return x.desc; }),
        memberIds: abnDepthWidth.map(function (x) { return x.id; })
      });
    }
    if (abnLongSpan.length) {
      pushIssue({
        code: "ABN-04", category: "abnormal", severity: "warning",
        title: "超常规预警：特大跨度梁（" + abnLongSpan.length + " 根）",
        summary: "存在跨度 > 12m (RC) 或 > 18m (钢) 的大跨梁，提请重点关注长期挠度、预起拱与竖向地震作用。",
        lines: abnLongSpan.slice(0, 6).map(function (x) { return x.desc; }),
        memberIds: abnLongSpan.map(function (x) { return x.id; })
      });
    }
    if (abnCantilever.length) {
      pushIssue({
        code: "ABN-05", category: "abnormal", severity: "warning",
        title: "超常规预警：大悬挑构件（" + abnCantilever.length + " 根）",
        summary: "悬挑伸出长度超过 2.5m，提请重点复核抗倾覆、支座锚固、竖向地震与裂缝宽度。",
        lines: abnCantilever.slice(0, 6).map(function (x) { return x.desc; }),
        memberIds: abnCantilever.map(function (x) { return x.id; })
      });
    }
    if (abnColSmallOrSlender.length) {
      pushIssue({
        code: "ABN-06", category: "abnormal", severity: "warning",
        title: "超常规预警：柱截面偏小或细长柱（" + abnColSmallOrSlender.length + " 根）",
        summary: "混凝土柱边长 < 300mm 或柱长细比 H/b > 18，提请核查抗震最小截面与二阶稳定效应。",
        lines: abnColSmallOrSlender.slice(0, 6).map(function (x) { return x.desc; }),
        memberIds: abnColSmallOrSlender.map(function (x) { return x.id; })
      });
    }
    if (abnShortCol.length) {
      pushIssue({
        code: "ABN-07", category: "abnormal", severity: "warning",
        title: "超常规预警：短柱 / 超短柱剪跨比风险（" + abnShortCol.length + " 根）",
        summary: "混凝土柱净高与截面高度比 H/hc < 4.0（剪跨比 λ < 2），抗震易发生剪切脆性破坏，提请核查箍筋全高加密。",
        lines: abnShortCol.slice(0, 6).map(function (x) { return x.desc; }),
        memberIds: abnShortCol.map(function (x) { return x.id; })
      });
    }
    if (abnFlatCol.length) {
      pushIssue({
        code: "ABN-08", category: "abnormal", severity: "warning",
        title: "超常规预警：柱截面扁平比过大（" + abnFlatCol.length + " 根）",
        summary: "矩形柱截面长宽比 > 3.0，已接近异形柱或短肢剪力墙范畴，提请核对规范界定与弱轴配筋。",
        lines: abnFlatCol.slice(0, 6).map(function (x) { return x.desc; }),
        memberIds: abnFlatCol.map(function (x) { return x.id; })
      });
    }
    if (abnWallThk.length) {
      pushIssue({
        code: "ABN-09", category: "abnormal", severity: "warning",
        title: "超常规预警：剪力墙过薄或超厚（" + abnWallThk.length + " 片）",
        summary: "剪力墙厚度 < 160mm 或 > 600mm，提请核对抗震最小墙厚要求或超厚墙体自重与温度收缩配筋。",
        lines: abnWallThk.slice(0, 6).map(function (x) { return x.desc; }),
        areaIds: abnWallThk.map(function (x) { return x.id; })
      });
    }
    if (abnSlabThk.length) {
      pushIssue({
        code: "ABN-10", category: "abnormal", severity: "warning",
        title: "超常规预警：楼板厚度过薄或过厚（" + abnSlabThk.length + " 块）",
        summary: "现浇楼板厚 < 100mm 或 > 250mm，提请核查挠度裂缝控制或厚板自重与转换板构造。",
        lines: abnSlabThk.slice(0, 6).map(function (x) { return x.desc; }),
        areaIds: abnSlabThk.filter(function (x) { return x.id != null; }).map(function (x) { return x.id; }),
        yjkTargets: abnSlabThk.filter(function (x) { return x.tgt; }).map(function (x) { return x.tgt; })
      });
    }
    if (abnSlabSpan.length) {
      pushIssue({
        code: "ABN-11", category: "abnormal", severity: "warning",
        title: "超常规预警：楼板大跨度或板跨厚比过大（" + abnSlabSpan.length + " 块）",
        summary: "楼板短跨 > 6m 或板跨厚比超常规（双向 > 40 / 单向 > 32），提请核查板挠度与裂缝。",
        lines: abnSlabSpan.slice(0, 6).map(function (x) { return x.desc; }),
        yjkTargets: abnSlabSpan.map(function (x) { return x.tgt; })
      });
    }
    if (abnSlabMissingOne.length) {
      pushIssue({
        code: "ABN-12", category: "abnormal", severity: "warning",
        title: "超常规预警：楼面单项漏输恒载或活载（" + abnSlabMissingOne.length + " 块）",
        summary: "以下板块仅输入了恒载或仅输入了活载，另一项为 0 kN/m²，提请核实是否漏输。",
        lines: abnSlabMissingOne.slice(0, 6).map(function (x) { return x.desc; }),
        yjkTargets: abnSlabMissingOne.map(function (x) { return x.tgt; })
      });
    }
    if (abnSlabLoadRange.length) {
      pushIssue({
        code: "ABN-13", category: "abnormal", severity: "warning",
        title: "超常规预警：楼面恒/活载异常偏大或偏小（" + abnSlabLoadRange.length + " 块）",
        summary: "楼板恒载不在 2~15 kN/m² 或活载不在 0.5~12 kN/m² 常见区间，提请核查房间用途与单位。",
        lines: abnSlabLoadRange.slice(0, 6).map(function (x) { return x.desc; }),
        yjkTargets: abnSlabLoadRange.map(function (x) { return x.tgt; })
      });
    }
    if (abnMemLoadRange.length) {
      pushIssue({
        code: "ABN-14", category: "abnormal", severity: "warning",
        title: "超常规预警：梁上线荷载异常偏大或极小（" + abnMemLoadRange.length + " 根）",
        summary: "手动输入的杆件线荷载 > 80 kN/m 或非零但 < 0.2 kN/m，提请核查小数点及单位。",
        lines: abnMemLoadRange.slice(0, 6).map(function (x) { return x.desc; }),
        memberIds: abnMemLoadRange.map(function (x) { return x.id; })
      });
    }
    if (abnNodeLoadRange.length) {
      pushIssue({
        code: "ABN-15", category: "abnormal", severity: "warning",
        title: "超常规预警：节点集中荷载异常偏大或极小（" + abnNodeLoadRange.length + " 点）",
        summary: "节点集中力 > 2000 kN 或非零但 < 0.1 kN，提请核对单位（kN vs N）或集中荷载来源。",
        lines: abnNodeLoadRange.slice(0, 6).map(function (x) { return x.desc; }),
        nodeIds: abnNodeLoadRange.map(function (x) { return x.id; })
      });
    }

    // ABN-16 & ABN-17: 楼层层高超常规与相邻层高突变
    var storyHeights = [];
    if (isYJK && ctx.yjkProject && Array.isArray(ctx.yjkProject.storyAssembly)) {
      ctx.yjkProject.storyAssembly.forEach(function (st) {
        storyHeights.push({ name: st.name || (st.storyNo + "F"), h: num(st.height, 3.6), isBasement: !!st.isBasement, stdFloorId: st.stdFloorId });
      });
    } else if (loadStats.stories && loadStats.stories.length) {
      var prevZ = 0;
      var zAllNodes = nodes.map(function (n) { return nCoord[n.id][2]; });
      if (zAllNodes.length) { prevZ = Math.min.apply(null, zAllNodes); }
      loadStats.stories.forEach(function (st) {
        var hh = st.z - prevZ;
        if (hh > 0.2) { storyHeights.push({ name: st.name, h: round2(hh), isBasement: false, nodeIds: st.nodeIds }); }
        prevZ = st.z;
      });
    }
    var abnStoryH = storyHeights.filter(function (s) { return s.h > 6.0 || s.h < 2.4; });
    if (abnStoryH.length) {
      pushIssue({
        code: "ABN-16", category: "abnormal", severity: "warning",
        title: "超常规预警：楼层层高超常规（" + abnStoryH.length + " 层）",
        summary: "层高 > 6.0m（高大空间）或 < 2.4m（极矮夹层），提请核查柱计算长度、短柱效应与层间刚度。",
        lines: abnStoryH.map(function (s) { return s.name + " 层高 " + s.h + "m"; })
      });
    }
    var abnStoryJump = [];
    for (var shi = 1; shi < storyHeights.length; shi++) {
      var h1 = storyHeights[shi - 1].h, h2 = storyHeights[shi].h;
      var ratioH = Math.max(h1, h2) / Math.max(0.1, Math.min(h1, h2));
      if (ratioH > 1.5) {
        abnStoryJump.push(storyHeights[shi - 1].name + "(" + h1 + "m) ↔ " + storyHeights[shi].name + "(" + h2 + "m)，比值 " + round2(ratioH));
      }
    }
    if (abnStoryJump.length) {
      pushIssue({
        code: "ABN-17", category: "abnormal", severity: "warning",
        title: "超常规预警：相邻楼层层高突变（" + abnStoryJump.length + " 处）",
        summary: "相邻楼层层高比 > 1.5，易形成侧向刚度突变和抗震软弱层，提请重点复核刚度比。",
        lines: abnStoryJump.slice(0, 6)
      });
    }

    // ABN-18: 楼层等效面载偏轻或偏重（仅含楼板模型）
    if (loadStats.slabTransferCheck.hasSlabs) {
      var abnUnit = loadStats.stories.filter(function (st) {
        return st.areaM2 > 4 && st.unitTotal != null && (st.unitTotal < 6.0 || st.unitTotal > 22.0);
      });
      if (abnUnit.length) {
        pushIssue({
          code: "ABN-18", category: "abnormal", severity: "warning",
          title: "超常规预警：楼层等效面载偏轻或偏重（" + abnUnit.length + " 层）",
          summary: "常规建筑楼层恒+活等效面载一般为 6~22 kN/m²，请核查是否漏输隔墙/板自重或存在超重覆土/设备荷载。",
          lines: abnUnit.map(function (s) { return s.name + "：等效面载 " + s.unitTotal + " kN/m² (D=" + s.unitDead + ", L=" + s.unitLive + ")"; })
        });
      }
    }

    if (abnConcGrade.length) {
      pushIssue({
        code: "ABN-19", category: "abnormal", severity: "warning",
        title: "超常规预警：混凝土标号偏低或超高强（" + abnConcGrade.length + " 根）",
        summary: "存在标号 < C25 或 > C60 的混凝土构件，提请核查抗震最低强度要求或高强混凝土延性构造。",
        lines: abnConcGrade.slice(0, 6).map(function (x) { return x.desc; }),
        memberIds: abnConcGrade.map(function (x) { return x.id; })
      });
    }
    if (abnBeamColMismatch.length) {
      pushIssue({
        code: "ABN-20", category: "abnormal", severity: "warning",
        title: "超常规预警：节点区梁柱截面悬殊（" + abnBeamColMismatch.length + " 根梁）",
        summary: "部分梁宽超过柱宽 50mm 或梁高大于 1.8 倍柱宽，提请关注钢筋锚固与节点区偏心受扭。",
        lines: abnBeamColMismatch.slice(0, 6).map(function (x) { return x.desc; }),
        memberIds: abnBeamColMismatch.map(function (x) { return x.id; })
      });
    }

    // ABN-21: 3D 多跨平面荷载重心显著偏心
    if (is3D && nodes.length >= 6) {
      var xsAll = nodes.map(function (n) { return nCoord[n.id][0]; });
      var ysAll = nodes.map(function (n) { return nCoord[n.id][1]; });
      var dxAll = Math.max.apply(null, xsAll) - Math.min.apply(null, xsAll);
      var dyAll = Math.max.apply(null, ysAll) - Math.min.apply(null, ysAll);
      if (dxAll > 1.0 && dyAll > 1.0) {
        var gCx = (Math.max.apply(null, xsAll) + Math.min.apply(null, xsAll)) * 0.5;
        var gCy = (Math.max.apply(null, ysAll) + Math.min.apply(null, ysAll)) * 0.5;
        var wSum = 0, wxSum = 0, wySum = 0;
        members.forEach(function (m) {
          var pA = nCoord[m.a], pB = nCoord[m.b];
          if (!pA || !pB) { return; }
          var mx = 0.5 * (pA[0] + pB[0]), my = 0.5 * (pA[1] + pB[1]);
          var wM = 0;
          ["D", "L"].forEach(function (cid) {
            var arr = store[cid] && store[cid].memLoads && store[cid].memLoads[m.id];
            if (Array.isArray(arr)) {
              arr.forEach(function (ld) { wM += Math.abs(memberLoadResultant(m, pA, pB, ld)[2]); });
            }
          });
          if (wM > 1e-6) { wSum += wM; wxSum += wM * mx; wySum += wM * my; }
        });
        nodes.forEach(function (n) {
          var c = nCoord[n.id], wN = 0;
          ["D", "L"].forEach(function (cid) {
            var nl = store[cid] && store[cid].nodeLoads && store[cid].nodeLoads[n.id];
            if (nl) { wN += Math.abs(num(nl.fz)); }
          });
          if (wN > 1e-6) { wSum += wN; wxSum += wN * c[0]; wySum += wN * c[1]; }
        });
        if (wSum > 10) {
          var exPct = Math.abs(wxSum / wSum - gCx) / dxAll * 100;
          var eyPct = Math.abs(wySum / wSum - gCy) / dyAll * 100;
          if (exPct > 15 || eyPct > 15) {
            pushIssue({
              code: "ABN-21", category: "abnormal", severity: "warning",
              title: "超常规预警：平面荷载重心显著偏心（X:" + round2(exPct) + "% / Y:" + round2(eyPct) + "%）",
              summary: "竖向荷载重心偏离结构几何中心超过平面尺寸的 15%，提请核查是否存在荷载漏布或显著扭转不规则。"
            });
          }
        }
      }
    }

    // ABN-22 已移入指标报告「合理性判断」章节

    /* ---------- 7. 自定义 / LLM 自然语言声明式规则评估 ---------- */
    var activeCustomRules = customRulesRegistry.slice();
    if (ruleConfig && Array.isArray(ruleConfig.customRules)) {
      ruleConfig.customRules.forEach(function (cr) {
        if (cr && !activeCustomRules.some(function (x) { return x.code === cr.code; })) {
          var v = validateCustomRule(cr);
          if (v.ok) { activeCustomRules.push(v.rule); }
        }
      });
    }
    var evalStories = loadStats.stories.map(function (st, idx) {
      var sh = storyHeights[idx];
      return Object.assign({}, st, { height: sh ? sh.h : 3.6, isBasement: sh ? !!sh.isBasement : false });
    });
    var evalModelObj = {
      nodeCount: nodes.length, memberCount: members.length, areaCount: areas.length,
      storyCount: evalStories.length,
      deadTotal: round2(Math.abs(loadStats.caseSummary.D.fz)),
      liveTotal: round2(Math.abs(loadStats.caseSummary.L.fz))
    };

    var sandboxSnapshot = {
      members: evalMembers,
      beams: evalMembers.filter(function (m) { return m.role === "beam"; }),
      cols: evalMembers.filter(function (m) { return m.role === "col"; }),
      braces: evalMembers.filter(function (m) { return m.role === "brace"; }),
      slabs: evalSlabs,
      walls: evalAreas.filter(function (a) { return a.role === "wall"; }),
      areas: evalAreas,
      nodes: evalNodes,
      stories: evalStories,
      model: evalModelObj,
      modelStats: modelStats,
      loadStats: loadStats,
      overallCfg: cfg
    };

    activeCustomRules.forEach(function (rule) {
      if (!rule || rule.enabled === false || !isRuleEnabled(rule.code)) { return; }
      if (rule.script) {
        try {
          var runner = rule._compiledScript || compileSandboxedEvaluator(rule.script);
          var resS = runner(sandboxSnapshot);
          var arrS = Array.isArray(resS) ? resS : (resS ? [resS] : []);
          arrS.forEach(function (it) {
            if (it && typeof it === "object") {
              pushIssue(Object.assign({
                code: rule.code,
                category: rule.category || "custom",
                severity: rule.severity || "warning",
                title: rule.name,
                summary: rule.desc
              }, it));
            }
          });
        } catch (eScr) {
          pushIssue({
            code: rule.code,
            category: "custom",
            severity: "info",
            title: rule.name + "（沙箱脚本执行异常）",
            summary: "自定义沙箱脚本运行出错：" + (eScr && eScr.message ? eScr.message : String(eScr))
          });
        }
        return;
      }
      if (typeof rule.evaluate === "function") {
        try {
          var resE = rule.evaluate(ctx, { modelStats: modelStats, loadStats: loadStats, evalMembers: evalMembers, evalSlabs: evalSlabs, evalAreas: evalAreas, evalNodes: evalNodes, evalStories: evalStories });
          var arrE = Array.isArray(resE) ? resE : (resE ? [resE] : []);
          arrE.forEach(function (it) {
            if (it) { pushIssue(Object.assign({ code: rule.code, category: rule.category || "custom", severity: rule.severity || "warning" }, it)); }
          });
        } catch (eCust) {}
        return;
      }
      var sp = rule.spec;
      if (!sp) { return; }
      var pool = [];
      if (sp.target === "beam") { pool = evalMembers.filter(function (m) { return m.role === "beam"; }); }
      else if (sp.target === "col") { pool = evalMembers.filter(function (m) { return m.role === "col"; }); }
      else if (sp.target === "brace") { pool = evalMembers.filter(function (m) { return m.role === "brace"; }); }
      else if (sp.target === "member") { pool = evalMembers; }
      else if (sp.target === "slab") { pool = evalSlabs; }
      else if (sp.target === "wall") { pool = evalAreas.filter(function (a) { return a.role === "wall"; }); }
      else if (sp.target === "area") { pool = evalAreas; }
      else if (sp.target === "node") { pool = evalNodes; }
      else if (sp.target === "story") { pool = evalStories; }
      else if (sp.target === "model") { pool = [evalModelObj]; }

      var hits = pool.filter(function (rec) {
        return matchWhere(rec, sp.where) && evalOp(rec[sp.metric], sp.op, sp.value);
      });
      if (!hits.length) { return; }
      var mIds = [], nIds = [], aIds = [], yTgts = [], linesC = [];
      hits.forEach(function (h) {
        var valShow = h[sp.metric];
        if (sp.target === "beam" || sp.target === "col" || sp.target === "brace" || sp.target === "member") {
          mIds.push(h.id);
          linesC.push("杆#" + h.id + " · " + sp.metric + " = " + valShow);
        } else if (sp.target === "wall" || sp.target === "area") {
          aIds.push(h.id);
          linesC.push("面#" + h.id + " · " + sp.metric + " = " + valShow);
        } else if (sp.target === "node") {
          nIds.push(h.id);
          linesC.push("节点#" + h.id + " · " + sp.metric + " = " + valShow);
        } else if (sp.target === "slab") {
          yTgts.push({ stdFloorId: h.stdFloorId, kind: "slabs", itemId: h.id });
          linesC.push((h.stdFloorName || h.stdFloorId) + "/" + h.id + " · " + sp.metric + " = " + valShow);
        } else if (sp.target === "story") {
          linesC.push(h.name + " · " + sp.metric + " = " + valShow);
        } else {
          linesC.push("全模型 · " + sp.metric + " = " + valShow);
        }
      });
      pushIssue({
        code: rule.code,
        category: rule.category || "custom",
        severity: rule.severity || "warning",
        title: rule.name + (hits.length > 1 || sp.target !== "model" ? ("（" + hits.length + " 处）") : ""),
        summary: rule.desc + (rule.naturalLanguage ? (" ｜ 自然语言规则：「" + rule.naturalLanguage + "」") : ""),
        lines: linesC.slice(0, 6),
        memberIds: mIds, nodeIds: nIds, areaIds: aIds,
        yjkTargets: yTgts.length ? yTgts : null
      });
    });

    // 按严重度排序（error > warning > info）
    var sevRank = { error: 0, warning: 1, info: 2 };
    issues.sort(function (a, b) {
      var d = (sevRank[a.severity] - sevRank[b.severity]);
      if (d !== 0) { return d; }
      return ((CATEGORY_META[a.category] ? CATEGORY_META[a.category].order : 9) - (CATEGORY_META[b.category] ? CATEGORY_META[b.category].order : 9));
    });

    var counts = { error: 0, warning: 0, info: 0, fixable: 0, total: issues.length };
    var byCategory = { geo: 0, bc: 0, prop: 0, load: 0, code: 0, abnormal: 0, custom: 0 };
    // 多高层钢结构专项数检规则 (ST-*)
    var smChk = global.FrameSteelMulti || (typeof require === "function" ? (function () { try { return require("./steel_multi_engine.js"); } catch (e) { return null; } })() : null);
    if (smChk && typeof smChk.runSteelMultiModelChecks === "function" && !(ctx && ctx.overallCfg && ctx.overallCfg.structSys === "portal_frame")) {
      var stFinds = smChk.runSteelMultiModelChecks(model, ctx);
      stFinds.forEach(function (sfItem) {
        issues.push({
          code: sfItem.code, category: sfItem.category || "code", stage: "model",
          severity: sfItem.severity || "info", title: sfItem.title,
          summary: sfItem.detail, ids: sfItem.ids || [], lines: []
        });
      });
      counts.total = issues.length;
    }
    var byStage = { data: 0, param: 0, model: 0 };
    var issuesByStage = { data: [], param: [], model: [] };
    issues.forEach(function (it) {
      counts[it.severity]++;
      if (it.fixAction) { counts.fixable++; }
      if (byCategory[it.category] != null) { byCategory[it.category]++; }
      var sg = it.stage || RULE_STAGE_MAP[it.code] || "model";
      it.stage = sg;
      if (byStage[sg] == null) { byStage[sg] = 0; issuesByStage[sg] = []; }
      byStage[sg]++;
      issuesByStage[sg].push(it);
    });

    var allRulesSnapshot = listAllRules(ruleConfig);
    var enabledCnt = allRulesSnapshot.filter(function (r) { return r.enabled; }).length;
    var score = Math.max(0, 100 - counts.error * 25 - counts.warning * 6 - counts.info * 1);

    return {
      ok: counts.error === 0,
      score: score,
      elapsedMs: Math.max(1, Date.now() - t0),
      checkedAt: new Date().toISOString(),
      counts: counts,
      byCategory: byCategory,
      byStage: byStage,
      issuesByStage: issuesByStage,
      ruleSummary: {
        total: allRulesSnapshot.length,
        enabled: enabledCnt,
        disabled: allRulesSnapshot.length - enabledCnt,
        custom: activeCustomRules.length
      },
      issues: issues,
      modelStats: modelStats,
      loadStats: loadStats,
      l4Audit: l4Audit
    };
  }

  /* ==================== 安全自动修复纯函数 ==================== */

  function fixZeroLengthMembers(model, ctx) {
    if (!model || !Array.isArray(model.members)) { return 0; }
    var nCoord = {};
    (model.nodes || []).forEach(function (n) { nCoord[n.id] = nodeCoord(n); });
    var before = model.members.length;
    var removed = [];
    model.members = model.members.filter(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      var bad = !pA || !pB || m.a === m.b || dist3(pA, pB) < 1e-4;
      if (bad) { removed.push(m.id); }
      return !bad;
    });
    if (ctx && removed.length) {
      removed.forEach(function (mid) {
        if (ctx.memMat) { delete ctx.memMat[mid]; }
        if (ctx.memSec) { delete ctx.memSec[mid]; }
        if (ctx.memReleases) { delete ctx.memReleases[mid]; }
        if (ctx.memEcc) { delete ctx.memEcc[mid]; }
        if (ctx.loadCaseStore) {
          CASE_IDS.forEach(function (c) {
            if (ctx.loadCaseStore[c] && ctx.loadCaseStore[c].memLoads) {
              delete ctx.loadCaseStore[c].memLoads[mid];
            }
          });
        }
      });
    }
    return before - model.members.length;
  }

  function fixDuplicateMembers(model, ctx) {
    if (!model || !Array.isArray(model.members)) { return 0; }
    var seen = {}, removed = [];
    model.members = model.members.filter(function (m) {
      if (m.a === m.b) { return true; }
      var k = Math.min(m.a, m.b) + "-" + Math.max(m.a, m.b);
      if (seen[k]) { removed.push(m.id); return false; }
      seen[k] = true;
      return true;
    });
    if (ctx && removed.length) {
      removed.forEach(function (mid) {
        if (ctx.memMat) { delete ctx.memMat[mid]; }
        if (ctx.memSec) { delete ctx.memSec[mid]; }
        if (ctx.memReleases) { delete ctx.memReleases[mid]; }
        if (ctx.memEcc) { delete ctx.memEcc[mid]; }
      });
    }
    return removed.length;
  }

  function fixOrphanNodes(model, ctx) {
    if (!model || !Array.isArray(model.nodes)) { return 0; }
    var used = {};
    (model.members || []).forEach(function (m) { used[m.a] = true; used[m.b] = true; });
    (model.areas || []).forEach(function (a) { (a.nodes || []).forEach(function (nid) { used[nid] = true; }); });
    var removed = [];
    model.nodes = model.nodes.filter(function (n) {
      if (!used[n.id]) { removed.push(n.id); return false; }
      return true;
    });
    if (ctx && ctx.loadCaseStore && removed.length) {
      removed.forEach(function (nid) {
        CASE_IDS.forEach(function (c) {
          if (ctx.loadCaseStore[c] && ctx.loadCaseStore[c].nodeLoads) {
            delete ctx.loadCaseStore[c].nodeLoads[nid];
          }
        });
      });
    }
    return removed.length;
  }

  function fixSplitTIntersections(model, ctx, tol) {
    if (!model || !Array.isArray(model.members) || !Array.isArray(model.nodes)) { return 0; }
    tol = Math.max(num(tol, 0.01), 0.01);
    var nCoord = {};
    model.nodes.forEach(function (n) { nCoord[n.id] = nodeCoord(n); });
    var maxId = 0;
    model.members.forEach(function (m) { if (m.id > maxId) { maxId = m.id; } });
    if (model.nextMember == null || model.nextMember <= maxId) { model.nextMember = maxId + 1; }

    var splitCount = 0;
    var nextMembers = [];
    model.members.forEach(function (m) {
      var pA = nCoord[m.a], pB = nCoord[m.b];
      if (!pA || !pB || dist3(pA, pB) < 0.05) { nextMembers.push(m); return; }
      var mids = [];
      for (var i = 0; i < model.nodes.length; i++) {
        var nd = model.nodes[i];
        if (nd.id === m.a || nd.id === m.b) { continue; }
        var ps = pointToSegment3D(nCoord[nd.id], pA, pB);
        if (ps.t > 0.01 && ps.t < 0.99 && ps.dist <= tol) {
          mids.push({ id: nd.id, t: ps.t });
        }
      }
      if (!mids.length) { nextMembers.push(m); return; }
      mids.sort(function (a, b) { return a.t - b.t; });
      var seq = [m.a].concat(mids.map(function (x) { return x.id; })).concat([m.b]);
      var rel = ctx && ctx.memReleases && ctx.memReleases[m.id];
      for (var s = 0; s < seq.length - 1; s++) {
        var nidNew = (s === 0) ? m.id : (model.nextMember++);
        var nm = Object.assign({}, m, { id: nidNew, a: seq[s], b: seq[s + 1] });
        nextMembers.push(nm);
        if (s > 0 && ctx) {
          if (ctx.memMat && ctx.memMat[m.id]) { ctx.memMat[nidNew] = JSON.parse(JSON.stringify(ctx.memMat[m.id])); }
          if (ctx.memSec && ctx.memSec[m.id]) { ctx.memSec[nidNew] = JSON.parse(JSON.stringify(ctx.memSec[m.id])); }
          if (ctx.memRebar && ctx.memRebar[m.id]) { ctx.memRebar[nidNew] = JSON.parse(JSON.stringify(ctx.memRebar[m.id])); }
          if (ctx.memDesignKind && ctx.memDesignKind[m.id]) { ctx.memDesignKind[nidNew] = ctx.memDesignKind[m.id]; }
          // 复制均布荷载到子段
          if (ctx.loadCaseStore) {
            CASE_IDS.forEach(function (cid) {
              var arr = ctx.loadCaseStore[cid] && ctx.loadCaseStore[cid].memLoads && ctx.loadCaseStore[cid].memLoads[m.id];
              if (Array.isArray(arr)) {
                var udls = arr.filter(function (ld) { return ld && ld.type === "udl"; }).map(function (ld) { return JSON.parse(JSON.stringify(ld)); });
                if (udls.length) { ctx.loadCaseStore[cid].memLoads[nidNew] = udls; }
              }
            });
          }
        }
        if (rel && ctx && ctx.memReleases) {
          var subRel = { startM: (s === 0) ? !!rel.startM : false, endM: (s === seq.length - 2) ? !!rel.endM : false };
          if (subRel.startM || subRel.endM) { ctx.memReleases[nidNew] = subRel; }
          else if (s === 0) { delete ctx.memReleases[m.id]; }
        }
      }
      splitCount += mids.length;
    });
    model.members = nextMembers;
    return splitCount;
  }

  /* ==================== 构件核查探针（点选单构件全维度信息） ==================== */

  function inspectEntity(kind, id, ctx, checkReport) {
    var model = (ctx && ctx.model) || { nodes: [], members: [], areas: [] };
    var nMap = {}, nCoord = {};
    (model.nodes || []).forEach(function (n) { nMap[n.id] = n; nCoord[n.id] = nodeCoord(n); });
    var is3D = inferIs3D(ctx || {});
    var hitIssues = (checkReport && checkReport.issues || []).filter(function (it) {
      if (kind === "node") { return (it.nodeIds || []).indexOf(id) >= 0; }
      if (kind === "member") { return (it.memberIds || []).indexOf(id) >= 0; }
      if (kind === "area") { return (it.areaIds || []).indexOf(id) >= 0; }
      return false;
    });

    if (kind === "member") {
      var m = (model.members || []).find(function (x) { return x.id === id; });
      if (!m) { return null; }
      var pA = nCoord[m.a] || [0, 0, 0], pB = nCoord[m.b] || [0, 0, 0];
      var L = dist3(pA, pB);
      var sec = (ctx.memSec && ctx.memSec[id]) || { type: "rect", b: 0.3, h: 0.5 };
      var mat = (ctx.memMat && ctx.memMat[id]) || { label: "C30", E: 3e7, nu: 0.2 };
      var rel = (ctx.memReleases && ctx.memReleases[id]) || {};
      var ecc = (ctx.memEcc && ctx.memEcc[id]) || null;
      var role = detectMemberRole(m, pA, pB, ctx.memDesignKind);
      var hVal = (sec.type === "circle" || sec.type === "pipe") ? num(sec.d) : num(sec.h);
      var isPortalP = detectPortalMode(ctx || {});
      var pInfoP = isPortalP ? classifyPortalModel(ctx || {}) : null;
      var pRole = (pInfoP && pInfoP.roleByMem[id]) || null;
      var pRoleLabel = pRole && PORTAL_ROLE_META[pRole] ? PORTAL_ROLE_META[pRole].label : null;
      var loadCaseList = isPortalP ? PORTAL_CASE_IDS : CASE_IDS;
      var loadsByCase = {};
      loadCaseList.forEach(function (cid) {
        var arr = ctx.loadCaseStore && ctx.loadCaseStore[cid] && ctx.loadCaseStore[cid].memLoads && ctx.loadCaseStore[cid].memLoads[id];
        if (Array.isArray(arr) && arr.length) { loadsByCase[cid] = arr; }
      });
      var connMems = (model.members || []).filter(function (x) {
        return x.id !== id && (x.a === m.a || x.b === m.a || x.a === m.b || x.b === m.b);
      }).map(function (x) { return x.id; });
      var portalExtras = null;
      if (isPortalP) {
        var webSlend = null, flgSlend = null, ekP = Math.sqrt(235 / steelYieldMPa(mat));
        if (sec.type === "I" || sec.type === "H") {
          var hMaxP = Math.max(num(sec.h, 0), num(sec.hEnd, 0));
          var twP = num(sec.tw, 0), tfP = num(sec.tf, 0), bP = num(sec.b, 0);
          if (twP > 1e-6) { webSlend = round2(Math.max(0, hMaxP - 2 * tfP) / twP); }
          if (tfP > 1e-6) { flgSlend = round2((bP - twP) * 0.5 / tfP); }
        }
        portalExtras = {
          isTapered: isTaperedSection(sec),
          hStartMm: Math.round(num(sec.h, 0) * 1000),
          hEndMm: sec.hEnd != null ? Math.round(num(sec.hEnd, 0) * 1000) : null,
          webSlend: webSlend, webLimNoStiff: round2(80 * ekP), webLimMax: round2(250 * ekP),
          flgSlend: flgSlend, flgLim: round2(15 * ekP),
          l1Top: num(m.l1Top, 0) || null,
          l1Bot: num(m.l1Bot, 0) || null
        };
      }
      return {
        kind: "member", id: id,
        title: (pRoleLabel || (ROLE_META[role] ? ROLE_META[role].label : "杆件")) + " #" + id,
        role: pRole || role,
        isPortal: isPortalP,
        length: round3(L),
        nodeA: m.a, nodeB: m.b,
        section: sectionLabel(sec), material: mat.label || (isPortalP ? "Q355" : "C30"),
        hOverL: (!isPortalP && role === "beam" && hVal > 0 && L > 0) ? ("1/" + round2(L / hVal)) : null,
        slenderness: (!isPortalP && role === "col" && sectionMinDim(sec) > 0) ? round2(L / sectionMinDim(sec)) : null,
        portalExtras: portalExtras,
        releases: (rel.startM ? "起端铰 " : "起端刚 ") + "/ " + (rel.endM ? "末端铰" : "末端刚"),
        hasEcc: !!(ecc && (Math.abs(num(ecc.dxA)) + Math.abs(num(ecc.dyA)) + Math.abs(num(ecc.dzA)) + Math.abs(num(ecc.dxB)) + Math.abs(num(ecc.dyB)) + Math.abs(num(ecc.dzB)) > 1e-6)),
        connectedMemberIds: connMems,
        loadsByCase: loadsByCase,
        issues: hitIssues
      };
    }
    if (kind === "node") {
      var n = nMap[id];
      if (!n) { return null; }
      var c = nCoord[id], b = normBC(n.bc);
      var bcTags = [];
      ["ux", "uy", "uz", "rx", "ry", "rz"].forEach(function (k) {
        if (!is3D && (k === "uy" || k === "rx" || k === "rz")) { return; }
        if (b[k]) { bcTags.push(k.toUpperCase()); }
      });
      var connM = (model.members || []).filter(function (x) { return x.a === id || x.b === id; }).map(function (x) { return x.id; });
      var connA = (model.areas || []).filter(function (x) { return (x.nodes || []).indexOf(id) >= 0; }).map(function (x) { return x.id; });
      return {
        kind: "node", id: id, title: "节点 #" + id,
        coord: c.map(round3),
        bcText: bcTags.length ? bcTags.join(" · ") : "自由节点",
        connectedMemberIds: connM,
        connectedAreaIds: connA,
        issues: hitIssues
      };
    }
    if (kind === "area") {
      var a = (model.areas || []).find(function (x) { return x.id === id; });
      if (!a) { return null; }
      var pts = (a.nodes || []).map(function (nid) { return nCoord[nid]; }).filter(Boolean);
      var qg = checkQuadGeometry(pts);
      var asec = (ctx.areaSec && ctx.areaSec[id]) || { t: 0.2 };
      var amat = (ctx.areaMat && ctx.areaMat[id]) || { label: "C30" };
      var roleA = detectAreaRole(a, pts);
      return {
        kind: "area", id: id, title: (ROLE_META[roleA] ? ROLE_META[roleA].label : "面单元") + " #" + id,
        role: roleA, area: round2(qg.area), aspect: round2(qg.aspect),
        thicknessMm: Math.round(num(asec.t, 0.2) * 1000),
        material: amat.label || "C30",
        nodeIds: a.nodes || [],
        issues: hitIssues
      };
    }
    return null;
  }

  /* ==================== 数检报告 HTML 导出 ==================== */

  /* ==================== 门式刚架专项数检报告 HTML 导出 ==================== */

  function buildPortalCheckReportHTML(report, meta) {
    meta = meta || {};
    var title = meta.title || "FrameLab 门式刚架模型与荷载数检报告（GB 51022-2015）";
    var nowStr = new Date().toLocaleString("zh-CN", { hour12: false });
    var ms = report.modelStats || {};
    var ls = report.loadStats || {};
    var pm = report.portalMeta || {};
    var pls = ls.portalLoadSummary || {};
    var c = report.counts || {};

    var secRows = (ms.sections || []).map(function (s) {
      return "<tr><td><span class=\"sw\" style=\"background:" + s.color + "\"></span>" + escHtml(s.label) +
        "</td><td class=\"r\">" + s.count + "</td><td class=\"r\">" + (s.totalLen > 0 ? s.totalLen + " m" : "—") + "</td></tr>";
    }).join("");

    var caseRows = (pls.cases || []).map(function (cs) {
      return "<tr><td><b>" + escHtml(cs.label) + "</b></td><td class=\"r\">" + cs.fx + "</td><td class=\"r\">" + cs.fy +
        "</td><td class=\"r\">" + cs.fz + "</td><td class=\"r\">" + (cs.upliftFz > 0 ? cs.upliftFz : "—") +
        "</td><td class=\"r\">" + cs.items + "</td></tr>";
    }).join("");

    var bal = ls.balance || {};
    var balHtml = bal.available
      ? ("外载合力 F=(" + bal.sumFx + ", " + bal.sumFy + ", " + bal.sumFz + ") kN；支座总反力 R=(" +
         bal.rx + ", " + bal.ry + ", " + bal.rz + ") kN；相对残差 <b>" + bal.errPct + "%</b>（" + (bal.ok ? "✓ 平衡" : "⚠ 超限") + "）")
      : "当前尚未执行静力求解，暂无反力平衡校核数据。";

    var roofLabel = pm.roofType === "single" ? "单坡屋面" : (pm.roofType === "flat" ? "平坡屋面" : (pm.hasValley ? "多跨双坡（带天沟）" : "双坡屋面"));
    var supLabel = "刚接 " + (pm.fixedBaseCount || 0) + " / 铰接 " + (pm.pinnedBaseCount || 0) + (pm.rockerCount ? ("（含摇摆柱 " + pm.rockerCount + " 根）") : "");

    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><title>' + escHtml(title) + '</title>' +
      '<style>body{font-family:"Microsoft YaHei","Segoe UI",sans-serif;color:#1e293b;max-width:960px;margin:24px auto;padding:0 20px;line-height:1.55;font-size:13px}' +
      'h1{font-size:20px;margin:0 0 6px;border-bottom:2px solid #0f172a;padding-bottom:8px}h2{font-size:15px;margin:20px 0 8px;color:#0f172a;border-left:4px solid #0284c7;padding-left:8px}' +
      '.meta{color:#64748b;font-size:12px;margin-bottom:14px}.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:12px 0}' +
      '.kpi{border:1px solid #cbd5e1;border-radius:6px;padding:10px;text-align:center}.kpi b{display:block;font-size:20px}.kpi.err b{color:#dc2626}.kpi.warn b{color:#d97706}.kpi.ok b{color:#16a34a}' +
      'table{width:100%;border-collapse:collapse;margin:8px 0 14px;font-size:12px}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left;vertical-align:top}' +
      'th{background:#f1f5f9;font-weight:600}.r{text-align:right;font-variant-numeric:tabular-nums}.sub{color:#475569;font-size:11.5px;margin-top:3px}' +
      '.bd{display:inline-block;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:600}.bd.err{background:#fee2e2;color:#b91c1c}.bd.warn{background:#fef3c7;color:#b45309}.bd.info{background:#e0f2fe;color:#0369a1}' +
      '.sw{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:middle}.box{background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:10px 12px}' +
      '@media print{body{margin:0;max-width:none}}</style></head><body>' +
      '<h1>' + escHtml(title) + '</h1>' +
      '<div class="meta">检查体系：<b>门式刚架专项检查（GB 51022-2015）</b> ｜ 生成时间：' + escHtml(nowStr) + ' ｜ 模型规模：' + (ms.counts ? ms.counts.nodes : 0) + ' 节点 / ' + (ms.counts ? ms.counts.members : 0) + ' 杆件 ｜ 耗时 ' + report.elapsedMs + ' ms</div>' +
      '<div class="kpis">' +
        '<div class="kpi ' + (c.error > 0 ? "err" : "ok") + '"><b>' + report.score + '</b>门刚体检分</div>' +
        '<div class="kpi err"><b>' + (c.error || 0) + '</b>阻断错误</div>' +
        '<div class="kpi warn"><b>' + (c.warning || 0) + '</b>警告待核</div>' +
        '<div class="kpi"><b>' + (c.info || 0) + '</b>规范提示</div>' +
      '</div>' +
      '<h2>一、门式刚架几何与结构特征</h2>' +
      '<table><tbody>' +
        '<tr><th>体系维度</th><td>' + (pm.is3D ? "3D 多开间门式刚架" : "2D 单榀门式刚架") + '</td><th>屋面形式</th><td>' + escHtml(roofLabel) + '</td></tr>' +
        '<tr><th>跨度序列</th><td>' + escHtml((pm.spans || []).join(" + ")) + ' m（总宽 ' + (pm.totalSpan || 0) + ' m）</td><th>檐高 / 脊高</th><td>' + (pm.eaveH || 0) + ' m / ' + (pm.ridgeH || 0) + ' m（坡度 ' + (pm.slopeDeg || 0) + '°）</td></tr>' +
        '<tr><th>柱脚支座</th><td>' + escHtml(supLabel) + '</td><th>变截面杆件</th><td>' + (pm.taperedCount || 0) + ' 根</td></tr>' +
        '<tr><th>估算用钢量</th><td>' + (pls.steelKg || 0) + ' kg（' + (pls.steelPerM2 || 0) + ' kg/m²' + (pls.isRefSpacing ? "，按6m柱距" : "") + '）</td><th>等效屋面荷载</th><td>D=' + (pls.roofEquivD || 0) + ' / L=' + (pls.roofEquivL || 0) + ' / S1=' + (pls.roofEquivS1 || 0) + ' kN/m²</td></tr>' +
      '</tbody></table>' +
      '<h2>二、门刚专项数检问题明细（按三阶段分组）</h2>' +
      ["data", "param", "model"].map(function (stKey) {
        var stMeta = STAGE_META[stKey];
        var stIssues = (report.issues || []).filter(function (x) { return (x.stage || PORTAL_RULE_STAGE_MAP[x.code] || "model") === stKey; });
        var rowsHtml = stIssues.length ? stIssues.map(function (it, idx) {
          var badge = it.severity === "error" ? '<span class="bd err">错误</span>' : (it.severity === "warning" ? '<span class="bd warn">警告</span>' : '<span class="bd info">提示</span>');
          var extra = (it.lines && it.lines.length) ? ('<div class="sub">' + it.lines.map(escHtml).join("<br/>") + '</div>') : "";
          return '<tr><td>' + (idx + 1) + '</td><td>' + badge + '</td><td><code>' + escHtml(it.code) + '</code></td><td><b>' + escHtml(it.title) + '</b><div class="sub">' + escHtml(it.summary || "") + '</div>' + extra + '</td></tr>';
        }).join("") : '<tr><td colspan="4" style="color:#16a34a">✓ 本阶段未发现问题</td></tr>';
        return '<h3>' + escHtml(stMeta.name) + '（' + stIssues.length + ' 项）</h3><table><thead><tr><th style="width:36px">#</th><th style="width:56px">级别</th><th style="width:92px">规则号</th><th>问题描述</th></tr></thead><tbody>' + rowsHtml + '</tbody></table>';
      }).join("") +
      '<h2>三、门刚构件截面归类统计</h2><table><thead><tr><th>构件角色与截面规格</th><th class="r">数量</th><th class="r">总长度</th></tr></thead><tbody>' + (secRows || '<tr><td colspan="3">无构件</td></tr>') + '</tbody></table>' +
      '<h2>四、全工况荷载汇总（含定向风 WxL/WxR 与多工况雪 S1~S4）</h2><table><thead><tr><th>工况</th><th class="r">ΣFx (kN)</th><th class="r">ΣFy (kN)</th><th class="r">ΣFz (kN)</th><th class="r">风吸上拔 (kN)</th><th class="r">条目数</th></tr></thead><tbody>' + (caseRows || '<tr><td colspan="6">无荷载数据</td></tr>') + '</tbody></table>' +
      '<h2>五、静力平衡核验</h2><div class="box">' + balHtml + '</div></body></html>';
  }

  function buildCheckReportHTML(report, meta) {
    if (report && report.isPortal) {
      return buildPortalCheckReportHTML(report, meta);
    }
    meta = meta || {};
    var title = meta.title || "FrameLab 模型与荷载数检报告";
    var nowStr = new Date().toLocaleString("zh-CN", { hour12: false });
    var ms = report.modelStats || {};
    var ls = report.loadStats || {};
    var c = report.counts || {};

    var sevBadge = {
      error: '<span class="bd err">错误</span>',
      warning: '<span class="bd warn">警告</span>',
      info: '<span class="bd info">提示</span>'
    };

    var issueRows = (report.issues || []).map(function (it, idx) {
      var extra = (it.lines && it.lines.length) ? ('<div class="sub">' + it.lines.map(escHtml).join("<br/>") + '</div>') : "";
      return "<tr><td>" + (idx + 1) + "</td><td>" + (sevBadge[it.severity] || it.severity) +
        "</td><td><code>" + escHtml(it.code) + "</code></td><td><b>" + escHtml(it.title) + "</b><div class=\"sub\">" +
        escHtml(it.summary) + "</div>" + extra + "</td></tr>";
    }).join("") || '<tr><td colspan="4" style="text-align:center;color:#16a34a;padding:14px">✓ 未发现任何异常，模型与荷载体检全部通过</td></tr>';

    var secRows = (ms.sections || []).map(function (s) {
      return "<tr><td><span class=\"sw\" style=\"background:" + s.color + "\"></span>" + escHtml(s.label) +
        "</td><td class=\"r\">" + s.count + "</td><td class=\"r\">" + (s.totalLen > 0 ? s.totalLen + " m" : "—") +
        "</td><td class=\"r\">" + (s.totalArea > 0 ? s.totalArea + " m²" : "—") + "</td></tr>";
    }).join("");

    var storyRows = (ls.stories || []).map(function (st) {
      return "<tr><td>" + escHtml(st.name) + "</td><td class=\"r\">" + st.z.toFixed(2) +
        "</td><td class=\"r\">" + (st.areaM2 > 0 ? st.areaM2 : "—") +
        "</td><td class=\"r\">" + st.deadTotal + "</td><td class=\"r\">" + st.liveTotal +
        "</td><td class=\"r\">" + (st.unitTotal != null ? st.unitTotal : "—") +
        "</td><td class=\"r\">" + st.geTotal + "</td><td class=\"r\">" + st.windFx + " / " + st.windFy + "</td></tr>";
    }).join("");

    var bal = ls.balance || {};
    var balHtml = bal.available
      ? ("外载合力 F=(" + bal.sumFx + ", " + bal.sumFy + ", " + bal.sumFz + ") kN；基底总反力 R=(" +
         bal.rx + ", " + bal.ry + ", " + bal.rz + ") kN；相对残差 <b>" + bal.errPct + "%</b>（" + (bal.ok ? "✓ 平衡" : "⚠ 超限") + "）")
      : "当前尚未执行静力求解，暂无反力平衡校核数据。";

    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><title>' + escHtml(title) + '</title>' +
      '<style>body{font-family:"Microsoft YaHei","Segoe UI",sans-serif;color:#1e293b;max-width:960px;margin:24px auto;padding:0 20px;line-height:1.55;font-size:13px}' +
      'h1{font-size:20px;margin:0 0 6px;border-bottom:2px solid #0f172a;padding-bottom:8px}h2{font-size:15px;margin:20px 0 8px;color:#0f172a;border-left:4px solid #d97706;padding-left:8px}' +
      '.meta{color:#64748b;font-size:12px;margin-bottom:14px}.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:12px 0}' +
      '.kpi{border:1px solid #cbd5e1;border-radius:6px;padding:10px;text-align:center}.kpi b{display:block;font-size:20px}.kpi.err b{color:#dc2626}.kpi.warn b{color:#d97706}.kpi.ok b{color:#16a34a}' +
      'table{width:100%;border-collapse:collapse;margin:8px 0 14px;font-size:12px}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left;vertical-align:top}' +
      'th{background:#f1f5f9;font-weight:600}.r{text-align:right;font-variant-numeric:tabular-nums}.sub{color:#475569;font-size:11.5px;margin-top:3px}' +
      '.bd{display:inline-block;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:600}.bd.err{background:#fee2e2;color:#b91c1c}.bd.warn{background:#fef3c7;color:#b45309}.bd.info{background:#e0f2fe;color:#0369a1}' +
      '.sw{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:middle}.box{background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:10px 12px}' +
      '@media print{body{margin:0;max-width:none}}</style></head><body>' +
      '<h1>' + escHtml(title) + '</h1>' +
      '<div class="meta">生成时间：' + escHtml(nowStr) + ' ｜ 模型规模：' + (ms.counts ? ms.counts.nodes : 0) + ' 节点 / ' + (ms.counts ? ms.counts.members : 0) + ' 杆件 / ' + (ms.counts ? ms.counts.areas : 0) + ' 面单元 ｜ 耗时 ' + report.elapsedMs + ' ms</div>' +
      '<div class="kpis">' +
        '<div class="kpi ' + (c.error > 0 ? "err" : "ok") + '"><b>' + report.score + '</b>体检评分</div>' +
        '<div class="kpi err"><b>' + (c.error || 0) + '</b>阻断错误</div>' +
        '<div class="kpi warn"><b>' + (c.warning || 0) + '</b>警告待核</div>' +
        '<div class="kpi"><b>' + (c.info || 0) + '</b>常规提示</div>' +
      '</div>' +
      '<h2>一、自动数检问题明细（按三阶段分组）</h2>' +
      ["data", "param", "model"].map(function (stKey) {
        var stMeta = STAGE_META[stKey];
        var stIssues = (report.issues || []).filter(function (x) { return (x.stage || RULE_STAGE_MAP[x.code] || "model") === stKey; });
        var rowsHtml = stIssues.length ? stIssues.map(function (it, idx) {
          var badge = it.severity === "error" ? '<span class="bd err">错误</span>' : (it.severity === "warning" ? '<span class="bd warn">警告</span>' : '<span class="bd info">提示</span>');
          return '<tr><td>' + (idx + 1) + '</td><td>' + badge + '</td><td><code>' + escHtml(it.code) + '</code></td><td><b>' + escHtml(it.title) + '</b><div class="sub">' + escHtml(it.summary || "") + '</div></td></tr>';
        }).join("") : '<tr><td colspan="4" style="color:#16a34a">✓ 本阶段未发现问题</td></tr>';
        return '<h3>' + escHtml(stMeta.name) + '（' + stIssues.length + ' 项）</h3><table><thead><tr><th style="width:36px">#</th><th style="width:56px">级别</th><th style="width:80px">规则号</th><th>问题描述</th></tr></thead><tbody>' + rowsHtml + '</tbody></table>';
      }).join("") +
      '<h2>二、构件截面归类统计</h2><table><thead><tr><th>截面规格</th><th class="r">数量</th><th class="r">总长度</th><th class="r">总面积</th></tr></thead><tbody>' + (secRows || '<tr><td colspan="4">无构件</td></tr>') + '</tbody></table>' +
      '<h2>三、楼层荷载与单位面积质量核查</h2><table><thead><tr><th>楼层</th><th class="r">顶标高(m)</th><th class="r">面积(m²)</th><th class="r">恒载D(kN)</th><th class="r">活载L(kN)</th><th class="r">均布(kN/m²)</th><th class="r">重力代表值GE(kN)</th><th class="r">风载Vx/Vy(kN)</th></tr></thead><tbody>' + (storyRows || '<tr><td colspan="8">无楼层数据</td></tr>') + '</tbody></table>' +
      '<h2>四、静力平衡与导荷守恒核验</h2><div class="box">' + balHtml +
      (ls.slabTransferCheck && ls.slabTransferCheck.hasSlabs
        ? ('<br/>楼板导荷守恒：板面恒+活总载 ' + round2(ls.slabTransferCheck.totalSlabDead + ls.slabTransferCheck.totalSlabLive) +
           ' kN → 导出至梁总载 ' + round2(ls.slabTransferCheck.totalBeamDead + ls.slabTransferCheck.totalBeamLive) +
           ' kN（折损 ' + ls.slabTransferCheck.lossPct + '%）')
        : "") +
      '</div></body></html>';
  }

  var api = {
    PALETTE: PALETTE,
    ROLE_META: ROLE_META,
    PORTAL_ROLE_META: PORTAL_ROLE_META,
    CATEGORY_META: CATEGORY_META,
    STAGE_META: STAGE_META,
    RULE_CATALOG: RULE_CATALOG,
    PORTAL_RULE_CATALOG: PORTAL_RULE_CATALOG,
    CUSTOM_RULE_SCHEMA: CUSTOM_RULE_SCHEMA,
    detectPortalMode: detectPortalMode,
    classifyPortalModel: classifyPortalModel,
    checkAll: checkAll,
    checkPortalFrame: checkPortalFrame,
    listAllRules: listAllRules,
    validateCustomRule: validateCustomRule,
    registerCustomRule: registerCustomRule,
    unregisterCustomRule: unregisterCustomRule,
    getCustomRules: getCustomRules,
    setCustomRules: setCustomRules,
    registerLLMRuleTranslator: registerLLMRuleTranslator,
    hasLLMRuleTranslator: hasLLMRuleTranslator,
    getLLMRuleSchema: getLLMRuleSchema,
    parseNaturalLanguageRule: parseNaturalLanguageRule,
    validateRuleScript: validateRuleScript,
    compileSandboxedEvaluator: compileSandboxedEvaluator,
    registerLLMModelReviewer: registerLLMModelReviewer,
    hasLLMModelReviewer: hasLLMModelReviewer,
    buildModelDigestForLLM: buildModelDigestForLLM,
    runLLMModelReview: runLLMModelReview,
    buildModelStats: buildModelStats,
    buildLoadStats: buildLoadStats,
    materialColor: materialColor,
    MATERIAL_COLORS: MATERIAL_COLORS,
    sectionLabel: sectionLabel,
    inspectEntity: inspectEntity,
    buildCheckReportHTML: buildCheckReportHTML,
    fixZeroLengthMembers: fixZeroLengthMembers,
    fixDuplicateMembers: fixDuplicateMembers,
    fixOrphanNodes: fixOrphanNodes,
    fixSplitTIntersections: fixSplitTIntersections
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.FrameModelCheck = api;
})(typeof window !== "undefined" ? window : globalThis);
