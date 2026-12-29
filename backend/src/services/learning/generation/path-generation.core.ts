/**
 * 路径生成主流程（core）（架构审计 §5 行动 #2：learning.service.ts 拆分——生成域）
 *
 * 职责：path-agent 分析（含定帧输入与学习者证据注入）→ 骨架落库（persistGeneratedPath，建 stageDesign 排队 run
 * 与异步 outbox path-reviewer 观察事件）→ generateLearningPath 入口（占位路径 + core run + 后台 enrichment 派发），
 * 以及 core 重试的原子认领（claimPathCoreGeneration）与主动失败标记（markActiveGenerationFailed）。
 * 行为与拆分前 learning.service 同名方法逐一等价。
 */
import prisma from '../../../config/database';
import type { learning_paths } from '@prisma/client';
import { logger } from '../../../utils/logger';
import { ownerContextOverride } from './owner-context';
import { withTransaction } from '../../../utils/with-transaction';
import { executeSkill } from '../../../skills';
import { runWithContext } from '../../../gateway/api-gateway/context';
import { buildPathGenerationContext } from './generation-request-context';
import { pathAgentDefinition } from '../../../skills/path-planning';
import type { AgentInput, AgentOutput } from '../../../agents/protocol';
import { normalizeAgentOutput } from '../../../agents/output-normalizer';
import { buildFramedNormalizedInput } from '../path-planning-hints';
import { normalizePathDifficulty, type PathDifficulty } from '../path-difficulty';
import { sanitizeUserFacingText, detectBoilerplateClause } from '../user-facing-text';
import { buildPathReviewSnapshot, type PathReviewAnalysis } from './path-review-replan';
import { buildPathReviewConfig } from './path-review-config';
import {
  assertGenerationRunFence,
  PATH_GENERATION_LEASE_MS,
  type PathGenerationRollbackSnapshotV1,
} from '../path-generation-status';
import { assertPathMutationSafe, isPathMutationConflictError } from '../path-mutation-safety';
import {
  buildGoalToPathHandoffSnapshot,
  buildNormalizedPathInputSnapshot,
  buildSceneSummaryFromFraming,
  cleanPathTitleDetailed,
  parsePathPromptTemplate,
  resolveMilestoneConcept,
  resolvePathSubject,
} from '../learning.helpers';
import type {
  GeneratePathData,
  PathSceneFramingNormalizedInput,
  PathTopology,
  NormalizedPathMilestone,
} from '../learning.types';
import { createDomainEvent } from '../../../events/contracts';
import { enqueueDomainEvent } from '../../../events/outbox.repository';
import { enqueuePathQualityReviewEvent, hashPathReviewSnapshot, PATH_REVIEW_REVIEWER_KIND, type PathQualityReviewOutboxTx } from '../../../events/path-quality-review-event';
import { learnerSnapshotRefreshService } from '../../learner/LearnerSnapshotRefreshService';
import { resolvePathTopologyPolicy } from '../path-topology-policy';
import { learnerProjectionService } from '../../learner/LearnerProjectionService';
import { dashboardGuidanceSnapshotService } from '../../learner/DashboardGuidanceSnapshotService';
import { enqueueBackgroundJob } from '../../jobs/background-job.service';
import { captureBackgroundJobContext } from '../../jobs/background-job.context';
import type { PathEnrichmentJobPayload } from '../../jobs/handlers/learning-path.jobs';
import { getLearningPath } from '../queries/path-views.queries';
import {
  createAndClaimGenerationRun,
  createGenerationId,
  failGenerationRun,
  getActiveGenerationRun,
  heartbeatGenerationRun,
  recordPathGenerationStageLog,
  restorePathAfterMutationConflict,
  startGenerationHeartbeat,
  updatePathGenerationStatus,
} from './run-lifecycle';
import { isProgressiveStageDesignEnabled } from './progressive-design';

import {
  normalizePathTopology,
  stripSubjectBookAnchor,
  normalizeMilestonesWithConcepts,
  buildPathCognitiveDesign,
  buildPathAdjustmentPolicy,
  buildPathAdjustmentEvidence,
  buildPathAgentInput,
  buildSuggestedMilestoneSnapshot,
  observeClarificationRationalesForPersistence,
  readPathClarification,
  readPathSchoolAnchor,
} from './path-generation.builders';
export {
  normalizePathTopology,
  stripSubjectBookAnchor,
  normalizeDomainAnchors,
  normalizeMilestonesWithConcepts,
  buildPathAgentInput,
  buildSuggestedMilestoneSnapshot,
  observeClarificationRationalesForPersistence,
  assertClarificationRationalesReadyForPersistence,
} from './path-generation.builders';

type FramedNormalizedInput = PathSceneFramingNormalizedInput & {
  pathTopologyHint?: unknown;
  materials?: unknown;
  learnerLearningContext?: unknown;
  resources?: NonNullable<PathSceneFramingNormalizedInput['resources']> & { materials?: unknown };
};

interface PathAgentContext {
  userId: string;
  metadata?: { pathAgentSystemPromptOverride?: string };
}

interface PathAgentPathPayload {
  id?: string;
  name?: string;
  subject?: string;
  summary?: string;
  pathDeliverable?: unknown;
  budgetConservation?: unknown;
  estimatedHours?: number | null;
  milestones?: unknown;
  cognitiveCore?: unknown;
  cognitiveDesign?: unknown;
  topology?: unknown;
  _debug?: { rawModelOutput?: unknown } | null;
}

interface PathAgentInputSnapshot {
  goal: string | undefined;
  currentLevel: AgentInput['currentLevel'];
  timePerDay: string | undefined;
  metadata: NonNullable<AgentInput['metadata']>;
  confirmedProposal: unknown;
  conversationHistory: unknown[];
}

type SuggestedMilestoneSnapshot = NonNullable<PathReviewAnalysis['suggestedMilestones']>[number];

interface PathGenerationAnalysis extends PathReviewAnalysis {
  pathName?: string | null;
  subject: string;
  difficulty: PathDifficulty;
  estimatedTotalHours: number;
  summary: string | null;
  pathDeliverable: string | null;
  budgetConservation: unknown;
  sceneFraming: { normalizedInput: FramedNormalizedInput } | null;
  sceneFramingRaw: null;
  sceneFramingInput: null;
  pathAgentInput: PathAgentInputSnapshot;
  pathAgentRaw: string | null;
  suggestedMilestones: SuggestedMilestoneSnapshot[];
  cognitiveCore?: unknown;
  cognitiveDesign?: unknown;
  topology: PathTopology | null;
  recommendations: never[];
  feasibility: 'high';
}

type PersistedMilestoneInput = NormalizedPathMilestone & {
  materialRefs?: unknown[];
  stageNumber?: number;
};

function errorMessageOr(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (message) return String(message);
  }
  return fallback;
}

function errorStackOf(error: unknown): string | undefined {
  if (error && typeof error === 'object') {
    const stack = (error as { stack?: unknown }).stack;
    if (typeof stack === 'string') return stack;
  }
  return undefined;
}

async function analyzePathWithAgent(data: GeneratePathData): Promise<PathGenerationAnalysis> {
  try {
    const agentInput = buildPathAgentInput(data);
    const agentContext: PathAgentContext = {
      userId: data.userId,
      metadata: data.systemPromptOverrides?.pathAgent
        ? { pathAgentSystemPromptOverride: data.systemPromptOverrides.pathAgent }
        : undefined
    };

    // 去归一化直连：若上游已附带 planningHints 则直接透传消费，不再二次定帧；
    // 仅裸 API 调用缺少 planningHints 时补算一次体量边界。
    const incomingNormalizedInput = (data.userProfile?.normalizedInput || null) as FramedNormalizedInput | null;
    const incomingMaterials = incomingNormalizedInput?.resources?.materials
      ?? incomingNormalizedInput?.materials
      ?? null;
    const framedNormalizedInput: FramedNormalizedInput | null = incomingNormalizedInput?.planningHints
      ? { ...incomingNormalizedInput }
      : (buildFramedNormalizedInput(incomingNormalizedInput)
        || buildFramedNormalizedInput({
          version: '1.0',
          learnerProfile: { surfaceGoal: data.description },
          problemSpace: { realProblem: data.description },
          resources: { timeBudget: data.userProfile?.timePerDay || null },
        }));
    if (framedNormalizedInput) {
      if (Array.isArray(incomingMaterials) && incomingMaterials.length > 0) {
        framedNormalizedInput.resources = {
          ...(framedNormalizedInput.resources || {}),
          materials: incomingMaterials,
        };
      }
      // 学习者学习证据回注（仅新建路径）：同一个学习者第二次建路径时，之前踩过的坑要影响首版难度，
      // 否则首版是"盲排"。无学习历史 → 不注入（冷启动行为不变）。best-effort，失败不影响生成。
      try {
        const snapshot = await learnerSnapshotRefreshService.refresh({
          userId: data.userId,
          scope: 'global',
        });
        const planningProjection = learnerProjectionService.toPlanningProjection(snapshot);
        if (planningProjection) {
          framedNormalizedInput.learnerLearningContext = planningProjection;
          logger.info('[path-generation] 注入学习者学习证据（首版难度校准）', {
            userId: data.userId,
            fragile: planningProjection.fragileConcepts.length,
            struggling: planningProjection.strugglingConcepts.length,
            blocked: planningProjection.blockedFoundations.length,
          });
        }
      } catch (error) {
        logger.warn('[path-generation] 学习者学习证据注入失败（按盲排生成）', {
          userId: data.userId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      data.userProfile = {
        ...(data.userProfile || {}),
        normalizedInput: framedNormalizedInput,
      };
      agentInput.metadata = {
        ...(agentInput.metadata || {}),
        normalizedInput: framedNormalizedInput,
      };
    }

    const agentResult = (await executeSkill(pathAgentDefinition, {
      input: agentInput,
      context: agentContext,
    })) as AgentOutput;

    const normalizedPathResult = normalizeAgentOutput('skill:path-planning', agentResult);
    const pathPayload: unknown =
      normalizedPathResult.internal?.ext?.path?.path
      || normalizedPathResult.internal?.path
      || agentResult.path;

    if (!normalizedPathResult.success || !pathPayload) {
      const agentErrorMessage = typeof normalizedPathResult.error === 'string'
        ? normalizedPathResult.error
        : normalizedPathResult.error?.message;
      throw new Error(agentErrorMessage || 'PATH_AGENT_FAILED');
    }

    const path = pathPayload as PathAgentPathPayload;
    const taskChainMilestones: unknown[] = Array.isArray(path.milestones)
      ? path.milestones
      : [];
    const rawModelOutput = path._debug?.rawModelOutput;
    const pathAgentRaw = typeof rawModelOutput === 'string' ? rawModelOutput : null;
    const pathDeliverable = typeof path.pathDeliverable === 'string' && path.pathDeliverable.trim()
      ? path.pathDeliverable.trim()
      : null;
    const pathAgentInput: PathAgentInputSnapshot = {
      goal: agentInput.goal,
      currentLevel: agentInput.currentLevel,
      timePerDay: agentInput.timePerDay,
      metadata: agentInput.metadata || {},
      confirmedProposal: agentInput.confirmedProposal || null,
      conversationHistory: Array.isArray(agentInput.conversationHistory) ? agentInput.conversationHistory : [],
    };
    logger.info('PathAgent 调用成功', { userId: data.userId, pathId: path.id });

    return {
      pathName: path.name,
      subject: path.subject || '综合',
      difficulty: normalizePathDifficulty(data.userProfile?.skillLevel),
      estimatedTotalHours: path.estimatedHours || 0,
      // AI 生成的路径简短摘要（path-planning 输出），随 aiPromptTemplate 持久化，
      // 供列表接口 parsePathSummary 读取、前端卡片展示
      summary: typeof path.summary === 'string' && path.summary.trim() ? path.summary.trim() : null,
      // 路径级总成果（2026-11-25）：skill normalizeOutput 已透传，这里再白名单一次；
      // 漏带 ⇒ aiPromptTemplate 没有该键，前端回退提案期 firstDeliverable（第一阶段成果）。
      pathDeliverable,
      // 守恒执行层决策留痕（2026-09-29 I6-2）：skill 输出 → analysis → aiPromptTemplate._generation
      budgetConservation: path.budgetConservation || null,
      sceneFraming: framedNormalizedInput ? { normalizedInput: framedNormalizedInput } : null,
      sceneFramingRaw: null,
      sceneFramingInput: null,
      pathAgentInput,
      pathAgentRaw,
      suggestedMilestones: taskChainMilestones.map((m: unknown, idx: number) => buildSuggestedMilestoneSnapshot(m, idx)),
      cognitiveCore: path.cognitiveCore || path.cognitiveDesign,
      // 拓扑（2026-11-18）：planning 显式声明优先；缺失时回退定帧 hint（只有 exam/exploratory 会给）。
      topology: normalizePathTopology(path.topology)
        ?? normalizePathTopology(framedNormalizedInput?.pathTopologyHint)
        ?? null,
      recommendations: [],
      feasibility: 'high'
    };
  } catch (agentError: unknown) {
    logger.error('PathAgent 调用失败，终止生成', {
      error: errorMessageOr(agentError, String(agentError)),
      userId: data.userId
    });
    throw new Error(`PATH_GENERATION_FAILED: ${errorMessageOr(agentError, 'unknown error')}`);
  }
}

/**
 * 显式虚拟实验分组专用：对给定生成输入重跑 path-planning，供「评审→一次返工→再评审」
 * 比较实验使用。不落库、不评审、不影响 durable path；普通路径不调用。
 */
export async function analyzePathForReviewExperiment(data: GeneratePathData): Promise<PathReviewAnalysis> {
  return analyzePathWithAgent(data);
}


async function persistGeneratedPath(
  data: GeneratePathData,
  analysis: PathGenerationAnalysis,
  milestonesData: unknown[],
  runId?: string
) {
  const cognitiveDesign = buildPathCognitiveDesign(data, analysis);
  // 阶段学时按模型原样落库（2026-12-05）：此前这里还有一道「总量超目标 1.15 倍即等比下压」
  // 的 core 夹，与守恒层同属学时硬改写，一并退役——学时是展示用粗估，不再按目标改数字。
  const normalizedMilestonesData = normalizeMilestonesWithConcepts(milestonesData, cognitiveDesign);
  const persistedMilestones: PersistedMilestoneInput[] = normalizedMilestonesData;
  const topology = normalizePathTopology(analysis.topology);
  const topologyPolicy = resolvePathTopologyPolicy(topology);
  // 2026-12-27：有澄清契约时，rationale 缺漏只作非阻断观测（flagged-only），
  // 不重试、不阻断落库；语义评审交给 path-reviewer。
  // 拓扑策略决定末阶段是否必须 serves=stopping（教材/多单元无单一收口作品）。
  observeClarificationRationalesForPersistence(
    normalizedMilestonesData,
    readPathClarification(data),
    { requireStopping: topologyPolicy.requiresStoppingRationale },
  );
  if (topologyPolicy.stageGoalUnitAnchorOnly) {
    // 阶段 goal 只该说本单元学到哪；册次/全书范围留在路径层（名称/summary）。
    const textbook = readPathSchoolAnchor(data)?.textbook ?? null;
    for (const milestone of normalizedMilestonesData) {
      if (typeof milestone?.goal === 'string') {
        milestone.goal = stripSubjectBookAnchor(milestone.goal, textbook);
      }
    }
  }

  // 资料引用（materialRefs）：里程碑 → 资料条目，**已在 skill 侧逐字核对**过。
  // 落进 aiPromptTemplate（不新增表列），读侧由 path-views 合并进 milestones/subtasks 返回给学习者。
  const materialRefsByStage: Record<string, unknown[]> = {};
  for (const milestone of persistedMilestones) {
    const refs: unknown[] = Array.isArray(milestone?.materialRefs) ? milestone.materialRefs : [];
    if (refs.length) {
      materialRefsByStage[String(milestone.stageNumber ?? milestone.stage ?? '')] = refs;
    }
  }
  const adjustmentPolicy = buildPathAdjustmentPolicy();
  const adjustmentEvidence = buildPathAdjustmentEvidence(data);
  const generationUpdatedAt = new Date().toISOString();
  // 模型评审转后台观察：落库时冻结版本（core run id）与评审输入快照。普通路径不再同步等待
  // path-reviewer；事件与路径在同一事务入队，保证「路径可见」与「可评审」同源。
  const reviewSnapshot = runId
    ? buildPathReviewSnapshot(data, { ...analysis, cognitiveDesign }, normalizedMilestonesData)
    : null;
  const reviewConfig = runId ? buildPathReviewConfig() : null;
  const explicitReviewExperiment = runId && (
    data.userProfile?.pathReviewExperiment?.enabled === true
    && data.userProfile?.pathReviewExperiment?.requestedBy === 'virtual-lab'
  );
  const reviewExperimentRequested = explicitReviewExperiment
    ? await prisma.users.findUnique({ where: { id: data.userId }, select: { isVirtualLearner: true } })
      .then((user) => user?.isVirtualLearner === true)
      .catch(() => false)
    : false;
  const reviewMode = reviewExperimentRequested ? 'replan_experiment' as const : 'observe' as const;
  const pendingPathReview = runId && reviewConfig
    ? {
        status: 'pending',
        reviewer: 'skill:path-reviewer',
        reviewerKind: PATH_REVIEW_REVIEWER_KIND,
        reviewedGenerationRunId: runId,
        reviewConfig,
        snapshotHash: reviewSnapshot ? hashPathReviewSnapshot(reviewSnapshot) : null,
        requestedAt: generationUpdatedAt,
      }
    : null;
  const promptTemplatePayload = {
      ...analysis,
      source: data.source || (data.sourceConversationId ? 'goal' : 'api'),
      mode: data.mode || 'generate',
      goalFinalPayload: buildGoalToPathHandoffSnapshot(data),
      normalizedInput: buildNormalizedPathInputSnapshot(data),
      normalizedInputSnapshot: buildNormalizedPathInputSnapshot(data),
      sceneFramingInput: analysis.sceneFramingInput || data.userProfile?.pathSceneFramingInput || null,
      sceneFramingRaw: analysis.sceneFramingRaw || data.userProfile?.pathSceneFramingRaw || null,
      pathAgentInput: analysis.pathAgentInput || null,
      pathAgentRaw: analysis.pathAgentRaw || null,
      suggestedMilestones: normalizedMilestonesData,
      cognitiveCore: cognitiveDesign,
      pathTopology: normalizePathTopology(analysis.topology)
        ?? normalizePathTopology(cognitiveDesign?.topology)
        ?? null,
      ...(Object.keys(materialRefsByStage).length ? { materialRefs: { byStage: materialRefsByStage } } : {}),
      adjustmentPolicy,
      adjustmentEvidence,
      _generation: {
        core: 'succeeded',
        coreStep: 'completed',
        stageDesign: 'pending',
        lastError: null,
        // 不可变路径版本（本次 core 生成 run id）：后台评审只写回这个版本；
        // 新版本覆盖后，迟到评审按版本栅栏丢弃，不修改新路径。
        pathVersion: runId ?? null,
        ...(pendingPathReview ? { pathReview: pendingPathReview } : {}),
        // 学时对账留痕（I6-2；2026-12-05 起只读）：报告回答「旧守恒规则若仍在，本会触发哪个分支」，
        // 学时本身不再被改写（改写的只有单课分钟上界钳制，见 stageDesignRawOutputs.codeOverrides）。
        // 这里随生成记录落库，供复盘。
        budgetConservation: analysis.budgetConservation || null,
        sourceConversationId: data.sourceConversationId || null,
        triggerSource: data.sourceConversationId ? 'goal-conversation' : data.source === 'learn' ? 'ai-teaching' : data.source === 'replan' ? 'system' : 'api',
        updatedAt: generationUpdatedAt,
      }
  };

  // subject 兜底：path-planning 的 analysis.subject 可能是目标原文（其 analyzeInput 用 input.goal），
  // 过长会污染教学 prompt / 管理端列表 / Dashboard 副标题，超阈值时用清洗后的路径名兜底。
  // 名称清洗只去模板尾巴「学习路径/学习计划」；水平词不再按词表剥离（2026-12-07）。
  const pathTitle = cleanPathTitleDetailed(analysis.pathName || `${analysis.subject || '个性化'}学习路径`).title;
  const pathSubject = resolvePathSubject(analysis.subject, pathTitle);

  // 持久化 description 面向学习者（列表/详情在缺 summary 时回退渲染它）：优先路径 summary
  // （学习者口径文案）；生成输入的 data.description 可能是第三人称问题陈述（realProblem），
  // 落进用户可见字段会漏「他都拿不准…本人…」式内部分析（2026-10-12 走查）
  const persistedDescription = (() => {
    const summaryText = typeof analysis.summary === 'string' ? analysis.summary.trim() : '';
    if (summaryText && !summaryText.includes('\uFFFD')) return summaryText;
    if (data.description && !data.description.includes('\uFFFD')) return data.description;
    return normalizedMilestonesData.map((m) => m.goal || m.name).join('; ') || data.description || '';
  })();

  const learningPath = await withTransaction(async (tx) => {
    let path: learning_paths;
    if (data.existingPathId) {
      if (!runId) throw new Error('GENERATION_RUN_REQUIRED');
      await assertGenerationRunFence(tx, data.existingPathId, runId);
      const lockedPath = await tx.learning_paths.updateMany({
        where: { id: data.existingPathId, activeGenerationRunId: runId },
        data: { updatedAt: new Date() }
      });
      if (lockedPath.count !== 1) throw new Error('GENERATION_RUN_FENCED');
      await assertPathMutationSafe(tx, data.existingPathId, 'replace-path', {
        allowCompleted: data.userProfile?.replan?.forceReplace === true,
      });
      path = await tx.learning_paths.update({
        where: { id: data.existingPathId },
        data: {
          title: pathTitle,
          name: pathTitle,
          description: persistedDescription,
          subject: pathSubject,
          status: 'active',
          difficulty: normalizePathDifficulty(analysis.difficulty),
          totalMilestones: normalizedMilestonesData.length || 1,
          estimatedHours: analysis.estimatedTotalHours || 0,
          deadline: data.deadline || null,
          deadlineText: data.deadlineText || null,
          sourcePathId: data.userProfile?.replan?.sourcePathId || null,
          replanMode: data.userProfile?.replan?.mode || null,
          replanTriggerSource: data.userProfile?.replan?.triggerSource || null,
          // replanReason 只记真重排的 reason。2026-10-10 走查 W8 实锤：此前无条件写
          // data.description，全库 258 条 replanReason 全是生成污染（triggerSource 0 条），
          // 每条新路径都被 LearningDecisionFeedService 标成「已执行的调整」。真重排的
          // reason 由 replan 元数据携带（rebuild 流 / learning.ts regenerate / 评审回流）。
          replanReason: data.userProfile?.replan?.reason || null,
          aiGenerated: true,
          aiPromptTemplate: JSON.stringify(promptTemplatePayload),
          updatedAt: new Date()
        }
      });

      // G1 数据质量修复（孤儿清理）：重建里程碑前清除本路径旧 run 遗留的 stage items。
      // path_generation_stage_items.milestoneId 无 FK（schema 仅 cascade runId），
      // 旧 run 的 stage items 在 milestones.deleteMany 后 milestoneId 悬空成孤儿。
      // 仅清理非当前 run 的 items；当前 core run 不产 stage items，stageDesign run 才会。
      await tx.path_generation_stage_items.deleteMany({
        where: {
          run: { learningPathId: path.id },
          ...(runId ? { runId: { not: runId } } : {})
        }
      });

      await tx.milestones.deleteMany({
        where: { learningPathId: path.id }
      });
    } else {
      path = await tx.learning_paths.create({
        data: {
          id: `lp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
          userId: data.userId,
          title: pathTitle,
          name: pathTitle,
          description: persistedDescription,
          subject: pathSubject,
          difficulty: normalizePathDifficulty(analysis.difficulty),
          totalMilestones: normalizedMilestonesData.length || 1,
          estimatedHours: analysis.estimatedTotalHours || 0,
          deadline: data.deadline || null,
          deadlineText: data.deadlineText || null,
          sourcePathId: data.userProfile?.replan?.sourcePathId || null,
          replanMode: data.userProfile?.replan?.mode || null,
          replanTriggerSource: data.userProfile?.replan?.triggerSource || null,
          // replanReason 只记真重排的 reason。2026-10-10 走查 W8 实锤：此前无条件写
          // data.description，全库 258 条 replanReason 全是生成污染（triggerSource 0 条），
          // 每条新路径都被 LearningDecisionFeedService 标成「已执行的调整」。真重排的
          // reason 由 replan 元数据携带（rebuild 流 / learning.ts regenerate / 评审回流）。
          replanReason: data.userProfile?.replan?.reason || null,
          aiGenerated: true,
          aiPromptTemplate: JSON.stringify(promptTemplatePayload),
          status: 'active',
          updatedAt: new Date()
        }
      });
    }

    for (let i = 0; i < normalizedMilestonesData.length; i++) {
      const milestoneData = normalizedMilestonesData[i];
      const stageNum = milestoneData.stage || i + 1;

      // 用户可见文本收口（2026-10-12）：内部流程术语（如「回捞」）不得进阶段标题/描述；
      // 「回捞…关系」模板复读句留可观测信号（prompt 已禁，violated 时我们读得到）
      const milestoneTitle = sanitizeUserFacingText(milestoneData.name || `里程碑${stageNum}`);
      const milestoneDescription = sanitizeUserFacingText(milestoneData.description || '');
      const milestoneGoal = sanitizeUserFacingText(milestoneData.goal || '');
      const boilerplateClause = detectBoilerplateClause(milestoneData.description);
      for (const [field, result] of [
        ['title', milestoneTitle],
        ['description', milestoneDescription],
        ['goal', milestoneGoal],
      ] as const) {
        if (result.replaced.length > 0) {
          logger.warn('[path-generation] 阶段文本含内部流程术语，已替换为学习者语言', {
            pathId: path.id,
            stageNumber: stageNum,
            field,
            replaced: result.replaced,
          });
        }
      }
      if (boilerplateClause) {
        logger.warn('[path-generation] 阶段描述命中「回捞…关系」模板复读句（prompt 已禁止，提示词合规信号）', {
          pathId: path.id,
          stageNumber: stageNum,
          clause: boilerplateClause,
        });
      }

      const milestone = await tx.milestones.create({
        data: {
          id: `ms_${Date.now()}_${Math.random().toString(36).substring(2, 9)}_${i}`,
          learningPathId: path.id,
          stageNumber: stageNum,
          title: milestoneTitle.text || `里程碑${stageNum}`,
          description: milestoneDescription.text,
          goal: milestoneGoal.text,
          coreConceptId: typeof milestoneData.coreConcept === 'string' ? milestoneData.coreConcept : null,
          coreConceptName: resolveMilestoneConcept(
            typeof milestoneData.coreConcept === 'string' ? milestoneData.coreConcept : null,
            cognitiveDesign,
            typeof milestoneData.coreConcept === 'string' ? milestoneData.coreConcept : null,
          ).coreConceptName,
          estimatedHours: milestoneData.estimatedHours || 0,
          status: stageNum === 1 ? 'active' : 'locked',
          order: i,
          updatedAt: new Date()
        }
      });

    }

    await tx.learning_paths.update({
      where: { id: path.id },
      data: { totalMilestones: normalizedMilestonesData.length }
    });

    if (runId) {
      await assertGenerationRunFence(tx, path.id, runId);
      await tx.path_generation_runs.update({
        where: { id: runId },
        data: {
          status: 'succeeded',
          retryAllowed: false,
          completedItems: normalizedMilestonesData.length,
          totalItems: normalizedMilestonesData.length,
          progress: 100,
          heartbeatAt: new Date(),
          leaseExpiresAt: new Date(),
          finishedAt: new Date(),
          errorCode: null,
          errorMessage: null,
          // 数据还债 B3（2026-10-08）：成功 run 落盘即弃 rollbackSnapshot
          //（快照服务的是「生成失败回滚路径」，成功即死重；存量曾占表 86%）。
          rollbackSnapshot: null
        }
      });

      const stageRunId = createGenerationId('pgr');
      const stageRollbackSnapshot: PathGenerationRollbackSnapshotV1 = {
        version: 1,
        path: {
          activeGenerationRunId: runId,
          aiPromptTemplate: path.aiPromptTemplate,
          status: path.status,
          restoreStatus: false
        },
        supersededRun: null
      };
      await tx.path_generation_runs.create({
        data: {
          id: stageRunId,
          learningPathId: path.id,
          phase: 'stageDesign',
          status: 'queued',
          retryAllowed: false,
          attempt: await tx.path_generation_runs.count({
            where: { learningPathId: path.id, phase: 'stageDesign' }
          }) + 1,
          totalItems: isProgressiveStageDesignEnabled() ? 1 : normalizedMilestonesData.length,
          completedItems: 0,
          progress: 0,
          rollbackSnapshot: JSON.stringify(stageRollbackSnapshot),
          leaseExpiresAt: new Date(Date.now() + PATH_GENERATION_LEASE_MS)
        }
      });
      await tx.learning_paths.update({
        where: { id: path.id },
        data: { activeGenerationRunId: stageRunId, updatedAt: new Date() }
      });
      path.activeGenerationRunId = stageRunId;
    }

    // 模型评审转后台观察（2026-11-21）：与路径落库同事务登记，走 outbox 独立泳道。
    // 普通路径（真实/虚拟）只观察、不等待、不自动重规划；显式虚拟实验分组才会在
    // 后台执行「评审→一次返工→再评审」，且结果只写实验记录、不影响本条 durable path。
    if (runId && reviewSnapshot && reviewConfig) {
      // events 层声明的最小事务形状与主库 TransactionClient 运行时兼容、静态类型不互赋，这里按该形状收窄
      const enqueueReviewEvent = (tx: PathQualityReviewOutboxTx) => enqueuePathQualityReviewEvent(tx, {
        pathId: path.id,
        userId: data.userId,
        reviewedGenerationRunId: runId,
        mode: reviewMode,
        requestedBy: reviewExperimentRequested ? 'virtual-lab' : 'path-generation',
        reviewConfig: reviewConfig as unknown as Record<string, unknown>,
        snapshot: reviewSnapshot as unknown as Record<string, unknown>,
        ...(reviewExperimentRequested ? { experiment: { compareReplan: true } } : {}),
      });
      await enqueueReviewEvent(tx as unknown as PathQualityReviewOutboxTx);
    }

    await enqueueDomainEvent(tx, createDomainEvent({
      type: 'path:created',
      aggregateType: 'path',
      aggregateId: path.id,
      userId: data.userId,
      source: 'learning-service',
      data: {
        pathId: path.id,
        title: path.title,
        subject: path.subject,
        milestoneCount: normalizedMilestonesData.length,
        sourceConversationId: data.sourceConversationId || null
      }
    }));

    return path;
  });

  return getLearningPath(learningPath.id);
}


async function generateLearningPathCore(data: GeneratePathData) {
  const startTime = Date.now();
  const triggerSource = data.sourceConversationId
    ? 'goal-conversation'
    : data.source === 'learn'
      ? 'ai-teaching'
      : data.source === 'replan'
        ? 'system'
        : 'api';

  const coreRun = data.existingPathId
    ? data.generationRunId
      ? await getActiveGenerationRun(data.existingPathId, data.generationRunId)
      : null
    : null;
  if (data.existingPathId && (!coreRun || coreRun.status !== 'processing')) {
    throw new Error(data.generationRunId ? 'GENERATION_RUN_FENCED' : 'GENERATION_RUN_REQUIRED');
  }
  const coreRunId = coreRun?.id as string | undefined;

  if (data.existingPathId && coreRunId) {
    await prisma.path_generation_runs.updateMany({
      where: {
        id: coreRunId,
        learningPathId: data.existingPathId,
        status: 'processing'
      },
      data: {
        inputSnapshot: JSON.stringify({
          ...data,
          deadline: data.deadline?.toISOString?.() || data.deadline || null,
          generationRunId: undefined
        })
      }
    });
  }
  const stopHeartbeat = data.existingPathId && coreRunId
    ? startGenerationHeartbeat(data.existingPathId, coreRunId)
    : null;

  await recordPathGenerationStageLog({
    userId: data.userId,
    pathId: data.existingPathId,
    sourceConversationId: data.sourceConversationId,
    triggerSource,
    phase: 'core',
    status: 'started',
      input: {
        goal: data.description,
        existingPathId: data.existingPathId || null,
        source: data.source || null,
        mode: data.mode || 'generate',
      }
    });

  if (data.existingPathId) {
    await updatePathGenerationStatus(data.existingPathId, {
      core: 'processing',
      stageDesign: 'pending',
      lastError: null,
      sourceConversationId: data.sourceConversationId || null,
      triggerSource,
      updatedAt: new Date().toISOString()
    }, coreRunId);
  }

  try {
    logger.info('开始生成学习路径...', { userId: data.userId, goal: data.description });
    // 2026-11-21：确定性检查（用户确认/目标澄清/结构归一/数据写入约束）通过后直接落库，
    // 模型评审（path-reviewer）转后台观察任务，不再同步等待，也不在普通真实/虚拟路径上自动重规划。
    const analysis = await analyzePathWithAgent(data);
    if (data.existingPathId && coreRunId) {
      await heartbeatGenerationRun(data.existingPathId, coreRunId, { progress: 50 });
    }

    if (!analysis) {
      throw new Error('PATH_GENERATION_FAILED: empty analysis');
    }

    if (!analysis.suggestedMilestones || analysis.suggestedMilestones.length === 0) {
      throw new Error('PATH_GENERATION_FAILED: suggestedMilestones is empty');
    }

    const milestonesData = analysis.suggestedMilestones || [];
    const cognitiveDesign = buildPathCognitiveDesign(data, analysis);
    const normalizedMilestonesData = normalizeMilestonesWithConcepts(milestonesData, cognitiveDesign);
    const fullPath = await persistGeneratedPath(data, {
      ...analysis,
      cognitiveDesign,
    }, normalizedMilestonesData, coreRunId);
    // 渐进式（批次 D）：首跑只设计 stage 1——把首个里程碑 id 传给 enrichment restrict
    const progressive = isProgressiveStageDesignEnabled();
    let firstMilestoneId: string | null = null;
    if (progressive) {
      const firstMilestone = await prisma.milestones.findFirst({
        where: { learningPathId: fullPath.id },
        orderBy: { stageNumber: 'asc' },
        select: { id: true },
      });
      firstMilestoneId = firstMilestone?.id ?? null;
    }
    const duration = Date.now() - startTime;
    const sceneSummary = buildSceneSummaryFromFraming(
      analysis.sceneFraming || data.userProfile?.pathSceneFraming || null,
      normalizedMilestonesData.length,
      normalizedMilestonesData.reduce((sum: number, milestone) => sum + ((milestone?.tasks || []).length), 0)
    );

      logger.info(`学习路径核心生成完成：${fullPath.id}`, {
        userId: data.userId,
        milestoneCount: normalizedMilestonesData.length,
        durationMs: duration
      });

    await recordPathGenerationStageLog({
      userId: data.userId,
      pathId: fullPath.id,
      sourceConversationId: data.sourceConversationId,
      triggerSource,
      phase: 'core',
      status: 'succeeded',
      durationMs: duration,
      output: {
        pathId: fullPath.id,
        milestoneCount: normalizedMilestonesData.length,
        estimatedHours: fullPath.estimatedHours || analysis.estimatedTotalHours || 0
      }
    });

    if (sceneSummary) {
      const persistedTemplate = parsePathPromptTemplate(fullPath.aiPromptTemplate || null);
      await prisma.learning_paths.updateMany({
        where: {
          id: fullPath.id,
          ...(fullPath.activeGenerationRunId ? { activeGenerationRunId: fullPath.activeGenerationRunId } : {})
        },
        data: {
          aiPromptTemplate: JSON.stringify({
            ...persistedTemplate,
            _generation: {
              ...(persistedTemplate._generation || {}),
              scene: sceneSummary
            }
          }),
          // 模板变更必须落 updatedAt（2026-10-04 性能批）：重试轮询按 (id, updatedAt)
          // 记忆化模板读取，缺此戳会让场景写对轮询不可见
          updatedAt: new Date()
        }
      });
    }

    return { fullPath, analysis, firstMilestoneId };
  } catch (error: unknown) {
    if (data.existingPathId && coreRunId) {
      if (isPathMutationConflictError(error)) {
        await restorePathAfterMutationConflict(data.existingPathId, coreRunId, error);
        throw error;
      }
      if (!data.createdPlaceholder) {
        await restorePathAfterMutationConflict(data.existingPathId, coreRunId, error, {
          runStatus: 'failed',
          retryAllowed: true,
          errorCode: 'PATH_GENERATION_CORE_FAILED'
        });
      }
    }

    const duration = Date.now() - startTime;
    const errorMessageForLog = errorMessageOr(error, String(error));
    logger.error('生成学习路径失败', {
      error: errorMessageForLog,
      stack: errorStackOf(error),
      userId: data.userId,
      goal: data.description,
      durationMs: duration
    });

    await recordPathGenerationStageLog({
      userId: data.userId,
      pathId: data.existingPathId,
      sourceConversationId: data.sourceConversationId,
      triggerSource,
      phase: 'core',
      status: 'failed',
      durationMs: duration,
      error: errorMessageForLog,
      errorCode: 'PATH_GENERATION_CORE_FAILED'
    });

    if (data.existingPathId && data.createdPlaceholder) {
      try {
        await updatePathGenerationStatus(data.existingPathId, {
          core: 'failed',
          lastError: errorMessageForLog,
          sourceConversationId: data.sourceConversationId || null,
          triggerSource,
          updatedAt: new Date().toISOString()
        }, coreRunId);
        if (coreRunId) {
          await failGenerationRun(
            data.existingPathId,
            coreRunId,
            error,
            'PATH_GENERATION_CORE_FAILED',
            'core',
            'failed'
          );
        }
      } catch (fenceError) {
        if (!(fenceError instanceof Error) || fenceError.message !== 'GENERATION_RUN_FENCED') throw fenceError;
        logger.info('忽略已失效核心生成任务的迟到失败', { pathId: data.existingPathId, runId: coreRunId });
      }
    }

    throw new Error(`生成学习路径失败：${errorMessageOr(error, '未知错误')}。请稍后重试或联系支持。`);
  } finally {
    stopHeartbeat?.();
  }
}

// 使用 AI 生成学习路径 (阶段化设计)
export async function generateLearningPath(data: GeneratePathData) {
  let generationData = data;
  if (!data.existingPathId) {
    const placeholder = await prisma.learning_paths.create({
      data: {
        id: `lp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        userId: data.userId,
        title: data.description || '个性化学习路径',
        name: data.description || '个性化学习路径',
        description: data.description,
        subject: data.subject || '综合',
        status: 'generating',
        difficulty: normalizePathDifficulty(data.userProfile?.skillLevel),
        estimatedHours: 0,
        aiGenerated: true,
        deadline: data.deadline || null,
        deadlineText: data.deadlineText || null,
        updatedAt: new Date()
      }
    });
    const run = await createAndClaimGenerationRun(placeholder.id, 'core', null, 0, undefined, null);
    generationData = {
      ...data,
      existingPathId: placeholder.id,
      generationRunId: run.id,
      createdPlaceholder: true
    };
  }

  // #248：把正在生成的 pathId 注入请求上下文再跑 core。api-gateway 的调用日志从
  // context.pathId 写入 metadata.pathId（gateway/api-gateway/attempt-telemetry.ts），而
  // POST /paths/generate 在占位路径创建前就进了 withPathContext(req)（pathId 为空）——
  // 结果是同一次生成里 path-agent 阶段流水带 pathId、path-planning/path-reviewer 的
  // 网关行却是 null，path: 折叠组无法按 pathId 关联到模型名（#248 的写侧缺口）。
  const { fullPath, analysis, firstMilestoneId } = await runWithContext(
    buildPathGenerationContext({
      userId: generationData.userId,
      pathId: generationData.existingPathId,
      sourceConversationId: generationData.sourceConversationId,
    }),
    () => generateLearningPathCore(generationData)
  );

  const stageRunId = fullPath.activeGenerationRunId;
  if (!stageRunId) throw new Error('GENERATION_RUN_REQUIRED');
  const progressive = isProgressiveStageDesignEnabled();
  // #241：整条重建（replan.forceReplace）在 core 已获准覆盖已完成证据。阶段设计必须沿用同一
  // 放行口径，否则「允许重建骨架、却不允许重建阶段」自相矛盾——真实事故里 stageDesign 因
  // PATH_MUTATION_HAS_COMPLETED_TEACHING_EVIDENCE 被取消，路径留下 active + 0 任务。
  const allowCompleted = generationData.userProfile?.replan?.forceReplace === true;
  const enrichmentPayload: PathEnrichmentJobPayload = {
    pathId: fullPath.id,
    runId: stageRunId,
    data: {
      userId: generationData.userId,
      description: generationData.description,
      subject: generationData.subject || undefined,
      deadline: generationData.deadline ? new Date(generationData.deadline).toISOString() : null,
      deadlineText: generationData.deadlineText || undefined,
      sourceConversationId: generationData.sourceConversationId || undefined,
      generationRunId: generationData.generationRunId,
      userProfile: generationData.userProfile || {},
    },
    analysis,
    options: {
      ...(progressive
        ? {
            progressive: true,
            restrictMilestoneIds: firstMilestoneId ? [firstMilestoneId] : undefined,
          }
        : {}),
      ...(allowCompleted ? { allowCompleted: true } : {}),
    },
    context: captureBackgroundJobContext(await ownerContextOverride(generationData.userId)),
  };
  try {
    // 幂等键 = 本次 core 生成的 stageDesign run：同一 run 只设计一次；
    // 入队失败不改变 generateLearningPath 对调用方的成功语义（阶段设计仍可由
    // 启动恢复/重试轮询补齐），与迁移前 fire-and-forget 的 fail-open 一致。
    await enqueueBackgroundJob({
      jobType: 'learning.path.stage-enrichment',
      dedupeKey: `learning.path.stage-enrichment:${stageRunId}`,
      payload: enrichmentPayload,
      maxAttempts: 5,
    });
  } catch (error) {
    logger.warn('[path-generation] 阶段设计任务入队失败（fail-open，等待恢复/重试链补齐）', {
      pathId: fullPath.id,
      runId: stageRunId,
      userId: generationData.userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  dashboardGuidanceSnapshotService.refreshInBackground(generationData.userId, 'path-created');

  return fullPath;
}


export async function claimPathCoreGeneration(
  pathId: string,
  expectedActiveGenerationRunId?: string | null,
  options: { allowCompleted?: boolean; inputSnapshot?: Partial<GeneratePathData> } = {}
): Promise<string> {
  const run = await createAndClaimGenerationRun(
    pathId,
    'core',
    'core',
    0,
    'replace-path',
    expectedActiveGenerationRunId,
    options.allowCompleted ? { allowCompleted: true } : {}
  );
  // D2-04：确认链路在 CAS 绑定前认领 core run 时即落最小 inputSnapshot（sourceConversationId/
  // userId/description/createdPlaceholder）。此前快照只在后台 job 执行后才写，进程在
  // 「绑定成功 → job 启动」窗口崩溃时恢复扫描读到 null，不会走 canAutoReplace 自动重建。
  if (options.inputSnapshot && Object.keys(options.inputSnapshot).length > 0) {
    const { deadline, ...rest } = options.inputSnapshot;
    await prisma.path_generation_runs.updateMany({
      where: { id: run.id, learningPathId: pathId, status: { in: ['queued', 'processing'] } },
      data: {
        inputSnapshot: JSON.stringify({
          ...rest,
          deadline: deadline ? deadline.toISOString() : null,
        }),
      },
    });
  }
  return run.id;
}


export async function markActiveGenerationFailed(pathId: string, error: unknown, runId?: string): Promise<void> {
  const path = await prisma.learning_paths.findUnique({
    where: { id: pathId },
    select: { activeGenerationRunId: true }
  });
  const activeRunId = runId || path?.activeGenerationRunId;
  if (!activeRunId || path?.activeGenerationRunId !== activeRunId) return;
  const run = await getActiveGenerationRun(pathId, activeRunId);
  if (!run || run.status === 'failed' || run.status === 'succeeded' || run.status === 'cancelled') return;

  try {
    await updatePathGenerationStatus(pathId, run.phase === 'stageDesign'
      ? { stageDesign: 'failed', lastError: error instanceof Error ? error.message : String(error) }
      : { core: 'failed', lastError: error instanceof Error ? error.message : String(error) }, activeRunId);
    await failGenerationRun(
      pathId,
      activeRunId,
      error,
      run.phase === 'stageDesign' ? 'PATH_ENRICHMENT_FAILED' : 'PATH_GENERATION_CORE_FAILED',
      run.phase === 'stageDesign' ? 'stageDesign' : 'core',
      run.phase === 'core' ? 'failed' : 'active'
    );
  } catch (fenceError) {
    if (!(fenceError instanceof Error) || fenceError.message !== 'GENERATION_RUN_FENCED') throw fenceError;
  }
}
