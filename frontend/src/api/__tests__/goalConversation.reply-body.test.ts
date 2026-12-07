// @vitest-environment node
/**
 * JSON（非流式）回复通道的请求体回归。
 *
 * 静态前置自测退役后，确认请求只携带 `confirmProposal` 与资料口径；
 * 这里锁住请求体，防止已退役的 `probeAnswers` 字段被重新接回。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const http = vi.hoisted(() => ({
  post: vi.fn(),
  get: vi.fn(),
  delete: vi.fn(),
}));

vi.mock('@/utils/api', () => ({
  default: http,
  AI_REQUEST_TIMEOUT: 120_000,
}));

// 该模块同时导出 SSE 版本；本文件只测非流式，mock 掉以免加载真实传输层。
vi.mock('@/utils/sse', () => ({ streamSsePost: vi.fn() }));

import { replyGoalConversation } from '../goalConversation';

function envelope(text = '好的') {
  return {
    success: true,
    data: {
      userVisible: text,
      internal: {
        core: { conversationId: 'gc_1', stage: 'proposing', confidence: 0.8, isCompleted: false },
        ext: { goalConversation: { understanding: {}, quickReplies: [] } },
      },
      renderHints: { quickReplies: [] },
      schemaVersion: 'agent-output-v1',
      meta: {},
    },
  };
}

describe('replyGoalConversation 的 JSON 请求体', () => {
  beforeEach(() => {
    http.post.mockReset();
  });

  it('确认时只携带 confirmProposal，不再带已退役的 probeAnswers', async () => {
    http.post.mockResolvedValueOnce(envelope());

    await replyGoalConversation('gc_1', '确认并生成路径', { confirmProposal: true });

    expect(http.post).toHaveBeenCalledTimes(1);
    const [url, body, config] = http.post.mock.calls[0];
    expect(url).toBe('/goal-conversation/gc_1/reply');
    expect(body).toEqual({
      input: { text: '确认并生成路径' },
      contextMode: 'recent',
      confirmProposal: true,
    });
    expect(config).toMatchObject({ timeout: 120_000 });
  });
});