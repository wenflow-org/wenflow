/**
 * 总览 · 面向决策者的信息设计（2026-12-02）
 *
 * 锁三件容易被改回去的事：
 *  1) Top 5 的失败率必须显性（41/48 = 85% 与 0 失败行扫读可区分）；
 *  2) 待处理事项最多 3 条（失败 / 运行健康 / 总结质量），不再逐 Skill 展开成五行；
 *  3) 告警档位用整行左侧红/琥珀边框表达。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import Overview from '../Overview.vue';
import { liveOverviewFull, liveSkillProfiles } from '../live';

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

describe('总览 · 决策信息设计（2026-12-02）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Top 5 失败率显性：41/48 显示 85.4% 并进入高危档；0 失败显示 —（三列单行）', async () => {
    const w = await mountOverview();
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      topSkills: [
        { agentId: 'skill:profile-learning-predict', calls: 48, failed: 41 },
        { agentId: 'skill:teaching-turn', calls: 100, failed: 0 },
      ],
    };
    await nextTick();

    const rows = w.findAll('.rankrow--link');
    expect(rows[0].find('.rankrow__failed').text()).toBe('41');
    expect(rows[0].find('.rankrow__rate').text()).toBe('85.4%');
    expect(rows[0].find('.rankrow__rate').classes()).toContain('rankrow__rate--severe');
    expect(rows[0].find('.rankrow__failed').classes()).toContain('rankrow__failed--hot');
    expect(rows[0].find('.rankrow__failed-cell').exists()).toBe(false);
    expect(rows[1].find('.rankrow__failed').text()).toBe('0');
    expect(rows[1].find('.rankrow__rate').text()).toBe('—');
    expect(rows[1].find('.rankrow__rate').classes()).toContain('rankrow__rate--zero');
    w.unmount();
  });

  it('非 Skill 调用方不再伪装成可点行：path-agent 无独立详情，只有 skill: 行可点', async () => {
    const w = await mountOverview();
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      topSkills: [
        { agentId: 'path-agent', calls: 62, failed: 12 },
        { agentId: 'skill:teaching-turn', calls: 100, failed: 0 },
      ],
    };
    await nextTick();

    const rows = w.findAll('.rankrow').filter((row) => !row.classes().includes('rankrow--head'));
    expect(rows[0].classes()).not.toContain('rankrow--link');
    expect(rows[0].attributes('role')).toBeUndefined();
    expect(rows[0].attributes('tabindex')).toBeUndefined();
    expect(rows[0].attributes('title')).toContain('没有独立 Skill 详情');
    expect(rows[1].classes()).toContain('rankrow--link');
    expect(rows[1].attributes('role')).toBe('button');
    w.unmount();
  });

  /* 2026-12-12 走查：teaching-turn 在 agent_call_logs 里是裸 id，但它确实在 Skill 目录、
     详情页可达；按前缀判可点会让榜单第 1 名（674 次调用）独独点不动。 */
  it('目录里登记过的裸 id 也按 Skill 处理：teaching-turn 可点，path-agent 仍不可点', async () => {
    liveSkillProfiles.value = [
      { id: 'teaching-turn', name: '教学回合', category: 'generation', agentId: 'teaching-turn' },
    ];
    const w = await mountOverview();
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      topSkills: [
        { agentId: 'teaching-turn', calls: 674, failed: 12 },
        { agentId: 'path-agent', calls: 62, failed: 12 },
      ],
    };
    await nextTick();

    const rows = w.findAll('.rankrow').filter((row) => !row.classes().includes('rankrow--head'));
    expect(rows[0].classes()).toContain('rankrow--link');
    expect(rows[0].attributes('role')).toBe('button');
    expect(rows[0].attributes('tabindex')).toBe('0');
    expect(rows[1].classes()).not.toContain('rankrow--link');
    expect(rows[1].attributes('title')).toContain('没有独立 Skill 详情');
    liveSkillProfiles.value = [];
    w.unmount();
  });

  /* 2026-12-12 走查：最近事件里只有失败行可点，此前靠 cursor 区分。可点行行尾给出口。 */
  it('最近事件：可点行行尾给「日志 →」，纯信息行没有', async () => {
    const w = await mountOverview();
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      feed: [
        { text: '执行失败：goal-conversation（上游超时）', time: '1 分钟前', tone: 'bad', errorCategory: 'provider_timeout' },
        { text: '教学会话：Excel 多表合并', time: '2 分钟前', tone: 'ok' },
      ],
    };
    await nextTick();

    const rows = w.findAll('.feedrow');
    expect(rows).toHaveLength(2);
    expect(rows[0].find('.feedrow__act').text()).toBe('日志 →');
    expect(rows[0].attributes('role')).toBe('button');
    expect(rows[1].find('.feedrow__act').exists()).toBe(false);
    expect(rows[1].attributes('role')).toBeUndefined();
    w.unmount();
  });

  it('待处理事项最多 3 条，失败/总结合并，且按档位挂整行左边框', async () => {
    const w = await mountOverview();
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      usage: { ...base.usage, failed7d: 8 },
      actions: [
        { text: 'goal-conversation 近 7 天失败 6 次', link: '', tone: 'bad', agentId: 'goal-conversation' },
        { text: 'path-planning 近 7 天失败 2 次', link: '', tone: 'bad', agentId: 'path-planning' },
      ],
      wrapup: { ...base.wrapup, sampleSize: 5, summaryFallback: 2 },
    };
    await nextTick();

    const todos = w.findAll('.rankrow--todo');
    expect(todos.length).toBeLessThanOrEqual(3);
    // 两个 Skill 失败 + 7 天失败汇成「失败排查」一条（不再一个 Skill 一行）
    expect(todos[0].text()).toContain('近 7 天失败 8 次');
    expect(todos[0].classes().some((c) => c === 'rankrow--todo--bad' || c === 'rankrow--todo--warn')).toBe(true);
    // 总结质量仍是独立一条，动作落到教学会话
    // B-01：待办行不再复读「最近 N 次课后总结」，按内容里的维度词定位（不再是窗口名）
    const wrap = todos.find((t) => t.text().includes('总结为备用生成'));
    expect(wrap).toBeTruthy();
    expect(wrap!.text()).toContain('教学会话');
    expect(wrap!.text()).toContain('2 次总结为备用生成');
    expect(wrap!.text()).not.toContain('最近 5 次课后总结');
    expect(wrap!.find('.todo-text').attributes('title')).toContain('最近 5 次课后总结');
    w.unmount();
  });

  /* 2026-12-06 数据复查：待办的「近 7 天 8 次」（非虚拟、不含网关）与侧栏角标「93」
     （全部账号、含网关）同屏看像打架。说明里直接写出执行日志同窗失败数，读者不必换算；
     旧快照没有这个字段时退回原措辞，不把缺字段渲染成 0。 */
  it('失败待办说明给出执行日志同窗失败数；缺字段时退回原措辞', async () => {
    const w = await mountOverview();
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = { ...base, usage: { ...base.usage, failed7d: 8, logFailed7d: 93 } };
    await nextTick();
    const title = w.find('.todo-text').attributes('title');
    expect(title).toContain('同窗日志的失败共 93 次');
    expect(title).toContain('另含虚拟学习者与网关层记录');

    liveOverviewFull.value = { ...base, usage: { ...base.usage, failed7d: 8, logFailed7d: undefined } };
    await nextTick();
    expect(w.find('.todo-text').attributes('title')).toContain('总数会更多');
    w.unmount();
  });

  /* R16：总览 Top5 与 Skill 目录/详情统一 caller_abort 口径——原始 18 = 有效 8 + 中止 10，
     失败 3 / 失败率 37.5% 都按有效调用计；页面逐行对账 + 表尾口径行，18 与 8/3 当场可算。 */
  it('R16 Top5 caller_abort 对账：原始 18 = 有效 8 + 中止 10，失败 3 / 37.5%，待办不把中止算失败', async () => {
    const w = await mountOverview();
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      topSkills: [{
        agentId: 'skill:profile-learning-predict', calls: 8, failed: 3,
        aborted: 10, upstreamFailed: 0, rawCalls: 18, rawFailed: 13, successRate: 62.5,
      }],
      usage: {
        ...base.usage,
        calls7d: 1307, effectiveCalls7d: 1233, failed7d: 11,
        aborted7d: 49, upstreamFailed7d: 25, rawFailed7d: 85, logFailed7d: 344,
      },
    };
    await nextTick();

    const row = w.findAll('.rankrow--link')[0];
    expect(row.find('.rankrow__calls').text()).toBe('8');
    expect(row.find('.rankrow__failed').text()).toBe('3');
    expect(row.find('.rankrow__rate').text()).toBe('37.5%');
    expect(row.find('.rankrow__recon').text()).toBe('原始 18 = 有效 8 + 中止 10');
    expect(w.find('.ov-topnote').text()).toContain('有效调用 = 原始 − 调用方中止 − 上游失败');
    expect(w.find('.ov-topnote').text()).toContain('原始 1307 = 有效 1233 + 中止 49 + 上游 25');

    const todo = w.findAll('.rankrow--todo').find((t) => t.text().includes('失败'))!;
    expect(todo.text()).toContain('近 7 天日志失败 344 次');
    expect(todo.text()).toContain('另中止 49 / 上游 25 不计失败');
    expect(todo.text()).not.toContain('85');
    expect(todo.text()).toContain('业务层有效失败 11 次');
    expect(todo.find('.todo-text').attributes('title')).toContain('业务层有效失败 11 次');
    expect(todo.find('.todo-text').attributes('title')).toContain('原始业务失败 85 次');
    w.unmount();
  });

  /* R18：表尾「近 7 天全量」改用 Skill 目录全量（非虚拟 × 本地 7 日桶 × 目录内 Skill），
     与 Skill 目录页累加同源；旧快照无该组字段时仍回退业务层全量，不显示假 0。 */
  it('R18 Top5 表尾改用 Skill 目录全量对账，并标明不含编排器；旧快照回退业务层全量', async () => {
    const w = await mountOverview();
    const base = liveOverviewFull.value!;
    liveOverviewFull.value = {
      ...base,
      topSkills: [{
        agentId: 'skill:goal-conversation', calls: 10, failed: 0,
        aborted: 2, upstreamFailed: 0, rawCalls: 12, rawFailed: 2, successRate: 100,
      }],
      usage: {
        ...base.usage,
        calls7d: 1310, effectiveCalls7d: 1236, failed7d: 11,
        aborted7d: 49, upstreamFailed7d: 25, rawFailed7d: 85,
        skillCalls7d: 1129, skillEffectiveCalls7d: 1034, skillFailed7d: 7,
        skillAborted7d: 72, skillUpstreamFailed7d: 23, skillCount7d: 35,
      },
    };
    await nextTick();
    const note = w.find('.ov-topnote').text();
    expect(note).toContain('与 Skill 目录/详情同一口径：非虚拟账号 · 本地 7 个自然日');
    expect(note).toContain('近 7 天 Skill 目录全量（35 个 Skill，不含 path-agent 等编排器）：原始 1129 = 有效 1034 + 中止 72 + 上游 23');
    expect(note).not.toContain('原始 1310');
    w.unmount();
  });
});
