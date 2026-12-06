/* eslint-disable @typescript-eslint/no-explicit-any -- 动态规划提示输入归一化 */
import { paceSignalRangeConfig, timeHorizonPaceMapping, tightBudgetConfig } from '../../config/pedagogy.config';
import { normalizePathDifficulty } from './path-difficulty';
import { normalizeDeadlineDate } from './deadline-date';
import { parseSessionMinutes } from './capacity-authority';
import { dayKeyOf, endOfDay, parseDayKeyStart } from '../time/day-boundary';

export type PlanningPaceSignal = 'compact' | 'standard' | 'extended';
export type TimeBudgetCadence = 'per_day' | 'per_week' | 'per_session' | 'flexible' | 'unclear';
/**
 * 单次时长的来源（2026-11-11）：
 * - explicit：用户明确说“每次只能/大概 N 分钟”，N 是硬约束；
 * - estimated：用户给了模糊区间，平台取中值；
 * - default：用户完全没提，平台静默落档的均值锚（不是硬上界）。
 *
 * 这三类必须分开：把 default 当 explicit 会把“不知道”误判成“只能坐 25 分钟”，
 * 进而用 25min × 3 课 × 3 阶段把 8h 内容锁成 3.75h。
 */
export type SessionLengthSource = 'explicit' | 'estimated' | 'default' | 'unknown';

export function normalizeString(value: any): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function normalizeStringArray(value: any): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => normalizeString(item))
    .filter((item): item is string => !!item);
}

export function normalizeCadence(value: any): TimeBudgetCadence | null {
  return value === 'per_day'
    || value === 'per_week'
    || value === 'per_session'
    || value === 'flexible'
    || value === 'unclear'
    ? value
    : null;
}

export function normalizeSessionLengthSource(value: unknown): SessionLengthSource | null {
  return value === 'explicit' || value === 'estimated' || value === 'default' ? value : null;
}

/**
 * 旧数据没有 sessionsLengthSource：从原文反推，避免把“未提及，按最小档静默落档”
 * 这类平台默认文本误当成用户硬约束。
 */
export function inferSessionLengthSource(
  timePerSession: string | null,
  timeDimensions: Record<string, any> | null | undefined,
): SessionLengthSource {
  const explicit = normalizeSessionLengthSource((timeDimensions as any)?.sessionsLengthSource);
  if (explicit) return explicit;
  const text = timePerSession?.trim() ?? '';
  if (text && /(未提及|未明确|静默|最小档|默认|按最小|平台默认)/.test(text)) return 'default';
  if (text && parseSessionMinutes(text) !== null) return 'explicit';
  const structured = Number((timeDimensions as any)?.sessionsLengthMin ?? (timeDimensions as any)?.sessionLengthMin);
  if (Number.isFinite(structured) && structured > 0) return 'explicit';
  // 没有来源、没有原文、没有结构化时长：保持旧行为（pace 档位默认），不要凭空落 25。
  return 'unknown';
}

/** R8：客观内容体量锚的理智上界；超出视为脏值，按未提供处理（不参与任何日历乘法） */
export const MAX_OBJECTIVE_SCOPE_HOURS = 2000;

/** R8：正数归一（字符串数字可接受；null/NaN/负数/超上界一律 null） */
export function positiveFinite(value: unknown, max = Number.POSITIVE_INFINITY): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n <= max ? n : null;
}

/**
 * R8：是否为新时间模型形状。
 * 不能只看 deadlineDate 键——delta 合并把 null 当删除（delta-merge.ts:17-24），
 * 无期限时该键会被删掉；timeModelVersion=2 是非空标记，保证「无期限」语义不丢。
 * 注意：归一化层会始终写出 `deadlineDate: null` 这类空键，所以**只有非空值/版本标记**
 * 才算 R8；否则 v70 老数据经归一化后会被误判成 R8，丢掉既有的 totalWeeks 推导。
 * 老数据没有这三个键 ⇒ false，继续走既有推导（增量兼容）。
 */
export function hasR8TimeShape(td: Record<string, any> | null | undefined): boolean {
  if (!td || typeof td !== 'object') return false;
  const version = Number(td.timeModelVersion);
  if (Number.isFinite(version) && version >= 2) return true;
  const objective = Number(td.objectiveScopeHours);
  if (Number.isFinite(objective) && objective > 0) return true;
  return typeof td.deadlineDate === 'string' && normalizeDeadlineDate(td.deadlineDate) !== null;
}

/**
 * R8：由绝对截止日反推可用周数（应用时区日界口径，与 inferMaxWeeksFromTimeHorizon 一致）。
 * 过期/非法日期返回 null；null 表示「没有确定截止」，不是「0 周」。
 */
export function inferWeeksUntilDeadline(
  deadlineDate: string | null | undefined,
  now: Date = new Date(),
): number | null {
  const normalized = normalizeDeadlineDate(deadlineDate);
  if (!normalized) return null;
  const target = endOfDay(parseDayKeyStart(normalized));
  const weeks = (target.getTime() - now.getTime()) / (7 * 24 * 60 * 60 * 1000);
  return weeks > 0 ? Math.round(weeks * 10) / 10 : null;
}

/**
 * 学习者负荷画像（可选）：可用时间与认知负荷耐受。仅在显式传入时影响推导。
 */
export interface LearnerLoadProfile {
  /** 可用时间枚举或自由文本，如 'minimal' | 'moderate' | 'abundant' */
  availableTime?: string | null;
  /** 认知负荷耐受描述（自由文本），如 '信息一多就容易乱' */
  loadTolerance?: string | null;
}

/** 可用时间是否紧：枚举 minimal，或自由文本里的碎片化/极少信号。 */
export function isMinimalAvailabilitySignal(value: string): boolean {
  const text = value.trim().toLowerCase();
  if (!text) return false;
  if (text === 'minimal' || text === 'very_low' || text === 'verylow') return true;
  return /(minimal|very\s*low|几乎没有|极少|很少|碎片|零碎|不固定|不稳定|抽不出|时间紧|紧张|有限)/.test(text);
}

/**
 * 认知负荷耐受是否低（决定资源收紧）。
 * **等级枚举优先**（2026-09-21 起生成器产出 low|normal|high）；老数据（散文）退化到关键词表兜底
 * ——该表实测漏判 47%，只作兼容，不再承载新数据。
 */
export function isLowLoadToleranceSignal(value: string): boolean {
  const text = value.trim();
  if (!text) return false;
  const level = /^(low|低|极低)/i.test(text) ? 'low'
    : /^(high|高)/i.test(text) ? 'high'
    : /^(normal|中)/i.test(text) ? 'normal'
    : null;
  if (level) return level === 'low';
  return /(关(掉|闭)?\s*页面|合(上)?\s*电脑|三步以上|超过三步|信息一多|一多就|太长|看不下去|坐不住|坚持不了|容易放弃|轻言放弃|分心|浮躁|耐受(很|较|非常)?低|承载(很|较|非常)?低)/.test(text);
}

/**
 * 中文数字/时间短语 → 周数的确定性兜底解析。
 * 仅用于 timeDimensions.totalWeeks 缺失时钳制 maxWeeks（紧迫场景兜底），
 * 不改变 pace 档位。解析不出返回 null（保持 pace 默认值）。
 */
export function inferMaxWeeksFromTimeHorizon(timeHorizon: string | null, now: Date = new Date()): number | null {
  if (!timeHorizon) return null;
  const text = timeHorizon.trim();
  if (!text) return null;
  // 字面 "null"/"undefined"（模型偶尔把空值写成字符串）视为缺失
  if (/^(null|undefined)$/i.test(text)) return null;

  // #87 日历日期优先：「12月15日」「2027年1月10日」是具体日期，不是 N 个月。
  // 旧实现先跑「N 个月」正则，于是「12月15日」被读成 12 个月（51.6 周）、
  // 「2027年1月10日」被读成 1 个月——整条路径的时间跨度跟着错位。
  const withYear = text.match(/(\d{4})\s*年\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?/);
  const withoutYear = withYear ? null : text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
  if (withYear || withoutYear) {
    // 「当前年份」按应用时区取（dayKeyOf），不用机器本地 getFullYear——跨时区部署下
    // 12 月末的机器可能已经算到下一年（#12 日界口径统一，2026-10-24）
    const year = withYear ? Number(withYear[1]) : Number(dayKeyOf(now).slice(0, 4));
    const month = Number(withYear ? withYear[2] : withoutYear![1]);
    const day = Number((withYear ? withYear[3] : withoutYear![2]) || 1);
    // 月内日界校验：旧口径只查 day<=31，「2月31日」会被 JS 静默滚成 3月3日
    const daysInMonth = month >= 1 && month <= 12 ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 0;
    if (month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth) {
      const dayKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      // 目标时刻 = 该**应用时区本地日**的 23:59:59.999（日界单一真理源）。旧口径
      // new Date(y, m-1, d, 23:59:59) 用服务器机器时区，机器不在 Asia/Shanghai 时会漂移。
      let target = endOfDay(parseDayKeyStart(dayKey));
      // 无年份的日期若已过，按「下一次」算（10 月说「12月15日」= 今年的 12 月 15 日）
      if (!withYear && target.getTime() < now.getTime()) {
        target = endOfDay(parseDayKeyStart(`${year + 1}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`));
      }
      const weeks = (target.getTime() - now.getTime()) / (7 * 24 * 60 * 60 * 1000);
      if (weeks > 0) return Math.round(weeks * 10) / 10;
      return null; // 显式年份已过 = 没有可用跨度
    }
  }

  const cnNum: Record<string, number> = { '半': 0.5, '一': 1, '两': 2, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };

  const parseNum = (s: string): number | null => {
    const t = s.trim();
    if (/^\d+$/.test(t)) return Number(t);
    if (cnNum[t]) return cnNum[t];
    return null;
  };

  const match = (re: RegExp): RegExpMatchArray | null => re.exec(text);

  // 单位解析：N个月 / 半年 / 一年
  const month = match(/(\d+|半|一|两|二|三|四|五|六|七八|九十|[一二三四五六七八九十]+)\s*(?:个)?月/);
  if (month) {
    const n = parseNum(month[1]);
    if (n !== null && n > 0) return n * 4.3;
  }
  const year = match(/(\d+|一|两|二|三)\s*年/);
  if (year) {
    const n = parseNum(year[1]);
    if (n !== null && n > 0) return n * 52;
  }
  // 半年（"半"不是年份，是半年）
  if (/半年/.test(text)) return 26;
  // N天 / 两三天（只接受单字中文数字，双字组合解析不了）
  const day = match(/(\d+|两|三|四|五|六|七|一|二)\s*天/);
  if (day) {
    const n = parseNum(day[1]);
    if (n !== null && n > 0) return n / 7;
  }
  // N周（排除星期名：周五/周日 等是 weekday 不是 5周）
  const week = match(/(\d+|一|两|二|三|四|五六|三四)\s*(?:个)?周(?![一二三四五六日天])/);
  if (week) {
    const n = parseNum(week[1]);
    if (n !== null && n > 0) return n;
  }
  // N个星期 / N个礼拜
  const fortnight = match(/(\d+|一|两|二|三|四|五六)\s*个?(?:星期|礼拜)/);
  if (fortnight) {
    const n = parseNum(fortnight[1]);
    if (n !== null && n > 0) return n;
  }

  // 截止信号：紧迫 → 短周期
  if (/(下周|下星期|下礼拜|明天|今晚|今晚就要|明晚|后天|这两三天|两三天|这两天|周末前|下周五|月底前|周末)/.test(text)) return 1;
  if (/(月底|月末)/.test(text)) return 3;

  return null;
}

export function parseBudgetMinutes(value: string | null): number | null {
  if (!value) return null;
  const match = value.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  if (/(小时|h|hour)/i.test(value)) return Math.round(amount * 60);
  return Math.round(amount);
}

export function inferPaceSignal(timeHorizon: string | null): PlanningPaceSignal {
  // 未明确时间不再默认最长档（extended 会让"无 deadline/未明确"的小问题被撑成 24 周大路径）
  if (!timeHorizon) return 'standard';
  const exact = timeHorizonPaceMapping[timeHorizon] as PlanningPaceSignal | undefined;
  if (exact) return exact;
  // 用已有的中文时间短语解析能力兜底分档（覆盖"两周/一个月/三个月/半年"等映射表未收录的表述）
  const weeks = inferMaxWeeksFromTimeHorizon(timeHorizon);
  if (weeks !== null) {
    if (weeks <= 1) return 'compact';
    if (weeks <= 8) return 'standard';
    return 'extended';
  }
  // 最终兜底：解析不出时间信号时取中等档，而非最长档
  return 'standard';
}

/** 问题规模（goal 层 scope_size）→ 路径体量（里程碑数 + 每阶段子任务数） */
export type ScopeSize = 'micro' | 'small' | 'medium' | 'large';

/**
 * 问题规模（goal 层 scope_size）→ 路径体量参考带（里程碑数 + 每阶段子任务数）。
 * 下界只是「无方向信号时」的内部护栏：模型给出 key_stages 时，下界取 min(档位下界, 方向数)
 * （2026-12-05 松绑）。micro / small 的下界为 1——单点概念可以落成 1 阶段 1–2 节。
 */
export const SCOPE_SIZE_RANGES: Record<ScopeSize, { milestoneRange: [number, number]; subtasksPerStageRange: [number, number] }> = {
  micro:  { milestoneRange: [1, 2], subtasksPerStageRange: [1, 3] },
  small:  { milestoneRange: [1, 3], subtasksPerStageRange: [1, 3] },
  medium: { milestoneRange: [3, 5], subtasksPerStageRange: [3, 5] },
  large:  { milestoneRange: [4, 8], subtasksPerStageRange: [4, 6] },
};

export function normalizeScopeSize(value: unknown): ScopeSize | null {
  return value === 'micro' || value === 'small' || value === 'medium' || value === 'large' ? value : null;
}

/**
 * 课题颗粒度（2026-11-09 外评建议二）：知识点**自身的教材颗粒度**，与用户的备考背景周期正交。
 * 「考研复习中」是用户背景，「p-π共轭判别」是单点概念——goal 层把背景周期当课题体量报锚
 * （实证：共轭判别被报成 9.2h/8 课），这里按颗粒度收上界。goal 的 scope_size 以
 * 「[单点概念]/[技能模块]/[完整学科]」前缀标签开头（prompt 强制），此处确定性解析。
 */
export type TopicGranularity = 'single_concept' | 'skill_module' | 'full_subject';

const TOPIC_GRANULARITY_TAG_MAP: Record<string, TopicGranularity> = {
  '单点概念': 'single_concept',
  '技能模块': 'skill_module',
  '完整学科': 'full_subject',
};

export function parseTopicGranularity(value: unknown): TopicGranularity | null {
  if (typeof value !== 'string') return null;
  const match = /^\s*[【[]?\s*(单点概念|技能模块|完整学科)\s*[】\]]?/.exec(value.trim());
  if (!match) return null;
  return TOPIC_GRANULARITY_TAG_MAP[match[1]] ?? null;
}

/**
 * 颗粒度硬上界（只钳上界，不抬下限——抬下限会诱发「凑课注水」把 45 分钟的事撑成 1 小时）。
 * single_concept: 总学时 ≤1.2（外评：45 分钟清爽闯关课的量级；[1.5,4] 依然偏大）；
 *   阶段 ≤2、每阶段课 ≤2（总课数 ≤4）、单课 ≤25 分钟。
 * skill_module: 总学时 ≤12（与 goal 的「专项技能/单模块突破 5-12h」参考锚对齐；
 *   旧值 6 会把 8h 的合法技能模块直接腰斩）；阶段 ≤3、每阶段课 ≤5、单课 ≤35 分钟。
 *   「每阶段 ≤5」是绝对上限：再往上不是同一认知盲区的不同动作，而是同题复读。
 * full_subject: 不钳（走既有长线推导）。
 */
export const TOPIC_GRANULARITY_BOUNDS: Record<
  Exclude<TopicGranularity, 'full_subject'>,
  { totalHoursCap: number; milestoneCap: number; subtasksPerStageCap: number; minutesCap: number }
> = {
  single_concept: { totalHoursCap: 1.2, milestoneCap: 2, subtasksPerStageCap: 2, minutesCap: 25 },
  skill_module: { totalHoursCap: 12, milestoneCap: 3, subtasksPerStageCap: 5, minutesCap: 35 },
};

export interface PlanningHints {
  paceSignal: PlanningPaceSignal;
  milestoneRange: [number, number];
  conceptRange: [number, number];
  subtasksPerStageRange: [number, number];
  subtaskMinutesRange: [number, number];
  maxWeeks: number;
  /**
   * R8：周数上限来源。
   * - deadline_date：有确定外部截止，按截止日反推
   * - hard_cap：无期限，仅 52 周结构硬顶，**不构成总周数要求**
   * - legacy_total_weeks / legacy_time_horizon：老数据兼容（R8 形状不进入）
   */
  maxWeeksSource: 'deadline_date' | 'legacy_total_weeks' | 'legacy_time_horizon' | 'hard_cap';
  /** 问题规模（goal 层 scope_size 透传，未提供为 null） */
  scopeSize: ScopeSize | null;
  /** 强制里程碑目标数量（由 scope_size 与 keyStages 共同决定，path LLM 必须精确输出该值，不增减） */
  targetMilestones: number | null;
  /** 强制每阶段子任务目标数量（由总学时/里程碑数推导，path-task-design 必须精确输出该值） */
  targetSubtasksPerStage: number | null;
  /**
   * 本阶段任务锚（2026-09-28 去等分）：stage-enrichment 逐阶段按该 milestone 实际学时反推，
   * 存在时优先于 targetSubtasksPerStage（全局锚是按总学时均摊的，会合法化 5×10 式等分）。
   * 仅 path-task-design 逐阶段调用时被注入，path-planning 主生成时为 null。
   */
  targetSubtasksForStage: number | null;
  /** 锚定总学时（课次×单次时长/goal 直接推断；存在时 path-planning 须把各阶段学时之和分配到 ±50% 内） */
  targetTotalHours: number | null;
  /** 每阶段学时锚（= targetTotalHours / targetMilestones；存在时各 milestone estimatedHours 应向它收敛，防大预算被模型惯性压回 ~10h/阶段） */
  targetHoursPerMilestone: number | null;
  /**
   * 未按结构容量夹取的阶段锚（= targetTotalHours / targetMilestones）。
   * 仅用于展示/审计/内容覆盖判断；**不用于强制补课**——容量装不下时应报缺口或拆阶段，
   * 不是在同一个阶段里塞同质任务把数字凑满。
   */
  rawTargetHoursPerMilestone?: number | null;
  /** 单任务分钟锚（= 总分钟 / 总任务数；存在时 subtask estimatedMinutes 均值应向它靠拢，防扩容后模型仍按 ~60min/任务填充） */
  targetMinutesPerTask: number | null;
  /**
   * 结构容量缺口（2026-09-29 I2b 观测）：用户声明的总学时预算与结构容量上界（阶段×任务×单课分钟）
   * 之间的差。null = 预算装得下（无需声明）；同结构体的字段会随 hints 一起落库到
   * `aiPromptTemplate.normalizedInput...planningHints`，使「预算被结构容量吃掉多少」从不可观测变为可复核。
   *
   * 背景：容量上界受「每阶段课数上限 30」与「单课分钟按用户单次坐姿校准」两道**有意设计**约束，
   * 长周期/大预算诉求会装不下。此前只做内部夹钳（targetHoursPerMilestone 被钳到容量上界），
   * 用户侧只见 `learning_paths.estimatedHours`（如 26h）而不知自述可用时间是 650h。
   */
  capacityDeficit: CapacityDeficitReport | null;
  /**
   * 预算派生链留痕（2026-09-29 I6-3）：总学时锚从哪来、每阶段锚被容量夹了多少。
   *
   * 为什么需要：实审发现 `targetHoursPerMilestone` 与 `targetTotalHours/targetMilestones`
   * 可差 68%（实测 22.4 vs 69.3），但两个字段都不带来源，评审只能记「hints 内部不自洽」而
   * 判不了是谁造成的。有了本字段，「锚被结构容量夹」与「推导本身错了」可当场分开。
   */
  budgetDerivation: BudgetDerivation | null;
}

/** 预算派生链（可持久化、可审计；口径见 derivePlanningHints 内 budgetDerivation 块） */
export interface BudgetDerivation {
  /** 总学时锚的来源（R8 新增最高优先级 objective_scope_hours） */
  source:
    | 'objective_scope_hours'
    | 'structured_estimated_hours'
    | 'structured_sessions'
    | 'inferred_daily_minutes'
    | 'none';
  /** 结构化 timeDimensions 原样给出的小时（未经带内钳制） */
  structuredHours: number | null;
  /** 现实上限（每日分钟 × 周期天数 / 60）：超过它按现实钳制 */
  inferredCapHours: number | null;
  /** 带内钳制后的总锚（= targetTotalHours） */
  totalHours: number | null;
  /** 均摊请求值 = totalHours / targetMilestones（未夹） */
  perMilestoneRequested: number | null;
  /** 结构容量上界 = 每阶段课数上界 × 单课分钟上界 / 60（夹的来源） */
  structureStageCapacityHours: number | null;
  /** 落地的每阶段锚（= targetHoursPerMilestone，= min(容量上界, 请求值)） */
  perMilestoneAnchored: number | null;
  /** 是否发生了容量夹（anchored < requested） */
  anchorClamped: boolean;
  /**
   * 预算是否疑似「日历乘法」（2026-10-26 解耦诊断）：体量与日历容量几乎相等
   * （比值 ≥ 0.9），说明总量不是从内容需求推出来的，而是把「我有半年」当成了
   * 「必须排满半年」。外部评审实证：注安 270h ≈ 180 天 × 1.5h、教资 108h = 12 周 × 9h。
   * 只做留痕与告警，不自动改数——真正该改的是 goal 层的 totalSessions 口径。
   */
  calendarDriven?: boolean;
  /** 内容体量锚（legacy goal 层 scopeAnchor 换算值；无颗粒度承诺时为 null） */
  scopeAnchoredHours?: number | null;
  /** R7-4：legacy scopeAnchorHours 与日历容量相差 ≤20% ⇒ 判污染，按未提供处理 */
  scopeAnchorPolluted?: boolean;
  /** R7-4：legacy 锚缺失/污染时按 keyStages×2.5h 算出的兜底锚（未触发为 null） */
  scopeAnchorFallbackHours?: number | null;
  /** R7-4：legacy 最终生效锚（原始锚 或 兜底锚；都无则 null；保持旧字段语义） */
  effectiveScopeAnchorHours?: number | null;
  /** R8：objectiveScopeHours 原值（未夹取） */
  objectiveScopeHours?: number | null;
  /** R8：最终生效的内容锚（objective > 未污染 legacy 锚 > keyStages 兜底） */
  effectiveContentAnchorHours?: number | null;
  /** R8：生效锚来源 */
  contentAnchorSource?: 'objective_scope_hours' | 'scope_anchor_hours' | 'key_stages_fallback' | null;
  /** R8：生效锚来源（contentAnchorSource 的简写别名，便于落库侧直接读） */
  anchorSource?: 'objective_scope_hours' | 'scope_anchor_hours' | 'key_stages_fallback' | null;
  /** R8：objective 存在时，旧日历/节奏算术值只留痕（不参与预算） */
  legacyArithmeticHours?: number | null;
  /** R8：承诺节奏总量（sessionsPerWeek × sessionsLengthMin × totalWeeks/60），仅诊断 */
  cadenceHours?: number | null;
  /** R8：objective 与日历容量相差 ≤20%（可能把容量填成了体量；只告警，不弃用） */
  objectiveScopeNearCalendar?: boolean;
  /** R8：无期限且旧 totalWeeks 有值，已忽略（maxWeeks 只受硬顶约束） */
  legacyTotalWeeksIgnored?: boolean;
}

/** 结构容量缺口报告（可持久化、可审计；口径见 derivePlanningHints 内 capacityDeficit 块） */
export interface CapacityDeficitReport {
  /** 用户声明的总学时预算（小时） */
  requestedHours: number;
  /** 结构容量上界（小时）= 每阶段课数上界 × 单课分钟上界 × 阶段数 / 60 */
  capacityHours: number;
  /** 缺口比例 = 1 - capacityHours/requestedHours（>0 即装不下） */
  deficitRatio: number;
  /** 瓶颈来源，便于判断该抬哪道上界 */
  limitingFactor: 'lesson_count' | 'lesson_minutes' | 'milestone_count';
  /** 触发时各上界的取值快照 */
  bounds: {
    subtasksPerStage: number;
    subtaskMinutes: number;
    milestones: number;
  };
}

/**
 * Goal 层分流判定（`normalizedInput.triage`，可选）。
 * 语义：这件事是否有「可跨情境迁移的因果心智」、以及**会不会反复发生**。
 * 依据（2026-09-21，60 例混合数据集自带标注）：`blockType` 与 `recurrence` 几乎正交——
 *   capability × recurring 14/14、oneoff_operation × once 10/10、environment_tooling × recurring 10/11
 *   ⇒ 按"类型"分流会误杀 13 例（10 个 recurring 环境排障 + 3 个 recurring 权限流程）；
 *   **复现性才是钥匙**。缺失时行为与今天完全一致。
 */
export interface TriageHint {
  /** 是否存在可跨情境迁移的因果心智（false = 一次性操作/事务） */
  transferable?: boolean | null;
  /** 会不会反复发生（once/oneoff 为同义历史词表，统一兼容） */
  recurrence?: 'once' | 'oneoff' | 'recurring' | null;
  /** 判定依据（可观测，落库/审计用） */
  evidence?: string | null;
}

/**
 * Goal 层 understanding → Path 层 triage hint（生产接线，2026-10-29）。
 *
 * 为什么需要：`responseTriage` 只回答「要不要产路径/要不要组合支持」，不含
 * transferable/recurrence；而路径体量钳制消费的是后两者。此前 Goal 已产出
 * `primary_block_type` / `recurrence`，但没有写进 normalizedInput.triage ⇒
 * 「低可迁移 × 一次性 → 一节课量级」只在单测/replay 生效，真实 goal→path 永不触发。
 *
 * 映射口径（与 path-planning-hints 的判据同源）：
 *   capability              → transferable=true
 *   oneoff_operation / environment_tooling / permission_process / emotion_relationship
 *                           → transferable=false
 *   其它/缺失               → null（不猜）
 * recurrence 只认 once / oneoff / recurring 三个值，其它置 null。
 * 两者都缺失时返回 null（下游行为与接入前完全一致）。
 */
export function deriveTriageHint(understanding: unknown): TriageHint | null {
  const src = understanding && typeof understanding === 'object'
    ? understanding as Record<string, unknown>
    : null;
  if (!src) return null;
  const pick = (...keys: string[]): unknown => {
    for (const key of keys) {
      const value = src[key];
      if (value !== undefined && value !== null) return value;
    }
    return undefined;
  };
  const blockType = normalizeString(pick('primary_block_type', 'primaryBlockType'));
  const recurrenceRaw = normalizeString(pick('recurrence'));
  const recurrence: TriageHint['recurrence'] =
    recurrenceRaw === 'once' || recurrenceRaw === 'oneoff' || recurrenceRaw === 'recurring'
      ? recurrenceRaw
      : null;
  const transferable = blockType === 'capability'
    ? true
    : (blockType === 'oneoff_operation'
      || blockType === 'environment_tooling'
      || blockType === 'permission_process'
      || blockType === 'emotion_relationship')
      ? false
      : null;
  if (transferable === null && recurrence === null) return null;
  const evidence = normalizeString(pick('block_type_evidence', 'blockTypeEvidence'));
  return {
    transferable,
    recurrence,
    ...(evidence ? { evidence } : {}),
  };
}

/**
 * 「一节课」量级边界（出口不变量 B 的**唯一口径**）。
 * 依据：60 例混合数据实测，一次性操作类产出 2.3–7.4h，构成为
 * 「阶段数 × 每段任务数(2–3) × 单任务分钟」，而单任务中位 37 分钟恰是 standard 档
 * `[30,90]` 的下沿 ⇒ 学时是模板产物。
 * 最坏量级 = 2 段 × 2 任务 × 15 分钟 = 60 分钟。
 */
export const ONE_SITTING_BOUNDS = {
  milestoneRange: [1, 2] as [number, number],
  conceptRange: [1, 2] as [number, number],
  subtasksPerStageRange: [1, 2] as [number, number],
  subtaskMinutesRange: [10, 15] as [number, number],
  maxWeeks: 1,
};

/**
 * "这是一节课（不是一门课）"的小时上限：Path 层产出的 `estimatedHours` 落在此值以内，
 * 即视为一次性操作的收敛结果，下游 stage-enrichment 据此把任务数与分钟一并收紧。
 */
export const ONE_SITTING_MAX_HOURS = 1;

/**
 * 「一节课」的默认时长与分钟档兜底（#106）：
 * 统一由 services/learning/capacity-authority.ts 的 CAPACITY_DEFAULTS / resolveCapacity 提供，
 * 本模块不再自定 40 分钟默认值，避免「改一处不传导」。
 */

/**
 * hints 硬执行（2026-09-21）：把 path-task-design 的**产出**按 hints 兜底裁剪。
 *
 * 为什么需要：`subtasksPerStageRange` 对模型只是"软参考"——实测 hints=[2,2] 时仍产出
 * 5 任务/段（15.8h），导致"体量 = 课次 × 一次时长"的锚在上端**完全不生效**（输出不随锚变化，
 * 连"校准"都测不出来）。
 *
 * 只治**注水方向**（超上界才裁），不抬升下限：给少是可逆的（用户能升），给多是荒谬的
 * （7.4h 的传照片课）。分钟同理只钳上界。
 */
export function clampStageTasksToHints<T extends { estimatedMinutes?: number }>(
  tasks: T[],
  hints?: { subtasksPerStageRange?: [number, number]; subtaskMinutesRange?: [number, number] } | null,
  options?: {
    /**
     * 跳过任务数上界裁剪（subject 教材路径专用，2026-11-25）。
     * 实证：数学/高数阶段描述列了 5-6 个小节，模型也产出了 6-7 节课并逐节点名；
     * 时间预算推导出的 subtasksPerStageRange 上界=4 把它们裁成 4 节，1.5 量词、
     * 1.6/1.8 连续性整节消失——内容覆盖被时间锚吃掉。教材路径以覆盖优先（与 prompt 同口径），
     * 只保留单课分钟上界钳制。
     */
    skipCountCap?: boolean;
  },
): T[] {
  if (!Array.isArray(tasks) || tasks.length === 0 || !hints) return tasks;
  const capCount = Number(hints.subtasksPerStageRange?.[1]);
  const capMinutes = Number(hints.subtaskMinutesRange?.[1]);
  let out = tasks;
  if (!options?.skipCountCap && Number.isFinite(capCount) && capCount >= 1 && out.length > capCount) {
    out = out.slice(0, Math.floor(capCount));
  }
  const overMinutes = (task: T): boolean => {
    const minutes = Number(task?.estimatedMinutes);
    return Number.isFinite(minutes) && minutes > capMinutes;
  };
  if (Number.isFinite(capMinutes) && capMinutes >= 1 && out.some(overMinutes)) {
    out = out.map((task) => (overMinutes(task) ? { ...task, estimatedMinutes: capMinutes } : task));
  }
  return out;
}

export {
  orderStageTasksByTopology,
  remapStageTaskReferences,
  repairForwardReferences,
} from './path-task-graph';

/**
 * 把任意已算好的 hints 收到「一节课」量级（只收上界，不拍死数字；区间不塌成单点）。
 * 两个调用方：① Goal 层 triage 判定（derivePlanningHints 内）；② Path 层自检后，
 * 给 path-task-design 用的 hints（path 产出 ≤1 小时 ⇒ 任务数/分钟一并收紧，否则学时仍会被
 * path-task-design 的 30–90 分钟默认值撑回 7 小时）。
 */
export function clampHintsToOneSitting(hints: PlanningHints): PlanningHints {
  const cap = ONE_SITTING_BOUNDS;
  const capTarget = (value: number | null, ceiling: number): number | null =>
    value === null || value === undefined ? value : Math.min(value, ceiling);
  return {
    ...hints,
    milestoneRange: [...cap.milestoneRange],
    conceptRange: [...cap.conceptRange],
    subtasksPerStageRange: [...cap.subtasksPerStageRange],
    subtaskMinutesRange: [...cap.subtaskMinutesRange],
    maxWeeks: Math.min(hints.maxWeeks, cap.maxWeeks),
    targetMilestones: capTarget(hints.targetMilestones ?? null, cap.milestoneRange[1]),
    targetSubtasksPerStage: capTarget(hints.targetSubtasksPerStage ?? null, cap.subtasksPerStageRange[1]),
    targetSubtasksForStage: capTarget(hints.targetSubtasksForStage ?? null, cap.subtasksPerStageRange[1]),
  };
}

/**
 * 不交给提示词的学时 / 课数配额键（时间降维）：模型只应看到内容体量档与单次坐姿上限，
 * 课数由结束节点决定。生成链与重排链共用同一份清单——此前只有生成链在剥，重排链把
 * 「目标课数」原样塞给提示词、再用它硬裁，同一个数字一边叫模型别用一边拿来截断。
 */
export const PLANNING_HINT_KEYS_HIDDEN_FROM_PROMPT: readonly string[] = [
  'targetSubtasksForStage',
  'stageMinutesBudget',
  'targetTotalHours',
  'targetHoursPerMilestone',
  'targetMinutesPerTask',
  'targetSubtasksPerStage',
  'targetMilestones',
  'subtasksPerStageRange',
  'conceptRange',
  'maxWeeks',
  'maxWeeksSource',
  'paceSignal',
  'capacityDeficit',
];

/** 去掉配额键后的 planningHints；入参不是对象时返回 null（调用方保持原输入不变）。 */
export function planningHintsForPrompt(hints: unknown): Record<string, unknown> | null {
  if (!hints || typeof hints !== 'object' || Array.isArray(hints)) return null;
  const out: Record<string, unknown> = { ...(hints as Record<string, unknown>) };
  for (const key of PLANNING_HINT_KEYS_HIDDEN_FROM_PROMPT) delete out[key];
  return out;
}

/** 给任务设计输入换上「去配额」的 planningHints；没有可换的就原样返回。 */
export function withPlanningHintsForPrompt(normalizedInput: unknown): unknown {
  if (!normalizedInput || typeof normalizedInput !== 'object' || Array.isArray(normalizedInput)) return normalizedInput;
  const input = normalizedInput as Record<string, unknown>;
  const promptHints = planningHintsForPrompt(input.planningHints);
  return promptHints ? { ...input, planningHints: promptHints } : normalizedInput;
}
