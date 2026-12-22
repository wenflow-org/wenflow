/**
 * R18（2026-12-22）回归守卫：
 *  1) Skill 详情「运行指标」带头：390 下左侧标题曾被长口径 meta 挤成逐字竖排（运/行/指/标）；
 *     标题锁单行不收缩，放不下时 meta 整体掉到下一行；KPI label/num 同格不折行。
 *  2) 成本图最高柱 hover：tooltip 曾以列内 bottom:100%+4px 向上越出绘图区，1440 压住
 *     「单位：USD…」meta、390 压住「逐调用明细 →」；现在挂在图表根节点并夹在绘图区内。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import OvBars from '../OvBars.vue'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')

describe('SkillDetail · 运行指标带头 / KPI 单行（R18）', () => {
  const src = read('src/views/admin/SkillDetail.vue')

  it('长口径 meta 不得把左侧「运行指标」标题挤成竖排', () => {
    expect(src).toContain('.skd-metric-band .mk-section__head { flex-wrap: wrap; align-items: baseline; row-gap: 2px; }')
    expect(src).toContain('.skd-metric-band .mk-section__head > .mk-section__title { flex: 0 0 auto; white-space: nowrap; }')
    expect(src).toContain('.skd-metric-band .mk-section__head > .mk-card__meta { flex: 1 1 auto; min-width: 0; }')
  })

  it('同一指标 label 与 value 各自不折行（1440 四格 / 390 两列 / 4K）', () => {
    expect(src).toContain('.skd-metric-band .mk-kpi-grid :deep(.mk-kpi__label),')
    expect(src).toContain('.skd-metric-band .mk-kpi-grid :deep(.mk-kpi__num) { white-space: nowrap; }')
  })
})

describe('OvBars · tooltip 限制在绘图区内（R18）', () => {
  const cols = [
    { key: 'd1', label: '12/17', num: '$0.13', tip: '12/17 · 成本 ≈ $0.1327', bars: [{ pct: '20%', tone: 'blue' as const }] },
    { key: 'd2', label: '12/18', num: '$1.7', tip: '12/18 · 成本 ≈ $1.7032', bars: [{ pct: '100%', tone: 'blue' as const }] },
    { key: 'd3', label: '12/19', num: '$0.65', tip: '12/19 · 成本 ≈ $0.6466', bars: [{ pct: '40%', tone: 'blue' as const }] },
  ]

  it('旧定位（列内向上 bottom:100%+4px / left:50% 居中）已移除，tip 改挂图表根节点', () => {
    const src = read('src/views/admin/OvBars.vue')
    expect(src).not.toContain('bottom: calc(100% + 4px);')
    expect(src).toContain('class="ovbars__tip"')
    expect(src).toContain('max-width: min(260px, calc(100% - 16px));')
  })

  it('悬停最高柱：tooltip 夹在绘图区内，不越出顶沿，也不盖住本列柱顶读数', async () => {
    const w = mount(OvBars, {
      props: { cols, yTicks: [{ pct: 0, label: '$0' }, { pct: 100, label: '$1.7' }] },
    })
    const root = w.find('.ovbars').element as HTMLElement
    const domRect = (x: number, y: number, width: number, height: number) =>
      ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect
    root.getBoundingClientRect = () => domRect(100, 200, 300, 200)
    const colEls = w.findAll('.ovbars__col').map((c) => c.element as HTMLElement)
    colEls.forEach((el, i) => {
      el.getBoundingClientRect = () => domRect(100 + i * 90, 200, 90, 200)
      const num = el.querySelector('.ovbars__num') as HTMLElement
      // 最高柱（i=1）的读数贴顶：top=204，bottom=222；其余列读数在 260。
      num.getBoundingClientRect = () => domRect(130 + i * 90, i === 1 ? 204 : 260, 30, 18)
      const bar = el.querySelector('.ovbars__bar') as HTMLElement
      bar.getBoundingClientRect = () => domRect(128 + i * 90, i === 1 ? 230 : 300, 34, i === 1 ? 100 : 40)
    })
    await w.findAll('.ovbars__col')[1].trigger('mouseenter')
    await nextTick()
    const tip = w.find('.ovbars__tip')
    expect(tip.exists()).toBe(true)
    expect(tip.element.parentElement).toBe(root)
    expect(tip.text()).toBe('12/18 · 成本 ≈ $1.7032')
    // jsdom 没有布局：给 tooltip 注入尺寸后触发 resize，让 placeTip 重算。
    Object.defineProperty(tip.element, 'offsetWidth', { configurable: true, value: 260 })
    Object.defineProperty(tip.element, 'offsetHeight', { configurable: true, value: 50 })
    window.dispatchEvent(new Event('resize'))
    await nextTick()
    await nextTick()
    const style = tip.attributes('style') || ''
    const left = Number(/left: (-?\d+)px/.exec(style)?.[1])
    const top = Number(/top: (-?\d+)px/.exec(style)?.[1])
    // 横向：300 宽图表、260 宽 tip → 左边最多夹到 8..32；中心列 235-100=135 → 8。
    expect(left).toBeGreaterThanOrEqual(8)
    expect(left + 260).toBeLessThanOrEqual(300 - 8)
    // 纵向：最高柱读数贴顶（above < 4）→ 退到读数下沿 +6 = 22+6 = 28；不越出顶沿。
    expect(top).toBe(28)
    expect(top).toBeGreaterThanOrEqual(4)
    expect(top + 50).toBeLessThanOrEqual(200 - 4)
    expect(tip.classes()).toContain('ovbars__tip--ready')
    await w.findAll('.ovbars__col')[1].trigger('mouseleave')
    await nextTick()
    expect(w.find('.ovbars__tip').exists()).toBe(false)
    w.unmount()
  })
})
