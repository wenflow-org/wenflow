/**
 * 入口链接上的专题引用（学习者对专题无感）在 useGoalLive 里的契约。
 *
 * 1. 页面同步来的引用（slug，可选口令）只在 start 上原样透传：SSE 与非流式兜底两条通道同口径；
 *    没有口令时不发明文 topicCode 键。
 * 2. 没有引用时不携带任何专题键，请求体与改动前逐键相同。
 * 3. 挂载列表始终上送本页的显式口径（没挂就是 []）：它只代表学习者自己的资料，
 *    专题会话的包内资料由服务端作底座合并，前端不再为专题让 materialIds 缺省。
 * 4. 回复 / 确认通道不携带专题引用（归属已由服务端落库）。
 * 5. 重进已有会话：挂载口径照旧从恢复信封还原，前端不再保存专题归属。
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

import { useGoalLive } from '../useGoalLive';
import type { GoalConversationEnvelope } from '@/api/goalConversation';

function makeEnvelope(overrides: Partial<GoalConversationEnvelope> = {}): GoalConversationEnvelope {
  return {
    userVisible: '官方回复',
    internal: {
      core: {
        conversationId: 'gc_1',
        stage: 'understanding',
        confidence: 0.5,
        isCompleted: false
      },
      ext: { goalConversation: { understanding: {}, quickReplies: [] } }
    },
    renderHints: { quickReplies: [] },
    schemaVersion: 'agent-output-v1',
    meta: { source: 'test', timestamp: new Date().toISOString() },
    ...overrides
  } as GoalConversationEnvelope;
}

type StartOptions = { materialIds?: string[]; topicSlug?: string; topicCode?: string; topicPackId?: string };

function optionsOf(mock: { mock: { calls: unknown[][] } }, callIndex?: number): StartOptions {
  const calls = mock.mock.calls;
  const call = calls[callIndex ?? calls.length - 1];
  expect(call, '请求应被调用').toBeTruthy();
  return call?.[1] as StartOptions;
}

describe('useGoalLive：入口链接上的专题引用', () => {
  it('带链接引用开始：上送 topicSlug，没有口令时不发明文 topicCode 键', async () => {
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(makeEnvelope());
    const live = useGoalLive();
    live.reset();
    live.setTopicEntryRef({ slug: 'adult-attachment' });

    await live.send('想系统学二次函数');

    const options = optionsOf(apiMock.streamStartGoalConversation);
    expect(options.topicSlug).toBe('adult-attachment');
    expect(options).not.toHaveProperty('topicCode');
    expect(options).not.toHaveProperty('topicPackId');
  });

  it('带口令的链接引用：topicSlug 与 topicCode 一起上送', async () => {
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(makeEnvelope());
    const live = useGoalLive();
    live.reset();
    live.setTopicEntryRef({ slug: 'adult-attachment', code: 'ab12' });

    await live.send('想系统学二次函数');

    const options = optionsOf(apiMock.streamStartGoalConversation);
    expect(options.topicSlug).toBe('adult-attachment');
    expect(options.topicCode).toBe('ab12');
  });

  it('普通对话（无引用）：不携带任何专题键，挂载口径与改动前一致', async () => {
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(makeEnvelope());
    const live = useGoalLive();
    live.reset();
    live.setTopicEntryRef(null);

    await live.send('想学 SQL');

    const options = optionsOf(apiMock.streamStartGoalConversation);
    expect(options).not.toHaveProperty('topicSlug');
    expect(options).not.toHaveProperty('topicCode');
    expect(options).not.toHaveProperty('topicPackId');
    expect(options.materialIds).toEqual([]);
  });

  it('挂载列表始终上送本页的显式口径：没挂个人资料就是 []，不再为专题让 materialIds 缺省', async () => {
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(makeEnvelope());
    const live = useGoalLive();
    live.reset();
    live.setTopicEntryRef({ slug: 'adult-attachment' });

    await live.send('想系统学二次函数');

    expect(optionsOf(apiMock.streamStartGoalConversation).materialIds).toEqual([]);
  });

  it('挂了个人资料：显式列表照常上送，引用同时带上', async () => {
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(makeEnvelope());
    const live = useGoalLive();
    live.reset();
    live.setTopicEntryRef({ slug: 'adult-attachment' });
    live.setAttachedMaterials(['m_1', 'm_2']);

    await live.send('想系统学二次函数');

    const options = optionsOf(apiMock.streamStartGoalConversation);
    expect(options.materialIds).toEqual(['m_1', 'm_2']);
    expect(options.topicSlug).toBe('adult-attachment');
  });

  it('SSE 传输失败回退非流式：同一份引用与挂载列表再发一次', async () => {
    apiMock.streamStartGoalConversation.mockRejectedValueOnce({ transport: true });
    apiMock.startGoalConversation.mockResolvedValueOnce(makeEnvelope());
    const live = useGoalLive();
    live.reset();
    live.setTopicEntryRef({ slug: 'adult-attachment', code: 'ab12' });

    await live.send('想系统学二次函数');

    expect(apiMock.startGoalConversation).toHaveBeenCalledWith('想系统学二次函数', {
      materialIds: [],
      topicSlug: 'adult-attachment',
      topicCode: 'ab12',
      idempotencyKey: expect.any(String)
    });
  });

  it('回复与确认通道不携带专题引用（归属已由服务端落库）', async () => {
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(makeEnvelope());
    apiMock.streamReplyGoalConversation.mockResolvedValue(makeEnvelope());
    const live = useGoalLive();
    live.reset();
    live.setTopicEntryRef({ slug: 'adult-attachment' });

    await live.send('想系统学二次函数');
    await live.send('再补充一句');
    await live.confirm();

    const replyOptions = optionsOf(apiMock.streamReplyGoalConversation, 0);
    expect(replyOptions).not.toHaveProperty('topicSlug');
    expect(replyOptions).not.toHaveProperty('topicCode');
    const confirmOptions = optionsOf(apiMock.streamReplyGoalConversation, 1);
    expect(confirmOptions).not.toHaveProperty('topicSlug');
    expect(confirmOptions).not.toHaveProperty('topicCode');
  });

  it('重进已有会话：挂载列表从恢复信封还原，前端不再保存专题归属', async () => {
    apiMock.getGoalConversation.mockResolvedValueOnce(makeEnvelope({
      internal: {
        core: {
          conversationId: 'gc_1',
          stage: 'understanding',
          confidence: 0.5,
          isCompleted: false
        },
        ext: {
          goalConversation: {
            understanding: {},
            quickReplies: [],
            materialIds: ['m_1', 'pk_1'],
            topicPackId: 'tp_1'
          }
        }
      } as GoalConversationEnvelope['internal']
    }));
    const live = useGoalLive();
    live.reset();

    const ok = await live.resumeById('gc_1');

    expect(ok).toBe(true);
    expect(live.attachedMaterialIds).toEqual(['m_1', 'pk_1']);
    expect(live).not.toHaveProperty('topicPackId');
  });

  it('存量会话（信封 materialIds 为 null）：保持「未声明」语义，不写成显式空口径', async () => {
    apiMock.getGoalConversation.mockResolvedValueOnce(makeEnvelope({
      internal: {
        core: {
          conversationId: 'gc_legacy',
          stage: 'understanding',
          confidence: 0.5,
          isCompleted: false
        },
        ext: { goalConversation: { understanding: {}, quickReplies: [], materialIds: null } }
      } as GoalConversationEnvelope['internal']
    }));
    const live = useGoalLive();
    live.reset();

    await live.resumeById('gc_legacy');

    expect(live.attachedMaterialIds).toBeUndefined();
  });
});
