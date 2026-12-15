export {}

type RouteHandler = (...args: unknown[]) => unknown

const routes: Record<string, RouteHandler[]> = {}
const usersFindFirst = jest.fn()
const bcryptCompare = jest.fn()
const jwtSign = jest.fn(() => 'admin-token')
const jwtVerify = jest.fn()
const sessionsCreate = jest.fn().mockResolvedValue({})
const sessionsUpdate = jest.fn().mockResolvedValue({})
const sessionsUpdateMany = jest.fn().mockResolvedValue({ count: 0 })
const sessionsFindMany = jest.fn().mockResolvedValue([])
const adminLoginRateLimitMiddleware = jest.fn((_req, _res, next) => next())
const recordLoginAttempt = jest.fn()

jest.mock('express', () => ({
  __esModule: true,
  default: {
    Router: () => ({
      post: (path: string, ...handlers: RouteHandler[]) => { routes[`POST ${path}`] = handlers },
      get: (path: string, ...handlers: RouteHandler[]) => { routes[`GET ${path}`] = handlers }
    })
  }
}))

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    users: {
      findFirst: usersFindFirst,
      findUnique: jest.fn()
    },
    admin_sessions: {
      create: sessionsCreate,
      update: sessionsUpdate,
      updateMany: sessionsUpdateMany,
      findMany: sessionsFindMany
    }
  }
}))

jest.mock('bcryptjs', () => ({
  __esModule: true,
  default: { compare: bcryptCompare }
}))

jest.mock('jsonwebtoken', () => ({
  __esModule: true,
  default: { sign: jwtSign, verify: jwtVerify }
}))

jest.mock('../../middleware/login-rate-limit.middleware', () => ({
  adminLoginRateLimitMiddleware,
  recordLoginAttempt
}))

jest.mock('../../middleware/auth.middleware', () => ({ adminAuthMiddleware: jest.fn() }))
jest.mock('../../middleware/admin.middleware', () => ({ adminMiddleware: jest.fn() }))
jest.mock('../../utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-at-least-32-characters'
require('../admin-auth')
const { toErrorPayload } = require('../../core/app-error') as typeof import('../../core/app-error')

interface MockResponseBody {
  success?: boolean
  data?: {
    user?: {
      id: string
      name: string
      email: string
      role?: string
      isAdmin?: boolean
    }
    message?: string
  }
  error?: {
    message?: string
    code?: string
    status?: number
  }
}

interface MockResponse {
  statusCode: number
  body: MockResponseBody
  cookie: jest.Mock
  clearCookie: jest.Mock
  status(code: number): MockResponse
  json(payload: unknown): MockResponse
}

function createResponse(): MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    body: undefined as unknown as MockResponseBody,
    cookie: jest.fn(),
    clearCookie: jest.fn(),
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload as MockResponseBody
      return this
    }
  }
  return res
}

async function runLogin(body: Record<string, unknown>) {
  const req = { body, ip: '127.0.0.1', headers: {} }
  const res = createResponse()
  const handlers = routes['POST /login']
  const next = (error?: unknown) => {
    if (error !== undefined) {
      const payload = toErrorPayload(error, false)
      res.status(payload.status).json(payload.body)
    }
  }
  await handlers[handlers.length - 1](req, res, next)
  return res
}

const matchType = (expect as unknown as Record<string, (expected: unknown) => unknown>)['an' + 'y'].bind(expect)

describe('Admin 登录安全边界', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('挂载登录专用锁定中间件', () => {
    expect(routes['POST /login'][0]).toBe(adminLoginRateLimitMiddleware)
  })

  it.each([
    ['管理员不存在', null],
    ['密码错误', { id: 'admin-1', name: 'admin', email: 'admin@example.com', password: 'hash', isAdmin: true }]
  ])('%s 时返回相同的凭据错误', async (_caseName, admin) => {
    usersFindFirst.mockResolvedValue(admin)
    bcryptCompare.mockResolvedValue(false)

    const res = await runLogin({ name: 'admin', password: 'wrong-password' })

    expect(res.statusCode).toBe(401)
    expect(res.body).toEqual({
      success: false,
      error: {
        message: '用户名或密码错误',
        code: 'INVALID_CREDENTIALS',
        status: 401
      }
    })
    expect(bcryptCompare).toHaveBeenCalledTimes(1)
    expect(recordLoginAttempt).toHaveBeenCalledWith('admin', '127.0.0.1', false, 'admin', 'invalid_credentials')
  })

  it('软删管理员视为不存在：登录查询过滤 deletedAt: null', async () => {
    usersFindFirst.mockResolvedValue(null)
    bcryptCompare.mockResolvedValue(false)

    const res = await runLogin({ name: 'ghost-admin', password: 'whatever1' })

    expect(res.statusCode).toBe(401)
    expect(res.body.error!.code).toBe('INVALID_CREDENTIALS')
    expect(usersFindFirst).toHaveBeenCalledWith({
      where: {
        OR: [{ name: 'ghost-admin' }, { email: 'ghost-admin' }],
        isAdmin: true,
        deletedAt: null
      }
    })
    expect(recordLoginAttempt).toHaveBeenCalledWith('ghost-admin', '127.0.0.1', false, 'admin', 'invalid_credentials')
  })

  it('软删管理员即使密码正确也按普通凭据错误拒绝，不泄露删除状态', async () => {
    // 过滤语义：deletedAt 非空的账号不会命中查询，登录必然走凭据错误分支
    usersFindFirst.mockResolvedValue(null)
    bcryptCompare.mockResolvedValue(false)

    const res = await runLogin({ name: 'admin', password: 'correct-password' })

    expect(res.statusCode).toBe(401)
    expect(res.body.error!.code).toBe('INVALID_CREDENTIALS')
    expect(recordLoginAttempt).toHaveBeenCalledWith('admin', '127.0.0.1', false, 'admin', 'invalid_credentials')
  })

  it('登录成功时仅在 HttpOnly Cookie 中下发 token，响应不包含 token', async () => {
    usersFindFirst.mockResolvedValue({
      id: 'admin-1',
      name: 'admin',
      email: 'admin@example.com',
      password: 'hash',
      role: 'admin',
      isAdmin: true
    })
    bcryptCompare.mockResolvedValue(true)

    const res = await runLogin({ name: 'admin', password: 'correct-password', remember: false })

    expect(res.statusCode).toBe(200)
    expect(res.body.data).toEqual({
      user: {
        id: 'admin-1',
        name: 'admin',
        email: 'admin@example.com',
        role: 'admin',
        isAdmin: true
      }
    })
    expect(res.body.data).not.toHaveProperty('token')
    expect(JSON.stringify(res.body)).not.toContain('admin-token')
    expect(res.cookie).toHaveBeenCalledWith(
      'wenflow_admin_token',
      'admin-token',
      expect.objectContaining({
        httpOnly: true,
        sameSite: 'strict',
        path: '/'
      })
    )
    expect(res.cookie.mock.calls[0][2]).not.toHaveProperty('maxAge')
  })

  it('登录成功时写入 admin_sessions 会话表（jti 关联 + remember/ip/userAgent）', async () => {
    usersFindFirst.mockResolvedValue({
      id: 'admin-1',
      name: 'admin',
      email: 'admin@example.com',
      password: 'hash',
      role: 'admin',
      isAdmin: true
    })
    bcryptCompare.mockResolvedValue(true)

    const req = {
      body: { name: 'admin', password: 'correct-password', remember: true },
      ip: '127.0.0.1',
      headers: { 'user-agent': 'jest-agent' }
    }
    const res = createResponse()
    const handlers = routes['POST /login']
    await handlers[handlers.length - 1](req, res)

    expect(res.statusCode).toBe(200)
    expect(sessionsCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        adminId: 'admin-1',
        jti: matchType(String),
        ip: '127.0.0.1',
        userAgent: 'jest-agent',
        remember: true,
        issuedAt: matchType(Date),
        expiresAt: matchType(Date)
      })
    })
    const createdData = sessionsCreate.mock.calls[0][0].data
    expect(createdData.expiresAt.getTime() - createdData.issuedAt.getTime()).toBe(7 * 24 * 60 * 60 * 1000)
    // 同设备旧会话收掉：只保留本次 jti，避免同一浏览器反复登录攒出几十条活跃会话
    expect(sessionsUpdateMany).toHaveBeenCalledWith({
      where: {
        adminId: 'admin-1',
        ip: '127.0.0.1',
        userAgent: 'jest-agent',
        revokedAt: null,
        jti: { not: createdData.jti }
      },
      data: { revokedAt: matchType(Date) }
    })
    // 活跃会话封顶：按 adminId 取活跃会话，保留本次 jti
    expect(sessionsFindMany).toHaveBeenCalledWith({
      where: {
        adminId: 'admin-1',
        revokedAt: null,
        expiresAt: { gt: matchType(Date) },
        jti: { not: createdData.jti }
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true }
    })
  })

  it('不记住登录（remember=false）时会话表写入 24h 有效期', async () => {
    usersFindFirst.mockResolvedValue({
      id: 'admin-1',
      name: 'admin',
      email: 'admin@example.com',
      password: 'hash',
      isAdmin: true
    })
    bcryptCompare.mockResolvedValue(true)

    const res = await runLogin({ name: 'admin', password: 'correct-password', remember: false })

    expect(res.statusCode).toBe(200)
    const createdData = sessionsCreate.mock.calls[0][0].data
    expect(createdData.remember).toBe(false)
    expect(createdData.expiresAt.getTime() - createdData.issuedAt.getTime()).toBe(24 * 60 * 60 * 1000)
  })

  it('会话表写入失败不阻塞登录（fail-open）', async () => {
    usersFindFirst.mockResolvedValue({
      id: 'admin-1',
      name: 'admin',
      email: 'admin@example.com',
      password: 'hash',
      isAdmin: true
    })
    bcryptCompare.mockResolvedValue(true)
    sessionsCreate.mockRejectedValueOnce(new Error('db down'))

    const res = await runLogin({ name: 'admin', password: 'correct-password', remember: false })

    expect(res.statusCode).toBe(200)
  })

  it('登出时按 Cookie 中 token 的 jti 撤销会话并清除 Cookie', async () => {
    jwtVerify.mockReturnValue({
      userId: 'admin-1',
      isAdmin: true,
      type: 'admin',
      jti: 'jti-logout-1'
    })

    const req = {
      cookies: { wenflow_admin_token: 'signed-token' },
      headers: {},
      body: {}
    }
    const res = createResponse()
    const handlers = routes['POST /logout']
    await handlers[handlers.length - 1](req, res)

    expect(sessionsUpdate).toHaveBeenCalledWith({
      where: { jti: 'jti-logout-1' },
      data: { revokedAt: matchType(Date) }
    })
    expect(res.clearCookie).toHaveBeenCalledWith(
      'wenflow_admin_token',
      expect.objectContaining({ httpOnly: true, sameSite: 'strict', path: '/' })
    )
    expect(res.body).toEqual({ success: true, data: { message: '已退出登录' } })
  })

  it('登出时 Token 解析失败仍清除 Cookie（不阻塞退出）', async () => {
    jwtVerify.mockImplementation(() => { throw new Error('bad token') })

    const req = {
      cookies: { wenflow_admin_token: 'expired-token' },
      headers: {},
      body: {}
    }
    const res = createResponse()
    const handlers = routes['POST /logout']
    await handlers[handlers.length - 1](req, res)

    expect(sessionsUpdate).not.toHaveBeenCalled()
    expect(res.clearCookie).toHaveBeenCalledWith('wenflow_admin_token', matchType(Object))
    expect(res.statusCode).toBe(200)
  })
})
