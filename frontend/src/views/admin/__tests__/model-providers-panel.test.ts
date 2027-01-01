/**
 * 接入通道面板（ModelProvidersPanel，BYOK 2026-10-18；2026-10-27 收敛为单通道）：
 * 平台通道详情（页签 / 模型表 / 增删改）、后端人话原因可见、只读降级、上游清单登记、
 * 运行面读数（告警）。
 * 2026-11-04 用户「去掉降级这个功能，不要」：备用链 / 冷却读数随降级下线，用例同步收口。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import ModelProvidersPanel from '../ModelProvidersPanel.vue'

const {
  getMock, addModelMock, addModelsMock, updateModelMock, testMock, removeModelMock, getModelRegistryMock, getCoverageMock, getSkillsMock,
  toastSuccessMock, askConfirmMock
} = vi.hoisted(() => ({
  getMock: vi.fn(),
  addModelMock: vi.fn(),
  addModelsMock: vi.fn(),
  updateModelMock: vi.fn(),
  testMock: vi.fn(),
  removeModelMock: vi.fn(),
  getModelRegistryMock: vi.fn(),
  getCoverageMock: vi.fn(),
  getSkillsMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  askConfirmMock: vi.fn(async (_opts: { title?: string; message?: string; confirmText?: string }) => true)
}))

vi.mock('@/utils/toast', () => ({
  toast: { success: toastSuccessMock, error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}))

vi.mock('../useConfirm', () => ({ askConfirm: askConfirmMock }))

vi.mock('@/api/adminApi', () => ({
  adminModelProvidersApi: {
    get: getMock,
    addModel: addModelMock,
    addModels: addModelsMock,
    updateModel: updateModelMock,
    test: testMock,
    removeModel: removeModelMock
  },
  adminApiConfigApi: { getModelRegistry: getModelRegistryMock },
  adminSkillsApi: { getSkillModelCoverage: getCoverageMock, getSkills: getSkillsMock }
}))

interface ProviderSpec {
  id: string
  name: string
  enabled?: boolean
  baseUrl?: string | null
  apiKeyEnv?: string | null
  keyHint?: string | null
  status?: 'ready' | 'unconfigured' | 'inherit' | 'disabled'
  models?: Array<{
    id: string
    tier?: 'chat' | 'reasoning'
    /** 模型级生成默认（④ 的参数摘要读它）：null/缺省 = 不指定，由上游按自身默认处理 */
    defaultThinkingMode?: 'enabled' | 'disabled' | null
    defaultReasoningEffort?: 'low' | 'high' | 'max' | null
    defaultResponseFormat?: 'none' | 'json_object' | null
    pricing?: { inputPer1M?: number; cachedInputPer1M?: number; outputPer1M?: number } | null
  }>
  profileId?: never
}

function providerView(p: ProviderSpec): Record<string, unknown> {
  return {
    id: p.id,
    name: p.name,
    description: null,
    enabled: p.enabled !== false,
    recommended: p.id === 'platform',
    endpointSource: p.baseUrl ? 'own' : 'inherit',
    baseUrl: p.baseUrl ?? null,
    apiKeyEnv: p.apiKeyEnv ?? null,
    keySource: p.keyHint ? 'db' : 'none',
    keyHint: p.keyHint ?? null,
    status: p.status ?? (p.baseUrl ? (p.keyHint ? 'ready' : 'unconfigured') : 'inherit'),
    models: (p.models ?? []).map((m) => ({
      id: m.id,
      label: m.id,
      tier: m.tier ?? 'chat',
      supportsThinking: false,
      reasoningEfforts: [],
      maxOutputTokens: null,
      defaultMaxTokens: null,
      reasoningReserveTokens: null,
      maxParallelRequests: null,
      defaultThinkingMode: m.defaultThinkingMode ?? null,
      defaultReasoningEffort: m.defaultReasoningEffort ?? null,
      defaultResponseFormat: m.defaultResponseFormat ?? null,
      pricing: m.pricing ?? null,
      description: null
    }))
  }
}

let view: { registry: Record<string, unknown>; providers: Array<Record<string, unknown>> }

function seedView(extra?: Partial<{ readOnly: boolean; providers: Array<Record<string, unknown>> }>): void {
  view = {
    registry: {
      path: 'backend/config/llm-providers.json',
      source: 'file',
      mtimeMs: 1,
      lastError: null,
      readOnly: extra?.readOnly ?? false
    },
    providers: extra?.providers ?? [
      providerView({ id: 'platform', name: '平台', models: [{ id: 'deepseek-v4-flash' }, { id: 'agnes-3.0-flash' }] }),
      providerView({ id: 'acme-gateway', name: 'Acme 网关', baseUrl: 'https://gw.acme.com/v1', apiKeyEnv: 'PROVIDER_ACME_GATEWAY_API_KEY', keyHint: '····9xQv', models: [{ id: 'acme-chat' }, { id: 'acme-chat-2' }] })
    ]
  }
  getMock.mockResolvedValue({ data: { data: view } })
}

/** 对话模型行（列表行，不是列头表格） */
function modelRows(wrapper: Awaited<ReturnType<typeof mountPanel>>) {
  return wrapper.findAll('.mpp-model-row')
}

async function mountPanel(props: Record<string, unknown> = {}, slots: Record<string, string> = {}) {
  const wrapper = mount(ModelProvidersPanel, { props, slots, global: { stubs: { teleport: true } } })
  await flushPromises()
  await nextTick()
  return wrapper
}

function btn(wrapper: Awaited<ReturnType<typeof mountPanel>>, text: string) {
  return wrapper.findAll('button').find((b) => b.text().includes(text))
}

/** 面板用 v-show 切页签；未挂载到 document 时 isVisible() 读不到内联 display，直接看 style */
function shown(wrapper: Awaited<ReturnType<typeof mountPanel>>, selector: string): boolean {
  return !(wrapper.find(selector).attributes('style') || '').includes('display: none')
}

describe('ModelProvidersPanel', () => {
  beforeEach(() => {
    getMock.mockReset()
    addModelMock.mockReset()
    addModelsMock.mockReset()
    updateModelMock.mockReset()
    testMock.mockReset()
    removeModelMock.mockReset()
    askConfirmMock.mockReset()
    askConfirmMock.mockResolvedValue(true)
    toastSuccessMock.mockReset()
    getModelRegistryMock.mockReset()
    getModelRegistryMock.mockResolvedValue({ data: { data: { models: [], warnings: [] } } })
    getCoverageMock.mockReset()
    getCoverageMock.mockResolvedValue({
      data: {
        data: {
          skills: [
            { skillId: 'skill-a', effectiveModel: 'deepseek-v4-flash', inherited: true },
            { skillId: 'skill-b', effectiveModel: 'platform/deepseek-v4-flash', inherited: true },
            { skillId: 'skill-c', effectiveModel: 'agnes-3.0-flash', inherited: false }
          ]
        }
      }
    })
    getSkillsMock.mockReset()
    getSkillsMock.mockResolvedValue({
      data: { data: [{ name: 'skill-a' }, { name: 'skill-b' }, { name: 'skill-c' }] }
    })
    seedView()
  })

  it('单通道详情（2026-11-11 路径 A）：没有供应商条，直接呈现平台通道', async () => {
    const w = await mountPanel()
    // 2026-10-27 撤掉的是「平台提供 / 自行接入」分组左栏；2026-11-11 连供应商切换条一起撤掉
    expect(w.find('.mpp-list').exists()).toBe(false)
    expect(w.find('.mpp-item').exists()).toBe(false)
    expect(w.find('.mpp-prov').exists()).toBe(false)
    expect(w.text()).not.toContain('添加供应商')
    expect(w.text()).not.toContain('供应商设置')
    // 自建通道仍在注册表里，但这一页不再提供它的入口
    expect(w.text()).not.toContain('Acme 网关')
    // 也不再有一行「地址与密钥沿用…」的补丁式说明（连接只在页顶服务连接卡）
    expect(w.find('.mpp-provmeta').exists()).toBe(false)
    expect(w.text()).not.toContain('沿用「服务连接」')
    // 降噪：卡头只留标题，不再堆砌 LLM / 数量徽章
    expect(w.find('.mk-card__head').text()).toContain('教学对话模型')
    expect(w.find('.mk-card__head').find('.mpp-type').exists()).toBe(false)
    expect(w.find('.mk-card__head').text()).not.toContain('一条通道 =')
    expect(w.find('.mpp-channel').exists()).toBe(false)
    /* 2026-11-05 用户「连接设置和添加模型合并到一起吧，只保留添加模型」：
       卡头右组只剩「＋ 添加模型」——连接（地址 / 密钥 / 重试 / 重置）搬进了弹窗，
       所以卡面既没有连接槽，也没有「连接设置」按钮。 */
    expect(w.findAll('.mpp-step, .mpp-step__no, .mpp-step__head')).toHaveLength(0)
    expect(w.find('.mpp-body > .mpp-side').exists()).toBe(false)
    expect(w.find('#mpp-platform-panel-conn').exists()).toBe(false)
    expect(w.findAll('.mpp .ac-conn-open')).toHaveLength(0)
    expect(w.find('#mpp-platform-panel-models.mpp-models').exists()).toBe(true)
    expect(w.find('#mpp-platform-panel-models.mpp-models').classes()).not.toContain('mpp-side')
    // 独立的「上游清单 + 重新获取」已撤（2026-11-04 用户「多此一举」），
    // 拉清单是「添加模型」自身的第一步，不另起第二条路
    expect(w.find('.mpp-upstream').exists()).toBe(false)
    expect(w.text()).not.toContain('上游清单')
    expect(w.find('.mpp-toolbar__meta').exists()).toBe(false)
    // 2026-11-04 用户「这个彻底不要」：模型区不再有工具栏行
    expect(w.find('.mpp-toolbar').exists()).toBe(false)
    expect(w.find('.mpp-models__count').exists()).toBe(false)
    expect(w.findAll('.mpp-model-row')).toHaveLength(2)
    /* 2026-12-09 用户「新增一个模型还是比较麻烦」：手动录入从清单弹窗底栏提到了卡头，
       与「添加对话模型」并列——上游没这个模型时不再需要「先开列表再找出口」两步。
       两个入口职责不同：主按钮 = 拉清单勾选，次按钮 = 直接填 ID。 */
    expect(w.findAll('.mpp-add')).toHaveLength(1)
    expect(w.find('.mpp-add').text()).toBe('＋ 从上游添加')
    expect(w.find('.mpp-manual').text()).toBe('手动填写 ID')
  })

  it('「＋ 添加模型」是唯一入口：开弹窗并请宿主向上游重拉', async () => {
    const w = await mountPanel({ upstream: ['deepseek-v4-flash', 'mystery-1'] })
    const addBtn = w.find('.mpp-add')
    await addBtn.trigger('click')
    await nextTick()
    // 弹窗（连接 + 清单）就在这一处打开；清单由宿主拉（它持有地址与密钥并负责落盘连接）
    expect(w.find('.pmd').exists()).toBe(true)
    expect(w.emitted('fetchUpstream')).toHaveLength(1)
  })

  it('模型为空时给下一步：平台通道直接开添加弹窗，不铺一张空表', async () => {
    seedView({ providers: [providerView({ id: 'platform', name: '平台', models: [] })] })
    const w = await mountPanel()
    const setup = w.find('.mpp-setup')
    expect(setup.exists()).toBe(true)
    expect(setup.text()).toContain('还没有挂载模型')
    // 2026-12-09 文案降噪：不再复述「点这里向上游拉取清单」的交互说明，
    // 只留弹窗底部手动录入这一条按钮说不出的信息
    expect(setup.text()).toContain('手动录入在弹窗底部')
    // 2026-10-28 对话模型为空时不铺空列表；向量 / 重排已拆成宿主的独立能力卡
    expect(w.find('.mpp-models__list').exists()).toBe(false)
    expect(w.findAll('.mpp-model-row')).toHaveLength(0)
    await btn(w, '添加模型')!.trigger('click') // 空态卡内的「添加模型」仍保留短文案
    await nextTick()
    // 平台通道的连接在页顶那张服务连接卡里，这里只负责拉清单勾模型
    expect(w.find('.pmd').exists()).toBe(true)
    expect(w.emitted('fetchUpstream')).toHaveLength(1)
  })

  it('本卡只负责对话与推理：模型清单常驻，向量 / 重排已拆到宿主', async () => {
    const w = await mountPanel()
    // 2026-10-27 用户「把 tab 解散了」：没有二级页签，内容全在 DOM 里且都可见
    expect(w.findAll('.mpp-subtabs').length).toBe(0)
    expect(w.find('[role="tab"]').exists()).toBe(false)
    expect(shown(w, '#mpp-platform-panel-models')).toBe(true)
    expect(w.find('#mpp-platform-panel-generation').exists()).toBe(false)
    // 2026-10-28 三卡重构：向量 / 重排不再嵌在对话卡里
    expect(w.find('#mpp-platform-panel-infra').exists()).toBe(false)
    // 2026-11-05 合并弹窗：卡头不再有连接表单，也没有点了几乎不动的「设置」
    expect(w.findAll('.mpp .mk-card__head .mk-btn').some((b) => b.text() === '设置')).toBe(false)
    expect(w.emitted('focus-platform-connection')).toBeUndefined()
  })

  it('对话模型区平铺：不再按用途切小组，能力标签跟在模型 ID 后面', async () => {
    const platform = providerView({ id: 'platform', name: '平台', models: [
      { id: 'chat-plain' },
      { id: 'chat-read' },
      { id: 'think-fast', tier: 'reasoning' }
    ] })
    platform.models = (platform.models as Array<Record<string, unknown>>).map((m) => {
      if (m.id === 'chat-read') return { ...m, vision: true }
      if (m.id === 'think-fast') return { ...m, supportsThinking: true, reasoningEfforts: ['low', 'high'] }
      return m
    })
    seedView({ providers: [platform] })
    const w = await mountPanel()
    // 没有「区名 + 条数」这种列表标题，能力标签直接跟在模型 id 后面
    expect(w.find('.mpp-toolbar').exists()).toBe(false)
    expect(w.findAll('.mpp-group')).toHaveLength(0)

    const rows = modelRows(w)
    expect(rows).toHaveLength(3)
    const caps = (i: number) => rows[i].findAll('.mpp-fn__chip').map((c) => c.text())
    expect(caps(0)).toEqual([])
    expect(caps(1)).toEqual(['视觉'])
    // 强度挡位不再占一格标签（2026-12-09 降噪）：能力列回答「会不会」，挡位是规格，
    // 并回「思考」的 title，槽位与旁边的视觉对齐。
    expect(caps(2)).toEqual(['思考'])
    expect(rows[2].findAll('.mpp-fn__chip')[0].attributes('title')).toContain('可调挡位 low / high')
    // 能力标签有可读文本，不只靠颜色
    expect(rows[1].findAll('.mpp-fn__chip').map((c) => c.text())).toEqual(['视觉'])
  })

  /* 2026-11-04 用户「不要这种文案，上『Avoid unnecessary secondary labels and descriptions.
     Let the layout do the explaining.』」：每行下面的参数摘要整行撤除，行上只有
     id / 默认徽标 / 能力标签 / 动作——参数在「配置」弹层里。 */
  it('模型行只有 id 与能力标签，没有参数摘要这类次级说明行', async () => {
    seedView({
      providers: [providerView({ id: 'platform', name: '平台', models: [
        { id: 'chat-plain' },
        { id: 'think-configured', defaultThinkingMode: 'enabled', defaultReasoningEffort: 'high', pricing: { inputPer1M: 1, outputPer1M: 2 } }
      ] }) ]
    })
    const w = await mountPanel()
    const rows = modelRows(w)
    expect(w.find('.mpp-model-params').exists()).toBe(false)
    expect(w.text()).not.toContain('参数全部跟随默认')
    expect(w.text()).not.toContain('默认输出')
    expect(w.text()).not.toContain('已配单价')
    // 行正文只剩 id（与有能力的模型才有的胶囊）
    expect(rows[0].find('.mpp-model-row__idline').text()).toBe('chat-plain')
    expect(rows[1].find('.mpp-model-row__idline').text()).toContain('think-configured')
  })

  it('只读（配置文件不可写）：写入口全部禁用并给出说明', async () => {
    seedView({ readOnly: true })
    const w = await mountPanel()
    // 只读说明是状态徽章（非按钮）：按钮会让人误以为可点，实际只作说明
    expect(w.find('.mk-badge[title*="只读"]').text()).toBe('只读')
    expect(w.find('button[title*="只读"]').exists()).toBe(false)
    // 2026-11-11 路径 A：这页没有新建供应商入口，只读时也没有需要禁用的供应商动作
    expect(w.text()).not.toContain('添加供应商')
    expect(w.find('.mpp-prov--add').exists()).toBe(false)
    /* 模型行的写入口（设为默认 / 配置 / 删除）一并禁用；「测试」是只读动作，仍可用。
       2026-11-07 用户「设为默认从 ⋯ 里提出来，平铺成 设为默认 / 配置 / 测试 / 删除」：
       四枚都是行内链接，不再有 ⋯ 二级菜单。 */
    const rowBtn = (text: string) => w.findAll('.mpp-rowacts button').find((b) => b.text() === text)!
    expect(rowBtn('配置').attributes('disabled')).toBeDefined()
    expect(rowBtn('测试').attributes('disabled')).toBeUndefined()
    await w.find('.mpp-rowacts .mk-menu__btn').trigger('click')
    await nextTick()
    expect(w.find('.mpp-rowacts .mk-menu__item--danger').attributes('disabled')).toBeDefined()
  })

  it('「确认引入」直接按模型名预判入库：不再有第二层能力弹窗', async () => {
    addModelsMock.mockResolvedValue({ data: { data: {} } })
    const w = await mountPanel({ upstream: ['gpt-4o', 'deepseek-r1'] })
    ;(w.vm as unknown as { openPull: () => void }).openPull()
    await nextTick()
    await w.findAll('.pmd-list .pmd-row input')[0].setValue(true)
    await nextTick()
    await w.findAll('.pmd-list .pmd-row input')[1].setValue(true)
    await nextTick()
    await w.findAll('.pmd .mk-modal__foot .mk-btn--primary')[0].trigger('click')
    await flushPromises()

    /* 2026-11-07 用户「砍掉」：勾完直接入库，一次点击完成引入。
       2026-11-29：前端只上报「推断为真」的能力，false 留给后端只读预设补；
       批量引入仍不自动弹配置，要精修去行内「配置」。 */
    expect(w.find('.mcc').exists(), '二层「确认模型能力」弹窗已下线').toBe(false)
    expect(w.find('.pmd').exists()).toBe(false)
    expect(addModelsMock).toHaveBeenCalledTimes(1)
    const [providerId, models] = addModelsMock.mock.calls[0]
    expect(providerId).toBe('platform')
    expect(models).toEqual([
      { id: 'gpt-4o', vision: true },
      { id: 'deepseek-r1', supportsThinking: true },
    ])
    // 批量引入不自动弹配置弹层：要改能力得自己点该行的「配置」
    expect(w.find('.med-modal').exists()).toBe(false)
    expect(w.findAll('.mpp-rowacts .mk-btn').map((b) => b.text())).toContain('配置')
  })

  it('单选「引入并配置」：先按预设引入，成功后直接打开该模型配置', async () => {
    const next = JSON.parse(JSON.stringify(view)) as typeof view
    const platform = next.providers.find((p) => p.id === 'platform') as { models: Array<Record<string, unknown>> }
    platform.models.push((providerView({ id: 'platform', name: '平台', models: [{ id: 'gpt-4o' }] }).models as Array<Record<string, unknown>>)[0])
    addModelsMock.mockResolvedValue({ data: { data: next } })

    const w = await mountPanel({ upstream: ['gpt-4o'] })
    ;(w.vm as unknown as { openPull: () => void }).openPull()
    await nextTick()
    await w.find('.pmd-list .pmd-row input').setValue(true)
    await nextTick()
    const configure = w.findAll('.pmd-foot button').find((b) => b.text() === '引入并配置')!
    expect(configure, '单选时应有直达配置入口').toBeTruthy()
    await configure.trigger('click')
    await flushPromises()
    await nextTick()

    expect(addModelsMock).toHaveBeenCalledTimes(1)
    expect(w.find('.pmd').exists()).toBe(false)
    expect(w.find('.med-modal').exists()).toBe(true)
    /* 2026-12-09 文案降噪：标题固定为「模型设置」，具体模型改由表单字段承载 */
    expect(w.find('.med-modal .mk-modal__title').text()).toBe('模型设置')
    expect((w.find('.med-modal .med-two input').element as HTMLInputElement).value).toBe('gpt-4o')
  })

  it('模型配置保存后给成功回执（温度/价格等改动不会反映在行文案上）', async () => {
    updateModelMock.mockResolvedValue({ data: { success: true, warnings: [] } })
    const w = await mountPanel()
    const row = modelRows(w)[0]
    await row.findAll('.mpp-rowacts .mk-btn').find((b) => b.text() === '配置')!.trigger('click')
    await nextTick()
    const labelField = w.findAll('.med-modal label').find((l) => l.text().includes('显示名称'))!
    await labelField.find('input').setValue('平台模型 · 保存回执')
    await w.findAll('.med-modal button').find((b) => b.text() === '保存')!.trigger('click')
    await flushPromises()
    expect(updateModelMock).toHaveBeenCalled()
    expect(toastSuccessMock).toHaveBeenCalledWith(expect.stringContaining('配置已保存'))
  })

  it('单模型测试走真实调用，结果回显在该模型行内', async () => {
    const w = await mountPanel()
    testMock.mockResolvedValue({ data: { data: { model: 'deepseek-v4-flash', durationMs: 1234, content: '可以' } } })
    await modelRows(w)[0].findAll('.mpp-rowacts .mk-link').find((b) => b.text() === '测试')!.trigger('click')
    await flushPromises()
    expect(testMock).toHaveBeenCalledWith('platform', { modelId: 'deepseek-v4-flash' })
    const result = w.find('.mk-rowres')
    expect(result.text()).toContain('调用通过')
    expect(result.text()).toContain('1234ms')
    expect(result.attributes('title')).toContain('可以')
  })

  it('主表在模型 ID 旁回显自定义显示名称（忽略与 ID 仅大小写/空格差异的重复名）', async () => {
    const w = await mountPanel()
    // 仅大小写/空格差异的 label 不重复展示；自定义中文别名会在 ID 下方回显
    ;(view.providers[0].models as Array<Record<string, unknown>>)[0].label = 'DeepSeek 教学主力'
    ;(view.providers[0].models as Array<Record<string, unknown>>)[1].label = 'Agnes 3.0 Flash'
    await w.unmount()
    const w2 = await mountPanel()
    expect(modelRows(w2)[0].find('.mpp-model-row__label').text()).toBe('DeepSeek 教学主力')
    expect(modelRows(w2)[1].find('.mpp-model-row__label').exists()).toBe(false)
    w2.unmount()
  })

  it('状态列只标例外：无告警的模型不再写「已挂载」', async () => {
    const w = await mountPanel()
    expect(w.findAll('.mpp-models__head > span').map((s) => s.text())).toEqual(['模型', '能力', '使用范围', '操作'])
    // 例外徽标仍在，只是换了位置（跟着模型 ID）
    expect(w.find('.mpp-model-row__idline .mpp-model-row__status').exists()).toBe(true)
    const rows = modelRows(w)
    /* 2026-11-02：「可用」被读成「连通过了」，改成直说行为的「可调用」；
       2026-11-04 弱化成一枚小圆点；
       2026-11-05 用户「这个小绿点代表什么」：小圆点整枚删除——它无条件渲染，
       每一行都亮着同一枚点，含义退化成「这一行存在」，等于没有信息。
       2026-11-30：无告警的模型不再写「已挂载」——默认态不打标签，状态列只标默认/告警/停用。 */
    expect(rows[0].find('.mpp-dot').exists()).toBe(false)
    expect(rows[1].find('.mpp-dot').exists()).toBe(false)
    expect(rows[1].find('.mpp-model-row__status').text()).not.toContain('已挂载')
    expect(rows[1].text()).not.toContain('可调用')
    expect(rows[1].find('.mk-badge--ok').exists()).toBe(false)
    expect(w.text()).not.toContain('冷却中')
  })

  it('路由使用按模型分默认 / 指定计数，点击下钻到 Skill 目录', async () => {
    const w = await mountPanel()
    const deepseekRow = modelRows(w)[0]
    const usage = deepseekRow.find('.mpp-usage')
    // 夹具里 deepseek 有 2 条继承（其中一条是 platform/ 限定式），agnes 有 1 条显式
    expect(usage.text()).toContain('默认 2')
    expect(usage.text()).not.toContain('指定')
    await usage.trigger('click')
    expect(w.emitted('openSkills')).toEqual([['deepseek-v4-flash']])

    const agnesRow = modelRows(w)[1]
    expect(agnesRow.find('.mpp-usage').text()).toContain('指定 1')
    expect(agnesRow.find('.mpp-usage').text()).not.toContain('默认')
  })

  it('默认与指定同时存在时合并成单行，不把行高撑成两行', async () => {
    getCoverageMock.mockResolvedValue({
      data: {
        data: {
          skills: [
            { skillId: 'skill-a', effectiveModel: 'deepseek-v4-flash', inherited: true },
            { skillId: 'skill-b', effectiveModel: 'deepseek-v4-flash', inherited: false }
          ]
        }
      }
    })
    getSkillsMock.mockResolvedValue({ data: { data: [{ name: 'skill-a' }, { name: 'skill-b' }] } })
    const w = await mountPanel()
    const usage = modelRows(w)[0].find('.mpp-usage')
    expect(usage.text()).toBe('默认 1 · 指定 1')
    expect(usage.findAll('.mpp-usage__line')).toHaveLength(1)
  })

  it('暴露 testModelById 并发出 models-change / test-change 供宿主槽位卡同步', async () => {
    const w = await mountPanel()
    expect(w.emitted('models-change')).toBeTruthy()
    const vm = w.vm as unknown as { testModelById: (id: string) => Promise<{ ok: boolean; latency: string }> }
    const res = await vm.testModelById('deepseek-v4-flash')
    expect(res.ok).toBe(true)
    expect(w.emitted('test-change')).toBeTruthy()
  })

  it('配置告警不只给图标：别名未引用的模型在状态列写明「未被引用」，细节留在 title', async () => {
    getModelRegistryMock.mockResolvedValue({
      data: {
        data: {
          models: [],
          warnings: ['模型「deepseek-v4-flash」未被任何别名引用（只能通过具体 id 使用）。']
        }
      }
    })
    const w = await mountPanel()
    const badge = modelRows(w)[0].find('.mpp-label')
    expect(badge.text()).toContain('未被引用')
    expect(badge.attributes('title')).toContain('未被任何别名引用')
  })

  it('平台通道的拉取结果进浮窗勾选（不在详情里铺清单）', async () => {
    const w = await mountPanel({ upstream: ['deepseek-v4-flash', 'mystery-1', 'mystery-2'] })
    expect(w.find('.mpp-fetch').exists()).toBe(false)
    expect(w.find('.pmd').exists()).toBe(false)
    ;(w.vm as unknown as { openPull: () => void }).openPull()
    await nextTick()
    /* 2026-11-04 用户「不分什么对话非对话，这个页面就是拉取列表测试添加」：
       清单原样列出，可勾的都列出来；
       2026-11-09 用户走查：默认只看「未添加」——已添加的沉到「全部」里并置灰 */
    const rows = w.findAll('.pmd-row')
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.find('.pmd-row__id').text())).toEqual(['mystery-1', 'mystery-2'])
    expect(rows[0].text()).not.toContain('已添加')
    expect(rows[0].find('input').attributes('disabled')).toBeUndefined()

    await w.findAll('.pmd-view .mk-seg__item').find((b) => b.text().startsWith('全部'))!.trigger('click')
    const allRows = w.findAll('.pmd-row')
    expect(allRows.map((r) => r.find('.pmd-row__id').text())).toEqual(['mystery-1', 'mystery-2', 'deepseek-v4-flash'])
    const added = allRows.find((r) => r.text().includes('deepseek-v4-flash'))!
    expect(added.text()).toContain('已添加')
    expect(added.find('input').attributes('disabled')).toBeDefined()
    expect(w.find('.mpp-chip').exists()).toBe(false)
  })

  it('上游清单原样列出：向量 / 图像 / 视频模型不再置灰，也不劝去别的卡', async () => {
    const upstream = ['deepseek-v4-flash', 'BAAI/bge-m3', 'agnes-image-2.5-flash', 'jev-latest', 'agnes-video-2.5']
    const w = await mountPanel({ upstream })
    ;(w.vm as unknown as { openPull: () => void }).openPull()
    await nextTick()
    // 未添加视图：5 个里只有 deepseek-v4-flash 是已挂上的
    const rows = w.findAll('.pmd-row')
    expect(rows).toHaveLength(4)
    expect(w.text()).not.toContain('建议归入')
    expect(w.text()).not.toContain('不在此添加')
    const embedding = rows.find((r) => r.text().includes('BAAI/bge-m3'))!
    expect(embedding.find('input').attributes('disabled')).toBeUndefined()
    const image = rows.find((r) => r.text().includes('agnes-image-2.5-flash'))!
    expect(image.find('input').attributes('disabled')).toBeUndefined()
    const video = rows.find((r) => r.text().includes('agnes-video-2.5'))!
    expect(video.find('input').attributes('disabled')).toBeUndefined()
    expect(w.text()).not.toContain('基础设施配置')
    expect(w.text()).not.toContain('插件配置')
    expect(w.text()).not.toContain('暂未接入')
  })

  /* P0（2026-11-04）：平台默认模型是平台能不能跑起来的前提——没单独指定模型的 Skill
     都走它，缺省时运行时直接抛 AI model is not configured。
     2026-11-04 晚用户「这个彻底不要」：工具栏的「默认：<id>」读数撤除，
     这条事实只由命中行的「默认」徽章承担。 */
  describe('平台默认模型（P0）', () => {
    it('卡头与正文都不复述默认；行内「默认」徽章只在命中的模型行出现', async () => {
      const w = await mountPanel({ defaultModel: 'agnes-3.0-flash' })
      expect(w.find('.mpp-toolbar').exists()).toBe(false)
      expect(w.find('.mpp-models').text()).not.toContain('默认：')
      const rows = modelRows(w)
      const deepseekRow = rows.find((r) => r.text().includes('deepseek-v4-flash'))!
      const agnesRow = rows.find((r) => r.text().includes('agnes-3.0-flash'))!
      expect(deepseekRow.find('.mk-badge--default-soft').exists()).toBe(false)
      expect(agnesRow.find('.mk-badge--default-soft').exists()).toBe(true)
    })

    it('默认缺省时不出现「未设置」读数（该事实由行徽章承担）', async () => {
      const w = await mountPanel()
      expect(w.find('.mpp-toolbar').exists()).toBe(false)
      expect(w.find('.mpp-models').text()).not.toContain('未设置')
      expect(w.findAll('.mk-badge--default-soft')).toHaveLength(0)
    })

    it('默认行不渲染「设为默认」；删除收进 ⋯ 且置灰', async () => {
      const w = await mountPanel({ defaultModel: 'deepseek-v4-flash' })
      const firstRow = modelRows(w)[0]
      const acts = firstRow.findAll('.mpp-rowacts .mk-link, .mpp-rowacts .mk-btn').map((b) => b.text())
      // 已是默认 → 「设为默认」没有可做的事，直接不渲染；删除不再平铺。
      expect(acts).toEqual(['配置', '测试'])
      await firstRow.find('.mk-menu__btn').trigger('click')
      await nextTick()
      const del = firstRow.find('.mk-menu__item--danger')
      expect(del.text()).toBe('删除')
      expect(del.attributes('disabled')).toBeDefined()
      expect(del.attributes('title')).toContain('平台当前默认模型')
      // 面板自身不写注册表文件（默认存 DB，由宿主落盘）
      expect(updateModelMock).not.toHaveBeenCalled()
    })

    it('被注册表文件 defaults 引用的行：删除置灰并点名是哪一处（后端会拒）', async () => {
      getModelRegistryMock.mockResolvedValue({
        data: { data: { models: [], warnings: [], registry: { fileDefaults: { chat: 'deepseek-v4-flash', reasoning: 'deepseek-v4-flash' } } } }
      })
      const w = await mountPanel({ defaultModel: 'agnes-3.0-flash' })
      const fileDefaultRow = modelRows(w).find((r) => r.text().includes('deepseek-v4-flash'))!
      await fileDefaultRow.find('.mk-menu__btn').trigger('click')
      await nextTick()
      const del = fileDefaultRow.find('.mk-menu__item--danger')
      expect(del.attributes('disabled')).toBeDefined()
      expect(del.attributes('title')).toContain('注册表文件里的默认模型')
      // DB 默认那一行同样置灰（2026-12-03 用户拍板：先切默认再删，避免隐式改指）
      const dbDefaultRow = modelRows(w).find((r) => r.text().includes('agnes-3.0-flash'))!
      await dbDefaultRow.find('.mk-menu__btn').trigger('click')
      await nextTick()
      const del2 = dbDefaultRow.find('.mk-menu__item--danger')
      expect(del2.attributes('disabled')).toBeDefined()
      expect(del2.attributes('title')).toContain('平台当前默认模型')
    })

    it('删除非默认模型：确认说明别名只告警、指定它的 Skill 会失败；确认后才调用删除', async () => {
      removeModelMock.mockResolvedValue({ data: { data: { ...view, warnings: [] }, warnings: [] } })
      const w = await mountPanel({ defaultModel: 'deepseek-v4-flash' })
      const row = modelRows(w).find((r) => r.text().includes('agnes-3.0-flash'))!
      await row.find('.mk-menu__btn').trigger('click')
      await nextTick()
      const del = row.find('.mk-menu__item--danger')
      expect(del.attributes('disabled')).toBeUndefined()
      await del.trigger('click')
      await flushPromises()

      expect(askConfirmMock).toHaveBeenCalledTimes(1)
      const opts = askConfirmMock.mock.calls[0][0] as { title: string; message: string; confirmText: string }
      expect(opts.title).toBe('删除模型「agnes-3.0-flash」')
      expect(opts.confirmText).toBe('删除模型')
      expect(opts.message).toContain('不会阻止删除')
      expect(opts.message).toContain('只会告警')
      expect(opts.message).toContain('单独指定它的 Skill 会调用失败')
      expect(removeModelMock).toHaveBeenCalledWith('platform', 'agnes-3.0-flash')
      expect(w.emitted('removeModel')).toEqual([['agnes-3.0-flash']])
    })

    it('非默认行点「设为默认」只发意图（不带档位参数）', async () => {
      const w = await mountPanel({ defaultModel: 'deepseek-v4-flash' })
      const secondRow = modelRows(w)[1]
      // 行内四枚平铺：「设为默认」在第一位，不用先点 ⋯
      const setDefault = secondRow.findAll('.mpp-rowacts .mk-link').find((b) => b.text() === '设为默认')!
      expect(setDefault.attributes('disabled')).toBeUndefined()
      await setDefault.trigger('click')
      await flushPromises()
      expect(w.emitted('setDefault')).toEqual([['agnes-3.0-flash']])
      expect(updateModelMock).not.toHaveBeenCalled()
    })

    it('默认候选 = 本页可见的平台模型（自建通道不在这页出现，也不进候选）', async () => {
      seedView({
        providers: [
          providerView({ id: 'platform', name: '平台', models: [{ id: 'deepseek-v4-flash' }] }),
          providerView({
            id: 'acme-gateway', name: 'Acme 网关', baseUrl: 'https://gw.acme.com/v1',
            apiKeyEnv: 'PROVIDER_ACME_GATEWAY_API_KEY', keyHint: '····9xQv', models: [{ id: 'acme-chat' }]
          })
        ]
      })
      const w = await mountPanel()
      expect(w.emitted('defaultCandidates')?.at(-1)).toEqual([['deepseek-v4-flash']])
    })

    /* SYS-01（2027-01-01；文案去噪后）：DB 默认可能是列表外的字面量（实测 deepseek-v4.1-flash），
       默认仍在生效；页面只留「默认仍在生效 + 继承数量 + 下钻」，口径与操作步骤收进标题悬停。 */
    it('默认模型不在列表：列表上方给出独立警示、继承数量与下钻，行数与表头语义不变', async () => {
      getCoverageMock.mockResolvedValue({
        data: {
          data: {
            skills: [
              { skillId: 'skill-a', effectiveModel: 'deepseek-v4.1-flash', inherited: true },
              { skillId: 'skill-b', effectiveModel: 'platform/deepseek-v4.1-flash', inherited: true },
              { skillId: 'skill-c', effectiveModel: 'deepseek-v4-flash', inherited: false }
            ]
          }
        }
      })
      getSkillsMock.mockResolvedValue({ data: { data: [{ name: 'skill-a' }, { name: 'skill-b' }, { name: 'skill-c' }] } })
      const w = await mountPanel({ defaultModel: 'deepseek-v4.1-flash' })
      const notice = w.find('.mpp-orphan')
      expect(notice.exists()).toBe(true)
      expect(notice.text()).toContain('平台默认模型 deepseek-v4.1-flash 不在下方模型列表中')
      expect(notice.text()).toContain('未单独指定模型的 Skill 仍继承它，共 2 个')
      const title = notice.find('.mpp-orphan__title').attributes('title') ?? ''
      expect(title).toContain('无 Skill 指定')
      expect(title).toContain('不等于不生效')
      expect(title).toContain('设为默认')
      expect(title).toContain('手动填写 ID')
      // 既有契约：两行模型 + 四列表头不变；警示用独立 class，不污染 .mpp-models__head > span
      expect(w.findAll('.mpp-model-row')).toHaveLength(2)
      expect(w.findAll('.mpp-models__head > span').map((s) => s.text())).toEqual(['模型', '能力', '使用范围', '操作'])
      expect(w.find('.mpp-models').text()).not.toContain('默认：')
      // 默认不在列表时，两行都不是默认行：deepseek-v4-flash 有 1 个 Skill 显式指定 →「指定 1」，
      // 另一行无人指定 →「无 Skill 指定」（不再写「未使用」，避免与「默认继承 N 个 Skill」并读打架）；都不会被误标成「默认继承」。
      expect(modelRows(w).map((r) => r.find('.mpp-model-row__usage').text())).toEqual(['指定 1', '无 Skill 指定'])
      expect(w.findAll('.mpp-cell-default')).toHaveLength(0)
      const link = notice.find('.mpp-orphan__link')
      expect(link.text()).toContain('默认继承 2 个 Skill')
      await link.trigger('click')
      expect(w.emitted('openSkills')).toEqual([['deepseek-v4.1-flash']])
    })

    it('默认模型在列表且 usage 为 0：默认行写「默认继承」，普通行写「无 Skill 指定」（都不写「未使用」）', async () => {
      getCoverageMock.mockResolvedValue({ data: { data: { skills: [] } } })
      getSkillsMock.mockResolvedValue({ data: { data: [] } })
      const w = await mountPanel({ defaultModel: 'deepseek-v4-flash' })
      expect(w.find('.mpp-orphan').exists()).toBe(false)
      const rows = modelRows(w)
      expect(rows[0].find('.mpp-model-row__usage').text()).toBe('默认继承')
      expect(rows[0].find('.mpp-cell-default').exists()).toBe(true)
      expect(rows[1].find('.mpp-model-row__usage').text()).toBe('无 Skill 指定')
      expect(rows[1].find('.mpp-cell-default').exists()).toBe(false)
    })

    it('默认缺省时不出现列表外警示', async () => {
      const w = await mountPanel()
      expect(w.find('.mpp-orphan').exists()).toBe(false)
    })
  })
})
