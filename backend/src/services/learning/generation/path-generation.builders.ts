import prisma from '../../../config/database';
import { logger } from '../../../utils/logger';
import { ownerContextOverride } from './owner-context';
import { withTransaction } from '../../../utils/with-transaction';
import { executeSkill } from '../../../skills';
import { runWithContext } from '../../../gateway/api-gateway/context';
import { buildPathGenerationContext } from './generation-request-context';
import { pathAgentDefinition } from '../../../skills/path-planning';
import type { AgentInput } from '../../../agents/protocol';
import { normalizeAgentOutput } from '../../../agents/output-normalizer';
import { buildFramedNormalizedInput } from '../path-planning-hints';
import { normalizePathDifficulty } from '../path-difficulty';
import { sanitizeUserFacingText, detectBoilerplateClause } from '../user-facing-text';
import {
  auditMilestoneRationales,
  isClarificationEnforceEnabled,
} from '../goal-clarification-contract';
import { buildPathReviewSnapshot, type PathReviewAnalysis } from './path-review-replan';
import { buildPathReviewConfig } from './path-review-config';
import {
  assertGenerationRunFence,
  PATH_GENERATION_LEASE_MS,
  type PathGenerationRollbackSnapshotV1,
} from '../path-generation-status';
import { assertPathMutationSafe, isPathMutationConflictError } from '../path-mutation-safety';
import {
  buildGoalToPathHandoffSnapshot,
  buildNormalizedPathInputSnapshot,
  buildSceneSummaryFromFraming,
  cleanPathTitle,
  getSceneFramingFallbackDomain,
  getSceneFramingNormalizedInput,
  inferMilestoneConceptFromTasks,
  normalizePathTaskType,
  normalizeStringArray,
  parsePathPromptTemplate,
  resolveMilestoneConcept,
  resolvePathSubject,
  slugifyConceptId,
} from '../learning.helpers';
import type {
  GeneratePathData,
  PathAdjustmentEvidence,
  PathAdjustmentPolicy,
  PathCognitiveConcept,
  PathCognitiveDesign,
  PathSceneFraming,
  PathTopology,
  NormalizedPathTask,
  NormalizedPathMilestone,
} from '../learning.types';
import { createDomainEvent } from '../../../events/contracts';
import { enqueueDomainEvent } from '../../../events/outbox.repository';
import { enqueuePathQualityReviewEvent, hashPathReviewSnapshot, PATH_REVIEW_REVIEWER_KIND } from '../../../events/path-quality-review-event';
import { learnerSnapshotRefreshService } from '../../learner/LearnerSnapshotRefreshService';
import { resolvePathTopologyPolicy } from '../path-topology-policy';
import { learnerProjectionService } from '../../learner/LearnerProjectionService';
import { dashboardGuidanceSnapshotService } from '../../learner/DashboardGuidanceSnapshotService';
import { runBackgroundTask } from '../../jobs/background-task-tracker.service';
import { getLearningPath } from '../queries/path-views.queries';
import {
  createAndClaimGenerationRun,
  createGenerationId,
  failGenerationRun,
  getActiveGenerationRun,
  heartbeatGenerationRun,
  recordPathGenerationStageLog,
  restorePathAfterMutationConflict,
  startGenerationHeartbeat,
  updatePathGenerationStatus,
} from './run-lifecycle';
import { enrichLearningPathWithAnderson } from './stage-enrichment';
import { isProgressiveStageDesignEnabled } from './progressive-design';


type RawMilestoneTask = {
  title?: string;
  description?: string;
  type?: unknown;
  estimatedMinutes?: number;
  acceptanceCriteria?: string;
  linkedConcept?: unknown;
};

type RawMilestoneInput = {
  stage?: number;
  stageNumber?: number;
  title?: string;
  name?: string;
  description?: string;
  goal?: string;
  estimatedHours?: number;
  coreConcept?: unknown;
  rationale?: unknown;
  materialRefs?: unknown;
  tasks?: unknown;
  [key: string]: unknown;
};

type SuggestedMilestoneInput = {
  stageNumber?: number;
  title?: string;
  coreConcept?: unknown;
  description?: string;
  goal?: string;
  estimatedHours?: number;
  rationale?: unknown;
  materialRefs?: unknown;
  [key: string]: unknown;
};

export const PATH_TOPOLOGIES: readonly PathTopology[] = ['exploratory', 'builder', 'exam', 'diagnostic', 'subject'];

/** 归一 path-planning 输出的拓扑；非法值返回 null（由调用方回退到定帧 hint / diagnostic）。 */
export function normalizePathTopology(value: unknown): PathTopology | null {
  return typeof value === 'string' && (PATH_TOPOLOGIES as readonly string[]).includes(value.trim())
    ? value.trim() as PathTopology
    : null;
}

/**
 * 教材/多单元路径：删掉 milestone.goal 末尾的**全书级**括注（2026-11-25）。
 *
 * 判定不靠关键词清单，而是**对照本次输入里真实的 schoolAnchor.textbook**：
 * 括注里出现用户给的书名/册次（或去掉版本括注后的主体）才删。这样：
 * - 单元级括注（「（第 2 章 声现象）」）不会误删；
 * - 没有 schoolAnchor 的路径不做任何文本手术（交给 prompt 约束，不猜）。
 */
export function stripSubjectBookAnchor(goal: string, textbook?: string | null): string {
  const text = goal.trim();
  if (!text.endsWith('）')) return goal;
  const markers = bookMarkers(textbook);
  if (markers.length === 0) return goal;
  let depth = 0;
  let start = -1;
  for (let i = text.length - 1; i >= 0; i -= 1) {
    if (text[i] === '）') depth += 1;
    else if (text[i] === '（') {
      depth -= 1;
      if (depth === 0) { start = i; break; }
    }
  }
  if (start < 0) return goal;
  const inner = text.slice(start + 1, -1);
  if (!markers.some((marker) => inner.includes(marker))) return goal;
  const head = text.slice(0, start).replace(/[，,、；;\s]+$/u, '');
  return head || text;
}

/** 从 schoolAnchor.textbook 抽出可用于比对的书名标记（全称 / 书名号内标题 / 去版次主体）。 */
export function bookMarkers(textbook?: string | null): string[] {
  const raw = typeof textbook === 'string' ? textbook.trim() : '';
  if (!raw) return [];
  const markers = new Set<string>([raw]);
  const title = raw.match(/《([^》]+)》/)?.[1]?.trim();
  if (title && title.length >= 2) markers.add(title);
  const base = raw.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim();
  if (base) markers.add(base);
  return [...markers].filter((marker) => marker.length >= 3);
}

/** 学科基准锚归一：只保留非空字符串、各截断到 4 条；全空返回 undefined（不落空壳键）。 */
export function normalizeDomainAnchors(value: unknown): PathCognitiveDesign['domainAnchors'] {
  if (!value || typeof value !== 'object') return undefined;
  const pick = (raw: unknown): string[] => Array.isArray(raw)
    ? raw.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean).slice(0, 4)
    : [];
  const record = value as Record<string, unknown>;
  const anchors = {
    canonicalModels: pick(record.canonicalModels),
    canonicalArtifacts: pick(record.canonicalArtifacts),
    commonMisconceptions: pick(record.commonMisconceptions),
  };
  const hasAny = anchors.canonicalModels.length || anchors.canonicalArtifacts.length || anchors.commonMisconceptions.length;
  return hasAny ? anchors : undefined;
}

export function normalizeCognitiveDesign(
  candidate: PathCognitiveDesign | null | undefined,
  fallbackDomain: string,
  fallbackConceptNames: string[] = []
): PathCognitiveDesign {
  const rawConcepts = Array.isArray(candidate?.coreConcepts) ? candidate!.coreConcepts! : [];
  const seenIds = new Set<string>();
  const normalizedConcepts: PathCognitiveConcept[] = [];

  for (let index = 0; index < rawConcepts.length; index += 1) {
    const concept = rawConcepts[index];
    const name = typeof concept?.name === 'string' ? concept.name.trim() : '';
    if (!name) continue;

    let id = typeof concept?.id === 'string' && concept.id.trim()
      ? concept.id.trim()
      : slugifyConceptId(name, index);
    if (seenIds.has(id)) {
      id = `${id}-${index + 1}`;
    }
    seenIds.add(id);

    normalizedConcepts.push({
      id,
      name,
      role: concept?.role === 'hub' ? 'hub' : 'supporting',
      description: typeof concept?.description === 'string' && concept.description.trim()
        ? concept.description.trim()
        : undefined,
    });
  }

  if (normalizedConcepts.length === 0) {
    fallbackConceptNames.slice(0, 4).forEach((name, index) => {
      normalizedConcepts.push({
        id: `concept-${index + 1}`,
        name,
        role: index === 0 ? 'hub' : 'supporting',
        description: index === 0
          ? `优先围绕「${name}」建立第一层可迁移能力。`
          // 不写「后续阶段」：单阶段路径（2026-12-05 起合法）没有后续阶段，支撑概念照样成立
          : `支撑概念，用来支撑「${name}」相关任务推进。`
      });
    });
  }

  const hubIndex = normalizedConcepts.findIndex((concept) => concept.role === 'hub');
  normalizedConcepts.forEach((concept, index) => {
    concept.role = hubIndex === -1
      ? (index === 0 ? 'hub' : 'supporting')
      : (index === hubIndex ? 'hub' : 'supporting');
  });

  // 路径大问题 / 答案骨架（P1）：可选字段；旧输出缺省时不注入空壳键。
  // 只做 trim + 去空项，不改写内容、不按条数截断（2–5 条是 prompt 约束，不是校验门）。
  const bigQuestion = typeof candidate?.bigQuestion === 'string' ? candidate.bigQuestion.trim() : '';
  const skeleton = Array.isArray(candidate?.skeleton)
    ? candidate.skeleton
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter((item) => item.length > 0)
    : [];

  return {
    cognitiveDomain: typeof candidate?.cognitiveDomain === 'string' && candidate.cognitiveDomain.trim()
      ? candidate.cognitiveDomain.trim()
      : fallbackDomain,
    coreConcepts: normalizedConcepts,
    ...(bigQuestion ? { bigQuestion } : {}),
    ...(skeleton.length > 0 ? { skeleton } : {}),
    ...(candidate?.prerequisiteTree ? { prerequisiteTree: candidate.prerequisiteTree } : {}),
    ...(candidate?.domainAnchors ? { domainAnchors: candidate.domainAnchors } : {}),
    ...(candidate?.topology ? { topology: candidate.topology } : {}),
  };
}


export function normalizeMilestoneTasks(
  tasks: unknown,
  conceptIds: string[]
): NormalizedPathTask[] {
  return (Array.isArray(tasks) ? tasks : []).map((rawTask) => {
    const task = rawTask as RawMilestoneTask;
    const requestedConceptId = typeof task?.linkedConcept === 'string' ? task.linkedConcept.trim() : '';
    // #171-3②：不再用 conceptIds[0] 静默兜底——未命中已声明概念的任务概念直接置空，
    // 由阶段概念（下方 normalizeMilestonesWithConcepts 的 coreConcept）兜底，避免塌缩到 concept-1。
    const linkedConcept = requestedConceptId && conceptIds.includes(requestedConceptId)
      ? requestedConceptId
      : undefined;

    return {
      title: task?.title || '',
      description: task?.description || '',
      type: normalizePathTaskType(task?.type),
      estimatedMinutes: task?.estimatedMinutes || 30,
      acceptanceCriteria: task?.acceptanceCriteria || '',
      linkedConcept,
    };
  });
}


export function normalizeMilestonesWithConcepts(milestonesData: unknown, cognitiveDesign: PathCognitiveDesign): NormalizedPathMilestone[] {
  const conceptIds = Array.isArray(cognitiveDesign.coreConcepts)
    ? cognitiveDesign.coreConcepts.map((concept) => concept.id)
    : [];

  return (Array.isArray(milestonesData) ? milestonesData : []).map((rawMilestone, index: number) => {
    const milestone = rawMilestone as RawMilestoneInput;
    const requestedCoreConcept = typeof milestone?.coreConcept === 'string' ? milestone.coreConcept.trim() : '';
    const inferredCoreConcept = inferMilestoneConceptFromTasks((milestone?.tasks || []) as unknown[]);
    let coreConcept: string | null = null;
    if (requestedCoreConcept && conceptIds.includes(requestedCoreConcept)) {
      coreConcept = requestedCoreConcept;
    } else if (inferredCoreConcept && conceptIds.includes(inferredCoreConcept)) {
      coreConcept = inferredCoreConcept;
    }
    // #171-3②：未命中已声明 id 时不再静默回退 conceptIds[0]（会把所有阶段概念塌缩成同一个 concept-1）。
    // 改为置空并告警，让塌缩「可见」——调用方（validator 已拒绝名字绑定 / 空 coreConcepts，正常不应走到这里）。
    if (coreConcept === null && (requestedCoreConcept || inferredCoreConcept)) {
      logger.warn('[path-generation] 阶段核心概念未命中已声明概念，已置空（不再静默塌缩到 conceptIds[0]）', {
        stageNumber: milestone?.stageNumber ?? index + 1,
        requestedCoreConcept,
        inferredCoreConcept,
        declaredConceptIds: conceptIds,
      });
    }
    const tasks = normalizeMilestoneTasks(milestone?.tasks || [], conceptIds).map((task) => ({
      ...task,
      linkedConcept: task.linkedConcept || coreConcept || undefined,
    }));

    return {
      ...milestone,
      stage: milestone?.stage || index + 1,
      name: milestone?.name || milestone?.title || `里程碑${index + 1}`,
      description: milestone?.description || '',
      goal: milestone?.goal || '',
      estimatedHours: milestone?.estimatedHours || 0,
      coreConcept,
      tasks,
    };
  });
}

export function buildPathCognitiveDesign(data: GeneratePathData, analysis: PathReviewAnalysis & { subject?: string }): PathCognitiveDesign {
  const sceneFraming = (analysis?.sceneFraming as PathSceneFraming | undefined)
    || (data.userProfile?.pathSceneFraming as PathSceneFraming | undefined);
  const generatedCognitiveDesignRaw = analysis?.cognitiveCore || analysis?.cognitiveDesign;
  const generatedCognitiveDesign = generatedCognitiveDesignRaw && typeof generatedCognitiveDesignRaw === 'object'
    ? generatedCognitiveDesignRaw as {
        coreConcepts?: unknown;
        cognitiveDomain?: unknown;
        bigQuestion?: unknown;
        skeleton?: unknown;
        prerequisiteTree?: unknown;
        domainAnchors?: unknown;
        topology?: unknown;
      }
    : null;
  const confirmedStages = Array.isArray(data.userProfile?.confirmedProposal?.key_stages)
    ? data.userProfile.confirmedProposal.key_stages.filter((item): item is string => typeof item === 'string' && !!item.trim())
    : [];
  const milestoneNames = Array.isArray(analysis?.suggestedMilestones)
    ? analysis.suggestedMilestones
        .map((milestone) => milestone?.name || milestone?.title || milestone?.goal)
        .filter((item): item is string => typeof item === 'string' && !!item.trim())
    : [];
  const normalizedSceneInput = getSceneFramingNormalizedInput(sceneFraming);
  const normalizedSceneStages = normalizeStringArray(normalizedSceneInput?.confirmedProposal?.keyStages);
  const focusSource = normalizedSceneStages.length > 0
    ? normalizedSceneStages
    : confirmedStages.length > 0
      ? confirmedStages
      : milestoneNames;

  const generatedCoreConcepts = Array.isArray(generatedCognitiveDesign?.coreConcepts)
    ? (generatedCognitiveDesign.coreConcepts as Array<{
        id?: unknown;
        name?: unknown;
        role?: unknown;
        description?: unknown;
      }>)
        .map((concept, index: number) => {
          const name = typeof concept?.name === 'string' ? concept.name.trim() : '';
          if (!name) return null;
          return {
            id: typeof concept?.id === 'string' && concept.id.trim() ? concept.id.trim() : `concept-${index + 1}`,
            name,
            role: concept?.role === 'hub' ? 'hub' as const : 'supporting' as const,
            description: typeof concept?.description === 'string' && concept.description.trim()
              ? concept.description.trim()
              : undefined,
          };
        })
        .filter(Boolean) as PathCognitiveConcept[]
    : [];

  return normalizeCognitiveDesign(
    {
      cognitiveDomain: typeof generatedCognitiveDesign?.cognitiveDomain === 'string' && generatedCognitiveDesign.cognitiveDomain.trim()
        ? generatedCognitiveDesign.cognitiveDomain.trim()
        : getSceneFramingFallbackDomain(sceneFraming) || analysis?.subject || data.description,
      coreConcepts: generatedCoreConcepts,
      bigQuestion: typeof generatedCognitiveDesign?.bigQuestion === 'string' ? generatedCognitiveDesign.bigQuestion : undefined,
      skeleton: Array.isArray(generatedCognitiveDesign?.skeleton) ? generatedCognitiveDesign.skeleton as string[] : undefined,
      prerequisiteTree: generatedCognitiveDesign?.prerequisiteTree ?? undefined,
      domainAnchors: normalizeDomainAnchors(generatedCognitiveDesign?.domainAnchors),
      topology: normalizePathTopology(generatedCognitiveDesign?.topology) ?? undefined,
    },
    getSceneFramingFallbackDomain(sceneFraming) || analysis?.subject || data.description,
    focusSource,
  );
}


export function buildPathAdjustmentPolicy(): PathAdjustmentPolicy {
  return {
    allowedModes: ['expand', 'compress', 'replan'],
    recommendedMode: null,
    triggerSource: null,
  };
}


export function buildPathAdjustmentEvidence(data: GeneratePathData): PathAdjustmentEvidence | null {
  const learnerProjection = data.userProfile?.replan?.learnerReplanProjection;
  if (!learnerProjection || typeof learnerProjection !== 'object') {
    return null;
  }

  const stableConcepts = normalizeStringArray(learnerProjection?.mastery?.stableConcepts);
  const fragileConcepts = normalizeStringArray(learnerProjection?.mastery?.fragileConcepts);
  const strugglingConcepts = normalizeStringArray(learnerProjection?.mastery?.strugglingConcepts);
  const prerequisiteGaps = Array.isArray(learnerProjection?.risk?.prerequisiteGaps)
    ? learnerProjection.risk.prerequisiteGaps
        .map((item: { label?: unknown }) => typeof item?.label === 'string' ? item.label.trim() : '')
        .filter(Boolean)
    : [];

  const evidence: PathAdjustmentEvidence = {
    stableConcepts,
    fragileConcepts,
    strugglingConcepts,
    prerequisiteGaps,
    pacingSignal: null,
  };

  if (
    stableConcepts.length === 0
    && fragileConcepts.length === 0
    && strugglingConcepts.length === 0
    && prerequisiteGaps.length === 0
  ) {
    return null;
  }

  return evidence;
}

export function buildPathAgentInput(data: GeneratePathData): AgentInput {
  const skillLevel = data.userProfile?.skillLevel || data.userProfile?.currentSkillLevel;
  const currentLevel = (skillLevel === 'beginner' || skillLevel === 'intermediate' || skillLevel === 'advanced')
    ? skillLevel as 'beginner' | 'intermediate' | 'advanced'
    : undefined;

  return {
    type: 'standard',
    goal: data.description,
    currentLevel: currentLevel || 'beginner',
    timePerDay: data.userProfile?.timePerDay,
    structuredData: data.userProfile?.structuredData,
    confirmedProposal: data.userProfile?.confirmedProposal,
    conversationHistory: data.userProfile?.conversationHistory,
    metadata: {
      availableTime: data.userProfile?.timePerDay,
      deadline: data.deadline,
      deadlineText: data.deadlineText,
      totalWeeks: data.userProfile?.totalWeeks,
      userId: data.userId,
      replan: data.userProfile?.replan,
      goalFinalPayload: data.userProfile?.goalFinalPayload || null,
      normalizedInput: data.userProfile?.normalizedInput || null,
      conversationHistory: Array.isArray(data.userProfile?.conversationHistory) ? data.userProfile.conversationHistory : [],
    }
  };
}


/**
 * path-planning 输出 → 持久化 suggestedMilestones 的白名单快照（2026-11-20 Phase 2）。
 *
 * 这一层此前只保留 stage/name/goal/estimatedHours/materialRefs，会静默丢掉
 * `rationale`。而 `MilestoneRationale` 审计读的正是 aiPromptTemplate.suggestedMilestones，
 * 丢在这里 ⇒ 每次生成都被判「缺少 rationale」。新增可追溯字段必须同步加进本白名单。
 */
export function buildSuggestedMilestoneSnapshot(rawMilestone: unknown, idx: number) {
  const m = rawMilestone as SuggestedMilestoneInput;
  return {
    stage: m.stageNumber || idx + 1,
    name: m.title,
    coreConcept: typeof m.coreConcept === 'string' ? m.coreConcept : undefined,
    description: m.description,
    goal: m.goal,
    estimatedHours: m.estimatedHours,
    ...(m.rationale && typeof m.rationale === 'object' ? { rationale: m.rationale } : {}),
    // 资料引用（已在 skill 侧逐字核对）：白名单重建时**必须带上**，否则在此边界被丢掉
    ...(Array.isArray(m.materialRefs) && m.materialRefs.length ? { materialRefs: m.materialRefs } : {}),
    tasks: []
  };
}

/**
 * Phase 3：落库前的 MilestoneRationale 硬闸门。
 *
 * 与 path-planning 的校验重试形成两级：
 * 1) 首次输出缺 rationale → 校验失败，带反馈重试一次（重规划）；
 * 2) 重试后仍缺失 → 这里在**事务/落库之前**抛出，路径被标记 failed，不会以 active 形态
 *    进入学习（旧行为是落库后只附带回执，学习者会拿到一条不可追溯的路径）。
 */
export function assertClarificationRationalesReadyForPersistence(
  milestones: unknown,
  clarification: unknown,
  options?: { requireStopping?: boolean },
): void {
  if (!clarification || !isClarificationEnforceEnabled()) return;
  const audit = auditMilestoneRationales(milestones, clarification, options);
  if (audit.ok) return;
  const error = new Error(
    `CLARIFICATION_REQUIRED: 里程碑 rationale 审计未通过：${audit.reasons.join('；')}`
  );
  (error as Error & { code?: string; audit?: unknown }).code = 'CLARIFICATION_REQUIRED';
  (error as Error & { code?: string; audit?: unknown }).audit = audit;
  throw error;
}

export function readPathClarification(data: GeneratePathData): unknown {
  return (data.userProfile?.normalizedInput as { clarification?: unknown } | undefined)?.clarification
    ?? (data.userProfile?.goalFinalPayload as { clarification?: unknown } | undefined)?.clarification
    ?? null;
}

export function readPathSchoolAnchor(data: GeneratePathData): { textbook?: string | null } | null {
  const anchor = (data.userProfile?.normalizedInput as { schoolAnchor?: unknown } | undefined)?.schoolAnchor
    ?? (data.userProfile?.goalFinalPayload as { schoolAnchor?: unknown } | undefined)?.schoolAnchor;
  if (!anchor || typeof anchor !== 'object') return null;
  return anchor as { textbook?: string | null };
}
