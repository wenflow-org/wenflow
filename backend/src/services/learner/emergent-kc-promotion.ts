/**
 * 涌现候选审校 → 升格（A10，2026-12-20 夜）。
 *
 * 已按职责拆分为 `./emergent-kc-promotion/{types,review,ledger,board,promote}.ts`，
 * 本文件保留薄 barrel 导出，所有外部引用路径保持不变。
 */
export {
  EMERGENT_CANDIDATE_REVIEW_EVIDENCE_KEY,
  EMERGENT_CANDIDATE_REVIEW_SCHEMA,
  EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY,
  EMERGENT_CANDIDATE_PROMOTION_SCHEMA,
  EMERGENT_KC_PROMOTION_TEMPLATE_KEY,
  EMERGENT_KC_PROMOTION_LEDGER_SCHEMA,
  EMERGENT_CANDIDATE_REVIEW_MIN_QUOTE_LENGTH,
  EMERGENT_CANDIDATE_BOARD_SCAN_LIMIT,
  EMERGENT_CANDIDATE_REVIEW_SCAN_LIMIT,
  EMERGENT_KC_PROMOTION_KEEP_VERSIONS,
  EMERGENT_CANDIDATE_REVIEW_DECISIONS,
  RESERVED_REVIEWER_IDS,
  KC_TAXONOMY_VALUES,
  EmergentPromotionError,
  isValidReviewerId,
  type EmergentCandidateReviewDecision,
  type EmergentCandidateSnapshot,
  type EmergentCandidateReviewInput,
  type EmergentCandidateReviewRecord,
  type PromotedTaskKcLink,
  type EmergentCandidatePromotionRecord,
  type EmergentPromotionDelta,
  type EmergentPromotionVersionSnapshot,
  type EmergentPromotionLedger,
  type EmergentCandidateBoardReview,
  type EmergentCandidateBoardPromotion,
  type EmergentCandidateState,
  type EmergentCandidateBoardItem,
  type EmergentCandidateBoard,
  type CandidateKcMappingInput,
  type PromoteMappedCandidateInput,
  type PromoteMappedCandidateResult,
} from './emergent-kc-promotion/types';

export {
  parseEmergentCandidateReviewRecord,
  recordEmergentCandidateReview,
} from './emergent-kc-promotion/review';

export {
  parseEmergentCandidatePromotionRecord,
  parseTemplateJson,
  readEmergentPromotionLedger,
  applyEmergentPromotionLedgerToKcAnnotation,
  resolveNextKcAnnotationFromTemplate,
} from './emergent-kc-promotion/ledger';

export {
  listEmergentCandidateBoard,
  listVerifiedCandidateKcs,
  buildKcMapperInputWithCandidates,
} from './emergent-kc-promotion/board';

export {
  promoteMappedCandidateToPath,
} from './emergent-kc-promotion/promote';
