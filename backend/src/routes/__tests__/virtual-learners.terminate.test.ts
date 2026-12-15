/**
 * POST /sessions/terminate（A1 批量终止：非终态会话统一标记 abandoned，dryRun 默认 true）
 */
const mockVirtualSessionsFindMany = jest.fn()
const mockVirtualSessionsUpdate = jest.fn()
const mockAuditCreate = jest.fn()
const mockLeaseDeleteMany = jest.fn()

jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    virtual_sessions: { findMany: mockVirtualSessionsFindMany, update: mockVirtualSessionsUpdate },
    admin_audit_logs: { create: mockAuditCreate },
    virtual_experiment_leases: { deleteMany: mockLeaseDeleteMany },
    // 日志子表（appendSessionLogs）：侧表已有行 → 跳过播种；裁剪扫描返回空
    virtual_session_logs: {
      findMany: jest.fn(async (args: { select?: { bytes?: boolean } }) =>
        args.select && 'bytes' in args.select ? [] : [{ id: 1 }]),
      createMany: jest.fn(async () => ({})),
      deleteMany: jest.fn(async () => ({}))
    }
  }
}))
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}))
jest.mock('../../modules/virtual-lab/coordinators/simulation.coordinator', () => ({ __esModule: true, default: {} }))
jest.mock('../../gateway', () => ({ getGateway: jest.fn(() => ({})) }))
jest.mock('../../skills/simulation-persona-designer', () => ({ virtualLearnerPersonaDesignerDefinition: {} }))
jest.mock('../../skills/simulation-scenario-designer', () => ({ virtualLearnerScenarioDesignerDefinition: {} }))
jest.mock('../../skills', () => ({ executeSkill: jest.fn() }))
jest.mock('../../services/learning/learning.service', () => ({ __esModule: true, default: {} }))
jest.mock('../../services/ai-teaching/TeachingSessionRepository', () => ({ teachingSessionRepository: {} }))
jest.mock('../../utils/projection-token', () => ({ signProjectionToken: jest.fn() }))
jest.mock('../../modules/virtual-lab/blackbox-runner', () => ({ __esModule: true, default: {} }))
jest.mock('../../modules/virtual-lab/session-mode', () => ({ assertAssistedSessionMode: jest.fn() }))
jest.mock('../../modules/virtual-lab/session-reclaim.service', () => ({
  virtualSessionReclaimService: { getThresholdMs: jest.fn(() => 24 * 3600 * 1000) }
}))

import router from '../../modules/virtual-lab/routes/virtual-learners'
import { toErrorPayload } from '../../core/app-error'

interface RouterLayer {
  route?: {
    path?: string
    methods?: Record<string, boolean>
    stack: Array<{ handle: (...args: unknown[]) => unknown }>
  }
}

interface MockResponse {
  status: jest.Mock
  json: jest.Mock
  next: (err?: unknown) => void
}

function getPostHandler(path: string) {
  const layer = (router as unknown as { stack: RouterLayer[] }).stack.find((item) => item.route?.path === path && item.route?.methods?.post)
  if (!layer?.route) throw new Error(`Route not found: ${path}`)
  const handle = layer.route.stack[layer.route.stack.length - 1].handle
  return (req: unknown, res: { next: (err?: unknown) => void }) => handle(req, res, res.next)
}

function createResponse(): MockResponse {
  const res: MockResponse = { status: jest.fn(), json: jest.fn(), next: () => undefined }
  res.status.mockReturnValue(res)
  res.json.mockReturnValue(res)
  res.next = (err?: unknown) => {
    if (err !== undefined) {
      const payload = toErrorPayload(err, false)
      res.status(payload.status).json(payload.body)
    }
  }
  return res
}

function sessionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 's-1',
    virtualProfileId: 'p-1',
    status: 'running',
    currentStage: 'goal',
    stageResults: '{}',
    logs: '[]',
    updatedAt: new Date('2026-08-10T10:00:00.000Z'),
    virtual_learner_profiles: { userId: 'u-1' },
    ...overrides
  }
}

describe('POST /sessions/terminate（批量终止）', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockLeaseDeleteMany.mockResolvedValue(undefined)
  })

  it('默认 dryRun=true：只报告将终止的会话，不落地状态、不写审计', async () => {
    mockVirtualSessionsFindMany.mockResolvedValue([sessionRow()])
    const handler = getPostHandler('/sessions/terminate')
    const req = { body: { sessionIds: ['s-1'] }, user: { userId: 'op-1' } }
    const res = createResponse()

    await handler(req, res)

    expect(mockVirtualSessionsFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ OR: expect.arrayContaining([{ id: { in: ['s-1'] } }]) })
    }))
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      data: expect.objectContaining({ dryRun: true, requested: 1, terminated: 1, skippedTerminal: 0 })
    }))
    expect(mockVirtualSessionsUpdate).not.toHaveBeenCalled()
    expect(mockAuditCreate).not.toHaveBeenCalled()
    expect(mockLeaseDeleteMany).not.toHaveBeenCalled()
  })

  it('dryRun=false：非终态会话标记 abandoned + 撤销活跃租约 + 写审计', async () => {
    mockVirtualSessionsFindMany.mockResolvedValue([sessionRow()])
    const handler = getPostHandler('/sessions/terminate')
    const req = { body: { sessionIds: ['s-1'], dryRun: false }, user: { userId: 'op-1', name: '管理员甲' } }
    const res = createResponse()

    await handler(req, res)

    // 先撤销活跃租约：防 runner 持租约继续执行把 abandoned 会话复活成 running
    expect(mockLeaseDeleteMany).toHaveBeenCalledWith({ where: { sessionId: 's-1' } })
    expect(mockVirtualSessionsUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 's-1' },
      data: expect.objectContaining({ status: 'abandoned', completedAt: expect.anything() })
    }))
    expect(mockVirtualSessionsUpdate.mock.calls[0][0].data.completedAt).toBeInstanceOf(Date)
    expect(mockAuditCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: 'virtual-session-batch-terminate',
        targetId: 's-1',
        adminName: '管理员甲',
        afterJson: expect.stringContaining('operator_batch_terminate')
      })
    }))
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ dryRun: false, terminated: 1 })
    }))
  })

  it('profileIds 单独提供：按虚拟人过滤全部非终态会话', async () => {
    mockVirtualSessionsFindMany.mockResolvedValue([sessionRow({ id: 's-2', virtualProfileId: 'p-2' })])
    const handler = getPostHandler('/sessions/terminate')
    const req = { body: { profileIds: ['p-2'], dryRun: true }, user: { userId: 'op-1' } }
    const res = createResponse()

    await handler(req, res)

    expect(mockVirtualSessionsFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ OR: expect.arrayContaining([{ virtualProfileId: { in: ['p-2'] } }]) })
    }))
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }))
  })

  it('终态会话（completed/failed/abandoned）跳过，不算入 terminated', async () => {
    mockVirtualSessionsFindMany.mockResolvedValue([
      sessionRow(),
      sessionRow({ id: 's-terminal', status: 'failed' }),
      sessionRow({ id: 's-done', status: 'completed' })
    ])
    const handler = getPostHandler('/sessions/terminate')
    const req = { body: { sessionIds: ['s-1', 's-terminal', 's-done'], dryRun: false }, user: { userId: 'op-1' } }
    const res = createResponse()

    await handler(req, res)

    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ terminated: 1, skippedTerminal: 2 })
    }))
    expect(mockVirtualSessionsUpdate).toHaveBeenCalledTimes(1)
  })

  it('sessionIds 与 profileIds 都为空 → 400', async () => {
    const handler = getPostHandler('/sessions/terminate')
    const req = { body: {} }
    const res = createResponse()

    await handler(req, res)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: false }))
  })

  it('失败时返回 500 与错误信息', async () => {
    mockVirtualSessionsFindMany.mockRejectedValue(new Error('terminate failed'))
    const handler = getPostHandler('/sessions/terminate')
    const req = { body: { sessionIds: ['s-1'] } }
    const res = createResponse()

    await handler(req, res)

    expect(res.status).toHaveBeenCalledWith(500)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: false }))
  })
})
