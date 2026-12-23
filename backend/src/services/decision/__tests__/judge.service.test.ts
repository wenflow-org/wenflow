/**
 * 统一判定层（Judge Gateway）单测：
 * - 显式注入 decideImpl 时不触网；
 * - live / observe / off 三种模式语义；
 * - 超时/解析失败统一收敛为 outcome.reason；
 * - policy 环境变量覆盖。
 */
import { runJudgeDefinition, resolveJudgePolicy, classifyJudgeFailure } from '../judge.service';
import type { JudgeDefinition } from '../judge.types';
import type { DecisionRequest } from '../types';

const definition: JudgeDefinition<{ text: string }, { value: boolean }> = {
  id: 'unit-judge',
  label: '单测判定',
  stage: 'admin',
  buildRequest(input): DecisionRequest {
    return {
      state: { 文本: input.text },
      questions: {
        hit: {
          type: 'noul',
          instructions: '是否命中？',
        },
      },
    };
  },
  parse(response, input) {
    const score = response.answers?.hit?.noul;
    if (typeof score !== 'number' || !Number.isFinite(score)) {
      throw new Error('MISSING_HIT');
    }
    return { value: score >= 0.75 };
  },
};

describe('Judge Gateway', () => {
  it('live 模式：注入 decideImpl 返回解析结果与元信息', async () => {
    const decideImpl = jest.fn(async () => ({
      model: 'stub-model',
      provider: 'stub',
      answers: { hit: { type: 'noul' as const, noul: 0.9 } },
    }));
    const outcome = await runJudgeDefinition(definition, { text: 'hello' }, { decideImpl });
    expect(outcome.ok).toBe(true);
    expect(outcome.value).toEqual({ value: true });
    expect(outcome.provider).toBe('stub');
    expect(outcome.model).toBe('stub-model');
    expect(outcome.attempts).toEqual(['injected']);
    expect(outcome.mode).toBe('live');
    expect(decideImpl).toHaveBeenCalledTimes(1);
  });

  it('observe 模式：执行判定但不返回可影响主链的值', async () => {
    const decideImpl = jest.fn(async () => ({
      answers: { hit: { type: 'noul' as const, noul: 0.9 } },
    }));
    const outcome = await runJudgeDefinition(definition, { text: 'hello' }, {
      decideImpl,
      mode: 'observe',
    });
    expect(decideImpl).toHaveBeenCalledTimes(1);
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('observe');
    expect(outcome.value).toBeUndefined();
    expect(outcome.observedValue).toEqual({ value: true });
  });

  it('off 模式：不调用判定实现', async () => {
    const decideImpl = jest.fn();
    const outcome = await runJudgeDefinition(definition, { text: 'hello' }, {
      decideImpl,
      mode: 'off',
    });
    expect(decideImpl).not.toHaveBeenCalled();
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('off');
  });

  it('parse 抛错收敛为 error，不向调用方抛异常', async () => {
    const decideImpl = jest.fn(async () => ({
      answers: { hit: { type: 'noul' as const, noul: Number.NaN } },
    }));
    const outcome = await runJudgeDefinition(definition, { text: 'hello' }, { decideImpl });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('error');
    expect(outcome.error).toBeInstanceOf(Error);
  });

  it('注入实现超时 → reason=timeout', async () => {
    const decideImpl = jest.fn(() => new Promise<never>(() => { /* never resolves */ }));
    const outcome = await runJudgeDefinition(definition, { text: 'hello' }, {
      decideImpl,
      timeoutMs: 10,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('timeout');
  });

  it('policy 读取判定级环境变量覆盖', () => {
    const resolved = resolveJudgePolicy(
      { ...definition, policy: { mode: 'live', timeoutMs: 5000, retries: 0 } },
      {
        env: {
          JUDGE_UNIT_JUDGE_MODE: 'observe',
          JUDGE_UNIT_JUDGE_TIMEOUT_MS: '1200',
          JUDGE_UNIT_JUDGE_RETRIES: '2',
          JUDGE_PROVIDERS: 'chat,systemone',
        } as unknown as NodeJS.ProcessEnv,
      }
    );
    expect(resolved).toMatchObject({
      mode: 'observe',
      timeoutMs: 1200,
      retries: 2,
      providers: ['chat', 'systemone'],
    });
  });

  it('失败原因分类：超时 / 禁用 / 未配置', () => {
    expect(classifyJudgeFailure(Object.assign(new Error('x'), { code: 'ETIMEDOUT' }))).toBe('timeout');
    expect(classifyJudgeFailure(Object.assign(new Error('x'), { code: 'DECISION_DISABLED' }))).toBe('disabled');
    expect(classifyJudgeFailure(Object.assign(new Error('x'), { code: 'DECISION_PROVIDER_NOT_CONFIGURED' }))).toBe('not-configured');
  });
});
