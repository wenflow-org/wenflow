import { parseSurfaceGoal, resolveWrapupLearnerGoal } from '../wrapup-learner-goal'

const goalData = (surface: string) => JSON.stringify({ understanding: { surface_goal: surface } })

describe('resolveWrapupLearnerGoal 跨路径目标隔离', () => {
  it('有 learningPathId：只查该路径绑定的目标，不被同学习者更新的 SQL 目标覆盖', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = []
    const goal = await resolveWrapupLearnerGoal({
      userId: 'u1',
      learningPathId: 'lp_bio',
      personaGoal: '我想学会用 SQL 查运营数据',
      query: async (sql, ...params) => {
        calls.push({ sql, params })
        return [{ collectedData: goalData('我在学人教版高中生物必修一第5章《细胞呼吸的原理和应用》') }]
      },
    })
    expect(goal).toContain('高中生物')
    expect(calls).toHaveLength(1)
    expect(calls[0].sql).toContain('learningPathId = ?')
    expect(calls[0].params).toEqual(['u1', 'lp_bio'])
  })

  it('有 learningPathId 但该路径查不到目标：返回 null，不回落到画像/最新目标', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = []
    const goal = await resolveWrapupLearnerGoal({
      userId: 'u1',
      learningPathId: 'lp_bio',
      personaGoal: '我想学会用 SQL 查运营数据',
      query: async (sql, ...params) => {
        calls.push({ sql, params })
        return []
      },
    })
    expect(goal).toBeNull()
    expect(calls).toHaveLength(1)
    expect(calls[0].sql).toContain('learningPathId = ?')
  })

  it('无路径独立课堂：画像目标优先，缺失时才读最新已完成目标', async () => {
    const persona = await resolveWrapupLearnerGoal({
      userId: 'u1',
      learningPathId: null,
      personaGoal: '把函数式编程用起来',
      query: async () => [{ collectedData: goalData('别的目标') }],
    })
    expect(persona).toBe('把函数式编程用起来')

    const calls: string[] = []
    const latest = await resolveWrapupLearnerGoal({
      userId: 'u1',
      learningPathId: null,
      query: async (sql) => {
        calls.push(sql)
        return [{ collectedData: goalData('最新已完成目标') }]
      },
    })
    expect(latest).toBe('最新已完成目标')
    expect(calls[0]).toContain("stage = 'completed'")
  })

  it('collectedData 缺失/坏 JSON 不抛错，按无目标处理', () => {
    expect(parseSurfaceGoal(null)).toBeNull()
    expect(parseSurfaceGoal('{broken')).toBeNull()
    expect(parseSurfaceGoal(JSON.stringify({ understanding: { surface_goal: '  ' } }))).toBeNull()
  })
})
