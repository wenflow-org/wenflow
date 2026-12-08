/**
 * 重置令牌一次性占用的并发正确性（审计 P0-2）：
 * 旧实现先 findFirst 校验、事务内按 id 无条件写 usedAt —— 两个并发请求可同时通过。
 * 修复后必须按 usedAt IS NULL 做条件更新，抢占失败整笔回滚且不得改密码/吊销会话。
 */
const mockResetFindFirst = jest.fn()
const mockTxUpdateMany = jest.fn()
const mockTxUserUpdate = jest.fn()
const mockRevokeAllUserSessions = jest.fn()
const mockTransaction = jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
  password_reset_tokens: { updateMany: mockTxUpdateMany },
  users: { update: mockTxUserUpdate },
}))

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    password_reset_tokens: { findFirst: mockResetFindFirst },
    $transaction: mockTransaction,
  },
}))

jest.mock('../../../utils/with-transaction', () => ({
  withTransaction: (callback: (tx: unknown) => Promise<unknown>) => mockTransaction(callback),
}))

jest.mock('bcryptjs', () => ({
  __esModule: true,
  default: {
    hash: jest.fn(async () => 'new-hash'),
    compare: jest.fn(),
  },
}))

jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

jest.mock('../../auth/password-reset-mailer', () => ({
  getPasswordResetMailProvider: jest.fn(() => null),
}))

jest.mock('../../../utils/test-account', () => ({
  isLoginBlockedSyntheticUser: jest.fn(() => false),
}))

jest.mock('../../../utils/session-token', () => ({
  signSessionToken: jest.fn(),
  verifySessionToken: jest.fn(),
  signAccessToken: jest.fn(),
  signRefreshToken: jest.fn(),
  verifyAccessToken: jest.fn(),
  verifyRefreshToken: jest.fn(),
}))

jest.mock('../../auth/user-session.service', () => ({
  registerUserSession: jest.fn(),
  revokeAllUserSessions: (...args: unknown[]) => mockRevokeAllUserSessions(...args),
  pruneUserSessions: jest.fn(),
}))

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-at-least-32-characters'

const { default: authService, ResetTokenInvalidError } = require('../auth.service') as {
  default: { resetPassword: (token: string, password: string) => Promise<void> }
  ResetTokenInvalidError: new () => Error
}

const record = {
  id: 'prt-1',
  userId: 'user-1',
  tokenHash: 'hash',
  usedAt: null,
  expiresAt: new Date('2026-12-01T01:00:00.000Z'),
}

describe('AuthService.resetPassword 令牌一次性占用', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockResetFindFirst.mockResolvedValue(record)
    mockTxUpdateMany.mockResolvedValue({ count: 1 })
    mockTxUserUpdate.mockResolvedValue({})
  })

  it('抢占成功：先按 usedAt IS NULL 占位，再改密码并吊销会话', async () => {
    await authService.resetPassword('raw-token', 'NewPass123')

    expect(mockTxUpdateMany).toHaveBeenCalledWith({
      where: { id: 'prt-1', usedAt: null },
      data: { usedAt: expect.any(Date) },
    })
    expect(mockTxUserUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'user-1' },
      data: expect.objectContaining({ password: 'new-hash', tokenVersion: { increment: 1 } }),
    }))
    expect(mockRevokeAllUserSessions).toHaveBeenCalledWith('user-1')
  })

  it('抢占失败（并发请求已用掉令牌）：整笔拒绝，不改密码、不吊销会话', async () => {
    mockTxUpdateMany.mockResolvedValue({ count: 0 })

    await expect(authService.resetPassword('raw-token', 'NewPass123'))
      .rejects.toBeInstanceOf(ResetTokenInvalidError)

    expect(mockTxUserUpdate).not.toHaveBeenCalled()
    expect(mockRevokeAllUserSessions).not.toHaveBeenCalled()
  })
})