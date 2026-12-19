import { alignKnowledgeSummaryToPlatformState } from '../../utils/wrapup-knowledge-alignment';

type WrapupSummaryLike = {
  knowledgeItems: Array<{ name: string; status: string; progress: number; evidence: string }>;
  knowledgeSummary: string;
  actionPlan: string[];
  [key: string]: unknown;
};
import { isDanglingQuestionFragment, lastTeacherUtterance } from './teaching-closure';

/**
 * 读侧收口（2026-12-19，LLM-CLASS-02 / LLM-CLASS-03）：把**历史上已落库**、口径不一致的 wrapup 投影
 * 成与学生端单一事实源一致的样子；不改库、不改首次收束/重生成写入口径。
 *
 * - 知识点：以平台知识看板（session.knowledgeState）为准重排 knowledgeItems 与 knowledgeSummary；
 * - 待验证：旧 `待验证：<续问碎句>` 用新的末问抽取补全题面（仅当原句确属缺上下文碎句时替换）。
 * 幂等：对已对齐的数据原样返回；未命中任何一条时返回原引用。
 */
export function reconcileWrapupForRead<T extends Record<string, unknown> | null | undefined>(
  wrapup: T,
  context?: {
    knowledgePoints?: unknown;
    messages?: Array<{ role?: string; content?: string }>;
  } | null,
): T {
  if (!wrapup || typeof wrapup !== 'object' || Array.isArray(wrapup)) return wrapup;
  const source = wrapup as Record<string, unknown>;
  let summary = source.summary as WrapupSummaryLike | undefined;
  let changed = false;
  if (summary && typeof summary === 'object' && Array.isArray(summary.knowledgeItems)) {
    const aligned = alignKnowledgeSummaryToPlatformState(
      summary,
      (context?.knowledgePoints as Array<{ name?: unknown; status?: unknown; progress?: unknown }> | undefined) || [],
    );
    if (aligned.changed) {
      summary = aligned.summary;
      changed = true;
    }
  }
  if (summary && typeof summary === 'object' && Array.isArray(summary.actionPlan) && Array.isArray(context?.messages)) {
    const repaired = repairLegacyClosureFollowUp(summary, context.messages);
    if (repaired) {
      summary = repaired;
      changed = true;
    }
  }
  if (!changed) return wrapup;
  return { ...source, summary } as unknown as T;
}

function repairLegacyClosureFollowUp(
  summary: WrapupSummaryLike,
  messages: Array<{ role?: string; content?: string }>,
): WrapupSummaryLike | null {
  const items = summary.actionPlan;
  if (!Array.isArray(items) || !items.some((item) => typeof item === 'string' && item.startsWith('待验证：'))) return null;
  const rebuilt = lastTeacherUtterance(messages);
  if (!rebuilt || isDanglingQuestionFragment(rebuilt)) return null;
  let changed = false;
  const actionPlan = items.map((item) => {
    if (typeof item !== 'string' || !item.startsWith('待验证：')) return item;
    const current = item.slice('待验证：'.length).trim();
    if (!isDanglingQuestionFragment(current)) return item;
    changed = true;
    return `待验证：${rebuilt}`;
  });
  return changed ? { ...summary, actionPlan } : null;
}
