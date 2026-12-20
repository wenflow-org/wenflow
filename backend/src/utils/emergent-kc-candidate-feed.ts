/**
 * 课堂涌现候选的共享类型/只读 feed 投影（无 DB、无 services 依赖）。
 * 放在 utils 是为了让 learning（progressive-design）与 ai-teaching 都能读取，
 * 而不新增服务域之间的跨域 import（见 check-service-domain-coupling.mjs）。
 */
export const EMERGENT_KC_CANDIDATE_EVIDENCE_KEY = 'kc:emergent-candidate';
export const EMERGENT_KC_CANDIDATE_SCHEMA = 'kc:emergent-candidate/v1';
export const MAX_EMERGENT_KC_CANDIDATES_IN_FEED = 5;

export type EmergentKcCandidateKind = 'new_knowledge_point' | 'open_question';
export type EmergentKcCandidateSource =
  | 'learner_summary'
  | 'learner_understanding'
  | 'teacher_supplement'
  | 'knowledge_state_new'
  | 'wrapup_knowledge_item'
  | 'parking_lot';
export type EmergentCandidateQuoteSource = 'learner_message' | 'teacher_message' | 'parking_lot' | 'none';

export interface EmergentKcCandidateProvenance {
  sessionId: string;
  messageId: number | null;
  quote: string | null;
  quoteSource: EmergentCandidateQuoteSource;
  quoteSha: string | null;
}

export interface EmergentKcCandidatePayload {
  schema: typeof EMERGENT_KC_CANDIDATE_SCHEMA;
  candidateId: string;
  label: string;
  claim: string;
  kind: EmergentKcCandidateKind;
  source: EmergentKcCandidateSource;
  sourceFlags: string[];
  actor: 'learner' | 'teacher' | 'mixed' | 'system';
  provenance: EmergentKcCandidateProvenance;
  status: 'candidate';
  reviewStatus: 'unreviewed';
  observedStatus?: string | null;
  observedProgress?: number | null;
  createdAt: string;
}

/** 给下节课 / 下一阶段设计的最小投影（只读、带 quote，不带 mastery）。 */
export interface EmergentKcCandidateFeedItem {
  candidateId: string;
  label: string;
  claim: string;
  kind: EmergentKcCandidateKind;
  source: EmergentKcCandidateSource;
  quote: string;
  messageId: number | null;
  sessionId: string;
  taskId: string | null;
}

export function normalizeCandidateLabel(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, '');
}

export function parseEmergentKcCandidatePayload(payload: unknown): EmergentKcCandidatePayload | null {
  try {
    const record = typeof payload === 'string' ? JSON.parse(payload) as unknown : payload;
    if (!record || typeof record !== 'object') return null;
    const candidate = record as Partial<EmergentKcCandidatePayload>;
    if (candidate.schema !== EMERGENT_KC_CANDIDATE_SCHEMA) return null;
    if (typeof candidate.label !== 'string' || !candidate.label.trim()) return null;
    if (typeof candidate.candidateId !== 'string') return null;
    if (!candidate.provenance || typeof candidate.provenance !== 'object') return null;
    return candidate as EmergentKcCandidatePayload;
  } catch {
    return null;
  }
}

/** 设计输入只收带可追溯原话（quote≥8 字）的候选；无 quote 的候选不喂给下游。 */
export function buildEmergentCandidateFeed(
  rows: Array<{ payload: unknown; taskId?: string | null }>,
  cap = MAX_EMERGENT_KC_CANDIDATES_IN_FEED,
): EmergentKcCandidateFeedItem[] {
  const out: EmergentKcCandidateFeedItem[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const candidate = parseEmergentKcCandidatePayload(row.payload);
    if (!candidate) continue;
    const quote = candidate.provenance.quote;
    if (typeof quote !== 'string' || quote.trim().length < 8) continue;
    const key = normalizeCandidateLabel(candidate.label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      candidateId: candidate.candidateId,
      label: candidate.label,
      claim: candidate.claim,
      kind: candidate.kind,
      source: candidate.source,
      quote: quote.trim(),
      messageId: typeof candidate.provenance.messageId === 'number' ? candidate.provenance.messageId : null,
      sessionId: candidate.provenance.sessionId,
      taskId: row.taskId ?? null,
    });
    if (out.length >= cap) break;
  }
  return out;
}

export function isEmergentKcCandidateEvidenceType(evidenceType: string): boolean {
  return evidenceType === EMERGENT_KC_CANDIDATE_EVIDENCE_KEY;
}

const NOVELTY_OVERLAP_MIN = 0.25;
const NOVELTY_REVERSE_MIN = 0.6;

function normalizeOverlapText(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function overlapBigrams(value: string): Set<string> {
  const chars = Array.from(value);
  const out = new Set<string>();
  for (let i = 0; i < chars.length - 1; i += 1) out.add(chars[i] + chars[i + 1]);
  return out;
}

function overlapCoverage(candidate: Set<string>, baseline: Set<string>): { hits: number; coverage: number } {
  let hits = 0;
  for (const gram of candidate) if (baseline.has(gram)) hits += 1;
  return { hits, coverage: candidate.size > 0 ? hits / candidate.size : 0 };
}

export interface NovelEmergentCandidateFilterResult {
  candidates: EmergentKcCandidateFeedItem[];
  dropped: Array<{ label: string; matched: string; coverage: number; reason: 'exact' | 'overlap' }>;
}

/**
 * 只喂「增量」候选：去掉已被上一阶段 stillLearning / parkingLot / gaps / fragile 等现有信号覆盖的条目。
 *
 * 2026-12-20 A/B 实证：6078 stage2 的 4 条候选中有 3 条与 baseline stillLearning 同名、1 条近义复述；
 * 全量注入后强 judge 反而稳定偏好 baseline（重复线索把设计带偏）。此函数在 feed 层做确定性去重，
 * 不改候选 ledger（raw 证据仍保留可审计），不影响任何 gate/核心 KC。
 *
 * 判定：归一化后互为子串（≥6 字）；或 candidate bigram 覆盖率≥25%（至少 2 个 bigram）；
 * 或 baseline 向 candidate 的覆盖率≥60%（针对短 baseline 名/同义复述）。
 */
export function filterNovelEmergentCandidates(
  candidates: EmergentKcCandidateFeedItem[],
  baselineTexts: Array<string | null | undefined>,
): NovelEmergentCandidateFilterResult {
  const baseline = baselineTexts
    .map((text) => normalizeOverlapText(String(text ?? '')))
    .filter((text) => text.length >= 4)
    .map((text) => ({ text, bigrams: overlapBigrams(text) }));
  const kept: EmergentKcCandidateFeedItem[] = [];
  const dropped: NovelEmergentCandidateFilterResult['dropped'] = [];
  for (const candidate of candidates) {
    const labelText = normalizeOverlapText(candidate.label);
    const labelBigrams = overlapBigrams(labelText);
    let duplicate: { matched: string; coverage: number; reason: 'exact' | 'overlap' } | null = null;
    for (const base of baseline) {
      if (labelText.length >= 6 && (base.text.includes(labelText) || labelText.includes(base.text))) {
        duplicate = { matched: base.text.slice(0, 80), coverage: 1, reason: 'exact' };
        break;
      }
      const forward = overlapCoverage(labelBigrams, base.bigrams);
      if (forward.hits >= 2 && forward.coverage >= NOVELTY_OVERLAP_MIN) {
        duplicate = { matched: base.text.slice(0, 80), coverage: Number(forward.coverage.toFixed(2)), reason: 'overlap' };
        break;
      }
      const reverse = overlapCoverage(base.bigrams, labelBigrams);
      if (base.bigrams.size >= 3 && reverse.hits >= 2 && reverse.coverage >= NOVELTY_REVERSE_MIN) {
        duplicate = { matched: base.text.slice(0, 80), coverage: Number(reverse.coverage.toFixed(2)), reason: 'overlap' };
        break;
      }
    }
    if (duplicate) dropped.push({ label: candidate.label, ...duplicate });
    else kept.push(candidate);
  }
  return { candidates: kept, dropped };
}
