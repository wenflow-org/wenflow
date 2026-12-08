/**
 * 500/502/503 不得被当成终态（2026-12-08 审计 P2）：
 * 结算/总结生成期一次瞬时 5xx 就让学习反馈页停止轮询并显示「加载评估失败」，
 * 与后端「结算有界自愈 + 自动重试」的设计相悖。404/401 仍是确定性终态。
 *
 * 这里只钉轮询行为（调次），不钉文案：文案随降级横幅/错误态多处复用，容易互相干扰。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import LearningEvaluationPage from '../LearningEvaluationPage.vue';

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { taskId: 't1', sessionId: 's1' }, query: {} }),
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}));

const getSessionDetailMock = vi.hoisted(() => vi.fn());

vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: {
    getSessionDetail: getSessionDetailMock,
    finalizeSessionReliably: vi.fn(),
    regenerateWrapup: vi.fn(),
  },
}));

vi.mock('@/utils/toast', () => ({
  toast: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock('@/utils/api', () => ({
  default: { post: vi.fn(async () => ({ data: {} })), get: vi.fn(async () => ({ data: {} })) },
}));
vi.mock('@/utils/projection', () => ({ isProjectionMode: vi.fn(() => false) }));
vi.mock('@/views/admin-redesign/useConfirm', () => ({ askConfirm: vi.fn(async () => true) }));
vi.mock('@/components/MarkdownRenderer.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/learning/SessionFeedbackPanel.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/CompletionCard.vue', () => ({
  default: { name: 'CompletionCard', props: ['topic'], template: '<div class="stub-completion" />' },
}));

describe('学习反馈页 5xx 可重试', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('500 走可重试分支：页面会再次拉取（不停轮询）', async () => {
    getSessionDetailMock.mockRejectedValue(
      Object.assign(new Error('Internal Server Error'), { status: 500 }),
    );

    const w = mount(LearningEvaluationPage);
    await flushPromises();
    const firstRound = getSessionDetailMock.mock.calls.length;

    // POLL_INTERVAL_MS = 2000；等到 2.2s 应至少再拉一次
    await new Promise((resolve) => setTimeout(resolve, 2300));
    await flushPromises();

    expect(getSessionDetailMock.mock.calls.length).toBeGreaterThan(firstRound);
    w.unmount();
  }, 10000);

  it('404 是确定性终态：首轮后不再轮询', async () => {
    getSessionDetailMock.mockRejectedValue(Object.assign(new Error('课程不存在'), { status: 404 }));

    const w = mount(LearningEvaluationPage);
    await flushPromises();
    const firstRound = getSessionDetailMock.mock.calls.length;

    await new Promise((resolve) => setTimeout(resolve, 2300));
    await flushPromises();

    expect(getSessionDetailMock.mock.calls.length).toBe(firstRound);
    w.unmount();
  }, 10000);
});