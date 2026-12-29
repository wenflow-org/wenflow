/**
 * 收束失败自愈（全量测试报告 #3）：finalization_failed 会话由 idle 巡检有界重试。
 *
 * 预算与准入口径（与 AITeachingCoordinator.retryFailedFinalizations 注释一致）：
 * - 稳定幂等键 `auto-finalize-retry:<sessionId>`：claimFinalization 的 re-claim 会自增
 *   attemptCount，天然持久化计数；
 * - attemptCount ≥ 3 放弃；最近一次失败 retryable=false 放弃；
 * - 未受理（抛错）时推进 updatedAt 做冷却，避免热循环。
 */
const mockSessionsFindMany = jest.fn();
const mockSessionsUpdateMany = jest.fn();
const mockOpsFindUnique = jest.fn();
const mockOpsFindFirst = jest.fn();
const mockFinalize = jest.fn();
const mockCompleteReviewAfterRetry = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    teaching_sessions: {
      findMany: (...args: unknown[]) => mockSessionsFindMany(...args),
      updateMany: (...args: unknown[]) => mockSessionsUpdateMany(...args),
    },
    session_finalization_operations: {
      findUnique: (...args: unknown[]) => mockOpsFindUnique(...args),
      findFirst: (...args: unknown[]) => mockOpsFindFirst(...args),
    },
  },
}));

jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('../SessionFinalizationService', () => ({
  __esModule: true,
  sessionFinalizationService: {
    finalize: (...args: unknown[]) => mockFinalize(...args),
    completeReviewAfterRetry: (...args: unknown[]) => mockCompleteReviewAfterRetry(...args),
  },
}));

import { aiTeachingOrchestrator } from '../AITeachingCoordinator';

const retry = () =>
  (aiTeachingOrchestrator as unknown as { retryFailedFinalizations(): Promise<number> })
    .retryFailedFinalizations();

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sess-1',
    userId: 'user-1',
    revision: 4,
    // prisma select 返回 JSON 字符串（与真实读取路径一致，锁住解析口径）
    teachingState: JSON.stringify({ sessionArtifacts: { endReason: 'idle-timeout' } }),
    ...overrides,
  };
}

afterAll(async () => {
  await aiTeachingOrchestrator.stop();
});

beforeEach(() => {
  jest.clearAllMocks();
  mockSessionsFindMany.mockResolvedValue([]);
  mockSessionsUpdateMany.mockResolvedValue({ count: 1 });
  mockOpsFindUnique.mockResolvedValue(null);
  mockOpsFindFirst.mockResolvedValue({
    status: 'failed',
    retryable: true,
    errorCode: 'FINALIZATION_PROVIDER_TIMEOUT',
  });
  mockFinalize.mockResolvedValue({ status: 'completed' });
  mockCompleteReviewAfterRetry.mockResolvedValue(true);
});

describe('retryFailedFinalizations（报告 #3）', () => {
  it('可重试失败 → 用稳定幂等键调用一次 end_only，endReason 取自会话 artifacts', async () => {
    mockSessionsFindMany.mockResolvedValue([candidate()]);

    const retried = await retry();

    expect(retried).toBe(1);
    expect(mockFinalize).toHaveBeenCalledTimes(1);
    expect(mockFinalize).toHaveBeenCalledWith({
      sessionId: 'sess-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'auto-finalize-retry:sess-1',
      revision: 4,
      endReason: 'idle-timeout',
    });
  });

  it('记账行 attemptCount 达到上限（3）→ 不再重试', async () => {
    mockSessionsFindMany.mockResolvedValue([candidate()]);
    mockOpsFindUnique.mockResolvedValue({ status: 'failed', attemptCount: 3, retryable: true });

    const retried = await retry();

    expect(retried).toBe(0);
    expect(mockFinalize).not.toHaveBeenCalled();
  });

  it('最近一次失败 retryable=false（如持久化失败）→ 不再重试', async () => {
    mockSessionsFindMany.mockResolvedValue([candidate()]);
    mockOpsFindFirst.mockResolvedValue({
      status: 'failed',
      retryable: false,
      errorCode: 'FINALIZATION_PERSIST_FAILED',
    });

    const retried = await retry();

    expect(retried).toBe(0);
    expect(mockFinalize).not.toHaveBeenCalled();
  });

  it('候选查询限定 finalization_failed 且早于冷却窗（updatedAt.lte）', async () => {
    await retry();

    const args = mockSessionsFindMany.mock.calls[0][0];
    expect(args.where.status).toBe('finalization_failed');
    expect(args.where.updatedAt.lte).toBeInstanceOf(Date);
    expect(Math.abs(Date.now() - args.where.updatedAt.lte.getTime() - 2 * 60 * 1000)).toBeLessThan(1000);
    expect(args.take).toBe(5);
  });

  it('未受理（finalize 抛错）→ 不冒泡、推进 updatedAt 降温，endReason 兜底 manual-end', async () => {
    mockSessionsFindMany.mockResolvedValue([
      candidate({ id: 'sess-2', teachingState: '{invalid-json' }),
    ]);
    mockFinalize.mockRejectedValue(new Error('TEACHING_SESSION_REVISION_CONFLICT'));

    const retried = await retry();

    expect(retried).toBe(0);
    expect(mockFinalize).toHaveBeenCalledWith(expect.objectContaining({ endReason: 'manual-end' }));
    expect(mockSessionsUpdateMany).toHaveBeenCalledWith({
      where: { id: 'sess-2' },
      data: { updatedAt: expect.any(Date) },
    });
  });
});
describe('retryFailedFinalizations：endReason 取失败 end_only 的 requestJson（D3-02）', () => {
  it('complete_task 自动关课失败后重试：保留 requestJson.endReason=task-completed，不被 artifacts 回合态值改写', async () => {
    mockSessionsFindMany.mockResolvedValue([
      candidate({
        teachingState: JSON.stringify({
          // 自动关课失败时 artifacts 仍是最后一个回合写入的回合态值
          sessionArtifacts: { endReason: 'completion-candidate' },
          finalization: { sessionClosure: 'failed', taskCompletion: 'not_started' },
        }),
      }),
    ]);
    mockOpsFindFirst.mockImplementation(async (args: { where?: { action?: string } }) => (
      args?.where?.action === 'end_only'
        ? { requestJson: JSON.stringify({ action: 'end_only', endReason: 'task-completed' }) }
        : { status: 'failed', retryable: true, errorCode: 'FINALIZATION_PROVIDER_TIMEOUT' }
    ));

    const retried = await retry();

    expect(retried).toBe(1);
    expect(mockFinalize).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-1',
      action: 'end_only',
      operationId: 'auto-finalize-retry:sess-1',
      endReason: 'task-completed',
    }));
  });

  it('失败 end_only 的 requestJson 缺失/不可解析 → 回退 artifacts.endReason', async () => {
    mockSessionsFindMany.mockResolvedValue([
      candidate({ teachingState: JSON.stringify({ sessionArtifacts: { endReason: 'idle-timeout' } }) }),
    ]);
    mockOpsFindFirst.mockImplementation(async (args: { where?: { action?: string } }) => (
      args?.where?.action === 'end_only'
        ? { requestJson: '{invalid-json' }
        : { status: 'failed', retryable: true, errorCode: 'FINALIZATION_PROVIDER_TIMEOUT' }
    ));

    const retried = await retry();

    expect(retried).toBe(1);
    expect(mockFinalize).toHaveBeenCalledWith(expect.objectContaining({ endReason: 'idle-timeout' }));
  });
});

const retryTaskCompletion = () =>
  (aiTeachingOrchestrator as unknown as { retryPendingTaskCompletions(): Promise<number> })
    .retryPendingTaskCompletions();

describe('retryPendingTaskCompletions（R19）：重试保留 task-completed 后仍能触发任务结算补偿', () => {
  function completedCandidate(endReason: string) {
    return {
      id: 'sess-completed-1',
      userId: 'user-1',
      revision: 9,
      mode: 'tutor',
      teachingState: JSON.stringify({
        sessionArtifacts: { endReason },
        finalization: { sessionClosure: 'completed', taskCompletion: 'not_started', reviewCompletion: 'not_started' },
      }),
    };
  }

  it('endReason=task-completed 且 taskCompletion=not_started → 自动补跑 complete_task', async () => {
    mockSessionsFindMany.mockResolvedValue([completedCandidate('task-completed')]);

    const retried = await retryTaskCompletion();

    expect(retried).toBe(1);
    expect(mockFinalize).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-completed-1',
      action: 'complete_task',
      operationId: 'auto-task-completion-retry:sess-completed-1',
      endReason: 'task-completed',
    }));
  });

  it('endReason=manual-end（用户主动结束不计完成）→ 不补跑', async () => {
    mockSessionsFindMany.mockResolvedValue([completedCandidate('manual-end')]);

    const retried = await retryTaskCompletion();

    expect(retried).toBe(0);
    expect(mockFinalize).not.toHaveBeenCalled();
  });
});

describe('retryFailedFinalizations：复习课自动重试后补 reviewCompletion/review:completed（D3-07）', () => {
  it('mode=review 的失败会话 → end_only 重试成功后补跑 completeReviewAfterRetry', async () => {
    mockSessionsFindMany.mockResolvedValue([
      candidate({
        mode: 'review',
        teachingState: JSON.stringify({
          sessionArtifacts: { endReason: 'review-completed' },
          finalization: { sessionClosure: 'failed', reviewCompletion: 'failed' },
        }),
      }),
    ]);
    mockOpsFindFirst.mockImplementation(async (args: { where?: { action?: string } }) => (
      args?.where?.action === 'end_only'
        ? { requestJson: JSON.stringify({ action: 'complete_review', endReason: 'review-completed' }) }
        : { status: 'failed', retryable: true, errorCode: 'FINALIZATION_PROVIDER_TIMEOUT' }
    ));

    const retried = await retry();

    expect(retried).toBe(1);
    expect(mockFinalize).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-1',
      action: 'end_only',
      endReason: 'review-completed',
    }));
    expect(mockCompleteReviewAfterRetry).toHaveBeenCalledWith('sess-1', 'user-1', 'review-completed');
  });

  it('历史会话缺 mode、但失败请求原本是 complete_review → 同样补跑（缺省 endReason=review-completed）', async () => {
    mockSessionsFindMany.mockResolvedValue([
      candidate({ teachingState: JSON.stringify({ sessionArtifacts: {} }) }),
    ]);
    mockOpsFindFirst.mockImplementation(async (args: { where?: { action?: string } }) => (
      args?.where?.action === 'end_only'
        ? { requestJson: JSON.stringify({ action: 'complete_review', endReason: null }) }
        : { status: 'failed', retryable: true, errorCode: 'FINALIZATION_PROVIDER_TIMEOUT' }
    ));

    const retried = await retry();

    expect(retried).toBe(1);
    expect(mockFinalize).toHaveBeenCalledWith(expect.objectContaining({
      action: 'end_only',
      endReason: 'review-completed',
    }));
    expect(mockCompleteReviewAfterRetry).toHaveBeenCalledWith('sess-1', 'user-1', 'review-completed');
  });

  it('普通 tutor 课自动重试 → 不补跑复习结算', async () => {
    mockSessionsFindMany.mockResolvedValue([
      candidate({
        mode: 'tutor',
        teachingState: JSON.stringify({ sessionArtifacts: { endReason: 'completion-candidate' } }),
      }),
    ]);
    mockOpsFindFirst.mockImplementation(async (args: { where?: { action?: string } }) => (
      args?.where?.action === 'end_only'
        ? { requestJson: JSON.stringify({ action: 'end_only', endReason: 'task-completed' }) }
        : { status: 'failed', retryable: true, errorCode: 'FINALIZATION_PROVIDER_TIMEOUT' }
    ));

    const retried = await retry();

    expect(retried).toBe(1);
    expect(mockCompleteReviewAfterRetry).not.toHaveBeenCalled();
  });

  it('复习课重试仍在 processing → 不提前补跑', async () => {
    mockSessionsFindMany.mockResolvedValue([
      candidate({
        mode: 'review',
        teachingState: JSON.stringify({ sessionArtifacts: { endReason: 'review-completed' } }),
      }),
    ]);
    mockOpsFindFirst.mockImplementation(async (args: { where?: { action?: string } }) => (
      args?.where?.action === 'end_only'
        ? { requestJson: JSON.stringify({ action: 'complete_review', endReason: 'review-completed' }) }
        : { status: 'failed', retryable: true, errorCode: 'FINALIZATION_PROVIDER_TIMEOUT' }
    ));
    mockFinalize.mockResolvedValue({ status: 'processing' });

    await retry();

    expect(mockCompleteReviewAfterRetry).not.toHaveBeenCalled();
  });
});
