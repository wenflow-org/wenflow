/**
 * 回归：字段流转（?tab=journey）→ 点 Skill → Skill 详情，宿主的 tab 不能泄漏成 skdTab=journey。
 * Skill 详情用 skdTab，只认 runtime/protocol/trial/info；泄漏后 normalize 回默认 runtime，读者会以为点错。
 */
import { describe, expect, it, vi } from 'vitest'
import { bindSubPageRouter, openSubPage } from '../store'

describe('openSubPage · 从带 tab 的宿主打开 Skill 详情', () => {
  it('目标 URL 不携带宿主的 tab（由 Skill 自己的 skdTab/默认 runtime 决定）', () => {
    const push = vi.fn()
    const fakeRouter = {
      currentRoute: { value: { meta: { sceneId: 'orchestrator' }, query: { tab: 'journey', q: 'teaching-turn', stage: 'goal' } } },
      push,
      replace: vi.fn(),
    }
    bindSubPageRouter(fakeRouter as never)
    try {
      openSubPage('skill', 'teaching-turn')
      expect(push).toHaveBeenCalledTimes(1)
      const target = push.mock.calls[0][0] as { path: string; query: Record<string, unknown> }
      expect(target.path).toBe('/admin/orchestrator/skills/teaching-turn')
      expect(target.query.tab).toBeUndefined()
      expect(target.query.q).toBeUndefined()
      expect(target.query.skdTab).toBeUndefined()
    } finally {
      bindSubPageRouter(null)
    }
  })
})
