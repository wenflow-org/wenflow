/**
 * KC 映射（path-kc-mapping）执行与持久化：path-task-design 全部完成后调用。
 *
 * 将认知核心与子任务分解为知识组件（KC）+ 前置依赖图，写回
 * learning_paths.aiPromptTemplate.kcAnnotation，供 teaching-turn 按 KC 粒度消费
 * （TeachingContextBuilder.resolveTaskKcsFromPath 的 taskKcs 数据源）。
 *
 * **契约事故修复（2026-09-22）**：此前这里用 `executeSkill`（返回 output 本体）
 * 却按 `executeSkillWithResult` 的 `{ success, output }` 判空，条件恒为 false——
 * KC 图每次路径生成都算完然后静默丢弃，全库 252 条路径 kcAnnotation 实测全为
 * null，"写后无读者"反变成"写没人接"。本模块统一收口到 WithResult 契约，并经
 * 注入点（callSkill/persist）可测。
 *
 * best-effort 语义（与原内联实现逐行为等价）：skill 抛错 / success:false /
 * output 为空 / 持久化失败，全部只 warn，不阻断路径生成。
 */
import prisma from '../../../config/database';
import { logger } from '../../../utils/logger';
import { executeSkillWithResult } from '../../../skills';
import type { SkillDefinition } from '../../../skills/protocol';
import { kcMapperDefinition } from '../../../skills/path-kc-mapping';
import { parsePathPromptTemplate } from '../learning.helpers';
import { conceptGraphService, type MaterializeResult } from '../../learner/concept-graph.service';

export interface KcAnnotationMilestone {
  stageNumber: number;
  title: string;
  coreConcept?: string | null;
  description?: string | null;
  goal?: string | null;
}

export interface KcAnnotationSubtask {
  title: string;
  type?: string;
  linkedConcept?: string | null;
  knowledgeType?: string | null;
  cognitiveLevel?: string | null;
  /** 精简任务描述（供 KC 标注识别具体学科实体/实验/流派） */
  description?: string | null;
  /** 精简验收线索（供 KC 标注区分学科能力与一次性步骤） */
  acceptanceHint?: string | null;
  /** 稳定键（issue #179）：随输入下发、要求模型逐字回显，落库时据它绑 subtasks.id。 */
  taskKey?: string;
}

const clipKcText = (val: unknown, max: number): string | undefined => {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim().replace(/\s+/g, ' ');
  if (!trimmed) return undefined;
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
};

/** cognitiveCore / cognitiveDesign 均可作映射输入（模块只取 prerequisiteTree 与整体透传） */
export interface KcCognitiveCoreLike {
  prerequisiteTree?: unknown;
  [key: string]: unknown;
}

/** path-kc-mapping 的 LLM 输出（契约字段 + 宽松索引签名，容忍 prompt 演进新增字段） */
export interface KcAnnotation {
  conceptKcs?: Array<Record<string, unknown>>;
  taskKcLinks?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

/** 按 key 去重合并数组（后者覆盖同 key 项）。 */
function unionByKey<T extends Record<string, unknown>>(previous: T[], incoming: T[], keyOf: (item: T) => string): T[] {
  const map = new Map<string, T>();
  for (const item of [...(Array.isArray(previous) ? previous : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    const key = keyOf(item);
    if (!key) continue;
    map.set(key, item);
  }
  return Array.from(map.values());
}

function stableKeyOf(item: unknown): string {
  if (!item || typeof item !== 'object') return '';
  const record = item as Record<string, unknown>;
  return String(record.kcId ?? record.taskTitle ?? record.conceptId ?? record.name ?? '');
}

/**
 * conceptKcs 合并（2026-11-19 审计）：同一 coreConcept 在多个阶段被再次映射时，
 * 不能整条覆盖——后一阶段只带来该阶段用到的 KC，覆盖会把前面阶段的 KC 定义清掉。
 * 按 conceptId 归并，kcs 按 kcId 并集；同 kcId 以后出现的定义为准。
 */
function mergeConceptKcs(
  previous: Array<Record<string, unknown>> | undefined,
  incoming: Array<Record<string, unknown>> | undefined,
): Array<Record<string, unknown>> {
  const byConcept = new Map<string, Record<string, unknown>>();
  // 兼容 v1 扁平形态 [{kcId,name,...}]（replan 存量与旧标注）：无 conceptId 时仍按 kcId 并集。
  const flatByKc = new Map<string, Record<string, unknown>>();
  for (const item of [...(Array.isArray(previous) ? previous : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    if (!item || typeof item !== 'object') continue;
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
      ...(Array.isArray(existing.kcs) ? existing.kcs as Array<Record<string, unknown>> : []),
      ...(Array.isArray(item.kcs) ? item.kcs as Array<Record<string, unknown>> : []),
    ]) {
      const kcId = String(kc?.kcId ?? kc?.name ?? '');
      if (kcId) {
        // P1：同 kcId 后出现定义覆盖前值时，若后值没带 truthCard，保留前值的 truthCard，
        // 避免后一阶段复用 KC 时把已生成的知识主张静默清空。
        const previous = kcMap.get(kcId) as Record<string, unknown> | undefined;
        const next = (previous && previous.truthCard && !kc?.truthCard)
          ? { ...kc, truthCard: previous.truthCard }
          : kc;
        kcMap.set(kcId, next);
      }
    }
    byConcept.set(conceptId, { ...existing, ...item, kcs: Array.from(kcMap.values()) });
  }
  return [...byConcept.values(), ...flatByKc.values()];
}

/**
 * 渐进式设计的 KC 增量合并（活的 path 批次 D3）：把**单阶段**的 path-kc-mapping 输出合并进
 * 既有标注。顶层字段（conceptKcs/taskKcLinks/kcGraph）保持与 v1 相同形状的**并集**——
 * 读侧（TeachingContextBuilder.resolveTaskKcsFromPath 按 taskTitle 匹配）零改动兼容；
 * `byStage` 额外保留每阶段快照（渐进审计与未来按阶段读取）；v1 旧标注（无 version）
 * 首次合并时整体快照进 `byStage.legacy`，避免阶段归属不明的内容被静默丢弃。
 * 合并是纯函数：幂等（同输入重复合并结果不变）、不丢其他阶段的条目。
 */
function normKcLabel(name: unknown): string {
  return typeof name === 'string'
    ? name.trim().replace(/[\s·、，。：:()（）「」『』《》\-—_]+/g, '').toLowerCase()
    : '';
}

function bigramJaccard(a: string, b: string): number {
  if (a.length < 4 || b.length < 4) return 0;
  const setA = new Set<string>();
  const setB = new Set<string>();
  for (let i = 0; i < a.length - 1; i += 1) setA.add(a.slice(i, i + 2));
  for (let i = 0; i < b.length - 1; i += 1) setB.add(b.slice(i, i + 2));
  let inter = 0;
  for (const bg of setA) if (setB.has(bg)) inter += 1;
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function isEquivalentKcLabel(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  const longer = Math.max(a.length, b.length);
  if (shorter >= 4 && (a.includes(b) || b.includes(a)) && shorter / longer >= 0.7) {
    return true;
  }
  return bigramJaccard(a, b) >= 0.58;
}

function remapCollidingStageKcs(
  previous: KcAnnotation,
  stageNumber: number,
  stageOutput: KcAnnotation,
): KcAnnotation {
  const prevNames = new Map<string, string>();
  const prevNodes = (previous.kcGraph as { nodes?: Array<{ kcId?: unknown; name?: unknown }> } | undefined)?.nodes;
  for (const node of Array.isArray(prevNodes) ? prevNodes : []) {
    const id = typeof node?.kcId === 'string' ? node.kcId.trim() : '';
    const norm = normKcLabel(node?.name);
    if (id && norm) prevNames.set(id, norm);
  }
  for (const item of Array.isArray(previous.conceptKcs) ? previous.conceptKcs : []) {
    for (const kc of Array.isArray((item as { kcs?: unknown[] })?.kcs) ? (item as { kcs: Array<{ kcId?: unknown; name?: unknown }> }).kcs : []) {
      const id = typeof kc?.kcId === 'string' ? kc.kcId.trim() : '';
      const norm = normKcLabel(kc?.name);
      if (id && norm && !prevNames.has(id)) prevNames.set(id, norm);
    }
  }

  const remap = new Map<string, string>();
  const checkCandidate = (idRaw: unknown, nameRaw: unknown) => {
    const id = typeof idRaw === 'string' ? idRaw.trim() : '';
    const norm = normKcLabel(nameRaw);
    if (!id || !norm || remap.has(id)) return;
    const prevNorm = prevNames.get(id);
    if (prevNorm) {
      // 同 ID：语义等价直接复用，语义完全不同则加阶段前缀防覆盖
      if (prevNorm === norm || prevNorm.includes(norm) || norm.includes(prevNorm)) return;
      remap.set(id, `s${stageNumber}-${id}`);
      return;
    }
    // 2026-12-11 审计修复：不同 ID 但与前序阶段某个已有 KC 高度同义（如「行变换保持列向量线性关系」
    // vs「行变换保持列间线性关系」），自动重映射到既有 kcId，避免跨阶段语义分裂。
    for (const [existingId, existingNorm] of prevNames.entries()) {
      if (isEquivalentKcLabel(existingNorm, norm)) {
        remap.set(id, existingId);
        return;
      }
    }
  };

  for (const item of Array.isArray(stageOutput.conceptKcs) ? stageOutput.conceptKcs : []) {
    for (const kc of Array.isArray((item as { kcs?: unknown[] })?.kcs) ? (item as { kcs: Array<{ kcId?: unknown; name?: unknown }> }).kcs : []) {
      checkCandidate(kc?.kcId, kc?.name);
    }
  }
  const incNodes = (stageOutput.kcGraph as { nodes?: Array<{ kcId?: unknown; name?: unknown }> } | undefined)?.nodes;
  for (const node of Array.isArray(incNodes) ? incNodes : []) {
    checkCandidate(node?.kcId, node?.name);
  }
  if (remap.size === 0) return stageOutput;

  const mapId = (id: unknown) => (typeof id === 'string' && remap.has(id.trim()) ? remap.get(id.trim())! : id);
  const nextConceptKcs = Array.isArray(stageOutput.conceptKcs)
    ? stageOutput.conceptKcs.map((item) => {
        if (!item || typeof item !== 'object') return item;
        const rawKcs = (item as { kcs?: unknown[] }).kcs;
        if (!Array.isArray(rawKcs)) return item;
        return {
          ...item,
          kcs: rawKcs.map((kc) => {
            if (!kc || typeof kc !== 'object') return kc;
            const rec = kc as Record<string, unknown>;
            const originalId = typeof rec.kcId === 'string' ? rec.kcId.trim() : '';
            const mappedId = mapId(rec.kcId);
            const truthCard = rec.truthCard && typeof rec.truthCard === 'object'
              ? (() => {
                  const card = rec.truthCard as Record<string, unknown>;
                  const nextCard: Record<string, unknown> = { ...card, kcId: mappedId };
                  // criteria id 约定为 `${kcId}.cN；kcId 被重映射时同步前缀，避免 evidence 引用旧 KC。
                  if (Array.isArray(card.criteria) && originalId && mappedId !== originalId) {
                    nextCard.criteria = card.criteria.map((criterion) => {
                      if (!criterion || typeof criterion !== 'object') return criterion;
                      const c = criterion as Record<string, unknown>;
                      const id = typeof c.id === 'string' ? c.id : '';
                      return id.startsWith(originalId + '.') ? { ...c, id: mappedId + id.slice(originalId.length) } : c;
                    });
                  }
                  return nextCard;
                })()
              : rec.truthCard;
            return {
              ...rec,
              kcId: mappedId,
              ...(truthCard ? { truthCard } : {}),
              ...(Array.isArray(rec.prerequisiteKCs)
                ? {
                    prerequisiteKCs: Array.from(
                      new Set(rec.prerequisiteKCs.map(mapId).filter((pid) => pid !== mappedId)),
                    ),
                  }
                : {}),
            };
          }),
        };
      })
    : stageOutput.conceptKcs;
  const nextTaskKcLinks = Array.isArray(stageOutput.taskKcLinks)
    ? stageOutput.taskKcLinks.map((link) => {
        if (!link || typeof link !== 'object') return link;
        const linkedKCs = (link as { linkedKCs?: unknown[] }).linkedKCs;
        return Array.isArray(linkedKCs)
          ? { ...link, linkedKCs: Array.from(new Set(linkedKCs.map(mapId))) }
          : link;
      })
    : stageOutput.taskKcLinks;
  const incGraph = stageOutput.kcGraph && typeof stageOutput.kcGraph === 'object'
    ? (stageOutput.kcGraph as Record<string, unknown>)
    : null;
  const nextGraph = incGraph
    ? {
        ...incGraph,
        ...(Array.isArray(incGraph.nodes)
          ? {
              nodes: incGraph.nodes.map((n) =>
                n && typeof n === 'object' ? { ...(n as Record<string, unknown>), kcId: mapId((n as Record<string, unknown>).kcId) } : n,
              ),
            }
          : {}),
        ...(Array.isArray(incGraph.edges)
          ? {
              edges: incGraph.edges
                .map((e) =>
                  e && typeof e === 'object'
                    ? {
                        ...(e as Record<string, unknown>),
                        from: mapId((e as Record<string, unknown>).from),
                        to: mapId((e as Record<string, unknown>).to),
                      }
                    : e,
                )
                .filter((e) => !(e && typeof e === 'object' && (e as Record<string, unknown>).from === (e as Record<string, unknown>).to)),
            }
          : {}),
      }
    : stageOutput.kcGraph;

  return {
    ...stageOutput,
    conceptKcs: nextConceptKcs,
    taskKcLinks: nextTaskKcLinks,
    kcGraph: nextGraph,
  };
}

export function mergeKcStageAnnotation(
  current: KcAnnotation | null | undefined,
  stageNumber: number,
  stageOutput: KcAnnotation
): KcAnnotation {
  const previous: KcAnnotation = current && typeof current === 'object' ? current : {};
  const resolvedStageOutput = remapCollidingStageKcs(previous, stageNumber, stageOutput);
  const previousByStage = previous.byStage && typeof previous.byStage === 'object'
    ? (previous.byStage as Record<string, KcAnnotation>)
    : {};
  const byStage: Record<string, KcAnnotation> = { ...previousByStage };
  if (previous.version !== 2 && (previous.conceptKcs?.length || previous.taskKcLinks?.length)) {
    // v1 → v2 升级：旧整包无阶段归属，快照为 legacy 供追溯（读侧并集仍含其条目）
    byStage.legacy = previous;
  }
  byStage[String(stageNumber)] = resolvedStageOutput;

  const previousGraph = previous.kcGraph && typeof previous.kcGraph === 'object'
    ? (previous.kcGraph as Record<string, unknown>)
    : {};
  const incomingGraph = resolvedStageOutput.kcGraph && typeof resolvedStageOutput.kcGraph === 'object'
    ? (resolvedStageOutput.kcGraph as Record<string, unknown>)
    : {};
  const previousNodes = Array.isArray(previousGraph.nodes) ? previousGraph.nodes as Array<Record<string, unknown>> : [];
  const incomingNodes = Array.isArray(incomingGraph.nodes) ? incomingGraph.nodes as Array<Record<string, unknown>> : [];
  const previousEdges = Array.isArray(previousGraph.edges) ? previousGraph.edges as Array<Record<string, unknown>> : [];
  const incomingEdges = Array.isArray(incomingGraph.edges) ? incomingGraph.edges as Array<Record<string, unknown>> : [];

  return {
    ...previous,
    version: 2,
    byStage,
    conceptKcs: mergeConceptKcs(previous.conceptKcs, resolvedStageOutput.conceptKcs),
    taskKcLinks: unionByKey(previous.taskKcLinks || [], resolvedStageOutput.taskKcLinks || [], (item) =>
      `${stableKeyOf(item)}::${Array.isArray(item?.linkedKCs) ? (item.linkedKCs as unknown[]).map(String).sort().join(',') : ''}`),
    kcGraph: {
      ...previousGraph,
      nodes: unionByKey(previousNodes, incomingNodes, (node) => String(node?.kcId ?? '')),
      edges: unionByKey(previousEdges, incomingEdges, (edge) =>
        `${edge.from ?? ''}->${edge.to ?? ''}:${edge.type ?? ''}`),
    },
  };
}

/** 收集一份 KC 标注里出现过的全部 kcId（v2 分组 conceptKcs / v1 扁平 conceptKcs / kcGraph.nodes / taskKcLinks）。 */
function collectKcIdsFromAnnotation(annotation: unknown, target: Set<string>): void {
  if (!annotation || typeof annotation !== 'object' || Array.isArray(annotation)) return;
  const record = annotation as Record<string, unknown>;
  for (const item of Array.isArray(record.conceptKcs) ? record.conceptKcs : []) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const nested = Array.isArray(row.kcs) ? row.kcs as Array<Record<string, unknown>> : null;
    if (nested) {
      for (const kc of nested) {
        const id = String(kc?.kcId ?? kc?.name ?? '').trim();
        if (id) target.add(id);
      }
    } else {
      const id = String(row.kcId ?? row.name ?? '').trim();
      if (id) target.add(id);
    }
  }
  const graph = record.kcGraph && typeof record.kcGraph === 'object' && !Array.isArray(record.kcGraph)
    ? record.kcGraph as Record<string, unknown>
    : null;
  for (const node of Array.isArray(graph?.nodes) ? graph.nodes as Array<Record<string, unknown>> : []) {
    const id = String(node?.kcId ?? '').trim();
    if (id) target.add(id);
  }
  // 链接里引用的 KC 也算「仍被剩余阶段使用」，避免裁剪后留下悬空 linkedKCs。
  for (const link of Array.isArray(record.taskKcLinks) ? record.taskKcLinks as Array<Record<string, unknown>> : []) {
    for (const raw of Array.isArray(link?.linkedKCs) ? link.linkedKCs as unknown[] : []) {
      const id = String(raw ?? '').trim();
      if (id) target.add(id);
    }
  }
}

/**
 * D2-05：重排删除任务后，顶层 conceptKcs / kcGraph 的并集只增不减，会残留只属于被删任务的 KC。
 * 按剩余 byStage（含 v1 升级来的 legacy）里实际出现的 kcId 裁剪顶层并集：
 *  - conceptKcs：分组形态裁 kcs 数组并丢弃空组，v1 扁平项按 kcId 保留/删除；
 *  - kcGraph.nodes：按 kcId 保留；kcGraph.edges：按剩余节点过滤（兼容无 nodes 数组时退回 kcId 集合）。
 * 没有 byStage（旧 v1 标注、未发生阶段合并）时原样返回，避免误删归属不明的存量标注。
 */
export function pruneKcAnnotationByRemainingStages(annotation: KcAnnotation): KcAnnotation {
  const byStage = annotation?.byStage;
  if (!byStage || typeof byStage !== 'object' || Array.isArray(byStage)) return annotation;
  const stageEntries = Object.values(byStage as Record<string, unknown>);
  if (stageEntries.length === 0) return annotation;
  const allowed = new Set<string>();
  for (const entry of stageEntries) collectKcIdsFromAnnotation(entry, allowed);

  const conceptKcs = Array.isArray(annotation.conceptKcs) ? annotation.conceptKcs : null;
  const graph = annotation.kcGraph && typeof annotation.kcGraph === 'object' && !Array.isArray(annotation.kcGraph)
    ? annotation.kcGraph as Record<string, unknown>
    : null;
  const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes as Array<Record<string, unknown>> : null;
  const edges = graph && Array.isArray(graph.edges) ? graph.edges as Array<Record<string, unknown>> : null;

  let removed = false;
  const nextConceptKcs = conceptKcs
    ? conceptKcs.flatMap((item) => {
        if (!item || typeof item !== 'object') return [item];
        const row = item as Record<string, unknown>;
        const nested = Array.isArray(row.kcs) ? row.kcs as Array<Record<string, unknown>> : null;
        if (nested) {
          const kept = nested.filter((kc) => {
            const id = String(kc?.kcId ?? kc?.name ?? '').trim();
            return !id || allowed.has(id);
          });
          if (kept.length !== nested.length) removed = true;
          return kept.length ? [{ ...row, kcs: kept }] : [];
        }
        const id = String(row.kcId ?? row.name ?? '').trim();
        if (id && !allowed.has(id)) {
          removed = true;
          return [];
        }
        return [item];
      })
    : undefined;
  let nextNodes = nodes;
  if (nodes) {
    nextNodes = nodes.filter((node) => {
      const id = String(node?.kcId ?? '').trim();
      return !id || allowed.has(id);
    });
    if (nextNodes.length !== nodes.length) removed = true;
  }
  const remainingNodeIds = new Set<string>();
  for (const node of nextNodes ?? []) {
    const id = String(node?.kcId ?? '').trim();
    if (id) remainingNodeIds.add(id);
  }
  const endpointAllowed = nodes ? remainingNodeIds : allowed;
  let nextEdges = edges;
  if (edges) {
    nextEdges = edges.filter((edge) => {
      const from = String(edge?.from ?? '').trim();
      const to = String(edge?.to ?? '').trim();
      return (!from || endpointAllowed.has(from)) && (!to || endpointAllowed.has(to));
    });
    if (nextEdges.length !== edges.length) removed = true;
  }
  if (!removed) return annotation;
  return {
    ...annotation,
    ...(conceptKcs ? { conceptKcs: nextConceptKcs } : {}),
    ...(graph
      ? {
          kcGraph: {
            ...graph,
            ...(nodes ? { nodes: nextNodes } : {}),
            ...(edges ? { edges: nextEdges } : {}),
          },
        }
      : {}),
  };
}

/**
 * 把 path-kc-mapping 链接绑到真实任务 id 上（issue #179）。
 *
 * path-kc-mapping 的输入里每个子任务带一个稳定键 `taskKey`，prompt 要求模型逐字回显；落库时用它查
 * 出该任务的 `subtasks.id` 并写进链接的 `taskId`。读侧（resolveTaskKcsFromPath）据此精确匹配，
 * 不再依赖会被改写的标题、也能区分同名任务。
 *
 * 纯函数、幂等：查不到 id 的链接（旧标注 / 模型漏回显 / 键不在本次运行内）原样保留，
 * 由读侧回退到标题并集；已带 taskId 的旧链接不受影响。
 */
export function bindKcLinksToSubtaskIds(
  kcAnnotation: KcAnnotation | null | undefined,
  subtaskIdByTaskKey: Map<string, string>
): KcAnnotation | null | undefined {
  const links = kcAnnotation && Array.isArray(kcAnnotation.taskKcLinks) ? kcAnnotation.taskKcLinks : null;
  if (!kcAnnotation || !links || links.length === 0) return kcAnnotation;
  return {
    ...kcAnnotation,
    taskKcLinks: links.map((link) => {
      const rawKey = link?.taskKey;
      const taskKey = typeof rawKey === 'string' ? rawKey.trim().replace(/：/g, ':') : '';
      const taskId = taskKey ? subtaskIdByTaskKey.get(taskKey) : undefined;
      return taskId ? { ...link, taskId } : link;
    }),
  };
}

/** 已解析 aiPromptTemplate 的最小视图 */
export interface KcAnnotationTemplate {
  cognitiveCore?: KcCognitiveCoreLike | null;
  cognitiveDesign?: KcCognitiveCoreLike | null;
  [key: string]: unknown;
}

/** 与 executeSkillWithResult 的返回契约对齐的最小形状（缺失即视为无输出） */
export interface KcSkillResult {
  success: boolean;
  output?: KcAnnotation | null;
  quality?: string;
  error?: unknown;
}

export interface KcAnnotationParams {
  pathId: string;
  /** 日志关联用（可选） */
  userId?: string;
  /** 已解析的 aiPromptTemplate（取 cognitiveCore / cognitiveDesign 作映射输入） */
  template: KcAnnotationTemplate | null;
  milestones: KcAnnotationMilestone[];
  subtasks: KcAnnotationSubtask[];
  /** 测试注入：skill 调用（默认 executeSkillWithResult） */
  callSkill?: (definition: unknown, input: unknown) => Promise<KcSkillResult>;
  /** 测试注入：落库回调（默认读-合并-写回 aiPromptTemplate） */
  persist?: (pathId: string, kcAnnotation: KcAnnotation) => Promise<void>;
  /** 测试注入：概念图物化（默认 conceptGraphService.materializePathGraph） */
  materialize?: (params: {
    userId: string; pathId: string; kcAnnotation: KcAnnotation; cognitiveCore: KcCognitiveCoreLike | null;
  }) => Promise<MaterializeResult>;
}

/**
 * 默认落库：读当前模板为基底、只覆盖 kcAnnotation，避免并发写互相覆盖。
 *
 * 导出供**身份迁移**复用：迁移必须先拿到模型输出、
 * 据此登记别名，再把**同一份**标注落库——path-kc-mapping 是 temperature 0.3，重跑一次名字就会变，
 * 别名与落库标注必须同源，否则登记的别名指向一批不存在的名字。
 */
export async function persistKcAnnotationToPath(pathId: string, kcAnnotation: KcAnnotation): Promise<void> {
  const currentPath = await prisma.learning_paths.findUnique({
    where: { id: pathId },
    select: { aiPromptTemplate: true },
  });
  const currentTemplate = parsePathPromptTemplate(currentPath?.aiPromptTemplate || null);
  await prisma.learning_paths.update({
    where: { id: pathId },
    data: {
      aiPromptTemplate: JSON.stringify({ ...(currentTemplate || {}), kcAnnotation }),
      updatedAt: new Date(),
    },
  });
}

/** 从已解析的 aiPromptTemplate.kcAnnotation 提取前序阶段已建好的 KC 清单（供 Stage 2+ 语义复用） */
export function extractExistingKcsFromTemplate(
  template: KcAnnotationTemplate | null | undefined,
): Array<{ kcId: string; name: string; taxonomy: string; shortLabel?: string; claim?: string; truthCard?: unknown }> {
  const kcAnn = template && typeof template === 'object' ? (template as { kcAnnotation?: KcAnnotation }).kcAnnotation : null;
  if (!kcAnn || typeof kcAnn !== 'object') return [];
  const byId = new Map<string, { kcId: string; name: string; taxonomy: string; shortLabel?: string; claim?: string; truthCard?: unknown }>();
  const graphNodes = (kcAnn.kcGraph as { nodes?: Array<Record<string, unknown>> } | undefined)?.nodes;
  for (const node of Array.isArray(graphNodes) ? graphNodes : []) {
    const kcId = typeof node?.kcId === 'string' ? node.kcId.trim() : '';
    const name = typeof node?.name === 'string' ? node.name.trim() : '';
    const taxonomy = typeof node?.taxonomy === 'string' && node.taxonomy.trim() ? node.taxonomy.trim() : 'conceptual';
    if (kcId && name && !byId.has(kcId)) byId.set(kcId, { kcId, name, taxonomy });
  }
  // P1：conceptKcs 中后出现的完整定义覆盖 kcGraph 的简版节点，带上 truthCard/claim/shortLabel，
  // 让 Stage 2+ 复用 KC 时能看到并沿用同一知识主张，不凭记忆重造。
  for (const group of Array.isArray(kcAnn.conceptKcs) ? kcAnn.conceptKcs : []) {
    const kcs = Array.isArray((group as { kcs?: unknown[] })?.kcs) ? (group as { kcs: Array<Record<string, unknown>> }).kcs : [];
    for (const kc of kcs) {
      const kcId = typeof kc?.kcId === 'string' ? kc.kcId.trim() : '';
      const name = typeof kc?.name === 'string' ? kc.name.trim() : '';
      const taxonomy = typeof kc?.taxonomy === 'string' && kc.taxonomy.trim() ? kc.taxonomy.trim() : 'conceptual';
      if (!kcId || !name) continue;
      const grip = byId.get(kcId);
      const enriched: { kcId: string; name: string; taxonomy: string; shortLabel?: string; claim?: string; truthCard?: unknown } = { kcId, name, taxonomy };
      if (grip?.shortLabel) enriched.shortLabel = grip.shortLabel;
      if (grip?.claim) enriched.claim = grip.claim;
      if (typeof kc.shortLabel === 'string' && kc.shortLabel.trim()) enriched.shortLabel = kc.shortLabel.trim();
      if (typeof kc.claim === 'string' && kc.claim.trim()) enriched.claim = kc.claim.trim();
      if (kc.truthCard && typeof kc.truthCard === 'object') enriched.truthCard = kc.truthCard;
      if (grip?.truthCard && !enriched.truthCard) enriched.truthCard = grip.truthCard;
      if (!enriched.shortLabel || !enriched.claim) {
        const card = enriched.truthCard as { shortLabel?: unknown; claim?: unknown } | undefined;
        if (!enriched.shortLabel && typeof card?.shortLabel === 'string' && card.shortLabel.trim()) enriched.shortLabel = card.shortLabel.trim();
        if (!enriched.claim && typeof card?.claim === 'string' && card.claim.trim()) enriched.claim = card.claim.trim();
      }
      byId.set(kcId, enriched);
    }
  }
  return Array.from(byId.values());
}
const KC_MAPPER_TRANSIENT_ERROR_RE = /timeout|timed?\s*out|429|rate[_\s-]*limit|502|503|504|econnreset|etimedout|temporarily\s+unavailable|overloaded|socket\s+hang\s+up/i;
const DEFAULT_KC_RETRY_DELAY_MS = 2000;

/** 判断 KC 映射失败是否属于上游瞬态故障（超时 / 429 限流 / 5xx 抖动），适合自动退避重试一次。 */
export function isTransientKcMapperError(error: unknown): boolean {
  const message = error instanceof Error
    ? `${error.name} ${error.message}`
    : typeof error === 'string'
      ? error
      : error && typeof error === 'object'
        ? JSON.stringify(error)
        : '';
  return KC_MAPPER_TRANSIENT_ERROR_RE.test(message);
}

/**
 * KC 映射单次瞬态重试封装（2026-12-26 Topic Pack v2）：
 * 48+ 份大型专题包易遭遇单次上游超时或 429 限流，进而导致整条路径落入 `kcStatus: degraded`。
 * 遇到瞬态异常或 `{ success: false, error }` 为瞬态错误时退避重试 1 次；非瞬态错误立即返回，不拉长失败耗时。
 */
export async function executeKcMapperWithRetry<T extends { success?: boolean; error?: unknown }>(
  invoke: () => Promise<T>,
  options?: { pathId?: string; retryDelayMs?: number }
): Promise<T> {
  const retryDelayMs = options?.retryDelayMs ?? DEFAULT_KC_RETRY_DELAY_MS;
  const wait = () => new Promise<void>((resolve) => {
    if (retryDelayMs <= 0) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, retryDelayMs);
    if (timer && typeof timer === 'object' && 'unref' in timer) timer.unref();
  });

  try {
    const first = await invoke();
    if (first && first.success === false && isTransientKcMapperError(first.error)) {
      logger.warn('[path-kc-mapping] 检测到上游瞬态错误，退避后自动重试一次', {
        pathId: options?.pathId,
        retryDelayMs,
        error: typeof first.error === 'string' ? first.error : JSON.stringify(first.error ?? ''),
      });
      await wait();
      return await invoke();
    }
    return first;
  } catch (error) {
    if (!isTransientKcMapperError(error)) throw error;
    logger.warn('[path-kc-mapping] 检测到上游瞬态异常，退避后自动重试一次', {
      pathId: options?.pathId,
      retryDelayMs,
      error: error instanceof Error ? error.message : String(error),
    });
    await wait();
    return await invoke();
  }
}

/**
 * 执行 KC 映射并持久化。返回落库的标注（失败/无输出返回 null，调用方无需判空分支）。
 */
export async function mapAndPersistKcAnnotation(params: KcAnnotationParams): Promise<KcAnnotation | null> {
  const { pathId, userId, template, milestones, subtasks, callSkill, persist, materialize } = params;
  const cognitiveCore: KcCognitiveCoreLike | null = template?.cognitiveCore || template?.cognitiveDesign || null;
  const existingKcs = extractExistingKcsFromTemplate(template);

  let kcAnnotation: KcAnnotation | null = null;
  try {
    const runSkill: (definition: unknown, input: unknown) => Promise<KcSkillResult> =
      callSkill ?? (async (definition, input) => {
        const result = await executeSkillWithResult(definition as SkillDefinition, input);
        return {
          success: result.success,
          output: result.output as KcAnnotation | null | undefined,
          quality: result.quality,
          error: (result as { error?: unknown }).error,
        };
      });
    const kcPayload = {
      cognitiveCore,
      milestones: milestones.map((m) => ({
        stageNumber: m.stageNumber,
        title: m.title,
        coreConcept: m.coreConcept,
        description: m.description,
        goal: m.goal,
      })),
      subtasks: subtasks.map((t) => ({
        // 稳定键（issue #179）：必须随输入下发到模型，否则模型无法回显、落库时绑不到 subtasks.id。
        taskKey: t.taskKey,
        title: t.title,
        type: t.type,
        linkedConcept: t.linkedConcept,
        knowledgeType: t.knowledgeType,
        cognitiveLevel: t.cognitiveLevel,
        ...(clipKcText(t.description, 160) ? { description: clipKcText(t.description, 160) } : {}),
        ...(clipKcText(t.acceptanceHint, 120) ? { acceptanceHint: clipKcText(t.acceptanceHint, 120) } : {}),
      })),
      prerequisiteTree: cognitiveCore?.prerequisiteTree || null,
      ...(existingKcs.length > 0 ? { existingKcs } : {}),
    };
    const kcResult = await executeKcMapperWithRetry(
      () => runSkill(kcMapperDefinition, kcPayload),
      { pathId }
    );

    if (kcResult?.success && kcResult?.output) {
      kcAnnotation = kcResult.output;
      logger.info('[path-kc-mapping] KC 映射完成', {
        userId,
        pathId,
        kcCount: kcAnnotation?.conceptKcs?.length || 0,
      });
    } else {
      logger.warn('[path-kc-mapping] 映射无有效输出（best-effort，跳过持久化）', {
        pathId,
        quality: kcResult?.quality ?? null,
      });
    }
  } catch (kcError) {
    logger.warn('[path-kc-mapping] 映射失败（best-effort，不阻断路径生成）', {
      userId,
      pathId,
      error: kcError instanceof Error ? kcError.message : String(kcError),
    });
  }

  if (!kcAnnotation) return null;

  try {
    await (persist || persistKcAnnotationToPath)(pathId, kcAnnotation);
    logger.info('[path-kc-mapping] KC 映射已持久化到 aiPromptTemplate', {
      pathId,
      kcCount: kcAnnotation?.conceptKcs?.length || 0,
      taskKcLinkCount: kcAnnotation?.taskKcLinks?.length || 0,
    });

    // 概念图物化（L2）：把 kcGraph.edges（前置）与 conceptKcs 嵌套（part_of）搬进 concept_edges。
    // 独立 try：图物化失败不得影响已成功的 JSON 落库（best-effort，与整体语义一致）。
    if (userId) {
      try {
        const runMaterialize = materialize ?? ((p) => conceptGraphService.materializePathGraph(p));
        const graph = await runMaterialize({ userId, pathId, kcAnnotation, cognitiveCore });
        logger.info('[path-kc-mapping] 概念图已物化到 concept_edges', { pathId, ...graph });
      } catch (graphError) {
        logger.warn('[path-kc-mapping] 概念图物化失败（best-effort，不阻断路径生成）', {
          pathId,
          error: graphError instanceof Error ? graphError.message : String(graphError),
        });
      }
    } else {
      logger.warn('[path-kc-mapping] 缺 userId，跳过概念图物化', { pathId });
    }
  } catch (persistError) {
    logger.warn('[path-kc-mapping] KC 映射持久化失败，返回 null 以避免下游误报成功', {
      userId,
      pathId,
      error: persistError instanceof Error ? persistError.message : String(persistError),
    });
    return null;
  }

  return kcAnnotation;
}
