import prisma from '../../../config/database';
import { logger } from '../../../utils/logger';
import { registerBackgroundJobHandler, type BackgroundJobHandler } from '../background-job.worker';
import {
  runWithBackgroundJobContext,
  type BackgroundJobTraceContext,
} from '../background-job.context';
import { enrichLearningPathWithAnderson } from '../../learning/generation/stage-enrichment';
import { buildPreviousStageOutcome } from '../../learning/generation/progressive-design';
import type { GeneratePathData } from '../../learning/learning.types';

/**
 * 学习路径域的后台任务 handler（Phase 2.4）。
 *
 * 每个 handler 只做两件事：还原入队时落库的追踪上下文 → 调用原业务函数。
 * 业务异常一律向上抛，由 worker 按 attempts 指数退避重试并最终落 failed；
 * 这里不吞异常、不写空 catch。
 */

export const PATH_ENRICHMENT_JOB_TYPES = [
  'learning.path.stage-enrichment',
  'learning.path.stage-enrichment-retry',
  'learning.path.stage-enrichment-append',
] as const;

export const STAGE_DESIGN_NEXT_JOB_TYPE = 'learning.path.stage-design-next';

/** 阶段设计入队载荷：只放可序列化字段（Date 以 ISO 字符串落库，执行时还原）。 */
export interface PathEnrichmentJobData {
  userId: string;
  description: string;
  subject?: string;
  deadline?: string | null;
  deadlineText?: string;
  sourceConversationId?: string;
  generationRunId?: string;
  userProfile?: GeneratePathData['userProfile'];
}

export interface PathEnrichmentJobOptions {
  appendOnly?: boolean;
  progressive?: boolean;
  restrictMilestoneIds?: string[];
  allowCompleted?: boolean;
}

export interface PathEnrichmentJobPayload {
  pathId: string;
  runId: string;
  data: PathEnrichmentJobData;
  analysis?: unknown;
  options?: PathEnrichmentJobOptions;
  context?: BackgroundJobTraceContext;
}

export interface StageDesignNextJobPayload {
  pathId: string;
  userId: string;
  nextMilestoneId: string;
  nextStageNumber: number;
  previousStageNumber: number;
  context?: BackgroundJobTraceContext;
}

/** 从落库载荷还原 `GeneratePathData`（deadline 由 ISO 字符串还原为 Date）。 */
export function rehydratePathEnrichmentData(data: PathEnrichmentJobData): GeneratePathData {
  return {
    userId: data.userId,
    description: data.description,
    subject: data.subject,
    deadline: data.deadline ? new Date(data.deadline) : undefined,
    deadlineText: data.deadlineText,
    sourceConversationId: data.sourceConversationId,
    generationRunId: data.generationRunId,
    userProfile: data.userProfile || {},
  };
}

const handlePathEnrichment: BackgroundJobHandler<PathEnrichmentJobPayload> = async (
  payload,
  job
) => {
  const startedAt = Date.now();
  logger.info('[background-jobs] 开始路径阶段设计', {
    jobId: job.jobId,
    jobType: job.jobType,
    attempt: job.attempts,
    pathId: payload.pathId,
    runId: payload.runId,
    userId: payload.data?.userId,
  });
  await runWithBackgroundJobContext(payload.context, () =>
    enrichLearningPathWithAnderson(
      payload.pathId,
      payload.runId,
      rehydratePathEnrichmentData(payload.data),
      payload.analysis ?? null,
      payload.options || {}
    )
  );
  logger.info('[background-jobs] 路径阶段设计完成', {
    jobId: job.jobId,
    jobType: job.jobType,
    pathId: payload.pathId,
    runId: payload.runId,
    durationMs: Date.now() - startedAt,
  });
};

const handleStageDesignNext: BackgroundJobHandler<StageDesignNextJobPayload> = async (
  payload,
  job
) => {
  const { pathId, userId, nextMilestoneId, nextStageNumber, previousStageNumber } = payload;
  await runWithBackgroundJobContext(payload.context, async () => {
    const previousStageOutcome = await buildPreviousStageOutcome(
      pathId,
      userId,
      previousStageNumber
    );
    const { createAndClaimGenerationRun, updatePathGenerationStatus } = await import(
      '../../learning/generation/run-lifecycle'
    );
    const { enrichLearningPathWithAnderson: enrich } = await import(
      '../../learning/generation/stage-enrichment'
    );
    const path = await prisma.learning_paths.findUnique({
      where: { id: pathId },
      select: {
        description: true,
        title: true,
        name: true,
        subject: true,
        userId: true,
        activeGenerationRunId: true,
      },
    });
    if (!path) {
      logger.warn('[background-jobs] 下一阶段设计跳过：路径不存在', { jobId: job.jobId, pathId });
      return;
    }
    const run = await createAndClaimGenerationRun(
      pathId,
      'stageDesign',
      'stageDesign',
      1,
      'append-tasks',
      path.activeGenerationRunId,
      { milestoneIds: [nextMilestoneId] }
    );
    await updatePathGenerationStatus(
      pathId,
      {
        stageDesign: 'processing',
        lastError: null,
        updatedAt: new Date().toISOString(),
      },
      run.id
    );
    await enrich(
      pathId,
      run.id,
      {
        userId,
        description: path.description || path.title || path.name || '个性化学习路径',
        subject: path.subject || undefined,
        generationRunId: run.id,
        userProfile: {},
      },
      null,
      {
        appendOnly: true,
        progressive: true,
        restrictMilestoneIds: [nextMilestoneId],
        previousStageOutcome,
      }
    );
  });
  logger.info('[background-jobs] 下一阶段设计完成', {
    jobId: job.jobId,
    pathId,
    userId,
    nextStageNumber,
  });
};

/** 由 bootstrap 调用；未注册时 worker 对对应 jobType 直接落 failed（宁可显式失败）。 */
export function registerLearningPathBackgroundJobHandlers(): void {
  for (const jobType of PATH_ENRICHMENT_JOB_TYPES) {
    registerBackgroundJobHandler(jobType, handlePathEnrichment);
  }
  registerBackgroundJobHandler(STAGE_DESIGN_NEXT_JOB_TYPE, handleStageDesignNext);
}
