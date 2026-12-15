import { applySchemaHypothesisState } from './teaching-schema-hypothesis';
import { } from './KnowledgeStateService';
import { buildTeachingClosureProposal, type TeachingClosureProposal } from './teaching-closure-proposal';
import {
  checkpointForMessageResult,
} from './teaching-checkpoint';
import {
  normalizeKnowledgePoints,
} from './teaching-knowledge-state';
import { applyTurnFigureAnswerGate, type BoardAnswerSource } from './board-answer-leak';

import { studentVisibleBoard } from './board-state';
import {
  lessonPhaseSummary,
  type LessonPhaseState,
  type LessonPhaseTurnView,
} from './lesson-phase';
import type { TeachingKnowledgePointState } from './TeachingSessionRepository';

type CommitResultContext = Record<string, unknown> & {
  session: { mode: string; revision: number };
  options: { checkpointJudgement?: { passed?: boolean } | null };
  updatedMessages: unknown[];
  teachingState: Record<string, unknown> & {
    pendingCheckpoint?: BoardAnswerSource | null;
    closureProposal?: TeachingClosureProposal | null;
    lessonPhase?: unknown;
  };
  assistantMessage: {
    images?: unknown[];
    diagrams?: unknown[];
    figures?: Array<{ spec?: unknown }>;
  };
  checkpointEmittedThisTurn: boolean;
  checkpointCandidate?: BoardAnswerSource | null;
  pendingBeforeTurn?: BoardAnswerSource | null;
  boardForTurn: Parameters<typeof studentVisibleBoard>[0];
  completionReady: boolean;
  lessonReport?: Parameters<typeof buildTeachingClosureProposal>[0]['lessonReport'];
  mergedKnowledge: TeachingKnowledgePointState[];
  phaseView?: LessonPhaseTurnView | null;
  teachingOutput: {
    analysis?: unknown;
    reply?: unknown;
  };
  effectiveTeachingOutput: {
    pedagogy: { strategies?: unknown };
    knowledge: { currentPoint?: unknown; confirmCheck?: unknown };
  };
  supplementPromotion: { payload?: unknown };
  supplementSyncPayload?: unknown;
  supplementSyncOutcome?: {
    ok: boolean;
    durationMs: number;
    error?: unknown;
    materialId?: unknown;
    sourceUrl?: unknown;
  } | null;
  exitTicketState?: { asked?: boolean; passed?: boolean } | null;
  branchDecision: {
    branch: unknown;
    state: { active: boolean; budget: number; turnsUsed: number; parkingLot: unknown[] };
  };
  turnRuntimeEnvelope?: { businessState?: { phase?: unknown } } | null;
  endIntent: { isEndIntent: boolean };
};

export function finalizeCommitResult(ctx: Record<string, unknown>): void {
  const typedCtx = ctx as unknown as CommitResultContext;
  const { sessionId, session, message, options, context, hasLearnerImages, operationClaim, deferredEvidence, isResumeContinue, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, previousBranchState, previousLessonReport, exitTicketTurn, exitTicketState, exitTicketHistory, exitTicketAttempts, exitTicketVerdict, exitTicketGradedThisTurn, exitTicketFormatMiss, contractGap, contractGapDirective, independentGapKcs, turnMemoryWarmup, supplementPromotion, effectiveInitialKnowledgeState, frozenKnowledgeState, linkPlan, resumedEvent, submittedCheckpoint, submittedCheckpointAttempts, checkpointCorrectAnswer, exitTicketCorrectAnswer, turnInput, supplementStatus, deferWholeStructureFigure, opportunityForTurn, studentLinkPayload, studentLinkStatus, studentLinkReadAttempted, turnStartedAt, turnResult, turnRuntimeEnvelope, rawTeachingOutput, promptDebug, supplementSyncOutcome, supplementSyncSlot, supplementSyncPayload, evaluation, previousClassroomStage, peerTriggered, effectiveLearnerMessage, peerMessage, peerStrategy, peerFollowUpQuestions, peerDebug, peerRuntimeEnvelope, nextStageDecision, learnerStateContext, classroomContext, classroomEvents, stageHistory, lastStage, teachingControlContext, narratedReply, deliveredSupplement, assistantMessage, teachingOutput, effectiveTeachingOutput, board, boardDesignFailures, boardDesignAttempts, phaseView, phaseState, completionReady, visualIntent, boardAttached, boardAttachmentReason, figureGateResult, boardReachesStudent, lastCorrectionNotes, storedBoard, taskChanged, boardLessonPlan, contractEvaluation, lessonEvidence, branchDecision, teachingTurns, envelopeCompletionSignal, completionAlignment, lessonPhaseEnabled, rawPoints, warmupOutcomes, pendingItems, completionTargets, endIntent, correctionNotesChanged, mergedCorrectionNotes, closureGate, closureRepeatStreak, forcedCompletionLoopBreak, masteryDegrade, mergedKnowledge, studentNeed, recovered, checkpointAttempt, completionPath, avgTargetProgress, anchorTarget } = typedCtx;
  const { boardForTurn } = typedCtx;
  const { teachingState, checkpointResolution, checkpointEmittedThisTurn, pendingBeforeTurn, checkpointCandidate, lessonReport, currentState } = typedCtx;
  const schemaHypothesis = ctx.schemaHypothesis as { active: boolean; sinceMessages?: number } | undefined;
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
    const hypothesisActive = applySchemaHypothesisState(teachingState as unknown as { activeHypothetical?: unknown }, schemaHypothesis, !!checkpointCandidate, updatedMessages.length);
    // 收束卡随课堂状态持久化（2026-12-10 真人走查）：此前只放在回合响应里，
    // 学员在卡片出现时刷新/重进，/detail 读不到这张卡，会走「旧载荷自动结算」把确认面板吞掉。
    const closureProposalForTurn: TeachingClosureProposal | null = completionReady && session.mode !== 'extension'
      ? buildTeachingClosureProposal({
          revision: session.revision + 1,
          lessonReport,
          exitTicket: exitTicketState,
          coveredKcs: mergedKnowledge.filter((point: { name: string; status: string }) => point.status === 'mastered').map((point: { name: string }) => point.name),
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
  Object.assign(ctx, { baseResult, hypothesisActive, visibleBoard });
}
