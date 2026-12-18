/**
 * Skills.vue P1 修复批冒烟：
 * 1. 对账 completion 只喂「已上线」KPI（列表的完成度列 2026-10-24 已撤：实测全 live，零区分度）
 * 2. 健康中心技能核查页签下线后：老 ?tab=recon|completion 留在本目录，health|drift 仍改投健康中心
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import { nextTick } from 'vue';
import Skills from '../Skills.vue';
import { dataSource, liveSkillStatsMap } from '../store';
import { liveSkillProfiles } from '../live';
import type { SkillCompletion, SkillReconciliationReport } from '@/api/adminApi';

const { getReconciliationMock } = vi.hoisted(() => ({
  getReconciliationMock: vi.fn(),
}));

function apiObject(custom?: Record<string, unknown>): Record<string, unknown> {
  return new Proxy(custom || ({} as Record<string, unknown>), {
    get: (_t, prop) => {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      if (custom && prop in custom) return (custom as Record<string, unknown>)[prop];
      return vi.fn(async () => ({ data: {} }));
    }
  });
}

vi.mock('@/api/adminApi', () => ({
  adminAuthApi: apiObject(),
  adminSkillsApi: apiObject({
    getReconciliation: getReconciliationMock,
    getSkills: vi.fn(async () => ({ data: { data: { skills: [] } } }))
  }),
  adminMcpApi: apiObject(),
  adminGlossaryApi: apiObject(),
  adminAnnouncementsApi: apiObject(),
  adminPlatformSettingsApi: apiObject(),
  adminAuditApi: apiObject(),
  adminFieldRoutingsApi: apiObject(),
  adminPromptWorkbenchApi: apiObject(),
  adminFeedbackApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminRuntimeDefinitionsApi: apiObject(),
  adminPromptOpsApi: apiObject(),
  adminHealthCenterApi: apiObject(),
  adminVirtualLearnersApi: apiObject(),
  adminSessionsApi: apiObject(),
  adminSkillWorkbenchApi: apiObject(),
  adminAgentPromptsApi: apiObject(),
  adminTeachingSessionsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminDashboardApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminApiConfigApi: apiObject(),
  adminAgentsApi: apiObject(),
  adminAgentTopologyApi: apiObject(),
  adminApi: apiObject(),
  clearAdminSession: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => true),
  getUserIncludingDeleted: vi.fn(async () => ({ data: {} })),
  getDeletedUsers: vi.fn(async () => ({ data: {} })),
  restoreUser: vi.fn(async () => ({ data: {} }))
}));

function makeCompletion(status: SkillCompletion['status']): SkillCompletion {
  return {
    status,
    gates: {
      draft: { ok: true, detail: '户口簿已登记' },
      handlerReady: { ok: true, detail: 'handler 已注册' },
      coreReady: { ok: true, detail: 'core 文件就绪' },
      fieldsSynced: { ok: true, detail: '字段路由已同步' },
      live: { ok: status === 'live', detail: status === 'live' ? 'ACTIVE prompt 生效' : '缺 ACTIVE prompt' }
    },
    items: [],
    warnings: []
  };
}

function makeRow(skillId: string, overrides: Partial<SkillReconciliationReport['items'][number]> = {}): SkillReconciliationReport['items'][number] {
  return {
    skillId,
    kind: 'mainline',
    displayName: `名称 ${skillId}`,
    stage: 'goal',
    parentAgent: 'goal-agent',
    book: true,
    manifest: true,
    registered: true,
    active: true,
    noPromptFile: false,
    registrationExempt: false,
    diff: null,
    completion: makeCompletion('live'),
    ...overrides
  };
}

function makeReport(): SkillReconciliationReport {
  return {
    generatedAt: new Date().toISOString(),
    summary: {
      total: 4,
      registered: 3,
      active: 2,
      byStatus: { live: 2, draft: 1, 'fields-synced': 1 },
      unregistered: 1,
      activeMissing: 0,
      orphanRegistrations: 0
    },
    items: [
      makeRow('live-a'),
      makeRow('live-b'),
      makeRow('draft-c', { completion: makeCompletion('draft') }),
      makeRow('orphan-d', { registered: false, diff: 'unregistered', completion: makeCompletion('fields-synced') })
    ],
    orphanRegistrations: []
  };
}

async function mountSkills() {
  dataSource.value = 'live';
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
  });
  await router.push('/admin/skills');
  await router.isReady();
  const wrapper = mount(Skills, { global: { plugins: [router] } });
  await flushPromises();
  await nextTick();
  await flushPromises();
  return wrapper;
}

describe('Skill 目录 P1 修复批', () => {
  beforeEach(() => {
    getReconciliationMock.mockReset();
    dataSource.value = 'live';
    liveSkillProfiles.value = [];
    liveSkillStatsMap.value = null;
  });

  it('live 模式：对账数据只喂「已上线」KPI，目录表不再出完成度列', async () => {
    getReconciliationMock.mockResolvedValue({ data: { success: true, data: makeReport() } });
    liveSkillProfiles.value = [
      { id: 'live-a', name: 'Live A', category: 'analysis', agentId: 'goal-agent', agentName: '目标 Agent' },
      { id: 'draft-c', name: 'Draft C', category: 'analysis', agentId: 'goal-agent', agentName: '目标 Agent' },
      { id: 'not-in-rec', name: 'No Rec', category: 'tool', agentId: '', agentName: '' }
    ];
    liveSkillStatsMap.value = {
      'live-a': { calls: 5, errors: 0, avgMs: 100, lastAt: '刚刚' },
      'draft-c': { calls: 0, errors: 0, avgMs: 0, lastAt: '从未' },
      'not-in-rec': { calls: 0, errors: 0, avgMs: 0, lastAt: '从未' }
    };
    const wrapper = await mountSkills();
    expect(getReconciliationMock).toHaveBeenCalled();
    // 2026-10-24「完成度有什么实际意义吗」：完成度列已撤。2026-11-09 目录恢复为固定列宽表，
    // 但列集里没有完成度——它只喂「已上线」KPI
    expect(wrapper.find('.sk-catalog .mk-badge--rec-live').exists()).toBe(false);
    expect(wrapper.find('.sk-catalog').exists()).toBe(true);
    expect(wrapper.findAll('th').map((t) => t.text())).not.toContain('完成度');
    // 数据没白拉：仍按对账 status=live 计「已上线」KPI（3 行档案里 1 行 live）
    const live = wrapper.findAll('.mk-kpi').find((k) => k.text().includes('已上线'))!;
    expect(live.find('.mk-kpi__num').text()).toBe('1');
    wrapper.unmount();
  });

});

/* 2026-09-29 用户拍板：健康检查/漂移/对账三 tab 退役——三者本是同一份报表的三刀，
   合一后独立成 /admin/health-center（系统组）。2026-10-24「模型路由」页签退役
   （与 Skill 详情「运行时」重复），改为页头弹窗：Skills 现为单一目录视图，无视图切换。
   Prompt 评估 2026-10-25 拆出、2026-11-01 下线，本页从此与评估无涉——
   老深链 ?tab=prompt-eval 与 /admin/prompt-eval 都在路由层改投回本页，
   断言见 router/__tests__/admin-routes.test.ts（那里用的是真路由，含全局改投）。 */
async function mountHost(path: string) {
  dataSource.value = 'live';
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/:page?', component: { template: '<div />' } },
      { path: '/admin/health-center', component: { template: '<div />' } },
    ],
  });
  await router.push(path);
  await router.isReady();
  const wrapper = mount(Skills, { global: { plugins: [router], stubs: { teleport: true } } });
  await flushPromises();
  await nextTick();
  await flushPromises();
  return { wrapper, router };
}

describe('Skills 页 tab 收敛（健康中心独立成页）', () => {
  beforeEach(() => {
    getReconciliationMock.mockReset();
    dataSource.value = 'live';
    liveSkillProfiles.value = [];
    liveSkillStatsMap.value = null;
  });

  it('单一目录视图：不再有视图切换页签，也不渲染健康中心', async () => {
    const { wrapper } = await mountHost('/admin/skills');
    expect(wrapper.findAll('.skills-tabs .tab')).toHaveLength(0);
    expect(wrapper.find('.hc-embedded').exists()).toBe(false);
    // 目录在位：KPI 卡带（无档案时 Skill 卡显 0；2026-10-04 状态条已退役）
    expect(wrapper.find('.mk-kpi-grid').exists()).toBe(true);
    // 页头动作区 = 统计窗口 + 「批量模型配置」（「批量跑评估」原属评估页，随该页一并下线）。
    // 2026-12-05：窗口从表格卡头上行到这里——它驱动上方三张 KPI，是页面级口径。
    const actions = wrapper.findAll('.mk-pagehead__actions button').map((b) => b.text());
    expect(actions).toEqual(['近 7 天', '批量模型配置']);
    wrapper.unmount();
  });

  it('老深链 ?tab=health|drift 改投健康中心；?tab=recon 留在技能目录（query 清理由路由守卫负责）', async () => {
    for (const retired of ['health', 'drift']) {
      const { wrapper, router } = await mountHost(`/admin/skills?tab=${retired}&refresh=1`);
      expect(router.currentRoute.value.path, `tab=${retired} 应改投健康中心`).toBe('/admin/health-center');
      expect(router.currentRoute.value.query.tab).toBeUndefined();
      expect(router.currentRoute.value.query.refresh).toBe('1');
      wrapper.unmount();
    }
    // 真实路由层 beforeEach 会把 /admin/skills?tab=recon 的 tab/diff/recon 清掉、留在本页（见 admin-routes.test）
    const { wrapper, router } = await mountHost('/admin/skills?tab=recon&refresh=1');
    expect(router.currentRoute.value.path).toBe('/admin/skills');
    wrapper.unmount();
  });

  it('页头「批量模型配置」打开覆盖矩阵弹窗（原「模型路由」页签的替代落点）', async () => {
    const { wrapper } = await mountHost('/admin/skills');
    const btn = wrapper.findAll('.mk-pagehead__actions button').find((b) => b.text() === '批量模型配置');
    expect(btn, '目录页页头应有「批量模型配置」').toBeTruthy();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    await btn!.trigger('click');
    await flushPromises();
    const dialog = wrapper.find('[role="dialog"]');
    expect(dialog.exists()).toBe(true);
    expect(dialog.text()).toContain('批量模型配置');
    // 弹窗内是同一份覆盖矩阵（嵌入形态：不再套第二层 mk-card 卡壳）
    expect(dialog.find('.skc').exists()).toBe(true);
    expect(dialog.find('.mk-card.skc').exists()).toBe(false);
    wrapper.unmount();
  });

  it('老深链 ?tab=model-routing 打开弹窗并把地址收敛为 ?tab=run', async () => {
    const { wrapper, router } = await mountHost('/admin/skills?tab=model-routing');
    expect(router.currentRoute.value.query.tab).toBe('run');
    const dialog = wrapper.find('[role="dialog"]');
    expect(dialog.exists()).toBe(true);
    expect(dialog.text()).toContain('批量模型配置');
    wrapper.unmount();
  });
});
