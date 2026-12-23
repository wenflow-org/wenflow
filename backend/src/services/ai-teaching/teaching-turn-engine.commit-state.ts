import { logger } from '../../utils/logger';
import { resolveEvidenceV2Assignment } from '../../core/evidence-v2';
import { enqueueTeachingMaterialSupplementJob } from '../jobs/handlers/teaching-material.jobs';
import { } from './KnowledgeStateService';
import {
  buildLessonReport,
  isOverloadRelaxedLessonPhase,
} from './lesson-contract';
import type { LessonPhaseTurnView } from './lesson-phase';
import { judgeWarmupRecallByDecisionModel } from './teaching-turn-decision.service';
import { parseSessionArtifacts } from './checkpoint-shared';
import { lastMainAssistantMessage } from './teaching-main-transcript';
import {
  type SupplementSlot,
} from './teaching-supplement.service';
import {
  inheritTeachingState,
} from './teaching-checkpoint';
import {
  markWarmupAsked,
  mergeWarmupOutcomes,
  pickWarmupRecoveryTarget,
  warmupRecallOutcome,
} from './teaching-warmup';
import {
  buildPathBackgroundContext,
  extractTeachingStateMetrics,
} from './teaching-classroom-flow';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import type { TeachingSessionMessage, TeachingSessionRecord } from './TeachingSessionRepository';
import type { TeachingTurnOutput } from '../../skills/teaching-turn';
import type {
  BranchDecision,
  ExitTicket,
  LessonContract,
  LessonContractEvaluation,
  LessonEvidence,
} from './lesson-contract';
import type { ClosureGateDecision } from './teaching-closure';
import type { EndIntentVerdict } from './student-intent';
import type { BoardState } from './board-state';
import type { TeachingTurnEvaluation } from './teaching-turn-evaluation';

import { normalizeTaskTypeForMetrics } from './AITeachingCoordinator';
import { learningStateService } from '../learning/learning-state.service';

interface RawTeachingOutputLike {
  control?: {
    warmupOutcomes?: unknown[];
    supplement?: { topic?: string | null; query?: string | null } | null;
  } | null;
}

interface CommitStateContext {
  sessionId: string;
  session: TeachingSessionRecord;
  message: string;
  context: TeachingScenarioContext;
  updatedMessages: TeachingSessionMessage[];
  previousTeachingState: Record<string, unknown>;
  /** 本轮阶段视图（resolveTurnPhaseView 的产出；过载降级标记随本轮 state 一起下发） */
  phaseView: LessonPhaseTurnView | null;
  sessionArtifacts: ReturnType<typeof parseSessionArtifacts>;
  lessonContract: LessonContract;
  exitTicketState: ExitTicket | null;
  exitTicketHistory: ExitTicket[];
  supplementPromotion: { slot: SupplementSlot | null };
  effectiveInitialKnowledgeState: unknown;
  studentLinkReadAttempted: boolean;
  turnRuntimeEnvelope: { businessState?: { phase?: string | null } | null } | null | undefined;
  rawTeachingOutput: RawTeachingOutputLike | null | undefined;
  supplementSyncSlot: SupplementSlot | null;
  evaluation: { dialogueEvidence: unknown };
  peerTriggered: boolean;
  effectiveLearnerMessage: string;
  peerRuntimeEnvelope: unknown;
  learnerStateContext: unknown;
  classroomContext: unknown;
  classroomEvents: unknown[];
  stageHistory: unknown;
  teachingControlContext: unknown;
  assistantMessage: TeachingSessionMessage;
  teachingOutput: TeachingTurnOutput;
  effectiveTeachingOutput: TeachingTurnOutput;
  board: BoardState | null;
  boardDesignFailures: unknown;
  completionReady: boolean;
  lastCorrectionNotes: unknown;
  contractEvaluation: LessonContractEvaluation;
  lessonEvidence: LessonEvidence[];
  branchDecision: BranchDecision;
  teachingTurns: number;
  envelopeCompletionSignal: boolean;
  completionAlignment: TeachingTurnEvaluation['completionAlignment'];
  lessonPhaseEnabled: boolean;
  rawPoints: TeachingTurnOutput['knowledge']['points'];
  warmupOutcomes: TeachingTurnEvaluation['warmupOutcomes'];
  pendingItems: number;
  completionTargets: unknown;
  endIntent: EndIntentVerdict;
  correctionNotesChanged: boolean;
  mergedCorrectionNotes: unknown;
  closureGate: ClosureGateDecision;
  closureRepeatStreak: number;
  forcedCompletionLoopBreak: boolean;
  masteryDegrade: TeachingTurnEvaluation['masteryDegrade'];
}

export async function prepareCommitState(ctx: Record<string, unknown>): Promise<void> {
  const typedCtx = ctx as unknown as CommitStateContext;
  const { sessionId, session, message, context, updatedMessages, previousTeachingState, phaseView, sessionArtifacts, lessonContract, exitTicketState, exitTicketHistory, supplementPromotion, effectiveInitialKnowledgeState, studentLinkReadAttempted, turnRuntimeEnvelope, rawTeachingOutput, supplementSyncSlot, evaluation, peerTriggered, effectiveLearnerMessage, peerRuntimeEnvelope, learnerStateContext, classroomContext, classroomEvents, stageHistory, teachingControlContext, assistantMessage, teachingOutput, effectiveTeachingOutput, board, boardDesignFailures, completionReady, lastCorrectionNotes, contractEvaluation, lessonEvidence, branchDecision, teachingTurns, envelopeCompletionSignal, completionAlignment, lessonPhaseEnabled, rawPoints, warmupOutcomes, pendingItems, completionTargets, endIntent, correctionNotesChanged, mergedCorrectionNotes, closureGate, closureRepeatStreak, forcedCompletionLoopBreak, masteryDegrade } = typedCtx;
  // 2026-12-16 契约联动：过载降级（本轮刚触发或前轮已落库）是系统主动放宽负荷的合法信号，
  // 报告 met 按放宽口径落库；否则 lessonReport.met=false 会继续让 finalize 契约门 409。
  const overloadDowngraded = isOverloadRelaxedLessonPhase(phaseView?.state)
    || isOverloadRelaxedLessonPhase(previousTeachingState.lessonPhase);
  const evidenceMode = resolveEvidenceV2Assignment({ userId: session.userId, pathId: session.learningPathId }).enabled
    ? 'v2' as const
    : undefined;
  const lessonReport = buildLessonReport({
    contract: lessonContract,
    evaluation: contractEvaluation,
    evidence: lessonEvidence,
    branchState: branchDecision.state,
    teachingTurns,
    exitTicket: exitTicketState,
    overloadDowngraded,
    ...(evidenceMode ? { evidenceMode } : {}),
  });

  const persistedMessages = [...updatedMessages, assistantMessage];
  const previousMetrics = extractTeachingStateMetrics(previousTeachingState)
    || learningStateService.coerceMetrics(context.learningState)
    || null;
  
  // 将扩展的 taskType 映射到基础的 4 种类型
  const normalizedTaskType = normalizeTaskTypeForMetrics(context.taskType);
  
  const currentState = learningStateService.calculateRuntimeState(previousMetrics, {
    difficulty: Math.max(1, Math.min(10, teachingOutput.analysis.levelScore + 2)),
    cognitiveLoad: Math.max(1, Math.min(10, (1 - (teachingOutput.analysis.understanding as number) + 0.3) * 8)),
    efficiency: teachingOutput.analysis.engagement,
    timeSpent: 1,
    expectedTime: 15,
    completionRate: 1,
    taskType: normalizedTaskType,
  });

  const persistedWarmupPlan =
    parseSessionArtifacts(session.teachingState).memoryWarmup || context.memoryWarmup;
  type WarmupOutcome = TeachingTurnEvaluation['warmupOutcomes'][number];
  let effectiveWarmupOutcomes: WarmupOutcome[] = warmupOutcomes;
  if (persistedWarmupPlan && warmupOutcomes.length === 0 && pendingItems > 0) {
    // P1-4②：必须用 updatedMessages（含本轮用户作答）找候选；session.messages 是上一回合快照，
    // 会错位一轮，拿下一轮无关回复去判上一轮的温故。
    const targetItem = pickWarmupRecoveryTarget(persistedWarmupPlan, updatedMessages);
    const learnerReplyText = String(effectiveLearnerMessage || message || '').trim();
    if (targetItem?.conceptKey && learnerReplyText) {
      const lastAssistant = lastMainAssistantMessage(updatedMessages);
      const recoveredRecall = await judgeWarmupRecallByDecisionModel({
        conceptName: String(targetItem.label || targetItem.conceptKey),
        teacherPrompt: String(lastAssistant?.content || ''),
        learnerReply: learnerReplyText,
      }).catch(() => null);
      // P1-4①：恢复结果必须与结构化通道同形（status/progress），不能把 recall 原样强转落库
      // ——否则 outcome.status=undefined，下一轮仍判待回捞、结课按 not-recalled→again 惩罚 FSRS。
      const recoveredOutcome = warmupRecallOutcome(recoveredRecall);
      if (recoveredOutcome) {
        effectiveWarmupOutcomes = [{ conceptKey: targetItem.conceptKey, ...recoveredOutcome }];
        logger.info('[AITeaching] 决策模型补回丢失的温故结果', {
          sessionId,
          conceptKey: targetItem.conceptKey,
          recall: recoveredRecall,
          status: recoveredOutcome.status,
          progress: recoveredOutcome.progress,
        });
      }
    }
  }

  const turnState: Record<string, unknown> = {
    ...currentState,
    analysis: effectiveTeachingOutput.analysis,
    strategies: effectiveTeachingOutput.pedagogy.strategies,
    completionCandidate: completionReady,
    peerTriggered,
    learnerStateContext,
    classroomContext,
    classroomEventHistory: classroomEvents.slice(-40),
    stageHistory,
    teachingControlContext,
    lastRuntimeEnvelope: turnRuntimeEnvelope,
    lastBusinessPhase: turnRuntimeEnvelope?.businessState?.phase || null,
    envelopeCompletionSignal: !!envelopeCompletionSignal,
    completionAlignment,
    lastPeerRuntimeEnvelope: peerRuntimeEnvelope,
    sessionArtifacts: {
      ...parseSessionArtifacts(session.teachingState),
      // 学生链接独立配额计数（2026-11-23）：按**抓取尝试**记账（失败也占额，防重试风暴），
      // 上限 STUDENT_LINK_MAX_PER_LESSON；不与 control.supplement 的每课 1 次混用
      ...(studentLinkReadAttempted
        ? { linkReadCount: Number(sessionArtifacts.linkReadCount || 0) + 1 }
        : {}),
      // 共享白板：任务级持久板书（跨轮保留；换任务时由上方 load 逻辑丢弃）
      board: board ?? null,
      // 阶段协议：板书没画出来时的已失败次数（画出来后恒为 0），用于点名/建构阶段的有限重试
      ...(lessonPhaseEnabled ? { boardDesignAttempts: boardDesignFailures } : {}),
      // 白板 revision 历史（2026-11-13 课堂评审 7/7 实证）：教师逐轮「板上左栏第 N 行」类指认
      // 需要能回放学习者当时看到的板面。此前只存最终 revision，评审/裁判在证据面无法定位被指
      // 对象（referee 误报 TEACHING_BOARD_UNVERIFIABLE、课堂评审误报 BOARD_DANGLING）。
      // 按 revision 变更追加快照（学习者可见面 maskedSpec），上限 40 版，只增证据不改行为。
      boardHistory: (() => {
        const prev = parseSessionArtifacts(session.teachingState).boardHistory as
          | Array<{ revision: number; at: string; kind: string; spec: Record<string, unknown> }>
          | undefined;
        const history = Array.isArray(prev) ? [...prev] : [];
        if (!board?.figure) return history;
        const last = history[history.length - 1];
        if (last && last.revision === board.revision) return history;
        history.push({
          revision: board.revision,
          at: new Date().toISOString(),
          kind: board.figure.kind,
          spec: board.figure.maskedSpec,
        });
        return history.slice(-40);
      })(),
      initialKnowledgeState: effectiveInitialKnowledgeState,
      // 课堂契约/支线/报告（2026-11-19）：契约稳定；支线预算与停车区逐回合更新；报告供前端实时展示。
      lessonContract,
      branchState: branchDecision.state,
      lessonReport,
      // 课末终检（2026-11-19）：当前题 + 历史（用于结课报告/复判追踪）
      exitTicket: exitTicketState,
      exitTicketHistory,
      // 认知对话建构语义证据（2026-12-14）：自然对话中的实质原话证据，跨回合持久化
      dialogueEvidence: evaluation.dialogueEvidence,
      // 课内温故：① 标记"模型真的问出来了"（含 review/pending——问过 ≠ 有结果）
      // ② 合并实测结果；计划其余部分原样保留（含负担预算与积压计数）
      ...(() => {
        if (!persistedWarmupPlan) return {};
        const asked = markWarmupAsked(persistedWarmupPlan, rawPoints, new Date().toISOString());
        const merged = effectiveWarmupOutcomes.length > 0
          ? mergeWarmupOutcomes(asked, effectiveWarmupOutcomes, new Date().toISOString())
          : asked;
        // 采样率可观测（2026-09-17）：结构化通道是温故结果的唯一可靠来源，
        // 因此"模型报了几条 / 代码落地几条 / 丢弃几条"必须留痕——否则丢样本只能靠事后猜。
        if (Array.isArray(rawTeachingOutput?.control?.warmupOutcomes) && rawTeachingOutput.control.warmupOutcomes.length > 0) {
          const reported = rawTeachingOutput.control.warmupOutcomes.length;
          const settled = (merged?.items || []).filter((item) => item?.outcome?.status).length;
          logger.info('[AITeaching] 温故结构化结果', {
            sessionId,
            reported,
            extracted: warmupOutcomes.length,
            settled,
            dropped: reported - warmupOutcomes.length,
            recalls: rawTeachingOutput.control.warmupOutcomes.map((entry) => (entry as { recall?: unknown } | null | undefined)?.recall ?? null),
          });
        } else if (pendingItems > 0 && effectiveWarmupOutcomes.length === 0) {
          // 有待回捞点却没报结构化结果 → 可能是"这轮刚问、学生还没答"（正常），也可能是真丢样本。
          // 只在**学生确有机会作答**时告警：该点此前已被问过（askedAt）且其后有学生发言。
          const askedEarlier = (persistedWarmupPlan.items || []).filter((item) => item?.askedAt && !item?.outcome?.status);
          const hadAnswerChance = askedEarlier.some((item) => (updatedMessages || []).some((message) => {
            if (message?.role !== 'user') return false;
            const at = Date.parse(String(message.timestamp || ''));
            return Number.isFinite(at) && at > Date.parse(String(item.askedAt));
          }));
          if (hadAnswerChance) {
            logger.warn('[AITeaching] 学生已作答但模型未报 control.warmupOutcomes（温故结果丢失）', {
              sessionId,
              pendingItems,
            });
          }
        }
        return merged ? { memoryWarmup: merged } : {};
      })(),
      // 冻结的收束目标集：只增一次，后续回合沿用（防止目标集随模型新增/改名膨胀）
      completionTargets,
      // 教师补充槽（批次 E）：① 同轮同步复调成功 → 直写 delivered 槽（2026-11-23），不再走
      // 后台采集；② 晋升结果落槽（delivered/expired）；③ 本轮新请求且同步未成（失败/超时/闭卷
      // 之外的回落）→ 既有异步链：写 requested + fire 后台采集入库。
      // 采集产物进资料库（持久）；槽位流转全部随回合同事务写，无中途并发写。
      ...(() => {
        const existing = sessionArtifacts.supplement as SupplementSlot | undefined;
        if (supplementSyncSlot) {
          // 同步复调已在本轮交付：二段输出若再带 supplement 请求也在此被拦（每 session ≤1 次）
          return { supplement: supplementSyncSlot };
        }
        if (supplementPromotion.slot && supplementPromotion.slot !== existing) {
          return { supplement: supplementPromotion.slot };
        }
        const request = effectiveTeachingOutput?.control?.supplement
          || rawTeachingOutput?.control?.supplement;
        if (request?.topic && !existing) {
          const slot: SupplementSlot = {
            status: 'requested',
            topic: request.topic,
            query: request.query || request.topic,
            requestedAt: new Date().toISOString(),
            requestedTurn: updatedMessages.length,
          };
          void enqueueTeachingMaterialSupplementJob({
            sessionId,
            userId: session.userId,
            topic: slot.topic,
            query: slot.query,
            requestedAt: slot.requestedAt,
          }).catch((error) => {
            // 入队失败同样 fail-open：槽位靠轮次超时过期，晋升退回标题匹配。
            logger.warn('[AITeaching] 补充材料后台任务入队失败（fail-open，槽位靠轮次超时过期）', {
              sessionId,
              topic: slot.topic,
              error: error instanceof Error ? error.message : String(error),
            });
          });
          logger.info('[AITeaching] 教师补充请求已受理', {
            sessionId,
            topic: slot.topic,
            turn: slot.requestedTurn,
          });
          return { supplement: slot };
        }
        return {};
      })(),
      pathBackgroundContext: sessionArtifacts.pathBackgroundContext || buildPathBackgroundContext(context),
      // 2026-12-13 前缀缓存冻结：首轮将稳定画像/洞察/预测按 taskId 冻结落库，
      // 同课后续轮次直接复用，消除 60s 快照刷新与检查点 evidence 变动引起的 system 前缀漂移。
      frozenTeachingPrefix: (() => {
        const existing = (sessionArtifacts as { frozenTeachingPrefix?: { taskId?: string } }).frozenTeachingPrefix;
        if (existing && String(existing.taskId || '') === String(session.taskId)) return existing;
        const proj = context.learnerProjection;
        if (!proj || typeof proj !== 'object') return existing ?? null;
        const { liveState: _live, taskDifficulty: _diff, ...learnerProjectionStable } = proj as unknown as Record<string, unknown>;
        return {
          taskId: String(session.taskId),
          learnerProjectionStable,
          learnerInsights: context.learnerInsights ?? null,
          learnerPrediction: context.learnerPrediction ?? null,
          materials: context.materials ?? null,
          activeTaskMaterialExcerpts: context.activeTaskMaterialExcerpts ?? null,
          lastLessonRecap: context.lastLessonRecap ?? null,
          priorLearningContext: context.priorLearningContext ?? null,
          temporalGap: context.temporalGap ?? null,
          taskKcs: context.taskKcs ?? [],
          verifiedFacts: context.verifiedFacts ?? [],
        };
      })(),
      endReason: endIntent.isEndIntent
        ? 'learner-requested-end'
        : completionReady
          ? 'completion-candidate'
          : parseSessionArtifacts(session.teachingState).endReason,
    },
    };
    // 继承上一回合顶层状态后再覆盖本回合字段：否则 pendingCheckpoint / lastCheckpointTurn /
    // checkpointHistory 会在每次重建时丢失（18 号报告 N2）。
    const teachingState: Record<string, unknown> = inheritTeachingState(previousTeachingState, turnState);
    // 纠正语境持久化（修复批 7）：teachingState 本体在此才构建，误解假设名单在此落
    if (correctionNotesChanged) {
      teachingState.lastCorrectionNotes = mergedCorrectionNotes;
    }

    // 收口闭合门禁计数：延迟发生时 +1（跨回合继承）。
    // 计数分两口：全会话累计（绝对上限）+ 同一题累计（同题重复上限）。换新题时重置同题计数，
    // 避免早期旧题耗尽预算后，后面新抛出的末问被直接收掉（外部审计 P0-2）。
    if (closureGate.defer) {
      const sameQuestion = !!closureGate.questionKey
        && closureGate.questionKey === String(previousTeachingState.completionDeferralQuestion || '');
      teachingState.completionDeferrals = (Number(previousTeachingState.completionDeferrals) || 0) + 1;
      teachingState.completionDeferralQuestion = closureGate.questionKey;
      teachingState.completionDeferralQuestionCount = sameQuestion
        ? (Number(previousTeachingState.completionDeferralQuestionCount) || 0) + 1
        : 1;
      if (closureGate.capGrace) teachingState.completionCapGraceUsed = true;
    }

    // 收尾循环打断：streak 跨回合继承；强制放行过的课，收束入口（evaluateSessionClosable）
    // 依 closureLoopBreakReleased 同步放行，避免「引擎放完成、confirm_task 409」的僵局。
    teachingState.closureRepeatStreak = closureRepeatStreak;
    if (forcedCompletionLoopBreak) teachingState.closureLoopBreakReleased = true;
    // P0-6(a)(b)：记录本回合引擎「为什么放行完成」——同题延迟到顶 2 次 / 全会话到顶 6 次 /
    // 收尾循环打断。收束入口 evaluateSessionClosable 按同一释放理由认账（不再各自硬编码门槛）。
    const completionGateRelease = forcedCompletionLoopBreak
      ? 'forced-loop-break'
      : (completionReady && closureGate.release ? closureGate.release : null);
    if (completionGateRelease) teachingState.completionGateRelease = completionGateRelease;
    else delete teachingState.completionGateRelease;
    // 结构化「本轮在等学员作答」声明（2026-12-07）：收束入口只认它 + pendingCheckpoint 这类
    // 结构化状态，不扫回复正文里的问号/祈使句（反问、寒暄会误触 409）。
    //
    // 2026-12-10：模型声明就是唯一裁决——代码不再用正文二次纠正它（旧实现「采纳了作答且正文
    // 没有新请求就清掉」本身又是一道关键词门）。模型侧的一致性由提示词硬约束承担：
    // 已采纳作答且不再索取新产出时必须置 false，仍在等作答时必须置 true。
    teachingState.awaitingLearnerResponse = teachingOutput.control?.awaitingLearnerResponse === true;

    // #48 P-22：掌握下降计数跨回合累加（本轮 0 次也保留上一轮计数，不清零）
    if (masteryDegrade.count > 0) {
      teachingState.masteryDegradeCount =
        (Number(previousTeachingState.masteryDegradeCount) || 0) + masteryDegrade.count;
      teachingState.lastMasteryDegrades = masteryDegrade.concepts.slice(0, 5);
    }
  Object.assign(ctx, { lessonReport, persistedMessages, currentState, teachingState, effectiveWarmupOutcomes });
}
