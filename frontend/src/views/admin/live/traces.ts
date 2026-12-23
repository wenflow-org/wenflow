/**
 * live 数据层 · 执行日志 / Trace 瀑布
 * 日志行 → TraceSpan 映射与网关配对、瀑布分页/直达、日志筛选分页与详情。
 * 拆分自 views/admin/live.ts（Phase 3.1.2），仅做物理迁移，行为不变。
 */
import { ref } from 'vue'
import { adminAgentsApi, adminRuntimeDefinitionsApi } from '@/api/adminApi'
import { liveSpans, type TraceSpan } from '../store'
import { errMsg, liveBootLogStats, LIVE_SPANS_SAMPLE_LIMIT, type LiveLogStats } from './core'
import { liveExecWeekStats, liveLogStats } from './overview'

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

/* 模块内部共享（供 loader 等兄弟模块 import；不属于拆分前 live.ts 的公开导出面） */
export { fetchLiveSpans }
