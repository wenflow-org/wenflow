import { applyTurnVisualsPipeline } from './teaching-turn-engine.visuals';
/**
 * 教学回合引擎 · 阶段 4（evaluateTurnPostSkill）：
 * 在模型回复后执行回复守卫、判分评估、伴学、阶段推进与视觉/板书管线，返回评估态。
 */
import { logger } from '../../utils/logger';
import { executeSkill, peerAgentDefinition } from '../../skills';
import type { PeerAgentHandlerResult } from '../../skills/teaching-peer-reinforcement';
import { } from './KnowledgeStateService';
import { peerTriggerService } from './PeerTriggerService';
import { CHECKPOINT_MAX_ATTEMPTS } from './checkpoint-shared';
import {
  LearnStage,
  buildClassroomContext,
  buildClassroomEvent,
  buildLearnerStateContext,
  buildTeachingControlContext,
  determineNextStage,
} from './teaching-classroom-flow';
import {
  normalizeKnowledgePoints,
} from './teaching-knowledge-state';
import { pickPeerStrategy, collectPeerHistory, ensureConfusionMaterialOnScreen } from './teaching-session-views';
import { generateTeachingVisual, detectExerciseLeakInReply } from './teaching-visual.service';

import { emitEarlyReplyDelta } from './teaching-stream-emit';
import { emitTeachingTurnProgress } from './teaching-turn-engine.progress';
import type { TeachingSessionMessage } from './TeachingSessionRepository';
import { evaluateTeachingTurn } from './teaching-turn-evaluation';
import { runTeachingReplyGuards } from './teaching-turn-reply-guards';
import {
  extractPeerDebug,
} from './teaching-turn-shared';
import {
  stripLearnerNarrationOpening,
} from './teaching-turn-preparation';
import type {
  TeachingTurnEvaluatedState,
  TeachingTurnInvokedState,
  TeachingTurnVisualsContext,
} from './teaching-turn-engine.types';

export async function evaluateTurnPostSkill(ctx: TeachingTurnInvokedState): Promise<TeachingTurnEvaluatedState> {
  let { board, boardForTurn, exitTicketState, exitTicketHistory, rawTeachingOutput } = ctx;
  const { sessionId, session, message, options, context, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, previousBranchState, isResumeContinue, effectiveInitialKnowledgeState, frozenKnowledgeState, submittedCheckpoint, submittedCheckpointAttempts, exitTicketGradedThisTurn, exitTicketAttempts, exitTicketFormatMiss, exitTicketVerdict, exitTicketTurn, phaseView, taughtSoFar, turnRuntimeEnvelope, promptPrecheck, precheck, endIntent, visualOpportunity, boardDesignFailures, boardDesignAttempts, isFirstTurnOfTask, boardViewForTurn, turnInput, supplementPromotion, supplementSyncPayload, resumedEvent, opportunityForTurn, deferWholeStructureFigure } = ctx;
  // 守卫函数的返回类型带 null（入参为 null 时原样返回）；这里入参按非空的 TeachingTurnOutput 传入，
  // 所以结果沿用同一口径——为 null 时保留原值，运行时与不加兜底一致。
  rawTeachingOutput = (await runTeachingReplyGuards({
    rawTeachingOutput,
    session,
    context,
    board,
    boardForTurn,
    updatedMessages,
    message,
    submittedCheckpoint,
    checkpointJudgement: options.checkpointJudgement,
    // 与 buildTeachingTurnInput 的 correctAnswer 注入条件同源：只有答对 / 重答次数用完，
    // 模型才拿到答案键；其余回合它对「正确答案」的任何指认都是猜测（P0-1 硬门据此启用）。
    checkpointAnswerKeyShared: options.checkpointJudgement?.passed === true
      || submittedCheckpointAttempts >= CHECKPOINT_MAX_ATTEMPTS,
    exitTicketTurn,
    exitTicketVerdict,
    // 已判分的终检题：回复守卫据此核对模型解释里的答案指认是否与答案键一致（P0-1）
    exitTicketForVerdict: exitTicketTurn.graded ? exitTicketTurn.state : null,
  })) ?? rawTeachingOutput;
  // 进度事件：模型已返回，进入护栏/评估收口阶段（不影响业务结果）。
  emitTeachingTurnProgress('guarding');
  const evaluation = await evaluateTeachingTurn({
    rawTeachingOutput,
    context,
    frozenKnowledgeState,
    effectiveInitialKnowledgeState,
    previousTeachingState,
    session,
    sessionArtifacts,
    lessonContract,
    previousBranchState,
    message,
    updatedMessages,
    submittedCheckpoint,
    checkpointId: options.checkpointId,
    checkpointJudgement: options.checkpointJudgement,
    exitTicketGradedThisTurn,
    exitTicketAttempts,
    exitTicketFormatMiss,
    exitTicketState,
    exitTicketHistory,
    phaseView,
    boardForTurn,
    taughtSoFar,
    turnRuntimeEnvelope,
    precheck: promptPrecheck,
    endIntent: endIntent.isEndIntent,
  });
  let { teachingOutput, effectiveTeachingOutput } = evaluation;
  const {
    warmupOutcomes, pendingItems, branchDecision,
    studentNeed, masteryDegrade, mergedKnowledge, checkpointAttempt, completionReady,
    forcedCompletionLoopBreak, closureRepeatStreak, closureGate, contractEvaluation,
    lessonEvidence, completionPath, completionAlignment, avgTargetProgress,
    teachingTurns, completionTargets, rawPoints, envelopeCompletionSignal,
  } = evaluation;
  exitTicketState = evaluation.exitTicketState;
  exitTicketHistory = evaluation.exitTicketHistory;
  // 先把当前版本正文发给用户，别让他等后面的伴学与板书；后续仍有展示文案修正（旁白剥离/补摆材料等），final 会覆盖同一气泡。
  emitEarlyReplyDelta(effectiveTeachingOutput.reply);
  const previousClassroomContext = previousTeachingState.classroomContext as
    | { stage?: { current?: unknown } }
    | null
    | undefined;
  const previousClassroomStage = (previousClassroomContext?.stage?.current as LearnStage) || 'opening';
  const previousLearnerStateContext = previousTeachingState.learnerStateContext as
    | { frustratedStreak?: number }
    | null
    | undefined;
  // 恢复续讲首回合不触发伴学（无学生新输入，伴学模拟"同学插话"无意义）
  const peerTriggerReason = isResumeContinue
    ? null
    : typeof peerTriggerService.evaluateReason === 'function'
      ? peerTriggerService.evaluateReason(session, teachingOutput, message, precheck)
      : (peerTriggerService.shouldTrigger(session, teachingOutput, message, precheck) ? 'model-control' : null);
  const peerTriggered = peerTriggerReason !== null;
  // 恢复续讲无学生输入：后续所有 learnerMessage 语义统一为空，避免 teaching-turn 把伪输入当本轮反馈
  const effectiveLearnerMessage = isResumeContinue ? '' : message;
  let peerMessage: string | undefined;
  let peerStrategy: string | null = null;
  let peerFollowUpQuestions: string[] = [];
  let peerDebug: unknown = null;
  let peerRuntimeEnvelope: unknown = null;

  // 并发优化：伴学（peer）仅依赖 teachingOutput 与历史消息，不依赖新画的白板；
  // 视觉/白板管线也不依赖 peerMessage。提前起跑 peerPromise，与配图/白板设计并行执行，
  // 消除两者串行叠加的尾延迟，且不改变任何提示词或 KV 缓存前缀。
  const peerPromise: Promise<void> = peerTriggered
    ? (async () => {
        // 伴学调用在早发之后，最长数秒：先给前端一条阶段提示（无内容/不阻塞）。
        emitTeachingTurnProgress('peer');
        const peerHistory = collectPeerHistory(session.messages);
        const awaitingLearner = teachingOutput.control?.awaitingLearnerResponse === true;
        const selectedStrategy = peerTriggerReason === 'emotional-distress'
          ? 'encourage'
          : peerTriggerReason === 'peer-critique' && !awaitingLearner
            ? 'error-analysis'
            : pickPeerStrategy(teachingOutput.analysis.cognitiveLevel, {
                awaitingLearnerResponse: awaitingLearner,
              });
        const peerInput = {
          topic: session.topic,
          strategy: selectedStrategy,
          studentMessage: message,
          tutorLatestReply: teachingOutput.reply,
          tutorContext: updatedMessages.slice(-6).map((item: TeachingSessionMessage) => ({
            role: item.role,
            content: item.content,
          })),
          cognitiveLevel: teachingOutput.analysis.cognitiveLevel,
          understanding: teachingOutput.analysis.understanding,
          ...(teachingOutput.control?.awaitingLearnerResponse === true ? { awaitingLearnerResponse: true } : {}),
          loadIndex: teachingOutput.analysis.loadIndex ?? null,
          emotionalState: teachingOutput.analysis.emotionalState ?? null,
          peerHistory,
        };
        try {
          const peerResult = (await executeSkill(peerAgentDefinition, {
            input: peerInput,
            context: {
              userId: session.userId,
              sessionId: session.id,
            },
          }, {
            contextEnvelope: {
              schemaVersion: 'context-envelope/v1',
              principal: { userId: session.userId },
              session: { sessionId: session.id, conversationId: session.id, taskId: session.taskId },
            },
          })) as PeerAgentHandlerResult;
          const peerExt = peerResult.internal?.ext?.peer || null;
          const peerMessageRaw = peerExt?.message;
          const peerMessageFromExt = typeof peerMessageRaw === 'string' ? peerMessageRaw : '';
          peerMessage = peerMessageFromExt || peerResult.userVisible || '';
          const peerStrategyRaw = peerExt?.strategy;
          peerStrategy = typeof peerStrategyRaw === 'string' && peerStrategyRaw ? peerStrategyRaw : null;
          const followUpQuestionsRaw = peerExt?.followUpQuestions;
          peerFollowUpQuestions = Array.isArray(followUpQuestionsRaw)
            ? followUpQuestionsRaw.filter((q): q is string => typeof q === 'string' && !!q.trim())
            : [];
          peerDebug = extractPeerDebug(peerResult);
          peerRuntimeEnvelope = peerResult?.runtimeEnvelope
            || peerResult?.internal?.ext?.peer?.runtimeEnvelope
            || null;
        } catch (e: unknown) {
          const errorMessage = e && typeof e === 'object' && 'message' in e
            ? (e as { message?: unknown }).message
            : undefined;
          logger.warn('[AITeachingCoordinator] teaching-peer-reinforcement 失败', { error: errorMessage || String(e) });
        }
      })()
    : Promise.resolve();

  const nextStageDecision = determineNextStage({
    currentStage: previousClassroomStage,
    teachingOutput: effectiveTeachingOutput,
    peerTriggered,
    learnerMessage: effectiveLearnerMessage,
    taskMode: context.taskMode,
    frustratedStreak: previousLearnerStateContext?.frustratedStreak ?? 0,
  });
  const learnerStateContext = buildLearnerStateContext(context, previousTeachingState, {
    ...teachingOutput.analysis,
    struggleDetected: nextStageDecision.stage === 'intervention',
  });
  learnerStateContext.struggleDetected = nextStageDecision.stage === 'intervention';

  const narratedReply = stripLearnerNarrationOpening(teachingOutput.reply);
  if (narratedReply !== teachingOutput.reply) {
    teachingOutput.reply = narratedReply;
    effectiveTeachingOutput.reply = narratedReply;
  }
  if (phaseView?.state.phase === 'orient'
    && precheck?.contentConfusion === true
    && context.taskMaterialPayload) {
    const grounded = ensureConfusionMaterialOnScreen(teachingOutput.reply, context.taskMaterialPayload);
    if (grounded !== teachingOutput.reply) {
      teachingOutput.reply = grounded;
      effectiveTeachingOutput.reply = grounded;
      logger.info('[AITeaching] 点名困惑：材料未上屏，代码补摆第一组', {
        sessionId,
        taskId: session.taskId,
      });
    }
  }
  const deliveredSupplement = supplementPromotion.payload || supplementSyncPayload || null;
  let assistantMessage: TeachingSessionMessage = {
    role: 'assistant',
    content: teachingOutput.reply,
    timestamp: new Date().toISOString(),
    analysis: teachingOutput.analysis,
    strategies: teachingOutput.pedagogy.strategies,
    knowledgePoint: teachingOutput.knowledge.currentPoint,
    knowledgePoints: normalizeKnowledgePoints(mergedKnowledge),
    peerTriggered,
    peerMessage: null,
    peerStrategy: null,
    peerFollowUpQuestions: [],
    ...(deliveredSupplement ? { supplementaryMaterial: deliveredSupplement } : {}),
  };

  let visualImagePromise: Promise<void> = Promise.resolve();
  if (teachingOutput.visual && detectExerciseLeakInReply(teachingOutput.reply)) {
    logger.info('[AITeaching] 本轮回复布置了由学生自己排/画的练习，跳过配图（防答案泄漏）', {
      sessionId,
      taskId: session.taskId,
    });
  } else if (teachingOutput.visual) {
    visualImagePromise = generateTeachingVisual({
      request: teachingOutput.visual,
      messages: updatedMessages,
    }).then((image) => {
      if (image) assistantMessage.images = [image];
    });
  }

  const visualsCtx: TeachingTurnVisualsContext = {
    sessionId,
    session,
    message,
    options,
    context,
    updatedMessages,
    previousTeachingState,
    sessionArtifacts,
    lessonContract,
    teachingOutput,
    effectiveTeachingOutput,
    assistantMessage,
    board,
    boardDesignFailures,
    boardDesignAttempts,
    phaseView,
    boardForTurn,
    completionReady,
    isResumeContinue,
    opportunityForTurn,
    deferWholeStructureFigure,
    visualOpportunity,
    nextStageDecision,
    turnInput,
    deliveredSupplement,
    narratedReply,
    isFirstTurnOfTask,
    boardViewForTurn,
    evaluation,
    teachingTurns,
  };
  emitTeachingTurnProgress('board');
  const [, , visualsOut] = await Promise.all([
    peerPromise,
    visualImagePromise,
    applyTurnVisualsPipeline(visualsCtx),
  ]);
  ({ board, boardForTurn, assistantMessage, teachingOutput, effectiveTeachingOutput } = visualsOut);
  const { mergedCorrectionNotes, correctionNotesChanged } = visualsOut;
  assistantMessage.peerMessage = peerMessage || null;
  assistantMessage.peerStrategy = peerStrategy;
  assistantMessage.peerFollowUpQuestions = peerFollowUpQuestions;

  const classroomContext = buildClassroomContext({
    previousState: previousTeachingState,
    stage: nextStageDecision.stage,
    stageReason: nextStageDecision.reason,
    teachingOutput: effectiveTeachingOutput,
    learnerMessage: effectiveLearnerMessage,
    context,
    knowledgeState: mergedKnowledge,
    learnerStateContext,
    peerTriggered,
    peerMessage,
  });

  const classroomEvents = (Array.isArray(previousTeachingState.classroomEventHistory)
    ? [...previousTeachingState.classroomEventHistory]
    : []) as Array<ReturnType<typeof buildClassroomEvent>>;

  classroomEvents.push(buildClassroomEvent('teaching-turn', nextStageDecision.reason, {
    stage: nextStageDecision.stage,
    focusKnowledgePoint: classroomContext.focus.currentKnowledgePoint,
    learnerMessage: effectiveLearnerMessage,
    confusionPoints: learnerStateContext.currentConfusionPoints || [],
    peerTriggered,
    endIntent: endIntent.isEndIntent,
  }));

  if (endIntent.isEndIntent) {
    classroomEvents.push(buildClassroomEvent('end-intent', endIntent.reason, {
      learnerMessage: effectiveLearnerMessage,
    }));
  }

  if (peerTriggered) {
    classroomEvents.push(buildClassroomEvent('peer-support', '本轮触发伴学支持', {
      peerMessage: peerMessage || null,
    }));
  }

  if (completionReady) {
    classroomEvents.push(buildClassroomEvent('completion-candidate', '本轮出现课堂完成候选信号', {
      focusKnowledgePoint: classroomContext.focus.currentKnowledgePoint,
      completionPath,
      avgTargetProgress,
    }));
  }

  if (resumedEvent) {
    classroomEvents.push(resumedEvent);
  }

  const stageHistory = (Array.isArray(previousTeachingState.stageHistory)
    ? [...previousTeachingState.stageHistory]
    : []) as Array<{ stage: string; reason?: string; enteredAt?: string; [key: string]: unknown }>;
  const lastStage = stageHistory[stageHistory.length - 1];
  if (!lastStage || lastStage.stage !== nextStageDecision.stage) {
    stageHistory.push({
      stage: nextStageDecision.stage,
      reason: nextStageDecision.reason,
      enteredAt: new Date().toISOString(),
    });
  }

  const teachingControlContext = buildTeachingControlContext(
    nextStageDecision.stage,
    context,
    learnerStateContext,
    {
      ...sessionArtifacts,
      endReason: endIntent.isEndIntent
        ? 'learner-requested-end'
        : completionReady
          ? 'completion-candidate'
          : sessionArtifacts.endReason,
    },
  );
  return Object.assign(ctx, { board, boardForTurn, exitTicketState, exitTicketHistory, rawTeachingOutput, evaluation, teachingOutput, effectiveTeachingOutput, previousClassroomStage, peerTriggered, effectiveLearnerMessage, peerMessage, peerStrategy, peerFollowUpQuestions, peerDebug, peerRuntimeEnvelope, nextStageDecision, learnerStateContext, classroomContext, classroomEvents, stageHistory, lastStage, teachingControlContext, narratedReply, deliveredSupplement, assistantMessage, mergedCorrectionNotes, correctionNotesChanged });
}
