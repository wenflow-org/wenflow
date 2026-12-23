import express, { Request, Response } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { getPlatformSettings, updatePlatformSettings } from '../../services/platform/platform-settings.service';
import { startOfDay, recentDaysStart } from '../../services/time/day-boundary';
import {
  getAgentManifest,
  getCanonicalAgentId,
  getMonitoringGroupMappings,
  getAgentRelations,
  isManifestAgent
} from '../../services/agents/agent-manifest.service';
import { getGateway } from '../../gateway';
import {
  DEFAULT_PATH_AGENT_INPUT_CONFIG,
  getPathAgentInputConfig,
  savePathAgentInputConfig
} from '../../services/agents/agent-config.service';
import pathCoordinator from '../../coordinators/path.coordinator';
import { logger } from '../../utils/logger';
import {
  getPlatformReliabilitySettings,
  getReliabilityHardLimits,
  updatePlatformReliabilitySettings
, isFallbackEffectivelyDisabled } from '../../services/agents/reliability-settings.service';
import { applyRpmLimitsFromSettings } from '../../services/agents/rpm-limit-config.service';
import { telemetryWriter } from '../../services/metrics/telemetry-writer.service';
import { checkIsAdmin } from '../../services/admin/admin-access.service';
import {
  timeoutErrorSignals,
  buildErrorCategoryWhere,
  buildTimeoutCondition,
  classifyFailureCategory
} from '../../services/admin/failure-classification';
import { computeOverviewStats, clearOverviewAllTimeCache, computeClosureCompletionSummary } from '../../services/admin/platform-overview.service';
import { fetchAgentLogRows, fetchAgentLogStats, fetchAgentLogWithAttempts, type AgentLogStatsTuple, type AgentLogRow } from '../../services/admin/platform-agent-logs.service';
import { getPlatformActivityFeed } from '../../services/admin/platform-activity.service';
import { listTeachingSessionsDebug } from '../../services/admin/platform-teaching-sessions.service';
import { triageUnclassifiedFailuresAuto } from '../../services/admin/log-triage.service';
import { runBackgroundTask } from '../../services/jobs/background-task-tracker.service';
import { runManualLogTriage } from './platform-log-triage';


export const OVERVIEW_STATS_TTL_MS = 300 * 1000;
export const ACTIVITY_CACHE_TTL_MS = 60 * 1000;
export const overviewStatsCache = new Map<string, { payload: unknown; cachedAt: number }>();
/** 在途计算去重：key → 未落地的计算 Promise（与缓存共用 key 空间，仅 overview/stats 写入） */
export const overviewStatsInflight = new Map<string, Promise<unknown>>();

/** 拓扑接口缓存（按 range 分 key；45s TTL，负载与概览同量级但刷新要求更高，独立口径） */
export const TOPOLOGY_CACHE_TTL_MS = 45 * 1000;
export const topologyCache = new Map<string, { payload: unknown; cachedAt: number }>();

/** 测试辅助：清空概览/动态缓存与在途句柄（60s TTL 会跨用例复用，污染路由级断言）。
   * 全量累计子缓存（10min TTL，服务层）一并清：否则路由级用例间会复用上一用例的累计口径 */
export function clearOverviewStatsCache(): void {
  overviewStatsCache.clear();
  overviewStatsInflight.clear();
  clearOverviewAllTimeCache();
}

/** 概览统计缓存键（与路由读取、后台预热共用，避免 key 口径漂移）。 */
export function overviewStatsCacheKey(excludeTest: boolean): string {
  return `overview-stats:${excludeTest ? 'real' : 'nonvirtual'}`;
}

/** 预热/后台刷新（schedulers 装配调用）：把总览重算成本搬离用户请求路径。
 *  按 4 分钟节奏刷新（< 5min 主 TTL）→ 请求恒命中缓存；内部同时填服务层两个长缓存子层。
 *  预热口径与路由默认口径一致（parseExcludeTest 缺省 true → real），失败静默（调用方记账）。 */
export async function warmOverviewStatsCache(): Promise<void> {
  const excludeTest = true;
  const data = await computeOverviewStats(false, excludeTest);
  overviewStatsCache.set(overviewStatsCacheKey(excludeTest), { payload: data, cachedAt: Date.now() });
}

/* ===== 执行日志缓存（2026-10-04 性能批三段/四段） =====
 * 统计（groupBy + 周窗 7k+ 行失败文本回表）与列表行（200 行 × metadata 大列）都要读宽行
 * 散落页；夜批写入持续冲刷页缓存使「页热」不可靠 → 进程内缓存：
 * - 统计键覆盖一切影响统计的筛选参数（page/limit/sort 不影响统计）；
 * - 行键 = 全参数签名（page/limit/sort 决定行集，必须入键）。
 * 默认视图形状（壳层 200 行样本 + 执行日志页今日默认视图）由启动预热 + 60s 强制刷新保活，
 * 用户请求恒命中进程内存；读路径过期但仍有旧值时走 SWR（立即返回旧值、重算转后台）——
 * 夜批争抢下重算可长达数秒，绝不让用户请求阻塞在重算上（四段实测 7.8s 慢窗的修法）；
 * 其余形状随用随填、180s（3× 刷新周期）自然过期（筛选变更/翻页即换键走实时）。 */
export const EXEC_LOGS_STATS_TTL_MS = 3 * 60 * 1000;
export const EXEC_LOGS_ROWS_TTL_MS = 3 * 60 * 1000;
export const execLogsStatsCache = new Map<string, { payload: AgentLogStatsTuple; cachedAt: number }>();
export const execLogsStatsInflight = new Map<string, Promise<AgentLogStatsTuple>>();
export const execLogsRowsCache = new Map<string, { payload: AgentLogRow[]; cachedAt: number }>();
export const execLogsRowsInflight = new Map<string, Promise<AgentLogRow[]>>();

/** 统计缓存键：覆盖一切影响统计的筛选参数（page/limit/sort 不影响统计，不入键） */
export function execLogsStatsKey(query: Record<string, unknown>): string {
  const keys = ['timeRange', 'startTime', 'endTime', 'status', 'sourceEntry', 'agentName', 'agentId', 'errorCategory', 'keyword', 'traceId', 'sessionId', 'providerId', 'executionLayer'];
  return keys.map((k) => `${k}=${query[k] ?? ''}`).join('|');
}

/** 行缓存键：全参数签名（page/limit/sort 决定行集，必须入键） */
export function execLogsRowsKey(query: Record<string, unknown>): string {
  const keys = [
    'timeRange', 'startTime', 'endTime', 'status', 'sourceEntry', 'agentName', 'agentId', 'errorCategory', 'keyword', 'traceId', 'sessionId',
    // 2026-12-05：按 providerId / executionLayer 取某 Skill 的网关行（补模型与 Token）——
    // 不入键会让不同 Skill 命中同一份行缓存
    'providerId', 'executionLayer',
    'page', 'limit', 'sort', 'order',
  ];
  return keys.map((k) => `${k}=${query[k] ?? ''}`).join('|');
}

/** 简单容量保护：检索类筛选可产生较多键，超限时清掉最旧一半 */
export function trimCacheByAge<T>(cache: Map<string, { payload: T; cachedAt: number }>, limit = 200): void {
  if (cache.size <= limit) return;
  const byAge = [...cache.entries()].sort((a, b) => a[1].cachedAt - b[1].cachedAt);
  for (const [k] of byAge.slice(0, Math.floor(limit / 2))) cache.delete(k);
}

/** 读缓存通用实现（统计/行共用）：
 * - 新鲜（age < ttl）直接返回；
 * - force（周期刷新）跳过新鲜判断，强制重算并替换——否则 TTL 内的缓存会让定时刷新变 no-op；
 * - 过期但有旧值 → stale-while-revalidate：立即返回旧值，重算转后台（失败静默，旧值兜底）；
 * - 完全冷键 → 阻塞在重算上（在途去重与 force/普通读共享同一 inflight 句柄）。 */
export async function getExecLogsCached<T>(
  cache: Map<string, { payload: T; cachedAt: number }>,
  inflight: Map<string, Promise<T>>,
  key: string,
  compute: () => Promise<T>,
  ttlMs: number,
  force = false
): Promise<T> {
  const cached = cache.get(key);
  if (!force && cached && Date.now() - cached.cachedAt < ttlMs) {
    return cached.payload;
  }
  const running = inflight.get(key);
  if (running) return cached ? cached.payload : running;
  const computation = compute()
    .then((payload) => {
      trimCacheByAge(cache);
      cache.set(key, { payload, cachedAt: Date.now() });
      return payload;
    })
    .finally(() => {
      if (inflight.get(key) === computation) inflight.delete(key);
    });
  inflight.set(key, computation);
  if (!force && cached) {
    void computation.catch(() => {});
    return cached.payload;
  }
  return computation;
}

export async function getExecLogsStatsCached(key: string, compute: () => Promise<AgentLogStatsTuple>, force = false): Promise<AgentLogStatsTuple> {
  return getExecLogsCached(execLogsStatsCache, execLogsStatsInflight, key, compute, EXEC_LOGS_STATS_TTL_MS, force);
}

export async function getExecLogsRowsCached(key: string, compute: () => Promise<AgentLogRow[]>, force = false): Promise<AgentLogRow[]> {
  return getExecLogsCached(execLogsRowsCache, execLogsRowsInflight, key, compute, EXEC_LOGS_ROWS_TTL_MS, force);
}

/** 执行日志「近 7 天」窗口起点：今天 + 前 6 个本地日（7 个日桶）。
 *
 *  2026-12-06 数据复查（同一页 137 vs 93 打架的根因）：路由的 timeRange 分支已在
 *  2026-12-03 改成 `today - 6 天`（7 个日桶，与成本分析 / 侧栏同名口径），但**默认视图
 *  预热**这里仍是 `today - 7 天`（8 个日桶）。统计缓存键不含 limit，于是浏览器默认视图
 *  （timeRange=week&limit=200）命中预热的 8 日桶，而「仅失败」筛选
 *  （timeRange=week&status=failed）走实时 7 日桶——同一页出现 368/137 与 162/93 两套数，
 *  侧栏角标、总览待办也继承了那一个多出来的日桶。
 *  现在窗口起点只此一处定义，路由与预热都调它，改口径不会再分叉。 */
export function execLogsWeekStart(now: Date = new Date()): Date {
  return recentDaysStart(7, now);
}

/** 默认视图 where：周窗/今日两档（与路由 timeRange 分支同构；壳层 span 样本用 week、
 *  执行日志页默认筛选用 today）。canary 排除子句与路由默认视图逐字对齐。 */
type AgentLogsWhere = Parameters<typeof fetchAgentLogStats>[0]['where'];

export type ExecLogsDefaultWhere = AgentLogsWhere & {
  AND: AgentLogsWhere[];
  calledAt: { gte: Date };
};

export function defaultExecLogsWhereFor(timeRange: 'week' | 'today'): { where: ExecLogsDefaultWhere; statsWhere: ExecLogsDefaultWhere; canaryWhere: ExecLogsDefaultWhere } {
  const today = startOfDay(new Date());
  const gte = timeRange === 'week' ? execLogsWeekStart() : today;
  const where: ExecLogsDefaultWhere = {
    AND: [{ NOT: { agentId: 'path-agent' } }, { sourceEntry: { not: 'system-canary' } }],
    calledAt: { gte },
  };
  const statsWhere: ExecLogsDefaultWhere = { ...where, AND: [where.AND[0]] };
  const canaryWhere: ExecLogsDefaultWhere = { ...where, AND: [where.AND[0], { sourceEntry: 'system-canary' }] };
  return { where, statsWhere, canaryWhere };
}

/** 默认视图形状 = 实际请求逐字签名（键含全参数，必须与前端 URL 完全一致才算命中）：
 *  ① 壳层 200 行样本（fetchLiveSpans → timeRange=week&limit=200）；
 *  ② 执行日志页默认视图（limit=30&page=1&timeRange=today&sort=calledAt&order=desc，浏览器实抓）。 */
export const EXEC_LOGS_DEFAULT_SHAPES: Array<{ query: Record<string, unknown>; timeRange: 'week' | 'today' }> = [
  { query: { timeRange: 'week', limit: '200' }, timeRange: 'week' },
  { query: { limit: '30', page: '1', timeRange: 'today', sort: 'calledAt', order: 'desc' }, timeRange: 'today' },
];

/** 填默认视图的统计 + 行样本；启动预热（force=false）与 60s 周期刷新（force=true）共用。
 *  顺序执行：与夜批重 IO 并发实测互相拖长 3-6 倍（二段结论），后台刷新不赶时间。 */
export async function fillExecLogsDefaultCaches(force = false): Promise<void> {
  for (const { query, timeRange } of EXEC_LOGS_DEFAULT_SHAPES) {
    const { where, statsWhere, canaryWhere } = defaultExecLogsWhereFor(timeRange);
    const limitNum = Math.min(200, Math.max(1, Math.floor(Number(query.limit)) || 20));
    const pageNum = Math.max(1, Math.floor(Number(query.page)) || 1);
    await getExecLogsStatsCached(execLogsStatsKey(query), () =>
      fetchAgentLogStats({ where, canaryWhere, statsWhere, canarySourceEntry: 'system-canary' }), force);
    await getExecLogsRowsCached(execLogsRowsKey(query), () =>
      fetchAgentLogRows({ where, skip: (pageNum - 1) * limitNum, limitNum, logOrderBy: [{ calledAt: 'desc' }, { id: 'desc' }] }), force);
  }
}

/** 启动预热（schedulers 装配调用） */
export async function warmExecLogsStatsCache(): Promise<void> {
  await fillExecLogsDefaultCaches(false);
}

/** 周期刷新（schedulers 每 60s 调用）：force 强制重算替换（TTL 内检查会让刷新变 no-op）；
 *  失败静默，旧值继续兜底（读路径 SWR），用户请求恒不为重算等待。 */
export async function refreshExecLogsCache(): Promise<void> {
  await fillExecLogsDefaultCaches(true);
}

/** 测试辅助：清空执行日志统计/行缓存与在途句柄（模块级缓存跨用例复用会污染路由级断言） */
export function __clearExecLogsCachesForTests(): void {
  execLogsStatsCache.clear();
  execLogsStatsInflight.clear();
  execLogsRowsCache.clear();
  execLogsRowsInflight.clear();
}

/** 测试辅助：把所有条目置为已过期（TTL 为分钟级，用例内无法等待自然过期） */
export function __expireExecLogsCachesForTests(): void {
  for (const entry of execLogsStatsCache.values()) entry.cachedAt = 0;
  for (const entry of execLogsRowsCache.values()) entry.cachedAt = 0;
}

