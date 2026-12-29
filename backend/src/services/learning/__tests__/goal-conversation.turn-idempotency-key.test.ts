/**
 * D2-06 回归：pendingUserTurn 回合幂等先比较 Idempotency-Key，再按内容哈希判定重试。
 * 病灶：只比 replyHash 时，同文本 + 新 key 被当作重试吞掉新用户消息；路由层却已按新 key
 * 起新 in-flight 任务，导致恢复态错位甚至并发跑两个模型回合。
 */
import { hashTurnReply, resolveUserTurnAppend } from '../goal-conversation.helpers';

const TEXT = '我想学会做手冲咖啡';

function makeData(extra: Record<string, unknown> = {}) {
  return {
    messages: [
      { role: 'user', content: TEXT },
      { role: 'ai', content: '上一轮旧 AI 回复' },
    ],
    pendingUserTurn: {
      replyHash: hashTurnReply(TEXT),
      idempotencyKey: 'key-old',
      action: 'reply',
      at: 100,
    },
    ...extra,
  } as Record<string, unknown>;
}

describe('D2-06 resolveUserTurnAppend：key 优先的回合幂等', () => {
  it('同文本 + 同 key → 视为重试：不追加用户消息、弹出未交付的末尾 AI 回复、保留旧 key', () => {
    const data = makeData();
    const before = (data.messages as Array<Record<string, unknown>>).length;

    const shouldAppend = resolveUserTurnAppend(data, TEXT, 'key-old', 'reply');

    expect(shouldAppend).toBe(false);
    expect((data.messages as Array<Record<string, unknown>>).length).toBe(before - 1);
    expect((data.messages as Array<Record<string, unknown>>)[0]).toEqual({ role: 'user', content: TEXT });
    expect(data.pendingUserTurn).toMatchObject({ idempotencyKey: 'key-old', action: 'reply', at: 100 });
  });

  it('同文本 + 新 key → 视为新回合：返回 true、覆写 pendingUserTurn，不弹出旧 AI 回复', () => {
    const data = makeData();
    const before = [...(data.messages as Array<Record<string, unknown>>)];

    const shouldAppend = resolveUserTurnAppend(data, TEXT, 'key-new', 'reply');

    expect(shouldAppend).toBe(true);
    expect(data.messages).toEqual(before);
    expect(data.pendingUserTurn).toEqual({
      replyHash: hashTurnReply(TEXT),
      idempotencyKey: 'key-new',
      action: 'reply',
      at: expect.any(Number),
    });
    expect((data.pendingUserTurn as { at: number }).at).toBeGreaterThan(100);
  });

  it('同文本 + 新 key 且动作不同 → 新回合并覆写新 action', () => {
    const data = makeData();

    expect(resolveUserTurnAppend(data, TEXT, 'key-new', 'confirm')).toBe(true);

    expect(data.pendingUserTurn).toMatchObject({ idempotencyKey: 'key-new', action: 'confirm' });
  });

  it('本次未带 key（旧客户端/存量恢复）→ 仍按哈希判定重试，不吞成新回合并保留旧 key', () => {
    const data = makeData();

    expect(resolveUserTurnAppend(data, TEXT)).toBe(false);

    expect(data.pendingUserTurn).toMatchObject({ idempotencyKey: 'key-old', at: 100 });
  });

  it('旧 pending 无 key、首次重试带 key → 按哈希判重试并补写 key（存量兼容）', () => {
    const data = makeData({
      pendingUserTurn: { replyHash: hashTurnReply(TEXT), action: 'reply', at: 100 },
    });

    expect(resolveUserTurnAppend(data, TEXT, 'key-backfill', 'reply')).toBe(false);

    expect(data.pendingUserTurn).toMatchObject({ idempotencyKey: 'key-backfill', replyHash: hashTurnReply(TEXT) });
  });

  it('不同文本 + 新 key → 新回合覆写 pendingUserTurn', () => {
    const data = makeData();

    expect(resolveUserTurnAppend(data, '换个方向学拉花', 'key-new', 'reply')).toBe(true);

    expect(data.pendingUserTurn).toEqual({
      replyHash: hashTurnReply('换个方向学拉花'),
      idempotencyKey: 'key-new',
      action: 'reply',
      at: expect.any(Number),
    });
  });
});
