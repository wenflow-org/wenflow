/**
 * 开放专题包只读路由（学习者侧入口链接核验）的契约：只透传 slug 与口令，
 * 错误交给全局错误处理输出统一信封（2026-12-15 对齐 develop：路由内不再手写 4xx/5xx）。
 */
export {};

const mockGetPack = jest.fn();
const mockGetMaterials = jest.fn();

jest.mock('../../services/topic-pack/topic-pack.service', () => ({
  __esModule: true,
  getPublicTopicPack: (...args: unknown[]) => mockGetPack(...args),
  getPublicTopicPackMaterials: (...args: unknown[]) => mockGetMaterials(...args),
}));

import router from '../topic-packs.routes';
import { toErrorPayload } from '../../core/app-error';

type RouteHandler = (req: unknown, res: unknown, next?: unknown) => unknown;
interface RouteLayer {
  route?: { path: string; methods?: Record<string, boolean>; stack: Array<{ handle: RouteHandler }> };
}
interface RouterLike {
  stack: RouteLayer[];
}

type MockResponse = { status: jest.Mock<MockResponse, unknown[]>; json: jest.Mock<MockResponse, unknown[]> };
type NextFn = jest.Mock<void, unknown[]>;

function getRouteHandler(r: RouterLike, path: string, method: string): RouteHandler {
  const layer = r.stack.find((item) => item.route?.path === path && item.route?.methods?.[method]);
  if (!layer?.route) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function createResponse(): MockResponse {
  const res = {} as MockResponse;
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
}

const createNext = (): NextFn => jest.fn<void, unknown[]>();

/** 路由按数字 status 识别业务错误，不认类——与服务层的错误保持同一契约。 */
class ServiceError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function errorResponse(next: NextFn, production = false) {
  expect(next).toHaveBeenCalledTimes(1);
  return toErrorPayload(next.mock.calls[0][0], production);
}

describe('topic-packs 只读路由', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('入口元信息：只把 slug 与口令交给 service，原样返回数据', async () => {
    mockGetPack.mockResolvedValue({ slug: 'demo', title: '演示专题' });
    const handler = getRouteHandler(router as unknown as RouterLike, '/:slug', 'get');
    const res = createResponse();
    await handler({ params: { slug: 'demo' }, query: { code: ' abc ' } }, res, createNext());
    expect(mockGetPack).toHaveBeenCalledWith('demo', ' abc ');
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { slug: 'demo', title: '演示专题' } });
  });

  it('资料 chips：query 上的口令不是字符串时按空口令处理', async () => {
    mockGetMaterials.mockResolvedValue({ items: [] });
    const handler = getRouteHandler(router as unknown as RouterLike, '/:slug/materials', 'get');
    const res = createResponse();
    await handler({ params: { slug: 'demo' }, query: { code: ['a', 'b'] } }, res, createNext());
    expect(mockGetMaterials).toHaveBeenCalledWith('demo', '');
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { items: [] } });
  });

  it('口令错误 / 方向不存在：按 service 的状态码交给全局处理（403 / 404）', async () => {
    for (const [message, status] of [['访问口令不正确', 403], ['方向不存在', 404]] as const) {
      mockGetPack.mockRejectedValue(new ServiceError(message, status));
      const handler = getRouteHandler(router as unknown as RouterLike, '/:slug', 'get');
      const res = createResponse();
      const next = createNext();
      await handler({ params: { slug: 'demo' }, query: {} }, res, next);
      expect(errorResponse(next)).toMatchObject({
        status,
        body: { success: false, error: { message, status } },
      });
      expect(res.json).not.toHaveBeenCalled();
    }
  });

  it('未知错误回落 500：兜底文案生产态可读，不回吐原始报错', async () => {
    mockGetMaterials.mockRejectedValue(new Error('boom /srv/secret/path'));
    const handler = getRouteHandler(router as unknown as RouterLike, '/:slug/materials', 'get');
    const next = createNext();
    await handler({ params: { slug: 'demo' }, query: {} }, createResponse(), next);
    expect(errorResponse(next, true)).toEqual({
      status: 500,
      body: { success: false, error: { message: '方向加载失败', code: 'INTERNAL_ERROR', status: 500 } },
    });
  });
});
