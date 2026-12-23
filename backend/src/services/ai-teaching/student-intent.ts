/**
 * 学生话术的三道流程门：跳过讲解直接练/考、结束本次课、表示不会需要帮助。
 *
 * 裁决来源只有决策模型的前置判定（teaching-precheck）。**不做任何词面匹配**：
 * 学情语义（「具体请求」「开始和结束」里的请/结束）与词表天然冲突，关键词拦截会
 * 把教学内容误判成结束课堂。判定拿不到（off / 超时 / 异常）时按「本轮没有该意图」处理。
 *
 * 本模块只有纯函数；起跑本轮判定的入口是 startTurnPrecheck。
 */
import type { TeachingPrecheck } from './teaching-precheck.service';
import { resolveTeachingPrecheckForTurn } from './teaching-precheck.service';

export type StudentIntentSource = 'decision';

export interface EndIntentVerdict {
  isEndIntent: boolean;
  reason: string;
  source: StudentIntentSource;
}

// 判定对象在、但没带这个字段（旧夹具 / 只判了部分问题的调用方）= 这次没有判定
const hasVerdict = (value: boolean | undefined): value is boolean => typeof value === 'boolean';

/** 结束本课：阶段机进收束段，并落 end-intent 课堂事件。没有判定就是不结束。 */
export function resolveEndIntent(precheck: TeachingPrecheck | null | undefined): EndIntentVerdict {
  if (precheck?.endLessonRequest !== true) {
    return { isEndIntent: false, reason: '', source: 'decision' };
  }
  return {
    isEndIntent: true,
    reason: `决策模型判定学生意图为结束本次课堂（p=${precheck.endLessonConfidence}）`,
    source: 'decision',
  };
}

/** 跳过讲解直接练/考：阶段机据此从点名/建构跳到整合（或迁移）段。没有判定就是不跳。 */
export function resolveSkipExplanationRequest(
  precheck: TeachingPrecheck | null | undefined,
): { requested: boolean; source: StudentIntentSource } {
  return {
    requested: hasVerdict(precheck?.skipExplanationRequest) && precheck.skipExplanationRequest === true,
    source: 'decision',
  };
}

/** 需要帮助：伴学触发据此插话。没有判定就是不求助。 */
export function resolveHelpRequest(
  precheck: TeachingPrecheck | null | undefined,
): { requested: boolean; source: StudentIntentSource } {
  return {
    requested: hasVerdict(precheck?.helpRequest) && precheck.helpRequest === true,
    source: 'decision',
  };
}

/**
 * 要求把支架收回来（「有点乱，带我一步步理一遍再考」）：阶段机据此从检验阶段退回建构微补。
 * 没有判定就是不回收。
 */
export function resolveReclaimExplanationRequest(
  precheck: TeachingPrecheck | null | undefined,
): { requested: boolean; source: StudentIntentSource } {
  return {
    requested: hasVerdict(precheck?.reclaimExplanationRequest) && precheck.reclaimExplanationRequest === true,
    source: 'decision',
  };
}

/**
 * 对当前讲解/材料本身发懵：点名阶段据此多留一轮、把材料摆出来。
 * 没有判定就是没有困惑信号（不猜）。
 */
export function resolveContentConfusion(
  precheck: TeachingPrecheck | null | undefined,
): { confused: boolean; source: StudentIntentSource } {
  return {
    confused: hasVerdict(precheck?.contentConfusion) && precheck.contentConfusion === true,
    source: 'decision',
  };
}

/**
 * 回合入口：起跑本轮的前置判定。
 *
 * `forIntentGates`：shadow 模式原本只记日志、返回 null。但意图门（结束/跳过/求助）
 * 已经没有词面兜底了，必须拿到模型判定才能工作；所以这里明确声明用于意图门，
 * 让 shadow 也返回判定。提示词控制仍由调用方按模式决定（见 teaching-turn-engine 的 promptPrecheck）。
 * 注意：`observe` 模式即使带此标记也永远是纯观测（不返回结果）。
 */
export function startTurnPrecheck(
  input: Parameters<typeof resolveTeachingPrecheckForTurn>[0],
): Promise<TeachingPrecheck | null> {
  return resolveTeachingPrecheckForTurn({ ...input, forIntentGates: true });
}
