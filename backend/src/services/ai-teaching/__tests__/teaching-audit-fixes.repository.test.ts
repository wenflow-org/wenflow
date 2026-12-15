/**
 * P1-5：abandonSessionFinalization 的迟到覆盖 + endReason 落错层回归。
 * 旧实现：无状态/租约守卫（迟到 end_only/beacon 把已完成会话覆写成 abandoned），
 * 且 endReason 只写 teachingState 顶层，而所有读侧读 sessionArtifacts.endReason。
 */
const mockFindUnique = jest.fn()
const mockUpdateMany = jest.fn()
const FROZEN_NOW = new Date('2026-12-15T12:00:00.000Z')

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    teaching_sessions: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      updateMany: (...args: unknown[]) => mockUpdateMany(...args),
    },
  },
}))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))
jest.mock('../teaching-session-message-store', () => ({
  appendTeachingMessages: jest.fn(),
  commitTeachingMessages: jest.fn(),
  hydrateTeachingSessionMessages: async (records: unknown) => records,
  TeachingMessageBaseStaleError: class TeachingMessageBaseStaleError extends Error {},
}))
jest.mock('../../../modules/virtual-lab/services/simulation-clock-context', () => ({
  simulatedNowOr: () => FROZEN_NOW,
}))

import { teachingSessionRepository } from '../TeachingSessionRepository'

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sess-1',
    userId: 'user-1',
    taskId: 'task-1',
    learningPathId: null,
    milestoneId: null,
    subject: '生物',
    topic: '细胞呼吸',
    taskType: 'practice',
    mode: 'tutor',
    status: 'active',
    messages: '[]',
    knowledgeState: '[]',
    teachingState: '{}',
    wrapup: null,
    advisory: null,
    startTime: new Date('2026-12-15T11:00:00.000Z'),
    endTime: null,
    duration: null,
    revision: 3,
    openKey: null,
    operationId: null,
    operationKind: null,
    operationLeaseExpiresAt: null,
    createdAt: new Date('2026-12-15T11:00:00.000Z'),
    updatedAt: new Date('2026-12-15T11:00:00.000Z'),
    ...overrides,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('P1-5 abandonSessionFinalization 守卫与 endReason 落层', () => {
  it('迟到 abandon 不得覆盖已 completed 的会话：不写库、不涨 revision、返回原终态', async () => {
    const completed = row({
      status: 'completed',
      revision: 7,
      endTime: new Date('2026-12-15T11:30:00.000Z'),
      teachingState: JSON.stringify({ sessionArtifacts: { endReason: 'manual-end' } }),
    })
    mockFindUnique.mockResolvedValue(completed)
    const result = await teachingSessionRepository.abandonSessionFinalization('sess-1', 'learner-abandoned')
    expect(mockUpdateMany).not.toHaveBeenCalled()
    expect(result.status).toBe('completed')
    expect(result.revision).toBe(7)
    // endReason 没被迟到消息改写
    expect((result.teachingState as { sessionArtifacts?: { endReason?: string } }).sessionArtifacts?.endReason).toBe('manual-end')
  })

  it('已是 abandoned 的会话幂等返回，不重复递增 revision', async () => {
    const abandoned = row({ status: 'abandoned', revision: 8, endTime: new Date('2026-12-15T11:40:00.000Z') })
    mockFindUnique.mockResolvedValue(abandoned)
    const result = await teachingSessionRepository.abandonSessionFinalization('sess-1', 'learner-abandoned')
    expect(mockUpdateMany).not.toHaveBeenCalled()
    expect(result.status).toBe('abandoned')
    expect(result.revision).toBe(8)
  })

  it('另一条正常收束/回合仍持有有效操作租约时不得抢写（无租约的陈旧 finalizing 可收）', async () => {
    const leased = row({
      status: 'active',
      revision: 5,
      operationId: 'op-normal-end',
      operationLeaseExpiresAt: new Date('2026-12-15T12:05:00.000Z'),
    })
    mockFindUnique.mockResolvedValue(leased)
    const result = await teachingSessionRepository.abandonSessionFinalization('sess-1', 'learner-abandoned')
    expect(mockUpdateMany).not.toHaveBeenCalled()
    expect(result.status).toBe('active')
    expect(result.revision).toBe(5)
    expect(result.operationId).toBe('op-normal-end')
  })

  it('正常活跃会话（无有效租约）→ 落 abandoned、CAS 以 status/revision/operationId 为条件，并把 endReason 同时写入顶层与 sessionArtifacts', async () => {
    const active = row({
      status: 'active',
      revision: 3,
      teachingState: JSON.stringify({
        checkpointHistory: [{ passed: true }],
        sessionArtifacts: { memoryWarmup: { items: [] }, existing: 'keep-me' },
      }),
      operationId: 'op-stale',
      operationLeaseExpiresAt: new Date('2026-12-15T11:59:00.000Z'),
    })
    mockFindUnique
      .mockResolvedValueOnce(active) // 初读
      .mockResolvedValueOnce(row({
        status: 'abandoned',
        revision: 4,
        endTime: FROZEN_NOW,
        teachingState: JSON.stringify({
          checkpointHistory: [{ passed: true }],
          endReason: 'learner-abandoned',
          sessionArtifacts: { memoryWarmup: { items: [] }, existing: 'keep-me', endReason: 'learner-abandoned' },
        }),
      })) // 更新后回读
    mockUpdateMany.mockResolvedValue({ count: 1 })

    const result = await teachingSessionRepository.abandonSessionFinalization('sess-1', 'learner-abandoned')

    expect(mockUpdateMany).toHaveBeenCalledTimes(1)
    const args = mockUpdateMany.mock.calls[0][0] as { where: Record<string, unknown>; data: Record<string, unknown> }
    expect(args.where).toEqual({ id: 'sess-1', status: 'active', revision: 3, operationId: 'op-stale' })
    expect(args.data).toMatchObject({
      status: 'abandoned',
      endTime: FROZEN_NOW,
      operationId: null,
      operationKind: null,
      operationLeaseExpiresAt: null,
      revision: { increment: 1 },
    })
    const written = JSON.parse(String(args.data.teachingState)) as Record<string, unknown>
    expect(written.endReason).toBe('learner-abandoned')
    expect(written.sessionArtifacts).toEqual({
      memoryWarmup: { items: [] },
      existing: 'keep-me',
      endReason: 'learner-abandoned',
    })
    // 顶层既有 checkpointHistory 等状态不能被整包覆盖丢
    expect(written.checkpointHistory).toEqual([{ passed: true }])
    expect(result.status).toBe('abandoned')
    expect(result.revision).toBe(4)
  })

  it('CAS 竞态：初读 active 但 updateMany=0，回读已是 completed → 不抛错、返回 completed 而非覆盖', async () => {
    const active = row({ status: 'active', revision: 3 })
    const completedAfterRace = row({
      status: 'completed',
      revision: 4,
      endTime: new Date('2026-12-15T11:59:59.000Z'),
      teachingState: JSON.stringify({ sessionArtifacts: { endReason: 'task-completed' } }),
    })
    mockFindUnique.mockResolvedValueOnce(active).mockResolvedValueOnce(completedAfterRace)
    mockUpdateMany.mockResolvedValue({ count: 0 })
    const result = await teachingSessionRepository.abandonSessionFinalization('sess-1', 'learner-abandoned')
    expect(result.status).toBe('completed')
    expect(result.revision).toBe(4)
    expect((result.teachingState as { sessionArtifacts?: { endReason?: string } }).sessionArtifacts?.endReason).toBe('task-completed')
  })

  it('CAS 竞态：回读出现新的有效租约 → 放弃抢写返回最新状态；仍无人持有且 updateMany=0 才抛错', async () => {
    const active = row({ status: 'active', revision: 3 })
    mockFindUnique
      .mockResolvedValueOnce(active)
      .mockResolvedValueOnce(row({
        status: 'active',
        revision: 4,
        operationId: 'op-new',
        operationLeaseExpiresAt: new Date('2026-12-15T12:10:00.000Z'),
      }))
    mockUpdateMany.mockResolvedValue({ count: 0 })
    const raced = await teachingSessionRepository.abandonSessionFinalization('sess-1', 'learner-abandoned')
    expect(raced.status).toBe('active')
    expect(raced.operationId).toBe('op-new')

    mockFindUnique.mockReset()
    mockFindUnique.mockResolvedValueOnce(active).mockResolvedValueOnce(row({ status: 'active', revision: 4 }))
    mockUpdateMany.mockResolvedValue({ count: 0 })
    await expect(teachingSessionRepository.abandonSessionFinalization('sess-1', 'learner-abandoned'))
      .rejects.toThrow('异常闭课落库失败：更新 0 行 sess-1')
  })
})
