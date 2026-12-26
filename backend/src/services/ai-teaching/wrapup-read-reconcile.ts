import { alignKnowledgeSummaryToPlatformState } from '../../utils/wrapup-knowledge-alignment';

type WrapupSummaryLike = {
  knowledgeItems: Array<{ name: string; status: string; progress: number; evidence: string }>;
  knowledgeSummary: string;
  actionPlan: string[];
  [key: string]: unknown;
};
import { isDanglingQuestionFragment, isQuestionOrRequestText, lastTeacherUtterance } from './teaching-closure';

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
  // 旧数据即使没有 messages，也要把 actionPlan 里的「待验证：」搬去 openQuestion。
  if (summary && typeof summary === 'object' && Array.isArray(summary.actionPlan)
    && Array.isArray(context?.messages) && context.messages.length > 0) {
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
  if (!Array.isArray(items)) return null;
  const pending = items.filter((item) => typeof item === 'string' && item.startsWith('待验证：'));
  if (!pending.length) return null;
  const rebuilt = lastTeacherUtterance(messages);
  const rebuiltUsable = !!rebuilt && !isDanglingQuestionFragment(rebuilt) && isQuestionOrRequestText(rebuilt);
  const first = String(pending[0] ?? '').slice('待验证：'.length).trim();
  // 2026-12-22 R19：旧数据里两类坏项都修：① 缺上下文碎句（「说说你的依据。」）；
  // ② 陈述句被误当「待验证问题」（「你刚才自己写出了系数…」）。
  const firstUsable = !!first && !isDanglingQuestionFragment(first) && isQuestionOrRequestText(first);
  const openQuestion = firstUsable
    ? first
    : (rebuiltUsable ? rebuilt! : '最后提出的问题尚未得到学员回答');
  // 2026-12-23：未答末问从 actionPlan 全部移出，改由 openQuestion 承接。
  // 旧数据里可能有多条历史「待验证：」，一并移除；只取第一条当本课末问。
  const actionPlan = items.filter((item) => !(typeof item === 'string' && item.startsWith('待验证：')));
  return { ...summary, openQuestion, actionPlan };
}
