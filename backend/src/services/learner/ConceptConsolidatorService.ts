import {
  applyKeyMergeImpl,
  applyKeyDropImpl,
  applyConfirmedImpl,
} from './concept-consolidator.apply';
import {
  rejectProposalsImpl,
  listCandidatesImpl,
  listAppliedDropsImpl,
  rollbackMergeImpl,
  listAppliedMergesImpl,
  listAppliedAliasMergesImpl,
  runPreGateImpl,
  readAuditInImpl,
  appendAppliedToAuditInImpl,
  revertMergeImpl,
  revertKeyMergeExtrasImpl,
  recordMergeImpl,
  writeAuditImpl,
  executeAliasMergesImpl,
  recordAliasMergeImpl,
  listAliasMergesImpl,
  revertAliasMergeImpl,
  executeMergesImpl,
} from './concept-consolidator.audit';
/**
 * ConceptConsolidatorService（概念身份归并 · 学习 agent 维护型任务）
 *
 * 问题：系统里**没有任何「概念身份」**——`memory_traces.conceptKey`、`conceptLedger`、
 * 概念信念的 key 全是模型写的自由文本，全靠字符串相等对齐。机械归一化
 * （`normalizeConceptKey`）只能吃掉标点/引号/冒号从句，剩下的语义近义
 * （「回来后的第一眼第一手交给已翻开的书」vs「回来后第一眼第一手交给书」）只有 LLM 能做。
 *
 * 分层边界（**path 隔离不冲突**）：
 * - 记忆层 `memory_traces` 是**用户级、天然跨 path**（遗忘不分路径）→ 身份归并属于这一层。
 * - 概念/结构层（`learner_concept_beliefs` 按 `userId:pathId` 分片、conceptLedger、KC）保持
 *   **path 内隔离**：本服务只改「这俩是不是同一个东西」，不动任何 path 的知识结构，
 *   也不改 `label` 展示（只收敛调度键）。
 *
 * 纪律（照抄 profile-state-review）：LLM 只出**可证伪建议**，合并由代码执行，全程审计可回滚。
 * 分两档：P1 观察（默认，LLM 只出建议）；P2 执行（需要显式开关）。
 * 注意：observe 并非「一个字节都不动」——outlet 3) 的预闸门会在 LLM 之前自动执行**纯字形同形**的
 * 确定性归并（写库、删行、留凭据）。除此之外 observe 不执行任何 LLM 建议。
 *
 * 词面闸门（P2-24 修复，2026-10-06 审计）：yaml rule 7 声明「字面高度接近才给 merges」——
 * 该闸门现在在 `validateConsolidation` 里**决定 merges 成员资格**（词面远距的猜测降级进
 * ambiguous，不再以 confidence>0.8 混进可执行建议）。因此进入 `proposals` 的都是词面已过的，
 * `autoApplicable` 恒为 true；需人工确认的语义远距项不再出现在 proposals，`applyProposals`
 * 也就无法对其执行。
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * outlet（出口，2026-10-07 用户拍板）：「建议 → 人工确认 → 代码执行」的后半环接线。
 * 背景：851 次 LLM 调用、378 条建议（231 autoApplicable）、0 次执行——只建议不执行，
 * 碎片只进不出。本批补三件事：
 *
 * 1) **apply 引擎（事务化）**：`applyKeyMerge(userId, fromKey, toKey)` /
 *    `applyKeyDrop(userId, key)` 在**单个数据库事务**里完成全部 (userId, conceptKey)
 *    键控表面的迁移（盘点与每表语义见 `KEY_MERGE_SURFACE_DOC`），写
 *    `concept:merge:applied` / `concept:drop:applied` 按次凭据（evidenceKey 带目标键、
 *    eventId 为确定性哈希 → 重复 apply 同一对直接返回已执行，防重放），
 *    执行前整行快照同时入 `concept-merge-audits-v1` 审计（mode=apply）与凭据。
 *
 * 2) **双档**：`classifyProposals` 把建议分成 auto / review 两档——
 *    高置信自动档 = `autoApplicable` 且名称完全同形（`conceptFormKey` 归一后相等）→
 *    预闸门里**自动执行**，不等人工；其余（近形/语义近义）进人审队列，
 *    经 admin API（GET candidates / POST apply 确认名单 / POST reject）逐批执行。
 *
 * 3) **预闸门**：LLM observe 触发前先跑确定性归并（纯字形差异：空白/大小写/全半角/
 *    引号/冒号从句），归并后仍有同形残余（= 归并执行失败）→ 本轮**不调 LLM**。
 *    确定性残余不需要也不应该花 LLM 调用。
 */
import { createHash } from 'crypto';
import type { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { enqueueProfileConceptConsolidateJob } from '../jobs/followup-tasks';
import { executeSkillWithResult, auxSkillDefinitionMap } from '../../skills';
import { conceptRegistryService } from './concept-registry.service';
import {
  casWriteProjectionWithDelegate,
  consolidationAuditKey,
  MAX_AUDIT_PROPOSALS,
  MAX_CANDIDATES,
  THROTTLE_HOURS,
  type AppliedConceptAliasMerge,
  type AppliedConceptMerge,
  type BeliefProjectionCasWriteArgs,
  type ConceptCandidate,
  type ConceptConsolidationAudit,
} from './concept-consolidator.types';
import {
  candidateFingerprint,
  conceptFormKey,
  findSameFormGroups,
  validateConsolidation,
} from './concept-consolidator.rules';
import { isJobAbortedOrError, throwIfJobAborted } from '../../core/job-abort';

export * from './concept-consolidator.types';
export * from './concept-consolidator.rules';

/**
 * 动态数据库行 / 投影行：只声明服务实际读取的字段，其余保持 unknown。
 * 审计/回滚与 alias 回填传参是动态 where/data，行形状随表与版本变化——不做隐式宽化断言。
 */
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
  fsrsStability?: number | null;
  fsrsDifficulty?: number | null;
  fsrsLapses?: number | null;
  fsrsReps?: number | null;
  ktMasteryEma?: number | null;
  pathId?: string | null;
  title?: string | null;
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

/**
 * outlet apply 引擎的事务面（B）：一次 apply 的全部表迁移 + 凭据 + 审计快照
 * 必须发生在**同一个数据库事务**里（要么全成、要么全不动）。
 * 缺省实现把交互式事务 client（prisma.$transaction 的回调参数）绑定成这套操作。
 */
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
   * beliefs 投影的乐观锁写回（C5）：updateMany where {projectionKey, version} 命中 1 行才成功；
   * 未命中走 create 分支（保留无行创建语义），create 撞唯一约束抛 CAS 冲突 → apply 重试整事务。
   */
  casWriteProjection: (args: BeliefProjectionCasWriteArgs) => Promise<void>;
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
    casWriteProjection: (args) => casWriteProjectionWithDelegate(
      client.learner_projections as unknown as Parameters<typeof casWriteProjectionWithDelegate>[0],
      args,
    ),
    readAudit: (projectionKey) => client.learner_projections.findUnique({ where: { projectionKey }, select: { payload: true } }),
    writeAudit: (args) => client.learner_projections.upsert(args as Prisma.learner_projectionsUpsertArgs),
    findEvidenceCredential: (args) => client.learner_evidence.findFirst(args as Prisma.learner_evidenceFindFirstArgs),
    createEvidence: (args) => client.learner_evidence.create(args as Prisma.learner_evidenceCreateArgs),
  };
}

export interface ConceptConsolidatorDeps {
  findTraces: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
  updateTrace: (args: Record<string, unknown>) => Promise<unknown>;
  deleteTraces: (args: Record<string, unknown>) => Promise<unknown>;
  findEvidence: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
  findPaths: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
  readAudit: (projectionKey: string) => Promise<{ payload: string } | null>;
  writeAudit: (args: Record<string, unknown>) => Promise<unknown>;
  callSkill: (input: Record<string, unknown>) => Promise<{ success: boolean; output?: unknown; error?: { message?: unknown } | null }>;
  /** 回滚用：按整行快照重建被删除的痕迹 */
  createTraces: (args: Record<string, unknown>) => Promise<unknown>;
  /** 按次留档：写/更新一条归并凭据（幂等） */
  recordMerge: (args: Record<string, unknown>) => Promise<unknown>;
  /** 按次留档：读归并凭据（回滚的权威来源） */
  findMerges: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
  /** alias 策略：解析/创建 canonical 概念身份 */
  resolveConcept: (userId: string, text: string, opts?: { createIfMissing?: boolean }) => Promise<{ conceptId: string } | null>;
  /** alias 策略：登记别名（非破坏） */
  registerAlias: (args: { userId: string; conceptId: string; aliasRaw: string; source: string }) => Promise<{ conceptId: string; registered: boolean }>;
  /** alias 策略：撤销别名（回滚/失败补偿；缺省走 conceptRegistryService.removeAliases） */
  removeAliases?: (userId: string, aliasRaws: string[]) => Promise<unknown>;
  /** alias 策略：批量改指 conceptId（回填/回滚） */
  updateTraceMany: (args: Record<string, unknown>) => Promise<unknown>;
  findMisconceptionRows: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
  updateMisconceptionMany: (args: Record<string, unknown>) => Promise<unknown>;
  /** alias 策略：按次留档（写/读 alias 凭据） */
  recordAliasMerge: (args: Record<string, unknown>) => Promise<unknown>;
  findAliasMerges: (args: Record<string, unknown>) => Promise<ConsolidationRow[]>;
  /** outlet(B)：apply 引擎的事务执行器；缺省 = prisma.$transaction 交互式事务 */
  runTransaction?: RunTransaction;
  /** outlet：回滚 key 级迁移时的补充还原点（证据改指还原 / 误解行重建 / 信念投影还原） */
  updateEvidence?: (args: Record<string, unknown>) => Promise<unknown>;
  createMisconceptionRows?: (args: Record<string, unknown>) => Promise<unknown>;
  writeProjection?: (args: Record<string, unknown>) => Promise<unknown>;
  /** outlet：evidence 凭据 upsert（散键清理凭据的 rolledBackAt 标记走独立 evidenceKey） */
  upsertEvidenceRecord?: (args: Record<string, unknown>) => Promise<unknown>;
}

export const defaultDeps: ConceptConsolidatorDeps = {
  findTraces: (args) => prisma.memory_traces.findMany(args as Prisma.memory_tracesFindManyArgs),
  updateTrace: (args) => prisma.memory_traces.update(args as Prisma.memory_tracesUpdateArgs),
  deleteTraces: (args) => prisma.memory_traces.deleteMany(args as Prisma.memory_tracesDeleteManyArgs),
  createTraces: (args) => prisma.memory_traces.createMany(args as Prisma.memory_tracesCreateManyArgs),
  findEvidence: (args) => prisma.learner_evidence.findMany(args as Prisma.learner_evidenceFindManyArgs),
  findPaths: (args) => prisma.learning_paths.findMany(args as Prisma.learning_pathsFindManyArgs),
  readAudit: (projectionKey) => prisma.learner_projections.findUnique({
    where: { projectionKey },
    select: { payload: true },
  }),
  writeAudit: (args) => prisma.learner_projections.upsert(args as Prisma.learner_projectionsUpsertArgs),
  callSkill: (input) => executeSkillWithResult(auxSkillDefinitionMap['profile-concept-consolidate'], input),
  recordMerge: (args) => prisma.learner_evidence.upsert(args as Prisma.learner_evidenceUpsertArgs),
  findMerges: (args) => prisma.learner_evidence.findMany(args as Prisma.learner_evidenceFindManyArgs),
  resolveConcept: (userId, text, opts) =>
    conceptRegistryService.resolveConcept(userId, text, {
      createIfMissing: opts?.createIfMissing !== false,
      source: 'consolidator',
    }),
  registerAlias: (args) => conceptRegistryService.registerAlias({
    userId: args.userId, conceptId: args.conceptId, aliasRaw: args.aliasRaw, source: 'consolidator',
  }),
  removeAliases: (userId, aliasRaws) => conceptRegistryService.removeAliases(userId, aliasRaws),
  updateTraceMany: (args) => prisma.memory_traces.updateMany(args as Prisma.memory_tracesUpdateManyArgs),
  findMisconceptionRows: (args) => prisma.misconception_ledger.findMany(args as Prisma.misconception_ledgerFindManyArgs),
  updateMisconceptionMany: (args) => prisma.misconception_ledger.updateMany(args as Prisma.misconception_ledgerUpdateManyArgs),
  recordAliasMerge: (args) => prisma.learner_evidence.upsert(args as Prisma.learner_evidenceUpsertArgs),
  findAliasMerges: (args) => prisma.learner_evidence.findMany(args as Prisma.learner_evidenceFindManyArgs),
  runTransaction: <T>(work: (tx: ConsolidationTx) => Promise<T>) =>
    // 审计 N1（2026-10-08）：applyKeyMerge 跨 5 表 + 胜出者整行迁移，大用户可能超
    // prisma 交互式事务缺省 5s——显式放宽到 20s（超时整轮回滚的口径不变，只是不再误伤大用户）。
    prisma.$transaction((client) => work(consolidationTxFrom(client)), { timeout: 20_000, maxWait: 10_000 }),
  updateEvidence: (args) => prisma.learner_evidence.update(args as Prisma.learner_evidenceUpdateArgs),
  createMisconceptionRows: (args) => prisma.misconception_ledger.createMany(args as Prisma.misconception_ledgerCreateManyArgs),
  writeProjection: (args) => prisma.learner_projections.upsert(args as Prisma.learner_projectionsUpsertArgs),
  upsertEvidenceRecord: (args) => prisma.learner_evidence.upsert(args as Prisma.learner_evidenceUpsertArgs),
};

type ParsedConsolidationOutput = Parameters<typeof validateConsolidation>[0]['parsed'];

/**
 * skill 输出是动态 JSON：validateConsolidation 内部逐字段校验（Array.isArray / String 兜底），
 * 这里只把非对象形态收敛成 null（属性读取结果与原先 undefined 等价），不做任何解析/改写。
 */
function asParsedConsolidationOutput(value: unknown): ParsedConsolidationOutput {
  return value !== null && typeof value === 'object'
    ? (value as ParsedConsolidationOutput)
    : null;
}

class ConceptConsolidatorService {
  constructor(private readonly deps: ConceptConsolidatorDeps = defaultDeps) {}

  /** 读取最近一次审计（供后台看准确率）。读不到或载荷损坏一律按「没有审计」处理；预闸门不走这里。 */
  async getAudit(userId: string): Promise<ConceptConsolidationAudit | null> {
    const row = await this.deps.readAudit(consolidationAuditKey(userId));
    if (!row?.payload) return null;
    try {
      return JSON.parse(row.payload) as ConceptConsolidationAudit;
    } catch {
      return null;
    }
  }

  /**
   * 预闸门专用的审计读取：区分「还没有审计」（返回 null）与「审计读不出来」（抛错）。
   *
   * 预闸门靠 `audit.ambiguous` 知道哪些同形对正挂人审。读不出来时若按空审计继续，
   * 就等于绕过人工确认把这些对自动归并（删行、留凭据），所以这里不能像 `getAudit`
   * 那样把读库失败和载荷损坏都吞成 null。
   */
  private async readAuditForGate(userId: string): Promise<ConceptConsolidationAudit | null> {
    const row = await this.deps.readAudit(consolidationAuditKey(userId));
    if (!row?.payload) return null;
    const parsed = JSON.parse(row.payload) as ConceptConsolidationAudit;
    if (!parsed || typeof parsed !== 'object') throw new Error('CONSOLIDATION_AUDIT_CORRUPT');
    return parsed;
  }

  /**
   * 构建候选投影（用户级、跨 path 的活跃概念）。
   * 只带名字与出现次数，**不带掌握度数值**（防 LLM 编数字）。
   */
  async buildProjection(userId: string): Promise<ConceptCandidate[]> {
    const traces = await this.deps.findTraces({
      where: { userId },
      orderBy: [{ lastSeenAt: 'desc' }],
      take: MAX_CANDIDATES * 2,
      select: { conceptKey: true, label: true, source: true, extractionCount: true, lastSeenAt: true },
    });
    const seen = new Set<string>();
    const candidates: ConceptCandidate[] = [];
    for (const trace of traces) {
      const key = String(trace.conceptKey || '').trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      candidates.push({
        conceptKey: key,
        label: String(trace.label || key),
        source: String(trace.source || ''),
        occurrences: Number(trace.extractionCount || 0),
        lastSeenAt: trace.lastSeenAt ? new Date(trace.lastSeenAt).toISOString() : null,
        pathTitles: [],
      });
      if (candidates.length >= MAX_CANDIDATES) break;
    }
    await this.attachOriginPaths(userId, candidates);
    return candidates;
  }

  /** 归属路径（跨 path 是「同词异义」的风险信号，也是有价值的上下文）：best-effort */
  private async attachOriginPaths(userId: string, candidates: ConceptCandidate[]): Promise<void> {
    if (candidates.length === 0) return;
    try {
      const evidence = await this.deps.findEvidence({
        where: { userId, evidenceKey: { in: candidates.map((item) => `review:result:${item.conceptKey}`) }, pathId: { not: null } },
        select: { evidenceKey: true, pathId: true },
        take: MAX_CANDIDATES * 4,
      });
      if (evidence.length === 0) return;
      const pathIds = Array.from(new Set(evidence.map((row) => row.pathId).filter(Boolean) as string[]));
      const paths = pathIds.length > 0
        ? await this.deps.findPaths({ where: { id: { in: pathIds } }, select: { id: true, title: true } })
        : [];
      const titleByPath = new Map(paths.map((row) => [row.id, String(row.title || '')]));
      const byKey = new Map<string, Set<string>>();
      for (const row of evidence) {
        const key = String(row.evidenceKey || '').replace(/^review:result:/, '');
        const title = titleByPath.get(String(row.pathId));
        if (!key || !title) continue;
        const bucket = byKey.get(key) ?? new Set<string>();
        bucket.add(title);
        byKey.set(key, bucket);
      }
      for (const candidate of candidates) {
        candidate.pathTitles = Array.from(byKey.get(candidate.conceptKey) ?? []).slice(0, 3);
      }
    } catch {
      // 归属解析失败不影响归并
    }
  }

  /**
   * 观察/执行一次归并。
   * 默认 observe：LLM 只出建议；唯一的写入是预闸门的纯字形同形确定性归并（见类头 outlet 3)）。
   * `mode: 'apply'` 才会执行建议，且只执行 autoApplicable 的建议。
   */
  async consolidate(
    userId: string,
    options: {
      mode?: 'observe' | 'apply'; force?: boolean; includeNeedsReview?: boolean; now?: Date;
      /** 执行策略：alias（默认，非破坏）/ merge（历史破坏性归并，仅用于回滚旧凭据） */
      strategy?: 'alias' | 'merge';
    } = {},
  ): Promise<ConceptConsolidationAudit | null> {
    // D4-05：后台任务租约丢失后尽早中止，不再归并写库或调用 LLM。
    throwIfJobAborted();
    const mode = options.mode ?? 'observe';
    const now = options.now ?? new Date();
    let candidates = await this.buildProjection(userId);
    if (candidates.length < 2) return null;

    // ── outlet(D) 预闸门：LLM observe 之前先跑确定性归并（2026-10-07 拍板）──
    // 同形残余（空白/大小写/全半角等纯字形差异）与自动档建议（autoApplicable + 完全同形）
    // 都不需要语义判断，也就不需要 LLM——先确定性吃掉，归并后重建候选。
    // 挂人审队列（ambiguous）的同形对被 runPreGate 明确跳过（恒为人审项）。
    throwIfJobAborted();
    const preGate = await this.runPreGate(userId, candidates);
    if (preGate.auditUnavailable) {
      // 审计读不出来：人审队列、驳回留痕、已执行抑制集都无从得知。本轮既不归并也不调 LLM——
      // 否则会拿一份「不知道历史」的新审计覆盖旧审计（人审队列与驳回记录随之丢失）。
      return null;
    }
    if (preGate.merged > 0) {
      throwIfJobAborted();
      candidates = await this.buildProjection(userId);
      if (candidates.length < 2) return await this.getAudit(userId);
    }
    // 闸门：归并后仍有**阻断性**同形残余 → 本轮不调 LLM（确定性残余不该花模型调用）。
    // 「阻断性」= 该组的同形对并非全部挂在人审队列——挂队对是「留人工的决定」而非失败残余，
    // 不阻断 observe（否则人工出队前该用户 observe 全部停摆）；预闸门也不会碰它们。
    const residualGroups = findSameFormGroups(candidates).filter((group) => {
      // 组内 form key 一次性预计算（旧口径每对比较重复算 2 次）
      const forms = group.variants.map((variant) => conceptFormKey(variant));
      return forms.some((fv, index) =>
        forms.slice(index + 1).some((fo) => {
          const pairKey = fv < fo ? `${fv}\u0001${fo}` : `${fo}\u0001${fv}`;
          return !preGate.queuedPairKeys.has(pairKey);
        }));
    });
    if (residualGroups.length > 0) {
      logger.warn('[profile-concept-consolidate] 预闸门：同形残余未清零，本轮不调 LLM', {
        userId,
        residualFamilies: residualGroups.map((group) => group.variants),
      });
      return await this.getAudit(userId);
    }

    const fingerprint = candidateFingerprint(candidates);
    const previous = await this.getAudit(userId);
    if (!options.force && previous
      && previous.projectionFingerprint === fingerprint
      && now.getTime() - new Date(previous.generatedAt).getTime() < THROTTLE_HOURS * 3600_000) {
      return previous;
    }

    let parsed: unknown = null;
    try {
      throwIfJobAborted();
      const result = await this.deps.callSkill({
        candidates: candidates.map((item) => ({
          conceptKey: item.conceptKey,
          occurrences: item.occurrences,
          pathTitles: item.pathTitles,
        })),
        canonicalWhitelist: Array.from(new Set((previous?.proposals ?? []).map((item) => item.canonical))),
        aliasMap: Object.fromEntries(
          (previous?.proposals ?? []).flatMap((item) => item.aliases.map((alias) => [alias, item.canonical])),
        ),
      });
      if (!result?.success) throw new Error(String(result?.error?.message || 'profile-concept-consolidate failed'));
      parsed = result.output;
    } catch (error) {
      if (isJobAbortedOrError(error)) throw error;
      logger.warn('[profile-concept-consolidate] 归并建议生成失败（不改动任何数据）', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
      return previous ?? null;
    }
    throwIfJobAborted();

    // 人审驳回留痕（R7）：merge/对类按 canonical 抑制、散键清理按键抑制——不再重复给出。
    // 复核补全：merge-proposal 的别名一并抑制（反向建议——原别名作 canonical——同样不再出现）；
    // ambiguous-pair 的 (a,b) 对整对抑制（任一方向同形匹配）；已在人审队列的对不重复提出。
    const rejected = previous?.rejected ?? [];
    const validated = validateConsolidation({
      candidates,
      parsed: asParsedConsolidationOutput(parsed),
      // P1-17：上一轮已执行的 canonical 不再重复建议（此前只在注释里声称「防重复」，无代码落点）
      appliedCanonicals: [
        ...(previous?.appliedMerges ?? []).map((item) => item.canonical),
        ...(previous?.appliedAliasMerges ?? []).map((item) => item.canonical),
      ],
      rejectedCanonicals: rejected.flatMap((item) => {
        if (item.kind === 'drop') return [];
        if (item.kind === 'merge-proposal') return [item.canonical ?? '', ...(item.aliases ?? [])];
        return [item.a ?? ''];
      }).filter(Boolean),
      rejectedPairs: rejected
        .filter((item) => item.kind === 'ambiguous-pair')
        .map((item) => ({ a: item.a ?? '', b: item.b ?? '' }))
        .filter((pair) => pair.a && pair.b),
      pendingAmbiguousPairs: (previous?.ambiguous ?? []).map((item) => ({ a: item.a, b: item.b })),
      rejectedDrops: rejected
        .filter((item) => item.kind === 'drop')
        .map((item) => item.conceptKey ?? '')
        .filter(Boolean),
    });
    // 执行策略：alias（默认，非破坏：登记别名 + 改指 conceptId）/ merge（历史破坏性归并，仅用于回滚旧凭据）
    const strategy = options.strategy ?? 'alias';
    throwIfJobAborted();
    const appliedAlias: AppliedConceptAliasMerge[] = mode === 'apply' && strategy === 'alias'
      ? await this.executeAliasMerges(userId, validated.proposals, { includeNeedsReview: options.includeNeedsReview === true })
      : [];
    const applied: AppliedConceptMerge[] = mode === 'apply' && strategy === 'merge'
      ? await this.executeMerges(userId, validated.proposals, { includeNeedsReview: options.includeNeedsReview === true })
      : [];

    const appliedKeys = new Set([
      ...applied.map((item) => item.canonical),
      ...appliedAlias.map((item) => item.canonical),
    ]);
    const audit: ConceptConsolidationAudit = {
      schemaVersion: 'concept-merge-audits-v1',
      generatedAt: now.toISOString(),
      mode,
      projectionFingerprint: fingerprint,
      candidateCount: candidates.length,
      proposals: validated.proposals.slice(0, MAX_AUDIT_PROPOSALS),
      ambiguous: [...validated.ambiguous, ...(previous?.ambiguous ?? [])].slice(0, 400),
      dropCandidates: [...validated.dropCandidates, ...(previous?.dropCandidates ?? [])].slice(0, 100),
      appliedMerges: [...applied, ...(previous?.appliedMerges ?? [])].slice(0, 100),
      appliedAliasMerges: [...appliedAlias, ...(previous?.appliedAliasMerges ?? [])].slice(0, 100),
      appliedDrops: previous?.appliedDrops ?? [],
      rejected,
      stats: {
        candidates: candidates.length,
        proposed: validated.proposals.length,
        autoApplicable: validated.proposals.filter((item) => item.autoApplicable).length,
        applied: applied.length + appliedAlias.length,
        deleted: applied.reduce((sum, item) => sum + item.deletedRows.length, 0),
        aliasesRegistered: appliedAlias.reduce((sum, item) => sum + (item.registeredAliases?.length ?? item.aliases.length), 0),
        rowsRepointed: appliedAlias.reduce((sum, item) => sum + item.touchedRows.length, 0),
        dropped: previous?.stats?.dropped ?? 0,
        rejected: rejected.length,
      },
    };

    throwIfJobAborted();
    await this.writeAudit(userId, audit);

    logger.info('[profile-concept-consolidate] 归并审计已记录', {
      userId,
      mode,
      candidates: candidates.length,
      proposed: audit.stats.proposed,
      autoApplicable: audit.stats.autoApplicable,
      applied: audit.stats.applied,
      deleted: audit.stats.deleted,
    });

    // 执行过的规范键：后续建议里不再重复出现。
    // P1-17 修正（2026-10-06 审计）：此前的注释声称「whitelist 已写入 payload 防重复建议」，
    // 但代码里既没有 whitelist 过滤，payload 里的 canonicalWhitelist/aliasMap 也取自
    // previous.proposals（待办建议）而非已执行 canonical——注释与实现不符。实际过滤落在
    // validateConsolidation(appliedCanonicals) 里（见该函数注释与 consolidate 调用点）。
    if (appliedKeys.size > 0) {
      logger.info('[profile-concept-consolidate] 已执行归并', { userId, canonicalKeys: Array.from(appliedKeys) });
    }

    return audit;
  }

  /**
   * 执行选中的归并建议（后台「一键 apply」的落点）。
   * - 只处理审计里真实存在的建议（名单由前端勾选，服务端再校验一次）；
   * - 默认只执行 `autoApplicable`，`includeNeedsReview` 才允许人工强行执行需确认项；
   * - 每条的胜出者合并前整行 + 被删行整行都写进审计，`rollbackMerge` 可还原。
   */
  async applyProposals(
    userId: string,
    canonicals: string[],
    options: { includeNeedsReview?: boolean; strategy?: 'alias' | 'merge' } = {},
  ): Promise<{ audit: ConceptConsolidationAudit | null; applied: number; skipped: string[] }> {
    const audit = await this.getAudit(userId);
    if (!audit) return { audit: null, applied: 0, skipped: [] };
    const wanted = new Set(canonicals.map((item) => String(item || '').trim()).filter(Boolean));
    const skipped: string[] = [];
    const executable = audit.proposals.filter((proposal) => {
      if (!wanted.has(proposal.canonical)) return false;
      if (!proposal.autoApplicable && !options.includeNeedsReview) {
        skipped.push(proposal.canonical);
        return false;
      }
      return true;
    });
    for (const canonical of wanted) {
      if (!audit.proposals.some((proposal) => proposal.canonical === canonical)) skipped.push(canonical);
    }
    if (executable.length === 0) return { audit, applied: 0, skipped };

    // 默认 alias（非破坏）；merge 仅用于回滚历史破坏性凭据的场景
    const strategy = options.strategy ?? 'alias';
    const appliedAlias: AppliedConceptAliasMerge[] = strategy === 'alias'
      ? await this.executeAliasMerges(userId, executable, { includeNeedsReview: options.includeNeedsReview === true })
      : [];
    const applied: AppliedConceptMerge[] = strategy === 'merge'
      ? await this.executeMerges(userId, executable, { includeNeedsReview: options.includeNeedsReview === true })
      : [];
    // 只移除本次**实际执行成功**的 canonical；失败项保留在待办里，允许修正后重试。
    const appliedCanonicals = new Set([...applied, ...appliedAlias].map((item) => item.canonical));
    for (const proposal of executable) {
      if (!appliedCanonicals.has(proposal.canonical)) skipped.push(proposal.canonical);
    }
    const next: ConceptConsolidationAudit = {
      ...audit,
      mode: 'apply',
      generatedAt: new Date().toISOString(),
      appliedMerges: [...applied, ...audit.appliedMerges].slice(0, 100),
      appliedAliasMerges: [...appliedAlias, ...(audit.appliedAliasMerges ?? [])].slice(0, 100),
      proposals: audit.proposals.filter((proposal) => !appliedCanonicals.has(proposal.canonical)),
      stats: {
        ...audit.stats,
        applied: audit.stats.applied + applied.length + appliedAlias.length,
        deleted: audit.stats.deleted + applied.reduce((sum, item) => sum + item.deletedRows.length, 0),
        aliasesRegistered: (audit.stats.aliasesRegistered ?? 0) + appliedAlias.reduce((sum, item) => sum + (item.registeredAliases?.length ?? item.aliases.length), 0),
        rowsRepointed: (audit.stats.rowsRepointed ?? 0) + appliedAlias.reduce((sum, item) => sum + item.touchedRows.length, 0),
      },
    };
    await this.writeAudit(userId, next);
    logger.info('[profile-concept-consolidate] 归并已执行', {
      userId,
      strategy,
      applied: applied.length + appliedAlias.length,
      skipped: skipped.length,
    });
    return { audit: next, applied: applied.length + appliedAlias.length, skipped };
  }

  // ───────────────────── outlet：apply 引擎（B，事务化 + 幂等）─────────────────────

  private txRunner(): RunTransaction {
    return this.deps.runTransaction ?? defaultDeps.runTransaction!;
  }

  /** 确定性幂等键：同一对 (userId, fromKey, toKey) 恒等 → 重放探测/唯一约束双保险 */
  static keyMergeEventId(userId: string, fromKey: string, toKey: string): string {
    return `mgm_${createHash('sha1').update(`${userId}\u0001${fromKey}\u0001${toKey}`).digest('hex').slice(0, 16)}`;
  }

  static keyDropEventId(userId: string, key: string): string {
    return `mgd_${createHash('sha1').update(`${userId}\u0001${key}`).digest('hex').slice(0, 16)}`;
  }

  static isUniqueViolation(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return /P2002|UNIQUE constraint failed|unique constraint/i.test(message);
  }

  /**
   * key 级归并执行器（outlet B）。事务内完成：
   * memory_traces 双行并一行（语义见 buildKeyMergeFields / KEY_MERGE_SURFACE_DOC）
   * → learner_evidence 证据改指（保留双方）→ misconception_ledger 改指/并入
   * → beliefs 投影条目并入 → 按次凭据（concept:merge:applied，evidenceKey 带目标键）
   * → 审计快照（concept-merge-audits-v1，mode=apply）。全部成功才提交，任一步失败整体回滚。
   *
   * 幂等：eventId 为 (userId, fromKey, toKey) 的确定性哈希，凭据先查后 create，
   * @@unique([eventId, evidenceKey]) 兜住并发重放——重复 apply 同一对直接返回 already_applied。
   */
  applyKeyMerge(...args: Parameters<OmitThisParameter<typeof applyKeyMergeImpl>>) { return applyKeyMergeImpl.apply(this, args); }
  applyKeyDrop(...args: Parameters<OmitThisParameter<typeof applyKeyDropImpl>>) { return applyKeyDropImpl.apply(this, args); }
  applyConfirmed(...args: Parameters<OmitThisParameter<typeof applyConfirmedImpl>>) { return applyConfirmedImpl.apply(this, args); }
  rejectProposals(...args: Parameters<OmitThisParameter<typeof rejectProposalsImpl>>) { return rejectProposalsImpl.apply(this, args); }
  listCandidates(...args: Parameters<OmitThisParameter<typeof listCandidatesImpl>>) { return listCandidatesImpl.apply(this, args); }
  listAppliedDrops(...args: Parameters<OmitThisParameter<typeof listAppliedDropsImpl>>) { return listAppliedDropsImpl.apply(this, args); }
  rollbackMerge(...args: Parameters<OmitThisParameter<typeof rollbackMergeImpl>>) { return rollbackMergeImpl.apply(this, args); }
  listAppliedMerges(...args: Parameters<OmitThisParameter<typeof listAppliedMergesImpl>>) { return listAppliedMergesImpl.apply(this, args); }
  listAppliedAliasMerges(...args: Parameters<OmitThisParameter<typeof listAppliedAliasMergesImpl>>) { return listAppliedAliasMergesImpl.apply(this, args); }
  private runPreGate(...args: Parameters<OmitThisParameter<typeof runPreGateImpl>>) { return runPreGateImpl.apply(this, args); }
  private readAuditIn(...args: Parameters<OmitThisParameter<typeof readAuditInImpl>>) { return readAuditInImpl.apply(this, args); }
  private appendAppliedToAuditIn(...args: Parameters<OmitThisParameter<typeof appendAppliedToAuditInImpl>>) { return appendAppliedToAuditInImpl.apply(this, args); }
  private revertMerge(...args: Parameters<OmitThisParameter<typeof revertMergeImpl>>) { return revertMergeImpl.apply(this, args); }
  private revertKeyMergeExtras(...args: Parameters<OmitThisParameter<typeof revertKeyMergeExtrasImpl>>) { return revertKeyMergeExtrasImpl.apply(this, args); }
  private recordMerge(...args: Parameters<OmitThisParameter<typeof recordMergeImpl>>) { return recordMergeImpl.apply(this, args); }
  private writeAudit(...args: Parameters<OmitThisParameter<typeof writeAuditImpl>>) { return writeAuditImpl.apply(this, args); }
  private executeAliasMerges(...args: Parameters<OmitThisParameter<typeof executeAliasMergesImpl>>) { return executeAliasMergesImpl.apply(this, args); }
  private recordAliasMerge(...args: Parameters<OmitThisParameter<typeof recordAliasMergeImpl>>) { return recordAliasMergeImpl.apply(this, args); }
  private listAliasMerges(...args: Parameters<OmitThisParameter<typeof listAliasMergesImpl>>) { return listAliasMergesImpl.apply(this, args); }
  private revertAliasMerge(...args: Parameters<OmitThisParameter<typeof revertAliasMergeImpl>>) { return revertAliasMergeImpl.apply(this, args); }
  private executeMerges(...args: Parameters<OmitThisParameter<typeof executeMergesImpl>>) { return executeMergesImpl.apply(this, args); }
  refreshInBackground(userId: string): void {
    // 迁移前是进程内 runBackgroundTask（inflight Map 去重）：重启即丢。
    // 现入 durable 队列课后跟进泳道（周内分钟桶去重 + 教学会话归属上下文）。
    void enqueueProfileConceptConsolidateJob(userId).catch((error: unknown) => {
      const message = error && typeof error === 'object' && 'message' in error
        ? String((error as { message?: unknown }).message || String(error))
        : String(error);
      logger.warn('[profile-concept-consolidate] 后台观察入队失败（fail-open）', { userId, error: message });
    });
  }
}

export const conceptConsolidatorService = new ConceptConsolidatorService();
export { ConceptConsolidatorService };
export default conceptConsolidatorService;
