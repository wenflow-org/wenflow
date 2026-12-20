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
