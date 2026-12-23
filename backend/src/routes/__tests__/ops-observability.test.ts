// 运营可观测读侧路由测试：吞吐口径 / 空闲判定 / 参数夹取 / 洞察可靠性入参
export {}

type RouteHandler = (...args: unknown[]) => unknown

const routes: Record<string, RouteHandler[]> = {}
const attemptsFindMany = jest.fn()
const sessionsCount = jest.fn()
const batchJobsCount = jest.fn()
const batchJobsUpsert = jest.fn()
const batchJobsUpdateMany = jest.fn()
const leasesCount = jest.fn()
const getReliability = jest.fn()
const listAnswerExposureLogsForAdmin = jest.fn()

const mockRouter = () => ({
  get: (path: string, ...handlers: RouteHandler[]) => { routes[`GET ${path}`] = handlers },
  post: (path: string, ...handlers: RouteHandler[]) => { routes[`POST ${path}`] = handlers },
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
    llm_execution_attempts: { findMany: attemptsFindMany },
    virtual_sessions: { count: sessionsCount },
    virtual_batch_jobs: { count: batchJobsCount, upsert: batchJobsUpsert, updateMany: batchJobsUpdateMany },
    virtual_experiment_leases: { count: leasesCount }
  }
}))

jest.mock('../../config/telemetry-database', () => ({
  __esModule: true,
  default: jest.requireMock('../../config/database').default,
  isTelemetryDatabaseSplit: () => false
}));

jest.mock('../../services/learner/insight-calibration.service', () => ({
  insightCalibrationService: { getReliability }
}))

jest.mock('../../services/ai-teaching/transfer-evidence', () => ({
  listAnswerExposureLogsForAdmin
}))

require('../admin/ops-observability')
const { toErrorPayload } = require('../../core/app-error') as typeof import('../../core/app-error')

interface ResponseBody {
  success?: boolean
  data: {
    idle?: boolean
    alert?: boolean
    alertReason?: unknown
    longestLowRun?: number
    activeSessions?: number
    activeLeases?: number
    windowMinutes?: number
    minRpm?: number
    [key: string]: unknown
  }
  [key: string]: unknown
}

function createResponse() {
  return {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as unknown as ResponseBody,
    setHeader(name: string, value: string) {
      this.headers[name] = value
      return this
    },
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload as ResponseBody
      return this
    }
  }
}

function httpReq(query: Record<string, unknown> = {}, body: Record<string, unknown> = {}) {
  return { query, body, headers: {}, params: {} }
}

async function run(method: string, path: string, req: unknown) {
  const res = createResponse()
  const handlers = routes[`${method} ${path}`]
  const next = jest.fn((error?: unknown) => {
    if (error !== undefined) {
      const payload = toErrorPayload(error, false)
      res.status(payload.status).json(payload.body)
    }
  })
  await handlers[handlers.length - 1](req, res, next)
  return { res, next }
}

beforeEach(() => {
  jest.clearAllMocks()
  attemptsFindMany.mockResolvedValue([])
  sessionsCount.mockResolvedValue(0)
  batchJobsCount.mockResolvedValue(0)
  leasesCount.mockResolvedValue(0)
  listAnswerExposureLogsForAdmin.mockResolvedValue([])
})

describe('GET /throughput', () => {
  it('没有运行中的批次/会话 → idle，低 rpm 不告警', async () => {
    const { res } = await run('GET', '/throughput', httpReq())

    expect(res.statusCode).toBe(200)
    expect(res.body.success).toBe(true)
    expect(res.body.data.idle).toBe(true)
    expect(res.body.data.alert).toBe(false)
    expect(res.body.data.alertReason).toBeNull()
    expect(res.body.data.longestLowRun).toBe(60)
  })

  it('有运行中的虚拟会话但零调用 → 不空闲，照常告警', async () => {
    sessionsCount.mockResolvedValue(2)
    const { res } = await run('GET', '/throughput', httpReq())

    expect(res.body.data.idle).toBe(false)
    expect(res.body.data.activeSessions).toBe(2)
    expect(res.body.data.alert).toBe(true)
    expect(res.body.data.alertReason).toContain('低于 20 rpm')
  })

  it('批量任务与未过期租约也算运行信号', async () => {
    batchJobsCount.mockResolvedValue(1)
    const { res } = await run('GET', '/throughput', httpReq())
    expect(res.body.data.idle).toBe(false)

    jest.clearAllMocks()
    attemptsFindMany.mockResolvedValue([])
    sessionsCount.mockResolvedValue(0)
    batchJobsCount.mockResolvedValue(0)
    leasesCount.mockResolvedValue(1)
    const second = await run('GET', '/throughput', httpReq())
    expect(second.res.body.data.idle).toBe(false)
    expect(second.res.body.data.activeLeases).toBe(1)
  })

  it('窗口与下限参数夹取到合法区间', async () => {
    const { res } = await run('GET', '/throughput', httpReq({ window: '1', minRpm: '0' }))

    expect(res.body.data.windowMinutes).toBe(5)
    expect(res.body.data.minRpm).toBe(1)
    const where = attemptsFindMany.mock.calls[0][0].where
    expect(where.startedAt.gte).toBeInstanceOf(Date)
  })
})

describe('POST /batch-heartbeat', () => {
  it('缺少 runId → 400', async () => {
    const { res } = await run('POST', '/batch-heartbeat', httpReq({}, {}))
    expect(res.statusCode).toBe(400)
    expect(batchJobsUpsert).not.toHaveBeenCalled()
  })

  it('心跳 upsert：同一 runId 复用 hb: 行，重复调用只刷新状态', async () => {
    const { res } = await run('POST', '/batch-heartbeat', httpReq({}, { runId: 'nightly-1021' }))
    expect(res.statusCode).toBe(200)
    expect(res.body.data).toMatchObject({ id: 'hb:nightly-1021', runId: 'nightly-1021', staleAfterMinutes: 5 })
    const args = batchJobsUpsert.mock.calls[0][0]
    expect(args.where).toEqual({ id: 'hb:nightly-1021' })
    expect(args.create).toMatchObject({ id: 'hb:nightly-1021', kind: 'throughput-heartbeat', status: 'running' })
    expect(args.update).toMatchObject({ status: 'running' })
  })

  it('停止心跳 → running 置 done（幂等）', async () => {
    batchJobsUpdateMany.mockResolvedValue({ count: 1 })
    const { res } = await run('POST', '/batch-heartbeat/stop', httpReq({}, { runId: 'nightly-1021' }))
    expect(res.body.data).toEqual({ runId: 'nightly-1021', stopped: 1 })
    expect(batchJobsUpdateMany.mock.calls[0][0].where).toEqual({ id: 'hb:nightly-1021', status: 'running' })
  })
})

describe('GET /insight-reliability', () => {
  it('缺 userId → 400，不查服务', async () => {
    const { res } = await run('GET', '/insight-reliability', httpReq())
    expect(res.statusCode).toBe(400)
    expect(getReliability).not.toHaveBeenCalled()
  })

  it('带 pathId 透传并返回可靠性', async () => {
    getReliability.mockResolvedValue({ n: 10, hits: 8, misses: 2, hitRate: 0.8 })
    const { res } = await run('GET', '/insight-reliability', httpReq({ userId: 'u-1', pathId: 'lp-1' }))

    // 本端点只服务「建议归因命中率」卡片：必须限定 replan_attribution，
    // 否则状态评审的 insights / falsifiable_claim 会混进同一命中率。
    expect(getReliability).toHaveBeenCalledWith('u-1', 'lp-1', {
      onlyInsightTypes: ['replan_attribution'],
    })
    expect(res.body.data.hitRate).toBe(0.8)
  })
})

describe('GET /answer-exposure-logs', () => {
  const item = {
    id: 'aex_1', eventId: 'aex:sess-1:7', userId: 'u-1', pathId: 'p-1', taskId: 't-1', sessionId: 'sess-1', messageId: 7,
    mode: 'shadow', decisionSource: 'semantic-llm', cap: 'none', lexicalCap: 'none', semanticCap: 'cued', semanticOk: true,
    exposureUnavailable: false, occurredAt: '2026-12-20T01:02:03.000Z', payload: { schemaVersion: 'answer-exposure-log/v1' },
  }

  it('成功：透传 userId/pathId/sessionId/limit，返回 items/count 并设 no-store', async () => {
    listAnswerExposureLogsForAdmin.mockResolvedValue([item])
    const { res } = await run('GET', '/answer-exposure-logs', httpReq({ userId: 'u-1', pathId: 'p-1', sessionId: 'sess-1', limit: '20' }))

    expect(res.statusCode).toBe(200)
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(listAnswerExposureLogsForAdmin).toHaveBeenCalledWith({ userId: 'u-1', pathId: 'p-1', sessionId: 'sess-1', limit: 20 })
    expect(res.body).toEqual({ success: true, data: { items: [item], count: 1 } })
  })

  it('无 userId 也能查（管理端跨用户）；空串/缺省不过滤，limit 默认 50', async () => {
    const { res } = await run('GET', '/answer-exposure-logs', httpReq({ userId: '   ', pathId: '  ' }))

    expect(res.statusCode).toBe(200)
    expect(listAnswerExposureLogsForAdmin).toHaveBeenCalledWith({ userId: null, pathId: null, sessionId: null, limit: 50 })
    expect(res.body.data).toEqual({ items: [], count: 0 })
  })

  it('参数 trim；limit 越界/非数字夹取', async () => {
    await run('GET', '/answer-exposure-logs', httpReq({ userId: ' u-1 ', pathId: ' p-1 ', sessionId: ' sess-1 ', limit: '999' }))
    expect(listAnswerExposureLogsForAdmin).toHaveBeenLastCalledWith({ userId: 'u-1', pathId: 'p-1', sessionId: 'sess-1', limit: 200 })

    await run('GET', '/answer-exposure-logs', httpReq({ limit: '0' }))
    expect(listAnswerExposureLogsForAdmin).toHaveBeenLastCalledWith({ userId: null, pathId: null, sessionId: null, limit: 1 })

    await run('GET', '/answer-exposure-logs', httpReq({ limit: 'oops' }))
    expect(listAnswerExposureLogsForAdmin).toHaveBeenLastCalledWith({ userId: null, pathId: null, sessionId: null, limit: 50 })

    await run('GET', '/answer-exposure-logs', httpReq({ limit: '' }))
    expect(listAnswerExposureLogsForAdmin).toHaveBeenLastCalledWith({ userId: null, pathId: null, sessionId: null, limit: 50 })

    // 重复 query 参数按首个值 trim，不因数组退化成「全量」
    await run('GET', '/answer-exposure-logs', httpReq({ userId: [' u-1 ', 'u-2'], pathId: ['p-1'] }))
    expect(listAnswerExposureLogsForAdmin).toHaveBeenLastCalledWith({ userId: 'u-1', pathId: 'p-1', sessionId: null, limit: 50 })
  })

  it('service 抛错 → 统一 AppError 500 信封，不泄漏内部错误文案', async () => {
    listAnswerExposureLogsForAdmin.mockRejectedValue(new Error('DB_DOWN: postgres detail'))
    const { res } = await run('GET', '/answer-exposure-logs', httpReq())

    expect(res.statusCode).toBe(500)
    expect(res.body).toMatchObject({ success: false, error: { message: '读取答案暴露日志失败', status: 500 } })
    expect(JSON.stringify(res.body)).not.toContain('DB_DOWN')
  })
})
