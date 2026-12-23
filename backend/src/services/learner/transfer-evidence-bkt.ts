/**
 * P2 evidence → BKT reducer（通用，不针对具体课例）。
 *
 * 资格（只按 LLM 字段 + 结构/引用过滤，不做语义重判）：verified truthCard、active、independent、
 * level∈{near,far}、correct 为 boolean、conf≥.70；正向=correct:true 且无 wrongConcept；
 * 负向=correct:false 且带非空 wrongConcept（confirmed wrongConcept；teacherInduced/addressed 不计）。
 * 同一 learner message × 同一 KC 只产 1 个观测（far > near，再 confidence 高者；正/负同 KC 冲突 → 0 观测）。
 * 账本按 evidenceId 幂等；evidence 被重判后不再 eligible → 通过 appliedEvidenceLedger 撤销并重放（C4）。
 *
 * 另外按 evidence 所在 task/session 校验：task 已开（有 active/completed session）、kcId∈该 task 的
 * taskKcLinks（无该 task 链接记录时退回同 path 的 taskKcLinks 并集，并记 diagnostics）、
 * 概念身份 level=kc（hub/concept 永不获 BKT）、conceptId 与 kcName 指向同一概念；难度档位只读
 * concept-load 缓存（LLM 判定），缺档位走 medium。
 */
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import {
  conceptBeliefService,
  resolveBktParamsForDifficulty,
  type ConceptObservation,
} from './concept-belief.service';

export const TRANSFER_EVIDENCE_BKT_MIN_CONFIDENCE = 0.7;
const TRANSFER_LEVELS = new Set(['near', 'far']);
const CONCEPT_LOAD_CACHE_PREFIX = 'concept-load-profiles-v1'; // 与 services/memory/concept-load.service 的只读缓存键同口径
const CONCEPT_LOAD_TTL_MS = 90 * 86400_000;

export interface TransferEvidenceBktObservation extends ConceptObservation {
  evidenceId: string;
  conceptKey: string;
  observed: boolean;
}

export interface TransferEvidenceBktSelection {
  observations: TransferEvidenceBktObservation[];
  skippedReasons: Record<string, number>;
}

export interface ConceptIdentity {
  id: string;
  canonicalLabel: string;
  level: string;
}

/** 纯函数选择所需的最小校验上下文（由 applyActiveTransferEvidenceToBeliefs 从 DB 只读装配）。 */
export interface TransferEvidenceBktScope {
  /** taskId → 该 task 的 taskKcLinks.linkedKCs（只有链接记录带 taskId 的任务才有键） */
  linkedKcIdsByTaskId: Record<string, string[]>;
  /** 同 path 全部 taskKcLinks 的 KC 并集（task 自身没有链接记录时的兼容回退） */
  pathLinkedKcIds: string[];
  /** 有 active/completed teaching_session 的 taskId（已开 task） */
  openedTaskIds: string[];
  taskIdBySession: Record<string, string>;
  conceptsById: Record<string, ConceptIdentity>;
  conceptsByLabel: Record<string, ConceptIdentity>;
  tierByConceptKey: Record<string, 'easy' | 'medium' | 'hard'>;
  diagnostics: string[];
}

export interface TransferEvidenceBktRow {
  id: string;
  payload: string | null | undefined;
  taskId?: string | null;
  sessionId?: string | null;
  recordClass?: string | null;
}

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parsePayload(raw: unknown): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(String(raw ?? ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

const LEVEL_RANK: Record<string, number> = { near: 1, far: 2 };

interface BktCandidate {
  groupKey: string;
  observation: TransferEvidenceBktObservation;
  levelRank: number;
  confidence: number;
}

function isStrongerCandidate(next: BktCandidate, prev: BktCandidate): boolean {
  if (next.levelRank !== prev.levelRank) return next.levelRank > prev.levelRank;
  return next.confidence > prev.confidence;
}

/**
 * 纯函数：从 learner_evidence 行中选出允许驱动 BKT 的观测。
 * 不合格的行不报错、只记 skippedReasons；同 evidenceId 只留一次；同 message+kc+polarity 多 criterion 合并为 1 个。
 * scope 缺省时只做字段/结构过滤（不校验 task/hub）；apply 路径总会传入 scope。
 */
export function selectTransferEvidenceBktObservations(
  rows: TransferEvidenceBktRow[],
  scope?: TransferEvidenceBktScope | null,
): TransferEvidenceBktSelection {
  const groups = new Map<string, BktCandidate>();
  const skippedReasons: Record<string, number> = {};
  const seen = new Set<string>();
  for (const row of rows) {
    const id = String(row?.id ?? '').trim();
    if (!id) { bump(skippedReasons, 'missing-row-id'); continue; }
    if (typeof row?.recordClass === 'string' && row.recordClass && row.recordClass !== 'evidence') { bump(skippedReasons, 'record-class-not-evidence'); continue; }
    const payload = parsePayload(row?.payload);
    if (!payload) { bump(skippedReasons, 'invalid-payload'); continue; }
    if (payload.status !== 'active') { bump(skippedReasons, 'not-active'); continue; }
    if (payload.truthCardSourceStatus !== 'verified') { bump(skippedReasons, 'truthcard-not-verified'); continue; }
    if (payload.independent !== true) { bump(skippedReasons, 'not-independent'); continue; }
    const correct = payload.correct;
    if (correct !== true && correct !== false) { bump(skippedReasons, 'correct-invalid'); continue; }
    if (typeof payload.level !== 'string' || !TRANSFER_LEVELS.has(payload.level)) { bump(skippedReasons, 'level-not-transfer'); continue; }
    const wrongRaw = payload.wrongConcept;
    const wrong = typeof wrongRaw === 'string' ? wrongRaw.trim() : '';
    if (correct === true) {
      if (wrong || (wrongRaw !== null && wrongRaw !== undefined && wrongRaw !== '')) { bump(skippedReasons, 'wrong-concept'); continue; }
    } else {
      if (!wrong) { bump(skippedReasons, 'negative-without-wrong-concept'); continue; }
      if (payload.teacherInduced === true) { bump(skippedReasons, 'teacher-induced-wrong'); continue; }
      if (payload.repairStatus === 'addressed' || payload.wrongConceptRepairStatus === 'addressed') { bump(skippedReasons, 'wrong-concept-addressed'); continue; }
    }
    const confidence = typeof payload.confidence === 'number' ? payload.confidence : Number.NaN;
    if (!Number.isFinite(confidence) || confidence < TRANSFER_EVIDENCE_BKT_MIN_CONFIDENCE) { bump(skippedReasons, 'confidence-below-threshold'); continue; }
    const kcName = str(payload.kcName);
    if (!kcName) { bump(skippedReasons, 'missing-concept-key'); continue; }
    const kcId = str(payload.kcId);
    let concept: ConceptIdentity | undefined;
    if (scope) {
      const direct = str(payload.conceptId);
      const byId = direct ? scope.conceptsById[direct] : undefined;
      const byName = scope.conceptsByLabel[kcName];
      if (byId && byName && byId.id !== byName.id) { bump(skippedReasons, 'concept-identity-conflict'); continue; }
      concept = byId ?? byName;
      if (concept && concept.level !== 'kc') { bump(skippedReasons, 'hub-concept'); continue; }
    }
    const conceptKey = (concept?.canonicalLabel || kcName).trim();
    if (!conceptKey) { bump(skippedReasons, 'missing-concept-key'); continue; }
    if (seen.has(id)) { bump(skippedReasons, 'duplicate-evidence-id'); continue; }
    seen.add(id);
    if (scope) {
      if (!kcId) { bump(skippedReasons, 'missing-kc-id'); continue; }
      const taskId = str(payload.taskId) || str(row.taskId) || (row.sessionId ? str(scope.taskIdBySession[String(row.sessionId)]) : '');
      if (!taskId) { bump(skippedReasons, 'task-id-missing'); continue; }
      if (!scope.openedTaskIds.includes(taskId)) { bump(skippedReasons, 'task-not-opened'); continue; }
      const linked = scope.linkedKcIdsByTaskId[taskId];
      const allowed = linked && linked.length > 0 ? linked : scope.pathLinkedKcIds;
      if (!allowed || allowed.length === 0) { bump(skippedReasons, 'task-kc-links-missing'); continue; }
      if (!allowed.includes(kcId)) { bump(skippedReasons, 'kc-not-linked-to-task'); continue; }
      if (linked && linked.length > 0 && !scope.pathLinkedKcIds.includes(kcId)) { bump(skippedReasons, 'kc-not-in-path-links'); continue; }
    }
    const observed = correct === true;
    const quote = payload.quote && typeof payload.quote === 'object' ? payload.quote as Record<string, unknown> : null;
    const rawMessageId = quote?.messageId;
    const messageId = (typeof rawMessageId === 'number' || typeof rawMessageId === 'string') ? String(rawMessageId).trim() : '';
    // 没有 messageId 的旧/异常行退回按 evidence.id 去重（不把未知来源强并在一起）。
    const groupKey = messageId
      ? 'message:' + messageId + ':kc:' + (kcId || conceptKey) + ':polarity:' + (observed ? 'pos' : 'neg')
      : 'evidence:' + id;
    const candidate: BktCandidate = {
      groupKey,
      observation: { evidenceId: id, conceptKey, observed },
      levelRank: LEVEL_RANK[String(payload.level)] ?? 0,
      confidence,
    };
    const previous = groups.get(groupKey);
    if (previous) {
      bump(skippedReasons, 'duplicate-message-kc');
      if (isStrongerCandidate(candidate, previous)) groups.set(groupKey, candidate);
      continue;
    }
    groups.set(groupKey, candidate);
  }
  // 同一 KC 同时存在正/负 active 证据 → 冲突，零观测（不当负、不 latest-wins）。
  const byConcept = new Map<string, BktCandidate[]>();
  for (const candidate of groups.values()) {
    const list = byConcept.get(candidate.observation.conceptKey) ?? [];
    list.push(candidate);
    byConcept.set(candidate.observation.conceptKey, list);
  }
  for (const list of byConcept.values()) {
    const hasPositive = list.some((item) => item.observation.observed === true);
    const hasNegative = list.some((item) => item.observation.observed === false);
    if (!hasPositive || !hasNegative) continue;
    for (const item of list) {
      bump(skippedReasons, 'conflicting-polarity');
      groups.delete(item.groupKey);
    }
  }
  return { observations: Array.from(groups.values()).map((group) => group.observation), skippedReasons };
}

function tierBand(tier: 'easy' | 'medium' | 'hard'): 'low' | 'medium' | 'high' {
  return tier === 'easy' ? 'low' : tier === 'hard' ? 'high' : 'medium';
}

function withTier(observation: TransferEvidenceBktObservation, scope: TransferEvidenceBktScope): TransferEvidenceBktObservation {
  const wanted = scope.tierByConceptKey[observation.conceptKey] ?? 'medium';
  const { params, tier } = resolveBktParamsForDifficulty(tierBand(wanted));
  return { ...observation, tier, params };
}

/** 只读装配校验上下文：path.taskKcLinks、已开 task 的 session、概念身份（level）、concept-load 难度缓存。 */
export async function loadTransferEvidenceBktScope(
  userId: string,
  pathId: string,
  rows: TransferEvidenceBktRow[],
): Promise<TransferEvidenceBktScope> {
  const diagnostics: string[] = [];
  const pathLinkedKcIds: string[] = [];
  const linkedKcIdsByTaskId: Record<string, string[]> = {};
  // DB 读失败向上抛（apply 会 fail-open 跳过本轮、不撤销），只把模板 JSON 损坏记为诊断。
  const pathRow = await prisma.learning_paths.findUnique({ where: { id: pathId }, select: { aiPromptTemplate: true } });
  try {
    const template: unknown = pathRow?.aiPromptTemplate ? JSON.parse(String(pathRow.aiPromptTemplate)) : {};
    const annotation = (template && typeof template === 'object' ? (template as { kcAnnotation?: unknown }).kcAnnotation : null) as { taskKcLinks?: unknown } | null;
    const links = annotation && Array.isArray(annotation.taskKcLinks) ? annotation.taskKcLinks : [];
    const seen = new Set<string>();
    for (const link of links) {
      const record = (link && typeof link === 'object' ? link : {}) as Record<string, unknown>;
      const rawIds = Array.isArray(record.linkedKCs) ? record.linkedKCs : Array.isArray(record.linkedKC) ? record.linkedKC : Array.isArray(record.kcIds) ? record.kcIds : Array.isArray(record.kcs) ? record.kcs : [];
      const kcIds = rawIds.map((item) => str(item)).filter(Boolean);
      if (kcIds.length === 0) continue;
      for (const kcId of kcIds) if (!seen.has(kcId)) { seen.add(kcId); pathLinkedKcIds.push(kcId); }
      const taskId = str(record.taskId);
      if (taskId) linkedKcIdsByTaskId[taskId] = Array.from(new Set([...(linkedKcIdsByTaskId[taskId] ?? []), ...kcIds]));
    }
  } catch {
    diagnostics.push('path-prompt-template-invalid');
  }
  const taskIds = new Set<string>();
  const sessionIds = new Set<string>();
  const directConceptIds = new Set<string>();
  const kcNames = new Set<string>();
  for (const row of rows) {
    const payload = parsePayload(row?.payload) ?? {};
    const taskId = str(payload.taskId) || str(row?.taskId);
    if (taskId) taskIds.add(taskId);
    const sessionId = str(row?.sessionId);
    if (sessionId) sessionIds.add(sessionId);
    const conceptId = str(payload.conceptId);
    if (conceptId) directConceptIds.add(conceptId);
    const kcName = str(payload.kcName);
    if (kcName) kcNames.add(kcName);
  }
  const sessionOr: Array<Record<string, unknown>> = [];
  if (taskIds.size > 0) sessionOr.push({ taskId: { in: Array.from(taskIds) } });
  if (sessionIds.size > 0) sessionOr.push({ id: { in: Array.from(sessionIds) } });
  const sessions = sessionOr.length === 0 ? [] : await prisma.teaching_sessions.findMany({
    where: { userId, status: { in: ['active', 'completed'] }, OR: sessionOr },
    select: { id: true, taskId: true },
    take: 300,
  });
  const openedTaskIds = Array.from(new Set(sessions.map((session) => str(session.taskId)).filter(Boolean)));
  const taskIdBySession: Record<string, string> = {};
  for (const session of sessions) taskIdBySession[String(session.id)] = str(session.taskId);
  const conceptOr: Array<Record<string, unknown>> = [];
  if (directConceptIds.size > 0) conceptOr.push({ id: { in: Array.from(directConceptIds) } });
  if (kcNames.size > 0) conceptOr.push({ canonicalLabel: { in: Array.from(kcNames) } });
  const concepts = conceptOr.length === 0 ? [] : await prisma.concepts.findMany({
    where: { userId, OR: conceptOr },
    select: { id: true, canonicalLabel: true, level: true },
    take: 600,
  });
  const conceptsById: Record<string, ConceptIdentity> = {};
  const conceptsByLabel: Record<string, ConceptIdentity> = {};
  for (const concept of concepts) {
    const identity: ConceptIdentity = { id: String(concept.id), canonicalLabel: str(concept.canonicalLabel), level: str(concept.level) || 'kc' };
    conceptsById[identity.id] = identity;
    if (identity.canonicalLabel) conceptsByLabel[identity.canonicalLabel] = identity;
  }
  const tierByConceptKey: Record<string, 'easy' | 'medium' | 'hard'> = {};
  try {
    const cacheRow = await prisma.learner_projections.findUnique({ where: { projectionKey: CONCEPT_LOAD_CACHE_PREFIX + ':' + userId }, select: { payload: true } });
    const cache = parsePayload(cacheRow?.payload) as { profiles?: Record<string, { label?: unknown; conceptKey?: unknown; difficultyBand?: unknown; judgedAt?: unknown }> } | null;
    const profiles = cache?.profiles && typeof cache.profiles === 'object' ? cache.profiles : {};
    const nowMs = Date.now();
    for (const profile of Object.values(profiles)) {
      const band = profile?.difficultyBand;
      if (band !== 'low' && band !== 'medium' && band !== 'high') continue;
      const judgedAt = typeof profile.judgedAt === 'string' ? new Date(profile.judgedAt).getTime() : Number.NaN;
      if (Number.isFinite(judgedAt) && nowMs - judgedAt >= CONCEPT_LOAD_TTL_MS) continue;
      const tier: 'easy' | 'medium' | 'hard' = band === 'low' ? 'easy' : band === 'high' ? 'hard' : 'medium';
      const label = str(profile.label);
      const conceptKey = str(profile.conceptKey);
      if (label) tierByConceptKey[label] = tier;
      if (conceptKey) tierByConceptKey[conceptKey] = tier;
    }
  } catch {
    diagnostics.push('concept-load-cache-unreadable');
  }
  return { linkedKcIdsByTaskId, pathLinkedKcIds, openedTaskIds, taskIdBySession, conceptsById, conceptsByLabel, tierByConceptKey, diagnostics };
}

export interface TransferEvidenceBktApplyResult {
  rowsScanned: number;
  eligible: number;
  alreadyApplied: number;
  newlyApplied: number;
  /** 因 evidence 被重判（不再 eligible）而撤销的 BKT 观测数 */
  rolledBack: number;
  reconciledEvidenceIds: string[];
  /** 旧版 appliedEvidenceIds 无明细账本，无法精确撤销（保留以防止重复计数） */
  unreconcilableEvidenceIds: string[];
  skippedReasons: Record<string, number>;
  beliefsCreatedOrUpdated: boolean;
  scopeDiagnostics: string[];
}

/**
 * 读取 path 的 transfer:evidence，对账并应用尚未计入的观测到 BKT beliefs。
 * 失败由调用方决定 fail-open（review 不应因 BKT 写入失败而整体失败）。
 */
export async function applyActiveTransferEvidenceToBeliefs(
  userId: string,
  pathId: string,
): Promise<TransferEvidenceBktApplyResult> {
  const rows = await prisma.learner_evidence.findMany({
    where: { userId, pathId, evidenceType: 'transfer:evidence' },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    select: { id: true, payload: true, taskId: true, sessionId: true, recordClass: true },
  });
  const baseEmpty: TransferEvidenceBktApplyResult = {
    rowsScanned: rows.length,
    eligible: 0,
    alreadyApplied: 0,
    newlyApplied: 0,
    rolledBack: 0,
    reconciledEvidenceIds: [],
    unreconcilableEvidenceIds: [],
    skippedReasons: {},
    beliefsCreatedOrUpdated: false,
    scopeDiagnostics: [],
  };
  let scope: TransferEvidenceBktScope;
  try {
    scope = await loadTransferEvidenceBktScope(userId, pathId, rows);
  } catch (error) {
    logger.warn('[transfer-evidence-bkt] scope validation unavailable; skip this round (fail-open)', {
      userId, pathId, error: error instanceof Error ? error.message : String(error),
    });
    return { ...baseEmpty, skippedReasons: rows.length > 0 ? { 'scope-validation-unavailable': rows.length } : {} };
  }
  const selection = selectTransferEvidenceBktObservations(rows, scope);
  const withScope = { ...baseEmpty, eligible: selection.observations.length, skippedReasons: selection.skippedReasons, scopeDiagnostics: scope.diagnostics };
  // 没有 evidence 行时无从对账（不读/不写 beliefs）；有行但全部不再 eligible 时仍要读出账本做撤销。
  if (rows.length === 0) return withScope;
  const observations = selection.observations.map((observation) => withTier(observation, scope));

  const before = await conceptBeliefService.getBeliefs(userId, pathId);
  const applied = new Set<string>(Array.isArray(before?.appliedEvidenceIds) ? before.appliedEvidenceIds : []);
  const ledgerIds = new Set<string>((Array.isArray(before?.appliedEvidenceLedger) ? before.appliedEvidenceLedger : []).map((entry) => entry.evidenceId));
  const eligibleIds = observations.map((observation) => observation.evidenceId);
  const eligibleSet = new Set(eligibleIds);
  const fresh = observations.filter((observation) => !applied.has(observation.evidenceId));
  const stale = Array.from(applied).filter((id) => !eligibleSet.has(id));
  const reconcilable = stale.filter((id) => ledgerIds.has(id));
  const unreconcilable = stale.filter((id) => !ledgerIds.has(id));
  const alreadyApplied = observations.length - fresh.length;
  if (fresh.length === 0 && reconcilable.length === 0) {
    return { ...withScope, alreadyApplied, unreconcilableEvidenceIds: unreconcilable };
  }
  const result = await conceptBeliefService.applyObservations(userId, pathId, fresh, { reconcileEvidenceIds: eligibleIds });
  if (!result) {
    return { ...withScope, alreadyApplied, unreconcilableEvidenceIds: unreconcilable };
  }
  const afterApplied = new Set<string>(Array.isArray(result.appliedEvidenceIds) ? result.appliedEvidenceIds : []);
  const afterLedgerIds = new Set<string>((Array.isArray(result.appliedEvidenceLedger) ? result.appliedEvidenceLedger : []).map((entry) => entry.evidenceId));
  const newlyApplied = fresh.filter((observation) => afterApplied.has(observation.evidenceId)).length;
  const rolledBackIds = reconcilable.filter((id) => !afterApplied.has(id) && !afterLedgerIds.has(id));
  if (newlyApplied > 0 || rolledBackIds.length > 0) {
    logger.info('[transfer-evidence-bkt] reconciled evidence with BKT', {
      userId, pathId, eligible: observations.length, alreadyApplied,
      newlyApplied, rolledBack: rolledBackIds.length, unreconcilable: unreconcilable.length,
    });
  }
  return {
    ...withScope,
    alreadyApplied,
    newlyApplied,
    rolledBack: rolledBackIds.length,
    reconciledEvidenceIds: rolledBackIds,
    unreconcilableEvidenceIds: unreconcilable,
    beliefsCreatedOrUpdated: newlyApplied > 0 || rolledBackIds.length > 0,
  };
}

/** C4 结构化证据摘要（只读投影）：只取 status=active 且 recordClass 已知时必须为 evidence 的行；不做语义判断。 */
export interface TransferEvidenceDigestEntry {
  evidenceId: string;
  kcId: string | null;
  conceptId: string | null;
  taskId: string | null;
  sessionId: string | null;
  level: string | null;
  independence: string | null;
  correct: boolean | null;
  wrongConcept: string | null;
  quote: { messageId: number | null; start: number | null; end: number | null; sha256: string | null; text: string | null } | null;
  truthCardVersion: string | number | null;
  status: 'active';
  occurredAt: string;
}

export interface TransferEvidenceDigestRow {
  id: string;
  payload: string | null | undefined;
  occurredAt?: Date | string | null;
  taskId?: string | null;
  sessionId?: string | null;
  recordClass?: string | null;
}

function nullableStr(value: unknown): string | null { return typeof value === 'string' ? value : null; }
function nullableNum(value: unknown): number | null { return typeof value === 'number' && Number.isFinite(value) ? value : null; }

export function buildTransferEvidenceDigestEntries(rows: TransferEvidenceDigestRow[]): TransferEvidenceDigestEntry[] {
  const out: TransferEvidenceDigestEntry[] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const payload = parsePayload(row?.payload) || {};
    if (payload.status !== 'active') continue;
    if (typeof row?.recordClass === 'string' && row.recordClass && row.recordClass !== 'evidence') continue;
    const rawQuote = payload.quote && typeof payload.quote === 'object' && !Array.isArray(payload.quote) ? payload.quote as Record<string, unknown> : null;
    const at = row?.occurredAt ? new Date(row.occurredAt) : null;
    out.push({
      evidenceId: String(row?.id ?? ''),
      kcId: nullableStr(payload.kcId),
      conceptId: nullableStr(payload.conceptId),
      taskId: nullableStr(payload.taskId) ?? nullableStr(row?.taskId),
      sessionId: nullableStr(payload.sessionId) ?? nullableStr(row?.sessionId),
      level: nullableStr(payload.level),
      independence: nullableStr(payload.independence),
      correct: typeof payload.correct === 'boolean' ? payload.correct : null,
      wrongConcept: typeof payload.wrongConcept === 'string' && payload.wrongConcept.trim() ? payload.wrongConcept.trim() : null,
      quote: rawQuote ? { messageId: nullableNum(rawQuote.messageId), start: nullableNum(rawQuote.start), end: nullableNum(rawQuote.end), sha256: nullableStr(rawQuote.sha256), text: nullableStr(rawQuote.text) } : null,
      truthCardVersion: typeof payload.truthCardVersion === 'string' || typeof payload.truthCardVersion === 'number' ? payload.truthCardVersion : null,
      status: 'active',
      occurredAt: at && !Number.isNaN(at.getTime()) ? at.toISOString() : '',
    });
  }
  return out;
}

/** C8 evidenceUnavailable 语义：存在 pending/failed 的取证 job → 语义层为空（评测未完成），不是「没学会」。 */
export function hasUnavailableTransferEvidenceJobs(payloads: Array<string | null | undefined>): boolean {
  for (const raw of Array.isArray(payloads) ? payloads : []) {
    try {
      const job = JSON.parse(String(raw ?? '')) as { status?: unknown };
      if (job?.status === 'pending' || job?.status === 'failed') return true;
    } catch { /* malformed job row: ignore */ }
  }
  return false;
}
