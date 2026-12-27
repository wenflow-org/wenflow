import prisma from '../../config/database';
import { loadTeachingMessagesForIds } from './teaching-session-message-store';
import learningStateService from '../learning/learning-state.service';
import { getSceneFramingNormalizedInput, resolveNormalizedInputSnapshot, resolvePersistedNormalizedInput } from '../learning/learning.helpers';
import { extractPromptMaterials, extractTopicPackId, TEACHING_MATERIAL_LIMITS, type PromptMaterial } from '../materials/material-prompt-projection';
import { extractSectionWindow, type ActiveTaskMaterialExcerpt } from '../materials/material-sections';
import { isMaterialSemanticEnabled, recallMaterialChunks } from '../materials/material-semantic.service';
import { findWebRecordBySourceUrl } from '../materials/material-web-ingest.service';
import { readMaterial } from '../materials/material-store';
import { learnerSnapshotRefreshService, type LearnerSnapshotRefreshInput } from '../learner/LearnerSnapshotRefreshService';
import { teachingStrategyConfig } from '../../config/pedagogy.config';
import type { TeachingKnowledgePointState, TeachingSessionRecord } from './TeachingSessionRepository';
import { learnerProjectionService } from '../learner/LearnerProjectionService';
import { decideTaskDifficulty, resolveBaselineLevel } from '../learner/TaskDifficultyAdjustmentService';
import { classifyLoadWithSafety } from '../learning/learning-load-verdict';
import { resolveSuccessBandVerdict, type SuccessBandVerdict } from '../learner/independent-success-band.service';
import type { TeachingLearnerProjection } from '../../agents/profile-learner-model-agent/types';
import { executeSkill } from '../../skills';
import { learningPredictorDefinition, type LearningPredictorOutput } from '../../skills/profile-learning-predict';
import { getRequestContext, runInAgentScope } from '../../gateway/api-gateway/context';
import { AI_TEACHING_AGENT_ID } from './teaching-turn-shared';
import { predictionCalibrationService, isColdStartPrediction } from '../learner/PredictionCalibrationService';
import { loadRetrievabilityHints } from './retention-hints';
import { getActiveForConcepts } from '../learner/misconception-ledger.service';
import type { ReviewPlan } from '../memory/review-plan.service';
import { buildMasteredLastSeenAtMap } from './anchor-probe-emit';
import { logger } from '../../utils/logger';
import { buildEmergentCandidateFeed, selectEmergentCandidatesForFeedFromRows, EMERGENT_KC_CANDIDATE_EVIDENCE_KEY } from '../../utils/emergent-kc-candidate-feed';
import { applyEmergentFeedGate, logEmergentCaptureRaceMetric, resolveEmergentFeedGateMode } from '../../utils/emergent-kc-feed-gate-feed';
import { conceptRegistryService } from '../learner/concept-registry.service';
import { conceptGraphService, RELATION_PREREQUISITE, RELATION_PART_OF } from '../learner/concept-graph.service';
// 2026-10-24 架构优化批 1 拆分：类型与纯助手迁至 teaching-context-* 四模块；此处再导出保持既有导入路径
import {
  buildCognitiveFrame,
  buildTaskKnowledgeSeeds,
  dedupeConcepts,
  determineTaskMode,
  fetchGraphNeighbors,
  normalizeConcept,
  parsePathPromptTemplate,
  parsePathSummary,
  pickPrerequisiteConcepts,
  resolvePathAnchorFromPath,
  resolveTaskConceptFromPath,
  resolveTaskKcsFromPath,
} from './teaching-context-knowledge';
import {
  buildPriorMilestoneMastery,
  computeTemporalGap,
  fetchLatestPriorSessionEndTime,
  fetchPriorLearningRecap,
  readPreviousLessonReport,
  readRecentFrustrationStreak,
  resolveTemporalLongGapThresholdDays,
} from './teaching-context-recap';
import {
  buildPlannedMisconceptionRows,
  buildTeachingStrategyGuidance,
  resolveActiveTaskMaterialExcerpts,
  resolveEntryStateForTeaching,
  resolvePathMaterialsForTeaching,
  resolveTopicScopeForTeaching,
  resolvePathTopologyForTeaching,
  resolveSchoolAnchorForTeaching,
  resolveTaskMaterialPayloadForTeaching,
  resolveTaskMisconceptionHints,
  resolveVerifiedFactsForTeaching,
  resolveKcCriteriaForTeaching,
} from './teaching-context-materials';
import type {
  InteractionMetaRecord,
  LearnerPredictionContext,
  TeachingScenarioContext,
} from './teaching-context-types';
export * from './teaching-context-types';
export * from './teaching-context-knowledge';
export * from './teaching-context-recap';
export * from './teaching-context-materials';
export async function loadLearnerSnapshotForContext(
  input: LearnerSnapshotRefreshInput,
  options?: { forceLearnerSnapshotRefresh?: boolean },
) {
  /* 2026-11-09 画像链路核查：教学开课默认走 getLatest，而它的持久化投影允许 10 分钟陈旧——
     一次课只取一次快照，却可能看不到上节课刚写入的掌握度/证据。这里把可接受陈旧度收紧到 60s：
     一节课的启动成本可以接受一次重算，但不能用旧画像做开场与难度决策。
     收束终评仍走 forceLearnerSnapshotRefresh（无条件重算）。 */
  return options?.forceLearnerSnapshotRefresh
    ? learnerSnapshotRefreshService.refresh(input)
    : learnerSnapshotRefreshService.getLatest(input, { maxAgeMs: 60_000 });
}

/**
 * 教学场景上下文装配 —— **teaching-agent 的编排边界**。
 *
 * #185：本函数内会调用静态归属别的 agent 的 skill（`skill:profile-learning-predict` 归属
 * profile-agent），但真实调用方是教学链。这里显式进入 teaching-agent 作用域，
 * skill span 的 callerAgent 因此记 teaching-agent，而不是静态 owner——否则会被写成
 * 「profile-agent → skill:profile-learning-predict」这种归属扁平化的假边。
 */
export async function buildTeachingScenarioContext(
  userId: string,
  taskId: string,
  previousSession?: TeachingSessionRecord | null,
  interactionMeta?: InteractionMetaRecord | null,
  options?: {
    /**
     * #52 P-26 ①：终评（wrapup/收束）必须用**收束时刻重算**的快照，
     * 不能复用本轮判「是否可完成」时读到缓存的快照。终评先于判完成的旧口径
     * 会让「判完成看到的掌握度」与「终评写回的掌握度」错位。
     */
    forceLearnerSnapshotRefresh?: boolean;
    /**
     * 学习表现预测并行化（2026-11-26）：true 时不 await 预测，改挂在 `context.pendingLearnerPrediction`
     * 上由调用方在合适的时点 await（教学回合与板书设计并行）。其余调用方缺省同步，行为不变。
     */
    deferPrediction?: boolean;
  }
): Promise<TeachingScenarioContext> {
  return runInAgentScope(AI_TEACHING_AGENT_ID, () => buildTeachingScenarioContextImpl(
    userId,
    taskId,
    previousSession,
    interactionMeta,
    options,
  ));
}

async function buildTeachingScenarioContextImpl(
  userId: string,
  taskId: string,
  previousSession?: TeachingSessionRecord | null,
  _interactionMeta?: InteractionMetaRecord | null,
  options?: {
    /**
     * #52 P-26 ①：终评（wrapup/收束）必须用**收束时刻重算**的快照，
     * 不能复用本轮判「是否可完成」时读到缓存的快照。终评先于判完成的旧口径
     * 会让「判完成看到的掌握度」与「终评写回的掌握度」错位。
     */
    forceLearnerSnapshotRefresh?: boolean;
    /**
     * 学习表现预测并行化（2026-11-26）：true 时不 await 预测，改挂在 `context.pendingLearnerPrediction`
     * 上由调用方在合适的时点 await（教学回合与板书设计并行）。其余调用方缺省同步，行为不变。
     */
    deferPrediction?: boolean;
  }
): Promise<TeachingScenarioContext> {
  const task = await prisma.subtasks.findUnique({
    where: { id: taskId },
    include: {
      milestones: {
        include: {
          subtasks: {
            orderBy: { order: 'asc' },
          },
          learning_paths: true,
        }
      }
    }
  });

  if (!task || !task.milestones?.learning_paths) {
    throw new Error('任务不存在');
  }

  const path = task.milestones.learning_paths;
  if (path.userId !== userId) {
    throw new Error('无权访问此任务');
  }

  // 续课（active 会话）同样走自然衰减：跨日恢复一节没结完的课时，不能把上次课内最后一回合的
  // runtime 值原样当先验（此前直读 teachingState，跨日恢复会带着"昨天的疲劳"上课）。
  // restoreMetrics 按日粒度折算：同日续课 dayDiff=0 无影响，仅跨日恢复生效。
  const resumedLearningState = previousSession?.status === 'active'
    ? learningStateService.coerceMetrics(previousSession.teachingState)
    : null;
  const runtimeLearningState = resumedLearningState
    ? learningStateService.restoreMetrics(resumedLearningState)
    : null;
  const learningState = runtimeLearningState || await learningStateService.getCurrentState(userId);
  const learnerSnapshotInput = {
    userId,
    pathId: path.id,
    milestoneId: task.milestoneId,
    taskId: task.id,
    scope: 'teaching' as const,
  };
  const learnerSnapshot = await loadLearnerSnapshotForContext(learnerSnapshotInput, options);
  // 独立成功率带（§7 P1-1）：只用**代码裁决**的检查点结果驱动档位；
  // 无样本 → hold → **不升档**（先测量再控制；2026-11-30 起带了判定时升档只认带，不再退回自评的 canIncrease 口径）。
  // 2026-11-21 提升为变量：同一次代码裁决结果还要作为预测器硬证据（checkpointEvidence）复用，不再重复查询。
  // 读取失败 fail-closed：给一个样本不足的 hold，而不是 null——传 null 等于告诉判定器「没接传感器」，会放开自评升档。
  const successBand: SuccessBandVerdict = await resolveSuccessBandVerdict(userId, { pathId: path.id }).catch(
    (): SuccessBandVerdict => ({ action: 'hold', rate: null, sample: 0, reason: '带读取失败 → 不动（fail-closed）' }),
  );
  const frozenTeachingPrefix = (() => {
    if (options?.forceLearnerSnapshotRefresh || previousSession?.status !== 'active') return null;
    const raw: unknown = (previousSession.teachingState as { sessionArtifacts?: { frozenTeachingPrefix?: unknown } } | null | undefined)
      ?.sessionArtifacts?.frozenTeachingPrefix;
    if (!raw || typeof raw !== 'object' || String((raw as { taskId?: unknown }).taskId || '') !== String(task.id)) return null;
    return raw as {
      taskId: string;
      learnerProjectionStable?: Record<string, unknown>;
      learnerInsights?: TeachingScenarioContext['learnerInsights'];
      learnerPrediction?: LearnerPredictionContext | null;
      materials?: TeachingScenarioContext['materials'];
      activeTaskMaterialExcerpts?: TeachingScenarioContext['activeTaskMaterialExcerpts'];
      lastLessonRecap?: TeachingScenarioContext['lastLessonRecap'];
      priorLearningContext?: TeachingScenarioContext['priorLearningContext'];
      temporalGap?: TeachingScenarioContext['temporalGap'];
      taskKcs?: TeachingScenarioContext['taskKcs'];
      verifiedFacts?: TeachingScenarioContext['verifiedFacts'];
    };
  })();

  const rawLearnerProjection = learnerProjectionService.toTeachingProjection(learnerSnapshot, {
    // 任务级难度：由学习者状态（课内=本路径、全局=总负担）确定档位，代码判定、可审计（不用 LLM）
    taskDifficulty: decideTaskDifficulty({
      baselineLevel: resolveBaselineLevel({
        cognitiveLoad: task.cognitiveLoad,
        cognitiveLevel: task.cognitiveLevel,
      }),
      globalMetrics: learnerSnapshot.dynamicState.metrics,
      lessonMetrics: learnerSnapshot.dynamicState.lessonMetrics ?? null,
      learningControlState: learnerSnapshot.learningControlState,
      fatigueRisk: learnerSnapshot.dynamicState.fatigueRisk,
      recommendedPacing: learnerSnapshot.dynamicState.recommendedPacing,
      knowledgeSignals: {
        fragileCount: learnerSnapshot.knowledgeMemory.globalSignals.fragileConcepts.length,
        strugglingCount: learnerSnapshot.knowledgeMemory.globalSignals.strugglingConcepts.length,
        // #59/#60 第 6 条：只有高严重度卡点/真缺口才否决升档
        severeStrugglingCount: learnerSnapshot.knowledgeMemory.globalSignals.severeStrugglingConcepts.length,
        prerequisiteGapCount: learnerSnapshot.knowledgeMemory.currentPath?.prerequisiteGaps.length ?? 0,
      },
      // 情感（软传感器，§4.5）：取**上一节课**留下的连续受挫轮数——软传感器只允许降档/减速，
      // 服务内部把它归入 LOAD_BASED_DECREASE_REASONS（结构上不可能成为升档依据）。
      recentFrustrationStreak: readRecentFrustrationStreak(previousSession),
      successBand,
    }),
  });
  // 2026-12-13 前缀缓存冻结：同一活跃课内（Turn 2+），复用开课首轮冻结的稳定画像块，
  // 避免 60s 快照过期重算导致 systemContent 字节漂移并击穿整段 KV 缓存；
  // liveState 与 taskDifficulty 保持每轮新鲜（二者均在 wire 层进入动态尾部，不污染前缀）。
  const learnerProjection: TeachingLearnerProjection = frozenTeachingPrefix?.learnerProjectionStable
    ? {
        ...rawLearnerProjection,
        ...(frozenTeachingPrefix.learnerProjectionStable as Partial<TeachingLearnerProjection>),
        liveState: rawLearnerProjection.liveState,
        ...(rawLearnerProjection.taskDifficulty ? { taskDifficulty: rawLearnerProjection.taskDifficulty } : {}),
      }
    : rawLearnerProjection;
  // Q8 延迟锚题数据供给修复：从**未截断**的权威来源为所有已掌握概念派生 lastSeenAt。
  // 优先 currentPath.conceptStates（**本路径全量**，正是 masteredConcepts 的出处）；再并入全局账本
  // ——但注意 globalBackground.conceptLedger 是**已按 lastSeenAt 排序并截断到 60 条**的产物
  // （issue #156），跨路径的老概念可能不在其中，因此全量覆盖只能靠 conceptStates。
  // 两条都不是 recentConceptLedger.slice(0,12) 的子集。只在此处查表（probe 保持纯函数无 I/O）。
  const anchorMasteredLastSeenAt = buildMasteredLastSeenAtMap(
    [
      ...(learnerSnapshot.knowledgeMemory.currentPath?.conceptStates ?? []),
      ...learnerSnapshot.knowledgeMemory.globalBackground.conceptLedger,
    ],
    learnerSnapshot.knowledgeMemory.globalSignals.masteredConcepts,
  );
  const resolvedConcept = resolveTaskConceptFromPath(task, path);
  const taskKnowledgeSeeds = buildTaskKnowledgeSeeds({ task, path, resolvedConcept });
  // issue #193：subtasks.learningObjectives 在主链生成里结构性为空——core/path-task-design.yaml 明令
  // 「不要输出 learningObjectives」，stage-enrichment 每个 subtask 写 null，实测 2037/2037 为空；
  // 曾把它当 primaryConcepts 的「首选源」是一段永远走不到的次优分支。这里把 fallback 定为唯一路径：
  // 本课概念一律取 KC 种子（取不到 KC 时 buildTaskKnowledgeSeeds 回落任务 canonical 概念）。
  // 同一字段在 determineTaskMode 侧的消费点也已移除（#193 复核）：PF 判据不再挂在这条恒空分支上，
  // 见 teaching-context-knowledge.ts determineTaskMode 头注。
  const primaryConcepts = taskKnowledgeSeeds.map((point) => point.name).slice(0, 2);
  // 前置概念：`prerequisiteGaps` 本来就是按**本任务**的上游闭包算出来的，`source==='graph'` 可直接采用。
  // 回落口径（`source==='fallback'`）给的是"本任务自身薄弱概念"，不是前置 → 只保留能对上本课概念的（旧行为）。
  // 锚点不再只依赖 `primaryConcepts`：它曾恒为空，使这一格结构性永远为空（2026-09-23 修）。
  const prerequisiteAnchor = primaryConcepts.length > 0
    ? primaryConcepts
    : [normalizeConcept(resolvedConcept.name)].filter((name): name is string => !!name);
  const suspectedPrerequisitesRaw = learnerSnapshot.profile?.narratives?.suspectedPrerequisites;
  const suspectedPrerequisites = Array.isArray(suspectedPrerequisitesRaw)
    ? suspectedPrerequisitesRaw
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .slice(0, 2)
    : [];
  // goal 的疑似前置只作首课假设：并入 prerequisiteConcepts 后，教学侧沿用既有
  // prerequisite_gap 分支（1 个自然问题确认 → ≤3 轮微补），不额外发问卷。
  const prerequisiteConcepts = Array.from(new Set([
    ...pickPrerequisiteConcepts(
      learnerSnapshot.knowledgeMemory.currentPath?.prerequisiteGaps || [],
      prerequisiteAnchor,
    ),
    ...suspectedPrerequisites,
  ])).slice(0, 6);

  const canStartLearning = previousSession?.status === 'active'
    ? true
    : path.status === 'active';
  const learningSignalRaw = learnerSnapshot.profile?.narratives?.learningSignal;
  const learningSignal = typeof learningSignalRaw === 'string' && learningSignalRaw.trim()
    ? learningSignalRaw.trim()
    : null;
  // 开场画像摘要（2026-10-14）：goal 阶段的叙述性理解此前只有 learningSignal 一根管子通到教学层，
  // 开场生成器只能看到课程文本+三个运行信号（实测两条不同人设 VL 的首课载荷逐字节相同，
  // 「个性化」全靠采样运气）。这里把画像压成最小摘要带出；叙述按 narrativeSource 单目标留存，
  // 不做跨目标并集。全程可选：无 goal 对话数据时为 null。
  const personaNarratives = learnerSnapshot.profile?.narratives;
  const personaInsights = learnerSnapshot.profile?.narrativeInsights;
  const personaStr = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value.trim() : null;
  const learnerPersona: TeachingScenarioContext['learnerPersona'] = (personaNarratives || personaInsights)
    ? {
        surfaceGoal: personaStr(personaNarratives?.surfaceGoal),
        realProblem: personaStr(personaNarratives?.realProblem),
        background: personaStr(personaNarratives?.backgroundExperience) ?? personaStr(personaInsights?.backgroundContextNote),
        currentLevel: personaStr(personaNarratives?.currentLevel) ?? personaStr(personaInsights?.selfAssessmentNote),
        motivation: personaStr(personaNarratives?.motivation) ?? personaStr(personaInsights?.motivationNarrative),
        sourceGoal: personaStr(learnerSnapshot.profile?.narrativeSource?.goalTitle),
      }
    : null;
  // 传入本节课（进行中）会话：行为画像/求助软拦截必须看到"本课内"的表现（18 号报告 N9）
  const behavioralProfile = await fetchBehavioralProfile(userId, previousSession);
  const milestone = task.milestones;
  const taskProfile = {
    knowledgeType: task.knowledgeType || null,
    cognitiveLevel: task.cognitiveLevel || null,
    displayLabel: task.displayLabel || null,
    learningObjectives: primaryConcepts,
    coreConcept: resolvedConcept.name,
    linkedConceptId: resolvedConcept.id,
    linkedConceptName: resolvedConcept.name,
  } as TeachingScenarioContext['taskProfile'];
  // 概念图 1-hop 邻域（L3 接入）：优先用物化后的 concept_edges 拿"有语义依据的邻居"
  // （前置优先——教学需要先唤醒基础），图缺失/无邻居时回落旧行为（见 buildCognitiveFrame 内的兜底）。
  const graphNeighbors = await fetchGraphNeighbors({
    userId,
    pathId: path.id,
    conceptName: resolvedConcept.name,
  });
  const cognitiveFrame = buildCognitiveFrame({
    task,
    milestone,
    path,
    resolvedConcept,
    primaryConcepts,
    prerequisiteConcepts,
    taskProfile,
    graphNeighbors,
  });
  // 本课知识组件（path-kc-mapping 拆出的最小单元）：既是注入字段，也参与误解台账检索——
  // 台账的 conceptKey 往往就是 KC 名（教学回合按 KC 粒度报误解），只按上面三个概念槽位去查
  // 会一条都拉不到；模型看不到既往标签就只能每轮重编一个 hypothesis（实测 22 行里 6 行标签为 null）。
  const taskKcs = frozenTeachingPrefix && 'taskKcs' in frozenTeachingPrefix && Array.isArray(frozenTeachingPrefix.taskKcs)
    ? frozenTeachingPrefix.taskKcs
    : resolveTaskKcsFromPath(task, path);
  // P1 整条路径框架：bigQuestion/skeleton 从 path.aiPromptTemplate.cognitiveCore 读取；
  // 旧路径缺字段时稳定回落 null/[]（同一路径每轮解析结果一致，不破坏前缀缓存）。
  const resolvedPathAnchor = resolvePathAnchorFromPath(path);
  // 旧路径没有 bigQuestion/skeleton 时保持 undefined，避免给旧场景注入空壳 pathAnchor。
  const pathAnchor = resolvedPathAnchor.bigQuestion || resolvedPathAnchor.skeleton.length > 0 ? resolvedPathAnchor : undefined;
  const supportingConcepts = dedupeConcepts([
    ...cognitiveFrame.neighboringConcepts,
    ...prerequisiteConcepts,
  ])
    // 三个槽位各占其位：本课概念（primary）与前置（prerequisite）已有自己的格子，
    // 不再重复出现在"支撑概念"里（前置恒空时看不出，前置修好后会重复）。
    .filter((concept) => !primaryConcepts.includes(concept) && !prerequisiteConcepts.includes(concept))
    .slice(0, 3);
  // 误解台账（G-R-R Phase 2）：拉取当前任务相关概念的活跃误解，注入教学上下文
  // 2026-09-26 课前注入：任务设计期的迷思预判（source='planned'）合成进同一通道，
  // teaching-turn 按 source 区分话术（预判→诊断性提问；已观察→可引用过往错误）
  const priorMisconceptions = await getActiveForConcepts(userId, dedupeConcepts([
    ...primaryConcepts,
    ...prerequisiteConcepts,
    ...supportingConcepts,
    ...taskKcs.map((kc) => kc.name).filter((name) => !!name),
  ]), 5).then((rows) => {
    const observed = rows.map((r) => ({
      conceptKey: r.conceptKey,
      hypothesis: r.hypothesis,
      canonicalLabel: r.canonicalLabel,
      confidence: r.confidence,
      status: r.status,
      occurrenceCount: r.occurrenceCount,
      source: 'observed' as const,
    }));
    const planned = buildPlannedMisconceptionRows(resolveTaskMisconceptionHints({
      aiPromptTemplate: path.aiPromptTemplate,
      taskId: task.id,
    }));
    const merged = [...observed, ...planned];
    return merged.length > 0 ? merged : null;
  });
  const orderedTasks = Array.isArray(milestone?.subtasks) ? milestone.subtasks : [];
  const currentTaskOrder = typeof task.order === 'number'
    ? task.order
    : Math.max(1, orderedTasks.findIndex((item) => item.id === task.id) + 1);

  // 前序学习上下文：按路径位置接续（同阶段前一任务 → 上一阶段 → 同任务历史 → 最近任意）
  // 同一活跃课 Turn 2+ 若已冻结，直接复用首轮快照，避免中途后台事件刷新打断 KV 前缀缓存。
  const priorFrozen = Boolean(
    frozenTeachingPrefix
    && 'lastLessonRecap' in frozenTeachingPrefix
    && 'priorLearningContext' in frozenTeachingPrefix
    && 'temporalGap' in frozenTeachingPrefix
  );
  const {
    lastLessonRecap,
    temporalGap,
    priorLearningContext,
  } = await (async (): Promise<{
    lastLessonRecap: TeachingScenarioContext['lastLessonRecap'];
    temporalGap: TeachingScenarioContext['temporalGap'];
    priorLearningContext: TeachingScenarioContext['priorLearningContext'];
  }> => {
    if (priorFrozen) {
      return {
        lastLessonRecap: frozenTeachingPrefix!.lastLessonRecap ?? null,
        temporalGap: frozenTeachingPrefix!.temporalGap ?? null,
        priorLearningContext: frozenTeachingPrefix!.priorLearningContext ?? null,
      };
    }
    const { recap, sameTaskSessions, lastSourceEndTime } = await fetchPriorLearningRecap({
      userId,
      learningPathId: path.id,
      currentMilestoneId: task.milestoneId,
      currentTaskId: task.id,
      currentStageNumber: Number.isFinite(Number(milestone.stageNumber)) ? Number(milestone.stageNumber) : 1,
      milestoneTitle: milestone.title || milestone.goal || '当前阶段',
    });
    // 上一课涌现候选（2026-12-20）：只读、带 quote 的未验证候选，供下节课开场/教学自然接续；
    // 不进入 taskKcs / coreKcs / 本课评价。读取失败不影响开课（recap 照常）。
    let emergentCandidates: NonNullable<TeachingScenarioContext['lastLessonRecap']>['emergentCandidates'] = [];
    if (recap) {
      try {
        const candidateRows = await prisma.learner_evidence.findMany({
          where: { userId, pathId: path.id, evidenceType: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY },
          orderBy: { occurredAt: 'desc' },
          take: 30,
          select: { payload: true, taskId: true },
        });
        // 先按模型分诊字段（novelty/relation/relevance）过滤，再 label 身份去重，最后取 3；代码不做字面相似去重。
        const candidatePool = buildEmergentCandidateFeed(candidateRows, 100);
        const filtered = selectEmergentCandidatesForFeedFromRows(candidateRows, {
          allowedRelevance: ['next_stage', 'next_lesson'],
          limit: 3,
        });
        emergentCandidates = filtered.candidates;
        // feed 级语义 gate（默认 shadow 只落 run；KC_EMERGENT_FEED_GATE=on 才按 LLM keep 决策取原候选；失败回退字段运输）。
        const gateMode = resolveEmergentFeedGateMode()
        const gatePromise = applyEmergentFeedGate({
          target: {
            kind: 'lesson', pathId: path.id,
            stageNumber: Number.isFinite(Number(milestone.stageNumber)) ? Number(milestone.stageNumber) : null,
            title: milestone.title || null, goal: milestone.goal || null,
            coreKcs: recap.unresolvedPoints ?? [], stillLearning: recap.unresolvedPoints ?? [],
            taskId: task.id,
          },
          fieldFeed: emergentCandidates,
          pool: candidatePool,
          maxKeep: 3,
          userId,
        });
        /* 2026-12-21 r4：默认 shadow 模式下 gate 仍会真实调 LLM（deadline 25s），此前无条件 await
           把它塞进每次开课/回合的上下文构建——实测第 2 课开课被拖到 34~37s，日志 25s gate 超时。
           shadow 的返回值按约定恒为 fieldFeed，不参与任何后续判断，故只旁路执行/落账，不阻塞课堂；
           on 模式（真正采用 gate 决策）才等待。 */
        if (gateMode === 'shadow') {
          void gatePromise.catch((error) => {
            logger.warn('[teaching-context] 涌现 feed gate（shadow）后台执行失败', {
              userId, pathId: path.id, error: error instanceof Error ? error.message : String(error),
            });
          })
        } else {
          const gateApplied = await gatePromise
          emergentCandidates = gateApplied.candidates;
        }
      } catch (error) {
        logger.warn('[teaching-context] 上一课涌现候选读取失败（best-effort）', {
          userId, pathId: path.id, error: error instanceof Error ? error.message : String(error),
        });
      }
      // A12：detached-capture 竞态观察（只读、best-effort、内部吞错）：已结束但候选/判决尚未落地的课。
      await logEmergentCaptureRaceMetric({ userId, pathId: path.id });
    }
    const recapWithEmergent = recap && emergentCandidates.length ? { ...recap, emergentCandidates } : recap;
    // 真实侧时间信号：优先"同路径最近一节已完成课"的 endTime；查询无果/异常时兜底用 recap 源课 endTime。
    // 无任何前序（含 endTime）→ null，调用方省略 controls.temporalGap，行为与改造前一致。
    const latestPriorSessionEndTime = await fetchLatestPriorSessionEndTime({
      userId,
      learningPathId: path.id,
      excludeSessionId: previousSession?.id ?? null,
    });
    const gap = computeTemporalGap(
      latestPriorSessionEndTime ?? lastSourceEndTime,
      new Date(),
      resolveTemporalLongGapThresholdDays(process.env.TEACHING_TEMPORAL_LONG_GAP_DAYS),
    );
    const priorMilestoneMastery = buildPriorMilestoneMastery(learnerSnapshot);
    const priorContext: TeachingScenarioContext['priorLearningContext'] = (recap || sameTaskSessions > 0 || priorMilestoneMastery.length > 0)
      ? {
          hasPriorLearning: true,
          adjacent: recap && (recap.relation === 'same-milestone-prev-task' || recap.relation === 'prev-milestone')
            ? {
                relation: recap.relation,
                stageNumber: recap.sourceStageNumber ?? 0,
                milestoneTitle: recap.sourceMilestoneTitle || '',
                taskTitle: recap.sourceTaskTitle || '',
                topicSummary: recap.topicSummary,
                retrievalCue: recap.retrievalCue,
                unresolvedPoints: recap.unresolvedPoints,
                actionPlan: recap.sameTaskHistory?.lastActionPlan || [],
                newlyMastered: [],
                stillLearning: recap.unresolvedPoints,
                ...(recapWithEmergent?.emergentCandidates?.length ? { emergentCandidates: recapWithEmergent.emergentCandidates } : {}),
              }
            : null,
          sameTask: sameTaskSessions > 0 && recap?.relation === 'same-task'
            ? {
                attemptCount: sameTaskSessions,
                lastStatus: recap.sameTaskHistory?.lastStatus || 'completed',
                lastSummary: recap.sameTaskHistory?.lastSummary || null,
                lastUnresolved: recap.sameTaskHistory?.lastUnresolvedPoints || [],
                lastActionPlan: recap.sameTaskHistory?.lastActionPlan || [],
                lastEndTime: recap.sameTaskHistory?.lastEndTime || null,
              }
            : null,
          priorMilestoneMastery,
        }
      : null;
    return {
      lastLessonRecap: recapWithEmergent,
      temporalGap: gap,
      priorLearningContext: priorContext,
    };
  })();

  // 诊断洞察回注（设计 §4：top-N active insights）：只读投影、不调 LLM；失败即视为无洞察。
  // 动态 import 避免与 LearnerStateReviewService 形成静态循环依赖（同 sandbox-resolver 的既有写法）。
  // 同一活跃课 Turn 2+ 直接复用首轮冻结的洞察，防止后台评审中途落库打断 system 前缀缓存。
  let learnerInsights: TeachingScenarioContext['learnerInsights'] = null;
  if (frozenTeachingPrefix && 'learnerInsights' in frozenTeachingPrefix) {
    learnerInsights = frozenTeachingPrefix.learnerInsights ?? null;
  } else {
    try {
      const { learnerStateReviewService } = await import('../learner/LearnerStateReviewService');
      const insights = await learnerStateReviewService.getActiveInsights(userId, path.id, { limit: 3 });
      if (insights.length > 0) {
        learnerInsights = insights;
        logger.info('[teaching-context] 注入活跃诊断洞察', {
          userId,
          pathId: path.id,
          count: insights.length,
          types: insights.map((item) => item.type),
        });
      }
    } catch (error) {
      logger.warn('[teaching-context] 诊断洞察注入失败（教学照常）', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const context = {
    userId,
    taskId: task.id,
    learningPathId: path.id,
    milestoneId: task.milestoneId,
    subject: path.subject || '综合',
    topic: task.title,
    taskTitle: task.title,
    taskDescription: task.description || '',
    taskType: (task.taskType as 'reading' | 'practice' | 'project' | 'quiz') || 'practice',
    // R15：任务真实预计分钟（subtasks.estimatedMinutes）只作开场体量投影/界面「预计学习时长」单源，
    // 不进课堂契约、不驱动到点收束（原「去时间化」口径不变）。
    taskEstimatedMinutes: typeof task.estimatedMinutes === 'number' ? task.estimatedMinutes : null,
    taskKnowledgeScope: {
      primaryConcepts,
      prerequisiteConcepts,
      supportingConcepts,
    },
    taskKcs,
    pathAnchor,
    taskKnowledgeSeeds,
    taskProfile,
    currentTaskContext: {
      description: task.description || null,
      acceptanceCriteria: task.acceptanceCriteria || null,
    },
    /* 内部判分判据（2026-12-23）：truthCard.criteria 已从学员可见的
       acceptanceCriteria 移出，改从这里下发，供简答裁判按本课判据判定。 */
    taskKcCriteria: resolveKcCriteriaForTeaching(path.aiPromptTemplate, task.id),
    // 2026-11-25 去时间化：任务分钟不再进课堂契约。它是生成期的估算，不是学习者给的
    // 硬约束；带进课堂会让模型到点收束，把一场完整争论切成两半。
    // 课堂材料本体（2026-11-18）：与 description 分离；缺失时退回旧行为（按 description 组织）
    taskMaterialPayload: resolveTaskMaterialPayloadForTeaching(path.aiPromptTemplate, task.id),
    verifiedFacts: frozenTeachingPrefix && 'verifiedFacts' in frozenTeachingPrefix && Array.isArray(frozenTeachingPrefix.verifiedFacts)
      ? frozenTeachingPrefix.verifiedFacts
      : resolveVerifiedFactsForTeaching(path.aiPromptTemplate, task.id),
    teachingStrategyGuidance: buildTeachingStrategyGuidance(taskProfile),
    cognitiveFrame,
    canStartLearning,
    learningBlockedReason: canStartLearning ? null : '学习内容还在准备中，请稍候再开始学习',
    pathProgress: {
      pathTitle: path.title || path.name || '当前学习路径',
      pathSummary: parsePathSummary(path.aiPromptTemplate),
      currentMilestoneTitle: milestone.title || milestone.goal || '当前阶段',
      currentStageNumber: Number.isFinite(Number(milestone.stageNumber)) ? Number(milestone.stageNumber) : 1,
      currentTaskOrder,
      totalTasksInMilestone: orderedTasks.length,
    },
    // 起步段标记（2026-11-22 Phase 4 缝隙修复）：契约下落库模板的 entryState 已退场（恒缺席），
    // 探索起步段改由持久化拓扑派生——pathTopology==='exploratory' 是课堂唯一的起步段信号。
    entryState: resolveEntryStateForTeaching(path.aiPromptTemplate)
      ?? (resolvePathTopologyForTeaching(path.aiPromptTemplate) === 'exploratory' ? 'exploratory' : null),
    pathTopology: resolvePathTopologyForTeaching(path.aiPromptTemplate) as TeachingScenarioContext['pathTopology'],
    schoolAnchor: resolveSchoolAnchorForTeaching(path.aiPromptTemplate) ?? { background: null, baselineEvidence: null },
    learnerPersona,
    learningState: learningState ? {
      lss: learningState.lss,
      ktl: learningState.ktl,
      lf: learningState.lf,
      lsb: learningState.lsb,
    } : null,
    learnerProjection,
    anchorMasteredLastSeenAt,
    pathContext: {
      // 路径既无标题也无名字时按「没有」传（undefined），不把 null 塞进提示词载荷
      pathTitle: (path.title || path.name) ?? undefined,
      pathSummary: parsePathSummary(path.aiPromptTemplate),
      subject: path.subject,
    },
    // 专题归属与边界 → 课堂：从路径模板解析 topicPackId（仅供按需跨包 RAG）与 title/audience/exclude（非专题路径均为 null，零额外载荷）
    topicPackId: extractTopicPackId(parsePathPromptTemplate(path.aiPromptTemplate || null)),
    topicScope: resolveTopicScopeForTeaching(path.aiPromptTemplate),
    // 资料 → 课堂：从路径模板里取回资料包并投影（含中途追加的 C 端个人资料；Turn 2+ 优先复用冻结前缀）
    materials: frozenTeachingPrefix && 'materials' in frozenTeachingPrefix
      ? (frozenTeachingPrefix.materials ?? null)
      : resolvePathMaterialsForTeaching(path.aiPromptTemplate, userId),
    // 章节 → 课堂：当前任务引用的章节原文窗口（Turn 2+ 复用冻结前缀，避免向量重召回波动击穿 KV 缓存）
    activeTaskMaterialExcerpts: frozenTeachingPrefix && 'activeTaskMaterialExcerpts' in frozenTeachingPrefix
      ? (frozenTeachingPrefix.activeTaskMaterialExcerpts ?? null)
      : await resolveActiveTaskMaterialExcerpts({
          aiPromptTemplate: path.aiPromptTemplate,
          taskId: task.id,
          userId,
          // 语义召回的查询词 = 本任务标题 + 描述（结构化引用缺失/未命中时的兜底依据）
          query: [task.title, task.description].filter(Boolean).join(' '),
        }),
    previousSession: previousSession ? {
      sessionId: previousSession.id,
      messages: previousSession.messages,
        knowledgePoints: previousSession.knowledgeState,
      } : null,
    learningSignal,
    lastLessonRecap,
    temporalGap,
    priorLearningContext,
    learnerInsights,
    // 先占位、后面由预测结果覆写（同步或并行），所以初值要带上目标类型
    learnerPrediction: null as LearnerPredictionContext | null,
    priorMisconceptions,
    taskMode: determineTaskMode(task, cognitiveFrame),
    behavioralProfile,
  };

  // 学习表现预测（P2 闭环）：幂等复用 + 超时保护；结果直接进入教学上下文
  // - 已有该任务未回写的预测记录 → 复用（重试/恢复不重复调 LLM）
  // - 无 → await LLM 预测（≤8s，超时降级 null）→ 记录校准行
  // - 失败/超时 → null，教学照常
  // 2026-11-26：预测不再挡在回合关键路径上（options.deferPrediction）——它只是语气的软提示，实测模型
  // p50 就压在 8s 天花板上（实录 7 次尝试 7 次全败，白等 56s），现在与板书设计并行，超时也抬到 15s。
  const previousLessonReport = readPreviousLessonReport(previousSession);
  const retentionHints = await loadRetrievabilityHints(userId);
  const hardEvidence = {
    contractGaps: previousLessonReport,
    checkpointEvidence: successBand.sample > 0
      ? { rate: successBand.rate, sample: successBand.sample }
      : undefined,
    retentionHints: retentionHints.length > 0 ? retentionHints : undefined,
    paceMode: (learnerSnapshot.learningControlState as { paceMode?: 'recover' | 'push' | 'steady' } | null | undefined)?.paceMode,
  };
  const predictionCall = (detachFromRequestAbort = false) => buildLearnerPrediction(userId, path.id, task.id, milestone?.id, previousSession?.id, {
    fatigueSignal: learningState ? classifyLoadWithSafety({ ktl: learningState.ktl, lf: learningState.lf }).fatigueRisk : undefined,
    // issue #194：摘要取自本次教学上下文已加载的画像快照，与 conceptLedger 等同一数据源；
    // 预测器不再自己查 learner_evidence（旧行为见 fetchLatestKnowledgeSummary 已删除）。
    knowledgeStateSummary: learnerSnapshot.knowledgeMemory.globalBackground.knowledgeStateSummary,
    taskContext: {
      title: task.title,
      knowledgeType: task.knowledgeType,
      learningObjectives: primaryConcepts,
    },
    hardEvidence,
    detachFromRequestAbort,
  });
  if (frozenTeachingPrefix && 'learnerPrediction' in frozenTeachingPrefix) {
    context.learnerPrediction = frozenTeachingPrefix.learnerPrediction ?? null;
    if (options?.deferPrediction) {
      (context as typeof context & { pendingLearnerPrediction?: Promise<void> }).pendingLearnerPrediction =
        Promise.resolve();
    }
  } else if (options?.deferPrediction) {
    // 并行模式：先把上下文交回去，预测结果由调用方在合适的时点 await（引擎与板书设计并行）。
    // 2026-12-27：脱离短命 HTTP 请求的 abortSignal（仅受自身 PREDICTION_TIMEOUT_MS 约束），
    // 防止开课/读会话请求返回后立刻把在途预测在 0–48ms 掐死导致 64% CALLER_ABORTED。
    (context as typeof context & { pendingLearnerPrediction?: Promise<void> }).pendingLearnerPrediction =
      predictionCall(true).then((prediction) => {
        context.learnerPrediction = prediction;
      });
  } else {
    context.learnerPrediction = await predictionCall(false);
  }

  return context;
}

/** 预测超时：实测模型 p50≈8–10s（7.5s 成功 1 次、8.05s 超时 7 次），8s 封顶等于 0% 成功率 */
export const PREDICTION_TIMEOUT_MS = 15000;
/** 实证可靠性的最低样本数：低于此值不给 reliability（防小样本误导） */
export const PREDICTION_RELIABILITY_MIN_SAMPLE = 5;
/**
 * 预测复用的新鲜度上限（issue #182）：任务长期不完成时 outcome 恒为 null，无时间窗则
 * 陈旧预测被无限期复用、且命中缓存后不再调预测器。超期视为陈旧，重新预测。
 */
const PREDICTION_REUSE_TTL_MS = 24 * 60 * 60 * 1000;
/** 预测失败后的短时冷却（issue #182）：预测器持续故障时避免每个回合都白等一次超时 */
const PREDICTION_FAILURE_COOLDOWN_MS = 60 * 1000;
/**
 * 超时专用冷却（2026-11-26）：预测器持续比超时线慢时，60s 的通用冷却刚好在一两个回合后就过期，
 * 于是每回合都原样再等一次。超时按 10 分钟冷却——预测只是语气的软提示，不值得每回合再赌一次。
 */
const PREDICTION_TIMEOUT_COOLDOWN_MS = 10 * 60 * 1000;
/** 失败冷却登记（进程内，`userId:taskId` → 冷却截止时刻；多实例各自维护，最坏只是多试几次） */
const predictionFailureCooldown = new Map<string, number>();
/** 进程内单飞去重（2026-12-27）：同 `userId:taskId` 在途预测共用同一次调用，杜绝并发踩踏与连环 CALLER_ABORTED */
const predictionInFlight = new Map<string, Promise<LearnerPredictionContext | null>>();

function combineAbortSignals(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  const listeners = new Map<AbortSignal, () => void>();
  const cleanup = () => {
    for (const [signal, listener] of listeners) signal.removeEventListener('abort', listener);
    listeners.clear();
  };
  const abortFrom = (signal: AbortSignal) => {
    cleanup();
    controller.abort((signal as { reason?: unknown }).reason);
  };
  for (const signal of signals) {
    if (signal.aborted) {
      abortFrom(signal);
      return controller.signal;
    }
  }
  for (const signal of signals) {
    const listener = () => abortFrom(signal);
    listeners.set(signal, listener);
    signal.addEventListener('abort', listener, { once: true });
  }
  return controller.signal;
}

/** 登记一次预测失败，短时内不再重试（清理过期项，避免 Map 无界增长）；`cooldownMs` 缺省用通用冷却 */
function markPredictionFailure(cooldownKey: string, cooldownMs: number = PREDICTION_FAILURE_COOLDOWN_MS): void {
  const now = Date.now();
  predictionFailureCooldown.set(cooldownKey, now + cooldownMs);
  if (predictionFailureCooldown.size > 1000) {
    for (const [key, until] of predictionFailureCooldown) {
      if (until <= now) predictionFailureCooldown.delete(key);
    }
  }
}

/**
 * 幂等获取/生成学习表现预测：优先复用**新鲜且未回写**的记录，否则调 LLM 并记录。
 * issue #182：①复用加时间窗（TTL）；②超时走 executor 硬超时（抛 SKILL_TIMEOUT → 计入
 * profile-learning-predict 失败率）并在超时后中止底层请求（不再任其烧 token）；③失败由 debug
 * 升级为 warn 并对该 task 短时冷却；④客户端断开信号并入，保留请求级取消的既有行为。
 */
export async function buildLearnerPrediction(
  userId: string,
  pathId: string,
  taskId: string,
  milestoneId: string | undefined,
  sessionId: string | undefined,
  opts: {
    fatigueSignal?: 'low' | 'medium' | 'high';
    taskContext: { title: string; knowledgeType?: string | null; learningObjectives?: string[] };
    /**
     * 最近一次课后知识状态摘要（issue #194）：由调用方从**画像快照**
     * （knowledgeMemory.globalBackground.knowledgeStateSummary）取，不再由本函数直查 learner_evidence。
     */
    knowledgeStateSummary?: string;
    /**
     * 2026-11-21 硬证据（全部可选、代码产出）：上一节契约缺口 / 代码裁决检查点正误 /
     * FSRS 快忘旧知 / 负荷档位。只在真正调 LLM 的分支下发；复用分支不重调 LLM，
     * 但 evidence 清单仍按当前上下文计算（描述"解读该预测可用的确定性证据面"）。
     */
    hardEvidence?: {
      contractGaps?: {
        met?: boolean;
        missingKcs?: string[];
        exitTicketPassed?: boolean | null;
      };
      checkpointEvidence?: { rate: number | null; sample: number };
      retentionHints?: Array<{ concept: string; retrievability: number }>;
      paceMode?: 'recover' | 'push' | 'steady';
    };
    /**
     * 并行延迟预热场景为 true：不绑定外层 HTTP 请求的 abortSignal，仅受本地 PREDICTION_TIMEOUT_MS 约束，
     * 避免短命请求结束时把已发出的预测在 0–48ms 内掐断。
     */
    detachFromRequestAbort?: boolean;
  },
): Promise<LearnerPredictionContext | null> {
  const cooldownKey = `${userId}:${taskId}`;
  const existingInFlight = predictionInFlight.get(cooldownKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const runPromise = runBuildLearnerPrediction(
    userId,
    pathId,
    taskId,
    milestoneId,
    sessionId,
    opts,
    cooldownKey,
  );
  predictionInFlight.set(cooldownKey, runPromise);
  void runPromise.finally(() => {
    if (predictionInFlight.get(cooldownKey) === runPromise) {
      predictionInFlight.delete(cooldownKey);
    }
  });
  return runPromise;
}

async function runBuildLearnerPrediction(
  userId: string,
  pathId: string,
  taskId: string,
  milestoneId: string | undefined,
  sessionId: string | undefined,
  opts: Parameters<typeof buildLearnerPrediction>[5],
  cooldownKey: string,
): Promise<LearnerPredictionContext | null> {
  // 超时后用于真正中止底层请求（executor 硬超时本身只是「不再等待」，不取消 handler）
  let llmController: AbortController | null = null;
  let predictionStartedAt = 0;
  try {
    // 1) 幂等复用：该任务已有未回写、且未超过新鲜度上限的预测 → 直接用（零 LLM 成本）
    const existing = await prisma.prediction_records.findFirst({
      where: {
        userId,
        taskId,
        outcome: null,
        // issue #182：时间窗约束，避免任务长期不完成时无限期复用陈旧预测
        createdAt: { gte: new Date(Date.now() - PREDICTION_REUSE_TTL_MS) },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) {
      predictionFailureCooldown.delete(cooldownKey);
      return await withReliability(userId, {
        stallRisk: existing.stallRisk,
        predictedTone: existing.predictedTone as LearnerPredictionContext['predictedTone'],
        suggestedDepth: existing.suggestedDepth as LearnerPredictionContext['suggestedDepth'],
        focusConcepts: safeParseStringArray(existing.focusConcepts),
        rationale: existing.rationale,
        // P1-13 / #181：DB 复用路径同样保真原文（此前只回枚举，第 2 回合起丢失）
        toneDetail: existing.toneDetail ?? null,
        depthDetail: existing.depthDetail ?? null,
      }, predictionEvidenceSources(opts.hardEvidence));
    }

    // 1b) 预测器近期失败过：冷却期内直接跳过，避免每个回合重复等待超时（最坏 +8s/回合）
    const coolingUntil = predictionFailureCooldown.get(cooldownKey) ?? 0;
    if (coolingUntil > Date.now()) return null;
    if (coolingUntil) predictionFailureCooldown.delete(cooldownKey);

    // 2) 无记录 → LLM 预测（读取画像快照里的最近知识状态摘要）+ 超时保护
    // issue #194：摘要来自画像（快照 globalBackground），不再绕过画像直查 learner_evidence。
    const summary = opts.knowledgeStateSummary?.trim() || undefined;
    // 硬证据键序：与 skill buildUserPayload 的声明序一致（contractGaps > checkpointEvidence >
    // retentionHints > paceMode），缺失键不占位（skill 侧同样会跳过 null/undefined）
    const he = opts.hardEvidence ?? {};
    const evidencePayload: Record<string, unknown> = {};
    if (he.contractGaps !== undefined) evidencePayload.contractGaps = he.contractGaps;
    if (he.checkpointEvidence !== undefined) evidencePayload.checkpointEvidence = he.checkpointEvidence;
    if (he.retentionHints !== undefined) evidencePayload.retentionHints = he.retentionHints;
    if (he.paceMode !== undefined) evidencePayload.paceMode = he.paceMode;
    const controller = new AbortController();
    llmController = controller;
    // issue #182 ④：同步调用合并客户端断开信号；deferPrediction 后台预热（detachFromRequestAbort=true）
    // 脱离短命请求信号，只受本地超时控制器约束，避免开课返回后把在途预测掐死。
    const parentSignal = opts.detachFromRequestAbort ? undefined : getRequestContext().abortSignal;
    const abortSignal = parentSignal
      ? combineAbortSignals([parentSignal, controller.signal])
      : controller.signal;
    predictionStartedAt = Date.now();
    const prediction = (await executeSkill(learningPredictorDefinition, process.env.PAYLOAD_STABLE_PREFIX !== '0'
      ? {
          fatigueSignal: opts.fatigueSignal || 'low',
          knowledgeStateSummary: summary || '无历史摘要',
          taskContext: opts.taskContext,
          ...evidencePayload,
        }
      : {
          knowledgeStateSummary: summary || '无历史摘要',
          fatigueSignal: opts.fatigueSignal || 'low',
          taskContext: opts.taskContext,
          ...evidencePayload,
        }, {
      // issue #182 ②：硬超时抛 SKILL_TIMEOUT（skills/executor.ts:363-381）→ 计入失败率，
      // 原 Promise.race 版本超时记为成功、从失败率里消失，监控看不见预测器故障。
      timeout: PREDICTION_TIMEOUT_MS,
      abortSignal,
    })) as LearningPredictorOutput | null;

    if (!prediction) {
      markPredictionFailure(cooldownKey);
      logger.warn('[TeachingContext] 学习表现预测无输出（非阻塞，已短时冷却重试）', { userId, taskId });
      return null;
    }

    predictionFailureCooldown.delete(cooldownKey);

    // 3) 记录校准行（await：保证 outcome 回写时能找到记录）
    // 冷启动（2026-12-09）：无摘要 + 四类硬证据全缺 + 低疲劳时，模型给的是 0.45-0.55
    // 保守基线而非判断。落 coldStart 列，统计侧据此把这类行从命中率分母剔除。
    await predictionCalibrationService.recordPrediction({
      userId,
      pathId,
      taskId,
      milestoneId: milestoneId || undefined,
      sessionId: sessionId || undefined,
      prediction,
      summaryEcho: summary?.slice(0, 300),
      coldStart: isColdStartPrediction({
        knowledgeStateSummary: summary,
        fatigueSignal: opts.fatigueSignal,
        hardEvidence: he as Record<string, unknown>,
      }),
    });

    return await withReliability(userId, prediction, predictionEvidenceSources(opts.hardEvidence));
  } catch (error) {
    const code = (error as { code?: string } | null | undefined)?.code;
    // 2026-11-26：超时的归类不稳定——executor 的硬超时先 abort 底层请求，网关把被取消的请求归一成
    // CALLER_ABORTED，于是「超时」被当成「调用方取消」：不计失败率、不进冷却，下一回合原样再等一次
    //（实录 7 回合 7 次全败，白等 56s）。只要调用时长贴着超时线，就按超时处理并进入长冷却。
    const timedOut = code === 'SKILL_TIMEOUT'
      || (predictionStartedAt > 0 && Date.now() - predictionStartedAt >= PREDICTION_TIMEOUT_MS - 150);
    if (timedOut) {
      // issue #182 ①：超时已计入失败率，这里补一刀真正中止底层 LLM 请求（否则请求继续烧 token）
      llmController?.abort();
      markPredictionFailure(cooldownKey, PREDICTION_TIMEOUT_COOLDOWN_MS);
      logger.warn('[TeachingContext] 学习表现预测超时（非阻塞，本任务 10 分钟内不再等待）', {
        userId,
        taskId,
        code: typeof code === 'string' ? code : undefined,
      });
      return null;
    }
    // 客户端断开/切页导致的中止（category=caller_abort）：非预测器故障，不计失败率也不冷却
    if (code === 'CALLER_ABORTED' || (error instanceof Error && error.name === 'AbortError')) {
      logger.debug('[TeachingContext] 学习表现预测被调用方取消（非阻塞）', { userId, taskId });
      return null;
    }
    // issue #182 ③：失败/超时不再静默（原 logger.debug 不可观测）。此处按告警记录并对该 task
    // 短时冷却，避免预测器故障时回合级重复等待。
    markPredictionFailure(cooldownKey);
    logger.warn('[TeachingContext] 学习表现预测失败（非阻塞，已短时冷却重试）', {
      userId, taskId,
      code: typeof code === 'string' ? code : undefined,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * 当前上下文可用的硬证据来源清单（代码产出，非 LLM 自报）。
 * 复用分支同样计算：它描述的是"解读这条预测时可用的确定性证据面"，
 * 供下游在 reliability 不足（新用户 outcome 样本 <5）时仍可采纳方向性判断。
 */
function predictionEvidenceSources(
  hardEvidence: Parameters<typeof buildLearnerPrediction>[5]['hardEvidence'],
): string[] {
  if (!hardEvidence) return [];
  return [
    hardEvidence.contractGaps !== undefined ? 'contract_gaps' : null,
    hardEvidence.checkpointEvidence !== undefined ? 'checkpoint_evidence' : null,
    hardEvidence.retentionHints !== undefined ? 'retention_hints' : null,
    hardEvidence.paceMode !== undefined ? 'pace_mode' : null,
  ].filter((x): x is string => !!x);
}

/**
 * 附加实证可靠性（样本 ≥ MIN 才给，防小样本误导）+ 硬证据来源清单。
 * reliability 只回答「该预测器的历史校准置信」（outcome 样本数与命中率）；
 * evidence 回答「这条预测是否建立在确定性证据上」——两者互补，后者不受冷启动限制。
 */
async function withReliability(
  userId: string,
  prediction: LearningPredictorOutput,
  evidence: string[] = [],
): Promise<LearnerPredictionContext> {
  try {
    const stats = await predictionCalibrationService.empiricalStats(userId);
    const reliable = stats.total >= PREDICTION_RELIABILITY_MIN_SAMPLE
      ? { total: stats.total, stallHitRate: stats.stallHitRate }
      : null;
    return { ...prediction, reliability: reliable, evidence };
  } catch {
    return { ...prediction, reliability: null, evidence };
  }
}

function safeParseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/**
 * 上一节课的平台确定式契约事实（lessonReport 投影，代码产出）。
 * 2026-11-21 迁至 teaching-context-recap（golden timelines 回放也要用，纯函数无需重模块导入）；
 * TeachingContextBuilder 经 `export * from './teaching-context-recap'` 保持既有导入面。
 */
export { readPreviousLessonReport } from './teaching-context-recap';

/** 求助行为三档 → 提示词可读的中文标签（2026-12-09 模型输出改枚举后使用） */
const HELP_SEEKING_LABELS: Record<string, string> = {
  executive: '执行性求助（直接要答案/要指令，想跳过思考）',
  instrumental: '工具性求助（要最小提示，愿意自己继续试）',
  avoidant: '回避性求助（转移话题/拖延，回避任务）',
};

/** 行为投影器（LLM-KT Behavioral Dynamics Projector）：近期回合级行为动态压缩 */
export async function fetchBehavioralProfile(
  userId: string,
  currentSession?: { messages?: unknown } | null,
): Promise<TeachingScenarioContext['behavioralProfile']> {
  try {
    // messages 大列已侧表化（2026-10-01 列裁剪）：直读热表大列会让本查询拖上
    // 全表 246MB 的 blob 页（实测列表基础扫描 3.5s），改走 store 权威读 + 批量。
    const recentSessions = await prisma.teaching_sessions.findMany({
      where: { userId, status: 'completed' },
      orderBy: { updatedAt: 'desc' },
      take: 3,
      // messages 保留作回退源（侧表无行的老会话）；侧表有行即权威内容。
      // 直读不再整包扫热表——列已在 2026-10-01 侧表化清理中置 NULL（仅侧表有行的会话）。
      select: { id: true, messages: true },
    });
    const messagesById = await loadTeachingMessagesForIds(recentSessions.map((s) => s.id));
    // **本节课（进行中）的消息也必须计入**（18 号报告 N9）：求助软拦截最需要生效的场景正是
    // "本节课里连续直接要答案"，而此前只统计 status='completed' 的历史会话 → 本节课计数恒为 0。
    // 顺序按时间升序（历史由旧到新 + 本节课最后），这样 `recentHelpSeeking.slice(-5)` 取的是最近 5 条。
    const orderedMessageLists: unknown[][] = [
      ...[...recentSessions]
        .reverse()
        .map((session) => messagesById.get(session.id) ?? (Array.isArray(session.messages) ? session.messages : [])),
      ...(currentSession && Array.isArray(currentSession.messages) ? [currentSession.messages] : []),
    ];
    const allAnalysis: Array<{
      understanding?: unknown;
      loadIndex?: unknown;
      engagement?: unknown;
      emotionalState?: unknown;
      helpSeekingType?: unknown;
    }> = [];
    for (const msgs of orderedMessageLists) {
      for (const msg of msgs) {
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) continue;
        const msgRecord = msg as Record<string, unknown>;
        if (msgRecord.role === 'assistant' && msgRecord.analysis) {
          const analysis = msgRecord.analysis;
          allAnalysis.push(typeof analysis === 'object' ? analysis as Record<string, unknown> : {});
        }
      }
    }
    if (allAnalysis.length === 0) return null;

    const avg = (vals: number[]) => vals.reduce((a, b) => a + b, 0) / vals.length || 0;
    const understandings = allAnalysis.map((a) => a.understanding).filter((v): v is number => Number.isFinite(v));
    const loadIndices = allAnalysis.map((a) => a.loadIndex).filter((v): v is number => Number.isFinite(v));
    const engagements = allAnalysis.map((a) => a.engagement).filter((v): v is number => Number.isFinite(v));
    const emotions = allAnalysis.map((a) => a.emotionalState).filter((v): v is string => typeof v === 'string');
    const frustratedCount = emotions.filter((e) => e === 'frustrated').length;

    const ktEmaRows = await prisma.memory_traces.findMany({
      where: { userId, ktMasteryEma: { not: null } },
      select: { ktMasteryEma: true },
    });
    const ktMasteryAvg = ktEmaRows.length > 0
      ? ktEmaRows.reduce((sum, r) => sum + (r.ktMasteryEma ?? 0), 0) / ktEmaRows.length
      : null;

    // 主导情绪
    const emotionCounts = new Map<string, number>();
    for (const e of emotions) emotionCounts.set(e, (emotionCounts.get(e) || 0) + 1);
    let dominantEmotion: string | null = null;
    let maxCount = 0;
    for (const [e, count] of emotionCounts) { if (count > maxCount) { maxCount = count; dominantEmotion = e; } }

    // 求助行为（2026-09-17 起被消费；此前 teaching-turn 每轮产出 helpSeekingType 却没人读，审计 §5.2 P2 尾巴）：
    // 只给"最近几轮的原话 + 次数"，供提示词做**软拦截**——学生反复直接要答案时，先给最小提示/反问，
    // 而不是把答案交出去（该字段的产出方注释本就写着"供后台统计与软拦截"）。
    // 2026-12-09 起模型输出为三档枚举，进提示词前映射回人话；历史自由文本原样透传。
    const helpSeeking = allAnalysis
      .map((analysis) => {
        const raw = typeof analysis?.helpSeekingType === 'string' ? analysis.helpSeekingType.trim() : '';
        return raw ? (HELP_SEEKING_LABELS[raw] ?? raw) : '';
      })
      .filter((value) => value.length > 0);

    return {
      avgUnderstanding: understandings.length > 0 ? Math.round(avg(understandings) * 100) / 100 : null,
      avgLoadIndex: loadIndices.length > 0 ? Math.round(avg(loadIndices) * 100) / 100 : null,
      avgEngagement: engagements.length > 0 ? Math.round(avg(engagements) * 100) / 100 : null,
      dominantEmotion,
      frustrationRate: emotions.length > 0 ? Math.round((frustratedCount / emotions.length) * 100) / 100 : null,
      knowledgeMasteryEma: ktMasteryAvg !== null ? Math.round(ktMasteryAvg * 100) / 100 : null,
      sampleSize: allAnalysis.length,
      ...(helpSeeking.length > 0
        ? { recentHelpSeeking: helpSeeking.slice(-5), helpSeekingCount: helpSeeking.length }
        : {}),
    };
  } catch { return null; }
}
