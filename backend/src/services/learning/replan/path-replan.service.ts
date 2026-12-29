/**
 * 路径重规划域（架构审计 §5 行动 #2：learning.service.ts 按领域拆分——重规划域）
 *
 * 职责：单阶段重排（redesignMilestoneTasks）、多阶段重排（resolveDownstreamReplanTargets →
 * redesignMilestoneRange → executeDownstreamReplan 后台执行体）与对外的 requestPathReplan
 * 入口（预览/确认/冻结已完成任务）。行为与拆分前 learning.service 同名方法逐一等价。
 */
import prisma from '../../../config/database';
import { withTransaction } from '../../../utils/with-transaction';
import { logger } from '../../../utils/logger';
import { assertGenerationRunFence } from '../path-generation-status';
import {
  assertPathMutationSafe,
  buildPathReplanSnapshot,
  createPathVersioningUnsupportedError,
  isPathMutationConflictError,
  PathMutationConflictError,
} from '../path-mutation-safety';
import {
  parsePathPromptTemplate,
} from '../learning.helpers';
import {
  appendReplanSnapshot,
  buildReplanContentSnapshot,
  buildRollbackPlan,
  latestReplanSnapshot,
  readReplanSnapshots,
  restoreSidecarsOnTemplate,
} from './path-replan-snapshot';
import { materializeReplanConceptGraph } from './path-replan.kc-sync';
import type { PathReplanRequest } from '../learning.types';
import { createDomainEvent } from '../../../events/contracts';
import { enqueueDomainEvent } from '../../../events/outbox.repository';
import { learnerSnapshotRefreshService } from '../../learner/LearnerSnapshotRefreshService';
import { dashboardGuidanceSnapshotService } from '../../learner/DashboardGuidanceSnapshotService';
import { learnerProjectionService } from '../../learner/LearnerProjectionService';
import { enqueueBackgroundJob } from '../../jobs/background-job.service';
import { captureBackgroundJobContext, runWithBackgroundJobContext } from '../../jobs/background-job.context';
import type { BackgroundJobTraceContext } from '../../jobs/background-job.context';
import { registerBackgroundJobHandler, type BackgroundJobHandler } from '../../jobs/background-job.worker';
import { LEARNING_PATH_DOWNSTREAM_REPLAN_JOB_TYPE } from '../../jobs/background-job.constants';
import {
  createAndClaimGenerationRun,
  failGenerationRun,
  heartbeatGenerationRun,
  restorePathAfterMutationConflict,
  restorePathStatusAfterRunSettled,
  startGenerationHeartbeat,
  updatePathGenerationStatus,
} from '../generation/run-lifecycle';

import {
  PathReplanNoTargetStageError,
  resolveStageReplanTarget,
  redesignMilestoneTasks,
} from './path-replan.redesign';
import type { LearnerReplanProjection } from '../../../agents/profile-learner-model-agent/types';

interface ReplanSubtaskRow {
  id: string;
  status: string;
  updatedAt: Date;
  [key: string]: unknown;
}

interface ReplanMilestoneRow {
  id: string;
  stageNumber: number;
  status: string;
  title?: string;
  updatedAt?: Date;
  subtasks?: ReplanSubtaskRow[];
  [key: string]: unknown;
}

interface ReplanPathRow {
  id: string;
  estimatedHours?: number | null;
  milestones?: ReplanMilestoneRow[] | null;
  [key: string]: unknown;
}

interface ReplanProjectionSummary {
  currentMilestoneTitle: string;
  stableConcepts: string[];
  fragileConcepts: string[];
  strugglingConcepts: string[];
  prerequisiteGaps: string[];
  freezeCompletedTaskIds: string[];
  downstreamRange?: boolean;
}

type ReplanProjectionPayload = Partial<LearnerReplanProjection> & {
  summary?: ReplanProjectionSummary;
};

interface DownstreamReplanContext {
  pathId: string;
  userId: string;
  fromStageNumber: number;
  stageCount: number;
  data: PathReplanRequest;
  learnerReplanProjection: ReplanProjectionPayload | null;
  runId: string;
}

/** durable payload：只放可序列化字段（DownstreamReplanContext + 追踪上下文）。 */
interface DownstreamReplanJobPayload extends DownstreamReplanContext {
  context?: BackgroundJobTraceContext;
}

/** 多阶段重排入队（迁移前是进程内 runBackgroundTask：重启后重排丢失、run 卡在半程）。 */
function enqueueDownstreamReplanJob(rangeContext: DownstreamReplanContext) {
  return enqueueBackgroundJob({
    jobType: LEARNING_PATH_DOWNSTREAM_REPLAN_JOB_TYPE,
    payload: {
      ...rangeContext,
      context: captureBackgroundJobContext({
        userId: rangeContext.userId,
        pathId: rangeContext.pathId,
        sessionId: undefined,
      }),
    } as DownstreamReplanJobPayload,
    dedupeKey: `${LEARNING_PATH_DOWNSTREAM_REPLAN_JOB_TYPE}:${rangeContext.runId}`,
    maxAttempts: 1,
  });
}

const handleDownstreamReplanJob: BackgroundJobHandler<DownstreamReplanJobPayload> = async (payload) => {
  const { context, ...rangeContext } = payload;
  await runWithBackgroundJobContext(context, () => executeDownstreamReplan(rangeContext));
};

export function registerDownstreamReplanBackgroundJobHandlers(): void {
  registerBackgroundJobHandler(LEARNING_PATH_DOWNSTREAM_REPLAN_JOB_TYPE, handleDownstreamReplanJob);
}

function resolveIgnoreCompletedScope(
  evidence: PathReplanRequest['evidence']
): { ignoreCompletedSessionIds?: string[] } {
  const raw: unknown = evidence?.clearedSessionIds;
  return Array.isArray(raw) && raw.length > 0
    ? { ignoreCompletedSessionIds: raw as string[] }
    : {};
}

export {
  PathReplanNoTargetStageError,
  REPLAN_TASK_RATIO,
  REPLAN_TASK_RATIO_DEFAULT,
  type ReplanTaskDraft,
  resolveReplanTaskRatio,
  resolveAdvisoryAction,
  resolveTaskAdjustability,
} from './path-replan.redesign';

function resolveDownstreamReplanTargets(
  path: ReplanPathRow,
  requestedFromStage?: number | null
): ReplanMilestoneRow[] {
  const sorted = [...(path.milestones || [])]
    .sort((a, b) => a.stageNumber - b.stageNumber);
  const active = sorted.find((m) => m.status !== 'completed');
  if (!active) return [];
  if (requestedFromStage !== undefined && requestedFromStage !== null) {
    const from = sorted.find((m) => m.stageNumber === requestedFromStage);
    if (!from) throw new Error('指定调整的起始阶段不存在');
    if (from.status === 'completed') throw new Error('指定调整的起始阶段已学完，请选择未开始学习的阶段');
    return sorted.filter((m) => m.stageNumber >= from.stageNumber && m.status !== 'completed');
  }
  // 缺省 = 当前活动阶段（含）
  return sorted.filter((m) => m.stageNumber >= active.stageNumber && m.status !== 'completed');
}

/** 多阶段重排驱动：串行逐阶段重设计任务，进度回写 heartbeat（前台轮询可见） */
async function redesignMilestoneRange(
  path: ReplanPathRow,
  milestones: ReplanMilestoneRow[],
  data: PathReplanRequest,
  learnerReplanProjection: ReplanProjectionPayload | null,
  runId: string
) {
  let redesignedStages = 0;
  let redesignedTaskCount = 0;
  let preservedCompletedTaskCount = 0;

  for (let index = 0; index < milestones.length; index += 1) {
    const milestone = milestones[index];
    // 每个阶段执行前重读该阶段最新状态（前一阶段的写入会更新其 updatedAt；自身仅受外部写影响）
    const freshMilestone = await prisma.milestones.findUnique({
      where: { id: milestone.id },
      include: { subtasks: { orderBy: { order: 'asc' } } }
    });
    if (!freshMilestone) throw new Error('调整目标阶段不存在');
    const result = await redesignMilestoneTasks(
      path,
      freshMilestone,
      { ...data, evidence: {
          ...(data.evidence || {}),
          downstreamRange: {
            fromStageNumber: milestones[0].stageNumber,
            total: milestones.length,
            index: index + 1,
          },
        } },
      learnerReplanProjection,
      runId,
      buildPathReplanSnapshot(freshMilestone),
      {
        skipFinalizeRun: true,
        eventRunTotal: milestones.length,
        // 内容快照只由首个阶段写入一次，覆盖整段范围（整段一份快照，回退一起回退）；
        // 后续阶段 skipContentSnapshot（快照已在首个阶段的事务里原子落库）
        contentSnapshotMilestones: index === 0 ? milestones : null,
        skipContentSnapshot: index !== 0,
      }
    );
    redesignedStages += 1;
    redesignedTaskCount += result.redesignedTaskCount;
    preservedCompletedTaskCount += result.preservedCompletedTaskCount;
    await heartbeatGenerationRun(
      path.id,
      runId,
      {
        totalItems: milestones.length,
        completedItems: redesignedStages,
        progress: Math.round((redesignedStages / milestones.length) * 100),
      }
    );
  }
  return { redesignedStages, redesignedTaskCount, preservedCompletedTaskCount };
}

/** 多阶段重排后台执行体：预检 → 逐阶段重设计 → 收尾 run（heartbeat 由 interval 维持） */
export async function executeDownstreamReplan(context: DownstreamReplanContext): Promise<void> {
  const { pathId, userId, fromStageNumber, stageCount, data, learnerReplanProjection, runId } = context;
  const stopHeartbeat = startGenerationHeartbeat(pathId, runId);
  try {
    // 执行期重读路径（请求期快照可能已被其它后台写触碰；以执行期一致状态为准）
    const freshPath = await prisma.learning_paths.findUnique({
      where: { id: pathId },
      include: { milestones: { include: { subtasks: true } } }
    });
    if (!freshPath) throw new Error('学习路径不存在');
    const milestones = resolveDownstreamReplanTargets(freshPath, fromStageNumber);
    if (milestones.length !== stageCount) {
      throw new PathMutationConflictError(
        '调整范围内阶段状态已变化，请刷新后重新调整',
        'PATH_REPLAN_RANGE_CHANGED'
      );
    }

    // 预检：无进行中任务/未结束课堂（提交期逐阶段各自乐观锁 claim + 安全检查）
    // 只读校验事务（无写入）：保留裸 $transaction 以维持只读快照语义，本轮不接入写入封装
    await prisma.$transaction(async (tx) => {
      await assertGenerationRunFence(tx, pathId, runId);
      await assertPathMutationSafe(tx, pathId, 'replan-stage', {
        milestoneIds: milestones.map((m) => m.id),
        ...resolveIgnoreCompletedScope(data.evidence)
      });
    });

    /* 回退快照兜底（2026-12-14 E2E 走查）：多阶段重排首阶段虽会在事务里追加快照，
       但后续阶段/其它后台写会整包重写 aiPromptTemplate，实测重排后快照丢失，
       「回退上次调整」永久不可用。这里在开跑前按当前库内状态生成一份快照，
       收尾事务里发现缺失就补写（已有同范围快照则跳过，避免重复）。 */
    const preReplanSnapshot = buildReplanContentSnapshot({
      pathId,
      milestones,
      reason: data.reason || null,
      triggerSource: data.triggerSource || null,
      mode: data.mode || 'overwrite',
      fromStageNumber,
      pathEstimatedHours: freshPath.estimatedHours ?? null,
      template: parsePathPromptTemplate(freshPath.aiPromptTemplate || null),
    });

    await redesignMilestoneRange(
      freshPath,
      milestones,
      data,
      learnerReplanProjection,
      runId
    );

    // 收尾：run 成功落库（阶段任务已逐阶段写入）
    await withTransaction(async (tx) => {
      await assertGenerationRunFence(tx, pathId, runId);
      const settledTemplate = parsePathPromptTemplate((await tx.learning_paths.findUnique({
        where: { id: pathId },
        select: { aiPromptTemplate: true },
      }))?.aiPromptTemplate || null);
      const priorIds = preReplanSnapshot.priorTaskIds.join(',');
      const alreadySnapshotted = readReplanSnapshots(settledTemplate)
        .some((snap) => snap.priorTaskIds.join(',') === priorIds);
      if (!alreadySnapshotted && preReplanSnapshot.milestones.length > 0) {
        await tx.learning_paths.update({
          where: { id: pathId },
          data: {
            aiPromptTemplate: JSON.stringify(appendReplanSnapshot(settledTemplate, preReplanSnapshot)),
            updatedAt: new Date(),
          },
        });
      }
      await tx.path_generation_runs.update({
        where: { id: runId },
        data: {
          status: 'succeeded',
          retryAllowed: false,
          totalItems: milestones.length,
          completedItems: milestones.length,
          progress: 100,
          heartbeatAt: new Date(),
          leaseExpiresAt: new Date(),
          finishedAt: new Date(),
          errorCode: null,
          errorMessage: null
        }
      });
      // #238：多阶段重排的成功收尾同样负责复位被抢占 core 留下的陈旧 'generating'。
      await restorePathStatusAfterRunSettled(tx, pathId, runId, 'active');
    });

    // P2-2：多阶段重排是在后台作业里异步改写各阶段任务的。请求入口的
    // refreshInBackground 发生在**入队前**（任务还没真正改），不能代表完成态；
    // 不补这一下，Dashboard 引导快照会停在重排前的旧路径上，直到下一次无关事件刷新。
    // 只在成功收尾后触发：失败/冲突走 catch（不误报已重排）。
    // 完成态必须避开请求期那次 'path-replanned' 的分钟桶去重键（同分钟完成会被复用成旧行），
    // 用 runId 派生唯一 dedupeId：同一重排 run 幂等，不同 run / 请求期不互相吞。
    dashboardGuidanceSnapshotService.refreshInBackground(userId, 'path-replanned', {
      dedupeId: `replan-complete:${runId}`,
    });
  } catch (error) {
    if (isPathMutationConflictError(error)) {
      await restorePathAfterMutationConflict(pathId, runId, error);
      throw error;
    }
    try {
      await updatePathGenerationStatus(pathId, {
        stageDesign: 'failed',
        lastError: error instanceof Error ? error.message : String(error),
        triggerSource: data.triggerSource || 'api',
        updatedAt: new Date().toISOString()
      }, runId);
      await failGenerationRun(
        pathId,
        runId,
        error,
        error instanceof Error && error.message.includes('EMPTY_TASKS')
          ? 'PATH_STAGE_DESIGN_ZERO_TASKS'
          : 'PATH_ENRICHMENT_FAILED',
        'stageDesign',
        // #238：失败收尾同样复位被抢占 core 留下的陈旧 'generating'（路径骨架仍可学）。
        'active'
      );
    } catch (fenceError) {
      if (!(fenceError instanceof Error) || fenceError.message !== 'GENERATION_RUN_FENCED') throw fenceError;
    }
    throw error;
  } finally {
    stopHeartbeat();
  }
}

export async function requestPathReplan(data: PathReplanRequest) {
  const requestedMode = data.mode || 'overwrite';
  const mode = requestedMode;
  const triggerSource = data.triggerSource || 'api';

  const path = await prisma.learning_paths.findUnique({
    where: { id: data.pathId },
    include: {
      milestones: {
        include: {
          subtasks: true
        }
      }
    }
  });

  if (!path) {
    throw new Error('学习路径不存在');
  }

  if (path.userId !== data.userId) {
    throw new Error('无权访问此学习路径');
  }

  if (requestedMode === 'new_version') {
    throw createPathVersioningUnsupportedError();
  }

  const completedTaskIds = path.milestones
    .flatMap((milestone) => milestone.subtasks || [])
    .filter((task) => task.status === 'completed')
    .map((task) => task.id);

  const learnerSnapshot = await learnerSnapshotRefreshService.refresh({
    userId: data.userId,
    pathId: data.pathId,
    scope: 'path',
  });
  const learnerReplanProjection = learnerProjectionService.toReplanProjection(learnerSnapshot);
  const replanSignal = learnerSnapshot.replanSignal;

  // #58：建议确认时客户端可能只传 evidence（老客户端不传阶段参数）。若建议本身就是
  // 「下一阶段」，按建议落点执行；不传时仍保持旧行为（当前活动阶段）——但绝不能一边
  // 文案写「下一阶段及后续」、一边改当前阶段。
  const advisory = (data.evidence && typeof data.evidence === 'object'
    ? (data.evidence as { advisory?: { scope?: unknown; targetStageNumber?: unknown } }).advisory
    : undefined);
  const advisoryTargetStage = Number(advisory?.targetStageNumber);
  const advisoryUsesStage = Number.isFinite(advisoryTargetStage) && advisoryTargetStage > 0;
  const explicitStage = data.stageNumber ?? (advisory?.scope === 'next_milestone' && advisoryUsesStage ? advisoryTargetStage : undefined);
  const explicitFromStage = data.fromStageNumber ?? (advisory?.scope === 'downstream_path' && advisoryUsesStage ? advisoryTargetStage : undefined);

  // 后续阶段重排（多阶段）：显式指定（或建议范围=后续阶段）时触发
  const downstreamTargets = explicitFromStage !== undefined && explicitFromStage !== null
    ? resolveDownstreamReplanTargets(path, explicitFromStage)
    : null;

  const targetMilestone = downstreamTargets && downstreamTargets.length > 0
    ? downstreamTargets[0]
    : resolveStageReplanTarget(path, explicitStage || null);
  const replanSnapshot = targetMilestone
    ? buildPathReplanSnapshot(targetMilestone as unknown as Parameters<typeof buildPathReplanSnapshot>[0])
    : null;

  if (!targetMilestone || !replanSnapshot) {
    if (data.previewOnly) {
      return {
        enabled: false,
        status: 'no-signal',
        signal: { shouldSuggest: false, recommendation: 'keep', rationale: '当前路径没有可重设计的阶段。' },
        request: {
          pathId: data.pathId,
          userId: data.userId,
          triggerSource,
          mode,
          requestedMode,
          stageNumber: null,
          fromStageNumber: data.fromStageNumber ?? null,
          reason: data.reason || '',
        },
      };
    }
    throw new PathReplanNoTargetStageError();
  }

  if (data.previewOnly || (replanSignal?.shouldSuggest && data.requireConfirmation !== false)) {
    // 预览模式：无论是否建议调整都返回诊断（keep 也展示「无需调整」），不执行
    // 常规模式：有建议且需确认时先返回 awaiting-confirmation
    return {
      enabled: false,
      status: replanSignal?.shouldSuggest || data.previewOnly
        ? 'awaiting-confirmation'
        : 'no-signal',
      signal: replanSignal,
      request: {
        pathId: data.pathId,
        userId: data.userId,
        triggerSource,
        mode,
        requestedMode,
        stageNumber: targetMilestone?.stageNumber || null,
        fromStageNumber: data.fromStageNumber ?? null,
        reason: data.reason || replanSignal?.rationale || '',
        evidence: {
          ...(data.evidence || {}),
          learnerReplanProjection,
          replanSignal,
        }
      }
    };
  }

  const currentMilestoneTitle = learnerReplanProjection?.path.currentPosition.milestoneTitle || '';
  const stableConcepts = learnerReplanProjection?.mastery.stableConcepts || [];
  const fragileConcepts = learnerReplanProjection?.mastery.fragileConcepts || [];
  const strugglingConcepts = learnerReplanProjection?.mastery.strugglingConcepts || [];
  const prerequisiteGaps = learnerReplanProjection?.risk.prerequisiteGaps?.map((item) => item.label) || [];

  // ---- 多阶段重排（后续阶段，保留已学）：后台执行，前台轮询 lifecycle ----
  if (downstreamTargets && downstreamTargets.length > 0) {
    const rangeMilestones = downstreamTargets;
    const rangeRun = await createAndClaimGenerationRun(
      data.pathId,
      'stageDesign',
      'stageDesign',
      rangeMilestones.length,
      'replan-stage',
      path.activeGenerationRunId,
      {
        milestoneIds: rangeMilestones.map((m) => m.id),
        ...resolveIgnoreCompletedScope(data.evidence)
      }
    );

    await updatePathGenerationStatus(data.pathId, {
      stageDesign: 'processing',
      lastError: null,
      triggerSource,
      updatedAt: new Date().toISOString()
    }, rangeRun.id);

    const rangeLearnerReplanProjection: ReplanProjectionPayload = {
      ...(learnerReplanProjection ?? {}),
      summary: {
        currentMilestoneTitle,
        stableConcepts,
        fragileConcepts,
        strugglingConcepts,
        prerequisiteGaps,
        freezeCompletedTaskIds: completedTaskIds,
        downstreamRange: true,
      },
    };
    const rangeContext: DownstreamReplanContext = {
      pathId: data.pathId,
      userId: data.userId,
      fromStageNumber: rangeMilestones[0].stageNumber,
      stageCount: rangeMilestones.length,
      data,
      learnerReplanProjection: rangeLearnerReplanProjection,
      runId: rangeRun.id,
    };
    try {
      await enqueueDownstreamReplanJob(rangeContext);
    } catch (error) {
      logger.error('[replan] 多阶段重排入队失败，立即标记 run 失败并复位路径状态', {
        pathId: data.pathId,
        runId: rangeRun.id,
        error: error instanceof Error ? error.message : String(error),
      });
      await failGenerationRun(
        data.pathId,
        rangeRun.id,
        error,
        'PATH_REPLAN_ENQUEUE_FAILED',
        'stageDesign',
        'active',
      ).catch((failErr) => {
        logger.error('[replan] 入队失败后 failGenerationRun 也失败（交给过期扫描回收）', {
          pathId: data.pathId,
          runId: rangeRun.id,
          error: failErr instanceof Error ? failErr.message : String(failErr),
        });
      });
      throw error;
    }

    dashboardGuidanceSnapshotService.refreshInBackground(data.userId, 'path-replanned');

    return {
      enabled: true,
      status: 'accepted',
      policy: {
        immutableLearned: true,
        freezeCompletedTaskIds: completedTaskIds,
        defaultMode: 'overwrite',
        downstream: {
          fromStageNumber: rangeMilestones[0].stageNumber,
          stageCount: rangeMilestones.length,
        }
      },
      request: {
        pathId: data.pathId,
        userId: data.userId,
        triggerSource,
        mode,
        requestedMode,
        stageNumber: rangeMilestones[0].stageNumber,
        fromStageNumber: rangeMilestones[0].stageNumber,
        reason: data.reason || '',
        evidence: {
          ...(data.evidence || {}),
          learnerReplanProjection,
          replanSignal,
          downstreamRange: {
            fromStageNumber: rangeMilestones[0].stageNumber,
            stageCount: rangeMilestones.length,
          },
        }
      },
      result: {
        pathId: data.pathId,
        runId: rangeRun.id,
        fromStageNumber: rangeMilestones[0].stageNumber,
        stageCount: rangeMilestones.length,
        mode,
        requestedMode,
      }
    };
  }

  // ---- 单阶段重排（当前活动阶段，原行为）----
  const run = await createAndClaimGenerationRun(
    data.pathId,
    'stageDesign',
    'stageDesign',
    1,
    'replan-stage',
    path.activeGenerationRunId,
    {
      milestoneId: targetMilestone.id,
      ...resolveIgnoreCompletedScope(data.evidence)
    }
  );
  const stopHeartbeat = startGenerationHeartbeat(data.pathId, run.id);
  let redesignResult;
  try {
    await updatePathGenerationStatus(data.pathId, {
      stageDesign: 'processing',
      lastError: null,
      triggerSource,
      updatedAt: new Date().toISOString()
    }, run.id);
    redesignResult = await redesignMilestoneTasks(path, targetMilestone, data, {
      ...learnerReplanProjection,
      summary: {
        currentMilestoneTitle,
        stableConcepts,
        fragileConcepts,
        strugglingConcepts,
        prerequisiteGaps,
        freezeCompletedTaskIds: completedTaskIds,
      }
    }, run.id, replanSnapshot, {
      // 单阶段重排：内容快照覆盖该阶段（回退用）
      contentSnapshotMilestones: [targetMilestone],
    });
  } catch (error) {
    if (isPathMutationConflictError(error)) {
      await restorePathAfterMutationConflict(data.pathId, run.id, error);
      throw error;
    }

    try {
      await updatePathGenerationStatus(data.pathId, {
        stageDesign: 'failed',
        lastError: error instanceof Error ? error.message : String(error),
        triggerSource,
        updatedAt: new Date().toISOString()
      }, run.id);
      await failGenerationRun(
        data.pathId,
        run.id,
        error,
        error instanceof Error && error.message.includes('EMPTY_TASKS')
          ? 'PATH_STAGE_DESIGN_ZERO_TASKS'
          : 'PATH_ENRICHMENT_FAILED',
        'stageDesign',
        // #238：失败收尾同样复位被抢占 core 留下的陈旧 'generating'（路径骨架仍可学）。
        'active'
      );
    } catch (fenceError) {
      if (!(fenceError instanceof Error) || fenceError.message !== 'GENERATION_RUN_FENCED') throw fenceError;
    }
    throw error;
  } finally {
    stopHeartbeat();
  }

  dashboardGuidanceSnapshotService.refreshInBackground(data.userId, 'path-replanned');

  return {
    enabled: true,
    status: 'redesigned-stage',
    policy: {
      immutableLearned: true,
      freezeCompletedTaskIds: completedTaskIds,
      defaultMode: 'overwrite'
    },
    request: {
      pathId: data.pathId,
      userId: data.userId,
      triggerSource,
      mode,
      requestedMode,
      stageNumber: targetMilestone.stageNumber,
      reason: data.reason || '',
      evidence: {
        ...(data.evidence || {}),
        learnerReplanProjection,
        replanSignal,
      }
    },
    result: {
      pathId: data.pathId,
      runId: run.id,
      redesignedStageNumber: redesignResult.redesignedStageNumber,
      redesignedTaskCount: redesignResult.redesignedTaskCount,
      preservedCompletedTaskCount: redesignResult.preservedCompletedTaskCount,
      mode,
      requestedMode,
    }
  };
}

/** 列出可回退的重排快照（最新在前，回退 UI 用） */
export async function listPathReplanSnapshots(data: { pathId: string; userId: string }) {
  const path = await prisma.learning_paths.findUnique({
    where: { id: data.pathId },
    select: { id: true, userId: true, aiPromptTemplate: true },
  });
  if (!path) throw new Error('学习路径不存在');
  if (path.userId !== data.userId) throw new Error('无权访问此学习路径');
  const snapshots = readReplanSnapshots(parsePathPromptTemplate(path.aiPromptTemplate || null));
  return snapshots.map((s) => ({
    id: s.id,
    createdAt: s.createdAt,
    reason: s.reason,
    triggerSource: s.triggerSource,
    mode: s.mode,
    fromStageNumber: s.fromStageNumber,
    stageNumbers: s.stageNumbers,
    taskCount: s.priorTaskIds.length,
  }));
}

/**
 * 回退到某次重排之前（2026-09-29 R8 / 用户拍板选项 B 轻量版）。
 *
 * 语义：删除重排新增的任务 → 按快照 id 还原任务原文与阶段元数据 → 路径总时重算。
 * 保护：① 有未结束课堂时 409（复用 assertPathMutationSafe）；② 已开始学习的任务不倒退进度；
 *       ③ 被回退的快照出栈（更早的快照仍可继续回退）。
 * 只动快照覆盖的阶段（重排本就只改一个范围）。
 */
export async function rollbackPathReplan(data: {
  pathId: string;
  userId: string;
  snapshotId?: string | null;
}) {
  const path = await prisma.learning_paths.findUnique({
    where: { id: data.pathId },
    include: { milestones: { include: { subtasks: { orderBy: { order: 'asc' } } } } },
  });
  if (!path) throw new Error('学习路径不存在');
  if (path.userId !== data.userId) throw new Error('无权访问此学习路径');

  const parsedTemplate = parsePathPromptTemplate(path.aiPromptTemplate || null);
  const snapshot = latestReplanSnapshot(parsedTemplate, data.snapshotId || null);
  if (!snapshot) {
    throw new PathMutationConflictError(
      '没有可回退的路径调整记录',
      'PATH_ROLLBACK_NO_SNAPSHOT'
    );
  }

  const plan = buildRollbackPlan(snapshot, path.milestones);
  const stageNumbers = new Set(snapshot.stageNumbers);
  const scopedMilestoneIds = path.milestones
    .filter((m) => stageNumbers.has(Number(m.stageNumber)))
    .map((m) => m.id);

  const result = await withTransaction(async (tx) => {
    // 未结束课堂保护：仅在真的要删除任务时校验（还原/更新既有任务不动课堂）
    if (plan.taskIdsToDelete.length > 0) {
      await assertPathMutationSafe(tx, path.id, 'replan-stage', { milestoneIds: scopedMilestoneIds });
    }

    let deleted = 0;
    if (plan.taskIdsToDelete.length > 0) {
      const del = await tx.subtasks.deleteMany({ where: { id: { in: plan.taskIdsToDelete } } });
      deleted = del.count;
    }

    // 还原/重建任务（按 id upsert：存在的更新原文，缺失的重建）
    let restored = 0;
    for (const task of plan.tasksToRestore) {
      const owner = snapshot.milestones.find((m) => m.subtasks.some((t) => t.id === task.id));
      if (!owner) continue;
      const payload = {
        milestoneId: owner.id,
        userId: path.userId,
        title: task.title,
        description: task.description,
        taskType: task.taskType,
        estimatedMinutes: task.estimatedMinutes,
        acceptanceCriteria: task.acceptanceCriteria,
        order: task.order,
        status: task.status,
        completedAt: task.completedAt ? new Date(task.completedAt) : null,
        rating: task.rating,
        feedback: task.feedback,
        cognitiveLoad: task.cognitiveLoad,
        cognitiveLevel: task.cognitiveLevel,
        coreConcept: task.coreConcept,
        linkedConceptId: task.linkedConceptId,
        linkedConceptName: task.linkedConceptName,
        conceptId: task.conceptId,
        knowledgeType: task.knowledgeType,
        displayLabel: task.displayLabel,
        transferable: task.transferable,
        learningObjectives: task.learningObjectives,
        annotationConfidence: task.annotationConfidence,
        updatedAt: new Date(),
      };
      const existing = await tx.subtasks.findUnique({ where: { id: task.id }, select: { id: true } });
      if (existing) {
        await tx.subtasks.update({ where: { id: task.id }, data: payload });
      } else {
        await tx.subtasks.create({ data: { id: task.id, ...payload } });
      }
      restored += 1;
    }

    // 阶段元数据回原值
    for (const m of plan.milestonesToRestore) {
      await tx.milestones.update({
        where: { id: m.id },
        data: {
          title: m.title,
          description: m.description,
          goal: m.goal,
          estimatedHours: m.estimatedHours,
          coreConceptId: m.coreConceptId,
          coreConceptName: m.coreConceptName,
          conceptId: m.conceptId,
          updatedAt: new Date(),
        },
      });
    }

    // 快照出栈：事务内重新读取最新 aiPromptTemplate 再合并，避免覆盖并发写入的无关字段
    const freshPath = await tx.learning_paths.findUnique({
      where: { id: path.id },
      select: { aiPromptTemplate: true },
    });
    const freshTemplate = parsePathPromptTemplate(freshPath?.aiPromptTemplate || null) || parsedTemplate;
    const restoredTemplate = restoreSidecarsOnTemplate(freshTemplate, snapshot, plan.taskIdsToDelete);
    const remaining = readReplanSnapshots(freshTemplate).filter((s) => s.id !== snapshot.id);
    await tx.learning_paths.update({
      where: { id: path.id },
      data: {
        aiPromptTemplate: JSON.stringify({ ...restoredTemplate, replanSnapshots: remaining }),
        ...(plan.pathEstimatedHoursAfter !== null ? { estimatedHours: plan.pathEstimatedHoursAfter } : {}),
        updatedAt: new Date(),
      },
    });

    await enqueueDomainEvent(tx, createDomainEvent({
      type: 'path:adjusted',
      aggregateType: 'path',
      aggregateId: path.id,
      userId: data.userId,
      source: 'learning-service',
      data: {
        pathId: path.id,
        rollbackFromSnapshotId: snapshot.id,
        deletedTaskCount: deleted,
        restoredTaskCount: restored,
        reason: 'replan-rollback',
      },
    }));

    return {
      deleted,
      restored,
      // D2-02：回退后的 kcAnnotation 交给事务后重物化概念图（materializePathGraph 会先清 path 级旧边），
      // 否则被回退设计物化到 concept_edges 的节点/边仍留在表里。
      restoredKcAnnotation: restoredTemplate.kcAnnotation && typeof restoredTemplate.kcAnnotation === 'object'
        ? restoredTemplate.kcAnnotation as Record<string, unknown>
        : null,
      cognitiveCore: (freshTemplate.cognitiveCore || freshTemplate.cognitiveDesign || null),
    };
  });

  if (result.restoredKcAnnotation) {
    await materializeReplanConceptGraph(
      {
        kcAnnotationForGraph: result.restoredKcAnnotation,
        cognitiveCore: result.cognitiveCore,
      } as unknown as Parameters<typeof materializeReplanConceptGraph>[0],
      {
        userId: data.userId,
        pathId: path.id,
        stageNumber: snapshot.fromStageNumber ?? snapshot.stageNumbers[0] ?? 1,
      }
    );
  }

  dashboardGuidanceSnapshotService.refreshInBackground(data.userId, 'path-replanned');

  return {
    enabled: true,
    status: 'rolled-back',
    snapshotId: snapshot.id,
    snapshotCreatedAt: snapshot.createdAt,
    fromStageNumber: snapshot.fromStageNumber,
    stageNumbers: snapshot.stageNumbers,
    deletedTaskCount: result.deleted,
    restoredTaskCount: result.restored,
    pathEstimatedHours: plan.pathEstimatedHoursAfter,
    warnings: plan.warnings,
  };
}
