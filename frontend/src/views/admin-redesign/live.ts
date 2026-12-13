/**
 * 真实数据接入层：把 mock admin 接到后端真实 API
 * 覆盖：执行日志、Skill 注册表、总览统计、用户、学习者模型、虚拟学习者、
 *       API 配置、动态、Prompt Lab、拓扑
 * 原则：每个域独立容错——单个端点失败只影响对应页面，不拖垮整个 live 模式
 */
import { computed, ref } from 'vue'
import {
  adminDashboardApi,
  adminSkillsApi,
  adminUsersApi,
  adminLearnerModelsApi,
  adminMemoryTracesApi,
  adminVirtualLearnersApi,
  adminApiConfigApi,
  adminAgentsApi,
  adminPromptOpsApi,
  adminAgentTopologyApi,
  adminPlatformSettingsApi,
  adminAnnouncementsApi,
  adminGoalConversationsApi,
  adminRuntimeDefinitionsApi,
  adminFeedbackApi,
  adminLearningContentApi,
  adminHealthCenterApi
} from '@/api/adminApi'
import {
  dataSource,
  liveSpans,
  liveSkillStatsMap,
  liveOverview,
  type TraceSpan,
  type SkillStat
} from './store'
import { EXTRA_COMPONENT_VISIBLE_SKILLS } from './capabilityCatalog'
import { TERMS, humanizeHttpError } from './terms'
import { errorCategoryText } from './statusText'
import { personaDisplayName } from './cardDisplay'

/** 与生产 Skill 目录同口径：外挂能力 Skill 不在主目录展示（归外挂组件页） */
const isExtraSkill = (id: string) => EXTRA_COMPONENT_VISIBLE_SKILLS.has(id.replace(/^skill:/, ''))

export const liveLoading = ref(false)
/** 各域拉取失败记录（页面据此局部降级） */
export const liveFailures = ref<Record<string, string>>({})
/** 各域失败的后端原文（只供 title 悬停，不直接上屏——原始调用栈会挤掉空态并暴露服务器路径） */
export const liveFailureRaw = ref<Record<string, string>>({})
/** 并发守卫：防止 auto-refresh 在上一次未完成时重复发起请求 */
export const liveRefreshing = ref(false)
/** 顶栏「刷新」序号：`loadLiveData(true)` 每次自增。页面自有域（不在 boot 域内、
 *  只有本页消费的数据，如编排图的运行时定义 / 阶段清单 / 对账）watch 它重跑——
 *  这样全站只有一个刷新入口，且不需要把页面专属的请求塞进全站 boot 让别的页白付。 */
export const liveRefreshSeq = ref(0)

/* ================= 工具 ================= */

/** ISO 时间 → 相对时间 */
export function timeAgo(iso?: string | null): string {
  if (!iso) return '从未'
  const t = new Date(iso).getTime()
  if (!t || Number.isNaN(t)) return '从未'
  const diff = Date.now() - t
  /* 时间在「现在之后」= 虚拟学习者的模拟日（业务时间落在未来）。
     原先一律返回「刚刚」，把模拟日 3 天后的事件读成刚发生（2026-11-09 跨日核查：
     推进后的会话/证据/痕迹全被读成「刚刚」）。这里保留小窗口容忍（时钟偏差/写入延迟），
     超过就如实给出「N 小时后 / N 天后」，不再谎报「刚刚」。 */
  if (diff < 0) {
    const ahead = -diff
    if (ahead < 5 * 60000) return '刚刚'
    const ah = Math.floor(ahead / 3600000)
    return ah < 24 ? `${ah} 小时后` : `${Math.floor(ah / 24)} 天后`
  }
  const m = Math.floor(diff / 60000)
  if (m < 1) return '刚刚'
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时前`
  const d = Math.floor(h / 24)
  if (d === 1) return '昨天'
  if (d < 30) return `${d} 天前`
  /* 超过 30 天不再保留相对读数，退回绝对日期。
     2026-11-11 全站口径：绝对日期统一 `YYYY-MM-DD`，不再用 toLocaleDateString 的
     `2026/11/11`（斜杠与全站时间戳不同形，容易被读成另一个字段）。 */
  const dt = new Date(t)
  const p2 = (n: number) => String(n).padStart(2, '0')
  return `${dt.getFullYear()}-${p2(dt.getMonth() + 1)}-${p2(dt.getDate())}`
}

/**
 * 后端原始错误（Prisma 调用栈、TS 类型签名、源码绝对路径）不是给运营读的：
 * 一整屏 `Invalid prisma.x.findFirst() invocation in D:\...\backend\src\...` 会把空态挤没，
 * 还暴露服务器目录结构。这里把它收敛成一句人话，原文交给 title 供排查时复制。
 */
const RAW_ERROR_RE = /Invalid `prisma\.|invocation in [A-Za-z]:\\|Unknown argument|\.ts:\d+:\d+|PrismaClient|at [A-Za-z0-9_$.]+ \(/

export function errMsg(e: unknown): string {
  const err = e as { response?: { data?: { error?: { message?: unknown } | string }; status?: number }; message?: string }
  const raw = err?.response?.data?.error
  const status = err?.response?.status
  const message =
    typeof raw === 'string'
      ? raw
      : raw && typeof raw.message === 'string'
        ? raw.message
        : err?.message || ''
  // 网关黑话/限流人话（terms.ts 单源）：429 →「请求过于频繁」；"API request failed with status N" →「上游服务异常（HTTP N）」
  const human = humanizeHttpError(message, status)
  if (human) return human
  if (status === 401) return '需要 admin 登录'
  if (RAW_ERROR_RE.test(message)) {
    return status ? `服务端读取失败（HTTP ${status}）` : '服务端读取失败'
  }
  return message || '网络错误'
}

/** 后端原始错误全文：只给 title 用，界面上不展开 */
export function errRaw(e: unknown): string {
  const err = e as { response?: { data?: { error?: { message?: unknown } | string } }; message?: string }
  const raw = err?.response?.data?.error
  if (typeof raw === 'string') return raw
  if (raw && typeof raw.message === 'string') return raw.message
  return err?.message || ''
}

/** 长 ID（UUID / traceId）在动态、列表等紧凑场景的截断显示 */
export function shortId(s: string, head = 12, tail = 6): string {
  const id = String(s || '')
  return id.length > head + tail + 3 ? `${id.slice(0, head)}…${id.slice(-tail)}` : id
}

/* ================= 执行日志 → TraceSpan ================= */
export interface RawLog {
  id?: string | number
  agentName?: string
  agentId?: string
  status?: string
  durationMs?: number
  createdAt?: string
  traceId?: string
  sessionId?: string
  sourceEntry?: string
  errorMessage?: string
  error?: string
  input?: unknown
  output?: unknown
  executionLayer?: string
  model?: string
  statusCode?: number | string
  attempts?: number
  maxAttempts?: number
  recoveredByRetry?: boolean
  errorCategory?: string
  errorCode?: string
  promptTokens?: number | null
  completionTokens?: number | null
}

function mapStatus(s?: string): TraceSpan['status'] {
  if (s === 'error') return 'err'
  if (s === 'timeout') return 'warn'
  return 'ok'
}

/** 网关行与 skill 行配对的最小时间差下限（短调用的兜底窗口） */
const GATEWAY_PAIR_WINDOW_MS = 1500

/**
 * 网关行与 skill 行的配对时间差上限。
 * W2 修窗（ADMIN_DEEP_VLAB_TRACE_AUDIT §4.2 W2）：固定 1500ms 窗口对长调用失效——
 * 长调用下网关记录与 skill 记录的写出时间差可远超 1.5s（实测 11.4s 网关行与 25.6s
 * skill 行并列两行）。窗口改为随调用时长缩放：至少 1500ms，且不小于两条记录
 * 各自 durationMs 的较小值——长调用给足窗口，短调用保持原有防误配能力；
 * 仍限同 traceId，且取时间最接近的未用网关行。
 */
export function gatewayPairWindowMs(skillDurMs: number, gatewayDurMs: number): number {
  return Math.max(GATEWAY_PAIR_WINDOW_MS, Math.min(skillDurMs, gatewayDurMs))
}

export function mapLogsToSpans(items: RawLog[], opts: { preserveOrder?: boolean } = {}): TraceSpan[] {
  const preserveOrder = opts.preserveOrder === true
  const byTrace = new Map<string, number>()
  for (const log of items) {
    const t = log.traceId || `log:${log.id}`
    const ts = log.createdAt ? new Date(log.createdAt).getTime() : 0
    const cur = byTrace.get(t)
    if (cur === undefined || ts < cur) byTrace.set(t, ts)
  }

  const tsOf = (l: RawLog) => (l.createdAt ? new Date(l.createdAt).getTime() : 0)

  /* 方案 A：同一次调用 = 网关行 + skill 行两条记录（时间几乎相同）。
     按 trace + 时间差配对，合并为一行（skill 为主），消除列表/瀑布的重复感。 */
  const gatewayRows = items.map((l, i) => ({ l, i })).filter(({ l }) => l.executionLayer === 'api-gateway')
  const skillRows = items.map((l, i) => ({ l, i })).filter(({ l }) => l.executionLayer === 'skill')
  const otherRows = items
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => l.executionLayer !== 'api-gateway' && l.executionLayer !== 'skill')

  const usedGateway = new Set<number>()
  const paired = new Map<number, number>() // skillIndex → gatewayIndex

  for (const { l: skill, i: si } of skillRows) {
    const t = tsOf(skill)
    let bestGi = -1
    let bestDiff = Infinity
    for (const { l: g, i: gi } of gatewayRows) {
      if (usedGateway.has(gi) || g.traceId !== skill.traceId) continue
      const d = Math.abs(tsOf(g) - t)
      if (d >= bestDiff) continue
      if (d >= gatewayPairWindowMs(Number(skill.durationMs || 0), Number(g.durationMs || 0))) continue
      bestDiff = d
      bestGi = gi
    }
    if (bestGi >= 0) {
      usedGateway.add(bestGi)
      paired.set(si, bestGi)
    }
  }

  const spanOf = (log: RawLog, i: number, gatewayLog?: RawLog): TraceSpan => {
    const traceId = log.traceId || `log:${log.id}`
    const ts = tsOf(log)
    const errText = log.errorMessage || log.error || ''
    // 统一去掉 skill: 前缀：与注册表 id 对齐（统计/抽屉/最近调用匹配），并缩短列显示
    const agent = (log.agentId || log.agentName || 'unknown').replace(/^skill:/, '')
    return {
      id: String(log.id ?? i),
      traceId,
      // 取舍：live 执行日志只落库单次调用（LLM 往返），无「流程」聚合行——
      // kind 恒为 'call'；'flow' 行仅存在于 demo 数据（store.ts）。
      // 会话级聚合由 TraceWaterfall 会话视图（sessionId 归组）承担，不做后端派生。
      kind: 'call' as const,
      agent,
      stage: (log.agentName || log.agentId || '未知节点').replace(/^skill:/, ''),
      ts: ts || undefined,
      /* 2026-10-24：摘要不再在数据层硬切 40 字——展示层负责 ellipsis，title 需要全量文本 */
      title: errText || '执行完成',
      startMs: Math.max(0, ts - (byTrace.get(traceId) || ts)),
      durationMs: Number(log.durationMs || 0),
      status: mapStatus(log.status),
      /* P1 语义修复：detail 不再塞 timeAgo(createdAt) 相对时间（消息列/瀑布「摘要」显示相对时间属语义错位，
         时间语义收敛到时间列）；改为错误摘要，无错误时留空（展开区/标题已承载其余信息） */
      detail: errText,
      payload: errText || undefined,
      execLayer: log.executionLayer,
      /* 模型与 token 记在网关行（skill 行不落模型名），配对成功时并入——否则概要卡
         的 Token/模型三格整组误报「无 LLM 调用」（2026-10-31 三轮评审：teaching-turn
         明明走了 deepseek，span 上却是空）。 */
      model: log.model || gatewayLog?.model || undefined,
      statusCode: log.statusCode != null ? Number(log.statusCode) : undefined,
      attempts: log.attempts != null ? Number(log.attempts) : undefined,
      maxAttempts: log.maxAttempts != null ? Number(log.maxAttempts) : undefined,
      recoveredByRetry: Boolean(log.recoveredByRetry),
      errorCategory: log.errorCategory,
      errorCode: log.errorCode,
      errorMessage: log.errorMessage,
      /** 来源入口（platform / system-canary / simulation / admin / user）；连通性测试 = system-canary */
      sourceEntry: log.sourceEntry || undefined,
      gatewayDurMs: gatewayLog ? Number(gatewayLog.durationMs || 0) : undefined,
      /* 会话 ID 与模型 / token 同一取舍（2026-12-05 走查「会话列整排 —」）：
         会话可能写在 skill 行的 metadata，也可能只在网关行——配对成功后要回退读网关行，
         否则同一个 trace 里明明有会话，列表上却是「—」。 */
      sessionId: log.sessionId || gatewayLog?.sessionId || undefined,
      promptTokens: log.promptTokens != null ? Number(log.promptTokens) : (gatewayLog?.promptTokens != null ? Number(gatewayLog.promptTokens) : null),
      completionTokens: log.completionTokens != null ? Number(log.completionTokens) : (gatewayLog?.completionTokens != null ? Number(gatewayLog.completionTokens) : null)
    }
  }

  const out: Array<{ span: TraceSpan; i: number }> = []
  for (const { l: log, i } of skillRows) {
    const gi = paired.get(i)
    const gatewayLog = gi !== undefined ? gatewayRows.find(({ i: x }) => x === gi)?.l : undefined
    out.push({ span: spanOf(log, i, gatewayLog), i })
  }
  for (const { l: log, i } of gatewayRows) {
    if (!usedGateway.has(i)) out.push({ span: spanOf(log, i), i })
  }
  for (const { l: log, i } of otherRows) {
    out.push({ span: spanOf(log, i), i })
  }
  /* preserveOrder：保留服务端返回的行序（服务端已显式排序时前端不得二次排序——
     否则「耗时排序」会被 ts 降序覆盖、耗时列乱序）。默认仍按时间倒序（boot 样本/瀑布）。 */
  const ordered = preserveOrder
    ? [...out].sort((a, b) => a.i - b.i)
    : [...out].sort((a, b) => (b.span.ts || 0) - (a.span.ts || 0))
  return ordered.map((o) => o.span)
}

/**
 * 执行日志专用二次合并：mapLogsToSpans 的配对要求「同 traceId」，但 skill 层记录
 * 常无 traceId（前端回退为 log:<id>），与网关行（gw:<id>）配不上 → 同一次调用
 * 并列成两行。本函数按「同 sessionId + 时间窗口 + agent 匹配」兜底配对：
 * 网关信息并入 skill 行（真实 traceId / 模型 / 输入输出 tokens / HTTP 状态），
 * 网关行不再单独出现。仅执行日志列表使用——瀑布/链路视图保留两行。
 */
export function mergeGatewayPairsForExecLogs(spans: TraceSpan[]): TraceSpan[] {
  const skills = spans.map((s, i) => ({ s, i })).filter(({ s }) => s.execLayer === 'skill')
  const gateways = spans.map((s, i) => ({ s, i })).filter(({ s }) => s.execLayer === 'api-gateway')
  if (!skills.length || !gateways.length) return spans

  const used = new Set<number>()
  const list = [...spans]

  for (const { s: skill, i: si } of skills) {
    const t = skill.ts || 0
    let bestG: { s: TraceSpan; i: number } | null = null
    let bestDiff = Infinity
    for (const { s: g, i: gi } of gateways) {
      if (used.has(gi)) continue
      if (skill.sessionId && g.sessionId && g.sessionId !== skill.sessionId) continue
      const skillAgent = skill.agent || ''
      if (!skillAgent) continue
      // agent 匹配：网关 stage/agent 必须带 skill 名（「API 网关 · path-planning」含 path-planning）
      const gwText = `${g.stage || ''} ${g.agent || ''}`
      if (!gwText.includes(skillAgent)) continue
      const d = Math.abs((g.ts || 0) - t)
      if (d >= bestDiff) continue
      if (d >= gatewayPairWindowMs(skill.durationMs || 0, g.durationMs || 0)) continue
      bestDiff = d
      bestG = { s: g, i: gi } // gi 为原 spans 索引（used 唯一键），勿用 gateways 下标
    }
    if (!bestG) continue
    const gw = bestG.s
    used.add(bestG.i)
    const base = list[si] ?? skill
    // 网关信息并入 skill 行（真实 traceId / 模型 / 传输层 tokens / HTTP 状态）
    list[si] = {
      ...base,
      traceId: gw.traceId || base.traceId, // 取网关真实链路 ID（可跳完整 Trace）
      model: base.model || gw.model, // 补模型名
      promptTokens: base.promptTokens ?? gw.promptTokens, // 补传输层统计
      completionTokens: base.completionTokens ?? gw.completionTokens,
      statusCode: base.statusCode ?? gw.statusCode, // 补 HTTP 状态
      gatewayDurMs: gw.durationMs, // 触发展开区「网关合并」说明
    }
  }

  const usedIds = new Set(gateways.filter(({ i }) => used.has(i)).map(({ s }) => s.id))
  return list.filter((s) => !(s.execLayer === 'api-gateway' && usedIds.has(s.id)))
}

/* ================= 瀑布：服务端分页 / traceId 直达（W1） =================
 * 瀑布不再只依赖 200 条 boot 快照（实测多为 1-span 截断链路）：
 * - 初始样本 = 全局 boot 快照（liveSpans），零额外请求；
 * - 「加载更多样本」= 服务端 page 追加（按 id 去重 + 重算 trace 内 startMs，
 *   保证跨页同一条链路的相对起点一致）；
 * - traceId / sessionId 直达 = 服务端查询整条链路，本地替换该 trace/session 的 span。
 * 独立于 ExecLogs 的 liveLogsFiltered / reloadLiveSpans（不污染执行日志的分页状态）。
 */
export const waterfallSpans = ref<TraceSpan[] | null>(null)
/** 服务端全量口径（pagination.total），状态条展示「样本 N / 全量 M」 */
export const waterfallTotal = ref(0)
/** 已加载的服务端页数（boot 快照视为第 1 页；追加从第 2 页起） */
export const waterfallPage = ref(1)
export const waterfallLoading = ref(false)
export const waterfallError = ref('')

const WATERFALL_PAGE_SIZE = 200

/**
 * 本地样本上限（性能审计：瀑布行列表无虚拟化）：
 * 「加载更多样本」每页追加 200 条，无限追加会让行渲染与预聚合开销无界增长。
 * 达到上限后停止追加（数据层守卫 + UI 隐藏入口并提示），全量口径仍由 waterfallTotal 展示。
 */
export const WATERFALL_MAX_SPANS = 2000

/** 同 trace 内按绝对时间戳重算 startMs（页追加后跨页同 trace 行的相对起点保持一致） */
export function rebaseTraceStartMs(spans: TraceSpan[]): TraceSpan[] {
  const byTrace = new Map<string, number>()
  for (const s of spans) {
    const ts = s.ts ?? 0
    const cur = byTrace.get(s.traceId)
    if (cur === undefined || ts < cur) byTrace.set(s.traceId, ts)
  }
  return spans.map((s) => ({
    ...s,
    startMs: Math.max(0, (s.ts ?? 0) - (byTrace.get(s.traceId) ?? 0))
  }))
}

/** 服务端页追加合并：按 span id 去重（新页覆盖旧行），重算 startMs 保持跨页同 trace 一致 */
export function mergeSpanPages(existing: TraceSpan[], incoming: TraceSpan[]): TraceSpan[] {
  const byId = new Map<string, TraceSpan>()
  for (const s of existing) byId.set(s.id, s)
  for (const s of incoming) byId.set(s.id, s)
  const merged = [...byId.values()].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0))
  return rebaseTraceStartMs(merged)
}

interface WaterfallPageResult {
  items: RawLog[]
  total: number
}

async function fetchWaterfallPage(query: SpanQuery, page: number): Promise<WaterfallPageResult> {
  const res = await adminAgentsApi.getLogs({ limit: WATERFALL_PAGE_SIZE, page, ...query })
  const body = res.data?.data ?? res.data ?? {}
  const items: RawLog[] = Array.isArray(body) ? body : body.items || body.logs || []
  const stats = body.stats as LiveLogStats | undefined
  const total = Number(body.pagination?.total ?? stats?.total ?? items.length)
  return { items, total: Number.isFinite(total) ? total : items.length }
}

/** 初始样本对齐全局 boot 快照（live 模式瀑布挂载时调用；已对齐则跳过） */
export function waterfallSyncFromBoot(): void {
  if (waterfallSpans.value !== null) return
  waterfallSpans.value = liveSpans.value ? [...liveSpans.value] : []
  waterfallPage.value = 1
  if (liveBootLogStats.value?.total) waterfallTotal.value = liveBootLogStats.value.total
}

/** 「加载更多样本」：服务端追加下一页（week 窗口与 boot 同口径） */
export async function waterfallLoadMore(): Promise<void> {
  if (waterfallLoading.value) return
  const base = waterfallSpans.value ?? []
  // 本地上限保护：行列表无虚拟化，达到上限不再追加（UI 同步隐藏入口并提示）
  if (base.length >= WATERFALL_MAX_SPANS) return
  waterfallLoading.value = true
  waterfallError.value = ''
  try {
    const nextPage = waterfallPage.value + 1
    const { items, total } = await fetchWaterfallPage({ timeRange: 'week' }, nextPage)
    if (items.length) {
      waterfallSpans.value = mergeSpanPages(base, mapLogsToSpans(items))
      waterfallPage.value = nextPage
    }
    if (total) waterfallTotal.value = total
  } catch (e) {
    waterfallError.value = errMsg(e)
  } finally {
    waterfallLoading.value = false
  }
}

/** 服务端整链路重查：traceId 直达（与执行日志直达同模式），本地替换该 trace 的 span */
export async function waterfallFetchTrace(traceId: string): Promise<boolean> {
  const base = waterfallSpans.value ?? []
  waterfallLoading.value = true
  waterfallError.value = ''
  try {
    const { items, total } = await fetchWaterfallPage({ traceId, timeRange: 'week' }, 1)
    const incoming = mapLogsToSpans(items)
    if (total) waterfallTotal.value = total
    if (!incoming.length) return false
    waterfallSpans.value = mergeSpanPages(
      base.filter((s) => s.traceId !== traceId),
      incoming
    )
    return true
  } catch (e) {
    waterfallError.value = errMsg(e)
    return false
  } finally {
    waterfallLoading.value = false
  }
}

/** 服务端按业务会话重查：会话视图直达（metadata 命中 sessionId），本地替换该会话的 span */
export async function waterfallFetchSession(sessionId: string): Promise<boolean> {
  const base = waterfallSpans.value ?? []
  waterfallLoading.value = true
  waterfallError.value = ''
  try {
    const { items, total } = await fetchWaterfallPage({ sessionId, timeRange: 'week' }, 1)
    const incoming = mapLogsToSpans(items)
    if (total) waterfallTotal.value = total
    if (!incoming.length) return false
    waterfallSpans.value = mergeSpanPages(
      base.filter((s) => s.sessionId !== sessionId),
      incoming
    )
    return true
  } catch (e) {
    waterfallError.value = errMsg(e)
    return false
  } finally {
    waterfallLoading.value = false
  }
}

/** 日志全量统计（后端 /agents/logs stats：全量口径，非前端样本） */
export interface LiveLogStats {
  total: number
  success: number
  timeout: number
  error: number
  bySource?: Record<string, number>
  /** 测试（金丝雀）日志数：默认视图已排除 canary，后端按同筛选口径单独计数（驱动「测试 N」入口显隐） */
  canary?: number
  /** 全量 by-agent 失败 Top5（error 口径，2026-10-28 数据审计 P1）：总览待办与侧栏角标
   *  改用它，与执行日志页「失败（N）」同源；旧后端缺该字段时消费方回退 200 行采样并如实标注 */
  byAgentErrors?: Array<{ agentId: string; count: number }>
  /** 延迟分位（毫秒）：后端 stats 提供时优先（P50/P99 对标 Langfuse 观测台核心指标）。
      p90 供延迟分级（琥珀档）用——后端给则优先，缺则样本内取 0.9 分位（2026-10-06 审核 #105）。
      M-3（2026-10-29 夜审）：P50/P99 与全窗口成功率必须同窗——后端为全窗聚合，可能对
      空窗回 null，字段值放宽为可空，消费方判 null 后才回退样本估算，
      且此时须在卡面注明「按当前页样本估算」。
      2026-12-02：统计全部已结束调用（含成功/超时/失败），状态筛选不再把分位置空。 */
  latencyPercentiles?: { p50?: number | null; p90?: number | null; p99?: number | null }
}
/**
 * 执行日志页读数的唯一数据源（页首 pills / 成功率 KPI / 告警条 / 「测试 N」入口）：
 * 只由页面自身的带筛选查询（reloadLiveSpans）写入——与表格行同一次响应、同窗口同源。
 * B22/F8-1：此前壳层 boot 采样（fetchLiveSpans，week/200 行）与页面查询共写本 ref，
 * 点一次 Shell「刷新真实数据」就把页面「今天」读数永久翻成周数字（成功率 38%→89%、
 * 告警条「今天捕获 29634 条」），表格纹丝不动。窗口/筛选变化或查询失败时由 live.ts 置空，
 * 页首渲染「—」而不是他窗数字或 0。
 */
export const liveLogStats = ref<LiveLogStats | null>(null)

/** 壳层 boot 采样（近 7 天 · 200 行）同请求返回的 stats：**全量口径**（stats 按 where 全窗聚合，
 *  与行的 limit 无关）。喂两处：瀑布「样本 N / 全量 M」口径，以及总览待办/侧栏角标的
 *  by-agent 失败与失败总数（2026-10-28 数据审计 P1，替代采样数）。
 *  不写 liveLogStats——壳层周数字不得冒充执行日志页的当前窗口读数（B22/F8-1） */
const liveBootLogStats = ref<LiveLogStats | null>(null)

/** 侧栏「执行日志」角标的单一读数（近 7 天默认口径）。
 *  boot 采样与页面默认查询都写这里；页面带筛选时不写，避免角标跟着筛选掉数。
 *  原先角标只读 boot 的 60s 缓存，页面 KPI 读实时查询，同屏会出现 196 vs 200。 */
export const liveExecWeekStats = ref<LiveLogStats | null>(null)

/** 页面查询是否仍是「近 7 天 + 无筛选」的默认口径（决定能否回写侧栏角标） */
function isDefaultExecQuery(query: SpanQuery): boolean {
  return query.timeRange === 'week'
    && !query.keyword && !query.status && !query.agentId
    && !query.traceId && !query.sessionId && !query.errorCategory
    && !query.sourceEntry && !query.startTime && !query.endTime
}

/* ---------- Prompt 契约维度（prompt_call_logs）----------
 * 与执行日志同 traceId 关联：同一次调用的传输层（agent_call_logs）与契约层（版本/漂移/tokens/JSON） */
export interface PromptMetaRow {
  agentId: string
  traceId: string
  version: number
  drift: boolean
  tokens: string
  errorCode: string
  errorMessage: string
  userPayload: string
  rawModelOutput: string
  extractedJson: string
  normalizedOutput: string
}
export const livePromptIndex = ref<Record<string, PromptMetaRow[]>>({})

const capText = (v: unknown, n = 6000): string => {
  if (v == null || v === '') return ''
  const s = typeof v === 'string' ? v : JSON.stringify(v, null, 2)
  return s.length > n ? `${s.slice(0, n)}\n…（截断）` : s
}

export async function loadPromptIndex(): Promise<void> {
  try {
    const res = await adminRuntimeDefinitionsApi.getPromptCallLogs({ limit: 200 })
    const body = res.data?.data ?? res.data ?? []
    const items: Record<string, unknown>[] = Array.isArray(body) ? body : (body.items || [])
    const index: Record<string, PromptMetaRow[]> = {}
    for (const r of items) {
      const traceId = String(r.traceId || '')
      if (!traceId) continue
      const usage = (r.tokenUsage as Record<string, unknown>) || null
      const tokens = usage
        ? `输入 ${usage.prompt_tokens ?? usage.prompt ?? 0} / 输出 ${usage.completion_tokens ?? usage.completion ?? 0}`
        : ''
      const row: PromptMetaRow = {
        agentId: String(r.agentId || ''),
        traceId,
        version: Number(r.systemPromptVersion || 0),
        drift: Boolean(r.promptDrift),
        tokens,
        errorCode: String(r.errorCode || ''),
        errorMessage: String(r.errorMessage || ''),
        userPayload: capText(r.userPayload),
        rawModelOutput: capText(r.rawModelOutput),
        extractedJson: capText(r.extractedJson),
        normalizedOutput: capText(r.normalizedOutput)
      }
      ;(index[traceId] ||= []).push(row)
    }
    livePromptIndex.value = index
  } catch {
    // prompt 维度不可用不影响执行日志
  }
}

/** 执行日志 boot 样本上限：总览「采样窗口失败数」等派生口径的文案必须与此同源（P1#1 诚实化） */
const LIVE_SPANS_SAMPLE_LIMIT = 200

async function fetchLiveSpans(): Promise<TraceSpan[]> {
  // 样本上限 200 条：待办失败统计基于该样本，60 条截断会严重低估。
  // P1#1：后端暂无全量 by-agent 失败口径，该计数只是「近 7 天 · 200 条采样」的窗口值——
  // 消费方（总览待办 actions.text）必须带采样口径标注，不得冒充全量。
  const res = await adminAgentsApi.getLogs({ timeRange: 'week', limit: LIVE_SPANS_SAMPLE_LIMIT })
  const body = res.data?.data ?? res.data ?? {}
  const items: RawLog[] = Array.isArray(body) ? body : body.items || body.logs || []
  const stats = body.stats as LiveLogStats | undefined
  /* B22/F8-1：壳层采样的 stats 是「近 7 天 · 200 行」窗口口径，只喂瀑布的全量分母，
     绝不写 liveLogStats（页面读数 ref）——否则 Shell 刷新会把执行日志页读数翻成周数字 */
  if (stats) {
    liveBootLogStats.value = stats
    liveExecWeekStats.value = stats
  }
  return mapLogsToSpans(items)
}

/** 带筛选的服务端重查（执行日志页：时间范围 / 关键词 / 节点 / 状态 / trace / 会话） */
export interface SpanQuery {
  timeRange?: 'today' | 'yesterday' | 'week' | 'month' | 'all'
  /** 精确窗口起点（ISO）：小时级自定义档（15m/1h）走这里——后端精确时间优先于 timeRange，
      且 statsWhere 与行查询共享同一窗口，计数与列表口径一致 */
  startTime?: string
  endTime?: string
  keyword?: string
  agentName?: string
  /** 节点过滤走 agentId（服务端做 skill:/agent: 前缀规范化，兼容裸名）；agentName 保留给分组名场景 */
  agentId?: string
  /** 状态档：failed = 未成功（含超时，平台口径的「失败」）/ error = 非超时的失败 / timeout = 仅超时 */
  status?: 'success' | 'failed' | 'error' | 'timeout'
  traceId?: string
  sessionId?: string
  /** 错误类别筛选（失败归因/异常流跳转；后端按列值 + 空类别启发式归并） */
  errorCategory?: string
  /** 来源入口筛选：'system-canary' = 仅看测试/探活日志（后端默认视图已排除 canary） */
  sourceEntry?: string
  /** 服务端排序：白名单列（agent_call_logs 自身列）；默认 calledAt desc */
  sort?: 'calledAt' | 'durationMs'
  order?: 'asc' | 'desc'
  limit?: number
}

/**
 * 执行日志页带筛选的重查结果：与全局 liveSpans（总览全量口径）隔离，
 * 避免筛选结果污染其他页面的统计与列表
 */
export const liveLogsFiltered = ref<TraceSpan[]>([])
/** 本页被合并掉的网关行数（D19）：列表把同一调用的网关行与 Skill 行合并为一行展示。
    2026-10-18 用户走查「这类文案」：页码器不再据此写装配自述句，规则改住「类型」列 title
    （ExecLogs.vue 的 KIND_COL_TITLE）；本引用保留供列表装配与测试断言使用 */
export const liveLogsRowsMerged = ref(0)

/** 执行日志服务端查询 loading（首屏骨架屏用；与全局 liveLoading 区分，后者覆盖全量 boot） */
export const liveLogsLoading = ref(false)
/** P0 修复：执行日志查询失败标记（此前 try/finally 吞错 → 失败伪装成「暂无日志」） */
export const liveLogsError = ref('')
/** 后端 pagination.total（筛选口径全量条数，驱动状态条与页码器） */
export const liveLogsTotal = ref(0)
/** 服务端分页当前页；筛选/搜索/traceId 直达/每页条数变化时回到第 1 页，自动刷新保留当前页 */
export const liveLogsPage = ref(1)
/** 每页条数（传统分页方案 A：15/30/50/100，默认 30 对齐旧 LOGS_PAGE_SIZE；变更回第 1 页） */
export const liveLogsPageSize = ref(30)

/**
 * 分页纯函数：筛选口径总页数（total / pageSize 向上取整，至少 1 页）。
 * 替代旧 hasMorePages 行式追加判定——传统分页下「下一页可用」= page < totalPages。
 * pageSize 非法（0/负）收敛为 1，避免除零。
 */
export function totalPagesOf(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / Math.max(1, pageSize)))
}

/* 服务端查询串行化：同一时刻只发一个请求，期间的更新以最新参数重拉（last-wins），
   保证「翻页（替换当前页）」与「筛选重查（回第 1 页）」并发时状态一致 */
let logsQuerying = false
let logsQueryPending = false
let logsQuerySeq = 0
let logsQueryLatest: { query: SpanQuery; page: number } | null = null

/** 读数口径签名（排序不影响统计口径，剔除 sort/order）：窗口/筛选真正变化才作废旧读数——
 *  翻页、自动刷新（同查询）不闪「—」，时间范围/筛选一改立即把旧窗口数字作废（B22/F8-1） */
function logStatsKey(query: SpanQuery): string {
  const rest: Record<string, unknown> = { ...query }
  delete rest.sort
  delete rest.order
  return JSON.stringify(rest)
}
let lastLogStatsKey = ''

/**
 * 执行日志带筛选重查（传统分页方案 A）：
 * - page 缺省/1 = 回第 1 页（筛选/搜索/traceId/sessionId 直达、每页条数变更的语义）
 * - 翻页 = 请求对应 page 并整体替换列表（不再行式追加；「加载更多」已由页码器替代）
 * - 自动刷新传 liveLogsPage 即保留当前页（10s 刷新不再把页码重置回 1）
 */
export async function reloadLiveSpans(query: SpanQuery, page = 1): Promise<void> {
  /* 读数口径签名（剔除排序）：口径一变（窗口/筛选）立即作废旧读数，页首渲染「—」而不是他窗数字。
     必须在串行化「推迟」分支之前执行——被推迟的请求同样代表最新口径，在途的旧口径响应
     此后不得再把旧窗口数字回填（否则慢响应窗口内出现「新标签 + 旧窗口数字」的持续冲突，
     正是 B22/F8-1 的形态）。翻页/自动刷新（同口径）不置空，避免每次轮询读数闪空。 */
  const statsKey = logStatsKey(query)
  if (statsKey !== lastLogStatsKey) {
    liveLogStats.value = null
    lastLogStatsKey = statsKey
  }
  if (logsQuerying) {
    logsQueryLatest = { query, page }
    logsQueryPending = true
    return
  }
  logsQuerying = true
  const seq = ++logsQuerySeq
  liveLogsLoading.value = true
  liveLogsError.value = ''
  try {
    const res = await adminAgentsApi.getLogs({ limit: liveLogsPageSize.value, page, ...query })
    const body = res.data?.data ?? res.data ?? {}
    const items: RawLog[] = Array.isArray(body) ? body : body.items || body.logs || []
    const stats = body.stats as LiveLogStats | undefined
    /* 本页查询响应携带的 stats 即当前窗口/筛选口径（后端 statsWhere 与行查询同窗口）——
       页首 pills/成功率/告警条/「测试 N」入口与表格同源。后端必返 stats（platform.ts
       日志端点恒带），缺字段时置 null 而非保留旧窗口数字，页首回落「—」。
       仅在本次响应仍是最新口径时回填：已被更晚口径取代的旧响应不回填（等重拉）。 */
    if (statsKey === lastLogStatsKey) {
      liveLogStats.value = stats ?? null
      // 默认口径回写侧栏角标：角标与页面 KPI 读同一份 stats，不再一旧一新
      if (stats && isDefaultExecQuery(query)) liveExecWeekStats.value = stats
    }
    const rawTotal = body.pagination?.total ?? stats?.total ?? items.length
    const total = Number(rawTotal)
    if (Number.isFinite(total)) liveLogsTotal.value = total
    /* 传统分页：整页替换（下一页可达性由页码器按 page < totalPagesOf(total, pageSize) 判定）；
       网关/skill 并列行做执行日志专用合并（瀑布/链路视图不受影响）。
       preserveOrder：执行日志页排序由服务端显式执行（calledAt/durationMs），前端不得再按
       时间二次排序——否则点「耗时」排序后列表仍按时间降序、耗时列乱序（FN2）。 */
    const rawSpans = mapLogsToSpans(items, { preserveOrder: true })
    const mergedSpans = mergeGatewayPairsForExecLogs(rawSpans)
    /* D19：合并行数必须含 mapLogsToSpans 的首轮配对（同 traceId 的 skill+gateway → 1 行），
       只算 mergeGatewayPairsForExecLogs 二次合并时该阶段常为 0，note 恒空。
       items.length 为服务端本页原始记录数，mergedSpans.length 为最终渲染行数，
       差值即「被并入的网关记录数」。 */
    liveLogsRowsMerged.value = Math.max(0, items.length - mergedSpans.length)
    liveLogsFiltered.value = mergedSpans
    liveLogsPage.value = page
  } catch (error) {
    // P0 修复：失败必须可见（此前吞错导致首查失败显示「暂无日志」）
    liveLogsError.value = errMsg(error) || '执行日志加载失败'
    liveLogsFiltered.value = []
    liveLogsRowsMerged.value = 0
    liveLogsTotal.value = 0
    // 读数不可信：置空让页首显示「—」，不留上一窗口的成功率/失败数（失败伪装成「今天 0 条」的反面）
    liveLogStats.value = null
  } finally {
    logsQuerying = false
    liveLogsLoading.value = false
  }
  // 本次响应期间收到更新：旧响应可能已污染状态，以最新参数重拉保证一致
  if (seq !== logsQuerySeq || (logsQueryPending && logsQueryLatest)) {
    const latest = logsQueryLatest
    logsQueryPending = false
    logsQueryLatest = null
    if (latest) void reloadLiveSpans(latest.query, latest.page)
  }
}

/** 日志详情（展开行时拉真实 input/output + 重试尝试时间线；超长截断） */
export interface LogAttempt {
  promptAttemptNo: number
  transportAttemptNo: number
  maxAttempts: number
  provider: string
  routeSource: string
  model: string
  endpointHost: string
  success: boolean
  willRetry: boolean
  backoffMs: number | null
  statusCode: number | null
  errorCategory: string
  errorCode: string
  errorMessage: string
  durationMs: number
  timeoutMs: number
  promptTokens: number | null
  completionTokens: number | null
  /** 思考 token（2026-12-01）：与 TTFT 并读，区分“排队慢”与“思考多” */
  reasoningTokens?: number | null
  finishReason: string
  ttftMs?: number | null
  promptCacheHitTokens?: number | null
  promptCacheMissTokens?: number | null
}

export interface LogDetail {
  input?: string
  output?: string
  error?: string
  /** 主模型重试耗尽后实际降级到的来源模型(元数据回读;无降级为 null) */
  fallbackFrom?: string | null
  attempts: LogAttempt[]
  attemptCount: number
  maxAttempts: number
}

function mapAttempt(a: Record<string, unknown>): LogAttempt {
  return {
    promptAttemptNo: Number(a.promptAttemptNo || 1),
    transportAttemptNo: Number(a.transportAttemptNo || 1),
    maxAttempts: Number(a.maxAttempts || 1),
    provider: String(a.providerId || a.providerType || ''),
    routeSource: String(a.routeSource || ''),
    model: String(a.resolvedModel || a.responseModel || ''),
    endpointHost: String(a.endpointHost || ''),
    success: !!a.success,
    willRetry: !!a.willRetry,
    backoffMs: a.backoffMs != null ? Number(a.backoffMs) : null,
    statusCode: a.statusCode != null ? Number(a.statusCode) : null,
    errorCategory: String(a.errorCategory || ''),
    errorCode: String(a.errorCode || ''),
    errorMessage: String(a.errorMessage || ''),
    durationMs: Number(a.durationMs || 0),
    timeoutMs: Number(a.effectiveTimeoutMs || a.configuredTimeoutMs || 0),
    promptTokens: a.promptTokens != null ? Number(a.promptTokens) : null,
    completionTokens: a.completionTokens != null ? Number(a.completionTokens) : null,
    reasoningTokens: a.reasoningTokens != null ? Number(a.reasoningTokens) : null,
    finishReason: String(a.finishReason || ''),
    ttftMs: a.ttftMs != null ? Number(a.ttftMs) : null,
    promptCacheHitTokens: a.promptCacheHitTokens != null ? Number(a.promptCacheHitTokens) : null,
    promptCacheMissTokens: a.promptCacheMissTokens != null ? Number(a.promptCacheMissTokens) : null
  }
}

export async function fetchLogDetail(id: string): Promise<LogDetail> {
  const res = await adminAgentsApi.getLogDetail(id)
  const body = res.data?.data ?? res.data ?? {}
  // 新结构：{ log, attempts }；兼容旧平铺
  const d = (body.log || body) as Record<string, unknown>
  const rawAttempts: Record<string, unknown>[] = Array.isArray(body.attempts) ? body.attempts : body.attempts ? [body.attempts] : []
  const cap = (v: unknown): string | undefined => {
    if (v == null) return undefined
    const s = typeof v === 'string' ? v : JSON.stringify(v, null, 2)
    return s.length > 4000 ? `${s.slice(0, 4000)}\n…（已截断，共 ${s.length} 字符）` : s
  }
  return {
    input: cap(d.input),
    output: cap(d.output),
    error: cap(d.errorMessage || d.error || undefined),
    fallbackFrom: typeof d.fallbackFrom === 'string' ? d.fallbackFrom : null,
    attempts: rawAttempts.map((a) => mapAttempt(a as Record<string, unknown>)),
    attemptCount: Number(d.attemptCount || rawAttempts.length || 1),
    maxAttempts: Number(d.maxAttempts || rawAttempts[0]?.maxAttempts || 1)
  }
}

/* ================= Skill 注册表 ================= */
type SkillStatSource = 'prompt_call_logs' | 'agent_call_logs' | 'none'

interface RawSkill {
  skillId?: string
  id?: string
  name?: string
  displayName?: string
  category?: string
  tier?: string
  description?: string
  agentId?: string | null
  agentName?: string | null
  stats?: { callCount?: number; successRate?: number; avgLatency?: number; lastCalledAt?: string; source?: SkillStatSource }
  runtime?: { stats?: { callCount?: number; successRate?: number; avgLatency?: number; lastCalledAt?: string; source?: SkillStatSource } }
}

export interface LiveSkillProfile {
  id: string
  name: string
  category: string
  agentId: string
  agentName?: string
}

export const liveSkillProfiles = ref<LiveSkillProfile[]>([])
/** 外挂能力 Skill 档案（主目录排除，但抽屉/外挂页需要名称等基本信息） */
export const liveExtraProfiles = ref<LiveSkillProfile[]>([])
/** Skill id → 目录里的中文显示名（2026-10-23 运营视角：总览/成本页此前直接印
    teaching-turn、simulation-goal-dialogue 这类内部 id）。
    目录未加载或未登记时回落 id 本身——宁可见旧读法，也不留空白。 */
export function skillDisplayName(idOrAgentId: string): string {
  const key = String(idOrAgentId || '').replace(/^(?:skill|agent):/, '')
  if (!key) return ''
  const hit = liveSkillProfiles.value.find((p) => p.id === key)
    || liveExtraProfiles.value.find((p) => p.id === key)
  return hit?.name && hit.name !== key ? hit.name : key
}

/** id 是否在 Skill 目录（含外挂能力）里——调用日志里的 agentId 不一定带 `skill:` 前缀：
    teaching-turn 这类「既是 Agent 又是 Skill」的调用方会记成裸 id，但它的 Skill 详情页
    真实存在（/admin/overview?view=skill&id=teaching-turn）。总览据此决定行能不能点。 */
export function isKnownSkillId(idOrAgentId: string): boolean {
  const key = String(idOrAgentId || '').replace(/^(?:skill|agent):/, '')
  if (!key) return false
  return liveSkillProfiles.value.some((p) => p.id === key)
    || liveExtraProfiles.value.some((p) => p.id === key)
}
/** Skill 目录统计时间窗口（默认 7d，历史失败不永久红点） */
export const liveSkillStatsRange = ref<'all' | '24h' | '7d' | '30d'>('7d')

async function fetchLiveSkills(): Promise<Record<string, SkillStat>> {
  const res = await adminSkillsApi.getSkills({ range: liveSkillStatsRange.value })
  const body = res.data?.data ?? res.data ?? {}
  const items: RawSkill[] = Array.isArray(body) ? body : body.skills || body.items || []

  const statsMap: Record<string, SkillStat> = {}
  const profiles: LiveSkillProfile[] = []
  const extras: LiveSkillProfile[] = []

  for (const s of items) {
    const id = s.skillId || s.id || s.name || ''
    if (!id) continue
    const st = s.stats || s.runtime?.stats || {}
    const calls = Number(st.callCount || 0)
    const rate = Number(st.successRate ?? 1)
    statsMap[id] = {
      calls,
      errors: calls > 0 ? Math.round(calls * (1 - rate)) : 0,
      avgMs: Number(st.avgLatency || 0),
      lastAt: st.lastCalledAt ? timeAgo(st.lastCalledAt) : '从未',
      lastCalledAt: st.lastCalledAt ? String(st.lastCalledAt) : undefined,
      source: st.source
    }
    // 主目录档案：排除外挂能力 Skill（与生产 AgentRegistry 同口径）；外挂档案单独保留
    if (isExtraSkill(id)) {
      extras.push({
        id,
        name: s.displayName || s.description || id,
        category: s.category || s.tier || 'skill',
        agentId: s.agentId || '',
        agentName: s.agentName || ''
      })
      continue
    }
    profiles.push({
      id,
      name: s.displayName || s.description || id,
      category: s.category || s.tier || 'skill',
      agentId: s.agentId || '',
      agentName: s.agentName || ''
    })
  }

  liveExtraProfiles.value = extras

  liveSkillProfiles.value = profiles
  return statsMap
}

/* ================= 总览 ================= */
/** KPI 稳定键：展示名/顺序可变，跳转与跨卡取数按身份匹配（2026-10-24 审计） */
export type KpiKey = 'todayCalls' | 'todaySuccessRate' | 'activeUsers' | 'goalConversations'
export interface LiveOverviewFull {
  tone: 'ok' | 'warn' | 'bad' | 'muted'
  score: number | null
  headline: string
  subline: string
  /* key = 稳定标识（跳转目标按它匹配，不按可改的展示名/数组下标） */
  kpis: { key: KpiKey; label: string; value: string; /** 数值行内分解注记（2026-12-08 外部走查 P0-3）：同一条读数拆开看，进卡面；与 foot（进 tooltip）同源 */ valueNote?: string; foot: string; hint: string; note?: string; trend?: { pct: string; up: boolean } }[]
  wrapup: {
    sampleSize: number
    summaryModel: number
    summaryFallback: number
    evaluationModel: number
    evaluationAiFallback: number
    evaluationFailed: number
  }
  pulse: { label?: string; calls: number; issue: number }[]
  totalCalls: number
  /** 全量副口径：24h 调用总数（含虚拟/测试账号） */
  totalCallsAll?: number
  totalIssues: number
  peak: string
  usage: {
    calls7d: number
    failed7d: number
    /** 执行日志同窗失败行数（全部账号、含网关层）：failed7d 是它的子集，两者可并存但要标范围 */
    logFailed7d?: number
    totalTokens7d: number
    models7d: { model: string; calls: number; tokens: number }[]
    failures7d: { category: string; count: number }[]
    /** 全量副口径（含虚拟/测试账号，供标注对比） */
    calls7dAll?: number
    totalTokens7dAll?: number
    /** 今日预估成本（USD，真实用户）：无 token 行为 0；有调用但全部未定价为 null */
    todayCostUsd?: number | null
    todayCostPricingKnown?: boolean
    todayCostCalls?: number
    todayCostMissingCalls?: number
    todayCostUsdAll?: number | null
  }
  trend: { date: string; total: number; completed: number }[]
  /** G1：近 7 天每日调用/失败趋势（总览新增卡） */
  trend7d: { date: string; calls: number; failed: number }[]
  /** G4：近 7 天 Top Skill 活跃榜 */
  topSkills: { agentId: string; calls: number; failed: number }[]
  /** G2/G3：近 7 天每日新增注册 / 活跃用户 */
  growth7d: { date: string; newUsers: number; activeUsers: number }[]
  /** 7 日去重活跃人数（跨天同一学习者只计一次）；后端未下发时缺省 */
  activeUsers7d?: number
  feed: { text: string; time: string; tone: 'ok' | 'warn' | 'bad' | 'muted'; ts?: number; errorCategory?: string; agentId?: string }[]
  /** 动态域取数失败标记（2026-11-22 审计 P2）：catch(() => null) 曾把失败吞成空 feed，
   *  页面渲染「近 24h 暂无动态」假空态，与待办卡的失败数同屏矛盾。 */
  feedFailed?: boolean
  /** 今日失败数（结构化下发，2026-11-22 拆雷）：成功率字段缺失（统计不可用）时为
   *  undefined——此前 Overview 靠正则解析「今日成功率」KPI foot 的 `失败 N` 文案驱动
   *  「今日失败」待办行，改一个措辞待办就无声归 0。 */
  todayFailed?: number
  actions: { text: string; link: string; tone: 'bad' | 'warn'; agentId: string }[]
  /** 教学闭环条（原型 .loop）各环规模：overview/stats 直传，零额外请求。
      教学回合/记忆复习两环另有独立数据源（会话列表 total / memory-review due），由页面侧补齐。 */
  loop: { conversationsActive: number; pathsActive: number; pathsFailed: number }
}

export const liveOverviewFull = ref<LiveOverviewFull | null>(null)

/** 总览动态是否隐藏虚拟/测试账号（前端开关，直接传给后端 activity 端点） */
export const overviewHideTest = ref(true)

export interface OverviewHead {
  tone: 'ok' | 'warn' | 'bad' | 'muted'
  score: number | null
  headline: string
  subline: string
}

/**
 * 近 24h 逐小时脉搏 → 「最近真实活动 HH:00（约 N 小时前）」一句话（评审 P2 recency）。
 * pulse 为后端滚动窗口（index 0 = 23h 前，末位 = 当前小时；label 为 'HH:00'），
 * 取最后一个 calls > 0 的桶；全空（24h 无调用）→ null，调用方不渲染（不拿「—」冒充时间）。
 * 无 label 的桶回退下标小时（与 peak 兜底同规则）。
 */
export function recentActivityText(pulse: { label?: string; calls: number }[]): string | null {
  for (let i = pulse.length - 1; i >= 0; i--) {
    const b = pulse[i]
    if (!b || !(b.calls > 0)) continue
    const label = b.label || `${String(i).padStart(2, '0')}:00`
    const hoursAgo = pulse.length - 1 - i
    const when = hoursAgo <= 0 ? '1 小时内' : hoursAgo === 1 ? '约 1 小时前' : `约 ${hoursAgo} 小时前`
    return `最近真实活动 ${label}（${when}）`
  }
  return null
}

/**
 * 头部结论（P0-2：健康环口径修复）。
 * - score = 今日真实成功率，无下限钳制（5.3% 就显示 5.3%）；
 * - 今日 0 调用 → score null（环显示「—」，与 KPI 卡一致），不再显示 100；
 * - 成功率 <80% 且失败 >=3 次 → tone 'bad'（红色环高亮）。
 * - todayCallsAll：今日全量调用（含虚拟/测试）。真实 0 但全量 >0 时，结论如实说明「0 的原因」，
 *   避免「明明有调用却显示空闲」的误解（R3 修复）。
 */
export function buildOverviewHead(input: {
  todayCalls: number
  todaySuccessRate: number
  todayFailed: number
  activeUsers: number
  todayCallsAll?: number
}): OverviewHead {
  const { todayCalls, todaySuccessRate, todayFailed, activeUsers } = input
  const todayCallsAll = Number(input.todayCallsAll || 0)
  const todayOnlySimulated = todayCalls === 0 && todayCallsAll > 0
  const warnByRate = todayCalls >= 20 && todaySuccessRate < 90
  const warnByFailures = todayFailed > 0 && todayFailed >= 3
  const badByRate = todaySuccessRate < 80 && todayFailed >= 3
  // 结论行只写状态词，不带读数（2026-10-22 用户：标题就是「需要关注」，其他内容放明细行）
  const rateAttentionHeadline = '需要关注'
  /* todayFailed = 未成功（含超时）——超时是失败的原因分类，所以本句已经覆盖了「全是超时」的
     那一天，不需要再单独列超时读数（单列会与同屏「今日调用 · 超时 N」重复报同一件事）。 */
  const rateAttentionSubline = `今日 ${todayCalls} 次调用 · ${todayFailed} 次失败。`
  if (todayCalls === 0) {
    if (todayOnlySimulated) {
      return { tone: 'muted', score: null, headline: '真实用户暂无调用', subline: '今日无真实用户调用。虚拟学习者的模拟调用在「虚拟学习者」页单独统计。' }
    }
    return activeUsers === 0
      ? { tone: 'muted', score: null, headline: '系统空闲', subline: '今日尚无调用，等待学习者开始。' }
      : { tone: 'muted', score: null, headline: '今日暂无调用', subline: `今日 ${activeUsers} 人活跃，尚无 Agent 调用。` }
  }
  if (badByRate) {
    return {
      tone: 'bad',
      score: todaySuccessRate,
      headline: rateAttentionHeadline,
      subline: rateAttentionSubline
    }
  }
  if (warnByRate && !warnByFailures) {
    // 低成功率是唯一异常：成功率即元凶，headline 带真实值（bad 同款口径）
    return {
      tone: 'warn',
      score: todaySuccessRate,
      headline: rateAttentionHeadline,
      subline: rateAttentionSubline
    }
  }
  if (warnByFailures) {
    // 失败量触发（成功率可能仍健康）：headline 指认真实触发因，不复述 KPI 卡里
    // 健康的成功率——文案归因错误 + 逐字重复（2026-10-03 用户反馈「文案重复」）
    return {
      tone: 'warn',
      score: todaySuccessRate,
      headline: '需要关注',
      subline: `今日 ${todayCalls} 次调用 · 成功率 ${todaySuccessRate}%。`
    }
  }
  return { tone: 'ok', score: todaySuccessRate, headline: '运行平稳', subline: `今日 ${todayCalls} 次调用 · ${activeUsers} 人活跃。` }
}

async function fetchLiveOverview(): Promise<OverviewHead> {
  const [statsRes, activityRes, trendRes] = await Promise.all([
    /* 总览 KPI 与「隐藏测试账号」开关同一口径（2026-12-05 口径走查）：
       此前 getStats() 不带参数，后端固定按非虚拟口径算，而同页的学习路径 / 目标对话
       列表默认排除测试账号——实测「路径进行中」总览 51 / 列表 24，翻一倍。
       现在开关同时驱动 KPI 与事件流，两边对得上。 */
    adminDashboardApi.getStats(overviewHideTest.value),
    adminDashboardApi.getActivity(30, overviewHideTest.value).catch(() => null),
    adminGoalConversationsApi.getStats().catch(() => null)
  ])
  const stats = statsRes.data?.data ?? statsRes.data ?? {}
  const agents = stats.agents || {}
  const users = stats.users || {}
  const learning = stats.learning || {}
  const conv = stats.conversations || {}

  // 指标一律带时间窗口：头部结论只用今日数据（累计值仅作副文案）
  const todayCalls = Number(agents.todayCalls || 0)
  const todayCallsAll = Number(agents.todayCallsAll || 0)
  /* 虚拟/测试调用独立口径：后端 overview/stats 已返回（总览不展示，预留供「虚拟学习者」仿真看板使用） */
  // 后端可能返回字符串或非法值（0/0 场景），统一收敛为有限数
  /* 2026-11-22 审计 P3：字段缺失时原兜底 100 会把「没读到」渲染成「100% 健康」。
     下游 head 构建保留旧兜底（避免改头部结论语义），但 KPI 卡显「—」+ foot 披露。 */
  const todaySuccessRateMissing = agents.todaySuccessRate == null || !Number.isFinite(Number(agents.todaySuccessRate))
  const todaySuccessRate = Number.isFinite(Number(agents.todaySuccessRate ?? 100)) ? Number(agents.todaySuccessRate ?? 100) : 100
  /* 今日「失败」= 未成功（含超时），由成功率反推——与总览 usage.failed7d / 失败归因同一口径
     （platform-overview-stats.test.ts 固化了「归因之和 == failed7d，无分叉」这条不变式）。
     超时是失败的一个原因分类（provider_timeout 桶），不是并列的第三档，所以这里不减 todayTimeouts。 */
  const todayFailed = Math.max(0, Math.round(todayCalls * (1 - todaySuccessRate / 100)))
  const activeUsers = Number(users.activeToday || 0)

  /* 头部结论：基于今日窗口 + 样本量门槛（今日调用 <20 时只看失败绝对数），
     避免历史失败永久粘住"需要关注"，也避免低流量单次失败误报 */
  const head = buildOverviewHead({ todayCalls, todaySuccessRate, todayFailed, activeUsers, todayCallsAll })

  /* 旧「学习漏斗」funnel / rates 已删（2026-10-14 KPI 审计）：全仓无消费方——它们算出的
     五段漏斗与逐段比率没有任何模板/脚本读取，属死数据；首页读数现走 Overview.vue 的
     「教学闭环」五段 + KPI 卡带，不经过本 ref。 */
  /* 24h 脉搏（后端已按小时聚合的滚动窗口：index 0 = 23h 前，每桶带 label 'HH:00'）；
     空数据不回退全量累计，避免时间口径错位；demo 模式另走壁钟数组，与本块无关 */
  const last24h: { label?: string; total?: number; error?: number; timeout?: number }[] = agents.last24h || []
  const pulse = last24h.length
    ? last24h.map((b) => ({ label: b.label, calls: Number(b.total || 0), issue: Number(b.error || 0) + Number(b.timeout || 0) }))
    : Array.from({ length: 24 }, () => ({ label: undefined, calls: 0, issue: 0 }))
  const totalIssues = pulse.reduce((a, b) => a + b.issue, 0)
  const peakIdx = pulse.reduce((mi, b, i) => (b.calls > (pulse[mi]?.calls || 0) ? i : mi), 0)
  // 高峰小时直接用后端 label（滚动窗口下标 ≠ 壁钟小时）；兜底下标仅用于无 label 的桶
  const peakFallback = pulse[peakIdx]?.calls
    ? pulse[peakIdx].label || `${String(peakIdx).padStart(2, '0')}:00`
    : '—'
  // P0-1：后端已全量聚合（last24hTotal/last24hPeak 为权威值），前端求和/推断仅作旧缓存兜底
  const pulseCalls24hRaw = Number(agents.last24hTotal)
  const pulseCalls24h = Number.isFinite(pulseCalls24hRaw) ? pulseCalls24hRaw : pulse.reduce((a, b) => a + b.calls, 0)
  const peak = pulseCalls24h > 0 ? String(agents.last24hPeak || '') || peakFallback : '—'

  /* 动态（excludeTest 已由后端过滤虚拟/测试账号；异常事件优先置顶，
     普通事件在后；时间窗 = 后端近 24h） */
  const act = activityRes?.data?.data ?? {}
  const feed: LiveOverviewFull['feed'] = []
  for (const f of act.recentFailures || []) {
    const cat = String(f.errorCategory || f.errorCode || 'error')
    const agent = String(f.agentId || '未知节点').replace(/^skill:/, '')
    feed.push({
      // 首层不裸透英文枚举（Overview P2）：provider_timeout → 「上游超时」；未知枚举回退原文
      text: `执行失败：${agent}（${errorCategoryText(cat)}）`,
      time: timeAgo(f.calledAt),
      ts: new Date(f.calledAt).getTime(),
      tone: 'bad',
      errorCategory: cat,
      agentId: f.agentId
    })
  }
  for (const u of act.recentUsers || []) {
    feed.push({ text: `新用户注册：${u.email || u.name}`, time: timeAgo(u.createdAt), ts: new Date(u.createdAt).getTime(), tone: 'muted' })
  }
  for (const s of act.recentSessions || []) {
    const title = String(s.subject || s.topic || '')
    const label = title || shortId(String(s.id || ''))
    feed.push({ text: `教学会话：${label}`, time: timeAgo(s.createdAt || s.updatedAt), ts: new Date(s.createdAt || s.updatedAt).getTime(), tone: 'ok' })
  }
  for (const t of act.completedTasks || []) {
    feed.push({ text: `任务完成：${t.title || t.id}`, time: timeAgo(t.completedAt || t.updatedAt), ts: new Date(t.completedAt || t.updatedAt).getTime(), tone: 'ok' })
  }
  // 异常（bad/warn）置顶，组内按时间倒序；普通事件随后（前端折叠展示）
  const toneRank = (t: string) => (t === 'bad' ? 0 : t === 'warn' ? 1 : 2)
  feed.sort((a, b) => {
    const r = toneRank(a.tone) - toneRank(b.tone)
    if (r !== 0) return r
    return (b.ts ?? 0) - (a.ts ?? 0)
  })
  // 动态去重：同文案事件（如同一失败调用重复上报的 caller_abort）只保留最新一条，
  // 避免"3 张相同卡"占满动态流（排序已在上面完成，此处按首现即最新）
  const feedDeduped = new Map<string, LiveOverviewFull['feed'][number]>()
  for (const f of feed) {
    if (!feedDeduped.has(f.text)) feedDeduped.set(f.text, f)
  }

  /* 待办：失败最多的节点。2026-10-28 数据审计 P1：改用后端全量 by-agent 失败聚合
     （/agents/logs stats.byAgentErrors，与执行日志页「失败（N）」、角标落地页同源）——
     此前 200 行采样把 goal-conversation 报成 18（全量 66）、api-gateway 报成 3（全量 1789）。
     旧后端没有该字段时回退采样口径，且必须带「按最近 N 条」标注，不得冒充全量。 */
  const fullByAgent = liveBootLogStats.value?.byAgentErrors ?? []
  const actions = fullByAgent.length
    ? fullByAgent.slice(0, 2).map((a) => ({
        text: `${a.agentId} 近 7 天失败 ${a.count} 次`,
        link: '排查执行日志',
        tone: 'bad' as const,
        agentId: a.agentId
      }))
    : (() => {
        const byAgent = new Map<string, number>()
        for (const s of liveSpans.value || []) {
          if (s.status === 'err') byAgent.set(s.agent, (byAgent.get(s.agent) || 0) + 1)
        }
        return [...byAgent.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 2)
          .map(([agentId, count]) => ({
            text: `${agentId} 近 7 天失败 ${count} 次（按最近 ${LIVE_SPANS_SAMPLE_LIMIT} 条调用统计）`,
            link: '排查执行日志',
            tone: 'bad' as const,
            agentId
          }))
      })()

  /* KPI 行：纯真实用户口径（R4：总览回归「真实用户看板」，虚拟/模拟数据不混入；
     真实 0 显示 0，非数值才显示 —；0 原因给一句导航提示，不展示虚拟数字）。
     结构对齐原型 kpi：label / 大数值 / ▲▼趋势 + foot / hint 进悬停 tooltip——
     口径注释（含虚拟/测试全量、总用户口径）不再占 foot 正文。
     趋势 = 昨日同时刻窗口对照（今日 00:00→now vs 昨日同长窗口），
     不与昨日全日直接比（部分窗口失真，2026-10-01 凌晨 ▼-97% 实证）；
     基线 0 无对照 → 不给百分比，foot 落「昨日同时刻无对照」。 */
  const fmt = (n: number, suffix = '') => (Number.isFinite(n) ? `${n}${suffix}` : '—')
  const todayOnlySimulated = todayCalls === 0 && todayCallsAll > 0
  const trendOf = (cur: number, base: number) => {
    if (!(cur > 0) || !(base > 0)) return undefined
    const pct = ((cur - base) / base) * 100
    const pctStr = Number.isInteger(pct) ? String(pct) : pct.toFixed(1)
    return { pct: `${pct >= 0 ? '+' : ''}${pctStr}%`, up: pct >= 0 }
  }
  const baseNote = (hasTrend: boolean) => (hasTrend ? '较昨日同时刻' : '昨日同时刻无对照')
  const todayTimeoutsN = Number(agents.todayTimeouts || 0)
  const callsTrend = trendOf(todayCalls, Number(agents.todayCallsBaseline || 0))
  const activeTrend = trendOf(activeUsers, Number(users.activeTodayBaseline || 0))
  const kpis = [
    {
      key: 'todayCalls' as const,
      label: '今日调用',
      value: fmt(todayCalls),
      trend: callsTrend,
      foot: [todayTimeoutsN > 0 ? `超时 ${todayTimeoutsN}` : null, baseNote(!!callsTrend)].filter(Boolean).join(' · '),
      /* 2026-10-19 用户走查「KPI hint 在报读数」：卡面副行只留口径短语（范围/分母/筛选），
         读数（含虚拟与测试的对照值、活跃 Skill 数）随趋势与 foot 一并进 tooltip 长释——
         家法与 OpsContent「hint = 一短句可见口径」一致，卡面不再同时出现两个不同量纲的数。
         「N 个 Skill 近 24h 有调用」从「进行中对话」卡迁来（2026-10-14 KPI 审计）：它是
         平台活跃面的事实，挂在本卡（平台用量）才算同域。 */
      /* 2026-10-21 用户「除了 kpi 面板，其他地方也有这种文案」：副行里的视角复述
         （「只统计真实用户」）撤掉——右上角真实/测试开关已表达；留「非全日」这条
         会改变读数理解的完整性说明 */
      hint: '',
      note: [
        todayCallsAll > todayCalls ? `若含虚拟与测试共 ${fmt(todayCallsAll)} 次` : '',
        `${fmt(Number(agents.activeAgents24h || 0))} 个 Skill 近 24h 有调用`,
      ].filter(Boolean).join(' · '),
    },
    {
      key: 'todaySuccessRate' as const,
      label: TERMS.healthScore,
      value: todayCalls > 0 && !todaySuccessRateMissing ? `${todaySuccessRate}%` : '—',
      /* 2026-12-08 走查：卡面原只写「失败 N」，与下方闭环「课后评估 24 次总结里失败 6」
         及待处理「今日失败 2 次」并排时，三个失败数分母各不相同却都不写在可见位，
         人第一眼 97.4%、右移两屏看到「失败 6」会怀疑数字对不上。
         分母写进价值行（valueNote，读数自证），不另加解释型文案；foot 仍留完整句进 tooltip。 */
      valueNote: todaySuccessRateMissing
        ? ''
        : todayCalls > 0
          ? `/ ${fmt(todayCalls)} 次`
          : '',
      foot: todaySuccessRateMissing
        ? '成功率未取到'
        : todayCalls > 0
          ? `今日 ${fmt(todayCalls)} 次调用${todayFailed > 0 ? ` · 失败 ${todayFailed}` : ' · 无失败'}`
          : todayFailed > 0
            ? `失败 ${todayFailed}（今日无真实调用）`
            : todayOnlySimulated ? '今日无真实调用' : '无失败',
      hint: '',
    },
    {
      key: 'activeUsers' as const,
      label: '用户活跃',
      value: fmt(activeUsers),
      trend: activeTrend,
      foot: `今日新增 ${fmt(Number(users.newToday || 0))} · ${baseNote(!!activeTrend)}`,
      hint: '',
      /* 口径注（2026-12-05）：后端 total 现在与业务列表页同口径——排除虚拟学习者**与**
         测试/审计账号（随总览「隐藏测试」ref 下发 excludeTest）。此前写的是「不含虚拟学习者」，
         而当时后端只排虚拟、把 66 个 vcheck_/e2e_ 回归账号算进了总用户。
         范围不写清时，与下方教学会话去重读数并排会被读成同一口径。 */
      note: `总用户 ${users.total ?? 0} · 不含虚拟与测试账号`,
    },
    {
      // P2 文案纠偏：原「系统活跃」与值错位（值=进行中目标对话数快照），名实相符改为「进行中对话」。
      // 2026-10-14（KPI 审计）：副文当时仍是「系统活跃」时代的残留（N Skill 近 24h 有调用），
      // 与「目标对话」跨域；该事实已迁到「今日调用」悬停说明，此处换回同域读数。
      // 2026-10-15（KPI 审计）：本卡的「进行中」值与下方「教学闭环」首环（目标对话 `N 进行中`）
      // 同源同数（都取 conv.active），同屏复读三处（KPI 值 + 闭环环 + 该环 title）。
      // 闭环卡是本页招牌块，把「进行中」留给它单源承载；本卡改读会话总量这个 KPI 级读数，
      // 与另三张（今日调用/成功率/用户活跃）同为「总量」量纲，不再是闭环的一个子读数。
      key: 'goalConversations' as const,
      label: '目标对话',
      value: fmt(Number(conv.active || 0) + Number(conv.completed || 0) + Number(conv.cancelled || 0)),
      // 2026-11-11（困惑测试 #4）：原 foot 单抛「累计完成 6 个」，与卡面 9 并排读成自相矛盾；
      // 改在卡根 title 里给构成式（hint 只进 title，不在卡内渲染），foot 不再重复其中一项。
      foot: Number(conv.cancelled || 0) > 0 ? `已取消 ${fmt(Number(conv.cancelled || 0))} 个` : '',
      hint: `共 ${fmt(Number(conv.active || 0) + Number(conv.completed || 0) + Number(conv.cancelled || 0))} 个 = 进行中 ${fmt(Number(conv.active || 0))} + 已完成 ${fmt(Number(conv.completed || 0))} + 已取消 ${fmt(Number(conv.cancelled || 0))}`,
    },
  ]

  /* 总结产出质量：wrapup 生成链路健康度（model / fallback / failed） */
  const wrap = (stats.agents?.wrapup || {}) as Record<string, number>
  const wrapup = {
    sampleSize: Number(wrap.sampleSize || 0),
    summaryModel: Number(wrap.summaryModel || 0),
    summaryFallback: Number(wrap.summaryFallback || 0),
    evaluationModel: Number(wrap.evaluationModel || 0),
    evaluationAiFallback: Number(wrap.evaluationAiFallback || 0),
    evaluationFailed: Number(wrap.evaluationFailed || 0),
  }

  /* 近 7 天 LLM 用量与失败归因 */
  const usageRaw = (stats.usage || {}) as {
    calls7d?: number
    failed7d?: number
    logFailed7d?: number
    totalTokens7d?: number
    models7d?: { model: string; calls: number; tokens: number }[]
    failures7d?: { category: string; count: number }[]
    calls7dAll?: number
    totalTokens7dAll?: number
    todayCostUsd?: number | null
    todayCostPricingKnown?: boolean
    todayCostCalls?: number
    todayCostMissingCalls?: number
    todayCostUsdAll?: number | null
  }
  const usage = {
    calls7d: Number(usageRaw.calls7d || 0),
    failed7d: Number(usageRaw.failed7d || 0),
    // 旧快照没有这个字段：留 undefined，页面据此把「同窗共 N 次」那句省略，不显 0
    logFailed7d: usageRaw.logFailed7d === undefined ? undefined : Number(usageRaw.logFailed7d || 0),
    totalTokens7d: Number(usageRaw.totalTokens7d || 0),
    models7d: (usageRaw.models7d || []).slice(0, 5),
    failures7d: (usageRaw.failures7d || []).slice(0, 5),
    calls7dAll: Number(usageRaw.calls7dAll || 0),
    totalTokens7dAll: Number(usageRaw.totalTokens7dAll || 0),
    // 成本三态：number=已定价金额，null=有调用但单价未配置，undefined=旧快照未下发
    todayCostUsd: usageRaw.todayCostUsd === null
      ? null
      : Number.isFinite(Number(usageRaw.todayCostUsd)) ? Number(usageRaw.todayCostUsd) : undefined,
    todayCostPricingKnown: usageRaw.todayCostPricingKnown !== false,
    todayCostCalls: Number(usageRaw.todayCostCalls || 0),
    todayCostMissingCalls: Number(usageRaw.todayCostMissingCalls || 0),
    todayCostUsdAll: usageRaw.todayCostUsdAll === null
      ? null
      : Number.isFinite(Number(usageRaw.todayCostUsdAll)) ? Number(usageRaw.todayCostUsdAll) : undefined,
  }

  /* 近 7 天目标对话趋势（目标澄清量，含完成数） */
  const trendRaw = ((trendRes?.data?.data ?? {}) as { dailyStats?: { date: string; total: number; completed: number }[] }).dailyStats || []
  const trend = trendRaw
    .map((d) => ({ date: d.date, total: Number(d.total || 0), completed: Number(d.completed || 0) }))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-7)

  liveOverviewFull.value = {
    ...head,
    kpis,
    wrapup,
    pulse,
    // 脉搏卡展示 24h 汇总；与健康分（今日窗口）分离，避免时间口径混用
    totalCalls: pulseCalls24h,
    totalIssues,
    peak,
    usage,
    trend,
    trend7d: (stats.agents?.trend7d || []).slice(0, 7),
    topSkills: (stats.agents?.topSkills || []).slice(0, 5),
    growth7d: (stats.users?.growth7d || []).slice(0, 7),
    activeUsers7d: Number.isFinite(Number(stats.users?.activeUsers7d))
      ? Number(stats.users.activeUsers7d)
      : undefined,
    feed: [...feedDeduped.values()].slice(0, 12),
    feedFailed: !activityRes,
    /* 统计不可用（成功率缺字段）时不给数字：undefined 让消费方走「没有已发布读数」分支，
       不冒充 0（2026-11-22 拆雷：Overview「今日失败」待办行改读本字段） */
    todayFailed: todaySuccessRateMissing ? undefined : todayFailed,
    actions,
    loop: {
      conversationsActive: Number(conv.active || 0),
      pathsActive: Number(learning.activePaths || 0),
      pathsFailed: Number(learning.failedPaths || 0)
    }
  }
  return head
}

/* ================= 用户 ================= */
export interface LiveUser {
  id: string
  name: string
  email: string
  isAdmin: boolean
  /** 数据隔离标记（includeTest=true 时供前端灰标） */
  isVirtualLearner: boolean
  isTestAccount: boolean
  xp: number
  currentLevel: string
  lastLoginAt: string | null
  createdAt: string
  paths: number
  sessions: number
}

export const liveUsers = ref<LiveUser[]>([])

/** 后端用户总数（分页 total；前端全量加载，仅超 LIVE_LIST_FULL_LIMIT 时截断，用于截断提示） */
export const liveUsersTotal = ref(0)

/** 列表「全量加载」上限：客户端排序/聚合需要全量数据；超过此数仍会截断（状态条「已截断」提示）。
 *  取值权衡：这些管理列表按「客户端全量 + 本地筛选/排序/分页」架构，故一次性拉全量；
 *  规模真超出时再评估改为服务端分页。 */
const LIVE_LIST_FULL_LIMIT = 1000

/** 账号列表 = 全部非虚拟账号（2026-10-21 用户拍板「没有测试，测试只是备注」）：
 *  虚拟学习者归自己的域不进本页；测试/审计账号照常列出、行内带备注，不再有视角开关。 */
async function fetchLiveUsers(): Promise<void> {
  const res = await adminUsersApi.getUsers({ limit: LIVE_LIST_FULL_LIMIT })
  const body = res.data?.data ?? res.data ?? {}
  const items = body.users || body.items || []
  liveUsersTotal.value = Number(body.pagination?.total || items.length)
  liveUsers.value = items.map((u: Record<string, unknown>) => ({
    id: String(u.id),
    name: String(u.name || u.email || u.id),
    email: String(u.email || ''),
    isAdmin: !!u.isAdmin,
    isVirtualLearner: !!u.isVirtualLearner,
    isTestAccount: !!u.isTestAccount,
    xp: Number(u.xp || 0),
    currentLevel: String(u.currentLevel || ''),
    lastLoginAt: (u.lastLoginAt as string) || null,
    createdAt: String(u.createdAt || ''),
    paths: Number((u._count as Record<string, number>)?.learning_paths || 0),
    sessions: Number((u._count as Record<string, number>)?.teaching_sessions || 0)
  }))
}

/** 账号域重拉（口径切换退役后只剩显式刷新：创建/恢复/删除后用） */
export async function refreshLiveUsers(): Promise<void> {
  await fetchLiveUsers()
}

/** 学习者域重拉（批量重算后用） */
export async function refreshLiveLearners(): Promise<void> {
  await fetchLiveLearners()
}

export async function liveCreateUser(data: { name: string; email: string; password: string; admin: boolean }): Promise<void> {
  await adminUsersApi.createUser({
    name: data.name,
    email: data.email,
    password: data.password,
    isAdmin: data.admin,
    role: data.admin ? 'admin' : 'user'
  })
  /* 写已成功即成功收口：列表刷新失败不能反过来把「创建成功」报成创建失败 */
  try {
    await fetchLiveUsers()
  } catch {
    /* 下一次列表加载/顶栏刷新会自然补齐 */
  }
}

export async function liveDeleteUser(id: string): Promise<void> {
  await adminUsersApi.deleteUser(id)
  liveUsers.value = liveUsers.value.filter((u) => u.id !== id)
}

export async function liveSetUserRole(id: string, admin: boolean): Promise<void> {
  await adminUsersApi.updateUserRole(id, admin ? 'admin' : 'user')
  const u = liveUsers.value.find((x) => x.id === id)
  if (u) u.isAdmin = admin
}

export async function liveGetUserDetail(id: string): Promise<Record<string, unknown>> {
  const res = await adminUsersApi.getUser(id)
  return res.data?.data ?? res.data ?? {}
}

/* ================= 学习者模型 ================= */
export interface LiveLearner {
  userId: string
  name: string
  email: string
  /** 虚拟学习者（审核 #11：后端回传 users.isVirtualLearner，与 Users.vue 同源；
      旧响应无此字段时由邮箱前缀兜底） */
  isVirtualLearner?: boolean
  /** 测试/虚拟账号标记（后端命名约定识别；excludeTest=true 时恒为 false） */
  isTestAccount?: boolean
  pathId?: string
  pathTitle: string | null
  /** 在学路径总数（后端 activePathCount；列表只展示最近更新的一条） */
  activePathCount?: number | null
  /** 无 active 路径时的兜底路径（已下线 / 已完成 / 生成失败等）；active 路径存在时为 null。
     含历史完成进度（completedTasks / totalTasks），绝不参与快照锚点。 */
  fallbackPath?: { status: string; completedTasks: number; totalTasks: number } | null
  currentTask: string | null
  currentMilestone: string | null
  trend: 'up' | 'down' | 'flat'
  fatigue: string
  /** 快照置信度；缺省为 undefined（「无快照/证据不足」）而非 0——0 是「真测得 0 分」，两者必须可区分 */
  confidence: number | undefined
  /** 快照重建时刻（排查用） */
  generatedAt: string
  /** 学习证据最后变化的时刻（课堂/目标/任务等）；未开始学习为 null */
  dataUpdatedAt?: string | null
  struggling: string[]
  fragile: string[]
}

export const liveLearners = ref<LiveLearner[]>([])
/** 学习者域总数（后端分页 total；前端拉取窗口 limit 500 → 2000——
 *  2026-10-10 用户反馈「有多少加载多少」，842 账号不再被 500 截断） */
export const liveLearnersTotal = ref<number | null>(null)

/**
 * 学习者列表「排除测试账号」口径（2026-12-05 学习状态页开关）。
 *
 * 为什么要做成模块级状态而不是页面局部 ref：liveLearners 是跨页共享域
 * （学习状态列表、学习者详情的深链回退都读它）。如果只让列表页过滤，
 * 详情页从 URL 直开一个测试账号时会因「列表行不存在」而少一层兜底。
 * 这里统一收发：开关只影响列表口径，详情页仍能按 id 直查（后端 includeTest 默认）。
 *
 * dev.db 实测（2026-12-05）：非虚拟 81 个账号里 63 个是测试账号，
 * 不过滤时「平均掌握度」被压到 18%——那不是一个能用来做运营判断的数。
 */
/** 学习状态页的数据范围（2026-12-05 三档化）：real 默认 / test / all。
    替换原来那枚布尔「排除测试账号」——同一颗开关在别处已统一为三段器。 */
export const liveLearnersScope = ref<'real' | 'test' | 'all'>('real')

/** 学习状态页的范围切换：写入共享口径并立即重拉（列表与 KPI 同源）。 */
export async function setLiveLearnersScope(v: 'real' | 'test' | 'all'): Promise<void> {
  if (liveLearnersScope.value === v) return
  liveLearnersScope.value = v
  await fetchLiveLearners()
}

function mapTrend(t?: string): 'up' | 'down' | 'flat' {
  if (t === 'improving' || t === 'up') return 'up'
  if (t === 'declining' || t === 'down') return 'down'
  return 'flat'
}

function mapFatigue(f?: string): string {
  return f === 'high' ? '高' : f === 'medium' ? '中' : '低'
}

async function fetchLiveLearners(): Promise<void> {
  // 口径随页头三段器走（2026-12-05）。虚拟学习者始终不进教学组——
  // 它的学习数据在虚拟学习者详情「学习详情 →」里看
  const res = await adminLearnerModelsApi.list({ limit: 2000, scope: liveLearnersScope.value })
  const body = res.data?.data ?? res.data ?? {}
  const items = body.items || []
  // P1#16 数据层：接住分页 total（此前被丢弃，KPI 只能显示「已加载 N」）
  const total = Number((body.pagination as Record<string, unknown> | undefined)?.total ?? body.total)
  liveLearnersTotal.value = Number.isFinite(total) && total > 0 ? total : null
  liveLearners.value = items.map((m: Record<string, unknown>) => ({
    userId: String(m.userId),
    name: String(m.userName || m.userId),
    email: String(m.email || ''),
    isVirtualLearner: !!m.isVirtualLearner,
    isTestAccount: !!m.isTestAccount,
    pathId: (m.pathId as string) || undefined,
    pathTitle: (m.pathTitle as string) || null,
    activePathCount: typeof m.activePathCount === 'number' ? m.activePathCount : null,
    fallbackPath: m.fallbackPath
      ? (m.fallbackPath as { status: string; completedTasks: number; totalTasks: number })
      : null,
    currentTask: (m.currentTask as string) || null,
    currentMilestone: (m.currentMilestone as string) || null,
    trend: mapTrend(m.recentTrend as string),
    fatigue: mapFatigue(m.fatigueRisk as string),
    confidence: m.confidence == null ? undefined : Number(m.confidence),
    generatedAt: String(m.generatedAt || ''),
    /* 三态：字符串＝有证据；null＝后端明确说没有；undefined＝旧后端没有该字段（前端回退 generatedAt） */
    dataUpdatedAt: m.dataUpdatedAt === undefined ? undefined : (m.dataUpdatedAt ? String(m.dataUpdatedAt) : null),
    struggling: (m.strugglingConcepts as string[]) || [],
    fragile: (m.fragileConcepts as string[]) || []
  }))
}

export async function liveRecomputeLearner(userId: string, pathId?: string): Promise<void> {
  await adminLearnerModelsApi.recompute(userId, pathId ? { pathId } : undefined)
  /* 写已成功即成功收口：列表刷新失败不能反过来把「重算成功」报成重算失败 */
  try {
    await fetchLiveLearners()
  } catch {
    /* 下一次列表加载/顶栏刷新会自然补齐 */
  }
}

export async function liveGetLearnerDetail(userId: string, pathId?: string, includeTest?: boolean): Promise<Record<string, unknown>> {
  const res = await adminLearnerModelsApi.getDetail(userId, {
    ...(pathId ? { pathId } : {}),
    ...(includeTest ? { includeTest: true } : {}),
  })
  return res.data?.data ?? res.data ?? {}
}

/** 记忆痕迹（含 FSRS 记忆保持率 retrievability）：管理后台观察复习调度状态 */
export interface MemoryTraceRow {
  conceptKey: string
  label: string | null
  masteryScore: number
  stability: string
  extractionCount: number
  lastSeenAt: string | null
  fsrsStability: number | null
  fsrsDifficulty: number | null
  ktMasteryEma: number | null
  dueAt: string | null
  retrievability: number | null
  updatedAt: string
}

export async function liveGetMemoryTraces(params?: { userId?: string; limit?: number; includeVirtual?: boolean }): Promise<MemoryTraceRow[]> {
  const res = await adminMemoryTracesApi.list({ limit: 50, ...(params || {}) })
  const body = res.data?.data ?? res.data ?? {}
  return Array.isArray(body.rows) ? body.rows : (Array.isArray(body) ? body : [])
}

/** 压力趋势点：learning_metrics 历史（与用户侧 /state/trends 同源） */
export interface LoadCurvePoint {
  date: string
  lss: number | null
  ktl: number | null
  lf: number | null
  lsb: number | null
}

export interface CalibrationDetailItem {
  type: string
  /** 判分预测 / 复习评分 / 难度调整（2026-12-06 证据页改表：按类型分列渲染） */
  kind?: 'checkpoint' | 'review' | 'difficulty'
  detail: string
  predictedPct?: number | null
  predictionSource?: string | null
  passed?: boolean | null
  direction?: string | null
  baseline?: number | null
  adjusted?: number | null
  applied?: boolean | null
  rating?: string | null
  masteryPct?: number | null
  rationale?: string | null
  reasons?: string[]
  sessionId?: string
  taskId?: string
  conceptKey?: string
  /** 概念的人类可读名（payload.conceptName）；复习记录没有，落回 conceptKey */
  conceptName?: string
  happenedAt: string
}

export async function liveGetLearnerEvidence(userId: string, pathId?: string, includeTest?: boolean): Promise<{
  items: Record<string, unknown>[]
  domain: Record<string, unknown>[]
  loadCurve: LoadCurvePoint[]
  calibrationDetails: CalibrationDetailItem[]
}> {
  const res = await adminLearnerModelsApi.getEvidence(userId, {
    limit: 20,
    ...(pathId ? { pathId } : {}),
    ...(includeTest ? { includeTest: true } : {}),
  })
  const body = res.data?.data ?? res.data ?? {}
  if (Array.isArray(body)) return { items: body, domain: [], loadCurve: [], calibrationDetails: [] as CalibrationDetailItem[] }
  const items = Array.isArray(body.items) ? body.items : (Array.isArray(body.evidence) ? body.evidence : [])
  const domain = Array.isArray(body.domain) ? body.domain : []
  const loadCurve = Array.isArray(body.loadCurve) ? body.loadCurve : []
  const calibrationDetails = Array.isArray(body.calibrationDetails) ? body.calibrationDetails : []
  return { items, domain, loadCurve, calibrationDetails }
}

/** 证据原始字段：后端 LearnerRecentEvidence（type/taskId/sessionId/conceptKeys/signal/score/happenedAt）+
 *  domain 证据（learner_evidence 表 goal/path 类型，detail 为 payload 摘要） */
export interface LearnerEvidenceRaw {
  type?: string
  kind?: string
  taskId?: string
  sessionId?: string
  conceptKeys?: unknown
  signal?: string
  score?: number
  happenedAt?: string
  createdAt?: string
  detail?: string
}

/** 学习者预测校准数据（实证命中率 + 最近预测） */
export interface PredictionCalibration {
  /** 读取失败标记（2026-11-22 外部评审 P2.2）：失败不再伪装成 null（零样本隐身），卡片显式报错可重试 */
  loadError?: string
  stats: {
    total: number
    /** 命中条数（与 total 一起下发，KPI 显示「命中/样本」，不再拿 n 冒充分子） */
    stallHits: number
    toneHits: number
    stallHitRate: number | null
    toneHitRate: number | null
    calibration: Array<{ range: string; min: number; max: number; n: number; hard: number; hardRate: number | null }>
  }
  recent: Array<{
    id: string
    taskId?: string
    /** 任务标题（后端按 taskId 联表补齐；历史/已删任务缺失时前端回落短 ID） */
    taskTitle?: string | null
    stallRisk: number
    predictedTone: string
    suggestedDepth: string
    focusConcepts: string[]
    rationale: string
    outcome?: string | null
    createdAt: string
    outcomeAt?: string | null
  }>
}

export async function liveGetLearnerPredictions(userId: string, includeTest?: boolean): Promise<PredictionCalibration | null> {
  const emptyStats = { total: 0, stallHits: 0, toneHits: 0, stallHitRate: null, toneHitRate: null, calibration: [] }
  try {
    const res = await adminLearnerModelsApi.getPredictions(userId, includeTest ? { includeTest: true } : undefined)
    const body = res.data?.data ?? res.data ?? {}
    return {
      stats: body.stats ?? emptyStats,
      recent: Array.isArray(body.recent) ? body.recent : [],
    }
  } catch (e) {
    // 失败不再归 null：带 loadError 的对象让卡片走显式报错态，而不是和「零样本」一起隐身
    return { stats: emptyStats, recent: [], loadError: errMsg(e) }
  }
}

/* ================= 虚拟学习者 ================= */
/** 一条活跃会话（virtual-learners 列表 activeRuns 项；与后端 virtual-run-progress 同形） */
export interface LiveVirtualRun {
  sessionId: string
  /** 这条运行在做哪条学习路径（null = 还没产出路径的目标阶段运行） */
  pathId?: string | null
  /** 路径标题（后端一次查好；缺省时前端回落到「目标阶段」） */
  pathTitle?: string | null
  state: 'running' | 'paused'
  currentStage: string | null
  goalReady: boolean
  pathReady: boolean
  learnStarted: boolean
  taskDone: number
  taskTotal: number
  /** 超过回收阈值无写入（与「无响应」列同源；暂停会话恒 false） */
  stalled: boolean
}

/** 无活跃运行时的历史摘要（按学习路径归并，每条路径只取最近一次） */
export interface LiveVirtualRecentRun {
  sessionId: string
  pathId: string | null
  pathTitle?: string | null
  status: string | null
  currentStage: string | null
  updatedAt: string | null
  goalReady: boolean
  pathReady: boolean
  learnStarted: boolean
  taskDone: number
  taskTotal: number
}

export interface LiveVirtual {
  id: string
  name: string
  goal: string
  /** 首个故事名（长期倾向为空时列表用它回答「准备学什么」）；旧缓存缺省 */
  firstStoryTitle?: string
  level: string
  story: string
  sessions: number
  /** 故事池条数（会话故事，不是人物背景字数） */
  storyCount: number
  /** 已生成的路径数（distinct learningPathId）：故事是复杂情景、路径是情景里走出来的
      学习路线，一个故事可衍生多条路径（每次运行生成一条），故 M 可能大于故事条数；
      同一路径的多次会话不重复计 */
  pathCount: number
  /** 当前运行中的会话数（后端 runningCount，全量聚合口径，已扣除暂停的自动驾驶） */
  runningCount: number
  /** 已暂停自动驾驶的会话数（autopilot=stopped，进度保留） */
  pausedCount: number
  /** 失败/放弃的会话累计数（全量聚合）。F20：与 abandonedCount 分列前的历史字段，
      仍含人为终止——分解看 abandonedCount，单元格 title 给两数 */
  failedCount: number
  /** 人为终止（管理员止停/回收/放弃）的会话累计数（全量聚合，F20 与 failedCount 分列） */
  abandonedCount: number
  /** 卡死（running 超 reclaim 阈值无写入）会话数 */
  stalledCount: number
  /** 2026-10-31 五轮评审 P8：活跃会话自动驾驶最后一次错误（不含进程重启中断这类预期态） */
  activeError?: string | null
  /** 运行中会话 id（会话样本内；用于「运行中」列直达座舱） */
  runningSessionIds: string[]
  /** 已暂停会话 id（autopilot=stopped） */
  pausedSessionIds?: string[]
  /** 阶段进度（轴 B）：Goal/Path/Learn 三态 + 任务进度 */
  stageProgress?: {
    goalReady: boolean
    pathReady: boolean
    learnStarted: boolean
    taskDone: number
    taskTotal: number
  } | null
  /** 逐条活跃会话（2026-10-18：多路径可同时运行，列表按行展开；运行在前暂停在后） */
  activeRuns?: LiveVirtualRun[]
  /** 活跃会话全量数（含样本窗口外未展开的余量） */
  activeRunTotal?: number
  /** 无活跃运行时的历史摘要：按学习路径归并，每条路径最近一次运行（2026-10-21） */
  recentRuns?: LiveVirtualRecentRun[]
  /** 历史摘要涉及的路径/阶段组总数（> recentRuns.length 时前端出「+N」） */
  recentRunTotal?: number
  /** 最近一个运行中会话的阶段（无运行中会话时回退最近会话阶段） */
  currentStage: string | null
  createdAt: string
  /** 画像 tags（persona id / cohort key 即 tag）——清理向导保留名单匹配用；旧缓存可能缺 */
  tags?: string[]
  raw: Record<string, unknown>
}

export const liveVirtuals = ref<LiveVirtual[]>([])

/** 后端全量虚拟人总数（分页 total；前端只拉前 50 行，状态条「已截断」提示用） */
export const liveVirtualsTotal = ref(0)

/** 全量口径会话状态分区（A2 生命周期视图）：创建中/运行中/失败/放弃/完成 */
export const liveVirtualSessionStats = ref({
  created: 0,
  running: 0,
  failed: 0,
  abandoned: 0,
  completed: 0,
  total: 0
})

/** 卡死分区：reclaim 可回收会话数（running/created 超阈值无写入，与 reclaim 端点同阈值） */
export const liveVirtualStaleCount = ref(0)

/** 虚拟实验运行统计（A5）：全量口径完成率/失败率/平均时长/卡死最长分钟（来自 /virtual-learners/stats） */
export interface LiveVirtualRunStats {
  profileCount: number
  totalSessions: number
  created: number
  running: number
  failed: number
  abandoned: number
  completed: number
  completionRate: number
  failureRate: number
  /** failed / total：只含系统/上游失败，不含人为终止（拍板 2026-08-21） */
  systemFailureRate: number
  /** abandoned / total：管理员止停/批量终止/僵尸回收/学习者放弃 */
  humanTerminatedRate: number
  staleCount: number
  maxStaleMins: number
  avgDurationMs: number
  reclaimThresholdMs: number
  /** 今日虚拟/测试账号调用数（agent_call_logs；仿真看板与真实看板互斥口径） */
  todayCalls: number
}

export const liveVirtualRunStats = ref<LiveVirtualRunStats>({
  profileCount: 0,
  totalSessions: 0,
  created: 0,
  running: 0,
  failed: 0,
  abandoned: 0,
  completed: 0,
  completionRate: 0,
  failureRate: 0,
  systemFailureRate: 0,
  humanTerminatedRate: 0,
  staleCount: 0,
  maxStaleMins: 0,
  avgDurationMs: 0,
  reclaimThresholdMs: 0,
  todayCalls: 0
})

/** 自动驾驶全局并发（配额条：used=内存运行中，limit=env 可配上限，默认 10） */
export const liveAutopilotConcurrency = ref({ used: 0, limit: 10, queued: 0 })

async function fetchLiveVirtualStats(): Promise<void> {
  const res = await adminVirtualLearnersApi.getVirtualLearnerStats()
  const body = res.data?.data ?? res.data ?? {}
  liveVirtualRunStats.value = {
    profileCount: Number(body.profileCount ?? 0),
    totalSessions: Number(body.totalSessions ?? 0),
    created: Number(body.created ?? 0),
    running: Number(body.running ?? 0),
    failed: Number(body.failed ?? 0),
    abandoned: Number(body.abandoned ?? 0),
    completed: Number(body.completed ?? 0),
    completionRate: Number(body.completionRate ?? 0),
    failureRate: Number(body.failureRate ?? 0),
    systemFailureRate: Number(body.systemFailureRate ?? 0),
    humanTerminatedRate: Number(body.humanTerminatedRate ?? 0),
    staleCount: Number(body.staleCount ?? 0),
    maxStaleMins: Number(body.maxStaleMins ?? 0),
    avgDurationMs: Number(body.avgDurationMs ?? 0),
    reclaimThresholdMs: Number(body.reclaimThresholdMs ?? 0),
    todayCalls: Number(body.todayCalls ?? 0)
  }
}

/* ---------- 虚拟统计加载三态（P1#19：失败曾被 .catch(() => {}) 静默吞掉 → KPI 恒 0% 假绿） ----------
 * 契约（VirtualLearners.vue 展示层与 Overview 仿真 chip 消费，只增不改既有导出）：
 * - liveVirtualStatsLoading = true         → 渲染「…/骨架」，不得把 0 当真实空闲
 * - liveVirtualStatsError 非空             → 渲染「加载失败 + 重试」，重试调 retryLiveVirtualStats()
 * - 两者皆否（liveVirtualStatsLoaded=true）→ liveVirtualRunStats 为真实数据，0 即真 0
 */
export const liveVirtualStatsLoading = ref(false)
export const liveVirtualStatsError = ref('')
export const liveVirtualStatsLoaded = ref(false)

/** 拉取虚拟学习者统计：自管状态位、不向调用方抛错；首次加载与手动重试共用同一路径（并发安全） */
export async function loadLiveVirtualStats(): Promise<void> {
  if (liveVirtualStatsLoading.value) return
  liveVirtualStatsLoading.value = true
  liveVirtualStatsError.value = ''
  try {
    await fetchLiveVirtualStats()
    liveVirtualStatsLoaded.value = true
  } catch (e) {
    liveVirtualStatsError.value = errMsg(e) || '虚拟学习者统计加载失败'
  } finally {
    liveVirtualStatsLoading.value = false
  }
}

/** 手动重试入口（导出名即契约）：与首次加载完全同路径，成功后清 error、置 loaded */
export function retryLiveVirtualStats(): Promise<void> {
  return loadLiveVirtualStats()
}

/**
 * 只刷新「虚拟学习者」域（2026-10-21）：行内运行/暂停/继续/终止之后要立刻看到状态变化，
 * 而 loadLiveData 在首屏加载期间会整体跳过（liveLoading 守卫），单域刷新不受这条影响。
 */
export async function refreshLiveVirtuals(): Promise<void> {
  try {
    await fetchLiveVirtuals()
    // 单域刷新成功同样刷新域时间戳：VirtualLearners 挂载时的「早于最近一次创建」判断
    // 以它为准（virtualsStaleAfterMutation），否则每次进页都会把已新鲜的数据再拉一遍
    liveFetchAt.virtuals = Date.now()
    /* 统计一并刷新（2026-10-31 三轮评审 P1）：行内运行/暂停/继续、派生后「今日调用」
       等仿真 KPI 此前只在进页时取一次，自动驾驶在后台跑起来后读数长期停滞 */
    await fetchLiveVirtualStats()
  } catch {
    /* 单域刷新失败不打断交互：列表下一次全量刷新会补上 */
  }
}

/* M-6（2026-10-29 夜审）：卡库派生 VL 成功后，virtuals 域还停留在 boot() 的一次性快照，
   「虚拟学习者」列表挂载不重拉——新实例要手动刷新才出现，第一眼读作「创建失败」。
   变更方（CardDeriveDialog）落成即打时间戳，列表挂载时据此单域重拉一次（无轮询）。 */
const virtualsMutatedAt = ref(0)
/** 进页软 TTL：列表+KPI 快照超过这个时长，挂载时单域重拉一次。
 *  boot() 只拉列表不拉统计；页面停留期间自动驾驶仍在推进，太久不刷新会把旧 KPI 当现状。 */
const VIRTUALS_ENTRY_TTL_MS = 60_000
/** 变更方调用：虚拟学习者域刚发生过创建（列表数据从此过期） */
export function markVirtualsMutated(): void {
  virtualsMutatedAt.value = Date.now()
}
/** 列表域是否需要重拉：本次变更晚于快照，或快照已超过进页软 TTL（挂载方据此决定重拉一次） */
export function isVirtualsSnapshotStale(
  fetchedAt: number,
  mutatedAt: number,
  now: number,
  ttlMs = VIRTUALS_ENTRY_TTL_MS,
): boolean {
  const at = fetchedAt || 0
  return mutatedAt > at || now - at > ttlMs
}
export function virtualsStaleAfterMutation(): boolean {
  return isVirtualsSnapshotStale(liveFetchAt.virtuals || 0, virtualsMutatedAt.value, Date.now())
}

async function fetchLiveVirtuals(): Promise<void> {
  const res = await adminVirtualLearnersApi.getVirtualLearners({ limit: LIVE_LIST_FULL_LIMIT })
  const body = res.data?.data ?? res.data ?? {}
  const items = body.profiles || body.items || []
  liveVirtualsTotal.value = Number(body.pagination?.total ?? items.length)
  const stats = body.sessionStats as Record<string, number> | undefined
  liveVirtualSessionStats.value = {
    created: Number(stats?.created ?? 0),
    running: Number(stats?.running ?? 0),
    failed: Number(stats?.failed ?? 0),
    abandoned: Number(stats?.abandoned ?? 0),
    completed: Number(stats?.completed ?? 0),
    total: Number(stats?.total ?? liveVirtualSessionStats.value.total)
  }
  liveVirtualStaleCount.value = Number(body.staleCount ?? 0)
  // 自动驾驶全局并发（配额条：used/limit）
  const apc = body.autopilotConcurrency as Record<string, number> | undefined
  liveAutopilotConcurrency.value = {
    used: Number(apc?.used ?? 0),
    limit: Number(apc?.limit ?? 10),
    queued: Number(apc?.queued ?? 0)
  }
  // 运行统计（完成率/失败率/平均时长/卡死最长分钟）独立并行拉取，失败不影响列表。
  // P1#19：不再静默吞错——失败写入 liveVirtualStatsError 供展示层渲染「加载失败+重试」。
  void loadLiveVirtualStats()
  liveVirtuals.value = items.map((p: Record<string, unknown>) => {
    const profile = (p.profile as Record<string, unknown>) || {}
    const pool = Array.isArray(profile.storyPool) ? profile.storyPool : []
    const storyCount = Number(p.storyCount ?? pool.length ?? 0)
    // 运行中信号：后端列表接口已补 runningCount/currentStage/pausedCount；旧缓存（无字段）时由 raw.sessions 兜底推导
    const sessionSample = Array.isArray(p.sessions) ? p.sessions as Record<string, unknown>[] : []
    /* 已生成路径数：后端按 distinct learningPathId 聚合。旧缓存无该字段时，从会话样本里
       去重 learningPathId 兜底——一个故事可衍生多条路径，不能让多路径学习者被读成单路径。 */
    const pathCount = Number(
      p.pathCount ?? new Set(sessionSample.map((s) => String(s.learningPathId || '')).filter(Boolean)).size
    )
    const runningSessions = sessionSample.filter((s) => String(s.status || '') === 'running')
    const pausedFallback = sessionSample.filter((s) => {
      if (String(s.status || '') !== 'running') return false
      try {
        return JSON.parse(String(s.stageResults || '{}'))?.autopilot?.status === 'stopped'
      } catch { return false }
    })
    return {
      id: String(p.id),
      /* 显示名链与「VirtualProfile 详情」同源（2026-11-08 二次修正）：名字是「想…」诉求句时
         按诉求句派生人名，详情页（VirtualProfile.vue 同一条链）传同一句才算同一个人——
         否则从列表点进详情就改名。学习者卡库（VirtualLearnerCards / CardDetailPage）面向卡池、
         标题读内容句，走 cardDisplayTitle；实测卡库（frontier-*）与实例（vl-*）的 profileId
         零重叠，是两批数据行，不承诺同名同色（见 cardDisplay.ts syntheticPersonaName 注释）。
         2026-11-08：合成卡把「学习诉求」写进了 nickname（400 张全是「想解决…/想搞懂…」），
         整列表读作「想解决2024新《公司法》认缴制」。诉求句不是人名，改按诉求句派生稳定人名；
         预置卡 / 自建卡的真人名原样保留。 */
      name: personaDisplayName(
        String(
          (profile.personaSeed as Record<string, unknown> | undefined)?.nickname
          || profile.nickname
          || profile.name
          || profile.nameHint
          || p.userName
          || p.id
        )
      ),
      goal: String(p.learningGoal || '未设置目标'),
      /* 长期倾向没填时，列表不空着也不写「未设置目标」：首个故事名更能回答
         「这个人准备学什么」（2026-12-01 走查）。 */
      firstStoryTitle: String(p.firstStoryTitle || (pool[0] as Record<string, unknown> | undefined)?.title || ''),
      level: String(p.knowledgeLevel || ''),
      story: String(profile.background || profile.corePersonality || p.notes || ''),
      sessions: Number(p.sessionCount || (p._count as Record<string, number>)?.sessions || 0),
      storyCount,
      pathCount,
      // 中间项都是 number（永不为 nullish），无需再接 ?? 0；ESLint 9 的 no-constant-binary-expression 会报错
      runningCount: Number(p.runningCount ?? (runningSessions.length - pausedFallback.length)),
      pausedCount: Number(p.pausedCount ?? pausedFallback.length),

      failedCount: Number(p.failedCount ?? 0),
      abandonedCount: Number(p.abandonedCount ?? 0),
      stalledCount: Number(p.stalledCount ?? 0),
      /* 2026-10-31 五轮评审 P8：活跃会话自动驾驶最后一次错误（如僵尸会话自动回收）
         透传到列表「异常」列——座舱日志已报错而列表异常列为 — 的断链在此接上 */
      /* 2026-10-31 五轮评审 P8：直接读后端列表新字段 activeError（会话样本已瘦身、
         不含 stageResults，前端不能从样本二次解析；进程重启中断在后端已按预期态过滤） */
      activeError: typeof p.activeError === 'string' ? p.activeError : null,
      runningSessionIds: (Array.isArray(p.runningSessionIds) ? p.runningSessionIds : runningSessions.map((s) => String(s.id)))
        .map(String)
        .filter(Boolean),
      pausedSessionIds: (Array.isArray(p.pausedSessionIds) ? p.pausedSessionIds : pausedFallback.map((s) => String(s.id)))
        .map(String)
        .filter(Boolean),
      currentStage: String(p.currentStage ?? runningSessions[0]?.currentStage ?? sessionSample[0]?.currentStage ?? '') || null,
      createdAt: String(p.createdAt || ''),
      /* 清理向导（2026-10-10）的保留名单按画像 tag 匹配（persona id / cohort key 即 tag），透传不解析 */
      tags: (Array.isArray(p.tags) ? p.tags : []).map(String),
      stageProgress: (p.stageProgress as LiveVirtual['stageProgress']) || null,
      activeRuns: Array.isArray(p.activeRuns)
        ? (p.activeRuns as LiveVirtualRun[]).map((r) => ({
            sessionId: String(r.sessionId),
            pathId: r.pathId ? String(r.pathId) : null,
            pathTitle: r.pathTitle ? String(r.pathTitle) : null,
            state: r.state === 'paused' ? 'paused' : 'running',
            currentStage: r.currentStage ? String(r.currentStage) : null,
            goalReady: !!r.goalReady,
            pathReady: !!r.pathReady,
            learnStarted: !!r.learnStarted,
            taskDone: Number(r.taskDone) || 0,
            taskTotal: Number(r.taskTotal) || 0,
            stalled: !!r.stalled,
          }))
        : [],
      activeRunTotal: Number(p.activeRunTotal ?? 0),
      /* 历史摘要：按路径归并（旧后端不返回时留空，前端回落到单条 stageProgress） */
      recentRuns: Array.isArray(p.recentRuns)
        ? (p.recentRuns as LiveVirtualRecentRun[]).map((r) => ({
            sessionId: String(r.sessionId),
            pathId: r.pathId ? String(r.pathId) : null,
            pathTitle: r.pathTitle ? String(r.pathTitle) : null,
            status: r.status ? String(r.status) : null,
            currentStage: r.currentStage ? String(r.currentStage) : null,
            updatedAt: r.updatedAt ? String(r.updatedAt) : null,
            goalReady: !!r.goalReady,
            pathReady: !!r.pathReady,
            learnStarted: !!r.learnStarted,
            taskDone: Number(r.taskDone) || 0,
            taskTotal: Number(r.taskTotal) || 0,
          }))
        : [],
      recentRunTotal: Number(p.recentRunTotal ?? 0),
      raw: p
    }
  })
}

/**
 * 创建虚拟学习者：返回新样本 id。
 * 「创建」与「列表刷新」错误分离——创建成功但刷新失败时返回 null 而非抛错，
 * 避免调用方误报「创建失败」（创建成功却不导航/不提示刷新问题）。
 */
export async function liveCreateVirtual(data: {
  name: string
  /** 可选长期倾向；真正的当次学习需求来自故事 goalSeed */
  goal?: string
  story: string
  personaSeed?: Record<string, unknown>
  /** 批次备注（可选）：写入 notes 字段便于识别 */
  note?: string
}): Promise<string | null> {
  // personaSeed 存在时展开为完整画像（含 learningStyle 等故事生成必需字段）
  const profile: Record<string, unknown> = data.personaSeed
    ? { ...data.personaSeed, background: data.story || data.personaSeed.background }
    : { background: data.story }
  // A1：traits 是独立列，模拟器只读列；别只把它留在 profile JSON 里（否则所有人同一腔调）。
  const traitsRaw = data.personaSeed?.personalityTraits
  const personalityTraits = traitsRaw && typeof traitsRaw === 'object'
    ? traitsRaw as {
        verbosity?: string
        enthusiasm?: string
        confusionStyle?: string
        patience?: string
        questionStyle?: string
        emotionalRange?: string
      }
    : undefined
  const res = await adminVirtualLearnersApi.createVirtualLearner({
    name: data.name,
    learningGoal: (data.goal || '').trim(),
    notes: data.note?.trim() ? `${data.note.trim()} · ${data.story}` : data.story,
    profile,
    ...(personalityTraits ? { personalityTraits } : {})
  })
  const created = res.data?.data ?? res.data ?? {}
  const createdId = String(
    created.id || created.profileId || created.userId || created.virtualLearnerId || ''
  )
  try {
    await fetchLiveVirtuals()
  } catch {
    // 创建已成功：列表刷新失败不抛错，返回创建响应的 id（无则 null）
    return createdId || null
  }
  return createdId || String(liveVirtuals.value[0]?.id || '') || null
}

export async function liveDeleteVirtual(id: string): Promise<void> {
  await adminVirtualLearnersApi.deleteVirtualLearner(id)
  liveVirtuals.value = liveVirtuals.value.filter((v) => v.id !== id)
  /* 总数同步减一（2026-12-12 点击走查）：此前只摘列表，卡头仍写「共 7 位 · 载入 6 位」，
     删除后要等下次刷新才对上。分页 total 与本地列表是同一份服务端口径。 */
  if (liveVirtualsTotal.value > 0) liveVirtualsTotal.value -= 1
}

export async function liveGetVirtualDetail(id: string): Promise<Record<string, unknown>> {
  const res = await adminVirtualLearnersApi.getVirtualLearner(id)
  return res.data?.data ?? res.data ?? {}
}

/* ================= API 配置 ================= */
export interface LiveApiConfig {
  apiUrl: string
  apiKeyConfigured: boolean
  availableModels: string[]
  /** 平台默认模型：没单独指定模型的 Skill 都走它（平台只有这一个默认——推理与否由
      该 Skill 的思考模式 / 推理强度决定，不是换一个模型）。2026-11-04 起不再有「默认推理模型」。 */
  defaultModel: string
  defaultEvaluationModel: string
  defaultThinkingMode: 'default' | 'enabled' | 'disabled'
  defaultReasoningEffort: 'default' | 'low' | 'high' | 'max'
  /** 输出格式默认（2026-10-22 走查：模型详情页按模型下沉；平台级保留缺省 none） */
  defaultResponseFormat?: 'none' | 'json_object'
  connectionStatus: string
  lastCheckedAt: string
  networkPolicy: {
    adminAccessMode: 'loopback' | 'private' | 'any'
    adminAllowedIps: string[]
    allowPrivateNetwork: boolean
    privateNetworkHosts: string[]
    /** 当前管理端请求来源（后端按 req.ip 归一；老后端没有该字段时为空） */
    clientIp?: string
  }
}

export const liveApiConfig = ref<LiveApiConfig | null>(null)

async function fetchLiveApiConfig(): Promise<void> {
  const res = await adminApiConfigApi.getConfig()
  const d = res.data?.data ?? res.data ?? {}
  liveApiConfig.value = {
    apiUrl: String(d.apiUrl || ''),
    apiKeyConfigured: !!d.apiKeyConfigured,
    availableModels: d.availableModels || [],
    defaultModel: d.defaultModel || '',
    defaultEvaluationModel: d.defaultEvaluationModel || '',
    defaultThinkingMode: d.defaultThinkingMode || 'default',
    defaultReasoningEffort: d.defaultReasoningEffort || 'default',
    defaultResponseFormat: d.defaultResponseFormat === 'json_object' ? 'json_object' : 'none',
    connectionStatus: d.connectionStatus || 'unknown',
    lastCheckedAt: d.lastCheckedAt || '',
    networkPolicy: {
      adminAccessMode: d.networkPolicy?.adminAccessMode || 'private',
      adminAllowedIps: d.networkPolicy?.adminAllowedIps || [],
      allowPrivateNetwork: d.networkPolicy?.allowPrivateNetwork !== false,
      privateNetworkHosts: d.networkPolicy?.privateNetworkHosts || [],
      clientIp: d.networkPolicy?.clientIp || ''
    }
  }
}

/** 拉上游模型清单。返回值带软分类（后端 inferModelType）：前端筛「推荐对话」不自己维护字典。
    旧后端没有 modelOptions 时 types 为空，调用方的推荐视图会退化为「全部」而不是筛空。 */
export async function liveFetchModels(
  apiUrl: string,
  apiKey: string,
): Promise<{ models: string[]; types: Record<string, string> }> {
  const res = await adminApiConfigApi.testConnection({ apiUrl, apiKey })
  const d = res.data?.data ?? res.data ?? {}
  const models = d.models || d.availableModels || []
  const types: Record<string, string> = {}
  if (Array.isArray(d.modelOptions)) {
    for (const o of d.modelOptions) {
      if (o && o.id) types[String(o.id)] = String(o.inferredType || 'unknown')
    }
  }
  return { models: Array.isArray(models) ? models.map(String) : [], types }
}

export async function liveSaveApiConfig(data: {
  apiUrl: string
  apiKey: string
  availableModels: string[]
  defaultModel: string
  defaultEvaluationModel: string
  defaultThinkingMode?: 'default' | 'enabled' | 'disabled'
  defaultReasoningEffort?: 'default' | 'low' | 'high' | 'max'
  defaultResponseFormat?: 'none' | 'json_object'
  /** 连接域随保存一起落盘：拉取/测试的成功或失败结果，避免刷新后回退到旧徽章 */
  connectionStatus?: string
  lastCheckedAt?: string
}): Promise<void> {
  await adminApiConfigApi.updateConfig(data)
  await fetchLiveApiConfig()
}

/**
 * 设置平台默认模型。
 *
 * 默认模型是**运行面选择**，落在 DB `platform_api_configs.defaultModel`——与模型清单
 * （`llm-providers.json`）不同源：清单回答「有哪些模型」，默认回答「没单独指定的 Skill 走哪个」。
 * 两者都缺时，运行时直接抛 `AI model is not configured`（`router.resolveModel`），
 * 所以「填地址 → 拉清单 → 挂模型」之后必须补上这一步，否则平台跑不起来。
 * 平台只有一个默认（2026-11-04 用户「为什么还在区分默认推理和对话，没有这个了」）。
 */
export async function liveSetDefaultModel(patch: {
  /** 省略 = 保持现值（PUT 是字段级合并，不传的字段不会被改写） */
  defaultModel?: string
}): Promise<void> {
  const c = liveApiConfig.value
  if (!c) throw new Error('接入配置尚未载入')
  await adminApiConfigApi.updateConfig({
    apiUrl: c.apiUrl,
    // 空串 = 地址没变，后端沿用已保存的密钥（不会把密钥清掉）
    apiKey: '',
    availableModels: c.availableModels,
    defaultModel: patch.defaultModel ?? c.defaultModel,
    defaultEvaluationModel: c.defaultEvaluationModel
  })
  await fetchLiveApiConfig()
}

export async function liveSaveNetworkPolicy(p: LiveApiConfig['networkPolicy']): Promise<void> {
  await adminApiConfigApi.updateNetworkPolicy(p)
  await fetchLiveApiConfig()
}

/* ================= 协议视图 / 规则总览（懒加载缓存） ================= */
export interface LiveProtocol {
  id: string
  title: string
  statusLabel: string
  summary: string
  callSites: string
}

export interface LiveRule {
  ruleId: string
  prefix: string
  text: string
  agentId: string
  agentDisplayName: string
  source: string
}

export interface LiveRulesOverview {
  totalRules: number
  totalPrefixes: number
  conflictPrefixCount: number
  conflictPrefixes: { prefix: string; agentIds: string[] }[]
  rules: LiveRule[]
}

let protocolCache: LiveProtocol[] | null = null
let rulesCache: LiveRulesOverview | null = null

export async function fetchProtocolView(): Promise<LiveProtocol[]> {
  if (protocolCache) return protocolCache
  const res = await adminPromptOpsApi.getProtocolView()
  const body = res.data?.data ?? res.data ?? {}
  const items = body.protocols || []
  const mapped: LiveProtocol[] = items.map((p: Record<string, unknown>) => ({
    id: String(p.id || ''),
    title: String(p.title || p.id || ''),
    statusLabel: String(p.statusLabel || p.status || ''),
    summary: String(p.summary || ''),
    callSites: String(p.callSites || '')
  }))
  protocolCache = mapped
  return mapped
}

export async function fetchRulesOverview(): Promise<LiveRulesOverview> {
  if (rulesCache) return rulesCache
  const res = await adminPromptOpsApi.getSkillRulesOverview()
  const body = res.data?.data ?? res.data ?? {}
  const summary = body.summary || {}
  const byPrefix = (body.byPrefix || {}) as Record<string, Record<string, unknown>[]>
  const rules: LiveRule[] = []
  for (const list of Object.values(byPrefix)) {
    for (const r of list || []) {
      rules.push({
        ruleId: String(r.ruleId || ''),
        prefix: String(r.prefix || ''),
        text: String(r.text || ''),
        agentId: String(r.agentId || ''),
        agentDisplayName: String(r.agentDisplayName || ''),
        source: String(r.source || '')
      })
    }
  }
  rulesCache = {
    totalRules: Number(summary.totalRules || rules.length),
    totalPrefixes: Number(summary.totalPrefixes || 0),
    conflictPrefixCount: Number(summary.conflictPrefixCount || 0),
    conflictPrefixes: ((body.conflictPrefixes || []) as Record<string, unknown>[]).map((c) => ({
      prefix: String(c.prefix || c.prefixId || c.id || ''),
      agentIds: Array.isArray(c.agentIds) ? c.agentIds.map(String) : []
    })),
    rules
  }
  return rulesCache
}

/* ================= 编排：Skill 字段目录（真实变量流） ================= */
export interface LiveCatalogSkill {
  skillId: string
  skillName: string
  inputFields: string[]
  outputFields: string[]
}

export interface LiveCatalogAgent {
  agentId: string
  agentName: string
  skills: LiveCatalogSkill[]
}

export const liveSkillCatalog = ref<LiveCatalogAgent[]>([])

function fieldName(f: unknown): string {
  if (f == null) return ''
  if (typeof f === 'string') return f
  const o = f as Record<string, unknown>
  return String(o.path || o.name || o.fieldId || o.id || o.field || '')
}

async function fetchLiveSkillCatalog(): Promise<void> {
  const res = await adminPromptOpsApi.getSkillCatalog()
  const body = res.data?.data ?? res.data ?? {}
  const agents = body.agents || []
  liveSkillCatalog.value = agents.map((a: Record<string, unknown>) => ({
    agentId: String(a.agentId || ''),
    agentName: String(a.agentName || a.agentId || ''),
    skills: ((a.skills as Record<string, unknown>[]) || []).map((s) => ({
      skillId: String(s.skillId || '').replace(/^skill:/, ''),
      skillName: String(s.skillName || s.skillId || ''),
      inputFields: ((s.inputFields as unknown[]) || []).map(fieldName).filter(Boolean),
      outputFields: ((s.outputFields as unknown[]) || []).map(fieldName).filter(Boolean)
    }))
  }))
}

/* ================= 拓扑 ================= */
/* 2026-09-28 拆除调用次数统计后，拓扑响应 = 纯定义视图（Agent/Skill 清单 + 隶属边 + 生效模型配置）；
   9s+ 的 prompt_call_logs 聚合已在后端下线，这里不再有 range 口径。 */
export interface LiveTopoNode {
  id: string
  type: string
  label: string
  parentAgentId?: string
  memberCount?: number
  ioContractVersion?: string
  modelConfig?: { model?: string; temperature?: number; maxTokens?: number; source?: string }
}

export const liveTopoNodes = ref<LiveTopoNode[]>([])

/** 原始拓扑响应的单飞行共享（boot 的 topology 域与 DataFlowGraph 等消费方此前各拉一次，
    同一重接口重复请求；现共享同一 in-flight 请求 + 缓存最近一次响应，切 range/显式 force 时失效） */
let liveTopoRawBody: Record<string, unknown> | null = null
let liveTopoInflight: Promise<Record<string, unknown>> | null = null

export async function ensureLiveTopologyRaw(force = false): Promise<Record<string, unknown>> {
  if (!force && liveTopoRawBody) return liveTopoRawBody
  if (!liveTopoInflight) {
    liveTopoInflight = adminAgentTopologyApi
      .getTopology()
      .then((res) => {
        const body = (res.data?.data ?? res.data ?? {}) as Record<string, unknown>
        liveTopoRawBody = body
        return body
      })
      .finally(() => {
        liveTopoInflight = null
      })
  }
  return liveTopoInflight
}

async function fetchLiveTopology(force = false): Promise<void> {
  const body = await ensureLiveTopologyRaw(force)
  const nodes = (body.nodes as Array<Record<string, unknown>>) || []
  liveTopoNodes.value = nodes.map((n: Record<string, unknown>) => {
    return {
      id: String(n.id),
      type: String(n.type || ''),
      label: String(n.label || n.id),
      parentAgentId: n.parentAgentId ? String(n.parentAgentId) : undefined,
      memberCount: n.memberCount != null ? Number(n.memberCount) : undefined,
      ioContractVersion: n.ioContractVersion ? String(n.ioContractVersion) : undefined,
      modelConfig: n.modelConfig as LiveTopoNode['modelConfig']
    }
  })
}

/** 强制重查拓扑（绕过共享缓存；原带 range 参数，调用统计拆除后已无口径可切） */
export async function reloadLiveTopology(): Promise<void> {
  await fetchLiveTopology(true)
}

/* ================= 平台注册开关 ================= */
export const registrationEnabled = ref<boolean | null>(null)
/** 单 IP 每日注册配额开关（Admin 后台热控；null=未加载） */
export const registerIpQuotaEnabled = ref<boolean | null>(null)
/** 开启后的每日限额（1-100；null=未加载） */
export const registerIpDailyQuota = ref<number | null>(null)

export async function fetchRegistrationSetting(): Promise<void> {
  const res = await adminPlatformSettingsApi.getRegistrationSetting()
  const d = res.data?.data ?? {}
  registrationEnabled.value = d.registrationEnabled !== false
  registerIpQuotaEnabled.value = d.registerIpQuotaEnabled !== undefined ? d.registerIpQuotaEnabled === true : null
  registerIpDailyQuota.value = d.registerIpDailyQuota ?? null
}

export async function updateRegistrationSetting(enabled: boolean): Promise<void> {
  await adminPlatformSettingsApi.updateRegistrationSetting({ registrationEnabled: enabled })
  registrationEnabled.value = enabled
}

/** 更新单 IP 每日注册配额设置（开关 + 限额） */
export async function updateRegisterIpQuotaSetting(enabled: boolean, quota: number): Promise<void> {
  const res = await adminPlatformSettingsApi.updateRegistrationSetting({
    registerIpQuotaEnabled: enabled,
    registerIpDailyQuota: quota
  })
  const d = res.data?.data ?? {}
  registerIpQuotaEnabled.value = d.registerIpQuotaEnabled === true
  registerIpDailyQuota.value = d.registerIpDailyQuota ?? null
}

/* ================= 平台公告 ================= */
export type AnnouncementAudience = 'all' | 'learner' | 'admin'

export interface LiveAnnouncement {
  id: string
  title: string
  body: string
  severity: 'info' | 'warning' | 'critical'
  status: 'draft' | 'published' | 'archived'
  /** 受众（2026-11-26）：运维/巡检公告落 admin，不出现在学习者顶部横幅 */
  audience: AnnouncementAudience
  publishedAt: string | null
  expiresAt: string | null
  createdBy: string | null
  createdAt: string
}

export const liveAnnouncements = ref<LiveAnnouncement[]>([])

/**
 * 运营待办两域读数（反馈 / 失败路径）：侧栏「运营中心」角标的数据源。
 *
 * 2026-11-01 外部评审：角标原先是「已发布公告数」——发得越多角标越大，而落地页顶部
 * 读数带写「待处理反馈 3」，同屏两个数各说各话，且角标语义（数据量）被读成了待办量。
 * 改为与运营中心页级读数带同口径的域之和（草稿公告由 liveAnnouncements 补），
 * 全 0 时角标不挂（「没有要处理的」不需要一个 0 占着导航）。
 *
 * 2026-12-11 走查：死信不再计入本角标，也从本聚合里移除。健康中心的
 * runtime-outbox-dead 检查项已经把 deadCount 计入 health.abnormal，处置卡也在健康中心；
 * 运营中心自 2026-12-05 撤掉页级读数带后没有任何死信落点——再挂进运营角标，
 * 用户点进运营中心只会看到「1」却找不到对应的那 1 条，唯一去处仍是健康中心。
 */
export const liveOpsPending = ref<{ feedback: number; paths: number; loaded: boolean }>({
  feedback: 0,
  paths: 0,
  loaded: false
})

/** 两域计数并行拉取：任一端点失败只让对应域保持原值，两域全失败才向上抛（角标整体不可信） */
async function fetchLiveOpsPending(): Promise<void> {
  const [fr, sr] = await Promise.allSettled([
    adminFeedbackApi.list({ limit: 1, status: 'new' }),
    adminLearningContentApi.getStats()
  ])
  const next = { ...liveOpsPending.value }
  if (fr.status === 'fulfilled') {
    // 信封 { success, data: [...], pagination: { total } }：total 与 data 平级（同 OpsHub 口径）
    const body = (fr.value.data ?? {}) as { pagination?: { total?: number } }
    next.feedback = Number(body.pagination?.total ?? 0)
  }
  if (sr.status === 'fulfilled') {
    const s = (sr.value.data?.data ?? sr.value.data) as { byStatus?: { failed?: number } } | null
    next.paths = Number(s?.byStatus?.failed ?? 0)
  }
  const anyOk = [fr, sr].some((r) => r.status === 'fulfilled')
  liveOpsPending.value = { ...next, loaded: anyOk }
  if (!anyOk && fr.status === 'rejected') throw fr.reason
}

/**
 * 运营中心页自己也在拉这两个域（页签角标要实时值）：拉到后回写共享读数，
 * 免得侧栏角标要点两次刷新才跟上页内数字。传 null 表示该域本轮失败、保留旧值。
 */
export function setLiveOpsPendingCounts(part: Partial<{ feedback: number | null; paths: number | null }>): void {
  const next = { ...liveOpsPending.value }
  if (part.feedback != null) next.feedback = part.feedback
  if (part.paths != null) next.paths = part.paths
  liveOpsPending.value = { ...next, loaded: true }
}

/** 健康中心异常项数（error / warn，不含 info）：侧栏角标唯一来源；null = 未读到，不显示 0。 */
export const liveHealthAbnormal = ref<number | null>(null)

async function fetchLiveHealthAbnormal(): Promise<void> {
  const res = await adminHealthCenterApi.getSummary()
  const body = (res.data?.data ?? res.data) as { health?: { abnormal?: number } } | null
  const n = Number(body?.health?.abnormal)
  if (Number.isFinite(n)) liveHealthAbnormal.value = Math.max(0, n)
}

/** 侧栏导航徽章：只保留动态异常（待办 / 健康异常 / 近 7 天失败），0 与未读数不挂。 */
export const liveNavBadges = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {}
  // 运营中心角标 = 待办件数（反馈 / 失败路径 / 草稿公告）。死信不计入：它归健康中心，
  // 且已由 runtime-outbox-dead 计入 health.abnormal（2026-12-11 走查，见 liveOpsPending 注释）。
  const drafts = liveAnnouncements.value.filter((a) => a.status === 'draft').length
  const p = liveOpsPending.value
  const pending = p.feedback + p.paths + drafts
  if (pending > 0) out['ops-hub'] = String(pending)
  // 健康异常：health.abnormal（error/warn，不含 info）。null = 未读到，不冒充 0。
  const healthAbnormal = liveHealthAbnormal.value
  if (healthAbnormal != null && healthAbnormal > 0) out['health-center'] = String(healthAbnormal)
  // 事故信号：近 7 天失败数（>0 时侧栏亮红）。2026-10-28 数据审计 P1：用后端全量
  // stats.error（与角标落地页 ?range=week&status=err 的「失败（N）」同源）；旧后端
  // 无 stats 时回退 200 行采样（Shell 的 title 会如实标注）。
  // 2026-11-08 口径：失败 = 未成功（error + timeout）——落地页的「仅失败」发 status=failed，
  // 只数 error 会让角标比落地页少一批超时行。
  const bootStats = liveExecWeekStats.value
  const bootFailed = bootStats ? Number(bootStats.error || 0) + Number(bootStats.timeout || 0) : NaN
  const failed = Number.isFinite(bootFailed) && bootFailed > 0
    ? bootFailed
    : (liveSpans.value || []).filter((s) => s.status !== 'ok').length
  if (failed > 0) out['execution-logs'] = String(failed)
  return out
})

/** 实时运行态（绿点）：虚拟学习者当前有会话在跑时才亮，不显示总数。 */
export const liveNavDots = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {}
  const running = Number(liveVirtualRunStats.value.running || 0)
  if (running > 0) out['virtual-learners'] = String(running)
  return out
})

/** 浅红异常角标场景（待办 / 健康 / 失败），与绿色运行点区分。 */
export const exceptionNavBadges = new Set(['ops-hub', 'health-center', 'execution-logs'])
/** 历史报警集合：执行日志现由 exceptionNavBadges 统一控制浅红；保留导出供兼容。 */
export const alarmNavBadges = new Set(['execution-logs'])

async function fetchLiveAnnouncements(): Promise<void> {
  const res = await adminAnnouncementsApi.list()
  const body = res.data?.data ?? res.data ?? {}
  const items = body.items || []
  liveAnnouncements.value = items.map((a: Record<string, unknown>) => ({
    id: String(a.id),
    title: String(a.title || ''),
    body: String(a.body || ''),
    severity: (a.severity as LiveAnnouncement['severity']) || 'info',
    status: (a.status as LiveAnnouncement['status']) || 'draft',
    audience: (a.audience as AnnouncementAudience) || 'all',
    publishedAt: (a.publishedAt as string) || null,
    expiresAt: (a.expiresAt as string) || null,
    createdBy: (a.createdBy as string) || null,
    createdAt: String(a.createdAt || '')
  }))
}

export async function liveCreateAnnouncement(data: {
  title: string
  body: string
  severity: string
  audience?: AnnouncementAudience
  expiresAt?: string | null
  publishNow: boolean
}): Promise<void> {
  await adminAnnouncementsApi.create(data as unknown as Record<string, unknown>)
  await fetchLiveAnnouncements()
}

export async function liveUpdateAnnouncement(
  id: string,
  data: { title: string; body: string; severity: string; audience?: AnnouncementAudience; expiresAt?: string | null }
): Promise<void> {
  await adminAnnouncementsApi.update(id, data as unknown as Record<string, unknown>)
  await fetchLiveAnnouncements()
}

export async function livePublishAnnouncement(id: string): Promise<void> {
  await adminAnnouncementsApi.publish(id)
  await fetchLiveAnnouncements()
}

export async function liveArchiveAnnouncement(id: string): Promise<void> {
  await adminAnnouncementsApi.archive(id)
  await fetchLiveAnnouncements()
}

export async function liveDeleteAnnouncement(id: string): Promise<void> {
  await adminAnnouncementsApi.remove(id)
  liveAnnouncements.value = liveAnnouncements.value.filter((a) => a.id !== id)
}

export async function refreshLiveOverview(force = false) {
  if (liveLoading.value && !force) return
  // 并发守卫：避免 auto-refresh 在上一次请求未完成时重复发起
  if (liveRefreshing.value && !force) return
  liveRefreshing.value = true
  try {
    liveOverview.value = await fetchLiveOverview()
  } catch (e) {
    console.error('[live] refreshLiveOverview failed:', e)
    // 失败时不更新 liveOverview，保留上一次成功的数据
  } finally {
    liveRefreshing.value = false
  }
}

export async function refreshLiveSkills() {
  if (liveLoading.value) return
  liveSkillStatsMap.value = await fetchLiveSkills()
}

/* ================= 域级 TTL 缓存 =================
 * 性能审计 S5：Admin 每次进入（AdminConsole boot / 各页 retry）都会触发 loadLiveData，
 * 一次导航 ≈ 11+ HTTP 请求、背后 30+ SQL。这里为每个域记录成功拉取时间戳，
 * TTL 内且已有数据的域直接跳过重拉（页面间跳转 / 导航返回命中缓存）；
 * 失败或空数据的域不满足 ready 条件，下次调用自动重拉。
 * loadLiveData(true)（Shell 刷新按钮）强制绕过缓存全量重拉。
 */
const LIVE_DATA_TTL = 45_000
const liveFetchAt: Record<string, number> = {}
/* 分域 TTL 覆盖：周级聚合样本不需要 45s 级新鲜度——
   spans（近 7 天 200 条样本）喂的是总览健康结论/待办失败计数/执行日志状态条这类
   周级聚合，实测该请求 1.3-3.8s 是全站引导最贵的一笔；45s TTL 使跨页导航
   （超过 45s）反复重付。提到 5 分钟：聚合口径的陈旧容忍远高于此，
   执行日志列表/Trace 有各自的服务端重查，不依赖此样本的新鲜度。 */
const LIVE_DOMAIN_TTL_OVERRIDE: Record<string, number> = {
  spans: 300_000,
}

/* ================= 页面级缓存（非 Boot 域用） =================
 * TeachingSessions / GoalConversations / Feedback / AuditLogs / SessionSecurity 等页面
 * 各自有 onMounted 拉取，不在 boot 域内。用此工具避免页面间切换时重复请求。
 * 用法：fetch 前调 isPageCacheFresh()，fetch 成功后调 markPageFetched()。
 */
const pageFetchAt: Record<string, number> = {}
export function isPageCacheFresh(domain: string): boolean {
  const at = pageFetchAt[domain]
  return !!at && Date.now() - at < LIVE_DATA_TTL
}
export function markPageFetched(domain: string): void {
  pageFetchAt[domain] = Date.now()
}
export function clearPageCache(domain?: string): void {
  if (domain) delete pageFetchAt[domain]
  else Object.keys(pageFetchAt).forEach((k) => delete pageFetchAt[k])
}

/* 2026-10-21 用户拍板「没有测试，测试只是备注」：教学组六页的「真实 / 测试」视角开关退役，
   口径只剩一条——虚拟学习者归自己的域，其余账号一律照常计入。旧的 localStorage 键
   wf_include_virtual 不再读写，留着也不会影响任何页面。 */
/** 各域「已有数据」判定：null 型 ref 以非 null 为准，数组型以非空为准（空列表视为未就绪，下次重拉） */
const liveDomainReady: Record<string, () => boolean> = {
  spans: () => liveSpans.value !== null,
  skills: () => liveSkillStatsMap.value !== null,
  overview: () => liveOverview.value !== null,
  users: () => liveUsers.value.length > 0,
  learners: () => liveLearners.value.length > 0,
  virtuals: () => liveVirtuals.value.length > 0,
  apiConfig: () => liveApiConfig.value !== null,
  topology: () => liveTopoNodes.value.length > 0,
  catalog: () => liveSkillCatalog.value.length > 0,
  registration: () => registrationEnabled.value !== null,
  announcements: () => liveAnnouncements.value.length > 0,
  opsPending: () => liveOpsPending.value.loaded,
  healthSummary: () => liveHealthAbnormal.value !== null,
  virtualStats: () => liveVirtualStatsLoaded.value
}

const liveDomainFresh = (key: string): boolean => {
  const at = liveFetchAt[key]
  const ttl = LIVE_DOMAIN_TTL_OVERRIDE[key] ?? LIVE_DATA_TTL
  return !!at && Date.now() - at < ttl
}

const liveDomainSkippable = (key: string, force: boolean): boolean =>
  !force && liveDomainFresh(key) && liveDomainReady[key]()

/* ================= 总入口 ================= */
/**
 * 渐进式加载：首屏只等 spans + overview（落地页所需），
 * 其余域（含侧栏角标所需的健康异常 / 虚拟运行中计数）后台并行，页面响应式填充；
 * liveLoading 到全部结束才复位。
 * @param force 显式刷新（Shell 刷新按钮）：true 时绕过域级 TTL 缓存全量重拉
 */
export async function loadLiveData(force = false) {
  if (liveLoading.value) return
  liveLoading.value = true
  liveFailures.value = {}
  liveFailureRaw.value = {}
  /* 显式刷新（Shell 顶栏）广播一次：页面自有域由各自 watch(liveRefreshSeq) 重跑，
     与 boot 域同一入口、同一时刻（见 liveRefreshSeq 注释） */
  if (force) liveRefreshSeq.value++

  const jobs: Record<string, () => Promise<unknown>> = {
    spans: async () => { liveSpans.value = await fetchLiveSpans() },
    skills: async () => { liveSkillStatsMap.value = await fetchLiveSkills() },
    overview: async () => { liveOverview.value = await fetchLiveOverview() },
    users: () => fetchLiveUsers(),
    learners: () => fetchLiveLearners(),
    virtuals: fetchLiveVirtuals,
    apiConfig: fetchLiveApiConfig,
    topology: () => fetchLiveTopology(force),
    catalog: fetchLiveSkillCatalog,
    registration: fetchRegistrationSetting,
    announcements: fetchLiveAnnouncements,
    opsPending: fetchLiveOpsPending,
    healthSummary: fetchLiveHealthAbnormal,
    virtualStats: async () => {
      await fetchLiveVirtualStats()
      liveVirtualStatsLoaded.value = true
    }
  }

  // 首屏门闩两笔并行（性能批 2026-09-30）：spans 与 overview 是两个独立 GET，
  // 「spans 先于 overview」原本只是总览待办从 spans 推导（数据落地后的响应式计算），
  // 与请求先后无关；串行 await 会把两笔耗时求和都算进首帧（实测冷启动 6s+6s）。
  const { spans: _s, overview, ...rest } = jobs
  const spansSkippable = liveDomainSkippable('spans', force)
  const overviewSkippable = liveDomainSkippable('overview', force)

  /* 后台诸域与首屏门闩并发起跑（2026-10-04 性能批四段）：原先串行在门闩之后，
     门闩（周窗 200 行样本）会把其余域整体后推同样时长——浏览器时间线实测执行日志页
     因此白等 ~1.8s。两批无数据依赖；「整体失败换错误页」的判定仍只看门闩两笔，
     后台域各自失败只落 liveFailures（局部降级语义不变）。 */
  const entries = Object.entries(rest)
  const background = Promise.all(
    entries.map(async ([key, fn]) => {
      if (liveDomainSkippable(key, force)) return
      try {
        await fn()
        liveFetchAt[key] = Date.now()
      } catch (e) {
        liveFailures.value[key] = errMsg(e)
        liveFailureRaw.value[key] = errRaw(e)
      }
    })
  ).then(() => {
    liveLoading.value = false
  })

  const [spansResult, overviewResult] = await Promise.allSettled([
    spansSkippable ? Promise.resolve() : jobs.spans(),
    overviewSkippable ? Promise.resolve() : overview(),
  ])
  // TTL 时间戳只在真实拉取后刷新：命中缓存跳过时保留原时间戳，否则缓存会被无限续期
  if (!spansSkippable) {
    if (spansResult.status === 'fulfilled') {
      liveFetchAt.spans = Date.now()
      /* boot 样本已更新 → 瀑布的初始样本快照作废（仅 null 时同步的对齐语义会把
         Shell 强刷后的新 boot 数据挡在门外），置空强制瀑布下次挂载重新对齐 */
      waterfallSpans.value = null
    }
    else liveFailures.value.spans = errMsg(spansResult.reason)
  }
  if (!overviewSkippable) {
    if (overviewResult.status === 'fulfilled') liveFetchAt.overview = Date.now()
    else liveFailures.value.overview = errMsg(overviewResult.reason)
  }

  // 核心域（日志）失败才算整体失败；其余局部降级。
  // 阶段 0 R1：后端不可用不再自动降级 demo（杜绝假数据静默展示），
  // 由 AdminConsole 全屏错误页承接（可重试）。liveLoading 交还 false 保证「重试」可用；
  // 后台在途请求自然收尾（结果只落各域 ref，错误页不受影响）。
  if (liveFailures.value.spans && !liveSpans.value?.length) {
    liveLoading.value = false
    return
  }

  // 关键域就绪即放行首屏；后台域已在并行推进
  dataSource.value = 'live'
  void background
}

export function backToDemo() {
  // 生产构建禁止回退演示数据（阶段 0 R1）：demo 仅保留为开发态离线预览
  if (import.meta.env.PROD) return
  dataSource.value = 'demo'
}
