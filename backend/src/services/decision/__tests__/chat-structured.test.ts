/**
 * Chat-Structured Judge Provider 的提示词/输出解析单测（不触网）。
 */
import {
  buildChatJudgeMessages,
  parseChatJudgeOutput,
} from '../providers/chat-structured';
import type { DecisionRequest } from '../types';

const request: DecisionRequest = {
  state: { 题目: '1+1=?', 学生作答: '2' },
  questions: {
    verdict: {
      type: 'choice',
      question: '作答是否正确？',
      instructions: '只按数学事实判断',
      criteria: { pass: '正确', fail: '错误' },
    },
    confidence: {
      type: 'noul',
      instructions: '给出 0~1 概率',
    },
  },
};

describe('chat-structured judge provider', () => {
  it('请求消息包含全部问题 id、判定口径与 JSON 输出约束', () => {
    const messages = buildChatJudgeMessages(request);
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('system');
    expect(String(messages[0].content)).toContain('{"answers"');
    const user = String(messages[1].content);
    expect(user).toContain('verdict');
    expect(user).toContain('confidence');
    expect(user).toContain('只按数学事实判断');
    expect(user).toContain('pass');
  });

  it('解析裸 JSON 与 markdown 围栏 JSON', () => {
    const raw = '{"answers":{"verdict":{"type":"choice","choice":"pass","probabilities":{"pass":0.95,"fail":0.05}},"confidence":{"type":"noul","noul":0.9}}}';
    const parsed = parseChatJudgeOutput(raw, request);
    expect(parsed.verdict.choice).toBe('pass');
    expect(parsed.verdict.probabilities).toEqual({ pass: 0.95, fail: 0.05 });
    expect(parsed.confidence.noul).toBe(0.9);

    const fenced = '```json\n' + raw + '\n```';
    expect(parseChatJudgeOutput(fenced, request).verdict.choice).toBe('pass');
  });

  it('choice 缺失时从 probabilities 取最大项；数字简写按 noul 解析', () => {
    const parsed = parseChatJudgeOutput(
      '{"answers":{"verdict":{"probabilities":{"pass":0.2,"fail":0.8}},"confidence":0.7}}',
      request
    );
    expect(parsed.verdict.choice).toBe('fail');
    expect(parsed.confidence).toEqual({ type: 'noul', noul: 0.7 });
  });

  it('空内容 / 非 JSON / 无任何答案都抛错', () => {
    expect(() => parseChatJudgeOutput('', request)).toThrow();
    expect(() => parseChatJudgeOutput('not json', request)).toThrow();
    expect(() => parseChatJudgeOutput('{"answers":{}}', request)).toThrow();
  });
});
