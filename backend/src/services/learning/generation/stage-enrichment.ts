import { createStageDesignWorker } from './stage-enrichment.design-worker';
import { persistStageEnrichmentTx } from './stage-enrichment.persist';
/**
 * 阶段任务设计（Anderson enrichment）执行体（架构审计 §5 行动 #2：learning.service.ts 拆分——生成域）
 *
 * 职责：认领 stageDesign run → 并发（限 2 路）逐阶段 path-task-design 生成任务 →
 * KC 映射（path-kc-mapping，best-effort）→ 事务落库子任务与估时回写 → 事件发出。
 * 追加模式（appendOnly）只对空白阶段生成，不删除/覆盖既有任务。
 * 行为与拆分前 learning.service 同名私有方法逐一等价（P1-8 事务事故即发生在此链路，
 * 事务统一走 withTransaction 封装）。
 */
import prisma from '../../../config/database';
import { logger } from '../../../utils/logger';
import { withTransaction } from '../../../utils/with-transaction';
import { executeSkill } from '../../../skills';
import { recordKcMappingDegradation } from './kc-mapping-degradation';
import { runWithPathGenerationContext } from './generation-request-context';
import { auditPathStageAgentsSandboxRefs } from './stage-sandbox-ref-audit';
import { applyTruthCardCriteriaToStageOutputs } from './truth-card-acceptance';
import { stageDesignerDefinition } from '../../../skills/path-task-design';
import {
  applyGranularityBoundsToHints,
  clampHintsToOneSitting,
  clampStageTasksToHints,
  ONE_SITTING_MAX_HOURS,
  orderStageTasksByTopology,
  remapStageTaskReferences,
  repairForwardReferences,
  type PlanningHints,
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
import { executeKcMapperWithRetry, mapAndPersistKcAnnotation, mergeKcStageAnnotation, bindKcLinksToSubtaskIds, extractExistingKcsFromTemplate, type KcAnnotation } from './kc-annotation';
import { assembleStageDesignerChannels } from '../../field-dispatcher';
import { extractPromptMaterials, hasTopicPackScope, STAGE_MATERIAL_LIMITS, collectMaterialSectionRefs } from '../../materials/material-prompt-projection';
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
} from '../learning.helpers';
import type { GeneratePathData, PathSceneFramingNormalizedInput } from '../learning.types';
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

/**
 * 落地输入的形状：定帧/持久化链路会在基础 normalizedInput 上带出 planningHints、
 * schoolAnchor 与 confirmedProposal 的原始 scopeSize 字段（见 path-planning-hints.framing）。
 */
type StageNormalizedInput = Omit<PathSceneFramingNormalizedInput, 'planningHints' | 'confirmedProposal' | 'successCriteria'> & {
  planningHints?: PlanningHints | null;
  schoolAnchor?: PathSchoolAnchor | null;
  successCriteria?: PathSceneFramingNormalizedInput['successCriteria'] | null;
  confirmedProposal?: (NonNullable<PathSceneFramingNormalizedInput['confirmedProposal']> & {
    scopeSizeRaw?: unknown;
    scope_size?: unknown;
  }) | null;
};

/** 逐阶段 hints：在全局 planningHints 上追加阶段锚与阶段分钟预算。 */
type StagePlanningHints = PlanningHints & {
  stageMinutesBudget?: number;
};

/** LLM 阶段任务输出（动态 JSON）：仅声明本文件消费的字段，其余字段透传。 */
interface StageDesignTask {
  taskKey?: string;
  title: string;
  type?: string;
  linkedConcept?: string | null;
  knowledgeType?: string | null;
  cognitiveLevel?: string | null;
  description?: string | null;
  acceptanceHint?: string | null;
  [key: string]: unknown;
}

/** scopePrerequisiteTreeToStage 的返回形状：原树字段透传 + 收窄后的三个概念数组。 */
export interface StagePrerequisiteTreeScope {
  unknownConcepts: unknown[];
  knownConcepts: unknown[];
  gapChain: unknown[];
  [key: string]: unknown;
}

/** 提取抛掷值的 message（保持 `error?.message || String(error)` 的口径）。 */
function readThrownErrorMessage(error: unknown): string {
  const isObjectish = error !== null && (typeof error === 'object' || typeof error === 'function');
  const message = isObjectish ? (error as { message?: unknown }).message : undefined;
  return message ? String(message) : String(error);
}

/** 等价于 `error?.message?.includes(fragment)`，仅对字符串 message 生效。 */
function thrownErrorMessageIncludes(error: unknown, fragment: string): boolean {
  const isObjectish = error !== null && (typeof error === 'object' || typeof error === 'function');
  const message = isObjectish ? (error as { message?: unknown }).message : undefined;
  return typeof message === 'string' && message.includes(fragment);
}

/**
 * 只保留**本阶段文本里真实出现**的前置概念（2026-11-24 KC 跨阶段偷跑第二刀）。
 *
 * 为什么需要：path-kc-mapping 的规则要求「prerequisiteTree.unknownConcepts 每个前置概念
 * 都必须有完整 KC」。但渐进式只设计当前阶段，传全路径 prerequisiteTree 时，模型会为
 * 后序阶段的概念（如阶段 2 的「编码/巩固/提取」）先造 KC；又受「不得留孤岛」约束，
 * 只能硬挂到当前阶段任务上（l01 实证：阶段 1 第 3 课挂 kc-2h「区分巩固与提取线索」）。
 *
 * 口径：当前阶段 milestone 的 title/description/goal + 本阶段全部任务标题/描述/验收里
 * 出现过的概念才保留；一个都没命中就整棵不发（prerequisiteTree 本就是可选输入）。
 */
export function scopePrerequisiteTreeToStage(tree: null | undefined, stageText: string): null;
export function scopePrerequisiteTreeToStage(tree: unknown, stageText: string): StagePrerequisiteTreeScope;
export function scopePrerequisiteTreeToStage(tree: unknown, stageText: string): StagePrerequisiteTreeScope | null {
  if (!tree) return null;
  const text = String(stageText || '');
  const relevant = (value: unknown): boolean => {
    const item = String(value || '').trim();
    if (!item) return false;
    if (text.includes(item)) return true;
    return item
      .split(/[、，,/／与和及]/)
      .map((part) => part.trim())
      .filter((part) => part.length >= 3)
      .some((part) => text.includes(part));
  };
  const treeRecord = tree as Record<string, unknown>;
  const rawUnknownConcepts: unknown[] = Array.isArray(treeRecord.unknownConcepts) ? treeRecord.unknownConcepts : [];
  const rawKnownConcepts: unknown[] = Array.isArray(treeRecord.knownConcepts) ? treeRecord.knownConcepts : [];
  const rawGapChain: unknown[] = Array.isArray(treeRecord.gapChain) ? treeRecord.gapChain : [];
  const unknownConcepts = rawUnknownConcepts.filter((item: unknown) => {
    const record = item && typeof item === 'object' ? item as Record<string, unknown> : null;
    return relevant(record?.concept) || relevant(record?.note);
  });
  const knownConcepts = rawKnownConcepts.filter((item: unknown) => relevant(item));
  const gapChain = rawGapChain.filter((item: unknown) => relevant(item));
  if (!unknownConcepts.length && !knownConcepts.length && !gapChain.length) return null;
  return { ...treeRecord, unknownConcepts, knownConcepts, gapChain };
}

/** 只依赖 deleteMany 的最小客户端面（便于单测注入假实现） */
export interface StageItemPruneClient {
  path_generation_stage_items: {
    deleteMany: (args: {
      where: { run: { learningPathId: string }; runId: { not: string } };
    }) => Promise<unknown>;
  };
}

/**
 * 清理被取代 run 遗留的 stage items（重试不留脏行）。
 *
 * 背景：`path_generation_stage_items` 的唯一约束是 `[runId, stageNumber]`，
 * 而一次 stageDesign 失败后重试会产生**新的 runId**，两轮的 stage items 并存 ⇒
 * 同阶段出现互相矛盾的状态行（`succeeded/4` 与 `succeeded/6`）与永不解决的
 * `processing/0` 废弃行（实测 74 个「路径×阶段」组合、20/118 条路径受影响）。
 *
 * 语义：replace 模式下本轮 run 取代此前所有尝试，故清掉非本轮 run 的行
 * （与 `path-generation.core.ts` 的孤儿清理同口径）；
 * **append 模式不清**——其行是既有阶段的追加记录，不是被取代的尝试。
 */
export async function pruneSupersededStageItems(
  client: StageItemPruneClient,
  pathId: string,
  runId: string,
  options: { appendOnly?: boolean } = {},
): Promise<number> {
  if (options.appendOnly) return 0;
  const result = await client.path_generation_stage_items.deleteMany({
    where: { run: { learningPathId: pathId }, runId: { not: runId } },
  });
  const count = result && typeof result === 'object' ? (result as { count?: unknown }).count : undefined;
  return Number(count) || 0;
}

import { detectUnjudgeableAcceptance, type UnjudgeableAcceptanceViolation } from './stage-acceptance-guard';
export { detectUnjudgeableAcceptance, type UnjudgeableAcceptanceViolation } from './stage-acceptance-guard';

/**
 * 规划层实际引用的资料 id 集合（milestone.materialRefs 的并集）。
 * 这是资料相关性的**代码证据**：只看规划是否真的引用了它，不做学科/关键词判断。
 */
export function collectPlanningMaterialIds(template: unknown): Set<string> {
  const ids = new Set<string>();
  const templateLike = template as { suggestedMilestones?: unknown } | null | undefined;
  const milestones: unknown[] = Array.isArray(templateLike?.suggestedMilestones)
    ? templateLike.suggestedMilestones as unknown[]
    : [];
  for (const milestone of milestones) {
    const milestoneLike = milestone as { materialRefs?: unknown } | null | undefined;
    const refs: unknown[] = Array.isArray(milestoneLike?.materialRefs)
      ? milestoneLike.materialRefs as unknown[]
      : [];
    for (const ref of refs) {
      const refLike = ref as { materialId?: unknown } | null | undefined;
      const id = typeof refLike?.materialId === 'string' ? refLike.materialId.trim() : '';
      if (id) ids.add(id);
    }
  }
  return ids;
}

/**
 * 把落地输入里的资料包收口到「规划引用过的」范围（原地过滤）。
 * 规划零引用 = 这份资料没有被路径使用（例如附件与目标学科无关）→ 下游不再注入。
 * 物理教材路径的规划逐阶段引用了 s-4..s-10，因此不受影响；经济/英语路径规划零引用 → 清空。
 */
export function applyPlanningMaterialScope(normalizedInput: unknown, template: unknown): void {
  const input = normalizedInput as { resources?: { materials?: unknown[] } } | null | undefined;
  const materials = input?.resources?.materials;
  if (!Array.isArray(materials) || materials.length === 0) return;
  // 2026-12-26：专题包可挂多达 12 份受控资料，而 path-planning 每阶段最多引 3 条 materialRefs；
  // 按规划点名硬裁会把未在骨架期逐一点名的专题资料静默清掉，导致后续阶段与课堂缺料。
  if (hasTopicPackScope(normalizedInput)) {
    logger.info('[stage-enrichment] 专题包资料免按规划点名裁剪，保留全量受控资料池', {
      count: materials.length,
    });
    return;
  }
  const referenced = collectPlanningMaterialIds(template);
  const kept = materials.filter((item: unknown) => {
    const itemLike = item as { pack?: { materialId?: unknown } } | null | undefined;
    const id = typeof itemLike?.pack?.materialId === 'string' ? itemLike.pack.materialId.trim() : '';
    return !!id && referenced.has(id);
  });
  if (kept.length === materials.length) return;
  input!.resources!.materials = kept;
  logger.info('[stage-enrichment] 资料按规划引用收口', {
    before: materials.length,
    after: kept.length,
    referenced: [...referenced],
  });
}

export async function enrichLearningPathWithAnderson(
  pathId: string,
  runId: string,
  data: GeneratePathData,
  analysis: unknown,
  options: {
    appendOnly?: boolean;
    /** 渐进式（批次 D）：restrict 到指定阶段（stage N 完成后只设计 N+1）；
     * true 时 designer 输入带学习者信号、kc 走增量合并、template 记 _generation.progressive。
     */
    progressive?: boolean;
    restrictMilestoneIds?: string[];
    previousStageOutcome?: PreviousStageOutcome | null;
    /** #241：整条重建（rebuild-all）已获准覆盖已完成证据时，阶段设计必须沿用同一放行口径。 */
    allowCompleted?: boolean;
  } = {}
): Promise<void> {
  // 【A/B 归因修复 2026-10-01】后台生成链路原本没有 userId 请求上下文 → callPrompt 的
  // 变体分流键缺失（恒走基线，实测 44% path-task-design 调用如此）且 prompt_call_logs.userId
  // 空缺。此处用路径属主补齐上下文（保留既有字段），path-task-design/path-kc-mapping/补课全部继承。
  // #248：这里也必须补 pathId（口径见 generation-request-context.runWithPathGenerationContext）。
  return runWithPathGenerationContext(
    { userId: data.userId, pathId, sourceConversationId: data.sourceConversationId },
    () => enrichLearningPathWithAndersonInner(pathId, runId, data, analysis, options)
  );
}

/**
 * P1-1：渐进/追加 Stage 2+ 的 path-kc-mapping 入参组装。
 * 从最新模板的既有 kcAnnotation 提取前序阶段已建 KC（kcId/name/taxonomy）并随输入下发，
 * 让 prompt 的 existingKcs 复用规则生效，避免跨阶段等价能力被重造新 kcId、
 * 或模型回显前序 kcId 时被 coerceKcMapperParsed 当成悬空引用裁掉。
 */
export function buildStageKcMappingInput(params: {
  cognitiveCore: unknown;
  milestones: unknown[];
  subtasks: unknown[];
  prerequisiteTree: unknown;
  template: unknown;
}): Record<string, unknown> {
  const existingKcs = extractExistingKcsFromTemplate(
    params.template as Parameters<typeof extractExistingKcsFromTemplate>[0]
  );
  return {
    cognitiveCore: params.cognitiveCore,
    milestones: params.milestones,
    subtasks: params.subtasks,
    prerequisiteTree: params.prerequisiteTree,
    ...(existingKcs.length > 0 ? { existingKcs } : {}),
  };
}

/**
 * #241：stageDesign 的路径变更闸门 scope。
 *
 * `rebuild-all` 在 core 阶段以 `allowCompleted` 删除并重建全部里程碑；同一事务随后创建的
 * stageDesign run 若仍按 replace-tasks 的默认口径复核（不允许已完成课堂/证据），就会把刚重建
 * 空出来的路径取消掉——真实事故：core succeeded 同秒 stageDesign cancelled
 * `PATH_MUTATION_HAS_COMPLETED_TEACHING_EVIDENCE`，路径留下 active + 0 任务。
 * append-tasks 自带「目标阶段必须为空」约束，不需要（也不应放宽）allowCompleted。
 */
export function buildStageMutationScope(
  appendOnly: boolean,
  appendMilestoneIds: string[],
  allowCompleted?: boolean
): { milestoneIds: string[] } | { allowCompleted: true } | Record<string, never> {
  if (appendOnly) return { milestoneIds: appendMilestoneIds };
  return allowCompleted === true ? { allowCompleted: true } : {};
}

async function enrichLearningPathWithAndersonInner(
  pathId: string,
  runId: string,
  data: GeneratePathData,
  analysis: unknown,
  options: {
    appendOnly?: boolean;
    /**
     * 渐进式（批次 D）：restrict 到指定阶段（stage N 完成后只设计 N+1）；
     * true 时 designer 输入带学习者信号、kc 走增量合并、template 记 _generation.progressive。
     */
    progressive?: boolean;
    restrictMilestoneIds?: string[];
    previousStageOutcome?: PreviousStageOutcome | null;
    /** #241：见 enrichLearningPathWithAnderson 同名选项。 */
    allowCompleted?: boolean;
  } = {}
): Promise<void> {
  const startTime = Date.now();
  const triggerSource = data.sourceConversationId ? 'goal-conversation' : 'api';
  const progressive = options.progressive === true;
  let stopHeartbeat: () => void = () => undefined;
  let inFlightStageItemIds: Set<string> | null = null;

  try {
    const persistedRun = await getActiveGenerationRun(pathId, runId);
    const run = persistedRun?.phase === 'stageDesign'
      ? persistedRun.status === 'queued'
        ? await claimQueuedGenerationRun(pathId, runId)
        : persistedRun
      : null;
    if (!run || run.status !== 'processing') throw new Error('GENERATION_RUN_FENCED');
    // 追加模式：只对"空白阶段"生成任务（不删除、不覆盖）→ 走 append-tasks 契约。
    const appendOnly = options.appendOnly === true;
    // 渐进 restrict（批次 D）：显式指定目标阶段（跳过 listEmptyMilestoneIds 的全量空白枚举——
    // 渐进语义是「到哪设计哪」，不是「一次补齐所有空白」）。仍过滤掉非空阶段防御重复设计。
    const restrictMilestoneIds = Array.isArray(options.restrictMilestoneIds) ? options.restrictMilestoneIds : null;
    let appendMilestoneIds = appendOnly ? await listEmptyMilestoneIds(pathId) : [];
    if (restrictMilestoneIds) {
      const emptySet = new Set(appendOnly ? appendMilestoneIds : await listEmptyMilestoneIds(pathId));
      appendMilestoneIds = restrictMilestoneIds.filter((id) => emptySet.has(id));
    }
    if (appendOnly && appendMilestoneIds.length === 0) throw new Error('PATH_APPEND_NO_EMPTY_STAGE');
    await assertGenerationRunFence(prisma, pathId, runId);
    await assertPathMutationSafe(
      prisma,
      pathId,
      appendOnly ? 'append-tasks' : 'replace-tasks',
      buildStageMutationScope(appendOnly, appendMilestoneIds, options.allowCompleted)
    );
    // 重试不留脏行：replace 语义下本轮 run 取代此前所有 stageDesign 尝试，
    // 但 stage items 的唯一约束是 [runId, stageNumber]，两轮 runId 不同故并存——
    // 导致同阶段出现互相矛盾的状态行（succeeded/4 与 succeeded/6）与永不解决的
    // processing/0 废弃行（实测 74 个「路径×阶段」组合、20/118 条路径受影响）。
    // 与 path-generation.core.ts 的孤儿清理同口径。
    await pruneSupersededStageItems(prisma, pathId, runId, { appendOnly });
    stopHeartbeat = startGenerationHeartbeat(pathId, runId);

    await recordPathGenerationStageLog({
      userId: data.userId,
      pathId,
      sourceConversationId: data.sourceConversationId,
      triggerSource,
      phase: 'stageDesign',
      status: 'started',
      input: { goal: data.description }
    });

    await updatePathGenerationStatus(pathId, {
      stageDesign: 'processing',
      lastError: null,
      sourceConversationId: data.sourceConversationId || null,
      triggerSource,
      updatedAt: new Date().toISOString()
    }, runId);

    logger.info('开始阶段任务设计...', { userId: data.userId, pathId });

    const learningPath = await prisma.learning_paths.findUnique({
      where: { id: pathId },
      include: {
        milestones: {
          orderBy: { stageNumber: 'asc' },
          include: {
            subtasks: {
              orderBy: { order: 'asc' }
            }
          }
        }
      }
    });

    if (!learningPath) {
      throw new Error('PATH_ENRICHMENT_TARGET_NOT_FOUND');
    }
    // 全量阶段快照（2026-11-19 审计）：渐进/追加会下面把 milestones 过滤成「本次要写的阶段」，
    // 但末阶段判定、全路径阶段地图、前序任务去重都必须看**整条路径**。过滤只决定写哪一段。
    const allMilestones = learningPath.milestones;

    // 跨阶段复读闸的存量侧输入（快照口径见 stage-cross-stage-dedup.buildExistingStageTitles）。
    const existingStageTitles = buildExistingStageTitles(allMilestones);
    if (appendOnly || restrictMilestoneIds) {
      // 追加/渐进 restrict：只处理目标阶段，其余阶段一概不碰（不删除、不覆盖任何既有任务）。
      learningPath.milestones = learningPath.milestones.filter(
        (milestone) => appendMilestoneIds.includes(milestone.id)
      );
      if (learningPath.milestones.length === 0) throw new Error('PATH_APPEND_NO_EMPTY_STAGE');
    }
    if (learningPath.milestones.length === 0) {
      throw new Error('PATH_STAGE_DESIGN_HAS_NO_STAGES');
    }
    await heartbeatGenerationRun(pathId, runId, {
      totalItems: learningPath.milestones.length,
      completedItems: 0,
      progress: 0
    });

    const pathCognitiveDesign = parsePathCognitiveDesign(learningPath.aiPromptTemplate || null);
    const parsedTemplate = parsePathPromptTemplate(learningPath.aiPromptTemplate || null);
    const sceneFraming = parsedTemplate?.sceneFraming && typeof parsedTemplate.sceneFraming === 'object'
      ? parsedTemplate.sceneFraming
      : null;
    const normalizedInput = (getSceneFramingNormalizedInput(sceneFraming)
      || resolvePersistedNormalizedInput(parsedTemplate)
      || null) as unknown as StageNormalizedInput | null;
    // 资料按 path-planning 的实际引用收口（2026-11-25）：规划层对每个里程碑给出的
    // materialRefs 是「这份资料确实被用到了」的唯一证据。规划零引用的资料不得进任务层——
    // 否则上游文案写着「附件与目标无关」，下游仍会把它的章节硬绑到每节课（经济/英语实跑）。
    applyPlanningMaterialScope(normalizedInput, parsedTemplate);
    // 颗粒度硬上界防御性再钳（2026-11-09 装配缝隙修复）：normalizedInput.planningHints 产生于
    // planning 阶段，旧会话续聊 / 缓存 analysis 的 hints 可能早于 scope_size 前缀链路落地，
    // 1.2h/6h 帽从未生效过。这里按 confirmedProposal.scopeSizeRaw（落库原文，见
    // buildFramedNormalizedInput）对既有 hints 再钳一次——只钳上界，与 planning 同一套规则。
    if (normalizedInput && normalizedInput.planningHints) {
      const scopeSizeRaw = normalizedInput.confirmedProposal?.scopeSizeRaw
        ?? normalizedInput.confirmedProposal?.scope_size
        ?? null;
      const beforeHints = normalizedInput.planningHints;
      const afterHints = applyGranularityBoundsToHints(
        beforeHints,
        scopeSizeRaw,
        allMilestones.length,
      );
      if (afterHints && afterHints !== beforeHints) {
        normalizedInput.planningHints = afterHints;
        // 2026-12-05：这里此前只要进函数就报「生效」——`applyGranularityBoundsToHints` 恒返回
        // 新对象（`{...hints}`），所以 `afterHints !== beforeHints` 永远为真，329 条路径、
        // 377 条日志里大量其实一个字段都没变。日志说「生效」而实际零改动，会让人误判
        // 「模型产出一直在被代码压」——真实的覆写量反而查不出来。现在只记**真的变了**的字段。
        const changedKeys: string[] = [];
        const beforeRecord = beforeHints as unknown as Record<string, unknown>;
        const afterRecord = afterHints as unknown as Record<string, unknown>;
        const pick = (k: string) => JSON.stringify(beforeRecord?.[k]) !== JSON.stringify(afterRecord?.[k]);
        for (const key of [
          'targetTotalHours', 'milestoneRange', 'subtasksPerStageRange', 'subtaskMinutesRange',
          'targetMilestones', 'targetSubtasksPerStage', 'targetHoursPerMilestone',
          'targetMinutesPerTask', 'capacityDeficit',
        ]) {
          if (pick(key)) changedKeys.push(key);
        }
        if (changedKeys.length > 0) {
          logger.info('[stage-enrichment] 颗粒度硬上界再钳生效', {
            pathId: learningPath.id,
            scopeSizeRaw: typeof scopeSizeRaw === 'string' ? scopeSizeRaw.slice(0, 60) : null,
            changedKeys,
            before: Object.fromEntries(changedKeys.map((key) => [key, beforeRecord[key]])),
            after: Object.fromEntries(changedKeys.map((key) => [key, afterRecord[key]])),
          });
        }
      }
    }
    // 出口不变量 B 的**下游一半**（2026-09-21）：Path 层已自检为"一次性操作"时，
    // 它产出的路径总量 ≤ 1 小时（见 path-planning 的"一次性操作"规则）。若不在这里
    // 把 hints 一起收紧，path-task-design 会按 standard 档默认 30–90 分钟/任务把学时撑回 7 小时
    // ——「学时 = 阶段数 × 每段任务数 × 单任务分钟」这条链必须两端都收。
    const oneSittingPath = Number.isFinite(Number(learningPath.estimatedHours))
      && Number(learningPath.estimatedHours) > 0
      && Number(learningPath.estimatedHours) <= ONE_SITTING_MAX_HOURS;
    if (oneSittingPath && normalizedInput && normalizedInput.planningHints) {
      const before = normalizedInput.planningHints;
      const clamped = clampHintsToOneSitting(before);
      normalizedInput.planningHints = clamped;
      logger.info('[stage-enrichment] 一次性操作：hints 收紧到一节课量级', {
        pathId: learningPath.id,
        estimatedHours: learningPath.estimatedHours,
        milestoneRange: clamped.milestoneRange,
        subtasksPerStageRange: clamped.subtasksPerStageRange,
        subtaskMinutesRange: clamped.subtaskMinutesRange,
      });
    }
    const stageDesignerBaseInput = {
      cognitiveCore: pathCognitiveDesign,
      normalizedInput,
      // 终点交付物与验收口径（2026-10-03 审计模式1 实证：真实交付任务占比 0.5-8.3%，
      // 「每阶段 1-2 个真实交付物」规则因模型看不见终点而执行率低）：把 goal 确认提案的
      // firstDeliverable 与 successCriteria 注入每个阶段的调用——不是只有首阶段规则 52 用它，
      // 后续阶段做中间产出/验收演练时同样需要对着终点校准。
      firstDeliverable: normalizedInput?.confirmedProposal?.firstDeliverable || null,
      successCriteria: normalizedInput?.successCriteria || null,
      // 资料 → 任务（下游 learn 的第一段）：把附件/联网资料**投影后**交给 path-task-design，
      // 让任务长在资料的具体章节/条目上，而不是只长在里程碑标题上。
      ...(extractPromptMaterials(normalizedInput, STAGE_MATERIAL_LIMITS)
        ? { materials: extractPromptMaterials(normalizedInput, STAGE_MATERIAL_LIMITS) }
        : {}),
    };
    const stageDesignRawOutputs: Record<string, unknown> = {};
    // 资料覆盖审计（2026-10-17）：每阶段「几条引用、覆盖到第几节」。
    // 20 goal 复核发现 cpa/mbsr 的末阶段有资料却零引用，而旧日志只在有引用时输出，
    // 缺口完全不可见。这里落进模板 _generation.materialCoverage，供运维/复算直接读取。
    const stageMaterialAudit: Array<{
      stageNumber: number;
      refs: number;
      minSection: number | null;
      maxSection: number | null;
      /**
       * 里程碑级引用数（#119 口径拆分，2026-10-20）。
       * `refs` 只数**任务级**（subtasks[].materialRefs）——零引用守卫/补课的对象就是它；
       * 而「后半引用」「refPct」等度量把里程碑级也算进 combinedRefs，
       * 两条口径此前混用（20 goal 实测 task=233 / combined=338，zeroRef 3 vs 0）。
       * 两个数字都落库，引用时必须写明 refScope。
       */
      milestoneRefs: number;
      combinedRefs: number;
      /** 本字段的 refs 口径：固定为任务级。 */
      refScope: 'task';
      /** 零引用补课结果（#119 优化项 1）：仅在该阶段首轮零引用时出现。 */
      materialSupplement?: ZeroRefSupplementAudit;
    }> = [];
    // 零引用补课闸（#119 优化项 1）：run 作用域共享，本次路径生成最多 1 次补课调用
    //（阶段设计并发 2 路，取闸是同步 check-and-set，先到先得——闸是路径级预算；
    // 全量生成=每路径 1 次；渐进/追加每次 run 各有一份额度）。
    const zeroRefSupplementGate = createZeroRefSupplementGate();
    const stageDesignOutputs: Array<{
      milestoneId: string;
      stageNumber: number;
      subtasks: StageDesignTask[];
    }> = [];
    let designedTaskCount = 0;

    // 校内锚（2026-09-30 维度 G 评审 → 用户拍板改 LLM 口径）：锚由 goal-conversation 的
    // understanding.school_anchor（模型自己判断学习者是否身处某套教材/考试体系）经定帧层
    // 透传到这里；非校内学习者该键不出现，path-task-design 行为与原先完全一致。
    const pathSchoolAnchor = normalizedInput?.schoolAnchor
      ? normalizedInput.schoolAnchor
      : null;
    let anchorGoalNotes = 0;
    if (pathSchoolAnchor) {
      logger.info('[school-anchor] 校内锚已解析，注入 path-task-design', {
        runId,
        textbook: pathSchoolAnchor.textbook,
        hasExamScope: !!pathSchoolAnchor.examScope,
        hasPace: !!pathSchoolAnchor.schoolPace,
      });
    }

    // 阶段任务设计并发度：2026-10-26 起固定为 1（串行）——外部评审悖论1实证：
    // 上一阶段真实任务清单（previousMilestone.tasks）只有在前一阶段**完成后**才存在，
    // 并行批次里 Stage 2 拿不到 Stage 1 的产物，跨阶段衔接/去重规则形同虚设
    // （power-train 三阶段连排「下周强度表」即此因）。单阶段 10-90 秒，串行总时长
    // ≈ 阶段数 × 单阶段时长，可接受；进度心跳照常逐阶段上报。
    const STAGE_DESIGN_CONCURRENCY = 1;
    inFlightStageItemIds = new Set<string>();
    let completedStageCount = 0;
    // 已完成阶段的任务摘要（按 stageIndex，2026-10-26 幽灵通道修复）：提示词规则 13 承诺
    // 「上一阶段的产物作为本阶段首个操作任务的输入上下文」，但代码从未注入过任务清单
    // （旧 previousMilestone 只有 title/coreConcept 两个骨架字段，previousMilestoneContext
    // 这个键在代码里根本不存在）——跨阶段衔接与去重规则长期空转。串行下 Stage N 完成后
    // 存摘要，Stage N+1 注入 previousMilestone.tasks。
    const stageTaskSummaries = new Map<string, Array<{ title: string; type: string | null; estimatedMinutes: number | null }>>();
    // #192：留一份 path-task-design 的真实载荷样本（任一阶段），供本轮沙盘 ref 对账
    // ——core 声明的 sandbox:path.* 键必须能在池里解析（见 sandbox-resolver.buildPathSandboxPool）。
    let stageSandboxSample: Record<string, unknown> | null = null;

    /**
     * 逐阶段任务锚（2026-09-28 去等分）：按**本阶段实际学时**反推该阶段该出几个任务，
     * 注入 planningHints.targetSubtasksForStage（path-task-design 规则 8 优先采用）。
     * 全局 targetSubtasksPerStage 按总学时均摊，配合「恰好 N 课」强规则会把路径切成
     * 5×10 式等分（真实案例：90h 预算 → 5×10，且单课分钟被扩容块顶穿会话档）。
     * 锚分钟取 targetMinutesPerTask（已被会话档钳过），缺省退分钟上界 / 60。
     */
    const buildStageHints = (milestone: { estimatedHours: number | null }): StagePlanningHints | null => {
      const baseHints = normalizedInput?.planningHints || null;
      if (!baseHints) return null;
      const stageHours = Number(milestone.estimatedHours);
      if (!Number.isFinite(stageHours) || stageHours <= 0) return { ...baseHints };
      const anchorMinutes = Number(baseHints.targetMinutesPerTask)
        || Number(baseHints.subtaskMinutesRange?.[1])
        || 60;
      const cap = Number(baseHints.subtasksPerStageRange?.[1]) || 14;
      const stageAnchorMinutes = Math.round(stageHours * 60);
      // 阶段分钟上界（2026-10-25 方向改造：uqcit3l 实证承诺为顶把 target 压到 2h 后，
      // 阶段锚 0.6h/36 分钟仍被 max(2,...) 抬成 2 个任务 × 30 分钟 = 60 分钟（1.67×），
      // 四阶段累计 227 分钟 vs 计划 132 分钟，承诺在 stageDesign 层二次违约）。
      // 传给 path-task-design 一个显式上限：本阶段任务分钟总和不得超过阶段锚的 1.25 倍
      // （超出部分说明该阶段装不下，应减任务/缩分钟，而不是把承诺撑破）。
      // 下限 1（2026-12-05，此前 max(2)）：一节课量级的阶段锚不再被抬成 2 个任务——
      // 该值只剩一个行为出口（exam 路径的补课判据），而补课对 <2 的锚本就不触发。
      const targetSubtasks = Math.max(1, Math.min(cap, Math.round(stageAnchorMinutes / anchorMinutes)));
      // 预算下限必须 ≥ 最小任务数 × 单任务下限，否则「预算比最小任务量还小」——
      // 模型只能二选一：超预算或把任务缩到不可执行（2026-10-26 迭代 2 实证 phil-sci：
      // 阶段锚 0.5h → 预算 20 分钟，但 2 个任务 × 9 分钟下限 = 18 分钟起，
      // 模型给 2×15=30 分钟即超预算 50%，最终实排/标称比值掉到 0.51）。
      const minTaskMinutes = Number(baseHints.subtaskMinutesRange?.[0]) || 9;
      const stageMinutesBudget = Math.max(
        Math.round(stageAnchorMinutes * 1.25),
        targetSubtasks * minTaskMinutes,
      );
      return {
        ...baseHints,
        targetSubtasksForStage: targetSubtasks,
        stageMinutesBudget,
      };
    };

        const ctxState = { designedTaskCount, anchorGoalNotes, completedStageCount, stageSandboxSample, kcAnnotation: null as KcAnnotation | null };
    const processStageDesign = createStageDesignWorker({ pathId, runId, data, options, progressive, appendOnly, appendMilestoneIds, restrictMilestoneIds, learningPath, allMilestones, existingStageTitles, parsedTemplate, normalizedInput, pathCognitiveDesign, pathSchoolAnchor, stageDesignerBaseInput, stageDesignRawOutputs, stageMaterialAudit, zeroRefSupplementGate, stageDesignOutputs, stageTaskSummaries, buildStageHints, triggerSource, startTime, inFlightStageItemIds, ctxState });

    for (let batchStart = 0; batchStart < learningPath.milestones.length; batchStart += STAGE_DESIGN_CONCURRENCY) {
      const batchIndexes = learningPath.milestones
        .map((_, index) => index)
        .slice(batchStart, batchStart + STAGE_DESIGN_CONCURRENCY);
      await Promise.all(batchIndexes.map(processStageDesign));
    }

    designedTaskCount = ctxState.designedTaskCount;
    anchorGoalNotes = ctxState.anchorGoalNotes;
    completedStageCount = ctxState.completedStageCount;
    stageSandboxSample = ctxState.stageSandboxSample;

    // 跨阶段复读闸（判据与阈值见 stage-cross-stage-dedup）。
    applyCrossStageDedup({ pathId, existingStageTitles, stageDesignOutputs });

    // 全路径材料覆盖体检（只告警，判据见 stage-material-coverage-audit）。
    auditStageMaterialCoverage({ pathId, stageMaterialAudit, normalizedInput });

    // #192：把 path-task-design / path-kc-mapping 纳入沙盘 ref 运行期对账（载荷与判据见 stage-sandbox-ref-audit）。
    await auditPathStageAgentsSandboxRefs({
      pathId, normalizedInput, stageDesignerPayload: stageSandboxSample,
      kcMapperPayload: {
        subtasks: stageDesignOutputs.flatMap((stage) => stage.subtasks),
        milestones: learningPath.milestones.map((m) => ({ stageNumber: m.stageNumber, title: m.title, coreConcept: m.coreConceptName || m.coreConceptId })),
        prerequisiteTree: parsedTemplate?.cognitiveCore?.prerequisiteTree || parsedTemplate?.cognitiveDesign?.prerequisiteTree || null,
      },
    });

    // KC 映射（path-kc-mapping）：path-task-design 全部完成后，将概念与子任务分解为知识组件 + 依赖图，
    // 写回 aiPromptTemplate.kcAnnotation，结束"写后无读者"，供 teaching-turn 按 KC 粒度消费。
    // 契约收口在 kc-annotation 模块（executeSkillWithResult；2026-09-22 判空错配事故修复见该文件头注）。
    // 渐进式（批次 D）与追加补齐（appendOnly，仅对空白阶段生成）都走 **增量合并**
    // （mergeKcStageAnnotation，v2 顶层与 v1 同形、byStage 存阶段快照）：两者的 path-kc-mapping
    // 输入都只含本轮的阶段/任务，整包调用会把这段输出当全量覆写、抹掉**已设计阶段**的
    // taskKcLinks（issue #169：append 自愈通道只判 progressive，未判 appendOnly）。
    // 合并结果经本函数返回值交给下方 final 事务统一写 template（避免双写竞争）。
    //
    // 任务↔KC 的稳定键（issue #179）：连接键不能用会变形的自然语言标题，也不能靠标题自带的唯一性
    // （同名任务无解）。这里给本次运行的每个任务分配「阶段序号-阶段内序号」的稳定键，随 path-kc-mapping
    // 输入下发并要求逐字回显。
    // 键**写在任务对象自己的属性上**（而非 WeakMap）：同阶段重排（reorderStageTasks →
    // remapStageTaskReferences/repairForwardReferences）用浅拷贝 `{ ...task }` 换掉任务对象，
    // 弱引用表会因对象身份被换而查不到；自身属性则随浅拷贝一起流动，重排只挪位置不改键。
    // subtaskIdByTaskKey 在下方事务内按属性回填真实 subtasks.id（事务重试时清空重建）。
    const subtaskIdByTaskKey = new Map<string, string>();
    for (const stage of stageDesignOutputs) {
      stage.subtasks.forEach((task: StageDesignTask, index: number) => {
        if (task && typeof task === 'object') task.taskKey = `task-${stage.stageNumber}-${index}`;
      });
    }
    let kcAnnotation: KcAnnotation | null;
    /** 本轮 KC 映射落空时用于回退保留的既有标注（progressive/appendOnly 不得清空前序阶段 KC）。 */
    let preservedKcAnnotation: KcAnnotation | null = (parsedTemplate?.kcAnnotation as KcAnnotation | null) ?? null;
    /** KC 降级原因（2026-12-01）：失败/空输出不再只进日志，随模板落库供学习台/管理端显式提示。 */
    let kcMappingError: string | null = null;
    let graphMaterializeFailed = false;
    if (progressive || appendOnly) {
      const { executeSkillWithResult } = await import('../../../skills');
      const { kcMapperDefinition } = await import('../../../skills/path-kc-mapping');
      const kcParams = {
        pathId,
        userId: data.userId,
        template: parsedTemplate,
        milestones: learningPath.milestones.map((m) => ({
          stageNumber: m.stageNumber,
          title: m.title,
          coreConcept: m.coreConceptName || m.coreConceptId,
          description: m.description,
          goal: m.goal,
        })),
        subtasks: stageDesignOutputs.flatMap((s) => s.subtasks.map((t: StageDesignTask) => ({
          taskKey: t.taskKey,
          title: t.title,
          type: t.type,
          linkedConcept: t.linkedConcept,
          knowledgeType: t.knowledgeType,
          cognitiveLevel: t.cognitiveLevel,
          ...(typeof t.description === 'string' && t.description.trim()
            ? { description: t.description.trim().slice(0, 160) }
            : {}),
          ...(typeof t.acceptanceHint === 'string' && t.acceptanceHint.trim()
            ? { acceptanceHint: t.acceptanceHint.trim().slice(0, 120) }
            : {}),
        }))),
      };
      let stageKc: KcAnnotation | null = null;
      // 最新模板（含前序阶段已落库的 kcAnnotation）：既是 existingKcs 的来源，也是本轮合并基底。
      let latestKcTemplate: ReturnType<typeof parsePathPromptTemplate> = null;
      try {
        latestKcTemplate = parsePathPromptTemplate(
          (await prisma.learning_paths.findUnique({
            where: { id: pathId },
            select: { aiPromptTemplate: true },
          }))?.aiPromptTemplate || null
        );
        // P1-1：前序阶段的既有标注既用于本次合并，也用于 existingKcs 复用。
        preservedKcAnnotation = (latestKcTemplate?.kcAnnotation as KcAnnotation | null) ?? preservedKcAnnotation;
        // 2026-11-24：渐进式只把**当前阶段**的 cognitiveCore/milestones 交给 KC 映射。
        // 此前传全路径 cognitiveCore + 全部 milestones，但 subtasks 只有当前阶段 ⇒ 模型被迫给
        // 未来概念造 KC，又受「不得留孤岛」约束，只能硬挂到当前任务上（KC 跨阶段偷跑）。
        const currentStageNumbers = new Set(stageDesignOutputs.map((s) => s.stageNumber));
        const currentMilestones = kcParams.milestones.filter((m) => currentStageNumbers.has(m.stageNumber));
        const referencedConcepts = new Set<string>();
        for (const milestone of currentMilestones) {
          if (milestone.coreConcept) referencedConcepts.add(String(milestone.coreConcept));
        }
        for (const task of kcParams.subtasks) {
          if (task.linkedConcept) referencedConcepts.add(String(task.linkedConcept));
        }
        const fullCore = parsedTemplate?.cognitiveCore || parsedTemplate?.cognitiveDesign || null;
        const rawCoreConcepts: unknown = fullCore?.coreConcepts;
        const scopedConcepts = Array.isArray(rawCoreConcepts)
          ? rawCoreConcepts.filter((concept: unknown) => {
              const record = concept && typeof concept === 'object'
                ? concept as { id?: unknown; name?: unknown }
                : null;
              return referencedConcepts.has(String(record?.id ?? '')) || referencedConcepts.has(String(record?.name ?? ''));
            })
          : [];
        const scopedCore = fullCore
          ? { ...fullCore, coreConcepts: scopedConcepts.length ? scopedConcepts : fullCore.coreConcepts }
          : null;
        if (fullCore && !scopedConcepts.length) {
          logger.warn('[stage-enrichment] 渐进 KC 映射未匹配到当前阶段概念，回退全量 coreConcepts', {
            pathId,
            stageNumbers: [...currentStageNumbers],
            referenced: [...referencedConcepts].slice(0, 8),
          });
        }
        // 2026-11-24 KC 跨阶段偷跑第二刀：prerequisiteTree 仍是**全路径**的，而 kc-mapping
        // 规则要求「unknownConcepts 每个前置概念都必须有完整 KC」——于是阶段 1 被迫给后序阶段
        // 的「巩固/提取」造 KC，再硬挂到当前任务上（l01 实证：阶段 1 第 3 课挂 kc-2h）。
        // 只保留本阶段文本里真实出现的前置概念；一个都没命中就整棵不发（该输入本就是可选的）。
        const stageScopeText = [
          ...currentMilestones.flatMap((m) => [m.title, m.description, m.goal]),
          ...kcParams.subtasks.flatMap((t) => [t.title]),
          ...stageDesignOutputs.flatMap((s) => s.subtasks.flatMap((t: StageDesignTask) => [
            t.title,
            t.description,
            t.acceptanceHint,
          ])),
        ].map((part) => String(part || '')).join(' ');
        const scopedPrerequisiteTree = scopePrerequisiteTreeToStage(
          parsedTemplate?.cognitiveCore?.prerequisiteTree
            || parsedTemplate?.cognitiveDesign?.prerequisiteTree
            || null,
          stageScopeText,
        );
        // P1-1：渐进/追加 Stage 2+ 必须把前序阶段已建 KC 清单下发给 path-kc-mapping，
        // 否则 prompt 的 existingKcs 复用规则永不生效，跨阶段 linkedKCs/prerequisiteKCs 被当悬空裁掉。
        const kcResult = await executeKcMapperWithRetry(
          () => executeSkillWithResult(kcMapperDefinition, buildStageKcMappingInput({
            cognitiveCore: scopedCore,
            milestones: currentMilestones,
            subtasks: kcParams.subtasks,
            prerequisiteTree: scopedPrerequisiteTree,
            template: latestKcTemplate,
          })),
          { pathId }
        );
        stageKc = kcResult?.success && kcResult?.output ? kcResult.output as KcAnnotation : null;
      } catch (kcError) {
        kcMappingError = kcError instanceof Error ? kcError.message : String(kcError);
        logger.warn('[stage-enrichment] 渐进 KC 映射失败（best-effort）', {
          pathId,
          error: kcMappingError,
        });
      }
      if (stageKc) {
        kcAnnotation = mergeKcStageAnnotation(
          latestKcTemplate?.kcAnnotation as KcAnnotation | null,
          learningPath.milestones[0]?.stageNumber ?? 1,
          stageKc
        );
        try {
          await conceptGraphService.materializePathGraph({
            userId: data.userId,
            pathId,
            kcAnnotation,
            cognitiveCore: parsedTemplate?.cognitiveCore || parsedTemplate?.cognitiveDesign || null,
          });
        } catch (graphError) {
          graphMaterializeFailed = true;
          kcMappingError = kcMappingError ?? 'graph-materialize-failed';
          logger.warn('[stage-enrichment] 渐进概念图物化失败（best-effort）', {
            pathId,
            error: graphError instanceof Error ? graphError.message : String(graphError),
          });
        }
      } else {
        // P0-3：本阶段映射失败/空输出不得把整条路径的 kcAnnotation 覆写为 null；
        // 这里保持 null 让降级状态可观测，persist 在 progressive/appendOnly 下回退使用
        // preservedKcAnnotation（前序阶段已落库标注），避免第 2+ 阶段把前功清空。
        kcAnnotation = null;
        if (!kcMappingError) kcMappingError = 'empty-output';
      }
    } else {
    kcAnnotation = await mapAndPersistKcAnnotation({
      pathId,
      userId: data.userId,
      template: parsePathPromptTemplate(learningPath.aiPromptTemplate || null),
      milestones: learningPath.milestones.map((m) => ({
        stageNumber: m.stageNumber,
        title: m.title,
        coreConcept: m.coreConceptName || m.coreConceptId,
        description: m.description,
        goal: m.goal,
      })),
      subtasks: stageDesignOutputs.flatMap((s) => s.subtasks.map((t: StageDesignTask) => ({
        taskKey: t.taskKey,
        title: t.title,
        type: t.type,
        linkedConcept: t.linkedConcept,
        knowledgeType: t.knowledgeType,
        cognitiveLevel: t.cognitiveLevel,
        description: t.description,
        acceptanceHint: t.acceptanceHint,
      }))),
    });
    if (!kcAnnotation) kcMappingError = kcMappingError ?? 'empty-output-or-failed';
    }

    // KC 降级落账（2026-12-01）：失败/空输出/图物化失败不再被 succeeded 掩盖。
    const kcMappingDegraded = (!kcAnnotation && designedTaskCount > 0) || graphMaterializeFailed;
    if (kcMappingDegraded) recordKcMappingDegradation(kcMappingError);

    // 同阶段前置重排（2026-10-24）：只把同阶段内排在后继之后的前置任务稳定前移。
    if (kcAnnotation) {
      const reorderedEdges = reorderStageTasks(stageDesignOutputs, kcAnnotation);
      if (reorderedEdges > 0) logger.info('[stage-enrichment] 同阶段前置任务已重排', { pathId, reorderedEdges });
    }

    // 任务级资料引用收集（key = subtaskId；写进模板 JSON，不新增表列）
    const materialRefsByTask: Record<string, unknown[]> = {};
    // 任务级迷思预判收集（key = subtaskId；同 sidecar 模式，2026-09-26 课前注入）
    const misconceptionHintsByTask: Record<string, unknown[]> = {};
    // 任务级可调整性收集（key = subtaskId；动态规划，2026-10-17）：
    // 重排/压缩时据此保护核心骨干（core）、优先删减可调整任务（flexible）。
    const adjustabilityByTask: Record<string, 'core' | 'flexible'> = {};
    // 任务级课堂材料本体（key = subtaskId；2026-11-18 方向四）：
    // description 只留 1-2 句简介，材料原文/题面/样本值放这里，由 Learn 课堂读取。
    const materialPayloadByTask: Record<string, string> = {};
    /** 内部判分判据 sidecar（2026-12-23）：taskId → truthCard.criteria，不进学员可见验收。 */
    const kcCriteriaByTask: Record<string, Array<{ id: string; text: string }>> = {};

    // 概念身份预解析（canonical，best-effort）：**必须在事务外**——SQLite 下事务持有写锁，
    // 事务内再写 concepts/aliases 会撞锁。设计：doc/KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md §3.4
    //
    // 概念 Map 建一次，供本函数全部 resolveTaskConcept 调用复用（旧口径每任务重建整张 Map）
    const taskConceptMap = buildConceptMap(pathCognitiveDesign);
    //
    // 键必须与写入侧一致：写入用的是 `resolveTaskConcept(...).linkedConceptName`（命中认知设计时
    // 取**设计里的概念名**，非原始 linkedConcept 文本），故这里复用同一个解析函数取同一个值。
    // （首版误用原始文本做键 → 实测子任务 6/0 全部落空。）
    //
    // 只收 `conceptSource === 'linked-concept'`：回退文本（'fallback-text'）可能是 path 内局部序号
    // `concept-N`，把它当 canonical 注册会重造"同键不同义"污染（实测别名表出现 aliasRaw="concept-1"）。
    //
    // 里程碑核心概念（milestones.conceptId 的目标）与子任务共用同一张 `canonicalName → conceptId` 表：
    // 两侧写的都是「认知设计里的概念名」，故合并成一次 resolveMany（少一次 concepts/aliases 写事务）。
    const canonicalConceptIdsByName = new Map<string, string>();
    try {
      const names = [
        ...stageDesignOutputs
          .flatMap((s) => s.subtasks)
          .map((t: StageDesignTask) => {
            const linked = typeof t?.linkedConcept === 'string' ? t.linkedConcept : null;
            const resolved = resolveTaskConcept(linked, pathCognitiveDesign, linked, taskConceptMap);
            return resolved.conceptSource === 'linked-concept' ? resolved.linkedConceptName : null;
          }),
        // 里程碑核心概念（与 path-generation.core 落 coreConceptName 同源同函数）
        ...learningPath.milestones.map((milestone) => {
          const resolved = resolveMilestoneConcept(milestone.coreConceptId, pathCognitiveDesign, milestone.coreConceptId);
          return resolved.conceptSource === 'linked-concept' ? resolved.coreConceptName : null;
        }),
      ].filter((name): name is string => !!name && !!name.trim());
      if (names.length > 0) {
        const resolved = await conceptRegistryService.resolveMany(data.userId, names, {
          source: 'write_time', level: 'concept', originPathId: pathId,
        });
        for (const [key, conceptId] of resolved) canonicalConceptIdsByName.set(key, conceptId);
      }
    } catch (error) {
      logger.warn('[stage-enrichment] 任务/里程碑概念身份预解析失败（best-effort，conceptId 留空）', {
        pathId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    // P1：KC 映射产出 truthCard 后，把 criteria 挂到任务的**内部判分判据**（kcCriteria）。
    // 2026-12-23：不再并进 acceptanceHint——那是路径页「学完本节」给学员看的，判据里带答案。
    const truthCardCriteria = applyTruthCardCriteriaToStageOutputs(stageDesignOutputs, kcAnnotation);
    if (truthCardCriteria.tasksUpdated > 0) {
      logger.info('[stage-enrichment] truthCard criteria 已挂到内部判分判据', { pathId, ...truthCardCriteria });
    }

    ctxState.kcAnnotation = kcAnnotation;
    await persistStageEnrichmentTx({ pathId, runId, data, options, progressive, appendOnly, appendMilestoneIds, restrictMilestoneIds, learningPath, allMilestones, existingStageTitles, parsedTemplate, normalizedInput, pathCognitiveDesign, pathSchoolAnchor, stageDesignerBaseInput, stageDesignRawOutputs, stageMaterialAudit, zeroRefSupplementGate, stageDesignOutputs, stageTaskSummaries, buildStageHints, triggerSource, startTime, inFlightStageItemIds, ctxState, preservedKcAnnotation, subtaskIdByTaskKey, kcMappingDegraded, kcMappingError, materialRefsByTask, misconceptionHintsByTask, adjustabilityByTask, materialPayloadByTask, kcCriteriaByTask, canonicalConceptIdsByName, taskConceptMap, analysis });
    designedTaskCount = ctxState.designedTaskCount;
    kcAnnotation = ctxState.kcAnnotation;

    logger.info('阶段任务设计完成', {
      pathId,
      userId: data.userId,
      taskCount: designedTaskCount,
      milestoneCount: learningPath.milestones.length,
    });

    // 跨阶段复读观测（2026-09-29 实测驱动，只观测不阻断）：单阶段检测看不见「同一节课排在
    // 相邻两个阶段」（实测 pe-rw-acad-05：M1-2 与 M2-1 相似度 0.739，两节课产出同一知识点）。
    // 渐进模式（每次只设计一个阶段）下也成立——这里读的是**库里全部阶段**的现状，不是本轮的产物。
    try {
      const stages = await prisma.milestones.findMany({
        where: { learningPathId: pathId },
        select: {
          stageNumber: true,
          subtasks: { select: { title: true }, orderBy: { order: 'asc' } },
        },
        orderBy: { stageNumber: 'asc' },
      });
      const crossReport = detectCrossStageFiller(
        stages.map((s) => ({ stageNumber: s.stageNumber, tasks: s.subtasks || [] })),
      );
      if (isCrossStageFiller(crossReport)) {
        logger.warn('[stage-enrichment] 跨阶段检出 filler 形态（观测，不阻断）', {
          pathId,
          pairs: crossReport.pairs.slice(0, 4).map((p) => `M${p.stageA}「${p.a.slice(0, 14)}」≈M${p.stageB}「${p.b.slice(0, 14)}」${p.similarity}`),
          repeatedObjects: crossReport.repeatedObjects.slice(0, 4).map((o) => `${o.object}×${o.hits}(M${o.stages.join(',')})`),
        });
      }
    } catch (error) {
      logger.warn('[stage-enrichment] 跨阶段 filler 观测失败（best-effort）', {
        pathId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    await recordPathGenerationStageLog({
      userId: data.userId,
      pathId,
      sourceConversationId: data.sourceConversationId,
      triggerSource,
      phase: 'stageDesign',
      status: 'succeeded',
      durationMs: Date.now() - startTime,
      output: {
        taskCount: designedTaskCount,
        designedStages: learningPath.milestones.length
      }
    });
    dashboardGuidanceSnapshotService.refreshInBackground(data.userId, 'path-created');
  } catch (andersonError: unknown) {
    if (andersonError instanceof Error && andersonError.message === 'GENERATION_RUN_FENCED') {
      logger.info('忽略已失效阶段生成任务', { pathId, runId });
      return;
    }
    if (isPathMutationConflictError(andersonError)) {
      await restorePathAfterMutationConflict(pathId, runId, andersonError);
      logger.info('阶段任务生成因学习已开始而取消', {
        pathId,
        runId,
        code: andersonError.code
      });
      return;
    }

    logger.warn('阶段任务设计失败，路径保持骨架可用', {
      pathId,
      userId: data.userId,
      error: readThrownErrorMessage(andersonError)
    });

    if (inFlightStageItemIds && inFlightStageItemIds.size > 0) {
      const failedAt = new Date();
      await prisma.path_generation_stage_items.updateMany({
        where: { id: { in: [...inFlightStageItemIds] }, runId, status: 'processing' },
        data: {
          status: 'failed',
          heartbeatAt: failedAt,
          finishedAt: failedAt,
          errorCode: 'PATH_STAGE_DESIGN_ITEM_FAILED',
          errorMessage: readThrownErrorMessage(andersonError)
        }
      });
    }
    await recordPathGenerationStageLog({
      userId: data.userId,
      pathId,
      sourceConversationId: data.sourceConversationId,
      triggerSource,
      phase: 'stageDesign',
      status: 'failed',
      durationMs: Date.now() - startTime,
      error: readThrownErrorMessage(andersonError),
      errorCode: 'PATH_ENRICHMENT_FAILED'
    });
    try {
      await updatePathGenerationStatus(pathId, {
        stageDesign: 'failed',
        lastError: readThrownErrorMessage(andersonError),
        sourceConversationId: data.sourceConversationId || null,
        triggerSource,
        updatedAt: new Date().toISOString()
      }, runId);
      await failGenerationRun(
        pathId,
        runId,
        andersonError,
        thrownErrorMessageIncludes(andersonError, 'EMPTY_TASKS') ? 'PATH_STAGE_DESIGN_ZERO_TASKS' : 'PATH_ENRICHMENT_FAILED',
        'stageDesign',
        // #238：阶段设计失败不销毁骨架路径，只把（可能被本 run 抢占而陈旧的）'generating' 复位为可学。
        'active'
      );
    } catch (fenceError) {
      if (!(fenceError instanceof Error) || fenceError.message !== 'GENERATION_RUN_FENCED') throw fenceError;
      logger.info('忽略已失效阶段生成任务的迟到失败', { pathId, runId });
      return;
    }
    // P0-2：失败已按终态落库，但必须让 durable 队列看到失败——此前 catch 吞掉异常，
    // handler 正常返回导致 background_jobs 标 completed：5 次退避重试永不触发，
    // 且 stage-design-next 幂等键被 completed 行占住。fenced/冲突分支保持 return（迟到失败）。
    throw andersonError instanceof Error ? andersonError : new Error(readThrownErrorMessage(andersonError));
  } finally {
    stopHeartbeat();
  }
}
