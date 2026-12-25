/**
 * P1 收口：truthCard.criteria → 任务的**内部判分判据**（不是学员可见的验收标准）。
 *
 * 任务设计（path-task-design）先于 KC 映射（path-kc-mapping）运行；truthCard 由后者产出。
 *
 * 2026-12-23 用户走查（真课实测）：这些 criteria 是**判分细则**，句子本身就是答案
 * （「能指出用户甲那条状态 200 是本地磁盘缓存命中、请求根本没发出」）。旧实现把它们
 * 拼接进 acceptanceHint，落库即 subtasks.acceptanceCriteria，路径页「学完本节」整段原样
 * 展示给学员——课前剧透答案；同阶段两个任务链同一组 KC 时，尾巴还逐字重复。
 *
 * 现在改为**写到任务对象的内部字段 kcCriteria**（不进 acceptanceHint），由持久化层落进
 * aiPromptTemplate.kcCriteria.byTask（sidecar，只有课堂与裁判读）。课堂锚本来就优先直接读
 * taskKcs[].truthCard.criteria（lesson-anchor.ts），所以教学侧的信息一点没少。
 */
import { validateTruthCard, type TruthCardV1 } from '../../../core/truth-card';
import type { KcAnnotation } from './kc-annotation';

export interface TaskLike {
  taskKey?: unknown;
  title?: unknown;
  acceptanceHint?: unknown;
  /** 内部判分判据（不给学员看）；由本模块写入，持久化层搬进 sidecar。 */
  kcCriteria?: Array<{ id: string; text: string }>;
  [key: string]: unknown;
}

interface StageOutputLike {
  subtasks?: TaskLike[];
  [key: string]: unknown;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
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
 * 把 truthCard.criteria 挂到匹配任务的 kcCriteria 上（供课堂锚与简答裁判使用）。
 * 匹配顺序：taskKey（稳定）→ taskTitle 原文（旧标注回退）。
 *
 * **不写 acceptanceHint**：那是学员在路径页看得见的「学完本节」，判据里带答案。
 */
export function applyTruthCardCriteriaToStageOutputs(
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
      const criteria: Array<{ id: string; text: string }> = [];
      const seenTexts = new Set<string>();
      for (const kcId of ids) {
        for (const criterion of cards.get(kcId)?.criteria ?? []) {
          const text = textOf(criterion?.text);
          if (!text || seenTexts.has(text)) continue;
          seenTexts.add(text);
          criteria.push({ id: textOf(criterion?.id) || `kc-${criteria.length + 1}`, text });
        }
      }
      if (criteria.length === 0) continue;
      const previous = Array.isArray(task.kcCriteria) ? task.kcCriteria : [];
      const previousKey = previous.map((item) => textOf(item?.text)).join('\u0000');
      const nextKey = criteria.map((item) => item.text).join('\u0000');
      // Idempotent：同一批 criteria 二次调用不改写（事务重试会再走一遍）
      if (previousKey === nextKey) continue;
      task.kcCriteria = criteria;
      tasksUpdated += 1;
      criteriaUsed += criteria.length;
    }
  }
  return { tasksUpdated, criteriaUsed };
}
