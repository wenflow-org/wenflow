/**
 * R12 · 总览「今日成功率」数值行空格（57.1% / 14 次）。
 *
 * 根因：live/overview.ts 的 valueNote 以「/」开头（`/ 14 次`），MkKpi 只在注记 span 上
 * 加 margin-left:8px 做视觉留白；DOM / 复制文本仍是「57.1%/ 14 次」。
 * 本用例用真实 stats 夹具（todayCalls=14 / todaySuccessRate=57.1）走完整
 * fetchLiveOverview → Overview → MkKpi 渲染链，锁定卡面 text 为「57.1% / 14 次」，
 * 且其它卡（如「今日课堂活跃」的「 人」）不被共享样式改动影响。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import Overview from '../Overview.vue';
import { liveOverviewFull } from '../live';
import { intent } from '../store';

const { apiObject, stats } = vi.hoisted(() => {
  const stats = {
    agents: { todayCalls: 14, todaySuccessRate: 57.1, todayCallsAll: 14, last24h: [] },
    users: { activeToday: 0 },
    learning: {},
    conversations: {},
    usage: {}
  };
  const apiObject = (overrides: Record<string, unknown> = {}) =>
    new Proxy(overrides, {
      get: (target, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop];
        return vi.fn(async () => ({ data: {} }));
      }
    });
  return { apiObject, stats };
});

vi.mock('@/api/adminApi', () => ({
  adminDashboardApi: apiObject({
    getStats: vi.fn(async () => ({ data: { data: stats } }))
  }),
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

function kpiCard(wrapper: ReturnType<typeof mount>, label: string) {
  const el = wrapper.findAll('.mk-kpi').find((x) => x.find('.mk-kpi__label').text() === label);
  if (!el) throw new Error(`kpi card not found: ${label}`);
  return el;
}

describe('R12 总览 KPI · 今日成功率分母空格', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    liveOverviewFull.value = null;
    intent.scene = '';
    intent.tab = '';
  });

  it('真实 stats 57.1% / 14 次 → 卡面 text 为「57.1% / 14 次」（DOM 也有空格）', async () => {
    const w = mount(Overview);
    await flushPromises();
    await nextTick();
    await flushPromises();
    await nextTick();

    const card = kpiCard(w, '今日成功率');
    const note = card.find('.mk-kpi__num-note');
    expect(note.exists()).toBe(true);
    // 注记自身以前导空格开头（与「 人」同律），完整数值行可复制为「57.1% / 14 次」
    // 注意：Wrapper.text() 会 trim，前导空格要读 DOM 的 textContent
    expect(note.element.textContent).toBe(' / 14 次');
    expect(card.find('.mk-kpi__num').text()).toBe('57.1% / 14 次');
    expect(card.find('.mk-kpi__num').text()).not.toContain('%/');
    w.unmount();
  });

  it('只给成功率卡补空格；其它卡注记保持原样（今日课堂活跃仍为「0 人」）', async () => {
    const w = mount(Overview);
    await flushPromises();
    await nextTick();
    await flushPromises();
    await nextTick();

    expect(kpiCard(w, '今日课堂活跃').find('.mk-kpi__num').text()).toBe('0 人');
    expect(kpiCard(w, '今日调用').find('.mk-kpi__num').text()).toBe('14');
    w.unmount();
  });
});
