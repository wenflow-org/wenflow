import { logger } from '../../utils/logger';
import { recordDegradation, degradationCause } from '../../skills/degradation-telemetry';
import {
  BELIEF_PROJECTION_CAS_MAX_ATTEMPTS,
  BeliefProjectionCasConflictError,
  casWriteProjectionWithDelegate,
  isBeliefProjectionCasConflict,
  isPrismaRecordNotFoundError,
  isPrismaUniqueConstraintError,
  KEY_DROP_EVIDENCE_TYPE,
  KEY_MERGE_EVIDENCE_TYPE,
  MERGE_RECORD_EVIDENCE_KEY,
  parseMergeRecord,
  type BeliefProjectionCasWriteArgs,
  type ConceptConsolidationAudit,
} from './concept-consolidator.types';
import {
  buildKeyMergeFields,
  conceptFormKey,
  maxDateOf,
  mergeBeliefEntries,
  mergeMisconceptionStatuses,
  minDateOf,
  type TraceRow,
} from './concept-consolidator.rules';
import { normalizeConceptKey } from '../../core/concept-key';


export type ConsolidationRow = {
  id?: string;
  userId?: string;
  conceptKey?: string | null;
  conceptId?: string | null;
  label?: string | null;
  source?: string | null;
  masteryScore?: number | null;
  stability?: string | null;
  extractionCount?: number | null;
  lastSeenAt?: Date | string | null;
  dueAt?: Date | string | null;
  pathId?: string | null;
  evidenceKey?: string | null;
  evidenceType?: string | null;
  eventId?: string | null;
  payload?: string | null;
  projectionKey?: string | null;
  scope?: string | null;
  version?: number | null;
  occurrenceCount?: number | null;
  status?: string | null;
  confidence?: number | null;
  hypothesisHash?: string | null;
  firstSeenAt?: Date | string | null;
  resolvedAt?: Date | string | null;
  [key: string]: unknown;
};

export interface ConsolidationTx {
  findTraces: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
  updateTrace: (args: Record<string, unknown>) => Promise<unknown>;
  deleteTraces: (args: Record<string, unknown>) => Promise<unknown>;
  findEvidence: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
  updateEvidence: (args: Record<string, unknown>) => Promise<unknown>;
  findMisconceptionRows: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
  updateMisconceptionMany: (args: Record<string, unknown>) => Promise<unknown>;
  deleteMisconceptionRows: (args: Record<string, unknown>) => Promise<unknown>;
  /** scope='beliefs' 的信念投影（payload.beliefs 按概念键分条） */
  findBeliefProjections: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
  /** scope='retention-probe' 的延迟保持探针投影（payload.conceptKey 随归并迁移/散键过期） */
  findRetentionProbes: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
  writeProjection: (args: Record<string, unknown>) => Promise<unknown>;
  /**
   * beliefs 投影的乐观锁写回（C5）：真实适配器必须用 updateMany where {projectionKey, version}，
   * 命中 1 行才算成功；未命中走 create 分支，create 撞唯一约束抛 CAS 冲突。
   * 缺失时 apply 走「测试兼容回退」（重读版本复核），生产两个适配器都提供它。
   */
  casWriteProjection?: (args: BeliefProjectionCasWriteArgs) => Promise<void>;
  readAudit: (projectionKey: string) => Promise<{ payload: string } | null>;
  writeAudit: (args: Record<string, unknown>) => Promise<unknown>;
  /** 幂等凭据：先查（重放检测）后 create（@@unique([eventId, evidenceKey]) 兜并发） */
  findEvidenceCredential: (args: Record<string, unknown>) => Promise<ConsolidationRow | null>;
  createEvidence: (args: Record<string, unknown>) => Promise<unknown>;
}

export type RunTransaction = <T>(work: (tx: ConsolidationTx) => Promise<T>) => Promise<T>;

interface ConsolidationApplyHost {
  txRunner: () => RunTransaction;
  deps: {
    resolveConcept: (userId: string, text: string, opts?: { createIfMissing?: boolean }) => Promise<{ conceptId: string } | null>;
    registerAlias: (args: { userId: string; conceptId: string; aliasRaw: string; source: string }) => Promise<{ conceptId: string; registered: boolean }>;
  };
  appendAppliedToAuditIn: (
    tx: ConsolidationTx,
    userId: string,
    mutate: (audit: ConceptConsolidationAudit) => ConceptConsolidationAudit,
  ) => Promise<unknown>;
  getAudit: (userId: string) => Promise<ConceptConsolidationAudit | null>;
  writeAudit: (userId: string, audit: ConceptConsolidationAudit) => Promise<unknown>;
  applyKeyMerge: (
    userId: string,
    fromKeyRaw: string,
    toKeyRaw: string,
    options?: { source?: string },
  ) => Promise<{ status: 'applied' | 'already_applied' | 'no_rows' | 'from_key_absent' | 'invalid' | 'error'; applied: boolean; mergeId?: string; error?: string }>;
  applyKeyDrop: (
    userId: string,
    keyRaw: string,
    options?: { reason?: string },
  ) => Promise<{ status: 'applied' | 'already_applied' | 'no_rows' | 'invalid' | 'error'; applied: boolean; dropId?: string; error?: string }>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

const RETENTION_PROBE_SCOPE = 'retention-probe';

type RetentionProbeEdit = { projectionKey: string; previousRow: Record<string, unknown> };

function parseJsonRecord(value: unknown): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(String(value ?? '{}')) as unknown;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

/**
 * 取该用户 scope='retention-probe' 中 payload.conceptKey 归一键等于给定键的探针行。
 * 归并/散键清理都要先看这些行：否则 24–72h 后旧键作答会重建已并入 toKey 或被 drop 的
 * memory_traces，并让 review:result 证据重新分裂成旧键/新键两族（D4-02）。
 */
async function findRetentionProbesByConceptKey(
  tx: ConsolidationTx,
  userId: string,
  conceptKey: string,
): Promise<Array<{ row: ConsolidationRow; payload: Record<string, unknown> }>> {
  const target = normalizeConceptKey(conceptKey);
  if (!target) return [];
  const rows = await tx.findRetentionProbes({ where: { userId, scope: RETENTION_PROBE_SCOPE } });
  const matched: Array<{ row: ConsolidationRow; payload: Record<string, unknown> }> = [];
  for (const row of rows) {
    const payload = parseJsonRecord(row.payload);
    if (!payload || typeof payload.conceptKey !== 'string') continue;
    if (normalizeConceptKey(payload.conceptKey) !== target) continue;
    matched.push({ row, payload });
  }
  return matched;
}

/** 只改写探针 payload（projectionKey/probeId 保留历史值，仅作幂等键），version 递增。 */
async function writeRetentionProbePayload(
  tx: ConsolidationTx,
  userId: string,
  row: ConsolidationRow,
  nextPayload: Record<string, unknown>,
): Promise<void> {
  const payload = JSON.stringify(nextPayload);
  await tx.writeProjection({
    where: { projectionKey: String(row.projectionKey) },
    create: {
      id: String(row.id ?? `lrp_${Date.now()}`),
      projectionKey: String(row.projectionKey),
      userId: String(row.userId ?? userId),
      scope: String(row.scope ?? RETENTION_PROBE_SCOPE),
      pathId: (row.pathId as string | null) ?? null,
      version: Number(row.version || 1),
      payload,
      generatedAt: row.generatedAt ? new Date(row.generatedAt as string | number | Date) : new Date(),
    },
    update: { payload, version: { increment: 1 } },
  });
}

function toRetentionProbeEdit(row: ConsolidationRow): RetentionProbeEdit {
  return { projectionKey: String(row.projectionKey), previousRow: { ...row } };
}

/**
 * 唯一约束冲突之后的「并发重放」核实（2026-12-06）。
 *
 * 归并事务里除了凭据 create，还有证据改指、误解并入、信念投影 upsert——任何一处撞唯一约束都会以
 * P2002 冒出来。把它们一律当成「并发重放、按已执行返回」是假成功：事务其实整体回滚、数据没动，
 * 而 applyConfirmed 把 already_applied 当终态，这条建议从此从待办里消失，碎片永久残留。
 * 所以冲突之后另起一个只读事务核实：凭据确已由并发方写下（且未回滚）、源侧数据确已迁走，才认账。
 * 核实本身失败（读库也挂了）一律不认——宁可报 error 留在待办里，也不假成功。
 */
async function confirmConcurrentReplay(
  this: unknown,
  verify: (tx: ConsolidationTx) => Promise<boolean>,
): Promise<boolean> {
  const host = this as ConsolidationApplyHost;
  try {
    return Boolean(await host.txRunner()(verify));
  } catch {
    return false;
  }
}

/** 冲突后核实未通过时的统一留痕：这条建议必须回到待办，而不是被当成已执行 */
function reportUnverifiedUniqueViolation(error: unknown, context: Record<string, unknown>): string {
  const cause = degradationCause(error);
  logger.warn('[profile-concept-consolidate] 撞唯一约束但未能证实为并发重放，按失败处理（事务已回滚，未改动数据）', {
    ...context,
    error: cause,
  });
  recordDegradation({
    source: 'learner/concept-consolidator',
    faultCategory: 'UNKNOWN',
    severity: 'P2_DEGRADED',
    impactedDimensions: ['memory_traces.conceptKey'],
    mitigationApplied: 'report-error-on-unverified-unique-violation',
    rootCauseMessage: cause,
  });
  return cause;
}

/** 把 prisma 交互式事务 client 绑定成 ConsolidationTx（缺省实现） */
function consolidationTxFrom(client: unknown): ConsolidationTx {
  const db = client as {
    memory_traces: {
      findMany: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
      update: (args: Record<string, unknown>) => Promise<unknown>;
      deleteMany: (args: Record<string, unknown>) => Promise<unknown>;
    };
    learner_evidence: {
      findMany: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
      update: (args: Record<string, unknown>) => Promise<unknown>;
      findFirst: (args: Record<string, unknown>) => Promise<ConsolidationRow | null>;
      create: (args: Record<string, unknown>) => Promise<unknown>;
    };
    misconception_ledger: {
      findMany: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
      updateMany: (args: Record<string, unknown>) => Promise<unknown>;
      deleteMany: (args: Record<string, unknown>) => Promise<unknown>;
    };
    learner_projections: {
      findMany: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
      upsert: (args: Record<string, unknown>) => Promise<unknown>;
      updateMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
      create: (args: Record<string, unknown>) => Promise<unknown>;
      findUnique: (args: Record<string, unknown>) => Promise<{ payload: string } | null>;
    };
  };
  return {
    findTraces: (args) => db.memory_traces.findMany(args),
    updateTrace: (args) => db.memory_traces.update(args),
    deleteTraces: (args) => db.memory_traces.deleteMany(args),
    findEvidence: (args) => db.learner_evidence.findMany(args),
    updateEvidence: (args) => db.learner_evidence.update(args),
    findMisconceptionRows: (args) => db.misconception_ledger.findMany(args),
    updateMisconceptionMany: (args) => db.misconception_ledger.updateMany(args),
    deleteMisconceptionRows: (args) => db.misconception_ledger.deleteMany(args),
    findBeliefProjections: (args) => db.learner_projections.findMany(args),
    findRetentionProbes: (args) => db.learner_projections.findMany(args),
    writeProjection: (args) => db.learner_projections.upsert(args),
    casWriteProjection: (args) => casWriteProjectionWithDelegate({
      updateMany: (updateArgs) => db.learner_projections.updateMany(updateArgs as unknown as Record<string, unknown>),
      create: (createArgs) => db.learner_projections.create(createArgs as unknown as Record<string, unknown>),
    }, args),
    readAudit: (projectionKey) => db.learner_projections.findUnique({ where: { projectionKey }, select: { payload: true } }),
    writeAudit: (args) => db.learner_projections.upsert(args),
    findEvidenceCredential: (args) => db.learner_evidence.findFirst(args),
    createEvidence: (args) => db.learner_evidence.create(args),
  };
}

import { ConceptConsolidatorService } from './ConceptConsolidatorService';

/**
 * beliefs 投影的 CAS 写入（merge/drop 共用）：
 * - 正常路径：走 tx.casWriteProjection（真实适配器 = updateMany where {projectionKey,version} + create 分支）；
 * - 测试兼容回退：仅当旧 fake/自定义 tx 没提供 casWriteProjection 时，先 findBeliefProjections 复核版本再写
 *   （writeProjection 的 where 仍带 version）。**不把 Prisma upsert 的扩展 where 当作生产 CAS**——
 *   生产 defaultDeps 与本地 adapter 都显式提供 casWriteProjection。
 */
async function writeBeliefProjectionCas(tx: ConsolidationTx, args: BeliefProjectionCasWriteArgs): Promise<void> {
  if (typeof tx.casWriteProjection === 'function') {
    try {
      await tx.casWriteProjection(args);
      return;
    } catch (error) {
      if (isBeliefProjectionCasConflict(error)) throw error;
      // 自定义/旧 tx 直接抛原始 Prisma 并发错误时也按 CAS 冲突处理（绝不冒充并发重放、绝不静默覆盖）
      if (isPrismaUniqueConstraintError(error) || isPrismaRecordNotFoundError(error)) {
        throw new BeliefProjectionCasConflictError(
          error instanceof Error ? error.message : String(error),
          'version_mismatch',
          { cause: error },
        );
      }
      throw error;
    }
  }
  // 测试兼容回退（没有 casWriteProjection 的旧 fake）：重读当前版本，仍匹配才写；不匹配抛 CAS 冲突。
  const rows = await tx.findBeliefProjections({
    where: { projectionKey: args.projectionKey, userId: args.create.userId, scope: 'beliefs' },
  });
  const current = rows.find((row) => String(row.projectionKey) === args.projectionKey);
  if (current && Number(current.version ?? 1) !== args.expectedVersion) {
    throw new BeliefProjectionCasConflictError(
      `beliefs 投影 CAS 冲突（测试兼容回退）：期望 version=${args.expectedVersion}，实际 version=${String(current.version)}`,
      'version_mismatch',
    );
  }
  try {
    await tx.writeProjection({
      where: { projectionKey: args.projectionKey, version: args.expectedVersion },
      create: args.create,
      update: args.update,
    });
  } catch (error) {
    // 回退路径若在「复核后、写入前」仍被并发推进（真实 Prisma 会 P2025；并发创建会 P2002），同样按 CAS 冲突重试
    if (isPrismaUniqueConstraintError(error) || isPrismaRecordNotFoundError(error)) {
      throw new BeliefProjectionCasConflictError(
        error instanceof Error ? error.message : String(error),
        'version_mismatch',
        { cause: error },
      );
    }
    throw error;
  }
}

/**
 * 事务执行 + beliefs 投影 CAS 冲突重试：CAS 未命中说明读到的 version 已被并发方推进，
 * 交互式事务整体回滚（无数据改动）；重新执行会重新读取最新 beliefs 并重放本次 merge/drop。
 * 重试耗尽或非 CAS 错误照旧上抛（由调用方返回 error、留在待办，不静默覆盖）。
 */
async function runTxWithBeliefCasRetry<T>(
  host: ConsolidationApplyHost,
  context: Record<string, unknown>,
  work: (tx: ConsolidationTx) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await host.txRunner()(work);
    } catch (error) {
      if (!isBeliefProjectionCasConflict(error) || attempt >= BELIEF_PROJECTION_CAS_MAX_ATTEMPTS) throw error;
      logger.warn('[profile-concept-consolidate] beliefs 投影 version CAS 未命中，事务回滚后重试', {
        ...context,
        attempt,
        maxAttempts: BELIEF_PROJECTION_CAS_MAX_ATTEMPTS,
      });
    }
  }
}

export async function applyKeyMergeImpl(this: unknown, 
    userId: string,
    fromKeyRaw: string,
    toKeyRaw: string,
    options: { source?: string } = {},
  ): Promise<{ status: 'applied' | 'already_applied' | 'no_rows' | 'from_key_absent' | 'invalid' | 'error'; applied: boolean; mergeId?: string; error?: string }> {
    const host = this as ConsolidationApplyHost;
    const fromKey = String(fromKeyRaw || '').trim();
    const toKey = String(toKeyRaw || '').trim();
    if (!fromKey || !toKey || fromKey === toKey) {
      return { status: 'invalid', applied: false };
    }
    const eventId = ConceptConsolidatorService.keyMergeEventId(userId, fromKey, toKey);
    const evidenceKey = `${MERGE_RECORD_EVIDENCE_KEY}:${toKey}`;
    try {
      const result = await runTxWithBeliefCasRetry(host, { userId, fromKey, toKey }, async (tx: ConsolidationTx) => {
        // ① 执行前快照：memory_traces 双行整行（回滚凭据），随后迁移
        const rows = await tx.findTraces({ where: { userId, conceptKey: { in: [fromKey, toKey] } } });
        const fromRow = rows.find((row) => String(row.conceptKey) === fromKey);
        const toRow = rows.find((row) => String(row.conceptKey) === toKey);
        // D4-02：先取仍指向 fromKey 的延迟保持探针（payload.conceptKey 旧键）——
        // 归并后旧键作答会复活 memory_traces，因此迁移面必须包含它们（并进幂等闸）。
        const matchedRetentionProbes = await findRetentionProbesByConceptKey(tx, userId, fromKey);

        // ② 重放检测（幂等闸）：同一对已有**仍生效**（未 rolledBackAt）的凭据且 fromKey 行已不在
        //    → 直接返回已执行（忠实重放：合并后 fromKey 行必然已并掉）。
        //    两类例外**允许重走迁移并覆写凭据**（否则回滚后重新 apply 被永久阻断、残余永久挡 LLM）：
        //    a) 凭据已标记 rolledBackAt——回滚已把数据还原，残余真实存在，重新 apply 是正当出口；
        //    b) 凭据仍在但 fromKey 行复现——数据在凭据之外被还原的失配态，放行自愈
        //       （忠实重放绝不会带着 fromRow 走到迁移，幂等不受影响）。
        const existing = await tx.findEvidenceCredential({
          where: { eventId_evidenceKey: { eventId, evidenceKey } },
          select: { id: true, payload: true },
        });
        const existingRecord = existing?.payload ? parseMergeRecord(existing.payload as string | null | undefined) : null;
        const credentialLive = !!existingRecord && !existingRecord.rolledBackAt;
        if (existing && credentialLive && !fromRow && matchedRetentionProbes.length === 0) {
          return { status: 'already_applied' as const, applied: false, mergeId: existingRecord!.mergeId };
        }
        if (!fromRow && !toRow && matchedRetentionProbes.length === 0) {
          return { status: 'no_rows' as const, applied: false };
        }

        const appliedAt = new Date().toISOString();
        let winnerId = '';
        let winnerBefore: TraceRow | null = null;
        let deletedRows: TraceRow[] = [];
        let mergedFields: TraceRow = {};

        if (fromRow && toRow) {
          mergedFields = buildKeyMergeFields(fromRow, toRow, toKey);
          winnerId = String(toRow.id);
          winnerBefore = { ...toRow };
          deletedRows = [{ ...fromRow }];
          await tx.updateTrace({ where: { id: winnerId }, data: mergedFields });
          await tx.deleteTraces({ where: { id: { in: [String(fromRow.id)] } } });
        } else if (fromRow) {
          // 仅 fromKey 有行：原行改名（不删行，保留该行全部历史）
          mergedFields = { conceptKey: toKey };
          winnerId = String(fromRow.id);
          winnerBefore = { ...fromRow };
          await tx.updateTrace({ where: { id: winnerId }, data: mergedFields });
        } else if (matchedRetentionProbes.length === 0) {
          // 仅 toKey 有行：fromKey 行此前已被并掉，且没有旧键探针，无事可迁移（不留凭据）
          return { status: 'from_key_absent' as const, applied: false };
        }
        // else：仅 toKey 有行、但仍有指向 fromKey 的探针 → 只迁移探针并留凭据（无 trace 改动）。

        // ③ 证据改指（learner_evidence 的 review:result: family——唯一含概念键的 evidenceKey 族）：
        //    保留双方、不删任何证据行；同 eventId 已有 toKey 行 → 该行跳过（唯一约束，toKey 行已代表该事件）
        const touchedEvidence: Array<{ id: string; previousEvidenceKey: string; previousPayload: string | null }> = [];
        const evidenceFrom = await tx.findEvidence({
          where: { userId, evidenceKey: `review:result:${fromKey}` },
          select: { id: true, eventId: true, evidenceKey: true, payload: true },
        });
        if (evidenceFrom.length > 0) {
          const targetRows = await tx.findEvidence({
            where: { userId, evidenceKey: `review:result:${toKey}` },
            select: { eventId: true },
          });
          const takenEvents = new Set(targetRows.map((row) => String(row.eventId)));
          for (const row of evidenceFrom) {
            if (takenEvents.has(String(row.eventId))) continue;
            // 先快照后写入：回滚凭据必须记录改指**前**的 evidenceKey/payload
            const previousEvidenceKey = String(row.evidenceKey);
            const previousPayload: string | null = (row.payload as string | null) ?? null;
            let nextPayload: string | null = previousPayload;
            try {
              const parsedPayload = JSON.parse(String(row.payload ?? '{}')) as unknown;
              if (parsedPayload && typeof parsedPayload === 'object') {
                const parsedRecord = asRecord(parsedPayload);
                if (parsedRecord.conceptKey === fromKey) {
                  parsedRecord.conceptKey = toKey;
                  nextPayload = JSON.stringify(parsedRecord);
                }
              }
            } catch {
              // payload 不可解析：只归 evidenceKey，payload 原样保留
            }
            touchedEvidence.push({ id: String(row.id), previousEvidenceKey, previousPayload });
            await tx.updateEvidence({
              where: { id: String(row.id) },
              data: { evidenceKey: `review:result:${toKey}`, ...(nextPayload !== null ? { payload: nextPayload } : {}) },
            });
          }
        }

        // ④ 误解台账：无冲突行改指（conceptId 显式落到目标行的 canonical，缺则置 null 待重解析）；
        //    同 hypothesisHash 冲突行并入目标行（次数累加/边界时间/更重状态/更高置信）后删除
        const toConceptId = ((toRow?.conceptId ?? fromRow?.conceptId) as string | null | undefined) ?? null;
        const fromMisconceptions = await tx.findMisconceptionRows({ where: { userId, conceptKey: fromKey } });
        const toMisconceptions = await tx.findMisconceptionRows({ where: { userId, conceptKey: toKey } });
        const toByHash = new Map(toMisconceptions.map((row) => [String(row.hypothesisHash), row]));
        const misconceptionMerges: Array<{ targetId: string; fromRowId: string; previous: Record<string, unknown>; deletedRow: TraceRow }> = [];
        const directRepointIds: string[] = [];
        for (const row of fromMisconceptions) {
          const target = toByHash.get(String(row.hypothesisHash));
          if (!target) {
            directRepointIds.push(String(row.id));
            continue;
          }
          // 先快照后写入：回滚凭据必须记录并入**前**的目标行字段与被删行整行
          const previous = {
            occurrenceCount: target.occurrenceCount,
            firstSeenAt: target.firstSeenAt,
            lastSeenAt: target.lastSeenAt,
            status: target.status,
            confidence: target.confidence,
          };
          const deletedRow: TraceRow = { ...row };
          await tx.updateMisconceptionMany({
            where: { id: String(target.id) },
            data: {
              occurrenceCount: { increment: Number(row.occurrenceCount || 0) },
              firstSeenAt: minDateOf([row.firstSeenAt, target.firstSeenAt]) ?? target.firstSeenAt,
              lastSeenAt: maxDateOf([row.lastSeenAt, target.lastSeenAt]) ?? target.lastSeenAt,
              // 任一条仍活跃就保持活跃：并入重复行不能把误解顺手结案（见 mergeMisconceptionStatuses）
              status: mergeMisconceptionStatuses(row.status, target.status),
              confidence: Math.max(Number(row.confidence || 0), Number(target.confidence || 0)),
            },
          });
          await tx.deleteMisconceptionRows({ where: { id: String(row.id) } });
          misconceptionMerges.push({
            targetId: String(target.id),
            fromRowId: String(row.id),
            previous,
            deletedRow,
          });
        }
        if (directRepointIds.length > 0) {
          await tx.updateMisconceptionMany({
            where: { id: { in: directRepointIds } },
            data: { conceptKey: toKey, conceptId: toConceptId },
          });
        }

        // ⑤ 信念投影（scope='beliefs'）：beliefs[fromKey] 并入 beliefs[toKey]（观测数加权）后移除 fromKey 条目
        const beliefEdits: Array<{ projectionKey: string; previousRow: Record<string, unknown> }> = [];
        const beliefRows = await tx.findBeliefProjections({ where: { userId, scope: 'beliefs' } });
        for (const row of beliefRows) {
          let payload: unknown;
          try { payload = JSON.parse(String(row.payload || '{}')); } catch { continue; }
          const payloadRecord = asRecord(payload);
          const beliefsValue = payloadRecord.beliefs;
          if (!beliefsValue || typeof beliefsValue !== 'object') continue;
          const beliefs = asRecord(beliefsValue);
          if (!beliefs[fromKey]) continue;
          beliefEdits.push({ projectionKey: String(row.projectionKey), previousRow: { ...row } });
          const fromEntry = beliefs[fromKey];
          beliefs[toKey] = beliefs[toKey] ? mergeBeliefEntries(fromEntry, beliefs[toKey]) : fromEntry;
          delete beliefs[fromKey];
          payloadRecord.beliefs = beliefs;
          // C5：乐观锁 CAS——仅在库中 version 仍等于读到的 row.version 时更新；
          // version 已被并发方推进 → 抛 CAS 冲突 → 整事务回滚重试（重读最新 beliefs 重放合并），绝不静默覆盖。
          const nextPayload = JSON.stringify(payload);
          await writeBeliefProjectionCas(tx, {
            projectionKey: String(row.projectionKey),
            expectedVersion: Number(row.version ?? 1),
            create: {
              id: String(row.id),
              projectionKey: String(row.projectionKey),
              userId,
              scope: String(row.scope ?? 'beliefs'),
              pathId: (row.pathId as string | null) ?? null,
              version: Number(row.version || 1),
              payload: nextPayload,
              generatedAt: new Date(),
            },
            update: { payload: nextPayload, version: { increment: 1 }, generatedAt: new Date() },
          });
        }

        // ⑤b 延迟保持探针（D4-02）：payload.conceptKey 旧键 → 新键（projectionKey/probeId 保留历史值作幂等键），
        // 回滚凭据记录整行快照。不迁移的话，24–72h 后旧键作答会重建已并入 toKey 的 memory_traces，
        // 并把 review:result 证据重新分裂成旧键/新键两族。
        const retentionProbeEdits: RetentionProbeEdit[] = [];
        for (const { row, payload } of matchedRetentionProbes) {
          retentionProbeEdits.push(toRetentionProbeEdit(row));
          await writeRetentionProbePayload(tx, userId, row, { ...payload, conceptKey: toKey });
        }

        // ⑥ 按次凭据（防重放闸）+ 审计快照（mode=apply）——与迁移同事务，要么全成要么全不动。
        //    重执行场景（回滚后重 apply / 失配自愈）：凭据行保留（eventId/evidenceKey/id 不变），覆写 payload
        //    （rolledBackAt 随新凭据归零，重新可回滚）。
        const credential = {
          mergeId: eventId,
          kind: 'key-merge',
          canonical: toKey,
          aliases: [fromKey],
          winnerId,
          mergedFields,
          winnerBefore,
          deletedRows,
          // 回滚凭据（引擎扩展，parseMergeRecord 挂 extras）：证据改指 / 误解并入 / 信念投影改写的还原点
          touchedEvidence,
          misconceptionMerges,
          beliefEdits,
          retentionProbeEdits,
          userId,
          source: options.source ?? 'apply-engine',
          appliedAt,
          rolledBackAt: null,
        };
        if (existing) {
          await tx.updateEvidence({
            where: { id: String(existing.id) },
            data: { payload: JSON.stringify(credential), occurredAt: new Date(appliedAt) },
          });
        } else {
          await tx.createEvidence({
            data: {
              id: `ev_${eventId}`,
              eventId,
              evidenceKey,
              userId,
              pathId: null,
              taskId: null,
              evidenceType: KEY_MERGE_EVIDENCE_TYPE,
              payload: JSON.stringify(credential),
              confidence: 1,
              occurredAt: new Date(appliedAt),
            },
          });
        }
        await host.appendAppliedToAuditIn(tx, userId, (audit: ConceptConsolidationAudit) => ({
          ...audit,
          mode: 'apply',
          generatedAt: appliedAt,
          appliedMerges: [{
            mergeId: eventId,
            canonical: toKey,
            aliases: [fromKey],
            winnerId,
            mergedFields,
            winnerBefore,
            deletedRows,
            appliedAt,
            rolledBackAt: null,
          }, ...audit.appliedMerges].slice(0, 100),
          stats: { ...audit.stats, applied: (audit.stats?.applied ?? 0) + 1 },
        }));
        return { status: 'applied' as const, applied: true, mergeId: eventId };
      });

      // ⑦ 事务提交后 best-effort：登记别名（fromKey → toKey 的 canonical 身份），防同名文本立即再碎片化。
      //    失败不回滚合并（数据已收敛）；即便再碎片化，预闸门会在下次 observe 时确定性兜住。
      if (result.status === 'applied') {
        try {
          const resolved = await host.deps.resolveConcept(userId, toKey, { createIfMissing: true });
          if (resolved) {
            await host.deps.registerAlias({ userId, conceptId: resolved.conceptId, aliasRaw: fromKey, source: 'consolidator' });
          }
        } catch (aliasError) {
          logger.warn('[profile-concept-consolidate] 合并后别名登记失败（合并不回滚）', {
            userId, fromKey, toKey,
            error: aliasError instanceof Error ? aliasError.message : String(aliasError),
          });
        }
      }
      return result;
    } catch (error) {
      // beliefs 投影 CAS 重试耗尽（version 被并发方持续推进）：事务已整体回滚，未覆盖并发写入。
      // 先核实是否并发方已提交同一归并（重放）；否则按失败返回，建议留在待办。
      if (isBeliefProjectionCasConflict(error)) {
        const replayed = await confirmConcurrentReplay.call(this, async (tx: ConsolidationTx) => {
          const committed = await tx.findEvidenceCredential({
            where: { eventId_evidenceKey: { eventId, evidenceKey } },
            select: { id: true, payload: true },
          });
          const record = committed?.payload ? parseMergeRecord(committed.payload as string | null | undefined) : null;
          if (!record || record.rolledBackAt) return false;
          const rows = await tx.findTraces({ where: { userId, conceptKey: { in: [fromKey, toKey] } } });
          const probes = await findRetentionProbesByConceptKey(tx, userId, fromKey);
          return !rows.some((row) => String(row.conceptKey) === fromKey) && probes.length === 0;
        });
        if (replayed) return { status: 'already_applied', applied: false, mergeId: eventId };
        const message = error instanceof Error ? error.message : String(error);
        logger.warn('[profile-concept-consolidate] beliefs 投影 version CAS 重试耗尽，按失败处理（事务已回滚，未覆盖并发写入）', {
          userId, fromKey, toKey,
          attempts: BELIEF_PROJECTION_CAS_MAX_ATTEMPTS,
          error: message,
        });
        return { status: 'error', applied: false, error: message };
      }
      // 并发重放：凭据唯一约束冲突 → 事务整体回滚 → 核实后按已执行返回
      if (ConceptConsolidatorService.isUniqueViolation(error)) {
        const replayed = await confirmConcurrentReplay.call(this, async (tx: ConsolidationTx) => {
          const committed = await tx.findEvidenceCredential({
            where: { eventId_evidenceKey: { eventId, evidenceKey } },
            select: { id: true, payload: true },
          });
          const record = committed?.payload ? parseMergeRecord(committed.payload as string | null | undefined) : null;
          if (!record || record.rolledBackAt) return false;
          const rows = await tx.findTraces({ where: { userId, conceptKey: { in: [fromKey, toKey] } } });
          const probes = await findRetentionProbesByConceptKey(tx, userId, fromKey);
          return !rows.some((row) => String(row.conceptKey) === fromKey) && probes.length === 0;
        });
        if (replayed) return { status: 'already_applied', applied: false, mergeId: eventId };
        const cause = reportUnverifiedUniqueViolation(error, { userId, fromKey, toKey });
        return { status: 'error', applied: false, error: cause };
      }
      logger.warn('[profile-concept-consolidate] key 级归并执行失败（事务回滚，未改动数据）', {
        userId, fromKey, toKey,
        error: error instanceof Error ? error.message : String(error),
      });
      return { status: 'error', applied: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * key 级散键清理（outlet B）：该键不再该是独立概念（dropCandidates 被人审确认）。
   * 事务内：memory_traces 行删除（整行快照入凭据）→ misconception_ledger 行删除（整行快照）
   * → beliefs 条目移除 → concept:drop:applied 凭据（evidenceKey 带该键）→ 审计 appliedDrops。
   * **learner_evidence 证据行保留**——复习观测真实发生过，不因概念清理而灭失。
   * 幂等：eventId=(userId,key) 确定性哈希，重复 drop 直接返回 already_applied。
   */
export async function applyKeyDropImpl(this: unknown, 
    userId: string,
    keyRaw: string,
    options: { reason?: string } = {},
  ): Promise<{ status: 'applied' | 'already_applied' | 'no_rows' | 'invalid' | 'error'; applied: boolean; dropId?: string; error?: string }> {
    const host = this as ConsolidationApplyHost;
    const key = String(keyRaw || '').trim();
    if (!key) return { status: 'invalid', applied: false };
    const eventId = ConceptConsolidatorService.keyDropEventId(userId, key);
    const evidenceKey = `concept-drop:${key}`;
    try {
      return await runTxWithBeliefCasRetry(host, { userId, conceptKey: key }, async (tx: ConsolidationTx) => {
        const appliedAt = new Date().toISOString();
        const traceRows = await tx.findTraces({ where: { userId, conceptKey: key } });
        const misconRows = await tx.findMisconceptionRows({ where: { userId, conceptKey: key } });
        // D4-02：匹配的 pending 探针若不处理，24–72h 后作答会重建被 drop 的 memory_traces；
        // 纳入幂等闸与清理面（置 expired，不删行，保留回滚还原点）。
        const matchedPendingProbes = (await findRetentionProbesByConceptKey(tx, userId, key))
          .filter(({ payload }) => payload.status === 'pending');
        // 幂等闸：仍生效凭据且行已清空 → 已执行（忠实重放）。两类例外允许重走清理并覆写凭据：
        // a) 凭据已 rolledBackAt（回滚已把行重建，残余真实存在，重新 drop 是正当出口）；
        // b) 凭据仍在但行复现（失配态自愈；忠实重放行必然已清空）。
        const existing = await tx.findEvidenceCredential({
          where: { eventId_evidenceKey: { eventId, evidenceKey } },
          select: { id: true, payload: true },
        });
        const existingRecord = existing?.payload ? parseMergeRecord(existing.payload as string | null | undefined) : null;
        const credentialLive = !!existingRecord && !existingRecord.rolledBackAt;
        if (existing && credentialLive && traceRows.length === 0 && misconRows.length === 0
          && matchedPendingProbes.length === 0) {
          return { status: 'already_applied' as const, applied: false, dropId: eventId };
        }
        if (traceRows.length === 0 && misconRows.length === 0 && matchedPendingProbes.length === 0) {
          return { status: 'no_rows' as const, applied: false };
        }

        const traceIds = traceRows.map((row) => String(row.id));
        if (traceIds.length > 0) await tx.deleteTraces({ where: { id: { in: traceIds } } });
        const misconIds = misconRows.map((row) => String(row.id));
        if (misconIds.length > 0) await tx.deleteMisconceptionRows({ where: { id: { in: misconIds } } });

        // 信念条目移除（整行快照入凭据，供回滚还原）
        const beliefEdits: Array<{ projectionKey: string; previousRow: Record<string, unknown> }> = [];
        const beliefRows = await tx.findBeliefProjections({ where: { userId, scope: 'beliefs' } });
        for (const row of beliefRows) {
          let payload: unknown;
          try { payload = JSON.parse(String(row.payload || '{}')); } catch { continue; }
          const payloadRecord = asRecord(payload);
          const beliefsValue = payloadRecord.beliefs;
          if (!beliefsValue || typeof beliefsValue !== 'object') continue;
          const beliefs = asRecord(beliefsValue);
          if (!beliefs[key]) continue;
          beliefEdits.push({ projectionKey: String(row.projectionKey), previousRow: { ...row } });
          delete beliefs[key];
          payloadRecord.beliefs = beliefs;
          // C5：乐观锁 CAS——仅在库中 version 仍等于读到的 row.version 时更新；
          // version 已被并发方推进 → 抛 CAS 冲突 → 整事务回滚重试（重读最新 beliefs 重放删除），绝不静默覆盖。
          const nextPayload = JSON.stringify(payload);
          await writeBeliefProjectionCas(tx, {
            projectionKey: String(row.projectionKey),
            expectedVersion: Number(row.version ?? 1),
            create: {
              id: String(row.id),
              projectionKey: String(row.projectionKey),
              userId,
              scope: String(row.scope ?? 'beliefs'),
              pathId: (row.pathId as string | null) ?? null,
              version: Number(row.version || 1),
              payload: nextPayload,
              generatedAt: new Date(),
            },
            update: { payload: nextPayload, version: { increment: 1 }, generatedAt: new Date() },
          });
        }

        // ⑤b 延迟保持探针（D4-02）：匹配的 pending 探针置 expired（作答入口只认 pending，
        // 旧键无法再经探针作答复活）；整行快照入凭据以便回滚还原。
        const retentionProbeEdits: RetentionProbeEdit[] = [];
        for (const { row, payload } of matchedPendingProbes) {
          retentionProbeEdits.push(toRetentionProbeEdit(row));
          await writeRetentionProbePayload(tx, userId, row, {
            ...payload,
            status: 'expired',
            updatedAt: appliedAt,
          });
        }

        // 凭据兼容 parseMergeRecord（mergeId+canonical+deletedRows）→ 回滚路径与 merge 凭据统一
        const credential = {
          mergeId: eventId,
          kind: 'drop',
          canonical: key,
          conceptKey: key,
          aliases: [] as string[],
          winnerId: '',
          mergedFields: {},
          winnerBefore: null,
          deletedRows: traceRows,
          deletedMisconceptions: misconRows,
          beliefEdits,
          retentionProbeEdits,
          reason: options.reason ?? '',
          userId,
          appliedAt,
          rolledBackAt: null,
        };
        if (existing) {
          // 重执行（回滚后重 drop / 失配自愈）：凭据行保留，覆写 payload（rolledBackAt 归零）
          await tx.updateEvidence({
            where: { id: String(existing.id) },
            data: { payload: JSON.stringify(credential), occurredAt: new Date(appliedAt) },
          });
        } else {
          await tx.createEvidence({
            data: {
              id: `evd_${eventId}`,
              eventId,
              evidenceKey,
              userId,
              pathId: null,
              taskId: null,
              evidenceType: KEY_DROP_EVIDENCE_TYPE,
              payload: JSON.stringify(credential),
              confidence: 1,
              occurredAt: new Date(appliedAt),
            },
          });
        }
        await host.appendAppliedToAuditIn(tx, userId, (audit: ConceptConsolidationAudit) => ({
          ...audit,
          mode: 'apply',
          generatedAt: appliedAt,
          appliedDrops: [{
            dropId: eventId,
            canonical: key,
            conceptKey: key,
            reason: options.reason ?? '',
            deletedRows: traceRows as Array<Record<string, unknown>>,
            deletedMisconceptions: misconRows as Array<Record<string, unknown>>,
            beliefEdits,
            retentionProbeEdits,
            appliedAt,
            rolledBackAt: null,
          }, ...(audit.appliedDrops ?? [])].slice(0, 100),
          stats: { ...audit.stats, dropped: (audit.stats?.dropped ?? 0) + 1 },
        }));
        return { status: 'applied' as const, applied: true, dropId: eventId };
      });
    } catch (error) {
      // beliefs 投影 CAS 重试耗尽（version 被并发方持续推进）：事务已整体回滚，未覆盖并发写入。
      // 先核实是否并发方已提交同一清理（重放）；否则按失败返回，建议留在待办。
      if (isBeliefProjectionCasConflict(error)) {
        const replayed = await confirmConcurrentReplay.call(this, async (tx: ConsolidationTx) => {
          const committed = await tx.findEvidenceCredential({
            where: { eventId_evidenceKey: { eventId, evidenceKey } },
            select: { id: true, payload: true },
          });
          const record = committed?.payload ? parseMergeRecord(committed.payload as string | null | undefined) : null;
          if (!record || record.rolledBackAt) return false;
          const [remainingTraces, remainingMisconceptions] = await Promise.all([
            tx.findTraces({ where: { userId, conceptKey: key } }),
            tx.findMisconceptionRows({ where: { userId, conceptKey: key } }),
          ]);
          const remainingPendingProbes = (await findRetentionProbesByConceptKey(tx, userId, key))
            .filter(({ payload }) => payload.status === 'pending');
          return remainingTraces.length === 0 && remainingMisconceptions.length === 0
            && remainingPendingProbes.length === 0;
        });
        if (replayed) return { status: 'already_applied', applied: false, dropId: eventId };
        const message = error instanceof Error ? error.message : String(error);
        logger.warn('[profile-concept-consolidate] beliefs 投影 version CAS 重试耗尽，按失败处理（事务已回滚，未覆盖并发写入）', {
          userId, conceptKey: key,
          attempts: BELIEF_PROJECTION_CAS_MAX_ATTEMPTS,
          error: message,
        });
        return { status: 'error', applied: false, error: message };
      }
      // 并发重放：凭据唯一约束冲突 → 事务整体回滚 → 核实后按已执行返回
      if (ConceptConsolidatorService.isUniqueViolation(error)) {
        const replayed = await confirmConcurrentReplay.call(this, async (tx: ConsolidationTx) => {
          const committed = await tx.findEvidenceCredential({
            where: { eventId_evidenceKey: { eventId, evidenceKey } },
            select: { id: true, payload: true },
          });
          const record = committed?.payload ? parseMergeRecord(committed.payload as string | null | undefined) : null;
          if (!record || record.rolledBackAt) return false;
          const [remainingTraces, remainingMisconceptions] = await Promise.all([
            tx.findTraces({ where: { userId, conceptKey: key } }),
            tx.findMisconceptionRows({ where: { userId, conceptKey: key } }),
          ]);
          const remainingPendingProbes = (await findRetentionProbesByConceptKey(tx, userId, key))
            .filter(({ payload }) => payload.status === 'pending');
          return remainingTraces.length === 0 && remainingMisconceptions.length === 0
            && remainingPendingProbes.length === 0;
        });
        if (replayed) return { status: 'already_applied', applied: false, dropId: eventId };
        const cause = reportUnverifiedUniqueViolation(error, { userId, conceptKey: key });
        return { status: 'error', applied: false, error: cause };
      }
      logger.warn('[profile-concept-consolidate] 散键清理执行失败（事务回滚，未改动数据）', {
        userId, conceptKey: key,
        error: error instanceof Error ? error.message : String(error),
      });
      return { status: 'error', applied: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * 人审确认执行（outlet C：POST apply 的服务端落点，批量）。
   * 纪律与 applyProposals 一致：只执行审计里真实存在的建议（名单由前端勾选，服务端再校验一次）——
   * proposals 按 canonical 匹配（逐别名成对归并）、ambiguous 按 (a,b) 同形匹配（b 并入 a）、
   * dropCandidates 按 conceptKey 匹配。名单之外的项一律 skipped，绝不顺手动其它数据。
   */
export async function applyConfirmedImpl(this: unknown, 
    userId: string,
    items: { canonicals?: string[]; ambiguous?: Array<{ a: string; b: string }>; drops?: string[] } = {},
  ): Promise<{
    applied: number;
    skipped: string[];
    merges: Array<{ fromKey: string; toKey: string; status: string; applied: boolean }>;
    drops: Array<{ conceptKey: string; status: string; applied: boolean }>;
    audit: ConceptConsolidationAudit | null;
  }> {
    const host = this as ConsolidationApplyHost;
    const audit: ConceptConsolidationAudit | null = await host.getAudit(userId);
    const skipped: string[] = [];
    const pairs: Array<{ fromKey: string; toKey: string }> = [];
    const dropKeys: Array<{ conceptKey: string; reason: string }> = [];

    for (const canonical of (items.canonicals ?? []).map((item) => String(item || '').trim()).filter(Boolean)) {
      const proposal = (audit?.proposals ?? []).find((item) => item.canonical === canonical);
      if (!proposal) {
        skipped.push(canonical);
        continue;
      }
      for (const alias of proposal.aliases) pairs.push({ fromKey: alias, toKey: proposal.canonical });
    }
    for (const pair of (items.ambiguous ?? [])
      .map((item) => ({ a: String(item?.a || '').trim(), b: String(item?.b || '').trim() }))
      .filter((item) => item.a && item.b)) {
      const match = (audit?.ambiguous ?? []).find((item) =>
        conceptFormKey(item.a) === conceptFormKey(pair.a) && conceptFormKey(item.b) === conceptFormKey(pair.b));
      if (!match) {
        skipped.push(`${pair.b} → ${pair.a}`);
        continue;
      }
      // ambiguous 语义：a 是更规范的写法（目标键），b 并入 a
      pairs.push({ fromKey: pair.b, toKey: pair.a });
    }
    for (const key of (items.drops ?? []).map((item) => String(item || '').trim()).filter(Boolean)) {
      const match = (audit?.dropCandidates ?? []).find((item) => item.conceptKey === key);
      if (!match) {
        skipped.push(key);
        continue;
      }
      dropKeys.push({ conceptKey: key, reason: match.reason });
    }

    const merges: Array<{ fromKey: string; toKey: string; status: string; applied: boolean }> = [];
    const drops: Array<{ conceptKey: string; status: string; applied: boolean }> = [];
    const terminal = new Set(['applied', 'already_applied', 'from_key_absent', 'no_rows']);
    let applied = 0;
    for (const pair of pairs) {
      const result = await host.applyKeyMerge(userId, pair.fromKey, pair.toKey, { source: 'admin-confirm' });
      merges.push({ ...pair, status: result.status, applied: result.applied });
      if (result.applied) applied += 1;
    }
    for (const drop of dropKeys) {
      const result = await host.applyKeyDrop(userId, drop.conceptKey, { reason: drop.reason });
      drops.push({ conceptKey: drop.conceptKey, status: result.status, applied: result.applied });
      if (result.applied) applied += 1;
    }

    // 从待办清单移除已到终态的建议/对/散键（部分完成的建议只移除完成的别名）
    const latest: ConceptConsolidationAudit | null = await host.getAudit(userId);
    if (latest && (merges.length > 0 || drops.length > 0)) {
      const donePairs = new Set(merges.filter((item) => terminal.has(item.status)).map((item) => `${item.fromKey}\u0001${item.toKey}`));
      const doneDrops = new Set(drops.filter((item) => terminal.has(item.status)).map((item) => item.conceptKey));
      const proposals = latest.proposals
        .map((proposal) => ({
          ...proposal,
          aliases: proposal.aliases.filter((alias) => !donePairs.has(`${alias}\u0001${proposal.canonical}`)),
        }))
        .filter((proposal) => proposal.aliases.length > 0);
      const ambiguous = latest.ambiguous.filter((item) =>
        !donePairs.has(`${item.b}\u0001${item.a}`));
      const dropCandidates = latest.dropCandidates.filter((item) => !doneDrops.has(item.conceptKey));
      const next: ConceptConsolidationAudit = { ...latest, generatedAt: new Date().toISOString(), proposals, ambiguous, dropCandidates };
      await host.writeAudit(userId, next);
      return { applied, skipped, merges, drops, audit: next };
    }
    return { applied, skipped, merges, drops, audit: latest };
  }

  /**
   * 人审驳回（outlet C：POST reject 的服务端落点）。
   * 驳回 = 留痕（audit.rejected）+ 移出待办 + 下轮 observe 不再重复建议
   * （validateConsolidation 的 rejectedCanonicals / rejectedDrops 抑制）。
   */
