import { deriveInSessionOverload, deriveScaffoldFaded } from '../teaching-turn-phase';
import type { TeachingScenarioContext } from '../TeachingContextBuilder';
import type { LessonContract } from '../lesson-contract';
import type { TeachingPrecheck } from '../teaching-precheck.service';

function makeContext(overrides: Record<string, unknown> = {}): TeachingScenarioContext {
  return {
    entryState: 'focused',
    learningState: { lss: 2, ktl: 8, lf: 3, lsb: 5 },
    learnerProjection: {
      liveState: { fatigueRisk: 'low' },
      learningControlState: { paceMode: 'push' },
      relevantKnowledge: { mastered: ['概念A'], fragile: [], struggling: [] },
    },
    ...overrides,
  } as unknown as TeachingScenarioContext;
}

function makeContract(baseline: 'novice' | 'intermediate' | 'advanced' = 'intermediate'): LessonContract {
  return {
    coreKcs: [{ kcId: 'kc-1', name: '概念A' }],
    anchor: {
      mainQuestion: '主问题',
      learnerBaseline: baseline,
      criteria: [],
    },
  } as unknown as LessonContract;
}

describe('deriveInSessionOverload', () => {
  it('默认无过载信号返回 false', () => {
    expect(deriveInSessionOverload({
      previousTeachingState: {},
      context: makeContext(),
      precheck: null,
    })).toBe(false);
  });

  it('仅轻度卡壳（frustratedStreak=1 且疲劳不高）不触发过载降级', () => {
    expect(deriveInSessionOverload({
      previousTeachingState: { learnerStateContext: { frustratedStreak: 1, struggleDetected: true } },
      context: makeContext({ learnerProjection: { liveState: { fatigueRisk: 'low' } } }),
      precheck: null,
    })).toBe(false);
  });

  it('当轮情绪崩溃（precheck.emotionalDistress=true）触发过载', () => {
    expect(deriveInSessionOverload({
      previousTeachingState: {},
      context: makeContext(),
      precheck: { emotionalDistress: true } as unknown as TeachingPrecheck,
    })).toBe(true);
  });

  it('连续两轮挫败（frustratedStreak>=2）触发过载', () => {
    expect(deriveInSessionOverload({
      previousTeachingState: { learnerStateContext: { frustratedStreak: 2 } },
      context: makeContext(),
      precheck: null,
    })).toBe(true);
  });

  it('高疲劳叠加卡壳或挫败触发过载', () => {
    expect(deriveInSessionOverload({
      previousTeachingState: { learnerStateContext: { struggleDetected: true } },
      context: makeContext({ learnerProjection: { liveState: { fatigueRisk: 'high' } } }),
      precheck: null,
    })).toBe(true);

    expect(deriveInSessionOverload({
      previousTeachingState: { learnerStateContext: { frustratedStreak: 1 } },
      context: makeContext({ learnerProjection: { liveState: { fatigueRisk: 'high' } } }),
      precheck: null,
    })).toBe(true);
  });
});

describe('deriveScaffoldFaded', () => {
  it('push + accelerateReady 且无阻碍信号时返回 true', () => {
    expect(deriveScaffoldFaded({
      context: makeContext({ learningState: { lss: 2, ktl: 8, lf: 3, lsb: 5 } }),
      lessonContract: makeContract('intermediate'),
      inSessionOverload: false,
    })).toBe(true);
  });

  it('taskDifficulty.reasons 含 ready_to_accelerate 时同样返回 true', () => {
    expect(deriveScaffoldFaded({
      context: makeContext({
        learningState: null,
        learnerProjection: {
          liveState: { fatigueRisk: 'low' },
          learningControlState: { paceMode: 'push' },
          relevantKnowledge: { mastered: ['概念A'], fragile: [], struggling: [] },
          taskDifficulty: { reasons: ['ready_to_accelerate'] },
        },
      }),
      lessonContract: makeContract('intermediate'),
      inSessionOverload: false,
    })).toBe(true);
  });

  it('过载、exploratory、novice、recover、高疲劳、存在 fragile/struggling 或非 push 均返回 false', () => {
    expect(deriveScaffoldFaded({
      context: makeContext(),
      lessonContract: makeContract('intermediate'),
      inSessionOverload: true,
    })).toBe(false);

    expect(deriveScaffoldFaded({
      context: makeContext({ entryState: 'exploratory' }),
      lessonContract: makeContract('intermediate'),
      inSessionOverload: false,
    })).toBe(false);

    expect(deriveScaffoldFaded({
      context: makeContext(),
      lessonContract: makeContract('novice'),
      inSessionOverload: false,
    })).toBe(false);

    expect(deriveScaffoldFaded({
      context: makeContext({
        learnerProjection: {
          liveState: { fatigueRisk: 'low' },
          learningControlState: { paceMode: 'recover' },
          relevantKnowledge: { mastered: [], fragile: [], struggling: [] },
        },
      }),
      lessonContract: makeContract('intermediate'),
      inSessionOverload: false,
    })).toBe(false);

    expect(deriveScaffoldFaded({
      context: makeContext({
        learnerProjection: {
          liveState: { fatigueRisk: 'high' },
          learningControlState: { paceMode: 'push' },
          relevantKnowledge: { mastered: [], fragile: [], struggling: [] },
        },
      }),
      lessonContract: makeContract('intermediate'),
      inSessionOverload: false,
    })).toBe(false);

    expect(deriveScaffoldFaded({
      context: makeContext({
        learnerProjection: {
          liveState: { fatigueRisk: 'low' },
          learningControlState: { paceMode: 'push' },
          relevantKnowledge: { mastered: [], fragile: ['概念B'], struggling: [] },
        },
      }),
      lessonContract: makeContract('intermediate'),
      inSessionOverload: false,
    })).toBe(false);

    expect(deriveScaffoldFaded({
      context: makeContext({
        learnerProjection: {
          liveState: { fatigueRisk: 'low' },
          learningControlState: { paceMode: 'push' },
          relevantKnowledge: { mastered: [], fragile: [], struggling: ['概念C'] },
        },
      }),
      lessonContract: makeContract('intermediate'),
      inSessionOverload: false,
    })).toBe(false);

    expect(deriveScaffoldFaded({
      context: makeContext({
        learnerProjection: {
          liveState: { fatigueRisk: 'low' },
          learningControlState: { paceMode: 'steady' },
          relevantKnowledge: { mastered: [], fragile: [], struggling: [] },
        },
      }),
      lessonContract: makeContract('intermediate'),
      inSessionOverload: false,
    })).toBe(false);

    expect(deriveScaffoldFaded({
      context: makeContext({
        learnerProjection: {
          stableProfile: { theoryVsPractice: 'balanced', sessionLength: 'medium', confidenceLevel: 'high', selfAssessmentAccuracy: 'overconfident' },
          liveState: { fatigueRisk: 'low' },
          learningControlState: { paceMode: 'push' },
          relevantKnowledge: { mastered: ['概念A'], fragile: [], struggling: [] },
        },
      }),
      lessonContract: makeContract('intermediate'),
      inSessionOverload: false,
    })).toBe(false);
  });
});
