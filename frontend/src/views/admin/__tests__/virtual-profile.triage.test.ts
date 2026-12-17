/**
 * 分诊守门故事（story.goalSeed.expectPlan=false）只用于评测：
 * 2026-12-17 F99 走查后，普通画像故事池与发起弹窗都不再展示它们。
 */
import { describe, expect, it } from 'vitest'
import { isTriageStory, mapStoryItem } from '../virtual-profile/mapping'

describe('分诊守门故事判据', () => {
  it('expectPlan=false 的映射结果判为分诊；普通故事 / 未声明 / null 不算', () => {
    const triage = mapStoryItem({ storyId: 's-triage', title: '企业微信接口权限申请', goalSeed: { expectPlan: false } }, 0)
    const normal = mapStoryItem({ storyId: 's-normal', title: '函数补差', goalSeed: { expectPlan: true } }, 0)
    const legacy = mapStoryItem({ storyId: 's-legacy', title: '旧故事' }, 0)
    expect(isTriageStory(triage)).toBe(true)
    expect(isTriageStory(normal)).toBe(false)
    expect(isTriageStory(legacy)).toBe(false)
    expect(isTriageStory({ goalSeed: null })).toBe(false)
  })
})
