/**
 * 2026-12-18（用户口径）：met 只做报告，不再作为 SessionFinalizationService.finalize 的硬门。
 * 过载/非过载 met=false 的 complete_task 均不再 409；结构性的 pendingCheckpoint 仍硬拦。
 * 原 2026-12-16 只允许 overload 放宽的 409 断言是旧语义，已替换。
 */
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
const mockApplyWarmupExtractionForSession = jest.fn()
const mockEnqueueReviewCompletedEvent = jest.fn()
const mockRecordDistressAbandonEvidence = jest.fn()

jest.mock('../../../config/database', () => ({ __esModule: true, default: {} }))
jest.mock('../TeachingSessionRepository', () => ({
  FinalizationOperationError: class FinalizationOperationError extends Error {},
  TeachingSessionConflictError: class TeachingSessionConflictError extends Error {},
  teachingSessionRepository: mockRepository,
}))
jest.mock('../AITeachingCoordinator', () => ({
  __esModule: true,
  default: { endSession: mockEndSession },
}))
jest.mock('../../learning/learning.service', () => ({
  __esModule: true,
  default: { completeTask: mockCompleteTask },
}))
jest.mock('../../learner/distress-signal', () => ({
  recordDistressAbandonEvidence: (...args: unknown[]) => mockRecordDistressAbandonEvidence(...args),
}))
jest.mock('../warmup-writeback', () => ({
  applyWarmupExtractionForSession: mockApplyWarmupExtractionForSession,
  enqueueReviewCompletedEvent: mockEnqueueReviewCompletedEvent,
}))

import { SessionFinalizationService } from '../SessionFinalizationService'

const CONTRACT = {
  version: 1,
  coreKcs: [{ kcId: 'kc-1', name: '识别糖酵解场所' }, { kcId: 'kc-2', name: '识别柠檬酸循环场所' }],
  minIndependentEvidence: 2,
  minTurns: 3,
  timeBudgetMin: null,
  branchBudgets: { examplePerKc: 1, deeperTurns: 3, prerequisitePatches: 1, offTopicInClassTurns: 1 },
}
const UNMET_REPORT = {
  met: false,
  independentCount: 1,
  requiredIndependent: 2,
  teachingTurns: 12,
  reasons: ['还要 1 次独立作答（提示和支线不算，当前 1/2）'],
}
const ZERO_EVIDENCE_REPORT = {
  ...UNMET_REPORT,
  independentCount: 0,
  reasons: ['还要 2 次独立作答（提示和支线不算，当前 0/2）'],
}

function completedSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'session-1',
    userId: 'user-1',
    taskId: 'task-1',
    mode: 'tutor',
    status: 'completed',
    wrapup: { status: 'complete' },
    advisory: {},
    messages: [],
    revision: 4,
    updatedAt: new Date('2026-12-16T00:00:00.000Z'),
    endTime: new Date('2026-12-16T00:00:00.000Z'),
    teachingState: {
      // 修复前已落库的旧报告：met=false 且没有 overload 标记；只有顶层 lessonPhase 能证明这是过载降级课。
      sessionArtifacts: { lessonContract: CONTRACT, lessonReport: UNMET_REPORT },
      lessonPhase: { phase: 'close', profile: 'compact', overloadDowngraded: true, contractRepairUsed: false },
    },
    ...overrides,
  }
}

describe('SessionFinalizationService：契约门过载放宽（2026-12-16）', () => {
  const service = new SessionFinalizationService()

  beforeEach(() => {
    jest.clearAllMocks()
    delete process.env.LESSON_CONTRACT_ENFORCE
  })
  afterEach(() => {
    delete process.env.LESSON_CONTRACT_ENFORCE
  })

  it('过载降级 + 旧报告 met=false → finalize 不被 LESSON_CONTRACT_NOT_MET 拦（直接进结算）', async () => {
    const session = completedSession()
    mockRepository.assertOwnership.mockResolvedValue(session)
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'completed',
      session,
      operationId: 'op-complete',
      result: { taskCompletion: { alreadyCompleted: true } },
    })
    const result = await service.finalize({
      sessionId: 'session-1', userId: 'user-1', action: 'complete_task',
    })
    expect(result.status).toBe('completed')
    expect(mockRepository.claimFinalization).toHaveBeenCalledTimes(1)
  })

  it('过载降级 + 0 独立证据 → met=false 照实报告，但 complete_task 不再 409；进入 claim', async () => {
    const session = completedSession({
      teachingState: {
        sessionArtifacts: { lessonContract: CONTRACT, lessonReport: ZERO_EVIDENCE_REPORT },
        lessonPhase: { phase: 'close', profile: 'compact', overloadDowngraded: true, contractRepairUsed: false },
      },
    })
    mockRepository.assertOwnership.mockResolvedValue(session)
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'completed', session, operationId: 'op-complete', result: { taskCompletion: { alreadyCompleted: true } },
    })
    const result = await service.finalize({ sessionId: 'session-1', userId: 'user-1', action: 'complete_task' })
    expect(result.status).toBe('completed')
    expect(mockRepository.claimFinalization).toHaveBeenCalledTimes(1)
  })

  it('过载降级 + 1 独立证据但回合未达 minTurns → 仍只报告 met=false，不再 409', async () => {
    const session = completedSession({
      teachingState: {
        sessionArtifacts: {
          lessonContract: CONTRACT,
          lessonReport: { ...UNMET_REPORT, teachingTurns: 2 },
        },
        lessonPhase: { phase: 'close', profile: 'compact', overloadDowngraded: true, contractRepairUsed: false },
      },
    })
    mockRepository.assertOwnership.mockResolvedValue(session)
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'completed', session, operationId: 'op-complete', result: { taskCompletion: { alreadyCompleted: true } },
    })
    const result = await service.finalize({ sessionId: 'session-1', userId: 'user-1', action: 'complete_task' })
    expect(result.status).toBe('completed')
    expect(mockRepository.claimFinalization).toHaveBeenCalledTimes(1)
  })

  it('baseline met=false（无过载标记）→ 不再 409 LESSON_CONTRACT_NOT_MET；由学员显式 complete_task 确认', async () => {
    const session = completedSession({
      teachingState: {
        sessionArtifacts: { lessonContract: CONTRACT, lessonReport: UNMET_REPORT },
        lessonPhase: { phase: 'close', profile: 'compact', overloadDowngraded: false },
      },
    })
    mockRepository.assertOwnership.mockResolvedValue(session)
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'completed', session, operationId: 'op-complete', result: { taskCompletion: { alreadyCompleted: true } },
    })
    const result = await service.finalize({ sessionId: 'session-1', userId: 'user-1', action: 'complete_task' })
    expect(result.status).toBe('completed')
    expect(mockRepository.claimFinalization).toHaveBeenCalledTimes(1)
  })

  it('结构门的待答检查点仍保留：met=false 不再拦，但 pendingCheckpoint 仍然 409（不是语义判断）', async () => {
    const session = completedSession({
      status: 'paused',
      teachingState: {
        pendingCheckpoint: { id: 'cp-1', type: 'single_choice', question: '选一个' },
        sessionArtifacts: { lessonContract: CONTRACT, lessonReport: UNMET_REPORT },
        lessonPhase: { phase: 'close', profile: 'compact', overloadDowngraded: false },
      },
    })
    mockRepository.assertOwnership.mockResolvedValue(session)
    await expect(service.finalize({ sessionId: 'session-1', userId: 'user-1', action: 'complete_task' })).rejects.toMatchObject({
      code: 'FINALIZATION_PENDING_CHECKPOINT', status: 409,
    })
    expect(mockRepository.claimFinalization).not.toHaveBeenCalled()
  })

  it('LESSON_CONTRACT_ENFORCE=0 应急开关仍可关闭契约门（overload 与否均放行）', async () => {
    process.env.LESSON_CONTRACT_ENFORCE = '0'
    const session = completedSession({
      teachingState: {
        sessionArtifacts: { lessonContract: CONTRACT, lessonReport: UNMET_REPORT },
        lessonPhase: { phase: 'close', profile: 'compact', overloadDowngraded: false },
      },
    })
    mockRepository.assertOwnership.mockResolvedValue(session)
    mockRepository.claimFinalization.mockResolvedValue({
      status: 'completed', session, operationId: 'op-complete', result: { taskCompletion: { alreadyCompleted: true } },
    })
    const result = await service.finalize({
      sessionId: 'session-1', userId: 'user-1', action: 'complete_task',
    })
    expect(result.status).toBe('completed')
  })
})
