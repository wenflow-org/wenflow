import { applyTurnVisualsPipeline } from './teaching-turn-engine.visuals';
/**
 * 教学回合引擎（架构审计 §5 行动 #2：AITeachingCoordinator 按领域拆分）
 *
 * 职责：开场生成（generateOpening：模式决策 + LLM + 确定性兜底 + 超时护栏）与
 * 学生消息处理主回路（processStudentMessage：输入围栏 → 教学回合 LLM → 阶段推进 →
 * 检查点出题/判分挂载 → 知识增量与暖场合并 → 状态与事件落库）。
 * 两函数不触及 orchestrator 实例状态（纯数据进出 + 仓储/服务协作），按普通函数迁出；
 * facade 保留同名委托，行为与拆分前逐一等价。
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
import type { ProcessStudentMessageOptions } from './AITeachingCoordinator';
import type { TeachingReplyGuardParams } from './teaching-turn-reply-guards';
import type { TeachingTurnEvaluationParams } from './teaching-turn-evaluation';
import type { TeachingTurnOutput } from '../../skills/teaching-turn';
import type { BoardState } from './board-state';
import type { ExitTicket } from './lesson-contract';
import { evaluateTeachingTurn } from './teaching-turn-evaluation';
import { runTeachingReplyGuards } from './teaching-turn-reply-guards';
import {
  extractPeerDebug,
} from './teaching-turn-shared';
import {
  stripLearnerNarrationOpening,
} from './teaching-turn-preparation';

interface EvaluationCtx {
  sessionId: string;
  session: TeachingReplyGuardParams['session'];
  message: string;
  options: ProcessStudentMessageOptions;
  context: TeachingReplyGuardParams['context'];
  updatedMessages: TeachingReplyGuardParams['updatedMessages'];
  previousTeachingState: Record<string, unknown>;
  sessionArtifacts: TeachingTurnEvaluationParams['sessionArtifacts'];
  lessonContract: TeachingTurnEvaluationParams['lessonContract'];
  previousBranchState: TeachingTurnEvaluationParams['previousBranchState'];
  isResumeContinue: boolean;
  effectiveInitialKnowledgeState: TeachingTurnEvaluationParams['effectiveInitialKnowledgeState'];
  frozenKnowledgeState: TeachingTurnEvaluationParams['frozenKnowledgeState'];
  submittedCheckpoint: TeachingReplyGuardParams['submittedCheckpoint'];
  submittedCheckpointAttempts: number;
  exitTicketGradedThisTurn: boolean;
  exitTicketAttempts: number;
  exitTicketFormatMiss: boolean;
  exitTicketVerdict: TeachingReplyGuardParams['exitTicketVerdict'];
  exitTicketTurn: { graded: boolean; state: ExitTicket | null };
  board: BoardState | null;
  boardForTurn: BoardState | null;
  exitTicketState: ExitTicket | null;
  exitTicketHistory: ExitTicket[];
  rawTeachingOutput: TeachingTurnOutput | null;
  phaseView: TeachingTurnEvaluationParams['phaseView'];
  phaseState: unknown;
  taughtSoFar: string;
  turnRuntimeEnvelope: TeachingTurnEvaluationParams['turnRuntimeEnvelope'];
  promptPrecheck: TeachingTurnEvaluationParams['precheck'];
  precheck: TeachingTurnEvaluationParams['precheck'];
  endIntent: { isEndIntent: boolean; reason: string };
  visualOpportunity: unknown;
  boardDesignFailures: number;
  boardDesignAttempts: number;
  isFirstTurnOfTask: boolean;
  boardViewForTurn: unknown;
  turnInput: unknown;
  supplementPromotion: { payload: TeachingSessionMessage['supplementaryMaterial'] };
  supplementSyncPayload: TeachingSessionMessage['supplementaryMaterial'] | null | undefined;
  resumedEvent: ReturnType<typeof buildClassroomEvent> | null | undefined;
  opportunityForTurn: unknown;
  deferWholeStructureFigure: unknown;
  anchorTarget: unknown;
}

export async function evaluateTurnPostSkill(ctx: Record<string, unknown>): Promise<void> {
  const typedCtx = ctx as unknown as EvaluationCtx;
  let { board, boardForTurn, exitTicketState, exitTicketHistory, rawTeachingOutput } = typedCtx;
  const { sessionId, session, message, options, context, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, previousBranchState, isResumeContinue, effectiveInitialKnowledgeState, frozenKnowledgeState, submittedCheckpoint, submittedCheckpointAttempts, exitTicketGradedThisTurn, exitTicketAttempts, exitTicketFormatMiss, exitTicketVerdict, exitTicketTurn, phaseView, phaseState, taughtSoFar, turnRuntimeEnvelope, promptPrecheck, precheck, endIntent, visualOpportunity, boardDesignFailures, boardDesignAttempts, isFirstTurnOfTask, boardViewForTurn, turnInput, supplementPromotion, supplementSyncPayload, resumedEvent, opportunityForTurn, deferWholeStructureFigure, anchorTarget } = typedCtx;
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
  // 正文已定稿（护栏与收束判定都过了）：先把这句话发给用户，别让他等后面的伴学与板书。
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
  const peerTriggered = !isResumeContinue && peerTriggerService.shouldTrigger(session, teachingOutput, message, precheck);
  // 恢复续讲无学生输入：后续所有 learnerMessage 语义统一为空，避免 teaching-turn 把伪输入当本轮反馈
  const effectiveLearnerMessage = isResumeContinue ? '' : message;
  let peerMessage: string | undefined;
  let peerStrategy: string | null = null;
  let peerFollowUpQuestions: string[] = [];
  let peerDebug: unknown = null;
  let peerRuntimeEnvelope: unknown = null;

  if (peerTriggered) {
    // 伴学调用在早发之后，最长数秒：先给前端一条阶段提示（无内容/不阻塞）。
    emitTeachingTurnProgress('peer');
    // P2-11 修复（审计 §2.2）：伴学历史主路径此前从不转发——引擎 peerInput 无 peerHistory，
    // 伴学每次触发都看不到自己说过什么，规则 11「连续 3 问无进展即收手」的 3 问预算不可达
    // （DB：4879 条中 userPayload 含【此前伴学对话】0 条）。与聊天路径（teaching-session-ops 的
    // processPeerMessage：从 peer 标记消息恢复 peerHistory）对齐取法：从已落库消息恢复
    // （peer 标记消息 + 内嵌在老师消息里的 peerMessage 插话，见 collectPeerHistory）。
    const peerHistory = collectPeerHistory(session.messages);
    const peerInput = {
      topic: session.topic,
      // 策略由代码按认知层级选定（prompt 规则 38 只负责"怎么说"）：
      // 此前硬编码 'feynman'，使「understand→类比 / apply→反例 / analyze+→辩论」永不触发（§3.19 P0②）。
      // P1-14 修复③：同时读老师本轮回复——老师布置独立作业/等作答时降级为鼓励式，不给解题钥匙。
      strategy: pickPeerStrategy(teachingOutput.analysis.cognitiveLevel, {
        awaitingLearnerResponse: teachingOutput.control?.awaitingLearnerResponse === true,
      }),
      studentMessage: message,
      // 老师本轮回复原文（2026-09-25 对齐调整）：让伴学看见老师刚说了什么——
      // 老师刚提问等学生答 → 不代答不提前给提示；老师搁置某话题 → 不再追。此前只埋在 6 条窗口里，压不过【学生消息】的锚定。
      tutorLatestReply: teachingOutput.reply,
      tutorContext: updatedMessages.slice(-6).map((item: TeachingSessionMessage) => ({
        role: item.role,
        content: item.content,
      })),
      cognitiveLevel: teachingOutput.analysis.cognitiveLevel,
      understanding: teachingOutput.analysis.understanding,
      // 2026-12-07：等作答判定交给 control 权威信号，skill 只在缺省时回退回复文本正则。
      ...(teachingOutput.control?.awaitingLearnerResponse === true ? { awaitingLearnerResponse: true } : {}),
      // 规则 41 的"高负荷/受挫"分支需要这两个字段才可达（此前未提供）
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
      // 伴学策略与后续追问一并透传（供前端展示「正在用什么学法」与快选追问）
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
  }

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

  // 恢复续讲信号：与 buildTeachingTurnInput 前注入的是同一对象（本轮已可见），此处并入落库历史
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

  // learnDebug 调试包已随 tsm debug 停写一并移除（B1）：其唯一消费者是
  // `promptDebug.learnDebug`（随消息落库的调试信封），观测走 llm_execution_attempts。

  // 数据还债 B1（2026-10-08）：promptDebug/peerDebug 不再随消息落 tsm——
  // 实测它们占 tsm payload 99.75%（3.45GB/日增 465MB），且与 prompt_call_logs
  // 的 userPayload/attemptTrace 冗余。调试观测走 llm_execution_attempts（traceId 可关联）。
  // 第三人称转述学生（2026-11-26 真课实录）：模型偶发把内部分析写进可见正文——
  // 「学生只说了「继续」，那就顺着往下讲。」。只剪开头这一句，剪空则保留原文。
  const narratedReply = stripLearnerNarrationOpening(teachingOutput.reply);
  if (narratedReply !== teachingOutput.reply) {
    teachingOutput.reply = narratedReply;
    effectiveTeachingOutput.reply = narratedReply;
  }
  // 点名困惑兜底（2026-11-27 苏格拉底论证课）：学生说「不知道是什么事情/啥意思」而正文
  // 仍没摆出可判断的材料时，代码把第一组材料插到最后一个问句之前——先有句子，再有判断。
  // 指令层已让模型自己摆；这里只兜住「材料在上下文里、模型却没贴」的那一种。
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
    peerMessage: peerMessage || null,
    peerStrategy,
    peerFollowUpQuestions,
    ...(deliveredSupplement ? { supplementaryMaterial: deliveredSupplement } : {}),
  };

  // 教学配图（owner 口径 2026-09-23「图片是一种特殊的文字」）：老师临场请求 → 代码闸门 → 画一张，
  // 内联在本轮消息里（`images`）。文本脱离图仍成立；生成失败/超上限一律 fail-open，不阻断课堂。
  // 防答案泄漏硬闸门（2026-09-24 审计）：回复在同轮布置"你自己排/画"练习时不配图——
  // 提示词例外句实测压不过配图时机信号（三次重放一致），故与 maxPerTask 同思路代码化。
  if (teachingOutput.visual && detectExerciseLeakInReply(teachingOutput.reply)) {
    logger.info('[AITeaching] 本轮回复布置了由学生自己排/画的练习，跳过配图（防答案泄漏）', {
      sessionId,
      taskId: session.taskId,
    });
  } else if (teachingOutput.visual) {
    const image = await generateTeachingVisual({
      request: teachingOutput.visual,
      messages: updatedMessages,
    });
    if (image) assistantMessage.images = [image];
  }

  // 无 boardContext ⇒ 本轮没有任何可指代的图（2026-10-29 契约）：
  // prompt 已要求不输出 figure/diagram，但真 LLM 实测仍会输出（学生一句"画个图"就能触发）。
  // 图闸在 reply 之后才拦，若这里不丢，reply 会留下「看这张图」而界面无图；直接删字段，
  // 后续 D10 悬空引用剥离再兜住正文指代。
  // D2：把本轮 evaluation（lessonEvidence/dialogueEvidence）与 teachingTurns 一并交给板书管线，
  // typed knowledge-canvas 据此做证据驱动 patch（无新证据 → keep；不调 LLM、不读 LLM 文本）。
  const visualsCtx: Record<string, unknown> = { sessionId, session, message, options, context, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, teachingOutput, effectiveTeachingOutput, assistantMessage, board, boardDesignFailures, boardDesignAttempts, phaseView, phaseState, boardForTurn, completionReady, isResumeContinue, opportunityForTurn, deferWholeStructureFigure, visualOpportunity, nextStageDecision, turnInput, deliveredSupplement, narratedReply, isFirstTurnOfTask, boardViewForTurn, evaluation, teachingTurns };
  emitTeachingTurnProgress('board');
  await applyTurnVisualsPipeline(visualsCtx);
  ({ board, boardForTurn, assistantMessage, teachingOutput, effectiveTeachingOutput } = visualsCtx as unknown as {
    board: BoardState | null;
    boardForTurn: BoardState | null;
    assistantMessage: TeachingSessionMessage;
    teachingOutput: TeachingTurnOutput;
    effectiveTeachingOutput: TeachingTurnOutput;
  });
  Object.assign(ctx, { board, boardForTurn, exitTicketState, exitTicketHistory, rawTeachingOutput, evaluation, teachingOutput, effectiveTeachingOutput, previousClassroomStage, peerTriggered, effectiveLearnerMessage, peerMessage, peerStrategy, peerFollowUpQuestions, peerDebug, peerRuntimeEnvelope, nextStageDecision, learnerStateContext, classroomContext, classroomEvents, stageHistory, lastStage, teachingControlContext, narratedReply, deliveredSupplement, assistantMessage, visualsCtx });
}
