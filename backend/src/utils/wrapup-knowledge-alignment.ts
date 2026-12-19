/**
 * wrapup 知识点的平台口径对齐（2026-12-19 LLM-CLASS-02）。
 * 置在 utils 中性层：services（读/写侧对齐）与 skills（wrapup 生产者）都可 import，
 * 不再新增 service↔skills 的跨层依赖边（skills-services-coupling 棘轮）。
 */

export function formatKnowledgeSummary(value: unknown): string {
  if (!Array.isArray(value)) return '';
  const items = value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object');
  const namesBy = (status: string) => items
    .filter((item) => item.status === status && typeof item.name === 'string' && item.name.trim())
    .map((item) => String(item.name).trim())
    .slice(0, 5);
  const mastered = namesBy('mastered');
  const learning = items
    .filter((item) => ['learning', 'review', 'pending'].includes(String(item.status)))
    .map((item) => (typeof item.name === 'string' ? item.name.trim() : ''))
    .filter(Boolean)
    .slice(0, 5);
  return [
    mastered.length ? `已掌握：${mastered.join('、')}` : '',
    learning.length ? `仍在学：${learning.join('、')}` : '',
  ].filter(Boolean).join('；') || (items.length === 0 ? '本节暂无可评估的知识点。' : '');
}

/**
 * 知识点口径对齐（2026-12-19 LLM-CLASS-02）：`wrapup.summary.knowledgeItems` 是模型自由产出，
 * 而评估页的「x/y 已学会」、`wrapup.progress`、后续课堂都以 `session.knowledgeState`（平台知识看板）
 * 为权威事实源。模型自报 mastered、平台仍 learning（如 88% 未达晋升阈值）时，同一屏会同时出现
 * 「0/1 已学会」与「已学会」，还会多出一个不在看板里的幽灵点（不进分母）。
 *
 * 单一事实源：条目顺序 / 状态 / 进度一律取平台看板；同名条目的模型证据原样保留（不丢真实性），
 * 看板里没有的模型独有点移出列表；`knowledgeSummary` 同步由对齐后的条目确定性重建。
 * 不修改入参；平台看板为空（零证据/旧数据）时原样返回，避免把空错误当成口径。
 */
export type KnowledgeSummaryLike = {
  knowledgeItems: Array<{ name: string; status: string; progress: number; evidence: string }>;
  knowledgeSummary: string;
};

export function alignKnowledgeSummaryToPlatformState<T extends KnowledgeSummaryLike>(
  summary: T,
  knowledgePoints: Array<{ name?: unknown; status?: unknown; progress?: unknown }> | null | undefined,
): { summary: T; changed: boolean; corrected: string[]; dropped: string[] } {
  const points = (Array.isArray(knowledgePoints) ? knowledgePoints : [])
    .filter((point) => point && typeof point.name === 'string' && point.name.trim());
  if (
    !summary
    || !Array.isArray((summary as { knowledgeItems?: unknown }).knowledgeItems)
    || points.length === 0
  ) {
    return { summary, changed: false, corrected: [], dropped: [] };
  }
  const normalizeName = (value: unknown): string => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const modelItems = summary.knowledgeItems;
  const modelByKey = new Map<string, KnowledgeSummaryLike['knowledgeItems'][number]>();
  for (const item of modelItems) {
    const key = normalizeName(item?.name);
    if (key && !modelByKey.has(key)) modelByKey.set(key, item);
  }
  const platformKeys = new Set<string>();
  const corrected: string[] = [];
  const knowledgeItems = points.map((point) => {
    const name = String(point.name).trim();
    const key = normalizeName(name);
    platformKeys.add(key);
    const status = String(point.status || 'learning');
    const progress = Number.isFinite(Number(point.progress)) ? Number(point.progress) : 0;
    const modelItem = modelByKey.get(key);
    if (modelItem) {
      if (modelItem.status !== status || Number(modelItem.progress) !== progress) corrected.push(name);
      return { ...modelItem, name, status, progress };
    }
    // 平台看板有、模型摘要漏掉的点：补一条平台事实条目（证据不编造学员原话，只陈述看板记录）
    corrected.push(name);
    return { name, status, progress, evidence: `本节课堂已记录该知识点的学习进度（${progress}%）。` };
  });
  const dropped = modelItems
    .filter((item) => !platformKeys.has(normalizeName(item?.name)))
    .map((item) => String(item?.name ?? '').trim())
    .filter(Boolean);
  const knowledgeSummary = formatKnowledgeSummary(knowledgeItems);
  const next = { ...summary, knowledgeItems, knowledgeSummary } as T;
  const changed = corrected.length > 0 || dropped.length > 0 || knowledgeSummary !== summary.knowledgeSummary;
  return { summary: changed ? next : summary, changed, corrected, dropped };
}

