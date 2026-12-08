/**
 * 总览成功率 KPI 的分母必须**长在卡面上**（2026-12-08 外部走查 P0-3）。
 *
 * 事故形态：同屏三个失败数分母各不相同却都没写在可见位——
 *   KPI「今日成功率 97.4%」、闭环阶段 4「最近 25 次课后总结，成功 18 · 失败 7」、
 *   待处理「今日失败 2 次」——并排读起来像在对不上账。
 * live.ts 早已把分母算进 `foot`，但 Overview 的 `<MkKpi>` 没有 `:foot` 绑定，
 * 而且 `kpiCards` 映射搬的是 `note`、模板读的是 `valueNote`，两边字段名对不上，
 * 于是分母只落进 tooltip，卡面永远只有「97.4%」。
 *
 * 本用例锁定：分母走 valueNote 进数值行（同一条读数的分解，不是解释文案，
 * 不违反 2026-11-01「KPI 面板下方不许有解释说明文字」的裁决）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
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

async function mountOverview(kpis?: Array<Record<string, unknown>>) {
  liveOverviewFull.value = null;
  const wrapper = mount(Overview);
  await flushPromises();
  await nextTick();
  await flushPromises();
  if (kpis) {
    // 直接注入快照：本用例只关心「卡面是否渲染分母」这条渲染契约，
    // 不依赖后端返回什么（buildLiveData 里 todayCalls=0 时分母本来为空）。
    liveOverviewFull.value = {
      ...((liveOverviewFull.value ?? {}) as Record<string, unknown>),
      kpis
    } as never;
    await nextTick();
    await flushPromises();
  }
  return wrapper;
}

function kpiCard(wrapper: ReturnType<typeof mount>, label: string) {
  const el = wrapper.findAll('.mk-kpi').find((x) => x.find('.mk-kpi__label').text() === label);
  if (!el) throw new Error(`kpi card not found: ${label}`);
  return el;
}

describe('总览 KPI · 分母可见（P0-3）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    intent.scene = '';
    intent.tab = '';
  });

  it('成功率卡的数值行带调用次数分母（不是只活在 tooltip 里）', async () => {
    const w = await mountOverview([
      { key: 'todayCalls', label: '今日调用', value: '77', foot: '', hint: '' },
      {
        key: 'todaySuccessRate',
        label: '今日成功率',
        value: '97.4%',
        valueNote: '/ 77 次',
        foot: '今日 77 次调用 · 失败 2',
        hint: ''
      },
      { key: 'activeUsers', label: '用户活跃', value: '3', foot: '', hint: '' },
      { key: 'goalConversations', label: '目标对话', value: '9', foot: '', hint: '' }
    ]);
    const card = kpiCard(w, '今日成功率');
    const note = card.find('.mk-kpi__num-note');
    // 卡面必须真的渲染出分母
    expect(note.exists()).toBe(true);
    expect(note.text()).toContain('77');
  });

  it('分母通过 valueNote 通道，而不是被 2026-11-01 裁决禁掉的卡下说明行', async () => {
    const w = await mountOverview([
      {
        key: 'todaySuccessRate',
        label: '今日成功率',
        value: '97.4%',
        valueNote: '/ 77 次',
        foot: '今日 77 次调用 · 失败 2',
        hint: ''
      }
    ]);
    const card = kpiCard(w, '今日成功率');
    // 数值行内注记存在，且卡内没有额外的说明段落
    expect(card.find('.mk-kpi__num-note').exists()).toBe(true);
    expect(card.find('.mk-kpi__hint').exists()).toBe(false);
  });
});
