/**
 * observe 模式 / 架构假设推演去重 单测。
 */
import { resolveTeachingPrecheckForTurn } from '../teaching-precheck.service';
import {
  enqueueSchemaHypothesisDetection,
  resetSchemaHypothesisSignals,
  resolveSchemaHypothesisState,
} from '../teaching-schema-hypothesis';
import type { TeachingPrecheck } from '../teaching-precheck.service';

const noul = (value: number) => ({ type: 'noul', noul: value });
const need = { type: 'choice', choice: 'continue', probabilities: { continue: 0.9, other: 0.1 } };

describe('teaching-precheck observe 语义', () => {
  afterEach(() => {
    delete process.env.TEACHING_PRECHECK_MODE;
  });

  it('observe 永远返回 null，即使调用方声明 forIntentGates', async () => {
    process.env.TEACHING_PRECHECK_MODE = 'observe';
    const decideImpl = jest.fn(async () => ({
      model: 'stub',
      provider: 'stub',
      answers: { need, end_lesson_request: noul(0.95) },
    }));
    const value = await resolveTeachingPrecheckForTurn({
      messages: [{ role: 'user', content: '今天就到这儿吧' }],
      options: { decideImpl: decideImpl as never },
      forIntentGates: true,
    });
    expect(value).toBeNull();
    await new Promise((resolve) => setImmediate(resolve));
    expect(decideImpl).toHaveBeenCalledTimes(1);
  });

  it('shadow + forIntentGates 返回判定；shadow 默认仍返回 null', async () => {
    process.env.TEACHING_PRECHECK_MODE = 'shadow';
    const decideImpl = jest.fn(async () => ({
      model: 'stub',
      provider: 'stub',
      answers: { need, end_lesson_request: noul(0.95) },
    }));
    const hidden = await resolveTeachingPrecheckForTurn({
      messages: [{ role: 'user', content: '今天就到这儿吧' }],
      options: { decideImpl: decideImpl as never },
    });
    expect(hidden).toBeNull();
    await new Promise((resolve) => setImmediate(resolve));

    const exposed = await resolveTeachingPrecheckForTurn({
      messages: [{ role: 'user', content: '今天就到这儿吧' }],
      options: { decideImpl: decideImpl as never },
      forIntentGates: true,
    });
    expect(exposed?.endLessonRequest).toBe(true);
  });
});

describe('schema hypothesis 去重', () => {
  beforeEach(() => resetSchemaHypothesisSignals());
  const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

  it('回合前 precheck 已命中时直接复用信号，不再发第二次判定', async () => {
    const decideImpl = jest.fn();
    const preTurnPrecheck = { schemaChangeRequest: true, schemaChangeConfidence: 0.93 } as unknown as TeachingPrecheck;
    enqueueSchemaHypothesisDetection({
      sessionId: 's-reuse',
      revision: 8,
      learnerMessage: '把财务复核挪到部门经理前面',
      teacherReply: '可以',
      boardPresent: true,
      preTurnPrecheck,
    }, { decideImpl: decideImpl as never });
    await wait();
    expect(decideImpl).not.toHaveBeenCalled();
    expect(resolveSchemaHypothesisState({
      sessionId: 's-reuse',
      previousRevision: 8,
      previousState: null,
      messageCount: 10,
      checkpointTouched: false,
      phaseChanged: false,
    }).active).toBe(true);
  });

  it('未命中时仅携带 schema_change_request 一个问题发起判定', async () => {
    const decideImpl = jest.fn(async (request: { questions: Record<string, unknown> }) => {
      expect(Object.keys(request.questions)).toEqual(['schema_change_request']);
      return {
        model: 'stub',
        provider: 'stub' as const,
        answers: { schema_change_request: noul(0.9) },
      };
    });
    enqueueSchemaHypothesisDetection({
      sessionId: 's-single',
      revision: 3,
      learnerMessage: '把财务复核挪到部门经理前面',
      teacherReply: '可以',
      boardPresent: true,
    }, { decideImpl: decideImpl as never });
    await wait();
    expect(decideImpl).toHaveBeenCalledTimes(1);
    expect(resolveSchemaHypothesisState({
      sessionId: 's-single',
      previousRevision: 3,
      previousState: null,
      messageCount: 10,
      checkpointTouched: false,
      phaseChanged: false,
    }).active).toBe(true);
  });
});
