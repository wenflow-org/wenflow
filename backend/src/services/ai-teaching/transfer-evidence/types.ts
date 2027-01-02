/**
 * P2 首切片（pilot）：逐字锚定学习者原话的 transfer:evidence 共享类型与常量。
 */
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
  /** 决策来源：lexical-guard=旧词面保守防泄漏守卫（仅降级，非语义裁判）；semantic-llm=LLM 语义 exposure 裁判；t2-observer=T2 teaching-observer 独立裁判；unavailable=语义裁判不可用（fail-open cap=none）。 */
  decisionSource?: 'lexical-guard' | 'semantic-llm' | 't2-observer' | 'unavailable';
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

export interface AnswerExposureLogRecord {
  id: string; eventId: string; userId: string; pathId: string | null; taskId: string | null; sessionId: string; messageId: number;
  mode: string; decisionSource: string; cap: string; lexicalCap: string; semanticCap: string | null; semanticOk: boolean | null;
  exposureUnavailable: boolean; occurredAt: string; payload: Record<string, unknown> | null;
}

export const JUDGE_VERSION = 'transfer-evidence-v1';
// judge 在收束后 detached 运行；真实 A（deepseek-v4.1-flash）实测 7–13s 常见、偶发 127s。
// 20s 会把偶发慢响应直接变成 0 行；放宽到 180s（仍可被 timeoutMs 覆盖）以降低漏证。
export const JUDGE_TIMEOUT_MS = 180_000;
export const MIN_CONFIDENCE = 0.7;
export const MIN_QUOTE_CHARS = 6;
export const MAX_QUOTE_CHARS = 1200;
export const MAX_JUDGE_CANDIDATES = 12;
export const MAX_CONTEXT_MESSAGES = 10;
export const MAX_WRONG_CONCEPT_CHARS = 300;
export const EXPOSURE_MAX_LOGGED_MESSAGES = 20;
export const EXPOSURE_JUDGE_TIMEOUT_MS = 30_000;
export const TRANSFER_JOB_SCOPE = 'transfer-evidence-job';
export const TRANSFER_JOB_PREFIX = 'transfer-evidence-job-v1:';
export const TRANSFER_JOB_MAX_ATTEMPTS = 3;
export const TRANSFER_JOB_RETRY_BASE_MS = 30_000;
export const ANSWER_EXPOSURE_THRESHOLDS = {
  cuedRatio: 0.30,
  cuedMinCommon: 8,
  toldRatio: 0.55,
  toldMinCommon: 10,
} as const;
