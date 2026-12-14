/**
 * live 数据层 · 跨域共享核心
 * 全局加载状态 / 失败记录 / 通用错误与时间格式化 / 跨域 TTL 与页面缓存。
 * 拆分自 views/admin/live.ts（Phase 3.1.2），仅做物理迁移，行为不变。
 */
import { ref } from 'vue'
import { humanizeHttpError } from '../terms'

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

/** 壳层 boot 采样（近 7 天 · 200 行）同请求返回的 stats：**全量口径**（stats 按 where 全窗聚合，
 *  与行的 limit 无关）。喂两处：瀑布「样本 N / 全量 M」口径，以及总览待办/侧栏角标的
 *  by-agent 失败与失败总数（2026-10-28 数据审计 P1，替代采样数）。
 *  不写 liveLogStats——壳层周数字不得冒充执行日志页的当前窗口读数（B22/F8-1） */
const liveBootLogStats = ref<LiveLogStats | null>(null)

/** 执行日志 boot 样本上限：总览「采样窗口失败数」等派生口径的文案必须与此同源（P1#1 诚实化） */
const LIVE_SPANS_SAMPLE_LIMIT = 200

/** 列表「全量加载」上限：客户端排序/聚合需要全量数据；超过此数仍会截断（状态条「已截断」提示）。
 *  取值权衡：这些管理列表按「客户端全量 + 本地筛选/排序/分页」架构，故一次性拉全量；
 *  规模真超出时再评估改为服务端分页。 */
const LIVE_LIST_FULL_LIMIT = 1000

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

const liveDomainFresh = (key: string): boolean => {
  const at = liveFetchAt[key]
  const ttl = LIVE_DOMAIN_TTL_OVERRIDE[key] ?? LIVE_DATA_TTL
  return !!at && Date.now() - at < ttl
}

/* 跨域共享的内部符号（供 traces / overview / learners / virtuals / loader 读取）：
   不属于拆分前 live.ts 的公开导出面，故用集中导出而非 export 声明。 */
export {
  liveBootLogStats,
  LIVE_SPANS_SAMPLE_LIMIT,
  LIVE_LIST_FULL_LIMIT,
  liveFetchAt,
  liveDomainFresh
}
