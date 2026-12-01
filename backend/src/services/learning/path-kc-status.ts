/**
 * 路径知识图谱（KC）生成状态——诚实降级的单一口径（2026-12-01）。
 *
 * 背景：path-kc-mapping 是 best-effort，失败只写日志，阶段/路径仍报 succeeded。
 * 实测出现「阶段设计 29 分钟后成功，但 KC 四次超时，图谱只剩 1 个节点」——
 * 学习台/管理端看到的是完整路径，复习与证据密度却建立在残缺 KC 上。
 *
 * 这里只做纯投影：读 aiPromptTemplate 里已有的 `_generation.kcMapping` 与 `kcAnnotation`，
 * 不新增表、不改生成链；生成侧负责把 degraded / error 落进模板。
 */
export type PathKcStatus = 'complete' | 'degraded' | 'skipped' | null;
export type PathKcDeclaredStatus = 'succeeded' | 'degraded' | 'skipped' | 'pending' | null;

export interface PathKcStatusView {
  status: PathKcStatus;
  /** 模板里显式声明的原始状态，供排查「为什么被判 degraded」 */
  declared: PathKcDeclaredStatus;
  /** kcAnnotation 是否存在（有标注但状态缺失的历史路径按 complete 处理） */
  hasAnnotation: boolean;
  /** byStage 已覆盖的阶段数；无 byStage 时为 0 */
  annotatedStages: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/**
 * 解析路径 KC 状态。
 *
 * - `_generation.kcMapping='degraded'` → degraded（生成时明确失败/空输出）
 * - `='succeeded'` 或存在 kcAnnotation → complete
 * - `='skipped'` 但有任务 → degraded（有课却没有图谱，属于静默缺口）
 * - `='skipped'` 且无任务 → skipped（还没设计出课，不报故障）
 * - 无声明且无标注 → null（历史路径未知，不臆造状态）
 */
export function resolvePathKcStatus(template: unknown, taskCount: number): PathKcStatusView {
  const record = asRecord(template);
  if (!record) {
    return { status: null, declared: null, hasAnnotation: false, annotatedStages: 0 };
  }
  const generation = asRecord(record._generation);
  const annotation = asRecord(record.kcAnnotation);
  const byStage = asRecord(annotation?.byStage);
  const annotatedStages = byStage ? Object.keys(byStage).length : 0;
  const hasAnnotation = Boolean(annotation);
  const rawDeclared = generation?.kcMapping;
  const declared: PathKcDeclaredStatus = rawDeclared === 'succeeded'
    || rawDeclared === 'degraded'
    || rawDeclared === 'skipped'
    || rawDeclared === 'pending'
    ? rawDeclared
    : null;

  let status: PathKcStatus;
  if (declared === 'degraded') {
    status = 'degraded';
  } else if (declared === 'succeeded') {
    status = 'complete';
  } else if (declared === 'skipped') {
    status = taskCount > 0 ? 'degraded' : 'skipped';
  } else if (declared === 'pending') {
    status = taskCount > 0 ? 'degraded' : null;
  } else {
    status = hasAnnotation && taskCount > 0 ? 'complete' : null;
  }

  return { status, declared, hasAnnotation, annotatedStages };
}
