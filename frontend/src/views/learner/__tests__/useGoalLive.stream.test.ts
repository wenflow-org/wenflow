/**
 * useGoalLive 流式渐进渲染状态机测试（P0-1）：
 * - delta 累积 → streamingText 实时增长（用户可见「正在生成」反馈）
 * - final 落地 → streamingText 清空 + 官方消息替换
 * - 会话重置（reset）→ 过期 delta 不写入（代次守卫）
 * - stop() 中止在途流式请求
 */
import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

type GoalEnvelope = {
  userVisible: string;
  internal: {
    core: {
      conversationId?: string | null;
      stage: 'understanding' | 'proposing' | 'ready' | 'completed';
      confidence: number;
      isCompleted: boolean;
      learningPath?: { id: string; status?: string } | null;
    };
    ext: { goalConversation: Record<string, unknown> };
  };
  renderHints: { quickReplies?: Array<{ text: string; icon?: string }> };
  schemaVersion: string;
  meta: Record<string, unknown>;
};

const apiMock = vi.hoisted(() => ({
  streamStartGoalConversation: vi.fn<(_text: string, _opts: unknown, _handlers: { onDelta?: (t: string) => void; signal?: AbortSignal }) => Promise<GoalEnvelope>>(),
  streamReplyGoalConversation: vi.fn<(_cid: string, _text: string, _opts: unknown, _handlers: { onDelta?: (t: string) => void; signal?: AbortSignal }) => Promise<GoalEnvelope>>(),
  streamRegenerateGoalConversation: vi.fn(),
  startGoalConversation: vi.fn(),
  replyGoalConversation: vi.fn(),
  regenerateGoalConversation: vi.fn(),
  getGoalConversation: vi.fn(),
  deleteGoalConversation: vi.fn()
}));

vi.mock('@/api/goalConversation', () => apiMock);

import { useGoalLive } from '../useGoalLive';
import { useGoalStatusCopy } from '@/composables/learning/goal-conversation/useGoalStatusCopy';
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
  };
}

/** 让流式 API 按 delta 序列驱动 onDelta，最后 resolve envelope */
function driveStream(deltas: string[], env: GoalConversationEnvelope) {
  apiMock.streamStartGoalConversation.mockImplementationOnce(
    (_text: string, _opts: unknown, handlers: { onDelta?: (t: string) => void }) => {
      for (const d of deltas) handlers.onDelta?.(d);
      return Promise.resolve(env);
    }
  );
}

describe('useGoalLive 流式渐进渲染', () => {
  it('delta 累积到 streamingText，final 后清空并以官方消息为准', async () => {
    driveStream(['你好，', '我是问流。'], makeEnvelope());
    const live = useGoalLive();
    live.reset();

    await live.send('开始');

    expect(live.streamingText).toBe('');
    expect(live.messages.some((m) => m.role === 'ai' && m.content === '官方回复')).toBe(true);
  });

  it('恢复信封缺少 conversationId 时仍沿用请求的会话 id，避免下一条消息新建会话', async () => {
    apiMock.streamStartGoalConversation.mockClear();
    apiMock.streamReplyGoalConversation.mockClear();
    apiMock.getGoalConversation.mockResolvedValueOnce(makeEnvelope({
      internal: {
        core: { stage: 'understanding', confidence: 0.5, isCompleted: false },
        ext: { goalConversation: { understanding: {}, quickReplies: [] } }
      }
    }));
    const live = useGoalLive();
    live.reset();

    await expect(live.resumeById('gc_old')).resolves.toBe(true);
    expect(live.conversationId).toBe('gc_old');

    apiMock.streamReplyGoalConversation.mockResolvedValueOnce(makeEnvelope({
      internal: {
        core: { conversationId: 'gc_old', stage: 'understanding', confidence: 0.5, isCompleted: false },
        ext: { goalConversation: { understanding: {}, quickReplies: [] } }
      }
    }));
    await live.send('继续');
    expect(apiMock.streamReplyGoalConversation).toHaveBeenCalledWith(
      'gc_old', '继续', expect.anything(), expect.anything()
    );
    expect(apiMock.streamStartGoalConversation).not.toHaveBeenCalled();
  });

  it('恢复最近会话遇到 404 时暴露归属/失效状态，供入口页安全移除旧链接', async () => {
    apiMock.getGoalConversation.mockRejectedValueOnce({ status: 404, message: '对话会话不存在' });
    const live = useGoalLive();
    live.reset();

    await expect(live.resumeById('gc_missing')).resolves.toBe(false);
    expect(live.failed).toBe('resume');
    expect(live.resumeErrorStatus).toBe(404);
  });

  it('恢复最近会话遇到网络错误时不伪报 404', async () => {
    apiMock.getGoalConversation.mockRejectedValueOnce({ message: '暂时无法连接服务，请稍后重试。' });
    const live = useGoalLive();
    live.reset();

    await expect(live.resumeById('gc_retry')).resolves.toBe(false);
    expect(live.failed).toBe('resume');
    expect(live.resumeErrorStatus).toBeNull();
  });

  it('reset 会清掉上一次恢复的 HTTP 状态', async () => {
    apiMock.getGoalConversation.mockRejectedValueOnce({ status: 404 });
    const live = useGoalLive();
    live.reset();
    await live.resumeById('gc_missing');
    expect(live.resumeErrorStatus).toBe(404);

    live.reset();
    expect(live.resumeErrorStatus).toBeNull();
  });

  it('reset 后过期 delta 不写入（代次守卫）', async () => {
    let capturedOnDelta: ((t: string) => void) | null = null;
    apiMock.streamStartGoalConversation.mockImplementationOnce(
      (_text: string, _opts: unknown, handlers: { onDelta?: (t: string) => void }) => {
        capturedOnDelta = handlers.onDelta ?? null;
        return new Promise(() => { /* 永不 resolve，模拟慢请求 */ });
      }
    );
    const live = useGoalLive();
    live.reset();
    void live.send('开始').catch(() => undefined);

    // 会话重置后再收到 delta → 不写入（代次守卫）
    live.reset();
    (capturedOnDelta as ((t: string) => void) | null)?.('过期文本');
    expect(live.streamingText).toBe('');
    expect(live.sending).toBe(false);
  });

  it('stop() 中止在途流式请求', async () => {
    let capturedSignal: AbortSignal | null = null;
    apiMock.streamStartGoalConversation.mockImplementationOnce(
      (_text: string, _opts: unknown, handlers: { signal?: AbortSignal }) => {
        capturedSignal = handlers.signal ?? null;
        return new Promise((_resolve, reject) => {
          capturedSignal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError', cancelled: true }));
          });
        });
      }
    );
    const live = useGoalLive() as ReturnType<typeof useGoalLive> & {
      send: (t: string) => Promise<void>;
      stop: () => void;
      reset: () => void;
      sending: boolean;
      streamingText: string;
      failed: string;
    };
    live.reset();
    void live.send('开始').catch(() => undefined);

    expect(live.sending).toBe(true);
    live.stop();
    expect((capturedSignal as AbortSignal | null)?.aborted).toBe(true);

    // abort 后 run 的 catch/finally 会异步收尾；等一帧验证：
    // - sending 复位
    // - 用户主动停止 → failed 置位（提供重试入口）
    await new Promise((r) => setTimeout(r, 20));
    expect(live.sending).toBe(false);
    expect(live.failed).toBe('start');
  });

  it('R13-B：早推 conversationId 后停止——hasSession 变 true，已求值的停止文案随之更新', async () => {
    localStorage.setItem('user', JSON.stringify({ id: 'u_r13_b' }));
    localStorage.removeItem('v2_goal_cid:u_r13_b');
    apiMock.streamStartGoalConversation.mockImplementationOnce(
      (_text: string, _opts: unknown, handlers: { onConversation?: (cid: string) => void; signal?: AbortSignal }) => {
        handlers.onConversation?.('gc_early');
        return new Promise((_resolve, reject) => {
          handlers.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError', cancelled: true }));
          });
        });
      }
    );
    const live = useGoalLive();
    live.reset();
    const status = useGoalStatusCopy(live, ref(false), ref(false), ref('preview'));
    // 入口首帧：还没有会话，computed 先被求值并缓存（旧实现 hasSession 只读 localStorage，之后不再重算）
    expect(status.stoppedWaitText.value).toBe('已停止等待，本轮未创建会话');
    const pending = live.send('开始');
    expect(live.conversationId).toBe('gc_early');
    expect(live.hasSession()).toBe(true);
    live.stop();
    await pending.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 20));
    expect(live.stopped).toBe('start');
    expect(status.stoppedWaitText.value).toContain('已创建的对话保留');
    expect(status.stoppedWaitText.value).not.toContain('未创建会话');
    expect(status.stoppedRetryLabel.value).toBe('查看最新进展');
    live.reset();
    localStorage.removeItem('user');
  });

  /**
   * 走查 P7：目标对话可能给出「4 段大纲 + scope_size=small(2~3 段)」这类
   * 自相矛盾的输出，生成时会被夹回 3 段，而预览此前照抄 4 段 ⇒ 承诺 4 段、
   * 实际 3 段。后端改为回吐生成口径（plannedMilestones / previewStages）后，
   * 预览的计数与列表都必须用该口径。
   */
  it('预览阶段列表取生成口径（previewStages 截到 plannedMilestones）', async () => {
    driveStream([], makeEnvelope({
      internal: {
        core: { conversationId: 'c1', stage: 'proposing', confidence: 0.8, isCompleted: false },
        ext: {
          goalConversation: {
            understanding: {},
            confirmedProposal: {
              real_problem: '每周手动整理 Excel 周报太耗时',
              first_deliverable: '跑通一次自动读取',
              key_stages: ['阶段A', '阶段B', '阶段C', '阶段D'],
              scope_size: 'small',
              plannedMilestones: 3,
              previewStages: ['阶段A', '阶段B', '阶段C'],
            },
          },
        },
      },
    }));
    const live = useGoalLive();
    live.reset();
    await live.send('开始');

    expect(live.proposal?.stages).toEqual(['阶段A', '阶段B', '阶段C']);
    // 承诺数量用生成口径（plannedMilestones=3），与列表一致
    expect(live.proposal?.stageCount).toBe(3);
  });

  it('后端未回吐生成口径时退回 key_stages（兼容旧会话）', async () => {
    driveStream([], makeEnvelope({
      internal: {
        core: { conversationId: 'c1', stage: 'proposing', confidence: 0.8, isCompleted: false },
        ext: {
          goalConversation: {
            understanding: {},
            confirmedProposal: {
              real_problem: 'x',
              key_stages: ['甲', '乙'],
            },
          },
        },
      },
    }));
    const live = useGoalLive();
    live.reset();
    await live.send('开始');

    expect(live.proposal?.stages).toEqual(['甲', '乙']);
  });

  it('阶段正文含「未知」原文引用时不得被占位符过滤掉（2026-11-17 真机：3 阶段只显示 2 个）', async () => {
    const stages = [
      '原文先行立「心即理」：读与格物相关的短段',
      '原文先行讲「知行合一」：以「知而不行，只是未知」为骨架',
      '原文先行收「致良知」：以「是非之心人皆有之」为主',
    ];
    driveStream([], makeEnvelope({
      internal: {
        core: { conversationId: 'c1', stage: 'proposing', confidence: 0.8, isCompleted: false },
        ext: {
          goalConversation: {
            understanding: {},
            confirmedProposal: {
              real_problem: 'x',
              first_deliverable: 'y',
              key_stages: stages,
              plannedMilestones: 3,
              previewStages: stages,
            },
          },
        },
      },
    }));
    const live = useGoalLive();
    live.reset();
    await live.send('开始');

    expect(live.proposal?.stages).toEqual(stages);
    expect(live.proposal?.stageCount).toBe(3);
  });

  it('确认请求只带 confirmProposal，不再携带已退役的 probeAnswers', async () => {
    const live = useGoalLive();
    live.reset();
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(makeEnvelope({
      internal: {
        core: { conversationId: 'gc_1', stage: 'proposing', confidence: 0.8, isCompleted: false },
        ext: { goalConversation: { understanding: {}, quickReplies: [] } },
      },
    }));
    await live.send('开始');

    apiMock.streamReplyGoalConversation.mockResolvedValueOnce(makeEnvelope({
      internal: {
        core: { conversationId: 'gc_1', stage: 'proposing', confidence: 0.8, isCompleted: false },
        ext: { goalConversation: { understanding: {}, quickReplies: [] } },
      },
    }));
    await live.confirm();

    expect(apiMock.streamReplyGoalConversation).toHaveBeenLastCalledWith(
      'gc_1', '确认并生成路径',
      expect.objectContaining({ confirmProposal: true }),
      expect.anything(),
    );
    expect(apiMock.streamReplyGoalConversation.mock.calls.at(-1)?.[2]).not.toHaveProperty('probeAnswers');
  });
});


/**
 * 终局类型（2026-11-21）：不再用「completed + 无路径」猜三种终局。
 * 服务端显式下发 terminalKind，前端据此区分「路径已创建 / 硬阻断 / 可继续补充」。
 */
describe('useGoalLive 终局类型 terminalKind', () => {
  const completed = (core: Partial<GoalConversationEnvelope['internal']['core']>, userVisible: string) => makeEnvelope({
    userVisible,
    internal: {
      core: {
        conversationId: 'gc_1', stage: 'completed', confidence: 0.9, isCompleted: true,
        ...core,
      },
      ext: { goalConversation: { understanding: {}, quickReplies: [] } },
    },
  });

  it('answer_only：无路径但可继续补充，不是硬阻断，模型答案照常上屏', async () => {
    apiMock.getGoalConversation.mockReset();
    apiMock.getGoalConversation.mockResolvedValueOnce(
      completed({ terminalKind: 'answer_only', learningPath: null }, '一句话答案：先学变量作用域。')
    );
    const live = useGoalLive();
    live.reset();

    await live.resumeById('gc_1');

    expect(live.terminalKind).toBe('answer_only');
    expect(live.reopenableTerminal, 'answer-only 终局必须允许继续补充目标').toBe(true);
    expect(live.hardBlocked, '不是硬阻断').toBe(false);
    expect(
      live.messages.some((m) => m.role === 'ai' && m.content.includes('先学变量作用域')),
      'answer-only 的正文不能按 completed 被丢掉',
    ).toBe(true);
  });

  it('no_path：历史遗留无路径终局同样可继续补充', async () => {
    apiMock.getGoalConversation.mockReset();
    apiMock.getGoalConversation.mockResolvedValueOnce(
      completed({ terminalKind: 'no_path', learningPath: null }, '这次先给方向，不生成路径。')
    );
    const live = useGoalLive();
    live.reset();

    await live.resumeById('gc_1');

    expect(live.terminalKind).toBe('no_path');
    expect(live.reopenableTerminal).toBe(true);
    expect(live.hardBlocked).toBe(false);
  });

  it('path_bound：已绑定路径的终局不可再补充，也绝不当成无路径', async () => {
    apiMock.getGoalConversation.mockReset();
    apiMock.getGoalConversation.mockResolvedValueOnce(
      completed(
        { terminalKind: 'path_bound', learningPath: { id: 'lp_1', status: 'active' } },
        '路径已生成'
      )
    );
    const live = useGoalLive();
    live.reset();

    await live.resumeById('gc_1');

    expect(live.terminalKind).toBe('path_bound');
    expect(live.reopenableTerminal, '已绑定路径不是「继续补充目标」场景').toBe(false);
    expect(live.learningPath?.id).toBe('lp_1');
  });

  it('旧信封没有 terminalKind：completed 且无路径时确定性回退为 no_path', async () => {
    apiMock.getGoalConversation.mockReset();
    apiMock.getGoalConversation.mockResolvedValueOnce(
      completed({ learningPath: null }, '旧信封的直接回答')
    );
    const live = useGoalLive();
    live.reset();

    await live.resumeById('gc_1');

    expect(live.terminalKind).toBe('no_path');
    expect(live.reopenableTerminal).toBe(true);
  });
});

describe('useGoalLive 刷新恢复：尾随 user / 可恢复回合', () => {
  const pendingEnvelope = (pendingTurn: NonNullable<GoalConversationEnvelope['meta']['pendingTurn']>, core: Record<string, unknown> = {}) => makeEnvelope({
    userVisible: '',
    internal: {
      core: { conversationId: 'gc_pending', stage: 'understanding', confidence: 0.5, isCompleted: false, ...core },
      ext: { goalConversation: { understanding: {}, quickReplies: [] } },
    },
    meta: {
      source: 'test',
      timestamp: new Date().toISOString(),
      messages: [{ role: 'user', content: '我零基础，想学会看概率报告', time: '2026-12-20T00:00:00.000Z' }],
      pendingTurn,
    },
  });

  it('尾随 user 的未完成回复：failed=reply + 失败气泡重试 + 复用服务端幂等键，只保留一条 user', async () => {
    apiMock.getGoalConversation.mockReset();
    apiMock.streamReplyGoalConversation.mockReset();
    apiMock.getGoalConversation.mockResolvedValueOnce(pendingEnvelope({
      text: '我零基础，想学会看概率报告', idempotencyKey: 'key-reply-9', action: 'reply', status: 'failed',
    }));
    const live = useGoalLive();
    live.reset();
    await expect(live.resumeById('gc_pending')).resolves.toBe(true);

    expect(live.failed).toBe('reply');
    expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(1);
    expect(live.messages.some((m) => m.role === 'ai' && m.failed === true)).toBe(true);
    expect(live.getRetryKey()).toBe('key-reply-9');

    apiMock.streamReplyGoalConversation.mockImplementationOnce(async () => makeEnvelope({
      userVisible: '完整回复',
      internal: {
        core: { conversationId: 'gc_pending', stage: 'understanding', confidence: 0.5, isCompleted: false },
        ext: { goalConversation: { understanding: {}, quickReplies: [] } },
      },
    }));
    await live.retry();

    expect(apiMock.streamReplyGoalConversation).toHaveBeenLastCalledWith(
      'gc_pending', '我零基础，想学会看概率报告', expect.anything(), expect.objectContaining({ idempotencyKey: 'key-reply-9' }),
    );
    expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(1);
    expect(live.messages.some((m) => m.role === 'ai' && m.content === '完整回复')).toBe(true);
    expect(live.failed).toBe('');
  });

  it('start 回合未完成（早拿到 cid 后刷新）：failed=start 重试仍走原 /start 与同一幂等键', async () => {
    apiMock.getGoalConversation.mockReset();
    apiMock.streamStartGoalConversation.mockReset();
    apiMock.getGoalConversation.mockResolvedValueOnce(pendingEnvelope({
      text: '我零基础，想学会看概率报告', idempotencyKey: 'key-start-9', action: 'start', status: 'generating',
    }, { conversationId: 'gc_pending' }));
    const live = useGoalLive();
    live.reset();
    await expect(live.resumeById('gc_pending')).resolves.toBe(true);

    expect(live.failed).toBe('start');
    expect(live.getRetryKey()).toBe('key-start-9');
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(makeEnvelope({
      internal: {
        core: { conversationId: 'gc_pending', stage: 'understanding', confidence: 0.5, isCompleted: false },
        ext: { goalConversation: { understanding: {}, quickReplies: [] } },
      },
    }));
    await live.retry();
    expect(apiMock.streamStartGoalConversation).toHaveBeenCalledWith(
      '我零基础，想学会看概率报告', expect.anything(), expect.objectContaining({ idempotencyKey: 'key-start-9' }),
    );
    expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(1);
  });

  it('无 cid 的首轮失败：本地出站记录恢复用户气泡+重试，成功拿到 cid 后清除记录', async () => {
    localStorage.setItem('user', JSON.stringify({ id: 'user-test-pending' }));
    const live = useGoalLive();
    live.reset();
    const { setGoalPendingStart, getGoalPendingStart } = await import('@/utils/sessionCleanup');
    setGoalPendingStart('我想学会看概率报告', 'key-start-local');
    expect(live.restorePendingStart()).toBe(true);
    expect(live.started).toBe(true);
    expect(live.failed).toBe('start');
    expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(1);
    expect(live.getRetryKey()).toBe('key-start-local');
    apiMock.streamStartGoalConversation.mockReset();
    apiMock.streamStartGoalConversation.mockResolvedValueOnce(makeEnvelope({
      userVisible: '第一轮回复',
      internal: {
        core: { conversationId: 'gc_restored', stage: 'understanding', confidence: 0.5, isCompleted: false },
        ext: { goalConversation: { understanding: {}, quickReplies: [] } },
      },
    }));
    await live.retry();
    expect(apiMock.streamStartGoalConversation).toHaveBeenCalledWith(
      '我想学会看概率报告', expect.anything(), expect.objectContaining({ idempotencyKey: 'key-start-local' }),
    );
    expect(live.conversationId).toBe('gc_restored');
    expect(getGoalPendingStart()).toBeNull();
  });
});

describe('useGoalLive 刷新 generating 等待态 / 首轮长耗时看门狗（r2）', () => {
  const baseCore = { conversationId: 'gc_pending', stage: 'understanding' as const, confidence: 0.5, isCompleted: false };
  const generatingEnvelope = (pendingTurn: NonNullable<GoalConversationEnvelope['meta']['pendingTurn']>, messages?: Array<{ role: 'user' | 'ai'; content: string; time: string }>) => makeEnvelope({
    userVisible: '',
    internal: { core: baseCore, ext: { goalConversation: { understanding: {}, quickReplies: [] } } },
    meta: {
      source: 'test', timestamp: new Date().toISOString(),
      messages: messages || [{ role: 'user', content: '我零基础，想学会看概率报告', time: '2026-12-20T00:00:00.000Z' }],
      pendingTurn,
    },
  });
  const aiLandedEnvelope = () => makeEnvelope({
    userVisible: '第一轮回复',
    internal: { core: baseCore, ext: { goalConversation: { understanding: {}, quickReplies: [] } } },
    meta: {
      source: 'test', timestamp: new Date().toISOString(),
      messages: [
        { role: 'user', content: '我零基础，想学会看概率报告', time: '2026-12-20T00:00:00.000Z' },
        { role: 'ai', content: '第一轮回复', time: '2026-12-20T00:01:00.000Z' },
      ],
    },
  });

  it('刷新 GET pending=generating（start）：不落失败气泡，4s 轮询 AI 落库后自动回填且不重复 user', async () => {
    vi.useFakeTimers();
    try {
      apiMock.getGoalConversation.mockReset();
      apiMock.getGoalConversation.mockResolvedValueOnce(generatingEnvelope({
        text: '我零基础，想学会看概率报告', idempotencyKey: 'key-start-gen', action: 'start', status: 'generating',
      }));
      const live = useGoalLive();
      live.reset();
      await live.resumeById('gc_pending');

      // 首帧：等待态优先，不是失败；无 failed 气泡/无「首轮对话失败」
      expect(live.pendingStatus).toBe('generating');
      expect(live.messages.some((m) => m.failed === true)).toBe(false);
      expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(1);

      apiMock.getGoalConversation.mockResolvedValueOnce(aiLandedEnvelope());
      await vi.advanceTimersByTimeAsync(4000);
      expect(live.pendingStatus).toBe('');
      expect(live.failed).toBe('');
      expect(live.messages.some((m) => m.failed === true)).toBe(false);
      expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(1);
      expect(live.messages.some((m) => m.role === 'ai' && m.content === '第一轮回复')).toBe(true);
      expect(apiMock.getGoalConversation).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('刷新 GET pending=generating（reply）：等待期间不落失败气泡；仍在生成时持续轮询，落库后整页替换', async () => {
    vi.useFakeTimers();
    try {
      apiMock.getGoalConversation.mockReset();
      apiMock.getGoalConversation.mockResolvedValue(generatingEnvelope({
        text: '我零基础，想学会看概率报告', idempotencyKey: 'key-reply-gen', action: 'reply', status: 'generating',
      }));
      const live = useGoalLive();
      live.reset();
      await live.resumeById('gc_pending');
      expect(live.pendingStatus).toBe('generating');
      expect(live.messages.some((m) => m.failed === true)).toBe(false);

      await vi.advanceTimersByTimeAsync(8000);
      // 仍在生成：没有被判失败，也没有叠失败气泡
      expect(live.pendingStatus).toBe('generating');
      expect(live.messages.some((m) => m.failed === true)).toBe(false);
      expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(1);

      apiMock.getGoalConversation.mockResolvedValue(aiLandedEnvelope());
      await vi.advanceTimersByTimeAsync(4000);
      expect(live.pendingStatus).toBe('');
      expect(live.failed).toBe('');
      expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(1);
      expect(live.messages.some((m) => m.role === 'ai' && m.content === '第一轮回复')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('自动对账跨过后端 180s 硬超时不提前放弃：182s 落库仍自动回填', async () => {
    vi.useFakeTimers();
    try {
      apiMock.getGoalConversation.mockReset();
      apiMock.getGoalConversation.mockResolvedValue(generatingEnvelope({
        text: '我零基础，想学会看概率报告', idempotencyKey: 'key-start-long', action: 'start', status: 'generating',
      }));
      const live = useGoalLive();
      live.reset();
      await live.resumeById('gc_pending');
      await vi.advanceTimersByTimeAsync(180_000);
      // 后端 180s 硬上限刚过：客户端仍保持等待并继续轮询（旧 45×4s 会在这里停轮）
      expect(live.pendingStatus).toBe('generating');
      expect(live.failed).toBe('start');
      apiMock.getGoalConversation.mockResolvedValue(aiLandedEnvelope());
      await vi.advanceTimersByTimeAsync(6000);
      expect(live.pendingStatus).toBe('');
      expect(live.failed).toBe('');
      expect(live.messages.some((m) => m.role === 'ai' && m.content === '第一轮回复')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('轮询到 240s 上限仍 generating：转明确 failed（不留无出口等待态）', async () => {
    vi.useFakeTimers();
    try {
      apiMock.getGoalConversation.mockReset();
      apiMock.getGoalConversation.mockResolvedValue(generatingEnvelope({
        text: '我零基础，想学会看概率报告', idempotencyKey: 'key-reply-stuck', action: 'reply', status: 'generating',
      }));
      const live = useGoalLive();
      live.reset();
      await live.resumeById('gc_pending');
      await vi.advanceTimersByTimeAsync(244_000);
      expect(live.pendingStatus).toBe('failed');
      expect(live.messages.some((m) => m.role === 'ai' && m.failed === true)).toBe(true);
      expect(live.getRetryKey()).toBe('key-reply-stuck');
    } finally {
      vi.useRealTimers();
    }
  });

  it('慢首轮 SSE：90s 无活动（心跳被代理缓冲）不触发超时误判，100s 后成功落地', async () => {
    vi.useFakeTimers();
    try {
      apiMock.streamStartGoalConversation.mockReset();
      let resolveStream!: (env: GoalConversationEnvelope) => void;
      apiMock.streamStartGoalConversation.mockImplementationOnce((_text: string, _opts: unknown, handlers: { signal?: AbortSignal }) => new Promise<GoalConversationEnvelope>((resolve, reject) => {
        resolveStream = resolve;
        handlers.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError', cancelled: true })), { once: true });
      }));
      const live = useGoalLive();
      live.reset();
      const pending = live.send('开始');
      await vi.advanceTimersByTimeAsync(100_000);
      // 旧 90s 停滞看门狗会在这里 timedOut → failed='start'；新阈值 240s 保持等待
      expect(live.sending).toBe(true);
      expect(live.failed).toBe('');
      resolveStream(makeEnvelope({
        userVisible: '慢但成功的回复',
        internal: { core: { conversationId: 'gc_slow', stage: 'understanding', confidence: 0.5, isCompleted: false }, ext: { goalConversation: { understanding: {}, quickReplies: [] } } },
      }));
      await pending;
      expect(live.sending).toBe(false);
      expect(live.failed).toBe('');
      expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(1);
      expect(live.messages.some((m) => m.role === 'ai' && m.content === '慢但成功的回复')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('SSE transport 失败回落非流式：看门狗按回退窗口续期（120s 慢回退不误杀）且复用同一幂等键', async () => {
    vi.useFakeTimers();
    try {
      apiMock.streamStartGoalConversation.mockReset();
      apiMock.startGoalConversation.mockReset();
      let sseKey = '';
      apiMock.streamStartGoalConversation.mockImplementationOnce((_text: string, _opts: unknown, handlers: { onDelta?: (t: string) => void; signal?: AbortSignal; idempotencyKey?: string }) => {
        sseKey = handlers.idempotencyKey || '';
        return Promise.reject(Object.assign(new Error('connect timeout'), { transport: true }));
      });
      let resolveFallback!: (env: GoalConversationEnvelope) => void;
      let fallbackKey = '';
      apiMock.startGoalConversation.mockImplementationOnce((_text: string, opts: { idempotencyKey?: string }) => {
        fallbackKey = opts.idempotencyKey || '';
        return new Promise<GoalConversationEnvelope>((resolve) => { resolveFallback = resolve; });
      });
      const live = useGoalLive();
      live.reset();
      const pending = live.send('开始');
      await Promise.resolve();
      await Promise.resolve();
      expect(apiMock.startGoalConversation).toHaveBeenCalledTimes(1);
      expect(fallbackKey).toBe(sseKey);
      expect(fallbackKey).not.toBe('');
      await vi.advanceTimersByTimeAsync(120_000);
      // 旧实现沿用核发时的 90s 看门狗：回退到 90s 被 killTurn 掐成「首轮对话失败」
      expect(live.sending).toBe(true);
      expect(live.failed).toBe('');
      resolveFallback(makeEnvelope({
        userVisible: '慢但成功的回复',
        internal: { core: { conversationId: 'gc_slow', stage: 'understanding', confidence: 0.5, isCompleted: false }, ext: { goalConversation: { understanding: {}, quickReplies: [] } } },
      }));
      await pending;
      expect(live.failed).toBe('');
      expect(live.sending).toBe(false);
      expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(1);
      expect(live.messages.some((m) => m.role === 'ai' && m.content === '慢但成功的回复')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('SSE 断线回退非流式遇到 422：从 error.details 恢复部分产出，不丢弃恢复信封', async () => {
    apiMock.getGoalConversation.mockReset();
    apiMock.streamStartGoalConversation.mockReset();
    apiMock.startGoalConversation.mockReset();
    apiMock.streamStartGoalConversation.mockRejectedValueOnce(
      Object.assign(new Error('connect timeout'), { transport: true })
    );
    const recovery = makeEnvelope({
      userVisible: '恢复出来的部分回复',
      internal: {
        core: { conversationId: 'gc_recover', stage: 'understanding', confidence: 0.4, isCompleted: false },
        ext: { goalConversation: { understanding: {}, quickReplies: [] } },
      },
    });
    // http 拦截器的真实拒绝形状：status + 提升后的 details，同时保留 response 信封。
    apiMock.startGoalConversation.mockRejectedValueOnce({
      status: 422,
      message: 'STRUCTURED_OUTPUT_INVALID',
      details: recovery,
      response: {
        data: {
          success: false,
          error: { code: 'STRUCTURED_OUTPUT_INVALID', status: 422, details: recovery },
        },
      },
    });
    const live = useGoalLive();
    live.reset();

    await live.send('开始');

    expect(live.sending).toBe(false);
    expect(live.failed).toBe('');
    expect(live.conversationId).toBe('gc_recover');
    expect(live.messages.some((m) => m.role === 'ai' && m.content === '恢复出来的部分回复')).toBe(true);
    expect(live.messages.some((m) => m.failed === true)).toBe(false);
  });

  it('pending generating 期间 confirm/supplement 不并发发起新回合', async () => {
    vi.useFakeTimers();
    const live = useGoalLive();
    try {
      apiMock.getGoalConversation.mockReset();
      apiMock.streamReplyGoalConversation.mockReset();
      apiMock.streamRegenerateGoalConversation.mockReset();
      apiMock.getGoalConversation.mockResolvedValue(generatingEnvelope({
        text: '我零基础，想学会看概率报告', idempotencyKey: 'key-reply-busy', action: 'reply', status: 'generating',
      }));
      live.reset();
      await live.resumeById('gc_pending');
      expect(live.pendingStatus).toBe('generating');
      await live.confirm();
      await live.supplement('再补充一点');
      expect(apiMock.streamReplyGoalConversation).not.toHaveBeenCalled();
      expect(apiMock.streamRegenerateGoalConversation).not.toHaveBeenCalled();
      expect(live.sending).toBe(false);
    } finally {
      live.reset();
      vi.useRealTimers();
    }
  });

  it('generating 时手动重试走同一幂等键并先清自动轮询（不并发两条请求）', async () => {
    vi.useFakeTimers();
    const live = useGoalLive();
    try {
      apiMock.getGoalConversation.mockReset();
      apiMock.streamReplyGoalConversation.mockReset();
      let resolveRetry!: (env: GoalConversationEnvelope) => void;
      apiMock.streamReplyGoalConversation.mockImplementationOnce(() => new Promise<GoalConversationEnvelope>((resolve) => {
        resolveRetry = resolve;
      }));
      apiMock.getGoalConversation.mockResolvedValue(generatingEnvelope({
        text: '我零基础，想学会看概率报告', idempotencyKey: 'key-reply-retry', action: 'reply', status: 'generating',
      }));
      live.reset();
      await live.resumeById('gc_pending');
      const pollsBefore = apiMock.getGoalConversation.mock.calls.length;
      const retrying = live.retry();
      await Promise.resolve();
      await Promise.resolve();
      expect(apiMock.streamReplyGoalConversation).toHaveBeenCalledWith(
        'gc_pending', '我零基础，想学会看概率报告', expect.anything(), expect.objectContaining({ idempotencyKey: 'key-reply-retry' }),
      );
      await vi.advanceTimersByTimeAsync(8000);
      // 手动重试后自动轮询已停：不会再多打 GET，也不会有第二条回合并发
      expect(apiMock.getGoalConversation.mock.calls.length).toBe(pollsBefore);
      expect(apiMock.streamReplyGoalConversation).toHaveBeenCalledTimes(1);
      resolveRetry(makeEnvelope({
        userVisible: '重试后的完整回复',
        internal: { core: baseCore, ext: { goalConversation: { understanding: {}, quickReplies: [] } } },
      }));
      await retrying;
      expect(live.failed).toBe('');
      expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(1);
      expect(live.messages.some((m) => m.role === 'ai' && m.content === '重试后的完整回复')).toBe(true);
    } finally {
      live.reset();
      vi.useRealTimers();
    }
  });
});

/**
 * R14 高优：Turn2 前端停在「仍在生成，请稍候…」、后台早已完成，刷新才看到完整回复。
 * 根因是发送期间没有任何终态兜底：SSE 半开（无 EOF）/丢 final/回退也挂起时，sending 只能
 * 等 240s 停滞 / 600s 总闸看门狗，且不会主动回读 GET 快照。现在发送超过宽限即按 4s 回读
 * GET，两次一致命中终态后一次应用 messages/quickReplies/understanding/proposal 并置 sending=false。
 */
describe('useGoalLive R14：发送期间终态兜底对账', () => {
  const baseReplyEnvelope = () => makeEnvelope({
    userVisible: '第一轮回复',
    internal: {
      core: { conversationId: 'gc_r14', stage: 'understanding', confidence: 0.5, isCompleted: false },
      ext: { goalConversation: { understanding: {}, quickReplies: [] } },
    },
    meta: {
      source: 'test', timestamp: new Date().toISOString(),
      messages: [
        { role: 'user', content: '第一轮', time: '2026-12-21T00:00:00.000Z' },
        { role: 'ai', content: '第一轮回复', time: '2026-12-21T00:00:01.000Z' },
      ],
    },
  });
  /** 后端已落库的第二轮终态快照：4 条消息 + 更新后的 understanding + 快捷芯片 + 确认提案 */
  const settledSnapshot = () => makeEnvelope({
    userVisible: '',
    internal: {
      core: { conversationId: 'gc_r14', stage: 'proposing', confidence: 0.85, isCompleted: false },
      ext: {
        goalConversation: {
          understanding: { real_problem: '第二轮更新后的目标' },
          quickReplies: [],
          confirmedProposal: {
            real_problem: 'p',
            first_deliverable: 'd',
            key_stages: ['阶段一：a', '阶段二：b'],
            previewStages: ['阶段一：a', '阶段二：b'],
          },
        },
      },
    },
    renderHints: { quickReplies: [] },
    meta: {
      source: 'goal-conversation', timestamp: new Date().toISOString(),
      messages: [
        { role: 'user', content: '第一轮', time: '2026-12-21T00:00:00.000Z' },
        { role: 'ai', content: '第一轮回复', time: '2026-12-21T00:00:01.000Z' },
        { role: 'user', content: '第二轮', time: '2026-12-21T00:01:00.000Z' },
        {
          role: 'ai', content: '第二轮完整回复', time: '2026-12-21T00:01:30.000Z',
          quickReplies: [{ text: '选项一' }, { text: '选项二' }],
        },
      ],
    } as unknown as GoalConversationEnvelope['meta'],
  });
  const pendingGeneratingSnapshot = () => makeEnvelope({
    userVisible: '',
    internal: {
      core: { conversationId: 'gc_r14', stage: 'understanding', confidence: 0.5, isCompleted: false },
      ext: { goalConversation: { understanding: {}, quickReplies: [] } },
    },
    meta: {
      source: 'goal-conversation', timestamp: new Date().toISOString(),
      messages: [
        { role: 'user', content: '第一轮', time: '2026-12-21T00:00:00.000Z' },
        { role: 'ai', content: '第一轮回复', time: '2026-12-21T00:00:01.000Z' },
        { role: 'user', content: '第二轮', time: '2026-12-21T00:01:00.000Z' },
      ],
      pendingTurn: { text: '第二轮', idempotencyKey: 'key-r14', action: 'reply', status: 'generating' },
    },
  });
  const hangStream = (captured: { signal?: AbortSignal }) => {
    apiMock.streamReplyGoalConversation.mockImplementationOnce((_cid: string, _text: string, _opts: unknown, handlers: { signal?: AbortSignal }) => {
      captured.signal = handlers.signal;
      return new Promise((_resolve, reject) => {
        handlers.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError', cancelled: true })));
      });
    });
  };

  async function resumeBase(live: ReturnType<typeof useGoalLive>) {
    apiMock.getGoalConversation.mockResolvedValueOnce(baseReplyEnvelope());
    await live.resumeById('gc_r14');
    expect(live.messages.length).toBe(2);
  }

  it('SSE 半开永不 resolve：超过宽限后 GET 对账两次一致命中终态，自动应用完整回复/槽位/芯片/提案并退出等待', async () => {
    vi.useFakeTimers();
    const live = useGoalLive();
    try {
      apiMock.getGoalConversation.mockReset();
      apiMock.streamReplyGoalConversation.mockReset();
      live.reset();
      await resumeBase(live);
      const captured: { signal?: AbortSignal } = {};
      hangStream(captured);
      const pending = live.send('第二轮');
      await Promise.resolve();
      expect(live.sending).toBe(true);
      // 宽限期内不打扰后端：没有额外 GET
      await vi.advanceTimersByTimeAsync(11_000);
      expect(apiMock.getGoalConversation).toHaveBeenCalledTimes(1);
      // 后端此时已落库：第一次读到终态 → 600ms 后二次确认 → 应用
      apiMock.getGoalConversation.mockResolvedValue(settledSnapshot());
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.advanceTimersByTimeAsync(700); // 600ms 二次确认窗口 + 余量
      await pending.catch(() => undefined);

      expect(live.sending, '终态落地后必须退出 waiting，不能再停在「仍在生成，请稍候…」').toBe(false);
      expect(live.pendingStatus).toBe('');
      expect(live.failed).toBe('');
      expect(live.stopped).toBe('');
      expect(live.stage).toBe('proposing');
      expect(live.messages.filter((m) => m.role === 'ai').map((m) => m.content)).toContain('第二轮完整回复');
      expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(2);
      expect(live.quickReplies.map((q) => q.text)).toEqual(['选项一', '选项二']);
      expect(live.proposal?.stages).toEqual(['阶段一：a', '阶段二：b']);
      expect(live.fields.find((f) => f.key === 'real_problem')?.value).toBe('第二轮更新后的目标');
      expect(captured.signal?.aborted, '终态已应用，在途流应被静默中止').toBe(true);
    } finally {
      live.reset();
      vi.useRealTimers();
    }
  });

  it('SSE 断线且非流式回退也失败：失败分支先回读快照，命中终态不误报失败、不落失败气泡', async () => {
    vi.useFakeTimers();
    const live = useGoalLive();
    try {
      apiMock.getGoalConversation.mockReset();
      apiMock.streamReplyGoalConversation.mockReset();
      apiMock.replyGoalConversation.mockReset();
      live.reset();
      await resumeBase(live);
      apiMock.streamReplyGoalConversation.mockRejectedValueOnce(Object.assign(new Error('connection reset'), { transport: true }));
      apiMock.replyGoalConversation.mockRejectedValueOnce(new Error('network down'));
      apiMock.getGoalConversation.mockResolvedValue(settledSnapshot());

      await live.send('第二轮');

      expect(live.sending).toBe(false);
      expect(live.failed, '后端已落库时不能报失败').toBe('');
      expect(live.messages.some((m) => m.failed === true)).toBe(false);
      expect(live.messages.some((m) => m.role === 'ai' && m.content === '第二轮完整回复')).toBe(true);
      expect(live.quickReplies).toHaveLength(2);
      expect(live.proposal?.stages).toHaveLength(2);
    } finally {
      live.reset();
      vi.useRealTimers();
    }
  });

  it('发送期间快照仍是 pending=generating：不提前结束等待，转交 4s 恢复轮询，落库后自动回填', async () => {
    vi.useFakeTimers();
    const live = useGoalLive();
    try {
      apiMock.getGoalConversation.mockReset();
      apiMock.streamReplyGoalConversation.mockReset();
      live.reset();
      await resumeBase(live);
      const captured: { signal?: AbortSignal } = {};
      hangStream(captured);
      const pending = live.send('第二轮');
      await Promise.resolve();
      apiMock.getGoalConversation.mockResolvedValueOnce(pendingGeneratingSnapshot());
      await vi.advanceTimersByTimeAsync(12_000);
      await pending.catch(() => undefined);
      // 还没落库：不显示失败，进入既有 pending 等待 + 4s 轮询
      expect(live.sending).toBe(false);
      expect(live.pendingStatus).toBe('generating');
      expect(live.messages.some((m) => m.failed === true)).toBe(false);
      expect(live.messages.filter((m) => m.role === 'user')).toHaveLength(2);
      expect(captured.signal?.aborted).toBe(true);
      // 4s 后 GET 命中终态 → 自动应用
      apiMock.getGoalConversation.mockResolvedValue(settledSnapshot());
      await vi.advanceTimersByTimeAsync(4_000);
      expect(live.pendingStatus).toBe('');
      expect(live.failed).toBe('');
      expect(live.sending).toBe(false);
      expect(live.messages.some((m) => m.role === 'ai' && m.content === '第二轮完整回复')).toBe(true);
      expect(live.quickReplies).toHaveLength(2);
      expect(live.proposal?.stages).toHaveLength(2);
    } finally {
      live.reset();
      vi.useRealTimers();
    }
  });

  it('SSE 正常收尾时不触发额外 GET 对账（不增加正常路径请求）', async () => {
    vi.useFakeTimers();
    const live = useGoalLive();
    try {
      apiMock.getGoalConversation.mockReset();
      apiMock.streamReplyGoalConversation.mockReset();
      live.reset();
      await resumeBase(live);
      apiMock.streamReplyGoalConversation.mockResolvedValueOnce(makeEnvelope({
        userVisible: '第二轮正常回复',
        internal: {
          core: { conversationId: 'gc_r14', stage: 'understanding', confidence: 0.5, isCompleted: false },
          ext: { goalConversation: { understanding: {}, quickReplies: [] } },
        },
      }));
      await live.send('第二轮');
      expect(live.sending).toBe(false);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(apiMock.getGoalConversation, '正常收尾后对账定时器必须清掉').toHaveBeenCalledTimes(1);
      expect(live.messages.filter((m) => m.role === 'ai').map((m) => m.content)).toContain('第二轮正常回复');
    } finally {
      live.reset();
      vi.useRealTimers();
    }
  });
});
