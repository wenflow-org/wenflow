import {
  EVIDENCE_GAP_CLOSE_TURNS,
  normalizeLessonPhaseState,
  resolveLessonPhaseTurn,
  type LessonPhaseState,
  type LessonPhaseTurnContext,
} from '../lesson-phase';
import type { LessonContract } from '../lesson-contract';

const CONTRACT = {
  coreKcs: [{ kcId: 'kc-1', name: '尚未取得独立证据的核心点' }],
  minIndependentEvidence: 1,
  minTurns: 1,
} as unknown as LessonContract;

function state(overrides: Partial<LessonPhaseState> = {}): LessonPhaseState {
  return {
    version: 1,
    profile: 'dialogue',
    exploratory: false,
    phase: 'build',
    phaseTurns: 0,
    totalTurns: EVIDENCE_GAP_CLOSE_TURNS,
    segment: 1,
    segments: [{ index: 1, title: '尚未取得独立证据的核心点' }],
    checksInPhase: 0,
    phasePassed: false,
    segmentDone: false,
    passedPhases: [],
    challengesUpheld: 0,
    targetedKcs: [],
    advanceCounts: {},
    lastAdvance: null,
    advances: [],
    evidenceGapTurns: EVIDENCE_GAP_CLOSE_TURNS,
    ...overrides,
  };
}

function turnContext(overrides: Partial<LessonPhaseTurnContext> = {}): LessonPhaseTurnContext {
  return {
    teachingTurns: 10,
    isResume: false,
    isSubmission: false,
    verdictPassed: null,
    pendingCheckpoint: false,
    endIntent: false,
    learnerSkipRequested: false,
    studentMessage: '我再想想',
    contract: CONTRACT,
    evidence: [],
    segments: [{ index: 1, title: '尚未取得独立证据的核心点' }],
    exploratory: false,
    taughtText: '',
    acceptanceCriteria: '能说清这个核心点',
    ...overrides,
  } as LessonPhaseTurnContext;
}

describe('证据缺口收束（2026-12-19）', () => {
  it('dialogue 连续 8 轮无新独立证据 → 下一轮转入 close，并留下 evidence_gap_cap 留痕', () => {
    const view = resolveLessonPhaseTurn(state(), turnContext());
    expect(view?.state.phase).toBe('close');
    expect(view?.state.lastAdvance?.reason).toBe('evidence_gap_cap');
    expect(view?.state.lastAdvance?.from).toBe('build');
  });

  it('未达阈值不提前收束', () => {
    const view = resolveLessonPhaseTurn(state({ evidenceGapTurns: EVIDENCE_GAP_CLOSE_TURNS - 1 }), turnContext());
    expect(view?.state.phase).toBe('build');
  });

  it('没有独立证据缺口（gapKcs 为空）不被收束规则误伤', () => {
    const view = resolveLessonPhaseTurn(state(), turnContext({ evidence: [{ evidenceId: 'dialogue:kc-1:1:0', kcId: 'kc-1', kcName: '尚未取得独立证据的核心点', kind: 'dialogue', source: 'dialogue-semantic', firstAttempt: true, attempts: 1, independent: true, correct: true, at: new Date().toISOString(), turn: 1 }] }));
    expect(view?.state.phase).not.toBe('close');
  });

  it('只对 dialogue profile 生效（full/compact 有检查点/终检补证通道）', () => {
    const view = resolveLessonPhaseTurn(state({ profile: 'full' }), turnContext());
    expect(view?.state.phase).not.toBe('close');
  });

  it('evidenceGapTurns 随状态归一保存', () => {
    expect(normalizeLessonPhaseState(state({ evidenceGapTurns: 5 }))?.evidenceGapTurns).toBe(5);
  });
});
