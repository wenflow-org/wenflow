/**
 * 总览 KPI 跳转（2026-10-24 层级审计）：目标按稳定 key 匹配，不按数组下标/可变展示名。
 * - 今日成功率 → 执行日志「失败 + 今天」（卡面读今日失败，落地页同口径）
 * - 今日调用 → 执行日志「今天」
 * - 用户活跃 → 用户与学习者；目标对话 → 目标对话
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createRouter, createMemoryHistory } from 'vue-router';
import Overview from '../Overview.vue';
import { liveOverviewFull } from '../live';
import { intent } from '../store';

const { apiObject } = vi.hoisted(() => ({
  apiObject: () =>
    new Proxy({} as Record<string, unknown>, {
      get: (target, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop];
        return vi.fn(async () => ({ data: {} }));
      }
    })
}));

vi.mock('@/api/adminApi', () => ({
  adminDashboardApi: apiObject(),
  adminHealthCenterApi: apiObject(),
  adminMemoryReviewApi: apiObject(),
  adminTeachingSessionsApi: apiObject(),
  adminSkillsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminMemoryTracesApi: apiObject(),
  adminVirtualLearnersApi: apiObject(),
  adminApiConfigApi: apiObject(),
  adminAgentsApi: apiObject(),
  adminPromptOpsApi: apiObject(),
  adminAgentTopologyApi: apiObject(),
  adminPlatformSettingsApi: apiObject(),
  adminAnnouncementsApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminRuntimeDefinitionsApi: apiObject()
}));

async function mountOverview() {
  liveOverviewFull.value = null;
  const wrapper = mount(Overview);
  await flushPromises();
  await nextTick();
  await flushPromises();
  return wrapper;
}

function kpiCard(wrapper: ReturnType<typeof mount>, label: string) {
  const el = wrapper.findAll('button.mk-kpi').find((x) => x.find('.mk-kpi__label').text() === label);
  if (!el) throw new Error(`kpi card not found: ${label}`);
  return el;
}

describe('总览 KPI 跳转目标', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    intent.scene = '';
    intent.tab = '';
    intent.statusFilter = '';
    intent.timeRange = '';
    intent.agentFilter = '';
    intent.errorCategory = '';
    intent.sessionId = '';
    intent.traceId = '';
    intent.traceFocus = false;
  });

  it('四张真实口径 KPI 带稳定 key（跳转不依赖顺序/展示名）', async () => {
    await mountOverview();
    expect(liveOverviewFull.value?.kpis.map((k) => k.key)).toEqual([
      'todayCalls',
      'todaySuccessRate',
      'activeUsers',
      'goalConversations'
    ]);
  });

  it('今日成功率 → 执行日志，预筛失败 + 今天', async () => {
    const w = await mountOverview();
    await kpiCard(w, '今日成功率').trigger('click');
    expect(intent.scene).toBe('execution-logs');
    expect(intent.statusFilter).toBe('err');
    expect(intent.timeRange).toBe('today');
  });

  it('今日调用 → 执行日志，时间窗今天', async () => {
    const w = await mountOverview();
    await kpiCard(w, '今日调用').trigger('click');
    expect(intent.scene).toBe('execution-logs');
    expect(intent.statusFilter).toBe('');
    expect(intent.timeRange).toBe('today');
  });

  it('用户活跃 → 用户账号；今日预估成本 → 成本分析（替代低巡检价值的累计目标对话）', async () => {
    const w = await mountOverview();
    await kpiCard(w, '今日课堂活跃').trigger('click');
    expect(intent.scene).toBe('people');
    await kpiCard(w, '今日预估成本').trigger('click');
    expect(intent.scene).toBe('token-cost');
    // 累计目标对话已撤（闭环首环已有同量），不再占顶栏一张卡
    expect(w.findAll('button.mk-kpi').some((x) => x.find('.mk-kpi__label').text() === '累计目标对话')).toBe(false);
  });
});

describe('状态条结论取最差子项（今日 0 调用不得输出「系统空闲」）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function seedTodayIdleWithTodos() {
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      headline: '系统空闲',
      kpis: base.kpis.map((k) =>
        k.key === 'todayCalls' ? { ...k, value: '0' } : k.key === 'todaySuccessRate' ? { ...k, value: '—', foot: '无失败' } : k
      ),
      usage: { ...base.usage, failed7d: 8 },
      actions: [{ text: 'goal-conversation 近 7 天失败 6 次（按最近 200 条调用统计）', link: '', tone: 'bad', agentId: 'goal-conversation' }],
    };
  }

  it('今日无调用但有待办 → 顶部状态条退役，近 7 天失败数与待办条目都进「待处理事项」卡', async () => {
    const w = await mountOverview();
    seedTodayIdleWithTodos();
    await nextTick();

    // 2026-11-11 用户「功能重叠了，上方的就不要了，放到下面的待处理卡片里面吧」
    expect(w.find('.mk-status').exists()).toBe(false);
    const todo = w.find('.ov-card--todo');
    /* 2026-12-02：失败行不再逐 Skill 展开（同一件事会变成五行），合并成一条 7 天失败汇总 */
    expect(todo.text()).toContain('近 7 天失败 8 次');
    expect(todo.text()).toContain('去排查');
    expect(todo.text()).not.toContain('goal-conversation');
  });

  it('今日无调用且无待办 → 不伪造任何告警面（状态条与待办行都不出现）', async () => {
    const w = await mountOverview();
    await nextTick();
    expect(w.find('.mk-status').exists()).toBe(false);
    expect(w.find('.ov-card--todo').text()).toContain('没有待处理的事项');
  });
});

describe('总览：7 天只有 1 天有值时改一行读数（2026-10-26）', () => {
  function seedSparseGrowth() {
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      growth7d: [
        { date: '2026-10-20', newUsers: 0, activeUsers: 0 },
        { date: '2026-10-21', newUsers: 0, activeUsers: 0 },
        { date: '2026-10-22', newUsers: 0, activeUsers: 0 },
        { date: '2026-10-23', newUsers: 0, activeUsers: 0 },
        { date: '2026-10-24', newUsers: 0, activeUsers: 0 },
        { date: '2026-10-25', newUsers: 0, activeUsers: 3 },
        { date: '2026-10-26', newUsers: 0, activeUsers: 0 },
      ],
    };
  }

  it('只有 1 天有值 → 渲染一行读数，不画柱图', async () => {
    const w = await mountOverview();
    seedSparseGrowth();
    await nextTick();

    expect(w.find('.ov-active-line').text()).toContain('3');
    expect(w.find('.ov-active-line').text()).toContain('2026-10-25');
    expect(w.find('.ovbars').exists()).toBe(false);
    // 上方周活结论仍在：后端未下发去重人数时退回「累计人次」，不冒充去重
    const summary = w.find('.ov-active-summary');
    expect(summary.exists()).toBe(true);
    expect(summary.text()).toContain('7 日累计');
    expect(summary.text()).toContain('日均');
  });

  it('后端下发 7 日去重人数 → 汇总行读「7 日去重 N 人」', async () => {
    const w = await mountOverview();
    seedSparseGrowth();
    liveOverviewFull.value = { ...liveOverviewFull.value!, activeUsers7d: 2 };
    await nextTick();
    expect(w.find('.ov-active-summary').text()).toContain('7 日课堂活跃（去重）');
    expect(w.find('.ov-active-summary').text()).toContain('2');
  });

  it('≥2 天有值 → 仍画柱图', async () => {
    const w = await mountOverview();
    seedSparseGrowth();
    liveOverviewFull.value = {
      ...liveOverviewFull.value!,
      growth7d: liveOverviewFull.value!.growth7d.map((g) => (g.date === '2026-10-24' ? { ...g, activeUsers: 2 } : g)),
    };
    await nextTick();

    expect(w.find('.ov-active-line').exists()).toBe(false);
    expect(w.find('.ovbars').exists()).toBe(true);
  });
});

describe('总览：待办与闭环失败带目标页预筛（2026-10-26）', () => {
  async function mountWithRouter() {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
    });
    await router.push('/admin/overview');
    await router.isReady();
    liveOverviewFull.value = null;
    const w = mount(Overview, { global: { plugins: [router] } });
    await flushPromises();
    await nextTick();
    await flushPromises();
    return { w, router };
  }

  it('课后评估阶段卡有失败 → 带 ?wrap=eval-failed 落到教学会话', async () => {
    const { w, router } = await mountWithRouter();
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      wrapup: { ...base.wrapup, sampleSize: 1, evaluationFailed: 1 },
    };
    await nextTick();

    const evalStage = w.findAll('.loop__step').find((s) => s.text().includes('课后评估'))!;
    /* 2026-12-05 口径走查：读数改成点名「评估」维度——原「N 失败」挂在「课后总结」后面，
       会被读成总结失败，而它其实是评估未生成（总结可能完整）。 */
    expect(evalStage.text()).toContain('失败 1');
    expect(evalStage.text()).toContain('评估成功 0');
    await evalStage.trigger('click');
    await flushPromises();

    expect(router.currentRoute.value.path).toBe('/admin/teaching-sessions');
    expect(router.currentRoute.value.query.wrap).toBe('eval-failed');
  });

  it('待处理事项的「教学会话 →」带 ?wrap=degraded（降级总结可落地）', async () => {
    const { w, router } = await mountWithRouter();
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      wrapup: { ...base.wrapup, sampleSize: 5, summaryFallback: 2 },
    };
    await nextTick();

    const act = w.findAll('.todo-act').find((b) => b.text().includes('教学会话'))!;
    expect(act).toBeTruthy();
    await act.trigger('click');
    await flushPromises();

    expect(router.currentRoute.value.path).toBe('/admin/teaching-sessions');
    expect(router.currentRoute.value.query.wrap).toBe('degraded');
  });

  /* 2026-12-05 口径走查：总结「走备用生成」与「评估未生成」是两件独立的事，
     同一节课可能同时命中。原读数渲染成「31 次降级总结 · 31 次失败」，两个数并列
     在「课后总结」后面，读者只能理解成总结失败。 */
  it('待处理事项的课后总结行：总结问题与评估问题各自点名维度，不混成一句话', async () => {
    const { w } = await mountWithRouter();
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      wrapup: { ...base.wrapup, sampleSize: 50, summaryFallback: 31, evaluationFailed: 31 },
    };
    await nextTick();

    const txt = w.text();
    expect(txt).toContain('31 次总结为备用生成');
    expect(txt).toContain('31 次评估未生成');
    // 不能再出现「N 次降级总结」这种把维度说成总结的写法
    expect(txt).not.toContain('次降级总结');
  });

  /* 2026-12-18 B-01：同一统计窗口名「最近 N 次课后总结」原先在闭环阶段 4 与待办行
     各写一遍。待办行只留问题读数，窗口与口径放回悬停 title；阶段 4 卡面保留完整口径。 */
  it('B-01：待办行不再复读「最近 N 次课后总结」，同一窗口名在正文只出现一次', async () => {
    const { w } = await mountWithRouter();
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      wrapup: { ...base.wrapup, sampleSize: 50, summaryFallback: 31, evaluationFailed: 31 },
    };
    await nextTick();

    const row = w.findAll('.rankrow--todo').find((t) => t.text().includes('总结为备用生成'))!;
    expect(row, '课后总结质量待办行存在').toBeTruthy();
    const textEl = row.find('.todo-text');
    expect(textEl.text()).toBe('31 次总结为备用生成 · 31 次评估未生成');
    expect(textEl.text()).not.toContain('最近 50 次课后总结');
    // 窗口与口径仍可悬停/读屏取到，不是把信息删掉
    expect(textEl.attributes('title')).toContain('最近 50 次课后总结');
    // 全页可见正文里窗口名只剩闭环阶段 4「课后评估」卡这一处
    const evalStage = w.findAll('.loop__step').find((s) => s.text().includes('课后评估'))!;
    expect(evalStage.text()).toContain('最近 50 次课后总结');
    expect((w.text().match(/最近 50 次课后总结/g) || []).length).toBe(1);
  });
});
