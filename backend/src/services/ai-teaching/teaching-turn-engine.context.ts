import { boardPresenceBeforeTurn, prepareTurnBoardContext } from './teaching-turn-engine.visuals';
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
import { } from './KnowledgeStateService';
import { buildTeachingScenarioContext, } from './TeachingContextBuilder';
import {
  buildBranchDirective,
  buildLessonContract,
  normalizeBranchState,
  type BranchState,
  type ExitTicket,
  type LessonContract,
  type LessonReport,
} from './lesson-contract';
import { now } from '../../core/clock';
import { parseSessionArtifacts, type SessionArtifacts } from './checkpoint-shared';
import type { ProcessStudentMessageOptions } from './AITeachingCoordinator';
import type { TeachingSessionMessage, TeachingSessionOperationClaim, TeachingSessionRecord } from './TeachingSessionRepository';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import type { LessonPhaseTurnView } from './lesson-phase';
import {
  promoteSupplementSlot,
  planStudentLinkRead,
  readStudentLink,
  type SupplementSlot,
} from './teaching-supplement.service';
import { isPluginEnabledSync } from '../plugins/plugin-states.service';
import {
  getPendingCheckpoint,
  resolveAnchorProbeTarget,
  shouldEmitCheckpoint,
  type TeachingCheckpoint,
} from './teaching-checkpoint';
import {
  resolveTurnMemoryWarmup,
} from './teaching-warmup';
import {
  LearnStage,
  buildClassroomEvent,
} from './teaching-classroom-flow';
import {
  cloneKnowledgePoints,
  normalizeFrozenKnowledgeState,
} from './teaching-knowledge-state';

import {
  describeCorrectAnswer,
} from './checkpoint-feedback-guard';
import { startTurnPrecheck } from './student-intent';
import { resolveSchemaHypothesisState } from './teaching-schema-hypothesis';
import {
  buildUpdatedMessages,
  gradePendingExitTicket,
  buildContractGapDirective,
} from './teaching-turn-preparation';
import { emitSupplementProgress } from './teaching-turn-engine.progress';

type PreviousTeachingState = Record<string, unknown> & {
  classroomContext?: { stage?: { current?: LearnStage } } | null;
  lessonPhase?: { phase?: unknown } | null;
  checkpointHistory?: unknown[];
};

export type TeachingTurnContext = Record<string, unknown> & {
  sessionId: string;
  message: string;
  options: ProcessStudentMessageOptions;
  operationClaim: TeachingSessionOperationClaim;
  hasLearnerImages: boolean;
  evaluation?: Record<string, unknown>;
  visualsCtx?: Record<string, unknown>;
  schemaHypothesis?: unknown;
};

type TurnContextState = TeachingTurnContext & {
  session: TeachingSessionRecord;
  submittedCheckpoint: TeachingCheckpoint | null;
  context: TeachingScenarioContext;
  updatedMessages: TeachingSessionMessage[];
  previousTeachingState: PreviousTeachingState;
  sessionArtifacts: SessionArtifacts;
  lessonContract: LessonContract;
  previousLessonReport: LessonReport | undefined;
  previousBranchState: BranchState;
  isResumeContinue: boolean;
  effectiveInitialKnowledgeState: ReturnType<typeof cloneKnowledgePoints>;
  frozenKnowledgeState: ReturnType<typeof normalizeFrozenKnowledgeState>;
  previousClassroomStage: LearnStage | undefined;
  turnMemoryWarmup: ReturnType<typeof resolveTurnMemoryWarmup>;
  supplementPromotion: ReturnType<typeof promoteSupplementSlot>;
  lessonPhaseEnabled: boolean;
  predictionReady: Promise<void>;
  exitTicketTurn: Awaited<ReturnType<typeof gradePendingExitTicket>>;
  exitTicketState: ExitTicket | null;
  exitTicketHistory: ExitTicket[];
  independentGapKcs: string[];
  precheckPending: ReturnType<typeof startTurnPrecheck>;
};

type BoardTurnContext = Record<string, unknown> & {
  phaseView: LessonPhaseTurnView | null;
  previousCheckpointRows: Array<{ checkpointId?: string }>;
};

export async function assembleTurnContext(ctx: TeachingTurnContext): Promise<void> {
  const c = ctx as unknown as TurnContextState;
  const { sessionId, message, options, operationClaim, hasLearnerImages } = c;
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
  const exitTicketState = exitTicketTurn.state;
  const exitTicketHistory = exitTicketTurn.history;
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
  Object.assign(c, { session, recovered, submittedCheckpoint, context, predictionReady, lessonPhaseEnabled, isResumeContinue, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, previousBranchState, previousLessonReport, exitTicketTurn, exitTicketState, exitTicketHistory, exitTicketAttempts, exitTicketVerdict, exitTicketGradedThisTurn, exitTicketFormatMiss, contractGap, contractGapDirective, independentGapKcs, turnMemoryWarmup, supplementPromotion, effectiveInitialKnowledgeState, frozenKnowledgeState, precheckPending });
}

export async function resolveTurnPhaseAndContract(ctx: TeachingTurnContext): Promise<void> {
  const c = ctx as unknown as TurnContextState;
  const { sessionId, session, message, options, context, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, previousLessonReport, previousBranchState, isResumeContinue, effectiveInitialKnowledgeState, frozenKnowledgeState, previousClassroomStage, turnMemoryWarmup, supplementPromotion, lessonPhaseEnabled, predictionReady, submittedCheckpoint, exitTicketTurn, exitTicketState, exitTicketHistory, independentGapKcs, precheckPending } = c;
  const boardCtx = { sessionId, session, message, options, context, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, previousLessonReport, isResumeContinue, effectiveInitialKnowledgeState, frozenKnowledgeState, previousClassroomStage: (previousTeachingState.classroomContext?.stage?.current as LearnStage | undefined), turnMemoryWarmup, supplementPromotion, lessonPhaseEnabled, predictionReady, submittedCheckpoint, exitTicketState, precheckPending } as unknown as BoardTurnContext;
  await prepareTurnBoardContext(boardCtx);
  const { boardDesignFailures, boardDesignAttempts, phaseView, phaseState, storedBoard, taskChanged, boardLessonPlan, previousCheckpointRows, previousTeachingAssistantCount, visualOpportunity, taughtSoFar, isFirstTurnOfTask, boardViewForTurn, endIntent, precheck, promptPrecheck } = boardCtx;
  const { board, boardForTurn } = boardCtx;
  // P0-6(c) 原 Issue：此前 phaseView 分支直接丢掉 contractGapDirective，契约未达成的课在
  // 阶段协议下永远收不到补证指令。改为合并保留：检查阶段（emitCheckpoint=true）注入完整
  // 「本轮必须出检查点」指令；非检查阶段只保留缺口提醒（不要求本轮出题），避免与阶段指令打架。
  if (phaseView) {
    const phaseGap = buildContractGapDirective(previousLessonReport, lessonContract, {
      allowCheckpointDemand: phaseView.emitCheckpoint === true,
    });
    context.branchDirective = [buildBranchDirective(previousBranchState, lessonContract), phaseGap.directive]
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
      now: now(),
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
    ? previousCheckpointRows.filter((row) => row?.checkpointId === submittedCheckpoint.id).length + 1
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
  Object.assign(c, { boardDesignFailures, boardDesignAttempts, phaseView, phaseState, storedBoard, taskChanged, boardLessonPlan, previousCheckpointRows, previousTeachingAssistantCount, visualOpportunity, taughtSoFar, isFirstTurnOfTask, boardViewForTurn, endIntent, precheck, promptPrecheck, board, boardForTurn, linkPlan, anchorTarget, studentLinkOutcome, resumedEvent, submittedCheckpointAttempts, checkpointCorrectAnswer, exitTicketCorrectAnswer, schemaHypothesis });
}
