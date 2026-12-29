/**
 * Admin · Token 成本统计（P1：LLM 用量与成本透视）
 * ============================================================
 * 数据源：agent_call_logs 单表，token 归因如下（2026-08 实测确认）：
 * - 带 token 的行全部由 api-gateway 层写入（executionLayer='api-gateway'），
 *   token 在 tokensUsed/promptTokens/completionTokens 列；
 *   skill 归因在 metadata.skillId（JSON），user 归因在 userId 列，model 归因在 model 列。
 * - skill 层行（agentId='skill:xxx'）不带 token（tokensUsed 恒空），仅贡献调用/失败计数。
 *
 * 因此口径：
 * - token 排行：取 executionLayer='api-gateway' 且 tokensUsed>0 的行，
 *   per-skill 用 metadata.skillId，per-user 用 userId，per-model 用 model；
 *   无 skillId 的（金丝雀探活等）归入「未归因」。
 * - 调用/失败计数：全量行（skill 层 + gateway 层），真实用户/全量双口径。
 *
 * 端点（口径 2026-12-02：scope=all|real|virtual）：
 *   GET /api/admin/token-cost/summary?days=7&scope=all
 *   GET /api/admin/token-cost/by-skill?days=7&scope=all
 *   GET /api/admin/token-cost/by-user?days=7&scope=all&limit=20&q=<关键词>
 *   GET /api/admin/token-cost/by-model?days=7&scope=all
 */

import express, { Request, Response } from 'express';
import { authMiddleware } from '../../middleware/auth.middleware';
import { listAgentManifest } from '../../services/agents/agent-manifest.service';
import {
  accumulateCost,
  createCostBucket,
  describePricingStatus,
  type CostBucket,
  type PricingStatus,
} from '../../services/cost/call-cost-aggregation';
/** 三段金额拆分与生效单价：页面「明算式」与行内单价 tooltip 要用同一套换算，不另写一份 */
import { computeCallCostUsd, resolveModelPricing, roundUsd } from '../../services/cost/model-cost';
import {
  aggregateWindow,
  aggregateTokenGroups,
  aggregateCachedTokensByUserModel,
  aggregateDailyTokenGroups,
  aggregateDailyCachedByModel,
  listUsersBasicInfo,
  listUserIdsByScope,
  type CostScope,
} from '../../services/cost/token-cost.service';
import { logger } from '../../utils/logger';
import { dayKeyOf, addDaysToDayKey, parseDayKeyStart, recentDaysStart, getAppTimeZone } from '../../services/time/day-boundary';
import { getLlmRegistryStatus, reloadLlmProvidersIfChanged } from '../../config/models.config';
import type { TokenCostScope } from '@wenflow/contracts';

const router = express.Router();
router.use(authMiddleware);

/** agentId / skillId → 可读名映射（manifest 单点；未收录原样展示） */
function buildAgentNameMap(): Record<string, string> {
  const map: Record<string, string> = {};
  for (const item of listAgentManifest()) {
    map[item.id] = item.name;
    for (const alias of item.aliases || []) {
      map[alias] = item.name;
    }
  }
  return map;
}

const agentNameMap = buildAgentNameMap();

export function agentDisplayName(agentId: string): string {
  /* 调用日志里的 skillId 前缀不统一（同库实测既有 `skill:teaching-turn` 也有裸
     `teaching-turn`），而 manifest 的键一律带 `skill:`。两种都试一次，否则成本页会对
     一半 Skill 印内部 id（2026-10-23 运营视角走查）。 */
  const bare = agentId.replace(/^skill:/, '');
  const known = agentNameMap[agentId] || agentNameMap[`skill:${bare}`];
  if (known) return known;
  return bare;
}

/** 解析天数参数：默认 7，限 1-90 */
function parseDays(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 7;
  return Math.min(Math.floor(n), 90);
}

/**
 * 解析账号口径（2026-12-02）：默认 all；非法值回落 all，不静默变成某个子集。
 * real = 非虚拟账号（含测试/审计，与总览「真实口径」一致），virtual = 虚拟学习者。
 */
function parseScope(raw: unknown): TokenCostScope {
  return raw === 'real' || raw === 'virtual' ? raw : 'all';
}

export function parseMetadataSkillId(metadata: string | null): string | null {
  if (!metadata) return null;
  try {
    const parsed = JSON.parse(metadata);
    const skillId = parsed?.skillId;
    return typeof skillId === 'string' && skillId ? skillId : null;
  } catch {
    return null;
  }
}

/** 排行条目：沿用既有 token 字段，附加成本字段（usd=null 表示单价未配置，不用 0 冒充） */
interface RankEntry extends CostBucket {
  key: string;
  display: string;
  tokens: number;
  failed: number;
  /** 命中缓存的输入 token（promptTokens 子集）：页面要展示「含缓存 X」，
      否则拿配置单价手算（输入全价）会对不上账（2026-12-05 走查）。 */
  cachedPromptTokens?: number;
  /** 命中缓存的输入部分折算金额（USD）；未定价模型为 null */
  cachedInputUsd?: number | null;
  /** 未命中缓存的输入部分金额（USD）；未定价模型为 null */
  uncachedInputUsd?: number | null;
  /** 输出部分金额（USD）；未定价模型为 null */
  outputUsd?: number | null;
  /** 当前生效单价（USD / 1M tokens），页面给 tooltip 与「配置单价 →」入口用 */
  pricing?: { inputPer1M?: number; cachedInputPer1M?: number; outputPer1M?: number } | null;
}

/* 计算结果缓存：4 个端点共用的 loadTokenData 是全量聚合（全表扫 agent_call_logs），
   页面并发请求 summary/by-skill/by-user/by-model 会把它重复执行 4 遍（实测 3.7 万行 ×4 ≈ 10s）。
   加 5min TTL 内存缓存（key = days + scope）：并发 4 请求只计算 1 次，其余秒回。
   数据的写入路径不在本路由（api-gateway 落库），TTL 内新调用延迟 5min 可见属可接受口径延迟（分析页非操作面）。 */
/* 2026-10-01 性能批次：TTL 30s→5min。全表聚合冷载实测 3.9s（4 万+ 行物化+解析），
   页面 4 端点并发共享本缓存；分析页非操作面，5min 口径延迟可接受（与 spans 300s 同先例），
   换取 5 分钟内重复进入秒回。 */
const TOKEN_CACHE_TTL_MS = 300_000;

interface TokenDataResult {
  /* cacheSavedUsd（2026-12-04）：KPI 卡副指标「缓存省 ≈ $x」要分子；
     没有它，页面只能给总额，读者分不清便宜来自缓存还是模型本身便宜。 */
  totals: CostBucket & {
    tokens: number; failed: number; cachedPromptTokens?: number; cacheSavedUsd?: number | null;
    /* 调用构成（2026-12-21 R12）：calls=全量行，pricedCalls/callsMissingPricing 只来自带 Token 的网关行；
       显式拆分出无 Token 行，避免「已定价 87 / 未定价 0 / 总调用 214」看起来对不上账。 */
    tokenCalls: number; nonTokenCalls: number; tokenFailed: number; nonTokenFailed: number;
  };
  trend: Array<{
    date: string;
    tokens: number;
    calls: number;
    failed: number;
    /** 当日已定价调用金额合计（USD）；无已定价调用为 null（不用 0 冒充） */
    usd: number | null;
    /** 当日是否所有产生 Token 的调用都有单价 */
    pricingKnown: boolean;
  }>;
  bySkill: RankEntry[];
  byUser: RankEntry[];
  byModel: RankEntry[];
  /** 已出现模型的单价配置状态（运维补价清单） */
  pricingStatus: PricingStatus;
}

const tokenCache = new Map<string, { expires: number; data: TokenDataResult }>();
/** in-flight 去重：并发 4 请求首载时共享同一个计算 Promise,只跑一次全表聚合 */
const tokenInflight = new Map<string, Promise<TokenDataResult>>();

/**
 * 缓存键带上注册表版本（mtime）：单价在「模型与接入」里改，改完系统承诺即时生效；
 * 而这里的金额依赖注册表 pricing。只按 days+scope 做键会让配价后最多 5 分钟
 * 仍显示「金额未知」，把刚做完的动作读成没生效。
 */
function cacheKey(days: number, scope: CostScope): string {
  reloadLlmProvidersIfChanged();
  const version = getLlmRegistryStatus().mtimeMs ?? 0;
  return `${days}:${scope}:${version}`;
}

async function loadTokenDataCached(days: number, scope: CostScope): Promise<TokenDataResult> {
  const key = cacheKey(days, scope);
  const hit = tokenCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.data;

  // 已有同 key 计算在途 → 复用（首载 4 并发只触发一次全表聚合）
  const inflight = tokenInflight.get(key);
  if (inflight) return inflight;

  const promise = loadTokenData(days, scope).then((data) => {
    tokenCache.set(key, { expires: Date.now() + TOKEN_CACHE_TTL_MS, data });
    // 防堆积：仅清理过期项（数量级极小，无需定时器）
    for (const [k, v] of tokenCache) {
      if (v.expires <= Date.now()) tokenCache.delete(k);
    }
    return data;
  });
  tokenInflight.set(key, promise);
  try {
    return await promise;
  } finally {
    tokenInflight.delete(key);
  }
}

/** 测试钩子：清空缓存（jest beforeEach 使用，避免用例间缓存污染） */
export function __clearTokenCacheForTests(): void {
  tokenCache.clear();
  tokenInflight.clear();
}

/**
 * 启动预热（2026-10-04 页面加载性能批）：SQL 聚合改造后冷载仍需读 ~100MB
 * metadata（7 天窗 8.4 万 token 行，json_extract 在 C 层取值）——在启动后台
 * 空转时先算一次默认口径（7d/仅真实），首访成本分析页直接命中 TTL 缓存。
 * 失败静默：用户访问时自然重算（口径/新鲜度约束不变）。
 */
export function warmTokenCostCache(): Promise<TokenDataResult> {
  return loadTokenDataCached(7, 'all');
}

/**
 * 统一数据加载（2026-10-04 SQL 聚合改造）：
 * 原实现外拉 17.5 万全量行 + 8.4 万 token 行（metadata ~100MB 逐行 JSON.parse）到 JS 聚合，
 * 冷载实测 28.5s。现改由 SQL 端聚合：
 * - aggregateTokenGroups：skillId × userId × model 分组（组基数 ~4k），json_extract 在 C 层取值；
 * - aggregateWindow：总量一次 + 每个本地日一个小窗（calledAt 索引），一次扫出 调用/失败/token；
 * JS 侧只做装配（组级合计经 accumulateCost(rowCount) 累加，语义与逐行一致，见该函数注释）。
 */
async function loadTokenData(days: number, scope: CostScope) {
  /* 2026-12-02：窗口改为**恰好 days 个本地日**（含今天），修复「近 7 天」画 8 个刻度
     （原 = 今日 00:00 − days×24h，起点那天整日也进窗口，故 days+1 个标签）。
     起点统一走 day-boundary.recentDaysStart（DST/时区一处收口），不再本地手算毫秒。 */
  const sinceMs = recentDaysStart(days).getTime();
  // 主库解析口径 → 遥测查询只按 userId 过滤（兼容遥测分库，不做跨库 users 子查询）
  const scopedUserIds = await listUserIdsByScope(scope);

  // 日标签按**应用时区本地日**（day-boundary），与学习侧日界/前端 localDateKey 同口径。
  const todayKey = dayKeyOf(new Date());
  const dayLabels: string[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    dayLabels.push(addDaysToDayKey(todayKey, -i));
  }

  const [
    windowTotals,
    tokenGroups,
    cachedGroups,
    dailyGroups,
    dailyCachedGroups,
    ...dayAggregates
  ] = await Promise.all([
    aggregateWindow(sinceMs, null, scopedUserIds),
    aggregateTokenGroups(sinceMs, scopedUserIds),
    typeof aggregateCachedTokensByUserModel === 'function'
      ? aggregateCachedTokensByUserModel(sinceMs, scopedUserIds).catch(() => [])
      : Promise.resolve([]),
    /* 逐日金额（2026-12-02 趋势「按成本」）：同一批 token 行按「本地日 × model」再聚合一次，
       单条 SQL 扫窗口；逐日缓存命中另查 attempts（同一窗口，索引走 startedAt）。 */
    typeof aggregateDailyTokenGroups === 'function'
      ? aggregateDailyTokenGroups(sinceMs, scopedUserIds).catch(() => [])
      : Promise.resolve([]),
    typeof aggregateDailyCachedByModel === 'function'
      ? aggregateDailyCachedByModel(sinceMs, scopedUserIds).catch(() => [])
      : Promise.resolve([]),
    ...dayLabels.map((label) => {
      const fromMs = parseDayKeyStart(label).getTime();
      const toMs = parseDayKeyStart(addDaysToDayKey(label, 1)).getTime();
      return aggregateWindow(fromMs, toMs, scopedUserIds);
    }),
  ]);

  const userModelCached = new Map<string, number>();
  for (const c of cachedGroups) {
    const k = `${c.userId ?? ''}\0${c.model ?? ''}`;
    userModelCached.set(k, (userModelCached.get(k) ?? 0) + c.cachedTokens);
  }
  const userModelPromptTotals = new Map<string, number>();
  for (const g of tokenGroups) {
    const k = `${g.userId ?? ''}\0${g.model ?? ''}`;
    userModelPromptTotals.set(k, (userModelPromptTotals.get(k) ?? 0) + g.promptTokens);
  }

  // —— token 维度排行（组级装配：每组合计视作一行、行数 = calls）——
  const skillMap = new Map<string, RankEntry>();
  const userMap = new Map<string, RankEntry>();
  const modelMap = new Map<string, RankEntry>();
  let totalTokens = 0;
  let totalPrompt = 0;
  let totalCompletion = 0;
  let totalCachedPromptTokens = 0;
  /* 缓存省下的金额（2026-12-04）：KPI 副指标。null = 没有可计价的缓存命中（不写 0 冒充）。 */
  let cacheSavedUsdTotal: number | null = null;
  const costTotals = createCostBucket();
  /* 带 Token 的网关行（tokenGroups 的口径）累计调用/失败，用于把 totals 拆成
     「有 Token（已定价 + 未定价）」与「无 Token」；calls/failed 仍是窗口全量行。 */
  let tokenCallsTotal = 0;
  let tokenFailedTotal = 0;

  for (const g of tokenGroups) {
    totalTokens += g.tokens;
    totalPrompt += g.promptTokens;
    totalCompletion += g.completionTokens;
    tokenCallsTotal += g.calls;
    tokenFailedTotal += g.failed;

    const umKey = `${g.userId ?? ''}\0${g.model ?? ''}`;
    const bucketCached = userModelCached.get(umKey) ?? 0;
    const bucketPromptTotal = userModelPromptTotals.get(umKey) ?? 0;
    const groupCached = bucketCached > 0 && bucketPromptTotal > 0 && g.promptTokens > 0
      ? Math.min(g.promptTokens, Math.round((bucketCached * g.promptTokens) / bucketPromptTotal))
      : 0;
    totalCachedPromptTokens += groupCached;

    const costRow = {
      model: g.model ?? '',
      promptTokens: g.promptTokens,
      completionTokens: g.completionTokens,
      cachedTokens: groupCached,
    };
    const triples: Array<[Map<string, RankEntry>, string, string]> = [
      [skillMap, g.skillId || '未归因', agentDisplayName(g.skillId || '未归因')],
      [userMap, g.userId || '未归因', g.userId || '未归因'],
      [modelMap, g.model || '未归因', g.model || '未归因'],
    ];
    /* 缓存命中与三段金额（2026-12-05 走查）：只捏总额时，任何人拿配置单价
       （输入 0.3 / 缓存 0.006 / 输出 1.2）手算都对不上账——差额正是缓存命中按折扣价折掉的那部分。
       这里把「命中多少 token」与三段金额原样带出，页面才能给出明算式。
       三条目共用本次换算，放在循环外只算一次。 */
    const breakdown = computeCallCostUsd(costRow);
    if (breakdown.cacheSavedUsd != null) {
      cacheSavedUsdTotal = roundUsd((cacheSavedUsdTotal ?? 0) + breakdown.cacheSavedUsd);
    }
    for (const [map, key, display] of triples) {
      const e = map.get(key) || { key, display, tokens: 0, failed: 0, ...createCostBucket() };
      e.tokens += g.tokens;
      e.failed += g.failed;
      accumulateCost(e, costRow, undefined, g.calls);
      e.cachedPromptTokens = (e.cachedPromptTokens ?? 0) + groupCached;
      if (breakdown.usd !== null) {
        e.uncachedInputUsd = roundUsd((e.uncachedInputUsd ?? 0) + (breakdown.breakdown.input ?? 0));
        e.cachedInputUsd = roundUsd((e.cachedInputUsd ?? 0) + (breakdown.breakdown.cachedInput ?? 0));
        e.outputUsd = roundUsd((e.outputUsd ?? 0) + (breakdown.breakdown.output ?? 0));
      }
      map.set(key, e);
    }
    accumulateCost(costTotals, costRow, undefined, g.calls);
  }

  /* —— 逐日金额装配：日 × model 的 prompt/completion 用同一套 accumulateCost，
     缓存命中按当天同模型占比分摊（与窗口总额同一算法，避免趋势与 KPI 两套口径）。 —— */
  const dailyCached = new Map<string, number>();
  for (const c of dailyCachedGroups) {
    dailyCached.set(`${c.day}\0${c.model ?? ''}`, c.cachedTokens);
  }
  const dailyCost = new Map<string, CostBucket>();
  for (const g of dailyGroups) {
    const key = g.day;
    const bucket = dailyCost.get(key) || createCostBucket();
    const cached = dailyCached.get(`${g.day}\0${g.model ?? ''}`) ?? 0;
    accumulateCost(
      bucket,
      {
        model: g.model ?? '',
        promptTokens: g.promptTokens,
        completionTokens: g.completionTokens,
        cachedTokens: cached,
      },
      undefined,
      g.calls,
    );
    dailyCost.set(key, bucket);
  }

  // 单价配置状态：已出现模型（组级去重同口径）
  const pricingStatus = describePricingStatus(tokenGroups.map((g) => g.model));

  const sortByTokens = (map: Map<string, RankEntry>) => [...map.values()].sort((a, b) => b.tokens - a.tokens);

  return {
    totals: {
      tokens: totalTokens,
      promptTokens: totalPrompt,
      completionTokens: totalCompletion,
      cachedPromptTokens: totalCachedPromptTokens,
      // 调用/失败：窗口全量行口径（含 skill 层），与改造前 callRows.length 一致
      calls: windowTotals.calls,
      failed: windowTotals.failed,
      // 成本字段（语义不变）：usd=null 表示无已定价调用；pricingKnown 为 false 时金额不完整
      usd: costTotals.usd,
      pricingKnown: costTotals.pricingKnown,
      callsMissingPricing: costTotals.callsMissingPricing,
      pricedCalls: costTotals.pricedCalls,
      // 调用构成：tokenCalls = pricedCalls + callsMissingPricing（同一批 tokenGroups）
      tokenCalls: tokenCallsTotal,
      nonTokenCalls: Math.max(0, windowTotals.calls - tokenCallsTotal),
      tokenFailed: tokenFailedTotal,
      nonTokenFailed: Math.max(0, windowTotals.failed - tokenFailedTotal),
      /* 缓存省额（2026-12-04）：命中部分「按输入全价应付 − 按缓存价实付」的差额合计。
         null = 窗口内没有可计价的缓存命中（前端据此不渲染副指标，而不是显示 ≈ $0）。 */
      cacheSavedUsd: cacheSavedUsdTotal,
    },
    trend: dayLabels.map((label, i) => {
      const cost = dailyCost.get(label);
      return {
        date: label,
        tokens: dayAggregates[i]?.tokens ?? 0,
        calls: dayAggregates[i]?.calls ?? 0,
        failed: dayAggregates[i]?.failed ?? 0,
        // 无 Token 行的一天是真实 0 金额；有行但全未定价则 null（不拿 0 冒充）
        usd: cost ? cost.usd : 0,
        pricingKnown: cost ? cost.pricingKnown : true,
      };
    }),
    bySkill: sortByTokens(skillMap),
    byUser: sortByTokens(userMap),
    byModel: withPricing(sortByTokens(modelMap)),
    pricingStatus,
  };
}

/** 模型行附上当前生效单价（成本页行内 tooltip + 「配置单价 →」入口用）：
    不附的话，页面上看不到「按哪个价算的」，排障得来回切页（2026-12-05 走查）。 */
function withPricing(rows: RankEntry[]): RankEntry[] {
  return rows.map((r) => {
    const p = resolveModelPricing(r.key);
    return {
      ...r,
      pricing: p
        ? {
            inputPer1M: p.inputPer1M,
            cachedInputPer1M: p.cachedInputPer1M,
            outputPer1M: p.outputPer1M,
          }
        : null,
    };
  });
}

/**
 * GET /api/admin/token-cost/summary?days=7&scope=all|real|virtual
 */
router.get('/summary', async (req: Request, res: Response, next) => {
  try {
    const days = parseDays(req.query.days);
    const scope = parseScope(req.query.scope);
    const data = await loadTokenDataCached(days, scope);
    // 统计时刻与应用时区随摘要下发：前端不能再用浏览器日期标「今日」/「统计截至」。
    const generatedAt = new Date();
    res.json({
      success: true,
      // 响应顶层：运维据此定位待补单价的模型（configuredModels / missingPricingModels）
      pricingStatus: data.pricingStatus,
      data: {
        days,
        scope,
        generatedAt: generatedAt.toISOString(),
        todayKey: dayKeyOf(generatedAt),
        timeZone: getAppTimeZone(),
        totals: data.totals,
        trend: data.trend,
      },
    });
  } catch (error) {
    logger.error('token-cost summary 失败:', error);
    next(error);
  }
});

/**
 * GET /api/admin/token-cost/by-skill?days=7&scope=all|real|virtual
 */
router.get('/by-skill', async (req: Request, res: Response, next) => {
  try {
    const days = parseDays(req.query.days);
    const scope = parseScope(req.query.scope);
    const data = await loadTokenDataCached(days, scope);
    res.json({ success: true, pricingStatus: data.pricingStatus, data: { days, scope, items: data.bySkill } });
  } catch (error) {
    logger.error('token-cost by-skill 失败:', error);
    next(error);
  }
});

/**
 * GET /api/admin/token-cost/by-user?days=7&scope=all|real|virtual&limit=20&q=<关键词>
 * q（D13，2026-10-05）：按 用户ID / 昵称 / 邮箱 过滤（大小写不敏感），先在全量 byUser 上过滤再取 limit；
 * 无 q 时保持原行为（只 enrich Top-limit，避免无谓的全量用户信息查询）。
 */
router.get('/by-user', async (req: Request, res: Response, next) => {
  try {
    const days = parseDays(req.query.days);
    const scope = parseScope(req.query.scope);
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const data = await loadTokenDataCached(days, scope);

    // D13：搜索需覆盖全量用户（只 enrich Top-N 会让中小用户按昵称/邮箱搜不到）
    const pool = q ? data.byUser : data.byUser.slice(0, limit);
    const ids = pool.map((r) => r.key).filter((k) => k !== '未归因');
    const users = ids.length
      ? await listUsersBasicInfo(ids)
      : [];
    const userMap = new Map(users.map((u) => [u.id, u]));
    const enriched = pool.map((r) => {
      const u = userMap.get(r.key);
      return {
        ...r,
        name: u?.name || null,
        email: u?.email || null,
        // 2026-11-11：本页不按账号类型过滤，行内需标出虚拟学习者（紫色头像 + 副行文字）
        isVirtualLearner: !!u?.isVirtualLearner,
      };
    });
    const matched = q
      ? enriched.filter((r) =>
          r.key.toLowerCase().includes(q)
          || (r.name ? r.name.toLowerCase().includes(q) : false)
          || (r.email ? r.email.toLowerCase().includes(q) : false),
        )
      : enriched;
    const items = matched.slice(0, limit);

    res.json({ success: true, pricingStatus: data.pricingStatus, data: { days, scope, items } });
  } catch (error) {
    logger.error('token-cost by-user 失败:', error);
    next(error);
  }
});

/**
 * GET /api/admin/token-cost/by-model?days=7&scope=all|real|virtual
 */
router.get('/by-model', async (req: Request, res: Response, next) => {
  try {
    const days = parseDays(req.query.days);
    const scope = parseScope(req.query.scope);
    const data = await loadTokenDataCached(days, scope);
    res.json({ success: true, pricingStatus: data.pricingStatus, data: { days, scope, items: data.byModel } });
  } catch (error) {
    logger.error('token-cost by-model 失败:', error);
    next(error);
  }
});

export default router;
