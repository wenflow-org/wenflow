const mockRepository = {
  assertOwnership: jest.fn(),
  claimFinalization: jest.fn(),
  completeFinalizationStep: jest.fn(),
  failFinalization: jest.fn(),
  renewFinalizationLease: jest.fn(),
  recoverExpiredFinalizations: jest.fn(),
  markReviewCompleted: jest.fn(),
  abandonSessionFinalization: jest.fn(),
  countCompletedLessonSessions: jest.fn(),
}
const mockEndSession = jest.fn()
const mockCompleteTask = jest.fn()
// F2 入队侧收紧（2026-10-06）：温故回写的入队必须可观测——不 mock 就只能看真实入队副作用
const mockApplyWarmupExtractionForSession = jest.fn()
const mockEnqueueReviewCompletedEvent = jest.fn()
const mockRecordDistressAbandonEvidence = jest.fn()
const mockPrisma = {
  teaching_sessions: { count: jest.fn() },
  subtasks: { updateMany: jest.fn() },
  learner_evidence: { findFirst: jest.fn() },
}

jest.mock('../TeachingSessionRepository', () => ({
  FinalizationOperationError: class FinalizationOperationError extends Error {},
  TeachingSessionConflictError: class TeachingSessionConflictError extends Error {},
  teachingSessionRepository: mockRepository
}))
jest.mock('../AITeachingCoordinator', () => ({
  __esModule: true,
  default: { endSession: mockEndSession }
}))
jest.mock('../../learning/learning.service', () => ({
  __esModule: true,
  default: { completeTask: mockCompleteTask }
}))
jest.mock('../../learner/distress-signal', () => ({
  recordDistressAbandonEvidence: (...args: unknown[]) => mockRecordDistressAbandonEvidence(...args),
}))
jest.mock('../warmup-writeback', () => ({
  applyWarmupExtractionForSession: mockApplyWarmupExtractionForSession,
  enqueueReviewCompletedEvent: mockEnqueueReviewCompletedEvent,
}))
jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }))

import { SessionFinalizationService } from '../SessionFinalizationService'

function completedSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'session-1',
    userId: 'user-1',
    taskId: 'task-1',
    mode: 'tutor',
    status: 'completed',
    wrapup: { status: 'complete' },
    advisory: {},
    teachingState: {
      classroomContext: { stage: 'wrapup' },
      finalization: {
        sessionClosure: 'completed',
        taskCompletion: 'not_started',
        reviewCompletion: 'not_started',
        lastAction: 'end_only',
        lastOperationId: 'end-1',
        lastRequestedAt: '2026-07-19T00:00:00.000Z'
      }
    },
    revision: 4,
    updatedAt: new Date('2026-07-19T00:00:00.000Z'),
    endTime: new Date('2026-07-19T00:00:00.000Z'),
    ...overrides
  }
}

describe('SessionFinalizationService', () => {
  const service = new SessionFinalizationService()

  beforeEach(() => {
    jest.clearAllMocks()
    mockRepository.assertOwnership.mockResolvedValue(completedSession())
    mockRepository.failFinalization.mockResolvedValue(undefined)
    mockRepository.renewFinalizationLease.mockResolvedValue(new Date(Date.now() + 60_000))
    mockRepository.recoverExpiredFinalizations.mockResolvedValue(1)
    mockRepository.markReviewCompleted.mockResolvedValue(undefined)
    mockApplyWarmupExtractionForSession.mockResolvedValue(undefined)
    mockEnqueueReviewCompletedEvent.mockResolvedValue(undefined)
    mockRecordDistressAbandonEvidence.mockResolvedValue(undefined)
    mockPrisma.teaching_sessions.count.mockResolvedValue(0)
    mockPrisma.subtasks.updateMany.mockResolvedValue({ count: 0 })
    mockPrisma.learner_evidence.findFirst.mockResolvedValue(null)
  })

  it('任务完成失败时只标记 taskCompletion 失败，不调用 Wrapup', async () => {
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'task-op',
      leaseOwner: 'lease-1',
      session: completedSession()
    })
    mockCompleteTask.mockRejectedValue(Object.assign(new Error('任务完成失败'), {
      code: 'PATH_TASK_STATE_CHANGED',
      status: 409
    }))

    await expect(service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op',
      revision: 4
    })).rejects.toThrow('任务完成失败')

    expect(mockEndSession).not.toHaveBeenCalled()
    expect(mockRepository.failFinalization).toHaveBeenCalledWith(
      'session-1',
      'task-op',
      'lease-1',
      'complete_task',
      'PATH_TASK_STATE_CHANGED',
      true
    )
  })

  it('延伸课拒绝 complete_task / complete_review，只允许 end_only（#124）', async () => {
    const extensionSession = completedSession({ mode: 'extension' })
    mockRepository.assertOwnership.mockResolvedValue(extensionSession)

    await expect(service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op',
      revision: 4
    })).rejects.toMatchObject({ code: 'FINALIZATION_ACTION_MODE_MISMATCH', status: 409 })

    await expect(service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_review',
      operationId: 'review-op',
      revision: 4
    })).rejects.toMatchObject({ code: 'FINALIZATION_ACTION_MODE_MISMATCH', status: 409 })

    expect(mockEndSession).not.toHaveBeenCalled()
    expect(mockCompleteTask).not.toHaveBeenCalled()
    expect(mockRepository.claimFinalization).not.toHaveBeenCalled()
  })

  it('complete_task 在会话未结束时自动先 end 生成 wrapup 再完成任务', async () => {
    const activeSession = { ...completedSession(), status: 'paused', wrapup: null }
    mockRepository.assertOwnership.mockResolvedValue(activeSession)
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'auto-end-op', revision: 5 })
    mockRepository.assertOwnership
      .mockResolvedValueOnce(activeSession)
      .mockResolvedValueOnce({ ...activeSession, status: 'completed', wrapup: { status: 'complete' }, revision: 5 })
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'task-op',
      leaseOwner: 'lease-1',
      session: { ...activeSession, status: 'completed', wrapup: { status: 'complete' }, revision: 5 }
    })
    mockCompleteTask.mockResolvedValue({ alreadyCompleted: false })
    mockRepository.completeFinalizationStep.mockResolvedValue({
      ...activeSession,
      status: 'completed',
      wrapup: { status: 'complete' },
      revision: 5,
      teachingState: { finalization: { taskCompletion: 'completed' } }
    })

    const result = await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op',
      revision: 4
    })

    // P0 回归：自动 end_only 必须用派生键，不能与 complete_task 共用客户端 Idempotency-Key，
    // 否则 session_finalization_operations 的 (sessionId,key) 唯一键冲突 →
    // FINALIZATION_IDEMPOTENCY_KEY_REUSED，课堂关了但任务不结算。
    // 且不再把 complete_task 的请求身份塞进 end_only 记录（少传 hash/json，由 endSession 自建）。
    expect(mockEndSession).toHaveBeenCalledWith(
      'session-1',
      'task-completed',
      4,
      'task-op#closure'
    )
    const endCallArgs = mockEndSession.mock.calls[0]
    expect(endCallArgs[3]).not.toBe('task-op')
    expect(endCallArgs[4]).toBeUndefined()
    expect(endCallArgs[5]).toBeUndefined()
    expect(mockCompleteTask).toHaveBeenCalled()
    expect(result.status).toBe('completed')
    expect((result as unknown as { taskCompletion?: unknown }).taskCompletion).toEqual({ status: 'completed', alreadyCompleted: false })
  })

  it('任务写入后仍是 todo → 终态不一致（#52 ③）：落 finalization_failed 且不提交完成步骤', async () => {
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'task-op-3',
      leaseOwner: 'lease-3',
      session: completedSession({ revision: 5 })
    })
    // 数据侧异常：completeTask 报告结束，但任务行仍是 todo
    mockCompleteTask.mockResolvedValue({ alreadyCompleted: false, task: { id: 'task-1', status: 'todo' } })

    await expect(service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op-3',
      revision: 5
    })).rejects.toMatchObject({ code: 'FINALIZATION_TERMINAL_INCONSISTENCY' })

    expect(mockRepository.completeFinalizationStep).not.toHaveBeenCalled()
    expect(mockRepository.failFinalization).toHaveBeenCalledWith(
      'session-1',
      'task-op-3',
      'lease-3',
      'complete_task',
      'FINALIZATION_TERMINAL_INCONSISTENCY',
      false
    )
  })

  it('任务完成重试成功后只提交任务步骤并保留 Wrapup', async () => {
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'task-op-2',
      leaseOwner: 'lease-2',
      session: completedSession({ revision: 5 })
    })
    mockCompleteTask.mockResolvedValue({ alreadyCompleted: true, task: { id: 'task-1' } })
    mockRepository.completeFinalizationStep.mockResolvedValue(completedSession({
      revision: 6,
      teachingState: {
        classroomContext: { stage: 'wrapup' },
        finalization: {
          sessionClosure: 'completed',
          taskCompletion: 'completed',
          reviewCompletion: 'not_started',
          lastAction: 'complete_task',
          lastOperationId: 'task-op-2',
          lastRequestedAt: '2026-07-19T01:00:00.000Z',
          lastCompletedAt: '2026-07-19T01:01:00.000Z'
        }
      }
    }))

    const result = await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op-2',
      revision: 5
    })

    expect(mockEndSession).not.toHaveBeenCalled()
    expect(mockCompleteTask).toHaveBeenCalledTimes(1)
    expect(mockRepository.renewFinalizationLease).toHaveBeenCalledWith(
      'session-1',
      'task-op-2',
      'lease-2'
    )
    expect(mockRepository.completeFinalizationStep).toHaveBeenCalledWith(
      'session-1',
      'task-op-2',
      'lease-2',
      'complete_task',
      {
        taskCompletion: {
          status: 'completed',
          alreadyCompleted: true
        }
      }
    )
    expect(result).toEqual(expect.objectContaining({
      status: 'completed',
      revision: 6,
      wrapup: { status: 'complete' },
      taskCompletion: { status: 'completed', alreadyCompleted: true }
    }))
  })

  it('已有 Finalization 租约时返回 processing，不重复执行任务', async () => {
    mockRepository.assertOwnership.mockResolvedValue(completedSession({
      status: 'finalizing',
      wrapup: null,
      operationId: 'other-op',
      operationKind: 'finalize:end_only',
      operationLeaseExpiresAt: new Date(Date.now() + 60_000)
    }))
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'processing',
      operationId: 'other-op',
      session: completedSession()
    })

    const result = await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op',
      revision: 4
    })

    expect(result).toEqual({
      operationId: 'other-op',
      status: 'processing',
      pollAfterMs: 1500,
      revision: 4
    })
    expect(mockCompleteTask).not.toHaveBeenCalled()
  })

  it('end_only 将幂等请求身份传给课堂结束链路', async () => {
    mockEndSession.mockResolvedValue({
      status: 'completed',
      operationId: 'end-op',
      revision: 5
    })
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({ status: 'active', wrapup: null, revision: 4 }))
      .mockResolvedValueOnce(completedSession({ revision: 5 }))

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end-op',
      revision: 4,
      endReason: 'manual-end'
    })

    expect(mockEndSession).toHaveBeenCalledWith(
      'session-1',
      'manual-end',
      4,
      'end-op',
      expect.stringMatching(/^[a-f0-9]{64}$/),
      JSON.stringify({
        action: 'end_only',
        actualMinutes: null,
        subjectiveDifficulty: null,
        endReason: 'manual-end'
      })
    )
  })

  it('状态轮询返回幂等操作 ID 而不是内部租约所有者', async () => {
    mockRepository.assertOwnership.mockResolvedValue(completedSession({
      status: 'finalizing',
      operationId: 'internal-lease-owner',
      operationKind: 'finalize:end_only',
      operationLeaseExpiresAt: new Date(Date.now() + 60_000),
      teachingState: {
        finalization: {
          sessionClosure: 'processing',
          taskCompletion: 'not_started',
          reviewCompletion: 'not_started',
          lastAction: 'end_only',
          lastOperationId: 'client-operation-id',
          lastRequestedAt: '2026-07-20T00:00:00.000Z'
        }
      }
    }))

    const result = await service.getStatus('session-1', 'user-1')

    expect(result.operationId).toBe('client-operation-id')
    expect(result.status).toBe('processing')
    expect(mockRepository.recoverExpiredFinalizations).not.toHaveBeenCalled()
  })

  it('状态轮询恢复当前课堂的过期 Finalization 后返回失败', async () => {
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({
        status: 'finalizing',
        operationId: 'expired-lease-owner',
        operationKind: 'finalize:end_only',
        operationLeaseExpiresAt: new Date(Date.now() - 60_000),
        teachingState: {
          finalization: {
            sessionClosure: 'processing',
            taskCompletion: 'not_started',
            reviewCompletion: 'not_started',
            lastAction: 'end_only',
            lastOperationId: 'expired-operation-id',
            lastRequestedAt: '2026-07-20T00:00:00.000Z'
          }
        }
      }))
      .mockResolvedValueOnce(completedSession({
        status: 'finalization_failed',
        operationId: null,
        operationKind: null,
        operationLeaseExpiresAt: null,
        teachingState: {
          finalization: {
            sessionClosure: 'failed',
            taskCompletion: 'not_started',
            reviewCompletion: 'not_started',
            lastAction: 'end_only',
            lastOperationId: 'expired-operation-id',
            lastRequestedAt: '2026-07-20T00:00:00.000Z',
            lastErrorCode: 'FINALIZATION_LEASE_EXPIRED'
          }
        }
      }))

    const result = await service.getStatus('session-1', 'user-1')

    expect(mockRepository.recoverExpiredFinalizations).toHaveBeenCalledWith(
      1,
      'session-1',
      'expired-lease-owner'
    )
    expect(result.operationId).toBe('expired-operation-id')
    expect(result.status).toBe('failed')
  })

  // ── F2 入队侧收紧 + 弃跑温故不写（2026-10-06 修复轮）────────────────────────────
  it('end_only：endSession 抛错时不入队 review:completed（温故回写 0 次）', async () => {
    mockRepository.assertOwnership.mockResolvedValue(
      completedSession({ status: 'active', wrapup: null, revision: 4 })
    )
    mockEndSession.mockRejectedValue(new Error('端到端收束失败'))

    await expect(service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end-op',
      revision: 4,
      endReason: 'manual-end'
    })).rejects.toThrow('端到端收束失败')

    expect(mockApplyWarmupExtractionForSession).not.toHaveBeenCalled()
    expect(mockEnqueueReviewCompletedEvent).not.toHaveBeenCalled()
  })

  it('end_only：endSession 仍在 processing 时不入队（返回 202 语义，不触发回写）', async () => {
    mockRepository.assertOwnership.mockResolvedValue(
      completedSession({ status: 'active', wrapup: null, revision: 4 })
    )
    mockEndSession.mockResolvedValue({ status: 'processing', operationId: 'end-op', revision: 4 })

    const result = await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end-op',
      revision: 4,
      endReason: 'manual-end'
    })

    expect(result.status).toBe('processing')
    expect(mockApplyWarmupExtractionForSession).not.toHaveBeenCalled()
    expect(mockEnqueueReviewCompletedEvent).not.toHaveBeenCalled()
  })

  it('end_only：endSession 返回 completed 但会话未真正闭合（无 wrapup）时不入队', async () => {
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({ status: 'active', wrapup: null, revision: 4 }))
      .mockResolvedValueOnce(completedSession({ status: 'finalizing', wrapup: null, revision: 5 }))
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'end-op', revision: 5 })

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end-op',
      revision: 4,
      endReason: 'manual-end'
    })

    expect(mockApplyWarmupExtractionForSession).not.toHaveBeenCalled()
  })

  it('end_only：正常收束（completed + wrapup，manual-end）→ 温故回写照常执行', async () => {
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({ status: 'active', wrapup: null, revision: 4 }))
      .mockResolvedValueOnce(completedSession({ revision: 5 }))
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'end-op', revision: 5 })

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end-op',
      revision: 4,
      endReason: 'manual-end'
    })

    expect(mockApplyWarmupExtractionForSession).toHaveBeenCalledTimes(1)
  })

  it('end_only：弃跑（learner-abandoned）→ 落 status=abandoned 不走 complete_task 结算（批 20-① F_001）', async () => {
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({ status: 'active', wrapup: null, revision: 4 }))
      .mockResolvedValueOnce(completedSession({ status: 'abandoned', wrapup: null, revision: 5 }))
    mockRepository.abandonSessionFinalization.mockResolvedValue(
      completedSession({ status: 'abandoned', wrapup: null, revision: 5 }))

    const result = await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end-op',
      revision: 4,
      endReason: 'learner-abandoned'
    })

    // 不再走 coordinator 结算链（completeTask/任务完成指标不再被污染）
    expect(mockEndSession).not.toHaveBeenCalled()
    expect(mockRepository.abandonSessionFinalization).toHaveBeenCalledWith('session-1', 'learner-abandoned')
    // 操作响应保持 completed（runner endTeaching 以操作状态为准），session 载荷是真实终态
    expect(result.status).toBe('completed')
    const payload = result as Extract<typeof result, { status: 'completed' }>;
    expect(payload.session.status).toBe('abandoned')
    // 批 21：taskCompletion='skipped'——abandon 课结算确实跳过，不再对 trace 声称 completed
    expect(payload.taskCompletion.status).toBe('skipped')
    expect(mockApplyWarmupExtractionForSession).not.toHaveBeenCalled()
    // P0-2：主动弃课落控制面信号（不进学习指标）
    expect(mockRecordDistressAbandonEvidence).toHaveBeenCalledTimes(1)
    expect(mockRecordDistressAbandonEvidence.mock.calls[0][0]).toMatchObject({
      userId: 'user-1',
      sessionId: 'session-1',
      endReason: 'learner-abandoned',
    })
    // 真正的 abandon（active → abandoned）仍要复位任务；迟到终态才跳过
    expect(mockPrisma.teaching_sessions.count).toHaveBeenCalledTimes(1)
    expect(mockPrisma.subtasks.updateMany).toHaveBeenCalledTimes(1)
  })

  it('路径调整的一键清场（operationId=abandon:）不落弃课控制信号', async () => {
    mockRepository.assertOwnership.mockResolvedValue(
      completedSession({ status: 'active', wrapup: null, revision: 4 }))
    mockRepository.abandonSessionFinalization.mockResolvedValue(
      completedSession({ status: 'abandoned', wrapup: null, revision: 5 }))
    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'abandon:session-1',
      revision: 4,
      endReason: 'learner-abandoned',
    })
    expect(mockRecordDistressAbandonEvidence).not.toHaveBeenCalled()
  })

  it('已 completed 会话迟到 learner-abandoned beacon：不写弃课证据，原终态不被覆盖', async () => {
    const alreadyCompleted = completedSession({ status: 'completed', wrapup: { status: 'complete' }, revision: 6 })
    mockRepository.assertOwnership.mockResolvedValue(alreadyCompleted)
    mockRepository.abandonSessionFinalization.mockResolvedValue(alreadyCompleted)

    const result = await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end:session-1:6',
      revision: 6,
      endReason: 'learner-abandoned',
    })

    expect(mockRecordDistressAbandonEvidence).not.toHaveBeenCalled()
    expect(mockEndSession).not.toHaveBeenCalled()
    expect(result.status).toBe('completed')
    const payload = result as Extract<typeof result, { status: 'completed' }>
    expect(payload.session.status).toBe('completed')
    // 迟到 abandon 守卫：已 completed 会话不再 resetTaskAfterEndOnly（不查开放会话、不复位任务）
    expect(mockPrisma.teaching_sessions.count).not.toHaveBeenCalled()
    expect(mockPrisma.subtasks.updateMany).not.toHaveBeenCalled()
  })

  it('已 abandoned 会话再次迟到 learner-abandoned beacon：幂等返回，不重复复位任务', async () => {
    const alreadyAbandoned = completedSession({ status: 'abandoned', wrapup: null, revision: 6 })
    mockRepository.assertOwnership.mockResolvedValue(alreadyAbandoned)
    mockRepository.abandonSessionFinalization.mockResolvedValue(alreadyAbandoned)

    const result = await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end:session-1:6',
      revision: 6,
      endReason: 'learner-abandoned',
    })

    expect(mockRecordDistressAbandonEvidence).not.toHaveBeenCalled()
    expect(mockPrisma.teaching_sessions.count).not.toHaveBeenCalled()
    expect(mockPrisma.subtasks.updateMany).not.toHaveBeenCalled()
    const payload = result as Extract<typeof result, { status: 'completed' }>
    expect(payload.session.status).toBe('abandoned')
  })

  it('complete_review：正常收束 → 复习结果入队 review:completed（路径逐字不变）', async () => {
    const reviewSession = completedSession({
      mode: 'review',
      knowledgeState: [{ name: '叶绿体', status: 'mastered', progress: 100 }],
    })
    mockRepository.assertOwnership.mockResolvedValue(reviewSession)
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'review-op', revision: 5 })

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_review',
      operationId: 'review-op',
      revision: 4,
    })

    expect(mockEnqueueReviewCompletedEvent).toHaveBeenCalledTimes(1)
    expect(mockEnqueueReviewCompletedEvent.mock.calls[0][1]).toEqual([
      expect.objectContaining({ conceptKey: '叶绿体', rating: 'easy' }),
    ])
  })

  // #94 写入侧稳定键：复习结果采集点（SessionFinalizationService.collectReviewOutcomes）此前只带
  // 自由文本名 → 消费侧只能按名字建身份。看板项带的 kcId 必须原样随事件到写入侧
  // （缺省为 null = 回落文本名，行为不变）。
  it('complete_review：看板项的 kcId 随复习结果透传（无 kcId 的项为 null，回落文本名）', async () => {
    const reviewSession = completedSession({
      mode: 'review',
      knowledgeState: [
        { name: '叶绿体', kcId: 'kc-2b', status: 'mastered', progress: 100 },
        { name: '光反应', status: 'learning', progress: 40 },
      ],
    })
    mockRepository.assertOwnership.mockResolvedValue(reviewSession)
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'review-op', revision: 5 })

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_review',
      operationId: 'review-op',
      revision: 4,
    })

    expect(mockEnqueueReviewCompletedEvent).toHaveBeenCalledTimes(1)
    expect(mockEnqueueReviewCompletedEvent.mock.calls[0][1]).toEqual([
      expect.objectContaining({ conceptKey: '叶绿体', kcId: 'kc-2b' }),
      expect.objectContaining({ conceptKey: '光反应', kcId: null }),
    ])
  })

  it('complete_review：endSession 抛错时不入队 review:completed', async () => {
    const reviewSession = completedSession({
      mode: 'review',
      knowledgeState: [{ name: '叶绿体', status: 'mastered', progress: 100 }],
    })
    mockRepository.assertOwnership.mockResolvedValue(reviewSession)
    mockEndSession.mockRejectedValue(new Error('复习收束失败'))

    await expect(service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_review',
      operationId: 'review-op',
      revision: 4,
    })).rejects.toThrow('复习收束失败')

    expect(mockEnqueueReviewCompletedEvent).not.toHaveBeenCalled()
  })

  it('complete_review：弃跑（learner-abandoned）→ 复习结果不入队', async () => {
    const reviewSession = completedSession({
      mode: 'review',
      knowledgeState: [{ name: '叶绿体', status: 'mastered', progress: 100 }],
    })
    mockRepository.assertOwnership.mockResolvedValue(reviewSession)
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'review-op', revision: 5 })

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_review',
      operationId: 'review-op',
      revision: 4,
      endReason: 'learner-abandoned',
    })

    expect(mockEnqueueReviewCompletedEvent).not.toHaveBeenCalled()
  })

  it('end_only（主动退出）不被未答检查点挡住：照样收束课堂', async () => {
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'end-op', revision: 5 })
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({
        status: 'active',
        wrapup: null,
        revision: 4,
        teachingState: { pendingCheckpoint: { id: 'cp-1', question: '先算什么？' } },
        messages: [{ role: 'assistant', content: '那这一步为什么要先乘？' }],
      }))
      .mockResolvedValueOnce(completedSession({ revision: 5 }))

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end-op',
      revision: 4,
      endReason: 'manual-end',
    })

    expect(mockEndSession).toHaveBeenCalled()
  })

  it('complete_task（结算）仍被未答检查点拦住，不放行假完成', async () => {
    mockRepository.assertOwnership.mockResolvedValue(completedSession({
      status: 'active',
      wrapup: null,
      revision: 4,
      teachingState: { pendingCheckpoint: { id: 'cp-1', question: '先算什么？' } },
      messages: [{ role: 'assistant', content: '先说说你的思路？' }],
    }))

    await expect(service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op',
      revision: 4,
    })).rejects.toMatchObject({ code: 'FINALIZATION_PENDING_CHECKPOINT', status: 409 })

    expect(mockEndSession).not.toHaveBeenCalled()
  })
  // D3-04 服务层回归：即使客户端把 reason 伪造成 task-completed，complete_task 仍走完整收束门，
  // 不会被当作「自动关课」放行未答检查点（路由层已剥掉伪造值，这里钉死服务层不依赖 reason 字符串）。
  it('complete_task 带 endReason=task-completed 仍被未答检查点拦住', async () => {
    mockRepository.assertOwnership.mockResolvedValue(completedSession({
      status: 'active',
      wrapup: null,
      revision: 4,
      teachingState: { pendingCheckpoint: { id: 'cp-1', question: '先算什么？' } },
      messages: [{ role: 'assistant', content: '先说说你的思路？' }],
    }))

    await expect(service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op-forged',
      revision: 4,
      endReason: 'task-completed',
    })).rejects.toMatchObject({ code: 'FINALIZATION_PENDING_CHECKPOINT', status: 409 })

    expect(mockEndSession).not.toHaveBeenCalled()
    expect(mockCompleteTask).not.toHaveBeenCalled()
  })

  it('complete_task 是学员显式确认（2026-12-18）：未答末问不再 409，照常收束并完成', async () => {
    const activeSession = {
      ...completedSession(),
      status: 'active',
      wrapup: null,
      revision: 4,
      teachingState: { awaitingLearnerResponse: true },
      messages: [{ role: 'assistant', content: '最后问你一句：这算不算教育？' }],
    }
    mockRepository.assertOwnership
      .mockResolvedValueOnce(activeSession)
      .mockResolvedValueOnce({ ...activeSession, status: 'completed', wrapup: { status: 'complete' }, revision: 5 })
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'auto-end-op', revision: 5 })
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'claimed', operationId: 'task-op', leaseOwner: 'lease-1',
      session: { ...activeSession, status: 'completed', wrapup: { status: 'complete' }, revision: 5 },
    })
    mockCompleteTask.mockResolvedValue({ alreadyCompleted: false })
    mockRepository.completeFinalizationStep.mockResolvedValue({
      ...activeSession, status: 'completed', wrapup: { status: 'complete' }, revision: 5,
      teachingState: { finalization: { taskCompletion: 'completed' } },
    })
    const result = await service.finalize({
      sessionId: 'session-1', userId: 'user-1', action: 'complete_task', operationId: 'task-op', revision: 4, endReason: 'learner-abandoned',
    })
    expect(result.status).toBe('completed')
    expect(mockEndSession).toHaveBeenCalled()
    expect(mockCompleteTask).toHaveBeenCalled()
  })

  // #239 回归：幽灵课（<2 条学生回合且 <60s）按设计把 wrapup 留 NULL，但状态机已闭合到
  // completed。旧的 auto-end 后置校验要求「completed + wrapup」，于是自动关课成功后自己
  // 409 FINALIZATION_SESSION_NOT_CLOSED，而此刻 /end、/messages、/continue 全已不可用。
  it('#239：auto-end 落到 completed 但 wrapup 为 null（幽灵课）时仍继续结算，不死锁', async () => {
    const ghostAfterAutoEnd = {
      ...completedSession(),
      status: 'completed',
      wrapup: null,
      revision: 5,
    }
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({ status: 'active', wrapup: null, revision: 4 }))
      .mockResolvedValueOnce(ghostAfterAutoEnd)
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'auto-end-op', revision: 5 })
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'task-op',
      leaseOwner: 'lease-1',
      session: ghostAfterAutoEnd
    })
    mockCompleteTask.mockResolvedValue({ alreadyCompleted: false, task: { id: 'task-1', status: 'completed' } })
    mockRepository.completeFinalizationStep.mockResolvedValue({
      ...ghostAfterAutoEnd,
      revision: 6,
      teachingState: { finalization: { taskCompletion: 'completed' } }
    })

    const result = await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op',
      revision: 4
    })

    expect(mockCompleteTask).toHaveBeenCalledTimes(1)
    expect(result.status).toBe('completed')
    expect((result as unknown as { taskCompletion?: unknown }).taskCompletion).toEqual({ status: 'completed', alreadyCompleted: false })
    // 本次 auto-end 关的课：sessionClosedBeforeCompletion 仍按顶部快照取 false（既有语义不变）
    expect(mockCompleteTask).toHaveBeenCalledWith(expect.objectContaining({
      sessionClosedBeforeCompletion: false
    }))
  })

  // #239 另一条无路：completed + wrapup=null 的终态再点一次「完成」。
  // 旧实现在 auto-end 前置判断里把「completed 但无 wrapup」当成未结束，于是再调一次
  // endSession → claimFinalization(end_only) 的 allowedStatuses 不含 completed → 409 STATE_CHANGED。
  it('#239：completed + wrapup=null 再结算时不重复 auto-end，直接走任务结算', async () => {
    const ghost = { ...completedSession(), status: 'completed', wrapup: null, revision: 5 }
    mockRepository.assertOwnership.mockResolvedValue(ghost)
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'task-op',
      leaseOwner: 'lease-1',
      session: ghost
    })
    mockCompleteTask.mockResolvedValue({ alreadyCompleted: false, task: { id: 'task-1', status: 'completed' } })
    mockRepository.completeFinalizationStep.mockResolvedValue({
      ...ghost,
      revision: 6,
      teachingState: { finalization: { taskCompletion: 'completed' } }
    })

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op',
      revision: 5
    })

    expect(mockEndSession).not.toHaveBeenCalled()
    expect(mockCompleteTask).toHaveBeenCalledTimes(1)
    // 本次结算前会话已闭合（completed，wrapup 可为 NULL）→ 必须补做 eager 投影刷新（#204/#239）
    expect(mockCompleteTask).toHaveBeenCalledWith(expect.objectContaining({
      sessionClosedBeforeCompletion: true
    }))
  })

  // 反向约束（不能修过头）：auto-end 回来**没**到 completed（仍在 finalizing / failed）时，
  // 必须仍然拒绝结算，且文案不能引导用户去做一个必然 409 的动作。
  it('#239：auto-end 回来仍未闭合时仍拒绝结算，文案不给不可执行的指引', async () => {
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({ status: 'active', wrapup: null, revision: 4 }))
      .mockResolvedValueOnce(completedSession({ status: 'finalization_failed', wrapup: null, revision: 5 }))
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'auto-end-op', revision: 5 })

    await expect(service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op',
      revision: 4
    })).rejects.toMatchObject({ code: 'FINALIZATION_SESSION_NOT_CLOSED', status: 409 })

    expect(mockCompleteTask).not.toHaveBeenCalled()
  })

  // ── 有效时长单一口径（2026-11-21）────────────────────────────────────────────
  // 结算台账 / 任务完成指标 / 学习报告此前吃前端 actualMinutes，而课后概要/反馈页读
  // 服务端 duration——同一次收束会出现两个时长。现在统一以服务端有效时长写入。
  it('complete_task 用服务端有效时长写结算台账，忽略客户端 actualMinutes', async () => {
    const timed = completedSession({
      duration: 42,
      startTime: new Date('2026-07-19T00:00:00.000Z'),
      endTime: new Date('2026-07-19T01:30:00.000Z'),
      messages: [],
    })
    mockRepository.assertOwnership.mockResolvedValue(timed)
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'task-op-duration',
      leaseOwner: 'lease-duration',
      session: timed,
    })
    mockCompleteTask.mockResolvedValue({ alreadyCompleted: false, task: { id: 'task-1', status: 'completed' } })
    mockRepository.completeFinalizationStep.mockResolvedValue(timed)

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op-duration',
      revision: 4,
      actualMinutes: 5,
    })

    expect(mockCompleteTask).toHaveBeenCalledWith(expect.objectContaining({ actualMinutes: 42 }))
  })

  it('duration 缺失的历史会话：由服务端有效时长补齐（按 endTime 计算，不越读越高）', async () => {
    const legacy = completedSession({
      duration: null,
      startTime: new Date('2026-07-19T00:00:00.000Z'),
      endTime: new Date('2026-07-19T00:50:00.000Z'),
      messages: [
        { role: 'user', content: '开始', timestamp: '2026-07-19T00:05:00.000Z' },
        { role: 'assistant', content: '继续', timestamp: '2026-07-19T00:45:00.000Z' },
      ],
    })
    mockRepository.assertOwnership.mockResolvedValue(legacy)
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'task-op-legacy-duration',
      leaseOwner: 'lease-duration',
      session: legacy,
    })
    mockCompleteTask.mockResolvedValue({ alreadyCompleted: false, task: { id: 'task-1', status: 'completed' } })
    mockRepository.completeFinalizationStep.mockResolvedValue(legacy)

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op-legacy-duration',
      revision: 4,
      actualMinutes: 5,
    })

    // 2026-12-04：时长口径改为「消息间隔 >20 分钟视为离开」+ 首尾窗实测封顶 10 分钟。
    // 本例 00:05 → 00:45 的 40 分钟空档按 20 分钟计，加首尾各 5 分钟 = 30
    // （旧口径：30 分钟空档 + 固定 60 缓冲 → 50）。
    expect(mockCompleteTask).toHaveBeenCalledWith(expect.objectContaining({ actualMinutes: 30 }))
  })

  it('两条服务端路径都不可用时才回落客户端 actualMinutes（历史兼容）', async () => {
    const bare = completedSession() // 无 startTime、无 duration
    mockRepository.assertOwnership.mockResolvedValue(bare)
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'claimed',
      operationId: 'task-op-bare',
      leaseOwner: 'lease-bare',
      session: bare,
    })
    mockCompleteTask.mockResolvedValue({ alreadyCompleted: false, task: { id: 'task-1', status: 'completed' } })
    mockRepository.completeFinalizationStep.mockResolvedValue(bare)

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'complete_task',
      operationId: 'task-op-bare',
      revision: 4,
      actualMinutes: 7,
    })

    expect(mockCompleteTask).toHaveBeenCalledWith(expect.objectContaining({ actualMinutes: 7 }))
  })

  // ── 投影状态真实口径（2026-12-16）──────────────────────────────────────────
  it('getStatus：completed 且完成事件已落 learner_evidence → projectionStatus=completed', async () => {
    mockRepository.assertOwnership.mockResolvedValue(completedSession({ status: 'completed', revision: 6 }))
    mockPrisma.learner_evidence.findFirst.mockResolvedValue({ id: 'lev_evt_lesson_completed_session-1' })

    const result = await service.getStatus('session-1', 'user-1')

    expect(result.projectionStatus).toBe('completed')
    expect(mockPrisma.learner_evidence.findFirst).toHaveBeenCalledWith({
      where: { sessionId: 'session-1', evidenceType: { in: ['lesson:completed', 'task:completed'] } },
      select: { id: true },
    })
  })

  it('getStatus：completed 但投影尚未落库 → projectionStatus=pending', async () => {
    mockRepository.assertOwnership.mockResolvedValue(completedSession({ status: 'completed', revision: 6 }))
    mockPrisma.learner_evidence.findFirst.mockResolvedValue(null)

    const result = await service.getStatus('session-1', 'user-1')

    expect(result.projectionStatus).toBe('pending')
  })

  it('getStatus：投影查询失败时保守回落 pending，不让状态接口报错', async () => {
    mockRepository.assertOwnership.mockResolvedValue(completedSession({ status: 'completed', revision: 6 }))
    mockPrisma.learner_evidence.findFirst.mockRejectedValue(new Error('db down'))

    const result = await service.getStatus('session-1', 'user-1')

    expect(result.projectionStatus).toBe('pending')
  })

  it('getStatus：未 completed 的会话 projectionStatus=not_started，且不查询证据表', async () => {
    mockRepository.assertOwnership.mockResolvedValue(completedSession({ status: 'abandoned', wrapup: null, revision: 6 }))

    const result = await service.getStatus('session-1', 'user-1')

    expect(result.projectionStatus).toBe('not_started')
    expect(mockPrisma.learner_evidence.findFirst).not.toHaveBeenCalled()
  })

  it('finalize 响应：completed 会话投影已落库时返回 completed，而非恒 pending', async () => {
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'end-op', revision: 5 })
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({ status: 'active', wrapup: null, revision: 4 }))
      .mockResolvedValueOnce(completedSession({ status: 'completed', revision: 5 }))
    mockPrisma.learner_evidence.findFirst.mockResolvedValue({ id: 'lev_evt_lesson_completed_session-1' })

    const result = await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end-op',
      revision: 4,
      endReason: 'manual-end',
    })

    const payload = result as Extract<typeof result, { status: 'completed' }>
    expect(payload.projectionStatus).toBe('completed')
  })

  // D3-08：review/extension 借用主任务 taskId，end_only 结束它们不得把主任务 in_progress 复位。
  it('end_only：review 课结束不复位主任务（D3-08）', async () => {
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'end-op', revision: 5 })
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({ mode: 'review', status: 'active', wrapup: null, revision: 4 }))
      .mockResolvedValueOnce(completedSession({ mode: 'review', revision: 5 }))

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end-op',
      revision: 4,
      endReason: 'manual-end',
    })

    expect(mockPrisma.teaching_sessions.count).not.toHaveBeenCalled()
    expect(mockPrisma.subtasks.updateMany).not.toHaveBeenCalled()
  })

  it('end_only：extension 课结束不复位主任务（D3-08）', async () => {
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'end-op', revision: 5 })
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({ mode: 'extension', status: 'active', wrapup: null, revision: 4 }))
      .mockResolvedValueOnce(completedSession({ mode: 'extension', revision: 5 }))

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end-op',
      revision: 4,
      endReason: 'manual-end',
    })

    expect(mockPrisma.teaching_sessions.count).not.toHaveBeenCalled()
    expect(mockPrisma.subtasks.updateMany).not.toHaveBeenCalled()
  })

  it('end_only：tutor 课（或空/历史 mode）仍按既有逻辑复位 in_progress 任务', async () => {
    mockEndSession.mockResolvedValue({ status: 'completed', operationId: 'end-op', revision: 5 })
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({ mode: 'tutor', status: 'active', wrapup: null, revision: 4 }))
      .mockResolvedValueOnce(completedSession({ mode: 'tutor', revision: 5 }))

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'end-op',
      revision: 4,
      endReason: 'manual-end',
    })

    expect(mockPrisma.teaching_sessions.count).toHaveBeenCalledTimes(1)
    expect(mockPrisma.subtasks.updateMany).toHaveBeenCalledTimes(1)
    expect(mockPrisma.subtasks.updateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', userId: 'user-1', status: 'in_progress' },
      data: { status: 'todo', updatedAt: expect.any(Date) },
    })
  })

  it('弃课（learner-abandoned）的 review 课同样不复位主任务（D3-08）', async () => {
    mockRepository.assertOwnership
      .mockResolvedValueOnce(completedSession({ mode: 'review', status: 'active', wrapup: null, revision: 4 }))
    mockRepository.abandonSessionFinalization.mockResolvedValue(
      completedSession({ mode: 'review', status: 'abandoned', wrapup: null, revision: 5 }))

    await service.finalize({
      sessionId: 'session-1',
      userId: 'user-1',
      action: 'end_only',
      operationId: 'abandon-op',
      revision: 4,
      endReason: 'learner-abandoned',
    })

    expect(mockPrisma.teaching_sessions.count).not.toHaveBeenCalled()
    expect(mockPrisma.subtasks.updateMany).not.toHaveBeenCalled()
  })

  // D3-07：自动重试成 end_only 成功后的复习补结算入口，复用 complete_review 的同一段逻辑。
  describe('completeReviewAfterRetry（D3-07）', () => {
    it('已闭合复习课 → 补 markReviewCompleted 并入队 review:completed', async () => {
      mockRepository.assertOwnership.mockResolvedValue(completedSession({
        mode: 'review',
        knowledgeState: [{ name: '叶绿体', status: 'mastered', progress: 100 }],
      }))

      const ok = await service.completeReviewAfterRetry('session-1', 'user-1', 'review-completed')

      expect(ok).toBe(true)
      expect(mockRepository.markReviewCompleted).toHaveBeenCalledWith('session-1')
      expect(mockEnqueueReviewCompletedEvent).toHaveBeenCalledTimes(1)
      expect(mockEnqueueReviewCompletedEvent.mock.calls[0][1]).toEqual([
        expect.objectContaining({ conceptKey: '叶绿体', rating: 'easy' }),
      ])
    })

    it('会话未闭合（重试后仍失败/非 completed）→ 返回 false，不写标记、不入队', async () => {
      mockRepository.assertOwnership.mockResolvedValue(completedSession({
        mode: 'review',
        status: 'finalization_failed',
        wrapup: null,
      }))

      const ok = await service.completeReviewAfterRetry('session-1', 'user-1', 'review-completed')

      expect(ok).toBe(false)
      expect(mockRepository.markReviewCompleted).not.toHaveBeenCalled()
      expect(mockEnqueueReviewCompletedEvent).not.toHaveBeenCalled()
    })
  })
})
