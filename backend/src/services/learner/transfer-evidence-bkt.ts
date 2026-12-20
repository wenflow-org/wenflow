/**
 * P2 evidence → BKT reducer（通用，不针对具体课例）。
 *
 * 只有 verified truthCard、active、independent、correct、level∈{near,far}、conf≥.70、无 wrongConcept
 * 的 transfer:evidence 才能变成一次正向 BKT 观测；cued/supported、needs_review、draft 不驱动 BKT。
 * 每个 evidence.id 只应用一次（幂等账本在 concept-beliefs payload.appliedEvidenceIds；重复 review 不追加观测）。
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

/**
 * 纯函数：从 learner_evidence 行中选出允许驱动 BKT 的观测。
 * 不合格的行不报错、只记 skippedReasons；同一 evidenceId 只留一次。
 */
export function selectTransferEvidenceBktObservations(
  rows: Array<{ id: string; payload: string | null | undefined }>,
): TransferEvidenceBktSelection {
  const observations: TransferEvidenceBktObservation[] = [];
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
    observations.push({ evidenceId: id, conceptKey, observed: true });
  }
  return { observations, skippedReasons };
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
