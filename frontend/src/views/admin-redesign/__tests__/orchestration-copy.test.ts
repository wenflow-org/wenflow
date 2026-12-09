// @vitest-environment node
/**
 * 编排定义里的「触发 / 循环」是英文机器标识，页内无处可查，靠展示层字典翻译。
 * 2026-12-09 用户走查 03/01 连线图时发现「循环 conversation-rounds」原样漏英文——
 * 当时的 LOOP_TEXT 只收录了 teaching-turns 一个值。这里把**全量枚举**锁死：
 * backend/src/coordinators/*.definition.ts 里出现过的每个 loopOver 都要有中文，
 * 否则这条用例失败，逼着改动方同步补词条（而不是又让运营看到英文原值）。
 */
import { describe, expect, it } from 'vitest'
import { conditionText, loopText } from '../dataFlow'

/** 与 backend/src/coordinators/*.definition.ts 的 loopOver 声明逐一对应（5 处 5 值） */
const KNOWN_LOOPS = [
  'conversation-rounds', // goal.definition.ts
  'goal-rounds',         // simulation.definition.ts step 1–2
  'teaching-turns',      // ai-teaching.definition.ts / simulation step 5–6
  'messages',            // ai-teaching.definition.ts
  'milestones',          // path.definition.ts
]

/** 与 backend/src/coordinators/*.definition.ts 的 condition 声明逐一对应（16 条） */
const KNOWN_CONDITIONS = [
  'after a lesson/task completes in any chain',
  'after learner evidence is projected',
  'after profile cache is invalidated (skipped for teaching task:completed / goal:understanding:updated)',
  'after wrapup and learner projection refresh',
  'external: /api/admin/session-audits（裁判独立面，blackbox-api sessions only）',
  'legacy assisted mode only',
  'on session start',
  'until goal confirmed',
  'when a pending checkpoint is returned',
  'when completion is ready and the end-of-lesson exit ticket has not passed',
  'when control.shouldTriggerPeer = true',
  'when goal stage converges',
  'when learner profile related events arrive',
  'when lesson ends (enqueued asynchronously; the fast path does not await the LLM)',
  'when session ends',
  'when teaching phase starts',
]

describe('编排定义的展示层翻译词表', () => {
  it('每个 loopOver 原值都有中文（漏一个就会在图上露出英文标识）', () => {
    const missing = KNOWN_LOOPS.filter((raw) => loopText(raw) === raw)
    expect(missing).toEqual([])
  })

  it('每个 condition 原值都有中文', () => {
    const missing = KNOWN_CONDITIONS.filter((raw) => conditionText(raw) === raw)
    expect(missing).toEqual([])
  })

  it('循环对象译名保持「按…」句式，且不与原文混淆', () => {
    for (const raw of KNOWN_LOOPS) {
      const zh = loopText(raw)
      expect(zh).not.toBe(raw)
      expect(zh.startsWith('按')).toBe(true)
    }
  })

  it('未收录的原值原样返回（不编造、不吞掉）', () => {
    expect(loopText('brand-new-loop')).toBe('brand-new-loop')
    expect(conditionText('brand-new-condition')).toBe('brand-new-condition')
  })

  it('空值不产出占位串', () => {
    expect(loopText('')).toBe('')
    expect(loopText(null)).toBe('')
    expect(loopText(undefined)).toBe('')
    expect(conditionText(null)).toBe('')
  })
})
