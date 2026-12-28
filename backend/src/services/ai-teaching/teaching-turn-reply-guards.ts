/**
 * 教学回合回复守卫（stage: 'teaching', phase: 'afterModel'）。
 *
 * 模型产出回复后、落库前的确定性质量闸，统一接入 `core/lifecycle-hooks.ts`：
 * - 观察组（role: 'observe', priority 10–60）：算式复算、裸选择题、板面指认/位置/无板指板、已答不推进；
 *   只打日志与降级遥测，框架层禁止改写回复，绝不触发整轮重调（2026-12-06 语料回放口径）。
 * - 改写组（role: 'rewrite', priority 110–160）：板书行列指称修正、可信检查点判错剥肯定语、
 *   判对否定纠偏、首句补裁决、判错答案指认剥离/兜底、课末终检答案冲突兜底。
 */
import { logger } from '../../utils/logger';
import {
  runTransformHooks,
  type AsyncTransformHook,
  type HookTraceRecord,
} from '../../core/lifecycle-hooks';
import type { TeachingTurnOutput } from '../../skills/teaching-turn';
import { recordDegradation } from '../../skills/degradation-telemetry';
import type { ProcessStudentMessageOptions } from './AITeachingCoordinator';
import type { TeachingSessionRecord, TeachingSessionMessage } from './TeachingSessionRepository';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import { findArithmeticMismatches } from './teaching-arithmetic-guard';
import { findUnfurnishedChoiceQuestion, isCheckpointVerdictTrustedForReplyGate, type TeachingCheckpoint } from './teaching-checkpoint';
import { parseSessionArtifacts } from './checkpoint-shared';
import { mainAssistantMessages } from './teaching-main-transcript';
import { collectSpecTextFragments, findUnmatchedBoardReferences, findDanglingBoardPositionReferences, referencesBoardWithoutBoardAvailable } from './board-intent';
import type { BoardState } from './board-state';
import { fixBoardAxisDeixis } from './board-lesson';
import { findPreviousAssistantReply } from './teaching-repetition-guard';
import { findRepeatedQuestionAfterAnswer } from './question-loop-guard';
import { buildGroundedFailedCheckpointReply, ensureVerdictOpening, repairContradictedAnswerClaims, repairContradictedPassedVerdict, stripAffirmationsOnFailedVerdict, stripUngroundedAnswerClaims } from './checkpoint-feedback-guard';

export interface TeachingReplyGuardParams {
  rawTeachingOutput: TeachingTurnOutput | null;
  session: TeachingSessionRecord;
  context: TeachingScenarioContext;
  board: BoardState | null;
  boardForTurn: BoardState | null;
  updatedMessages: TeachingSessionMessage[];
  message: string;
  submittedCheckpoint: TeachingCheckpoint | null;
  checkpointJudgement: ProcessStudentMessageOptions['checkpointJudgement'];
  /** 本轮是否已把 correctAnswer 交给模型（答对 / 重答次数用完）。缺省 false = 学员还能重答 */
  checkpointAnswerKeyShared?: boolean;
  exitTicketTurn: { graded: boolean };
  exitTicketVerdict: { passed: boolean; detail: string | null } | null;
  /** 本轮判分的课末终检题（已判分时给出）：核对模型解释里的答案指认是否与答案键一致 */
  exitTicketForVerdict?: { question?: string; options?: Array<{ id: string; text: string }>; correctOptionIds?: string[] } | null;
}

export interface TeachingReplyGuardHookContext {
  params: TeachingReplyGuardParams;
  prevAssistant: string | null;
  verdictTrusted: boolean;
  getBoardTextContext: () => {
    boardFaceText: string;
    priorTeacherText: string;
    priorBoardText: string | undefined;
  };
}

export type TeachingReplyGuardHook = AsyncTransformHook<TeachingReplyGuardHookContext, TeachingTurnOutput | null>;

function buildReplyGuardHookContext(params: TeachingReplyGuardParams): TeachingReplyGuardHookContext {
  const prevAssistant = findPreviousAssistantReply(params.updatedMessages);
  const verdictTrusted = isCheckpointVerdictTrustedForReplyGate(
    params.submittedCheckpoint,
    params.checkpointJudgement,
  );
  let cachedBoardText: {
    boardFaceText: string;
    priorTeacherText: string;
    priorBoardText: string | undefined;
  } | null = null;

  return {
    params,
    prevAssistant,
    verdictTrusted,
    getBoardTextContext: () => {
      if (cachedBoardText) return cachedBoardText;
      const boardFaceText = params.board
        ? collectSpecTextFragments(
            params.board.figure?.maskedSpec ?? params.board.figure?.fullSpec ?? null,
            0,
            { matrixCells: true },
          ).join(' ')
        : '';
      const priorTeacherText = mainAssistantMessages(params.updatedMessages)
        .map((m) => String((m as { content?: unknown }).content ?? ''))
        .join('\n');
      const priorBoardText = (parseSessionArtifacts(params.session.teachingState).boardHistory as
        | Array<{ spec: Record<string, unknown> }>
        | undefined)
        ?.map((h) => collectSpecTextFragments(h?.spec ?? null).join(' '))
        .join(' ');
      cachedBoardText = { boardFaceText, priorTeacherText, priorBoardText };
      return cachedBoardText;
    },
  };
}

export const TEACHING_REPLY_GUARD_HOOKS: readonly TeachingReplyGuardHook[] = [
  // ======================== 观察组（role: 'observe'，只遥测不改写） ========================
  {
    id: 'teaching.reply.arithmetic-mismatch',
    stage: 'teaching',
    phase: 'afterModel',
    role: 'observe',
    priority: 10,
    failMode: 'open',
    run: ({ params }, output) => {
      const mismatches = findArithmeticMismatches(output?.reply);
      if (mismatches.length === 0) return { action: 'pass' };
      logger.warn('[AITeaching] 回复算式复算不匹配（flagged-only，不重调）', {
        userId: params.context.userId,
        taskId: params.context.taskId,
        mismatches: mismatches.map((m) => m.expr),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_ARITHMETIC_MISMATCH',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.arithmetic', `task:${params.context.taskId}`],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: mismatches.map((m) => m.expr).join('; '),
      });
      return { action: 'flag', reason: `mismatches=${mismatches.length}` };
    },
  },
  {
    id: 'teaching.reply.unfurnished-choice',
    stage: 'teaching',
    phase: 'afterModel',
    role: 'observe',
    priority: 20,
    failMode: 'open',
    run: ({ params }, output) => {
      const hasCheckpointOptions = Boolean(output?.control?.checkpoint?.options?.length);
      const bareChoice = findUnfurnishedChoiceQuestion(output?.reply, hasCheckpointOptions);
      if (!bareChoice) return { action: 'pass' };
      logger.warn('[AITeaching] 正文裸选择题（flagged-only，不重调）', {
        userId: params.context.userId,
        taskId: params.context.taskId,
        snippet: bareChoice.snippet,
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_QUESTION_UNFURNISHED',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.choiceQuestion', `task:${params.context.taskId}`],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: `bare choice question without options/material: ${bareChoice.snippet}`,
      });
      return { action: 'flag', reason: 'unfurnished-choice' };
    },
  },
  {
    id: 'teaching.reply.board-reference-mismatch',
    stage: 'teaching',
    phase: 'afterModel',
    role: 'observe',
    priority: 30,
    failMode: 'open',
    enabled: ({ params }) => Boolean(params.board),
    run: (ctx, output) => {
      const { params } = ctx;
      const { boardFaceText, priorTeacherText, priorBoardText } = ctx.getBoardTextContext();
      const boardRefMisses = findUnmatchedBoardReferences({
        reply: output?.reply,
        boardText: boardFaceText,
        priorTeacherText,
        priorBoardText,
      });
      if (boardRefMisses.misses.length === 0) return { action: 'pass' };
      logger.warn('[AITeaching] 板面指认与当前板面不符（flagged-only，不重调）', {
        userId: params.context.userId,
        taskId: params.context.taskId,
        misses: boardRefMisses.misses,
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_BOARD_REFERENCE_MISMATCH',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.boardReference', `task:${params.context.taskId}`],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: `board references not found on current board: ${boardRefMisses.misses.join(' | ').slice(0, 160)}`,
      });
      return { action: 'flag', reason: `misses=${boardRefMisses.misses.length}` };
    },
  },
  {
    id: 'teaching.reply.board-position-dangling',
    stage: 'teaching',
    phase: 'afterModel',
    role: 'observe',
    priority: 40,
    failMode: 'open',
    enabled: ({ params }) => Boolean(params.board),
    run: ({ params }, output) => {
      const positionSpec = params.board!.figure?.maskedSpec ?? params.board!.figure?.fullSpec ?? null;
      const positionMisses = findDanglingBoardPositionReferences({
        reply: output?.reply,
        spec: positionSpec,
      });
      if (positionMisses.misses.length === 0) return { action: 'pass' };
      logger.warn('[AITeaching] 板面位置指认越界/空槽承诺无空位（flagged-only，不重调）', {
        userId: params.context.userId,
        taskId: params.context.taskId,
        misses: positionMisses.misses,
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_BOARD_REFERENCE_MISMATCH',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.boardPositionRef', `task:${params.context.taskId}`],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: `dangling board position references: ${positionMisses.misses.join(' | ').slice(0, 160)}`,
      });
      return { action: 'flag', reason: `misses=${positionMisses.misses.length}` };
    },
  },
  {
    id: 'teaching.reply.absent-board-reference',
    stage: 'teaching',
    phase: 'afterModel',
    role: 'observe',
    priority: 50,
    failMode: 'open',
    enabled: ({ params }) => !params.board,
    run: ({ params }, output) => {
      const absentBoardRef = referencesBoardWithoutBoardAvailable(output?.reply);
      if (!absentBoardRef) return { action: 'pass' };
      logger.warn('[AITeaching] 本课无板面而回复指认板面（flagged-only，不重调）', {
        userId: params.context.userId,
        taskId: params.context.taskId,
        snippet: absentBoardRef.snippet,
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_BOARD_REFERENCE_MISMATCH',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.boardReference', `task:${params.context.taskId}`],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: `board referenced but no board exists: ${absentBoardRef.snippet}`,
      });
      return { action: 'flag', reason: 'absent-board-reference' };
    },
  },
  {
    id: 'teaching.reply.repeated-question',
    stage: 'teaching',
    phase: 'afterModel',
    role: 'observe',
    priority: 60,
    failMode: 'open',
    run: ({ params, prevAssistant }, output) => {
      const repeatedQuestion = findRepeatedQuestionAfterAnswer({
        priorTeacherReply: prevAssistant,
        learnerReply: params.message,
        currentReply: output?.reply,
      });
      if (!repeatedQuestion) return { action: 'pass' };
      logger.warn('[AITeaching] 学员已作答而教师原样重复同一问句（flagged-only，不重调）', {
        userId: params.context.userId,
        taskId: params.context.taskId,
        repeated: repeatedQuestion.repeated,
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_QUESTION_REPEATED',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.questionLoop', `task:${params.context.taskId}`],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: `question repeated after substantive learner answer: ${repeatedQuestion.repeated}`,
      });
      return { action: 'flag', reason: 'repeated-question' };
    },
  },

  // ======================== 改写组（role: 'rewrite'，确定性卫生与裁决对齐） ========================
  {
    id: 'teaching.reply.board-axis-deixis',
    stage: 'teaching',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 110,
    failMode: 'open',
    enabled: ({ params }, output) => Boolean(output?.reply && params.boardForTurn),
    run: ({ params }, output) => {
      const deixis = fixBoardAxisDeixis(output!.reply, params.boardForTurn!);
      if (deixis.fixed.length === 0) return { action: 'pass' };
      logger.info('[AITeaching] 板书指称修正：行列称谓与板上标签对不上，已按标签改回', {
        sessionId: params.session.id,
        fixes: deixis.fixed.slice(0, 4),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_OUTPUT_REWRITTEN',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.boardDeixis'],
        mitigationApplied: 'fix-board-axis-deixis-by-label',
        rootCauseMessage: deixis.fixed.slice(0, 4).join(' ｜ '),
      });
      return {
        action: 'rewrite',
        reason: `fixed=${deixis.fixed.length}`,
        value: { ...output!, reply: deixis.reply },
      };
    },
  },
  {
    id: 'teaching.reply.failed-checkpoint-affirmation',
    stage: 'teaching',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 120,
    failMode: 'open',
    enabled: ({ params, verdictTrusted }, output) =>
      Boolean(
        output?.reply
        && params.submittedCheckpoint
        && verdictTrusted
        && params.checkpointJudgement?.passed === false,
      ),
    run: ({ params }, output) => {
      const screened = stripAffirmationsOnFailedVerdict(output!.reply);
      if (screened.stripped.length === 0) return { action: 'pass' };
      logger.warn('[AITeaching] 检查点判错但回复含肯定语（反馈硬门）', {
        sessionId: params.session.id,
        checkpointId: params.submittedCheckpoint!.id,
        strippedCount: screened.stripped.length,
        applied: screened.applied,
        samples: screened.stripped.slice(0, 3),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_AFFIRMATION_MISMATCH',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.affirmation', `task:${params.context.taskId}`],
        mitigationApplied: screened.applied ? 'strip-affirmation-sentences' : 'flagged-only',
        rootCauseMessage: screened.stripped.slice(0, 3).join(' ｜ '),
      });
      if (!screened.applied) {
        return { action: 'flag', reason: 'strip-skipped-too-short' };
      }
      return {
        action: 'rewrite',
        reason: `stripped=${screened.stripped.length}`,
        value: { ...output!, reply: screened.reply },
      };
    },
  },
  {
    id: 'teaching.reply.passed-checkpoint-negation',
    stage: 'teaching',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 130,
    failMode: 'open',
    enabled: ({ params, verdictTrusted }, output) =>
      Boolean(
        output?.reply
        && params.submittedCheckpoint
        && verdictTrusted
        && params.checkpointJudgement?.passed === true,
      ),
    run: ({ params }, output) => {
      const repaired = repairContradictedPassedVerdict(output!.reply);
      if (repaired === output!.reply) return { action: 'pass' };
      logger.warn('[AITeaching] 检查点判对但回复否定作答（反馈硬门·对称）', {
        sessionId: params.session.id,
        checkpointId: params.submittedCheckpoint!.id,
        before: String(output!.reply).slice(0, 120),
        after: repaired.slice(0, 120),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_NEGATION_ON_PASSED_CHECKPOINT',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.verdict', `task:${params.context.taskId}`],
        mitigationApplied: 'replace-with-deterministic-confirmation',
        rootCauseMessage: String(output!.reply).slice(0, 200),
      });
      return {
        action: 'rewrite',
        reason: 'replace-with-deterministic-confirmation',
        value: { ...output!, reply: repaired },
      };
    },
  },
  {
    id: 'teaching.reply.verdict-opening-ensure',
    stage: 'teaching',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 140,
    failMode: 'open',
    enabled: ({ params, verdictTrusted }, output) => {
      const checkpointVerdictTurn = Boolean(params.submittedCheckpoint) && verdictTrusted;
      const exitVerdictTurn = params.exitTicketTurn.graded && Boolean(params.exitTicketVerdict);
      return Boolean(output?.reply && (checkpointVerdictTurn || exitVerdictTurn));
    },
    run: ({ params, verdictTrusted }, output) => {
      const checkpointVerdictTurn = Boolean(params.submittedCheckpoint) && verdictTrusted;
      const verdictPassed = checkpointVerdictTurn
        ? params.checkpointJudgement!.passed === true
        : params.exitTicketVerdict!.passed === true;
      const aligned = ensureVerdictOpening(output!.reply, verdictPassed);
      if (aligned === output!.reply) return { action: 'pass' };
      logger.info('[AITeaching] 反馈首句未给裁决，已补确定性裁决句', {
        sessionId: params.session.id,
        verdictPassed,
        before: String(output!.reply).slice(0, 80),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_OUTPUT_REWRITTEN',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.verdict', `task:${params.context.taskId}`],
        mitigationApplied: 'prepend-deterministic-verdict-opening',
        rootCauseMessage: `reply opened without a verdict on a code-judged turn (passed=${verdictPassed})`,
      });
      return {
        action: 'rewrite',
        reason: `prepend-verdict(passed=${verdictPassed})`,
        value: { ...output!, reply: aligned },
      };
    },
  },
  {
    id: 'teaching.reply.failed-checkpoint-answer-claim',
    stage: 'teaching',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 150,
    failMode: 'open',
    enabled: ({ params, verdictTrusted }, output) =>
      Boolean(
        output?.reply
        && params.submittedCheckpoint
        && verdictTrusted
        && params.checkpointJudgement?.passed === false,
      ),
    run: ({ params }, output) => {
      const submittedCheckpoint = params.submittedCheckpoint!;
      const claimGuard = params.checkpointAnswerKeyShared === true
        ? repairContradictedAnswerClaims(output!.reply, submittedCheckpoint, false)
        : stripUngroundedAnswerClaims(output!.reply, submittedCheckpoint, {
            passed: false,
            answerKeyShared: false,
          });
      if (claimGuard.stripped.length === 0) return { action: 'pass' };
      logger.warn('[AITeaching] 判错回合回复指认了「正确答案」', {
        sessionId: params.session.id,
        checkpointId: submittedCheckpoint.id,
        answerKeyShared: params.checkpointAnswerKeyShared === true,
        contradicted: claimGuard.contradicted,
        claimedOptionId: claimGuard.claimedOptionId,
        strippedCount: claimGuard.stripped.length,
        samples: claimGuard.stripped.slice(0, 3),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: claimGuard.contradicted ? 'MODEL_CONTRADICTED_ANSWER_CLAIM' : 'MODEL_ANSWER_LEAK',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.answerClaim', `task:${params.context.taskId}`],
        mitigationApplied: claimGuard.reply === buildGroundedFailedCheckpointReply(submittedCheckpoint)
          ? 'replace-with-grounded-failure-feedback'
          : 'strip-ungrounded-answer-claims',
        rootCauseMessage: claimGuard.stripped.slice(0, 3).join(' ｜ '),
      });
      return {
        action: 'rewrite',
        reason: claimGuard.contradicted ? 'contradicted-answer-claim' : 'ungrounded-answer-claim',
        value: { ...output!, reply: claimGuard.reply },
      };
    },
  },
  {
    id: 'teaching.reply.exit-ticket-answer-claim',
    stage: 'teaching',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 160,
    failMode: 'open',
    enabled: ({ params }, output) =>
      Boolean(
        output?.reply
        && params.exitTicketTurn.graded
        && params.exitTicketVerdict
        && params.exitTicketForVerdict,
      ),
    run: ({ params }, output) => {
      const exitRepair = repairContradictedAnswerClaims(
        output!.reply,
        params.exitTicketForVerdict!,
        params.exitTicketVerdict!.passed === true,
      );
      if (!exitRepair.applied) return { action: 'pass' };
      logger.warn('[AITeaching] 课末终检反馈与答案键冲突，已换成确定性失败反馈', {
        sessionId: params.session.id,
        claimedOptionId: exitRepair.claimedOptionId,
        samples: exitRepair.stripped.slice(0, 3),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_CONTRADICTED_ANSWER_CLAIM',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.exitTicketAnswerClaim', `task:${params.context.taskId}`],
        mitigationApplied: 'replace-with-grounded-failure-feedback',
        rootCauseMessage: exitRepair.stripped.slice(0, 3).join(' ｜ '),
      });
      return {
        action: 'rewrite',
        reason: 'exit-ticket-answer-claim-repaired',
        value: { ...output!, reply: exitRepair.reply },
      };
    },
  },
];

export async function runTeachingReplyGuardsWithTrace(
  params: TeachingReplyGuardParams,
  hooks: readonly TeachingReplyGuardHook[] = TEACHING_REPLY_GUARD_HOOKS,
): Promise<{ output: TeachingTurnOutput | null; traces: HookTraceRecord[] }> {
  const ctx = buildReplyGuardHookContext(params);
  const { value, traces } = await runTransformHooks(hooks, ctx, params.rawTeachingOutput, {
    onError: (hook, error) => {
      logger.warn('[AITeaching] 回复守卫 Hook 执行失败（按放行处理）', {
        hookId: hook.id,
        sessionId: params.session.id,
        taskId: params.context.taskId,
        error: error instanceof Error ? error.message : String(error),
      });
    },
  });
  return { output: value, traces };
}

export async function runTeachingReplyGuards(params: TeachingReplyGuardParams): Promise<TeachingTurnOutput | null> {
  const { output } = await runTeachingReplyGuardsWithTrace(params);
  return output;
}
