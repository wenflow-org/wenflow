/**
 * AdminFilterSelect（2026-12-03）：统一筛选下拉的视觉契约。
 *
 * 锁定四件事：
 * 1. 选项主标题 + 浅灰释义 + 右侧命中计数；
 * 2. 状态圆点 / 分组线 / 0 命中退暗；
 * 3. 激活态有清除 ×，清除回默认项；
 * 4. 展开但未筛时只加 open 类，不把触发器染成 active。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import AdminFilterSelect from '../AdminFilterSelect.vue'

const OPTIONS = [
  { value: '', label: '全部', count: 34 },
  { value: 'complete', label: '有总结', count: 24, tone: 'ok' as const, dividerBefore: true },
  {
    value: 'degraded',
    label: '降级总结',
    hint: '保底生成，内容不完整',
    count: 0,
    tone: 'warn' as const,
    dividerBefore: true
  },
  { value: 'missing', label: '缺总结', hint: '会话结束但未产出总结', count: 5, tone: 'bad' as const }
]

function harness(initial = '', active = false) {
  const Harness = defineComponent({
    components: { AdminFilterSelect },
    setup() {
      const value = ref(initial)
      return { value, active, OPTIONS }
    },
    template: `<AdminFilterSelect v-model="value" label="总结" aria-label="按总结筛选"
                 :options="OPTIONS" :active="active" />`
  })
  return mount(Harness, { attachTo: document.body, global: { stubs: { teleport: true } } })
}

const trigger = (w: ReturnType<typeof harness>) => w.find('button.mk-pillselect')
const options = (w: ReturnType<typeof harness>) => w.findAll('.mk-listbox-opt')

describe('AdminFilterSelect · 统一筛选下拉', () => {
  it('选项主副层级、计数、圆点、分组线、0 命中退暗', async () => {
    const w = harness()
    await trigger(w).trigger('click')
    const opts = options(w)
    expect(opts).toHaveLength(4)
    expect(opts[0].find('.afs__count').text()).toBe('34')
    expect(opts[1].find('.afs__dot').classes()).toContain('afs__dot--ok')
    expect(opts[1].classes()).toContain('afs__opt--divider')
    expect(opts[2].find('.mk-listbox-opt__hint').text()).toBe('保底生成，内容不完整')
    expect(opts[2].find('.afs__dot').classes()).toContain('afs__dot--warn')
    expect(opts[2].classes()).toContain('afs__opt--zero')
    expect(opts[3].find('.afs__dot').classes()).toContain('afs__dot--bad')
    w.unmount()
  })

  it('展开但未筛：只加 open 类，不冒充 active', async () => {
    const w = harness()
    await trigger(w).trigger('click')
    expect(trigger(w).classes()).toContain('mk-pillselect--open')
    expect(trigger(w).classes()).not.toContain('mk-pill--active')
    w.unmount()
  })

  it('已筛：显示清除 ×，点击回默认项并关闭弹层', async () => {
    const w = harness('complete', true)
    expect(trigger(w).classes()).toContain('mk-pill--active')
    const clear = w.find('.afs__clear')
    expect(clear.exists()).toBe(true)
    await clear.trigger('click')
    expect((w.vm as unknown as { value: string }).value).toBe('')
    expect(w.find('ul.mk-pillselect__menu').isVisible()).toBe(false)
    w.unmount()
  })

  it('默认项不是空串时（如 all）清除回该值', async () => {
    const Harness = defineComponent({
      components: { AdminFilterSelect },
      setup() {
        const value = ref('health')
        const opts = [
          { value: 'all', label: '全部', count: 3 },
          { value: 'health', label: '健康', count: 3 }
        ]
        return { value, opts }
      },
      template: `<AdminFilterSelect v-model="value" label="范围" :options="opts" active />`
    })
    const w = mount(Harness, { attachTo: document.body, global: { stubs: { teleport: true } } })
    await w.find('.afs__clear').trigger('click')
    expect((w.vm as unknown as { value: string }).value).toBe('all')
    w.unmount()
  })
})
