/**
 * P2 首切片（pilot）：逐字锚定学习者原话的 transfer:evidence writer + 单 judge。
 *
 * 边界（2026-12-20）：
 * - additive：不改 met / 收束 / BKT，不删 dialogueEvidence；evidence-v2 读侧只收 status=active 的行。
 * - 无 DDL：复用 learner_evidence，payload 里保存 quote 定位、criterionId、truthCard 状态、judge 版本。
 * - 只有 truthCard.sourceStatus=verified 才写 active（gateEligible=true）；当前全库 truthCard 都是 draft，
 *   因此真实课堂首跑只写 status=needs_review，进入人工复核而不是自动计数 —— 这是 P1 verified fixture 的前置依赖。
 * - 没有 quote 就没有证据：LLM 的候选只是提案，代码复核 messageId/role/逐字子串/criterion 归属/枚举/阈值后才落库。
 * - judge 失败/超时/解析失败 → 0 行，不回退 dialogueEvidence / ktEstimate。
 */
import { createHash } from 'node:crypto';
import prisma from '../../config/database';
import { getAPIGateway, type ChatMessage } from '../../gateway/api-gateway';
import { logger } from '../../utils/logger';

export type TransferEvidenceLevel = 'far' | 'near' | 'restate' | 'none';
export type TransferEvidenceIndependence = 'spontaneous' | 'open_invite' | 'cued' | 'none';

export interface TransferEvidenceMessage {
  id: number;
  role: 'user' | 'assistant' | 'system' | string;
  content: string;
  timestamp: string;
}

export interface TransferEvidenceCriterion {
  id: string;
  text: string;
}

export interface TransferEvidenceTruthCard {
  sourceStatus?: string | null;
  truthCardVersion?: string | number | null;
  criteria?: Array<{ id?: unknown; text?: unknown }> | null;
}

export interface TransferEvidenceKc {
  kcId: string;
  conceptId?: string | null;
  name?: string | null;
  shortLabel?: string | null;
  truthCard?: TransferEvidenceTruthCard | null;
}

export interface TransferEvidenceContext {
  taskKcs?: TransferEvidenceKc[] | null;
  taskTitle?: string | null;
  taskDescription?: string | null;
  subject?: string | null;
  topic?: string | null;
  taskMaterialPayload?: string | null;
}

/** LLM / 注入 judge 返回的原始提案：所有字段都按 unknown 处理后再校验 */
export interface TransferEvidenceProposal {
  messageId?: unknown;
  quoteText?: unknown;
  kcId?: unknown;
  criterionId?: unknown;
  level?: unknown;
  independence?: unknown;
  correct?: unknown;
  wrongConcept?: unknown;
  confidence?: unknown;
}

export interface NormalizedTransferEvidence {
  messageId: number;
  kcId: string;
  conceptId: string | null;
  kcName: string;
  criterionId: string;
  criterionText: string;
  level: 'far' | 'near';
  independence: 'spontaneous' | 'open_invite' | 'cued';
  independent: boolean;
  correct: true;
  wrongConcept: null;
  confidence: number;
  truthCardSourceStatus: 'verified' | 'draft';
  gateEligible: boolean;
  status: 'active' | 'needs_review';
  truthCardVersion: string | number | null;
  quote: { messageId: number; start: number; end: number; sha256: string; text: string };
  occurredAt: Date;
}

export type ValidationResult =
  | { ok: true; value: NormalizedTransferEvidence }
  | { ok: false; reason: string };

export interface TransferEvidenceJudgeInput {
  context: TransferEvidenceContext;
  criteriaByKc: Map<string, TransferEvidenceCriterion[]>;
  messages: TransferEvidenceMessage[];
}

export interface TransferEvidenceJudgeOutput {
  candidates: TransferEvidenceProposal[];
  model?: string | null;
}

export type TransferEvidenceJudge = (input: TransferEvidenceJudgeInput) => Promise<TransferEvidenceJudgeOutput>;

export interface TransferEvidenceWriteResult {
  written: number;
  skipped: number;
  reasons: string[];
  rowIds: string[];
  needsReview: number;
  active: number;
}

const JUDGE_VERSION = 'transfer-evidence-v1';
const JUDGE_TIMEOUT_MS = 20_000;
const MIN_CONFIDENCE = 0.7;
const MIN_QUOTE_CHARS = 6;
const MAX_QUOTE_CHARS = 1200;
const MAX_JUDGE_CANDIDATES = 12;
const MAX_CONTEXT_MESSAGES = 10;

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeSourceStatus(value: unknown): 'verified' | 'draft' | 'disputed' {
  return value === 'verified' || value === 'disputed' ? value : 'draft';
}

/** 从 context.taskKcs[].truthCard.criteria 构建可校验的 criteria 索引；坏 criterion 直接丢弃，不补造。 */
export function buildTransferCriteriaByKc(context: TransferEvidenceContext): Map<string, TransferEvidenceCriterion[]> {
  const out = new Map<string, TransferEvidenceCriterion[]>();
  for (const kc of Array.isArray(context?.taskKcs) ? context.taskKcs : []) {
    const kcId = str(kc?.kcId);
    const raw = kc?.truthCard?.criteria;
    if (!kcId || !Array.isArray(raw)) continue;
    const list: TransferEvidenceCriterion[] = [];
    for (const item of raw) {
      const id = str(item?.id);
      const text = str(item?.text);
      if (id && text) list.push({ id, text });
    }
    if (list.length > 0) out.set(kcId, list);
  }
  return out;
}

/**
 * 代码复核一条 judge 提案。任何一项不过 → ok:false + 明确 reason。
 * 注意：quote 用原始 message.content.indexOf，不做归一化/大小写/标点改写。
 */
export function validateTransferEvidenceProposal(input: {
  proposal: TransferEvidenceProposal;
  messages: TransferEvidenceMessage[];
  criteriaByKc: Map<string, TransferEvidenceCriterion[]>;
  context: TransferEvidenceContext;
}): ValidationResult {
  const { proposal, messages, criteriaByKc, context } = input;
  const messageId = typeof proposal.messageId === 'number' ? proposal.messageId : Number(proposal.messageId);
  if (!Number.isInteger(messageId)) return { ok: false, reason: 'message-id-invalid' };
  const message = messages.find((m) => m.id === messageId);
  if (!message) return { ok: false, reason: 'message-not-found' };
  if (message.role !== 'user') return { ok: false, reason: 'not-learner-message' };
  const kcId = str(proposal.kcId);
  const criterionId = str(proposal.criterionId);
  const list = kcId ? criteriaByKc.get(kcId) : undefined;
  if (!kcId || !list) return { ok: false, reason: 'kc-or-criteria-missing' };
  const criterion = list.find((c) => c.id === criterionId);
  if (!criterion) return { ok: false, reason: 'criterion-not-in-kc' };
  const kc = (Array.isArray(context?.taskKcs) ? context.taskKcs : []).find((item) => str(item?.kcId) === kcId);
  if (!kc) return { ok: false, reason: 'kc-context-missing' };
  const sourceStatus = normalizeSourceStatus(kc.truthCard?.sourceStatus);
  if (sourceStatus === 'disputed') return { ok: false, reason: 'truthcard-disputed' };
  const quoteText = typeof proposal.quoteText === 'string' ? proposal.quoteText.trim() : '';
  if (quoteText.length < MIN_QUOTE_CHARS || quoteText.length > MAX_QUOTE_CHARS) {
    return { ok: false, reason: 'quote-length-invalid' };
  }
  const start = message.content.indexOf(quoteText);
  if (start < 0) return { ok: false, reason: 'quote-not-verbatim' };
  const end = start + quoteText.length;
  const level = proposal.level === 'far' || proposal.level === 'near' ? proposal.level : null;
  if (!level) return { ok: false, reason: 'level-invalid' };
  const independence = proposal.independence === 'spontaneous' || proposal.independence === 'open_invite' || proposal.independence === 'cued'
    ? proposal.independence : null;
  if (!independence) return { ok: false, reason: 'independence-invalid' };
  if (proposal.correct !== true) return { ok: false, reason: 'not-correct' };
  if (str(proposal.wrongConcept)) return { ok: false, reason: 'wrong-concept-not-written' };
  const confidence = Number(proposal.confidence);
  if (!Number.isFinite(confidence) || confidence < MIN_CONFIDENCE || confidence > 1) {
    return { ok: false, reason: 'confidence-below-threshold' };
  }
  const occurredAt = new Date(message.timestamp);
  if (!message.timestamp || Number.isNaN(occurredAt.getTime())) return { ok: false, reason: 'message-timestamp-invalid' };
  const independent = independence === 'spontaneous' || independence === 'open_invite';
  const gateEligible = sourceStatus === 'verified' && independent;
  return {
    ok: true,
    value: {
      messageId,
      kcId,
      conceptId: str(kc.conceptId) || null,
      kcName: str(kc.name) || str(kc.shortLabel) || kcId,
      criterionId,
      criterionText: criterion.text,
      level,
      independence,
      independent,
      correct: true,
      wrongConcept: null,
      confidence: Number(confidence.toFixed(3)),
      truthCardSourceStatus: sourceStatus,
      gateEligible,
      status: sourceStatus === 'verified' ? 'active' : 'needs_review',
      truthCardVersion: kc.truthCard?.truthCardVersion ?? null,
      quote: { messageId, start, end, sha256: sha256(quoteText), text: quoteText },
      occurredAt,
    },
  };
}

function parseJudgeJson(raw: string): { candidates: TransferEvidenceProposal[]; model?: string | null } | null {
  const text = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as { candidates?: unknown };
    if (!Array.isArray(parsed.candidates)) return null;
    return { candidates: parsed.candidates.filter((x): x is TransferEvidenceProposal => !!x && typeof x === 'object').slice(0, MAX_JUDGE_CANDIDATES) };
  } catch {
    return null;
  }
}

const TRANSFER_JUDGE_SYSTEM_PROMPT = [
  '你是学习证据裁判，只依据给定的 truthCard criteria 与学习者原话判断，不根据教师自述、课堂指标或预期满不满意。',
  '任务：找出学习者原话中真正体现「迁移/应用」的候选证据。每一次候选必须满足：',
  '1) quoteText 必须逐字复制某一条 user 消息的连续子串（不改写、不加省略号、不跨消息、不引 assistant 的话）；',
  '2) criterionId 必须来自同一 kcId 的 truthCard.criteria；',
  '3) level：far = 用到了课上未见过的新情境/新例子/新问题；near = 只围绕课上已给例子做同情境应用；restate = 复述/抄题/只重复概念；none = 空泛或无关；',
  '4) independence：spontaneous = 学习者自己主动提出并应用；open_invite = 教师只提问、未给答案或关键提示，学习者自主完成；cued = 教师给了明显提示/半成品后学习者补全（不算独立）；',
  '5) correct：是否事实/逻辑正确；wrongConcept：若包含明确错误概念，简短写出，否则 null；',
  '6) confidence：0-1 的校准置信度；只有证据扎实才 >=0.7。',
  '教师话语只能作局部上下文，绝不能当成学习者证据；不要采信教师对学生的评价。',
  '宁缺毋滥：没有合格候选就返回空数组。只输出一个 JSON 对象：{"candidates":[{"messageId":数字,"quoteText":"逐字原话","kcId":"...","criterionId":"...","level":"far|near|restate|none","independence":"spontaneous|open_invite|cued|none","correct":true|false,"wrongConcept":null|"...","confidence":0.0-1.0}]}。',
].join('\n');

async function defaultJudge(input: TransferEvidenceJudgeInput): Promise<TransferEvidenceJudgeOutput> {
  const userMessages = input.messages.filter((m) => m.role === 'user');
  const criteria: Array<{ kcId: string; kcName: string; criterionId: string; criterionText: string }> = [];
  for (const kc of Array.isArray(input.context?.taskKcs) ? input.context.taskKcs : []) {
    const kcId = str(kc?.kcId);
    if (!kcId) continue;
    for (const criterion of input.criteriaByKc.get(kcId) || []) {
      criteria.push({ kcId, kcName: str(kc.name) || str(kc.shortLabel) || kcId, criterionId: criterion.id, criterionText: criterion.text });
    }
  }
  const payload = {
    task: {
      title: str(input.context?.taskTitle),
      subject: str(input.context?.subject),
      topic: str(input.context?.topic),
    },
    criteria,
    recentContext: input.messages.slice(-MAX_CONTEXT_MESSAGES).map((m) => ({
      messageId: m.id,
      role: m.role,
      content: m.role === 'user' ? m.content.slice(0, 1500) : m.content.slice(0, 700),
      timestamp: m.timestamp,
    })),
    userMessages: userMessages.map((m) => ({ messageId: m.id, content: m.content.slice(0, 1500), timestamp: m.timestamp })),
  };
  const chat: ChatMessage[] = [
    { role: 'system', content: TRANSFER_JUDGE_SYSTEM_PROMPT },
    { role: 'user', content: JSON.stringify(payload) },
  ];
  const response = await getAPIGateway().execute(
    { messages: chat, temperature: 0, max_tokens: 2400 },
    { skillId: 'teaching-turn', agentId: 'skill:teaching-turn' },
    { requestPath: 'ai-teaching/transfer-evidence-judge' },
  );
  const raw = response?.choices?.[0]?.message?.content || '';
  const parsed = parseJudgeJson(raw);
  if (!parsed) throw new Error('TRANSFER_EVIDENCE_JUDGE_OUTPUT_INVALID');
  return { candidates: parsed.candidates, model: (response as { model?: string | null } | null)?.model ?? null };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('TRANSFER_EVIDENCE_JUDGE_TIMEOUT')), ms);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

function rowIdFor(eventId: string): string {
  return 'lev_tr_' + createHash('sha1').update(eventId, 'utf8').digest('hex').slice(0, 24);
}

/**
 * 为一节已收束的课堂产出 transfer:evidence。调用方应在 EVIDENCE_V2 命中且 mode=tutor 时调用；
 * 默认 enabled=false（不调 judge、不写行）——默认开关保持零成本、零行为变化。
 * 幂等：同一 (session,message,kc,criterion) 的 eventId 固定，upsert 重放不增行。
 */
export async function emitTransferEvidenceForSession(args: {
  session: { id: string; userId: string; learningPathId?: string | null; taskId?: string | null; mode?: string | null };
  context: TransferEvidenceContext;
  messages: TransferEvidenceMessage[];
  enabled?: boolean;
  judge?: TransferEvidenceJudge;
  timeoutMs?: number;
}): Promise<TransferEvidenceWriteResult> {
  const empty: TransferEvidenceWriteResult = { written: 0, skipped: 0, reasons: [], rowIds: [], needsReview: 0, active: 0 };
  const { session, context, messages, enabled = false } = args;
  if (!enabled) return { ...empty, reasons: ['evidence-v2-disabled'] };
  if (session.mode && session.mode !== 'tutor') return { ...empty, reasons: ['session-mode-not-tutor'] };
  if (!session.id || !session.userId || !session.learningPathId || !session.taskId) {
    return { ...empty, reasons: ['session-identity-incomplete'] };
  }
  const criteriaByKc = buildTransferCriteriaByKc(context);
  if (criteriaByKc.size === 0) return { ...empty, reasons: ['no-truthcard-criteria'] };
  const userMessages = messages.filter((m) => m.role === 'user' && typeof m.content === 'string' && m.content.trim().length > 0);
  if (userMessages.length === 0) return { ...empty, reasons: ['no-user-messages'] };
  const judge = args.judge ?? defaultJudge;
  let output: TransferEvidenceJudgeOutput;
  try {
    output = await withTimeout(judge({ context, criteriaByKc, messages }), args.timeoutMs ?? JUDGE_TIMEOUT_MS);
  } catch (error) {
    const code = error instanceof Error ? error.message : String(error);
    logger.warn('[transfer-evidence] judge failed/timed out; 0 rows (fail-open, no fallback)', {
      sessionId: session.id, userId: session.userId, error: code,
    });
    return { ...empty, reasons: ['judge-failed:' + code] };
  }
  const proposals = Array.isArray(output?.candidates) ? output.candidates.slice(0, MAX_JUDGE_CANDIDATES) : [];
  if (proposals.length === 0) return { ...empty, reasons: ['no-candidates'] };
  const seen = new Set<string>();
  let skipped = 0;
  const reasons: string[] = [];
  const rowIds: string[] = [];
  let needsReview = 0;
  let active = 0;
  for (const proposal of proposals) {
    const validation = validateTransferEvidenceProposal({ proposal, messages, criteriaByKc, context });
    if (!validation.ok) {
      skipped += 1;
      reasons.push('reason' in validation ? validation.reason : 'invalid-proposal');
      continue;
    }
    const value = validation.value;
    const dedupeKey = value.messageId + ':' + value.kcId + ':' + value.criterionId;
    if (seen.has(dedupeKey)) { skipped += 1; reasons.push('duplicate-proposal'); continue; }
    seen.add(dedupeKey);
    const eventId = `tr:${session.id}:${value.messageId}:${value.kcId}:${value.criterionId}`;
    const evidenceKey = 'transfer:evidence';
    const id = rowIdFor(eventId);
    const payload = {
      schema: 'transfer:evidence/v1',
      kcId: value.kcId,
      conceptId: value.conceptId,
      kcName: value.kcName,
      criterionId: value.criterionId,
      criterionText: value.criterionText,
      quote: value.quote,
      level: value.level,
      independence: value.independence,
      independent: value.independent,
      correct: value.correct,
      wrongConcept: value.wrongConcept,
      confidence: value.confidence,
      truthCardVersion: value.truthCardVersion,
      truthCardSourceStatus: value.truthCardSourceStatus,
      gateEligible: value.gateEligible,
      status: value.status,
      statusReason: value.status === 'active' ? 'verified-truthcard' : 'pilot-draft-truthcard-needs-review',
      judge: { kind: 'single', version: JUDGE_VERSION, model: output?.model ?? null },
      taskId: session.taskId,
    };
    await prisma.learner_evidence.upsert({
      where: { eventId_evidenceKey: { eventId, evidenceKey } },
      create: {
        id,
        eventId,
        evidenceKey,
        userId: session.userId,
        pathId: session.learningPathId,
        taskId: session.taskId,
        sessionId: session.id,
        evidenceType: 'transfer:evidence',
        actorType: 'user',
        sourceType: 'dialogue',
        scorerType: 'model-rubric',
        measurementType: 'transfer',
        payload: JSON.stringify(payload),
        confidence: value.confidence,
        occurredAt: value.occurredAt,
      },
      update: {
        payload: JSON.stringify(payload),
        confidence: value.confidence,
        occurredAt: value.occurredAt,
      },
    });
    rowIds.push(id);
    if (value.status === 'active') active += 1; else needsReview += 1;
  }
  return {
    written: rowIds.length,
    skipped,
    reasons: Array.from(new Set(reasons)).slice(0, 20),
    rowIds,
    needsReview,
    active,
  };
}
