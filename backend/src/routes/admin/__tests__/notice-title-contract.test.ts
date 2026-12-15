/**
 * 通知 / 公告标题契约（2026-12-01 全项目审计 P2）：
 * 管理端表单与两个 API 共用 50 字上限；超限返回 400，不静默截断。
 */
export {};

type RouteHandler = (...args: unknown[]) => unknown;

/** 依次执行路由中间件链：mock 捕获全部 handler，含 validateBody */
function chain(handlers: RouteHandler[]): RouteHandler {
  return (async (req, res, outerNext?: (err?: unknown) => unknown) => {
    for (const handler of handlers) {
      let advanced = false
      let forwarded: unknown
      let failed = false
      await handler(req, res, (err?: unknown) => {
        if (err !== undefined) {
          failed = true
          forwarded = err
          return
        }
        advanced = true
      })
      if (failed) {
        if (outerNext) return outerNext(forwarded)
        throw forwarded
      }
      if (!advanced) return
    }
  }) as RouteHandler
}


const routesByRouter: Array<Record<string, RouteHandler>> = [];

jest.mock('express', () => ({
  __esModule: true,
  default: {
    Router: () => {
      const routes: Record<string, RouteHandler> = {};
      routesByRouter.push(routes);
      return {
        use: jest.fn(),
        get: jest.fn(),
        patch: jest.fn(),
        delete: jest.fn(),
        post: (path: string, ...handlers: RouteHandler[]) => {
          routes[`POST ${path}`] = chain(handlers);
        },
        put: (path: string, ...handlers: RouteHandler[]) => {
          routes[`PUT ${path}`] = chain(handlers);
        },
      };
    },
  },
}));

const mockCreateAnnouncement = jest.fn();
const mockUpdateAnnouncement = jest.fn();
jest.mock('../../../services/admin/announcement.repo', () => ({
  listAnnouncements: jest.fn(),
  createAnnouncement: (...args: unknown[]) => mockCreateAnnouncement(...args),
  updateAnnouncement: (...args: unknown[]) => mockUpdateAnnouncement(...args),
  findAnnouncementById: jest.fn(),
  deleteAnnouncement: jest.fn(),
  findAdminNamesByIds: jest.fn(),
}));

const mockCreateNotifications = jest.fn();
jest.mock('../../../services/notifications/notification.repo', () => ({
  listNotificationsForAdmin: jest.fn(),
  countNotificationsWhere: jest.fn(),
  countUnreadNotificationsWhere: jest.fn(),
  findNotificationById: jest.fn(),
  deleteNotification: jest.fn(),
  createNotifications: (...args: unknown[]) => mockCreateNotifications(...args),
  markNotificationRead: jest.fn(),
}));

jest.mock('../../../services/users/user.repo', () => ({
  findUserIdOnly: jest.fn(),
  listLearnerIds: jest.fn(async () => [{ id: 'u1' }]),
}));

jest.mock('../../../services/admin/admin-access.service', () => ({
  checkIsAdmin: jest.fn(async () => true),
}));

jest.mock('../../../middleware/auth.middleware', () => ({ authMiddleware: jest.fn() }));
jest.mock('../../../middleware/audit-context', () => ({
  setAuditAction: jest.fn(),
  setAuditBefore: jest.fn(),
  setAuditAfter: jest.fn(),
}));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

require('../announcements');
require('../notifications');
const { toErrorPayload } = require('../../../core/app-error') as typeof import('../../../core/app-error');

const announcementRoutes = routesByRouter.find((r) => r['PUT /:id/publish']);
const notificationRoutes = routesByRouter.find((r) => r['POST /'] && !r['PUT /:id/publish']);

interface TestResponse {
  statusCode: number;
  body: Record<string, unknown>;
  status(code: number): TestResponse;
  json(payload: Record<string, unknown>): TestResponse;
}

function createResponse(): TestResponse {
  const res: TestResponse = {
    statusCode: 200,
    body: {},
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: Record<string, unknown>) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

async function run(
  routes: Record<string, RouteHandler> | undefined,
  key: string,
  body: Record<string, unknown> = {},
  params: Record<string, unknown> = {}
) {
  if (!routes) throw new Error(`router not captured for ${key}`);
  const handler = routes[key];
  if (!handler) throw new Error(`route not registered: ${key}`);
  const req = {
    params,
    body,
    query: {},
    user: { userId: 'admin_test', name: '管理员' },
  };
  const res = createResponse();
  const next = (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false);
      res.status(payload.status).json(payload.body as unknown as Record<string, unknown>);
    }
  };
  await handler(req, res, next);
  return res;
}

function announcementRow(title: string) {
  return {
    id: 'a1',
    title,
    body: '正文',
    severity: 'info',
    status: 'draft',
    audience: 'all',
    publishedAt: null,
    expiresAt: null,
    createdBy: '管理员',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCreateAnnouncement.mockResolvedValue(announcementRow('标题'));
  mockUpdateAnnouncement.mockResolvedValue(announcementRow('标题'));
  mockCreateNotifications.mockResolvedValue({ count: 1 });
});

describe('公告标题长度契约', () => {
  it('新建 51 字 → 400，且不落库', async () => {
    const res = await run(announcementRoutes, 'POST /', {
      title: '字'.repeat(51),
      body: '正文',
    });
    expect(res.statusCode).toBe(400);
    const error = res.body.error as { message?: string } | undefined;
    expect(String(error?.message)).toContain('50');
    expect(mockCreateAnnouncement).not.toHaveBeenCalled();
  });

  it('新建 50 字 → 200，落库前 trim', async () => {
    const title = '字'.repeat(50);
    const res = await run(announcementRoutes, 'POST /', {
      title: `  ${title}  `,
      body: '正文',
    });
    expect(res.statusCode).toBe(200);
    expect(mockCreateAnnouncement).toHaveBeenCalledWith({
      data: expect.objectContaining({ title }),
    });
  });

  it('编辑 51 字 → 400，且不更新', async () => {
    const res = await run(
      announcementRoutes,
      'PUT /:id',
      { title: '字'.repeat(51), body: '正文', severity: 'info' },
      { id: 'a1' }
    );
    expect(res.statusCode).toBe(400);
    expect(mockUpdateAnnouncement).not.toHaveBeenCalled();
  });
});

describe('站内通知标题长度契约', () => {
  it('51 字 → 400，且不发送', async () => {
    const res = await run(notificationRoutes, 'POST /', {
      title: '字'.repeat(51),
      scope: 'all',
    });
    expect(res.statusCode).toBe(400);
    const error = res.body.error as { message?: string } | undefined;
    expect(String(error?.message)).toContain('50');
    expect(mockCreateNotifications).not.toHaveBeenCalled();
  });

  it('50 字 → 200，落库前 trim（不再静默 slice 到 200）', async () => {
    const title = '字'.repeat(50);
    const res = await run(notificationRoutes, 'POST /', {
      title: `  ${title}  `,
      scope: 'all',
    });
    expect(res.statusCode).toBe(200);
    expect(mockCreateNotifications).toHaveBeenCalledWith({
      data: [expect.objectContaining({ title })],
    });
  });
});
