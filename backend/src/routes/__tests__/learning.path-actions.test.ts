/**
 * PATCH /api/learning/paths/:pathId 路由 / handler 契约：
 * 路由注册 → handler 内 zod 校验（400 VALIDATION_ERROR）→ 服务调用（归属/状态错误原样转 next）。
 */
const mockUpdateLearningPath = jest.fn();

jest.mock('../../config/database', () => ({ __esModule: true, default: {} }));
jest.mock('../../services/learning/learning.service', () => ({
  __esModule: true,
  default: { updateLearningPath: (...args: unknown[]) => mockUpdateLearningPath(...args) },
}));
jest.mock('../../middleware/auth.middleware', () => ({
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../middleware/api-rate-limit.middleware', () => ({
  learningPathsPollingLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('../../coordinators/path.coordinator', () => ({ __esModule: true, default: {} }));
jest.mock('../../services/learning/goal-path-visible-summary', () => ({
  buildGoalPathVisibleSummary: jest.fn(),
}));
jest.mock('../../services/learning/path-mutation-safety', () => ({
  isPathMutationConflictError: jest.fn(() => false),
}));

import router from '../learning';
import { AppError } from '../../core/app-error';

type RouteHandler = (req: unknown, res: unknown, next: unknown) => unknown;

interface RouteLayer {
  route?: {
    path?: string;
    methods?: Record<string, boolean | undefined>;
    stack?: Array<{ handle: RouteHandler }>;
  };
}

function getPatchHandler(path: string): RouteHandler {
  const stack = (router as unknown as { stack?: RouteLayer[] }).stack ?? [];
  const layer = stack.find((item) => item.route?.path === path && item.route?.methods?.patch);
  const handler = layer?.route?.stack?.[layer.route.stack.length - 1]?.handle;
  if (!handler) throw new Error(`Route not found: PATCH ${path}`);
  return handler;
}

function createResponse() {
  const res: { status: jest.Mock; json: jest.Mock } = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

const UPDATED = {
  id: 'p1',
  title: '新标题',
  name: '新标题',
  status: 'active',
  pinnedAt: '2026-12-20T08:00:00.000Z',
  updatedAt: '2026-12-20T08:00:00.000Z',
};

async function call(body: unknown, pathId = 'p1', userId = 'u1') {
  const handler = getPatchHandler('/paths/:pathId');
  const res = createResponse();
  const next = jest.fn();
  await handler({ user: { userId }, params: { pathId }, body }, res, next);
  return { res, next };
}

describe('PATCH /api/learning/paths/:pathId', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUpdateLearningPath.mockResolvedValue(UPDATED);
  });

  it('路由已注册：PATCH /paths/:pathId', () => {
    expect(() => getPatchHandler('/paths/:pathId')).not.toThrow();
  });

  it('置顶：转发 userId/pathId/body 给服务并返回成功信封', async () => {
    const { res, next } = await call({ pinned: true });
    expect(mockUpdateLearningPath).toHaveBeenCalledWith('p1', 'u1', { pinned: true });
    expect(res.json).toHaveBeenCalledWith({ success: true, data: UPDATED, message: '路径已置顶' });
    expect(next).not.toHaveBeenCalled();
  });

  it('重命名：标题 trim 后交给服务，message 为标题已更新', async () => {
    const { res } = await call({ title: '  新标题  ' });
    expect(mockUpdateLearningPath).toHaveBeenCalledWith('p1', 'u1', { title: '新标题' });
    expect(res.json.mock.calls[0][0].message).toBe('路径标题已更新');
  });

  it('取消置顶：message 为已取消置顶', async () => {
    mockUpdateLearningPath.mockResolvedValue({ ...UPDATED, pinnedAt: null });
    const { res } = await call({ pinned: false });
    expect(res.json.mock.calls[0][0].message).toBe('已取消置顶');
  });

  it('归档：message 为学习路径已归档', async () => {
    mockUpdateLearningPath.mockResolvedValue({ ...UPDATED, status: 'archived', pinnedAt: null });
    const { res } = await call({ archived: true });
    expect(mockUpdateLearningPath).toHaveBeenCalledWith('p1', 'u1', { archived: true });
    expect(res.json.mock.calls[0][0].message).toBe('学习路径已归档');
  });

  it.each([
    ['空 body', {}],
    ['空白标题', { title: '   ' }],
    ['标题过长（121）', { title: 'x'.repeat(121) }],
    ['title 非字符串', { title: 123 }],
    ['pinned 非布尔', { pinned: 'true' }],
    ['archived 非布尔', { archived: 1 }],
    ['未知字段（status 不可直写）', { status: 'archived' }],
    ['归档混传置顶', { archived: true, pinned: true }],
    ['归档混传标题', { archived: true, title: 'x' }],
  ])('非法 body：%s → 400 VALIDATION_ERROR，不调用服务', async (_name, body) => {
    const { res, next } = await call(body);
    expect(mockUpdateLearningPath).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    const error = next.mock.calls[0][0];
    expect(error).toBeInstanceOf(AppError);
    expect(error.status).toBe(400);
    expect(error.code).toBe('VALIDATION_ERROR');
  });

  it('服务抛出 403 / 409 AppError 时原样转交 next（不吞错、不变 500）', async () => {
    mockUpdateLearningPath.mockRejectedValueOnce(new AppError('无权修改此学习路径', { status: 403 }));
    let out = await call({ title: '新标题' });
    expect(out.next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, message: '无权修改此学习路径' }));
    expect(out.res.json).not.toHaveBeenCalled();

    mockUpdateLearningPath.mockRejectedValueOnce(new AppError('路径正在生成中，生成完成后才能重命名', {
      status: 409,
      code: 'PATH_GENERATING_BUSY',
    }));
    out = await call({ title: '新标题' });
    expect(out.next).toHaveBeenCalledWith(expect.objectContaining({ status: 409, code: 'PATH_GENERATING_BUSY' }));
  });

  it('未知错误（DB 故障）交给 next 走 500，不伪造成 4xx', async () => {
    mockUpdateLearningPath.mockRejectedValueOnce(new Error('SQLITE_BUSY'));
    const { next, res } = await call({ pinned: true });
    expect(next.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(next.mock.calls[0][0].message).toBe('SQLITE_BUSY');
    expect(res.json).not.toHaveBeenCalled();
  });
});
