/**
 * 路径/任务读取视图查询（架构审计 §5 行动 #2：learning.service.ts 按领域拆分——查询域）
 *
 * 职责：路径详情（getLearningPath）、生成生命周期轮询视图、用户路径列表、任务详情、
 * 学习统计等只读组装，以及配套的 processDetail / stageTraces / 学习准入状态 /
 * 场景摘要 / 实际投入分钟等视图组装件。行为与拆分前 learning.service 同名方法逐一等价。
 */
import prisma from '../../../config/database';
import telemetryPrisma from '../../../config/telemetry-database';
import { resolvePathTopologyPolicy } from '../path-topology-policy';
import { loadTeachingMessagesForIds } from '../../ai-teaching/teaching-session-message-store';
import { logger } from '../../../utils/logger';
import stateTrackingService from '../learning-state.service';
import {
  applyProgressiveStageDesignRetryGate,
  buildGenerationRunStatus,
  getSafeGenerationErrorMessage,
  isGenerationRunStale,
  isMootProgressiveStageDesignFailure,
  isProgressivePathTemplate,
  needsProgressiveStageDesign,
  resolveGenerationRetry,
  type PersistedPathGenerationRun,
} from '../path-generation-status';
import { getActiveGenerationRun } from '../generation/run-lifecycle';
import { sortPathsPinnedFirst } from './path-list-order';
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
import {
  buildLightweightExtraTeachingMaterial,
  extractPathExtraMaterialIds,
  extractPromptMaterials,
  extractTopicPackId,
  PATH_MATERIAL_LIMITS,
} from '../../materials/material-prompt-projection';
import { readMaterial, readRecord } from '../../materials/material-store';
import { resolvePathKcStatus } from '../path-kc-status';
import type { PathSceneFraming, PathStageTraceItem } from '../learning.types';

import {
  attachMaterialChapterHeadings,
  buildPathProcessDetail,
  getPathStageTraces,
  PathLearningProgress,
  buildPathLearningProgress,
  getPathLearningAccessState,
  getPathSceneSummary,
  attachActualMinutesToPath,
} from './path-views.builders';
export {
  buildPathProcessDetail,
  getPathStageTraces,
  type PathLearningProgress,
  buildPathLearningProgress,
  getPathLearningAccessState,
  getPathSceneSummary,
} from './path-views.builders';

/**
 * R15：从绑定的目标会话提取「目标原文」（列表/详情生成中标题用）。
 * 确认瞬间占位路径的 title/name 固定为「个性化学习路径」，目标原文只在会话
 * collectedData 的 understanding.surface_goal（与 goal 层 narrativeSource.goalTitle 同源）；
 * core 完成后 path.description 会被 AI 摘要覆盖，所以不能只靠 description 还原目标主题。
 * 优先 understanding.surface_goal → collected.surface_goal → understanding.goal → 会话 description。
 */
export function extractGoalTitleFromConversation(row: {
  description?: string | null;
  collectedData?: string | null;
}): string {
  let collected: Record<string, unknown> | null = null;
  if (row.collectedData) {
    try {
      const parsed = JSON.parse(row.collectedData) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        collected = parsed as Record<string, unknown>;
      }
    } catch {
      collected = null;
    }
  }
  const understanding = collected?.understanding && typeof collected.understanding === 'object'
    ? collected.understanding as Record<string, unknown>
    : null;
  const collectedSlots = collected?.collected && typeof collected.collected === 'object'
    ? collected.collected as Record<string, unknown>
    : null;
  for (const raw of [understanding?.surface_goal, collectedSlots?.surface_goal, understanding?.goal, row.description]) {
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return '';
}

/** 批量读取路径绑定的目标会话，产出 pathId → goalTitle；读失败只降级不阻塞列表/详情。 */
async function loadGoalTitlesByPathId(pathIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!pathIds.length) return out;
  try {
    const rows = await prisma.goal_conversations.findMany({
      where: { learningPathId: { in: pathIds } },
      select: { learningPathId: true, description: true, collectedData: true, updatedAt: true },
      orderBy: { updatedAt: 'asc' },
    });
    for (const row of rows) {
      if (!row.learningPathId) continue;
      const title = extractGoalTitleFromConversation(row);
      if (title) out.set(row.learningPathId, title);
    }
  } catch (error) {
    logger.warn('读取路径目标主题失败，回退 description:', error);
  }
  return out;
}

export async function getLearningPath(pathId: string) {
  try {
    const path = await prisma.learning_paths.findUnique({
      where: { id: pathId },
      include: {
        milestones: {
          orderBy: { stageNumber: 'asc' },
          include: {
            subtasks: {
              orderBy: { order: 'asc' }
            }
          }
        }
      }
    });

    if (!path) {
      throw new Error('学习路径不存在');
    }

    const goalTitleByPathId = await loadGoalTitlesByPathId([path.id]);
    const goalTitle = goalTitleByPathId.get(path.id) || null;
    const pathWithActualMinutes = await attachActualMinutesToPath(path);
    // 资料：从路径模板取回（sceneFraming 优先，回退持久化快照）——供学习者侧展示
    const pathTemplate = parsePathPromptTemplate(path.aiPromptTemplate || null);
    const pathMaterialsNormalizedInput = getSceneFramingNormalizedInput(pathTemplate?.sceneFraming)
      || resolvePersistedNormalizedInput(pathTemplate);
    // 资料引用（materialRefs）：byStage 键=阶段号、byTask 键=subtaskId（生成期已逐字核对）
    const materialRefsRaw = pathTemplate?.materialRefs && typeof pathTemplate.materialRefs === 'object'
      ? pathTemplate.materialRefs as Record<string, unknown>
      : null;
    const byStageRaw = materialRefsRaw?.byStage;
    const byTaskRaw = materialRefsRaw?.byTask;
    const materialRefsByStage: Record<string, unknown[]> = byStageRaw && typeof byStageRaw === 'object'
      ? byStageRaw as Record<string, unknown[]>
      : {};
    const materialRefsByTask: Record<string, unknown[]> = byTaskRaw && typeof byTaskRaw === 'object'
      ? byTaskRaw as Record<string, unknown[]>
      : {};
    // 任务级 KC 胶囊（2026-11-18 方向五）：taskKcLinks 已按 taskId 绑到 subtasks.id；
    // kcId → name/taxonomy 从 conceptKcs（优先）与 kcGraph.nodes 建索引。
    const kcMetaById = new Map<string, { kcId: string; name: string; taxonomy: string }>();
    const kcAnnotation = pathTemplate?.kcAnnotation;
    for (const item of Array.isArray(kcAnnotation?.conceptKcs) ? kcAnnotation.conceptKcs : []) {
      for (const rawKc of Array.isArray(item?.kcs) ? item.kcs : []) {
        if (!rawKc || typeof rawKc !== 'object') continue;
        const kc = rawKc as Record<string, unknown>;
        if (typeof kc.kcId !== 'string') continue;
        kcMetaById.set(kc.kcId, {
          kcId: kc.kcId,
          name: typeof kc.name === 'string' ? kc.name : kc.kcId,
          taxonomy: typeof kc.taxonomy === 'string' ? kc.taxonomy : 'conceptual',
        });
      }
    }
    const kcGraph = kcAnnotation?.kcGraph;
    const kcGraphNodes = kcGraph && typeof kcGraph === 'object' && !Array.isArray(kcGraph)
      ? (kcGraph as Record<string, unknown>).nodes
      : null;
    for (const rawNode of Array.isArray(kcGraphNodes) ? kcGraphNodes : []) {
      if (!rawNode || typeof rawNode !== 'object') continue;
      const node = rawNode as Record<string, unknown>;
      if (typeof node.kcId !== 'string' || kcMetaById.has(node.kcId)) continue;
      kcMetaById.set(node.kcId, {
        kcId: node.kcId,
        name: typeof node.name === 'string' ? node.name : node.kcId,
        taxonomy: typeof node.taxonomy === 'string' ? node.taxonomy : 'conceptual',
      });
    }
    const kcIdsByTaskId = new Map<string, string[]>();
    for (const rawLink of Array.isArray(kcAnnotation?.taskKcLinks) ? kcAnnotation.taskKcLinks : []) {
      if (!rawLink || typeof rawLink !== 'object') continue;
      const link = rawLink as Record<string, unknown>;
      const taskId = typeof link.taskId === 'string' ? link.taskId : null;
      const ids = Array.isArray(link.linkedKCs) ? link.linkedKCs
        : Array.isArray(link.linkedKC) ? link.linkedKC
        : Array.isArray(link.kcIds) ? link.kcIds
        : null;
      if (!taskId || !ids) continue;
      kcIdsByTaskId.set(taskId, ids.map((id: unknown) => String(id || '')).filter(Boolean));
    }
    const adjustabilityByTaskRaw = pathTemplate?.taskAdjustability?.byTask;
    const adjustabilityByTask = adjustabilityByTaskRaw && typeof adjustabilityByTaskRaw === 'object'
      ? adjustabilityByTaskRaw as Record<string, unknown>
      : {};
    const attachMaterialRefs = (milestones: Array<Record<string, unknown>>) =>
      (Array.isArray(milestones) ? milestones : []).map((milestone) => ({
        ...milestone,
        materialRefs: materialRefsByStage[String(milestone?.stageNumber ?? milestone?.stage ?? '')] || undefined,
        subtasks: Array.isArray(milestone?.subtasks)
          ? milestone.subtasks.map((rawTask) => {
              const task = rawTask && typeof rawTask === 'object'
                ? rawTask as Record<string, unknown>
                : {};
              return {
                ...task,
                materialRefs: materialRefsByTask[String(task?.id)] || undefined,
                // 知识组件胶囊：前端直接渲染，不再二次请求概念图
                kcs: (kcIdsByTaskId.get(String(task?.id)) || [])
                  .map((kcId) => kcMetaById.get(kcId) || { kcId, name: kcId, taxonomy: 'conceptual' }),
                // 可调整性：core=骨干课，flexible=时间紧时可跳过（前端「只看主干」过滤）
                adjustability: adjustabilityByTask[String(task?.id)] === 'flexible' ? 'flexible' : 'core',
              };
            })
          : milestone?.subtasks,
      }));
    const activeRun = await getActiveGenerationRun(path.id, path.activeGenerationRunId);
    const taskCount = pathWithActualMinutes.milestones.reduce(
      (sum: number, milestone: { subtasks?: unknown[] }) => sum + ((milestone.subtasks || []).length),
      0
    );
    const accessState = getPathLearningAccessState(
      path.status,
      path.aiPromptTemplate,
      activeRun,
      path.aiGenerated,
      taskCount
    );
    const processDetail = buildPathProcessDetail(pathWithActualMinutes);
    const stageTraces = await getPathStageTraces(path.id, processDetail.sourceConversationId || null);

    // 「预计投入」以任务分钟汇总为准（LLM 骨架期粗估仅作内部参考，见 normalizePathHoursFromTasks 说明）
    const normalized = normalizePathHoursFromTasks(pathWithActualMinutes);
    const baseMaterials = extractPromptMaterials(pathMaterialsNormalizedInput, PATH_MATERIAL_LIMITS);
    // 2026-12-27 审计修复：GET /paths/:id 与 GET /paths/:id/materials 统一读口径，
    // 把中途挂载的 aiPromptTemplate.extraMaterials 并入路径详情 materials（不破坏无追加路径的 null/数组形态）。
    const extraMaterialIds = extractPathExtraMaterialIds(pathTemplate);
    const mergedMaterials = (() => {
      if (extraMaterialIds.length === 0) return baseMaterials;
      const extraSet = new Set(extraMaterialIds);
      const existing = (baseMaterials || []).map((item) => (
        item.materialId && extraSet.has(item.materialId)
          ? { ...item, materialRole: 'learner_extra' as const, addedMidPath: true }
          : item
      ));
      const existingIds = new Set(
        existing
          .map((item) => (typeof item.materialId === 'string' ? item.materialId.trim() : ''))
          .filter(Boolean)
      );
      const midPathAppended: Array<NonNullable<typeof baseMaterials>[number] & { addedMidPath?: boolean }> = [];
      for (const id of extraMaterialIds) {
        if (existingIds.has(id)) continue;
        const loaded = readMaterial(path.userId, id);
        if (!loaded || loaded.record.origin === 'web' || loaded.record.archivedAt) continue;
        const projected = buildLightweightExtraTeachingMaterial(loaded.record, loaded.markdown, PATH_MATERIAL_LIMITS);
        if (projected) {
          midPathAppended.push({ ...projected, addedMidPath: true });
          existingIds.add(id);
        }
      }
      const combined = [...midPathAppended, ...existing];
      return combined.length > 0 ? combined : baseMaterials;
    })();
    const materials = attachMaterialChapterHeadings(
      mergedMaterials,
      path.userId,
      extractTopicPackId(pathMaterialsNormalizedInput)
    );

    return {
      ...pathWithActualMinutes,
      estimatedHours: normalized.estimatedHours,
      estimatedHoursRaw: normalized.estimatedHoursRaw,
      // R15：生成中标题的目标原文投影（正式标题仍以 title 为准；前端仅占位时消费）
      goalTitle,
      // 权威学习进度（与 generationStatus/设计进度分离）：详情页可直接用，也能兜底旧前端。
      learningProgress: buildPathLearningProgress(path.milestones),
      // KC 图谱生成状态（2026-12-01）：degraded 时学习台/路径详情显式提示，不再把残缺图谱当完整。
      kcStatus: resolvePathKcStatus(pathTemplate, taskCount),
      summary: parsePathSummary(path.aiPromptTemplate),
      generationStatus: accessState.generationStatus,
      generationRun: buildGenerationRunStatus(activeRun),
      // H-01：详情页此前只拿到 generationStatus/generationRun，由前端自行推导 lifecycle，
      // 与 /generation-status 的权威判定（渐进式门禁 / #241 空阶段 / H-01 陈旧失败对账）不一致：
      // generation-status 说 ready，详情却仍按 generationRun failed 弹红色「课程准备失败」。
      // 这里直接下发与 /generation-status 同源的 lifecycle，前端 normalize 优先采用它。
      generationLifecycle: buildPathGenerationLifecycleView({
        status: path.status,
        aiGenerated: path.aiGenerated,
        aiPromptTemplate: path.aiPromptTemplate,
        activeGenerationRunId: path.activeGenerationRunId,
        totalMilestones: path.totalMilestones,
        updatedAt: path.updatedAt,
        activeGenerationRun: activeRun,
        milestones: path.milestones.map((milestone) => ({
          stageNumber: milestone.stageNumber,
          status: milestone.status,
          subtasks: (milestone.subtasks || []).map((task) => ({ id: task.id, status: task.status })),
        })),
      }),
      sceneSummary: getPathSceneSummary(path.aiPromptTemplate, normalized.milestones),
      cognitiveDesign: parsePathCognitiveDesign(path.aiPromptTemplate),
      // 路径拓扑（2026-11-18）：前端展示拓扑徽标；旧路径缺省时不显示。
      // 交付物取法随策略下发（2026-11-25）：前端不再自己写 topology === 'builder'。
      ...(() => {
        const topology = pathTemplate?.pathTopology || pathTemplate?.cognitiveCore?.topology || null;
        return {
          pathTopology: topology,
          deliverableFromLastStage: resolvePathTopologyPolicy(topology).deliverableFromLastStage,
        };
      })(),
      // 终局交付物（方向五）：路径页常驻卡片的锚点。
      // 2026-11-25：优先取规划层合成的 pathDeliverable（覆盖全部阶段的核心能力）；
      // 它缺省时才回退到目标确认时的 firstDeliverable——后者是提案期的近端成果，
      // 实测会只写第一阶段（经济）或漏掉中间阶段（高数），不能当整条路径的总成果。
      firstDeliverable: pathTemplate?.pathDeliverable
        || pathMaterialsNormalizedInput?.confirmedProposal?.firstDeliverable
        || null,
      adjustmentPolicy: parsePathAdjustmentPolicy(path.aiPromptTemplate),
      adjustmentEvidence: parsePathAdjustmentEvidence(path.aiPromptTemplate),
      processDetail: {
        ...processDetail,
        stageTraces,
      },
      canStartLearning: accessState.canStartLearning,
      learningBlockedReason: accessState.learningBlockedReason,
      replanLineage: {
        sourcePathId: path.sourcePathId || null,
        replanMode: path.replanMode || null,
        triggerSource: path.replanTriggerSource || null,
        reason: path.replanReason || null,
      },
      // 学习者可见的资料（顶层字段，绕开 stripPathGenerationInternals 对 processDetail/aiPromptTemplate 的剥离）：
      // 前端据此渲染"这条路径长在你上传的资料上"，也让学习者能回看自己上传了什么。
      materials,
      milestones: attachMaterialRefs(normalized.milestones),
      stages: attachMaterialRefs(normalized.milestones),
      totalStages: path.totalMilestones
    };
  } catch (error) {
    logger.error('获取学习路径详情失败:', error);
    throw error;
  }
}

/** lifecycle 的纯计算部分：详情（单条）与概览（导航铃铛用，多条）共用同一套口径。
 *  入参只需 lifecycle 相关列 + 每阶段任务的 id/status，不需要整条路径的展示字段。 */
export interface PathLifecycleSource {
  status: string | null;
  aiGenerated: boolean;
  aiPromptTemplate: string | null;
  activeGenerationRunId: string | null;
  totalMilestones: number | null;
  updatedAt: Date;
  activeGenerationRun: PersistedPathGenerationRun | null;
  milestones: Array<{
    stageNumber: number;
    status?: string | null;
    subtasks: Array<{ id: string; status: string | null }>;
  }>;
}

export function buildPathGenerationLifecycleView(path: PathLifecycleSource, now = Date.now()) {
  const run = path.activeGenerationRun;
  const legacy = parsePathGenerationStatus(path.aiPromptTemplate);
  // 渐进式（批次 D）探针：与重试门禁/自动重试共用同一路径级判定（模板显式标记优先，
  // 旧模板缺省时按已设计产物/全局开关回落，见 isProgressivePathTemplate）。
  const progressive = isProgressivePathTemplate(path.aiPromptTemplate);
  const designedStages = path.milestones.filter((milestone) => milestone.subtasks.length > 0).length;
  const totalPathStages = Math.max(path.totalMilestones || 0, path.milestones.length, 0);
  // 学习进度（权威、只看真实任务）与设计进度（run / designedStages）分开计算：
  // 后续 API 消费方（列表/详情/看板/通知/目标对话）必须用 learningProgress 报学习进度。
  const learningProgress = buildPathLearningProgress(path.milestones);
  // 活动 stageDesign run 的工作量以 run.totalItems 为准（整路径生成 = 全部阶段；
  // 后续阶段重排 = 被重排的子集，仅展示该部分进度）；
  // 渐进式以「已设计阶段 / 路径总阶段」表达设计进度；无活动 run 时退回路径阶段数。
  const runTotal = (run?.phase === 'stageDesign' || !run) ? (run?.totalItems || 0) : 0;
  const designTotalStages = progressive
    ? totalPathStages
    : (runTotal > 0 ? runTotal : totalPathStages);
  const taskCount = learningProgress.totalTasks;
  const accessState = getPathLearningAccessState(
    path.status,
    path.aiPromptTemplate,
    run,
    path.aiGenerated,
    taskCount
  );
  const stale = isGenerationRunStale(run);
  // #241：重试判定须与 PATCH /retry 同口径——run 成功但路径仍留零任务阶段时也算可重试。
  // 渐进式路径的「后续阶段尚未设计」是预期状态（空里程碑不是缺陷），排除以防误报。
  const hasEmptyMilestones = !progressive
    && path.milestones.some((milestone) => milestone.subtasks.length === 0);
  // P1-3①：渐进式不能简单把空阶段都当缺陷，但「最早未完成阶段 0 任务」是真实待设计缺口
  // （如 stage N 解锁时 triggerNextStageDesign 入队丢失 / 旧 completed 幂等键挡住）。
  // 此时生命周期不得报 ready，否则前端重试条（仅 phase !== 'ready' 且 failed/stale）被隐藏。
  const progressiveNeedsDesign = progressive && needsProgressiveStageDesign(path.milestones);
  // H-01：渐进式无待设计缺口时，上一轮 stageDesign 的 failed / 租约过期只是历史失败，
  // 不应把可学路径长期挂成 failed（红条「课程准备失败」）——按 ready 收口；
  // 重试入口仍可通过「对账」清掉陈旧失败（见 retryPathEnrichment / getPathGenerationRetry）。
  const progressiveStageDesignFailureMoot = isMootProgressiveStageDesignFailure({
    progressive,
    needsDesign: progressiveNeedsDesign,
    canStartLearning: accessState.canStartLearning,
    generationStatus: legacy,
    activeRun: run,
    pathUpdatedAt: path.updatedAt,
    now
  });
  // 与 getPathGenerationRetry 共用同一渐进式门禁：没有待设计目标时不得对外报可重试
  // （否则 PATCH /retry 先放行、retryPathEnrichment 却 400「已准备完成」）。
  const retry = applyProgressiveStageDesignRetryGate(
    resolveGenerationRetry(path.status, legacy, run, path.updatedAt, now, hasEmptyMilestones || progressiveNeedsDesign),
    progressive,
    progressiveNeedsDesign,
    progressiveStageDesignFailureMoot
  );

  let phase: 'core' | 'stage_design' | 'ready' = 'ready';
  let status: 'queued' | 'processing' | 'stale' | 'failed' | 'ready' = 'ready';

  if (run && run.status !== 'cancelled') {
    const runSucceeded = run.status === 'succeeded';
    // 只有真正没有后续设计任务时才收口为 ready：
    // - stageDesign run 成功 → 这一批设计完成；
    // - 渐进式 core run 成功且已有可学阶段 → 首阶段已就绪（下一阶段设计由学习触发的
    //   新 run 代表；不要因为 activeRun 还指着成功的 core run 就永远报 stage_design_queued）。
    // 仍在 queued/processing 的追加设计 run **保持 stage_design 状态**：设计进度继续轮询，
    // 但是否可学由 canStartLearning 单独表达（学习进度与设计进度分离）。
    if (runSucceeded && (run.phase === 'stageDesign' || (progressive && accessState.canStartLearning))) {
      if (progressiveNeedsDesign) {
        // 已有阶段可学，但下一阶段已解锁却仍未设计：以 stale 暴露「可重试」，不阻塞学习。
        phase = 'stage_design';
        status = 'stale';
      } else {
        phase = 'ready';
        status = 'ready';
      }
    } else {
      phase = run.phase === 'stageDesign' ? 'stage_design' : 'core';
      if (stale) status = 'stale';
      else if (run.status === 'failed') status = 'failed';
      else if (run.status === 'queued') status = 'queued';
      else if (run.status === 'processing') status = 'processing';
      else if (runSucceeded && run.phase === 'core') {
        phase = 'stage_design';
        status = 'queued';
      }
    }
  } else if (path.status === 'generating' || path.status === 'failed' || legacy?.core === 'failed') {
    phase = 'core';
    status = path.status === 'failed' || legacy?.core === 'failed' ? 'failed' : 'processing';
  } else if (legacy?.stageDesign === 'failed') {
    phase = 'stage_design';
    status = 'failed';
  } else if (legacy?.stageDesign === 'pending' || legacy?.stageDesign === 'processing') {
    phase = 'stage_design';
    status = 'processing';
  } else if (!accessState.canStartLearning) {
    phase = 'stage_design';
    status = 'stale';
  }

  // 无活动 run 且 legacy 状态也未标失败时（如上一轮 run 已 succeeded、下一阶段设计未建 run），
  // 上面的分支会落回 ready；渐进式最早未完成阶段仍为空时必须暴露为可重试的待设计态。
  if (progressiveNeedsDesign && phase === 'ready') {
    phase = 'stage_design';
    status = 'stale';
  }

  // H-01：无待设计缺口 + 已有可学阶段 → 陈旧 stageDesign 失败按 ready 收口（errorMessage 随之为 null）。
  if (progressiveStageDesignFailureMoot) {
    phase = 'ready';
    status = 'ready';
  }

  const lifecycle = phase === 'ready'
    ? 'ready'
    : `${phase}_${status}`;
  // completedStages/totalStages 是「设计进度」：渐进式按已设计阶段数，eager 按本 run 的
  // item 数。学习进度不在这里（见 learningProgress），前端不得把两者混用。
  const completedStages = progressive
    ? designedStages
    : phase === 'ready'
      ? designTotalStages
      : phase === 'stage_design'
        ? Math.min(run?.completedItems || 0, designTotalStages)
        : 0;
  const firstEmptyStage = path.milestones.find((milestone) => milestone.subtasks.length === 0);
  const currentStageNumber = phase === 'stage_design' && status !== 'ready'
    ? (firstEmptyStage?.stageNumber
      ?? (completedStages < designTotalStages
        ? path.milestones[completedStages]?.stageNumber ?? completedStages + 1
        : null))
    : null;
  const designActive = !!run && (run.status === 'queued' || run.status === 'processing');

  // 渐进式（批次 D）：设计进度口径=「已设计阶段 / 总阶段」——设计按学习节奏逐段发生，
  // 与 eager 的「本 run 全量进度」不同；前端据此显示「第 N/M 阶段已就绪，后续随学习生成」。
  // （progressive/designedStages/totalPathStages 已在函数前部解析）

  return {
    lifecycle,
    phase,
    status,
    runId: run?.id || null,
    // heartbeatAt 在 PersistedPathGenerationRun 上是 Date | string：只有 Date 有 toISOString，
    // 字符串形态保持旧行为（落回 legacy / null），与 path-generation-status.buildGenerationRunStatus 同口径
    heartbeatAt: (run?.heartbeatAt instanceof Date ? run.heartbeatAt.toISOString() : undefined) || legacy?.updatedAt || null,
    retryAllowed: retry.allowed,
    retryType: retry.retryType === 'stageDesign' ? 'stage_design' : retry.retryType,
    // 设计进度（保留既有字段名，避免破坏旧消费方）
    completedStages,
    totalStages: designTotalStages,
    currentStageNumber,
    // 权威学习进度（与设计进度分离）
    learningProgress,
    // 设计阶段信号：active 仅在 run 真正 queued/processing 时为 true（前端据此决定轮询）
    design: {
      active: designActive,
      status: designActive ? run?.status ?? null : null,
      phase,
      progressive,
      completedStages,
      totalStages: designTotalStages,
      designedStages,
      totalPathStages,
    },
    ...(progressive ? { progressive: true, designedStages, totalPathStages } : {}),
    errorMessage: getSafeGenerationErrorMessage(
      run?.phase || (phase === 'stage_design' ? 'stageDesign' : phase),
      status,
      run?.errorCode
    ),
    canStartLearning: accessState.canStartLearning
  };
}

export async function getPathGenerationLifecycle(pathId: string, userId: string) {
  const path = await prisma.learning_paths.findUnique({
    where: { id: pathId },
    select: {
      id: true,
      userId: true,
      status: true,
      aiGenerated: true,
      aiPromptTemplate: true,
      activeGenerationRunId: true,
      totalMilestones: true,
      updatedAt: true,
      activeGenerationRun: {
        select: {
          id: true, phase: true, status: true, retryType: true, retryAllowed: true,
          progress: true, completedItems: true, totalItems: true,
          heartbeatAt: true, leaseExpiresAt: true, errorCode: true, errorMessage: true
        }
      },
      milestones: {
        select: {
          stageNumber: true,
          status: true,
          subtasks: { select: { id: true, status: true } }
        },
        orderBy: { stageNumber: 'asc' }
      }
    }
  });

  if (!path) throw new Error('学习路径不存在');
  if (path.userId !== userId) throw new Error('无权访问此学习路径');

  return buildPathGenerationLifecycleView(path);
}

/** 导航铃铛的「生成中」信号只消费 id/title/lifecycle。
 *  此前铃铛直接调整表 /learning/paths（290KB、含全部阶段任务正文），
 *  且与页面自己的 getPaths 叠加成同页两次大请求；这里给出一条只取
 *  lifecycle 所需列的轻量查询（阶段只取任务 id/status）。 */
export async function getUserLearningPathOverview(userId: string) {
  try {
    const paths = await prisma.learning_paths.findMany({
      where: { userId, status: { not: 'archived' } },
      select: {
        id: true,
        title: true,
        status: true,
        aiGenerated: true,
        aiPromptTemplate: true,
        activeGenerationRunId: true,
        totalMilestones: true,
        updatedAt: true,
        createdAt: true,
        pinnedAt: true,
        activeGenerationRun: {
        select: {
          id: true, phase: true, status: true, retryType: true, retryAllowed: true,
          progress: true, completedItems: true, totalItems: true,
          heartbeatAt: true, leaseExpiresAt: true, errorCode: true, errorMessage: true
        }
      },
        milestones: {
          select: {
            stageNumber: true,
            status: true,
            subtasks: { select: { id: true, status: true } }
          },
          orderBy: { stageNumber: 'asc' }
        }
      }
    });

    // 置顶优先（pinnedAt 倒序）→ 其余按 createdAt 倒序；内存排序规避 NULLS FIRST/LAST 方言差异
    return sortPathsPinnedFirst(paths).map((path) => ({
      id: path.id,
      title: path.title,
      status: path.status,
      generationLifecycle: buildPathGenerationLifecycleView(path)
    }));
  } catch (error) {
    logger.error('获取用户学习路径概览失败:', error);
    throw error;
  }
}

export async function getUserLearningPaths(userId: string) {
  try {
    const paths = await prisma.learning_paths.findMany({
      // 已下线（archived）是内容治理状态：从学习端列表隐去，管理员在后台「已下线」里仍可见可恢复
      where: { userId, status: { not: 'archived' } },
      /* 列表/看板/学习状态只消费「阶段标题 + 任务状态/完成时间/预计分钟」。
         此前 include 全列把每个任务的 description / acceptanceCriteria / 学习目标等
         一起下发，单次列表实测 284KB；这里显式选列表所需列，压缩到原先的零头。 */
      select: {
        id: true,
        userId: true,
        title: true,
        name: true,
        description: true,
        subject: true,
        status: true,
        difficulty: true,
        estimatedHours: true,
        totalMilestones: true,
        completedMilestones: true,
        pinnedAt: true,
        aiGenerated: true,
        aiPromptTemplate: true,
        createdAt: true,
        updatedAt: true,
        deadline: true,
        deadlineText: true,
        replanMode: true,
        replanReason: true,
        replanTriggerSource: true,
        sourcePathId: true,
        activeGenerationRunId: true,
        activeGenerationRun: {
        select: {
          id: true, phase: true, status: true, retryType: true, retryAllowed: true,
          progress: true, completedItems: true, totalItems: true,
          heartbeatAt: true, leaseExpiresAt: true, errorCode: true, errorMessage: true
        }
      },
        milestones: {
          orderBy: { stageNumber: 'asc' },
          select: {
            id: true,
            stageNumber: true,
            title: true,
            goal: true,
            estimatedHours: true,
            status: true,
            order: true,
            coreConceptId: true,
            coreConceptName: true,
            subtasks: {
              orderBy: { order: 'asc' },
              select: {
                id: true,
                title: true,
                status: true,
                estimatedMinutes: true,
                completedAt: true,
                order: true
              }
            }
          }
        }
      }
    });

    // 置顶路径恒在最前；其余保持原「新建在前」口径（用户级置顶/取消置顶即时生效）
    const goalTitleByPathId = await loadGoalTitlesByPathId(paths.map((path) => path.id));
    return sortPathsPinnedFirst(paths).map(path => {
      const allTasks = path.milestones.flatMap((m) => m.subtasks || []);
      const totalTaskCount = allTasks.length;
      const completedTaskCount = allTasks.filter((t) => t.status === 'completed').length;
      const learningProgress = buildPathLearningProgress(path.milestones);
      const accessState = getPathLearningAccessState(
        path.status,
        path.aiPromptTemplate,
        path.activeGenerationRun,
        path.aiGenerated,
        totalTaskCount
      );

      // 「预计投入」以任务分钟汇总为准（与详情页口径一致）
      const normalized = normalizePathHoursFromTasks(path);

      return {
        ...path,
        // R15：占位标题「个性化学习路径」期间，列表卡用绑定的目标会话原文当主题
        goalTitle: goalTitleByPathId.get(path.id) || null,
        name: path.title,
        estimatedHours: normalized.estimatedHours,
        estimatedHoursRaw: normalized.estimatedHoursRaw,
        summary: parsePathSummary(path.aiPromptTemplate),
        generationStatus: accessState.generationStatus,
        generationRun: buildGenerationRunStatus(path.activeGenerationRun),
        /* sceneSummary / cognitiveDesign / adjustmentEvidence 只有路径详情页消费，
           列表/看板/学习状态用不到。此前一并组装并下发（单次列表约 40KB），
           还多解析三遍同一份模板；详情页仍由 getLearningPath 完整返回。 */
        adjustmentPolicy: parsePathAdjustmentPolicy(path.aiPromptTemplate),
        canStartLearning: accessState.canStartLearning,
        learningBlockedReason: accessState.learningBlockedReason,
        replanLineage: {
          sourcePathId: path.sourcePathId || null,
          replanMode: path.replanMode || null,
          triggerSource: path.replanTriggerSource || null,
          reason: path.replanReason || null,
        },
        totalStages: path.totalMilestones,
        // 权威学习进度：列表卡片的百分比必须用它，不能用生成 run 的设计进度。
        learningProgress,
        taskSummary: {
          total: totalTaskCount,
          completed: completedTaskCount,
          progress: learningProgress.percent
        }
      };
    });
  } catch (error) {
    logger.error('获取用户学习路径失败:', error);
    throw error;
  }
}

export async function getTaskDetail(taskId: string, userId?: string) {
  try {
    const subtask = await prisma.subtasks.findUnique({
      where: { id: taskId },
      include: {
        milestones: {
          include: {
            learning_paths: true,
            subtasks: {
              select: {
                id: true,
                title: true,
                status: true,
                order: true,
              },
              orderBy: { order: 'asc' }
            }
          }
        }
      }
    });

    if (!subtask) {
      throw new Error('任务不存在');
    }

    const learningPath = subtask.milestones?.learning_paths || null;

    if (userId && learningPath?.userId !== userId) {
      throw new Error('无权访问此任务');
    }

    const accessState = learningPath
      ? getPathLearningAccessState(
          learningPath.status,
          learningPath.aiPromptTemplate,
          null,
          learningPath.aiGenerated,
          1
        )
      : {
          generationStatus: null,
          canStartLearning: true,
          learningBlockedReason: null
        };

    const latestTeachingSession = await prisma.teaching_sessions.findFirst({
      where: {
        taskId,
        ...(userId ? { userId } : {}),
        status: 'completed',
        wrapup: { not: null },
      },
      orderBy: { startTime: 'desc' },
      select: {
        startTime: true,
        wrapup: true,
      }
    });

    let latestWrapupStatus: string | null = null;
    if (latestTeachingSession?.wrapup) {
      try {
        latestWrapupStatus = JSON.parse(latestTeachingSession.wrapup)?.status || null;
      } catch {
        latestWrapupStatus = null;
      }
    }

    // 任务详情只下发学习台需要的路径元数据；aiPromptTemplate 含完整生成过程（单行可达数百 KB），
    // 留在服务端用于计算 accessState，绝不随任务详情重复序列化（性能：学习台/评估轮询高频调用）。
    let learningPathForResponse: Omit<NonNullable<typeof learningPath>, 'aiPromptTemplate'> | null = null;
    if (learningPath) {
      const { aiPromptTemplate: _aiPromptTemplate, ...pathWithoutTemplate } = learningPath;
      learningPathForResponse = pathWithoutTemplate;
    }

    return {
      ...subtask,
      hasTeachingWrapup: !!latestTeachingSession,
      latestTeachingSessionAt: latestTeachingSession?.startTime?.toISOString?.() || null,
      latestWrapupStatus,
      week: subtask.milestones,
      milestone: subtask.milestones,
      learningPath: learningPathForResponse
        ? {
            ...learningPathForResponse,
            generationStatus: accessState.generationStatus,
            canStartLearning: accessState.canStartLearning,
            learningBlockedReason: accessState.learningBlockedReason
          }
        : learningPathForResponse,
    };
  } catch (error) {
    logger.error('获取任务详情失败:', error);
    throw error;
  }
}

/** 获取任务详情（别名，用于路由） */
export async function getTaskById(taskId: string, userId?: string) {
  return getTaskDetail(taskId, userId);
}

export async function getLearningStats(userId: string) {
  try {
    const user = await prisma.users.findUnique({
      where: { id: userId },
      select: { id: true, name: true, xp: true }
    });

    if (!user) {
      throw new Error('用户不存在');
    }

    // 统计只需要状态与预计分钟；此前 select 全表列会把每条任务的正文/验收标准一起读出来
    const subtasks = await prisma.subtasks.findMany({
      where: { userId },
      select: { status: true, estimatedMinutes: true }
    });

    const totalPaths = await prisma.learning_paths.count({
      where: {
        userId,
        // 与 getUserLearningPaths 同口径：已下线路径不再计入学习端读数
        status: {
          notIn: ['failed', 'archived']
        }
      }
    });

    const completedSubtasks = subtasks.filter(t => t.status === 'completed');
    const inProgressSubtasks = subtasks.filter(t => t.status === 'in_progress');
    const todoSubtasks = subtasks.filter(t => t.status === 'todo');

    const totalEstimatedMinutes = subtasks.reduce((sum, t) => sum + (t.estimatedMinutes || 0), 0);
    // 与 /users/me/sessions、学习状态页统一口径：只排除被回收重开的 superseded（无真实进展），
    // discarded（用户「重新开始」的旧会话）计入真实学习时长
    const sessions = await prisma.teaching_sessions.findMany({
      where: { userId, status: { notIn: ['superseded'] } },
      select: {
        id: true,
        duration: true,
        startTime: true,
        endTime: true,
        status: true,
        updatedAt: true,
      },
    });
    /* 只有「没有 duration 列」的会话才需要按活跃时长估算（normalize 第 3 档）。
       之前把全部会话的 messages/teachingState 两个大列都读出来再水合，全表统计为此多读
       一大批正文。现在只对少量待估会话补水合消息 + teachingState；旧列仅在侧表无行时兜底。 */
    const needEstimateIds = sessions
      .filter((session) => !(Number(session.duration) > 0))
      .map((session) => session.id);
    const [messagesById, estimateRows] = needEstimateIds.length
      ? await Promise.all([
          loadTeachingMessagesForIds(needEstimateIds),
          prisma.teaching_sessions.findMany({
            where: { id: { in: needEstimateIds } },
            select: { id: true, messages: true, teachingState: true },
          }),
        ])
      : [new Map<string, unknown>(), [] as Array<{ id: string; messages: string | null; teachingState: string | null }>];
    const estimateById = new Map(estimateRows.map((row) => [row.id, row]));
    const hydrated = sessions.map((session) => {
      if (Number(session.duration) > 0) return session;
      const legacy = estimateById.get(session.id);
      return {
        ...session,
        messages: messagesById.get(session.id) ?? legacy?.messages ?? [],
        teachingState: legacy?.teachingState ?? null,
      };
    });
    const sessionMinutes = hydrated.map((session) => normalizeSessionDurationMinutes(session));
    const totalMinutes = sessionMinutes.reduce((sum, minutes) => sum + minutes, 0);
    // 学习日只算有时长的会话：无学生回合的空会话不再凭 startTime 占一天（2026-12-02）
    const activeLearningDays = new Set(
      hydrated
        .filter((_, index) => sessionMinutes[index] > 0)
        .map((session) => dayKeyOf(session.startTime))
    ).size;
    const avgDailyMinutes = activeLearningDays > 0
      ? Number((totalMinutes / activeLearningDays).toFixed(1))
      : 0;

    // 获取学习状态指标
    const currentState = await stateTrackingService.getCurrentStateDisplay(userId);
    const suggestion = currentState ? stateTrackingService.generateDisplaySuggestion(currentState) : null;
    const displayState = currentState || null;

    return {
      user: {
        id: user.id,
        name: user.name,
        xp: user.xp,
        level: Math.floor(Math.sqrt(user.xp / 100)) + 1
      },
      subtasks: {
        total: subtasks.length,
        completed: completedSubtasks.length,
        inProgress: inProgressSubtasks.length,
        todo: todoSubtasks.length
      },
      tasks: {
        total: subtasks.length,
        completed: completedSubtasks.length,
        inProgress: inProgressSubtasks.length,
        todo: todoSubtasks.length,
        completionRate: subtasks.length > 0 ? Number((completedSubtasks.length / subtasks.length * 100).toFixed(1)) : 0
      },
      paths: {
        total: totalPaths
      },
      time: {
        totalMinutes,
        totalCompleted: totalMinutes,
        totalEstimated: totalEstimatedMinutes,
        activeLearningDays,
        avgDailyMinutes,
        progress: subtasks.length > 0 ? Number((completedSubtasks.length / subtasks.length * 100).toFixed(1)) : 0,
        completionRate: subtasks.length > 0 ? (completedSubtasks.length / subtasks.length * 100).toFixed(1) : '0'
      },
      state: displayState,
      suggestion
    };
  } catch (error) {
    logger.error('获取学习统计失败:', error);
    throw error;
  }
}
