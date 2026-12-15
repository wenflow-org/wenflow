import { randomUUID as uuidv4 } from 'crypto';
import { logger } from '../../../utils/logger';
import prisma from '../../../config/database';
import learningService from '../../../services/learning/learning.service';
import { assertPathMutationSafe } from '../../../services/learning/path-mutation-safety';
import aiTeachingOrchestrator from '../../../services/ai-teaching/AITeachingCoordinator';
import { teachingSessionRepository } from '../../../services/ai-teaching/TeachingSessionRepository';
import { evaluateLessonContractGate, type LessonContractGate } from '../../../services/ai-teaching/lesson-contract';
import { sessionFinalizationService } from '../../../services/ai-teaching/SessionFinalizationService';
import { executeSkill, virtualLearnerLearnTurnSimulatorDefinition, virtualLearnerEpistemicGroundingDefinition } from '../../../skills';
import type { HeldMisconception, LearnLearnerSimulationOutput } from '../../../skills/simulation-learn-turn';
import { sessionWrapupAgent, type SessionWrapupInput } from '../../../skills/teaching-wrapup';
import simulatedDayService from '../services/simulated-day.service';
import { safeJsonParse } from '../../../utils/safe-json';
import { asErrorLike } from '../../../modules/virtual-lab/vlab-types';
import { writeProfileConceptsAfterLesson } from '../../../modules/virtual-lab/learner-memory';
import { detectTeacherOverload } from '../../../modules/virtual-lab/cognitive-load';
import { buildClassroomArtifactsText } from '../../../modules/virtual-lab/teacher-visible-content';
import type { SimulationMilestone, SimulationTask, SimulatorSkillOutput, StageResults, TeachingState, VirtualSessionWithProfile } from '../../../modules/virtual-lab/vlab-types';
import type { SimulationContext, SimulationLogEntry, ConversationHistoryItem, VirtualLearnerProfile, LearnerLatentState } from './simulation.types';
import { LEARN_AUTO_TURN_CAP } from './simulation.constants';
import {
  isAbortLikeLearnError,
  isTransientUpstreamLearnError,
  parseStoryContextFromStageResults,
  mergeLearnerState,
} from './simulation.helpers';
import { decideControlledError } from '../../../skills/virtual-learner-shared/schemas';
import { findMisconceptionFor } from '../../../config/misconception-corpus';
import {
  computeClosureDecision,
  advanceLearnerDoneStreak,
  shouldBreakClosureLoop,
  LEARN_CLOSURE_LOOP_BREAK_TURNS,
  isExtensionActive,
  shouldCompleteExtension,
  LEARN_EXTENSION_MAX_TURNS,
  LEARN_REVIEW_TURN_CAP,
  appendClosureTrace,
  evaluateStuckClosure,
  buildNextLearningState,
  buildTeacherWhiteboardText,
  buildTeacherVisibleContent,
  reconcileKnowledgeBoardWithJudgment,
  type JudgeGroundingLike,
  type LearningClosureDecision,
} from './simulation.learn.steps';
import { VirtualSessionLeaseBusyError } from './simulation.errors';
import { acquireSessionLease, releaseSessionLease } from './simulation.lease';
import {
  persistKnowledgeState,
} from './simulation.memory';

/**
 * 学习者视角的单节软时间预算（回合数）：只用于模拟器判断「今天是不是该下课了」，
 * 不是教学硬闸门（硬闸门仍是 LEARN_AUTO_TURN_CAP / turnBudget）。18 轮约等于
 * 一次 20 分钟微课的真实话轮量；有未解卡点时允许再留 1-2 轮。
 */
const LEARN_LEARNER_SOFT_TURN_BUDGET = 18;
import type { PendingTeachingCheckpoint } from './simulation.coordinator';
import type { SimulationOrchestrator } from './simulation.coordinator';

import { stopTaskForUnmetLessonContract, stopTaskForLearnerExit, handleUnboundTeachingSession } from './simulation.learn-phase.closure';
import { isTeachingTurnHiccupError } from './simulation.learn-phase';

type TurnEarlyReturn = {
  success: boolean;
  userMessage?: string;
  aiResponse?: string;
  milestoneProgress?: Record<string, unknown>;
  isPathCompleted?: boolean;
  taskCompleted?: boolean;
  currentTaskStopped?: boolean;
  logs?: SimulationLogEntry[];
  error?: string;
};

type LearnTurnState = {
  taskRuntime: Record<string, unknown>;
  sessionId: string;
  session: VirtualSessionWithProfile;
  logs: SimulationLogEntry[];
  learningPath: unknown;
  milestones: SimulationMilestone[];
  currentMilestone: SimulationMilestone;
  currentTask: SimulationTask;
  currentMilestoneIdx: number;
  currentTaskIdx: number;
  nextMilestoneIdx: number;
  nextTaskIdx: number;
  teachingSessionId: string | null | undefined;
  learningState: TeachingState;
  stageResults: StageResults;
  profile: VirtualLearnerProfile;
  virtualReplyResult: {
    userVisible: string;
    learnerFeedback?: Record<string, unknown> | null;
    learnerState?: Record<string, unknown> | null;
    internal?: {
      learnerState?: Record<string, unknown> | null;
      learnerFeedback?: Record<string, unknown> | null;
    };
  };
  virtualReplyOutput: SimulatorSkillOutput | null | undefined;
  pendingCheckpoint: PendingTeachingCheckpoint | null | undefined;
  experimentArm: unknown;
  learnTurnBudget: unknown;
  startTime: unknown;
  extensionProbe: boolean;
  advisoryResponse: string;
  mergedLearnerState: LearnerLatentState | null | undefined;
  clampedLearnState: Record<string, unknown> | null | undefined;
  groundingCompliance: unknown;
  controlledError: ReturnType<typeof decideControlledError>;
  heldMisconception: HeldMisconception | null | undefined;
  overloadSignal: ReturnType<typeof detectTeacherOverload>;
  epistemicGrounding: JudgeGroundingLike;
  memoryRecall: unknown;
  temporalContext: unknown;
  teachingRevision: number | undefined;
  aiResponse: string;
  learnerVisibleMessage: string;
  lessonKnowledgePoints: Array<{ name: string; status: string; progress: number }>;
  lessonDowngradedConcepts: Array<{ name: string; from: string; to: string }>;
  teacherImages: ConversationHistoryItem['images'];
  teacherWhiteboard: string | undefined;
  learningStepError: string | null;
  learningStepInterrupted: string | null;
  learningStepPaused: string | null;
  learningStepPauseCode: string | null;
  closureDecision: LearningClosureDecision | null;
  closureTrace: TeachingState['closureTrace'];
  shouldStopCurrentTask: boolean;
};

export async function executeLearningSessionTurn(ctx: SimulationOrchestrator, state: Record<string, unknown>): Promise<{ earlyReturn?: TurnEarlyReturn }> {
  const turnState = state as unknown as LearnTurnState;
  const { taskRuntime, sessionId, session, logs, learningPath, milestones, currentMilestone, currentTask, currentMilestoneIdx, currentTaskIdx, nextMilestoneIdx, nextTaskIdx, teachingSessionId, learningState, stageResults, profile, virtualReplyResult, virtualReplyOutput, pendingCheckpoint, experimentArm, learnTurnBudget, startTime, extensionProbe, advisoryResponse, mergedLearnerState, clampedLearnState, groundingCompliance, controlledError, heldMisconception, overloadSignal, epistemicGrounding, memoryRecall, temporalContext } = turnState;
  let { teachingRevision, aiResponse, learnerVisibleMessage, lessonKnowledgePoints, lessonDowngradedConcepts, teacherImages, teacherWhiteboard, learningStepError, learningStepInterrupted, learningStepPaused, learningStepPauseCode, closureDecision, closureTrace, shouldStopCurrentTask } = turnState;
  /** 学员在收束面板上选了「再练一会儿」：本轮不结算、也不按教师收束信号停课 */
  let closurePanelDeclined = false;
    if (teachingSessionId) {
      try {
        const aiResponseStart = Date.now();
        await ctx.assertCurrentSessionLeaseOwned(sessionId);
        const aiResult = await ctx.runTeachingTurnWithStepRetry({
          sessionId,
          userId: session.userId,
          teachingSessionId,
          learnerMessage: virtualReplyResult.userVisible,
          teachingRevision,
          pendingCheckpoint,
          checkpointAnswer: virtualReplyOutput?.checkpointAnswer || null,
        });
        teachingRevision = aiResult.revision;
        
        aiResponse = aiResult.aiResponse || '';
        learnerVisibleMessage = aiResult.learnerVisibleMessage || virtualReplyResult.userVisible;
        teacherImages = Array.isArray(aiResult.images) && aiResult.images.length > 0
          ? aiResult.images.map((image) => ({ url: image.url, caption: image.caption ?? null }))
          : undefined;
        // 课堂可见内容（2026-11-30 全流程对齐）：白板之外，真人还能看到知识看板、
        // 课堂契约/进度、课末终检、同伴发言与补充材料；assisted 与 blackbox 同源序列化。
        teacherWhiteboard = `${buildTeacherWhiteboardText(aiResult)}${buildClassroomArtifactsText(aiResult)}` || undefined;
        
        // P1-6：看板 × 判决对账——判错轮里被 blockedConcept 命中的教师侧看板项若仍标 mastered，
        // 落库前降级为 learning（progress ≤40），避免教师看板与判决器自相矛盾（audit n=12 中 6 条）。
        // 判决缺失/非判错轮 → 原样（宁松勿误伤）。
        const boardReconciliation = reconcileKnowledgeBoardWithJudgment(
          aiResult.knowledgePoints,
          epistemicGrounding
        );
        // 记忆引擎：教学回合后增量写 memory_traces（知识看板状态 → 内化强度）
        persistKnowledgeState(session.userId, boardReconciliation.points as Array<{ name: string; status: string; progress: number }>, sessionId);
        // 画像基线隔离（外部审计 P2-9）：旧实现在每个教学回合把看板 union 进画像
        // knownConcepts/struggleConcepts，人设的"先验掌握/易卡"被本课进度污染，
        // 下一课甚至同一课后续轮次的判决器/受控错误都读到被改写过的先验。
        // 本课看板改为随 learningState 传递（lessonKnowledgePoints），
        // 画像只在课后由 persistAssistedLearnerMemory + curator 统一回写。
        // 检查点提交回合的 knowledgePoints 恒为空（submit 结果不携带看板），
        // 此时必须保留上一回合看板，否则下一回合的判决/受控错误退回画像先验。
        if (Array.isArray(aiResult.knowledgePoints) && aiResult.knowledgePoints.length > 0) {
          lessonKnowledgePoints = boardReconciliation.points
            .filter((point) => point && typeof point.name === 'string' && point.name.trim())
            .map((point) => ({
              name: String(point.name),
              status: String(point.status),
              progress: Number.isFinite(Number(point.progress)) ? Number(point.progress) : 0,
            }));
        }
        // 降级跨回合累积：同一概念最终被重新掌握时，画像回写里 mastered 会把它重新并回去，
        // 因此这里只记录"本课发生过降级"，不在这里判定最终状态。
        if (boardReconciliation.downgraded.length > 0) {
          const merged = new Map(lessonDowngradedConcepts.map((item: { name: string; from: string; to: string }) => [item.name, item]));
          for (const item of boardReconciliation.downgraded) merged.set(item.name, item);
          lessonDowngradedConcepts = Array.from(merged.values());
        }
        
        closureDecision = computeClosureDecision(
          aiResult.closureSignal,
          virtualReplyResult.learnerFeedback || virtualReplyResult.internal?.learnerFeedback || null,
          // P1-5：#46 拍板后判决降级为观测信号（judgeBlocked 留痕），不再否决教师权威结课。
          epistemicGrounding
        );

        logs.push({
          timestamp: new Date().toISOString(),
          phase: 'teaching-response',
          durationMs: Date.now() - aiResponseStart,
          details: {
            output: {
              aiResponse,
              isCompletion: aiResult.isCompletion,
              autoEnded: aiResult.autoEnded || false,
              cognitiveLevel: aiResult.cognitiveLevel,
              knowledgePoint: aiResult.knowledgePoint || null,
              knowledgePoints: aiResult.knowledgePoints,
              strategies: aiResult.strategies,
              peerTriggered: aiResult.peerTriggered,
              peerMessage: aiResult.peerMessage || null,
              currentState: aiResult.currentState || null,
              promptDebug: aiResult.promptDebug || null,
              closureDecision,
              // P1-6：对账降级留痕（哪些看板项因判决被判错而降级）
              knowledgeBoardReconciliation: boardReconciliation.downgraded.length
                ? boardReconciliation.downgraded
                : null,
              // P1-6：实际 profile knownConcepts 移除留痕（下一轮 mastered 不再读回）
              profileKnownConceptsDemotion: boardReconciliation.downgraded.length
                ? boardReconciliation.downgraded
                : null
            }
          }
        });
        
        // 收束循环熔断（2026-10-10 逐字稿评审）：学员连续 N 轮自评完成而教学系统不给收束信号
        // → 按学员意愿结课。连击计数与 buildNextLearningState 的 taskRuntime.learnerDoneStreak 同口径。
        // 延伸学（#124）：延伸段是有界陪学，收尾由 shouldCompleteExtension 判，不走正常课界的熔断。
        const extensionActive = isExtensionActive(learningState.extensionRuntime);
        const currentLearnerFeedback = virtualReplyResult.learnerFeedback || virtualReplyResult.internal?.learnerFeedback || null;
        const learnerDoneStreak = advanceLearnerDoneStreak(
          taskRuntime.taskId === currentTask.id ? Number(taskRuntime.learnerDoneStreak) || 0 : 0,
          closureDecision
        );
        const closureLoopBreak = !extensionActive && shouldBreakClosureLoop(learnerDoneStreak);
        if (closureLoopBreak) {
          // 课堂契约完成门（2026-11-19 真课实证）：熔断的语义是「尊重学员结束意愿」，
          // 不是「认定这节课学会了」。契约未达成时降级为停课不结算（学员仍能下课，
          // 但 task 不标完成），否则契约门会被「学员连说三次学完了」直接旁路。
          const loopBreakTeachingSessionId = teachingSessionId
            || (typeof taskRuntime.teachingSessionId === 'string' ? taskRuntime.teachingSessionId : null);
          if (loopBreakTeachingSessionId) {
            const gateSession = await teachingSessionRepository
              .getById(loopBreakTeachingSessionId)
              .catch(() => null);
            const gate = evaluateLessonContractGate(gateSession?.teachingState);
            if (gate.enforced && !gate.met) {
              return { earlyReturn: await stopTaskForUnmetLessonContract(ctx, sessionId, logs, {
                teachingSessionId: loopBreakTeachingSessionId,
                gateSession,
                gate,
                trigger: 'learner-loop-break',
                taskRuntime,
                currentTask,
                learningState,
                teachingRevision,
              }) };
            }
          }
          closureDecision = {
            ...closureDecision,
            canCompleteTask: true,
            closureAuthority: 'learner-loop-break',
            reason: `连续 ${learnerDoneStreak} 轮学员自评完成而教学系统未给收束信号，触发收束循环熔断，按学员意愿结课`,
          };
          logs.push({
            timestamp: new Date().toISOString(),
            phase: 'stage-transition',
            details: {
              output: {
                action: 'closure-loop-break',
                learnerDoneStreak,
                threshold: LEARN_CLOSURE_LOOP_BREAK_TURNS,
                currentTask: currentTask.title,
                message: closureDecision.reason
              }
            }
          });
        }

        // 学习者主动离场（D1，2026-11-19）：学员说「今天先到这/我跟不动了」时，
        // 不能继续让教师追问到 40 回合上限。尊重离场，但任务不结算（下次可续）。
        // 教师已经明确可结课时不走本分支，交给正常完成链路。
        const learnerExitRequested = !extensionActive && virtualReplyOutput?.shouldEnd === true;
        if (learnerExitRequested && !closureDecision.canCompleteTask) {
          const exitTeachingSessionId = teachingSessionId
            || (typeof taskRuntime.teachingSessionId === 'string' ? taskRuntime.teachingSessionId : null);
          const exitReason = typeof virtualReplyOutput?.endReason === 'string'
            ? virtualReplyOutput.endReason
            : 'other';
          logs.push({
            timestamp: new Date().toISOString(),
            phase: 'stage-transition',
            details: {
              output: {
                action: 'learner-exit-requested',
                reason: exitReason,
                currentTask: currentTask.title,
              },
            },
          });
          if (exitTeachingSessionId) {
            return { earlyReturn: await stopTaskForLearnerExit(ctx, sessionId, logs, {
              teachingSessionId: exitTeachingSessionId,
              reason: exitReason,
              taskRuntime,
              currentTask,
              learningState,
              teachingRevision,
            }) };
          }
          return { earlyReturn: { success: true, taskCompleted: false, currentTaskStopped: true, logs } };
        }

        // 延伸学（#124 assisted 轨）：extension 模式下教学引擎不产生完成信号（延伸课不结算任务），
        // 收尾由本层判——跑满回合上限或学员表示学够了，就合成收束信号回到正常任务结算链路。
        if (extensionActive) {
          const extensionRuntime = learningState.extensionRuntime as NonNullable<TeachingState['extensionRuntime']>;
          if (shouldCompleteExtension({ runtime: extensionRuntime, learnerFeedback: currentLearnerFeedback })) {
            const extensionTurns = (Number(extensionRuntime.turns) || 0) + 1;
            closureDecision = {
              ...closureDecision,
              teacherReady: true,
              canCompleteTask: true,
              closureAuthority: 'extension-complete',
              reason: `延伸学已进行 ${extensionTurns} 回合（上限 ${extensionRuntime.maxTurns}），收束延伸课并结算本任务`,
            };
            logs.push({
              timestamp: new Date().toISOString(),
              phase: 'stage-transition',
              details: {
                output: {
                  action: 'extension-complete',
                  extensionTurns,
                  maxTurns: extensionRuntime.maxTurns,
                  currentTask: currentTask.title,
                  message: closureDecision.reason
                }
              }
            });
          }
        }

        // 复习课有界收束（#104）：到期点可能很多（注入上限 20），教师会围绕任务目标持续发问；
        // 跑满回合上限即收束（复习课不结算任务，见下方 classroomMode==='review' 分支）。
        if (learningState.classroomMode === 'review' && !closureDecision.canCompleteTask) {
          const reviewTurns = (taskRuntime.taskId === currentTask.id ? Number(taskRuntime.turns) || 0 : 0) + 1;
          if (reviewTurns >= LEARN_REVIEW_TURN_CAP) {
            closureDecision = {
              ...closureDecision,
              teacherReady: true,
              canCompleteTask: true,
              closureAuthority: 'review-turn-cap',
              reason: `复习课已进行 ${reviewTurns} 回合（上限 ${LEARN_REVIEW_TURN_CAP}），收束并回写复习结果`,
            };
            logs.push({
              timestamp: new Date().toISOString(),
              phase: 'stage-transition',
              details: {
                output: {
                  action: 'review-turn-cap',
                  reviewTurns,
                  cap: LEARN_REVIEW_TURN_CAP,
                  currentTask: currentTask.title,
                  message: closureDecision.reason
                }
              }
            });
          }
        }

        // 课堂探针（2026-10-21）：逐回合记录收束轨迹；连续无进展即提前收课，不再烧满回合上限。
        // 复习课/延伸课各有自己的有界收束口径，不参与卡死判定。
        const closureTurn = (taskRuntime.taskId === currentTask.id ? Number(taskRuntime.turns) || 0 : 0) + 1;
        closureTrace = appendClosureTrace(learningState.closureTrace, {
          turn: closureTurn,
          teacherReady: closureDecision.teacherReady === true,
          judgeFalse: closureDecision.judgeBlocked === true,
          mastery: typeof (clampedLearnState as { conceptualMastery?: unknown } | null)?.conceptualMastery === 'number'
            ? Number((clampedLearnState as { conceptualMastery?: number }).conceptualMastery)
            : null,
        });
        const stuckVerdict = learningState.classroomMode === 'review' || extensionActive
          ? { stuck: false, reason: null as string | null, masteryDelta: null as number | null, judgeFalseCount: 0 }
          : evaluateStuckClosure({ trace: closureTrace, totalTurns: closureTurn });

        if (stuckVerdict.stuck && !closureDecision.canCompleteTask) {
          await ctx.assertCurrentSessionLeaseOwned(sessionId);
          // 课堂契约完成门（2026-11-19 真课实证的旁路）：卡死收课原先只 endSession，
          // 但 taskRuntime 仍带着已 closed 的 teachingSessionId；下一次调用命中
          // 「会话已 completed → 补结算」恢复分支，契约未达成的任务被直接标完成
          // （实测 u05 task2：lessonReport.met=false 仍结算）。契约未达成时改为停课不结算，
          // 清掉课堂绑定，下一次进入同一 task 重新开课。
          const stuckGateSession = await teachingSessionRepository
            .getById(teachingSessionId)
            .catch(() => null);
          const stuckGate = evaluateLessonContractGate(stuckGateSession?.teachingState);
          if (stuckGate.enforced && !stuckGate.met) {
            const contractStuckLearningState: TeachingState = {
              ...learningState,
              teachingSessionId: null,
              closureTrace,
              lessonKnowledgePoints,
              lessonDowngradedConcepts,
              // 本轮也是本课最后一回合：对话与主观状态必须落库（同下方卡死分支）。
              latestLearnerFeedback: virtualReplyResult.learnerFeedback || virtualReplyResult.internal?.learnerFeedback || null,
              closureDecision,
              conversationHistory: [
                ...(learningState.conversationHistory || []),
                { role: 'user', content: learnerVisibleMessage || virtualReplyResult.userVisible },
                {
                  role: 'assistant',
                  content: buildTeacherVisibleContent(aiResponse, aiResult),
                  ...(Array.isArray(teacherImages) && teacherImages.length > 0 ? { images: teacherImages } : {})
                }
              ],
            };
            return { earlyReturn: await stopTaskForUnmetLessonContract(ctx, sessionId, logs, {
              teachingSessionId,
              gateSession: stuckGateSession,
              gate: stuckGate,
              trigger: 'stuck',
              taskRuntime,
              currentTask,
              learningState: contractStuckLearningState,
              teachingRevision,
            }) };
          }
          const attribution = {
            taskId: currentTask.id,
            taskTitle: currentTask.title,
            turns: closureTurn,
            reason: stuckVerdict.reason,
            masteryDelta: stuckVerdict.masteryDelta,
            judgeFalseCount: stuckVerdict.judgeFalseCount,
            trace: closureTrace,
            lastClosureReason: closureDecision.reason || null,
            lastTeacherMessage: String(aiResponse || '').slice(0, 600),
          };
          await aiTeachingOrchestrator
            .endSession(teachingSessionId, 'non-convergence', teachingRevision)
            .catch((error: unknown) => {
              logger.warn('[simulation-coordinator] 卡死收课 endSession 失败（继续收口）', {
                sessionId,
                teachingSessionId,
                error: asErrorLike(error).message
              });
            });
          const stuckLearningState: TeachingState = {
            ...learningState,
            teachingSessionId: null,
            closureTrace,
            lessonKnowledgePoints,
            lessonDowngradedConcepts,
            // 卡死也是本课的最后一回合：对话与主观状态必须落库，否则离线评审/逐字稿
            // 会看到少一轮的课堂（学员最后一问、老师最后一答都不在）。
            latestLearnerFeedback: virtualReplyResult.learnerFeedback || virtualReplyResult.internal?.learnerFeedback || null,
            closureDecision,
            conversationHistory: [
              ...(learningState.conversationHistory || []),
              { role: 'user', content: learnerVisibleMessage || virtualReplyResult.userVisible },
              {
                role: 'assistant',
                content: buildTeacherVisibleContent(aiResponse, aiResult),
                ...(Array.isArray(teacherImages) && teacherImages.length > 0 ? { images: teacherImages } : {})
              }
            ],
            taskRuntime: {
              ...(taskRuntime as Record<string, unknown>),
              status: 'timeout',
              taskId: currentTask.id,
              taskTitle: currentTask.title,
              turns: closureTurn,
              closureAttribution: attribution,
            },
          };
          await ctx.updateTeachingStatePreservingControlFlags(sessionId, stuckLearningState);
          // 归因留痕（append-only）：teaching 会被下一次 restart 整包重写，
          // 只写 taskRuntime 的话当晚就会丢（实测 8 次非收敛只剩 endReason）。
          try {
            await ctx.appendStuckAttribution(sessionId, {
              at: new Date().toISOString(),
              ...attribution,
            });
          } catch (error: unknown) {
            logger.warn('[simulation-coordinator] 卡死归因留痕失败（不影响收口）', {
              sessionId,
              error: asErrorLike(error).message
            });
          }
          logger.warn('[simulation-coordinator] 卡死判定收课', {
            sessionId,
            ...attribution
          });
          logs.push({
            timestamp: new Date().toISOString(),
            phase: 'closure-attribution',
            details: {
              output: {
                action: 'stuck-unclosed',
                ...attribution,
                message: `连续 ${closureTrace.length} 回合无收束信号且掌握度不再变化，判定卡死并提前收课（未结算任务）`,
              }
            }
          });
          await ctx.addSessionLogs(sessionId, logs);
          return { earlyReturn: {
            success: true,
            userMessage: learnerVisibleMessage || virtualReplyResult.userVisible,
            aiResponse,
            milestoneProgress: {
              currentMilestone: nextMilestoneIdx + 1,
              totalMilestones: milestones.length,
              currentTask: currentTask.title
            },
            isPathCompleted: false,
            taskCompleted: false,
            currentTaskStopped: true,
            logs
          } };
        }

        // 收束确认面板（2026-12-10）：教师给出完成信号后，不再由代码直接结算。
        // 面板出现的那一轮**单独问一次学习者模型**：这张面板符不符合你当前的学习需要？
        // 符合 → 平台代发接受（等于真人点了「完成并结算」）；不符合 → 不结算、继续上课。
        // 以前用「上一轮 learnerFeedback」推断，但那是在看面板之前说的，不算“看了面板再决定”。
        const closurePanel = aiResult.closureProposal ?? null;
        if (closurePanel && closureDecision.canCompleteTask && learningState.classroomMode !== 'review') {
          const fallbackFeedback = (currentLearnerFeedback || {}) as {
            selfReportedTaskDone?: unknown;
            wantsMoreHelp?: unknown;
            wantsExtension?: unknown;
            remainingBlockers?: unknown;
          };
          const blockerCount = Array.isArray(fallbackFeedback.remainingBlockers)
            ? fallbackFeedback.remainingBlockers.length
            : 0;
          const fallbackAccepted = fallbackFeedback.selfReportedTaskDone === true
            && fallbackFeedback.wantsMoreHelp !== true
            && fallbackFeedback.wantsExtension !== true
            && blockerCount === 0
            && !pendingCheckpoint;
          let accepted = fallbackAccepted;
          try {
            const historySource = Array.isArray(learningState.conversationHistory)
              ? learningState.conversationHistory
              : [];
            const panelDecision = await ctx.retryLearnUpstream(
              sessionId,
              'simulate-closure-panel',
              () => executeSkill(virtualLearnerLearnTurnSimulatorDefinition, {
                ...(profile?.userId ? { routingUserId: profile.userId } : {}),
                learner: {
                  profile: profile?.profile || {},
                  learningGoal: profile?.learningGoal,
                  knownConcepts: profile?.knownConcepts || [],
                  struggleConcepts: profile?.struggleConcepts || [],
                  personalityTraits: profile?.personalityTraits || {},
                },
                visibleContext: {
                  history: [
                    ...historySource.slice(-6).map((item) => ({
                      role: item.role === 'assistant' ? 'teacher' : 'learner',
                      content: String(item.content || ''),
                    })),
                    { role: 'teacher', content: String(aiResult.aiResponse || '') },
                  ],
                  lastTeacherMessage: String(aiResult.aiResponse || ''),
                },
                currentPhase: 'ready_to_close',
                previousLearnerState: virtualReplyOutput?.learnerState || mergedLearnerState || null,
                currentTask: {
                  title: currentTask.title,
                  milestoneTitle: currentMilestone.title,
                  acceptanceCriteria: currentTask.acceptanceCriteria || null,
                  description: currentTask.description || null,
                },
                knowledgeSnapshot: Array.isArray(lessonKnowledgePoints) ? lessonKnowledgePoints : [],
                ...(epistemicGrounding ? { epistemicGrounding } : {}),
                ...(pendingCheckpoint ? { pendingCheckpoint } : {}),
                closurePanel: {
                  visible: true,
                  title: closurePanel.title,
                  lines: closurePanel.lines,
                  revision: closurePanel.revision,
                },
              })
            ) as LearnLearnerSimulationOutput | null | undefined;
            accepted = panelDecision?.acceptClosure === true;
            // 走查留痕（2026-12-10）：面板表态是结算的唯一依据，但模型可能给出
            // 「debug 说接受、acceptClosure 却是 false」的自相矛盾输出——把两者都记下来，
            // 避免事后只能从结算时间反推学员到底看没看过面板。
            logger.info('[simulation-coordinator] 收束面板表态', {
              sessionId,
              panelRevision: closurePanel.revision,
              acceptClosure: panelDecision?.acceptClosure === true,
              fallbackAccepted,
              accepted,
              stateChangeReason: (panelDecision as { debug?: { stateChangeReason?: unknown } } | undefined)?.debug?.stateChangeReason ?? null,
            });
          } catch (panelError: unknown) {
            // 面板决策调用失败：退回上一轮结构化自评，保持与原行为一致的 fail-open。
            logger.warn('[simulation-coordinator] 收束面板表态失败，退回学习者自评', {
              sessionId,
              error: asErrorLike(panelError).message || String(panelError),
            });
          }
          if (!accepted) {
            closurePanelDeclined = true;
            closureDecision = {
              ...closureDecision,
              canCompleteTask: false,
              reason: '学员看过收束面板后选择再练一会儿（面板未满足当前需要）',
            };
            logs.push({
              timestamp: new Date().toISOString(),
              phase: 'stage-transition',
              details: {
                output: {
                  action: 'closure-panel-declined',
                  currentTask: currentTask.title,
                  panelRevision: closurePanel.revision,
                  learnerFeedback: fallbackFeedback,
                },
              },
            });
          }
        }

        // 面板拒绝是硬闸：即使后面有别的路径把 canCompleteTask 重新置真（熔断/恢复/重试），
        // 本轮也不能结算——否则「学员看过卡说再练一会儿」仍会被扣成完成。
        if (closureDecision.canCompleteTask && !closurePanelDeclined) {
          await ctx.assertCurrentSessionLeaseOwned(sessionId);
          // 复习课（#104 校准取样）：收束走 complete_review（wrapup + 复习结果回写记忆引擎），
          // **不结算任务**——复习不是任务完成课。一课一停，下一次复习由调用方重新 start-learning。
          if (learningState.classroomMode === 'review') {
            const reviewFinalizedAt = new Date().toISOString();
            let reviewFinalizeError: string | null = null;
            try {
              await sessionFinalizationService.finalize({
                sessionId: teachingSessionId,
                userId: session.userId,
                action: 'complete_review',
                operationId: `review:${teachingSessionId}:${teachingRevision}`,
                revision: teachingRevision,
              });
            } catch (reviewError: unknown) {
              reviewFinalizeError = asErrorLike(reviewError).message || 'review finalize failed';
              logger.warn('[simulation-coordinator] 复习课 complete_review 失败，降级为 end_only 收束', {
                sessionId,
                teachingSessionId,
                error: reviewFinalizeError
              });
              await aiTeachingOrchestrator
                .endSession(teachingSessionId, 'review-completed', teachingRevision)
                .catch(() => undefined);
            }
            const reviewConversationHistory = [
              ...(learningState.conversationHistory || []),
              { role: 'user', content: learnerVisibleMessage || virtualReplyResult.userVisible },
              {
                role: 'assistant',
                content: buildTeacherVisibleContent(aiResponse, aiResult),
                ...(Array.isArray(teacherImages) && teacherImages.length > 0 ? { images: teacherImages } : {})
              }
            ];
            const reviewLearningState = {
              ...learningState,
              ...learningState,lessonKnowledgePoints,lessonDowngradedConcepts,
              // 课堂已结束：清掉绑定，避免下一次误在已完结课堂里继续推回合
              teachingSessionId: null,
              teachingRevision: null,
              latestLearnerFeedback: currentLearnerFeedback,
              closureDecision,
              taskRuntime: {
                ...taskRuntime,
                status: 'review_completed',
                taskId: currentTask.id,
                taskTitle: currentTask.title,
                reviewCompletedAt: reviewFinalizedAt,
                error: reviewFinalizeError,
                updatedAt: reviewFinalizedAt
              },
              conversationHistory: reviewConversationHistory
            };
            await ctx.updateTeachingStatePreservingControlFlags(sessionId, reviewLearningState);
            // 复习课不结算任务，因此不会走 completeCheckpointedSimulationTask 的记忆回写；
            // 判决降级必须在这里单独落画像，否则复习课里判错的概念永远停留在 mastered。
            if (lessonDowngradedConcepts.length > 0) {
              await writeProfileConceptsAfterLesson(session.userId, [], {
                source: 'assisted-review',
                downgraded: lessonDowngradedConcepts,
              });
            }
            logs.push({
              timestamp: reviewFinalizedAt,
              phase: 'stage-transition',
              details: {
                output: {
                  action: 'review-class-complete',
                  taskId: currentTask.id,
                  taskTitle: currentTask.title,
                  teachingSessionId,
                  reviewFinalizeError,
                  message: '复习课已收束（不结算任务）'
                }
              }
            });
            await ctx.addSessionLogs(sessionId, logs);
            return { earlyReturn: {
              success: true,
              userMessage: learnerVisibleMessage || virtualReplyResult.userVisible,
              aiResponse,
              milestoneProgress: {
                currentMilestone: nextMilestoneIdx + 1,
                totalMilestones: milestones.length,
                currentTask: currentTask.title
              },
              isPathCompleted: false,
              taskCompleted: false,
              currentTaskStopped: true,
              logs
            } };
          }
          const endResult = await aiTeachingOrchestrator.endSession(
            teachingSessionId,
            'task-completed',
            teachingRevision
          );
          teachingRevision = endResult.revision;

          // 建议处置采样（2026-10-21）：收束带回的重排建议会挂在本节课堂的 advisory 上，
          // 真人侧由前端「保留/稍后再看/预览/已采用」调用同一 repository 方法记账；VL 此前没有通道，
          // 336 条建议的 learnerResponse 全空。显式配置后才记录；keep/later/preview 只留痕，
          // adopt 走与真人相同的 replan 成功后才记账（否则执行档永远是 0，无法评估漏斗）。
          if (endResult.advisory?.shouldSuggest === true && advisoryResponse) {
            try {
              if (['keep', 'later', 'preview'].includes(advisoryResponse)) {
                await teachingSessionRepository.recordAdvisoryResponse(
                  teachingSessionId,
                  session.userId,
                  advisoryResponse as 'keep' | 'later' | 'preview'
                );
              } else if (advisoryResponse === 'adopt') {
                const advisory = endResult.advisory as unknown as Record<string, unknown>;
                const recommendation = String(advisory.recommendation || 'reinforce');
                const targetStage = Number(advisory.targetStageNumber);
                const stageParams = Number.isFinite(targetStage) && targetStage > 0
                  ? (advisory.scope === 'downstream_path'
                    ? { fromStageNumber: targetStage }
                    : { stageNumber: targetStage })
                  : {};
                // 同一路径已有后台重排在跑时，再发一次只会撞 PATH_REPLAN_SNAPSHOT_CHANGED
                // （跑批实测 4 次），并把正在学习的任务指针一起改乱。此时只记处置，
                // 让在途重排覆盖这次建议；等它结束后的下一次收束再按新路径判断。
                //
                // 注意不能看 learning_paths.activeGenerationRunId：它在成功收尾时不会清空，
                // 跑批实测三条路径都残留着已 succeeded 的 run，导致 adopt 全被跳过、
                // replanReason 恒 null。以运行表中真正 queued/processing 且租约未过期的行为准。
                const activeReplan = await prisma.path_generation_runs.findFirst({
                  where: {
                    learningPathId: session.learningPathId,
                    status: { in: ['queued', 'processing'] },
                    OR: [
                      { leaseExpiresAt: null },
                      { leaseExpiresAt: { gt: new Date() } },
                    ],
                  },
                  select: { id: true },
                }).catch(() => null);
                if (activeReplan) {
                  await teachingSessionRepository.recordAdvisoryResponse(
                    teachingSessionId,
                    session.userId,
                    'adopt'
                  );
                } else {
                  const replanResult = await learningService.requestPathReplan({
                    pathId: session.learningPathId,
                    userId: session.userId,
                    triggerSource: 'ai-teaching',
                    reason: `虚拟学习者按建议调整后续阶段（${recommendation}）`,
                    mode: recommendation === 'accelerate' ? 'compress' : 'overwrite',
                    requireConfirmation: false,
                    ...stageParams,
                    evidence: { advisoryAction: recommendation, advisory }
                  });
                  // 与前端同口径：只有真正执行（未被转成待确认）才记 adopt。
                  if (replanResult?.status !== 'awaiting-confirmation' && replanResult?.enabled !== false) {
                    await teachingSessionRepository.recordAdvisoryResponse(
                      teachingSessionId,
                      session.userId,
                      'adopt'
                    );
                  }
                }
              }
            } catch (error: unknown) {
              logger.warn('[simulation-coordinator] 建议处置留痕/执行失败（不影响收束）', {
                sessionId,
                teachingSessionId,
                action: advisoryResponse,
                error: asErrorLike(error).message || String(error)
              });
            }
          }

          // 延伸学（#124 assisted 轨）：正课收束时学员明确表达过延伸意愿 → 本任务暂不结算，
          // 先另起一节 extension 课堂陪学一段（有界回合），跑满后再回到这里的结算链路。
          // 每个任务只尝试一次（sourceTaskId 兼作已延伸标记）；开课失败 fail-open，不阻塞任务结算。
          // 2026-10-21：模型从不表达延伸意愿（5017/5017 false），加 extensionProbe —— 每会话一次强制开课。
          const extensionAlreadyForTask = learningState.extensionRuntime?.sourceTaskId === currentTask.id;
          const extensionProbePending = extensionProbe && learningState.extensionProbeUsed !== true;
          const wantsExtensionForTask = currentLearnerFeedback?.wantsExtension === true;
          if (!extensionActive && !extensionAlreadyForTask && (wantsExtensionForTask || extensionProbePending)) {
            try {
              const extensionSession = await aiTeachingOrchestrator.startSession({
                userId: session.userId,
                taskId: currentTask.id,
                mode: 'extension',
              });
              const extensionStartedAt = new Date().toISOString();
              const extensionLearningState = {
                ...learningState,
                ...learningState,lessonKnowledgePoints,lessonDowngradedConcepts,
                teachingSessionId: extensionSession.sessionId,
                teachingRevision: extensionSession.revision,
                latestLearnerFeedback: currentLearnerFeedback,
                ...(extensionProbePending ? { extensionProbeUsed: true } : {}),
                extensionRuntime: {
                  active: true,
                  extensionSessionId: extensionSession.sessionId,
                  sourceSessionId: teachingSessionId,
                  sourceTaskId: currentTask.id,
                  turns: 0,
                  maxTurns: LEARN_EXTENSION_MAX_TURNS,
                  startedAt: extensionStartedAt,
                },
                teachingSessionHistory: [
                  ...(Array.isArray(learningState.teachingSessionHistory) ? learningState.teachingSessionHistory : []),
                  {
                    teachingSessionId: extensionSession.sessionId,
                    taskId: currentTask.id,
                    taskTitle: currentTask.title,
                    status: 'extension',
                    startedAt: extensionStartedAt,
                  },
                ],
                taskRuntime: {
                  ...taskRuntime,
                  status: 'extension_running',
                  taskId: currentTask.id,
                  taskTitle: currentTask.title,
                  teachingSessionId: extensionSession.sessionId,
                  lessonSessionId: teachingSessionId,
                  updatedAt: extensionStartedAt,
                },
                conversationHistory: [
                  ...(learningState.conversationHistory || []),
                  { role: 'user', content: learnerVisibleMessage || virtualReplyResult.userVisible },
                  {
                    role: 'assistant',
                    content: buildTeacherVisibleContent(aiResponse, aiResult),
                    ...(Array.isArray(teacherImages) && teacherImages.length > 0 ? { images: teacherImages } : {})
                  }
                ],
              };
              await ctx.updateTeachingStatePreservingControlFlags(sessionId, extensionLearningState);
              logs.push({
                timestamp: extensionStartedAt,
                phase: 'stage-transition',
                details: {
                  output: {
                    action: 'extension-session-start',
                    taskId: currentTask.id,
                    lessonSessionId: teachingSessionId,
                    extensionSessionId: extensionSession.sessionId,
                    maxTurns: LEARN_EXTENSION_MAX_TURNS,
                    probe: extensionProbePending && !wantsExtensionForTask,
                    message: extensionProbePending && !wantsExtensionForTask
                      ? '延伸学探针：正课收束后强制进入延伸陪学（本任务暂不结算）'
                      : '学员表达延伸意愿，正课收束后进入延伸陪学（本任务暂不结算）',
                  }
                }
              });
              await ctx.addSessionLogs(sessionId, logs);
              return { earlyReturn: {
                success: true,
                userMessage: learnerVisibleMessage || virtualReplyResult.userVisible,
                aiResponse,
                milestoneProgress: {
                  currentMilestone: nextMilestoneIdx + 1,
                  totalMilestones: milestones.length,
                  currentTask: currentTask.title
                },
                isPathCompleted: false,
                taskCompleted: false,
                logs
              } };
            } catch (extensionError: unknown) {
              logger.warn('[simulation-coordinator] 延伸课堂启动失败，按正常收束继续（不阻塞任务结算）', {
                sessionId,
                taskId: currentTask.id,
                error: asErrorLike(extensionError).message || String(extensionError)
              });
              logs.push({
                timestamp: new Date().toISOString(),
                phase: 'error',
                details: {
                  error: asErrorLike(extensionError).message || 'extension session start failed',
                  output: {
                    action: 'extension-session-start-failed',
                    taskId: currentTask.id,
                    fallback: 'complete-task'
                  }
                }
              });
            }
          }

          const taskFinalizedAt = new Date().toISOString();
          const checkpointLearnerState = mergeLearnerState(
            profile,
            virtualReplyResult.learnerState || virtualReplyResult.internal?.learnerState,
            'teaching',
            parseStoryContextFromStageResults(stageResults)
          );
          const checkpointConversationHistory = [
            ...(learningState.conversationHistory || []),
            { role: 'user', content: learnerVisibleMessage || virtualReplyResult.userVisible },
            // 教师配图同上（#123）：结课检查点快照也保住配图
            {
              role: 'assistant',
              content: aiResponse,
              ...(Array.isArray(teacherImages) && teacherImages.length > 0 ? { images: teacherImages } : {})
            }
          ];
          const pendingTaskRuntime = {
            status: 'task_completion_pending',
            reason: closureDecision.reason,
            taskId: currentTask.id,
            taskTitle: currentTask.title,
            // 延伸段收尾时，任务结算仍归属**正课会话**（延伸课是额外陪学，不是结算课）；
            // 正课已在开延伸课时 endSession 完毕，此处对它的二次 endSession 走 completed 幂等分支。
            teachingSessionId: extensionActive
              ? ((learningState.extensionRuntime?.sourceSessionId as string | null | undefined) || teachingSessionId)
              : teachingSessionId,
            teachingRevision,
            closureDecision,
            finalizedAt: taskFinalizedAt,
            completionSource: closureDecision.closureAuthority === 'extension-complete'
              ? 'extension-completed'
              : closureLoopBreak
                ? 'learner-done-streak-break'
                : 'teacher-and-learner-feedback',
            error: null,
            updatedAt: taskFinalizedAt
          };
          const checkpointLearningState = {
            ...learningState,
            ...learningState,lessonKnowledgePoints,lessonDowngradedConcepts,
            teachingRevision,
            learnerState: checkpointLearnerState,
            latestLearnerFeedback: virtualReplyResult.learnerFeedback || virtualReplyResult.internal?.learnerFeedback || null,
            closureDecision,
            // 延伸课收尾：保留 sourceTaskId（本任务已延伸过），关闭 active 防重复开延伸段
            ...(learningState.extensionRuntime
              ? {
                  extensionRuntime: {
                    ...(learningState.extensionRuntime as NonNullable<TeachingState['extensionRuntime']>),
                    active: false,
                  }
                }
              : {}),
            taskRuntime: pendingTaskRuntime,
            conversationHistory: checkpointConversationHistory
          };
          await ctx.updateTeachingStatePreservingControlFlags(sessionId, checkpointLearningState);
          const taskCompletionResult = await ctx.completeCheckpointedSimulationTask(
            sessionId,
            session,
            checkpointLearningState,
            milestones,
            pendingTaskRuntime,
            logs
          );
          if (!taskCompletionResult) {
            throw new Error('待完成任务不在当前学习路径中');
          }

          if (taskCompletionResult.success) {
            if (taskCompletionResult.isPathCompleted) {
              logs.push({
                timestamp: new Date().toISOString(),
                phase: 'stage-transition',
                details: {
                  output: {
                    from: 'teaching',
                    to: 'completed',
                    message: '学习路径已完成'
                  }
                }
              });

              try {
                await ctx.generateWrapupForSession(sessionId);
                logs.push({
                  timestamp: new Date().toISOString(),
                  phase: 'stage-transition',
                  details: {
                    output: { message: '已生成学习总结' }
                  }
                });
              } catch (err: unknown) {
                logger.warn('[simulation-coordinator] 生成 wrapup 失败', { sessionId, error: asErrorLike(err).message });
                logs.push({
                  timestamp: new Date().toISOString(),
                  phase: 'error',
                  details: {
                    error: asErrorLike(err).message || 'wrapup generation failed'
                  }
                });
              }
            }

            await ctx.addSessionLogs(sessionId, logs).catch((logError: unknown) => {
              logger.warn('[simulation-coordinator] 记录任务完成日志失败', {
                sessionId,
                error: asErrorLike(logError).message || String(logError)
              });
            });
          }

          return { earlyReturn: {
            ...taskCompletionResult,
            userMessage: learnerVisibleMessage || virtualReplyResult.userVisible,
            aiResponse,
            logs
          } };
        } else if (closureDecision.teacherReady && !closurePanelDeclined) {
          shouldStopCurrentTask = true;
        }
      } catch (err: unknown) {
        const failureMessage = asErrorLike(err).message || '教学响应失败';
        if (isAbortLikeLearnError(err)) {
          // 中止（客户端断开 / 进程重启取消 in-flight 调用）：**非终局**——不把会话打成 failed，
          // 保留当前 task 供续跑；当天按"未开始"回滚，下一次 advance 可重试。
          learningStepInterrupted = failureMessage;
          logger.warn('[simulation-coordinator] Learn 被中止（非终局，可续跑）', {
            sessionId,
            error: failureMessage
          });
          logs.push({
            timestamp: new Date().toISOString(),
            phase: 'teaching-interrupted',
            details: {
              error: failureMessage,
              output: {
                currentTask: currentTask.title,
                currentMilestone: currentMilestone.title,
                action: 'teaching-step-interrupted'
              }
            }
          });
        } else if (isTeachingTurnHiccupError(err)) {
          // 新发现问题 #3：模型抖动（如 TEACHING_TURN_REPLY_MISSING）在 prompt 级 2 次 +
          // 步骤级额外重试后仍失败 → **非终局暂停**，不把会话打成 failed。
          // 边界（禁止伪造教师回复）：这里不合成任何兜底 reply/教师话术，只落可重试标记，
          // 保留同一 task 与课堂 revision，下一次 advance-day 重新推进同一回合。
          learningStepPaused = failureMessage;
          logger.warn('[simulation-coordinator] 教学回合模型抖动，暂停本回合（非终局，可续跑）', {
            sessionId,
            error: failureMessage
          });
          logs.push({
            timestamp: new Date().toISOString(),
            // 复用既有的「非终局中断」phase（类型白名单无 paused），以 action 区分暂停语义
            phase: 'teaching-interrupted',
            details: {
              error: failureMessage,
              output: {
                currentTask: currentTask.title,
                currentMilestone: currentMilestone.title,
                action: 'teaching-step-paused',
                retryable: true
              }
            }
          });
        } else if (isTransientUpstreamLearnError(err)) {
          // I-1（2026-09-23 四学段测试）：上游突发（5xx/超时/限流）把**单次调用**的重试预算耗尽——
          // 那是"这次上游没给到"，不是"这节课坏了"。与模型抖动同款处理：非终局暂停、保留同一 task
          // 与课堂 revision，下一次 advance-day 重新推进；避免一次突发就把会话打成终态 failed。
          learningStepPaused = failureMessage;
          learningStepPauseCode = 'LEARN_UPSTREAM_TRANSIENT_PAUSED';
          logger.warn('[simulation-coordinator] Learn 上游突发不可用，暂停本回合（非终局，可续跑）', {
            sessionId,
            error: failureMessage
          });
          logs.push({
            timestamp: new Date().toISOString(),
            phase: 'teaching-interrupted',
            details: {
              error: failureMessage,
              output: {
                currentTask: currentTask.title,
                currentMilestone: currentMilestone.title,
                action: 'teaching-step-upstream-paused',
                retryable: true
              }
            }
          });
        } else {
          logger.warn('[simulation-coordinator] AI教学响应失败，已停止当前学习步骤', {
            sessionId,
            error: failureMessage
          });
          learningStepError = failureMessage;
          aiResponse = `当前教学会话不可继续：${learningStepError}。请重新开始当前 task 或人工检查。`;
          logs.push({
            timestamp: new Date().toISOString(),
            phase: 'error',
            details: {
              error: failureMessage,
              output: {
                currentTask: currentTask.title,
                currentMilestone: currentMilestone.title,
                action: 'teaching-step-stopped'
              }
            }
          });
        }
      }
    } else {
      return { earlyReturn: await handleUnboundTeachingSession(ctx, state) };
    }
  Object.assign(state, { nextMilestoneIdx, nextTaskIdx, teachingRevision, aiResponse, learnerVisibleMessage, lessonKnowledgePoints, lessonDowngradedConcepts, teacherImages, teacherWhiteboard, learningStepError, learningStepInterrupted, learningStepPaused, learningStepPauseCode, closureDecision, closureTrace, shouldStopCurrentTask });
  return {};
}

