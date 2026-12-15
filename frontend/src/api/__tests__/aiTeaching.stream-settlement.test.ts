// @vitest-environment node
/**
 * 流式收尾语义回归（audit B-02 / B-05）：
 * - 检查点提交流收到带内 error（后端写 error 后直接 end，无 done）必须立即 reject 并保留原文；
 * - 流正常 EOF 但没有 done：有 final 就 resolve，什么都没有则 transport=true（允许非流式回退）；
 * - 普通/续讲消息在已收到 delta 后「干净 EOF 无 final」必须标 partialStream，不能触发自动重发。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const sse = vi.hoisted(() => ({ streamSsePost: vi.fn() }));

vi.mock('../../utils/sse', () => ({ streamSsePost: sse.streamSsePost }));
vi.mock('../../utils/api', () => ({ default: { post: vi.fn(), get: vi.fn() }, AI_REQUEST_TIMEOUT: 1000 }));

import { aiTeachingAPI } from '../aiTeaching';

type RawHandlers = { onEvent: (event: string, data: unknown) => void };

function drive(events: Array<[string, unknown]>, end: 'resolve' | 'hang' = 'resolve') {
  sse.streamSsePost.mockImplementationOnce((_url: string, _body: unknown, handlers: RawHandlers) => {
    for (const [event, data] of events) handlers.onEvent(event, data);
    return end === 'resolve' ? Promise.resolve() : new Promise(() => {});
  });
}

describe('streamSubmitCheckpoint 收尾语义', () => {
  beforeEach(() => sse.streamSsePost.mockReset());

  it('带内 error 立即 reject：不等 done / 看门狗，保留 code/status/message', async () => {
    drive([['error', { code: 'TEACHING_SESSION_STALE', status: 409, message: '课堂状态已变化，请刷新重试' }]], 'hang');
    await expect(
      aiTeachingAPI.streamSubmitCheckpoint('s1', 'cp1', { selectedOptionIds: ['a'] }, 2, {})
    ).rejects.toMatchObject({
      serverError: true,
      code: 'TEACHING_SESSION_STALE',
      status: 409,
      message: '课堂状态已变化，请刷新重试',
    });
  });

  it('final + done 正常 resolve', async () => {
    drive([
      ['judgement', { passed: true, judgedBy: 'code', detail: null }],
      ['final', { data: { passed: true, feedback: '对', revision: 3 } }],
      ['done', {}],
    ]);
    await expect(
      aiTeachingAPI.streamSubmitCheckpoint('s1', 'cp1', { selectedOptionIds: ['a'] }, 2, {})
    ).resolves.toMatchObject({ passed: true, feedback: '对', revision: 3 });
  });

  it('final 后干净 EOF（缺 done）也 resolve，不挂到看门狗', async () => {
    drive([['final', { data: { passed: false, feedback: '再想想', revision: 4 } }]]);
    await expect(
      aiTeachingAPI.streamSubmitCheckpoint('s1', 'cp1', { answerText: 'x' }, 2, {})
    ).resolves.toMatchObject({ passed: false, feedback: '再想想', revision: 4 });
  });

  it('无任何事件的干净 EOF 以 transport=true reject（允许安全回退非流式）', async () => {
    drive([]);
    await expect(
      aiTeachingAPI.streamSubmitCheckpoint('s1', 'cp1', { answerText: 'x' }, 2, {})
    ).rejects.toMatchObject({ transport: true });
  });
});

describe('streamSendMessage / streamContinueSession 干净 EOF 的 partialStream 标记', () => {
  beforeEach(() => sse.streamSsePost.mockReset());

  it('已收到 delta 后无 final 结束 → partialStream=true（不触发自动重发）', async () => {
    drive([['delta', { text: '半截回复' }]]);
    await expect(
      aiTeachingAPI.streamSendMessage('s1', '你好', 1, { onDelta: () => {} })
    ).rejects.toMatchObject({ partialStream: true });
  });

  it('续讲流收到 delta 后无 final 结束 → partialStream=true', async () => {
    drive([['delta', { text: '接着上次' }]]);
    await expect(
      aiTeachingAPI.streamContinueSession('s1', 1, { onDelta: () => {} })
    ).rejects.toMatchObject({ partialStream: true });
  });

  it('完全没收到内容就 EOF → 不标 partialStream（可安全回退/重试）', async () => {
    drive([]);
    await expect(
      aiTeachingAPI.streamSendMessage('s1', '你好', 1, { onDelta: () => {} })
    ).rejects.not.toMatchObject({ partialStream: true });
  });
});
