/**
 * 2026-12-17：目标对话管理台右栏新增「C 端已了解的情况」。
 * 这些用例锁住与 C 端左栏同一份口径：4/7 三态分组、阶段状态字与只读展示。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import GoalUnderstoodPanel from '../session-cockpit/GoalUnderstoodPanel.vue'
import { resolveGoalStageLabel, summarizeGoalUnderstanding } from '@/components/goal/goalUnderstanding'

const rawUnderstanding = {
  surface_goal: '对 AI 为什么会涌现、为什么会产生幻觉一直停留在科普层面',
  real_problem: '从训练目标与推理机制出发，解释大模型为何涌现能力、为何产生幻觉',
  pain_points: ['对 AI 为什么会涌现、为什么会产生幻觉一直停留在科普层面', '不想只学提示词技巧'],
  background_experience: '日常高频使用 AI；了解科普层面的涌现与幻觉说法',
  available_resources: { time_budget: '每次25分钟', time_per_session: '25分钟' },
  success_criteria: { observable_result: '能用训练目标与下一 token 预测机制解释涌现与幻觉的成因' }
}
const rawCollected = { surface_goal: rawUnderstanding.surface_goal, motivation: null, expected_time: null, timePerDay: '每次25分钟' }

function completedSummary() {
  return summarizeGoalUnderstanding(rawUnderstanding, rawCollected, 'completed', { isCompleted: true })
}

describe('目标学情画像共享口径（C 端 / 管理台）', () => {
  it('R14：有真实背景经验时按已确认计（5/7，默认 0 / 当时未收集 2），不再归「由导师为你安排」', () => {
    const s = completedSummary()
    expect(s.totalFields).toBe(7)
    expect(s.filledCount).toBe(5)
    expect(s.defaultCount).toBe(0)
    expect(s.missingCount).toBe(2)
    expect(s.doneFields.map((f) => f.label)).toEqual(['想解决的问题', '背景经验', '过往卡点', '可用时间', '成功标准'])
    expect(s.doneFields.find((f) => f.key === 'background_experience')?.value).toBe('日常高频使用 AI；了解科普层面的涌现与幻觉说法')
    expect(s.doneFields.find((f) => f.key === 'time_per_session')?.value).toBe('25分钟')
    expect(s.defaultFields.map((f) => f.label)).toEqual([])
    expect(s.todoFields.map((f) => f.label)).toEqual(['学习动机', '期望周期'])
    // 终态下待补充改叫「当时未收集」，不再提示用户回来补（与 C 端 useGoalFields 同口径）
    expect(s.todoHeadLabel).toBe('当时未收集')
    expect(s.stageIndex).toBe(3)
  })

  it('阶段状态字与 C 端逐字一致：生成中 / 可生成路径 / 方案确认中 / 未生成路径', () => {
    const s = completedSummary()
    expect(resolveGoalStageLabel(s, 'completed', { isCompleted: true, hasPath: true })).toBe('路径已创建')
    expect(resolveGoalStageLabel(s, 'completed', { isCompleted: true, hasPath: false })).toBe('本次未生成路径')
    expect(resolveGoalStageLabel(s, 'ready', { hasPath: false })).toBe('可生成路径')
    const proposing = summarizeGoalUnderstanding(rawUnderstanding, rawCollected, 'proposing')
    expect(resolveGoalStageLabel(proposing, 'proposing', { hasPath: false })).toBe('方案确认中')
    expect(resolveGoalStageLabel(proposing, 'proposing', { hasPath: false })).not.toBe('可生成路径')
    expect(resolveGoalStageLabel(s, 'completed', { generating: true, hasPath: true })).toBe('生成中…')
  })

  it('澄清期按三态计数推导状态字；exploratory 不展示「待补充」由组件遵守', () => {
    const exploratory = summarizeGoalUnderstanding({ ...rawUnderstanding, entry_state: 'exploratory' }, {}, 'understanding')
    expect(exploratory.entryState).toBe('exploratory')
    expect(exploratory.todoHeadLabel).toBe('待补充')
    const label = resolveGoalStageLabel({ missingCount: 3, defaultCount: 2, stageIndex: 1 }, 'understanding')
    expect(label).toBe('还差 3 项 · 2 项默认')
    expect(resolveGoalStageLabel({ missingCount: 3, defaultCount: 0, stageIndex: 1 }, 'understanding')).toBe('还差 3 项关键信息')
    expect(resolveGoalStageLabel({ missingCount: 0, defaultCount: 2, stageIndex: 1 }, 'understanding')).toBe('2 项默认待校准')
    expect(resolveGoalStageLabel({ missingCount: 0, defaultCount: 0, stageIndex: 1 }, 'understanding')).toBe('关键信息已收齐')
  })
})

describe('GoalUnderstoodPanel（管理台右栏只读）', () => {
  it('展示标题、5/7 计数、阶段状态与已确认字段；默认组为空时不渲染「由导师为你安排」', () => {
    const summary = completedSummary()
    const w = mount(GoalUnderstoodPanel, {
      props: { summary: { ...summary, stageLabel: '路径已创建' } },
    })
    expect(w.find('.cp-goal-understood__title').text()).toBe('C 端已了解的情况')
    expect(w.find('.cp-goal-understood__count').text().replace(/\s+/g, '')).toBe('5/7')
    expect(w.find('.cp-goal-understood__stage').text()).toBe('路径已创建')
    expect(w.findAll('.up-field--done .up-field__label').map((n) => n.text())).toEqual(['想解决的问题', '背景经验', '过往卡点', '可用时间', '成功标准'])
    expect(w.findAll('.up-field--default').length).toBe(0)
    expect(w.findAll('.up-tag').map((n) => n.text())).toEqual(['○学习动机', '○期望周期'])
    expect(w.findAll('.up-group__head').map((n) => n.text())).toEqual(['当时未收集（2）'])
    expect(w.text()).not.toContain('由导师为你安排')
    expect(w.text()).not.toContain('开始新规划')
    expect(w.find('.cp-goal-understood__bar').attributes('aria-valuenow')).toBe('5')
    expect(w.find('.cp-goal-understood__bar').attributes('aria-valuemax')).toBe('7')
  })

  it('exploratory 开放接触不展示待补充维度（与 C 端 GoalInfoPanel 同判据）', () => {
    const summary = summarizeGoalUnderstanding({ ...rawUnderstanding, entry_state: 'exploratory' }, {}, 'understanding')
    const w = mount(GoalUnderstoodPanel, {
      props: { summary: { ...summary, stageLabel: '还差 5 项关键信息' } },
    })
    expect(w.find('.up-tags').exists()).toBe(false)
    expect(w.findAll('.up-field--done').length).toBe(4)
  })
})
