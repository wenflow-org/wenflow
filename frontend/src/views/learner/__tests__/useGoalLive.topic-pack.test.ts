/**
 * 开放专题包入口（C 端小入口）状态机测试。
 *
 * 口径：
 * 1. 从专题入口开始（setTopicPack）→ start 请求带 topicPackId；
 *    未挂任何个人资料时**不**带 materialIds（显式 [] 会把服务端的包内自动挂载挡掉）。
 * 2. 用户另挂了个人资料 → 显式列表照常上传（显式优先），topicPackId 同时带上。
 * 3. reset（新目标）清掉专题归属，后续会话回到普通对话。
 * 4. 重进已有会话：从恢复信封还原 topicPackId 与挂载口径（不再把挂载状态读丢）。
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
        conversationId: 'gc_topic_1',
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

function startOptionsOf(callIndex?: number) {
  const calls = apiMock.streamStartGoalConversation.mock.calls as unknown[][];
  const idx = callIndex ?? calls.length - 1;
  const call = calls[idx];
  expect(call, 'streamStartGoalConversation 应被调用').toBeTruthy();
  return call?.[1] as { materialIds?: string[]; topicPackId?: string };
}

describe('useGoalLive 专题包入口', () => {
  it('专题入口开始：带 topicPackId，且未挂个人资料时不传 materialIds（让服务端自动挂包内全集）', async () => {
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(makeEnvelope());
    const live = useGoalLive();
    live.reset();
    live.setTopicPack('tp_1');

    await live.send('想系统学二次函数');

    const options = startOptionsOf();
    expect(options.topicPackId).toBe('tp_1');
    expect(options.materialIds).toBeUndefined();
  });

  it('用户另挂了个人资料：显式列表照常上传（显式优先），topicPackId 同时带上', async () => {
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(makeEnvelope());
    const live = useGoalLive();
    live.reset();
    live.setTopicPack('tp_1');
    live.setAttachedMaterials(['m_1', 'm_2']);

    await live.send('想系统学二次函数');

    const options = startOptionsOf();
    expect(options.topicPackId).toBe('tp_1');
    expect(options.materialIds).toEqual(['m_1', 'm_2']);
  });

  it('普通对话（未设专题）：不额外携带 topicPackId，挂载口径与今天一致', async () => {
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(makeEnvelope());
    const live = useGoalLive();
    live.reset();

    await live.send('想学 SQL');

    const options = startOptionsOf();
    expect(options.topicPackId).toBeUndefined();
    expect(options.materialIds).toEqual([]);
  });

  it('reset（开始另一个目标）清掉专题归属', async () => {
    const live = useGoalLive();
    live.reset();
    live.setTopicPack('tp_1');
    expect(live.topicPackId).toBe('tp_1');

    live.reset();
    expect(live.topicPackId).toBeNull();
  });

  it('重进已有会话：从恢复信封还原 topicPackId 与挂载列表', async () => {
    apiMock.getGoalConversation.mockResolvedValueOnce(makeEnvelope({
      internal: {
        core: {
          conversationId: 'gc_topic_1',
          stage: 'understanding',
          confidence: 0.5,
          isCompleted: false
        },
        ext: {
          goalConversation: {
            understanding: {},
            quickReplies: [],
            materialIds: ['m_1'],
            topicPackId: 'tp_1'
          }
        }
      } as GoalConversationEnvelope['internal']
    }));
    const live = useGoalLive();
    live.reset();

    const ok = await live.resumeById('gc_topic_1');

    expect(ok).toBe(true);
    expect(live.topicPackId).toBe('tp_1');
    expect(live.attachedMaterialIds).toEqual(['m_1']);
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
        ext: { goalConversation: { understanding: {}, quickReplies: [], materialIds: null, topicPackId: null } }
      } as GoalConversationEnvelope['internal']
    }));
    const live = useGoalLive();
    live.reset();

    await live.resumeById('gc_legacy');

    expect(live.topicPackId).toBeNull();
    expect(live.attachedMaterialIds).toBeUndefined();
  });
});
