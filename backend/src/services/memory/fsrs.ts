/**
 * FSRS-6 记忆调度引擎（M2 升级：替代 ACT-R Cepeda 15% 规则 + SM-2 ×2 倍增）
 *
 * 设计依据（教育理论研究报告 2026-09-02 §五）：
 * - FSRS-6（Free Spaced Repetition Scheduler v6）在 7 亿条真实复习记录上训练，
 *   同保留率下比 SM-2 减少 20-30% 复习量，99.6% 用户集合优于 SM-2。
 * - DSR 三变量模型：Difficulty（1-10，均值回归避免 Ease Hell）/ Stability（天，
 *   回忆率降到 90% 所需时间）/ Retrievability（幂律遗忘曲线）。
 *
 * 本模块是对官方 ts-fsrs（MIT，open-spaced-repetition）的薄封装：
 * - 屏蔽 ts-fsrs 的 learning-steps 短期记忆机制（Wenflow 是跨天复习，非闪卡）
 * - 提供与现有 MemoryTraceService 对齐的纯函数接口（可单测、零 IO）
 * - 下次到期时间 = lastReview + I(R,S) 天（R=目标保留率；R=0.9 时 I=S，缺省 0.9）
 *
 * 注意：本文件不落库；持久化与读写由 MemoryTraceService 承担。
 */
import {
  fsrs as createFsrsScheduler,
  createEmptyCard,
  forgetting_curve as tsFsrsForgettingCurve,
  FSRS6_DEFAULT_DECAY,
  Rating,
  State,
  S_MIN,
} from 'ts-fsrs';
import type { Card } from 'ts-fsrs';

/** FSRS 成绩码（与 ts-fsrs Rating 对齐：1=Again 2=Hard 3=Good 4=Easy） */
export type FsrsGradeCode = 1 | 2 | 3 | 4;

/** 可持久化的 FSRS 记忆状态（存 memory_traces 的数值列，JSON 安全） */
export interface FsrsMemoryState {
  /**
   * FSRS 稳定性（天）：回忆率从 100% 降到 **90%** 所需时间（FSRS 定义，与目标保留率无关；
   * 目标保留率只改变「隔多久复习」，即 intervalDays）。
   */
  stability: number;
  /** FSRS 难度（1-10），均值回归 */
  difficulty: number;
  /** 累计复习次数 */
  reps: number;
  /** 累计失误次数（Again 次数） */
  lapses: number;
  /** 最近一次复习时间（null = 从未复习） */
  lastReviewAt: Date | null;
}

/** 默认目标保留率（回忆率阈值；FSRS 的间隔据此反算） */
export const FSRS_DEFAULT_RETENTION = 0.9;
/** 首个学习周期的最小间隔（天）：保护睡眠巩固窗口（Rasch & Born 2013） */
export const FSRS_MIN_FIRST_INTERVAL_DAYS = 1;
/**
 * 可持久化稳定性的下限（天，与 ts-fsrs S_MIN 同值）。
 * 理由（2026-10-21 实测）：语义干扰惩罚（×0.85）会把 0.001 的稳定性压到 0.00085，
 * 落库后下一次复习被 ts-fsrs 判为非法记忆状态（`Invalid memory state`），整条
 * review:completed 事件重试到死信，FSRS 调度对那个概念永久停摆。持久化与读回都夹这道地板。
 */
export const FSRS_MIN_STABILITY = S_MIN;

/**
 * 知识看板状态 → FSRS 成绩码（确定性映射，零 LLM；与 mapKnowledgeStatusToMastery 语义对齐）
 * - mastered + progress≥100 → Easy：完全掌握且达标
 * - mastered → Good：已掌握
 * - review → Hard：到期复习点（尚不稳固，按困难处理）
 * - learning → Hard：本节课有推进但尚未掌握；这是「费力回忆出来了」，
 *   不是「完全没回忆出来」（2026-10-22 审计：99/133 课末证据记 Again，系统性压低 stability）
 * - pending → Again：尚未开始/无进度（无证据路径实际会被证据门返回 null）
 */
export function fsrsGradeFromStatus(
  status: 'pending' | 'learning' | 'mastered' | 'review',
  progress: number,
): FsrsGradeCode {
  const p = Number.isFinite(progress) ? progress : 0;
  switch (status) {
    case 'mastered':
      return p >= 100 ? Rating.Easy : Rating.Good;
    case 'review':
      return Rating.Hard;
    case 'learning':
      return Rating.Hard;
    case 'pending':
    default:
      return Rating.Again;
  }
}

/**
 * 知识看板项 → FSRS 成绩（记录会话结果专用，**带证据门**，零 LLM）。
 *
 * 与 `fsrsGradeFromStatus` 同源（复用其四档语义），前置一道确定性证据门：
 * 只有"本节课确实产生结果"的看板项才返回成绩，其余返回 `null`——调用方
 * （`MemoryTraceService.recordSessionOutcome`）据此保持 recordExtraction 的
 * 「无 grade 路径」逐字不变（preserveDueAt：不重排既有 FSRS 间隔）。
 *
 * 语义依据（实测库内 20336 条看板项分布，见 2026-10-07 FSRS 通电批）：
 * | 看板状态 | 证据 | 返回 |
 * |---|---|---|
 * | pending | **无**：本节课未开始该概念（12911 条 pending 中 12854 条 progress≤0）。写 Again 等于把"没学"记成"复习失败"（Review 态还会 lapses+1） | null |
 * | review | **无**：到期复习点的成绩由复习事件链单一写入（ReviewCompletedConsumer，见 memory-trace.service.ts 末尾注释）；仍停留在 review 的点=未响应的待办，不是"复习过但困难" | null |
 * | learning，progress>0 | 有：本节课有进度 | Hard（有推进但未掌握） |
 * | mastered，progress>0 | 有：本节课判定掌握 | progress≥100 → Easy，否则 Good |
 * | learning / mastered，progress≤0 | **无**：无进度变化 | null |
 * | 其他（缺失/非法） | 无状态 | null |
 *
 * 与 `mapKnowledgeStatusToMastery` 的掌握度映射同源对齐：两者都由 status/progress
 * 决定，grade 与 masteryScore 在同一批看板项上保持一致。
 */
export function fsrsGradeFromOutcome(
  status: 'pending' | 'learning' | 'mastered' | 'review',
  progress: number,
): FsrsGradeCode | null {
  const p = Number.isFinite(progress) ? progress : 0;
  // 无证据：未开始 / 待复习（复习链单一写入者）
  if (status !== 'learning' && status !== 'mastered') return null;
  // 无进度变化：仅有状态而无进度推进 → 不评级
  if (p <= 0) return null;
  return fsrsGradeFromStatus(status, p);
}

/** 空状态（新概念，从未复习） */
export function fsrsEmptyState(): FsrsMemoryState {
  return { stability: 0, difficulty: 0, reps: 0, lapses: 0, lastReviewAt: null };
}

/**
 * 从现有 memory_traces 字段初始化 FSRS 状态（迁移兼容，让旧数据给 FSRS 一个合理起点）。
 * 近似映射（消费策略：一面稳定演进，不必精确）：
 * - stability ≈ masteryScore × 10 天（0.2→2 天，0.9→9 天）
 * - difficulty 中性 5
 */
export function fsrsStateFromLegacy(
  masteryScore: number,
  extractionCount: number,
  lastSeenAt: Date | string | null,
): FsrsMemoryState {
  const m = Number.isFinite(masteryScore) ? Math.max(0.05, Math.min(1, masteryScore)) : 0.5;
  return {
    stability: Math.max(1, Math.round(m * 10)),
    difficulty: 5,
    reps: Number.isInteger(extractionCount) && extractionCount > 0 ? extractionCount : 0,
    lapses: 0,
    lastReviewAt: lastSeenAt ? new Date(lastSeenAt) : null,
  };
}

/** ts-fsrs 卡片状态码：0=new 1=learning 2=review 3=relearning */
function cardStateOf(state: FsrsMemoryState): State {
  if (state.stability <= 0) return State.New; // 首次
  return state.lapses > 0 ? State.Relearning : State.Review;
}

/** 把 FsrsMemoryState 还原为 ts-fsrs 卡片（供 scheduler.next 消费） */
function cardOf(state: FsrsMemoryState, now: Date): Card {
  const empty = createEmptyCard();
  return {
    due: empty.due,
    // 历史行可能因旧的干扰惩罚低于 S_MIN：读回时夹到地板，否则 ts-fsrs 直接判状态非法
    stability: state.stability > 0 ? Math.max(FSRS_MIN_STABILITY, state.stability) : 0,
    difficulty: state.difficulty,
    elapsed_days: 0,
    scheduled_days: 0,
    learning_steps: 0,
    reps: state.reps,
    lapses: state.lapses,
    state: cardStateOf(state),
    last_review: state.lastReviewAt ?? now,
  };
}

export interface FsrsScheduleResult {
  state: FsrsMemoryState;
  /** 下次复习间隔（天）：按目标保留率反算后四舍五入到整数天，至少 FSRS_MIN_FIRST_INTERVAL_DAYS */
  intervalDays: number;
}

/**
 * FSRS 调度核心：应用一次复习成绩，返回新记忆状态与下次间隔。
 * @param prev 上一次记忆状态（null = 新概念）
 * @param grade 本次复习成绩（Again/Hard/Good/Easy）
 * @param now 复习发生时间
 * @param desiredRetention 目标保留率（0-1，缺省 0.9）。
 *   间隔 = I(R,S) = (R^(1/DECAY) − 1) / FACTOR × S（ts-fsrs `calculate_interval_modifier` × S）：
 *   R=0.9 时恰为 round(S)，与 2026-11-30 之前的实现逐日一致；其它目标保留率按同一公式反算
 *   （此前直接取 round(S)，实测 0.95 会把间隔排长约 2.5 倍、0.8 排短到约 1/3.3）。
 *   **刻意不取** ts-fsrs 的 `card.scheduled_days`：它在公式之上还叠了「Again<Hard<Good<Easy 至少
 *   各差 1 天」的梯子（LongTermScheduler.next_interval），会把首次 Good 从 2 天推到 3 天、失误后的
 *   Good 排到 3 天——那是另一套排期策略而不是公式修正；本平台的成绩由看板状态映射而来，不采用该梯子。
 */
export function fsrsSchedule(
  prev: FsrsMemoryState | null,
  grade: FsrsGradeCode,
  now: Date,
  desiredRetention: number = FSRS_DEFAULT_RETENTION,
): FsrsScheduleResult {
  const retention = Number.isFinite(desiredRetention) ? Math.max(0.5, Math.min(1, desiredRetention)) : FSRS_DEFAULT_RETENTION;
  const scheduler = createFsrsScheduler({ request_retention: retention, enable_short_term: false });
  const card = prev ? cardOf(prev, now) : createEmptyCard();
  const result = scheduler.next(card, now, grade);

  const stability = Number.isFinite(result.card.stability) && result.card.stability > 0
    ? Math.max(FSRS_MIN_STABILITY, result.card.stability)
    : 1;
  // 下次复习 = lastReview + I(R,S)：R=0.9 时即 round(stability)（stability 是「降到 90% 的天数」）。
  // 上下限与 ts-fsrs next_interval 同口径：至少 1 天、至多 maximum_interval。
  const intervalDays = Math.max(
    FSRS_MIN_FIRST_INTERVAL_DAYS,
    Math.min(
      Math.max(1, Math.round(stability * scheduler.calculate_interval_modifier(retention))),
      scheduler.parameters.maximum_interval,
    ),
  );

  return {
    state: {
      stability,
      difficulty: result.card.difficulty,
      reps: result.card.reps,
      lapses: result.card.lapses,
      lastReviewAt: new Date(result.card.last_review ?? now),
    },
    intervalDays,
  };
}

/**
 * 用**已有稳定性**反算下次复习间隔（不施加新成绩、不改状态）。
 *
 * 场景（2026-12-05 学习状态 → 记忆与调度 走查）：一次普通课只推进了 lastSeenAt，
 * 没有新评级；旧 `dueAt` 却已经早于这次回顾（`dueAt < lastSeenAt`，语义上不可能）。
 * 此时既不能保留旧排期（会自相矛盾），也不能退回 legacy 的 `~1 天` 短间隔
 * （18 号报告 N5 明确禁止把 FSRS 长间隔压回 1 天）。正确做法是按**当前稳定性**重新排期：
 * interval = I(R,S)，与 `fsrsSchedule` 用同一条公式与同一套上下限。
 */
export function fsrsIntervalDaysForStability(
  stability: number,
  desiredRetention: number = FSRS_DEFAULT_RETENTION,
): number {
  if (!Number.isFinite(stability) || stability <= 0) return FSRS_MIN_FIRST_INTERVAL_DAYS;
  const retention = Number.isFinite(desiredRetention)
    ? Math.max(0.5, Math.min(1, desiredRetention))
    : FSRS_DEFAULT_RETENTION;
  const scheduler = createFsrsScheduler({ request_retention: retention, enable_short_term: false });
  return Math.max(
    FSRS_MIN_FIRST_INTERVAL_DAYS,
    Math.min(
      Math.max(1, Math.round(stability * scheduler.calculate_interval_modifier(retention))),
      scheduler.parameters.maximum_interval,
    ),
  );
}

/**
 * 当前可提取率（FSRS-6 遗忘曲线）。替代了早期 ACT-R 幂律实现
 * （`actr.calculateRetention` 已于 2026-09-18 作为死代码删除）。
 *
 * 2026-11-30 更正：此前内联的 R(t,S) = (1 + 19/81·t/S)^(-0.5) 是 **FSRS-5** 的常数，而本项目用的
 * ts-fsrs ≥ 5.4 是 FSRS-6（decay = -w[20] = -0.1542，factor = 0.9^(1/decay) − 1 ≈ 0.9803）。
 * 两者在 t=S 处同为 0.9，之后旧式衰减明显偏快（实测 t=3S：0.766 vs 0.809；t=6S：0.645 vs 0.743）
 * ——逾期项的可提取率被系统性低估。现直接调用 ts-fsrs 的曲线函数（纯函数、无 IO），
 * 与调度器同一条曲线。若将来启用拟合参数 w，decay 必须改取 w[20]，不能沿用默认常数。
 */
export function fsrsRetrievability(state: FsrsMemoryState, now: Date): number {
  if (!state || state.stability <= 0 || !state.lastReviewAt) return 0;
  const elapsed = Math.max(0, (now.getTime() - state.lastReviewAt.getTime()) / (24 * 60 * 60 * 1000));
  const r = tsFsrsForgettingCurve(FSRS6_DEFAULT_DECAY, elapsed, state.stability);
  return Math.max(0, Math.min(1, Number.isFinite(r) ? r : 0));
}