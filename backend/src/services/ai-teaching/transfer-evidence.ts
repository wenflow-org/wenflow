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
  /** LLM 判定的正确性；false=负证据（仅在带 confirmed wrongConcept 时被接收，进 BKT 负向观测） */
  correct: boolean;
  /** LLM 判定的错误概念；正向证据必须为 null，负证据必须非空 */
  wrongConcept: string | null;
  confidence: number;
  truthCardSourceStatus: 'verified' | 'draft';
  gateEligible: boolean;
  status: 'active' | 'needs_review';
  truthCardVersion: string | number | null;
  quote: { messageId: number; start: number; end: number; sha256: string; text: string };
  occurredAt: Date;
}

/** answerExposureLog：代码比对「该学习者原话」与「它之前所有教师消息」的逐字重合，
 *  teacher 先给答案（told）或给关键提示（cued）时 independenceCap 只能下调，不能上调。
 *  这是 payload 内结构化日志（无新表）；阈值/最大公共子串一起留痕，便于复核误杀。 */
export type AnswerExposureCap = 'none' | 'cued' | 'told';
export type AnswerExposureScope = 'learner-message' | 'quote';

export interface AnswerExposureMatch {
  messageId: number;
  commonChars: number;
  ratio: number;
}

export interface AnswerExposureScopeLog {
  scope: AnswerExposureScope;
  cap: AnswerExposureCap;
  textNormalizedLength: number;
  maxCommonChars: number;
  overlapRatio: number;
  checkedTeacherMessageCount: number;
  matches: AnswerExposureMatch[];
}

export interface AnswerExposureLog {
  version: 'answer-exposure-v1';
  cap: AnswerExposureCap;
  /** learner-message = 只看整条学习者消息；learner-message+quote = 整条消息与 judge quote 两个 scope 都算，取更严 cap。 */
  scope: AnswerExposureScope | 'learner-message+quote';
  textNormalizedLength: number;
  quoteNormalizedLength?: number;
  maxCommonChars: number;
  overlapRatio: number;
  checkedTeacherMessageCount: number;
  matches: AnswerExposureMatch[];
  thresholds: { cuedRatio: number; cuedMinCommon: number; toldRatio: number; toldMinCommon: number };
  /** 双 scope 时留两份明细（单 scope 调用可省略）；顶层字段总是胜出（更严）的 scope。 */
  scopes?: AnswerExposureScopeLog[];
  /** 决策来源：lexical-guard=旧词面保守防泄漏守卫（仅降级，非语义裁判）；semantic-llm=LLM 语义 exposure 裁判；unavailable=语义裁判不可用（fail-open cap=none）。 */
  decisionSource?: 'lexical-guard' | 'semantic-llm' | 'unavailable';
  /** 词面诊断 cap（始终保留，供对照；semantic-llm 决策时不参与决定）。 */
  lexicalCap?: AnswerExposureCap;
  /** 语义 exposure 裁判留痕（含逐字引文校验后的 citations；不采信未通过校验的输出）。 */
  semantic?: {
    ok: boolean;
    cap: AnswerExposureCap | null;
    citations: AnswerExposureCitation[];
    reason: string | null;
    model: string | null;
    error?: string;
  };
  exposureUnavailable?: boolean;
}

export type ExposureDecisionMode = 'off' | 'shadow' | 'on';
export interface AnswerExposureCitation { messageId: number; quoteText: string; start: number; end: number; sha256: string }
export interface SemanticExposureDecision { messageId: number; cap: AnswerExposureCap; citations: AnswerExposureCitation[]; reason: string | null }
export interface SemanticExposureJudgeInput {
  sessionId: string;
  learnerMessages: Array<{ messageId: number; content: string; priorTeacherMessages: Array<{ messageId: number; content: string }> }>;
}
export interface SemanticExposureJudgeOutput { decisions?: unknown[]; model?: string | null }
export type SemanticExposureJudge = (input: SemanticExposureJudgeInput) => Promise<SemanticExposureJudgeOutput>;
export interface SemanticExposureOutcome {
  mode: ExposureDecisionMode;
  ok: boolean;
  model: string | null;
  decisions: SemanticExposureDecision[];
  invalidDecisions: number;
  error?: string;
}

export interface IndependenceCapInfo {
  cap: AnswerExposureCap;
  /** judge 原始判定 */
  original: 'spontaneous' | 'open_invite' | 'cued';
  /** 经 answer exposure 降级后的最终判定 */
  final: 'spontaneous' | 'open_invite' | 'cued';
  /** original !== final 时为 true；judge 已给 cued 时即使 exposure=told，applied=false 但 cap 仍留痕 */
  applied: boolean;
}

export interface CappedTransferEvidence extends NormalizedTransferEvidence {
  answerExposureLog: AnswerExposureLog;
  independenceCap: IndependenceCapInfo;
  /** 未来 gate 的 cover 资格：verified && correct，且不是 told（told 不生成覆盖证据）；cued（supported）仍可 covered。 */
  coveredEligible: boolean;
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

/** 第二 judge 影子（只用网关已登记模型；初始不改变 active 资格，仅记录 B 与一致性）。 */
export const DEFAULT_TRANSFER_SHADOW_JUDGE_MODEL = 'agnes-2.5-flash';

export interface TransferJudgeShadowCandidate {
  quoteText: string | null;
  level: string | null;
  independence: string | null;
  correct: boolean | null;
  wrongConcept: string | null;
  confidence: number | null;
}

export interface TransferJudgeShadowComparison {
  agreement: 'agree' | 'disagree' | 'missing';
  quoteMatches: boolean;
  /** 核心字段（level/independence/correct/wrongConcept）是否一致，不要求 quote span 完全相同。 */
  fieldsAgree: boolean;
  fieldConflicts: string[];
  bCandidate: TransferJudgeShadowCandidate | null;
}

export interface TransferJudgeAgreementSummary {
  ok: boolean;
  totalA: number;
  totalB: number;
  agree: number;
  disagree: number;
  /** 核心字段一致的数量（即使 quote span 不同）；用于区分「粒度差异」与「实质分歧」。 */
  substanceAgree: number;
  missing: number;
  bOnly: number;
  bOnlyKeys: string[];
  /** B 独有的原始候选（便于校准；不进入 active 判定）。 */
  bOnlyCandidates: TransferEvidenceProposal[];
  bInvalid: number;
  byKey: Record<string, TransferJudgeShadowComparison>;
}

export interface TransferJudgeShadowOutcome {
  enabled: boolean;
  ok: boolean;
  model: string | null;
  error?: string;
  agree?: number;
  disagree?: number;
  substanceAgree?: number;
  missing?: number;
  bOnly?: number;
  bInvalid?: number;
}

export interface TransferEvidenceWriteResult {
  written: number;
  skipped: number;
  reasons: string[];
  rowIds: string[];
  needsReview: number;
  active: number;
  /** 被 answer exposure 实际降级的行数（original !== final） */
  capped: number;
  /** 检出任何 exposure（cued/told）的行数（含 judge 本来就是 cued 的行） */
  exposed: number;
  /** 影子第二 judge 的汇总；未启用/关闭时省略。不改变 active 资格。 */
  shadow?: TransferJudgeShadowOutcome;
  /** judge 失败/超时/写库失败或重试耗尽：语义层为空（fail-open），不是「没学会」。 */
  evidenceUnavailable?: boolean;
  /** 持久化取证 job 的 id/状态（C8；DB-backed pending queue 在 learner_projections scope=transfer-evidence-job）。 */
  jobId?: string;
  jobStatus?: TransferEvidenceJobStatus;
  retryScheduled?: boolean;
  /** 独立 answer_exposure_log 写入条数（C7；与是否有候选无关）。 */
  exposureLogsWritten?: number;
  exposureMode?: ExposureDecisionMode;
}

const JUDGE_VERSION = 'transfer-evidence-v1';
// judge 在收束后 detached 运行；真实 A（deepseek-v4.1-flash）实测 7–13s 常见、偶发 127s。
// 20s 会把偶发慢响应直接变成 0 行；放宽到 180s（仍可被 timeoutMs 覆盖）以降低漏证。
const JUDGE_TIMEOUT_MS = 180_000;
const MIN_CONFIDENCE = 0.7;
const MIN_QUOTE_CHARS = 6;
const MAX_QUOTE_CHARS = 1200;
const MAX_JUDGE_CANDIDATES = 12;
const MAX_CONTEXT_MESSAGES = 10;
const MAX_WRONG_CONCEPT_CHARS = 300;
const EXPOSURE_MAX_LOGGED_MESSAGES = 20;
const EXPOSURE_JUDGE_TIMEOUT_MS = 30_000;
const TRANSFER_JOB_SCOPE = 'transfer-evidence-job';
const TRANSFER_JOB_PREFIX = 'transfer-evidence-job-v1:';
const TRANSFER_JOB_MAX_ATTEMPTS = 3;
const TRANSFER_JOB_RETRY_BASE_MS = 30_000;
const SEMANTIC_EXPOSURE_PROMPT = [
  '你是答案暴露裁判（只判断教师是否先给出了答案/关键提示，不判断学习者对错）。',
  '输入是若干学习者消息及每条之前的所有教师消息。对每条 learnerMessages[]，判断此前教师是否：',
  '  told = 已直接说出最终答案/完整结论或示范了完整解法；',
  '  cued = 给出关键提示/半成品/关键中间步骤，学习者只需补全；',
  '  none = 没有给出答案或关键提示（普通提问/澄清/无关内容）。',
  '必须只依据输入消息；每条 cued/told 必须给至少一条 citations，且 citation.messageId 是 priorTeacherMessages 里的 id、',
  'citation.quoteText 是那条教师消息的逐字连续子串（不改写、不加省略号、不跨消息）。cap=none 时 citations=[]。',
  '只输出 JSON：{"decisions":[{"messageId":数字,"cap":"none|cued|told","citations":[{"messageId":数字,"quoteText":"逐字引文"}],"reason":"简短理由"}]}。',
].join('\n');
const ANSWER_EXPOSURE_THRESHOLDS = {
  cuedRatio: 0.30,
  cuedMinCommon: 8,
  toldRatio: 0.55,
  toldMinCommon: 10,
} as const;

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
  // 只校验 LLM 字段的结构/类型/互斥关系；correct/wrongConcept 的语义由 judge 判定，代码不重判。
  const correct = proposal.correct;
  if (correct !== true && correct !== false) return { ok: false, reason: 'correct-invalid' };
  const rawWrongConcept = proposal.wrongConcept;
  if (rawWrongConcept !== null && rawWrongConcept !== undefined && typeof rawWrongConcept !== 'string') {
    return { ok: false, reason: 'wrong-concept-invalid' };
  }
  const wrongConceptText = typeof rawWrongConcept === 'string' ? rawWrongConcept.trim() : '';
  if (correct === true) {
    if (wrongConceptText) return { ok: false, reason: 'wrong-concept-with-correct' };
  } else {
    if (!wrongConceptText) return { ok: false, reason: 'wrong-concept-required' };
    if (wrongConceptText.length > MAX_WRONG_CONCEPT_CHARS) return { ok: false, reason: 'wrong-concept-too-long' };
  }
  const confidence = Number(proposal.confidence);
  if (!Number.isFinite(confidence) || confidence < MIN_CONFIDENCE || confidence > 1) {
    return { ok: false, reason: 'confidence-below-threshold' };
  }
  const occurredAt = new Date(message.timestamp);
  if (!message.timestamp || Number.isNaN(occurredAt.getTime())) return { ok: false, reason: 'message-timestamp-invalid' };
  const independent = independence === 'spontaneous' || independence === 'open_invite';
  // 负证据永不 gateEligible/coveredEligible；只有正向独立证据才有 gate 资格。
  const gateEligible = sourceStatus === 'verified' && independent && correct === true;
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
      correct,
      wrongConcept: correct === false ? wrongConceptText : null,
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

function buildTransferJudgeChat(input: TransferEvidenceJudgeInput): ChatMessage[] {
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
  return [
    { role: 'system', content: TRANSFER_JUDGE_SYSTEM_PROMPT },
    { role: 'user', content: JSON.stringify(payload) },
  ];
}

async function callGatewayJudge(
  input: TransferEvidenceJudgeInput,
  model: string | null,
  requestPath: string,
): Promise<TransferEvidenceJudgeOutput> {
  const chat = buildTransferJudgeChat(input);
  const response = await getAPIGateway().execute(
    { messages: chat, temperature: 0, max_tokens: 2400, ...(model ? { model } : {}) },
    { skillId: 'teaching-turn', agentId: 'skill:teaching-turn' },
    { requestPath },
  );
  const raw = response?.choices?.[0]?.message?.content || '';
  const parsed = parseJudgeJson(raw);
  if (!parsed) throw new Error('TRANSFER_EVIDENCE_JUDGE_OUTPUT_INVALID');
  return { candidates: parsed.candidates, model: (response as { model?: string | null } | null)?.model ?? model ?? null };
}

/** A：当前默认 judge（deepseek-v4.1-flash 经 teaching-turn 路由）。 */
export async function runTransferJudgeA(input: TransferEvidenceJudgeInput): Promise<TransferEvidenceJudgeOutput> {
  return callGatewayJudge(input, null, 'ai-teaching/transfer-evidence-judge');
}

/** B：影子第二 judge（默认 agnes-3.0-flash；仅显式 model 覆盖，不改全局 JUDGE_CHAT_MODEL）。 */
export async function runTransferShadowJudge(
  input: TransferEvidenceJudgeInput,
  model?: string | null,
): Promise<TransferEvidenceJudgeOutput> {
  const shadowModel = str(model) || str(process.env.TRANSFER_EVIDENCE_SHADOW_MODEL) || DEFAULT_TRANSFER_SHADOW_JUDGE_MODEL;
  return callGatewayJudge(input, shadowModel, 'ai-teaching/transfer-evidence-judge-shadow');
}

const defaultJudge = runTransferJudgeA;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('TRANSFER_EVIDENCE_JUDGE_TIMEOUT')), ms);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

const EXPOSURE_PUNCT_RE = /[\s\u3000，。；、：:,.!?！？"'“”‘’【】[\]《》<>…—–_]/g;

/** 仅用于 answer-exposure 比对的轻量归一化：NFKC（全角→半角）、小写、去常见标点 / Markdown 装饰，保留数字、字母、CJK 与数学符号。 */
export function normalizeExposureText(text: string): string {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(^|\n)\s{0,3}#{1,6}\s*/g, '$1')
    .replace(/(^|\n)\s{0,3}>\s?/g, '$1')
    .replace(/\*\*|__|`+|~~/g, '')
    .replace(EXPOSURE_PUNCT_RE, '');
}

/**
 * 最长公共子串长度（按 Unicode code point）：后缀自动机 O(|a|+|b|)。
 * 不做长度截断——旧的 DP + slice(0,900/5000) 会让长消息/后置答案完全漏检（红队 2026-12-20）。
 */
export function longestCommonSubstringLength(a: string, b: string): number {
  if (!a || !b) return 0;
  const textA = Array.from(a);
  const textB = Array.from(b);
  if (textA.length === 0 || textB.length === 0) return 0;
  type State = { len: number; link: number; next: Map<string, number> };
  const states: State[] = [{ len: 0, link: -1, next: new Map() }];
  let last = 0;
  for (const ch of textB) {
    const cur = states.length;
    states.push({ len: states[last].len + 1, link: 0, next: new Map() });
    let p = last;
    while (p !== -1 && !states[p].next.has(ch)) {
      states[p].next.set(ch, cur);
      p = states[p].link;
    }
    if (p === -1) {
      states[cur].link = 0;
    } else {
      const q = states[p].next.get(ch)!;
      if (states[p].len + 1 === states[q].len) {
        states[cur].link = q;
      } else {
        const clone = states.length;
        states.push({ len: states[p].len + 1, link: states[q].link, next: new Map(states[q].next) });
        while (p !== -1 && states[p].next.get(ch) === q) {
          states[p].next.set(ch, clone);
          p = states[p].link;
        }
        states[q].link = clone;
        states[cur].link = clone;
      }
    }
    last = cur;
  }
  // 扫描 A，沿后缀链接退到能接 ch 的状态；matched 是当前匹配长度。
  let state = 0;
  let matched = 0;
  let best = 0;
  for (const ch of textA) {
    while (state !== 0 && !states[state].next.has(ch)) {
      state = states[state].link;
      matched = Math.min(matched, states[state].len);
    }
    const nextState = states[state].next.get(ch);
    if (nextState !== undefined) {
      state = nextState;
      matched += 1;
      if (matched > best) best = matched;
    } else {
      state = 0;
      matched = 0;
    }
  }
  return best;
}

function evaluateExposureScope(
  text: string,
  scope: AnswerExposureScope,
  priorAssistant: TransferEvidenceMessage[],
): AnswerExposureScopeLog {
  const norm = normalizeExposureText(text);
  const rawMatches: AnswerExposureMatch[] = [];
  for (const message of priorAssistant) {
    const teacherNorm = normalizeExposureText(message.content);
    const commonChars = longestCommonSubstringLength(norm, teacherNorm);
    if (commonChars > 0) {
      rawMatches.push({
        messageId: message.id,
        commonChars,
        ratio: norm.length > 0 ? Number((commonChars / norm.length).toFixed(3)) : 0,
      });
    }
  }
  rawMatches.sort((a, b) => b.commonChars - a.commonChars || a.messageId - b.messageId);
  const maxCommonChars = rawMatches[0]?.commonChars ?? 0;
  const overlapRatio = norm.length > 0 ? Number((maxCommonChars / norm.length).toFixed(3)) : 0;
  let cap: AnswerExposureCap = 'none';
  if (norm.length >= 8) {
    if (overlapRatio >= ANSWER_EXPOSURE_THRESHOLDS.toldRatio && maxCommonChars >= ANSWER_EXPOSURE_THRESHOLDS.toldMinCommon) {
      cap = 'told';
    } else if (overlapRatio >= ANSWER_EXPOSURE_THRESHOLDS.cuedRatio && maxCommonChars >= ANSWER_EXPOSURE_THRESHOLDS.cuedMinCommon) {
      cap = 'cued';
    }
  }
  return {
    scope,
    cap,
    textNormalizedLength: norm.length,
    maxCommonChars,
    overlapRatio,
    checkedTeacherMessageCount: priorAssistant.length,
    matches: rawMatches.slice(0, 3),
  };
}

const EXPOSURE_CAP_RANK: Record<AnswerExposureCap, number> = { none: 0, cued: 1, told: 2 };

function pickStricterExposureScope(a: AnswerExposureScopeLog, b: AnswerExposureScopeLog): AnswerExposureScopeLog {
  if (EXPOSURE_CAP_RANK[b.cap] !== EXPOSURE_CAP_RANK[a.cap]) {
    return EXPOSURE_CAP_RANK[b.cap] > EXPOSURE_CAP_RANK[a.cap] ? b : a;
  }
  if (b.overlapRatio !== a.overlapRatio) return b.overlapRatio > a.overlapRatio ? b : a;
  if (b.maxCommonChars !== a.maxCommonChars) return b.maxCommonChars > a.maxCommonChars ? b : a;
  return a;
}

/**
 * 代码算 answerExposureLog：只拿「候选 quote 的 messageId 之前」的 assistant 消息做逐字重合比对。
 * 同时算两个 scope 并取更严 cap：
 *   learner-message —— 整条学习者消息（防“先复述老师答案，再答新例子”被 quote 局部截走）；
 *   quote —— judge 选中的原话片段（防长消息/无关铺垫把 ratio 稀释到阈值以下）。
 * 不做截断；归一化含 NFKC + 去常见 Markdown 装饰。阈值保守（min 8/10 字），记录 maxCommon/ratio/matches 供复核。
 * told：≥55% 且最长公共子串 ≥10 字；cued：≥30% 且 ≥8 字。后置教师消息不算暴露。
 */
export function deriveAnswerExposureLog(input: {
  text: string;
  quoteText?: string;
  messageId: number;
  messages: TransferEvidenceMessage[];
}): AnswerExposureLog {
  const userIndex = input.messages.findIndex((m) => m.id === input.messageId);
  const priorAssistant = (userIndex > 0 ? input.messages.slice(0, userIndex) : [])
    .filter((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim().length > 0);
  const messageScope = evaluateExposureScope(input.text, 'learner-message', priorAssistant);
  const quoteText = typeof input.quoteText === 'string' ? input.quoteText : '';
  if (!quoteText.trim()) {
    return {
      version: 'answer-exposure-v1',
      cap: messageScope.cap,
      scope: 'learner-message',
      textNormalizedLength: messageScope.textNormalizedLength,
      maxCommonChars: messageScope.maxCommonChars,
      overlapRatio: messageScope.overlapRatio,
      checkedTeacherMessageCount: messageScope.checkedTeacherMessageCount,
      matches: messageScope.matches,
      thresholds: { ...ANSWER_EXPOSURE_THRESHOLDS },
    };
  }
  const quoteScope = evaluateExposureScope(quoteText, 'quote', priorAssistant);
  const chosen = pickStricterExposureScope(messageScope, quoteScope);
  return {
    version: 'answer-exposure-v1',
    cap: chosen.cap,
    scope: 'learner-message+quote',
    textNormalizedLength: messageScope.textNormalizedLength,
    quoteNormalizedLength: quoteScope.textNormalizedLength,
    maxCommonChars: chosen.maxCommonChars,
    overlapRatio: chosen.overlapRatio,
    checkedTeacherMessageCount: messageScope.checkedTeacherMessageCount,
    matches: chosen.matches,
    thresholds: { ...ANSWER_EXPOSURE_THRESHOLDS },
    scopes: [messageScope, quoteScope],
  };
}

/** judge 只能被降：exposure=told/cued 时把最终 independence 压到 cued；重算 independent/gateEligible。 */
export function applyAnswerExposureCap(
  value: NormalizedTransferEvidence,
  log: AnswerExposureLog,
): CappedTransferEvidence {
  const original = value.independence;
  const final: 'spontaneous' | 'open_invite' | 'cued' = log.cap === 'none' ? original : 'cued';
  const independent = final === 'spontaneous' || final === 'open_invite';
  // 负证据（correct=false / wrongConcept）永不算独立 gate 资格；只有 verified 的正向独立证据可 gate。
  const gateEligible = value.truthCardSourceStatus === 'verified' && independent && value.correct === true && !value.wrongConcept;
  // exposure=told（教师已给出答案）不能算 covered；cued/supported 仍 covered 但不能 independent。
  const coveredEligible = value.truthCardSourceStatus === 'verified' && value.correct === true && log.cap !== 'told';
  return {
    ...value,
    independence: final,
    independent,
    gateEligible,
    coveredEligible,
    answerExposureLog: log,
    independenceCap: { cap: log.cap, original, final, applied: original !== final },
  };
}

function shadowStr(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') { const t = value.trim(); return t || null; }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function shadowBool(value: unknown): boolean | null {
  return value === true ? true : value === false ? false : null;
}

function shadowNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function judgeKeyOf(messageId: number | string, kcId: string, criterionId: string): string {
  return `${messageId}:${kcId}:${criterionId}`;
}

/**
 * 纯函数：对齐 A（已通过代码校验的候选）与 B（影子第二 judge 原始候选）。
 * 对齐键 = messageId + kcId + criterionId；agreement 要求 key 命中、quote 逐字相同、
 * level/independence/correct/wrongConcept 全部相同（confidence 不参与一致率）。
 */export function compareTransferJudgeOutputs(
  aValues: NormalizedTransferEvidence[],
  bCandidates: TransferEvidenceProposal[],
): TransferJudgeAgreementSummary {
  const bMap = new Map<string, TransferEvidenceProposal>();
  let bInvalid = 0;
  for (const candidate of Array.isArray(bCandidates) ? bCandidates : []) {
    const messageId = Number(candidate?.messageId);
    const kcId = str(candidate?.kcId);
    const criterionId = str(candidate?.criterionId);
    if (!Number.isInteger(messageId) || !kcId || !criterionId) { bInvalid += 1; continue; }
    const key = judgeKeyOf(messageId, kcId, criterionId);
    if (!bMap.has(key)) bMap.set(key, candidate);
  }
  const byKey: Record<string, TransferJudgeShadowComparison> = {};
  const aKeys = new Set<string>();
  let agree = 0;
  let disagree = 0;
  let substanceAgree = 0;
  let missing = 0;
  for (const a of aValues) {
    const key = judgeKeyOf(a.messageId, a.kcId, a.criterionId);
    aKeys.add(key);
    const b = bMap.get(key);
    if (!b) {
      missing += 1;
      byKey[key] = { agreement: 'missing', quoteMatches: false, fieldsAgree: false, fieldConflicts: [], bCandidate: null };
      continue;
    }
    const bCandidate: TransferJudgeShadowCandidate = {
      quoteText: typeof b.quoteText === 'string' ? b.quoteText : null,
      level: shadowStr(b.level),
      independence: shadowStr(b.independence),
      correct: shadowBool(b.correct),
      wrongConcept: shadowStr(b.wrongConcept),
      confidence: shadowNum(b.confidence),
    };
    const quoteMatches = (typeof b.quoteText === 'string' ? b.quoteText : '') === a.quote.text;
    const fieldConflicts: string[] = [];
    if (bCandidate.level !== a.level) fieldConflicts.push('level');
    if (bCandidate.independence !== a.independence) fieldConflicts.push('independence');
    if (bCandidate.correct !== a.correct) fieldConflicts.push('correct');
    if ((bCandidate.wrongConcept ?? null) !== (a.wrongConcept ?? null)) fieldConflicts.push('wrongConcept');
    const fieldsAgree = fieldConflicts.length === 0;
    if (fieldsAgree) substanceAgree += 1;
    const agreement = quoteMatches && fieldConflicts.length === 0 ? 'agree' : 'disagree';
    if (agreement === 'agree') agree += 1; else disagree += 1;
    byKey[key] = { agreement, quoteMatches, fieldsAgree, fieldConflicts, bCandidate };
  }
  const bOnlyKeys = Array.from(bMap.keys()).filter((key) => !aKeys.has(key));
  const bOnlyCandidates = bOnlyKeys.map((key) => bMap.get(key)).filter((c): c is TransferEvidenceProposal => !!c);
  return {
    ok: agree === aValues.length && disagree === 0 && missing === 0 && bOnlyKeys.length === 0 && bInvalid === 0,
    totalA: aValues.length,
    totalB: Array.isArray(bCandidates) ? bCandidates.length : 0,
    agree,
    disagree,
    substanceAgree,
    missing,
    bOnly: bOnlyKeys.length,
    bOnlyKeys,
    bOnlyCandidates,
    bInvalid,
    byKey,
  };
}

function rowIdFor(eventId: string): string {
  return 'lev_tr_' + createHash('sha1').update(eventId, 'utf8').digest('hex').slice(0, 24);
}

// ─────────────────────── C7: semantic answer exposure judge + standalone log ───────────────────────
function exposureModeOf(args: { exposureMode?: ExposureDecisionMode; exposureJudge?: SemanticExposureJudge }): ExposureDecisionMode {
  if (args.exposureMode === 'off' || args.exposureMode === 'shadow' || args.exposureMode === 'on') return args.exposureMode;
  const env = str(process.env.TRANSFER_EVIDENCE_EXPOSURE_MODE);
  if (env === 'off' || env === 'shadow' || env === 'on') return env;
  return args.exposureJudge ? 'on' : 'off';
}

function selectedExposureMessages(messages: TransferEvidenceMessage[]): TransferEvidenceMessage[] {
  return messages.filter((m) => m.role === 'user' && typeof m.content === 'string' && m.content.trim().length > 0).slice(-EXPOSURE_MAX_LOGGED_MESSAGES);
}

function priorAssistantMessages(messages: TransferEvidenceMessage[], messageId: number): TransferEvidenceMessage[] {
  const idx = messages.findIndex((m) => m.id === messageId);
  if (idx < 0) return [];
  return messages.slice(0, idx).filter((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim().length > 0);
}

/** 语义 exposure 裁判输入：每条学习者消息 + 它之前的教师消息（只看该消息之前，后置答案不算暴露）。 */
export function buildSemanticExposureJudgeInput(sessionId: string, messages: TransferEvidenceMessage[]): SemanticExposureJudgeInput {
  return {
    sessionId,
    learnerMessages: selectedExposureMessages(messages).map((m) => ({
      messageId: m.id,
      content: m.content.slice(0, 1500),
      priorTeacherMessages: priorAssistantMessages(messages, m.id).map((t) => ({ messageId: t.id, content: t.content.slice(0, 1200) })),
    })),
  };
}

function parseSemanticExposureOutput(raw: unknown): { decisions: unknown[] } {
  const text = String(raw ?? '').trim().replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('SEMANTIC_EXPOSURE_OUTPUT_INVALID');
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as { decisions?: unknown };
    if (!Array.isArray(parsed.decisions)) throw new Error('SEMANTIC_EXPOSURE_OUTPUT_INVALID');
    return { decisions: parsed.decisions };
  } catch (error) {
    if (error instanceof Error && error.message === 'SEMANTIC_EXPOSURE_OUTPUT_INVALID') throw error;
    throw new Error('SEMANTIC_EXPOSURE_OUTPUT_INVALID');
  }
}

/** 默认语义 exposure 裁判：LLM 决定 none/cued/told 并给出逐字引文（走网关受控直连，temp 0）。 */
export async function runSemanticExposureJudge(input: SemanticExposureJudgeInput): Promise<SemanticExposureJudgeOutput> {
  const model = str(process.env.TRANSFER_EVIDENCE_EXPOSURE_MODEL) || null;
  const response = await getAPIGateway().execute(
    { messages: [{ role: 'system', content: SEMANTIC_EXPOSURE_PROMPT }, { role: 'user', content: JSON.stringify(input) }], temperature: 0, max_tokens: 1800, ...(model ? { model } : {}) },
    { skillId: 'teaching-turn', agentId: 'skill:teaching-turn' },
    { requestPath: 'ai-teaching/transfer-evidence-exposure-judge' },
  );
  const parsed = parseSemanticExposureOutput(response?.choices?.[0]?.message?.content || '');
  return { decisions: parsed.decisions, model: (response as { model?: string | null } | null)?.model ?? model ?? null };
}

/**
 * 代码只校验语义 exposure 输出的结构：cap 枚举、messageId 属于学习者消息、citation 指向该消息之前
 * 的 assistant 消息且 quoteText 逐字存在；cued/told 必须至少 1 条有效 citation。不通过校验的判决丢弃（不采信）。
 */
export function validateSemanticExposureDecisions(input: { rawDecisions: unknown[]; messages: TransferEvidenceMessage[] }): { decisions: SemanticExposureDecision[]; invalid: number } {
  const learner = selectedExposureMessages(input.messages);
  const learnerIds = new Set(learner.map((m) => m.id));
  const indexById = new Map<number, number>();
  input.messages.forEach((m, index) => { if (!indexById.has(m.id)) indexById.set(m.id, index); });
  const decisions: SemanticExposureDecision[] = [];
  const seen = new Set<number>();
  let invalid = 0;
  for (const raw of Array.isArray(input.rawDecisions) ? input.rawDecisions : []) {
    const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const messageId = typeof record.messageId === 'number' ? record.messageId : Number(record.messageId);
    const cap = record.cap === 'none' || record.cap === 'cued' || record.cap === 'told' ? record.cap : null;
    if (!Number.isInteger(messageId) || !learnerIds.has(messageId) || !cap || seen.has(messageId)) { invalid += 1; continue; }
    const learnerIndex = indexById.get(messageId) ?? -1;
    const citations: AnswerExposureCitation[] = [];
    let citationsValid = true;
    for (const rawCitation of Array.isArray(record.citations) ? record.citations : []) {
      const citation = (rawCitation && typeof rawCitation === 'object' ? rawCitation : {}) as Record<string, unknown>;
      const citationMessageId = typeof citation.messageId === 'number' ? citation.messageId : Number(citation.messageId);
      const quoteText = typeof citation.quoteText === 'string' ? citation.quoteText.trim() : '';
      const citationIndex = indexById.get(citationMessageId);
      if (!Number.isInteger(citationMessageId) || citationIndex === undefined || citationIndex >= learnerIndex || quoteText.length < 2) { citationsValid = false; break; }
      const target = input.messages[citationIndex];
      if (target.role !== 'assistant') { citationsValid = false; break; }
      const start = target.content.indexOf(quoteText);
      if (start < 0) { citationsValid = false; break; }
      citations.push({ messageId: citationMessageId, quoteText, start, end: start + quoteText.length, sha256: sha256(quoteText) });
    }
    if (!citationsValid) { invalid += 1; continue; }
    if (cap !== 'none' && citations.length === 0) { invalid += 1; continue; }
    seen.add(messageId);
    decisions.push({ messageId, cap, citations: cap === 'none' ? [] : citations, reason: str(record.reason) || null });
  }
  return { decisions, invalid };
}

/** 把语义裁判结果组装进 answerExposureLog：on=语义决定（失败 fail-open cap=none，不回退词面）；shadow=仅留痕，词面继续当守卫。 */
export function composeAnswerExposureLog(
  lexical: AnswerExposureLog,
  semantic: SemanticExposureOutcome | null,
  mode: ExposureDecisionMode,
  decision: SemanticExposureDecision | null,
): AnswerExposureLog {
  const lexicalCap = lexical.cap;
  if (mode === 'off' || !semantic) return { ...lexical, decisionSource: 'lexical-guard', lexicalCap };
  const semanticInfo = {
    ok: semantic.ok,
    cap: decision?.cap ?? null,
    citations: decision?.citations ?? [],
    reason: decision?.reason ?? null,
    model: semantic.model,
    ...(semantic.error ? { error: semantic.error } : {}),
  };
  if (mode === 'shadow') return { ...lexical, decisionSource: 'lexical-guard', lexicalCap, semantic: semanticInfo };
  if (semantic.ok && decision) return { ...lexical, cap: decision.cap, decisionSource: 'semantic-llm', lexicalCap, semantic: semanticInfo };
  // semantic 模式失败/缺判决：语义层为空 → fail-open（cap=none），绝不拿词面结论兜底。
  return { ...lexical, cap: 'none', decisionSource: 'unavailable', lexicalCap, semantic: semanticInfo, exposureUnavailable: true };
}

export interface AnswerExposureLogRecord {
  id: string; eventId: string; userId: string; pathId: string | null; taskId: string | null; sessionId: string; messageId: number;
  mode: string; decisionSource: string; cap: string; lexicalCap: string; semanticCap: string | null; semanticOk: boolean | null;
  exposureUnavailable: boolean; occurredAt: string; payload: Record<string, unknown> | null;
}

interface ExposureLogDb { upsert?: (args: Record<string, unknown>) => Promise<unknown>; findMany?: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>; }
function exposureLogDb(): ExposureLogDb | null {
  const db = (prisma as unknown as { answer_exposure_log?: ExposureLogDb }).answer_exposure_log;
  return db && typeof db === 'object' ? db : null;
}

/** 独立 answerExposureLog：每条学习者消息一行（不依赖是否有 transfer:evidence 候选）。失败 fail-open 只告警。 */
async function writeAnswerExposureLogs(args: {
  session: { id: string; userId: string; learningPathId?: string | null; taskId?: string | null };
  messages: TransferEvidenceMessage[];
  mode: ExposureDecisionMode;
  semanticOutcome: SemanticExposureOutcome | null;
  semanticByMessage: Map<number, SemanticExposureDecision>;
  now?: Date;
}): Promise<number> {
  const db = exposureLogDb();
  if (!db || typeof db.upsert !== 'function') return 0;
  let written = 0;
  for (const message of selectedExposureMessages(args.messages)) {
    const lexical = deriveAnswerExposureLog({ text: message.content, messageId: message.id, messages: args.messages });
    const decision = args.semanticByMessage.get(message.id) ?? null;
    const log = composeAnswerExposureLog(lexical, args.semanticOutcome, args.mode, decision);
    const parsedAt = new Date(message.timestamp);
    const occurredAt = Number.isNaN(parsedAt.getTime()) ? (args.now ?? new Date()) : parsedAt;
    const eventId = 'aex:' + args.session.id + ':' + message.id;
    const id = 'aex_' + createHash('sha1').update(eventId, 'utf8').digest('hex').slice(0, 24);
    const payload = {
      schemaVersion: 'answer-exposure-log/v1', version: log.version, messageId: message.id,
      messageSha256: sha256(message.content), messageChars: message.content.length,
      mode: args.mode, decisionSource: log.decisionSource ?? 'lexical-guard', cap: log.cap,
      lexical: { cap: lexical.cap, scope: lexical.scope, textNormalizedLength: lexical.textNormalizedLength, maxCommonChars: lexical.maxCommonChars, overlapRatio: lexical.overlapRatio, checkedTeacherMessageCount: lexical.checkedTeacherMessageCount, matches: lexical.matches },
      semantic: log.semantic ?? null, exposureUnavailable: log.exposureUnavailable === true,
    };
    const data = {
      eventId, userId: args.session.userId, pathId: args.session.learningPathId ?? null, taskId: args.session.taskId ?? null,
      sessionId: args.session.id, messageId: message.id, mode: args.mode, decisionSource: payload.decisionSource,
      cap: log.cap, lexicalCap: lexical.cap, semanticCap: log.semantic?.cap ?? null, semanticOk: log.semantic?.ok ?? null,
      exposureUnavailable: payload.exposureUnavailable, payload: JSON.stringify(payload), occurredAt,
    };
    try {
      await db.upsert({ where: { eventId }, create: { id, ...data }, update: data });
      written += 1;
    } catch (error) {
      logger.warn('[transfer-evidence] answer exposure log upsert failed (fail-open)', {
        sessionId: args.session.id, messageId: message.id, error: error instanceof Error ? error.message : String(error),
      });
      break;
    }
  }
  return written;
}

/** answer_exposure_log 行 → API DTO（只含元数据/hash/诊断；payload 由写入端保证不含学习者原文）。 */
function mapAnswerExposureLogRow(row: Record<string, unknown>): AnswerExposureLogRecord {
  return {
    id: String(row.id ?? ''), eventId: String(row.eventId ?? ''), userId: String(row.userId ?? ''),
    pathId: typeof row.pathId === 'string' ? row.pathId : null, taskId: typeof row.taskId === 'string' ? row.taskId : null,
    sessionId: String(row.sessionId ?? ''), messageId: Number(row.messageId ?? 0),
    mode: String(row.mode ?? ''), decisionSource: String(row.decisionSource ?? ''), cap: String(row.cap ?? ''), lexicalCap: String(row.lexicalCap ?? ''),
    semanticCap: typeof row.semanticCap === 'string' ? row.semanticCap : null, semanticOk: typeof row.semanticOk === 'boolean' ? row.semanticOk : null,
    exposureUnavailable: row.exposureUnavailable === true, occurredAt: row.occurredAt instanceof Date ? row.occurredAt.toISOString() : String(row.occurredAt ?? ''),
    payload: (() => { try { const parsed = JSON.parse(String(row.payload ?? '')); return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null; } catch { return null; } })(),
  };
}

/** limit 口径：默认 50，夹在 1..200（0/非数字回退默认；与旧 listAnswerExposureLogs 行为一致）。 */
function normalizeAnswerExposureLogLimit(value: unknown): number {
  const n = Math.floor(Number(value ?? 50) || 50);
  return Math.max(1, Math.min(200, n));
}

async function findAnswerExposureLogs(where: Record<string, unknown>, limitRaw: unknown): Promise<AnswerExposureLogRecord[]> {
  const db = exposureLogDb();
  if (!db || typeof db.findMany !== 'function') return [];
  const rows = await db.findMany({ where, orderBy: { occurredAt: 'desc' }, take: normalizeAnswerExposureLogLimit(limitRaw) });
  return rows.map(mapAnswerExposureLogRow);
}

/** 只读日志 API（service 层）：按 user/path/session 读取独立 answer_exposure_log 行（不含学习者原文，只含 hash/diagnostics）。 */
export async function listAnswerExposureLogs(params: { userId: string; pathId?: string | null; sessionId?: string | null; limit?: number }): Promise<AnswerExposureLogRecord[]> {
  const where: Record<string, unknown> = { userId: params.userId };
  if (params.pathId) where.pathId = params.pathId;
  if (params.sessionId) where.sessionId = params.sessionId;
  return findAnswerExposureLogs(where, params.limit);
}

/**
 * 管理端只读日志查询（跨用户）：userId 可选，仅供已挂 adminRouteMiddleware 的管理端路由调用；
 * pathId/sessionId 仅作过滤；同样只返回元数据/hash/诊断，不含学习者原文。
 */
export async function listAnswerExposureLogsForAdmin(params: { userId?: string | null; pathId?: string | null; sessionId?: string | null; limit?: number } = {}): Promise<AnswerExposureLogRecord[]> {
  const where: Record<string, unknown> = {};
  if (params.userId) where.userId = params.userId;
  if (params.pathId) where.pathId = params.pathId;
  if (params.sessionId) where.sessionId = params.sessionId;
  return findAnswerExposureLogs(where, params.limit);
}

// ─────────────────────── C8: durable judge writer (DB-backed pending queue) ───────────────────────
export type TransferEvidenceJobStatus = 'pending' | 'judging' | 'completed' | 'failed';
export interface TransferEvidenceJobPayload {
  schemaVersion: 'transfer-evidence-job-v1';
  status: TransferEvidenceJobStatus;
  session: { id: string; userId: string; learningPathId: string; taskId: string; mode: string };
  context?: TransferEvidenceContext;
  messages?: TransferEvidenceMessage[];
  shadow?: boolean;
  shadowModel?: string;
  timeoutMs?: number;
  exposureMode?: ExposureDecisionMode;
  attempts: number;
  maxAttempts: number;
  nextRunAt: string | null;
  lastError: string | null;
  evidenceUnavailable: boolean;
  createdAt: string;
  updatedAt: string;
  result?: { written: number; active: number; needsReview: number; capped: number; exposed: number; reasons: string[] };
}
export interface TransferEvidenceDrainResult {
  scanned: number; due: number; attempted: number; succeeded: number; stillPending: number; exhausted: number;
  written: number; evidenceUnavailable: number; jobIds: string[];
}
interface JobProjectionDb {
  upsert?: (args: Record<string, unknown>) => Promise<unknown>;
  findMany?: (args: Record<string, unknown>) => Promise<Array<{ id?: string; payload?: string }>>;
}
function jobKeyForSession(sessionId: string): string { return TRANSFER_JOB_PREFIX + sessionId; }
function jobRowIdFor(sessionId: string): string { return 'tevjob_' + createHash('sha1').update(jobKeyForSession(sessionId), 'utf8').digest('hex').slice(0, 24); }
function jobProjectionDb(): JobProjectionDb | null {
  const db = (prisma as unknown as { learner_projections?: JobProjectionDb }).learner_projections;
  return db && typeof db === 'object' ? db : null;
}
function retryDelayFor(attempts: number): number { return Math.min(10 * 60_000, TRANSFER_JOB_RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1)); }
function jobSummary(result: TransferEvidenceWriteResult): NonNullable<TransferEvidenceJobPayload['result']> {
  return { written: result.written, active: result.active, needsReview: result.needsReview, capped: result.capped, exposed: result.exposed, reasons: result.reasons };
}
async function persistTransferEvidenceJob(job: TransferEvidenceJobPayload): Promise<boolean> {
  const db = jobProjectionDb();
  if (!db || typeof db.upsert !== 'function') return false;
  try {
    const key = jobKeyForSession(job.session.id);
    await db.upsert({
      where: { projectionKey: key },
      create: { id: jobRowIdFor(job.session.id), projectionKey: key, userId: job.session.userId, scope: TRANSFER_JOB_SCOPE, pathId: job.session.learningPathId, taskId: job.session.taskId, version: 1, payload: JSON.stringify(job), generatedAt: new Date(job.updatedAt) },
      update: { payload: JSON.stringify(job), generatedAt: new Date(job.updatedAt), pathId: job.session.learningPathId, taskId: job.session.taskId },
    });
    return true;
  } catch (error) {
    logger.warn('[transfer-evidence] judge job persist failed (fail-open)', { sessionId: job.session.id, error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}
async function readTransferEvidenceJobs(params: { userId?: string; pathId?: string } = {}): Promise<Array<{ id: string; job: TransferEvidenceJobPayload }>> {
  const db = jobProjectionDb();
  if (!db || typeof db.findMany !== 'function') return [];
  try {
    const where: Record<string, unknown> = { scope: TRANSFER_JOB_SCOPE };
    if (params.userId) where.userId = params.userId;
    if (params.pathId) where.pathId = params.pathId;
    const rows = await db.findMany({ where, orderBy: { updatedAt: 'asc' }, take: 200 });
    const out: Array<{ id: string; job: TransferEvidenceJobPayload }> = [];
    for (const row of rows) {
      try {
        const job = JSON.parse(String(row?.payload ?? '')) as TransferEvidenceJobPayload;
        if (job && job.schemaVersion === 'transfer-evidence-job-v1' && job.session && typeof job.session.id === 'string') {
          out.push({ id: String(row.id ?? jobRowIdFor(job.session.id)), job });
        }
      } catch { /* ignore malformed job rows */ }
    }
    return out;
  } catch (error) {
    logger.warn('[transfer-evidence] judge job read failed (fail-open)', { error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

function makeEmptyWrite(): TransferEvidenceWriteResult {
  return { written: 0, skipped: 0, reasons: [], rowIds: [], needsReview: 0, active: 0, capped: 0, exposed: 0 };
}

interface ExecuteJobDeps {
  judge: TransferEvidenceJudge;
  shadowJudge?: TransferEvidenceJudge;
  exposureJudge?: SemanticExposureJudge;
  exposureTimeoutMs?: number;
  now?: Date;
}

async function executeTransferEvidenceJob(job: TransferEvidenceJobPayload, deps: ExecuteJobDeps): Promise<{ result: TransferEvidenceWriteResult; evidenceUnavailable: boolean }> {
  const session = job.session;
  const context = job.context ?? {};
  const messages = Array.isArray(job.messages) ? job.messages : [];
  const criteriaByKc = buildTransferCriteriaByKc(context);
  const timeoutMs = job.timeoutMs ?? JUDGE_TIMEOUT_MS;
  const mode = exposureModeOf({ exposureMode: job.exposureMode, exposureJudge: deps.exposureJudge });
  let semanticOutcome: SemanticExposureOutcome | null = null;
  const semanticByMessage = new Map<number, SemanticExposureDecision>();
  if (mode !== 'off') {
    const exposureJudge = deps.exposureJudge ?? runSemanticExposureJudge;
    try {
      const rawOut = await withTimeout(exposureJudge(buildSemanticExposureJudgeInput(session.id, messages)), deps.exposureTimeoutMs ?? EXPOSURE_JUDGE_TIMEOUT_MS);
      const validated = validateSemanticExposureDecisions({ rawDecisions: Array.isArray(rawOut?.decisions) ? rawOut.decisions : [], messages });
      semanticOutcome = { mode, ok: true, model: str(rawOut?.model) || null, decisions: validated.decisions, invalidDecisions: validated.invalid };
      for (const decision of validated.decisions) semanticByMessage.set(decision.messageId, decision);
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      semanticOutcome = { mode, ok: false, model: null, decisions: [], invalidDecisions: 0, error: code };
      logger.warn('[transfer-evidence] semantic exposure judge unavailable (fail-open; no lexical fallback in on-mode)', { sessionId: session.id, mode, error: code });
    }
  }
  // 独立 exposure 日志先写：即使 judge 失败/0 候选也留下暴露日志。
  const exposureLogsWritten = await writeAnswerExposureLogs({ session, messages, mode, semanticOutcome, semanticByMessage, now: deps.now });
  const shadowEnabled = job.shadow === false ? false : (job.shadow === true || deps.shadowJudge != null);
  const shadowJudge = deps.shadowJudge ?? runTransferShadowJudge;
  const requestedShadowModel = str(job.shadowModel) || str(process.env.TRANSFER_EVIDENCE_SHADOW_MODEL) || DEFAULT_TRANSFER_SHADOW_JUDGE_MODEL;
  let output: TransferEvidenceJudgeOutput;
  let shadowSettled: PromiseSettledResult<TransferEvidenceJudgeOutput> | null = null;
  if (shadowEnabled) {
    const [aResult, bResult] = await Promise.allSettled([
      withTimeout(deps.judge({ context, criteriaByKc, messages }), timeoutMs),
      withTimeout(shadowJudge({ context, criteriaByKc, messages }), timeoutMs),
    ]);
    shadowSettled = bResult;
    if (aResult.status === 'rejected') {
      const code = aResult.reason instanceof Error ? aResult.reason.message : String(aResult.reason);
      logger.warn('[transfer-evidence] judge failed/timed out; 0 rows (fail-open, no fallback)', { sessionId: session.id, userId: session.userId, error: code });
      return { result: { ...makeEmptyWrite(), reasons: ['judge-failed:' + code], exposureLogsWritten, exposureMode: mode }, evidenceUnavailable: true };
    }
    output = aResult.value;
  } else {
    try {
      output = await withTimeout(deps.judge({ context, criteriaByKc, messages }), timeoutMs);
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      logger.warn('[transfer-evidence] judge failed/timed out; 0 rows (fail-open, no fallback)', { sessionId: session.id, userId: session.userId, error: code });
      return { result: { ...makeEmptyWrite(), reasons: ['judge-failed:' + code], exposureLogsWritten, exposureMode: mode }, evidenceUnavailable: true };
    }
  }
  const proposals = Array.isArray(output?.candidates) ? output.candidates.slice(0, MAX_JUDGE_CANDIDATES) : [];
  const seen = new Set<string>();
  let skipped = 0;
  const reasons: string[] = [];
  const rowIds: string[] = [];
  let needsReview = 0;
  let active = 0;
  let capped = 0;
  let exposed = 0;
  const validValues: NormalizedTransferEvidence[] = [];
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
    validValues.push(value);
  }
  let shadowOutcome: TransferJudgeShadowOutcome | undefined;
  let shadowSummary: TransferJudgeAgreementSummary | null = null;
  if (shadowEnabled) {
    if (shadowSettled && shadowSettled.status === 'fulfilled') {
      const bOutput = shadowSettled.value;
      shadowSummary = compareTransferJudgeOutputs(validValues, Array.isArray(bOutput?.candidates) ? bOutput.candidates : []);
      shadowOutcome = {
        enabled: true, ok: true, model: str(bOutput?.model) || requestedShadowModel,
        agree: shadowSummary.agree, disagree: shadowSummary.disagree, substanceAgree: shadowSummary.substanceAgree,
        missing: shadowSummary.missing, bOnly: shadowSummary.bOnly, bInvalid: shadowSummary.bInvalid,
      };
      logger.info('[transfer-evidence] shadow judge summary', {
        sessionId: session.id, modelA: output?.model ?? null, modelB: shadowOutcome.model,
        totalA: shadowSummary.totalA, totalB: shadowSummary.totalB, agree: shadowSummary.agree,
        substanceAgree: shadowSummary.substanceAgree, disagree: shadowSummary.disagree, missing: shadowSummary.missing, bOnly: shadowSummary.bOnly, bInvalid: shadowSummary.bInvalid,
      });
    } else {
      const reason = shadowSettled && shadowSettled.status === 'rejected'
        ? (shadowSettled.reason instanceof Error ? shadowSettled.reason.message : String(shadowSettled.reason))
        : 'shadow-not-run';
      shadowOutcome = { enabled: true, ok: false, model: requestedShadowModel, error: reason };
      logger.warn('[transfer-evidence] shadow judge failed/timed out; A-only evidence unchanged (shadow is non-blocking)', { sessionId: session.id, modelB: requestedShadowModel, error: reason });
    }
  }
  if (proposals.length === 0) {
    return { result: { ...makeEmptyWrite(), reasons: ['no-candidates'], exposureLogsWritten, exposureMode: mode, ...(shadowOutcome ? { shadow: shadowOutcome } : {}) }, evidenceUnavailable: false };
  }
  if (validValues.length === 0) {
    return { result: { ...makeEmptyWrite(), skipped, reasons: Array.from(new Set(reasons)).slice(0, 20), exposureLogsWritten, exposureMode: mode, ...(shadowOutcome ? { shadow: shadowOutcome } : {}) }, evidenceUnavailable: false };
  }
  for (const value of validValues) {
    const userMessage = messages.find((m) => m.id === value.messageId);
    const lexicalLog = deriveAnswerExposureLog({
      text: userMessage?.content ?? value.quote.text,
      quoteText: value.quote.text,
      messageId: value.messageId,
      messages,
    });
    const semanticDecision = semanticByMessage.get(value.messageId) ?? null;
    const exposureLog = composeAnswerExposureLog(lexicalLog, semanticOutcome, mode, semanticDecision);
    const cappedValue = applyAnswerExposureCap(value, exposureLog);
    const eventId = `tr:${session.id}:${value.messageId}:${value.kcId}:${value.criterionId}`;
    const evidenceKey = 'transfer:evidence';
    const id = rowIdFor(eventId);
    const shadowComparison = shadowSummary?.byKey[judgeKeyOf(value.messageId, value.kcId, value.criterionId)];
    const judgeShadow = shadowEnabled ? {
      version: 'transfer-judge-shadow-v1',
      model: shadowOutcome?.model ?? requestedShadowModel,
      ok: shadowOutcome?.ok === true,
      ...(shadowOutcome?.ok === false && shadowOutcome.error ? { error: shadowOutcome.error } : {}),
      agreement: shadowSummary ? (shadowComparison?.agreement ?? 'missing') : 'unavailable',
      quoteMatches: shadowComparison?.quoteMatches ?? false,
      fieldsAgree: shadowComparison?.fieldsAgree ?? false,
      fieldConflicts: shadowComparison?.fieldConflicts ?? [],
      bCandidate: shadowComparison?.bCandidate ?? null,
      bOnlyCount: shadowSummary?.bOnly ?? 0,
      bOnlyCandidates: shadowSummary?.bOnlyCandidates ?? [],
      bInvalidCount: shadowSummary?.bInvalid ?? 0,
    } : null;
    const payload = {
      schema: 'transfer:evidence/v1',
      kcId: value.kcId,
      conceptId: value.conceptId,
      kcName: value.kcName,
      criterionId: value.criterionId,
      criterionText: value.criterionText,
      quote: value.quote,
      level: value.level,
      independence: cappedValue.independence,
      independent: cappedValue.independent,
      correct: value.correct,
      wrongConcept: value.wrongConcept,
      confidence: value.confidence,
      truthCardVersion: value.truthCardVersion,
      truthCardSourceStatus: value.truthCardSourceStatus,
      gateEligible: cappedValue.gateEligible,
      coveredEligible: cappedValue.coveredEligible,
      status: cappedValue.status,
      statusReason: cappedValue.status === 'active' ? 'verified-truthcard' : 'pilot-draft-truthcard-needs-review',
      judge: { kind: 'single', version: JUDGE_VERSION, model: output?.model ?? null, independence: cappedValue.independenceCap.original },
      ...(judgeShadow ? { judgeShadow } : {}),
      answerExposureLog: cappedValue.answerExposureLog,
      independenceCap: cappedValue.independenceCap,
      ...(semanticOutcome ? { semanticExposure: { mode, ok: semanticOutcome.ok, model: semanticOutcome.model, invalidDecisions: semanticOutcome.invalidDecisions, ...(semanticOutcome.error ? { error: semanticOutcome.error } : {}) } } : {}),
      taskId: session.taskId,
    };
    await prisma.learner_evidence.upsert({
      where: { eventId_evidenceKey: { eventId, evidenceKey } },
      create: {
        id, eventId, evidenceKey, userId: session.userId, pathId: session.learningPathId, taskId: session.taskId,
        sessionId: session.id, evidenceType: 'transfer:evidence', recordClass: 'evidence', actorType: 'user', sourceType: 'dialogue',
        scorerType: 'model-rubric', measurementType: 'transfer', payload: JSON.stringify(payload),
        confidence: cappedValue.confidence, occurredAt: cappedValue.occurredAt,
      },
      update: { payload: JSON.stringify(payload), confidence: cappedValue.confidence, occurredAt: cappedValue.occurredAt, recordClass: 'evidence' },
    });
    rowIds.push(id);
    if (exposureLog.cap !== 'none') {
      exposed += 1;
      logger.info('[transfer-evidence] answer exposure detected; independence capped (code-side)', {
        sessionId: session.id, messageId: value.messageId, kcId: value.kcId, criterionId: value.criterionId,
        cap: exposureLog.cap, decisionSource: exposureLog.decisionSource ?? 'lexical-guard',
        originalIndependence: cappedValue.independenceCap.original, finalIndependence: cappedValue.independenceCap.final,
        maxCommonChars: exposureLog.maxCommonChars, overlapRatio: exposureLog.overlapRatio,
      });
    }
    if (cappedValue.independenceCap.applied) capped += 1;
    if (cappedValue.status === 'active') active += 1; else needsReview += 1;
  }
  return {
    result: {
      written: rowIds.length, skipped, reasons: Array.from(new Set(reasons)).slice(0, 20), rowIds, needsReview, active, capped, exposed,
      exposureLogsWritten, exposureMode: mode,
      ...(shadowOutcome ? { shadow: shadowOutcome } : {}),
    },
    evidenceUnavailable: false,
  };
}

/**
 * 为一节已收束的课堂产出 transfer:evidence（C8：先落 DB-backed job，再 judge；失败留 pending 供重试）。
 * 默认 enabled=false（零成本、零行为变化）；幂等：同 (session,message,kc,criterion) 的 eventId 固定。
 * judge 失败/超时 → 0 行（fail-open，不回落旧证据）；job 落 pending 并标 evidenceUnavailable。
 */
export async function emitTransferEvidenceForSession(args: {
  session: { id: string; userId: string; learningPathId?: string | null; taskId?: string | null; mode?: string | null };
  context: TransferEvidenceContext;
  messages: TransferEvidenceMessage[];
  enabled?: boolean;
  judge?: TransferEvidenceJudge;
  timeoutMs?: number;
  /** 影子第二 judge：只记录 B 与一致性，不改变 A 的 active/gateEligible 资格。 */
  shadow?: boolean;
  shadowJudge?: TransferEvidenceJudge;
  shadowModel?: string;
  /** C7 语义 exposure：off（默认，旧词面守卫）/ shadow（只留痕）/ on（语义决定，失败 fail-open 不回退词面）。 */
  exposureMode?: ExposureDecisionMode;
  exposureJudge?: SemanticExposureJudge;
  exposureTimeoutMs?: number;
}): Promise<TransferEvidenceWriteResult> {
  const empty = makeEmptyWrite();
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
  const nowIso = new Date().toISOString();
  const jobBase: TransferEvidenceJobPayload = {
    schemaVersion: 'transfer-evidence-job-v1', status: 'judging',
    session: { id: session.id, userId: session.userId, learningPathId: session.learningPathId, taskId: session.taskId, mode: session.mode ?? 'tutor' },
    context, messages, shadow: args.shadow, shadowModel: args.shadowModel, timeoutMs: args.timeoutMs, exposureMode: args.exposureMode,
    attempts: 0, maxAttempts: TRANSFER_JOB_MAX_ATTEMPTS, nextRunAt: null, lastError: null, evidenceUnavailable: false,
    createdAt: nowIso, updatedAt: nowIso,
  };
  const persisted = await persistTransferEvidenceJob(jobBase);
  const jobId = persisted ? jobRowIdFor(session.id) : undefined;
  const deps: ExecuteJobDeps = { judge: args.judge ?? defaultJudge, shadowJudge: args.shadowJudge, exposureJudge: args.exposureJudge, exposureTimeoutMs: args.exposureTimeoutMs };
  try {
    const { result, evidenceUnavailable } = await executeTransferEvidenceJob(jobBase, deps);
    if (evidenceUnavailable) {
      const attempts = 1;
      const willRetry = attempts < jobBase.maxAttempts;
      const updated: TransferEvidenceJobPayload = {
        ...jobBase, status: willRetry ? 'pending' : 'failed', attempts,
        nextRunAt: willRetry ? new Date(Date.now() + retryDelayFor(attempts)).toISOString() : null,
        lastError: result.reasons.join(',').slice(0, 500), evidenceUnavailable: true, updatedAt: new Date().toISOString(), result: jobSummary(result),
      };
      const saved = await persistTransferEvidenceJob(updated);
      return { ...result, evidenceUnavailable: true, ...(saved ? { jobId, jobStatus: updated.status, retryScheduled: willRetry } : {}) };
    }
    const completed: TransferEvidenceJobPayload = {
      schemaVersion: 'transfer-evidence-job-v1', status: 'completed', session: jobBase.session,
      attempts: 1, maxAttempts: jobBase.maxAttempts, nextRunAt: null, lastError: null, evidenceUnavailable: false,
      createdAt: jobBase.createdAt, updatedAt: new Date().toISOString(), result: jobSummary(result),
    };
    const saved = await persistTransferEvidenceJob(completed);
    return { ...result, evidenceUnavailable: false, ...(saved ? { jobId, jobStatus: 'completed', retryScheduled: false } : {}) };
  } catch (error) {
    const code = error instanceof Error ? error.message : String(error);
    logger.warn('[transfer-evidence] durable job execution failed; queued for retry (fail-open)', { sessionId: session.id, error: code });
    const attempts = 1;
    const willRetry = attempts < jobBase.maxAttempts;
    const updated: TransferEvidenceJobPayload = {
      ...jobBase, status: willRetry ? 'pending' : 'failed', attempts,
      nextRunAt: willRetry ? new Date(Date.now() + retryDelayFor(attempts)).toISOString() : null,
      lastError: code.slice(0, 500), evidenceUnavailable: true, updatedAt: new Date().toISOString(),
    };
    const saved = await persistTransferEvidenceJob(updated);
    return { ...empty, reasons: ['emit-failed:' + code], evidenceUnavailable: true, ...(saved ? { jobId, jobStatus: updated.status, retryScheduled: willRetry } : {}) };
  }
}

/**
 * 重试 DB 中到期（nextRunAt<=now）的 pending transfer-evidence job：judge 成功 → 写 row + job completed；
 * 再失败 → 退避回 pending；达到 maxAttempts → failed 且 evidenceUnavailable。
 * 由进程级轮询/运维脚本调用；不抛错（逐 job fail-open，便于 review/启动链安全调用）。
 */
export async function drainPendingTransferEvidenceJobs(options: {
  userId?: string; pathId?: string; limit?: number; now?: Date;
  judge?: TransferEvidenceJudge; shadowJudge?: TransferEvidenceJudge; exposureJudge?: SemanticExposureJudge;
  exposureMode?: ExposureDecisionMode; exposureTimeoutMs?: number;
} = {}): Promise<TransferEvidenceDrainResult> {
  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(20, options.limit ?? 5));
  const rows = await readTransferEvidenceJobs({ userId: options.userId, pathId: options.pathId });
  const due = rows.filter(({ job }) => job.status === 'pending' && (!job.nextRunAt || new Date(job.nextRunAt).getTime() <= now.getTime()));
  const out: TransferEvidenceDrainResult = { scanned: rows.length, due: due.length, attempted: 0, succeeded: 0, stillPending: 0, exhausted: 0, written: 0, evidenceUnavailable: 0, jobIds: [] };
  for (const { id, job } of due.slice(0, limit)) {
    if (!job.context || !Array.isArray(job.messages)) {
      const updated: TransferEvidenceJobPayload = { ...job, status: 'failed', lastError: 'job-snapshot-missing', evidenceUnavailable: true, updatedAt: new Date().toISOString() };
      await persistTransferEvidenceJob(updated);
      out.exhausted += 1; out.evidenceUnavailable += 1; out.jobIds.push(id);
      continue;
    }
    out.attempted += 1; out.jobIds.push(id);
    const attempts = Math.max(0, Number(job.attempts) || 0) + 1;
    const deps: ExecuteJobDeps = {
      judge: options.judge ?? defaultJudge,
      shadowJudge: options.shadowJudge,
      exposureJudge: options.exposureJudge,
      exposureTimeoutMs: options.exposureTimeoutMs,
      now,
    };
    try {
      const jobForRun: TransferEvidenceJobPayload = { ...job, exposureMode: options.exposureMode ?? job.exposureMode, attempts };
      const { result, evidenceUnavailable } = await executeTransferEvidenceJob(jobForRun, deps);
      if (evidenceUnavailable) {
        const willRetry = attempts < Math.max(1, Number(job.maxAttempts) || TRANSFER_JOB_MAX_ATTEMPTS);
        const updated: TransferEvidenceJobPayload = {
          ...job, status: willRetry ? 'pending' : 'failed', attempts,
          nextRunAt: willRetry ? new Date(now.getTime() + retryDelayFor(attempts)).toISOString() : null,
          lastError: result.reasons.join(',').slice(0, 500), evidenceUnavailable: true, updatedAt: new Date().toISOString(), result: jobSummary(result),
        };
        await persistTransferEvidenceJob(updated);
        out.evidenceUnavailable += 1;
        if (willRetry) out.stillPending += 1; else out.exhausted += 1;
        continue;
      }
      const completed: TransferEvidenceJobPayload = {
        schemaVersion: 'transfer-evidence-job-v1', status: 'completed', session: job.session, attempts,
        maxAttempts: job.maxAttempts, nextRunAt: null, lastError: null, evidenceUnavailable: false,
        createdAt: job.createdAt, updatedAt: new Date().toISOString(), result: jobSummary(result),
      };
      await persistTransferEvidenceJob(completed);
      out.succeeded += 1; out.written += result.written;
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      const willRetry = attempts < Math.max(1, Number(job.maxAttempts) || TRANSFER_JOB_MAX_ATTEMPTS);
      const updated: TransferEvidenceJobPayload = {
        ...job, status: willRetry ? 'pending' : 'failed', attempts,
        nextRunAt: willRetry ? new Date(now.getTime() + retryDelayFor(attempts)).toISOString() : null,
        lastError: code.slice(0, 500), evidenceUnavailable: true, updatedAt: new Date().toISOString(),
      };
      await persistTransferEvidenceJob(updated);
      out.evidenceUnavailable += 1;
      if (willRetry) out.stillPending += 1; else out.exhausted += 1;
    }
  }
  return out;
}

let transferEvidenceQueueTimer: NodeJS.Timeout | null = null;

/** 启动进程内 DB 队列轮询（unref，不阻止退出）；返回停止函数。重复调用幂等。 */
export function startTransferEvidenceQueueWorker(options: { intervalMs?: number } = {}): () => void {
  if (transferEvidenceQueueTimer) return () => {};
  const envMs = Number(process.env.TRANSFER_EVIDENCE_QUEUE_POLL_MS);
  const intervalMs = options.intervalMs ?? (Number.isFinite(envMs) && envMs >= 5000 ? envMs : 60_000);
  transferEvidenceQueueTimer = setInterval(() => {
    void drainPendingTransferEvidenceJobs({ limit: 3 }).catch((error) => {
      logger.warn('[transfer-evidence] durable queue drain failed (will retry next tick)', { error: error instanceof Error ? error.message : String(error) });
    });
  }, intervalMs);
  transferEvidenceQueueTimer.unref?.();
  return () => { if (transferEvidenceQueueTimer) { clearInterval(transferEvidenceQueueTimer); transferEvidenceQueueTimer = null; } };
}

// 进程启动即恢复 DB pending job（模块被 teaching-session-end 引入）；测试环境不自动起定时器。
if (process.env.NODE_ENV !== 'test' && !process.env.JEST_WORKER_ID && process.env.TRANSFER_EVIDENCE_QUEUE_POLL !== '0') {
  startTransferEvidenceQueueWorker();
}
