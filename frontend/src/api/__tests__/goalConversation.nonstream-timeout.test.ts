// @vitest-environment node
/**
 * r2：首轮 60–90s 截断排查——非流式回退通道的 axios 超时必须是 AI_REQUEST_TIMEOUT(300s)，
 * 而不是实例默认 60s；start/reply/regenerate 三条回退路径都要显式覆盖并复用同一幂等键。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/sse', () => ({ streamSsePost: vi.fn() }));

import api, { AI_REQUEST_TIMEOUT } from '@/utils/api';
import {
  startGoalConversation,
  replyGoalConversation,
  regenerateGoalConversation,
} from '../goalConversation';

function envelope() {
  return {
    userVisible: '好的',
    internal: {
      core: { conversationId: 'gc_1', stage: 'understanding', confidence: 0.5, isCompleted: false },
      ext: { goalConversation: { understanding: {}, quickReplies: [] } },
    },
    renderHints: { quickReplies: [] },
    schemaVersion: 'agent-output-v1',
    meta: { source: 'test', timestamp: new Date().toISOString() },
  };
}

describe('goal 非流式回退超时口径（r2）', () => {
  let postSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // 拦截器在真实 axios 实例上解包 response.data → 返回 { data: envelope }
    postSpy = vi.spyOn(api, 'post').mockResolvedValue({ data: envelope() } as never);
  });

  afterEach(() => {
    postSpy.mockRestore();
  });

  it('AI_REQUEST_TIMEOUT 至少覆盖后端 180s 回合硬上限 + 余量（当前 300s）', () => {
    expect(AI_REQUEST_TIMEOUT).toBeGreaterThanOrEqual(240_000);
    expect(AI_REQUEST_TIMEOUT).toBe(300_000);
  });

  it('start/reply/regenerate 非流式回退都按 AI_REQUEST_TIMEOUT 发请求，并带同一 Idempotency-Key', async () => {
    await startGoalConversation('我想学贝叶斯', { idempotencyKey: 'k-start' });
    await replyGoalConversation('gc_1', '我零基础', { idempotencyKey: 'k-reply' });
    await regenerateGoalConversation('gc_1', '再补充一点', { idempotencyKey: 'k-regen' });

    const keys = ['k-start', 'k-reply', 'k-regen'];
    keys.forEach((key, i) => {
      const [, , config] = (postSpy.mock.calls as unknown as Array<[string, unknown, { timeout?: number; headers?: Record<string, string> }]>)[i];
      expect(config.timeout).toBe(AI_REQUEST_TIMEOUT);
      expect(config.timeout).toBeGreaterThanOrEqual(180_000);
      expect(config.headers?.['Idempotency-Key']).toBe(key);
    });
  });
});