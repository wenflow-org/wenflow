/* eslint-disable @typescript-eslint/no-explicit-any -- 教学回合上下文/模型产出的动态形状，字段由上游契约与运行时校验兜底 */
/**
 * 教学回合的阶段协议解析（2026-11-27 从 teaching-turn-engine.ts 拆出）。
 *
 * 调老师之前先定下：本轮处在哪个阶段、能不能出题、屏幕上的板露到哪一段。
 * 教学段坐标系与段数夹取也在这里统一收口（板是「一块板管一节课」的真理源）。
 */
import type { ProcessStudentMessageOptions } from './AITeachingCoordinator';
import type { TeachingSessionRecord } from './TeachingSessionRepository';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import type { TeachingCheckpoint } from './teaching-checkpoint';
import type { BoardState } from './board-state';
import { isDegenerateFirstBoard } from './board-state';
import { boardSegmentCount } from './board-lesson';
import {
  collectLessonEvidence,
  type ExitTicket,
  type LessonContract,
} from './lesson-contract';
import {
  detectLearnerReclaimRequest,
  isLearnerConfusionSignal,
  resolveLessonPhaseTurn,
  segmentsFromBoard,
  segmentsFromKcs,
  type LessonPhaseState,
  type LessonPhaseTurnView,
  type LessonSegment,
} from './lesson-phase';
import { segmentsFromAnchor } from './lesson-anchor';
import { classifyLoad } from '../learning/learning-load-verdict';
import type { TeachingPrecheck } from './teaching-precheck.service';

export interface TurnPhaseResolution {
  taughtSoFar: string;
  lessonSegments: LessonSegment[];
  phaseView: LessonPhaseTurnView | null;
}

export interface TurnPhaseParams {
  session: TeachingSessionRecord;
  board: BoardState | null;
  persistedPhaseState: LessonPhaseState | null;
  lessonPhaseEnabled: boolean;
  lessonContract: LessonContract;
  context: TeachingScenarioContext;
  previousTeachingAssistantCount: number;
  isResumeContinue: boolean;
  submittedCheckpoint: TeachingCheckpoint | null;
  checkpointJudgement: ProcessStudentMessageOptions['checkpointJudgement'];
  previousTeachingState: Record<string, any>;
  previousCheckpointRows: unknown[];
  endIntentIsEnd: boolean;
  /** 学生是否明确要求跳过讲解直接练/考：由调用方按裁决来源定好（student-intent.ts），这里不再看词面 */
  learnerSkipRequested: boolean;
  message: string;
  exitTicketState: ExitTicket | null;
  precheck?: TeachingPrecheck | null;
}

/**
 * 课内明确过载/连续挫败信号（纯函数）：
 * 只在明确过载（当轮情绪崩溃、连续 2 轮挫败、或高疲劳叠加卡壳/挫败）时触发，
 * 避免轻微卡壳（答错 1 次）过早触发降级而砍掉合意困难。
 */
export function deriveInSessionOverload(params: {
  previousTeachingState: Record<string, any>;
  context: TeachingScenarioContext;
  precheck?: TeachingPrecheck | null;
}): boolean {
  const frustratedStreak = Number(params.previousTeachingState?.learnerStateContext?.frustratedStreak ?? 0);
  const struggleDetected = params.previousTeachingState?.learnerStateContext?.struggleDetected === true;
  const fatigueHigh = params.context.learnerProjection?.liveState?.fatigueRisk === 'high';
  const distress = params.precheck?.emotionalDistress === true;
  return distress || frustratedStreak >= 2 || (fatigueHigh && (struggleDetected || frustratedStreak >= 1));
}

/**
 * 轻量支架退场判定（纯函数）：
 * 仅在非过载、非探索、非零基础、非恢复/高疲劳、无挣扎/脆弱概念，且处于 push 节奏并具备加速就绪度时启用，
 * 开课跳过点名与建构，直入 transfer/audit。
 */
export function deriveScaffoldFaded(params: {
  context: TeachingScenarioContext;
  lessonContract: LessonContract;
  inSessionOverload: boolean;
}): boolean {
  if (params.inSessionOverload) return false;
  if (params.context.entryState === 'exploratory') return false;
  if (params.lessonContract.anchor?.learnerBaseline === 'novice') return false;
  const projection = params.context.learnerProjection;
  if (projection?.learningControlState?.paceMode === 'recover') return false;
  if (projection?.liveState?.fatigueRisk === 'high') return false;
  if (projection?.stableProfile?.selfAssessmentAccuracy === 'overconfident') return false;
  if ((projection?.relevantKnowledge?.struggling?.length ?? 0) > 0) return false;
  if ((projection?.relevantKnowledge?.fragile?.length ?? 0) > 0) return false;

  const pushPace = projection?.learningControlState?.paceMode === 'push';
  const loadAccelerate = params.context.learningState
    ? classifyLoad({ ktl: params.context.learningState.ktl, lf: params.context.learningState.lf }).accelerateReady
    : false;
  const difficultyReasons = (projection as { taskDifficulty?: { reasons?: unknown } } | null | undefined)?.taskDifficulty?.reasons;
  const difficultyAccelerate = Array.isArray(difficultyReasons) && difficultyReasons.includes('ready_to_accelerate');
  return pushPace && (loadAccelerate || difficultyAccelerate);
}

export function resolveTurnPhaseView(params: TurnPhaseParams): TurnPhaseResolution {
  const {
    session, board, persistedPhaseState, lessonPhaseEnabled, lessonContract, context,
    previousTeachingAssistantCount, isResumeContinue, submittedCheckpoint, checkpointJudgement,
    previousTeachingState, previousCheckpointRows, endIntentIsEnd, learnerSkipRequested, message, exitTicketState, precheck,
  } = params;

  const taughtSoFar = session.messages
    .filter((m) => m.role === 'assistant' && !(m.analysis as { openingMode?: unknown } | undefined)?.openingMode)
    .map((m) => String(m.content || ''))
    .join('\n');
  const boardSegments = board ? segmentsFromBoard(board.figure?.maskedSpec) : [];
  // 单一坐标系（2026-11-26 工程外审）：有分段板书时，教学段一律取板书分段。
  // 此前「持久化段优先」——板晚到或板段数与持久段数不等时，boardReveal 按教学段算、
  // 实际露板按板段算，两套坐标互相矛盾（教学 2 段 / 板 4 段时，整合阶段指令说「还有空行」、
  // 板上却已全露）。板是「一块板管一节课」的真理源，段数跟板走。
  const anchorSegments = segmentsFromAnchor(lessonContract.anchor, context.taskTitle);
  const lessonSegments: LessonSegment[] = boardSegments.length > 0
    ? boardSegments
    : persistedPhaseState?.segments?.length
      ? persistedPhaseState.segments
      : anchorSegments.length > 0
        ? anchorSegments
        : segmentsFromKcs(lessonContract.coreKcs.map((kc) => kc.name), context.taskTitle);
  // 段数变了就把持久状态里的段列表与当前段号一起夹回来（不改阶段、不清进度）
  const phaseStateForTurn = persistedPhaseState && persistedPhaseState.segments.length !== lessonSegments.length
    ? { ...persistedPhaseState, segments: lessonSegments, segment: Math.min(persistedPhaseState.segment, lessonSegments.length) }
    : persistedPhaseState;
  const inSessionOverload = deriveInSessionOverload({
    previousTeachingState,
    context,
    precheck,
  });
  const scaffoldFaded = deriveScaffoldFaded({
    context,
    lessonContract,
    inSessionOverload,
  });
  const learnerReclaimRequested = (
    precheck?.skipAssessmentRequest === true
    && (precheck?.paceRequest === true || isLearnerConfusionSignal(message))
  ) || detectLearnerReclaimRequest(message);
  const phaseView: LessonPhaseTurnView | null = !lessonPhaseEnabled ? null : resolveLessonPhaseTurn(phaseStateForTurn, {
    teachingTurns: previousTeachingAssistantCount,
    isResume: isResumeContinue,
    isSubmission: !!submittedCheckpoint,
    verdictPassed: submittedCheckpoint ? checkpointJudgement?.passed === true : null,
    pendingCheckpoint: !submittedCheckpoint && !!previousTeachingState.pendingCheckpoint,
    endIntent: endIntentIsEnd,
    learnerSkipRequested,
    studentMessage: message,
    contract: lessonContract,
    evidence: collectLessonEvidence({
      contract: lessonContract,
      checkpointHistory: previousCheckpointRows,
      exitTickets: exitTicketState ? [exitTicketState] : [],
      knowledgeState: session.knowledgeState,
      teachingTurns: previousTeachingAssistantCount,
    }),
    segments: lessonSegments,
    exploratory: context.entryState === 'exploratory',
    taughtText: taughtSoFar,
    acceptanceCriteria: context.currentTaskContext.acceptanceCriteria ?? null,
    anchor: lessonContract.anchor ?? null,
    board: board && !isDegenerateFirstBoard(board)
      ? { segmentCount: boardSegmentCount(board.figure?.maskedSpec) }
      : null,
    inSessionOverload,
    scaffoldFaded,
    learnerReclaimRequested,
  });

  return { taughtSoFar, lessonSegments, phaseView };
}
