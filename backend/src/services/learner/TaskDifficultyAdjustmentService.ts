/**
 * 任务级难度自动调整（把学习者模型真正接进课堂）
 *
 * 纪律（`doc/architecture/LEARNER_STATE_AND_EVALUATION.md`）：**档位由代码给，LLM 只出观测**。
 * 因此这里是一个纯函数式的判定器：输入学习者状态 + 任务基线，输出确定的难度档位与依据，
 * 不做任何 LLM 调用（课堂关键路径上不允许 inline await LLM）。
 *
 * 三层状态各归其位（承接"全局=总负担、路径=单课、会话=本节课"）：
 * - **课内（路径级）**：`lessonMetrics` —— 这一课所在路径最近的压力/平衡，决定"这节课要不要降档"；
 * - **学习者级（全局聚合）**：`globalMetrics`/`fatigueRisk`/`recommendedPacing` —— 总负担，
 *   只作为降档理由（累了就别再上强度），不区分是哪条路径把它推高的；
 * - **知识证据**：脆弱/挣扎概念、前置缺口 —— 缺基础就该降档。
 *
 * 升档只认**独立成功率带**（带了判定时，见 decideTaskDifficulty 的「升档只认独立传感器」）；
 * 只有未接传感器的调用方才走保守的自评兼容路径（canIncrease）。降档最多 1 档（受 D_floor 口径约束），升档最多 1 档。
 */
import type { LearnerLearningControlState } from '../../agents/profile-learner-model-agent/types';
import { classifyLoad } from '../learning/learning-load-verdict';
import { SESSION_LSS_HIGH_THRESHOLD } from '../learning/session-evaluation-scale';

/** `challengeLevelCap` 在任务级的具体含义：本任务难度不得越过该上限 */
export const CHALLENGE_CAP_LIMITS: Record<'low' | 'medium' | 'high', number> = {
  low: 4,
  medium: 7,
  high: 10,
};

/** 难度取值域（与 LSS/KTL 的 0-10 刻度一致） */
export const DIFFICULTY_RANGE = { min: 1, max: 10 } as const;

/**
 * 最小挑战保底（D_floor，2026-09-18 · Wave1 Track B / Q13）：
 * 防"自我实现预言"——被判定为弱的学习者若每节课都被系统性降档，会长期得不到 ZPD 挑战。
 * 口径（政策，可调）：降档最多低于**任务基线** `D_FLOOR_MAX_DROP` 档，且绝对值不低于 `D_FLOOR_ABSOLUTE`。
 * 只约束**降档**：升档不受地板影响；`challengeLevelCap` 仍是独立上限（封顶不额外计一档）。
 */
export const D_FLOOR_MAX_DROP = 1;
export const D_FLOOR_ABSOLUTE = 3;

/** 任务基线的降档地板（1-10）。 */
export function resolveDifficultyFloor(baselineLevel: number): number {
  const baseline = clamp(Math.round(baselineLevel), DIFFICULTY_RANGE.min, DIFFICULTY_RANGE.max);
  return Math.max(baseline - D_FLOOR_MAX_DROP, Math.min(D_FLOOR_ABSOLUTE, baseline), DIFFICULTY_RANGE.min);
}

export interface TaskDifficultyMetrics {
  lss: number;
  ktl: number;
  lf: number;
  lsb: number;
}

export interface TaskDifficultyInput {
  /** 任务自身基线难度（由任务认知档位换算，见 resolveBaselineLevel） */
  baselineLevel: number;
  /** 学习者级（全局聚合）状态 */
  globalMetrics: TaskDifficultyMetrics;
  /** 课内（路径级）状态；缺省 = 用全局（该路径还没有历史时） */
  lessonMetrics?: TaskDifficultyMetrics | null;
  /** 课内控制状态（来自学习者快照；其 challengeLevelCap/paceMode 决定上限与升档资格） */
  learningControlState?: Pick<LearnerLearningControlState, 'paceMode' | 'conceptLoad' | 'challengeLevelCap'> | null;
  fatigueRisk?: string | null;
  recommendedPacing?: string | null;
  /** 知识证据计数 */
  knowledgeSignals?: {
    fragileCount?: number;
    strugglingCount?: number;
    /** #59/#60 第 6 条：高严重度卡点（mastery<0.3）。只有它/真缺口才挡升档。 */
    severeStrugglingCount?: number;
    prerequisiteGapCount?: number;
  } | null;
  /**
   * 最近一次课上的**连续受挫轮数**（软传感器，§4.5 情感闭环）。
   * 纪律：软传感器**只允许减速/降档**——它在 `LOAD_BASED_DECREASE_REASONS` 里，
   * 因此只压 delta 向下、并挡升档；永远不会成为升档依据。
   */
  recentFrustrationStreak?: number | null;
  /**
   * 独立成功率带判定（2026-09-17，§7 P1-1）：来自**代码裁决**的检查点结果
   * （`resolveSuccessBandVerdict`）。
   * - **提供了判定**（含样本不足的 hold）⇒ 升档只认带：hold / downgrade 都不升档（带内是死区、样本不足是「先测量再控制」）；
   * - 未提供（undefined / null）⇒ 调用方没接传感器，才走旧的 canIncrease 自评兼容路径。
   *   接了传感器的调用方读失败时应显式给一个 `sample: 0` 的 hold，而不是传 null——传 null 等于放开自评升档。
   */
  successBand?: { action: 'downgrade' | 'hold' | 'upgrade'; rate: number | null; sample: number } | null;
}

export type TaskDifficultyDirection = 'decrease' | 'keep' | 'increase';

export interface TaskDifficultyAdjustment {
  /** 任务原始难度（1-10） */
  baseline: number;
  /** 调整后难度（1-10，已按 challengeLevelCap 封顶） */
  adjusted: number;
  direction: TaskDifficultyDirection;
  delta: number;
  /** 上限来源（可审计） */
  cap: number;
  capSource: 'low' | 'medium' | 'high';
  /** 本任务基线的降档地板（1-10；最小挑战保底） */
  floor: number;
  /** 是否被降档地板抬回（有降档理由但未降到地板以下） */
  floorApplied: boolean;
  /** 判定依据（稳定枚举，只含**学习者状态证据**，便于统计与度量） */
  reasons: string[];
  /** 是否被 challengeLevelCap 截断（上限是"封顶"，不是一条降档证据） */
  capApplied: boolean;
  /** 参与判定的证据快照（可审计/可回归） */
  evidence: {
    lessonLss: number;
    lessonKtl: number;
    lessonLf: number;
    lessonLsb: number;
    globalLf: number;
    globalPacing: string;
    fatigueRisk: string;
    paceMode: string;
    conceptLoad: string;
    challengeLevelCap: string;
    fragileCount: number;
    strugglingCount: number;
    severeStrugglingCount: number;
    prerequisiteGapCount: number;
    lessonScopeIsPath: boolean;
    /** 独立成功率带（§7 P1-1）：动作 / 成功率 / 样本数（无样本时 rate=null、sample=0） */
    successBandAction: 'downgrade' | 'hold' | 'upgrade';
    successBandRate: number | null;
    successBandSample: number;
    /** 最小挑战保底（D_floor）：地板值 / 是否被地板抬回 */
    floor: number;
    floorApplied: boolean;
  };
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * 任务基线难度 ← 任务认知档位。
 * 优先 `cognitiveLoad`（低/中/高 → 3/5/7），否则回落到 `cognitiveLevel`（认知层级 → 3-8），
 * 都没有则取中位 5。这样基线是**确定的**，不随 LLM 表述漂移。
 */
export function resolveBaselineLevel(input: {
  cognitiveLoad?: string | null;
  cognitiveLevel?: string | null;
}): number {
  const load = String(input.cognitiveLoad || '').trim().toLowerCase();
  if (load === 'low') return 3;
  if (load === 'high') return 7;
  if (load === 'medium') return 5;

  const level = String(input.cognitiveLevel || '').trim().toLowerCase();
  const byLevel: Record<string, number> = {
    remember: 3,
    understand: 4,
    apply: 5,
    analyze: 6,
    evaluate: 7,
    create: 8,
  };
  if (byLevel[level]) return byLevel[level];

  return 5;
}

/**
 * 负荷/压力类理由：**这是"要不要降档"的刹车**——学习者当下确实在吃力。
 * 其中前四条可由指标复算（台账 `METRIC_BASED_REASONS`）；`frustration_streak` 来自
 * 连续受挫软传感器，不能由指标复算，单独标注为不可度量（见 TaskDifficultyAdjustmentLedger）。
 */
export const LOAD_BASED_DECREASE_REASONS = [
  'lesson_stress_high',
  'path_load_unbalanced',
  'fatigue_high',
  'global_imbalance',
  'frustration_streak',
] as const;

/**
 * 触发「连续受挫→降档」的最小轮数：与 PF 逃生舱同一阈值（§4.5 情感闭环）。
 * 单独抽成常量便于回看与测试；也登记进 constants-provenance。
 */
export const FRUSTRATION_DECREASE_MIN_STREAK = 2;

/**
 * 知识类理由：说的是"该教什么/该补什么"，**不是"这节课该多难"**。
 *
 * 政策（2026-09-16 决定，见审计文档 §4.2(2)/§3.10）：它们
 * **不再降档**，只**挡升档**（存在时档位保持基线）。
 * 原因：脆弱/挣扎/前置缺口在学新内容途中几乎恒大于 0，若允许它们降档，就会变成
 * "每节课都被系统性降一档、且升档前提（无任何理由）永远不成立"——即"只有刹车没有油门"。
 * 知识面的处理交给 `conceptLoad` / `shouldPreferConsolidation` / 支架提示（它们本来就在做）。
 */
export const KNOWLEDGE_DECREASE_REASONS = [
  'fragile_concepts',
  'struggling_concepts',
  'prerequisite_gaps',
] as const;

const LOAD_BASED_REASON_SET = new Set<string>(LOAD_BASED_DECREASE_REASONS);
/** 高严重度卡点（mastery<0.3）单列一条理由：它仍然否决升档，普通 fragile/struggling 不。 */
export const SEVERE_KNOWLEDGE_REASON = 'severe_struggling_concepts';
const KNOWLEDGE_REASON_SET = new Set<string>([...KNOWLEDGE_DECREASE_REASONS, SEVERE_KNOWLEDGE_REASON]);

/**
 * 独立成功率带给出的**降档**理由（§7 P1-1）：也计入 delta，但**刻意不进**台账的可度量集合——
 * 它的效果判据是"成功率回到带内"（独立传感器），而不是"同类理由不再出现"（后者自我印证，审计 §4.2(2)）。
 */
export const BAND_DECREASE_REASONS = ['success_rate_below_band'] as const;

/** 真正参与 delta 的降档理由集合（负荷类 + 带） */
const DECREASE_REASON_SET = new Set<string>([...LOAD_BASED_DECREASE_REASONS, ...BAND_DECREASE_REASONS]);

/** 判定理由（含知识类）：**全部**留痕并展示给模型（模型据此给支架），但只有负荷类参与降档 */
function collectReasons(
  input: TaskDifficultyInput,
  lesson: TaskDifficultyMetrics,
  lessonScopeIsPath: boolean
): string[] {
  const reasons: string[] = [];
  const cap = input.learningControlState?.challengeLevelCap;

  // 课内（路径级）：这条路最近本来就吃力 → 这节课降档。
  // 仅在**有本路径历史**时生效：本路径还没上过课时，不能借用别的路径的路径级证据
  // （LSS 是会话级量、balance 是路径自身状态），那是跨路径污染。
  // 2026-10-15 PMC 改造：疲劳/失衡改**相对量**（ACWR/form）——绝对 `lf>=6` 在日负荷口径下失效。
  const lessonVerdict = classifyLoad({ ktl: lesson.ktl, lf: lesson.lf });
  // 2026-11-23 复核：sessionLss 档位化后 mid 的中点恰好=6（良性困难），门槛必须是 high 档（7.5）。
  if (lessonScopeIsPath && lesson.lss >= SESSION_LSS_HIGH_THRESHOLD) reasons.push('lesson_stress_high');
  if (lessonScopeIsPath && (lessonVerdict.fatigueRisk === 'high' || lessonVerdict.imbalanced)) reasons.push('path_load_unbalanced');
  // 学习者级：总负担重（累）→ 任何路径都别再上强度
  const globalVerdict = classifyLoad({ ktl: input.globalMetrics.ktl, lf: input.globalMetrics.lf });
  if (input.fatigueRisk === 'high' || input.recommendedPacing === 'slow' || globalVerdict.fatigueRisk === 'high') {
    reasons.push('fatigue_high');
  }
  // 学习者级：总负担失衡（例如当天课多）→ 同样降档。层级要说清：这是全局信号，不是"本路径失衡"。
  // 该信号在别处还有另一处消费：重排信号里的 `lsb_negative`（建议减速/补强）——
  // 节奏（derivePacing）刻意**不再**重复消费它，否则同一个信号会同时压低难度、放慢节奏、触发重排，三处叠加。
  // 用 globalVerdict.imbalanced（含"基座成熟"门）——PMC 爬升期新学习者 lsb 天然 <0，不该判失衡。
  if (!lessonScopeIsPath && globalVerdict.imbalanced) reasons.push('global_imbalance');
  // 情感（软传感器，§4.5）：连续受挫 → 降档/减速。**只降不升**——它在 LOAD_BASED 集合里，
  // 结构上就进不了 canIncrease 的升档路径（软传感器不得作为升档依据）。
  if ((input.recentFrustrationStreak ?? 0) >= FRUSTRATION_DECREASE_MIN_STREAK) reasons.push('frustration_streak');
  // 知识证据：脆弱/挣扎/前置缺口（只挡升档，不降档）
  const fragile = input.knowledgeSignals?.fragileCount ?? 0;
  const struggling = input.knowledgeSignals?.strugglingCount ?? 0;
  const severe = input.knowledgeSignals?.severeStrugglingCount ?? 0;
  const gaps = input.knowledgeSignals?.prerequisiteGapCount ?? 0;
  if (fragile > 0) reasons.push('fragile_concepts');
  if (struggling > 0) reasons.push('struggling_concepts');
  if (severe > 0) reasons.push(SEVERE_KNOWLEDGE_REASON);
  if (gaps > 0) reasons.push('prerequisite_gaps');

  return reasons;
}

/**
 * 升档资格（**兼容路径**）：**有余力**才升。要求
 * ① 上限允许（`challengeLevelCap === 'high'`——它本身已蕴含"节奏可推、负荷有余"，故不再重复判 paceMode/ktl/lf，
 *    否则是同一份证据被算两次、并把升档口收窄到几乎打不开）；
 * ② 上一节课不紧绷（`lesson.lss <= 4`）；
 * ③ 没有负荷类理由，且知识类理由**只有高严重度风险时**才一票否决。
 *
 * #59/#60 第 6 条：旧口径「任何理由都取消资格」让 fragile（几乎恒大于 0）把升档口焊死；
 * 现在普通 fragile/struggling 只留痕给模型做支架，不再作为升档否决项。
 *
 * ⚠ 2026-11-30 起**只在调用方未提供成功率带时生效**：①② 两个条件都派生自 wrapup 模型对课堂的自评
 * （cap←paceMode←LSS/ACWR 档位、lss），不是独立观测——与本文件对情感信号的纪律一致
 * （「软传感器不得作为升档依据」），接了传感器的调用方不得走这里升档。
 */
function canIncrease(
  input: TaskDifficultyInput,
  lesson: TaskDifficultyMetrics,
  reasons: string[],
  severeKnowledgeRisk: boolean,
): boolean {
  const blockingReasons = reasons.filter((reason) => !KNOWLEDGE_REASON_SET.has(reason) || severeKnowledgeRisk);
  if (blockingReasons.length > 0) return false;
  const control = input.learningControlState;
  return Boolean(control && control.challengeLevelCap === 'high') && lesson.lss <= 4;
}

export function decideTaskDifficulty(input: TaskDifficultyInput): TaskDifficultyAdjustment {
  const lessonProvided = Boolean(input.lessonMetrics);
  const lesson = input.lessonMetrics ?? input.globalMetrics;
  const capSource = (input.learningControlState?.challengeLevelCap as 'low' | 'medium' | 'high') || 'medium';
  const cap = CHALLENGE_CAP_LIMITS[capSource] ?? CHALLENGE_CAP_LIMITS.medium;

  const reasons = collectReasons(input, lesson, lessonProvided);
  // 独立成功率带（§7 P1-1）：低于带 → 降档理由；高于带 → 升档理由（带是主指标）
  const bandAction = input.successBand?.action ?? 'hold';
  /**
   * 升档只认独立传感器（2026-11-30，外部评审风险 #1「升档支路自证回路」）：
   * 调用方提供了带裁决 ⇒ 升档只来自 `bandAction === 'upgrade'`。带内 / 样本不足的 hold 是死区与
   * 「先测量再控制」——此前 hold 会继续落入 canIncrease，而 canIncrease 的两个条件
   * （`challengeLevelCap === 'high'`、`lesson.lss <= 4`）都派生自 wrapup 模型对课堂的自评，
   * 等于「刹车独立、油门由自评派生」；新学习者（代码裁决样本 < 下限）更是只有这一条升档路径。
   * 未提供带裁决（undefined / null：离线脚本、不接传感器的调用方）才保留 canIncrease 兼容路径。
   */
  const bandEvaluated = Boolean(input.successBand);
  if (bandAction === 'downgrade') reasons.push('success_rate_below_band');
  if (bandAction === 'upgrade') reasons.push('success_rate_above_band');
  // 只有负荷类理由降档（知识类只挡升档）；合计最多 -1——与 D_FLOOR_MAX_DROP=1 的地板口径一致，
  // 多条理由不再叠加（历史上写过 -Math.min(理由数, 2)，但该 -2 分支恒被地板钳回 -1，是死代码）
  const decreaseReasons = reasons.filter((reason) => DECREASE_REASON_SET.has(reason));
  let delta = decreaseReasons.length > 0 ? -1 : 0;
  // 情感（软传感器，§4.5）：连续受挫中 → 不升。**只做减速**：可以延缓升档，不参与升档；
  // 同时也不在这里额外降一档（它已经作为降档理由计入上面的 delta），避免同一份软信号用两次。
  const frustrationActive = (input.recentFrustrationStreak ?? 0) >= FRUSTRATION_DECREASE_MIN_STREAK;
  if (bandAction === 'upgrade') {
    // 带高于上沿 = 太容易：直接升一档，**不再**要求"无任何理由 + cap=high"同时成立
    // （旧口径正是"只有刹车没有油门"的来源，审计 §4.2(2)）。安全仍由 ceiling 封顶兜底。
    // A1-03 复核（2026-12-28）：负荷类刹车不会因此失效——`fatigue_high` / 高疲劳在
    // LearnerSnapshotService 中经 `overloaded` 推出 paceMode=recover，challengeLevelCap
    // 随之为 low，`ceiling` 会把升档压回上限。因此这里不叠加 `decreaseReasons.length===0`
    // 判断，避免重新引入"有刹车没油门"的旧缺陷；只在 cap 来源缺失/异常时依赖 ceiling 兜底。
    delta = frustrationActive ? 0 : 1;
  } else if (!bandEvaluated && canIncrease(
    input,
    lesson,
    reasons.filter((reason) => reason !== 'success_rate_above_band'),
    (input.knowledgeSignals?.severeStrugglingCount ?? 0) > 0
      || (input.knowledgeSignals?.prerequisiteGapCount ?? 0) > 0,
  )) {
    delta = 1;
  }
  if (!Number.isFinite(delta)) delta = 0;

  const baseline = clamp(Math.round(input.baselineLevel), DIFFICULTY_RANGE.min, DIFFICULTY_RANGE.max);
  const ceiling = Math.min(cap, DIFFICULTY_RANGE.max);
  const floor = resolveDifficultyFloor(baseline);
  const desired = clamp(baseline + delta, DIFFICULTY_RANGE.min, DIFFICULTY_RANGE.max);
  // 最小挑战保底（D_floor）：只作用于**降档**——升档不受地板影响。
  const floored = delta < 0 ? Math.max(desired, floor) : desired;
  // 上限是**封顶**，不额外计一档（否则"本路径压力大"会被算两次：一次降档、一次封顶）
  const adjusted = clamp(floored, DIFFICULTY_RANGE.min, ceiling);
  const finalDelta = adjusted - baseline;

  const finalReasons = [...reasons];
  // 升档本身就是「有余力」的结论：只要没有负荷类降档理由，即使带着知识类理由也补上
  // ready_to_accelerate。知识类理由（fragile/struggling/prerequisite）只要求"多给支架"、
  // 不否决升档；此前只在 reasons 全空时才补标签，而 fragile 通道几乎恒大于 0，
  // 于是 push 的「减少示范与提示」提示词在真实载荷里永远不触发（2026-11-23 复核）。
  if (finalDelta > 0 && !finalReasons.some((reason) => DECREASE_REASON_SET.has(reason))) {
    finalReasons.push('ready_to_accelerate');
  }
  const capApplied = adjusted < desired;
  const floorApplied = delta < 0 && floored > desired;

  return {
    baseline,
    adjusted,
    direction: finalDelta > 0 ? 'increase' : finalDelta < 0 ? 'decrease' : 'keep',
    delta: finalDelta,
    cap,
    capSource,
    floor,
    floorApplied,
    reasons: finalReasons,
    capApplied,
    evidence: {
      lessonLss: lesson.lss,
      lessonKtl: lesson.ktl,
      lessonLf: lesson.lf,
      lessonLsb: lesson.lsb,
      globalLf: input.globalMetrics.lf,
      globalPacing: input.recommendedPacing || 'moderate',
      fatigueRisk: input.fatigueRisk || 'low',
      paceMode: input.learningControlState?.paceMode || 'steady',
      conceptLoad: input.learningControlState?.conceptLoad || 'medium',
      challengeLevelCap: capSource,
      fragileCount: input.knowledgeSignals?.fragileCount ?? 0,
      strugglingCount: input.knowledgeSignals?.strugglingCount ?? 0,
      severeStrugglingCount: input.knowledgeSignals?.severeStrugglingCount ?? 0,
      prerequisiteGapCount: input.knowledgeSignals?.prerequisiteGapCount ?? 0,
      lessonScopeIsPath: lessonProvided,
      successBandAction: bandAction,
      successBandRate: input.successBand?.rate ?? null,
      successBandSample: input.successBand?.sample ?? 0,
      floor,
      floorApplied,
    },
  };
}

export const taskDifficultyAdjustmentService = { resolveBaselineLevel, decideTaskDifficulty, resolveDifficultyFloor };
