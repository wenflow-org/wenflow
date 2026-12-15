export {}

type RouteHandler = (...args: any[]) => any

function chain(handlers: RouteHandler[]): RouteHandler {
  return (async (req: any, res: any, outerNext?: (err?: unknown) => unknown) => {
    for (const handler of handlers) {
      let advanced = false; let failed = false; let forwarded: unknown;
      await handler(req, res, (err?: unknown) => {
        if (err !== undefined) { failed = true; forwarded = err; return; }
        advanced = true;
      });
      if (failed) {
        if (outerNext) return outerNext(forwarded);
        // 模拟全局错误中间件：AppError → 统一错误信封（测试只关心 400）
        const status = (forwarded as { status?: number } | null)?.status ?? 500;
        res.status(status).json({
          success: false,
          error: { message: (forwarded as { message?: string } | null)?.message, status },
        });
        return;
      }
      if (!advanced) return;
    }
  }) as RouteHandler;
}

const routes: Record<string, RouteHandler> = {}
const get = jest.fn()
const upsert = jest.fn()
const getPlatformReliabilitySettings = jest.fn()

jest.mock('express', () => ({
  Router: () => ({
    get: (path: string, ...handlers: RouteHandler[]) => { routes[`GET ${path}`] = chain(handlers) },
    put: (path: string, ...handlers: RouteHandler[]) => { routes[`PUT ${path}`] = chain(handlers) },
    delete: (path: string, ...handlers: RouteHandler[]) => { routes[`DELETE ${path}`] = chain(handlers) },
    post: (path: string, ...handlers: RouteHandler[]) => { routes[`POST ${path}`] = chain(handlers) }
  })
}))

jest.mock('../../services/skill-registry/skill-model-config.service', () => ({
  __esModule: true,
  default: {
    get,
    getAll: jest.fn(),
    upsert,
    delete: jest.fn()
  }
}))

jest.mock('../../services/agents/reliability-settings.service', () => ({
  getPlatformReliabilitySettings
}))

require('../admin/skill-model-configs')

function createResponse() {
  return {
    statusCode: 200,
    body: undefined as any,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: any) {
      this.body = payload
      return this
    }
  }
}

describe('Admin Skill 模型配置 Secret 绑定', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    upsert.mockResolvedValue({ skillId: 'path-planning' })
    getPlatformReliabilitySettings.mockResolvedValue({ maxLogicalRetries: 1 })
  })

  it('更换 Endpoint 时不能复用已有 Skill 密钥', async () => {
    get.mockResolvedValue({
      skillId: 'path-planning',
      endpoint: 'https://saved-provider.example/v1',
      apiKey: 'saved-secret'
    })
    const req: any = {
      params: { skillId: 'path-planning' },
      body: { endpoint: 'https://new-provider.example/v1', apiKey: '' }
    }
    const res = createResponse()

    await routes['PUT /:skillId'](req, res)

    expect(res.statusCode).toBe(400)
    expect(upsert).not.toHaveBeenCalled()
  })

  it('独立 Skill 密钥必须绑定显式 Endpoint', async () => {
    get.mockResolvedValue({ skillId: 'path-planning', endpoint: null, apiKey: null })
    const req: any = {
      params: { skillId: 'path-planning' },
      body: { apiKey: 'new-secret' }
    }
    const res = createResponse()

    await routes['PUT /:skillId'](req, res)

    expect(res.statusCode).toBe(400)
    expect(upsert).not.toHaveBeenCalled()
  })

  it('拒绝超出安全范围的 Logical Retry 覆盖', async () => {
    get.mockResolvedValue({ skillId: 'path-planning', endpoint: null, apiKey: null })
    const req: any = {
      params: { skillId: 'path-planning' },
      body: { maxLogicalRetries: 3 }
    }
    const res = createResponse()

    await routes['PUT /:skillId'](req, res)

    expect(res.statusCode).toBe(400)
    expect(upsert).not.toHaveBeenCalled()
  })

  it('拒绝超过运行时硬上限的 Skill 超时', async () => {
    get.mockResolvedValue({ skillId: 'path-planning', endpoint: null, apiKey: null })
    const req: any = {
      params: { skillId: 'path-planning' },
      body: { requestTimeoutMs: 600000 }
    }
    const res = createResponse()

    await routes['PUT /:skillId'](req, res)

    expect(res.statusCode).toBe(400)
    expect(upsert).not.toHaveBeenCalled()
  })

  it('Skill 不能提高平台 Logical Retry 上限', async () => {
    get.mockResolvedValue({ skillId: 'path-planning', endpoint: null, apiKey: null })
    const req: any = {
      params: { skillId: 'path-planning' },
      body: { maxLogicalRetries: 2 }
    }
    const res = createResponse()

    await routes['PUT /:skillId'](req, res)

    expect(res.statusCode).toBe(400)
    expect(upsert).not.toHaveBeenCalled()
  })
})
