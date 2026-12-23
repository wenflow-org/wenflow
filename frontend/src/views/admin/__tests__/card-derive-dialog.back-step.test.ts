/**
 * 回归：派生学习者从卡库选卡（第 1 步）→ 选故事（第 2 步）后必须能「上一步」回改选卡。
 * 此前 confirmPick 调 openWith 会把 pickerCards / pickerPicked 清空，第 2 步没有回退状态。
 */
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import CardDeriveDialog from '../CardDeriveDialog.vue'

const h = vi.hoisted(() => ({
  // 每张被请求的卡都返回 2 个故事：用来看「上一步 → 下一步」后故事勾选是否保留
  cardsTasks: vi.fn(async (ids: string[]) => ({
    data: {
      data: {
        groups: ids.map((id) => ({
          profileId: id,
          name: id === 'p_coffee' ? '手冲咖啡爱好者' : '毛笔小楷入门',
          tasks: [
            { id: `${id}_s1`, title: '第一节课', opening: null },
            { id: `${id}_s2`, title: '第二节课', opening: null },
          ],
        })),
      },
    },
  })),
  cardsClone: vi.fn(async () => ({ data: { data: { created: [], failed: [] } } })),
}))
vi.mock('@/api/adminApi', () => ({ adminVirtualLearnersApi: { cardsTasks: h.cardsTasks, cardsClone: h.cardsClone } }))

const CARDS = [
  { profileId: 'p_coffee', name: '手冲咖啡爱好者', goal: '在家复刻手冲' },
  { profileId: 'p_calligraphy', name: '毛笔小楷入门', goal: '写一手小楷' },
]

function mountDialog() {
  return mount(CardDeriveDialog, { global: { stubs: { teleport: true } } })
}

describe('CardDeriveDialog · 第 2 步回上一步', () => {
  it('上一步后再下一步：第 2 步取消过的故事勾选保留，不重新重置成全选', async () => {
    h.cardsTasks.mockClear()
    const w = mountDialog()
    ;(w.vm as unknown as { openPicker: (c: unknown) => void }).openPicker(CARDS)
    await nextTick()
    await w.find('.cdd-card__check').setValue(true)
    await w.findAll('button').find((b) => b.text().includes('下一步：选故事'))!.trigger('click')
    await flushPromises()
    const boxes = () => w.findAll('.cdd-task__pick input[type=checkbox]')
    expect(boxes()).toHaveLength(2)
    await boxes()[1].setValue(false)
    expect((boxes()[1].element as HTMLInputElement).checked).toBe(false)
    await w.findAll('button').find((b) => b.text().trim() === '上一步')!.trigger('click')
    await nextTick()
    await w.findAll('button').find((b) => b.text().includes('下一步：选故事'))!.trigger('click')
    await flushPromises()
    expect((boxes()[0].element as HTMLInputElement).checked).toBe(true)
    expect((boxes()[1].element as HTMLInputElement).checked).toBe(false)
    // 没有重新拉故事/重建勾选（已加载过的卡沿用）
    expect(h.cardsTasks).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('上一步新增一张卡再前进：新卡默认全选，老卡仍保留原勾选', async () => {
    h.cardsTasks.mockClear()
    const w = mountDialog()
    ;(w.vm as unknown as { openPicker: (c: unknown) => void }).openPicker(CARDS)
    await nextTick()
    await w.find('.cdd-card__check').setValue(true)
    await w.findAll('button').find((b) => b.text().includes('下一步：选故事'))!.trigger('click')
    await flushPromises()
    await w.findAll('.cdd-task__pick input[type=checkbox]')[1].setValue(false)
    await w.findAll('button').find((b) => b.text().trim() === '上一步')!.trigger('click')
    await nextTick()
    await w.findAll('.cdd-card__check')[1].setValue(true)
    await w.findAll('button').find((b) => b.text().includes('下一步：选故事'))!.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('派生 2 个学习者')
    const boxes = w.findAll('.cdd-task__pick input[type=checkbox]')
    expect(boxes).toHaveLength(4)
    // 老卡（前 2 个）：第 2 步取消的第 2 个故事保持未选；新卡（后 2 个）：默认全选
    expect(boxes.map((b) => (b.element as HTMLInputElement).checked)).toEqual([true, false, true, true])
    expect(h.cardsTasks).toHaveBeenCalledTimes(2)
    w.unmount()
  })

  it('点「下一步：选故事」后点「上一步」回到选卡，候选与勾选保留', async () => {
    const w = mountDialog()
    ;(w.vm as unknown as { openPicker: (c: unknown) => void }).openPicker(CARDS)
    await nextTick()
    expect(w.findAll('.cdd-cards li')).toHaveLength(2)
    await w.find('.cdd-card__check').setValue(true)
    const nextBtn = w.findAll('button').find((b) => b.text().includes('下一步：选故事'))!
    expect(nextBtn.attributes('disabled')).toBeUndefined()
    await nextBtn.trigger('click')
    await flushPromises()
    expect(w.findAll('.cdd-cards li')).toHaveLength(0)
    expect(w.text()).toContain('派生 1 个学习者')
    const backBtn = w.findAll('button').find((b) => b.text().trim() === '上一步')!
    expect(backBtn).toBeTruthy()
    await backBtn.trigger('click')
    await nextTick()
    expect(w.findAll('.cdd-cards li')).toHaveLength(2)
    expect((w.find('.cdd-card__check').element as HTMLInputElement).checked).toBe(true)
    w.unmount()
  })

  it('openWith 直接进入第 2 步时没有「上一步」（不是从选卡来）', async () => {
    const w = mountDialog()
    ;(w.vm as unknown as { openWith: (ids: string[]) => void }).openWith(['p_coffee'])
    await flushPromises()
    expect(w.findAll('button').some((b) => b.text().trim() === '上一步')).toBe(false)
    w.unmount()
  })
})
