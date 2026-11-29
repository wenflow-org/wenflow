/**
 * V2Dashboard 课前复习提示回归（2026-11-29 用户定稿）：
 * 原「今日安排」独立卡已删——它自己写着「不用额外安排」，却把左右两栏撑得不等高。
 * 现在复习只作为「今日行动」卡里的一行轻提示：
 * - 数量优先课内温故计划（本节实际会接的），计划拿不到时回退到期清单里的偏弱计数；
 * - 概念明细、排队量、明日预告、逐条记忆强度仍归学习状态页，不再出现在学习台；
 * - 没有任何到期/计划时整行不渲染，不占位、不显示 0。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';

const getMock = vi.hoisted(() => vi.fn());
const getStats = vi.hoisted(() => vi.fn());
const getPaths = vi.hoisted(() => vi.fn());
const getAdaptiveGuidance = vi.hoisted(() => vi.fn());

vi.mock('@/utils/api', () => ({
  default: { get: getMock },
}));
vi.mock('@/api/learning', () => ({
  learningAPI: {
    getStats,
    getPaths,
    getAdaptiveGuidance,
    retryPathEnrichment: vi.fn(),
    retryPathGeneration: vi.fn(),
  },
}));
vi.mock('@/stores/user', () => ({
  useUserStore: () => ({ user: null }),
}));
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

import V2Dashboard from '../V2Dashboard.vue';

const DUE_ITEMS = [
  { conceptKey: 'c1', label: '翻页动作不依赖记得去翻', retention: 0.42, reason: 'below-threshold', estimatedMinutes: 8 },
  { conceptKey: 'c2', label: '收尾动作的完整流程', retention: 0.55, reason: 'below-threshold', estimatedMinutes: 11 },
  { conceptKey: 'c3', label: '触发载体的时效衰减与定期更新', retention: 0.87, reason: 'interval-elapsed', estimatedMinutes: 17 },
  { conceptKey: 'c4', label: '在动作层面设计无冲突的重启流程', retention: 0.88, reason: 'interval-elapsed', estimatedMinutes: 18 },
  { conceptKey: 'c5', label: '间隔复习对抗遗忘', retention: 0.89, reason: 'interval-elapsed', estimatedMinutes: 18 },
];

/** 课内温故计划：本节按负担预算只接 3 个，另有 4 个排队 */
const PLAN = {
  items: [
    { conceptKey: 'c1', label: '翻页动作不依赖记得去翻', retention: 0.42, load: 1, loadFactors: [], originPathTitle: '收尾习惯' },
    { conceptKey: 'c2', label: '收尾动作的完整流程', retention: 0.55, load: 1.5, loadFactors: ['type:process'], originPathTitle: null },
    { conceptKey: 'c3', label: '触发载体的时效衰减与定期更新', retention: 0.87, load: 1, loadFactors: [], originPathTitle: null },
  ],
  budget: 2,
  usedLoad: 3.5,
  backlogCount: 4,
  daily: { date: '2026-09-15', limitLoad: 6, usedLoad: 3.5, remainingLoad: 2.5 },
  tomorrowCount: 5,
  successRate: null,
  relearnSuggestions: [{ conceptKey: 'c9', label: '老卡点', consecutiveAgain: 3 }],
};

interface MountOptions {
  withPlan?: boolean;
  plan?: Record<string, unknown>;
  due?: unknown[];
}

async function mountDashboard(options: MountOptions = {}) {
  getStats.mockResolvedValue({});
  getPaths.mockResolvedValue([
    {
      id: 'lp1',
      title: '测试路径',
      status: 'active',
      generationLifecycle: { phase: 'ready' },
      milestones: [
        { title: '阶段一', status: 'active', subtasks: [{ id: 't1', title: '任务一', status: 'in_progress', estimatedMinutes: 25 }] },
      ],
    },
  ]);
  getAdaptiveGuidance.mockResolvedValue(null);
  getMock.mockImplementation((url: string) => {
    if (String(url).includes('/ai-teaching/review/plan')) {
      return options.withPlan === false
        ? Promise.reject(new Error('offline'))
        : Promise.resolve({ data: options.plan ?? PLAN });
    }
    if (String(url).includes('/ai-teaching/review/due')) {
      return Promise.resolve({ data: { items: options.due ?? DUE_ITEMS } });
    }
    if (String(url).includes('/users/me/sessions')) return Promise.resolve({ data: [] });
    if (String(url).includes('/achievements/all')) return Promise.resolve({ data: [] });
    return Promise.resolve({ data: {} });
  });
  const w = mount(V2Dashboard, {
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
  });
  await flushPromises();
  return w;
}

describe('V2Dashboard 课前复习提示（并入今日行动卡）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    getMock.mockReset();
    getStats.mockReset();
    getPaths.mockReset();
    getAdaptiveGuidance.mockReset();
  });

  it('以课内温故计划为准，给一行「本节开头含 N 个旧知识点复习」', async () => {
    const w = await mountDashboard();
    const hint = w.find('.action .action__review');
    expect(hint.exists()).toBe(true);
    expect(hint.text()).toBe('本节开头含 3 个旧知识点复习');
  });

  it('温故计划拿不到时回退到期清单里的偏弱计数', async () => {
    const w = await mountDashboard({ withPlan: false });
    expect(w.find('.action__review').text()).toBe('本节开头先复习 2 个偏弱知识点');
  });

  it('没有任何到期/计划时整行不渲染，不占位也不显示 0', async () => {
    const w = await mountDashboard({ due: [], plan: { items: [], backlogCount: 0, budget: 0 } });
    expect(w.find('.action__review').exists()).toBe(false);
    expect(w.text()).not.toContain('本节开头');
  });

  it('独立的「今日安排」卡与复习明细全部退役', async () => {
    const w = await mountDashboard();
    expect(w.find('.agenda').exists()).toBe(false);
    expect(w.text()).not.toContain('今日安排');
    expect(w.text()).not.toContain('没有单独的复习课');
    expect(w.text()).not.toContain('排队 4');
    expect(w.text()).not.toContain('明天预计 5');
    expect(w.text()).not.toContain('42%');
    expect(w.findAll('.review__item').length).toBe(0);
  });
});
