/**
 * 健康中心路由测试（GET /、GET /summary、POST /fix）
 * service 层 mock（结构/分支已在 health-center.service.test.ts / health-center-summary.service.test.ts 覆盖）。
 */

const mockGetReport = jest.fn();
const mockRunFix = jest.fn();
const mockGetSummary = jest.fn();

jest.mock('../../../services/platform/health-center.service', () => ({
  createHealthCenterDbAdapter: () => ({}),
  buildHealthCenterFixDeps: () => ({}),
  getHealthCenterReport: (...args: unknown[]) => mockGetReport(...args),
  runHealthCenterFix: (...args: unknown[]) => mockRunFix(...args),
}));

jest.mock('../../../services/platform/health-center-summary.service', () => ({
  getHealthCenterSummaryReport: (...args: unknown[]) => mockGetSummary(...args),
}));

import router from '../health-center';
import { toErrorPayload } from '../../../core/app-error';

interface RouterLayer {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
    stack?: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
}

interface MockResponse {
  status: jest.Mock;
  json: jest.Mock;
}

function getRouteHandler(path: string, method: 'get' | 'post') {
  const stack = (router as unknown as { stack: RouterLayer[] }).stack;
  const layer = stack.find((item) => item.route?.path === path && item.route?.methods?.[method]);
  if (!layer?.route?.stack) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`);
  const routeStack = layer.route.stack;
  const handle = routeStack[routeStack.length - 1].handle;
  return (req: unknown, res: MockResponse, next?: (err?: unknown) => void) =>
    handle(req, res, next ?? createNext(res));
}

function createResponse(): MockResponse {
  const res: MockResponse = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

function createNext(res: ReturnType<typeof createResponse>) {
  return (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false);
      res.status(payload.status).json(payload.body);
    }
  };
}

describe('admin health-center routes', () => {
  beforeEach(() => jest.clearAllMocks());

  it('GET / 返回统一清单（默认走缓存；?refresh=1 强制重算）', async () => {
    const report = { generatedAt: 'x', summary: { total: 9, ok: 9, warn: 0, error: 0, fixable: 0, autoFixed: 0 }, items: [] };
    mockGetReport.mockResolvedValue(report);

    const handler = getRouteHandler('/', 'get');
    const res = createResponse();
    await handler({ query: {} }, res);
    expect(mockGetReport).toHaveBeenCalledWith(expect.anything(), { skipCache: false });
    expect(res.json).toHaveBeenCalledWith({ success: true, data: report });

    await handler({ query: { refresh: '1' } }, res);
    expect(mockGetReport).toHaveBeenLastCalledWith(expect.anything(), { skipCache: true });
  });

  it('GET / 失败 → 500', async () => {
    mockGetReport.mockRejectedValue(new Error('boom'));
    const handler = getRouteHandler('/', 'get');
    const res = createResponse();
    await handler({ query: {} }, res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it('GET /summary 返回巡检聚合（默认走缓存；?refresh=1 强制重算）', async () => {
    const summary = {
      generatedAt: 'x',
      health: { summary: { total: 13 }, items: [], abnormal: 0 },
      drift: { contract: 0, hash: 0, runtime: 0 },
      reconciliation: { total: 0 },
      completion: { distribution: {}, live: 0 },
      global: { total: 0, aux: 0, mainline: 0, handlerOnly: 0, abnormalSkills: 0 },
    };
    mockGetSummary.mockResolvedValue(summary);

    const handler = getRouteHandler('/summary', 'get');
    const res = createResponse();
    await handler({ query: {} }, res);
    expect(mockGetSummary).toHaveBeenCalledWith(expect.anything(), { skipCache: false });
    expect(res.json).toHaveBeenCalledWith({ success: true, data: summary });

    await handler({ query: { refresh: '1' } }, res);
    expect(mockGetSummary).toHaveBeenLastCalledWith(expect.anything(), { skipCache: true });
  });

  it('GET /summary 失败 → 500', async () => {
    mockGetSummary.mockRejectedValue(new Error('summary boom'));
    const handler = getRouteHandler('/summary', 'get');
    const res = createResponse();
    await handler({ query: {} }, res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it('POST /fix 缺 id → 400', async () => {
    const handler = getRouteHandler('/fix', 'post');
    const res = createResponse();
    await handler({ body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockRunFix).not.toHaveBeenCalled();
  });

  it('POST /fix manual 类 → 409 + 指引', async () => {
    mockRunFix.mockResolvedValue({ ok: false, id: 'w1-active', status: 409, error: 'w1-active 属人工决策类', fixHint: '指引' });
    const handler = getRouteHandler('/fix', 'post');
    const res = createResponse();
    await handler({ body: { id: 'w1-active' }, user: { userId: 'admin-1' } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: { message: 'w1-active 属人工决策类', fixHint: '指引' } });
    expect(mockRunFix).toHaveBeenCalledWith(expect.objectContaining({ id: 'w1-active', actorId: 'admin-1' }));
  });

  it('POST /fix fixable → 200 + 修复结果', async () => {
    mockRunFix.mockResolvedValue({ ok: true, id: 'w4-corehash', fixed: true, backupDir: 'prompts/backups/health-fix/t', gitCommitHint: '需 git 提交', before: {}, after: {} });
    const handler = getRouteHandler('/fix', 'post');
    const res = createResponse();
    await handler({ body: { id: 'w4-corehash' }, user: { userId: 'admin-1' } }, res);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ success: true, data: expect.objectContaining({ id: 'w4-corehash', fixed: true }) });
  });

  it('POST /fix 执行异常 → 500', async () => {
    mockRunFix.mockRejectedValue(new Error('fix boom'));
    const handler = getRouteHandler('/fix', 'post');
    const res = createResponse();
    await handler({ body: { id: 'w4-corehash' } }, res);
    expect(res.status).toHaveBeenCalledWith(500);
  });
});
