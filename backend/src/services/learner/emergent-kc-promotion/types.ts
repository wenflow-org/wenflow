/**
 * 涌现候选审校 → 升格（A10）共享常量、错误类型、纯工具函数与数据结构定义。
 */
import { createHash } from 'node:crypto';
import type { TruthCardV1 } from '../../../core/truth-card';

export const EMERGENT_CANDIDATE_REVIEW_EVIDENCE_KEY = 'kc:emergent-candidate-review';
export const EMERGENT_CANDIDATE_REVIEW_SCHEMA = 'kc:emergent-candidate-review/v1';
export const EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY = 'kc:emergent-candidate-promotion';
export const EMERGENT_CANDIDATE_PROMOTION_SCHEMA = 'kc:emergent-candidate-promotion/v1';
export const EMERGENT_KC_PROMOTION_TEMPLATE_KEY = 'emergentKcPromotion';
export const EMERGENT_KC_PROMOTION_LEDGER_SCHEMA = 'kc:emergent-promotion-ledger/v1';

/** 候选审校的最小原话出处门槛：与 feed 同口径（quote >= 8 字符）。 */
export const EMERGENT_CANDIDATE_REVIEW_MIN_QUOTE_LENGTH = 8;
/** 单次审校读取的候选/审校/升格证据行上限（去重前）。 */
export const EMERGENT_CANDIDATE_BOARD_SCAN_LIMIT = 120;
export const EMERGENT_CANDIDATE_REVIEW_SCAN_LIMIT = 240;
/** 模板里保留的升格版本快照上限（全量审计仍在 learner_evidence）。 */
export const EMERGENT_KC_PROMOTION_KEEP_VERSIONS = 20;

export type EmergentCandidateReviewDecision = 'verified' | 'rejected' | 'deferred';
export const EMERGENT_CANDIDATE_REVIEW_DECISIONS: readonly EmergentCandidateReviewDecision[] = ['verified', 'rejected', 'deferred'];

/**
 * 不能充当审校人的占位身份（大小写不敏感）。这不是「判断此人是否真人」——代码无法核验身份，
 * 只拒绝明显由系统/模型自签的占位值，避免 verified 被自动写出来。
 */
export const RESERVED_REVIEWER_IDS: readonly string[] = [
  'system', 'llm', 'model', 'assistant', 'auto', 'automatic', 'unknown', 'none', 'null', 'undefined',
  'teacher-model', 'teaching-model', 'emergent-kc-extract', 'emergent-kc-feed-gate', 'emergent-kc-promotion',
];

export const KC_TAXONOMY_VALUES: readonly string[] = ['factual', 'conceptual', 'procedural', 'metacognitive'];

export class EmergentPromotionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'EmergentPromotionError';
    this.code = code;
  }
}

export function fail(code: string, message: string): never {
  throw new EmergentPromotionError(code, message);
}

export function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return asRecord(parsed);
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function toIso(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const text = nonEmptyString(value);
  if (!text) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

export function sha1Hex(value: string): string {
  return createHash('sha1').update(value, 'utf8').digest('hex');
}

function isReservedReviewerId(reviewerId: string): boolean {
  return RESERVED_REVIEWER_IDS.includes(reviewerId.trim().toLowerCase());
}

export function isValidReviewerId(value: unknown): value is string {
  const reviewerId = nonEmptyString(value);
  if (!reviewerId) return false;
  if (reviewerId.length < 2 || reviewerId.length > 80) return false;
  return !isReservedReviewerId(reviewerId);
}

export interface EmergentCandidateSnapshot {
  label: string;
  claim: string;
  kind: string;
  actor: string;
  source: string;
  quote: string;
  messageId: number | null;
  sessionId: string;
  taskId: string | null;
  extractionRunId: string | null;
  createdAt: string;
}

export interface EmergentCandidateReviewInput {
  userId: string;
  pathId: string;
  candidateId: string;
  decision: EmergentCandidateReviewDecision;
  reviewerId: string;
  reviewerRole?: string | null;
  reviewedAt?: Date | string | null;
  note?: string | null;
  /** 幂等键：同一 eventId 重放 → upsert 覆盖同一行（不产生第二条审校）。 */
  eventId?: string | null;
  /** 测试注入当前时间（只影响默认值/createdAt）。 */
  now?: Date;
}

export interface EmergentCandidateReviewRecord {
  schema: typeof EMERGENT_CANDIDATE_REVIEW_SCHEMA;
  reviewId: string;
  candidateId: string;
  userId: string;
  pathId: string;
  decision: EmergentCandidateReviewDecision;
  reviewerId: string;
  reviewerRole: string | null;
  reviewedAt: string;
  note: string | null;
  candidateSnapshot: EmergentCandidateSnapshot;
  createdAt: string;
}

export interface CandidateEvidenceRow {
  payload: unknown;
  pathId?: string | null;
  taskId?: string | null;
  sessionId?: string | null;
  occurredAt?: Date | string | null;
}

export interface PromotedTaskKcLink {
  taskKey?: string;
  taskTitle?: string;
  taskId?: string;
  linkedKCs: string[];
}

export interface EmergentCandidatePromotionRecord {
  schema: typeof EMERGENT_CANDIDATE_PROMOTION_SCHEMA;
  promotionId: string;
  candidateId: string;
  userId: string;
  pathId: string;
  eventId: string;
  reviewId: string;
  reviewerId: string;
  reviewedAt: string;
  kcId: string;
  conceptId: string;
  name: string;
  shortLabel: string;
  taxonomy: string;
  claim: string;
  truthCard: TruthCardV1;
  prerequisiteKCs: string[];
  taskKcLinks: PromotedTaskKcLink[];
  promotedAt: string;
  pathVersion: number;
}

export interface EmergentPromotionDelta {
  conceptKcs: Array<{ conceptId: string; kcs: Array<Record<string, unknown>> }>;
  taskKcLinks: Array<Record<string, unknown>>;
  kcGraph: { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> };
}

export interface EmergentPromotionVersionSnapshot {
  version: number;
  createdAt: string;
  promotions: EmergentCandidatePromotionRecord[];
  delta: EmergentPromotionDelta;
}

export interface EmergentPromotionLedger {
  schema: typeof EMERGENT_KC_PROMOTION_LEDGER_SCHEMA;
  version: number;
  updatedAt: string;
  versions: EmergentPromotionVersionSnapshot[];
}

export interface EmergentCandidateBoardReview {
  reviewId: string;
  decision: EmergentCandidateReviewDecision;
  reviewerId: string;
  reviewerRole: string | null;
  reviewedAt: string;
  note: string | null;
}

export interface EmergentCandidateBoardPromotion {
  promotionId: string;
  kcId: string;
  conceptId: string;
  truthCardVersion: string;
  taskKeys: string[];
  promotedAt: string;
  pathVersion: number;
}

export type EmergentCandidateState = 'unreviewed' | 'deferred' | 'verified' | 'rejected' | 'promoted';

export interface EmergentCandidateBoardItem {
  candidateId: string;
  label: string;
  claim: string;
  kind: string;
  actor: string;
  source: string;
  quote: string;
  messageId: number | null;
  sessionId: string;
  taskId: string | null;
  pathId: string | null;
  createdAt: string;
  state: EmergentCandidateState;
  candidateAvailable: boolean;
  review: EmergentCandidateBoardReview | null;
  promotion: EmergentCandidateBoardPromotion | null;
}

export interface EmergentCandidateBoard {
  items: EmergentCandidateBoardItem[];
  counts: Record<EmergentCandidateState, number>;
}

export interface CandidateKcMappingInput {
  candidateId: string;
  label: string;
  claim: string;
  kind: string;
  quote: string;
  messageId: number | null;
  sessionId: string;
  taskId: string | null;
  actor: string;
  source: string;
  verifiedBy: string;
  verifiedAt: string;
  reviewNote: string | null;
  reviewId: string;
  /** 提示模型：若为这条候选新建/调整 KC，请在该 KC 上回显 sourceCandidateId=candidateId（身份，不是语义）。 */
  echoSourceCandidateId: string;
}

export interface PromoteMappedCandidateInput {
  userId: string;
  pathId: string;
  candidateId: string;
  /** 幂等键（同一 eventId 重放返回同一条 promotion）。 */
  eventId: string;
  /** path-kc-mapping 输出（含 sourceCandidateId 回显）；结构/身份/truthCard 由代码校验。 */
  mappingOutput: unknown;
  now?: Date;
}

export interface PromoteMappedCandidateResult {
  promotion: EmergentCandidatePromotionRecord;
  pathVersion: number;
  idempotent: boolean;
  ledger: EmergentPromotionLedger;
}
