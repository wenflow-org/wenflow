import type { TeachingTurnOutput } from '../../skills/teaching-turn';
import type { ProcessStudentMessageOptions } from './AITeachingCoordinator';
import type { TeachingCheckpoint } from './teaching-checkpoint';
import type { LessonContract } from './lesson-contract';
import type { LessonPhaseTurnView } from './lesson-phase';
import type { EndIntentVerdict } from './student-intent';
import type { AnchorProbePlan } from '../learner/anchor-probe';
import type { TeachingSessionRecord } from './TeachingSessionRepository';
import type { ArbitratedTeachingKnowledgePointState } from './KnowledgeStateService';
import { mainAssistantMessages } from './teaching-main-transcript';

type TeachingStateContext = {
  pendingCheckpoint?: TeachingCheckpoint;
  checkpointHistory?: Array<Record<string, unknown>>;
  classroomEventHistory?: Array<Record<string, unknown>>;
  sessionArtifacts?: Record<string, unknown>;
  lastCheckpointTurn?: number;
  lastCheckpointConcept?: string;
  lessonPhase?: unknown;
  [key: string]: unknown;
};

type CheckpointLifecycleContext = {
  sessionId: string;
  session: TeachingSessionRecord;
  options: ProcessStudentMessageOptions;
  deferredEvidence: Array<{ kind: string; write: () => Promise<unknown> }>;
  updatedMessages: TeachingSessionMessage[];
  previousTeachingState: TeachingStateContext;
  lessonContract: LessonContract;
  submittedCheckpoint: TeachingCheckpoint | null;
  turnInput: { controls?: { emitCheckpoint?: boolean } };
  assistantMessage: TeachingSessionMessage;
  teachingOutput: TeachingTurnOutput;
  effectiveTeachingOutput: TeachingTurnOutput;
  phaseView: LessonPhaseTurnView | null;
  completionReady: boolean;
  endIntent: EndIntentVerdict;
  contractEvaluation: { met: boolean; independentKcs?: string[] };
  mergedKnowledge: ArbitratedTeachingKnowledgePointState[];
  checkpointAttempt: {
    checkpointId?: string;
    submittedAt?: string;
    attempts: number;
    conceptName?: string;
    conceptKey?: string;
    answerAlreadyGiven?: true;
  } | null;
  anchorTarget: AnchorProbePlan | null;
  teachingState: TeachingStateContext;
  [key: string]: unknown;
};

import { logger } from '../../utils/logger';
import { } from './KnowledgeStateService';
import { parseSessionArtifacts, resolveCheckpointConceptAttribution, resolveUnderstandingReading } from './checkpoint-shared';
import { applyVoidPendingCheckpoint } from './checkpoint-void';
import { normalizeForKeywordMatch } from './checkpoint-shared';
import {
  isCheckpointAnswerAlreadyGiven,
  isDuplicateCheckpointQuestion,
  normalizeCheckpointWithTelemetry,
  recordAnchorProbeResult,
  recordCheckpointAttemptEvidence,
  recordCheckpointResultEvidence,
  resolveCheckpointConsumption,
} from './teaching-checkpoint';
import { resolveCheckpointPrediction } from './checkpoint-prediction';
import {
  buildClassroomEvent,
} from './teaching-classroom-flow';
import {
  promoteCheckpointMastery,
} from './teaching-knowledge-state';

import { collectTurnBoardFaceText } from './board-intent';
import { collectPersistentBoardVisibleText } from './answer-leak-guard';
import {
  gapKcsFromEvaluation,
  settleLessonPhase,
} from './lesson-phase';
import { recordDegradation } from '../../skills/degradation-telemetry';
import {
  ensureCheckpointQuestionVisible,
} from './teaching-turn-preparation';
import type { TeachingSessionMessage } from './TeachingSessionRepository';

export function applyCheckpointLifecycle(ctx: CheckpointLifecycleContext): void {
  const { sessionId, session, message, options, context, hasLearnerImages, operationClaim, deferredEvidence, isResumeContinue, updatedMessages, previousTeachingState, sessionArtifacts, lessonContract, previousBranchState, previousLessonReport, exitTicketTurn, exitTicketState, exitTicketHistory, exitTicketAttempts, exitTicketVerdict, exitTicketGradedThisTurn, exitTicketFormatMiss, contractGap, contractGapDirective, independentGapKcs, turnMemoryWarmup, supplementPromotion, effectiveInitialKnowledgeState, frozenKnowledgeState, linkPlan, resumedEvent, submittedCheckpoint, submittedCheckpointAttempts, checkpointCorrectAnswer, exitTicketCorrectAnswer, turnInput, supplementStatus, deferWholeStructureFigure, opportunityForTurn, studentLinkPayload, studentLinkStatus, studentLinkReadAttempted, turnStartedAt, turnResult, turnRuntimeEnvelope, rawTeachingOutput, promptDebug, supplementSyncOutcome, supplementSyncSlot, supplementSyncPayload, evaluation, previousClassroomStage, peerTriggered, effectiveLearnerMessage, peerMessage, peerStrategy, peerFollowUpQuestions, peerDebug, peerRuntimeEnvelope, nextStageDecision, learnerStateContext, classroomContext, classroomEvents, stageHistory, lastStage, teachingControlContext, narratedReply, deliveredSupplement, assistantMessage, teachingOutput, effectiveTeachingOutput, board, boardDesignFailures, boardDesignAttempts, phaseView, phaseState, completionReady, visualIntent, boardAttached, boardAttachmentReason, figureGateResult, boardReachesStudent, lastCorrectionNotes, storedBoard, taskChanged, boardLessonPlan, contractEvaluation, lessonEvidence, branchDecision, teachingTurns, envelopeCompletionSignal, completionAlignment, lessonPhaseEnabled, rawPoints, warmupOutcomes, pendingItems, completionTargets, endIntent, correctionNotesChanged, mergedCorrectionNotes, closureGate, closureRepeatStreak, forcedCompletionLoopBreak, masteryDegrade, mergedKnowledge, studentNeed, recovered, checkpointAttempt, completionPath, avgTargetProgress, anchorTarget } = ctx;
  const { boardForTurn } = ctx;
  const { teachingState } = ctx;
    // 检查点产生：teaching-turn 可选输出 control.checkpoint，按规则落库为 pendingCheckpoint
    const checkpointCandidate = teachingOutput.control.checkpoint;
    // 题面可见性（外部审计 P0-4）：检查点题面只存在 pendingCheckpoint，不写进教师回复时，
    // 学习者历史/逐字稿里会出现「学生回答了一道从未出现过的题」。所有会更新 pendingCheckpoint
    // 的路径（新出题 / 答错重出题）都必须把题面补进本轮可见回复，已包含则不重复。
    const applyCheckpointQuestionVisibility = (question: string | null | undefined) => {
      if (!question) return;
      const visibleWithQuestion = ensureCheckpointQuestionVisible(assistantMessage.content, question);
      if (visibleWithQuestion === assistantMessage.content) return;
      assistantMessage.content = visibleWithQuestion;
      teachingOutput.reply = visibleWithQuestion;
      effectiveTeachingOutput.reply = visibleWithQuestion;
    };
    // 出题时机与频次只有一个权威：shouldEmitCheckpoint（单焦点通关守门员，2026-11-11 第二刀）。
    // 引擎侧不再维护「节奏票」——旧 checkpointRhythmMinTurns 会把理解度 <0.6 加速到 2 条消息，
    // 与「学生懵时给支架不弹卡」直接冲突。下面只保留与编排层同向的结构兜底。
    const pendingBeforeTurn = previousTeachingState.pendingCheckpoint;
    // 复述问判定输入（2026-11-13 修复批 4，课堂 ASSESSMENT_REPEAT_RECALL 聚类重评 5/5）：
    // 本题答案键是否已在教师已说过的内容（历史回复 + 本轮回复）里逐字出现——是则材料已被
    // 教师贴过标签，本题是对已给口径的复述确认而非迁移检验（可复算口径见
    // isCheckpointAnswerAlreadyGiven）。放在换题面路径之前算好：新发射、就地换题面、
    // 连击抑制三处共用同一个读数。锚题豁免：延迟保持率复测本就是重测已教概念，
    // 按设计是复述——不参与判定、也不留标记（无标记的历史行天然当不了「上一问复述」）。
    const boardFaceSources = [
      collectTurnBoardFaceText(assistantMessage?.figures),
      collectPersistentBoardVisibleText(boardForTurn),
    ].filter(Boolean);
    const candidateRecallOnLabeled = checkpointCandidate && !anchorTarget
      ? isCheckpointAnswerAlreadyGiven(checkpointCandidate, [
        ...mainAssistantMessages(updatedMessages)
          .map((m) => String((m as { content?: unknown }).content ?? '')),
        teachingOutput.reply,
        // 布题轮板书面（修复批 10-D1 + 防泄题 Phase 1）：同时扫描临时配图与常驻 visual-canvas 白板
        ...boardFaceSources,
      ])
      : { recall: false as const };
    const recallOnBoardFace = checkpointCandidate && !anchorTarget
      ? isCheckpointAnswerAlreadyGiven(checkpointCandidate, boardFaceSources)
      : { recall: false as const };
    if (recallOnBoardFace.recall) {
      logger.info('[AITeaching] 布题轮板面携带本题答案键（答案提前暴露），检查点按复述问标记', {
        sessionId,
        taskId: session.taskId,
        matched: String(recallOnBoardFace.matched ?? '').slice(0, 80),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-checkpoint',
        faultCategory: 'MODEL_OUTPUT_REWRITTEN',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['checkpoint.answerKey'],
        mitigationApplied: 'flag-answer-on-board-face',
        rootCauseMessage: `checkpoint answer key visible on board face this turn: ${String(recallOnBoardFace.matched ?? '').slice(0, 160)}`,
      });
    }
    // 作废通道：语义边界与两条护栏见 ./checkpoint-void.ts；作废不授权本轮出题，出题时机只认 controls.emitCheckpoint。
    const voidedPendingCheckpoint = teachingOutput.control?.voidCheckpoint === true && !submittedCheckpoint && !!pendingBeforeTurn;
    if (voidedPendingCheckpoint && pendingBeforeTurn) {
      applyVoidPendingCheckpoint(teachingState, pendingBeforeTurn, session.id);
    }
    // #50：答错重答时若模型给出了新题面，替换 pendingCheckpoint 的内容（保留 cpId，
    // 因此重答上限仍按同一检查点累计），而不是把旧题原样再发一遍。
    // 作废回合不做这种「就地换题面」：那道题已被撤销，绝不能让旧 cpId 带着新题面复活
    //（否则 voided 留痕与一道复活的旧题同时存在）。模型若同时给了新题面，本轮也不落库——
    // 出题闸的待答票（pending 仍在）会拦下它；新题留到后续满足出题时机的回合。
    // 阶段协议下一题一 id：答错不再「就地换题面、保留 cpId」——那会让同一 id 先后挂着不同题面与不同答案键，
    // 账本把新题的首答记成重答，独立证据永久丢失（实录 caseA）。补测由阶段机在下一个检查阶段安排。
    if (!phaseView && !voidedPendingCheckpoint && pendingBeforeTurn && checkpointCandidate?.question) {
      const changedQuestion = normalizeForKeywordMatch(pendingBeforeTurn.question) !== normalizeForKeywordMatch(checkpointCandidate.question);
      if (changedQuestion && !isDuplicateCheckpointQuestion(previousTeachingState.checkpointHistory, checkpointCandidate)) {
        const replacementCheckpoint = normalizeCheckpointWithTelemetry({
          ...pendingBeforeTurn,
          question: checkpointCandidate.question,
          ...(checkpointCandidate.options ? { options: checkpointCandidate.options } : {}),
          ...(checkpointCandidate.correctOptionIds ? { correctOptionIds: checkpointCandidate.correctOptionIds } : {}),
          ...(checkpointCandidate.expectedKeywords ? { expectedKeywords: checkpointCandidate.expectedKeywords } : {}),
          ...(checkpointCandidate.hint ? { hint: checkpointCandidate.hint } : {}),
          // 复述问标记随换题面重算（修复批 4）：就地换题面后旧标记可能失真——按新题面/新答案键
          // 重算；新题已非复述时剥掉旧标记，保证历史行里「上一问复述」读数可复算。
          ...(candidateRecallOnLabeled.recall ? { answerAlreadyGiven: true as const } : {}),
        }, pendingBeforeTurn.type);
        if (!candidateRecallOnLabeled.recall) {
          delete (replacementCheckpoint as { answerAlreadyGiven?: unknown }).answerAlreadyGiven;
        }
        teachingState.pendingCheckpoint = replacementCheckpoint;
        // 重出题同样要保证新题面在可见回复里（否则学员下一轮答的是一道历史里没有的题）
        applyCheckpointQuestionVisibility(checkpointCandidate.question);
      }
    }
    // 同题复问抑制（TONIGHT-BROAD-2026-10-07 宽域 C 轨缺陷②）：候选题面与本会话**已出过**的题面
    // 归一后同文（学生已答过/跳过这道题）→ 本回合抑制该检查点，只打遥测；课堂照常继续、绝不阻塞。
    // 与「答错保留、答对消费」既有语义兼容：只少问第二遍同题，pendingCheckpoint 消费/重答链路不动。
    const checkpointEmissionEligible = !submittedCheckpoint
      && !completionReady
      && !endIntent.isEndIntent
      && !!checkpointCandidate
      // 出题时机**只有一个权威**：编排层的 controls.emitCheckpoint（由 shouldEmitCheckpoint 按
      // 单焦点收口条件算出，teaching-turn-shared.ts 注入本轮模型输入）。为 false 时本轮**任何**
      // checkpoint 都不落库——引擎不再自带节奏旁路，作废回合也不例外。
      && turnInput.controls?.emitCheckpoint === true
      // 待答票：本轮若已有待答检查点（作废被撤销前它就在），不得再落新题。
      && !previousTeachingState.pendingCheckpoint;
    const duplicateCheckpointQuestion = checkpointEmissionEligible
      && isDuplicateCheckpointQuestion(previousTeachingState.checkpointHistory, checkpointCandidate);
    if (duplicateCheckpointQuestion) {
      const duplicatedQuestion = String(checkpointCandidate?.question ?? '');
      logger.info('[AITeaching] 检查点题面与本会话已出过的题面重复（归一后同文），本回合抑制该检查点', {
        sessionId: session.id,
        question: duplicatedQuestion.slice(0, 80),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-checkpoint',
        faultCategory: 'CHECKPOINT_SUPPRESSED',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['checkpoint.question'],
        mitigationApplied: 'suppress-duplicate-checkpoint',
        rootCauseMessage: `duplicate checkpoint question (normalized) vs session checkpointHistory: ${duplicatedQuestion.slice(0, 200)}`,
      });
    }
    // 复述问门槛（修复批 4）：「上一问是对已贴标签材料的复述确认」且「本问又复述已给答案」
    // → 连续复述，本回合抑制出题。单次复述仍放行（提示词 rule 243 已定迁移为默认形态，
    // 代码只断连击）。抑制只跳过落库，不写 lastCheckpointConcept、不改回复：焦点下回合
    // 可重试换迁移新情形，自愈不阻塞。
    const previousCheckpointWasRecall = (() => {
      const historyRows = Array.isArray(previousTeachingState.checkpointHistory)
        ? previousTeachingState.checkpointHistory
        : [];
      const lastAnsweredRow = [...historyRows].reverse().find((row) => (row as { voided?: unknown })?.voided !== true);
      return lastAnsweredRow?.answerAlreadyGiven === true;
    })();
    const recallRepeatSuppressed = checkpointEmissionEligible
      && !duplicateCheckpointQuestion
      && previousCheckpointWasRecall
      && candidateRecallOnLabeled.recall;
    if (recallRepeatSuppressed) {
      logger.info('[AITeaching] 连续复述问拦截：上一问已是对已贴标签材料的复述确认，本问答案键又在教师内容里逐字出现，本回合抑制出题', {
        sessionId: session.id,
        matched: (candidateRecallOnLabeled.matched ?? '').slice(0, 80),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-checkpoint',
        faultCategory: 'CHECKPOINT_SUPPRESSED',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['checkpoint.question'],
        mitigationApplied: 'suppress-consecutive-recall-checkpoint',
        rootCauseMessage: `consecutive recall checkpoint: answer key already stated verbatim by teacher (matched: ${(candidateRecallOnLabeled.matched ?? '').slice(0, 120)})`,
      });
    }
    let checkpointEmittedThisTurn = false;
    if (checkpointEmissionEligible && !duplicateCheckpointQuestion && !recallRepeatSuppressed) {
      // 课堂阶段协议：题目考核的知识点由阶段机点名（契约缺口按顺序轮转）。模型声明的考点不在缺口
      // 集合里（或没声明）时以阶段机为准——此前不校验，模型一直围绕当前焦点出题，缺口 KC 永远悬空。
      if (phaseView?.targetKc) {
        const declaredConcept = String(checkpointCandidate.conceptName ?? '').trim();
        const declaredIsGap = phaseView.gapKcs
          .some((name: string) => normalizeForKeywordMatch(name) === normalizeForKeywordMatch(declaredConcept));
        if (!declaredIsGap) checkpointCandidate.conceptName = phaseView.targetKc;
      }
      checkpointEmittedThisTurn = true;
      const checkpointTitle = checkpointCandidate.question.length > 20
        ? `${checkpointCandidate.question.slice(0, 20)}…`
        : checkpointCandidate.question;
      // 概念归属（F1 修复轮 a，R1 H2：全库 0/5955 无归属）：普通检查点带上当前教学点的知识身份——
      // 模型输出无键，用当前点名字的确定性派生键并标注 source='derived'。锚题探针不带：
      // 其归属由 anchorConceptKey 承载，且纪律 2 禁止锚题结果改写掌握，不得经本通道进聚合。
      // 兜底（EPOCH2 发现 #2 收尾）：模型漏报 currentPoint 时用看板首个点名近似——
      // 此前直接 null，产生无归属检查点（证据无键、无法参与概念聚合）。
      // 2026-11-11 第二刀补第三层兜底：本轮 output.knowledge 为空但会话最近一条教学消息带
      // knowledgePoint/knowledgePoints 时，沿用该点名。课堂实证（合同案例）出现 pending 无归属
      // → checkpointHistory 无 conceptName → 单焦点守门员匹配不到，同一焦点可反复出题。
      const latestSessionPointName = (() => {
        for (let i = updatedMessages.length - 1; i >= 0; i -= 1) {
          const message = updatedMessages[i] as { knowledgePoint?: unknown; knowledgePoints?: unknown };
          const direct = typeof message?.knowledgePoint === 'string' ? message.knowledgePoint.trim() : '';
          if (direct) return direct;
          const points = Array.isArray(message?.knowledgePoints) ? message.knowledgePoints as Array<{ name?: unknown }> : [];
          const lastName = points.map((point) => (typeof point?.name === 'string' ? point.name.trim() : '')).filter(Boolean).pop();
          if (lastName) return lastName;
        }
        return '';
      })();
      const checkpointConcept = anchorTarget
        ? null
        // 模型显式声明的考点优先（2026-11-19）：契约缺口轮会点名核心 KC，声明值让证据落对账，
        // 不再一律按「当前教学点」近似（真课实证：契约外的点拿走检查点归属，核心 KC 永远缺证据）。
        : resolveCheckpointConceptAttribution(effectiveTeachingOutput.control?.checkpoint?.conceptName)
          ?? resolveCheckpointConceptAttribution(effectiveTeachingOutput.knowledge.currentPoint)
          ?? resolveCheckpointConceptAttribution(effectiveTeachingOutput.knowledge.points[0]?.name)
          // 2026-11-11 第二刀补第二层：本轮 output.knowledge 为空但合并后的看板有当前焦点时，
          // 用看板最后一个点（追加顺序=当前焦点）。真机两例（盘库/心理）首题无归属即是此因。
          ?? resolveCheckpointConceptAttribution(
            Array.isArray(mergedKnowledge) && mergedKnowledge.length
              ? mergedKnowledge[mergedKnowledge.length - 1]?.name
              : ''
          )
          ?? resolveCheckpointConceptAttribution(latestSessionPointName);
      teachingState.pendingCheckpoint = normalizeCheckpointWithTelemetry({
        id: `cp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        type: checkpointCandidate.type,
        title: checkpointTitle,
        question: checkpointCandidate.question,
        ...(checkpointCandidate.options ? { options: checkpointCandidate.options } : {}),
        allowSkip: true,
        ...(checkpointCandidate.hint ? { contextHint: checkpointCandidate.hint } : {}),
        // 答案键（服务端保存，客户端投影会剥离）：用于代码裁决，保证"对错"不来自模型自评
        ...(checkpointCandidate.correctOptionIds?.length ? { correctOptionIds: checkpointCandidate.correctOptionIds } : {}),
        ...(checkpointCandidate.expectedKeywords?.length ? { expectedKeywords: checkpointCandidate.expectedKeywords } : {}),
        // 概念归属（F1-a）：失败证据据此挂到概念，掌握聚合与误解路由才有可用键
        ...(checkpointConcept
          ? {
              conceptName: checkpointConcept.conceptName,
              conceptKey: checkpointConcept.conceptKey,
              conceptSource: checkpointConcept.conceptSource,
            }
          : {}),
        // 锚题标记（Q13/B4 独立证伪；Q8 延迟保持率复测）：本轮由代码选定锚题目标时打标，
        // 随 inheritTeachingState 跨回合继承；不含答案键，因此 stripCheckpointAnswerKeys 会原样保留
        ...(anchorTarget
          ? {
              purpose: 'anchor' as const,
              anchorConceptKey: anchorTarget.conceptKey,
              anchorExpectedBelief: anchorTarget.expected,
              anchorKind: anchorTarget.kind ?? 'independent',
              ...(anchorTarget.kind === 'delayed' && Number.isFinite(anchorTarget.intervalDays)
                ? { anchorIntervalDays: anchorTarget.intervalDays as number }
                : {}),
            }
          : {}),
        // 复述问标记（修复批 4）：本问答案键已在教师内容里逐字出现 → 留档 true，
        // 提交后随 history 行成为下一题出题门槛的「上一问是否复述型」输入。锚题轮恒不打。
        ...(candidateRecallOnLabeled.recall ? { answerAlreadyGiven: true as const } : {}),
      }, checkpointCandidate.type);
      teachingState.lastCheckpointTurn = updatedMessages.length;
      // 单焦点守门员的发射层记忆：历史行可能无归属（旧 pending 或模型漏报 currentPoint），
      // 记住本次发射的焦点名，下一轮即使 history 匹配不到也能拦住同焦点第二题。
      if (checkpointConcept?.conceptName) teachingState.lastCheckpointConcept = checkpointConcept.conceptName;
      // 题面可见性（外部审计 P0-4）：检查点题面只存在 pendingCheckpoint，不写进教师回复，
      // 于是学习者历史/课程逐字稿里出现「学生回答了一道从未出现过的题」。这里把题面
      // 补进本轮可见回复（已包含则不重复），保证学员、模拟器、导出逐字稿看到同一道题。
      applyCheckpointQuestionVisibility(checkpointCandidate.question);
    }

    let checkpointResolution: { passed: boolean; understanding: number | null; judgedBy: 'code' | 'model-rubric' | 'model-reference' } | undefined;
    if (submittedCheckpoint) {
      const rawUnderstanding = teachingOutput.analysis?.understanding;
      // 无读数记 null，不记 0（2026-11-01）：`Number(null ?? 0)` 会把「不可观测」写成「理解度 0」，
      // 与 checkpoint-shared 的出题节奏/伴学触发是同一处语义混淆。
      const understanding = resolveUnderstandingReading(rawUnderstanding);
      const currentPoint = effectiveTeachingOutput.knowledge.currentPoint?.trim().toLowerCase();
      const modelDerivedPassed = completionReady || !!currentPoint && mergedKnowledge.some(
        (point: { name: string; status: string }) => point.name.trim().toLowerCase() === currentPoint && point.status === 'mastered'
      );
      // 独立传感器优先（2026-09-17；2026-11-08 分级判分）：有答案键就按裁决通道——code（答案键
      // 确定性/词面全命中）或 model-rubric（简答词面未全命中后的模型语义复核）——否则退回模型
      // 派生并如实标注来源
      const codeJudgement = options.checkpointJudgement ?? null;
      const judgedBy: 'code' | 'model-rubric' | 'model-reference' = codeJudgement
        ? codeJudgement.judgedBy
        : 'model-reference';
      const passed = codeJudgement ? codeJudgement.passed : modelDerivedPassed;
      const checkpointHistory = Array.isArray(teachingState.checkpointHistory)
        ? [...teachingState.checkpointHistory]
        : [];
      // 与当轮契约复用作答次数、归属和复述标记；次数同时驱动重答上限。
      const sameCheckpointAttempts = checkpointAttempt!.attempts;
      checkpointHistory.push({
        ...checkpointAttempt!,
        // title/type 一并留档（2026-09-17）：此前只记 id/passed，读侧无法知道"没通过的是什么题"
        title: submittedCheckpoint.title,
        type: submittedCheckpoint.type,
        // 同题复问抑制所需（TONIGHT-BROAD-2026-10-07）：落完整题面供归一比对；
        // 历史旧行可能只有 ≤20 字 title，判重时 isDuplicateCheckpointQuestion 回退读 title。
        question: submittedCheckpoint.question,
        // 选项/答案键/学员选择一并留档（2026-10-29 导出补齐）：
        // 此前历史行只留题干，课后报告无法还原 A/B/C/D 与学员选了哪一项。
        // 答案键仍属服务端数据，读侧由 stripCheckpointAnswerKeys 统一剥离，不下发客户端。
        ...(submittedCheckpoint.options?.length
          ? { options: submittedCheckpoint.options.map((option: { id: string; text: string }) => ({ id: option.id, text: option.text })) }
          : {}),
        ...(submittedCheckpoint.correctOptionIds?.length
          ? { correctOptionIds: submittedCheckpoint.correctOptionIds.map(String) }
          : {}),
        ...(options.checkpointSubmission?.selectedOptionIds?.length
          ? { selectedOptionIds: options.checkpointSubmission.selectedOptionIds.map(String) }
          : {}),
        passed,
        judgedBy,
        understanding,
      });

      // #96 阈值拟合前置：在判分前解析系统对「该概念已掌握」的预测（ktEstimate 优先，
      // 回落到本回合知识看板），随证据落库；无预测时 null，不猜。
      const prediction = resolveCheckpointPrediction({
        conceptName: submittedCheckpoint.conceptName,
        conceptKey: submittedCheckpoint.conceptKey,
        knowledgePoints: mergedKnowledge,
        ktConceptMastery: teachingOutput.analysis?.ktEstimate?.conceptMastery,
        understanding: Number.isFinite(Number(rawUnderstanding)) ? Number(rawUnderstanding) : null,
      });

      // 检查点结果留痕（learner_evidence）：独立传感器的原始观测，供 §7 P1-1 的成功率带与控制律消费。
      // #173-1①：入队，提交成功后写（此前在提交前 void 写，回滚会留孤儿证据）。
      deferredEvidence.push({
        kind: `checkpoint:result:${submittedCheckpoint.id}`,
        write: () => recordCheckpointResultEvidence(session, submittedCheckpoint, {
          passed,
          judgedBy,
          detail: codeJudgement?.detail ?? null,
          submission: { selectedOptionIds: options.checkpointSubmission?.selectedOptionIds },
          prediction,
        }),
      });

      // 独立锚题探针（Q13/B4）：仅对带 purpose='anchor' 的检查点、且**代码裁决**（纪律 1）时
      // 另写一行 anchor:result 作为"待复核"信号；只标记、不改写掌握/难度/BKT（纪律 2）。
      if (submittedCheckpoint.purpose === 'anchor' && judgedBy === 'code') {
        deferredEvidence.push({
          kind: `anchor:result:${submittedCheckpoint.id}`,
          write: () => recordAnchorProbeResult(session, submittedCheckpoint, passed),
        });
      }

      // 仅答对时消费检查点；答错保留 pendingCheckpoint（同一 cpId 可重答，
      // 前端答错反馈后再次提交不会落入「理解检查不存在或已处理」）。
      // 重答上限（2026-10-03 完结课堂裸审计 P1）：同一 cpId 累计答错达到 CHECKPOINT_MAX_ATTEMPTS
      // 即强制消费——否则同一道题被逐轮原样重发（实测最极端 36 次/节），课堂在同一个确认点上
      // 空转直到 LEARN_AUTO_TURN_CAP 才停。到顶后清掉 pendingCheckpoint，老师可换表征出新题/推进。
      //
      // 2026-12-07 真人测试：没有答案键的简答题（judgedBy='model-reference'）判分只是「模型自评
      // 掌握度」，不是客观对错。这类题一次作答后即消费：否则老师已认可学生答对，卡片却一直挂着，
      // 最后被收束门禁当作「答错未改」拦住完成任务（PBL 实测死路）。证据照常留档，但不计独立证据
      // （lesson-contract 对 model-reference 的独立证据判定不变）。
      const hasObjectiveVerdict = judgedBy !== 'model-reference';
      const { consume: consumeCheckpoint, exhausted: attemptsExhausted } =
        resolveCheckpointConsumption(passed, sameCheckpointAttempts);
      if (consumeCheckpoint || !hasObjectiveVerdict) {
        delete teachingState.pendingCheckpoint;
        const nextSessionArtifacts = { ...parseSessionArtifacts(teachingState) };
        delete nextSessionArtifacts.pendingCheckpoint;
        teachingState.sessionArtifacts = nextSessionArtifacts;
      }
      if (!consumeCheckpoint && hasObjectiveVerdict) {
        // 表征切换指令（2026-10-10 逐字稿评审）：答错保留待重答时，向下一轮模型可见的最近课堂
        // 事件（teaching-turn-shared recentEvents 取尾 5 条）注入换表征指令——原样重发同一道
        // 选择题是评审实测的复读形态（同一题干连出 8 轮才换问法）。
        // 无答案键（model-reference）的题已在上方消费，不再进入重答循环。
        const retryEventHistory = Array.isArray(teachingState.classroomEventHistory)
          ? [...teachingState.classroomEventHistory]
          : [];
        retryEventHistory.push(buildClassroomEvent('checkpoint-retry', '理解检查作答未通过，保留待重答', {
          checkpointId: submittedCheckpoint.id,
          attempts: sameCheckpointAttempts,
          instruction: '学员这次理解检查答错了：下一轮先用一两句话点拨关键区分，再换一种提问形式重问（填空、口述推理、排序、情境应用均可），不要原样重复同一道选择题。',
        }));
        teachingState.classroomEventHistory = retryEventHistory.slice(-40);
      }
      if (attemptsExhausted) {
        logger.info('[teaching-turn] 检查点重答到顶，强制消费 pendingCheckpoint（打破同一题循环）', {
          sessionId,
          checkpointId: submittedCheckpoint.id,
          attempts: sameCheckpointAttempts,
        });
        // H1 失败留痕：到顶强消是「未解决收场」的终局标记——每笔答错已有 checkpoint:result，
        // 此前终局只写日志、测量层不可见（实测重答上限可被绕过 27 次）。只留痕、不改写。
        // #173-1①：同样延后到提交成功后写。
        deferredEvidence.push({
          kind: `checkpoint:attempt:${submittedCheckpoint.id}`,
          write: () => recordCheckpointAttemptEvidence(session, submittedCheckpoint, {
            outcome: 'attempts_exhausted',
            attempts: sameCheckpointAttempts,
          }),
        });
      }
      teachingState.checkpointHistory = checkpointHistory.slice(-20);
      checkpointResolution = { passed, understanding, judgedBy };
      // 独立传感器通过即回写看板（2026-12-04；2026-12-26 对齐独立证据口径）：
      // 仅首答独立通过（attempts<=1 且非复述、非 model-reference）才晋升 mastered/100；
      // 重答/复述通过封顶 learning/79，避免与 lessonReport.met=false 分叉。
      if (passed && submittedCheckpoint.conceptName) {
        const normalizedConcept = submittedCheckpoint.conceptName.trim().toLowerCase();
        const hasIndependentEvidence = Array.isArray(contractEvaluation?.independentKcs)
          && contractEvaluation.independentKcs.some((kc) => String(kc || '').trim().toLowerCase() === normalizedConcept);
        const promoted = promoteCheckpointMastery(mergedKnowledge, submittedCheckpoint.conceptName, judgedBy, {
          attempts: sameCheckpointAttempts,
          answerAlreadyGiven: submittedCheckpoint.answerAlreadyGiven === true,
          hasIndependentEvidence,
        });
        mergedKnowledge.splice(0, mergedKnowledge.length, ...promoted);
      }
    }

    // 课堂阶段协议：记下本轮结果（本段讲完了吗 / 出题了吗 / 这次作答过了吗 / 题被质疑作废了吗），
    // 下一回合开始时据此推进阶段。存量课堂（协议未激活）不写这个键，行为不变。
    if (phaseView) {
      // 轮转记账按**实际出的题**算（2026-11-26 工程外审）：此前记的是阶段机计划点名的 targetKc，
      // 模型若围绕另一个缺口出题（A3 第 6 回合：计划「识别柠檬酸循环场所」，实际考「识别氧化磷酸化场所」），
      // 计划点名的缺口会被误记为已考，整节课再也不考它。改成记落库题目的 conceptName。
      const emittedConcept = checkpointEmittedThisTurn
        ? String(teachingState.pendingCheckpoint?.conceptName ?? '').trim()
        : '';
      // 2026-12-19 证据缺口收束：按“独立证据数是否增长”记连续无进展轮次；
      // dialogue profile 连续 EVIDENCE_GAP_CLOSE_TURNS 轮无新独立证据时，下一回合由
      // resolveLessonPhaseTurn 转入 close（到 close 上限后走普通完成确认/待验证收口，
      // 不伪造 lessonReport.met，也不把证据当硬完成闸门）。
      const previousReport = previousLessonReport as { independentKcs?: unknown } | null | undefined;
      const previousIndependentCount = Array.isArray(previousReport?.independentKcs) ? previousReport.independentKcs.length : 0;
      const currentIndependentCount = Array.isArray(contractEvaluation?.independentKcs) ? contractEvaluation.independentKcs.length : 0;
      const previousGapTurns = Math.max(0, Number(phaseView.state.evidenceGapTurns) || 0);
      const evidenceGapTurns = currentIndependentCount > previousIndependentCount ? 0 : previousGapTurns + 1;
      teachingState.lessonPhase = {
        ...settleLessonPhase(phaseView.state, {
          segmentDone: teachingOutput.control?.segmentDone === true && phaseView.state.phase === 'build',
          checkpointEmitted: checkpointEmittedThisTurn && !!teachingState.pendingCheckpoint,
          isSubmission: !!submittedCheckpoint,
          // P1-6：用本回合**实际**裁决（code/model-rubric 的 checkpointJudgement，或无答案键时
          // 的 modelDerivedPassed）——与 checkpointHistory.passed 同源，而不是只看客观裁决对象。
          verdictPassed: submittedCheckpoint ? checkpointResolution?.passed === true : null,
          checkpointVoided: voidedPendingCheckpoint === true,
          targetKc: emittedConcept || phaseView.targetKc,
        }),
        // 缺口是派生值，但只随回合响应下发会导致刷新后「待验证」消失；随手落一份。
        // 必须用**判分后**的 contractEvaluation 重算：提交小测的这一回合，phaseView 是在
        // 判分写入证据之前算的，照抄会把刚答对的点继续挂在「待自测」上（2026-12-12 实测）。
        gapKcs: lessonContract
          ? gapKcsFromEvaluation(lessonContract, contractEvaluation)
          : phaseView.gapKcs,
        evidenceGapTurns,
      };
    }
  Object.assign(ctx, { checkpointEmittedThisTurn, checkpointResolution, voidedPendingCheckpoint, pendingBeforeTurn, checkpointCandidate });
}
