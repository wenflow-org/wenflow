export {}

type RouteHandler = (...args: unknown[]) => unknown

const routes: Record<string, RouteHandler> = {}
const getConfig = jest.fn()
const getPlatformDefault = jest.fn()
const updateConfig = jest.fn()
const testConnection = jest.fn()
const safeHttpRequest = jest.fn()

jest.mock('express', () => ({
  Router: () => ({
    get: (path: string, handler: RouteHandler) => { routes[`GET ${path}`] = handler },
    put: (path: string, handler: RouteHandler) => { routes[`PUT ${path}`] = handler },
    post: (path: string, handler: RouteHandler) => { routes[`POST ${path}`] = handler }
  })
}))

jest.mock('../../services/platform/api-config.service', () => ({
  __esModule: true,
  default: {
    getConfig,
    getPlatformDefault,
    updateConfig,
    testConnection
  }
}))

jest.mock('../../gateway/api-gateway', () => ({
  getAPIGateway: () => ({ invalidateCache: jest.fn() })
}))

jest.mock('../../utils/safe-http', () => ({ safeHttpRequest }))

jest.mock('../../services/security/runtime-network-policy.service', () => ({
  getRuntimeNetworkPolicy: jest.fn(() => ({})),
  updateRuntimeNetworkPolicy: jest.fn()
}))

require('../admin/api-config')
const { toErrorPayload } = require('../../core/app-error') as typeof import('../../core/app-error')

interface MockResponseBody {
  error?: {
    message?: string
  }
}

interface MockResponse {
  statusCode: number
  body: MockResponseBody
  status(code: number): MockResponse
  json(payload: unknown): MockResponse
}

function createResponse(): MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    body: undefined as unknown as MockResponseBody,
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

function createNext(res: ReturnType<typeof createResponse>) {
  return (error?: unknown) => {
    if (error !== undefined) {
      const payload = toErrorPayload(error, false)
      res.status(payload.status).json(payload.body)
    }
  }
}

const currentConfig = {
  apiUrl: 'https://saved-provider.example/v1',
  apiKey: 'saved-secret',
  availableModels: ['saved-model'],
  defaultModel: 'saved-model',
  defaultReasoningModel: 'saved-model',
  defaultTemperature: 0.7,
  defaultMaxTokens: 2000,
  reasoningEndpoint: undefined,
  lightEndpoint: undefined,
  chatModels: [],
  reasoningModels: [],
  lightModels: []
}

describe('Admin API 配置 Secret 绑定', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    getConfig.mockResolvedValue(currentConfig)
    updateConfig.mockResolvedValue(currentConfig)
  })

  it('通道测试留空密钥时沿用已保存密钥（地址未变）', async () => {
    testConnection.mockResolvedValue({ success: true, modelsCount: 3, models: ['a', 'b', 'c'] })
    const req = { body: { apiUrl: currentConfig.apiUrl, apiKey: '' } }
    const res = createResponse()

    await routes['POST /test'](req, res, createNext(res))

    expect(testConnection).toHaveBeenCalledWith(currentConfig.apiUrl, 'saved-secret')
    expect(res.statusCode).toBe(200)
  })

  it('通道测试换了地址且密钥留空时，不把旧密钥发给新端点', async () => {
    testConnection.mockResolvedValue({ success: false, error: '缺少密钥' })
    const req = { body: { apiUrl: 'https://other-provider.example/v1', apiKey: '' } }
    const res = createResponse()

    await routes['POST /test'](req, res, createNext(res))

    expect(testConnection).toHaveBeenCalledWith('https://other-provider.example/v1', '')
  })

  it('更换主 Endpoint 时不能复用掩码后的平台密钥', async () => {
    const req = {
      body: {
        apiUrl: 'https://new-provider.example/v1',
        apiKey: '',
        availableModels: ['new-model'],
        defaultModel: 'new-model'
      }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, createNext(res))

    expect(res.statusCode).toBe(400)
    expect(updateConfig).not.toHaveBeenCalled()
  })

  it('新增推理 Endpoint 时必须提交新的平台密钥', async () => {
    const req = {
      body: {
        apiUrl: currentConfig.apiUrl,
        apiKey: '',
        reasoningEndpoint: 'https://reasoning-provider.example/v1'
      }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, createNext(res))

    expect(res.statusCode).toBe(400)
    expect(updateConfig).not.toHaveBeenCalled()
  })

  it('模型测试不能把已保存密钥发送到请求指定的新 Endpoint', async () => {
    const req = {
      body: {
        apiUrl: 'https://attacker.example/v1',
        apiKey: '',
        model: 'test-model'
      }
    }
    const res = createResponse()

    await routes['POST /test-model'](req, res, createNext(res))

    expect(res.statusCode).toBe(400)
    expect(safeHttpRequest).not.toHaveBeenCalled()
  })

  it('移除附加 Endpoint 时可保留现有平台密钥', async () => {
    getConfig.mockResolvedValue({
      ...currentConfig,
      reasoningEndpoint: 'https://reasoning-provider.example/v1'
    })
    const req = {
      body: {
        apiUrl: currentConfig.apiUrl,
        apiKey: '',
        reasoningEndpoint: null
      }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, createNext(res))

    expect(res.statusCode).toBe(200)
    expect(updateConfig).toHaveBeenCalledWith(expect.objectContaining({
      apiUrl: currentConfig.apiUrl,
      apiKey: 'saved-secret',
      reasoningEndpoint: undefined
    }))
  })

  it('附加 Endpoint 必须以主服务地址为凭据锚点', async () => {
    getConfig.mockResolvedValue({ ...currentConfig, apiUrl: '', apiKey: '' })
    const req = {
      body: {
        apiUrl: '',
        apiKey: 'fresh-secret',
        reasoningEndpoint: 'https://reasoning-provider.example/v1'
      }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, createNext(res))

    expect(res.statusCode).toBe(400)
    expect(updateConfig).not.toHaveBeenCalled()
  })

  it('清除所有 Endpoint 时同时清除数据库平台密钥', async () => {
    const req = {
      body: { apiUrl: '', apiKey: '', reasoningEndpoint: null, lightEndpoint: null }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, createNext(res))

    expect(res.statusCode).toBe(200)
    expect(updateConfig).toHaveBeenCalledWith(expect.objectContaining({
      apiUrl: '',
      apiKey: ''
    }))
  })

  it('不能保存未绑定主 Endpoint 的平台密钥', async () => {
    const req = {
      body: { apiUrl: '', apiKey: 'orphan-secret' }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, createNext(res))

    expect(res.statusCode).toBe(400)
    expect(updateConfig).not.toHaveBeenCalled()
  })

  /* 连接健康快照（2026-10-23 接手）：前端「连接并拉取 / 重新拉取」的结果随连接域保存，
     刷新后徽章时间不再回退。只认三态字符串与合法时间戳。 */
  it('连接状态与检查时间可随保存落盘', async () => {
    const checkedAt = '2026-10-23T01:02:03.000Z'
    const req = {
      body: { apiUrl: currentConfig.apiUrl, apiKey: '', connectionStatus: 'connected', lastCheckedAt: checkedAt }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, createNext(res))

    expect(res.statusCode).toBe(200)
    expect(updateConfig).toHaveBeenCalledWith(expect.objectContaining({
      connectionStatus: 'connected',
      lastCheckedAt: new Date(checkedAt)
    }))
  })

  it('非法连接状态归一为 unknown，非法时间戳不落盘', async () => {
    const req = {
      body: { apiUrl: currentConfig.apiUrl, apiKey: '', connectionStatus: 'weird-state', lastCheckedAt: 'not-a-date' }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, createNext(res))

    expect(res.statusCode).toBe(200)
    const payload = updateConfig.mock.calls[0][0]
    expect(payload.connectionStatus).toBe('unknown')
    expect(payload).not.toHaveProperty('lastCheckedAt')
  })

  /* #177：平台默认模型写入门禁——目录外的值（如评测专用 id）运行时无可用渠道、
     会被未配模型的 skill 静默继承，必须在写入点拒绝而不是等下次启动归一化。 */
  it('拒绝把注册目录外的模型写成平台默认', async () => {
    const req = {
      body: { apiUrl: currentConfig.apiUrl, apiKey: '', defaultModel: 'deepseek-v4.1-flash-JUDGE' }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, createNext(res))

    expect(res.statusCode).toBe(400)
    expect(res.body.error!.message).toContain('deepseek-v4.1-flash-JUDGE')
    expect(updateConfig).not.toHaveBeenCalled()
  })

  it('目录内模型与已注册别名均可写入平台默认', async () => {
    const req = {
      body: {
        apiUrl: currentConfig.apiUrl,
        apiKey: '',
        defaultModel: 'chat',
        defaultReasoningModel: 'deepseek-v4.1-flash'
      }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, createNext(res))

    expect(res.statusCode).toBe(200)
    expect(updateConfig).toHaveBeenCalled()
  })

  /* 2026-12-30（D-06）：defaultEvaluationModel 退出生效面——保留 DB 遗留列，但管理端不读不写不校验。 */
  it('defaultEvaluationModel 已退出生效面：请求携带也不校验、不落盘', async () => {
    const req = {
      body: {
        apiUrl: currentConfig.apiUrl,
        apiKey: '',
        defaultModel: 'chat',
        // 目录外值不再触发写入校验（此前会被当作「评估默认模型」拒绝）
        defaultEvaluationModel: 'legacy-judge-outside'
      }
    }
    const res = createResponse()

    await routes['PUT /'](req, res, createNext(res))

    expect(res.statusCode).toBe(200)
    const payload = updateConfig.mock.calls[0][0]
    expect(payload).not.toHaveProperty('defaultEvaluationModel')
    expect(payload.defaultModel).toBe('chat')
  })

  it('GET 配置响应不回显 defaultEvaluationModel（DB 遗留列不暴露）', async () => {
    getConfig.mockResolvedValue({ ...currentConfig, defaultEvaluationModel: 'legacy-judge-outside' })
    getPlatformDefault.mockResolvedValue({ connectionStatus: 'connected', lastCheckedAt: null })
    const res = createResponse()

    await routes['GET /']({}, res, createNext(res))

    expect(res.statusCode).toBe(200)
    const body = res.body as unknown as { data: Record<string, unknown> }
    expect(body.data).not.toHaveProperty('defaultEvaluationModel')
    expect(body.data.defaultModel).toBe('saved-model')
  })
})
