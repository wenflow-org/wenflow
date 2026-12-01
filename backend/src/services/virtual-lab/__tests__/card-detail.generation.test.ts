/**
 * 卡详情 / 卡墙的「后台故事生成态」与人设派生别名去重（2026-12-01 走查）。
 *
 * 背景：
 * - 卡片入库改成秒回，首个故事由服务端后台生成，状态存在 profile.storyGeneration；
 *   卡墙与卡详情都要能读到 generating / failed，而不是只看故事池是否为空。
 * - persona-designer 会用默认值把 metacognitiveProfile 补成 selfAwarenessPattern、
 *   selfRegulationStyle 补成 planningFollowThrough，详情页两对字段值一字不差各占一行。
 */
jest.mock('../virtual-learner-profile.repo', () => ({
  findProfilesForCardWall: jest.fn(),
}))

import * as repo from '../virtual-learner-profile.repo'
import { buildCardWallEntries, getCardDetail, readStoryGeneration } from '../card-import.service'

const repoMock = repo as unknown as Record<string, jest.Mock>

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    userId: null,
    profile: JSON.stringify({
      nickname: '老周',
      availableTime: '每天 45 分钟',
      selfAwarenessPattern: '能说出自己卡住，但说不清卡在哪一步',
      metacognitiveProfile: '能说出自己卡住，但说不清卡在哪一步',
      planningFollowThrough: '计划做得细，执行常断在第三周',
      selfRegulationStyle: '计划做得细，执行常断在第三周',
      storyPool: [],
    }),
    tags: JSON.stringify(['builtin', 'preset:laomian', 'hash:abc']),
    learningGoal: '学会记线上账',
    knowledgeLevel: 'beginner',
    knownConcepts: null,
    struggleConcepts: null,
    presetKey: 'laomian',
    notes: null,
    createdAt: '2026-12-01T00:00:00Z',
    users: null,
    ...over,
  }
}

beforeEach(() => {
  repoMock.findProfilesForCardWall.mockReset()
})

describe('readStoryGeneration（profile.storyGeneration 读口）', () => {
  it('旧卡没有该键 → idle / 无错误', () => {
    expect(readStoryGeneration({})).toEqual({ status: 'idle', error: null, startedAt: null })
  })

  it('generating / failed 原样读出，未知状态回落 idle', () => {
    expect(readStoryGeneration({
      storyGeneration: { status: 'generating', startedAt: '2026-12-01T10:00:00Z' },
    })).toEqual({ status: 'generating', error: null, startedAt: '2026-12-01T10:00:00Z' })

    expect(readStoryGeneration({
      storyGeneration: { status: 'failed', error: '模型超时', startedAt: '  ' },
    })).toEqual({ status: 'failed', error: '模型超时', startedAt: null })

    expect(readStoryGeneration({ storyGeneration: { status: 'weird' } }).status).toBe('idle')
  })
})

describe('卡墙 / 卡详情读到生成态', () => {
  it('buildCardWallEntries 带出 storyGenerationStatus / Error', () => {
    const [entry] = buildCardWallEntries([
      row({ profile: JSON.stringify({ storyPool: [], storyGeneration: { status: 'generating' } }) }),
    ])
    expect(entry.storyGenerationStatus).toBe('generating')
    expect(entry.storyGenerationError).toBeNull()
  })

  it('getCardDetail 带出状态与开始时间（失败原因一并带出）', async () => {
    repoMock.findProfilesForCardWall.mockResolvedValue([
      row({
        profile: JSON.stringify({
          storyPool: [],
          storyGeneration: { status: 'failed', error: 'skill 超时', startedAt: '2026-12-01T10:00:00Z' },
        }),
      }),
    ])
    const d = await getCardDetail('p1')
    expect(d?.storyGenerationStatus).toBe('failed')
    expect(d?.storyGenerationError).toBe('skill 超时')
    expect(d?.storyGenerationStartedAt).toBe('2026-12-01T10:00:00Z')
  })
})

describe('人设派生别名去重（2026-12-01）', () => {
  async function factsOf(profile: Record<string, unknown>) {
    repoMock.findProfilesForCardWall.mockResolvedValue([row({ profile: JSON.stringify(profile) })])
    const d = await getCardDetail('p1')
    return d?.personaFacts || []
  }

  it('值相同的派生别名不再各占一行', async () => {
    const facts = await factsOf({
      selfAwarenessPattern: '知道自己卡住，但说不清卡点',
      metacognitiveProfile: '知道自己卡住，但说不清卡点',
      planningFollowThrough: '计划细，执行断在第三周',
      selfRegulationStyle: '计划细，执行断在第三周',
    })
    const labels = facts.map((f) => f.label)
    expect(labels).toContain('自我认知模式')
    expect(labels).not.toContain('元认知档案')
    expect(labels).toContain('计划执行力')
    expect(labels).not.toContain('自我调节风格')
  })

  it('模型真的写出不同内容时两条都保留（去重只压同值）', async () => {
    const facts = await factsOf({
      selfAwarenessPattern: '知道自己卡住，但说不清卡点',
      metacognitiveProfile: '对自己的判断偏乐观，常高估掌握程度',
      planningFollowThrough: '计划细，执行断在第三周',
      selfRegulationStyle: '遇到挫折会停两天再回来',
    })
    const labels = facts.map((f) => f.label)
    expect(labels).toContain('自我认知模式')
    expect(labels).toContain('元认知档案')
    expect(labels).toContain('计划执行力')
    expect(labels).toContain('自我调节风格')
  })
})
