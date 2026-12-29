import { createHash } from 'crypto';

/** 参与归并的活跃概念上限（控 LLM 成本与投影规模） */
export const MAX_CANDIDATES = 60;
/** 低于该把握度的建议不进 merges（服务层再兜一层，模型侧也要求放 ambiguous） */
export const MIN_CONFIDENCE = 0.8;
/** 词面相似度闸门：达到才允许 P2 自动执行（否则只记录、需人工看） */
export const MIN_LEXICAL_SIMILARITY = 0.5;
/** 观察/执行节流：同一指纹在该小时数（12h）内不重复调用 LLM */
export const THROTTLE_HOURS = 12;
/** 审计里最多保留多少条建议（滚动） */
export const MAX_AUDIT_PROPOSALS = 200;

export const CONSOLIDATION_AUDIT_PROJECTION_SCOPE = 'concept-consolidation';
export const CONSOLIDATION_AUDIT_KEY_PREFIX = 'concept-merge-audits-v1';

export interface ConceptCandidate {
  conceptKey: string;
  label: string;
  source: string;
  occurrences: number;
  lastSeenAt: string | null;
  /** 该概念已知的来源路径（跨 path 是「同词异义」风险信号） */
  pathTitles: string[];
}

export interface ConceptMergeProposal {
  canonical: string;
  aliases: string[];
  confidence: number;
  rationale: string;
  /** 代码侧算的词面相似度（最相似的 alias 对 canonical） */
  lexicalSimilarity: number;
  /** 是否允许 P2 自动执行（把握度 + 词面闸门都过） */
  autoApplicable: boolean;
}

export interface ConceptConsolidationAudit {
  schemaVersion: 'concept-merge-audits-v1';
  generatedAt: string;
  mode: 'observe' | 'apply';
  projectionFingerprint: string;
  candidateCount: number;
  proposals: ConceptMergeProposal[];
  ambiguous: Array<{ a: string; b: string; reason: string }>;
  dropCandidates: Array<{ conceptKey: string; reason: string }>;
  /**
   * 执行记录（observe 模式恒为空）。
   * 注意：这里的数组只是"审计 blob 里的近期视图"（滚动窗口），
   * **回滚凭据的权威来源是按次留档**（`learner_evidence`，见 `AppliedConceptMerge`）——
   * 否则跑到第 101 次归并，更早的凭据就会被窗口挤掉（回滚过期）。
   */
  appliedMerges: AppliedConceptMerge[];
  /** alias 式归并的执行记录（非破坏；与 appliedMerges 并列，回滚语义不同） */
  appliedAliasMerges: AppliedConceptAliasMerge[];
  /** outlet apply 引擎：key 级散键清理的执行记录（mode=apply 时追加；可选=兼容旧 payload） */
  appliedDrops?: AppliedKeyDrop[];
  /** 人审驳回留痕（R7）：驳回的建议/对/散键不再重复给出（观察轮由 validateConsolidation 抑制） */
  rejected?: RejectedConsolidationItem[];
  stats: {
    candidates: number;
    proposed: number;
    autoApplicable: number;
    applied: number;
    deleted: number;
    /** alias 策略：登记别名数 / 回填行数 */
    aliasesRegistered?: number;
    rowsRepointed?: number;
    /** outlet apply 引擎：key 级清理的散键数 / 人审驳回数（可选=兼容旧 payload） */
    dropped?: number;
    rejected?: number;
  };
}

/** 人审驳回的留痕条目（R7 reject）：kind 区分三组建议，主键各自携带 */
export interface RejectedConsolidationItem {
  kind: 'merge-proposal' | 'ambiguous-pair' | 'drop';
  /** merge-proposal：被驳回的规范键 */
  canonical?: string;
  aliases?: string[];
  /** ambiguous-pair：被驳回的对（a ← b） */
  a?: string;
  b?: string;
  /** drop：被驳回的散键 */
  conceptKey?: string;
  reason?: string;
  rejectedAt: string;
}

/** 一次 key 级散键清理（applyKeyDrop）的按次凭据：被删痕迹/误解行整行快照，可回滚重建 */
export interface AppliedKeyDrop {
  dropId: string;
  /** parseMergeRecord 兼容：canonical = 被清理的键（回滚按 canonical 匹配） */
  canonical: string;
  conceptKey: string;
  reason: string;
  /** 被删 memory_traces 行整行快照（与 merge 凭据同字段名，回滚路径统一） */
  deletedRows: Array<Record<string, unknown>>;
  deletedMisconceptions: Array<Record<string, unknown>>;
  /** 信念投影改写的还原点（整行快照） */
  beliefEdits?: Array<{ projectionKey: string; previousRow: Record<string, unknown> }>;
  /** 延迟保持探针被置 expired 的还原点（整行快照，D4-02） */
  retentionProbeEdits?: Array<{ projectionKey: string; previousRow: Record<string, unknown> }>;
  appliedAt: string;
  rolledBackAt?: string | null;
}

/** 一次归并执行的**按次凭据**：写入 learner_evidence，长期可回滚（不被审计窗口挤掉） */
export interface AppliedConceptMerge {
  /** 本次执行的唯一凭据 id（按次留档主键，幂等） */
  mergeId: string;
  canonical: string;
  aliases: string[];
  winnerId: string;
  /** 并合后写进胜出者的字段（dueAt 取最早、mastery 取最高、ktMasteryEma 按观测加权…） */
  mergedFields: Record<string, unknown>;
  /** 胜出者合并前整行（回滚用） */
  winnerBefore: Record<string, unknown> | null;
  /** 被删除行的整行快照（回滚用；不是只存 id） */
  deletedRows: Array<Record<string, unknown>>;
  appliedAt: string;
  /** 已回滚时间；有值 = 凭据仍在（审计痕迹）但不再作为可回滚目标（幂等） */
  rolledBackAt?: string | null;
}

export const MERGE_RECORD_EVIDENCE_TYPE = 'concept:merge:applied';
export const MERGE_RECORD_EVIDENCE_KEY = 'concept-merge';
/** alias 策略的按次凭据（与破坏性归并分开留档，回滚语义不同） */
export const ALIAS_RECORD_EVIDENCE_TYPE = 'concept:alias:registered';
export const ALIAS_RECORD_EVIDENCE_KEY = 'concept-alias';

/**
 * outlet apply 引擎的凭据类型：key 级归并（applyKeyMerge）与散键清理（applyKeyDrop）。
 * 凭据仍然落在 `learner_evidence`（与 legacy merge 凭据同表），但 **evidenceKey 带目标键**
 * （`concept-merge:<toKey>` / `concept-drop:<key>`），eventId 为确定性哈希——
 * @@unique([eventId, evidenceKey]) 就是防重放的幂等闸。
 */
export const KEY_MERGE_EVIDENCE_TYPE = 'concept:merge:applied';
export const KEY_DROP_EVIDENCE_TYPE = 'concept:drop:applied';

/** alias 策略单次可回填的行数上限：超限则**不自动执行**（转人工），以保住"完全可回滚"的不变式 */
export const MAX_ALIAS_ROLLBACK_ROWS = 500;

/**
 * 一次 **alias 式归并**的按次凭据（非破坏：只登记别名 + 把既有行改指 canonical，**不删任何行**）。
 *
 * 与 `AppliedConceptMerge` 的区别：后者重写/删除 `memory_traces` 行（靠整行快照回滚）；
 * 本类型只改 `conceptId` 指向并登记别名，回滚 = 删别名 + 还原 `conceptId`。
 */
export interface AppliedConceptAliasMerge {
  aliasMergeId: string;
  canonical: string;
  canonicalConceptId: string;
  aliases: string[];
  /**
   * 本次执行**实际新登记**的别名（registerAlias 返回 registered=true）。
   * 回滚只删这些，避免把合并前就已存在的别名一并删除；旧凭据缺该字段时回退 aliases。
   */
  registeredAliases?: string[];
  /** 回填前的 conceptId（回滚凭据）；表名区分痕迹与误解台账 */
  touchedRows: Array<{ table: 'memory_traces' | 'misconception_ledger'; id: string; previousConceptId: string | null }>;
  appliedAt: string;
  /** 已回滚时间；有值 = 凭据仍在但不再作为可回滚目标（幂等） */
  rolledBackAt?: string | null;
}

/** 稳定 aliasMergeId：同一 (canonical, appliedAt) 恒等 → 重复写不产生重复凭据 */
export function buildAliasMergeId(canonical: string, appliedAt: string): string {
  return `alg_${createHash('sha1').update(`${canonical}|${appliedAt}`).digest('hex').slice(0, 16)}`;
}

/** 稳定 mergeId：同一 (canonical, winnerId, appliedAt) 恒等 → 重复写不会产生重复凭据 */
export function buildMergeId(canonical: string, winnerId: string, appliedAt: string): string {
  return `mrg_${createHash('sha1').update(`${canonical}|${winnerId}|${appliedAt}`).digest('hex').slice(0, 16)}`;
}

export function consolidationAuditKey(userId: string): string {
  return `${CONSOLIDATION_AUDIT_KEY_PREFIX}:${userId}`;
}

export function parseMergeRecord(payload: string | null | undefined): (AppliedConceptMerge & { extras?: Record<string, unknown> }) | null {
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload);
    if (!parsed || typeof parsed !== 'object' || !parsed.mergeId || !parsed.canonical) return null;
    // outlet：凭据 payload 里的引擎扩展字段（evidence/misconception/beliefs 的回滚凭据、
    // drop 标记 kind）原样挂在 extras 上——回滚路径要还原这些表的迁移痕迹。
    const known = new Set([
      'mergeId', 'canonical', 'aliases', 'winnerId', 'mergedFields', 'winnerBefore',
      'deletedRows', 'appliedAt', 'rolledBackAt',
    ]);
    const extras: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!known.has(key)) extras[key] = value;
    }
    return {
      mergeId: String(parsed.mergeId),
      canonical: String(parsed.canonical),
      aliases: Array.isArray(parsed.aliases) ? parsed.aliases.map(String) : [],
      winnerId: String(parsed.winnerId || ''),
      mergedFields: parsed.mergedFields && typeof parsed.mergedFields === 'object' ? parsed.mergedFields : {},
      winnerBefore: parsed.winnerBefore && typeof parsed.winnerBefore === 'object' ? parsed.winnerBefore : null,
      deletedRows: Array.isArray(parsed.deletedRows) ? parsed.deletedRows : [],
      appliedAt: String(parsed.appliedAt || ''),
      rolledBackAt: typeof parsed.rolledBackAt === 'string' ? parsed.rolledBackAt : null,
      extras: Object.keys(extras).length > 0 ? extras : undefined,
    };
  } catch {
    return null;
  }
}

// ───────────────────── beliefs 投影写入的乐观锁 CAS（C5）─────────────────────

/** beliefs 投影 CAS 冲突后的整事务重试上限（与 concept-belief.service 的 3 次口径一致） */
export const BELIEF_PROJECTION_CAS_MAX_ATTEMPTS = 3;

export type BeliefProjectionCasConflictReason = 'version_mismatch';

/**
 * beliefs 投影的乐观锁写回参数（concept-consolidator apply 的 merge/drop 用）。
 * 语义与旧 upsert 等价，唯一差别是「行仍存在时必须 version === expectedVersion 才更新」：
 *  - 命中 1 行 → 写 payload + version+1 + generatedAt；
 *  - 行不存在 → 用 create 建行（保留旧 upsert 的无行创建语义）；
 *  - 行存在但 version 不匹配 / 并发创建撞唯一约束 → 抛 BeliefProjectionCasConflictError（绝不覆盖）。
 */
export interface BeliefProjectionCasWriteArgs {
  projectionKey: string;
  expectedVersion: number;
  update: { payload: string; version: { increment: number }; generatedAt: Date };
  create: {
    id: string;
    projectionKey: string;
    userId: string;
    scope: string;
    pathId: string | null;
    version: number;
    payload: string;
    generatedAt: Date;
  };
}

/** CAS 冲突码：用于跨模块/跨 fake 判定，不依赖可变的 message 文案 */
export const BELIEF_PROJECTION_CAS_CONFLICT_CODE = 'BELIEF_PROJECTION_CAS_CONFLICT';

/** beliefs 投影 CAS 冲突（version 已被并发方推进 / 并发创建 / CAS 能力缺失）。调用方据此重试整事务或失败返回。 */
export class BeliefProjectionCasConflictError extends Error {
  readonly code = BELIEF_PROJECTION_CAS_CONFLICT_CODE;
  readonly reason: BeliefProjectionCasConflictReason;
  constructor(
    message: string,
    reason: BeliefProjectionCasConflictReason = 'version_mismatch',
    options: { cause?: unknown } = {},
  ) {
    super(message);
    this.name = 'BeliefProjectionCasConflictError';
    this.reason = reason;
    if (options.cause !== undefined) (this as unknown as { cause?: unknown }).cause = options.cause;
  }
}

export function isBeliefProjectionCasConflict(error: unknown): error is BeliefProjectionCasConflictError {
  if (error instanceof BeliefProjectionCasConflictError) return true;
  return (error as { code?: unknown } | null | undefined)?.code === BELIEF_PROJECTION_CAS_CONFLICT_CODE;
}

/** Prisma 唯一约束冲突（P2002）判定：只用于把 create 分支的并发冲突翻译成 CAS 冲突 */
export function isPrismaUniqueConstraintError(error: unknown): boolean {
  if ((error as { code?: unknown } | null | undefined)?.code === 'P2002') return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /P2002|Unique constraint failed/i.test(message);
}

/** Prisma「按条件未找到记录」（P2025）判定：兼容回退的 upsert where+version 不命中时的错误 */
export function isPrismaRecordNotFoundError(error: unknown): boolean {
  if ((error as { code?: unknown } | null | undefined)?.code === 'P2025') return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /P2025|Record not found|Record to update not found/i.test(message);
}

/** 真实 DB 的 beliefs 投影读写面（Prisma learner_projections delegate 的最小结构） */
export interface BeliefProjectionCasDelegate {
  updateMany: (args: {
    where: { projectionKey: string; version: number };
    data: BeliefProjectionCasWriteArgs['update'];
  }) => Promise<{ count: number }>;
  create: (args: { data: BeliefProjectionCasWriteArgs['create'] }) => Promise<unknown>;
}

/**
 * 真正的 DB 级 beliefs 投影 CAS：
 *  1) updateMany where {projectionKey, version: expectedVersion} 命中 1 行 → 完成；
 *  2) 未命中 → 走 create 分支（保留旧 upsert 的无行创建语义）：
 *     - 行确实不存在 → 建行成功；
 *     - 行存在但 version 已前进 / 并发方刚好建行 → 唯一约束（P2002）→ 抛 CAS 冲突，
 *       由调用方重试整事务，绝不静默覆盖并发写入。
 */
export async function casWriteProjectionWithDelegate(
  delegate: BeliefProjectionCasDelegate,
  args: BeliefProjectionCasWriteArgs,
): Promise<void> {
  const updated = await delegate.updateMany({
    where: { projectionKey: args.projectionKey, version: args.expectedVersion },
    data: args.update,
  });
  if (updated.count === 1) return;
  try {
    await delegate.create({ data: args.create });
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      throw new BeliefProjectionCasConflictError(
        `beliefs 投影 CAS 冲突：期望 version=${args.expectedVersion}，但行已存在（版本已前进或并发创建）：${args.projectionKey}`,
        'version_mismatch',
        { cause: error },
      );
    }
    throw error;
  }
}
