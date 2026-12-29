import telemetryPrisma from '../../config/telemetry-database';
import systemPrisma from '../../config/system-database';
import prisma from '../../config/database';
import { Prisma } from '@prisma/client';
import { getAPIGateway } from '../../gateway/api-gateway';
import {
  getAgentManifest,
  getAgentOfSkill,
  getCanonicalAgentId,
} from '../agents/agent-manifest.service';
import {
  getPlatformReliabilitySettings,
  type PlatformReliabilitySettings,
} from '../agents/reliability-settings.service';
import { UPSTREAM_FAILURE_CATEGORIES } from '../../gateway/api-gateway/upstream-failure';
import {
  CALLER_ABORT_CODE_FRAGMENT,
  UPSTREAM_FAILURE_CODES,
  classifyFailureKind,
} from '../../core/failure-classification';
import { findNonVirtualUserIds } from '../../utils/test-account';
import { recentDaysStart } from '../../utils/app-time-boundary';
import skillModelConfigService from './skill-model-config.service';
import { loadCoreFile } from '../prompt-lab/core-file-loader';

export type SkillStatsRange = '24h' | '7d' | '30d' | 'all';

/* ===== #177：skill 成功率口径剔除上游/基础设施类失败 =====
 * 上游/基础设施类失败（限流、上游 HTTP、网络、上游超时）与调用方取消不代表 skill 逻辑失败，
 * 与 skills/executor.ts 的 isUpstreamFailure / isCallerAbort 同一口径——类别集合**直接引用**
 * gateway/api-gateway/upstream-failure.UPSTREAM_FAILURE_CATEGORIES（单一真源，网关加类别此处自动跟随）。
 * 不计入 skill 成功率，否则一次上游故障（含「目录外模型无可用渠道」）会把整列 skill 打成 0 失败，
 * 污染健康度面板。行仍照记，只是不参与成功率分子/分母。
 *
 * 判据分表不同：
 * - agent_call_logs 有 errorCategory 列 → **按 category 判**（与 executor 同源）。skill 层行由
 *   executor.recordSkillSpan 写入，errorCategory 一律为 NULL、只留 errorCode；这部分才回落到
 *   errorCode 判（RETRY_BUDGET_EXHAUSTED / CALLER_ABORTED）。**仅当 category 为空时**才看 code，
 *   避免把 category='protocol' 但耗尽预算（TRUNCATED_EMPTY_OUTPUT 反复重试）的真实失败静默化。
 * - prompt_call_logs 无 errorCategory 列 → 只能按 errorCode 判（transport 阶段 catch 里写的是网关
 *   终止码，无法再区分底层 category；该类行本身就是 transport 失败）。 */
/** 兼容重导出：错误码清单真源已下沉至 `core/failure-classification.ts`，保留旧导出名供既有消费方使用。 */
export { UPSTREAM_FAILURE_CODES, CALLER_ABORT_CODE_FRAGMENT };

/** prompt_call_logs 的「计入成功率」条件（Prisma where，镜像 agent_call_logs 的 SQL 口径）。
 *  写成「保留」而非「NOT(排除)」：errorCode 为空的失败无法判定类别，必须保留（SQL 三值逻辑下
 *  NOT(… AND code IN …) 会把 NULL 行一起踢掉，等于静默少算失败）。 */
const PROMPT_UPSTREAM_EXCLUSION = {
  OR: [
    { success: true },
    { errorCode: null },
    {
      AND: [
        { success: false },
        { errorCode: { notIn: [...UPSTREAM_FAILURE_CODES] } },
        { NOT: { errorCode: { contains: CALLER_ABORT_CODE_FRAGMENT } } },
      ],
    },
  ],
};

/* agent_call_logs 的剔除条件（SQL 骨架）：失败 且（按 category 命中上游类别/调用方取消
   ——与 executor 同源；或 category 为空时按 code 回退，仅供 skill 层无 category 的旧行）。
   类别来源 UPSTREAM_FAILURE_CATEGORIES 单点引用，不抄第二份清单。 */
/* 注意：errorCategory 为 NULL 时不能写 "errorCategory" = 'caller_abort'（三值逻辑 → NULL），
   必须 COALESCE 成 ''，否则会连同 SKILL_TIMEOUT 这类真实失败一起被 NOT(NULL) 静默剔除。 */
const AGENT_CALLER_ABORT_PREDICATE = Prisma.sql`(COALESCE("errorCategory", '') = 'caller_abort' OR ("errorCategory" IS NULL AND COALESCE("errorCode", '') LIKE ${'%' + CALLER_ABORT_CODE_FRAGMENT + '%'}))`;
const AGENT_UPSTREAM_FAILURE_PREDICATE = Prisma.sql`(COALESCE("errorCategory", '') IN (${Prisma.join([...UPSTREAM_FAILURE_CATEGORIES])}) OR ("errorCategory" IS NULL AND COALESCE("errorCode", '') IN (${Prisma.join([...UPSTREAM_FAILURE_CODES])})))`;
/* 被成功率剔除的完整条件（取反 = 计入成功率的条件）。拆成两个子谓词，
   方便同一窗口下分别数出「调用方中止」「上游/基础设施失败」各多少条用于对账。 */
const AGENT_EXCLUDED_PREDICATE = Prisma.sql`("success" = 0 AND (${AGENT_CALLER_ABORT_PREDICATE} OR ${AGENT_UPSTREAM_FAILURE_PREDICATE}))`;
const AGENT_UPSTREAM_EXCLUSION_SQL = Prisma.sql`NOT ${AGENT_EXCLUDED_PREDICATE}`;


export interface UnifiedSkillStats {
  skillId: string;
  canonicalId: string;
  callCount: number;
  successCount: number;
  failureCount: number;
  /** 被成功率口径剔除的调用数（窗口内）：调用方中止（caller_abort）。
      用于同页对账：原始调用数 = callCount + excludedCallerAbort + excludedUpstream。 */
  excludedCallerAbort: number;
  /** 被成功率口径剔除的调用数（窗口内）：上游/基础设施失败 */
  excludedUpstream: number;
  /** **百分数**（75.6 = 75.6%），空窗 null——与 `toLegacySkillRuntimeStats` 的比值口径（0..1，空窗 1）
     不是同一个东西（2026-11-08 审计）。两者同名过一次，消费方按比值反推失败数会算出负数
      （calls=9、rate=55.6 → errors=-491），所以这里把单位写进类型注释，对外另有 `successRatePct`。 */
  successRate: number | null;
  avgDurationMs: number;
  lastCalledAt: Date | null;
  source: 'prompt_call_logs' | 'agent_call_logs' | 'none';
  range: SkillStatsRange;
}

export interface EffectiveSkillRuntimeConfig {
  skillId: string;
  canonicalId: string;
  route: {
    model: string | null;
    temperature: number | null;
    maxTokens: number | null;
    timeoutMs: number | null;
    thinkingMode: string | null;
    reasoningEffort: string | null;
    source: 'skill-override' | 'agent-or-platform' | 'platform-default' | 'unresolved';
    hasSkillOverride: boolean;
  };
  /** 实际 LLM 请求参数（callPrompt 路径）：模型绑定来自 route；prompt 只贡献 temperature/maxTokens 意图 */
  llmRequest: {
    model: string | null;
    temperature: number | null;
    topP: number | null;
    maxTokens: number | null;
    responseFormat: 'none' | 'json_object';
    source: 'active-prompt' | 'route' | 'none';
    /** 逐字段来源（与运行时 resolveLlmGenerationParams 同源，供管理端徽标展示） */
    sources: {
      model: string;
      temperature: string;
      topP: string;
      maxTokens: string;
      responseFormat: string;
    };
    /** 历史遗留：ACTIVE prompt 上的 model 副本已废弃（运行时仅作最后兜底）。非 null = 建议清理 */
    deprecatedPromptModel?: string | null;
    activePrompt: {
      id: string;
      version: number;
      model: string | null;
      temperature: number | null;
      maxTokens: number | null;
    } | null;
  };
  override: {
    enabled: boolean;
    model: string | null;
    /** 2026-12-08 起不再投影 temperature/maxTokens：skill_model_configs 两列已删，
     *  生成参数权威源是 active-prompt + paramOverrides（见下方 llmRequest 段）。 */
    maxLogicalRetries: number | null;
    requestTimeoutMs: number | null;
  } | null;
  reliability: {
    maxUpstreamAttempts: number;
    maxTransportRetries: number;
    maxLogicalRetries: number;
    logicalRetrySource: 'platform-default' | 'skill-override';
    platformMaxLogicalRetries: number;
  };
}

function toShortSkillId(skillId: string): string {
  return String(skillId || '').replace(/^skill:/, '').trim();
}

function toCanonicalSkillId(skillId: string): string {
  const raw = String(skillId || '').trim();
  if (!raw) return raw;
  // 避免 bare "goal-conversation" 被别名解析成 goal-agent
  const preferred = raw.startsWith('skill:') ? raw : `skill:${raw}`;
  const canonical = getCanonicalAgentId(preferred);
  if (canonical.startsWith('skill:')) return canonical;
  const short = toShortSkillId(raw);
  return short ? `skill:${short}` : raw;
}

export function rangeToSince(range: SkillStatsRange): Date | null {
  if (range === 'all') return null;
  /* R18 口径统一：『近 7 天 / 近 30 天』与总览、执行日志、成本分析同为本地自然日桶
     （today 00:00 起往前 6 / 29 天，recentDaysStart 单点）；24h 仍是滚动 24 小时。 */
  if (range === '24h') return new Date(Date.now() - 24 * 3600_000);
  return recentDaysStart(range === '30d' ? 30 : 7);
}

/* ===== metadata 兜底嗅探门（性能批 2026-10-04） =====
 * 非前缀行按 metadata.skillId 归属是既定契约，但读取 metadata 大列很贵（本库非前缀行
 * ~5k 条 / 142MB）。先做一次窗口无关的存在性嗅探（instr 快检，含嵌套误报宁可多跑），
 * 结果按 10 分钟 TTL 缓存：无此形态数据 → 常态零成本；有 → 照旧执行原兜底扫描。 */
const METADATA_SKILL_ID_SNIFF_TTL_MS = 10 * 60 * 1000;
let metadataSkillIdSniff: { present: boolean; checkedAt: number } | null = null;

async function hasNonPrefixedMetadataSkillId(): Promise<boolean> {
  if (metadataSkillIdSniff && Date.now() - metadataSkillIdSniff.checkedAt < METADATA_SKILL_ID_SNIFF_TTL_MS) {
    return metadataSkillIdSniff.present;
  }
  const rows = await telemetryPrisma.$queryRaw<Array<{ one: number }>>`
    SELECT 1 AS "one"
    FROM "agent_call_logs"
    WHERE ("executionLayer" IS NULL OR "executionLayer" != 'api-gateway')
      AND "agentId" NOT LIKE 'skill:%'
      AND "metadata" IS NOT NULL
      AND instr("metadata", '"skillId"') > 0
    LIMIT 1`;
  const present = rows.length > 0;
  metadataSkillIdSniff = { present, checkedAt: Date.now() };
  return present;
}

/** 测试辅助：清掉嗅探缓存 */
export function __clearMetadataSkillIdSniffForTests(): void {
  metadataSkillIdSniff = null;
}

/**
 * 原生聚合列归一：agent_call_logs.calledAt 在 SQLite 里是 INTEGER（epoch 毫秒），
 * $queryRaw 会把它读成 BigInt，而 `new Date(bigint)` 直接抛 TypeError
 * （读路径表现为 `/api/admin/skills` 500「Cannot convert a BigInt value to a number」）。
 */
function coerceCalledAt(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'bigint') return new Date(Number(value));
  if (typeof value === 'number') return new Date(value);
  if (typeof value === 'string') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

async function resolveMetadataFallbackRows(
  since: Date | null,
  nonVirtualUserIds: string[]
): Promise<Array<{ agentId: string; skillId: string | null; success: boolean | number; durationMs: number | null; calledAt: Date | string | number | bigint | null }>> {
  if (!(await hasNonPrefixedMetadataSkillId())) return [];
  return telemetryPrisma.$queryRaw<Array<{ agentId: string; skillId: string | null; success: boolean | number; durationMs: number | null; calledAt: Date | string | number | bigint | null }>>`
    SELECT "agentId",
           CASE WHEN "metadata" IS NOT NULL AND json_valid("metadata")
                THEN json_extract("metadata", '$.skillId') END AS "skillId",
           "success", "durationMs", "calledAt"
    FROM "agent_call_logs"
    WHERE ("executionLayer" IS NULL OR "executionLayer" != 'api-gateway')
      AND "agentId" NOT LIKE 'skill:%'
      AND "userId" IN (${Prisma.join(nonVirtualUserIds)})
      ${since ? Prisma.sql`AND "calledAt" >= ${since}` : Prisma.empty}
      AND ${AGENT_UPSTREAM_EXCLUSION_SQL}`;
}

function emptyStats(skillId: string, range: SkillStatsRange): UnifiedSkillStats {
  const short = toShortSkillId(skillId);
  return {
    skillId: short,
    canonicalId: toCanonicalSkillId(skillId),
    callCount: 0,
    successCount: 0,
    failureCount: 0,
    excludedCallerAbort: 0,
    excludedUpstream: 0,
    successRate: null,
    avgDurationMs: 0,
    lastCalledAt: null,
    source: 'none',
    range,
  };
}

function finalizeStats(
  skillId: string,
  range: SkillStatsRange,
  total: number,
  success: number,
  avgDurationMs: number,
  lastCalledAt: Date | null,
  source: UnifiedSkillStats['source'],
  excluded: { callerAbort: number; upstream: number } = { callerAbort: 0, upstream: 0 }
): UnifiedSkillStats {
  const short = toShortSkillId(skillId);
  return {
    skillId: short,
    canonicalId: toCanonicalSkillId(skillId),
    callCount: total,
    successCount: success,
    failureCount: Math.max(0, total - success),
    excludedCallerAbort: excluded.callerAbort,
    excludedUpstream: excluded.upstream,
    successRate: total > 0 ? Number(((success / total) * 100).toFixed(1)) : null,
    avgDurationMs: Math.round(avgDurationMs || 0),
    lastCalledAt,
    source,
    range,
  };
}

/**
 * 统一 Skill 运行统计：
 * 1) 有 prompt_call_logs → 以 prompt 调用为准（LLM skill）
 * 2) 否则 skill 层 agent_call_logs（排除 api-gateway）
 * 3) 同一 range 口径
 *
 * 性能批 2026-10-04：原实现一次全表原生扫描（业务行）逐行 json_extract(metadata) 端内归属——
 * range='all' 实测 68.7s（124k 业务行 × metadata 大列 183MB 全读）；7d 窗口同样付 metadata 列读。
 * 实测业务行 96%（119k/124k）以 `skill:` 前缀 agentId 归属，非前缀行仅 path-agent（~5k）且
 * 顶层 metadata.skillId 命中 0。改写为：
 *   ① 前缀行按 agentId 精确 IN → SQL 侧 GROUP BY 聚合（索引驱动，完全不读 metadata 列）；
 *   ② metadata 兜底分支保留（既定契约），由「嗅探门」门控：先按 10 分钟 TTL 检查非前缀行是否
 *      存在顶层 skillId，有才跑原兜底扫描（付费仅当该形态数据真实存在）。
 * 端内归属语义与改造前逐行等价（前缀优先、短 id 精确匹配、prompt 命中者跳过）。
 */
export async function getUnifiedSkillStats(
  skillIds: string[],
  range: SkillStatsRange = 'all'
): Promise<Map<string, UnifiedSkillStats>> {
  const result = new Map<string, UnifiedSkillStats>();
  const shortIds = Array.from(
    new Set(skillIds.map(toShortSkillId).filter(Boolean))
  );
  if (!shortIds.length) return result;

  for (const id of shortIds) {
    result.set(id, emptyStats(id, range));
  }

  const since = rangeToSince(range);
  const promptAgentIds = shortIds.map((id) => `skill:${id}`);
  /* R18 账号口径统一：与总览 / Top5 同一范围 = 非虚拟账号（含测试/审计，不含虚拟学习者；
     无归属/已删账号行不在 findNonVirtualUserIds 内）。虚拟学习者归自己的域。 */
  const nonVirtualUserIds = await findNonVirtualUserIds();
  if (!nonVirtualUserIds.length) return result;
  const userInSql = Prisma.sql`AND "userId" IN (${Prisma.join(nonVirtualUserIds)})`;
  const promptWhere: Prisma.prompt_call_logsWhereInput = {
    agentId: { in: promptAgentIds },
    userId: { in: nonVirtualUserIds },
    ...PROMPT_UPSTREAM_EXCLUSION,
  };
  if (since) promptWhere.createdAt = { gte: since };

  const [promptGroups, promptSuccessGroups, prefixedGroups, metadataFallbackRows, agentFailedRows, promptExcludedRows] = await Promise.all([
    telemetryPrisma.prompt_call_logs.groupBy({
      by: ['agentId'],
      where: promptWhere,
      _count: { _all: true },
      _avg: { durationMs: true },
      _max: { createdAt: true },
    }),
    telemetryPrisma.prompt_call_logs.groupBy({
      by: ['agentId', 'success'],
      where: promptWhere,
      _count: { _all: true },
    }),
    /* ① 前缀行聚合：agentId IN（skill:xxx…）精确命中，走 agentId 索引，不读 metadata 大列。
       R18：这里先取「原始」总数（含中止/上游），剔除由下方 agentFailedRows 的同一分类器
       classifyFailureKind 在端内判定——与总览 Top5/usage 逐行同源，不再用不完整的 SQL 谓词
       （只看 errorCategory→errorCode，漏掉 error 文本 'API request canceled' 与 SKILL_TIMEOUT 的
       error 文本/triage 兜底）。 */
    telemetryPrisma.$queryRaw<Array<{ agentId: string; success: number | boolean; n: number | bigint; durSum: number | bigint | null; lastAt: Date | string | number | bigint | null }>>`
      SELECT "agentId",
             "success",
             COUNT(*) AS "n",
             SUM(COALESCE("durationMs", 0)) AS "durSum",
             MAX("calledAt") AS "lastAt"
      FROM "agent_call_logs"
      WHERE ("executionLayer" IS NULL OR "executionLayer" != 'api-gateway')
        ${since ? Prisma.sql`AND "calledAt" >= ${since}` : Prisma.empty}
        AND "agentId" IN (${Prisma.join(promptAgentIds)})
        ${userInSql}
      GROUP BY "agentId", "success"`,
    /* ② metadata 兜底（非前缀行按 metadata.skillId 归属）：先过嗅探门，未命中形态零成本 */
    resolveMetadataFallbackRows(since, nonVirtualUserIds),
    /* ③ R18：失败明细行（同窗/同账号/同 skill 集）→ 端内 classifyFailureKind 三分类，
          拆出调用方中止 / 上游失败 / 有效失败，让 原始 = 有效 + 中止 + 上游 可与总览逐行对账。 */
    telemetryPrisma.$queryRaw<Array<{ agentId: string; errorCategory: string | null; errorCode: string | null; error: string | null; triageCategory: string | null; durationMs: number | bigint | null }>>`
      SELECT "agentId", "errorCategory", "errorCode", "error", "triageCategory", "durationMs"
      FROM "agent_call_logs"
      WHERE ("executionLayer" IS NULL OR "executionLayer" != 'api-gateway')
        ${since ? Prisma.sql`AND "calledAt" >= ${since}` : Prisma.empty}
        AND "agentId" IN (${Prisma.join(promptAgentIds)})
        ${userInSql}
        AND "success" = 0`,
    telemetryPrisma.$queryRaw<Array<{ agentId: string; callerAbortN: number | bigint | null; upstreamN: number | bigint | null }>>`
      SELECT "agentId",
             SUM(CASE WHEN COALESCE("errorCode", '') LIKE ${'%' + CALLER_ABORT_CODE_FRAGMENT + '%'} THEN 1 ELSE 0 END) AS "callerAbortN",
             SUM(CASE WHEN COALESCE("errorCode", '') IN (${Prisma.join([...UPSTREAM_FAILURE_CODES])}) THEN 1 ELSE 0 END) AS "upstreamN"
      FROM "prompt_call_logs"
      WHERE "agentId" IN (${Prisma.join(promptAgentIds)})
        AND "userId" IN (${Prisma.join(nonVirtualUserIds)})
        ${since ? Prisma.sql`AND "createdAt" >= ${since}` : Prisma.empty}
        AND "success" = 0
        AND (COALESCE("errorCode", '') LIKE ${'%' + CALLER_ABORT_CODE_FRAGMENT + '%'} OR COALESCE("errorCode", '') IN (${Prisma.join([...UPSTREAM_FAILURE_CODES])}))
      GROUP BY "agentId"`,
  ]);

  const promptSuccessMap = new Map<string, number>();
  for (const group of promptSuccessGroups) {
    if (group.success) {
      promptSuccessMap.set(group.agentId, group._count._all);
    }
  }

  /* prompt 侧的读数先在内存里攒着，最后只作为「没有 skill 执行行」时的兜底
     （见文件末 finalize：计数优先级 = skill 执行行 > prompt 调用行）。 */
  const promptGroupsByShort = new Map<string, { total: number; success: number; avg: number; lastAt: Date | null }>();
  for (const group of promptGroups) {
    const short = group.agentId.replace(/^skill:/, '');
    if (!shortIds.includes(short)) continue;
    promptGroupsByShort.set(short, {
      total: group._count._all,
      success: promptSuccessMap.get(group.agentId) || 0,
      avg: group._avg.durationMs || 0,
      lastAt: group._max.createdAt || null,
    });
  }

  /* 剔除数按短 id 归并：agent 侧与 prompt 侧各自独立（哪个来源被采用就用哪份）。
     metadata 兜底旧行未带剔除数（该路径本就为兼容历史非前缀行，常态为空）。 */
  const excludedMapOf = (rows: Array<{ agentId?: unknown; callerAbortN?: unknown; upstreamN?: unknown }>) => {
    const map = new Map<string, { callerAbort: number; upstream: number }>();
    for (const row of rows) {
      const short = String(row.agentId || '').replace(/^skill:/, '');
      if (!shortIds.includes(short)) continue;
      const prev = map.get(short) || { callerAbort: 0, upstream: 0 };
      prev.callerAbort += Number(row.callerAbortN) || 0;
      prev.upstream += Number(row.upstreamN) || 0;
      map.set(short, prev);
    }
    return map;
  };
  const promptExcludedByShort = excludedMapOf(promptExcludedRows);

  /* R18：agent 侧失败行三分类（与总览 Top5/usage 的 classifyFailureKind 同一函数、同一行字段）。
     成功行不参与剔除；abort/upstream 从有效调用与成功率分母剔除，其余失败仍计入有效失败。 */
  const agentExcludedByShort = new Map<string, { callerAbort: number; upstream: number }>();
  const agentExcludedDurationByShort = new Map<string, number>();
  for (const row of agentFailedRows) {
    const short = String(row.agentId || '').replace(/^skill:/, '');
    if (!shortIds.includes(short)) continue;
    const kind = classifyFailureKind({
      success: false,
      errorCategory: row.errorCategory ?? null,
      errorCode: row.errorCode ?? null,
      error: row.error ?? null,
      triageCategory: row.triageCategory ?? null,
    });
    if (kind !== 'caller_abort' && kind !== 'upstream') continue;
    const prev = agentExcludedByShort.get(short) || { callerAbort: 0, upstream: 0 };
    if (kind === 'caller_abort') prev.callerAbort += 1;
    else prev.upstream += 1;
    agentExcludedByShort.set(short, prev);
    agentExcludedDurationByShort.set(short, (agentExcludedDurationByShort.get(short) || 0) + (Number(row.durationMs) || 0));
  }

  const agentAgg = new Map<
    string,
    { total: number; success: number; durationTotal: number; lastCalledAt: Date | null }
  >();
  const bumpAgg = (short: string, success: boolean, durationMs: number, calledAt: Date | null) => {
    const current = agentAgg.get(short) || {
      total: 0,
      success: 0,
      durationTotal: 0,
      lastCalledAt: null,
    };
    current.total += 1;
    current.success += success ? 1 : 0;
    current.durationTotal += durationMs || 0;
    if (calledAt && (!current.lastCalledAt || calledAt > current.lastCalledAt)) {
      current.lastCalledAt = calledAt;
    }
    agentAgg.set(short, current);
  };
  /* ① 前缀聚合行（GROUP BY 后每 skill 至多两行：success/failed）
   *
   * 2026-11-08 修复（用户「头顶写着失败 0 · 成功率 100%，底下躺着 4 条红字报错」）：
   * 此前这里有 `if (promptBacked.has(short)) continue` —— 一个 skill 只要在
   * prompt_call_logs 里有命中行，skill 层的 agent_call_logs **整段**被跳过。
   * 而这两张表记的不是同一件事：
   *   · prompt_call_logs = 单次 LLM 调用（技能内部第 1..N 次模型请求）；
   *   · agent_call_logs(executionLayer='skill') = 这一个 skill 的执行结果
   *     （executor 在结构化输出校验失败等**不涉及上游**的失败时也是写在这张表）。
   * 于是「模型请求都成功、但 skill 整体执行失败」（典型：SKILL_EXECUTION_FAILED /
   * category=internal —— 结构化输出缺字段）在指标里被完全吞掉：goal-conversation
   * 实际 5 成功 + 4 失败，卡片却显示「调用 5 · 失败 0 · 成功率 100%」，
   * 与「最近调用」直接从 agent 日志读出来的 4 条红行当场打架。
   * 实测（goal-conversation）两张表根本不是同一批执行：
   *   agent_call_logs = 5 成功 + 4 失败（9 次执行）
   *   prompt_call_logs = 5 成功（4 次失败**一条都没写进 prompt 表**）
   * 所以既不能跳过 skill 行，也不能把两表相加（会把 5 次成功算成 10 次）。
   * 口径定为：**有 skill 执行行就以 skill 执行行为准**（它就是「最近调用」列表现读的那张表，
   * 卡片与列表因此天然一致）；只有当该 skill 一条 skill 行都没有时，才回落到 prompt 调用行。 */
  for (const group of prefixedGroups) {
    const short = String(group.agentId || '').replace(/^skill:/, '');
    if (!shortIds.includes(short)) continue;
    const n = Number(group.n) || 0;
    const durSum = Number(group.durSum) || 0;
    const successFlag = group.success === true || group.success === 1;
    const lastAt = coerceCalledAt(group.lastAt);
    const current = agentAgg.get(short) || {
      total: 0,
      success: 0,
      durationTotal: 0,
      lastCalledAt: null,
    };
    current.total += n;
    current.success += successFlag ? n : 0;
    current.durationTotal += durSum;
    if (lastAt && (!current.lastCalledAt || lastAt > current.lastCalledAt)) {
      current.lastCalledAt = lastAt;
    }
    agentAgg.set(short, current);
  }
  // ② 兜底行（已由嗅探门过滤，常态为空集）
  for (const log of metadataFallbackRows) {
    // metadata.skillId 已由 json_extract 在库端取出（无效 JSON → null）
    const raw = typeof log.skillId === 'string' ? log.skillId : '';
    const short = raw.replace(/^skill:/, '');
    if (!shortIds.includes(short)) continue;
    bumpAgg(short, log.success === true || Number(log.success) === 1, Number(log.durationMs) || 0, coerceCalledAt(log.calledAt));
  }

  /* skill 执行行优先；prompt 调用行只在「该 skill 没有任何 skill 执行行」时兜底。
     （2026-11-08 见上方 ① 的说明：prompt 表不记录 skill 级失败，单看它必漏算失败。） */
  for (const [short, agg] of agentAgg.entries()) {
    const excluded = agentExcludedByShort.get(short) || { callerAbort: 0, upstream: 0 };
    /* 原始 = 有效 + 中止 + 上游：有效调用 = 原始 − 中止 − 上游（下限 0 防御）。
       失败数由 finalizeStats 以 有效 − 成功 推出，恒等于有效失败。 */
    const effectiveCalls = Math.max(0, agg.total - excluded.callerAbort - excluded.upstream);
    const effectiveDuration = Math.max(0, agg.durationTotal - (agentExcludedDurationByShort.get(short) || 0));
    result.set(
      short,
      finalizeStats(
        short,
        range,
        effectiveCalls,
        agg.success,
        effectiveCalls > 0 ? effectiveDuration / effectiveCalls : 0,
        agg.lastCalledAt,
        'agent_call_logs',
        excluded
      )
    );
  }
  for (const [short, p] of promptGroupsByShort.entries()) {
    if (agentAgg.has(short)) continue;
    result.set(
      short,
      finalizeStats(short, range, p.total, p.success, p.avg, p.lastAt, 'prompt_call_logs', promptExcludedByShort.get(short) || { callerAbort: 0, upstream: 0 })
    );
  }

  return result;
}

export async function getUnifiedSkillStat(
  skillId: string,
  range: SkillStatsRange = 'all'
): Promise<UnifiedSkillStats> {
  const short = toShortSkillId(skillId);
  const map = await getUnifiedSkillStats([short], range);
  return map.get(short) || emptyStats(short, range);
}

/** 试跑页「填入示例输入」的取数结果 */
export interface SkillSampleInput {
  /** 可直接粘进试跑编辑器的 JSON 文本 */
  json: string;
  /** 这组值的来历（展示给运营，说明不是凭空编的） */
  origin: 'real-call' | 'contract';
  /** 真实调用时的发生时间（origin='real-call' 才有） */
  calledAt: Date | null;
}

/** userPayload 被遥测层瘦身成摘要时的标志（{__slim:true, bytes, sha256, head}） */
function isSlimPayload(raw: string): boolean {
  return /"__slim"\s*:\s*true/.test(raw.slice(0, 120));
}

/**
 * 该 Skill 输入契约声明的字段名集合（`name` 别名优先，无别名时取 ref 末段）。
 *
 * 用途：校验「最近一次真实调用」的载荷**形状**是否落在本 Skill 的输入面上。
 * 契约读不到（没有 core 文件 / 未声明 inputs）时返回 null = 无法校验、不拦。
 */
function declaredInputNames(skillId: string): Set<string> | null {
  try {
    const loaded = loadCoreFile(skillId);
    const inputs = loaded?.core?.inputs ?? [];
    if (!inputs.length) return null;
    const names = new Set<string>();
    for (const input of inputs) {
      const name = String(input.name || '').trim();
      if (name) {
        names.add(name);
        continue;
      }
      // 无别名：用 ref 末段（goal:collectedData.state → state；latestMessage → latestMessage）
      const tail = String(input.ref || '').split(/[.:]/).filter(Boolean).pop();
      if (tail) names.add(tail);
    }
    return names.size ? names : null;
  } catch {
    return null;
  }
}

/**
 * 给「试跑」页取一组能直接跑的示例输入（2026-11-08 用户「让管理员手写冷冰冰的 JSON 太难用了」）。
 *
 * 取材优先级：
 *  1. **真实成功调用**的 userPayload —— 这是该 Skill 在生产里实际吃过的载荷，形状一定对。
 *     只取未被遥测瘦身（__slim）的那几条；JSON.parse 失败也跳过（旧行可能是文本）。
 *  2. 最近 20 条成功调用全被瘦身（正常体量 teaching-turn 载荷 30–40KB 必被 4096 阈值
 *     瘦成 __slim，2026-12-19 真实试跑实测点「填入示例输入」只得全 {} 骨架 → 422）时，
 *     回退到 admin_audit_logs 里该 Skill 最近一次成功「在线试跑」的 requestJson（管理员
 *     试跑的样例载荷通常 <4KB，审计原文未瘦身；同校输入契约形状；仅 admin 试跑写此表）。
 *  3. 都没有时才回落 null，由前端用输入契约生成的骨架兜底（已有行为）。
 *
 * **形状校验（2026-11-09 走查修复）**：库里的 demo/演示行不是"真实调用"——例如
 * `seedpcl_*` 那批把 `{"seed":true,"step":N}` 写在 `skill:goal-conversation` 名下，
 * 而该 Skill 的输入契约是 userInput/state/conversationContext。此前不校验形状，
 * 于是「填入示例输入」把仿真参数当成示例填进编辑器，紧接着点「开始试跑」必然
 * 报输入形状错误（试跑页真正需要的骨架兜底反倒被绕过了）。现在：载荷键与该 Skill
 * 声明的输入名**一个都不重合**就跳过，继续往下找；都不合格即回落骨架。
 * （契约读不到时不校验——宁可能填不完美，也不能因为读不到契约就彻底不给示例。）
 *
 * 只读、不改任何数据；失败一律返回 null，不抛——「填示例」是便利功能，不该成为新的错误面。
 */
export async function getSkillSampleInput(skillId: string): Promise<SkillSampleInput | null> {
  const short = toShortSkillId(skillId);
  if (!short) return null;
  const agentIds = [`skill:${short}`, short];
  const declared = declaredInputNames(short);
  try {
    const rows = await telemetryPrisma.prompt_call_logs.findMany({
      // 只取成功调用；userPayload 在 schema 里是必填 String，不需要（也不能）再写 { not: null } ——
      // Prisma 对必填字段的 not 过滤会直接抛错，曾被外层 catch 静默吞成「无示例」。
      where: { agentId: { in: agentIds }, success: true },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { userPayload: true, createdAt: true },
    });
    for (const row of rows) {
      const raw = typeof row.userPayload === 'string' ? row.userPayload.trim() : '';
      if (!raw || isSlimPayload(raw)) continue;
      try {
        const parsed = JSON.parse(raw);
        // 只接受对象载荷：数组/标量不是可编辑的输入形状
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        // 形状对不上（demo 行、串了 agentId 的载荷）→ 继续找下一条
        if (declared && !Object.keys(parsed).some((k) => declared.has(k))) continue;
        return { json: JSON.stringify(parsed, null, 2), origin: 'real-call', calledAt: row.createdAt };
      } catch {
        continue;
      }
    }
  } catch {
    /* prompt_call_logs 查询失败也不阻断裂变回退 */
  }
  /* 回退源：admin_audit_logs 的成功试跑 requestJson（与 /test 端点同一份输入）。
     只接受同 Skill、POST、success、/test 动作；形状仍按 declaredInputNames 校验。 */
  try {
    const audits = await prisma.admin_audit_logs.findMany({
      where: {
        success: true,
        method: 'POST',
        targetId: short,
        action: { contains: `/prompts/skills/${short}/test` }
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { requestJson: true, createdAt: true }
    });
    for (const row of audits ?? []) {
      const raw = typeof row.requestJson === 'string' ? row.requestJson.trim() : '';
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        if (declared && !Object.keys(parsed).some((k) => declared.has(k))) continue;
        return { json: JSON.stringify(parsed, null, 2), origin: 'real-call', calledAt: row.createdAt };
      } catch {
        continue;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * 统一生效配置：
 * - route：平台 → agent → skill_model_configs（与 resolveRoute 一致）
 * - llmRequest：模型绑定来自 route；ACTIVE prompt 只贡献 temperature/maxTokens 意图（与 callPrompt 一致）
* - deprecatedPromptModel：ACTIVE prompt 上残留的 model 副本（已废弃，供清理提示）
 */
export async function resolveEffectiveSkillRuntimeConfig(
  skillId: string
): Promise<EffectiveSkillRuntimeConfig> {
  const short = toShortSkillId(skillId);
  const canonicalId = toCanonicalSkillId(skillId);
  const parentAgent = getAgentOfSkill(canonicalId);
  const manifest = getAgentManifest(canonicalId);

  // 提示词选行复用运行时唯一入口（ACTIVE-only + version 基线 + A/B 分流都在 agentConfigService 内）。
  // 旧实现直接查 ACTIVE/published + publishedAt，可能与真实 callPrompt 用的行不是同一条。
  // 只动态导入一次（域耦合守卫按 import 出现次数计数）：同一模块同时提供 prompt 选行与参数解析。
  const { loadRuntimeActivePrompt, resolveLlmGenerationParams } = await import('../agents/resolve-llm-call-params');

  const [override, runtimePrompt, reliability, resolvedRoute] = await Promise.all([
    skillModelConfigService.get(short).catch(() => null),
    loadRuntimeActivePrompt({ skillId: short, agentId: parentAgent?.id }).catch(() => null),
    getPlatformReliabilitySettings(),
    getAPIGateway()
      .resolveRoute({
        agentId: parentAgent?.id,
        skillId: short,
      })
      .catch(() => null),
  ]);
  const activePrompt = runtimePrompt?.row ?? null;

  const hasSkillOverride = !!(override?.enabled);
  const routeSource: EffectiveSkillRuntimeConfig['route']['source'] = hasSkillOverride
    ? 'skill-override'
    : resolvedRoute
      ? parentAgent
        ? 'agent-or-platform'
        : 'platform-default'
      : 'unresolved';

  const routeModel = resolvedRoute?.model || override?.model || null;
  // Phase 3：route 投影不再读 skill_model_configs 陈旧 T/maxTokens（运行时本就不覆盖）
  const routeTemperature =
    resolvedRoute?.temperature
    ?? manifest?.defaultModelConfig?.temperature
    ?? null;
  const routeMaxTokens =
    resolvedRoute?.maxTokens
    ?? manifest?.defaultModelConfig?.maxTokens
    ?? null;
  const routeTimeoutMs =
    resolvedRoute?.timeoutMs ??
    override?.requestTimeoutMs ??
    null;

  // 与运行时 resolveLlmGenerationParams 同源
  const llmResolved = resolveLlmGenerationParams({
    promptConfig: activePrompt,
    // skill 级 paramOverrides 经路由透传（与 callPrompt 路径一致；旧实现漏传导致覆盖不生效）
    skillOverrides: resolvedRoute?.skillParamOverrides ?? null,
    routeFallback: {
      model: routeModel,
      temperature: routeTemperature,
      maxTokens: routeMaxTokens,
      responseFormat: resolvedRoute?.responseFormat ?? null,
    },
  });
  const llmModel = llmResolved.model ?? null;
  const llmTemperature = llmResolved.temperature ?? null;
  const llmTopP = llmResolved.topP ?? null;
  const llmMaxTokens = llmResolved.maxTokens ?? null;
  const mapSource = (
    s: string
  ): EffectiveSkillRuntimeConfig['llmRequest']['source'] => {
    if (s === 'active-prompt') return 'active-prompt';
    if (s === 'route-fallback' || s === 'code-defaults') return 'route';
    if (s === 'runtime-override') return 'active-prompt';
    return 'none';
  };
  const llmSource = mapSource(llmResolved.sources.maxTokens !== 'none'
    ? llmResolved.sources.maxTokens
    : llmResolved.sources.temperature !== 'none'
      ? llmResolved.sources.temperature
      : llmResolved.sources.model);

  const platformMaxLogical = reliability.maxLogicalRetries;
  const logicalRetry =
    override?.maxLogicalRetries == null
      ? platformMaxLogical
      : Math.min(override.maxLogicalRetries, platformMaxLogical);

  return {
    skillId: short,
    canonicalId,
    route: {
      model: routeModel,
      temperature: routeTemperature,
      maxTokens: routeMaxTokens,
      timeoutMs: routeTimeoutMs,
      thinkingMode: resolvedRoute?.thinkingMode || override?.thinkingMode || 'default',
      reasoningEffort: resolvedRoute?.reasoningEffort || override?.reasoningEffort || 'default',
      source: routeSource,
      hasSkillOverride,
    },
    llmRequest: {
      model: llmModel,
      temperature: llmTemperature,
      topP: llmTopP,
      maxTokens: llmMaxTokens,
      responseFormat: llmResolved.responseFormat ?? 'none',
      source: llmSource,
      sources: llmResolved.sources,
      deprecatedPromptModel: typeof activePrompt?.model === 'string' && activePrompt.model.trim()
        ? activePrompt.model.trim()
        : null,
      activePrompt: activePrompt
        ? {
            id: activePrompt.id,
            version: activePrompt.version,
            model: typeof activePrompt.model === 'string' && activePrompt.model.trim()
              ? activePrompt.model.trim()
              : null,
            temperature: typeof activePrompt.temperature === 'number'
              ? activePrompt.temperature
              : null,
            maxTokens: typeof activePrompt.maxTokens === 'number'
              ? activePrompt.maxTokens
              : null,
          }
        : null,
    },
    override: override
      ? {
          enabled: !!override.enabled,
          model: override.model || null,
          maxLogicalRetries: override.maxLogicalRetries ?? null,
          requestTimeoutMs: override.requestTimeoutMs ?? null,
        }
      : null,
    reliability: {
      maxUpstreamAttempts: reliability.maxUpstreamAttempts,
      maxTransportRetries: reliability.maxTransportRetries,
      maxLogicalRetries: logicalRetry,
      logicalRetrySource:
        override?.maxLogicalRetries == null ? 'platform-default' : 'skill-override',
      platformMaxLogicalRetries: platformMaxLogical,
    },
  };
}

export function toLegacySkillRuntimeStats(stats: UnifiedSkillStats): {
  callCount: number;
  successRate: number;
  avgLatency: number;
  lastCalledAt: Date | null;
  /** 统计来源：agent_call_logs=有执行行；prompt_call_logs=只有提示词层调用（执行日志看不到） */
  source: UnifiedSkillStats['source'];
  /** 被成功率口径剔除的调用数：调用方中止 / 上游失败（与 callCount 同一来源、同一窗口） */
  excludedCallerAbort: number;
  excludedUpstream: number;
} {
  return {
    callCount: stats.callCount,
    successRate: stats.callCount > 0 ? (stats.successCount / stats.callCount) : 1,
    avgLatency: stats.avgDurationMs,
    lastCalledAt: stats.lastCalledAt,
    source: stats.source,
    excludedCallerAbort: stats.excludedCallerAbort || 0,
    excludedUpstream: stats.excludedUpstream || 0,
  };
}

export type { PlatformReliabilitySettings };
