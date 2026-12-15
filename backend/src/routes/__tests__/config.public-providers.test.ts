/**
 * 公开目录端点 /api/config/available-models 的字段收敛回归：
 * 无需认证的响应不得透出上游 baseUrl、密钥环境变量名或 keyConfigured。
 */

interface RouteHandler {
  (req: unknown, res: { json: (payload: unknown) => void }): unknown
}

interface ConfigRouterLike {
  stack: Array<{ route?: { path?: string; stack: Array<{ handle: RouteHandler }> } }>
}

jest.mock('../../config/models.config', () => ({
  AVAILABLE_MODELS: [{ id: 'acme-chat', providerId: 'acme' }],
  MODELS_BY_TIER: { chat: ['acme-chat'], reasoning: [] },
  getProviderCatalog: () => [
    {
      id: 'acme',
      name: 'Acme',
      description: 'Acme provider',
      recommended: false,
      endpointSource: 'own',
      enabled: true,
      baseUrl: 'https://internal.example/v1',
      apiKeyEnv: 'ACME_API_KEY',
      models: [{ id: 'acme-chat' }],
    },
    {
      id: 'disabled-provider',
      name: 'Disabled',
      enabled: false,
      baseUrl: 'https://disabled.example/v1',
      apiKeyEnv: 'DISABLED_API_KEY',
      models: [{ id: 'disabled-model' }],
    },
  ],
  getModelDefaults: () => ({ chat: 'acme-chat', reasoning: 'acme-chat' }),
  reloadLlmProvidersIfChanged: jest.fn(),
}))

const configRouter = require('../config').default as ConfigRouterLike

describe('GET /api/config/available-models 公开字段', () => {
  it('只返回 enabled 供应商的展示字段，不泄露 baseUrl / apiKeyEnv / keyConfigured', () => {
    const layer = configRouter.stack.find((item) => item.route?.path === '/available-models')
    const handler = layer?.route?.stack[0]?.handle
    expect(typeof handler).toBe('function')

    const json = jest.fn()
    handler?.({}, { json })
    const payload = json.mock.calls[0]?.[0] as {
      success: boolean
      data: { providers: Array<Record<string, unknown>>; models: unknown[]; defaults: unknown }
    }

    expect(payload.success).toBe(true)
    expect(payload.data.providers).toEqual([{
      id: 'acme',
      name: 'Acme',
      description: 'Acme provider',
      recommended: false,
      endpointSource: 'own',
      modelIds: ['acme-chat'],
    }])
    expect(payload.data.models).toEqual([{ id: 'acme-chat', providerId: 'acme' }])
    expect(payload.data.defaults).toEqual({ chat: 'acme-chat', reasoning: 'acme-chat' })

    const serialized = JSON.stringify(payload)
    for (const forbidden of ['baseUrl', 'apiKeyEnv', 'keyConfigured', 'internal.example', 'ACME_API_KEY', 'disabled-provider']) {
      expect(serialized).not.toContain(forbidden)
    }
  })
})
