/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：接口原始响应 → 页面视图模型的纯映射（无副作用、不读组件状态）：
 * 故事条目映射与标题清洗、会话内故事元信息解析、学习状态读数抽取、故事行键与池下标。
 * 取值口径与拆分前逐字一致（未改字段优先级与兜底文案）。
 */
import type { Detail, StoryItem, StoryLatestRun, StoryProjection } from './types'

/** 清洗故事标题：检测乱码（U+FFFD replacement char 或连续 ?）并 fallback 到「故事 N」 */
export function sanitizeStoryTitle(raw: unknown, index: number): string {
  const title = String(raw || '')
  if (!title.trim()) return `故事 ${index + 1}`
  // 检测 replacement char（UTF-8 截断产生的 U+FFFD）
  if (title.includes('\uFFFD')) return `故事 ${index + 1}`
  // 检测连续 3+ 个 ? （可能是编码损坏）
  if (/\?{3,}/.test(title)) return `故事 ${index + 1}`
  // 检测末尾截断（标题以非标点/非汉字结尾且过短）
  if (title.length < 4 && !/[\u4e00-\u9fffA-Za-z0-9）」】]/.test(title.slice(-1))) return `故事 ${index + 1}`
  return title
}

/** 分诊守门故事（eval.expect=triage ⇔ story.goalSeed.expectPlan=false）只用于评测，
 *  不会生成学习路径：普通画像/故事池/发起流程一律不展示，避免又跑出「已完成但空路径」。 */
export function isTriageStory(s: Pick<StoryItem, 'goalSeed'> | { goalSeed?: Record<string, unknown> | null }): boolean {
  return !!s.goalSeed && s.goalSeed.expectPlan === false
}

export function mapStoryItem(s: Record<string, unknown>, index: number): StoryItem {
  const stats = (s.stats || {}) as Record<string, unknown>
  const latestRunRaw = (s.latestRun || null) as Record<string, unknown> | null
  const bindings = ((latestRunRaw?.bindings || {}) as Record<string, unknown>)
  const pathId = bindings.learningPathId ? String(bindings.learningPathId) : null
  const latestRun: StoryLatestRun | null = latestRunRaw && latestRunRaw.sessionId
    ? {
        sessionId: String(latestRunRaw.sessionId),
        status: String(latestRunRaw.status || ''),
        currentStage: String(latestRunRaw.currentStage || ''),
        updatedAt: latestRunRaw.updatedAt ? String(latestRunRaw.updatedAt) : undefined,
        createdAt: latestRunRaw.createdAt ? String(latestRunRaw.createdAt) : undefined
      }
    : null
  const projectionRaw = (s.projection || null) as StoryProjection | null
  return {
    id: String(s.storyId || s.id || s.key || `story-${index}`),
    index: typeof s.index === 'number' ? Number(s.index) : index,
    title: sanitizeStoryTitle(s.storyTitle || s.title, index),
    outline: String(s.storyOutline || s.outline || s.storyTriggerEvent || s.triggerEvent || ''),
    status: String(s.status || 'draft'),
    runCount: Number(stats.totalRuns ?? 0),
    goalCount: Number(stats.goalCount ?? 0),
    pathCount: Number(stats.pathCount ?? (pathId ? 1 : 0)),
    learnCount: Number(stats.learnCount ?? 0),
    runningCount: Number(stats.runningCount ?? 0),
    latestRun,
    projection: projectionRaw && typeof projectionRaw === 'object' ? projectionRaw : null,
    pathId,
    hiddenDetails: Array.isArray(s.hiddenDetails)
      ? s.hiddenDetails.map((item) => String(item)).filter(Boolean) : undefined,
    behaviorHooks: Array.isArray(s.behaviorHooks)
      ? s.behaviorHooks.map((item) => String(item)).filter(Boolean) : undefined,
    misdiagnosis: typeof s.misdiagnosis === 'string' && s.misdiagnosis ? s.misdiagnosis : undefined,
    goalSeed: s.goalSeed && typeof s.goalSeed === 'object'
      ? s.goalSeed as Record<string, unknown> : undefined,
    disclosurePlan: s.disclosurePlan && typeof s.disclosurePlan === 'object'
      ? s.disclosurePlan as Record<string, unknown> : undefined,
    raw: s
  }
}

export function parseSessionStory(session: Record<string, unknown>) {
  const direct = session.storyContext as Record<string, unknown> | undefined
  if (direct && typeof direct === 'object') {
    return {
      storyId: direct.storyId ? String(direct.storyId) : null,
      title: direct.title ? String(direct.title) : null
    }
  }
  try {
    const stage = typeof session.stageResults === 'string'
      ? JSON.parse(session.stageResults)
      : (session.stageResults || {})
    const story = (stage as Record<string, unknown>)?.story as Record<string, unknown> | undefined
    if (!story || typeof story !== 'object') return { storyId: null, title: null }
    return {
      storyId: story.storyId ? String(story.storyId) : null,
      title: story.title ? String(story.title) : null
    }
  } catch {
    return { storyId: null, title: null }
  }
}

export function toNumOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** 学习状态读数抽取：sessions[].runtime.knowledgeState.learning.currentState 即后端
    teachingState（lss/ktl/lf/lsb，0-10 量纲，见 backend learning-state.service.ts）。
    取最近一个含该读数的会话；都没有 → undefined（模板渲染空态，不硬造数字）。
    同时回带该会话的时刻（learningStateAt）：这是**单次会话的运行时快照**，与「学习者详情」页
    的学习者级聚合态是两套来源，卡头必须标出处。 */
export function extractLearningState(
  sessions: Record<string, unknown>[]
): { state: NonNullable<Detail['learningState']>; at: string | null } | undefined {
  for (const s of sessions) {
    const runtime = (s.runtime || {}) as Record<string, unknown>
    const knowledge = (runtime.knowledgeState || {}) as Record<string, unknown>
    const learning = (knowledge.learning || {}) as Record<string, unknown>
    const current = learning.currentState as Record<string, unknown> | null | undefined
    if (!current || typeof current !== 'object') continue
    const lss = toNumOrNull(current.lss)
    const ktl = toNumOrNull(current.ktl)
    const lf = toNumOrNull(current.lf)
    const lsb = toNumOrNull(current.lsb)
    if (lss == null && ktl == null && lf == null && lsb == null) continue
    const at = String(s.createdAt || s.startedAt || '') || null
    return { state: { lss, ktl, lf, lsb }, at }
  }
  return undefined
}

export function storyKey(s: StoryItem, i: number): string {
  return s.id || String(i)
}

/** 提交给后端的故事池下标：必须用池内真实下标（mapStoryItem 落下的 s.index），
    不能用 displayStories 的遍历下标——storyFilter 生效时两者错位，
    编辑/删除会落到池内另一条故事上（表单与确认框说的是一条、实际改的是另一条）。 */
export function poolIndex(s: StoryItem, displayIdx: number): number {
  return typeof s.index === 'number' ? s.index : displayIdx
}
