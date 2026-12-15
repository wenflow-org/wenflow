// P3 审计日志查询路由测试：scope 分表 / timeRange 组装 / keyword 搜索 / 分页 / stats 计数 / success 解析 / 参数校验
export {}

interface AdminRequest {
  query: Record<string, unknown>
  headers: Record<string, string>
  body: Record<string, unknown>
  params: Record<string, unknown>
}

interface ErrorPayload {
  message: string
  code?: string
  status?: number
}

interface TestResponseBody {
  error: ErrorPayload
  [key: string]: unknown
}

interface TestResponse {
  statusCode: number
  body: TestResponseBody
  status(code: number): TestResponse
  json(payload: unknown): TestResponse
}

type RouteHandler = (req: AdminRequest, res: TestResponse, next: (err?: unknown) => void) => unknown

const routes: Record<string, RouteHandler[]> = {}
const auditFindMany = jest.fn()
const auditCount = jest.fn()
const auditGroupBy = jest.fn()
const attemptsFindMany = jest.fn()
const attemptsCount = jest.fn()

const mockRouter = () => ({
  get: (path: string, ...handlers: RouteHandler[]) => { routes[`GET ${path}`] = handlers },
  post: () => {},
  put: () => {},
  patch: () => {},
  delete: () => {}
})

jest.mock('express', () => ({
  __esModule: true,
  default: { Router: mockRouter },
  Router: mockRouter
}))

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    admin_audit_logs: {
      findMany: auditFindMany,
      count: auditCount,
      groupBy: auditGroupBy
    },
    login_attempts: {
      findMany: attemptsFindMany,
      count: attemptsCount
    }
  }
}))

jest.mock('../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() }
}))

require('../admin/audit-logs')
const { toErrorPayload } = require('../../core/app-error') as typeof import('../../core/app-error')

function createResponse(): TestResponse {
  return {
    statusCode: 200,
    body: undefined as unknown as TestResponseBody,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload as TestResponseBody
      return this
    }
  }
}

function adminReq(query: Record<string, unknown> = {}): AdminRequest {
  return { query, headers: {}, body: {}, params: {} }
}

async function run(method: string, path: string, req: AdminRequest) {
  const res = createResponse()
  const handlers = routes[`${method} ${path}`]
  const next = jest.fn((err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false)
      res.status(payload.status).json(payload.body)
    }
  })
  await handlers[handlers.length - 1](req, res, next)
  return { res, next }
}

const baseLog = {
  id: 'l-1',
  adminId: 'admin-1',
  adminName: 'admin@example.com',
  action: 'user-update',
  targetType: 'user',
  targetId: 'u-1',
  beforeJson: '{}',
  afterJson: '{"name":"甲"}',
  requestJson: null,
  method: 'PATCH',
  path: '/api/admin/users/u-1',
  statusCode: 200,
  success: true,
  ip: '127.0.0.1',
  userAgent: 'jest',
  durationMs: 12,
  createdAt: new Date()
}

const baseAttempt = {
  id: 'a-1',
  scope: 'admin',
  username: 'admin@example.com',
  ip: '127.0.0.1',
  success: false,
  reason: 'invalid_credentials',
  createdAt: new Date()
}

beforeEach(() => {
  jest.clearAllMocks()
  auditFindMany.mockResolvedValue([baseLog])
  auditCount.mockResolvedValue(1)
  attemptsFindMany.mockResolvedValue([baseAttempt])
  attemptsCount.mockResolvedValue(1)
})

describe('路由注册顺序', () => {
  it('/stats 先于 / 注册（Express 匹配顺序）', () => {
    expect(Object.keys(routes)).toEqual(['GET /stats', 'GET /'])
  })
})

describe('GET /api/admin/audit-logs（scope=operation 默认）', () => {
  it('默认查 admin_audit_logs，返回 logs + pagination', async () => {
    auditCount.mockResolvedValue(37)
    const { res, next } = await run('GET', '/', adminReq())

    expect(next).not.toHaveBeenCalled()
    expect(auditCount).toHaveBeenCalledWith({ where: {} })
    expect(auditFindMany).toHaveBeenCalledWith({
      where: {},
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 0,
      take: 50
    })
    expect(attemptsFindMany).not.toHaveBeenCalled()
    expect(res.body).toEqual({
      success: true,
      data: {
        logs: [baseLog],
        pagination: { total: 37, page: 1, limit: 50 }
      }
    })
  })

  it('adminId/adminName/action/targetType 过滤（可空参数）', async () => {
    await run('GET', '/', adminReq({
      adminId: 'admin-1',
      adminName: 'admin@example.com',
      action: 'user-delete',
      targetType: 'user'
    }))

    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        adminId: 'admin-1',
        adminName: 'admin@example.com',
        action: 'user-delete',
        targetType: 'user'
      }
    }))
  })

  it('keyword 搜索 adminName/action/path/targetId/ip（不含 JSON 列）', async () => {
    await run('GET', '/', adminReq({ keyword: '张三' }))

    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        OR: [
          { adminName: { contains: '张三' } },
          { action: { contains: '张三' } },
          { path: { contains: '张三' } },
          { targetId: { contains: '张三' } },
          { ip: { contains: '张三' } }
        ]
      }
    }))
  })

  it('category=simulation 只查虚拟学习者 / 仿真路径；system 取反', async () => {
    await run('GET', '/', adminReq({ category: 'simulation' }))
    expect(auditFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: {
        AND: [{ OR: [
          { path: { contains: '/virtual-learners' } },
          { path: { contains: '/simulation' } }
        ] }]
      }
    }))

    await run('GET', '/', adminReq({ category: 'system', keyword: '密钥' }))
    expect(auditFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: {
        AND: [
          { NOT: { OR: [
            { path: { contains: '/virtual-learners' } },
            { path: { contains: '/simulation' } }
          ] } },
          { OR: [
            { adminName: { contains: '密钥' } },
            { action: { contains: '密钥' } },
            { path: { contains: '密钥' } },
            { targetId: { contains: '密钥' } },
            { ip: { contains: '密钥' } }
          ] }
        ]
      }
    }))
  })

  it('非法 category → 400', async () => {
    const { res } = await run('GET', '/', adminReq({ category: 'other' }))
    expect(res.statusCode).toBe(400)
    expect(res.body.error.message).toContain('非法 category 参数')
  })

  it('success=true/false 字符串解析为布尔', async () => {
    await run('GET', '/', adminReq({ success: 'true' }))
    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { success: true } }))

    await run('GET', '/', adminReq({ success: 'false' }))
    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { success: false } }))
  })

  it('非法 success 参数 → 400', async () => {
    const { res } = await run('GET', '/', adminReq({ success: 'yes' }))

    expect(res.statusCode).toBe(400)
    expect(res.body.error.message).toContain('非法 success 参数')
    expect(auditFindMany).not.toHaveBeenCalled()
  })

  it('分页：page=3&limit=100 → skip=200&take=100', async () => {
    await run('GET', '/', adminReq({ page: '3', limit: '100' }))

    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 200, take: 100 }))
  })

  it('limit 超过 200 → 400', async () => {
    const { res } = await run('GET', '/', adminReq({ limit: '201' }))

    expect(res.statusCode).toBe(400)
    expect(res.body.error.message).toContain('limit 最大 200')
  })

  it('page=0 → 400', async () => {
    const { res } = await run('GET', '/', adminReq({ page: '0' }))

    expect(res.statusCode).toBe(400)
    expect(res.body.error.message).toContain('非法 page 参数')
  })

  it('timeRange=today：本地时区当日 00:00 起点', async () => {
    await run('GET', '/', adminReq({ timeRange: 'today' }))

    const today = new Date()
    const expected = new Date(today.getFullYear(), today.getMonth(), today.getDate())
    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { createdAt: { gte: expected } }
    }))
  })

  it('timeRange=yesterday：[昨日 00:00, 今日 00:00)', async () => {
    await run('GET', '/', adminReq({ timeRange: 'yesterday' }))

    const today = new Date()
    const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate())
    const yesterdayStart = new Date(todayStart)
    yesterdayStart.setDate(yesterdayStart.getDate() - 1)
    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { createdAt: { gte: yesterdayStart, lt: todayStart } }
    }))
  })

  it('timeRange=all 与省略等价（无时间过滤）', async () => {
    await run('GET', '/', adminReq({ timeRange: 'all' }))
    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: {} }))
  })

  it('非法 timeRange → 400', async () => {
    const { res } = await run('GET', '/', adminReq({ timeRange: 'last-year' }))

    expect(res.statusCode).toBe(400)
    expect(res.body.error.message).toContain('非法 timeRange 参数')
  })

  it('startTime/endTime 精确时间优先于 timeRange', async () => {
    await run('GET', '/', adminReq({
      timeRange: 'week',
      startTime: '2026-08-01T00:00:00.000Z',
      endTime: '2026-08-02T00:00:00.000Z'
    }))

    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        createdAt: {
          gte: new Date('2026-08-01T00:00:00.000Z'),
          lte: new Date('2026-08-02T00:00:00.000Z')
        }
      }
    }))
  })

  it('非法 startTime → 400', async () => {
    const { res } = await run('GET', '/', adminReq({ startTime: 'not-a-date' }))

    expect(res.statusCode).toBe(400)
    expect(res.body.error.message).toContain('非法 startTime 参数')
  })
})

describe('GET /api/admin/audit-logs（scope=login）', () => {
  it('查 login_attempts，loginScope 默认 admin，返回 attempts + pagination', async () => {
    attemptsCount.mockResolvedValue(9)
    const { res } = await run('GET', '/', adminReq({ scope: 'login' }))

    expect(auditFindMany).not.toHaveBeenCalled()
    expect(attemptsCount).toHaveBeenCalledWith({ where: { scope: 'admin' } })
    expect(attemptsFindMany).toHaveBeenCalledWith({
      where: { scope: 'admin' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 0,
      take: 50
    })
    expect(res.body).toEqual({
      success: true,
      data: {
        attempts: [baseAttempt],
        pagination: { total: 9, page: 1, limit: 50 }
      }
    })
  })

  it('loginScope=user 过滤 scope 字段', async () => {
    await run('GET', '/', adminReq({ scope: 'login', loginScope: 'user' }))

    expect(attemptsFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { scope: 'user' }
    }))
  })

  it('keyword 搜索 username/ip', async () => {
    await run('GET', '/', adminReq({ scope: 'login', keyword: 'admin@' }))

    expect(attemptsFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        scope: 'admin',
        OR: [
          { username: { contains: 'admin@' } },
          { ip: { contains: 'admin@' } }
        ]
      }
    }))
  })

  it('success 过滤生效', async () => {
    await run('GET', '/', adminReq({ scope: 'login', success: 'false' }))

    expect(attemptsFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { scope: 'admin', success: false }
    }))
  })

  it('scope=login 时忽略 adminId/action 等操作维度参数', async () => {
    await run('GET', '/', adminReq({
      scope: 'login',
      adminId: 'admin-1',
      action: 'user-delete',
      targetType: 'user',
      adminName: 'x'
    }))

    expect(attemptsFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { scope: 'admin' }
    }))
  })
})

describe('GET /api/admin/audit-logs/stats', () => {
  it('返回 total 与 failed（failed=success=false 计数）+ 失败按动作聚合 TOP（归一化动态 id）', async () => {
    auditCount.mockResolvedValueOnce(42).mockResolvedValueOnce(7)
    auditFindMany.mockResolvedValueOnce([
      { action: 'POST /api/admin/settings/reliability' },
      { action: 'POST /api/admin/settings/reliability' },
      { action: 'POST /api/admin/system/capabilities/probe' },
      { action: 'POST /api/admin/virtual-learners/sessions/ee795d57-54ea-4051-8da1-9005318cc7c0/autopilot/start' },
      { action: 'POST /api/admin/virtual-learners/sessions/aa111111-2222-3333-4444-555555555555/autopilot/start' },
    ])
    const { res } = await run('GET', '/stats', adminReq())

    expect(auditCount).toHaveBeenCalledTimes(2)
    expect(auditCount).toHaveBeenNthCalledWith(1, { where: {} })
    expect(auditCount).toHaveBeenNthCalledWith(2, { where: { success: false } })
    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { success: false },
      select: { action: true },
    }))
    expect(res.body).toEqual({
      success: true,
      data: {
        stats: { total: 42, failed: 7 },
        failureByAction: [
          { action: 'POST /api/admin/settings/reliability', count: 2 },
          { action: 'POST /api/admin/virtual-learners/sessions/:id/autopilot/start', count: 2 },
          { action: 'POST /api/admin/system/capabilities/probe', count: 1 },
        ],
      }
    })
  })

  it('同筛选参数生效（scope=login + keyword + success 沿用）', async () => {
    attemptsCount.mockResolvedValueOnce(5).mockResolvedValueOnce(2)
    await run('GET', '/stats', adminReq({ scope: 'login', keyword: '127.0.0.1' }))

    expect(attemptsCount).toHaveBeenNthCalledWith(1, {
      where: {
        scope: 'admin',
        OR: [{ username: { contains: '127.0.0.1' } }, { ip: { contains: '127.0.0.1' } }]
      }
    })
    expect(attemptsCount).toHaveBeenNthCalledWith(2, {
      where: {
        scope: 'admin',
        OR: [{ username: { contains: '127.0.0.1' } }, { ip: { contains: '127.0.0.1' } }],
        success: false
      }
    })
  })

  it('非法 timeRange → 400（stats 同校验）', async () => {
    const { res } = await run('GET', '/stats', adminReq({ timeRange: 'bad' }))

    expect(res.statusCode).toBe(400)
    expect(attemptsCount).not.toHaveBeenCalled()
    expect(auditCount).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/audit-logs（服务端排序）', () => {
  it('默认：createdAt 倒序 + id 稳定次级键', async () => {
    await run('GET', '/', adminReq())
    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
    }))
  })

  it('sort=success&order=asc：按结果升序，createdAt 倒序 + id 兜底', async () => {
    await run('GET', '/', adminReq({ sort: 'success', order: 'asc' }))
    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ success: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }]
    }))
  })

  it('非法 sort → 400 且不查库', async () => {
    const { res } = await run('GET', '/', adminReq({ sort: 'password' }))
    expect(res.statusCode).toBe(400)
    expect(auditFindMany).not.toHaveBeenCalled()
  })

  it('非法 order → 400 且不查库', async () => {
    const { res } = await run('GET', '/', adminReq({ order: 'sideways' }))
    expect(res.statusCode).toBe(400)
    expect(auditFindMany).not.toHaveBeenCalled()
  })
})
