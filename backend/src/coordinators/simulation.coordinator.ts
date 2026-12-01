/**
 * Simulation Orchestrator - 模拟流程协调器
 * 
 * 负责协调虚拟用户模拟的完整流程：
 * - Goal对话阶段：VirtualLearnerSimulationAgent ↔ GoalConversationService
 * - Path生成阶段：调用PathOrchestrator
 * - Learning阶段：调用AITeachingService
 */

import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID as uuidv4 } from 'crypto';
import { logger } from '../utils/logger';
import prisma from '../config/database';
import { withTransaction } from '../utils/with-transaction';
import { type GoalPathRequest } from './path.coordinator';
import aiTeachingOrchestrator from '../services/ai-teaching/AITeachingCoordinator';
import { executeSkill, virtualLearnerGoalDialogueSimulatorDefinition } from '../skills';
import { type FrictionBudget } from '../skills/virtual-learner-shared';
import {
} from '../virtual-lab/story-demand';
import { safeJsonParse } from '../utils/safe-json';
import { asErrorLike } from '../virtual-lab/vlab-types';
import { resolveSessionBudget } from '../virtual-lab/session-budget';
import { boundSimulationLog } from '../services/virtual-lab/simulation-log-buffer';
import {
  appendSessionLogs,
  loadSessionLogs,
  replaceSessionLogs
} from '../services/virtual-lab/virtual-session-log-store';
import { simulatedNowOr } from '../services/virtual-lab/simulation-clock-context';
import type { LeaseClientLike } from '../virtual-lab/vlab-types';
import type {
  SimulationMilestone,
  StageResults,
  StuckClosureAttributionRecord,
  VirtualSessionWithProfile
} from '../virtual-lab/vlab-types';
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
export {
  VirtualSessionLeaseBusyError,
  VirtualSessionLeaseLostError,
  VirtualSessionDatabaseBusyError
} from './simulation.errors';
export type {
  SimulationOrchestratorInput,
  AutoLoopOptions,
  RunFullOptions,
  AssistedLeaseContext
} from './simulation.types';

/** Path 评审护栏（MAX_PATH_REPLANS / shouldForceAcceptPathReview）已迁至 simulation.path-phase，此处 re-export 维持既有 import 路径 */
export { shouldForceAcceptPathReview } from './simulation.path-phase';

/**
 * 教学回合「模型抖动」的步骤级兜底重试参数（新发现问题 #3）。
 *
 * 背景：`TEACHING_TURN_REPLY_MISSING` 之类结构化校验失败在 prompt 级已重试 2 次
 * （见 skills/teaching-turn 的 retryStrategy），失败后抛出的错误**不匹配**
 * `isRetryableLearnUpstreamError` 的正则，于是 `retryLearnUpstream` 一次即抛 →
 * 整个助手会话被标记 `failed`（终局，需人工续跑）。实测约 1/3 跑数受影响。
 *
 * 处置：在步骤层再做至多 2 次短退避重试；仍失败则**暂停本回合（不终局）**，
 * 保留同一 task 供下一次 `advance-day runTasks` 重试。
 */
const TEACHING_TURN_STEP_RETRY_ATTEMPTS = 2;
const TEACHING_TURN_STEP_RETRY_DELAY_MS = 1500;

export { isTeachingTurnHiccupError } from './simulation.learn-phase';

/**
 * 教学检查点消费（assisted 链路）——纯函数决策 + 结果归一化。
 *
 * 背景：`executeLearningStep`（`POST /advance-day` 的 `runTasks:true` 路径）此前只把学习者的
 * 聊天回复交给 `processStudentMessage`，**从不读取** `getSessionDetail` 暴露的
 * `pendingCheckpoint`、也从不调用 `submitCheckpoint`。结果：一旦教学系统出题，
 * 待答检查点永远挂着，`learner_evidence(type='checkpoint:result')`（成功带传感器的输入）
 * 一条也不会写。黑盒链路已用 `buildCheckpointAction` 做对了（见 virtual-lab/blackbox-*），
 * 这里按同思路抽出纯函数，便于单测覆盖 assisted 路径。
 */

type ProcessTeachingTurnResult = Awaited<ReturnType<typeof aiTeachingOrchestrator.processStudentMessage>>;
type CheckpointSubmitOutcome = Awaited<ReturnType<typeof aiTeachingOrchestrator.submitCheckpoint>>;

/** getSessionDetail 返回的待答检查点（答案键已被教学协调器剥离）。 */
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
  board?: Record<string, any> | null;
  /** 课堂里学生能看到的契约/报告/终检/阶段/支线/补充材料/同伴策略 */
  lessonContract?: Record<string, any> | null;
  lessonReport?: Record<string, any> | null;
  exitTicket?: Record<string, any> | null;
  branch?: Record<string, any> | null;
  lessonPhase?: Record<string, any> | null;
  supplementaryMaterial?: Record<string, any> | null;
  peerStrategy?: string | null;
  advisory?: Record<string, any> | null;
  revision: number;
  knowledgePoints: any[];
  isCompletion: boolean;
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
    promptDebug?: any;
  };
}

/** runTeachingTurn 及其步骤级重试包装共用的入参。 */
interface RunTeachingTurnParams {
  sessionId: string;
  /** 会话归属用户（#153：revision 过期时按此现读课堂当前 revision） */
  userId: string;
  teachingSessionId: string;
  learnerMessage: string;
  teachingRevision: number | undefined;
  pendingCheckpoint: PendingTeachingCheckpoint | null;
  checkpointAnswer: SimulatorCheckpointAnswer | null;
  /** #85 双臂协议 A 臂：关闭失败检查点概念的后续肯定语护栏（缺省开启） */
  failedConceptFollowupGuard?: boolean;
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
    knowledgePoints: result.knowledgePoints || [],
    isCompletion: result.isCompletion,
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
      promptDebug: result.promptDebug,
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
    ...(Array.isArray(result.knowledgePoints) ? { knowledgePoints: result.knowledgePoints } : { knowledgePoints: [] }),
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

class SimulationOrchestrator {  readonly id = COORDINATOR_ID;
  private readonly sessionLocks = new Map<string, Promise<void>>();
  private readonly sessionLeaseContext = new AsyncLocalStorage<AssistedLeaseContext>();

  async runLeasedExclusive<T>(
    sessionId: string,
    work: (assertLeaseOwned: (leaseClient?: LeaseClientLike) => Promise<void>) => Promise<T>,
    options: { skipFinalLeaseCheck?: boolean } = {}
  ): Promise<T> {
    const previous = this.sessionLocks.get(sessionId) || Promise.resolve();
    let releaseQueue!: () => void;
    const current = new Promise<void>(resolve => { releaseQueue = resolve; });
    const queued = previous.then(() => current);
    this.sessionLocks.set(sessionId, queued);

    await previous;
    const ownerId = `assisted_${uuidv4()}`;
    let acquiredExpiresAt: Date;
    try {
      acquiredExpiresAt = await acquireSessionLease(sessionId, ownerId);
    } catch (error) {
      releaseQueue();
      if (this.sessionLocks.get(sessionId) === queued) this.sessionLocks.delete(sessionId);
      throw error;
    }
    await detectStaleRunningSession(sessionId);

    let rejectLeaseFailure!: (error: unknown) => void;
    const leaseFailurePromise = new Promise<never>((_, reject) => {
      rejectLeaseFailure = reject;
    });
    const context = {
      sessionId,
      ownerId,
      expiresAt: acquiredExpiresAt.getTime(),
      renewal: Promise.resolve(),
      failureError: null,
      assertLeaseOwned: async () => undefined
    } as AssistedLeaseContext;
    const markLeaseFailure = (error: unknown) => {
      if (context.failureError) return;
      context.failureError = error;
      logger.warn('[simulation-coordinator] 模拟会话执行租约续期失败', {
        sessionId,
        ownerId,
        error: error instanceof Error ? error.message : String(error)
      });
      rejectLeaseFailure(error);
    };
    context.assertLeaseOwned = async (leaseClient = prisma) => {
      try {
        await this.renewAssistedLease(context, leaseClient);
      } catch (error) {
        markLeaseFailure(error);
        throw error;
      }
    };
    const renewalTimer = setInterval(() => {
      if (context.failureError) return;
      void context.assertLeaseOwned().catch(() => undefined);
    }, ASSISTED_SESSION_LEASE_RENEW_MS);
    renewalTimer.unref();

    const workPromise = Promise.resolve().then(() => this.sessionLeaseContext.run(
      context,
      () => work(context.assertLeaseOwned)
    ));
    let workDone = false;
    const workSettled = workPromise.then(() => undefined, () => undefined);
    void workSettled.then(() => { workDone = true; });

    let result!: T;
    let primaryError: unknown;
    let failed = false;
    try {
      result = await Promise.race([workPromise, leaseFailurePromise]);
      if (!options.skipFinalLeaseCheck) await context.assertLeaseOwned();
    } catch (error) {
      failed = true;
      primaryError = error;
    }

    clearInterval(renewalTimer);
    const cleanupPromise = (async () => {
      try {
        await context.renewal;
      } catch {
        // 续租错误已经作为主结果处理，清理仍需继续释放 owner-scoped lease。
      }
      let forceReleaseTimer: NodeJS.Timeout | undefined;
      const forceReleaseDeadline = new Promise<void>(resolve => {
        forceReleaseTimer = setTimeout(() => {
          logger.warn('[simulation-coordinator] 保护工作超过时限仍未收尾，强制放行会话队列', {
            sessionId,
            ownerId,
            timeoutMs: WORK_SETTLE_TIMEOUT_MS
          });
          resolve();
        }, WORK_SETTLE_TIMEOUT_MS);
      });
      forceReleaseTimer?.unref();
      await Promise.race([workSettled, forceReleaseDeadline]);
      if (forceReleaseTimer) clearTimeout(forceReleaseTimer);
      await releaseSessionLease(sessionId, ownerId);
    })()
      .finally(() => {
        releaseQueue();
        if (this.sessionLocks.get(sessionId) === queued) this.sessionLocks.delete(sessionId);
      });

    const logCleanupError = (cleanupError: unknown) => {
      logger.error('[simulation-coordinator] 保护工作清理失败', {
        sessionId,
        ownerId,
        error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
      });
    };

    if (failed) {
      if (primaryError === context.failureError && !workDone) {
        void cleanupPromise.catch(logCleanupError);
      } else {
        await cleanupPromise.catch(logCleanupError);
      }
      throw primaryError;
    }

    await cleanupPromise;
    return result;
  }

  // 测试直接调用入口：保持与原实例方法同名，委托给抽离后的模块函数
  private async renewSessionLease(
    sessionId: string,
    ownerId: string,
    knownExpiresAt = Date.now() + ASSISTED_SESSION_LEASE_MS,
    leaseClient: LeaseClientLike = prisma
  ) {
    return renewSessionLease(sessionId, ownerId, knownExpiresAt, leaseClient);
  }

  private async renewAssistedLease(context: AssistedLeaseContext, leaseClient: LeaseClientLike = prisma) {
    const renewal = context.renewal.then(async () => {
      if (context.failureError) throw context.failureError;
      const expiresAt = await renewSessionLease(
        context.sessionId,
        context.ownerId,
        context.expiresAt,
        leaseClient
      );
      context.expiresAt = expiresAt.getTime();
    });
    context.renewal = renewal;
    await renewal;
  }

  async assertCurrentSessionLeaseOwned(sessionId: string) {
    const context = this.sessionLeaseContext.getStore();
    if (context?.sessionId === sessionId) await context.assertLeaseOwned();
  }

  async retryLearnUpstream<T>(sessionId: string, operation: string, execute: () => Promise<T>): Promise<T> {
    // 预算来源：故事级覆盖（storyContext.budget）优先，否则角色级（profile.simulationBudget）。
    // 语义：maxRetriesPerStep = 单次上游调用的重试次数；costCeiling = 单会话累计 AI 调用
    // 上限（防无限跑的成本护栏，含重试）；两者任一耗尽即终止。解析统一走 resolveSessionBudget。
    let maxRetries = LEARN_UPSTREAM_RETRY_ATTEMPTS;
    let maxTotalCalls: number | null = null;
    try {
      const session = await this.getVirtualSession(sessionId);
      const profileData = safeJsonParse<VirtualLearnerProfileData>(session.virtual_learner_profiles.profile, {});
      const stageResults = parseStageResultsPayload(session.stageResults);
      const budget = resolveSessionBudget({ stageResults, profileData });
      maxRetries = budget.maxRetriesPerStep;
      maxTotalCalls = budget.costCeiling;
    } catch {
      // 会话尚不可用或 profile 无预算配置：沿用默认值
    }
    let lastError: unknown;
    let attempts = 0;
    for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
      attempts = attempt;
      // 请求级取消（客户端断开 / 上层 abort）：不再发起或重试上游调用，避免白烧预算。
      // 自动驾驶路径的 runWithContext 已剥离 abortSignal，故这里对其无影响。
      if (isRequestAborted()) {
        const err = new Error('request_aborted：请求已取消，停止 Learn 上游调用');
        (err as Error & { code?: string }).code = 'REQUEST_ABORTED';
        throw err;
      }
      // 总 AI 调用护栏：每次实际执行前检查累计值（含本次），超限即终止
      if (maxTotalCalls !== null) {
        const consumed = await this.readAiCallCount(sessionId);
        if (consumed + 1 > maxTotalCalls) {
          const err = new Error(`retry_budget_exhausted：本会话累计 AI 调用已达上限（${maxTotalCalls}），已终止。可调高预算后重试续传。`);
          (err as Error & { code?: string }).code = 'RETRY_BUDGET_EXHAUSTED';
          throw err;
        }
      }
      try {
        await this.assertCurrentSessionLeaseOwned(sessionId);
        const result = await execute();
        // 成功也计入一次 AI 调用（重试次数 + 最终成功那次）
        await this.consumeAiCall(sessionId, attempts);
        return result;
      } catch (error: unknown) {
        lastError = error;
        if (!isRetryableLearnUpstreamError(error) || attempt === maxRetries) break;
        // 失败后若已取消，不再等待/重试
        if (isRequestAborted()) break;
        logger.warn('[simulation-coordinator] Learn 上游调用失败，准备重试', {
          sessionId,
          operation,
          attempt,
          maxRetries,
          error: asErrorLike(error).message || String(error)
        });
        await new Promise(resolve => setTimeout(resolve, LEARN_UPSTREAM_RETRY_DELAY_MS * attempt));
      }
    }
    // 重试耗尽：也计入消耗（失败的重试调用）
    if (maxTotalCalls !== null) {
      await this.consumeAiCall(sessionId, attempts).catch(() => undefined);
    }
    throw lastError;
  }

  /** 读取该会话累计 AI 调用次数（stageResults.runtimeStats.aiCalls） */
  private async readAiCallCount(sessionId: string): Promise<number> {
    try {
      const session = await this.getVirtualSession(sessionId);
      const stageResults = parseStageResultsPayload(session.stageResults);
      return Number((stageResults.runtimeStats as Record<string, unknown> | undefined)?.aiCalls) || 0;
    } catch {
      return 0;
    }
  }

  /** 原子累计该会话 AI 调用次数（并发安全：事务内读-改-写） */
  private async consumeAiCall(sessionId: string, count: number): Promise<void> {
    if (!Number.isFinite(count) || count < 1) return;
    try {
      await withTransaction(async (tx) => {
        const session = await tx.virtual_sessions.findUnique({
          where: { id: sessionId },
          select: { stageResults: true }
        });
        if (!session) return;
        const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});
        const stats = (stageResults.runtimeStats || {}) as Record<string, unknown>;
        const prev = Number(stats.aiCalls) || 0;
        stageResults.runtimeStats = { ...stats, aiCalls: prev + count };
        await tx.virtual_sessions.update({
          where: { id: sessionId },
          data: { stageResults: JSON.stringify(stageResults) }
        });
      });
    } catch (error) {
      // 计数失败不阻断主流程（护栏是尽力而为，宁可少计一次也不让学习卡死）
      logger.warn('[simulation-coordinator] 累计 AI 调用计数失败', { sessionId, error: String(error) });
    }
  }

  /**
   * 同一虚拟会话可以跨多个 Path task。完成当前 task 后，立即为下一 task 建立新课堂，
   * 不让已完成 taskRuntime 阻塞后续 executeLearningStep。
   */
  async transitionToNextLearningTask(
    sessionId: string,
    session: VirtualSessionWithProfile,
    learningState: Record<string, unknown>,
    completedTaskRuntime: Record<string, unknown>,
    nextProgress: ReturnType<typeof buildProgressAfterTaskCompletion>,
    milestones: SimulationMilestone[],
    logs: SimulationLogEntry[]
  ): Promise<{ learningState: Record<string, unknown>; nextTaskStarted: boolean }> {
    if (nextProgress.isPathCompleted || !nextProgress.currentTask) {
      return { learningState, nextTaskStarted: false };
    }

    await this.assertCurrentSessionLeaseOwned(sessionId);
    const nextTeachingSession = await this.retryLearnUpstream(
      sessionId,
      'start-next-learning-task',
      () => aiTeachingOrchestrator.startSession({
        userId: session.userId,
        taskId: nextProgress.currentTask.id
      })
    );
    const now = simulatedNowOr().toISOString();
    const teachingSessionHistory = [
      ...(Array.isArray(learningState.teachingSessionHistory) ? learningState.teachingSessionHistory : []),
      {
        teachingSessionId: completedTaskRuntime.teachingSessionId || null,
        taskId: completedTaskRuntime.taskId || null,
        taskTitle: completedTaskRuntime.taskTitle || null,
        status: 'completed',
        completedAt: completedTaskRuntime.completedAt || now
      }
    ];
    const nextLearningState = {
      ...learningState,
      ...nextProgress.progress,
      teachingSessionId: nextTeachingSession.sessionId,
      teachingRevision: nextTeachingSession.revision,
      // 新 task = 新课堂：上一课的可见对话、学习者主观状态与收束判决不得跨课继承。
      // 旧实现只做浅拷贝，conversationHistory 原样带入 → 学习者在新课开场就"记得"
      // 上一课的操作细节与收束状态（外部审计 P0-1）。开场白此前只写日志、从不进入
      // 可见历史，学习者第一轮看不到老师开场。
      conversationHistory: buildLessonOpeningHistory(nextTeachingSession.welcomeMessage),
      learnerState: undefined,
      latestLearnerFeedback: null,
      closureDecision: null,
      closureTrace: null,
      completionDeferrals: 0,
      // 课内看板只属于上一课；新课从当前任务锚点重新建板
      lessonKnowledgePoints: undefined,
      // 降级名单同样按课隔离：跨课继承会在下一课结算时把已重新掌握的概念从画像里删掉
      lessonDowngradedConcepts: undefined,
      // 延伸段属于上一课（有界陪学）：不清掉会让新任务被误判成延伸段并挂到旧课堂结算
      extensionRuntime: undefined,
      taskRuntime: {
        status: 'active',
        taskId: nextProgress.currentTask.id,
        taskTitle: nextProgress.currentTask.title,
        teachingSessionId: nextTeachingSession.sessionId,
        teachingRevision: nextTeachingSession.revision,
        startedAt: now,
        error: null,
        updatedAt: now
      },
      teachingSessionHistory
    };

    logs.push({
      timestamp: now,
      phase: 'teaching-start',
      details: {
        output: {
          teachingSessionId: nextTeachingSession.sessionId,
          welcomeMessage: nextTeachingSession.welcomeMessage,
          currentMilestone: nextLearningState.currentMilestoneTitle,
          currentTask: nextProgress.currentTask.title,
          previousTaskId: completedTaskRuntime.taskId || null
        }
      }
    });

    return { learningState: nextLearningState as Record<string, unknown>, nextTaskStarted: true };
  }

  async resolveTeachingRevision(
    sessionId: string,
    userId: string,
    revision?: number | null
  ): Promise<number> {
    if (Number.isInteger(revision) && Number(revision) >= 0) return Number(revision);
    const detail = await aiTeachingOrchestrator.getSessionDetail(sessionId, userId);
    if (!detail || !Number.isInteger(detail.revision)) {
      throw new Error('课堂缺少有效 revision');
    }
    return detail.revision;
  }

  /**
   * 执行一个教学回合：有待答检查点且模拟器给出作答 → 提交检查点（消费 pendingCheckpoint，
   * 由教学协调器写 `learner_evidence(checkpoint:result)`）；否则走原聊天路径。
   *
   * 提交失败（revision 冲突 / 检查点已失效 / 作答非法等）→ 记警告并**回退**到
   * `processStudentMessage`，绝不阻断学习循环（与黑盒链路的兜底语义一致）。
   */
  private async runTeachingTurn(params: RunTeachingTurnParams): Promise<NormalizedTeachingTurn> {
    const action = resolveCheckpointSubmitAction({
      pendingCheckpoint: params.pendingCheckpoint,
      checkpointAnswer: params.checkpointAnswer,
    });

    if (action.kind === 'submit') {
      try {
        const submitResult = await this.retryLearnUpstream(params.sessionId, 'submit-checkpoint', () =>
          aiTeachingOrchestrator.submitCheckpoint(
            params.teachingSessionId,
            action.checkpointId,
            action.payload,
            params.teachingRevision,
            { ...(params.failedConceptFollowupGuard === false ? { failedConceptFollowupGuard: false } : {}) }
          )
        );
        return normalizeCheckpointSubmitTurn(submitResult, {
          checkpoint: params.pendingCheckpoint,
          payload: action.payload,
          simulatorReply: params.learnerMessage,
        });
      } catch (checkpointError) {
        logger.warn('[simulation-coordinator] 提交理解检查点失败，回退到普通教学回合', {
          sessionId: params.sessionId,
          teachingSessionId: params.teachingSessionId,
          checkpointId: action.checkpointId,
          error: asErrorLike(checkpointError).message || String(checkpointError),
        });
      }
    }

    const turn = await this.retryLearnUpstream(params.sessionId, 'process-teaching-turn', () =>
      aiTeachingOrchestrator.processStudentMessage(
        params.teachingSessionId,
        params.learnerMessage,
        {
          expectedRevision: params.teachingRevision,
          ...(params.failedConceptFollowupGuard === false ? { failedConceptFollowupGuard: false } : {}),
        }
      )
    );
    return normalizeProcessTeachingTurn(turn);
  }

  /**
   * 教学回合的步骤级有界重试（新发现问题 #3）。
   *
   * 仅对「模型抖动」类错误（`isTeachingTurnHiccupError`）追加至多
   * `TEACHING_TURN_STEP_RETRY_ATTEMPTS` 次短退避尝试；其余错误原样抛出，交给上层按既有
   * 语义处理（中止/预算/终局）。每次尝试仍复用 `runTeachingTurn` → `retryLearnUpstream`
   * （含单次 300s wall-clock 超时约束），不改变 prompt 级 `maxAttempts: 2`。
   *
   * 边界（**禁止伪造教师回复**）：本方法只在失败之间重试，**不**生成、**不**合成任何教师
   * `reply`。若重试全部耗尽，调用方（`executeLearningStep`）把会话降级为可续跑暂停，
   * 绝不产出兜底教师话术冒充教学。
   *
   * #153：另加一层「revision 过期」兜底——上一回合可能**已提交、只是虚拟侧状态没写回**
   * （进程在提交与 `updateTeachingStatePreservingControlFlags` 之间重启，或网关超时后的重试
   * 落在提交之后），重入用旧 `teachingRevision` 必然撞 `TEACHING_SESSION_STALE`。这里现读课堂
   * 当前 revision 后**原样重试该回合一次**（与 `simulation.execution.ts` 的 #46 收束兜底同口径），
   * 而不是把整节课打成终态 `failed`。
   *
   * 已知残留（不在本方法内消除）：被中断的那一轮已经落在教师会话、但虚拟侧
   * `conversationHistory` 没写回，两条轨道的轮次会长期差一轮。补齐它要读课堂消息增量、
   * 并决定哪条轨为准（且检查点/续讲回合的 user 消息语义不同），属产品决策，故只在此留痕，
   * 不在这里做自动对账。
   */
  async runTeachingTurnWithStepRetry(params: RunTeachingTurnParams): Promise<NormalizedTeachingTurn> {
    try {
      return await this.runTeachingTurnStepRetries(params);
    } catch (error: unknown) {
      if (!isTeachingSessionStaleError(error)) throw error;
      let freshTeachingRevision: number;
      try {
        freshTeachingRevision = await this.resolveTeachingRevision(params.teachingSessionId, params.userId);
      } catch (resolveError: unknown) {
        logger.warn('[simulation-coordinator] 教学回合 revision 过期且现读 revision 失败，交上层按非终局暂停处理', {
          sessionId: params.sessionId,
          teachingSessionId: params.teachingSessionId,
          error: asErrorLike(resolveError).message || String(resolveError),
        });
        // 保留原始 STALE：上层 isTransientUpstreamLearnError 会把它归类为可续跑暂停，而非终局 failed
        throw error;
      }
      logger.warn('[simulation-coordinator] 教学回合 revision 过期（上一回合可能已提交但状态未写回；两轨轮次可能差一轮，需对账），现读 revision 后重试一次', {
        sessionId: params.sessionId,
        teachingSessionId: params.teachingSessionId,
        staleTeachingRevision: params.teachingRevision ?? null,
        freshTeachingRevision,
        error: asErrorLike(error).message || String(error),
      });
      try {
        return await this.runTeachingTurnStepRetries({ ...params, teachingRevision: freshTeachingRevision });
      } catch (retryError: unknown) {
        // #206：重试失败的真实原因不能被原始 STALE 覆盖。终局类课堂错误（课堂状态已变 /
        // 收束被接管，见 isTerminalTeachingSessionConflictError）与「中断窗口」语义相反：
        // 覆盖成 STALE 会让上层永远归类为可续跑暂停 → 反复空转、会话不升级，真实原因只剩一条
        // warn。这里把「本次是 STALE 重试后的失败」作为附加信息挂上，主错误原样交给分类器。
        if (isTerminalTeachingSessionConflictError(retryError)) {
          attachStaleRetryContext(retryError, error);
          logger.warn('[simulation-coordinator] 教学回合 revision 过期后重试撞终局类错误，交上层分类器', {
            sessionId: params.sessionId,
            teachingSessionId: params.teachingSessionId,
            freshTeachingRevision,
            retryError: asErrorLike(retryError).message || String(retryError),
            retryErrorCode: (retryError as { code?: unknown } | null)?.code ?? null,
            staleErrorCode: 'TEACHING_SESSION_STALE',
          });
          throw retryError;
        }
        // 其余（仍 STALE / BUSY / 上游突发）：保留原始 STALE，维持 #153 的可续跑语义。
        logger.warn('[simulation-coordinator] 教学回合 revision 过期后重试仍失败，按中断窗口（可续跑）处理', {
          sessionId: params.sessionId,
          teachingSessionId: params.teachingSessionId,
          freshTeachingRevision,
          retryError: asErrorLike(retryError).message || String(retryError),
          retryErrorCode: (retryError as { code?: unknown } | null)?.code ?? null,
        });
        throw error;
      }
    }
  }

  private async runTeachingTurnStepRetries(params: RunTeachingTurnParams): Promise<NormalizedTeachingTurn> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= TEACHING_TURN_STEP_RETRY_ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        if (isRequestAborted()) break;
        logger.warn('[simulation-coordinator] 教学回合失败，步骤级额外重试（非终局）', {
          sessionId: params.sessionId,
          teachingSessionId: params.teachingSessionId,
          attempt,
          maxExtraAttempts: TEACHING_TURN_STEP_RETRY_ATTEMPTS,
          error: asErrorLike(lastError).message || String(lastError),
        });
        await new Promise(resolve => setTimeout(resolve, TEACHING_TURN_STEP_RETRY_DELAY_MS * attempt));
      }
      try {
        await this.assertCurrentSessionLeaseOwned(params.sessionId);
        return await this.runTeachingTurn(params);
      } catch (error: unknown) {
        lastError = error;
        if (!isTeachingTurnHiccupError(error) || attempt === TEACHING_TURN_STEP_RETRY_ATTEMPTS) break;
      }
    }
    throw lastError;
  }

  async getVirtualSession(sessionId: string): Promise<VirtualSessionWithProfile> {
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId },
      include: {
        virtual_learner_profiles: true
      }
    });
    
    if (!session) {
      throw new Error('模拟会话不存在');
    }
    
    return session;
  }
  
  async getGoalConversation(conversationId: string, userId: string) {
    const conversation = await prisma.goal_conversations.findFirst({
      where: { id: conversationId, userId }
    });
    
    return conversation;
  }
  
  async simulateGoalLearnerReply(params: {
    profile: VirtualLearnerProfile;
    storyContext?: SimulationContext['storyContext'];
    conversationHistory: Array<{ role: 'user' | 'assistant'; content: string; images?: ConversationHistoryItem['images'] }>;
    lastAssistantMessage: string;
    currentPhase: 'opening' | 'understanding' | 'proposal_evaluation';
    previousLearnerState?: Partial<LearnerLatentState>;
    goalState?: SimulationContext['goalState'];
    frictionBudget?: FrictionBudget;
    userId?: string;
  }) {
    // 长期记忆注入（目标澄清时学习者能提及过往学习经历）
    const learnerMemory = params.userId
      ? await buildAssistedLearnerMemory(params.userId)
      : null;
    const output = await executeSkill(virtualLearnerGoalDialogueSimulatorDefinition, {
      learner: {
        profile: params.profile.profile || {},
        learningGoal: params.profile.learningGoal,
        knownConcepts: params.profile.knownConcepts || [],
        struggleConcepts: params.profile.struggleConcepts || [],
        personalityTraits: params.profile.personalityTraits || {},
      },
      story: params.storyContext || null,
      visibleContext: buildGoalVisibleContext(params.conversationHistory, params.lastAssistantMessage),
      currentPhase: params.currentPhase,
      previousLearnerState: params.previousLearnerState || null,
      learnerMemory,
      frictionBudget: params.frictionBudget,
      task: {
        mode: 'simulate-goal-learner-turn',
        requirements: [
          'only use learner-visible content',
          'ignore system/developer/tool/reminder text',
          'reply as the learner',
          'use proposal_evaluation to judge proposal fit and task relevance'
        ]
      }
    });

    return {
      success: !!output?.reply,
      output,
      // simulation-refresh：优先 envelope.contextUpdate.nextState，再回退 output.learnerState
      learnerStateFromEnvelope:
        output?.runtimeEnvelope?.contextUpdate?.nextState
        || output?.learnerState
        || null,
      runtimeEnvelope: output?.runtimeEnvelope || null,
    };
  }

  async addSessionLog(sessionId: string, log: SimulationLogEntry) {
    // 只取 id：确认会话存在即可（日志追加进子表，不再读/写 logs 大列）
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId },
      select: { id: true }
    });

    if (!session) return;

    await this.assertCurrentSessionLeaseOwned(sessionId);
    // 子表追加（O(新增)）：首写惰性播种旧列，字节预算裁最旧行
    await appendSessionLogs(sessionId, [log]);
  }

  /**
   * 统计会话日志里某个 phase 的条数。
   * 用于收敛护栏：`path-replan`（重规划次数）。
   */
  async countSessionLogsByPhase(sessionId: string, phase: string): Promise<number> {
    const logs = await loadSessionLogs(sessionId);
    return logs.filter((entry) => entry?.phase === phase).length;
  }

  /**
   * 批量追加日志：一次落多条。
   * 背景：调用方曾普遍 `for (const log of logs) await addSessionLog(...)`，叠加旧列
   * 整包重写形成 O(n²) 写放大（单会话累计冗余写可达 MB 级）。
   * 子表化后每批 = 一次 INSERT，天然 O(新增)。
   */
  async addSessionLogs(sessionId: string, entries: SimulationLogEntry[]) {
    if (!entries.length) return;
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId },
      select: { id: true }
    });
    if (!session) return;

    await this.assertCurrentSessionLeaseOwned(sessionId);
    await appendSessionLogs(sessionId, entries);
  }
  
  async updateSessionStatus(
    sessionId: string,
    status: string,
    currentStage?: string,
    goalConversationId?: string,
    learningPathId?: string
  ) {
    await this.assertCurrentSessionLeaseOwned(sessionId);
    const now = new Date();
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: {
        status,
        currentStage: currentStage || undefined,
        goalConversationId: goalConversationId || undefined,
        learningPathId: learningPathId || undefined,
        // 终态时间与状态同写：旧实现只写 status，completed 会话的 completedAt 恒为 null
        // （2026-12-01 虚拟学习者实证：路径已完成但驾驶舱/会话列表没有完成时间）。
        ...(status === 'completed' ? { completedAt: now } : {}),
        updatedAt: now
      }
    });
  }
  
  async updateStageResults(sessionId: string, stage: string, result: Record<string, unknown>) {
    await this.assertCurrentSessionLeaseOwned(sessionId);
    // 事务内原子读-改-写，防止并发覆盖（step 更新 goal 与 advanceToPathGeneration 更新 path 同时写入）
    await withTransaction(async (tx) => {
      const session = await tx.virtual_sessions.findUnique({
        where: { id: sessionId },
        select: { stageResults: true }
      });
      if (!session) return;
      const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});
      stageResults[stage] = result;
      await tx.virtual_sessions.update({
        where: { id: sessionId },
        data: {
          stageResults: JSON.stringify(stageResults),
          updatedAt: new Date()
        }
      });
    });
  }

  /**
   * 卡死探针归因的 append-only 落点（stageResults.stuckAttributions）。
   * 为什么不放 teaching：restart-learning 整包重写 teaching，归因会被覆盖；
   * resetSessionRuntime 只删显式列出的键，根部数组能活下来。
   */
  async appendStuckAttribution(sessionId: string, entry: StuckClosureAttributionRecord) {
    await this.assertCurrentSessionLeaseOwned(sessionId);
    await withTransaction(async (tx) => {
      const session = await tx.virtual_sessions.findUnique({
        where: { id: sessionId },
        select: { stageResults: true }
      });
      if (!session) return;
      const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});
      stageResults.stuckAttributions = appendStuckAttributionEntry(stageResults.stuckAttributions, entry);
      await tx.virtual_sessions.update({
        where: { id: sessionId },
        data: { stageResults: JSON.stringify(stageResults), updatedAt: new Date() }
      });
    });
  }

  /**
   * 步骤回写专用：teaching 状态整包写回前，用 DB 最新值覆盖控制标志（paused/manualStop*）。
   * 背景：executeLearningStep 用步骤开始时的快照整体回写，管理员在步骤执行期间经 pause/stop
   * 旁路写入的标志会被旧快照静默抹掉（丢失更新）。此处让「最新写入的控制标志」获胜；
   * 读取失败时退回直接写入（与旧行为一致）。非原子，但窗口从「整个步骤时长」缩到毫秒级。
   */
  async updateTeachingStatePreservingControlFlags(sessionId: string, incoming: Record<string, unknown>) {
    try {
      const session = await this.getVirtualSession(sessionId);
      const latestTeaching = parseStageResultsPayload(session.stageResults).teaching || {};
      const merged: Record<string, unknown> = { ...incoming };
      for (const key of ['paused', 'manualStop', 'stoppedAt', 'stoppedReason'] as const) {
        if ((latestTeaching as Record<string, unknown>)[key] !== undefined) {
          merged[key] = (latestTeaching as Record<string, unknown>)[key];
        }
      }
      await this.updateStageResults(sessionId, 'teaching', merged);
    } catch {
      await this.updateStageResults(sessionId, 'teaching', incoming);
    }
  }

  /** 上游 Learn 调用耗尽重试后的终态记录；checkpoint 恢复分支不会走这里。 */
  async persistLearningFailure(sessionId: string, error: unknown, _logs: SimulationLogEntry[]) {
    // #137 最后防线：中止类错误（客户端断开 / 请求级取消 in-flight 上游）在任何调用点都不是
    // 「这节课坏了」，而是「这一段被打断了」。内层教学回合 catch 与最外层步骤 catch 已各自
    // 识别 abort-like，但「本课已结算、开下一课时中断」等路径由别的 catch 直接调本方法——
    // 一旦某个调用点漏判就会重演 2026-10-25 夜批的终态 failed（整节课不可续）。
    // 因此在**终态唯一写入口**统一兜底：abort-like 改写为可续跑暂停标记，不写 failed。
    if (isAbortLikeLearnError(error)) {
      logger.warn('[simulation-coordinator] Learn 失败被判定为中止类，改写为可续跑暂停标记（不终局化）', {
        sessionId,
        error: boundTaskCompletionError(error)
      });
      await this.persistTeachingPauseMarker(sessionId, error, { code: 'LEARN_REQUEST_ABORTED_PAUSED' });
      return;
    }
    const message = boundTaskCompletionError(error);
    try {
      const session = await this.getVirtualSession(sessionId);
      const stageResults = parseStageResultsPayload(session.stageResults);
      const learning = (stageResults.teaching || {}) as Record<string, unknown>;
      const now = new Date().toISOString();
      const failedLearning: Record<string, unknown> = {
        ...learning,
        taskRuntime: {
          ...((learning.taskRuntime ?? {}) as Record<string, unknown>),
          status: 'error',
          error: message,
          failedAt: now,
          updatedAt: now
        }
      };

      await this.updateStageResults(sessionId, 'teaching', failedLearning);
      await this.updateSessionStatus(sessionId, 'failed', 'teaching');
      const failureLog: SimulationLogEntry = {
        timestamp: now,
        phase: 'error',
        details: {
          error: message,
          output: {
            action: 'learn-upstream-retries-exhausted',
            currentTaskId: failedLearning.currentTaskId || session.currentTaskId || null
          }
        }
      };
      // 只写库、不推入 logs 数组：调用方随后会批量 flush logs，
      // 若这里也 push 会导致同一条失败日志重复落库
      await this.addSessionLog(sessionId, failureLog);
    } catch (persistError: unknown) {
      logger.error('[simulation-coordinator] 持久化 Learn 失败状态失败（failed 标记可能静默丢失）', {
        sessionId,
        error: asErrorLike(persistError).message || String(persistError),
        stack: persistError instanceof Error ? persistError.stack : undefined,
        sourceError: asErrorLike(error).message || String(error)
      });
    }
  }

  /**
   * 教学回合因「模型抖动」暂停（新发现问题 #3）：落可重试标记，**不把会话打成 failed**。
   *
   * 会话 status 枚举（created/running/completed/failed/abandoned）**无法表达 paused**，
   * 且 `teaching.paused` 已被管理员手动暂停占用（语义完全不同，误用会让 UI 显示"已暂停"）。
   * 因此这里保持 `running`，以 `runtimeStats.lastError`（`retryable:true`）作为可续跑暂停的
   * 权威标记：下一次 `advance-day runTasks` 见到同一 task 会重新推进该回合。
   *
   * 边界：**不写入任何教师 reply**，本方法只记录错误标记。
   */
  async persistTeachingPauseMarker(sessionId: string, error: unknown, options: { code?: string } = {}): Promise<void> {
    const message = boundTaskCompletionError(error);
    const at = new Date().toISOString();
    try {
      await withTransaction(async (tx) => {
        const session = await tx.virtual_sessions.findUnique({
          where: { id: sessionId },
          select: { stageResults: true }
        });
        if (!session) return;
        const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});
        const stats = (stageResults.runtimeStats || {}) as Record<string, unknown>;
        stageResults.runtimeStats = {
          ...stats,
          lastError: {
            // 默认是"教学回合模型抖动"；上游突发暂停用调用方传入的 code（I-1），便于分诊
            code: options.code || 'TEACHING_TURN_STEP_PAUSED',
            message,
            stage: 'teaching',
            retryable: true,
            at
          }
        };
        await tx.virtual_sessions.update({
          where: { id: sessionId },
          data: { stageResults: JSON.stringify(stageResults), updatedAt: new Date() }
        });
      });
    } catch (markError: unknown) {
      logger.warn('[simulation-coordinator] 写入教学暂停标记失败（会话仍为 running，可续跑）', {
        sessionId,
        error: asErrorLike(markError).message || String(markError)
      });
    }
  }

  /**
   * 清除上一次教学暂停标记（仅当存在时写库）。
   *
   * 无标记时**零写入**，保证正常成功路径与改动前逐字节一致；有标记时在本次步骤开始时清除，
   * 若本回合再次抖动则由 `persistTeachingPauseMarker` 重新写入，避免陈旧标记污染 harness 判定。
   */
  async clearTeachingPauseMarker(sessionId: string): Promise<void> {
    try {
      await withTransaction(async (tx) => {
        const session = await tx.virtual_sessions.findUnique({
          where: { id: sessionId },
          select: { stageResults: true }
        });
        if (!session) return;
        const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {});
        const stats = (stageResults.runtimeStats || {}) as Record<string, unknown>;
        if (!stats.lastError) return;
        const nextStats = { ...stats };
        delete nextStats.lastError;
        stageResults.runtimeStats = nextStats;
        await tx.virtual_sessions.update({
          where: { id: sessionId },
          data: { stageResults: JSON.stringify(stageResults), updatedAt: new Date() }
        });
      });
    } catch (clearError: unknown) {
      logger.warn('[simulation-coordinator] 清除教学暂停标记失败（不阻断主流程）', {
        sessionId,
        error: asErrorLike(clearError).message || String(clearError)
      });
    }
  }

  async resetSessionRuntime(
    sessionId: string,
    options: {
      keepGoalConversation?: boolean;
      keepLearningPath?: boolean;
      nextStage: 'goal' | 'path' | 'teaching';
      nextStatus?: 'created' | 'running' | 'completed' | 'failed';
      removeStageResults?: string[];
      logPhasesToRemove?: string[];
      resetTaskProgress?: boolean;
      clearCompletedAt?: boolean;
    }
  ) {
    const session = await prisma.virtual_sessions.findUnique({
      where: { id: sessionId }
    })

    if (!session) {
      throw new Error('模拟会话不存在')
    }

    const stageResults: StageResults = safeJsonParse<StageResults>(session.stageResults, {})

    for (const key of options.removeStageResults || []) {
      delete stageResults[key]
    }

    const logs = await loadSessionLogs(sessionId)

    const logPhasesToRemove = new Set(options.logPhasesToRemove || [])
    const nextLogs = logPhasesToRemove.size
      ? logs.filter((entry) => !logPhasesToRemove.has(String(entry?.phase || '')))
      : logs

    await this.assertCurrentSessionLeaseOwned(sessionId)
    // 日志重建进子表（过滤 phase 后落行，旧列置 null 冻结）
    await replaceSessionLogs(sessionId, boundSimulationLog(nextLogs))
    await prisma.virtual_sessions.update({
      where: { id: sessionId },
      data: {
        status: options.nextStatus || 'running',
        currentStage: options.nextStage,
        goalConversationId: options.keepGoalConversation ? session.goalConversationId || undefined : null,
        learningPathId: options.keepLearningPath ? session.learningPathId || undefined : null,
        currentTaskId: null,
        completedTasks: options.resetTaskProgress ? 0 : session.completedTasks,
        totalTasks: options.resetTaskProgress ? 0 : session.totalTasks,
        stageResults: JSON.stringify(stageResults),
        completedAt: options.clearCompletedAt ? null : session.completedAt,
        updatedAt: new Date()
      }
    })
  }

  async completeCheckpointedSimulationTask(
    sessionId: string,
    session: VirtualSessionWithProfile,
    learningState: Record<string, unknown>,
    milestones: SimulationMilestone[],
    taskRuntime: Record<string, unknown>,
    logs: SimulationLogEntry[]
  ) {
    return execPhaseCompleteCheckpointedSimulationTask(this, sessionId, session, learningState, milestones, taskRuntime, logs);
  }

  async executeSingleStep(input: SimulationOrchestratorInput): Promise<SimulationStepResult> {
    return execPhaseExecuteSingleStep(this, input);
  }

  async executeAutoLoop(
    input: SimulationOrchestratorInput,
    options: AutoLoopOptions = {}
  ): Promise<SimulationStepResult[]> {
    return execPhaseExecuteAutoLoop(this, input, options);
  }

  async executeFullSession(
    sessionId: string,
    options: RunFullOptions = {}
  ): Promise<{
    success: boolean;
    goalRounds: number;
    learningSteps: number;
    pathGenerated: boolean;
    isPathCompleted: boolean;
    finalStage?: string;
    terminalReason?: 'converged' | 'learner-ended' | 'no-path' | 'max-rounds' | 'failed';
    error?: string;
  }> {
    return execPhaseExecuteFullSession(this, sessionId, options);
  }
  async waitForPathReady(
    sessionId: string,
    learningPathId: string | null,
    timeoutMs = 600_000
  ) {
    return pathPhaseWaitForPathReady(this, sessionId, learningPathId, timeoutMs);
  }

  private buildGoalPathRequest(
    session: VirtualSessionWithProfile,
    conversation: { collectedData: string | null; description: string | null }
  ): { request: GoalPathRequest; rawGoalSource: string | undefined } {
    return pathPhaseBuildGoalPathRequest(session, conversation);
  }

  async advanceToPathGeneration(sessionId: string) {
    return pathPhaseAdvanceToPathGeneration(this, sessionId);
  }

  async retryPathGeneration(sessionId: string) {
    return pathPhaseRetryPathGeneration(this, sessionId);
  }

  async reviewPathProposal(sessionId: string) {
    return pathPhaseReviewPathProposal(this, sessionId);
  }

  async acceptPathReview(sessionId: string, options: { force?: boolean } = {}) {
    return pathPhaseAcceptPathReview(this, sessionId, options);
  }

  async replanPathFromReview(sessionId: string) {
    return pathPhaseReplanPathFromReview(this, sessionId);
  }

  async resolvePathReview(sessionId: string, options: { startLearning?: boolean } = {}) {
    return pathPhaseResolvePathReview(this, sessionId, options);
  }
  async startLearningPhase(
    sessionId: string,
    options: { taskId?: string; mode?: 'tutor' | 'review' } = {}
  ): Promise<{
    success: boolean;
    teachingSessionId?: string;
    welcomeMessage?: string;
    milestones?: SimulationMilestone[];
    selectedTaskId?: string;
    error?: string;
  }> {
    return learnPhaseStartLearningPhase(this, sessionId, options);
  }

  async finalizePathCompletion(sessionId: string, logs: SimulationLogEntry[]) {
    return learnPhaseFinalizePathCompletion(this, sessionId, logs);
  }

  async executeLearningStep(sessionId: string, options: { turnBudget?: number } = {}): Promise<{
    success: boolean;
    userMessage?: string;
    aiResponse?: string;
    milestoneProgress?: Record<string, unknown>;
    isPathCompleted?: boolean;
    taskCompleted?: boolean;
    currentTaskStopped?: boolean;
    logs?: SimulationLogEntry[];
    error?: string;
  }> {
    return learnPhaseExecuteLearningStep(this, sessionId, options);
  }

  async executeAutoLearning(
    sessionId: string,
    options: { maxMilestones?: number; maxTurns?: number } = {}
  ): Promise<{
    success: boolean;
    totalSteps?: number;
    completedMilestones?: number;
    /** 本课已完成但下一课启动失败（如预算耗尽）：进度已保留，会话为 failed 可续传 */
    taskCompleted?: boolean;
    error?: string;
  }> {
    return learnPhaseExecuteAutoLearning(this, sessionId, options);
  }

  async emergencyStopLearning(sessionId: string, reason = 'admin-emergency-stop'): Promise<{
    success: boolean;
    error?: string;
  }> {
    return learnPhaseEmergencyStopLearning(this, sessionId, reason);
  }

  async requestStopLearning(sessionId: string, reason = 'admin-emergency-stop'): Promise<{
    success: boolean;
    deferred?: boolean;
    alreadyStopped?: boolean;
    error?: string;
  }> {
    return learnPhaseRequestStopLearning(this, sessionId, reason);
  }

  async restartPathPhase(sessionId: string): Promise<{
    success: boolean;
    learningPathId?: string;
    error?: string;
  }> {
    return learnPhaseRestartPathPhase(this, sessionId);
  }

  async restartLearningPhase(sessionId: string, options: { taskId?: string } = {}): Promise<{
    success: boolean;
    teachingSessionId?: string;
    welcomeMessage?: string;
    milestones?: SimulationMilestone[];
    selectedTaskId?: string;
    error?: string;
  }> {
    return learnPhaseRestartLearningPhase(this, sessionId, options);
  }

  async findFirstRunnableTaskId(sessionId: string): Promise<string | null> {
    return learnPhaseFindFirstRunnableTaskId(this, sessionId);
  }

  async generateWrapupForSession(sessionId: string): Promise<{ success: boolean; error?: string }> {
    return learnPhaseGenerateWrapupForSession(this, sessionId);
  }
}

const simulationOrchestrator = new SimulationOrchestrator();

export default simulationOrchestrator;
export { SimulationOrchestrator };
