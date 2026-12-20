/**
 * P2 evidence → BKT reducer（通用，不针对具体课例）。
 *
 * 只有 verified truthCard、active、independent、correct、level∈{near,far}、conf≥.70、无 wrongConcept
 * 的 transfer:evidence 才能变成一次正向 BKT 观测；cued/supported、needs_review、draft 不驱动 BKT。
 * 同一学习者消息 × 同一 KC 只产 **1 个** BKT 观测（即使该消息有多个 criterion 证据行；选 level 更高、
 * confidence 更高的代表行）；账本仍按代表行的 evidence.id 幂等（重复 review 不追加观测）。
 */
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { conceptBeliefService, type ConceptObservation } from './concept-belief.service';

export const TRANSFER_EVIDENCE_BKT_MIN_CONFIDENCE = 0.7;
const TRANSFER_LEVELS = new Set(['near', 'far']);

export interface TransferEvidenceBktObservation extends ConceptObservation {
  evidenceId: string;
  conceptKey: string;
  observed: true;
}

export interface TransferEvidenceBktSelection {
  observations: TransferEvidenceBktObservation[];
  skippedReasons: Record<string, number>;
}

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

const LEVEL_RANK: Record<string, number> = { near: 1, far: 2 };

interface BktCandidate {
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
 * 不合格的行不报错、只记 skippedReasons；同一 evidenceId 只留一次；
 * 同一 learner messageId + kcId 的多 criterion 行合并为 1 个观测（far > near，再 confidence 高者胜）。
 */
export function selectTransferEvidenceBktObservations(
  rows: Array<{ id: string; payload: string | null | undefined }>,
): TransferEvidenceBktSelection {
  const groups = new Map<string, BktCandidate>();
  const skippedReasons: Record<string, number> = {};
  const seen = new Set<string>();
  for (const row of rows) {
    const id = String(row?.id ?? '').trim();
    if (!id) { bump(skippedReasons, 'missing-row-id'); continue; }
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(String(row.payload ?? ''));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { bump(skippedReasons, 'invalid-payload'); continue; }
      payload = parsed as Record<string, unknown>;
    } catch { bump(skippedReasons, 'invalid-payload'); continue; }
    if (payload.status !== 'active') { bump(skippedReasons, 'not-active'); continue; }
    if (payload.truthCardSourceStatus !== 'verified') { bump(skippedReasons, 'truthcard-not-verified'); continue; }
    if (payload.independent !== true) { bump(skippedReasons, 'not-independent'); continue; }
    if (payload.correct !== true) { bump(skippedReasons, 'not-correct'); continue; }
    if (typeof payload.level !== 'string' || !TRANSFER_LEVELS.has(payload.level)) { bump(skippedReasons, 'level-not-transfer'); continue; }
    if (payload.wrongConcept !== null && payload.wrongConcept !== undefined && payload.wrongConcept !== '') { bump(skippedReasons, 'wrong-concept'); continue; }
    const confidence = typeof payload.confidence === 'number' ? payload.confidence : Number.NaN;
    if (!Number.isFinite(confidence) || confidence < TRANSFER_EVIDENCE_BKT_MIN_CONFIDENCE) { bump(skippedReasons, 'confidence-below-threshold'); continue; }
    const conceptKey = String(payload.kcName ?? '').trim();
    if (!conceptKey) { bump(skippedReasons, 'missing-concept-key'); continue; }
    if (seen.has(id)) { bump(skippedReasons, 'duplicate-evidence-id'); continue; }
    seen.add(id);
    const quote = payload.quote && typeof payload.quote === 'object' ? payload.quote as Record<string, unknown> : null;
    const rawMessageId = quote?.messageId;
    const messageId = (typeof rawMessageId === 'number' || typeof rawMessageId === 'string') ? String(rawMessageId).trim() : '';
    const kcId = String(payload.kcId ?? '').trim();
    // 没有 messageId 的旧/异常行退回按 evidence.id 去重（不把未知来源强并在一起）。
    const groupKey = messageId ? `message:${messageId}:kc:${kcId || conceptKey}` : `evidence:${id}`;
    const candidate: BktCandidate = {
      observation: { evidenceId: id, conceptKey, observed: true },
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
  return { observations: Array.from(groups.values()).map((group) => group.observation), skippedReasons };
}

export interface TransferEvidenceBktApplyResult {
  rowsScanned: number;
  eligible: number;
  alreadyApplied: number;
  newlyApplied: number;
  skippedReasons: Record<string, number>;
  beliefsCreatedOrUpdated: boolean;
}

/**
 * 读取 path 的 transfer:evidence，应用尚未计入的独立证据观测到 BKT beliefs。
 * 幂等由 conceptBeliefService.applyObservations 的 evidenceId 账本兜底；此处预读只为回报已经/新增数量。
 * 失败由调用方决定 fail-open（review 不应因 BKT 写入失败而整体失败）。
 */
export async function applyActiveTransferEvidenceToBeliefs(
  userId: string,
  pathId: string,
): Promise<TransferEvidenceBktApplyResult> {
  const rows = await prisma.learner_evidence.findMany({
    where: { userId, pathId, evidenceType: 'transfer:evidence' },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    select: { id: true, payload: true },
  });
  const selection = selectTransferEvidenceBktObservations(rows);
  const empty: TransferEvidenceBktApplyResult = {
    rowsScanned: rows.length,
    eligible: selection.observations.length,
    alreadyApplied: 0,
    newlyApplied: 0,
    skippedReasons: selection.skippedReasons,
    beliefsCreatedOrUpdated: false,
  };
  if (selection.observations.length === 0) return empty;

  const before = await conceptBeliefService.getBeliefs(userId, pathId);
  const applied = new Set<string>(Array.isArray(before?.appliedEvidenceIds) ? before.appliedEvidenceIds : []);
  const fresh = selection.observations.filter((obs) => !applied.has(obs.evidenceId));
  const alreadyApplied = selection.observations.length - fresh.length;
  if (fresh.length === 0) return { ...empty, alreadyApplied };

  const result = await conceptBeliefService.applyObservations(userId, pathId, fresh);
  const after = new Set<string>(Array.isArray(result?.appliedEvidenceIds) ? result.appliedEvidenceIds : []);
  const newlyApplied = fresh.filter((obs) => after.has(obs.evidenceId)).length;
  if (newlyApplied > 0) {
    logger.info('[transfer-evidence-bkt] applied independent evidence to BKT', {
      userId, pathId, eligible: selection.observations.length, alreadyApplied, newlyApplied,
    });
  }
  return { ...empty, alreadyApplied, newlyApplied, beliefsCreatedOrUpdated: newlyApplied > 0 };
}
