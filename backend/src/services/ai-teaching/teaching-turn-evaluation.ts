/**
 * 教学回合的知识/支线/完成判定（2026-11-27 从 teaching-turn-engine.ts 拆出）。
 *
 * 输入是本轮模型产出与课堂上下文，输出本轮合并后的知识、支线判定、契约证据、
 * 完成信号与终检处理结果。除按需生成课末终检题（generateExitTicketForLesson 会调
 * executeSkill / LLM）外，其余判定均为确定性代码。
 */
import { logger } from '../../utils/logger';
import { resolveEvidenceV2Assignment } from '../../core/evidence-v2';
import type { TeachingTurnOutput } from '../../skills/teaching-turn';
import type { ProcessStudentMessageOptions } from './AITeachingCoordinator';
import type { TeachingSessionRecord, TeachingSessionMessage } from './TeachingSessionRepository';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import type { TeachingCheckpoint } from './teaching-checkpoint';
import type { BoardState } from './board-state';
import { describeBoardSchemaForTicket } from './board-state';
import type { DialogueSemanticEvidence, ExitTicket, LessonContract, LessonEvidence } from './lesson-contract';
import {
  SOFT_COMPLETION_PROGRESS_FLOOR,
  appendExitTicketToReply,
  computeLearnerShortAckStreak,
  generateExitTicketForLesson,
  resolveCompletionScope,
  stripTrailingAskForCompletion,
  stripTrailingQuestionParagraph,
} from './teaching-turn-preparation';
import {
  dialogueMasteryPassed,
  collectLessonEvidence,
  evaluateLessonContract,
  isOverloadRelaxedLessonPhase,
  MAX_EXIT_TICKET_ATTEMPTS,
  normalizeBranchState,
  normalizeStudentNeed,
  resolveBranchDecision,
} from './lesson-contract';
import type { ClosureGateDecision } from './teaching-closure';
import { COMPLETION_TURNS_BACKSTOP } from './teaching-session-views';
import { completionHoldReason } from './lesson-phase';
import { buildCheckpointCodeArbitration } from './teaching-checkpoint';
import { parseSessionArtifacts, resolveCheckpointConceptAttribution, resolveDialogueEvidence } from './checkpoint-shared';
import {
  extractWarmupOutcomes,
  pendingWarmupForModel,
  stripWarmupPoints,
} from './teaching-warmup';
import { reconcileTeachingKnowledgeState, normalizeFrozenKnowledgeState, promoteIndependentKcsMastery, capUnverifiedCoreMastery } from './teaching-knowledge-state';
import { countTeachingAssistantTurns } from './teaching-main-transcript';
import { knowledgeStateService, COMPLETION_TARGET_PROGRESS_FLOOR } from './KnowledgeStateService';
import { assessAdjacentRepetition, findPreviousAssistantReply } from './teaching-repetition-guard';

export interface TeachingTurnEvaluation {
  teachingOutput: TeachingTurnOutput;
  effectiveTeachingOutput: TeachingTurnOutput;
  warmupOutcomes: ReturnType<typeof extractWarmupOutcomes>;
  pendingItems: number;
  branchDecision: ReturnType<typeof resolveBranchDecision>;
  studentNeed: ReturnType<typeof normalizeStudentNeed>;
  masteryDegrade: ReturnType<typeof knowledgeStateService.diffMastery>;
  mergedKnowledge: ReturnType<typeof normalizeFrozenKnowledgeState>;
  checkpointAttempt: {
    checkpointId: string;
    submittedAt: string;
    attempts: number;
    conceptName?: string;
    conceptKey?: string;
    answerAlreadyGiven?: true;
  } | null;
  completionReady: boolean;
  forcedCompletionLoopBreak: boolean;
  closureRepeatStreak: number;
  closureGate: ClosureGateDecision;
  exitTicketState: ExitTicket | null;
  exitTicketHistory: ExitTicket[];
  dialogueEvidence: DialogueSemanticEvidence[];
  contractEvaluation: ReturnType<typeof evaluateLessonContract>;
  lessonEvidence: LessonEvidence[];
  completionPath: 'targets' | 'backstop' | 'soft-model' | 'none';
  completionAlignment: 'agree' | 'envelope-only' | 'knowledge-only' | 'neither' | 'soft-model';
  avgTargetProgress: number;
  teachingTurns: number;
  completionTargets: string[];
  rawPoints: TeachingTurnOutput['knowledge']['points'];
  envelopeCompletionSignal: boolean;
}

export interface TeachingTurnEvaluationParams {
  rawTeachingOutput: TeachingTurnOutput | null;
  context: TeachingScenarioContext;
  frozenKnowledgeState: ReturnType<typeof normalizeFrozenKnowledgeState>;
  effectiveInitialKnowledgeState: ReturnType<typeof normalizeFrozenKnowledgeState>;
  previousTeachingState: Record<string, unknown>;
  session: TeachingSessionRecord;
  sessionArtifacts: ReturnType<typeof parseSessionArtifacts>;
  lessonContract: LessonContract;
  previousBranchState: ReturnType<typeof normalizeBranchState>;
  message: string;
  updatedMessages: TeachingSessionMessage[];
  submittedCheckpoint: TeachingCheckpoint | null;
  checkpointId: ProcessStudentMessageOptions['checkpointId'];
  checkpointJudgement: ProcessStudentMessageOptions['checkpointJudgement'];
  exitTicketGradedThisTurn: boolean;
  exitTicketAttempts: number;
  exitTicketFormatMiss: boolean;
  exitTicketState: ExitTicket | null;
  exitTicketHistory: ExitTicket[];
  phaseView: { state: { phase: string; profile?: string; overloadDowngraded?: boolean }; completionDue: boolean } | null;
  boardForTurn: BoardState | null;
  taughtSoFar: string;
  turnRuntimeEnvelope: { businessState?: { phase?: string | null; isTerminal?: boolean } } | null;
  /** 本轮前置结构信号（决策模型；未启用/超时为 null）。用于判断学员是否仍在求助/困惑。 */
  precheck?: import('../../skills/teaching-turn').TeachingPrecheck | null;
  /** 学员本轮明确表达结束意图（由引擎传入）；收束 hold 不拦这种退出。 */
  endIntent?: boolean;
}

export async function evaluateTeachingTurn(params: TeachingTurnEvaluationParams): Promise<TeachingTurnEvaluation> {
  const {
    rawTeachingOutput, context, frozenKnowledgeState, effectiveInitialKnowledgeState,
    previousTeachingState, session, sessionArtifacts, lessonContract, previousBranchState,
    message, updatedMessages, submittedCheckpoint, checkpointId, checkpointJudgement,
    exitTicketGradedThisTurn, exitTicketAttempts, exitTicketFormatMiss,
    phaseView, boardForTurn, taughtSoFar, turnRuntimeEnvelope, precheck,
    endIntent,
  } = params;
  // A/B 隔离：v2 试点不把教学模型 ktEstimate 自述算成独立证据；baseline 保持原行为。
  const evidenceV2 = resolveEvidenceV2Assignment({ userId: session.userId, pathId: session.learningPathId }).enabled;
  let exitTicketState = params.exitTicketState;
  const exitTicketHistory = [...params.exitTicketHistory];
  // 没有模型产出就没有可评估的输出：下方 reconcileTeachingKnowledgeState 会直接读 output.knowledge，
  // 这里明确失败，而不是让它抛一个读 null 属性的 TypeError。
  if (!rawTeachingOutput) {
    throw new Error('TEACHING_OUTPUT_MISSING');
  }
  // 2026-12-16 契约联动：过载降级（本轮刚触发或前轮已落库）＝系统主动放宽负荷的合法信号，
  // 契约完成门/终检门都认账，否则降级后仍被原始硬契约挡住，或又被终检/补证拉回 full。
  // 注意只放宽「完成」门；contractEvaluation 仍如实算缺口/独立证据数，报告与 UI 不造假。
  const overloadRelaxedForContract = isOverloadRelaxedLessonPhase(phaseView?.state)
    || isOverloadRelaxedLessonPhase(previousTeachingState.lessonPhase);
  // 课内温故结果回收：**首选**模型的结构化结果 control.warmupOutcomes（2026-09-17 起），
  // 兼容它仍按「计划里的原名字」写进 knowledge.points 的老行为。
  // 必须在 reconcileTeachingKnowledgeState 的 slice(0,5) 截断**之前**从原始输出里摘——
  // 模型通常把温故点排在本节点之后，先截断会直接丢掉温故结果。
  const rawPoints = Array.isArray(rawTeachingOutput?.knowledge?.points) ? rawTeachingOutput.knowledge.points : [];
  const warmupOutcomes = extractWarmupOutcomes(
    context.memoryWarmup,
    rawPoints,
    rawTeachingOutput?.control?.warmupOutcomes,
  );
  // 待回捞点数（模型看到的那份视图）：用于"该报却没报"的告警口径
  const pendingItems = pendingWarmupForModel(context.memoryWarmup)?.items.length ?? 0;
  const rawBoardOutput = rawPoints.length > 0
    ? {
        ...rawTeachingOutput,
        knowledge: { ...rawTeachingOutput.knowledge, points: stripWarmupPoints(context.memoryWarmup, rawPoints) },
      }
    : rawTeachingOutput;
  const { teachingOutput, existingPoints } = reconcileTeachingKnowledgeState(context, rawBoardOutput, frozenKnowledgeState);
  // 自由需求分型 → 支线判定（2026-11-19）：模型只报「学生这轮想要什么」，代码决定进哪条支线、
  // 还有多少预算、下一轮是否强制回主线。支线正确不冒充核心 KC 的独立证据。
  const studentNeed = normalizeStudentNeed(rawTeachingOutput.analysis?.studentNeed);
  const branchDecision = resolveBranchDecision({
    need: studentNeed,
    contract: lessonContract,
    state: previousBranchState,
    message,
    focusKc: teachingOutput.knowledge?.currentPoint || null,
  });
  if (branchDecision.branch !== 'spine') {
    logger.info('[AITeaching] 课堂支线判定', {
      sessionId: session.id,
      need: studentNeed,
      branch: branchDecision.branch,
      active: branchDecision.state.active,
      turnsUsed: branchDecision.state.turnsUsed,
      budget: branchDecision.state.budget,
      parkingCount: branchDecision.state.parkingLot.length,
    });
  }
  // 到期旧知与本节看板物理分离（历史事故 2e3ca16：跨 path 到期点串进「本节知识点」被
  // 误显示为「进行中 · x%」，导致课内复习整体下线）：温故点只进 sessionArtifacts.memoryWarmup，
  // 收束时回写记忆引擎（FSRS 重排 dueAt + 落 learner_evidence 供动态预算回校准）。
  // 掌握聚合仲裁（F1 修复轮 b，R1 finding A2）：本会话内有 code 裁决失败的（检查点归属）概念
  // 不得晋升 mastered。负证据 = checkpointHistory 的 code 失败行 + **本回合**检查点裁决
  // （merge 在判分落历史之前执行，当轮失败必须显式并入，否则「末轮答错→同轮判 mastered」漏网）。
  const codeEvidenceArbitration = buildCheckpointCodeArbitration(
    previousTeachingState.checkpointHistory,
    checkpointJudgement,
    submittedCheckpoint,
  );
  const mergedKnowledge = normalizeFrozenKnowledgeState(
    effectiveInitialKnowledgeState,
    knowledgeStateService.merge(
      existingPoints,
      teachingOutput.knowledge.points,
      session.mode === 'review', // 复习课允许 mastered 降级：复习失败在掌握度数据上真实可见
      codeEvidenceArbitration
    )
  );
  // #48 P-22：掌握下降事件计数——负证据降级分支是否真的可达，必须有可观测读数
  // （只升不降若仍是常态，难度控制与完课判定的输入不可信）。累加进 teachingState，
  // 由离线审计汇总「每百课下降事件数」。
  const masteryDegrade = knowledgeStateService.diffMastery(existingPoints, mergedKnowledge);
  // 收束判定锚定「冻结目标集」而非每轮合并后的膨胀集合：
  // 目标集在开课（有种子）或首个教学回合冻结，之后模型新增/改名的点不再抬高门槛；
  // 目标点达到 mastered 或进度≥阈值即视为可收束。envelope phase 仍仅作观测 soft 信号。
  const frozenTargetsBefore = parseSessionArtifacts(previousTeachingState).completionTargets;
  const targetsFrozenBefore = Array.isArray(frozenTargetsBefore) && frozenTargetsBefore.length > 0;
  // 伴学消息（peer:true）不是教学回合；此前它们也会被加到 teachingTurns，影响契约最少轮次/报告/背板阈值。
  const teachingTurns = countTeachingAssistantTurns(session.messages);
  // 范围外点排除（scope-out，实现与判据见 resolveCompletionScope 注释）
  const declaredThisTurn = (teachingOutput.knowledge?.points || [])
    .map((point) => String(point?.name || ''));
  const { inScope: knowledgeInScope, outOfScopeNames } = resolveCompletionScope(
    mergedKnowledge,
    declaredThisTurn,
    teachingTurns
  );
  const completionTargets = knowledgeStateService.resolveCompletionTargets(
    frozenTargetsBefore,
    effectiveInitialKnowledgeState,
    mergedKnowledge,
  ).filter((name) => !outOfScopeNames.has(name.trim().toLowerCase()));
  // 首回合只冻结目标集、不判完成：避免开课注入的到期复习点（retention≥阈值）
  // 在学员尚未参与任何交互时就把课判成「可收束」。
  const targetsConsolidated = targetsFrozenBefore
    && knowledgeStateService.areTargetsConsolidated(completionTargets, knowledgeInScope);
  // 兜底：回合足够多、无 pending、目标集均分达标 → 放行，保证课堂不会「永不收敛」
  const noPendingPoints = knowledgeInScope.every((point) => point.status !== 'pending');
  const avgTargetProgress = knowledgeStateService.averageTargetProgress(completionTargets, knowledgeInScope);
  const backstopReady = targetsFrozenBefore
    && teachingTurns >= COMPLETION_TURNS_BACKSTOP
    && noPendingPoints
    && avgTargetProgress >= COMPLETION_TARGET_PROGRESS_FLOOR;
  // 软收口（2026-09-25 训练局 P1）：老师**语义上明确收课**（"今天就到这儿/这一节就齐了"）且
  // 知识进度已过软地板（≥60、无 pending）时，尊重老师的判断放行——
  // 此前这里用 completionReady 无条件覆盖模型请求，轻量任务（单知识点、进度停在 70%）的课
  // 永远弹不出完成面板，任务悬挂 active 只能手动收尾（真课实测：路径2 两节共 24 轮无一触发）。
  const modelRequestedCompletion = teachingOutput.control?.isCompletionCandidate === true;
  // 2026-12-10：收课信号只认模型的结构化完成候选，不再扫回复正文里的「今天就到这儿/这一节就齐了」。
  // 软收口的本意是「尊重老师的判断」，而老师的判断已经由 control.isCompletionCandidate 表达；
  // 正文正则只会把引用/转述同样话术的回合误算成收课。
  const softCompletionReady = targetsFrozenBefore
    && noPendingPoints
    && avgTargetProgress >= SOFT_COMPLETION_PROGRESS_FLOOR
    && modelRequestedCompletion;
  // 延伸学（#124）：延伸课不产生「完成」终态——它不是任务结算课，教师可一直陪学到学员主动结束
  // （finalize 仅允许 end_only）。任务完成判据仍照常计算并留痕，只是不把完成信号发出去。
  const extensionMode = session.mode === 'extension';
  // 终检刚通过：收束轮不该再带新的追问（模型常会「顺手再验一处」，把课又拖下去）；
  // 去掉末尾追问段，并允许本轮直接收束（终检本身就是最后一道关）。
  const exitTicketJustPassed = exitTicketGradedThisTurn && exitTicketState?.status === 'passed';
  if (exitTicketJustPassed) {
    teachingOutput.reply = stripTrailingQuestionParagraph(teachingOutput.reply || '');
  }
  // 课堂阶段协议（2026-11-26）：完成信号由阶段机给——课走完「点名→建构→整合→迁移→审错→收束」且学生
  // 已给出总结才允许收束。此前靠模型自报 + 看板进度，实录里 4 轮就把一节哲学课判完了。
  const rawCompletionSignal = !extensionMode && (phaseView
    ? phaseView.state.phase === 'close' && phaseView.completionDue
    : targetsConsolidated || backstopReady || softCompletionReady);
  const completionSignal = rawCompletionSignal || exitTicketJustPassed;
  // 课堂契约证据账本（2026-11-19）：只认已通过的检查点 + 课末终检 + 看板掌握；
  // 独立证据要求代码裁决且首答正确。本回合刚提交的检查点尚未写入 checkpointHistory，这里显式并入。
  // 同一份作答元数据用于当轮契约和随后持久化的历史，避免重答在当轮被误算为首答。
  const submittedConceptFallback = submittedCheckpoint && !submittedCheckpoint.conceptName
    ? resolveCheckpointConceptAttribution(mergedKnowledge[mergedKnowledge.length - 1]?.name || '')
    : null;
  const checkpointAttempt = submittedCheckpoint ? {
    checkpointId: submittedCheckpoint.id,
    submittedAt: new Date().toISOString(),
    attempts: (Array.isArray(previousTeachingState.checkpointHistory)
      ? previousTeachingState.checkpointHistory.filter((row) => row?.checkpointId === submittedCheckpoint.id).length
      : 0) + 1,
    ...(submittedCheckpoint.conceptName || submittedConceptFallback?.conceptName
      ? { conceptName: submittedCheckpoint.conceptName || submittedConceptFallback?.conceptName } : {}),
    ...(submittedCheckpoint.conceptKey || submittedConceptFallback?.conceptKey
      ? { conceptKey: submittedCheckpoint.conceptKey || submittedConceptFallback?.conceptKey } : {}),
    ...(submittedCheckpoint.answerAlreadyGiven === true ? { answerAlreadyGiven: true as const } : {}),
  } : null;
  const currentCheckpointRows = (checkpointId && checkpointAttempt && checkpointJudgement)
    ? [{
        ...checkpointAttempt,
        passed: checkpointJudgement.passed === true,
        judgedBy: checkpointJudgement.judgedBy,
      }]
    : [];
  // P0-4：对话证据写在 sessionArtifacts.dialogueEvidence（commit-state.ts），必须同层读；
  // 旧实现在此读顶层 previousTeachingState.dialogueEvidence 恒空 → 每轮蒸发上一轮证据。
  const dialogueEvidence: DialogueSemanticEvidence[] = [...resolveDialogueEvidence(previousTeachingState, sessionArtifacts)];
  const isDialogueLesson = phaseView?.state.profile === 'dialogue';
  const substantiveStudentTurn = String(message || '').replace(/[^\p{L}\p{N}]/gu, '').length >= 8;
  // 2026-12-18：删除 oralMasteryClaim 对 dialogueEvidence 的一票否决。它来自 precheck 的语义分类；
  // 真实课堂里一句 32 字实质总结被标成“掌握宣称”，整轮 evidence 被丢掉（kc-2a 0.78 → 误判缺 KC）。
  // 口头掌握仍由 turn-move.lockMasteryPromotion 锁“掌握状态晋升”，不再用第二个语义判断吞课堂证据。
  // 2026-12-27 审计修复（先修支线锁死独立证据）：
  // 1) patch（先修微补）与 park（入停车区）支线回合属于前置补课/插曲，不得往主线 KC 记入 dialogueEvidence，
  //    否则会在支线里提前消耗掉该 KC 的首答计数（attemptsForKc=1 + hinted=true），导致学生回到主线
  //    真正独立答对时被 attempts<=1 永久判为 independent=false；
  // 2) 若某 KC 此前只有 hinted 态记录（从未有过无提示通过），随后学生在新追问中无提示通过且通过
  //    depthCheck 边界/反例验证，允许其按本次无提示深度验证计入独立首答（priorUnaidedAttempts=0）。
  const inSideBranch = branchDecision.branch === 'patch' || branchDecision.branch === 'park';
  if (isDialogueLesson && substantiveStudentTurn && !evidenceV2 && !inSideBranch) {
    const rawConceptMastery = teachingOutput.analysis?.ktEstimate?.conceptMastery;
    const conceptMastery = Array.isArray(rawConceptMastery) ? rawConceptMastery : [];
    const nowIso = new Date().toISOString();
    for (const item of conceptMastery) {
      if (!item || typeof item !== 'object') continue;
      const mastery = Number(item.mastery);
      const excerpt = String(item.evidence || '').trim();
      const fallbackName = (item as { name?: unknown }).name;
      const kcName = String(item.conceptKey || (typeof fallbackName === 'string' ? fallbackName : '') || '').trim();
      if (!dialogueMasteryPassed(item) || excerpt.replace(/\s+/g, '').length < 4 || !kcName) continue;
      /* R22：模型用 depthCheck 标明这次 pass 是否经过边界/反例追问（学生自己回答，不是教师代答）。
         只认 passed:true 且带学生原话摘录的；旧输出无该字段 → 照旧记 pass，但深度闸会在契约评估处拦。 */
      const rawDepth = (item as { depthCheck?: unknown }).depthCheck;
      const depth = rawDepth && typeof rawDepth === 'object' ? rawDepth as { passed?: unknown; evidence?: unknown } : null;
      const depthChecked = depth?.passed === true && String(depth.evidence || '').trim().replace(/\s+/g, '').length >= 4;
      const alreadyRecorded = dialogueEvidence.some(
        (existing) => existing.kcName === kcName && existing.turn === teachingTurns,
      );
      if (!alreadyRecorded) {
        /* 独立首答降权：只认模型对本次 pass 的 independence 自报（提示/已给答案/无提示）与同 KC 已有证据轮次；
           不再把所有对话 pass 一律写成 independent:true。旧输出无该字段 → unaided 兼容。 */
        const rawIndependence = typeof (item as { independence?: unknown }).independence === 'string'
          ? String((item as { independence?: unknown }).independence).trim().toLowerCase()
          : '';
        const answerRevealed = rawIndependence === 'answer_revealed';
        const hinted = rawIndependence === 'hinted' || answerRevealed;
        const kcKey = kcName.trim().toLowerCase();
        const priorForKc = dialogueEvidence.filter((existing) => existing.kcName.trim().toLowerCase() === kcKey);
        const priorUnaidedCount = priorForKc.filter((existing) => existing.hinted !== true && existing.answerRevealed !== true).length;
        // 仅当本次为无提示且此前从未有过无提示记录（先前仅受提示/补课影响）时，不继承旧提示轮次
        // （TEACHING_ROUTING_V2=0 回退为旧口径：还要求当轮带 depthChecked）。
        const unbindDialoguePriorHint = process.env.TEACHING_ROUTING_V2 !== '0'
          ? (!hinted && priorUnaidedCount === 0)
          : (!hinted && depthChecked && priorUnaidedCount === 0);
        const priorAttempts = unbindDialoguePriorHint
          ? 0
          : priorForKc.length;
        dialogueEvidence.push({
          kcId: typeof item.kcId === 'string' && item.kcId.trim() ? item.kcId.trim() : null,
          kcName,
          evidence: excerpt.slice(0, 160),
          turn: teachingTurns,
          at: nowIso,
          ...(depthChecked ? { depthChecked: true } : {}),
          ...(hinted ? { hinted: true } : {}),
          ...(answerRevealed ? { answerRevealed: true } : {}),
          ...(priorAttempts > 0 ? { attemptsForKc: priorAttempts + 1 } : {}),
        });
      }
    }
  }
  // T7d：课前（initialKnowledgeState）已 mastered 的 KC → 复习 KC 软覆盖依据（正常新课为空）。
  const priorMasteredKcs = (Array.isArray(effectiveInitialKnowledgeState) ? effectiveInitialKnowledgeState : [])
    .filter((point) => point?.status === 'mastered' || Number(point?.progress) >= 80)
    .map((point) => String(point?.name || ''))
    .filter(Boolean);
  const lessonEvidence = collectLessonEvidence({
    contract: lessonContract,
    priorMasteredKcs,
    checkpointHistory: [
      ...(Array.isArray(previousTeachingState.checkpointHistory) ? previousTeachingState.checkpointHistory : []),
      ...currentCheckpointRows,
    ],
    exitTickets: exitTicketState ? [exitTicketState] : [],
    // v2 只认独立 judge 的 quote-anchored evidence；教学模型自述即使入库，也只是诊断 artifact。
    dialogueEvidence: evidenceV2 ? [] : dialogueEvidence,
    knowledgeState: mergedKnowledge,
    teachingTurns,
    // 阶段协议下，收束之前看板证据要过「点名门」：这个 KC 全课一次没被提到，不算已覆盖。
    // 收束阶段放行旧口径——点名门是启发式（提到 ≠ 讲透），不能让它把课卡在结课前。
    ...(phaseView && phaseView.state.phase !== 'close'
      ? { taughtText: `${taughtSoFar}\n${String(teachingOutput.reply || '')}\n${JSON.stringify(boardForTurn?.figure?.maskedSpec ?? '')}` }
      : {}),
  });
  const contractEvaluation = evaluateLessonContract({
    contract: lessonContract,
    evidence: lessonEvidence,
    teachingTurns,
  });
  // 2026-12-19 口径打通：合同最终承认的独立证据（含 dialogue-semantic）同步到 knowledgeState，
  // 不能再出现「lessonReport met / 顶部已掌握 2/2，但知识看板与 wrapup 仍在学」的分叉。
  // 仍由 knowledgeStateService.merge 的 code 负证据仲裁在后续回合负责降级；本处只做合同事实回写。
  /* 2026-12-25 真课走查：模型自评会把 KC 写成 mastered/90，绕过了下面的「同步晋升」闸。
     R22 对话课先按合同核验集合把模型虚高的 mastered/≥80 封顶回 learning/79，再只把
     同时拿到「独立 + depthChecked」的 KC 晋升为 mastered/100；其它课型保持原口径。 */
  const depthCheckedKcs = lessonEvidence
    .filter((item) => item.depthChecked === true && item.correct === true)
    .map((item) => item.kcName);
  const depthGateAppliesForBoard = isDialogueLesson && lessonContract.requireDepthCheck === true;
  if (depthGateAppliesForBoard) {
    const depthKeys = new Set(depthCheckedKcs.map((name) => String(name).trim().toLowerCase()));
    const verifiedKcs = contractEvaluation.independentKcs.filter((name) => depthKeys.has(String(name).trim().toLowerCase()));
    const capped = capUnverifiedCoreMastery(mergedKnowledge, lessonContract.coreKcs.map((kc) => kc.name), verifiedKcs);
    if (capped.some((point, index) => point !== mergedKnowledge[index])) {
      mergedKnowledge.splice(0, mergedKnowledge.length, ...capped);
    }
  }
  if (contractEvaluation.independentKcs.length > 0) {
    /* R22（2026-12-26 对齐契约口径）：只有要求深度闸的对话课才按 KC 粒度校验 depthChecked；
       非 dialogue 课（compact/full/exam）的独立证据来自题卡/终检裁决（本身不产 depthChecked），
       与 evaluateLessonContract 的 depthGateApplies 同口径，通过即晋升 mastered/100，不再反降回 79。 */
    const promoted = promoteIndependentKcsMastery(mergedKnowledge, contractEvaluation.independentKcs, {
      requireDepthCheck: depthGateAppliesForBoard,
      depthCheckedKcs,
    });
    if (promoted.some((point, index) => point !== mergedKnowledge[index])) {
      mergedKnowledge.splice(0, mergedKnowledge.length, ...promoted);
    }
  }
  // 只有「建课时已落库」的契约才作为完成硬门（旧会话/单测夹具没有契约 → 保持旧完成口径）；
  // 引擎补建的契约仅用于提示词与观测，不改变完成率。
  const persistedContract = sessionArtifacts.lessonContract as LessonContract | undefined;
  // evidence-v2 试点：契约报告照常计算（met/covered/independent 仍如实落库），
  // 但不再把「独立证据数」当完成硬门去否决 LLM 的完成信号；baseline 仍按旧门。
  const contractGateActive = !!persistedContract
    && persistedContract.coreKcs?.length > 0
    && process.env.LESSON_CONTRACT_ENFORCE !== '0'
    && !evidenceV2;
  // 回合内契约 met 只写入 lessonReport，不拦对话收束；但 SessionFinalizationService
  // 在 complete_task 结算时仍按硬契约门校验（未达标抛 HTTP 409 LESSON_CONTRACT_NOT_MET）。

  // 课末独立终检（2026-11-19）：收束信号出现时，先过一道与课内检查点分离的终检题；
  // - 未发过/上一题失败 → 生成新题（每题都是新情境），本轮不完成；
  // - 待作答 → 不完成；
  // - 通过 → 计入契约独立证据，允许完成；
  // - 失败次数用尽 → 不再发题，契约/终检未通过按未达成处理（交给停课/结算门）。
  const exitTicketPassed = exitTicketState?.status === 'passed';
  const exitTicketPending = exitTicketState?.status === 'pending';
  let exitTicketBlocked = false;
  // 选择题只认选项字母。学生若整句作答，解析不出选项时不要把答案判负：
  // 保持 pending，本轮重贴题面与选项，下一轮按字母作答即可（不消耗次数）。
  if (exitTicketFormatMiss && exitTicketState?.status === 'pending' && !extensionMode) {
    appendExitTicketToReply(teachingOutput, exitTicketState);
    if (teachingOutput.control) delete teachingOutput.control.checkpoint;
    exitTicketBlocked = true;
  }
  // 认知对话模式（dialogue profile）不强制弹出课末选择题终检；exam/full/compact 保持原终检流程。
  if (contractGateActive && rawCompletionSignal && !isDialogueLesson && !overloadRelaxedForContract) {
    if (exitTicketPending) {
      exitTicketBlocked = true;
    } else if (!exitTicketPassed && exitTicketAttempts < MAX_EXIT_TICKET_ATTEMPTS) {
      // 失败后的同一回合先由老师补救，不在学生刚答错的这一轮立刻再发一道新终检。
      if (exitTicketGradedThisTurn) {
        exitTicketBlocked = true;
      } else {
        const generated = await generateExitTicketForLesson({
          subject: context.subject,
          topic: context.topic,
          taskTitle: context.taskTitle,
          taskMaterial: context.taskMaterialPayload ?? null,
          lessonSchema: boardForTurn?.figure
            ? describeBoardSchemaForTicket({ kind: boardForTurn.figure.kind, spec: boardForTurn.figure.fullSpec })
            : null,
          contract: lessonContract,
          evidence: lessonEvidence,
          // 2026-12-04：不再把原始对话喂给终检题。课堂里讨论过的改序/假设会顺着最近消息
          // 压过 lessonSchema，题干会写“按调整后的顺序”。避重只需要已出过的题面。
          avoidQuestions: [
            ...exitTicketHistory.map((ticket) => ticket.question),
            ...(Array.isArray(previousTeachingState.checkpointHistory)
              ? previousTeachingState.checkpointHistory.map((row) => String((row as { question?: unknown })?.question || ''))
              : []),
          ].filter(Boolean),
          attempts: exitTicketAttempts,
        });
        if (generated) {
          exitTicketState = generated;
          exitTicketHistory.push(generated);
          exitTicketBlocked = true;
          appendExitTicketToReply(teachingOutput, generated);
          // 终检与课内检查点不同槽：同轮不再叠加一道检查点。
          if (teachingOutput.control) delete teachingOutput.control.checkpoint;
          logger.info('[AITeaching] 课末终检已发出', {
            sessionId: session.id,
            conceptName: generated.conceptName,
            type: generated.type,
            attempt: exitTicketAttempts + 1,
          });
        }
      }
    }
    // P1-7：终检失败次数用尽（attempts >= MAX，无对应分支）后通道关闭——不再用 exitTicketBlocked
    // 钉死 completionReady。buildLessonReport 已按 ticketExhausted 放行（report.met 只看
    // evaluation.met），SessionFinalizationService 的契约门也只读 report.met；若这里仍拦，
    // 引擎永远不发 completionCandidate，与 report/finalize 口径分裂。终检失败本身不冒充
    // 证据，是否达成统一交给 contractBlocked（contractEvaluation.met）把关。
  }
  // 第一性原理（2026-12-17 真人走查后简化）：完成信号是老师发出的「这一节可以结了」的**提议**，
  // 平台给学员一张收束确认卡（事实清单 + 完成并结算 / 再练一会儿），由真人拍板；若卡上点
  // 「完成并结算」，就是明确的收尾确认（前端带 confirmOpenQuestion）。
  // 2026-12-17 晚：**只留一个机械 hold**——老师本轮 control.awaitingLearnerResponse === true
  // 时，不把收束卡和未答问题贴在同一轮。它不是语义判断，不能证明学会/想结束；
  // 上一版试过用关键词/studentNeed 猜语义，已撤回（用户口径：代码不做第二语义法官）。
  // 真正的「课是否成立」由 criteria 证据/独立 judge 决定。
  // 收束卡点 = close 且 phaseTurns>=CLOSE_TURN_CAP；该轮若仍 awaiting 就再压一轮，到 cap+1 放行（liveness）。
  // 学员是否仍在求助/困惑：只认结构化信号（precheck 判定 + 模型本轮 analysis），不再用
  // 「消息里有没有问号 / 有没有祈使句」猜。旧口径会把「我还是不懂」「卡住了」当成没有新问题，
  // 助推下面 streak 把课强行收掉。
  const learnerNeedsTeacherResponse = precheck?.helpRequest === true
    || precheck?.emotionalDistress === true
    || teachingOutput.analysis?.studentNeed === 'clarify'
    || teachingOutput.analysis?.studentNeed === 'example'
    || teachingOutput.analysis?.studentNeed === 'deeper'
    || teachingOutput.analysis?.studentNeed === 'prerequisite_gap'
    || (Array.isArray(teachingOutput.analysis?.confusionPoints) && teachingOutput.analysis.confusionPoints.length > 0);
  const contractBlocked = session.mode !== 'review'
    && session.mode !== 'extension'
    && contractGateActive
    && !contractEvaluation.met
    && !overloadRelaxedForContract;
  const wouldComplete = completionSignal && !exitTicketBlocked && !contractBlocked;
  const closureGate: ClosureGateDecision = { defer: false, reason: null, questionKey: null };
  const phaseTurns = Number((phaseView?.state as { phaseTurns?: unknown } | undefined)?.phaseTurns) || 0;
  const completionHold = completionHoldReason({
    awaitingLearnerResponse: teachingOutput.control?.awaitingLearnerResponse === true,
    exitTicketJustPassed,
    endIntent: endIntent === true,
    phase: phaseView?.state.phase ?? null,
    phaseTurns,
  });
  let completionReady = wouldComplete && completionHold === null;
  if (wouldComplete && completionHold !== null) {
    logger.info('[AITeaching] 收束提议先压一轮（结构 hold）', {
      sessionId: session.id,
      reason: completionHold,
      phase: phaseView?.state.phase ?? null,
      phaseTurns,
      awaitingLearnerResponse: teachingOutput.control?.awaitingLearnerResponse === true,
      completionDue: phaseView?.completionDue === true,
    });
  }
  // 收尾循环打断（2026-11-13 u07 实证）：内容讲完后老师连续多轮重发近同构收尾话术、
  // 学员只会「好/收到/回去练」，完成信号却因软进度地板/模型信号未齐而永不落地——
  // 10 分钟被同义重复占满，黑盒侧 confirm_complete 一直可点但实验被循环拖到 abandon。
  // 循环信号 = 模型连续自报完成候选（结构化）且学员无新问题；连续 ≥3 轮
  // 且知识面已冻结、无 pending 检查点时，绕过软条件强制放行完成信号，让完成确认面板
  // 出现。finalize 门禁按 closureLoopBreakReleased 同步放行（#164 两门禁同源纪律）。
  const priorClosureRepeatStreak = Number(previousTeachingState.closureRepeatStreak) || 0;
  // 循环信号：只认模型自报完成候选（结构化）。低增量重复只打遥测，不再驱动强制完成
  // （2026-12-07：它曾与 streak 相乘，把「老师换着说法重讲同一处」误判成收尾循环）。
  const previousReplyForRepetition = findPreviousAssistantReply(updatedMessages);
  const adjacentRepetition = assessAdjacentRepetition(
    previousReplyForRepetition,
    teachingOutput.reply || '',
  );
  if (adjacentRepetition.lowIncrement) {
    logger.warn('[AITeaching] 相邻教学轮低增量重复（换措辞未增信息，遥测不参与收束判定）', {
      sessionId: session.id,
      taskId: session.taskId,
      jaccard: Number(adjacentRepetition.jaccard.toFixed(3)),
      sharedTrigrams: adjacentRepetition.sharedTrigrams,
      novelRatio: Number(adjacentRepetition.novelRatio.toFixed(3)),
      previousExcerpt: String(previousReplyForRepetition ?? '').slice(0, 120),
      currentExcerpt: String(teachingOutput.reply ?? '').slice(0, 120),
    });
  }
  const closureRepeatStreak = modelRequestedCompletion && !learnerNeedsTeacherResponse
    ? priorClosureRepeatStreak + 1
    : 0;
  // 学员短确认收口（修复批 13-②）：任务宣布结束后教师反复重发同一作业指令、学员只会
  // 「马上去/好」。只认结构化收口信号 + 短确认次数，不再要求文本低增量重复。
  const learnerShortAckStreak = computeLearnerShortAckStreak(updatedMessages);
  const shortAckInstructionLoopBreak = closureRepeatStreak >= 2
    && learnerShortAckStreak >= 2;
  let forcedCompletionLoopBreak = false;
  // 2026-12-07 真人测试（校内学业 场景三）：本分支此前只看 contractBlocked，漏了 exitTicketBlocked——
  // 同一轮里「强制放行完成信号」与「课末终检已发出」同时成立（同一 traceId 1796648460464-h31qc7oz3：
  // 学员看到的是一句话宣布这节课结束，紧接着又弹出一道终检题）。终检是独立证据通道，题目还没答，
  // 本轮不能算完成：补 !exitTicketBlocked，把「宣布完成」与「发新题」钉成互斥。
  if (!completionReady && !extensionMode && !exitTicketBlocked && !contractBlocked
    && completionHold === null
    && ((targetsFrozenBefore && noPendingPoints && closureRepeatStreak >= 3) || shortAckInstructionLoopBreak)) {
    completionReady = true;
    forcedCompletionLoopBreak = true;
    logger.warn('[AITeaching] 收尾循环打断：连续收尾话术且学员无新问题，强制放行完成信号', {
      sessionId: session.id,
      taskId: session.taskId,
      streak: closureRepeatStreak,
      learnerShortAckStreak,
      loopBreakKind: shortAckInstructionLoopBreak ? 'short-ack-instruction-loop' : 'frozen-targets',
      avgTargetProgress: Number(avgTargetProgress?.toFixed?.(3) ?? avgTargetProgress),
    });
  }
  // 2026-12-22 R19：最后一轮不再抛「不让作答的新问题」。
  // completionReady 的回合会下发收束确认卡；若模型仍以追问收尾（close cap+1 的 liveness 放行、
  // 收尾循环打断、或模型把 awaitingLearnerResponse 标错），收束卡与未答新问会同屏——学员一点
  // 「完成并结算」就再也答不到这道题。这里在完成信号落地时确定性剪掉末尾提问/作答要求，并把
  // awaitingLearnerResponse 归零（与持久化同源），保证末轮只留下反馈与收束。
  if (completionReady && !extensionMode) {
    const originalReply = String(teachingOutput.reply || '');
    const awaitingBefore = teachingOutput.control?.awaitingLearnerResponse === true;
    const stripped = stripTrailingAskForCompletion(originalReply);
    if (stripped !== originalReply) {
      teachingOutput.reply = stripped || '这一节先收在这里。';
      if (teachingOutput.control) teachingOutput.control.awaitingLearnerResponse = false;
      logger.info('[AITeaching] 完成轮末尾追问已剪除（收束卡与未答新问互斥）', {
        sessionId: session.id,
        taskId: session.taskId,
        awaitingBefore,
        strippedEmpty: !stripped,
      });
    } else if (awaitingBefore) {
      // 正文没有可剪的追问（例如模型只声明 awaiting 但文本是陈述）：仍按完成轮口径清掉待答旗标。
      if (teachingOutput.control) teachingOutput.control.awaitingLearnerResponse = false;
    }
  }
  const envelopeCompletionSignal =
    turnRuntimeEnvelope?.businessState?.phase === 'completion-candidate'
    || turnRuntimeEnvelope?.businessState?.isTerminal === true;
  // soft-AND：双方都同意完成时记 alignment=agree；仅 envelope 喊完成时 disagree（不改变硬门禁）
  const completionAlignment: 'agree' | 'envelope-only' | 'knowledge-only' | 'neither' | 'soft-model' =
    completionReady && envelopeCompletionSignal
      ? 'agree'
      : !completionReady && envelopeCompletionSignal
        ? 'envelope-only'
        : completionReady && !envelopeCompletionSignal
          ? 'knowledge-only'
          : 'neither';
  const completionPath: 'targets' | 'backstop' | 'soft-model' | 'none' =
    extensionMode ? 'none'
      : targetsConsolidated ? 'targets'
        : backstopReady ? 'backstop'
          : softCompletionReady ? 'soft-model'
            : 'none';
  if (completionAlignment === 'envelope-only' || completionAlignment === 'knowledge-only') {
    logger.debug('[AITeaching] completion soft-AND 分歧', {
      sessionId: session.id,
      completionAlignment,
      knowledgeComplete: completionReady,
      envelopePhase: turnRuntimeEnvelope?.businessState?.phase || null,
      envelopeTerminal: turnRuntimeEnvelope?.businessState?.isTerminal === true,
    });
  }
  const effectiveTeachingOutput: TeachingTurnOutput = {
    ...teachingOutput,
    control: {
      ...teachingOutput.control,
      isCompletionCandidate: completionReady,
    },
  };
  return {
    teachingOutput, effectiveTeachingOutput, warmupOutcomes, pendingItems, branchDecision,
    studentNeed, masteryDegrade, mergedKnowledge, checkpointAttempt, completionReady,
    forcedCompletionLoopBreak, closureRepeatStreak, closureGate, exitTicketState,
    exitTicketHistory, dialogueEvidence, contractEvaluation, lessonEvidence, completionPath,
    completionAlignment, avgTargetProgress, teachingTurns, completionTargets,
    rawPoints, envelopeCompletionSignal,
  };
}
