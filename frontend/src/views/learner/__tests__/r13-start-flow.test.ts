/**
 * R13（2026-12-22）起步链路回归：
 *  A. /learning-state 空态主 CTA 直达 /goal-conversation（与 /knowledge-map 的空态入口一致），
 *     不再中转同样为空的 /learning-paths；无学习记录时的曲线空态同理；
 *     已有学习记录时 R10 的「查看学习记录 → /user/learning-history」策略不回退。
 *  B. 首次引导第 4/4 步只保留一个次级出口（「先看看学习台」），不再与「跳过引导」并排；
 *     主 CTA「开始规划」保留；前几步的「跳过引导」行为不回退。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import V2LearningState from '../V2LearningState.vue';
import V2Onboarding from '../V2Onboarding.vue';

const getMock = vi.hoisted(() => vi.fn());
const postMock = vi.hoisted(() => vi.fn());
const pushMock = vi.hoisted(() => vi.fn());
const replaceMock = vi.hoisted(() => vi.fn());
const routeState = vi.hoisted(() => ({ query: {} as Record<string, string> }));
const userMock = vi.hoisted(() => ({
  user: { name: '同学' } as { name?: string },
  isLoggedIn: true,
  ensureProfile: vi.fn(async () => ({ onboardingCompleted: false })),
  markOnboardingCompleted: vi.fn()
}));

vi.mock('@/utils/api', () => ({ default: { get: getMock, post: postMock } }));
vi.mock('@/api/metrics', () => ({
  metricsAPI: { getCurrentState: vi.fn(async () => ({ lss: 30, ktl: 1, lf: 20, lsb: 50 })) }
}));
vi.mock('@/api/learning', () => ({
  learningAPI: { getPaths: vi.fn(async () => []), requestPathReplan: vi.fn() }
}));
vi.mock('@/stores/user', () => ({ useUserStore: () => userMock }));
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>();
  return {
    ...actual,
    useRoute: () => routeState,
    useRouter: () => ({ push: pushMock, replace: replaceMock })
  };
});
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));
vi.mock('@/components/AiContentNote.vue', () => ({ default: { template: '<p class="stub-ai-note" />' } }));

/** 引导页里的 <router-link> 在测试环境没有路由插件：用最小 stub 渲染成可点的 <a>（不真跳转）。 */
const RouterLinkStub = defineComponent({
  name: 'RouterLink',
  props: { to: { type: String, default: '' } },
  setup(props, { slots }) {
    return () => h('a', {
      href: props.to,
      onClick: (e: MouseEvent) => e.preventDefault()
    }, slots.default ? slots.default() : []);
  }
});

function localDateKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** 近 7 天都有行但 lsb 全 null：/state/trends 还没形成曲线读数（hasAnyLoad=false）。 */
function trendsWithNullLsb() {
  const now = new Date();
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now);
    d.setDate(now.getDate() - (6 - i));
    return { date: localDateKey(d), lss: null, ktl: 0, lf: 0, lsb: null };
  });
}
const SESSION = () => ({ startTime: new Date().toISOString(), durationMinutes: 30 });
const MASTERED_NODE = { stability: 'stable', masteryScore: 0.92 };
const EMPTY_GUIDANCE = { copy: { todayActions: [], warningCopy: '' }, summary: {}, decisions: [] };

interface StateOpts {
  trends?: unknown[];
  sessions?: unknown[];
  nodes?: unknown[];
}
function mockStateApi(opts: StateOpts = {}) {
  getMock.mockImplementation((url: string) => {
    const u = String(url);
    if (u.includes('/users/me/sessions')) return Promise.resolve({ success: true, data: opts.sessions ?? [] });
    if (u.includes('/learning/concept-graph')) return Promise.resolve({ success: true, data: { nodes: opts.nodes ?? [] } });
    if (u.includes('/state/trends')) return Promise.resolve({ success: true, data: { trends: opts.trends ?? [] } });
    if (u.includes('/state/warnings')) return Promise.resolve({ success: true, data: { warnings: [] } });
    if (u.includes('/ai-teaching/review/due')) return Promise.resolve({ success: true, data: { items: [] } });
    if (u.includes('/ai-teaching/review/plan')) return Promise.resolve({ success: true, data: { items: [] } });
    if (u.includes('/learning/paths')) return Promise.resolve({ success: true, data: [] });
    if (u.includes('/adaptive-guidance/copy')) return Promise.resolve({ success: true, data: EMPTY_GUIDANCE });
    return Promise.resolve({ success: true, data: {} });
  });
}

function mountOnboarding() {
  return mount(V2Onboarding, {
    global: { components: { RouterLink: RouterLinkStub } }
  });
}

async function goToStep(w: VueWrapper, target: number) {
  for (let i = 0; i < 6; i += 1) {
    const label = w.find('.ob__progress-label').text();
    const cur = Number(label.match(/第\s*(\d+)/)?.[1] || 0);
    if (cur >= target) return;
    await w.find('.ob__cta').trigger('click');
    await flushPromises();
  }
  throw new Error('未走到第 ' + target + ' 步');
}

beforeEach(() => {
  getMock.mockReset();
  postMock.mockReset();
  postMock.mockResolvedValue({ success: true, data: {} });
  pushMock.mockReset();
  replaceMock.mockReset();
  routeState.query = {};
  userMock.user = { name: '同学' };
  userMock.isLoggedIn = true;
  userMock.ensureProfile.mockReset();
  userMock.ensureProfile.mockResolvedValue({ onboardingCompleted: false });
  userMock.markOnboardingCompleted.mockReset();
});

describe('R13-A /learning-state 空态 CTA 直达目标规划', () => {
  it('整页空态「开始规划」点击后直接 push /goal-conversation，不经过 /learning-paths', async () => {
    mockStateApi({ trends: [], sessions: [], nodes: [] });
    const w = mount(V2LearningState);
    await flushPromises();

    const hero = w.find('.state__hero');
    expect(hero.exists()).toBe(true);
    expect(hero.text()).toContain('还没有学习状态');
    expect(hero.text()).toContain('完成一次学习后，这里会记录节奏与掌握情况。');
    const cta = hero.find('.v2result__action');
    expect(cta.text()).toBe('开始规划');

    await cta.trigger('click');
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledWith('/goal-conversation');
    expect(pushMock).not.toHaveBeenCalledWith('/learning-paths');
    w.unmount();
  });

  it('尚无学习记录时的曲线空态：「去开始学习」链接指向 /goal-conversation（文案先提示规划目标）', async () => {
    // 仅有未掌握知识点：不是整页空态，但还没有任何学习记录 → 走 LearningStateTrendEmpty
    mockStateApi({ trends: [], sessions: [], nodes: [{ stability: 'unknown', masteryScore: 0.1 }] });
    const w = mount(V2LearningState);
    await flushPromises();

    expect(w.find('.state__hero').exists()).toBe(false);
    const empty = w.find('.chart__empty--first');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain('先规划第一个目标');
    expect(empty.text()).not.toContain('查看学习记录');
    const cta = empty.find('.chart__empty-cta');
    expect(cta.text()).toBe('去开始学习');
    expect(cta.attributes('to')).toBe('/goal-conversation');
    expect(cta.attributes('to')).not.toBe('/learning-paths');
    expect(empty.find('.chart__empty-link').exists()).toBe(false);
    w.unmount();
  });

  it('已有学习记录时 R10 不回退：只给「查看学习记录 → /user/learning-history」，不并排第二枚「去开始学习」', async () => {
    mockStateApi({ trends: trendsWithNullLsb(), sessions: [SESSION()], nodes: [MASTERED_NODE] });
    const w = mount(V2LearningState);
    await flushPromises();

    const empty = w.find('.chart__empty--first');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain('已有学习记录');
    expect(empty.text()).not.toContain('去开始学习');
    const link = empty.find('.chart__empty-link');
    expect(link.text()).toContain('查看学习记录');
    expect(link.attributes('to')).toBe('/user/learning-history');
    expect(empty.find('.chart__empty-cta').exists()).toBe(false);
    expect(w.findAll('.chart__empty-cta').length).toBe(0);
    w.unmount();
  });
});

describe('R13-B 首次引导第 4/4 步只保留一个次级出口', () => {
  it('前 3 步仍有「跳过引导」；第 4/4 步只剩「先看看学习台」+ 主 CTA「开始规划」', async () => {
    const w = mountOnboarding();
    await flushPromises();

    for (const stepNo of [1, 2, 3]) {
      expect(w.find('.ob__progress-label').text()).toContain(`第 ${stepNo} / 4 步`);
      expect(w.find('.ob__later').exists()).toBe(true);
      expect(w.find('.ob__later').text()).toBe('跳过引导');
      expect(w.find('.ob__goal').exists()).toBe(false);
      await w.find('.ob__cta').trigger('click');
      await flushPromises();
    }

    expect(w.find('.ob__progress-label').text()).toContain('第 4 / 4 步');
    expect(w.find('.ob__cta').text()).toContain('开始规划');
    const goal = w.find('.ob__goal');
    expect(goal.exists()).toBe(true);
    expect(goal.text()).toBe('先看看学习台 ›');
    expect(goal.attributes('href')).toBe('/dashboard');
    // R13：第 4/4 步不再并排「跳过引导」——次级出口只有一个
    expect(w.find('.ob__later').exists()).toBe(false);
    expect(w.findAll('.ob__goal, .ob__later').length).toBe(1);
    expect(w.find('.ob__card').text()).not.toContain('跳过引导');
    w.unmount();
  });

  it('第 4/4 步主 CTA「开始规划」仍 markDone 并去 /goal-conversation', async () => {
    const w = mountOnboarding();
    await flushPromises();
    await goToStep(w, 4);

    expect(w.find('.ob__cta').text()).toContain('开始规划');
    await w.find('.ob__cta').trigger('click');
    await flushPromises();

    expect(userMock.markOnboardingCompleted).toHaveBeenCalledTimes(1);
    expect(postMock).toHaveBeenCalledWith('/users/me/onboarding');
    expect(replaceMock).toHaveBeenCalledTimes(1);
    expect(replaceMock).toHaveBeenCalledWith('/goal-conversation');
    w.unmount();
  });

  it('前几步的「跳过引导」不回退：第 1 步仍 markDone 并去 /dashboard', async () => {
    const w = mountOnboarding();
    await flushPromises();

    expect(w.find('.ob__later').text()).toBe('跳过引导');
    await w.find('.ob__later').trigger('click');
    await flushPromises();

    expect(userMock.markOnboardingCompleted).toHaveBeenCalledTimes(1);
    expect(postMock).toHaveBeenCalledWith('/users/me/onboarding');
    expect(replaceMock).toHaveBeenCalledTimes(1);
    expect(replaceMock).toHaveBeenCalledWith('/dashboard');
    w.unmount();
  });

  it('第 2 步的「跳过引导」仍可用；带 redirect 时回原目标', async () => {
    routeState.query = { redirect: '/library' };
    const w = mountOnboarding();
    await flushPromises();
    await goToStep(w, 2);

    expect(w.find('.ob__progress-label').text()).toContain('第 2 / 4 步');
    await w.find('.ob__later').trigger('click');
    await flushPromises();

    expect(userMock.markOnboardingCompleted).toHaveBeenCalledTimes(1);
    expect(replaceMock).toHaveBeenCalledWith('/library');
    w.unmount();
  });

  it('带 redirect 的第 4/4 步：主 CTA 显示「继续」并回原目标，仍只有一枚次级出口', async () => {
    routeState.query = { redirect: '/library?tab=all' };
    const w = mountOnboarding();
    await flushPromises();
    await goToStep(w, 4);

    expect(w.find('.ob__cta').text()).toContain('继续');
    expect(w.find('.ob__later').exists()).toBe(false);
    expect(w.findAll('.ob__goal, .ob__later').length).toBe(1);
    await w.find('.ob__cta').trigger('click');
    await flushPromises();
    expect(replaceMock).toHaveBeenCalledWith('/library?tab=all');
    w.unmount();
  });

  it('第 4 步「先看看学习台」仍会 markDone（与跳过引导同口径）', async () => {
    const w = mountOnboarding();
    await flushPromises();
    await goToStep(w, 4);

    await w.find('.ob__goal').trigger('click');
    await flushPromises();
    expect(userMock.markOnboardingCompleted).toHaveBeenCalledTimes(1);
    expect(postMock).toHaveBeenCalledWith('/users/me/onboarding');
    w.unmount();
  });

  it('主 CTA 收尾等待回写时立即导航，且收尾期间点「先看看学习台」不会重复提交', async () => {
    let release: (value: unknown) => void = () => undefined;
    postMock.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    const w = mountOnboarding();
    await flushPromises();
    await goToStep(w, 4);

    await w.find('.ob__cta').trigger('click');
    await flushPromises();
    expect(w.find('.ob__cta').text()).toContain('正在进入');
    // 2026-12-31 修复：回写接口不应阻塞导航（弱网最长 60s 卡在引导页）
    expect(replaceMock).toHaveBeenCalledTimes(1);
    expect(replaceMock).toHaveBeenCalledWith('/goal-conversation');
    await w.find('.ob__goal').trigger('click');
    await flushPromises();
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(userMock.markOnboardingCompleted).toHaveBeenCalledTimes(1);

    release({ success: true, data: {} });
    await flushPromises();
    expect(replaceMock).toHaveBeenCalledTimes(1);
    w.unmount();
  });
});
