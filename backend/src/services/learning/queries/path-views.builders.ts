import prisma from '../../../config/database';
import telemetryPrisma from '../../../config/telemetry-database';
import { resolvePathTopologyPolicy } from '../path-topology-policy';
import { loadTeachingMessagesForIds } from '../../ai-teaching/teaching-session-message-store';
import { logger } from '../../../utils/logger';
import stateTrackingService from '../learning-state.service';
import {
  buildGenerationRunStatus,
  getSafeGenerationErrorMessage,
  isGenerationRunStale,
  resolveGenerationRetry,
  type PersistedPathGenerationRun,
} from '../path-generation-status';
import { getActiveGenerationRun } from '../generation/run-lifecycle';
import { dayKeyOf } from '../../time/day-boundary';
import {
  buildSceneSummaryFromFraming,
  getSceneFramingNormalizedInput,
  isSuspiciousCognitiveDomain,
  isSuspiciousCoreConceptName,
  normalizeConceptText,
  normalizePathHoursFromTasks,
  normalizeSessionDurationMinutes,
  normalizeStageTracePhase,
  normalizeStageTraceStatus,
  normalizeStringArray,
  parseJsonSafe,
  parsePathAdjustmentEvidence,
  parsePathAdjustmentPolicy,
  parsePathCognitiveDesign,
  parsePathGenerationStatus,
  parsePathMilestoneConceptBindings,
  parsePathPromptTemplate,
  parsePathSummary,
  parseTaskLearningObjectives,
  buildConceptMap,
  resolveMilestoneConcept,
  resolveNormalizedInputSnapshot,
  resolvePersistedNormalizedInput,
  resolveTaskConcept,
} from '../learning.helpers';
import { extractPromptMaterials, PATH_MATERIAL_LIMITS } from '../../materials/material-prompt-projection';
import { readRecord } from '../../materials/material-store';
import { topicOwnerKey } from '../../topic-pack/topic-pack.contract';
import { resolvePathKcStatus } from '../path-kc-status';
import type { PathSceneFraming, PathStageTraceItem } from '../learning.types';

type PathViewTask = {
  id: string;
  title?: string | null;
  status?: string | null;
  knowledgeType?: string | null;
  cognitiveLevel?: string | null;
  displayLabel?: string | null;
  learningObjectives?: string | null;
  linkedConceptId?: string | null;
  linkedConceptName?: string | null;
  coreConcept?: string | null;
  transferable?: boolean | null;
  annotationConfidence?: number | null;
};

type PathViewMilestone = {
  id: string;
  stageNumber?: number | null;
  title?: string | null;
  goal?: string | null;
  coreConceptId?: string | null;
  coreConceptName?: string | null;
  subtasks?: PathViewTask[] | null;
};

type PathViewPath = {
  aiPromptTemplate?: string | null;
  userId?: string;
  milestones?: PathViewMilestone[] | null;
};

type PathViewMilestoneWithMinutes = Omit<PathViewMilestone, 'subtasks'> & {
  coreConceptId: string | null;
  coreConceptName: string | null;
  coreConceptDescription: string | null;
  coreConceptSource: 'linked-concept' | 'fallback-text' | 'missing';
  subtasks: Array<PathViewTask & {
    actualMinutes: number | null;
    hasTeachingWrapup: boolean;
    latestTeachingSessionAt: string | null;
    latestWrapupStatus: string | null;
  }>;
};

type PathViewWithActualMinutes<T extends PathViewPath> = Omit<T, 'milestones'> & {
  milestones: PathViewMilestoneWithMinutes[];
};

/** 路径详情里的资料章节数要和「资料库」同口径：
 *  prompt sections 是切分块（一份 5 章的卷子会变 24 块），不能当章节数。
 *  这里按 materialId 回填资料库原始锚点标题，前端用共享清洗函数去重/滤英文后计数。 */
export function attachMaterialChapterHeadings<T extends { materialId?: string | null }>(
  materials: T[] | null,
  userId: string | null | undefined,
  topicPackId?: string | null
): Array<T & { chapterHeadings?: string[] }> | null {
  if (!materials) return materials;
  const owner = String(userId || '');
  const topicOwner = topicPackId && String(topicPackId).trim() ? topicOwnerKey(String(topicPackId).trim()) : null;
  if (!owner && !topicOwner) return materials;
  return materials.map((material) => {
    const id = typeof material?.materialId === 'string' ? material.materialId : '';
    if (!id) return material;
    const record = (owner ? readRecord(owner, id) : null) || (topicOwner ? readRecord(topicOwner, id) : null);
    if (!record) return material;
    const chapterHeadings = (record.anchors || [])
      .map((anchor) => String(anchor?.heading || '').trim())
      .filter(Boolean);
    return { ...material, chapterHeadings };
  });
}

export function buildPathProcessDetail(path: PathViewPath) {
  const parsedTemplate = parsePathPromptTemplate(path.aiPromptTemplate || null);
  const generationStatus = parsePathGenerationStatus(path.aiPromptTemplate || null);
  const sceneFraming = parsedTemplate?.sceneFraming && typeof parsedTemplate.sceneFraming === 'object'
    ? parsedTemplate.sceneFraming
    : null;
  const sceneFramingRaw = typeof parsedTemplate?.sceneFramingRaw === 'string'
    ? parsedTemplate.sceneFramingRaw
    : null;
  const sceneFramingInput = parsedTemplate?.sceneFramingInput && typeof parsedTemplate.sceneFramingInput === 'object'
    ? parsedTemplate.sceneFramingInput
    : null;
  const pathAgentInput = parsedTemplate?.pathAgentInput && typeof parsedTemplate.pathAgentInput === 'object'
    ? parsedTemplate.pathAgentInput
    : null;
  const pathAgentRaw = typeof parsedTemplate?.pathAgentRaw === 'string'
    ? parsedTemplate.pathAgentRaw
    : null;
  const stageDesigns = parsedTemplate?.stageDesigns && typeof parsedTemplate.stageDesigns === 'object'
    ? parsedTemplate.stageDesigns
    : null;
  const normalizedInput = resolveNormalizedInputSnapshot(parsedTemplate);
  const goalFinalPayload = parsedTemplate?.goalFinalPayload && typeof parsedTemplate.goalFinalPayload === 'object'
    ? parsedTemplate.goalFinalPayload
    : null;
  const sceneFramingNormalizedInput = getSceneFramingNormalizedInput(sceneFraming) || resolvePersistedNormalizedInput(parsedTemplate);
  const cognitiveDesign = parsePathCognitiveDesign(path.aiPromptTemplate || null);
  const milestoneConceptBindings = parsePathMilestoneConceptBindings(path.aiPromptTemplate || null);
  const milestoneConceptBindingMap = new Map<number, { coreConcept: string | null; title?: string | null }>();
  milestoneConceptBindings.forEach((item) => {
    milestoneConceptBindingMap.set(item.stageNumber, {
      coreConcept: item.coreConcept,
      title: item.title,
    });
  });
  const milestoneConcepts = (path.milestones || []).map((milestone, index) => {
    const stageNumber = Number.isFinite(Number(milestone?.stageNumber)) ? Number(milestone.stageNumber) : index + 1;
    const binding = milestoneConceptBindingMap.get(stageNumber);
    const resolvedMilestoneConcept = resolveMilestoneConcept(
      milestone?.coreConceptId || binding?.coreConcept || null,
      cognitiveDesign,
      milestone?.coreConceptName || binding?.coreConcept || null,
    );
    return {
      milestoneId: milestone.id,
      stageNumber,
      title: milestone.title || milestone.goal || binding?.title || null,
      ...resolvedMilestoneConcept,
    };
  });
  // 概念 Map 建一次供全部任务复用（旧口径每任务重建整张 Map）
  const taskConceptMap = buildConceptMap(cognitiveDesign);
  const taskProfiles = (path.milestones || []).flatMap((milestone) =>
    (milestone.subtasks || []).map((task) => ({
      ...resolveTaskConcept(task.linkedConceptId || task.coreConcept, cognitiveDesign, task.linkedConceptName || task.coreConcept, taskConceptMap),
      taskId: task.id,
      milestoneId: milestone.id,
      milestoneTitle: milestone.title || milestone.goal || null,
      title: task.title,
      status: task.status,
      knowledgeType: task.knowledgeType || null,
      cognitiveLevel: task.cognitiveLevel || null,
      displayLabel: task.displayLabel || null,
      learningObjectives: parseTaskLearningObjectives(task.learningObjectives),
      coreConcept: normalizeConceptText(task.linkedConceptName || task.coreConcept),
      transferable: task.transferable ?? false,
      annotationConfidence: task.annotationConfidence ?? null,
    }))
  );
  const cognitiveDiagnostics = {
    suspiciousDomain: isSuspiciousCognitiveDomain(cognitiveDesign?.cognitiveDomain),
    suspiciousConcepts: Array.isArray(cognitiveDesign?.coreConcepts)
      ? cognitiveDesign.coreConcepts
          .filter((concept) => isSuspiciousCoreConceptName(concept?.name))
          .map((concept) => ({ id: concept.id, name: concept.name }))
      : [],
  };

  return {
    source: typeof normalizedInput?.source === 'string'
      ? normalizedInput.source
      : (typeof parsedTemplate?.source === 'string' ? parsedTemplate.source : null),
    mode: typeof normalizedInput?.mode === 'string'
      ? normalizedInput.mode
      : (typeof parsedTemplate?.mode === 'string' ? parsedTemplate.mode : null),
    sourceConversationId: goalFinalPayload?.sourceConversationId || normalizedInput?.sourceConversationId || generationStatus?.sourceConversationId || null,
    goalFinalPayload: {
      provenance: {
        source: goalFinalPayload ? 'persisted-goal-final-payload' : 'missing',
        isBackfilled: false,
        summary: goalFinalPayload
          ? '这份数据是 Goal 阶段最终产出并正式保存的 Path 入口 payload。'
          : '当前路径没有保存 Goal Final Payload。'
      },
      display: {
        description: goalFinalPayload?.rawGoal || null,
        subject: normalizedInput?.subject || null,
        deadlineText: normalizedInput?.deadlineText || null,
        sourceGoal: null,
        skillLevel: normalizedInput?.skillLevel || null,
        timePerDay: normalizedInput?.timePerDay || null,
      },
      rawGoal: goalFinalPayload?.rawGoal || null,
      finalUserVisible: goalFinalPayload?.finalUserVisible || null,
      visibleSummary: goalFinalPayload?.visibleSummary || null,
      conversationHistory: Array.isArray(goalFinalPayload?.conversationHistory)
        ? goalFinalPayload.conversationHistory
        : [],
    },
    normalizedInput: {
      provenance: {
        source: normalizedInput
          ? 'persisted-normalized-input'
          : 'missing',
        isBackfilled: false,
        summary: normalizedInput
          ? '这份数据是 orchestrator 归一化后正式保存的 Path 内部输入。'
          : '当前路径没有保存可用的 normalized input。'
      },
      description: normalizedInput?.description || null,
      subject: normalizedInput?.subject || null,
      deadlineText: normalizedInput?.deadlineText || null,
      sourceConversationId: normalizedInput?.sourceConversationId || null,
      existingPathId: normalizedInput?.existingPathId || null,
      skillLevel: normalizedInput?.skillLevel || null,
      timePerDay: normalizedInput?.timePerDay || null,
      confirmedProposal: normalizedInput?.confirmedProposal || null,
      conversationHistory: Array.isArray(normalizedInput?.conversationHistory)
        ? normalizedInput.conversationHistory
        : [],
      normalizedInput: normalizedInput?.normalizedInput || sceneFramingNormalizedInput || null,
    },
    framing: sceneFraming ? {
      normalizedInput: sceneFramingNormalizedInput || null,
      legacyFrame: {
        version: sceneFraming.version || null,
        intent: sceneFraming.intent || null,
        targetState: sceneFraming.targetState || null,
        firstDeliverable: sceneFraming.firstDeliverable || null,
        cognitiveDomain: sceneFraming.cognitiveDomain || null,
        planningFocus: normalizeStringArray(sceneFraming.planningFocus),
        excludedScope: normalizeStringArray(sceneFraming.excludedScope),
        resourceProfile: {
          timeBudget: sceneFraming.resourceProfile?.timeBudget || null,
          timeHorizon: sceneFraming.resourceProfile?.timeHorizon || null,
          pace: sceneFraming.resourceProfile?.pace || null,
        },
        sourceGoal: sceneFraming.sourceGoal && typeof sceneFraming.sourceGoal === 'object'
          ? sceneFraming.sourceGoal
          : null,
      }
    } : null,
    cognitiveDesign,
    cognitiveDiagnostics,
    adjustmentPolicy: parsePathAdjustmentPolicy(path.aiPromptTemplate || null),
    adjustmentEvidence: parsePathAdjustmentEvidence(path.aiPromptTemplate || null),
    generationTimeline: generationStatus ? {
      core: generationStatus.core || null,
      coreStep: generationStatus.coreStep || null,
      stageDesign: generationStatus.stageDesign || null,
      lastError: generationStatus.lastError || null,
      triggerSource: generationStatus.triggerSource || null,
      updatedAt: generationStatus.updatedAt || null,
      stageDesignRetryCount: generationStatus.stageDesignRetryCount || 0,
      lastStageDesignRetryAt: generationStatus.lastStageDesignRetryAt || null,
    } : null,
    milestoneConcepts,
    taskProfiles,
    stageDesigns,
      raw: {
        goalFinalPayload,
        normalizedInput,
        normalizedInputStructured: sceneFramingNormalizedInput || null,
        sceneFramingInput,
        sceneFramingRaw,
        pathAgentInput,
        pathAgentRaw,
        sceneFraming,
        stageDesigns,
        promptTemplate: parsedTemplate,
        generationStatus,
      },
  };
}

export async function getPathStageTraces(pathId: string, sourceConversationId?: string | null): Promise<PathStageTraceItem[]> {
  const logs = await telemetryPrisma.agent_call_logs.findMany({
    where: {
      agentId: 'path-agent',
      sourceEntry: 'platform',
      OR: [
        { metadata: { contains: pathId } },
        ...(sourceConversationId ? [{ metadata: { contains: sourceConversationId } }] : []),
      ],
    },
    orderBy: { calledAt: 'asc' },
    take: 20,
  });

  return logs
    .map((log) => {
      const metadata = parseJsonSafe(log.metadata);
      const input = parseJsonSafe(log.input);
      const output = parseJsonSafe(log.output);
      const phase = normalizeStageTracePhase(metadata?.phase || input?.phase);
      const status = normalizeStageTraceStatus(metadata?.status || input?.status);
      const tracePathId = metadata?.pathId || input?.pathId || null;
      const traceSourceConversationId = metadata?.sourceConversationId || input?.sourceConversationId || null;

      if (tracePathId !== pathId && (!sourceConversationId || traceSourceConversationId !== sourceConversationId)) {
        return null;
      }

      return {
        id: log.id,
        phase,
        status,
        success: !!log.success,
        pathId: tracePathId,
        sourceConversationId: traceSourceConversationId,
        triggerSource: metadata?.triggerSource || input?.triggerSource || null,
        durationMs: log.durationMs || 0,
        error: log.error || null,
        errorCode: log.errorCode || null,
        input,
        output,
        calledAt: log.calledAt.toISOString(),
      } as PathStageTraceItem;
    })
    .filter(Boolean) as PathStageTraceItem[];
}

export interface PathLearningProgress {
  /** 已完成任务数（按 subtasks.status='completed'） */
  completedTasks: number;
  /** 已进入学习（completed + in_progress）的任务数 */
  startedTasks: number;
  inProgressTasks: number;
  totalTasks: number;
  /** 全部任务都已完成的阶段数（空阶段不计完成） */
  completedStages: number;
  /** 路径阶段总数（含尚未设计出的空阶段） */
  totalStages: number;
  /** 已完成任务 / 总任务，0-100 整数 */
  percent: number;
}

/**
 * 权威的学习进度（与生成/设计进度完全分离）。
 *
 * - 学习进度只数真实落库的 subtasks：空阶段（渐进式尚未设计的后续阶段）不计入分母；
 * - 设计进度（run 的 completedItems/totalItems、designedStages）另由 lifecycle 的
 *   `completedStages/totalStages` 与 `design` 块表达，前端不得再用设计进度冒充学习进度。
 */
export function buildPathLearningProgress(
  milestones: Array<{ subtasks?: Array<{ status?: string | null }> | null }> | null | undefined
): PathLearningProgress {
  const list = Array.isArray(milestones) ? milestones : [];
  let completedTasks = 0;
  let inProgressTasks = 0;
  let totalTasks = 0;
  let completedStages = 0;
  let stageProgress = 0;
  for (const milestone of list) {
    const tasks = Array.isArray(milestone?.subtasks) ? milestone.subtasks : [];
    totalTasks += tasks.length;
    let stageDoneCount = 0;
    for (const task of tasks) {
      if (task?.status === 'completed') {
        completedTasks += 1;
        stageDoneCount += 1;
      } else if (task?.status === 'in_progress') {
        inProgressTasks += 1;
      }
    }
    if (tasks.length > 0) {
      stageProgress += stageDoneCount / tasks.length;
      if (stageDoneCount === tasks.length) completedStages += 1;
    }
  }
  return {
    completedTasks,
    startedTasks: completedTasks + inProgressTasks,
    inProgressTasks,
    totalTasks,
    completedStages,
    totalStages: list.length,
    percent: list.length > 0 ? Math.round((stageProgress / list.length) * 100) : 0,
  };
}

/** 学习准入状态：融合 path 状态、legacy 生成状态与 run 状态，产出可否开课与阻塞原因 */
export function getPathLearningAccessState(
  pathStatus: string | null | undefined,
  aiPromptTemplate: string | null,
  activeRun?: PersistedPathGenerationRun | null,
  aiGenerated = false,
  taskCount = 0
) {
  const legacyGenerationStatus = parsePathGenerationStatus(aiPromptTemplate);
  const persistedRunStatus = buildGenerationRunStatus(activeRun);
  const generationStatus = legacyGenerationStatus || persistedRunStatus
    ? {
        ...(legacyGenerationStatus || {}),
        ...(persistedRunStatus || {})
      }
    : null;
  const enrichmentStatus = generationStatus?.stageDesign;
  // 渐进式（批次 D）：_generation.progressive 标记的路径按「已设计部分可学」判定——
  // 后续 stage 的追加设计（processing）不 block 已就绪 stage；首 stage 仍在设计时照常阻塞。
  const progressive = (() => {
    try {
      const template = aiPromptTemplate ? JSON.parse(aiPromptTemplate) : null;
      const generation = template?._generation;
      return generation?.progressive === true;
    } catch {
      return false;
    }
  })();
  const hasDesignedStage = progressive && (() => {
    try {
      const template = aiPromptTemplate ? JSON.parse(aiPromptTemplate) : null;
      const designs = template?.stageDesigns;
      return !!designs && typeof designs === 'object' && Object.keys(designs).length > 0;
    } catch {
      return false;
    }
  })();

  // #238：status 列可能陈旧（被抢占的 core 必撞 fence 不再复位）；活动 run 已成功且有任务即视为完成。
  // 渐进式路径的 core run 成功后不再有「全量 stageDesign run」，首次阶段设计完成后
  // status 也可能仍停在 generating——只要有真实任务，就应按「已可学」处理。
  const effectivePathStatus = pathStatus === 'generating' && activeRun?.status === 'succeeded'
    && taskCount > 0
    && (activeRun.phase === 'stageDesign' || (progressive && activeRun.phase === 'core'))
    ? 'active'
    : pathStatus;

  if (effectivePathStatus !== 'active') {
    // 已下线是管理员的治理动作，必须在这里短路：此前 archived 会掉进下面的
    // 「generationStatus 齐全 + enrichment succeeded」分支，反而返回可学。
    if (effectivePathStatus === 'archived') {
      return {
        generationStatus,
        canStartLearning: false,
        learningBlockedReason: '该学习路径已下线，暂不可继续学习。'
      };
    }

    if (effectivePathStatus === 'generating') {
      return {
        generationStatus,
        canStartLearning: false,
        learningBlockedReason: '学习路径仍在生成中（通常需要 5-20 分钟），可以先忙别的，稍后回来查看。'
      };
    }

    if (effectivePathStatus === 'failed') {
      return {
        generationStatus,
        canStartLearning: false,
        learningBlockedReason: '学习路径生成失败，请先重新生成路径。'
      };
    }
  }

  if (!generationStatus || !enrichmentStatus) {
    // 渐进式：已有真实任务即代表首批阶段已就绪，后续设计状态缺失不阻塞已就绪部分。
    const progressiveHasTasks = progressive && taskCount > 0;
    const missingGeneratedState = effectivePathStatus === 'active' && aiGenerated && taskCount === 0;
    const canStart = effectivePathStatus === 'active' && (!missingGeneratedState || progressiveHasTasks);
    return {
      generationStatus,
      canStartLearning: canStart,
      learningBlockedReason: canStart
        ? null
        : missingGeneratedState
          ? '学习路径生成状态缺失，暂不能开始学习，请重试生成。'
        : '学习路径当前不可开始，请稍后再试。'
    };
  }

  if (enrichmentStatus === 'succeeded') {
    return {
      generationStatus,
      canStartLearning: true,
      learningBlockedReason: null
    };
  }

  // 渐进式：已有任一阶段设计完成 → 已就绪部分可学（后续 stage 的追加设计不阻塞全局）。
  // 用真实 taskCount 作为权威信号（stageDesigns 可能因旧模板缺失而不准）。
  if (progressive && (taskCount > 0 || hasDesignedStage)
    && (enrichmentStatus === 'processing' || enrichmentStatus === 'pending')) {
    return {
      generationStatus,
      canStartLearning: true,
      learningBlockedReason: null
    };
  }

  if (enrichmentStatus === 'failed') {
    // 渐进式且已有可学阶段：后续阶段设计失败不应把整条路径判死——
    // 学习进度与设计进度分离，失败只在生成条/通知里提示可重试。
    if (progressive && (taskCount > 0 || hasDesignedStage)) {
      return {
        generationStatus,
        canStartLearning: true,
        learningBlockedReason: null
      };
    }
    return {
      generationStatus,
      canStartLearning: false,
      learningBlockedReason: '阶段任务生成遇到问题，系统会继续尝试，请稍后再开始学习。'
    };
  }

  return {
    generationStatus,
    canStartLearning: false,
    learningBlockedReason: '阶段任务还在生成中（通常还需几分钟），可以先忙别的，稍后回来查看。'
  };
}

export function getPathSceneSummary(raw: string | null, fallbackMilestones?: Array<{ subtasks?: unknown }>): Record<string, unknown> | null {
  const generationScene = parsePathGenerationStatus(raw)?.scene;
  if (generationScene && typeof generationScene === 'object') {
    return generationScene;
  }

  const parsed = parsePathPromptTemplate(raw);
  const sceneFraming = parsed?.sceneFraming && typeof parsed.sceneFraming === 'object'
    ? parsed.sceneFraming as PathSceneFraming
    : null;
  const milestoneCount = Array.isArray(fallbackMilestones) ? fallbackMilestones.length : undefined;
  const taskCount = Array.isArray(fallbackMilestones)
    ? fallbackMilestones.reduce((sum: number, milestone) => {
        const subtasks = Array.isArray(milestone?.subtasks) ? milestone.subtasks : [];
        return sum + subtasks.length;
      }, 0)
    : undefined;

  return buildSceneSummaryFromFraming(sceneFraming, milestoneCount, taskCount);
}

/** 把完成课堂的真实分钟（终态取 duration，进行中按活跃估算）挂到任务视图上 */
export async function attachActualMinutesToPath<T extends PathViewPath>(path: T): Promise<PathViewWithActualMinutes<T>> {
  const milestones = path?.milestones || [];
  const cognitiveDesign = parsePathCognitiveDesign(path?.aiPromptTemplate || null);
  const milestoneConceptBindings = parsePathMilestoneConceptBindings(path?.aiPromptTemplate || null);
  const milestoneConceptBindingMap = new Map<number, { coreConcept: string | null; title?: string | null }>();
  milestoneConceptBindings.forEach((item) => {
    milestoneConceptBindingMap.set(item.stageNumber, {
      coreConcept: item.coreConcept,
      title: item.title,
    });
  });
  const allSubtasks = milestones.flatMap((milestone) => milestone.subtasks || []);
  const taskIds = allSubtasks.map((task) => task.id).filter(Boolean);

  if (taskIds.length === 0) {
    return path as unknown as PathViewWithActualMinutes<T>;
  }

  const sessions = await prisma.teaching_sessions.findMany({
    where: {
      userId: path.userId,
      taskId: { in: taskIds },
      status: 'completed',
      wrapup: { not: null },
    },
    select: {
      taskId: true,
      duration: true,
      startTime: true,
      endTime: true,
      wrapup: true,
    },
  });

  const actualMinutesMap = new Map<string, number>();
  const latestSessionAtMap = new Map<string, string>();
  const latestWrapupStatusMap = new Map<string, string | null>();
  sessions.forEach((session) => {
    if (!session.taskId) return;

    const minutes = normalizeSessionDurationMinutes(session);
    if (minutes <= 0) return;

    actualMinutesMap.set(session.taskId, (actualMinutesMap.get(session.taskId) || 0) + minutes);

    const sessionAt = (session.endTime || session.startTime)?.toISOString?.() || null;
    const previousAt = latestSessionAtMap.get(session.taskId);
    if (sessionAt && (!previousAt || new Date(sessionAt).getTime() > new Date(previousAt).getTime())) {
      latestSessionAtMap.set(session.taskId, sessionAt);
      try {
        const wrapup = session.wrapup ? JSON.parse(session.wrapup) : null;
        latestWrapupStatusMap.set(session.taskId, wrapup?.status || null);
      } catch {
        latestWrapupStatusMap.set(session.taskId, null);
      }
    }
  });

  return {
    ...path,
    milestones: milestones.map((milestone, index) => {
      const stageNumber = Number.isFinite(Number(milestone?.stageNumber)) ? Number(milestone.stageNumber) : index + 1;
      const milestoneConcept = resolveMilestoneConcept(
        milestone?.coreConceptId || milestoneConceptBindingMap.get(stageNumber)?.coreConcept || null,
        cognitiveDesign,
        milestone?.coreConceptName || milestoneConceptBindingMap.get(stageNumber)?.coreConcept || null,
      );

      return {
        ...milestone,
        coreConceptId: milestoneConcept.coreConceptId,
        coreConceptName: milestoneConcept.coreConceptName,
        coreConceptDescription: milestoneConcept.coreConceptDescription,
        coreConceptSource: milestoneConcept.conceptSource,
        subtasks: (milestone.subtasks || []).map((task) => ({
          ...task,
          actualMinutes: actualMinutesMap.get(task.id) ?? null,
          hasTeachingWrapup: latestSessionAtMap.has(task.id),
          latestTeachingSessionAt: latestSessionAtMap.get(task.id) ?? null,
          latestWrapupStatus: latestWrapupStatusMap.get(task.id) ?? null,
        })),
      };
    }),
  } as PathViewWithActualMinutes<T>;
}

