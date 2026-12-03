import prisma from '../../config/database';
import telemetryPrisma from '../../config/telemetry-database';
import { Prisma } from '@prisma/client';
import { appTimeZoneOffsetMs } from '../time/day-boundary';

/**
 * Admin · Token 成本统计 DB 查询单点。
 *
 * 供 `routes/admin/token-cost.ts` 消费：口径过滤、窗口聚合与 token 归因分组聚合、
 * 逐日聚合、by-user 用户名邮箱补全。聚合/缓存/口径逻辑保留在路由（纯计算，不触库）。
 *
 * 2026-10-04 性能改造：原实现在 7 天窗外拉 17.5 万行全量行 + 8.4 万 token 行
 * （metadata 合计 ~100MB，逐行 JSON.parse 取 skillId）到 JS 聚合，实测 28.5s。
 * 改为 SQL 端聚合（json_extract 在 C 层取 skillId，分组基数 ~4k；逐日小窗走
 * calledAt 索引）——纯 IO 查询返回聚合结果，JS 只做装配。
 */

/**
 * 成本页账号口径（2026-12-02）：
 * - all：全部账号（虚拟学习者 + 真实账号）
 * - real：仅真实账号（`isVirtualLearner = 0`，含测试/审计账号——与总览「非虚拟」同口径）
 * - virtual：仅仿真（虚拟学习者账号）
 */
export type CostScope = 'all' | 'real' | 'virtual';

/** 时间窗聚合结果（一次扫描）：calls/failed = 全量行口径；tokens = gateway+tokensUsed>0 口径 */
export interface WindowAggregate {
  calls: number;
  failed: number;
  tokens: number;
}

/**
 * 账号口径 → 用户 id 清单（从**主库** users 读，不把 users 子查询带进遥测库）：
 * 遥测分库后 agent_call_logs / llm_execution_attempts 在独立库，跨库子查询不可用；
 * 先在主库解析口径，再把 id 清单传进遥测查询。all 返回 null（不过滤）。
 */
export async function listUserIdsByScope(scope: CostScope): Promise<string[] | null> {
  if (scope === 'all') return null;
  const rows = await prisma.users.findMany({
    where: { isVirtualLearner: scope === 'virtual' },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/**
 * 用户范围 SQL 片段：`null` = 不过滤；空数组 = 明确无匹配（AND 1=0），
 * 不能退化成「不加条件」——那会把全部账号放回来。
 */
function userScopeSql(userIds: string[] | null): Prisma.Sql {
  if (userIds === null) return Prisma.empty;
  if (!userIds.length) return Prisma.sql`AND 1 = 0`;
  return Prisma.sql`AND userId IN (${Prisma.join(userIds)})`;
}

/* 2026-11-11 口径对齐（管理台困惑测试 #97）：平台「失败」已统一为「没成功，含超时」
   （执行日志 status=err → success:false；2026-11-08 拍板）。成本页此前仍按
   success=0 且非超时统计，同窗口两页出现 105 vs 119（差 14 条超时行）。
   现改为 success=0，两页同判据。 */

const toNum = (v: number | bigint | null | undefined): number => Number(v ?? 0);

/**
 * 时间窗聚合：[fromMs, toMs) 一次扫出 调用数 / 失败数 / token 数。
 * toMs=null 表示至当前。calledAt 是 epoch 毫秒整数列。
 * 失败口径：success=0（与 /admin/execution-logs status=err 同判据，含超时；
 * success 为 NULL 的行不计失败，与原 JS `=== false` 口径一致）。
 * 行集口径（2026-12-03 用户对账 233 vs 243）：排除 path-agent 的 stage 事件，
 * 与执行日志 / 侧栏「近 7 天」同一批行。stage 事件不是一次模型/工具调用，
 * 执行日志默认不列；成本页若计入，同名失败数会多出 10 次。
 */
export async function aggregateWindow(
  fromMs: number,
  toMs: number | null,
  userIds: string[] | null,
): Promise<WindowAggregate> {
  const upper = toMs == null ? Prisma.empty : Prisma.sql`AND calledAt < ${toMs}`;
  const rows = await telemetryPrisma.$queryRaw<Array<{ calls: number | bigint; failed: number | bigint | null; tokens: number | bigint | null }>>(Prisma.sql`
    SELECT COUNT(*) AS calls,
           SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failed,
           SUM(CASE WHEN executionLayer = 'api-gateway' AND tokensUsed > 0 THEN tokensUsed ELSE 0 END) AS tokens
    FROM agent_call_logs
    WHERE calledAt >= ${fromMs} ${upper} ${userScopeSql(userIds)}
      AND agentId <> 'path-agent'
  `);
  const r = rows[0];
  return { calls: toNum(r?.calls), failed: toNum(r?.failed), tokens: toNum(r?.tokens) };
}

/** token 归因分组（skillId × userId × model 组内合计；组基数 ~4k vs 原 8.4 万行外拉） */
export interface TokenGroupAggregate {
  skillId: string | null;
  userId: string | null;
  model: string | null;
  calls: number;
  failed: number;
  tokens: number;
  promptTokens: number;
  completionTokens: number;
}

/**
 * token 行按 (metadata.skillId, userId, model) 分组聚合（json_extract 在 SQLite 端取值，
 * metadata 不再跨进程传输/解析）。条件与旧 findTokenCostRows 第一项一致：
 * executionLayer='api-gateway' AND tokensUsed>0 AND calledAt>=since。
 */
export async function aggregateTokenGroups(
  sinceMs: number,
  userIds: string[] | null,
): Promise<TokenGroupAggregate[]> {
  const rows = await telemetryPrisma.$queryRaw<Array<{
    skillId: string | null;
    userId: string | null;
    model: string | null;
    calls: number | bigint;
    failed: number | bigint | null;
    tokens: number | bigint | null;
    promptTokens: number | bigint | null;
    completionTokens: number | bigint | null;
  }>>(Prisma.sql`
    SELECT json_extract(metadata, '$.skillId') AS skillId,
           userId, model,
           COUNT(*) AS calls,
           SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failed,
           SUM(tokensUsed) AS tokens,
           SUM(promptTokens) AS promptTokens,
           SUM(completionTokens) AS completionTokens
    FROM agent_call_logs
    WHERE executionLayer = 'api-gateway' AND tokensUsed > 0 AND calledAt >= ${sinceMs} ${userScopeSql(userIds)}
    GROUP BY skillId, userId, model
  `);
  return rows.map((r) => ({
    skillId: r.skillId ?? null,
    userId: r.userId ?? null,
    model: r.model ?? null,
    calls: toNum(r.calls),
    failed: toNum(r.failed),
    tokens: toNum(r.tokens),
    promptTokens: toNum(r.promptTokens),
    completionTokens: toNum(r.completionTokens),
  }));
}

/**
 * 逐日 token 归因聚合（2026-12-02 趋势「按成本」）：
 * 按本地日 × model 汇总 prompt/completion，供路由用同一套单价算逐日金额。
 * calledAt 是 epoch 毫秒整数，`/1000 + unixepoch + localtime` 与 day-boundary 的本地日同口径。
 */
export interface DailyTokenGroupAggregate {
  day: string;
  model: string | null;
  calls: number;
  promptTokens: number;
  completionTokens: number;
}

export async function aggregateDailyTokenGroups(
  sinceMs: number,
  userIds: string[] | null,
): Promise<DailyTokenGroupAggregate[]> {
  // 应用时区偏移（不用 SQLite localtime：那取服务器机器时区，与应用日界不是同一真理源）
  const offsetMs = appTimeZoneOffsetMs(new Date(sinceMs));
  const rows = await telemetryPrisma.$queryRaw<Array<{
    day: string;
    model: string | null;
    calls: number | bigint;
    promptTokens: number | bigint | null;
    completionTokens: number | bigint | null;
  }>>(Prisma.sql`
    SELECT strftime('%Y-%m-%d', (calledAt + ${offsetMs}) / 1000, 'unixepoch') AS day,
           model,
           COUNT(*) AS calls,
           SUM(promptTokens) AS promptTokens,
           SUM(completionTokens) AS completionTokens
    FROM agent_call_logs
    WHERE executionLayer = 'api-gateway' AND tokensUsed > 0 AND calledAt >= ${sinceMs} ${userScopeSql(userIds)}
    GROUP BY day, model
  `);
  return rows.map((r) => ({
    day: r.day,
    model: r.model ?? null,
    calls: toNum(r.calls),
    promptTokens: toNum(r.promptTokens),
    completionTokens: toNum(r.completionTokens),
  }));
}

export interface DailyCachedAggregate {
  day: string;
  model: string | null;
  cachedTokens: number;
}

/**
 * 逐日 KV 前缀缓存命中 token（llm_execution_attempts.promptCacheHitTokens）。
 * 与 `aggregateCachedTokensByUserModel` 同一口径，只是分组键从 (userId, model) 换成 (day, model)：
 * 逐日金额按「当天命中占比」分摊缓存折扣，避免逐日成本之和系统性高于窗口总额。
 */
export async function aggregateDailyCachedByModel(
  sinceMs: number,
  userIds: string[] | null,
): Promise<DailyCachedAggregate[]> {
  const sinceDate = new Date(sinceMs);
  const offsetMs = appTimeZoneOffsetMs(sinceDate);
  const rows = await telemetryPrisma.$queryRaw<Array<{
    day: string;
    model: string | null;
    cachedTokens: number | bigint | null;
  }>>(Prisma.sql`
    SELECT strftime('%Y-%m-%d', (startedAt + ${offsetMs}) / 1000, 'unixepoch') AS day,
           resolvedModel AS model,
           SUM(promptCacheHitTokens) AS cachedTokens
    FROM llm_execution_attempts
    WHERE startedAt >= ${sinceDate} AND success = 1 AND promptCacheHitTokens > 0 ${userScopeSql(userIds)}
    GROUP BY day, resolvedModel
  `);
  return rows.map((r) => ({
    day: r.day,
    model: r.model ?? null,
    cachedTokens: toNum(r.cachedTokens),
  }));
}

/** by-user 排行前 N 的用户名邮箱补全（2026-11-11：补 isVirtualLearner，成本页行内标虚拟账号） */
export function listUsersBasicInfo(ids: string[]) {
  return prisma.users.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, email: true, isVirtualLearner: true },
  });
}

export interface CachedTokenUserModelAggregate {
  userId: string | null;
  model: string | null;
  cachedTokens: number;
}

/**
 * 窗口内按 (userId, resolvedModel) 聚合 KV 前缀缓存命中 token（llm_execution_attempts.promptCacheHitTokens）。
 * 走 startedAt 索引，避免全表扫。
 */
export async function aggregateCachedTokensByUserModel(
  sinceMs: number,
  userIds: string[] | null,
): Promise<CachedTokenUserModelAggregate[]> {
  const sinceDate = new Date(sinceMs);
  const rows = await telemetryPrisma.$queryRaw<Array<{
    userId: string | null;
    model: string | null;
    cachedTokens: number | bigint | null;
  }>>(Prisma.sql`
    SELECT userId,
           resolvedModel AS model,
           SUM(promptCacheHitTokens) AS cachedTokens
    FROM llm_execution_attempts
    WHERE startedAt >= ${sinceDate} AND success = 1 AND promptCacheHitTokens > 0 ${userScopeSql(userIds)}
    GROUP BY userId, resolvedModel
  `);
  return rows.map((r) => ({
    userId: r.userId ?? null,
    model: r.model ?? null,
    cachedTokens: toNum(r.cachedTokens),
  }));
}
