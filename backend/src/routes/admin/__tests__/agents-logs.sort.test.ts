/**
 * GET /agents/logs 服务端排序：白名单 + 方向校验 + 稳定次级键（时间倒序 + id）。
 *
 * 说明：token 列不参与服务端排序（前端「输入/输出」是同 trace 网关行合并后的口径），
 * 故白名单仅 calledAt / durationMs。
 */

export {}

type RouteHandler = (req: unknown, res: unknown, next?: (error?: unknown) => void) => unknown

interface RouteLayer {
  route?: {
    path?: string
    methods?: Record<string, boolean>
    stack?: Array<{ handle: RouteHandler }>
  }
}

interface RouterLike {
  stack: RouteLayer[]
}

interface ResponseLike {
  statusCode: number
  body?: { data?: { logs?: Array<{ errorCategory?: string }> } }
  status: jest.Mock
  json: jest.Mock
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

import platformRouter from '../platform'
const { toErrorPayload } = require('../../../core/app-error') as typeof import('../../../core/app-error')

function getRouteHandler(router: unknown, path: string, method: string): RouteHandler {
  const stack = (router as RouterLike).stack
  const layer = stack.find(
    (item) => item.route?.path === path && item.route?.methods?.[method]
  )
  const routeStack = layer?.route?.stack
  if (!routeStack || routeStack.length === 0) throw new Error(`Route not found: ${method.toUpperCase()} ${path}`)
  return routeStack[routeStack.length - 1].handle
}

function createResponse(): ResponseLike {
  const res: ResponseLike = { statusCode: 200, body: undefined, status: jest.fn(), json: jest.fn() }
  res.status = jest.fn((code: number) => {
    res.statusCode = code
    return res
  })
  res.json = jest.fn((payload: { data?: { logs?: Array<{ errorCategory?: string }> } }) => {
    res.body = payload
    return res
  })
  return res
}

async function run(handler: RouteHandler, req: unknown): Promise<ResponseLike> {
  const res = createResponse()
  const next = (error?: unknown) => {
    if (error !== undefined) {
      const payload = toErrorPayload(error, false)
      res.status(payload.status).json(payload.body)
    }
  }
  await handler(req, res, next)
  return res
}

const handler = () => getRouteHandler(platformRouter, '/agents/logs', 'get')

beforeEach(() => {
  jest.clearAllMocks()
  findMany.mockResolvedValue([])
  count.mockResolvedValue(0)
  groupBy.mockResolvedValue([])
})

describe('执行日志服务端排序', () => {
  it('默认：时间倒序 + id 稳定次级键', async () => {
    const res = await run(handler(), { query: {} })
    expect(res.statusCode).toBe(200)
    expect(findMany.mock.calls[0][0].orderBy).toEqual([{ calledAt: 'desc' }, { id: 'desc' }])
  })

  it('sort=durationMs&order=asc：按耗时升序，时间倒序 + id 兜底', async () => {
    const res = await run(handler(), { query: { sort: 'durationMs', order: 'asc' } })
    expect(res.statusCode).toBe(200)
    expect(findMany.mock.calls[0][0].orderBy).toEqual([
      { durationMs: 'asc' },
      { calledAt: 'desc' },
      { id: 'desc' },
    ])
  })

  it('sort=calledAt&order=asc：按时间升序 + id 兜底', async () => {
    const res = await run(handler(), { query: { sort: 'calledAt', order: 'asc' } })
    expect(res.statusCode).toBe(200)
    expect(findMany.mock.calls[0][0].orderBy).toEqual([{ calledAt: 'asc' }, { id: 'desc' }])
  })

  it('非法 sort → 400，且不查库', async () => {
    const res = await run(handler(), { query: { sort: 'password' } })
    expect(res.statusCode).toBe(400)
    expect(findMany).not.toHaveBeenCalled()
  })

  it('非法 order → 400，且不查库', async () => {
    const res = await run(handler(), { query: { sort: 'durationMs', order: 'sideways' } })
    expect(res.statusCode).toBe(400)
    expect(findMany).not.toHaveBeenCalled()
  })
})

/* 2026-11-07：表格里显示/复制的链路 ID 对无 traceId 的记录是合成值 `log:<id>`
   （live.ts mapLogsToSpans 的兜底）。运维把它粘回来定位时必须能命中——按主键 contains 查。 */
describe('链路 ID 直达：log: 前缀按主键查', () => {
  it('traceId=log:<id> → 查 id 列，不查 traceId 列', async () => {
    const res = await run(handler(), { query: { traceId: 'log:acl_123_abc' } })
    expect(res.statusCode).toBe(200)
    const where = JSON.stringify(findMany.mock.calls[0][0].where)
    expect(where).toContain('acl_123_abc')
    expect(where).not.toContain('log:')
  })

  it('traceId=tr:<id> → 仍按 traceId 列模糊查', async () => {
    const res = await run(handler(), { query: { traceId: 'tr:abc' } })
    expect(res.statusCode).toBe(200)
    expect(JSON.stringify(findMany.mock.calls[0][0].where)).toContain('tr:abc')
  })
})

/* FN1 闭环：列表回传派生错误类别，供前端错误摘要条 chip 聚合与下钻同源（此前漏选 errorCategory
   → 前端整列兜底「其他」→ 点 chip 查询 0 行空态）。 */
describe('执行日志错误类别回传（FN1）', () => {
  const baseRow = {
    callerAgent: null,
    sourceEntry: 'platform',
    durationMs: 10,
    metadata: null,
    executionLayer: 'api-gateway',
    promptTokens: 0,
    completionTokens: 0,
  }

  it('select 拉取 errorCategory 列；无类别行按启发式归并、有类别行原样回传', async () => {
    findMany.mockResolvedValue([
      { ...baseRow, id: 'l1', agentId: 'api-gateway', success: false, error: 'CALLER_ABORTED: user canceled', errorCode: 'CALLER_ABORTED', errorCategory: null, traceId: 'tr:1', calledAt: new Date('2026-10-05T00:00:00Z') },
      { ...baseRow, id: 'l2', agentId: 'api-gateway', success: false, error: 'boom', errorCode: 'UPSTREAM_500', errorCategory: 'provider_timeout', traceId: 'tr:2', calledAt: new Date('2026-10-05T00:00:01Z') },
    ])
    const res = await run(handler(), { query: { keyword: 'fn1-marker' } })
    expect(res.statusCode).toBe(200)
    expect(findMany.mock.calls[0][0].select.errorCategory).toBe(true)
    const logs = res.body.data.logs
    expect(logs[0].errorCategory).toBe('caller_abort')
    expect(logs[1].errorCategory).toBe('provider_timeout')
  })
})
