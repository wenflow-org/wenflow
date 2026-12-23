/**
 * teaching-observer 的引擎接线（2026-11-30 shadow 双写）：
 * 回合观测只能在 `commitTurnState` **成功之后**入队，且入队是同步的（调用方不 await）。
 *
 * - 提交失败 → 一次都不入队（没有回合就没有观测，不留孤儿行）
 * - 提交成功 → 恰好一次，参数是本轮真实载荷：revision = 提交前 + 1、历史 = 提交前消息
 * - 恢复续讲 / 检查点作答回合把各自的标记带给服务，由服务决定跳过
 */

// 真实 processStudentMessage 多回合链路；单条 2–6s，默认 10s 在整套并跑时会误报超时。
jest.setTimeout(30000);
const mockClaimOperation = jest.fn();
const mockCommitTurnState = jest.fn();
const mockReleaseOperation = jest.fn();
const mockTurnSkill = jest.fn();
const mockEnqueueTurnObservation = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { teacher_observations: {}, misconceptions: {}, learner_evidence: {} },
}))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))
jest.mock('../teaching-observer.service', () => ({
  enqueueTurnObservation: (...args: unknown[]) => mockEnqueueTurnObservation(...(args as [])),
}))
jest.mock('../../../skills', () => ({
  executeSkill: (...args: unknown[]) => mockTurnSkill(...args),
  executeSkillWithResult: jest.fn(),
  auxSkillDefinitionMap: {},
  peerAgentDefinition: {},
}))
jest.mock('../../../skills/teaching-turn', () => ({ teachingTurnAgentDefinition: {} }))
jest.mock('../../../skills/degradation-telemetry', () => ({
  recordDegradation: jest.fn(),
  degradationCause: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))
jest.mock('../TeachingContextBuilder', () => ({
  buildTeachingScenarioContext: jest.fn(async () => ({
    subject: '护理', topic: '数值与动作配对',
    taskTitle: '圈出数值旁边的护理动作词', taskDescription: '按课文圈词并配对', taskType: 'practice',
    taskProfile: { knowledgeType: 'procedural', cognitiveLevel: 'apply' },
    currentTaskContext: { description: '圈词配对', acceptanceCriteria: '能说出动作词与数值的对应' },
    cognitiveFrame: { targetRelation: '把数值与动作词配对成可回查的记录', transferGoal: null, cognitiveLevel: 'apply' }, learnerProjection: null,
    pathProgress: { pathTitle: '护考两科过线', pathSummary: null, currentMilestoneTitle: '数值与动作', currentStageNumber: 1, currentTaskOrder: 1, totalTasksInMilestone: 3 },
    taskKnowledgeSeeds: [], anchorMasteredLastSeenAt: null, learningState: null,
  })),
}))
jest.mock('../../field-dispatcher', () => ({
  assembleTeachingTurnChannels: jest.fn(async () => ({ channels: {}, skipped: [] })),
}))
jest.mock('../teaching-classroom-flow', () => {
  const actual = jest.requireActual('../teaching-classroom-flow')
  return {
    ...actual,
    buildLearnerStateContext: () => ({}),
    buildTeachingControlContext: () => ({}),
    buildPathBackgroundContext: () => null,
  }
})
jest.mock('../TeachingContextCompressionService', () => ({
  teachingContextCompressionService: { compress: () => ({ messages: [] }) },
}))
jest.mock('../PeerTriggerService', () => ({
  peerTriggerService: { shouldTrigger: () => false },
}))
jest.mock('../teaching-visual.service', () => ({
  generateTeachingVisual: jest.fn(async () => null),
  buildVisualOpportunity: jest.fn(() => null),
  detectExerciseLeakInReply: jest.fn(() => false),
  hasDanglingFigureReference: jest.fn(() => false),
  stripDanglingFigureReferences: jest.fn((text: string) => text),
}))
jest.mock('../../../services/learning/learning-state.service', () => ({
  learningStateService: {
    coerceMetrics: (value: unknown) => value || { lss: 0, ktl: 0, lf: 0, lsb: 0 },
    calculateRuntimeState: () => ({ lss: 0.5, ktl: 0.5, lf: 0.5, lsb: 0.5 }),
  },
}))
jest.mock('../../memory/memory-trace.service', () => ({
  memoryTraceService: { applyKtEstimate: jest.fn(async () => undefined) },
}))
jest.mock('../../learner/misconception-ledger.service', () => ({
  recordMisconceptions: jest.fn(async () => undefined),
}))
jest.mock('../../jobs/background-task-tracker.service', () => ({
  runBackgroundTask: jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
}))
jest.mock('../TeachingOperationLeaseGuard', () => ({
  TeachingOperationLeaseGuard: class {
    start() {}
    stop() {}
  },
}))
jest.mock('../TeachingSessionRepository', () => {
  const actual = jest.requireActual('../TeachingSessionRepository')
  return {
    ...actual,
    teachingSessionRepository: {
      claimOperation: (...args: unknown[]) => mockClaimOperation(...args),
      commitTurnState: (...args: unknown[]) => mockCommitTurnState(...args),
      releaseOperation: (...args: unknown[]) => mockReleaseOperation(...args),
    },
  }
})

import { processStudentMessage } from '../teaching-turn-engine'

const REPLY = '好，我们对照一遍：这道题的关键动作是重填。'

const CHECKPOINT = {
  id: 'cp-1',
  title: '理解检查',
  type: 'short_answer' as const,
  question: '下个月产量汇总这个动作，改用手动复制粘贴会带来什么额外工作？',
  expectedKeywords: ['重新|重填', '再做'],
  allowSkip: true,
  conceptName: '汇总动作',
  conceptKey: 'cpt_sum',
  conceptSource: 'derived' as const,
  purpose: 'anchor' as const,
  anchorExpectedBelief: 'mastered' as const,
}

function sessionRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sess-1',
    userId: 'user-1',
    taskId: 'task-1',
    status: 'active',
    mode: 'tutor',
    messages: [
      { role: 'assistant', content: '我们先看这个动作怎么拆。', timestamp: new Date(Date.now() - 2_000).toISOString() },
      { role: 'user', content: '我觉得要先看观察记录。', timestamp: new Date(Date.now() - 1_000).toISOString() },
    ],
    knowledgeState: [],
    teachingState: {
      classroomContext: { stage: { current: 'teaching' } },
      sessionArtifacts: {},
    },
    revision: 5,
    startTime: new Date(),
    ...overrides,
  }
}

function turnSkillResult() {
  return {
    success: true,
    internal: {
      ext: {
        teachingTurnOutcome: {
          artifact: {
            reply: REPLY,
            analysis: { understanding: 0.6, engagement: 0.7, confusionPoints: [] },
            knowledge: { currentPoint: '汇总动作', points: [] },
            control: {},
            pedagogy: { strategies: ['scaffold'] },
          },
        },
      },
    },
  }
}

function claimFor(session: ReturnType<typeof sessionRecord>) {
  return { operationId: 'op-1', session, messagesBaseCount: session.messages.length } as never;
}

beforeEach(() => {
  jest.clearAllMocks()
  mockCommitTurnState.mockResolvedValue(undefined)
  mockTurnSkill.mockResolvedValue(turnSkillResult())
  mockEnqueueTurnObservation.mockReturnValue({ status: 'scheduled' })
})

describe('teaching-observer 引擎接线：观测入队晚于回合提交', () => {
  it('commitTurnState 抛错 → 一次都不入队', async () => {
    const session = sessionRecord()
    mockCommitTurnState.mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'))

    await expect(processStudentMessage('sess-1', '我先按常规观察记录处理，再重新填一遍。', {
      operationClaim: claimFor(session),
    })).rejects.toThrow('SQLITE_BUSY')

    expect(mockCommitTurnState).toHaveBeenCalledTimes(1)
    expect(mockEnqueueTurnObservation).not.toHaveBeenCalled()
  })

  it('提交成功 → 恰好入队一次，且在提交之后；参数是本轮真实载荷', async () => {
    const session = sessionRecord()

    await processStudentMessage('sess-1', '我先按常规观察记录处理，再重新填一遍。', {
      operationClaim: claimFor(session),
    })

    expect(mockCommitTurnState).toHaveBeenCalledTimes(1)
    expect(mockEnqueueTurnObservation).toHaveBeenCalledTimes(1)
    expect(mockEnqueueTurnObservation.mock.invocationCallOrder[0])
      .toBeGreaterThan(mockCommitTurnState.mock.invocationCallOrder[0])
    expect(mockEnqueueTurnObservation).toHaveBeenCalledWith({
      sessionId: 'sess-1',
      revision: 6,
      learnerMessage: '我先按常规观察记录处理，再重新填一遍。',
      teacherReply: REPLY,
      priorMessages: session.messages,
      taskMode: null,
      isResumeContinue: false,
      isCheckpointSubmit: false,
    })
    expect(mockReleaseOperation).not.toHaveBeenCalled()
  })

  it('检查点作答回合 → 带上 isCheckpointSubmit（由服务决定跳过）', async () => {
    const base = sessionRecord()
    const session = sessionRecord({
      teachingState: { ...base.teachingState, pendingCheckpoint: CHECKPOINT },
    })

    await processStudentMessage('sess-1', '我的答案：我先按常规观察记录处理。', {
      operationClaim: claimFor(session),
      checkpointId: 'cp-1',
      checkpointJudgement: { judgedBy: 'code' as const, passed: false, detail: '缺少要点：重新' },
      checkpointSubmission: {},
    })

    expect(mockEnqueueTurnObservation).toHaveBeenCalledTimes(1)
    expect(mockEnqueueTurnObservation.mock.calls[0][0]).toMatchObject({ isCheckpointSubmit: true, revision: 6 })
  })

  it('恢复续讲回合 → 带上 isResumeContinue', async () => {
    const session = sessionRecord()

    await processStudentMessage('sess-1', '', {
      operationClaim: claimFor(session),
      kind: 'resume-continue',
    })

    expect(mockEnqueueTurnObservation).toHaveBeenCalledTimes(1)
    expect(mockEnqueueTurnObservation.mock.calls[0][0]).toMatchObject({ isResumeContinue: true, learnerMessage: '' })
  })
})
