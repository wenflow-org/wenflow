/**
 * PathAdjustDialog「指定阶段起」交互回归（2026-12-18 重做）：
 * 旧版是 3 张大卡片 + 下拉短句「从第 [1 阶段 · 长标题截断] 阶段起」；
 * 现在改为分段范围条 + 完整阶段列表（不截断、直接点选）。
 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import PathAdjustDialog from '../PathAdjustDialog.vue';

const baseProps = () => ({
  adjustDialogOpen: true,
  adjustMode: 'reshape' as 'reshape' | 'rebuild' | 'auto' | null,
  hasLearningProgress: true,
  adjustEntryAllowed: () => true,
  adjustEntryBlockReason: () => '',
  isRecommendedEntry: () => false,
  blockingSessions: [],
  clearingSessions: false,
  retryingAfterClear: false,
  sessionStatusLabel: () => '',
  reshapeScopeUsable: true,
  reshapeSingleScope: false,
  firstOpenStageNo: 2,
  adjustScope: 'from' as 'next' | 'rest' | 'from',
  adjustFromStage: 2 as number | null,
  restScopeEqualsRebuild: false,
  reshapeFromOptions: [
    { stageNumber: 2, title: '拆解下一 token 预测目标与似然' },
    { stageNumber: 3, title: '设计可验证的学习任务' },
  ],
  reshapeFromStageOptions: [],
  adjustPlaceholder: '',
  adjustConfirmText: '确认调整未学部分',
  adjusting: false,
  aiAdvice: null,
  aiAdviceSignal: null,
  aiRecommendationText: '',
  aiActionText: '',
  aiPriorityText: '',
  aiScopeText: '',
  aiReasonLabels: [],
  aiStrugglingConcepts: [],
  rollbackAvailable: false,
  rollingBack: false,
})

function mountDialog(overrides: Record<string, unknown> = {}) {
  return mount(PathAdjustDialog, {
    props: { ...baseProps(), ...overrides },
    global: { stubs: { teleport: true } },
  })
}

describe('PathAdjustDialog 指定阶段起', () => {
  it('分段条替代旧大卡片，默认列出完整阶段标题和当前起点', () => {
    const wrapper = mountDialog()
    expect(wrapper.find('.adjust-scope__opts').exists()).toBe(false)
    expect(wrapper.find('.adjust-scope__picker').exists()).toBe(false)
    expect(wrapper.findAll('.adjust-scope__seg-btn').map((b) => b.text())).toEqual([
      '只改当前阶段', '当前阶段到末尾', '指定阶段起',
    ])
    expect(wrapper.find('.adjust-scope__seg-btn[aria-pressed="true"]').text()).toBe('指定阶段起')
    const items = wrapper.findAll('.adjust-stagepick__item')
    expect(items).toHaveLength(2)
    expect(items[0].attributes('aria-checked')).toBe('true')
    expect(items[0].text()).toContain('第 2 阶段')
    expect(items[0].text()).toContain('拆解下一 token 预测目标与似然')
    expect(wrapper.find('.adjust-scope__summary').exists(), '分段条与阶段列表已表达范围，不再复读解释句').toBe(false)
    expect(wrapper.find('.adjust-stagepick__label').exists(), '不再用提问句当可见标题').toBe(false)
    expect(wrapper.find('.adjust-stagepick').attributes('aria-label')).toBe('起始阶段')
  })

  it('直接点选阶段行即发出新的起点，不用打开下拉', async () => {
    const wrapper = mountDialog()
    const items = wrapper.findAll('.adjust-stagepick__item')
    await items[1].trigger('click')
    expect(wrapper.emitted('update:adjustFromStage')?.at(-1)).toEqual([3])
  })

  it('切回只改当前阶段时列表收起，也不再渲染范围说明', async () => {
    const wrapper = mountDialog()
    await wrapper.findAll('.adjust-scope__seg-btn')[0].trigger('click')
    expect(wrapper.emitted('update:adjustScope')?.at(-1)).toEqual(['next'])
    expect(wrapper.emitted('update:adjustFromStage')?.at(-1)).toEqual([null])
    const next = mountDialog({ adjustScope: 'next', adjustFromStage: null })
    expect(next.find('.adjust-stagepick').exists()).toBe(false)
    expect(next.find('.adjust-scope__summary').exists()).toBe(false)
  })

  it('从其他范围切到指定阶段起时默认选中第一个可选阶段', async () => {
    const wrapper = mountDialog({ adjustScope: 'next', adjustFromStage: null })
    const fromBtn = wrapper.findAll('.adjust-scope__seg-btn').find((b) => b.text() === '指定阶段起')!
    await fromBtn.trigger('click')
    expect(wrapper.emitted('update:adjustScope')?.at(-1)).toEqual(['from'])
    expect(wrapper.emitted('update:adjustFromStage')?.at(-1)).toEqual([2])
  })
})
