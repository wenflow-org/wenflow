/**
 * C3：GET /api/ai-teaching/evidence-truth-table 只读路由（薄 handler，真值表模块单独有 20 条单测）。
 * 复用 ai-teaching.routes.test.ts 的最小 mock 集，只验证鉴权/入参/归属/序列化与 fail-open。
 */
const mockLoadEvidenceTruthTable = jest.fn();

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
jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));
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