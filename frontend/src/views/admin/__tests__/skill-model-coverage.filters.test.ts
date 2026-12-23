/**
 * Skill 模型路由覆盖矩阵：来源筛选 + 搜索 + 下钻（2026-10-20 走查）。
 *
 * 这张表此前只有排序：看不出「多少 Skill 在用平台默认、多少独立配置」，
 * 也无法从矩阵跳到某个 Skill 的运行时配置。钉住四件事：
 * - 计数是全局口径（不随其它筛选变化）；
 * - 来源 pills 与搜索 AND 组合，筛空保留筛选控件并给清除入口；
 * - 全选只作用当前可见行（否则「筛 1 行、选全部 32 个」是静默误选）；
 * - Skill 名是下钻入口（打开该 Skill 详情，默认落运行时页签）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import SkillModelCoverage from '../SkillModelCoverage.vue'
import { chooseFilter, filterOption, filterOptions } from './filter-controls';

const ROWS = [
  { skillId: 'path-task-design', endpoint: null, model: null, tier: 'chat', source: 'platform-default', paramOverrides: null },
  { skillId: 'teaching-turn', endpoint: null, model: 'deepseek-v4.1-flash', tier: 'chat', source: 'skill-model-only', paramOverrides: { temperature: 0.3 } },
  { skillId: 'teaching-wrapup', endpoint: 'http://10.0.0.1:30001', model: 'agnes-3.0-flash', tier: 'chat', source: 'skill-channel', paramOverrides: null },
  { skillId: 'path-planner', endpoint: null, model: null, tier: 'reasoning', source: 'platform-default', paramOverrides: null }
]

const getSkillModelCoverage = vi.fn(async () => ({ data: { data: { skills: ROWS } } }))
const bulkApplyMock = vi.fn(async (_payload: { skillIds: string[]; clearModel?: boolean; endpoint?: string }) => ({ data: { data: { applied: 0, failed: 0, results: [] } } }))

vi.mock('@/api/adminApi', () => ({
  adminSkillsApi: {
    getSkillModelCoverage: (...args: unknown[]) => getSkillModelCoverage(...(args as [])),
    bulkApplySkillModelConfig: (...args: Parameters<typeof bulkApplyMock>) => bulkApplyMock(...args)
  },
  adminApiConfigApi: {
    getModelCatalog: vi.fn(async () => ({ data: { data: { models: [] } } }))
  }
}))
/* busy 模式下业务结束必须关窗（doneConfirm/failConfirm），组件现在会调它们；
   早先的 mock 只给 askConfirm，导致 finally 里的兜底 failConfirm 未定义。 */
vi.mock('../useConfirm', () => ({
  askConfirm: vi.fn(async () => true),
  doneConfirm: vi.fn(),
  failConfirm: vi.fn()
}))

async function mountCoverage(props: Record<string, unknown> = {}) {
  const w = mount(SkillModelCoverage, {
    props: { platformDefaultModel: 'deepseek-v4.1-flash', ...props }
  })
  await flushPromises()
  await flushPromises()
  return w
}

function skillIds(w: Awaited<ReturnType<typeof mountCoverage>>): string[] {
  return w.findAll('.skc__name').map((b) => b.text())
}

describe('SkillModelCoverage · 来源筛选与下钻', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('计数取全量口径：用平台默认 / 技能覆盖 / 独立通道', async () => {
    const w = await mountCoverage()
    const opt = (label: string) => filterOption(w as never, '来源', label).text()
    expect(opt('全部')).toBe('全部（4）')
    expect(opt('用平台默认')).toBe('用平台默认（2）')
    expect(opt('技能覆盖')).toBe('技能覆盖（1）')
    expect(opt('独立通道')).toBe('独立通道（1）')
    expect(w.findAll('.mk-pills').length).toBe(0)
    // 2026-11-04 用户「去掉降级这个功能，不要」：备用模型筛选维度整块下线
    expect(w.text()).not.toContain('备用模型')
    expect(skillIds(w)).toHaveLength(4)
    w.unmount()
  })

  it('筛选语法：只剩来源一个维度下拉，备用模型维度已下线', async () => {
    const w = await mountCoverage()
    // 2026-10-27 用户「需要统一调整」：常驻 chip 组退场，维度走 MkPillSelect
    expect(w.findAll('.mk-pills').length).toBe(0)
    expect(filterOptions(w as never, '来源')).toEqual([
      '全部（4）', '用平台默认（2）', '技能覆盖（1）', '独立通道（1）'
    ])
    // 且整张表不再有「备用模型」列头
    expect(w.findAll('thead th').map((t) => t.text())).not.toContain('备用模型')
    w.unmount()
  })

  it('来源 pill 收窄表格；计数保持不变（筛的是视图不是数据）', async () => {
    const w = await mountCoverage()
    await chooseFilter(w as never, '来源', '独立通道')
    expect(skillIds(w)).toEqual(['teaching-wrapup'])
    expect(w.find('.mk-card__meta').text()).toContain('命中 1 / 共 4')
    expect(filterOption(w as never, '来源', '用平台默认').text()).toBe('用平台默认（2）')

    // 叠加搜索：独立通道 ∧ 命中关键字
    await w.find('.mk-filter__input').setValue('agnes')
    expect(skillIds(w)).toEqual(['teaching-wrapup'])
    await w.find('.mk-filter__input').setValue('deepseek')
    expect(skillIds(w)).toEqual([])
    w.unmount()
  })

  it('筛空保留筛选控件与清除入口', async () => {
    const w = await mountCoverage()
    await w.find('.mk-filter__input').setValue('不存在的技能')
    expect(w.findAll('.mk-pillselect-wrap').length).toBe(1)
    expect(w.text()).toContain('没有符合筛选的技能')
    const clear = w.findAll('button').find((b) => b.text() === '清除筛选')
    expect(clear).toBeTruthy()
    await clear!.trigger('click')
    expect(skillIds(w)).toHaveLength(4)
    w.unmount()
  })

  it('全选只选当前可见行', async () => {
    const w = await mountCoverage()
    await chooseFilter(w as never, '来源', '独立通道')
    await w.find('thead input[type="checkbox"]').setValue(true)
    /* 2026-12-10 拆分后模型动作与通道动作各有一个按钮，两者都应反映当前选中数。
       2026-12-13：换通道收进「高级」，先展开再核对按钮计数。 */
    expect(w.find('.skc__apply--model .mk-btn--primary').text()).toContain('（1）')
    const channelToggle = w.findAll('button').find((b) => b.text().includes('换通道（高级）'))!
    await channelToggle.trigger('click')
    expect(w.find('.skc__apply--channel .mk-btn').text()).toContain('（1）')

    // 切回全部：已选的那行保留，全选框不是「全选」态
    await chooseFilter(w as never, '来源', '全部')
    expect((w.find('thead input[type="checkbox"]').element as HTMLInputElement).checked).toBe(false)
    expect(w.find('.skc__apply--model .mk-btn--primary').text()).toContain('（1）')
    expect(w.find('.skc__apply--channel .mk-btn').text()).toContain('（1）')
    w.unmount()
  })

  it('Skill 名是下钻入口，发出 open-skill', async () => {
    const w = await mountCoverage()
    await w.findAll('.skc__name')[1].trigger('click')
    expect(w.emitted('open-skill')?.[0]).toEqual(['teaching-turn'])
    w.unmount()
  })

  it('model 单元格只给模型名：不挂内部枚举，也不再挂「推理」档徽标', async () => {
    const w = await mountCoverage()
    const rowOf = (id: string) => w.findAll('tbody tr').find((r) => r.text().includes(id))!
    const chatCell = rowOf('teaching-turn').find('.skc__model')
    // 2026-10-24 用户「还 chat 上了，没有这种了」：tier 是档位字段，不是模型名后缀
    expect(chatCell.text()).not.toContain('chat')
    expect(chatCell.find('.mk-badge').exists()).toBe(false)
    // 2026-11-04 用户「为什么还在区分默认推理和对话，没有这个了」：推理档徽标一并撤除——
    // 长不长思考看思考模式 / 推理强度，不靠档位标注
    expect(rowOf('path-planner').find('.skc__model').text()).not.toContain('推理')
    w.unmount()
  })

  it('未配模型的技能显示实际用到的平台默认并标「平台默认」（默认不物化成覆盖）', async () => {
    const w = await mountCoverage({ platformDefaultModel: 'agnes-3.0-flash' })
    const cells = w.findAll('.skc__model')
    const inherited = cells.filter((c) => c.text().includes('平台默认'))
    // path-task-design（chat）与 path-planner（reasoning）两行都用同一个平台默认
    expect(inherited).toHaveLength(2)
    expect(inherited[0].text()).toContain('agnes-3.0-flash')
    // 2026-11-04：平台只有一个默认，推理档不再走另一个模型
    expect(inherited[1].text()).toContain('agnes-3.0-flash')
    w.unmount()
  })

  it('主链路预设：一键勾选目标对话 / 路径规划 / 阶段设计 / 教学回合', async () => {
    const w = await mountCoverage()
    const preset = w.findAll('button').find((b) => b.text().includes('选中主链路'))!
    expect(preset).toBeTruthy()
    await preset.trigger('click')
    const checked = w.findAll('tbody input[type="checkbox"]')
      .filter((i) => (i.element as HTMLInputElement).checked)
      .map((i) => i.element.closest('tr')?.textContent || '')
    expect(checked).toHaveLength(2) // 测试数据里只有 path-task-design / teaching-turn
    expect(checked.join('|')).toContain('path-task-design')
    expect(checked.join('|')).toContain('teaching-turn')
    expect(w.text()).toContain('设为指定模型（2）')
    w.unmount()
  })

  it('换通道默认收起：不先摆出 endpoint / apiKey 两个必填框', async () => {
    const w = await mountCoverage()
    expect(w.find('input[placeholder^="endpoint"]').exists()).toBe(false)
    const toggle = w.findAll('button').find((b) => b.text().includes('换通道（高级）'))!
    await toggle.trigger('click')
    expect(w.find('input[placeholder^="endpoint"]').exists()).toBe(true)
    w.unmount()
  })

  it('「用平台默认模型」只发 clearModel，不重复写模型/通道', async () => {
    const w = await mountCoverage()
    await w.find('thead input[type="checkbox"]').setValue(true)
    const btn = w.findAll('button').find((b) => b.text() === '用平台默认模型')
    expect(btn, '批量区应有「用平台默认模型」').toBeTruthy()
    await btn!.trigger('click')
    await flushPromises()
    const payload = bulkApplyMock.mock.calls[0]?.[0] as { skillIds: string[]; clearModel?: boolean; endpoint?: string }
    expect(payload.clearModel).toBe(true)
    expect(payload.skillIds).toHaveLength(4)
    expect(payload.endpoint).toBeUndefined()
    w.unmount()
  })

  /* 2026-12-10 真实走查：想「把模型换成 X」时，界面只给了一条必须先填 endpoint + apiKey
     的批量栏，而模型选择器只是「换通道时顺带改模型」的附属品，于是被 guard 拦下。
     现在「设为指定模型」是一次独立的、不需要通道的写操作。 */
  it('「设为指定模型」不需要通道：只提交 model，不带 endpoint/apiKey', async () => {
    const w = await mountCoverage()
    await w.find('thead input[type="checkbox"]').setValue(true)
    /* MkModelPicker 是 button + Teleport popover（无原生 input），直接驱动它的 v-model */
    const picker = w.findComponent({ name: 'MkModelPicker' })
    expect(picker.exists(), '批量区应有模型选择器').toBe(true)
    picker.vm.$emit('update:modelValue', 'muse-ember-1.1')
    await flushPromises()

    const btn = w.findAll('button').find((b) => b.text().includes('设为指定模型'))
    expect(btn, '批量区应有「设为指定模型」').toBeTruthy()
    expect((btn!.element as HTMLButtonElement).disabled).toBe(false)
    await btn!.trigger('click')
    await flushPromises()

    const payload = bulkApplyMock.mock.calls[0]?.[0] as Record<string, unknown>
    expect(payload.model).toBe('muse-ember-1.1')
    expect(payload.endpoint).toBeUndefined()
    expect(payload.apiKey).toBeUndefined()
    expect(payload.clearModel).toBeUndefined()
    expect(payload.skillIds).toHaveLength(4)
    w.unmount()
  })

  it('模型为空时「设为指定模型」禁用（不会误清空模型）', async () => {
    const w = await mountCoverage()
    await w.find('thead input[type="checkbox"]').setValue(true)
    const btn = w.findAll('button').find((b) => b.text().includes('设为指定模型'))
    expect((btn!.element as HTMLButtonElement).disabled).toBe(true)
    w.unmount()
  })
})
