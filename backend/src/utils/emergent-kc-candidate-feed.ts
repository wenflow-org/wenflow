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
/** 语义分诊：模型对候选相对课堂契约/既有学习信号的关系判断（仅候选，不是掌握结论）。 */
export type EmergentCandidateRelation = 'new_claim' | 'extension' | 'boundary' | 'restatement' | 'open_question' | 'misconception' | 'unreviewed';
export type EmergentCandidateNovelty = 'novel' | 'partial' | 'already_covered' | 'unreviewed';
export type EmergentCandidateRelevance = 'next_stage' | 'next_lesson' | 'low' | 'unknown';
export type EmergentCandidateExtractionMethod = 'llm' | 'deterministic-fallback';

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
  /** 语义分诊字段（2026-12-20 追加；旧确定性候选可缺省 → 按 unreviewed 处理）。 */
  relation?: EmergentCandidateRelation;
  novelty?: EmergentCandidateNovelty;
  relevance?: EmergentCandidateRelevance;
  anchorKc?: string | null;
  confidence?: number | null;
  rationale?: string | null;
  extractionMethod?: EmergentCandidateExtractionMethod;
  model?: string | null;
  /** 本次语义抽取运行标识（transport：同一 session 重跑时用最新一次的成功结果替换旧候选集；不参与语义）。 */
  extractionRunId?: string;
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
  relation?: EmergentCandidateRelation;
  novelty?: EmergentCandidateNovelty;
  relevance?: EmergentCandidateRelevance;
  anchorKc?: string | null;
  confidence?: number | null;
  rationale?: string | null;
  extractionMethod?: EmergentCandidateExtractionMethod;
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
      ...(candidate.relation ? { relation: candidate.relation } : {}),
      ...(candidate.novelty ? { novelty: candidate.novelty } : {}),
      ...(candidate.relevance ? { relevance: candidate.relevance } : {}),
      ...(candidate.anchorKc !== undefined ? { anchorKc: candidate.anchorKc } : {}),
      ...(candidate.confidence !== undefined ? { confidence: candidate.confidence } : {}),
      ...(candidate.rationale !== undefined ? { rationale: candidate.rationale } : {}),
      ...(candidate.extractionMethod ? { extractionMethod: candidate.extractionMethod } : {}),
    });
    if (out.length >= cap) break;
  }
  return out;
}

export function isEmergentKcCandidateEvidenceType(evidenceType: string): boolean {
  return evidenceType === EMERGENT_KC_CANDIDATE_EVIDENCE_KEY;
}

export interface EmergentFeedSelectionResult {
  candidates: EmergentKcCandidateFeedItem[];
  dropped: Array<{ label: string; reason: 'semantic_untriaged' | 'semantic_already_covered' | 'semantic_restatement' | 'semantic_misconception' | 'semantic_relevance' }>;
}

/**
 * feed 层的唯一语义判断来源是 LLM 写进 payload 的分诊字段：relation / novelty / relevance。
 * 代码不按 label 字面做相似度、去重或改写语义：面对无穷课堂 case，字面匹配不具备语义理解。
 * untriaged（旧确定性候选/缺字段）不进入 feed；需要先由模型重新分诊（或重新抽取）后才有资格。
 * allowedRelevance 用于运输层筛选：stage 设计只取 next_stage，下节 recap 取 next_stage/next_lesson；
 * low 永远不喂。
 */
export function selectEmergentCandidatesForFeed(
  candidates: EmergentKcCandidateFeedItem[],
  options: { allowedRelevance?: readonly EmergentCandidateRelevance[] } = {},
): EmergentFeedSelectionResult {
  const kept: EmergentKcCandidateFeedItem[] = [];
  const dropped: EmergentFeedSelectionResult['dropped'] = [];
  for (const candidate of candidates) {
    const novelty = candidate.novelty;
    const relation = candidate.relation;
    const relevance = candidate.relevance;
    if (!novelty || novelty === 'unreviewed' || !relation || relation === 'unreviewed' || !relevance || relevance === 'unknown') {
      dropped.push({ label: candidate.label, reason: 'semantic_untriaged' });
      continue;
    }
    if (novelty === 'already_covered') {
      dropped.push({ label: candidate.label, reason: 'semantic_already_covered' });
      continue;
    }
    if (relation === 'restatement') {
      dropped.push({ label: candidate.label, reason: 'semantic_restatement' });
      continue;
    }
    if (relation === 'misconception') {
      dropped.push({ label: candidate.label, reason: 'semantic_misconception' });
      continue;
    }
    if (relevance === 'low' || (options.allowedRelevance && !options.allowedRelevance.includes(relevance))) {
      dropped.push({ label: candidate.label, reason: 'semantic_relevance' });
      continue;
    }
    kept.push(candidate);
  }
  return { candidates: kept, dropped };
}
