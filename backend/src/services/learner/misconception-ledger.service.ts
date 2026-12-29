/**
 * 误解台账服务（G-R-R Phase 2）：跨会话误解生命周期管理
 *
 * 生命周期：suspected（首次观察）→ confirmed（再次出现/佐证）→ addressed（学生后续表现正确）
 * `hypothesisHash` 作为去重锚点（见 `misconceptionDedupeAnchor`）：**同一用户 + 概念 + 归一后的
 * `canonicalLabel`** → upsert 而非重复插入；模型没给标签时才退回 hypothesis 归一哈希。
 *
 * 为什么锚点不能只用 hypothesis 文本（2026-09-23 实测）：teaching-turn 每轮会换一种说法表述
 * 同一个误解，实测同一概念下 12 条 hypothesis 文字各不相同，文本哈希永远不相等 → 行行新建、
 * `occurrenceCount` 恒为 1（某学习者 22 行里只有约 4 个真误解）。
 * 词面相似度也救不了：实测**同标签对**的 `lexicalSimilarity` 低到 0.13，而**异标签对**高到 0.26
 * ——两个分布重叠且反向，无法靠文本判定归并。可靠信号只有模型产出的 `canonicalLabel`。
 *
 * 写入口：teaching-turn 产出 analysis.misconceptions → processStudentMessage 异步记录
 * 读出口：buildTeachingScenarioContext → 注入 scenario.priorMisconceptions 供教学回合引用
 */
import prisma from '../../config/database';
import { createHash } from 'crypto';
import { logger } from '../../utils/logger';
import { recordDegradation, degradationCause } from '../../skills/degradation-telemetry';
import { normalizeConceptKey } from '../../core/concept-key';
import { conceptRegistryService } from './concept-registry.service';
import { mergeMisconceptionStatuses } from './concept-consolidator.rules';
import { isPlaceholderConceptKey, type CheckpointConceptAttribution } from '../ai-teaching/checkpoint-shared';

/**
 * 解析概念身份（canonical conceptId），best-effort：注册表故障不得阻断误解记录。
 * 设计：doc/architecture/KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md §3.4（写入点双写）
 */
async function resolveConceptIdSafe(userId: string, conceptKey: string): Promise<string | null> {
  try {
    const resolved = await conceptRegistryService.resolveConcept(userId, conceptKey, { source: 'write_time' });
    return resolved?.conceptId ?? null;
  } catch (error) {
    logger.warn('[misconception-ledger] 概念身份解析失败（best-effort，conceptId 留空）', {
      userId,
      conceptKey: conceptKey.slice(0, 40),
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * 读取选项（B1/Q3）：
 * - 默认 `rethrowOnError=false`：内部记结构化降级后返回 []，保持既有"查询失败不阻断"语义；
 * - `rethrowOnError=true`：把错误抛给调用方，让调用方用**自己的 source** 打降级标记并把
 *   "数据不全"带进下游（真实教学侧两处出口用这个，避免把降级计到共享读函数名下）。
 */
/**
 * 读取面最小客户端（真实 prisma 与交互式事务客户端 tx 同形）。
 * SQLite 为 connection_limit=1：事务内必须用 tx，用全局 prisma 会等不到唯一连接，
 * 直到事务超时报 P2028（见 utils/with-transaction.ts 与 TeachingSessionRepository 注释）。
 */
export interface ActiveMisconceptionLookupClient {
  misconception_ledger: {
    findMany(args: {
      where: { userId: string; conceptKey: { in: string[] }; status: { not: string } };
      orderBy: { lastSeenAt: 'desc' };
      take: number;
    }): Promise<MisconceptionRow[]>;
  };
}

export interface ActiveMisconceptionLookupOptions {
  rethrowOnError?: boolean;
  /** 事务内调用必须传 tx；缺省用全局 prisma（仅事务外安全） */
  db?: ActiveMisconceptionLookupClient;
}

export interface MisconceptionInput {
  conceptKey: string;
  hypothesis: string;
  canonicalLabel?: string | null;
  confidence: number;  // 0|25|50|75|100
  evidence?: string;
  status?: string;     // 默认 "suspected"
}

export interface MisconceptionRow {
  id: string;
  userId: string;
  conceptKey: string;
  hypothesis: string;
  canonicalLabel: string | null;
  confidence: number;
  evidence: string | null;
  status: string;
  occurrenceCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  lastSessionId: string | null;
}

function hashHypothesis(text: string): string {
  return createHash('sha256').update(text.trim().toLowerCase().slice(0, 300)).digest('hex').slice(0, 16);
}

/**
 * 标签归一（去空白/引号/标点，压低大小写）。与 `ConceptConsolidatorService.normalizeForCompare`
 * 同口径——两处归一如果漂移，"同一误解"在两个模块里就会得到不同结论。
 */
export function normalizeMisconceptionLabel(text: string): string {
  return String(text || '')
    .replace(/\s+/g, '')
    .replace(/[「」『』“”‘’"'（）()【】[\]]/g, '')
    .replace(/[。．.，,、；;：:！!？?~～\-—…=＝→*#]/g, '')
    .toLowerCase();
}

/**
 * 去重锚点（存进 `hypothesisHash` 列，该列语义就是"upsert 锚点"）。
 *
 * 优先用模型产出的规范标签；没有标签才退回归一后的 hypothesis 哈希（至少吃掉标点/空白差异）。
 * 前缀区分来源，既便于运维辨认，也避免两种来源意外撞哈希。
 */
export function misconceptionDedupeAnchor(hypothesis: string, canonicalLabel?: string | null): string {
  const label = normalizeMisconceptionLabel(canonicalLabel || '');
  if (label) return `lbl:${hashHypothesis(label)}`;
  return `hyp:${hashHypothesis(normalizeMisconceptionLabel(hypothesis))}`;
}

/**
 * 误解失败路由的占位键治理（F1 修复轮 c，2026-10-06，纯函数供单测）。
 *
 * R2 复现：模型给的 conceptKey 常是路径生成骨架的 `concept-N` 序列占位（misconception_ledger
 * 实测 8 行里 concept-1×2 + concept-2×1），失败被归到不存在的占位概念——同键不同义、跨课
 * 注入（priorMisconceptions observed 按概念键拉取）永远拉不到。路由规则：
 * - 真键（非占位、非空）→ 原样保留（模型的规范概念键不被改写）；
 * - 占位键/空键 → 改挂检查点归属键（teaching-checkpoint 发出时带上的当前教学点概念）；
 * - 占位键且无归属可挂 → null（调用方丢弃该条：宁缺勿错挂，**绝不落 concept-N 占位**）。
 */
export function rerouteMisconceptionConceptKey(
  modelKey: string | null | undefined,
  attribution: CheckpointConceptAttribution | null | undefined,
): string | null {
  const key = typeof modelKey === 'string' ? modelKey.trim() : '';
  if (key && !isPlaceholderConceptKey(key)) return key;
  return attribution?.conceptKey ?? null;
}

/** 再次观察到同一误解时要写回的字段（与"归并"的字段集不同，故单列） */
export interface MisconceptionReobservationWrite {
  id: string;
  conceptId: string | null;
  confidence: number;
  status: string;
  sessionId: string;
  now: Date;
  evidence?: string;
  /** 仅当历史行用的是 hypothesis 锚点时才改写 */
  reanchorTo?: string;
}

/** 新建一行时要写的字段（与归并行同构；单独起名是为了让调用点读起来是"插入"而不是"合并"） */
export type MisconceptionInsertWrite = MisconceptionMergeRow;

/**
 * 台账数据访问（可注入：单测用假实现，生产用 prisma）。
 *
 * 刻意按**用途**命名而不是透传 Prisma 的 `args` 对象：调用方不该知道表结构，
 * 也让"哪些查询是热路径"一眼可见（前两个：写路径；`findAllRows` 只在归并 CLI 里用）。
 */
export interface MisconceptionLedgerDeps {
  /** 按复合唯一键取一行（写路径热查询） */
  findByAnchor: (key: {
    userId: string; conceptKey: string; hypothesisHash: string;
  }) => Promise<{ id: string; status: string; occurrenceCount: number } | null>;
  /** 同概念的未处理行（标签回扫，用于合并历史 hypothesis 锚点行） */
  findActiveSiblings: (key: {
    userId: string; conceptKey: string;
  }) => Promise<Array<{
    id: string; status: string; occurrenceCount: number; hypothesisHash: string; canonicalLabel: string | null;
  }>>;
  /** 该用户全部行（归并输入） */
  findAllRows: (userId: string) => Promise<MisconceptionMergeRow[]>;
  applyReobservation: (write: MisconceptionReobservationWrite) => Promise<unknown>;
  insertRow: (write: MisconceptionInsertWrite) => Promise<unknown>;
  deleteRows: (ids: string[], userId: string) => Promise<unknown>;
  /** 归并执行：把合并后的字段写进 winner */
  updateRowFields: (id: string, userId: string, fields: MisconceptionMergedFields) => Promise<unknown>;
  readAudit: (projectionKey: string) => Promise<{ payload: string } | null>;
  /** `kind='applied'` 才写回滚凭据键；observe 写预览键，两者互不覆盖 */
  writeAudit: (userId: string, payload: string, generatedAt: Date, kind: 'applied' | 'preview') => Promise<unknown>;
  resolveConceptId: (userId: string, conceptKey: string) => Promise<string | null>;
}

export const defaultMisconceptionLedgerDeps: MisconceptionLedgerDeps = {
  findByAnchor: ({ userId, conceptKey, hypothesisHash }) =>
    prisma.misconception_ledger.findUnique({
      where: { userId_conceptKey_hypothesisHash: { userId, conceptKey, hypothesisHash } },
      select: { id: true, status: true, occurrenceCount: true },
    }),
  findActiveSiblings: ({ userId, conceptKey }) =>
    prisma.misconception_ledger.findMany({
      where: { userId, conceptKey, status: { not: 'addressed' } },
      select: { id: true, status: true, occurrenceCount: true, hypothesisHash: true, canonicalLabel: true },
    }),
  findAllRows: (userId) => prisma.misconception_ledger.findMany({
    where: { userId },
    select: {
      id: true, userId: true, conceptKey: true, conceptId: true, hypothesisHash: true, hypothesis: true,
      canonicalLabel: true, confidence: true, evidence: true, status: true, occurrenceCount: true,
      firstSeenAt: true, lastSeenAt: true, lastSessionId: true, resolvedAt: true,
    },
  }),
  applyReobservation: ({ id, conceptId, confidence, status, sessionId, now, evidence, reanchorTo }) =>
    prisma.misconception_ledger.update({
      where: { id },
      data: {
        confidence,
        evidence: evidence ?? undefined,
        status,
        occurrenceCount: { increment: 1 },
        lastSeenAt: now,
        lastSessionId: sessionId,
        ...(reanchorTo ? { hypothesisHash: reanchorTo } : {}),
        ...(conceptId !== null ? { conceptId } : {}),
      },
    }),
  insertRow: (write) => prisma.misconception_ledger.create({
    data: {
      id: write.id, userId: write.userId, conceptKey: write.conceptKey, conceptId: write.conceptId,
      hypothesisHash: write.hypothesisHash, hypothesis: write.hypothesis,
      canonicalLabel: write.canonicalLabel, confidence: write.confidence,
      evidence: write.evidence, status: write.status, lastSessionId: write.lastSessionId,
    },
  }),
  deleteRows: (ids, userId) => prisma.misconception_ledger.deleteMany({ where: { userId, id: { in: ids } } }),
  updateRowFields: (id, userId, fields) =>
    prisma.misconception_ledger.updateMany({ where: { id, userId }, data: fields }),
  readAudit: (projectionKey) => prisma.learner_projections.findUnique({
    where: { projectionKey },
    select: { payload: true },
  }),
  writeAudit: (userId, payload, generatedAt, kind) => {
    const projectionKey = kind === 'applied'
      ? misconceptionConsolidationAuditKey(userId)
      : misconceptionConsolidationPreviewKey(userId);
    return prisma.learner_projections.upsert({
      where: { projectionKey },
      create: {
        id: `mcs_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        projectionKey,
        userId,
        scope: MISCONCEPTION_CONSOLIDATION_SCOPE,
        version: 1,
        payload,
        generatedAt,
      },
      update: { version: { increment: 1 }, payload, generatedAt },
    });
  },
  resolveConceptId: resolveConceptIdSafe,
};

/** 归并审计的 projectionKey 前缀（与 profile-concept-consolidate 的 `ccs:` 并列，互不覆盖） */
export const MISCONCEPTION_CONSOLIDATION_SCOPE = 'misconception-consolidation';
/**
 * 归并**已执行**的审计键：含被删行完整快照 = 回滚凭据。
 * 只由 `mode: 'apply'` 写，dry-run 不得覆盖——否则"跑一次 dry-run 就把回滚凭据冲掉了"。
 */
export function misconceptionConsolidationAuditKey(userId: string): string {
  return `${MISCONCEPTION_CONSOLIDATION_SCOPE}:${userId}`;
}
/** dry-run（observe）最近一次的归并计划键：仅供查看，不是回滚凭据 */
export function misconceptionConsolidationPreviewKey(userId: string): string {
  return `${MISCONCEPTION_CONSOLIDATION_SCOPE}-preview:${userId}`;
}

/**
 * 找本轮要落账的那一行。
 * 先按锚点直查；未命中且本轮带标签时，回扫**同概念**未处理行按归一标签匹配——
 * 这样即便历史行是用 hypothesis 锚点写的（或者模型这次才第一次给标签），也能并进同一行，
 * 并在更新时把锚点改写为标签锚点（自愈，下次直查即命中）。
 */
async function findLedgerRow(
  deps: MisconceptionLedgerDeps,
  userId: string,
  item: MisconceptionInput,
  anchor: string,
): Promise<{ id: string; status: string; needsReanchor: boolean } | null> {
  const byAnchor = await deps.findByAnchor({ userId, conceptKey: item.conceptKey, hypothesisHash: anchor });
  if (byAnchor) return { id: byAnchor.id, status: byAnchor.status, needsReanchor: false };
  const label = normalizeMisconceptionLabel(item.canonicalLabel || '');
  if (!label) return null;
  const siblings = await deps.findActiveSiblings({ userId, conceptKey: item.conceptKey });
  const hit = siblings.find((row) => normalizeMisconceptionLabel(row.canonicalLabel || '') === label);
  if (!hit) return null;
  return {
    id: hit.id,
    status: hit.status,
    // 历史行是 hypothesis 锚点 → 改写为标签锚点，让后续轮次直查命中
    needsReanchor: hit.hypothesisHash !== anchor,
  };
}

/** 置信度的合法档位；模型给出档外的值时按 50 记入并留痕（见 recordMisconceptions） */
const MISCONCEPTION_CONFIDENCE_STEPS = [0, 25, 50, 75, 100];

/** 批量记录误解：upsert 按 (userId, conceptKey, 去重锚点) 去重；best-effort，失败不抛 */
export async function recordMisconceptions(
  userId: string,
  sessionId: string,
  items: MisconceptionInput[],
  deps: MisconceptionLedgerDeps = defaultMisconceptionLedgerDeps,
): Promise<void> {
  if (!items || items.length === 0) return;
  const now = new Date();
  const failed: Array<{ conceptKey: string; error: string }> = [];
  const offScaleConfidence: Array<{ conceptKey: string; raw: unknown }> = [];
  for (const item of items) {
    // 逐条隔离（2026-12-06）：此前 try 包住整个循环——第 k 条写失败，后面几条全部丢失，
    // 而日志里的条数仍是传入总数，丢了多少无从得知。
    try {
      const anchor = misconceptionDedupeAnchor(item.hypothesis, item.canonicalLabel);
      const conceptId = await deps.resolveConceptId(userId, item.conceptKey);
      const existing = await findLedgerRow(deps, userId, item, anchor);
      const onScale = MISCONCEPTION_CONFIDENCE_STEPS.includes(item.confidence);
      if (!onScale) offScaleConfidence.push({ conceptKey: item.conceptKey, raw: item.confidence });
      const confidence = onScale ? item.confidence : 50;
      if (existing) {
        await deps.applyReobservation({
          id: existing.id,
          conceptId,
          confidence,
          // 再次出现 → 升为 confirmed（除非已 addressed）
          status: existing.status === 'suspected' ? 'confirmed' : existing.status,
          sessionId,
          now,
          evidence: item.evidence,
          reanchorTo: existing.needsReanchor ? anchor : undefined,
        });
      } else {
        await deps.insertRow({
          id: `ml_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
          userId,
          conceptKey: item.conceptKey,
          conceptId,
          hypothesisHash: anchor,
          hypothesis: item.hypothesis.trim().slice(0, 300),
          canonicalLabel: item.canonicalLabel?.trim().slice(0, 200) ?? null,
          confidence,
          evidence: item.evidence?.trim().slice(0, 300) ?? null,
          status: item.status || 'suspected',
          occurrenceCount: 1,
          firstSeenAt: now,
          lastSeenAt: now,
          lastSessionId: sessionId,
          resolvedAt: null,
        });
      }
    } catch (error) {
      failed.push({ conceptKey: String(item?.conceptKey ?? ''), error: degradationCause(error) });
    }
  }
  if (offScaleConfidence.length > 0) {
    // 协议漂移可见化：模型若按 0–1 给置信度，会被静默抬成「中等确信」，影响注入排序与误解压制强度
    logger.warn('[misconception-ledger] 置信度不在五档（0/25/50/75/100）内，已按 50 记入', {
      userId,
      sessionId,
      count: offScaleConfidence.length,
      items: offScaleConfidence.slice(0, 5),
    });
  }
  if (failed.length > 0) {
    recordDegradation({
      source: 'learner/misconception-ledger',
      faultCategory: 'DB_WRITE_FAILED',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['misconception.ledger'],
      mitigationApplied: 'drop-failed-misconceptions-continue-rest',
      rootCauseMessage: `${failed.length}/${items.length} failed; first: ${failed[0].conceptKey} — ${failed[0].error}`,
    });
    logger.warn('[misconception-ledger] 误解记录部分失败（best-effort，不阻断回合；其余条目已写入）', {
      userId,
      sessionId,
      total: items.length,
      failed: failed.length,
      failures: failed.slice(0, 5),
    });
  }
}

/** 获取指定概念的活跃误解（status != addressed），最近 N 条 */
export async function getActiveForConcepts(
  userId: string,
  conceptKeys: string[],
  limit = 5,
  options: ActiveMisconceptionLookupOptions = {},
): Promise<MisconceptionRow[]> {
  if (!conceptKeys || conceptKeys.length === 0) return [];
  try {
    const client = options.db ?? (prisma as unknown as ActiveMisconceptionLookupClient);
    return await client.misconception_ledger.findMany({
      where: {
        userId,
        conceptKey: { in: conceptKeys },
        status: { not: 'addressed' },
      },
      orderBy: { lastSeenAt: 'desc' },
      take: limit,
    });
  } catch (error) {
    // 允许降级，不允许未打标的降级：默认路径记结构化遥测（保留既有 warn 供人读）
    if (options.rethrowOnError) throw error;
    recordDegradation({
      source: 'learner/misconception-ledger',
      faultCategory: 'DB_READ_FAILED',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['misconception.active'],
      mitigationApplied: 'return-empty-active-misconceptions',
      rootCauseMessage: degradationCause(error),
    });
    logger.warn('[misconception-ledger] 查询误解失败', { userId, error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

/**
 * 结算命中 0 行时的「名字对不上」检测（2026-12-06）。
 *
 * 结算按 conceptKey **精确**匹配；结算名单来自课末掌握判定（自由文本），台账行是当初写入时的写法。
 * 两者只差个别写法（别名、标点、冒号从句）时一条也命不中——而命中 0 行既不报错也不留痕，
 * 这些误解会永远停在活跃态：继续注入后续课堂、继续压低 FSRS。
 * 这里只检测并告警，不替结算放宽匹配：归一后同名不一定是同一个概念，放宽与否是另一个决定。
 */
async function warnIfSettlementMissedByName(userId: string, keys: string[], source: string): Promise<void> {
  try {
    const wanted = new Set(keys.map((key) => normalizeConceptKey(key)).filter(Boolean));
    const active = await prisma.misconception_ledger.findMany({
      where: { userId, status: { not: 'addressed' } },
      select: { conceptKey: true },
      take: 500,
    });
    const nearMiss = active.filter((row) => wanted.has(normalizeConceptKey(String(row.conceptKey || ''))));
    if (nearMiss.length === 0) return;
    logger.warn('[misconception-ledger] 误解结算命中 0 行，但台账里有仅差写法的活跃误解（未结算）', {
      userId,
      source,
      nearMiss: nearMiss.length,
      ledgerKeys: [...new Set(nearMiss.map((row) => row.conceptKey))].slice(0, 8),
      settledKeys: keys.slice(0, 8),
    });
  } catch (error) {
    logger.warn('[misconception-ledger] 误解结算未命中检测失败（不影响结算返回值）', {
      userId,
      error: degradationCause(error),
    });
  }
}

/**
 * 误解结算（G-R-R 三态的最后一态，2026-09-26 补全）：把指定概念上的活跃误解（suspected/confirmed）
 * 置为 addressed + resolvedAt。挂点 = 课末收束（learnerReplanProjection.mastery.strongConcepts）——
 * 学生已展示掌握的概念，历史误解视为已消除。
 *
 * 为什么必须存在（2026-09-26 复查实锤）：此前全仓没有任何运行时代码写 addressed/resolvedAt——
 * 三态设计只跑完前两态，活跃误解只增不减：既被持续注入后续课堂（getActiveForConcepts 过滤
 * status!='addressed'），又持续压低 FSRS 记忆稳定性（ReviewCompletedConsumer ×0.85）。
 * 失败 fail-open（记降级遥测 + warn，返回 0），不阻断收束。
 */
export async function markMisconceptionsAddressed(
  userId: string,
  conceptKeys: string[],
  options: { now?: Date; source?: string } = {}
): Promise<number> {
  const keys = (conceptKeys || []).map((key) => String(key || '').trim()).filter(Boolean);
  if (!userId || keys.length === 0) return 0;
  const source = options.source ?? 'lesson:mastery';
  try {
    const result = await prisma.misconception_ledger.updateMany({
      where: { userId, conceptKey: { in: keys }, status: { not: 'addressed' } },
      data: { status: 'addressed', resolvedAt: options.now ?? new Date() },
    });
    if (result.count > 0) {
      logger.info('[misconception-ledger] 误解已结算为 addressed', {
        userId, count: result.count, concepts: keys.slice(0, 5), source,
      });
    } else {
      await warnIfSettlementMissedByName(userId, keys, source);
    }
    return result.count;
  } catch (error) {
    recordDegradation({
      source: 'learner/misconception-ledger',
      faultCategory: 'DB_WRITE_FAILED',
      severity: 'P3_NOTICE',
      impactedDimensions: ['misconception.settlement'],
      mitigationApplied: 'skip-addressed-settlement',
      rootCauseMessage: degradationCause(error),
    });
    logger.warn('[misconception-ledger] 误解结算失败（fail-open）', { userId, error: error instanceof Error ? error.message : String(error) });
    return 0;
  }
}

/* ────────────────────────── 存量归并（清理历史重复行） ────────────────────────── */

/** 参与归并的一行（只取归并需要的列） */
export interface MisconceptionMergeRow {
  id: string;
  userId: string;
  conceptKey: string;
  conceptId: string | null;
  hypothesisHash: string;
  hypothesis: string;
  canonicalLabel: string | null;
  confidence: number;
  evidence: string | null;
  status: string;
  occurrenceCount: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  lastSessionId: string | null;
  resolvedAt: Date | null;
}

export interface MisconceptionMergeGroup {
  conceptKey: string;
  /** 归一后的分组键（`lbl:…` = 按标签；`hyp:…` = 无标签时按 hypothesis 归一文本） */
  groupKey: string;
  /** 该组是否靠模型标签分出来的。false = 无标签行，靠文本归一，置信度低 */
  byLabel: boolean;
  canonicalLabel: string | null;
  winnerId: string;
  /** 将要写进 winner 的字段（已算好，便于 dry-run 直接展示） */
  mergedFields: MisconceptionMergedFields;
  /** 将被删除的重复行（完整快照，写进审计 → 可回溯） */
  deletedRows: MisconceptionMergeRow[];
  occurrenceTotal: number;
}

/** 归并后写进 winner 的字段集 */
export interface MisconceptionMergedFields {
  /** 归一锚点：下次 teaching-turn 再报同一误解时直查即命中 */
  hypothesisHash: string;
  canonicalLabel: string | null;
  occurrenceCount: number;
  confidence: number;
  status: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  lastSessionId: string | null;
  evidence: string | null;
  conceptId: string | null;
  resolvedAt: Date | null;
}

export interface MisconceptionConsolidationPlan {
  userId: string;
  generatedAt: string;
  mode: 'observe' | 'apply';
  scannedRows: number;
  groups: MisconceptionMergeGroup[];
  /** 归并后仍无法判定的行数（无标签且文本也不相同）——需要语义判断，本函数不做 */
  ungroupedRows: number;
  deletedCount: number;
}

/**
 * 纯函数：把同一用户的行**按 (conceptKey, 归一标签) 分组**，只对组内 >1 行的产出归并计划。
 *
 * 为什么分组键带上 conceptKey：台账是**按概念**读的（`getActiveForConcepts(conceptKeys)`），
 * 同一个误解标签出现在两个概念下是两条独立记录，合并会丢掉概念归属。
 *
 * 为什么无标签行只做文本归一、且有标签组优先：实测词面相似度在"同误解/不同误解"两个分布上
 * 重叠且反向（同标签对最低 0.13、异标签对最高 0.26），所以**绝不**用相似度阈值去猜语义归并。
 * 无标签行只有归一文本完全相同才算同一行；其余原样保留，计入 `ungroupedRows`。
 */
export function planMisconceptionConsolidation(
  userId: string,
  rows: MisconceptionMergeRow[],
  options: { mode?: 'observe' | 'apply'; now?: Date } = {},
): MisconceptionConsolidationPlan {
  const mode = options.mode ?? 'observe';
  const now = options.now ?? new Date();
  const buckets = new Map<string, MisconceptionMergeRow[]>();

  for (const row of rows) {
    const label = normalizeMisconceptionLabel(row.canonicalLabel || '');
    const groupKey = label
      ? `lbl:${hashHypothesis(label)}`
      : `hyp:${hashHypothesis(normalizeMisconceptionLabel(row.hypothesis))}`;
    const bucketKey = `${row.conceptKey}\u0001${groupKey}`;
    const bucket = buckets.get(bucketKey) ?? [];
    bucket.push(row);
    buckets.set(bucketKey, bucket);
  }

  const groups: MisconceptionMergeGroup[] = [];
  let ungroupedRows = 0;
  for (const bucket of buckets.values()) {
    if (bucket.length === 1) {
      // 单行组：有标签算已归位；无标签的单行组计入"仍需语义判定"
      if (!normalizeMisconceptionLabel(bucket[0].canonicalLabel || '')) ungroupedRows += 1;
      continue;
    }
    // winner = 最早观察到的那一行（保留原始措辞）；同刻按 id 定序，保证结果稳定可复现
    const sorted = [...bucket].sort((a, b) => {
      const diff = a.firstSeenAt.getTime() - b.firstSeenAt.getTime();
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
    const winner = sorted[0];
    const losers = sorted.slice(1);
    const latest = [...bucket].sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())[0];
    const label = normalizeMisconceptionLabel(winner.canonicalLabel || '')
      ? winner.canonicalLabel
      : (bucket.map((r) => r.canonicalLabel).find((value) => !!value) ?? null);
    const groupKey = normalizeMisconceptionLabel(winner.canonicalLabel || '')
      ? `lbl:${hashHypothesis(normalizeMisconceptionLabel(winner.canonicalLabel || ''))}`
      : `hyp:${hashHypothesis(normalizeMisconceptionLabel(winner.hypothesis))}`;

    groups.push({
      conceptKey: winner.conceptKey,
      groupKey,
      byLabel: groupKey.startsWith('lbl:'),
      canonicalLabel: label,
      winnerId: winner.id,
      mergedFields: {
        // 锚点改写为标签锚点：下次 teaching-turn 再报同一误解时直查即命中
        hypothesisHash: groupKey,
        canonicalLabel: label,
        occurrenceCount: bucket.reduce((sum, r) => sum + r.occurrenceCount, 0),
        confidence: Math.max(...bucket.map((r) => r.confidence)),
        // status 只升不降：全 addressed 才算 addressed，任一 confirmed 即 confirmed
        //（口径与概念归并的冲突行并入共用 mergeMisconceptionStatuses——两处各写一份时曾方向相反）
        status: mergeMisconceptionStatuses(...bucket.map((r) => r.status)),
        firstSeenAt: new Date(Math.min(...bucket.map((r) => r.firstSeenAt.getTime()))),
        lastSeenAt: new Date(Math.max(...bucket.map((r) => r.lastSeenAt.getTime()))),
        lastSessionId: latest.lastSessionId,
        evidence: latest.evidence ?? winner.evidence,
        conceptId: bucket.map((r) => r.conceptId).find((value) => !!value) ?? null,
        resolvedAt: bucket.map((r) => r.resolvedAt).filter((value): value is Date => !!value)
          .sort((a, b) => b.getTime() - a.getTime())[0] ?? null,
      },
      deletedRows: losers,
      occurrenceTotal: bucket.reduce((sum, r) => sum + r.occurrenceCount, 0),
    });
  }

  groups.sort((a, b) => b.deletedRows.length - a.deletedRows.length || a.conceptKey.localeCompare(b.conceptKey));
  return {
    userId,
    generatedAt: now.toISOString(),
    mode,
    scannedRows: rows.length,
    groups,
    ungroupedRows,
    deletedCount: groups.reduce((sum, g) => sum + g.deletedRows.length, 0),
  };
}

/**
 * 归并某用户的重复误解行。
 *
 * - `mode: 'observe'`（默认）：只算计划并写**预览键**审计，**不动数据**；
 * - `mode: 'apply'`：先删被并掉的行、再把合并字段写进 winner（顺序见函数内注释）。
 * - 两种模式写**不同的键**：`misconception-consolidation:<userId>`（apply，含被删行完整快照 =
 *   回滚凭据）与 `misconception-consolidation-preview:<userId>`（observe）。
 *   早先两者共用一个键，结果"跑一次 dry-run 就把真正执行过的回滚凭据冲掉了"。
 */
export async function consolidateMisconceptions(
  userId: string,
  options: { mode?: 'observe' | 'apply'; deps?: MisconceptionLedgerDeps } = {},
): Promise<MisconceptionConsolidationPlan | null> {
  const deps = options.deps ?? defaultMisconceptionLedgerDeps;
  const mode = options.mode ?? 'observe';
  try {
    const rows = await deps.findAllRows(userId);
    if (rows.length === 0) return null;
    const plan = planMisconceptionConsolidation(userId, rows, { mode });

    if (mode === 'apply') {
      for (const group of plan.groups) {
        // 先删被并掉的行，再把合并字段写进 winner：winner 要拿的标签锚点可能正被某个 loser
        // 占着，唯一索引会拒绝先写后删。中途崩溃的最坏结果是"已合并但锚点未改写"——下次写入自愈。
        await deps.deleteRows(group.deletedRows.map((r) => r.id), userId);
        await deps.updateRowFields(group.winnerId, userId, group.mergedFields);
      }
    }

    await deps.writeAudit(userId, JSON.stringify(plan), new Date(plan.generatedAt), mode === 'apply' ? 'applied' : 'preview');

    if (mode === 'apply' && plan.groups.length > 0) {
      logger.info('[misconception-ledger] 误解归并已执行', {
        userId,
        scannedRows: plan.scannedRows,
        mergedGroups: plan.groups.length,
        deletedRows: plan.deletedCount,
        ungroupedRows: plan.ungroupedRows,
      });
    }
    return plan;
  } catch (error) {
    logger.warn('[misconception-ledger] 误解归并失败', {
      userId,
      mode,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** 读取最近一次归并审计（供 CLI / 后台回溯） */
export async function getMisconceptionConsolidationAudit(
  userId: string,
  deps: MisconceptionLedgerDeps = defaultMisconceptionLedgerDeps,
): Promise<MisconceptionConsolidationPlan | null> {
  const row = await deps.readAudit(misconceptionConsolidationAuditKey(userId));
  if (!row?.payload) return null;
  try {
    return JSON.parse(row.payload) as MisconceptionConsolidationPlan;
  } catch {
    return null;
  }
}
