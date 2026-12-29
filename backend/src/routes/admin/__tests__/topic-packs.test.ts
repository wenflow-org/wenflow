/**
 * 开放专题包 admin 路由契约（2026-12-07；2026-12-15 对齐 develop 的入参校验与错误信封）。
 *
 * 只锁路由层的请求/响应契约、权限与错误出口；service 整体 mock，
 * 确保路由层不直接碰数据库（与 check-route-db-boundary 同款约束）。
 *
 * 错误断言走真实的全局错误映射（toErrorPayload）：handler 只把错误交给 next，
 * 最终响应形状由 core/app-error 决定，路由不再自己拼 4xx/5xx。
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
const mockSyncUpload = jest.fn();
const mockSyncLocal = jest.fn();
const mockSyncMcp = jest.fn();

jest.mock('../../../services/admin/admin-access.service', () => ({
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
  syncFromUpload: (...args: unknown[]) => mockSyncUpload(...args),
  syncFromLocalDir: (...args: unknown[]) => mockSyncLocal(...args),
  syncFromMcp: (...args: unknown[]) => mockSyncMcp(...args),
}));

const mockStartValidation = jest.fn();
const mockGetValidationRun = jest.fn();
const mockListValidations = jest.fn();
const mockExport = jest.fn();
const mockImport = jest.fn();
const mockReindex = jest.fn();
const mockAuditLog = jest.fn();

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

jest.mock('../../../services/topic-pack/topic-pack-atlas.service', () => ({
  __esModule: true,
  triggerTopicPackReindex: (...args: unknown[]) => mockReindex(...args),
}));

jest.mock('../../../services/platform/audit-log.service', () => ({
  createAuditLog: (...args: unknown[]) => mockAuditLog(...args),
}));

import router, { topicPackUploadErrorMessage } from '../topic-packs';
import { TopicPackError } from '../../../services/topic-pack/topic-pack.service';
import { TOPIC_PACK_IMPORT_BODY_LIMIT, isTopicPackImportRequest } from '../../../services/topic-pack/topic-pack.contract';
import { toErrorPayload } from '../../../core/app-error';
import {
  MAX_CONCURRENT_MATERIAL_PARSES,
  getActiveMaterialParseCount,
  resetMaterialParseGateForTests,
  tryAcquireMaterialParseSlot,
} from '../../../services/materials/parse-gate';

type RouteHandler = (req: unknown, res: unknown, next?: unknown) => unknown;
interface RouteLayer {
  route?: { path: string; methods?: Record<string, boolean>; stack: Array<{ handle: RouteHandler }> };
}
interface RouterLike {
  stack: RouteLayer[];
}

function getRouteStack(r: RouterLike, path: string, method: string) {
  const layer = r.stack.find((item) => item.route?.path === path && item.route?.methods?.[method]);
  if (!layer?.route) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`);
  return layer.route.stack;
}

/** 真正的业务 handler 永远在路由栈最后一位（入参校验等中间件排在它前面）。 */
function getRouteHandler(r: RouterLike, path: string, method: string): RouteHandler {
  const stack = getRouteStack(r, path, method);
  return stack[stack.length - 1].handle;
}

/** 业务 handler 的前一位：读 body 的路由在这里挂 validateBody。 */
function getBodyValidator(r: RouterLike, path: string, method: string): RouteHandler {
  const stack = getRouteStack(r, path, method);
  if (stack.length < 2) throw new Error(`No body validator: ${method.toUpperCase()} ${path}`);
  return stack[stack.length - 2].handle;
}

type MockResponse = { status: jest.Mock<MockResponse, unknown[]>; json: jest.Mock<MockResponse, unknown[]> };
type NextFn = jest.Mock<void, unknown[]>;

function createResponse(): MockResponse {
  const res = {} as MockResponse;
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
}

const createNext = (): NextFn => jest.fn<void, unknown[]>();

function createRequest(overrides: Record<string, unknown> = {}) {
  return { user: { userId: 'admin-1' }, params: {}, query: {}, body: {}, ...overrides };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

/** handler 只应把一个错误交给 next；按全局错误处理映射，得到最终响应。 */
function errorResponse(next: NextFn, production = false) {
  expect(next).toHaveBeenCalledTimes(1);
  return toErrorPayload(next.mock.calls[0][0], production);
}

/** 读 body 的 8 个路由：handler 前必须有入参校验（仓库门禁 check-route-input-validation）。 */
const BODY_ROUTES: Array<[method: string, path: string]> = [
  ['post', '/'],
  ['put', '/:id'],
  ['put', '/:id/access-code'],
  ['post', '/:id/materials/sync-local'],
  ['post', '/:id/materials/sync-mcp'],
  ['put', '/:id/materials/order'],
  ['post', '/:id/validate'],
  ['post', '/import'],
];

describe('admin/topic-packs 路由契约', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsAdmin.mockResolvedValue(true);
    mockAuditLog.mockResolvedValue({});
  });

  it('非管理员一律 403（统一错误信封），且不调 service', async () => {
    mockIsAdmin.mockResolvedValue(false);
    const handler = getRouteHandler(router as unknown as RouterLike, '/', 'get');
    const res = createResponse();
    const next = createNext();
    await handler(createRequest(), res, next);
    expect(errorResponse(next)).toEqual({
      status: 403,
      body: { success: false, error: { message: '需要管理员权限', code: 'FORBIDDEN', status: 403 } },
    });
    expect(res.json).not.toHaveBeenCalled();
    expect(mockList).not.toHaveBeenCalled();
  });

  it('每一个路由都先做管理员校验：非管理员全部 403，不进 service', async () => {
    mockIsAdmin.mockResolvedValue(false);
    const routes = (router as unknown as RouterLike).stack.flatMap((layer) =>
      layer.route
        ? Object.keys(layer.route.methods ?? {}).map((method) => `${method} ${layer.route?.path}`)
        : []
    );
    expect(routes).toEqual(expect.arrayContaining(['post /:id/validate', 'post /import', 'delete /:id']));
    for (const label of routes) {
      const [method, path] = label.split(' ');
      const next = createNext();
      await getRouteHandler(router as unknown as RouterLike, path, method)(createRequest(), createResponse(), next);
      expect([label, errorResponse(next).status]).toEqual([label, 403]);
    }
  });

  it.each(BODY_ROUTES)('%s %s 前置入参校验：非对象体 400，对象体（含未知字段）原样放行', async (method, path) => {
    const validate = getBodyValidator(router as unknown as RouterLike, path, method);

    for (const body of [[], 'text', 1, null]) {
      const rejected = createNext();
      await validate(createRequest({ body }), createResponse(), rejected);
      expect(errorResponse(rejected)).toMatchObject({
        status: 400,
        body: { success: false, error: { code: 'VALIDATION_ERROR', status: 400 } },
      });
    }

    const passed = createNext();
    const req = createRequest({ body: { anything: 'kept', nested: { a: 1 } } });
    await validate(req, createResponse(), passed);
    expect(passed).toHaveBeenCalledWith();
    // passthrough：字段级规则归 service，校验层不裁剪、不改写
    expect(req.body).toEqual({ anything: 'kept', nested: { a: 1 } });
  });

  it('列表透传分页/筛选参数', async () => {
    mockList.mockResolvedValue({ items: [], pagination: { total: 0, page: 2, limit: 10 } });
    const handler = getRouteHandler(router as unknown as RouterLike, '/', 'get');
    const res = createResponse();
    const next = createNext();
    await handler(createRequest({ query: { page: '2', limit: '10', status: 'active', keyword: '线代' } }), res, next);
    expect(mockList).toHaveBeenCalledWith({ page: '2', limit: '10', status: 'active', keyword: '线代' });
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { items: [], pagination: { total: 0, page: 2, limit: 10 } } });
    expect(next).not.toHaveBeenCalled();
  });

  it('创建返回 201', async () => {
    mockCreate.mockResolvedValue({ id: 'p1', slug: 'linear-algebra' });
    const handler = getRouteHandler(router as unknown as RouterLike, '/', 'post');
    const res = createResponse();
    await handler(createRequest({ body: { slug: 'linear-algebra', title: '线性代数' } }), res, createNext());
    expect(mockCreate).toHaveBeenCalledWith({ slug: 'linear-algebra', title: '线性代数' }, 'admin-1');
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('业务错误按自带 status 交给全局处理（409 冲突，生产态文案照常返回）', async () => {
    mockUpdate.mockRejectedValue(new TopicPackError('该标识已被占用', 409));
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id', 'put');
    const res = createResponse();
    const next = createNext();
    await handler(createRequest({ params: { id: 'p1' }, body: { slug: 'taken' } }), res, next);
    expect(errorResponse(next, true)).toEqual({
      status: 409,
      body: { success: false, error: { message: '该标识已被占用', code: 'CONFLICT', status: 409 } },
    });
    expect(res.json).not.toHaveBeenCalled();
  });

  it('未知错误回落 500：兜底是对外可读的操作名，生产态不回吐原始报错', async () => {
    mockDetail.mockRejectedValue(new Error('boom /srv/secret/path'));
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id', 'get');
    const next = createNext();
    await handler(createRequest({ params: { id: 'p1' } }), createResponse(), next);
    expect(errorResponse(next, true)).toEqual({
      status: 500,
      body: { success: false, error: { message: '方向详情加载失败', code: 'INTERNAL_ERROR', status: 500 } },
    });
  });

  it('口令设置只回 hasAccessCode，不回哈希', async () => {
    mockSetCode.mockResolvedValue({ hasAccessCode: true });
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id/access-code', 'put');
    const res = createResponse();
    await handler(createRequest({ params: { id: 'p1' }, body: { code: 'secret' } }), res, createNext());
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { hasAccessCode: true } });
    await flush();
    expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain('secret');
  });

  it('资料源能力：未配置白名单时 localDir=false', async () => {
    const handler = getRouteHandler(router as unknown as RouterLike, '/source-capabilities', 'get');
    const res = createResponse();
    await handler(createRequest(), res, createNext());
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
    await handler(createRequest({ params: { id: 'p1' }, body: { count: 2 } }), res, createNext());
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
    const next = createNext();
    await handler(createRequest({ params: { id: 'p1', runId: 'run-1' } }), res, next);
    expect(errorResponse(next)).toMatchObject({
      status: 404,
      body: { success: false, error: { code: 'NOT_FOUND', message: '验课记录不属于该方向' } },
    });
    expect(res.json).not.toHaveBeenCalled();
  });

  it('上传没有收到文件：400（不进 service）', async () => {
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id/materials/upload', 'post');
    const next = createNext();
    await handler(createRequest({ params: { id: 'p1' }, files: [] }), createResponse(), next);
    expect(errorResponse(next)).toMatchObject({
      status: 400,
      body: { success: false, error: { code: 'BAD_REQUEST', message: '没有收到文件' } },
    });
    expect(mockSyncUpload).not.toHaveBeenCalled();
  });

  it('导出：GET 只读，响应即 bundle，并显式写导出审计（只记 meta 不落正文）', async () => {
    mockExport.mockResolvedValue({
      format: 'topic-pack',
      version: 1,
      pack: { slug: 'x' },
      materials: [{ displayName: 'a.md', markdown: 'SECRET BODY CONTENT' }],
      skipped: [],
    });
mockAuditLog.mockResolvedValue({});
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id/export', 'get');
    const res = createResponse();
    await handler(createRequest({
      params: { id: 'p1' },
      method: 'GET',
      originalUrl: '/api/admin/topic-packs/p1/export',
      ip: '127.0.0.1',
      headers: { 'user-agent': 'jest-agent' },
    }), res, createNext());
    expect(res.json).toHaveBeenCalledWith({ success: true, data: expect.objectContaining({ format: 'topic-pack' }) });

    expect(mockAuditLog).toHaveBeenCalledTimes(1);
    const audit = mockAuditLog.mock.calls[0][0] as Record<string, unknown>;
    expect(audit).toMatchObject({
      action: 'topic-pack-export',
      targetType: 'topic_pack',
      targetId: 'p1',
      method: 'GET',
      path: '/api/admin/topic-packs/p1/export',
      statusCode: 200,
      success: true,
    });
    const requestJson = String(audit.requestJson);
    expect(requestJson).toContain('"materials":1');
    expect(requestJson).toContain('"markdownChars":19');
    expect(requestJson).not.toContain('SECRET BODY CONTENT');
  });

  it('导入路由在鉴权链后按 50mb 单独解析 JSON，且 validateBody 仍在 handler 前', () => {
    expect(TOPIC_PACK_IMPORT_BODY_LIMIT).toBe('50mb');
    expect(isTopicPackImportRequest('POST', '/api/admin/topic-packs/import')).toBe(true);
    expect(isTopicPackImportRequest('POST', '/api/admin/topic-packs/import/')).toBe(true);
    expect(isTopicPackImportRequest('POST', '/api/admin/topic-packs/import-extra')).toBe(false);
    expect(isTopicPackImportRequest('GET', '/api/admin/topic-packs/import')).toBe(false);
    const stack = getRouteStack(router as unknown as RouterLike, '/import', 'post');
    expect(stack.length).toBeGreaterThanOrEqual(3);
    expect(typeof stack[stack.length - 2].handle).toBe('function');
  });

  it('导入：非法内容按业务状态交给全局处理（400），不落 500', async () => {
    mockImport.mockRejectedValue(new TopicPackError('导入内容不是专题包格式', 400));
    const handler = getRouteHandler(router as unknown as RouterLike, '/import', 'post');
    const next = createNext();
    await handler(createRequest({ body: { format: 'oops' } }), createResponse(), next);
    expect(errorResponse(next)).toEqual({
      status: 400,
      body: { success: false, error: { message: '导入内容不是专题包格式', code: 'BAD_REQUEST', status: 400 } },
    });
  });

  it('重建索引：POST /:id/reindex 返回最新 AtlasSummary，非管理员 403', async () => {
    mockReindex.mockResolvedValue({
      status: 'indexing',
      totalDocs: 48,
      briefReadyCount: 12,
      vectorReadyCount: 10,
      clusterCount: 4,
      uncoveredScopeItems: [],
      updatedAt: '2026-12-26T08:00:00.000Z',
    });
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id/reindex', 'post');
    const res = createResponse();
    await handler(createRequest({ params: { id: 'p1' } }), res, createNext());
    expect(mockReindex).toHaveBeenCalledWith('p1');
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: expect.objectContaining({ status: 'indexing', totalDocs: 48 }),
    });
  });
});

describe('专题资料上传的 multer 错误映射', () => {
  it('超限/字段错误映射成可操作中文文案（不再落成 500）', () => {
    expect(topicPackUploadErrorMessage({ code: 'LIMIT_FILE_SIZE' })).toContain('10MB');
    expect(topicPackUploadErrorMessage({ code: 'LIMIT_FILE_COUNT' })).toContain('10 个文件');
    expect(topicPackUploadErrorMessage({ code: 'LIMIT_UNEXPECTED_FILE' })).toContain('files');
    expect(topicPackUploadErrorMessage(new Error('boom'))).toBeNull();
  });

  it('upload 路由在 handler 前挂了 multer 错误映射中间件', () => {
    const stack = getRouteStack(router as unknown as RouterLike, '/:id/materials/upload', 'post');
    expect(stack.length).toBeGreaterThanOrEqual(2);
  });
});

describe('专题包解析并发闸门（D5-10）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetMaterialParseGateForTests();
    mockIsAdmin.mockResolvedValue(true);
  });

  afterEach(() => {
    resetMaterialParseGateForTests();
  });

  function occupyAllSlots(): void {
    for (let i = 0; i < MAX_CONCURRENT_MATERIAL_PARSES; i += 1) {
      expect(tryAcquireMaterialParseSlot()).toBe(true);
    }
  }

  it('上传在槽位占满时返回 429，不进入 service，也不占新槽位', async () => {
    occupyAllSlots();
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id/materials/upload', 'post');
    const next = createNext();
    const res = createResponse();
    await handler(
      createRequest({
        params: { id: 'p1' },
        files: [{ originalname: 'a.md', buffer: Buffer.from('# a') }],
      }),
      res,
      next
    );
    const payload = errorResponse(next);
    expect(payload.status).toBe(429);
    expect(payload.body.error).toMatchObject({ code: 'MATERIAL_PARSE_BUSY', status: 429 });
    expect(mockSyncUpload).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    expect(getActiveMaterialParseCount()).toBe(MAX_CONCURRENT_MATERIAL_PARSES);
  });

  it('本地目录 / MCP / 导入同步共用同一闸门：槽位占满时一律 429', async () => {
    occupyAllSlots();
    const cases: Array<[string, string, Record<string, unknown>, jest.Mock]> = [
      ['post', '/:id/materials/sync-local', { params: { id: 'p1' }, body: { path: 'kb' } }, mockSyncLocal],
      ['post', '/:id/materials/sync-mcp', { params: { id: 'p1' }, body: { toolId: 'kb:search' } }, mockSyncMcp],
      ['post', '/import', { body: { format: 'topic-pack' } }, mockImport],
    ];
    for (const [method, path, request, service] of cases) {
      const handler = getRouteHandler(router as unknown as RouterLike, path, method);
      const next = createNext();
      const res = createResponse();
      await handler(createRequest(request), res, next);
      const payload = errorResponse(next);
      expect([path, payload.status]).toEqual([path, 429]);
      expect(payload.body.error).toMatchObject({ code: 'MATERIAL_PARSE_BUSY' });
      expect(service).not.toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
    }
  });

  it('上传完成（含 service 抛错）后释放槽位，后续请求可继续', async () => {
    mockSyncUpload.mockResolvedValueOnce({ added: [], updated: [], removed: [], failed: [] });
    const handler = getRouteHandler(router as unknown as RouterLike, '/:id/materials/upload', 'post');
    const res = createResponse();
    await handler(
      createRequest({
        params: { id: 'p1' },
        files: [{ originalname: 'a.md', buffer: Buffer.from('# a') }],
      }),
      res,
      createNext()
    );
    expect(mockSyncUpload).toHaveBeenCalledTimes(1);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: expect.objectContaining({ added: [] }) });
    expect(getActiveMaterialParseCount()).toBe(0);

    mockSyncUpload.mockRejectedValueOnce(new Error('boom'));
    const next = createNext();
    await handler(
      createRequest({
        params: { id: 'p1' },
        files: [{ originalname: 'a.md', buffer: Buffer.from('# a') }],
      }),
      createResponse(),
      next
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(getActiveMaterialParseCount()).toBe(0);
  });
});
