/**
 * 涌现候选审校状态板（只读合成）与 verified-only candidateKcs 输入读模型。
 */
import { parseEmergentKcCandidatePayload } from '../../../utils/emergent-kc-candidate-feed';
import {
  EMERGENT_CANDIDATE_REVIEW_MIN_QUOTE_LENGTH,
  nonEmptyString,
  toIso,
  type CandidateKcMappingInput,
  type EmergentCandidateBoard,
  type EmergentCandidateBoardItem,
  type EmergentCandidatePromotionRecord,
  type EmergentCandidateReviewRecord,
  type EmergentCandidateState,
} from './types';
import {
  loadCandidateEvidenceRows,
  loadPromotionEvidenceRows,
  loadReviewEvidenceRows,
  parseEmergentCandidateReviewRecord,
  snapshotFromCandidate,
} from './review';
import { parseEmergentCandidatePromotionRecord } from './ledger';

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
 */
export function buildKcMapperInputWithCandidates<T extends Record<string, unknown>>(
  baseInput: T,
  candidateKcs: CandidateKcMappingInput[],
): T & { candidateKcs: CandidateKcMappingInput[] } {
  return { ...baseInput, candidateKcs: Array.isArray(candidateKcs) ? candidateKcs : [] };
}
