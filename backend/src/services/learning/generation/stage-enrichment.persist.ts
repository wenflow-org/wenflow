import prisma from '../../../config/database';
import { logger } from '../../../utils/logger';
import { withTransaction } from '../../../utils/with-transaction';
import { executeSkill } from '../../../skills';
import { recordKcMappingDegradation } from './kc-mapping-degradation';
import { runWithPathGenerationContext } from './generation-request-context';
import { auditPathStageAgentsSandboxRefs } from './stage-sandbox-ref-audit';
import { stageDesignerDefinition } from '../../../skills/path-task-design';
import {
  applyGranularityBoundsToHints,
  clampHintsToOneSitting,
  clampStageTasksToHints,
  ONE_SITTING_MAX_HOURS,
  orderStageTasksByTopology,
  remapStageTaskReferences,
  repairForwardReferences,
} from '../path-planning-hints';
import {
  appendDescriptionNote,
  reconcileDeliveryConservation,
} from './path-fill-note';
import { auditStageBudget } from './stage-budget-invariant';
import { auditGeneratedPath, reorderStageTasks } from './path-structure-integration';
import { sanitizeUserFacingText } from '../user-facing-text';
import { detectStageFiller, isStageFiller, detectCrossStageFiller, isCrossStageFiller } from './stage-filler';
import { buildSupplementRequest, mergeSupplementTasks, needsLessonSupplement } from './stage-task-supplement';
import { applyCrossStageDedup, buildExistingStageTitles } from './stage-cross-stage-dedup';
import {
  supplementZeroRefStage,
  createZeroRefSupplementGate,
  type ZeroRefSupplementAudit,
} from './stage-material-supplement';
import { schoolAnchorCoverage, type PathSchoolAnchor } from './school-anchor';
import { buildAnchorGoalNote } from './school-anchor-goal';
import { mapAndPersistKcAnnotation, mergeKcStageAnnotation, bindKcLinksToSubtaskIds, type KcAnnotation } from './kc-annotation';
import { assembleStageDesignerChannels } from '../../field-dispatcher';
import { extractPromptMaterials, STAGE_MATERIAL_LIMITS, collectMaterialSectionRefs } from '../../materials/material-prompt-projection';
import { buildSectionSemanticOrder } from '../../materials/material-semantic-order';
import { summarizeSectionRefPositions } from '../../materials/material-refs';
import { auditStageMaterialCoverage } from './stage-material-coverage-audit';
import type { PreviousStageOutcome } from './progressive-design';
import {
  assertGenerationRunFence,
  assertStageTasksPresent,
  calculateStageProgress,
} from '../path-generation-status';
import { assertPathMutationSafe, isPathMutationConflictError } from '../path-mutation-safety';
import { conceptRegistryService } from '../../learner/concept-registry.service';
import { conceptGraphService } from '../../learner/concept-graph.service';
import { normalizeConceptKey } from '../../memory/concept-key';
import {
  buildConceptMap,
  generateDisplayLabel,
  getSceneFramingNormalizedInput,
  normalizePathTaskType,
  parsePathCognitiveDesign,
  parsePathPromptTemplate,
  resolveMilestoneConcept,
  resolvePersistedNormalizedInput,
  resolveTaskConcept,
  taskMinutesToDisplayHours,
} from '../learning.helpers';
import type { GeneratePathData } from '../learning.types';
import { createDomainEvent } from '../../../events/contracts';
import { enqueueDomainEvent } from '../../../events/outbox.repository';
import { dashboardGuidanceSnapshotService } from '../../learner/DashboardGuidanceSnapshotService';
import {
  claimQueuedGenerationRun,
  failGenerationRun,
  getActiveGenerationRun,
  heartbeatGenerationRun,
  recordPathGenerationStageLog,
  restorePathAfterMutationConflict,
  restorePathStatusAfterRunSettled,
  startGenerationHeartbeat,
  updatePathGenerationStatus,
  createGenerationId,
} from './run-lifecycle';
import { listEmptyMilestoneIds } from './retry-policy';
import { buildStageMutationScope } from './stage-enrichment';
import { resolveTaskCognitiveLoad } from './task-cognitive-load';

interface StagePersistTask {
  taskKey?: string;
  title?: string | null;
  description?: string | null;
  type?: string | null;
  estimatedMinutes?: number | null;
  acceptanceHint?: string | null;
  /** 内部判分判据（truthCard.criteria，不给学员看）：随任务落 aiPromptTemplate.kcCriteria.byTask */
  kcCriteria?: Array<{ id: string; text: string }>;
  linkedConcept?: string | null;
  knowledgeType?: string | null;
  cognitiveLevel?: string | null;
  transferable?: boolean | null;
  adjustability?: unknown;
  materialRefs?: unknown;
  materialPayload?: unknown;
  anticipatedMisconceptions?: unknown;
  [key: string]: unknown;
}

interface StageDesignOutputLike {
  milestoneId: string;
  stageNumber: number;
  subtasks?: StagePersistTask[];
}

interface StageMaterialAuditLike {
  stageNumber: number;
  refs: number;
  combinedRefs: number;
  materialSupplement?: ZeroRefSupplementAudit;
}

type ParsedTemplateLike = ReturnType<typeof parsePathPromptTemplate>;
type CognitiveDesignLike = ReturnType<typeof parsePathCognitiveDesign>;
type TaskConceptMapLike = ReturnType<typeof buildConceptMap>;

interface StageMilestoneLike {
  id: string;
  stageNumber: number;
  title: string | null;
  goal?: string | null;
  coreConceptId?: string | null;
  estimatedHours?: number | null;
}

interface StageLearningPathLike {
  id: string;
  description?: string | null;
  estimatedHours?: number | null;
  milestones: StageMilestoneLike[];
}

interface StageEnrichmentContext {
  pathId: string;
  runId: string;
  data: GeneratePathData;
  options: { allowCompleted?: boolean; [key: string]: unknown };
  progressive: boolean;
  appendOnly: boolean;
  appendMilestoneIds: string[];
  restrictMilestoneIds: string[] | null;
  learningPath: StageLearningPathLike;
  allMilestones: Array<{ estimatedHours?: number | null }>;
  parsedTemplate: ParsedTemplateLike;
  normalizedInput: unknown;
  pathCognitiveDesign: CognitiveDesignLike;
  pathSchoolAnchor: PathSchoolAnchor | null;
  stageDesignRawOutputs: Record<string, unknown>;
  stageMaterialAudit: StageMaterialAuditLike[];
  zeroRefSupplementGate: { used: boolean };
  stageDesignOutputs: StageDesignOutputLike[];
  triggerSource: string;
  ctxState: { designedTaskCount: number; anchorGoalNotes: number; kcAnnotation: KcAnnotation | null };
  /** 本轮 KC 映射落空前读到的最新既有标注；progressive/appendOnly 回退保留用（P0-3）。 */
  preservedKcAnnotation?: KcAnnotation | null;
  subtaskIdByTaskKey: Map<string, string>;
  kcMappingDegraded: boolean;
  kcMappingError: string | null;
  materialRefsByTask: Record<string, unknown[]>;
  misconceptionHintsByTask: Record<string, unknown[]>;
  adjustabilityByTask: Record<string, 'core' | 'flexible'>;
  materialPayloadByTask: Record<string, string>;
  /** 内部判分判据 sidecar：taskId → truthCard.criteria（不写进 subtasks.acceptanceCriteria） */
  kcCriteriaByTask: Record<string, Array<{ id: string; text: string }>>;
  canonicalConceptIdsByName: Map<string, string>;
  taskConceptMap: TaskConceptMapLike;
  analysis: unknown;
  [key: string]: unknown;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function existingByTask(container: unknown): Record<string, unknown> {
  const record = asRecord(container);
  return record.byTask && typeof record.byTask === 'object'
    ? record.byTask as Record<string, unknown>
    : {};
}

/**
 * P0-3：progressive/appendOnly 落盘时，本阶段 KC 映射失败/空输出（next 为 null）
 * 不得覆盖整条路径既有 kcAnnotation——回退保留最新模板里的旧标注；
 * eager replace 语义不变（本轮映射失败即写 null，由降级标记暴露）。
 */
export function resolveKcAnnotationToPersist(params: {
  progressive: boolean;
  appendOnly: boolean;
  nextKcAnnotation: KcAnnotation | null | undefined;
  preservedKcAnnotation?: KcAnnotation | null;
  previousKcAnnotation?: unknown;
}): KcAnnotation | null {
  if (params.nextKcAnnotation) return params.nextKcAnnotation;
  if (!(params.progressive || params.appendOnly)) return null;
  if (params.preservedKcAnnotation && typeof params.preservedKcAnnotation === 'object') {
    return params.preservedKcAnnotation;
  }
  const previous = params.previousKcAnnotation;
  return previous && typeof previous === 'object' ? previous as KcAnnotation : null;
}

/**
 * P0 回归（2026-12-16）：`kcAnnotationToWrite` 必须在 `bindKcLinksToSubtaskIds` 之后计算。
 * 旧实现事务前先取快照、事务内绑定 `ctxState.kcAnnotation`，但落盘仍写旧快照 →
 * `taskKcLinks` 只剩 `taskKey`、`taskId` 丢失，读侧只能退回可能被改写的标题匹配。
 * 这里把「先按 taskKey 绑真实 subtaskId，再按渐进/追加/兜底语义决定写什么」收成一个纯函数，
 * 调用方在子任务创建完、`subtaskIdByTaskKey` 填满之后调用；事务重试时也会按本轮新 id 重绑。
 */
export function resolveBoundKcAnnotationForPersistence(params: {
  progressive: boolean;
  appendOnly: boolean;
  nextKcAnnotation: KcAnnotation | null | undefined;
  preservedKcAnnotation?: KcAnnotation | null;
  previousKcAnnotation?: unknown;
  subtaskIdByTaskKey: Map<string, string>;
}): { boundKcAnnotation: KcAnnotation | null; kcAnnotationToWrite: KcAnnotation | null } {
  const boundKcAnnotation = params.nextKcAnnotation
    ? (bindKcLinksToSubtaskIds(params.nextKcAnnotation, params.subtaskIdByTaskKey) ?? null)
    : null;
  return {
    boundKcAnnotation,
    kcAnnotationToWrite: resolveKcAnnotationToPersist({
      progressive: params.progressive,
      appendOnly: params.appendOnly,
      nextKcAnnotation: boundKcAnnotation,
      preservedKcAnnotation: params.preservedKcAnnotation,
      previousKcAnnotation: params.previousKcAnnotation,
    }),
  };
}

/**
 * P0-3：progressive/appendOnly 的 stageDesigns 是逐阶段追加的快照，
 * 落盘必须合并旧+新；eager replace 仍旧整体替换（旧阶段任务已被删除）。
 */
export function mergeStageDesignSnapshots(params: {
  progressive: boolean;
  appendOnly: boolean;
  previousStageDesigns?: unknown;
  incomingStageDesigns: Record<string, unknown>;
}): Record<string, unknown> {
  if (!(params.progressive || params.appendOnly)) return params.incomingStageDesigns;
  const previous = params.previousStageDesigns && typeof params.previousStageDesigns === 'object' && !Array.isArray(params.previousStageDesigns)
    ? params.previousStageDesigns as Record<string, unknown>
    : {};
  return { ...previous, ...params.incomingStageDesigns };
}

const STAGE_DESIGN_REVIEW_KEYS = ['pathReview', 'pathReviewHistory', 'pathReviewExperiment', 'finalAlignmentReview', 'finalAlignmentReviewHistory'] as const;

/**
 * stageDesign 与 path-review 并发时，stageDesign 通常拿着评审前的 parsedTemplate；
 * 写前重读最新 aiPromptTemplate，把评审字段合并回来，避免 pathReview 被旧 _generation 覆盖。
 */
export function mergeLatestReviewGeneration(
  previousGeneration: unknown,
  latestGeneration: unknown
): Record<string, unknown> {
  const base = previousGeneration && typeof previousGeneration === 'object' && !Array.isArray(previousGeneration)
    ? { ...previousGeneration as Record<string, unknown> }
    : {};
  const latest = latestGeneration && typeof latestGeneration === 'object' && !Array.isArray(latestGeneration)
    ? latestGeneration as Record<string, unknown>
    : {};
  for (const key of STAGE_DESIGN_REVIEW_KEYS) {
    if (latest[key] !== undefined) base[key] = latest[key];
  }
  return base;
}

/**
 * P1-3③：_generation 的自动重试/追加预算原为全路径累计且永不重置——
 * 3 次 append 预算耗尽后，后续阶段不再自动恢复。阶段设计成功即清零，
 * 让下一阶段的自动恢复重新拥有完整预算（当阶段失败仍由退避档位限流）。
 */
export function buildStageDesignSuccessGeneration(
  previousGeneration: unknown,
  patch: Record<string, unknown>
): Record<string, unknown> {
  const previous = previousGeneration && typeof previousGeneration === 'object' && !Array.isArray(previousGeneration)
    ? previousGeneration as Record<string, unknown>
    : {};
  return {
    ...previous,
    ...patch,
    stageDesignRetryCount: 0,
    stageDesignAppendCount: 0,
  };
}

export async function persistStageEnrichmentTx(ctx: Record<string, unknown>): Promise<void> {
    const typedCtx = ctx as unknown as StageEnrichmentContext;
    const { pathId, runId, data, options, progressive, appendOnly, appendMilestoneIds, restrictMilestoneIds, learningPath, allMilestones, parsedTemplate, normalizedInput, pathCognitiveDesign, pathSchoolAnchor, stageDesignRawOutputs, stageMaterialAudit, zeroRefSupplementGate, stageDesignOutputs, triggerSource, ctxState, preservedKcAnnotation, subtaskIdByTaskKey, kcMappingDegraded, kcMappingError, materialRefsByTask, misconceptionHintsByTask, adjustabilityByTask, materialPayloadByTask, kcCriteriaByTask, canonicalConceptIdsByName, taskConceptMap, analysis } = typedCtx;
    const stageDesignsToWrite = mergeStageDesignSnapshots({
      progressive,
      appendOnly,
      previousStageDesigns: parsedTemplate?.stageDesigns,
      incomingStageDesigns: stageDesignRawOutputs,
    });
    const normalizedInputRecord = normalizedInput && typeof normalizedInput === 'object'
      ? normalizedInput as Record<string, unknown>
      : {};
    await withTransaction(async (tx) => {
      // 事务可能因瞬时冲突整体重试：计数必须随每次尝试重置，避免重复累加
      ctxState.designedTaskCount = 0;
      // 同理：资料引用收集器声明在事务外，重试不清空会把上一次尝试的条目累加进模板
      for (const key of Object.keys(materialRefsByTask)) delete materialRefsByTask[key];
      for (const key of Object.keys(misconceptionHintsByTask)) delete misconceptionHintsByTask[key];
      for (const key of Object.keys(materialPayloadByTask)) delete materialPayloadByTask[key];
      for (const key of Object.keys(kcCriteriaByTask)) delete kcCriteriaByTask[key];
      for (const key of Object.keys(adjustabilityByTask)) delete adjustabilityByTask[key];
      subtaskIdByTaskKey.clear();
      await assertGenerationRunFence(tx, pathId, runId);
      const lockedPath = await tx.learning_paths.updateMany({
        where: { id: pathId, activeGenerationRunId: runId },
        data: { updatedAt: new Date() }
      });
      if (lockedPath.count !== 1) throw new Error('GENERATION_RUN_FENCED');
      await assertPathMutationSafe(
        tx,
        pathId,
        appendOnly ? 'append-tasks' : 'replace-tasks',
        buildStageMutationScope(appendOnly, appendMilestoneIds, options.allowCompleted)
      );
      for (const milestone of learningPath.milestones) {
        if (!appendOnly) {
          await tx.subtasks.deleteMany({ where: { milestoneId: milestone.id } });
        }
        const stageOutput = stageDesignOutputs.find((item: StageDesignOutputLike) => item.milestoneId === milestone.id);
        const stageTasks = stageOutput?.subtasks || [];
        // R6-1 filler 观测（只观测不阻断）：R5 容量扩容后评审实证 filler ~10-15%
        //（同对象第三遍、同卡三遍、循环多跑轮次、回锅填空四模式）。强删会误伤合法
        // consolidation（同对象第二遍整合是设计内），故只落 log 供后续决策。
        const fillerReport = detectStageFiller(stageTasks as unknown as Array<{ title?: string }>);
        if (isStageFiller(fillerReport)) {
          logger.warn('[stage-enrichment] 阶段任务检出 filler 形态（观测，不阻断）', {
            pathId: learningPath.id,
            milestoneId: milestone.id,
            stageNumber: milestone.stageNumber,
            tasks: stageTasks.length,
            duplicatePairs: fillerReport.duplicatePairs.slice(0, 3).map((p) => `${p.a.slice(0, 18)}≈${p.b.slice(0, 18)}`),
            repeatedObjects: fillerReport.repeatedObjects.slice(0, 4).map((o) => `${o.object}×${o.hits}`),
          });
        }
        // 阶段估时回写：以本阶段任务分钟汇总为准（ceil 到整小时），供各处展示与路径汇总使用
        const stageTotalMinutes = stageTasks
          .reduce((sum, t) => sum + (Number(t?.estimatedMinutes) || 0), 0);
        // 2026-10-26 迭代 1：ceil 改保留一位小数（见下方 stageHours 同源修复说明）；
        // 下限同为 0.1 而非 1（短课路径不该被抬到 1 小时，见下方说明）。
        const stageNormalizedHours = stageTasks.length > 0
          ? taskMinutesToDisplayHours(stageTotalMinutes)
          : null;

        for (let j = 0; j < stageTasks.length; j++) {
          const taskData = stageTasks[j];
          const resolvedConcept = resolveTaskConcept(
            typeof taskData.linkedConcept === 'string' ? taskData.linkedConcept : null,
            pathCognitiveDesign,
            typeof taskData.linkedConcept === 'string' ? taskData.linkedConcept : null,
            taskConceptMap,
          );
          const displayLabel = generateDisplayLabel(taskData.knowledgeType || null, taskData.cognitiveLevel || null)
            || (taskData.knowledgeType && taskData.cognitiveLevel ? `${taskData.knowledgeType} + ${taskData.cognitiveLevel}` : null);

          const subtaskId = `st_${Date.now()}_${Math.random().toString(36).substring(2, 9)}_${milestone.stageNumber}_${j}`;
          // 稳定键 → 真实 id 登记（issue #179）：键在 path-kc-mapping 之前按原顺序分配并写在任务对象上，
          // 同阶段重排的浅拷贝会带着它流动，这里按属性取回即可（不再依赖对象身份）。
          const taskKey = taskData?.taskKey;
          if (taskKey) subtaskIdByTaskKey.set(taskKey, subtaskId);
          // 任务 → 可调整性（动态规划）：skill 侧已归一为 core|flexible，未给值时按 core 保守处理
          adjustabilityByTask[subtaskId] = taskData.adjustability === 'flexible' ? 'flexible' : 'core';
          // 任务 → 资料条目（skill 侧已逐字核对）：按 subtaskId 落进 aiPromptTemplate.materialRefs.byTask
          if (Array.isArray(taskData.materialRefs) && taskData.materialRefs.length) {
            materialRefsByTask[subtaskId] = taskData.materialRefs;
          }
          // 任务 → 课堂材料本体（2026-11-18）：与 description 分离，列表页保持短简介
          const materialPayload = taskData.materialPayload;
          if (typeof materialPayload === 'string' && materialPayload.trim()) {
            materialPayloadByTask[subtaskId] = materialPayload.trim().slice(0, 6000);
          }
          // 任务 → 内部判分判据（2026-12-23）：truthCard.criteria 只给课堂锚与简答裁判，
          // 不进 acceptanceCriteria（那条会原样出现在路径页「学完本节」，等于课前给答案）。
          if (Array.isArray(taskData.kcCriteria) && taskData.kcCriteria.length) {
            kcCriteriaByTask[subtaskId] = taskData.kcCriteria
              .map((criterion) => ({
                id: String(criterion?.id || '').trim(),
                text: String(criterion?.text || '').trim(),
              }))
              .filter((criterion) => criterion.text)
              .slice(0, 8);
          }
          // 任务 → 迷思预判（课前注入半条链）：规范化后按 subtaskId 落进 aiPromptTemplate.misconceptionHints.byTask
          const anticipatedMisconceptions = taskData.anticipatedMisconceptions;
          if (Array.isArray(anticipatedMisconceptions) && anticipatedMisconceptions.length) {
            misconceptionHintsByTask[subtaskId] = anticipatedMisconceptions
              .map((hint: unknown) => {
                const hintRecord = asRecord(hint);
                return {
                  conceptKey: typeof hintRecord.conceptKey === 'string' ? hintRecord.conceptKey.trim() : '',
                  label: typeof hintRecord.label === 'string' ? hintRecord.label.trim() : '',
                  why: typeof hintRecord.why === 'string' ? hintRecord.why.trim() : '',
                };
              })
              .filter((hint) => hint.conceptKey && hint.label)
              .slice(0, 2);
          }
          // 用户可见文本收口（2026-10-12）：任务标题/描述不得含内部流程术语（如「回捞」）——
          // 任务标题在学习路径页直接渲染，实测「回捞学科全景框架并校准理论映射」漏出过
          const taskTitle = sanitizeUserFacingText(taskData.title || `任务${j + 1}`);
          const taskDescription = sanitizeUserFacingText(taskData.description || '');
          if (taskTitle.replaced.length > 0 || taskDescription.replaced.length > 0) {
            logger.warn('[stage-enrichment] 任务文本含内部流程术语，已替换为学习者语言', {
              pathId: learningPath.id,
              stageNumber: milestone.stageNumber,
              title: taskData.title,
              replaced: [...new Set([...taskTitle.replaced, ...taskDescription.replaced])],
            });
          }
          // 认知负荷（2026-12-23）：此前这一列只有 schema 默认 'medium'，写入侧从不赋值，
          // 全部任务恒为 medium，下游按负荷排课/降级等于没有输入。这里用生成期已有的
          // Bloom 层级 × 知识类型 × 单课分钟确定性推导；无任何信号时保持 null（走列默认）。
          const cognitiveLoad = resolveTaskCognitiveLoad({
            cognitiveLevel: taskData.cognitiveLevel,
            knowledgeType: taskData.knowledgeType,
            estimatedMinutes: taskData.estimatedMinutes,
          });
          await tx.subtasks.create({
            data: {
              id: subtaskId,
              milestoneId: milestone.id,
              userId: data.userId,
              title: taskTitle.text || `任务${j + 1}`,
              description: taskDescription.text,
              taskType: normalizePathTaskType(taskData.type),
              estimatedMinutes: taskData.estimatedMinutes || 30,
              ...(cognitiveLoad ? { cognitiveLoad } : {}),
              acceptanceCriteria: taskData.acceptanceHint || '',
              coreConcept: resolvedConcept.linkedConceptName || null,
              linkedConceptId: resolvedConcept.linkedConceptId || null,
              linkedConceptName: resolvedConcept.linkedConceptName || null,
              // canonical 身份（事务外预解析；未命中留 null，回填脚本可补）
              conceptId: canonicalConceptIdsByName.get(normalizeConceptKey(resolvedConcept.linkedConceptName)) ?? null,
              knowledgeType: taskData.knowledgeType || null,
              cognitiveLevel: taskData.cognitiveLevel || null,
              displayLabel,
              learningObjectives: null,
              transferable: taskData.transferable ?? false,
              annotationConfidence: null,
              order: j,
              status: 'todo',
              updatedAt: new Date()
            }
          });
          ctxState.designedTaskCount += 1;
        }
      }

      // 阶段/路径估时回写：任务分钟汇总（ceil 整小时）覆盖骨架期 LLM 粗估
      let pathTotalMinutes = 0;
      let pathNormalizedHours = 0;
      // #56：逐阶段记录回写后的学时，供收尾的不变量审计使用（回写前是骨架粗估，判不出退化）
      const stageHoursForAudit: Array<{ stageNumber: number; title: string | null; estimatedHours: number | null }> = [];
      // #55：路径级对账要的是「计划」而不是回写后的任务汇总——必须在循环前从骨架锚取
      // （循环内 tx.milestones.update 之后 learningPath.milestones 仍是旧值，语义上也是锚）。
      const plannedAnchorHours = allMilestones.reduce(
        (sum: number, milestone: { estimatedHours?: number | null }) => sum + (Number(milestone.estimatedHours) || 0),
        0,
      );
      for (const milestone of learningPath.milestones) {
        const stageOutput = stageDesignOutputs.find((item: StageDesignOutputLike) => item.milestoneId === milestone.id);
        const stageTasks = stageOutput?.subtasks || [];
        const stageTotalMinutes = stageTasks
          .reduce((sum, t) => sum + (Number(t?.estimatedMinutes) || 0), 0);
        pathTotalMinutes += stageTotalMinutes;
        // 阶段学时回写（2026-10-26 迭代 1）：此前用 Math.ceil 向上取整，N 个阶段各取整一次，
        // 累积误差让「路径标称」永远比「任务实排」高 5–13%（20 条实测：中位比值 0.90，
        // eng-syntax 最差 0.61——标 10h 实排 6.1h）。改为保留一位小数，标称与实排同口径；
        // 展示层如需整数由前端格式化，不在数据层制造偏差。
        // 下限（2026-10-26 修复 5 副作用）：原为硬编码 1 小时，对「一次 20 分钟」的短课路径
        // 会把每阶段 0.3-0.6h 抬到 1h，5 个阶段累计虚增 3h（实测 phil-sci 标 5h 实排 2.1h，
        // 比值 0.43）。下限应服从单次可用时间：锚到本阶段任务的真实分钟，仅保留「不能为 0」
        // 这一条底线。
        const stageHours = stageTasks.length > 0
          ? taskMinutesToDisplayHours(stageTotalMinutes)
          : null;
        stageHoursForAudit.push({
          stageNumber: milestone.stageNumber,
          title: milestone.title ?? null,
          estimatedHours: stageHours,
        });
        // 里程碑 canonical 概念身份（issue #166）：`coreConceptId` 是 path 内局部序号（concept-N），
        // 概念图「去练习」锚点按 canonical `conceptId` 跨表 join；落库侧此前从不写该列，故在此用
        // 与子任务同一张预解析表回填（同一 `resolveMilestoneConcept` 语义，命中认知设计才取 canonical）。
        const milestoneConcept = resolveMilestoneConcept(
          milestone.coreConceptId, pathCognitiveDesign, milestone.coreConceptId,
        );
        const milestoneCanonicalId = milestoneConcept.conceptSource === 'linked-concept' && milestoneConcept.coreConceptName
          ? canonicalConceptIdsByName.get(normalizeConceptKey(milestoneConcept.coreConceptName)) ?? null
          : null;
        if (stageHours !== null) {
          // 路径总学时不再累加「逐阶段四舍五入后的小时」——那会把 375min 算成 6.4h。
          // 末尾统一由 pathTotalMinutes/60 一次换算（与任务明细可逐条核对）。
          // 阶段级「时间说明」拼接已下线（2026-10-25 方向改造）：实证它把内部预算口径差
          // （锚 13h vs 任务 6h）裸露给学习者；预算链「承诺为顶」重锚后锚≈任务，触发源
          // 消失。真欠交付由路径级 buildPathFillNote 声明 + delivery 审计对账（delivery-ratio
          // 仍识别存量行的时间说明/容量说明）。存量数据不改写。
          // 阶段目标锚补齐（b3 评审）：模型自发引用率 ~30%（抽签），缺锚时确定性追加对照括注
          const anchorNote = buildAnchorGoalNote(pathSchoolAnchor, String(milestone.goal || ''));
          const anchorGoalBase = anchorNote
            ? String(milestone.goal || '').replace(/[。.;；\s]+$/, '') // 收掉句尾标点，避免「。（月考前）」
            : null;
          if (anchorNote) {
            ctxState.anchorGoalNotes += 1;
          }
          await tx.milestones.update({
            where: { id: milestone.id },
            data: {
              estimatedHours: stageHours,
              ...(milestoneCanonicalId ? { conceptId: milestoneCanonicalId } : {}),
              ...(anchorNote && anchorGoalBase !== null ? { goal: `${anchorGoalBase}${anchorNote}` } : {}),
              updatedAt: new Date(),
            }
          });
        } else if (milestoneCanonicalId) {
          // 无任务阶段不会走进上面的学时回写分支，但仍需补 canonical 身份（否则该里程碑锚点恒空）
          await tx.milestones.update({
            where: { id: milestone.id },
            data: { conceptId: milestoneCanonicalId },
          });
        }
      }
      // 任务↔KC 连接键收稳（issue #179）：path-kc-mapping 只能按标题回写链接，而标题是会被改写的
      // 自然语言（落库前经 sanitizeUserFacingText），同名任务更无法在标题上区分。落库前按模型
      // 逐字回显的 taskKey 把链路绑到真实 subtasks.id 上，读侧即可按 id 精确匹配，标题退为兜底键。
      // 未回显 taskKey 的链接（旧标注 / 模型漏回显）原样保留，由读侧回退标题并集。
      // P0 回归（2026-12-16）：kcAnnotationToWrite 必须在这里（绑定之后）计算，不能再在事务前
      // 预取旧快照，否则写回的 taskKcLinks 只有 taskKey 没有 taskId。事务重试时 subtaskIdByTaskKey
      // 会重新填充，这里也随每次尝试重新绑定，确保 taskId 是最终创建的那批 subtask。
      const kcPersistValues = resolveBoundKcAnnotationForPersistence({
        progressive,
        appendOnly,
        nextKcAnnotation: ctxState.kcAnnotation,
        preservedKcAnnotation,
        previousKcAnnotation: parsedTemplate?.kcAnnotation,
        subtaskIdByTaskKey,
      });
      ctxState.kcAnnotation = kcPersistValues.boundKcAnnotation;
      const kcAnnotationToWrite = kcPersistValues.kcAnnotationToWrite;
      // 路径总学时 = 全部任务分钟一次换算（2026-11-11 R9）：逐阶段 round 再相加会把
      // 375min 算成 6.4h（1.7+1.7+1.3+1.7），与任务明细对不上。
      pathNormalizedHours = pathTotalMinutes > 0
        ? taskMinutesToDisplayHours(pathTotalMinutes)
        : 0;
      // 终局预算夹已退役（2026-12-05）：此前全路径生成收尾时若任务实排超过目标 1.15 倍，会把
      // 每节课的分钟与阶段学时一并等比缩放。学时是展示用粗估（= 任务分钟之和），不再按目标
      // 改数字；参考预算只进对账报告（budgetConservation）。
      // 容量对表（2026-09-30 b3 评审实证：rw-school5-62 每天 60 分钟 × 25 天 = 25h 容量，
      // 路径却排了 41h——总量超容量 1.64 倍且没有任何环节拦截，学习者问「每天一小时够吗」
      // 时平台给的是排不完的计划）。结构化容量（sessionsLengthMin × totalSessions）存在时
      // 如实记账并 warn：优先保证可执行性口径，不裁剪——超出只做可见提示（见下）。
      const capacityMinutes = (() => {
        const td = asRecord(normalizedInputRecord.timeDimensions);
        const len = Number(td.sessionsLengthMin);
        const sessions = Number(td.totalSessions);
        if (Number.isFinite(len) && len > 0 && Number.isFinite(sessions) && sessions > 0) return len * sessions;
        const weeks = Number(td.totalWeeks);
        const perWeek = Number(td.sessionsPerWeek);
        if (Number.isFinite(len) && len > 0 && Number.isFinite(weeks) && weeks > 0 && Number.isFinite(perWeek) && perWeek > 0) return len * weeks * perWeek;
        return null;
      })();
      const capacityOverload = capacityMinutes !== null && pathTotalMinutes > capacityMinutes * 1.05
        ? {
            pathMinutes: pathTotalMinutes,
            capacityMinutes,
            ratio: Math.round((pathTotalMinutes / capacityMinutes) * 100) / 100,
          }
        : null;
      if (capacityOverload) {
        logger.warn('[stage-enrichment] 路径总量超出学习者时间容量（计划排不完）', {
          pathId: learningPath.id,
          ...capacityOverload,
        });
      }
      // 超出可用时间的对外声明（2026-10-02 小陈案例 P0-2）：60h 预算排出 101h 只留在内部日志，
      // 学习者看到的是一份排不完的计划且无任何提示。追加到 description（前端路径详情直接读），
      // 事实口径、不擅自裁剪——裁剪策略（缩范围 vs 摊长期限）是产品拍板项。
      // 学时降维（2026-12-05）后这是唯一保留的学时类提示：它只在学习者给出显式的结构化时间
      // （课次，或「每周几次 × 周数」）时成立；没有显式预算就没有「超出」可言。
      // 此前另有两段随守恒机制一起退役：【课时容量提示】（按已不再执行的结构容量判「装不下」）
      // 与【课时说明】（拿模型的粗估标签当计划、指责任务分钟「缩水」）——两者都是内部算术入文案。
      // 单阶段路径没有「前几个阶段 / 后面的」可分（2026-12-05 允许 1 阶段后补的分支）。
      const overloadDeclaration = capacityOverload
        ? `【时间预算提示】按你当前的学习节奏，这份路径全部学完约需 ${Math.round(pathTotalMinutes / 60)} 小时，超出你可用时间的约 ${Math.round((capacityOverload.ratio - 1) * 100)}%。目标本身不受影响，但按原节奏会超出期限：${
          allMilestones.length > 1
            ? '可以先专注前几个阶段，学完再续后面的，或适当增加每周学习时间。'
            : '可以先专注其中最核心的部分，或适当增加每周学习时间。'
        }`
        : null;
      const existingDescription = String(learningPath.description || '');
      const descriptionWithNotes = overloadDeclaration && !existingDescription.includes('【时间预算提示】')
        ? appendDescriptionNote(existingDescription, overloadDeclaration)
        : null;
      // 实际交付落库：审计脚本据此对账「模型计划的学时 vs 实际拆出的任务分钟」。
      // 同样只在全路径生成时写——部分片段写进去会被读成整条路径的交付量。
      const fullPathRun = !appendOnly && !progressive && !restrictMilestoneIds;
      const reconciledConservation = fullPathRun
        ? reconcileDeliveryConservation({
            conservation: parsedTemplate.budgetConservation,
            deliveredHours: pathNormalizedHours,
            declaration: 'none',
          })
        : null;
      if (pathSchoolAnchor && ctxState.anchorGoalNotes > 0) {
        logger.info('[school-anchor] 阶段目标缺锚，已按确定性括注补齐', {
          runId,
          pathId: learningPath.id,
          stagesPatched: ctxState.anchorGoalNotes,
          totalStages: allMilestones.length,
        });
      }
      // 浮点收尾（2026-10-27 R8 冒烟实证 A13=6.600000000000001）：阶段小时逐项累加会带 IEEE754 尾巴，
      // 写路径总学时前统一保留一位小数（下界 0.1），与标称/展示口径一致。
      // 2026-11-20：渐进/追加模式只生成了路径的一个片段，不能把片段任务分钟当成整条路径总学时——
      // 否则 4 阶段/9.4h 的骨架在第 1 阶段生成后会显示成 1.9h，还会让后续阶段误判成「一节课」路径。
      // 片段模式取「骨架锚」与本轮实际交付的较大值；全路径模式仍以真实任务汇总为准。
      const pathHoursForWrite = (progressive || appendOnly)
        ? Math.max(pathNormalizedHours, plannedAnchorHours)
        : pathNormalizedHours;
      const pathHoursToWrite = pathHoursForWrite > 0
        ? Math.max(0.1, Math.round(pathHoursForWrite * 10) / 10)
        : undefined;

      // #56 阶段预算不变量：阶段预算必须按内容反推，不能恒等复制上游总量（等分/全等于总量
      // 都是退化形态）。这里只做可见化：判成 violations → warn + 落 aiPromptTemplate，
      // 由 `npx ts-node --transpile-only scripts/audit-stage-budget.ts` 汇总存量比例。怎么重新分配是产品决策，不在此处擅自裁剪。
      const stageBudgetAudit = auditStageBudget({
        pathEstimatedHours: pathNormalizedHours || null,
        upstreamBudgetHours: Number(asRecord(analysis).estimatedTotalHours) || Number(learningPath.estimatedHours) || null,
        stages: stageHoursForAudit,
        capacityMinutes,
      });
      if (!stageBudgetAudit.ok) {
        logger.warn('[stage-enrichment] 阶段预算不变量未通过（阶段预算可能退化成复制/等分）', {
          runId,
          pathId: learningPath.id,
          violations: stageBudgetAudit.violations.map((violation) => violation.kind),
          detail: stageBudgetAudit.violations.map((violation) => violation.detail).join('；'),
        });
      }

      // 结构确定性审计（2026-10-24）：前置缺口 / 重复任务 / 课时偏差。只记录不重排，
      // 写入 aiPromptTemplate.pathAudit 供离线评审与后续生成修复消费。
      // 2026-10-25 排序修复：stageDesignOutputs 按批次并发完成序 push（并发=2），
      // 直接喂审计会把 stage-1 任务编到 stage-2 之后，制造虚假 lateCrossStage 告警
      // （离线评审实证：uqcit3l/yng73ae/n9qzgpm 的「前置 KC 第 N 个」编号全部错位）。
      // 审计与消费方一律按 stageNumber 排序，DB 里程碑顺序不受影响。
      const stagesInOrder = [...stageDesignOutputs].sort((a, b) => a.stageNumber - b.stageNumber);
      const structureAudit = ctxState.kcAnnotation
        ? auditGeneratedPath({
            stages: stagesInOrder as unknown as Parameters<typeof auditGeneratedPath>[0]['stages'],
            kcAnnotation: ctxState.kcAnnotation,
            totalMinutes: pathTotalMinutes,
            afterHours: Number(asRecord(parsedTemplate.budgetConservation).after) || null,
            delivery: (reconciledConservation as { delivery?: string } | null)?.delivery ?? null,
          })
        : null;
      // path-kc-mapping 失败此前静默降级（ctxState.kcAnnotation=null → 审计整个不跑，路径照样 success，
      // 离线评审才发现 3 条路径 KC/审计双双丢失）。落显式标记：可见、可统计、可告警。
      const auditDisabledReason = ctxState.kcAnnotation
        ? null
        : ((progressive || appendOnly) ? 'path-kc-mapping-failed' : 'path-kc-mapping-persist-failed');
      if (structureAudit && structureAudit.issues.length > 0) {
        logger.warn('[stage-enrichment] 路径结构审计发现问题（只记录，不重排）', {
          pathId: learningPath.id,
          issues: structureAudit.issues.slice(0, 8).map((issue) => issue.kind),
          stats: structureAudit.stats,
        });
      }

      // 评审回写与 stageDesign 并发：parsedTemplate 可能在评审完成前读取；写前重读最新评审字段。
      const latestTemplateBeforeWrite = parsePathPromptTemplate(
        (await tx.learning_paths.findUnique({ where: { id: learningPath.id }, select: { aiPromptTemplate: true } }))?.aiPromptTemplate || null
      );
      const latestGenerationBeforeWrite = latestTemplateBeforeWrite?._generation;
      const previousGenerationForStageDesign = mergeLatestReviewGeneration(
        parsedTemplate?._generation,
        latestGenerationBeforeWrite
      );
      const priorKcMapping = parsedTemplate?._generation?.kcMapping;
      // 只有本阶段真的降级才覆盖；「本轮无任务而 skipped」不能把前一轮的 degraded 洗白。
      const nextKcMapping: 'succeeded' | 'degraded' | 'skipped' = ctxState.kcAnnotation
        ? 'succeeded'
        : kcMappingDegraded || priorKcMapping === 'degraded'
          ? 'degraded'
          : 'skipped';

      await tx.learning_paths.update({
        where: { id: learningPath.id },
        data: {
          ...(pathHoursToWrite !== undefined ? { estimatedHours: pathHoursToWrite } : {}),
          ...(descriptionWithNotes ? { description: descriptionWithNotes } : {}),
          aiPromptTemplate: JSON.stringify({
            ...parsedTemplate,
            stageDesigns: stageDesignsToWrite,
            kcAnnotation: kcAnnotationToWrite,
            ...(capacityOverload ? { capacityOverload } : {}),
            ...(reconciledConservation ? { budgetConservation: reconciledConservation } : {}),
            ...(stageBudgetAudit.ok ? {} : { stageBudgetAudit: stageBudgetAudit.violations }),
            ...(structureAudit && structureAudit.issues.length > 0 ? { pathAudit: structureAudit } : {}),
            ...(auditDisabledReason ? { pathAuditDisabled: auditDisabledReason } : {}),
            ...(Object.keys(materialRefsByTask).length
              ? {
                  materialRefs: {
                    ...(parsedTemplate?.materialRefs && typeof parsedTemplate.materialRefs === 'object' ? parsedTemplate.materialRefs : {}),
                    // 追加/渐进设计**合并**既有 byTask（否则 stage N+1 的设计会抹掉 stage N 的
                    // 引用——append 不删既有任务，refs 也不能丢）；eager replace 保持整体替换
                    // （旧 subtaskId 已随 replace 失效，合并只会留垃圾键）。
                    byTask: (appendOnly || progressive)
                      ? {
                          ...existingByTask(parsedTemplate?.materialRefs),
                          ...materialRefsByTask,
                        }
                      : materialRefsByTask,
                  },
                }
              : {}),
            ...(Object.keys(misconceptionHintsByTask).length
              ? {
                  // 迷思预判 sidecar：合并语义与 materialRefs 相同（append/progressive 保留旧任务）
                  misconceptionHints: {
                    ...(parsedTemplate?.misconceptionHints && typeof parsedTemplate.misconceptionHints === 'object' ? parsedTemplate.misconceptionHints : {}),
                    byTask: (appendOnly || progressive)
                      ? {
                          ...existingByTask(parsedTemplate?.misconceptionHints),
                          ...misconceptionHintsByTask,
                        }
                      : misconceptionHintsByTask,
                  },
                }
              : {}),
            ...(Object.keys(materialPayloadByTask).length
              ? {
                  // 课堂材料 sidecar：合并语义与 materialRefs 相同（append/progressive 保留旧任务）
                  taskMaterials: {
                    ...(parsedTemplate?.taskMaterials && typeof parsedTemplate.taskMaterials === 'object' ? parsedTemplate.taskMaterials : {}),
                    byTask: (appendOnly || progressive)
                      ? {
                          ...existingByTask(parsedTemplate?.taskMaterials),
                          ...materialPayloadByTask,
                        }
                      : materialPayloadByTask,
                  },
                }
              : {}),
            ...(Object.keys(kcCriteriaByTask).length
              ? {
                  // 内部判分判据 sidecar（2026-12-23）：truthCard.criteria 的落点。
                  // 合并语义与 taskMaterials 相同（append/progressive 保留旧任务）。
                  // 只有课堂锚与简答裁判读它，路径页/学员侧永远不展示。
                  kcCriteria: {
                    ...(parsedTemplate?.kcCriteria && typeof parsedTemplate.kcCriteria === 'object' ? parsedTemplate.kcCriteria : {}),
                    byTask: (appendOnly || progressive)
                      ? {
                          ...existingByTask(parsedTemplate?.kcCriteria),
                          ...kcCriteriaByTask,
                        }
                      : kcCriteriaByTask,
                  },
                }
              : {}),
            ...(Object.keys(adjustabilityByTask).length
              ? {
                  // 可调整性 sidecar：合并语义与 materialRefs 相同（append/progressive 保留旧任务）
                  taskAdjustability: {
                    ...(parsedTemplate?.taskAdjustability && typeof parsedTemplate.taskAdjustability === 'object' ? parsedTemplate.taskAdjustability : {}),
                    byTask: (appendOnly || progressive)
                      ? {
                          ...existingByTask(parsedTemplate?.taskAdjustability),
                          ...adjustabilityByTask,
                        }
                      : adjustabilityByTask,
                  },
                }
              : {}),
            _generation: buildStageDesignSuccessGeneration(previousGenerationForStageDesign, {
              stageDesign: 'succeeded',
              kcMapping: nextKcMapping,
              ...(kcMappingDegraded ? { kcMappingError, kcMappingAt: new Date().toISOString() } : { kcMappingError: null }),
              lastError: null,
              sourceConversationId: data.sourceConversationId || null,
              triggerSource,
              ...(progressive ? { progressive: true } : {}),
              ...(stageMaterialAudit.length
                ? {
                    // 资料覆盖审计（2026-10-17）：逐阶段引用条数与章节序号范围 + 零引用阶段。
                    // 与 A/B 的「后半引用」同源，运维/复算可直接读，不需再跑探针。
                    // 2026-10-19（#119 优化项 1）：零引用阶段经定向补课后 refs 已按补后清单重算，
                    // `zeroRefStages` 即补后缺口（下降幅度 = 补课效果）。
                    materialCoverage: {
                      // 口径声明（2026-10-20，#119）：stages[].refs / zeroRefStages = **任务级**；
                      // 需要与「后半引用 / refPct」同口径时读 combinedRefs / zeroCombinedRefStages。
                      refScope: 'task',
                      stages: [...stageMaterialAudit].sort((a, b) => a.stageNumber - b.stageNumber),
                      zeroRefStages: stageMaterialAudit
                        .filter((item: StageMaterialAuditLike) => item.refs === 0)
                        .map((item: StageMaterialAuditLike) => item.stageNumber)
                        .sort((a: number, b: number) => a - b),
                      // 里程碑级 + 任务级（与 collectRefs / milestoneRefs 度量同口径）的零引用阶段。
                      // 旧读数只报任务级，复算时误以为能从路径对象对出 issue 里的 3/74——见 #119。
                      zeroCombinedRefStages: stageMaterialAudit
                        .filter((item: StageMaterialAuditLike) => item.combinedRefs === 0)
                        .map((item: StageMaterialAuditLike) => item.stageNumber)
                        .sort((a: number, b: number) => a - b),
                      // 零引用补课审计（#119 优化项 1）：闸是否被消耗 + 逐阶段补课结果。
                      // `attempted=false` 表示未发起调用（无窗口章节/已满/闸已耗尽），
                      // `gateUsed=false` 表示本路径的补课额度未被消耗（下次生成还有机会）。
                      ...(stageMaterialAudit.some((item: StageMaterialAuditLike) => item.materialSupplement)
                        ? {
                            zeroRefSupplement: {
                              gateUsed: zeroRefSupplementGate.used,
                              stages: stageMaterialAudit.flatMap((item: StageMaterialAuditLike) => (item.materialSupplement
                                ? [{ stageNumber: item.stageNumber, ...item.materialSupplement }]
                                : [])),
                            },
                          }
                        : {}),
                    },
                  }
                : {}),
              updatedAt: new Date().toISOString()
            })
          }),
          updatedAt: new Date(),
        }
      });
      await tx.path_generation_runs.update({
        where: { id: runId },
        data: {
          status: 'succeeded',
          retryAllowed: false,
          completedItems: learningPath.milestones.length,
          totalItems: learningPath.milestones.length,
          progress: 100,
          heartbeatAt: new Date(),
          leaseExpiresAt: new Date(),
          finishedAt: new Date(),
          errorCode: null,
          errorMessage: null
        }
      });
      // #238：本 run 可能抢占了仍在 'generating' 的 core run（被抢占者随后必撞 fence），
      // 成功收尾必须把陈旧的 'generating' 复位，否则路径永久卡在生成中、无法开课。
      await restorePathStatusAfterRunSettled(tx, pathId, runId, 'active');
      await enqueueDomainEvent(tx, createDomainEvent({
        type: 'path:generated',
        aggregateType: 'path',
        aggregateId: pathId,
        userId: data.userId,
        source: 'learning-service',
        data: {
          pathId,
          taskCount: ctxState.designedTaskCount,
          milestoneCount: learningPath.milestones.length,
          /* 2026-11-30：渐进式生成每次 run 只设计下一阶段，时间线上却只剩重复的「路径生成」。
             把本次 run 实际落地的阶段号带进 payload，管理端就能读成「阶段 3 · 生成 4 个任务」；
             全量生成会含多个阶段，读侧按区间展示。 */
          stageNumbers: Array.from(new Set<number>(stageDesignOutputs.map((item) => Number(item.stageNumber)))).sort((a, b) => a - b),
          sourceConversationId: data.sourceConversationId || null,
          triggerSource
        }
      }));
    });
}
