/**
 * 开放专题包 admin 路由契约（2026-12-07）。
 *
 * 只锁路由层的请求/响应契约、权限与错误映射；service 整体 mock，
 * 确保路由层不直接碰数据库（与 check-route-db-boundary 同款约束）。
 */
export {};

const mockList = jest.fn();
const mockStats = jest.fn();
const mockDetail = jest.fn();
const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockDelete = jest.fn();
const mockSetCode = jest.fn();
const mockMaterials = jest.fn();
const mockIsAdmin = jest.fn();

jest.mock('../../../services/admin-access.service', () => ({
  checkIsAdmin: (...args: unknown[]) => mockIsAdmin(...args),
}));

jest.mock('../../../services/topic-pack/topic-pack.service', () => ({
  __esModule: true,
  TopicPackError: class TopicPackError extends Error {
    status: number;
    constructor(message: string, status = 400) {
      super(message);
      this.status = status;
    }
  },
  listTopicPacksForAdmin: (...args: unknown[]) => mockList(...args),
  getTopicPackStatsForAdmin: (...args: unknown[]) => mockStats(...args),
  getTopicPackDetail: (...args: unknown[]) => mockDetail(...args),
  createTopicPack: (...args: unknown[]) => mockCreate(...args),
  updateTopicPack: (...args: unknown[]) => mockUpdate(...args),
  deleteTopicPack: (...args: unknown[]) => mockDelete(...args),
  setTopicPackAccessCode: (...args: unknown[]) => mockSetCode(...args),
  listPackMaterialViews: (...args: unknown[]) => mockMaterials(...args),
}));

jest.mock('../../../services/topic-pack/topic-pack-sync.service', () => ({
  __esModule: true,
  isLocalDirSourceEnabled: () => false,
  resolveAllowedLocalRoots: () => [],
  purgeTopicPackMaterials: jest.fn(async () => 0),
  detachPackMaterial: jest.fn(),
  reorderPackMaterials: jest.fn(),
  syncFromUpload: jest.fn(),
  syncFromLocalDir: jest.fn(),
  syncFromMcp: jest.fn(),
}));

const mockStartValidation = jest.fn();
const mockGetValidationRun = jest.fn();
const mockListValidations = jest.fn();
const mockExport = jest.fn();
const mockImport = jest.fn();

jest.mock('../../../services/topic-pack/topic-pack-validation.service', () => ({
  __esModule: true,
  startTopicPackValidation: (...args: unknown[]) => mockStartValidation(...args),
  getValidationRun: (...args: unknown[]) => mockGetValidationRun(...args),
  listValidationRuns: (...args: unknown[]) => mockListValidations(...args),
}));

jest.mock('../../../services/topic-pack/topic-pack-transfer.service', () => ({
  __esModule: true,
  exportTopicPack: (...args: unknown[]) => mockExport(...args),
  importTopicPack: (...args: unknown[]) => mockImport(...args),
}));

import router from '../topic-packs';
import { TopicPackError } from '../../../services/topic-pack/topic-pack.service';

type RouteHandler = (req: unknown, res: unknown) => unknown;
interface RouteLayer {
  route?: { path: string; methods?: Record<string, boolean>; stack: Array<{ handle: RouteHandler }> };
}
interface RouterLike {
  stack: RouteLayer[];
}

function getRouteHandler(r: RouterLike, path: string, method: string): RouteHandler {
  const layer = r.stack.find((item) => item.route?.path === path && item.route?.methods?.[method]);
  if (!layer?.route) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function createResponse() {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
}

function createRequest(overrides: Record<string, unknown> = {}) {
  return { user: { userId: 'admin-1' }, params: {}, query: {}, body: {}, ...overrides };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('admin/topic-packs 路由契约', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsAdmin.mockResolvedValue(true);
  });

  it('非管理员一律 403，且不调 service', async () => {
    mockIsAdmin.mockResolvedValue(false);
    const handler = getRouteHandler(router as unknown as RouterLike, '/', 'get');
    const res = createResponse();
    await handler(createRequest(), res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockList).not.toHaveBeenCalled();
  });

  it('列表透传分页/筛选参数', async () => {
    mockList.mockResolvedValue({ items: [], pagination: { total: 0, page: 2, limit: 10 } });
    const handler = getRouteHandler(router as unknown as RouterLike, '/', 'get');
    const res = createResponse();
    await handler(createRequest({ query: { page: '2', limit: '10', status: 'active', keyword: '线代' } }), res);
    expect(mockList).toHaveBeenCalledWith({ page: '2', limit: '10', status: 'active', keyword: '线代' });
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { items: [], pagination: { total: 0, page: 2, limit: 10 } } });
  });

  it('创建返回 201', async () => {
    mockCreate.mockResolvedValue({ id: 'p1', slug: 'linear-algebra' });
    const handler = getRouteHandler(router as unknown as RouterLike, '/', 'post');
    const res = createResponse();
    await handler(createRequest({ body: { slug: 'linear-algebra', title: '线性代数' } }), res);
    expect(mockCreate).toHaveBeenCalledWith({ slug: 'linear-algebra', title: '线性代数' }, 'admin-1');
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('业务错误按自带 status 映射（409 冲突）', async () => {
    mockUpdate.mockRejectedValue(new TopicPackError('该标识已被占用', 409));
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id', 'put');
    const res = createResponse();
    await handler(createRequest({ params: { id: 'p1' }, body: { slug: 'taken' } }), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: '该标识已被占用' });
  });

  it('未知错误回落 500', async () => {
    mockDetail.mockRejectedValue(new Error('boom'));
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id', 'get');
    const res = createResponse();
    await handler(createRequest({ params: { id: 'p1' } }), res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it('口令设置只回 hasAccessCode，不回哈希', async () => {
    mockSetCode.mockResolvedValue({ hasAccessCode: true });
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id/access-code', 'put');
    const res = createResponse();
    await handler(createRequest({ params: { id: 'p1' }, body: { code: 'secret' } }), res);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { hasAccessCode: true } });
    await flush();
    expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain('secret');
  });

  it('资料源能力：未配置白名单时 localDir=false', async () => {
    const handler = getRouteHandler(router as unknown as RouterLike, '/source-capabilities', 'get');
    const res = createResponse();
    await handler(createRequest(), res);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { upload: true, localDir: false, localDirRoots: [], mcp: true },
    });
  });

  it('验课启动：立即返回 runId（异步跑批），不等待结果', async () => {
    mockStartValidation.mockResolvedValue({
      runId: 'run-1',
      status: 'running',
      personae: [{ profileId: 'p1', name: '画像一', goalType: 'exam_prep' }],
    });
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id/validate', 'post');
    const res = createResponse();
    await handler(createRequest({ params: { id: 'p1' }, body: { count: 2 } }), res);
    expect(mockStartValidation).toHaveBeenCalledWith('p1', 'admin-1', { count: 2 });
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: expect.objectContaining({ runId: 'run-1', status: 'running' }),
    });
  });

  it('验课结果：runId 不属于该专题时 404（不跨包读）', async () => {
    mockGetValidationRun.mockResolvedValue({ id: 'run-1', packId: 'other-pack', status: 'completed' });
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id/validate/:runId', 'get');
    const res = createResponse();
    await handler(createRequest({ params: { id: 'p1', runId: 'run-1' } }), res);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('导出：GET 只读，响应即 bundle', async () => {
    mockExport.mockResolvedValue({ format: 'topic-pack', version: 1, pack: { slug: 'x' }, materials: [], skipped: [] });
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id/export', 'get');
    const res = createResponse();
    await handler(createRequest({ params: { id: 'p1' } }), res);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: expect.objectContaining({ format: 'topic-pack' }) });
  });

  it('导入：非法内容按业务状态返回（400），不落 500', async () => {
    mockImport.mockRejectedValue(new TopicPackError('导入内容不是专题包格式', 400));
    const handler = getRouteHandler(router as unknown as RouterLike, '/import', 'post');
    const res = createResponse();
    await handler(createRequest({ body: { format: 'oops' } }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: '导入内容不是专题包格式' });
  });
});
