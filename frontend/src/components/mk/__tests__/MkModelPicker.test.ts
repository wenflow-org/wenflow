/**
 * MkModelPicker（2026-10-20 走查新增原语）。
 *
 * 钉的是「选择语义」而不是外观：
 * - 继承是一条显式选项（此前空输入框承担继承语义，运营看不出「不填 = 继承什么」）；
 * - 候选按供应商分组、带能力标注（2026-11-04 起不再展示目录档位）；搜索能按供应商名命中；
 * - 注册表外的合法值（别名、聚合网关 id）允许直接按输入提交，但必须显式出现在候选里；
 * - exclude 用于备用链：主模型与已选备用不再出现在候选里。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import MkModelPicker, { type MkModelOption } from '../MkModelPicker.vue'

const OPTIONS: MkModelOption[] = [
  {
    value: 'deepseek-v4.1-flash',
    label: 'DeepSeek V4.1 Flash',
    tier: 'chat',
    providerName: '平台',
    thinking: true,
    efforts: ['low', 'high', 'max'],
    priceIn: 0.3,
    priceOut: 1.2
  },
  {
    value: 'agnes-3.0-flash',
    label: 'Agnes 3.0 Flash',
    tier: 'chat',
    providerName: '平台',
    priceIn: 0.03,
    priceOut: 0.15
  },
  {
    value: 'acme-vision',
    label: 'Acme Vision',
    tier: 'reasoning',
    providerName: 'Acme 网关',
    vision: true
  }
]

function mountPicker(props: Record<string, unknown> = {}) {
  return mount(MkModelPicker, {
    props: { modelValue: '', options: OPTIONS, ...props },
    attachTo: document.body,
    // 候选层 Teleport 到 body；测试里原地渲染，选择器才能从 wrapper 找到
    global: { stubs: { teleport: true } }
  })
}

async function openPicker(w: ReturnType<typeof mountPicker>) {
  await w.find('.mk-mp__control').trigger('click')
  await w.vm.$nextTick()
}

describe('MkModelPicker', () => {
  it('关闭态显示当前模型与显示名；未选且允许继承时显示继承文案', async () => {
    const w = mountPicker({ modelValue: 'deepseek-v4.1-flash' })
    expect(w.find('.mk-mp__value').text()).toBe('deepseek-v4.1-flash')
    // 关闭态只出模型 ID（窄列里长 ID 会被显示名挤成省略号）；显示名挂在 title
    expect(w.find('.mk-mp__control').attributes('title')).toBe('deepseek-v4.1-flash · DeepSeek V4.1 Flash')

    const empty = mountPicker({ allowInherit: true, inheritLabel: '继承 Agent / 平台默认' })
    expect(empty.find('.mk-mp__value').text()).toBe('继承 Agent / 平台默认')
    expect(empty.find('.mk-mp__value').classes()).toContain('mk-mp__value--empty')
    w.unmount()
    empty.unmount()
  })

  it('打开后按供应商分组，平台默认行置顶，选中它清空值', async () => {
    const w = mountPicker({ modelValue: 'agnes-3.0-flash', allowInherit: true })
    await openPicker(w)
    // 分组头 = 组名 + 右侧量纲注脚「USD / 1M tokens」（2026-12-05 补单价单位），
    // 这里只断言组名本体，量纲单独锁在下一行
    expect(w.findAll('.mk-mp__group > span').map((g) => g.text())).toEqual(['平台', 'Acme 网关'])
    expect(w.findAll('.mk-mp__group-unit').map((u) => u.text())).toEqual(['USD / 1M tokens', 'USD / 1M tokens'])
    const labels = w.findAll('.mk-mp__opt').map((o) => o.find('.mk-mp__id').text())
    expect(labels).toEqual(['用平台默认模型', 'deepseek-v4.1-flash', 'agnes-3.0-flash', 'acme-vision'])

    await w.findAll('.mk-mp__opt')[0].trigger('click')
    expect(w.emitted('update:modelValue')?.[0]).toEqual([''])
    w.unmount()
  })

  it('搜索可按供应商名命中，未命中时提供「按输入的模型 ID 使用」', async () => {
    const w = mountPicker()
    await openPicker(w)
    const search = w.find('.mk-mp__search')
    await search.setValue('acme')
    expect(w.findAll('.mk-mp__opt').map((o) => o.find('.mk-mp__id').text())).toEqual(['acme-vision'])

    await search.setValue('my-gateway/model-x')
    const rows = w.findAll('.mk-mp__opt')
    expect(rows).toHaveLength(1)
    expect(rows[0].find('.mk-mp__id').text()).toBe('my-gateway/model-x')
    expect(rows[0].find('.mk-mp__opt-note').text()).toBe('注册表外的值')

    await rows[0].trigger('click')
    expect(w.emitted('update:modelValue')?.[0]).toEqual(['my-gateway/model-x'])
    w.unmount()
  })

  it('关闭 allowCustom 后不再把输入当模型 ID', async () => {
    const w = mountPicker({ allowCustom: false })
    await openPicker(w)
    await w.find('.mk-mp__search').setValue('my-gateway/model-x')
    expect(w.findAll('.mk-mp__opt')).toHaveLength(0)
    expect(w.find('.mk-mp__empty').text()).toBe('没有匹配的模型')
    w.unmount()
  })

  it('exclude 隐藏主模型与已选备用；目录档位不再作为候选标注', async () => {    const w = mountPicker({ exclude: ['agnes-3.0-flash'], modelValue: '' })
    await openPicker(w)
    const ids = w.findAll('.mk-mp__opt').map((o) => o.find('.mk-mp__id').text())
    expect(ids).not.toContain('agnes-3.0-flash')
    // 2026-11-04：选择器不再按层级区分候选（没有「层级不同」的灰显标注，也没有档位徽标）
    expect(w.findAll('.mk-mp__opt.is-mismatch')).toHaveLength(0)
    const acme = w.findAll('.mk-mp__opt').find((o) => o.find('.mk-mp__id').text() === 'acme-vision')!
    expect(acme.text()).not.toContain('推理')

    await acme.trigger('click')
    expect(w.emitted('update:modelValue')?.[0]).toEqual(['acme-vision'])
    w.unmount()
  })

  it('键盘：方向键移动、回车选中', async () => {
    const w = mountPicker()
    await openPicker(w)
    const search = w.find('.mk-mp__search')
    await search.trigger('keydown', { key: 'ArrowDown' })
    await search.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('update:modelValue')?.[0]).toEqual(['deepseek-v4.1-flash'])
    w.unmount()
  })

  it('清除按钮清空值', async () => {
    const w = mountPicker({ modelValue: 'deepseek-v4.1-flash' })
    await w.find('.mk-mp__clear').trigger('click')
    expect(w.emitted('update:modelValue')?.[0]).toEqual([''])
    w.unmount()
  })

  it('有值时 × 顶替 ▾：同一控件不挂两个入口（2026-12-09 用户「又是下拉又是x」）', async () => {
    const empty = mountPicker({ modelValue: '' })
    expect(empty.find('.mk-mp__chev').exists()).toBe(true)
    expect(empty.find('.mk-mp__clear').exists()).toBe(false)
    empty.unmount()

    const filled = mountPicker({ modelValue: 'deepseek-v4.1-flash' })
    expect(filled.find('.mk-mp__chev').exists()).toBe(false)
    expect(filled.find('.mk-mp__clear').exists()).toBe(true)
    filled.unmount()
  })

  it('disabled 时不打开列表', async () => {
    const w = mountPicker({ disabled: true })
    await openPicker(w)
    expect(w.find('.mk-mp__pop').exists()).toBe(false)
    w.unmount()
  })
})
