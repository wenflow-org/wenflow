/**
 * C3：GET /api/ai-teaching/evidence-truth-table 只读路由（薄 handler，真值表模块单独有 20 条单测）。
 * 复用 ai-teaching.routes.test.ts 的最小 mock 集，只验证鉴权/入参/归属/序列化与 fail-open。
 */
const mockLoadEvidenceTruthTable = jest.fn();
const mockAnswerExposureFindMany = jest.fn();
const mockListAdoptable = jest.fn();
const mockAcceptLearner = jest.fn();

jest.mock('../../services/learner/evidence-truth-table', () => ({
  loadEvidenceTruthTable: (...args: unknown[]) => mockLoadEvidenceTruthTable(...args),
  EVIDENCE_TRUTH_TABLE_VERSION: 'evidence-truth-table/v1',
}));
jest.mock('../../services/ai-teaching/AITeachingCoordinator', () => ({ __esModule: true, default: {} }));
jest.mock('../../services/ai-teaching/TeachingSessionRepository', () => ({
  teachingSessionRepository: {},
  isTeachingSessionConflictError: jest.fn(() => false),
}));
jest.mock('../../services/ai-teaching/SessionFinalizationService', () => ({ sessionFinalizationService: {} }));
jest.mock('../../services/ai-teaching/teaching-wrapup-regen', () => ({ startWrapupRegeneration: jest.fn() }));
jest.mock('../../services/learner/retention-probe.service', () => ({ retentionProbeService: {} }));
jest.mock('../../middleware/auth.middleware', () => ({
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../services/learning/learning-state.service', () => ({ __esModule: true, default: {} }));
jest.mock('../../services/learning/learning.service', () => ({ __esModule: true, default: {} }));
jest.mock('../../services/ai-teaching/TeachingMessageIdempotencyService', () => ({
  reserveTeachingOperation: jest.fn(), completeTeachingOperation: jest.fn(), failTeachingOperation: jest.fn(),
  teachingOperationRequestHash: jest.fn(() => 'hash'),
}));
jest.mock('../../services/learner/learner-emergent-candidate-adoption.service', () => ({
  listLearnerAdoptableCandidates: (...a: unknown[]) => mockListAdoptable(...a),
  acceptLearnerEmergentCandidates: (...a: unknown[]) => mockAcceptLearner(...a),
}));
jest.mock('../../config/database', () => ({
  __esModule: true,
  default: { answer_exposure_log: { findMany: (...args: unknown[]) => mockAnswerExposureFindMany(...args) } },
}));
jest.mock('../../services/ai-teaching/session-events.service', () => ({
  listSessionEvents: jest.fn(), recordSessionEvent: jest.fn(),
}));
jest.mock('../../utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));

import router from '../ai-teaching.routes';

type RouteHandler = (req: unknown, res: unknown, next?: unknown) => unknown;
interface RouteLayer { route?: { path?: string; methods?: Record<string, boolean | undefined>; stack?: Array<{ handle: RouteHandler }> } }

function getRouteHandler(path: string, method: 'get' | 'post' = 'get'): RouteHandler {
  const stack = (router as unknown as { stack?: RouteLayer[] }).stack ?? [];
  const layer = stack.find((item) => item.route?.path === path && item.route?.methods?.[method]);
  const handle = layer?.route?.stack?.[layer.route.stack.length - 1]?.handle;
  if (!handle) throw new Error('Route not found: ' + path);
  return handle;
}

function createResponse() {
  const res = { status: jest.fn(), json: jest.fn(), setHeader: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

const table = { version: 'evidence-truth-table/v1', advisory: true, hardGate: false, kcs: [{ kcId: 'kc-1a', covered: true, independent: false, learned: false, mastered: false }], totals: { totalKcs: 1 } };

describe('GET /ai-teaching/evidence-truth-table（只读投影路由）', () => {
  beforeEach(() => jest.clearAllMocks());

  it('未登录 → 401，不调用投影', async () => {
    const handler = getRouteHandler('/evidence-truth-table');
    const res = createResponse();
    await handler({ query: { pathId: 'p1' } }, res);
    expect(mockLoadEvidenceTruthTable).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('缺 pathId → 400，不调用投影', async () => {
    const handler = getRouteHandler('/evidence-truth-table');
    const res = createResponse();
    await handler({ user: { userId: 'u1' }, query: {} }, res);
    expect(mockLoadEvidenceTruthTable).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: false, error: { message: '缺少 pathId' } });
  });

  it('成功 → 200 {success:true,data:{...table,pathTitle}} + no-store；透传 userId/pathId/sessionId', async () => {
    mockLoadEvidenceTruthTable.mockResolvedValue({ table, pathTitle: 'Path title' });
    const handler = getRouteHandler('/evidence-truth-table');
    const res = createResponse();
    await handler({ user: { userId: 'u1' }, query: { pathId: ' p1 ', sessionId: ' sess-1 ' } }, res);
    expect(mockLoadEvidenceTruthTable).toHaveBeenCalledWith({ userId: 'u1', pathId: 'p1', sessionId: 'sess-1' });
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { ...table, pathTitle: 'Path title' } });
    expect(res.status).not.toHaveBeenCalled();
  });

  it('不带 sessionId → null 透传（路径级投影）', async () => {
    mockLoadEvidenceTruthTable.mockResolvedValue({ table, pathTitle: null });
    const handler = getRouteHandler('/evidence-truth-table');
    const res = createResponse();
    await handler({ user: { userId: 'u1' }, query: { pathId: 'p1' } }, res);
    expect(mockLoadEvidenceTruthTable).toHaveBeenCalledWith({ userId: 'u1', pathId: 'p1', sessionId: null });
  });

  it('归属不符/path 或 session 不存在（loader 返回 null）→ 404，不泄漏数据', async () => {
    mockLoadEvidenceTruthTable.mockResolvedValue(null);
    const handler = getRouteHandler('/evidence-truth-table');
    const res = createResponse();
    await handler({ user: { userId: 'u1' }, query: { pathId: 'p-other' } }, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: false, error: { message: '学习路径或课堂不存在' } });
  });

  it('投影抛错 → 统一错误出口（非 200），不抛出未处理异常', async () => {
    mockLoadEvidenceTruthTable.mockRejectedValue(new Error('DB_DOWN'));
    const handler = getRouteHandler('/evidence-truth-table');
    const res = createResponse();
    const result = await handler({ user: { userId: 'u1' }, query: { pathId: 'p1' } }, res);
    expect(result).toBe(res);
    expect(res.status).toHaveBeenCalled();
    const status = res.status.mock.calls[0][0];
    expect(status).toBeGreaterThanOrEqual(500);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: false });
  });
});

describe('GET /ai-teaching/answer-exposure-logs（C7 只读日志路由）', () => {
  beforeEach(() => { jest.clearAllMocks(); mockAnswerExposureFindMany.mockResolvedValue([]); });

  it('未登录 → 401，不查日志', async () => {
    const handler = getRouteHandler('/answer-exposure-logs');
    const res = createResponse();
    await handler({ query: { pathId: 'p1' } }, res);
    expect(mockAnswerExposureFindMany).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('成功 → 200 no-store；userId 强制，pathId/sessionId/limit 透传，按 occurredAt desc 并映射响应字段', async () => {
    mockAnswerExposureFindMany.mockResolvedValue([{
      id: 'aex_1', eventId: 'e1', userId: 'u1', pathId: 'p1', taskId: 't1', sessionId: 's1', messageId: 7,
      mode: 'shadow', decisionSource: 'semantic-llm', cap: 'none', lexicalCap: 'none', semanticCap: 'none', semanticOk: true,
      exposureUnavailable: false, occurredAt: new Date('2026-12-20T01:02:03.000Z'), payload: JSON.stringify({ schemaVersion: 'answer-exposure-log/v1' }),
    }]);
    const handler = getRouteHandler('/answer-exposure-logs');
    const res = createResponse();
    await handler({ user: { userId: 'u1' }, query: { pathId: ' p1 ', sessionId: ' s1 ', limit: '20' } }, res);
    expect(mockAnswerExposureFindMany).toHaveBeenCalledWith({
      where: { userId: 'u1', pathId: 'p1', sessionId: 's1' },
      orderBy: { occurredAt: 'desc' },
      take: 20,
    });
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { count: 1, items: [expect.objectContaining({ id: 'aex_1', userId: 'u1', sessionId: 's1', cap: 'none', payload: { schemaVersion: 'answer-exposure-log/v1' } })] },
    });
  });

  it('无 pathId/sessionId → where 仅 userId；limit 越界夹在 1..200，非数字回退 50', async () => {
    const handler = getRouteHandler('/answer-exposure-logs');
    const res1 = createResponse();
    await handler({ user: { userId: 'u2' }, query: { limit: '999' } }, res1);
    expect(mockAnswerExposureFindMany).toHaveBeenLastCalledWith({ where: { userId: 'u2' }, orderBy: { occurredAt: 'desc' }, take: 200 });
    const res2 = createResponse();
    await handler({ user: { userId: 'u2' }, query: { limit: 'oops' } }, res2);
    expect(mockAnswerExposureFindMany).toHaveBeenLastCalledWith({ where: { userId: 'u2' }, orderBy: { occurredAt: 'desc' }, take: 50 });
  });

  it('日志读取抛错 → 统一错误出口（非 200），不抛未处理异常', async () => {
    mockAnswerExposureFindMany.mockRejectedValue(new Error('DB_DOWN'));
    const handler = getRouteHandler('/answer-exposure-logs');
    const res = createResponse();
    await handler({ user: { userId: 'u1' }, query: {} }, res);
    expect(res.status.mock.calls[0][0]).toBeGreaterThanOrEqual(500);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: false });
  });
});

describe('A10 学习者决定：emergent-candidates adoptable / learner-accept（多 case）', () => {
  beforeEach(() => { jest.clearAllMocks(); mockListAdoptable.mockResolvedValue([]); mockAcceptLearner.mockResolvedValue({ accepted: [], skipped: [] }); });

  it('GET adoptable 未登录 → 401；缺 pathId → 400', async () => {
    const handler = getRouteHandler('/emergent-candidates/adoptable');
    const r1 = createResponse();
    await handler({ query: { pathId: 'p1' } }, r1);
    expect(mockListAdoptable).not.toHaveBeenCalled();
    expect(r1.status).toHaveBeenCalledWith(401);
    const r2 = createResponse();
    await handler({ user: { userId: 'u1' }, query: {} }, r2);
    expect(mockListAdoptable).not.toHaveBeenCalled();
    expect(r2.status).toHaveBeenCalledWith(400);
  });

  it('GET adoptable 成功 → 200 no-store；强制登录 userId + pathId；返回 items/count', async () => {
    mockListAdoptable.mockResolvedValue([{ candidateId: 'c1', label: '补充', claim: '主张', quote: 'quote', state: 'pending' }]);
    const handler = getRouteHandler('/emergent-candidates/adoptable');
    const res = createResponse();
    await handler({ user: { userId: 'u1' }, query: { pathId: ' p1 ' } }, res);
    expect(mockListAdoptable).toHaveBeenCalledWith('u1', 'p1');
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { count: 1, items: [expect.objectContaining({ candidateId: 'c1', state: 'pending' })] } });
  });

  it('POST learner-accept 未登录 → 401；缺 pathId/空 ids/超 20 → 400', async () => {
    const handler = getRouteHandler('/emergent-candidates/learner-accept', 'post');
    const r1 = createResponse();
    await handler({ body: { pathId: 'p1', candidateIds: ['c1'] } }, r1);
    expect(r1.status).toHaveBeenCalledWith(401);
    expect(mockAcceptLearner).not.toHaveBeenCalled();
    for (const body of [{ candidateIds: ['c1'] }, { pathId: 'p1', candidateIds: [] }, { pathId: 'p1', candidateIds: Array.from({ length: 21 }, (_, i) => 'c' + i) }]) {
      const r = createResponse();
      await handler({ user: { userId: 'u1' }, body }, r);
      expect(r.status).toHaveBeenCalledWith(400);
    }
    expect(mockAcceptLearner).not.toHaveBeenCalled();
  });

  it('POST learner-accept 成功 → 只传 trim 后 ids；返回 accepted/skipped', async () => {
    mockAcceptLearner.mockResolvedValue({ accepted: ['c1'], skipped: [{ candidateId: 'c2', reason: 'candidate-not-found' }] });
    const handler = getRouteHandler('/emergent-candidates/learner-accept', 'post');
    const res = createResponse();
    await handler({ user: { userId: 'u1' }, body: { pathId: ' p1 ', candidateIds: [' c1 ', '', 3, 'c2'] } }, res);
    expect(mockAcceptLearner).toHaveBeenCalledWith({ userId: 'u1', pathId: 'p1', candidateIds: ['c1', 'c2'] });
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { accepted: ['c1'], skipped: [{ candidateId: 'c2', reason: 'candidate-not-found' }] } });
  });

  it('POST learner-accept 抛错 → 统一错误出口（非 200）', async () => {
    mockAcceptLearner.mockRejectedValue(new Error('DB_DOWN'));
    const handler = getRouteHandler('/emergent-candidates/learner-accept', 'post');
    const res = createResponse();
    await handler({ user: { userId: 'u1' }, body: { pathId: 'p1', candidateIds: ['c1'] } }, res);
    expect(res.status.mock.calls[0][0]).toBeGreaterThanOrEqual(500);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: false });
  });
});
