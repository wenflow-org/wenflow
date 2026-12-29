/**
 * 重排快照与回退（2026-09-29，R8 / 用户拍板选项 B：快照 + 一键回退）
 *
 * 背景：重规划此前只有 overwrite 模式（new_version 抛 PATH_VERSIONING_NOT_SUPPORTED），
 * 调整后旧安排永久消失——用户无法对比、无法后悔（doc/local/overnight-20260928 审核实证）。
 * 完整路径版本化（版本链/进度迁移/前后对比 UI）成本高且引入指针与统计口径难题；
 * 本模块提供轻量替代：重排前把**范围内阶段的完整内容**存成快照（含任务原文），
 * 用户可一键回退到重排前。
 *
 * 存储：写进 learning_paths.aiPromptTemplate.replanSnapshots（LIFO，最多 KEEP_LATEST_SNAPSHOTS 条）。
 * 理由：① 免 schema 迁移；② 与重排同一 JSON 列，写路径已在维护该列，读取方对未知键宽容；
 * ③ 快照体量与模板同量级（只存被重排阶段，不含全部路径）。
 *
 * 回退语义（保守优先，不倒退学习进度）：
 * - 删除：当前存在但快照没有的任务（= 重排新增）；
 * - 恢复：快照里的任务按原 id upsert（原文/分钟/顺序/概念绑定全部回原值）；
 * - **进度保护**：若某任务现在是 completed，回退不把它退回 todo（学过的不倒退）；
 * - 阶段元数据（title/description/goal/estimatedHours/概念绑定）回原值；
 * - 路径总时按回退后任务分钟重新汇总。
 */

import { taskMinutesToDisplayHours } from '../learning.helpers';

/** 宽松行类型：入参来自 Prisma 查询结果与 JSON 模板，字段按需取值并显式收敛 */
type LooseRow = Record<string, unknown>;

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}
function asNumberOrNull(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function asNumberOr(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function asIsoOrNull(v: unknown): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** 快照里的任务原文（还原所需全部字段；与 subtasks 表列对齐） */
export interface ReplanTaskSnapshot {
  id: string;
  title: string;
  description: string | null;
  taskType: string;
  estimatedMinutes: number;
  acceptanceCriteria: string | null;
  order: number;
  status: string;
  completedAt: string | null;
  rating: number | null;
  feedback: string | null;
  cognitiveLoad: string;
  cognitiveLevel: string | null;
  coreConcept: string | null;
  linkedConceptId: string | null;
  linkedConceptName: string | null;
  conceptId: string | null;
  knowledgeType: string | null;
  displayLabel: string | null;
  transferable: boolean | null;
  learningObjectives: string | null;
  annotationConfidence: number | null;
}

export interface ReplanMilestoneSnapshot {
  id: string;
  stageNumber: number;
  title: string;
  description: string | null;
  goal: string | null;
  estimatedHours: number | null;
  status: string;
  order: number;
  coreConceptId: string | null;
  coreConceptName: string | null;
  conceptId: string | null;
  subtasks: ReplanTaskSnapshot[];
}

export interface ReplanSidecarsSnapshot {
  materialRefs?: Record<string, unknown[]>;
  misconceptionHints?: Record<string, unknown[]>;
  taskMaterials?: Record<string, string>;
  kcCriteria?: Record<string, Array<{ id: string; text: string }>>;
  taskAdjustability?: Record<string, string>;
  taskKcLinks?: unknown[];
  /** 重排前各快照阶段的 kcAnnotation.byStage[String(stage)] 原值；null=原本无该阶段快照（回退时删除） */
  kcByStage?: Record<string, unknown>;
  /** 重排前 kcAnnotation 是否已有 byStage；false=v1 无阶段快照（回退时一并移除合并产生的 legacy/byStage/version） */
  kcHadByStage?: boolean;
  /** 重排前各快照阶段的 stageDesigns['stage-N'] 原值；null=原本无该设计（回退时删除） */
  stageDesigns?: Record<string, unknown>;
  /** 重排前 _generation.stageDesign 原值；null=原本无该键（回退时删除） */
  generationStageDesign?: string | null;
}

export interface PathReplanContentSnapshot {
  id: string;
  pathId: string;
  createdAt: string;
  reason: string | null;
  triggerSource: string | null;
  mode: string;
  fromStageNumber: number | null;
  stageNumbers: number[];
  /** 重排前的任务 id 全集（回退时判定「哪些是新增」的基准） */
  priorTaskIds: string[];
  /** 重排前被覆盖任务对应的 sidecar 快照（回退时同步还原） */
  sidecars?: ReplanSidecarsSnapshot;
  pathEstimatedHours: number | null;
  milestones: ReplanMilestoneSnapshot[];
}

/** 模板里保留的快照条数上限（LIFO，防 JSON 列无限膨胀） */
export const KEEP_LATEST_SNAPSHOTS = 5;

function toTaskSnapshot(t: LooseRow): ReplanTaskSnapshot {
  return {
    id: String(t.id ?? ''),
    title: asString(t.title) ?? '',
    description: asString(t.description),
    taskType: asString(t.taskType) ?? 'practice',
    estimatedMinutes: asNumberOr(t.estimatedMinutes, 0),
    acceptanceCriteria: asString(t.acceptanceCriteria),
    order: asNumberOr(t.order, 0),
    status: asString(t.status) ?? 'todo',
    completedAt: asIsoOrNull(t.completedAt),
    rating: asNumberOrNull(t.rating),
    feedback: asString(t.feedback),
    cognitiveLoad: asString(t.cognitiveLoad) ?? 'medium',
    cognitiveLevel: asString(t.cognitiveLevel),
    coreConcept: asString(t.coreConcept),
    linkedConceptId: asString(t.linkedConceptId),
    linkedConceptName: asString(t.linkedConceptName),
    conceptId: asString(t.conceptId),
    knowledgeType: asString(t.knowledgeType),
    displayLabel: asString(t.displayLabel),
    transferable: typeof t.transferable === 'boolean' ? t.transferable : null,
    learningObjectives: asString(t.learningObjectives),
    annotationConfidence: asNumberOrNull(t.annotationConfidence),
  };
}

function toMilestoneSnapshot(m: LooseRow): ReplanMilestoneSnapshot {
  const subtasks = Array.isArray(m.subtasks) ? (m.subtasks as LooseRow[]) : [];
  return {
    id: String(m.id ?? ''),
    stageNumber: asNumberOr(m.stageNumber, 0),
    title: asString(m.title) ?? '',
    description: asString(m.description),
    goal: asString(m.goal),
    estimatedHours: asNumberOrNull(m.estimatedHours),
    status: asString(m.status) ?? 'locked',
    order: asNumberOr(m.order, 0),
    coreConceptId: asString(m.coreConceptId),
    coreConceptName: asString(m.coreConceptName),
    conceptId: asString(m.conceptId),
    subtasks: subtasks.map(toTaskSnapshot),
  };
}

const SIDECAR_BY_TASK_KEYS = [
  'materialRefs',
  'misconceptionHints',
  'taskMaterials',
  'kcCriteria',
  'taskAdjustability',
] as const;

type SidecarByTaskKey = (typeof SIDECAR_BY_TASK_KEYS)[number];

function pickByTaskSubset(
  container: unknown,
  allowedIds: Set<string>,
): Record<string, unknown> | undefined {
  if (!container || typeof container !== 'object' || Array.isArray(container)) return undefined;
  const byTask = (container as { byTask?: unknown }).byTask;
  if (!byTask || typeof byTask !== 'object' || Array.isArray(byTask)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [id, val] of Object.entries(byTask as Record<string, unknown>)) {
    if (allowedIds.has(id)) out[id] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function captureSidecarsSnapshot(
  template: Record<string, unknown> | null | undefined,
  priorTaskIds: string[],
  stageNumbers: number[],
): ReplanSidecarsSnapshot | undefined {
  if (!template) return undefined;
  const sidecars: ReplanSidecarsSnapshot = {};
  if (priorTaskIds.length > 0) {
    const idSet = new Set(priorTaskIds);
    for (const key of SIDECAR_BY_TASK_KEYS) {
      const subset = pickByTaskSubset(template[key], idSet);
      if (subset) {
        (sidecars as Record<string, unknown>)[key] = subset;
      }
    }
    const kcAnnotation = isRecord(template.kcAnnotation) ? template.kcAnnotation : null;
    if (kcAnnotation && Array.isArray(kcAnnotation.taskKcLinks)) {
      const links = kcAnnotation.taskKcLinks.filter((link) => {
        const taskId = link && typeof link === 'object' ? (link as { taskId?: unknown }).taskId : null;
        return typeof taskId === 'string' && idSet.has(taskId);
      });
      if (links.length > 0) sidecars.taskKcLinks = links;
    }
  }
  // D2-02：阶段级 sidecar（KC 阶段快照 / 阶段设计 / 生成状态）也随快照保存，
  // 回退时才能与任务级 sidecar 对称还原，而不是只回滚任务却留下重排后的 KC/设计。
  if (stageNumbers.length > 0) {
    const kcAnnotation = isRecord(template.kcAnnotation) ? template.kcAnnotation : null;
    const byStage = kcAnnotation && isRecord(kcAnnotation.byStage) ? kcAnnotation.byStage : null;
    const kcByStage: Record<string, unknown> = {};
    for (const stage of stageNumbers) {
      const key = String(stage);
      kcByStage[key] = byStage && hasOwn(byStage, key) ? byStage[key] : null;
    }
    sidecars.kcByStage = kcByStage;
    sidecars.kcHadByStage = !!byStage;

    const stageDesigns = isRecord(template.stageDesigns) ? template.stageDesigns : null;
    const savedDesigns: Record<string, unknown> = {};
    for (const stage of stageNumbers) {
      const key = `stage-${stage}`;
      savedDesigns[key] = stageDesigns && hasOwn(stageDesigns, key) ? stageDesigns[key] : null;
    }
    sidecars.stageDesigns = savedDesigns;

    const generation = isRecord(template._generation) ? template._generation : null;
    sidecars.generationStageDesign = generation && typeof generation.stageDesign === 'string'
      ? generation.stageDesign
      : null;
  }
  return Object.keys(sidecars).length > 0 ? sidecars : undefined;
}

/**
 * D2-02：按剩余 byStage 重算顶层 conceptKcs / kcGraph。
 * 合并口径与 kc-annotation.ts 的 mergeKcStageAnnotation 一致：conceptKcs 按 conceptId 归并、
 * kcs 按 kcId 并集（后出现覆盖、缺 truthCard 时保留前值）；扁平项按 kcId 并集；
 * kcGraph.nodes 按 kcId、edges 按 from->to:type 去重。这样回退删除某阶段后，
 * 顶层不会继续残留只属于被回退设计的 KC/节点/边。
 */
function rebuildKcTopLevelFromByStage(kcObj: Record<string, unknown>, byStage: Record<string, unknown>): void {
  const annotations = Object.values(byStage).filter(isRecord);
  if (annotations.length === 0) {
    delete kcObj.conceptKcs;
    delete kcObj.kcGraph;
    return;
  }
  const byConcept = new Map<string, Record<string, unknown>>();
  const flatByKc = new Map<string, Record<string, unknown>>();
  for (const annotation of annotations) {
    const items = Array.isArray(annotation.conceptKcs) ? annotation.conceptKcs : [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      const conceptId = String(item.conceptId ?? '');
      if (!conceptId) {
        const kcId = String(item.kcId ?? item.name ?? '');
        if (kcId) flatByKc.set(kcId, item);
        continue;
      }
      const existing = byConcept.get(conceptId);
      if (!existing) {
        byConcept.set(conceptId, { ...item, kcs: Array.isArray(item.kcs) ? [...item.kcs] : [] });
        continue;
      }
      const kcMap = new Map<string, unknown>();
      for (const kc of [
        ...(Array.isArray(existing.kcs) ? existing.kcs : []),
        ...(Array.isArray(item.kcs) ? item.kcs : []),
      ]) {
        if (!isRecord(kc)) continue;
        const kcId = String(kc.kcId ?? kc.name ?? '');
        if (!kcId) continue;
        const previous = kcMap.get(kcId);
        const previousRecord = isRecord(previous) ? previous : undefined;
        const nextKc = previousRecord && previousRecord.truthCard && !kc.truthCard
          ? { ...kc, truthCard: previousRecord.truthCard }
          : kc;
        kcMap.set(kcId, nextKc);
      }
      byConcept.set(conceptId, { ...existing, ...item, kcs: Array.from(kcMap.values()) });
    }
  }
  kcObj.conceptKcs = [...byConcept.values(), ...flatByKc.values()];

  const nodeMap = new Map<string, Record<string, unknown>>();
  const edgeMap = new Map<string, Record<string, unknown>>();
  for (const annotation of annotations) {
    const graph = isRecord(annotation.kcGraph) ? annotation.kcGraph : null;
    if (!graph) continue;
    for (const node of Array.isArray(graph.nodes) ? graph.nodes : []) {
      if (!isRecord(node)) continue;
      const kcId = String(node.kcId ?? '');
      if (kcId) nodeMap.set(kcId, node);
    }
    for (const edge of Array.isArray(graph.edges) ? graph.edges : []) {
      if (!isRecord(edge)) continue;
      edgeMap.set(`${edge.from ?? ''}->${edge.to ?? ''}:${edge.type ?? ''}`, edge);
    }
  }
  kcObj.kcGraph = {
    ...(isRecord(kcObj.kcGraph) ? kcObj.kcGraph : {}),
    nodes: Array.from(nodeMap.values()),
    edges: Array.from(edgeMap.values()),
  };
}

/** 回退阶段级 sidecar：stageDesigns['stage-N'] / _generation.stageDesign / kcAnnotation.byStage + 顶层重算。 */
function restoreStageLevelSidecars(
  next: Record<string, unknown>,
  saved: ReplanSidecarsSnapshot | undefined,
): void {
  if (!saved) return;
  if (saved.stageDesigns && isRecord(saved.stageDesigns)) {
    const existing = isRecord(next.stageDesigns) ? { ...next.stageDesigns } : {};
    for (const [key, value] of Object.entries(saved.stageDesigns)) {
      if (value === null || value === undefined) delete existing[key];
      else existing[key] = value;
    }
    if (Object.keys(existing).length > 0) next.stageDesigns = existing;
    else delete next.stageDesigns;
  }
  if (hasOwn(saved as Record<string, unknown>, 'generationStageDesign')) {
    const generation = isRecord(next._generation) ? { ...next._generation } : {};
    if (saved.generationStageDesign === null || saved.generationStageDesign === undefined) delete generation.stageDesign;
    else generation.stageDesign = saved.generationStageDesign;
    if (Object.keys(generation).length > 0) next._generation = generation;
    else delete next._generation;
  }
  if (saved.kcByStage && isRecord(saved.kcByStage)) {
    const kcObj = isRecord(next.kcAnnotation) ? { ...next.kcAnnotation } : {};
    const byStage = isRecord(kcObj.byStage) ? { ...kcObj.byStage } : {};
    for (const [stageKey, value] of Object.entries(saved.kcByStage)) {
      if (value === null || value === undefined) delete byStage[stageKey];
      else byStage[stageKey] = value;
    }
    const remainingKeys = Object.keys(byStage);
    const nonLegacyKeys = remainingKeys.filter((key) => key !== 'legacy');
    if (saved.kcHadByStage === false && nonLegacyKeys.length === 0) {
      // 重排前是 v1 标注（无 byStage）：合并时生成的 byStage.legacy 只是旧整包存档，
      // 回退后按 legacy 还原顶层并整体移除 byStage/version，保持与重排前同形。
      rebuildKcTopLevelFromByStage(kcObj, byStage);
      delete kcObj.byStage;
      delete kcObj.version;
    } else if (remainingKeys.length > 0) {
      kcObj.byStage = byStage;
      kcObj.version = 2;
      rebuildKcTopLevelFromByStage(kcObj, byStage);
    } else {
      delete kcObj.byStage;
      delete kcObj.version;
      delete kcObj.conceptKcs;
      delete kcObj.kcGraph;
    }
    if (Object.keys(kcObj).length > 0) next.kcAnnotation = kcObj;
    else delete next.kcAnnotation;
  }
}

/** 回退时清理新增任务 sidecar 并恢复快照中保存的旧任务 sidecar。 */
export function restoreSidecarsOnTemplate(
  freshTemplate: Record<string, unknown>,
  snapshot: PathReplanContentSnapshot,
  deletedTaskIds: string[],
): Record<string, unknown> {
  const deletedSet = new Set(deletedTaskIds);
  const next: Record<string, unknown> = { ...freshTemplate };
  const saved = snapshot.sidecars;

  for (const key of SIDECAR_BY_TASK_KEYS) {
    const container = next[key];
    const savedMap = saved?.[key as SidecarByTaskKey] as Record<string, unknown> | undefined;
    const hasContainer = !!container && typeof container === 'object' && !Array.isArray(container);
    if (!hasContainer && !savedMap) continue;
    const rawByTask = hasContainer ? (container as { byTask?: unknown }).byTask : undefined;
    const merged: Record<string, unknown> =
      rawByTask && typeof rawByTask === 'object' && !Array.isArray(rawByTask)
        ? { ...(rawByTask as Record<string, unknown>) }
        : {};
    for (const delId of deletedSet) delete merged[delId];
    if (savedMap) {
      for (const [id, val] of Object.entries(savedMap)) merged[id] = val;
    }
    next[key] = {
      ...(hasContainer ? (container as Record<string, unknown>) : {}),
      byTask: merged,
    };
  }

  const kcAnnotation = next.kcAnnotation;
  if (
    (kcAnnotation && typeof kcAnnotation === 'object' && !Array.isArray(kcAnnotation))
    || (saved?.taskKcLinks && saved.taskKcLinks.length > 0)
  ) {
    const kcObj = kcAnnotation && typeof kcAnnotation === 'object' && !Array.isArray(kcAnnotation)
      ? { ...(kcAnnotation as Record<string, unknown>) }
      : {};
    const existingLinks = Array.isArray(kcObj.taskKcLinks) ? kcObj.taskKcLinks : [];
    const restoreIds = new Set(snapshot.priorTaskIds);
    const keptLinks = existingLinks.filter((link) => {
      const taskId = link && typeof link === 'object' ? (link as { taskId?: unknown }).taskId : null;
      if (typeof taskId !== 'string') return true;
      return !deletedSet.has(taskId) && !restoreIds.has(taskId);
    });
    const restoredLinks = Array.isArray(saved?.taskKcLinks) ? saved.taskKcLinks : [];
    kcObj.taskKcLinks = [...keptLinks, ...restoredLinks];
    next.kcAnnotation = kcObj;
  }

  restoreStageLevelSidecars(next, saved);

  return next;
}

/** 构建内容快照：milestones 需含 subtasks（按 order 升序读入） */
export function buildReplanContentSnapshot(input: {
  pathId: string;
  milestones: LooseRow[];
  reason?: string | null;
  triggerSource?: string | null;
  mode?: string | null;
  fromStageNumber?: number | null;
  pathEstimatedHours?: number | null;
  template?: Record<string, unknown> | null;
  snapshotId?: string;
  now?: Date;
}): PathReplanContentSnapshot {
  const milestones = (input.milestones || []).map(toMilestoneSnapshot);
  const priorTaskIds = milestones.flatMap((m) => m.subtasks.map((t) => t.id)).sort();
  const stageNumbers = milestones.map((m) => m.stageNumber).sort((a, b) => a - b);
  const sidecars = captureSidecarsSnapshot(input.template, priorTaskIds, stageNumbers);
  const now = input.now || new Date();
  return {
    id: input.snapshotId || `rps_${now.getTime()}_${Math.random().toString(36).slice(2, 8)}`,
    pathId: input.pathId,
    createdAt: now.toISOString(),
    reason: input.reason ?? null,
    triggerSource: input.triggerSource ?? null,
    mode: input.mode || 'overwrite',
    fromStageNumber: input.fromStageNumber ?? null,
    stageNumbers,
    priorTaskIds,
    ...(sidecars ? { sidecars } : {}),
    pathEstimatedHours: asNumberOrNull(input.pathEstimatedHours),
    milestones,
  };
}

/** 读取模板里的快照列表（宽容：非数组/坏条目一律忽略） */
export function readReplanSnapshots(
  parsedTemplate: Record<string, unknown> | null | undefined,
): PathReplanContentSnapshot[] {
  const raw = parsedTemplate?.replanSnapshots;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (s): s is PathReplanContentSnapshot =>
      !!s && typeof s === 'object'
      && typeof (s as { id?: unknown }).id === 'string'
      && Array.isArray((s as { milestones?: unknown }).milestones),
  );
}

/** 追加快照（LIFO 截断），返回新模板对象（不改入参） */
export function appendReplanSnapshot(
  parsedTemplate: Record<string, unknown> | null | undefined,
  snapshot: PathReplanContentSnapshot,
): Record<string, unknown> {
  const existing = readReplanSnapshots(parsedTemplate);
  const next = [snapshot, ...existing].slice(0, KEEP_LATEST_SNAPSHOTS);
  return { ...(parsedTemplate || {}), replanSnapshots: next };
}

/** 取最新快照（可选按 id） */
export function latestReplanSnapshot(
  parsedTemplate: Record<string, unknown> | null | undefined,
  snapshotId?: string | null,
): PathReplanContentSnapshot | null {
  const all = readReplanSnapshots(parsedTemplate);
  if (!all.length) return null;
  if (snapshotId) return all.find((s) => s.id === snapshotId) || null;
  return all[0];
}

/** 回退计划（纯函数，供 service 执行） */
export interface RollbackPlan {
  /** 需删除的任务 id（重排新增的） */
  taskIdsToDelete: string[];
  /** 需恢复/重建的快照任务（含进度保护后的最终 status） */
  tasksToRestore: ReplanTaskSnapshot[];
  /** 阶段元数据恢复目标 */
  milestonesToRestore: Array<
    Pick<ReplanMilestoneSnapshot, 'id' | 'title' | 'description' | 'goal' | 'estimatedHours' | 'coreConceptId' | 'coreConceptName' | 'conceptId'>
  >;
  /** 回退后路径总时（按恢复后任务分钟汇总） */
  pathEstimatedHoursAfter: number | null;
  warnings: string[];
}

/**
 * 计算回退计划。
 * @param snapshot          目标快照
 * @param currentMilestones 当前路径的阶段（含 subtasks）
 */
export function buildRollbackPlan(
  snapshot: PathReplanContentSnapshot,
  currentMilestones: LooseRow[],
): RollbackPlan {
  const warnings: string[] = [];
  const snapshotStageNumbers = new Set(snapshot.stageNumbers);
  const snapshotTaskIds = new Set(snapshot.priorTaskIds);

  const currentByStage = new Map<number, LooseRow>();
  for (const m of currentMilestones || []) currentByStage.set(asNumberOr(m?.stageNumber, 0), m);

  // 删除：当前阶段里不在快照 priorTaskIds 中的任务（= 本次重排新增）
  const taskIdsToDelete: string[] = [];
  for (const stageNumber of [...snapshotStageNumbers].sort((a, b) => a - b)) {
    const current = currentByStage.get(stageNumber);
    if (!current) {
      warnings.push(`阶段 ${stageNumber} 当前不存在，跳过其任务清理`);
      continue;
    }
    const tasks = Array.isArray(current.subtasks) ? (current.subtasks as LooseRow[]) : [];
    for (const t of tasks) {
      const id = String(t?.id ?? '');
      if (id && !snapshotTaskIds.has(id)) taskIdsToDelete.push(id);
    }
  }

  // 进度保护：现任务 completed 而快照非 completed → 保留 completed（不倒退）
  const liveStatusById = new Map<string, { status: string; completedAt: string | null }>();
  for (const m of currentMilestones || []) {
    const tasks = Array.isArray(m?.subtasks) ? (m.subtasks as LooseRow[]) : [];
    for (const t of tasks) {
      const id = String(t?.id ?? '');
      if (!id) continue;
      liveStatusById.set(id, { status: String(t.status ?? ''), completedAt: asIsoOrNull(t.completedAt) });
    }
  }
  let progressLocked = 0;
  const tasksToRestore = snapshot.milestones.flatMap((m) =>
    m.subtasks.map((t) => {
      const live = liveStatusById.get(t.id);
      if (live && live.status === 'completed' && t.status !== 'completed') {
        progressLocked += 1;
        return { ...t, status: 'completed', completedAt: live.completedAt || t.completedAt };
      }
      return t;
    }),
  );

  const milestonesToRestore = snapshot.milestones.map((m) => ({
    id: m.id,
    title: m.title,
    description: m.description,
    goal: m.goal,
    estimatedHours: m.estimatedHours,
    coreConceptId: m.coreConceptId,
    coreConceptName: m.coreConceptName,
    conceptId: m.conceptId,
  }));

  // 与展示口径同一换算（1 位小数，不向上取整）：回退后的路径学时同样只是任务分钟的如实汇总
  const totalMinutes = tasksToRestore.reduce((sum, t) => sum + (Number(t.estimatedMinutes) || 0), 0);
  const pathEstimatedHoursAfter = totalMinutes > 0 ? taskMinutesToDisplayHours(totalMinutes) : snapshot.pathEstimatedHours;

  if (progressLocked > 0) {
    warnings.push(`${progressLocked} 个任务已开始学习，回退保留其完成进度`);
  }

  return { taskIdsToDelete, tasksToRestore, milestonesToRestore, pathEstimatedHoursAfter, warnings };
}
