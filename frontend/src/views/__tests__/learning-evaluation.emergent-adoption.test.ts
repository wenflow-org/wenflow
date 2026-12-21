/**
 * LearningEvaluationPage × A10 课后采纳卡集成：
 * 有 pathId 才展示/拉取；无 pathId、API 缺失、请求失败都 fail-open 不阻塞页面；accepted 回显不可重复点。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import LearningEvaluationPage from '../LearningEvaluationPage.vue';

const routeState = vi.hoisted(() => ({
  params: { taskId: 't1', sessionId: 's1' },
  query: { pathId: 'p1' } as Record<string, string>,
}));
vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}));

const mocks = vi.hoisted(() => ({ getSessionDetail: vi.fn(), list: vi.fn(), accept: vi.fn() }));
vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: {
    getSessionDetail: mocks.getSessionDetail,
    listAdoptableEmergentCandidates: mocks.list,
    acceptEmergentCandidates: mocks.accept,
  },
}));

vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() } }));
vi.mock('@/utils/api', () => ({ default: { post: vi.fn(async () => ({ data: {} })), get: vi.fn(async () => ({ data: {} })) } }));
vi.mock('@/utils/projection', () => ({ isProjectionMode: vi.fn(() => false) }));
vi.mock('@/views/admin/useConfirm', () => ({ askConfirm: vi.fn(async () => true) }));
vi.mock('@/components/CompletionCard.vue', () => ({ default: { template: '<div class="stub-completion" />' } }));
vi.mock('@/components/MarkdownRenderer.vue', () => ({ default: { template: '<div class="stub-md" />' } }));
vi.mock('@/components/learning/SessionFeedbackPanel.vue', () => ({ default: { template: '<div class="stub-feedback" />' } }));

import { aiTeachingAPI } from '@/api/aiTeaching';

const wrapup = {
  status: 'complete',
  sources: { summary: 'model', evaluation: 'model' },
  summary: { topicSummary: '这节课学会了边际成本', knowledgeSummary: '', practiceAdvice: '', learningEvaluation: '' },
  progress: { newlyMastered: [], movedToReview: [], stillLearning: [], unchangedMastered: [] },
  evidence: {
    turnCount: 2, avgUnderstanding: null, avgEngagement: null, dominantCognitiveLevel: null,
    lastCognitiveLevel: null, topConfusionPoints: [], emotionalSignals: { positive: 0, neutral: 0, frustrated: 0, confused: 0 },
    completionCandidateSeen: false,
  },
};
const detail = {
  status: 'completed', topic: '一节课', duration: 12, revision: 1, knowledgePoints: [],
  messages: [{ role: 'user', content: '好', timestamp: '2026-12-21T02:00:00.000Z' }],
  wrapup,
};

const pending = {
  candidateId: 'cand-1', label: '边际成本的时机', claim: '短期停产决策看边际成本', kind: 'new_knowledge_point',
  quote: '老师，亏损时为什么还要继续生产？', sessionId: 's1', taskId: 't1',
  anchorKc: '成本曲线', anchorNodeId: 'node-cost', anchorNodeLabel: '成本曲线', state: 'pending',
};

async function mountReady() {
  const w = mount(LearningEvaluationPage);
  await flushPromises();
  return w;
}

describe('LearningEvaluationPage × A10 课后采纳卡', () => {
  beforeEach(() => {
    routeState.query = { pathId: 'p1' };
    mocks.getSessionDetail.mockReset();
    mocks.getSessionDetail.mockResolvedValue(detail);
    mocks.list.mockReset();
    mocks.accept.mockReset();
  });

  it('有 pathId：拉 adoptable 并展示卡片；勾选后 learner-accept 成功 → 已纳入待采用', async () => {
    mocks.list.mockResolvedValue([pending]);
    mocks.accept.mockResolvedValue({ accepted: ['cand-1'] });
    const w = await mountReady();

    expect(mocks.list).toHaveBeenCalledWith('p1');
    const card = w.find('.ea-card');
    expect(card.exists()).toBe(true);
    expect(card.text()).toContain('边际成本的时机');
    expect(card.text()).toContain('短期停产决策看边际成本');
    expect(card.text()).toContain('待验证');

    await w.find('.ea-card .eac-item__checkbox').setValue(true);
    await w.find('.ea-card__accept').trigger('click');
    await flushPromises();

    expect(mocks.accept).toHaveBeenCalledWith('p1', ['cand-1']);
    expect(w.find('.ea-card__notice--ok').text()).toBe('已纳入待采用；下次调整学习路径时生效');
    expect(w.findAll('.eac-item[data-state="accepted"]')).toHaveLength(1);
    expect(w.findAll('.ea-card input[type="checkbox"]')).toHaveLength(0);
    w.unmount();
  });

  it('无 pathId：不请求、不渲染卡片，页面正常展示评估内容', async () => {
    routeState.query = {};
    mocks.list.mockResolvedValue([pending]);
    const w = await mountReady();

    expect(mocks.list).not.toHaveBeenCalled();
    expect(w.find('.ea-card').exists()).toBe(false);
    expect(w.find('.evaluation-transcript-card').exists()).toBe(true);
    w.unmount();
  });

  it('adoptable 成员缺失（旧后端 / 旧 mock）：fail-open，页面正常渲染不报错', async () => {
    const api = aiTeachingAPI as unknown as Record<string, unknown>;
    const original = api.listAdoptableEmergentCandidates;
    delete api.listAdoptableEmergentCandidates;
    try {
      const w = await mountReady();
      expect(w.find('.ea-card').exists()).toBe(false);
      expect(w.find('.evaluation-transcript-card').exists()).toBe(true);
      w.unmount();
    } finally {
      api.listAdoptableEmergentCandidates = original;
    }
  });

  it('adoptable 请求失败：fail-open，不渲染卡片也不阻塞页面', async () => {
    mocks.list.mockRejectedValue(new Error('network down'));
    const w = await mountReady();

    expect(mocks.list).toHaveBeenCalledWith('p1');
    expect(w.find('.ea-card').exists()).toBe(false);
    expect(w.find('.evaluation-transcript-card').exists()).toBe(true);
    w.unmount();
  });

  it('已 accepted 回显：展示「已纳入待采用」，无勾选框、不可重复点', async () => {
    mocks.list.mockResolvedValue([{ ...pending, state: 'accepted' }]);
    const w = await mountReady();

    expect(w.find('.ea-card').exists()).toBe(true);
    expect(w.findAll('.eac-item[data-state="accepted"]')).toHaveLength(1);
    expect(w.findAll('.ea-card input[type="checkbox"]')).toHaveLength(0);
    expect(w.find('.ea-card__accept').exists()).toBe(false);
    expect(w.find('.ea-card').text()).toContain('✓ 已纳入待采用');
    w.unmount();
  });
});
