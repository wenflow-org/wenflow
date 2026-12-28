import type { TopicPackAtlasSummary } from '@wenflow/contracts'

export interface PackRow {
  id: string
  slug: string
  title: string
  summary: string | null
  audience: string | null
  status: string
  entryEnabled: boolean
  materialCount: number
  lastSyncedAt: string | null
  updatedAt: string
}

export interface PackDetail extends PackRow {
  scopeInclude: string[]
  scopeExclude: string[]
  hasAccessCode: boolean
  atlas?: TopicPackAtlasSummary | null
  createdBy: string | null
  createdAt: string
}

export const TOPIC_PACK_MATERIAL_LIMIT = 100

export interface PackMaterial {
  id: string
  materialId: string
  sourceKind: string
  displayName: string
  sourceRef: string | null
  charCount: number
  headingCount: number
  ordinal: number
  createdAt: string
}

export interface SyncResult {
  added: string[]
  updated: string[]
  removed: string[]
  failed: Array<{ name: string; reason: string }>
}

/** 同步接口的响应信封：`{ data: SyncResult }` 或 `{ data: { data: SyncResult } }` 两种都被后端用过。 */
export interface SyncEnvelope {
  data?: SyncResult & { data?: SyncResult }
}

export const STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'draft', label: '草稿' },
  { value: 'active', label: '已启用' },
  { value: 'archived', label: '已下线' },
]

/**
 * 入口状态词，列表的「入口」列与页头开关共用一套口径：开关开着、且方向处于启用状态才叫已开放。
 * 方向没启用时开关开着也不生效（下线即失效），要如实写出来。
 */
export function entryStateText(pack: { status: string; entryEnabled: boolean }): string {
  if (!pack.entryEnabled) return '未开放'
  return pack.status === 'active' ? '已开放' : '开着但未生效'
}

/**
 * 列表状态格第二行：对学习者的实际效果，一句话说完。
 * 与入口开关同口径（开着且启用才叫开放），只是把「已开放」按生效范围说具体：
 * 主方向是全平台，其它方向是专属链接；没开着就写没开放，已下线再没开就是失效。
 */
export function entryEffectText(pack: { status: string; entryEnabled: boolean; id?: string }, mainId: string): string {
  if (pack.entryEnabled && pack.status === 'active') {
    return !!pack.id && pack.id === mainId ? '全平台生效' : '链接已开放'
  }
  if (pack.entryEnabled) return '开着但未生效'
  return pack.status === 'archived' ? '已失效' : '未开放'
}

/** 接口返回 `{ success, data }` 信封时取 data；拿到的已经是数据本身（或什么都没有）就原样返回。 */
export function unwrapData<T>(res: unknown): T | null {
  const payload = (res as { data?: unknown } | null | undefined)?.data
  if (!payload || typeof payload !== 'object') return null
  return ('success' in payload ? (payload as { data?: unknown }).data : payload) as T | null
}

/** 状态词与动作词分开：状态是「已启用 / 已下线」，按钮是「启用 / 下线」。 */
export function statusText(status: string): string {
  if (status === 'active') return '已启用'
  if (status === 'draft') return '草稿'
  if (status === 'archived') return '已下线'
  return status
}

export function statusBadgeClass(status: string): string {
  if (status === 'active') return 'mk-badge--ok'
  if (status === 'draft') return 'mk-badge--info'
  return 'mk-badge--muted'
}

export function sourceText(kind: string): string {
  if (kind === 'local_dir') return '本地目录'
  if (kind === 'mcp') return 'MCP'
  return '上传'
}

export function formatTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

/** 与后端 topic-pack.contract 的 scope 归一化上限对齐：超限会在服务端被静默截断，前端先拦。 */
const SCOPE_MAX_ITEMS = 20
const SCOPE_ITEM_MAX_CHARS = 200
export function scopeValidationError(label: string, items: string[]): string {
  if (items.length > SCOPE_MAX_ITEMS) return `${label}最多 ${SCOPE_MAX_ITEMS} 条（当前 ${items.length} 条），请精简后再保存`
  if (items.some((item) => item.length > SCOPE_ITEM_MAX_CHARS)) return `${label}每条不能超过 ${SCOPE_ITEM_MAX_CHARS} 字`
  return ''
}

export function errorMessage(error: unknown, fallback: string): string {
  const anyError = error as { response?: { data?: { error?: unknown } }; message?: string }
  const payload = anyError?.response?.data?.error
  if (typeof payload === 'string') return payload
  if (payload && typeof payload === 'object' && typeof (payload as { message?: unknown }).message === 'string') {
    return String((payload as { message: string }).message)
  }
  return anyError?.message || fallback
}
