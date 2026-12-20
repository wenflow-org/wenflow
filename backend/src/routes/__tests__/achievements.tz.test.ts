process.env.JWT_SECRET = 'test-jwt-secret-with-at-least-thirty-two-characters';

type RouteHandler = (...args: unknown[]) => unknown;
const routes: Record<string, RouteHandler> = {};

interface MockResponse {
  headers: Record<string, string>;
  body: unknown;
  setHeader(name: string, value: string): void;
  json(payload: unknown): MockResponse;
  send(payload: unknown): MockResponse;
}

jest.mock('express', () => ({
  __esModule: true,
  default: {
    Router: () => ({
      use: jest.fn(),
      get: (path: string, handler: RouteHandler) => {
        routes[`GET ${path}`] = handler;
      },
    }),
  },
}));

const mockGetAll = jest.fn();
jest.mock('../../services/achievements/achievement.service', () => ({
  __esModule: true,
  default: { getAllAchievementsWithStatus: (...args: unknown[]) => mockGetAll(...args) },
}));
jest.mock('../../middleware/auth.middleware', () => ({ authMiddleware: jest.fn() }));
jest.mock('../../middleware/require-user', () => ({ requireUser: () => ({ userId: 'u1' }) }));

import '../achievements';

function createResponse(): MockResponse {
  return {
    headers: {},
    body: undefined,
    setHeader(name: string, value: string) { this.headers[name] = value; },
    json(payload: unknown) { this.body = payload; return this; },
    send(payload: unknown) { this.body = payload; return this; },
  };
}

async function call(query: Record<string, unknown>) {
  const req = { user: { userId: 'u1' }, query };
  const res = createResponse();
  await routes['GET /all'](req, res, jest.fn());
  return res;
}

describe('GET /achievements/all：浏览器 tz 透传（P0 连续天数口径）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetAll.mockResolvedValue([]);
  });

  it('tz=UTC / Asia/Shanghai 原样传给成就统计', async () => {
    const utc = await call({ tz: 'UTC' });
    expect(utc.body).toEqual({ success: true, data: [] });
    expect(mockGetAll).toHaveBeenLastCalledWith('u1', 'UTC');

    await call({ tz: 'Asia/Shanghai' });
    expect(mockGetAll).toHaveBeenLastCalledWith('u1', 'Asia/Shanghai');
  });

  it('缺省或非法 tz 传 undefined → service 回落应用时区 Asia/Shanghai（旧调用方不变）', async () => {
    await call({});
    expect(mockGetAll).toHaveBeenLastCalledWith('u1', undefined);

    await call({ tz: '' });
    expect(mockGetAll).toHaveBeenLastCalledWith('u1', undefined);

    await call({ tz: 'Mars/Olympus' });
    expect(mockGetAll).toHaveBeenLastCalledWith('u1', undefined);

    await call({ tz: 'America/Los_Angeles' });
    expect(mockGetAll).toHaveBeenLastCalledWith('u1', 'America/Los_Angeles');
  });
});
