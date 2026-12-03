/**
 * StartLux Decision provider 的协议适配（SystemOne）。
 *
 * 上游只接受 instructions、不接受 question；这里锁住三件事：
 * 1. question 文案并入 instructions 后下发；
 * 2. question 字段不出现在请求体；
 * 3. provider 用 Bearer 密钥 + 目录端点 + 指定模型调用。
 */

const getInfraModelConfigSync = jest.fn();

jest.mock('../../embedding/infra-config.service', () => ({
  getInfraModelConfigSync: (...args: unknown[]) => getInfraModelConfigSync(...args),
}));

const postDecision = jest.fn();
jest.mock('../providers/shared', () => ({
  ...jest.requireActual('../providers/shared'),
  postDecision: (...args: unknown[]) => postDecision(...args),
}));

import { buildQuestions } from '../providers/shared';
import { StartLuxDecisionProvider } from '../providers/startlux';

describe('StartLux Decision provider', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getInfraModelConfigSync.mockReturnValue({
      source: 'db',
      decision: {
        provider: 'startlux',
        endpoint: 'https://decision.startlux.com/v1/systemone',
        apiKey: 'sk-test',
        model: 'startlux-decision-27b-autothink',
      },
    });
  });

  it('question 并入 instructions，且请求体不出现 question 字段', () => {
    const questions = buildQuestions(
      {
        state: '材料',
        questions: {
          q1: {
            type: 'choice',
            question: '是否可答？',
            instructions: '按材料证据判断',
            criteria: { yes: '可答', no: '不可答' },
          },
        },
      },
      'instructions'
    );
    expect(questions.q1).toEqual({
      type: 'choice',
      instructions: '是否可答？\n按材料证据判断',
      criteria: { yes: '可答', no: '不可答' },
    });
    expect(questions.q1).not.toHaveProperty('question');
  });

  it('默认模式保持 question/instructions 双字段（其它 SystemOne 实现不受影响）', () => {
    const questions = buildQuestions(
      { state: '材料', questions: { q1: { type: 'noul', question: '是否中文？' } } },
      'question'
    );
    expect(questions.q1).toMatchObject({ type: 'noul', question: '是否中文？' });
  });

  it('调用带上 Bearer 密钥、目录端点、模型与 instructions 模式', async () => {
    postDecision.mockResolvedValue({
      model: 'startlux-decision-27b-autothink',
      answers: { q1: { type: 'choice', choice: 'no', probabilities: { yes: 0.1, no: 0.9 } } },
    });
    const provider = new StartLuxDecisionProvider();
    expect(provider.isConfigured()).toBe(true);

    const result = await provider.decide(
      { state: '材料', questions: { q1: { type: 'choice', instructions: '判断', criteria: { yes: '是', no: '否' } } } },
      { timeoutMs: 5000 }
    );

    expect(result.answers.q1.choice).toBe('no');
    const [options, request] = postDecision.mock.calls[0];
    expect(options).toMatchObject({
      url: 'https://decision.startlux.com/v1/systemone',
      headers: { Authorization: 'Bearer sk-test' },
      model: 'startlux-decision-27b-autothink',
      timeoutMs: 5000,
      questionMode: 'instructions',
    });
    expect(request.state).toBe('材料');
  });

  it('缺密钥时判为未配置', () => {
    getInfraModelConfigSync.mockReturnValue({
      source: 'db',
      decision: {
        provider: 'startlux',
        endpoint: 'https://decision.startlux.com/v1/systemone',
        apiKey: '',
        model: 'startlux-decision-27b-autothink',
      },
    });
    const provider = new StartLuxDecisionProvider();
    expect(provider.isConfigured()).toBe(false);
  });
});
