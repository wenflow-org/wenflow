/**
 * 涌现候选审校 → 升格（A10，2026-12-20 夜）。
 *
 * 定位：把「课堂里出现、尚未纳入契约」的 `kc:emergent-candidate` 候选，接到
 * 「人工审校记录 → 候选 KC 输入（candidateKcs）→ path-kc-mapping 产出 KC/truthCard(draft)
 * → 路径级升格草稿」的显式通道上。**不在课堂里自动升格，也不改任何当前课快照。**
 *
 * 职责边界（与用户反复强调的口径一致）：
 * - 代码只做：schema/枚举/必填/ID 存在性/引用出处完整性/幂等运输/字段组装/按显式字段过滤/持久化；
 * - 不做：关键词/正则/字面相似/默认语义/默认分诊值；不替模型或审校人决定「是否值得升格」「挂到哪个 KC」；
 * - 审校人（reviewerId）必须显式给出且不能是 system/llm/model 之类占位；`verified` 只能来自
 *   显式审校记录（`kc:emergent-candidate-review`），代码不会自动写 verified；
 * - 候选的语义内容（label/claim/truthCard/kcId/taskKcLinks）全部来自候选抽取模型、审校人、
 *   或 path-kc-mapping 模型输出；代码只做结构校验 + 身份收口 + 草稿降级（truthCard 一律 draft）；
 * - 路径升格写 `aiPromptTemplate.emergentKcPromotion`（append-only 版本账本 + delta），
 *   **不修改** live `kcAnnotation` / `taskKcLinks` / lessonContract / gate / BKT；
 *   下一次路径版本（replan/regenerate）的接线点用 `applyEmergentPromotionLedgerToKcAnnotation`
 *   把 delta 合入它自己的新 kcAnnotation（由调用方持久化），当前课堂读快照不受影响；
 * - 失败/缺审校/引用不全 → 拒绝或保持原状态（不发明语义，不清旧审校记录）。
 *
 * 用户级补丁（个体术语/误解 → 用户概念 + part_of + FSRS）仍走 KcPromotionService；
 * 那条通道的显式审校入口是 `applyReviewedEmergentKcPromotion`（见该文件），不进本文件的路径升格。
 */
import { createHash } from 'node:crypto';
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { normalizeTruthCardWithDiagnostics, type TruthCardV1 } from '../../core/truth-card';
import {
  EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
  parseEmergentKcCandidatePayload,
  type EmergentKcCandidatePayload,
} from '../../utils/emergent-kc-candidate-feed';

export const EMERGENT_CANDIDATE_REVIEW_EVIDENCE_KEY = 'kc:emergent-candidate-review';
export const EMERGENT_CANDIDATE_REVIEW_SCHEMA = 'kc:emergent-candidate-review/v1';
export const EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY = 'kc:emergent-candidate-promotion';
export const EMERGENT_CANDIDATE_PROMOTION_SCHEMA = 'kc:emergent-candidate-promotion/v1';
export const EMERGENT_KC_PROMOTION_TEMPLATE_KEY = 'emergentKcPromotion';
export const EMERGENT_KC_PROMOTION_LEDGER_SCHEMA = 'kc:emergent-promotion-ledger/v1';

/** 候选审校的最小原话出处门槛：与 feed 同口径（quote >= 8 字符）。 */
export const EMERGENT_CANDIDATE_REVIEW_MIN_QUOTE_LENGTH = 8;
/** 单次审校读取的候选/审校/升格证据行上限（去重前）。 */
export const EMERGENT_CANDIDATE_BOARD_SCAN_LIMIT = 120;
export const EMERGENT_CANDIDATE_REVIEW_SCAN_LIMIT = 240;
/** 模板里保留的升格版本快照上限（全量审计仍在 learner_evidence）。 */
export const EMERGENT_KC_PROMOTION_KEEP_VERSIONS = 20;

export type EmergentCandidateReviewDecision = 'verified' | 'rejected' | 'deferred';
export const EMERGENT_CANDIDATE_REVIEW_DECISIONS: readonly EmergentCandidateReviewDecision[] = ['verified', 'rejected', 'deferred'];

/**
 * 不能充当审校人的占位身份（大小写不敏感）。这不是「判断此人是否真人」——代码无法核验身份，
 * 只拒绝明显由系统/模型自签的占位值，避免 verified 被自动写出来。
 */
export const RESERVED_REVIEWER_IDS: readonly string[] = [
  'system', 'llm', 'model', 'assistant', 'auto', 'automatic', 'unknown', 'none', 'null', 'undefined',
  'teacher-model', 'teaching-model', 'emergent-kc-extract', 'emergent-kc-feed-gate', 'emergent-kc-promotion',
];

export const KC_TAXONOMY_VALUES: readonly string[] = ['factual', 'conceptual', 'procedural', 'metacognitive'];

export class EmergentPromotionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'EmergentPromotionError';
    this.code = code;
  }
}

function fail(code: string, message: string): never {
  throw new EmergentPromotionError(code, message);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return asRecord(parsed);
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function toIso(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const text = nonEmptyString(value);
  if (!text) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function sha1Hex(value: string): string {
  return createHash('sha1').update(value, 'utf8').digest('hex');
}

function isReservedReviewerId(reviewerId: string): boolean {
  return RESERVED_REVIEWER_IDS.includes(reviewerId.trim().toLowerCase());
}

export function isValidReviewerId(value: unknown): value is string {
  const reviewerId = nonEmptyString(value);
  if (!reviewerId) return false;
  if (reviewerId.length < 2 || reviewerId.length > 80) return false;
  return !isReservedReviewerId(reviewerId);
}

/* ============================================================================
 * 1) 审校记录（append-only：每次审校一个新 eventId；同一 eventId 重试幂等）
 * ========================================================================== */

export interface EmergentCandidateSnapshot {
  label: string;
  claim: string;
  kind: string;
  actor: string;
  source: string;
  quote: string;
  messageId: number | null;
  sessionId: string;
  taskId: string | null;
  extractionRunId: string | null;
  createdAt: string;
}

export interface EmergentCandidateReviewInput {
  userId: string;
  pathId: string;
  candidateId: string;
  decision: EmergentCandidateReviewDecision;
  reviewerId: string;
  reviewerRole?: string | null;
  reviewedAt?: Date | string | null;
  note?: string | null;
  /** 幂等键：同一 eventId 重放 → upsert 覆盖同一行（不产生第二条审校）。 */
  eventId?: string | null;
  /** 测试注入当前时间（只影响默认值/createdAt）。 */
  now?: Date;
}

export interface EmergentCandidateReviewRecord {
  schema: typeof EMERGENT_CANDIDATE_REVIEW_SCHEMA;
  reviewId: string;
  candidateId: string;
  userId: string;
  pathId: string;
  decision: EmergentCandidateReviewDecision;
  reviewerId: string;
  reviewerRole: string | null;
  reviewedAt: string;
  note: string | null;
  candidateSnapshot: EmergentCandidateSnapshot;
  createdAt: string;
}

export function parseEmergentCandidateReviewRecord(payload: unknown): EmergentCandidateReviewRecord | null {
  const record = asRecord(payload);
  if (!record) return null;
  if (record.schema !== EMERGENT_CANDIDATE_REVIEW_SCHEMA) return null;
  const candidateId = nonEmptyString(record.candidateId);
  const reviewId = nonEmptyString(record.reviewId);
  const userId = nonEmptyString(record.userId);
  const pathId = nonEmptyString(record.pathId);
  const reviewerId = nonEmptyString(record.reviewerId);
  const reviewedAt = toIso(record.reviewedAt);
  const decision = record.decision;
  if (!candidateId || !reviewId || !userId || !pathId || !reviewerId || !reviewedAt) return null;
  if (decision !== 'verified' && decision !== 'rejected' && decision !== 'deferred') return null;
  const snapshot = asRecord(record.candidateSnapshot);
  if (!snapshot) return null;
  const label = nonEmptyString(snapshot.label);
  const quote = nonEmptyString(snapshot.quote);
  if (!label || !quote) return null;
  return {
    schema: EMERGENT_CANDIDATE_REVIEW_SCHEMA,
    reviewId,
    candidateId,
    userId,
    pathId,
    decision,
    reviewerId,
    reviewerRole: nonEmptyString(record.reviewerRole),
    reviewedAt,
    note: nonEmptyString(record.note),
    candidateSnapshot: {
      label,
      claim: nonEmptyString(snapshot.claim) ?? label,
      kind: nonEmptyString(snapshot.kind) ?? 'new_knowledge_point',
      actor: nonEmptyString(snapshot.actor) ?? 'system',
      source: nonEmptyString(snapshot.source) ?? 'learner_summary',
      quote,
      messageId: typeof snapshot.messageId === 'number' && Number.isFinite(snapshot.messageId) ? snapshot.messageId : null,
      sessionId: nonEmptyString(snapshot.sessionId) ?? '',
      taskId: nonEmptyString(snapshot.taskId),
      extractionRunId: nonEmptyString(snapshot.extractionRunId),
      createdAt: toIso(snapshot.createdAt) ?? reviewedAt,
    },
    createdAt: toIso(record.createdAt) ?? reviewedAt,
  };
}

function snapshotFromCandidate(
  row: { taskId?: string | null; sessionId?: string | null },
  payload: EmergentKcCandidatePayload,
): EmergentCandidateSnapshot {
  const provenance = payload.provenance;
  return {
    label: payload.label.trim(),
    claim: nonEmptyString(payload.claim) ?? payload.label.trim(),
    kind: nonEmptyString(payload.kind) ?? 'new_knowledge_point',
    actor: nonEmptyString(payload.actor) ?? 'system',
    source: nonEmptyString(payload.source) ?? 'learner_summary',
    quote: typeof provenance.quote === 'string' ? provenance.quote.trim() : '',
    messageId: typeof provenance.messageId === 'number' && Number.isFinite(provenance.messageId) ? provenance.messageId : null,
    sessionId: nonEmptyString(provenance.sessionId) ?? nonEmptyString(row.sessionId) ?? '',
    taskId: nonEmptyString(row.taskId),
    extractionRunId: nonEmptyString(payload.extractionRunId),
    createdAt: toIso(payload.createdAt) ?? '',
  };
}

interface CandidateEvidenceRow {
  payload: unknown;
  pathId?: string | null;
  taskId?: string | null;
  sessionId?: string | null;
  occurredAt?: Date | string | null;
}

async function loadCandidateEvidenceRows(
  userId: string,
  pathId: string | null,
  take = EMERGENT_CANDIDATE_BOARD_SCAN_LIMIT,
): Promise<CandidateEvidenceRow[]> {
  return prisma.learner_evidence.findMany({
    where: {
      userId,
      evidenceType: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
      ...(pathId ? { pathId } : {}),
    },
    orderBy: { occurredAt: 'desc' },
    take,
    select: { payload: true, pathId: true, taskId: true, sessionId: true, occurredAt: true },
  }) as unknown as Promise<CandidateEvidenceRow[]>;
}

async function loadReviewEvidenceRows(userId: string, pathId: string | null): Promise<CandidateEvidenceRow[]> {
  return prisma.learner_evidence.findMany({
    where: {
      userId,
      evidenceType: EMERGENT_CANDIDATE_REVIEW_EVIDENCE_KEY,
      ...(pathId ? { pathId } : {}),
    },
    orderBy: { occurredAt: 'desc' },
    take: EMERGENT_CANDIDATE_REVIEW_SCAN_LIMIT,
    select: { payload: true, pathId: true, taskId: true, sessionId: true, occurredAt: true },
  }) as unknown as Promise<CandidateEvidenceRow[]>;
}

async function loadPromotionEvidenceRows(userId: string, pathId: string | null): Promise<CandidateEvidenceRow[]> {
  return prisma.learner_evidence.findMany({
    where: {
      userId,
      evidenceType: EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY,
      ...(pathId ? { pathId } : {}),
    },
    orderBy: { occurredAt: 'desc' },
    take: EMERGENT_CANDIDATE_BOARD_SCAN_LIMIT,
    select: { payload: true, pathId: true, taskId: true, sessionId: true, occurredAt: true },
  }) as unknown as Promise<CandidateEvidenceRow[]>;
}

function findCandidateRow(
  rows: CandidateEvidenceRow[],
  candidateId: string,
): { payload: EmergentKcCandidatePayload; row: CandidateEvidenceRow } | null {
  for (const row of rows) {
    const payload = parseEmergentKcCandidatePayload(row.payload);
    if (payload && payload.candidateId === candidateId) return { payload, row };
  }
  return null;
}

/**
 * 写一条显式审校记录（append-only 证据行；不改候选本身、不改路径、不改课堂）。
 *
 * 校验（纯结构/出处，无语义）：
 * - candidateId 必须是本用户候选账本里真实存在的候选（含 pathId 对齐）；
 * - 候选必须带可核对原话（quote >= 8 字符）；
 * - decision ∈ verified|rejected|deferred；
 * - reviewerId 必填、非 system/llm/model 等占位（不能自签）；reviewedAt 为合法时间。
 *
 * 幂等：eventId 相同时 upsert 同一行（reviewId 由 eventId 派生）；eventId 不同 = 新的一次审校。
 * 最新一次审校决定候选状态（见 listEmergentCandidateBoard）。
 */
export async function recordEmergentCandidateReview(input: EmergentCandidateReviewInput): Promise<EmergentCandidateReviewRecord> {
  const userId = nonEmptyString(input?.userId);
  const pathId = nonEmptyString(input?.pathId);
  const candidateId = nonEmptyString(input?.candidateId);
  if (!userId || !pathId || !candidateId) fail('invalid-context', 'userId/pathId/candidateId are required');
  if (!EMERGENT_CANDIDATE_REVIEW_DECISIONS.includes(input.decision)) {
    fail('invalid-decision', 'decision must be one of verified|rejected|deferred');
  }
  if (!isValidReviewerId(input.reviewerId)) {
    fail('invalid-reviewer', 'reviewerId must be an explicit human reviewer (non-empty, not a system/model placeholder)');
  }
  const now = input.now instanceof Date ? input.now : new Date();
  const reviewedAtIso = input.reviewedAt === undefined || input.reviewedAt === null ? now.toISOString() : toIso(input.reviewedAt);
  if (!reviewedAtIso) fail('invalid-reviewed-at', 'reviewedAt must be a valid date');
  const reviewerRole = nonEmptyString(input.reviewerRole);
  const note = nonEmptyString(input.note);

  const rows = await loadCandidateEvidenceRows(userId, pathId);
  const found = findCandidateRow(rows, candidateId);
  if (!found) fail('candidate-not-found', 'candidate does not exist in this user/path candidate ledger');
  if (found.row.pathId && found.row.pathId !== pathId) {
    fail('candidate-path-mismatch', 'candidate belongs to another path');
  }
  const snapshot = snapshotFromCandidate(found.row, found.payload);
  if (snapshot.quote.length < EMERGENT_CANDIDATE_REVIEW_MIN_QUOTE_LENGTH) {
    fail('candidate-missing-quote', 'candidate has no verifiable quote (>= 8 chars); cannot be reviewed for promotion');
  }

  const eventId = nonEmptyString(input.eventId) ?? `kcrev:${pathId}:${candidateId}:${reviewedAtIso}`;
  if (eventId.length > 220) fail('invalid-event-id', 'eventId is too long');
  const reviewId = 'rvw_' + sha1Hex(`${eventId}|${candidateId}`).slice(0, 20);
  const record: EmergentCandidateReviewRecord = {
    schema: EMERGENT_CANDIDATE_REVIEW_SCHEMA,
    reviewId,
    candidateId,
    userId,
    pathId,
    decision: input.decision,
    reviewerId: input.reviewerId.trim(),
    reviewerRole,
    reviewedAt: reviewedAtIso,
    note,
    candidateSnapshot: snapshot,
    createdAt: now.toISOString(),
  };
  const payload = JSON.stringify(record);
  const rowId = 'lev_kcrev_' + sha1Hex(eventId).slice(0, 24);
  const evidenceKey = `kc:emergent-review:${candidateId}`;
  await prisma.learner_evidence.upsert({
    where: { eventId_evidenceKey: { eventId, evidenceKey } },
    create: {
      id: rowId,
      eventId,
      evidenceKey,
      userId,
      pathId,
      taskId: snapshot.taskId,
      sessionId: snapshot.sessionId || null,
      evidenceType: EMERGENT_CANDIDATE_REVIEW_EVIDENCE_KEY,
      actorType: 'user',
      sourceType: 'review',
      scorerType: 'human-review',
      measurementType: 'kc-candidate-review',
      payload,
      confidence: 1,
      occurredAt: new Date(reviewedAtIso),
    },
    update: { payload, occurredAt: new Date(reviewedAtIso) },
  });
  return record;
}

/* ============================================================================
 * 2) 升格记录 + 模板版本账本（path-level，append-only；不碰 live kcAnnotation）
 * ========================================================================== */

export interface PromotedTaskKcLink {
  taskKey?: string;
  taskTitle?: string;
  taskId?: string;
  linkedKCs: string[];
}

export interface EmergentCandidatePromotionRecord {
  schema: typeof EMERGENT_CANDIDATE_PROMOTION_SCHEMA;
  promotionId: string;
  candidateId: string;
  userId: string;
  pathId: string;
  eventId: string;
  reviewId: string;
  reviewerId: string;
  reviewedAt: string;
  kcId: string;
  conceptId: string;
  name: string;
  shortLabel: string;
  taxonomy: string;
  claim: string;
  truthCard: TruthCardV1;
  prerequisiteKCs: string[];
  taskKcLinks: PromotedTaskKcLink[];
  promotedAt: string;
  pathVersion: number;
}

export interface EmergentPromotionDelta {
  conceptKcs: Array<{ conceptId: string; kcs: Array<Record<string, unknown>> }>;
  taskKcLinks: Array<Record<string, unknown>>;
  kcGraph: { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> };
}

export interface EmergentPromotionVersionSnapshot {
  version: number;
  createdAt: string;
  promotions: EmergentCandidatePromotionRecord[];
  delta: EmergentPromotionDelta;
}

export interface EmergentPromotionLedger {
  schema: typeof EMERGENT_KC_PROMOTION_LEDGER_SCHEMA;
  version: number;
  updatedAt: string;
  versions: EmergentPromotionVersionSnapshot[];
}

export function parseEmergentCandidatePromotionRecord(payload: unknown): EmergentCandidatePromotionRecord | null {
  const record = asRecord(payload);
  if (!record) return null;
  if (record.schema !== EMERGENT_CANDIDATE_PROMOTION_SCHEMA) return null;
  const required = ['promotionId', 'candidateId', 'userId', 'pathId', 'eventId', 'reviewId', 'reviewerId', 'kcId', 'conceptId', 'name'];
  for (const key of required) {
    if (!nonEmptyString(record[key])) return null;
  }
  const truthCard = asRecord(record.truthCard);
  if (!truthCard) return null;
  const taskKcLinksRaw = Array.isArray(record.taskKcLinks) ? record.taskKcLinks as unknown[] : [];
  const taskKcLinks: PromotedTaskKcLink[] = [];
  for (const link of taskKcLinksRaw) {
    const linkRecord = asRecord(link);
    if (!linkRecord || !Array.isArray(linkRecord.linkedKCs)) continue;
    const linkedKCs = linkRecord.linkedKCs.filter((id): id is string => typeof id === 'string' && !!id.trim());
    if (linkedKCs.length === 0) continue;
    taskKcLinks.push({
      ...(nonEmptyString(linkRecord.taskKey) ? { taskKey: nonEmptyString(linkRecord.taskKey)! } : {}),
      ...(nonEmptyString(linkRecord.taskTitle) ? { taskTitle: nonEmptyString(linkRecord.taskTitle)! } : {}),
      ...(nonEmptyString(linkRecord.taskId) ? { taskId: nonEmptyString(linkRecord.taskId)! } : {}),
      linkedKCs,
    });
  }
  return {
    schema: EMERGENT_CANDIDATE_PROMOTION_SCHEMA,
    promotionId: nonEmptyString(record.promotionId)!,
    candidateId: nonEmptyString(record.candidateId)!,
    userId: nonEmptyString(record.userId)!,
    pathId: nonEmptyString(record.pathId)!,
    eventId: nonEmptyString(record.eventId)!,
    reviewId: nonEmptyString(record.reviewId)!,
    reviewerId: nonEmptyString(record.reviewerId)!,
    reviewedAt: toIso(record.reviewedAt) ?? '',
    kcId: nonEmptyString(record.kcId)!,
    conceptId: nonEmptyString(record.conceptId)!,
    name: nonEmptyString(record.name)!,
    shortLabel: nonEmptyString(record.shortLabel) ?? '',
    taxonomy: nonEmptyString(record.taxonomy) ?? 'conceptual',
    claim: nonEmptyString(record.claim) ?? '',
    truthCard: record.truthCard as TruthCardV1,
    prerequisiteKCs: Array.isArray(record.prerequisiteKCs)
      ? record.prerequisiteKCs.filter((id): id is string => typeof id === 'string' && !!id.trim())
      : [],
    taskKcLinks,
    promotedAt: toIso(record.promotedAt) ?? '',
    pathVersion: typeof record.pathVersion === 'number' && Number.isFinite(record.pathVersion) ? record.pathVersion : 0,
  };
}

export function parseTemplateJson(template: unknown): Record<string, unknown> {
  if (typeof template === 'string') {
    try {
      const parsed = JSON.parse(template) as unknown;
      return asRecord(parsed) ?? {};
    } catch {
      return {};
    }
  }
  return asRecord(template) ?? {};
}

/** 从 aiPromptTemplate 读升格版本账本；缺失/损坏 → null（调用方 fail-open，不发明记录）。 */
export function readEmergentPromotionLedger(template: unknown): EmergentPromotionLedger | null {
  const record = parseTemplateJson(template);
  const raw = asRecord(record[EMERGENT_KC_PROMOTION_TEMPLATE_KEY]);
  if (!raw) return null;
  if (raw.schema !== EMERGENT_KC_PROMOTION_LEDGER_SCHEMA) return null;
  const versionsRaw = Array.isArray(raw.versions) ? raw.versions as unknown[] : [];
  const versions: EmergentPromotionVersionSnapshot[] = [];
  for (const item of versionsRaw) {
    const v = asRecord(item);
    if (!v) continue;
    const version = typeof v.version === 'number' && Number.isFinite(v.version) ? v.version : null;
    if (version === null) continue;
    const delta = asRecord(v.delta);
    const promotions = Array.isArray(v.promotions)
      ? v.promotions.map(parseEmergentCandidatePromotionRecord).filter((p): p is EmergentCandidatePromotionRecord => !!p)
      : [];
    versions.push({
      version,
      createdAt: toIso(v.createdAt) ?? '',
      promotions,
      delta: {
        conceptKcs: Array.isArray(delta?.conceptKcs) ? delta.conceptKcs as EmergentPromotionDelta['conceptKcs'] : [],
        taskKcLinks: Array.isArray(delta?.taskKcLinks) ? delta.taskKcLinks as Array<Record<string, unknown>> : [],
        kcGraph: {
          nodes: Array.isArray(asRecord(delta?.kcGraph)?.nodes) ? asRecord(delta?.kcGraph)!.nodes as Array<Record<string, unknown>> : [],
          edges: Array.isArray(asRecord(delta?.kcGraph)?.edges) ? asRecord(delta?.kcGraph)!.edges as Array<Record<string, unknown>> : [],
        },
      },
    });
  }
  const version = typeof raw.version === 'number' && Number.isFinite(raw.version) ? raw.version : versions.length;
  return {
    schema: EMERGENT_KC_PROMOTION_LEDGER_SCHEMA,
    version,
    updatedAt: toIso(raw.updatedAt) ?? '',
    versions,
  };
}

function collectAnnotationKcIds(annotation: Record<string, unknown> | null, ledger: EmergentPromotionLedger | null): Set<string> {
  const ids = new Set<string>();
  if (annotation) {
    for (const group of Array.isArray(annotation.conceptKcs) ? annotation.conceptKcs : []) {
      const groupRecord = asRecord(group);
      if (!groupRecord) continue;
      if (Array.isArray(groupRecord.kcs)) {
        for (const kc of groupRecord.kcs) {
          const kcId = nonEmptyString(asRecord(kc)?.kcId);
          if (kcId) ids.add(kcId);
        }
      } else {
        const kcId = nonEmptyString(groupRecord.kcId);
        if (kcId) ids.add(kcId);
      }
    }
    const nodes = asRecord(annotation.kcGraph)?.nodes;
    for (const node of Array.isArray(nodes) ? nodes : []) {
      const kcId = nonEmptyString(asRecord(node)?.kcId);
      if (kcId) ids.add(kcId);
    }
  }
  for (const version of ledger?.versions ?? []) {
    for (const p of version.promotions) ids.add(p.kcId);
  }
  return ids;
}

function collectAnnotationConceptIds(template: Record<string, unknown>, annotation: Record<string, unknown> | null): Set<string> {
  const ids = new Set<string>();
  if (annotation) {
    for (const group of Array.isArray(annotation.conceptKcs) ? annotation.conceptKcs : []) {
      const conceptId = nonEmptyString(asRecord(group)?.conceptId);
      if (conceptId) ids.add(conceptId);
    }
  }
  for (const key of ['cognitiveCore', 'cognitiveDesign'] as const) {
    const core = asRecord(template[key]);
    const concepts = Array.isArray(core?.coreConcepts) ? core!.coreConcepts as unknown[] : [];
    for (const concept of concepts) {
      const id = nonEmptyString(asRecord(concept)?.id);
      if (id) ids.add(id);
    }
  }
  return ids;
}

/** 读侧：本用户（可选路径）候选 → 最新审校 → 升格 的合成板。DB 失败不吞，由调用方 fail-open。 */
export interface EmergentCandidateBoardReview {
  reviewId: string;
  decision: EmergentCandidateReviewDecision;
  reviewerId: string;
  reviewerRole: string | null;
  reviewedAt: string;
  note: string | null;
}

export interface EmergentCandidateBoardPromotion {
  promotionId: string;
  kcId: string;
  conceptId: string;
  truthCardVersion: string;
  taskKeys: string[];
  promotedAt: string;
  pathVersion: number;
}

export type EmergentCandidateState = 'unreviewed' | 'deferred' | 'verified' | 'rejected' | 'promoted';

export interface EmergentCandidateBoardItem {
  candidateId: string;
  label: string;
  claim: string;
  kind: string;
  actor: string;
  source: string;
  quote: string;
  messageId: number | null;
  sessionId: string;
  taskId: string | null;
  pathId: string | null;
  createdAt: string;
  state: EmergentCandidateState;
  candidateAvailable: boolean;
  review: EmergentCandidateBoardReview | null;
  promotion: EmergentCandidateBoardPromotion | null;
}

export interface EmergentCandidateBoard {
  items: EmergentCandidateBoardItem[];
  counts: Record<EmergentCandidateState, number>;
}

function emptyStateCounts(): Record<EmergentCandidateState, number> {
  return { unreviewed: 0, deferred: 0, verified: 0, rejected: 0, promoted: 0 };
}

function reviewIsNewer(a: EmergentCandidateReviewRecord, b: EmergentCandidateReviewRecord): boolean {
  if (a.reviewedAt !== b.reviewedAt) return a.reviewedAt > b.reviewedAt;
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt;
  return a.reviewId > b.reviewId;
}

/**
 * 候选审校状态板（只读）：
 * - 候选来自 `kc:emergent-candidate`（同 candidateId 取最新一行）；
 * - 审校来自 `kc:emergent-candidate-review`（同 candidateId 取 reviewedAt/createdAt/reviewId 最新一条）；
 * - 升格来自 `kc:emergent-candidate-promotion`（存在即 promoted，终态；不会因为后续 rejected 回退）；
 * - 审校记录带候选快照：候选行已被新一轮抽取替换/清掉时仍可见（candidateAvailable=false）。
 */
export async function listEmergentCandidateBoard(
  userId: string,
  options: { pathId?: string | null } = {},
): Promise<EmergentCandidateBoard> {
  const uid = nonEmptyString(userId);
  if (!uid) return { items: [], counts: emptyStateCounts() };
  const pathId = nonEmptyString(options.pathId);
  const [candidateRows, reviewRows, promotionRows] = await Promise.all([
    loadCandidateEvidenceRows(uid, pathId),
    loadReviewEvidenceRows(uid, pathId),
    loadPromotionEvidenceRows(uid, pathId),
  ]);

  const items = new Map<string, EmergentCandidateBoardItem>();
  for (const row of candidateRows) {
    const payload = parseEmergentKcCandidatePayload(row.payload);
    if (!payload) continue;
    const candidateId = payload.candidateId;
    if (!candidateId || items.has(candidateId)) continue;
    const snapshot = snapshotFromCandidate(row, payload);
    items.set(candidateId, {
      candidateId,
      label: snapshot.label,
      claim: snapshot.claim,
      kind: snapshot.kind,
      actor: snapshot.actor,
      source: snapshot.source,
      quote: snapshot.quote,
      messageId: snapshot.messageId,
      sessionId: snapshot.sessionId,
      taskId: snapshot.taskId,
      pathId: nonEmptyString(row.pathId),
      createdAt: snapshot.createdAt || toIso(row.occurredAt) || '',
      state: 'unreviewed',
      candidateAvailable: true,
      review: null,
      promotion: null,
    });
  }

  const latestReview = new Map<string, EmergentCandidateReviewRecord>();
  for (const row of reviewRows) {
    const review = parseEmergentCandidateReviewRecord(row.payload);
    if (!review || review.userId !== uid) continue;
    const prev = latestReview.get(review.candidateId);
    if (!prev || reviewIsNewer(review, prev)) latestReview.set(review.candidateId, review);
  }
  const latestPromotion = new Map<string, EmergentCandidatePromotionRecord>();
  for (const row of promotionRows) {
    const promotion = parseEmergentCandidatePromotionRecord(row.payload);
    if (!promotion || promotion.userId !== uid) continue;
    const prev = latestPromotion.get(promotion.candidateId);
    if (!prev || promotion.promotedAt > prev.promotedAt) latestPromotion.set(promotion.candidateId, promotion);
  }

  for (const [candidateId, review] of latestReview) {
    if (items.has(candidateId)) continue;
    const snapshot = review.candidateSnapshot;
    items.set(candidateId, {
      candidateId,
      label: snapshot.label,
      claim: snapshot.claim,
      kind: snapshot.kind,
      actor: snapshot.actor,
      source: snapshot.source,
      quote: snapshot.quote,
      messageId: snapshot.messageId,
      sessionId: snapshot.sessionId,
      taskId: snapshot.taskId,
      pathId: review.pathId,
      createdAt: snapshot.createdAt || review.reviewedAt,
      state: 'unreviewed',
      candidateAvailable: false,
      review: null,
      promotion: null,
    });
  }
  for (const [candidateId, promotion] of latestPromotion) {
    if (items.has(candidateId)) continue;
    const review = latestReview.get(candidateId) ?? null;
    items.set(candidateId, {
      candidateId,
      label: review?.candidateSnapshot.label ?? promotion.name,
      claim: review?.candidateSnapshot.claim ?? promotion.claim,
      kind: review?.candidateSnapshot.kind ?? 'new_knowledge_point',
      actor: review?.candidateSnapshot.actor ?? 'system',
      source: review?.candidateSnapshot.source ?? 'learner_summary',
      quote: review?.candidateSnapshot.quote ?? '',
      messageId: review?.candidateSnapshot.messageId ?? null,
      sessionId: review?.candidateSnapshot.sessionId ?? '',
      taskId: review?.candidateSnapshot.taskId ?? null,
      pathId: promotion.pathId,
      createdAt: review?.candidateSnapshot.createdAt ?? promotion.promotedAt,
      state: 'unreviewed',
      candidateAvailable: false,
      review: null,
      promotion: null,
    });
  }

  const counts = emptyStateCounts();
  for (const item of items.values()) {
    const review = latestReview.get(item.candidateId) ?? null;
    const promotion = latestPromotion.get(item.candidateId) ?? null;
    item.review = review
      ? {
          reviewId: review.reviewId,
          decision: review.decision,
          reviewerId: review.reviewerId,
          reviewerRole: review.reviewerRole,
          reviewedAt: review.reviewedAt,
          note: review.note,
        }
      : null;
    item.promotion = promotion
      ? {
          promotionId: promotion.promotionId,
          kcId: promotion.kcId,
          conceptId: promotion.conceptId,
          truthCardVersion: promotion.truthCard.truthCardVersion,
          taskKeys: promotion.taskKcLinks.map((link) => link.taskKey ?? link.taskId ?? link.taskTitle ?? '').filter(Boolean),
          promotedAt: promotion.promotedAt,
          pathVersion: promotion.pathVersion,
        }
      : null;
    // 终态优先：已升格即 promoted（升格后不接受回退）；否则看最新审校。
    item.state = promotion ? 'promoted' : (review ? review.decision : 'unreviewed');
    counts[item.state] += 1;
  }

  const list = [...items.values()].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    return a.candidateId < b.candidateId ? -1 : 1;
  });
  return { items: list, counts };
}

/* ============================================================================
 * 3) candidateKcs：verified-only 的 path-kc-mapping 输入读模型（只读、只运输）
 * ========================================================================== */

export interface CandidateKcMappingInput {
  candidateId: string;
  label: string;
  claim: string;
  kind: string;
  quote: string;
  messageId: number | null;
  sessionId: string;
  taskId: string | null;
  actor: string;
  source: string;
  verifiedBy: string;
  verifiedAt: string;
  reviewNote: string | null;
  reviewId: string;
  /** 提示模型：若为这条候选新建/调整 KC，请在该 KC 上回显 sourceCandidateId=candidateId（身份，不是语义）。 */
  echoSourceCandidateId: string;
}

/**
 * 只投影「最新审校 = verified 且尚未升格」的候选。未审校/拒绝/暂缓/已升格一律不进；
 * 不按 label/claim 字面做任何过滤或去重（去重是模型/审校的语义工作）。
 */
export async function listVerifiedCandidateKcs(
  userId: string,
  options: { pathId?: string | null } = {},
): Promise<CandidateKcMappingInput[]> {
  const board = await listEmergentCandidateBoard(userId, options);
  const out: CandidateKcMappingInput[] = [];
  for (const item of board.items) {
    if (item.state !== 'verified') continue;
    if (!item.review || item.review.decision !== 'verified') continue;
    if (item.quote.trim().length < EMERGENT_CANDIDATE_REVIEW_MIN_QUOTE_LENGTH) continue;
    out.push({
      candidateId: item.candidateId,
      label: item.label,
      claim: item.claim,
      kind: item.kind,
      quote: item.quote,
      messageId: item.messageId,
      sessionId: item.sessionId,
      taskId: item.taskId,
      actor: item.actor,
      source: item.source,
      verifiedBy: item.review.reviewerId,
      verifiedAt: item.review.reviewedAt,
      reviewNote: item.review.note,
      reviewId: item.review.reviewId,
      echoSourceCandidateId: item.candidateId,
    });
  }
  return out;
}

/**
 * 接线点（供 path-kc-mapping 调用方使用）：把 candidateKcs 附到 kcMapper 输入上。
 * 2026-12-21（A10 学习者决定版）起：skills/path-kc-mapping 的 buildUserPayload 会透传 candidateKcs，
 * prompt 也要求回显 sourceCandidateId；replan 侧由 listLearnerAcceptedCandidateKcs 只带学习者已采纳条目。
 * 本函数只负责组装「调用方应传入的 candidateKcs 字段」这一运输层，且不修改入参。
 */
export function buildKcMapperInputWithCandidates<T extends Record<string, unknown>>(
  baseInput: T,
  candidateKcs: CandidateKcMappingInput[],
): T & { candidateKcs: CandidateKcMappingInput[] } {
  return { ...baseInput, candidateKcs: Array.isArray(candidateKcs) ? candidateKcs : [] };
}

/* ============================================================================
 * 4) 升格：mapping 输出（回显 sourceCandidateId）→ 新路径版本账本
 * ========================================================================== */

export interface PromoteMappedCandidateInput {
  userId: string;
  pathId: string;
  candidateId: string;
  /** 幂等键（同一 eventId 重放返回同一条 promotion）。 */
  eventId: string;
  /** path-kc-mapping 输出（含 sourceCandidateId 回显）；结构/身份/truthCard 由代码校验。 */
  mappingOutput: unknown;
  now?: Date;
}

export interface PromoteMappedCandidateResult {
  promotion: EmergentCandidatePromotionRecord;
  pathVersion: number;
  idempotent: boolean;
  ledger: EmergentPromotionLedger;
}

interface ParsedMappingKc {
  conceptId: string;
  kcId: string;
  name: string;
  shortLabel: string;
  taxonomy: string;
  claim: string;
  truthCard: TruthCardV1;
  prerequisiteKCs: string[];
  taskKcLinks: PromotedTaskKcLink[];
  /** 对应 mapping 输出里的 linking 信息（用于 delta）。 */
  rawKc: Record<string, unknown>;
}

function extractMappingKcsByCandidate(mappingOutput: unknown, candidateId: string): Array<{ conceptId: string; kc: Record<string, unknown> }> {
  const record = asRecord(mappingOutput);
  const out: Array<{ conceptId: string; kc: Record<string, unknown> }> = [];
  const groups = Array.isArray(record?.conceptKcs) ? record!.conceptKcs as unknown[] : [];
  for (const group of groups) {
    const groupRecord = asRecord(group);
    if (!groupRecord) continue;
    const conceptId = nonEmptyString(groupRecord.conceptId) ?? '';
    const kcs = Array.isArray(groupRecord.kcs) ? groupRecord.kcs as unknown[] : [];
    for (const kc of kcs) {
      const kcRecord = asRecord(kc);
      if (!kcRecord) continue;
      if (nonEmptyString(kcRecord.sourceCandidateId) === candidateId) {
        out.push({ conceptId, kc: kcRecord });
      }
    }
  }
  return out;
}

function findExistingTaskLinkIndex(links: Array<Record<string, unknown>>, candidate: { taskId?: string; taskKey?: string; taskTitle?: string }): number {
  const taskId = nonEmptyString(candidate.taskId);
  if (taskId) {
    const idx = links.findIndex((link) => nonEmptyString(link.taskId) === taskId);
    if (idx >= 0) return idx;
  }
  const taskKey = nonEmptyString(candidate.taskKey);
  if (taskKey) {
    const idx = links.findIndex((link) => nonEmptyString(link.taskKey) === taskKey);
    if (idx >= 0) return idx;
  }
  const taskTitle = nonEmptyString(candidate.taskTitle);
  if (taskTitle) {
    const idx = links.findIndex((link) => nonEmptyString(link.taskTitle) === taskTitle);
    if (idx >= 0) return idx;
  }
  return -1;
}

function buildPromotionValidation(
  mappingOutput: unknown,
  candidateId: string,
  context: {
    template: Record<string, unknown>;
    annotation: Record<string, unknown> | null;
    ledger: EmergentPromotionLedger | null;
  },
): ParsedMappingKc {
  const { template, annotation, ledger } = context;
  const matches = extractMappingKcsByCandidate(mappingOutput, candidateId);
  if (matches.length === 0) {
    fail('mapping-missing-candidate', 'mappingOutput has no KC echoing sourceCandidateId for this candidate');
  }
  if (matches.length > 1) {
    fail('mapping-ambiguous-candidate', 'mappingOutput contains more than one KC for the same candidateId');
  }
  const { conceptId: rawConceptId, kc } = matches[0];
  const conceptId = nonEmptyString(rawConceptId);
  const kcId = nonEmptyString(kc.kcId);
  if (!conceptId) fail('mapping-missing-concept', 'candidate KC has no parent conceptId');
  if (!kcId) fail('mapping-missing-kc-id', 'candidate KC has no kcId');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(kcId)) {
    fail('mapping-invalid-kc-id', 'kcId must be a stable id (letters/digits/_.:- , <= 80 chars)');
  }

  const existingKcIds = collectAnnotationKcIds(annotation, ledger);
  if (existingKcIds.has(kcId)) fail('kc-id-collision', 'kcId already exists in this path; refusing to overwrite an existing KC');

  const conceptIds = collectAnnotationConceptIds(template, annotation);
  if (conceptIds.size > 0 && !conceptIds.has(conceptId)) {
    fail('unknown-concept-id', 'conceptId does not match any concept group / coreConcept in this path');
  }

  const name = nonEmptyString(kc.name);
  const shortLabel = nonEmptyString(kc.shortLabel);
  if (!name) fail('mapping-missing-name', 'candidate KC has no name');
  if (!shortLabel) fail('mapping-missing-short-label', 'candidate KC has no shortLabel');
  const taxonomy = nonEmptyString(kc.taxonomy);
  if (!taxonomy || !KC_TAXONOMY_VALUES.includes(taxonomy)) {
    fail('mapping-invalid-taxonomy', 'taxonomy must be one of factual|conceptual|procedural|metacognitive');
  }

  // truthCard：强制 draft（模型不得自报 verified；路径升格不等于真值审校）+ 权威身份收口。
  const rawCard = asRecord(kc.truthCard);
  if (!rawCard) fail('mapping-missing-truth-card', 'candidate KC has no truthCard object');
  const forcedDraft: Record<string, unknown> = {
    ...rawCard,
    sourceStatus: 'draft',
    reviewedBy: null,
  };
  delete forcedDraft.reviewedAt;
  if (Array.isArray(forcedDraft.authorityRefs)) {
    forcedDraft.authorityRefs = (forcedDraft.authorityRefs as unknown[]).map((ref) => {
      const r = asRecord(ref);
      return r ? { ...r, verifiedBy: null, verifiedAt: null } : ref;
    });
  }
  const normalized = normalizeTruthCardWithDiagnostics(forcedDraft, { conceptId, kcId });
  if (!normalized.card) {
    fail('mapping-invalid-truth-card', `truthCard is structurally invalid: ${[...normalized.errors].slice(0, 6).join('; ')}`);
  }
  const truthCard = normalized.card;
  // criteria id 身份收口：必须形如 ${kcId}.cN（与 kc-annotation remap 口径一致）。
  const badCriterion = truthCard.criteria.find((c) => !c.id.startsWith(`${kcId}.`));
  if (badCriterion) {
    fail('mapping-criterion-id-mismatch', 'truthCard criteria ids must be prefixed with the KC id');
  }
  if (truthCard.claim !== truthCard.claim.trim() || !truthCard.claim) {
    fail('mapping-invalid-claim', 'truthCard.claim is required');
  }

  const prereqRaw = Array.isArray(kc.prerequisiteKCs) ? kc.prerequisiteKCs as unknown[] : [];
  const prerequisiteKCs: string[] = [];
  for (const raw of prereqRaw) {
    const id = nonEmptyString(raw);
    if (!id) fail('mapping-invalid-prerequisite', 'prerequisiteKCs must be non-empty kcId strings');
    if (id === kcId) fail('mapping-invalid-prerequisite', 'prerequisiteKCs must not reference itself');
    if (!existingKcIds.has(id)) fail('mapping-unknown-prerequisite', `prerequisite KC does not exist in this path: ${id}`);
    if (!prerequisiteKCs.includes(id)) prerequisiteKCs.push(id);
  }

  const allLinksRaw = Array.isArray(asRecord(mappingOutput)?.taskKcLinks) ? asRecord(mappingOutput)!.taskKcLinks as unknown[] : [];
  const existingLinks = [
    ...(Array.isArray(annotation?.taskKcLinks) ? annotation!.taskKcLinks as unknown[] : []),
    ...((ledger?.versions ?? []).flatMap((version) => version.delta.taskKcLinks)),
  ]
    .map((link) => asRecord(link))
    .filter((link): link is Record<string, unknown> => !!link);
  const taskKcLinks: PromotedTaskKcLink[] = [];
  for (const rawLink of allLinksRaw) {
    const link = asRecord(rawLink);
    if (!link || !Array.isArray(link.linkedKCs)) continue;
    const linkedKCs = link.linkedKCs
      .map((id) => nonEmptyString(id))
      .filter((id): id is string => !!id);
    if (!linkedKCs.includes(kcId)) continue;
    for (const id of linkedKCs) {
      if (id !== kcId && !existingKcIds.has(id)) {
        fail('mapping-unknown-linked-kc', `taskKcLinks references an unknown kcId: ${id}`);
      }
    }
    const taskId = nonEmptyString(link.taskId);
    const taskKey = nonEmptyString(link.taskKey);
    const taskTitle = nonEmptyString(link.taskTitle);
    if (!taskId && !taskKey && !taskTitle) {
      fail('mapping-unknown-task-link', 'taskKcLinks entry must echo taskKey/taskTitle or carry a bound taskId');
    }
    const matchesExisting = findExistingTaskLinkIndex(existingLinks, { taskId: taskId ?? undefined, taskKey: taskKey ?? undefined, taskTitle: taskTitle ?? undefined }) >= 0;
    if (!matchesExisting && !taskId) {
      fail('mapping-unknown-task-link', 'taskKcLinks entry matches no existing task link and carries no bound taskId');
    }
    taskKcLinks.push({
      ...(taskKey ? { taskKey } : {}),
      ...(taskTitle ? { taskTitle } : {}),
      ...(taskId ? { taskId } : {}),
      linkedKCs: Array.from(new Set(linkedKCs)),
    });
  }
  if (taskKcLinks.length === 0) {
    fail('mapping-missing-task-links', 'mappingOutput links the candidate KC to no task');
  }

  return {
    conceptId,
    kcId,
    name,
    shortLabel,
    taxonomy,
    claim: truthCard.claim,
    truthCard,
    prerequisiteKCs,
    taskKcLinks,
    rawKc: kc,
  };
}

function buildPromotionDelta(parsed: ParsedMappingKc, candidateId: string, promotionId: string): EmergentPromotionDelta {
  const kcRecord: Record<string, unknown> = {
    kcId: parsed.kcId,
    name: parsed.name,
    shortLabel: parsed.shortLabel,
    taxonomy: parsed.taxonomy,
    prerequisiteKCs: parsed.prerequisiteKCs,
    truthCard: parsed.truthCard,
    sourceCandidateId: candidateId,
    promotionId,
  };
  const node: Record<string, unknown> = {
    kcId: parsed.kcId,
    name: parsed.name,
    taxonomy: parsed.taxonomy,
    conceptId: parsed.conceptId,
    shortLabel: parsed.shortLabel,
    claim: parsed.truthCard.claim,
    truthCardVersion: parsed.truthCard.truthCardVersion,
  };
  return {
    conceptKcs: [{ conceptId: parsed.conceptId, kcs: [kcRecord] }],
    taskKcLinks: parsed.taskKcLinks.map((link) => ({ ...link, linkedKCs: [...link.linkedKCs] })),
    kcGraph: {
      nodes: [node],
      edges: parsed.prerequisiteKCs.map((from) => ({ from, to: parsed.kcId, relation: 'prerequisite' })),
    },
  };
}

/**
 * 把 path-kc-mapping 的候选升格输出落到路径级 append-only 版本账本：
 *
 * 前置（缺一不可，全部 fail-closed）：
 * 1. 候选存在且带 quote 出处；
 * 2. 该候选最新审校决定 = verified（显式 reviewerId，非占位）；
 * 3. mappingOutput 中恰有一个 KC 回显 sourceCandidateId=该候选；
 * 4. kcId 不与既有 KC 冲突；conceptId 是既有 conceptId / coreConcept；prerequisite 存在；
 * 5. truthCard 结构合法（身份强制收口到 conceptId/kcId；**一律降为 draft**）；
 * 6. taskKcLinks 至少 1 条，且能匹配既有任务链接或带已绑定的 taskId；linkedKCs 全部存在。
 *
 * 写入：
 * - `aiPromptTemplate.emergentKcPromotion` = 新 ledger（version+1，versions 追加一份 delta 快照）；
 * - 用 updateMany + 旧 template 串 CAS，避免与并发的 replan/generation 互相覆盖；冲突重读重试；
 * - `learner_evidence` 写 `kc:emergent-candidate-promotion`（同 eventId 幂等）。
 * **不修改** `kcAnnotation` / taskKcLinks / kcGraph / 课程快照。
 */
export async function promoteMappedCandidateToPath(input: PromoteMappedCandidateInput): Promise<PromoteMappedCandidateResult> {
  const userId = nonEmptyString(input?.userId);
  const pathId = nonEmptyString(input?.pathId);
  const candidateId = nonEmptyString(input?.candidateId);
  const eventId = nonEmptyString(input?.eventId);
  if (!userId || !pathId || !candidateId || !eventId) fail('invalid-context', 'userId/pathId/candidateId/eventId are required');
  if (eventId.length > 220) fail('invalid-event-id', 'eventId is too long');
  const now = input.now instanceof Date ? input.now : new Date();

  const board = await listEmergentCandidateBoard(userId, { pathId });
  const item = board.items.find((candidate) => candidate.candidateId === candidateId);
  if (!item) fail('candidate-not-found', 'candidate does not exist in this user/path candidate ledger');
  if (item.promotion) {
    if (item.promotion.promotionId && item.review) {
      // 同一候选已升格：只有同一 mapping/review 的幂等重放才返回已有记录，否则拒绝重复升格。
      const rows = await loadPromotionEvidenceRows(userId, pathId);
      for (const row of rows) {
        const promotion = parseEmergentCandidatePromotionRecord(row.payload);
        if (promotion && promotion.candidateId === candidateId) {
          if (promotion.eventId === eventId) {
            const ledger = readEmergentPromotionLedger(
              (await prisma.learning_paths.findUnique({ where: { id: pathId }, select: { aiPromptTemplate: true } }))?.aiPromptTemplate ?? null,
            );
            return {
              promotion,
              pathVersion: promotion.pathVersion,
              idempotent: true,
              ledger: ledger ?? { schema: EMERGENT_KC_PROMOTION_LEDGER_SCHEMA, version: promotion.pathVersion, updatedAt: promotion.promotedAt, versions: [] },
            };
          }
          fail('already-promoted', 'candidate has already been promoted to this path');
        }
      }
    }
    fail('already-promoted', 'candidate has already been promoted to this path');
  }
  if (!item.review) fail('review-required', 'candidate has no explicit review record; refusing to promote');
  if (item.review.decision !== 'verified') fail('review-not-verified', `candidate latest review is ${item.review.decision}; only verified can be promoted`);
  if (item.quote.trim().length < EMERGENT_CANDIDATE_REVIEW_MIN_QUOTE_LENGTH) {
    fail('candidate-missing-quote', 'candidate has no verifiable quote; refusing to promote');
  }
  if (!isValidReviewerId(item.review.reviewerId)) fail('invalid-reviewer', 'review reviewerId is not an explicit human reviewer');

  let lastConflict: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const path = await prisma.learning_paths.findUnique({
      where: { id: pathId },
      select: { id: true, userId: true, aiPromptTemplate: true },
    }) as { id: string; userId?: string | null; aiPromptTemplate: string | null } | null;
    if (!path || (path.userId && path.userId !== userId)) fail('path-not-found', 'learning path does not exist for this user');
    const rawTemplate: string | null = typeof path.aiPromptTemplate === 'string' ? path.aiPromptTemplate : null;
    const template = parseTemplateJson(rawTemplate);
    const annotation = asRecord(template.kcAnnotation);
    const existingLedger = readEmergentPromotionLedger(template);

    const parsed = buildPromotionValidation(input.mappingOutput, candidateId, { template, annotation, ledger: existingLedger });
    const promotionId = 'kcp_' + sha1Hex(`${pathId}|${candidateId}|${item.review.reviewId}`).slice(0, 20);
    const promotion: EmergentCandidatePromotionRecord = {
      schema: EMERGENT_CANDIDATE_PROMOTION_SCHEMA,
      promotionId,
      candidateId,
      userId,
      pathId,
      eventId,
      reviewId: item.review.reviewId,
      reviewerId: item.review.reviewerId,
      reviewedAt: item.review.reviewedAt,
      kcId: parsed.kcId,
      conceptId: parsed.conceptId,
      name: parsed.name,
      shortLabel: parsed.shortLabel,
      taxonomy: parsed.taxonomy,
      claim: parsed.claim,
      truthCard: parsed.truthCard,
      prerequisiteKCs: parsed.prerequisiteKCs,
      taskKcLinks: parsed.taskKcLinks,
      promotedAt: now.toISOString(),
      pathVersion: (existingLedger?.version ?? 0) + 1,
    };
    const delta = buildPromotionDelta(parsed, candidateId, promotionId);
    const nextLedger: EmergentPromotionLedger = {
      schema: EMERGENT_KC_PROMOTION_LEDGER_SCHEMA,
      version: (existingLedger?.version ?? 0) + 1,
      updatedAt: now.toISOString(),
      versions: [
        ...(existingLedger?.versions ?? []),
        { version: promotion.pathVersion, createdAt: now.toISOString(), promotions: [promotion], delta },
      ].slice(-EMERGENT_KC_PROMOTION_KEEP_VERSIONS),
    };
    const nextTemplateString = JSON.stringify({ ...template, [EMERGENT_KC_PROMOTION_TEMPLATE_KEY]: nextLedger });
    const promotionPayload = JSON.stringify(promotion);
    const promotionEventId = eventId;
    const promotionEvidenceKey = `kc:emergent-promotion:${candidateId}`;
    const evidenceRowId = 'lev_kcp_' + sha1Hex(`${pathId}|${candidateId}|${eventId}`).slice(0, 24);
    try {
      await prisma.$transaction(async (tx) => {
        const updated = await tx.learning_paths.updateMany({
          where: {
            id: pathId,
            userId,
            ...(rawTemplate === null ? { aiPromptTemplate: null } : { aiPromptTemplate: rawTemplate }),
          },
          data: { aiPromptTemplate: nextTemplateString, updatedAt: now },
        });
        if (updated.count !== 1) {
          throw new EmergentPromotionError('path-write-conflict', 'path template changed concurrently');
        }
        await tx.learner_evidence.upsert({
          where: { eventId_evidenceKey: { eventId: promotionEventId, evidenceKey: promotionEvidenceKey } },
          create: {
            id: evidenceRowId,
            eventId: promotionEventId,
            evidenceKey: promotionEvidenceKey,
            userId,
            pathId,
            taskId: parsed.taskKcLinks[0]?.taskId ?? null,
            sessionId: item.sessionId || null,
            evidenceType: EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY,
            actorType: 'user',
            sourceType: 'promotion',
            scorerType: 'human-review',
            measurementType: 'kc-candidate-promotion',
            payload: promotionPayload,
            confidence: 1,
            occurredAt: now,
          },
          update: { payload: promotionPayload, occurredAt: now },
        });
      });
      return { promotion, pathVersion: promotion.pathVersion, idempotent: false, ledger: nextLedger };
    } catch (error) {
      if (error instanceof EmergentPromotionError && error.code === 'path-write-conflict') {
        lastConflict = error;
        continue;
      }
      throw error;
    }
  }
  logger.warn('[emergent-kc-promotion] 路径升格 CAS 连续冲突，放弃写入（不覆盖并发模板）', {
    pathId, candidateId, error: lastConflict instanceof Error ? lastConflict.message : String(lastConflict),
  });
  fail('path-write-conflict', 'path template kept changing concurrently; promotion was not written');
}

/* ============================================================================
 * 5) 新路径版本接线点：把升格账本 delta 合入「新 kcAnnotation」（纯函数，不改入参）
 * ========================================================================== */

function cloneAnnotation(base: Record<string, unknown>): {
  conceptKcs: Array<Record<string, unknown>>;
  taskKcLinks: Array<Record<string, unknown>>;
  kcGraph: { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> };
} {
  const conceptKcs = (Array.isArray(base.conceptKcs) ? base.conceptKcs as unknown[] : []).map((group) => {
    const groupRecord = asRecord(group) ?? {};
    if (Array.isArray(groupRecord.kcs)) {
      return { ...groupRecord, kcs: (groupRecord.kcs as unknown[]).map((kc) => ({ ...(asRecord(kc) ?? {}) })) };
    }
    return { ...groupRecord };
  });
  const taskKcLinks = (Array.isArray(base.taskKcLinks) ? base.taskKcLinks as unknown[] : []).map((link) => {
    const linkRecord = asRecord(link) ?? {};
    return {
      ...linkRecord,
      ...(Array.isArray(linkRecord.linkedKCs) ? { linkedKCs: [...linkRecord.linkedKCs] } : {}),
    };
  });
  const graph = asRecord(base.kcGraph) ?? {};
  const nodes = (Array.isArray(graph.nodes) ? graph.nodes as unknown[] : []).map((node) => ({ ...(asRecord(node) ?? {}) }));
  const edges = (Array.isArray(graph.edges) ? graph.edges as unknown[] : []).map((edge) => ({ ...(asRecord(edge) ?? {}) }));
  return { conceptKcs, taskKcLinks, kcGraph: { nodes, edges } };
}

/**
 * 纯函数：把升格账本里的所有 delta 依版本顺序合入一个 kcAnnotation 副本。
 * - conceptKcs：按 conceptId 合并；kcId 已存在则跳过（不覆盖既有 KC / 幂等）；
 * - taskKcLinks：按 taskId → taskKey → taskTitle 找既有链接并并集 linkedKCs；无匹配才追加；
 * - kcGraph：节点按 kcId、边按 from/to/relation 去重追加；
 * - 不修改入参；不重写原有 byStage 快照（新版本应由调用方决定是否标注阶段归属）。
 * 这是「下一次路径版本」采用升格的接线点：调用方用它生成新的 kcAnnotation 再持久化
 * （本 task 不改 path-kc-mapping/replan 调用链，见报告 partial 说明）。
 */
export function applyEmergentPromotionLedgerToKcAnnotation(
  baseAnnotation: unknown,
  ledger: EmergentPromotionLedger | null | undefined,
): Record<string, unknown> {
  const base = asRecord(baseAnnotation) ?? {};
  const cloned = cloneAnnotation(base);
  if (!ledger || !Array.isArray(ledger.versions)) return { ...base, ...cloned };
  for (const version of ledger.versions) {
    const delta = version?.delta;
    if (!delta) continue;
    for (const group of Array.isArray(delta.conceptKcs) ? delta.conceptKcs : []) {
      const groupRecord = asRecord(group);
      if (!groupRecord) continue;
      const conceptId = nonEmptyString(groupRecord.conceptId);
      const kcs = Array.isArray(groupRecord.kcs) ? groupRecord.kcs as unknown[] : [];
      if (!conceptId || kcs.length === 0) continue;
      let target = cloned.conceptKcs.find((g) => nonEmptyString(g.conceptId) === conceptId);
      if (!target) {
        target = { conceptId, kcs: [] };
        cloned.conceptKcs.push(target);
      }
      if (!Array.isArray(target.kcs)) target.kcs = [];
      const targetKcs = target.kcs as Array<Record<string, unknown>>;
      for (const kc of kcs) {
        const kcRecord = asRecord(kc);
        const kcId = nonEmptyString(kcRecord?.kcId);
        if (!kcRecord || !kcId) continue;
        if (targetKcs.some((existing) => nonEmptyString(existing.kcId) === kcId)) continue;
        targetKcs.push({ ...kcRecord });
      }
    }
    for (const rawLink of Array.isArray(delta.taskKcLinks) ? delta.taskKcLinks : []) {
      const link = asRecord(rawLink);
      if (!link || !Array.isArray(link.linkedKCs)) continue;
      const linkedKCs = (link.linkedKCs as unknown[]).map((id) => nonEmptyString(id)).filter((id): id is string => !!id);
      if (linkedKCs.length === 0) continue;
      const idx = findExistingTaskLinkIndex(cloned.taskKcLinks, {
        taskId: nonEmptyString(link.taskId) ?? undefined,
        taskKey: nonEmptyString(link.taskKey) ?? undefined,
        taskTitle: nonEmptyString(link.taskTitle) ?? undefined,
      });
      if (idx >= 0) {
        const existing = cloned.taskKcLinks[idx];
        const existingLinks = Array.isArray(existing.linkedKCs) ? existing.linkedKCs as string[] : [];
        existing.linkedKCs = Array.from(new Set([...existingLinks, ...linkedKCs]));
      } else {
        cloned.taskKcLinks.push({ ...link, linkedKCs: [...linkedKCs] });
      }
    }
    const deltaGraph = delta.kcGraph;
    for (const node of Array.isArray(deltaGraph?.nodes) ? deltaGraph.nodes : []) {
      const nodeRecord = asRecord(node);
      const kcId = nonEmptyString(nodeRecord?.kcId);
      if (!nodeRecord || !kcId) continue;
      if (cloned.kcGraph.nodes.some((existing) => nonEmptyString(existing.kcId) === kcId)) continue;
      cloned.kcGraph.nodes.push({ ...nodeRecord });
    }
    for (const edge of Array.isArray(deltaGraph?.edges) ? deltaGraph.edges : []) {
      const edgeRecord = asRecord(edge);
      if (!edgeRecord) continue;
      const from = nonEmptyString(edgeRecord.from);
      const to = nonEmptyString(edgeRecord.to);
      if (!from || !to) continue;
      const relation = nonEmptyString(edgeRecord.relation) ?? 'prerequisite';
      const exists = cloned.kcGraph.edges.some((existing) =>
        nonEmptyString(existing.from) === from
        && nonEmptyString(existing.to) === to
        && (nonEmptyString(existing.relation) ?? 'prerequisite') === relation);
      if (!exists) cloned.kcGraph.edges.push({ ...edgeRecord, from, to, relation });
    }
  }
  return { ...base, ...cloned };
}

/** 模板读侧 helper：返回「下一次路径版本」应采用的 kcAnnotation（纯函数，不落库）。 */
export function resolveNextKcAnnotationFromTemplate(template: unknown): Record<string, unknown> | null {
  const parsed = parseTemplateJson(template);
  const annotation = asRecord(parsed.kcAnnotation);
  if (!annotation) return null;
  const ledger = readEmergentPromotionLedger(parsed);
  if (!ledger || ledger.versions.length === 0) return annotation;
  return applyEmergentPromotionLedgerToKcAnnotation(annotation, ledger);
}
