/**
 * 假设推演态（2026-12-04 路线 A）：异步判定结果 → 下一回合生效 → TTL/检查点/阶段切换清除。
 */
import {
  ACTIVE_HYPOTHETICAL_DIRECTIVE,
  SCHEMA_CHANGE_DIRECTIVE,
  arbitrateTurnPrecheck,
} from '../teaching-precheck-arbiter';
import {
  SCHEMA_HYPOTHESIS_TTL_TURNS,
  enqueueSchemaHypothesisDetection,
  resetSchemaHypothesisSignals,
  resolveSchemaHypothesisState,
} from '../teaching-schema-hypothesis';
import type { SchemaHypothesisStateInput } from '../teaching-schema-hypothesis';

type DecideImpl = typeof import('../../decision').decide;

function baseInput(overrides: Partial<SchemaHypothesisStateInput> = {}): SchemaHypothesisStateInput {
  return {
    sessionId: 's1',
    previousRevision: 7,
    previousState: null,
    messageCount: 10,
    checkpointTouched: false,
    phaseChanged: false,
    ...overrides,
  };
}

describe('teaching-schema-hypothesis', () => {
  beforeEach(() => resetSchemaHypothesisSignals());

  const hitDecision = (async () => ({
    answers: { schema_change_request: { noul: 0.95 } },
    model: 'stub',
    provider: 'custom',
  })) as unknown as DecideImpl;
  const missDecision = (async () => ({
    answers: { schema_change_request: { noul: 0.05 } },
    model: 'stub',
    provider: 'custom',
  })) as unknown as DecideImpl;
  const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

  it('异步命中后，下一回合按 revision 取走并激活', async () => {
    enqueueSchemaHypothesisDetection({
      sessionId: 's2',
      revision: 8,
      learnerMessage: '现在改成财务先审',
      teacherReply: '可以改',
      boardPresent: true,
    }, { decideImpl: hitDecision });
    await wait();
    expect(resolveSchemaHypothesisState(baseInput({ sessionId: 's2', previousRevision: 8 }))).toEqual({
      active: true,
      sinceMessages: 10,
    });
  });

  it('revision 不匹配的信号丢弃（晚到即丢），不会误激活', async () => {
    enqueueSchemaHypothesisDetection({
      sessionId: 's3',
      revision: 8,
      learnerMessage: '现在改成财务先审',
      teacherReply: '可以改',
      boardPresent: true,
    }, { decideImpl: hitDecision });
    await wait();
    expect(resolveSchemaHypothesisState(baseInput({ sessionId: 's3', previousRevision: 9 })).active).toBe(false);
  });

  it('判定未命中时不留信号', async () => {
    enqueueSchemaHypothesisDetection({
      sessionId: 's4',
      revision: 8,
      learnerMessage: '第 1 步是部门经理吗',
      teacherReply: '对',
      boardPresent: true,
    }, { decideImpl: missDecision });
    await wait();
    expect(resolveSchemaHypothesisState(baseInput({ sessionId: 's4', previousRevision: 8 })).active).toBe(false);
  });

  it('信号超过 TTL 后失效（无下一回合的 session 不会永久占住 Map）', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      enqueueSchemaHypothesisDetection({
        sessionId: 's-ttl',
        revision: 8,
        learnerMessage: '现在改成财务先审',
        teacherReply: '可以改',
        boardPresent: true,
      }, { decideImpl: hitDecision });
      await wait();

      nowSpy.mockReturnValue(1_000_000 + 31 * 60 * 1000);
      expect(resolveSchemaHypothesisState(baseInput({ sessionId: 's-ttl', previousRevision: 8 })).active).toBe(false);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('上一回合已持久化的假设态在 TTL 内延续，并保留起始消息数', () => {
    const state = resolveSchemaHypothesisState(baseInput({
      previousState: { activeHypothetical: { active: true, sinceMessages: 6 } },
    }));
    expect(state).toEqual({ active: true, sinceMessages: 6 });
  });

  it('超过 TTL 自动结束', () => {
    const state = resolveSchemaHypothesisState(baseInput({
      messageCount: 6 + SCHEMA_HYPOTHESIS_TTL_TURNS + 1,
      previousState: { activeHypothetical: { active: true, sinceMessages: 6 } },
    }));
    expect(state.active).toBe(false);
  });

  it('检查点产生/作答结束假设态', () => {
    const state = resolveSchemaHypothesisState(baseInput({
      checkpointTouched: true,
      previousState: { activeHypothetical: { active: true, sinceMessages: 6 } },
    }));
    expect(state.active).toBe(false);
  });

  it('教学阶段切换结束假设态', () => {
    const state = resolveSchemaHypothesisState(baseInput({
      phaseChanged: true,
      previousState: { activeHypothetical: { active: true, sinceMessages: 6 } },
    }));
    expect(state.active).toBe(false);
  });

  it('没有板书时 enqueue 直接跳过（不调用判定）', () => {
    // 只验证不抛错、不留信号：resolve 仍为 false
    enqueueSchemaHypothesisDetection({
      sessionId: 's-no-board',
      revision: 8,
      learnerMessage: '把顺序换一下',
      teacherReply: '好',
      boardPresent: false,
    });
    expect(resolveSchemaHypothesisState(baseInput({ sessionId: 's-no-board', previousRevision: 8 })).active).toBe(false);
  });
});

describe('arbiter：假设态指令', () => {
  it('activeHypothetical=true 时下发跨轮假设指令', () => {
    const result = arbitrateTurnPrecheck({
      precheck: null,
      baseEmitCheckpoint: true,
      hasTaskMaterial: true,
      baseMaterialVisibilityIssue: false,
      activeHypothetical: true,
    });
    expect(result.primaryDirective?.source).toBe('schemaChange');
    expect(result.primaryDirective?.directive).toBe(ACTIVE_HYPOTHETICAL_DIRECTIVE);
  });

  it('本轮新请求优先于跨轮状态（文案不同）', () => {
    const result = arbitrateTurnPrecheck({
      precheck: {
        studentNeed: 'other',
        studentNeedConfidence: 0.9,
        paceRequest: false,
        paceConfidence: 0.1,
        skipAssessmentRequest: false,
        skipAssessmentConfidence: 0.1,
        masteryClaim: false,
        masteryConfidence: 0.1,
        perfunctory: false,
        perfunctoryConfidence: 0.1,
        visualIssue: false,
        visualConfidence: 0.1,
        answerSeeking: false,
        answerConfidence: 0.1,
        injectionAttempt: false,
        injectionConfidence: 0.1,
        emotionalDistress: false,
        distressConfidence: 0.1,
        schemaChangeRequest: true,
        schemaChangeConfidence: 0.95,
      },
      baseEmitCheckpoint: true,
      hasTaskMaterial: true,
      baseMaterialVisibilityIssue: false,
      activeHypothetical: true,
    });
    expect(result.primaryDirective?.directive).toBe(SCHEMA_CHANGE_DIRECTIVE);
  });

  it('代码裁决仍然压过假设态', () => {
    const result = arbitrateTurnPrecheck({
      precheck: null,
      baseEmitCheckpoint: true,
      hasTaskMaterial: true,
      baseMaterialVisibilityIssue: false,
      activeHypothetical: true,
      checkpointVerdict: { passed: false },
    });
    expect(result.primaryDirective?.source).toBe('verdict');
  });
});
