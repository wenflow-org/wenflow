/**
 * 课后跟进 durability 队列（Phase 2.4 收尾）。
 *
 * 原来 5 处进程内 runBackgroundTask（结课保持探针/故事续章/教学快照/首页引导/状态评审）
 * 迁入独立 followup 泳道：入队载荷可序列化、追踪上下文捕获、jobType/dedupeKey/maxAttempts 正确，
 * handler fail-open（异常只 warn 不落 failed），且教学归属经 ALS 还原。
 */
const mockEnqueue = jest.fn();
const mockCaptureContext = jest.fn();
const mockRegisterFollowup = jest.fn();
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const mockScheduleForSession = jest.fn();
const mockSnapshotRefresh = jest.fn();
const mockDashboardRefresh = jest.fn();
const mockStateReviewRefresh = jest.fn();
const mockStoryCompleted = jest.fn();
const mockConceptConsolidate = jest.fn();
const mockLessonPrep = jest.fn(async (..._args: unknown[]) => ({ fetched: [], reused: [] }));
const mockFinalAlignmentReview = jest.fn(async (..._args: unknown[]) => undefined);
const mockDrainTransferEvidence = jest.fn(async (..._args: unknown[]) => undefined);
const mockCurrentTeachingSessionId = jest.fn();
const mockRunWithTeachingSession = jest.fn(
  (_sessionId: string, fn: () => unknown) => fn()
);

jest.mock('../../../../utils/logger', () => ({ logger: mockLogger }));
jest.mock('../../background-job.service', () => ({
  enqueueBackgroundJob: (...args: unknown[]) => mockEnqueue(...args),
}));
jest.mock('../../background-job.context', () => {
  // D4-05：用真实 runWithBackgroundJobContext（ALS）验证 handler 把 signal 挂到 RequestContext。
  const actual = jest.requireActual('../../background-job.context') as typeof import('../../background-job.context');
  return {
    captureBackgroundJobContext: (...args: unknown[]) => mockCaptureContext(...args),
    runWithBackgroundJobContext: actual.runWithBackgroundJobContext,
  };
});
jest.mock('../../background-job.worker', () => ({
  registerFollowupBackgroundJobHandler: (...args: unknown[]) => mockRegisterFollowup(...args),
}));
jest.mock('../../../learner/retention-probe.service', () => ({
  retentionProbeService: { scheduleForSession: (...args: unknown[]) => mockScheduleForSession(...args) },
}));
jest.mock('../../../learner/LearnerSnapshotRefreshService', () => ({
  learnerSnapshotRefreshService: { refresh: (...args: unknown[]) => mockSnapshotRefresh(...args) },
}));
jest.mock('../../../learner/DashboardGuidanceSnapshotService', () => ({
  dashboardGuidanceSnapshotService: { refresh: (...args: unknown[]) => mockDashboardRefresh(...args) },
}));
jest.mock('../../../learner/LearnerStateReviewService', () => ({
  learnerStateReviewService: { refresh: (...args: unknown[]) => mockStateReviewRefresh(...args) },
}));
jest.mock('../../../learner/ConceptConsolidatorService', () => ({
  conceptConsolidatorService: { consolidate: (...args: unknown[]) => mockConceptConsolidate(...args) },
}));
jest.mock('../../../ai-teaching/lesson-prep.service', () => ({
  lessonPrepService: { prepareNextLesson: (...args: unknown[]) => mockLessonPrep(...args) },
}));
jest.mock('../../../../modules/virtual-lab/services/story-chapter.service', () => ({
  onTeachingSessionCompleted: (...args: unknown[]) => mockStoryCompleted(...args),
}));
jest.mock('../../../ai-teaching/transfer-evidence/queue', () => ({
  drainPendingTransferEvidenceJobs: (...args: unknown[]) => mockDrainTransferEvidence(...args),
}));
jest.mock('../../../learning/generation/final-alignment-review', () => ({
  runFinalAlignmentReviewForPath: (...args: unknown[]) => mockFinalAlignmentReview(...args),
}));
jest.mock('../../../ai-teaching/teaching-session-context', () => ({
  currentTeachingSessionId: () => mockCurrentTeachingSessionId(),
  runWithTeachingSession: (sessionId: string, fn: () => unknown) =>
    mockRunWithTeachingSession(sessionId, fn),
}));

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
} from '../../background-job.constants';
import {
  enqueueDashboardGuidanceRefreshJob,
  enqueueLearnerSnapshotTaskCompletedJob,
  enqueueProfileStateReviewRefreshJob,
  enqueueRetentionProbeScheduleJob,
  enqueueStoryChapterJob,
  type DashboardGuidanceRefreshJobPayload,
  type LearnerSnapshotTaskCompletedJobPayload,
  type ProfileStateReviewRefreshJobPayload,
  type RetentionProbeScheduleJobPayload,
  type StoryChapterJobPayload,
} from '../../followup-tasks';
import { registerFollowupBackgroundJobHandlers } from '../learner-followup.jobs';
import { installFollowupJobActions } from '../../../../bootstrap/followup-job-actions';
import { getRequestContext } from '../../../../core/request-context';

const CONTEXT = {
  jobId: 'job-1',
  jobType: 'x',
  attempts: 1,
  maxAttempts: 1,
  workerId: 'worker-1',
};

const ORIGINAL_VIRTUAL_LAB = process.env.ENABLE_VIRTUAL_LAB;

beforeEach(() => {
  jest.clearAllMocks();
  installFollowupJobActions();
  // 默认按开关开启运行；需要关闭隔离的用例在本用例内显式置 false。
  delete process.env.ENABLE_VIRTUAL_LAB;
  mockEnqueue.mockResolvedValue({ id: 'job-row' });
  mockCaptureContext.mockReturnValue({ userId: 'u1', sessionId: 's1' });
  mockCurrentTeachingSessionId.mockReturnValue(null);
  mockScheduleForSession.mockResolvedValue({ scheduled: 1, skipped: 0 });
  mockSnapshotRefresh.mockResolvedValue({});
  mockDashboardRefresh.mockResolvedValue({});
  mockStateReviewRefresh.mockResolvedValue({});
  mockConceptConsolidate.mockResolvedValue(null);
  mockStoryCompleted.mockResolvedValue(undefined);
  mockLessonPrep.mockResolvedValue({ fetched: [], reused: [] });
  mockFinalAlignmentReview.mockResolvedValue(undefined);
  mockDrainTransferEvidence.mockResolvedValue(undefined);
});

afterEach(() => {
  if (ORIGINAL_VIRTUAL_LAB === undefined) delete process.env.ENABLE_VIRTUAL_LAB;
  else process.env.ENABLE_VIRTUAL_LAB = ORIGINAL_VIRTUAL_LAB;
});

describe('enqueue 载荷与去重', () => {
  it('保持探针：lessonAt 序列化 ISO，按 sessionId 去重', async () => {
    const lessonAt = new Date('2026-12-15T08:00:00.000Z');
    await enqueueRetentionProbeScheduleJob({
      userId: 'u1',
      sessionId: 's1',
      pathId: 'p1',
      taskId: 't1',
      subject: '数学',
      topic: '函数',
      taskTitle: '函数入门',
      lessonAt,
    });

    const arg = mockEnqueue.mock.calls[0][0] as {
      jobType: string;
      payload: RetentionProbeScheduleJobPayload;
      dedupeKey: string;
      maxAttempts: number;
    };
    expect(arg.jobType).toBe(RETENTION_PROBE_SCHEDULE_JOB_TYPE);
    expect(arg.payload.lessonAt).toBe(lessonAt.toISOString());
    expect(arg.payload.context).toEqual({ userId: 'u1', sessionId: 's1' });
    expect(arg.dedupeKey).toBe('retention-probe.schedule:s1');
    expect(arg.maxAttempts).toBe(2);
  });

  it('故事续章：按 sessionId 去重，maxAttempts=2', async () => {
    await enqueueStoryChapterJob({
      userId: 'u1',
      learningPathId: 'p1',
      wrapupReliable: true,
      sessionId: 's1',
    });
    const arg = mockEnqueue.mock.calls[0][0] as {
      jobType: string;
      payload: StoryChapterJobPayload;
      dedupeKey: string;
      maxAttempts: number;
    };
    expect(arg.jobType).toBe(STORY_CHAPTER_JOB_TYPE);
    expect(arg.payload.wrapupReliable).toBe(true);
    expect(arg.dedupeKey).toBe('virtual-lab.story-chapter:s1');
    expect(arg.maxAttempts).toBe(2);
  });

  it('P1-9：ENABLE_VIRTUAL_LAB=false 时故事续章不入队（不产生 VL 域后台行）', async () => {
    process.env.ENABLE_VIRTUAL_LAB = 'false';
    await enqueueStoryChapterJob({
      userId: 'u1',
      learningPathId: 'p1',
      wrapupReliable: true,
      sessionId: 's1',
    });
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('教学快照补刷：按 taskId+sessionId 去重', async () => {
    await enqueueLearnerSnapshotTaskCompletedJob({
      userId: 'u1',
      pathId: 'p1',
      taskId: 't1',
      milestoneId: 'm1',
      scope: 'teaching',
      sessionId: 's1',
    });
    const arg = mockEnqueue.mock.calls[0][0] as {
      jobType: string;
      payload: LearnerSnapshotTaskCompletedJobPayload;
      dedupeKey: string;
      maxAttempts: number;
    };
    expect(arg.jobType).toBe(LEARNER_SNAPSHOT_TASK_COMPLETED_JOB_TYPE);
    expect(arg.payload.scope).toBe('teaching');
    expect(arg.dedupeKey).toBe('learner-snapshot.task-completed:t1:s1');
    expect(arg.maxAttempts).toBe(2);
  });

  it('首页引导刷新：捕获当前教学会话并按分钟桶去重', async () => {
    mockCurrentTeachingSessionId.mockReturnValue('sess-9');
    await enqueueDashboardGuidanceRefreshJob('u1', 'lesson-wrapup');
    const arg = mockEnqueue.mock.calls[0][0] as {
      jobType: string;
      payload: DashboardGuidanceRefreshJobPayload;
      dedupeKey: string;
      maxAttempts: number;
    };
    expect(arg.jobType).toBe(DASHBOARD_GUIDANCE_REFRESH_JOB_TYPE);
    expect(arg.payload.teachingSessionId).toBe('sess-9');
    expect(arg.dedupeKey).toMatch(new RegExp(`^${DASHBOARD_GUIDANCE_REFRESH_JOB_TYPE}:u1:lesson-wrapup:\\d+$`));
    expect(arg.maxAttempts).toBe(1);
  });

  it('状态评审刷新：捕获教学会话并按 userId/pathId 分钟桶去重', async () => {
    mockCurrentTeachingSessionId.mockReturnValue('sess-9');
    await enqueueProfileStateReviewRefreshJob('u1', 'p1');
    const arg = mockEnqueue.mock.calls[0][0] as {
      jobType: string;
      payload: ProfileStateReviewRefreshJobPayload;
      dedupeKey: string;
      maxAttempts: number;
    };
    expect(arg.jobType).toBe(PROFILE_STATE_REVIEW_REFRESH_JOB_TYPE);
    expect(arg.payload.pathId).toBe('p1');
    expect(arg.payload.teachingSessionId).toBe('sess-9');
    expect(arg.dedupeKey).toMatch(new RegExp(`^${PROFILE_STATE_REVIEW_REFRESH_JOB_TYPE}:u1:p1:\\d+$`));
    expect(arg.maxAttempts).toBe(1);
  });
});

describe('handlers', () => {
  it('保持探针 handler 还原日期并调用排期', async () => {
    await registerFollowupBackgroundJobHandlers();
    const handler = mockRegisterFollowup.mock.calls.find(
      (call) => call[0] === RETENTION_PROBE_SCHEDULE_JOB_TYPE
    )?.[1] as (payload: RetentionProbeScheduleJobPayload, ctx: typeof CONTEXT) => Promise<void>;
    expect(handler).toBeTruthy();

    await handler(
      {
        userId: 'u1',
        sessionId: 's1',
        pathId: null,
        taskId: null,
        subject: '数学',
        topic: '函数',
        taskTitle: '函数入门',
        lessonAt: '2026-12-15T08:00:00.000Z',
        context: { userId: 'u1', sessionId: 's1' },
      },
      CONTEXT
    );
    expect(mockScheduleForSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        lessonAt: new Date('2026-12-15T08:00:00.000Z'),
      })
    );
  });

  it('故事续章 handler 经注入 action 调用完课钩子', async () => {
    await registerFollowupBackgroundJobHandlers();
    const handler = mockRegisterFollowup.mock.calls.find(
      (call) => call[0] === STORY_CHAPTER_JOB_TYPE
    )?.[1] as (payload: StoryChapterJobPayload, ctx: typeof CONTEXT) => Promise<void>;
    await handler(
      {
        userId: 'u1',
        learningPathId: 'p1',
        wrapupReliable: true,
        sessionId: 's1',
        context: { userId: 'u1' },
      },
      CONTEXT
    );
    expect(mockStoryCompleted).toHaveBeenCalledWith({
      userId: 'u1',
      learningPathId: 'p1',
      wrapupReliable: true,
    });
  });

  it('故事续章 handler 失败只 warn（fail-open）', async () => {
    mockStoryCompleted.mockRejectedValue(new Error('scenario designer timeout'));
    await registerFollowupBackgroundJobHandlers();
    const handler = mockRegisterFollowup.mock.calls.find(
      (call) => call[0] === STORY_CHAPTER_JOB_TYPE
    )?.[1] as (payload: StoryChapterJobPayload, ctx: typeof CONTEXT) => Promise<void>;
    expect(handler).toBeTruthy();

    await expect(
      handler(
        {
          userId: 'u1',
          learningPathId: 'p1',
          wrapupReliable: true,
          sessionId: 's1',
          context: { userId: 'u1' },
        },
        CONTEXT
      )
    ).resolves.toBeUndefined();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      '[background-jobs] 故事续章生成失败（fail-open）',
      expect.objectContaining({ userId: 'u1', sessionId: 's1' })
    );
  });

  it('P1-9：ENABLE_VIRTUAL_LAB=false 时不注册故事续章 handler（8 个其余 followup 照常）', async () => {
    process.env.ENABLE_VIRTUAL_LAB = 'false';
    await registerFollowupBackgroundJobHandlers();
    const registered = mockRegisterFollowup.mock.calls.map((call) => call[0]);
    expect(registered).not.toContain(STORY_CHAPTER_JOB_TYPE);
    expect(registered).toContain(RETENTION_PROBE_SCHEDULE_JOB_TYPE);
    expect(registered).toHaveLength(8);
  });

  it('P1-9：已注册的故事续章 handler 在开关关闭后仍安全跳过（不加载/不调用 VL 服务）', async () => {
    await registerFollowupBackgroundJobHandlers();
    const handler = mockRegisterFollowup.mock.calls.find(
      (call) => call[0] === STORY_CHAPTER_JOB_TYPE
    )?.[1] as (payload: StoryChapterJobPayload, ctx: typeof CONTEXT) => Promise<void>;
    expect(handler).toBeTruthy();

    process.env.ENABLE_VIRTUAL_LAB = 'false';
    await handler(
      {
        userId: 'u1',
        learningPathId: 'p1',
        wrapupReliable: true,
        sessionId: 's1',
        context: { userId: 'u1' },
      },
      CONTEXT
    );
    expect(mockStoryCompleted).not.toHaveBeenCalled();
  });

  it('快照刷新 handler 失败只 warn（fail-open）', async () => {
    mockSnapshotRefresh.mockRejectedValue(new Error('db busy'));
    await registerFollowupBackgroundJobHandlers();
    const handler = mockRegisterFollowup.mock.calls.find(
      (call) => call[0] === LEARNER_SNAPSHOT_TASK_COMPLETED_JOB_TYPE
    )?.[1] as (payload: LearnerSnapshotTaskCompletedJobPayload, ctx: typeof CONTEXT) => Promise<void>;
    await expect(
      handler(
        {
          userId: 'u1',
          pathId: 'p1',
          taskId: 't1',
          milestoneId: 'm1',
          scope: 'teaching',
          context: { userId: 'u1' },
        },
        CONTEXT
      )
    ).resolves.toBeUndefined();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      '[background-jobs] 教学快照刷新失败（fail-open）',
      expect.objectContaining({ userId: 'u1', taskId: 't1' })
    );
  });

  it('首页引导 handler 在教学会话作用域执行', async () => {
    await registerFollowupBackgroundJobHandlers();
    const handler = mockRegisterFollowup.mock.calls.find(
      (call) => call[0] === DASHBOARD_GUIDANCE_REFRESH_JOB_TYPE
    )?.[1] as (payload: DashboardGuidanceRefreshJobPayload, ctx: typeof CONTEXT) => Promise<void>;
    await handler(
      {
        userId: 'u1',
        trigger: 'lesson-wrapup',
        teachingSessionId: 'sess-9',
        context: { userId: 'u1' },
      },
      CONTEXT
    );
    expect(mockRunWithTeachingSession).toHaveBeenCalledWith('sess-9', expect.any(Function));
    expect(mockDashboardRefresh).toHaveBeenCalledWith('u1', 'lesson-wrapup');
  });

  it('状态评审 handler 调用刷新', async () => {
    await registerFollowupBackgroundJobHandlers();
    const handler = mockRegisterFollowup.mock.calls.find(
      (call) => call[0] === PROFILE_STATE_REVIEW_REFRESH_JOB_TYPE
    )?.[1] as (payload: ProfileStateReviewRefreshJobPayload, ctx: typeof CONTEXT) => Promise<void>;
    await handler(
      { userId: 'u1', pathId: 'p1', context: { userId: 'u1' } },
      CONTEXT
    );
    expect(mockStateReviewRefresh).toHaveBeenCalledWith('u1', 'p1');
  });

  it('概念归并 handler 以 observe 模式调用', async () => {
    await registerFollowupBackgroundJobHandlers();
    const handler = mockRegisterFollowup.mock.calls.find(
      (call) => call[0] === PROFILE_CONCEPT_CONSOLIDATE_JOB_TYPE
    )?.[1] as (payload: { userId: string; teachingSessionId?: string; context?: unknown }, ctx: typeof CONTEXT) => Promise<void>;
    await handler({ userId: 'u1', teachingSessionId: 'sess-9', context: { userId: 'u1' } }, CONTEXT);
    expect(mockRunWithTeachingSession).toHaveBeenCalledWith('sess-9', expect.any(Function));
    expect(mockConceptConsolidate).toHaveBeenCalledWith('u1', { mode: 'observe' });
  });

  it('注册 9 个 followup jobType', async () => {
    await registerFollowupBackgroundJobHandlers();
    const registered = mockRegisterFollowup.mock.calls.map((call) => call[0]);
    expect(registered).toEqual(
      expect.arrayContaining([
        RETENTION_PROBE_SCHEDULE_JOB_TYPE,
        STORY_CHAPTER_JOB_TYPE,
        LEARNER_SNAPSHOT_TASK_COMPLETED_JOB_TYPE,
        DASHBOARD_GUIDANCE_REFRESH_JOB_TYPE,
        PROFILE_STATE_REVIEW_REFRESH_JOB_TYPE,
        PROFILE_CONCEPT_CONSOLIDATE_JOB_TYPE,
        LESSON_PREP_NEXT_LESSON_JOB_TYPE,
        PATH_FINAL_ALIGNMENT_REVIEW_JOB_TYPE,
        TRANSFER_EVIDENCE_RETRY_JOB_TYPE,
      ])
    );
    expect(registered).toHaveLength(9);
  });
});

describe('D4-05：followup handler 消费 BackgroundJobContext.signal', () => {
  type Handler = (payload: unknown, ctx: typeof CONTEXT & { signal?: AbortSignal }) => Promise<void>;

  function handlerOf(jobType: string): Handler {
    const handler = mockRegisterFollowup.mock.calls.find((call) => call[0] === jobType)?.[1] as Handler | undefined;
    expect(handler).toBeTruthy();
    return handler!;
  }

  function abortErrorFrom(controller: AbortController): Error {
    controller.abort(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'));
    return Object.assign(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'), { name: 'AbortError' });
  }

  it('signal 已 aborted → 9 个 handler 全部提前中止（不调用动作/不写库）并抛 AbortError', async () => {
    await registerFollowupBackgroundJobHandlers();
    const cases: Array<{ jobType: string; payload: Record<string, unknown>; mock: jest.Mock }> = [
      {
        jobType: RETENTION_PROBE_SCHEDULE_JOB_TYPE,
        payload: { userId: 'u1', sessionId: 's1', lessonAt: '2026-12-15T08:00:00.000Z' },
        mock: mockScheduleForSession,
      },
      {
        jobType: STORY_CHAPTER_JOB_TYPE,
        payload: { userId: 'u1', learningPathId: 'p1', wrapupReliable: true, sessionId: 's1' },
        mock: mockStoryCompleted,
      },
      {
        jobType: LEARNER_SNAPSHOT_TASK_COMPLETED_JOB_TYPE,
        payload: { userId: 'u1', pathId: 'p1', taskId: 't1', milestoneId: 'm1', scope: 'teaching' },
        mock: mockSnapshotRefresh,
      },
      {
        jobType: DASHBOARD_GUIDANCE_REFRESH_JOB_TYPE,
        payload: { userId: 'u1', trigger: 'lesson-wrapup' },
        mock: mockDashboardRefresh,
      },
      {
        jobType: PROFILE_STATE_REVIEW_REFRESH_JOB_TYPE,
        payload: { userId: 'u1', pathId: 'p1' },
        mock: mockStateReviewRefresh,
      },
      {
        jobType: PROFILE_CONCEPT_CONSOLIDATE_JOB_TYPE,
        payload: { userId: 'u1' },
        mock: mockConceptConsolidate,
      },
      {
        jobType: LESSON_PREP_NEXT_LESSON_JOB_TYPE,
        payload: { userId: 'u1', pathId: 'p1', completedTaskId: 't1' },
        mock: mockLessonPrep,
      },
      {
        jobType: PATH_FINAL_ALIGNMENT_REVIEW_JOB_TYPE,
        payload: { pathId: 'p1', userId: 'u1' },
        mock: mockFinalAlignmentReview,
      },
      {
        jobType: TRANSFER_EVIDENCE_RETRY_JOB_TYPE,
        payload: { userId: 'u1', pathId: 'p1', sessionId: 's1' },
        mock: mockDrainTransferEvidence,
      },
    ];

    for (const item of cases) {
      const controller = new AbortController();
      controller.abort(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'));
      await expect(
        handlerOf(item.jobType)(item.payload, { ...CONTEXT, signal: controller.signal })
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(item.mock).not.toHaveBeenCalled();
    }
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it('handler 把租约 signal 挂到 RequestContext.abortSignal（下游 LLM/learner 服务可透传中止）', async () => {
    await registerFollowupBackgroundJobHandlers();
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    mockSnapshotRefresh.mockImplementation(async () => {
      seen = getRequestContext().abortSignal;
      return {};
    });

    await handlerOf(LEARNER_SNAPSHOT_TASK_COMPLETED_JOB_TYPE)(
      { userId: 'u1', pathId: 'p1', taskId: 't1', milestoneId: 'm1', scope: 'teaching', context: { userId: 'u1' } },
      { ...CONTEXT, signal: controller.signal }
    );

    expect(seen).toBe(controller.signal);
    expect(mockSnapshotRefresh).toHaveBeenCalledTimes(1);
  });

  it('动作执行中租约丢失（signal abort）→ fail-open handler 不吞 AbortError、不记业务 warn', async () => {
    await registerFollowupBackgroundJobHandlers();
    const controller = new AbortController();
    mockSnapshotRefresh.mockImplementation(async () => {
      throw abortErrorFrom(controller);
    });

    await expect(
      handlerOf(LEARNER_SNAPSHOT_TASK_COMPLETED_JOB_TYPE)(
        { userId: 'u1', pathId: 'p1', taskId: 't1', milestoneId: 'm1', scope: 'teaching', context: { userId: 'u1' } },
        { ...CONTEXT, signal: controller.signal }
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockLogger.warn).not.toHaveBeenCalledWith(
      '[background-jobs] 教学快照刷新失败（fail-open）',
      expect.anything()
    );
  });

  it('动作在租约丢失后仍返回 → handler 返回前再查 signal，抛 AbortError 不当作完成', async () => {
    await registerFollowupBackgroundJobHandlers();
    const controller = new AbortController();
    mockScheduleForSession.mockImplementation(async () => {
      controller.abort(new Error('BACKGROUND_JOB_LEASE_LOST:HEARTBEAT_REJECTED'));
      return { scheduled: 1, skipped: 0 };
    });

    await expect(
      handlerOf(RETENTION_PROBE_SCHEDULE_JOB_TYPE)(
        { userId: 'u1', sessionId: 's1', lessonAt: '2026-12-15T08:00:00.000Z', context: { userId: 'u1' } },
        { ...CONTEXT, signal: controller.signal }
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });
});
