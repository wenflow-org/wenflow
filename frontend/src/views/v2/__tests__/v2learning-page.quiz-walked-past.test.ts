/**
 * 「待答小测被越过」提示的护栏（2026-11-06 走查）
 *
 * 后端出题闸门是硬拦：会话里只要还挂着 pendingCheckpoint，本回合及后续回合都不会再出题
 * （teaching-checkpoint.ts checkCheckpointEmission）。于是「第一道题不答、直接继续聊」
 * 的真实后果是——本节后面再没有小测，而界面原先零提示，用户只会觉得「怎么不考了」。
 *
 * 2026-12-12 铁律：页面不写解释说明文案，越过小测不再挂旁注。
 * 本护栏改为锁行为：越过后卡片仍在、同题重发不丢卡、跳过收卡、换题正常渲染。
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

async function sendText(w: Awaited<ReturnType<typeof mountPage>>, text: string) {
  /* 2026-12-05：小测在场时输入区让位成一条窄带（不再是那个点不动的聊天框），
     要打字得先点「直接提问」把完整输入栏叫回来——与真人操作同一条路径。 */
  const yieldBar = w.find('.composer__yield');
  if (yieldBar.exists()) {
    await yieldBar.trigger('click');
    await flushPromises();
  }
  await w.find('.composer__textarea').setValue(text);
  await w.find('.composer__textarea').trigger('keydown', { key: 'Enter' });
  await flushPromises();
  await flushPromises();
}

describe('待答小测被越过：只保留卡片，不写后果说明', () => {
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

  it('不答直接继续聊 → 卡片仍在，页面不出现后果说明', async () => {
    /* 服务端在有待答检查点时不会再出题：同一道题原样随回合下发（同一 id） */
    api.streamSendMessage.mockResolvedValue({
      revision: 4,
      aiResponse: '那我们继续下一个话题。',
      checkpoint: PENDING_CP,
    });

    const w = await mountPage();
    expect(w.find('.checkpoint').exists(), '恢复待答小测应有卡片').toBe(true);
    expect(w.find('.checkpoint__aside').exists(), '页面不允许出现解释文案').toBe(false);

    await sendText(w, '先跳过这题，我想问个别的');

    expect(w.find('.checkpoint').exists(), '越过小测后卡片仍应挂着').toBe(true);
    expect(w.find('.checkpoint__aside').exists(), '2026-12-12 铁律：不得出现任何解释说明文案').toBe(false);

    w.unmount();
  });

  it('新回合又下发同一道题 → 卡片继续保留（不是一闪而过）', async () => {
    api.streamSendMessage.mockResolvedValue({
      revision: 4,
      aiResponse: '继续。',
      checkpoint: PENDING_CP,
    });

    const w = await mountPage();
    await sendText(w, '再说说闭包');
    expect(w.find('.checkpoint').exists()).toBe(true);

    await sendText(w, '还有呢');
    expect(w.find('.checkpoint').exists(), '同一道题挂着，卡片不该消失').toBe(true);
    expect(w.find('.checkpoint__aside').exists()).toBe(false);

    w.unmount();
  });

  it('跳过 → 卡片收起', async () => {
    api.streamSendMessage.mockResolvedValue({
      revision: 4,
      aiResponse: '继续。',
      checkpoint: PENDING_CP,
    });
    api.submitCheckpoint.mockResolvedValue({ revision: 5 });

    const w = await mountPage();
    await sendText(w, '先跳过');
    expect(w.find('.checkpoint').exists()).toBe(true);

    await w.find('.checkpoint__skip').trigger('click');
    await flushPromises();

    expect(api.submitCheckpoint).toHaveBeenCalled();
    expect(w.find('.checkpoint').exists(), '跳过后卡片收起').toBe(false);
    expect(w.find('.checkpoint__aside').exists()).toBe(false);

    w.unmount();
  });

  it('换成另一道题 → 新题正常渲染', async () => {
    api.streamSendMessage.mockResolvedValueOnce({
      revision: 4,
      aiResponse: '继续。',
      checkpoint: PENDING_CP,
    });

    const w = await mountPage();
    await sendText(w, '先跳过');
    expect(w.find('.checkpoint').exists()).toBe(true);

    api.streamSendMessage.mockResolvedValueOnce({
      revision: 5,
      aiResponse: '再来一道。',
      checkpoint: { ...PENDING_CP, id: 'cp_2', question: '闭包捕获的是什么？' },
    });
    await sendText(w, '出个新题');

    expect(w.find('.checkpoint').exists(), '新题卡片应渲染').toBe(true);
    expect(w.find('.checkpoint__aside').exists()).toBe(false);

    w.unmount();
  });
});
