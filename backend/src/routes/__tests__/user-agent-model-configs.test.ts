export {}

type RouteHandler = (...args: unknown[]) => unknown

interface MockResponse {
  statusCode: number
  body: unknown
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
        if (outerNext) return outerNext(forwarded)
        const payload = toErrorPayload(forwarded, false)
        res.status(payload.status).json(payload.body)
        return
      }
      if (!advanced) return
    }
  }) as RouteHandler
}

const routes: Record<string, RouteHandler> = {}
const get = jest.fn()
const upsert = jest.fn()

jest.mock('express', () => ({
  Router: () => ({
    get: (path: string, ...handlers: RouteHandler[]) => { routes[`GET ${path}`] = chain(handlers) },
    put: (path: string, ...handlers: RouteHandler[]) => { routes[`PUT ${path}`] = chain(handlers) },
    delete: (path: string, ...handlers: RouteHandler[]) => { routes[`DELETE ${path}`] = chain(handlers) }
  })
}))

jest.mock('../../services/agents/user-agent-model-config.service', () => ({
  __esModule: true,
  default: {
    get,
    getAllByUser: jest.fn(),
    upsert,
    delete: jest.fn()
  }
}))

require('../user-agent-model-configs')
const { toErrorPayload } = require('../../core/app-error') as typeof import('../../core/app-error')

function createResponse(): MockResponse {
  return {
    statusCode: 200,
    body: undefined,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload
      return this
    }
  }
}

describe('用户 Agent 模型配置', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    upsert.mockResolvedValue({})
  })

  it('更换自定义 Endpoint 时必须提供新的密钥', async () => {
    get.mockResolvedValue({
      userId: 'user-1',
      agentId: 'path-agent',
      endpoint: 'https://saved-provider.example/v1',
      apiKey: 'saved-secret',
      enabled: true
    })
    const req = {
      user: { userId: 'user-1' },
      params: { agentId: 'path-agent' },
      body: {
        endpoint: 'https://new-provider.example/v1',
        apiKey: '',
        enabled: true
      }
    }
    const res = createResponse()

    await routes['PUT /:agentId'](req, res)

    expect(res.statusCode).toBe(400)
    expect(upsert).not.toHaveBeenCalled()
  })

  it('清除自定义 Endpoint 时同时清除旧密钥', async () => {
    get.mockResolvedValue({
      userId: 'user-1',
      agentId: 'path-agent',
      endpoint: 'https://saved-provider.example/v1',
      apiKey: 'saved-secret',
      enabled: true
    })
    const req = {
      user: { userId: 'user-1' },
      params: { agentId: 'path-agent' },
      body: { endpoint: null, apiKey: '', enabled: true }
    }
    const res = createResponse()

    await routes['PUT /:agentId'](req, res)

    expect(res.statusCode).toBe(200)
    expect(upsert).toHaveBeenCalledWith('user-1', 'path-agent', expect.objectContaining({
      endpoint: null,
      apiKey: null
    }))
  })
})
