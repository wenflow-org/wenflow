/**
 * 虚拟学习者 · 默认运行预算（2026-12-17）：
 *  - 原「运行预算」页签明确为「默认运行预算」，与故事池的「本故事单独预算」区分；
 *  - 四个设置项改为等宽设置行：标签/说明在左，控件在右（232px），不再 2×2 互相撑歪；
 *  - 页面内直接说明「故事单独设置优先，留空字段沿用默认」。
 */
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { reactive } from 'vue'
import VirtualProfileBudgetPane, { type BudgetPaneController } from '../virtual-profile/VirtualProfileBudgetPane.vue'

function makeVp(overrides: Record<string, unknown> = {}) {
  return reactive({
    budgetForm: { maxRetriesPerStep: 8, maxRetriesTotal: 600, turnCapPerLesson: 40, frictionBudget: 'normal' },
    budgetErrors: {},
    budgetSaving: false,
    budgetSavedAt: '',
    budgetDirty: false,
    saveBudget: vi.fn(async () => {}),
    ...overrides
  })
}

function mountPane(vp = makeVp()) {
  return mount(VirtualProfileBudgetPane, { props: { vp: vp as unknown as BudgetPaneController } })
}

describe('默认运行预算 pane', () => {
  it('标题/说明直接回答与故事预算的关系：故事单独设置优先，留空按默认', () => {
    const w = mountPane()
    expect(w.find('.mk-card__title').text()).toBe('默认运行预算')
    expect(w.find('.mk-card__meta').text()).toBe('单个故事未单独设置时使用')
    const note = w.find('.vp-budget-note').text()
    expect(note).toContain('故事池 → 编辑故事')
    expect(note).toContain('单独设置的预算优先')
    expect(note).toContain('留空的字段沿用这里的默认值')
    w.unmount()
  })

  it('四个设置项各自成行：标签在左、控件在右（输入 3 个 + 下拉 1 个）', () => {
    const w = mountPane()
    const rows = w.findAll('.vp-budget-item')
    expect(rows).toHaveLength(4)
    expect(rows.map((r) => r.find('.mk-field__label').text())).toEqual([
      '单步最大重试',
      '单次运行 AI 调用上限',
      '每课回合上限',
      '默认对抗度'
    ])
    for (const r of rows) {
      expect(r.find('.vp-budget-item__copy').exists(), '缺左侧说明列').toBe(true)
      expect(r.find('.vp-budget-item__control').exists(), '缺右侧控件列').toBe(true)
    }
    expect(w.findAll('input[type="number"]')).toHaveLength(3)
    expect(w.find('.mk-select').exists()).toBe(true)
    expect(w.findAll('input[type="number"]').map((i) => (i.element as HTMLInputElement).value)).toEqual(['8', '600', '40'])
    w.unmount()
  })

  it('提示里不再出现旧术语「座舱 / 自动驾驶」', () => {
    const w = mountPane()
    expect(w.text()).not.toContain('座舱')
    expect(w.text()).not.toContain('自动驾驶')
    expect(w.text()).toContain('每课自动运行的回合数上限')
    w.unmount()
  })

  it('改动标记脏态并启用保存；点击保存调用 saveBudget', async () => {
    const save = vi.fn(async () => {})
    const vp = makeVp({ saveBudget: save })
    const w = mountPane(vp)
    const btn = w.findAll('button').find((b) => b.text() === '保存预算')!
    expect(btn.attributes('disabled')).toBeDefined()
    const input = w.find('input[type="number"]')
    await input.setValue('9')
    await w.vm.$nextTick()
    expect(vp.budgetDirty).toBe(true)
    expect(btn.attributes('disabled')).toBeUndefined()
    await btn.trigger('click')
    expect(save).toHaveBeenCalledTimes(1)
    w.unmount()
  })
})
