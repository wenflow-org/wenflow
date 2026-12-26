import prisma from '../../../config/database';
import { logger } from '../../../utils/logger';
import { withTransaction } from '../../../utils/with-transaction';
import { executeSkill } from '../../../skills';
import { recordKcMappingDegradation } from './kc-mapping-degradation';
import { runWithPathGenerationContext } from './generation-request-context';
import { auditPathStageAgentsSandboxRefs } from './stage-sandbox-ref-audit';
import { stageDesignerDefinition, type StageDesignerExecutionOutput, type StageDesignerSubtask } from '../../../skills/path-task-design';
import {
  applyGranularityBoundsToHints,
  clampHintsToOneSitting,
  clampStageTasksToHints,
  ONE_SITTING_MAX_HOURS,
  planningHintsForPrompt,
  type PlanningHints,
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
import { detectCrossStageActionRepeat, type ActionTaskLike } from './stage-cross-stage-action';
// 2026-12-05：删除 stage-lead-analysis / stage-intra-action 两道确定性闸。
// 它们的判据是「第 1 课是不是只做对照」「相邻两课是不是同动作换材料」——纯语义判断，
// 靠中文词表实现，正是要收回的那类断言。同批规则已在 path-task-design 提示词里立好
// （对照/识别课不得单独成课、相邻课练习对象不得重叠、挑错载体每阶段≤1、只有判断方向变了
// 才另起一课），由模型自己推理；代码层只保留能判定的结构性动作。
import {
  supplementZeroRefStage,
  createZeroRefSupplementGate,
  type ZeroRefSupplementAudit,
} from './stage-material-supplement';
import { schoolAnchorCoverage, type PathSchoolAnchor } from './school-anchor';
import { buildAnchorGoalNote } from './school-anchor-goal';
import { mapAndPersistKcAnnotation, mergeKcStageAnnotation, bindKcLinksToSubtaskIds, type KcAnnotation } from './kc-annotation';

import { extractPromptMaterials, extractTopicPackId, resolvePromptMaterialPacks, STAGE_MATERIAL_LIMITS, collectMaterialSectionRefs } from '../../materials/material-prompt-projection';
import { buildSectionSemanticOrder } from '../../materials/material-semantic-order';
import { rankMaterialsForQuery } from '../../materials/material-doc-retrieval.service';
import { buildUploadedMaterialPacksAsync } from '../../materials/material-pack.builder';
import { listMaterials } from '../../materials/material-store';
import { topicOwnerKey } from '../../topic-pack/topic-pack.contract';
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
import { applyPlanningMaterialScope, scopePrerequisiteTreeToStage } from './stage-enrichment';
import { detectUnjudgeableAcceptance } from './stage-acceptance-guard';
import { detectArtifactProductionTasks, looksLikeCraftSubject } from './stage-artifact-guard';
import { recordDegradation } from '../../../skills/degradation-telemetry';

type StageTask = {
  title?: string;
  type?: string;
  taskType?: unknown;
  description?: string | null;
  acceptanceHint?: string | null;
  acceptanceCriteria?: string | null;
  estimatedMinutes?: number;
  materialRefs?: unknown;
};

type StageMilestone = {
  id: string;
  stageNumber: number;
  title: string;
  description?: string | null;
  goal?: string | null;
  estimatedHours: number | null;
  coreConceptId?: string | null;
  coreConceptName?: string | null;
  materialRefs?: unknown;
  subtasks?: StageTask[];
};

type StagePlanningHints = PlanningHints & {
  stageMinutesBudget?: number;
};

type ParsedTemplateLike = {
  pathTopology?: unknown;
  cognitiveCore?: { coreConcepts?: unknown } | null;
};

type NormalizedInputLike = {
  [key: string]: unknown;
  planningHints?: PlanningHints | null;
  learnerProfile?: {
    [key: string]: unknown;
    intentType?: unknown;
    platformJudgment?: unknown;
  } | null;
  problemSpace?: {
    [key: string]: unknown;
    realProblem?: unknown;
    scenario?: unknown;
  } | null;
  confirmedProposal?: {
    [key: string]: unknown;
    learningDirection?: unknown;
    firstDeliverable?: unknown;
  } | null;
  subject?: unknown;
  goal?: unknown;
};

interface StageMaterialAuditEntry {
  stageNumber: number;
  refs: number;
  minSection: number | null;
  maxSection: number | null;
  milestoneRefs: number;
  combinedRefs: number;
  refScope: 'task';
  materialSupplement?: ZeroRefSupplementAudit;
}

interface StageDesignWorkerContext {
  pathId: string;
  runId: string;
  data: unknown;
  options: { previousStageOutcome?: PreviousStageOutcome | null };
  progressive: boolean;
  appendOnly: unknown;
  appendMilestoneIds: unknown;
  restrictMilestoneIds: unknown;
  learningPath: { id: string; milestones: StageMilestone[] };
  allMilestones: StageMilestone[];
  existingStageTitles: unknown;
  parsedTemplate: ParsedTemplateLike;
  normalizedInput: NormalizedInputLike | null;
  pathCognitiveDesign: unknown;
  pathSchoolAnchor: PathSchoolAnchor | null;
  stageDesignerBaseInput: Record<string, unknown>;
  stageDesignRawOutputs: Record<string, unknown>;
  stageMaterialAudit: StageMaterialAuditEntry[];
  zeroRefSupplementGate: ReturnType<typeof createZeroRefSupplementGate>;
  stageDesignOutputs: Array<{ milestoneId: string; stageNumber: number; subtasks: StageTask[] }>;
  stageTaskSummaries: Map<string, Array<{ title: string; type: string | null; estimatedMinutes: number | null }>>;
  buildStageHints: (milestone: { estimatedHours: number | null }) => StagePlanningHints | null;
  triggerSource: unknown;
  startTime: unknown;
  inFlightStageItemIds: Set<string>;
  ctxState: { stageSandboxSample?: unknown; completedStageCount: number };
}

function findCoreConceptName(rawCoreConcepts: unknown, conceptId: string | null | undefined): unknown {
  if (!Array.isArray(rawCoreConcepts)) return null;
  for (const item of rawCoreConcepts) {
    if (!item || typeof item !== 'object') continue;
    const concept = item as { id?: unknown; name?: unknown };
    if (concept.id && concept.id === conceptId) return concept.name ?? null;
  }
  return null;
}

function taskMaterialRefs(task: StageTask): unknown[] {
  const refs = task?.materialRefs;
  return Array.isArray(refs) ? refs : [];
}

export function createStageDesignWorker(ctx: StageDesignWorkerContext): (stageIndex: number) => Promise<void> {
    const { pathId, runId, data, options, progressive, appendOnly, appendMilestoneIds, restrictMilestoneIds, learningPath, allMilestones, existingStageTitles, parsedTemplate, normalizedInput, pathCognitiveDesign, pathSchoolAnchor, stageDesignerBaseInput, stageDesignRawOutputs, stageMaterialAudit, zeroRefSupplementGate, stageDesignOutputs, stageTaskSummaries, buildStageHints, triggerSource, startTime, inFlightStageItemIds, ctxState } = ctx;
    const processStageDesign = async (stageIndex: number): Promise<void> => {
      const milestone = learningPath.milestones[stageIndex];
      // 全局位次（渐进/追加下 stageIndex 恒从 0 起）：末阶段、前序阶段、阶段地图都按全量路径算。
      const globalStageIndex = Math.max(0, allMilestones.findIndex((item: { id: string }) => item.id === milestone.id));
      const stageStartedAt = new Date();
      /* 2026-12-19 vlab 真实运行：backend 重启后 job 用同一 runId 重试，上一轮的 stage item
         仍在（processing）→ create 撞 (runId, stageNumber) 唯一约束 P2002，重试全失败。
         按唯一键 upsert：首次插新行；重试复用同一行并重置 processing 状态，才能续跑。 */
      const newStageItemId = createGenerationId('pgsi');
      const stageItem = await prisma.path_generation_stage_items.upsert({
        where: { runId_stageNumber: { runId, stageNumber: milestone.stageNumber } },
        create: {
          id: newStageItemId,
          runId,
          milestoneId: milestone.id,
          stageNumber: milestone.stageNumber,
          status: 'processing',
          heartbeatAt: stageStartedAt,
          startedAt: stageStartedAt
        },
        update: {
          milestoneId: milestone.id,
          status: 'processing',
          heartbeatAt: stageStartedAt,
          startedAt: stageStartedAt,
          finishedAt: null,
          errorCode: null,
          errorMessage: null,
          taskCount: 0
        }
      });
      const stageItemId = stageItem.id;
      inFlightStageItemIds.add(stageItemId);
      const previousMilestone = globalStageIndex > 0 ? allMilestones[globalStageIndex - 1] : null;
      // 逐阶段任务锚（2026-09-28 去等分）：按本阶段实际学时反推 targetSubtasksForStage，
      // 替换共享 baseInput 里的全局 planningHints（全局锚按总学时均摊 + 「恰好 N 课」规则
      // = 5×10 式等分的来源）。clamp 用同一份逐阶段 hints，保证锚与硬上界一致。
      const stageHints = buildStageHints(milestone);
      // 时间降维（2026-11-24）：stageHints 仍用于代码侧补课护栏，但**不把小时/任务数配额交给提示词**
      // ——模型只应看到内容体量档与单次坐姿上限，课数由结束节点决定（清单与重排链共用同一份）。
      const promptHints = stageHints ? planningHintsForPrompt(stageHints) : null;
      const stageNormalizedInput = promptHints && normalizedInput
        ? { ...normalizedInput, planningHints: promptHints }
        : normalizedInput;
      // 资料章节按阶段位次分配（2026-10-17）：任务层每阶段只带 8 段，此前恒取前 8 段 ⇒
      // 24 章节的包里后 2/3 永远不可见，路径引用恒落原文前部（20 goal A/B：后半引用 9%）。
      // 按阶段位次切连续窗口：首阶段看头、末阶段看尾，整条路径才有机会覆盖全文。
      const materialWindow = {
        stageNumber: milestone.stageNumber,
        stageCount: allMilestones.length,
      };
      // 2026-12-26 Topic Pack v2：大规模专题包（池内份数 > Path 已打包份数，如 48 vs 12）在每个里程碑
      // 做一次按阶段目标的二次文档级 RAG，把本阶段最相关的 Top-6 份按需打包并入本阶段投影——
      // 既让 48 份全池在不同阶段动态被命中，又把单次 Stage Prompt 稳压在 ≤12 份低预算。
      let stageMaterialSource: unknown = normalizedInput;
      const stageTopicPackId = extractTopicPackId(normalizedInput);
      if (stageTopicPackId) {
        const topicOwner = topicOwnerKey(stageTopicPackId);
        const allTopicRecords = listMaterials(topicOwner).filter((record) => record.origin !== 'web');
        const existingPacks = resolvePromptMaterialPacks(normalizedInput);
        if (allTopicRecords.length > existingPacks.length) {
          try {
            const stageQuery = [milestone.title, milestone.goal, milestone.description]
              .map((part) => String(part || '').trim())
              .filter(Boolean)
              .join('；');
            const stageHits = await rankMaterialsForQuery({
              records: allTopicRecords,
              query: stageQuery,
              topK: 6,
              rerank: true,
            });
            const existingById = new Map<string, unknown>();
            for (const item of existingPacks) {
              const id = String((item as { pack?: { materialId?: unknown } } | null | undefined)?.pack?.materialId || '').trim();
              if (id) existingById.set(id, item);
            }
            const missingRecords = stageHits
              .map((hit) => hit.record)
              .filter((record) => !existingById.has(record.id));
            const dynamicPacks = missingRecords.length > 0
              ? await buildUploadedMaterialPacksAsync(topicOwner, { records: missingRecords, limit: missingRecords.length })
              : [];
            for (const packItem of dynamicPacks) {
              const id = String(packItem?.pack?.materialId || '').trim();
              if (id) existingById.set(id, packItem);
            }
            const prioritized: unknown[] = [];
            const usedIds = new Set<string>();
            for (const hit of stageHits) {
              const item = existingById.get(hit.record.id);
              if (item && !usedIds.has(hit.record.id)) {
                prioritized.push(item);
                usedIds.add(hit.record.id);
              }
            }
            for (const item of existingPacks) {
              const id = String((item as { pack?: { materialId?: unknown } } | null | undefined)?.pack?.materialId || '').trim();
              if (id && usedIds.has(id)) continue;
              prioritized.push(item);
              if (id) usedIds.add(id);
              if (prioritized.length >= 10) break;
            }
            if (prioritized.length > 0) {
              const baseObj = (normalizedInput && typeof normalizedInput === 'object' ? normalizedInput : {}) as Record<string, unknown>;
              const baseResources = (baseObj.resources && typeof baseObj.resources === 'object' ? baseObj.resources : {}) as Record<string, unknown>;
              stageMaterialSource = {
                ...baseObj,
                resources: { ...baseResources, materials: prioritized },
              };
              logger.info('[path-generation] 阶段二次文档级 RAG 召回专题包资料', {
                runId,
                milestoneId: milestone.id,
                stageNumber: milestone.stageNumber,
                poolTotal: allTopicRecords.length,
                newlyPacked: dynamicPacks.length,
                stageMaterialCount: prioritized.length,
              });
            }
          } catch (error) {
            logger.warn('[path-generation] 阶段二次 RAG 召回失败，回落规划资料集（fail-open）', {
              runId,
              milestoneId: milestone.id,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
      // 窗口内语义排序（#119 优化项 2）：只重排同一窗口里的顺序（成员/数量不变），
      // 实证依据=现有引用语义分位 0.54–0.69、模型偏爱先出现的资料。
      // fail-open：embedding 不可用/报错/章节不足时返回 null，按原顺序喂（生成链不受影响）。
      // kill switch：STAGE_MATERIAL_SEMANTIC_ORDER=0。
      let stageSectionOrder: Map<string, number> | null = null;
      if (process.env.STAGE_MATERIAL_SEMANTIC_ORDER !== '0') {
        try {
          const refs = collectMaterialSectionRefs(stageMaterialSource);
          if (refs.length >= 2) {
            stageSectionOrder = await buildSectionSemanticOrder({
              query: [milestone.title, milestone.goal, milestone.description]
                .map((part) => String(part || '').trim())
                .filter(Boolean)
                .join('；'),
              sections: refs,
            });
          }
        } catch (error) {
          // buildSectionSemanticOrder 自身已 fail-open；这里兜底防将来改动把异常抛出来打断生成
          logger.warn('[path-generation] 阶段资料语义排序失败（按原位次继续）', {
            runId,
            milestoneId: milestone.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const stageMaterials = extractPromptMaterials(
        stageMaterialSource,
        STAGE_MATERIAL_LIMITS,
        materialWindow,
        stageSectionOrder,
        // 覆盖约束的语义重排（#119 优化项 3，2026-10-19）：候选放开到全文、
        // 按「窗口分布三分位配额（前/中/后各≥1）+ 语义名次」选节——引用语义分位向窗口内上限
        // 靠拢的同时，后半覆盖不低于窗口方案。fail-open：无名次映射（embedding 不可用）时
        // 自动退回窗口切片路径。kill switch：STAGE_MATERIAL_QUOTA_RERANK=0。
        process.env.STAGE_MATERIAL_QUOTA_RERANK !== '0'
      );
      const previousStageTaskSummary = previousMilestone
        ? (stageTaskSummaries.get(previousMilestone.id)
          ?? (Array.isArray(previousMilestone.subtasks) && previousMilestone.subtasks.length
            ? previousMilestone.subtasks.map((task) => ({
                title: task.title,
                type: task.taskType ?? null,
                estimatedMinutes: task.estimatedMinutes ?? null,
              }))
            : null))
        : null;
      const stageDesignerInput = {
        milestone: {
          stageNumber: milestone.stageNumber,
          title: milestone.title,
          coreConcept: milestone.coreConceptId || null,
          description: milestone.description || null,
          goal: milestone.goal || null,
          // 2026-11-24 时间降维：estimate-hours 不再是任务设计输入（避免用学时反推课数/分钟）。
          // 保留在 paths/milestones 表供展示与汇总；任务设计只看独立认知闭环。
          // 2026-12-05 僵尸字段清理：loadTarget / zpdDistance 不再注入——它们是 path-planning 自贴的
          // 序数标签，再拿来驱动任务层的概念配额属于自我指涉；首站负荷规则改为按阶段位次直接生效
          //（见 path-task-design.yaml「单课概念负荷」）。
        },
        ...(previousMilestone ? {
          previousMilestone: {
            stageNumber: previousMilestone.stageNumber,
            title: previousMilestone.title,
            coreConcept: previousMilestone.coreConceptId || null,
            ...(previousStageTaskSummary ? { tasks: previousStageTaskSummary } : {}),
          },
        } : {}),
        ...stageDesignerBaseInput,
        ...(stageMaterials ? { materials: stageMaterials } : {}),
        normalizedInput: stageNormalizedInput,
        // 拓扑（2026-11-18）：planning 已判定的路径类型，任务层据此选形态（builder 作品主线 / exam 真题 / 诊断翻车靶子）
        ...(parsedTemplate?.pathTopology ? { pathTopology: parsedTemplate.pathTopology } : {}),
        // 全路径阶段地图（2026-10-03 A/B 审计实证：path-task-design 逐阶段调用只见当前阶段，
        // 「真实动作前两个阶段」「跨阶段去重」类规则因看不见全局而无法执行——
        // 前置真实动作任务占比 A/B 实测 0.3%→1.4% 几乎未动）。注入全部阶段标题与当前位次，
        // 让单阶段调用具备全局视野；数据来自内存中的 milestones，无额外查询。
        pathStageMap: {
          stageCount: allMilestones.length,
          currentStageNumber: milestone.stageNumber,
          stages: allMilestones.map((m) => ({
            stageNumber: m.stageNumber,
            title: m.title,
            // 2026-11-24：不向任务设计暴露每阶段学时；阶段位次/分工/概念边界足够。
            // 阶段概念边界（2026-11-20）：task-design 需要知道后序阶段解锁了哪些概念，
            // 才能把“不得把后序概念写进本阶段验收”落到概念名而不是只靠标题猜。
            coreConceptName: m.coreConceptName
              || findCoreConceptName(parsedTemplate?.cognitiveCore?.coreConcepts, m.coreConceptId),
          })),
        },
        // 全部前序阶段任务标题（2026-10-27 R1 夜批实证：previousMilestone.tasks 只给上一阶段，
        // 阶段 N≥3 看不到更早阶段，跨阶段重复仍占 12/95（duplicateTask 第二大 flag；
        // D14 三个阶段各排一次「回放被岔开的对话」）。标题体积小（≤60 条），全量注入。
        // 2026-11-19：按全局位次取前序；渐进模式下前序阶段的任务已在 DB，摘要缺失时从快照回退。
        ...(globalStageIndex > 0 ? {
          allPreviousStageTasks: (() => {
            const stages = allMilestones
              .slice(0, globalStageIndex)
              .map((m) => ({
                stageNumber: m.stageNumber,
                tasks: (stageTaskSummaries.get(m.id)
                  || (Array.isArray(m.subtasks)
                    ? m.subtasks.map((task) => ({ title: task.title }))
                    : []))
                  .map((t) => t.title)
                  .filter(Boolean),
              }))
              .filter((s) => s.tasks.length > 0);
            // 注入留痕（2026-10-27）：agent_call_logs 输入截断无法验证，显式打日志供夜批核对
            logger.info('[stage-dedup-source] allPreviousStageTasks 已注入', {
              pathId: learningPath.id,
              stageNumber: milestone.stageNumber,
              sourceStages: stages.length,
              sourceTasks: stages.reduce((n: number, s: { tasks: string[] }) => n + s.tasks.length, 0),
            });
            return stages;
          })(),
        } : {}),
        // 渐进式（批次 D）：上一阶段的学习者账本信号——脆弱/挣扎概念、先修缺口、
        // wrapup 里仍未掌握的点。path-task-design 据此调整下一阶段的坡度与回补任务。
        ...(progressive && options.previousStageOutcome
          ? { previousStageOutcome: options.previousStageOutcome }
          : {}),
        repairHints: null,
        ...(pathSchoolAnchor ? { schoolAnchor: pathSchoolAnchor } : {}),
      };
      if (!ctxState.stageSandboxSample) ctxState.stageSandboxSample = stageDesignerInput;
      const stageResult = (await executeSkill(stageDesignerDefinition, stageDesignerInput)) as StageDesignerExecutionOutput | null | undefined;

      const rawStageTasks = Array.isArray(stageResult?.subtasks) ? stageResult.subtasks : [];
      // hints 执行：这里只钳**单课分钟上界**（subtaskMinutesRange[1]）。任务数上界裁剪自 2026-11-26 起
      // 对全部路径跳过（skipCountCap，并非只给教材路径）——课数由模型的认知闭环决定，代码不再删课。
      let stageTasks = clampStageTasksToHints(rawStageTasks, stageHints || normalizedInput?.planningHints, { skipCountCap: true });
      if (stageTasks.length !== rawStageTasks.length) {
        logger.warn(`[stage-hints-clamp] 任务数按 hints 兜底裁剪：stage${milestone.stageNumber} ${rawStageTasks.length} → ${stageTasks.length}`);
      }
      // 代码覆写留痕：模型的原始产出被哪条确定性规则改动过。只记录、随 stageDesigns 落库，
      // 供复盘「这一段是模型自己排的，还是代码改的」——此前只有日志，落库后无从核对。
      const minutesCappedCount = rawStageTasks.filter((task: { estimatedMinutes?: unknown }, index: number) => (
        Number((task as { estimatedMinutes?: unknown })?.estimatedMinutes) > 0
        && Number((stageTasks[index] as { estimatedMinutes?: unknown })?.estimatedMinutes) > 0
        && Number((stageTasks[index] as { estimatedMinutes?: unknown })?.estimatedMinutes)
          < Number((task as { estimatedMinutes?: unknown })?.estimatedMinutes)
      )).length;
      const codeOverrides: Record<string, unknown> = {
        countClamp: { skipped: true },
        ...(minutesCappedCount > 0 ? { minutesCap: { tasksCapped: minutesCappedCount } } : {}),
      };
      // 补课（2026-09-30）：targetSubtasksForStage 是**下限**（提示词规则 30 早已写明），
      // 但模型惯性仍用长课时顶掉课数（法考案例：每阶段要 30 课、8 阶段 7 个只给 5-10 课，
      // 实交付 0.18×自述预算）。不足锚的 70% 时做**一次**补课调用，补的是清单外的新方向；
      // 同阶段标题近似的换皮课一律丢弃（评审实证：强填产同质化）。补不齐留缺口账，不硬塞。
      // 2026-10-26 双条件（外部评审悖论4）：课数不足**且**分钟未饱和（<75% 预算）才补——
      // 2×30 分钟扎实装满 60 分钟预算而锚是 3 课时，强补只会压薄每课或产凑数任务。
      const wantedLessons = Number(stageHints?.targetSubtasksForStage);
      let supplementAudit: Record<string, unknown> | null = null;
      if (needsLessonSupplement(
        stageTasks,
        wantedLessons,
        stageHints?.stageMinutesBudget,
        // 与 path-task-design「补课调用」规则同源：只有 exam 路径把课数锚当下限。
        // 2026-11-22 修契约短路：Phase 4 标签退场后契约会话 intentType=null，经 `?? undefined`
        // 会把门禁整个跳过（非考试契约路径按 70% 规则强补，与 Exit Node「宁少勿凑」相反）。
        // 现按三层解析：显式旧标签 > 路径拓扑 exam（契约下由 path-planning 判定）> 其余关闸；
        // 旧数据无标签且无拓扑时保持旧行为（门禁不启用）。
        { intentType: (() => {
            const rawIntentType = normalizedInput?.learnerProfile?.intentType;
            const learnerIntentType = typeof rawIntentType === 'string'
              ? rawIntentType
              : rawIntentType === null ? null : undefined;
            const pathTopology = parsedTemplate?.pathTopology;
            if (learnerIntentType === 'exam' || pathTopology === 'exam') return 'exam';
            if (learnerIntentType !== undefined) return learnerIntentType; // null（契约非考试）→ 门禁启用并关闭
            return undefined; // 极旧数据无标签无拓扑：保持旧行为
          })() },
      )) {
        const initialCount = stageTasks.length;
        const supplementRequest = buildSupplementRequest(
          stageTasks,
          wantedLessons,
          milestone.stageNumber,
          stageHints?.subtaskMinutesRange || null,
        );
        const supplementResult = await executeSkill(stageDesignerDefinition, {
          ...stageDesignerInput,
          supplementRequest,
        }).catch((error: unknown) => {
          logger.warn(`[stage-supplement] 补课调用失败，保留原产出：stage${milestone.stageNumber}`, {
            runId,
            milestoneId: milestone.id,
            error: String(error).slice(0, 200),
          });
          return null;
        }) as { subtasks?: unknown } | null | undefined;
        const incoming: StageDesignerSubtask[] = Array.isArray(supplementResult?.subtasks)
          ? supplementResult.subtasks as StageDesignerSubtask[]
          : [];
        if (incoming.length > 0) {
          const { merged, added, dropped, dropReasons } = mergeSupplementTasks(stageTasks, incoming, {
            upper: Number(stageHints?.subtasksPerStageRange?.[1]) || null,
            // 只补首轮缺失的动作族：新增课若把首轮整个认知弧原样重跑，学习者感知到的
            // 就是「同一件事换说法」（评审实证：类型分布逐族重复，字面相似度却 <0.5）。
            requireTypeNovelty: 'taskType',
          });
          if (added.length > 0) {
            stageTasks = clampStageTasksToHints(merged, stageHints || normalizedInput?.planningHints, { skipCountCap: true });
          }
          supplementAudit = {
            requested: wantedLessons,
            initial: initialCount,
            incoming: incoming.length,
            added: added.length,
            dropped: dropped.length,
            dropReasons,
            final: stageTasks.length,
          };
          logger.warn(`[stage-supplement] stage${milestone.stageNumber} 补课：要 ${wantedLessons} 首轮 ${initialCount} → 新增 ${added.length}（丢弃 ${dropped.length}：近重复${dropReasons.duplicate}/同动作族${dropReasons.typeRepeat}/无类型${dropReasons.noType}/脏数据${dropReasons.invalid}）→ ${stageTasks.length}`, {
            runId,
            milestoneId: milestone.id,
          });
        }
      }
      assertStageTasksPresent(milestone.stageNumber, stageTasks);
            // 跨阶段动作族复读拦截（2026-11-18 外评）：标题相似度闸抓不到「换材料重做同一动作」。
      // 阶段 2 若只把阶段 1 的「指认组件 / 抽掉组件看露馅」换一段记录再做一遍，带修复提示重调一次；
      // 重调仍重复则保留原产出并留痕（宁可留痕，不静默清空阶段）。
      const priorTasks: Array<Record<string, unknown>> = globalStageIndex > 0
        ? [
            ...allMilestones
              .slice(0, globalStageIndex)
              .flatMap((m: { subtasks?: unknown[] }) => (Array.isArray(m.subtasks) ? m.subtasks : []))
              .map((task) => {
                const typedTask = task as { title?: unknown; taskType?: unknown; description?: unknown };
                return {
                  title: typedTask.title,
                  type: typedTask.taskType ?? null,
                  description: typedTask.description ?? null,
                };
              }),
            ...stageDesignOutputs
              .filter((stage: { stageNumber: number; subtasks: Array<Record<string, unknown>> }) => stage.stageNumber < milestone.stageNumber)
              .flatMap((stage: { stageNumber: number; subtasks: Array<Record<string, unknown>> }) => stage.subtasks as Array<Record<string, unknown>>),
          ]
        : [];
      const actionRepeat = globalStageIndex > 0
        ? detectCrossStageActionRepeat(
            stageTasks as unknown as readonly ActionTaskLike[],
            priorTasks as unknown as readonly ActionTaskLike[],
          )
        : null;

      const stagePlatformJudgment = stageNormalizedInput?.learnerProfile?.platformJudgment;
      const stageTasksForGuard = stageTasks as unknown as Array<Record<string, unknown>>;
      const judgeabilityViolations = detectUnjudgeableAcceptance(stageTasksForGuard);

      const artifactCraftText = [
        normalizedInput?.problemSpace?.realProblem,
        normalizedInput?.problemSpace?.scenario,
        normalizedInput?.confirmedProposal?.learningDirection,
        normalizedInput?.confirmedProposal?.firstDeliverable,
        normalizedInput?.subject,
        normalizedInput?.goal,
      ].filter((v) => typeof v === 'string' && v.trim()).join(' ');
      const isCraftSubject = looksLikeCraftSubject(artifactCraftText);
      const artifactViolations = !isCraftSubject
        ? detectArtifactProductionTasks(stageTasksForGuard)
        : [];

      // 跨阶段动作族重复 / 文书生产课 / 验收越界：都是中文词表猜语义，线上只打遥测，
      // 不再触发 64k 重调。同类判定由 eval-task-design-fields 的 SOFT Judge 在发版前离线覆盖。
      if (actionRepeat?.repeated) {
        logger.warn('[stage-action-diversity] 检出跨阶段动作族重复（flagged-only，不重调）', {
          pathId: learningPath.id,
          stageNumber: milestone.stageNumber,
          repeatedFamilies: actionRepeat.repeatedFamilies,
          previousExamples: actionRepeat.previousExamples,
        });
        recordDegradation({
          source: 'learning/stage-enrichment',
          faultCategory: 'PATH_SEMANTIC_GUARD_OBSERVED',
          severity: 'P3_NOTICE',
          impactedDimensions: ['stage.actionFamilies'],
          mitigationApplied: 'flagged-only',
          rootCauseMessage: `repeatedFamilies=${actionRepeat.repeatedFamilies.join(',')}`.slice(0, 300),
        });
      }
      if (judgeabilityViolations.length > 0) {
        logger.warn('[stage-judgeability] 验收越界（音视频/身体动作类，flagged-only，不重调）', {
          pathId: learningPath.id,
          stageNumber: milestone.stageNumber,
          platformJudgment: stagePlatformJudgment ?? null,
          violations: judgeabilityViolations.map((v) => v.taskTitle),
        });
        recordDegradation({
          source: 'learning/stage-enrichment',
          faultCategory: 'PATH_SEMANTIC_GUARD_OBSERVED',
          severity: 'P3_NOTICE',
          impactedDimensions: ['stage.judgeability'],
          mitigationApplied: 'flagged-only',
          rootCauseMessage: judgeabilityViolations.map((v) => `${v.taskTitle}:${v.matchedTerms.join('/')}`).join(' | ').slice(0, 300),
        });
      }
      if (artifactViolations.length > 0) {
        logger.warn('[stage-artifact] 非创作类路径检出文书生产课（flagged-only，不重调）', {
          pathId: learningPath.id,
          stageNumber: milestone.stageNumber,
          violations: artifactViolations.map((v) => v.taskTitle),
        });
        recordDegradation({
          source: 'learning/stage-enrichment',
          faultCategory: 'PATH_SEMANTIC_GUARD_OBSERVED',
          severity: 'P3_NOTICE',
          impactedDimensions: ['stage.artifactProduction'],
          mitigationApplied: 'flagged-only',
          rootCauseMessage: artifactViolations.map((v) => `${v.taskTitle}:${v.matchedSnippet}`).join(' | ').slice(0, 300),
        });
      }

      // 阶段内认知动作拓扑序（2026-10-25 外部评审实证）：prompt 规则 65 要求
      // 「建立 → 应用 → 收束」，但只是软约束。实证倒挂：py-clean S5 先 refine(复查脚本)
      // 后 model(写脚本)、eng-syntax S4 先 consolidate(产出流程卡) 后 model(才练嵌套句)、
      // power-train S1 先 execute(踩五档功率) 后 diagnose(定恢复放行判据，用户腿酸未恢复)。
      // 稳定排序，同档内保留模型给的相对顺序；已是正序时恒等变换（零行为变化）。
      const orderedTasks = orderStageTasksByTopology(stageTasks);
      const movedCount = orderedTasks.filter((task, index) => task !== stageTasks[index]).length;
      if (movedCount > 0) {
        const typeSequence = (tasks: unknown[]): string[] => tasks.map((task) => String((task as { type?: unknown } | null)?.type || '?'));
        const typesBefore = typeSequence(stageTasks);
        const typesAfter = typeSequence(orderedTasks);
        logger.warn('[stage-topology] 阶段内认知动作顺序倒挂，已确定性重排', {
          pathId: learningPath.id,
          stageNumber: milestone.stageNumber,
          before: typesBefore,
          after: typesAfter,
        });
        codeOverrides.topology = { before: typesBefore, after: typesAfter, moved: movedCount };
        // 重排必须同步改写描述里的「任务 N」引用，否则原「沿用任务 1」会变成自指
        // （2026-10-26 实测：重排后 5/10 条路径被判 prerequisiteGap，根因全是编号失配）。
        stageTasks = remapStageTaskReferences(stageTasks, orderedTasks);
      }
      // 拓扑重排只改编号，语义上的「T3 基于任务4」仍会指向后面的任务：
      // acquire 安全前移；其余跨档前向引用改写为标题，避免留下会再次失配的数字指针。
      const forwardRepair = repairForwardReferences(stageTasks);
      if (forwardRepair.repaired.length > 0) {
        logger.warn('[stage-topology] 前向任务引用已修复', {
          pathId: learningPath.id,
          stageNumber: milestone.stageNumber,
          repaired: forwardRepair.repaired,
        });
        stageTasks = forwardRepair.tasks;
      }
      // 阶段分钟预算夹已退役（2026-12-05）：此前按「阶段学时 × 1.25」给每节课的分钟等比压缩，
      // 压不动时还会从尾部删课。学时是展示用粗估，不再反过来约束模型拆出的课；单课分钟上界
      //（学习者自己说的单次时长）已由上面的 clampStageTasksToHints 处理。
      // 引用覆盖守卫（2026-10-17）：有资料却零引用 = 本阶段任务没有长在资料上
      //（20 goal 复核实证：cpa/mbsr 末阶段）。缺口可见化之后**定向补课**（#119 优化项 1，2026-10-19）：
      // 在路径级闸（每路径最多 1 次调用）下再调一次 path-task-design，只收「带引用且 sectionId
      // 命中本阶段窗口」的新任务；阶段已满（真实跑批常态：任务数被裁到 subtasksPerStageRange
      // 上界）时改为**等量置换**至多 2 条无引用旧任务，阶段任务数不变；闸用完/补不来则维持
      // 原状（只告警，见下方）。
      // 纪律不变：**绝不自动补引用**——引用必须由模型给出并经 skill 侧逐字核对（withMaterialRefs），
      // 系统替模型绑一条不可核对的引用，比缺引用更糟（学习者点开原文会发现对不上）。
      let materialSupplement: ZeroRefSupplementAudit | null = null;
      if (stageMaterials) {
        let stageMaterialSummary = summarizeSectionRefPositions(
          stageTasks.flatMap(taskMaterialRefs),
        );
        // kill switch：STAGE_MATERIAL_ZERO_REF_SUPPLEMENT=0 关闭补课（A/B 的 old 臂用）。
        // 只关「补课调用」，覆盖审计照常落库——否则 old 臂连缺口都看不见。
        if (stageMaterialSummary.count === 0 && process.env.STAGE_MATERIAL_ZERO_REF_SUPPLEMENT !== '0') {
          const outcome = await supplementZeroRefStage({
            stageNumber: milestone.stageNumber,
            materials: stageMaterials,
            stageTasks,
            designerInput: stageDesignerInput,
            hints: stageHints || normalizedInput?.planningHints || null,
            gate: zeroRefSupplementGate,
            // 与首轮同一条 skill 调用链（含逐字核对引用、白名单归一），补课只是多带一个 supplementRequest
            callDesigner: (input) => executeSkill(stageDesignerDefinition, input),
          });
          if (outcome.applied) {
            stageTasks = outcome.tasks;
            stageMaterialSummary = summarizeSectionRefPositions(
              stageTasks.flatMap(taskMaterialRefs),
            );
          }
          materialSupplement = {
            attempted: outcome.attempted,
            applied: outcome.applied,
            reason: outcome.reason,
            mode: outcome.mode,
            needed: outcome.needed,
            incoming: outcome.incoming,
            accepted: outcome.accepted,
            replaced: outcome.replaced,
            rejected: outcome.rejected,
          };
          const supplementLogPayload = {
            runId,
            pathId,
            stageNumber: milestone.stageNumber,
            stageCount: allMilestones.length,
            ...materialSupplement,
            refsAfter: stageMaterialSummary.count,
          };
          if (materialSupplement.attempted && !materialSupplement.applied) {
            // 调了模型仍没拿到带引用的任务：缺口保留，如实告警（不硬塞）
            logger.warn('[stage-material-supplement] 零引用补课未补成（缺口保留）', supplementLogPayload);
          } else {
            logger.info('[stage-material-supplement] 零引用阶段定向补课', supplementLogPayload);
          }
        }
        // 里程碑级引用与任务级分开计数（见 stageMaterialAudit 字段注释）：只读，不参与补课决策。
        const milestoneRefsRaw = milestone.materialRefs;
        const stageMilestoneSummary = summarizeSectionRefPositions(
          Array.isArray(milestoneRefsRaw) ? milestoneRefsRaw : [],
        );
        stageMaterialAudit.push({
          stageNumber: milestone.stageNumber,
          refs: stageMaterialSummary.count,
          minSection: stageMaterialSummary.minSection,
          maxSection: stageMaterialSummary.maxSection,
          milestoneRefs: stageMilestoneSummary.count,
          combinedRefs: stageMaterialSummary.count + stageMilestoneSummary.count,
          refScope: 'task',
          ...(materialSupplement ? { materialSupplement } : {}),
        });
        if (stageMaterialSummary.count === 0) {
          logger.warn('[stage-material-window] 本阶段有资料但零引用（任务未长在资料上）', {
            runId,
            pathId,
            stageNumber: milestone.stageNumber,
            stageCount: allMilestones.length,
            materials: stageMaterials.length,
            taskCount: stageTasks.length,
          });
        } else {
          logger.info('[stage-material-window] 本阶段资料引用位置', {
            runId,
            pathId,
            stageNumber: milestone.stageNumber,
            stageCount: allMilestones.length,
            refs: stageMaterialSummary.count,
            minSection: stageMaterialSummary.minSection,
            maxSection: stageMaterialSummary.maxSection,
          });
        }
      }
      // 校内锚覆盖观测（只 warn 不阻断）：阶段目标+课标题是否真的引用了教材册次/考试范围。
      // 评审实证：锚传进上下文却没落进任何阶段——这里把它变成可复盘的事实。
      if (pathSchoolAnchor) {
        const coverage = schoolAnchorCoverage(pathSchoolAnchor, [
          milestone.goal || milestone.title || '',
          ...stageTasks.map((t) => String(t?.title || '')),
        ]);
        if (!coverage.referenced) {
          logger.warn(`[school-anchor] stage${milestone.stageNumber} 阶段目标未引用锚要素：${coverage.missing.join('/')}`, {
            runId,
            milestoneId: milestone.id,
            textbook: pathSchoolAnchor.textbook,
          });
        }
      }
      stageDesignRawOutputs[`stage-${milestone.stageNumber}`] = {
        inputPayload: stageDesignerInput,
        rawModelOutput: stageResult?._debug?.rawModelOutput || null,
        extractedJson: stageResult?._debug?.extractedJson || null,
        normalizedOutput: {
          subtasks: stageTasks,
        },
        ...(supplementAudit ? { supplement: supplementAudit } : {}),
        // 代码覆写留痕：任务数裁剪是否跳过、拓扑是否重排、分钟是否被夹
        codeOverrides,
        // 零引用补课审计（#119 优化项 1）：原始产出里留档，复算时可对照 prompt_call_logs 复核
        ...(materialSupplement ? { materialSupplement } : {}),
      };
      stageDesignOutputs.push({
        milestoneId: milestone.id,
        stageNumber: milestone.stageNumber,
        subtasks: stageTasks,
      });
      // 幽灵通道修复：记录本阶段任务摘要，供下一阶段 previousMilestone.tasks 注入
      // 键用 milestone.id（渐进/追加下单阶段 run 的 stageIndex 恒 0，用索引会互相覆盖）。
      stageTaskSummaries.set(milestone.id, stageTasks.slice(0, 12).map((task) => ({
        title: String(task?.title || '').slice(0, 80),
        type: typeof task?.type === 'string' ? task.type : null,
        estimatedMinutes: Number.isFinite(Number(task?.estimatedMinutes)) ? Number(task.estimatedMinutes) : null,
      })));
      const stageFinishedAt = new Date();
      await prisma.path_generation_stage_items.update({
        where: { id: stageItemId },
        data: {
          status: 'succeeded',
          taskCount: stageTasks.length,
          heartbeatAt: stageFinishedAt,
          finishedAt: stageFinishedAt,
          errorCode: null,
          errorMessage: null
        }
      });
      inFlightStageItemIds.delete(stageItemId);
      ctxState.completedStageCount += 1;
      await heartbeatGenerationRun(
        pathId,
        runId,
        calculateStageProgress(ctxState.completedStageCount, learningPath.milestones.length)
      );
    };
  return processStageDesign;
}
