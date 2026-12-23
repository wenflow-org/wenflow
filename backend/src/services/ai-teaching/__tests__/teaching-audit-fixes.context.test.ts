/**
 * P0-6(c)：阶段协议下 resolveTurnPhaseAndContract 必须保留 contractGapDirective。
 * 旧实现 `if (phaseView) { context.branchDirective = buildBranchDirective(...) }` 直接丢掉缺口指令；
 * 修好后：检查阶段注入完整「本轮必须出题」指令，非检查阶段只保留缺口提醒（不与阶段指令打架）。
 */
const mockPrepareTurnBoardContext = jest.fn()

jest.mock('../teaching-turn-engine.visuals', () => ({
  prepareTurnBoardContext: (...args: unknown[]) => mockPrepareTurnBoardContext(...args),
  boardPresenceBeforeTurn: () => false,
}))
jest.mock('../../plugins/plugin-states.service', () => ({
  isPluginEnabledSync: () => true,
}))
jest.mock('../teaching-checkpoint', () => {
  const actual = jest.requireActual('../teaching-checkpoint')
  return {
    ...actual,
    // 契约缺口轮让位：这里直接给 null，避免探针读 DB；重点是 branchDirective 是否保留
    resolveAnchorProbeTarget: async () => null,
  }
})

import { resolveTurnPhaseAndContract } from '../teaching-turn-engine.context'
import { normalizeBranchState, type LessonContract, type LessonEvidence, type LessonReport } from '../lesson-contract'

const KCS = [
  { kcId: 'kc-1', name: '识别糖酵解场所' },
  { kcId: 'kc-2', name: '识别柠檬酸循环场所' },
  { kcId: 'kc-3', name: '识别氧化磷酸化场所' },
]
const EVIDENCE: LessonEvidence = {
  evidenceId: 'checkpoint:kc-1', kcId: 'kc-1', kcName: KCS[0].name, kind: 'checkpoint', source: 'code',
  firstAttempt: true, attempts: 1, independent: true, correct: true, at: '2026-12-15T00:00:00.000Z', turn: 2,
}

function contract(): LessonContract {
  return {
    version: 1,
    coreKcs: KCS,
    minIndependentEvidence: 2,
    minTurns: 3,
    timeBudgetMin: null,
    branchBudgets: { examplePerKc: 1, deeperTurns: 3, prerequisitePatches: 1, offTopicInClassTurns: 1 },
  }
}

function previousReport(): LessonReport {
  return {
    met: false,
    coveredKcs: [KCS[0].name],
    missingKcs: [KCS[1].name],
    independentKcs: [KCS[0].name],
    independentCount: 1,
    requiredIndependent: 2,
    softCoveredKcs: [],
    reasons: ['还没掌握：识别柠檬酸循环场所'],
    generatedAt: '2026-12-15T00:00:00.000Z',
    teachingTurns: 8,
    evidence: [EVIDENCE],
    branch: { active: null, patchesUsed: 0, offTopicTurns: 0, examplesUsed: 0 },
    parkingLot: [],
  }
}

function buildCtx(emitCheckpoint: boolean): Record<string, unknown> {
  const phase = emitCheckpoint ? 'transfer' : 'close'
  return {
    sessionId: 'sess-ctx',
    session: { id: 'sess-ctx', userId: 'user-1', taskId: 'task-1', revision: 2, messages: [] },
    message: '继续讲讲',
    options: { kind: 'message' },
    context: { learnerProjection: null, anchorMasteredLastSeenAt: null, taskTitle: '细胞呼吸', branchDirective: 'OLD-DIRECTIVE' },
    updatedMessages: [],
    previousTeachingState: { lessonPhase: { phase } },
    sessionArtifacts: {},
    lessonContract: contract(),
    previousLessonReport: previousReport(),
    previousBranchState: normalizeBranchState(undefined),
    isResumeContinue: false,
    effectiveInitialKnowledgeState: [],
    frozenKnowledgeState: [],
    previousClassroomStage: null,
    turnMemoryWarmup: null,
    supplementPromotion: undefined,
    lessonPhaseEnabled: true,
    predictionReady: Promise.resolve(),
    submittedCheckpoint: null,
    exitTicketTurn: { graded: false },
    exitTicketState: null,
    exitTicketHistory: [],
    independentGapKcs: [KCS[1].name, KCS[2].name],
    precheckPending: null,
    __emitCheckpoint: emitCheckpoint,
    __phaseView: {
      state: { phase, profile: 'full', phaseTurns: 2, totalTurns: 8, segments: [] },
      emitCheckpoint,
      checkKind: emitCheckpoint ? 'transfer' : null,
      targetKc: emitCheckpoint ? KCS[1].name : null,
      gapKcs: [KCS[1].name, KCS[2].name],
      untaughtKcs: [],
      revealLevel: 3,
      boardReveal: 'full',
      completionDue: false,
      directive: '阶段指令',
    },
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockPrepareTurnBoardContext.mockImplementation(async (ctx: Record<string, unknown>) => {
    const phase = String((ctx.previousTeachingState as { lessonPhase?: { phase?: string } })?.lessonPhase?.phase || 'close');
    const emitCheckpoint = phase === 'transfer';
    const phaseView = {
      state: { phase, profile: 'full', phaseTurns: 2, totalTurns: 8, segments: [] },
      emitCheckpoint,
      checkKind: emitCheckpoint ? 'transfer' : null,
      targetKc: emitCheckpoint ? KCS[1].name : null,
      gapKcs: [KCS[1].name, KCS[2].name],
      untaughtKcs: [],
      revealLevel: 3,
      boardReveal: 'full',
      completionDue: false,
      directive: '阶段指令',
    };
    Object.assign(ctx, {
      boardDesignFailures: 0,
      boardDesignAttempts: 0,
      phaseView,
      phaseState: null,
      storedBoard: null,
      taskChanged: false,
      boardLessonPlan: null,
      previousCheckpointRows: [],
      previousTeachingAssistantCount: 8,
      visualOpportunity: null,
      taughtSoFar: '糖酵解在细胞质基质，柠檬酸循环在线粒体基质，氧化磷酸化在线粒体内膜。',
      isFirstTurnOfTask: false,
      boardViewForTurn: null,
      endIntent: { isEndIntent: false },
      precheck: null,
      promptPrecheck: null,
      board: null,
      boardForTurn: null,
    })
  })
})

describe('P0-6(c) 阶段协议保留 contractGapDirective', () => {
  it('检查阶段（emitCheckpoint=true）：branchDirective 保留完整缺口指令并包含「本轮必须出考点」', async () => {
    const ctx = buildCtx(true)
    await resolveTurnPhaseAndContract(ctx as unknown as Parameters<typeof resolveTurnPhaseAndContract>[0])
    const directive = String((ctx.context as Record<string, unknown>).branchDirective || '')
    expect(directive).toContain('本课契约还缺证据的 KC：识别柠檬酸循环场所')
    expect(directive).toContain('独立证据不足（1/2）')
    expect(directive).toContain('本轮必须')
    expect(directive).toContain('不要继续收尾')
    expect(directive).not.toBe('OLD-DIRECTIVE')
  })

  it('非检查阶段（emitCheckpoint=false）：不丢缺口提醒，但不硬塞「本轮必须出题」（旧实现整段指令为 null）', async () => {
    const ctx = buildCtx(false)
    await resolveTurnPhaseAndContract(ctx as unknown as Parameters<typeof resolveTurnPhaseAndContract>[0])
    const directive = String((ctx.context as Record<string, unknown>).branchDirective || '')
    expect(directive).toContain('本课契约还缺证据的 KC：识别柠檬酸循环场所')
    expect(directive).toContain('独立证据不足（1/2）')
    expect(directive).toContain('按本轮阶段指令推进')
    expect(directive).not.toContain('本轮必须')
    expect(directive).not.toBe('OLD-DIRECTIVE')
  })
})
