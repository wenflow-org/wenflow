import { enqueueBackgroundJob } from './background-job.service';
import { isVirtualLabEnabled } from '../../config/virtual-lab';
import { captureBackgroundJobContext, type BackgroundJobTraceContext } from './background-job.context';
import {
  ADMIN_GENERATE_STORY_JOB_TYPE,
  DASHBOARD_GUIDANCE_REFRESH_JOB_TYPE,
  LEARNER_SNAPSHOT_TASK_COMPLETED_JOB_TYPE,
  LESSON_PREP_NEXT_LESSON_JOB_TYPE,
  PROFILE_CONCEPT_CONSOLIDATE_JOB_TYPE,
  PROFILE_STATE_REVIEW_REFRESH_JOB_TYPE,
  RETENTION_PROBE_SCHEDULE_JOB_TYPE,
  STORY_CHAPTER_JOB_TYPE,
  PATH_FINAL_ALIGNMENT_REVIEW_JOB_TYPE,
  TRANSFER_EVIDENCE_RETRY_JOB_TYPE,
} from './background-job.constants';
import { currentTeachingSessionId } from '../ai-teaching/teaching-session-context';
import type { ScheduleRetentionProbesInput } from '../learner/retention-probe.service';
import type { DashboardGuidanceTrigger } from '../learner/DashboardGuidanceSnapshotService';
import type { LearnerSnapshotRefreshInput } from '../learner/LearnerSnapshotRefreshService';

/**
 * 课后跟进任务的 durable 入队入口（Phase 2.4 收尾）。
 *
 * 入队时把当前请求/教学会话的标量追踪上下文落进 payload；handler 执行时还原，
 * 进程重启后仍能恢复归属，不再依赖进程内存里的 fire-and-forget Promise。
 */

export type RetentionProbeScheduleJobPayload = Omit<ScheduleRetentionProbesInput, 'lessonAt'> & {
  lessonAt: string;
  context?: BackgroundJobTraceContext;
};

export function enqueueRetentionProbeScheduleJob(input: Omit<ScheduleRetentionProbesInput, 'lessonAt'> & { lessonAt: Date }) {
  const { lessonAt, ...rest } = input;
  return enqueueBackgroundJob({
    jobType: RETENTION_PROBE_SCHEDULE_JOB_TYPE,
    payload: {
      ...rest,
      lessonAt: lessonAt.toISOString(),
      context: captureBackgroundJobContext({
        userId: input.userId,
        sessionId: input.sessionId,
        pathId: input.pathId ?? undefined,
        taskId: input.taskId ?? undefined,
      }),
    } as RetentionProbeScheduleJobPayload,
    dedupeKey: `retention-probe.schedule:${input.sessionId}`,
    maxAttempts: 2,
  });
}

export interface PathFinalAlignmentReviewJobPayload {
  pathId: string;
  userId: string;
  context?: BackgroundJobTraceContext;
}

/** 路径完成后异步跑独立最终对齐评审；dedupeKey 按 path 幂等，不阻塞任务完成。 */
export function enqueuePathFinalAlignmentReviewJob(input: { pathId: string; userId: string }) {
  return enqueueBackgroundJob({
    jobType: PATH_FINAL_ALIGNMENT_REVIEW_JOB_TYPE,
    payload: {
      ...input,
      context: captureBackgroundJobContext({ userId: input.userId, pathId: input.pathId }),
    } as PathFinalAlignmentReviewJobPayload,
    dedupeKey: `path.final-alignment-review:${input.pathId}`,
    maxAttempts: 2,
  });
}

export interface StoryChapterJobPayload {
  userId: string;
  learningPathId: string | null;
  wrapupReliable: boolean;
  sessionId: string;
  context?: BackgroundJobTraceContext;
}

export function enqueueStoryChapterJob(input: {
  userId: string;
  learningPathId: string | null;
  wrapupReliable: boolean;
  sessionId: string;
}) {
  // P1-9：virtual-lab 关闭时不产生该域的后台任务（调用方 teaching-session-end 也有一道门禁，
  // 这里再兜一层，避免其他入口/旧调用误入队）。返回 resolved promise 保持调用方 `.catch` 语义。
  if (!isVirtualLabEnabled()) return Promise.resolve(null);
  return enqueueBackgroundJob({
    jobType: STORY_CHAPTER_JOB_TYPE,
    payload: {
      ...input,
      context: captureBackgroundJobContext({
        userId: input.userId,
        sessionId: input.sessionId,
        pathId: input.learningPathId ?? undefined,
      }),
    } as StoryChapterJobPayload,
    dedupeKey: `virtual-lab.story-chapter:${input.sessionId}`,
    maxAttempts: 2,
  });
}

export interface LearnerSnapshotTaskCompletedJobPayload {
  userId: string;
  pathId?: string;
  taskId: string;
  milestoneId?: string;
  scope: LearnerSnapshotRefreshInput['scope'];
  sessionId?: string | null;
  context?: BackgroundJobTraceContext;
}

export function enqueueLearnerSnapshotTaskCompletedJob(
  input: Omit<LearnerSnapshotTaskCompletedJobPayload, 'context'>
) {
  return enqueueBackgroundJob({
    jobType: LEARNER_SNAPSHOT_TASK_COMPLETED_JOB_TYPE,
    payload: {
      ...input,
      context: captureBackgroundJobContext({
        userId: input.userId,
        pathId: input.pathId,
        taskId: input.taskId,
        sessionId: input.sessionId ?? undefined,
      }),
    } as LearnerSnapshotTaskCompletedJobPayload,
    dedupeKey: `learner-snapshot.task-completed:${input.taskId}:${input.sessionId ?? 'direct'}`,
    maxAttempts: 2,
  });
}

export interface DashboardGuidanceRefreshJobPayload {
  userId: string;
  trigger: DashboardGuidanceTrigger;
  teachingSessionId?: string;
  context?: BackgroundJobTraceContext;
}

export interface DashboardGuidanceRefreshJobOptions {
  /**
   * 覆盖分钟桶的业务幂等键：同一 userId+trigger 在完成态需要强制再刷一次时传入唯一值
   * （如 `replan-complete:<runId>`）。不传则保持原有的每分钟桶去重。
   */
  dedupeId?: string;
}

export function enqueueDashboardGuidanceRefreshJob(
  userId: string,
  trigger: DashboardGuidanceTrigger,
  options: DashboardGuidanceRefreshJobOptions = {},
) {
  const teachingSessionId = currentTeachingSessionId() ?? undefined;
  const bucket = Math.floor(Date.now() / 60_000);
  const dedupeId = typeof options.dedupeId === 'string' ? options.dedupeId.trim() : '';
  return enqueueBackgroundJob({
    jobType: DASHBOARD_GUIDANCE_REFRESH_JOB_TYPE,
    payload: {
      userId,
      trigger,
      teachingSessionId,
      context: captureBackgroundJobContext({ userId, sessionId: teachingSessionId }),
    } as DashboardGuidanceRefreshJobPayload,
    dedupeKey: `${DASHBOARD_GUIDANCE_REFRESH_JOB_TYPE}:${userId}:${trigger}:${dedupeId || bucket}`,
    maxAttempts: 1,
  });
}

export interface ProfileStateReviewRefreshJobPayload {
  userId: string;
  pathId?: string | null;
  teachingSessionId?: string;
  context?: BackgroundJobTraceContext;
}

export function enqueueProfileStateReviewRefreshJob(userId: string, pathId?: string | null) {
  const teachingSessionId = currentTeachingSessionId() ?? undefined;
  const bucket = Math.floor(Date.now() / 60_000);
  return enqueueBackgroundJob({
    jobType: PROFILE_STATE_REVIEW_REFRESH_JOB_TYPE,
    payload: {
      userId,
      pathId: pathId ?? null,
      teachingSessionId,
      context: captureBackgroundJobContext({
        userId,
        pathId: pathId ?? undefined,
        sessionId: teachingSessionId,
      }),
    } as ProfileStateReviewRefreshJobPayload,
    dedupeKey: `${PROFILE_STATE_REVIEW_REFRESH_JOB_TYPE}:${userId}:${pathId ?? 'global'}:${bucket}`,
    maxAttempts: 1,
  });
}

export interface ProfileConceptConsolidateJobPayload {
  userId: string;
  teachingSessionId?: string;
  context?: BackgroundJobTraceContext;
}

export function enqueueProfileConceptConsolidateJob(userId: string) {
  const teachingSessionId = currentTeachingSessionId() ?? undefined;
  const bucket = Math.floor(Date.now() / 60_000);
  return enqueueBackgroundJob({
    jobType: PROFILE_CONCEPT_CONSOLIDATE_JOB_TYPE,
    payload: {
      userId,
      teachingSessionId,
      context: captureBackgroundJobContext({ userId, sessionId: teachingSessionId }),
    } as ProfileConceptConsolidateJobPayload,
    dedupeKey: `${PROFILE_CONCEPT_CONSOLIDATE_JOB_TYPE}:${userId}:${bucket}`,
    maxAttempts: 1,
  });
}

export interface LessonPrepNextLessonJobPayload {
  userId: string;
  pathId?: string;
  completedTaskId?: string;
  teachingSessionId?: string;
  context?: BackgroundJobTraceContext;
}

export function enqueueLessonPrepNextLessonJob(input: {
  userId: string;
  pathId?: string;
  completedTaskId?: string;
  sessionId?: string;
}) {
  const teachingSessionId = input.sessionId ?? currentTeachingSessionId() ?? undefined;
  return enqueueBackgroundJob({
    jobType: LESSON_PREP_NEXT_LESSON_JOB_TYPE,
    payload: {
      ...input,
      teachingSessionId,
      context: captureBackgroundJobContext({
        userId: input.userId,
        pathId: input.pathId,
        taskId: input.completedTaskId,
        sessionId: teachingSessionId,
      }),
    } as LessonPrepNextLessonJobPayload,
    dedupeKey: input.completedTaskId
      ? `${LESSON_PREP_NEXT_LESSON_JOB_TYPE}:${input.completedTaskId}`
      : null,
    maxAttempts: 2,
  });
}

export interface AdminGenerateStoryJobPayload {
  virtualProfileId: string;
  sampleType?: string;
  direction?: unknown;
  startedAt: string;
  context?: BackgroundJobTraceContext;
}

export function enqueueAdminGenerateStoryJob(input: Omit<AdminGenerateStoryJobPayload, 'context'>) {
  return enqueueBackgroundJob({
    jobType: ADMIN_GENERATE_STORY_JOB_TYPE,
    payload: {
      ...input,
      context: captureBackgroundJobContext(),
    } as AdminGenerateStoryJobPayload,
    dedupeKey: `${ADMIN_GENERATE_STORY_JOB_TYPE}:${input.virtualProfileId}:${input.startedAt}`,
    maxAttempts: 1,
  });
}

export interface TransferEvidenceRetryJobPayload {
  sessionId: string;
  userId: string;
  pathId: string | null;
  context?: BackgroundJobTraceContext;
}

export function enqueueTransferEvidenceRetryJob(input: {
  sessionId: string;
  userId: string;
  pathId: string | null;
  nextRunAt?: Date;
}) {
  return enqueueBackgroundJob({
    jobType: TRANSFER_EVIDENCE_RETRY_JOB_TYPE,
    payload: {
      sessionId: input.sessionId,
      userId: input.userId,
      pathId: input.pathId,
      context: captureBackgroundJobContext({
        userId: input.userId,
        sessionId: input.sessionId,
        pathId: input.pathId ?? undefined,
      }),
    } as TransferEvidenceRetryJobPayload,
    dedupeKey: `transfer-evidence-retry:${input.sessionId}`,
    nextRunAt: input.nextRunAt,
    maxAttempts: 2,
  });
}
