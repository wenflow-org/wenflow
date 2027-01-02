/**
 * T2 teaching-observer → transfer-evidence 暴露判定桥接。
 *
 * 目标：在 T2 独立裁判（skill:teaching-observer，产出 independentJudge）可用时，
 * 直接由 T2 语义判据决定 cap（told / cued / none），绕过旧词面 LCS 守卫与隐藏
 * SEMANTIC_EXPOSURE_PROMPT；无 T2 观测记录时由调用方回退旧路径，确保零破坏。
 */
import type { ObservedIndependentJudge } from '../../../skills/teaching-observer';
import type { TurnObservationRecord } from '../teaching-observer.service';
import {
  ANSWER_EXPOSURE_THRESHOLDS,
  type AnswerExposureCap,
  type AnswerExposureLog,
} from './types';

export function deriveCapFromT2Judge(judge: ObservedIndependentJudge): AnswerExposureCap {
  if (judge.teacherRevealedAnswer === true) return 'told';
  if (judge.roteParaphrase === true && judge.causalReasoning === false) return 'cued';
  return 'none';
}

export function buildExposureLogFromT2Judge(params: {
  judge: ObservedIndependentJudge;
  textLength: number;
  quoteLength?: number;
  checkedTeacherMessageCount: number;
}): AnswerExposureLog {
  const cap = deriveCapFromT2Judge(params.judge);
  return {
    version: 'answer-exposure-v1',
    cap,
    scope: 'learner-message',
    textNormalizedLength: Math.max(0, Math.floor(params.textLength)),
    ...(params.quoteLength !== undefined
      ? { quoteNormalizedLength: Math.max(0, Math.floor(params.quoteLength)) }
      : {}),
    maxCommonChars: 0,
    overlapRatio: 0,
    checkedTeacherMessageCount: Math.max(0, Math.floor(params.checkedTeacherMessageCount)),
    matches: [],
    thresholds: { ...ANSWER_EXPOSURE_THRESHOLDS },
    decisionSource: 't2-observer',
    semantic: {
      ok: true,
      cap,
      citations: [],
      reason: params.judge.note ?? null,
      model: 'skill:teaching-observer',
    },
  };
}

/**
 * 按学习者回合序号匹配 T2 观测记录（listTurnObservations 返回按 revision 升序排列的列表）。
 * 缺失观测或该条无 independentJudge 时返回 null，由调用方安全回退。
 */
export function matchT2JudgeForLearnerTurn(params: {
  learnerMessageIndex: number;
  observations: readonly TurnObservationRecord[];
}): ObservedIndependentJudge | null {
  if (params.learnerMessageIndex < 0) return null;
  const row = params.observations[params.learnerMessageIndex];
  return row?.observation?.independentJudge ?? null;
}
