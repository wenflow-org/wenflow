import prisma from '../../config/database';
import telemetryPrisma from '../../config/telemetry-database';
import { hourKeyOf, startOfHour, dayKeyOf, addDaysToDayKey, startOfDay, recentDaysStart, getAppTimeZone } from '../time/day-boundary';
import { buildNonVirtualUserWhere, buildRealUserWhere, findNonVirtualUserIds, findRealUserIds } from '../../utils/test-account';
import { classifyFailureCategory, classifyFailureKind, isTimeoutLog } from './failure-classification';
import { isUpstreamFailureCategory } from '../../gateway/api-gateway/upstream-failure';
import { accumulateCost, createCostBucket } from '../cost/call-cost-aggregation';
import {
  parseClosureObservation,
  summarizeClosureObservations,
  type ClosureObservation,
  type ClosureTrack,
} from '../learning/closure-observability';

/**
 * 平台概览统计（GET /api/admin/overview/stats 的数据层）。
 * 由 routes/admin/platform.ts 下沉：computeOverviewStats 全量聚合 + 24h 脉搏分桶纯函数。
 */
export interface HourlyTrendBucket {
  time: string;
  label: string;
  total: number;
  error: number;
  timeout: number;
}

/**
 * 24h 脉搏全量聚合（P0-1：替代 take:50 抽样）。
 * 桶窗口与查询窗口同源：windowStart = 当前整点 - 23h，覆盖 [windowStart, now] 恰好 24 个整点桶，
 * 「总数 = 各小时之和」恒成立；窗口外（含未来时间戳）的日志一律不计入。
 * 所有键用本地时间生成，与查询 where（gte windowStart）对齐，避免抽样/错位导致的静默失真。
 */
export function buildHourlyTrend(
  logs: Array<{
    calledAt: Date | string;
    success: boolean;
    /** 7d 趋势行只取 calledAt+success（覆盖索引）；超时分类由失败行覆盖层完成，本字段可缺 */
    errorCode?: string | null;
    errorCategory?: string | null;
  }>,
  windowStart: Date,
  now: Date = new Date()
): HourlyTrendBucket[] {
  const hourKeys: string[] = [];
  const hourlyTrendMap: Record<string, { total: number; error: number; timeout: number }> = {};

  for (let i = 23; i >= 0; i -= 1) {
    // 小时桶按**应用时区**（day-boundary），不再用机器本地时区
    const d = new Date(startOfHour(now).getTime() - i * 3600000);
    const key = hourKeyOf(d);
    hourKeys.push(key);
    hourlyTrendMap[key] = { total: 0, error: 0, timeout: 0 };
  }

  for (const log of logs) {
    const d = new Date(log.calledAt);
    if (d.getTime() < windowStart.getTime() || d.getTime() > now.getTime()) continue;

    const key = hourKeyOf(d);
    if (!hourlyTrendMap[key]) continue;

    hourlyTrendMap[key].total += 1;
    if (!log.success) {
      if (isTimeoutLog(log)) {
        hourlyTrendMap[key].timeout += 1;
      } else {
        hourlyTrendMap[key].error += 1;
      }
    }
  }

  return hourKeys.map(key => {
    const [year, month, day, hour] = key.split('-').map(Number);
    const d = new Date(year, month - 1, day, hour);
    const point = hourlyTrendMap[key];
    return {
      time: d.toISOString(),
      label: `${String(hour).padStart(2, '0')}:00`,
      total: point.total,
      error: point.error,
      timeout: point.timeout
    };
  });
}

/* ===== 全量累计计数（长缓存子层） =====
 * agent_call_logs 的「全历史调用总数/成功率」是两个全表 groupBy（9 万行宽行扫描，实测各 ~550ms），
 * 而累计口径天然变化极慢。拆出 10 分钟 TTL 子缓存：60s 主缓存过期重算时不再每次付这两笔全表扫；
 * fresh=1（总览手动刷新）与进程重启照常绕过。 */
const ALL_TIME_CACHE_TTL_MS = 10 * 60 * 1000;
let allTimeCache: { payload: { total: number; success: number; totalAll: number }; cachedAt: number } | null = null;
let allTimeInflight: Promise<{ total: number; success: number; totalAll: number }> | null = null;

export function clearOverviewAllTimeCache(): void {
  allTimeCache = null;
  allTimeInflight = null;
  sevenDayScanCache = null;
  sevenDayScanInflight = null;
}

/**
 * 从课后总结执行日志的 output 里判定来源（#70 P-45）。
 * handler 成功路径**恒返回 success:true**，用 success 推断会把降级输出统计成「模型产出」，
 * 降级率长期看不见——必须读显式 sources/summarySource。
 * 返回 null = 不是可识别的 agent-output-v1 输出。
 *
 * 注意：agent_call_logs.output 在落库前经 executor 的 summarizeSkillPayload 深度裁剪
 * （executor.ts:54 对 depth>=2 直接写 '[max-depth]'），teaching-wrapup 唯一的来源字段
 * internal.ext.sessionWrapup 会被整段抹掉。因此本函数只看「未裁剪」的日志形状，
 * 不能因为 ext 不是对象就回退 success（那会把裁剪后的行误判成 model）；
 * KPI 实际读数是持久化产物 teaching_sessions.wrapup，见 classifyPersistedWrapupSource。
 */
export function classifyWrapupSource(output: unknown): {
  summaryModel: boolean;
  evaluationModel: boolean;
  evaluationAiFallback: boolean;
} | null {
  type WrapupOutputShape = {
    schemaVersion?: string;
    success?: boolean;
    internal?: {
      ext?: {
        sessionWrapup?: {
          result?: { summarySource?: string; evaluationSource?: string };
          artifact?: { sources?: { summary?: string; evaluation?: string } };
        };
      };
    };
  };
  let parsed: WrapupOutputShape | null;
  try {
    parsed = (typeof output === 'string' ? JSON.parse(output) : output) as WrapupOutputShape;
  } catch {
    return null;
  }
  if (parsed?.schemaVersion !== 'agent-output-v1') return null;
  const ext = parsed?.internal?.ext;
  // 落库日志被深度裁剪（ext 变成 '[max-depth]' 字符串）时来源不可知——返回 null 不计数，
  // 不能回退 success 推断，否则 100% 被误判为 model（#70 的 0 降级就是这么来的）。
  if (!ext || typeof ext !== 'object') return null;
  const wrapup = ext.sessionWrapup;
  if (!wrapup || typeof wrapup !== 'object') return null;
  const summarySource = wrapup?.result?.summarySource ?? wrapup?.artifact?.sources?.summary;
  const evaluationSource = wrapup?.result?.evaluationSource ?? wrapup?.artifact?.sources?.evaluation;
  // 旧格式（无来源字段）才回退 success 推断
  const legacyOk = parsed?.success !== false;
  return {
    summaryModel: summarySource ? summarySource === 'model' : legacyOk,
    evaluationModel: evaluationSource ? evaluationSource === 'model' : legacyOk,
    evaluationAiFallback: evaluationSource === 'ai-fallback',
  };
}

/**
 * 从持久化产物 teaching_sessions.wrapup 判定来源（#70 的正式读数口径）。
 * 形状见 teaching-wrapup 的 artifact：{ status, sources: { summary, evaluation }, ... }；
 * 兼容顶层 summarySource/evaluationSource（与 learning-state.service.ts 的既有解析同构）。
 * 返回 null = wrapup 缺失/坏 JSON/无任何来源字段（不参与抽样分母）。
 */
export function classifyPersistedWrapupSource(wrapup: unknown): {
  summaryModel: boolean;
  evaluationModel: boolean;
  evaluationAiFallback: boolean;
} | null {
  type PersistedWrapupShape = {
    summarySource?: unknown;
    evaluationSource?: unknown;
    sources?: { summary?: unknown; evaluation?: unknown };
  };
  let parsed: PersistedWrapupShape | null;
  try {
    parsed = (typeof wrapup === 'string' ? JSON.parse(wrapup) : wrapup) as PersistedWrapupShape;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const summarySource = parsed.summarySource ?? parsed.sources?.summary;
  const evaluationSource = parsed.evaluationSource ?? parsed.sources?.evaluation;
  // 两者都缺失 = 不是带来源信息的 wrapup 产物，不计数（不能猜）
  if (summarySource == null && evaluationSource == null) return null;
  return {
    summaryModel: summarySource === 'model',
    evaluationModel: evaluationSource === 'model',
    evaluationAiFallback: evaluationSource === 'ai-fallback',
  };
}

async function computeAllTimeCallStats(realUserIds: string[], force = false): Promise<{ total: number; success: number; totalAll: number }> {
  if (!force && allTimeCache && Date.now() - allTimeCache.cachedAt < ALL_TIME_CACHE_TTL_MS) {
    return allTimeCache.payload;
  }
  if (allTimeInflight) return allTimeInflight;
  const computation = (async () => {
    /* 性能（2026-10-04 页面加载性能批）：原用 businessExecutionWhere（executionLayer IS NULL OR
       != 'api-gateway'）直接 groupBy——8.5GB 表下计划对行评估 OR 谓词无法走索引，实测 3.2s
       （撞上日志保留清理时 21s）。全部口径改「可索引计数相减」，两步恒等：
       ① 业务行 = 全量 − gateway 行（executionLayer IS NULL 在两侧一致保留，同快照对拍相等）；
       ② 一律不用 GROUP BY：Prisma 对 `userId IN (281) + GROUP BY success` 会选 success 索引
          全表扫（为省分组排序，实测 2-2.6s），拆成等值 count 后走 userId 覆盖索引（实测 20-60ms）。
       注意 gateway 侧计数必须按 success 拆两笔（success 混合时计划退化为 gateway 侧扫描，1-15s）。 */
    const [realAllTotal, realAllSuccess, gatewayOwnedSuccess, gatewayOwnedFailed, allTotal, gatewayTotal] =
      await Promise.all([
        telemetryPrisma.agent_call_logs.count({ where: { userId: { in: realUserIds } } }),
        telemetryPrisma.agent_call_logs.count({ where: { userId: { in: realUserIds }, success: true } }),
        telemetryPrisma.agent_call_logs.count({ where: { userId: { in: realUserIds }, success: true, executionLayer: 'api-gateway' } }),
        telemetryPrisma.agent_call_logs.count({ where: { userId: { in: realUserIds }, success: false, executionLayer: 'api-gateway' } }),
        telemetryPrisma.agent_call_logs.count(),
        telemetryPrisma.agent_call_logs.count({ where: { executionLayer: 'api-gateway' } }),
      ]);
    const gatewayOwned = gatewayOwnedSuccess + gatewayOwnedFailed;
    return {
      // 真实用户口径业务行 = 真实用户全量 − 真实用户 gateway 行
      total: realAllTotal - gatewayOwned,
      success: realAllSuccess - gatewayOwnedSuccess,
      // 全量口径业务行 = 全量 − gateway（恒等：业务 = NOT gateway，含 executionLayer IS NULL）
      totalAll: allTotal - gatewayTotal,
    };
  })();
  allTimeInflight = computation;
  try {
    const payload = await computation;
    allTimeCache = { payload, cachedAt: Date.now() };
    return payload;
  } finally {
    if (allTimeInflight === computation) allTimeInflight = null;
  }
}

/* ===== 近 7 天两次大扫描（长缓存子层） =====
 * 单扫架构的两笔重扫：agent_call_logs 7d 全量行（~9 万行、含 error 文本）与
 * llm_execution_attempts 7d 全量行（~9 万行），实测各 ~3s，是 5min 主缓存到期重算的主要构成。
 * 两者派生的都是趋势/排行/24h 脉搏/7d 口径图表指标（口径上容忍分钟级陈旧），拆出 10 分钟 TTL
 * 子缓存后重算只剩计数类查询（~1-2s）。今日 KPI 同源于 agentScan7d（与主缓存合计 ≤10min 陈旧）；
 * fresh=1 手动刷新绕过本层拿真值（语义不变）。启动预热 + 4 分钟后台刷新兜底（schedulers）。 */
const SEVEN_DAY_SCAN_CACHE_TTL_MS = 10 * 60 * 1000;
/** 业务执行层口径（排除 api-gateway 自身调用）：OR 谓词不走索引，仅用于本文件两处 7d 单扫
 *  （扫描本就按 calledAt 窗口索引取行）；计数类聚合一律改「全量 − gateway」等值减法。 */
const BUSINESS_EXECUTION_WHERE = {
  OR: [{ executionLayer: null }, { executionLayer: { not: 'api-gateway' } }],
};
type AgentScanRow = {
  calledAt: Date;
  success: boolean;
  userId: string | null;
  agentId: string | null;
  errorCategory: string | null;
  errorCode: string | null;
  error: string | null;
  triageCategory: string | null;
};
type SevenDayScans = {
  agentScan7d: AgentScanRow[];
  llmScan7d: Array<{ userId: string | null; resolvedModel: string | null; _count: { _all: number }; _sum: { totalTokens: number | null } }>;
  /** 执行日志同窗失败行数（全部账号、含网关层，判据与执行日志页「状态 → 仅失败」同源）。 */
  logFailed7d: number;
};
let sevenDayScanCache: { payload: SevenDayScans; cachedAt: number } | null = null;
let sevenDayScanInflight: Promise<SevenDayScans> | null = null;

async function getSevenDayScans(
  sevenDaysAgo: Date,
  force = false,
): Promise<SevenDayScans> {
  if (!force && sevenDayScanCache && Date.now() - sevenDayScanCache.cachedAt < SEVEN_DAY_SCAN_CACHE_TTL_MS) {
    return sevenDayScanCache.payload;
  }
  if (sevenDayScanInflight) return sevenDayScanInflight;
  const computation = (async (): Promise<SevenDayScans> => {
    /* 顺序执行（2026-10-04 复测）：两笔 ~9 万行大扫并发时互抢页缓存/WAL，单笔墙钟被拉长 3-6 倍
     * （隔离 1.5s ↔ 并发 3.4s+）；串行总墙钟更短，且减少对在线小查询的干扰。 */
    // 单扫 1：agent_call_logs 近 7 天全量行（含虚拟/测试/孤儿，端内分桶）
    // 消费方：今日 5 计数 / activeAgents24h / trend7d / topSkills / last24h 脉搏（含超时覆盖）/
    // calls7d 与 calls7dAll / 失败归因行。select 按消费方并集取最小列集；
    // 不 orderBy——所有消费方都按时间键分桶，与行序无关（省一次排序）。
    const agentScan7d = await telemetryPrisma.agent_call_logs.findMany({
      where: { ...BUSINESS_EXECUTION_WHERE, calledAt: { gte: sevenDaysAgo } },
      select: {
        calledAt: true,
        success: true,
        userId: true,
        agentId: true,
        errorCategory: true,
        errorCode: true,
        error: true,
        triageCategory: true,
      },
    });

    // 单扫 2：llm_execution_attempts 近 7 天 SQL GROUP BY 聚合（替代全量行拉取进 JS）
    const llmScan7d = await telemetryPrisma.llm_execution_attempts.groupBy({
      by: ['userId', 'resolvedModel'],
      where: { startedAt: { gte: sevenDaysAgo } },
      _count: { _all: true },
      _sum: { totalTokens: true },
    });

    /* wrapup 来源分布抽样（50 条）同样已移出本函数（2026-12-05 口径走查）：
       它是教学会话的业务量，必须跟随 excludeTest 口径；本函数只保留两笔与账号口径
       无关的运行量大扫（调用日志 / token 尝试），按 10 分钟缓存共享。
       #70：读持久化产物 teaching_sessions.wrapup，而不是 agent_call_logs.output——
       后者落库前经 summarizeSkillPayload 深度裁剪（internal.ext 变成 '[max-depth]'），
       来源字段结构性丢失，导致 summaryFallback 恒 0。 */

    /* 单扫 3：执行日志同窗失败行数（计数，不拉行）。
       2026-12-06 数据复查：总览待办写「近 7 天 8 次」，执行日志侧栏写「93」，
       同一件事两个数、只靠文案解释「还有虚拟学习者和网关层」。把这个数直接取回来，
       读者不必自己换算。判据与日志路由的 status=failed 完全一致：
       success=false（含超时）+ 排除 path-agent 阶段事件 + 排除 system-canary 探针。
       与账号口径无关（全账号），所以能和上面两笔一起进 10 分钟共享缓存。 */
    const logFailed7d = await telemetryPrisma.agent_call_logs.count({
      where: {
        calledAt: { gte: sevenDaysAgo },
        success: false,
        NOT: { agentId: 'path-agent' },
        sourceEntry: { not: 'system-canary' },
      },
    });

    return { agentScan7d, llmScan7d, logFailed7d };
  })();
  sevenDayScanInflight = computation;
  try {
    const payload = await computation;
    sevenDayScanCache = { payload, cachedAt: Date.now() };
    return payload;
  } finally {
    if (sevenDayScanInflight === computation) sevenDayScanInflight = null;
  }
}

/**
 * 平台概览统计。
 *
 * excludeTest（2026-12-05 口径走查）：业务量与**业务列表页**同口径。
 * 总览此前固定走 buildNonVirtualUserWhere（只排虚拟学习者），而五张业务列表
 * （目标对话 / 学习路径 / 教学会话 / 学习状态 / 复习积压）默认排除测试账号，
 * 于是同一事实在两处差一倍：实测「路径进行中」总览 51 / 列表 24、「目标对话」
 * 总览 active 16 而列表 36 条——77 个非虚拟账号里 66 个是 vcheck_/e2e_ 批量回归账号。
 *
 * 取 excludeTest=true 时业务量（用户 / 路径 / 任务 / 对话）改用 buildRealUserWhere，
 * 与列表页逐项对得上；调用量 / token / 成本属**系统运行观测**，仍走非虚拟口径
 * （测试账号确实产生了真实网关负载：实测调用日志非虚拟 5589 行 / 真实 4034 行，
 * 把它们从运行量里抹掉会让成本与调用曲线失真）。
 */
export async function computeOverviewStats(force = false, excludeTest = false): Promise<unknown> {
    // 获取今日统计（**应用时区本地日**，与学习侧日界同口径）
    const today = startOfDay(new Date());
    const tomorrow = new Date(today.getTime() + 86400000);
    const nowTs = Date.now();
    /* 「近 7 天」= 今天 + 前 6 个本地日（7 个日桶）。
       2026-12-06 数据复查：原实现是 now - 7×24h 的滚动窗，而同名的执行日志 / 成本分析 /
       侧栏（含执行日志默认视图预热）都按 7 个本地日桶算（2026-12-03 已对齐），于是同一个
       「近 7 天」两套起点：滚动窗多出 7 天前那半日，总览 210 次 / 执行日志 162 次并存。
       另外 trend7d 本来就是 7 个日桶（addDaysToDayKey 生成），滚动窗会让首桶被截成半桶，
       与其余六桶不可比。现统一为日桶：窗口长度仍是 7 天，只把起点从「现在往前 7 天」
       改成「今天往前 6 天」。 */
    const RECENT_WINDOW_DAYS = 7;
    const sevenDaysAgo = recentDaysStart(RECENT_WINDOW_DAYS);
    const rolling24hStart = new Date(nowTs - 24 * 3600000);

    // 脉搏窗口与桶窗口同源：当前整点 - 23h（[start, now] 恰好 24 个整点桶），
    // 保证「24h 总数 = 各小时之和」恒成立；活跃 Agent 统计仍用严格 24h 滚动窗口。
    const trendWindowStart = new Date(startOfHour(new Date()).getTime() - 23 * 3600000);

    // 运行量口径 = 全部非虚拟账号（2026-10-21 用户拍板「没有测试，测试只是备注」）：
    // 虚拟学习者归自己的域并从统计里剔除，测试/审计账号照常计入——它们消耗的是真网关配额。
    const realUserIds = await findNonVirtualUserIds();
    const realUserSet = new Set(realUserIds);
    /** 统计用的账号 where（同一请求内复用，避免重复扫描 users 表） */
    const statRealUserWhere = await buildNonVirtualUserWhere({ deletedAt: null });
    /* 业务量口径（2026-12-05）：excludeTest 时与业务列表页同源（排除测试/审计账号），
       否则退回非虚拟口径。只作用于用户/路径/任务/对话这四组业务事实；
       调用量、token、成本仍用上面的非虚拟口径（理由见函数头注释）。 */
    /* D6-02（2026-12-29 审计）：任务 KPI 走 subtasks.userId 归属过滤，这里的 id 清单必须与
       statBizUserWhere 同源——同样叠加 deletedAt: null，否则已软删用户的 subtasks 仍被计入
       「总任务数/已完成任务数」，与同页用户/路径/对话（走 statBizUserWhere）不是同一批人。
       运行量口径 realUserSet 保持非虚拟全量（含软删账号的历史调用仍计入成本/调用观测）。 */
    const bizUserIds = excludeTest
      ? await findRealUserIds({ deletedAt: null })
      : await findNonVirtualUserIds({ deletedAt: null });
    const bizUserSet = new Set(bizUserIds);
    const statBizUserWhere = excludeTest
      ? await buildRealUserWhere({ deletedAt: null })
      : statRealUserWhere;
    // 虚拟/测试账号 = 全部用户 − 真实用户（差集互补，口径严格无遗漏），供「虚拟调用」独立指标；
    // userId 为 NULL 的孤儿行不落入任何口径的「今日虚拟」计数（与原 SQL in 语义一致）
    const virtualUserSet = new Set(
      (await prisma.users.findMany({ select: { id: true } })).map((u) => u.id).filter((id) => !realUserSet.has(id))
    );

    // 并行查询所有统计数据。
    // 性能批 2026-10-01：原 11 次 agent_call_logs 查询（今日 5 count + 24h groupBy + 7d 双 groupBy
    // + 失败行/趋势行两次 findMany + skill groupBy）与 3 次 llm_execution_attempts 查询
    // （双 aggregate + models groupBy）各合并为**一次 7d 窗口行级拉取**，real/virtual/All 口径
    // 全部端内 Set 分桶聚合——实测重算 21-26s 的主要构成就是这 14 次重复窗口扫描。
    const [
      totalUsers,
      newUsersToday,
      activeUsersToday,
      totalPaths,
      failedPaths,
      activePaths,
      totalTasks,
      completedTasks,
      totalConversations,
      completedConversations,
      activeConversations,
      allTimeStats,
      sevenDayScans,
      todayCostGroupsReal,
      todayCachedGroupsReal,
      todayCostGroupsAll,
      todayCachedGroupsAll,
      newUsers7dRows,
      rawActiveUsers7dRows,
      wrapupRows
    ] = await Promise.all([
      // 总用户数（业务量口径）
      prisma.users.count({
        where: statBizUserWhere,
      }),
      
      // 今日新增用户（业务量口径）
      prisma.users.count({
        where: {
          ...statBizUserWhere,
          createdAt: {
            gte: today,
            lt: tomorrow,
          },
        },
      }),
      
      // 今日活跃用户（有学习会话，业务量口径）
      prisma.teaching_sessions.findMany({
        where: {
          users: statBizUserWhere,
          startTime: {
            gte: today,
            lt: tomorrow,
          },
        },
        distinct: ['userId'],
        select: { userId: true },
      }),
      
      // 总学习路径数（业务量口径）
      prisma.learning_paths.count({
        where: { users: statBizUserWhere },
      }),

      // 生成失败的学习路径数（断点归因用，业务量口径）
      prisma.learning_paths.count({
        where: { users: statBizUserWhere, status: 'failed' },
      }),
      
      // 活跃学习路径（有未完成的任务，业务量口径）
      prisma.learning_paths.findMany({
        where: {
          users: statBizUserWhere,
          milestones: {
            some: {
              subtasks: {
                some: {
                  status: {
                    in: ['todo', 'in_progress'],
                  },
                },
              },
            },
          },
        },
        select: { id: true },
      }),
      
      // 总任务数（业务量口径）
      // 口径修复：subtasks.users 关系建在 usersId 上，而生产创建路径只写 userId（usersId 全为 null），
      // 用 users 关系过滤会恒为 0 → 漏斗「任务/完成」永久 0。改为按 userId 归属过滤。
      // D6-02：bizUserSet 已与 statBizUserWhere 同源（含 deletedAt: null），不再计入软删用户。
      prisma.subtasks.count({
        where: { userId: { in: [...bizUserSet] } },
      }),
      
      // 已完成任务数（业务量口径）
      prisma.subtasks.count({
        where: {
          userId: { in: [...bizUserSet] },
          status: 'completed',
        },
      }),
      
      // 总对话数（业务量口径）
      prisma.goal_conversations.count({
        where: { users: statBizUserWhere },
      }),

      // 完成澄清的对话数（漏斗"目标"口径，业务量口径）
      prisma.goal_conversations.count({
        where: { users: statBizUserWhere, status: 'completed' },
      }),
      
      // 活跃对话（业务量口径）
      prisma.goal_conversations.count({
        where: {
          users: statBizUserWhere,
          status: 'active',
        },
      }),
      
      // 全量累计调用数（长缓存子层：全表聚合拆到 10 分钟 TTL，见 computeAllTimeCallStats）
      computeAllTimeCallStats([...realUserSet], force),

      // 近 7 天两次大扫描（长缓存子层：10 分钟 TTL，见 getSevenDayScans）
      getSevenDayScans(sevenDaysAgo, force),

      /* 今日预估成本（真实用户主口径，与今日调用/成功率同源）：
         仅统计 realUserSet 内的网关层 token 行，避免「今日调用 0、成功率 —、成本 ≈ $0.4959」。 */
      realUserSet.size > 0
        ? telemetryPrisma.agent_call_logs.groupBy({
            by: ['model'],
            where: {
              executionLayer: 'api-gateway',
              tokensUsed: { gt: 0 },
              calledAt: { gte: today, lt: tomorrow },
              userId: { in: [...realUserSet] },
            },
            _sum: { promptTokens: true, completionTokens: true },
            _count: { _all: true },
          })
        : Promise.resolve([]),

      realUserSet.size > 0
        ? telemetryPrisma.llm_execution_attempts.groupBy({
            by: ['resolvedModel'],
            where: {
              startedAt: { gte: today, lt: tomorrow },
              success: true,
              promptCacheHitTokens: { gt: 0 },
              userId: { in: [...realUserSet] },
            },
            _sum: { promptCacheHitTokens: true },
          })
        : Promise.resolve([]),

      /* 今日预估成本（全量副口径，含虚拟学习者与无归属调用） */
      telemetryPrisma.agent_call_logs.groupBy({
        by: ['model'],
        where: {
          executionLayer: 'api-gateway',
          tokensUsed: { gt: 0 },
          calledAt: { gte: today, lt: tomorrow },
        },
        _sum: { promptTokens: true, completionTokens: true },
        _count: { _all: true },
      }),

      telemetryPrisma.llm_execution_attempts.groupBy({
        by: ['resolvedModel'],
        where: {
          startedAt: { gte: today, lt: tomorrow },
          success: true,
          promptCacheHitTokens: { gt: 0 },
        },
        _sum: { promptCacheHitTokens: true },
      }),

      /* G2/G3 用户增长（2026-12-05 从 getSevenDayScans 移出）：业务量口径，
         与 excludeTest 开关同步；不再吃 10 分钟缓存，随总览缓存一并刷新。 */
      prisma.users.findMany({
        where: { ...statBizUserWhere, createdAt: { gte: sevenDaysAgo } },
        select: { id: true, createdAt: true },
      }),
      prisma.teaching_sessions.findMany({
        where: { users: statBizUserWhere, startTime: { gte: sevenDaysAgo } },
        select: { startTime: true, userId: true },
      }),
      /* 课后评估样本（50 条，业务量口径）：见 getSevenDayScans 里的搬移说明。 */
      prisma.teaching_sessions.findMany({
        where: { users: statBizUserWhere, wrapup: { not: null } },
        orderBy: { updatedAt: 'desc' },
        take: 50,
        select: { wrapup: true }
      })
    ]);

    const { agentScan7d, llmScan7d, logFailed7d } = sevenDayScans;
    /* 口径防御（2026-12-02）：getSevenDayScans 有 10 分钟缓存，账号 flag 变更后缓存可能短暂
       仍含已转虚拟的账号，导致「7 天活跃」大于「总用户数」。这里再按当前 bizUserSet 过滤一次，
       保证 7 天活跃 ⊆ 总用户，两处 KPI 不再一个像含测试、一个像只算真实。 */
    const activeUsers7dRows = rawActiveUsers7dRows.filter((s) => bizUserSet.has(s.userId));
    const newUsers7dRowsScoped = newUsers7dRows.filter((u) => bizUserSet.has(u.id));

    const wrapupSourceStats = {
      sampleSize: 0,
      summaryModel: 0,
      summaryFallback: 0,
      evaluationModel: 0,
      evaluationAiFallback: 0,
      evaluationFailed: 0,
    };

    for (const row of wrapupRows) {
      const source = classifyPersistedWrapupSource(row.wrapup);
      if (!source) continue;
      wrapupSourceStats.sampleSize += 1;
      if (source.summaryModel) wrapupSourceStats.summaryModel += 1;
      else wrapupSourceStats.summaryFallback += 1;
      // ai-fallback 已退役（8fe993d），保留字段只为历史样本
      if (source.evaluationAiFallback) wrapupSourceStats.evaluationAiFallback += 1;
      if (source.evaluationModel) wrapupSourceStats.evaluationModel += 1;
      else wrapupSourceStats.evaluationFailed += 1;
    }

    // 计算活跃用户数
    const activeUsersCount = activeUsersToday.length;

    /* ===== 单扫端内聚合（性能批 2026-10-01）=====
     * 扫描行含虚拟/测试/孤儿（userId NULL）行，逐行 Set 判定归属后分桶，
     * 三口径语义与合并前的 SQL where 逐一对应：
     * - All 口径 = 扫描全集（execFilter + 7d 窗口）
     * - 真实口径 = userId ∈ realUserSet（原 realUserScope）
     * - 虚拟口径 = userId ∈ virtualUserSet 且非空（原 in virtualUserIds，空集时空转）
     */
    const agentRows: AgentScanRow[] = agentScan7d;
    const todayStartTs = today.getTime();
    const tomorrowTs = tomorrow.getTime();
    const rolling24hTs = rolling24hStart.getTime();

    // 今日超时判定：合并前是 SQL LIKE 计数（errorCode 含 TIMEOUT / error 含 5 类超时文本，
    // SQLite LIKE 对 ASCII 大小写不敏感 → 端内 toLowerCase 比对同语义）。
    // 注意它与 24h 趋势覆盖层的 isTimeoutLog（errorCategory/errorCode 维度）是并存的两套口径，
    // 合并前后各自用途不变，互不替代。
    const isTodayTimeoutText = (row: { errorCode: string | null; error: string | null }) => {
      if (String(row.errorCode || '').toLowerCase().includes('timeout')) return true;
      const text = String(row.error || '').toLowerCase();
      return ['timeout', 'timed out', 'etimedout', 'deadline exceeded', 'request timeout'].some((s) =>
        text.includes(s)
      );
    };

    // Pass 1（全集）：All/虚拟口径计数 + 真实行收集
    const realRows: AgentScanRow[] = [];
    let agent7dAllTotal = 0;
    let todayCallsAll = 0;
    let todayCallsVirtual = 0;
    for (const row of agentRows) {
      agent7dAllTotal += 1;
      const ts = new Date(row.calledAt).getTime();
      if (ts >= todayStartTs && ts < tomorrowTs) {
        todayCallsAll += 1;
        if (row.userId != null && virtualUserSet.has(row.userId)) todayCallsVirtual += 1;
      }
      if (row.userId != null && realUserSet.has(row.userId)) realRows.push(row);
    }

    /* R18 跨页口径：Skill 目录（getUnifiedSkillStats）只统计注册表内的 Skill。
       总览 Top5 也按同一份名单，只收 Skill 调用方；path-agent 等编排器不是 Skill，
       不再进 Top5（它们仍计入业务层全量/今日调用，口径不变）。 */
    let catalogSkillNames: Set<string> | null = null;
    /* R21：总览写 35、Skill 目录只有 32 —— 差额是外挂能力 Skill（web-search / web-fetch /
       path-material-collect，目录页按 capabilityCatalog 归外部能力页，不列主目录）。
       目录内名单单独收一份，Skill 目录全量计数/scope 只算主目录 32；Top5 仍可用完整注册名册。 */
    const DIRECTORY_HIDDEN_SKILLS = new Set(['web-search', 'web-fetch', 'path-material-collect']);
    let directorySkillNames: Set<string> | null = null;
    try {
      const { getGateway } = await import('../../gateway');
      const registered = getGateway().matchSkills({});
      catalogSkillNames = new Set(registered.map((s) => s.definition.name));
      directorySkillNames = new Set([...catalogSkillNames].filter((name) => !DIRECTORY_HIDDEN_SKILLS.has(name)));
    } catch {
      // Gateway 未初始化（单测 / CLI）：退回「所有 skill:* 行都算目录内」，不因取不到名册丢行
      catalogSkillNames = null;
      directorySkillNames = null;
    }

    /* ===== G1/G4 前置：趋势桶 + TopSkill 表（真实口径 pass 2 一并产出） ===== */
    const dayKey = (d: Date | string) => dayKeyOf(new Date(d));
    /* 失败口径与 Skill 目录/详情（getUnifiedSkillStats）同源：
       caller_abort（调用方主动取消）与上游/基础设施失败（rate_limit/provider_http/network/provider_timeout）
       不代表 Skill/业务逻辑失败，不计入失败与成功率；但它们仍计入原始调用。
       原始调用 = 有效调用 + 调用方中止 + 上游失败；失败率 = 有效失败 / 有效调用。 */
    const trendMap = new Map<string, { calls: number; failed: number; aborted: number; upstreamFailed: number }>();
    const todayKey = dayKeyOf(new Date());
    for (let i = 6; i >= 0; i--) {
      trendMap.set(addDaysToDayKey(todayKey, -i), { calls: 0, failed: 0, aborted: 0, upstreamFailed: 0 });
    }
    const skillMap = new Map<string, { rawCalls: number; rawFailed: number; failed: number; aborted: number; upstreamFailed: number }>();
    /* R18：Skill 目录全量对账桶（仅目录内 Skill、非虚拟账号、本地 7 日桶、同一 classifyFailureKind）。
       与 /api/admin/skills?range=7d 的逐 Skill 累加严格相等（同一范围 + 同一分类器）。 */
    const skillScope = { rawCalls: 0, success: 0, failed: 0, aborted: 0, upstreamFailed: 0 };
    const activeAgentIds = new Set<string>();
    const realFailureRows: AgentScanRow[] = [];
    let agent7dTotal = 0;
    let todayCalls = 0;
    let todaySuccess = 0;
    let todayTimeouts = 0;
    let effectiveCalls7d = 0;
    let effectiveFailed7d = 0;
    let aborted7d = 0;
    let upstreamFailed7d = 0;
    let todayEffectiveCalls = 0;
    let todayFailed = 0;
    let todayAborted = 0;
    let todayUpstreamFailed = 0;
    // KPI 趋势基线：昨日同时刻窗口 = [昨日 00:00, 昨日 00:00 + 今日已流逝时长)，
    // 与「今日自然日（进行中）」等长对照——不与昨日全日直接比（部分窗口 vs 全日必然失真）
    let todayCallsBaseline = 0;
    const baselineStartTs = todayStartTs - 86400000;
    const baselineEndTs = baselineStartTs + Math.max(0, nowTs - todayStartTs);
    for (const row of realRows) {
      agent7dTotal += 1;
      const ts = new Date(row.calledAt).getTime();
      const kind = classifyFailureKind(row);
      const excluded = kind === 'caller_abort' || kind === 'upstream';
      if (kind === 'caller_abort') aborted7d += 1;
      else if (kind === 'upstream') upstreamFailed7d += 1;
      else if (kind === 'failure') effectiveFailed7d += 1;
      if (!excluded) effectiveCalls7d += 1;
      if (ts >= todayStartTs && ts < tomorrowTs) {
        todayCalls += 1;
        if (row.success) todaySuccess += 1;
        else if (isTodayTimeoutText(row)) todayTimeouts += 1;
        if (kind === 'caller_abort') todayAborted += 1;
        else if (kind === 'upstream') todayUpstreamFailed += 1;
        else if (kind === 'failure') todayFailed += 1;
        if (!excluded) todayEffectiveCalls += 1;
      }
      if (ts >= baselineStartTs && ts < baselineEndTs) todayCallsBaseline += 1;
      if (ts >= rolling24hTs) activeAgentIds.add(String(row.agentId ?? ''));
      const bucket = trendMap.get(dayKey(row.calledAt));
      if (bucket) {
        bucket.calls += 1;
        if (kind === 'caller_abort') bucket.aborted += 1;
        else if (kind === 'upstream') bucket.upstreamFailed += 1;
        else if (kind === 'failure') bucket.failed += 1;
      }
      const skillKey = String(row.agentId ?? '');
      const isSkillPrefix = skillKey.startsWith('skill:');
      const isDirectorySkill = isSkillPrefix
        && (directorySkillNames === null || directorySkillNames.has(skillKey.slice('skill:'.length)));
      /* Top5 只收 Skill：带 skill: 前缀且登记在目录；裸 id 也必须登记为 Skill（如 teaching-turn）。
         path-agent 等编排器无 Skill 详情，不能混进「Skill 调用量 Top 5」。 */
      const isSkillCaller = isSkillPrefix
        ? (catalogSkillNames === null || catalogSkillNames.has(skillKey.slice('skill:'.length)))
        : (catalogSkillNames !== null && catalogSkillNames.has(skillKey));
      if (isSkillCaller) {
        const skill = skillMap.get(skillKey) || { rawCalls: 0, rawFailed: 0, failed: 0, aborted: 0, upstreamFailed: 0 };
        skill.rawCalls += 1;
        if (!row.success) skill.rawFailed += 1;
        if (kind === 'caller_abort') skill.aborted += 1;
        else if (kind === 'upstream') skill.upstreamFailed += 1;
        else if (kind === 'failure') skill.failed += 1;
        skillMap.set(skillKey, skill);
      }
      if (isDirectorySkill) {
        skillScope.rawCalls += 1;
        if (row.success) skillScope.success += 1;
        if (kind === 'caller_abort') skillScope.aborted += 1;
        else if (kind === 'upstream') skillScope.upstreamFailed += 1;
        else if (kind === 'failure') skillScope.failed += 1;
      }
      if (!row.success) realFailureRows.push(row);
    }
    const trend7d = [...trendMap.entries()].map(([date, v]) => ({
      date,
      calls: v.calls,
      failed: v.failed,
      aborted: v.aborted,
      upstreamFailed: v.upstreamFailed,
      rawFailed: v.failed + v.aborted + v.upstreamFailed,
    }));
    const topSkills = [...skillMap.entries()]
      .map(([agentId, v]) => {
        /* calls/failed 与 Skill 目录/详情同口径（有效调用 / 有效失败）；
           rawCalls = calls + aborted + upstreamFailed 供页面直接对账。 */
        const calls = Math.max(0, v.rawCalls - v.aborted - v.upstreamFailed);
        const effectiveSuccess = Math.max(0, calls - v.failed);
        return {
          agentId,
          calls,
          failed: v.failed,
          aborted: v.aborted,
          upstreamFailed: v.upstreamFailed,
          rawCalls: v.rawCalls,
          rawFailed: v.rawFailed,
          successRate: calls > 0 ? Number(((effectiveSuccess / calls) * 100).toFixed(1)) : null,
        };
      })
      .sort((a, b) => b.calls - a.calls || b.rawCalls - a.rawCalls || a.agentId.localeCompare(b.agentId))
      .slice(0, 5);

    const newUsersMap = new Map<string, number>();
    for (const u of newUsers7dRowsScoped) {
      const k = dayKey(u.createdAt);
      newUsersMap.set(k, (newUsersMap.get(k) || 0) + 1);
    }
    const activeMap = new Map<string, Set<string>>();
    for (const s of activeUsers7dRows) {
      const k = dayKey(s.startTime);
      if (!activeMap.has(k)) activeMap.set(k, new Set());
      activeMap.get(k)!.add(s.userId);
    }
    const growth7d = [...trendMap.keys()].map((date) => ({
      date,
      newUsers: newUsersMap.get(date) || 0,
      activeUsers: activeMap.get(date)?.size || 0,
    }));
    // 7 日去重活跃（跨天同一 userId 只计一次）：总览图表上方的周活结论
    const activeUsers7d = new Set(activeUsers7dRows.map((s) => s.userId)).size;

    // KPI 趋势基线（昨日同时刻窗口）：新增注册 / 活跃用户（去重）
    let newTodayBaseline = 0;
    const activeBaselineSet = new Set<string>();
    for (const u of newUsers7dRowsScoped) {
      const ts = new Date(u.createdAt).getTime();
      if (ts >= baselineStartTs && ts < baselineEndTs) newTodayBaseline += 1;
    }
    for (const s of activeUsers7dRows) {
      const ts = new Date(s.startTime).getTime();
      if (ts >= baselineStartTs && ts < baselineEndTs) activeBaselineSet.add(s.userId);
    }
    const activeTodayBaseline = activeBaselineSet.size;
    
    // 计算活跃路径数
    const activePathsCount = activePaths.length;

    // 计算 Agent 成功率（全量累计口径来自 10 分钟长缓存子层）
    const agentStats = {
      total: allTimeStats.total,
      success: allTimeStats.success,
      error: allTimeStats.total - allTimeStats.success,
    };
    // 全量口径（含虚拟/测试账号）：仅作副指标，前端标注「含虚拟/测试」
    const agentStatsAll = {
      total: allTimeStats.totalAll,
    };
    
    const agentSuccessRate = agentStats.total > 0 
      ? agentStats.success / agentStats.total 
      : 1.0;

    /* 今日成功率与 Top5 同口径：分母/分子都剔除 caller_abort 与上游失败；
       今日调用（todayCalls）仍保留原始调用数，另下发有效调用/中止/上游供对账。 */
    const agentTodaySuccessRate = todayEffectiveCalls > 0
      ? ((todaySuccess / todayEffectiveCalls) * 100).toFixed(1)
      : null;

    // 全量聚合：每行必落 24 桶之一，总数=各小时和；高峰小时在聚合内直接给出（不再前端从抽样推断）。
    // total/success 用真实口径 7d 行（realRows，原 agentLogs7dRows）；
    // 超时分类从真实口径失败行（realFailureRows，带 error 字段）过滤出 24h 窗口覆盖——
    // 24h 失败行 ⊆ 7d 失败行（同口径），不为 24h 脉搏单独拉行。
    const timeoutByHour = new Map<string, number>();
    for (const row of realFailureRows) {
      const ts = new Date(row.calledAt).getTime();
      if (ts < trendWindowStart.getTime() || ts > nowTs) continue;
      if (!isTimeoutLog(row)) continue;
      const key = hourKeyOf(new Date(row.calledAt));
      timeoutByHour.set(key, (timeoutByHour.get(key) || 0) + 1);
    }
    const hourlyTrend = buildHourlyTrend(realRows, trendWindowStart);
    // 桶序与 buildHourlyTrend 同源：hourlyTrend[i] = hourKeyOf(当前整点 - (23-i)h)
    const trendBucketStart = startOfHour(new Date());
    for (let i = 0; i < hourlyTrend.length; i += 1) {
      const timeouts = timeoutByHour.get(hourKeyOf(new Date(trendBucketStart.getTime() - (23 - i) * 3600000))) || 0;
      if (!timeouts) continue;
      // buildHourlyTrend 把窗口内失败行全部计入 error（7d 行无 error 字段）；超时部分从 error 转入 timeout
      const bucket = hourlyTrend[i];
      bucket.timeout = timeouts;
      bucket.error = Math.max(0, bucket.error - timeouts);
    }
    const last24hTotal = hourlyTrend.reduce((sum, b) => sum + b.total, 0);
    const peakBucket = hourlyTrend.reduce(
      (best, b) => (b.total > (best?.total || 0) ? b : best),
      undefined as HourlyTrendBucket | undefined
    );
    const last24hPeak = last24hTotal > 0 && peakBucket ? peakBucket.label : '—';

    /* 近 7 天 LLM 用量与失败归因（单扫 2 端内聚合） */
    let usageTokens7d = 0;
    let usageTokens7dAll = 0;
    let usageCalls7d = 0;
    let usageCalls7dAll = 0;
    const modelMap = new Map<string, { calls: number; tokens: number }>();
    for (const row of llmScan7d) {
      const calls = Number(row._count?._all || 0);
      const tokens = Number(row._sum?.totalTokens || 0);
      usageCalls7dAll += calls;
      usageTokens7dAll += tokens;
      // 真实口径分桶（原 aggregate/groupBy 的 realUserScope）；孤儿行（userId NULL）只入全量口径
      if (row.userId == null || !realUserSet.has(row.userId)) continue;
      usageCalls7d += calls;
      usageTokens7d += tokens;
      // 模型分布只收真实口径（原 models7d groupBy 口径），空名/'null' 剔除
      const model = String(row.resolvedModel || '');
      if (!model || model === 'null') continue;
      const m = modelMap.get(model) || { calls: 0, tokens: 0 };
      m.calls += calls;
      m.tokens += tokens;
      modelMap.set(model, m);
    }
    const models7d = [...modelMap.entries()]
      .map(([model, v]) => ({ model, calls: v.calls, tokens: v.tokens }))
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 5);
    // 失败归因（调用级：与「失败 N」同源行，分类见 classifyFailureCategory；
    // 全量分组中有效失败类别之和等于 failed7d，caller_abort / 上游失败之和等于 aborted7d + upstreamFailed7d，
    // 与 rawFailed7d 相等；但下面返回的 failures7d / excludedFailures7d 是 Top5 截断列表，不保证求和仍等于全量。）
    const failureCategoryCounts = new Map<string, number>();
    const excludedFailureCategoryCounts = new Map<string, number>();
    for (const row of realFailureRows) {
      const cat = classifyFailureCategory(row);
      if (cat === 'caller_abort' || isUpstreamFailureCategory(cat)) {
        excludedFailureCategoryCounts.set(cat, (excludedFailureCategoryCounts.get(cat) || 0) + 1);
      } else {
        failureCategoryCounts.set(cat, (failureCategoryCounts.get(cat) || 0) + 1);
      }
    }
    const failures7d = [...failureCategoryCounts.entries()]
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
    const excludedFailures7d = [...excludedFailureCategoryCounts.entries()]
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
    /* 今日预估成本：主口径只计真实用户（与今日调用/成功率同源），副口径 todayCostUsdAll 保留全量（含虚拟/测试）。 */
    const accumulateTodayCostBucket = (
      costGroups: typeof todayCostGroupsReal,
      cachedGroups: typeof todayCachedGroupsReal,
    ) => {
      const bucket = createCostBucket();
      const cachedByModel = new Map<string, number>();
      for (const g of cachedGroups) {
        cachedByModel.set(String(g.resolvedModel ?? ''), Number(g._sum?.promptCacheHitTokens ?? 0));
      }
      for (const g of costGroups) {
        accumulateCost(
          bucket,
          {
            model: g.model ?? '',
            promptTokens: Number(g._sum?.promptTokens ?? 0),
            completionTokens: Number(g._sum?.completionTokens ?? 0),
            cachedTokens: cachedByModel.get(String(g.model ?? '')) ?? 0,
          },
          undefined,
          Number(g._count?._all ?? 1),
        );
      }
      return bucket;
    };
    const todayCostBucket = accumulateTodayCostBucket(todayCostGroupsReal, todayCachedGroupsReal);
    const todayCostBucketAll = accumulateTodayCostBucket(todayCostGroupsAll, todayCachedGroupsAll);
    const usage = {
      calls7d: agent7dTotal,
      /* 有效口径（与 Skill 目录/详情同源）：calls7d 仍是原始调用，effectiveCalls7d = 原始 − 中止 − 上游；
         failed7d 只计有效失败；rawFailed7d = failed7d + aborted7d + upstreamFailed7d。 */
      effectiveCalls7d,
      failed7d: effectiveFailed7d,
      rawFailed7d: realFailureRows.length,
      aborted7d,
      upstreamFailed7d,
      /* R18：Skill 目录全量（非虚拟 × 本地 7 日桶 × 目录内 Skill），与 /admin/skills?range=7d
         的原始/有效/中止/上游累加、逐 Skill 数值严格同源；path-agent 等编排器调用方不计入
         这一组（仍计入上面的 calls7d/failed7d 业务层全量）。 */
      skillCalls7d: skillScope.rawCalls,
      skillEffectiveCalls7d: skillScope.rawCalls - skillScope.aborted - skillScope.upstreamFailed,
      skillFailed7d: skillScope.failed,
      skillAborted7d: skillScope.aborted,
      skillUpstreamFailed7d: skillScope.upstreamFailed,
      skillCount7d: directorySkillNames ? directorySkillNames.size : new Set(
        [...skillMap.keys()].filter((k) => k.startsWith('skill:')),
      ).size,
      /* 执行日志同窗失败行数（全账号、含网关层）：与 failed7d（非虚拟 + 不含网关）是两个
         范围，前端把它写在失败待办的悬停说明里，让「8 次」与侧栏「93」对得上，不必读者换算。 */
      logFailed7d,
      totalTokens7d: usageTokens7d,
      models7d,
      failures7d,
      excludedFailures7d,
      // 全量副口径（含虚拟/测试账号）：totalTokens7dAll / calls7dAll / todayCostUsdAll 供前端标注「含虚拟/测试」
      totalTokens7dAll: usageTokens7dAll,
      calls7dAll: agent7dAllTotal,
      /** 今日预估成本（USD，真实用户）：无 token 行为 0；全部未定价为 null */
      todayCostUsd: todayCostBucket.calls === 0 ? 0 : todayCostBucket.usd,
      todayCostPricingKnown: todayCostBucket.pricingKnown,
      todayCostCalls: todayCostBucket.calls,
      todayCostMissingCalls: todayCostBucket.callsMissingPricing,
      /** 今日预估成本（USD，全量含虚拟/测试）：无 token 行为 0；全部未定价为 null */
      todayCostUsdAll: todayCostBucketAll.calls === 0 ? 0 : todayCostBucketAll.usd,
    };

    /* 时间口径随数据一起下发：管理端「数据截至 / 今日」必须用应用时区的这一刻，
       不能拿浏览器 new Date() 与后端按应用时区生成的日键/小时桶并排比较。 */
    const generatedAt = new Date();
    return {
        generatedAt: generatedAt.toISOString(),
        todayKey: dayKeyOf(generatedAt),
        timeZone: getAppTimeZone(),
        users: {
          total: totalUsers,
          newToday: newUsersToday,
          activeToday: activeUsersCount,
          activeRate: totalUsers > 0 ? (activeUsersCount / totalUsers * 100).toFixed(1) : '0.0',
          // KPI 趋势基线（昨日同时刻窗口）：新增注册 / 活跃用户
          newTodayBaseline,
          activeTodayBaseline,
          // G2/G3：近 7 天每日新增注册 / 活跃用户（总览「用户增长」卡）
          growth7d,
          /** 7 日去重活跃人数（跨天同一学习者只计一次） */
          activeUsers7d,
        },
        learning: {
          totalPaths,
          failedPaths,
          activePaths: activePathsCount,
          totalTasks,
          completedTasks,
          completionRate: totalTasks > 0 ? (completedTasks / totalTasks * 100).toFixed(1) : '0.0',
        },
        conversations: {
          total: totalConversations,
          completed: completedConversations,
          active: activeConversations,
        },
        agents: {
          totalCalls: agentStats.total,
          successRate: (agentSuccessRate * 100).toFixed(1),
          failedCalls: agentStats.error,
          activeAgents24h: activeAgentIds.size,
          todayCalls: todayCalls,
          todaySuccessRate: agentTodaySuccessRate,
          todayTimeouts: todayTimeouts,
          /* 今日有效口径（与 Top5/Skill 详情同源）：todayCalls 仍是原始调用；
             todaySuccessRate = 成功 / todayEffectiveCalls；todayFailed 只计有效失败。 */
          todayEffectiveCalls,
          todayFailed,
          todayAborted,
          todayUpstreamFailed,
          todayRawFailed: todayFailed + todayAborted + todayUpstreamFailed,
          // KPI 趋势基线（昨日同时刻窗口）：今日调用对照
          todayCallsBaseline,
          last24h: hourlyTrend,
          last24hTotal,
          last24hPeak,
          wrapup: wrapupSourceStats,
          // 全量副口径（含虚拟/测试账号）：前端标注「含虚拟/测试」
          totalCallsAll: agentStatsAll.total,
          todayCallsAll: todayCallsAll,
          // 虚拟/测试账号独立口径（前端「虚拟调用」卡，与真实调用并列区分）
          todayCallsVirtual: todayCallsVirtual,
          // G1/G4：近 7 天每日调用趋势 / Top Skill 活跃榜（总览新增卡）
          trend7d,
          topSkills,
        },
        usage,
    };
}

/* ===== 完课量按轨道/通道拆分（#105 读侧接入） =====
 * 数据源：learner_evidence 里已投影的收束事件（task:completed / path:completed，
 * 由 LearnerEvidenceProjector 从 domain_event_outbox 投影；事件统一由
 * learningService.completeTask 发出，payload 带 track / completionSource）。
 * 口径纪律（2026-11-04 口径对齐，闭合 #186「同屏口径自相矛盾」）：
 * - 「完课量」主值 total 只数 task:completed（一次完整课次结算 = 一条），口径为**真实账号**
 *   （findRealUserIds：排除虚拟学习者与测试/审计账号，与卡面「只统计当前真实账号」一致）；
 * - byTrack / bySource 与 total **同源同口径（真实账号）**：三项轨道相加恒等于 total，
 *   卡面「数值 vs 行内分解」自证、不再各算各的；虚拟/测试账号不混进这三项；
 * - 虚拟学习者的任务完成数单列 virtualCount（明确不计入 total/byTrack/bySource），
 *   供前端行内注「虚拟 Y 不计入」披露——既保住 VL 可见，又不让注与主值打架；
 * - path:completed 是路径里程碑、单位不同，单独给 pathCompletions 只作披露，不并入 total；
 *   同样只计真实账号（测试/虚拟路径完成不混入运营读数）；
 * - 2026-10-18 之前的记录没有 track，closure-observability 统一标 legacy——如实透传，
 *   不用 users.isVirtualLearner 回填、不猜测；
 * - 读数以「已投影」事件为准：outbox 消费滞后时本读数会暂时偏小，不冒充实时。 */
export interface ClosureCompletionSummary {
  /** 任务完成事件总数（完课量主值）——真实账号口径：排除虚拟学习者与测试/审计账号 */
  total: number;
  /** 与主值同口径的轨道分解（真实账号）：human + unknown + legacy 恒等于 total */
  byTrack: Record<ClosureTrack, number>;
  /** 与主值同口径的通道分解（真实账号） */
  bySource: Record<string, number>;
  /** 虚拟学习者任务完成数——单列披露，明确不计入 total/byTrack/bySource */
  virtualCount: number;
  /** 另有路径完成事件数（真实账号；单位不同，不计入 total，仅披露） */
  pathCompletions: number;
}

export async function computeClosureCompletionSummary(): Promise<ClosureCompletionSummary> {
  // 真实账号口径（排除虚拟学习者与测试/审计账号），同时保留非虚拟集合用于区分「虚拟」与「测试」。
  const realUserIds = new Set(await findRealUserIds());
  const nonVirtualUserIds = new Set(await findNonVirtualUserIds());
  const rows = await prisma.learner_evidence.findMany({
    where: { evidenceType: { in: ['task:completed', 'path:completed'] } },
    select: { evidenceType: true, payload: true, userId: true },
  });
  const nonVirtualTasks: ClosureObservation[] = [];
  let virtualCount = 0;
  let pathCompletions = 0;
  for (const row of rows) {
    const observed = parseClosureObservation(row.evidenceType, row.payload);
    if (!observed) continue;
    if (observed.eventType === 'task:completed') {
      if (realUserIds.has(row.userId)) nonVirtualTasks.push(observed);
      else if (!nonVirtualUserIds.has(row.userId)) virtualCount += 1;
      // 测试/审计账号（非虚拟但非真实）的任务完成不进入主值，也不冒充「虚拟」披露。
    } else if (realUserIds.has(row.userId)) {
      pathCompletions += 1;
    }
  }
  // total 与 byTrack/bySource 同源同口径（真实账号）：三项轨道相加恒等于 total，卡面自证；
  // 虚拟学习者单列 virtualCount，明确不入主值。
  const summary = summarizeClosureObservations(nonVirtualTasks);
  return {
    total: summary.total,
    byTrack: summary.byTrack,
    bySource: summary.bySource,
    virtualCount,
    pathCompletions,
  };
}
