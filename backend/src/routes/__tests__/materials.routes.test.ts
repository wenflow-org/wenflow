const mockSave = jest.fn();
const mockList = jest.fn();
const mockRead = jest.fn();
const mockDelete = jest.fn();
const mockStats = jest.fn();
const mockRecall = jest.fn();
const mockUsage = jest.fn();
const mockSemanticEnabled = jest.fn(() => true);

jest.mock('../../services/materials/material-upload.service', () => ({
  __esModule: true,
  saveUploadedMaterial: (...args: unknown[]) => mockSave(...args),
  listMaterials: (...args: unknown[]) => mockList(...args),
  readMaterial: (...args: unknown[]) => mockRead(...args),
  deleteMaterial: (...args: unknown[]) => mockDelete(...args),
  getMaterialLibraryStats: (...args: unknown[]) => mockStats(...args),
}));
jest.mock('../../services/materials/material-semantic.service', () => ({
  __esModule: true,
  isMaterialSemanticEnabled: () => mockSemanticEnabled(),
  recallMaterialChunks: (...args: unknown[]) => mockRecall(...args),
}));
jest.mock('../../services/materials/material-usage.service', () => ({
  __esModule: true,
  getMaterialUsageMap: (...args: unknown[]) => mockUsage(...args),
}));
jest.mock('../../utils/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));

import router from '../materials.routes';
import { toErrorPayload } from '../../core/app-error';
import {
  MAX_CONCURRENT_MATERIAL_PARSES,
  releaseMaterialParseSlot,
  resetMaterialParseGateForTests,
  tryAcquireMaterialParseSlot,
} from '../../services/materials/parse-gate';

type RouteLayer = {
  route?: {
    path?: string;
    methods?: Record<string, boolean | undefined>;
    stack: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
};

function getRouteHandler(method: 'post' | 'get' | 'delete', routePath: string) {
  const stack = (router as unknown as { stack: RouteLayer[] }).stack;
  const layer = stack.find(
    (item: RouteLayer) => item.route?.path === routePath && item.route?.methods?.[method]
  );
  if (!layer?.route) throw new Error(`Route not found: ${method} ${routePath}`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function createResponse() {
  const res: { status: jest.Mock; json: jest.Mock } = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

type ErrorResponse = { status: (code: number) => { json: (payload: unknown) => unknown } };

function createNext(res: ErrorResponse) {
  return (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false);
      res.status(payload.status).json(payload.body);
    }
  };
}

function createRequest(overrides: Record<string, unknown> = {}) {
  return { user: { userId: 'user-1' }, params: {}, body: {}, query: {}, ...overrides };
}

beforeEach(() => {
  jest.clearAllMocks();
  resetMaterialParseGateForTests();
});

describe('POST /api/materials', () => {
  it('未认证 → 401', async () => {
    const res = createResponse();
    await getRouteHandler('post', '/')(createRequest({ user: undefined }), res, createNext(res));
    expect(res.status).toHaveBeenCalledWith(401);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('没带文件 → 400', async () => {
    const res = createResponse();
    await getRouteHandler('post', '/')(createRequest(), res, createNext(res));
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: { message: '没有收到文件', code: 'BAD_REQUEST', status: 400 },
    });
  });

  it('解析成功 → 200 返回记录', async () => {
    mockSave.mockResolvedValue({ ok: true, record: { id: 'm1', name: '笔记.txt' } });
    const res = createResponse();
    await getRouteHandler('post', '/')(
      createRequest({ file: { originalname: 'notes.txt', buffer: Buffer.from('x') } }),
      res,
      createNext(res)
    );
    expect(mockSave).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', originalName: 'notes.txt' })
    );
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { id: 'm1', name: '笔记.txt' } });
  });

  it('S-6：并发解析超过上限 → 429 且不调用 save；完成后恢复可上传', async () => {
    const resolvers: Array<(value: unknown) => void> = [];
    mockSave.mockImplementation(() => new Promise((resolve) => { resolvers.push(resolve); }));
    const makeReq = () => createRequest({ file: { originalname: 'a.txt', buffer: Buffer.from('x') } });
    const r1 = createResponse();
    const r2 = createResponse();
    const p1 = getRouteHandler('post', '/')(makeReq(), r1, createNext(r1));
    const p2 = getRouteHandler('post', '/')(makeReq(), r2, createNext(r2));
    const r3 = createResponse();
    await getRouteHandler('post', '/')(makeReq(), r3, createNext(r3));
    expect(r3.status).toHaveBeenCalledWith(429);
    expect(r3.json).toHaveBeenCalledWith({
      success: false,
      error: { message: '资料解析任务较多，请稍后重试', code: 'MATERIAL_PARSE_BUSY', status: 429 },
    });
    expect(mockSave).toHaveBeenCalledTimes(2);
    resolvers.forEach((resolve) => resolve({ ok: true, record: { id: 'm1', name: 'a.txt' } }));
    await Promise.all([p1, p2]);
    mockSave.mockResolvedValue({ ok: true, record: { id: 'm2', name: 'b.txt' } });
    const r4 = createResponse();
    await getRouteHandler('post', '/')(makeReq(), r4, createNext(r4));
    expect(r4.status).not.toHaveBeenCalledWith(429);
    expect(r4.json).toHaveBeenCalledWith({ success: true, data: { id: 'm2', name: 'b.txt' } });
  });

  it('用户上传与专题包共用同一解析闸门：专题包占满槽位时上传直接 429', async () => {
    // 模拟专题包上传/导入/同步占满共享闸门（这些入口在 routes/admin/topic-packs.ts 使用同一模块）。
    for (let i = 0; i < MAX_CONCURRENT_MATERIAL_PARSES; i += 1) {
      expect(tryAcquireMaterialParseSlot()).toBe(true);
    }
    try {
      const res = createResponse();
      await getRouteHandler('post', '/')(
        createRequest({ file: { originalname: 'a.txt', buffer: Buffer.from('x') } }),
        res,
        createNext(res)
      );
      expect(res.status).toHaveBeenCalledWith(429);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: { message: '资料解析任务较多，请稍后重试', code: 'MATERIAL_PARSE_BUSY', status: 429 },
      });
      expect(mockSave).not.toHaveBeenCalled();
    } finally {
      for (let i = 0; i < MAX_CONCURRENT_MATERIAL_PARSES; i += 1) releaseMaterialParseSlot();
    }
  });

  it('被拒收 → 400 且带机器可判的 reason', async () => {
    mockSave.mockResolvedValue({ ok: false, reason: 'no_text_layer', message: '没有可提取的文本' });
    const res = createResponse();
    await getRouteHandler('post', '/')(
      createRequest({ file: { originalname: 'scan.pdf', buffer: Buffer.from('x') } }),
      res,
      createNext(res)
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: {
        message: '没有可提取的文本',
        code: 'BAD_REQUEST',
        status: 400,
        details: { reason: 'no_text_layer' },
      },
    });
  });
});

describe('GET /api/materials', () => {
  it('返回当前用户的资料列表 + 容量统计', async () => {
    mockList.mockReturnValue([{ id: 'm1' }]);
    mockStats.mockReturnValue({ total: 1, uploadCount: 1, webCount: 0, totalBytes: 12, quotaBytes: 100 });
    const res = createResponse();
    await getRouteHandler('get', '/')(createRequest(), res, createNext(res));
    expect(mockList).toHaveBeenCalledWith('user-1');
    expect(mockStats).toHaveBeenCalledWith('user-1');
    expect(mockUsage).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: {
        items: [{ id: 'm1' }],
        library: { total: 1, uploadCount: 1, webCount: 0, totalBytes: 12, quotaBytes: 100 },
      },
    });
  });

  it('?usage=1 → 投影每份资料的使用关系', async () => {
    mockList.mockReturnValue([{ id: 'm1' }, { id: 'm2' }]);
    mockStats.mockReturnValue({ total: 2, uploadCount: 2, webCount: 0, totalBytes: 24, quotaBytes: 100 });
    mockUsage.mockResolvedValue(
      new Map([
        ['m1', { pathCount: 1, adoptedPathCount: 1, refCount: 2, paths: [{ pathId: 'p1', pathTitle: '路径一', adopted: true, refCount: 2, updatedAt: null }] }],
      ])
    );
    const res = createResponse();
    await getRouteHandler('get', '/')(createRequest({ query: { usage: '1' } }), res, createNext(res));
    expect(mockUsage).toHaveBeenCalledWith('user-1');
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: {
        items: [
          expect.objectContaining({ id: 'm1', usage: expect.objectContaining({ pathCount: 1, refCount: 2 }) }),
          expect.objectContaining({ id: 'm2', usage: null }),
        ],
        library: { total: 2, uploadCount: 2, webCount: 0, totalBytes: 24, quotaBytes: 100 },
      },
    });
  });
});

describe('DELETE /api/materials/:id', () => {
  it('不存在 → 404', () => {
    mockDelete.mockReturnValue(false);
    const res = createResponse();
    getRouteHandler('delete', '/:id')(createRequest({ params: { id: 'nope' } }), res, createNext(res));
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('删除成功 → 200（侧车清理已收口在 store 层，路由不再单独调用）', () => {
    mockDelete.mockReturnValue(true);
    const res = createResponse();
    getRouteHandler('delete', '/:id')(createRequest({ params: { id: 'm1' } }), res, createNext(res));
    expect(mockDelete).toHaveBeenCalledWith('user-1', 'm1');
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { id: 'm1' } });
  });
});

describe('GET /api/materials/:id/recall（单资料语义召回）', () => {
  it('缺查询词 → 400', async () => {
    const res = createResponse();
    await getRouteHandler('get', '/:id/recall')(createRequest({ params: { id: 'm1' }, query: {} }), res, createNext(res));
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockRecall).not.toHaveBeenCalled();
  });

  it('命中 → 200 返回 hits + enabled', async () => {
    mockRecall.mockResolvedValue([{ materialId: 'm1', chunkId: 'c-1', text: '原文', score: 0.8 }]);
    const res = createResponse();
    await getRouteHandler('get', '/:id/recall')(
      createRequest({ params: { id: 'm1' }, query: { q: '健康', topK: '3' } }),
      res,
      createNext(res)
    );
    expect(mockRecall).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', query: '健康', materialIds: ['m1'], topK: 3 })
    );
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { enabled: true, hits: [{ materialId: 'm1', chunkId: 'c-1', text: '原文', score: 0.8 }] },
    });
  });
});

describe('GET /api/materials/recall（跨库语义召回）', () => {
  it('缺查询词 → 400', async () => {
    const res = createResponse();
    await getRouteHandler('get', '/recall')(createRequest({ query: {} }), res, createNext(res));
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('命中 → 200（不限定 materialIds）', async () => {
    mockRecall.mockResolvedValue([{ materialId: 'm2', chunkId: 'c-2', text: 'B', score: 0.5 }]);
    const res = createResponse();
    await getRouteHandler('get', '/recall')(createRequest({ query: { q: '光合作用' } }), res, createNext(res));
    expect(mockRecall).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1', query: '光合作用', topK: 6 }));
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { enabled: true, hits: [{ materialId: 'm2', chunkId: 'c-2', text: 'B', score: 0.5 }] },
    });
  });

  it('语义层关停 → enabled=false 且仍 200', async () => {
    mockSemanticEnabled.mockReturnValue(false);
    mockRecall.mockResolvedValue([]);
    const res = createResponse();
    await getRouteHandler('get', '/recall')(createRequest({ query: { q: 'x' } }), res, createNext(res));
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { enabled: false, hits: [] } });
  });
});
