/**
 * 教学回合引擎跨阶段统一强类型契约。
 *
 * 仅含 `import type`（零运行期依赖），把 `processStudentMessage` 主回路的 5 个大阶段
 * （context → phase/board → invocation → evaluation/visuals → commit）之间的
 * 可变上下文收口为编译期可校验的累积状态机，替代原先跨文件透传的
 * `Record<string, unknown>` 与 `as unknown as` 强转。
 */
import type { AgentOutput } from '../../agents/protocol';
import type { TeachingTurnInput, TeachingTurnOutput } from '../../skills/teaching-turn';
import type { SessionWrapupArtifact } from '../../skills/teaching-wrapup';
import type { AnchorProbePlan } from '../learner/anchor-probe';
import type { LearningStateMetrics } from '../learning/learning-state.service';
import type { ProcessStudentMessageOptions } from './AITeachingCoordinator';
import type { ReplanAdvisory } from './ReplanAdvisoryService';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import type {
  TeachingDiagram,
  TeachingFigure,
  TeachingImage,
  TeachingKnowledgePointState,
  TeachingSessionMessage,
  TeachingSessionOperationClaim,
  TeachingSessionRecord,
} from './TeachingSessionRepository';
import type { BoardCorrectionNote } from './board-intent';
import type { BoardState, studentVisibleBoard } from './board-state';
import type { SessionArtifacts } from './checkpoint-shared';
import type {
  BranchState,
  ExitTicket,
  LessonContract,
  LessonReport,
} from './lesson-contract';
import type { LessonPhaseState, LessonPhaseTurnView } from './lesson-phase';
import type { EndIntentVerdict, startTurnPrecheck } from './student-intent';
import type { TeachingCheckpoint } from './teaching-checkpoint';
import type {
  LearnStage,
  buildClassroomContext,
  buildClassroomEvent,
  buildLearnerStateContext,
  buildTeachingControlContext,
  determineNextStage,
} from './teaching-classroom-flow';
import type { TeachingClosureProposal } from './teaching-closure-proposal';
import type {
  KnowledgePointStatus,
  cloneKnowledgePoints,
  normalizeFrozenKnowledgeState,
} from './teaching-knowledge-state';
import type { TeachingPrecheck } from './teaching-precheck.service';
import type { SchemaHypothesisState } from './teaching-schema-hypothesis';
import type {
  StudentLinkOutcome,
  StudentLinkPlan,
  SupplementSlot,
  SupplementSyncOutcome,
  buildSupplementPayload,
  promoteSupplementSlot,
  supplementStatusForScenario,
} from './teaching-supplement.service';
import type { TeachingTurnEvaluation } from './teaching-turn-evaluation';
import type {
  buildContractGapDirective,
  gradePendingExitTicket,
} from './teaching-turn-preparation';
import type { buildVisualOpportunity } from './teaching-visual.service';
import type { resolveTurnMemoryWarmup } from './teaching-warmup';

export type { TeachingTurnInput, TeachingTurnOutput, SessionWrapupArtifact };

export interface DeferredEvidenceEntry {
  kind: string;
  write: () => Promise<unknown>;
}

/** 持久化在 `teaching_sessions.teachingState` 里的 JSON 顶层结构视图（保留开放扩展键以兼容历史存档）。 */
export interface TeachingTurnStateBag extends Record<string, unknown> {
  classroomContext?: { stage?: { current?: LearnStage } } | null;
  learnerStateContext?: {
    frustratedStreak?: number;
    struggleDetected?: boolean;
    [key: string]: unknown;
  } | null;
  lessonPhase?: LessonPhaseState | { phase?: unknown; [key: string]: unknown } | null;
  pendingCheckpoint?: TeachingCheckpoint;
  checkpointHistory?: Array<{
    checkpointId?: string;
    voided?: unknown;
    answerAlreadyGiven?: unknown;
    [key: string]: unknown;
  }>;
  classroomEventHistory?: Array<ReturnType<typeof buildClassroomEvent> | Record<string, unknown>>;
  stageHistory?: Array<{ stage: string; reason?: string; enteredAt?: string; [key: string]: unknown }>;
  sessionArtifacts?: SessionArtifacts | Record<string, unknown>;
  lastCorrectionNotes?: BoardCorrectionNote[];
  lastCheckpointTurn?: number;
  lastCheckpointConcept?: string;
  closureProposal?: TeachingClosureProposal | null;
  activeHypothetical?: unknown;
  completionDeferrals?: number;
  completionDeferralQuestion?: string;
  completionDeferralQuestionCount?: number;
  completionCapGraceUsed?: boolean;
  closureRepeatStreak?: number;
  closureLoopBreakReleased?: boolean;
  completionGateRelease?: string;
  awaitingLearnerResponse?: boolean;
  masteryDegradeCount?: number;
  lastMasteryDegrades?: unknown;
}

export interface TeachingTurnCheckpointResolution {
  passed: boolean;
  understanding: number | null;
  judgedBy?: 'code' | 'model-rubric' | 'model-reference';
}

export type TeachingTurnProcessResult = {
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
  confirmCheck?: TeachingTurnOutput['knowledge']['confirmCheck'];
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
  peerFollowUpQuestions?: string[];
  lessonPhase?: Record<string, unknown> | null;
  supplementaryMaterial?: TeachingSessionMessage['supplementaryMaterial'] | Record<string, unknown> | null;
  supplementSync?: {
    mode: 'sync' | 'fallback';
    ok: boolean;
    durationMs: number;
    error: string | null;
    materialId: string | null;
    sourceUrl: string | null;
  };
  promptDebug?: unknown;
  peerDebug?: unknown;
  runtimeEnvelope?: AgentOutput['runtimeEnvelope'] | null;
  completionAlignment?: TeachingTurnEvaluation['completionAlignment'];
  envelopeCompletionSignal?: boolean;
  lastBusinessPhase?: string | null;
  activeHypothetical?: boolean;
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
  checkpointResolution?: TeachingTurnCheckpointResolution;
}

/** 阶段 0：进入回合主回路前的不可变种子上下文。 */
export interface TeachingTurnBaseState {
  sessionId: string;
  message: string;
  options: ProcessStudentMessageOptions;
  hasLearnerImages: boolean;
  operationClaim: TeachingSessionOperationClaim;
  deferredEvidence: DeferredEvidenceEntry[];
}

export type ExitTicketTurnResult = Awaited<ReturnType<typeof gradePendingExitTicket>>;
export type ContractGapResult = ReturnType<typeof buildContractGapDirective>;
export type VisualOpportunityResult = ReturnType<typeof buildVisualOpportunity>;
export type BoardViewForTurnFn = (source: BoardState | null) => BoardState | null;

/** 阶段 1（assembleTurnContext）产出的上下文装配字段。 */
export interface TeachingTurnAssembledFields {
  session: TeachingSessionRecord;
  recovered: boolean;
  submittedCheckpoint: TeachingCheckpoint | null;
  context: TeachingScenarioContext;
  predictionReady: Promise<void>;
  lessonPhaseEnabled: boolean;
  isResumeContinue: boolean;
  updatedMessages: TeachingSessionMessage[];
  previousTeachingState: TeachingTurnStateBag;
  sessionArtifacts: SessionArtifacts;
  lessonContract: LessonContract;
  previousBranchState: BranchState;
  previousLessonReport: LessonReport | undefined;
  exitTicketTurn: ExitTicketTurnResult;
  exitTicketState: ExitTicket | null;
  exitTicketHistory: ExitTicket[];
  exitTicketAttempts: number;
  exitTicketVerdict: ExitTicketTurnResult['verdict'];
  exitTicketGradedThisTurn: boolean;
  exitTicketFormatMiss: boolean;
  contractGap: ContractGapResult;
  contractGapDirective: string | null;
  independentGapKcs: string[];
  turnMemoryWarmup: ReturnType<typeof resolveTurnMemoryWarmup>;
  supplementPromotion: ReturnType<typeof promoteSupplementSlot>;
  effectiveInitialKnowledgeState: ReturnType<typeof cloneKnowledgePoints>;
  frozenKnowledgeState: ReturnType<typeof normalizeFrozenKnowledgeState>;
  precheckPending: ReturnType<typeof startTurnPrecheck>;
}

export type TeachingTurnAssembledState = TeachingTurnBaseState & TeachingTurnAssembledFields;

/** `prepareTurnBoardContext` 的输入部分。 */
export interface TeachingTurnBoardPrepInput {
  sessionId: string;
  session: TeachingSessionRecord;
  message: string;
  options: ProcessStudentMessageOptions;
  context: TeachingScenarioContext;
  updatedMessages: TeachingSessionMessage[];
  previousTeachingState: TeachingTurnStateBag;
  sessionArtifacts: SessionArtifacts;
  lessonContract: LessonContract;
  previousLessonReport: LessonReport | undefined;
  isResumeContinue: boolean;
  effectiveInitialKnowledgeState: ReturnType<typeof cloneKnowledgePoints>;
  frozenKnowledgeState: ReturnType<typeof normalizeFrozenKnowledgeState>;
  previousClassroomStage: LearnStage | undefined;
  turnMemoryWarmup: ReturnType<typeof resolveTurnMemoryWarmup>;
  supplementPromotion: ReturnType<typeof promoteSupplementSlot>;
  lessonPhaseEnabled: boolean;
  predictionReady: Promise<void>;
  submittedCheckpoint: TeachingCheckpoint | null;
  exitTicketState: ExitTicket | null;
  precheckPending: ReturnType<typeof startTurnPrecheck>;
}

/** `prepareTurnBoardContext` 写出的板书/阶段/意图字段。 */
export interface TeachingTurnBoardPrepOutput {
  board: BoardState | null;
  boardDesignFailures: number;
  boardDesignAttempts: number;
  phaseView: LessonPhaseTurnView | null;
  boardForTurn: BoardState | null;
  storedBoard: BoardState | null;
  taskChanged: boolean;
  previousCheckpointRows: Array<{ checkpointId?: string; [key: string]: unknown }>;
  previousTeachingAssistantCount: number;
  visualOpportunity: VisualOpportunityResult;
  taughtSoFar: string;
  isFirstTurnOfTask: boolean;
  boardViewForTurn: BoardViewForTurnFn;
  precheck: TeachingPrecheck | null;
  promptPrecheck: TeachingPrecheck | null;
  endIntent: EndIntentVerdict;
}

export type TeachingTurnBoardPrepContext = TeachingTurnBoardPrepInput & Partial<TeachingTurnBoardPrepOutput>;

/** 阶段 2（resolveTurnPhaseAndContract）产出的阶段/锚题/链接/假设态字段。 */
export interface TeachingTurnPhaseFields extends TeachingTurnBoardPrepOutput {
  linkPlan: StudentLinkPlan;
  anchorTarget: AnchorProbePlan | null;
  studentLinkOutcome: StudentLinkOutcome | null;
  resumedEvent: ReturnType<typeof buildClassroomEvent> | null;
  submittedCheckpointAttempts: number;
  checkpointCorrectAnswer: string | null;
  exitTicketCorrectAnswer: string | null;
  schemaHypothesis: SchemaHypothesisState;
}

export type TeachingTurnPhaseState = TeachingTurnAssembledState & TeachingTurnPhaseFields;

/** 阶段 3（invokeTeachingSkill）产出的技能调用与同轮补充材料字段。 */
export interface TeachingTurnInvocationFields {
  turnInput: TeachingTurnInput;
  supplementStatus: ReturnType<typeof supplementStatusForScenario>;
  deferWholeStructureFigure: boolean;
  opportunityForTurn: VisualOpportunityResult;
  studentLinkPayload: { url: string; title: string; excerpt: string } | null;
  studentLinkStatus: { status: string; url: string } | null;
  studentLinkReadAttempted: boolean;
  turnStartedAt: number;
  turnResult: AgentOutput;
  turnRuntimeEnvelope: AgentOutput['runtimeEnvelope'] | null;
  rawTeachingOutput: TeachingTurnOutput | null;
  promptDebug: unknown;
  supplementSyncOutcome: SupplementSyncOutcome | null;
  supplementSyncSlot: SupplementSlot | null;
  supplementSyncPayload: ReturnType<typeof buildSupplementPayload>;
}

export type TeachingTurnInvokedState = TeachingTurnPhaseState & TeachingTurnInvocationFields;

/**
 * `applyTurnVisualsPipeline` 的输入/输出上下文。
 * 供主回路与单测共用：输出字段（`mergedCorrectionNotes` / `correctionNotesChanged`）
 * 在执行结束后写回并返回。
 */
export interface TeachingTurnVisualsContext {
  sessionId: string;
  session: TeachingSessionRecord;
  message: string;
  options?: ProcessStudentMessageOptions;
  context: TeachingScenarioContext;
  updatedMessages: TeachingSessionMessage[];
  previousTeachingState: TeachingTurnStateBag;
  sessionArtifacts: SessionArtifacts | { board?: BoardState | null; [key: string]: unknown };
  lessonContract: LessonContract;
  teachingOutput: TeachingTurnOutput;
  effectiveTeachingOutput: TeachingTurnOutput;
  assistantMessage: TeachingSessionMessage;
  boardDesignFailures: number;
  boardDesignAttempts: number;
  phaseView: LessonPhaseTurnView | null;
  completionReady: boolean;
  isResumeContinue: boolean;
  opportunityForTurn: VisualOpportunityResult;
  deferWholeStructureFigure?: boolean | null;
  visualOpportunity: VisualOpportunityResult;
  nextStageDecision: { stage?: LearnStage | string };
  turnInput?: TeachingTurnInput | Record<string, unknown>;
  deliveredSupplement?: TeachingSessionMessage['supplementaryMaterial'] | null;
  narratedReply?: string | null;
  isFirstTurnOfTask: boolean;
  boardViewForTurn: BoardViewForTurnFn;
  board: BoardState | null;
  boardForTurn: BoardState | null;
  /** D2：本轮 evaluation（lessonEvidence/dialogueEvidence 供 typed 板证据 patch；无 → 不 patch）。 */
  evaluation?: Pick<TeachingTurnEvaluation, 'lessonEvidence' | 'dialogueEvidence'> | null;
  /** D2：evaluation.teachingTurns（上一回合计数；与设计请求的 turnIndex 同口径）。 */
  teachingTurns?: number;
  mergedCorrectionNotes?: BoardCorrectionNote[];
  correctionNotesChanged?: boolean;
}

export interface TeachingTurnVisualsOutput {
  board: BoardState | null;
  boardForTurn: BoardState | null;
  assistantMessage: TeachingSessionMessage;
  teachingOutput: TeachingTurnOutput;
  effectiveTeachingOutput: TeachingTurnOutput;
  mergedCorrectionNotes: BoardCorrectionNote[];
  correctionNotesChanged: boolean;
}

/** 阶段 4（evaluateTurnPostSkill）产出的评估、伴学、阶段推进与视觉管线字段。 */
export interface TeachingTurnEvaluationFields {
  evaluation: TeachingTurnEvaluation;
  teachingOutput: TeachingTurnOutput;
  effectiveTeachingOutput: TeachingTurnOutput;
  previousClassroomStage: LearnStage;
  peerTriggered: boolean;
  effectiveLearnerMessage: string;
  peerMessage: string | undefined;
  peerStrategy: string | null;
  peerFollowUpQuestions: string[];
  peerDebug: unknown;
  peerRuntimeEnvelope: unknown;
  nextStageDecision: ReturnType<typeof determineNextStage>;
  learnerStateContext: ReturnType<typeof buildLearnerStateContext>;
  classroomContext: ReturnType<typeof buildClassroomContext>;
  classroomEvents: Array<ReturnType<typeof buildClassroomEvent>>;
  stageHistory: Array<{ stage: string; reason?: string; enteredAt?: string; [key: string]: unknown }>;
  lastStage: { stage: string; reason?: string; enteredAt?: string; [key: string]: unknown } | undefined;
  teachingControlContext: ReturnType<typeof buildTeachingControlContext>;
  narratedReply: string;
  deliveredSupplement: TeachingSessionMessage['supplementaryMaterial'] | null;
  assistantMessage: TeachingSessionMessage;
  mergedCorrectionNotes: BoardCorrectionNote[];
  correctionNotesChanged: boolean;
}

export type TeachingTurnEvaluatedState = TeachingTurnInvokedState & TeachingTurnEvaluationFields;

/** 阶段 5（commitTeachingTurn）的完整入参：已合并 `evaluation` 扁平字段与视觉管线输出。 */
export type TeachingTurnCommitInput = TeachingTurnEvaluatedState & TeachingTurnEvaluation;

/** 阶段 5.1（prepareCommitState）产出的提交态字段。 */
export interface TeachingTurnPreparedCommitFields {
  lessonReport: LessonReport;
  persistedMessages: TeachingSessionMessage[];
  currentState: LearningStateMetrics;
  teachingState: TeachingTurnStateBag;
  effectiveWarmupOutcomes: TeachingTurnEvaluation['warmupOutcomes'];
}

export type TeachingTurnPreparedCommitState = TeachingTurnCommitInput & TeachingTurnPreparedCommitFields;

/** 阶段 5.2（applyCheckpointLifecycle）产出的检查点结算字段。 */
export interface TeachingTurnCheckpointedCommitFields {
  checkpointEmittedThisTurn: boolean;
  checkpointResolution: TeachingTurnCheckpointResolution | undefined;
  voidedPendingCheckpoint: boolean;
  pendingBeforeTurn: TeachingCheckpoint | undefined;
  checkpointCandidate: TeachingTurnOutput['control']['checkpoint'];
}

export type TeachingTurnCheckpointedCommitState = TeachingTurnPreparedCommitState & TeachingTurnCheckpointedCommitFields;

/** 阶段 5.3（finalizeCommitResult）产出的最终回合响应字段。 */
export interface TeachingTurnFinalizedCommitFields {
  baseResult: TeachingTurnProcessResult;
  hypothesisActive: boolean;
  visibleBoard: ReturnType<typeof studentVisibleBoard>;
}

export type TeachingTurnFinalizedCommitState = TeachingTurnCheckpointedCommitState & TeachingTurnFinalizedCommitFields;

/** 阶段 5.4（runCommitSideEffects）的窄化输入契约，便于主链路直接传入与单测构造。 */
export interface TeachingTurnCommitEffectsInput {
  sessionId: string;
  session: Pick<TeachingSessionRecord, 'id' | 'userId' | 'learningPathId' | 'revision' | 'messages'>;
  message: string;
  options: { checkpointId?: string | null };
  context: { taskMode?: string | null };
  isResumeContinue: boolean;
  submittedCheckpoint: {
    conceptKey?: string | null;
    conceptName?: string | null;
    conceptSource?: 'derived' | null;
  } | null;
  effectiveLearnerMessage: string;
  assistantMessage: { content?: string | null } | null | undefined;
  boardForTurn: { figure?: unknown } | null | undefined;
  teachingOutput: {
    analysis?: Pick<TeachingTurnOutput['analysis'], 'misconceptions' | 'ktEstimate'>;
  };
  effectiveTeachingOutput: {
    knowledge: { currentPoint?: string | null };
  };
  schemaHypothesis?: SchemaHypothesisState;
  checkpointCandidate?: unknown;
  exitTicketGradedThisTurn?: boolean;
  exitTicketState?: { status?: string; conceptName?: string; judgedBy?: string } | null;
  /** 本回合 precheck（visuals/context 阶段已得到）；schema-hypothesis 命中时直接复用。 */
  precheck?: TeachingPrecheck | null;
}

export interface TeachingTurnCommitEffectsBaseResult {
  revision: number;
  aiResponse: string;
}
