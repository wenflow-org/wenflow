import type { TeachingClosureProposal } from './teaching-closure-proposal';
import { boardPresenceBeforeTurn, prepareTurnBoardContext, applyTurnVisualsPipeline } from './teaching-turn-engine.visuals';
import { commitTeachingTurn } from './teaching-turn-engine.commit';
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
  MAX_EXIT_TICKET_ATTEMPTS,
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
import { isPluginEnabledSync } from '../plugin-states.service';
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
import { designBoard } from './teaching-board-design.service';
import { enqueueTurnObservation } from './teaching-observer.service';
import { startTurnPrecheck } from './student-intent';
import { resolveSchemaHypothesisState } from './teaching-schema-hypothesis';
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
 * 补充材料同轮复调的进度事件（2026-11-23）：经请求级流式通道下发（路由翻译为 SSE
 * `progress` 事件），前端在「正在查阅外部资料：…」状态行提示。非流式/测试上下文无
 * streamRequest 时静默——进度提示永不影响主流程。
 */
function emitSupplementProgress(stage: 'searching' | 'fusing' | 'reading-link', topic: string): void {
  try {
    getRequestContext()?.streamRequest?.onStream?.({ type: 'progress', stage, topic });
  } catch {
    // 进度事件失败不追责
  }
}
export { generateOpening, appendExitTicketToReply, ensureCheckpointQuestionVisible, stripLearnerNarrationOpening, resolveCompletionScope, computeLearnerShortAckStreak, hasUnverifiablePriorClaim, COMPLETION_SCOPE_OUT_MIN_TURNS } from './teaching-turn-preparation';
export async function processStudentMessage(
  sessionId: string,
  message: string,
  options: ProcessStudentMessageOptions = {},
): Promise<{
  analysis: TeachingTurnOutput['analysis'];
  aiResponse: string;
  /** 教学配图（owner 口径：图片是一种特殊的文字）——本轮老师临场要给学生看的一张图，内联在回复里 */
  images?: TeachingImage[];
  /** 课堂结构图（2026-09-27 双通道重构）——mermaid 源码，前端确定性渲染，内联在回复里 */
  diagrams?: TeachingDiagram[];
  /** 位置线/白板等确定性 SVG 图——2026-11-11：模拟链路需要把它交给虚拟学习者，否则学员"看不见图" */
  figures?: TeachingFigure[];
  /** 任务级持久白板的**学生可见面**（2026-11-30 全流程 VL）：未变化回合 figures 为空，但学生屏幕上板还在 */
  board?: ReturnType<typeof studentVisibleBoard>;
  strategies: string[];
  knowledgePoint: string | null;
  knowledgePoints: KnowledgePointStatus[];
  isCompletion: boolean;
  /**
   * 结构化收束卡（2026-12-10）：模型给出完成信号且契约达标时下发。
   * 前端据此渲染确认面板（完成并结算 / 再练一会儿），不再收到 isCompletion 就自动结算。
   */
  closureProposal?: TeachingClosureProposal | null;
  currentState: LearningStateMetrics;
  peerTriggered: boolean;
  peerMessage?: string;
  peerStrategy?: string | null;
  lessonPhase?: Record<string, any> | null;
  supplementaryMaterial?: Record<string, any> | null;
  promptDebug?: any;
  peerDebug?: any;
  shouldConfirmEnd?: boolean;
  endReason?: 'completion-candidate' | 'learner-requested-end' | null;
  autoEnded?: boolean;
  recovered?: boolean;
  checkpoint?: TeachingCheckpoint | null;
  /** 课堂契约（最低必须完成集）+ 本回合支线判定 + 实时报告：前端契约卡/支线标签直接消费。 */
  lessonContract?: LessonContract | null;
  lessonReport?: LessonReport | null;
  /** 课末独立终检题（待作答/通过/失败），前端「结课终检」卡直接消费 */
  exitTicket?: ExitTicket | null;
  branch?: {
    kind: string;
    need: string;
    active: string | null;
    remaining: number;
    parkingLot: Array<{ at: string; topic: string }>;
  } | null;
  wrapup?: SessionWrapupArtifact & {
    stateUpdate: LearningStateMetrics | null;
    duration: number;
    summarySource: 'model' | 'fallback';
    evaluationSource: 'model' | 'ai-fallback' | 'failed' | 'unavailable';
  };
  advisory?: ReplanAdvisory;
  revision: number;
  checkpointResolution?: {
    passed: boolean;
    understanding: number;
  };
}> {
  const hasLearnerImages = assertLearnerTurnInput(options, message);

  const operationClaim = options.operationClaim || await teachingSessionRepository.claimOperation(
    sessionId,
    options.checkpointId ? `checkpoint:${options.checkpointId}` : 'message',
    ['active', 'timeout'],
    requireTeachingRevision(options.expectedRevision)
  );
  // P2：回合期间心跳续租。操作租约已缩短到 2 分钟，教学回合可能含多次 LLM 调用跑几分钟，
  // 不续租会被并发请求误判为陈旧而抢占（进程崩溃则无人续租，最多 2 分钟自动释放）。
  const operationLeaseGuard = new TeachingOperationLeaseGuard(sessionId, operationClaim.operationId);
  operationLeaseGuard.start();
  let committed = false;
  /**
   * #173-1①：回合证据写入延后到 `commitTurnState` 成功之后执行。
   *
   * 此前三处证据写（checkpoint:result / anchor:result / checkpoint:attempt）都在提交**之前**，
   * 而它们各自 best-effort 吞错 ⇒ 提交失败回滚后「证据在、状态不在」：证据表里记了一次作答，
   * 教学状态却退回作答前（重试会再记一次，成功率分母与校准样本双双失真）。
   * 口径对齐同文件 `recordMisconceptions`（提交成功后写、失败只 warn）：接受「提交后崩溃丢证据」，
   * 比留下无法对账的孤儿证据更可控。
   */
  const deferredEvidence: Array<{ kind: string; write: () => Promise<unknown> }> = [];

  try {
    const session = operationClaim.session;
    const recovered = session.status === 'timeout';
    if (recovered) {
      logger.info('[AITeaching] 会话超时，本轮提交时自动恢复为活跃状态', { sessionId });
    }

    const submittedCheckpoint = options.checkpointId
      ? getPendingCheckpoint(session.teachingState)
      : null;
    if (options.checkpointId && (!submittedCheckpoint || submittedCheckpoint.id !== options.checkpointId)) {
      throw new Error('理解检查不存在或已处理');
    }

    const context = await buildTeachingScenarioContext(
      session.userId,
      session.taskId,
      session,
      options.interactionMeta,
      // 学习表现预测并行化（2026-11-26）：它是语气的软提示，不该挡在回合关键路径上——首轮与板书设计
      // 并行，其余轮在调老师之前等一下即可（复用命中时零成本）。
      { deferPrediction: true },
    );
    const predictionReady: Promise<void> = (context as typeof context & { pendingLearnerPrediction?: Promise<void> })
      .pendingLearnerPrediction ?? Promise.resolve();
    // 课堂阶段协议（2026-11-26，lesson-phase.ts）：任务课启用——课的结构由代码定（点名→分段建构→整合→
    // 迁移→审错→收束），出题只在整合/迁移/审错各 1 道，板书讲一段露一行。复习/延伸课与有效失败模式
    // 各有自己的流程，不套这条线；LESSON_PHASE_PROTOCOL=0 是应急回退开关（整条线退回旧节奏）。
    const lessonPhaseEnabled = process.env.LESSON_PHASE_PROTOCOL !== '0'
      && session.mode !== 'review'
      && session.mode !== 'extension'
      && context.taskMode !== 'productiveFailure';

  // 恢复续讲回合（resume-continue）：无学生新输入——不落库伪 user 消息，
  // 对话历史/LLM 可见输入保持纯历史，仅靠下方注入的 session-resumed 课堂事件驱动自然接续
  const isResumeContinue = options.kind === 'resume-continue';
  const updatedMessages = buildUpdatedMessages(session.messages, message, options, hasLearnerImages);

  const previousTeachingState = session.teachingState || {};
  const sessionArtifacts = parseSessionArtifacts(previousTeachingState);
  // 课堂契约（2026-11-19）：旧会话没有契约时按当前上下文补建；契约只在建课时冻结，本回合只读。
  const lessonContract: LessonContract = (sessionArtifacts.lessonContract as LessonContract | undefined)
    || buildLessonContract(context);
  const previousBranchState = normalizeBranchState(sessionArtifacts.branchState);
  context.lessonContract = lessonContract;
  context.branchState = previousBranchState;
  const previousLessonReport = sessionArtifacts.lessonReport as LessonReport | undefined;
  // 课末独立终检（2026-11-19）：与课内检查点分离的结课终检题。
  // 上一轮发题、本轮学生作答 → 先确定性判分；结果计入证据账本（kind=exit-ticket）与结课报告。
  const exitTicketTurn = await gradePendingExitTicket({
    exitTicketState: (sessionArtifacts.exitTicket as ExitTicket | undefined) || null,
    exitTicketHistory: sessionArtifacts.exitTicketHistory,
    kind: options.kind,
    message,
    // 判分上下文（材料/板书口径）：让终检裁判带着本课口径判，不盲判
    teachingState: session.teachingState,
  });
  let exitTicketState = exitTicketTurn.state;
  let exitTicketHistory = exitTicketTurn.history;
  const exitTicketAttempts = exitTicketTurn.attempts;
  const exitTicketVerdict = exitTicketTurn.verdict;
  const exitTicketGradedThisTurn = exitTicketTurn.graded;
  const exitTicketFormatMiss = exitTicketTurn.formatMiss;
  const contractGap = buildContractGapDirective(previousLessonReport, lessonContract);
  const contractGapDirective = contractGap.directive;
  const independentGapKcs = contractGap.independentGapKcs;
  context.branchDirective = [buildBranchDirective(previousBranchState, lessonContract), contractGapDirective]
    .filter(Boolean)
    .join('\n') || null;
  // 课内温故：计划持久化在 sessionArtifacts（开课时建立、随回合合并结果），
  // 而 context 每回合重建 → 必须回填，否则模型永远拿不到温故计划、结果也摘不到。
  const turnMemoryWarmup = resolveTurnMemoryWarmup(sessionArtifacts);
  if (turnMemoryWarmup) {
    context.memoryWarmup = turnMemoryWarmup;
  }
  // 教师补充槽晋升（活的 path 批次 E）：上一轮 control.supplement 请求 → 后台已入库 →
  // 本轮查库晋升为补充材料（进 scenario 给模型 + 进消息结果给前端卡片）；超轮次置过期。
  const supplementPromotion = promoteSupplementSlot(
    sessionArtifacts.supplement as SupplementSlot | undefined,
    session.userId,
    updatedMessages.length
  );
  const effectiveInitialKnowledgeState = cloneKnowledgePoints(
    Array.isArray(sessionArtifacts.initialKnowledgeState) && sessionArtifacts.initialKnowledgeState.length > 0
      ? sessionArtifacts.initialKnowledgeState
      : context.taskKnowledgeSeeds
  );
  const frozenKnowledgeState = normalizeFrozenKnowledgeState(
    effectiveInitialKnowledgeState,
    session.knowledgeState,
  );


  // 学生意图的前置判定提前起跑（2026-12-06）：结束本课、跳过讲解要在算阶段视图之前拿到裁决，
  // 所以不等板书准备结束——prepareTurnBoardContext 会在算阶段视图前等它（off/shadow 模式下立即得 null）。
  // 恢复续讲没有学生新输入：不判，否则会把上一句旧话再判一遍、当成这一轮的意图。
  const precheckPending = isResumeContinue ? null : startTurnPrecheck({
    messages: updatedMessages,
    taskTitle: context.taskTitle,
    taskDescription: context.taskDescription,
    // 决策模型要分清「作答」与「改结构」：把老师挂着的待答题和板书在场性一起给它，
    // 否则学生答错顺序最容易被误判成 schema_change_request（2026-12-04 spike）。
    teacherQuestion: getPendingCheckpoint(previousTeachingState)?.question ?? null,
    boardPresent: boardPresenceBeforeTurn(sessionArtifacts, session.taskId),
    // 判定留痕坐标（2026-12-09）：revision 与 commitTurnState 对齐，重放/重试幂等。
    // 只记「这一轮判了什么」，不改任何课堂行为。
    trace: { sessionId, revision: session.revision + 1 },
  });

  const boardCtx: Record<string, any> = { sessionId, session, message, options, context, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, previousLessonReport, isResumeContinue, effectiveInitialKnowledgeState, frozenKnowledgeState, previousClassroomStage: (previousTeachingState.classroomContext?.stage?.current as LearnStage | undefined), turnMemoryWarmup, supplementPromotion, lessonPhaseEnabled, predictionReady, submittedCheckpoint, exitTicketState, precheckPending };
  await prepareTurnBoardContext(boardCtx);
  const { boardDesignFailures, boardDesignAttempts, phaseView, phaseState, storedBoard, taskChanged, boardLessonPlan, previousCheckpointRows, previousTeachingAssistantCount, visualOpportunity, taughtSoFar, isFirstTurnOfTask, boardViewForTurn, endIntent, precheck, promptPrecheck } = boardCtx;
  let { board, boardForTurn } = boardCtx;
  // 阶段协议下不再逐轮注入「本轮必须出一次独立检查点」——出题时机由阶段机定，这句指令会和
  // 「本轮 emitCheckpoint=false」正面打架；要补哪个 KC 改在检查阶段的指令里点名。
  if (phaseView) {
    context.branchDirective = [buildBranchDirective(previousBranchState, lessonContract)]
      .filter(Boolean)
      .join('\n') || null;
  }

  const previousLinkReadCount = Number(sessionArtifacts.linkReadCount || 0);
  const linkPlan = planStudentLinkRead(message, sessionArtifacts, previousLinkReadCount, isPluginEnabledSync('web'));
  if (linkPlan.action === 'read') {
    emitSupplementProgress('reading-link', linkPlan.url);
  }
  const [anchorTarget, studentLinkOutcome] = await Promise.all([
    resolveAnchorProbeTarget({
      userId: session.userId,
      teachingState: previousTeachingState,
      emitCheckpoint: phaseView ? phaseView.emitCheckpoint : shouldEmitCheckpoint(session, previousTeachingState),
      learnerProjection: context.learnerProjection,
      masteredLastSeenAt: context.anchorMasteredLastSeenAt,
      messageCount: updatedMessages.length,
      now: simulatedNowOr(),
      /**
       * 契约缺口优先（2026-12-07 真人测试）：探针复用检查点这一个测量槽位。本节契约还缺独立
       * 证据时把槽位让给锚题（探的是上一课已掌握/在挣扎的 KC），这一轮就再也落不了本节
       * 缺的那个 KC 的独立证据——契约一直 met=false，最后卡住完成任务（PBL 实测：
       * 契约缺口是「按证据类型锁定驱动性问题」，锚题却挂在「区分知识点提问与驱动性问题」）。
       * 缺口轮让位给契约：本轮不出锚题，先补契约。
       */
      contractGapKcs: independentGapKcs,
    }),
    linkPlan.action === 'read'
      ? readStudentLink(session.userId, linkPlan.url)
      : Promise.resolve(null),
  ]);
  const resumedEvent = isResumeContinue
    ? buildClassroomEvent('session-resumed', '学生刚刚恢复本课堂会话，无新输入', {
        instruction: '自然地接续上一轮的教学推进：先一句话承接上次进度，再继续当前焦点知识点。不要询问"你想做什么/从哪继续"，不要重新自我介绍或重复开场。上一轮教师回复已经评价过学生最近一次作答（尤其是刚提交的小测/终检），本轮不要再复述、重评或换句话夸同一份答案；直接进入下一步教学动作。',
      })
    : null;

  const submittedCheckpointAttempts = submittedCheckpoint
    ? previousCheckpointRows.filter((row: any) => row?.checkpointId === submittedCheckpoint.id).length + 1
    : 0;
  const checkpointCorrectAnswer = describeCorrectAnswer(submittedCheckpoint);
  const exitTicketCorrectAnswer = exitTicketTurn.graded
    ? describeCorrectAnswer(exitTicketHistory[exitTicketHistory.length - 1])
    : null;
  // 跨轮假设推演态（2026-12-04 路线 A）：上一回合异步判定命中后，在这里取走并激活；
  // 检查点产生/作答、阶段切换、TTL 到期都视为假设态结束。
  const schemaHypothesis = resolveSchemaHypothesisState({
    sessionId: session.id,
    previousRevision: session.revision,
    previousState: previousTeachingState,
    messageCount: updatedMessages.length,
    checkpointTouched: !!submittedCheckpoint,
    phaseChanged: !!phaseView
      && String(previousTeachingState.lessonPhase?.phase || '') !== String(phaseView.state.phase || ''),
  });
  const turnInput = await buildTeachingTurnInput({
    ...session,
    // 断线续讲：把 session-resumed 追加进本轮可见事件（非续讲回合不带该键，行为不变）。
    ...(resumedEvent
      ? {
          teachingState: {
            ...previousTeachingState,
            classroomEventHistory: [
              ...(Array.isArray(previousTeachingState.classroomEventHistory)
                ? previousTeachingState.classroomEventHistory
                : []),
              resumedEvent,
            ],
          },
        }
      : {}),
    // B2/Q14：喂给模型前对学习者消息做输入围栏（正常文本原样；疑似注入被打标为不可信数据）。
    // 落库消息保持原文（见上方 updatedMessages），因此这里传的是围栏后的浅拷贝。
    messages: fenceLearnerMessagesForModel(updatedMessages),
    // 模型可见的看板投影（F1 修复轮 b）：evidenceSource 是服务端权威标注，只落库不进提示词
    //（提示词载荷与修复前逐字节一致，也避免模型回显该字段）。
    knowledgeState: frozenKnowledgeState.map((point) => ({
      name: point.name,
      status: point.status,
      progress: point.progress,
    })),
  }, context, {
    anchorTarget,
    // 检查点作答回合：把**客观裁决**显式送进本轮输入（报告 #14），让老师反馈口径与系统记录一致。
    // 2026-12-07：此前只注入 judgedBy==='code'；简答题升级到 model-rubric 语义复核后，复核负裁决
    // 不进这里（checkpointVerdict=null），老师按自己的判断写「答对了」，与存档 passed=false 打架。
    // 但也不能把 model-reference 当权威：它是「无答案键 → 模型自评掌握度」的弱信号，老师称学生答对
    // 时它常因知识点尚未晋升而判 false，拿它去压制老师会把一次正确回答硬说成错。故：
    // code（答案键）/ model-rubric（语义复核）→ 注入；model-reference（无答案键）→ 不注入。
    checkpointVerdict: options.checkpointJudgement
      && options.checkpointJudgement.judgedBy !== 'model-reference'
      ? {
          passed: options.checkpointJudgement.passed,
          detail: options.checkpointJudgement.detail ?? null,
          ...((options.checkpointJudgement.passed || submittedCheckpointAttempts >= CHECKPOINT_MAX_ATTEMPTS) && checkpointCorrectAnswer
            ? { correctAnswer: checkpointCorrectAnswer }
            : {}),
        }
      : null,
    exitTicketVerdict: exitTicketVerdict
      ? {
          ...exitTicketVerdict,
          // 2026-12-08：与课内检查点同一口径（见上面 checkpointVerdict 的注入条件）——
          // 答案键只在「答对 / 重答次数用尽」时才交给老师。此前终检路径无条件透传：
          // 学生还有一次重答机会时老师手里就握着正确答案，等于把泄底通道留在终检这条
          // 最该干净的路径上（与 checkpoint-feedback-guard 的 P0-1 同域）。
          ...((exitTicketVerdict.passed
            || exitTicketAttempts >= MAX_EXIT_TICKET_ATTEMPTS)
            && exitTicketCorrectAnswer
            ? { correctAnswer: exitTicketCorrectAnswer }
            : {}),
        }
      : null,
    ...(phaseView
      ? { emitCheckpoint: phaseView.emitCheckpoint, lessonPhase: phaseView }
      : {}),
    // 契约缺证据时必须给一次落证据的机会：常规节奏闸门按「当前焦点已考过/已收口」关闭，
    // 真课里就出现「核心 KC 缺独立证据、老师只能在正文里口头提问、证据永不落账」的死结。
    // 阶段协议下出题时机只有阶段机一个权威：forceCheckpoint 旁路不参与（它正是「小测跑步机」的发动机）。
    precheck: promptPrecheck,
    // 行为仲裁（不出题 / 材料可见性 / 掌握锁）用原始判定：模型给的确定值，shadow 也生效。
    behaviorPrecheck: precheck,
    activeHypothetical: schemaHypothesis.active,
    forceCheckpoint: !phaseView
      && previousLessonReport?.met === false
      && !previousTeachingState.pendingCheckpoint
      && ((Array.isArray(previousLessonReport.missingKcs) && previousLessonReport.missingKcs.length > 0)
        || independentGapKcs.length > 0)
      && previousTeachingAssistantCount >= 2
      // 2026-11-24 真跑复盘：刚判错就换题重测同一 KC（intervention 里也一样）会让课堂变成审讯。
      // 契约补证仍要落，但至少先让教师把「为什么错」讲两轮——冷却期由 checkpointHistory 的判错时刻计算。
      && !isCheckpointRetryCoolingDown(session, previousTeachingState)
      // 更强一层：唯一缺口就是刚判错的那个 KC 时，再测也拿不到「独立证据」（学生已被讲解/纠错），
      // 只会无限追打。此时停手，让本节 met=false 诚实收口，独立验证留给下一节。
      && !hasOnlyAlreadyFailedGaps([
        ...(Array.isArray(previousLessonReport.missingKcs) ? previousLessonReport.missingKcs : []),
        ...independentGapKcs,
      ], previousTeachingState),
  });
  // 教师补充材料（批次 E）：上一轮请求已入库 → 本轮把就绪载荷送进 scenario（模型可引用出处讲）。
  // 未就绪/刚过期 → 诚实回执 supplementStatus（supplementStatusForScenario）：此前零注入，
  // 学生秒回时老师只能「装失忆」，过期则静默吞掉承诺、永不交代（2026-11-22 切口 C）。
  if (supplementPromotion.payload) {
    (turnInput.scenario as Record<string, unknown>).supplementaryMaterial = supplementPromotion.payload;
  }
  const supplementStatus = supplementStatusForScenario(
    supplementPromotion,
    sessionArtifacts.supplement as SupplementSlot | undefined
  );
  if (supplementStatus) {
    (turnInput.scenario as Record<string, unknown>).supplementStatus = supplementStatus;
  }
  // 教学配图时机（代码裁决 → **显式**送进本轮输入）：上一轮画了字符结构 / 学生在描述位置 /
  // 当前任务本身就是结构化关系 → 本轮给模型一次出图机会。
  // 为什么必须显式送：实测埋在 2 万字 system prompt 里的规则会被忽略，写进本轮输入才生效。
  // 阶段协议下板书已在屏幕上时不再给「出图时机」：老师的一次性配图本来就会让位给常驻板（见下方 figure 分支），
  // 再塞一个出图信号只会让它白写一张 figure、或在正文里依赖一张不会出现的图。
  // 但「整课结构图」在点名/建构阶段不给机会：这一阶段正在一段一段建，预先画全图等于剧透后几段
  // 的关系（分段/时间邻近都破了）。等整合/迁移/审错再给，才是一张总结图。
  const deferWholeStructureFigure = shouldDeferWholeStructureFigure({
    phase: phaseView?.state.phase ?? null,
    hasBoard: Boolean(boardForTurn),
    reason: visualOpportunity?.reason ?? null,
  });
  const opportunityForTurn = deferWholeStructureFigure ? null : visualOpportunity;
  if (deferWholeStructureFigure) {
    logger.info('[AITeaching] 点名/建构阶段不给整课结构图机会（防剧透，留到整合后）', {
      sessionId: session.id,
      taskId: session.taskId,
      phase: phaseView?.state.phase ?? null,
    });
  }
  if (opportunityForTurn && !(phaseView && boardForTurn)) {
    (turnInput as { visualOpportunity?: typeof visualOpportunity }).visualOpportunity = opportunityForTurn;
  }
  // 白板上下文：**每轮都注入**——有板时是「板上写了什么」，没板时是一句正向的
  // 「本任务暂无板书，不要提及或假设任何图」（2026-11-03 心理学走查 S3-3）。
  // 为什么没板也要说话：提示词里「无 boardContext 则禁止看图指代」埋在 system prompt 里，
  // 真人走查实测会被忽略——模型靠"字段缺席"自己推断不出限制，于是假设有一块板并描述它的
  // 排布（一手「两栏」、一手「两个圈」）。正向告知写进本轮输入才生效。
  // 语义不翻转：figure/diagram 丢弃闸看的是 `board` 真值；提示词侧已按内容判（2026-11-03，rule15）；
  // #244 起文案与校验器信号同源（boardReachesStudent：degenerate 首版板永不下发，不得声称有板）。
  Object.assign(turnInput, boardPromptInputForTeacher(boardForTurn));
  // —— 学生贴链接·回合前预抓（2026-11-23，DeepSeek 调研 ③ 修正落法）——
  // URL 在调用模型前就能用正则确定性抽出：预抓（SSE reading-link 状态行）→ 注入本轮输入 →
  // **只调一次** teaching-turn（与 control.supplement 的二次调用不同路——那条路必须先答一轮
  // 才知道要不要搜；这条不需要）。独立配额（学生自带学习材料 ≠ 老师补料的每课 1 次）；
  // 闭卷/SSRF/配额不抓 → linkStatus 注入降级提示，老师明确说明而不是装没看见。
  let studentLinkPayload: { url: string; title: string; excerpt: string } | null = null;
  let studentLinkStatus: { status: string; url: string } | null = null;
  let studentLinkReadAttempted = false;
  if (linkPlan.action === 'read' && studentLinkOutcome) {
    studentLinkReadAttempted = true;
    if (studentLinkOutcome.ok && studentLinkOutcome.excerpt) {
      studentLinkPayload = { url: studentLinkOutcome.url, title: studentLinkOutcome.title || '学生发来的链接', excerpt: studentLinkOutcome.excerpt };
      logger.info('[AITeaching] 学生链接已读取并注入本轮', {
        sessionId,
        url: studentLinkOutcome.url,
        durationMs: studentLinkOutcome.durationMs,
        chars: studentLinkOutcome.excerpt.length,
      });
    } else {
      studentLinkStatus = { status: studentLinkOutcome.code || 'unreadable', url: linkPlan.url };
      logger.info('[AITeaching] 学生链接读取失败，注入降级提示', {
        sessionId,
        url: linkPlan.url,
        code: studentLinkOutcome.code,
        durationMs: studentLinkOutcome.durationMs,
      });
    }
  } else if (linkPlan.action === 'skip' && (linkPlan.reason === 'closed-book' || linkPlan.reason === 'web-disabled' || linkPlan.reason === 'unsafe-url') && linkPlan.url) {
    studentLinkStatus = {
      status: linkPlan.reason === 'closed-book' ? 'closed-mode' : linkPlan.reason === 'web-disabled' ? 'web-disabled' : 'unsafe',
      url: linkPlan.url,
    };
  }
  if (studentLinkPayload) {
    (turnInput.scenario as Record<string, unknown>).studentLinkMaterial = studentLinkPayload;
  }
  if (studentLinkStatus) {
    (turnInput.scenario as Record<string, unknown>).linkStatus = studentLinkStatus;
  }
  // 教学回合 wall-clock 超时兜底：LLM 挂起时避免操作租约（30min）被占导致会话内所有操作 409 BUSY；
  // 超时走 releaseOperation + 客户端重试路径（revision 未递增，重试安全）。
  // 阈值对齐 platform_settings.aiReliability.defaultRequestTimeoutMs（300s）：
  // 旧值 90s 会误杀正常回合——教学回合含 2 次 LLM 调用（模拟器 + teaching-turn），上游慢时单次即可超 90s。
  // 175-3：必须用 withTimeoutSignal 把超时信号透传进 executeSkill（→ callPrompt → gateway）——
  // 旧写法 withTimeout 自建的 controller 无人消费，超时 reject 后底层模型调用仍在跑，而 finally 已经
  // releaseOperation，于是「租约已释放但仍在烧 token」，并发新请求会与幽灵回合双花同一份预算。
  const turnStartedAt = Date.now();
  // let（非 const）：补充材料同轮复调（下方 sync 块）成功时会把整个回合结果换成本轮二次调用产出
  let turnResult = await withTimeoutSignal(
    (signal) => executeSkill(teachingTurnAgentDefinition, turnInput, {
      contextEnvelope: {
        schemaVersion: 'context-envelope/v1',
        principal: { userId: session.userId },
        // conversationId 双写教学会话 id（与 goal 链路「会话标识双写」同模式）：
        // 供 resolveCacheSessionKey 做前缀缓存会话亲和，缺省会退化为 agentId（全体用户共享暖前缀）。
        session: { sessionId: session.id, conversationId: session.id, taskId: session.taskId },
      },
      abortSignal: signal,
    }),
    300_000,
    'TEACHING_TURN_TIMEOUT: 教学回合执行超过 300 秒'
  );
  if (!turnResult.success) {
    throw new Error(typeof turnResult.error === 'string' ? turnResult.error : turnResult.error?.message || 'TEACHING_TURN_FAILED');
  }

  let turnRuntimeEnvelope = turnResult?.runtimeEnvelope || null;
  let rawTeachingOutput = extractTeachingOutput(turnResult);
  let promptDebug = extractTeachingPromptDebug(turnResult);
  // —— 教师补充材料·同轮同步复调（2026-11-23 设计定稿，外审「隔轮异步违约」正解）——
  // 主路径：截获 control.supplement → 带硬预算同步采集（search→选源→fetch→入库，与备课采集
  // 同源裁决 + 防注入纪律）→ 成功则同轮二次调用融合（与下方算式修复块同形态：scenario 注入 +
  // 共享前缀 KV 缓存；restart 事件让前端清掉草稿改流式展示），第二段产出作为本轮正式回复，
  // 槽位直写 delivered。失败/超时/闭卷 → 什么都不换：草稿过渡句照常落轮，既有异步链
  //（后台采集 + 下轮晋升 + supplementStatus 诚实回执）原样兜底——昨天的诚实回执从主路径
  // 降级为兜底层，一层不废。
  let supplementSyncOutcome: SupplementSyncOutcome | null = null;
  let supplementSyncSlot: SupplementSlot | null = null;
  let supplementSyncPayload: ReturnType<typeof buildSupplementPayload> = null;
  {
    const firstRequest = rawTeachingOutput?.control?.supplement;
    // supplementSyncPlan 对空请求恒为 false；先判非空只为把 firstRequest 收窄成可用请求
    if (firstRequest && supplementSyncPlan(firstRequest, sessionArtifacts.supplement as SupplementSlot | undefined, sessionArtifacts, isPluginEnabledSync('web'))) {
      const syncStartedAt = Date.now();
      const topic = String(firstRequest.topic);
      emitSupplementProgress('searching', topic);
      const outcome = await fetchSupplementMaterialSync(session.userId, topic, String(firstRequest.query || topic));
      if (outcome.ok && outcome.materialId) {
        const payload = buildSupplementPayload(session.userId, outcome.materialId, topic);
        if (payload) {
          emitSupplementProgress('fusing', topic);
          (turnInput.scenario as Record<string, unknown>).supplementaryMaterial = payload;
          // recall 前重置 delta 消费位 + 发 restart：前端清掉草稿文本，改流式展示融合后的正式回复
          const streamRequest = getRequestContext()?.streamRequest;
          if (streamRequest) {
            streamRequest.consumed = false;
            streamRequest.onStream?.({ type: 'restart', attempt: 2 });
          }
          try {
            const recallResult = await withTimeoutSignal(
              (signal) => executeSkill(teachingTurnAgentDefinition, turnInput, {
                contextEnvelope: {
                  schemaVersion: 'context-envelope/v1',
                  principal: { userId: session.userId },
                  session: { sessionId: session.id, conversationId: session.id, taskId: session.taskId },
                },
                abortSignal: signal,
              }),
              300_000,
              'SUPPLEMENT_RECALL_TIMEOUT: 补充材料融合重调超时'
            );
            if (recallResult.success) {
              const fused = extractTeachingOutput(recallResult);
              if (fused?.reply) {
                turnResult = recallResult;
                turnRuntimeEnvelope = recallResult?.runtimeEnvelope || null;
                rawTeachingOutput = fused;
                promptDebug = extractTeachingPromptDebug(recallResult);
                supplementSyncOutcome = { ...outcome, ok: true, durationMs: Date.now() - syncStartedAt };
                supplementSyncPayload = payload;
                supplementSyncSlot = {
                  status: 'delivered',
                  topic,
                  query: String(firstRequest.query || topic),
                  requestedAt: new Date().toISOString(),
                  requestedTurn: updatedMessages.length,
                  deliveredTurn: updatedMessages.length,
                  materialId: payload.materialId,
                  materialTitle: payload.title,
                  sourceUrl: payload.sourceUrl,
                };
              }
            }
          } catch (error) {
            logger.warn('[AITeaching] 补充材料融合重调失败，按草稿过渡句放行（异步链兜底）', {
              sessionId,
              topic,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
      if (!supplementSyncOutcome) {
        supplementSyncOutcome = { ...outcome, ok: false, durationMs: Date.now() - syncStartedAt };
      }
      logger.info('[AITeaching] 补充材料同轮复调收口', {
        sessionId,
        topic,
        mode: supplementSyncOutcome.ok ? 'sync' : 'fallback',
        outcomeError: outcome.error ?? null,
        durationMs: supplementSyncOutcome.durationMs,
        materialId: outcome.materialId ?? null,
      });
    }
  }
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
  const previousClassroomStage = (previousTeachingState.classroomContext?.stage?.current as LearnStage) || 'opening';
  // 恢复续讲首回合不触发伴学（无学生新输入，伴学模拟"同学插话"无意义）
  const peerTriggered = !isResumeContinue && peerTriggerService.shouldTrigger(session, teachingOutput, message, precheck);
  // 恢复续讲无学生输入：后续所有 learnerMessage 语义统一为空，避免 teaching-turn 把伪输入当本轮反馈
  const effectiveLearnerMessage = isResumeContinue ? '' : message;
  let peerMessage: string | undefined;
  let peerStrategy: string | null = null;
  let peerFollowUpQuestions: string[] = [];
  let peerDebug: any = null;
  let peerRuntimeEnvelope: any = null;

  if (peerTriggered) {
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
      tutorContext: updatedMessages.slice(-6).map((item) => ({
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
      const peerResult = await executeSkill(peerAgentDefinition, {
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
      });
      peerMessage = peerResult.internal?.ext?.peer?.message || peerResult.userVisible || '';
      // 伴学策略与后续追问一并透传（供前端展示「正在用什么学法」与快选追问）
      const peerExt = peerResult.internal?.ext?.peer || null;
      peerStrategy = peerExt?.strategy || null;
      peerFollowUpQuestions = Array.isArray(peerExt?.followUpQuestions)
        ? peerExt.followUpQuestions.filter((q: unknown) => typeof q === 'string' && q.trim())
        : [];
      peerDebug = extractPeerDebug(peerResult);
      peerRuntimeEnvelope = peerResult?.runtimeEnvelope
        || peerResult?.internal?.ext?.peer?.runtimeEnvelope
        || null;
    } catch (e: any) {
      logger.warn('[AITeachingCoordinator] teaching-peer-reinforcement 失败', { error: e?.message || String(e) });
    }
  }

  const nextStageDecision = determineNextStage({
    currentStage: previousClassroomStage,
    teachingOutput: effectiveTeachingOutput,
    peerTriggered,
    learnerMessage: effectiveLearnerMessage,
    taskMode: context.taskMode,
    frustratedStreak: previousTeachingState?.learnerStateContext?.frustratedStreak ?? 0,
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

  const classroomEvents = Array.isArray(previousTeachingState.classroomEventHistory)
    ? [...previousTeachingState.classroomEventHistory]
    : [];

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

  const stageHistory = Array.isArray(previousTeachingState.stageHistory)
    ? [...previousTeachingState.stageHistory]
    : [];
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
  const visualsCtx: Record<string, any> = { sessionId, session, message, options, context, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, teachingOutput, effectiveTeachingOutput, assistantMessage, board, boardDesignFailures, boardDesignAttempts, phaseView, phaseState, boardForTurn, completionReady, isResumeContinue, opportunityForTurn, deferWholeStructureFigure, visualOpportunity, nextStageDecision, turnInput, deliveredSupplement, narratedReply, isFirstTurnOfTask, boardViewForTurn };
  await applyTurnVisualsPipeline(visualsCtx);
  ({ board, boardForTurn, assistantMessage, teachingOutput, effectiveTeachingOutput } = visualsCtx);
  // 显式键先列出，再展开 evaluation / visualsCtx：同名键（exitTicketState / exitTicketHistory / teachingOutput /
  // effectiveTeachingOutput / completionReady 等）以两个展开对象为准——与拆开前的覆盖顺序一致。
  // 拆成变量是因为写在一个字面量里时，类型检查会把前面被覆盖的键报成 TS2783。
  const commitContext = { sessionId, session, message, options, context, hasLearnerImages, operationClaim, deferredEvidence, isResumeContinue, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, previousBranchState, previousLessonReport, exitTicketTurn, exitTicketState, exitTicketHistory, exitTicketAttempts, exitTicketVerdict, exitTicketGradedThisTurn, exitTicketFormatMiss, contractGap, contractGapDirective, independentGapKcs, turnMemoryWarmup, supplementPromotion, effectiveInitialKnowledgeState, frozenKnowledgeState, linkPlan, resumedEvent, submittedCheckpoint, submittedCheckpointAttempts, checkpointCorrectAnswer, exitTicketCorrectAnswer, turnInput, supplementStatus, deferWholeStructureFigure, opportunityForTurn, studentLinkPayload, studentLinkStatus, studentLinkReadAttempted, turnStartedAt, turnResult, turnRuntimeEnvelope, rawTeachingOutput, promptDebug, supplementSyncOutcome, supplementSyncSlot, supplementSyncPayload, evaluation, previousClassroomStage, peerTriggered, effectiveLearnerMessage, peerMessage, peerStrategy, peerFollowUpQuestions, peerDebug, peerRuntimeEnvelope, nextStageDecision, learnerStateContext, classroomContext, classroomEvents, stageHistory, lastStage, teachingControlContext, narratedReply, deliveredSupplement, assistantMessage, teachingOutput, effectiveTeachingOutput, board, boardDesignFailures, boardDesignAttempts, phaseView, phaseState, boardForTurn, completionReady, storedBoard, taskChanged, boardLessonPlan, lessonPhaseEnabled, predictionReady, visualOpportunity, taughtSoFar, previousCheckpointRows, previousTeachingAssistantCount, recovered, endIntent, anchorTarget };
  const commitOut = await commitTeachingTurn({ ...commitContext, ...evaluation, ...visualsCtx, schemaHypothesis });
  committed = commitOut.committed;
  return commitOut.result;
  } finally {
    operationLeaseGuard.stop();
    if (!committed) {
      await teachingSessionRepository.releaseOperation(sessionId, operationClaim.operationId);
    }
  }
}

