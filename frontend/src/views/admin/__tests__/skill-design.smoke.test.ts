/**
 * Skill 详情页·设计能力平铺冒烟（2026-10-15：独立设计页退役，内容就地铺进 SkillDetail）：
 * 1. 双层 tab 压平：6 个单层顶层 tab（运行时/协议/试跑/版本/工程/字段路由），
 *    协议 tab 内不再有「版本历史 / 字段血缘」pill，编译预览直接内嵌
 * 2. 版本单入口：核心文件版本 + Prompt 版本 都挂在顶层「版本」tab
 * 3. 字段血缘并入「字段路由」tab（折叠块懒加载）
 * 4. 发布链 3 步：保存并编译 → 发布 →（409 SEMANTIC_UNCERTAIN）强制发布；
 *    不再有独立「编译预览」步骤
 * 说明：本文件所有断言都跑在**平铺后的 SkillDetail 页**上——挂载 SkillDetail（view=skill），
 *      切换到目标页签后断言设计页子区块（.sdp-*）已就地渲染。脏态守卫也迁进 SkillDetail。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import { nextTick } from 'vue';
import SkillDetail from '../SkillDetail.vue';
import { coreEditorState } from '../skill-design/sdp-shared';
import { intent, subPage } from '../store';
import { confirmState } from '../useConfirm';

const { apiMocks } = vi.hoisted(() => {
  const fn = (val?: unknown) => vi.fn(async () => (val === undefined ? { data: {} } : val));
  const publishCore = vi.fn(async () => ({
    data: { agentId: 'skill:test-skill', version: 3, coreHash: 'hash-abcdef-123456' }
  }));
  const saveCoreForm = fn({ data: { classification: { level: 'safe', messages: [] }, inputWarnings: [] } });
  const compileCore = fn({
    data: {
      gates: { structure: [], fieldFreeze: [], semantic: { verdict: 'pass' }, semanticDecision: 'pass', inputHandoff: [] },
      prompt: 'compiled prompt body',
      coreHash: 'hash-abcdef',
      coreVersion: 1
    }
  });
  /** 批 1 只读能力并入的断言目标：模型测试 / 试跑 / core 投影（均需可控返回）。
      平铺后 SkillDetail 自身也调 getCore（回合状态机/终止条件投影）+ ProtocolTab 也调，
      故用**常量函数**（defaultCore）复位，用例要用不同 core 形状时改 mockImplementation；
      mockImplementationOnce 会因两处调用顺序不定而错配。 */
  const defaultCore = () => ({
    data: {
      raw: 'identity: test\nfields: []\n',
      diagnostics: [],
      core: {
        identity: 'test',
        channels: ['dialogue'],
        stateAdvance: false,
        deltaOutput: false,
        outputMedia: 'json',
        inputs: [
          { ref: 'skill:path-planning.milestones' },
          { ref: 'sandbox:teaching.pool' },
          { ref: 'sandbox:teaching.extra' },
          { ref: 'user:latestMessage' }
        ],
        rules: [],
        constraints: [],
        fields: [],
        params: { temperature: 0.5, maxTokens: 8000, failurePolicy: 'retry' }
      }
    }
  });
  const getCore = vi.fn(async (): Promise<{ data: Record<string, unknown> }> => defaultCore());
  const modelProbe = vi.fn(async () => ({
    data: {
      data: {
        durationMs: 1234,
        ttftContentMs: 210,
        jsonOk: 'ok',
        contentChars: 42,
        completionTokens: 7,
        finish: 'stop',
        contentPreview: '{"ok":true}',
        resolved: { model: 'gpt-4o-mini', thinkingMode: 'enabled', reasoningEffort: 'high' }
      }
    }
  }));
  const testSkill = vi.fn(async () => ({
    data: { data: { success: true, duration: 912, output: '预览输出', steps: [{ name: '解析输入', ms: 12 }, { name: '调用模型', ms: 900, ok: false }] } }
  }));
  return {
    apiMocks: { publishCore, saveCoreForm, compileCore, getCore, defaultCore, modelProbe, testSkill }
  };
});

function apiObject(custom?: Record<string, unknown>): Record<string, unknown> {
  return new Proxy(custom || ({} as Record<string, unknown>), {
    get: (_t, prop) => {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      if (custom && prop in custom) return (custom as Record<string, unknown>)[prop];
      return vi.fn(async () => ({ data: {} }));
    }
  });
}

const overviewItem = {
  agentId: 'skill:test-skill',
  kind: 'skill',
  displayName: '测试 Skill',
  health: 'good',
  file: { path: 'prompts/skill.test-skill.md', hash: 'file-hash-01' },
  db: { id: 'db-1', version: 2, useCount: 5, model: 'gpt-4o', publishedAt: '2026-08-01T00:00:00Z' },
  drift: 'in-sync'
};

vi.mock('@/api/adminApi', () => ({
  adminAuthApi: apiObject(),
  adminSkillsApi: apiObject({
    getSkillModelConfig: vi.fn(async () => ({
      data: {
        data: {
          enabled: true,
          tier: 'chat',
          model: 'gpt-4o-mini',
          thinkingMode: 'default',
          reasoningEffort: 'default',
          requestTimeoutMs: 30000,
          // 生成参数来源词：后端给的是枚举码（active-prompt 等），页面须人话化（callParamSourceLabel）
          generationParams: {
            model: 'gpt-4o-mini',
            temperature: 0.4,
            topP: null,
            maxTokens: 32000,
            sources: { model: 'route-fallback', temperature: 'active-prompt', topP: 'none', maxTokens: 'active-prompt' }
          }
        }
      }
    })),
    modelProbe: apiMocks.modelProbe,
    testSkill: apiMocks.testSkill
  }),
  adminMcpApi: apiObject(),
  adminGlossaryApi: apiObject(),
  adminAnnouncementsApi: apiObject(),
  adminPlatformSettingsApi: apiObject(),
  adminAuditApi: apiObject(),
  adminFieldRoutingsApi: apiObject({
    getSkillRoutings: vi.fn(async () => ({
      data: {
        data: {
          stage: 'teaching',
          agentId: 'skill:test-skill',
          routings: [],
          fields: [
            { fieldId: 'learnerMessage', promptRole: 'hard-required', valueType: 'string', description: '学习者本轮消息' },
            { fieldId: 'replyText', promptRole: 'public-reply', valueType: 'string', description: '对外回复文本' }
          ],
          promptRoleMeta: [
            { id: 'hard-required', label: '必填输入' },
            { id: 'public-reply', label: '对外回复' }
          ],
          core: { fields: [], sync: null }
        }
      }
    }))
  }),
  adminPromptWorkbenchApi: apiObject({
    getCore: apiMocks.getCore,
    saveCoreForm: apiMocks.saveCoreForm,
    compileCore: apiMocks.compileCore,
    publishCore: apiMocks.publishCore,
    getCoreVersions: vi.fn(async () => ({
      data: {
        versions: [
          { version: 2, status: 'ACTIVE', coreHash: 'hash-2', coreVersion: 2, createdBy: 'ops', publishedAt: '2026-08-01T00:00:00Z', rollbackable: false },
          { version: 1, status: 'HISTORICAL', coreHash: null, coreVersion: null, createdBy: 'ops', publishedAt: '2026-07-01T00:00:00Z', rollbackable: true }
        ]
      }
    })),
    getCoreLineage: vi.fn(async () => ({
      data: { lineage: [{ field: 'milestones', consumers: ['skill:next-skill'] }] }
    }))
  }),
  adminPromptOpsApi: apiObject({
    getAgentOverview: vi.fn(async () => ({ data: { data: { items: [overviewItem] } } }))
  }),
  adminSkillWorkbenchApi: apiObject({
    getMeta: vi.fn(async () => ({ data: { data: { parentAgent: { id: 'agent-a', name: 'Agent A' }, stats: { totalCalls: 12, successRate: 92, avgDuration: 300 } } } }))
  }),
  adminAgentPromptsApi: apiObject({
    getPromptVersions: vi.fn(async () => ({
      data: {
        data: [
          { id: 'pv-2', version: 2, status: 'ACTIVE', name: 'v2' },
          { id: 'pv-1', version: 1, status: 'HISTORICAL', name: 'v1' }
        ]
      }
    }))
  }),
  adminAgentsApi: apiObject({
    getLogs: vi.fn(async () => ({
      data: {
        data: {
          items: [
            { id: 'log-1', status: 'error', createdAt: new Date().toISOString(), durationMs: 1234, errorMessage: 'upstream 502', traceId: 'trace-abc' }
          ]
        }
      }
    }))
  }),
  adminTeachingSessionsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminDashboardApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminApiConfigApi: apiObject(),
  adminAgentTopologyApi: apiObject(),
  adminApi: apiObject(),
  clearAdminSession: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => true),
  getUserIncludingDeleted: vi.fn(async () => ({ data: {} })),
  getDeletedUsers: vi.fn(async () => ({ data: {} })),
  restoreUser: vi.fn(async () => ({ data: {} }))
}));

async function settle() {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

/** 2026-10-15 设计页平铺：本页 id 取自 store.subPage（view=skill）。
    与其它二级页同源；query 承载页签键 skdTab（与列表 ?tab= 隔离）。 */
async function mountPage(skillId = 'test-skill', query: Record<string, string> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/skills', name: 'AdminConsole', component: { template: '<div />' } }]
  });
  await router.push({ path: '/admin/skills', query });
  await router.isReady();
  subPage.value = { view: 'skill', id: skillId };
  const wrapper = mount(SkillDetail, { global: { plugins: [router] }, attachTo: document.body });
  await settle();
  return { wrapper, router };
}

/** 顶层 tab 导航：走共享 MkSubTabs 原语（role=tablist/tab + aria-selected，原型 .subtab 语义）。
    平铺后 6 页签是 SkillDetail 的 MkSubTabs（不再有设计页外壳的第二条 tab 条）。 */
function tabButtons(wrapper: ReturnType<typeof mount>) {
  return wrapper.findAll('button.mk-subtab');
}

/** 指令与字段页签 2026-12-01 起是只读 Inspector：不再有「编辑」档 / 保存 / 发布。 */

describe('Skill 详情页·设计能力平铺冒烟', () => {
  beforeEach(() => {
    coreEditorState.dirty = false;
    apiMocks.publishCore.mockClear();
    apiMocks.saveCoreForm.mockClear();
    apiMocks.compileCore.mockClear();
    // B17：发布确认走全局单例（本测试只挂页面，Confirm 弹窗由 App.vue 承载）→ 每例复位
    confirmState.open = false;
    confirmState.busy = false;
    confirmState.busyMode = false;
    confirmState.resolve = null;
    document.body.innerHTML = '';
  });

  it('单层 4 tab 导航，无双层 pill', async () => {
    const { wrapper } = await mountPage();
    const pills = tabButtons(wrapper);
    // 详情页默认落「运行概览」（健康+证据先于配置）
    // 2026-11-08 用户「6 个重叠晦涩的页签合并为 4 个」：协议+字段路由 → 指令与字段；版本+工程 → 版本与信息
    expect(pills.map((p) => p.text())).toEqual(['运行概览', '指令与字段', '在线试跑', '版本与信息']);
    // 切到「指令与字段」页签（设计页默认档；平铺后需显式切）
    await pills.find((b) => b.text() === '指令与字段')!.trigger('click');
    await settle();
    // 协议区块（.sdp-pw）内不再有「版本历史 / 字段血缘」子 pill（双层导航已压平）
    expect(wrapper.find('.sdp-pw__pills').exists()).toBe(false);
    const protocolBlock = wrapper.find('.sdp-pw');
    expect(protocolBlock.text()).not.toContain('版本历史');
    expect(protocolBlock.text()).not.toContain('字段血缘');
    // 2026-12-01 去编辑化 + 2026-12-05 合并：源码卡（编译后 Prompt ↔ YAML 源码）承接
    // 只读路径与复制，不再有编辑档 / 保存 / 发布
    expect(protocolBlock.text()).toContain('只读');
    expect(protocolBlock.text()).toContain('复制路径');
    expect(protocolBlock.text()).toContain('prompts/core/test-skill.yaml');
    expect(protocolBlock.text()).toContain('源码');
    expect(protocolBlock.text()).not.toContain('保存并编译');
    expect(protocolBlock.text()).not.toContain('编译预览');
    expect(wrapper.findAll('.mk-seg__item').some((b) => b.text() === '编辑')).toBe(false);
    wrapper.unmount();
  });

  it('版本 tab = 单一入口：只保留在线变体，核心文件 / Prompt 子 Tab 已删除', async () => {
    const { wrapper } = await mountPage();
    await tabButtons(wrapper).find((b) => b.text() === '版本与信息')!.trigger('click');
    await settle();
    /* 2026-12-02 用户走查：核心文件全文与 System Prompt 已在「指令与字段」只读呈现，
       Prompt 版本历史也由核心文件版本覆盖；版本页签只保留在线变体 A/B。 */
    const versionsBloc = wrapper.findAll('.skd-bloc').find((b) => !!b.find('.sdp-vers__body'));
    expect(versionsBloc, '版本页签应已渲染').toBeTruthy();
    expect(versionsBloc!.find('.mk-card__title').text()).toBe('在线版本与变体');
    expect(versionsBloc!.findAll('.mk-seg__item')).toHaveLength(0);
    // 只剩变体段（权重列 + 无基线时的明确空态；建对照臂依赖线上基线，mock 里没有）
    expect(versionsBloc!.text()).toContain('权重');
    expect(versionsBloc!.text()).toContain('该 skill 暂无线上生效版本');
    // H-01：发布已不在「指令与字段」页签，空态不得再指去那里发布。
    expect(versionsBloc!.text()).toContain('发布由仓库 / 流水线完成');
    expect(versionsBloc!.text()).not.toContain('先在「指令与字段」页签发布');
    expect(versionsBloc!.text()).not.toContain('回滚');
    expect(versionsBloc!.text()).not.toContain('对比生效版');
    wrapper.unmount();
  });

  it('字段路由：只保留只读流向表；契约编辑视图（11 列表 / 图例 / 加字段）已下线', async () => {
    const { wrapper } = await mountPage();
    await tabButtons(wrapper).find((b) => b.text() === '指令与字段')!.trigger('click');
    await settle();
    expect(wrapper.findAll('.mk-seg__item').some((b) => b.text() === '契约编辑')).toBe(false);
    expect(wrapper.find('.sfr').exists()).toBe(false);
    expect(wrapper.find('.sdp-routing__lineage').exists()).toBe(false);
    /* 2026-12-05：0 行时整张「字段流向」卡不再渲染（原先是整张空卡占版面），
       mock 里 routings=[] → 归因收成契约区末尾一句灰字。 */
    expect(wrapper.find('.mk-table').exists()).toBe(false);
    expect(wrapper.find('.sdp-pw__note').text()).toContain('服务层直接调用');
    wrapper.unmount();
  });

  it('核心文件只读预览：不再暴露保存 / 编译 / 发布动作', async () => {
    const { wrapper } = await mountPage();
    await tabButtons(wrapper).find((b) => b.text() === '指令与字段')!.trigger('click');
    await settle();
    expect(wrapper.text()).toContain('prompts/core/test-skill.yaml');
    expect(wrapper.text()).toContain('复制路径');
    expect(wrapper.text()).not.toContain('保存并编译');
    expect(wrapper.findAll('button').some((b) => b.text() === '发布')).toBe(false);
    expect(apiMocks.saveCoreForm).not.toHaveBeenCalled();
    expect(apiMocks.compileCore).not.toHaveBeenCalled();
    expect(apiMocks.publishCore).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('F3 回归：路由离开（卸载）复位 coreEditorState.dirty——重入不产生幽灵未保存确认', async () => {
    const { wrapper } = await mountPage();
    // 模拟协议编辑器存在未保存修改后用户确认离开（组件卸载）
    coreEditorState.dirty = true;
    wrapper.unmount();
    expect(coreEditorState.dirty).toBe(false);
    // 重入：卸载无残留 → anyDirty 从零开始（守卫不会带出上一次的脏标记）
    const { wrapper: reentry } = await mountPage();
    coreEditorState.dirty = true; // 本轮即便置脏，离开语义也由本轮守卫负责
    reentry.unmount();
    expect(coreEditorState.dirty).toBe(false);
  });
});

/**
 * 批 1（A→B 只读能力并入）：把 SkillDetail（二级技能详情页）独有的只读块搬进设计页，
 * 每块一条 B 侧断言 —— 保证搬过来的不是「长得像」而是真读到了数据/真发了请求。
 */
describe('SkillDetail 设计能力平铺：只读区块就地渲染', () => {
  beforeEach(() => {
    coreEditorState.dirty = false;
    // 复位为默认 core 形状（上一例可能用 mockImplementation 换过）
    apiMocks.getCore.mockReset();
    apiMocks.getCore.mockImplementation(async () => apiMocks.defaultCore());
    apiMocks.modelProbe.mockClear();
    apiMocks.testSkill.mockClear();
    confirmState.open = false;
    confirmState.busy = false;
    confirmState.busyMode = false;
    confirmState.resolve = null;
    intent.traceId = '';
    intent.scene = 'overview';
    intent.traceFocus = false;
    document.body.innerHTML = '';
  });

  async function gotoTab(wrapper: ReturnType<typeof mount>, label: string) {
    await tabButtons(wrapper).find((b) => b.text() === label)!.trigger('click');
    await settle();
  }

  it('运行时 tab：卡面只留摘要，详细配置进「配置」弹层', async () => {
    const { wrapper } = await mountPage();
    await gotoTab(wrapper, '运行概览');
    // 2026-10-28 用户「skill 详情的模型也改一下」：卡面先给当前值，表单收进弹层
    /* 2026-11-04 用户「他是在平台配置模型之下的，进行独立的调整」：
       卡面 = 基线（平台默认模型那一行）+ 差异（本 Skill 改过的项）。 */
    /* 2026-11-06 用户「按照系统设置的展开页面，进行新的设计」：
       卡面 = 系统设置里那张模型行的同构（mono id + 能力胶囊 + 行右缘文字动作），
       下面一行是当前参数值（对应系统设置里放测试读数的那个位置）。
       上一版「基线 / 独立调整」两段与那一套样式一并删除。 */
    const live = wrapper.find('.sdp-live');
    expect(live.exists()).toBe(true);
    // 模型行
    const row = live.find('.sdp-modelrow');
    expect(row.exists()).toBe(true);
    expect(row.find('.sdp-model').text()).toContain('gpt-4o-mini');
    // 取值顺序（谁压谁）降成模型 id 的悬停说明，不占一行读数
    expect(row.find('.sdp-model').attributes('title') ?? '').toContain('本 Skill 指定');
    /* 2026-11-10 用户「模型与路由也重新设计一下」：动作收进卡头（.sdp-head__act），
       参数行改成事实格——只列有值的项。 */
    expect(wrapper.find('.sdp-head__act').text()).toBe('配置');
    // 事实格给生效值：mock 里超时由本 Skill 设为 30s，温度取 Prompt 声明值
    const facts = live.find('.sdp-facts').text();
    expect(facts).toContain('思考');
    expect(facts).toContain('超时');
    expect(facts).toContain('30s');
    expect(facts).toContain('温度');
    expect(facts).toContain('0.4');
    // 不再出现「基线 / 独立调整」那套词
    expect(live.text()).not.toContain('基线');
    expect(live.text()).not.toContain('独立调整');
    expect(wrapper.find('.sdp-nav').exists()).toBe(false);

    // 详细分段只在弹层里
    expect(wrapper.find('#sdp-panel-request').exists()).toBe(false);
    const configBtn = wrapper.find('.sdp-pane').findAll('button').find((b) => b.text() === '配置')!;
    await configBtn.trigger('click');
    await settle();
    const modal = document.body.querySelector('.sdp-config-modal') as HTMLElement;
    expect(modal, '配置弹层应已打开').toBeTruthy();
    /* 2026-11-06 用户「什么覆盖默认什么的，没意义」：弹层里每一格就是当前取值本身，
       不写「按 Prompt 声明 / 用平台默认」这类来源说明——值已经在输入框里。
       2026-12-05 走查：中文主标 + 英文键名，aria-label 随之带中文。 */
    const tempInput = modal.querySelector('#sdp-panel-params input[aria-label="温度 temperature"]') as HTMLInputElement;
    expect(tempInput.value).toBe('0.4');
    // Prompt 没声明 topP：输入框留空（placeholder 写「未设置」），不再有只读的来源列
    const topPInput = modal.querySelector('#sdp-panel-params input[aria-label="核采样 topP"]') as HTMLInputElement;
    expect(topPInput.value).toBe('');
    expect(topPInput.placeholder).toBe('未设置');
    const timeoutInput = modal.querySelector('#sdp-panel-request input[aria-label="请求超时毫秒数"]') as HTMLInputElement;
    expect(timeoutInput.value).toBe('30000');
    // 2026-11-09 设计语言收敛：段头不再重复印 T 读数，温度的唯一年出口就是输入框
    expect(modal.querySelector('#sdp-panel-params .sdp-panel__state')).toBeNull();
    expect(modal.textContent ?? '').not.toContain('Prompt 文件声明');
    // 来源词人话化：后端枚举码不得直接露给运营
    expect(wrapper.text()).not.toContain('active-prompt');
    expect(wrapper.text()).not.toContain('route-fallback');
    wrapper.unmount();
  });

  /* 2026-11-04：模型测试（直发上游探测）从 Skill 运行时段撑出去——连通性测试在
     平台「模型与接入」页每个模型上都有，这一页只负责「这个 Skill 改了什么」。 */
  it('运行时 tab：模型测试块已不在本页，也不发探测请求', async () => {
    const { wrapper } = await mountPage();
    await gotoTab(wrapper, '运行概览');
    const pane = wrapper.find('.sdp-pane');
    expect(pane.findAll('button').some((b) => b.text() === '开始探测')).toBe(false);
    expect(pane.find('.sdp-testbar').exists()).toBe(false);
    expect(pane.find('.sdp-probe__grid').exists()).toBe(false);
    expect(apiMocks.modelProbe).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('试跑 tab：执行链路渲染逐步明细（OK/ERR + 步骤名 + ms）', async () => {
    const { wrapper } = await mountPage();
    await gotoTab(wrapper, '在线试跑');
    const steps = wrapper.find('.sdp-steps');
    expect(steps.exists()).toBe(true);
    expect(steps.find('h4').text()).toBe('执行链路');
    const runBtn = wrapper.findAll('button').find((b) => b.text() === '▶ 开始试跑')!;
    await runBtn.trigger('click');
    await settle();
    expect(apiMocks.testSkill).toHaveBeenCalledTimes(1);
    const rows = wrapper.findAll('.sdp-step');
    expect(rows.length).toBe(2);
    expect(rows[0].text()).toContain('OK');
    expect(rows[0].text()).toContain('解析输入');
    expect(rows[0].text()).toContain('12 ms');
    expect(rows[1].text()).toContain('ERR');
    wrapper.unmount();
  });

  /* 2026-11-10 用户「提示词试跑挂在虚拟学习者列表肯定不合适」：入口迁到提示词自己的页面。
     「用人设模拟」只对评测适配器认识的 Skill 开放（后端 runSkillEvalCase 只实现了
     goal-conversation / path-planning），其余 Skill 塞人设也跑不通，不出这一档。 */
  it('试跑 tab：评测适配器认识的 Skill 有「手动输入 / 用人设模拟」两档', async () => {
    const { wrapper } = await mountPage('goal-conversation');
    await gotoTab(wrapper, '在线试跑');
    const modes = wrapper.find('.sdp-pane').findAll('.mk-seg__item').map((b) => b.text());
    expect(modes).toEqual(['手动输入', '用人设模拟']);
    wrapper.unmount();
  });

  it('试跑 tab：其余 Skill 只有手动输入（不出现跑不通的人设档）', async () => {
    const { wrapper } = await mountPage();
    await gotoTab(wrapper, '在线试跑');
    expect(wrapper.find('.sdp-pane').findAll('.mk-seg__item').map((b) => b.text())).not.toContain('用人设模拟');
    wrapper.unmount();
  });

  it('试跑 tab：只负责跑一次——调用历史与生效 Prompt 都不在本页', async () => {
    const { wrapper } = await mountPage();
    await gotoTab(wrapper, '在线试跑');
    /* 2026-11-06 整合：试跑页原来还有「当前生效 Prompt」和自带一份「最近调用」（8 条、带重跑/
       填入试跑），与运行时页签那份是同一批日志的第二份渲染。现在 Prompt 在协议查看态、
       历史在运行时页签，本页只剩输入 + 执行链路 + 输出。 */
    // 只断言试跑页签自己那块（其余页签 v-show 常驻，全文 text() 会带上运行时的「最近调用」）
    const trialBloc = wrapper.findAll('.skd-bloc').find((b) => b.text().includes('开始试跑'));
    expect(trialBloc, '试跑页签应已渲染').toBeTruthy();
    expect(trialBloc!.text()).not.toContain('当前生效 Prompt');
    expect(trialBloc!.text()).not.toContain('最近调用');
    expect(trialBloc!.find('.sdp-log').exists()).toBe(false);
    // 唯一的运行入口仍是 TrialTab 的「运行预览」
    expect(wrapper.findAll('button').filter((b) => b.text() === '▶ 开始试跑').length).toBe(1);
    wrapper.unmount();
  });

  it('协议 tab：不再重复渲染契约与状态机（详情页签顶部已有，2026-10-31 外部评审删底部重复卡）', async () => {
    const { wrapper } = await mountPage();
    await gotoTab(wrapper, '指令与字段');
    // 底部「状态机与终止条件」投影卡已整体删除：同一页头尾各画一遍的第三处残留清零
    expect(wrapper.find('.sdp-proj').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('状态机与终止条件');
    // 2026-12-05：输入/输出契约合进同一张「契约」卡（此前输出只能切 YAML 源码才看得到）；
    // 第二轮把左右并排双栏改成上下两张全宽标准表（.sdp-io 区块 + .sdp-tbl 表格）
    expect(wrapper.findAll('h3').filter((h) => h.text() === '契约').length).toBe(1);
    expect(wrapper.findAll('.sdp-io')).toHaveLength(2);
    expect(wrapper.findAll('.sdp-io__title').map((t) => t.text())).toEqual(['输入契约', '输出契约']);
    wrapper.unmount();
  });

  it('协议 tab：回合状态机/终止条件无声明即空态（不硬造状态）', async () => {
    const { wrapper } = await mountPage();
    await gotoTab(wrapper, '指令与字段');
    /* 2026-12-05：流程从独立卡降为契约卡内的一段（本来也是契约的一部分），
       两边都没声明时只给一行空态。 */
    const flow = wrapper.find('.sdp-flow');
    expect(flow, '契约区应有「流程」段').toBeTruthy();
    expect(flow.text()).toContain('未声明阶段或终止条件（单轮调用）。');
    expect(wrapper.find('.sdp-flowrow').exists()).toBe(false);
    wrapper.unmount();
  });

  it('协议 tab：core 声明了状态机/终止条件就按序列渲染（防御式读取）', async () => {
    // 平铺后 getCore 被本页与 ProtocolTab 两处调用 → 用 mockImplementation（非 Once），afterEach 复位默认
    apiMocks.getCore.mockImplementation(async () => ({
      data: {
        raw: 'identity: test\n',
        diagnostics: [],
        core: {
          identity: 'test',
          channels: ['dialogue'],
          inputs: [],
          rules: [],
          constraints: [],
          fields: [],
          stateMachine: ['idle', 'asking', 'wrapping'],
          termination: ['达成目标', '轮次超限']
        }
      }
    }));
    const { wrapper } = await mountPage();
    await gotoTab(wrapper, '指令与字段');
    // core 声明的状态机与终止条件进契约区「流程」段的两行小签
    const flow = wrapper.find('.sdp-flow');
    expect(flow, '契约区应有「流程」段').toBeTruthy();
    const rows = flow.findAll('.sdp-flowrow')
    expect(rows[0].findAll('.mk-badge').map((b) => b.text())).toEqual(['idle', 'asking', 'wrapping']);
    expect(rows[1].findAll('.mk-badge').map((b) => b.text())).toEqual(['达成目标', '轮次超限']);
    wrapper.unmount();
  });

  it('工程 tab：依赖与发布取 core inputs 的 skill:/sandbox: 引用（全量不截断、去重）', async () => {
    const { wrapper } = await mountPage();
    await gotoTab(wrapper, '版本与信息');
    const deps = wrapper.findAll('.sdp-deps .mk-badge');
    // 2026-12-21：依赖胶囊在 : / . 后插入 U+200B 作为断行点（防 learnerProjection 词中被劈开）；
    // 对账时剥掉不可见断行符，引用本体必须完整。
    const texts = deps.map((d) => d.text().replace(/\u200B/g, ''));
    // 依赖标签取完整 ref（到空白为止）—— 旧正则在首个「.」截断过，此处即回归位
    expect(texts).toContain('skill:path-planning.milestones');
    // #132 回归：同前缀不同后缀的 sandbox 引用不得被截断合并
    expect(texts).toContain('sandbox:teaching.pool');
    expect(texts).toContain('sandbox:teaching.extra');
    // user: 前缀不是依赖（平台注入）→ 不收
    expect(texts.length).toBe(3);
    /* 2026-11-11 时间口径：发布时间统一 YYYY-MM-DD HH:mm，不再出现 zh-CN 的 2026/08/01 08:00:00 */
    expect(wrapper.text()).toContain('发布时间');
    expect(wrapper.text()).not.toMatch(/\d{4}\/\d{1,2}\/\d{1,2}/);
    wrapper.unmount();
  });
});
