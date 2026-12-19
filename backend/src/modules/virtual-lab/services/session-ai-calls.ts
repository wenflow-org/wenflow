/**
 * 会话级 AI 调用次数真值（VLAB-03）。
 *
 * 黑盒自动运行不经过 simulationCoordinator 的 consumeAiCall 记账，stageResults.runtimeStats.aiCalls
 * 始终为 0，座舱顶栏「AI 调用」长期显示 0（实际已有十余次 api-gateway 调用）。
 * 这里改为从真实遥测表 agent_call_logs 按会话归属现算，供会话详情响应投影进
 * stageResults.runtimeStats.aiCalls（只读派生，不改写 DB 里的历史 stageResults）。
 *
 * 归属规则（与真实落库形态对齐）：
 *  ① sessionId = 虚拟会话 id（simulation-goal-dialogue 的调用）；
 *  ② sessionId = 本会话 goalConversationId（goal-conversation / path-planning 等）；
 *  ③ sessionId = 本会话的 teachingSessionId（assisted 进入教学后的 teaching-turn / wrapup 等）；
 *  ④ metadata.pathId = 本会话 learningPathId（stage design / profile review 等 sessionId 为空的链路）。
 * 只认 api-gateway 汇总行（skill 明细行不计，避免同一次请求算两遍——与「今日调用」同口径）。
 * 不能用「虚拟学习者 userId 今日全部调用」代替：同一学习者可能并行多条会话；
 * 也不能只看 sessionId 一列：path/stage-design/profile 调用的 sessionId 为空、归属在 metadata.pathId。
 */
import type { Prisma } from '@prisma/client'
import telemetryPrisma from '../../../config/telemetry-database'
import { safeJsonParse } from '../../../utils/safe-json'

export interface SessionAiCallAttribution {
  /** 虚拟会话 id（virtual_sessions.id） */
  id: string
  /** 虚拟学习者账号 id：只用于按 userId 索引收窄 path 归属查询 */
  userId?: string | null
  goalConversationId?: string | null
  learningPathId?: string | null
  teachingSessionIds?: ReadonlyArray<string | null | undefined>
  /** 会话创建时间：path 归属只统计该时间之后的调用，避免同一路径的旧会话被重复计入 */
  since?: Date | string | null
}

/** 从 stageResults.teaching 提取本会话的课堂会话 id（当前 + 历史）。 */
export function teachingSessionIdsFromStageResults(stageResults: unknown): string[] {
  const teaching = (stageResults as { teaching?: unknown } | null | undefined)?.teaching
  if (!teaching || typeof teaching !== 'object') return []
  const record = teaching as Record<string, unknown>
  const ids = new Set<string>()
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) ids.add(value.trim())
  }
  add(record.teachingSessionId)
  const history = Array.isArray(record.teachingSessionHistory) ? record.teachingSessionHistory : []
  for (const entry of history) {
    if (entry && typeof entry === 'object') add((entry as Record<string, unknown>).teachingSessionId)
  }
  return [...ids]
}

/** 现有 runtimeStats.aiCalls 与遥测实数取较大者（遥测保留期清理后仍不倒退）。 */
export function mergeSessionAiCalls(existing: unknown, counted: number): number {
  const prev = Number(existing) || 0
  if (!Number.isFinite(counted) || counted < 0) return prev
  return Math.max(prev, Math.round(counted))
}

export async function countSessionAiCalls(input: SessionAiCallAttribution): Promise<number> {
  const directIds = Array.from(new Set([
    input.id,
    input.goalConversationId,
    ...(input.teachingSessionIds || []),
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0)))

  const directWhere: Prisma.agent_call_logsWhereInput = {
    executionLayer: 'api-gateway',
    sessionId: { in: directIds },
  }
  const directCount = await telemetryPrisma.agent_call_logs.count({ where: directWhere })

  const pathId = typeof input.learningPathId === 'string' && input.learningPathId ? input.learningPathId : ''
  if (!pathId) return directCount

  const since = input.since ? new Date(input.since) : null
  const pathWhere: Prisma.agent_call_logsWhereInput = {
    executionLayer: 'api-gateway',
    metadata: { contains: pathId },
    ...(input.userId ? { userId: input.userId } : {}),
    ...(since && Number.isFinite(since.getTime()) ? { calledAt: { gte: since } } : {}),
    // 已在 ①②③ 直接计过的行不重复计（goal/path 调用可能同时带 pathId 元数据）
    NOT: { sessionId: { in: directIds } },
  }
  const candidates = await telemetryPrisma.agent_call_logs.findMany({
    where: pathWhere,
    select: { metadata: true },
  })
  let pathCalls = 0
  for (const row of candidates) {
    const metadata = safeJsonParse<Record<string, unknown>>(row.metadata, {})
    if (metadata && metadata.pathId === pathId) pathCalls += 1
  }
  return directCount + pathCalls
}
