import {
  countPreviousTeachingAssistantTurns,
  countTeachingAssistantTurns,
  isPeerSideChatMessage,
  lastMainAssistantMessage,
  mainAssistantMessages,
  withoutPeerSideChat,
} from '../teaching-main-transcript';

const messages = [
  { role: 'assistant', content: '欢迎来到本节', analysis: { openingMode: 'example-first' } },
  { role: 'assistant', content: '老师第 1 次主回复', analysis: { understanding: 0.7 } },
  { role: 'user', content: '问伴学', peer: true },
  { role: 'assistant', content: '伴学的类比回答', peer: true },
  { role: 'assistant', content: '老师第 2 次主回复', analysis: { understanding: 0.8 } },
];

describe('伴学消息与主课堂教学回合隔离（2026-12-19）', () => {
  it('伴学 user/assistant 消息带 peer:true，且只有伴学 assistant 会被识别', () => {
    expect(messages.filter(isPeerSideChatMessage)).toHaveLength(2);
    expect(isPeerSideChatMessage(messages[1])).toBe(false);
  });

  it('teachingTurns 只数主课堂 assistant（含 welcome），不数伴学', () => {
    expect(countTeachingAssistantTurns(messages)).toBe(3);
    expect(countPreviousTeachingAssistantTurns(messages)).toBe(2);
  });

  it('首轮前用过伴学：上一轮教学回复数仍是 0（不会把课堂误判成存量课堂）', () => {
    const peerBeforeFirst = [messages[0], messages[2], messages[3]];
    expect(countPreviousTeachingAssistantTurns(peerBeforeFirst)).toBe(0);
    expect(countTeachingAssistantTurns(peerBeforeFirst)).toBe(1);
  });

  it('伴学不进入主导师历史 / 不作为“老师上一句”', () => {
    const peerBeforeFirst = [messages[0], messages[2], messages[3]];
    const main = withoutPeerSideChat(messages);
    expect(main.every((m) => !m.peer)).toBe(true);
    expect(main).toHaveLength(3);
    expect(mainAssistantMessages(messages).map((m) => m.content)).toEqual([
      '欢迎来到本节', '老师第 1 次主回复', '老师第 2 次主回复',
    ]);
    expect(lastMainAssistantMessage(messages)?.content).toBe('老师第 2 次主回复');
    expect(lastMainAssistantMessage(peerBeforeFirst)?.content).toBe('欢迎来到本节');
  });
});
