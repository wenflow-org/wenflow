import { logger } from '../../../utils/logger';
import { enqueueBackgroundJob } from '../../jobs/background-job.service';
import { captureBackgroundJobContext, runWithBackgroundJobContext } from '../../jobs/background-job.context';
import type { BackgroundJobTraceContext } from '../../jobs/background-job.context';
import { registerBackgroundJobHandler, type BackgroundJobHandler } from '../../jobs/background-job.worker';
import { LEARNING_PATH_CORE_RECOVERY_JOB_TYPE } from '../../jobs/background-job.constants';
import type { GeneratePathData } from '../learning.types';

/**
 * 过期 core 生成运行自动重启（Phase 2.4 收尾）。
 *
 * 迁移前是进程内 runBackgroundTask：`recoverStaleGeneratingPaths` 扫到可恢复的过期 run 后，
 * 新建 replacement run，再把这个重试丢进进程内存；若重启/崩溃，replacement 就成了新孤儿。
 * 迁入主泳道后，replacement 的输入快照随行落库，重启后仍会执行。
 */

export interface CoreRecoveryJobPayload {
  pathId: string;
  runId: string;
  /** GeneratePathData 的 JSON 形式：Date 字段以 ISO 字符串落库 */
  input: Omit<GeneratePathData, 'deadline'> & { deadline?: string | null };
  context?: BackgroundJobTraceContext;
}

export function rehydrateCoreRecoveryInput(
  input: CoreRecoveryJobPayload['input']
): GeneratePathData {
  const { deadline, ...rest } = input;
  return {
    ...rest,
    deadline: deadline ? new Date(deadline) : undefined,
  };
}

export function enqueueCoreRecoveryJob(input: {
  pathId: string;
  runId: string;
  data: GeneratePathData;
  contextOverride?: Record<string, unknown>;
}) {
  const { deadline, ...rest } = input.data;
  return enqueueBackgroundJob({
    jobType: LEARNING_PATH_CORE_RECOVERY_JOB_TYPE,
    payload: {
      pathId: input.pathId,
      runId: input.runId,
      input: {
        ...rest,
        deadline: deadline ? deadline.toISOString() : undefined,
      },
      context: captureBackgroundJobContext({
        ...(input.contextOverride || {}),
        pathId: input.pathId,
      }),
    } as CoreRecoveryJobPayload,
    dedupeKey: `${LEARNING_PATH_CORE_RECOVERY_JOB_TYPE}:${input.runId}`,
    maxAttempts: 1,
  });
}

export const handleCoreRecoveryJob: BackgroundJobHandler<CoreRecoveryJobPayload> = async (payload) => {
  await runWithBackgroundJobContext(payload.context, async () => {
    try {
      const { default: learningService } = await import('../learning.service');
      await learningService.generateLearningPath(rehydrateCoreRecoveryInput(payload.input));
    } catch (error) {
      logger.warn('[background-jobs] 核心路径自动恢复失败', {
        pathId: payload.pathId,
        runId: payload.runId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  });
};

export function registerCoreRecoveryBackgroundJobHandlers(): void {
  registerBackgroundJobHandler(LEARNING_PATH_CORE_RECOVERY_JOB_TYPE, handleCoreRecoveryJob);
}