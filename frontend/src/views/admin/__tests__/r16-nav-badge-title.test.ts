// @vitest-environment node
/** R16 · 运营中心侧栏角标 title 明示组成（待处理反馈 N + 草稿公告 M）。 */
import { describe, expect, it } from 'vitest'
import { navBadgeTitle } from '../navBadgeTitle'

const OPS = { id: 'ops-hub', label: '运营中心' } as const

describe('R16 · 运营角标 title 拆出反馈 / 草稿公告', () => {
  it('带 breakdown：写出「待处理反馈 2 + 草稿公告 1」，总数 3 与两域之和一致', () => {
    const t = navBadgeTitle(OPS, '3', { feedback: 2, drafts: 1 })
    expect(t).toBe('运营待办 3 件（待处理反馈 2 + 草稿公告 1，与运营中心页签角标同源）')
  })

  it('没有 breakdown 时保留旧文案（兼容旧调用/旧数据）', () => {
    expect(navBadgeTitle(OPS, '3')).toBe('运营待办 3 件（待处理反馈 / 草稿公告，与运营中心页签角标同源）')
  })

  it('0 角标不产生 title；其它场景 title 不受影响', () => {
    expect(navBadgeTitle(OPS, '')).toBe('')
    expect(navBadgeTitle({ id: 'health-center', label: '健康中心' }, '2')).toContain('健康检查异常 2 项')
  })
})
