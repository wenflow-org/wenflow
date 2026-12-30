export {}

import { toErrorPayload } from '../../core/app-error'

type RouteHandler = (...args: unknown[]) => Promise<unknown>

interface UserApiConfigBody {
  data: {
    chatModel: string
    reasoningModel: string
    [key: string]: unknown
  }
  error: {
    message: string
    [key: string]: unknown
  }
}

interface MockResponse {
  statusCode: number
  body: UserApiConfigBody
  status(code: number): MockResponse
  json(payload: unknown): MockResponse
}

/** 依次执行路由中间件链：mock 捕获全部 handler，含 validateBody */
function chain(handlers: RouteHandler[]): RouteHandler {
  return (async (req: unknown, res: MockResponse, outerNext?: (err?: unknown) => unknown) => {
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
        const payload = toErrorPayload(forwarded, false)
        res.status(payload.status).json(payload.body)
        if (outerNext) return outerNext(forwarded)
        return
      }
      if (!advanced) return
    }
  }) as RouteHandler
}

const routes: Record<string, RouteHandler> = {}
const findUnique = jest.fn()
const update = jest.fn()
const create = jest.fn()
const safeHttpRequest = jest.fn()
const invalidateCache = jest.fn()

jest.mock('express', () => ({
  __esModule: true,
  default: {
    Router: () => ({
      get: (path: string, ...handlers: RouteHandler[]) => { routes[`GET ${path}`] = chain(handlers) },
      put: (path: string, ...handlers: RouteHandler[]) => { routes[`PUT ${path}`] = chain(handlers) },
      post: (path: string, ...handlers: RouteHandler[]) => { routes[`POST ${path}`] = chain(handlers) },
      delete: (path: string, ...handlers: RouteHandler[]) => { routes[`DELETE ${path}`] = chain(handlers) }
    })
  }
}))

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    user_api_configs: {
      findUnique,
      update,
      create
    }
  }
}))

jest.mock('../../gateway/api-gateway', () => ({
  getAPIGateway: () => ({ invalidateCache })
}))

jest.mock('../../services/platform/api-config.service', () => ({
  __esModule: true,
  default: { getPlatformDefault: jest.fn() }
}))

jest.mock('../../utils/safe-http', () => ({ safeHttpRequest }))

require('../user-api-config')
const { logger: appLogger } = require('../../utils/logger') as { logger: { error: (...args: unknown[]) => unknown } }

import { runWithContext } from '../../gateway/api-gateway/context'

function createResponse(): MockResponse {
  return {
    statusCode: 200,
    body: undefined as unknown as UserApiConfigBody,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload as UserApiConfigBody
      return this
    }
  }
}

describe('用户 API 配置连接测试', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    findUnique.mockResolvedValue(null)
    update.mockResolvedValue({})
    create.mockResolvedValue({})
    safeHttpRequest.mockResolvedValue({
      status: 200,
      statusText: 'OK',
      data: { model: 'test-model' }
    })
  })

  it('用户 Endpoint 始终使用公网策略和请求取消信号', async () => {
    const controller = new AbortController()
    const req = {
      user: { userId: 'user-1' },
      body: {
        endpoint: 'https://provider.example/v1/',
        apiKey: 'user-secret',
        model: 'test-model'
      }
    }
    const res = createResponse()
    const next = jest.fn()

    await runWithContext({ abortSignal: controller.signal }, () =>
      routes['POST /test'](req, res, next))

    expect(res.statusCode).toBe(200)
    expect(safeHttpRequest).toHaveBeenCalledWith(
      'https://provider.example/v1/chat/completions',
      expect.objectContaining({
        privateNetworkPolicy: 'public-only',
        signal: controller.signal
      })
    )
    expect(next).not.toHaveBeenCalled()
  })

  it('不能把已保存密钥发送到请求指定的新 Endpoint', async () => {
    findUnique.mockResolvedValue({
      userId: 'user-1',
      endpoint: 'https://saved-provider.example/v1',
      apiKey: 'saved-secret',
      chatModel: 'saved-model',
      enabled: true
    })
    const req = {
      user: { userId: 'user-1' },
      body: {
        endpoint: 'https://attacker.example/v1',
        apiKey: '',
        model: 'test-model'
      }
    }
    const res = createResponse()

    await routes['POST /test'](req, res, jest.fn())

    expect(res.statusCode).toBe(400)
    expect(safeHttpRequest).not.toHaveBeenCalled()
  })

  it('启用状态下更换 Endpoint 必须同时提交新密钥', async () => {
    findUnique.mockResolvedValue({
      userId: 'user-1',
      endpoint: 'https://saved-provider.example/v1',
      apiKey: 'saved-secret',
      chatModel: 'saved-model',
      reasoningModel: 'saved-model',
      enabled: true
    })
    const req = {
      user: { userId: 'user-1' },
      body: {
        endpoint: 'https://new-provider.example/v1',
        apiKey: '',
        chatModel: 'new-model',
        enabled: true
      }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, jest.fn())

    expect(res.statusCode).toBe(400)
    expect(update).not.toHaveBeenCalled()
  })

  it('不能保存未绑定 Endpoint 的用户密钥', async () => {
    const req = {
      user: { userId: 'user-1' },
      body: { endpoint: null, apiKey: 'orphan-secret', enabled: false }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, jest.fn())

    expect(res.statusCode).toBe(400)
    expect(create).not.toHaveBeenCalled()
  })

  it('已下线模型（v4-flash / chat / reasoner）回显归一为现行默认（#86 收尾）', async () => {
    findUnique.mockResolvedValue({
      userId: 'user-1',
      endpoint: null,
      apiKey: null,
      chatModel: 'deepseek-v4-flash',
      reasoningModel: 'deepseek-reasoner',
      enabled: false
    })
    const req = { user: { userId: 'user-1' } }
    const res = createResponse()

    await routes['GET /'](req, res, jest.fn())

    expect(res.statusCode).toBe(200)
    expect(res.body.data.chatModel).toBe('deepseek-flash')
    expect(res.body.data.reasoningModel).toBe('deepseek-flash')
  })

  it('已下线模型禁止写回：PUT 提交 v4-flash 直接 400', async () => {
    findUnique.mockResolvedValue(null)
    const req = {
      user: { userId: 'user-1' },
      body: { endpoint: 'https://provider.example/v1', apiKey: 'user-secret', chatModel: 'deepseek-v4-flash', enabled: false }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, jest.fn())

    expect(res.statusCode).toBe(400)
    expect(res.body.error.message).toContain('已下线')
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('传输层错误走 logger（脱敏通道）而不是 console.error，避免 AxiosError 携带 Authorization 明文上屏（S-1）', async () => {
    const transportError = new Error('socket hang up')
    safeHttpRequest.mockRejectedValue(transportError)
    const loggerSpy = jest.spyOn(appLogger, 'error').mockImplementation((() => undefined) as unknown as typeof appLogger.error)
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const req = {
        user: { userId: 'user-1' },
        body: { endpoint: 'https://provider.example/v1', apiKey: 'user-secret', model: 'test-model' }
      }
      const res = createResponse()
      const next = jest.fn()
      await routes['POST /test'](req, res, next)
      expect(res.statusCode).toBe(400)
      expect(loggerSpy).toHaveBeenCalledWith('[user-api-config] 测试连接失败:', transportError)
      expect(consoleSpy).not.toHaveBeenCalled()
    } finally {
      loggerSpy.mockRestore()
      consoleSpy.mockRestore()
    }
  })

  it('用户自有端点的未注册模型名照旧透传（不误伤 BYOK）', async () => {
    findUnique.mockResolvedValue({
      userId: 'user-1',
      endpoint: 'https://provider.example/v1',
      apiKey: null,
      chatModel: 'my-self-hosted-model',
      reasoningModel: 'my-self-hosted-model',
      enabled: true
    })
    const req = { user: { userId: 'user-1' } }
    const res = createResponse()

    await routes['GET /'](req, res, jest.fn())

    expect(res.body.data.chatModel).toBe('my-self-hosted-model')
  })
})
