import { logger } from '../utils/logger';
import {
  NonRetryableBackgroundJobError,
} from '../services/jobs/background-job.service';
import { runWithBackgroundJobContext } from '../services/jobs/background-job.context';
import {
  registerBackgroundJobHandler,
  type BackgroundJobHandler,
} from '../services/jobs/background-job.worker';
import { resetGenerationRunFenceForRetry } from '../services/learning/generation/run-lifecycle';
import { markActiveGenerationFailed } from '../services/learning/generation/path-generation.core';
import { pathCoordinator, isProviderTransientPathError } from './path.coordinator';
import {
  PATH_ASYNC_GENERATION_JOB_TYPE,
  PATH_GOAL_GENERATION_JOB_TYPE,
  type QueuedPathGenerationPayload,
} from './path-generation.queue';

/**
 * 路径生成后台任务 handler（Phase 2.4）。
 *
 * 与阶段富化 handler 的差别：路径主结构生成有自己的失败语义——
 *   1. 只有上游瞬态错误才值得重试（goal 链路），其余失败必须立刻收敛为终态；
 *   2. 终态失败要按可序列化的 `failureAction` 把路径/run 落 failed
 *      （迁移前是调用方传入的 `onError` 闭包）。
 * 因此这里显式判断「是否最后一次 / 是否瞬态」，不可重试时抛
 * `NonRetryableBackgroundJobError` 让 worker 跳过退避。
 */

const handleQueuedPathGeneration: BackgroundJobHandler<QueuedPathGenerationPayload> = async (
  payload,
  job
) => {
  const startedAt = Date.now();
  const action = payload.failureAction ?? null;
  logger.info('[background-jobs] 开始路径生成', {
    jobId: job.jobId,
    jobType: job.jobType,
    kind: payload.kind,
    attempt: job.attempts,
    maxAttempts: job.maxAttempts,
    pathId: action?.pathId,
    runId: action?.runId ?? payload.generationRunId,
  });

  try {
    // 首次尝试若已把 run 写成 failed 终态，重试会在 normalize 的围栏处被拦死；
    // 复位只针对同一 run/path，且仅在重试时执行（首次不需要、也不该改动状态）。
    if (job.attempts > 1 && action) {
      await resetGenerationRunFenceForRetry(action.pathId, action.runId);
    }
    await runWithBackgroundJobContext(payload.context, () =>
      pathCoordinator.executeQueuedPathGeneration(payload)
    );
    logger.info('[background-jobs] 路径生成完成', {
      jobId: job.jobId,
      jobType: job.jobType,
      kind: payload.kind,
      pathId: action?.pathId,
      runId: action?.runId ?? payload.generationRunId,
      durationMs: Date.now() - startedAt,
    });
  } catch (error) {
    const retryable = payload.retryTransientOnly
      && job.attempts < job.maxAttempts
      && isProviderTransientPathError(error);
    if (retryable) {
      logger.warn('[background-jobs] 路径生成遇上游瞬态失败，等待队列重试', {
        jobId: job.jobId,
        kind: payload.kind,
        attempt: job.attempts,
        maxAttempts: job.maxAttempts,
        pathId: action?.pathId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }

    logger.error('[background-jobs] 路径生成失败且不再重试', {
      jobId: job.jobId,
      jobType: job.jobType,
      kind: payload.kind,
      attempt: job.attempts,
      pathId: action?.pathId,
      runId: action?.runId,
      error: error instanceof Error ? error.message : String(error),
    });
    if (action?.type === 'markActiveGenerationFailed') {
      try {
        await markActiveGenerationFailed(action.pathId, error, action.runId);
      } catch (markError) {
        logger.error('[background-jobs] 标记路径生成失败时出错', {
          jobId: job.jobId,
          pathId: action.pathId,
          runId: action.runId,
          error: markError instanceof Error ? markError.message : String(markError),
        });
      }
    }
    throw new NonRetryableBackgroundJobError(error);
  }
};

/** 由 bootstrap 调用；未注册时 worker 对对应 jobType 直接落 failed（宁可显式失败）。 */
export function registerPathGenerationBackgroundJobHandlers(): void {
  registerBackgroundJobHandler(PATH_GOAL_GENERATION_JOB_TYPE, handleQueuedPathGeneration);
  registerBackgroundJobHandler(PATH_ASYNC_GENERATION_JOB_TYPE, handleQueuedPathGeneration);
}
