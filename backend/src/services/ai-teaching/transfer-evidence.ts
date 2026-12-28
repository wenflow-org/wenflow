/**
 * P2 首切片（pilot）：逐字锚定学习者原话的 transfer:evidence writer + 单 judge。
 *
 * 已按职责拆分为 `./transfer-evidence/{types,validation,judge,exposure,queue}.ts`，
 * 本文件保留薄 barrel 导出，所有外部引用路径保持不变。
 */
export {
  DEFAULT_TRANSFER_SHADOW_JUDGE_MODEL,
  type TransferEvidenceLevel,
  type TransferEvidenceIndependence,
  type TransferEvidenceMessage,
  type TransferEvidenceCriterion,
  type TransferEvidenceTruthCard,
  type TransferEvidenceKc,
  type TransferEvidenceContext,
  type TransferEvidenceProposal,
  type NormalizedTransferEvidence,
  type AnswerExposureCap,
  type AnswerExposureScope,
  type AnswerExposureMatch,
  type AnswerExposureScopeLog,
  type AnswerExposureLog,
  type ExposureDecisionMode,
  type AnswerExposureCitation,
  type SemanticExposureDecision,
  type SemanticExposureJudgeInput,
  type SemanticExposureJudgeOutput,
  type SemanticExposureJudge,
  type SemanticExposureOutcome,
  type IndependenceCapInfo,
  type CappedTransferEvidence,
  type ValidationResult,
  type TransferEvidenceJudgeInput,
  type TransferEvidenceJudgeOutput,
  type TransferEvidenceJudge,
  type TransferJudgeShadowCandidate,
  type TransferJudgeShadowComparison,
  type TransferJudgeAgreementSummary,
  type TransferJudgeShadowOutcome,
  type TransferEvidenceWriteResult,
  type AnswerExposureLogRecord,
  type TransferEvidenceJobStatus,
  type TransferEvidenceJobPayload,
  type TransferEvidenceDrainResult,
} from './transfer-evidence/types';

export {
  buildTransferCriteriaByKc,
  validateTransferEvidenceProposal,
} from './transfer-evidence/validation';

export {
  runTransferJudgeA,
  runTransferShadowJudge,
  compareTransferJudgeOutputs,
} from './transfer-evidence/judge';

export {
  normalizeExposureText,
  longestCommonSubstringLength,
  deriveAnswerExposureLog,
  applyAnswerExposureCap,
  buildSemanticExposureJudgeInput,
  runSemanticExposureJudge,
  validateSemanticExposureDecisions,
  composeAnswerExposureLog,
  listAnswerExposureLogs,
  listAnswerExposureLogsForAdmin,
} from './transfer-evidence/exposure';

export {
  emitTransferEvidenceForSession,
  drainPendingTransferEvidenceJobs,
  startTransferEvidenceQueueWorker,
} from './transfer-evidence/queue';
