/** 2026-12-19 state-matrix：四个依赖 boot 域的页面在全数据 503 时不再伪装成空数据。
 * 根因：boot 门闩在 spans 失败后提前返回，后台域未启动 → liveFailures.users/learners/skills/topology
 * 均无记录。页面现把 liveFailures.spans 视作本域失败，错误态可见且可重试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import Users from '../Users.vue';
import LearnerCenter from '../LearnerCenter.vue';
import Skills from '../Skills.vue';
import Orchestrator from '../Orchestrator.vue';
import {
  liveFailures, liveLearners, liveLearnersScope, liveLearnersTotal, liveLoading,
  liveSkillCatalog, liveSkillProfiles, liveSkillStatsRange, liveTopoNodes, liveUsers, liveUsersTotal
} from '../live';
import { dataSource, liveSkillStatsMap, subPage } from '../store';

const { loadLiveDataMock } = vi.hoisted(() => ({ loadLiveDataMock: vi.fn() }));

vi.mock('../live', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../live')>();
  return { ...actual, loadLiveData: loadLiveDataMock };
});

vi.mock('@/api/adminApi', () => {
  const api = (overrides: Record<string, unknown> = {}) =>
    new Proxy(overrides, {
      get: (target, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        if (prop in target) return (target as Record<string, unknown>)[prop];
        return vi.fn(async () => ({ data: { data: {} } }));
      }
    });
  return {
    adminAuthApi: api(), adminUsersApi: api(), adminNotificationsApi: api(), adminLearnerModelsApi: api(),
    adminFieldRoutingsApi: api({
      getDrift: vi.fn(async () => ({ data: { data: { items: [], totalDriftCount: 0 } } })),
      getStages: vi.fn(async () => ({ data: { data: { stages: [] } } })),
      getStageDetail: vi.fn(async () => ({ data: { data: null } })),
      getGateTelemetry: vi.fn(async () => ({ data: { data: { byStage: {} } } })),
      getStagePulse: vi.fn(async () => ({ data: { data: { days: 7, stages: {} } } })),
      getLineage: vi.fn(async () => ({ data: { data: { entries: [] } } })),
      getOrchestratorDefinitions: vi.fn(async () => ({ data: { data: { items: [] } } }))
    }),
    adminRuntimeDefinitionsApi: api({ getOrchestratorDefinitions: vi.fn(async () => ({ data: { data: { items: [] } } })) }),
    adminSkillsApi: api({
      getReconciliation: vi.fn(async () => ({ data: { data: { items: [] } } })),
      getSkills: vi.fn(async () => ({ data: { data: { skills: [] } } }))
    }),
    adminApiConfigApi: api(), adminAuditApi: api(), adminAgentsApi: api(), adminDashboardApi: api(),
    adminVirtualLearnersApi: api(), adminPromptOpsApi: api(), adminAgentTopologyApi: api(),
    adminPlatformSettingsApi: api(), adminAnnouncementsApi: api(), adminGoalConversationsApi: api(),
    adminMcpApi: api(), adminGlossaryApi: api(), adminPromptWorkbenchApi: api(), adminFeedbackApi: api(),
    adminHealthCenterApi: api(), adminSessionsApi: api(), adminSkillWorkbenchApi: api(),
    adminAgentPromptsApi: api(), adminTeachingSessionsApi: api(), adminMemoryReviewApi: api(),
    adminMemoryTracesApi: api(), adminApi: api(),
    getDeletedUsers: vi.fn(async () => ({ data: { data: { users: [] } } })),
    restoreUser: vi.fn(async () => ({ data: {} })),
    getUserIncludingDeleted: vi.fn(async () => ({ data: {} })),
    clearAdminSession: vi.fn(), markAdminSession: vi.fn(), hasAdminSession: vi.fn(() => true)
  };
});

async function settle() {
  await flushPromises(); await nextTick(); await flushPromises();
}
async function mountAt(component: object, path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/admin/:page?', component: { template: '<div />' } }] });
  await router.push(path); await router.isReady();
  return mount(component, { global: { plugins: [router] } });
}
function userFixture() {
  return { id: 'u-audit', name: '恢复账号', email: 'recover@example.com', isAdmin: false, isVirtualLearner: false, isTestAccount: false, lastLoginAt: '2026-12-19T10:00:00Z', createdAt: '2026-12-18T10:00:00Z', paths: 1, sessions: 2, xp: 100, currentLevel: 'L2' };
}
function learnerFixture() {
  return { userId: 'u-audit', name: '恢复学员', email: 'recover@example.com', pathTitle: null, currentTask: null, currentMilestone: null, trend: 'flat', fatigue: '低', confidence: 0.8, generatedAt: '2026-12-19T10:00:00Z', struggling: [], fragile: [] };
}
function resetState(failure: Record<string, string> = {}) {
  localStorage.clear();
  dataSource.value = 'live'; subPage.value = null;
  liveUsers.value = []; liveUsersTotal.value = 0; liveLearners.value = []; liveLearnersTotal.value = null;
  liveLearnersScope.value = 'real'; liveSkillProfiles.value = []; liveSkillStatsRange.value = '7d';
  liveSkillStatsMap.value = {}; liveTopoNodes.value = []; liveSkillCatalog.value = [];
  liveLoading.value = false; liveFailures.value = failure;
  loadLiveDataMock.mockReset();
}

describe('admin all-error → retry recovery（boot 门闩失败传播）', () => {
  beforeEach(() => resetState());
  afterEach(() => { document.body.innerHTML = ''; });

  it('Users：503 全失败显示错误态与 — 统计；重试后恢复账号表格', async () => {
    resetState({ spans: '服务暂时不可用' });
    const w = await mountAt(Users, '/admin/people'); await settle();
    expect(w.find('.mk-empty--error').exists()).toBe(true);
    expect(w.find('.mk-empty--error').attributes('role')).toBe('alert');
    expect(w.text()).toContain('数据加载失败');
    expect(w.findAll('.mk-kpi__num').map((n) => n.text())).toEqual(['—', '—', '—', '—']);
    loadLiveDataMock.mockImplementationOnce(async () => {
      liveFailures.value = {}; liveUsers.value = [userFixture() as never]; liveUsersTotal.value = 1;
    });
    await w.find('.mk-empty__action').trigger('click'); await settle();
    expect(loadLiveDataMock).toHaveBeenCalledTimes(1);
    expect(w.find('.mk-empty--error').exists()).toBe(false);
    expect(w.text()).toContain('恢复账号');
    expect(w.find('table').exists()).toBe(true);
    w.unmount();
  });

  it('LearnerCenter：503 全失败显示错误态与 — 统计；重试后恢复学习者表格', async () => {
    resetState({ spans: '服务暂时不可用' });
    const w = await mountAt(LearnerCenter, '/admin/learner-state'); await settle();
    expect(w.find('.mk-empty--error').exists()).toBe(true);
    expect(w.find('.mk-empty--error').attributes('role')).toBe('alert');
    expect(w.text()).toContain('学习者快照加载失败');
    expect(w.find('.lc-kpi').text()).toContain('—');
    expect(w.text()).not.toContain('暂无学习者快照');
    loadLiveDataMock.mockImplementationOnce(async () => {
      liveFailures.value = {}; liveLearners.value = [learnerFixture() as never]; liveLearnersTotal.value = 1;
    });
    await w.find('.mk-empty__action').trigger('click'); await settle();
    expect(loadLiveDataMock).toHaveBeenCalledTimes(1);
    expect(w.find('.mk-empty--error').exists()).toBe(false);
    expect(w.text()).toContain('恢复学员');
    expect(w.text()).not.toContain('暂无学习者快照');
    w.unmount();
  });

  it('Skills：503 全失败显示错误态与 — 统计；重试后恢复 Skill 目录', async () => {
    resetState({ spans: '服务暂时不可用' });
    const w = await mountAt(Skills, '/admin/skills'); await settle();
    expect(w.find('.mk-empty--error').exists()).toBe(true);
    expect(w.find('.mk-empty--error').attributes('role')).toBe('alert');
    expect(w.text()).toContain('Skill 数据加载失败');
    expect(w.text()).not.toContain('暂无 Skill');
    expect(w.findAll('.mk-kpi__num')[0].text()).toBe('—');
    loadLiveDataMock.mockImplementationOnce(async () => {
      liveFailures.value = {};
      liveSkillProfiles.value = [{ id: 'recovered-skill', name: '恢复技能', category: 'generation', agentId: 'path-agent', agentName: '路径 Agent' }];
      liveSkillStatsMap.value = { 'recovered-skill': { calls: 3, errors: 0, avgMs: 100, lastAt: '刚刚' } };
    });
    await w.find('.mk-empty__action').trigger('click'); await settle();
    expect(loadLiveDataMock).toHaveBeenCalledWith(true);
    expect(w.find('.mk-empty--error').exists()).toBe(false);
    expect(w.text()).toContain('恢复技能');
    expect(w.findAll('.mk-kpi__num')[0].text()).toBe('1');
    w.unmount();
  });

  it('Orchestrator：503 全失败显示错误态；重试后恢复阶段图', async () => {
    resetState({ spans: '服务暂时不可用' });
    const w = await mountAt(Orchestrator, '/admin/orchestrator'); await settle();
    expect(w.find('.mk-empty--error').exists()).toBe(true);
    expect(w.find('.mk-empty--error').attributes('role')).toBe('alert');
    expect(w.text()).toContain('编排阶段数据加载失败');
    expect(w.text()).not.toContain('暂无编排阶段数据');
    loadLiveDataMock.mockImplementationOnce(async () => {
      liveFailures.value = {};
      liveTopoNodes.value = [{ id: 'goal-agent', type: 'agent', label: '目标 Agent' }];
    });
    await w.find('.mk-empty__action').trigger('click'); await settle();
    expect(loadLiveDataMock).toHaveBeenCalledTimes(1);
    expect(w.find('.mk-empty--error').exists()).toBe(false);
    expect(w.text()).not.toContain('暂无编排阶段数据');
    w.unmount();
  });
});
