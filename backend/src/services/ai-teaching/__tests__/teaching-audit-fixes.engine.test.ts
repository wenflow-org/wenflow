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
const mockResolveTeachingPrecheckForTurn = jest.fn()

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
  auxSkillDefinitionMap: { 'teaching-exit-ticket': { name: 'teaching-exit-ticket' } },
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
  rerouteMisconceptionConceptKey: (key: string) => key,
}))
/* 测试不得依赖本机是否配置了判定模型网关：CI 没有 judge 配置（precheck=null），
   本地有配置时会真的调模型（P0-6 的 endIntent 此前只在本地碰巧为 true）。
   默认返回 null，需要意图门的用例在用例内显式注入判定。 */
jest.mock('../teaching-precheck.service', () => {
  const actual = jest.requireActual('../teaching-precheck.service')
  return {
    ...actual,
    resolveTeachingPrecheckForTurn: (...args: unknown[]) => mockResolveTeachingPrecheckForTurn(...args),
  }
})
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

// 真实 processStudentMessage 链路的用例每条约 2–4s；10s 默认上限在 CI/并跑时偶发超时。
jest.setTimeout(30000);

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
  mockResolveTeachingPrecheckForTurn.mockResolvedValue(null);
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

  it('提前收束防护：close 阶段本轮老师仍 awaiting 回答 → 先压一轮，不挂收束卡', async () => {
    const summary = '这节课我最大的收获是：先看哪一句回应把对方点着，再看人被情绪占住时为什么听不进道理；我还会用侄子写作业和老师点名两个例子来判断。'
    const session = sessionRecord({
      messages: MESSAGES_WITH_ANALYSIS,
      teachingState: {
        pendingCheckpoint: null,
        checkpointHistory: [],
        classroomContext: { stage: { current: 'teaching' } },
        // phaseTurns=3 → completionDue=true；本轮老师仍 awaiting → 结构 hold 应挡住收束卡
        lessonPhase: phaseState('close', { phaseTurns: 3, totalTurns: 10 }),
        awaitingLearnerResponse: false,
        sessionArtifacts: {},
      },
    })
    mockClaimOperation.mockResolvedValue(claim(session))
    mockTurnSkill.mockResolvedValue(turnSkillResult('下面这道题帮你把这一步再走一遍：老师先做哪一步，最可能让这场对话往下走？', { awaitingLearnerResponse: true }))

    await processStudentMessage('sess-1', summary, { operationClaim: claim(session) as never })

    const committed = committedAt(0).teachingState as Record<string, unknown> & {
      completionCandidate?: boolean
      closureProposal?: unknown
      awaitingLearnerResponse?: boolean
    }
    // 老师本轮回复确实在等学员回答；不能同时把「这一节可以结了」挂出来。
    expect(committed.awaitingLearnerResponse).toBe(true)
    expect(committed.completionCandidate).toBe(false)
    expect(committed.closureProposal ?? null).toBeNull()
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
        lessonPhase: phaseState('close', { phaseTurns: 3, totalTurns: 10 }),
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
          profile: 'compact', phaseTurns: 3, totalTurns: 10, checksInPhase: 1,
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

  it('P1-7 复核（2026-12-22 同源硬门）：过载 + 0 独立证据 → met 仍 false，与 finalize 409 硬门同源拦截 completionCandidate 与收束卡（终检仍不强发）', async () => {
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
          profile: 'compact', phaseTurns: 3, totalTurns: 10, checksInPhase: 1,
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
      closureProposal?: unknown;
      sessionArtifacts?: {
        lessonReport?: { met?: boolean; overloadDowngraded?: boolean; relaxedByOverload?: boolean; effectiveRequiredIndependent?: number; independentCount?: number; requiredIndependent?: number };
        exitTicket?: unknown;
      };
    }
    // 2026-12-22 恢复 finalize 409 LESSON_CONTRACT_NOT_MET 硬门后，引擎与收束卡同源拦截，避免蓝卡「这一节可以结了」与黄条缺口卡打架。
    expect(committed.completionCandidate).toBe(false)
    expect(committed.closureProposal ?? null).toBeNull()
    expect(committed.sessionArtifacts?.lessonReport).toMatchObject({
      met: false, overloadDowngraded: true, effectiveRequiredIndependent: 1,
      independentCount: 0, requiredIndependent: 2,
    })
    expect(committed.sessionArtifacts?.lessonReport?.relaxedByOverload).not.toBe(true)
    // 过载下仍不强制发终检。
    expect(committed.sessionArtifacts?.exitTicket ?? null).toBeNull()
    expect(evaluateLessonContractGate(committed)).toMatchObject({ enforced: true, met: false })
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
    // 学员已明确表示回去练（结束本课）：显式注入意图门判定，不依赖本机 judge 网关。
    mockResolveTeachingPrecheckForTurn.mockResolvedValue({ endLessonRequest: true, endLessonConfidence: 0.99 })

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

  it('R19：close 到 cap+1 放行完成时，末轮不再同时抛出待答新问题（正文剪掉追问 + awaiting 归零）', async () => {
    const session = sessionRecord({
      messages: [
        ...MESSAGES_WITH_ANALYSIS,
        { role: 'assistant', content: '你把分段相加这一步对上了。', timestamp: new Date().toISOString(), analysis: { understanding: 0.85, engagement: 0.7 } },
      ],
      teachingState: {
        pendingCheckpoint: null,
        checkpointHistory: [],
        classroomContext: { stage: { current: 'teaching' } },
        // dialogue 收束第 4 轮（cap+1）：completionHold 的 liveness 放行点；旧行为会把收束卡和这一问同屏。
        lessonPhase: phaseState('close', { profile: 'dialogue', phaseTurns: 4, totalTurns: 10, segment: 1, segments: [SEGMENTS[0]] }),
        awaitingLearnerResponse: true,
        sessionArtifacts: {},
      },
    })
    mockClaimOperation.mockResolvedValue(claim(session))
    mockTurnSkill.mockResolvedValue(turnSkillResult(
      '你这一步把总耗时拆成分段相加，抓得很稳。\n\n顺着这个，假如朋友看到 Initial connection 加 SSL 有 80 多毫秒，你会怎么回他？说说你的依据。',
      { isCompletionCandidate: false, awaitingLearnerResponse: true },
    ))

    await processStudentMessage('sess-1', '因为我先把每段耗时逐项相加对账。', { operationClaim: claim(session) as never })

    const committed = committedAt(0)
    const state = committed.teachingState as Record<string, unknown>
    const lastAssistant = [...committed.messages].reverse().find((message) => message.role === 'assistant')
    expect(state.completionCandidate).toBe(true)
    expect(state.closureProposal).toBeTruthy()
    expect(state.awaitingLearnerResponse).toBe(false)
    expect(String(lastAssistant?.content || '')).toContain('抓得很稳')
    expect(String(lastAssistant?.content || '')).not.toContain('说说你的依据')
    expect(String(lastAssistant?.content || '')).not.toContain('你会怎么回他')
  })
})

describe('三课型结课 & 终检矩阵（full / compact / dialogue，真实 processStudentMessage）', () => {
  const kcName = '识别糖酵解场所';
  const contract: LessonContract = {
    version: 1,
    coreKcs: [{ kcId: 'kc-1', name: kcName }],
    minIndependentEvidence: 1,
    minTurns: 3,
    timeBudgetMin: null,
    branchBudgets: { examplePerKc: 1, deeperTurns: 3, prerequisitePatches: 1, offTopicInClassTurns: 1 },
  };
  const summary = '这节课的主线是糖酵解，我用自己的话讲清了它在细胞质基质里发生以及为什么缺氧也能少量供能。';

  it.each(['full', 'compact', 'dialogue'] as const)('%s：只有非 dialogue 在收束时发课末终检；dialogue 直接收束', async (profile) => {
    mockTurnSkill.mockReset();
    mockTurnSkill.mockImplementation((definition: { name?: string } | null) => {
      if (definition?.name === 'teaching-exit-ticket') {
        return {
          success: true,
          output: {
            question: '缺氧条件下，糖酵解还能少量供能的关键原因是什么？',
            type: 'short_answer',
            expectedKeywords: ['糖酵解|无氧'],
            conceptName: kcName,
          },
        };
      }
      return turnSkillResult('这节课的重点已经收齐，缺氧时糖酵解仍能供给少量 ATP。', {});
    });

    const session = sessionRecord({
      messages: [
        ...MESSAGES_WITH_ANALYSIS,
        { role: 'assistant', content: '最后把这条主线用一句话串起来。', timestamp: new Date().toISOString(), analysis: { understanding: 0.85, engagement: 0.7 } },
      ],
      teachingState: {
        pendingCheckpoint: null,
        checkpointHistory: [{
          checkpointId: 'cp-1', question: '糖酵解发生在哪里？', passed: true, judgedBy: 'code', attempts: 1,
          conceptName: kcName, answeredAt: '2026-12-15T00:00:00.000Z',
        }],
        classroomContext: { stage: { current: 'teaching' } },
        lessonPhase: phaseState('close', {
          profile,
          phaseTurns: 3,
          totalTurns: 10,
          segments: profile === 'compact' ? [SEGMENTS[0]] : SEGMENTS,
          ...(profile === 'full' ? { passedPhases: ['integrate', 'transfer', 'audit'], checksInPhase: 3 }
            : profile === 'compact' ? { passedPhases: ['transfer'], checksInPhase: 1 } : {}),
        }),
        awaitingLearnerResponse: false,
        sessionArtifacts: { lessonContract: contract },
      },
    });
    mockClaimOperation.mockResolvedValue(claim(session));

    await processStudentMessage('sess-1', summary, { operationClaim: claim(session) as never });

    const committed = committedAt(0).teachingState as Record<string, unknown> & {
      completionCandidate?: boolean;
      closureProposal?: unknown;
      sessionArtifacts?: { exitTicket?: { status?: string; conceptName?: string } | null; lessonReport?: { met?: boolean } };
    };
    const ticketCalls = mockTurnSkill.mock.calls.filter(([definition]) => (definition as { name?: string } | null)?.name === 'teaching-exit-ticket');

    if (profile === 'dialogue') {
      // 认知对话：不出检查点，也不强发课末终检；contract 已 met → 直接 completionCandidate + 收束卡
      expect(ticketCalls).toHaveLength(0);
      expect(committed.sessionArtifacts?.exitTicket ?? null).toBeNull();
      expect(committed.completionCandidate).toBe(true);
      expect(committed.closureProposal).toBeTruthy();
      expect(committed.sessionArtifacts?.lessonReport?.met).toBe(true);
    } else {
      // exam/full 与 compact：收束时先生成课末终检（pending），本轮不完成、不挂收束卡
      expect(ticketCalls).toHaveLength(1);
      expect(committed.sessionArtifacts?.exitTicket).toMatchObject({ status: 'pending', conceptName: kcName });
      expect(committed.completionCandidate).toBe(false);
      expect(committed.closureProposal ?? null).toBeNull();
      expect(committed.sessionArtifacts?.lessonReport?.met).not.toBe(true);
    }
  });

  it('2026-12-26 实测复现：compact 课检查点重答通过（attempts=2）不提前写 mastered/100；终检独立通过后（即使契约带 requireDepthCheck:true）晋升 mastered/100 而非反降 learning/79', async () => {
    const compactContract: LessonContract = {
      ...contract,
      requireDepthCheck: true,
    };

    // 阶段 1：检查点第 2 次重答通过（attempts=2, independent=false）
    mockTurnSkill.mockReset();
    mockTurnSkill.mockResolvedValue({
      success: true,
      internal: { ext: { teachingTurnOutcome: { artifact: {
        reply: '这次选对了！我们再巩固一下场景迁移。',
        analysis: { understanding: 0.9, engagement: 0.8, confusionPoints: [] },
        knowledge: { currentPoint: kcName, points: [{ name: kcName, status: 'mastered', progress: 95 }] },
        control: {},
        pedagogy: { strategies: ['feedback'] },
      } } } },
    });
    const retryCheckpoint = {
      id: 'cp-retry-1',
      title: '理解检查',
      type: 'single_choice' as const,
      question: '糖酵解发生在哪里？',
      options: [{ id: 'A', text: '线粒体基质' }, { id: 'B', text: '细胞质基质' }],
      correctOptionIds: ['B'],
      conceptName: kcName,
      allowSkip: false,
    };
    const retrySession = sessionRecord({
      messages: MESSAGES_WITH_ANALYSIS,
      knowledgeState: [{ name: kcName, status: 'learning', progress: 40 }],
      teachingState: {
        pendingCheckpoint: retryCheckpoint,
        checkpointHistory: [{
          checkpointId: 'cp-retry-1',
          question: retryCheckpoint.question,
          passed: false,
          judgedBy: 'code',
          attempts: 1,
          conceptName: kcName,
          submittedAt: '2026-12-26T09:49:32.000Z',
        }],
        classroomContext: { stage: { current: 'teaching' } },
        lessonPhase: phaseState('transfer', { profile: 'compact', segments: [SEGMENTS[0]], phaseTurns: 2, totalTurns: 5 }),
        sessionArtifacts: { lessonContract: compactContract },
      },
    });
    mockClaimOperation.mockResolvedValue(claim(retrySession));
    const retryResult = await processStudentMessage('sess-1', 'B', {
      operationClaim: claim(retrySession) as never,
      checkpointId: 'cp-retry-1',
      checkpointSubmission: { selectedOptionIds: ['B'] },
      checkpointJudgement: { passed: true, judgedBy: 'code', detail: '选对 B' },
    });
    const retryCommit = committedAt(0);
    const retryReport = (retryCommit.teachingState as { sessionArtifacts?: { lessonReport?: { met?: boolean; independentKcs?: string[] } } })
      .sessionArtifacts?.lessonReport;
    expect(retryReport?.met).toBe(false);
    expect(retryReport?.independentKcs).toEqual([]);
    // 看板与报告同口径：重答不算独立证据，封顶 learning/79，不能跳 mastered/100
    expect(retryResult.knowledgePoints).toEqual([
      expect.objectContaining({ name: kcName, status: 'learning', progress: 79 }),
    ]);

    // 阶段 2：课末终检独立通过（compact + requireDepthCheck:true）
    mockCommitTurnState.mockClear();
    mockTurnSkill.mockReset();
    mockTurnSkill.mockResolvedValue({
      success: true,
      internal: { ext: { teachingTurnOutcome: { artifact: {
        reply: '独立新情境答得很准，本节目标已达成。',
        analysis: { understanding: 0.95, engagement: 0.9, confusionPoints: [] },
        knowledge: { currentPoint: kcName, points: [{ name: kcName, status: 'learning', progress: 79 }] },
        control: { isCompletionCandidate: true },
        pedagogy: { strategies: ['feedback'] },
      } } } },
    });
    const pendingExitTicket = {
      id: 'et-2',
      question: '换到电商场景，以下哪项对应细胞质基质中的糖酵解阶段？',
      type: 'single_choice' as const,
      options: [{ id: 'A', text: '选项 A（正确）' }, { id: 'B', text: '选项 B' }],
      correctOptionIds: ['A'],
      conceptName: kcName,
      askedAt: '2026-12-26T09:53:00.000Z',
      status: 'pending' as const,
      attempts: 0,
      sequence: 2,
    };
    const exitSession = sessionRecord({
      messages: [
        ...MESSAGES_WITH_ANALYSIS,
        { role: 'assistant', content: pendingExitTicket.question, timestamp: '2026-12-26T09:53:00.000Z', analysis: { understanding: 0.85, engagement: 0.8 } },
      ],
      knowledgeState: [{ name: kcName, status: 'learning', progress: 79 }],
      teachingState: {
        pendingCheckpoint: null,
        checkpointHistory: [
          { checkpointId: 'cp-retry-1', passed: false, judgedBy: 'code', attempts: 1, conceptName: kcName, submittedAt: '2026-12-26T09:49:32.000Z' },
          { checkpointId: 'cp-retry-1', passed: true, judgedBy: 'code', attempts: 2, conceptName: kcName, submittedAt: '2026-12-26T09:50:46.000Z' },
        ],
        classroomContext: { stage: { current: 'teaching' } },
        lessonPhase: phaseState('close', { profile: 'compact', segments: [SEGMENTS[0]], phaseTurns: 2, totalTurns: 8, passedPhases: ['transfer'], checksInPhase: 1 }),
        sessionArtifacts: {
          lessonContract: compactContract,
          exitTicket: pendingExitTicket,
          exitTicketHistory: [pendingExitTicket],
        },
      },
    });
    mockClaimOperation.mockResolvedValue(claim(exitSession));
    const exitResult = await processStudentMessage('sess-1', 'A', {
      operationClaim: claim(exitSession) as never,
    });
    const exitCommit = committedAt(0);
    const exitReport = (exitCommit.teachingState as { sessionArtifacts?: { lessonReport?: { met?: boolean; independentKcs?: string[]; depthCheckMet?: boolean } } })
      .sessionArtifacts?.lessonReport;
    expect(exitReport?.met).toBe(true);
    expect(exitReport?.independentKcs).toEqual([kcName]);
    expect(exitReport?.depthCheckMet).toBe(true);
    // 关键断言：compact 非 dialogue 课终检通过必须晋升 mastered/100，不能被 requireDepthCheck 反降成 learning/79
    expect(exitResult.knowledgePoints).toEqual([
      expect.objectContaining({ name: kcName, status: 'mastered', progress: 100 }),
    ]);
  });

  it('2026-12-27 审计修复：dialogue 课先修支线（patch）回合不消耗主线 KC 首答次数，回到主线独立答对后可正常拿到 independent=true', async () => {
    const kcLabel = '从纪要中区分事实与推断';
    const dialogueContract: LessonContract = {
      ...contract,
      coreKcs: [{ kcId: 'kc-1', name: kcLabel }],
      minIndependentEvidence: 1,
      minTurns: 2,
      requireDepthCheck: true,
    };

    // 第 1 轮：学生提出先修缺口 → 进入 patch 支线，即便模型顺手输出了 hinted 的 conceptMastery 也不得写入 dialogueEvidence
    mockTurnSkill.mockReset();
    mockTurnSkill.mockResolvedValueOnce({
      success: true,
      internal: { ext: { teachingTurnOutcome: { artifact: {
        reply: '先快速补一下：一手来源是原始出处，转述来源是二手摘要。回到主线，你怎么区分下面这两句？',
        analysis: {
          understanding: 0.7,
          engagement: 0.9,
          confusionPoints: [],
          studentNeed: 'prerequisite_gap',
          ktEstimate: {
            conceptMastery: [{
              kcId: 'kc-1',
              conceptKey: kcLabel,
              mastery: 0.8,
              independence: 'hinted',
              evidence: '学生问了什么是一手来源和转述来源',
            }],
          },
        },
        knowledge: { currentPoint: kcLabel, points: [{ name: kcLabel, status: 'learning', progress: 65 }] },
        control: { isCompletionCandidate: false },
        pedagogy: { strategies: ['scaffolding'] },
      } } } },
    });
    const patchSession = sessionRecord({
      messages: MESSAGES_WITH_ANALYSIS,
      knowledgeState: [{ name: kcLabel, status: 'learning', progress: 40 }],
      teachingState: {
        classroomContext: { stage: { current: 'teaching' } },
        lessonPhase: phaseState('build', { profile: 'dialogue', segments: [SEGMENTS[0]], phaseTurns: 1, totalTurns: 3 }),
        sessionArtifacts: { lessonContract: dialogueContract },
      },
    });
    mockClaimOperation.mockResolvedValueOnce(claim(patchSession));
    await processStudentMessage('sess-1', '请先补一下，什么是一手来源和转述来源的区别？', {
      operationClaim: claim(patchSession) as never,
    });
    const patchCommit = committedAt(0);
    const patchDialogueEvidence = (patchCommit.teachingState as { sessionArtifacts?: { dialogueEvidence?: unknown[] } })
      .sessionArtifacts?.dialogueEvidence ?? [];
    expect(patchDialogueEvidence).toHaveLength(0);

    // 第 2 轮：回到主线（answer），学生无提示答对并通过 depthCheck → 正常获得 independent=true 与 met=true
    mockTurnSkill.mockResolvedValueOnce({
      success: true,
      internal: { ext: { teachingTurnOutcome: { artifact: {
        reply: '判断非常准确，连反例边界也识别出来了。',
        analysis: {
          understanding: 0.92,
          engagement: 0.95,
          confusionPoints: [],
          studentNeed: 'answer',
          ktEstimate: {
            conceptMastery: [{
              kcId: 'kc-1',
              conceptKey: kcLabel,
              mastery: 0.92,
              independence: 'unaided',
              evidence: '第一句有原始数据与时间属于可核验事实，第二句“下季度必涨”是无依据推断',
              depthCheck: { passed: true, evidence: '把二手转发截图当成一手证据会误判事实边界' },
            }],
          },
        },
        knowledge: { currentPoint: kcLabel, points: [{ name: kcLabel, status: 'mastered', progress: 92 }] },
        control: { isCompletionCandidate: true },
        pedagogy: { strategies: ['feedback'] },
      } } } },
    });
    const spineSession = sessionRecord({
      messages: MESSAGES_WITH_ANALYSIS,
      knowledgeState: [{ name: kcLabel, status: 'learning', progress: 65 }],
      teachingState: {
        classroomContext: { stage: { current: 'teaching' } },
        lessonPhase: phaseState('close', { profile: 'dialogue', segments: [SEGMENTS[0]], phaseTurns: 2, totalTurns: 5, passedPhases: ['transfer'], checksInPhase: 1 }),
        sessionArtifacts: {
          lessonContract: dialogueContract,
          dialogueEvidence: patchDialogueEvidence,
        },
      },
    });
    mockClaimOperation.mockResolvedValueOnce(claim(spineSession));
    await processStudentMessage('sess-1', '第一句有原始数据和时间属于事实，第二句下季度必涨是推断，二手转发截图不能当一手证据。', {
      operationClaim: claim(spineSession) as never,
    });
    const spineCommit = committedAt(1);
    const spineReport = (spineCommit.teachingState as { sessionArtifacts?: { lessonReport?: { met?: boolean; independentKcs?: string[] } } })
      .sessionArtifacts?.lessonReport;
    expect(spineReport?.met).toBe(true);
    expect(spineReport?.independentKcs).toEqual([kcLabel]);
  });

  it('dialogue + close cap+1 但持久化契约 met=false：不下发收束卡、completionCandidate=false 且保留末尾练习追问', async () => {
    const kcLabel = '单一元素本原无法解释多样与变化';
    const unmetContract: LessonContract = {
      version: 1,
      coreKcs: [{ kcId: 'kc-1', name: kcLabel }],
      minIndependentEvidence: 1,
      minTurns: 3,
      timeBudgetMin: null,
      branchBudgets: { examplePerKc: 1, deeperTurns: 3, prerequisitePatches: 1, offTopicInClassTurns: 1 },
    };
    const trailingPrompt = '再换一种东西试一次：有人主张本原是土，这个说法卡在哪一头？先给判断，再指出卡在哪一步。';
    const session = sessionRecord({
      messages: MESSAGES_WITH_ANALYSIS,
      knowledgeState: [{ name: kcLabel, status: 'learning', progress: 60 }],
      teachingState: {
        pendingCheckpoint: null,
        checkpointHistory: [],
        classroomContext: { stage: { current: 'teaching' } },
        // dialogue close phaseTurns=4 (cap+1): 旧逻辑会绕过未达标契约强制放行收束卡并剪掉末尾追问。
        lessonPhase: phaseState('close', { profile: 'dialogue', phaseTurns: 4, totalTurns: 10, segment: 1, segments: [SEGMENTS[0]] }),
        awaitingLearnerResponse: true,
        sessionArtifacts: { lessonContract: unmetContract },
      },
    });
    mockClaimOperation.mockResolvedValue(claim(session));
    mockTurnSkill.mockResolvedValue(turnSkillResult(
      `这一步你已经抓住卡点。\n\n${trailingPrompt}`,
      { isCompletionCandidate: true, awaitingLearnerResponse: true },
    ));

    const result = await processStudentMessage('sess-1', '不能，会被耗尽。', { operationClaim: claim(session) as never });

    const committed = committedAt(0);
    const state = committed.teachingState as Record<string, unknown>;
    const lastAssistant = [...committed.messages].reverse().find((message) => message.role === 'assistant');
    expect(result.isCompletion).toBe(false);
    expect(result.closureProposal ?? null).toBeNull();
    expect(state.completionCandidate).toBe(false);
    expect(state.closureProposal ?? null).toBeNull();
    expect(String(lastAssistant?.content || '')).toContain('再换一种东西试一次');
  });

  it('dialogue 课此前仅有一条 hinted 记录，后续新情境 unaided 通过（即使无 depthCheck）也记为 attempts=1 / independent=true', async () => {
    const kcLabel = '哲学回答的对错须放在它面对的难题上判';
    const dialogueContract: LessonContract = {
      version: 1,
      coreKcs: [{ kcId: 'kc-1', name: kcLabel }],
      minIndependentEvidence: 1,
      minTurns: 2,
      timeBudgetMin: null,
      branchBudgets: { examplePerKc: 1, deeperTurns: 3, prerequisitePatches: 1, offTopicInClassTurns: 1 },
    };
    mockTurnSkill.mockResolvedValue({
      output: {
        reply: '这一条你抓得很准，确实要先回到他们面对的那道题。',
        analysis: {
          understanding: 0.88,
          engagement: 0.9,
          confusionPoints: [],
          studentNeed: 'answer',
          ktEstimate: {
            conceptMastery: [{
              kcId: 'kc-1',
              conceptKey: kcLabel,
              mastery: 0.88,
              independence: 'unaided',
              evidence: '在当时时代背景下，无定开辟了另一个思考方向，去找更深的问题',
            }],
          },
        },
        knowledge: { currentPoint: kcLabel, points: [{ name: kcLabel, status: 'learning', progress: 80 }] },
        control: { isCompletionCandidate: false },
        pedagogy: { strategies: ['feedback'] },
      },
      success: true,
      internal: { ext: { teachingTurnOutcome: { artifact: {
        reply: '这一条你抓得很准，确实要先回到他们面对的那道题。',
        analysis: {
          understanding: 0.88,
          engagement: 0.9,
          confusionPoints: [],
          studentNeed: 'answer',
          ktEstimate: {
            conceptMastery: [{
              kcId: 'kc-1',
              conceptKey: kcLabel,
              mastery: 0.88,
              independence: 'unaided',
              evidence: '在当时时代背景下，无定开辟了另一个思考方向，去找更深的问题',
            }],
          },
        },
        knowledge: { currentPoint: kcLabel, points: [{ name: kcLabel, status: 'learning', progress: 80 }] },
        control: { isCompletionCandidate: false },
        pedagogy: { strategies: ['feedback'] },
      } } } },
    });
    const session = sessionRecord({
      messages: MESSAGES_WITH_ANALYSIS,
      knowledgeState: [{ name: kcLabel, status: 'learning', progress: 50 }],
      teachingState: {
        classroomContext: { stage: { current: 'teaching' } },
        lessonPhase: phaseState('transfer', { profile: 'dialogue', segments: [SEGMENTS[0]], phaseTurns: 2, totalTurns: 5 }),
        sessionArtifacts: {
          lessonContract: dialogueContract,
          dialogueEvidence: [{
            kcId: 'kc-1',
            kcName: kcLabel,
            evidence: '老师刚才说先看时代背景',
            turn: 1,
            at: '2026-12-20T00:00:00.000Z',
            hinted: true,
          }],
        },
      },
    });
    mockClaimOperation.mockResolvedValue(claim(session));

    await processStudentMessage('sess-1', '在当时时代背景下，无定开辟了另一个思考方向，去找更深的问题而不是横向探索。', {
      operationClaim: claim(session) as never,
    });

    const committed = committedAt(0).teachingState as {
      sessionArtifacts?: { lessonReport?: { met?: boolean; independentKcs?: string[] } };
    };
    expect(committed.sessionArtifacts?.lessonReport?.independentKcs).toEqual([kcLabel]);
    expect(committed.sessionArtifacts?.lessonReport?.met).toBe(true);
  });
});
