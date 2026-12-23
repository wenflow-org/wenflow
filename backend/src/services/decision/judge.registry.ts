/**
 * Judge 注册表（统一判定层的唯一登记处）。
 *
 * 登记发生在各业务模块加载时（模块顶层 `registerJudge(def)`），避免登记中心反向 import
 * 业务模块造成循环依赖。`listJudges()` 供管理/诊断脚本读取已加载的判定清单。
 */

import type { JudgeDefinition } from './judge.types';

const judges = new Map<string, JudgeDefinition>();

export function registerJudge<TInput, TOutput>(
  definition: JudgeDefinition<TInput, TOutput>
): JudgeDefinition<TInput, TOutput> {
  if (!definition?.id || !definition.buildRequest || !definition.parse) {
    throw new Error('JudgeDefinition 必须包含 id / buildRequest / parse');
  }
  judges.set(definition.id, definition as JudgeDefinition);
  return definition;
}

export function getJudge(id: string): JudgeDefinition | undefined {
  return judges.get(id);
}

export function listJudges(): JudgeDefinition[] {
  return Array.from(judges.values());
}

/** 测试用：清空已登记判定（保留调用方按需重新 import/register）。 */
export function resetJudgeRegistryForTests(): void {
  judges.clear();
}
