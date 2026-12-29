import prisma from '../../../config/database';
import { logger } from '../../../utils/logger';
import { registerBackgroundJobHandler, type BackgroundJobHandler } from '../background-job.worker';
import { NonRetryableBackgroundJobError } from '../background-job.service';
import {
  runWithBackgroundJobContext,
  type BackgroundJobTraceContext,
} from '../background-job.context';
import type { GeneratePathData } from '../../learning/learning.types';
import type { PreviousStageOutcome } from '../../learning/generation/progressive-design';
import type { enrichLearningPathWithAnderson as EnrichLearningPathWithAnderson } from '../../learning/generation/stage-enrichment';
import type { buildPreviousStageOutcome as BuildPreviousStageOutcome } from '../../learning/generation/progressive-design';
import type { createAndClaimGenerationRun as CreateAndClaimGenerationRun, resetGenerationRunFenceForRetry as ResetGenerationRunFenceForRetry, updatePathGenerationStatus as UpdatePathGenerationStatus } from '../../learning/generation/run-lifecycle';
import { getJobDependency } from '../../../core/followup-job-actions';
import {
  attachJobAbortSignal,
  isJobAbortError,
  isJobSignalAborted,
  throwIfJobSignalAborted,
} from '../../../core/job-abort';

/** 取 bootstrap 组合根注入的领域依赖（未安装即抛错；workers 在 bootstrap 安装后才启动）。 */
function requireJobDependency<T extends (...args: never[]) => unknown>(name: string): T {
  const dependency = getJobDependency(name);
  if (!dependency) throw new Error(`JOB_DEPENDENCY_NOT_INSTALLED:${name}`);
  return dependency as unknown as T;
}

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
  /** 渐进 Stage 2+ 设计输入：上一阶段学习者信号（append 自愈通道与 stage-design-next 共用）。 */
  previousStageOutcome?: PreviousStageOutcome | null;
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

/**
 * P0-2 rethrow 之后，确定性/幂等终止错误不该再空转 5 次退避重试：
 * 例如重复 job 到达时目标阶段已被填满（PATH_APPEND_NO_EMPTY_STAGE）或路径已无阶段可设计；
 * 这类错误重试只会重复同一失败。交由 worker 直接落 failed（不重试）；下次同幂等键入队会复活 failed 行。
 * 注意：不要包含 PATH_STAGE_DESIGN_EMPTY_TASKS / LLM 失败等需要重试的错误。
 */
const DETERMINISTIC_ENRICHMENT_TERMINATION_CODES = [
  'PATH_APPEND_NO_EMPTY_STAGE',
  'PATH_STAGE_DESIGN_HAS_NO_STAGES',
  'PATH_ENRICHMENT_TARGET_NOT_FOUND',
] as const;

function isDeterministicEnrichmentTermination(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return DETERMINISTIC_ENRICHMENT_TERMINATION_CODES.some(
    (code) => message === code || message.startsWith(`${code}:`),
  );
}

/** 统一封装 enrich 调用：确定性终止错误包成 NonRetryableBackgroundJobError，其余原样抛给 worker 退避重试。 */
async function runEnrichmentJob(
  label: string,
  jobId: string,
  fn: () => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  throwIfJobSignalAborted(signal);
  try {
    await fn();
    throwIfJobSignalAborted(signal);
  } catch (error) {
    if (isJobSignalAborted(signal) || isJobAbortError(error)) throw error;
    if (isDeterministicEnrichmentTermination(error)) {
      logger.warn(`[background-jobs] ${label} 遇到确定性终止错误，不再重试`, {
        jobId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw new NonRetryableBackgroundJobError(error);
    }
    throw error;
  }
}

/**
 * 阶段设计成功后补刷一次状态评审。
 *
 * review 是 LLM 评审产物，不在快照失效白名单里；阶段 2 结束、阶段 3 任务尚未生成的
 * 窗口里若已经刷过 review，会留下「5/5 完成」和旧 kp-carryover。等阶段任务落库后
 * 再入队一次，让 review 的进度、insights 与补生成的阶段对齐。失败只记日志，不阻断。
 */
async function refreshStateReviewAfterStageDesign(userId: string | null | undefined, pathId: string, jobId: string): Promise<void> {
  if (!userId) return;
  try {
    const refreshInBackground = requireJobDependency<(...args: [string, string]) => void>('learnerStateReview.refreshInBackground');
    refreshInBackground(userId, pathId);
  } catch (error) {
    logger.warn('[background-jobs] 阶段设计完成后状态评审刷新入队失败（fail-open）', {
      jobId,
      pathId,
      userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const handlePathEnrichment: BackgroundJobHandler<PathEnrichmentJobPayload> = async (
  payload,
  job
) => {
  const startedAt = Date.now();
  throwIfJobSignalAborted(job.signal);
  logger.info('[background-jobs] 开始路径阶段设计', {
    jobId: job.jobId,
    jobType: job.jobType,
    attempt: job.attempts,
    pathId: payload.pathId,
    runId: payload.runId,
    userId: payload.data?.userId,
  });
  // U1（P0-2）：enrich 失败现在会 rethrow，worker 会按 attempts 重试同一 job/run；
  // 但首轮失败已把 run 写成 failed 终态（并被 active 指针保留），直接重跑会在
  // getActiveGenerationRun/assertGenerationRunFence 处被 GENERATION_RUN_FENCED 拦死。
  // 重试前先复用既有的围栏复位（仅当路径仍指向本 run，或指针已被清空时才复位；
  // 已被新 run 接管则不复位，让本次按迟到失败正常退出）。
  if (job.attempts > 1) {
    const path = await prisma.learning_paths.findUnique({
      where: { id: payload.pathId },
      select: { activeGenerationRunId: true },
    });
    const takenOverByNewRun = !!path?.activeGenerationRunId && path.activeGenerationRunId !== payload.runId;
    if (path && !takenOverByNewRun) {
      throwIfJobSignalAborted(job.signal);
      const resetGenerationRunFenceForRetry = requireJobDependency<typeof ResetGenerationRunFenceForRetry>('learningPath.resetGenerationRunFenceForRetry');
      const resetOk = await resetGenerationRunFenceForRetry(payload.pathId, payload.runId);
      if (!resetOk) {
        // 复位事务失败（SQLite busy 等）不能继续 enrich：那会读到 failed run，被
        // GENERATION_RUN_FENCED 当迟到任务静默 return，worker 把 job 标 completed，重试丢失。
        logger.warn('[background-jobs] 阶段设计重试围栏复位失败，交回队列退避重试', {
          jobId: job.jobId,
          jobType: job.jobType,
          attempt: job.attempts,
          pathId: payload.pathId,
          runId: payload.runId,
        });
        throw new Error(`GENERATION_RUN_FENCE_RESET_FAILED:${payload.runId}`);
      }
    }
  }
  throwIfJobSignalAborted(job.signal);
  await runEnrichmentJob('阶段任务设计', job.jobId, () =>
    runWithBackgroundJobContext(payload.context, async () => {
      attachJobAbortSignal(job.signal);
      throwIfJobSignalAborted(job.signal);
      await requireJobDependency<typeof EnrichLearningPathWithAnderson>('learningPath.enrich')(
        payload.pathId,
        payload.runId,
        rehydratePathEnrichmentData(payload.data),
        payload.analysis ?? null,
        payload.options || {}
      );
      throwIfJobSignalAborted(job.signal);
    }),
    job.signal
  );
  throwIfJobSignalAborted(job.signal);
  await refreshStateReviewAfterStageDesign(payload.data?.userId, payload.pathId, job.jobId);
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
  throwIfJobSignalAborted(job.signal);
  await runWithBackgroundJobContext(payload.context, async () => {
    attachJobAbortSignal(job.signal);
    throwIfJobSignalAborted(job.signal);
    const previousStageOutcome = await requireJobDependency<typeof BuildPreviousStageOutcome>('learningPath.buildPreviousStageOutcome')(
      pathId,
      userId,
      previousStageNumber
    );
    throwIfJobSignalAborted(job.signal);
    const createAndClaimGenerationRun = requireJobDependency<typeof CreateAndClaimGenerationRun>('learningPath.createAndClaimGenerationRun');
    const updatePathGenerationStatus = requireJobDependency<typeof UpdatePathGenerationStatus>('learningPath.updatePathGenerationStatus');
    const enrich = requireJobDependency<typeof EnrichLearningPathWithAnderson>('learningPath.enrich');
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
    throwIfJobSignalAborted(job.signal);
    const run = await createAndClaimGenerationRun(
      pathId,
      'stageDesign',
      'stageDesign',
      1,
      'append-tasks',
      path.activeGenerationRunId,
      { milestoneIds: [nextMilestoneId] }
    );
    throwIfJobSignalAborted(job.signal);
    await updatePathGenerationStatus(
      pathId,
      {
        stageDesign: 'processing',
        lastError: null,
        updatedAt: new Date().toISOString(),
      },
      run.id
    );
    throwIfJobSignalAborted(job.signal);
    await runEnrichmentJob('下一阶段设计', job.jobId, () =>
      enrich(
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
      ),
      job.signal
    );
  });
  throwIfJobSignalAborted(job.signal);
  await refreshStateReviewAfterStageDesign(userId, pathId, job.jobId);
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
