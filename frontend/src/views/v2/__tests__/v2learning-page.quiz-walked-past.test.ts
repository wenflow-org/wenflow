/**
 * 待答小测在场时的输入区护栏（2026-12-13 用户走查）
 *
 * 旧实现把小测卡下的常规聊天框收成一条「本节的题还在等你 / 直接提问」窄带；
 * 用户走查指出它仍是第二个输入入口，而且是一句解释文案。现在小测在场时只保留
 * 小测卡自己的作答框（判定中/提交中也一样），卡片收起后才恢复常规输入栏。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const api = vi.hoisted(() => ({
  requestGet: vi.fn(),
  startSession: vi.fn(),
  getSessionDetail: vi.fn(),
  getLatestTaskEvaluation: vi.fn(),
  streamSendMessage: vi.fn(),
  sendMessage: vi.fn(),
  streamSubmitCheckpoint: vi.fn(),
  submitCheckpoint: vi.fn(),
  finalizeSessionReliably: vi.fn(),
  pauseSession: vi.fn().mockResolvedValue(1),
}));

vi.mock('@/utils/api', () => ({
  default: { get: api.requestGet, post: vi.fn() },
  API_BASE_URL: '/api',
}));

vi.mock('@/api/aiTeaching', () => ({
  createTeachingIdempotencyKey: (scope: string) => `${scope}:test-key`,
  aiTeachingAPI: {
    startSession: api.startSession,
    startReviewSession: vi.fn(),
    getSessionDetail: api.getSessionDetail,
    getLatestTaskEvaluation: api.getLatestTaskEvaluation,
    streamSendMessage: api.streamSendMessage,
    sendMessage: api.sendMessage,
    streamContinueSession: vi.fn(),
    streamSubmitCheckpoint: api.streamSubmitCheckpoint,
    submitCheckpoint: api.submitCheckpoint,
    finalizeSessionReliably: api.finalizeSessionReliably,
    pauseSession: api.pauseSession,
    resumeSession: vi.fn(),
    resetSession: vi.fn(),
    streamSendPeerMessage: vi.fn(),
    sendPeerMessage: vi.fn(),
  },
}));

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { taskId: 'task_1' }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import V2LearningPage from '../V2LearningPage.vue';

const PENDING_CP = {
  id: 'cp_1',
  type: 'single_choice',
  title: '作用域小测',
  question: '下面哪个说法正确？',
  options: [
    { id: 'opt_a', text: '函数内声明的变量只在函数内可见' },
    { id: 'opt_b', text: '全局变量在任何地方都不可见' },
  ],
};

async function mountPage() {
  const w = mount(V2LearningPage, { global: { stubs: { 'router-link': true } } });
  await flushPromises();
  await flushPromises();
  await flushPromises();
  return w;
}

describe('待答小测在场：只保留一个输入入口', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    api.requestGet.mockResolvedValue({ title: '作用域', pathTitle: '路径', learningPathId: 'lp_1' });
    api.getLatestTaskEvaluation.mockResolvedValue({});
    api.startSession.mockResolvedValue({
      sessionId: 's_quiz',
      revision: 3,
      mode: 'resumed',
      scene: { kind: 'resume', title: '接着上次' },
    });
    api.getSessionDetail.mockResolvedValue({
      revision: 3,
      messages: [
        { role: 'user', content: '什么是作用域？' },
        { role: 'assistant', content: '作用域是变量的可见范围。' },
      ],
      pendingCheckpoint: PENDING_CP,
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('小测卡在时不再挂常规输入栏或「直接提问」窄带', async () => {
    const w = await mountPage();
    expect(w.find('.checkpoint').exists(), '恢复待答小测应有卡片').toBe(true);
    expect(w.find('.composer').exists(), '小测在场时底部不允许再出现第二个输入入口').toBe(false);
    expect(w.find('.composer__yield').exists(), '旧的让位窄带必须移除').toBe(false);
    expect(w.find('.checkpoint__aside').exists(), '页面不允许出现解释文案').toBe(false);
    w.unmount();
  });

  it('跳过后卡片收起，常规输入栏回来', async () => {
    api.submitCheckpoint.mockResolvedValue({ revision: 5 });
    const w = await mountPage();
    expect(w.find('.checkpoint').exists()).toBe(true);
    expect(w.find('.composer').exists()).toBe(false);

    await w.find('.checkpoint__skip').trigger('click');
    await flushPromises();

    expect(api.submitCheckpoint).toHaveBeenCalled();
    expect(w.find('.checkpoint').exists(), '跳过后卡片收起').toBe(false);
    expect(w.find('.composer').exists(), '卡片收起后恢复常规输入栏').toBe(true);
    expect(w.find('.composer__yield').exists()).toBe(false);
    w.unmount();
  });
});
