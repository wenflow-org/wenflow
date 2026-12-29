import { logger } from '../../../utils/logger';
import { isVirtualLabEnabled } from '../../../config/virtual-lab';
import { runWithBackgroundJobContext } from '../background-job.context';
import {
  registerFollowupBackgroundJobHandler,
  type BackgroundJobHandler,
} from '../background-job.worker';
import {
  DASHBOARD_GUIDANCE_REFRESH_JOB_TYPE,
  LEARNER_SNAPSHOT_TASK_COMPLETED_JOB_TYPE,
  LESSON_PREP_NEXT_LESSON_JOB_TYPE,
  PROFILE_CONCEPT_CONSOLIDATE_JOB_TYPE,
  PROFILE_STATE_REVIEW_REFRESH_JOB_TYPE,
  RETENTION_PROBE_SCHEDULE_JOB_TYPE,
  STORY_CHAPTER_JOB_TYPE,
  PATH_FINAL_ALIGNMENT_REVIEW_JOB_TYPE,
  TRANSFER_EVIDENCE_RETRY_JOB_TYPE,
} from '../background-job.constants';
import type {
  DashboardGuidanceRefreshJobPayload,
  LearnerSnapshotTaskCompletedJobPayload,
  LessonPrepNextLessonJobPayload,
  ProfileConceptConsolidateJobPayload,
  ProfileStateReviewRefreshJobPayload,
  RetentionProbeScheduleJobPayload,
  StoryChapterJobPayload,
  PathFinalAlignmentReviewJobPayload,
  TransferEvidenceRetryJobPayload,
} from '../followup-tasks';
import { lessonPrepService } from '../../ai-teaching/lesson-prep.service';
import { runWithTeachingSession } from '../../ai-teaching/teaching-session-context';
import { getFollowupJobAction } from '../../../core/followup-job-actions';
import {
  attachJobAbortSignal,
  isJobAbortError,
  isJobSignalAborted,
  throwIfJobSignalAborted,
} from '../../../core/job-abort';

/**
 * 课后跟进泳道的 handler（Phase 2.4 收尾）。
 *
 * 这些任务都是「结课/完课后 best-effort 的 LLM 级跟进」：原来跑在进程内存 Promise 上，
 * 重启即丢；迁入 durable 队列后由独立泳道消费，不与路径生成抢队头。
 *
 * 语义与迁移前一致：
 * - 除 `path.final-alignment-review` 外，其余 handler 失败都只 warn、正常返回（fail-open）；
 *   `path.final-alignment-review` 故意 rethrow 交给队列重试（maxAttempts=2），耗尽后才落 failed。
 * - 有教学会话归属的任务在 `runWithTeachingSession` 里执行，LLM 成本仍归到那节课。
 */

function shouldRetryFollowup(context?: { attempts: number; maxAttempts: number }): boolean {
  return Boolean(context && context.attempts < context.maxAttempts);
}

const handleRetentionProbeSchedule: BackgroundJobHandler<RetentionProbeScheduleJobPayload> = async (
  payload,
  context
) => {
  throwIfJobSignalAborted(context.signal);
  await runWithBackgroundJobContext(payload.context, async () => {
    attachJobAbortSignal(context.signal);
    throwIfJobSignalAborted(context.signal);
    try {
      const action = getFollowupJobAction('retentionProbeSchedule');
      if (!action) throw new Error('retentionProbeSchedule 动作未注入（bootstrap 未安装）');
      await action(payload);
      throwIfJobSignalAborted(context.signal);
    } catch (error) {
      if (isJobSignalAborted(context.signal) || isJobAbortError(error)) throw error;
      if (shouldRetryFollowup(context)) throw error;
      logger.warn('[background-jobs] 保持探针排期失败（fail-open）', {
        sessionId: payload.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
};

const handleStoryChapter: BackgroundJobHandler<StoryChapterJobPayload> = async (payload, context) => {
  // P1-9：开关关闭时安全跳过（即使 handler 因历史注册/运行时切换仍被调用，也不加载 VL 服务）。
  if (!isVirtualLabEnabled()) return;
  throwIfJobSignalAborted(context.signal);
  await runWithBackgroundJobContext(payload.context, async () => {
    attachJobAbortSignal(context.signal);
    throwIfJobSignalAborted(context.signal);
    try {
      // 续章实现属 virtual-lab 域：经 bootstrap 注入的 action 调用（动态 import 在
      // bootstrap/followup-job-actions.ts 内），jobs 不再直接依赖 modules/virtual-lab。
      const action = getFollowupJobAction('storyChapter');
      if (!action) throw new Error('storyChapter 动作未注入（bootstrap 未安装）');
      await action(payload);
      throwIfJobSignalAborted(context.signal);
    } catch (error) {
      if (isJobSignalAborted(context.signal) || isJobAbortError(error)) throw error;
      if (shouldRetryFollowup(context)) throw error;
      logger.warn('[background-jobs] 故事续章生成失败（fail-open）', {
        userId: payload.userId,
        sessionId: payload.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
};

const handleLearnerSnapshotTaskCompleted: BackgroundJobHandler<
  LearnerSnapshotTaskCompletedJobPayload
> = async (payload, context) => {
  throwIfJobSignalAborted(context.signal);
  await runWithBackgroundJobContext(payload.context, async () => {
    attachJobAbortSignal(context.signal);
    throwIfJobSignalAborted(context.signal);
    try {
      const action = getFollowupJobAction('learnerSnapshotRefresh');
      if (!action) throw new Error('learnerSnapshotRefresh 动作未注入（bootstrap 未安装）');
      await action(payload);
      throwIfJobSignalAborted(context.signal);
    } catch (error) {
      if (isJobSignalAborted(context.signal) || isJobAbortError(error)) throw error;
      if (shouldRetryFollowup(context)) throw error;
      logger.warn('[background-jobs] 教学快照刷新失败（fail-open）', {
        userId: payload.userId,
        taskId: payload.taskId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
};

const handleDashboardGuidanceRefresh: BackgroundJobHandler<DashboardGuidanceRefreshJobPayload> = async (
  payload,
  context
) => {
  throwIfJobSignalAborted(context.signal);
  await runWithBackgroundJobContext(payload.context, async () => {
    attachJobAbortSignal(context.signal);
    throwIfJobSignalAborted(context.signal);
    const run = async () => {
      const action = getFollowupJobAction('dashboardGuidanceRefresh');
      if (!action) throw new Error('dashboardGuidanceRefresh 动作未注入（bootstrap 未安装）');
      await action({ userId: payload.userId, trigger: payload.trigger });
    };
    try {
      if (payload.teachingSessionId) {
        await runWithTeachingSession(payload.teachingSessionId, run);
      } else {
        await run();
      }
      throwIfJobSignalAborted(context.signal);
    } catch (error) {
      if (isJobSignalAborted(context.signal) || isJobAbortError(error)) throw error;
      if (shouldRetryFollowup(context)) throw error;
      logger.warn('[background-jobs] 首页引导快照刷新失败（fail-open）', {
        userId: payload.userId,
        trigger: payload.trigger,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
};

const handleProfileStateReviewRefresh: BackgroundJobHandler<ProfileStateReviewRefreshJobPayload> = async (
  payload,
  context
) => {
  throwIfJobSignalAborted(context.signal);
  await runWithBackgroundJobContext(payload.context, async () => {
    attachJobAbortSignal(context.signal);
    throwIfJobSignalAborted(context.signal);
    const run = async () => {
      const action = getFollowupJobAction('profileStateReviewRefresh');
      if (!action) throw new Error('profileStateReviewRefresh 动作未注入（bootstrap 未安装）');
      await action({ userId: payload.userId, pathId: payload.pathId ?? null });
    };
    try {
      if (payload.teachingSessionId) {
        await runWithTeachingSession(payload.teachingSessionId, run);
      } else {
        await run();
      }
      throwIfJobSignalAborted(context.signal);
    } catch (error) {
      if (isJobSignalAborted(context.signal) || isJobAbortError(error)) throw error;
      if (shouldRetryFollowup(context)) throw error;
      logger.warn('[background-jobs] 学习者状态评审刷新失败（fail-open）', {
        userId: payload.userId,
        pathId: payload.pathId ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
};

const handleProfileConceptConsolidate: BackgroundJobHandler<ProfileConceptConsolidateJobPayload> = async (
  payload,
  context
) => {
  throwIfJobSignalAborted(context.signal);
  await runWithBackgroundJobContext(payload.context, async () => {
    attachJobAbortSignal(context.signal);
    throwIfJobSignalAborted(context.signal);
    const run = async () => {
      const action = getFollowupJobAction('profileConceptConsolidate');
      if (!action) throw new Error('profileConceptConsolidate 动作未注入（bootstrap 未安装）');
      await action({ userId: payload.userId });
    };
    try {
      if (payload.teachingSessionId) {
        await runWithTeachingSession(payload.teachingSessionId, run);
      } else {
        await run();
      }
      throwIfJobSignalAborted(context.signal);
    } catch (error) {
      if (isJobSignalAborted(context.signal) || isJobAbortError(error)) throw error;
      if (shouldRetryFollowup(context)) throw error;
      logger.warn('[background-jobs] 概念身份归并观察失败（fail-open）', {
        userId: payload.userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
};

const handleLessonPrepNextLesson: BackgroundJobHandler<LessonPrepNextLessonJobPayload> = async (
  payload,
  context
) => {
  throwIfJobSignalAborted(context.signal);
  await runWithBackgroundJobContext(payload.context, async () => {
    attachJobAbortSignal(context.signal);
    throwIfJobSignalAborted(context.signal);
    const run = () =>
      lessonPrepService.prepareNextLesson({
        userId: payload.userId,
        pathId: payload.pathId,
        completedTaskId: payload.completedTaskId,
      });
    try {
      if (payload.teachingSessionId) {
        await runWithTeachingSession(payload.teachingSessionId, run);
      } else {
        await run();
      }
      throwIfJobSignalAborted(context.signal);
    } catch (error) {
      if (isJobSignalAborted(context.signal) || isJobAbortError(error)) throw error;
      if (shouldRetryFollowup(context)) throw error;
      logger.warn('[background-jobs] n+1 备课资料腿失败（fail-open）', {
        userId: payload.userId,
        completedTaskId: payload.completedTaskId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
};

const handlePathFinalAlignmentReview: BackgroundJobHandler<PathFinalAlignmentReviewJobPayload> = async (
  payload,
  context
) => {
  throwIfJobSignalAborted(context.signal);
  await runWithBackgroundJobContext(payload.context, async () => {
    attachJobAbortSignal(context.signal);
    throwIfJobSignalAborted(context.signal);
    try {
      const action = getFollowupJobAction('pathFinalAlignmentReview');
      if (!action) throw new Error('pathFinalAlignmentReview 动作未注入（bootstrap 未安装）');
      await action(payload);
      throwIfJobSignalAborted(context.signal);
    } catch (error) {
      if (isJobSignalAborted(context.signal) || isJobAbortError(error)) throw error;
      logger.warn('[background-jobs] 最终对齐评审失败（交给队列重试）', {
        pathId: payload.pathId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  });
};

const handleTransferEvidenceRetry: BackgroundJobHandler<TransferEvidenceRetryJobPayload> = async (
  payload,
  context
) => {
  throwIfJobSignalAborted(context.signal);
  await runWithBackgroundJobContext(payload.context, async () => {
    attachJobAbortSignal(context.signal);
    throwIfJobSignalAborted(context.signal);
    try {
      const { drainPendingTransferEvidenceJobs } = await import(
        '../../ai-teaching/transfer-evidence/queue'
      );
      await drainPendingTransferEvidenceJobs({
        userId: payload.userId,
        pathId: payload.pathId ?? undefined,
        limit: 5,
      });
      throwIfJobSignalAborted(context.signal);
    } catch (error) {
      if (isJobSignalAborted(context.signal) || isJobAbortError(error)) throw error;
      if (shouldRetryFollowup(context)) throw error;
      logger.warn('[background-jobs] transfer-evidence 重试队列消费失败（fail-open）', {
        sessionId: payload.sessionId,
        userId: payload.userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
};

/** 由 bootstrap 调用。注意：followup 泳道按已注册 handler 过滤（filterJobTypesByRegisteredHandlers=true），未注册的 jobType 不会被领取、保持 pending；只有主泳道未注册类型才会落 failed。 */
export function registerFollowupBackgroundJobHandlers(): void {
  registerFollowupBackgroundJobHandler(RETENTION_PROBE_SCHEDULE_JOB_TYPE, handleRetentionProbeSchedule);
  // P1-9：virtual-lab 域的 handler 注册纳入开关；关闭时连 handler 都不注册（续章服务的动态 import
  // 在 bootstrap/followup-job-actions.ts 的 storyChapter action 内，同样不会提前加载）。
  // 存量 pending 行由 followup worker 的 includeJobTypes 过滤保护，不会被领成 NO_HANDLER。
  if (isVirtualLabEnabled()) {
    registerFollowupBackgroundJobHandler(STORY_CHAPTER_JOB_TYPE, handleStoryChapter);
  }
  registerFollowupBackgroundJobHandler(
    LEARNER_SNAPSHOT_TASK_COMPLETED_JOB_TYPE,
    handleLearnerSnapshotTaskCompleted
  );
  registerFollowupBackgroundJobHandler(
    DASHBOARD_GUIDANCE_REFRESH_JOB_TYPE,
    handleDashboardGuidanceRefresh
  );
  registerFollowupBackgroundJobHandler(
    PROFILE_STATE_REVIEW_REFRESH_JOB_TYPE,
    handleProfileStateReviewRefresh
  );
  registerFollowupBackgroundJobHandler(
    PROFILE_CONCEPT_CONSOLIDATE_JOB_TYPE,
    handleProfileConceptConsolidate
  );
  registerFollowupBackgroundJobHandler(LESSON_PREP_NEXT_LESSON_JOB_TYPE, handleLessonPrepNextLesson);
  registerFollowupBackgroundJobHandler(PATH_FINAL_ALIGNMENT_REVIEW_JOB_TYPE, handlePathFinalAlignmentReview);
  registerFollowupBackgroundJobHandler(TRANSFER_EVIDENCE_RETRY_JOB_TYPE, handleTransferEvidenceRetry);
}
