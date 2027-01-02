/**
 * 已结算任务的「完成任务」入口回归（2026-11-03 走查 S4-5）。
 *
 * 评估页顶部写「本次学习已结束」，底部却仍递一颗「完成任务」并注明会推进路径进度，
 * 而路径页早已把这节计入完成（阶段 1 = 1/2）。修法是按课次状态（task.status）探测并撤掉该入口。
 *
 * 这里锁的是**首屏漏斗**：已结束的会话不会再进轮询，只有 fetchEvaluation 那一跳会跑；
 * 探针若只挂在 pollEvaluation 上，则线上表现就是「按钮照旧在」——正是本次实测踩到的坑。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import LearningEvaluationPage from '../LearningEvaluationPage.vue';

const pushMock = vi.hoisted(() => vi.fn());
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { taskId: 't1', sessionId: 's1' }, query: { pathId: 'p1' } }),
  useRouter: () => ({ push: pushMock, back: vi.fn() }),
}));

const getSessionDetailMock = vi.hoisted(() => vi.fn());
const finalizeSessionReliablyMock = vi.hoisted(() => vi.fn());
const regenerateWrapupMock = vi.hoisted(() => vi.fn());
vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: {
    getSessionDetail: getSessionDetailMock,
    finalizeSessionReliably: finalizeSessionReliablyMock,
    regenerateWrapup: regenerateWrapupMock,
  },
}));

vi.mock('@/utils/toast', () => ({
  toast: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

// api.get 是探测课次状态的通道；拦截器已剥掉 axios 自己的层，留给 unwrap 的是 {success,data} 信封
const apiGetMock = vi.hoisted(() => vi.fn());
vi.mock('@/utils/api', () => ({
  default: { get: apiGetMock, post: vi.fn(async () => ({ data: {} })) },
}));

vi.mock('@/utils/projection', () => ({ isProjectionMode: vi.fn(() => false) }));
vi.mock('@/views/admin/useConfirm', () => ({ askConfirm: vi.fn(async () => true) }));
vi.mock('@/components/MarkdownRenderer.vue', () => ({ default: { template: '<div class="stub-md" />' } }));
vi.mock('@/components/learning/SessionFeedbackPanel.vue', () => ({ default: { template: '<div class="stub-feedback" />' } }));

// 桩件保留 taskCompleted 声明，才能读回页面传下去的口径
vi.mock('@/components/CompletionCard.vue', () => ({
  default: {
    name: 'CompletionCard',
    props: ['topic', 'masteredCount', 'totalCount', 'duration', 'messageCount', 'wrapup', 'advisory', 'busy', 'taskCompleted'],
    emits: ['action', 'advisory-action'],
    template: '<div class="stub-completion" />',
  },
}));

const finishedDetail = {
  status: 'completed',
  topic: '核对源表列名',
  duration: 12,
  revision: 7,
  knowledgePoints: [],
  messages: [{ role: 'assistant', content: '先看表头', timestamp: '2026-10-29T02:00:00.000Z' }],
  wrapup: {
    status: 'ready',
    sources: { summary: 'ok', evaluation: 'ok' },
    summary: { topicSummary: '本节总结', knowledgeSummary: '', practiceAdvice: '', learningEvaluation: '' },
  },
};

describe('LearningEvaluationPage 已结算任务的入口口径', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionDetailMock.mockResolvedValue(finishedDetail);
  });

  it('首屏加载即探测，课次已完成 → 桌面操作栏与窄屏吸底条都收起「核验完成」', async () => {
    apiGetMock.mockResolvedValue({ data: { status: 'completed' } });
    const w = mount(LearningEvaluationPage);
    await flushPromises();

    expect(apiGetMock).toHaveBeenCalledWith('/learning/tasks/t1');
    /* 2026-11-06：推进动作从卡尾上移到页面顶部操作栏，卡不再接 taskCompleted prop；
       口径断言改在入口本身（顶栏 + 吸底条，两处必须一致） */
    expect(w.find('.evaluation-head__complete').exists()).toBe(false);
    const barBtns = w.findAll('.evaluation-ctabar button').map((b) => b.text());
    expect(barBtns).not.toContain('核验完成');
    // CL-06（2027-01-01 走查）：吸底条返回动作与 ⋮ 菜单 / 桌面页头统一为「返回学习路径」
    expect(barBtns).toEqual(['继续练习', '返回学习路径']);
  });

  it('课次未完成 → 顶栏与吸底条都递「核验完成」', async () => {
    apiGetMock.mockResolvedValue({ data: { status: 'in_progress' } });
    const w = mount(LearningEvaluationPage);
    await flushPromises();

    expect(w.find('.evaluation-head__complete').exists()).toBe(true);
    const barBtns = w.findAll('.evaluation-ctabar button').map((b) => b.text());
    // CL-05/06：未结算仍由「核验完成」当唯一主按钮；返回动作文案与桌面统一
    expect(barBtns).toEqual(['继续练习', '核验完成', '返回学习路径']);
  });

  it('已完成且有下一节 → 吸底条主操作对齐桌面：下一节 › 为主按钮，继续练习退为次按钮', async () => {
    // CL-05（2027-01-01 走查）：此前 390 吸底条主按钮是「继续练习」，「下一节」只藏在 ⋮ 菜单，
    // 与桌面页头（下一节=蓝色主按钮）主次相反。
    apiGetMock.mockImplementation((url: string) => {
      if (url === '/learning/tasks/t1') {
        return Promise.resolve({ data: { status: 'completed', learningPathId: 'p1' } });
      }
      if (url === '/learning/paths/p1') {
        return Promise.resolve({
          data: {
            milestones: [
              { subtasks: [{ id: 't1', title: '本节', status: 'completed' }, { id: 't2', title: '下一节', status: 'todo' }] },
            ],
          },
        });
      }
      return Promise.resolve({ data: null });
    });
    const w = mount(LearningEvaluationPage);
    await flushPromises();

    const next = w.find('.evaluation-ctabar .evaluation-ctabar__next');
    expect(next.exists()).toBe(true);
    expect(next.text()).toBe('下一节 ›');
    expect(next.classes()).toContain('evaluation-ctabar__btn--primary');
    const barBtns = w.findAll('.evaluation-ctabar button').map((b) => b.text());
    expect(barBtns).toEqual(['下一节 ›', '继续练习', '返回学习路径']);
    // 一屏只有一个主按钮：继续练习不再实心
    const cont = w.findAll('.evaluation-ctabar button').find((b) => b.text() === '继续练习');
    expect(cont?.classes()).not.toContain('evaluation-ctabar__btn--primary');
    // 点击直达下一节并保留路径上下文
    await next.trigger('click');
    expect(pushMock).toHaveBeenCalledWith({ path: '/learn/t2', query: { pathId: 'p1' } });
  });

  it('探测失败按未结算处理，不改变既有入口', async () => {
    apiGetMock.mockRejectedValue(new Error('boom'));
    const w = mount(LearningEvaluationPage);
    await flushPromises();

    expect(w.find('.evaluation-head__complete').exists()).toBe(true);
  });
});
