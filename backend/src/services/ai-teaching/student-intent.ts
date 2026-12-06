/**
 * 学生话术的三道流程门：跳过讲解直接练/考、结束本次课、表示不会需要帮助。
 *
 * 裁决来源是决策模型的前置判定（teaching-precheck，一次调用同时判多项意图）。
 * 拿不到判定时——未启用、本地预筛没命中、超时或异常——才退回词面匹配：
 * 那三条正则从此只负责「没有判定时怎么办」，不再单独下结论。
 * 本模块只有纯函数；起跑本轮判定的入口是 startTurnPrecheck。
 */
import type { TeachingPrecheck } from './teaching-precheck.service';
import { resolveTeachingPrecheckForTurn } from './teaching-precheck.service';
import { detectEndIntent } from './teaching-classroom-flow';
import { detectLearnerSkipRequest } from './lesson-phase';
import { findHelpSignalKeyword } from '../../config/pedagogy.config';

export type StudentIntentSource = 'decision' | 'pattern';

/** 词面匹配对这句话的结论：没有判定时的兜底，也是影子期对照判定的基线 */
export function patternStudentIntents(message: string): {
  endLesson: boolean;
  skipExplanation: boolean;
  helpKeyword: string | null;
} {
  const text = String(message ?? '');
  return {
    endLesson: detectEndIntent(text).isEndIntent,
    skipExplanation: detectLearnerSkipRequest(text),
    helpKeyword: findHelpSignalKeyword(text),
  };
}

// 判定对象在、但没带这个字段（旧夹具 / 只判了部分问题的调用方）= 这次没有判定
const hasVerdict = (value: boolean | undefined): value is boolean => typeof value === 'boolean';

export interface EndIntentVerdict {
  isEndIntent: boolean;
  reason: string;
  source: StudentIntentSource;
}

/** 结束本课：阶段机进收束段，并落 end-intent 课堂事件 */
export function resolveEndIntent(message: string, precheck: TeachingPrecheck | null | undefined): EndIntentVerdict {
  if (!hasVerdict(precheck?.endLessonRequest)) return { ...detectEndIntent(message), source: 'pattern' };
  return precheck.endLessonRequest
    ? {
      isEndIntent: true,
      reason: `决策模型判定学生意图为结束本次课堂（p=${precheck.endLessonConfidence}）`,
      source: 'decision',
    }
    : { isEndIntent: false, reason: '', source: 'decision' };
}

/** 跳过讲解直接练/考：阶段机据此从点名/建构跳到整合（或迁移）段 */
export function resolveSkipExplanationRequest(
  message: string,
  precheck: TeachingPrecheck | null | undefined,
): { requested: boolean; source: StudentIntentSource } {
  if (!hasVerdict(precheck?.skipExplanationRequest)) {
    return { requested: detectLearnerSkipRequest(message), source: 'pattern' };
  }
  return { requested: precheck.skipExplanationRequest, source: 'decision' };
}

/** 需要帮助：伴学触发据此插话。keyword 只在词面路径上有 */
export function resolveHelpRequest(
  message: string,
  precheck: TeachingPrecheck | null | undefined,
): { requested: boolean; keyword: string | null; source: StudentIntentSource } {
  if (!hasVerdict(precheck?.helpRequest)) {
    const keyword = findHelpSignalKeyword(message);
    return { requested: keyword !== null, keyword, source: 'pattern' };
  }
  return { requested: precheck.helpRequest, keyword: null, source: 'decision' };
}

/**
 * 回合入口：起跑本轮的前置判定。影子模式下把词面匹配的基线一并记进日志，
 * 正式启用前直接对照两种判法的分歧。
 */
export function startTurnPrecheck(
  input: Parameters<typeof resolveTeachingPrecheckForTurn>[0],
): Promise<TeachingPrecheck | null> {
  return resolveTeachingPrecheckForTurn({ ...input, shadowBaseline: patternStudentIntents });
}
