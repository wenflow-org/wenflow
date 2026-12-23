/**
 * R14：确认入口方位话术归一。
 * 入口固定在对话下方、输入框上方（.proposal-invite）；模型/历史消息里的「点旁边的
 * 『查看并确认』要在渲染前统一改成「点下方的『查看并确认』」，多种写法都要覆盖。
 */
import { describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => ({
  streamStartGoalConversation: vi.fn(),
  streamReplyGoalConversation: vi.fn(),
  streamRegenerateGoalConversation: vi.fn(),
  startGoalConversation: vi.fn(),
  replyGoalConversation: vi.fn(),
  regenerateGoalConversation: vi.fn(),
  getGoalConversation: vi.fn(),
  deleteGoalConversation: vi.fn()
}));
vi.mock('@/api/goalConversation', () => apiMock);

import { normalizeGoalActionWording } from '../goal-conversation/goalWording';
import { useGoalLive } from '../useGoalLive';

describe('目标规划确认入口方位话术归一（R14）', () => {
  it('各种「旁边的/右侧的…查看并确认」统一改成「点下方的『查看并确认』」', () => {
    const cases: Array<[string, string]> = [
      ['确认没问题就点旁边的「查看并确认」。', '确认没问题就点下方的「查看并确认」。'],
      ['确认没问题的话，直接点旁边的「查看并确认」就可以开始生成路径', '确认没问题的话，直接点下方的「查看并确认」就可以开始生成路径'],
      ['点一下旁边的『查看并确认』就能往下走', '点下方的「查看并确认」就能往下走'],
      ['然后点击右侧的查看并确认', '然后点下方的「查看并确认」'],
      ['准备好了就点左侧的「查看方案并确认」', '准备好了就点下方的「查看并确认」'],
    ];
    for (const [input, expected] of cases) expect(normalizeGoalActionWording(input), input).toBe(expected);
  });

  it('本来就正确/未指方位的句子不动（幂等）', () => {
    for (const text of [
      '确认没问题就点下方的「查看并确认」。',
      '点「查看并确认」就能往下走。',
      '看过后点「查看并确认」即可。',
      '你可以继续补充，也可以调整方向。',
    ]) {
      expect(normalizeGoalActionWording(text)).toBe(text);
      expect(normalizeGoalActionWording(normalizeGoalActionWording(text))).toBe(text);
    }
  });

  it('恢复快照的 AI 消息与流式终态 userVisible 都按真实方位渲染', async () => {
    apiMock.getGoalConversation.mockReset();
    apiMock.streamReplyGoalConversation.mockReset();
    const envelope = (userVisible: string, messages?: Array<{ role: 'user' | 'ai'; content: string; time: string }>) => ({
      userVisible,
      internal: {
        core: { conversationId: 'gc_wording', stage: 'proposing', confidence: 0.8, isCompleted: false },
        ext: { goalConversation: { understanding: {}, quickReplies: [] } },
      },
      renderHints: { quickReplies: [] },
      schemaVersion: 'agent-output-v1',
      meta: { source: 'test', timestamp: new Date().toISOString(), ...(messages ? { messages } : {}) },
    });
    const live = useGoalLive();
    live.reset();
    // 1) 历史会话恢复：已落库的旧 AI 回复（DB 里仍是旧话术）渲染时归一
    apiMock.getGoalConversation.mockResolvedValueOnce(envelope('', [
      { role: 'user', content: '我想系统学逻辑', time: '2026-12-21T00:00:00.000Z' },
      { role: 'ai', content: '确认没问题就点旁边的「查看并确认」就能往下走。', time: '2026-12-21T00:00:20.000Z' },
    ]));
    await live.resumeById('gc_wording');
    expect(live.messages.find((m) => m.role === 'ai')?.content).toBe('确认没问题就点下方的「查看并确认」就能往下走。');
    // 2) 新流式终态：userVisible 同样归一
    apiMock.streamReplyGoalConversation.mockResolvedValueOnce(envelope('好的，点旁边的「查看并确认」就可以开始。'));
    await live.send('按这个来');
    const ai = live.messages.filter((m) => m.role === 'ai');
    expect(ai[ai.length - 1]?.content).toBe('好的，点下方的「查看并确认」就可以开始。');
    live.reset();
  });
});
