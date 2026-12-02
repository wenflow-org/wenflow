/* eslint-disable @typescript-eslint/no-explicit-any */
import prisma from '../../../config/database';
import { withTransaction } from '../../../utils/with-transaction';
import { logger } from '../../../utils/logger';
import { executeSkill } from '../../../skills';
import { stageDesignerDefinition } from '../../../skills/path-task-design';
import { getRequestContext, runWithContext } from '../../../gateway/api-gateway/context';
import { assertGenerationRunFence, assertStageTasksPresent } from '../path-generation-status';
import { clampStageTasksToHints } from '../path-planning-hints';
import { extractPromptMaterials, STAGE_MATERIAL_LIMITS } from '../../materials/material-prompt-projection';
import { summarizeSectionRefPositions } from '../../materials/material-refs';
import {
  assertPathMutationSafe,
  buildPathReplanSnapshot,
  claimPathReplanSnapshot,
  createPathVersioningUnsupportedError,
  isPathMutationConflictError,
  PathMutationConflictError,
  type PathReplanSnapshot,
} from '../path-mutation-safety';
import {
  generateDisplayLabel,
  getSceneFramingNormalizedInput,
  normalizePathTaskType,
  parsePathCognitiveDesign,
  parsePathPromptTemplate,
  resolvePersistedNormalizedInput,
} from '../learning.helpers';
import {
  appendReplanSnapshot,
  buildReplanContentSnapshot,
  buildRollbackPlan,
  latestReplanSnapshot,
  readReplanSnapshots,
} from './path-replan-snapshot';
import type { PathReplanRequest } from '../learning.types';
import { createDomainEvent } from '../../../events/contracts';
import { enqueueDomainEvent } from '../../../events/outbox.repository';
import { learnerSnapshotRefreshService } from '../../learner/LearnerSnapshotRefreshService';
import { dashboardGuidanceSnapshotService } from '../../learner/DashboardGuidanceSnapshotService';
import { learnerProjectionService } from '../../learner/LearnerProjectionService';
import {
  buildReplanKcAnnotationPatch,
  materializeReplanConceptGraph,
  prepareReplanKcSync,
  recordReplanTaskSidecars,
  resetReplanSyncCollectors,
  resolveReplanCanonicalConceptId,
} from './path-replan.kc-sync';
import { runBackgroundTask } from '../../background-task-tracker.service';
import {
  createAndClaimGenerationRun,
  failGenerationRun,
  heartbeatGenerationRun,
  restorePathAfterMutationConflict,
  restorePathStatusAfterRunSettled,
  startGenerationHeartbeat,
  updatePathGenerationStatus,
} from '../generation/run-lifecycle';


/**
 * #250：「当前路径没有可重设计的阶段」是可预期的业务前置条件，不是服务器故障。
 *
 * previewOnly 分支早已把同一条件建模为 200 `no-signal`；非预览分支此前抛裸 Error，
 * 落进 http-app 的 500 INTERNAL_ERROR。这里给它具名 + status=409 + PATH_ 前缀的 code，
 * 与同模块 `createPathVersioningUnsupportedError`（PathMutationConflictError, 409）同形状，
 * 路由的 `isPathMutationConflictError` 会认出并原样回 409+code（/replan 与 /regenerate 都已接）。
 */
export class PathReplanNoTargetStageError extends Error {
  readonly status = 409;
  readonly code = 'PATH_REPLAN_NO_TARGET_STAGE';

  constructor() {
    super('当前路径没有可重设计的阶段');
    this.name = 'PathReplanNoTargetStageError';
  }
}

/* ---------------- 重排规模锚（2026-10-15 双向化） ----------------
   背景（审计 §七）：重排此前**不向 path-task-design 传任务数锚**，designer 于是掉到「全缺默认 3-6 个」，
   而源阶段常只有 2 个 → 只能膨胀；且阶段学时段落是「改完任务后反向汇总」，没有任何"先定规模"的入口。
   这里按「目标阶段学时 × 系数」反推任务数，注入 `planningHints.targetSubtasksForStage`
   （path-task-design 规则 8 视作**恰好该数**）→ 系数 <1 即压缩、>1 即补强、=1 即等量重排。
   提示词侧规则 77 的「不能减课缩分钟」按 `repairHints.replanRatio < 1` 分叉（见 path-task-design.yaml）。

   键必须同时覆盖**两套词汇**：上游建议动作（`replanSignal.recommendation` =
   keep/reinforce/slow_down/resequence/accelerate，见 LearnerSnapshotService）与请求 `mode`
   （new_version/overwrite/compress）。`accelerate` 就是学习者侧文案里的「压缩下一阶段」
   （replanSignal.ts getReplanRecommendationText），故与 compress 同系数。 */
export const REPLAN_TASK_RATIO: Record<string, number> = {
  // 建议动作（evidence.advisoryAction）
  accelerate: 0.5,
  compress: 0.5,
  reinforce: 1.35,
  slow_down: 1.35,
  resequence: 1,
  keep: 1,
};
export const REPLAN_TASK_RATIO_DEFAULT = 1;
export const REPLAN_TASK_COUNT_MIN = 1;
export const REPLAN_TASK_COUNT_CAP = 8;
export const REPLAN_ANCHOR_MINUTES_FALLBACK = 60;

/**
 * path-task-design 产出的任务草稿。模型给的是自由 JSON，字段全可选；下方落库处逐字段兜底，
 * 故这里只声明「会被读到」的字段，不做校验（校验在 assertStageTasksPresent / hints 裁剪）。
 * 显式声明用于给 `clampStageTasksToHints` 钉住 T：该泛型从参数推不出元素类型时会退回
 * 约束 `{estimatedMinutes?: number}`，导致下游 taskData.title 等全部报 TS2339。
 */
export type ReplanTaskDraft = {
  title?: string;
  description?: string;
  type?: string;
  estimatedMinutes?: number;
  acceptanceHint?: string;
  knowledgeType?: string | null;
  cognitiveLevel?: string | null;
  icapLevel?: string | null;
  transferable?: boolean | null;
  linkedConcept?: string | null;
  /** 任务级可调整性（path-task-design 2026-10-17 输出）：压缩时保护 core、优先删减 flexible */
  adjustability?: string | null;
};

/** 系数来源：学员确认动作（`evidence.advisoryAction`）优先，其次显式 `mode`（compress）。 */
export function resolveReplanTaskRatio(mode?: string | null, advisoryAction?: string | null): number {
  const key = String(advisoryAction || '').trim() || String(mode || '').trim();
  const ratio = REPLAN_TASK_RATIO[key];
  return Number.isFinite(ratio) && ratio > 0 ? ratio : REPLAN_TASK_RATIO_DEFAULT;
}

/**
 * 兼容老客户端：只传 `evidence.advisory`（完整建议对象）而不传 `advisoryAction` 时，
 * 从 `recommendation` 派生动作。否则 accelerate 建议会被当等量重排（审计 P2 33:0）。
 */
export function resolveAdvisoryAction(evidence?: Record<string, any> | null): string | undefined {
  const explicit = typeof evidence?.advisoryAction === 'string' ? evidence.advisoryAction.trim() : '';
  if (explicit) return explicit;
  const recommendation = typeof evidence?.advisory?.recommendation === 'string'
    ? evidence.advisory.recommendation.trim()
    : '';
  return recommendation || undefined;
}

/** 建立/拆解/诊断类任务在压缩时优先让位；交付/应用/收口类是骨干。 */
export const FLEXIBLE_TASK_TYPES = new Set(['acquire', 'deconstruct', 'diagnose']);

/**
 * 任务可调整性判据（与 path-task-design 的 normalizeAdjustability 同口径，动态规划 2026-10-17）：
 * sidecar `aiPromptTemplate.taskAdjustability.byTask` 优先；旧路径没有 sidecar 时按任务类型兜底，
 * 使存量路径也能获得「保护骨干、优先删减建立类」的压缩语义。
 */
export function resolveTaskAdjustability(
  task: { id?: string | null; taskType?: string | null },
  byTask?: Record<string, unknown> | null
): 'core' | 'flexible' {
  const tagged = byTask?.[String(task?.id || '')];
  if (tagged === 'core' || tagged === 'flexible') return tagged;
  return FLEXIBLE_TASK_TYPES.has(String(task?.taskType || '')) ? 'flexible' : 'core';
}

/**
 * 由「目标阶段学时 × 系数」反推本次要生成的任务数。
 * `completedMinutes` 是被保留的已完成任务耗时，不占新任务预算（它们原样留在阶段里）。
 * 无学时锚（estimatedHours 缺失/非正）→ 返回 0 = **不注入**（保持旧行为，避免误伤无锚路径）。
 */
export function buildReplanTaskCount(input: {
  estimatedHours: number | null | undefined;
  completedMinutes: number;
  ratio: number;
  anchorMinutes?: number | null;
  cap?: number | null;
}): number {
  const hours = Number(input.estimatedHours);
  if (!Number.isFinite(hours) || hours <= 0) return 0;
  const anchor = Number(input.anchorMinutes) > 0 ? Number(input.anchorMinutes) : REPLAN_ANCHOR_MINUTES_FALLBACK;
  const cap = Number(input.cap) > 0 ? Math.max(REPLAN_TASK_COUNT_MIN, Number(input.cap)) : REPLAN_TASK_COUNT_CAP;
  const targetMinutes = Math.max(0, Math.round(hours * 60 * input.ratio) - Math.max(0, input.completedMinutes));
  const count = Math.round(targetMinutes / anchor);
  return Math.min(cap, Math.max(REPLAN_TASK_COUNT_MIN, count));
}

export function resolveStageReplanTarget(path: any, requestedStageNumber?: number | null) {
  if (requestedStageNumber) {
    const requested = path.milestones.find((milestone: any) => milestone.stageNumber === requestedStageNumber) || null;
    return requested?.status === 'completed' ? null : requested;
  }

  const activeMilestone = path.milestones.find((milestone: any) => {
    if (milestone.status === 'completed') return false;
    const tasks = milestone.subtasks || [];
    return tasks.length === 0 || tasks.some((task: any) => task.status !== 'completed');
  });

  return activeMilestone || null;
}

export async function redesignMilestoneTasks(
  path: any,
  milestone: any,
  data: PathReplanRequest,
  learnerReplanProjection: any,
  runId: string,
  snapshot: PathReplanSnapshot,
  options: {
    skipFinalizeRun?: boolean;
    eventRunTotal?: number;
    /** 多阶段重排：由首个阶段一次性写入覆盖全范围的**内容快照**（回退用），其余阶段 skip */
    contentSnapshotMilestones?: any[] | null;
    skipContentSnapshot?: boolean;
  } = {}
) {
  const { skipFinalizeRun = false, eventRunTotal = 1, contentSnapshotMilestones = null, skipContentSnapshot = false } = options;
  const parsedTemplate = parsePathPromptTemplate(path.aiPromptTemplate || null);
  // 重排内容快照（回退用，2026-09-29）：在**事务内**基于「当前库内模板」追加重排前内容。
  // 不在此处预计算：多阶段重排循环共享同一 path 对象，用旧模板整包覆盖会抹掉前一阶段刚写的
  // 快照与 stageDesigns（既有隐患）。事务内重读是唯一安全点。
  const contentSnapshot = !skipContentSnapshot && contentSnapshotMilestones && contentSnapshotMilestones.length
    ? buildReplanContentSnapshot({
        pathId: path.id,
        milestones: contentSnapshotMilestones,
        reason: data.reason || null,
        triggerSource: data.triggerSource || null,
        mode: data.mode || 'overwrite',
        fromStageNumber: (data as any).fromStageNumber ?? null,
        pathEstimatedHours: path.estimatedHours ?? null,
      })
    : null;
  const pathCognitiveDesign = parsePathCognitiveDesign(path.aiPromptTemplate || null);
  const normalizedInput = getSceneFramingNormalizedInput(parsedTemplate?.sceneFraming)
    || resolvePersistedNormalizedInput(parsedTemplate)
    || null;
  const sceneFraming = parsedTemplate?.sceneFraming && typeof parsedTemplate.sceneFraming === 'object'
    ? parsedTemplate.sceneFraming
    : null;
  const completedTasks = (milestone.subtasks || []).filter((task: any) => task.status === 'completed');
  // 保留的已完成任务耗时（不算进新任务预算；下方 stageNewHours 汇总时也用同一个值）
  const completedMinutes = completedTasks.reduce((sum: number, t: any) => sum + (Number(t?.estimatedMinutes) || 0), 0);
  // 重排规模锚：系数 → 任务数（见文件头说明）。无学时锚时不注入，保持旧行为。
  const replanRatio = resolveReplanTaskRatio(data.mode, resolveAdvisoryAction(data.evidence));
  const sourceHints = (normalizedInput as any)?.planningHints || null;
  const targetTaskCount = buildReplanTaskCount({
    estimatedHours: milestone.estimatedHours,
    completedMinutes,
    ratio: replanRatio,
    anchorMinutes: Number(sourceHints?.targetMinutesPerTask) || Number(sourceHints?.subtaskMinutesRange?.[1]) || null,
    cap: Number(sourceHints?.subtasksPerStageRange?.[1]) || null,
  });
  // 目标数同时作为**硬区间上界**：模型不听话时由 clampStageTasksToHints 兜底裁到该数（生成链同款）
  const replanHints = targetTaskCount > 0
    ? {
        ...(sourceHints || {}),
        targetSubtasksForStage: targetTaskCount,
        subtasksPerStageRange: [REPLAN_TASK_COUNT_MIN, targetTaskCount] as [number, number],
      }
    : null;
  const sortedMilestones = [...(path.milestones || [])].sort((a: any, b: any) => a.stageNumber - b.stageNumber);
  const milestoneIndex = sortedMilestones.findIndex((m: any) => m.id === milestone.id);
  const previousMilestone = milestoneIndex > 0 ? sortedMilestones[milestoneIndex - 1] : null;

  // 动态规划（2026-10-17）：把「本阶段现有骨干任务」作为重排输入。
  // 已完成任务由重排原样保留（preserveCompletedTasks），这里只保护**未完成的 core 任务**——
  // 压缩时它们承载的能力必须在新任务里合并保留，而不是被 flexible 任务挤掉。
  const adjustabilityByTaskRaw = (parsedTemplate as any)?.taskAdjustability?.byTask;
  const adjustabilityByTask = adjustabilityByTaskRaw && typeof adjustabilityByTaskRaw === 'object'
    ? (adjustabilityByTaskRaw as Record<string, unknown>)
    : null;
  const preserveCoreTasks = (milestone.subtasks || [])
    .filter((task: any) => task.status !== 'completed')
    .filter((task: any) => resolveTaskAdjustability(task, adjustabilityByTask) === 'core')
    .slice(0, 6)
    .map((task: any) => ({ id: task.id, title: task.title, taskType: task.taskType || null }));
  // 资料投影（2026-10-17）：重排此前完全不传 materials —— path-task-design 的
  // 「任务必须长在资料上」规则拿不到输入，重排出来的任务全部丢失 materialRefs。
  // 与生成链同口径：按阶段位次切章节窗口，末阶段才能引用到资料后部。
  const stageMaterials = extractPromptMaterials(normalizedInput, STAGE_MATERIAL_LIMITS, {
    stageNumber: milestone.stageNumber,
    stageCount: (path.milestones || []).length || 1,
  });

  const stageDesignerInput = {
    milestone: {
      stageNumber: milestone.stageNumber,
      title: milestone.title,
      coreConcept: milestone.coreConceptId || null,
      description: milestone.description || null,
      goal: milestone.goal || null,
      // 2026-11-24 时间降维：任务设计输入不再暴露学时；重排规模仍由 replanHints 决定。
    },
    ...(previousMilestone ? {
      previousMilestone: {
        stageNumber: previousMilestone.stageNumber,
        title: previousMilestone.title,
        coreConcept: previousMilestone.coreConceptId || null,
      },
    } : {}),
    cognitiveCore: pathCognitiveDesign,
    ...(stageMaterials ? { materials: stageMaterials } : {}),
    // 规模锚（与生成链同构：planningHints 嵌在 normalizedInput 下，path-task-design 规则 8/77 读它）
    normalizedInput: replanHints
      ? { ...((normalizedInput as any) || {}), planningHints: replanHints }
      : normalizedInput,
    repairHints: {
      reason: data.reason || null,
      triggerSource: data.triggerSource || null,
      evidence: data.evidence || null,
      replanRatio,
      replanTargetTaskCount: targetTaskCount || null,
      learnerReplanProjection,
      preserveCompletedTasks: completedTasks.map((task: any) => ({ id: task.id, title: task.title })),
      preserveCoreTasks: preserveCoreTasks.length ? preserveCoreTasks : null,
    },
  };
  // 【A/B 归因修复 2026-10-01】重排链路同样补 userId 上下文（变体分流 + 调用日志归因）
  const stageResult = await runWithContext({ ...getRequestContext(), userId: path.userId }, () =>
    executeSkill(stageDesignerDefinition, stageDesignerInput)
  );

  const newTasks = clampStageTasksToHints<ReplanTaskDraft>(
    Array.isArray(stageResult?.subtasks) ? (stageResult.subtasks as ReplanTaskDraft[]) : [],
    replanHints,
  );
  assertStageTasksPresent(milestone.stageNumber, newTasks);

  // 重排后的资料覆盖守卫（2026-10-17）：有资料却零引用只告警，不自动补引用。
  // 与生成链同口径，保证「一旦微调就断链」的缺口在重排时也能被看见。
  const replanMaterialSummary = stageMaterials
    ? summarizeSectionRefPositions(
        (newTasks as any[]).flatMap((task: any) => (Array.isArray(task?.materialRefs) ? task.materialRefs : [])),
      )
    : null;
  if (stageMaterials && replanMaterialSummary && replanMaterialSummary.count === 0) {
    logger.warn('[stage-material-window] 重排后本阶段有资料但零引用', {
      pathId: path.id,
      stageNumber: milestone.stageNumber,
      stageCount: (path.milestones || []).length,
      taskCount: newTasks.length,
    });
  }

  // 新任务的可调整性（动态规划）：随模板 sidecar 落库，供后续重排继续保护骨干。
  // 事务可能整体重试 → 在事务内重置，避免重复累加。
  const newAdjustabilityByTask: Record<string, 'core' | 'flexible'> = {};

  // #168 / #192：canonical 身份预解析、KC 重映射与沙盘对账都是事务外的 best-effort 准备，
  // 具体共径口径见 path-replan.kc-sync 模块头注。
  const kcSync = await prepareReplanKcSync({
    userId: data.userId, pathId: path.id, stageNumber: milestone.stageNumber, newTasks, pathCognitiveDesign,
    parsedTemplate, sortedMilestones, normalizedInput, stageDesignerInput, skipSandboxAudit: skipContentSnapshot,
  });

  await withTransaction(async (tx) => {
    for (const key of Object.keys(newAdjustabilityByTask)) delete newAdjustabilityByTask[key];
    resetReplanSyncCollectors(kcSync);
    await assertGenerationRunFence(tx, path.id, runId);
    await claimPathReplanSnapshot(tx, snapshot);
    await assertPathMutationSafe(tx, path.id, 'replan-stage', {
      milestoneId: milestone.id,
      ...(Array.isArray((data.evidence as any)?.clearedSessionIds) && (data.evidence as any).clearedSessionIds.length
        ? { ignoreCompletedSessionIds: (data.evidence as any).clearedSessionIds as string[] }
        : {})
    });
    // 事务内重读模板（写回基准）：多阶段重排循环共享循环外的旧 path，
    // 若只在 contentSnapshot 存在时重读，后续阶段会拿第 0 阶段的陈旧 parsedTemplate
    // 整包写回，覆盖前一阶段刚写的 stageDesigns/诊断 payload（2026-10-22 审计 P2）。
    const txCurrentTemplate = parsePathPromptTemplate((await tx.learning_paths.findUnique({
      where: { id: path.id },
      select: { aiPromptTemplate: true },
    }))?.aiPromptTemplate || null);
    const txParsed = contentSnapshot
      ? appendReplanSnapshot(txCurrentTemplate, contentSnapshot)
      : txCurrentTemplate;
    await tx.subtasks.deleteMany({
      where: {
        milestoneId: milestone.id,
        status: { not: 'completed' },
      }
    });

    for (let index = 0; index < newTasks.length; index += 1) {
      const taskData = newTasks[index];
      const resolvedConcept = kcSync.resolvedConcepts[index];
      const displayLabel = generateDisplayLabel(taskData.knowledgeType || null, taskData.cognitiveLevel || null)
        || (taskData.knowledgeType && taskData.cognitiveLevel ? `${taskData.knowledgeType} + ${taskData.cognitiveLevel}` : null);

      const subtaskId = `st_${Date.now()}_${Math.random().toString(36).substring(2, 9)}_${milestone.stageNumber}_${index}`;
      newAdjustabilityByTask[subtaskId] = taskData.adjustability === 'flexible' ? 'flexible' : 'core';
      recordReplanTaskSidecars(kcSync, index, subtaskId, taskData);
      await tx.subtasks.create({
        data: {
          id: subtaskId,
          milestoneId: milestone.id,
          userId: data.userId,
          title: taskData.title || `任务${index + 1}`,
          description: taskData.description || '',
          taskType: normalizePathTaskType(taskData.type),
          estimatedMinutes: taskData.estimatedMinutes || 30,
          acceptanceCriteria: taskData.acceptanceHint || '',
          coreConcept: resolvedConcept.linkedConceptName || null,
          linkedConceptId: resolvedConcept.linkedConceptId || null,
          linkedConceptName: resolvedConcept.linkedConceptName || null,
          conceptId: resolveReplanCanonicalConceptId(kcSync, resolvedConcept.linkedConceptName),
          knowledgeType: taskData.knowledgeType || null,
          cognitiveLevel: taskData.cognitiveLevel || null,
          icapLevel: taskData.icapLevel || null,
          displayLabel,
          learningObjectives: null,
          transferable: taskData.transferable ?? false,
          annotationConfidence: null,
          order: Math.max(-1, ...completedTasks.map((task: any) => Number(task.order) || 0)) + 1 + index,
          status: 'todo',
          updatedAt: new Date(),
        }
      });
    }

    // 阶段/路径估时回写：本阶段任务分钟汇总（ceil 整小时）；路径=Σ各阶段（含未重设计阶段既有任务）
    const redesignTotalMinutes = (newTasks as Array<{ estimatedMinutes?: number }>)
      .reduce((sum, t) => sum + (Number(t?.estimatedMinutes) || 0), 0);
    // 保留的已完成任务也计入本阶段时长
    const stageNewHours = newTasks.length > 0 ? Math.max(1, Math.ceil((redesignTotalMinutes + completedMinutes) / 60)) : null;
    if (stageNewHours !== null) {
      await tx.milestones.update({
        where: { id: milestone.id },
        data: { estimatedHours: stageNewHours, updatedAt: new Date() }
      });
    }
    // 路径汇总：以全部阶段任务分钟真实汇总（含重设计阶段新任务 + 其它阶段既有任务）。
    // 渐进式路径（批次 D）存在**未设计阶段**（无任务、保留骨架 LLM 估值）——
    // 这些阶段的估时用 milestone.estimatedHours 现值累加，否则路径总时被算小。
    const allPathTasks = await tx.subtasks.findMany({
      where: { milestones: { learningPathId: path.id } },
      select: { estimatedMinutes: true, milestoneId: true },
    });
    const designedMilestoneIds = new Set(allPathTasks.map((t: any) => t.milestoneId));
    const undesignedMilestones = await tx.milestones.findMany({
      where: { learningPathId: path.id, id: { notIn: [...designedMilestoneIds] } },
      select: { estimatedHours: true },
    });
    const undesignedHours = undesignedMilestones.reduce(
      (sum: number, m: any) => sum + (Number(m?.estimatedHours) || 0),
      0
    );
    const pathTotalMinutes = allPathTasks.reduce((sum, t: any) => sum + (Number(t?.estimatedMinutes) || 0), 0);
    const pathHoursFromTasks = allPathTasks.length > 0 ? Math.max(1, Math.ceil(pathTotalMinutes / 60)) : 0;
    const pathHours = pathHoursFromTasks + Math.ceil(undesignedHours);

    // 可调整性 sidecar 合并：保留已完成任务的标注，清掉被本次重排删除任务的旧键
    const staleAdjustabilityIds = (milestone.subtasks || [])
      .filter((task: any) => task.status !== 'completed')
      .map((task: any) => String(task.id));
    const mergedAdjustabilityByTask: Record<string, 'core' | 'flexible'> = {
      ...(((txParsed as any)?.taskAdjustability?.byTask && typeof (txParsed as any).taskAdjustability.byTask === 'object')
        ? (txParsed as any).taskAdjustability.byTask
        : {}),
      ...newAdjustabilityByTask,
    };
    for (const staleId of staleAdjustabilityIds) delete mergedAdjustabilityByTask[staleId];

    // #168：资料引用 / 迷思预判 sidecar 与 KC 标注的合并（清旧键、绑新 subtaskId）收口在 path-replan.kc-sync。
    await tx.learning_paths.update({
      where: { id: path.id },
      data: {
        // 断链修复 P0-4：真实 replan 流补写 replan 元数据（此前 LearningDecisionFeedService
        // 依赖 replanReason 非空，而真实 replan 从不写 → 决策卡不出现）
        ...(pathHours > 0 ? { estimatedHours: pathHours } : {}),
        replanMode: data.mode || 'overwrite',
        replanTriggerSource: data.triggerSource || 'api',
        replanReason: data.reason || null,
        aiPromptTemplate: JSON.stringify({
          ...txParsed,
          stageDesigns: {
            ...(txParsed?.stageDesigns && typeof txParsed.stageDesigns === 'object' ? txParsed.stageDesigns : {}),
            [`stage-${milestone.stageNumber}`]: {
              inputPayload: stageDesignerInput,
              rawModelOutput: stageResult?._debug?.rawModelOutput || null,
              extractedJson: stageResult?._debug?.extractedJson || null,
              normalizedOutput: {
                subtasks: newTasks,
              },
              redesignedAt: new Date().toISOString(),
              redesignReason: data.reason || null,
              ...(replanMaterialSummary ? { materialCoverage: replanMaterialSummary } : {}),
              ...(eventRunTotal > 1 ? { rangeDesign: true } : {}),
            }
          },
          ...(Object.keys(mergedAdjustabilityByTask).length
            ? {
                taskAdjustability: {
                  ...(((txParsed as any)?.taskAdjustability && typeof (txParsed as any).taskAdjustability === 'object')
                    ? (txParsed as any).taskAdjustability
                    : {}),
                  byTask: mergedAdjustabilityByTask,
                },
              }
            : {}),
          // #168：资料引用 / 迷思预判 sidecar + KC 标注（已清旧键、taskKcLinks 已绑新 subtasks.id）
          ...buildReplanKcAnnotationPatch(txParsed, kcSync, staleAdjustabilityIds, milestone.stageNumber),
          _generation: {
            ...(txParsed?._generation && typeof txParsed._generation === 'object' ? txParsed._generation : {}),
            stageDesign: 'succeeded',
            lastError: null,
            triggerSource: data.triggerSource || 'api',
            updatedAt: new Date().toISOString(),
          }
        }),
        updatedAt: new Date(),
      }
    });
    if (!skipFinalizeRun) {
      await tx.path_generation_runs.update({
        where: { id: runId },
        data: {
          status: 'succeeded',
          retryAllowed: false,
          totalItems: eventRunTotal,
          completedItems: eventRunTotal,
          progress: 100,
          heartbeatAt: new Date(),
          leaseExpiresAt: new Date(),
          finishedAt: new Date(),
          errorCode: null,
          errorMessage: null
        }
      });
      // #238：replan 的 stageDesign run 可能抢占了仍在 'generating' 的 core run，
      // 成功收尾必须把陈旧的 'generating' 复位（否则永久卡在生成中、无法开课）。
      await restorePathStatusAfterRunSettled(tx, path.id, runId, 'active');
    }
    await enqueueDomainEvent(tx, createDomainEvent({
      type: 'path:adjusted',
      aggregateType: 'path',
      aggregateId: path.id,
      userId: data.userId,
      source: 'learning-service',
      data: {
        pathId: path.id,
        milestoneId: milestone.id,
        stageNumber: milestone.stageNumber,
        redesignedTaskCount: newTasks.length,
        preservedCompletedTaskCount: completedTasks.length,
        reason: data.reason || null,
        triggerSource: data.triggerSource || 'api'
      }
    }));
  });

  await materializeReplanConceptGraph(kcSync, { userId: data.userId, pathId: path.id, stageNumber: milestone.stageNumber });

  return {
    pathId: path.id,
    redesignedStageNumber: milestone.stageNumber,
    redesignedTaskCount: newTasks.length,
    preservedCompletedTaskCount: completedTasks.length,
  };
}

/** 多阶段重排：解析目标阶段（含起始阶段的已学冻结与进行中拦截） */
