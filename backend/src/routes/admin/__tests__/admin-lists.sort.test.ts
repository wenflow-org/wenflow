/**
 * 站内通知 / 成就解锁记录：服务端排序（白名单 + 方向 + createdAt/earnedAt 稳定次级键）。
 */

export {}

type RouteHandler = (...args: unknown[]) => unknown

interface RouteLayer {
  route?: {
    path?: string
    methods?: Record<string, boolean | undefined>
    stack?: Array<{ handle: RouteHandler }>
  }
}

const notifFindMany = jest.fn()
const notifCount = jest.fn()
const achFindMany = jest.fn()
const achCount = jest.fn()
// 成就列表默认走「仅真实用户」口径：会先扫一次 users 拿排除 id（2026-10-09 起为 id 排除式）
const usersFindMany = jest.fn()

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    users: { findUnique: jest.fn(async () => ({ isAdmin: true })), findMany: usersFindMany },
    notifications: { findMany: notifFindMany, count: notifCount },
    achievements: { findMany: achFindMany, count: achCount },
  },
}))
jest.mock('../../../middleware/auth.middleware', () => ({ authMiddleware: jest.fn() }))
jest.mock('../../../middleware/audit-context', () => ({
  setAuditAction: jest.fn(),
  setAuditBefore: jest.fn(),
  setAuditAfter: jest.fn(),
}))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}))
jest.mock('../../../services/achievements/achievement-system', () => ({ ACHIEVEMENTS: [] }))
jest.mock('../../../services/achievements/achievement.service', () => ({
  __esModule: true,
  default: { addXp: jest.fn(), checkAndUnlockAchievements: jest.fn() },
}))

import notificationsRouter from '../notifications'
import achievementsRouter from '../achievements'
import { toErrorPayload } from '../../../core/app-error'

function getRouteHandler(router: unknown, path: string, method: string): RouteHandler {
  const stack = (router as { stack?: RouteLayer[] }).stack ?? []
  const layer = stack.find(
    (item) => item.route?.path === path && item.route?.methods?.[method]
  )
  const handler = layer?.route?.stack?.[layer.route.stack.length - 1]?.handle
  if (!handler) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`)
  return handler
}

beforeEach(() => {
  jest.clearAllMocks()
  // 身份扫描（select 含 isVirtualLearner、无 where）→ 一行测试账号，保证排除式非空
  usersFindMany.mockResolvedValue([
    { id: 'u-test', name: 'e2e_ms0fz3yx', email: 'e2e_ms0fz3yx@example.com', isVirtualLearner: false },
  ])
})

type TestResponse = {
  statusCode: number
  body: unknown
  status: jest.Mock
  json: jest.Mock
}

function createResponse(): TestResponse {
  const res: TestResponse = { statusCode: 200, body: undefined, status: jest.fn(), json: jest.fn() }
  res.status.mockImplementation((code: number) => {
    res.statusCode = code
    return res
  })
  res.json.mockImplementation((payload: unknown) => {
    res.body = payload
    return res
  })
  return res
}

async function run(handler: RouteHandler, req: unknown): Promise<TestResponse> {
  const res = createResponse()
  const next = (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false)
      res.status(payload.status).json(payload.body)
    }
  }
  await handler(req, res, next)
  return res
}

const adminReq = () => ({ query: {} as Record<string, unknown>, user: { userId: 'admin-1' }, headers: {}, body: {}, params: {} })

beforeEach(() => {
  jest.clearAllMocks()
  notifFindMany.mockResolvedValue([])
  notifCount.mockResolvedValue(0)
  achFindMany.mockResolvedValue([])
  achCount.mockResolvedValue(0)
})

describe('站内通知列表（服务端排序）', () => {
  it('默认：createdAt 倒序 + id 稳定次级键', async () => {
    const res = await run(getRouteHandler(notificationsRouter, '/', 'get'), adminReq())
    expect(res.statusCode).toBe(200)
    expect(notifFindMany.mock.calls[0][0].orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }])
  })

  it('sort=isRead&order=asc：未读优先，createdAt 倒序 + id 兜底', async () => {
    const r = adminReq()
    r.query = { sort: 'isRead', order: 'asc' }
    await run(getRouteHandler(notificationsRouter, '/', 'get'), r)
    expect(notifFindMany.mock.calls[0][0].orderBy).toEqual([
      { isRead: 'asc' },
      { createdAt: 'desc' },
      { id: 'desc' },
    ])
  })

  it('非法 sort → 400 且不查库', async () => {
    const r = adminReq()
    r.query = { sort: 'password' }
    const res = await run(getRouteHandler(notificationsRouter, '/', 'get'), r)
    expect(res.statusCode).toBe(400)
    expect(notifFindMany).not.toHaveBeenCalled()
  })
})

describe('成就解锁记录（服务端排序）', () => {
  it('默认：earnedAt 倒序 + id 稳定次级键', async () => {
    await run(getRouteHandler(achievementsRouter, '/records', 'get'), adminReq())
    expect(achFindMany.mock.calls[0][0].orderBy).toEqual([{ earnedAt: 'desc' }, { id: 'desc' }])
  })

  it('sort=xpReward&order=asc：按 XP 升序，earnedAt 倒序 + id 兜底', async () => {
    const r = adminReq()
    r.query = { sort: 'xpReward', order: 'asc' }
    await run(getRouteHandler(achievementsRouter, '/records', 'get'), r)
    expect(achFindMany.mock.calls[0][0].orderBy).toEqual([
      { xpReward: 'asc' },
      { earnedAt: 'desc' },
      { id: 'desc' },
    ])
  })

  it('非法 order → 400 且不查库', async () => {
    const r = adminReq()
    r.query = { order: 'sideways' }
    const res = await run(getRouteHandler(achievementsRouter, '/records', 'get'), r)
    expect(res.statusCode).toBe(400)
    expect(achFindMany).not.toHaveBeenCalled()
  })
})
