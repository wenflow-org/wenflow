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
import { executeSkill } from '../../skills';
import { teachingTurnAgentDefinition } from '../../skills/teaching-turn';
import type { TeachingTurnOutput } from '../../skills/teaching-turn';
import { recordDegradation } from '../../skills/degradation-telemetry';
import type { ProcessStudentMessageOptions } from './AITeachingCoordinator';
import type { TeachingSessionRecord, TeachingSessionMessage } from './TeachingSessionRepository';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import { withTimeoutSignal } from './teaching-classroom-flow';
import { buildTeachingTurnInput, extractTeachingOutput } from './teaching-turn-shared';
import { findArithmeticMismatches, describeMismatchesForRepair } from './teaching-arithmetic-guard';
import { buildCheckpointCodeArbitration, findUnfurnishedChoiceQuestion, isCheckpointVerdictTrustedForReplyGate, type TeachingCheckpoint } from './teaching-checkpoint';
import { parseSessionArtifacts } from './checkpoint-shared';
import { collectSpecTextFragments, findUnmatchedBoardReferences, findDanglingBoardPositionReferences, referencesBoardWithoutBoardAvailable } from './board-intent';
import type { BoardState } from './board-state';
import { fixBoardAxisDeixis } from './board-lesson';
import { findPreviousAssistantReply } from './teaching-repetition-guard';
import { findRepeatedQuestionAfterAnswer } from './question-loop-guard';
import { buildGroundedFailedCheckpointReply, ensureVerdictOpening, repairContradictedAnswerClaims, repairContradictedPassedVerdict, shouldGuardReplyForFailedConcept, stripAffirmationsOnFailedVerdict, stripUngroundedAnswerClaims } from './checkpoint-feedback-guard';
import { ARITHMETIC_REPAIR_BUDGET_MS, ARITHMETIC_REPAIR_TIMEOUT_MS } from './teaching-turn-preparation';

export interface TeachingReplyGuardParams {
  rawTeachingOutput: TeachingTurnOutput | null;
  turnInput: Awaited<ReturnType<typeof buildTeachingTurnInput>>;
  turnStartedAt: number;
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
  previousTeachingState: Record<string, any>;
  /** #84 后续回合肯定语护栏：缺省关闭，仅显式 `true` 时启用（#85 双臂 B 臂）。2026-12-06 起改默认。 */
  failedConceptFollowupGuard?: boolean;
}

export async function runTeachingReplyGuards(params: TeachingReplyGuardParams): Promise<TeachingTurnOutput | null> {
  const {
    turnInput, turnStartedAt, session, context, board, boardForTurn,
    updatedMessages, message, submittedCheckpoint, checkpointJudgement,
    exitTicketTurn, exitTicketVerdict, previousTeachingState, failedConceptFollowupGuard,
    checkpointAnswerKeyShared, exitTicketForVerdict,
  } = params;
  let rawTeachingOutput = params.rawTeachingOutput;
  // 6 项确定性回复守卫（2026-12-02 合并为「单次收集 + 最多 1 次修复重调」；2026-12-06 移除「简答缺 expectedKeywords」）：
  // 先一口气跑完所有确定性检测器，将命中的问题拼接成一条统一修复指令，最多触发 1 次模型重调，
  // 避免多缺陷同时命中时串行重调 2–7 次（高达 150s 延迟）或后一次修复破坏前一次修复。
  interface CollectedGuardIssue {
    faultCategory: 'MODEL_ARITHMETIC_MISMATCH' | 'MODEL_QUESTION_UNFURNISHED'
      | 'MODEL_BOARD_REFERENCE_MISMATCH' | 'MODEL_QUESTION_REPEATED';
    impactedDimensions: string[];
    mitigationOnRepair: string;
    mitigationOnFallback: string;
    rootCauseMessage: string;
    instruction: string;
    verify: (candidate: TeachingTurnOutput) => boolean;
    onUnrepaired?: (current: TeachingTurnOutput | null) => TeachingTurnOutput | null;
  }

  const issues: CollectedGuardIssue[] = [];
  const replyText = rawTeachingOutput?.reply;
  // 上一条老师回复（已答不推进检测器要看「上一轮问了什么」）
  const prevAssistant = findPreviousAssistantReply(updatedMessages);

  // 1. 算式复算
  const mismatches = findArithmeticMismatches(replyText);
  if (mismatches.length > 0) {
    logger.warn('[AITeaching] 回复算式复算不匹配，纳入联合修复', {
      userId: context.userId,
      taskId: context.taskId,
      mismatches: mismatches.map((m) => m.expr),
    });
    issues.push({
      faultCategory: 'MODEL_ARITHMETIC_MISMATCH',
      impactedDimensions: ['teachingReply.arithmetic', `task:${context.taskId}`],
      mitigationOnRepair: 'retry-corrective-instruction',
      mitigationOnFallback: 'flagged-only',
      rootCauseMessage: mismatches.map((m) => m.expr).join('; '),
      instruction: `回复中的算式有误：${describeMismatchesForRepair(mismatches)}。请只修正上述算式及受其影响的数值与结论表述。`,
      verify: (c) => Boolean(c.reply) && findArithmeticMismatches(c.reply).length === 0,
    });
  }

  // 2. 裸选择题（选项已随文/随卡片给出的形态由 findUnfurnishedChoiceQuestion 自己豁免）
  const hasCheckpointOptions = (output: TeachingTurnOutput | null) =>
    !!(output?.control?.checkpoint?.options?.length);
  const bareChoice = findUnfurnishedChoiceQuestion(replyText, hasCheckpointOptions(rawTeachingOutput));
  if (bareChoice) {
    logger.warn('[AITeaching] 正文裸选择题（无选项/无材料），纳入联合修复', {
      userId: context.userId,
      taskId: context.taskId,
      snippet: bareChoice.snippet,
    });
    issues.push({
      faultCategory: 'MODEL_QUESTION_UNFURNISHED',
      impactedDimensions: ['teachingReply.choiceQuestion', `task:${context.taskId}`],
      mitigationOnRepair: 'retry-supply-options-instruction',
      mitigationOnFallback: 'flagged-only',
      rootCauseMessage: `bare choice question without options/material: ${bareChoice.snippet}`,
      instruction: `正文里出了一道选择题（「${bareChoice.snippet}」），但选项没有随文给出：要么把选项完整列出（逐项编号或 A/B/C 随文给出），要么改成不需要选项的问法。`,
      verify: (c) => Boolean(c.reply) && !findUnfurnishedChoiceQuestion(c.reply, hasCheckpointOptions(c)),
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
      logger.warn('[AITeaching] 板面指认与当前板面不符，纳入联合修复', {
        userId: context.userId,
        taskId: context.taskId,
        misses: boardRefMisses.misses,
      });
      issues.push({
        faultCategory: 'MODEL_BOARD_REFERENCE_MISMATCH',
        impactedDimensions: ['teachingReply.boardReference', `task:${context.taskId}`],
        mitigationOnRepair: 'retry-board-reference-instruction',
        mitigationOnFallback: 'flagged-only',
        rootCauseMessage: `board references not found on current board: ${boardRefMisses.misses.join(' | ').slice(0, 160)}`,
        instruction: `回复指认了当前板面上找不到的元素（${boardRefMisses.misses.map((m) => `「${m}」`).join('、')}）：要么改为当前板面真实存在的元素（引号内逐字使用板面现有文本），要么删去对不存在元素的指认。`,
        verify: (c) => Boolean(c.reply) && findUnmatchedBoardReferences({
          reply: c.reply,
          boardText: boardFaceText,
          priorTeacherText,
          priorBoardText,
        }).misses.length === 0,
      });
    }

    const positionSpec = board.figure?.maskedSpec ?? board.figure?.fullSpec ?? null;
    const positionMisses = findDanglingBoardPositionReferences({
      reply: replyText,
      spec: positionSpec,
    });
    if (positionMisses.misses.length > 0) {
      logger.warn('[AITeaching] 板面位置指认越界/空槽承诺无空位，纳入联合修复', {
        userId: context.userId,
        taskId: context.taskId,
        misses: positionMisses.misses,
      });
      issues.push({
        faultCategory: 'MODEL_BOARD_REFERENCE_MISMATCH',
        impactedDimensions: ['teachingReply.boardPositionRef', `task:${context.taskId}`],
        mitigationOnRepair: 'retry-board-position-ref-instruction',
        mitigationOnFallback: 'flagged-only',
        rootCauseMessage: `dangling board position references: ${positionMisses.misses.join(' | ').slice(0, 160)}`,
        instruction: `回复指认了不存在的板面位置（${positionMisses.misses.map((m) => `「${m}」`).join('、')}）：请改到真实存在的行/格/帧上，或删去该位置指认改用口头讲解。`,
        verify: (c) => Boolean(c.reply) && findDanglingBoardPositionReferences({
          reply: c.reply,
          spec: positionSpec,
        }).misses.length === 0,
      });
    }
  } else {
    // 6. 无板面时的板面指认检测
    const absentBoardRef = referencesBoardWithoutBoardAvailable(replyText);
    if (absentBoardRef) {
      logger.warn('[AITeaching] 本课无板面而回复指认板面，纳入联合修复', {
        userId: context.userId,
        taskId: context.taskId,
        snippet: absentBoardRef.snippet,
      });
      issues.push({
        faultCategory: 'MODEL_BOARD_REFERENCE_MISMATCH',
        impactedDimensions: ['teachingReply.boardReference', `task:${context.taskId}`],
        mitigationOnRepair: 'retry-board-absent-instruction',
        mitigationOnFallback: 'flagged-only',
        rootCauseMessage: `board referenced but no board exists: ${absentBoardRef.snippet}`,
        instruction: `本课当前没有任何板面，回复却指认了板面/图示（「${absentBoardRef.snippet}」）：请删去对板面/图示的指认，改用口头完整描述。`,
        verify: (c) => Boolean(c.reply) && !referencesBoardWithoutBoardAvailable(c.reply),
      });
    }
  }

  // 7. 已答不推进守卫（上一条老师回复 prevAssistant 已在检测器之前取好）
  const repeatedQuestion = findRepeatedQuestionAfterAnswer({
    priorTeacherReply: prevAssistant,
    learnerReply: message,
    currentReply: replyText,
  });
  if (repeatedQuestion) {
    logger.warn('[AITeaching] 学员已作答而教师原样重复同一问句，纳入联合修复', {
      userId: context.userId,
      taskId: context.taskId,
      repeated: repeatedQuestion.repeated,
    });
    issues.push({
      faultCategory: 'MODEL_QUESTION_REPEATED',
      impactedDimensions: ['teachingReply.questionLoop', `task:${context.taskId}`],
      mitigationOnRepair: 'retry-answered-advance-instruction',
      mitigationOnFallback: 'flagged-only',
      rootCauseMessage: `question repeated after substantive learner answer: ${repeatedQuestion.repeated}`,
      instruction: `学员已回答你的提问（「${repeatedQuestion.repeated}」），请不要原样重复同一问句：第一句先给出明确反馈，然后推进到下一步。`,
      verify: (c) => Boolean(c.reply) && !findRepeatedQuestionAfterAnswer({
        priorTeacherReply: prevAssistant,
        learnerReply: message,
        currentReply: c.reply,
      }),
    });
  }

  if (issues.length > 0) {
    let candidateOutput: TeachingTurnOutput | null = null;
    if (Date.now() - turnStartedAt < ARITHMETIC_REPAIR_BUDGET_MS) {
      try {
        (turnInput.scenario as Record<string, unknown>).repairInstruction =
          `你上一条回复存在以下需要修正的问题：\n${issues.map((item, idx) => `${idx + 1}. ${item.instruction}`).join('\n')}\n本轮必须输出修正后的完整回复：只修正上述问题，其余内容（知识看板、检查点、control 字段、语气、篇幅）原样保留；不得缩短回复或趁机改写无关内容；绝不可向学生提及任何校验或系统检查。`;
        const repairResult = await withTimeoutSignal(
          (signal) => executeSkill(teachingTurnAgentDefinition, turnInput, {
            contextEnvelope: {
              schemaVersion: 'context-envelope/v1',
              principal: { userId: session.userId },
              session: { sessionId: session.id, conversationId: session.id, taskId: session.taskId },
            },
            abortSignal: signal,
          }),
          ARITHMETIC_REPAIR_TIMEOUT_MS,
          'REPLY_GUARDS_REPAIR_TIMEOUT: 回复守卫联合修复重调超时',
        );
        if (repairResult.success) {
          candidateOutput = extractTeachingOutput(repairResult);
        }
      } catch (error) {
        logger.warn('[AITeaching] 回复守卫联合修复重调失败，按原回复放行', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const countVerified = (output: TeachingTurnOutput | null) =>
      output ? issues.filter((item) => item.verify(output)).length : 0;
    const rawVerified = countVerified(rawTeachingOutput);
    const candidateVerified = countVerified(candidateOutput);
    const candidateUsable = Boolean(candidateOutput?.reply);
    // 2026-12-02：只有两种情况允许用修复候选替换原回复——
    // ① 原回复为空（模型没给出回复），候选至少有内容；
    // ② 候选通过的检查项**严格多于**原回复（修复确实变好）。
    // 此前只要候选有 reply 就整体替换：候选把 1 个问题修成 4 个也会被采纳，
    // 等于让"未通过任何 guard 的候选"覆盖问题更少的原回复。持平也保留原回复，
    // 避免修复顺带引入新问题却无收益。
    const acceptCandidate = candidateUsable && (
      !rawTeachingOutput?.reply ? true : candidateVerified > rawVerified
    );
    if (candidateUsable && !acceptCandidate) {
      logger.warn('[AITeaching] 回复守卫修复候选未优于原回复，保留原回复', {
        sessionId: session.id,
        taskId: context.taskId,
        rawVerified,
        candidateVerified,
        issueCount: issues.length,
      });
    }
    const keptOutput = acceptCandidate ? candidateOutput : rawTeachingOutput;
    for (const item of issues) {
      const itemVerified = Boolean(keptOutput && item.verify(keptOutput));
      recordDegradation({
        source: 'ai-teaching/teaching-turn-engine',
        faultCategory: item.faultCategory,
        severity: 'P2_DEGRADED',
        impactedDimensions: item.impactedDimensions,
        // 拒绝了候选时不能记「已修复」：实际生效的是原回复的兜底口径。
        mitigationApplied: acceptCandidate && itemVerified ? item.mitigationOnRepair : item.mitigationOnFallback,
        rootCauseMessage: item.rootCauseMessage,
      });
    }
    if (acceptCandidate) {
      rawTeachingOutput = candidateOutput;
    }
    for (const item of issues) {
      if (item.onUnrepaired && (!rawTeachingOutput || !item.verify(rawTeachingOutput))) {
        rawTeachingOutput = item.onUnrepaired(rawTeachingOutput);
      }
    }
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
  // 失败检查点概念的**后续回合**肯定语护栏（#84，2026-10-19 实证）：提交轮硬门只管当轮——
  // zhongkao-streaming 批实测两次 code failed（缺要点）后，老师在随后自由回合仍称
  // 「你答对了/这一关你走通了」。口径收紧（精度优先）：仅当本回合知识点命中会话内
  // code 失败概念时剥离；遥测单列一类，不污染切口2 一致性口径。
  //
  // 2026-12-06 起默认关闭，只有显式传 true 才启用（#85 双臂的 B 臂仍显式开启，实验口径不变）。
  // 保留日志回放：17 天共 45 次命中，≥31 次落在**当回合自己就判通过**的提交回合上——它读的是上一轮的
  // checkpointHistory，学生刚答对的那一次还没进去，于是「对，这道答对了——你把 O₂ 定位在第三阶段…」
  // 被剥成「对，¹⁸O 跟着 O₂…」；剥两句的那条回复结尾剩下半句「这条「产物反推场所」的线，」。
  // 余下读得到的无裁决回合（9 条）也都是老师在肯定学生这一轮的新作答。45 次里没有一次真命中：
  // 这道护栏靠概念名匹配，分不出「还在替旧的错答盖章」和「在肯定新的对答」，而后者才是出错后的常态。
  // 启用时也不再碰任何带本回合裁决的回合（答对答错都由提交轮硬门负责），并把本回合裁决并入仲裁。
  const judgedThisTurn = !!(submittedCheckpoint && checkpointJudgement);
  if (failedConceptFollowupGuard === true && rawTeachingOutput?.reply && !judgedThisTurn) {
    const failedConceptNames = buildCheckpointCodeArbitration(
      previousTeachingState.checkpointHistory,
      checkpointJudgement ?? null,
      submittedCheckpoint,
    ).codeFailedConceptNames;
    if (shouldGuardReplyForFailedConcept({
      currentPoint: rawTeachingOutput.knowledge?.currentPoint,
      failedConceptNames,
      judgingThisTurn: judgedThisTurn,
    })) {
      const screened = stripAffirmationsOnFailedVerdict(rawTeachingOutput.reply);
      if (screened.stripped.length > 0) {
        logger.warn('[AITeaching] 失败检查点概念的后续回合仍含肯定语（#84 护栏）', {
          sessionId: session.id,
          currentPoint: rawTeachingOutput.knowledge?.currentPoint,
          failedConceptNames: failedConceptNames.slice(0, 3),
          strippedCount: screened.stripped.length,
          applied: screened.applied,
        });
        recordDegradation({
          source: 'ai-teaching/teaching-turn-engine',
          faultCategory: 'MODEL_AFFIRMATION_AFTER_FAILED_CHECKPOINT',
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
  }
  return rawTeachingOutput;
}
