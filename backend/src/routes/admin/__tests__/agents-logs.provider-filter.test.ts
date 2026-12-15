/**
 * 回归：执行日志 GET /agents/logs 的 providerId / executionLayer 过滤（2026-12-05）。
 *
 * 背景：Skill 详情「最近调用」的会话 / 模型 / Token 三列整排是「—」。
 * 模型名与 prompt/completion tokens 只落在**网关行**上，而网关行的 agentId 恒为
 * 'api-gateway'（真正的上游记在 providerId，如 'skill:teaching-turn'）——按 agentId
 * 查某个 Skill 时网关行根本不在返回集里，前端无从配对。
 * 这里锁住新增的 providerId 通道：条件真的写进 where，且不同 providerId 不共用行缓存。
 */

export {}

type RouteHandler = (...args: unknown[]) => unknown

interface RouterLike {
  stack: Array<{
    route?: {
      path?: string
      methods?: Record<string, boolean>
      stack: Array<{ handle: RouteHandler }>
    }
  }>
}

const findMany = jest.fn()
const count = jest.fn()
const groupBy = jest.fn()

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    agent_call_logs: { findMany, count, groupBy },
    users: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
  },
}))

jest.mock('../../../config/telemetry-database', () => ({
  __esModule: true,
  default: jest.requireMock('../../../config/database').default,
  isTelemetryDatabaseSplit: () => false
}));
jest.mock('../../../config/system-database', () => ({
  __esModule: true,
  default: { $executeRawUnsafe: jest.fn().mockResolvedValue([]), $disconnect: jest.fn() },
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
jest.mock('../../../services/learning/goal-conversation.service', () => ({
  generateLearningPathFromConversation: jest.fn(),
}))

import platformRouter, { __clearExecLogsCachesForTests } from '../platform'
import { execLogsRowsKey } from '../platform.caches'

function getRouteHandler(router: unknown, path: string, method: string): RouteHandler {
  const layer = (router as RouterLike).stack.find(
    (item) => item.route?.path === path && item.route?.methods?.[method]
  )
  if (!layer?.route) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`)
  return layer.route.stack[layer.route.stack.length - 1].handle
}

interface TestResponse {
  statusCode: number
  body: unknown
  status: (code: number) => TestResponse
  json: (payload: unknown) => TestResponse
}

interface TestRequest {
  query: Record<string, string | undefined>
}

function createResponse(): TestResponse {
  const res: TestResponse = {
    statusCode: 200,
    body: undefined,
    status: jest.fn((code: number) => {
      res.statusCode = code
      return res
    }),
    json: (payload: unknown) => {
      res.body = payload
      return res
    },
  }
  return res
}

async function run(handler: RouteHandler, req: TestRequest): Promise<TestResponse> {
  const res = createResponse()
  await handler(req, res, jest.fn())
  return res
}

beforeEach(() => {
  jest.clearAllMocks()
  __clearExecLogsCachesForTests()
  findMany.mockResolvedValue([])
  count.mockResolvedValue(0)
  groupBy.mockResolvedValue([])
})

describe('执行日志 providerId 过滤（Skill 详情最近调用补模型与 Token）', () => {
  it('providerId 写进 where（网关行靠它定位上游 Skill）', async () => {
    const res = await run(getRouteHandler(platformRouter, '/agents/logs', 'get'), {
      query: { providerId: 'skill:teaching-turn' },
    })
    expect(res.statusCode).toBe(200)
    expect(findMany.mock.calls[0][0].where.providerId).toBe('skill:teaching-turn')
  })

  it('executionLayer 写进 where（只取网关行时才要）', async () => {
    await run(getRouteHandler(platformRouter, '/agents/logs', 'get'), {
      query: { providerId: 'skill:teaching-turn', executionLayer: 'api-gateway' },
    })
    const where = findMany.mock.calls[0][0].where
    expect(where.providerId).toBe('skill:teaching-turn')
    expect(where.executionLayer).toBe('api-gateway')
  })

  it('不传时不影响原查询（默认口径不变）', async () => {
    await run(getRouteHandler(platformRouter, '/agents/logs', 'get'), { query: { agentId: 'skill:a' } })
    const where = findMany.mock.calls[0][0].where
    expect(where).not.toHaveProperty('providerId')
    expect(where).not.toHaveProperty('executionLayer')
  })

  it('行缓存键含 providerId / executionLayer：不同 Skill 不共用同一份缓存', () => {
    const base = { timeRange: 'week', agentId: 'api-gateway' }
    const a = execLogsRowsKey({ ...base, providerId: 'skill:a' })
    const b = execLogsRowsKey({ ...base, providerId: 'skill:b' })
    const c = execLogsRowsKey({ ...base, providerId: 'skill:a', executionLayer: 'api-gateway' })
    expect(a).not.toBe(b)
    expect(a).not.toBe(c)
  })

  it('两次不同 providerId 的请求各查一次库（不被缓存顶掉）', async () => {
    const handler = getRouteHandler(platformRouter, '/agents/logs', 'get')
    await run(handler, { query: { providerId: 'skill:a' } })
    await run(handler, { query: { providerId: 'skill:b' } })
    // 同一处理器会为行/统计各查一次，这里只看「两个 providerId 都被真正下推到库里」
    const seen = [...new Set(findMany.mock.calls.map((c) => c[0]?.where?.providerId).filter(Boolean))]
    expect(seen).toEqual(['skill:a', 'skill:b'])
  })
})
