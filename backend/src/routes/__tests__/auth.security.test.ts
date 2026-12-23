export {}

interface AuthRequest {
  body: Record<string, unknown>
  ip?: string
  headers?: Record<string, string>
}

interface ErrorPayload {
  message: string
  code: string
  status: number
  retryAfterHours?: number
}

interface TestResponseBody {
  success?: boolean
  error: ErrorPayload
  [key: string]: unknown
}

interface TestResponse {
  statusCode: number
  body: TestResponseBody
  cookie: jest.Mock
  status(code: number): TestResponse
  json(payload: unknown): TestResponse
}

type RouteHandler = (req: AuthRequest, res: TestResponse, next: (error?: unknown) => void) => unknown

const { toErrorPayload } = require('../../core/app-error') as typeof import('../../core/app-error')

const routes: Record<string, RouteHandler[]> = {}

/** 按真实 Express 顺序执行中间件链（含 validateBody），直到某环节响应 */
async function invoke(key: string, req: AuthRequest, res: TestResponse, _next: (error?: unknown) => void) {
  for (const handler of routes[key]) {
    let advanced = false
    let forwarded: unknown
    await handler(req, res, (error?: unknown) => {
      if (error !== undefined) {
        forwarded = error
        return
      }
      advanced = true
    })
    if (forwarded !== undefined) {
      const payload = toErrorPayload(forwarded, false)
      res.status(payload.status).json(payload.body)
      return
    }
    if (!advanced) return
  }
}

const login = jest.fn()
const register = jest.fn()
const recordLoginAttempt = jest.fn()
const loginRateLimitMiddleware = jest.fn((_req, _res, next) => next())
const getPlatformSettings = jest.fn()
const assertWithinDailyQuota = jest.fn()
const recordSuccessfulRegistration = jest.fn()

class MockInvalidCredentialsError extends Error {
  readonly status = 401
  readonly code = 'INVALID_CREDENTIALS'

  constructor() {
    super('用户名或密码错误')
    this.name = 'InvalidCredentialsError'
  }
}

jest.mock('express', () => ({
  __esModule: true,
  default: {
    Router: () => ({
      post: (path: string, ...handlers: RouteHandler[]) => { routes[`POST ${path}`] = handlers },
      get: (path: string, ...handlers: RouteHandler[]) => { routes[`GET ${path}`] = handlers }
    })
  }
}))

jest.mock('../../services/auth/auth.service', () => ({
  __esModule: true,
  default: {
    login,
    register,
    verifyToken: jest.fn()
  },
  InvalidCredentialsError: MockInvalidCredentialsError
}))

jest.mock('../../middleware/login-rate-limit.middleware', () => ({
  loginRateLimitMiddleware,
  recordLoginAttempt
}))

jest.mock('../../services/platform/platform-settings.service', () => ({
  getPlatformSettings
}))

class MockIpRegisterQuotaExceededError extends Error {
  readonly status = 429
  readonly code = 'REGISTER_IP_QUOTA_EXCEEDED'
  readonly quota = 5
  readonly retryAfterHours = 24

  constructor() {
    super('同一 IP 每天最多注册 5 个账号，请明天再试')
    this.name = 'IpRegisterQuotaExceededError'
  }
}

jest.mock('../../services/auth/register-quota.service', () => ({
  registerQuotaService: {
    assertWithinDailyQuota,
    recordSuccessfulRegistration
  },
  // 模拟「env 未设置」：平台开关未配置时，注册与状态页都必须落到 0（不限额）。
  resolveIpDailyQuota: jest.fn(() => 0),
  IpRegisterQuotaExceededError: MockIpRegisterQuotaExceededError,
  DEFAULT_IP_DAILY_QUOTA: 5
}))

require('../auth')

function createResponse(): TestResponse {
  const res: TestResponse = {
    statusCode: 200,
    body: undefined as unknown as TestResponseBody,
    cookie: jest.fn(),
    status(code: number) {
      res.statusCode = code
      return res
    },
    json(payload: unknown) {
      res.body = payload as TestResponseBody
      return res
    }
  }
  return res
}

describe('普通登录路由安全边界', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    getPlatformSettings.mockResolvedValue({ registrationEnabled: true, registerIpQuotaEnabled: true, registerIpDailyQuota: 5 })
    assertWithinDailyQuota.mockResolvedValue(5)
    recordSuccessfulRegistration.mockResolvedValue(undefined)
  })

  it('无效凭据直接返回统一 401，而不是进入全局 500 错误处理', async () => {
    login.mockRejectedValue(new MockInvalidCredentialsError())
    const req: AuthRequest = {
      body: { name: 'alice', password: 'wrong-password' },
      ip: '127.0.0.1',
      headers: {}
    }
    const res = createResponse()
    const next = jest.fn()
    await invoke('POST /login', req, res, next)

    expect(res.statusCode).toBe(401)
    expect(res.body).toEqual({
      success: false,
      error: {
        message: '用户名或密码错误',
        code: 'INVALID_CREDENTIALS',
        status: 401
      }
    })
    expect(recordLoginAttempt).toHaveBeenCalledWith('alice', '127.0.0.1', false, 'user', 'invalid_credentials')
    expect(next).not.toHaveBeenCalled()
  })

  it('管理员关闭注册时返回 403', async () => {
    getPlatformSettings.mockResolvedValue({ registrationEnabled: false })
    const req: AuthRequest = { body: { name: 'alice', password: 'password1' } }
    const res = createResponse()
    const next = jest.fn()

    await invoke('POST /register', req, res, next)

    expect(res.statusCode).toBe(403)
    expect(res.body.error.code).toBe('REGISTRATION_DISABLED')
    expect(register).not.toHaveBeenCalled()
    expect(next).not.toHaveBeenCalled()
  })

  it('单 IP 达到每日注册上限时返回 429 配额超限（R6），不调用注册服务', async () => {
    assertWithinDailyQuota.mockRejectedValue(new MockIpRegisterQuotaExceededError())
    const req: AuthRequest = { body: { name: 'alice', password: 'password1' }, ip: '10.0.0.9' }
    const res = createResponse()
    const next = jest.fn()

    await invoke('POST /register', req, res, next)

    expect(assertWithinDailyQuota).toHaveBeenCalledWith('10.0.0.9', 5)
    expect(res.statusCode).toBe(429)
    expect(res.body).toEqual({
      success: false,
      error: {
        message: '同一 IP 每天最多注册 5 个账号，请明天再试',
        code: 'REGISTER_IP_QUOTA_EXCEEDED',
        status: 429,
        retryAfterHours: 24
      }
    })
    expect(register).not.toHaveBeenCalled()
    expect(next).not.toHaveBeenCalled()
  })

  it('配额内注册成功后落库成功记录（含 IP 与用户名）', async () => {
    register.mockResolvedValue({ token: 'token-1', user: { id: 'u-1', name: 'alice' } })
    const req: AuthRequest = { body: { name: 'alice', password: 'password1' }, ip: '10.0.0.9', headers: {} }
    const res = createResponse()
    const next = jest.fn()

    await invoke('POST /register', req, res, next)

    expect(assertWithinDailyQuota).toHaveBeenCalledWith('10.0.0.9', 5)
    expect(register).toHaveBeenCalledWith({ name: 'alice', password: 'password1' })
    expect(recordSuccessfulRegistration).toHaveBeenCalledWith('10.0.0.9', 'alice')
    expect(res.statusCode).toBe(201)
  })

  it('平台未显式配置配额开关时默认不限额（与 /registration-status 同口径）', async () => {
    getPlatformSettings.mockResolvedValue({ registrationEnabled: true })
    register.mockResolvedValue({ token: 'token-1', user: { id: 'u-1', name: 'alice' } })
    const req: AuthRequest = { body: { name: 'alice', password: 'password1' }, ip: '10.0.0.9', headers: {} }
    const res = createResponse()
    const next = jest.fn()

    await invoke('POST /register', req, res, next)

    expect(assertWithinDailyQuota).toHaveBeenCalledWith('10.0.0.9', 0)
    expect(register).toHaveBeenCalled()
    expect(res.statusCode).toBe(201)
  })
})
