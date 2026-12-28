/**
 * 教学检查点薄 Barrel：维持原有 `./teaching-checkpoint` 导入路径不变，
 * 实际实现已拆分为零环依赖的 4 个子模块：
 * - `./teaching-checkpoint/types`（类型与内部数组/对象收窄工具）
 * - `./teaching-checkpoint/lifecycle`（出题闸门、冷却、形状归一、待答读取、复问/复述检测、历史摘要）
 * - `./teaching-checkpoint/judge`（代码判分、rubric/决策模型复核、判分上下文、仲裁聚合）
 * - `./teaching-checkpoint/projection`（答案键剥离、消息客户端投影、状态继承）
 */

export type {
  TeachingCheckpoint,
  CheckpointSubmitPayload,
  CheckpointSubmitResult,
  CheckpointDedupeCandidate,
  CheckpointRecallCandidate,
  CheckpointCodeJudgement,
  CheckpointCodeArbitration,
  JudgeContext,
} from './teaching-checkpoint/types';

export {
  shouldEmitCheckpoint,
  CHECKPOINT_RETRY_COOLDOWN_ASSISTANT_TURNS,
  isCheckpointRetryCoolingDown,
  hasOnlyAlreadyFailedGaps,
  normalizeCheckpointShape,
  getPendingCheckpoint,
  normalizeCheckpointWithTelemetry,
  resolveCheckpointConsumption,
  isDuplicateCheckpointQuestion,
  isCheckpointAnswerAlreadyGiven,
  summarizeCheckpointHistory,
  findUnfurnishedChoiceQuestion,
} from './teaching-checkpoint/lifecycle';

export {
  isCheckpointVerdictTrustedForReplyGate,
  buildCheckpointCodeArbitration,
  judgeCheckpointAnswer,
  judgeShortAnswerByRubricModel,
  judgeShortAnswerByDecisionModel,
  resolveCheckpointJudgement,
  buildJudgeContext,
} from './teaching-checkpoint/judge';

export {
  projectMessagesForClient,
  checkpointForMessageResult,
  inheritTeachingState,
  stripCheckpointAnswerKeys,
} from './teaching-checkpoint/projection';

export * from './teaching-checkpoint.evidence';
