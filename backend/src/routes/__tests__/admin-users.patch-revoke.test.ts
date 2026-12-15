/**
 * PATCH /api/admin/users/:id 会话吊销边界（审计 P1）：
 * 只有实际改密才允许吊销管理员/用户会话；仅改 name/xp/email 等资料字段不得把用户踢下线。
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

const patchHandlers: Handler[] = []

jest.mock('express', () => ({
  __esModule: true,
  default: {
    Router: () => ({
      use: jest.fn(),
      get: jest.fn(),
      post: jest.fn(),
      put: jest.fn(),
      delete: jest.fn(),
      patch: (path: string, ...handlers: Handler[]) => {
        if (path === '/:id') patchHandlers.push(chain(handlers))
      },
    }),
  },
}))

const mockCheckIsAdmin = jest.fn()
jest.mock('../../services/admin/admin-access.service', () => ({
  checkIsAdmin: (...args: unknown[]) => mockCheckIsAdmin(...args),
}))

const mockFindUserEditableFields = jest.fn()
const mockUpdateUser = jest.fn()
jest.mock('../../services/users/user.repo', () => ({
  findUsersForAdminList: jest.fn(),
  countUsersWhere: jest.fn(),
  findUserDetailForAdmin: jest.fn(),
  findUserByEmail: jest.fn(async () => null),
  createUser: jest.fn(),
  updateUser: (...args: unknown[]) => mockUpdateUser(...args),
  findUserEditableFields: (...args: unknown[]) => mockFindUserEditableFields(...args),
  countActiveAdmins: jest.fn(async () => 2),
  findVirtualLearnerUserIds: jest.fn(),
  findActiveAdminIdsInBatch: jest.fn(),
  findBatchDeleteTargets: jest.fn(),
  softDeleteUsersBatch: jest.fn(),
  findUserForRoleAudit: jest.fn(),
  findUserDeleteTarget: jest.fn(),
  findUserRestoreTarget: jest.fn(),
}))

const mockRevokeAdminSessions = jest.fn()
jest.mock('../../services/admin/admin-session.service', () => ({
  revokeAdminSessions: (...args: unknown[]) => mockRevokeAdminSessions(...args),
}))

const mockRevokeAllUserSessions = jest.fn()
jest.mock('../../services/auth/user-session.service', () => ({
  revokeAllUserSessions: (...args: unknown[]) => mockRevokeAllUserSessions(...args),
}))

jest.mock('../../middleware/auth.middleware', () => ({
  authMiddleware: jest.fn(),
}))

jest.mock('../../middleware/audit-context', () => ({
  setAuditAction: jest.fn(),
  setAuditBefore: jest.fn(),
  setAuditAfter: jest.fn(),
}))

jest.mock('../../middleware/login-rate-limit.middleware', () => ({
  clearLoginLockout: jest.fn(),
}))

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

jest.mock('../../utils/test-account', () => ({
  buildNonVirtualUserWhere: jest.fn(() => ({})),
  isTestAccountUser: jest.fn(() => false),
}))

jest.mock('bcryptjs', () => ({
  __esModule: true,
  default: { hash: jest.fn(async () => 'new-hash'), compare: jest.fn() },
}))

import '../admin/users'

function createResponse() {
  return {
    body: undefined as unknown,
    statusCode: undefined as number | undefined,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload
      return this
    },
  }
}

const handler = () => {
  expect(patchHandlers).toHaveLength(1)
  return patchHandlers[0]
}

describe('PATCH /admin/users/:id 仅在改密时吊销会话', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCheckIsAdmin.mockResolvedValue(true)
    mockFindUserEditableFields.mockResolvedValue({ id: 'user-2', isAdmin: false, email: 'old@example.com' })
    mockUpdateUser.mockResolvedValue({ id: 'user-2' })
  })

  it('仅修改 name/xp 不吊销管理员/用户会话', async () => {
    const res = createResponse()
    await handler()({
      params: { id: 'user-2' },
      user: { userId: 'admin-1' },
      body: { name: '新名字', xp: 100 },
    }, res, jest.fn())

    expect(mockUpdateUser).toHaveBeenCalledTimes(1)
    expect(mockRevokeAdminSessions).not.toHaveBeenCalled()
    expect(mockRevokeAllUserSessions).not.toHaveBeenCalled()
    expect(res.body).toMatchObject({ success: true })
  })

  it('实际改密仍吊销管理员与用户会话', async () => {
    const res = createResponse()
    await handler()({
      params: { id: 'user-2' },
      user: { userId: 'admin-1' },
      body: { password: 'NewPass123' },
    }, res, jest.fn())

    expect(mockUpdateUser).toHaveBeenCalledTimes(1)
    expect(mockRevokeAdminSessions).toHaveBeenCalledWith({ adminId: 'user-2', revokedAt: null })
    expect(mockRevokeAllUserSessions).toHaveBeenCalledWith('user-2')
  })
})