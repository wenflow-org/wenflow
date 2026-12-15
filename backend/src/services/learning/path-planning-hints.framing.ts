/**
 * path 阶段确定性输入定帧层（原 skill:path-scene-framing 的纯函数部分）
 *
 * skill:path-scene-framing 已于 2026-08 移除：其 LLM 环节信息零增量
 * （prompt 禁止扩写、输出被 seed 覆盖），全部确定性逻辑平移到此处，
 * 由 coordinator / learning.service 直接调用。
 */

import { paceSignalRangeConfig, timeHorizonPaceMapping, tightBudgetConfig } from '../../config/pedagogy.config';
import { normalizePathDifficulty } from './path-difficulty';
import { normalizeDeadlineDate } from './deadline-date';
import { resolveCapacity, parseSessionMinutes } from './capacity-authority';
import { normalizeSkillNature, normalizePlatformJudgment } from './goal-path-visible-summary';
import { dayKeyOf, endOfDay, parseDayKeyStart } from '../time/day-boundary';
import type { PathSceneFramingNormalizedInput } from './learning.types';

import {
  type PlanningPaceSignal,
  type TimeBudgetCadence,
  type SessionLengthSource,
  type LearnerLoadProfile,
  type ScopeSize,
  type TopicGranularity,
  type PlanningHints,
  type BudgetDerivation,
  type CapacityDeficitReport,
  type TriageHint,
  MAX_OBJECTIVE_SCOPE_HOURS,
  SCOPE_SIZE_RANGES,
  TOPIC_GRANULARITY_BOUNDS,
  ONE_SITTING_BOUNDS,
  ONE_SITTING_MAX_HOURS,
  normalizeString,
  normalizeStringArray,
  normalizeCadence,
  normalizeSessionLengthSource,
  inferSessionLengthSource,
  positiveFinite,
  hasR8TimeShape,
  inferWeeksUntilDeadline,
  isMinimalAvailabilitySignal,
  isLowLoadToleranceSignal,
  inferMaxWeeksFromTimeHorizon,
  parseBudgetMinutes,
  inferPaceSignal,
  normalizeScopeSize,
  parseTopicGranularity,
  deriveTriageHint,
  clampStageTasksToHints,
  clampHintsToOneSitting,
} from './path-planning-hints.types';
export * from './path-planning-hints.types';
import { derivePlanningHints } from './path-planning-hints';

type TimeDimensionsInput = Parameters<typeof derivePlanningHints>[5];

/**
 * 定帧输出的结构面：保留 normalizedInput 的透传索引签名，同时标明定帧层必然写出的字段，
 * 便于消费方直接读取已知字段（未知键仍按 unknown 透传）。
 */
export interface FramedNormalizedInput extends Omit<PathSceneFramingNormalizedInput, 'version' | 'learnerProfile' | 'problemSpace' | 'resources' | 'successCriteria' | 'confirmedProposal' | 'planningHints'> {
  version: string;
  learnerProfile: {
    [key: string]: unknown;
    surfaceGoal: string | null;
    entryState: 'focused' | 'exploratory' | null;
    intentType: string | null;
    currentBaseline: {
      [key: string]: unknown;
      level: ReturnType<typeof normalizePathDifficulty>;
      evidence: string | null;
    };
    motivation: string | null;
    urgency: string | null;
    backgroundExperience: string | null;
    painPoints: string[];
    learningSignal: string | null;
    goalOrientation: string | null;
    constraintsAndBoundaries: string[];
  };
  problemSpace: {
    [key: string]: unknown;
    realProblem: string | null;
    scenario: string | null;
    currentPainPoint: string | null;
  };
  resources: {
    [key: string]: unknown;
    timeBudget: string | null;
    timeBudgetCadence: TimeBudgetCadence | null;
    timePerWeek: string | null;
    timePerSession: string | null;
    timeHorizon: string | null;
    deadlineText: string | null;
    deadlineDate: string | null;
    materials?: unknown;
  };
  successCriteria: {
    [key: string]: unknown;
    observableResult: string | null;
    acceptanceCheck: string | null;
  };
  confirmedProposal: {
    [key: string]: unknown;
    learningDirection: string | null;
    firstDeliverable: string | null;
    keyStages: string[];
    outOfScope: string[];
    scopeSize: ReturnType<typeof normalizeScopeSize>;
    scopeSizeRaw?: unknown;
  } | null;
  timeDimensions: TimeDimensionsInput;
  planningHints: PlanningHints & Record<string, unknown>;
  schoolAnchor?: {
    textbook: string | null;
    examScope: string | null;
    schoolPace: string | null;
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

export function applyGranularityBoundsToHints(
  hints: PlanningHints | null,
  scopeSizeRaw: unknown,
  structuralMilestoneCount?: number | null,
): PlanningHints | null {
  if (!hints) return hints;
  const topicGranularity = parseTopicGranularity(scopeSizeRaw);
  if (!topicGranularity || topicGranularity === 'full_subject') return hints;
  const bounds = TOPIC_GRANULARITY_BOUNDS[topicGranularity];
  // 与 derivePlanningHints 同一自洽规则：帽装不下已有阶段数 ⇒ 标签错，以结构为准不钳。
  // 调用方传入已落库的 milestone 数；未传（旧调用）时保持原行为。
  if (structuralMilestoneCount != null && structuralMilestoneCount > bounds.milestoneCap) return hints;

  const next: PlanningHints = { ...hints };
  if (next.subtaskMinutesRange[1] > bounds.minutesCap) {
    next.subtaskMinutesRange = [Math.min(next.subtaskMinutesRange[0], bounds.minutesCap), bounds.minutesCap];
  }
  const perStageCap = Math.min(next.subtasksPerStageRange[1], bounds.subtasksPerStageCap);
  next.subtasksPerStageRange = [Math.min(next.subtasksPerStageRange[0], perStageCap), perStageCap];
  if (next.targetSubtasksPerStage !== null) {
    next.targetSubtasksPerStage = Math.min(next.targetSubtasksPerStage, bounds.subtasksPerStageCap);
  }
  const milestoneCap = Math.min(next.milestoneRange[1], bounds.milestoneCap);
  next.milestoneRange = [
    Math.max(1, Math.min(next.milestoneRange[0], milestoneCap - 1)),
    milestoneCap,
  ];
  if (next.targetMilestones !== null) {
    next.targetMilestones = Math.min(next.targetMilestones, bounds.milestoneCap);
  }
  if (next.targetTotalHours !== null) {
    next.targetTotalHours = Math.max(0.1, Math.round(Math.min(next.targetTotalHours, bounds.totalHoursCap) * 10) / 10);
  }

  // 派生锚重算（与 derivePlanningHints 同公式；单点目标值在钳后必然落在区间内）
  if (next.targetMilestones !== null && next.targetTotalHours !== null) {
    const structureStageCapacityHours = (next.subtasksPerStageRange[1] * next.subtaskMinutesRange[1]) / 60;
    next.rawTargetHoursPerMilestone = Math.round((next.targetTotalHours / next.targetMilestones) * 10) / 10;
    next.targetHoursPerMilestone = Math.min(structureStageCapacityHours, next.rawTargetHoursPerMilestone);
    if (next.targetSubtasksPerStage !== null) {
      next.targetMinutesPerTask = Math.min(
        next.subtaskMinutesRange[1],
        Math.round((next.targetTotalHours * 60) / (next.targetMilestones * next.targetSubtasksPerStage)),
      );
    }
  }

  // 缺口报告以钳后锚重算：装得下 → 作废；仍装不下 → 以新口径重报（limitingFactor 沿用原判）
  if (next.capacityDeficit && next.targetMilestones !== null && next.targetTotalHours !== null) {
    const lessonCountCap = next.subtasksPerStageRange[1];
    const lessonMinutesCap = next.subtaskMinutesRange[1];
    const capacityHours = (lessonCountCap * lessonMinutesCap * next.targetMilestones) / 60;
    const deficitRatio = 1 - capacityHours / next.targetTotalHours;
    next.capacityDeficit = deficitRatio > 0.05
      ? {
          ...next.capacityDeficit,
          requestedHours: Math.round(next.targetTotalHours * 10) / 10,
          capacityHours: Math.round(capacityHours * 10) / 10,
          deficitRatio: Math.round(deficitRatio * 1000) / 1000,
          bounds: {
            subtasksPerStage: lessonCountCap,
            subtaskMinutes: lessonMinutesCap,
            milestones: next.targetMilestones,
          },
        }
      : null;
  }
  return next;
}

/**
 * 预览用：按**路径生成同一口径**归一「用户确认的大纲」。
 *
 * 返回 plannedMilestones（**建议值**，与 path-planning 的 planningHints.targetMilestones 同源）、
 * milestoneRange（**权威区间**，生成时 LLM 在区间内决定里程碑数）与 stages（原始阶段，不再正则删减）。
 *
 * 背景（走查 P7）：预览与生成必须同源。方案乙把口径从"精确相等"放宽为"区间内"，
 * 因此确认卡应展示区间（而非承诺一个精确数）。
 */
export function derivePlannedOutline(confirmedProposal: unknown): {
  plannedMilestones: number | null;
  milestoneRange: [number, number] | null;
  stages: string[];
} {
  const proposal = confirmedProposal && typeof confirmedProposal === 'object'
    ? confirmedProposal as Record<string, unknown>
    : {};
  const stages = normalizeStringArray(
    proposal.key_stages ?? proposal.keyStages
  );
  const scopeSizeRaw = proposal.scope_size ?? proposal.scopeSize;
  const scopeSize = normalizeScopeSize(scopeSizeRaw);
  // targetMilestones 只由「阶段数 + scope_size」决定，其余入参不影响计数。
  // 颗粒度前缀（[单点概念] 等，2026-11-09）必须与真实生成同源：这里传**原始串**，
  // 让 derivePlanningHints 自己解析；先 normalize 成枚举会把自由文本洗成 null，
  // 预览就吃不到颗粒度钳制（实测：预览 3 段 vs 生成 2 段的失配）。
  const hints = derivePlanningHints(null, null, null, null, stages, null, typeof scopeSizeRaw === 'string' ? scopeSizeRaw : scopeSize);
  const hasSignal = stages.length > 0 || scopeSize !== null;
  const range = hasSignal && Array.isArray(hints?.milestoneRange) && hints.milestoneRange.length === 2
    ? ([hints.milestoneRange[0], hints.milestoneRange[1]] as [number, number])
    : null;
  // 2026-11-24 契约收窄：key_stages 只是方向切口，预览不再承诺「最终几个阶段」。
  // 前端用方向数展示大纲；实际阶段数由 Path 按认知盲区收敛。
  return { plannedMilestones: null, milestoneRange: range, stages };
}

/**
 * 把任意结构的 normalizedInput 做确定性清洗并附加 planningHints。
 * 原 skill 的 LLM 环节被证明信息零增量（seed 覆盖模型输出），此处即其确定性替代。
 * 输入缺字段保持缺失，不猜测、不扩写。
 */
/**
 * 透传 + 归一化（2026-09-22）。
 *
 * 背景：本函数原先对 resources / successCriteria 做**白名单重建**（不展开原对象），
 * 导致任何未声明的字段被静默裁掉 —— `resources.materials` 就是这样丢掉资料的
 * （下游 path.coordinator 只好"定帧后再挂一次"打补丁），排查花了 3 轮实验。
 * 现在语义改为：**先原样透传，再用归一化值覆盖已知字段**；未声明的键保留并打一条留痕日志
 * （静默裁剪必须可观测——与 stage-hints-clamp 同一个教训）。
 */
export function passThroughFramedFields<T extends Record<string, unknown>>(
  raw: Record<string, unknown> | null | undefined,
  normalized: T
): Record<string, unknown> & T {
  const base = raw && typeof raw === 'object' ? raw : {};
  return { ...base, ...normalized };
}

export function buildFramedNormalizedInput(input: unknown): FramedNormalizedInput {
  if (!input || typeof input !== 'object') return null as unknown as FramedNormalizedInput;
  const inputRecord = input as PathSceneFramingNormalizedInput;

  const learnerProfile = asRecord(inputRecord.learnerProfile);
  const problemSpace = asRecord(inputRecord.problemSpace);
  const confirmedProposal = inputRecord.confirmedProposal && typeof inputRecord.confirmedProposal === 'object'
    ? inputRecord.confirmedProposal as Record<string, unknown>
    : null;
  const resources = asRecord(inputRecord.resources);
  const successCriteriaInput = asRecord(inputRecord.successCriteria);

  const surfaceGoal = normalizeString(learnerProfile.surfaceGoal);
  // 废弃旧版身份分型标签（不再兼容无 clarification 的旧会话）
  const entryState: 'focused' | 'exploratory' | null = null;
  const intentType: string | null = null;
  const explicitProblem = normalizeString(problemSpace.realProblem);
  // 方案乙：不再用动词前缀黑名单静默删阶段（"学习/设计/分析/梳理…"开头的阶段会被误删，
  // 实测把"设计…固定动作"这类真阶段删掉）。"哪些算认知阶段"是语义判断，交给 LLM：
  // goal 提示词给约束，path-planning 可自行合并/拆分里程碑。
  const keyStages = normalizeStringArray(confirmedProposal?.keyStages);
  // 颗粒度前缀（[单点概念] 等）必须活着传进 derivePlanningHints：先 normalize 会把自由
  // 文本洗成 null，落库的 planningHints 就吃不到硬上界（实测 30min/课、2h 总量越过 1.2h 帽）。
  // 前缀读取顺序（2026-11-09 双定帧缝隙）：上游 coordinator 已定帧过一次，其 framed
  // confirmedProposal 里 scopeSize 已被 normalizeScopeSize 洗成 null，原文只在 scopeSizeRaw——
  // 这里必须先读 scopeSizeRaw，否则 path-generation.core 的二次定帧拿 undefined 重算 hints，
  // 把第一次定帧钳好的上界整段覆盖回去（实测探针：两次 framing，第二次 raw=undefined）。
  const scopeSizeRaw = confirmedProposal?.scopeSizeRaw ?? confirmedProposal?.scopeSize ?? confirmedProposal?.scope_size;
  const scopeSize = normalizeScopeSize(scopeSizeRaw);
  const timeBudget = normalizeString(resources.timeBudget) || normalizeString(resources.timePerWeek);
  const timeBudgetCadence = normalizeCadence(resources.timeBudgetCadence);
  const timePerSession = normalizeString(resources.timePerSession);
  const timeHorizon = normalizeString(resources.timeHorizon);
  const timeDimensions = (inputRecord.timeDimensions && typeof inputRecord.timeDimensions === 'object'
    ? inputRecord.timeDimensions
    : null) as TimeDimensionsInput;
  // 可选负荷信号：仅当调用方显式在 normalizedInput 上提供 learnerLoadProfile 时才影响推导，
  // 缺失（真实用户现有链路）时与今天完全一致。
  const learnerLoadProfile = (inputRecord.learnerLoadProfile && typeof inputRecord.learnerLoadProfile === 'object'
    ? inputRecord.learnerLoadProfile
    : null) as LearnerLoadProfile | null;
  // 可选分流判定（Goal 层产出）：仅当显式提供时收紧体量上界，缺失时行为与今天完全一致。
  const triage = inputRecord.triage && typeof inputRecord.triage === 'object'
    ? (inputRecord.triage as TriageHint)
    : null;
  // 窄目标措辞信号（R7-4，独立审查 H1 收紧）：只保留强窄目标短语。此前的
  // 「只要/只想/只需/只做/这件事」等宽泛词会把"只要每天半小时"这类真实大预算目标误判为窄目标。
  const narrowScopeSignal = /(只(?:攻|练|学)|单方向|一个方向|这一件事|这件事就够|不展开|专门(?:攻|练|学)|仅(?:攻|练|学))/
    .test([surfaceGoal, explicitProblem, ...keyStages].join(' '));
  const planningHints = derivePlanningHints(timeHorizon, timePerSession, timeBudget, timeBudgetCadence, keyStages, timeDimensions, typeof scopeSizeRaw === 'string' ? scopeSizeRaw : scopeSize, learnerLoadProfile, triage, narrowScopeSignal);
  // #242：读**内层 learnerProfile**（producer path.coordinator.ts:398-430 写的这层，顶层为旧快照兜底）；
  // 此前只读顶层 ⇒ 读不到，再由下方 else 整键删除，该字段从未通过定帧层。值无法归一也留痕。
  const rawSkillNature = learnerProfile.skillNature ?? inputRecord.skillNature;
  const rawPlatformJudgment = learnerProfile.platformJudgment ?? inputRecord.platformJudgment;
  // skill_nature / platform_judgment 是「能力物理属性」（AI 能否代跑核心动作、平台能否判对错），
  // 不是 entryState/intentType 那类身份分型——2026-11-22 起契约下照常透传：
  // 若在契约下置空，path-task-design 会按「字段缺失 → cognitive_internalized」兜底，
  // 工具操作型目标（Excel/SQL/批量处理）的「AI 代跑三段式」对所有新会话静默失效（实害已复现）。
  // 退场名单只收身份标签：entryState / intentType（上方已置 null）。
  const skillNature = normalizeSkillNature(rawSkillNature);
  // 平台可判定性（2026-10-26 二拆）：not_judgeable 时任务形态只能是「训练计划 + 复盘归因」，不得编自查卡假装可判定。
  const platformJudgment = normalizePlatformJudgment(rawPlatformJudgment);
  if (rawSkillNature != null && !skillNature) console.warn(`[path-framing] skillNature 无法归一，按缺失处理：${String(rawSkillNature).slice(0, 80)}`);
  if (rawPlatformJudgment != null && !platformJudgment) console.warn(`[path-framing] platformJudgment 无法归一，按缺失处理：${String(rawPlatformJudgment).slice(0, 80)}`);
  // 校内锚：LLM 抽取口径（2026-09-30 用户拍板「不要走正则，走大模型自身的推理理解」）。
  // goal-conversation 的 understanding.school_anchor → visibleSummary → buildNormalizedInputV1
  // → 此处透传。没有该键（非校内学习者/旧链路）时**不注入**，不做任何关键词匹配兜底。
  const rawAnchor = inputRecord.schoolAnchor && typeof inputRecord.schoolAnchor === 'object' ? inputRecord.schoolAnchor as Record<string, unknown> : null;
  const anchorStr = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const schoolAnchor: { textbook: string | null; examScope: string | null; schoolPace: string | null } | null = rawAnchor
    ? (() => {
        const parsed = {
          textbook: anchorStr(rawAnchor.textbook),
          examScope: anchorStr(rawAnchor.examScope),
          schoolPace: anchorStr(rawAnchor.schoolPace),
        };
        return parsed.textbook || parsed.examScope || parsed.schoolPace ? parsed : null;
      })()
    : null;

  const framed: FramedNormalizedInput = {
    ...inputRecord,
    version: typeof inputRecord.version === 'string' ? inputRecord.version : '1.0',
    learnerProfile: {
      ...learnerProfile,
      surfaceGoal,
      entryState,
      intentType,
      currentBaseline: {
        level: normalizePathDifficulty((learnerProfile.currentBaseline as { level?: unknown } | null | undefined)?.level),
        evidence: normalizeString((learnerProfile.currentBaseline as { evidence?: unknown } | null | undefined)?.evidence),
      },
      motivation: normalizeString(learnerProfile.motivation),
      urgency: normalizeString(learnerProfile.urgency),
      backgroundExperience: normalizeString(learnerProfile.backgroundExperience),
      painPoints: normalizeStringArray(learnerProfile.painPoints),
      learningSignal: normalizeString(learnerProfile.learningSignal),
      goalOrientation: normalizeString(learnerProfile.goalOrientation),
      constraintsAndBoundaries: normalizeStringArray(learnerProfile.constraintsAndBoundaries),
    },
    problemSpace: {
      ...problemSpace,
      realProblem: explicitProblem,
      scenario: normalizeString(problemSpace.scenario),
      currentPainPoint: normalizeString(problemSpace.currentPainPoint),
    },
    resources: passThroughFramedFields(resources, {
      timeBudget,
      timeBudgetCadence,
      timePerWeek: normalizeString(resources.timePerWeek) || timeBudget,
      timePerSession,
      timeHorizon,
      deadlineText: normalizeString(resources.deadlineText),
      // P0.1 绝对日期（TIME-TRUST-SCHEME-20261001）：goal 模型解析出的外部截止锚，
      // 透传给 path-planning（prompt 可见）；缺失时不注入约束。
      deadlineDate: normalizeDeadlineDate(resources.deadlineDate),
    }),
    successCriteria: passThroughFramedFields(successCriteriaInput, {
      observableResult: normalizeString(successCriteriaInput.observableResult),
      acceptanceCheck: normalizeString(successCriteriaInput.acceptanceCheck),
    }),
    confirmedProposal: confirmedProposal
      ? {
          learningDirection: normalizeString(confirmedProposal.learningDirection),
          firstDeliverable: normalizeString(confirmedProposal.firstDeliverable),
          keyStages,
          outOfScope: normalizeStringArray(confirmedProposal.outOfScope),
          scopeSize: normalizeScopeSize(confirmedProposal.scopeSize ?? confirmedProposal.scope_size),
          // 颗粒度前缀原文透传（2026-11-09 装配缝隙修复）：normalizeScopeSize 会把
          // 「[单点概念] …」自由文本洗成 null，下游二次定帧 / enrichment 的防御性再钳
          // 就没了信号（实测探针：双定帧第二次 raw=undefined，第一次的钳制被整段覆盖）。
          // 原文只在有前缀语义时带出（parseTopicGranularity 认得出才有意义）。
          ...(parseTopicGranularity(
            confirmedProposal.scopeSizeRaw ?? confirmedProposal.scopeSize ?? confirmedProposal.scope_size,
          )
            ? {
                scopeSizeRaw:
                  confirmedProposal.scopeSizeRaw ?? confirmedProposal.scopeSize ?? confirmedProposal.scope_size,
              }
            : {}),
        }
      : null,
    timeDimensions,
    planningHints: planningHints as PlanningHints & Record<string, unknown>,
  };
  // 锚透传：LLM 给出且至少一项有值才带出；否则把入参里可能存在的空壳键删掉
  // （下游按"键不存在"判定非校内路径，空壳会让锚规则误触发）。
  if (schoolAnchor) framed.schoolAnchor = schoolAnchor;
  else delete framed.schoolAnchor;
  // 技能性质（2026-10-26）：决定「AI 能否替学习者代跑核心动作」，与锚一样只在有值时带出，放在 learnerProfile 内
  // （path/stage 两处 prompt 都已引用它，不必新增顶层契约）。
  if (skillNature) {
    framed.learnerProfile.skillNature = skillNature;
  } else {
    delete framed.learnerProfile.skillNature;
  }
  // 平台可判定性（2026-10-26 二拆）：下游 path-task-design 据此决定任务形态——not_judgeable 时只能给
  // 「训练计划 + 复盘归因」，禁止把身体技能降级成写自查卡。
  if (platformJudgment) {
    framed.learnerProfile.platformJudgment = platformJudgment;
  } else {
    delete framed.learnerProfile.platformJudgment;
  }
  return framed;
}

export const attachPlanningHints = buildFramedNormalizedInput;

