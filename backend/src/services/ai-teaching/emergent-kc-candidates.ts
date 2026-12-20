/**
 * 课堂涌现知识点候选（P0，2026-12-20，只读候选层）。
 *
 * 目标：课堂里契约外的「新知识点/新理解/教师补充」不再只活在 wrapup 文本里，
 * 而是有稳定出处（sessionId + messageId + quote）的 append-only 候选，供下节课与下一阶段设计只读消费。
 *
 * 明确边界（本期）：
 * - 不写 lessonContract / kcAnnotation / taskKcLinks，不改本课 coreKcs、met、分母、gate；
 * - 不是 transfer:evidence，不进 BKT / review digest；status 恒 candidate，未经审校不得当已掌握；
 * - 优先从现有结构化产物抽取（契约外 knowledgeState 新点、wrapup knowledgeItems、parkingLot），
 *   再用学习者原话/教师原话匹配 quote；匹配不到 quote 的候选仍记账，但不进入设计输入（feed）。
 */
import { createHash } from 'node:crypto';
import prisma from '../../config/database';
import { normalizeConceptName, normalizeForKeywordMatch } from './checkpoint-shared';

export const EMERGENT_KC_CANDIDATE_EVIDENCE_KEY = 'kc:emergent-candidate';
export const EMERGENT_KC_CANDIDATE_SCHEMA = 'kc:emergent-candidate/v1';
export const MAX_EMERGENT_KC_CANDIDATES_PER_SESSION = 3;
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

export interface EmergentCandidateMessage {
  id: number;
  role: string;
  content: string;
}

export interface ExtractEmergentCandidatesArgs {
  session: { id: string; userId: string; learningPathId?: string | null; taskId?: string | null; mode?: string | null };
  context?: { taskKcs?: Array<{ kcId?: string | null; name?: string | null }> } | null;
  lessonContract?: { coreKcs?: Array<{ kcId?: string | null; name?: string | null }> } | null;
  knowledgeState?: Array<{ name?: string | null; status?: string | null; progress?: number | null }> | null;
  wrapup?: unknown;
  parkingLot?: Array<{ topic?: string | null; studentWords?: string | null }> | null;
  messages: EmergentCandidateMessage[];
  occurredAt?: Date;
}

const SUMMARY_CUE = /最受启发|我总结|总结一下|我的总结|我理解|我的理解|原来是这样|原来|记住|收获|一句话|也就是说|这节课我/;
const LEARNER_SUMMARY_CUE = /最受启发|让我意外|我意外|意外的是|我总结|总结一下|我的总结|我理解|我的理解|原来是这样|原来|记住|收获|一句话|也就是说|我发现|关键是/;
const QUESTION_CUE = /[？?]\s*$|为什么|怎么看|是不是|能不能|可不可以/;

function bigramsOf(text: string): Set<string> {
  const chars = Array.from(text);
  const out = new Set<string>();
  for (let i = 0; i < chars.length - 1; i += 1) out.add(chars[i] + chars[i + 1]);
  return out;
}

function splitSentences(content: string): string[] {
  return content
    .split(/(?<=[。！？!?；;\n])/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 6 && part.length <= 280);
}

function quoteText(label: string, candidateTexts: string[]): string | null {
  const labelKey = normalizeForKeywordMatch(label);
  if (!labelKey) return null;
  const labelBigrams = bigramsOf(labelKey);
  if (labelBigrams.size === 0) {
    return candidateTexts.some((text) => normalizeForKeywordMatch(text).includes(labelKey)) ? candidateTexts[0] ?? null : null;
  }
  let best: { text: string; score: number } | null = null;
  for (const text of candidateTexts) {
    const textKey = normalizeForKeywordMatch(text);
    if (!textKey) continue;
    if (textKey.includes(labelKey) || labelKey.includes(textKey)) {
      return text.length <= 280 ? text : text.slice(0, 280);
    }
    const textBigrams = bigramsOf(textKey);
    let hits = 0;
    for (const gram of labelBigrams) if (textBigrams.has(gram)) hits += 1;
    const coverage = hits / labelBigrams.size;
    const minHits = labelBigrams.size <= 3 ? 1 : 2;
    const minCoverage = labelBigrams.size <= 3 ? 0.5 : 0.3;
    if (hits >= minHits && coverage >= minCoverage && (!best || coverage > best.score)) {
      best = { text, score: coverage };
    }
  }
  return best?.text ?? null;
}

function matchQuote(label: string, messages: EmergentCandidateMessage[], role: 'user' | 'assistant'): { messageId: number; quote: string } | null {
  const candidates: Array<{ messageId: number; quote: string }> = [];
  for (const message of messages) {
    if (message.role !== role) continue;
    if (typeof message.content !== 'string' || message.content.trim().length < 6) continue;
    const sentences = splitSentences(message.content);
    const matched = quoteText(label, sentences.length ? sentences : [message.content.trim()]);
    if (matched) candidates.push({ messageId: message.id, quote: matched });
  }
  return candidates[0] ?? null;
}

function readKnowledgeItems(wrapup: unknown): Array<{ name?: string | null; status?: string | null }> {
  if (!wrapup || typeof wrapup !== 'object') return [];
  const record = wrapup as { summary?: { knowledgeItems?: unknown }; knowledgeItems?: unknown };
  const raw = Array.isArray(record.summary?.knowledgeItems) ? record.summary?.knowledgeItems : record.knowledgeItems;
  return Array.isArray(raw)
    ? (raw as Array<{ name?: string | null; status?: string | null }>).filter((item) => item && typeof item.name === 'string' && String(item.name).trim())
    : [];
}

/** 从学习者总结句里取一个可展示的候选 claim（去掉「让我意外的是：」等引语前缀）。 */
function learnerSummaryCandidates(message: EmergentCandidateMessage): Array<{ label: string; quote: string }> {
  if (message.role !== 'user' || typeof message.content !== 'string') return [];
  const out: Array<{ label: string; quote: string }> = [];
  for (const sentence of splitSentences(message.content)) {
    if (!LEARNER_SUMMARY_CUE.test(sentence)) continue;
    let afterCue = sentence.replace(/^.*?(?:最受启发的是|让我意外的是|我意外的是|意外的是|我总结一下|总结一下|我的总结是|我理解的是|我的理解是|原来是这样|原来|我记住|记住|我的收获是|收获是|一句话|也就是说|我发现|关键是)[：:，,]?\s*/, '').trim();
    // 「最让我「原来如此」的是：…」「一句话就是：…」这类引语前缀：去掉残下的引号/提示词，再剥掉
    // 开头 30 字内的引语冒号（真正 claim 里仍有冒号时不会误伤，因为只在前 30 字内找最先一个）。
    afterCue = afterCue.replace(/^[」”"』】\]]+\s*/, '').trim();
    const cueColon = afterCue.search(/[：:]/);
    if (cueColon >= 0 && cueColon <= 30) afterCue = afterCue.slice(cueColon + 1).trim();
    const label = afterCue.replace(/^(?:的是|就是|我会说|我说|是)[：:，,\s]*/, '').replace(/^[，,：:、\s]+/, '').replace(/[。！？!?；;]+$/, '').trim();
    if (label.length < 8 || label.length > 120 || QUESTION_CUE.test(label)) continue;
    out.push({ label, quote: sentence });
  }
  return out;
}

function candidateIdFor(sessionId: string, normLabel: string): string {
  return 'kcc_' + createHash('sha1').update(sessionId + '|' + normLabel, 'utf8').digest('hex').slice(0, 20);
}

/** 纯函数：从真实结构化产物抽候选；不读写 DB。 */
export function extractEmergentKcCandidates(args: ExtractEmergentCandidatesArgs): EmergentKcCandidatePayload[] {
  const { session, context, lessonContract, knowledgeState, wrapup, parkingLot, messages } = args;
  const coreNames = new Set<string>();
  for (const item of [...(lessonContract?.coreKcs ?? []), ...(context?.taskKcs ?? [])]) {
    const normalized = normalizeConceptName(item?.name);
    if (normalized) coreNames.add(normalized);
  }
  type Draft = { label: string; flags: string[]; observedStatus?: string | null; observedProgress?: number | null };
  const drafts = new Map<string, Draft>();
  const addDraft = (labelRaw: unknown, flag: string, extras?: { status?: string | null; progress?: number | null }) => {
    const label = String(labelRaw ?? '').trim();
    const key = normalizeConceptName(label);
    if (!label || !key || coreNames.has(key) || label.length > 120) return;
    const existing = drafts.get(key);
    if (existing) {
      if (!existing.flags.includes(flag)) existing.flags.push(flag);
      if (extras?.status != null) existing.observedStatus = extras.status;
      if (extras?.progress != null) existing.observedProgress = extras.progress;
      return;
    }
    drafts.set(key, { label, flags: [flag], observedStatus: extras?.status ?? null, observedProgress: extras?.progress ?? null });
  };
  for (const point of knowledgeState ?? []) addDraft(point?.name, 'knowledge_state_extra', { status: point?.status, progress: point?.progress });
  for (const item of readKnowledgeItems(wrapup)) addDraft(item.name, 'wrapup_knowledge_item', { status: item.status });

  const occurredAt = (args.occurredAt ?? new Date()).toISOString();
  const candidates: EmergentKcCandidatePayload[] = [];
  const pushCandidate = (input: {
    label: string; flagList: string[]; source: EmergentKcCandidateSource; actor: EmergentKcCandidatePayload['actor'];
    kind: EmergentKcCandidateKind; quote: string | null; messageId: number | null; quoteSource: EmergentCandidateQuoteSource;
    observedStatus?: string | null; observedProgress?: number | null;
  }) => {
    const quote = input.quote && input.quote.trim() ? input.quote.trim() : null;
    const candidateId = candidateIdFor(session.id, normalizeConceptName(input.label));
    candidates.push({
      schema: EMERGENT_KC_CANDIDATE_SCHEMA,
      candidateId,
      label: input.label,
      claim: input.label,
      kind: input.kind,
      source: input.source,
      sourceFlags: input.flagList,
      actor: input.actor,
      provenance: {
        sessionId: session.id,
        messageId: input.messageId,
        quote,
        quoteSource: input.quoteSource,
        quoteSha: quote ? createHash('sha1').update(quote, 'utf8').digest('hex').slice(0, 16) : null,
      },
      status: 'candidate',
      reviewStatus: 'unreviewed',
      ...(input.observedStatus != null ? { observedStatus: input.observedStatus } : {}),
      ...(input.observedProgress != null ? { observedProgress: input.observedProgress } : {}),
      createdAt: occurredAt,
    });
  };

  for (const draft of drafts.values()) {
    if (candidates.length >= MAX_EMERGENT_KC_CANDIDATES_PER_SESSION) break;
    const learnerQuote = matchQuote(draft.label, messages, 'user');
    const teacherQuote = learnerQuote ? null : matchQuote(draft.label, messages, 'assistant');
    let source: EmergentKcCandidateSource;
    let actor: EmergentKcCandidatePayload['actor'];
    let quote: string | null = null;
    let messageId: number | null = null;
    let quoteSource: EmergentCandidateQuoteSource = 'none';
    if (learnerQuote) {
      const message = messages.find((m) => m.id === learnerQuote.messageId);
      source = message && SUMMARY_CUE.test(message.content) ? 'learner_summary' : 'learner_understanding';
      actor = 'learner';
      quote = learnerQuote.quote; messageId = learnerQuote.messageId; quoteSource = 'learner_message';
    } else if (teacherQuote) {
      source = 'teacher_supplement'; actor = 'teacher';
      quote = teacherQuote.quote; messageId = teacherQuote.messageId; quoteSource = 'teacher_message';
    } else if (draft.flags.includes('knowledge_state_extra')) {
      source = 'knowledge_state_new'; actor = 'teacher';
    } else {
      source = 'wrapup_knowledge_item'; actor = 'teacher';
    }
    pushCandidate({
      label: draft.label, flagList: draft.flags, source, actor, kind: 'new_knowledge_point',
      quote, messageId, quoteSource, observedStatus: draft.observedStatus, observedProgress: draft.observedProgress,
    });
  }

  // 学习者自己的总结（structured wrapup 漏掉的「让我意外的是… / 我总结…」）补进候选；
  // 同一消息已被结构化候选引用时跳过，避免同一句话重复占位；剩余额度内优先补这类新 claim。
  for (const message of messages) {
    if (candidates.length >= MAX_EMERGENT_KC_CANDIDATES_PER_SESSION) break;
    if (candidates.some((c) => c.provenance.messageId === message.id)) continue;
    for (const summary of learnerSummaryCandidates(message)) {
      if (candidates.length >= MAX_EMERGENT_KC_CANDIDATES_PER_SESSION) break;
      const key = normalizeConceptName(summary.label);
      if (!key || coreNames.has(key) || candidates.some((c) => normalizeConceptName(c.label) === key)) continue;
      pushCandidate({
        label: summary.label, flagList: ['learner_summary_message'], source: 'learner_summary', actor: 'learner',
        kind: QUESTION_CUE.test(summary.label) ? 'open_question' : 'new_knowledge_point',
        quote: summary.quote, messageId: message.id, quoteSource: 'learner_message',
      });
    }
  }

  // parkingLot 里同为「课末总结」的长句不是新知识点；只收短的、未在 core 中、非总结句的开放问题。
  for (const item of parkingLot ?? []) {
    if (candidates.length >= MAX_EMERGENT_KC_CANDIDATES_PER_SESSION) break;
    const topic = String(item?.topic ?? '').trim();
    const studentWords = String(item?.studentWords ?? '').trim();
    if (!topic || topic.length > 80 || SUMMARY_CUE.test(topic)) continue;
    const key = normalizeConceptName(topic);
    if (!key || coreNames.has(key) || candidates.some((c) => normalizeConceptName(c.label) === key)) continue;
    const learnerQuote = matchQuote(topic, messages, 'user');
    const quote = studentWords || learnerQuote?.quote || topic;
    pushCandidate({ label: topic, flagList: ['parking_lot'], source: 'parking_lot', actor: 'learner', kind: 'open_question', quote, messageId: learnerQuote?.messageId ?? null, quoteSource: 'parking_lot' });
  }
  return candidates;
}

export interface CaptureEmergentKcCandidatesResult {
  candidates: number;
  written: number;
  candidateIds: string[];
  sources: string[];
}

/** 收束后写候选证据行（幂等、只写 kc:emergent-candidate；不改课堂契约/gate）。 */
export async function captureEmergentKcCandidatesForSession(args: ExtractEmergentCandidatesArgs): Promise<CaptureEmergentKcCandidatesResult> {
  const candidates = extractEmergentKcCandidates(args);
  const occurredAt = args.occurredAt ?? new Date();
  let written = 0;
  const candidateIds: string[] = [];
  for (const candidate of candidates) {
    const eventId = `kcc:${args.session.id}:${candidate.candidateId}`;
    const rowId = 'lev_kcc_' + createHash('sha1').update(eventId, 'utf8').digest('hex').slice(0, 24);
    await prisma.learner_evidence.upsert({
      where: { eventId_evidenceKey: { eventId, evidenceKey: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY } },
      create: {
        id: rowId, eventId, evidenceKey: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
        userId: args.session.userId, pathId: args.session.learningPathId ?? null, taskId: args.session.taskId ?? null, sessionId: args.session.id,
        evidenceType: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY, actorType: 'system', sourceType: 'dialogue', scorerType: 'deterministic', measurementType: 'kc-candidate',
        payload: JSON.stringify(candidate), confidence: 0.5, occurredAt,
      },
      update: { payload: JSON.stringify(candidate), occurredAt },
    });
    written += 1;
    candidateIds.push(candidate.candidateId);
  }
  return { candidates: candidates.length, written, candidateIds, sources: Array.from(new Set(candidates.map((c) => c.source))) };
}

function parseCandidate(payload: unknown): EmergentKcCandidatePayload | null {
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
    const candidate = parseCandidate(row.payload);
    if (!candidate) continue;
    const quote = candidate.provenance.quote;
    if (typeof quote !== 'string' || quote.trim().length < 8) continue;
    const key = normalizeConceptName(candidate.label);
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

export function parseEmergentKcCandidatePayload(payload: unknown): EmergentKcCandidatePayload | null {
  return parseCandidate(payload);
}

export function isEmergentKcCandidateEvidenceType(evidenceType: string): boolean {
  return evidenceType === EMERGENT_KC_CANDIDATE_EVIDENCE_KEY;
}

// re-export for callers that already import logger-side helpers; no side effects.
export const __test__ = { bigramsOf, quoteText, matchQuote, readKnowledgeItems };
