/**
 * 教学上下文 · 知识结构助手（2026-10-24 架构优化批 1 自 TeachingContextBuilder.ts 迁出，逐字未改）。
 */
import type { TeachingKnowledgePointState } from './TeachingSessionRepository';
import { logger } from '../../utils/logger';
import { conceptRegistryService } from '../learner/concept-registry.service';
import { conceptGraphService, RELATION_PREREQUISITE, RELATION_PART_OF } from '../learner/concept-graph.service';
import { sanitizeUserFacingText } from '../learning/user-facing-text';
import type { PathSceneFraming } from '../learning/learning.types';
import { normalizeTruthCard } from '../../core/truth-card';
import type { TeachingPathAnchor, TeachingScenarioContext, TeachingTaskKc } from './teaching-context-types';

interface CognitiveCoreSection {
  coreConcepts?: unknown;
  bigQuestion?: unknown;
  skeleton?: unknown;
  [key: string]: unknown;
}

interface ParsedPathPromptTemplate extends Record<string, unknown> {
  sceneFraming?: PathSceneFraming | null;
  normalizedInput?: unknown;
  normalizedInputSnapshot?: unknown;
  cognitiveCore?: CognitiveCoreSection | null;
  kcAnnotation?: Record<string, unknown> | null;
  misconceptionHints?: Record<string, unknown> | null;
  materialRefs?: Record<string, unknown> | null;
  taskMaterials?: Record<string, unknown> | null;
  pathTopology?: unknown;
}

interface TeachingTaskLike {
  id?: unknown;
  title?: unknown;
  linkedConceptId?: unknown;
  coreConcept?: unknown;
  linkedConceptName?: unknown;
  knowledgeType?: unknown;
  taskType?: unknown;
  transferable?: unknown;
  description?: unknown;
  milestones?: {
    goal?: unknown;
    title?: unknown;
  } | null;
}

interface TeachingMilestoneLike {
  goal?: unknown;
  title?: unknown;
}

interface TeachingPathLike {
  aiPromptTemplate?: string | null;
}

interface TaskKcLinkRecord {
  taskId?: unknown;
  taskTitle?: unknown;
  linkedKCs?: unknown;
  linkedKC?: unknown;
  kcIds?: unknown;
  linkedKcIds?: unknown;
  kcs?: unknown;
}

interface KcGraphRecord {
  nodes?: unknown;
  edges?: unknown;
}

export type ResolvedTaskKc = TeachingTaskKc;

export function parseJsonSafe(raw: unknown): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw as string);
  } catch {
    return null;
  }
}

export function parsePathSummary(raw: string | null | undefined): string | null {
  const parsed = parseJsonSafe(raw);
  const summary = parsed && typeof parsed === 'object'
    ? (parsed as { summary?: unknown }).summary
    : undefined;
  return typeof summary === 'string' && summary.trim() ? summary.trim() : null;
}

export function parsePathPromptTemplate(raw: string | null | undefined): ParsedPathPromptTemplate | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed as ParsedPathPromptTemplate : null;
  } catch {
    return null;
  }
}

export function normalizeConcept(value: unknown): string | null {
  if (!value || typeof value !== 'string') return null;
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized || null;
}

export function dedupeConcepts(values: Array<string | null | undefined>): string[] {
  return Array.from(new Set(values.map((value) => normalizeConcept(value)).filter((value): value is string => value !== null)));
}

/**
 * 任务↔KC 连接键的口径（issue #179）。
 *
 * path-kc-mapping 的输入标题来自 path-task-design 的**原始**标题，而 subtasks 落库前经
 * `sanitizeUserFacingText()` 收口（内部词表：回捞 → 回顾）；本函数两侧都用同一个
 * 收口再比较——只 trim/折叠空格消除不了该改写，凡是命中过词表的任务都会静默匹配不到 KC。
 * 用同一收口也让既有路径（标注里存的仍是原始标题）无需重跑生成即可对上。
 *
 * 这只是**兜底键**：写侧已在落库时为每条链接绑上稳定键 `subtasks.id`（见 stage-enrichment），
 * 读侧优先按 id 匹配（见 resolveTaskKcsFromPath）。
 */
function taskTitleKey(value: unknown): string | null {
  return normalizeConcept(sanitizeUserFacingText(value).text);
}

/** 契约是 linkedKCs，但实测弱模型/漂移模型会写成 linkedKC / kcIds / linkedKcIds / kcs（2026-09-22 / 2026-11-18）。 */
function linkedKcIdsOf(link: unknown): unknown[] {
  if (!link || typeof link !== 'object') return [];
  const record = link as Record<string, unknown>;
  if (Array.isArray(record.linkedKCs)) return record.linkedKCs;
  if (Array.isArray(record.linkedKC)) return record.linkedKC;
  if (Array.isArray(record.kcIds)) return record.kcIds;
  if (Array.isArray(record.linkedKcIds)) return record.linkedKcIds;
  if (Array.isArray(record.kcs)) return record.kcs;
  return [];
}

function parsePathPromptTemplateCore(path: TeachingPathLike | null | undefined): CognitiveCoreSection | null {
  const promptTemplate = parsePathPromptTemplate(path?.aiPromptTemplate);
  // #9 退役：统一读 cognitiveCore（旧数据需先跑 scripts/migrate-cognitive-core.ts 迁移）
  return promptTemplate?.cognitiveCore || null;
}

/**
 * 整条路径的大问题 / 答案骨架（P1）：读 `aiPromptTemplate.cognitiveCore.bigQuestion/skeleton`。
 * 旧路径没有这两个键（或载荷脏）时返回 `{ bigQuestion: null, skeleton: [] }`，不抛错、不臆造。
 */
export function resolvePathAnchorFromPath(path: TeachingPathLike | null | undefined): TeachingPathAnchor {
  const cognitiveCore = parsePathPromptTemplateCore(path);
  const bigQuestion = normalizeConcept(cognitiveCore?.bigQuestion);
  const skeleton = (Array.isArray(cognitiveCore?.skeleton) ? cognitiveCore.skeleton : [])
    .map((item) => normalizeConcept(typeof item === 'string' ? item : null))
    .filter((item): item is string => !!item)
    .slice(0, 5);
  return { bigQuestion, skeleton };
}

interface ConceptKcRecord {
  conceptId?: unknown;
  kcId?: unknown;
  name?: unknown;
  shortLabel?: unknown;
  claim?: unknown;
  taxonomy?: unknown;
  truthCard?: unknown;
  [key: string]: unknown;
}

/**
 * 按 kcId 索引 `kcAnnotation.conceptKcs[].kcs[]`（P1 truthCard 的权威来源）。
 * - conceptId 优先取父组 `conceptKcs[].conceptId`，缺失再取 KC 自身；
 * - 兼容旧 v1 扁平形态（conceptKcs 项本身即 KC 对象，无 kcs[]）。
 */
function indexConceptKcs(annotation: { conceptKcs?: unknown }): Map<string, ConceptKcRecord> {
  const out = new Map<string, ConceptKcRecord>();
  for (const group of Array.isArray(annotation.conceptKcs) ? annotation.conceptKcs : []) {
    if (!group || typeof group !== 'object') continue;
    const groupRecord = group as ConceptKcRecord & { kcs?: unknown };
    const groupConceptId = normalizeConcept(groupRecord.conceptId);
    const kcs = Array.isArray(groupRecord.kcs)
      ? groupRecord.kcs
      : (typeof groupRecord.kcId === 'string' ? [groupRecord] : []);
    for (const kc of kcs) {
      if (!kc || typeof kc !== 'object') continue;
      const kcRecord = kc as ConceptKcRecord;
      const kcId = normalizeConcept(kcRecord.kcId);
      if (!kcId || out.has(kcId)) continue;
      out.set(kcId, { ...kcRecord, conceptId: groupConceptId || normalizeConcept(kcRecord.conceptId) });
    }
  }
  return out;
}

/** 从 kcAnnotation.taskKcLinks 解析当前任务的细粒度知识组件（KC）列表（path-kc-mapping 下游激活 3b） */
export function resolveTaskKcsFromPath(
  task: TeachingTaskLike,
  path: TeachingPathLike | null | undefined,
): ResolvedTaskKc[] {
  try {
    const template: unknown = path?.aiPromptTemplate ? JSON.parse(path.aiPromptTemplate) : {};
    const kcAnnotation = template && typeof template === 'object'
      ? (template as { kcAnnotation?: unknown }).kcAnnotation
      : undefined;
    if (!kcAnnotation || typeof kcAnnotation !== 'object') return [];
    const annotation = kcAnnotation as { taskKcLinks?: unknown; kcGraph?: unknown };
    const taskKcLinks: unknown[] = Array.isArray(annotation.taskKcLinks) ? annotation.taskKcLinks : [];
    // 连接键优先用稳定键 subtasks.id（写侧落库时回填，见 stage-enrichment）；旧标注无 id 时回退标题。
    // 回退也必须**收集全部同键链接**而非取首条——同一标题的不同任务各有一条链接，
    // `find` 取首条会把别的任务的 KC 挂到本任务上（静默挂错，比丢失更难发现）。
    const taskIdKey = normalizeConcept(typeof task?.id === 'string' ? task.id : null);
    const matchedById = taskIdKey
      ? taskKcLinks.filter((link) => {
        const record = link as TaskKcLinkRecord | null | undefined;
        return normalizeConcept(typeof record?.taskId === 'string' ? record.taskId : null) === taskIdKey;
      })
      : [];
    const normalizedTaskTitle = taskTitleKey(task?.title);
    const matched = matchedById.length > 0
      ? matchedById
      : (normalizedTaskTitle
        ? taskKcLinks.filter((link) => {
          const record = link as TaskKcLinkRecord | null | undefined;
          return taskTitleKey(record?.taskTitle) === normalizedTaskTitle;
        })
        : []);
    // 同键多条时取并集（保序去重），不再只取首条
    const seenKc = new Set<string>();
    const linkedKcIds: unknown[] = [];
    for (const link of matched) {
      for (const kcId of linkedKcIdsOf(link)) {
        const key = normalizeConcept(typeof kcId === 'string' ? kcId : null);
        if (!key || seenKc.has(key)) continue;
        seenKc.add(key);
        linkedKcIds.push(kcId);
      }
    }
    if (linkedKcIds.length === 0) return [];
    const kcGraph = annotation.kcGraph as KcGraphRecord | null | undefined;
    const kcGraphNodes: unknown[] = Array.isArray(kcGraph?.nodes) ? kcGraph.nodes : [];
    const kcDefs = indexConceptKcs(annotation as { conceptKcs?: unknown });
    const resolved = linkedKcIds.map((kcId) => {
      const normalizedKcId = normalizeConcept(kcId) || String(kcId || '');
      const node = kcGraphNodes.find((candidate) => {
        const record = candidate as { kcId?: unknown } | null | undefined;
        return normalizeConcept(record?.kcId) === normalizeConcept(kcId);
      });
      const nodeRecord = node as { name?: unknown; shortLabel?: unknown; claim?: unknown; taxonomy?: unknown } | null | undefined;
      const def = kcDefs.get(normalizedKcId);
      // truthCard 身份由父组 conceptId + KC kcId 收口；未知/损坏的卡不进课堂，也不降级成假卡。
      const truthCard = def
        ? normalizeTruthCard(def.truthCard, {
            conceptId: normalizeConcept(def.conceptId),
            kcId: normalizedKcId,
          })
        : null;
      const name = normalizeConcept(nodeRecord?.name)
        || normalizeConcept(def?.name)
        || normalizeConcept(truthCard?.name)
        || '';
      const taxonomy = normalizeConcept(nodeRecord?.taxonomy) || normalizeConcept(def?.taxonomy) || '';
      const shortLabel = normalizeConcept(nodeRecord?.shortLabel)
        || normalizeConcept(def?.shortLabel)
        || normalizeConcept(truthCard?.shortLabel);
      const claim = normalizeConcept(nodeRecord?.claim)
        || normalizeConcept(def?.claim)
        || normalizeConcept(truthCard?.claim);
      // 只在有效 truthCard 存在时暴露 conceptId：旧路径（无 truthCard）保持原返回形状不变。
      const conceptId = normalizeConcept(truthCard?.conceptId);
      return {
        kcId: normalizedKcId,
        ...(conceptId ? { conceptId } : {}),
        name,
        ...(shortLabel ? { shortLabel } : {}),
        ...(claim ? { claim } : {}),
        taxonomy,
        ...(truthCard ? { truthCard } : {}),
      };
    }).filter((item) => item.kcId);

    // 2026-12-11 审计修复：综合课有时把整条前置链（4~5 个 KC）都挂进了 linkedKCs，
    // 稀释单课焦点并压低结课覆盖率。当单课 KC > 3 且 kcGraph.edges 中存在同课内部前置边
    // （from → to 均在本课内）时，优先只保留汇点主测 KC（非同课内其他 KC 的纯前置）。
    if (resolved.length > 3) {
      const edges: unknown[] = Array.isArray(kcGraph?.edges) ? kcGraph.edges : [];
      const localSet = new Set(resolved.map((r) => r.kcId));
      const internalPrereqs = new Set<string>();
      for (const e of edges) {
        const edgeRecord = e as { from?: unknown; to?: unknown } | null | undefined;
        const from = normalizeConcept(edgeRecord?.from);
        const to = normalizeConcept(edgeRecord?.to);
        if (from && to && from !== to && localSet.has(from) && localSet.has(to)) {
          internalPrereqs.add(from);
        }
      }
      if (internalPrereqs.size > 0) {
        const primary = resolved.filter((r) => !internalPrereqs.has(r.kcId));
        if (primary.length > 0) return primary;
      }
    }
    return resolved;
  } catch {
    return [];
  }
}

export function resolveTaskConceptFromPath(task: TeachingTaskLike, path: TeachingPathLike | null | undefined): { id: string | null; name: string | null; description: string | null } {
  const linkedConceptId = normalizeConcept(task.linkedConceptId || task.coreConcept);
  const cognitiveCore = parsePathPromptTemplateCore(path);
  const concepts: unknown[] = Array.isArray(cognitiveCore?.coreConcepts) ? cognitiveCore.coreConcepts : [];

  if (linkedConceptId) {
    const matched = concepts.find((concept) => {
      const record = concept as { id?: unknown } | null | undefined;
      return normalizeConcept(record?.id) === linkedConceptId;
    });
    if (matched) {
      const conceptRecord = matched as { id?: unknown; name?: unknown; description?: unknown };
      return {
        id: normalizeConcept(conceptRecord.id),
        name: normalizeConcept(conceptRecord.name),
        description: normalizeConcept(conceptRecord.description)
      };
    }
  }

  return {
    id: linkedConceptId,
    name: normalizeConcept(task.linkedConceptName) || linkedConceptId,
    description: null
  };
}

/**
 * 取当前概念的 1-hop 图邻居名（L3 接入，best-effort）。
 *
 * 链路：概念名 → 注册表只读解析 canonical → `concept_edges` 1-hop（`direction:'in'` 前置优先）
 * → canonical 标签。任一步不可用（未回填/无图/无邻居）就返回空数组，由调用方回落旧行为。
 * **不创建概念、不写库**（读侧纪律）；失败只 warn，绝不影响开课。
 */
export async function fetchGraphNeighbors(params: {
  userId: string;
  pathId: string;
  conceptName: string | null;
  limit?: number;
}): Promise<string[]> {
  const { userId, pathId, conceptName, limit = 3 } = params;
  if (!userId || !conceptName) return [];
  try {
    const resolved = await conceptRegistryService.resolveConcept(userId, conceptName, { createIfMissing: false });
    if (!resolved) return [];
    const neighbors = await conceptGraphService.neighbors(userId, resolved.conceptId, {
      relations: [RELATION_PREREQUISITE, RELATION_PART_OF],
      direction: 'in',
      limit,
      pathId,
    });
    return neighbors.map((item) => item.label).filter((label): label is string => !!label);
  } catch (error) {
    logger.warn('[TeachingContextBuilder] 概念图邻居查询失败（best-effort，回落旧行为）', {
      userId,
      pathId,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/**
 * 邻域来源优先级（纯函数，导出以便单测）：
 * ① 概念图 1-hop（有语义依据）→ ② 旧行为（取前 3 个其它 coreConcept，任意切片，图缺失时的兜底）。
 */
export function pickNeighboringConcepts(params: {
  graphNeighbors?: string[];
  coreConcepts: unknown[];
  currentConceptId: string | null;
  currentConceptName: string | null;
}): string[] {
  const { graphNeighbors, coreConcepts, currentConceptId, currentConceptName } = params;
  const graphNeighborList = dedupeConcepts(
    (graphNeighbors ?? [])
      .map((name) => normalizeConcept(name))
      .filter((name): name is string => !!name && name !== currentConceptName)
  );
  if (graphNeighborList.length > 0) return graphNeighborList.slice(0, 3);
  return dedupeConcepts(
    coreConcepts
      .filter((concept) => {
        const record = concept as { id?: unknown; name?: unknown } | null | undefined;
        const conceptId = normalizeConcept(record?.id);
        const conceptName = normalizeConcept(record?.name);
        if (!conceptId && !conceptName) return false;
        return conceptId !== currentConceptId && conceptName !== currentConceptName;
      })
      .slice(0, 3)
      .map((concept) => normalizeConcept((concept as { name?: unknown } | null | undefined)?.name))
  );
}

/**
 * 前置概念筛选（纯函数，导出以便单测）。
 *
 * `prerequisiteGaps` 由 `LearnerKnowledgeMemoryService` 按**本任务**的上游闭包算出，故：
 * ① `source==='graph'`（真上游前置）直接采用——不再做名字子串匹配，
 *    因为上游概念按定义就与本课概念**不同名**，子串过滤恰好会把它们全滤掉（2026-09-23 实测）；
 * ② `source==='fallback'`（图缺失时的回落，实为"本任务自身薄弱概念"）不是前置 →
 *    仅保留能与锚点（本课概念）对上的，保持旧行为。
 *
 * 兼容：旧数据可能没有 `source` 字段 → 走 ② 的旧口径。
 */
export function pickPrerequisiteConcepts(
  gaps: Array<{ label?: string; source?: 'graph' | 'fallback' }>,
  anchor: string[],
): string[] {
  return dedupeConcepts(
    gaps
      .filter((gap) => !!gap.label && (
        gap.source === 'graph'
        || anchor.some((concept) => gap.label!.includes(concept) || concept.includes(gap.label!))
      ))
      .map((gap) => gap.label),
  ).slice(0, 2);
}

export function buildCognitiveFrame(params: {
  task: TeachingTaskLike;
  milestone: TeachingMilestoneLike | null | undefined;
  path: TeachingPathLike | null | undefined;
  resolvedConcept: { id: string | null; name: string | null; description: string | null };
  primaryConcepts: string[];
  prerequisiteConcepts: string[];
  taskProfile: TeachingScenarioContext['taskProfile'];
  /** 1-hop 图邻居名（前置优先）；空数组 = 无图/无邻居，回落旧的"取前 3 个其它 coreConcept" */
  graphNeighbors?: string[];
}) {
  const { task, milestone, path, resolvedConcept, primaryConcepts, prerequisiteConcepts, taskProfile, graphNeighbors } = params;
  const cognitiveCore = parsePathPromptTemplateCore(path);
  const coreConcepts: unknown[] = Array.isArray(cognitiveCore?.coreConcepts) ? cognitiveCore.coreConcepts : [];
  const currentConceptId = normalizeConcept(resolvedConcept.id);
  const currentConceptName = normalizeConcept(resolvedConcept.name);
  // 邻域来源优先级：① 概念图 1-hop（有语义依据）→ ② 旧行为（取前 3 个其它 coreConcept，任意切片）
  const neighboringConcepts = pickNeighboringConcepts({
    graphNeighbors,
    coreConcepts,
    currentConceptId,
    currentConceptName,
  });

  const milestoneIntent = normalizeConcept(
    milestone?.goal
    || milestone?.title
    || task?.milestones?.goal
    || task?.milestones?.title
    || null
  );
  const transferGoal = task?.transferable
    ? normalizeConcept(task?.description) || currentConceptName
    : null;
  const targetRelation = normalizeConcept(resolvedConcept.description)
    || currentConceptName
    || primaryConcepts[0]
    || null;

  return {
    currentCoreConcept: {
      id: currentConceptId,
      name: currentConceptName,
      description: normalizeConcept(resolvedConcept.description),
    },
    prerequisiteConcepts,
    neighboringConcepts,
    targetRelation,
    milestoneIntent,
    transferGoal,
  } as TeachingScenarioContext['cognitiveFrame'];
}

/**
 * 本课的"知识组件种子"：path-kc-mapping 已经把任务↔KC 的映射落在 `kcAnnotation.taskKcLinks` 里，
 * 复用 `resolveTaskKcsFromPath`（含契约漂移归一）取出来即可，**不新增 LLM 调用**。
 *
 * 修复（2026-09-23）：本函数原为恒返回 `[]` 的空桩，而 `subtasks.learningObjectives` 全库为空
 * （实测 2037/2037），两者叠加使 `primaryConcepts` 恒为 `[]` —— 教学上下文里"本课知识范围"
 * 这一格一直是空的，并连带把 `prerequisiteConcepts` 也卡死（它按 `primaryConcepts` 过滤）。
 * 取不到 KC 时回落任务自身的 canonical 概念（`coreConcept`/`linkedConceptName`，覆盖率 100%）。
 */
export function buildTaskKnowledgeSeeds(params: {
  task: TeachingTaskLike;
  path: TeachingPathLike | null | undefined;
  resolvedConcept: { id: string | null; name: string | null; description: string | null };
}): TeachingKnowledgePointState[] {
  const kcNames = resolveTaskKcsFromPath(params.task, params.path)
    .map((kc) => normalizeConcept(kc.name))
    .filter((name): name is string => !!name);
  const names = kcNames.length > 0
    ? kcNames
    : [normalizeConcept(params.resolvedConcept.name)].filter((name): name is string => !!name);
  // 去重保序；`primaryConcepts` 只取前 2，这里多留一些供后续筛选
  return dedupeConcepts(names).slice(0, 4).map((name) => ({ name, status: 'pending' as const, progress: 0 }));
}

/**
 * 有效失败（PF）触发条件：概念性任务 + 有迁移目标 + 练习/项目型。
 *
 * issue #193（复核收口）：原判据还含「无既定学习目标（新概念）」一项，判据源是
 * `subtasks.learningObjectives` 是否为空。该字段在**生成链**结构性为空——`prompts/core/path-task-design.yaml`
 * 明令「不要输出 learningObjectives」，stage-enrichment 每个 subtask 写 null（实测 2037/2037 为空）
 * ⇒ 对生成出来的任务该条件恒真、从不判别，等于把 PF 是否触发挂在与生成链无关的分支上，故移除。
 *
 * 注意这是**行为变更**而非等价改写：该字段并非全链恒空——path-structural-edit 的 insert_task
 * （routes/learning.ts 可达）可显式写入非空值；对这类手工插入任务，旧实现 isNewConcept=false 会抑制 PF，
 * 移除后它们也按上述三条件判 PF（当前前端不发送该字段，属 API-only 路径）。
 * 另：「本课学习目标」若要用，请读 taskProfile.learningObjectives（= 本课 KC 种子，TeachingContextBuilder 组装），
 * 那才是被填充的通道。
 */
export function determineTaskMode(
  task: TeachingTaskLike,
  cognitiveFrame: { targetRelation: string | null },
): 'normal' | 'productiveFailure' {
  const isConceptual = task.knowledgeType === 'conceptual';
  const hasTransferGoal = cognitiveFrame.targetRelation !== null;
  const isPracticeOrProject = task.taskType === 'practice' || task.taskType === 'project';
  if (isConceptual && hasTransferGoal && isPracticeOrProject) {
    return 'productiveFailure';
  }
  return 'normal';
}

/** 真实侧长间隔阈值（天）：距上一节课达到该天数即视为"保留率下降"的长间隔回归。 */
export const DEFAULT_TEMPORAL_LONG_GAP_DAYS = 14;
