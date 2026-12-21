/**
 * E2：7 天延迟迁移验证队列（设计 + 确定性队列构建，纯函数；不写库、不写回掌握）。
 *
 * 重要区分：
 *   - 24–72h retention-probe（既有 `learner_projections.scope='retention-probe'`）是保持探针，**不是**本队列；
 *   - 本队列针对「已出现独立正确迁移证据」的概念，在首次独立正确证据后 7 天（+3 天窗口）安排一次延迟迁移验证；
 *   - 是否以及如何把验证结果回写掌握度，由 C6/C3 定义（`probePlan` / `delayed mastered`）；
 *     本模块只产出 pending 队列，`writeback: 'not_applied'`。
 *
 * 资格只做**显式字段运输**（来自 transfer:evidence/v1 的字段）：
 *   evidenceType === 'transfer:evidence' && independent === true && correct === true
 *   && status === 'active' && truthCardSourceStatus === 'verified'
 * 不对 quote/rationale 文本做任何关键词、正则或相似度判断。
 */
import {
  SEVEN_DAY_DELAY_DAYS,
  SEVEN_DAY_WINDOW_DAYS,
  derivePseudoId,
  pseudonymize,
} from './pressure-schema';

export const DELAYED_VERIFICATION_SCHEMA = 'delayed-verification-queue/v1';
export const DELAYED_VERIFICATION_CRITERIA = [
  "evidenceType === 'transfer:evidence'",
  'payload.independent === true',
  'payload.correct === true',
  "payload.status === 'active'",
  "payload.truthCardSourceStatus === 'verified'",
  'conceptRef = payload.conceptId || payload.kcId || payload.kcName（仅字段选择，不做语义推断）',
].join(' && ');

export interface RawVerificationEvidenceRow {
  id: string;
  userId: string;
  pathId?: string | null;
  conceptKey?: string | null;
  evidenceType: string;
  occurredAt: Date | string;
  payload: string | null;
}

export interface DelayedQueueOptions {
  now: Date;
  salt: string;
  delayDays?: number;
  windowDays?: number;
}

export type DelayedBucket = 'upcoming' | 'due' | 'missed';

export interface DelayedQueueCandidate {
  candidateId: string;
  learnerKey: string;
  pathKey: string | null;
  /** 稳定概念引用（conceptId / kcId 优先；否则 conceptKey 文本）。 */
  conceptRef: string;
  conceptKey: string | null;
  learnedAt: string;
  dueAt: string;
  windowEndsAt: string;
  delayDays: number;
  windowDays: number;
  basisEvidenceRefs: string[];
  bucket: DelayedBucket;
  writeback: 'not_applied';
}

export interface DelayedVerificationQueue {
  schema: typeof DELAYED_VERIFICATION_SCHEMA;
  generatedAt: string;
  delayDays: number;
  windowDays: number;
  criteria: string;
  counts: {
    evidenceRowsScanned: number;
    qualifyingEvidence: number;
    skippedNotQualifying: number;
    skippedMissingConcept: number;
    candidates: number;
    upcoming: number;
    due: number;
    missed: number;
  };
  candidates: DelayedQueueCandidate[];
  notes: string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const toMs = (v: Date | string): number | null => { const ms = v instanceof Date ? v.getTime() : Date.parse(v); return Number.isFinite(ms) ? ms : null; };
const parsePayload = (text: string | null): Obj | null => {
  if (!text) return null;
  try { const parsed: unknown = JSON.parse(text); return isObj(parsed) ? parsed : null; } catch { return null; }
};

export function isQualifyingTransferEvidence(row: RawVerificationEvidenceRow): { qualifies: boolean; conceptRef: string | null; conceptKey: string | null; reason: string } {
  if (row.evidenceType !== 'transfer:evidence') return { qualifies: false, conceptRef: null, conceptKey: null, reason: 'not_transfer_evidence' };
  const payload = parsePayload(row.payload);
  if (!payload) return { qualifies: false, conceptRef: null, conceptKey: null, reason: 'payload_unparseable' };
  if (payload.independent !== true) return { qualifies: false, conceptRef: null, conceptKey: null, reason: 'not_independent' };
  if (payload.correct !== true) return { qualifies: false, conceptRef: null, conceptKey: null, reason: 'not_correct' };
  if (payload.status !== 'active') return { qualifies: false, conceptRef: null, conceptKey: null, reason: 'status_not_active' };
  if (payload.truthCardSourceStatus !== 'verified') return { qualifies: false, conceptRef: null, conceptKey: null, reason: 'truthcard_not_verified' };
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v : null);
  const conceptRef = str(payload.conceptId) ?? str(payload.kcId) ?? str(payload.kcName) ?? str(row.conceptKey);
  const conceptKey = str(payload.kcName) ?? str(row.conceptKey) ?? str(payload.kcId) ?? str(payload.conceptId);
  if (conceptRef === null) return { qualifies: false, conceptRef: null, conceptKey, reason: 'missing_concept_ref' };
  return { qualifies: true, conceptRef, conceptKey, reason: 'ok' };
}

export function buildSevenDayDelayedQueue(
  evidence: readonly RawVerificationEvidenceRow[],
  partial: DelayedQueueOptions,
): DelayedVerificationQueue {
  const delayDays = partial.delayDays ?? SEVEN_DAY_DELAY_DAYS;
  const windowDays = partial.windowDays ?? SEVEN_DAY_WINDOW_DAYS;
  if (!Number.isFinite(delayDays) || delayDays <= 0) throw new Error('delayDays must be > 0');
  if (!Number.isFinite(windowDays) || windowDays < 0) throw new Error('windowDays must be >= 0');
  const nowMs = partial.now.getTime();
  const salt = partial.salt;
  const dayMs = 24 * 3600_000;

  let skippedNotQualifying = 0;
  let skippedMissingConcept = 0;
  let qualifyingEvidence = 0;
  const grouped = new Map<string, Array<{ learnerKey: string; pathKey: string | null; conceptRef: string; conceptKey: string | null; ms: number; evidenceRef: string }>>();
  for (const row of evidence) {
    const q = isQualifyingTransferEvidence(row);
    if (!q.qualifies || q.conceptRef === null) {
      if (q.reason === 'missing_concept_ref') skippedMissingConcept += 1;
      else skippedNotQualifying += 1;
      continue;
    }
    const ms = toMs(row.occurredAt);
    if (ms === null) { skippedNotQualifying += 1; continue; }
    qualifyingEvidence += 1;
    const learnerKey = pseudonymize('learner', row.userId, salt);
    const key = `${learnerKey}|${q.conceptRef}`;
    const claim = {
      learnerKey,
      pathKey: row.pathId ? pseudonymize('path', row.pathId, salt) : null,
      conceptRef: q.conceptRef,
      conceptKey: q.conceptKey,
      ms,
      evidenceRef: pseudonymize('evidence', row.id, salt),
    };
    const list = grouped.get(key) ?? [];
    list.push(claim);
    grouped.set(key, list);
  }

  const candidates: DelayedQueueCandidate[] = [];
  for (const claims of grouped.values()) {
    claims.sort((a, b) => a.ms - b.ms || a.evidenceRef.localeCompare(b.evidenceRef));
    const cycles: Array<{ startMs: number; windowEndsAtMs: number; refs: string[]; conceptKey: string | null }> = [];
    for (const claim of claims) {
      const current = cycles[cycles.length - 1];
      if (!current || claim.ms > current.windowEndsAtMs) {
        cycles.push({
          startMs: claim.ms,
          windowEndsAtMs: claim.ms + (delayDays + windowDays) * dayMs,
          refs: [claim.evidenceRef],
          conceptKey: claim.conceptKey,
        });
      } else {
        current.refs.push(claim.evidenceRef);
        if (current.conceptKey === null) current.conceptKey = claim.conceptKey;
      }
    }
    for (const cycle of cycles) {
      const dueMs = cycle.startMs + delayDays * dayMs;
      const bucket: DelayedBucket = nowMs < dueMs ? 'upcoming' : nowMs <= cycle.windowEndsAtMs ? 'due' : 'missed';
      const base = claims[0];
      candidates.push({
        candidateId: derivePseudoId('candidate', ['delayed-verification/v1', base.learnerKey, base.conceptRef, String(cycle.startMs)], salt),
        learnerKey: base.learnerKey,
        pathKey: base.pathKey,
        conceptRef: base.conceptRef,
        conceptKey: cycle.conceptKey,
        learnedAt: new Date(cycle.startMs).toISOString(),
        dueAt: new Date(dueMs).toISOString(),
        windowEndsAt: new Date(cycle.windowEndsAtMs).toISOString(),
        delayDays,
        windowDays,
        basisEvidenceRefs: [...cycle.refs].sort(),
        bucket,
        writeback: 'not_applied',
      });
    }
  }
  candidates.sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt) || a.candidateId.localeCompare(b.candidateId));
  const counts = {
    evidenceRowsScanned: evidence.length,
    qualifyingEvidence,
    skippedNotQualifying,
    skippedMissingConcept,
    candidates: candidates.length,
    upcoming: candidates.filter((c) => c.bucket === 'upcoming').length,
    due: candidates.filter((c) => c.bucket === 'due').length,
    missed: candidates.filter((c) => c.bucket === 'missed').length,
  };
  return {
    schema: DELAYED_VERIFICATION_SCHEMA,
    generatedAt: partial.now.toISOString(),
    delayDays,
    windowDays,
    criteria: DELAYED_VERIFICATION_CRITERIA,
    counts,
    candidates,
    notes: [
      '本队列不是 24–72h retention-probe；两者口径不同，不合并统计。',
      '仅生成 pending 验证队列；不写库、不写回掌握（writeback=not_applied）。是否/如何回写由 C6/C3 的 probePlan + delayed mastered 定义。',
      '资格判断只用 transfer:evidence/v1 的显式字段；不读 quote 文本做关键词/相似度判断。',
      'learner/path/evidence 均为 HMAC 伪名化；同一 salt 可复算对齐。',
      '窗口：[dueAt, windowEndsAt] 内为 due；dueAt 之前为 upcoming；超过 windowEndsAt 仍未验证为 missed（不当作失败）。',
    ],
  };
}
