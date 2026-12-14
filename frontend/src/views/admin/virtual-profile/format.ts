/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：本页运行/故事/记忆读数的展示层纯函数（无组件状态、无副作用）——
 * 相对时间与悬停绝对时间、状态词、读数拼装、日期分组标签、诊断与预算徽标文案。
 * 所有用户可见文案逐字保留。
 */
import { formatTime } from '../cockpitFormat'
import { timeAgo } from '../live'
import { statusText } from '../statusText'
import type { RunItem, StoryItem } from './types'

/** 记忆完成事项时刻：2026-11-11 全站口径 `YYYY-MM-DD HH:mm`（原 toLocaleDateString 出「2026年11月11日」） */
export function formatMemoryTime(value: string): string {
  if (!value) return ''
  return formatTime(value)
}

/** 故事生命周期 → 中文 + 徽章档位。
    2026-10-31 四轮评审 R7：本徽章只表达故事**模板**生命周期（预置/草稿/就绪），
    不用运行态覆盖——运行态属于下方 RunStateBadge。
    2026-11-12：模板徽章只在没有 latestRun 时渲染；有运行后运行态徽章是唯一状态出口，
    否则 completed 故事会在同一行出现两个「已完成」。
    这里只保留一条运行态说不出来的信息——故事本身生成失败。 */
export function storyStatusMeta(s: StoryItem): { text: string; cls: string } {
  if (String(s.status || '') === 'failed') return { text: '生成失败', cls: 'mk-badge--bad' }
  return { text: '', cls: 'mk-badge--muted' }
}

/** 虚拟学习者域的生命周期文案（2026-12-01 术语收口）：
 *  同一状态在列表列/详情 hero/故事行必须是同一个词——running 统一「运行中」，
 *  空状态统一「未运行」；其余状态仍回到 statusText 单源。 */
export function vlabRunLabel(status?: string | null): string {
  const st = String(status || '').toLowerCase()
  // created/queued 是目标/路径阶段还没翻 running 的同一段「在跑」，对运营不拆词
  if (st === 'running' || st === 'active' || st === 'created' || st === 'queued') return '运行中'
  if (!st) return '未运行'
  return statusText(st)
}

/** 阶段会话数摘要：只显示有数的段（「路径 0 · 教学 0」是零值噪声，无会话阶段不占位） */
export function stageCountsText(s: StoryItem): string {
  const parts: string[] = []
  if ((s.goalCount || 0) > 0) parts.push(`目标 ${s.goalCount}`)
  if ((s.pathCount || 0) > 0) parts.push(`路径 ${s.pathCount}`)
  if ((s.learnCount || 0) > 0) parts.push(`教学 ${s.learnCount}`)
  return parts.join(' · ')
}

/** 高级诊断是否有内容（#73）：任一一格有值才渲染折叠区，空数据不占位 */
export function hasStoryDiagnostics(s: StoryItem): boolean {
  return !!(
    s.misdiagnosis
    || s.hiddenDetails?.length
    || s.behaviorHooks?.length
    || (s.goalSeed && Object.keys(s.goalSeed).length)
    || (s.disclosurePlan && Object.keys(s.disclosurePlan).length)
  )
}

export function storyBudgetOf(s: StoryItem): Record<string, unknown> | null {
  const b = (s.raw?.budget || null) as unknown
  return b && typeof b === 'object' ? b as Record<string, unknown> : null
}

/** 故事级预算覆盖徽标文案（无覆盖返回空串） */
export function storyBudgetBadge(s: StoryItem): string {
  const b = storyBudgetOf(s)
  if (!b) return ''
  const parts: string[] = []
  if (Number.isFinite(Number(b.maxRetriesPerStep))) parts.push(`单步 ${b.maxRetriesPerStep}`)
  if (Number.isFinite(Number(b.maxRetriesTotal))) parts.push(`总量 ${b.maxRetriesTotal}`)
  return parts.join(' · ')
}

export function formatRunResult(result: string) {
  const r = String(result || '').toLowerCase()
  // 非 running/created/… 的 goal* 值（如 goal_reached）单独给「Goal」
  if (r.includes('goal') && !['running', 'created', 'completed', 'failed', 'error', 'timeout'].includes(r)) return 'Goal'
  // 状态词一律走全局字典（单源）；字典未覆盖的值不直出英文枚举
  const t = statusText(r)
  return t === r || !t ? '—' : t
}

/** 运行时长：秒 / 分 / 小时三档（278 分 46 秒 读不出是 4 小时 39 分） */
export function fmtRunDuration(ms?: number): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return ''
  if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))} 秒`
  const totalMin = Math.round(ms / 60000)
  if (totalMin < 60) return `${totalMin} 分`
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`
}

/** 运行结果读数（任务 / 回合 / 时长）：空值不占位，全空返回 '' 让模板不渲染第二行 */
export function runReadings(r: RunItem): string {
  const parts: string[] = []
  if (r.taskTotal && r.taskTotal > 0) parts.push(`任务 ${r.taskDone ?? 0}/${r.taskTotal}`)
  if (r.rounds && r.rounds > 0) parts.push(`${r.rounds} 次推进`)
  const dur = fmtRunDuration(r.durationMs)
  if (dur) parts.push(dur)
  return parts.join(' · ')
}

/** 读数悬停补充：当前任务（进行中）/ 完整时长口径 */
export function runReadingsTitle(r: RunItem): string {
  const lines = [runReadings(r)]
  if (r.currentTask) lines.push(`当前任务：${r.currentTask}`)
  lines.push('时长 = 从开始到最后一次活动')
  /* 2026-10-31 三轮评审 P1：推进 = 自动驾驶步数，与消息条数/发言数不同义——
     此前「6 回合」撞上座舱「学习者发言 5」，同屏数不同名同 */
  lines.push('推进 = 自动驾驶推进步数，与消息条数不同义')
  return lines.filter(Boolean).join(String.fromCharCode(10))
}

/** 会话流水行内时刻 HH:mm（完整日期见日期分组头） */
export function runHm(iso?: string): string {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 分组头：今天/昨天用相对词（悬停给绝对日期），更早的日期直接 `YYYY-MM-DD`，
 *  不再出 `11-10` 这类缺年份的写法（2026-11-11 全站时间口径）。 */
export function dayLabelOf(iso?: string): { key: string; label: string; tip: string } {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return { key: 'unknown', label: '时间未知', tip: '' }
  const p = (n: number) => String(n).padStart(2, '0')
  const full = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  const now = new Date()
  if (full === `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`) return { key: full, label: '今天', tip: full }
  const yest = new Date(now)
  yest.setDate(now.getDate() - 1)
  if (full === `${yest.getFullYear()}-${p(yest.getMonth() + 1)}-${p(yest.getDate())}`) return { key: full, label: '昨天', tip: full }
  return { key: full, label: full, tip: full }
}

/** 近 30 天用相对时间，更早直接 `YYYY-MM-DD HH:mm`：live.ts 的 timeAgo 超过 30 天后
 *  回退 `toLocaleDateString('zh-CN')`（会出 2026/10/01），共享文件不在本域内，这里先兜住。 */
export function runTimeText(iso?: string | null): string {
  if (!iso) return '从未'
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return '从未'
  return Date.now() - t > 30 * 86400000 ? formatTime(iso) : timeAgo(iso)
}

/** 相对时间的主口径保留，但悬停必须能读到绝对时间（BRIEF 全站相对时间规则）。 */
export function runTimeTitle(run?: { updatedAt?: string; createdAt?: string; time?: string }): string {
  const stamp = String(run?.updatedAt || run?.createdAt || '')
  const rel = run?.time || runTimeText(stamp)
  const abs = formatTime(stamp)
  return abs && abs !== rel ? `${rel}（${abs}）` : rel
}

/** 批量危险动作的确认文案：点名前 3 个对象，其余以「等 N 个」收口（BRIEF：危险操作要有对象名） */
export function batchStoryNames(titles: string[]): string {
  const names = titles.filter(Boolean)
  if (!names.length) return '（未命名故事）'
  const head = names.slice(0, 3).map((t) => `「${t}」`).join('')
  return names.length > 3 ? `${head}等 ${names.length} 个` : head
}

/** 场景诊断弹窗的原始结构是否有内容 */
export function hasDiagRaw(s: StoryItem): boolean {
  return !!(s.goalSeed && Object.keys(s.goalSeed).length || s.disclosurePlan && Object.keys(s.disclosurePlan).length)
}
