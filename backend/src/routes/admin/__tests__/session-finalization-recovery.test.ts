/**
 * 管理端结算失败恢复路由（审计 B-08）：
 * POST /api/admin/session-recovery/:sessionId/retry-finalization
 * - 仅当持久化结算状态显示某一步 failed（或 status=finalization_failed）才重驱；
 * - action 按失败步骤选择；learner-abandoned 语义沿用持久化 endReason；
 * - 同 revision+action 稳定幂等 key；业务 409 原样透出。
 */
export {};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 路由捕获桩需要任意参数
type RouteHandler = (...args: any[]) => unknown;

const routes: Record<string, RouteHandler[]> = {};
const mockFindSession = jest.fn();
const mockFinalize = jest.fn();

const mockRouter = () => ({
  get: () => {},
  post: (path: string, ...handlers: RouteHandler[]) => { routes[`POST ${path}`] = handlers; },
  put: () => {},
  patch: () => {},
  delete: () => {},
});

jest.mock('express', () => ({
  __esModule: true,
  default: { Router: mockRouter },
  Router: mockRouter,
}));

jest.mock('../../../services/admin/session-console.repo', () => ({
  findTeachingSessionWithUser: (...args: unknown[]) => mockFindSession(...args),
}));

jest.mock('../../../services/ai-teaching/SessionFinalizationService', () => ({
  sessionFinalizationService: { finalize: (...args: unknown[]) => mockFinalize(...args) },
  SessionFinalizationService: class {},
}));

const recovery = require('../session-finalization-recovery');
const { resolveFailedFinalizeAction } = recovery as {
  resolveFailedFinalizeAction: (status: unknown, state: Record<string, unknown> | null) => string | null;
};
const { toErrorPayload } = require('../../../core/app-error') as typeof import('../../../core/app-error');

function createResponse() {
  const res = {
    statusCode: 200,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 通用 JSON 响应桩
    body: undefined as any,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: unknown) { this.body = payload; return this; },
  };
  return res;
}

async function run(sessionId: string) {
  const res = createResponse();
  const handlers = routes['POST /:sessionId/retry-finalization'];
  if (!handlers?.length) throw new Error('route not registered');
  const next = jest.fn((error?: unknown) => {
    if (error !== undefined) {
      const payload = toErrorPayload(error, false);
      res.status(payload.status).json(payload.body);
    }
  });
  await handlers[handlers.length - 1]({ params: { sessionId }, query: {}, body: {} }, res, next);
  return { res, next };
}

function baseSession(overrides: Record<string, unknown> = {}) {
  return { id: 's1', userId: 'u1', status: 'finalization_failed', revision: 7, teachingState: '{}', ...overrides };
}

beforeEach(() => {
  mockFindSession.mockReset();
  mockFinalize.mockReset();
});

describe('resolveFailedFinalizeAction', () => {
  it('status=finalization_failed → end_only（即使 teachingState 缺失）', () => {
    expect(resolveFailedFinalizeAction('finalization_failed', null)).toBe('end_only');
  });
  it('taskCompletion=failed → complete_task（会话已完成自动关课）', () => {
    expect(resolveFailedFinalizeAction('completed', { finalization: { taskCompletion: 'failed' } })).toBe('complete_task');
  });
  it('reviewCompletion=failed → complete_review', () => {
    expect(resolveFailedFinalizeAction('completed', { finalization: { reviewCompletion: 'failed' } })).toBe('complete_review');
  });
  it('没有失败步骤 → null（不空跑）', () => {
    expect(resolveFailedFinalizeAction('completed', {
      finalization: { sessionClosure: 'completed', taskCompletion: 'completed', reviewCompletion: 'not_started' },
    })).toBeNull();
    expect(resolveFailedFinalizeAction('active', { finalization: { taskCompletion: 'processing' } })).toBeNull();
  });
});

describe('POST /:sessionId/retry-finalization', () => {
  it('finalization_failed 且持久化 endReason=learner-abandoned：沿用弃课语义重驱 end_only', async () => {
    mockFindSession.mockResolvedValue(baseSession({
      teachingState: JSON.stringify({
        finalization: { sessionClosure: 'failed', taskCompletion: 'not_started', reviewCompletion: 'not_started', lastAction: 'end_only', lastOperationId: 'op-1', lastRequestedAt: '2026-12-16T00:00:00.000Z', lastErrorCode: 'FINALIZATION_PROVIDER_TIMEOUT' },
        sessionArtifacts: { endReason: 'learner-abandoned' },
      }),
    }));
    mockFinalize.mockResolvedValue({ status: 'completed', operationId: 'admin-finalize-retry:s1:7:end_only' });
    const { res, next } = await run('s1');
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(mockFinalize).toHaveBeenCalledWith({
      sessionId: 's1',
      userId: 'u1',
      action: 'end_only',
      operationId: 'admin-finalize-retry:s1:7:end_only',
      revision: 7,
      endReason: 'learner-abandoned',
    });
  });

  it('complete_task 失败（status=completed）：重驱 complete_task 且 endReason=task-completed', async () => {
    mockFindSession.mockResolvedValue(baseSession({
      status: 'completed', revision: 9,
      teachingState: JSON.stringify({
        finalization: { sessionClosure: 'completed', taskCompletion: 'failed', reviewCompletion: 'not_started', lastAction: 'complete_task', lastOperationId: 'op-2', lastRequestedAt: '2026-12-16T00:00:00.000Z', lastErrorCode: 'FINALIZATION_PROVIDER_TIMEOUT' },
      }),
    }));
    mockFinalize.mockResolvedValue({ status: 'processing', pollAfterMs: 1500 });
    const { res } = await run('s1');
    expect(res.statusCode).toBe(202);
    expect(mockFinalize).toHaveBeenCalledWith(expect.objectContaining({
      action: 'complete_task',
      operationId: 'admin-finalize-retry:s1:9:complete_task',
      revision: 9,
      endReason: 'task-completed',
    }));
  });

  it('正常已结算会话 → 409，不调用 finalize', async () => {
    mockFindSession.mockResolvedValue(baseSession({
      status: 'completed', revision: 3,
      teachingState: JSON.stringify({ finalization: { sessionClosure: 'completed', taskCompletion: 'completed', reviewCompletion: 'not_started', lastAction: 'complete_task', lastOperationId: 'op-3', lastRequestedAt: '2026-12-16T00:00:00.000Z' } }),
    }));
    const { res } = await run('s1');
    expect(res.statusCode).toBe(409);
    expect(mockFinalize).not.toHaveBeenCalled();
  });

  it('会话不存在 → 404', async () => {
    mockFindSession.mockResolvedValue(null);
    const { res } = await run('missing');
    expect(res.statusCode).toBe(404);
    expect(mockFinalize).not.toHaveBeenCalled();
  });

  it('finalize 抛业务 409（契约门/状态门）→ 原样透出 code 与原文', async () => {
    mockFindSession.mockResolvedValue(baseSession({
      teachingState: JSON.stringify({ finalization: { sessionClosure: 'completed', taskCompletion: 'failed', reviewCompletion: 'not_started', lastAction: 'complete_task', lastOperationId: 'op-4', lastRequestedAt: '2026-12-16T00:00:00.000Z' } }),
      revision: 5, status: 'completed',
    }));
    mockFinalize.mockRejectedValue(Object.assign(new Error('本课还有目标没完成：缺少证据'), { code: 'LESSON_CONTRACT_NOT_MET', status: 409 }));
    const { res } = await run('s1');
    expect(res.statusCode).toBe(409);
    expect(res.body.success).toBe(false);
    expect(res.body.error?.code).toBe('LESSON_CONTRACT_NOT_MET');
    expect(res.body.error?.message).toContain('缺少证据');
  });

  it('finalize 抛不可重试 500 错误 → 500 且保留错误码、不泄露原始底层异常', async () => {
    mockFindSession.mockResolvedValue(baseSession({
      teachingState: JSON.stringify({ finalization: { sessionClosure: 'completed', taskCompletion: 'failed', reviewCompletion: 'not_started', lastAction: 'complete_task', lastOperationId: 'op-5', lastRequestedAt: '2026-12-16T00:00:00.000Z' } }),
      revision: 5, status: 'completed',
    }));
    mockFinalize.mockRejectedValue(Object.assign(new Error('prisma connection reset secret'), { code: 'FINALIZATION_TERMINAL_INCONSISTENCY' }));
    const { res } = await run('s1');
    expect(res.statusCode).toBe(500);
    expect(res.body.error?.code).toBe('FINALIZATION_TERMINAL_INCONSISTENCY');
    expect(String(res.body.error?.message || '')).not.toContain('prisma connection reset');
  });
});
