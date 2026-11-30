/**
 * teaching-observer：归一化与载荷组装的契约。
 *
 * 两条口径必须与 speaker 侧（skills/teaching-turn 的 normalizeRsmAttempts /
 * normalizeSelfAssessmentSignal）一致——shadow 阶段要拿两边的值对账，口径不同就没法比。
 */
const mockCallPrompt = jest.fn();

jest.mock('../../../composers/prompt-composer', () => ({
  callPrompt: (...args: unknown[]) => mockCallPrompt(...args),
}));

import {
  buildObservationPayload,
  normalizeTurnObservation,
  observeTurn,
  teachingObserverDefinition,
  type TurnObservation,
  type TurnObservationInput,
} from '../index';

function input(overrides: Partial<TurnObservationInput> = {}): TurnObservationInput {
  return {
    learnerMessage: '我先按常规观察记录处理，再重新填一遍。',
    teacherReply: '好，我们对照一遍关键动作。',
    transcript: [
      { role: 'teacher', content: '我们先看这个动作怎么拆。' },
      { role: 'learner', content: '我觉得要先看观察记录。' },
    ],
    taskMode: 'productiveFailure',
    ...overrides,
  };
}

describe('teaching-observer normalizeTurnObservation', () => {
  it('两个信号都给 → 原样保留（枚举内 / 方法非空）', () => {
    expect(normalizeTurnObservation({
      selfAssessmentSignal: 'low',
      rsmAttempts: [{ method: '先观察再汇总', outcome: 'stuck', evidence: '我不知道怎么汇总' }],
    })).toEqual({
      selfAssessmentSignal: 'low',
      rsmAttempts: [{ method: '先观察再汇总', outcome: 'stuck', evidence: '我不知道怎么汇总' }],
    });
  });

  it('枚举外的自评信号丢弃；没有信号时字段缺省（不是 null / 空串）', () => {
    expect(normalizeTurnObservation({ selfAssessmentSignal: 'very-high' })).toEqual({});
    expect(normalizeTurnObservation({})).toEqual({});
    expect('selfAssessmentSignal' in normalizeTurnObservation({ selfAssessmentSignal: null })).toBe(false);
  });

  it('解法尝试：缺方法的项丢弃，非法 outcome 回落 partial（与 speaker 同口径），evidence 可缺省，最多 6 条', () => {
    const attempts = [
      { method: '方法A', outcome: 'success', evidence: '我做出来了' },
      { method: '   ', outcome: 'success' },
      { method: '方法B', outcome: 'not-a-value' },
      { method: '方法C' },
      ...Array.from({ length: 8 }, (_, index) => ({ method: `多余${index}`, outcome: 'partial' })),
    ];
    const result = normalizeTurnObservation({ rsmAttempts: attempts });
    expect(result.rsmAttempts).toHaveLength(6);
    expect(result.rsmAttempts![0]).toEqual({ method: '方法A', outcome: 'success', evidence: '我做出来了' });
    expect(result.rsmAttempts![1]).toEqual({ method: '方法B', outcome: 'partial', evidence: '' });
    expect(result.rsmAttempts![2]).toEqual({ method: '方法C', outcome: 'partial', evidence: '' });
  });

  it('坏输出（非对象 / 数组 / 字段类型不对）一律得到空结果，不抛', () => {
    expect(normalizeTurnObservation(null)).toEqual({});
    expect(normalizeTurnObservation('high')).toEqual({});
    expect(normalizeTurnObservation([{ selfAssessmentSignal: 'high' }])).toEqual({});
    expect(normalizeTurnObservation({ selfAssessmentSignal: 3, rsmAttempts: '方法A' })).toEqual({});
  });
});

describe('teaching-observer buildObservationPayload', () => {
  it('历史只取最近 6 轮并逐条限长；本轮两段文本各自限长', () => {
    const payload = buildObservationPayload(input({
      learnerMessage: `  ${'长'.repeat(2500)}  `,
      teacherReply: '师'.repeat(2000),
      transcript: Array.from({ length: 10 }, (_, index) => ({
        role: index % 2 === 0 ? 'teacher' as const : 'learner' as const,
        content: `第${index}轮${'文'.repeat(1000)}`,
      })),
    }));
    expect(payload.transcript).toHaveLength(6);
    expect(payload.transcript[0].content.startsWith('第4轮')).toBe(true);
    expect(payload.transcript[0].content).toHaveLength(600);
    expect(payload.learnerMessage).toHaveLength(2000);
    expect(payload.teacherReply).toHaveLength(1500);
  });

  it('taskMode 缺省 / 空串时不进载荷；有值时原样带上', () => {
    expect('taskMode' in buildObservationPayload(input({ taskMode: null }))).toBe(false);
    expect('taskMode' in buildObservationPayload(input({ taskMode: '  ' }))).toBe(false);
    expect(buildObservationPayload(input({ taskMode: ' productiveFailure ' })).taskMode).toBe('productiveFailure');
  });

  it('载荷键序固定（前缀缓存稳定）', () => {
    expect(Object.keys(buildObservationPayload(input()))).toEqual(['learnerMessage', 'teacherReply', 'transcript', 'taskMode']);
  });
});

describe('teaching-observer observeTurn（callPrompt 接线）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('走 skill:teaching-observer 的 ACTIVE prompt，单次尝试不重试，输出经归一化', async () => {
    // callPrompt 的 mock 直接给归一化后的 output；normalizeOutput 钩子另在下方单独断言
    mockCallPrompt.mockResolvedValue({ success: true, output: { selfAssessmentSignal: 'high' } });
    const result = await observeTurn(input({ learnerMessage: ' 这个简单，我懂了 ' }));
    expect(result).toEqual({ success: true, output: { selfAssessmentSignal: 'high' }, duration: 0 });

    type ObserverSpec = {
      agentId: string;
      caller: { skillId: string };
      requireActivePrompt: boolean;
      retryStrategy: { maxAttempts: number };
      normalizeOutput: (parsed: unknown) => TurnObservation;
      validateParsedOutput: (parsed: unknown) => { valid: boolean };
    };
    const [spec, payload] = mockCallPrompt.mock.calls[0] as unknown as [ObserverSpec, TurnObservationInput];
    expect(spec.agentId).toBe('skill:teaching-observer');
    expect(spec.caller).toEqual({ skillId: 'teaching-observer' });
    expect(spec.requireActivePrompt).toBe(true);
    expect(spec.retryStrategy).toEqual({ maxAttempts: 1 });
    expect(payload.learnerMessage).toBe('这个简单，我懂了');
    // 规范化钩子对坏输出容错（归一化不抛）
    expect(spec.normalizeOutput({ rsmAttempts: 'oops' })).toEqual({});
    expect(spec.validateParsedOutput([]).valid).toBe(false);
    expect(spec.validateParsedOutput({}).valid).toBe(true);
  });

  it('callPrompt 失败 → success:false + 固定错误码，不抛', async () => {
    mockCallPrompt.mockResolvedValue({ success: false, error: { message: 'ACTIVE prompt 缺失' } });
    const result = await observeTurn(input());
    expect(result).toEqual({ success: false, duration: 0, error: { code: 'TEACHING_OBSERVER_FAILED', message: 'ACTIVE prompt 缺失' } });
  });

  it('skill 定义：handler-only 形态，输入输出只声明这两个观测字段', () => {
    expect(teachingObserverDefinition.name).toBe('teaching-observer');
    expect(Object.keys(teachingObserverDefinition.outputSchema.properties).sort()).toEqual(['rsmAttempts', 'selfAssessmentSignal']);
    expect(teachingObserverDefinition.inputSchema.properties.learnerMessage.required).toBe(true);
  });
});
