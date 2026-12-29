import type { Prisma } from '@prisma/client';
import { logger } from '../../utils/logger';
import { recordDegradation, degradationCause } from '../../skills/degradation-telemetry';
import { normalizeConceptKey } from '../memory/memory-trace.service';
import { conceptRegistryService } from './concept-registry.service';
import {
  ALIAS_RECORD_EVIDENCE_KEY,
  ALIAS_RECORD_EVIDENCE_TYPE,
  buildAliasMergeId,
  buildMergeId,
  CONSOLIDATION_AUDIT_PROJECTION_SCOPE,
  consolidationAuditKey,
  KEY_DROP_EVIDENCE_TYPE,
  KEY_MERGE_EVIDENCE_TYPE,
  MAX_ALIAS_ROLLBACK_ROWS,
  MERGE_RECORD_EVIDENCE_KEY,
  MERGE_RECORD_EVIDENCE_TYPE,
  parseMergeRecord,
  type AppliedConceptAliasMerge,
  type AppliedConceptMerge,
  type AppliedKeyDrop,
  type ConceptCandidate,
  type ConceptConsolidationAudit,
  type ConceptMergeProposal,
  type RejectedConsolidationItem,
} from './concept-consolidator.types';
import {
  classifyProposals,
  conceptFormKey,
  findSameFormGroups,
  pickDeterministicWinner,
  planMerge,
  type ProposalTrack,
  type TraceRow,
} from './concept-consolidator.rules';
import { isJobAbortedOrError, throwIfJobAborted } from '../../core/job-abort';


type ConsolidationRow = Record<string, unknown>;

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
  readAudit: (projectionKey: string) => Promise<{ payload: string } | null>;
  writeAudit: (args: Record<string, unknown>) => Promise<unknown>;
  /** 幂等凭据：先查（重放检测）后 create（@@unique([eventId, evidenceKey]) 兜并发） */
  findEvidenceCredential: (args: Record<string, unknown>) => Promise<ConsolidationRow | null>;
  createEvidence: (args: Record<string, unknown>) => Promise<unknown>;
}

export type RunTransaction = <T>(work: (tx: ConsolidationTx) => Promise<T>) => Promise<T>;

/** 把 prisma 交互式事务 client 绑定成 ConsolidationTx（缺省实现） */
function consolidationTxFrom(client: Prisma.TransactionClient): ConsolidationTx {
  return {
    findTraces: (args) => client.memory_traces.findMany(args as Prisma.memory_tracesFindManyArgs),
    updateTrace: (args) => client.memory_traces.update(args as Prisma.memory_tracesUpdateArgs),
    deleteTraces: (args) => client.memory_traces.deleteMany(args as Prisma.memory_tracesDeleteManyArgs),
    findEvidence: (args) => client.learner_evidence.findMany(args as Prisma.learner_evidenceFindManyArgs),
    updateEvidence: (args) => client.learner_evidence.update(args as Prisma.learner_evidenceUpdateArgs),
    findMisconceptionRows: (args) => client.misconception_ledger.findMany(args as Prisma.misconception_ledgerFindManyArgs),
    updateMisconceptionMany: (args) => client.misconception_ledger.updateMany(args as Prisma.misconception_ledgerUpdateManyArgs),
    deleteMisconceptionRows: (args) => client.misconception_ledger.deleteMany(args as Prisma.misconception_ledgerDeleteManyArgs),
    findBeliefProjections: (args) => client.learner_projections.findMany(args as Prisma.learner_projectionsFindManyArgs),
    findRetentionProbes: (args) => client.learner_projections.findMany(args as Prisma.learner_projectionsFindManyArgs),
    writeProjection: (args) => client.learner_projections.upsert(args as Prisma.learner_projectionsUpsertArgs),
    readAudit: (projectionKey) => client.learner_projections.findUnique({ where: { projectionKey }, select: { payload: true } }),
    writeAudit: (args) => client.learner_projections.upsert(args as Prisma.learner_projectionsUpsertArgs),
    findEvidenceCredential: (args) => client.learner_evidence.findFirst(args as Prisma.learner_evidenceFindFirstArgs),
    createEvidence: (args) => client.learner_evidence.create(args as Prisma.learner_evidenceCreateArgs),
  };
}

import { defaultDeps, type ConceptConsolidatorDeps } from './ConceptConsolidatorService';

function auditCtx(self: unknown): ConsolidationAuditContext {
  return self as ConsolidationAuditContext;
}

interface ConsolidationAuditContext {
  deps: ConceptConsolidatorDeps;
  getAudit(userId: string): Promise<ConceptConsolidationAudit | null>;
  writeAudit(userId: string, audit: ConceptConsolidationAudit): Promise<void>;
  readAuditForGate(userId: string): Promise<ConceptConsolidationAudit | null>;
  applyKeyMerge(
    userId: string,
    fromKey: string,
    toKey: string,
    options?: { source?: string },
  ): Promise<{ status: string; applied: boolean; error?: string }>;
  readAuditIn(tx: ConsolidationTx, userId: string): Promise<ConceptConsolidationAudit | null>;
  listAppliedMerges(userId: string): Promise<Array<AppliedConceptMerge & { extras?: Record<string, unknown> }>>;
  revertAliasMerge(userId: string, merge: AppliedConceptAliasMerge): Promise<void>;
  revertMerge(merge: AppliedConceptMerge): Promise<void>;
  revertKeyMergeExtras(merge: AppliedConceptMerge & { extras?: Record<string, unknown> }): Promise<void>;
  recordMerge(userId: string, merge: AppliedConceptMerge): Promise<void>;
  recordAliasMerge(userId: string, merge: AppliedConceptAliasMerge): Promise<void>;
  listAliasMerges(userId: string): Promise<AppliedConceptAliasMerge[]>;
}

export async function rejectProposalsImpl(this: unknown, 
    userId: string,
    items: { canonicals?: string[]; ambiguous?: Array<{ a: string; b: string }>; drops?: string[] } = {},
  ): Promise<{ rejected: number; skipped: string[]; audit: ConceptConsolidationAudit | null }> {
    const audit: ConceptConsolidationAudit | null = await auditCtx(this).getAudit(userId);
    const skipped: string[] = [];
    if (!audit) {
      return { rejected: 0, skipped: [
        ...(items.canonicals ?? []), ...(items.drops ?? []),
        ...(items.ambiguous ?? []).map((item) => `${item?.b} → ${item?.a}`),
      ].filter(Boolean), audit: null };
    }
    const rejectedAt = new Date().toISOString();
    const records: RejectedConsolidationItem[] = [];
    for (const canonical of (items.canonicals ?? []).map((item) => String(item || '').trim()).filter(Boolean)) {
      const proposal = audit.proposals.find((item) => item.canonical === canonical);
      if (!proposal) {
        skipped.push(canonical);
        continue;
      }
      records.push({ kind: 'merge-proposal', canonical, aliases: proposal.aliases, rejectedAt });
    }
    for (const pair of (items.ambiguous ?? [])
      .map((item) => ({ a: String(item?.a || '').trim(), b: String(item?.b || '').trim() }))
      .filter((item) => item.a && item.b)) {
      const match = audit.ambiguous.find((item) =>
        conceptFormKey(item.a) === conceptFormKey(pair.a) && conceptFormKey(item.b) === conceptFormKey(pair.b));
      if (!match) {
        skipped.push(`${pair.b} → ${pair.a}`);
        continue;
      }
      records.push({ kind: 'ambiguous-pair', a: match.a, b: match.b, rejectedAt });
    }
    for (const key of (items.drops ?? []).map((item) => String(item || '').trim()).filter(Boolean)) {
      const match = audit.dropCandidates.find((item) => item.conceptKey === key);
      if (!match) {
        skipped.push(key);
        continue;
      }
      records.push({ kind: 'drop', conceptKey: key, reason: match.reason, rejectedAt });
    }
    if (records.length === 0) return { rejected: 0, skipped, audit };

    const next: ConceptConsolidationAudit = {
      ...audit,
      generatedAt: new Date().toISOString(),
      proposals: audit.proposals.filter((proposal) =>
        !records.some((record) => record.kind === 'merge-proposal' && record.canonical === proposal.canonical)),
      ambiguous: audit.ambiguous.filter((item) =>
        !records.some((record) =>
          record.kind === 'ambiguous-pair'
          && conceptFormKey(record.a ?? '') === conceptFormKey(item.a)
          && conceptFormKey(record.b ?? '') === conceptFormKey(item.b))),
      dropCandidates: audit.dropCandidates.filter((item) =>
        !records.some((record) => record.kind === 'drop' && record.conceptKey === item.conceptKey)),
      rejected: [...records, ...(audit.rejected ?? [])].slice(0, 200),
      stats: { ...audit.stats, rejected: (audit.stats?.rejected ?? 0) + records.length },
    };
    await auditCtx(this).writeAudit(userId, next);
    logger.info('[profile-concept-consolidate] 建议已驳回（留痕 + 移出待办）', { userId, rejected: records.length, skipped: skipped.length });
    return { rejected: records.length, skipped, audit: next };
  }

  /** 候选读取（outlet C：GET candidates 的服务端落点；复用现有 proposal 读取，附双档分类） */
export async function listCandidatesImpl(this: unknown, userId: string): Promise<{
    generatedAt: string;
    mode: string;
    proposals: Array<ConceptMergeProposal & { track: ProposalTrack }>;
    ambiguous: Array<{ a: string; b: string; reason: string }>;
    dropCandidates: Array<{ conceptKey: string; reason: string }>;
    rejected: RejectedConsolidationItem[];
    stats: ConceptConsolidationAudit['stats'];
  } | null> {
    const audit = await auditCtx(this).getAudit(userId);
    if (!audit) return null;
    return {
      generatedAt: audit.generatedAt,
      mode: audit.mode,
      proposals: classifyProposals(audit.proposals),
      ambiguous: audit.ambiguous,
      dropCandidates: audit.dropCandidates,
      rejected: audit.rejected ?? [],
      stats: audit.stats,
    };
  }

  /** 散键清理凭据视图（与 listAppliedMerges 对称；供 admin 明细与回滚） */
export async function listAppliedDropsImpl(this: unknown, 
    userId: string,
    options: { includeRolledBack?: boolean } = {},
  ): Promise<AppliedKeyDrop[]> {
    const rows = await auditCtx(this).deps.findMerges({
      where: { userId, evidenceType: KEY_DROP_EVIDENCE_TYPE },
      orderBy: { occurredAt: 'asc' },
      select: { payload: true },
    });
    const drops: AppliedKeyDrop[] = rows.flatMap((row: { payload?: string | null }) => {
      try {
        const parsed = JSON.parse(String(row.payload)) as AppliedKeyDrop;
        return parsed?.dropId ? [parsed] : [];
      } catch { return []; }
    });
    return options.includeRolledBack ? drops : drops.filter((item) => !item.rolledBackAt);
  }

export interface PreGateResult {
  merged: number;
  autoExecuted: number;
  /** 正挂人审队列的同形对（任一方向）——consolidate 用它区分「留人工」与「归并失败残余」 */
  queuedPairKeys: Set<string>;
  /**
   * 审计读不出来（读库失败 / 载荷损坏）。为 true 时本轮什么都没做，调用方必须整轮跳过：
   * 既不能归并（不知道哪些对留人工），也不能调 LLM（不知道驳回与已执行历史）。
   */
  auditUnavailable: boolean;
}

  /**
   * 预闸门（D）：LLM observe 之前的确定性出口。
   * ① 同形残余归并（纯字形差异）：组内收敛到单一键——自动档建议拍板的 canonical 优先，
   *    否则确定性胜出者（pickDeterministicWinner，按证据量定名）；
   * ② 上一轮审计里 autoApplicable + 完全同形的建议自动执行（双档的自动档，不等人工——
   *    与 ① 同一批组，仅胜出者选择不同）。
   * **人审边界（复核修正）**：正挂在人审队列（audit.ambiguous）里的同形对**不进预闸门**——
   * ambiguous 恒为人审项（:499 声明），人工 apply/reject 才出队（applyConfirmed 移出终态对），
   * 预闸门绝不绕过人工确认自动归并挂队中的对。
 * 单条失败只告警不中断：失败留下的同形残余会在 consolidate 里挡住本轮 LLM（见闸门判断；
 * 挂队中的对不算失败残余，不阻断 observe）。只把 `applied` 计入 merged——already_applied
 * 意味着残余未真正清理（复核修正：不得假成功）。
 *
 * **审计不可读时整轮不做**（2026-12-06 修正）：此前是 `getAudit().catch(() => null)`——读库失败
 * 或载荷损坏都当成「没有审计」，于是人审队列为空、挂队对失去保护，照样被确定性归并。
 * 一次读库抖动就把「留人工」降级成「自动执行」。现在读不出来直接返回 auditUnavailable。
 */
export async function runPreGateImpl(this: unknown, 
    userId: string,
    candidates: ConceptCandidate[],
  ): Promise<PreGateResult> {
  throwIfJobAborted();
  let audit: ConceptConsolidationAudit | null;
  try {
    audit = await auditCtx(this).readAuditForGate(userId);
  } catch (error) {
    // D4-05：租约丢失/调用方取消不是「审计不可读」，不能降级成跳过本轮。
    if (isJobAbortedOrError(error)) throw error;
    const cause = degradationCause(error);
    logger.warn('[profile-concept-consolidate] 预闸门：归并审计不可读，本轮跳过（不归并、不调 LLM）', {
      userId, error: cause,
    });
    recordDegradation({
      source: 'learner/concept-consolidator',
      faultCategory: /JSON|CORRUPT/i.test(cause) ? 'PARSE_FAILED' : 'DB_READ_FAILED',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['memory_traces.conceptKey', 'concept-merge-audits-v1'],
      mitigationApplied: 'skip-round-when-audit-unreadable',
      rootCauseMessage: cause,
    });
    return { merged: 0, autoExecuted: 0, queuedPairKeys: new Set<string>(), auditUnavailable: true };
  }
  const autoTargets = new Map<string, string>();
    for (const proposal of classifyProposals(audit?.proposals ?? [])) {
      if (proposal.track !== 'auto') continue;
      for (const alias of proposal.aliases) autoTargets.set(alias, proposal.canonical);
    }
    const pairKeyOf = (a: string, b: string): string => {
      const fa = conceptFormKey(a);
      const fb = conceptFormKey(b);
      return fa && fb ? (fa < fb ? `${fa}\u0001${fb}` : `${fb}\u0001${fa}`) : '';
    };
    const queuedPairKeys = new Set<string>(
      (audit?.ambiguous ?? [])
        .map((item) => pairKeyOf(item.a, item.b))
        .filter(Boolean),
    );
    let merged = 0;
    let autoExecuted = 0;
    for (const group of findSameFormGroups(candidates)) {
      const autoCanonical = group.variants
        .map((variant) => autoTargets.get(variant))
        .find((target) => target && group.variants.includes(target));
      const winner = autoCanonical ?? pickDeterministicWinner(group);
      for (const variant of group.variants) {
        if (variant === winner) continue;
        // 该对正挂在人审队列（任一方向同形匹配）→ 跳过，留人工
        if (queuedPairKeys.has(pairKeyOf(variant, winner))) {
          logger.info('[profile-concept-consolidate] 预闸门：同形对在人审队列中，跳过自动归并（留人工）', {
            userId, fromKey: variant, toKey: winner,
          });
          continue;
        }
        // 每个同形对执行归并（写库事务）前再确认租约仍有效；已失租立即中止剩余归并。
        throwIfJobAborted();
        const result = await auditCtx(this).applyKeyMerge(userId, variant, winner, { source: autoCanonical ? 'auto-track' : 'pre-gate' });
        if (result.applied) {
          merged += 1;
          if (autoCanonical) autoExecuted += 1;
        } else {
          logger.warn('[profile-concept-consolidate] 预闸门：同形归并未落地（残余将挡住本轮 LLM）', {
            userId, fromKey: variant, toKey: winner, status: result.status, error: result.error,
          });
        }
      }
    }
    return { merged, autoExecuted, queuedPairKeys, auditUnavailable: false };
  }

  /** 事务内读审计（apply 引擎用：执行前快照的基准） */
export async function readAuditInImpl(this: unknown, tx: ConsolidationTx, userId: string): Promise<ConceptConsolidationAudit | null> {
    const raw = await tx.readAudit(consolidationAuditKey(userId));
    if (!raw?.payload) return null;
    try { return JSON.parse(raw.payload) as ConceptConsolidationAudit; } catch { return null; }
  }

  /** 事务内追加执行记录到审计（无审计则建空底稿；mode=apply） */
export async function appendAppliedToAuditInImpl(this: unknown, 
    tx: ConsolidationTx,
    userId: string,
    mutate: (audit: ConceptConsolidationAudit) => ConceptConsolidationAudit,
  ): Promise<void> {
    const current = await auditCtx(this).readAuditIn(tx, userId);
    const base: ConceptConsolidationAudit = current ?? {
      schemaVersion: 'concept-merge-audits-v1',
      generatedAt: new Date().toISOString(),
      mode: 'apply',
      projectionFingerprint: '',
      candidateCount: 0,
      proposals: [],
      ambiguous: [],
      dropCandidates: [],
      appliedMerges: [],
      appliedAliasMerges: [],
      appliedDrops: [],
      rejected: [],
      stats: { candidates: 0, proposed: 0, autoApplicable: 0, applied: 0, deleted: 0 },
    };
    const next = mutate(base);
    const now = new Date();
    await tx.writeAudit({
      where: { projectionKey: consolidationAuditKey(userId) },
      create: {
        id: `ccs_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        projectionKey: consolidationAuditKey(userId),
        userId,
        scope: CONSOLIDATION_AUDIT_PROJECTION_SCOPE,
        version: 1,
        payload: JSON.stringify(next),
        generatedAt: now,
      },
      update: {
        version: { increment: 1 },
        payload: JSON.stringify(next),
        generatedAt: now,
      },
    });
  }

  /**
   * 回滚指定归并：把胜出者还原成合并前整行，并按整行快照重建被删除的重复行。
   * 只回滚审计里仍记录的合并（留档即凭据）。
   */
export async function rollbackMergeImpl(this: unknown, 
    userId: string,
    canonicals: string[],
  ): Promise<{ audit: ConceptConsolidationAudit | null; rolledBack: number; skipped: string[] }> {
    const audit: ConceptConsolidationAudit | null = await auditCtx(this).getAudit(userId);
    const wanted = new Set(canonicals.map((item) => String(item || '').trim()).filter(Boolean));
    if (wanted.size === 0) return { audit, rolledBack: 0, skipped: [] };

    // 凭据来源：① 按次留档（权威，长期有效，不被审计滚动窗口挤掉）
    //           ② 审计 blob 里的近期视图（兼容本改动之前执行过的归并）
    const durable: AppliedConceptMerge[] = await auditCtx(this).listAppliedMerges(userId).catch((error: unknown) => {
      logger.warn('[profile-concept-consolidate] 读取归并凭据失败，回退到审计内视图', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
      return [] as AppliedConceptMerge[];
    });
    const durableTargets = durable.filter((merge) => wanted.has(merge.canonical));
    const coveredIds = new Set(durableTargets.map((merge) => merge.mergeId));
    const blobTargets = (audit?.appliedMerges ?? []).filter((merge) =>
      wanted.has(merge.canonical) && (!merge.mergeId || !coveredIds.has(merge.mergeId))
    );
    // outlet：key 级散键清理凭据（concept:drop:applied）与 merge 凭据同构
    //（deletedRows=被删痕迹行、extras 带误解/信念还原点）→ 并入同一回滚路径
    const durableDropRows: Array<{ payload?: string | null }> = await auditCtx(this).deps.findMerges({
      where: { userId, evidenceType: KEY_DROP_EVIDENCE_TYPE },
      orderBy: { occurredAt: 'asc' },
      select: { payload: true },
    }).catch((error: unknown) => {
      logger.warn('[profile-concept-consolidate] 读取散键清理凭据失败', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
      return [] as Array<{ payload?: string | null }>;
    });
    const durableDropTargets = durableDropRows
      .map((row) => parseMergeRecord(row.payload))
      .filter((item): item is NonNullable<ReturnType<typeof parseMergeRecord>> =>
        !!item && item.extras?.kind === 'drop' && !item.rolledBackAt && wanted.has(item.canonical));
    const dropCoveredIds = new Set(durableDropTargets.map((item) => item.mergeId));
    const blobDropTargets = (audit?.appliedDrops ?? [])
      .filter((item) => wanted.has(item.conceptKey) && !item.rolledBackAt && (!item.dropId || !dropCoveredIds.has(item.dropId)))
      .map((item) => ({
        mergeId: item.dropId,
        canonical: item.conceptKey,
        aliases: [] as string[],
        winnerId: '',
        mergedFields: {},
        winnerBefore: null,
        deletedRows: item.deletedRows,
        appliedAt: item.appliedAt,
        rolledBackAt: item.rolledBackAt ?? null,
        extras: {
          kind: 'drop',
          deletedMisconceptions: item.deletedMisconceptions,
          beliefEdits: item.beliefEdits,
          retentionProbeEdits: item.retentionProbeEdits,
        },
      }));
    const targets: Array<AppliedConceptMerge & { extras?: Record<string, unknown> }> = [
      ...durableTargets, ...durableDropTargets, ...blobTargets,
      ...blobDropTargets as Array<AppliedConceptMerge & { extras?: Record<string, unknown> }>,
    ];

    // alias 凭据（非破坏策略）：同样按 canonical 匹配，回滚语义不同（还原 conceptId + 删别名）
    const durableAliases: AppliedConceptAliasMerge[] = await auditCtx(this).listAliasMerges(userId).catch((error: unknown) => {
      logger.warn('[profile-concept-consolidate] 读取 alias 凭据失败', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
      return [] as AppliedConceptAliasMerge[];
    });
    const aliasCovered = new Set(durableAliases.map((item) => item.aliasMergeId));
    const aliasTargets = [
      ...durableAliases.filter((item) => wanted.has(item.canonical) && !item.rolledBackAt),
      ...(audit?.appliedAliasMerges ?? []).filter((item) =>
        wanted.has(item.canonical) && !item.rolledBackAt && !aliasCovered.has(item.aliasMergeId)
      ),
    ];

    const skipped = Array.from(wanted).filter((canonical) =>
      !targets.some((merge) => merge.canonical === canonical)
      && !aliasTargets.some((item) => item.canonical === canonical)
    );
    if (targets.length === 0 && aliasTargets.length === 0) return { audit, rolledBack: 0, skipped };

    let rolledBack = 0;
    const rolledBackIds: string[] = [];
    const rolledBackAliasIds: string[] = [];
    for (const aliasTarget of aliasTargets) {
      try {
        await auditCtx(this).revertAliasMerge(userId, aliasTarget);
        rolledBack += 1;
        rolledBackAliasIds.push(aliasTarget.aliasMergeId);
      } catch (error) {
        logger.warn('[profile-concept-consolidate] 单条 alias 回滚失败（跳过）', {
          userId,
          canonical: aliasTarget.canonical,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    for (const target of targets) {
      try {
        await auditCtx(this).revertMerge(target);
        // outlet：还原 key 级迁移的扩展痕迹（证据改指 / 误解并入 / 信念投影改写 / 被删误解行）
        await auditCtx(this).revertKeyMergeExtras(target);
        rolledBack += 1;
        if (target.mergeId) rolledBackIds.push(target.mergeId);
      } catch (error) {
        logger.warn('[profile-concept-consolidate] 单条回滚失败（跳过）', {
          userId,
          canonical: target.canonical,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // 标记凭据已回滚：既保证幂等（不会回滚两次），又保留审计痕迹（记录本身不删）
    const rolledBackAt = new Date().toISOString();
    for (const target of targets) {
      if (!target.mergeId || !rolledBackIds.includes(target.mergeId)) continue;
      const kind = target.extras?.kind as string | undefined;
      if (kind === 'drop' || kind === 'key-merge') {
        // outlet 引擎凭据：evidenceKey 带键（concept-merge:<toKey> / concept-drop:<key>），
        // 标记必须命中原凭据行（legacy recordMerge 的常量 evidenceKey 命不中，且 id 撞主键）
        const evidenceKey = kind === 'drop' ? `concept-drop:${target.canonical}` : `${MERGE_RECORD_EVIDENCE_KEY}:${target.canonical}`;
        const evidenceType = kind === 'drop' ? KEY_DROP_EVIDENCE_TYPE : KEY_MERGE_EVIDENCE_TYPE;
        const marked = { ...target, rolledBackAt };
        await (auditCtx(this).deps.upsertEvidenceRecord ?? defaultDeps.upsertEvidenceRecord!)({
          where: { eventId_evidenceKey: { eventId: target.mergeId, evidenceKey } },
          create: {
            id: kind === 'drop' ? `evd_${target.mergeId}` : `ev_${target.mergeId}`,
            eventId: target.mergeId,
            evidenceKey,
            userId,
            evidenceType,
            payload: JSON.stringify(marked),
            confidence: 1,
            occurredAt: new Date(target.appliedAt || Date.now()),
          },
          update: { payload: JSON.stringify(marked) },
        }).catch(() => undefined);
      } else {
        await auditCtx(this).recordMerge(userId, { ...target, rolledBackAt }).catch(() => undefined);
      }
    }
    for (const aliasTarget of aliasTargets) {
      if (!rolledBackAliasIds.includes(aliasTarget.aliasMergeId)) continue;
      await auditCtx(this).recordAliasMerge(userId, { ...aliasTarget, rolledBackAt }).catch(() => undefined);
    }

    if (!audit) {
      logger.info('[profile-concept-consolidate] 归并已回滚（无审计视图，按留档凭据）', { userId, rolledBack });
      return { audit: null, rolledBack, skipped };
    }

    const rolledBackCanonicals = new Set(targets.map((merge) => merge.canonical));
    const rolledBackAliasCanonicals = new Set(aliasTargets.map((item) => item.canonical));
    const rolledBackDrops = targets.filter((item) => item.extras?.kind === 'drop').length;
    const next: ConceptConsolidationAudit = {
      ...audit,
      generatedAt: new Date().toISOString(),
      appliedMerges: audit.appliedMerges.filter((merge) => !rolledBackCanonicals.has(merge.canonical)),
      appliedAliasMerges: (audit.appliedAliasMerges ?? []).filter((item) => !rolledBackAliasCanonicals.has(item.canonical)),
      appliedDrops: (audit.appliedDrops ?? []).filter((item) => !rolledBackCanonicals.has(item.conceptKey)),
      stats: {
        ...audit.stats,
        applied: Math.max(0, audit.stats.applied - (rolledBack - rolledBackDrops)),
        dropped: Math.max(0, (audit.stats.dropped ?? 0) - rolledBackDrops),
        deleted: Math.max(0, audit.stats.deleted - targets.reduce((sum, item) => sum + (item.deletedRows?.length || 0), 0)),
        aliasesRegistered: Math.max(0, (audit.stats.aliasesRegistered ?? 0)
          - aliasTargets.reduce((sum, item) => sum + item.aliases.length, 0)),
        rowsRepointed: Math.max(0, (audit.stats.rowsRepointed ?? 0)
          - aliasTargets.reduce((sum, item) => sum + item.touchedRows.length, 0)),
      },
    };
    await auditCtx(this).writeAudit(userId, next);
    logger.info('[profile-concept-consolidate] 归并已回滚', { userId, rolledBack });
    return { audit: next, rolledBack, skipped };
  }

  /** 按整行快照还原一次归并（回滚与"凭据落库失败时的当场撤销"共用） */
export async function revertMergeImpl(this: unknown, merge: AppliedConceptMerge): Promise<void> {
    if (merge.winnerBefore && merge.winnerId) {
      const { id, ...restore } = merge.winnerBefore as Record<string, unknown>;
      await auditCtx(this).deps.updateTrace({ where: { id: merge.winnerId }, data: restore });
    }
    const rows = (merge.deletedRows || []).filter((row) => row && row.id && row.conceptKey);
    if (rows.length > 0) {
      await auditCtx(this).deps.createTraces({ data: rows });
    }
  }

  /**
   * 还原 key 级迁移的扩展痕迹（outlet B 的回滚凭据，挂在 parseMergeRecord 的 extras 上）：
   * - 证据改指还原（evidenceKey/payload 回到 fromKey）；
   * - 误解并入还原（目标行回退到并入前字段 + 被删行重建）；
   * - 散键清理的被删误解行重建；
   * - 信念投影整行还原（payload 回到改写前）；
   * - 延迟保持探针整行还原（归并迁移 conceptKey / 散键置 expired 的还原点，D4-02）。
   * merge 凭据的 memory_traces 部分由 revertMerge 负责，本方法只管扩展面。
   */
export async function revertKeyMergeExtrasImpl(this: unknown, merge: AppliedConceptMerge & { extras?: Record<string, unknown> }): Promise<void> {
    const extras = merge.extras as {
      kind?: string;
      touchedEvidence?: Array<{ id: string; previousEvidenceKey: string; previousPayload: string | null }>;
      misconceptionMerges?: Array<{ targetId: string; deletedRow: Record<string, unknown>; previous: Record<string, unknown> }>;
      deletedMisconceptions?: Array<Record<string, unknown>>;
      beliefEdits?: Array<{ projectionKey: string; previousRow: Record<string, unknown> }>;
      retentionProbeEdits?: Array<{ projectionKey: string; previousRow: Record<string, unknown> }>;
    } | undefined;
    if (!extras) return;
    for (const item of extras.touchedEvidence ?? []) {
      await (auditCtx(this).deps.updateEvidence ?? defaultDeps.updateEvidence!)({
        where: { id: item.id },
        data: { evidenceKey: item.previousEvidenceKey, ...(item.previousPayload !== null && item.previousPayload !== undefined ? { payload: item.previousPayload } : {}) },
      });
    }
    for (const item of extras.misconceptionMerges ?? []) {
      await auditCtx(this).deps.updateMisconceptionMany({ where: { id: item.targetId }, data: item.previous });
      if (item.deletedRow && item.deletedRow.id) {
        await (auditCtx(this).deps.createMisconceptionRows ?? defaultDeps.createMisconceptionRows!)({ data: [item.deletedRow] });
      }
    }
    for (const row of extras.deletedMisconceptions ?? []) {
      if (row && row.id) {
        await (auditCtx(this).deps.createMisconceptionRows ?? defaultDeps.createMisconceptionRows!)({ data: [row] });
      }
    }
    for (const item of extras.beliefEdits ?? []) {
      const previous = item.previousRow;
      await (auditCtx(this).deps.writeProjection ?? defaultDeps.writeProjection!)({
        where: { projectionKey: item.projectionKey },
        create: {
          id: String(previous.id ?? `lcb_rb_${Date.now()}`),
          projectionKey: item.projectionKey,
          userId: String(previous.userId ?? ''),
          scope: String(previous.scope ?? 'beliefs'),
          pathId: previous.pathId ?? null,
          version: Number(previous.version || 1),
          payload: String(previous.payload ?? '{}'),
          generatedAt: previous.generatedAt ? new Date(previous.generatedAt as string | number | Date) : new Date(),
        },
        update: { payload: String(previous.payload ?? '{}'), version: { increment: 1 } },
      });
    }
    for (const item of extras.retentionProbeEdits ?? []) {
      const previous = item.previousRow;
      await (auditCtx(this).deps.writeProjection ?? defaultDeps.writeProjection!)({
        where: { projectionKey: item.projectionKey },
        create: {
          id: String(previous.id ?? `lrp_rb_${Date.now()}`),
          projectionKey: item.projectionKey,
          userId: String(previous.userId ?? ''),
          scope: String(previous.scope ?? 'retention-probe'),
          pathId: previous.pathId ?? null,
          version: Number(previous.version || 1),
          payload: String(previous.payload ?? '{}'),
          generatedAt: previous.generatedAt ? new Date(previous.generatedAt as string | number | Date) : new Date(),
        },
        update: { payload: String(previous.payload ?? '{}'), version: { increment: 1 } },
      });
    }
  }

  /** 按次留档：写/更新一条归并凭据（幂等，事件键 = mergeId） */
export async function recordMergeImpl(this: unknown, userId: string, merge: AppliedConceptMerge): Promise<void> {
    await auditCtx(this).deps.recordMerge({
      where: { eventId_evidenceKey: { eventId: merge.mergeId, evidenceKey: MERGE_RECORD_EVIDENCE_KEY } },
      create: {
        id: `ev_${merge.mergeId}`,
        eventId: merge.mergeId,
        evidenceKey: MERGE_RECORD_EVIDENCE_KEY,
        userId,
        pathId: null,
        taskId: null,
        evidenceType: MERGE_RECORD_EVIDENCE_TYPE,
        payload: JSON.stringify(merge),
        confidence: 1,
        occurredAt: new Date(merge.appliedAt || Date.now()),
      },
      update: {
        payload: JSON.stringify(merge),
      },
    });
  }

  /**
   * 列出该用户的归并凭据（按次留档）。
   * 默认只看"仍可回滚"的（未被标记 rolledBackAt）；`includeRolledBack` 用于审计视图。
   */
export async function listAppliedMergesImpl(this: unknown, 
    userId: string,
    options: { includeRolledBack?: boolean } = {}
  ): Promise<Array<AppliedConceptMerge & { extras?: Record<string, unknown> }>> {
    const rows: Array<{ payload?: string | null }> = await auditCtx(this).deps.findMerges({
      where: { userId, evidenceType: MERGE_RECORD_EVIDENCE_TYPE },
      orderBy: { occurredAt: 'asc' },
      select: { payload: true },
    });
    const merges = rows.flatMap((row) => {
      const parsed = parseMergeRecord(row.payload);
      return parsed ? [parsed] : [];
    });
    return options.includeRolledBack ? merges : merges.filter((merge) => !merge.rolledBackAt);
  }

  /** 写审计（upsert 到 learner_projections） */
export async function writeAuditImpl(this: unknown, userId: string, audit: ConceptConsolidationAudit): Promise<void> {
    const now = new Date();
    await auditCtx(this).deps.writeAudit({
      where: { projectionKey: consolidationAuditKey(userId) },
      create: {
        id: `ccs_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        projectionKey: consolidationAuditKey(userId),
        userId,
        scope: CONSOLIDATION_AUDIT_PROJECTION_SCOPE,
        version: 1,
        payload: JSON.stringify(audit),
        generatedAt: now,
      },
      update: {
        version: { increment: 1 },
        payload: JSON.stringify(audit),
        generatedAt: now,
      },
    });
  }

  /**
   * alias 式归并（**非破坏**）：为 canonical 建立/取回身份 → 把每个 alias 登记进注册表
   * → 把既有行的 `conceptId` 改指 canonical（**只改指向，不删行**）。
   *
   * 与 `executeMerges` 的关键差别：本策略不改 `conceptKey`/不删行，故"同一概念的多个自由文本键"
   * 会各自保留自己的行，但都指向同一个 canonical —— 这正是让"计划↔痕迹"能 join 起来的手段
   * （实测该贯通率仅 ~6%，靠 alias 桥接提升）。
   *
   * 可回滚性：先算出将受影响的行（回滚凭据），**超过 `MAX_ALIAS_ROLLBACK_ROWS` 就整条不执行**
   * （转人工），以保住"凡执行必完全可回滚"的不变式，而不是静默降级成部分可回滚。
   */
export async function executeAliasMergesImpl(this: unknown, 
    userId: string,
    proposals: ConceptMergeProposal[],
    options: { includeNeedsReview?: boolean } = {},
  ): Promise<AppliedConceptAliasMerge[]> {
    const applied: AppliedConceptAliasMerge[] = [];
    const executable = proposals.filter((item) => options.includeNeedsReview || item.autoApplicable);
    if (executable.length === 0) return applied;

    for (const proposal of executable) {
      let canonicalConceptId = '';
      const touchedRows: AppliedConceptAliasMerge['touchedRows'] = [];
      const newlyRegisteredAliases: string[] = [];
      let rowsMutated = false;
      try {
        const canonicalResolved = await auditCtx(this).deps.resolveConcept(userId, proposal.canonical, { createIfMissing: true });
        if (!canonicalResolved) continue;
        canonicalConceptId = canonicalResolved.conceptId;
        const aliases = Array.from(new Set(proposal.aliases.map((a) => String(a || '').trim()).filter(Boolean)))
          .filter((alias) => normalizeConceptKey(alias) !== normalizeConceptKey(proposal.canonical));
        if (aliases.length === 0) continue;

        // ① 先收集将受影响的行（回滚凭据）——超限则整条跳过，不执行
        const aliasNorms = aliases.map((alias) => normalizeConceptKey(alias)).filter(Boolean);
        const traceRows = await auditCtx(this).deps.findTraces({
          where: { userId, conceptKey: { in: aliasNorms }, NOT: { conceptId: canonicalConceptId } },
          select: { id: true, conceptId: true },
        });
        for (const row of traceRows) {
          touchedRows.push({ table: 'memory_traces', id: String(row.id), previousConceptId: (row.conceptId as string | null) ?? null });
        }
        const misconceptionRows = await auditCtx(this).deps.findMisconceptionRows({
          where: { userId, conceptKey: { in: aliasNorms }, NOT: { conceptId: canonicalConceptId } },
          select: { id: true, conceptId: true },
        });
        for (const row of misconceptionRows) {
          touchedRows.push({ table: 'misconception_ledger', id: String(row.id), previousConceptId: (row.conceptId as string | null) ?? null });
        }
        if (touchedRows.length > MAX_ALIAS_ROLLBACK_ROWS) {
          logger.warn('[profile-concept-consolidate] alias 归并影响行数超限，转人工（未执行）', {
            userId, canonical: proposal.canonical, rows: touchedRows.length, limit: MAX_ALIAS_ROLLBACK_ROWS,
          });
          continue;
        }

        // ② 登记别名（非破坏；幂等）。必须检查 registerAlias 的返回值：
        // 别名若已挂在别的 canonical 上（registered=false 且 conceptId 不同），继续改指会把
        // 业务行指向一个与该别名无关的概念 → 整条 fail-closed，补偿本次已登记别名后跳过。
        for (const alias of aliases) {
          const registration = await auditCtx(this).deps.registerAlias({
            userId, conceptId: canonicalConceptId, aliasRaw: alias, source: 'consolidator',
          });
          if (registration.conceptId !== canonicalConceptId) {
            throw new Error(`ALIAS_CONFLICT: ${alias} 已属于 ${registration.conceptId}，拒绝改指到 ${canonicalConceptId}`);
          }
          if (registration.registered) newlyRegisteredAliases.push(alias);
        }

        // ③ 回填既有行的 conceptId（只改指向）
        const traceIds = touchedRows.filter((row) => row.table === 'memory_traces').map((row) => row.id);
        if (traceIds.length > 0) {
          rowsMutated = true;
          await auditCtx(this).deps.updateTraceMany({ where: { userId, id: { in: traceIds } }, data: { conceptId: canonicalConceptId } });
        }
        const misconceptionIds = touchedRows.filter((row) => row.table === 'misconception_ledger').map((row) => row.id);
        if (misconceptionIds.length > 0) {
          rowsMutated = true;
          await auditCtx(this).deps.updateMisconceptionMany({ where: { userId, id: { in: misconceptionIds } }, data: { conceptId: canonicalConceptId } });
        }

        const appliedAt = new Date().toISOString();
        const merge: AppliedConceptAliasMerge = {
          aliasMergeId: buildAliasMergeId(proposal.canonical, appliedAt),
          canonical: proposal.canonical,
          canonicalConceptId,
          aliases,
          registeredAliases: newlyRegisteredAliases,
          touchedRows,
          appliedAt,
          rolledBackAt: null,
        };
        // 凭据与改动同生共死：落不进凭据就当场撤销，绝不留下"改了却没有回滚凭据"的状态。
        // 任何一步失败都由下方统一 catch 补偿（只删本次新登记别名，不碰既有别名）。
        await auditCtx(this).recordAliasMerge(userId, merge);
        applied.push(merge);
      } catch (error) {
        // 补偿：还原本次可能已改指的行 + 仅撤销本次新登记的别名。
        // 先还原行再删别名：避免中途再次失败留下"别名已删但行还指着 canonical"的半状态。
        if (rowsMutated) {
          await restoreAliasTouchedRows(this, touchedRows).catch((restoreError) => {
            logger.error('[profile-concept-consolidate] alias 归并失败后的行补偿也失败，需人工核对', {
              userId, canonical: proposal.canonical, canonicalConceptId,
              error: restoreError instanceof Error ? restoreError.message : String(restoreError),
            });
          });
        }
        if (newlyRegisteredAliases.length > 0) {
          await removeAliasRows(this, userId, newlyRegisteredAliases).catch((removeError) => {
            logger.error('[profile-concept-consolidate] alias 归并失败后的别名补偿失败，需人工核对', {
              userId, canonical: proposal.canonical, aliases: newlyRegisteredAliases,
              error: removeError instanceof Error ? removeError.message : String(removeError),
            });
          });
        }
        logger.warn('[profile-concept-consolidate] 单条 alias 归并失败（跳过，不影响其余）', {
          userId,
          canonical: proposal.canonical,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return applied;
  }

  /** alias 凭据落档（learner_evidence，按次留档、长期可回滚） */
export async function recordAliasMergeImpl(this: unknown, userId: string, merge: AppliedConceptAliasMerge): Promise<void> {
    await auditCtx(this).deps.recordAliasMerge({
      where: { eventId_evidenceKey: { eventId: merge.aliasMergeId, evidenceKey: ALIAS_RECORD_EVIDENCE_KEY } },
      create: {
        id: `lev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        eventId: merge.aliasMergeId,
        evidenceKey: ALIAS_RECORD_EVIDENCE_KEY,
        userId,
        evidenceType: ALIAS_RECORD_EVIDENCE_TYPE,
        payload: JSON.stringify(merge),
        confidence: 1,
        occurredAt: new Date(merge.appliedAt),
      },
      update: { payload: JSON.stringify(merge), occurredAt: new Date(merge.appliedAt) },
    });
  }

  /** 读 alias 凭据（回滚的权威来源） */
export async function listAliasMergesImpl(this: unknown, userId: string): Promise<AppliedConceptAliasMerge[]> {
    const rows: Array<{ payload?: string | null }> = await auditCtx(this).deps.findAliasMerges({
      where: { userId, evidenceType: ALIAS_RECORD_EVIDENCE_TYPE },
      orderBy: { occurredAt: 'desc' },
      take: 500,
    });
    return rows
      .map((row) => {
        try { return JSON.parse(String(row.payload)) as AppliedConceptAliasMerge; } catch { return null; }
      })
      .filter((item): item is AppliedConceptAliasMerge => Boolean(item));
  }

  /** alias 凭据的公开视图（管理端用；与 `listAppliedMerges` 对称） */
export async function listAppliedAliasMergesImpl(this: unknown, 
    userId: string,
    options: { includeRolledBack?: boolean } = {},
  ): Promise<AppliedConceptAliasMerge[]> {
    const rows: Array<{ payload?: string | null }> = await auditCtx(this).deps.findAliasMerges({
      where: { userId, evidenceType: ALIAS_RECORD_EVIDENCE_TYPE },
      orderBy: { occurredAt: 'asc' },
      select: { payload: true },
    });
    const merges = rows.flatMap((row) => {
      try {
        const parsed = JSON.parse(String(row.payload)) as AppliedConceptAliasMerge;
        return parsed?.aliasMergeId ? [parsed] : [];
      } catch { return []; }
    });
    return options.includeRolledBack ? merges : merges.filter((item) => !item.rolledBackAt);
  }

  /** 撤销一次 alias 归并：还原被改指的行 + 删掉本次登记的别名行 */
export async function revertAliasMergeImpl(this: unknown, userId: string, merge: AppliedConceptAliasMerge): Promise<void> {
    await restoreAliasTouchedRows(this, merge.touchedRows);
    // 只删本次实际新登记的别名；旧凭据没有 registeredAliases 时回退 aliases（历史语义）。
    const aliasesToRemove = merge.registeredAliases ?? merge.aliases;
    if (aliasesToRemove.length > 0) await removeAliasRows(this, userId, aliasesToRemove);
}

async function removeAliasRows(self: unknown, userId: string, aliases: string[]): Promise<void> {
    const deps = auditCtx(self).deps;
    if (deps.removeAliases) {
      await deps.removeAliases(userId, aliases);
      return;
    }
    await conceptRegistryService.removeAliases(userId, aliases);
}

async function restoreAliasTouchedRows(
  self: unknown,
  touchedRows: AppliedConceptAliasMerge['touchedRows'],
): Promise<void> {
    const byTraceConcept = new Map<string, string[]>();
    for (const row of touchedRows) {
      if (row.table !== 'memory_traces') continue;
      const key = row.previousConceptId ?? '\u0000null';
      if (!byTraceConcept.has(key)) byTraceConcept.set(key, []);
      byTraceConcept.get(key)!.push(row.id);
    }
    for (const [key, ids] of byTraceConcept) {
      await auditCtx(self).deps.updateTraceMany({
        where: { id: { in: ids } },
        data: { conceptId: key === '\u0000null' ? null : key },
      });
    }
    const byMisconceptionConcept = new Map<string, string[]>();
    for (const row of touchedRows) {
      if (row.table !== 'misconception_ledger') continue;
      const key = row.previousConceptId ?? '\u0000null';
      if (!byMisconceptionConcept.has(key)) byMisconceptionConcept.set(key, []);
      byMisconceptionConcept.get(key)!.push(row.id);
    }
    for (const [key, ids] of byMisconceptionConcept) {
      await auditCtx(self).deps.updateMisconceptionMany({
        where: { id: { in: ids } },
        data: { conceptId: key === '\u0000null' ? null : key },
      });
    }
}

  /**
   * 执行归并（只处理 autoApplicable，除非显式 includeNeedsReview）
   * @deprecated 历史破坏性策略；新执行走 `executeAliasMerges`，本方法仅保留用于回滚旧凭据。
   */
export async function executeMergesImpl(this: unknown, 
    userId: string,
    proposals: ConceptMergeProposal[],
    options: { includeNeedsReview?: boolean } = {},
  ): Promise<ConceptConsolidationAudit['appliedMerges']> {
    const applied: ConceptConsolidationAudit['appliedMerges'] = [];
    const executable = proposals.filter((item) => options.includeNeedsReview || item.autoApplicable);
    if (executable.length === 0) return applied;

    // 行快照只取一次、循环内随写同步（旧口径每条建议全量拉取该用户全部 traces——
    // P 条建议 = P 次全表抓取，planMerge 再在内存里按 family 过滤）。同一用户有 inflight
    // 去重锁、循环期间无并发写者，updateTrace/deleteTraces 的效果直接反映到快照，
    // 与逐次重取语义等价；异常路径（revertMerge 回滚）下一轮整表重取，不做增量镜像。
    // 仍整行抓取：回滚快照要完整（dueAt/FSRS 状态/知识状态 EMA 都要能还原）。
    let traceRows = (await auditCtx(this).deps.findTraces({ where: { userId } })) as TraceRow[];
    for (const proposal of executable) {
      try {
        const plan = planMerge(traceRows, proposal.canonical, proposal.aliases);
        if (!plan) continue;

        await auditCtx(this).deps.updateTrace({ where: { id: plan.winnerId }, data: plan.mergedFields });
        if (plan.deletedRows.length > 0) {
          await auditCtx(this).deps.deleteTraces({ where: { id: { in: plan.deletedRows.map((row) => row.id) } } });
        }
        // 快照与库同步：winner 吸收 mergedFields、别名行移除
        const winnerRow = traceRows.find((row) => row.id === plan.winnerId);
        if (winnerRow) Object.assign(winnerRow, plan.mergedFields);
        if (plan.deletedRows.length > 0) {
          const deletedIds = new Set(plan.deletedRows.map((row) => row.id));
          traceRows = traceRows.filter((row) => !deletedIds.has(row.id));
        }
        const appliedAt = new Date().toISOString();
        const merge: AppliedConceptMerge = {
          mergeId: buildMergeId(plan.canonical, plan.winnerId, appliedAt),
          canonical: plan.canonical,
          aliases: plan.aliases,
          winnerId: plan.winnerId,
          mergedFields: plan.mergedFields,
          winnerBefore: plan.winnerBefore,
          deletedRows: plan.deletedRows,
          appliedAt,
          rolledBackAt: null,
        };
        try {
          // 凭据与改动"同生共死"：落不进凭据就当场把这次改动撤销，
          // 绝不留下"改了数据却没有回滚凭据"的状态（那等于不可回滚）。
          await auditCtx(this).recordMerge(userId, merge);
        } catch (recordError) {
          await auditCtx(this).revertMerge(merge).catch(() => undefined);
          throw recordError;
        }
        applied.push(merge);
      } catch (error) {
        logger.warn('[profile-concept-consolidate] 单条归并执行失败（跳过，不影响其余）', {
          userId,
          canonical: proposal.canonical,
          error: error instanceof Error ? error.message : String(error),
        });
        // 本条可能已发生部分写入（含 revertMerge 回滚）：整表重取快照，不让下一条基于脏快照规划
        traceRows = (await auditCtx(this).deps.findTraces({ where: { userId } })) as TraceRow[];
      }
    }
    return applied;
  }

  /** 后台触发（与 profile-state-review 同源：lesson/task/review 完成时） */
