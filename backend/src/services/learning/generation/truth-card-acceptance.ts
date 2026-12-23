/**
 * P1 收口：truthCard.criteria → 任务验收。
 *
 * 任务设计（path-task-design）先于 KC 映射（path-kc-mapping）运行；truthCard 由后者产出。
 * 因此 KC 映射完成后，若某任务的 linkedKCs 带 truthCard，就把 truthCard.criteria 写回任务的
 * acceptanceHint（最终落 subtasks.acceptanceCriteria）。这只做字段搬运/拼接，不重判内容：
 * criteria 是 truthCard 自己声明的可判定主张，代码不增删语义。旧路径无 truthCard 时原样保留。
 *
 * 2026-12-19（GOAL-03）：此前用 KC criteria 并集「整体覆盖」acceptanceHint，同阶段共用 KC 的
 * task1/task2 最终逐字相同，path-task-design 为本节课写的动手/分析专属验收被抹掉。现在改为
 * 「保留原 hint，追加尚未出现的 KC criteria」：KC 判据仍全部在场，任务专属结果也不再丢。
 */
import { validateTruthCard, type TruthCardV1 } from '../../../core/truth-card';
import type { KcAnnotation } from './kc-annotation';

interface TaskLike {
  taskKey?: unknown;
  title?: unknown;
  acceptanceHint?: unknown;
  [key: string]: unknown;
}

interface StageOutputLike {
  subtasks?: TaskLike[];
  [key: string]: unknown;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 拼接前收掉句末标点，避免出现「……。；……」这种双重断句（原 hint 多以句号收尾）。 */
function trimTrailingPunctuation(value: string): string {
  return value.replace(/[。；;.！!？?\s]+$/u, '');
}

function linkedKcIdsOf(link: Record<string, unknown>): string[] {
  const raw = link.linkedKCs ?? link.linkedKC ?? link.kcIds ?? link.linkedKcIds ?? link.kcs;
  return Array.isArray(raw) ? raw.map((item) => textOf(item)).filter(Boolean) : [];
}

/** 取 truthCard 中可被课堂验收直接引用的 criteria；结构不完整时不参与，不猜。 */
export function truthCardCriteriaOf(raw: unknown): Array<{ id: string; text: string }> {
  const checked = validateTruthCard(raw);
  if (!checked.ok) return [];
  return checked.card.criteria.map((criterion) => ({ id: criterion.id, text: criterion.text }));
}

/** 将 KC 标注中每张 truthCard 按 kcId 建索引。 */
export function truthCardsByKcId(annotation: KcAnnotation | null | undefined): Map<string, TruthCardV1> {
  const out = new Map<string, TruthCardV1>();
  for (const group of Array.isArray(annotation?.conceptKcs) ? annotation.conceptKcs : []) {
    const kcs = Array.isArray(group?.kcs) ? group.kcs as Array<Record<string, unknown>> : [];
    for (const kc of kcs) {
      const kcId = textOf(kc?.kcId);
      if (!kcId || out.has(kcId)) continue;
      const checked = validateTruthCard(kc?.truthCard);
      if (checked.ok) out.set(kcId, checked.card);
    }
  }
  return out;
}

/**
 * 把 truthCard.criteria 写回匹配任务的 acceptanceHint：保留原 hint，追加尚未在 hint 中出现的
 * criteria（逐字去重），两者以「；」连接；原 hint 为空时行为与旧版一致（仅 criteria 并集）。
 * 匹配顺序：taskKey（稳定）→ taskTitle 原文（旧标注回退）。只改有 criteria 的任务。
 */
export function applyTruthCardAcceptanceToStageOutputs(
  stageOutputs: StageOutputLike[],
  annotation: KcAnnotation | null | undefined,
): { tasksUpdated: number; criteriaUsed: number } {
  if (!annotation || !Array.isArray(stageOutputs)) return { tasksUpdated: 0, criteriaUsed: 0 };
  const cards = truthCardsByKcId(annotation);
  if (cards.size === 0) return { tasksUpdated: 0, criteriaUsed: 0 };
  const links = Array.isArray(annotation.taskKcLinks)
    ? annotation.taskKcLinks.filter((link): link is Record<string, unknown> => !!link && typeof link === 'object')
    : [];
  let tasksUpdated = 0;
  let criteriaUsed = 0;
  for (const stage of stageOutputs) {
    for (const task of Array.isArray(stage?.subtasks) ? stage.subtasks : []) {
      const taskKey = textOf(task?.taskKey);
      const title = textOf(task?.title);
      const matched = links.filter((link) => {
        const linkKey = textOf(link.taskKey);
        if (taskKey && linkKey) return linkKey === taskKey;
        return !!title && textOf(link.taskTitle) === title;
      });
      const ids = [...new Set(matched.flatMap((link) => linkedKcIdsOf(link)))];
      const criteria = ids.flatMap((kcId) => (cards.get(kcId) ? cards.get(kcId)!.criteria.map((c) => c.text.trim()).filter(Boolean) : []));
      const unique = [...new Set(criteria)];
      if (unique.length === 0) continue;
      const legacyHint = textOf(task.acceptanceHint);
      // 原 hint 里已经逐字写到的判据不重复追加（同一 criteria 组被多 KC 引用时也已 unique）。
      const appended = unique.filter((text) => !legacyHint.includes(text));
      const next = appended.length === 0
        ? legacyHint
        : [trimTrailingPunctuation(legacyHint), ...appended.map(trimTrailingPunctuation)].filter(Boolean).join('；');
      if (textOf(task.acceptanceHint) !== next) {
        task.acceptanceHint = next;
        tasksUpdated += 1;
        criteriaUsed += unique.length;
      }
    }
  }
  return { tasksUpdated, criteriaUsed };
}
