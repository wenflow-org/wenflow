/* eslint-disable @typescript-eslint/no-explicit-any -- 教学回合上下文/模型产出的动态形状，字段由上游契约与运行时校验兜底 */
/**
 * 教学回合回复守卫与修复重调（2026-11-27 从 teaching-turn-engine.ts 拆出）。
 *
 * 模型产出回复后、落库前的确定性质量闸：算式复算、裸选择题、
 * 板面/位置指认、已答不推进、行列指称、判分口径一致性与肯定语护栏。
 * 命中问题按既有纪律最多重调一次；复检仍不合格只打遥测放行，绝不阻塞课堂。
 * 纯文本进出：入参是本轮已生成的 TeachingTurnOutput，返回修好的新对象。
 *
 * 2026-12-06：每一道检测器都用留存语料回放了一遍（prompt_call_logs，10-09～12-05，27,357 条教学回合产出）。
 * 误报的共同代价是白花一轮重调（约 3.7 万 prompt token、+9～20 秒），修复指令还会让模型去「修」根本没坏的地方。
 * 算式复算 76 次命中 75 次误报（连加被截成末两项、把逗号后的下一个数吃进声称值）；裸选择题 147 次命中只有 1 次
 * 真盲答；已答不推进 20 次命中绝大多数是「换了对象再问同一句」；板面指认（保留日志 17 天）8 次里 7 次误报
 * （矩阵格内文本没被采集、指认词与引号之间隔着分句）——各检测器的收窄口径写在它自己的位置上。
 */
import { logger } from '../../utils/logger';
import type { TeachingTurnOutput } from '../../skills/teaching-turn';
import { recordDegradation } from '../../skills/degradation-telemetry';
import type { ProcessStudentMessageOptions } from './AITeachingCoordinator';
import type { TeachingSessionRecord, TeachingSessionMessage } from './TeachingSessionRepository';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import { findArithmeticMismatches } from './teaching-arithmetic-guard';
import { findUnfurnishedChoiceQuestion, isCheckpointVerdictTrustedForReplyGate, type TeachingCheckpoint } from './teaching-checkpoint';
import { parseSessionArtifacts } from './checkpoint-shared';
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

export async function runTeachingReplyGuards(params: TeachingReplyGuardParams): Promise<TeachingTurnOutput | null> {
  const {
    session, context, board, boardForTurn,
    updatedMessages, message, submittedCheckpoint, checkpointJudgement,
    exitTicketTurn, exitTicketVerdict,
    checkpointAnswerKeyShared, exitTicketForVerdict,
  } = params;
  let rawTeachingOutput = params.rawTeachingOutput;
  // 2026-12-07 语义检测降级：下面四类只打遥测，不再触发整轮修复重调。
  // 依据（留存语料回放）：裸选择题 147 次命中仅 1 次真盲答、已答不推进 20 次命中绝大多数误报、
  // 板面指认 8 次命中 7 次误报、算式旧实现 76 次命中 75 次误报；每次误报白花约 3.7 万
  // prompt token、+9~20 秒。语义质量交给离线评审（与 path-reviewer 同模式），线上绝不为
  // 措辞误判重跑模型；算式复算仍保留在检查点/课后结算等确定性消费点。
  const replyText = rawTeachingOutput?.reply;
  // 上一条老师回复（已答不推进检测器要看「上一轮问了什么」）
  const prevAssistant = findPreviousAssistantReply(updatedMessages);

  // 1. 算式复算（仅遥测）
  const mismatches = findArithmeticMismatches(replyText);
  if (mismatches.length > 0) {
    logger.warn('[AITeaching] 回复算式复算不匹配（flagged-only，不重调）', {
      userId: context.userId,
      taskId: context.taskId,
      mismatches: mismatches.map((m) => m.expr),
    });
    recordDegradation({
      source: 'ai-teaching/teaching-turn-engine',
      faultCategory: 'MODEL_ARITHMETIC_MISMATCH',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['teachingReply.arithmetic', `task:${context.taskId}`],
      mitigationApplied: 'flagged-only',
      rootCauseMessage: mismatches.map((m) => m.expr).join('; '),
    });
  }

  // 2. 裸选择题（仅遥测；选项已随文/随卡片给出的形态由 findUnfurnishedChoiceQuestion 自己豁免）
  const hasCheckpointOptions = (output: TeachingTurnOutput | null) =>
    !!(output?.control?.checkpoint?.options?.length);
  const bareChoice = findUnfurnishedChoiceQuestion(replyText, hasCheckpointOptions(rawTeachingOutput));
  if (bareChoice) {
    logger.warn('[AITeaching] 正文裸选择题（flagged-only，不重调）', {
      userId: context.userId,
      taskId: context.taskId,
      snippet: bareChoice.snippet,
    });
    recordDegradation({
      source: 'ai-teaching/teaching-turn-engine',
      faultCategory: 'MODEL_QUESTION_UNFURNISHED',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['teachingReply.choiceQuestion', `task:${context.taskId}`],
      mitigationApplied: 'flagged-only',
      rootCauseMessage: `bare choice question without options/material: ${bareChoice.snippet}`,
    });
  }

  // 3.（已移除，2026-12-06）「简答缺 expectedKeywords → 补键重调 → 仍缺则丢题」。
  // 出题口筛查（screenCheckpointOutput）本来就允许没有评分要点的简答走 model-reference 弱证据通道——要点全部
  // 泄漏时它会主动删掉键、留下题；这里却又把「没有 expectedKeywords」当成缺陷，重调一轮逼模型补键。
  // 保留日志回放（阶段协议后 4 次）：4 次都白花一轮重调（最长 32 秒）；2 次重调后仍无键 → 整题被丢，
  // 其中一题的题面只写在卡片里，正文只剩一句「那就换个新场景验一下这个口径：下面这道题里…」，
  // 后面没有题；另 1 次补出来的键是「传导|影响|带动」——任何一个带「影响」二字的作答都算过。

  // 4 & 5. 有板面时的指认核对 + 位置/槽位核对
  if (board) {
    // 阶段协议的板是 matrix：格内文本在 cells[].t、行列名在 rowLabels/colLabels，不在 label/sub 这些键下。
    // 不带上它们，板面文本就只剩标题和图例——老师每指认一格都会被判「板面上找不到」。
    const boardFaceText = collectSpecTextFragments(
      board.figure?.maskedSpec ?? board.figure?.fullSpec ?? null,
      0,
      { matrixCells: true },
    ).join(' ');
    const priorTeacherText = updatedMessages
      .filter((m) => m?.role === 'assistant')
      .map((m) => String((m as { content?: unknown }).content ?? ''))
      .join('\n');
    const priorBoardText = (parseSessionArtifacts(session.teachingState).boardHistory as
      | Array<{ spec: Record<string, unknown> }>
      | undefined)
      ?.map((h) => collectSpecTextFragments(h?.spec ?? null).join(' '))
      .join(' ');
    const boardRefMisses = findUnmatchedBoardReferences({
      reply: replyText,
      boardText: boardFaceText,
      priorTeacherText,
      priorBoardText,
    });
    if (boardRefMisses.misses.length > 0) {
      logger.warn('[AITeaching] 板面指认与当前板面不符（flagged-only，不重调）', {
        userId: context.userId,
        taskId: context.taskId,
        misses: boardRefMisses.misses,
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_BOARD_REFERENCE_MISMATCH',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.boardReference', `task:${context.taskId}`],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: `board references not found on current board: ${boardRefMisses.misses.join(' | ').slice(0, 160)}`,
      });
    }

    const positionSpec = board.figure?.maskedSpec ?? board.figure?.fullSpec ?? null;
    const positionMisses = findDanglingBoardPositionReferences({
      reply: replyText,
      spec: positionSpec,
    });
    if (positionMisses.misses.length > 0) {
      logger.warn('[AITeaching] 板面位置指认越界/空槽承诺无空位（flagged-only，不重调）', {
        userId: context.userId,
        taskId: context.taskId,
        misses: positionMisses.misses,
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_BOARD_REFERENCE_MISMATCH',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.boardPositionRef', `task:${context.taskId}`],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: `dangling board position references: ${positionMisses.misses.join(' | ').slice(0, 160)}`,
      });
    }
  } else {
    // 6. 无板面时的板面指认检测（仅遥测）
    const absentBoardRef = referencesBoardWithoutBoardAvailable(replyText);
    if (absentBoardRef) {
      logger.warn('[AITeaching] 本课无板面而回复指认板面（flagged-only，不重调）', {
        userId: context.userId,
        taskId: context.taskId,
        snippet: absentBoardRef.snippet,
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_BOARD_REFERENCE_MISMATCH',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.boardReference', `task:${context.taskId}`],
        mitigationApplied: 'flagged-only',
        rootCauseMessage: `board referenced but no board exists: ${absentBoardRef.snippet}`,
      });
    }
  }

  // 7. 已答不推进守卫（仅遥测；上一条老师回复 prevAssistant 已在检测器之前取好）
  const repeatedQuestion = findRepeatedQuestionAfterAnswer({
    priorTeacherReply: prevAssistant,
    learnerReply: message,
    currentReply: replyText,
  });
  if (repeatedQuestion) {
    logger.warn('[AITeaching] 学员已作答而教师原样重复同一问句（flagged-only，不重调）', {
      userId: context.userId,
      taskId: context.taskId,
      repeated: repeatedQuestion.repeated,
    });
    recordDegradation({
      source: 'ai-teaching/teaching-turn-engine',
      faultCategory: 'MODEL_QUESTION_REPEATED',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['teachingReply.questionLoop', `task:${context.taskId}`],
      mitigationApplied: 'flagged-only',
      rootCauseMessage: `question repeated after substantive learner answer: ${repeatedQuestion.repeated}`,
    });
  }
  // 指称修正（2026-11-26）：老师把「列」说成「行」（或反之）时按板上标签原文改回，不重调模型。
  // 实录里老师两次说「「[H] 由谁产生」那一行」而它是列——学生按「行」去找找不到，指令不可执行。
  if (rawTeachingOutput?.reply && boardForTurn) {
    const deixis = fixBoardAxisDeixis(rawTeachingOutput.reply, boardForTurn);
    if (deixis.fixed.length > 0) {
      logger.info('[AITeaching] 板书指称修正：行列称谓与板上标签对不上，已按标签改回', {
        sessionId: session.id,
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
      rawTeachingOutput = { ...rawTeachingOutput, reply: deixis.reply };
    }
  }
  // 检查点反馈硬门（拍板 #5 切口1，2026-10-08）：代码判错的作答回合，老师回复不得出现
  // 肯定语——此前只有提示词软约束（b52576b4 裁决注入），话术与判分脱钩从未被度量与拦截。
  // 命中即句子级剥离 + 遥测（MODEL_AFFIRMATION_MISMATCH）；切口2 的落库计数=本遥测为分子、
  // learner_evidence 的 code 失败 checkpoint:result 行为分母。整句全中/剥后过短时
  // flagged-only 放行原文（回复不能被剥空）。纯函数与样本库见 checkpoint-feedback-guard.ts。
  //
  // 2026-12-06：下面四道改写硬门（剥肯定语 / 换确定性确认 / 补裁决句 / 剥答案指认）都只在**可信裁决**上生效
  // （verdictTrusted）。简答在模型语义复核缺席时只剩关键词词面判定，学生换个说法就会被判「缺要点」；
  // 拿这种裁决去改老师的口吻，等于把一次词面误判用老师的声音说给学生。裁决本身照常记录，只是不再改写回复。
  const verdictTrusted = isCheckpointVerdictTrustedForReplyGate(submittedCheckpoint, checkpointJudgement);
  if (rawTeachingOutput?.reply && submittedCheckpoint
    && verdictTrusted
    && checkpointJudgement!.passed === false) {
    const screened = stripAffirmationsOnFailedVerdict(rawTeachingOutput.reply);
    if (screened.stripped.length > 0) {
      logger.warn('[AITeaching] 检查点判错但回复含肯定语（反馈硬门）', {
        sessionId: session.id,
        checkpointId: submittedCheckpoint.id,
        strippedCount: screened.stripped.length,
        applied: screened.applied,
        samples: screened.stripped.slice(0, 3),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_AFFIRMATION_MISMATCH',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.affirmation', `task:${context.taskId}`],
        mitigationApplied: screened.applied ? 'strip-affirmation-sentences' : 'flagged-only',
        rootCauseMessage: screened.stripped.slice(0, 3).join(' ｜ '),
      });
      if (screened.applied) {
        rawTeachingOutput = { ...rawTeachingOutput, reply: screened.reply };
      }
    }
  }
  // 检查点反馈硬门（对称方向，2026-10-28 f3 实拍）：代码判对、模型却否定作答。
  // 实测答案键 A / 学生选 A / checkpointHistory.passed=true，模型仍说「这道不对」并逼学生重写三行。
  // 命中即换成确定性确认（保留原回复最后一个问句），并单列遥测；不阻断课堂。
  if (rawTeachingOutput?.reply && submittedCheckpoint
    && verdictTrusted
    && checkpointJudgement!.passed === true) {
    const repaired = repairContradictedPassedVerdict(rawTeachingOutput.reply);
    if (repaired !== rawTeachingOutput.reply) {
      logger.warn('[AITeaching] 检查点判对但回复否定作答（反馈硬门·对称）', {
        sessionId: session.id,
        checkpointId: submittedCheckpoint.id,
        before: String(rawTeachingOutput.reply).slice(0, 120),
        after: repaired.slice(0, 120),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_NEGATION_ON_PASSED_CHECKPOINT',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.verdict', `task:${context.taskId}`],
        mitigationApplied: 'replace-with-deterministic-confirmation',
        rootCauseMessage: String(rawTeachingOutput.reply).slice(0, 200),
      });
      rawTeachingOutput = { ...rawTeachingOutput, reply: repaired };
    }
  }
  // 裁决句兜底（2026-11-26）：上面两道硬门都是「命中才修」——模型只要不写裁决句就都放行。实录里学生
  // 看到作答处标红，老师却说「你选的是 A，我们来看看…」，通篇没说对错。代码裁决回合，反馈首句必须
  // 明确给结论；没有就补一句确定性裁决（不替换模型的话术）。课末终检的裁决回合同理。
  {
    const checkpointVerdictTurn = !!submittedCheckpoint && verdictTrusted;
    const exitVerdictTurn = exitTicketTurn.graded && !!exitTicketVerdict;
    if (rawTeachingOutput?.reply && (checkpointVerdictTurn || exitVerdictTurn)) {
      const verdictPassed = checkpointVerdictTurn
        ? checkpointJudgement!.passed === true
        : exitTicketVerdict!.passed === true;
      const aligned = ensureVerdictOpening(rawTeachingOutput.reply, verdictPassed);
      if (aligned !== rawTeachingOutput.reply) {
        logger.info('[AITeaching] 反馈首句未给裁决，已补确定性裁决句', {
          sessionId: session.id,
          verdictPassed,
          before: String(rawTeachingOutput.reply).slice(0, 80),
        });
        recordDegradation({
          source: 'ai-teaching/teaching-turn-engine',
          faultCategory: 'MODEL_OUTPUT_REWRITTEN',
          severity: 'P2_DEGRADED',
          impactedDimensions: ['teachingReply.verdict', `task:${context.taskId}`],
          mitigationApplied: 'prepend-deterministic-verdict-opening',
          rootCauseMessage: `reply opened without a verdict on a code-judged turn (passed=${verdictPassed})`,
        });
        rawTeachingOutput = { ...rawTeachingOutput, reply: aligned };
      }
    }
  }
  // 答案指认硬门（2026-12-04 外部深测 P0-1）：代码判错、且本轮没有把正确答案交给模型时，
  // 模型说的任何「正确答案是 X」都是猜测。实录：答案键 B，老师却写「…对应的是 C」，
  // 学员看到「说 C 对，又判我 C 错」。命中即句子级剥离；剥不干净就整段换成确定性失败反馈。
  if (rawTeachingOutput?.reply && submittedCheckpoint
    && verdictTrusted
    && checkpointJudgement!.passed === false) {
    // 未共享答案键：模型的任何答案指认都是猜测 → 剥离；
    // 已共享（重答次数到顶）：模型手里有键，仍写出与键冲突的解释 → 整段换确定性反馈。
    const claimGuard = checkpointAnswerKeyShared === true
      ? repairContradictedAnswerClaims(rawTeachingOutput.reply, submittedCheckpoint, false)
      : stripUngroundedAnswerClaims(rawTeachingOutput.reply, submittedCheckpoint, {
          passed: false,
          answerKeyShared: false,
        });
    if (claimGuard.stripped.length > 0) {
      logger.warn('[AITeaching] 判错回合回复指认了「正确答案」', {
        sessionId: session.id,
        checkpointId: submittedCheckpoint.id,
        answerKeyShared: checkpointAnswerKeyShared === true,
        contradicted: claimGuard.contradicted,
        claimedOptionId: claimGuard.claimedOptionId,
        strippedCount: claimGuard.stripped.length,
        samples: claimGuard.stripped.slice(0, 3),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: claimGuard.contradicted ? 'MODEL_CONTRADICTED_ANSWER_CLAIM' : 'MODEL_ANSWER_LEAK',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.answerClaim', `task:${context.taskId}`],
        mitigationApplied: claimGuard.reply === buildGroundedFailedCheckpointReply(submittedCheckpoint)
          ? 'replace-with-grounded-failure-feedback'
          : 'strip-ungrounded-answer-claims',
        rootCauseMessage: claimGuard.stripped.slice(0, 3).join(' ｜ '),
      });
      rawTeachingOutput = { ...rawTeachingOutput, reply: claimGuard.reply };
    }
  }
  // 课末终检同理（2026-12-04 深测 P0-1 的另一条通道）：终检的正确选项本就随 controls 交给模型，
  // 模型仍可能写出与答案键冲突的解释（「对应的是 C」而键是 B）。命中冲突 → 整段确定性失败反馈。
  if (rawTeachingOutput?.reply && exitTicketTurn.graded && exitTicketVerdict && exitTicketForVerdict) {
    const exitRepair = repairContradictedAnswerClaims(
      rawTeachingOutput.reply,
      exitTicketForVerdict,
      exitTicketVerdict.passed === true,
    );
    if (exitRepair.applied) {
      logger.warn('[AITeaching] 课末终检反馈与答案键冲突，已换成确定性失败反馈', {
        sessionId: session.id,
        claimedOptionId: exitRepair.claimedOptionId,
        samples: exitRepair.stripped.slice(0, 3),
      });
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: 'MODEL_CONTRADICTED_ANSWER_CLAIM',
        severity: 'P2_DEGRADED',
        impactedDimensions: ['teachingReply.exitTicketAnswerClaim', `task:${context.taskId}`],
        mitigationApplied: 'replace-with-grounded-failure-feedback',
        rootCauseMessage: exitRepair.stripped.slice(0, 3).join(' ｜ '),
      });
      rawTeachingOutput = { ...rawTeachingOutput, reply: exitRepair.reply };
    }
  }
  return rawTeachingOutput;
}
