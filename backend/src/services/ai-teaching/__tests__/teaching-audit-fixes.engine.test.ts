/**
 * 审计修复 engine 接线回归（P0-6 / P1-6 / P1-7）：
 * 真实走 processStudentMessage → evaluateTeachingTurn → prepareCommitState → commit-checkpoint（只 mock 外部 LLM/上下文/观测）。
 * 骨架沿用 checkpoint-submit-chain.test.ts 的 mock 集合。
 */

const mockClaimOperation = jest.fn()
const mockCommitTurnState = jest.fn()
const mockReleaseOperation = jest.fn()
const mockTurnSkill = jest.fn()
const mockRecordCheckpointEvidence = jest.fn(async () => undefined)
const mockRecordCheckpointAttemptEvidence = jest.fn(async () => undefined)
const mockRecordAnchorProbeResult = jest.fn(async () => undefined)
const mockResolveAnchorTarget = jest.fn(async () => null)
const mockRecordDegradation = jest.fn()

import { stripAffirmationsOnFailedVerdict } from '../checkpoint-feedback-guard'

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { teacher_observations: {}, misconceptions: {}, learner_evidence: {} },
}))
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))
jest.mock('../../../skills', () => ({
  executeSkill: (...args: unknown[]) => mockTurnSkill(...args),
  executeSkillWithResult: jest.fn(),
  auxSkillDefinitionMap: {},
  peerAgentDefinition: {},
}))
jest.mock('../../../skills/teaching-turn', () => {
  const actual = jest.requireActual('../../../skills/teaching-turn')
  return {
    ...actual,
    teachingTurnAgentDefinition: {},
  }
})
// 降级遥测：同题复问抑制必须打遥测（source='ai-teaching/teaching-turn-checkpoint'），此处只断言调用
jest.mock('../../../skills/degradation-telemetry', () => ({
  recordDegradation: (...args: unknown[]) => mockRecordDegradation(...args),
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
// KnowledgeStateService 真实实现（纯函数，无 IO），无需 mock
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
jest.mock('../teaching-checkpoint', () => {
  const actual = jest.requireActual('../teaching-checkpoint')
  return {
    ...actual,
    recordCheckpointResultEvidence: (...args: unknown[]) => mockRecordCheckpointEvidence(...(args as [])),
    recordCheckpointAttemptEvidence: (...args: unknown[]) => mockRecordCheckpointAttemptEvidence(...(args as [])),
    recordAnchorProbeResult: (...args: unknown[]) => mockRecordAnchorProbeResult(...(args as [])),
    resolveAnchorProbeTarget: (...args: unknown[]) => mockResolveAnchorTarget(...(args as [])),
  }
})

import { processStudentMessage } from '../teaching-turn-engine'
import { isDuplicateCheckpointQuestion, judgeCheckpointAnswer } from '../teaching-checkpoint'
import { evaluateSessionClosable } from '../teaching-closure'
import { normalizeLessonPhaseState } from '../lesson-phase'
import { evaluateLessonContractGate, type LessonContract } from '../lesson-contract'

const CHECKPOINT = {
  id: 'cp-1',
  title: '理解检查',
  type: 'short_answer' as const,
  question: '下个月产量汇总这个动作，改用手动复制粘贴会带来什么额外工作？',
  expectedKeywords: ['重新|重填', '再做'],
  allowSkip: true,
};

/** 同题复问抑制用例的候选题面（与 CHECKPOINT.question 同文） */
const CANDIDATE_QUESTION = '下个月产量汇总这个动作，改用手动复制粘贴会带来什么额外工作？';

interface CheckpointHistoryRow {
  checkpointId?: string;
  question?: unknown;
  voided?: boolean;
  passed?: boolean;
  [key: string]: unknown;
}

interface CommittedTeachingState {
  pendingCheckpoint?: { id?: string; [key: string]: unknown };
  checkpointHistory: CheckpointHistoryRow[];
  sessionArtifacts?: { pendingCheckpoint?: unknown; [key: string]: unknown };
  lastCheckpointTurn?: number;
  [key: string]: unknown;
}

interface CommitArg {
  teachingState: CommittedTeachingState;
  messages: Array<{ role?: string; content?: unknown; [key: string]: unknown }>;
  [key: string]: unknown;
}

interface SkillInput {
  controls: { emitCheckpoint?: boolean; [key: string]: unknown };
  [key: string]: unknown;
}

function committedAt(index: number): CommitArg {
  return mockCommitTurnState.mock.calls[index][2] as CommitArg;
}

function sessionRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sess-1',
    userId: 'user-1',
    taskId: 'task-1',
    status: 'active',
    mode: 'tutor',
    messages: [
      { role: 'assistant', content: '我们开始吧', timestamp: new Date().toISOString() },
    ],
    knowledgeState: [],
    teachingState: {
      pendingCheckpoint: CHECKPOINT,
      checkpointHistory: [],
      classroomContext: { stage: { current: 'teaching' } },
      sessionArtifacts: {},
    },
    revision: 5,
    startTime: new Date(),
    ...overrides,
  };
}

function claim(session: { messages: unknown[] }) {
  return { operationId: 'op-1', session, messagesBaseCount: session.messages.length };
}

/**
 * 生产不变式：任一**真实出题**回合之前，课堂上至少已有一条带 analysis 的导师消息——
 * `shouldEmitCheckpoint` 要求 lastAnalysis 存在，否则编排层不会把 emitCheckpoint 置真
 * （出题闸以 controls.emitCheckpoint 为权威，见 teaching-turn-engine 的检查点产生分支）。
 * 旧 fixture 缺这条消息，等于在「编排层没批准」的状态下断言出题，测的是生产上不存在的路径。
 */
const MESSAGES_WITH_ANALYSIS = [
  // 两条教师消息：shouldEmitCheckpoint 的「首个教学回合不出题」结构闸（2026-11-08 p-π外评修复）
  // 要求除开场外已有教学回复；这些单测考察同题抑制/判分链路，不是首回合节奏。
  { role: 'assistant', content: '我们开始吧', timestamp: new Date().toISOString(), analysis: { understanding: 0.8, engagement: 0.7 } },
  { role: 'assistant', content: '先把汇总的动作拆成两步讲清楚。', timestamp: new Date().toISOString(), analysis: { understanding: 0.75, engagement: 0.7 } },
];

function turnSkillResult(reply = '我们再对照一遍：这道题的关键动作是重填。', control: Record<string, unknown> = {}) {
  return {
    success: true,
    internal: {
      ext: {
        teachingTurnOutcome: {
          artifact: {
            reply,
            analysis: { understanding: 0.8, engagement: 0.7, confusionPoints: [] },
            knowledge: { currentPoint: '汇总动作', points: [] },
            control,
            pedagogy: { strategies: ['feedback'] },
          },
        },
      },
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCommitTurnState.mockResolvedValue(undefined);
  mockTurnSkill.mockResolvedValue(turnSkillResult());
})

const SEGMENTS = [
  { index: 1, title: '糖酵解（第一阶段）' },
  { index: 2, title: '柠檬酸循环（第二阶段）' },
  { index: 3, title: '氧化磷酸化（第三阶段）' },
]

function phaseState(phase: string, overrides: Record<string, unknown> = {}) {
  return normalizeLessonPhaseState({
    version: 1,
    profile: 'full',
    phase,
    phaseTurns: 1,
    totalTurns: 6,
    segment: 3,
    segments: SEGMENTS,
    checksInPhase: 0,
    phasePassed: false,
    segmentDone: false,
    passedPhases: [],
    challengesUpheld: 0,
    targetedKcs: [],
    advanceCounts: {},
    lastAdvance: null,
    advances: [],
    ...overrides,
  })!
}

describe('审计修复 engine 接线（真实 processStudentMessage 链路）', () => {
  it('P1-6：无答案键的 model-reference 检查点判对 → modelDerivedPassed 接线 settle，lessonPhase.phasePassed=true（旧实现恒 false）', async () => {
    const modelRefCheckpoint = {
      id: 'cp-model-ref',
      title: '理解检查',
      type: 'short_answer' as const,
      question: '请用自己的话说清汇总动作的关键一步是什么？',
      allowSkip: true,
    }
    const session = sessionRecord({
      messages: MESSAGES_WITH_ANALYSIS,
      teachingState: {
        pendingCheckpoint: modelRefCheckpoint,
        checkpointHistory: [],
        classroomContext: { stage: { current: 'teaching' } },
        lessonPhase: phaseState('transfer', { checksInPhase: 1, totalTurns: 5, phaseTurns: 1 }),
        sessionArtifacts: {},
      },
    })
    mockClaimOperation.mockResolvedValue(claim(session))
    mockTurnSkill.mockResolvedValue({
      success: true,
      internal: { ext: { teachingTurnOutcome: { artifact: {
        reply: '说得对，关键就是先把动作拆成可核对的步骤。',
        analysis: { understanding: 0.9, engagement: 0.8, confusionPoints: [] },
        knowledge: { currentPoint: '汇总动作', points: [{ name: '汇总动作', status: 'mastered', progress: 95 }] },
        control: {},
        pedagogy: { strategies: ['feedback'] },
      } } } },
    })

    // 关键：无 checkpointJudgement（无答案键），passed 只能来自 commit-checkpoint 的 modelDerivedPassed
    const result = await processStudentMessage('sess-1', '就是把汇总动作拆成逐项核对，不靠复制粘贴。', {
      operationClaim: claim(session) as never,
      checkpointId: 'cp-model-ref',
      checkpointSubmission: {},
    })

    expect(result.checkpointResolution).toMatchObject({ passed: true, judgedBy: 'model-reference' })
    const committed = committedAt(0).teachingState as Record<string, unknown> & {
      checkpointHistory?: Array<Record<string, unknown>>;
      lessonPhase?: { phasePassed?: boolean; passedPhases?: string[] };
    }
    // 判分与历史同源：passed=true 落 checkpointHistory
    expect(committed.checkpointHistory?.[0]).toMatchObject({ checkpointId: 'cp-model-ref', passed: true, judgedBy: 'model-reference' })
    // 旧实现：传给 settle 的 verdictPassed = checkpointJudgement?.passed === true → 恒 false → phasePassed 永不置位
    expect(committed.lessonPhase?.phasePassed).toBe(true)
    expect(committed.lessonPhase?.passedPhases).toContain('transfer')
  })

  it('P0-6：同题延迟到顶 2 次 → 引擎 completionReady=true 且 completionGateRelease=same-question-cap 落 teachingState；evaluateSessionClosable 含 pendingCheckpoint 也同源通过', async () => {
    const pending = {
      id: 'cp-late',
      title: '理解检查',
      type: 'short_answer' as const,
      question: '为什么先算括号里的？',
      expectedKeywords: ['括号|优先'],
    }
    const summary = '这节课的主线是糖酵解、柠檬酸循环和氧化磷酸化，我用自己的话讲清了场所和产物。'
    const session = sessionRecord({
      messages: [
        ...MESSAGES_WITH_ANALYSIS,
        { role: 'assistant', content: '最后把这三段用一句话串起来。', timestamp: new Date().toISOString(), analysis: { understanding: 0.8, engagement: 0.7 } },
      ],
      teachingState: {
        pendingCheckpoint: pending,
        checkpointHistory: [],
        classroomContext: { stage: { current: 'teaching' } },
        lessonPhase: phaseState('close', { phaseTurns: 1, totalTurns: 8 }),
        completionDeferrals: 3,
        completionDeferralQuestion: pending.question,
        completionDeferralQuestionCount: 2,
        awaitingLearnerResponse: true,
        sessionArtifacts: {},
      },
    })
    mockClaimOperation.mockResolvedValue(claim(session))
    mockTurnSkill.mockResolvedValue(turnSkillResult('这节课你总结得很完整，先到这儿。', { awaitingLearnerResponse: true }))

    const result = await processStudentMessage('sess-1', summary, {
      operationClaim: claim(session) as never,
    })

    const committed = committedAt(0).teachingState as Record<string, unknown>
    // 完成信号已放行（旧实现 completionCandidate=false 且无 release 键）
    expect(committed.completionCandidate).toBe(true)
    expect(committed.completionGateRelease).toBe('same-question-cap')
    expect(committed.completionCandidate).toBe(true)
    // 旧实现：这里只有 completionDeferrals/completionCapGraceUsed 门槛；3 次同题放行不被认账 → 409 FINALIZATION_PENDING_CHECKPOINT
    const decision = evaluateSessionClosable({
      messages: committedAt(0).messages as Array<{ role?: string; content?: string }>,
      teachingState: committed,
    })
    expect(decision).toEqual({ closable: true })
    // 反例：没有 release（只把 deferral 计数改小）仍按 pendingCheckpoint 拦 409
    expect(evaluateSessionClosable({
      messages: committedAt(0).messages as Array<{ role?: string; content?: string }>,
      teachingState: { ...committed, completionGateRelease: undefined },
    }).code).toBe('FINALIZATION_PENDING_CHECKPOINT')
  })

  it('P1-7：终检失败次数耗尽（第 2 张也失败）+ 契约已达成 → 引擎 completionReady=true（不再 exitTicketBlocked），report.met 与 finalize 契约门同源', async () => {
    const kcName = '识别糖酵解场所'
    const contract: LessonContract = {
      version: 1,
      coreKcs: [{ kcId: 'kc-1', name: kcName }],
      minIndependentEvidence: 1,
      minTurns: 3,
      timeBudgetMin: null,
      branchBudgets: { examplePerKc: 1, deeperTurns: 3, prerequisitePatches: 1, offTopicInClassTurns: 1 },
    }
    const failedTicket = (sequence: number) => ({
      id: `et-${sequence}`,
      question: `终检题 ${sequence}：缺氧时为什么还能产生少量 ATP？`,
      type: 'short_answer' as const,
      expectedKeywords: ['糖酵解'],
      conceptName: kcName,
      askedAt: '2026-12-15T00:00:00.000Z',
      status: 'failed' as const,
      attempts: 1,
      sequence,
      judgedBy: 'code' as const,
      passed: false,
      answeredAt: '2026-12-15T00:01:00.000Z',
    })
    const summary = '这节课的主线是糖酵解，我用自己的话讲清了它在细胞质基质里发生以及为什么缺氧也能少量供能。'
    const session = sessionRecord({
      messages: [
        ...MESSAGES_WITH_ANALYSIS,
        { role: 'assistant', content: '最后把这条主线用一句话串起来。', timestamp: new Date().toISOString(), analysis: { understanding: 0.85, engagement: 0.7 } },
      ],
      teachingState: {
        checkpointHistory: [{
          checkpointId: 'cp-1', question: '糖酵解发生在哪里？', passed: true, judgedBy: 'code', attempts: 1,
          conceptName: kcName, answeredAt: '2026-12-15T00:00:00.000Z',
        }],
        classroomContext: { stage: { current: 'teaching' } },
        lessonPhase: phaseState('close', { phaseTurns: 1, totalTurns: 8 }),
        sessionArtifacts: {
          lessonContract: contract,
          exitTicket: failedTicket(2),
          exitTicketHistory: [failedTicket(1), failedTicket(2)],
        },
      },
    })
    mockClaimOperation.mockResolvedValue(claim(session))
    mockTurnSkill.mockResolvedValue(turnSkillResult('这节课的重点已经收齐，缺氧时糖酵解仍能供给少量 ATP。', {}))

    const result = await processStudentMessage('sess-1', summary, {
      operationClaim: claim(session) as never,
    })

    // 旧实现：attempts>=MAX 的 else 分支把 exitTicketBlocked 置 true → completionReady 永远 false
    const committed = committedAt(0).teachingState as Record<string, unknown> & {
      completionCandidate?: boolean;
      sessionArtifacts?: { lessonReport?: { met?: boolean; exitTicket?: { sequence?: number; passed?: boolean } }; exitTicket?: { status?: string; sequence?: number } };
    }
    expect(committed.completionCandidate).toBe(true)
    // report 与 finalize 契约门同源：终检耗尽 + evaluation.met → report.met=true
    expect(committed.sessionArtifacts?.lessonReport?.met).toBe(true)
    expect(committed.sessionArtifacts?.lessonReport?.exitTicket).toMatchObject({ passed: false, sequence: 2 })
    expect(committed.sessionArtifacts?.exitTicket).toMatchObject({ status: 'failed', sequence: 2 })
  })

  it('P1-7 修订：过载降级后 close 不再升 full；报告 / 引擎完成门 / 契约 gate 同源按过载放宽 met', async () => {
    const contract: LessonContract = {
      version: 1,
      coreKcs: [
        { kcId: 'kc-1', name: '识别糖酵解场所' },
        { kcId: 'kc-2', name: '识别柠檬酸循环场所' },
      ],
      minIndependentEvidence: 2,
      minTurns: 3,
      timeBudgetMin: null,
      branchBudgets: { examplePerKc: 1, deeperTurns: 3, prerequisitePatches: 1, offTopicInClassTurns: 1 },
    }
    const summary = '这节课我用自己的话讲清了糖酵解和柠檬酸循环两条主线，以及它们各自的场所。'
    const session = sessionRecord({
      messages: [
        ...MESSAGES_WITH_ANALYSIS,
        { role: 'assistant', content: '最后把这两条主线用一句话串起来。', timestamp: new Date().toISOString(), analysis: { understanding: 0.85, engagement: 0.7 } },
      ],
      teachingState: {
        checkpointHistory: [{
          checkpointId: 'cp-1', question: '糖酵解发生在哪里？', passed: true, judgedBy: 'code', attempts: 1,
          conceptName: '识别糖酵解场所', answeredAt: '2026-12-16T00:00:00.000Z',
        }],
        classroomContext: { stage: { current: 'teaching' } },
        // 系统此前已判定过载：full → compact。此时只有 1/2 独立证据，原始 evaluation.met=false。
        lessonPhase: phaseState('close', {
          profile: 'compact', phaseTurns: 1, totalTurns: 8, checksInPhase: 1,
          overloadDowngraded: true, contractRepairUsed: false, passedPhases: ['transfer'],
        }),
        sessionArtifacts: { lessonContract: contract },
      },
    })
    mockClaimOperation.mockResolvedValue(claim(session))
    mockTurnSkill.mockResolvedValue(turnSkillResult('好，这一节就收在这里。', {}))

    await processStudentMessage('sess-1', summary, {
      operationClaim: claim(session) as never,
    })

    const committed = committedAt(0).teachingState as Record<string, unknown> & {
      completionCandidate?: boolean;
      lessonPhase?: { phase?: string; profile?: string; overloadDowngraded?: boolean; contractRepairUsed?: boolean };
      sessionArtifacts?: {
        lessonReport?: { met?: boolean; overloadDowngraded?: boolean; relaxedByOverload?: boolean; effectiveRequiredIndependent?: number; independentCount?: number; requiredIndependent?: number };
        exitTicket?: unknown;
      };
    }
    // 旧实现：contractBlocked=true → 完成信号被拦，并触发课末终检；过载降级被原始硬契约抵销。
    expect(committed.completionCandidate).toBe(true)
    expect(committed.lessonPhase).toMatchObject({ phase: 'close', profile: 'compact', overloadDowngraded: true, contractRepairUsed: false })
    expect(committed.sessionArtifacts?.lessonReport).toMatchObject({
      met: true, overloadDowngraded: true, relaxedByOverload: true, effectiveRequiredIndependent: 1,
      independentCount: 1, requiredIndependent: 2,
    })
    // 契约已按过载合法放宽，不再为补证强发课末终检（避免继续加负荷/失败后再被拉回补证）。
    expect(committed.sessionArtifacts?.exitTicket ?? null).toBeNull()
    // finalize 用的共享门同源认账：enforced 仍为真，但过载放宽后 met=true。
    expect(evaluateLessonContractGate(committed)).toMatchObject({ enforced: true, met: true })
  })

  it('P1-7 复核：过载 + 0 独立证据 → 不放宽；completionCandidate=false、report met=false、gate 仍拦（终检也不强发）', async () => {
    const contract: LessonContract = {
      version: 1,
      coreKcs: [
        { kcId: 'kc-1', name: '识别糖酵解场所' },
        { kcId: 'kc-2', name: '识别柠檬酸循环场所' },
      ],
      minIndependentEvidence: 2,
      minTurns: 3,
      timeBudgetMin: null,
      branchBudgets: { examplePerKc: 1, deeperTurns: 3, prerequisitePatches: 1, offTopicInClassTurns: 1 },
    }
    const summary = '这节课我用自己的话讲清了糖酵解和柠檬酸循环两条主线，以及它们各自的场所。'
    const session = sessionRecord({
      messages: [
        ...MESSAGES_WITH_ANALYSIS,
        { role: 'assistant', content: '最后把这两条主线用一句话串起来。', timestamp: new Date().toISOString(), analysis: { understanding: 0.85, engagement: 0.7 } },
      ],
      teachingState: {
        checkpointHistory: [], // 0 独立证据 → 过载也不能 met
        classroomContext: { stage: { current: 'teaching' } },
        lessonPhase: phaseState('close', {
          profile: 'compact', phaseTurns: 1, totalTurns: 8, checksInPhase: 1,
          overloadDowngraded: true, contractRepairUsed: false, passedPhases: ['transfer'],
        }),
        sessionArtifacts: { lessonContract: contract },
      },
    })
    mockClaimOperation.mockResolvedValue(claim(session))
    mockTurnSkill.mockResolvedValue(turnSkillResult('好，这一节就收在这里。', {}))

    await processStudentMessage('sess-1', summary, { operationClaim: claim(session) as never })

    const committed = committedAt(0).teachingState as Record<string, unknown> & {
      completionCandidate?: boolean;
      sessionArtifacts?: {
        lessonReport?: { met?: boolean; overloadDowngraded?: boolean; relaxedByOverload?: boolean; effectiveRequiredIndependent?: number; independentCount?: number; requiredIndependent?: number };
        exitTicket?: unknown;
      };
    }
    expect(committed.completionCandidate).toBe(false)
    expect(committed.sessionArtifacts?.lessonReport).toMatchObject({
      met: false, overloadDowngraded: true, effectiveRequiredIndependent: 1,
      independentCount: 0, requiredIndependent: 2,
    })
    expect(committed.sessionArtifacts?.lessonReport?.relaxedByOverload).not.toBe(true)
    // 过载下不强制发终检，但 0 证据仍被原始完成门拦住
    expect(committed.sessionArtifacts?.exitTicket ?? null).toBeNull()
    expect(evaluateLessonContractGate(committed)).toMatchObject({ enforced: true, met: false })
  })

  it('P0-6：全会话绝对上限（6 次 + 宽限已用）→ completionGateRelease=absolute-cap 落库，evaluateSessionClosable 含 pendingCheckpoint 同源通过', async () => {
    const pending = {
      id: 'cp-late-abs',
      title: '理解检查',
      type: 'short_answer' as const,
      question: '为什么先算括号里的？',
      expectedKeywords: ['括号|优先'],
    }
    const summary = '这节课的主线是糖酵解、柠檬酸循环和氧化磷酸化，我用自己的话讲清了场所和产物。'
    const session = sessionRecord({
      messages: [
        ...MESSAGES_WITH_ANALYSIS,
        { role: 'assistant', content: '最后把这三段用一句话串起来。', timestamp: new Date().toISOString(), analysis: { understanding: 0.8, engagement: 0.7 } },
      ],
      teachingState: {
        pendingCheckpoint: pending,
        checkpointHistory: [],
        classroomContext: { stage: { current: 'teaching' } },
        lessonPhase: phaseState('close', { phaseTurns: 1, totalTurns: 8 }),
        completionDeferrals: 6,
        completionCapGraceUsed: true,
        completionDeferralQuestion: pending.question,
        completionDeferralQuestionCount: 0,
        awaitingLearnerResponse: true,
        sessionArtifacts: {},
      },
    })
    mockClaimOperation.mockResolvedValue(claim(session))
    mockTurnSkill.mockResolvedValue(turnSkillResult('这节课你总结得很完整，先到这儿。', { awaitingLearnerResponse: true }))

    await processStudentMessage('sess-1', summary, { operationClaim: claim(session) as never })

    const committed = committedAt(0).teachingState as Record<string, unknown>
    expect(committed.completionCandidate).toBe(true)
    expect(committed.completionGateRelease).toBe('absolute-cap')
    expect(evaluateSessionClosable({
      messages: committedAt(0).messages as Array<{ role?: string; content?: string }>,
      teachingState: committed,
    })).toEqual({ closable: true })
  })

  it('P0-6：收尾循环打断（连续 3 轮收尾 + 学员无新问题）→ closureLoopBreakReleased + completionGateRelease=forced-loop-break，收束入口同源放行末问待答', async () => {
    const session = sessionRecord({
      messages: [
        ...MESSAGES_WITH_ANALYSIS,
        { role: 'assistant', content: '这节课就到这里。', timestamp: new Date().toISOString(), analysis: { understanding: 0.8, engagement: 0.7 } },
      ],
      teachingState: {
        checkpointHistory: [],
        classroomContext: { stage: { current: 'teaching' } },
        lessonPhase: phaseState('close', { phaseTurns: 0, totalTurns: 8 }),
        closureRepeatStreak: 2,
        awaitingLearnerResponse: true,
        sessionArtifacts: { completionTargets: ['汇总动作'] },
      },
    })
    mockClaimOperation.mockResolvedValue(claim(session))
    mockTurnSkill.mockResolvedValue(turnSkillResult('今天就到这儿，回去把这套拆解方法练一遍。', { isCompletionCandidate: true, awaitingLearnerResponse: true }))

    await processStudentMessage('sess-1', '好的，我回去练。', { operationClaim: claim(session) as never })

    const committed = committedAt(0).teachingState as Record<string, unknown>
    expect(committed.completionCandidate).toBe(true)
    expect(committed.closureLoopBreakReleased).toBe(true)
    expect(committed.completionGateRelease).toBe('forced-loop-break')
    // 末条 assistant 声明仍在等作答 → 旧口径会 409 FINALIZATION_OPEN_QUESTION；loop-break 释放后同源放行
    expect(evaluateSessionClosable({
      messages: committedAt(0).messages as Array<{ role?: string; content?: string }>,
      teachingState: committed,
    })).toEqual({ closable: true })
  })
})
