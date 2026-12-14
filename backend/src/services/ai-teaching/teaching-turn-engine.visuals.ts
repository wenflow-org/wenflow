/* eslint-disable @typescript-eslint/no-explicit-any */
import { logger } from '../../utils/logger';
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
import { fenceLearnerMessagesForModel } from './input-fence';
import { memoryTraceService } from '../memory/memory-trace.service';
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
import { designBoard, designVisualCanvasBoard, isVisualCanvasBoardEnabled } from './teaching-board-design.service';
import { enqueueTurnObservation } from './teaching-observer.service';
import { applyBoardPresenceGate, resolveTeachingPrecheckMode, type TeachingPrecheck } from './teaching-precheck.service';
import { resolveEndIntent, resolveSkipExplanationRequest } from './student-intent';
import {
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

/**
 * 进板书准备之前就知道的板书在场性：本任务已有持久板 → 有；还没有 → 未知（本轮可能要现画）。
 * 前置判定要在板书准备之前起跑，只能先给它这个；本轮才画出来的板，等板书定下来后
 * 再由 prepareTurnBoardContext 补一次板书在场性门控。
 */
export function boardPresenceBeforeTurn(
  artifacts: { board?: BoardState | null } | null | undefined,
  taskId: unknown,
): boolean | undefined {
  const stored = artifacts?.board ?? null;
  return stored && stored.taskId === String(taskId) && stored.figure ? true : undefined;
}

export async function prepareTurnBoardContext(ctx: Record<string, any>): Promise<void> {
  const { sessionId, session, message, options, context, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, previousLessonReport, isResumeContinue, turnInput, effectiveInitialKnowledgeState, frozenKnowledgeState, previousClassroomStage, nextStageDecision, turnMemoryWarmup, supplementPromotion, submittedCheckpoint, exitTicketState, boardLessonPlan, lessonPhaseEnabled, predictionReady, precheckPending } = ctx;
  // 共享白板（2026-10-28 接线）：任务级持久板书，不是一次性配图。
  // 首轮先建板、再把「板上真实有什么」送进老师输入；后续轮老师先说、同轮刷新板（方案 A）。
  // 开课消息（analysis.openingMode）是系统欢迎语，不是教学回合：首课首轮时它已经在历史里，
  // 按「assistant 消息数 === 0」判首轮会永远不成立，白板整节课都建不起来。
  const previousTeachingAssistantCount = session.messages.filter(
    (m) => m.role === 'assistant' && !(m.analysis as { openingMode?: unknown } | undefined)?.openingMode,
  ).length;
  const storedBoard = (sessionArtifacts as { board?: BoardState | null }).board ?? null;
  const taskChanged = !!storedBoard && storedBoard.taskId !== String(session.taskId);
  let board: BoardState | null = storedBoard && !taskChanged ? storedBoard : null;
  const isFirstTurnOfTask = previousTeachingAssistantCount === 0 || taskChanged;
  const visualOpportunity = buildVisualOpportunity(updatedMessages, session.topic, context.taskMaterialPayload ?? null);
  const persistedPhaseState = normalizeLessonPhaseState(previousTeachingState.lessonPhase);
  // 2026-12-03 白板定位纠偏：论证/分类课也允许用白板作为结构化认知支架，不再整块禁板。
  const answerBoardTask = false;
  // 阶段协议下板书是整节课的参照物，首轮没画出来不能整节课都没有：点名/建构阶段每回合允许再试一次，
  // 全课最多 BOARD_DESIGN_MAX_ATTEMPTS 次。绘图员明确「这课不该画板」或材料被概括成短语时不重试（是判断不是故障）。
  const boardDesignAttempts = Number((sessionArtifacts as { boardDesignAttempts?: unknown }).boardDesignAttempts || 0);
  const boardRetryDue = lessonPhaseEnabled
    && !answerBoardTask
    && !board
    && !isFirstTurnOfTask
    && boardDesignAttempts > 0
    && boardDesignAttempts < BOARD_DESIGN_MAX_ATTEMPTS
    && (persistedPhaseState?.phase === 'orient' || persistedPhaseState?.phase === 'build');
  let boardDesignFailures = board ? 0 : boardDesignAttempts;
  // 文字优先开关（2026-11-26）：显式关闭整课板书，用于纯文字课或对照实验；
  // 关闭后课堂仍可经视觉节点按需插单图（visualIntent 路径不受影响）。
  // 2026-12-10 生成式知识可视化模式（visual-canvas）：不再在老师说话前阻塞建「大纲板」，
  // 改为老师先说话并早发 delta 后，在 applyTurnVisualsPipeline 里紧跟本轮讲解按需生成/生长。
  const visualCanvasEnabled = typeof isVisualCanvasBoardEnabled === 'function'
    && typeof designVisualCanvasBoard === 'function'
    && isVisualCanvasBoardEnabled();
  if (!visualCanvasEnabled && !board && !answerBoardTask && process.env.BOARD_DESIGN_DISABLED !== '1' && (isFirstTurnOfTask || boardRetryDue)) {
    const intent = decideBoardIntent({
      taskType: context.taskType,
      kind: visualOpportunity?.kindHint ?? null,
      studentText: message,
      lastTeacherText: null,
      boardNumbers: [],
    });
    // 绘图员的材料入口走回退链（材料本体 → 章节原文 → 资料投影）：此前只有第一条，而 path-task-design
    // 不写 materialPayload 时它就是 null——实录里绘图员拿到的 task.material=null，只能画出一屏勾叉。
    const designedPromise = designBoard({
      task: {
        title: context.taskTitle,
        description: context.taskDescription,
        taskType: context.taskType,
        material: resolveBoardMaterial({
          taskMaterialPayload: context.taskMaterialPayload,
          excerpts: context.activeTaskMaterialExcerpts,
          materials: context.materials,
        }),
        verifiedFacts: context.verifiedFacts ?? null,
      },
      scenario: {
        subject: session.subject,
        topic: session.topic,
        learnerLevel: lessonContract.anchor?.learnerBaseline || 'beginner',
      },
      studentSays: message,
      kindHint: visualOpportunity?.kindHint ?? null,
      questionIntent: intent,
      lastTeacherReply: null,
      lessonAnchor: lessonContract.anchor
        ? { mainQuestion: lessonContract.anchor.mainQuestion, criteria: lessonContract.anchor.criteria.map((c) => c.text) }
        : null,
      instruction:
        BOARD_DESIGN_BASE_INSTRUCTION
        + intent.instruction
        // 阶段协议下：一块板管一节课——开课画完整并标好教学段，之后讲一段露一行、行列不再改
        + (lessonPhaseEnabled ? BOARD_LESSON_PLAN_INSTRUCTION : ''),
    }, { userId: session.userId, sessionId: session.id, taskId: session.taskId }, { lessonPlan: lessonPhaseEnabled });
    // 首轮本就要花约 10s 画板：预测藏在这段时间里，不再额外占学生等待
    const designed = await Promise.all([designedPromise, predictionReady]).then(([result]) => result);
    if (boardRetryDue) {
      logger.info('[AITeaching] 首轮板书未生成，阶段协议下重试设计', {
        sessionId,
        taskId: session.taskId,
        attempt: boardDesignAttempts + 1,
      });
    }
    if (designed.figure) {
      const actualKind = String((designed.figure as { kind?: unknown }).kind ?? '');
      const finalIntent = !visualOpportunity?.kindHint && actualKind
        ? decideBoardIntent({
            taskType: context.taskType,
            kind: actualKind,
            studentText: message,
            lastTeacherText: null,
            boardNumbers: [],
          })
        : intent;
      board = openBoard(String(session.taskId), designed.figure, { conceal: 'takeaway', intent: finalIntent });
    } else {
      boardDesignFailures = /^(?:teaching-board-design declined|material-paraphrase-board)/.test(String(designed.reason || ''))
        ? BOARD_DESIGN_MAX_ATTEMPTS
        : boardDesignAttempts + 1;
      logger.warn('[AITeaching] 首轮白板未生成（fail-open，纯文字继续）', {
        sessionId,
        taskId: session.taskId,
        reason: designed.reason,
        attempts: boardDesignFailures,
      });
    }
  }
  await predictionReady;

  // 学生意图（结束本课 / 跳过讲解）要在算阶段视图之前定下来。前置判定在进板书准备前就起跑了，
  // 板书设计、学习预测这段时间它一直在并行跑，这里等到它为止。意图门现在只认模型判定
  //（student-intent.ts 已删除全部词面兜底）；shadow 模式也会返回判定供意图门使用。
  const precheck: TeachingPrecheck | null = await (precheckPending ?? Promise.resolve(null));
  // 提示词控制仍按模式注入：shadow 只借判定做意图门，不改变老师本轮拿到的 control。
  const promptPrecheck = resolveTeachingPrecheckMode() === 'on' ? precheck : null;
  const endIntent = resolveEndIntent(precheck);

  // 课堂阶段协议（2026-11-26）：本轮所处阶段、能否出题、板书露到哪一段。必须在调老师之前算好——
  // 老师要看着「本轮屏幕上真实露出的板」说话，出题时机也要先在载荷里定下来。
  // 教学段、段数夹取与阶段推进统一在 resolveTurnPhaseView 内收口。
  const previousCheckpointRows = Array.isArray(previousTeachingState.checkpointHistory)
    ? previousTeachingState.checkpointHistory
    : [];
  const { taughtSoFar, phaseView } = resolveTurnPhaseView({
    session,
    board,
    persistedPhaseState,
    lessonPhaseEnabled,
    lessonContract,
    context,
    previousTeachingAssistantCount,
    isResumeContinue,
    submittedCheckpoint,
    checkpointJudgement: options.checkpointJudgement,
    previousTeachingState,
    previousCheckpointRows,
    endIntentIsEnd: endIntent.isEndIntent,
    learnerSkipRequested: resolveSkipExplanationRequest(precheck).requested,
    message,
    exitTicketState,
    precheck,
  });
  /**
   * 本轮学生屏幕上的板：按阶段露出。空壳矩阵不出。
   * 能分段的板：点名阶段只露行列名骨架，建构阶段讲一段露一行，建构之后全图。
   * 不能分段的板（位置线/循环/层级…）没有骨架态可拆，开课即全图——它就是点名阶段的「地图总览」，
   * 比第二轮突然冒出来一块板更稳。段数按板自己的分段算（教学段可能来自知识点，数量未必对得上）。
   */
  const boardViewForTurn = (source: BoardState | null): BoardState | null => {
    if (!source) return null;
    if (!phaseView) return source;
    if (isDegenerateFirstBoard(source)) return null;
    const ownSegments = boardSegmentCount(source.figure?.maskedSpec);
    if (ownSegments <= 0) return source;
    const level = phaseView.state.phase === 'orient'
      ? 0
      : phaseView.state.phase === 'build'
        ? Math.min(Math.max(1, phaseView.state.segment), ownSegments)
        : ownSegments;
    return revealBoardTo(source, level);
  };
  let boardForTurn: BoardState | null = null;
  boardForTurn = boardViewForTurn(board);
  // 本轮才现画的板：请求判定时板书在场性还不知道，板书定下来后补一次结构门控
  applyBoardPresenceGate(precheck, !!boardForTurn?.figure);
  Object.assign(ctx, { board, boardDesignFailures, boardDesignAttempts, phaseView, boardForTurn, storedBoard, taskChanged, boardLessonPlan, previousCheckpointRows, previousTeachingAssistantCount, visualOpportunity, taughtSoFar, lessonPhaseEnabled, predictionReady, isFirstTurnOfTask, boardViewForTurn, precheck, promptPrecheck, endIntent });
}

export async function applyTurnVisualsPipeline(ctx: Record<string, any>): Promise<void> {
  const { sessionId, session, message, options, context, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, teachingOutput, effectiveTeachingOutput, assistantMessage, boardDesignFailures, boardDesignAttempts, phaseView, completionReady, isResumeContinue, opportunityForTurn, deferWholeStructureFigure, visualOpportunity, nextStageDecision, turnInput, deliveredSupplement, narratedReply, isFirstTurnOfTask, boardViewForTurn } = ctx;
  let { board, boardForTurn } = ctx;
  if (!board && (teachingOutput.figure || teachingOutput.diagram)) {
    logger.info('[AITeaching] 本轮无 boardContext，丢弃模型输出的 figure/diagram', {
      sessionId,
      taskId: session.taskId,
      figureKind: teachingOutput.figure?.kind ?? null,
      hasDiagram: Boolean(teachingOutput.diagram),
    });
    delete teachingOutput.figure;
    delete teachingOutput.diagram;
  }

  // 有板时视觉由板书承载：模型若仍交了视觉意图，平台不会出图（下方节点只在无板时跑），
  // 留着这条意图等于给前端/日志一个不会兑现的承诺——直接丢。
  if (board && teachingOutput.visualIntent) {
    delete teachingOutput.visualIntent;
  }

  // 视觉节点（2026-11-26 契约层拆分）：模型只交 `visualIntent`（关系 + 焦点），
  // 图由独立节点按 teaching-board-design 单图模式生成；失败 fail-open。
  // 有板时不画一次性配图（板书是任务级现场）；旧提示词仍给 figure 时以模型为准。
  // 模型漏交 intent 时，用编排层的机会判据还原（时机是代码定的，模型只补关系/焦点）——
  // 实测 flash 会把这个可选字段整个省掉；漏字段不能等于「本轮不出图」。
  const visualIntent = teachingOutput.visualIntent?.need
    ? teachingOutput.visualIntent
    : intentFromOpportunity(opportunityForTurn);
  const synthesizedIntent = !teachingOutput.visualIntent?.need && Boolean(visualIntent);
  const visualCanvasEnabled = typeof isVisualCanvasBoardEnabled === 'function'
    && typeof designVisualCanvasBoard === 'function'
    && isVisualCanvasBoardEnabled();
  if (!visualCanvasEnabled && !board && visualIntent && !teachingOutput.figure) {
    if (detectArgumentClassificationAsk(teachingOutput.reply)) {
      logger.info('[AITeaching] 本轮让学生判断句子归属（前提/结论），跳过视觉节点（图即答案）', {
        sessionId,
        taskId: session.taskId,
      });
    } else if (detectExerciseLeakInReply(teachingOutput.reply)) {
      logger.info('[AITeaching] 本轮布置了学生自己画/排的练习，跳过视觉节点（防答案泄漏）', {
        sessionId,
        taskId: session.taskId,
      });
    } else {
      logger.info('[AITeaching] 视觉节点开始出图', {
        sessionId,
        taskId: session.taskId,
        relation: visualIntent.relation,
        kindHint: visualIntent.kindHint ?? null,
        focus: visualIntent.focus,
        synthesizedIntent,
      });
      const planned = await planVisualFigure({
        intent: visualIntent,
        task: {
          title: context.taskTitle,
          description: context.taskDescription,
          taskType: context.taskType,
          material: resolveBoardMaterial({
            taskMaterialPayload: context.taskMaterialPayload,
            excerpts: context.activeTaskMaterialExcerpts,
            materials: context.materials,
          }),
        },
        scenario: { subject: session.subject, topic: session.topic, learnerLevel: 'beginner' },
        studentSays: message,
        lastTeacherReply: null,
        opportunityInstruction: opportunityForTurn?.instruction ?? null,
        context: { userId: session.userId, sessionId: session.id, taskId: session.taskId },
      });
      if (planned.figure) {
        teachingOutput.figure = planned.figure;
        teachingOutput.visualIntent = visualIntent;
        logger.info('[AITeaching] 视觉节点产出图', {
          sessionId,
          taskId: session.taskId,
          relation: visualIntent.relation,
          kind: planned.figure.kind,
          synthesizedIntent,
        });
      }
    }
  }

  // 课堂结构图（2026-09-27 双通道重构，owner 终审：扩散生图停用、结构类走代码渲染）：
  // 不需要生成——skill 出口已归一化/过滤（normalizeDiagram），这里只过防答案泄漏硬闸
  // （与配图同一条 9/24 审计结论：回复在同轮布置"你自己排/画"练习时不得给结构图）。
  if (teachingOutput.diagram) {
    if (detectExerciseLeakInReply(teachingOutput.reply)) {
      logger.info('[AITeaching] 本轮回复布置了由学生自己排/画的练习，跳过结构图（防答案泄漏）', {
        sessionId,
        taskId: session.taskId,
      });
    } else {
      assistantMessage.diagrams = [teachingOutput.diagram];
    }
  }

  // 位置线图（2026-09-27 双通道重构 Scope B，同一条防答案泄漏硬闸）：
  // 追及/相遇题里"学生自己画位置线"正是练习本体——本轮布置了这类练习就不能给图，给了等于把答案摆出来。
  if (teachingOutput.figure && board) {
    // 板书层接管视觉后，老师本轮再出一张一次性配图会盖掉常驻白板（下方 board 分支只在
    // assistantMessage.figures 为空时挂板）。白板是任务级现场，优先级高于临时配图。
    logger.info('[AITeaching] 已有共享白板，跳过老师本轮一次性配图', {
      sessionId,
      taskId: session.taskId,
      kind: teachingOutput.figure.kind,
    });
  } else if (teachingOutput.figure) {
    // 课中图不挂结论注（用户 2026-10-23 硬指令）：caption / note 在实测里几乎只在替学生答题。
    const deReviewed = stripInLessonAnnotations(teachingOutput.figure);
    // 读图/复述题不扣图，改为脱敏：把被问的答案从图上挖掉，结构照常给学生看（外部讨论定案）
    const maskedFigure = maskFigureForQuestion(deReviewed, teachingOutput.reply);
    let wanted: typeof deReviewed = {
      ...deReviewed,
      // 学科调色板在这里盖章（模型不参与）：同一份 spec 换个学科就是另一套色相/材质，
      // 只影响观感，不改变任何几何与语义。模型自己给了合法 palette 则以它为准。
      palette: deReviewed.palette || paletteOfSubject(session.subject),
    };
    // 库侧快照只在这条出图分支里取：会话上限、同图型配额、同骨架去重共用一次查询
    const figureGate = await figureGateSnapshot(sessionId, wanted.kind);
    if (detectArgumentClassificationAsk(teachingOutput.reply)) {
      logger.info('[AITeaching] 本轮让学生判断句子归属（前提/结论），跳过本轮图（图即答案）', {
        sessionId,
        taskId: session.taskId,
        kind: wanted.kind,
      });
    } else if (detectExerciseLeakInReply(teachingOutput.reply)) {
      logger.info('[AITeaching] 本轮回复布置了由学生自己画的练习，跳过位置线图（防答案泄漏）', {
        sessionId,
        taskId: session.taskId,
      });
    } else if (figureNumbersFightReply(wanted, teachingOutput.reply)) {
      // 图文数字打架（2026-10-21 走查 #15）：同一回合里正文说一套数、图上画另一套，学生只会更懵。
      // 判据是确定性对账：图内标签里的数字一个都没在正文出现（且两边都有多个数字）→ 判为编数，不出图。
      logger.warn('[AITeaching] 图内数字与正文完全对不上，跳过本轮图', {
        sessionId,
        taskId: session.taskId,
        kind: wanted.kind,
        figureNumbers: collectFigureNumbers(wanted).slice(0, 8),
        replyNumbers: [...collectReplyNumbers(teachingOutput.reply)].slice(0, 8),
      });
    } else if (teachingOutput.control?.checkpoint) {
      // 出题回合不出图（2026-10-23 第五批外审：14 张里 5 张的判词是「老师这一轮让学生自己产出，
      // 图里已经把答案给出」）。文案层拦不住——模型会在追问句之外顺手把结论画好；
      // 而「本轮发了检查点」是确定性信号：这一刻学生该动手，不该看见成品图。
      logger.info('[AITeaching] 本轮发了检查点（学生要自己产出），跳过本轮图', {
        sessionId,
        taskId: session.taskId,
        kind: wanted.kind,
      });
    } else if (figureRestatesReply(wanted, teachingOutput.reply)) {
      // 「图只是把这段回复抄进框里」不再出图（2026-10-23 外部视觉评审：86% 被判多余）。
      logger.info('[AITeaching] 图只是复述本轮正文，跳过本轮图', {
        sessionId,
        taskId: session.taskId,
        kind: wanted.kind,
      });
    } else if (figureGate.total >= resolveFigureMaxPerSession()) {
      // 会话配额是**硬闸**（2026-10-19）：提示词里的"上限"只是建议，模型仍会每轮出图——
      // 实跑地理课一节课出了 12 张同类图，读起来就是"老师每轮都在摆同一张表"。
      logger.info('[AITeaching] 本会话图数已达上限，跳过本轮图', {
        sessionId,
        taskId: session.taskId,
        kind: wanted.kind,
        count: figureGate.total,
      });
    } else if (figureGate.kindCount >= figureGate.kindCap) {
      // 总量闸门之外再按图型封顶（2026-10-21 真课）：同一节课 10 张位置线，
      // 其中几张只是换了标签——学生看到的是「老师反复摆同一张图」。
      // 2026-10-22：配额按证据等级分配（A 4 / B 4 / C 3 / D 2），见 doc/DIAGRAM_PEDAGOGY_RESEARCH.md
      logger.info('[AITeaching] 本会话该图型已达上限，跳过本轮图', {
        sessionId,
        taskId: session.taskId,
        kind: wanted.kind,
        count: figureGate.kindCount,
        cap: figureGate.kindCap,
      });
    } else if (!shouldEmitFigureAmong(figureGate.figures, wanted)) {
      // 与上一轮同一张图（学生只改了措辞）→ 不再重摆；下方悬空引用清理会把"见下图"一并剥掉
      logger.info('[AITeaching] 本会话已有同骨架的图（只改了措辞/条目），跳过重复渲染', {
        sessionId,
        taskId: session.taskId,
        kind: wanted.kind,
      });
    } else {
      // 走完全部闸门才下发。读图/复述题在这里脱敏：把被问的答案挖掉（点/辅助线标签→？，
      // 关系名→？），结构照常呈现——外部讨论定案：扣图会让学生面对一句悬空的「看图」。
      if (maskedFigure !== null && maskedFigure !== deReviewed) {
        wanted = maskedFigure;
        logger.info('[AITeaching] 本轮是读图/复述题，图已脱敏后下发', {
          sessionId,
          taskId: session.taskId,
          kind: wanted.kind,
        });
      }
      assistantMessage.figures = [wanted];
      // 出图来源留痕（2026-10-21）：评审要能回答「这张图为什么出现」。
      // 模型自己给的理由在 figure.why；这里记的是编排层有没有给机会、因为什么给、建议了什么图型。
      assistantMessage.figureSource = {
        trigger: opportunityForTurn ? 'opportunity' : 'model',
        reason: opportunityForTurn?.reason ?? null,
        kindHint: opportunityForTurn?.kindHint ?? null,
        ruleWhy: opportunityForTurn?.ruleWhy ?? null,
        matched: opportunityForTurn?.matched ?? [],
      };
    }
  }

  // 纠正语境（修复批 7，BOARD_MISMATCH critical×2：板书固化学员已纠错误）：误解轮的假设
  // 持久化进 teachingState.lastCorrectionNotes（cap 5、按假设去重），本课后续所有刷新轮
  // 都带着「不得保留学员被纠正前错误版本」的清除禁令——设计器盲重建（不收当前板面）时
  // 否则会把学员错版原样抄回（实证 badf3f77：turn4 纠正试用期档位后 rev4 仍挂错版到课终）。
  // 注意：teachingState 本体在下方才构建，这里先算好语境，持久化在声明后统一落。
  const turnMisconceptions = Array.isArray(teachingOutput.analysis?.misconceptions)
    ? (teachingOutput.analysis.misconceptions as Array<{ conceptKey?: unknown; hypothesis?: unknown }>)
      .filter((m) => m && typeof m === 'object')
    : [];
  const mergedCorrectionNotes = mergeCorrectionNotes(
    (previousTeachingState as { lastCorrectionNotes?: BoardCorrectionNote[] }).lastCorrectionNotes,
    turnMisconceptions,
    updatedMessages.length,
  );
  const correctionDirective = buildCorrectionDirective(mergedCorrectionNotes);
  const correctionNotesChanged = mergedCorrectionNotes
    !== (previousTeachingState as { lastCorrectionNotes?: BoardCorrectionNote[] }).lastCorrectionNotes;

  // 共享白板（方案 A，2026-10-28 接线）：老师先说完 → 识别「换了例子/条件」→ 同轮刷新板 →
  // 随本轮消息下发。首轮的板已在调用老师前建好；这里只处理后续轮。
  /** 换板/纠错后把新 spec 落到板上。阶段协议下轴冻结：行列变了就不换；分段标记丢了按原板补回。 */
  const applyBoardRefresh = (source: BoardState, nextSpec: unknown, reason: 'new-example' | 'correction'): BoardState => {
    // isAxisCompatible 对入参是防御式读取（空值直接放行），nextSpec 声明为 unknown，这里按它的形参口径传，运行时原样透传
    if (phaseView && !isAxisCompatible(source.figure?.maskedSpec, nextSpec as { kind?: string; spec?: unknown } | undefined)) {
      logger.info('[AITeaching] 重画的板改了行列，轴冻结：保持原板', { sessionId, reason, kind: source.figure?.kind ?? null });
      return source;
    }
    const previousSpec = (source.figure?.maskedSpec ?? {}) as Record<string, unknown>;
    const merged = { ...(nextSpec as Record<string, unknown>) };
    for (const key of ['rowSegments', 'frameSegments']) {
      if (!(key in merged) && key in previousSpec) merged[key] = previousSpec[key];
    }
    return applyBoardOp(source, { type: 'update', reason }, merged) ?? source;
  };
  // 2026-12-10 生成式知识可视化白板（visual-canvas）：
  // 运行在 emitEarlyReplyDelta 之后——老师正文已呈现给学生。
  // 2026-12-14 耗时审计优化：此前每轮无条件同步重绘整块 HTML 白板，实测在正文输出完后额外阻塞
  // 10s～47s（「本回合仍在生成…」卡死输入框），且重绘内容常与老师正文指代错位。
  // 改为：① 遵循「一块板管一节课」——已有白板时默认不每轮同步重绘（仅非 dialogue 模式且模型显式
  // visualIntent.need=true 时才增量更新）；② 首次生成/显式更新加 15s 超时保护（fail-open），绝不卡死回合。
  const isDialogueProfile = phaseView?.state.profile === 'dialogue';
  const prevSpec = board?.figure?.kind === 'visual-canvas'
    ? (board.figure.maskedSpec as Record<string, unknown>)
    : null;
  const teacherExplicitVisual = teachingOutput.visualIntent?.need === true;
  const shouldRunVisualCanvas = visualCanvasEnabled
    && process.env.BOARD_DESIGN_DISABLED !== '1'
    && !isResumeContinue
    && Boolean(teachingOutput.reply)
    && (!prevSpec || (!isDialogueProfile && teacherExplicitVisual));

  if (shouldRunVisualCanvas) {
    const VISUAL_CANVAS_TIMEOUT_MS = 15_000;
    const designPromise = designVisualCanvasBoard({
      task: {
        title: context.taskTitle,
        description: context.taskDescription,
        taskType: context.taskType,
        material: resolveBoardMaterial({
          taskMaterialPayload: context.taskMaterialPayload,
          excerpts: context.activeTaskMaterialExcerpts,
          materials: context.materials,
        }),
        verifiedFacts: context.verifiedFacts ?? null,
      },
      scenario: {
        subject: session.subject,
        topic: session.topic,
        learnerLevel: lessonContract.anchor?.learnerBaseline || 'beginner',
      },
      studentSays: message,
      teacherReply: teachingOutput.reply,
      previousBoard: prevSpec
        ? {
            title: String(prevSpec.title ?? ''),
            visualSummary: String(prevSpec.visualSummary ?? ''),
            html: typeof prevSpec.html === 'string' ? prevSpec.html : undefined,
          }
        : null,
      lessonAnchor: lessonContract.anchor
        ? { mainQuestion: lessonContract.anchor.mainQuestion, criteria: lessonContract.anchor.criteria.map((c) => c.text) }
        : null,
      turnIndex: Math.max(1, session.messages.filter((m: any) => m.role === 'assistant').length + 1),
    }, { userId: session.userId, sessionId: session.id, taskId: session.taskId });

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const designed = await Promise.race([
      designPromise,
      new Promise<{ outcome: 'skip'; reason: string }>((resolve) => {
        timeoutHandle = setTimeout(() => resolve({ outcome: 'skip', reason: 'visual-canvas-timeout-15s' }), VISUAL_CANVAS_TIMEOUT_MS);
      }),
    ]).finally(() => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    });

    if (designed.outcome === 'figure') {
      board = board
        ? applyBoardOp(board, { type: 'update', reason: 'new-example' }, designed.figure) ?? board
        : openBoard(String(session.taskId), designed.figure, { conceal: 'none' });
      logger.info('[AITeaching] 生成式知识可视化白板已更新', {
        sessionId,
        taskId: session.taskId,
        action: designed.action,
        revision: board.revision,
        interactive: Boolean((designed.figure.spec as Record<string, unknown> | undefined)?.interactive),
      });
    } else if (designed.outcome === 'keep') {
      logger.info('[AITeaching] 生成式白板本轮保持不变', {
        sessionId,
        taskId: session.taskId,
        reason: designed.reason,
      });
    } else {
      logger.warn('[AITeaching] 生成式白板未产出（fail-open，保持原状）', {
        sessionId,
        taskId: session.taskId,
        reason: designed.reason,
      });
    }
  }

  // 阶段协议下板书只设计一次（一块板管一节课）：逐轮重画——换例也好、纠正也好——都会把学生正在对照的
  // 参照物换掉；而且矩阵板换例必然换行列名，画完也会被轴冻结退回，白等一次绘图。新例子、新数值写进正文。
  if (!visualCanvasEnabled && board && !isFirstTurnOfTask && !phaseView) {
    const intent = decideBoardIntent({
      taskType: context.taskType,
      kind: board.figure?.kind ?? null,
      studentText: message,
      lastTeacherText: teachingOutput.reply,
      boardNumbers: numbersOnBoard(board.figure?.maskedSpec),
    });
    // 阶段协议下轴冻结：只有老师明确换了对象/条件（scene，强信号）才允许重画；「老师提到了板上还没有的
    // 数字」这类弱信号不重画——实录里 8 个版本换了 6 次轴，学生每轮都要重新找参照物。
    if (intent.exampleChange !== 'none' && (!phaseView || intent.exampleChange === 'scene')) {
      // 换例重绘守门（2026-11-13 修复批 4b，BOARD_MISMATCH 聚类 major×3）：换例信号最弱一档
      // （老师只是提到板上还没有的数字，没说换成/改成/假设）常是**同例深挖**——此时重绘会把
      // 同一例子的板改成编造的变体，与教师开场口述/旧板自相矛盾（实证：财务课 rev2「付出货款
      // 0 元」被重绘成「付现 60 万」，老师照新板讲，整课口径翻车）。老师本句仍在引用旧板
      // 内容 → 判同例深挖，本轮保持旧板（可复算口径见 shouldSkipExampleRefresh）。
      const refreshGuard = shouldSkipExampleRefresh({
        intent,
        boardSpec: board.figure?.maskedSpec ?? null,
        teacherReply: teachingOutput.reply,
      });
      if (refreshGuard.skip) {
        logger.info('[AITeaching] 换例重绘抑制：换数信号但老师本句仍在引用旧板内容（同例深挖误触发），保持旧板', {
          sessionId,
          taskId: session.taskId,
          hits: refreshGuard.hits.slice(0, 6),
        });
        recordDegradation({
          source: 'ai-teaching/board-refresh',
          faultCategory: 'BOARD_REFRESH_STALE_OVERLAP',
          severity: 'P2_DEGRADED',
          impactedDimensions: ['board.revision'],
          mitigationApplied: 'skip-example-refresh-stale-overlap',
          rootCauseMessage: `variant refresh triggered by fresh numbers only while teacher reply still references old board content: ${refreshGuard.hits.slice(0, 4).join(' / ')}`,
        });
      } else {
        const designed = await designBoard({
          task: { title: context.taskTitle, description: context.taskDescription, taskType: context.taskType, material: context.taskMaterialPayload || null, verifiedFacts: context.verifiedFacts ?? null },
          scenario: {
            subject: session.subject,
            topic: session.topic,
            learnerLevel: lessonContract.anchor?.learnerBaseline || 'beginner',
          },
          studentSays: message,
          kindHint: board.figure?.kind ?? null,
          questionIntent: intent,
          lastTeacherReply: teachingOutput.reply,
          lessonAnchor: lessonContract.anchor
            ? { mainQuestion: lessonContract.anchor.mainQuestion, criteria: lessonContract.anchor.criteria.map((c) => c.text) }
            : null,
          instruction:
            (intent.exampleChange === 'scene'
              ? '老师这一轮换了对象/条件。把同一结构的板换成**当前这个情境**（对象、液体、条件标签全换）。'
              : '老师这一轮换了例子/条件。把同一结构的板换成**老师这一轮给的例子**（该换的词、数值、单位全换，旧例子不要留）。')
            + '结构、图型、副标注写法不变。' + intent.instruction
            + correctionDirective,
        }, { userId: session.userId, sessionId: session.id, taskId: session.taskId });
        if (designed.figure) {
          // 数字-指标绑定一致性守卫（修复批 36-②，BOARD-001 u04 reeval29 critical）：教师
          // 近轮「(指标)是/为(数字)亿」绑定与板面同数字异指标的行冲突时，把板面数字挖成
          // ?（答案不上板纪律：让学习者按教师口径填，不错着抄）。绑定取最近 6 条教师发言。
          const numberBindings = extractTeacherNumberBindings([
            teachingOutput.reply,
            ...session.messages.filter((m) => m.role === 'assistant').slice(-6).map((m) => String(m.content || '')),
          ]);
          const numberGuard = maskMismatchedBoardNumberLabels(designed.figure as any, numberBindings);
          if (numberGuard.masked.length > 0) {
            logger.warn('[AITeaching] 板面数字与教师绑定冲突，已挖空待学习者按教师口径填写', {
              sessionId,
              taskId: session.taskId,
              masked: numberGuard.masked.slice(0, 4),
            });
          }
          board = applyBoardRefresh(board, numberGuard.spec, 'new-example');
        } else {
          logger.warn('[AITeaching] 换板绘图被拒（保持旧板）', {
            sessionId,
            taskId: session.taskId,
            kind: board.figure?.kind ?? null,
            intent: `${intent.askAbout}/${intent.exampleChange}`,
            reason: designed.reason,
          });
        }
      }
    } else if (turnMisconceptions.length > 0) {
        // 纠正轮确定性刷新槽位（修复批 7）：误解轮常规意图不刷 → 板面错过纠正机会
        //（实证 badf3f77 turn4：教师纠正试用期档位，rev 停在 2，错版后被后续盲重建沿袭到课终）。
        // 带清除指令强制重绘一次；4b 换例守门不适用——纠正不是换数，信号更强更明确。
        const designed = await designBoard({
          task: { title: context.taskTitle, description: context.taskDescription, taskType: context.taskType, material: context.taskMaterialPayload || null, verifiedFacts: context.verifiedFacts ?? null },
          scenario: {
            subject: session.subject,
            topic: session.topic,
            learnerLevel: lessonContract.anchor?.learnerBaseline || 'beginner',
          },
          studentSays: message,
          kindHint: board.figure?.kind ?? null,
          questionIntent: intent,
          lastTeacherReply: teachingOutput.reply,
          lessonAnchor: lessonContract.anchor
            ? { mainQuestion: lessonContract.anchor.mainQuestion, criteria: lessonContract.anchor.criteria.map((c) => c.text) }
            : null,
          instruction: '老师本轮纠正了学生的一个错误理解。把板面改成**老师本轮纠正后的正确口径**；'
            + '不得保留学生被纠正前的错误版本。结构、图型、副标注写法不变。'
            + intent.instruction + correctionDirective,
        }, { userId: session.userId, sessionId: session.id, taskId: session.taskId });
        if (designed.figure) {
          // 数字-指标绑定一致性守卫（修复批 36-②，BOARD-001 u04 reeval29 critical）：教师
          // 近轮「(指标)是/为(数字)亿」绑定与板面同数字异指标的行冲突时，把板面数字挖成
          // ?（答案不上板纪律：让学习者按教师口径填，不错着抄）。绑定取最近 6 条教师发言。
          const numberBindings = extractTeacherNumberBindings([
            teachingOutput.reply,
            ...session.messages.filter((m) => m.role === 'assistant').slice(-6).map((m) => String(m.content || '')),
          ]);
          const numberGuard = maskMismatchedBoardNumberLabels(designed.figure as any, numberBindings);
          if (numberGuard.masked.length > 0) {
            logger.warn('[AITeaching] 板面数字与教师绑定冲突，已挖空待学习者按教师口径填写', {
              sessionId,
              taskId: session.taskId,
              masked: numberGuard.masked.slice(0, 4),
            });
          }
          board = applyBoardRefresh(board, numberGuard.spec, 'correction');
          logger.info('[AITeaching] 纠正轮板书刷新：误解轮强制重绘，清除被纠正的错误表述', {
            sessionId,
            taskId: session.taskId,
            notes: mergedCorrectionNotes.map((note) => note.conceptKey).slice(0, 4),
          });
        } else {
          logger.warn('[AITeaching] 纠正轮板书刷新被拒（保持旧板）', {
            sessionId,
            taskId: session.taskId,
            reason: designed.reason,
          });
        }
      }
  }
  // 本轮最终下发的板：阶段协议下按露出程度取视图。练习泄漏闸只拦一次性配图，不再拦持久板——
  // 实录里老师一句「用一句话说」就让整块板本轮不上屏，下一轮才原样下发，学生对着空屏听老师「指板」。
  boardForTurn = boardViewForTurn(board);
  if (boardForTurn && !assistantMessage.figures?.length
    && (phaseView || !detectExerciseLeakInReply(teachingOutput.reply))) {
    const boardDecision = decideBoardAttachment(boardForTurn, updatedMessages, paletteOfSubject(session.subject));
    if (boardDecision.kind === 'degenerate') {
      logger.warn('[AITeaching] 首版板书是空壳矩阵（全格已标出、无留白），本轮不摆板', {
        sessionId,
        taskId: session.taskId,
        kind: board.figure?.kind ?? null,
      });
    } else if (boardDecision.kind === 'attached') {
      assistantMessage.figures = boardDecision.figures;
      assistantMessage.figureSource = boardDecision.figureSource;
    }
  }

  // D10（A/B 报告 2026-10-13）：回复里出现"（见图）/我画了一个结构示意"这类指向附图的指引，
  // 但本轮实际没有任何 images/diagrams/figures（老师声称画了、图上却没有）→ 悬空引用，学生
  // 看到的是一句指向虚空的话。此时剥离该引用（回退到"文本脱离图仍成立"的原则，不阻断课堂）。
  {
    const hasAnyVisual = !!assistantMessage.images?.length
      || !!assistantMessage.diagrams?.length
      || !!assistantMessage.figures?.length;
    // 阶段协议下板书是**常驻对象**（前面回合已下发、学员屏幕上一直在），本轮不重发 figure
    // 不等于图上没有内容。2026-11-26 A4 实录：整合回合回复以「板上的图已经全露出来了」开头，
    // 本轮 figures 为空 → 被当成悬空引用剥离，剥掉「板上」后剩下「的图…」，句子直接断裂。
    if (!hasAnyVisual && !board && hasDanglingFigureReference(assistantMessage.content)) {
      const stripped = stripDanglingFigureReferences(assistantMessage.content);
      if (stripped && stripped !== assistantMessage.content) {
        logger.info('[AITeaching] 回复引用配图但本轮无图，剥离悬空图引用（D10）', {
          sessionId,
          taskId: session.taskId,
        });
        recordDegradation({
          source: 'ai-teaching/teaching-turn-engine',
          faultCategory: 'MODEL_OUTPUT_REWRITTEN',
          severity: 'P2_DEGRADED',
          impactedDimensions: ['teachingReply.danglingFigureReference'],
          mitigationApplied: 'strip-dangling-figure-reference',
          rootCauseMessage: String(assistantMessage.content).slice(0, 160),
        });
        assistantMessage.content = stripped;
      }
    }
  }

  // 相邻轮低增量重复护栏（issue #103 / E-02 语义卡环，最小版·**仅告警**）：
  // 判据与事后机械尺 r6post-eval.mjs mechTeacherLoop 同源（归一化字三元组 Jaccard ≥ 0.5），
  // 纯函数在 teaching-repetition-guard.ts。此处的定位是**观测**：不改写回复、不重调、不阻断
  // 课堂（主防线是提示词「相邻轮不得复述已教内容」）。命中即打一条 warn，供告警回看与
  // 后续「改动前后同读数对照」取证；若读数证实该护栏无用，删本块即完全回退。
  {
    const previousReply = findPreviousAssistantReply(updatedMessages);
    const repetition = assessAdjacentRepetition(previousReply, assistantMessage.content);
    if (repetition.lowIncrement) {
      logger.warn('[AITeaching] 相邻教学轮低增量重复（换措辞未增信息）', {
        sessionId: session.id,
        taskId: session.taskId,
        stage: nextStageDecision.stage,
        jaccard: Number(repetition.jaccard.toFixed(3)),
        sharedTrigrams: repetition.sharedTrigrams,
        novelRatio: Number(repetition.novelRatio.toFixed(3)),
        previousExcerpt: String(previousReply ?? '').slice(0, 120),
        currentExcerpt: String(assistantMessage.content ?? '').slice(0, 120),
      });
    }
  }

  if (!completionReady && hasPrematureNextStepLanguage(assistantMessage.content)) {
    logger.warn('[AITeaching] 教学回复越界，尚未满足结束条件却提到下一环节', {
      sessionId,
      taskId: session.taskId,
      reply: assistantMessage.content,
    });
  }

  // 白板指针随 assistant 消息落库（2026-11-13）：放在全部板面变更（换例重绘/figures 附加）
  // 之后，保证指向的就是本轮学习者最终可见的那一版。
  if (boardForTurn ?? board) {
    assistantMessage.boardState = {
      revision: (boardForTurn ?? board)!.revision,
      kind: board.figure?.kind ?? null,
      focusId: board.figure?.focusId ?? null,
      conceal: board.figure?.conceal ?? null,
    };
  }
  Object.assign(ctx, { board, boardForTurn, assistantMessage, teachingOutput, effectiveTeachingOutput, mergedCorrectionNotes, correctionNotesChanged });
}
