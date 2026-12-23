// F-03：带 sid 的 access token 按 user_sessions 行校验；登出/吊销后旧 access 401，其它设备不受影响；
// 无 sid 的修复前旧 token 保持兼容（不触发会话查询）。
export {}

process.env.JWT_SECRET = 'test-jwt-secret-with-at-least-thirty-two-characters'

const mockIsUserSessionActive = jest.fn()
const mockRotateUserSession = jest.fn()

jest.mock('../../services/auth/user-session.service', () => ({
  __esModule: true,
  isUserSessionActive: (...args: unknown[]) => mockIsUserSessionActive(...args),
  rotateUserSession: (...args: unknown[]) => mockRotateUserSession(...args)
}))

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    users: { findUnique: jest.fn(async () => ({ deletedAt: null, tokenVersion: 0 })) },
    projection_access_grants: { findUnique: jest.fn(), update: jest.fn() }
  }
}))

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
}))

import type { Request, Response, NextFunction } from 'express'
import { authMiddleware } from '../auth.middleware'
import { signAccessToken, signRefreshToken } from '../../utils/session-token'

interface MockRequest {
  headers: Record<string, string>
  cookies: Record<string, string>
  user?: { userId: string; email: string; isAdmin?: boolean; sessionType?: string }
}

function createResponse() {
  return {
    statusCode: 200,
    body: undefined as unknown,
    cookie: jest.fn(),
    clearCookie: jest.fn(),
    status(code: number) { this.statusCode = code; return this },
    json(payload: unknown) { this.body = payload; return this }
  }
}

const accessRequest = (token: string): MockRequest => ({ headers: { authorization: `Bearer ${token}` }, cookies: {} })

describe('F-03：access token 会话吊销', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockIsUserSessionActive.mockResolvedValue(true)
  })

  it('带 sid 且会话活跃 → 放行，并按 sid 校验', async () => {
    const token = signAccessToken('user-1', 'alice', 0, 'sid-active')
    const req = accessRequest(token)
    const res = createResponse()
    const next = jest.fn()
    await authMiddleware(req as unknown as Request, res as unknown as Response, next as unknown as NextFunction)
    expect(mockIsUserSessionActive).toHaveBeenCalledWith('user-1', 'sid-active', 0)
    expect(next).toHaveBeenCalledTimes(1)
    expect(req.user?.userId).toBe('user-1')
  })

  it('带 sid 但会话已吊销（登出后旧 access）→ 401 SESSION_INVALID，不放行', async () => {
    mockIsUserSessionActive.mockResolvedValue(false)
    const token = signAccessToken('user-1', 'alice', 0, 'sid-revoked')
    const req = accessRequest(token)
    const res = createResponse()
    const next = jest.fn()
    await authMiddleware(req as unknown as Request, res as unknown as Response, next as unknown as NextFunction)
    expect(res.statusCode).toBe(401)
    expect((res.body as { error?: { code?: string } })?.error?.code).toBe('SESSION_INVALID')
    expect(next).not.toHaveBeenCalled()
  })

  it('多设备：只拒绝被吊销的 sid，另一设备会话继续放行', async () => {
    mockIsUserSessionActive.mockImplementation(async (_userId: string, sid: string) => sid === 'sid-device-a')
    const activeReq = accessRequest(signAccessToken('user-1', 'alice', 0, 'sid-device-a'))
    const revokedReq = accessRequest(signAccessToken('user-1', 'alice', 0, 'sid-device-b'))
    const next = jest.fn()
    await authMiddleware(activeReq as unknown as Request, createResponse() as unknown as Response, next as unknown as NextFunction)
    expect(next).toHaveBeenCalledTimes(1)
    const revokedRes = createResponse()
    await authMiddleware(revokedReq as unknown as Request, revokedRes as unknown as Response, next as unknown as NextFunction)
    expect(revokedRes.statusCode).toBe(401)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('修复前旧 access（无 sid）保持兼容：不查询会话、照常放行', async () => {
    const token = signAccessToken('user-1', 'alice', 0)
    const req = accessRequest(token)
    const res = createResponse()
    const next = jest.fn()
    await authMiddleware(req as unknown as Request, res as unknown as Response, next as unknown as NextFunction)
    expect(mockIsUserSessionActive).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('静默刷新：refresh payload 的 sid 透传到新 access token（轮换后仍可被登出吊销）', async () => {
    mockRotateUserSession.mockResolvedValue('rotated')
    const refreshToken = signRefreshToken('user-1', 0, 'sid-keep')
    const req: MockRequest = { headers: {}, cookies: { wenflow_refresh_token: refreshToken } }
    const res = createResponse()
    const next = jest.fn()
    await authMiddleware(req as unknown as Request, res as unknown as Response, next as unknown as NextFunction)
    expect(next).toHaveBeenCalledTimes(1)
    const accessCookieCall = (res.cookie as jest.Mock).mock.calls.find((call) => call[0] === 'wenflow_token')
    expect(accessCookieCall).toBeDefined()
    const decoded = JSON.parse(Buffer.from(String(accessCookieCall?.[1]).split('.')[1], 'base64url').toString('utf8'))
    expect(decoded.sid).toBe('sid-keep')
    expect(mockRotateUserSession).toHaveBeenCalledWith(refreshToken, expect.any(String), expect.objectContaining({ userId: 'user-1' }))
  })
})
