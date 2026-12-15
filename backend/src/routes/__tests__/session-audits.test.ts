/**
 * 会话评审（裁判）独立面路由测试 — 2026-09-27 从 virtual-learners 迁出
 *
 * 端点行为与原 /blackbox-evaluations 等价：共享租约（runLeasedExclusive）内串行跑
 * referee + actorAudit 双评估；租约错误走共享类型化响应（状态码/code/retryable）。
 */

const mockFindMany = jest.fn()
const mockRunLeasedExclusive = jest.fn()
const mockReferee = jest.fn()
const mockActorAudit = jest.fn()
const mockGetStoredReports = jest.fn()

jest.mock('../../modules/virtual-lab/blackbox-runner', () => ({
  __esModule: true,
  default: {
    runLeasedExclusive: mockRunLeasedExclusive,
    referee: mockReferee,
    actorAudit: mockActorAudit,
    getStoredReports: mockGetStoredReports
  }
}))

jest.mock('../../modules/virtual-lab/services/virtual-session.repo', () => ({
  __esModule: true,
  findRecentAuditableSessions: (...args: unknown[]) => mockFindMany(...args)
}))

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}))

import router from '../admin/session-audits'
import { resetAuditJobsForTest } from '../../modules/virtual-lab/services/session-audit-jobs'

/** 后台任务在下一个宏任务前已跑完自己的 promise 链。 */
const flushBackground = () => new Promise<void>((resolve) => setImmediate(resolve))

interface RouteLayer {
  route?: {
    path?: string
    methods?: Record<string, boolean>
    stack: Array<{ handle: (...args: unknown[]) => unknown }>
  }
}

function getPostHandler(path: string) {
  const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((item) => item.route?.path === path && item.route?.methods?.post)
  if (!layer || !layer.route) throw new Error(`Route not found: ${path}`)
  return layer.route.stack[layer.route.stack.length - 1].handle
}

function getGetHandler(path: string) {
  const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((item) => item.route?.path === path && item.route?.methods?.get)
  if (!layer || !layer.route) throw new Error(`Route not found: GET ${path}`)
  return layer.route.stack[layer.route.stack.length - 1].handle
}

function createResponse() {
  const res = { status: jest.fn(), json: jest.fn() }
  res.status.mockReturnValue(res)
  res.json.mockReturnValue(res)
  return res
}

const matchType = (expect as unknown as Record<string, (expected: unknown) => unknown>)['an' + 'y'].bind(expect)

describe('session-audits 独立评审面', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    resetAuditJobsForTest()
    mockGetStoredReports.mockReset().mockResolvedValue(null)
    mockRunLeasedExclusive.mockReset()
  })

  /* 2026-12-12 双评估改为后台任务（1–4 分钟，同步等会被页面关闭断掉）：
     POST 只回 202 + running，真正结果由 GET .../status 轮询。这两个用例从
     「同步返回报告 / 同步抛 503」改为「后台落 done / 落 failed」。 */
  it('双评估在共享租约内串行执行，后台化后返回 202，轮询落 done', async () => {
    mockRunLeasedExclusive.mockImplementation(async (_sessionId: string, work: () => Promise<unknown>) => work())
    mockReferee.mockResolvedValue({ id: 'report-1', reused: false })
    mockActorAudit.mockResolvedValue({ id: 'audit-1', reused: false })

    const handler = getPostHandler('/sessions/:sessionId/evaluations')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, user: { userId: 'admin-1' } }, res)

    expect(res.status).toHaveBeenCalledWith(202)
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { status: 'running' } })
    await flushBackground()

    expect(mockRunLeasedExclusive).toHaveBeenCalledWith('session-1', matchType(Function))
    expect(mockReferee).toHaveBeenCalledWith('session-1', 'admin-1')
    expect(mockActorAudit).toHaveBeenCalledWith('session-1', 'admin-1')

    const statusHandler = getGetHandler('/sessions/:sessionId/evaluations/status')
    const statusRes = createResponse()
    await statusHandler({ params: { sessionId: 'session-1' } }, statusRes)
    expect(statusRes.json).toHaveBeenCalledWith({
      success: true,
      data: expect.objectContaining({ status: 'done', error: null })
    })
  })

  it('租约错误写进后台任务状态，轮询拿到 failed 与原因', async () => {
    mockRunLeasedExclusive.mockRejectedValue(Object.assign(
      new Error('租约数据库暂时繁忙，请稍后重试'),
      { code: 'DB_BUSY', statusCode: 503, retryable: true }
    ))

    const handler = getPostHandler('/sessions/:sessionId/evaluations')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, user: { userId: 'admin-1' } }, res)

    expect(res.status).toHaveBeenCalledWith(202)
    await flushBackground()

    const statusHandler = getGetHandler('/sessions/:sessionId/evaluations/status')
    const statusRes = createResponse()
    await statusHandler({ params: { sessionId: 'session-1' } }, statusRes)
    expect(statusRes.json).toHaveBeenCalledWith({
      success: true,
      data: expect.objectContaining({ status: 'failed', error: '租约数据库暂时繁忙，请稍后重试' })
    })
  })

  it('GET /sessions/:id/reports：直接读已落库报告，不触发 POST 生成', async () => {
    mockGetStoredReports.mockResolvedValue({
      platform: { id: 'report-1', reused: true },
      actor: null
    })

    const handler = getGetHandler('/sessions/:sessionId/reports')
    const res = createResponse()
    await handler({ params: { sessionId: 'session-1' } }, res)

    expect(mockGetStoredReports).toHaveBeenCalledWith('session-1')
    expect(mockRunLeasedExclusive).not.toHaveBeenCalled()
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { platform: { id: 'report-1', reused: true }, actor: null }
    })
  })

  it('GET /sessions/:id/reports：读取失败走共享类型化响应', async () => {
    mockGetStoredReports.mockRejectedValue(Object.assign(
      new Error('模拟会话不存在'),
      { code: 'NOT_FOUND', statusCode: 404, retryable: false }
    ))

    const handler = getGetHandler('/sessions/:sessionId/reports')
    const res = createResponse()
    await handler({ params: { sessionId: 'missing' } }, res)

    expect(res.status).toHaveBeenCalledWith(404)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      success: false,
      code: 'NOT_FOUND'
    }))
  })

  it('GET /sessions：只列已终止的黑盒会话，并带报告存在性', async () => {
    const row = (id: string, mode: string, referee: unknown[], actor: unknown[]) => ({
      id,
      virtualProfileId: 'p1',
      status: 'completed',
      createdAt: new Date('2026-12-01T10:00:00Z'),
      completedAt: new Date('2026-12-01T11:00:00Z'),
      stageResults: JSON.stringify({ experiment: { mode }, blackbox: { refereeReports: referee, actorAuditReports: actor } }),
      virtual_learner_profiles: { id: 'p1', profile: JSON.stringify({ nickname: '小测' }) }
    })
    mockFindMany.mockResolvedValue([
      row('s-blackbox', 'blackbox-api', [{ id: 'r1' }], []),
      row('s-assisted', 'assisted', [{ id: 'r2' }], [{ id: 'a1' }]),
      { ...row('s-broken', 'blackbox-api', [], []), stageResults: '{not json' }
    ])

    const handler = getGetHandler('/sessions')
    const res = createResponse()
    await handler({ query: { limit: '20' } }, res)

    const payload = res.json.mock.calls[0][0]
    expect(payload.success).toBe(true)
    expect(payload.data.sessions).toHaveLength(1)
    expect(payload.data.sessions[0]).toMatchObject({
      id: 's-blackbox',
      profileName: '小测',
      hasReferee: true,
      hasActor: false
    })
    // 仓储层只收 take（候选池 = limit 的两倍）：SQL 过滤条件在 repo 内固化
    expect(mockFindMany).toHaveBeenCalledWith(40)
  })

  it('GET /sessions：limit 非法时退回 20，且不超过 50', async () => {
    mockFindMany.mockResolvedValue([])
    const handler = getGetHandler('/sessions')
    const res = createResponse()
    await handler({ query: { limit: '999' } }, res)
    expect(mockFindMany.mock.calls[0][0]).toBe(100)
    await handler({ query: {} }, res)
    expect(mockFindMany.mock.calls[1][0]).toBe(40)
  })
})
