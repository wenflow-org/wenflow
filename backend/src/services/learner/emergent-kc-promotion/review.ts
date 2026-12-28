/**
 * 涌现候选审校记录（按 eventId 幂等：同 eventId 重放 upsert 覆盖同一行，不同 eventId 追加新行）与候选/审校/升格 DB 读取器。
 */
import prisma from '../../../config/database';
import {
  EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
  parseEmergentKcCandidatePayload,
  type EmergentKcCandidatePayload,
} from '../../../utils/emergent-kc-candidate-feed';
import {
  EMERGENT_CANDIDATE_BOARD_SCAN_LIMIT,
  EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY,
  EMERGENT_CANDIDATE_REVIEW_DECISIONS,
  EMERGENT_CANDIDATE_REVIEW_EVIDENCE_KEY,
  EMERGENT_CANDIDATE_REVIEW_MIN_QUOTE_LENGTH,
  EMERGENT_CANDIDATE_REVIEW_SCAN_LIMIT,
  EMERGENT_CANDIDATE_REVIEW_SCHEMA,
  asRecord,
  fail,
  isValidReviewerId,
  nonEmptyString,
  sha1Hex,
  toIso,
  type CandidateEvidenceRow,
  type EmergentCandidateReviewInput,
  type EmergentCandidateReviewRecord,
  type EmergentCandidateSnapshot,
} from './types';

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

export function snapshotFromCandidate(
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

export async function loadCandidateEvidenceRows(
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

export async function loadReviewEvidenceRows(userId: string, pathId: string | null): Promise<CandidateEvidenceRow[]> {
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

export async function loadPromotionEvidenceRows(userId: string, pathId: string | null): Promise<CandidateEvidenceRow[]> {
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
 * 写一条显式审校记录（按 eventId 幂等 upsert 的证据行；不改候选本身、不改路径、不改课堂）。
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
