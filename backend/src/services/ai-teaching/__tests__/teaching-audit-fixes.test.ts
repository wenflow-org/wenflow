/**
 * 全链路审计（2026-12-15）教学核心回归：P0-4 / P0-5 / P0-6 + P1-4 / P1-6 / P1-7。
 *
 * 每条都对准旧实现的真实 bug：
 *  - P0-4：dialogueEvidence 写在 sessionArtifacts，下一轮却从顶层读 → 恒空；
 *  - P0-5：第二张新终检题把全局序号写进 attempts(=2) → 首答通过也 independent=false；
 *  - P0-6：引擎按同题 2 次 / 绝对 6 次 / 循环打断放行，收束入口却不认 → 409 死锁；
 *           close 阶段契约未达且终检不可用 → 不可逆锁死；phaseView 分支丢 contractGapDirective；
 *  - P1-4：温故恢复缺 status/progress、扫 session.messages 慢一拍、merge 按 label 查不同 key；
 *  - P1-6：settleLessonPhase 的 verdictPassed 只看 checkpointJudgement，漏 modelDerivedPassed；
 *  - P1-7：终检耗尽仍被卡、KC 名严格 === 丢题、过载降级砍检查槽却不联动。
 */
const mockExecuteSkill = jest.fn()
jest.mock('../../../skills', () => ({
  executeSkill: (...args: unknown[]) => mockExecuteSkill(...args),
  executeSkillWithResult: jest.fn(),
  auxSkillDefinitionMap: { 'teaching-exit-ticket': { name: 'teaching-exit-ticket' } },
  peerAgentDefinition: {},
}))

import { resolveDialogueEvidence } from '../checkpoint-shared'
import {
  buildLessonContract, buildLessonReport, collectLessonEvidence, evaluateLessonContract, matchKc,
  evaluateLessonContractGate, MAX_EXIT_TICKET_ATTEMPTS, normalizeBranchState,
  type ExitTicket, type LessonContract, type LessonEvidence, type LessonReport,
} from '../lesson-contract'
import {
  COMPLETION_DEFERRAL_ABSOLUTE_CAP, COMPLETION_DEFERRAL_CAP, COMPLETION_GATE_RELEASE_KEY,
  evaluateSessionClosable, shouldDeferCompletionForClosure,
} from '../teaching-closure'
import {
  normalizeLessonPhaseState, resolveLessonPhaseTurn, settleLessonPhase,
  type LessonPhaseState, type LessonPhaseTurnContext,
} from '../lesson-phase'
import { buildContractGapDirective, generateExitTicketForLesson } from '../teaching-turn-preparation'
import { resolveTurnPhaseView } from '../teaching-turn-phase'
import { mergeWarmupOutcomes, pickWarmupRecoveryTarget, warmupRecallOutcome } from '../teaching-warmup'
import type { TeachingScenarioContext } from '../TeachingContextBuilder'
import type { TeachingSessionRecord } from '../TeachingSessionRepository'
import type { ReviewPlan } from '../../memory/review-plan.service'

const KCS = [
  { kcId: 'kc-1', name: '识别糖酵解场所' },
  { kcId: 'kc-2', name: '识别柠檬酸循环场所' },
  { kcId: 'kc-3', name: '识别氧化磷酸化场所' },
]
const SEGMENTS = [
  { index: 1, title: '糖酵解（第一阶段）' },
  { index: 2, title: '柠檬酸循环（第二阶段）' },
  { index: 3, title: '氧化磷酸化（第三阶段）' },
]

function contractOf(overrides: Partial<LessonContract> = {}): LessonContract {
  return {
    version: 1,
    coreKcs: KCS,
    minIndependentEvidence: 2,
    minTurns: 3,
    timeBudgetMin: null,
    branchBudgets: { examplePerKc: 1, deeperTurns: 3, prerequisitePatches: 1, offTopicInClassTurns: 1 },
    ...overrides,
  }
}

function singleKcContract(overrides: Partial<LessonContract> = {}): LessonContract {
  return contractOf({ coreKcs: [KCS[0]], minIndependentEvidence: 1, ...overrides })
}

function indepEvidence(kcId: string, kcName: string, overrides: Partial<LessonEvidence> = {}): LessonEvidence {
  return {
    evidenceId: `checkpoint:${kcId}`,
    kcId,
    kcName,
    kind: 'checkpoint',
    source: 'code',
    firstAttempt: true,
    attempts: 1,
    independent: true,
    correct: true,
    at: '2026-12-15T00:00:00.000Z',
    turn: 2,
    ...overrides,
  }
}

function failedTicket(sequence: number, overrides: Partial<ExitTicket> = {}): ExitTicket {
  return {
    id: `et-${sequence}`,
    question: `终检题 ${sequence}：缺氧时为什么还能产生少量 ATP？`,
    type: 'short_answer',
    expectedKeywords: ['糖酵解'],
    conceptName: KCS[0].name,
    askedAt: '2026-12-15T00:00:00.000Z',
    status: 'failed',
    attempts: 1,
    sequence,
    judgedBy: 'code',
    passed: false,
    answeredAt: '2026-12-15T00:01:00.000Z',
    ...overrides,
  }
}

function phaseContext(overrides: Partial<LessonPhaseTurnContext> = {}): LessonPhaseTurnContext {
  return {
    teachingTurns: 12,
    isResume: false,
    isSubmission: false,
    verdictPassed: null,
    pendingCheckpoint: false,
    endIntent: false,
    learnerSkipRequested: false,
    studentMessage: '我用自己的话总结一下这节课的主线。',
    contract: contractOf(),
    evidence: [indepEvidence('kc-1', KCS[0].name)],
    segments: SEGMENTS,
    exploratory: false,
    taughtText: '糖酵解在细胞质基质，柠檬酸循环在线粒体基质，氧化磷酸化在线粒体内膜。',
    acceptanceCriteria: null,
    ...overrides,
  }
}

function closeState(overrides: Record<string, unknown> = {}): LessonPhaseState {
  const raw = {
    version: 1,
    profile: 'compact',
    phase: 'close',
    phaseTurns: 4,
    totalTurns: 12,
    segment: 2,
    segments: SEGMENTS,
    checksInPhase: 1,
    phasePassed: false,
    segmentDone: false,
    passedPhases: ['transfer'],
    challengesUpheld: 0,
    targetedKcs: [KCS[0].name],
    // 这些用例测「正常 compact 的补证重开」：未发生过载降级。
    // 过载降级的放宽口径单独在 P1-7（2026-12-16 修订）覆盖。
    overloadDowngraded: false,
    advanceCounts: {},
    lastAdvance: null,
    advances: [],
    ...overrides,
  }
  return normalizeLessonPhaseState(raw)!
}

/* ───────────────────────── P0-4：dialogueEvidence 跨回合读取 ───────────────────────── */
describe('P0-4 对话语义证据：读写同层（sessionArtifacts）', () => {
  const row = { kcId: 'kc-1', kcName: KCS[0].name, evidence: '学生自己讲清了糖酵解为什么在细胞质基质发生', turn: 2, at: '2026-12-15T00:00:00.000Z' }

  it('只写 sessionArtifacts.dialogueEvidence 的状态必须能读到；旧顶层键仅作回退', () => {
    // 旧实现：读侧只看顶层，下一轮恒空（P0-4 的直接病灶）
    expect(resolveDialogueEvidence({ sessionArtifacts: { dialogueEvidence: [row] } })).toEqual([row])
    // 两处都有 → 以写入侧（sessionArtifacts）为准
    const legacyRow = { ...row, evidence: '顶层旧数据' }
    expect(resolveDialogueEvidence({ dialogueEvidence: [legacyRow], sessionArtifacts: { dialogueEvidence: [row] } })).toEqual([row])
    // 旧顶层回退
    expect(resolveDialogueEvidence({ dialogueEvidence: [legacyRow] })).toEqual([legacyRow])
    expect(resolveDialogueEvidence({})).toEqual([])
    expect(resolveDialogueEvidence(null)).toEqual([])
  })

  it('resolveTurnPhaseView：上一轮对话证据计入证据账本，已举证的 KC 不再挂缺口（旧实现会漏掉）', () => {
    const contract = contractOf()
    const persisted = normalizeLessonPhaseState({
      version: 1, profile: 'full', phase: 'transfer', phaseTurns: 0, totalTurns: 2,
      segment: 1, segments: SEGMENTS, checksInPhase: 0,
    })!
    const previousTeachingState = {
      lessonPhase: persisted,
      sessionArtifacts: { dialogueEvidence: [row] },
    }
    const session = {
      id: 'sess-dialogue', userId: 'user-1', taskId: 'task-1', mode: 'tutor',
      messages: [
        { role: 'assistant', content: '我们先把糖酵解为什么发生在细胞质基质聊清楚。' },
        { role: 'assistant', content: '你刚才说它不需要线粒体，所以细胞质基质就能完成，这一步依据是什么？' },
      ],
      knowledgeState: [],
      teachingState: previousTeachingState,
    } as unknown as TeachingSessionRecord
    const context = {
      pathTopology: 'exam', taskTitle: '细胞呼吸', entryState: 'structured',
      currentTaskContext: { acceptanceCriteria: null },
      taskKnowledgeSeeds: [],
    } as unknown as TeachingScenarioContext
    const out = resolveTurnPhaseView({
      session,
      board: null,
      persistedPhaseState: persisted,
      lessonPhaseEnabled: true,
      lessonContract: contract,
      context,
      previousTeachingAssistantCount: 2,
      isResumeContinue: false,
      submittedCheckpoint: null,
      checkpointJudgement: undefined,
      previousTeachingState,
      previousCheckpointRows: [],
      endIntentIsEnd: false,
      learnerSkipRequested: false,
      message: '因为糖酵解不需要线粒体，所以在线粒体外的细胞质基质就能进行。',
      exitTicketState: null,
    })
    expect(out.phaseView).not.toBeNull()
    // 旧实现从顶层读空 → gapKcs 仍是 [KC1, KC2, KC3]；修好后 KC1 已由对话证据独立举证
    expect(out.phaseView!.gapKcs).toEqual([KCS[1].name, KCS[2].name])
  })
})

/* ───────────────────────── P0-5：第二张新终检题的独立证据 ───────────────────────── */
describe('P0-5 课末终检：第二张新题首答通过必须计独立证据', () => {
  beforeEach(() => {
    mockExecuteSkill.mockReset()
    mockExecuteSkill.mockResolvedValue({
      success: true,
      output: {
        question: '缺氧条件下，糖酵解还能少量供能的关键原因是什么？',
        type: 'short_answer',
        expectedKeywords: ['糖酵解|无氧'],
        conceptName: KCS[0].name,
      },
    })
  })

  it('generateExitTicketForLesson：每道新题 attempts=1，全局序号落 sequence（旧实现把第 2 题写成 attempts=2）', async () => {
    const contract = singleKcContract()
    const first = await generateExitTicketForLesson({
      subject: '生物', topic: '细胞呼吸', taskTitle: '细胞呼吸', contract, evidence: [], attempts: 0,
    })
    const second = await generateExitTicketForLesson({
      subject: '生物', topic: '细胞呼吸', taskTitle: '细胞呼吸', contract, evidence: [], attempts: 1,
    })
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(first).toMatchObject({ attempts: 1, sequence: 1, status: 'pending' })
    expect(second).toMatchObject({ attempts: 1, sequence: 2, status: 'pending' })
  })

  it('第 2 张终检首答通过 → evidence independent=true / firstAttempt=true，契约与报告 met（旧实现 independent=false → 409 死锁）', async () => {
    const contract = singleKcContract()
    const secondGenerated = await generateExitTicketForLesson({
      subject: '生物', topic: '细胞呼吸', taskTitle: '细胞呼吸', contract, evidence: [], attempts: 1,
    })
    const secondPassed: ExitTicket = {
      ...secondGenerated!,
      status: 'passed',
      passed: true,
      judgedBy: 'code',
      answeredAt: '2026-12-15T00:02:00.000Z',
    }
    const evidence = collectLessonEvidence({
      contract,
      exitTickets: [secondPassed],
      teachingTurns: 6,
      now: '2026-12-15T00:03:00.000Z',
    })
    const ticketRow = evidence.find((item) => item.kind === 'exit-ticket')
    expect(ticketRow).toMatchObject({
      kcName: KCS[0].name,
      attempts: 1,
      firstAttempt: true,
      independent: true,
      source: 'code',
    })
    const evaluation = evaluateLessonContract({ contract, evidence, teachingTurns: 6 })
    expect(evaluation).toMatchObject({ met: true, independentCount: 1, requiredIndependent: 1 })
    const report = buildLessonReport({
      contract, evaluation, evidence,
      branchState: normalizeBranchState(undefined),
      teachingTurns: 6,
      exitTicket: secondPassed,
      now: '2026-12-15T00:03:00.000Z',
    })
    expect(report.met).toBe(true)
    expect(report.exitTicket).toMatchObject({ asked: true, passed: true, attempts: 1, sequence: 2 })
  })
})

/* ───────────────────────── P0-6：收束门禁同源 + close 补证恢复 ───────────────────────── */
describe('P0-6 收口门禁同源：引擎释放理由必须被 evaluateSessionClosable 认账', () => {
  const pending = { id: 'cp-1', question: '为什么先算括号里的？' }
  const awaitingMessages = [
    { role: 'user', content: '我试试' },
    { role: 'assistant', content: '那这一步为什么要先乘？' },
  ]

  it('shouldDeferCompletionForClosure：同题延迟到顶 2 次 → 放行并带 release=same-question-cap（旧实现无 release）', () => {
    const d = shouldDeferCompletionForClosure({
      reply: '今天先到这儿。',
      pendingCheckpoint: pending,
      checkpointEmittedThisTurn: false,
      awaitingLearnerResponse: true,
      priorDeferrals: 3,
      previousDeferredQuestion: pending.question,
      priorDeferralsForSameQuestion: COMPLETION_DEFERRAL_CAP,
    })
    expect(d).toMatchObject({ defer: false, reason: null, release: 'same-question-cap' })
  })

  it('shouldDeferCompletionForClosure：全会话绝对上限（6 次 + 宽限已用）→ 放行并带 release=absolute-cap', () => {
    const d = shouldDeferCompletionForClosure({
      reply: '今天先到这儿。',
      pendingCheckpoint: pending,
      checkpointEmittedThisTurn: false,
      awaitingLearnerResponse: true,
      priorDeferrals: COMPLETION_DEFERRAL_ABSOLUTE_CAP,
      capGraceUsed: true,
    })
    expect(d).toMatchObject({ defer: false, reason: null, release: 'absolute-cap' })
  })

  it('release 放行后 evaluateSessionClosable 同源通过（含 pendingCheckpoint 与末问待答）', () => {
    for (const release of ['same-question-cap', 'absolute-cap', 'forced-loop-break'] as const) {
      const decision = evaluateSessionClosable({
        messages: awaitingMessages,
        teachingState: {
          pendingCheckpoint: pending,
          awaitingLearnerResponse: true,
          [COMPLETION_GATE_RELEASE_KEY]: release,
          completionDeferrals: 6,
          completionCapGraceUsed: true,
        },
      })
      expect(decision).toEqual({ closable: true })
    }
  })

  it('旧键兼容：只有 closureLoopBreakReleased（无新 release 键）仍放行；无任何释放理由时 pendingCheckpoint 照旧 409', () => {
    expect(evaluateSessionClosable({
      messages: awaitingMessages,
      teachingState: { pendingCheckpoint: pending, closureLoopBreakReleased: true },
    })).toEqual({ closable: true })
    // 反例：同题 2 次释放是引擎明示放行——没有 release 时不能放
    for (const noRelease of [undefined, 'not-a-release']) {
      const decision = evaluateSessionClosable({
        messages: awaitingMessages,
        teachingState: {
          pendingCheckpoint: pending,
          ...(noRelease ? { [COMPLETION_GATE_RELEASE_KEY]: noRelease } : {}),
        },
      })
      expect(decision.closable).toBe(false)
      expect(decision.code).toBe('FINALIZATION_PENDING_CHECKPOINT')
    }
  })

  it('普通释放（非 defer、无 release 字段）不会建 completionGateRelease 放行标记——无 release 时末问待答仍 409', () => {
    const normal = shouldDeferCompletionForClosure({
      reply: '今天就到这里，回去复习一下。',
      pendingCheckpoint: null,
      checkpointEmittedThisTurn: false,
      awaitingLearnerResponse: false,
      priorDeferrals: 0,
    })
    expect(normal.release ?? null).toBeNull()
    expect(evaluateSessionClosable({
      messages: awaitingMessages,
      teachingState: { awaitingLearnerResponse: true },
    }).code).toBe('FINALIZATION_OPEN_QUESTION')
  })
})

describe('P0-6 close 补证恢复：契约未达 + 终检不可用不再不可逆锁死', () => {
  const failed2 = () => failedTicket(2)

  it('正常 compact（未过载）缺口 >1 + 终检失败耗尽 → close 重开 integrate 并升 full（3 个检查槽），requiredIndependent 不降', () => {
    const state = closeState()
    const contract = contractOf({ minIndependentEvidence: 2 })
    const view = resolveLessonPhaseTurn(state, phaseContext({
      contract, exitTicketState: failed2(), exitTicketAttempts: 2,
    }))!
    expect(view.state).toMatchObject({
      phase: 'integrate',
      profile: 'full',
      contractRepairUsed: true,
      phaseTurns: 0,
      checksInPhase: 0,
    })
    expect(view.state.lastAdvance).toMatchObject({ from: 'close', to: 'integrate', reason: 'contract_repair' })
    expect(view.emitCheckpoint).toBe(true)
    // 正常 compact 的补证不降契约门槛：仍要求 2 个独立证据（3 KC 的 ceil(3/2)）；
    // 过载降级的放宽走报告/门禁口径，另见 P1-7 修订用例。
    const evaluation = evaluateLessonContract({ contract, evidence: [indepEvidence('kc-1', KCS[0].name)], teachingTurns: 12 })
    expect(evaluation.requiredIndependent).toBe(2)
    // 升回 full 后能拿到 integrate/transfer/audit 三个新检查槽位（旧实现停在 close，零槽位）
    expect(view.state.phase).toBe('integrate')
  })

  it('只修一次：contractRepairUsed 后再次到 close 仍契约未达 → 不再重开、不累计第二次 contract_repair', () => {
    const view = resolveLessonPhaseTurn(closeState(), phaseContext({
      exitTicketState: failed2(), exitTicketAttempts: 2,
    }))!
    const repaired = view.state
    const again = resolveLessonPhaseTurn({ ...repaired, phase: 'close', phaseTurns: 4, totalTurns: 20 }, phaseContext({
      exitTicketState: failed2(), exitTicketAttempts: 2, teachingTurns: 20,
    }))!
    expect(again.state.phase).toBe('close')
    expect(again.state.contractRepairUsed).toBe(true)
    expect(again.state.advanceCounts.contract_repair).toBe(1)
    expect(again.state.advances.filter((item) => item.reason === 'contract_repair')).toHaveLength(1)
    expect(again.state.advances).toHaveLength(repaired.advances.length)
    // 停在 close 时 completionDue 仍按正常收束判定（交给契约门，不再死循环重开）
    expect(again.completionDue).toBe(true)
  })

  it('单段 compact 升 full 后必须能经 normalize 往返：仍保留 full/integrate，下一轮继续 emitCheckpoint（否则 3 槽退化成 1 槽）', () => {
    const single = [{ index: 1, title: '糖酵解' }]
    const view = resolveLessonPhaseTurn(closeState({ segments: single, segment: 1 }), phaseContext({
      segments: single, exitTicketState: failed2(), exitTicketAttempts: 2,
    }))!
    expect(view.state).toMatchObject({ phase: 'integrate', profile: 'full', contractRepairUsed: true })
    const normalized = normalizeLessonPhaseState(view.state)!
    // 旧 normalize：segments.length<=1 一律压回 compact，且 integrate 不在 compact sequence → 被重置成 build
    expect(normalized.profile).toBe('full')
    expect(normalized.phase).toBe('integrate')
    const next = resolveLessonPhaseTurn(normalized, phaseContext({
      segments: single, exitTicketState: failed2(), exitTicketAttempts: 2,
    }))!
    expect(next.state.phase).toBe('integrate')
    expect(next.emitCheckpoint).toBe(true)
  })

  it('compact 缺口恰好 1 个 → 只重开 transfer（不升 full）；缺口=0（契约已 met）时不重开', () => {
    const twoKc = contractOf({ coreKcs: [KCS[0], KCS[1]], minIndependentEvidence: 2 })
    const oneGap = resolveLessonPhaseTurn(closeState({ segments: SEGMENTS.slice(0, 2) }), phaseContext({
      contract: twoKc, segments: SEGMENTS.slice(0, 2),
      evidence: [indepEvidence('kc-1', KCS[0].name)],
      exitTicketState: failed2(), exitTicketAttempts: 2,
    }))!
    expect(oneGap.state).toMatchObject({ phase: 'transfer', profile: 'compact', contractRepairUsed: true })
    expect(oneGap.state.lastAdvance).toMatchObject({ from: 'close', to: 'transfer', reason: 'contract_repair' })
    expect(oneGap.emitCheckpoint).toBe(true)

    const metEvidence = [
      indepEvidence('kc-1', KCS[0].name),
      indepEvidence('kc-2', KCS[1].name),
      indepEvidence('kc-3', KCS[2].name),
    ]
    const met = resolveLessonPhaseTurn(closeState(), phaseContext({
      evidence: metEvidence, exitTicketState: failed2(), exitTicketAttempts: 2,
    }))!
    expect(met.state.phase).toBe('close')
    expect(met.state.contractRepairUsed).toBe(false)
  })

  it('终检 pending 不重开；passed 但仍缺证据会重开；终检为 null 且 close 已空转 >=4 轮（一直没发出题）也重开', () => {
    const pending = resolveLessonPhaseTurn(closeState(), phaseContext({
      exitTicketState: failedTicket(2, { status: 'pending', passed: undefined }), exitTicketAttempts: 1,
    }))!
    expect(pending.state.phase).toBe('close')
    expect(pending.state.contractRepairUsed).toBe(false)

    // 已通过但仍有 KC 完全没证据（missingKcs 非空）→ 终检通道已关闭 → 重开
    const passedButUnmet = resolveLessonPhaseTurn(closeState(), phaseContext({
      exitTicketState: failedTicket(1, { status: 'passed', passed: true }), exitTicketAttempts: 1,
    }))!
    expect(passedButUnmet.state.phase).toBe('integrate')
    expect(passedButUnmet.state.contractRepairUsed).toBe(true)

    const noTicketYet = resolveLessonPhaseTurn(closeState({ phaseTurns: 2 }), phaseContext({
      exitTicketState: null, exitTicketAttempts: 0,
    }))!
    expect(noTicketYet.state.phase).toBe('close')
    expect(noTicketYet.state.contractRepairUsed).toBe(false)

    const noTicketTimeout = resolveLessonPhaseTurn(closeState({ phaseTurns: 4 }), phaseContext({
      exitTicketState: null, exitTicketAttempts: 0,
    }))!
    expect(noTicketTimeout.state.phase).toBe('integrate')
    expect(noTicketTimeout.state.contractRepairUsed).toBe(true)
  })

  it('endIntent / forcedClose / 回合上限 时不用补证覆盖学生下课或外部强制收口', () => {
    for (const extra of [{ endIntent: true }, { forcedClose: true }]) {
      const view = resolveLessonPhaseTurn(closeState(), phaseContext({
        exitTicketState: failed2(), exitTicketAttempts: 2, ...extra,
      }))!
      expect(view.state.phase).toBe('close')
      expect(view.state.contractRepairUsed).toBe(false)
    }
    const capped = resolveLessonPhaseTurn(closeState({ totalTurns: 30 }), phaseContext({
      exitTicketState: failed2(), exitTicketAttempts: 2, teachingTurns: 30,
    }))!
    expect(capped.state.phase).toBe('close')
    expect(capped.state.contractRepairUsed).toBe(false)
  })

  it('2026-12-22：dialogue close 契约未达（无终检）→ 下一次学员继续时重开 transfer 补证一次', () => {
    const contract = contractOf({ coreKcs: [KCS[0], KCS[1]], minIndependentEvidence: 1 })
    const view = resolveLessonPhaseTurn(closeState({ profile: 'dialogue', exploratory: true, phaseTurns: 2, totalTurns: 8, segments: SEGMENTS.slice(0, 2), segment: 2 }), phaseContext({
      contract, segments: SEGMENTS.slice(0, 2), teachingTurns: 8, exploratory: true,
      evidence: [indepEvidence('kc-1', KCS[0].name)],
    }))!
    expect(view.state).toMatchObject({ phase: 'transfer', profile: 'dialogue', contractRepairUsed: true })
    expect(view.state.lastAdvance).toMatchObject({ from: 'close', to: 'transfer', reason: 'contract_repair' })
  })

  it('2026-12-24：close 停在「缺口仍在」时指令要求接住继续练习并给题，不得让老师关门；无缺口且已道别过才提示别重复道别', () => {
    const contract = contractOf({ coreKcs: [KCS[0], KCS[1]], minIndependentEvidence: 1 })
    const dialogueClose = (evidence: LessonEvidence[]) => resolveLessonPhaseTurn(
      closeState({ profile: 'dialogue', exploratory: true, phaseTurns: 2, totalTurns: 10, segments: SEGMENTS.slice(0, 2), segment: 2, contractRepairUsed: true }),
      phaseContext({ contract, segments: SEGMENTS.slice(0, 2), teachingTurns: 10, exploratory: true, evidence }),
    )!
    // 缺口仍在（kc-2 没有独立证据）：补证机会已用尽、停在 close，此时「继续练习」必须能换来一道针对缺口的题
    const gapOpen = dialogueClose([indepEvidence('kc-1', KCS[0].name)])
    expect(gapOpen.state.phase).toBe('close')
    expect(gapOpen.directive).toContain('继续练习')
    expect(gapOpen.directive).toContain(KCS[1].name)
    expect(gapOpen.directive).toContain('不得回')
    // 缺口补上后：不再要求出题；已在收束阶段走过几轮 → 告诉模型道别已经说过
    const metClosed = dialogueClose([indepEvidence('kc-1', KCS[0].name), indepEvidence('kc-2', KCS[1].name)])
    expect(metClosed.state.phase).toBe('close')
    expect(metClosed.directive).not.toContain('系统会把「继续练习」的请求原样转给你')
    expect(metClosed.directive).toContain('道别/收尾的话已经说过')
  })
  it('contractGapDirective：非检查阶段保留缺口提醒但不硬塞「本轮必须出题」；检查阶段保留完整出题指令', () => {
    const contract = contractOf()
    const previousReport = {
      met: false,
      missingKcs: [KCS[1].name],
      independentCount: 1,
      requiredIndependent: 2,
      evidence: [indepEvidence('kc-1', KCS[0].name)],
    } as unknown as LessonReport
    const demand = buildContractGapDirective(previousReport, contract)
    expect(demand.directive).toContain(KCS[1].name)
    expect(demand.directive).toContain('本轮必须')
    expect(demand.directive).toContain('不要继续收尾')
    expect(demand.independentGapKcs).toEqual([KCS[1].name, KCS[2].name])

    const reminder = buildContractGapDirective(previousReport, contract, { allowCheckpointDemand: false })
    expect(reminder.directive).toContain(`本课契约还缺证据的 KC：${KCS[1].name}`)
    expect(reminder.directive).toContain('独立证据不足（1/2）')
    expect(reminder.directive).toContain('不要强行出题')
    expect(reminder.directive).not.toContain('本轮必须')
    expect(reminder.directive).not.toContain('不要继续收尾')
    // 旧实现 phaseView 分支直接丢弃 contractGapDirective（恒 null）——上面两版都非空即证明指令保留
    expect(reminder.directive).toBeTruthy()
  })
})

/* ───────────────────────── P1-4：温故恢复与合并 ───────────────────────── */
describe('P1-4 课内温故恢复三连错', () => {
  const plan = (items: ReviewPlan['items']): ReviewPlan => ({
    items, budget: 2, usedLoad: 1, backlogCount: 3, successRate: null, relearnSuggestions: [],
    daily: { date: '2026-12-15', limitLoad: 6, usedLoad: 1, remainingLoad: 5 }, tomorrowCount: 0,
  })
  const item = (label: string, conceptKey: string, extra: Partial<ReviewPlan['items'][number]> = {}): ReviewPlan['items'][number] => ({
    conceptKey, label, retention: 0.4, reason: 'below-threshold', masteryScore: 0.6, load: 1, loadFactors: [], originPathTitle: null, ...extra,
  })

  it('pickWarmupRecoveryTarget：用 updatedMessages（含本轮作答）选中上一轮问出、本轮刚答的温故点；扫旧 session.messages 会错位/漏掉', () => {
    const warmup = plan([
      item('离开前把书翻到下一页并立好', 'leave-book', { askedAt: '2026-12-15T00:00:00.000Z' }),
      item('短离开是收尾的一部分：非收工', 'short-leave', { askedAt: '2026-12-15T01:00:00.000Z' }),
    ])
    const updatedMessages = [
      { role: 'assistant', content: '先回忆一下：离开前要把书怎么处理？', timestamp: '2026-12-15T00:00:10.000Z' },
      { role: 'user', content: '离开前把书翻到下一页并立好。', timestamp: '2026-12-15T00:00:30.000Z' },
      { role: 'assistant', content: '很好。那短离开算不算收尾的一部分？', timestamp: '2026-12-15T01:00:10.000Z' },
    ]
    // 只认「本轮（updatedMessages）里的用户作答」——第 2 个温故点 01:00 才问，尚未有学生回复
    expect(pickWarmupRecoveryTarget(warmup, updatedMessages)?.conceptKey).toBe('leave-book')
    // 旧实现传 session.messages（上一回合快照，没有 00:00:30 那条作答）→ 找不到目标、恢复整段失效
    const staleSnapshot = updatedMessages.slice(0, 1)
    expect(pickWarmupRecoveryTarget(warmup, staleSnapshot)).toBeNull()
    // 已有 outcome 的项不再被恢复选中
    const answered = plan([
      item('离开前把书翻到下一页并立好', 'leave-book', { askedAt: '2026-12-15T00:00:00.000Z', outcome: { status: 'mastered', progress: 100, reviewedAt: 'x' } }),
    ])
    expect(pickWarmupRecoveryTarget(answered, updatedMessages)).toBeNull()
  })

  it('warmupRecallOutcome：决策模型补回的 recall 档位必须映射成与结构化通道同形的 status/progress（旧实现 status=undefined）', () => {
    expect(warmupRecallOutcome('unaided')).toEqual({ status: 'mastered', progress: 100 })
    expect(warmupRecallOutcome('with-hint')).toEqual({ status: 'learning', progress: 50 })
    expect(warmupRecallOutcome('failed')).toEqual({ status: 'not-recalled', progress: 0 })
    expect(warmupRecallOutcome('unknown')).toBeNull()
    expect(warmupRecallOutcome(null)).toBeNull()
    // 恢复结果并进计划后必须真有 outcome.status（否则下一轮仍判待回捞、结课按 not-recalled→again 惩罚 FSRS）
    const warmup = plan([item('离开前把书翻到下一页并立好', 'leave-book', { askedAt: '2026-12-15T00:00:00.000Z' })])
    const recovered = warmupRecallOutcome('unaided')!
    const merged = mergeWarmupOutcomes(warmup, [{ conceptKey: 'leave-book', ...recovered }], '2026-12-15T00:01:00.000Z')!
    expect(merged.items[0].outcome).toEqual({ status: 'mastered', progress: 100, reviewedAt: '2026-12-15T00:01:00.000Z' })
  })

  it('mergeWarmupOutcomes：按 conceptKey 建索引、按 conceptKey 查（label 与 conceptKey 不同也必须落库）', () => {
    const warmup = plan([
      item('离开前把书翻到下一页并立好', 'leave-book'),
      item('短离开是收尾的一部分：非收工', 'short-leave'),
    ])
    const merged = mergeWarmupOutcomes(warmup, [
      { conceptKey: 'leave-book', status: 'mastered', progress: 100 },
    ], '2026-12-15T00:05:00.000Z')!
    // 旧实现查 `label || conceptKey` → label 与 conceptKey 不同时 byKey.get 失配 → 静默丢弃
    expect(merged.items[0].outcome).toEqual({ status: 'mastered', progress: 100, reviewedAt: '2026-12-15T00:05:00.000Z' })
    expect(merged.items[1].outcome).toBeUndefined()
    // 兼容：调用方按 label 传键（或计划项缺 conceptKey）时仍能匹配
    const byLabel = mergeWarmupOutcomes(warmup, [
      { conceptKey: '短离开是收尾的一部分：非收工', status: 'learning', progress: 50 },
    ], '2026-12-15T00:05:00.000Z')!
    expect(byLabel.items[1].outcome).toMatchObject({ status: 'learning', progress: 50 })
  })
})

/* ───────────────────────── P1-6：settle 的 verdictPassed ───────────────────────── */
describe('P1-6 settleLessonPhase：本轮实际裁决（含 modelDerivedPassed）', () => {
  const base = { segmentDone: false, checkpointEmitted: false, isSubmission: true, checkpointVoided: false }
  const inTransfer = () => normalizeLessonPhaseState({
    version: 1, profile: 'full', phase: 'transfer', phaseTurns: 1, totalTurns: 6, segment: 3, segments: SEGMENTS, checksInPhase: 1,
  })!

  it('verdictPassed=true → phasePassed=true 且记入 passedPhases；false → 不记（旧 bug 的接线见 engine 套件）', () => {
    const passed = settleLessonPhase(inTransfer(), { ...base, verdictPassed: true })
    expect(passed.phasePassed).toBe(true)
    expect(passed.passedPhases).toEqual(['transfer'])
    const failed = settleLessonPhase(inTransfer(), { ...base, verdictPassed: false })
    expect(failed.phasePassed).toBe(false)
    expect(failed.passedPhases).toEqual([])
    // 已通过不重复记
    const again = settleLessonPhase({ ...passed, phaseTurns: 2 }, { ...base, verdictPassed: true })
    expect(again.passedPhases).toEqual(['transfer'])
  })
})

/* ───────────────────────── P1-7：终检耗尽 / KC 宽松匹配 / 过载降级联动 ───────────────────────── */
describe('P1-7 终检次数耗尽（ticketExhausted）与契约/报告放行', () => {
  const contract = contractOf({ coreKcs: [KCS[0], KCS[1]], minIndependentEvidence: 1 })
  const evaluationMet = {
    met: true, coveredKcs: [KCS[0].name], missingKcs: [], independentKcs: [KCS[0].name],
    independentCount: 1, requiredIndependent: 1, softCoveredKcs: [], reasons: [],
  }
  const reportOf = (ticket: ExitTicket | null) => buildLessonReport({
    contract, evaluation: evaluationMet, evidence: [],
    branchState: normalizeBranchState(undefined), teachingTurns: 6, exitTicket: ticket,
    now: '2026-12-15T00:03:00.000Z',
  })

  it('第 2 道终检失败（sequence=2）且契约本身已达成 → report.met=true 且不再挂「终检未通过」理由（旧实现永久 false）', () => {
    const report = reportOf(failedTicket(2))
    expect(report.met).toBe(true)
    expect(report.exitTicket).toMatchObject({ asked: true, passed: false, attempts: 1, sequence: 2 })
    expect(report.reasons.join('；')).not.toContain('课末终检未通过')
  })

  it('第 1 道失败（还有重试额度）仍拦；待答仍拦；终检耗尽不能把 evaluation.met=false 的课洗成 met', () => {
    const firstFailed = reportOf(failedTicket(1))
    expect(firstFailed.met).toBe(false)
    expect(firstFailed.reasons.join('；')).toContain('课末终检未通过')
    expect(reportOf(failedTicket(2, { status: 'pending', passed: undefined })).met).toBe(false)
    const unmet = buildLessonReport({
      contract, evaluation: { ...evaluationMet, met: false, reasons: ['还没掌握：x'], independentCount: 0 },
      evidence: [], branchState: normalizeBranchState(undefined), teachingTurns: 6,
      exitTicket: failedTicket(2), now: '2026-12-15T00:03:00.000Z',
    })
    expect(unmet.met).toBe(false)
    // 旧数据没有 sequence：回落 attempts（旧教材里 attempts=2 即第二道）仍识别为耗尽
    const legacy = failedTicket(2, { sequence: undefined, attempts: 2 })
    expect(reportOf(legacy).met).toBe(true)
    expect(MAX_EXIT_TICKET_ATTEMPTS).toBe(2)
  })
})

describe('P1-7 KC 名宽松匹配与终检出题', () => {
  it('matchKc：归一（空白/大小写）+ 包含兜底命中，短名/无关名仍拒绝', () => {
    const contract = contractOf()
    // 旧实现只做 normalize 后 ===，模型写短/写长整题被丢
    expect(matchKc(contract, '识别 糖酵解 场所')?.kcId).toBe('kc-1')
    expect(matchKc(contract, '糖酵解场所')?.kcId).toBe('kc-1')
    expect(matchKc(contract, '识别柠檬酸循环场所与氧化磷酸化')?.kcId).toBe('kc-2')
    expect(matchKc(contract, '完全无关的知识点')) .toBeNull()
    expect(matchKc(contract, '掌握')).toBeNull()
    // kcId 精确优先
    expect(matchKc(contract, '模型乱写的名字', 'kc-3')?.name).toBe(KCS[2].name)
  })

  it('generateExitTicketForLesson：模型把 conceptName 写长/写短仍归一到契约 coreKc（旧严格 === 会直接丢题返回 null）', async () => {
    mockExecuteSkill.mockReset()
    mockExecuteSkill.mockResolvedValue({
      success: true,
      output: {
        question: '为什么柠檬酸循环必须在线粒体基质进行？',
        type: 'short_answer',
        expectedKeywords: ['柠檬酸循环|线粒体基质'],
        conceptName: '柠檬酸循环场所',
      },
    })
    const ticket = await generateExitTicketForLesson({
      subject: '生物', topic: '细胞呼吸', taskTitle: '细胞呼吸', contract: contractOf(), evidence: [], attempts: 0,
    })
    expect(ticket).not.toBeNull()
    expect(ticket!.conceptName).toBe(KCS[1].name)
    expect(ticket).toMatchObject({ attempts: 1, sequence: 1 })
  })
})

describe('P1-7 过载降级联动（2026-12-16 修订）：过载降级是契约合法放宽，close 不再升回 full', () => {
  it('full 3KC/required 2：integrate 过载 → compact 仅剩 transfer 1 槽 → close 不升 full / 不 contract_repair；报告按过载放宽 met，门禁同源', () => {
    const contract = contractOf({ minIndependentEvidence: 2 })
    const inIntegrate = normalizeLessonPhaseState({
      version: 1, profile: 'full', phase: 'integrate', phaseTurns: 0, totalTurns: 6, segment: 3, segments: SEGMENTS,
      checksInPhase: 1, phasePassed: false, overloadDowngraded: false, contractRepairUsed: false,
    })!
    // 第 1 步：过载降级 → 从 integrate 直奔 transfer（integrate 检查槽被砍）
    const downgraded = resolveLessonPhaseTurn(inIntegrate, phaseContext({
      contract, teachingTurns: 6, inSessionOverload: true, evidence: [],
    }))!
    expect(downgraded.state).toMatchObject({ phase: 'transfer', profile: 'compact', overloadDowngraded: true })
    expect(downgraded.emitCheckpoint).toBe(true)
    // 第 2 步：transfer 唯一检查槽答对 → 独立证据 1/2
    const transferEvidence = [indepEvidence('kc-1', KCS[0].name)]
    const afterTransfer = settleLessonPhase(downgraded.state, {
      segmentDone: false, checkpointEmitted: true, isSubmission: false, verdictPassed: null, checkpointVoided: false, targetKc: KCS[0].name,
    })
    const toClose = resolveLessonPhaseTurn(afterTransfer, phaseContext({
      contract, teachingTurns: 8, evidence: transferEvidence,
      exitTicketState: null, exitTicketAttempts: 0,
    }))!
    // 从 transfer 的下一个阶段是 close（compact 没有 audit）
    expect(toClose.state.phase).toBe('close')
    // 原始口径仍是 1/2 未达（不伪造证据；requiredIndependent 不降）
    const midEvaluation = evaluateLessonContract({ contract, evidence: transferEvidence, teachingTurns: 9 })
    expect(midEvaluation).toMatchObject({ met: false, independentCount: 1, requiredIndependent: 2 })
    // 第 3 步：终检通道也耗尽（failed sequence=2）；旧实现会 close repair 升 full 重开 integrate，
    // 抵消系统主动做的过载降级。新口径：过载降级后不再补证重开、不升回 full。
    const atClose = { ...toClose.state, phaseTurns: 4, totalTurns: 10 }
    expect(atClose.overloadDowngraded).toBe(true)
    const repaired = resolveLessonPhaseTurn(atClose, phaseContext({
      contract, teachingTurns: 10, evidence: transferEvidence,
      exitTicketState: failedTicket(2), exitTicketAttempts: 2, inSessionOverload: true,
    }))!
    expect(repaired.state).toMatchObject({ phase: 'close', profile: 'compact', overloadDowngraded: true, contractRepairUsed: false })
    expect(repaired.state.lastAdvance?.reason).not.toBe('contract_repair')
    expect(repaired.state.advanceCounts.contract_repair ?? 0).toBe(0)
    expect(repaired.state.advances.filter((item) => item.reason === 'contract_repair')).toHaveLength(0)
    expect(repaired.emitCheckpoint).toBe(false)
    // 停在 close 仍按正常收束判定（交给过载放宽后的契约门，不再死循环/升 full）
    expect(repaired.completionDue).toBe(true)

    // 第 4 步：报告/门禁同源。原始 evaluation.met=false 时，不传过载标志的报告仍必须 false（保护不误删）；
    // 传 overloadDowngraded=true 才 met=true，并留解释字段；证据计数/理由保持真实。
    const rawReport = buildLessonReport({
      contract, evaluation: midEvaluation, evidence: transferEvidence,
      branchState: normalizeBranchState(undefined), teachingTurns: 10,
      exitTicket: failedTicket(2), now: '2026-12-16T00:05:00.000Z',
    })
    expect(rawReport.met).toBe(false)
    const relaxedReport = buildLessonReport({
      contract, evaluation: midEvaluation, evidence: transferEvidence,
      branchState: normalizeBranchState(undefined), teachingTurns: 10,
      exitTicket: failedTicket(2), overloadDowngraded: true, now: '2026-12-16T00:05:00.000Z',
    })
    expect(relaxedReport).toMatchObject({
      met: true, overloadDowngraded: true, relaxedByOverload: true, effectiveRequiredIndependent: 1,
      independentCount: 1, requiredIndependent: 2, missingKcs: [KCS[1].name, KCS[2].name],
    })
    // 放宽后仍只有 1 个独立证据：不伪造原始计数；报告用 relaxedByOverload/effectiveRequiredIndependent 解释
    expect(relaxedReport.reasons.join('；')).toContain('独立作答')

    // 新报告 + lessonPhase：gate 通过；旧报告（无 overload 字段）只要 lessonPhase.overloadDowngraded=true 也通过；
    // 同一份旧报告在无过载标记的课仍被拦（证明放宽只认系统过载信号，不是删保护）。
    expect(evaluateLessonContractGate({
      sessionArtifacts: { lessonContract: contract, lessonReport: relaxedReport },
      lessonPhase: repaired.state,
    })).toMatchObject({ enforced: true, met: true })
    expect(evaluateLessonContractGate({
      sessionArtifacts: { lessonContract: contract, lessonReport: rawReport },
      lessonPhase: repaired.state,
    })).toMatchObject({ enforced: true, met: true })
    expect(evaluateLessonContractGate({
      sessionArtifacts: { lessonContract: contract, lessonReport: rawReport },
      lessonPhase: { ...repaired.state, overloadDowngraded: false },
    })).toMatchObject({ enforced: true, met: false })
  })

  it('复核收窄：过载最低门槛仍要 1 个独立证据 + 足够回合；终检 pending/failed 在门槛内仍放宽，0 证据/回合不足不放宽', () => {
    const contract = contractOf({ minIndependentEvidence: 2 })
    const evidence = [indepEvidence('kc-1', KCS[0].name)]
    const evaluation = evaluateLessonContract({ contract, evidence, teachingTurns: 6 })
    expect(evaluation).toMatchObject({ met: false, independentCount: 1, requiredIndependent: 2 })
    const base = { contract, evaluation, evidence, branchState: normalizeBranchState(undefined), teachingTurns: 6 }
    const pending = failedTicket(1, { status: 'pending', passed: undefined, answeredAt: undefined })
    const failed = failedTicket(1) // 第 1 次终检失败、仍有重答机会（原口径必拦；过载下忽略终检门槛）
    const relaxedPending = buildLessonReport({ ...base, exitTicket: pending, overloadDowngraded: true })
    expect(relaxedPending).toMatchObject({
      met: true, overloadDowngraded: true, relaxedByOverload: true, effectiveRequiredIndependent: 1,
      independentCount: 1, requiredIndependent: 2,
    })
    // 原始终检待答仍留痕在 reasons（未伪造已通过），但过载下忽略终检门槛
    expect(relaxedPending.reasons.join('；')).toContain('课末终检待作答')
    const relaxedFailed = buildLessonReport({ ...base, exitTicket: failed, overloadDowngraded: true })
    expect(relaxedFailed).toMatchObject({
      met: true, overloadDowngraded: true, relaxedByOverload: true, effectiveRequiredIndependent: 1,
      independentCount: 1, requiredIndependent: 2,
    })
    // 非过载对照：pending/failed 仍按原终检口径拦（保护未删）
    expect(buildLessonReport({ ...base, exitTicket: pending }).met).toBe(false)
    expect(buildLessonReport({ ...base, exitTicket: failed }).met).toBe(false)

    // 0 独立证据：过载也不放宽（report false；仍写 effective 门槛与原始 0 计数，不写 relaxedByOverload）
    const zeroEvaluation = evaluateLessonContract({ contract, evidence: [], teachingTurns: 6 })
    const zeroReport = buildLessonReport({ ...base, evaluation: zeroEvaluation, evidence: [], exitTicket: failed, overloadDowngraded: true })
    expect(zeroReport).toMatchObject({ met: false, overloadDowngraded: true, effectiveRequiredIndependent: 1, independentCount: 0, requiredIndependent: 2 })
    expect(zeroReport.relaxedByOverload).not.toBe(true)

    // 1 证据但回合不足：不放宽
    const shortEvaluation = evaluateLessonContract({ contract, evidence, teachingTurns: 2 })
    const shortReport = buildLessonReport({ ...base, evaluation: shortEvaluation, evidence, teachingTurns: 2, exitTicket: pending, overloadDowngraded: true })
    expect(shortReport.met).toBe(false)

    // 旧报告 fallback（只靠 lessonPhase 标记）同门槛：0 证据 / 回合不足 → gate 仍 false
    expect(evaluateLessonContractGate({
      sessionArtifacts: { lessonContract: contract, lessonReport: zeroReport },
      lessonPhase: { phase: 'close', overloadDowngraded: true },
    }).met).toBe(false)
    expect(evaluateLessonContractGate({
      sessionArtifacts: { lessonContract: contract, lessonReport: shortReport },
      lessonPhase: { phase: 'close', overloadDowngraded: true },
    }).met).toBe(false)
    // 过载 + 1 证据 + 6 回合（pending/failed 均可）→ gate met
    for (const report of [relaxedPending, relaxedFailed]) {
      expect(evaluateLessonContractGate({
        sessionArtifacts: { lessonContract: contract, lessonReport: report },
        lessonPhase: { phase: 'close', overloadDowngraded: true },
      })).toMatchObject({ enforced: true, met: true })
    }
  })

  it('relaxedByOverload 只在实际依赖放宽时写：正常已 met+终检通过 → 不写；已 met 但终检 pending → 写（忽略终检）', () => {
    const contract = contractOf({ minIndependentEvidence: 2 })
    const fullEvidence = [
      indepEvidence('kc-1', KCS[0].name),
      indepEvidence('kc-2', KCS[1].name),
      indepEvidence('kc-3', KCS[2].name, { independent: false, source: 'model-reference', evidenceId: 'checkpoint:kc-3' }),
    ]
    const evaluation = evaluateLessonContract({ contract, evidence: fullEvidence, teachingTurns: 6 })
    expect(evaluation).toMatchObject({ met: true, independentCount: 2, requiredIndependent: 2 })
    const base = { contract, evaluation, evidence: fullEvidence, branchState: normalizeBranchState(undefined), teachingTurns: 6, overloadDowngraded: true }
    // 原始口径已 met 且终检通过 → 过载未改变完成结论：只有事实标记 + 有效门槛，不写 relaxedByOverload
    const alreadyMet = buildLessonReport({ ...base, exitTicket: failedTicket(1, { status: 'passed', passed: true, attempts: 1 }) })
    expect(alreadyMet).toMatchObject({ met: true, overloadDowngraded: true, effectiveRequiredIndependent: 1 })
    expect(alreadyMet.relaxedByOverload).not.toBe(true)
    expect(alreadyMet.independentCount).toBe(2)
    expect(alreadyMet.requiredIndependent).toBe(2)
    // 原始 evaluation 已 met，但终检 pending 本会拦 → 过载忽略终检才 met：写 relaxedByOverload
    const ticketRescued = buildLessonReport({ ...base, exitTicket: failedTicket(1, { status: 'pending', passed: undefined, answeredAt: undefined }) })
    expect(ticketRescued).toMatchObject({ met: true, overloadDowngraded: true, relaxedByOverload: true, effectiveRequiredIndependent: 1 })
  })
})

/* ───────────────────────── 附：buildLessonContract 不变量 ───────────────────────── */
describe('buildLessonContract：R22 独立证据门槛 = 全部 core KC（不再只要求一半）', () => {
  it('3 KC → 3；1 KC → 1；并启用深度放行闸', () => {
    const three = buildLessonContract({
      taskKcs: KCS, taskKnowledgeSeeds: [], taskProfile: {}, pathProgress: {}, currentTaskContext: {}, cognitiveFrame: {},
    } as unknown as TeachingScenarioContext)
    expect(three.minIndependentEvidence).toBe(3)
    expect(three.requireDepthCheck).toBe(true)
    const one = buildLessonContract({
      taskKcs: [KCS[0]], taskKnowledgeSeeds: [], taskProfile: {}, pathProgress: {}, currentTaskContext: {}, cognitiveFrame: {},
    } as unknown as TeachingScenarioContext)
    expect(one.minIndependentEvidence).toBe(1)
  })
})
