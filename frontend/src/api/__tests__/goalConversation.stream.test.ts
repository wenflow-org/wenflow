// @vitest-environment node
/**
 * goal-conversation 流式渐进渲染回归测试：
 * - 后端 SSE 的 delta 事件（{ text }）正确触发 onDelta 回调（P0-1 核心）
 * - final 事件携带完整 envelope，resolve 给调用方
 * - 混合 delta + final 的典型序列不丢事件、不重复
 */
import { describe, expect, it, vi } from 'vitest';

const sseMock = vi.hoisted(() => ({
  streamSsePost: vi.fn()
}));

vi.mock('@/utils/sse', () => ({
  streamSsePost: sseMock.streamSsePost
}));

import { streamStartGoalConversation, streamReplyGoalConversation } from '../goalConversation';

/** 构造最小可用的 envelope（符合 GoalConversationEnvelope 形状） */
function makeEnvelope(text: string) {
  return {
    userVisible: text,
    internal: {
      core: {
        conversationId: 'gc_test_1',
        stage: 'understanding',
        confidence: 0.6,
        isCompleted: false
      },
      ext: {
        goalConversation: {
          understanding: {},
          quickReplies: [{ text: '继续' }]
        }
      }
    },
    renderHints: { quickReplies: [{ text: '继续' }] },
    schemaVersion: 'agent-output-v1',
    meta: { source: 'test', timestamp: new Date().toISOString() }
  };
}

function driveSse(events: Array<[string, unknown]>) {
  sseMock.streamSsePost.mockImplementationOnce((_url: string, _body: unknown, handlers: { onEvent: (e: string, d: unknown) => void }) => {
    for (const [event, data] of events) handlers.onEvent(event, data);
    return Promise.resolve();
  });
}

describe('goal-conversation 流式渐进渲染', () => {
  it('delta 事件逐段触发 onDelta，累积为流式文本', async () => {
    driveSse([
      ['delta', { text: '我理解你的目标，' }],
      ['delta', { text: '先澄清几个问题。' }],
      ['final', { data: makeEnvelope('我理解你的目标，先澄清几个问题。') }],
      ['done', {}]
    ]);

    const deltas: string[] = [];
    const env = await streamStartGoalConversation('我想学 Python', {}, {
      onDelta: (t) => deltas.push(t)
    });

    expect(deltas).toEqual(['我理解你的目标，', '先澄清几个问题。']);
    expect(env.internal.core.conversationId).toBe('gc_test_1');
    expect(env.userVisible).toContain('我理解你的目标');
  });

  it('无 delta 时仅 final 落地（向后兼容非流式场景）', async () => {
    driveSse([
      ['final', { data: makeEnvelope('好的，请补充时间。') }],
      ['done', {}]
    ]);

    const deltas: string[] = [];
    const env = await streamReplyGoalConversation('gc_test_1', '我有两小时', {}, {
      onDelta: (t) => deltas.push(t)
    });

    expect(deltas).toEqual([]);
    expect(env.userVisible).toBe('好的，请补充时间。');
  });

  it('delta 中夹杂非 text 载荷时忽略，不影响 final', async () => {
    driveSse([
      ['delta', { text: '正在思考' }],
      ['delta', { other: true }],
      ['final', { data: makeEnvelope('最终回复') }],
      ['done', {}]
    ]);

    const deltas: string[] = [];
    const env = await streamStartGoalConversation('x', {}, { onDelta: (t) => deltas.push(t) });

    expect(deltas).toEqual(['正在思考']);
    expect(env.userVisible).toBe('最终回复');
  });

  it('SSE 409 冲突：不作为恢复信封下发，但保留真实 code/状态/冲突细节（P1-6）', async () => {
    const conflictDetails = { sessions: [{ id: 's1', title: '进行中的课堂' }] };
    driveSse([
      ['error', {
        code: 'PATH_MUTATION_HAS_OPEN_SESSION',
        status: 409,
        message: '当前有进行中的课堂，请先结束后再调整目标',
        data: { details: conflictDetails }
      }]
    ]);

    const err = await streamReplyGoalConversation('gc_test_1', '确认调整', {}).catch((e) => e);

    expect(err.code).toBe('PATH_MUTATION_HAS_OPEN_SESSION');
    expect(err.status).toBe(409);
    expect(err.message).toBe('当前有进行中的课堂，请先结束后再调整目标');
    // 关键：409 的 data 是 { details }，绝不能当恢复信封（否则 UI 会按"缺字段"重置目标对话）
    expect(err.recoveryEnvelope).toBeUndefined();
    // 冲突细节仍要留给 UI 呈现
    expect(err.conflictDetails).toEqual(conflictDetails);
  });

  it('SSE 422 结构化输出错误：仍作为恢复信封下发（回归护栏）', async () => {
    const envelope = makeEnvelope('模型部分产出');
    driveSse([
      ['error', { code: 'STRUCTURED_OUTPUT_INVALID', status: 422, message: 'STRUCTURED_OUTPUT_INVALID', data: envelope }]
    ]);

    const err = await streamReplyGoalConversation('gc_test_1', '继续', {}).catch((e) => e);
    expect(err.recoveryEnvelope).toEqual(envelope);
  });

  it('流式请求中止（abort）时正常 reject', async () => {
    const controller = new AbortController();
    sseMock.streamSsePost.mockImplementationOnce((_url: string, _body: unknown) => {
      const err = new Error('aborted');
      return Promise.reject(Object.assign(err, { name: 'AbortError' }));
    });

    await expect(
      streamStartGoalConversation('x', {}, { onDelta: () => undefined, signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('流正常结束但没有 final（代理截断/服务端异常收尾）：标 transport 以同 key 回退非流式', async () => {
    sseMock.streamSsePost.mockImplementationOnce((_url: string, _body: unknown, handlers: { onEvent: (e: string, d: unknown) => void }) => {
      handlers.onEvent('done', {});
      return Promise.resolve();
    });
    const err = await streamStartGoalConversation('x', {}, {}).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('未收到最终结果');
    expect(err.transport).toBe(true);
  });

  it('已收到 delta 后断流：保留 partialStream 且标 transport（同 key 可安全回退，不重复调模型）', async () => {
    sseMock.streamSsePost.mockImplementationOnce((_url: string, _body: unknown, handlers: { onEvent: (e: string, d: unknown) => void }) => {
      handlers.onEvent('delta', { text: '部分文本' });
      return Promise.reject(new Error('network reset'));
    });
    const err = await streamReplyGoalConversation('gc_test_1', '继续', {}, {}).catch((e) => e);
    expect(err.partialStream).toBe(true);
    expect(err.transport).toBe(true);
  });

  it('conversation 早事件立即回调 onConversation（前端据此早写 URL）', async () => {
    driveSse([
      ['conversation', { conversationId: 'gc_early_1' }],
      ['final', { data: makeEnvelope('好的') }],
      ['done', {}],
    ]);
    const seen: string[] = [];
    await streamStartGoalConversation('我想学贝叶斯', {}, { onConversation: (id) => seen.push(id) });
    expect(seen).toEqual(['gc_early_1']);
  });

  it('收到带内 error 后连接才断：保留 serverError 与 422 恢复信封，不当传输失败回落', async () => {
    const envelope = makeEnvelope('模型部分产出');
    sseMock.streamSsePost.mockImplementationOnce((_url: string, _body: unknown, handlers: { onEvent: (e: string, d: unknown) => void }) => {
      handlers.onEvent('error', { status: 422, code: 'STRUCTURED_OUTPUT_INVALID', message: 'STRUCTURED_OUTPUT_INVALID', data: envelope });
      return Promise.reject(new Error('socket hang up'));
    });
    const err = await streamReplyGoalConversation('gc_test_1', '继续', {}, {}).catch((e) => e);
    expect(err.serverError).toBe(true);
    expect(err.transport).toBeUndefined();
    expect(err.recoveryEnvelope).toEqual(envelope);
  });
});
