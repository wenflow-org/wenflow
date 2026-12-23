// 管理员用户软删除（Phase 1）行为测试：DELETE /:id 与 POST /batch-delete 只做标记、
// 列表/详情默认隐藏已删账号、行数据仍保留在库中。
export {}

type RouteHandler = (...args: unknown[]) => Promise<unknown>

interface MockResponseBody {
  success?: boolean
  data: {
    deletedCount?: number
    pagination?: { total: number; page: number; limit: number }
  }
  error: { code?: string; message?: string }
}

interface MockResponse {
  statusCode: number
  body: MockResponseBody
  status(code: number): MockResponse
  json(payload: unknown): MockResponse
}

const routes: Record<string, RouteHandler[]> = {}

const usersFindUnique = jest.fn()
const usersFindFirst = jest.fn()
const usersFindMany = jest.fn()
const usersCount = jest.fn()
const usersUpdate = jest.fn()
const usersUpdateMany = jest.fn()
const usersDelete = jest.fn()
const usersDeleteMany = jest.fn()
const virtualProfilesFindMany = jest.fn()
const loggerInfo = jest.fn()

jest.mock('express', () => ({
  __esModule: true,
  default: {
    Router: () => ({
      use: jest.fn(),
      get: (path: string, ...handlers: RouteHandler[]) => { routes[`GET ${path}`] = handlers },
      post: (path: string, ...handlers: RouteHandler[]) => { routes[`POST ${path}`] = handlers },
      patch: (path: string, ...handlers: RouteHandler[]) => { routes[`PATCH ${path}`] = handlers },
      delete: (path: string, ...handlers: RouteHandler[]) => { routes[`DELETE ${path}`] = handlers }
    })
  }
}))

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    users: {
      findUnique: usersFindUnique,
      findFirst: usersFindFirst,
      findMany: usersFindMany,
      count: usersCount,
      update: usersUpdate,
      updateMany: usersUpdateMany,
      delete: usersDelete,
      deleteMany: usersDeleteMany
    },
    virtual_learner_profiles: {
      findMany: virtualProfilesFindMany
    }
  }
}))

jest.mock('../../middleware/auth.middleware', () => ({ authMiddleware: jest.fn() }))
jest.mock('../../utils/logger', () => ({ logger: { info: loggerInfo, error: jest.fn(), warn: jest.fn() } }))

require('../admin/users')
const { toErrorPayload } = require('../../core/app-error') as typeof import('../../core/app-error')

function createResponse(): MockResponse {
  return {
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
}

/** 操作者鉴权通过：ensureAdmin 走 users.findUnique */
function mockOperatorAdmin() {
  usersFindUnique.mockImplementationOnce(() => Promise.resolve({ isAdmin: true }))
}

function runHandler(route: string, req: unknown): Promise<MockResponse> {
  const res = createResponse()
  const handlers = routes[route]
  const next = (error?: unknown) => {
    if (error !== undefined) {
      const payload = toErrorPayload(error, false)
      res.status(payload.status).json(payload.body)
    }
  }
  return handlers[handlers.length - 1](req, res, next).then(() => res)
}

describe('DELETE /admin/users/:id 软删除', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('删除改为标记 deletedAt/deletedBy，行数据保留（不调用物理删除）', async () => {
    mockOperatorAdmin()
    usersFindUnique.mockImplementationOnce(() =>
      Promise.resolve({ id: 'u2', isAdmin: false, deletedAt: null })
    )
    usersUpdate.mockResolvedValue({ id: 'u2' })

    const res = await runHandler('DELETE /:id', { user: { userId: 'admin-1' }, params: { id: 'u2' } })

    expect(res.statusCode).toBe(200)
    expect(usersUpdate).toHaveBeenCalledWith({
      where: { id: 'u2' },
      data: {
        deletedAt: expect.anything(),
        deletedBy: 'admin-1',
        updatedAt: expect.anything()
      }
    })
    const updateData = (usersUpdate.mock.calls[0][0] as { data: { deletedAt: unknown; updatedAt: unknown } }).data
    expect(updateData.deletedAt).toBeInstanceOf(Date)
    expect(updateData.updatedAt).toBeInstanceOf(Date)
    expect(usersDelete).not.toHaveBeenCalled()
    expect(usersDeleteMany).not.toHaveBeenCalled()
    expect(loggerInfo).toHaveBeenCalledWith('用户已软删除', { userId: 'u2', deletedBy: 'admin-1' })
  })

  it('已软删账号重复删除返回 409 ALREADY_DELETED', async () => {
    mockOperatorAdmin()
    usersFindUnique.mockImplementationOnce(() =>
      Promise.resolve({ id: 'u2', isAdmin: false, deletedAt: new Date() })
    )

    const res = await runHandler('DELETE /:id', { user: { userId: 'admin-1' }, params: { id: 'u2' } })

    expect(res.statusCode).toBe(409)
    expect(res.body.error.code).toBe('ALREADY_DELETED')
    expect(usersUpdate).not.toHaveBeenCalled()
  })

  it('不能删除当前登录管理员（前置保护保留）', async () => {
    mockOperatorAdmin()

    const res = await runHandler('DELETE /:id', { user: { userId: 'admin-1' }, params: { id: 'admin-1' } })

    expect(res.statusCode).toBe(400)
    expect(usersUpdate).not.toHaveBeenCalled()
  })

  /* 2026-10-14 用户拍板把管理员下限从 2 放宽到 1（只挡真正最后一个）：本用例原先用
     「共 2 名管理员」断言 409，等于把「必须留 2 名」钉住了；现在 2 名时删一名是允许的，
    门槛降到「删完一个都不剩」。 */
  it('最后管理员保护：共 2 名管理员时，删掉其中一名是允许的（下限 1）', async () => {
    mockOperatorAdmin()
    usersFindUnique.mockImplementationOnce(() =>
      Promise.resolve({ id: 'admin-2', isAdmin: true, deletedAt: null })
    )
    usersCount.mockResolvedValue(2)

    const res = await runHandler('DELETE /:id', { user: { userId: 'admin-1' }, params: { id: 'admin-2' } })

    expect(res.statusCode).toBe(200)
    expect(usersUpdate).toHaveBeenCalledTimes(1)
  })

  it('最后管理员保护：系统只剩这一名管理员时不可删除', async () => {
    mockOperatorAdmin()
    usersFindUnique.mockImplementationOnce(() =>
      Promise.resolve({ id: 'admin-2', isAdmin: true, deletedAt: null })
    )
    usersCount.mockResolvedValue(1)

    const res = await runHandler('DELETE /:id', { user: { userId: 'admin-1' }, params: { id: 'admin-2' } })

    expect(res.statusCode).toBe(409)
    expect(res.body.error.code).toBe('LAST_ADMIN_PROTECTED')
    expect(res.body.error.message).toContain('至少需要保留 1 名管理员')
    expect(usersUpdate).not.toHaveBeenCalled()
  })
})

describe('POST /admin/users/batch-delete 批量软删除', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('updateMany 仅标记未删账号并返回删除计数，保持响应形状', async () => {
    mockOperatorAdmin()
    virtualProfilesFindMany.mockResolvedValue([])
    usersFindMany.mockResolvedValue([])
    usersUpdateMany.mockResolvedValue({ count: 2 })

    const res = await runHandler('POST /batch-delete', {
      user: { userId: 'admin-1' },
      body: { ids: ['u2', 'u3'] }
    })

    expect(res.statusCode).toBe(200)
    expect(res.body.data.deletedCount).toBe(2)
    expect(usersUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['u2', 'u3'] }, deletedAt: null },
      data: {
        deletedAt: expect.anything(),
        deletedBy: 'admin-1',
        updatedAt: expect.anything()
      }
    })
    const updateManyData = (usersUpdateMany.mock.calls[0][0] as { data: { deletedAt: unknown; updatedAt: unknown } }).data
    expect(updateManyData.deletedAt).toBeInstanceOf(Date)
    expect(updateManyData.updatedAt).toBeInstanceOf(Date)
    expect(usersDeleteMany).not.toHaveBeenCalled()
  })

  it('虚拟学习者保护保留（virtual_learner_profiles 命中时 409）', async () => {
    mockOperatorAdmin()
    virtualProfilesFindMany.mockResolvedValue([{ userId: 'u2' }])

    const res = await runHandler('POST /batch-delete', {
      user: { userId: 'admin-1' },
      body: { ids: ['u2', 'u3'] }
    })

    expect(res.statusCode).toBe(409)
    expect(res.body.error.code).toBe('VIRTUAL_LEARNER_PROTECTED')
    expect(usersUpdateMany).not.toHaveBeenCalled()
  })
})

describe('GET /admin/users 列表默认隐藏已删账号', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('列表与总数查询均带 deletedAt: null', async () => {
    usersFindMany.mockResolvedValue([])
    usersCount.mockResolvedValue(0)

    const res = await runHandler('GET /', { query: {} })

    expect(res.statusCode).toBe(200)
    expect(usersFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ deletedAt: null }) })
    )
    expect(usersCount).toHaveBeenCalledWith({ where: expect.objectContaining({ deletedAt: null }) })
  })

  // 2026-10-08 端到端验证抓到的真缺陷：Number('abc') → NaN 直灌 Prisma，
  // ?limit=abc / ?page=abc 返回 500，且把 prisma.users.findMany 的调用细节回给了客户端。
  it('非法数值参数不 500：limit=abc / page=abc 回落默认分页', async () => {
    usersFindMany.mockResolvedValue([])
    usersCount.mockResolvedValue(0)

    const res = await runHandler('GET /', { query: { limit: 'abc', page: 'abc' } })

    expect(res.statusCode).toBe(200)
    expect(res.body.data.pagination).toEqual({ total: 0, page: 1, limit: 20 })
  })

  // 上限值 2026-10-10 由 200 抬到 1000：前端 live.ts 按 LIVE_LIST_FULL_LIMIT=1000
  // 做全量拉取 + 客户端分页/搜索，钳在 200 时请求 1000 静默只回 200 行（走查实锤：
  // 真实集合 269 人页头显示「共 200 人」，第 201 名之后在列表/搜索里不可达）。
  it('越界数值被夹紧：limit=99999 → 1000 上限、page=0 → 第 1 页', async () => {
    usersFindMany.mockResolvedValue([])
    usersCount.mockResolvedValue(0)

    const res = await runHandler('GET /', { query: { limit: '99999', page: '0' } })

    expect(res.statusCode).toBe(200)
    expect(res.body.data.pagination).toEqual({ total: 0, page: 1, limit: 1000 })
  })

  it('status=deleted 反转为仅查已删账号（已删列表/恢复入口）', async () => {
    usersFindMany.mockResolvedValue([])
    usersCount.mockResolvedValue(0)

    const res = await runHandler('GET /', { query: { status: 'deleted' } })

    expect(res.statusCode).toBe(200)
    expect(usersFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ deletedAt: { not: null } }) })
    )
    expect(usersCount).toHaveBeenCalledWith({ where: expect.objectContaining({ deletedAt: { not: null } }) })
  })

  it('详情接口对已删账号返回 404（默认隐藏）', async () => {
    usersFindFirst.mockResolvedValue(null)

    const res = await runHandler('GET /:id', { params: { id: 'u2' } })

    expect(res.statusCode).toBe(404)
    expect(usersFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'u2', deletedAt: null } })
    )
  })

  it('includeDeleted=1 放行已删账号（详情页恢复入口）', async () => {
    usersFindFirst.mockResolvedValue({ id: 'u2', deletedAt: new Date() })

    const res = await runHandler('GET /:id', {
      params: { id: 'u2' },
      query: { includeDeleted: '1' }
    })

    expect(res.statusCode).toBe(200)
    expect(usersFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'u2' } })
    )
  })
})

describe('POST /admin/users/:id/restore 恢复已软删用户（Phase 2）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('恢复：deletedAt/deletedBy 清空为 null，身份保留策略下不查重', async () => {
    mockOperatorAdmin()
    usersFindUnique.mockImplementationOnce(() =>
      Promise.resolve({ id: 'u2', deletedAt: new Date() })
    )
    usersUpdate.mockResolvedValue({ id: 'u2', deletedAt: null })

    const res = await runHandler('POST /:id/restore', {
      user: { userId: 'admin-1' },
      params: { id: 'u2' }
    })

    expect(res.statusCode).toBe(200)
    expect(res.body.success).toBe(true)
    expect(usersUpdate).toHaveBeenCalledWith({
      where: { id: 'u2' },
      data: {
        deletedAt: null,
        deletedBy: null,
        updatedAt: expect.anything()
      },
      select: {
        id: true,
        email: true,
        name: true,
        isAdmin: true,
        deletedAt: true
      }
    })
    expect(loggerInfo).toHaveBeenCalledWith('用户已恢复', { userId: 'u2', restoredBy: 'admin-1' })
    const restoreData = (usersUpdate.mock.calls[0][0] as { data: { updatedAt: unknown } }).data
    expect(restoreData.updatedAt).toBeInstanceOf(Date)
    // 恢复过程不触发任何查重/删除
    expect(usersFindUnique).toHaveBeenCalledTimes(2) // 操作者鉴权 + 目标查询
    expect(usersDeleteMany).not.toHaveBeenCalled()
  })

  it('目标不存在返回 404', async () => {
    mockOperatorAdmin()
    usersFindUnique.mockImplementationOnce(() => Promise.resolve(null))

    const res = await runHandler('POST /:id/restore', {
      user: { userId: 'admin-1' },
      params: { id: 'ghost' }
    })

    expect(res.statusCode).toBe(404)
    expect(usersUpdate).not.toHaveBeenCalled()
  })

  it('未软删账号重复恢复返回 409 NOT_DELETED', async () => {
    mockOperatorAdmin()
    usersFindUnique.mockImplementationOnce(() =>
      Promise.resolve({ id: 'u2', deletedAt: null })
    )

    const res = await runHandler('POST /:id/restore', {
      user: { userId: 'admin-1' },
      params: { id: 'u2' }
    })

    expect(res.statusCode).toBe(409)
    expect(res.body.error.code).toBe('NOT_DELETED')
    expect(usersUpdate).not.toHaveBeenCalled()
  })

  it('非管理员操作者被拒（403，管理员保护前置）', async () => {
    usersFindUnique.mockImplementationOnce(() => Promise.resolve({ isAdmin: false }))

    const res = await runHandler('POST /:id/restore', {
      user: { userId: 'plain-user' },
      params: { id: 'u2' }
    })

    expect(res.statusCode).toBe(403)
    expect(usersUpdate).not.toHaveBeenCalled()
  })
})
