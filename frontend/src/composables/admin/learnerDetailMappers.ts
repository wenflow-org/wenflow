/**
 * 学习者详情（useLearnerDetail.ts）纯映射 helper：
 * 接口原始行 → 视图行（教学会话 / 目标对话 / 证据时间线）与路径卡片派生字段。
 *
 * 不持有响应式状态、不发请求、不读路由；从 composable 抽出以压行数，行为逐字保持。
 */
import { timeAgo, type LearnerEvidenceRaw } from '@/views/admin/live'
import type { SessionProgress, OpsAdvisoryLike } from '@/views/admin/statusText'
import { isDegradedWrapup } from '@/views/admin/cockpitWrapup'
import { evidenceDetailText } from '@/views/admin/evidence'
import { statusText as pathStatusText, statusBadge as pathStatusBadge } from '@/views/admin/opsShared'
import {
  absTime, formatDuration, goalSummaryOf,
  type EvidenceItem, type LdGoalRow, type LdPathCard, type LdPathOption, type LdSessionRow,
} from './learnerDetailShared'

/** 概览「学习路径」卡片组：读数全部取自 listPaths，不为卡片补发详情请求。
 *  pct 优先按子任务口径（与「当前进度」主卡同源），缺任务数时回退里程碑。 */
export function buildPathCardRows(
  pathOptions: LdPathOption[],
  ctx: { learnerCurrentPathId: string; currentPathId: string | null; scopePathId: string },
): LdPathCard[] {
  return pathOptions.map((p) => {
    const pct = p.totalTasks > 0
      ? Math.round((p.completedTasks / p.totalTasks) * 100)
      : p.totalMilestones > 0
        ? Math.round((p.completedMilestones / p.totalMilestones) * 100)
        : 0
    const activityRaw = p.lastActivityAt || p.updatedAt
    const statusLabel = p.status
      ? pathStatusText(p.status)
      : pct >= 100 ? '已完成' : pct > 0 ? '进行中' : '未开始'
    return {
      ...p,
      pct,
      isCurrent: p.id === ctx.learnerCurrentPathId
        || (!ctx.learnerCurrentPathId && p.id === ctx.currentPathId),
      isSelected: p.id === ctx.scopePathId,
      statusLabel,
      statusTone: p.status
        ? pathStatusBadge(p.status).replace('mk-badge--', '')
        : pct >= 100 ? 'ok' : pct > 0 ? 'info' : 'muted',
      activityText: activityRaw ? timeAgo(activityRaw) : '—',
      activityTitle: activityRaw ? absTime(activityRaw) : '',
      milestoneText: p.totalMilestones > 0 ? `${p.completedMilestones}/${p.totalMilestones}` : '—',
      taskText: p.totalTasks > 0 ? `${p.completedTasks}/${p.totalTasks}` : '—',
    }
  })
}

/** 教学会话接口行 → LdSessionRow（includeTest / 作用域拼参由调用方负责）。 */
export function mapSessionRows(items: Record<string, unknown>[]): LdSessionRow[] {
  return items.map((s): LdSessionRow => {
    const progress = (s.progress || null) as SessionProgress | null
    /* 产物列两条来源（降维口径照抄平台「教学会话」页 mapRow，保证跨页同读法）：
       wrapup.status/sources → 总结档；advisory.ui/{shouldSuggest,priority} → 有效建议 */
    const wrapup = (s.wrapup || null) as Record<string, unknown> | null
    const summary = (wrapup?.summary || null) as Record<string, unknown> | null
    const rawAdvisory = (s.advisory || null) as Record<string, unknown> | null
    const advisory = rawAdvisory
      ? {
          priority: String(rawAdvisory.priority || ''),
          recommendation: String(rawAdvisory.recommendation || ''),
          scope: String(rawAdvisory.scope || ''),
          reasonCodes: Array.isArray(rawAdvisory.reasonCodes) ? rawAdvisory.reasonCodes.map(String) : [],
          rationale: String(rawAdvisory.rationale || ''),
          learnerResponse: (rawAdvisory.learnerResponse as OpsAdvisoryLike['learnerResponse']) || null,
          ui: (rawAdvisory.ui as OpsAdvisoryLike['ui']) || null,
        }
      : null
    const advisoryRelevant = !!advisory && rawAdvisory?.shouldSuggest !== false && !['none', ''].includes(advisory.priority)
    const status = String(s.status || '')
    const msgCount = Number(s.messageCount || 0)
    const durationMin = Number(s.duration || 0)
    const terminal = ['completed', 'succeeded', 'failed', 'timeout', 'finalization_failed', 'discarded', 'superseded'].includes(status)
    return {
      id: String(s.id),
      topic: String(s.topic || s.taskId || '未命名课堂'),
      subText: `${String(s.subject || '—')} · 学习者发言 ${msgCount} 次`,
      status,
      mode: String(s.mode || 'tutor'),
      startAgo: timeAgo(String(s.startTime || '')),
      startTs: s.startTime ? new Date(String(s.startTime)).getTime() || 0 : 0,
      startAbs: s.startTime ? absTime(String(s.startTime)) : '',
      skill: String(s.subject || s.taskType || '—'),
      stage: progress && progress.totalMilestones ? `里程碑 ${progress.milestoneIndex || 0}/${progress.totalMilestones}` : '—',
      msIndex: progress && typeof progress.milestoneIndex === 'number' && progress.milestoneIndex > 0 ? progress.milestoneIndex : null,
      turns: String(msgCount),
      duration: formatDuration(durationMin),
      durationMin,
      msgCount,
      kpCount: Number(s.knowledgePointCount || 0),
      progress,
      wrapupTier: wrapup?.status === 'complete' ? 'complete' : terminal ? 'missing' : 'pending',
      wrapupDegraded: isDegradedWrapup(wrapup, summary?.practiceAdvice),
      advisory: advisoryRelevant ? advisory : null,
      lowPart: (status === 'completed' || status === 'succeeded') && msgCount < 2,
    }
  })
}

/** 目标对话接口行 → LdGoalRow（按创建时间倒序）。 */
export function mapGoalRows(conversations: Record<string, unknown>[]): LdGoalRow[] {
  return conversations
    .map((c) => ({
      id: String(c.id),
      summary: goalSummaryOf(c),
      status: String(c.status || ''),
      /* 2026-11-10 用户「左侧已经有了已完成，下方就不要再有已生成学习路径了」：
         状态徽章已经说了结果，副行只在**异常**时补一句。 */
      subText: c.learningPathId ? '' : '未生成学习路径',
      createdAgo: timeAgo(String(c.createdAt || '')),
      createdAbs: absTime(String(c.createdAt || '')),
      createdTs: new Date(String(c.createdAt || '')).getTime() || 0,
      learningPathId: String(c.learningPathId || ''),
    }))
    .sort((a, b) => b.createdTs - a.createdTs)
}

/** 单条证据接口行 → EvidenceItem（时间显示与绝对时刻字段）。 */
export function mapEvidenceItem(e: Record<string, unknown>): EvidenceItem {
  const rawEvidence = e as LearnerEvidenceRaw
  return {
    title: String(rawEvidence.type || rawEvidence.kind || '学习事件'),
    detail: evidenceDetailText(rawEvidence.detail || rawEvidence.signal || ''),
    time: timeAgo(String(rawEvidence.happenedAt || rawEvidence.createdAt || '')),
    signal: String(rawEvidence.signal || ''),
    score: Number(rawEvidence.score || 0),
    concepts: Array.isArray(rawEvidence.conceptKeys) ? rawEvidence.conceptKeys.map(String) : [],
    sessionId: rawEvidence.sessionId ? String(rawEvidence.sessionId) : undefined,
    taskId: rawEvidence.taskId ? String(rawEvidence.taskId) : undefined,
    happenedAt: rawEvidence.happenedAt ? String(rawEvidence.happenedAt) : undefined,
  }
}

/** 教学域 4 类 + 目标/路径域（learner_evidence 表持久化事件）合并为完整时间线，按时间倒序。 */
export function mergeEvidenceRows(
  items: Record<string, unknown>[],
  domain: Record<string, unknown>[],
): EvidenceItem[] {
  const seenEvidence = new Set<string>()
  return [
    ...items.map(mapEvidenceItem),
    ...domain.map(mapEvidenceItem),
  ].filter((e) => {
    const key = [e.title, e.detail, e.signal, e.happenedAt || '', e.sessionId || '', e.taskId || '', e.concepts.join(',')].join('|')
    if (seenEvidence.has(key)) return false
    seenEvidence.add(key)
    return true
  }).sort((a, b) => {
    const ta = a.happenedAt ? new Date(a.happenedAt).getTime() : 0
    const tb = b.happenedAt ? new Date(b.happenedAt).getTime() : 0
    return tb - ta
  })
}
