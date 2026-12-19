/**
 * VLAB-03：黑盒会话顶栏「AI 调用」真值（agent_call_logs 按会话归属计数）。
 * 真实数据：session c0a856c0 的 api-gateway 调用分布在 sessionId=虚拟会话 / goalConversationId /
 * metadata.pathId 三处，任一单列都会漏计；只认 api-gateway 汇总行避免 skill 明细行双计。
 */
const mockCount = jest.fn()
const mockFindMany = jest.fn()

jest.mock('../../../../config/telemetry-database', () => ({
  __esModule: true,
  default: { agent_call_logs: { count: (...args: unknown[]) => mockCount(...args), findMany: (...args: unknown[]) => mockFindMany(...args) } },
  telemetryPrisma: { agent_call_logs: { count: (...args: unknown[]) => mockCount(...args), findMany: (...args: unknown[]) => mockFindMany(...args) } },
}))

import {
  countSessionAiCalls,
  mergeSessionAiCalls,
  teachingSessionIdsFromStageResults,
} from '../session-ai-calls'

describe('teachingSessionIdsFromStageResults', () => {
  it('取当前课堂 id + 历史课堂 id（去重，缺字段安全）', () => {
    expect(teachingSessionIdsFromStageResults({
      teaching: {
        teachingSessionId: 't-current',
        teachingSessionHistory: [
          { teachingSessionId: 't-old' },
          { teachingSessionId: 't-current' },
          { teachingSessionId: '' },
          null,
        ],
      },
    })).toEqual(['t-current', 't-old'])
    expect(teachingSessionIdsFromStageResults({})).toEqual([])
    expect(teachingSessionIdsFromStageResults(null)).toEqual([])
    expect(teachingSessionIdsFromStageResults({ teaching: { teachingSessionHistory: 'oops' } })).toEqual([])
  })
})

describe('mergeSessionAiCalls', () => {
  it('遥测实数与已有值取较大者；坏值保留已有值', () => {
    expect(mergeSessionAiCalls(0, 15)).toBe(15)
    expect(mergeSessionAiCalls(undefined, 15)).toBe(15)
    expect(mergeSessionAiCalls(20, 15)).toBe(20)
    expect(mergeSessionAiCalls(7, Number.NaN)).toBe(7)
    expect(mergeSessionAiCalls('8', 15)).toBe(15)
  })
})

describe('countSessionAiCalls（按会话归属的 api-gateway 真实调用数）', () => {
  beforeEach(() => {
    mockCount.mockReset()
    mockFindMany.mockReset()
  })

  it('直接归属（虚拟会话 id / 目标对话 id / 课堂 id）+ path 元数据归属合并，且不双计', async () => {
    mockCount.mockResolvedValue(8) // 4 次 goal-conversation（sessionId=gc）+ 4 次 simulation-goal-dialogue（sessionId=vs）
    mockFindMany.mockResolvedValue([
      { metadata: JSON.stringify({ pathId: 'lp_1', skillId: 'path-planning' }) },
      { metadata: JSON.stringify({ pathId: 'lp_1', skillId: 'profile-state-review' }) },
      { metadata: JSON.stringify({ pathId: 'lp_1', skillId: 'path-task-design' }) },
      { metadata: JSON.stringify({ pathId: 'lp_1', skillId: 'path-kc-mapping' }) },
      { metadata: JSON.stringify({ pathId: 'lp_1', skillId: 'profile-adaptive-copy' }) },
      { metadata: JSON.stringify({ pathId: 'lp_other', skillId: 'profile-state-review' }) }, // 别的路径不算
      { metadata: 'not-json' },
      { metadata: null },
    ])
    const since = new Date('2026-12-19T02:25:25.347Z')
    const total = await countSessionAiCalls({
      id: 'vs_1',
      userId: 'uid_virtual',
      goalConversationId: 'gc_1',
      learningPathId: 'lp_1',
      teachingSessionIds: ['t_1'],
      since,
    })
    expect(total).toBe(13) // 8 direct + 5 path（lp_other / bad json / null 被排除）
    expect(mockCount).toHaveBeenCalledWith({
      where: { executionLayer: 'api-gateway', sessionId: { in: ['vs_1', 'gc_1', 't_1'] } },
    })
    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        executionLayer: 'api-gateway',
        metadata: { contains: 'lp_1' },
        userId: 'uid_virtual',
        calledAt: { gte: since },
        NOT: { sessionId: { in: ['vs_1', 'gc_1', 't_1'] } },
      }),
      select: { metadata: true },
    }))
  })

  it('尚无学习路径（goal 阶段）只计直接归属，不扫 metadata', async () => {
    mockCount.mockResolvedValue(2)
    expect(await countSessionAiCalls({ id: 'vs_1', goalConversationId: 'gc_1', learningPathId: null })).toBe(2)
    expect(mockFindMany).not.toHaveBeenCalled()
  })

  it('去重后的直接 id 为空字符串时不传空 sessionId', async () => {
    mockCount.mockResolvedValue(0)
    await countSessionAiCalls({ id: 'vs_1', userId: 'u', goalConversationId: '', teachingSessionIds: ['', null, 't_1'] })
    expect(mockCount).toHaveBeenCalledWith({
      where: { executionLayer: 'api-gateway', sessionId: { in: ['vs_1', 't_1'] } },
    })
  })
})
