import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID as uuidv4 } from 'crypto';
import { logger } from '../../../utils/logger';
import prisma from '../../../config/database';
import { withTransaction } from '../../../utils/with-transaction';
import { type GoalPathRequest } from '../../../coordinators/path.coordinator';
import aiTeachingOrchestrator from '../../../services/ai-teaching/AITeachingCoordinator';
import { executeSkill, virtualLearnerGoalDialogueSimulatorDefinition } from '../../../skills';
import { type FrictionBudget } from '../../../skills/virtual-learner-shared';
import {
} from '../../../modules/virtual-lab/story-demand';
import { safeJsonParse } from '../../../utils/safe-json';
import { asErrorLike } from '../../../modules/virtual-lab/vlab-types';
import { resolveSessionBudget } from '../../../modules/virtual-lab/session-budget';
import { boundSimulationLog } from '../../../services/platform/simulation-log-buffer';
import {
  appendSessionLogs,
  loadSessionLogs,
  replaceSessionLogs
} from '../../../services/platform/virtual-session-log-store';
import type { LeaseClientLike } from '../../../modules/virtual-lab/vlab-types';
import type {
  SimulationMilestone,
  StageResults,
  StuckClosureAttributionRecord,
  VirtualSessionWithProfile
} from '../../../modules/virtual-lab/vlab-types';
import type { 
  SimulationContext,
  SimulationStepResult,
  SimulationLogEntry,
  VirtualLearnerProfile,
  VirtualLearnerProfileData,
  LearnerLatentState,
  AssistedLeaseContext,
  SimulationOrchestratorInput,
  AutoLoopOptions,
  RunFullOptions,
  ConversationHistoryItem
} from './simulation.types';
import {
  COORDINATOR_ID,
  ASSISTED_SESSION_LEASE_MS,
  ASSISTED_SESSION_LEASE_RENEW_MS,
  LEARN_UPSTREAM_RETRY_ATTEMPTS,
  LEARN_UPSTREAM_RETRY_DELAY_MS,
  WORK_SETTLE_TIMEOUT_MS
} from './simulation.constants';
import {
  buildProgressAfterTaskCompletion,
  isRetryableLearnUpstreamError,
  isAbortLikeLearnError,
  isRequestAborted,
  isTeachingSessionStaleError,
  isTerminalTeachingSessionConflictError,
  attachStaleRetryContext,
  boundTaskCompletionError,
  parseStageResultsPayload,
  buildGoalVisibleContext,
  buildLessonOpeningHistory
} from './simulation.helpers';
import {
  detectStaleRunningSession,
  renewSessionLease,
  acquireSessionLease,
  releaseSessionLease
} from './simulation.lease';
import { buildAssistedLearnerMemory } from './simulation.memory';
import {
  waitForPathReady as pathPhaseWaitForPathReady,
  buildGoalPathRequest as pathPhaseBuildGoalPathRequest,
  advanceToPathGeneration as pathPhaseAdvanceToPathGeneration,
  retryPathGeneration as pathPhaseRetryPathGeneration,
  reviewPathProposal as pathPhaseReviewPathProposal,
  acceptPathReview as pathPhaseAcceptPathReview,
  replanPathFromReview as pathPhaseReplanPathFromReview,
  resolvePathReview as pathPhaseResolvePathReview,
} from './simulation.path-phase';
import {
  startLearningPhase as learnPhaseStartLearningPhase,
  finalizePathCompletion as learnPhaseFinalizePathCompletion,
  executeLearningStep as learnPhaseExecuteLearningStep,
  executeAutoLearning as learnPhaseExecuteAutoLearning,
  emergencyStopLearning as learnPhaseEmergencyStopLearning,
  requestStopLearning as learnPhaseRequestStopLearning,
  restartPathPhase as learnPhaseRestartPathPhase,
  restartLearningPhase as learnPhaseRestartLearningPhase,
  findFirstRunnableTaskId as learnPhaseFindFirstRunnableTaskId,
  generateWrapupForSession as learnPhaseGenerateWrapupForSession,
} from './simulation.learn-phase';
import { isTeachingTurnHiccupError } from './simulation.learn-phase';
import { appendStuckAttributionEntry } from './simulation.learn.steps';
import {
  completeCheckpointedSimulationTask as execPhaseCompleteCheckpointedSimulationTask,
  executeSingleStep as execPhaseExecuteSingleStep,
  executeAutoLoop as execPhaseExecuteAutoLoop,
  executeFullSession as execPhaseExecuteFullSession,
} from './simulation.execution';

type ProcessTeachingTurnResult = Awaited<ReturnType<typeof aiTeachingOrchestrator.processStudentMessage>>;
type CheckpointSubmitOutcome = Awaited<ReturnType<typeof aiTeachingOrchestrator.submitCheckpoint>>;

export interface PendingTeachingCheckpoint {
  id: string;
  type?: 'single_choice' | 'multi_choice' | 'short_answer' | string;
  question?: string;
  options?: Array<{ id: string; text: string }>;
  allowSkip?: boolean;
  [key: string]: unknown;
}

/** 模拟器返回的检查点作答草案。 */
export interface SimulatorCheckpointAnswer {
  selectedOptionIds?: string[];
  answerText?: string;
  confidence?: number;
}

/** 提交检查点的载荷（与 CheckpointSubmitPayload 的字段一致）。 */
export interface CheckpointSubmitPayloadLike {
  selectedOptionIds?: string[];
  answerText?: string;
}

export type CheckpointSubmitDecision =
  | { kind: 'submit'; checkpointId: string; payload: CheckpointSubmitPayloadLike }
  | { kind: 'process-message' };

/**
 * 纯决策：本轮该「提交检查点」还是「走普通聊天回合」。
 *
 * 仅当同时满足「存在待答检查点」且「模拟器给出可用作答」时才提交；否则一律走原路径，
 * 保证无检查点时的行为与改动前一致。作答归一化对齐 `submitCheckpoint` 的校验：
 * - 选择题：只保留题目里真实存在的选项 id（非法 id 丢弃）；单选只取一个；
 * - 简答题：只认 `answerText`（选择题答案键对简答无效）；
 * - 无有效载荷（空选项/空文本）→ 退回聊天，避免提交必然失败的 payload。
 */
export function resolveCheckpointSubmitAction(params: {
  pendingCheckpoint?: PendingTeachingCheckpoint | null;
  checkpointAnswer?: SimulatorCheckpointAnswer | null;
}): CheckpointSubmitDecision {
  const checkpoint = params.pendingCheckpoint;
  const answer = params.checkpointAnswer;
  if (!checkpoint || typeof checkpoint.id !== 'string' || checkpoint.id.length === 0) {
    return { kind: 'process-message' };
  }
  if (!answer || typeof answer !== 'object') {
    return { kind: 'process-message' };
  }

  const answerText = typeof answer.answerText === 'string' && answer.answerText.trim().length > 0
    ? answer.answerText.trim()
    : undefined;

  if (checkpoint.type === 'short_answer') {
    return answerText
      ? { kind: 'submit', checkpointId: checkpoint.id, payload: { answerText } }
      : { kind: 'process-message' };
  }

  const optionIds = new Set(
    (Array.isArray(checkpoint.options) ? checkpoint.options : [])
      .map((option) => option?.id)
      .filter((id): id is string => typeof id === 'string')
  );
  const validSelected = (Array.isArray(answer.selectedOptionIds) ? answer.selectedOptionIds : [])
    .filter((id): id is string => typeof id === 'string' && id.length > 0 && (optionIds.size === 0 || optionIds.has(id)));
  const selectedOptionIds = checkpoint.type === 'single_choice' ? validSelected.slice(0, 1) : validSelected;

  if (selectedOptionIds.length > 0) {
    return { kind: 'submit', checkpointId: checkpoint.id, payload: { selectedOptionIds } };
  }
  if (answerText) {
    return { kind: 'submit', checkpointId: checkpoint.id, payload: { answerText } };
  }
  return { kind: 'process-message' };
}

/**
 * 教学回合结果的归一化形状：普通聊天回合与检查点提交回合共用同一套字段读取，
 * 避免调用方为两条路径各写一份日志/收束逻辑。
 */
export interface NormalizedPromptDebug {
  learnDebug?: {
    output?: {
      stageDecision?: { stage?: string | null };
    };
  };
  checkpoint?: { passed: boolean; hint: string | null };
  [key: string]: unknown;
}

export interface NormalizedTeachingTurn {
  aiResponse: string;
  /**
   * 本轮写入学习者可见历史的用户消息。普通聊天 = 模拟器原话；检查点提交 = 与实际提交
   * payload 对齐的作答（外部审计 P0-4：旧实现把模拟器 reply 写进历史，老师收到的却是
   * checkpointAnswer，两条轨道的作答可能不一致）。
   */
  learnerVisibleMessage?: string;
  /** 本轮教师配图（#123）：随学习者可见上下文回流，模拟学习者"看得见"课堂配图 */
  images?: Array<{ url: string; caption?: string | null }>;
  /**
   * 本轮课堂结构图（Mermaid）与位置线/白板图（2026-11-11 外部评审隐患 3）：
   * 虚拟学习者看不到前端渲染，必须随消息带回模拟会话，由 learn-phase 文本化后进
   * visibleContext；否则教师按「图文互锁」说「看图」时学员会回「图在哪」。
   */
  diagrams?: Array<{ engine: string; code: string; caption: string | null }>;
  figures?: unknown[];
  /** 任务级持久白板的学生可见面（本轮未重发 figure 时也在屏幕上） */
  board?: unknown;
  /** 课堂里学生能看到的契约/报告/终检/阶段/支线/补充材料/同伴策略 */
  lessonContract?: unknown;
  lessonReport?: unknown;
  exitTicket?: unknown;
  branch?: unknown;
  lessonPhase?: unknown;
  supplementaryMaterial?: unknown;
  peerStrategy?: string | null;
  advisory?: unknown;
  revision: number;
  knowledgePoints: Array<Record<string, unknown>>;
  isCompletion: boolean;
  /** 结构化收束卡（2026-12-10）：虚拟学习者据此判断“面板符不符合我的需要” */
  closureProposal?: import('../../../services/ai-teaching/teaching-closure-proposal').TeachingClosureProposal | null;
  autoEnded: boolean;
  cognitiveLevel: unknown;
  knowledgePoint: unknown;
  strategies: string[];
  peerTriggered: boolean;
  peerMessage: unknown;
  currentState: unknown;
  promptDebug: unknown;
  /** 供 computeClosureDecision 使用的教师侧信号（字段与 processStudentMessage 结果一致）。 */
  closureSignal: {
    isCompletion: boolean;
    autoEnded: boolean;
    promptDebug?: NormalizedPromptDebug;
  };
}

/** runTeachingTurn 及其步骤级重试包装共用的入参。 */
export interface RunTeachingTurnParams {
  sessionId: string;
  /** 会话归属用户（#153：revision 过期时按此现读课堂当前 revision） */
  userId: string;
  teachingSessionId: string;
  learnerMessage: string;
  teachingRevision: number | undefined;
  pendingCheckpoint: PendingTeachingCheckpoint | null;
  checkpointAnswer: SimulatorCheckpointAnswer | null;
}

/** 普通聊天回合 → 归一化结果（字段与改动前逐字一致）。 */
export function normalizeProcessTeachingTurn(result: ProcessTeachingTurnResult): NormalizedTeachingTurn {
  return {
    aiResponse: result.aiResponse || '',
    ...(Array.isArray(result.images) && result.images.length > 0
      ? { images: result.images.map((image) => ({ url: image.url, caption: image.caption ?? null })) }
      : {}),
    // 课堂结构图/白板图随回合结果透传（此前只透传 images，学习者在模拟链路里"看不见图"）
    ...(Array.isArray(result.diagrams) && result.diagrams.length > 0
      ? { diagrams: result.diagrams.map((diagram) => ({ engine: diagram.engine, code: diagram.code, caption: diagram.caption ?? null })) }
      : {}),
    ...(Array.isArray(result.figures) && result.figures.length > 0
      ? { figures: result.figures }
      : {}),
    // 持久白板与课堂可见状态（2026-11-30）：assisted 学习者也要看到「屏幕上一直有的东西」
    ...(result.board ? { board: result.board } : {}),
    ...(result.lessonContract ? { lessonContract: result.lessonContract } : {}),
    ...(result.lessonReport ? { lessonReport: result.lessonReport } : {}),
    ...(result.exitTicket ? { exitTicket: result.exitTicket } : {}),
    ...(result.branch ? { branch: result.branch } : {}),
    ...(result.lessonPhase ? { lessonPhase: result.lessonPhase } : {}),
    ...(result.supplementaryMaterial ? { supplementaryMaterial: result.supplementaryMaterial } : {}),
    ...(result.peerStrategy ? { peerStrategy: result.peerStrategy } : {}),
    ...(result.advisory ? { advisory: result.advisory } : {}),
    revision: result.revision,
    knowledgePoints: (result.knowledgePoints || []) as unknown as Array<Record<string, unknown>>,
    isCompletion: result.isCompletion,
    closureProposal: result.closureProposal ?? null,
    autoEnded: result.autoEnded || false,
    cognitiveLevel: result.analysis?.cognitiveLevel,
    knowledgePoint: result.knowledgePoint || null,
    strategies: result.strategies || [],
    peerTriggered: result.peerTriggered || false,
    peerMessage: result.peerMessage || null,
    currentState: result.currentState || null,
    promptDebug: result.promptDebug || null,
    closureSignal: {
      isCompletion: result.isCompletion,
      autoEnded: result.autoEnded || false,
      promptDebug: result.promptDebug as NormalizedPromptDebug | undefined,
    }
  };
}

/**
 * 把检查点提交 payload 反写成学习者可见的一句作答，作为写入 conversationHistory 的用户消息。
 * 优先沿用模拟器原话（如果它已经提到所选选项/答案文本），否则用提交 payload 生成，
 * 保证「历史里写的」= 「老师实际批改的」。
 */
export function buildCheckpointLearnerVisibleMessage(
  checkpoint: PendingTeachingCheckpoint | null,
  payload: CheckpointSubmitPayloadLike | null,
  simulatorReply: string
): string {
  const selected = Array.isArray(payload?.selectedOptionIds) ? payload!.selectedOptionIds! : [];
  const labels = selected.map((id) => {
    const option = (checkpoint?.options || []).find((item) => item.id === id);
    return option ? `${id}. ${option.text}` : id;
  });
  const answerText = typeof payload?.answerText === 'string' ? payload.answerText.trim() : '';
  const canonical = labels.length
    ? `我的答案：${labels.join('、')}`
    : answerText
      ? `我的答案：${answerText}`
      : '';
  if (!canonical) return simulatorReply;
  const reply = String(simulatorReply || '').trim();
  if (!reply) return canonical;
  const mentionsSelection = labels.some((label) => reply.includes(label))
    || selected.some((id) => new RegExp(`(^|[^A-Za-z0-9])${id}([^A-Za-z0-9]|$)`).test(reply))
    || (answerText.length >= 2 && reply.includes(answerText));
  return mentionsSelection ? reply : canonical;
}

/**
 * 检查点提交结果 → 归一化结果。
 *
 * `CheckpointSubmitResult` 只暴露 `{ passed, feedback, hint, revision }`，
 * 没有聊天回合的 `isCompletion` / `autoEnded` / `analysis` 等字段（内部教学回合的这些信号
 * 未透出）。这里如实降为「未收束」并只带代码裁决诊断，绝不伪造教师收束信号——
 * 宁可不在本回合结束 task，也不让检查点提交误触发收束。
 */
export function normalizeCheckpointSubmitTurn(
  result: CheckpointSubmitOutcome,
  context?: {
    checkpoint?: PendingTeachingCheckpoint | null;
    payload?: CheckpointSubmitPayloadLike | null;
    simulatorReply?: string | null;
  }
): NormalizedTeachingTurn {
  const feedback = [result.feedback || '', result.hint ? `提示：${result.hint}` : ''].filter(Boolean).join('\n')
  return {
    aiResponse: feedback,
    learnerVisibleMessage: buildCheckpointLearnerVisibleMessage(
      context?.checkpoint || null,
      context?.payload || null,
      context?.simulatorReply || ''
    ),
    revision: result.revision,
    // 提交回合同样是完整课堂回合（2026-11-30）：新题、看板、契约、终检、白板都可能更新
    ...(Array.isArray(result.knowledgePoints)
      ? { knowledgePoints: result.knowledgePoints as unknown as Array<Record<string, unknown>> }
      : { knowledgePoints: [] }),
    ...(result.images?.length
      ? { images: result.images.map((image) => ({ url: image.url, caption: image.caption ?? null })) }
      : {}),
    ...(result.diagrams?.length
      ? { diagrams: result.diagrams.map((diagram) => ({ engine: diagram.engine, code: diagram.code, caption: diagram.caption ?? null })) }
      : {}),
    ...(result.figures?.length ? { figures: result.figures } : {}),
    ...(result.lessonContract ? { lessonContract: result.lessonContract } : {}),
    ...(result.lessonReport ? { lessonReport: result.lessonReport } : {}),
    ...(result.exitTicket ? { exitTicket: result.exitTicket } : {}),
    ...(result.branch ? { branch: result.branch } : {}),
    ...(result.lessonPhase ? { lessonPhase: result.lessonPhase } : {}),
    ...(result.peerStrategy ? { peerStrategy: result.peerStrategy } : {}),
    isCompletion: result.isCompletion === true,
    closureProposal: result.closureProposal ?? null,
    autoEnded: false,
    cognitiveLevel: undefined,
    knowledgePoint: null,
    strategies: [],
    peerTriggered: result.peerTriggered === true,
    peerMessage: result.peerMessage ?? null,
    currentState: null,
    promptDebug: {
      checkpoint: {
        passed: result.passed === true,
        hint: result.hint || null,
      }
    },
    closureSignal: {
      isCompletion: result.isCompletion === true,
      autoEnded: false,
      promptDebug: {
        checkpoint: {
          passed: result.passed === true,
          hint: result.hint || null,
        }
      }
    }
  };
}

