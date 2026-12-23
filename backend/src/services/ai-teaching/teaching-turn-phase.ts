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
import { parseSessionArtifacts, resolveDialogueEvidence } from './checkpoint-shared';
import { isMainTeachingAssistantMessage } from './teaching-main-transcript';
import { isExitTicketFormatMiss } from './teaching-turn-preparation';
import {
  resolveLessonPhaseTurn,
  segmentsFromBoard,
  segmentsFromKcs,
  type LessonPhaseState,
  type LessonPhaseTurnView,
  type LessonSegment,
} from './lesson-phase';
import { classifyLoadWithSafety } from '../learning/learning-load-verdict';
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
  previousTeachingState: Record<string, unknown>;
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
  previousTeachingState: Record<string, unknown>;
  context: TeachingScenarioContext;
  precheck?: TeachingPrecheck | null;
}): boolean {
  const rawLearnerState = params.previousTeachingState?.learnerStateContext;
  const learnerState = rawLearnerState && typeof rawLearnerState === 'object'
    ? rawLearnerState as Record<string, unknown>
    : null;
  const frustratedStreak = Number(learnerState?.frustratedStreak ?? 0);
  const struggleDetected = learnerState?.struggleDetected === true;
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
    ? classifyLoadWithSafety({ ktl: params.context.learningState.ktl, lf: params.context.learningState.lf }).accelerateReady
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

  // 主课堂教师已教内容：排除开课 welcome 与伴学（peer:true）对话，避免伴学内容被当作“老师已讲”。
  const taughtSoFar = session.messages
    .filter((m) => isMainTeachingAssistantMessage(m, { excludeOpening: true }))
    .map((m) => String(m.content || ''))
    .join('\n');
  const boardSegments = board ? segmentsFromBoard(board.figure?.maskedSpec) : [];
  // 单一坐标系（2026-11-26 工程外审）：有分段板书时，教学段一律取板书分段。
  // 2026-12-14 认知课堂改造：不再拿 acceptanceCriteria（评分细则）切教学段，避免把「三句都能指出…/不算过关」
  // 当成课堂讲授段落；无分段板书时直接按核心知识点/本课主题切段。
  const lessonSegments: LessonSegment[] = boardSegments.length > 0
    ? boardSegments
    : persistedPhaseState?.segments?.length
      ? persistedPhaseState.segments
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
  // 回收支架：只认决策模型判定（reclaimExplanationRequest），不再扫学生原话里的
  // 「带我理一下/有点乱」——那套词表会把复述材料原句误判成要求重讲。
  const learnerReclaimRequested = precheck?.reclaimExplanationRequest === true;
  const learnerConfused = precheck?.contentConfusion === true;
  // 原 Issue 409：close 阶段判断「终检通道是否还能补证」需要已用次数（与 gradePendingExitTicket 同口径：
  // 格式未识别不计入失败次数）。
  const exitTicketHistoryRaw = (previousTeachingState.sessionArtifacts as { exitTicketHistory?: unknown } | undefined)?.exitTicketHistory;
  const exitTicketAttempts = Array.isArray(exitTicketHistoryRaw)
    ? exitTicketHistoryRaw.filter((item) => !isExitTicketFormatMiss(item as ExitTicket | null | undefined)).length
    : 0;
  const phaseView: LessonPhaseTurnView | null = !lessonPhaseEnabled ? null : resolveLessonPhaseTurn(phaseStateForTurn, {
    teachingTurns: previousTeachingAssistantCount,
    isResume: isResumeContinue,
    isSubmission: !!submittedCheckpoint,
    verdictPassed: submittedCheckpoint ? checkpointJudgement?.passed === true : null,
    pendingCheckpoint: !submittedCheckpoint && !!previousTeachingState.pendingCheckpoint,
    endIntent: endIntentIsEnd,
    learnerSkipRequested,
    studentMessage: message,
    learnerConfused,
    contract: lessonContract,
    evidence: collectLessonEvidence({
      contract: lessonContract,
      checkpointHistory: previousCheckpointRows,
      exitTickets: exitTicketState ? [exitTicketState] : [],
      // P0-4：与 commit-state 写入层一致，从 sessionArtifacts 读取对话语义证据。
      dialogueEvidence: resolveDialogueEvidence(previousTeachingState),
      knowledgeState: session.knowledgeState,
      teachingTurns: previousTeachingAssistantCount,
      priorMasteredKcs: (() => {
        const initial = parseSessionArtifacts(previousTeachingState).initialKnowledgeState ?? context.taskKnowledgeSeeds ?? [];
        return (Array.isArray(initial) ? initial : [])
          .filter((point) => (point as { status?: string } | null)?.status === 'mastered' || Number((point as { progress?: number } | null)?.progress) >= 80)
          .map((point) => String((point as { name?: string } | null)?.name || ''))
          .filter(Boolean);
      })(),
    }),
    segments: lessonSegments,
    exploratory: context.entryState === 'exploratory',
    dialogueMode: context.pathTopology != null && context.pathTopology !== 'exam',
    taughtText: taughtSoFar,
    acceptanceCriteria: context.currentTaskContext.acceptanceCriteria ?? null,
    anchor: lessonContract.anchor ?? null,
    board: board && !isDegenerateFirstBoard(board)
      ? { segmentCount: boardSegmentCount(board.figure?.maskedSpec) }
      : null,
    inSessionOverload,
    scaffoldFaded,
    learnerReclaimRequested,
    exitTicketState,
    exitTicketAttempts,
  });

  return { taughtSoFar, lessonSegments, phaseView };
}
