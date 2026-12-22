/** R18 · 字段流转编排器概览：调用量口径/节点数对账/加载不闪 0（2026-12-22）。
 * 钉住：
 * 1. 加载中/失败时阶段脉搏用「读取中… / —」，绝不显示「近 7 天 0 次」；
 * 2. 加载完成才显示有效调用数；
 * 3. 编排节点 = 各阶段挂载 Skill 按 id 去重（不是 skills.length 直接相加），
 *    并与 Skill 目录逐 id 对账（共同 / 目录内未挂载 / 编排侧不在目录）。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import Orchestrator from '../Orchestrator.vue';
import { liveFailures, liveLoading, liveSkillCatalog, liveSkillProfiles, liveTopoNodes } from '../live';
import { dataSource, subPage } from '../store';

const m = vi.hoisted(() => ({
  getStagePulse: vi.fn(),
  getStages: vi.fn(),
  getDrift: vi.fn(),
  getGateTelemetry: vi.fn(),
  getLineage: vi.fn(),
  getStageDetail: vi.fn(),
  getOrchestratorDefinitions: vi.fn(),
  loadLiveData: vi.fn(),
}));
vi.mock('../live', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../live')>();
  return { ...actual, loadLiveData: m.loadLiveData };
});
vi.mock('@/api/adminApi', () => {
  const api = (overrides: Record<string, unknown> = {}) => new Proxy(overrides, {
    get: (target, prop) => {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      if (prop in target) return (target as Record<string, unknown>)[prop];
      return vi.fn(async () => ({ data: { data: {} } }));
    },
  });
  return {
    adminAuthApi: api(), adminUsersApi: api(), adminNotificationsApi: api(), adminLearnerModelsApi: api(),
    adminFieldRoutingsApi: api({
      getStagePulse: m.getStagePulse, getStages: m.getStages, getDrift: m.getDrift,
      getGateTelemetry: m.getGateTelemetry, getLineage: m.getLineage, getStageDetail: m.getStageDetail,
    }),
    adminRuntimeDefinitionsApi: api({ getOrchestratorDefinitions: m.getOrchestratorDefinitions }),
    adminSkillsApi: api({ getReconciliation: vi.fn(async () => ({ data: { data: { items: [] } } })) }),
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
    clearAdminSession: vi.fn(), markAdminSession: vi.fn(), hasAdminSession: vi.fn(() => true),
  };
});

function topoNodes() {
  return [
    { id: 'goal-agent', type: 'agent', label: '目标 Agent' },
    { id: 'teaching-agent', type: 'agent', label: '教学 Agent' },
    { id: 'skill:goal-conversation', type: 'skill', label: '目标对话 Skill', parentAgentId: 'goal-agent' },
    { id: 'skill:teaching-turn', type: 'skill', label: '教学回合 Skill', parentAgentId: 'teaching-agent' },
    // 同一 skill id 在两个阶段重复挂载：节点数应按 id 去重只算 1 个
    { id: 'skill:teaching-turn', type: 'skill', label: '教学回合 Skill', parentAgentId: 'goal-agent' },
    { id: 'skill:teaching-opening', type: 'skill', label: '课堂开场 Skill', parentAgentId: 'teaching-agent' },
    { id: 'skill:profile-learner-model', type: 'skill', label: '学习者模型 Skill', parentAgentId: 'teaching-agent' },
  ];
}
function reset() {
  localStorage.clear();
  dataSource.value = 'live'; subPage.value = null;
  liveFailures.value = {}; liveLoading.value = false;
  liveTopoNodes.value = topoNodes() as never;
  liveSkillCatalog.value = [];
  liveSkillProfiles.value = [
    { id: 'goal-conversation', name: '目标对话', category: 'goal', agentId: 'goal-agent' },
    { id: 'teaching-turn', name: '教学回合', category: 'teaching', agentId: 'teaching-agent' },
    { id: 'mcp-tool', name: 'MCP 工具调用', category: 'tool', agentId: '' },
    { id: 'decision-gate', name: '决策闸门', category: 'tool', agentId: '' },
  ];
  m.getStages.mockResolvedValue({ data: { data: { stages: [
    { id: 'goal', displayName: '澄清阶段' }, { id: 'teaching', displayName: '教学阶段' },
  ] } } });
  m.getDrift.mockResolvedValue({ data: { data: { items: [], totalDriftCount: 0 } } });
  m.getGateTelemetry.mockResolvedValue({ data: { data: { byStage: {}, gates: [] } } });
  m.getLineage.mockResolvedValue({ data: { data: { entries: [] } } });
  m.getStageDetail.mockResolvedValue({ data: { data: null } });
  m.getOrchestratorDefinitions.mockResolvedValue({ data: { data: [] } });
}
async function settle() { await flushPromises(); await nextTick(); await flushPromises(); }
async function mountAt() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/admin/:page?', component: { template: '<div />' } }] });
  await router.push('/admin/orchestrator'); await router.isReady();
  return mount(Orchestrator, { global: { plugins: [router] } });
}

describe('R18 字段流转编排器概览', () => {
  beforeEach(() => { vi.clearAllMocks(); reset(); });
  afterEach(() => { document.body.innerHTML = ''; });

  it('加载中不闪 0：阶段脉搏显示「读取中…」，不会出现「近 7 天 0 次」', async () => {
    m.getStagePulse.mockReturnValue(new Promise(() => {}));
    const w = await mountAt(); await settle();
    const pulses = w.findAll('[data-testid="stage-pulse"]').map((n) => n.text());
    expect(pulses.length).toBeGreaterThan(0);
    expect(pulses.every((t) => t.includes('读取中…'))).toBe(true);
    expect(w.text()).not.toContain('近 7 天 0 次');
    w.unmount();
  });

  it('加载失败不显示假 0：阶段脉搏显示「—」且 title 说明不是 0', async () => {
    m.getStagePulse.mockRejectedValue(new Error('boom'));
    const w = await mountAt(); await settle();
    const pulses = w.findAll('[data-testid="stage-pulse"]');
    expect(pulses.length).toBeGreaterThan(0);
    expect(pulses.every((n) => n.text().includes('—') && !n.text().includes('0 次'))).toBe(true);
    expect(pulses[0].attributes('title')).toContain('不是 0');
    expect(w.text()).not.toContain('近 7 天 0 次');
    w.unmount();
  });

  it('加载完成显示有效调用数；节点数按 id 去重并与 Skill 目录逐项对账', async () => {
    m.getStagePulse.mockResolvedValue({ data: { data: { days: 7, stages: {
      goal: { calls: 108, failed: 1, aborted: 12, upstreamFailed: 0, rawCalls: 120, lastAt: null },
      teaching: { calls: 366, failed: 2, aborted: 14, upstreamFailed: 0, rawCalls: 380, lastAt: null },
    } } } });
    const w = await mountAt(); await settle();
    const pulses = w.findAll('[data-testid="stage-pulse"]').map((n) => n.text());
    expect(pulses).toContain('近 7 天 108 次');
    expect(pulses).toContain('近 7 天 366 次');
    expect(w.find('[data-testid="orch-node-count"]').text()).toContain('2 阶段 · 4 个编排节点');
    const note = w.find('[data-testid="orch-node-recon"]').text();
    // 共同 2；目录多 mcp-tool/decision-gate；编排多 teaching-opening/profile-learner-model
    expect(note).toContain('Skill 目录 4 个 = 共同 2');
    expect(note).toContain('目录内未挂载 Skill 2');
    expect(note).toContain('mcp-tool');
    expect(note).toContain('decision-gate');
    expect(note).toContain('不在目录');
    expect(note).toContain('teaching-opening');
    expect(note).toContain('profile-learner-model');
    // 详细 title 给出同口径与原始/有效/中止/上游拆分
    expect(w.find('[data-testid="stage-pulse"]').attributes('title')).toContain('原始 120 = 有效 108 + 中止 12 + 上游失败 0');
    w.unmount();
  });

  it('同一 skill id 跨阶段重复挂载仍只计 1 个编排节点（totalSkills 去重）', async () => {
    m.getStagePulse.mockResolvedValue({ data: { data: { days: 7, stages: {} } } });
    const w = await mountAt(); await settle();
    // 5 个 skill 节点行但只有 4 个不同 id（teaching-turn 重复）
    expect(liveTopoNodes.value.filter((n) => n.type === 'skill').length).toBe(5);
    expect(w.find('[data-testid="orch-node-count"]').text()).toContain('4 个编排节点');
    w.unmount();
  });
});