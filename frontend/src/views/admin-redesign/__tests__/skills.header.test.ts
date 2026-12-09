/**
 * Skills 页首统计（2026-10-04 状态条退役换 KPI 卡带）+ 可读性批（2026-10）：
 * - 成功率精度/阈值/兜底走 rate-utils 单点（99.9% 不再显示 100%；<90 红 / <97 琥珀）
 * - liveCount 三态（… / ? / 红 0）
 * - 「状态」列更名「完成度」；失败行「查看失败记录」intent 直达；P95 默认隐藏
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import Skills from '../Skills.vue';
import { chooseFilter, filterOption, filterValue } from './filter-controls';
import { dataSource, liveSkillStatsMap, intent } from '../store';
import { liveSkillProfiles } from '../live';

const { getReconciliationMock, getSkillsMock } = vi.hoisted(() => ({
  getReconciliationMock: vi.fn(),
  getSkillsMock: vi.fn(async (): Promise<unknown> => ({ data: { data: { skills: [] } } })),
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
    getSkills: getSkillsMock,
    // 模型路由页签只剩覆盖矩阵一张表：给两行数据让它渲染出表头
    getSkillModelCoverage: vi.fn(async () => ({
      data: { data: { skills: [
        { skillId: 'skill:a', endpoint: null, model: 'deepseek-v4.1-flash', tier: 'chat', source: 'skill-model-only', paramOverrides: null },
        { skillId: 'skill:c', endpoint: null, model: null, tier: 'chat', source: 'platform-default', paramOverrides: null }
      ] } }
    }))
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

// 注入 live 数据：3 个 Skill（2 失败 1 空闲），模拟用户截图场景
function injectLiveData() {
  liveSkillProfiles.value = [
    { id: 'skill:a', name: 'A', agentId: 'agent-1', agentName: '阶段一', category: 'teaching' },
    { id: 'skill:b', name: 'B', agentId: 'agent-1', agentName: '阶段一', category: 'teaching' },
    { id: 'skill:c', name: 'C', agentId: 'agent-2', agentName: '阶段二', category: 'tool' },
  ] as any;
  liveSkillStatsMap.value = {
    'skill:a': { calls: 100, errors: 30, avgMs: 5000 },
    'skill:b': { calls: 50, errors: 5, avgMs: 3000 },
    'skill:c': { calls: 0, errors: 0, avgMs: 0 },
  } as any;
}

async function mountSkills(live?: { profiles?: unknown[]; stats?: Record<string, unknown> }) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  });
  dataSource.value = 'live'
  if (live) {
    liveSkillProfiles.value = (live.profiles ?? []) as any;
    liveSkillStatsMap.value = (live.stats ?? {}) as any;
  } else {
    injectLiveData()
  }
  const wrapper = mount(Skills, { global: { plugins: [router], stubs: { teleport: true } } })
  await flushPromises()
  return wrapper
}

describe('Skills 页首统计（2026-10-04 状态条退役换 KPI 卡带）', () => {
  /** 按标签取 KPI 卡（run 页签的统计带） */
  function kpiOf(w: ReturnType<typeof mount>, label: string) {
    return w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text() === label);
  }

  beforeEach(() => {
    liveSkillProfiles.value = []
    liveSkillStatsMap.value = {}
    localStorage.removeItem('wf_skills_list_sort')
    getReconciliationMock.mockReset()
    getReconciliationMock.mockResolvedValue({ data: { data: { items: [], completion: {} } } })
  })

  it('不再渲染 MkOverview 块；状态条已退役换 KPI 卡带', async () => {
    const w = await mountSkills()
    expect(w.find('.mk-overview').exists()).toBe(false)
    expect(w.find('.mk-status').exists()).toBe(false)
    expect(w.find('.mk-kpi-grid').exists()).toBe(true)
  })

  it('KPI 卡带：成功率/平均耗时卡（失败节点由卡头「仅看需关注」pill 单源承载）', async () => {
    const w = await mountSkills()
    // 成功率 76.7%（100+50 调用，30+5 失败 → 115/150，1 位小数精度）
    // 2026-10-19 用户走查「KPI hint 在报读数」：副行只留口径短语，分子分母进 title 长释
    // 2026-10-22：卡面与悬停都不再复述公式/分母，只留窗口与着色阈值
    const rate = kpiOf(w, '成功率')!
    expect(rate.find('.mk-kpi__num').text()).toBe('76.7%')
    expect(rate.find('.mk-kpi__hint').exists()).toBe(false)
    expect(rate.attributes('title')).not.toContain('成功 115')
    expect(rate.attributes('title')).toContain('低于 90% 标红')
    expect(rate.attributes('title')).toContain('低于 97% 标黄')
    // 平均耗时卡在；「空闲」卡已撤（2026-10-26 评审：4 张固定，不随数据换行）
    expect(kpiOf(w, '平均耗时')!.find('.mk-kpi__num').text()).toBeTruthy()
    expect(kpiOf(w, '空闲')).toBeUndefined()
    // 失败节点不再单列：卡头 pill 承载同源计数
    expect(w.text()).not.toContain('失败节点')
    expect(w.text()).toContain('仅看需关注')
    w.unmount()
  })

  it('「需关注 Skill」KPI 可点：点击即切到「仅看需关注」（pill 不再挂计数）', async () => {
    const w = await mountSkills()
    const kpi = kpiOf(w, '需关注 Skill')!
    expect(kpi.element.tagName).toBe('BUTTON')
    expect(kpi.find('.mk-kpi__num').text()).toBe('1')
    await kpi.trigger('click')
    expect((w.vm as any).onlyAttention).toBe(true)
    expect(filterValue(w as never, '关注')).toBe('attention')
    expect(filterOption(w as never, '关注', '仅看需关注').text()).toBe('仅看需关注')
    w.unmount()
  })

  it('成功率精度：99.9% 显示 99.9%（toFixed(0) 曾把它抹成 100%）', async () => {
    const w = await mountSkills({
      profiles: [{ id: 'skill:a', name: 'A', agentId: 'agent-1', agentName: '阶段一', category: 'teaching' }],
      stats: { 'skill:a': { calls: 1000, errors: 1, avgMs: 100 } },
    })
    expect(kpiOf(w, '成功率')!.find('.mk-kpi__num').text()).toBe('99.9%')
    expect(w.text()).not.toContain('100%')
    w.unmount()
  })

  it('「仅看需关注」pill 点击切换筛选（原状态条失败节点 meta-link 的动作迁卡头 pill）', async () => {
    const w = await mountSkills()
    await chooseFilter(w as never, '关注', '仅看需关注')
    expect((w.vm as any).onlyAttention).toBe(true)
    expect(filterValue(w as never, '关注')).toBe('attention')
  })

  it('成功率 tone 着色：77% < 90 归红档（全站阈值收敛 <90 红 / <97 琥珀，旧 <70/<90 私有口径退役）', async () => {
    const w = await mountSkills()
    const rate = kpiOf(w, '成功率')!
    expect(rate.classes()).toContain('mk-kpi--bad')
    expect(w.findAll('.mk-kpi--warn').length).toBe(0)
    w.unmount()
  })

  it('liveCount 三态：对账就绪且为 0 → 红 0（全 draft 是真异常，不再静默隐藏）', async () => {
    const w = await mountSkills()
    const live = kpiOf(w, '已上线')!
    expect(live.find('.mk-kpi__num').text()).toBe('0')
    expect(live.classes()).toContain('mk-kpi--bad')
    w.unmount()
  })

  it('liveCount 三态：对账加载中 → 「…」', async () => {
    getReconciliationMock.mockReturnValue(new Promise(() => {}))
    const w = await mountSkills()
    const live = kpiOf(w, '已上线')!
    expect(live.find('.mk-kpi__num').text()).toBe('…')
    expect(live.classes()).not.toContain('mk-kpi--bad')
    w.unmount()
  })

  it('liveCount 三态：对账加载失败 → 「—」（读不到 ≠ 0）', async () => {
    getReconciliationMock.mockRejectedValue(new Error('recon boom'))
    const w = await mountSkills()
    const live = kpiOf(w, '已上线')!
    expect(live.find('.mk-kpi__num').text()).toBe('—')
    expect(live.classes()).not.toContain('mk-kpi--bad')
    expect(live.attributes('title')).toContain('recon boom')
    w.unmount()
  })

  it('「完成度」「类别」两列已撤（实测零区分度），对账数据仍供「已上线」KPI', async () => {
    getReconciliationMock.mockResolvedValueOnce({
      data: {
        data: {
          items: [
            { skillId: 'skill:a', completion: { status: 'live', gates: {} } },
            { skillId: 'skill:b', completion: { status: 'draft', gates: {} } },
          ],
        },
      },
    })
    const w = await mountSkills()
    // 2026-11-09 目录恢复为固定列宽表：有 thead，但「完成度」「类别」两列不在列集里
    // （完成度只喂「已上线」KPI；类别此前已撤）
    expect(w.find('.sk-catalog').exists()).toBe(true)
    expect(w.findAll('th').map((t) => t.text())).not.toContain('完成度')
    expect(w.find('.sk-catalog').text()).not.toContain('完成度')
    // 对账数据没白拉：仍驱动「已上线」KPI（2 行里 1 行 live）
    const live = kpiOf(w, '已上线')!
    expect(live.find('.mk-kpi__num').text()).toBe('1')
    w.unmount()
  })

  it('失败行「查看失败记录」：在 操作 列，携 agent+status intent 深链执行日志', async () => {
    const w = await mountSkills()
    // 默认按失败数降序：第一行 = skill:a（30 失败）
    // 2026-11-02 评审：标签由「查失败」改成「查看失败记录」——三个字的旧标签读不出是动作还是状态标记
    // 2026-11-09 操作列：该链接从 Skill 信息副行提到 操作 列
    const firstRow = w.findAll('.sk-catalog tbody tr')[0]
    const rowBtns = firstRow.findAll('button').map((b) => b.text())
    expect(rowBtns).toContain('查看失败记录')
    const failBtn = firstRow.findAll('button').find((b) => b.text() === '查看失败记录')!
    expect(failBtn.classes()).toContain('sk-fail-link')
    await failBtn.trigger('click')
    expect(intent.scene).toBe('execution-logs')
    expect(intent.agentFilter).toBe('skill:a')
    expect(intent.statusFilter).toBe('err')
    w.unmount()
    intent.scene = 'overview'
    intent.agentFilter = ''
    intent.statusFilter = ''
  })

  it('Skill 主行是可点的蓝色链接（整行仍可点），操作列含 详情/查看失败记录', async () => {
    const w = await mountSkills()
    const row = w.findAll('.sk-catalog tbody tr')[0]
    const link = row.find('.sk-name-link')
    expect(link.exists()).toBe(true)
    expect(link.element.tagName).toBe('BUTTON')
    // 2026-11-08 主次对调：主标题是目录里的展示名（fixture 里 skill:a 的展示名为 A）
    expect(link.text()).toBe('A')
    // 2026-11-09 目录恢复为固定列宽表：有 thead，操作列在末位
    expect(w.find('.sk-catalog thead').exists()).toBe(true)
    expect(w.findAll('.sk-catalog thead th').map((t) => t.text())).toContain('操作')
    w.unmount()
  })

  it('目录为固定列宽表：7 列头（Skill 信息 / 归属 Agent / 路由模型 / 最近更新 / 调用次数 / 成功率 / 操作）', async () => {
    const w = await mountSkills()
    expect(w.find('.sk-catalog').exists()).toBe(true)
    const heads = w.findAll('.sk-catalog thead th').map((t) => t.text())
    expect(heads).toEqual(['Skill 信息', '归属 Agent', '路由模型', '最近更新', '调用次数', '成功率', '操作'])
    w.unmount()
  })

  it('排序下拉：字段切换按直觉方向复位，方向按钮可翻转；批量模型配置弹窗只有一张表', async () => {
    localStorage.removeItem('wf_skills_list_sort')
    const w = await mountSkills()
    const sort = w.find('.mk-card__head .mk-select')
    expect(sort.exists()).toBe(true)
    const optionTexts = sort.findAll('.mk-listbox-opt').map((o) => o.text())
    expect(optionTexts).toEqual(expect.arrayContaining(['失败数优先', '调用次数', '成功率', '最近调用', 'Skill 名称', '归属 Agent']))

    await sort.find('button.mk-select__trigger').trigger('click')
    const rateOpt = sort.findAll('.mk-listbox-opt').find((o) => o.text() === '成功率')!
    await rateOpt.trigger('click')
    expect((w.vm as any).sortKey).toBe('rate')
    expect((w.vm as any).sortDir).toBe('desc')
    // 2026-10-28 实际走查：下拉字段切换必须走 useTableSort.toggle 的持久化单点
    expect(JSON.parse(localStorage.getItem('wf_skills_list_sort')!)).toMatchObject({ key: 'rate', dir: 'desc' })

    const dirBtn = w.findAll('.mk-card__head-right .mk-btn').find((b) => b.text() === '降序')!
    await dirBtn.trigger('click')
    expect((w.vm as any).sortDir).toBe('asc')
    expect(JSON.parse(localStorage.getItem('wf_skills_list_sort')!)).toMatchObject({ key: 'rate', dir: 'asc' })

    // 2026-10-24：原「模型路由」页签收进页头弹窗；弹窗内原「只读路由表 + 覆盖矩阵」
    // 两张表已合成一张，只剩覆盖矩阵
    const bulkBtn = w.findAll('.mk-pagehead__actions button').find((b) => b.text() === '批量模型配置')
    await bulkBtn!.trigger('click')
    await flushPromises()
    const dialog = w.find('[role="dialog"]')
    expect(dialog.exists()).toBe(true)
    expect(dialog.findAll('table')).toHaveLength(1)
    const routingSortable = dialog.findAll('th.mk-th--sortable').map((t) => t.text())
    // 2026-11-04 用户「去掉降级这个功能，不要」：备用模型列随降级下线
    expect(routingSortable).toEqual(expect.arrayContaining(['Skill', '路由来源', '模型', '参数覆盖']))
    expect(routingSortable).not.toContain('备用模型')
    const headers = dialog.findAll('th').map((t) => t.text())
    expect(headers).toEqual(expect.arrayContaining(['完成度']))
    w.unmount()
  })

  it('「Prompt 版本」= 线上生效版本（与详情 hero 同源）：无 ACTIVE Prompt 显示「—」', async () => {
    localStorage.removeItem('wf_skills_list_sort')
    getSkillsMock.mockResolvedValueOnce({
      data: {
        data: {
          skills: [
            { name: 'skill:a', promptVersion: 4, promptName: 'v4-default-skill.a', description: 'A' },
            { name: 'skill:b', promptVersion: null, description: 'B' },
            { name: 'skill:c', promptVersion: 7, promptName: 'v7-default-skill.c', description: 'C' },
          ],
        },
      },
    })
    const w = await mountSkills()
    // 有版本的是蓝色按钮链接，无版本的是弱化「—」占位（不是按钮），两处都要断言
    const versionText = w.findAll('.sk-catalog tbody tr').map((r) =>
      r.find('.sk-version-link').exists() ? r.find('.sk-version-link').text() : r.find('.sk-ver-na')?.text() ?? ''
    )
    expect(versionText).toEqual(['v4', '—', 'v7'])
    const cells = w.findAll('.sk-catalog tbody tr .sk-version-link')
    expect(cells[0].attributes('title')).toContain('v4-default-skill.a')
    w.unmount()
  })

  /** 2026-11-08 用户「每一行最醒目的蓝色大字全是长串英文 ID，中文名却缩在后面当配角，
      而且每行末尾都重复印着 Skill」——主次对调：中文名当主标题（去末尾 Skill），
      英文 ID 降为浅灰等宽副标题。 */
  it('Skill 名中文为主（2026-11-08 主次对调）：主行中文名去「 Skill」，英文 ID 进等宽副行', async () => {
    localStorage.removeItem('wf_skills_list_sort')
    const w = await mountSkills({
      profiles: [{ id: 'goal-conversation', name: '目标对话 Skill', agentId: 'goal-agent', agentName: '目标 Agent', category: 'teaching' }],
      stats: { 'goal-conversation': { calls: 10, errors: 0, avgMs: 100, lastAt: '刚刚' } },
    })
    const row = w.find('.sk-catalog tbody tr')
    const main = row.find('.sk-name-main')
    // 主标题是中文名，且末尾重复的「 Skill」被剥掉
    expect(main.text()).toBe('目标对话')
    expect(main.classes()).not.toContain('sk-name-main--id')
    // 副行是英文 ID（等宽浅灰，标明它是内部标识）
    expect(row.find('.sk-alias').text()).toBe('goal-conversation')
    expect(row.find('.sk-alias').classes()).toContain('sk-alias--mono')
    expect(row.find('.sk-alias').text()).not.toContain('与学习者多轮对话')
    // 悬停给全：id + 别名（description 也在，来自 meta 端点）
    expect(main.attributes('title')).toContain('goal-conversation')
    expect(main.attributes('title')).toContain('目标对话 Skill')
    // 行可访问名仍用 id（不是中文别名）
    expect(row.attributes('aria-label')).toContain('goal-conversation')
    w.unmount()
  })

  it('目录没有中文名时回落 id 作主标题，且不重复渲染副行', async () => {
    localStorage.removeItem('wf_skills_list_sort')
    const w = await mountSkills({
      profiles: [{ id: 'teaching-turn', name: 'teaching-turn', agentId: 'teaching-agent', agentName: '教学 Agent', category: 'teaching' }],
      stats: { 'teaching-turn': { calls: 5, errors: 0, avgMs: 100, lastAt: '刚刚' } },
    })
    const row = w.find('.sk-catalog tbody tr')
    expect(row.find('.sk-name-main').text()).toBe('teaching-turn')
    // 无中文名时主标题走等宽（id 是机器串），且不再印第二遍
    expect(row.find('.sk-name-main').classes()).toContain('sk-name-main--id')
    expect(row.find('.sk-alias').exists()).toBe(false)
    w.unmount()
  })

  /* 2026-12-09 用户「状态点那一行，我觉得没啥用」：整行图例退役。
     四档阈值现在只活在每颗点自己的 title / aria-label 上，「需关注 = 异常档」留在 KPI title。 */
  it('健康点图例行已退役：点保留且自带说明，正文不再复述四档阈值', async () => {
    const w = await mountSkills()
    expect(w.find('.sk-health-legend').exists()).toBe(false)
    expect(w.text()).not.toContain('状态点')
    const dot = w.find('tbody tr .sk-dot')
    expect(dot.exists()).toBe(true)
    expect(dot.attributes('title')).toBeTruthy()
    expect(dot.attributes('aria-label')).toBeTruthy()
    w.unmount()
  })

  /* 2026-12-09 用户「上面的筛选，模型全部，全部两个字字体也不对」：
     等宽是机器串的语义（--mk-mono），「全部」是中文常态标签——套等宽会掉进另一套
     CJK 回退字体，与旁边「关注 / 归属」两枚胶囊明显不同字。只有筛到具体模型才给等宽。 */
  it('模型筛选：未筛时「全部」走正文字体，筛到具体模型才等宽', async () => {
    const w = await mountSkills()
    const modelTxt = () =>
      w
        .findAll('.mk-pillselect-wrap')
        .find((x) => x.find('.mk-pillselect__k').text() === '模型')!
        .find('.mk-pillselect__txt')
    expect(modelTxt().text()).toBe('全部')
    expect(modelTxt().classes()).not.toContain('mono')
    await chooseFilter(w as never, '模型', 'deepseek-v4.1-flash')
    expect(modelTxt().text()).toBe('deepseek-v4.1-flash')
    expect(modelTxt().classes()).toContain('mono')
    w.unmount()
  })
})
