/**
 * 管理端成就接口的去游戏化改名兼容回归（2026-12-16）。
 *
 * - /definitions：旧 title（知识小成/学习达人…）解锁行计入当前定义 unlockCount；
 * - /records：旧记录 title 按当前规范名展示；
 * - /grant：旧 title 记录 / 稳定记录 id 命中时 409 去重，不创建记录、不重复发 XP。
 *
 * 直接取 Express 路由 handler 调用（与 admin-lists.sort.test.ts 同法），全程 mock prisma。
 */

type RouteHandler = (...args: unknown[]) => unknown;

interface RouteLayer {
  route?: {
    path?: string;
    methods?: Record<string, boolean | undefined>;
    stack?: Array<{ handle: RouteHandler }>;
  };
}

const mockAchGroupBy = jest.fn();
const mockAchFindMany = jest.fn();
const mockAchCount = jest.fn();
const mockAchFindUnique = jest.fn();
const mockAchFindFirst = jest.fn();
const mockAchCreate = jest.fn();
const mockUserFindUnique = jest.fn();
const mockUserUpdate = jest.fn();
const mockAddXp = jest.fn(async (..._args: unknown[]) => undefined);
const mockTx = {
  achievements: { create: mockAchCreate },
  users: { update: mockUserUpdate },
};

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    achievements: {
      groupBy: mockAchGroupBy,
      findMany: mockAchFindMany,
      count: mockAchCount,
      findUnique: mockAchFindUnique,
      findFirst: mockAchFindFirst,
      create: mockAchCreate,
    },
    users: { findUnique: mockUserFindUnique, update: mockUserUpdate },
    $transaction: jest.fn(),
  },
}));

jest.mock('../../../middleware/auth.middleware', () => ({ authMiddleware: jest.fn() }));
jest.mock('../../../middleware/audit-context', () => ({
  setAuditAction: jest.fn(),
  setAuditBefore: jest.fn(),
  setAuditAfter: jest.fn(),
}));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../services/admin/admin-access.service', () => ({
  checkIsAdmin: jest.fn(async () => true),
}));
jest.mock('../../../services/users/user.repo', () => ({
  findUserIdOnly: jest.fn(async () => ({ id: 'u1' })),
}));
jest.mock('../../../utils/test-account', () => ({
  buildNonVirtualUserWhere: jest.fn(async () => ({ isVirtualLearner: false })),
}));
jest.mock('../../../services/achievements/achievement.service', () => ({
  __esModule: true,
  default: {
    addXp: (...args: unknown[]) => mockAddXp(...args),
    checkAndUnlockAchievements: jest.fn(async () => []),
  },
}));
jest.mock('../../../utils/with-transaction', () => ({
  withTransaction: (fn: (tx: unknown) => Promise<unknown>) => fn(mockTx),
}));

import achievementsRouter from '../achievements';
import { toErrorPayload } from '../../../core/app-error';

function getRouteHandler(router: unknown, path: string, method: string): RouteHandler {
  const stack = (router as { stack?: RouteLayer[] }).stack ?? [];
  const layer = stack.find(
    (item) => item.route?.path === path && item.route?.methods?.[method]
  );
  const handler = layer?.route?.stack?.[layer.route.stack.length - 1]?.handle;
  if (!handler) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`);
  return handler;
}

type TestResponse = {
  statusCode: number;
  body: unknown;
  status: jest.Mock;
  json: jest.Mock;
};

function createResponse(): TestResponse {
  const res: TestResponse = { statusCode: 200, body: undefined, status: jest.fn(), json: jest.fn() };
  res.status.mockImplementation((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.json.mockImplementation((payload: unknown) => {
    res.body = payload;
    return res;
  });
  return res;
}

async function run(handler: RouteHandler, req: unknown): Promise<TestResponse> {
  const res = createResponse();
  const next = (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false);
      res.status(payload.status).json(payload.body);
    }
  };
  await handler(req, res, next);
  return res;
}

function adminReq(body: unknown = {}) {
  return {
    query: {} as Record<string, unknown>,
    user: { userId: 'admin-1' },
    headers: {},
    body,
    params: {},
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAchFindUnique.mockResolvedValue(null);
  mockAchFindFirst.mockResolvedValue(null);
  mockAchFindMany.mockResolvedValue([]);
  mockAchCount.mockResolvedValue(0);
});

describe('GET /admin/achievements/definitions（旧名计数归到新定义）', () => {
  it('旧 title 与当前 title 的 groupBy 计数合并到同一成就定义', async () => {
    mockAchGroupBy.mockResolvedValue([
      { type: 'mastery', title: '知识小成', _count: { _all: 2 } },
      { type: 'mastery', title: '知识积累', _count: { _all: 1 } },
      { type: 'milestone', title: '学习达人', _count: { _all: 3 } },
      { type: 'streak', title: '月度冠军', _count: { _all: 4 } },
    ]);

    const res = await run(getRouteHandler(achievementsRouter, '/definitions', 'get'), adminReq());
    expect(res.statusCode).toBe(200);

    const body = res.body as {
      success: boolean;
      data: Array<{ id: string; name: string; unlockCount: number }>;
    };
    const byId = new Map(body.data.map((d) => [d.id, d]));
    expect(byId.get('ktl_5')).toMatchObject({ name: '知识积累', unlockCount: 3 });
    expect(byId.get('task_50')).toMatchObject({ name: '学习进阶', unlockCount: 3 });
    expect(byId.get('streak_30')).toMatchObject({ name: '月度坚持', unlockCount: 4 });
    expect(byId.get('ktl_7')?.unlockCount).toBe(0);
  });
});

describe('GET /admin/achievements/records（旧 title 展示归一）', () => {
  it('历史旧名记录按当前规范名展示，其他字段与行数不变', async () => {
    const earnedAt = new Date('2026-11-01T08:00:00.000Z');
    const createdAt = new Date('2026-10-01T08:00:00.000Z');
    const base = {
      userId: 'u1',
      description: '',
      iconUrl: null,
      completed: true,
      earnedAt,
      unlockedAt: earnedAt,
      createdAt,
      users: { id: 'u1', name: '小明', email: 'a@example.com', isVirtualLearner: false },
    };
    mockAchFindMany.mockResolvedValue([
      { ...base, id: 'ach_u1_ktl_5', type: 'mastery', title: '知识小成', xpReward: 100 },
      { ...base, id: 'ach_u1_task_50', type: 'milestone', title: '学习达人', xpReward: 200 },
      // 2026-12-21 改归学习效率：历史记录 type 仍是 mastery，展示要归一为 efficiency（否则仍显示大脑图标）
      { ...base, id: 'ach_u1_speed_learner', type: 'mastery', title: '速成高手', xpReward: 150 },
    ]);
    mockAchCount.mockResolvedValue(3);

    const res = await run(getRouteHandler(achievementsRouter, '/records', 'get'), adminReq());
    expect(res.statusCode).toBe(200);
    const body = res.body as {
      data: { records: Array<{ id: string; title: string; type: string; xpReward: number }>; pagination: { total: number } };
    };
    expect(body.data.records.map((r) => [r.id, r.title, r.type])).toEqual([
      ['ach_u1_ktl_5', '知识积累', 'mastery'],
      ['ach_u1_task_50', '学习进阶', 'milestone'],
      // 只有『速成高手』的旧 mastery 归一到 efficiency；其它 mastery 记录原样保留
      ['ach_u1_speed_learner', '速成高手', 'efficiency'],
    ]);
    expect(body.data.pagination.total).toBe(3);
  });
});

describe('POST /admin/achievements/grant（旧记录去重，不重复发 XP）', () => {
  it('旧 title 记录存在（稳定 id 未命中）时 409，不创建记录、不 addXp', async () => {
    mockUserFindUnique.mockResolvedValue({ id: 'u1', isVirtualLearner: false });
    mockAchFindUnique.mockResolvedValue(null);
    mockAchFindFirst.mockResolvedValue({ id: 'legacy-row', userId: 'u1', type: 'mastery', title: '知识小成' });

    const req = adminReq({ userId: 'u1', achievementId: 'ktl_5' });
    const res = await run(getRouteHandler(achievementsRouter, '/grant', 'post'), req);

    expect(res.statusCode).toBe(409);
    expect(mockAchFindUnique).toHaveBeenCalledWith({ where: { id: 'ach_u1_ktl_5' } });
    expect(mockAchFindFirst).toHaveBeenCalledWith({
      where: { userId: 'u1', type: 'mastery', title: { in: ['知识积累', '知识小成'] } },
    });
    expect(mockAchCreate).not.toHaveBeenCalled();
    expect(mockAddXp).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it('稳定记录 id 命中时直接 409，不再按标题查', async () => {
    mockUserFindUnique.mockResolvedValue({ id: 'u1', isVirtualLearner: false });
    mockAchFindUnique.mockResolvedValue({ id: 'ach_u1_ktl_5', userId: 'u1', type: 'mastery', title: '知识小成' });

    const res = await run(getRouteHandler(achievementsRouter, '/grant', 'post'), adminReq({ userId: 'u1', achievementId: 'ktl_5' }));

    expect(res.statusCode).toBe(409);
    expect(mockAchFindFirst).not.toHaveBeenCalled();
    expect(mockAchCreate).not.toHaveBeenCalled();
    expect(mockAddXp).not.toHaveBeenCalled();
  });

  it('无旧记录时正常发放：写稳定主键 + 当前规范名，并只发一次 XP', async () => {
    mockUserFindUnique.mockResolvedValue({ id: 'u1', isVirtualLearner: false });
    mockAchFindUnique.mockResolvedValue(null);
    mockAchFindFirst.mockResolvedValue(null);
    mockAchCreate.mockResolvedValue({ id: 'ach_u1_ktl_5' });

    const res = await run(getRouteHandler(achievementsRouter, '/grant', 'post'), adminReq({ userId: 'u1', achievementId: 'ktl_5' }));

    expect(res.statusCode).toBe(200);
    expect(mockAchCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: 'ach_u1_ktl_5',
        userId: 'u1',
        type: 'mastery',
        title: '知识积累',
        xpReward: 100,
      }),
    });
    expect(mockAddXp).toHaveBeenCalledTimes(1);
    expect(mockAddXp).toHaveBeenCalledWith('u1', 100, mockTx);
  });
});
