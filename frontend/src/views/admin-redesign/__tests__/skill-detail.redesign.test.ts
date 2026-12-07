/**
 * SkillDetail 技能详情二级页（原型 renderSkillDetail / openPromptModal 的落点，2026-10-01 新建）。
 *
 * 断言 = 原型版式的每一块 + 接线正确性 + 数据诚实性：
 *  - 接线：AdminConsole DETAIL_COMPONENTS 含 skill；Skills.vue 行点击直达设计页
 *    （2026-10-14 方案 B：原「设计」小钮撤除、行不再开 skill 二级页）；Orchestrator.vue
 *    编排图节点点击 openSubPage('skill')；两者均不再引用 SkillDrawer
 *  - hero：S 头像 / 技能名 / 归属 Agent · 类别副文 / 健康+类别+模型+版本 pills / 真实动作
 *  - 4 页签（运行概览 / 指令与字段 / 在线试跑 / 版本与信息；2026-11-08 由 6 档合并：
 *    协议+字段路由 → 指令与字段，版本+工程 → 版本与信息）；运行概览置首：健康+证据先于配置；
 *    页签写/读 ?tab=，旧键（versions/engineering/routing/fields）别名归一，深链/刷新可寻址
 *  - 指令与字段：输入契约 vrow + 流程空态 + 全文 System Prompt（英文「输出契约」墙已删，
 *    逐字段中英对照改由同页签下方的字段流向表承载）
 *  - Prompt 编辑是弹层（原型 openPromptModal：modal modal--wide），Esc/关闭可收
 *  - 原型有而后端没有数据源的展示块一律空态/省略（回合状态机 / 终止条件 / 执行链路 /
 *    试跑对比 / 依赖与发布 / 运行时限制 / 版本日期作者 / 脱敏列），不硬造
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { nextTick } from 'vue'
// ?raw 读源码：接线断言（openSubPage('skill') / 无 SkillDrawer 引用）对源文本做白盒校验
import SkillsSource from '../Skills.vue?raw'
import OrchestratorSource from '../Orchestrator.vue?raw'
import InspectorDrawerSource from '../OrchestratorInspectorDrawer.vue?raw'
import { DETAIL_COMPONENTS } from '../AdminConsole.vue'
import SkillDetail from '../SkillDetail.vue'
import Skills from '../Skills.vue'
import { subPage, closeSubPage, dataSource, liveSkillStatsMap, intent } from '../store'
import { confirmState } from '../useConfirm'
import { liveSkillProfiles } from '../live'

const { apiObject, metaMock, promptMock, cfgMock, routingsMock, versionsMock, overviewMock, coreMock, testSkillMock, probeMock, logsMock } =
  vi.hoisted(() => ({
    // skills.smoke 同款：custom 里给到的走真 mock，其余方法兜底成 { data: {} } 成功响应
    apiObject: (custom?: Record<string, unknown>): Record<string, unknown> =>
      new Proxy(custom || ({} as Record<string, unknown>), {
        get: (_t, prop) => {
          if (typeof prop !== 'string' || prop === 'then') return undefined;
          if (custom && prop in custom) return (custom as Record<string, unknown>)[prop];
          return vi.fn(async () => ({ data: {} }));
        }
      }),
    metaMock: vi.fn(async () => ({ data: { data: {} as Record<string, unknown> } })),
    promptMock: vi.fn(async () => ({ data: { data: {} as Record<string, unknown> } })),
    cfgMock: vi.fn(async () => ({ data: { data: {} as Record<string, unknown> } })),
    routingsMock: vi.fn(async () => ({ data: { data: {} as Record<string, unknown> } })),
    versionsMock: vi.fn(async () => ({ data: { data: [] as Array<Record<string, unknown>> } })),
    overviewMock: vi.fn(async () => ({ data: { data: { items: [] as Array<Record<string, unknown>> } } })),
    coreMock: vi.fn(async () => ({ data: {} as Record<string, unknown> })),
    testSkillMock: vi.fn(async () => ({ data: { data: {} as Record<string, unknown> } })),
    probeMock: vi.fn(async () => ({ data: { data: {} as Record<string, unknown> } })),
    logsMock: vi.fn(async () => ({ data: { data: { logs: [] as Array<Record<string, unknown>> } } }))
  }))

vi.mock('@/api/adminApi', () => ({
  adminAuthApi: apiObject(),
  adminSkillsApi: apiObject({
    getEffectiveSkillPrompt: promptMock,
    getSkillModelConfig: cfgMock,
    testSkill: testSkillMock,
    modelProbe: probeMock,
    updateSkillModelConfig: apiObject(),
    deleteSkillModelConfig: apiObject(),
    getSkills: vi.fn(async () => ({ data: { data: { skills: [] } } })),
    getReconciliation: vi.fn(async () => ({ data: { data: {} } }))
  }),
  adminMcpApi: apiObject(),
  adminGlossaryApi: apiObject(),
  adminAnnouncementsApi: apiObject(),
  adminPlatformSettingsApi: apiObject(),
  adminAuditApi: apiObject(),
  adminFieldRoutingsApi: apiObject({ getSkillRoutings: routingsMock }),
  adminPromptWorkbenchApi: apiObject({ getCore: coreMock }),
  adminFeedbackApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminRuntimeDefinitionsApi: apiObject(),
  adminPromptOpsApi: apiObject({ getAgentOverview: overviewMock }),
  adminHealthCenterApi: apiObject(),
  adminVirtualLearnersApi: apiObject(),
  adminSessionsApi: apiObject(),
  adminSkillWorkbenchApi: apiObject({ getMeta: metaMock }),
  adminAgentPromptsApi: apiObject({ getPromptVersions: versionsMock }),
  adminTeachingSessionsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminDashboardApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminApiConfigApi: apiObject(),
  adminAgentsApi: apiObject({ getLogs: logsMock }),
  adminAgentTopologyApi: apiObject(),
  adminAchievementsApi: apiObject(),
  adminLearningContentApi: apiObject(),
  adminDevtoolsApi: apiObject(),
  adminApi: apiObject(),
  adminAxios: apiObject(),
  clearAdminSession: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => true),
  getUserIncludingDeleted: vi.fn(async () => ({ data: {} })),
  getDeletedUsers: vi.fn(async () => ({ data: {} })),
  restoreUser: vi.fn(async () => ({ data: {} }))
}))

vi.mock('@/api/userCustom', () => ({
  getProjectionGrantStatus: vi.fn(async () => ({ data: {} })),
  normalizeProjectionGrant: vi.fn(() => null)
}))

/* ===== 固定数据（契约 = 各接口真实返回形状） ===== */
const PROFILE = { id: 'skill-a', name: '教学回合', category: 'teaching', agentId: 'teaching-agent', agentName: '教学 Agent' }

function primeLive() {
  dataSource.value = 'live'
  liveSkillProfiles.value = [PROFILE]
  liveSkillStatsMap.value = { 'skill-a': { calls: 100, errors: 0, avgMs: 2200, lastAt: '刚刚' } }
}

metaMock.mockResolvedValue({
  data: {
    data: {
      parentAgent: { id: 'teaching-agent', name: '教学 Agent' },
      skill: { id: 'skill-a', name: '教学回合', category: 'teaching', description: '按教学回合推进课堂，产出讲解与追问' },
      modelConfig: { model: 'gpt-5.2', tier: 'chat', llmRequest: { model: 'gpt-5.2', source: 'active-prompt' } },
      stats: { source: 'agent_call_logs', range: 'all' }
    }
  }
})
promptMock.mockResolvedValue({
  data: { data: { prompt: { id: 'p-1', version: 2, name: 'v2', systemPrompt: 'SYSTEM PROMPT BODY' } } }
})
cfgMock.mockResolvedValue({
  data: {
    data: { enabled: true, tier: 'chat', model: 'gpt-5.2', thinkingMode: 'enabled', reasoningEffort: 'high', requestTimeoutMs: 60000 }
  }
})
routingsMock.mockResolvedValue({
  data: {
    data: {
      skillId: 'skill-a',
      stage: 'teaching',
      agentId: 'teaching-agent',
      routings: [
        { agentId: 'teaching-agent', fieldId: 'learner_state', render: 'visible', handoff: ['state-agent'], internal: false, accumulate: false, notes: '压缩为摘要' },
        { agentId: 'teaching-agent', fieldId: 'mastery_delta', render: 'hidden', handoff: [], internal: true, accumulate: true }
      ],
      fields: [
        { fieldId: 'learner_state', promptRole: 'hard-required', valueType: 'object', description: '学习者当前状态' },
        { fieldId: 'public_reply', promptRole: 'public-reply', valueType: 'string', description: '公开回复' },
        { fieldId: 'mastery_delta', promptRole: 'proposal-output', valueType: 'object', description: '掌握度增量' },
        // 隐式推断类内部出参：编排里由本阶段模型产出，绝不属于「输入契约」（2026-10-31 四轮评审 P0-2 回归锁定）
        { fieldId: 'analysis.confusion', promptRole: 'hidden-inference', valueType: 'object', description: '隐式推断出参' }
      ],
      promptRoleMeta: [
        { id: 'hard-required', label: '必填入参' },
        { id: 'public-reply', label: '公开回复' },
        { id: 'proposal-output', label: '方案产出' },
        { id: 'hidden-inference', label: '隐式推断' }
      ],
      // 字段路由页读本接口（需 core.fields/core.sync）
      core: { exists: true, fields: [], sync: null }
    }
  }
})
versionsMock.mockResolvedValue({
  data: {
    data: [
      { id: 'p2', version: 1, status: 'ARCHIVED', name: 'v1' },
      { id: 'p1', version: 2, status: 'ACTIVE', name: 'v2' }
    ]
  }
})
overviewMock.mockResolvedValue({
  data: { data: { items: [{ agentId: 'skill:skill-a', kind: 'skill', displayName: '教学回合', health: 'good', file: { path: 'prompts/skill.teaching.md' } }] } }
})
/* core YAML（协议页签：输入契约 = inputs 声明 + 输出字段/规则表单的同一份数据） */
const CORE_MOCK = {
  data: {
    core: {
      inputs: [
        { name: 'learner', type: 'object', ref: 'sandbox:agent.learner', desc: '学习者状态' },
        { name: 'messages', type: 'array', ref: 'user:latestMessage' }
      ],
      rules: ['先诊断再讲解', '不替学生写作业'],
      fields: []
    }
  }
}
coreMock.mockResolvedValue(CORE_MOCK)

function mountDetail() {
  subPage.value = { view: 'skill', id: 'skill-a' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/:page?', component: { template: '<div />' } }]
  })
  return mount(SkillDetail, { global: { plugins: [router] } })
}

async function settle() {
  await flushPromises()
  await nextTick()
  await flushPromises()
}

beforeEach(() => {
  primeLive()
})
afterEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
  closeSubPage()
})

describe('技能详情接线（原型 open-skill 跳页，不是抽屉）', () => {
  it('AdminConsole DETAIL_COMPONENTS 含 skill → SkillDetail', () => {
    expect(DETAIL_COMPONENTS.skill).toBeTruthy()
  })

  it('Skills.vue 行点击直达 Skill 详情二级页（2026-10-14 方案 B；2026-10-15 设计页平铺后落 skill）', async () => {
    // 源文本白盒：SkillDrawer 引用清零；行点击改走 openDesign（原「设计」小钮撤除）。
    // 2026-10-15 设计页退役平铺进详情页后，行点击落 ?view=skill&id=（与编排图节点下钻同一落点）。
    expect(SkillsSource).not.toContain('SkillDrawer')
    expect(SkillsSource).not.toContain('>设计</button>')
    expect(SkillsSource).toContain('@click="openDesign(')
    expect(SkillsSource).toContain("openSubPage('skill'")
    // 行为黑盒：真实点击目录行 → 打开 Skill 详情二级页（store.subPage 契约；
    // URL 落地由 AdminConsole 的 subPage→URL watch 负责，另有 admin-console.smoke 覆盖）
    closeSubPage()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }]
    })
    await router.push('/admin/skills')
    await router.isReady()
    const w = mount(Skills, { global: { plugins: [router] } })
    await settle()

    // 2026-11-09 目录改为固定列宽表：行选择器从 .sk-item 换成表格行
    const row = w.find('.sk-catalog tbody tr')
    expect(row.exists()).toBe(true)
    await row.trigger('click')
    await settle()
    expect(subPage.value).toMatchObject({ view: 'skill', id: 'skill-a' })
    closeSubPage()
    w.unmount()
  })

  /* 2026-11-11 第二轮（键盘动线）：目录行本身可 Tab（tabindex=0）+ Enter/Space 打开详情；
     行内「详情」按钮是同一落点的第二入口，@click.stop 保证只跳一次（不叠加行点击）。 */
  it('目录行键盘动线：Enter / Space 打开详情；行内「详情」按钮单跳', async () => {
    closeSubPage()
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }]
    })
    await router.push('/admin/skills')
    await router.isReady()
    const w = mount(Skills, { global: { plugins: [router] } })
    await settle()

    const row = w.find('.sk-catalog tbody tr')
    expect(row.attributes('tabindex')).toBe('0')
    await row.trigger('keydown', { key: 'Enter' })
    await settle()
    expect(subPage.value).toMatchObject({ view: 'skill', id: 'skill-a' })

    closeSubPage()
    const detail = row.findAll('button').find((b) => b.text() === '详情')
    expect(detail, '行内应有「详情」按钮').toBeTruthy()
    await detail!.trigger('click')
    await settle()
    expect(subPage.value).toMatchObject({ view: 'skill', id: 'skill-a' })

    closeSubPage()
    w.unmount()
  })

  it('Orchestrator.vue 总览点节点开检视抽屉，且不再引用 SkillDrawer', () => {
    expect(OrchestratorSource).not.toContain('SkillDrawer')
    /* 2026-12-05 第三次重构：单点开页级检视抽屉，双击才进阶段工作台；
       常驻右栏与「页底摘要条」都已退役。 */
    expect(OrchestratorSource).toContain('function openStageOverview')
    expect(OrchestratorSource).toContain('@click="inspectStage(id)"')
    expect(OrchestratorSource).toContain('@click="inspectPacket(id, trunkStageIds[idx + 1])"')
    expect(OrchestratorSource).toContain('@dblclick="openStageOverview(id)"')
    // 抽屉由页级挂载，阶段 / 数据包两种模式共用一个壳
    expect(OrchestratorSource).toContain('class="orch-inspector-drawer"')
    expect(OrchestratorSource).toContain(':mode="inspectorMode"')
    expect(InspectorDrawerSource).toContain('class="orch-drawer"')
    expect(InspectorDrawerSource).toContain('mode === \'stage\'')
    expect(InspectorDrawerSource).toContain('mode === \'packet\'')
    // Agent 卡：中文业务名当主标题，英文 agent id 作旁注
    expect(OrchestratorSource).toContain('orch-node orch-node--trunk')
    expect(OrchestratorSource).toContain('{{ id }}-agent')
    expect(OrchestratorSource).toContain('TRUNK_COPY[id].title')
  })

  it('编排图页首 KPI 带与告警条已撤（2026-10-12 用户走查）：读数进卡头 meta，页级告警迁健康中心', () => {
    // 三张纯读数卡 + 两枚告警卡都不再渲染：本页无 KPI、无页级告警条（告警迁健康中心
    // 检查项 orchestration-steps / w4-corehash）
    expect(OrchestratorSource).not.toContain('label="阶段"')
    expect(OrchestratorSource).not.toContain('label="阶段交接"')
    expect(OrchestratorSource).not.toContain('<MkKpi')
    expect(OrchestratorSource).not.toContain('import MkKpi')
    expect(OrchestratorSource).not.toContain('mk-alert')
    expect(OrchestratorSource).not.toContain('unresolvedCount')
    // 行级证据（交接明细表的徽章）2026-10-13 随该表整体删除：与「字段旅程」页签同源重复
    // 且两处字段数打架（7 vs 25）；治理信号现只在健康中心，本页不再持有任何治理读数
    expect(OrchestratorSource).not.toContain('orch-handoff__badge-btn')
    expect(OrchestratorSource).not.toContain('goUnresolved')
    expect(OrchestratorSource).not.toContain('goHashDrift')
    expect(OrchestratorSource).not.toContain('stageHandoffs')
    // 阶段数/Skill 总数收进总览卡头右组 meta（F8-4 三源口径 title 随行）
    // 2026-11-29：限定词从「编排 Skill」改为「编排节点」——它数的是拓扑挂载节点，
    // 与 Skill 目录档案、运行时定义都不是同一个分母
    expect(OrchestratorSource).toContain('}} 阶段 · {{ totalSkills }} 个编排节点')
    expect(OrchestratorSource).toContain(':title="skillKpiTitle"')
  })

  /* 2026-12-05 重构：总览只有五个固定核心模块，自由缩放画布是没有意义的壳子
     （上下留出 60% 死黑、主体被缩得很小），改成自适应宽度的紧凑布局。 */
  it('总览不再有自由缩放画布（五个固定模块不需要画布壳）', () => {
    for (const dead of ['odgZoom', 'onOdgWheelZoom', 'odgCanvasStyle', 'ODG_ZOOM_WHEEL_K', 'onOdgPointerDown', 'orch-odg-scroll']) {
      expect(OrchestratorSource, `${dead} 是画布壳的遗留，应随画布一起删除`).not.toContain(dead)
    }
    // 不留「重置 100%」这类无意义按钮
    expect(OrchestratorSource).not.toContain('缩放 100%')
    expect(OrchestratorSource).not.toContain('适应宽度 ·')
  })

  it('总览用区标签交代系统定位，布局靠画布自适应', () => {
    // 第三次重构后定位文案收进三个业务区的区标签（卡内不再挂一整行 lede）
    expect(OrchestratorSource).toContain('核心学习主干 · 01 → 02 → 03')
    expect(OrchestratorSource).toContain('共享底座')
    expect(OrchestratorSource).toContain('外围旁路')
    // 布局靠画布宽度区间 + 滚动，不靠固定 px 画布宽
    expect(OrchestratorSource).toMatch(/\.orch-diagram\s*\{[^}]*max-width:\s*1380px/)
    expect(OrchestratorSource).toMatch(/\.orch-canvas\s*\{[^}]*overflow:\s*auto/)
  })

  it('编排图导航两级页签（2026-10-26：字段旅程补回阶段内页签）', () => {
    // 一级 = 总览 + 阶段；原来的「阶段选择」胶囊行退役（同一屏两套导航）
    expect(OrchestratorSource).toContain('class="tabs orch-top-tabs"')
    expect(OrchestratorSource).toContain('@click="goOverview"')
    expect(OrchestratorSource).toContain('@click="selectStageTab(s.id)"')
    expect(OrchestratorSource).not.toContain('class="orch-stage-pills"')
    expect(OrchestratorSource).not.toContain('stageScoped')
    // 阶段内子视图：2026-12-05 收尾后只剩「字段流转」（默认组表 + 可切换连线图）。
    // 「字段路由」页签撤除——它和字段流转看的是同一批字段的两张表，读者被迫记住
    // 「搜索在另一个页签里」；它自带的搜索与角色筛选已并入表格上方工具栏。
    expect(OrchestratorSource).toContain("const SUB_PANES: Array<{ id: OrchSubPane; label: string }> = [")
    expect(OrchestratorSource).toContain("{ id: 'journey', label: '字段流转' }")
    expect(OrchestratorSource).not.toContain("{ id: 'routing', label: '字段路由' }")
    // 2026-12-02：治理页签撤除——漂移并回健康中心检查项，变更记录归审计日志
    expect(OrchestratorSource).not.toContain('orch-tab-governance')
    expect(OrchestratorSource).not.toContain('goGovernance')
    expect(OrchestratorSource).not.toContain('DriftAuditPanel')
    expect(OrchestratorSource).not.toContain('>治理</button>')
    // 回程逻辑已删：再点当前阶段页签不再有特殊分支
    expect(OrchestratorSource).not.toContain('pane.value !== \'overview\' && active.value === id')
    // 阶段内容与页签同壳（一级页签 aria-controls 指向它）
    /* 2026-12-05 第二轮：那条只剩「字段流转」一项的二级页签栏已撤除——
       它与下方的「分组表 | 连线图」叠成三层导航。视图切换与「查看编排文件」
       现在并在 StageFlowBoard 自己的一条工具栏里。 */
    expect(OrchestratorSource).toContain('id="orch-stage-view"')
    expect(OrchestratorSource).not.toContain('class="tabs orch-subtabs"')
    expect(OrchestratorSource).toContain("pane.value = 'journey'")
    expect(OrchestratorSource).toContain('function selectStageTab(id: string)')
    /* SkillFieldRouting 传来的 ?tab=field-routings 必须落在字段流转（此前静默落回总览）。
       2026-12-05 收尾后它进的是 legacyJourneyTabs——历史深链统一落到那张唯一的表。 */
    expect(OrchestratorSource).toContain("'field-routings'")
    expect(OrchestratorSource).toContain('legacyJourneyTabs.includes(qTab)')
  })

  it('总览回退同时清 stage/tab，避免 ?stage= 把面板拉回阶段视图（2026-12-04 走查）', () => {
    // 旧实现只删 tab、保留 stage；router.replace 触发的 route watcher 把
    // ?stage= 当成只带阶段深链，又把 pane 设回阶段默认视图——点总览高亮了但面板不动。
    expect(OrchestratorSource).toContain("if (p === 'overview')")
    expect(OrchestratorSource).toContain('delete q.stage')
    expect(OrchestratorSource).toContain('delete q.tab')
    expect(OrchestratorSource).toContain('if (!curStage && !curTab) return')
  })

  /* 2026-11-10 用户「阶段换成英文名，和 agent 一样」；2026-12-05 第三次重构再把
     页签改回带序号的中文业务名（「01 目标澄清」），英文 agent 名退成卡片旁注与悬停。 */
  it('页签用中文序号名，英文 agent 名作旁注与悬停', () => {
    expect(OrchestratorSource).toContain('{{ stageTabLabel(s) }}')
    expect(OrchestratorSource).toContain('const STAGE_TAB_COPY')
    expect(OrchestratorSource).toContain("goal: '01 目标澄清'")
    expect(OrchestratorSource).toContain('class="orch-node__title"')
    expect(OrchestratorSource).toContain('class="orch-node__id mono"')
    expect(OrchestratorSource).toContain('TRUNK_COPY[id].title')
    expect(OrchestratorSource).toContain('TRUNK_COPY[id].duty')
    // 悬停仍是业务名（中文）在先
    expect(OrchestratorSource).toContain('function stageTabTitle(s: Stage): string')
    expect(OrchestratorSource).toContain('return [s.name,')
  })

  it('编排图悬停信息双层结构（2026-10-14 用户：业务名 + 技术查验）', () => {
    // 阶段页签：首行阶段名，其后 Agent / Skill 数 / 操作提示
    expect(OrchestratorSource).toContain('function stageTabTitle(s: Stage): string')
    expect(OrchestratorSource).toContain('Agent: ${s.agentId}')
    expect(OrchestratorSource).toContain('Skill: ${s.skills.length} 个')
    // 总览 Agent 卡：可见文本是业务名 + 职责 + 零件 + 脉搏
    /* 2026-12-05 第八轮：删掉了「选中 X 查看它的承接与交付」这类 title——
       它只复述「这张卡可点」，属交互说明书，且三张卡同文案（copy:check R6）。
       卡片自解释：标题 + 职责 + 零件名 + 脉搏，读者不必悬停才知道是什么。 */
    expect(OrchestratorSource).toContain('class="orch-node__pulse"')
    expect(OrchestratorSource).toContain('{{ TRUNK_COPY[id].duty }}')
    expect(OrchestratorSource, '说明书式 title 又回来了').not.toContain('查看它的承接与交付')
    // 2026-11-10 用户「入出、必填产出 都去掉」：总览不再挂字段读数
  })
})

describe('SkillDetail 详情页（renderSkillDetail 落点）', () => {
  it('hero：S 头像 + 英文 canonical id + 中文别名/归属·类别副文 + 健康/类别/版本 pills + 真实动作', async () => {
    const w = mountDetail()
    await settle()

    expect(w.find('.mk-hero__avatar').text()).toBe('S')
    // 2026-10-14 用户拍板「英文优先，中文只是别名」：标题 = canonical id，中文名降为副文首位
    // （代码注册表与声明源实测 17/34 不同名，拿中文当身份会认错技能）
    expect(w.find('.mk-hero__title').text()).toBe('skill-a')
    // 类别人话（categoryText）：裸枚举 teaching → 「教学」
    expect(w.find('.mk-hero__sub').text()).toBe('教学回合 · 教学 Agent · 教学')
    // 功能简介（2026-10-25 用户「这个功能简介，可以做到详情页里面」）：从列表副行搬进 hero，
    // 独立一行、不被截断；sub 只留身份标签
    expect(w.find('.mk-hero__desc').text()).toBe('按教学回合推进课堂，产出讲解与追问')
    expect(w.find('.mk-hero__sub').text()).not.toContain('按教学回合推进课堂')

    const pills = w.findAll('.mk-hero__pills .mk-badge').map((b) => b.text())
    expect(pills[0]).toBe('健康') // 窗口内 100 调用 0 失败
    expect(pills[1]).toBe('教学')
    // 2026-10-24 用户「还是重复部分」：生效模型只在运行时里出现一次，hero 不再重复
    expect(pills.join('|')).not.toContain('gpt-5.2')
    expect(pills.join('|')).toContain('线上生效 v2')

    // 动作 = 真实能力（2026-10-23 用户「已经有刷新，为什么还有独立刷新」：hero 最后一颗
    // 刷新钮也撤除，各域跟随顶栏 liveRefreshSeq 广播；hero 动作区不再留按钮）
    const actions = w.findAll('.mk-hero__actions button').map((b) => b.text())
    expect(actions).toEqual([])

    w.unmount()
  })

  /** 2026-11-08 用户「6 个重叠晦涩的页签合并为 4 个」：协议+字段路由 → 指令与字段；版本+工程 → 版本与信息。 */
  it('4 页签：运行概览 / 指令与字段 / 在线试跑 / 版本与信息（运行概览置首，默认选中）', async () => {
    const w = mountDetail()
    await settle()

    const tabs = w.findAll('.mk-subtab')
    expect(tabs.map((t) => t.text())).toEqual(['运行概览', '指令与字段', '在线试跑', '版本与信息'])
    expect(tabs[0].attributes('aria-selected')).toBe('true')
    w.unmount()
  })

  it('?tab= 写/读：深链带合法 tab 直达该页签；旧键（versions/engineering）别名归一到新页签', async () => {
    subPage.value = { view: 'skill', id: 'skill-a' }
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }]
    })
    // 旧深链 ?tab=versions 仍可寻址：归一落到「版本与信息」（最后一个页签）
    await router.push('/admin/people?view=skill&id=skill-a&tab=versions')
    await router.isReady()
    const w = mount(SkillDetail, { global: { plugins: [router] } })
    await settle()
    expect(w.findAll('.mk-subtab')[3].attributes('aria-selected')).toBe('true')

    // 点击写：切「在线试跑」→ URL 回写（router.replace 为异步导航，需 flushPromises）
    await w.findAll('.mk-subtab')[2].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.tab).toBe('trial')
    w.unmount()
  })

  /* 回归（2026-11-08 自伤）：合并页签后多了键 `info`，但认领集合漏了它。
     从旧深链（?tab=runtime 等本页认领的旧键）进入后点「版本与信息」→ 写回 ?tab=info →
     重读时不认领 → 落回默认页「运行概览」，页签自己弹回。 */
  it('从旧深链进入后点「版本与信息」：停在该页签，不被读回默认页', async () => {
    subPage.value = { view: 'skill', id: 'skill-a' }
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/admin/:page?', component: { template: '<div />' } }]
    })
    await router.push('/admin/people?view=skill&id=skill-a&tab=runtime')
    await router.isReady()
    const w = mount(SkillDetail, { global: { plugins: [router] } })
    await settle()
    expect(w.findAll('.mk-subtab')[0].attributes('aria-selected')).toBe('true')

    await w.findAll('.mk-subtab')[3].trigger('click')
    await settle()
    expect(router.currentRoute.value.query.tab).toBe('info')
    // 关键断言：URL 写回后不能被读回默认页
    expect(w.findAll('.mk-subtab')[3].attributes('aria-selected')).toBe('true')
    w.unmount()
  })

  it('指令与字段页签：查看态 = 输入契约 · 流程 · 全文生效 Prompt（英文输出契约墙已删）', async () => {
    const w = mountDetail()
    await settle()
    // 运行概览已置首：指令与字段需显式切入（第 2 个）
    await w.findAll('.mk-subtab')[1].trigger('click')
    await nextTick()

    // 平铺后 .skd-pane 内有多个 .skd-bloc（各 v-show）；协议块是模板里的第一个（index 0）。
    const bloc = w.findAll('.skd-bloc')[0]
    /* 2026-12-05 用户「同一份 Skill 定义被按不同格式上下铺了三遍」：
       契约（输入 + 输出 + 流程）一张卡，源码（编译后 Prompt ↔ YAML）一张卡分段切换。 */
    const cards = bloc.findAll('.mk-card__title').map((t) => t.text())
    expect(cards).toEqual(['契约', '源码'])

    // 契约卡：输入 / 输出上下两张全宽标准表（2026-12-05 第二轮走查：原左右并排双栏
    // 列序不一致、右下半截留白，已改为标准表；列序统一「字段名 | 类型 | 来源 | 说明」）
    expect(bloc.findAll('.sdp-io__title').map((t) => t.text())).toEqual(['输入契约', '输出契约'])
    const inTable = bloc.findAll('.sdp-tbl')[0]
    const inRows = inTable.findAll('tbody tr')
    expect(inRows.length).toBe(2)
    expect(inRows[0].text()).toContain('learner')
    expect(inRows[0].text()).toContain('编排注入')
    expect(inRows[1].text()).toContain('用户 / 平台')

    // 流程：core 与运行时清单都没声明阶段/终止 → 一行空态（收在契约卡内，不再单独成卡）
    const flow = bloc.find('.sdp-flow')
    expect(flow.exists()).toBe(true)
    expect(bloc.find('.sdp-flowrow').exists()).toBe(false)
    expect(flow.text()).toContain('未声明阶段或终止条件（单轮调用）。')

    // 源码卡默认展编译后 Prompt；YAML 切到第二档才渲染
    expect(bloc.find('.sdp-pw__pre').text()).toContain('SYSTEM PROMPT BODY')
    expect(bloc.find('.sdp-codehl').exists()).toBe(false)
    const srcTabs = bloc.findAll('.mk-seg__item').map((b) => b.text())
    expect(srcTabs).toEqual(['编译后 Prompt', 'YAML 源码'])
    expect(bloc.text()).not.toContain('已截断')
    // 查看态不含编辑态的东西（保存并编译 / 发布 / 源码视图）
    expect(bloc.text()).not.toContain('保存并编译')
    expect(bloc.text()).not.toContain('编译预览')

    // 2026-12-01 去编辑化：只读路径 + 复制路径；没有「编辑」档与保存/发布动作
    expect(bloc.text()).toContain('prompts/core/skill-a.yaml')
    expect(bloc.text()).toContain('复制路径')
    expect(bloc.text()).toContain('只读')
    expect(bloc.text()).not.toContain('发布')
    expect(bloc.findAll('.mk-seg__item').some((b) => b.text() === '编辑')).toBe(false)

    w.unmount()
  })

  it('源码卡：切到 YAML 源码才渲染高亮块（同一份定义不再上下各铺一遍）', async () => {
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[1].trigger('click')
    await nextTick()
    const bloc = w.findAll('.skd-bloc')[0]
    const yamlTab = bloc.findAll('.mk-seg__item').find((b) => b.text() === 'YAML 源码')!
    await yamlTab.trigger('click')
    await nextTick()
    expect(bloc.find('.sdp-codehl').exists()).toBe(true)
    expect(bloc.find('.sdp-pw__pre').exists()).toBe(false)
    w.unmount()
  })

  /* P0（2026-11-11）：生效 Prompt 拉取失败此前只剩一句「暂无生效 Prompt。」——
     把「请求失败」读成「确实没有生效版本」。失败必须给原因 + 重试。 */
  it('生效 Prompt 拉取失败：显示可读原因 + 重试，不落成「暂无生效 Prompt」空态', async () => {
    promptMock.mockRejectedValueOnce(new Error('upstream 502'))
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[1].trigger('click')
    await nextTick()

    const alert = w.findAll('.mk-alert').find((a) => a.text().includes('生效 Prompt 加载失败'))
    expect(alert, '应有生效 Prompt 错误条').toBeTruthy()
    expect(alert!.text()).toContain('upstream 502')
    expect(w.find('.sdp-pw__pre').exists()).toBe(false)

    promptMock.mockResolvedValueOnce({
      data: { data: { prompt: { id: 'p-9', version: 9, name: 'v9', systemPrompt: 'RETRY OK' } } }
    })
    await alert!.find('button').trigger('click')
    await settle()
    expect(w.find('.sdp-pw__pre').text()).toContain('RETRY OK')
    w.unmount()
  })

  it('Prompt 查看弹层（modal--wide）：只读展示生效内容，关闭/Esc 可收', async () => {
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[1].trigger('click') // 协议页签（运行时置首后非默认）
    await nextTick()

    // 2026-12-05：入口随 System Prompt 一起收进源码卡（原先是独立卡头的主按钮）
    await w.findAll('.sdp-src__meta .mk-link')[0].trigger('click')
    await nextTick()
    const modal = document.body.querySelector('.mk-modal')
    expect(modal).not.toBeNull()
    expect(modal!.querySelector('.mk-modal__title')!.textContent).toContain('查看 Prompt · 教学回合')
    const ta = modal!.querySelector('textarea') as HTMLTextAreaElement
    expect(ta.value).toBe('SYSTEM PROMPT BODY')
    expect(ta.readOnly).toBe(true)
    // 2026-12-01 去编辑化：只保留复制 / 关闭，不再有草稿与「前往核心文件编辑」
    expect(modal!.textContent).toContain('复制内容')
    expect(modal!.textContent).not.toContain('保存草稿')
    expect(modal!.textContent).not.toContain('前往核心文件编辑')

    // 关闭钮收起；再开 → Esc 收起（弹层在 Esc 栈顶，先于页面关闭）
    ;(modal!.querySelector('.mk-modal__close') as HTMLButtonElement).click()
    await nextTick()
    expect(document.body.querySelector('.mk-modal')).toBeNull()

    await w.findAll('.sdp-src__meta .mk-link')[0].trigger('click')
    await nextTick()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(document.body.querySelector('.mk-modal')).toBeNull()
    // 弹层先关，页面保持打开
    expect(subPage.value?.view).toBe('skill')

    w.unmount()
  })

  it('试跑页签：TrialTab 输入可编辑，试跑走 testSkill 真实接口并回显输出', async () => {
    testSkillMock.mockResolvedValueOnce({
      data: { data: { success: true, duration: 1234, cached: false, output: { explain: 'ok' } } }
    })
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[2].trigger('click') // 试跑（第 3 个）
    await nextTick()

    expect(w.text()).toContain('试跑')
    const ta = w.find('.sdp-json')
    expect(ta.exists()).toBe(true)
    await ta.setValue(JSON.stringify({ input: '讲讲 p 值' }))
    // 唯一运行入口在 TrialTab 卡头（宿主旧的「样例输入 + 试跑」副本已撤）
    const runBtn = w.findAll('button').find((b) => b.text().includes('开始试跑'))!
    await runBtn.trigger('click')
    await settle()

    expect(testSkillMock).toHaveBeenCalledWith('skill-a', { input: '讲讲 p 值' })
    expect(w.find('.sdp-output').text()).toContain('explain')
    expect(w.text()).toContain('执行链路')
    expect(w.text()).toContain('本次试跑仅返回最终输出')
    expect(w.text()).not.toContain('试跑对比')
    expect(w.text()).not.toContain('结构完整')
    w.unmount()
  })

  it('#15 试跑输入按 core 输入契约生成默认载荷（唯一入口在 TrialTab）', async () => {
    // path-task-design 的真实契约：milestone / cognitiveCore 必填，其余可选
    coreMock.mockResolvedValue({
      data: {
        core: {
          inputs: [
            { name: 'milestone', type: 'object' },
            { name: 'previousMilestone', type: 'object?' },
            { name: 'cognitiveCore', type: 'object' }
          ]
        }
      }
    })
    testSkillMock.mockResolvedValueOnce({
      data: { data: { success: true, duration: 10, cached: false, output: { ok: true } } }
    })

    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[2].trigger('click') // 试跑
    await nextTick()

    const ta = w.find('.sdp-json')
    expect(JSON.parse((ta.element as HTMLTextAreaElement).value)).toEqual({ milestone: {}, cognitiveCore: {} })

    const runBtn = w.findAll('button').find((b) => b.text().includes('开始试跑'))!
    await runBtn.trigger('click')
    await settle()
    expect(testSkillMock).toHaveBeenCalledWith('skill-a', { milestone: {}, cognitiveCore: {} })
    w.unmount()
    coreMock.mockResolvedValue(CORE_MOCK)
  })

  it('版本页签：只保留在线变体，核心文件 / Prompt 子 Tab 不再重复出现', async () => {
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[3].trigger('click') // 版本（第 4 个）
    await nextTick()

    // 2026-12-02 用户走查：核心文件全文 + System Prompt 已在「指令与字段」只读呈现，
    // Prompt 版本历史由核心文件版本覆盖；版本页签只留在线变体。
    const versionsBloc = w.findAll('.skd-bloc').find((b) => !!b.find('.sdp-vers__body'))
    expect(versionsBloc, '版本页签应已渲染').toBeTruthy()
    expect(versionsBloc!.find('.mk-card__title').text()).toBe('在线版本与变体')
    expect(versionsBloc!.findAll('.mk-seg__item')).toHaveLength(0)
    // 只有一个版本入口：卡内不再出现「核心文件 / Prompt」子页签，也不重复 Prompt 版本表
    expect(versionsBloc!.text()).not.toContain('回滚')
    expect(versionsBloc!.text()).not.toContain('对比生效版')

    w.unmount()
  })

  it('运行时页签（置首默认）：指标格（真实统计）+ 模型与路由表单 + 模型测试 + 最近调用空态', async () => {
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[0].trigger('click')
    await nextTick()

    // 指标卡（共享 MkKpi，审核 #146）：100 调用 / 0 失败（calls>0 显真实失败数，0 调用才显 —）/
    // 100%（rate-utils 1 位小数、整值省 .0）/ 2.2s
    const cards = w.findAll('.mk-kpi')
    expect(cards.length).toBe(4)
    const values = cards.map((v) => v.find('.mk-kpi__num').text())
    expect(values).toEqual(['100', '0', '100%', '2.2s'])
    // 2026-10-25 用户「文案去掉」：指标下方的「统计来源：Skill 执行日志」说明行已撤；
    // 来源字段只在「工程」页签的工程信息里保留（排查口径时才看）
    expect(w.find('.skd-metric-band + .mk-card__note').exists()).toBe(false)
    // 统计口径对齐真实窗口（liveSkillStatsMap 默认近 7 天）：不再照抄 meta.stats 的「全量」
    expect(w.text()).toContain('近 7 天')

    // 模型与路由（2026-10-19 重排：宿主与设计区块原本各渲染一份同配置的可编辑副本，
    // 现由 RuntimeTab 单点承载，卡名从「模型配置」改为「模型与路由」）
    expect(w.text()).toContain('模型与路由')
    /* 2026-11-10 用户「模型与路由也重新设计一下」：卡头「覆盖平台默认」开关与
       那行黄字说明撤除——卡面陈述当前模型与参数，改值走「配置」。
       「平台默认」这类机制词不再出现在这一屏（承接列表页同一口径）。 */
    expect(w.text()).not.toContain('覆盖平台默认')
    expect(w.text()).not.toContain('平台默认')
    expect(w.find('.sdp-head__act').exists()).toBe(true)
    // 2026-10-28：保存与「恢复默认」都收进配置弹层；卡面只有摘要 + 配置入口
    expect(w.findAll('.sdp-card__save').length).toBe(0)
    expect(w.find('.sdp-live').exists()).toBe(true)
    expect(w.findAll('button').some((b) => b.text() === '配置')).toBe(true)
    // 2026-10-24 用户「生效值没意义，拿掉」：只读摘要删掉，换成「谁压谁」的说明
    expect(w.text()).not.toContain('只读 · 当前实际生效')
    // 2026-11-06 两行摘要：模型 id 的悬停仍是「谁压谁」那套说明
    expect(w.find('.sdp-model').attributes('title') ?? '').toContain('本 Skill 指定')
    // 2026-11-04：模型测试块已从本页撑出去——连通性测试在「模型与接入」页每个模型上都有
    expect(w.text()).not.toContain('开始探测')
    expect(w.find('#sdp-panel-test').exists()).toBe(false)
    // 同题不再出现两遍：页面里「模型与路由」只一处
    expect(w.findAll('.mk-card__title').filter((t) => t.text().includes('模型与路由')).length).toBe(1)
    expect(w.text()).not.toContain('运行时限制')
    // 最近调用（SkillDrawer 概览迁入）：无日志窗口数据 → 明确空态
    expect(w.text()).toContain('最近调用')
    // 2026-10-08 走查 #3：原空态写「日志窗口内无调用」，与同屏近 7 天统计卡（如 27852 次调用）
    // 2026-10-31 O04：列表改服务端自拉（与指标卡同窗口），采样仅作失败兜底。
    expect(w.text()).toContain('近 7 天暂无该 Skill 的调用记录')
    expect(w.text()).not.toContain('与指标卡同窗口')
    // 服务端自拉后空态与指标卡同口径（O04），不再写「统计范围与列表不同」

    w.unmount()
  })

  /* 2026-12-02 用户走查：来源 / 会话 / 模型 / token 原先挤在标题下方，右侧时间贴边，
     2000px 宽屏中间大片空白；现拆成同一条紧凑表格行的独立列。 */
  it('最近调用：来源 / 会话 / 模型 / token 拆成独立列横向摊开', async () => {
    logsMock.mockResolvedValueOnce({
      data: {
        data: {
          logs: [
            {
              id: 'log-1',
              agentId: 'skill:skill-a',
              status: 'success',
              durationMs: 1200,
              createdAt: '2026-12-02T03:04:05Z',
              traceId: 'tr-1',
              sessionId: 'se:2026_abcdef',
              sourceEntry: 'user',
              executionLayer: 'skill',
              model: 'deepseek-v4.1-flash',
              promptTokens: 620,
              completionTokens: 80
            }
          ]
        }
      }
    })
    const w = mountDetail()
    await settle()

    const row = w.find('.skd-call[role="button"]')
    expect(row.exists()).toBe(true)
    expect(row.find('.skd-call__act').text()).toContain('载入试跑')
    expect(row.find('.skd-call__src').text()).toBe('用户端')
    expect(row.find('.skd-call__session').text()).toBe('会话 se:2026_…')
    expect(row.find('.skd-call__model').text()).toBe('deepseek-v4.1-flash')
    expect(row.find('.skd-call__tokens').text()).toBe('↑620 ↓80')
    expect(row.find('.skd-call__time').text()).toBeTruthy()
    expect(row.find('.skd-call__ms').text()).toBe('1.2s')
    w.unmount()
  })

  it('版本与信息：工程信息事实区（真实 meta/overview 字段），仓库/值班/SLO 无源不渲染', async () => {
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[3].trigger('click') // 版本与信息（原「版本」+「工程」）
    await nextTick()

    /* 2026-11-06 整合：宿主的「工程信息」kv 卡与页签内的「基础信息」是同一批事实的两套呈现，
       已合成一套（.mk-facts--rows），只剩页签内这份。 */
    expect(w.text()).toContain('基础信息')
    expect(w.text()).not.toContain('工程信息')
    expect(w.text()).toContain('skill-a')
    expect(w.text()).toContain('教学 Agent')
    // 底层机器标识（Prompt 文件路径 / 哈希 / 生效记录 ID）折进默认收起的开发者抽屉
    expect(w.text()).toContain('开发者底层工程元数据')
    expect(w.text()).toContain('prompts/skill.teaching.md')
    // 依赖与发布：core YAML 无 inputs / 发布流后端无阶段状态 → 空态（依赖 chips 与 feed 不硬造）。
    // 文案 2026-10-04 P3-21（设计评审）人话化：人话领句「该 Skill 未声明…」，schema 细节挪 title
    expect(w.text()).toContain('依赖与发布')
    expect(w.text()).toContain('该 Skill 未声明输入依赖')
    expect(w.text()).toContain('发布链由仓库 / 流水线完成')
    expect(w.text()).not.toContain('代码仓库')
    expect(w.text()).not.toContain('值班')
    expect(w.text()).not.toContain('SLI / SLO')

    w.unmount()
  })

  it('指令与字段：字段流向表为唯一视图；契约编辑已下线', async () => {
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[1].trigger('click') // 指令与字段（原「协议」+「字段路由」）
    await nextTick()

    // 2026-12-01 去编辑化：不再有「流向视图 / 契约编辑」切换，契约编辑区块不挂载
    expect(w.findAll('.mk-seg').some((s) => s.text().includes('流向视图'))).toBe(false)
    expect(w.text()).not.toContain('契约编辑')

    // 只读流向表（角色人话/流向/渲染/属性）
    const rows = w.find('.mk-table').findAll('tbody tr')
    expect(rows.length).toBe(2)
    expect(rows[0].text()).toContain('learner_state')
    expect(rows[0].text()).toContain('必填入参')
    // 2026-12-01：流向列不再复读本阶段 agent（teaching-agent），显示真实下游消费者
    expect(rows[0].text()).toContain('state 阶段')
    expect(rows[0].text()).not.toContain('teaching-agent')
    expect(rows[1].text()).toContain('仅内部')
    // 原型「脱敏」列后端无对应字段：不出现该列
    expect(w.find('.mk-table thead').text()).not.toContain('脱敏')
    // 契约编辑区块不再挂载
    expect(w.find('.sdp-routing').exists()).toBe(false)

    w.unmount()
  })

  /* 2026-12-02 用户走查：profile-learning-predict 的「字段流向 0 行」不是加载失败——
     它登记在阶段里，但编排文件没有为它声明产出行（服务层直接调用）。空态要说清原因。 */
  it('字段流向 0 行：已归属阶段但无编排产出 → 解释为服务层直接调用', async () => {
    routingsMock.mockResolvedValueOnce({
      data: {
        data: {
          skillId: 'skill-a',
          stage: 'profile',
          agentId: 'profile-agent',
          routings: [],
          fields: [],
          promptRoleMeta: [],
          core: { exists: true, fields: [], sync: null }
        }
      }
    })
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[1].trigger('click') // 指令与字段
    await nextTick()

    /* 2026-12-05：0 行时整张「字段流向」卡不再渲染（原先是整张空卡占版面），
       归因收成契约区末尾一句灰字。 */
    const note = w.find('.sdp-pw__note')
    expect(note.exists(), '字段流向 0 行应给出归因说明').toBe(true)
    expect(note.text()).toContain('登记在 profile 阶段')
    expect(note.text()).toContain('服务层直接调用')
    expect(note.text()).not.toContain('暂无产出行')
    // 空卡片本身不出（没有表头、没有「0 行」卡头）
    expect(w.find('.mk-table').exists()).toBe(false)
    expect(w.text()).not.toContain('字段流向')
    w.unmount()
  })

  /* 2026-12-05 用户「46 个字段全量摊开在页底，把整页拉回彩标墙」：
     默认只铺 8 行 + 一颗跳「字段流转」专页的出口；角色/可见/属性降成中性软标。 */
  it('字段流向：多字段默认 8 行 + 可展开 + 跳「字段流转」专页', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      id: `r${i}`,
      agentId: 'skill:skill-a',
      fieldId: `field_${i}`,
      render: 'visible',
      handoff: [],
      internal: false,
      accumulate: false
    }))
    routingsMock.mockResolvedValueOnce({
      data: {
        data: {
          skillId: 'skill-a',
          stage: 'goal',
          agentId: 'goal-agent',
          routings: many,
          fields: many.map((r, i) => ({ fieldId: r.fieldId, promptRole: 'soft-info', valueType: 'string', description: `说明 ${i}` })),
          promptRoleMeta: [{ id: 'soft-info', label: '软性输入' }],
          core: { exists: true, fields: [], sync: null }
        }
      }
    })
    subPage.value = { view: 'skill', id: 'skill-a' }
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/admin/:page?', component: { template: '<div />' } }
      ]
    })
    await router.push('/admin/skills')
    await router.isReady()
    const w = mount(SkillDetail, { global: { plugins: [router] } })
    await settle()
    await w.findAll('.mk-subtab')[1].trigger('click')
    await nextTick()

    expect(w.find('.mk-table').findAll('tbody tr')).toHaveLength(8)
    const more = w.findAll('button').find((b) => b.text().includes('展开其余 4 行'))
    expect(more, '超过 8 行应给展开出口').toBeTruthy()
    await more!.trigger('click')
    await nextTick()
    expect(w.find('.mk-table').findAll('tbody tr')).toHaveLength(12)

    // 跳专页：带 stage / tab=routing / skill，落地即可按本 Skill 收窄
    const jump = w.findAll('button').find((b) => b.text().includes('在「字段流转」中查看全部 12 项'))
    expect(jump, '应有跳字段流转专页的出口').toBeTruthy()
    await jump!.trigger('click')
    await settle()
    expect(router.currentRoute.value.path).toBe('/admin/orchestrator')
    expect(router.currentRoute.value.query).toMatchObject({ stage: 'goal', tab: 'routing', routingSkill: 'skill:skill-a' })
    w.unmount()
  })

  it('字段流向：角色/可见/属性一律中性软标（不再红蓝紫绿实心胶囊）', async () => {
    routingsMock.mockResolvedValueOnce({
      data: {
        data: {
          skillId: 'skill-a',
          stage: 'goal',
          agentId: 'goal-agent',
          routings: [{ id: 'r1', agentId: 'skill:skill-a', fieldId: 'replyText', render: 'visible', handoff: [], internal: true, accumulate: false }],
          fields: [{ fieldId: 'replyText', promptRole: 'public-reply', valueType: 'string', description: '对外回复' }],
          promptRoleMeta: [{ id: 'public-reply', label: '对外回复' }],
          core: { exists: true, fields: [], sync: null }
        }
      }
    })
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[1].trigger('click')
    await nextTick()
    const badges = w.find('.mk-table').findAll('tbody .mk-badge')
    expect(badges.length).toBeGreaterThan(0)
    expect(badges.every((b) => b.classes().includes('mk-badge--muted'))).toBe(true)
    w.unmount()
  })

  /* 2026-12-01：整列没有真实去向时，「流向」不再退化成 —；按可见性/内部属性收成
     「仅内部 / 直接交付」。渲染全隐藏仍只在卡头说一次。 */
  it('字段流向表：去向收敛为「仅内部」；渲染全隐藏只在卡头说一次', async () => {
    routingsMock.mockResolvedValueOnce({
      data: {
        data: {
          skillId: 'skill-a',
          stage: 'teaching',
          agentId: 'teaching-agent',
          routings: [
            { agentId: 'teaching-agent', fieldId: 'conceptLedger', render: 'hidden', handoff: [], internal: false, accumulate: false, notes: '概念账本' },
            { agentId: 'teaching-agent', fieldId: 'knowledgeStateSummary', render: 'hidden', handoff: [], internal: false, accumulate: false, notes: '知识状态摘要' }
          ],
          fields: [
            { fieldId: 'conceptLedger', promptRole: 'proposal-output', valueType: 'object', description: '概念账本' },
            { fieldId: 'knowledgeStateSummary', promptRole: 'proposal-output', valueType: 'string', description: '知识状态摘要' }
          ],
          promptRoleMeta: [{ id: 'proposal-output', label: '派生展示' }],
          core: { exists: true, fields: [], sync: null }
        }
      }
    })
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[1].trigger('click')
    await nextTick()

    const table = w.find('.mk-table')
    const heads = table.findAll('thead th').map((t) => t.text())
    expect(heads).toEqual(['字段', '角色', '说明', '流向'])
    expect(table.findAll('tbody tr').every((r) => r.text().includes('仅内部'))).toBe(true)
    // 卡头一句替代 2 行「隐藏」徽章；文案明确「列已省略」，避免读者以为列丢了
    expect(w.text()).toContain('渲染全部隐藏（列已省略）')
    const hiddenHint = w.findAll('.mk-card__meta').find((m) => m.text().includes('渲染全部隐藏'))
    expect(hiddenHint!.attributes('title')).toContain('省略「渲染」列')
    expect(table.text()).not.toContain('隐藏')
    w.unmount()
  })

  it('字段流向表：有真实流向 / 属性时列仍在（不误伤有信息的表）', async () => {
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[1].trigger('click')
    await nextTick()

    const heads = w.find('.mk-table').findAll('thead th').map((t) => t.text())
    expect(heads).toContain('流向')
    expect(heads).toContain('渲染')
    expect(heads).toContain('内部 / 累积')
    w.unmount()
  })

  it('试跑失败：错误原因可读 + 重试入口；重试按同一载荷再跑一次', async () => {
    testSkillMock.mockRejectedValueOnce(new Error('upstream boom'))
    testSkillMock.mockResolvedValueOnce({
      data: { data: { success: true, duration: 12, cached: false, output: { ok: true } } }
    })
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[2].trigger('click')
    await nextTick()

    const runBtn = w.findAll('button').find((b) => b.text().includes('开始试跑'))!
    await runBtn.trigger('click')
    await settle()
    const alert = w.find('.mk-alert')
    expect(alert.exists()).toBe(true)
    expect(alert.text()).toContain('试跑失败')
    const retry = alert.findAll('button').find((b) => b.text() === '重试')
    expect(retry, '失败态应有重试入口').toBeTruthy()

    await retry!.trigger('click')
    await settle()
    expect(testSkillMock).toHaveBeenCalledTimes(2)
    expect(w.find('.sdp-output').text()).toContain('ok')
    w.unmount()
  })

  /* 2026-11-11 第二轮（可用性）：排查「这个 Skill 最近为什么失败」最常用的一跳。
     最近调用列表只到单条 Trace，卡头补「查执行日志」→ 按该 Skill 过滤的全部调用；
     复用 ExecLogs 的 URL 契约（?agent=，AdminConsole 由 intent 落 URL），不改后端。 */
  it('最近调用卡头 → 执行日志：带该 Skill 的 agent 过滤（全部状态，近 7 天）', async () => {
    intent.scene = ''
    intent.agentFilter = ''
    intent.statusFilter = ''
    const w = mountDetail()
    await settle()

    const btn = w.findAll('button').find((b) => b.text() === '查执行日志')
    expect(btn, '运行时页签应有「查执行日志」入口').toBeTruthy()
    await btn!.trigger('click')

    expect(intent.scene).toBe('execution-logs')
    expect(intent.agentFilter).toBe('skill-a')
    // 这个入口看全部调用；失败筛选入口仍是 hero 健康徽标（investigateAgent 默认 status=err）
    expect(intent.statusFilter).toBe('')
    expect(intent.timeRange).toBe('week')
    w.unmount()
    intent.scene = ''
    intent.agentFilter = ''
  })

  it('hero 失败徽标 → 执行日志失败筛选：任何页签都一跳（不再先切运行概览）', async () => {
    liveSkillStatsMap.value = { 'skill-a': { calls: 100, errors: 5, avgMs: 2200, lastAt: '刚刚' } }
    intent.scene = ''
    intent.agentFilter = ''
    intent.statusFilter = ''
    const w = mountDetail()
    await settle()
    // 切到非运行页签，确认徽标仍直接进日志
    await w.findAll('.mk-subtab')[1].trigger('click')
    await nextTick()

    const badge = w.find('.skd-badge-btn')
    expect(badge.exists(), '有失败时健康徽标应可点').toBe(true)
    await badge.trigger('click')
    expect(intent.scene).toBe('execution-logs')
    expect(intent.agentFilter).toBe('skill-a')
    expect(intent.statusFilter).toBe('err')
    w.unmount()
    intent.scene = ''
    intent.agentFilter = ''
    intent.statusFilter = ''
  })

  /* 2026-12-01 去编辑化：Prompt 弹层是只读检视，不再产生「未保存改动」离开确认。 */
  it('Prompt 弹层只读：不产生未保存改动的离开确认', async () => {
    confirmState.open = false
    confirmState.busy = false
    confirmState.busyMode = false
    confirmState.resolve = null
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[1].trigger('click')
    await nextTick()
    await w.findAll('.sdp-src__meta .mk-link')[0].trigger('click')
    await nextTick()

    const ta = document.querySelector('.mk-modal textarea') as HTMLTextAreaElement
    expect(ta).toBeTruthy()
    expect(ta.readOnly).toBe(true)

    // 关浏览器不应被拦（只读，无 dirty）
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(false)

    closeSubPage()
    await settle()
    expect(confirmState.open).toBe(false)
    w.unmount()
    intent.scene = ''
    intent.agentFilter = ''
  })

  it('Esc 关详情页（弹层未开时）：subPage 清空回列表', async () => {
    const w = mountDetail()
    await settle()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(subPage.value).toBeNull()
    w.unmount()
  })

  it('未找到：live 档案与 meta 双源都拿不到 → 明确空态 + 返回列表', async () => {
    liveSkillProfiles.value = []
    metaMock.mockRejectedValueOnce(new Error('gone'))
    subPage.value = { view: 'skill', id: 'ghost-skill' }
    const w = mount(SkillDetail)
    await settle()

    expect(w.find('.mk-empty').exists()).toBe(true)
    expect(w.text()).toContain('未找到该 Skill')
    expect(w.text()).toContain('ghost-skill')

    await w.find('.mk-empty__action').trigger('click')
    expect(subPage.value).toBeNull()
    w.unmount()
  })

  it('输出契约：递归渲染 properties 子字段、enumValues 枚举标签，并支持按当前 YAML 编译切换线上生效版', async () => {
    coreMock.mockResolvedValueOnce({
      data: {
        raw: 'skillId: skill-a\n',
        compiledBody: '## 身份\nYAML COMPILED BODY',
        core: {
          skillId: 'skill-a',
          inputs: [],
          fields: [
            {
              name: 'understanding',
              type: 'object',
              desc: '对学习者的结构化理解',
              properties: [
                {
                  name: 'pain_points',
                  type: 'string[]',
                  desc: '当前主要卡点'
                },
                {
                  name: 'urgency',
                  type: 'string',
                  desc: '紧迫程度',
                  enumValues: ['low', 'medium', 'high']
                }
              ]
            }
          ]
        }
      }
    })
    const w = mountDetail()
    await settle()
    await w.findAll('.mk-subtab')[1].trigger('click')
    await nextTick()

    const bloc = w.findAll('.skd-bloc')[0]
    const outIo = bloc.findAll('.sdp-io')[1]
    expect(outIo.find('.sdp-io__count').text()).toBe('1 顶层 · 2 子字段')

    const rows = outIo.findAll('tbody tr')
    expect(rows.length).toBe(3)
    expect(rows[0].text()).toContain('understanding')
    expect(rows[0].text()).toContain('2 项')
    expect(rows[1].classes()).toContain('sdp-tbl__row--nested')
    expect(rows[1].text()).toContain('pain_points')
    expect(rows[2].text()).toContain('urgency')
    expect(rows[2].text()).toContain('枚举 3')
    expect(rows[2].findAll('.sdp-enum-chip').map((c) => c.text())).toEqual(['low', 'medium', 'high'])

    // 折叠子字段 → 仅剩 1 行；再展开 → 恢复 3 行
    await outIo.find('.sdp-io__toggle').trigger('click')
    await nextTick()
    expect(outIo.findAll('tbody tr').length).toBe(1)
    expect(outIo.find('.sdp-io__toggle').text()).toBe('展开子字段')
    await outIo.find('.sdp-io__toggle').trigger('click')
    await nextTick()
    expect(outIo.findAll('tbody tr').length).toBe(3)

    // 源码卡默认展示按当前 YAML 编译的结果，并可切换查看线上生效版
    expect(bloc.find('.sdp-pw__pre').text()).toContain('YAML COMPILED BODY')
    expect(bloc.find('.sdp-src__meta').text()).toContain('按当前 YAML 编译 · 与线上生效不同')
    const toggleBtn = bloc.findAll('.sdp-src__actions .mk-link').find((b) => b.text() === '看线上生效版')!
    await toggleBtn.trigger('click')
    await nextTick()
    expect(bloc.find('.sdp-pw__pre').text()).toContain('SYSTEM PROMPT BODY')

    w.unmount()
  })
})
