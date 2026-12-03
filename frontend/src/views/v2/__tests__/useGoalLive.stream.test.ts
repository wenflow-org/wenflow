/**
 * useGoalLive 流式渐进渲染状态机测试（P0-1）：
 * - delta 累积 → streamingText 实时增长（用户可见「正在生成」反馈）
 * - final 落地 → streamingText 清空 + 官方消息替换
 * - 会话重置（reset）→ 过期 delta 不写入（代次守卫）
 * - stop() 中止在途流式请求
 */
import { describe, expect, it, vi } from 'vitest';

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
vi.mock('@/composables/useInteractionMeta', () => ({
  useInteractionMeta: () => ({
    collect: () => ({ draftMs: 0, idleMsBefore: 0, lastIdleMs: 0, editingCount: 0, deleteCount: 0, charsPerSentence: 0 }),
    markAssistantLanded: () => undefined
  })
}));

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

  /**
   * 快速自测作答（2026-11-02 口径重做）：作答是**面板内的本地表单动作**，不发对话回合。
   *
   * 旧实现（2026-09-24）每答一题就把答案当用户消息发出去、走一个完整回合，两题场景实测卡住：
   * 答第 1 题后面板全部选项禁用、等 30-90s、回来时方案重渲染（题目可能少一道/换题）。
   * 现在只记本地状态，点「确认」时随确认请求一次性提交（后端按 correctOption 确定性判分）。
   */
  it('前置自测作答：只记本地状态、不发对话回合，再点即改答案', async () => {
    const question = '孩子经常把别人玩具抢过来（3-4岁），按指南最可能涉及哪个领域？';
    const withProbe = makeEnvelope({
      internal: {
        core: { conversationId: 'gc_1', stage: 'proposing', confidence: 0.8, isCompleted: false },
        ext: {
          goalConversation: {
            understanding: {},
            confirmedProposal: {
              real_problem: '问题',
              first_deliverable: '产出',
              key_stages: ['阶段一'],
              prerequisiteDiagnostics: [{
                probeId: 'probe-1',
                targetConcept: '社会领域',
                question,
                options: [{ id: 'A', text: '健康领域' }, { id: 'B', text: '社会领域' }],
              }],
            },
          },
        },
      },
    });
    driveStream([], withProbe);
    const live = useGoalLive() as ReturnType<typeof useGoalLive> & {
      answerProbe: (
        p: { probeId: string; targetConcept: string; question: string; options: Array<{ id: string; text: string }> },
        optionId: string,
      ) => void;
      probeAnswers: Record<string, string>;
      probeProgress: () => { answered: number; total: number };
      pendingProbeAnswers: () => Array<{ probeId: string; userAnswer: string; targetConcept?: string }>;
      messages: Array<{ role: string; content: string }>;
      reset: () => void;
      send: (t: string) => Promise<void>;
    };
    live.reset();
    await live.send('开始'); // 建立会话（envelope 带 conversationId）

    const callsAfterSend =
      apiMock.streamStartGoalConversation.mock.calls.length + apiMock.streamReplyGoalConversation.mock.calls.length;
    const probe = { probeId: 'probe-1', targetConcept: '社会领域', question, options: [{ id: 'A', text: '健康领域' }, { id: 'B', text: '社会领域' }] };

    live.answerProbe(probe, 'B');

    // 作答不再产生用户消息、不再发模型请求
    expect(live.messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['开始']);
    expect(
      apiMock.streamStartGoalConversation.mock.calls.length + apiMock.streamReplyGoalConversation.mock.calls.length,
    ).toBe(callsAfterSend);
    // 本地记录（面板据此显示选中态与回执）
    expect(live.probeAnswers['probe-1']).toBe('B');
    expect(live.probeProgress()).toEqual({ answered: 1, total: 1 });
    expect(live.pendingProbeAnswers()).toEqual([{ probeId: 'probe-1', userAnswer: 'B', targetConcept: '社会领域' }]);

    // 再点别的选项 = 改答案（不锁死、不重复发送）
    live.answerProbe(probe, 'A');
    expect(live.probeAnswers['probe-1']).toBe('A');
  });

  /**
   * 换题保护（2026-11-02 业务口径）：方案重渲染换了题/少一道时，按题号取答案会**静默失效**
   * （回执从 2/2 掉回 1/2，用户以为「我答过的丢了」）。这里钉住：旧题号被清掉时给出可见计数。
   */
  it('前置自测换题：旧题作答被清掉并计入 droppedProbeAnswers（不静默蒸发）', async () => {
    const withProbes = (ids: string[]) =>
      makeEnvelope({
        internal: {
          core: { conversationId: 'gc_1', stage: 'proposing', confidence: 0.8, isCompleted: false },
          ext: {
            goalConversation: {
              understanding: {},
              confirmedProposal: {
                real_problem: '问题',
                first_deliverable: '产出',
                key_stages: ['阶段一'],
                prerequisiteDiagnostics: ids.map((id) => ({
                  probeId: id,
                  targetConcept: `概念${id}`,
                  question: `问题${id}？`,
                  options: [{ id: 'A', text: '甲' }, { id: 'B', text: '乙' }],
                })),
              },
            },
          },
        },
      });
    driveStream([], withProbes(['probe-1', 'probe-2']));
    const live = useGoalLive() as ReturnType<typeof useGoalLive> & {
      answerProbe: (p: { probeId: string }, optionId: string) => void;
      acknowledgeProbeChange: () => void;
      probeAnswers: Record<string, string>;
      droppedProbeAnswers: number;
      probeProgress: () => { answered: number; total: number };
      reset: () => void;
      send: (t: string) => Promise<void>;
    };
    live.reset();
    await live.send('开始');
    live.answerProbe({ probeId: 'probe-1' }, 'A');
    live.answerProbe({ probeId: 'probe-2' }, 'B');
    expect(live.probeProgress()).toEqual({ answered: 2, total: 2 });

    // 第二轮方案换了题：probe-2 消失
    apiMock.streamReplyGoalConversation.mockResolvedValueOnce(withProbes(['probe-1', 'probe-3']));
    await live.send('换个方向');

    expect(live.probeAnswers['probe-2']).toBeUndefined();
    expect(live.probeAnswers['probe-1']).toBe('A');
    expect(live.droppedProbeAnswers).toBe(1);
    expect(live.probeProgress()).toEqual({ answered: 1, total: 2 });

    // 重新作答即视为已知悉换题，提示收起
    live.acknowledgeProbeChange();
    expect(live.droppedProbeAnswers).toBe(0);
  });
});

describe('confirm 的 probeAnswers 携带（2026-11-07：每条确认推进路径都带题）', () => {
  it('传输层失败回退非流式时，probeAnswers 与流式路径同权携带（不静默丢题）', async () => {
    const live = useGoalLive();
    live.reset();
    apiMock.getGoalConversation.mockResolvedValueOnce(makeEnvelope({
      internal: {
        core: { conversationId: 'gc_1', stage: 'proposing', confidence: 0.8, isCompleted: false },
        ext: {
          goalConversation: {
            understanding: {},
            confirmedProposal: {
              real_problem: '问题',
              first_deliverable: '产出',
              key_stages: ['阶段一'],
              prerequisiteDiagnostics: [{
                probeId: 'probe-1',
                targetConcept: '社会领域',
                question: '哪个说法更接近大模型的运作方式？',
                options: [{ id: 'A', text: '概率预测' }, { id: 'B', text: '规则检索' }],
                correctOption: 'A',
              }],
            },
          },
        },
      },
    }));
    await live.resumeById('gc_1');
    const probe = live.proposal?.probes?.[0];
    expect(probe?.probeId).toBe('probe-1');
    live.answerProbe(probe!, 'A');

    apiMock.streamReplyGoalConversation.mockRejectedValueOnce({ transport: true });
    apiMock.replyGoalConversation.mockResolvedValueOnce(makeEnvelope({
      internal: {
        core: { conversationId: 'gc_1', stage: 'proposing', confidence: 0.8, isCompleted: false },
        ext: { goalConversation: { understanding: {}, quickReplies: [] } },
      },
    }));

    await live.confirm();

    const expectedProbeAnswers = [{ probeId: 'probe-1', userAnswer: 'A', targetConcept: '社会领域' }];
    // 2026-11-21 资料挂载语义：该用例是 resumeById 恢复的存量会话——恢复后未在本页重新
    // 挂载前不声明显式口径（materialIds undefined → 后端沿用自动扫库），随确认不携带列表。
    expect(apiMock.streamReplyGoalConversation).toHaveBeenCalledWith(
      'gc_1', '确认并生成路径', { confirmProposal: true, probeAnswers: expectedProbeAnswers, materialIds: undefined }, expect.anything(),
    );
    // 回退路径曾丢题（只带 { confirmProposal: true }）：非流式重发必须同样携带
    expect(apiMock.replyGoalConversation).toHaveBeenCalledWith(
      'gc_1', '确认并生成路径', { idempotencyKey: expect.any(String), confirmProposal: true, probeAnswers: expectedProbeAnswers, materialIds: undefined },
    );
  });

  /**
   * 手动重试同属「推进路径」：确认失败后点「重试」若不带作答，用户答过的题会静默蒸发，
   * 后端判分键随之缺失——而界面上题目仍显示「已作答」，用户无从察觉。
   */
  it('确认失败后手动 retry：仍按最初作答携带 probeAnswers（不要求重答）', async () => {
    apiMock.streamReplyGoalConversation.mockReset();
    apiMock.replyGoalConversation.mockReset();
    apiMock.getGoalConversation.mockReset();

    const live = useGoalLive();
    live.reset();
    apiMock.getGoalConversation.mockResolvedValueOnce(makeEnvelope({
      internal: {
        core: { conversationId: 'gc_1', stage: 'proposing', confidence: 0.8, isCompleted: false },
        ext: {
          goalConversation: {
            understanding: {},
            confirmedProposal: {
              real_problem: '问题',
              first_deliverable: '产出',
              key_stages: ['阶段一'],
              prerequisiteDiagnostics: [{
                probeId: 'probe-1',
                targetConcept: '社会领域',
                question: '哪个说法更接近大模型的运作方式？',
                options: [{ id: 'A', text: '概率预测' }, { id: 'B', text: '规则检索' }],
                correctOption: 'A',
              }],
            },
          },
        },
      },
    }));
    await live.resumeById('gc_1');
    const probe = live.proposal?.probes?.[0];
    expect(probe?.probeId).toBe('probe-1');
    live.answerProbe(probe!, 'A');

    // 首次确认失败（服务端业务错误）：failed 停在 'confirm'，等待用户「重试」
    apiMock.streamReplyGoalConversation.mockRejectedValueOnce({ serverError: true, message: '生成服务暂不可用' });
    await expect(live.confirm()).rejects.toBeTruthy();
    expect(live.failed).toBe('confirm');

    apiMock.streamReplyGoalConversation.mockResolvedValueOnce(makeEnvelope({
      internal: {
        core: { conversationId: 'gc_1', stage: 'proposing', confidence: 0.8, isCompleted: false },
        ext: { goalConversation: { understanding: {}, quickReplies: [] } },
      },
    }));
    await live.retry();

    expect(apiMock.streamReplyGoalConversation).toHaveBeenLastCalledWith(
      'gc_1', '确认并生成路径',
      { confirmProposal: true, probeAnswers: [{ probeId: 'probe-1', userAnswer: 'A', targetConcept: '社会领域' }], materialIds: undefined },
      expect.anything(),
    );
    expect(live.failed).toBe('');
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
