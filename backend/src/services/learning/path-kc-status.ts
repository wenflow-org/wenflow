/**
 * 路径知识图谱（KC）生成状态——诚实降级的单一口径（2026-12-01）。
 *
 * 背景：path-kc-mapping 是 best-effort，失败只写日志，阶段/路径仍报 succeeded。
 * 实测出现「阶段设计 29 分钟后成功，但 KC 四次超时，图谱只剩 1 个节点」——
 * 学习台/管理端看到的是完整路径，复习与证据密度却建立在残缺 KC 上。
 *
 * 这里只做纯投影：读 aiPromptTemplate 里已有的 `_generation.kcMapping` 与 `kcAnnotation`，
 * 不新增表、不改生成链；生成侧负责把 degraded / error 落进模板。
 *
 * 2026-12-02 收紧「complete」：此前只判「有声明 / 有标注对象」，`kcAnnotation` 非空即 complete——
 * 但标注可能只有 conceptKcs、`taskKcLinks` 全是没有 taskId 的悬空链接（写侧按 taskKey 绑定时
 * 匹配不到会原样保留），运行时 resolveTaskKcsFromPath 按 taskId/标题兜不到就返回空：
 * 页面说图谱完整，任务实际没有 KC。现在 complete 必须同时满足「有 KC 节点 + 有已绑定 taskId
 * 的链接」，其余有任务却不可用的情形一律 degraded（诚实降级）。
 */
export type PathKcStatus = 'complete' | 'degraded' | 'skipped' | null;
export type PathKcDeclaredStatus = 'succeeded' | 'degraded' | 'skipped' | 'pending' | null;

export interface PathKcStatusView {
  status: PathKcStatus;
  /** 模板里显式声明的原始状态，供排查「为什么被判 degraded」 */
  declared: PathKcDeclaredStatus;
  /** kcAnnotation 是否存在（存在但不可用 → degraded，见 usable 判定） */
  hasAnnotation: boolean;
  /** byStage 已覆盖的阶段数；无 byStage 时为 0 */
  annotatedStages: number;
  /** 标注里的 KC 节点数（kcGraph.nodes，旧标注回落 conceptKcs[].kcs[]） */
  kcNodeCount: number;
  /** 真正绑定了 subtask 的链接数（taskKcLinks 里带 taskId 的行） */
  boundLinkCount: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** KC 节点数：新标注看 kcGraph.nodes，旧标注（无图）回落到 conceptKcs 内嵌 kcs。 */
function countKcNodes(annotation: Record<string, unknown> | null): number {
  const graph = asRecord(annotation?.kcGraph);
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  if (nodes.length > 0) return nodes.length;
  const groups = Array.isArray(annotation?.conceptKcs) ? annotation.conceptKcs : [];
  let count = 0;
  for (const group of groups) {
    const kcs = Array.isArray((group as Record<string, unknown>)?.kcs)
      ? (group as Record<string, unknown>).kcs as unknown[]
      : [];
    count += kcs.length;
  }
  return count;
}

/** 已绑定链接数：只有写了 taskId（写侧按 taskKey 成功绑定）的链接运行时能命中任务。 */
function countBoundLinks(annotation: Record<string, unknown> | null): number {
  const links = Array.isArray(annotation?.taskKcLinks) ? annotation.taskKcLinks : [];
  return links.filter((link) => {
    const taskId = (link as Record<string, unknown>)?.taskId;
    return typeof taskId === 'string' && taskId.trim().length > 0;
  }).length;
}

/**
 * 解析路径 KC 状态。
 *
 * - `_generation.kcMapping='degraded'` → degraded（生成时明确失败/空输出）
 * - `='succeeded'` → 标注真的可用（有 KC 节点 + 有已绑定 taskId 的链接）才 complete；
 *   有任务却不可用 → degraded（"非空但悬空"不再冒充完整）
 * - `='skipped'` 但有任务 → degraded（有课却没有图谱，属于静默缺口）
 * - `='skipped'` 且无任务 → skipped（还没设计出课，不报故障）
 * - 无声明：可用标注 → complete；有任务但不可用 → degraded；否则 null（历史未知，不臆造）
 */
export function resolvePathKcStatus(template: unknown, taskCount: number): PathKcStatusView {
  const record = asRecord(template);
  const empty: PathKcStatusView = {
    status: null, declared: null, hasAnnotation: false, annotatedStages: 0, kcNodeCount: 0, boundLinkCount: 0,
  };
  if (!record) return empty;
  const generation = asRecord(record._generation);
  const annotation = asRecord(record.kcAnnotation);
  const byStage = asRecord(annotation?.byStage);
  const annotatedStages = byStage ? Object.keys(byStage).length : 0;
  const hasAnnotation = Boolean(annotation);
  const kcNodeCount = countKcNodes(annotation);
  const boundLinkCount = countBoundLinks(annotation);
  const rawDeclared = generation?.kcMapping;
  const declared: PathKcDeclaredStatus = rawDeclared === 'succeeded'
    || rawDeclared === 'degraded'
    || rawDeclared === 'skipped'
    || rawDeclared === 'pending'
    ? rawDeclared
    : null;
  const hasTasks = taskCount > 0;
  // 可用 = 有节点且有真正绑定到任务的链接；任一为空都算「标注在、但运行时接不上」。
  const usable = hasTasks && kcNodeCount > 0 && boundLinkCount > 0;

  let status: PathKcStatus;
  if (declared === 'degraded') {
    status = 'degraded';
  } else if (declared === 'succeeded') {
    status = usable ? 'complete' : (hasTasks ? 'degraded' : null);
  } else if (declared === 'skipped') {
    status = hasTasks ? 'degraded' : 'skipped';
  } else if (declared === 'pending') {
    status = hasTasks ? 'degraded' : null;
  } else {
    status = usable ? 'complete' : (hasAnnotation && hasTasks ? 'degraded' : null);
  }

  return { status, declared, hasAnnotation, annotatedStages, kcNodeCount, boundLinkCount };
}
