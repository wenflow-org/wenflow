// 学习服务 - 模块级纯工具函数（自 learning.service.ts 抽离，行为保持不变；无 this / prisma）
import type {
  GeneratePathData,
  GoalToPathHandoffSnapshot,
  NewPathTaskType,
  ParsedPathGenerationStatus,
  PathAdjustmentEvidence,
  PathAdjustmentPolicy,
  PathCognitiveConcept,
  PathCognitiveDesign,
  PathCoreStep,
  PathNormalizedInputSnapshot,
  PathSceneFraming,
  PathSceneFramingNormalizedInput,
} from './learning.types';
import { DISPLAY_LABEL_MAP, NEW_PATH_TASK_TYPES } from './learning.constants';
import type { PathGenerationPhase } from './path-generation-status';
import type { LearnerLoadProfile, TriageHint } from './path-planning-hints';
import type { ResponseTriage } from './response-triage';

type LooseObject = Record<string, unknown>;

interface PromptCognitiveSection {
  prerequisiteTree?: unknown;
  coreConcepts?: Array<{ id?: unknown; name?: unknown; [key: string]: unknown }>;
  [key: string]: unknown;
}

interface PromptKcAnnotation extends Record<string, unknown> {
  conceptKcs?: Array<Record<string, unknown>>;
  taskKcLinks?: Array<Record<string, unknown>>;
}

interface PromptGoalFinalPayload extends Record<string, unknown> {
  sourceConversationId?: string | null;
  rawGoal?: string | null;
  finalUserVisible?: string | null;
  visibleSummary?: unknown;
  conversationHistory?: unknown[];
}

interface ParsedPathPromptTemplate extends Record<string, unknown> {
  _generation?: Record<string, unknown> | null;
  sceneFraming?: (PathSceneFraming & Record<string, unknown>) | null;
  sceneFramingRaw?: unknown;
  sceneFramingInput?: Record<string, unknown> | null;
  pathAgentInput?: Record<string, unknown> | null;
  pathAgentRaw?: unknown;
  stageDesigns?: Record<string, unknown> | null;
  normalizedInput?: unknown;
  normalizedInputSnapshot?: unknown;
  goalFinalPayload?: PromptGoalFinalPayload | null;
  cognitiveCore?: PromptCognitiveSection | null;
  cognitiveDesign?: PromptCognitiveSection | null;
  materialRefs?: Record<string, unknown> | null;
  misconceptionHints?: Record<string, unknown> | null;
  taskMaterials?: Record<string, unknown> | null;
  taskAdjustability?: Record<string, unknown> | null;
  /** 内部判分判据 sidecar（2026-12-23）：byTask[subtaskId] = truthCard.criteria */
  kcCriteria?: Record<string, unknown> | null;
  kcAnnotation?: PromptKcAnnotation | null;
  suggestedMilestones?: unknown[] | null;
  replanSnapshots?: unknown;
  source?: unknown;
  mode?: unknown;
}

function asLooseObject(value: unknown): LooseObject | null {
  return value !== null && typeof value === 'object' ? value as LooseObject : null;
}

function readTaskEstimatedMinutes(value: unknown): number {
  return Number(asLooseObject(value)?.estimatedMinutes) || 0;
}

/**
 * 以任务分钟汇总归一「预计投入」展示时长（唯一用户可逐条核对的真实来源）：
 * - path.estimatedHours / milestone.estimatedHours 在骨架期由 path-planning LLM 粗估，
 *   与 path-task-design 逐任务产出的 estimatedMinutes 系统性脱节（无生成后校准），
 *   长期出现「路径 40h 但任务合计 12h」之类的偏差。
 * - 展示改由任务分钟汇总推导：
 *   阶段小时 = 该阶段任务分钟/60（1 位小数，下限 0.1）；
 *   路径小时 = **全部任务分钟合计/60**（1 位小数）＋无任务阶段的 LLM 原值
 *   —— 不再 Σ 阶段取整值：零头各自进位会把总量抬高（走查 P8：
 *   375min=6.25h 被算成 2+2+3=7h）。
 * - 阶段小时此前向上取整到整小时（至少 1h）：一节 25 分钟的课会显示成 1 小时，
 *   小目标被虚标 2 倍以上（2026-12-05 学时降维后改为如实累加，与落库口径一致）。
 * - 无任务或生成中（骨架期）时保留 LLM 原值（此时任务分钟尚不存在，原估是唯一参考）。
 * 原始 LLM 估算保留在 estimatedHoursRaw 供内部评估/诊断使用。
 */
/**
 * 展示学时的唯一换算口径：任务分钟如实累加 → 小时（1 位小数，下限 0.1）。
 * 不向上取整、不夹上下限——生成落库、重排回写、回退重算、展示归一四处同式，
 * 改这一处即全链生效（学时降维 2026-12-05）。
 */
export function taskMinutesToDisplayHours(totalMinutes: number): number {
  return Math.max(0.1, Math.round((totalMinutes / 60) * 10) / 10);
}

export function normalizePathHoursFromTasks(
  path: { estimatedHours?: number | null; milestones?: Array<Record<string, unknown>> | null }
): { estimatedHours: number | null; estimatedHoursRaw: number | null; milestones: Array<Record<string, unknown>> } {
  const milestones: Array<Record<string, unknown>> = Array.isArray(path.milestones) ? path.milestones : [];

  // 阶段级归一：任务分钟 → 小时（1 位小数）。无任务的阶段保留 LLM 原值。
  const normalizedMilestones: Array<Record<string, unknown>> = milestones.map((rawMilestone): Record<string, unknown> => {
    const m = asLooseObject(rawMilestone) ?? {};
    const tasks = Array.isArray(m.subtasks) ? m.subtasks as unknown[] : [];
    const rawHours = typeof m.estimatedHours === 'number' && m.estimatedHours > 0 ? m.estimatedHours : null;
    if (tasks.length === 0) {
      return { ...m, estimatedHours: rawHours, estimatedHoursRaw: rawHours };
    }
    const totalMinutes = tasks.reduce<number>((sum, t) => sum + readTaskEstimatedMinutes(t), 0);
    const normalized = taskMinutesToDisplayHours(totalMinutes);
    return { ...m, estimatedHours: normalized, estimatedHoursRaw: rawHours };
  });

  // 路径级归一：按**真实任务分钟**一次性换算（1 位小数），与任务明细可核对；
  // 无任务的阶段（骨架期/未展开）仍按其 LLM 原值计入，避免丢估算。
  // 旧实现是 Σ「各阶段向上取整后的小时」——每阶段的零头各自进位再累加，
  // 系统性偏高（走查 P8：45+60+45+75+60+90 = 375min = 6.25h，旧算法 2+2+3 = 7h）。
  const allTasks = normalizedMilestones.flatMap((m) => {
    const tasks = Array.isArray(m?.subtasks) ? m.subtasks as unknown[] : [];
    return tasks;
  });
  const rawPathHours = typeof path.estimatedHours === 'number' && path.estimatedHours > 0 ? path.estimatedHours : null;
  if (allTasks.length === 0) {
    return { estimatedHours: rawPathHours, estimatedHoursRaw: rawPathHours, milestones: normalizedMilestones };
  }
  const totalTaskMinutes = allTasks.reduce<number>((sum, t) => sum + readTaskEstimatedMinutes(t), 0);
  const tasklessStageHours = normalizedMilestones.reduce<number>((sum, m) => {
    const tasks = Array.isArray(m?.subtasks) ? m.subtasks as unknown[] : [];
    return sum + (tasks.length === 0 && typeof m?.estimatedHours === 'number' ? m.estimatedHours : 0);
  }, 0);
  const normalizedPathHours = Math.round(((totalTaskMinutes / 60) + tasklessStageHours) * 10) / 10;
  return {
    estimatedHours: Math.max(0.1, normalizedPathHours),
    estimatedHoursRaw: rawPathHours,
    milestones: normalizedMilestones,
  };
}

export function parsePathSummary(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = asLooseObject(JSON.parse(raw));
    const summary = parsed?.summary;
    return typeof summary === 'string' && summary.trim() ? summary.trim() : null;
  } catch {
    return null;
  }
}

export interface PathTitleCleanup {
  /** 清洗后的名称（用户可见） */
  title: string;
}

/**
 * 路径名称清洗（**用户可见名称的唯一入口**）。
 *
 * 只去掉模板尾巴"学习路径/学习计划/路径计划"（结构清理）。
 * 2026-12-07：水平词（入门/进阶/实战…）不再按词表剥离——那是用中文词表猜用户可见语义，
 * 且会把主题词误伤（"基础理财规划"里的「基础」是主题）。名称怎么起交回提示词与产品迭代。
 */
export function cleanPathTitleDetailed(title: string): PathTitleCleanup {
  const t = typeof title === 'string' ? title.trim() : '';
  const cleaned = t.replace(/(?:[，,、\s]*)(?:学习路径|学习计划|路径计划)$/, '').trim();
  return { title: cleaned || t };
}

export function cleanPathTitle(title: string): string {
  return cleanPathTitleDetailed(title).title;
}

/** subject 长度上限：超过即视为把目标原文误当学科，改用路径名兜底 */
export const MAX_PATH_SUBJECT_LENGTH = 24;

/**
 * 解析学习路径 subject。
 * 背景：path-planning 的 analyzeInput 用 `input.goal` 当 subject，导致 learning_paths.subject
 * 常被写成几百字目标原文，进而污染教学 prompt、管理端内容列表与 Dashboard 路径卡副标题。
 * 规则：subject 简洁（<= MAX_PATH_SUBJECT_LENGTH）则沿用；否则用清洗后的路径名兜底。
 */
export function resolvePathSubject(subject: unknown, fallbackTitle: string): string {
  const raw = typeof subject === 'string' ? subject.trim() : '';
  if (raw && raw.length <= MAX_PATH_SUBJECT_LENGTH) return raw;
  return fallbackTitle;
}

/** JSON 列（Prisma 里是字符串）→ 对象/数组；已是对象则原样返回 */
function parseJsonColumn(value: unknown): unknown {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string') return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** 消息时间戳（升序，毫秒） */
function readMessageTimestamps(messages: unknown): number[] {  const list = parseJsonColumn(messages);
  if (!Array.isArray(list)) return [];
  return (list as unknown[])
    .map((m) => {
      const timestamp = asLooseObject(m)?.timestamp;
      return timestamp ? new Date(timestamp as string | number | Date).getTime() : NaN;
    })
    .filter((t: number) => Number.isFinite(t))
    .sort((a: number, b: number) => a - b);
}

/**
 * 未结束会话的活跃时长估算（口径同 AITeachingCoordinator.computeEffectiveDurationMinutes）：
 * - 结束时刻取「暂停中 → pausedAt；否则 → updatedAt（最后一次动作）」，
 *   而不是 now —— 否则把「离开之后放置的时间」越算越多；
 * - 减去累计暂停时长；
 * - 再用消息时间戳间隔（>20 分钟视为离开）给出的活跃时长封顶，
 *   防止合盖/杀进程等无 pagehide 场景把 idle 算进学习时长。
 */
function estimateActiveMinutes(
  session: { messages?: unknown; teachingState?: unknown; updatedAt?: Date | string | null } | null | undefined,
  startMs: number,
  /** 预解析的消息时间戳（调用方已 parse 过 messages 时传入，避免同一大 JSON 解析两遍） */
  precomputedTimes?: number[]
): number {
  const state = asLooseObject(parseJsonColumn(session?.teachingState));
  const rawArtifacts = state?.sessionArtifacts;
  const artifacts: Record<string, unknown> = (rawArtifacts && typeof rawArtifacts === 'object')
    ? rawArtifacts as Record<string, unknown>
    : (state ?? {});
  let pausedDurationMs = Number(artifacts?.pausedDurationMs ?? 0);
  if (!Number.isFinite(pausedDurationMs) || pausedDurationMs < 0) pausedDurationMs = 0;

  const times = precomputedTimes ?? readMessageTimestamps(session?.messages);
  const pausedAtMs = typeof artifacts?.pausedAt === 'string' ? new Date(artifacts.pausedAt).getTime() : NaN;
  const updatedAtMs = session?.updatedAt ? new Date(session.updatedAt).getTime() : NaN;
  // 终点信号优先级：暂停中 → pausedAt（那一刻离开）；否则 → updatedAt（最后一次动作）。
  // 两者都没有时，仅当有消息可封顶才允许用 now；否则不猜（返回 0，保持旧行为）。
  const endMs = Number.isFinite(pausedAtMs)
    ? pausedAtMs
    : (Number.isFinite(updatedAtMs) ? updatedAtMs : (times.length > 0 ? Date.now() : NaN));
  if (!Number.isFinite(endMs)) return 0;

  const wallMinutes = Math.max(1, Math.round((endMs - startMs - pausedDurationMs) / 60000));
  if (times.length === 0) return wallMinutes;

  let activeMinutes = 0;
  for (let i = 1; i < times.length; i++) {
    // 间隔 > 20 分钟视为离开（与 computeEffectiveDurationMinutes 同口径）
    activeMinutes += Math.min((times[i] - times[i - 1]) / 60000, 20);
  }
  // 首尾窗按**实测**补：首条消息前的引导段 + 最后活动后的收尾段，各封顶 10 分钟。
  // （旧实现是固定 +60 分钟，对"消息少、挂得久"的会话明显偏松——走查 N6：
  //   学习台出现「今日已学 67 / 60 分钟」这类只能靠墙钟解释的数字。）
  const leadInMinutes = Math.min(Math.max((times[0] - startMs) / 60000, 0), 10);
  const tailMinutes = Math.min(Math.max((endMs - times[times.length - 1]) / 60000, 0), 10);
  const messageCap = Math.round(activeMinutes + leadInMinutes + tailMinutes);
  return Math.max(1, Math.min(wallMinutes, messageCap));
}

/**
 * 会话有效时长（分钟）统一口径。
 *
 * 优先级：
 * 1. `duration` 列（收束时已扣除暂停/idle 并封顶）；
 * 2. `endTime − startTime`（超时等未写 duration 的历史会话），封顶 30 分钟；
 * 3. **未结束的会话**（active/paused）：按 startTime → 最后活动（扣暂停）估算，
 *    并用消息时间戳间隔封顶 —— 缺这一档时，「学了一节课后暂停/离开」在
 *    学习历史、学习台、学习状态里会显示 0 分钟
 *    （走查 P9 实测：学了约 10 分钟 → 学习历史「累计时长 0 分钟」）。
 *
 * 学习历史的「累计时长」、/learning/stats、学习状态聚合都走这里，避免各页各算。
 * 注意：调用方查询会话时需带上 status/messages/teachingState/updatedAt，
 * 否则只能退化为第 1、2 档（见 /learning/stats 与 assemble-learning-state 的 select）。
 */
export function normalizeSessionDurationMinutes(session: {
  duration?: number | null;
  startTime?: Date | string | null;
  endTime?: Date | string | null;
  status?: string | null;
  messages?: unknown;
  teachingState?: unknown;
  updatedAt?: Date | string | null;
}): number {
  // 2026-12-02 连续记录修复：已水合消息里没有 role='user' 的回合（空会话 / 只发了开场白）
  // 不算学习证据，时长归零。此前这类会话在 duration>0 分支被兜成 1 分钟，学习台与成就
  // 按「当日时长 > 0」计连续天数，一次误点开课就能续上连续记录。
  // 空数组 = 调用方明确水合到「没有任何消息」；无 role 字段的历史夹具保持原口径。
  const rawMessageList = parseJsonColumn(session.messages);
  const messageList: unknown[] | null = Array.isArray(rawMessageList) ? rawMessageList as unknown[] : null;
  if (messageList
    && (messageList.length === 0
      || (messageList.some((m) => typeof asLooseObject(m)?.role === 'string')
        && !messageList.some((m) => asLooseObject(m)?.role === 'user')))) {
    return 0;
  }
  const rawDuration = session.duration ?? 0;
  if (rawDuration > 0) {
    // 历史兼容：部分会话把秒写入 duration；同时封顶 24 小时（防脏数据污染累计口径）
    const minutes = rawDuration > 24 * 60 ? Math.round(rawDuration / 60) : rawDuration;
    return Math.max(1, Math.min(minutes, 24 * 60));
  }
  const start = session.startTime ? new Date(session.startTime).getTime() : NaN;
  const end = session.endTime ? new Date(session.endTime).getTime() : NaN;
  if (Number.isFinite(start) && Number.isFinite(end)) {
    return Math.max(1, Math.min(30, Math.round((end - start) / 60000)));
  }
  if (!Number.isFinite(start)) return 0;
  // 2026-09-27 口径修复（外部走查）：估算分支必须和上面同档封顶，且没有消息就不许猜。
  // 实测：跨夜没关的暂停会话被判成 1623 分钟（27 小时，且 0 条消息），
  // 同日总计「2 次 · 1624 分钟」与累计「1756 分钟」全是假数；同一天里
  // 「已超时」的同类中止会话却因走封顶分支显示 30 分钟——三条路径三种口径。
  // 现在：无消息 = 无学习证据 → 0（前端显示「—」）；有消息 → 与结束分支同档封顶。
  // messages 只解析一次，时间戳数组传给 estimateActiveMinutes 复用（旧口径同一大 JSON parse 两遍）。
  const messageTimes = readMessageTimestamps(session?.messages);
  if (!messageTimes.length) return 0;
  return Math.max(1, Math.min(30, estimateActiveMinutes(session, start, messageTimes)));
}

export function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[])
    .map((item) => typeof item === 'string' ? item.trim() : '')
    .filter(Boolean);
}

export function normalizeConversationHistory(value: unknown): Array<{ role: string; content: string }> {
  if (!Array.isArray(value)) return [];
  return (value as unknown[])
    .map((rawMessage) => {
      const message = asLooseObject(rawMessage);
      return {
        role: typeof message?.role === 'string' ? message.role : 'user',
        content: typeof message?.content === 'string' ? message.content : ''
      };
    })
    .filter((message) => message.content);
}

export function normalizeConceptText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function buildConceptMap(cognitiveDesign: PathCognitiveDesign | null | undefined): Map<string, PathCognitiveConcept> {
  const map = new Map<string, PathCognitiveConcept>();
  const concepts = Array.isArray(cognitiveDesign?.coreConcepts) ? cognitiveDesign!.coreConcepts! : [];
  for (const concept of concepts) {
    if (!concept?.id || !concept?.name) continue;
    map.set(concept.id, concept);
  }
  return map;
}

export function resolveTaskConcept(
  linkedConceptId: string | null | undefined,
  cognitiveDesign: PathCognitiveDesign | null | undefined,
  fallbackText?: string | null | undefined,
  /** 预建的概念 Map：循环内逐任务调用时由调用方建一次传入，避免每任务重建整张 Map */
  prebuiltConceptMap?: Map<string, PathCognitiveConcept>
): {
  linkedConceptId: string | null;
  linkedConceptName: string | null;
  linkedConceptDescription: string | null;
  conceptSource: 'linked-concept' | 'fallback-text' | 'missing';
} {
  const conceptId = normalizeConceptText(linkedConceptId);
  const conceptMap = prebuiltConceptMap ?? buildConceptMap(cognitiveDesign);
  const concept = conceptId ? conceptMap.get(conceptId) : null;

  if (concept) {
    return {
      linkedConceptId: concept.id,
      linkedConceptName: concept.name,
      linkedConceptDescription: concept.description || null,
      conceptSource: 'linked-concept'
    };
  }

  const fallback = normalizeConceptText(fallbackText);
  if (fallback) {
    return {
      linkedConceptId: conceptId,
      linkedConceptName: fallback,
      linkedConceptDescription: null,
      conceptSource: 'fallback-text'
    };
  }

  return {
    linkedConceptId: conceptId,
    linkedConceptName: null,
    linkedConceptDescription: null,
    conceptSource: 'missing'
  };
}

export function resolveMilestoneConcept(
  conceptId: string | null | undefined,
  cognitiveDesign: PathCognitiveDesign | null | undefined,
  fallbackText?: string | null | undefined
): {
  coreConceptId: string | null;
  coreConceptName: string | null;
  coreConceptDescription: string | null;
  conceptSource: 'linked-concept' | 'fallback-text' | 'missing';
} {
  const resolved = resolveTaskConcept(conceptId, cognitiveDesign, fallbackText);
  return {
    coreConceptId: resolved.linkedConceptId,
    coreConceptName: resolved.linkedConceptName,
    coreConceptDescription: resolved.linkedConceptDescription,
    conceptSource: resolved.conceptSource,
  };
}

export function inferMilestoneConceptFromTasks(tasks: unknown[]): string | null {
  const counts = new Map<string, number>();
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const record = asLooseObject(task);
    const conceptId = typeof record?.linkedConcept === 'string' && record.linkedConcept.trim()
      ? record.linkedConcept.trim()
      : null;
    if (!conceptId) continue;
    counts.set(conceptId, (counts.get(conceptId) || 0) + 1);
  }

  let winner: string | null = null;
  let maxCount = 0;
  counts.forEach((count, conceptId) => {
    if (count > maxCount) {
      winner = conceptId;
      maxCount = count;
    }
  });
  return winner;
}

export function getSceneFramingNormalizedInput(sceneFraming: PathSceneFraming | null | undefined): PathSceneFramingNormalizedInput | null {
  if (!sceneFraming || !sceneFraming.normalizedInput || typeof sceneFraming.normalizedInput !== 'object') {
    return null;
  }
  return sceneFraming.normalizedInput;
}

export function isStructuredNormalizedInput(value: unknown): value is PathSceneFramingNormalizedInput {
  const record = asLooseObject(value);
  if (!record) return false;
  return !!(
    record.learnerProfile
    || record.problemSpace
    || record.resources
    || record.successCriteria
    || record.planningHints
  );
}

export function resolvePersistedNormalizedInput(parsedTemplate: Record<string, unknown> | null | undefined): PathSceneFramingNormalizedInput | null {
  const candidate = parsedTemplate?.normalizedInput;
  return isStructuredNormalizedInput(candidate) ? candidate : null;
}

export function resolveNormalizedInputSnapshot(parsedTemplate: Record<string, unknown> | null | undefined): PathNormalizedInputSnapshot | null {
  const snapshot = parsedTemplate?.normalizedInputSnapshot;
  return snapshot && typeof snapshot === 'object' ? (snapshot as PathNormalizedInputSnapshot) : null;
}

export function getSceneFramingFirstDeliverable(sceneFraming: PathSceneFraming | null | undefined): string | null {
  const normalizedInput = getSceneFramingNormalizedInput(sceneFraming);
  const confirmedProposalDeliverable = typeof normalizedInput?.confirmedProposal?.firstDeliverable === 'string'
    ? normalizedInput.confirmedProposal.firstDeliverable.trim()
    : '';
  if (confirmedProposalDeliverable) return confirmedProposalDeliverable;

  return typeof sceneFraming?.firstDeliverable === 'string' && sceneFraming.firstDeliverable.trim()
    ? sceneFraming.firstDeliverable.trim()
    : null;
}

export function getSceneFramingFocusSource(sceneFraming: PathSceneFraming | null | undefined): string[] {
  const normalizedInput = getSceneFramingNormalizedInput(sceneFraming);
  const keyStages = normalizeStringArray(normalizedInput?.confirmedProposal?.keyStages);
  if (keyStages.length > 0) return keyStages;

  return normalizeStringArray(sceneFraming?.planningFocus);
}

export function getSceneFramingFallbackDomain(sceneFraming: PathSceneFraming | null | undefined): string | null {
  const normalizedInput = getSceneFramingNormalizedInput(sceneFraming);
  const surfaceGoal = typeof normalizedInput?.learnerProfile?.surfaceGoal === 'string'
    ? normalizedInput.learnerProfile.surfaceGoal.trim()
    : '';
  if (surfaceGoal) return surfaceGoal;

  const realProblem = typeof normalizedInput?.problemSpace?.realProblem === 'string'
    ? normalizedInput.problemSpace.realProblem.trim()
    : '';
  if (realProblem) return realProblem;

  if (typeof sceneFraming?.cognitiveDomain === 'string' && sceneFraming.cognitiveDomain.trim()) {
    return sceneFraming.cognitiveDomain.trim();
  }

  if (typeof sceneFraming?.intent === 'string' && sceneFraming.intent.trim()) {
    return sceneFraming.intent.trim();
  }

  return null;
}

export function parsePathCognitiveDesign(raw: string | null): PathCognitiveDesign | null {
  if (!raw) return null;

  try {
    const parsed = asLooseObject(JSON.parse(raw));
    const rawCandidate = parsed?.cognitiveCore || parsed?.cognitiveDesign;

    if (!rawCandidate || typeof rawCandidate !== 'object') {
      return null;
    }
    const candidate = rawCandidate as Record<string, unknown>;

    const cognitiveDomain = typeof candidate.cognitiveDomain === 'string' && candidate.cognitiveDomain.trim()
      ? candidate.cognitiveDomain.trim()
      : null;
    const coreConcepts: PathCognitiveConcept[] = Array.isArray(candidate.coreConcepts)
      ? (candidate.coreConcepts as unknown[])
          .map((rawConcept, index): PathCognitiveConcept | null => {
            const concept = asLooseObject(rawConcept);
            const name = typeof concept?.name === 'string' ? concept.name.trim() : '';
            if (!name) return null;
            const role = concept?.role === 'hub' ? 'hub' : 'supporting';
            const description = typeof concept?.description === 'string' && concept.description.trim()
              ? concept.description.trim()
              : undefined;
            return {
              id: typeof concept?.id === 'string' && concept.id.trim() ? concept.id.trim() : `concept-${index + 1}`,
              name,
              role,
              description,
            };
          })
          .filter((concept): concept is PathCognitiveConcept => concept !== null)
      : [];

    if (!cognitiveDomain && coreConcepts.length === 0) {
      return null;
    }

    // 路径大问题 / 答案骨架（P1）：与 domainAnchors/topology 同为读回白名单字段；
    // 旧模板没有这两个键时不凭空造键，保留「未提供」语义。
    const bigQuestion = typeof candidate.bigQuestion === 'string' && candidate.bigQuestion.trim()
      ? candidate.bigQuestion.trim()
      : null;
    const skeleton: string[] = Array.isArray(candidate.skeleton)
      ? (candidate.skeleton as unknown[])
          .map((item) => (typeof item === 'string' ? item.trim() : ''))
          .filter((item) => item.length > 0)
      : [];

    return {
      cognitiveDomain,
      coreConcepts,
      ...(bigQuestion ? { bigQuestion } : {}),
      ...(skeleton.length > 0 ? { skeleton } : {}),
      // loadProfile 已退役（2026-12-05）：path-planning 自贴的负荷序数标签不再落库、不再下发。
      ...(candidate.prerequisiteTree !== undefined ? { prerequisiteTree: candidate.prerequisiteTree } : {}),
      // 2026-11-19 端到端审计：本函数是「落库后读回 cognitiveCore」的唯一入口。白名单漏字段，
      // domainAnchors/topology 就会在 stage-enrichment 与 replan 侧凭空消失（生成侧有、读侧没有）。
      ...(candidate.domainAnchors !== undefined
        ? { domainAnchors: candidate.domainAnchors as PathCognitiveDesign['domainAnchors'] }
        : {}),
      ...(candidate.topology !== undefined
        ? { topology: candidate.topology as PathCognitiveDesign['topology'] }
        : {}),
    };
  } catch {
    return null;
  }
}

export function parsePathMilestoneConceptBindings(raw: string | null): Array<{ stageNumber: number; coreConcept: string | null; title?: string | null }> {
  if (!raw) return [];

  try {
    const parsed = asLooseObject(JSON.parse(raw));
    const taskChain = asLooseObject(parsed?.taskChain);
    const milestones: unknown[] = Array.isArray(taskChain?.milestones)
      ? taskChain.milestones as unknown[]
      : Array.isArray(parsed?.milestones)
        ? parsed.milestones as unknown[]
        : [];

    return milestones.map((rawMilestone, index) => {
      const milestone = asLooseObject(rawMilestone);
      const rawStageNumber = Number(milestone?.stageNumber);
      return {
        stageNumber: Number.isFinite(rawStageNumber) ? rawStageNumber : index + 1,
        coreConcept: typeof milestone?.coreConcept === 'string' && milestone.coreConcept.trim() ? milestone.coreConcept.trim() : null,
        title: typeof milestone?.title === 'string' && milestone.title.trim() ? milestone.title.trim() : null,
      };
    });
  } catch {
    return [];
  }
}

export function parsePathAdjustmentPolicy(raw: string | null): PathAdjustmentPolicy | null {
  if (!raw) return null;

  try {
    const parsed = asLooseObject(JSON.parse(raw));
    const candidate = asLooseObject(parsed?.adjustmentPolicy);

    if (!candidate) {
      return null;
    }

    const allowedModes: Array<'expand' | 'compress' | 'replan'> = Array.isArray(candidate.allowedModes)
      ? (candidate.allowedModes as unknown[]).filter(
          (mode): mode is 'expand' | 'compress' | 'replan' =>
            mode === 'expand' || mode === 'compress' || mode === 'replan'
        )
      : [];
    const rawRecommendedMode = candidate.recommendedMode;
    const recommendedMode: PathAdjustmentPolicy['recommendedMode'] = rawRecommendedMode === 'expand'
      || rawRecommendedMode === 'compress'
      || rawRecommendedMode === 'replan'
      ? rawRecommendedMode
      : null;
    const rawTriggerSource = candidate.triggerSource;
    const triggerSource: PathAdjustmentPolicy['triggerSource'] = rawTriggerSource === 'learn'
      || rawTriggerSource === 'ai-teaching'
      || rawTriggerSource === 'profile-learner-model-agent'
      || rawTriggerSource === 'skill:profile-learner-model'
      || rawTriggerSource === 'system'
      ? rawTriggerSource
      : null;

    if (allowedModes.length === 0 && !recommendedMode && !triggerSource) {
      return null;
    }

    return {
      allowedModes,
      recommendedMode,
      triggerSource,
    };
  } catch {
    return null;
  }
}

export function parsePathAdjustmentEvidence(raw: string | null): PathAdjustmentEvidence | null {
  if (!raw) return null;

  try {
    const parsed = asLooseObject(JSON.parse(raw));
    const candidate = asLooseObject(parsed?.adjustmentEvidence);

    if (!candidate) {
      return null;
    }

    const rawPacingSignal = candidate.pacingSignal;
    const pacingSignal: PathAdjustmentEvidence['pacingSignal'] = rawPacingSignal === 'fast'
      || rawPacingSignal === 'slow'
      || rawPacingSignal === 'balanced'
      ? rawPacingSignal
      : null;

    const evidence: PathAdjustmentEvidence = {
      stableConcepts: normalizeStringArray(candidate.stableConcepts),
      fragileConcepts: normalizeStringArray(candidate.fragileConcepts),
      strugglingConcepts: normalizeStringArray(candidate.strugglingConcepts),
      prerequisiteGaps: normalizeStringArray(candidate.prerequisiteGaps),
      pacingSignal,
    };

    if (
      evidence.stableConcepts?.length === 0
      && evidence.fragileConcepts?.length === 0
      && evidence.strugglingConcepts?.length === 0
      && evidence.prerequisiteGaps?.length === 0
      && !evidence.pacingSignal
    ) {
      return null;
    }

    return evidence;
  } catch {
    return null;
  }
}

export function buildSceneSummaryFromFraming(
  sceneFraming: PathSceneFraming | null | undefined,
  milestoneCount?: number,
  taskCount?: number,
) {
  if (!sceneFraming) return null;

  const normalizedInput = getSceneFramingNormalizedInput(sceneFraming);
  const firstDeliverable = getSceneFramingFirstDeliverable(sceneFraming);
  const focusSource = getSceneFramingFocusSource(sceneFraming);
  const outOfScope = normalizeStringArray(normalizedInput?.confirmedProposal?.outOfScope);
  const legacyExcludedScope = normalizeStringArray(sceneFraming.excludedScope);
  const surfaceGoal = typeof normalizedInput?.learnerProfile?.surfaceGoal === 'string'
    ? normalizedInput.learnerProfile.surfaceGoal.trim()
    : '';
  const realProblem = typeof normalizedInput?.problemSpace?.realProblem === 'string'
    ? normalizedInput.problemSpace.realProblem.trim()
    : '';

  return {
    // 标题用短的用户目标（surfaceGoal）；问题原文另放 problemBackground 供卡内按需展开，
    // 避免把几百字 realProblem 当卡片标题整段铺出（见 V2LearningPathDetail 设计意图卡）。
    title: surfaceGoal || realProblem || sceneFraming.intent || null,
    problemBackground: realProblem || null,
    firstDeliverable,
    targetState: normalizedInput?.successCriteria?.observableResult || sceneFraming.targetState || null,
    planningFocus: focusSource,
    excludedScope: outOfScope.length > 0 ? outOfScope : legacyExcludedScope,
    timeBudget: normalizedInput?.resources?.timeBudget || normalizedInput?.resources?.timePerWeek || sceneFraming.resourceProfile?.timeBudget || null,
    timeHorizon: normalizedInput?.resources?.timeHorizon || sceneFraming.resourceProfile?.timeHorizon || null,
    milestoneCount: typeof milestoneCount === 'number' ? milestoneCount : undefined,
    taskCount: typeof taskCount === 'number' ? taskCount : undefined,
  };
}

export function slugifyConceptId(value: string, fallbackIndex: number): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .trim();

  return normalized ? `concept-${normalized}` : `concept-${fallbackIndex + 1}`;
}

export function parsePathGenerationStatus(raw: string | null): ParsedPathGenerationStatus | null {
  if (!raw) return null;

  try {
    const parsed = asLooseObject(JSON.parse(raw));
    const generation = asLooseObject(parsed?._generation);

    if (!generation) {
      return null;
    }

    const normalizeStageStatus = (value: unknown): ParsedPathGenerationStatus['core'] => {
      return value === 'pending' || value === 'processing' || value === 'succeeded' || value === 'failed'
        ? value
        : undefined;
    };

    const normalizeCoreStep = (value: unknown): PathCoreStep | undefined => {
      return value === 'framing' || value === 'planning' || value === 'persist' || value === 'completed'
        ? value
        : undefined;
    };

    return {
      core: normalizeStageStatus(generation.core),
      coreStep: normalizeCoreStep(generation.coreStep),
      stageDesign: normalizeStageStatus(generation.stageDesign),
      lastError: typeof generation.lastError === 'string' && generation.lastError.trim()
        ? generation.lastError.trim()
        : null,
      sourceConversationId: typeof generation.sourceConversationId === 'string'
        ? generation.sourceConversationId
        : null,
      triggerSource: typeof generation.triggerSource === 'string'
        ? generation.triggerSource
        : null,
      updatedAt: typeof generation.updatedAt === 'string' ? generation.updatedAt : null,
      stageDesignRetryCount: typeof generation.stageDesignRetryCount === 'number'
        ? generation.stageDesignRetryCount
        : 0,
      stageDesignAppendCount: typeof generation.stageDesignAppendCount === 'number'
        ? generation.stageDesignAppendCount
        : 0,
      lastStageDesignRetryAt: typeof generation.lastStageDesignRetryAt === 'string'
        ? generation.lastStageDesignRetryAt
        : null,
      scene: generation.scene && typeof generation.scene === 'object'
        ? generation.scene as Record<string, unknown>
        : null
    };
  } catch {
    return null;
  }
}

export function parseJsonSafe<T = Record<string, unknown>>(raw: unknown): T | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function isSuspiciousCognitiveDomain(value: string | null | undefined): boolean {
  const text = normalizeConceptText(value);
  if (!text) return false;
  return /(不会|不知道如何|缺少|问题|困难|痛点|恶化|缓解|解决|改善|针对.+功能|围绕.+模块)/.test(text);
}

export function isSuspiciousCoreConceptName(value: string | null | undefined): boolean {
  const text = normalizeConceptText(value);
  if (!text) return false;
  return /^(梳理|提炼|整合|记录|分析|学习|设计|绘制|撰写|汇总|复盘|验证)/.test(text);
}

export function parseTaskLearningObjectives(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return (parsed as unknown[])
        .map((item) => typeof item === 'string' ? item.trim() : '')
        .filter(Boolean);
    }
    if (typeof parsed === 'string' && parsed.trim()) {
      return [parsed.trim()];
    }
  } catch {
    if (raw.trim()) return [raw.trim()];
  }
  return [];
}

export function normalizePathTaskType(value: unknown): NewPathTaskType | 'reading' | 'practice' | 'project' | 'quiz' {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if ((NEW_PATH_TASK_TYPES as readonly string[]).includes(normalized)) {
    return normalized as NewPathTaskType;
  }
  if (normalized === 'reading' || normalized === 'practice' || normalized === 'project' || normalized === 'quiz') {
    return normalized;
  }
  return 'execute';
}

export function buildNormalizedPathInputSnapshot(data: GeneratePathData): PathNormalizedInputSnapshot {
  const conversationHistory = Array.isArray(data.userProfile?.conversationHistory)
    ? data.userProfile.conversationHistory
        .map((rawMessage) => {
          const message = asLooseObject(rawMessage);
          return {
            role: typeof message?.role === 'string' ? message.role : 'user',
            content: typeof message?.content === 'string' ? message.content : '',
          };
        })
        .filter((message) => message.content)
    : [];
  const sceneFramingNormalizedInput = getSceneFramingNormalizedInput(data.userProfile?.pathSceneFraming);
  const orchestratorNormalizedInput = data.userProfile?.normalizedInput && typeof data.userProfile.normalizedInput === 'object'
    ? data.userProfile.normalizedInput as PathSceneFramingNormalizedInput
    : null;

  return {
    source: data.source || (data.sourceConversationId ? 'goal' : 'api'),
    mode: data.mode || 'generate',
    description: data.description,
    subject: data.subject || null,
    deadlineText: data.deadlineText || null,
    sourceConversationId: data.sourceConversationId || null,
    existingPathId: data.existingPathId || null,
    skillLevel: data.userProfile?.skillLevel || data.userProfile?.currentSkillLevel || null,
    timePerDay: data.userProfile?.timePerDay || null,
    confirmedProposal: data.userProfile?.confirmedProposal || null,
    conversationHistory,
    normalizedInput: sceneFramingNormalizedInput || orchestratorNormalizedInput || null,
  };
}

export function buildGoalToPathHandoffSnapshot(data: GeneratePathData): GoalToPathHandoffSnapshot | null {
  if (data.source !== 'goal' && !data.sourceConversationId) {
    return null;
  }

  const handoff = data.userProfile?.goalFinalPayload;
  if (handoff && typeof handoff === 'object') {
    return {
      source: 'goal',
      mode: 'generate',
      sourceConversationId: handoff.sourceConversationId || data.sourceConversationId || null,
      existingPathId: handoff.existingPathId || data.existingPathId || null,
      rawGoal: typeof handoff.rawGoal === 'string' ? handoff.rawGoal : data.description,
      finalUserVisible: typeof handoff.finalUserVisible === 'string' ? handoff.finalUserVisible : null,
      visibleSummary: handoff.visibleSummary || null,
      conversationHistory: Array.isArray(handoff.conversationHistory)
        ? handoff.conversationHistory
        : Array.isArray(data.userProfile?.conversationHistory)
          ? data.userProfile.conversationHistory
          : [],
      prerequisiteCheckResults: Array.isArray(handoff.prerequisiteCheckResults)
        ? handoff.prerequisiteCheckResults
        : (Array.isArray(data.userProfile?.normalizedInput?.prerequisiteCheckResults)
          ? data.userProfile.normalizedInput.prerequisiteCheckResults
          : null),
      goalHandoffFields: handoff.goalHandoffFields && typeof handoff.goalHandoffFields === 'object'
        ? handoff.goalHandoffFields
        : null,
      // 澄清契约随快照持久化（2026-11-24）：重试/重生成需要它继续约束 rationale 与 topology。
      clarification: handoff.clarification
        ?? data.userProfile?.normalizedInput?.clarification
        ?? null,
      structuredData: (handoff.structuredData
        ?? (data.userProfile?.structuredData as Record<string, unknown> | null | undefined)
        ?? null) as Record<string, unknown> | null,
      learnerLoadProfile: (handoff.learnerLoadProfile
        ?? (data.userProfile?.normalizedInput?.learnerLoadProfile as LearnerLoadProfile | null | undefined)
        ?? null) as LearnerLoadProfile | null,
      triageHint: (handoff.triageHint
        ?? (data.userProfile?.normalizedInput?.triage as TriageHint | null | undefined)
        ?? null) as TriageHint | null,
      responseTriage: (handoff.responseTriage ?? null) as ResponseTriage | null,
    };
  }

  return {
    source: 'goal',
    mode: 'generate',
    sourceConversationId: data.sourceConversationId || null,
    existingPathId: data.existingPathId || null,
    rawGoal: data.description,
    finalUserVisible: null,
    visibleSummary: null,
    conversationHistory: Array.isArray(data.userProfile?.conversationHistory) ? data.userProfile.conversationHistory : [],
    prerequisiteCheckResults: Array.isArray(data.userProfile?.normalizedInput?.prerequisiteCheckResults)
      ? data.userProfile.normalizedInput.prerequisiteCheckResults
      : null,
    goalHandoffFields: null,
    structuredData: (data.userProfile?.structuredData as Record<string, unknown> | null | undefined) ?? null,
    learnerLoadProfile: (data.userProfile?.normalizedInput?.learnerLoadProfile as LearnerLoadProfile | null | undefined) ?? null,
    triageHint: (data.userProfile?.normalizedInput?.triage as TriageHint | null | undefined) ?? null,
    responseTriage: null,
  };
}

export function normalizeStageTraceStatus(value: unknown): 'started' | 'succeeded' | 'failed' | null {
  return value === 'started' || value === 'succeeded' || value === 'failed' ? value : null;
}

export function normalizeStageTracePhase(value: unknown): PathGenerationPhase | null {
  if (value === 'core' || value === 'stageDesign') return value;
  if (value === 'enrichment') return 'stageDesign';
  return null;
}

/** 解析 path.aiPromptTemplate 中持久化的 JSON 模板（坏数据/空值返回空对象，绝不抛错） */
export function parsePathPromptTemplate(raw: string | null): ParsedPathPromptTemplate {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed as ParsedPathPromptTemplate : {};
  } catch {
    return {};
  }
}

/** 由 knowledgeType × cognitiveLevel 查展示标签（DISPLAY_LABEL_MAP），无映射返回 null */
export function generateDisplayLabel(knowledgeType?: string | null, cognitiveLevel?: string | null): string | null {
  if (!knowledgeType || !cognitiveLevel) return null;
  const typeMap = DISPLAY_LABEL_MAP[knowledgeType];
  if (typeMap && typeMap[cognitiveLevel]) {
    return typeMap[cognitiveLevel];
  }
  return null;
}
