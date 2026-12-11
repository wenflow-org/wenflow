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

jest.mock('../../virtual-lab/blackbox-runner', () => ({
  __esModule: true,
  default: {
    runLeasedExclusive: mockRunLeasedExclusive,
    referee: mockReferee,
    actorAudit: mockActorAudit,
    getStoredReports: mockGetStoredReports
  }
}))

jest.mock('../../services/virtual-lab/virtual-session.repo', () => ({
  __esModule: true,
  findRecentAuditableSessions: (...args: unknown[]) => mockFindMany(...args)
}))

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}))

import router from '../admin/session-audits'

function getPostHandler(path: string) {
  const layer = (router as any).stack.find((item: any) => item.route?.path === path && item.route?.methods?.post)
  if (!layer) throw new Error(`Route not found: ${path}`)
  return layer.route.stack[layer.route.stack.length - 1].handle
}

function getGetHandler(path: string) {
  const layer = (router as any).stack.find((item: any) => item.route?.path === path && item.route?.methods?.get)
  if (!layer) throw new Error(`Route not found: GET ${path}`)
  return layer.route.stack[layer.route.stack.length - 1].handle
}

function createResponse() {
  const res: any = { status: jest.fn(), json: jest.fn() }
  res.status.mockReturnValue(res)
  res.json.mockReturnValue(res)
  return res
}

describe('session-audits 独立评审面', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('双评估在共享租约内串行执行，返回 platform + actor 两份报告', async () => {
    mockRunLeasedExclusive.mockImplementation(async (_sessionId: string, work: () => Promise<any>) => work())
    mockReferee.mockResolvedValue({ id: 'report-1', reused: false })
    mockActorAudit.mockResolvedValue({ id: 'audit-1', reused: false })

    const handler = getPostHandler('/sessions/:sessionId/evaluations')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, user: { userId: 'admin-1' } }, res)

    expect(mockRunLeasedExclusive).toHaveBeenCalledWith('session-1', expect.any(Function))
    expect(mockReferee).toHaveBeenCalledWith('session-1', 'admin-1')
    expect(mockActorAudit).toHaveBeenCalledWith('session-1', 'admin-1')
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { platform: { id: 'report-1', reused: false }, actor: { id: 'audit-1', reused: false } }
    })
  })

  it('租约错误走共享类型化响应（状态码/code/retryable）', async () => {
    mockRunLeasedExclusive.mockRejectedValue(Object.assign(
      new Error('租约数据库暂时繁忙，请稍后重试'),
      { code: 'DB_BUSY', statusCode: 503, retryable: true }
    ))

    const handler = getPostHandler('/sessions/:sessionId/evaluations')
    const res = createResponse()

    await handler({ params: { sessionId: 'session-1' }, user: { userId: 'admin-1' } }, res)

    expect(res.status).toHaveBeenCalledWith(503)
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: '租约数据库暂时繁忙，请稍后重试',
      code: 'DB_BUSY',
      retryable: true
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
