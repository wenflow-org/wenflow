/**
 * 任务认知负荷（subtasks.cognitiveLoad）的确定性推导（2026-12-23）。
 *
 * 背景：这一列只有 schema 默认值 'medium'，写入侧从不赋值——255 例扫测里所有任务的
 * cognitiveLoad 恒为 medium，下游「按负荷排课/降级」等于没有输入。
 *
 * 这里**不新增 LLM 字段**（提示词契约不动），只用生成期已有且可信的三项推导：
 * - cognitiveLevel：Bloom 层级（remember → create），是最直接的负荷信号；
 * - knowledgeType：procedural 比 factual 多一层操作负担；
 * - estimatedMinutes：同一层级下，单次坐姿越长负荷越高。
 * 输出严格限定在 schema 允许的三档（low / medium / high）。
 */

export type TaskCognitiveLoad = 'low' | 'medium' | 'high';

const LEVEL_SCORE: Record<string, number> = {
  remember: 1,
  understand: 2,
  apply: 3,
  analyze: 4,
  evaluate: 5,
  create: 5,
};

const KNOWLEDGE_BONUS: Record<string, number> = {
  factual: 0,
  conceptual: 0,
  procedural: 1,
  metacognitive: 1,
};

/** 分钟档位加成：≤20 短步子、20–40 常规、>40 长时间连续处理。 */
function minutesBonus(minutes: number): number {
  if (!Number.isFinite(minutes) || minutes <= 0) return 0;
  if (minutes <= 20) return 0;
  if (minutes <= 40) return 0.5;
  return 1;
}

/**
 * 推导单任务的认知负荷档位。
 * 评分区间：Bloom 1–5 + 知识类型 0–1 + 时长 0–1 = 1–7。
 * <2.5 → low；≤4.5 → medium；更高 → high。
 * 三者都缺失时返回 null（由调用方保持 schema 默认，不猜）。
 */
export function resolveTaskCognitiveLoad(input: {
  cognitiveLevel?: string | null;
  knowledgeType?: string | null;
  estimatedMinutes?: number | null;
}): TaskCognitiveLoad | null {
  const level = String(input.cognitiveLevel || '').trim().toLowerCase();
  const knowledge = String(input.knowledgeType || '').trim().toLowerCase();
  const minutes = Number(input.estimatedMinutes);
  const hasLevel = Object.prototype.hasOwnProperty.call(LEVEL_SCORE, level);
  const hasKnowledge = Object.prototype.hasOwnProperty.call(KNOWLEDGE_BONUS, knowledge);
  const hasMinutes = Number.isFinite(minutes) && (minutes as number) > 0;
  if (!hasLevel && !hasKnowledge && !hasMinutes) return null;

  // 缺 Bloom 层级时按 understand 起步：生成期绝大多数任务都在这条线上，不虚高也不虚低
  const base = hasLevel ? LEVEL_SCORE[level] : 2;
  const score = base + (hasKnowledge ? KNOWLEDGE_BONUS[knowledge] : 0) + minutesBonus(hasMinutes ? (minutes as number) : 0);
  if (score < 2.5) return 'low';
  if (score <= 4.5) return 'medium';
  return 'high';
}
