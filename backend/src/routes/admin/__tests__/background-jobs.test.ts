/**
 * 管理端后台任务队列运维路由（审计 B-07）：
 * GET / 列表与状态计数；POST /:id/requeue 重排 failed/cancelled；POST /:id/cancel 取消 pending。
 * service 层 mock（真实查询语义在 service 单测/schema 保证），此处锁路由契约与错误映射。
 */
export {};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 路由捕获桩需要任意参数
type RouteHandler = (...args: any[]) => unknown;

const routes: Record<string, RouteHandler[]> = {};
const mockList = jest.fn();
const mockRequeue = jest.fn();
const mockGet = jest.fn();
const mockCancel = jest.fn();

const mockRouter = () => ({
  get: (path: string, ...handlers: RouteHandler[]) => { routes[`GET ${path}`] = handlers; },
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

// 校验中间件单独测试（core/validation 自有单测）；这里直接放行，只验证 handler 契约。
jest.mock('../../../core/validation', () => ({
  validateQuery: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock('../../../services/jobs/background-job.service', () => ({
  listBackgroundJobs: (...args: unknown[]) => mockList(...args),
  requeueBackgroundJob: (...args: unknown[]) => mockRequeue(...args),
  getBackgroundJob: (...args: unknown[]) => mockGet(...args),
  cancelBackgroundJob: (...args: unknown[]) => mockCancel(...args),
}));

require('../background-jobs');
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

async function run(method: 'GET' | 'POST', path: string, req: { query?: unknown; params?: unknown }) {
  const res = createResponse();
  const handlers = routes[`${method} ${path}`];
  if (!handlers?.length) throw new Error(`route not registered: ${method} ${path}`);
  const next = jest.fn((error?: unknown) => {
    if (error !== undefined) {
      const payload = toErrorPayload(error, false);
      res.status(payload.status).json(payload.body);
    }
  });
  await handlers[handlers.length - 1]({ query: {}, params: {}, ...req }, res, next);
  return { res, next };
}

beforeEach(() => {
  mockList.mockReset();
  mockRequeue.mockReset();
  mockGet.mockReset();
  mockCancel.mockReset();
});

describe('GET /api/admin/background-jobs', () => {
  it('返回队列列表与各状态计数，透传筛选条件', async () => {
    mockList.mockResolvedValue({
      items: [{ id: 'job-1', jobType: 'path.stage-design', status: 'failed', attempts: 5, maxAttempts: 5, lastError: 'boom' }],
      counts: { pending: 0, running: 0, completed: 3, failed: 1, cancelled: 0 },
      limit: 50,
    });
    const { res, next } = await run('GET', '/', { query: { status: 'failed', limit: 50 } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(mockList).toHaveBeenCalledWith({ status: 'failed', jobType: undefined, limit: 50 });
    expect(res.body).toMatchObject({ success: true, data: { counts: { failed: 1 }, limit: 50 } });
    expect(res.body.data.items[0]).toMatchObject({ id: 'job-1', status: 'failed', lastError: 'boom' });
  });
});

describe('POST /api/admin/background-jobs/:id/requeue', () => {
  it('failed 行重排成功返回 pending', async () => {
    mockRequeue.mockResolvedValue({ ok: true, job: { id: 'job-1', status: 'pending', attempts: 0 } });
    const { res, next } = await run('POST', '/:id/requeue', { params: { id: 'job-1' } });
    expect(next).not.toHaveBeenCalled();
    expect(mockRequeue).toHaveBeenCalledWith('job-1');
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, data: { id: 'job-1', status: 'pending' } });
  });

  it('任务不存在 → 404', async () => {
    mockRequeue.mockResolvedValue({ ok: false, reason: 'not_found' });
    const { res } = await run('POST', '/:id/requeue', { params: { id: 'missing' } });
    expect(res.statusCode).toBe(404);
    expect(res.body.success).toBe(false);
  });

  it('非 failed/cancelled（如 running/completed）→ 409 并带当前状态说明', async () => {
    mockRequeue.mockResolvedValue({ ok: false, reason: 'not_requeueable', status: 'running' });
    const { res } = await run('POST', '/:id/requeue', { params: { id: 'job-2' } });
    expect(res.statusCode).toBe(409);
    expect(String(res.body.error?.message || '')).toContain('running');
    expect(res.body.error?.message).toContain('failed / cancelled');
  });
});

describe('POST /api/admin/background-jobs/:id/cancel', () => {
  it('pending 任务取消成功', async () => {
    mockGet.mockResolvedValue({ id: 'job-3', status: 'pending' });
    mockCancel.mockResolvedValue(true);
    const { res, next } = await run('POST', '/:id/cancel', { params: { id: 'job-3' } });
    expect(next).not.toHaveBeenCalled();
    expect(mockCancel).toHaveBeenCalledWith('job-3');
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, data: { id: 'job-3', status: 'cancelled' } });
  });

  it('任务不存在 → 404', async () => {
    mockGet.mockResolvedValue(null);
    const { res } = await run('POST', '/:id/cancel', { params: { id: 'missing' } });
    expect(res.statusCode).toBe(404);
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it('running 任务不可取消 → 409（交给租约过期回收）', async () => {
    mockGet.mockResolvedValue({ id: 'job-4', status: 'running' });
    mockCancel.mockResolvedValue(false);
    const { res } = await run('POST', '/:id/cancel', { params: { id: 'job-4' } });
    expect(res.statusCode).toBe(409);
    expect(String(res.body.error?.message || '')).toContain('running');
  });
});
