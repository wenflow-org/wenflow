/**
 * GET /api/admin/users/:id/lock-status（管理端只读登录锁定态）：
 * - 路由用 name + email 两套登录 key 查询并合并；
 * - 账号级 locked 与来源 IP 级 nameIpLocked 分开返回，UI 不会把 name+IP 限流误读成整账号锁定；
 * - 非管理员 403、用户不存在 404，不能把「查不到」伪装成未锁定。
 */
type Handler = (req: unknown, res: unknown, next: (error?: unknown) => void) => Promise<unknown> | unknown

function chain(handlers: Handler[]): Handler {
  return async (req, res, outerNext?: (err?: unknown) => unknown) => {
    for (const handler of handlers) {
      let advanced = false; let failed = false; let forwarded: unknown;
      await handler(req, res, (err?: unknown) => {
        if (err !== undefined) { failed = true; forwarded = err; return; }
        advanced = true;
      });
      if (failed) { if (outerNext) return outerNext(forwarded); throw forwarded; }
      if (!advanced) return;
    }
  };
}

const getHandlers = new Map<string, Handler>()

jest.mock('express', () => ({
  __esModule: true,
  default: {
    Router: () => ({
      use: jest.fn(),
      get: (path: string, ...handlers: Handler[]) => { getHandlers.set(path, chain(handlers)); },
      post: jest.fn(),
      put: jest.fn(),
      delete: jest.fn(),
      patch: jest.fn(),
    }),
  },
}))

const mockCheckIsAdmin = jest.fn()
jest.mock('../../services/admin/admin-access.service', () => ({
  checkIsAdmin: (...args: unknown[]) => mockCheckIsAdmin(...args),
}))

const mockFindUserDetailForAdmin = jest.fn()
jest.mock('../../services/users/user.repo', () => ({
  findUsersForAdminList: jest.fn(),
  countUsersWhere: jest.fn(),
  findUserDetailForAdmin: (...args: unknown[]) => mockFindUserDetailForAdmin(...args),
  findUserByEmail: jest.fn(),
  createUser: jest.fn(),
  updateUser: jest.fn(),
  findUserEditableFields: jest.fn(),
  countActiveAdmins: jest.fn(),
  findVirtualLearnerUserIds: jest.fn(),
  findActiveAdminIdsInBatch: jest.fn(),
  findBatchDeleteTargets: jest.fn(),
  softDeleteUsersBatch: jest.fn(),
  findUserForRoleAudit: jest.fn(),
  findUserDeleteTarget: jest.fn(),
  findUserRestoreTarget: jest.fn(),
}))

jest.mock('../../services/admin/admin-session.service', () => ({ revokeAdminSessions: jest.fn() }))
jest.mock('../../services/auth/user-session.service', () => ({ revokeAllUserSessions: jest.fn() }))
jest.mock('../../middleware/auth.middleware', () => ({ authMiddleware: jest.fn() }))
jest.mock('../../middleware/audit-context', () => ({
  setAuditAction: jest.fn(), setAuditBefore: jest.fn(), setAuditAfter: jest.fn(),
}))

const mockGetLoginLockoutStatus = jest.fn()
const mockMergeLoginLockoutStatuses = jest.fn()
jest.mock('../../middleware/login-rate-limit.middleware', () => ({
  clearLoginLockout: jest.fn(),
  getLoginLockoutStatus: (...args: unknown[]) => mockGetLoginLockoutStatus(...args),
  mergeLoginLockoutStatuses: (...args: unknown[]) => mockMergeLoginLockoutStatuses(...args),
}))

jest.mock('../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }))
jest.mock('../../utils/test-account', () => ({ buildNonVirtualUserWhere: jest.fn(() => ({})), isTestAccountUser: jest.fn(() => false) }))
jest.mock('bcryptjs', () => ({ __esModule: true, default: { hash: jest.fn(), compare: jest.fn() } }))

import '../admin/users'

function createResponse() {
  return {
    body: undefined as unknown,
    statusCode: undefined as number | undefined,
    status(code: number) { this.statusCode = code; return this },
    json(payload: unknown) { this.body = payload; return this },
  }
}

const lockStatusHandler = () => {
  const handler = getHandlers.get('/:id/lock-status')
  expect(handler).toBeDefined()
  return handler as Handler
}

const STATUS_UNLOCKED = { locked: false, accountLocked: false, nameIpLocked: false, remainingSeconds: 0, scopes: [], checkedAt: '2026-12-20T00:00:00.000Z' }
const STATUS_LOCKED = { locked: true, accountLocked: true, nameIpLocked: true, remainingSeconds: 300, scopes: ['user'], checkedAt: '2026-12-20T00:00:00.000Z' }

describe('GET /admin/users/:id/lock-status', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCheckIsAdmin.mockResolvedValue(true)
    mockFindUserDetailForAdmin.mockResolvedValue({ id: 'u1', name: '张三', email: 'zhang@example.com' })
    mockGetLoginLockoutStatus.mockResolvedValue(STATUS_UNLOCKED)
    mockMergeLoginLockoutStatuses.mockImplementation((states: unknown[]) => states[0] ?? STATUS_UNLOCKED)
  })

  it('按 name 与 email 两套登录 key 查询并合并，返回账号级锁定与剩余秒数', async () => {
    mockGetLoginLockoutStatus.mockImplementation(async (key: string) => (key === '张三' ? STATUS_LOCKED : STATUS_UNLOCKED))
    const res = createResponse()
    const next = jest.fn()
    await lockStatusHandler()({ params: { id: 'u1' }, user: { userId: 'admin-1' } }, res, next)

    expect(mockFindUserDetailForAdmin).toHaveBeenCalledWith('u1', true)
    expect(mockGetLoginLockoutStatus).toHaveBeenCalledTimes(2)
    expect(mockGetLoginLockoutStatus).toHaveBeenCalledWith('张三')
    expect(mockGetLoginLockoutStatus).toHaveBeenCalledWith('zhang@example.com')
    expect(mockMergeLoginLockoutStatuses).toHaveBeenCalledTimes(1)
    expect(next).not.toHaveBeenCalled()
    expect(res.body).toMatchObject({
      success: true,
      data: { userId: 'u1', locked: true, accountLocked: true, remainingSeconds: 300, scopes: ['user'] },
    })
  })

  it('只有 name+IP 桶满时：返回 nameIpLocked=true、locked=false（不把来源受限说成整账号锁定）', async () => {
    const nameIpOnly = { ...STATUS_UNLOCKED, nameIpLocked: true, remainingSeconds: 420, scopes: ['user'] }
    mockGetLoginLockoutStatus.mockResolvedValue(nameIpOnly)
    const res = createResponse()
    await lockStatusHandler()({ params: { id: 'u1' }, user: { userId: 'admin-1' } }, res, jest.fn())
    expect(res.body).toMatchObject({ success: true, data: { locked: false, accountLocked: false, nameIpLocked: true, remainingSeconds: 420 } })
  })

  it('非管理员：403 且不查询锁定；不把无权访问显示成未锁定', async () => {
    mockCheckIsAdmin.mockResolvedValue(false)
    const res = createResponse()
    const next = jest.fn()
    await lockStatusHandler()({ params: { id: 'u1' }, user: { userId: 'not-admin' } }, res, next)
    expect(next).toHaveBeenCalledTimes(1)
    const err = next.mock.calls[0][0] as { status?: number; code?: string }
    expect(err.status).toBe(403)
    expect(err.code).toBe('FORBIDDEN')
    expect(mockGetLoginLockoutStatus).not.toHaveBeenCalled()
  })

  it('用户不存在：404（读取失败不伪装成未锁定）', async () => {
    mockFindUserDetailForAdmin.mockResolvedValue(null)
    const res = createResponse()
    const next = jest.fn()
    await lockStatusHandler()({ params: { id: 'missing' }, user: { userId: 'admin-1' } }, res, next)
    expect(next).toHaveBeenCalledTimes(1)
    const err = next.mock.calls[0][0] as { status?: number; code?: string }
    expect(err.status).toBe(404)
    expect(err.code).toBe('NOT_FOUND')
    expect(mockGetLoginLockoutStatus).not.toHaveBeenCalled()
  })

  it('底层查询抛错：交给全局错误中间件，不返回未锁定', async () => {
    mockGetLoginLockoutStatus.mockRejectedValue(new Error('db down'))
    const res = createResponse()
    const next = jest.fn()
    await lockStatusHandler()({ params: { id: 'u1' }, user: { userId: 'admin-1' } }, res, next)
    expect(next).toHaveBeenCalledTimes(1)
    expect(res.body).toBeUndefined()
  })
})
