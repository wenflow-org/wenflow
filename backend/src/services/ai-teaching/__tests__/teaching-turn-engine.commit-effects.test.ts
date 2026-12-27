const mockEnqueueSchemaHypothesis = jest.fn();
const mockShouldDetectSchemaHypothesis = jest.fn();
const mockApplyKtEstimate = jest.fn();
const mockRecordMisconceptions = jest.fn();
const mockEnqueueTurnObservation = jest.fn();

jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../teaching-schema-hypothesis', () => ({
  enqueueSchemaHypothesisDetection: (...args: unknown[]) => mockEnqueueSchemaHypothesis(...args),
  shouldDetectSchemaHypothesis: (...args: unknown[]) => mockShouldDetectSchemaHypothesis(...args),
}));
jest.mock('../../memory/memory-trace.service', () => ({
  memoryTraceService: {
    applyKtEstimate: (...args: unknown[]) => mockApplyKtEstimate(...args),
  },
}));
jest.mock('../../learner/misconception-ledger.service', () => ({
  recordMisconceptions: (...args: unknown[]) => mockRecordMisconceptions(...args),
  rerouteMisconceptionConceptKey: (key: string, attr: { conceptKey?: string } | null) =>
    /^concept-\d+$/.test(key) ? (attr?.conceptKey ?? null) : key,
}));
jest.mock('../teaching-observer.service', () => ({
  enqueueTurnObservation: (...args: unknown[]) => mockEnqueueTurnObservation(...args),
}));

import {
  getLifecycleHookStatsSnapshot,
  resetLifecycleHookStatsForTests,
} from '../../../core/lifecycle-hooks';
import {
  TEACHING_COMMIT_EFFECT_HOOKS,
  runCommitSideEffects,
  runCommitSideEffectsWithHooks,
} from '../teaching-turn-engine.commit-effects';
import type { TeachingTurnCommitEffectsInput } from '../teaching-turn-engine.types';

function buildBaseCtx(overrides: Partial<TeachingTurnCommitEffectsInput> = {}): TeachingTurnCommitEffectsInput {
  return {
    sessionId: 'sess-1',
    session: {
      id: 'sess-1',
      userId: 'user-1',
      learningPathId: 'path-1',
      revision: 3,
      messages: [],
    },
    message: '我理解这里要换条件',
    options: {},
    context: { taskMode: 'tutor' },
    isResumeContinue: false,
    submittedCheckpoint: {
      conceptKey: '条件概率边界',
      conceptName: '条件概率边界',
      conceptSource: 'derived',
    },
    effectiveLearnerMessage: '我理解这里要换条件',
    assistantMessage: { content: '好，我们把条件写清。' },
    boardForTurn: { figure: { id: 'fig-1' } },
    teachingOutput: {
      analysis: {
        misconceptions: [
          { conceptKey: 'concept-1', hypothesis: '把联合概率当条件概率', confidence: 0.8, evidence: '原话', status: 'suspected' },
        ],
        ktEstimate: {
          conceptMastery: [
            { conceptKey: 'concept-1', kcId: 'kc-1', mastery: 0.65, evidence: '能写出分母' },
          ],
        },
      },
    },
    effectiveTeachingOutput: {
      knowledge: { currentPoint: '条件概率边界' },
    },
    schemaHypothesis: { active: false },
    checkpointCandidate: null,
    exitTicketGradedThisTurn: false,
    exitTicketState: null,
    precheck: null,
    ...overrides,
  };
}

describe('Teaching 提交后旁路 Hook 管线（teaching-turn-engine.commit-effects）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetLifecycleHookStatsForTests();
    mockShouldDetectSchemaHypothesis.mockReturnValue(true);
    mockApplyKtEstimate.mockResolvedValue(undefined);
    mockRecordMisconceptions.mockResolvedValue(undefined);
  });

  it('正常回合依次触发 4 条副作用，并将占位键 concept-1 同源改挂到检查点概念', async () => {
    await runCommitSideEffects(buildBaseCtx(), { revision: 4, aiResponse: '好，我们把条件写清。' });

    expect(mockEnqueueSchemaHypothesis).toHaveBeenCalledTimes(1);
    expect(mockRecordMisconceptions).toHaveBeenCalledWith('user-1', 'sess-1', [
      expect.objectContaining({ conceptKey: '条件概率边界', hypothesis: '把联合概率当条件概率' }),
    ]);
    expect(mockApplyKtEstimate).toHaveBeenCalledWith(
      'user-1',
      [expect.objectContaining({ conceptKey: '条件概率边界', kcId: 'kc-1', mastery: 0.65, evidence: '能写出分母' })],
      'path-1',
    );
    expect(mockEnqueueTurnObservation).toHaveBeenCalledTimes(1);

    const stats = getLifecycleHookStatsSnapshot();
    expect(stats.byStage.teaching.byRole.effect).toEqual({ calls: 4, hits: 4, errors: 0 });
  });

  it('单条副作用同步抛错时被 failMode=open 隔离，不阻断后续副作用', async () => {
    mockRecordMisconceptions.mockImplementation(() => {
      throw new Error('ledger exploded');
    });

    const { traces } = await runCommitSideEffectsWithHooks(
      buildBaseCtx(),
      { revision: 4, aiResponse: '好' },
      TEACHING_COMMIT_EFFECT_HOOKS,
    );

    expect(traces.find((t) => t.id === 'teaching.commit.misconception-ledger')?.action).toBe('error');
    expect(mockApplyKtEstimate).toHaveBeenCalledTimes(1);
    expect(mockEnqueueTurnObservation).toHaveBeenCalledTimes(1);
    expect(getLifecycleHookStatsSnapshot().byStage.teaching.byRole.effect.errors).toBe(1);
  });
});
