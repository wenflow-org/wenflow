/**
 * 回归：管理端执行日志 GET /agents/logs 默认排除「系统金丝雀」探针流量
 *
 * 背景：能力健康探针以 sourceEntry='system-canary' 走网关，超时中断会被记成
 * CALLER_ABORTED 的失败调用行；总览「待排查项」按 agentId 聚合失败 span，
 * 若不排除会把系统自检噪声当成业务故障。
 */

export {}

type RouteHandler = (...args: unknown[]) => unknown

interface RouterLayer {
  route?: {
    path?: string
    methods?: Record<string, boolean>
    stack: Array<{ handle: RouteHandler }>
  }
}

interface ExecLogResponseBody {
  data: { stats: { canary: number; total: number } }
}

interface MockResponse {
  statusCode: number
  body?: ExecLogResponseBody
  status(code: number): MockResponse
  json(payload: unknown): MockResponse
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

function getRouteHandler(router: unknown, path: string, method: string): RouteHandler {
  const layer = (router as { stack: RouterLayer[] }).stack.find(
    (item) => item.route?.path === path && item.route?.methods?.[method]
  )
  if (!layer?.route) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`)
  return layer.route.stack[layer.route.stack.length - 1].handle
}

function createResponse(): MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    body: undefined,
    status(code: number) {
      res.statusCode = code
      return res
    },
    json(payload: unknown) {
      res.body = payload as ExecLogResponseBody
      return res
    },
  }
  return res
}

async function run(handler: RouteHandler, req: unknown): Promise<MockResponse> {
  const res = createResponse()
  await handler(req, res, jest.fn())
  return res
}

// sourceEntry 为非空列（String @default("platform")），排除条件不能带 { sourceEntry: null }
const CANARY_EXCLUSION = { sourceEntry: { not: 'system-canary' } }

interface WhereClauseLike {
  sourceEntry?: { not?: unknown }
  errorCode?: { contains?: string }
  NOT?: { OR?: WhereClauseLike[] }
  OR?: WhereClauseLike[]
}

function hasCanaryExclusion(and: WhereClauseLike[]): boolean {
  return (and || []).some((clause) => clause?.sourceEntry?.not === 'system-canary')
}

beforeEach(() => {
  jest.clearAllMocks()
  // 进程内缓存跨用例复用会返回上一用例的 payload（断言变空跑）——每次清空
  __clearExecLogsCachesForTests()
  findMany.mockResolvedValue([])
  count.mockResolvedValue(0)
  groupBy.mockResolvedValue([])
})

describe('执行日志默认排除金丝雀探针（回归）', () => {
  it('未显式按 sourceEntry 筛选时，默认追加 system-canary 排除条件', async () => {
    const res = await run(getRouteHandler(platformRouter, '/agents/logs', 'get'), { query: {} })

    expect(res.statusCode).toBe(200)
    const where = findMany.mock.calls[0][0].where
    expect(where.AND).toEqual(expect.arrayContaining([CANARY_EXCLUSION]))
  })

  it('显式 sourceEntry=system-canary 时不追加排除，便于排查探针本身', async () => {
    const res = await run(getRouteHandler(platformRouter, '/agents/logs', 'get'), {
      query: { sourceEntry: 'system-canary' },
    })

    expect(res.statusCode).toBe(200)
    const where = findMany.mock.calls[0][0].where
    expect(where.sourceEntry).toBe('system-canary')
    expect(hasCanaryExclusion(where.AND)).toBe(false)
  })

  it('默认查询时 canary 计数与统计同源自一次 groupBy（2026-10-04 性能批：省第二趟全窗走查）', async () => {
    groupBy.mockResolvedValue([
      { sourceEntry: 'platform', success: true, _count: { _all: 10 } },
      { sourceEntry: 'platform', success: false, _count: { _all: 2 } },
      { sourceEntry: 'system-canary', success: true, _count: { _all: 3 } },
    ])
    const res = await run(getRouteHandler(platformRouter, '/agents/logs', 'get'), {
      query: { timeRange: 'week', status: 'error' },
    })

    expect(res.statusCode).toBe(200)
    // 独立的 canary count 已退役：统计与 canary 由同一 groupBy 扫描派生
    expect(count).not.toHaveBeenCalled()
    expect(groupBy).toHaveBeenCalledTimes(1)
    const statsWhere = groupBy.mock.calls[0][0].where
    // 统计口径 where 不含 canary 排除子句（canary 行随扫描返回，JS 侧从主口径剔除）
    expect(hasCanaryExclusion(statsWhere.AND)).toBe(false)
    expect(statsWhere.calledAt).toBeDefined()
    expect(res.body!.data.stats.canary).toBe(3)
    expect(res.body!.data.stats.total).toBe(12)
  })

  it('显式 sourceEntry 筛选时不追加 canary 计数（stats.canary = 0）', async () => {
    const res = await run(getRouteHandler(platformRouter, '/agents/logs', 'get'), {
      query: { sourceEntry: 'system-canary' },
    })

    expect(res.statusCode).toBe(200)
    expect(count).not.toHaveBeenCalled()
    expect(res.body!.data.stats.canary).toBe(0)
  })
})

/**
 * 2026-11-08 审计：状态档三分的 where 判据。
 * 平台口径里「失败」= 没成功（含超时），超时是失败的原因分类（失败归因的 provider_timeout 桶），
 * 所以 status=failed 只加 `success: false`、**不**排除超时——总览「近 7 天失败 N 次」下钻过来
 * 要拿到同一批行（旧写法发 status=error 排除超时 → 下钻比总数少掉超时那几行）。
 */
describe('执行日志状态档 where 判据（failed / error / timeout）', () => {
  const andOf = () => (findMany.mock.calls[0][0].where.AND || []) as WhereClauseLike[]
  const hasTimeoutExclusion = (and: WhereClauseLike[]) =>
    and.some((c) => c?.NOT?.OR?.some((o) => String(o.errorCode?.contains || '').includes('TIMEOUT')))
  const hasTimeoutOnly = (and: WhereClauseLike[]) =>
    and.some((c) => c?.OR?.some((o) => o.errorCode?.contains === 'TIMEOUT'))

  it('status=failed → 只加 success:false（含超时，一行不漏）', async () => {
    const res = await run(getRouteHandler(platformRouter, '/agents/logs', 'get'), {
      query: { timeRange: 'week', status: 'failed' },
    })

    expect(res.statusCode).toBe(200)
    const and = andOf()
    expect(and).toEqual(expect.arrayContaining([{ success: false }]))
    expect(hasTimeoutExclusion(and)).toBe(false)
    expect(hasTimeoutOnly(and)).toBe(false)
  })

  it('status=error → success:false 且排除超时（细分档仍可用）', async () => {
    await run(getRouteHandler(platformRouter, '/agents/logs', 'get'), {
      query: { timeRange: 'week', status: 'error' },
    })

    const and = andOf()
    expect(and).toEqual(expect.arrayContaining([{ success: false }]))
    expect(hasTimeoutExclusion(and)).toBe(true)
  })

  it('status=timeout → success:false 且只要超时（快捷子档）', async () => {
    await run(getRouteHandler(platformRouter, '/agents/logs', 'get'), {
      query: { timeRange: 'week', status: 'timeout' },
    })

    const and = andOf()
    expect(and).toEqual(expect.arrayContaining([{ success: false }]))
    expect(hasTimeoutOnly(and)).toBe(true)
  })
})
