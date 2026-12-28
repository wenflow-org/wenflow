/**
 * Evidence-derived truth table (C3, 2026-12-21).
 *
 * READ-ONLY projection over `learner_evidence` rows whose evidenceType is 'transfer:evidence'.
 * It never reads `lessonReport`, never calls an LLM and never writes to the ledger.
 *
 * Rules (aligned with the project's evidence-state semantics and the user's semantic-boundary red line):
 * - Every semantic field (level / independence / correct / wrongConcept) is taken verbatim from the
 *   persisted judge output; code only evaluates enums / booleans / numeric thresholds / timestamps /
 *   session ids. No keyword/literal-similarity/default semantic values are invented here.
 * - Only status='active' rows with truthCardSourceStatus='verified' can count. needs_review/disputed
 *   rows are shown on evidence cards but never counted.
 * - `met` is NOT computed and is NOT a hard gate: this projection is advisory display only.
 * - Delayed mastery (C6 safe slice) needs: covered -> independent -> at least one far independent row
 *   -> no open wrongConcept -> a second independent correct row in a DIFFERENT session >=24h later.
 *   A future delayed transfer probe must be judged and persisted as a new transfer:evidence row;
 *   `retention:probe:result` (24-72h retention self-check) rows are explicitly NOT counted.
 * - Legacy data (dialogueEvidence / task:completed / other artifact rows) is never read here.
 */
import prisma from '../../config/database';

export const EVIDENCE_TRUTH_TABLE_VERSION = 'evidence-truth-table/v1' as const;
export const FOUR_LABELS = {
  covered: '覆盖',
  independent: '独立',
  learned: '已学会',
  mastered: '已掌握',
} as const;

export const TRANSFER_EVIDENCE_TYPE = 'transfer:evidence';
export const RETENTION_PROBE_TYPE = 'retention:probe:result';
export const TRUTH_TABLE_MIN_CONFIDENCE = 0.7;
export const DELAYED_MASTERY_MIN_GAP_HOURS = 24;
export const DELAYED_PROBE_WINDOW_HOURS = 72;
export const DELAYED_MASTERY_RULE_TEXT =
  'far independent transfer evidence + one more independent correct transfer evidence in a different session at least 24h later; retention:probe:result does not count';

const HOUR_MS = 60 * 60 * 1000;
const TRANSFER_LEVELS = new Set(['near', 'far']);
const COVERED_INDEPENDENCE = new Set(['spontaneous', 'open_invite', 'cued']);
const INDEPENDENT_INDEPENDENCE = new Set(['spontaneous', 'open_invite']);

export type TruthCardStatus = 'verified' | 'draft' | 'disputed' | 'unknown';
export type TruthTableBlockedReasonCode =
  | 'no-transfer-evidence'
  | 'evidence-needs-review'
  | 'truthcard-not-verified'
  | 'truthcard-disputed'
  | 'evidence-unavailable'
  | 'covered-not-independent'
  | 'far-evidence-missing'
  | 'wrong-concept-open'
  | 'delayed-confirmation-pending'
  | 'delayed-confirmation-due'
  | 'evidence-not-counted';

/**
 * 学员可见的阻断原因文案（2026-12-22 R19）： learner-facing，绝不出现 truthCard / 待审校 /
 * 待证据 / 延迟探针 等内部审校态与字段名；只换成学员能理解的话。内部判定仍看 code，
 * 评分语义（covered/independent/learned/mastered 的阈值与延迟确认规则）不变。
 */
export const BLOCKED_REASON_MESSAGES: Record<TruthTableBlockedReasonCode, string> = {
  'no-transfer-evidence': '还没留下可计入的作答记录',
  'evidence-needs-review': '部分作答还在确认中，暂未计入本次统计',
  'truthcard-not-verified': '部分要点的表述还在核对，暂未计入本次统计',
  'truthcard-disputed': '部分要点的表述还在核对，暂未计入本次统计',
  'evidence-unavailable': '本次作答评估暂不可用，未记为没学会',
  'covered-not-independent': '目前只有带提示的作答，独立答对后才会计入',
  'far-evidence-missing': '还缺一次新情境中的独立答对',
  'wrong-concept-open': '还有一个错误概念需要先修正',
  'delayed-confirmation-pending': '已学会，隔天再独立答对一次就会记为已巩固',
  'delayed-confirmation-due': '已到复习确认时间，再做对一次就能记为已巩固',
  'evidence-not-counted': '部分作答未计入本次统计',
};

export interface TruthTableBlockedReason {
  code: TruthTableBlockedReasonCode;
  message: string;
}

export interface TruthTableBlockedReasonCount extends TruthTableBlockedReason {
  count: number;
  kcIds: string[];
}

export interface EvidenceLedgerRowInput {
  id: string;
  sessionId?: string | null;
  taskId?: string | null;
  evidenceType?: string | null;
  payload?: string | Record<string, unknown> | null;
  occurredAt?: Date | string | number | bigint | null;
  createdAt?: Date | string | number | bigint | null;
}

export interface TruthTableKcInput {
  kcId: string;
  kcName?: string | null;
  conceptId?: string | null;
  truthCardSourceStatus?: string | null;
  transferProbeSeeds?: string[] | null;
}

export interface TruthTableScope {
  userId?: string | null;
  pathId?: string | null;
  sessionId?: string | null;
  taskId?: string | null;
}

export interface TruthTableEvidenceCard {
  evidenceId: string;
  sessionId: string | null;
  messageId: number | null;
  criterionId: string | null;
  criterionText: string | null;
  quoteText: string | null;
  level: string | null;
  /** Final (post answer-exposure cap) independence field as persisted. */
  independence: string | null;
  independent: boolean;
  correct: boolean | null;
  wrongConcept: string | null;
  confidence: number | null;
  status: string | null;
  truthCardSourceStatus: string | null;
  exposureCap: string | null;
  occurredAt: string | null;
  /** Whether this row counts toward `covered` (and, if independent, toward `independent`). */
  counted: boolean;
  countedForIndependent: boolean;
  notCountedReasons: TruthTableBlockedReasonCode[];
  isWrongConceptOpen: boolean;
  isNeedsReview: boolean;
}

export interface DelayedConfirmation {
  rule: string;
  minGapHours: number;
  satisfied: boolean;
  anchorEvidenceId: string | null;
  anchorAt: string | null;
  confirmationEvidenceId: string | null;
  confirmedAt: string | null;
  gapHours: number | null;
  /** anchorAt + 24h (ISO); null when there is no far independent evidence to anchor on. */
  dueAt: string | null;
}

export interface TruthTableKc {
  kcId: string;
  kcName: string | null;
  conceptId: string | null;
  truthCardStatus: TruthCardStatus;
  covered: boolean;
  independent: boolean;
  learned: boolean;
  mastered: boolean;
  counts: {
    allRows: number;
    activeRows: number;
    countedRows: number;
    countedIndependentRows: number;
    farIndependentRows: number;
    needsReviewRows: number;
    wrongConceptOpenRows: number;
  };
  delayedConfirmation: DelayedConfirmation;
  blockedReasons: TruthTableBlockedReason[];
  evidence: TruthTableEvidenceCard[];
}

export type DelayedMasteryState = 'not-eligible' | 'awaiting' | 'due' | 'overdue' | 'confirmed';

export interface DelayedMasteryPlanItem {
  kcId: string;
  kcName: string | null;
  state: DelayedMasteryState;
  reason: string | null;
  anchorEvidenceId: string | null;
  anchorAt: string | null;
  dueAt: string | null;
  windowEndsAt: string | null;
  confirmationEvidenceId: string | null;
  confirmedAt: string | null;
  gapHours: number | null;
  probeSeeds: string[];
  /** Delayed probe answers count only after being judged and persisted as a new transfer:evidence row. */
  countsForMastery: 'only-new-transfer-evidence-row-judged-by-transfer-judge';
}

export interface EvidenceTruthTable {
  version: typeof EVIDENCE_TRUTH_TABLE_VERSION;
  generatedAt: string;
  /** Always advisory: never a hard gate; `met` is deliberately not computed here. */
  advisory: true;
  hardGate: false;
  scope: {
    userId: string | null;
    pathId: string | null;
    sessionId: string | null;
    taskId: string | null;
  };
  labels: typeof FOUR_LABELS;
  kcs: TruthTableKc[];
  totals: {
    totalKcs: number;
    covered: number;
    independent: number;
    learned: number;
    mastered: number;
    coveredKcs: string[];
    independentKcs: string[];
    learnedKcs: string[];
    masteredKcs: string[];
    activeRows: number;
    needsReviewRows: number;
    ignoredRetentionProbeRows: number;
    ignoredOutOfRosterRows: number;
    invalidPayloadRows: number;
  };
  blockedReasons: TruthTableBlockedReasonCount[];
  delayedMasteryPlan: DelayedMasteryPlanItem[];
  evidenceCards: TruthTableEvidenceCard[];
  note: string;
}

export interface DeriveEvidenceTruthTableInput {
  rows: EvidenceLedgerRowInput[];
  /** KC roster from the path/task definition; when empty, KCs are discovered from ledger rows only. */
  kcs?: TruthTableKcInput[];
  scope: TruthTableScope;
  now?: Date | string | number;
  ignoredRetentionProbeRows?: number;
  /** Optional extra signal (judge failure marker). When this input is absent, no claim is invented from it; a row payload with evidenceUnavailable=true can still add the KC (see deriveEvidenceTruthTable). */
  evidenceUnavailableKcIds?: string[];
}

type PlainRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is PlainRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function strOrNull(value: unknown): string | null {
  const s = str(value);
  return s || null;
}

function numOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function toEpochMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) { const t = value.getTime(); return Number.isFinite(t) ? t : null; }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

function toIso(value: unknown): string | null {
  const ms = toEpochMs(value);
  return ms === null ? null : new Date(ms).toISOString();
}

function normalizeTruthCardStatus(value: unknown): TruthCardStatus {
  return value === 'verified' || value === 'draft' || value === 'disputed' ? value : 'unknown';
}

function wrongConceptText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.trim() || null;
  if (isPlainRecord(value)) {
    const label = str(value.label);
    const claim = str(value.claim);
    const text = [label, claim].filter(Boolean).join(' / ');
    return text || null;
  }
  return null;
}

function isRepairAddressed(payload: PlainRecord, wrongConcept: unknown): boolean {
  const top = str(payload.repairStatus);
  const alt = str(payload.wrongConceptStatus);
  const nested = isPlainRecord(wrongConcept) ? str(wrongConcept.repairStatus) : '';
  const nestedAlt = isPlainRecord(wrongConcept) ? str(wrongConcept.status) : '';
  return [top, alt, nested, nestedAlt].some((v) => v === 'addressed' || v === 'repaired' || v === 'resolved');
}

function blocked(code: TruthTableBlockedReasonCode): TruthTableBlockedReason {
  return { code, message: BLOCKED_REASON_MESSAGES[code] };
}

function severityOf(code: TruthTableBlockedReasonCode): number {
  // Lower number = more fundamental blocker (kept for stable ordering only).
  const order: TruthTableBlockedReasonCode[] = [
    'evidence-unavailable', 'no-transfer-evidence', 'truthcard-not-verified', 'truthcard-disputed',
    'evidence-needs-review', 'evidence-not-counted', 'covered-not-independent', 'far-evidence-missing',
    'wrong-concept-open', 'delayed-confirmation-pending', 'delayed-confirmation-due',
  ];
  const idx = order.indexOf(code);
  return idx < 0 ? order.length : idx;
}

function pushUniqueReason(list: TruthTableBlockedReason[], code: TruthTableBlockedReasonCode): void {
  if (!list.some((r) => r.code === code)) list.push(blocked(code));
}

interface NormalizedCard extends TruthTableEvidenceCard {
  occurredMs: number | null;
  /** internal: payload.status values not active/needs_review/disputed are preserved on card.status. */
}

function classifyRow(row: EvidenceLedgerRowInput, payload: PlainRecord): NormalizedCard {
  const status = strOrNull(payload.status);
  const truthCardSourceStatus = strOrNull(payload.truthCardSourceStatus);
  const level = strOrNull(payload.level);
  const independence = strOrNull(payload.independence);
  const correct = payload.correct === true ? true : payload.correct === false ? false : null;
  const confidence = numOrNull(payload.confidence);
  const wrongConcept = wrongConceptText(payload.wrongConcept);
  const quote = isPlainRecord(payload.quote) ? payload.quote : null;
  const rawMessageId = quote ? quote.messageId : null;
  const messageId = typeof rawMessageId === 'number' && Number.isFinite(rawMessageId)
    ? rawMessageId
    : typeof rawMessageId === 'string' && rawMessageId.trim() !== '' && Number.isFinite(Number(rawMessageId))
      ? Number(rawMessageId)
      : null;
  const exposureCap = (() => {
    const log = isPlainRecord(payload.answerExposureLog) ? payload.answerExposureLog : null;
    const capInfo = isPlainRecord(payload.independenceCap) ? payload.independenceCap : null;
    return str(log?.cap) || str(capInfo?.cap) || null;
  })();
  const coveredEligible = payload.coveredEligible === false ? false : payload.coveredEligible === true ? true : null;
  const notCountedReasons: TruthTableBlockedReasonCode[] = [];
  const add = (c: TruthTableBlockedReasonCode) => { if (!notCountedReasons.includes(c)) notCountedReasons.push(c); };
  if (status === 'needs_review' || status === 'disputed') add('evidence-needs-review');
  else if (status !== 'active') add('evidence-not-counted');
  if (truthCardSourceStatus !== 'verified') add(truthCardSourceStatus === 'disputed' ? 'truthcard-disputed' : 'truthcard-not-verified');
  if (exposureCap === 'told') add('evidence-not-counted');
  if (coveredEligible === false) add('evidence-not-counted');
  if (correct !== true) add('evidence-not-counted');
  if (wrongConcept !== null) add('wrong-concept-open');
  if (confidence === null || confidence < TRUTH_TABLE_MIN_CONFIDENCE) add('evidence-not-counted');
  if (!level || !TRANSFER_LEVELS.has(level)) add('evidence-not-counted');
  if (!independence || !COVERED_INDEPENDENCE.has(independence)) add('evidence-not-counted');
  const counted = notCountedReasons.length === 0;
  const independentField = counted && independence !== null && INDEPENDENT_INDEPENDENCE.has(independence) && payload.independent !== false;
  const wrongOpen = status === 'active' && wrongConcept !== null && !isRepairAddressed(payload, payload.wrongConcept);
  return {
    evidenceId: row.id,
    sessionId: strOrNull(row.sessionId) ?? strOrNull(payload.sessionId),
    messageId,
    criterionId: strOrNull(payload.criterionId),
    criterionText: strOrNull(payload.criterionText),
    quoteText: quote ? strOrNull(quote.text) : null,
    level,
    independence,
    independent: independentField,
    correct,
    wrongConcept,
    confidence,
    status,
    truthCardSourceStatus,
    exposureCap,
    occurredAt: toIso(row.occurredAt) ?? toIso(row.createdAt),
    counted,
    countedForIndependent: independentField,
    notCountedReasons,
    isWrongConceptOpen: wrongOpen,
    isNeedsReview: status === 'needs_review' || status === 'disputed',
    occurredMs: toEpochMs(row.occurredAt) ?? toEpochMs(row.createdAt),
  };
}

interface DelayedComputation extends DelayedConfirmation {
  farIndependentCount: number;
}

function computeDelayedConfirmation(cards: NormalizedCard[]): DelayedComputation {
  const independent = cards
    .filter((c) => c.countedForIndependent)
    .sort((a, b) => (a.occurredMs ?? 0) - (b.occurredMs ?? 0) || a.evidenceId.localeCompare(b.evidenceId));
  const farIndependent = independent.filter((c) => c.level === 'far');
  const minGapMs = DELAYED_MASTERY_MIN_GAP_HOURS * HOUR_MS;
  let pair: { earlier: NormalizedCard; later: NormalizedCard } | null = null;
  for (let j = 1; j < independent.length && !pair; j += 1) {
    for (let i = 0; i < j; i += 1) {
      const earlier = independent[i];
      const later = independent[j];
      if (earlier.sessionId && later.sessionId && earlier.sessionId === later.sessionId) continue;
      if (!earlier.sessionId || !later.sessionId) continue;
      if (earlier.occurredMs === null || later.occurredMs === null) continue;
      if (later.occurredMs - earlier.occurredMs < minGapMs) continue;
      if (!(earlier.level === 'far' || later.level === 'far')) continue;
      pair = { earlier, later };
      break;
    }
  }
  if (pair) {
    const gapMs = (pair.later.occurredMs as number) - (pair.earlier.occurredMs as number);
    return {
      rule: DELAYED_MASTERY_RULE_TEXT,
      minGapHours: DELAYED_MASTERY_MIN_GAP_HOURS,
      satisfied: true,
      anchorEvidenceId: pair.earlier.evidenceId,
      anchorAt: pair.earlier.occurredAt,
      confirmationEvidenceId: pair.later.evidenceId,
      confirmedAt: pair.later.occurredAt,
      gapHours: Number((gapMs / HOUR_MS).toFixed(2)),
      dueAt: pair.earlier.occurredMs === null ? null : new Date(pair.earlier.occurredMs + minGapMs).toISOString(),
      farIndependentCount: farIndependent.length,
    };
  }
  const anchor = farIndependent.length > 0 ? farIndependent[0] : null;
  return {
    rule: DELAYED_MASTERY_RULE_TEXT,
    minGapHours: DELAYED_MASTERY_MIN_GAP_HOURS,
    satisfied: false,
    anchorEvidenceId: anchor ? anchor.evidenceId : null,
    anchorAt: anchor ? anchor.occurredAt : null,
    confirmationEvidenceId: null,
    confirmedAt: null,
    gapHours: null,
    dueAt: anchor && anchor.occurredMs !== null ? new Date(anchor.occurredMs + minGapMs).toISOString() : null,
    farIndependentCount: farIndependent.length,
  };
}

function buildKcResult(kc: TruthTableKcInput, cards: NormalizedCard[], nowMs: number, unavailable: boolean): TruthTableKc {
  const sorted = [...cards].sort((a, b) => (a.occurredMs ?? 0) - (b.occurredMs ?? 0) || a.evidenceId.localeCompare(b.evidenceId));
  const covered = sorted.some((c) => c.counted);
  const independent = sorted.some((c) => c.countedForIndependent);
  const fe = sorted.filter((c) => c.countedForIndependent);
  const farIndependentRows = fe.filter((c) => c.level === 'far').length;
  const needsReviewRows = sorted.filter((c) => c.isNeedsReview).length;
  const wrongOpenRows = sorted.filter((c) => c.isWrongConceptOpen).length;
  const wrongOpen = wrongOpenRows > 0;
  const delayed = computeDelayedConfirmation(sorted);
  const mastered = independent && farIndependentRows > 0 && !wrongOpen && delayed.satisfied;
  const truthCardStatus = normalizeTruthCardStatus(kc.truthCardSourceStatus);
  const reasons: TruthTableBlockedReason[] = [];
  const activeRows = sorted.filter((c) => c.status === 'active').length;
  if (unavailable && !covered) pushUniqueReason(reasons, 'evidence-unavailable');
  // Pending-review rows are surfaced even when other active rows already cover the KC.
  if (needsReviewRows > 0) pushUniqueReason(reasons, 'evidence-needs-review');
  if (!covered) {
    if (sorted.length === 0) {
      pushUniqueReason(reasons, 'no-transfer-evidence');
    } else if (needsReviewRows > 0) {
      // already recorded above; keep covered=false with no extra 'not counted' noise
    } else if (activeRows > 0) {
      pushUniqueReason(reasons, 'evidence-not-counted');
    } else {
      pushUniqueReason(reasons, 'no-transfer-evidence');
    }
    if (truthCardStatus === 'draft' || truthCardStatus === 'unknown') pushUniqueReason(reasons, 'truthcard-not-verified');
    else if (truthCardStatus === 'disputed') pushUniqueReason(reasons, 'truthcard-disputed');
  } else if (!independent) {
    pushUniqueReason(reasons, 'covered-not-independent');
  }
  if (wrongOpen) pushUniqueReason(reasons, 'wrong-concept-open');
  if (independent && !mastered) {
    if (farIndependentRows === 0) pushUniqueReason(reasons, 'far-evidence-missing');
    if (farIndependentRows > 0 && !wrongOpen) {
      const dueMs = delayed.dueAt ? Date.parse(delayed.dueAt) : NaN;
      // dueAt = anchorAt + 24h; 'due' once now is past the earliest confirmation time.
      const due = Number.isFinite(dueMs) && nowMs >= dueMs;
      pushUniqueReason(reasons, due ? 'delayed-confirmation-due' : 'delayed-confirmation-pending');
    }
  }
  reasons.sort((a, b) => severityOf(a.code) - severityOf(b.code));
  return {
    kcId: kc.kcId,
    kcName: kc.kcName ?? null,
    conceptId: kc.conceptId ?? null,
    truthCardStatus,
    covered,
    independent,
    learned: independent,
    mastered,
    counts: {
      allRows: sorted.length,
      activeRows,
      countedRows: sorted.filter((c) => c.counted).length,
      countedIndependentRows: fe.length,
      farIndependentRows,
      needsReviewRows,
      wrongConceptOpenRows: wrongOpenRows,
    },
    delayedConfirmation: {
      rule: delayed.rule,
      minGapHours: delayed.minGapHours,
      satisfied: delayed.satisfied,
      anchorEvidenceId: delayed.anchorEvidenceId,
      anchorAt: delayed.anchorAt,
      confirmationEvidenceId: delayed.confirmationEvidenceId,
      confirmedAt: delayed.confirmedAt,
      gapHours: delayed.gapHours,
      dueAt: delayed.dueAt,
    },
    blockedReasons: reasons,
    evidence: sorted.map(({ occurredMs: _occurredMs, ...card }) => card),
  };
}

function buildDelayedMasteryPlan(
  kc: TruthTableKc,
  input: TruthTableKcInput,
  nowMs: number,
): DelayedMasteryPlanItem {
  const probeSeeds = Array.isArray(input.transferProbeSeeds)
    ? input.transferProbeSeeds.map((s) => str(s)).filter(Boolean)
    : [];
  const anchor = kc.delayedConfirmation.anchorEvidenceId
    ? kc.evidence.find((c) => c.evidenceId === kc.delayedConfirmation.anchorEvidenceId) || null
    : null;
  const anchorMs = anchor ? toEpochMs(anchor.occurredAt) : null;
  const dueMs = anchorMs === null ? null : anchorMs + DELAYED_MASTERY_MIN_GAP_HOURS * HOUR_MS;
  const windowEndsMs = anchorMs === null ? null : anchorMs + DELAYED_PROBE_WINDOW_HOURS * HOUR_MS;
  let state: DelayedMasteryState;
  let reason: string | null = null;
  if (kc.mastered) {
    state = 'confirmed';
  } else if (kc.counts.farIndependentRows === 0) {
    state = 'not-eligible';
    reason = 'far-independent-required';
  } else if (dueMs === null) {
    state = 'awaiting';
    reason = 'timestamps-missing';
  } else if (nowMs < dueMs) {
    state = 'awaiting';
    reason = 'min-delay-not-reached';
  } else if (windowEndsMs !== null && nowMs <= windowEndsMs) {
    state = 'due';
    reason = 'delayed-probe-due';
  } else {
    state = 'overdue';
    reason = 'delayed-probe-window-passed';
  }
  return {
    kcId: kc.kcId,
    kcName: kc.kcName,
    state,
    reason,
    anchorEvidenceId: kc.delayedConfirmation.anchorEvidenceId,
    anchorAt: kc.delayedConfirmation.anchorAt,
    dueAt: dueMs === null ? null : new Date(dueMs).toISOString(),
    windowEndsAt: windowEndsMs === null ? null : new Date(windowEndsMs).toISOString(),
    confirmationEvidenceId: kc.delayedConfirmation.confirmationEvidenceId,
    confirmedAt: kc.delayedConfirmation.confirmedAt,
    gapHours: kc.delayedConfirmation.gapHours,
    probeSeeds,
    countsForMastery: 'only-new-transfer-evidence-row-judged-by-transfer-judge',
  };
}

function parseRowPayload(row: EvidenceLedgerRowInput): PlainRecord | null {
  const raw = row.payload;
  if (isPlainRecord(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Pure projection: learner_evidence rows (+ optional KC roster) -> EvidenceTruthTable.
 * Never throws on malformed rows; malformed payloads are counted in diagnostics and skipped.
 */
export function deriveEvidenceTruthTable(input: DeriveEvidenceTruthTableInput): EvidenceTruthTable {
  const nowMs = toEpochMs(input.now) ?? Date.now();
  const roster: TruthTableKcInput[] = [];
  const rosterById = new Map<string, TruthTableKcInput>();
  for (const kc of Array.isArray(input.kcs) ? input.kcs : []) {
    const kcId = str(kc?.kcId);
    if (!kcId || rosterById.has(kcId)) continue;
    const normalized: TruthTableKcInput = {
      kcId,
      kcName: strOrNull(kc.kcName),
      conceptId: strOrNull(kc.conceptId),
      truthCardSourceStatus: normalizeTruthCardStatus(kc.truthCardSourceStatus),
      transferProbeSeeds: Array.isArray(kc.transferProbeSeeds)
        ? kc.transferProbeSeeds.map((s) => str(s)).filter(Boolean)
        : [],
    };
    roster.push(normalized);
    rosterById.set(kcId, normalized);
  }
  const restrictToRoster = roster.length > 0;
  const extras: TruthTableKcInput[] = [];
  const cardsByKc = new Map<string, NormalizedCard[]>();
  let ignoredRetentionProbeRows = Number.isFinite(input.ignoredRetentionProbeRows) ? Number(input.ignoredRetentionProbeRows) : 0;
  let ignoredOutOfRosterRows = 0;
  let invalidPayloadRows = 0;
  let activeRows = 0;
  let needsReviewRows = 0;
  const unavailableSet = new Set((input.evidenceUnavailableKcIds || []).map((v) => str(v)).filter(Boolean));
  for (const row of Array.isArray(input.rows) ? input.rows : []) {
    const evidenceType = row?.evidenceType === undefined || row?.evidenceType === null ? TRANSFER_EVIDENCE_TYPE : str(row.evidenceType);
    if (evidenceType === RETENTION_PROBE_TYPE) { ignoredRetentionProbeRows += 1; continue; }
    if (evidenceType !== TRANSFER_EVIDENCE_TYPE) continue;
    const payload = parseRowPayload(row);
    if (!payload) { invalidPayloadRows += 1; continue; }
    const kcId = str(payload.kcId);
    if (!kcId) { invalidPayloadRows += 1; continue; }
    if (restrictToRoster && !rosterById.has(kcId)) { ignoredOutOfRosterRows += 1; continue; }
    if (!rosterById.has(kcId)) {
      const observed: TruthTableKcInput = {
        kcId,
        kcName: strOrNull(payload.kcName),
        conceptId: strOrNull(payload.conceptId),
        truthCardSourceStatus: normalizeTruthCardStatus(payload.truthCardSourceStatus),
      };
      extras.push(observed);
      rosterById.set(kcId, observed);
    }
    const card = classifyRow(row, payload);
    if (payload.evidenceUnavailable === true) unavailableSet.add(kcId);
    const list = cardsByKc.get(kcId) || [];
    list.push(card);
    cardsByKc.set(kcId, list);
    if (card.status === 'active') activeRows += 1;
    if (card.isNeedsReview) needsReviewRows += 1;
  }
  const allKcs = [...roster, ...extras];
  const kcs: TruthTableKc[] = allKcs.map((kc) => {
    const cards = cardsByKc.get(kc.kcId) || [];
    return buildKcResult(kc, cards, nowMs, unavailableSet.has(kc.kcId));
  });
  const delayedMasteryPlan = kcs.map((kc) => buildDelayedMasteryPlan(kc, rosterById.get(kc.kcId) || { kcId: kc.kcId }, nowMs));
  const reasonCounts = new Map<TruthTableBlockedReasonCode, TruthTableBlockedReasonCount>();
  for (const kc of kcs) {
    for (const r of kc.blockedReasons) {
      const existing = reasonCounts.get(r.code);
      if (existing) { existing.count += 1; existing.kcIds.push(kc.kcId); }
      else reasonCounts.set(r.code, { ...r, count: 1, kcIds: [kc.kcId] });
    }
  }
  const blockedReasons = Array.from(reasonCounts.values()).sort((a, b) => severityOf(a.code) - severityOf(b.code));
  const evidenceCards = kcs.flatMap((kc) => kc.evidence);
  return {
    version: EVIDENCE_TRUTH_TABLE_VERSION,
    generatedAt: new Date(nowMs).toISOString(),
    advisory: true,
    hardGate: false,
    scope: {
      userId: strOrNull(input.scope?.userId),
      pathId: strOrNull(input.scope?.pathId),
      sessionId: strOrNull(input.scope?.sessionId),
      taskId: strOrNull(input.scope?.taskId),
    },
    labels: FOUR_LABELS,
    kcs,
    totals: {
      totalKcs: kcs.length,
      covered: kcs.filter((k) => k.covered).length,
      independent: kcs.filter((k) => k.independent).length,
      learned: kcs.filter((k) => k.learned).length,
      mastered: kcs.filter((k) => k.mastered).length,
      coveredKcs: kcs.filter((k) => k.covered).map((k) => k.kcId),
      independentKcs: kcs.filter((k) => k.independent).map((k) => k.kcId),
      learnedKcs: kcs.filter((k) => k.learned).map((k) => k.kcId),
      masteredKcs: kcs.filter((k) => k.mastered).map((k) => k.kcId),
      activeRows,
      needsReviewRows,
      ignoredRetentionProbeRows,
      ignoredOutOfRosterRows,
      invalidPayloadRows,
    },
    blockedReasons,
    delayedMasteryPlan,
    evidenceCards,
    note: '这份记录只统计本课的练习作答，不代表最终成绩；隔天再独立答对一次，才会记为「已巩固」。',
  };
}

export interface LoadEvidenceTruthTableInput {
  userId: string;
  pathId: string;
  sessionId?: string | null;
  taskId?: string | null;
  now?: Date;
}

export function readKcRosterFromAnnotation(
  aiPromptTemplate: string | null | undefined,
  taskId?: string | null,
): TruthTableKcInput[] {
  let template: PlainRecord | null = null;
  try {
    const parsed: unknown = aiPromptTemplate ? JSON.parse(aiPromptTemplate) : null;
    template = isPlainRecord(parsed) ? parsed : null;
  } catch {
    template = null;
  }
  const annotation = template && isPlainRecord(template.kcAnnotation) ? template.kcAnnotation : null;
  if (!annotation) return [];
  const byId = new Map<string, TruthTableKcInput>();
  const order: string[] = [];
  const conceptKcs = Array.isArray(annotation.conceptKcs) ? annotation.conceptKcs : [];
  for (const group of conceptKcs) {
    if (!isPlainRecord(group)) continue;
    const conceptId = strOrNull(group.conceptId);
    const kcs = Array.isArray(group.kcs) ? group.kcs : [];
    for (const item of kcs) {
      if (!isPlainRecord(item)) continue;
      const card = isPlainRecord(item.truthCard) ? item.truthCard : null;
      const kcId = str(item.kcId) || (card ? str(card.kcId) : '');
      if (!kcId || byId.has(kcId)) continue;
      const seeds = card && Array.isArray(card.transferProbeSeeds)
        ? card.transferProbeSeeds.map((s) => str(s)).filter(Boolean)
        : [];
      byId.set(kcId, {
        kcId,
        kcName: strOrNull(item.name) ?? (card ? strOrNull(card.name) : null),
        conceptId,
        truthCardSourceStatus: card ? normalizeTruthCardStatus(card.sourceStatus) : 'unknown',
        transferProbeSeeds: seeds,
      });
      order.push(kcId);
    }
  }
  let selected = order;
  if (taskId) {
    const links = Array.isArray(annotation.taskKcLinks) ? annotation.taskKcLinks : [];
    const link = links.find((entry) => isPlainRecord(entry) && (str(entry.taskId) === taskId || str(entry.taskKey) === taskId));
    const linked = link && isPlainRecord(link) && Array.isArray(link.linkedKCs) ? link.linkedKCs.map((k) => str(k)).filter(Boolean) : [];
    if (linked.length > 0) selected = linked;
  }
  const out: TruthTableKcInput[] = [];
  const seen = new Set<string>();
  for (const kcId of selected) {
    if (seen.has(kcId)) continue;
    seen.add(kcId);
    const existing = byId.get(kcId);
    out.push(existing || { kcId, kcName: null, conceptId: null, truthCardSourceStatus: 'unknown', transferProbeSeeds: [] });
  }
  return out;
}

export interface LoadedEvidenceTruthTable {
  table: EvidenceTruthTable;
  pathTitle: string | null;
}

/**
 * DB loader used by the read-only route: path ownership + session ownership are checked here.
 * Returns null when the path/session does not exist or does not belong to the user.
 */
export async function loadEvidenceTruthTable(
  input: LoadEvidenceTruthTableInput,
): Promise<LoadedEvidenceTruthTable | null> {
  const userId = str(input.userId);
  const pathId = str(input.pathId);
  if (!userId || !pathId) return null;
  const pathRow = await prisma.learning_paths.findFirst({
    where: { id: pathId, userId },
    select: { id: true, title: true, aiPromptTemplate: true },
  });
  if (!pathRow) return null;
  const sessionId = strOrNull(input.sessionId);
  let taskId = strOrNull(input.taskId);
  if (sessionId) {
    const session = await prisma.teaching_sessions.findUnique({
      where: { id: sessionId },
      select: { id: true, userId: true, learningPathId: true, taskId: true },
    });
    if (!session || session.userId !== userId || session.learningPathId !== pathId) return null;
    taskId = taskId ?? strOrNull(session.taskId);
  }
  const roster = readKcRosterFromAnnotation(pathRow.aiPromptTemplate, taskId);
  const rows = await prisma.learner_evidence.findMany({
    where: { userId, pathId, evidenceType: { in: [TRANSFER_EVIDENCE_TYPE, RETENTION_PROBE_TYPE] } },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    select: { id: true, sessionId: true, taskId: true, evidenceType: true, payload: true, occurredAt: true, createdAt: true },
  });
  let ignoredRetentionProbeRows = 0;
  const transferRows: EvidenceLedgerRowInput[] = [];
  for (const row of rows) {
    if (row.evidenceType === RETENTION_PROBE_TYPE) { ignoredRetentionProbeRows += 1; continue; }
    transferRows.push({
      id: row.id,
      sessionId: row.sessionId,
      taskId: row.taskId,
      evidenceType: row.evidenceType,
      payload: row.payload,
      occurredAt: row.occurredAt,
      createdAt: row.createdAt,
    });
  }
  const table = deriveEvidenceTruthTable({
    rows: transferRows,
    kcs: roster,
    scope: { userId, pathId, sessionId, taskId },
    now: input.now,
    ignoredRetentionProbeRows,
  });
  return { table, pathTitle: strOrNull(pathRow.title) };
}