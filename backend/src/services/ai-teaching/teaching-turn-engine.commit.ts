/* eslint-disable @typescript-eslint/no-explicit-any */
import { logger } from '../../utils/logger';
import { applySchemaHypothesisState, enqueueSchemaHypothesisDetection, shouldDetectSchemaHypothesis } from './teaching-schema-hypothesis';
import { runBackgroundTask } from '../background-task-tracker.service';
import { executeSkill, peerAgentDefinition } from '../../skills';
import { teachingTurnAgentDefinition } from '../../skills/teaching-turn';
import type { SessionWrapupArtifact } from '../../skills/teaching-wrapup';
import { TeachingOperationLeaseGuard } from './TeachingOperationLeaseGuard';
import { teachingSessionRepository, type TeachingImage, type TeachingDiagram, type TeachingFigure } from './TeachingSessionRepository';import { } from './KnowledgeStateService';
import { peerTriggerService } from './PeerTriggerService';
import { buildTeachingScenarioContext, } from './TeachingContextBuilder';
import {
  buildBranchDirective,
  buildLessonContract,
  buildLessonReport,
  normalizeBranchState,
  type ExitTicket,
  type LessonContract,
  type LessonReport,
} from './lesson-contract';
import { buildTeachingClosureProposal, type TeachingClosureProposal } from './teaching-closure-proposal';
import { fenceLearnerMessagesForModel } from './input-fence';
import { memoryTraceService } from '../memory/memory-trace.service';
import { judgeWarmupRecallByDecisionModel } from './teaching-turn-decision.service';
import { recordMisconceptions, rerouteMisconceptionConceptKey } from '../learner/misconception-ledger.service';
import { simulatedNowOr } from '../virtual-lab/simulation-clock-context';
import { parseSessionArtifacts, resolveCheckpointConceptAttribution, resolveUnderstandingReading } from './checkpoint-shared';
import { applyVoidPendingCheckpoint } from './checkpoint-void';
import {
  promoteSupplementSlot,
  fetchSupplementMaterial,
  fetchSupplementMaterialSync,
  supplementStatusForScenario,
  supplementSyncPlan,
  planStudentLinkRead,
  readStudentLink,
  buildSupplementPayload,
  type SupplementSlot,
  type SupplementSyncOutcome,
} from './teaching-supplement.service';
import { getRequestContext } from '../../gateway/api-gateway/context';
import { CHECKPOINT_MAX_ATTEMPTS, normalizeForKeywordMatch } from './checkpoint-shared';
import {
  TeachingCheckpoint,
  checkpointForMessageResult,
  getPendingCheckpoint,
  inheritTeachingState,
  isCheckpointAnswerAlreadyGiven,
  isDuplicateCheckpointQuestion, normalizeCheckpointWithTelemetry,
  isCheckpointRetryCoolingDown,
  hasOnlyAlreadyFailedGaps,
  recordAnchorProbeResult,
  recordCheckpointAttemptEvidence,
  recordCheckpointResultEvidence,
  resolveAnchorProbeTarget,
  resolveCheckpointConsumption,
  shouldEmitCheckpoint,
  } from './teaching-checkpoint';
import { resolveCheckpointPrediction } from './checkpoint-prediction';
import {
  markWarmupAsked,
  mergeWarmupOutcomes,
  resolveTurnMemoryWarmup,
} from './teaching-warmup';
import {
  LearnStage,
  buildClassroomContext,
  buildClassroomEvent,
  buildLearnerStateContext,
  buildPathBackgroundContext,
  buildTeachingControlContext,
  determineNextStage,
  extractTeachingStateMetrics,
  withTimeoutSignal,
} from './teaching-classroom-flow';
import {
  KnowledgePointStatus,
  cloneKnowledgePoints,
  hasPrematureNextStepLanguage,
  normalizeFrozenKnowledgeState,
  normalizeKnowledgePoints,
  promoteCheckpointMastery,
} from './teaching-knowledge-state';
import { pickPeerStrategy, collectPeerHistory, ensureConfusionMaterialOnScreen } from './teaching-session-views';
import { generateTeachingVisual, buildVisualOpportunity, detectExerciseLeakInReply, detectArgumentClassificationAsk, hasDanglingFigureReference, stripDanglingFigureReferences, paletteOfSubject, shouldEmitFigureAmong, figureRestatesReply, stripInLessonAnnotations, maskFigureForQuestion, resolveFigureMaxPerSession, collectFigureNumbers, collectReplyNumbers, figureNumbersFightReply } from './teaching-visual.service';
import { isArgumentClassificationTask } from './teaching-argument-task';
import { applyTurnFigureAnswerGate, type BoardAnswerSource } from './board-answer-leak';

import type { ProcessStudentMessageOptions } from './AITeachingCoordinator';
import { normalizeTaskTypeForMetrics } from './AITeachingCoordinator';
import { emitEarlyReplyDelta } from './teaching-stream-emit';
import { learningStateService, type LearningStateMetrics } from '../learning/learning-state.service';
import type { TeachingSessionMessage } from './TeachingSessionRepository';
import type { TeachingTurnOutput } from '../../skills/teaching-turn';
import { evaluateTeachingTurn } from './teaching-turn-evaluation';
import { resolveTurnPhaseView } from './teaching-turn-phase';
import { runTeachingReplyGuards } from './teaching-turn-reply-guards';
import {
  describeCorrectAnswer,
} from './checkpoint-feedback-guard';
import { assessAdjacentRepetition, findPreviousAssistantReply } from './teaching-repetition-guard';
import { decideBoardIntent, numbersOnBoard, shouldSkipExampleRefresh, mergeCorrectionNotes, buildCorrectionDirective, collectTurnBoardFaceText, type BoardCorrectionNote } from './board-intent';
import { applyBoardOp } from './board-controller';
import { BOARD_DESIGN_BASE_INSTRUCTION, boardPromptInputForTeacher, decideBoardAttachment, isDegenerateFirstBoard, openBoard, studentVisibleBoard, type BoardState } from './board-state';
import { designBoard } from './teaching-board-design.service';
import { enqueueTurnObservation } from './teaching-observer.service';
import {
  gapKcsFromEvaluation,
  lessonPhaseSummary,
  normalizeLessonPhaseState,
  settleLessonPhase,
  type LessonPhaseState,
} from './lesson-phase';
import {
  BOARD_DESIGN_MAX_ATTEMPTS,
  BOARD_LESSON_PLAN_INSTRUCTION,
  boardSegmentCount,
  isAxisCompatible,
  resolveBoardMaterial,
  revealBoardTo,
} from './board-lesson';
import { planVisualFigure, intentFromOpportunity, shouldDeferWholeStructureFigure } from './visual-planner';
import { extractTeacherNumberBindings, maskMismatchedBoardNumberLabels } from './board-intent';
import { recordDegradation } from '../../skills/degradation-telemetry';
import type { ReplanAdvisory } from './ReplanAdvisoryService';
import {
  buildTeachingTurnInput,
  extractPeerDebug,
  extractTeachingOutput,
  extractTeachingPromptDebug,
  requireTeachingRevision,
} from './teaching-turn-shared';
import {
  ensureCheckpointQuestionVisible,
  assertLearnerTurnInput,
  buildUpdatedMessages,
  gradePendingExitTicket,
  buildContractGapDirective,
  stripLearnerNarrationOpening,
  figureGateSnapshot,
} from './teaching-turn-preparation';

export async function commitTeachingTurn(ctx: Record<string, any>): Promise<{ result: any; committed: boolean }> {
  const { sessionId, session, message, options, context, hasLearnerImages, operationClaim, deferredEvidence, isResumeContinue, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, previousBranchState, previousLessonReport, exitTicketTurn, exitTicketState, exitTicketHistory, exitTicketAttempts, exitTicketVerdict, exitTicketGradedThisTurn, exitTicketFormatMiss, contractGap, contractGapDirective, independentGapKcs, turnMemoryWarmup, supplementPromotion, effectiveInitialKnowledgeState, frozenKnowledgeState, linkPlan, resumedEvent, submittedCheckpoint, submittedCheckpointAttempts, checkpointCorrectAnswer, exitTicketCorrectAnswer, turnInput, supplementStatus, deferWholeStructureFigure, opportunityForTurn, studentLinkPayload, studentLinkStatus, studentLinkReadAttempted, turnStartedAt, turnResult, turnRuntimeEnvelope, rawTeachingOutput, promptDebug, supplementSyncOutcome, supplementSyncSlot, supplementSyncPayload, evaluation, previousClassroomStage, peerTriggered, effectiveLearnerMessage, peerMessage, peerStrategy, peerFollowUpQuestions, peerDebug, peerRuntimeEnvelope, nextStageDecision, learnerStateContext, classroomContext, classroomEvents, stageHistory, lastStage, teachingControlContext, narratedReply, deliveredSupplement, assistantMessage, teachingOutput, effectiveTeachingOutput, board, boardDesignFailures, boardDesignAttempts, phaseView, phaseState, completionReady, visualIntent, boardAttached, boardAttachmentReason, figureGateResult, boardReachesStudent, lastCorrectionNotes, storedBoard, taskChanged, boardLessonPlan, contractEvaluation, lessonEvidence, branchDecision, teachingTurns, envelopeCompletionSignal, completionAlignment, lessonPhaseEnabled, rawPoints, warmupOutcomes, pendingItems, completionTargets, endIntent, correctionNotesChanged, mergedCorrectionNotes, closureGate, closureRepeatStreak, forcedCompletionLoopBreak, masteryDegrade, mergedKnowledge, studentNeed, recovered, checkpointAttempt, completionPath, avgTargetProgress, anchorTarget } = ctx;
  const { boardForTurn } = ctx;
  const schemaHypothesis = ctx.schemaHypothesis as { active: boolean; sinceMessages?: number } | undefined;
  let committed = false;
  // 课堂报告（每回合都写）：前端契约卡实时显示「已覆盖/独立证据/停车区」，
  // 结课时 wrapup/结算响应直接复用同一份，不另算一遍。
  const lessonReport = buildLessonReport({
    contract: lessonContract,
    evaluation: contractEvaluation,
    evidence: lessonEvidence,
    branchState: branchDecision.state,
    teachingTurns,
    exitTicket: exitTicketState,
  });

  const persistedMessages = [...updatedMessages, assistantMessage];
  const previousMetrics = extractTeachingStateMetrics(previousTeachingState)
    || learningStateService.coerceMetrics(context.learningState)
    || null;
  
  // 将扩展的 taskType 映射到基础的 4 种类型
  const normalizedTaskType = normalizeTaskTypeForMetrics(context.taskType);
  
  const currentState = learningStateService.calculateRuntimeState(previousMetrics, {
    difficulty: Math.max(1, Math.min(10, teachingOutput.analysis.levelScore + 2)),
    cognitiveLoad: Math.max(1, Math.min(10, (1 - teachingOutput.analysis.understanding + 0.3) * 8)),
    efficiency: teachingOutput.analysis.engagement,
    timeSpent: 1,
    expectedTime: 15,
    completionRate: 1,
    taskType: normalizedTaskType,
  });

  const persistedWarmupPlan =
    parseSessionArtifacts(session.teachingState).memoryWarmup || context.memoryWarmup;
  let effectiveWarmupOutcomes = warmupOutcomes;
  if (persistedWarmupPlan && warmupOutcomes.length === 0 && pendingItems > 0) {
    const askedEarlier = (persistedWarmupPlan.items || []).filter((item: any) => item?.askedAt && !item?.outcome?.status);
    const answeredCandidates = askedEarlier.filter((item: any) => (session.messages || []).some((msg: any) => {
      if (msg?.role !== 'user') return false;
      const at = Date.parse(String(msg.timestamp || ''));
      return Number.isFinite(at) && at > Date.parse(String(item.askedAt));
    }));
    const targetItem = answeredCandidates[0];
    const learnerReplyText = String(effectiveLearnerMessage || message || '').trim();
    if (targetItem?.conceptKey && learnerReplyText) {
      const lastAssistant = [...(session.messages || [])].reverse().find((m: any) => m?.role === 'assistant');
      const recoveredRecall = await judgeWarmupRecallByDecisionModel({
        conceptName: String(targetItem.label || targetItem.conceptKey),
        teacherPrompt: String(lastAssistant?.content || ''),
        learnerReply: learnerReplyText,
      }).catch(() => null);
      if (recoveredRecall) {
        effectiveWarmupOutcomes = [{ conceptKey: targetItem.conceptKey, recall: recoveredRecall }];
        logger.info('[AITeaching] 决策模型补回丢失的温故结果', {
          sessionId,
          conceptKey: targetItem.conceptKey,
          recall: recoveredRecall,
        });
      }
    }
  }

  const turnState: Record<string, any> = {
    ...currentState,
    analysis: effectiveTeachingOutput.analysis,
    strategies: effectiveTeachingOutput.pedagogy.strategies,
    completionCandidate: completionReady,
    peerTriggered,
    learnerStateContext,
    classroomContext,
    classroomEventHistory: classroomEvents.slice(-40),
    stageHistory,
    teachingControlContext,
    lastRuntimeEnvelope: turnRuntimeEnvelope,
    lastBusinessPhase: turnRuntimeEnvelope?.businessState?.phase || null,
    envelopeCompletionSignal: !!envelopeCompletionSignal,
    completionAlignment,
    lastPeerRuntimeEnvelope: peerRuntimeEnvelope,
    sessionArtifacts: {
      ...parseSessionArtifacts(session.teachingState),
      // 学生链接独立配额计数（2026-11-23）：按**抓取尝试**记账（失败也占额，防重试风暴），
      // 上限 STUDENT_LINK_MAX_PER_LESSON；不与 control.supplement 的每课 1 次混用
      ...(studentLinkReadAttempted
        ? { linkReadCount: Number(sessionArtifacts.linkReadCount || 0) + 1 }
        : {}),
      // 共享白板：任务级持久板书（跨轮保留；换任务时由上方 load 逻辑丢弃）
      board: board ?? null,
      // 阶段协议：板书没画出来时的已失败次数（画出来后恒为 0），用于点名/建构阶段的有限重试
      ...(lessonPhaseEnabled ? { boardDesignAttempts: boardDesignFailures } : {}),
      // 白板 revision 历史（2026-11-13 课堂评审 7/7 实证）：教师逐轮「板上左栏第 N 行」类指认
      // 需要能回放学习者当时看到的板面。此前只存最终 revision，评审/裁判在证据面无法定位被指
      // 对象（referee 误报 TEACHING_BOARD_UNVERIFIABLE、课堂评审误报 BOARD_DANGLING）。
      // 按 revision 变更追加快照（学习者可见面 maskedSpec），上限 40 版，只增证据不改行为。
      boardHistory: (() => {
        const prev = parseSessionArtifacts(session.teachingState).boardHistory as
          | Array<{ revision: number; at: string; kind: string; spec: Record<string, unknown> }>
          | undefined;
        const history = Array.isArray(prev) ? [...prev] : [];
        if (!board?.figure) return history;
        const last = history[history.length - 1];
        if (last && last.revision === board.revision) return history;
        history.push({
          revision: board.revision,
          at: new Date().toISOString(),
          kind: board.figure.kind,
          spec: board.figure.maskedSpec,
        });
        return history.slice(-40);
      })(),
      initialKnowledgeState: effectiveInitialKnowledgeState,
      // 课堂契约/支线/报告（2026-11-19）：契约稳定；支线预算与停车区逐回合更新；报告供前端实时展示。
      lessonContract,
      branchState: branchDecision.state,
      lessonReport,
      // 课末终检（2026-11-19）：当前题 + 历史（用于结课报告/复判追踪）
      exitTicket: exitTicketState,
      exitTicketHistory,
      // 认知对话建构语义证据（2026-12-14）：自然对话中的实质原话证据，跨回合持久化
      dialogueEvidence: ctx.evaluation.dialogueEvidence,
      // 课内温故：① 标记"模型真的问出来了"（含 review/pending——问过 ≠ 有结果）
      // ② 合并实测结果；计划其余部分原样保留（含负担预算与积压计数）
      ...(() => {
        if (!persistedWarmupPlan) return {};
        const asked = markWarmupAsked(persistedWarmupPlan, rawPoints, new Date().toISOString());
        const merged = effectiveWarmupOutcomes.length > 0
          ? mergeWarmupOutcomes(asked, effectiveWarmupOutcomes, new Date().toISOString())
          : asked;
        // 采样率可观测（2026-09-17）：结构化通道是温故结果的唯一可靠来源，
        // 因此"模型报了几条 / 代码落地几条 / 丢弃几条"必须留痕——否则丢样本只能靠事后猜。
        if (Array.isArray(rawTeachingOutput?.control?.warmupOutcomes) && rawTeachingOutput.control.warmupOutcomes.length > 0) {
          const reported = rawTeachingOutput.control.warmupOutcomes.length;
          const settled = (merged?.items || []).filter((item) => item?.outcome?.status).length;
          logger.info('[AITeaching] 温故结构化结果', {
            sessionId,
            reported,
            extracted: warmupOutcomes.length,
            settled,
            dropped: reported - warmupOutcomes.length,
            recalls: rawTeachingOutput.control.warmupOutcomes.map((entry: any) => entry?.recall ?? null),
          });
        } else if (pendingItems > 0 && effectiveWarmupOutcomes.length === 0) {
          // 有待回捞点却没报结构化结果 → 可能是"这轮刚问、学生还没答"（正常），也可能是真丢样本。
          // 只在**学生确有机会作答**时告警：该点此前已被问过（askedAt）且其后有学生发言。
          const askedEarlier = (persistedWarmupPlan.items || []).filter((item: any) => item?.askedAt && !item?.outcome?.status);
          const hadAnswerChance = askedEarlier.some((item) => (session.messages || []).some((message) => {
            if (message?.role !== 'user') return false;
            const at = Date.parse(String(message.timestamp || ''));
            return Number.isFinite(at) && at > Date.parse(String(item.askedAt));
          }));
          if (hadAnswerChance) {
            logger.warn('[AITeaching] 学生已作答但模型未报 control.warmupOutcomes（温故结果丢失）', {
              sessionId,
              pendingItems,
            });
          }
        }
        return merged ? { memoryWarmup: merged } : {};
      })(),
      // 冻结的收束目标集：只增一次，后续回合沿用（防止目标集随模型新增/改名膨胀）
      completionTargets,
      // 教师补充槽（批次 E）：① 同轮同步复调成功 → 直写 delivered 槽（2026-11-23），不再走
      // 后台采集；② 晋升结果落槽（delivered/expired）；③ 本轮新请求且同步未成（失败/超时/闭卷
      // 之外的回落）→ 既有异步链：写 requested + fire 后台采集入库。
      // 采集产物进资料库（持久）；槽位流转全部随回合同事务写，无中途并发写。
      ...(() => {
        const existing = sessionArtifacts.supplement as SupplementSlot | undefined;
        if (supplementSyncSlot) {
          // 同步复调已在本轮交付：二段输出若再带 supplement 请求也在此被拦（每 session ≤1 次）
          return { supplement: supplementSyncSlot };
        }
        if (supplementPromotion.slot && supplementPromotion.slot !== existing) {
          return { supplement: supplementPromotion.slot };
        }
        const request = effectiveTeachingOutput?.control?.supplement
          || rawTeachingOutput?.control?.supplement;
        if (request?.topic && !existing) {
          const slot: SupplementSlot = {
            status: 'requested',
            topic: request.topic,
            query: request.query || request.topic,
            requestedAt: new Date().toISOString(),
            requestedTurn: updatedMessages.length,
          };
          runBackgroundTask('teaching.material-supplement', async () => {
            const outcome = await fetchSupplementMaterial(session.userId, slot.topic, slot.query);
            if (outcome.ok && outcome.materialId) {
              // 槽位回写（全量测试报告 #28）：晋升按采集链自己选中的 id 直取，不再依赖
              // 「查询词 × 网页标题」模糊匹配（实测两例全败：CPA 分值查询 →《22年CPA的调分规则来了》）。
              const written = await teachingSessionRepository
                .patchSessionSupplementMaterial(
                  sessionId,
                  { requestedAt: slot.requestedAt },
                  { materialId: outcome.materialId, sourceUrl: outcome.sourceUrl ?? null }
                )
                .catch((error) => {
                  logger.warn('[AITeaching] 补充材料槽位回写失败（fail-open，晋升退回标题匹配）', {
                    sessionId,
                    error: error instanceof Error ? error.message : String(error),
                  });
                  return false;
                });
              logger.info('[AITeaching] 补充材料已入库并回写槽位', {
                sessionId,
                materialId: outcome.materialId,
                written,
              });
              return;
            }
            logger.warn('[AITeaching] 教师补充资料采集失败（fail-open，槽位靠轮次超时过期）', {
              sessionId,
              topic: slot.topic,
              error: outcome.error,
            });
          });
          logger.info('[AITeaching] 教师补充请求已受理', {
            sessionId,
            topic: slot.topic,
            turn: slot.requestedTurn,
          });
          return { supplement: slot };
        }
        return {};
      })(),
      pathBackgroundContext: sessionArtifacts.pathBackgroundContext || buildPathBackgroundContext(context),
      // 2026-12-13 前缀缓存冻结：首轮将稳定画像/洞察/预测按 taskId 冻结落库，
      // 同课后续轮次直接复用，消除 60s 快照刷新与检查点 evidence 变动引起的 system 前缀漂移。
      frozenTeachingPrefix: (() => {
        const existing = (sessionArtifacts as { frozenTeachingPrefix?: { taskId?: string } }).frozenTeachingPrefix;
        if (existing && String(existing.taskId || '') === String(session.taskId)) return existing;
        const proj = context.learnerProjection;
        if (!proj || typeof proj !== 'object') return existing ?? null;
        const { liveState: _live, taskDifficulty: _diff, ...learnerProjectionStable } = proj as Record<string, unknown>;
        return {
          taskId: String(session.taskId),
          learnerProjectionStable,
          learnerInsights: context.learnerInsights ?? null,
          learnerPrediction: context.learnerPrediction ?? null,
        };
      })(),
      endReason: endIntent.isEndIntent
        ? 'learner-requested-end'
        : completionReady
          ? 'completion-candidate'
          : parseSessionArtifacts(session.teachingState).endReason,
    },
    };
    // 继承上一回合顶层状态后再覆盖本回合字段：否则 pendingCheckpoint / lastCheckpointTurn /
    // checkpointHistory 会在每次重建时丢失（18 号报告 N2）。
    const teachingState: Record<string, any> = inheritTeachingState(previousTeachingState, turnState);
    // 纠正语境持久化（修复批 7）：teachingState 本体在此才构建，误解假设名单在此落
    if (correctionNotesChanged) {
      teachingState.lastCorrectionNotes = mergedCorrectionNotes;
    }

    // 收口闭合门禁计数：延迟发生时 +1（跨回合继承）。
    // 计数分两口：全会话累计（绝对上限）+ 同一题累计（同题重复上限）。换新题时重置同题计数，
    // 避免早期旧题耗尽预算后，后面新抛出的末问被直接收掉（外部审计 P0-2）。
    if (closureGate.defer) {
      const sameQuestion = !!closureGate.questionKey
        && closureGate.questionKey === String(previousTeachingState.completionDeferralQuestion || '');
      teachingState.completionDeferrals = (Number(previousTeachingState.completionDeferrals) || 0) + 1;
      teachingState.completionDeferralQuestion = closureGate.questionKey;
      teachingState.completionDeferralQuestionCount = sameQuestion
        ? (Number(previousTeachingState.completionDeferralQuestionCount) || 0) + 1
        : 1;
      if (closureGate.capGrace) teachingState.completionCapGraceUsed = true;
    }

    // 收尾循环打断：streak 跨回合继承；强制放行过的课，收束入口（evaluateSessionClosable）
    // 依 closureLoopBreakReleased 同步放行，避免「引擎放完成、confirm_task 409」的僵局。
    teachingState.closureRepeatStreak = closureRepeatStreak;
    if (forcedCompletionLoopBreak) teachingState.closureLoopBreakReleased = true;
    // 结构化「本轮在等学员作答」声明（2026-12-07）：收束入口只认它 + pendingCheckpoint 这类
    // 结构化状态，不扫回复正文里的问号/祈使句（反问、寒暄会误触 409）。
    //
    // 2026-12-10：模型声明就是唯一裁决——代码不再用正文二次纠正它（旧实现「采纳了作答且正文
    // 没有新请求就清掉」本身又是一道关键词门）。模型侧的一致性由提示词硬约束承担：
    // 已采纳作答且不再索取新产出时必须置 false，仍在等作答时必须置 true。
    teachingState.awaitingLearnerResponse = teachingOutput.control?.awaitingLearnerResponse === true;

    // #48 P-22：掌握下降计数跨回合累加（本轮 0 次也保留上一轮计数，不清零）
    if (masteryDegrade.count > 0) {
      teachingState.masteryDegradeCount =
        (Number(previousTeachingState.masteryDegradeCount) || 0) + masteryDegrade.count;
      teachingState.lastMasteryDegrades = masteryDegrade.concepts.slice(0, 5);
    }

    // 检查点产生：teaching-turn 可选输出 control.checkpoint，按规则落库为 pendingCheckpoint
    const checkpointCandidate = teachingOutput.control.checkpoint;
    // 题面可见性（外部审计 P0-4）：检查点题面只存在 pendingCheckpoint，不写进教师回复时，
    // 学习者历史/逐字稿里会出现「学生回答了一道从未出现过的题」。所有会更新 pendingCheckpoint
    // 的路径（新出题 / 答错重出题）都必须把题面补进本轮可见回复，已包含则不重复。
    const applyCheckpointQuestionVisibility = (question: string | null | undefined) => {
      if (!question) return;
      const visibleWithQuestion = ensureCheckpointQuestionVisible(assistantMessage.content, question);
      if (visibleWithQuestion === assistantMessage.content) return;
      assistantMessage.content = visibleWithQuestion;
      teachingOutput.reply = visibleWithQuestion;
      effectiveTeachingOutput.reply = visibleWithQuestion;
    };
    // 出题时机与频次只有一个权威：shouldEmitCheckpoint（单焦点通关守门员，2026-11-11 第二刀）。
    // 引擎侧不再维护「节奏票」——旧 checkpointRhythmMinTurns 会把理解度 <0.6 加速到 2 条消息，
    // 与「学生懵时给支架不弹卡」直接冲突。下面只保留与编排层同向的结构兜底。
    const pendingBeforeTurn = previousTeachingState.pendingCheckpoint;
    // 复述问判定输入（2026-11-13 修复批 4，课堂 ASSESSMENT_REPEAT_RECALL 聚类重评 5/5）：
    // 本题答案键是否已在教师已说过的内容（历史回复 + 本轮回复）里逐字出现——是则材料已被
    // 教师贴过标签，本题是对已给口径的复述确认而非迁移检验（可复算口径见
    // isCheckpointAnswerAlreadyGiven）。放在换题面路径之前算好：新发射、就地换题面、
    // 连击抑制三处共用同一个读数。锚题豁免：延迟保持率复测本就是重测已教概念，
    // 按设计是复述——不参与判定、也不留标记（无标记的历史行天然当不了「上一问复述」）。
    const candidateRecallOnLabeled = checkpointCandidate && !anchorTarget
      ? isCheckpointAnswerAlreadyGiven(checkpointCandidate, [
        ...updatedMessages
          .filter((m) => m?.role === 'assistant')
          .map((m) => String((m as { content?: unknown }).content ?? '')),
        teachingOutput.reply,
        // 布题轮板书面（修复批 10-D1，交流体验评审 §19.2#1 答案提前暴露）：本轮随消息下发的
        // 板面/配图也算「教师已贴标签的面」——u04 实证板书挂「净占用现金 830」而教师四轮追问
        // 「报净额」，答案一直在学生视野内，题只能走过场。板面文本并入扫描源后，此类检查点
        // 与答案已说破的检查点走同一条复述问链（标记 + 连击抑制 + wrapup 证据门）。
        collectTurnBoardFaceText(assistantMessage?.figures),
      ])
      : { recall: false as const };
    // 板面源单独命中时打遥测留痕（不做板面重绘——误伤教师合法中间数的风险大于单例收益，
    // 修复批 10 只做「标记进复述链」；若后续批次水位不降再升级为布题轮板书遮蔽杠杆）。
    const recallOnBoardFace = checkpointCandidate && !anchorTarget
      ? isCheckpointAnswerAlreadyGiven(
        checkpointCandidate,
        collectTurnBoardFaceText(assistantMessage?.figures),
      )
      : { recall: false as const };
    if (recallOnBoardFace.recall) {
      logger.info('[AITeaching] 布题轮板面携带本题答案键（答案提前暴露），检查点按复述问标记', {
        sessionId,
        taskId: session.taskId,
        matched: String(recallOnBoardFace.matched ?? '').slice(0, 80),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-checkpoint',
        faultCategory: 'MODEL_OUTPUT_REWRITTEN',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['checkpoint.answerKey'],
        mitigationApplied: 'flag-answer-on-board-face',
        rootCauseMessage: `checkpoint answer key visible on board face this turn: ${String(recallOnBoardFace.matched ?? '').slice(0, 160)}`,
      });
    }
    // 作废通道：语义边界与两条护栏见 ./checkpoint-void.ts；作废不授权本轮出题，出题时机只认 controls.emitCheckpoint。
    const voidedPendingCheckpoint = teachingOutput.control?.voidCheckpoint === true && !submittedCheckpoint && !!pendingBeforeTurn;
    if (voidedPendingCheckpoint && pendingBeforeTurn) {
      applyVoidPendingCheckpoint(teachingState, pendingBeforeTurn, session.id);
    }
    // #50：答错重答时若模型给出了新题面，替换 pendingCheckpoint 的内容（保留 cpId，
    // 因此重答上限仍按同一检查点累计），而不是把旧题原样再发一遍。
    // 作废回合不做这种「就地换题面」：那道题已被撤销，绝不能让旧 cpId 带着新题面复活
    //（否则 voided 留痕与一道复活的旧题同时存在）。模型若同时给了新题面，本轮也不落库——
    // 出题闸的待答票（pending 仍在）会拦下它；新题留到后续满足出题时机的回合。
    // 阶段协议下一题一 id：答错不再「就地换题面、保留 cpId」——那会让同一 id 先后挂着不同题面与不同答案键，
    // 账本把新题的首答记成重答，独立证据永久丢失（实录 caseA）。补测由阶段机在下一个检查阶段安排。
    if (!phaseView && !voidedPendingCheckpoint && pendingBeforeTurn && checkpointCandidate?.question) {
      const changedQuestion = normalizeForKeywordMatch(pendingBeforeTurn.question) !== normalizeForKeywordMatch(checkpointCandidate.question);
      if (changedQuestion && !isDuplicateCheckpointQuestion(previousTeachingState.checkpointHistory, checkpointCandidate)) {
        const replacementCheckpoint = normalizeCheckpointWithTelemetry({
          ...pendingBeforeTurn,
          question: checkpointCandidate.question,
          ...(checkpointCandidate.options ? { options: checkpointCandidate.options } : {}),
          ...(checkpointCandidate.correctOptionIds ? { correctOptionIds: checkpointCandidate.correctOptionIds } : {}),
          ...(checkpointCandidate.expectedKeywords ? { expectedKeywords: checkpointCandidate.expectedKeywords } : {}),
          ...(checkpointCandidate.hint ? { hint: checkpointCandidate.hint } : {}),
          // 复述问标记随换题面重算（修复批 4）：就地换题面后旧标记可能失真——按新题面/新答案键
          // 重算；新题已非复述时剥掉旧标记，保证历史行里「上一问复述」读数可复算。
          ...(candidateRecallOnLabeled.recall ? { answerAlreadyGiven: true as const } : {}),
        }, pendingBeforeTurn.type);
        if (!candidateRecallOnLabeled.recall) {
          delete (replacementCheckpoint as { answerAlreadyGiven?: unknown }).answerAlreadyGiven;
        }
        teachingState.pendingCheckpoint = replacementCheckpoint;
        // 重出题同样要保证新题面在可见回复里（否则学员下一轮答的是一道历史里没有的题）
        applyCheckpointQuestionVisibility(checkpointCandidate.question);
      }
    }
    // 同题复问抑制（TONIGHT-BROAD-2026-10-07 宽域 C 轨缺陷②）：候选题面与本会话**已出过**的题面
    // 归一后同文（学生已答过/跳过这道题）→ 本回合抑制该检查点，只打遥测；课堂照常继续、绝不阻塞。
    // 与「答错保留、答对消费」既有语义兼容：只少问第二遍同题，pendingCheckpoint 消费/重答链路不动。
    const checkpointEmissionEligible = !submittedCheckpoint
      && !completionReady
      && !endIntent.isEndIntent
      && !!checkpointCandidate
      // 出题时机**只有一个权威**：编排层的 controls.emitCheckpoint（由 shouldEmitCheckpoint 按
      // 单焦点收口条件算出，teaching-turn-shared.ts 注入本轮模型输入）。为 false 时本轮**任何**
      // checkpoint 都不落库——引擎不再自带节奏旁路，作废回合也不例外。
      && turnInput.controls?.emitCheckpoint === true
      // 待答票：本轮若已有待答检查点（作废被撤销前它就在），不得再落新题。
      && !previousTeachingState.pendingCheckpoint;
    const duplicateCheckpointQuestion = checkpointEmissionEligible
      && isDuplicateCheckpointQuestion(previousTeachingState.checkpointHistory, checkpointCandidate);
    if (duplicateCheckpointQuestion) {
      const duplicatedQuestion = String(checkpointCandidate?.question ?? '');
      logger.info('[AITeaching] 检查点题面与本会话已出过的题面重复（归一后同文），本回合抑制该检查点', {
        sessionId: session.id,
        question: duplicatedQuestion.slice(0, 80),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-checkpoint',
        faultCategory: 'CHECKPOINT_SUPPRESSED',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['checkpoint.question'],
        mitigationApplied: 'suppress-duplicate-checkpoint',
        rootCauseMessage: `duplicate checkpoint question (normalized) vs session checkpointHistory: ${duplicatedQuestion.slice(0, 200)}`,
      });
    }
    // 复述问门槛（修复批 4）：「上一问是对已贴标签材料的复述确认」且「本问又复述已给答案」
    // → 连续复述，本回合抑制出题。单次复述仍放行（提示词 rule 243 已定迁移为默认形态，
    // 代码只断连击）。抑制只跳过落库，不写 lastCheckpointConcept、不改回复：焦点下回合
    // 可重试换迁移新情形，自愈不阻塞。
    const previousCheckpointWasRecall = (() => {
      const historyRows = Array.isArray(previousTeachingState.checkpointHistory)
        ? previousTeachingState.checkpointHistory
        : [];
      const lastAnsweredRow = [...historyRows].reverse().find((row: any) => row?.voided !== true);
      return lastAnsweredRow?.answerAlreadyGiven === true;
    })();
    const recallRepeatSuppressed = checkpointEmissionEligible
      && !duplicateCheckpointQuestion
      && previousCheckpointWasRecall
      && candidateRecallOnLabeled.recall;
    if (recallRepeatSuppressed) {
      logger.info('[AITeaching] 连续复述问拦截：上一问已是对已贴标签材料的复述确认，本问答案键又在教师内容里逐字出现，本回合抑制出题', {
        sessionId: session.id,
        matched: (candidateRecallOnLabeled.matched ?? '').slice(0, 80),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-checkpoint',
        faultCategory: 'CHECKPOINT_SUPPRESSED',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['checkpoint.question'],
        mitigationApplied: 'suppress-consecutive-recall-checkpoint',
        rootCauseMessage: `consecutive recall checkpoint: answer key already stated verbatim by teacher (matched: ${(candidateRecallOnLabeled.matched ?? '').slice(0, 120)})`,
      });
    }
    let checkpointEmittedThisTurn = false;
    if (checkpointEmissionEligible && !duplicateCheckpointQuestion && !recallRepeatSuppressed) {
      // 课堂阶段协议：题目考核的知识点由阶段机点名（契约缺口按顺序轮转）。模型声明的考点不在缺口
      // 集合里（或没声明）时以阶段机为准——此前不校验，模型一直围绕当前焦点出题，缺口 KC 永远悬空。
      if (phaseView?.targetKc) {
        const declaredConcept = String(checkpointCandidate.conceptName ?? '').trim();
        const declaredIsGap = phaseView.gapKcs
          .some((name) => normalizeForKeywordMatch(name) === normalizeForKeywordMatch(declaredConcept));
        if (!declaredIsGap) checkpointCandidate.conceptName = phaseView.targetKc;
      }
      checkpointEmittedThisTurn = true;
      const checkpointTitle = checkpointCandidate.question.length > 20
        ? `${checkpointCandidate.question.slice(0, 20)}…`
        : checkpointCandidate.question;
      // 概念归属（F1 修复轮 a，R1 H2：全库 0/5955 无归属）：普通检查点带上当前教学点的知识身份——
      // 模型输出无键，用当前点名字的确定性派生键并标注 source='derived'。锚题探针不带：
      // 其归属由 anchorConceptKey 承载，且纪律 2 禁止锚题结果改写掌握，不得经本通道进聚合。
      // 兜底（EPOCH2 发现 #2 收尾）：模型漏报 currentPoint 时用看板首个点名近似——
      // 此前直接 null，产生无归属检查点（证据无键、无法参与概念聚合）。
      // 2026-11-11 第二刀补第三层兜底：本轮 output.knowledge 为空但会话最近一条教学消息带
      // knowledgePoint/knowledgePoints 时，沿用该点名。课堂实证（合同案例）出现 pending 无归属
      // → checkpointHistory 无 conceptName → 单焦点守门员匹配不到，同一焦点可反复出题。
      const latestSessionPointName = (() => {
        for (let i = updatedMessages.length - 1; i >= 0; i -= 1) {
          const message = updatedMessages[i] as { knowledgePoint?: unknown; knowledgePoints?: unknown };
          const direct = typeof message?.knowledgePoint === 'string' ? message.knowledgePoint.trim() : '';
          if (direct) return direct;
          const points = Array.isArray(message?.knowledgePoints) ? message.knowledgePoints as Array<{ name?: unknown }> : [];
          const lastName = points.map((point) => (typeof point?.name === 'string' ? point.name.trim() : '')).filter(Boolean).pop();
          if (lastName) return lastName;
        }
        return '';
      })();
      const checkpointConcept = anchorTarget
        ? null
        // 模型显式声明的考点优先（2026-11-19）：契约缺口轮会点名核心 KC，声明值让证据落对账，
        // 不再一律按「当前教学点」近似（真课实证：契约外的点拿走检查点归属，核心 KC 永远缺证据）。
        : resolveCheckpointConceptAttribution(effectiveTeachingOutput.control?.checkpoint?.conceptName)
          ?? resolveCheckpointConceptAttribution(effectiveTeachingOutput.knowledge.currentPoint)
          ?? resolveCheckpointConceptAttribution(effectiveTeachingOutput.knowledge.points[0]?.name)
          // 2026-11-11 第二刀补第二层：本轮 output.knowledge 为空但合并后的看板有当前焦点时，
          // 用看板最后一个点（追加顺序=当前焦点）。真机两例（盘库/心理）首题无归属即是此因。
          ?? resolveCheckpointConceptAttribution(
            Array.isArray(mergedKnowledge) && mergedKnowledge.length
              ? mergedKnowledge[mergedKnowledge.length - 1]?.name
              : ''
          )
          ?? resolveCheckpointConceptAttribution(latestSessionPointName);
      teachingState.pendingCheckpoint = normalizeCheckpointWithTelemetry({
        id: `cp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        type: checkpointCandidate.type,
        title: checkpointTitle,
        question: checkpointCandidate.question,
        ...(checkpointCandidate.options ? { options: checkpointCandidate.options } : {}),
        allowSkip: true,
        ...(checkpointCandidate.hint ? { contextHint: checkpointCandidate.hint } : {}),
        // 答案键（服务端保存，客户端投影会剥离）：用于代码裁决，保证"对错"不来自模型自评
        ...(checkpointCandidate.correctOptionIds?.length ? { correctOptionIds: checkpointCandidate.correctOptionIds } : {}),
        ...(checkpointCandidate.expectedKeywords?.length ? { expectedKeywords: checkpointCandidate.expectedKeywords } : {}),
        // 概念归属（F1-a）：失败证据据此挂到概念，掌握聚合与误解路由才有可用键
        ...(checkpointConcept
          ? {
              conceptName: checkpointConcept.conceptName,
              conceptKey: checkpointConcept.conceptKey,
              conceptSource: checkpointConcept.conceptSource,
            }
          : {}),
        // 锚题标记（Q13/B4 独立证伪；Q8 延迟保持率复测）：本轮由代码选定锚题目标时打标，
        // 随 inheritTeachingState 跨回合继承；不含答案键，因此 stripCheckpointAnswerKeys 会原样保留
        ...(anchorTarget
          ? {
              purpose: 'anchor' as const,
              anchorConceptKey: anchorTarget.conceptKey,
              anchorExpectedBelief: anchorTarget.expected,
              anchorKind: anchorTarget.kind ?? 'independent',
              ...(anchorTarget.kind === 'delayed' && Number.isFinite(anchorTarget.intervalDays)
                ? { anchorIntervalDays: anchorTarget.intervalDays as number }
                : {}),
            }
          : {}),
        // 复述问标记（修复批 4）：本问答案键已在教师内容里逐字出现 → 留档 true，
        // 提交后随 history 行成为下一题出题门槛的「上一问是否复述型」输入。锚题轮恒不打。
        ...(candidateRecallOnLabeled.recall ? { answerAlreadyGiven: true as const } : {}),
      }, checkpointCandidate.type);
      teachingState.lastCheckpointTurn = updatedMessages.length;
      // 单焦点守门员的发射层记忆：历史行可能无归属（旧 pending 或模型漏报 currentPoint），
      // 记住本次发射的焦点名，下一轮即使 history 匹配不到也能拦住同焦点第二题。
      if (checkpointConcept?.conceptName) teachingState.lastCheckpointConcept = checkpointConcept.conceptName;
      // 题面可见性（外部审计 P0-4）：检查点题面只存在 pendingCheckpoint，不写进教师回复，
      // 于是学习者历史/课程逐字稿里出现「学生回答了一道从未出现过的题」。这里把题面
      // 补进本轮可见回复（已包含则不重复），保证学员、模拟器、导出逐字稿看到同一道题。
      applyCheckpointQuestionVisibility(checkpointCandidate.question);
    }

    let checkpointResolution: { passed: boolean; understanding: number | null; judgedBy: 'code' | 'model-rubric' | 'model-reference' } | undefined;
    if (submittedCheckpoint) {
      const rawUnderstanding = teachingOutput.analysis?.understanding;
      // 无读数记 null，不记 0（2026-11-01）：`Number(null ?? 0)` 会把「不可观测」写成「理解度 0」，
      // 与 checkpoint-shared 的出题节奏/伴学触发是同一处语义混淆。
      const understanding = resolveUnderstandingReading(rawUnderstanding);
      const currentPoint = effectiveTeachingOutput.knowledge.currentPoint?.trim().toLowerCase();
      const modelDerivedPassed = completionReady || !!currentPoint && mergedKnowledge.some(
        (point) => point.name.trim().toLowerCase() === currentPoint && point.status === 'mastered'
      );
      // 独立传感器优先（2026-09-17；2026-11-08 分级判分）：有答案键就按裁决通道——code（答案键
      // 确定性/词面全命中）或 model-rubric（简答词面未全命中后的模型语义复核）——否则退回模型
      // 派生并如实标注来源
      const codeJudgement = options.checkpointJudgement ?? null;
      const judgedBy: 'code' | 'model-rubric' | 'model-reference' = codeJudgement
        ? codeJudgement.judgedBy
        : 'model-reference';
      const passed = codeJudgement ? codeJudgement.passed : modelDerivedPassed;
      const checkpointHistory = Array.isArray(teachingState.checkpointHistory)
        ? [...teachingState.checkpointHistory]
        : [];
      // 与当轮契约复用作答次数、归属和复述标记；次数同时驱动重答上限。
      const sameCheckpointAttempts = checkpointAttempt!.attempts;
      checkpointHistory.push({
        ...checkpointAttempt!,
        // title/type 一并留档（2026-09-17）：此前只记 id/passed，读侧无法知道"没通过的是什么题"
        title: submittedCheckpoint.title,
        type: submittedCheckpoint.type,
        // 同题复问抑制所需（TONIGHT-BROAD-2026-10-07）：落完整题面供归一比对；
        // 历史旧行可能只有 ≤20 字 title，判重时 isDuplicateCheckpointQuestion 回退读 title。
        question: submittedCheckpoint.question,
        // 选项/答案键/学员选择一并留档（2026-10-29 导出补齐）：
        // 此前历史行只留题干，课后报告无法还原 A/B/C/D 与学员选了哪一项。
        // 答案键仍属服务端数据，读侧由 stripCheckpointAnswerKeys 统一剥离，不下发客户端。
        ...(submittedCheckpoint.options?.length
          ? { options: submittedCheckpoint.options.map((option) => ({ id: option.id, text: option.text })) }
          : {}),
        ...(submittedCheckpoint.correctOptionIds?.length
          ? { correctOptionIds: submittedCheckpoint.correctOptionIds.map(String) }
          : {}),
        ...(options.checkpointSubmission?.selectedOptionIds?.length
          ? { selectedOptionIds: options.checkpointSubmission.selectedOptionIds.map(String) }
          : {}),
        passed,
        judgedBy,
        understanding,
      });

      // #96 阈值拟合前置：在判分前解析系统对「该概念已掌握」的预测（ktEstimate 优先，
      // 回落到本回合知识看板），随证据落库；无预测时 null，不猜。
      const prediction = resolveCheckpointPrediction({
        conceptName: submittedCheckpoint.conceptName,
        conceptKey: submittedCheckpoint.conceptKey,
        knowledgePoints: mergedKnowledge,
        ktConceptMastery: teachingOutput.analysis?.ktEstimate?.conceptMastery,
        understanding: Number.isFinite(Number(rawUnderstanding)) ? Number(rawUnderstanding) : null,
      });

      // 检查点结果留痕（learner_evidence）：独立传感器的原始观测，供 §7 P1-1 的成功率带与控制律消费。
      // #173-1①：入队，提交成功后写（此前在提交前 void 写，回滚会留孤儿证据）。
      deferredEvidence.push({
        kind: `checkpoint:result:${submittedCheckpoint.id}`,
        write: () => recordCheckpointResultEvidence(session, submittedCheckpoint, {
          passed,
          judgedBy,
          detail: codeJudgement?.detail ?? null,
          submission: { selectedOptionIds: options.checkpointSubmission?.selectedOptionIds },
          prediction,
        }),
      });

      // 独立锚题探针（Q13/B4）：仅对带 purpose='anchor' 的检查点、且**代码裁决**（纪律 1）时
      // 另写一行 anchor:result 作为"待复核"信号；只标记、不改写掌握/难度/BKT（纪律 2）。
      if (submittedCheckpoint.purpose === 'anchor' && judgedBy === 'code') {
        deferredEvidence.push({
          kind: `anchor:result:${submittedCheckpoint.id}`,
          write: () => recordAnchorProbeResult(session, submittedCheckpoint, passed),
        });
      }

      // 仅答对时消费检查点；答错保留 pendingCheckpoint（同一 cpId 可重答，
      // 前端答错反馈后再次提交不会落入「理解检查不存在或已处理」）。
      // 重答上限（2026-10-03 完结课堂裸审计 P1）：同一 cpId 累计答错达到 CHECKPOINT_MAX_ATTEMPTS
      // 即强制消费——否则同一道题被逐轮原样重发（实测最极端 36 次/节），课堂在同一个确认点上
      // 空转直到 LEARN_AUTO_TURN_CAP 才停。到顶后清掉 pendingCheckpoint，老师可换表征出新题/推进。
      //
      // 2026-12-07 真人测试：没有答案键的简答题（judgedBy='model-reference'）判分只是「模型自评
      // 掌握度」，不是客观对错。这类题一次作答后即消费：否则老师已认可学生答对，卡片却一直挂着，
      // 最后被收束门禁当作「答错未改」拦住完成任务（PBL 实测死路）。证据照常留档，但不计独立证据
      // （lesson-contract 对 model-reference 的独立证据判定不变）。
      const hasObjectiveVerdict = judgedBy !== 'model-reference';
      const { consume: consumeCheckpoint, exhausted: attemptsExhausted } =
        resolveCheckpointConsumption(passed, sameCheckpointAttempts);
      if (consumeCheckpoint || !hasObjectiveVerdict) {
        delete teachingState.pendingCheckpoint;
        const nextSessionArtifacts = { ...parseSessionArtifacts(teachingState) };
        delete nextSessionArtifacts.pendingCheckpoint;
        teachingState.sessionArtifacts = nextSessionArtifacts;
      }
      if (!consumeCheckpoint && hasObjectiveVerdict) {
        // 表征切换指令（2026-10-10 逐字稿评审）：答错保留待重答时，向下一轮模型可见的最近课堂
        // 事件（teaching-turn-shared recentEvents 取尾 5 条）注入换表征指令——原样重发同一道
        // 选择题是评审实测的复读形态（同一题干连出 8 轮才换问法）。
        // 无答案键（model-reference）的题已在上方消费，不再进入重答循环。
        const retryEventHistory = Array.isArray(teachingState.classroomEventHistory)
          ? [...teachingState.classroomEventHistory]
          : [];
        retryEventHistory.push(buildClassroomEvent('checkpoint-retry', '理解检查作答未通过，保留待重答', {
          checkpointId: submittedCheckpoint.id,
          attempts: sameCheckpointAttempts,
          instruction: '学员这次理解检查答错了：下一轮先用一两句话点拨关键区分，再换一种提问形式重问（填空、口述推理、排序、情境应用均可），不要原样重复同一道选择题。',
        }));
        teachingState.classroomEventHistory = retryEventHistory.slice(-40);
      }
      if (attemptsExhausted) {
        logger.info('[teaching-turn] 检查点重答到顶，强制消费 pendingCheckpoint（打破同一题循环）', {
          sessionId,
          checkpointId: submittedCheckpoint.id,
          attempts: sameCheckpointAttempts,
        });
        // H1 失败留痕：到顶强消是「未解决收场」的终局标记——每笔答错已有 checkpoint:result，
        // 此前终局只写日志、测量层不可见（实测重答上限可被绕过 27 次）。只留痕、不改写。
        // #173-1①：同样延后到提交成功后写。
        deferredEvidence.push({
          kind: `checkpoint:attempt:${submittedCheckpoint.id}`,
          write: () => recordCheckpointAttemptEvidence(session, submittedCheckpoint, {
            outcome: 'attempts_exhausted',
            attempts: sameCheckpointAttempts,
          }),
        });
      }
      teachingState.checkpointHistory = checkpointHistory.slice(-20);
      checkpointResolution = { passed, understanding, judgedBy };
      // 独立传感器通过即回写看板（2026-12-04）：此前只进 lessonReport，课堂页 1/1、
      // 评估页仍读 pending 看板 0/1；model-reference 没有独立证据，不晋升。
      if (passed && submittedCheckpoint.conceptName) {
        const promoted = promoteCheckpointMastery(mergedKnowledge, submittedCheckpoint.conceptName, judgedBy);
        mergedKnowledge.splice(0, mergedKnowledge.length, ...promoted);
      }
    }

    // 课堂阶段协议：记下本轮结果（本段讲完了吗 / 出题了吗 / 这次作答过了吗 / 题被质疑作废了吗），
    // 下一回合开始时据此推进阶段。存量课堂（协议未激活）不写这个键，行为不变。
    if (phaseView) {
      // 轮转记账按**实际出的题**算（2026-11-26 工程外审）：此前记的是阶段机计划点名的 targetKc，
      // 模型若围绕另一个缺口出题（A3 第 6 回合：计划「识别柠檬酸循环场所」，实际考「识别氧化磷酸化场所」），
      // 计划点名的缺口会被误记为已考，整节课再也不考它。改成记落库题目的 conceptName。
      const emittedConcept = checkpointEmittedThisTurn
        ? String(teachingState.pendingCheckpoint?.conceptName ?? '').trim()
        : '';
      teachingState.lessonPhase = {
        ...settleLessonPhase(phaseView.state, {
          segmentDone: teachingOutput.control?.segmentDone === true && phaseView.state.phase === 'build',
          checkpointEmitted: checkpointEmittedThisTurn && !!teachingState.pendingCheckpoint,
          isSubmission: !!submittedCheckpoint,
          verdictPassed: submittedCheckpoint ? options.checkpointJudgement?.passed === true : null,
          checkpointVoided: voidedPendingCheckpoint === true,
          targetKc: emittedConcept || phaseView.targetKc,
        }),
        // 缺口是派生值，但只随回合响应下发会导致刷新后「待验证」消失；随手落一份。
        // 必须用**判分后**的 contractEvaluation 重算：提交小测的这一回合，phaseView 是在
        // 判分写入证据之前算的，照抄会把刚答对的点继续挂在「待自测」上（2026-12-12 实测）。
        gapKcs: lessonContract
          ? gapKcsFromEvaluation(lessonContract, contractEvaluation)
          : phaseView.gapKcs,
      };
    }

    /* 2026-12-03 白板定位纠偏：检查点不再反向给常驻白板“打孔挖 ?”。
       仅对本轮临时内联配图（assistantMessage.figures）做防泄题检查；常驻白板保持完整结构，
       答题期间的遮蔽/暂收由前端侧栏在 checkpoint 激活时自行折叠处理。 */
    const emittedCheckpointSource: BoardAnswerSource | null = checkpointEmittedThisTurn
      ? (teachingState.pendingCheckpoint ?? checkpointCandidate ?? null)
      : null;
    const answerSource: BoardAnswerSource | null = emittedCheckpointSource ?? pendingBeforeTurn ?? null;
    const answersRevealed = !checkpointEmittedThisTurn && options.checkpointJudgement?.passed === true;
    if (answerSource && !answersRevealed && assistantMessage.figures?.length) {
      const guarded = applyTurnFigureAnswerGate({
        board: null,
        figures: assistantMessage.figures,
        answerSource,
      });
      if (guarded.figures) assistantMessage.figures = guarded.figures;
    }
    const visibleBoard = studentVisibleBoard(boardForTurn);
    // 假设推演态（2026-12-04 路线 A）：读写规则收在 teaching-schema-hypothesis.ts ——
    // 本文件已到分层硬顶（>1000 行基线），不再往这里堆判定细节。
    const hypothesisActive = applySchemaHypothesisState(teachingState, schemaHypothesis, !!checkpointCandidate, updatedMessages.length);
    // 收束卡随课堂状态持久化（2026-12-10 真人走查）：此前只放在回合响应里，
    // 学员在卡片出现时刷新/重进，/detail 读不到这张卡，会走「旧载荷自动结算」把确认面板吞掉。
    const closureProposalForTurn: TeachingClosureProposal | null = completionReady && session.mode !== 'extension'
      ? buildTeachingClosureProposal({
          revision: session.revision + 1,
          lessonReport,
          exitTicket: exitTicketState,
          coveredKcs: mergedKnowledge.filter((point) => point.status === 'mastered').map((point) => point.name),
        })
      : null;
    teachingState.closureProposal = closureProposalForTurn;
    const baseResult = {
    analysis: teachingOutput.analysis,
    aiResponse: teachingOutput.reply,
    ...(assistantMessage.images?.length ? { images: assistantMessage.images } : {}),
    // 课堂结构图（2026-09-27 双通道重构）：mermaid 源码下行，前端确定性渲染
    ...(assistantMessage.diagrams?.length ? { diagrams: assistantMessage.diagrams } : {}),
    // 位置线图（Scope B）：结构化数值域下行，前端确定性渲染成 SVG
    ...(assistantMessage.figures?.length ? { figures: assistantMessage.figures } : {}),
    // 持久白板的学生可见面：本轮没重发 figure 时，学习者屏幕上仍然有这块板
    ...(visibleBoard ? { board: visibleBoard } : {}),
    // 教师补充材料卡片（批次 E）：本轮晋升成功时随消息下发（前端渲染卡片，点开看章节）；
    // 同轮同步复调成功时挂融合用的同一份 payload（2026-11-23——此前 sync 模式不发卡）
    ...(supplementPromotion.payload
      ? { supplementaryMaterial: supplementPromotion.payload }
      : (supplementSyncPayload
        ? { supplementaryMaterial: supplementSyncPayload }
        : {})),
    // 补充材料同步复调 telemetry（2026-11-23）：mode=sync 同轮交付 / fallback 回落异步链；
    // 只在触发轮存在，实用性测试与线上观测靠它统计触发率与耗时分布
    ...(supplementSyncOutcome
      ? {
          supplementSync: {
            mode: supplementSyncOutcome.ok ? 'sync' as const : 'fallback' as const,
            ok: supplementSyncOutcome.ok,
            durationMs: supplementSyncOutcome.durationMs,
            error: supplementSyncOutcome.error ?? null,
            materialId: supplementSyncOutcome.materialId ?? null,
            sourceUrl: supplementSyncOutcome.sourceUrl ?? null,
          },
        }
      : {}),
    strategies: effectiveTeachingOutput.pedagogy.strategies,
    knowledgePoint: effectiveTeachingOutput.knowledge.currentPoint,
    ...(effectiveTeachingOutput.knowledge.confirmCheck
      ? { confirmCheck: effectiveTeachingOutput.knowledge.confirmCheck }
      : {}),
    knowledgePoints: normalizeKnowledgePoints(mergedKnowledge),
    lessonContract,
    lessonReport,
    activeHypothetical: hypothesisActive,
    lessonPhase: phaseView
      // 用 settle 之后的状态生成摘要（2026-11-26 工程外审）：此前发的是回合前快照，
      // 作答通过的那一回合 passedPhases 还少一个，前端阶段条要等下一回合才跳。
      ? lessonPhaseSummary({ ...phaseView, state: (teachingState.lessonPhase as LessonPhaseState | undefined) ?? phaseView.state })
      : null,
    exitTicket: exitTicketState,
    branch: {
      kind: branchDecision.branch,
      need: studentNeed,
      active: branchDecision.state.active,
      remaining: Math.max(0, branchDecision.state.budget - branchDecision.state.turnsUsed),
      parkingLot: branchDecision.state.parkingLot,
    },
    isCompletion: completionReady,
    // 结构化收束卡（2026-12-10）：模型给出完成信号且契约达标时，平台不再替学员自动结算，
    // 而是下发这张卡让学员自己判断「符不符合我的需要」。延伸课不产生结算卡（#124）。
    closureProposal: closureProposalForTurn,
    currentState,
    peerTriggered,
    peerMessage,
    peerStrategy,
    peerFollowUpQuestions,
    promptDebug,
    peerDebug,
    // 统一运行契约观测（不改变 isCompletion 硬门禁）
    runtimeEnvelope: turnRuntimeEnvelope,
    completionAlignment,
    envelopeCompletionSignal: !!envelopeCompletionSignal,
    lastBusinessPhase: turnRuntimeEnvelope?.businessState?.phase || null,
    shouldConfirmEnd: completionReady || endIntent.isEndIntent,
    endReason: endIntent.isEndIntent
      ? 'learner-requested-end' as const
      : completionReady
        ? 'completion-candidate' as const
        : null,
    recovered,
      checkpoint: checkpointForMessageResult(teachingState),
      checkpointResolution,
      revision: session.revision + 1,
    };

    await teachingSessionRepository.commitTurnState(sessionId, operationClaim.operationId, {
      messages: persistedMessages,
      messagesBaseCount: operationClaim.messagesBaseCount,
      knowledgeState: mergedKnowledge,
      teachingState,
      taskId: session.taskId,
      userId: session.userId,
      markTaskInProgress: true,
      // 幂等结算与业务写入同事务（2026-10-21）：此前账本在路由里二次独立提交，
      // 崩溃窗口内消息已落库而账本仍 processing，同 key 只能拿到 409。
      ...(options.idempotencyKey
        ? {
            settlement: {
              idempotencyKey: options.idempotencyKey,
              attemptToken: options.idempotencyAttemptToken,
              result: options.settlementResult
                ? options.settlementResult(baseResult as unknown as Record<string, any>)
                : baseResult as unknown as Record<string, any>,
              revision: baseResult.revision,
            },
          }
        : {}),
    });
    committed = true;

    // #173-1①：状态已提交成功，现在才写回合证据（checkpoint:result / anchor:result / checkpoint:attempt）。
    // 提交前写会留下「证据在、状态不在」的孤儿行；此处写与 `recordMisconceptions` 同口径：
    // 提交后进程崩溃会丢证据，但绝不产生无法对账的孤立证据。证据写入 best-effort（各自内部已吞错），
    // 这里再包一层 catch 确保任一证据写失败都不影响已提交的课堂状态与响应。
    for (const evidence of deferredEvidence) {
      try {
        await evidence.write();
      } catch (error) {
        logger.warn('[AITeaching] 回合证据写入失败（已提交的课堂状态不受影响）', {
          sessionId,
          kind: evidence.kind,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // 回合提交后异步判定「学员是否在要求改结构」（2026-12-04 路线 A）：不 await、不阻塞回复；
    // 命中结果由下一回合取走。判定时机（假设态已生效 / 本轮有检查点 → 跳过）见 shouldDetectSchemaHypothesis。
    if (shouldDetectSchemaHypothesis(schemaHypothesis, !!checkpointCandidate)) {
      enqueueSchemaHypothesisDetection({ sessionId, revision: session.revision + 1, learnerMessage: String(effectiveLearnerMessage || message || ''), teacherReply: String(assistantMessage?.content || ''), boardPresent: !!boardForTurn?.figure });
    }

    // 误解台账（G-R-R Phase 2）：异步记录本轮结构化误解，best-effort 不阻断回合。
    // 失败路由占位键治理（F1 修复轮 c，R2 复现 concept-1/concept-2 占位入账）：模型给的
    // conceptKey 是路径骨架 concept-N 占位时改挂检查点归属键（发出时带上的当前教学点概念；
    // 无检查点回合退到当前教学点），真键原样，无归属可挂 → 丢弃（宁缺勿错挂）。
    // 本回合的概念归属（检查点归属优先，无检查点回落到当前教学点）：误解与 ktEstimate
    // 两条写入通道共用——占位键的改挂目标必须同源，否则同一回合两处落到不同概念。
    const checkpointConceptAttribution = (submittedCheckpoint?.conceptKey
      ? {
          conceptName: submittedCheckpoint.conceptName ?? '',
          conceptKey: submittedCheckpoint.conceptKey,
          conceptSource: submittedCheckpoint.conceptSource ?? ('derived' as const),
        }
      : resolveCheckpointConceptAttribution(effectiveTeachingOutput.knowledge.currentPoint));
    const misconceptions = teachingOutput.analysis?.misconceptions;
    if (Array.isArray(misconceptions) && misconceptions.length > 0) {
      void recordMisconceptions(session.userId, sessionId, misconceptions.map((m) => ({
        conceptKey: rerouteMisconceptionConceptKey(m.conceptKey, checkpointConceptAttribution) || '',
        hypothesis: m.hypothesis,
        canonicalLabel: m.canonicalLabel ?? null,
        confidence: m.confidence,
        evidence: m.evidence,
        status: m.status,
      })).filter((m) => m.conceptKey && m.hypothesis));
    }

    // θ−d EMA：ktEstimate 跨会话滑动平均（α=0.2），best-effort 不阻断回合
    // #94：kcId（模型从 scenario.taskKcs 回填的稳定键）随行透传——写入侧优先按它锚定概念身份，
    // 未命中/缺失回落自由文本名（见 memory-trace.service resolveConceptIdSafe）。
    const ktConceptMastery = teachingOutput.analysis?.ktEstimate?.conceptMastery;
    if (Array.isArray(ktConceptMastery) && ktConceptMastery.length > 0) {
      // #109：模型把路径骨架 concept-N 回填进 conceptKey 时，与误解台账同口径改挂本回合
      // 概念归属；无归属可挂 → 丢弃（宁缺勿错挂）。此前原样透传 → 写入侧按文本名
      // 新建 concepts/memory_traces（历史 36 条 kt-estimate 痕迹的生成侧根因）。
      const ktItems = ktConceptMastery.flatMap((c) => {
        const conceptKey = rerouteMisconceptionConceptKey(c.conceptKey, checkpointConceptAttribution);
        if (!conceptKey) return [];
        return [{
          conceptKey,
          ...(typeof c.kcId === 'string' && c.kcId.trim() ? { kcId: c.kcId.trim() } : {}),
          mastery: c.mastery,
          // #133（2026-10-22）：模型自报证据窗（skill 侧已截 200 字）随行透传落
          // memory_traces.ktEvidence——此前在此被丢弃，事后检查器只能拿二手转述核对。
          ...(typeof c.evidence === 'string' && c.evidence.trim() ? { evidence: c.evidence.trim() } : {}),
        }];
      });
      if (ktItems.length > 0) {
        void memoryTraceService.applyKtEstimate(session.userId, ktItems, session.learningPathId ?? null).catch((error) => {
          logger.warn('[AITeachingCoordinator] ktEstimate EMA 回写失败', { error: error instanceof Error ? error.message : String(error) });
        });
      }
    }

    // 课堂回合旁路观测（2026-11-30 teaching-observer shadow）：提交成功后才入队且不 await——
    // 跳过判据/超时/幂等/落库全在服务内，失败只 warn；回合时延与教学行为不受影响，
    // 结果另表落库、不写 teachingState（那是整包 JSON + operationId 门禁）。
    enqueueTurnObservation({
      sessionId,
      revision: baseResult.revision,
      learnerMessage: message,
      teacherReply: baseResult.aiResponse,
      priorMessages: session.messages,
      taskMode: context.taskMode ?? null,
      isResumeContinue,
      isCheckpointSubmit: Boolean(options.checkpointId),
    });
    return { result: baseResult, committed };
}
