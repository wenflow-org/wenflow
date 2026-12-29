/**
 * 路径重排的 KC 同步域（#168 / #192）。
 *
 * 重排重建任务后必须与生成链（stage-enrichment）同口径补齐三样东西，否则「调整本阶段」
 * 会让新任务丢了 canonical 身份与教学侧消费的 sidecar：
 *   ① subtasks.conceptId（图谱/掌握度 join 的键）——事务外预解析（SQLite 事务持写锁，
 *      事务内再写 concepts/aliases 会撞锁，见 stage-enrichment 同段注释）；
 *   ② aiPromptTemplate.materialRefs.byTask / misconceptionHints.byTask（按新 subtaskId）；
 *   ③ aiPromptTemplate.kcAnnotation（taskKcLinks / conceptKcs / kcGraph）+ 概念图重物化，
 *      否则新任务在 teaching 侧 resolveTaskKcsFromPath 恒为空（旧任务的死链还留在模板里）。
 * 每个新任务分配稳定 taskKey（「阶段-序号」），随 path-kc-mapping 输入下发并要求逐字回显，
 * 落库时据它把 taskKcLinks 绑到真实 subtasks.id（issue #179 的既有做法）。
 *
 * 本模块只承载上述「预解析 + 合并 + 重物化」逻辑，service 只负责在正确的时点调用：
 * 事务外 prepare → 事务内 reset/record/merge → 事务提交后 materialize。
 */
import { logger } from '../../../utils/logger';
import { executeSkillWithResult } from '../../../skills';
import { kcMapperDefinition } from '../../../skills/path-kc-mapping';
import { resolveTaskConcept } from '../learning.helpers';
import { conceptRegistryService } from '../../learner/concept-registry.service';
import { conceptGraphService, type CognitiveCoreLike } from '../../learner/concept-graph.service';
import { auditPathStageAgentsSandboxRefs } from '../generation/stage-sandbox-ref-audit';
import { normalizeConceptKey } from '../../../core/concept-key';
import type { CandidateKcMappingInput } from '../../learner/emergent-kc-promotion';
import type { PathCognitiveDesign } from '../learning.types';
import {
  bindKcLinksToSubtaskIds,
  executeKcMapperWithRetry,
  extractExistingKcsFromTemplate,
  mergeKcStageAnnotation,
  pruneKcAnnotationByRemainingStages,
  type KcAnnotation,
} from '../generation/kc-annotation';
import {
  buildStageScopeText,
  scopeCognitiveCoreToStage,
  scopePrerequisiteTreeToStage,
} from '../generation/stage-kc-sync.shared';
import { applyTruthCardCriteriaToStageOutputs } from '../generation/truth-card-acceptance';

/**
 * 重排新任务的运行时输入：service 侧 ReplanTaskDraft 的读取超集——
 * path-task-design 输出还会附带 materialRefs / anticipatedMisconceptions 两个 sidecar 字段
 * （service 的 ReplanTaskDraft 类型未声明，运行时存在）。
 */
export interface ReplanNewTaskInput {
  title?: unknown;
  type?: unknown;
  linkedConcept?: unknown;
  knowledgeType?: unknown;
  cognitiveLevel?: unknown;
  materialRefs?: unknown[];
  anticipatedMisconceptions?: unknown[];
}

/** 事务内 aiPromptTemplate 当前解析值中本函数读写的键（其余键由调用方自行保留）。 */
interface ReplanTemplateSnapshot {
  materialRefs?: Record<string, unknown> | null;
  misconceptionHints?: Record<string, unknown> | null;
  /** 课堂材料本体（byTask 的值是 string） */
  taskMaterials?: Record<string, unknown> | null;
  /** 内部判分判据 sidecar（truthCard.criteria） */
  kcCriteria?: Record<string, unknown> | null;
  kcAnnotation?: KcAnnotation | null;
}

/** 一次重排阶段的 KC 同步上下文（事务可能重试，收集器在事务内 reset 后重建）。 */
export interface ReplanKcSync {
  resolvedConcepts: ReturnType<typeof resolveTaskConcept>[];
  canonicalConceptIdsByName: Map<string, string>;
  stageKcAnnotation: KcAnnotation | null;
  cognitiveCore: CognitiveCoreLike | null;
  taskKeyOf: (index: number) => string;
  subtaskIdByTaskKey: Map<string, string>;
  materialRefsByTask: Record<string, unknown[]>;
  misconceptionHintsByTask: Record<string, unknown[]>;
  /** 任务级课堂材料本体（materialPayload；2026-11-18） */
  materialPayloadsByTask: Record<string, string>;
  /** 内部判分判据 sidecar（truthCard.criteria；2026-12-29 对齐 stage-enrichment） */
  kcCriteriaByTask: Record<string, Array<{ id: string; text: string }>>;
  /** 仅在本次真的合并了新 KC 输出时非空，供事务提交后重物化概念图 */
  kcAnnotationForGraph: KcAnnotation | null;
}

/**
 * 事务外准备：解析 canonical 概念身份、跑 path-kc-mapping、做沙盘 ref 对账。
 * 都是 best-effort——失败只告警，不阻断重排（conceptId 留空 / 沿用既有 kcAnnotation）。
 */
export async function prepareReplanKcSync(input: {
  userId: string;
  pathId: string;
  stageNumber: number;
  newTasks: ReplanNewTaskInput[];
  pathCognitiveDesign: PathCognitiveDesign | null;
  /** aiPromptTemplate 解析值（只读 cognitiveCore/cognitiveDesign；kcAnnotation 供跨阶段复用既有 KC） */
  parsedTemplate: {
    cognitiveCore?: CognitiveCoreLike | null;
    cognitiveDesign?: CognitiveCoreLike | null;
    kcAnnotation?: KcAnnotation | null;
    [key: string]: unknown;
  } | null;
  sortedMilestones: Array<{
    stageNumber?: unknown;
    title?: unknown;
    coreConceptName?: unknown;
    coreConceptId?: unknown;
    description?: unknown;
    goal?: unknown;
  }>;
  normalizedInput: unknown;
  stageDesignerInput: Record<string, unknown> | null;
  skipSandboxAudit: boolean;
  /** A10（学习者决定版）：学习者已采纳的课堂补充发现；只运输，不改既有 KC。 */
  acceptedEmergentCandidateKcs?: CandidateKcMappingInput[] | null;
}): Promise<ReplanKcSync> {
  const resolvedConcepts = input.newTasks.map((taskData) =>
    resolveTaskConcept(
      typeof taskData.linkedConcept === 'string' ? taskData.linkedConcept : null,
      input.pathCognitiveDesign,
      typeof taskData.linkedConcept === 'string' ? taskData.linkedConcept : null,
    )
  );
  const taskKeyOf = (index: number) => `replan-${input.stageNumber}-${index + 1}`;

  const canonicalConceptIdsByName = new Map<string, string>();
  try {
    const conceptNames = resolvedConcepts
      .map((resolved) => (resolved.conceptSource === 'linked-concept' ? resolved.linkedConceptName : null))
      .filter((name): name is string => !!name && !!name.trim());
    if (conceptNames.length > 0) {
      const resolved = await conceptRegistryService.resolveMany(input.userId, conceptNames, {
        source: 'write_time',
        level: 'concept',
        originPathId: input.pathId,
      });
      for (const [key, conceptId] of resolved) canonicalConceptIdsByName.set(key, conceptId);
    }
  } catch (error) {
    logger.warn('[path-replan] 任务概念身份预解析失败（best-effort，conceptId 留空）', {
      pathId: input.pathId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  // path-kc-mapping：对本阶段新任务重跑映射（best-effort，失败不阻断重排）。
  // 与生成链的渐进路径同口径：输入看全路径里程碑 + 本阶段新任务，结果按阶段增量合并进
  // 既有 kcAnnotation（整包替换会抹掉其他阶段已设计的 taskKcLinks）。
  const replanCognitiveCore = input.parsedTemplate?.cognitiveCore
    || input.parsedTemplate?.cognitiveDesign
    || null;
  // 与渐进生成链同口径（2026-12-11）：前序阶段已建好的 KC 清单随输入下发，
  // 让模型直接复用既有 kcId，避免重排新任务再造成近义新 KC。
  const existingKcs = extractExistingKcsFromTemplate(input.parsedTemplate);
  const currentMilestones = input.sortedMilestones.filter((m) => Number(m.stageNumber) === Number(input.stageNumber));
  const scopedMilestones = currentMilestones.length > 0 ? currentMilestones : input.sortedMilestones;
  const { scopedCore } = scopeCognitiveCoreToStage(
    replanCognitiveCore as Record<string, unknown> | null,
    scopedMilestones,
    input.newTasks,
  );
  const stageScopeText = buildStageScopeText(
    scopedMilestones,
    input.newTasks as Array<{ title?: unknown; description?: unknown; acceptanceHint?: unknown; acceptanceCriteria?: unknown }>,
  );
  const scopedPrerequisiteTree = scopePrerequisiteTreeToStage(
    replanCognitiveCore?.prerequisiteTree || null,
    stageScopeText,
  );
  let stageKcAnnotation: KcAnnotation | null = null;
  const baseKcMapperInput = {
    cognitiveCore: scopedCore,
    ...(existingKcs.length > 0 ? { existingKcs } : {}),
    milestones: scopedMilestones.map((m) => ({
      stageNumber: m.stageNumber,
      title: m.title,
      coreConcept: m.coreConceptName || m.coreConceptId,
      description: m.description,
      goal: m.goal,
    })),
    subtasks: input.newTasks.map((taskData, index) => {
      const extra = taskData as { description?: unknown; acceptanceCriteria?: unknown };
      return {
        taskKey: taskKeyOf(index),
        title: taskData.title,
        type: taskData.type,
        linkedConcept: taskData.linkedConcept,
        knowledgeType: taskData.knowledgeType,
        cognitiveLevel: taskData.cognitiveLevel,
        ...(typeof extra.description === 'string' && extra.description.trim()
          ? { description: extra.description.trim().slice(0, 160) }
          : {}),
        ...(typeof extra.acceptanceCriteria === 'string' && extra.acceptanceCriteria.trim()
          ? { acceptanceHint: extra.acceptanceCriteria.trim().slice(0, 120) }
          : {}),
      };
    }),
    prerequisiteTree: scopedPrerequisiteTree,
  };
  // A10：学习者已采纳候选随输入下发；空数组时不改变旧载荷（buildUserPayload 也不会发空 candidateKcs）。
  const kcMapperInput = input.acceptedEmergentCandidateKcs && input.acceptedEmergentCandidateKcs.length > 0
    ? { ...baseKcMapperInput, candidateKcs: input.acceptedEmergentCandidateKcs }
    : baseKcMapperInput;
  try {
    const kcResult = await executeKcMapperWithRetry(
      () => executeSkillWithResult(kcMapperDefinition, kcMapperInput),
      { pathId: input.pathId },
    );
    stageKcAnnotation = kcResult?.success && kcResult?.output ? (kcResult.output as KcAnnotation) : null;
  } catch (error) {
    logger.warn('[path-replan] KC 映射失败（best-effort）', {
      pathId: input.pathId,
      stageNumber: input.stageNumber,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (!stageKcAnnotation) {
    logger.warn('[path-replan] KC 映射无有效输出，重排后新任务将没有 taskKcLinks', {
      pathId: input.pathId,
      stageNumber: input.stageNumber,
    });
  } else {
    // 与 stage-enrichment 对齐：补写内部判分判据 kcCriteria 到任务草稿，供 recordReplanTaskSidecars 落 sidecar。
    const syntheticOutputs = [{
      stageNumber: input.stageNumber,
      subtasks: input.newTasks.map((taskData, index) => ({
        ...(taskData as Record<string, unknown>),
        title: typeof taskData.title === 'string' ? taskData.title : taskKeyOf(index),
      })),
    }];
    applyTruthCardCriteriaToStageOutputs(syntheticOutputs, stageKcAnnotation);
    for (let i = 0; i < input.newTasks.length; i += 1) {
      const updated = syntheticOutputs[0].subtasks[i] as { kcCriteria?: unknown };
      if (Array.isArray(updated?.kcCriteria) && updated.kcCriteria.length > 0) {
        (input.newTasks[i] as { kcCriteria?: unknown }).kcCriteria = updated.kcCriteria;
      }
    }
  }

  // #192：path-task-design / path-kc-mapping 纳入沙盘 ref 运行期对账（真实载荷即池）。
  // 多阶段重排逐阶段调用本函数，只在首个阶段做一次（与 contentSnapshot 同口径）。
  if (!input.skipSandboxAudit) {
    await auditPathStageAgentsSandboxRefs({
      pathId: input.pathId,
      normalizedInput: input.normalizedInput,
      stageDesignerPayload: input.stageDesignerInput || {},
      kcMapperPayload: kcMapperInput,
      warnContext: { boundary: 'replan', stageNumber: input.stageNumber },
    });
  }

  // 任务级 sidecar 收集器（key = 新 subtaskId；声明在事务外，事务重试时在事务内清空重建）
  return {
    resolvedConcepts,
    canonicalConceptIdsByName,
    stageKcAnnotation,
    cognitiveCore: replanCognitiveCore,
    taskKeyOf,
    subtaskIdByTaskKey: new Map<string, string>(),
    materialRefsByTask: {},
    misconceptionHintsByTask: {},
    materialPayloadsByTask: {},
    kcCriteriaByTask: {},
    kcAnnotationForGraph: null,
  };
}

/** 事务开始（含重试）时清空收集器，避免重复累加 / 残留上一轮的图标注。 */
export function resetReplanSyncCollectors(sync: ReplanKcSync): void {
  for (const key of Object.keys(sync.materialRefsByTask)) delete sync.materialRefsByTask[key];
  for (const key of Object.keys(sync.misconceptionHintsByTask)) delete sync.misconceptionHintsByTask[key];
  for (const key of Object.keys(sync.materialPayloadsByTask)) delete sync.materialPayloadsByTask[key];
  for (const key of Object.keys(sync.kcCriteriaByTask)) delete sync.kcCriteriaByTask[key];
  sync.subtaskIdByTaskKey.clear();
  sync.kcAnnotationForGraph = null;
}

/** 记录单个新任务的 taskKey→subtaskId 与任务级 sidecar（资料条目 / 迷思预判）。 */
export function recordReplanTaskSidecars(
  sync: ReplanKcSync,
  index: number,
  subtaskId: string,
  taskData: ReplanNewTaskInput,
): void {
  sync.subtaskIdByTaskKey.set(sync.taskKeyOf(index), subtaskId);
  // 任务 → 资料条目：按 subtaskId 落进 aiPromptTemplate.materialRefs.byTask（生成链同款）
  if (Array.isArray(taskData.materialRefs) && taskData.materialRefs.length) {
    sync.materialRefsByTask[subtaskId] = taskData.materialRefs;
  }
  // 任务 → 课堂材料本体（2026-11-18）：与 description 分离，课堂优先读它
  const materialPayload = (taskData as { materialPayload?: unknown }).materialPayload;
  if (typeof materialPayload === 'string' && materialPayload.trim()) {
    sync.materialPayloadsByTask[subtaskId] = materialPayload.trim().slice(0, 6000);
  }
  // 任务 → 内部判分判据（2026-12-29 对齐 stage-enrichment）
  const kcCriteria = (taskData as { kcCriteria?: unknown }).kcCriteria;
  if (Array.isArray(kcCriteria) && kcCriteria.length > 0) {
    const cleaned = kcCriteria
      .filter((c): c is { id: string; text: string } => !!c && typeof c === 'object' && typeof (c as { id?: unknown }).id === 'string' && typeof (c as { text?: unknown }).text === 'string');
    if (cleaned.length > 0) sync.kcCriteriaByTask[subtaskId] = cleaned;
  }
  // 任务 → 迷思预判：规范化后按 subtaskId 落进 aiPromptTemplate.misconceptionHints.byTask
  if (Array.isArray(taskData.anticipatedMisconceptions) && taskData.anticipatedMisconceptions.length) {
    sync.misconceptionHintsByTask[subtaskId] = taskData.anticipatedMisconceptions
      .map((hint) => {
        const record = (hint ?? {}) as Record<string, unknown>;
        return {
          conceptKey: typeof record.conceptKey === 'string' ? record.conceptKey.trim() : '',
          label: typeof record.label === 'string' ? record.label.trim() : '',
          why: typeof record.why === 'string' ? record.why.trim() : '',
        };
      })
      .filter((hint) => hint.conceptKey && hint.label)
      .slice(0, 2);
  }
}

/** canonical 身份（#168）：事务外预解析；未命中留 null，回填脚本可补。 */
export function resolveReplanCanonicalConceptId(
  sync: ReplanKcSync,
  linkedConceptName: string | null | undefined,
): string | null {
  return sync.canonicalConceptIdsByName.get(normalizeConceptKey(linkedConceptName)) ?? null;
}

/**
 * 事务内合并：把本阶段 sidecar / KC 标注并入模板写回补丁，并清掉被删任务的旧键与死链。
 * 返回的补丁由 service 展开进 aiPromptTemplate（只含本阶段涉及的三个键）。
 */
export function buildReplanKcAnnotationPatch(
  txParsed: ReplanTemplateSnapshot,
  sync: ReplanKcSync,
  staleTaskIds: string[],
  stageNumber: number,
): Record<string, unknown> {
  // 资料引用 / 迷思预判 sidecar 合并（#168）：保留其他阶段的键，清掉被删任务的旧键，
  // 写入本阶段新任务的键——此前重排只清 taskAdjustability，这两份 sidecar 会一直挂着已删
  // subtaskId 的孤儿条目，而新任务零引用（教学侧读不到资料与迷思预判）。
  const mergedMaterialRefsByTask: Record<string, unknown[]> = {
    ...existingByTaskMap(txParsed?.materialRefs),
    ...sync.materialRefsByTask,
  };
  const mergedMisconceptionHintsByTask: Record<string, unknown[]> = {
    ...existingByTaskMap(txParsed?.misconceptionHints),
    ...sync.misconceptionHintsByTask,
  };
  const mergedTaskMaterialsByTask: Record<string, string> = {
    ...(existingByTaskMap(txParsed?.taskMaterials) as unknown as Record<string, string>),
    ...sync.materialPayloadsByTask,
  };
  const mergedKcCriteriaByTask: Record<string, Array<{ id: string; text: string }>> = {
    ...(existingByTaskMap(txParsed?.kcCriteria) as unknown as Record<string, Array<{ id: string; text: string }>>),
    ...sync.kcCriteriaByTask,
  };
  for (const staleId of staleTaskIds) {
    delete mergedMaterialRefsByTask[staleId];
    delete mergedMisconceptionHintsByTask[staleId];
    delete mergedTaskMaterialsByTask[staleId];
    delete mergedKcCriteriaByTask[staleId];
  }

  // KC 标注（#168）：本阶段重映射结果按阶段增量合并（不整包替换，避免抹掉其他阶段），
  // 并把 taskKcLinks 绑到新 subtasks.id；被删任务的死链一并清掉，
  // 否则模板里持续堆积无主 taskKcLinks（读侧按 id/title 都不命中）。
  let mergedKcAnnotation: KcAnnotation | null = txParsed?.kcAnnotation || null;
  if (sync.stageKcAnnotation) {
    const merged = mergeKcStageAnnotation(
      mergedKcAnnotation,
      stageNumber,
      sync.stageKcAnnotation,
    );
    mergedKcAnnotation = bindKcLinksToSubtaskIds(merged, sync.subtaskIdByTaskKey) ?? null;
  }
  // 无论 path-kc-mapping 是否成功，被删任务的死链都要清掉（否则模板里持续堆积无主 taskKcLinks，
  // 读侧按 id/title 都不命中）。其他阶段的链接与无 taskId 的旧标注保持原样。
  if (mergedKcAnnotation && Array.isArray(mergedKcAnnotation.taskKcLinks)) {
    const staleIdSet = new Set(staleTaskIds);
    mergedKcAnnotation = {
      ...mergedKcAnnotation,
      taskKcLinks: mergedKcAnnotation.taskKcLinks.filter((link) => {
        const taskId = typeof link?.taskId === 'string' ? link.taskId : null;
        return !taskId || !staleIdSet.has(taskId);
      }),
    };
  }
  // D2-05：本阶段重映射后按剩余 byStage（含 legacy）裁剪顶层 conceptKcs/kcGraph，
  // 清掉只属于被删任务的 KC 节点与边，避免并集只增不减、陈旧的 KC 继续作为 existingKcs 下发。
  let kcAnnotationPruned = false;
  if (mergedKcAnnotation) {
    const pruned = pruneKcAnnotationByRemainingStages(mergedKcAnnotation);
    if (pruned !== mergedKcAnnotation) {
      kcAnnotationPruned = true;
      mergedKcAnnotation = pruned;
    }
  }
  // 本次真的合并了新 KC 输出，或裁剪掉了被删任务的孤儿 KC 时，重物化概念图；
  // 两者都没有（例如映射失败且 byStage 无可裁剪项）沿用既有图，不做无意义重写。
  sync.kcAnnotationForGraph = (sync.stageKcAnnotation || kcAnnotationPruned) ? mergedKcAnnotation : null;

  return {
    // #168：资料引用 / 迷思预判 sidecar（按新 subtaskId 键控，已清旧键）
    ...(Object.keys(mergedMaterialRefsByTask).length
      ? {
          materialRefs: {
            ...(isRecord(txParsed?.materialRefs) ? txParsed.materialRefs : {}),
            byTask: mergedMaterialRefsByTask,
          },
        }
      : {}),
    ...(Object.keys(mergedMisconceptionHintsByTask).length
      ? {
          misconceptionHints: {
            ...(isRecord(txParsed?.misconceptionHints) ? txParsed.misconceptionHints : {}),
            byTask: mergedMisconceptionHintsByTask,
          },
        }
      : {}),
    ...(Object.keys(mergedTaskMaterialsByTask).length
      ? {
          taskMaterials: {
            ...(isRecord(txParsed?.taskMaterials) ? txParsed.taskMaterials : {}),
            byTask: mergedTaskMaterialsByTask,
          },
        }
      : {}),
    ...(Object.keys(mergedKcCriteriaByTask).length
      ? {
          kcCriteria: {
            ...(isRecord(txParsed?.kcCriteria) ? txParsed.kcCriteria : {}),
            byTask: mergedKcCriteriaByTask,
          },
        }
      : {}),
    // #168：KC 标注（taskKcLinks 已绑新 subtasks.id；conceptKcs / kcGraph 同包）
    ...(mergedKcAnnotation ? { kcAnnotation: mergedKcAnnotation } : {}),
  };
}

/** 模板里既有的 byTask 映射：缺失或非对象回退空表（调用方拿结果展开合并）。 */
function existingByTaskMap(container: Record<string, unknown> | null | undefined): Record<string, unknown[]> {
  const byTask = container?.byTask;
  if (!byTask || typeof byTask !== 'object') return {};
  return byTask as Record<string, unknown[]>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * #168：概念图重物化（best-effort）。kcAnnotation 已随模板落库，这里把 kcGraph 前置边与
 * conceptKcs 的 part_of 嵌套搬进 concept_edges；失败不影响已提交的重排（与生成链同口径）。
 */
export async function materializeReplanConceptGraph(
  sync: ReplanKcSync,
  input: { userId: string; pathId: string; stageNumber: number },
): Promise<void> {
  const kcAnnotation = sync.kcAnnotationForGraph;
  if (!kcAnnotation) return;
  try {
    await conceptGraphService.materializePathGraph({
      userId: input.userId,
      pathId: input.pathId,
      kcAnnotation,
      cognitiveCore: sync.cognitiveCore,
    });
  } catch (graphError) {
    logger.warn('[path-replan] 概念图重物化失败（best-effort）', {
      pathId: input.pathId,
      stageNumber: input.stageNumber,
      error: graphError instanceof Error ? graphError.message : String(graphError),
    });
  }
}
