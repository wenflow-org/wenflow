/** R19：反馈页 CompletionCard 的掌握数必须与课内要点条、完成弹窗同一口径（平台看板 + wrapup.progress）。 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import LearningEvaluationPage from '../LearningEvaluationPage.vue';

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { taskId: 't1', sessionId: 's1' }, query: { pathId: 'p1' } }),
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
}));

const getSessionDetailMock = vi.hoisted(() => vi.fn());
vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: {
    getSessionDetail: getSessionDetailMock,
    finalizeSessionReliably: vi.fn(),
    listRetentionProbesDue: vi.fn(async () => []),
    getReviewDue: vi.fn(async () => []),
  },
}));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() } }));
vi.mock('@/utils/api', () => ({ default: { post: vi.fn(async () => ({ data: {} })), get: vi.fn(async () => ({ data: {} })) } }));
vi.mock('@/utils/projection', () => ({ isProjectionMode: vi.fn(() => false) }));
vi.mock('@/views/admin/useConfirm', () => ({ askConfirm: vi.fn(async () => true) }));
vi.mock('@/components/MarkdownRenderer.vue', () => ({ default: { template: '<div class="stub-md" />' } }));
vi.mock('@/components/TeachingDiagram.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/TeachingFigure.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/learning/SessionFeedbackPanel.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/learning/EmergentAdoptionCard.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/AiContentNote.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/ImmersiveMenu.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/CompletionCard.vue', () => ({
  default: {
    name: 'CompletionCard',
    props: ['topic', 'masteredCount', 'totalCount', 'duration', 'wrapup', 'advisory', 'busy', 'blocked', 'knowledgePoints'],
    emits: ['advisory-action'],
    template: '<div class="stub-completion" />',
  },
}));

function detail(progress: Record<string, unknown> | undefined) {
  return {
    status: 'completed',
    topic: '把常见教学方法放到知识类型与认知层级谱系上',
    duration: 25,
    revision: 7,
    knowledgePoints: [
      // R19 本地第 2 课实测：课内看板两条都是 mastered → 课内 2/2
      { name: '教学方法的学习负担位置决定其适配目标', status: 'mastered', progress: 100 },
      { name: '认知层级按目标动词与对象复杂度判定', status: 'mastered', progress: 100 },
    ],
    messages: [
      { role: 'assistant', content: '先看五种教学方法的常见描述', timestamp: '2026-12-21T16:43:10.023Z' },
      { role: 'user', content: 'PBL 更重发现', timestamp: '2026-12-21T16:44:10.023Z' },
    ],
    wrapup: {
      status: 'ready',
      sources: { summary: 'ok', evaluation: 'ok' },
      summary: { topicSummary: '本节总结', knowledgeSummary: '', practiceAdvice: '', learningEvaluation: '' },
      ...(progress ? { progress } : {}),
    },
  };
}

describe('R19 反馈页掌握数：与课内/完成弹窗同源', () => {
  beforeEach(() => vi.clearAllMocks());

  it('看板两条 mastered → 传 2/2，与课内要点条一致', async () => {
    getSessionDetailMock.mockResolvedValue(detail({ newlyMastered: [], unchangedMastered: [], stillLearning: [], movedToReview: [] }));
    const w = mount(LearningEvaluationPage);
    await flushPromises();
    const cc = w.findComponent({ name: 'CompletionCard' });
    expect(cc.props('masteredCount')).toBe(2);
    expect(cc.props('totalCount')).toBe(2);
  });

  it('看板未回写但 wrapup.progress 已确认掌握 → 仍按 2/2（与完成弹窗的结算后同步一致）', async () => {
    const d = detail({ newlyMastered: ['教学方法的学习负担位置决定其适配目标', '认知层级按目标动词与对象复杂度判定'], unchangedMastered: [], stillLearning: [], movedToReview: [] });
    d.knowledgePoints = [
      { name: '教学方法的学习负担位置决定其适配目标', status: 'learning', progress: 85 },
      { name: '认知层级按目标动词与对象复杂度判定', status: 'learning', progress: 85 },
    ];
    getSessionDetailMock.mockResolvedValue(d);
    const w = mount(LearningEvaluationPage);
    await flushPromises();
    const cc = w.findComponent({ name: 'CompletionCard' });
    expect(cc.props('masteredCount')).toBe(2);
  });

  it('没有 wrapup.progress 时退回看板 mastered 数（旧数据 1/2）', async () => {
    const d = detail(undefined);
    d.knowledgePoints = [
      { name: 'A', status: 'mastered', progress: 100 },
      { name: 'B', status: 'learning', progress: 60 },
    ];
    getSessionDetailMock.mockResolvedValue(d);
    const w = mount(LearningEvaluationPage);
    await flushPromises();
    const cc = w.findComponent({ name: 'CompletionCard' });
    expect(cc.props('masteredCount')).toBe(1);
  });
});