import type { TeachingSessionMessage } from './TeachingSessionRepository';
import { logger } from '../../utils/logger';

export const ASCII_STRUCTURE_CHARS = /[→←↑↓─━│┃┌┐└┘├┤┬┴┼●○■□▲▼◆◇]/g;

/**
 * 老师是否在本轮回复里**用字符画结构**（ASCII 示意）。
 *
 * 这是"这里本来需要一张图"的**高精度可观测信号**（2026-09-23 实测：小学"位置线"课上，
 * 老师画出了 `甲（前）●———→ 方向 →`、`┌────┬───────┬───────┐`、`（前面）小明 → 走的方向 → （后面）小红`
 * 这类字符图，却不会主动请求 `visual`）。
 *
 * 判据：结构字符 **≥2 个**即视为"在摆结构"——单个箭头出现在行文里（"甲→乙"）不算；
 * 而位置线/链条/方框/流程都会 ≥2。（首版要求"≥3 个且≥2 种"，实测漏掉了 `A → … → B` 这种纯箭头结构。）
 */
export function detectAsciiStructure(text: string | null | undefined): boolean {
  const value = String(text ?? '');
  if (!value) return false;
  const hits = value.match(ASCII_STRUCTURE_CHARS) || [];
  return hits.length >= 2;
}

/** 本轮"结构图/配图时机"信号（喂给教学回合的**显式**输入，见 buildVisualOpportunity 注释）。 */
export interface VisualOpportunity {
  suggested: true;
  reason: 'ascii-structure' | 'position-description' | 'time-order' | 'structure-content' | 'task-structure' | 'recap-cadence';
  /** 编排层建议的图型（模型可改）；只用于事后追溯「代码想让它画什么」 */
  kindHint?: string | null;
  /** 代码判据的一句话理由（如「两边差的不是条目，是请求要跳几跳」） */
  ruleWhy?: string | null;
  /** 命中的原文片段：证明「为什么这一轮被判为出图时机」，不是让模型自述 */
  matched?: string[];
  /** 给模型的**显式、正向**要求 */
  instruction: string;
}

/**
 * 结构内容线索（2026-10-18 扩图型）：老师上一轮在讲**二维/多对多/象限**关系。
 *
 * 为什么需要这个信号：位置线的触发器（学生描述空间关系）只覆盖追及题那一类；
 * 对账、归类、象限、多对多这些课型本来就需要图，但模型不会主动请求 `figure`。
 * 判据取"≥1 个结构词 + 回复有实质长度"——宁可多给一次机会让模型自己判断，
 * 也不要整节课一张图都不出；总量仍由每会话上限兜底。
 */
export const STRUCTURE_CUE = /(对比|对照|区别|区分|归类|分类|矩阵|象限|两个维度|两维|多对多|一一对应|一对多|映射|对账|归位|两栏|两大|两边|两层|一层|分层|命中|重复|堆砌|棋盘|走法|信度|效度|四类|三类|两类|两列|成对|配对)/g;

export function detectStructuralCue(text: string | null | undefined, minCues = 2): boolean {
  const value = String(text ?? '');
  if (!value) return false;
  // **默认 ≥2 种**结构词才算（单个「对比」在日常讲解里太常见）；
  // 任务标题/描述可以传 minCues=1——任务本身只讲一件事，一个结构词就足以定性。
  const hits = value.match(STRUCTURE_CUE) || [];
  return new Set(hits).size >= Math.max(1, minCues);
}

/**
 * 学科 → 调色板：服务端按学习路径的 subject 盖章。
 * 只影响观感（色相与材质），不改变几何与语义；判据取「讲的是什么」，不取界面语言。
 */
const SUBJECT_PALETTES: Array<{ test: RegExp; palette: 'earth' | 'violet' | 'warm' | 'tech' }> = [
  { test: /地理|区位|气候|地形|水文|人口迁移|城市|农业|工业区/, palette: 'earth' },
  { test: /心理|教育|动机|信度|效度|学习理论|认知|发展/, palette: 'violet' },
  { test: /象棋|围棋|棋盘|古文|诗词|写作|语言|幼儿园|五大领域/, palette: 'warm' },
  { test: /代码|程序|算法|数据库|共识|分布式|日志|系统|网络|前端|后端|并发|张量|模型/, palette: 'tech' },
];

export function paletteOfSubject(subject?: string | null): 'indigo' | 'earth' | 'tech' | 'warm' | 'violet' | 'mono' {
  const text = String(subject ?? '');
  for (const entry of SUBJECT_PALETTES) {
    if (entry.test.test(text)) return entry.palette;
  }
  return 'indigo';
}

/** 图型选择表 + spec 形状：只在"该出图"的回合随 visualOpportunity 送进 prompt。
 * 不常驻 system prompt（避免每轮都付这段 token）；字段上限与 normalizeFigure 的 SPEC 一致。
 */
import { FIGURE_KIND_GUIDE } from './figure-kind-guide';

export { FIGURE_KIND_GUIDE };

/**
 * 学生用文字描述**空间位置关系**的语言特征（位置/方向/距离/先后）。
 * 判据：≥2 种特征词、或 ≥3 处命中——单个「后面」这种日常用词不算（宁漏不误）。
 */
export const POSITION_LANGUAGE = /(相距|追及|追上|相遇|同向|相向|背向|在前|在后|前面|后面|左边|右边|左侧|右侧|左端|右端|往右|往左|向东|向西|向南|向北|速度差|先出发|位置线|起点|终点)/g;

export function detectPositionDescription(text: string | null | undefined): boolean {
  const value = String(text ?? '');
  if (!value) return false;
  const hits = value.match(POSITION_LANGUAGE) || [];
  return new Set(hits).size >= 2 || hits.length >= 3;
}

/**
 * 时间先后线索（2026-10-21 实跑补齐）：竞态/时序课的「位置线」其实是**时间轴**。
 * 学生的描述里通常一个空间词都没有，只有「先发 / 后至 / 返回 / 覆盖」这类动词——
 * 只认空间词的旧判据在这里永远打不响，最后只能靠 recap 兜底收图。
 */
export const TIME_ORDER_LANGUAGE = /(先发|后至|先后|晚到|早到|返回|回来|响应|发出|发出去|发的时候|时间轴|毫秒|时序|并发|同时发出|覆盖|延迟|时刻|写回|过期|先到|后到)/g;

/** 命中的原文片段（去重、限量）——用于事后回答「为什么这一轮被判为出图时机」。 */
export function matchCues(text: string | null | undefined, pattern: RegExp): string[] {
  const hits = String(text ?? '').match(pattern) || [];
  return [...new Set(hits)].slice(0, 6);
}

export function matchPositionCues(text: string | null | undefined): string[] {
  const hits = String(text ?? '').match(POSITION_LANGUAGE) || [];
  const unique = [...new Set(hits)];
  return unique.length >= 2 || hits.length >= 3 ? unique.slice(0, 6) : [];
}

export function matchTimeOrderCues(text: string | null | undefined): string[] {
  const hits = String(text ?? '').match(TIME_ORDER_LANGUAGE) || [];
  const unique = [...new Set(hits)];
  return unique.length >= 2 || hits.length >= 3 ? unique.slice(0, 6) : [];
}

export function matchStructureCues(text: string | null | undefined): string[] {
  return matchCues(text, STRUCTURE_CUE);
}

export function matchAsciiCues(text: string | null | undefined): string[] {
  return matchCues(text, ASCII_STRUCTURE_CHARS);
}

/**
 * 视觉教具路由（2026-10-20）：把「该画成什么形状」从模型的自由发挥变成代码裁决。
 *
 * 为什么需要：提示词里给了十几种 kind，模型默认永远挑 grid（白框填字）——
 * 用户点名的典型：信度×效度本该画 4 个靶盘，结果画了 4 个写字的方框；
 * 「一条建议服务两个目标」本该画二分连线，结果画成打勾矩阵。
 * 这里只做**建议**（写进本轮输入），真正的白名单与字段校验仍在 teaching-turn。
 */
/**
 * 能给出图型建议的只有「有专属几何」的那几种（2026-10-23 用户硬指令）。
 * grid/compare/bins/ladder 已退役：它们是带边框的排版文字，不是图；matrix 也只在对账场景保留。
 */
export type FigureKindHint =
  | 'bullseye'
  | 'cycle'
  | 'bipartite'
  | 'venn'
  | 'tree'
  | 'balance'
  | 'matrix'
  | 'range-bar'
  | 'cartesian-plot'
  | 'concept-map'
  | 'split-compare'
  | 'state-strip';

export interface KindRule {
  kind: FigureKindHint;
  test: RegExp;
  why: string;
}

/**
 * 顺序即优先级：先判「有专属几何原型」的（靶盘/闭环/交集/二分/辐射），
 * 再判容器/权衡/层级，最后才是矩阵与对照表——越靠后越接近「表格也能画」。
 */
const KIND_RULES: readonly KindRule[] = [
  { kind: 'bullseye', test: /(信度|效度|稳不稳|准不准|打偏|靶心|误差分布|系统性偏差|每次都一致|忽高忽低)/, why: '稳不准是两个几何量，点聚不聚、偏不偏要一眼看出来' },
  { kind: 'cycle', test: /(闭环|回到起点|每一轮|迭代|循环|反馈回路|下一段.{0,6}前提|前置条件|一轮结束)/, why: '走完要回到起点，是环不是列' },
  { kind: 'cycle', test: /(相互推动|彼此推动|正反馈|负反馈|恶性循环|良性循环|越.{0,8}越|反过来又|又会加强|循环往复|环环相扣|互为因果)/, why: '不是单线因果，走一圈回来又加强自己——是环不是链' },
  { kind: 'venn', test: /(易混|分不清|分不开|重叠|边界|两边都算|交集|既有.{0,6}又有|既.{0,4}又)/, why: '要看出重叠与各自独有，并排两栏会把重叠吃掉' },
  { kind: 'bipartite', test: /(多对多|一对多|同时服务|同时满足|连线|映射|一一对应|对应关系|配对|交叉关系)/, why: '一条对应多条，交叉连线本身是信息' },
  { kind: 'tree', test: /(五大领域|分类体系|子领域|子类|派生|词根|上位|下位|包含关系|长成|分为几大类|三层结构)/, why: '一个上位概念长出一层下位，是派生不是并列' },
  { kind: 'balance', test: /(取舍|权衡|哪边更重|压得住|孰轻孰重|代价|成本与收益|两难|牺牲|怎么(分|分配)|时间怎么(分|排)|比例(怎么定|给多少)|精力(分配|怎么分)|往.{0,4}多押|倾斜)/, why: '两边各自的分量，靠倾斜方向表达' },
  { kind: 'matrix', test: /(对账|命中|漏了|漏掉|堆砌|逐条核|一格一格|核对表)/, why: '逐条对账要看哪一格对上了' },
  // 数值区间必须有自己的轨道（2026-10-21 走查 #4~#7）：位置线一根轴画不出带宽，
  // 模型会把「波动幅度」横着画到日期上，读起来就是「周二到周六 = 0.7 个点」。
  { kind: 'range-bar', test: /(波动(区间|范围|带)|区间(对比|比较)|上下限|幅度范围|取值范围|高低区间|从.{0,6}到.{0,6}的(区间|范围))/, why: '每组是一段数值区间，并排看长度，不能压在时间轴上' },
  // 概念结构（2026-10-23 用户定调「要概念可视化，不是出题」）：
  // 一轮在讲「这个概念由什么构成、先后/依赖/对照关系」，学习对象是知识结构本身。
  { kind: 'concept-map', test: /(由.{0,8}(构成|组成|分两部分|三个阶段)|包括.{0,8}(几部分|两部分|三部分)|组成部分|构成要素|两个阶段|三个阶段|机制是|前提是|依赖于|取决于|导致|促成|与.{0,6}相对|与之相反|区别在于)/, why: '这一轮讲的是概念的结构：谁由谁构成、谁依赖谁——要的是概念图，不是答案' },
  // 正误对比（2026-10-26 动作诊所）：学生做错一步、或任务预判了典型误区时，最值钱的图是
  // 把「错走法 vs 对走法」并排摆出来让差异自己跳出来——嘴上纠正学生只能对号入座。
  { kind: 'split-compare', test: /(易错|常见错误|常见误区|容易错|做错了|做错.{0,4}(一步|地方|地方)|错在|正误|对错|正确做法|错误做法|典型错误|误区|踩坑|陷阱|步骤反了|顺序反了|弄反|搞反)/, why: '这一轮在纠一个具体错法：错与对要并排看差异，delta 指出分叉在哪一步' },
  // 不回头的进程（2026-10-26）：阶段推进类过程，cycle 画成环会误导（它不回原点）。
  { kind: 'state-strip', test: /(第[一二三四五1-5]步|流程(分为|图|是|：|:)|时序|生命周期|三次握手|握手过程|构建流程|步骤(是|为|如下)|按(流程|步骤)推进|阶段推进)/, why: '过程按阶段推进、不回原点：分帧条带比环图诚实，帧间箭头就是下一步' },
  // 二维坐标图（2026-10-23）：平抛/斜抛/函数图像/实验曲线——学生要看见的关系只存在于二维空间，
  // 表格永远画不出来（用户：「这不叫图，叫制表信息」）。
  { kind: 'cartesian-plot', test: /(平抛|斜抛|抛体|自由落体|抛物线|轨迹|函数图像|二次函数|一次函数|曲线(变化|关系)|成正比|成反比|斜率|截距)/, why: '关系写在横纵两轴上：两条曲线在同一时刻的比较只能靠坐标图看见' },
  { kind: 'cartesian-plot', test: /(水平方向|竖直方向|分运动|合运动|速度分解|速度合成)/, why: '两个方向就是两条轴上的分量，画坐标图（等时刻辅助线 + 速度箭头）' },
  // 受力分析（2026-10-27 V4）：力是矢量，摩擦力朝哪边这种问题靠并排文字永远画不出来——
  // 误用 split-compare 被外盲评判了整张 drop（「没有木箱、没有箭头」）。
  { kind: 'cartesian-plot', test: /(受力|摩擦力|推力|拉力|重力|支持力|合力|分力|力的示意|力的方向|阻力|动力.{0,2}阻力)/, why: '力是矢量：大小与方向都要箭头画出来（vectors），并排文字画不出方向' },
  // 2026-10-23 广度扫测（12 学科案例）：模型不是不会画，是这些学科的说法根本没触发图型线索。
  // 各科「曲线/图像/交点/变化趋势」的统一说法都在这里收口——它们的学习对象都是一张坐标图。
  { kind: 'cartesian-plot', test: /(图像|图线|曲线|坐标图|坐标系|斜率|截距|交点|顶点|开口|对称轴|增减性|单调|极值|最大值|最小值)/, why: '关系写在横纵两轴上：函数图像、实验曲线、两条线的交点' },
  { kind: 'cartesian-plot', test: /(先升后(降|平|落)|先降后升|随.{0,10}(增大|增加|升高|变大|增强).{0,10}(减小|下降|降低|变慢|不变|趋于)|成正比|成反比|饱和点|补偿点|阈值|平衡点|等当点|突跃)/, why: '随自变量变化的趋势，只能靠曲线看见拐点与平台' },
  { kind: 'cartesian-plot', test: /(滴定|光合(速率|作用)|呼吸速率|酶(活性|促)|人口(增长|自然增长)|出生率|死亡率|供给|需求|均衡价格|气温|降水|浓度.{0,6}变化)/, why: '学科里的经典曲线：随一个量变化，另一个量怎么走' },
  // 引用/指向类内容：名字→对象是二分连线，边就是「指向」，两栏文字会把这层信息丢掉。
  { kind: 'bipartite', test: /(变量名|指向|引用|同一个对象|浅拷贝|深拷贝|内存|栈|堆|别名|改它会不会影响)/, why: '名字与对象是两列，边表示指向；同一个对象要有多条边汇入' },
];

export function chooseFigureKind(text: string | null | undefined): { kind: FigureKindHint; why: string; match: string } | null {
  const value = String(text ?? '');
  if (!value.trim()) return null;
  for (const rule of KIND_RULES) {
    const hit = value.match(rule.test);
    if (hit) return { kind: rule.kind, why: rule.why, match: hit[0] };
  }
  return null;
}

/** 给模型的一句话：本轮该用哪种形状（无命中就返回空串，沿用原指南）。 */
export function figureKindHintLine(kind: { kind: FigureKindHint; why: string } | null): string {
  if (!kind) return '';
  return `\n本轮判断：这段内容的关系是「${kind.why}」——**优先用 kind=${kind.kind}**；`
    + `确实没有专属几何就不要出图（本轮改用正文表格或直接讲），不要拿表格充当图。`;
}


export const DEFAULT_FIGURE_MAX_PER_SESSION = 4;

export function resolveFigureMaxPerSession(value = process.env.TEACHING_FIGURE_MAX_PER_SESSION): number {
  if (!value || String(value).trim() === '') return DEFAULT_FIGURE_MAX_PER_SESSION;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    logger.warn(`[teaching-visual] TEACHING_FIGURE_MAX_PER_SESSION 无效（${value}），使用默认 ${DEFAULT_FIGURE_MAX_PER_SESSION}`);
    return DEFAULT_FIGURE_MAX_PER_SESSION;
  }
  return parsed;
}

/** 本会话已摆过的位置线图数量（上限判定用）。 */
export function countTeachingFigures(messages: TeachingSessionMessage[] | null | undefined): number {
  if (!Array.isArray(messages)) return 0;
  return messages.reduce((sum, message) => sum + (Array.isArray(message?.figures) ? message.figures.length : 0), 0);
}

/**
 * 同一图型在一节课里的上限（默认 3，与 shouldEmitTeachingFigure 里的同类上限一致）。
 *
 * 为什么要在引擎里再判一次：那个上限读的是回合内存里的消息，而真课里它一次都没触发
 * （2026-10-21：会话上限 4 的一节课出了 6 张，同图型 10 张）——引擎这道闸门的计数
 * 取自库里的侧表，不信内存快照。
 */
export const DEFAULT_FIGURE_MAX_PER_KIND = 3;

export function resolveFigureMaxPerKind(value = process.env.TEACHING_FIGURE_MAX_PER_KIND): number {
  if (!value || String(value).trim() === '') return DEFAULT_FIGURE_MAX_PER_KIND;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    logger.warn(`[teaching-visual] TEACHING_FIGURE_MAX_PER_KIND 无效（${value}），使用默认 ${DEFAULT_FIGURE_MAX_PER_KIND}`);
    return DEFAULT_FIGURE_MAX_PER_KIND;
  }
  return parsed;
}

/**
 * 图型的证据等级（见 doc/pedagogy/DIAGRAM_PEDAGOGY_RESEARCH.md §五）。
 *
 * 为什么按等级分配配额：2026-10-22 的 744 张图里，top3（对照/阶梯/归类）占 72.3%，
 * 而其中阶梯与归类没有任何图型级教学实证；数轴/位置线是唯一 A 级。配额不是"少画"，
 * 是让有证据的形状先用满、没证据的形状每节课最多摆两次。
 */
export const FIGURE_KIND_EVIDENCE: Record<string, 'A' | 'B' | 'C' | 'D'> = {
  'position-line': 'A',
  matrix: 'B',
  grid: 'B',
  tree: 'B',
  compare: 'C',
  venn: 'C',
  cycle: 'C',
  ladder: 'D',
  bins: 'D',
  balance: 'D',
  bipartite: 'D',
  'range-bar': 'D',
  quadrant: 'D',
  bullseye: 'D',
  board: 'D',
};

/** 等级 → 每会话同图型上限。A 放宽到 4，D 收紧到 2。 */
const FIGURE_KIND_CAP_BY_GRADE: Record<'A' | 'B' | 'C' | 'D', number> = { A: 4, B: 4, C: 3, D: 2 };

/**
 * 某图型在本会话的上限。环境变量显式设置时以它为准（统一覆盖所有图型），
 * 否则按证据等级分配——这是唯一一处"理论落进配额"的地方。
 */
export function figureKindCap(kind: unknown, override = process.env.TEACHING_FIGURE_MAX_PER_KIND): number {
  if (override && String(override).trim() !== '') return resolveFigureMaxPerKind(override);
  const key = String(kind || 'position-line');
  const grade = FIGURE_KIND_EVIDENCE[key] || 'D';
  return FIGURE_KIND_CAP_BY_GRADE[grade];
}


/** 上一轮老师已经摆过位置线 → 本轮不再重复摆（判据天然带节奏）。 */
