/**
 * 单课总结的「学习目标」解析（2026-11-30 跨路径串台修复）。
 *
 * 背景：目标对话按学习者留存，`collectedData.understanding.surface_goal` 是**按路径**绑定
 * 的那条目标原话。旧实现先读全局学习者画像，画像缺失时再取该学习者**最新一条**已完成
 * 目标对话——同一学习者先学生物、后学 SQL 时，生物课的总结会拿到 SQL 目标，写进
 * 「本次未涉及 SQL 语法/运营取数」这类跨题结论（实测 mobiletest02 生物第 2/3 课）。
 *
 * 口径：有 learningPathId 的课只认该路径绑定的目标；查不到就返回 null（由 wrapup 用
 * 路径标题/任务文本自行对照范围），**绝不**回落到其他路径或全局最新目标。
 * 无路径的独立课堂才允许用画像目标 / 最新已完成目标兜底。
 */
export type GoalRow = { collectedData?: string | null }
export type GoalQuery = (sql: string, ...params: unknown[]) => Promise<GoalRow[]>

export function parseSurfaceGoal(collectedData: unknown): string | null {
  if (typeof collectedData !== 'string' || !collectedData.trim()) return null
  try {
    const parsed = JSON.parse(collectedData)
    const goal = parsed?.understanding?.surface_goal
    return typeof goal === 'string' && goal.trim() ? goal.trim() : null
  } catch {
    return null
  }
}

export async function resolveWrapupLearnerGoal(input: {
  userId: string
  learningPathId?: string | null
  personaGoal?: string | null
  query: GoalQuery
}): Promise<string | null> {
  const pathId = typeof input.learningPathId === 'string' ? input.learningPathId.trim() : ''
  if (pathId) {
    const rows = await input.query(
      'SELECT collectedData FROM goal_conversations WHERE userId = ? AND learningPathId = ? ORDER BY updatedAt DESC LIMIT 1',
      input.userId,
      pathId,
    )
    return parseSurfaceGoal(rows?.[0]?.collectedData)
  }

  const persona = typeof input.personaGoal === 'string' && input.personaGoal.trim()
    ? input.personaGoal.trim()
    : null
  if (persona) return persona

  const rows = await input.query(
    "SELECT collectedData FROM goal_conversations WHERE userId = ? AND stage = 'completed' ORDER BY updatedAt DESC LIMIT 1",
    input.userId,
  )
  return parseSurfaceGoal(rows?.[0]?.collectedData)
}
