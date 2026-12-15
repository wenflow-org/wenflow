export {}

/**
 * 入站访问范围（2026-11-29 恢复）：PUT /network-policy 的防锁死校验。
 * 场景：管理员在局域网 / 公网来源上把档位切成「仅本机」，保存后自己立即失联。
 * 约束：新档位必须仍覆盖「当前请求来源」，否则 400，且不落库。
 */
type RouteHandler = (...args: unknown[]) => unknown

const routes: Record<string, RouteHandler[]> = {}
const updateRuntimeNetworkPolicy = jest.fn(async (input: unknown) => input)

jest.mock('express', () => ({
  Router: () => ({
    get: (path: string, ...handlers: RouteHandler[]) => { routes[`GET ${path}`] = handlers },
    put: (path: string, ...handlers: RouteHandler[]) => { routes[`PUT ${path}`] = handlers },
    post: (path: string, ...handlers: RouteHandler[]) => { routes[`POST ${path}`] = handlers }
  })
}))

jest.mock('../../services/platform/api-config.service', () => ({
  __esModule: true,
  default: {
    getConfig: jest.fn(),
    getPlatformDefault: jest.fn(),
    updateConfig: jest.fn(),
    testConnection: jest.fn()
  }
}))

jest.mock('../../gateway/api-gateway', () => ({
  getAPIGateway: () => ({ invalidateCache: jest.fn() })
}))

jest.mock('../../utils/safe-http', () => ({
  safeHttpRequest: jest.fn(),
  isLocalOrPrivateAddress: (ip: string) =>
    ip === '127.0.0.1' || ip === '::1' || /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip),
  isAlwaysBlockedAddress: (ip: string) => ip === '0.0.0.0' || ip === '169.254.169.254'
}))

jest.mock('../../services/security/runtime-network-policy.service', () => ({
  getRuntimeNetworkPolicy: jest.fn(() => ({ adminAccessMode: 'private', adminAllowedIps: [] })),
  updateRuntimeNetworkPolicy
}))

require('../admin/api-config')
const { toErrorPayload } = require('../../core/app-error') as typeof import('../../core/app-error')

interface ErrorBody {
  error: { message: string };
}

function createResponse() {
  return {
    statusCode: 200,
    body: undefined as unknown as ErrorBody,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload as ErrorBody
      return this
    }
  }
}

const baseBody = {
  adminAccessMode: 'private' as const,
  adminAllowedIps: [] as string[],
  allowPrivateNetwork: true,
  privateNetworkHosts: [] as string[]
}

async function put(mode: 'loopback' | 'private' | 'any', ip: string, allowedIps: string[] = []) {
  const handlers = routes['PUT /network-policy']
  const req = { ip, body: { ...baseBody, adminAccessMode: mode, adminAllowedIps: allowedIps } }
  const res = createResponse()
  // 路由链含校验中间件：按真实 Express 顺序执行，直到某个 handler 响应（不再调用 next）。
  let index = 0
  while (index < handlers.length) {
    let advanced = false
    let failed = false
    const step = (error?: unknown) => {
      advanced = true
      if (error !== undefined) {
        const payload = toErrorPayload(error, false)
        res.status(payload.status).json(payload.body)
        failed = true
        return
      }
      index += 1
    }
    await handlers[index](req, res, step)
    if (failed || !advanced) break
  }
  return res
}

describe('PUT /network-policy 防锁死', () => {
  beforeEach(() => updateRuntimeNetworkPolicy.mockClear())

  it('局域网来源改成「仅本机」→ 400，且不落库', async () => {
    const res = await put('loopback', '192.168.1.9')
    expect(res.statusCode).toBe(400)
    expect(res.body.error.message).toContain('192.168.1.9')
    expect(res.body.error.message).toContain('失去管理端访问')
    expect(updateRuntimeNetworkPolicy).not.toHaveBeenCalled()
  })

  it('本机来源改成「仅本机」→ 放行', async () => {
    const res = await put('loopback', '127.0.0.1')
    expect(res.statusCode).toBe(200)
    expect(updateRuntimeNetworkPolicy).toHaveBeenCalledTimes(1)
  })

  it('局域网来源选「本机与局域网」→ 放行', async () => {
    const res = await put('private', '192.168.1.9')
    expect(res.statusCode).toBe(200)
  })

  it('公网来源选「本机与局域网」但未放行自己 → 400', async () => {
    const res = await put('private', '203.0.113.5')
    expect(res.statusCode).toBe(400)
    expect(res.body.error.message).toContain('203.0.113.5')
  })

  it('公网来源选「本机与局域网」且白名单包含自己 → 放行', async () => {
    const res = await put('private', '203.0.113.5', ['203.0.113.5'])
    expect(res.statusCode).toBe(200)
  })

  it('公网来源选「公网开放」→ 放行', async () => {
    const res = await put('any', '203.0.113.5')
    expect(res.statusCode).toBe(200)
  })

  it('IPv4-mapped 回环地址按本机处理', async () => {
    const res = await put('loopback', '::ffff:127.0.0.1')
    expect(res.statusCode).toBe(200)
  })
})
