// 学习API
import api, { AI_REQUEST_TIMEOUT } from '../utils/api';
import type { ReplanSignalLike } from '@/utils/replanSignal';

/** #64 P-39：结构编辑请求/响应（顺序权威 = subtasks.order，后端在事务内重排） */
export type StructuralEditRequest =
  | {
      op: 'insert_task';
      milestoneId: string;
      afterTaskId?: string;
      title: string;
      description?: string;
      taskType?: string;
      estimatedMinutes?: number;
      cognitiveLoad?: 'low' | 'medium' | 'high';
      learningObjectives?: string[];
    }
  | { op: 'extend_task'; taskId: string; deltaMinutes: number }
  | { op: 'shrink_task'; taskId: string; deltaMinutes: number }
  | { op: 'delete_task'; taskId: string };

export interface StructuralEditResult {
  op: StructuralEditRequest['op'];
  pathId: string;
  milestoneId: string;
  tasks: Array<{ id: string; title: string; order: number; status: string; estimatedMinutes: number }>;
}

export type GenerationLifecycle =
  | 'core_queued'
  | 'core_processing'
  | 'core_stale'
  | 'core_failed'
  | 'stage_design_queued'
  | 'stage_design_processing'
  | 'stage_design_stale'
  | 'stage_design_failed'
  | 'ready';

export type GenerationPhase = 'core' | 'stage_design' | 'ready';
export type GenerationRunStatus = 'queued' | 'processing' | 'stale' | 'failed' | 'ready';
export type GenerationRetryType = 'core' | 'stage_design' | null;

/** 权威学习进度（只数真实任务，与生成/设计进度分离） */
export interface LearningProgressDTO {
  completedTasks: number;
  /** 已完成 + 进行中（真实进入过学习的任务数） */
  startedTasks: number;
  inProgressTasks: number;
  totalTasks: number;
  completedStages: number;
  totalStages: number;
  /** 已完成任务 / 总任务，0-100 整数 */
  percent: number;
}

/** 设计阶段进度（渐进式：已设计阶段 / 路径总阶段） */
export interface DesignProgressDTO {
  /** 仅当确实有 queued/processing 的生成 run 时为 true：前端据此决定是否轮询 */
  active: boolean;
  status: 'queued' | 'processing' | null;
  phase: GenerationPhase;
  progressive: boolean;
  completedStages: number;
  totalStages: number;
  designedStages: number;
  totalPathStages: number;
}

export interface GenerationLifecycleDTO {
  lifecycle: GenerationLifecycle;
  phase: GenerationPhase;
  status: GenerationRunStatus;
  runId: string | null;
  heartbeatAt: string | null;
  retryAllowed: boolean;
  retryType: GenerationRetryType;
  /** 设计进度（保留既有字段名） */
  completedStages: number;
  totalStages: number;
  currentStageNumber: number | null;
  errorMessage: string | null;
  /** 已就绪部分是否可立即开始学习（渐进式设计进行中仍可为 true） */
  canStartLearning: boolean;
  /** 权威学习进度：列表/详情/看板的百分比以它为准 */
  learningProgress: LearningProgressDTO;
  /** 设计阶段信号：active 仅在真实 queued/processing 时为 true */
  design: DesignProgressDTO;
}

export interface LearningGoal {
  id: string;
  userId: string;
  description: string;
  subject?: string;
  status: number;
  progress: number;
  learningPathId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LearningPathMaterial {
  materialId?: string | null;
  title?: string | null;
  sourceUrl?: string | null;
  publisher?: string | null;
  sourceTier?: string | null;
  tldr?: string | null;
  sections?: Array<{ id?: string | null; title?: string | null }>;
  keyPoints?: Array<{ text?: string | null; cite?: string | null }>;
  /** 后端按 materialId 回填的资料库锚点（原始标题）；章节数改用共享清洗口径。 */
  chapterHeadings?: string[] | null;
  /** 资料理解摘要（toc 是章节列表）；资料库记录被删时用作兜底。 */
  brief?: { toc?: Array<{ title?: string | null }> | null } | null;
}

/** 导航铃铛消费的最小路径视图（不含阶段任务正文）。 */
export interface LearningPathOverviewItem {
  id: string;
  title: string;
  status: string | null;
  generationLifecycle: GenerationLifecycleDTO;
}

export interface LearningPath {
  id: string;
  userId: string;
  name: string;
  title?: string;
  description: string;
  summary?: string;
  subject?: string;
  deadline?: string;
  deadlineText?: string;
  totalStages?: number;
  estimatedHours?: number;
  aiGenerated: boolean;
  status?: string;
  weeks: Week[];
  stages?: Stage[];
  milestones?: Stage[];
  /**
   * 该路径关联的资料（后端投影后的最小集合：用户附件在前、联网采集在后）。
   * 用于让学习者看到"这条路径长在我上传的资料上"；无资料时为 null。
   */
  materials?: LearningPathMaterial[] | null;
  createdAt: string;
  updatedAt: string;
  generationStatus?: {
    lifecycle?: GenerationLifecycle;
    phase?: GenerationPhase | 'stageDesign' | 'enrichment';
    status?: GenerationRunStatus | 'pending' | 'succeeded' | 'completed';
    runId?: string | null;
    heartbeatAt?: string | null;
    retryAllowed?: boolean;
    retryType?: GenerationRetryType | 'stageDesign' | 'enrichment';
    completedStages?: number;
    totalStages?: number;
    currentStageNumber?: number | null;
    errorMessage?: string | null;
    canStartLearning?: boolean;
    core?: 'pending' | 'processing' | 'succeeded' | 'failed';
    coreStep?: 'framing' | 'planning' | 'persist' | 'completed';
    stageDesign?: 'pending' | 'processing' | 'succeeded' | 'failed';
    enrichment?: 'pending' | 'processing' | 'succeeded' | 'failed';
    lastError?: string | null;
    sourceConversationId?: string | null;
    triggerSource?: string | null;
    updatedAt?: string | null;
    enrichmentRetryCount?: number;
    stageDesignRetryCount?: number;
    lastEnrichmentRetryAt?: string | null;
    lastStageDesignRetryAt?: string | null;
    scene?: ({ firstDeliverable?: string } & Record<string, unknown>) | null;
  } | null;
  generationLifecycle?: GenerationLifecycleDTO | null;
  /** 权威学习进度（与 generationLifecycle.learningProgress 同源） */
  learningProgress?: LearningProgressDTO | null;
  /**
   * 知识图谱生成状态（2026-12-01）：
   * degraded = 任务已生成但 KC 映射失败/为空，图谱/复习/证据密度不完整。
   */
  kcStatus?: {
    status: 'complete' | 'degraded' | 'skipped' | null;
    declared?: 'succeeded' | 'degraded' | 'skipped' | 'pending' | null;
    hasAnnotation?: boolean;
    annotatedStages?: number;
  } | null;
  sceneSummary?: {
    title?: string;
    /** 问题原文（realProblem）：标题用短目标后，卡内折叠展示的背景 */
    problemBackground?: string | null;
    firstDeliverable?: string;
    targetState?: string;
    /** 用户确认的阶段提示（与页面阶段列表重复，前端不再展示） */
    planningFocus?: string[];
    excludedScope?: string[];
    timeBudget?: string | null;
    timeHorizon?: string | null;
    milestoneCount?: number;
    taskCount?: number;
  } | null;
  cognitiveDesign?: {
    cognitiveDomain?: string | null;
    coreConcepts?: Array<{
      id: string;
      name: string;
      role?: 'hub' | 'supporting';
      description?: string;
    }>;
  } | null;
  adjustmentPolicy?: {
    allowedModes?: Array<'expand' | 'compress' | 'replan'>;
    recommendedMode?: 'expand' | 'compress' | 'replan' | null;
    triggerSource?: 'learn' | 'ai-teaching' | 'profile-learner-model-agent' | 'system' | null;
  } | null;
  adjustmentEvidence?: {
    stableConcepts?: string[];
    fragileConcepts?: string[];
    strugglingConcepts?: string[];
    prerequisiteGaps?: string[];
    pacingSignal?: 'fast' | 'slow' | 'balanced' | null;
  } | null;
  canStartLearning?: boolean;
  learningBlockedReason?: string | null;
  replanLineage?: {
    sourcePathId?: string | null;
    replanMode?: string | null;
    triggerSource?: string | null;
    reason?: string | null;
  } | null;
}

export interface Week {
  id: string;
  weekNumber: number;
  title?: string;
  description?: string;
  tasks: Task[];
}

export interface Stage {
  id: string;
  stageNumber: number;
  title?: string;
  description?: string;
  goal?: string;
  estimatedHours?: number;
  status?: string;
  subtasks: Task[];
}

export interface Task {
  id: string;
  title: string;
  description?: string;
  taskType?: string;
  status?: string;
  completionRate?: number;
  estimatedMinutes?: number;
  acceptanceCriteria?: string;
  actualMinutes?: number;
  hasTeachingWrapup?: boolean;
  latestTeachingSessionAt?: string | null;
  latestWrapupStatus?: 'complete' | 'summary-only' | null;
  displayLabel?: string | null;
  knowledgeType?: string | null;
  cognitiveLevel?: string | null;
  learningObjectives?: string[] | string | null;
  coreConcept?: string | null;
  learningPath?: {
    id: string;
    name: string;
    subject?: string;
    canStartLearning?: boolean;
    learningBlockedReason?: string | null;
    generationStatus?: LearningPath['generationStatus'];
  };
}

export interface LearningStats {
  user: {
    id: string;
    name: string;
    xp: number;
    level: number;
  };
  paths?: {
    total: number;
  };
  subtasks?: {
    total: number;
    completed: number;
    inProgress: number;
    todo: number;
  };
  tasks: {
    total: number;
    completed: number;
    inProgress: number;
    todo: number;
    completionRate: number;
  };
  time: {
    totalMinutes?: number;
    totalEstimated: number;
    totalCompleted: number;
    activeLearningDays?: number;
    avgDailyMinutes?: number;
    progress: number;
    completionRate?: string;
  };
  state?: {
    lss: number;
    ktl: number;
    lf: number;
    lsb: number;
  } | null;
  suggestion?: {
    level?: string;
    message?: string;
    action?: string;
  } | null;
}

export interface AdaptiveGuidanceCopy {
  headline: string;
  subtitle: string;
  todayActions: Array<{ title: string; desc: string; action: string; to?: string }>;
  pathHint: string;
  nextStep: string;
  paceHint: string;
  emptyStateCopy: string;
  warningCopy: string;
}

export interface LearnerStateSummary {
  global: {
    stateLevel: 'recover' | 'caution' | 'balanced' | 'strong';
    pressureLevel: 'low' | 'medium' | 'high';
    fatigueLevel: 'low' | 'medium' | 'high';
    trendLevel: 'improving' | 'stable' | 'declining';
    pacingLevel: 'slow' | 'moderate' | 'fast';
    hasWarnings: boolean;
    warningLevel: 'none' | 'info' | 'warning' | 'critical';
    primaryAction: 'continue-learning' | 'learning-state' | 'achievements' | 'create-goal' | 'path-detail';
  };
  path?: {
    pathId?: string;
    title?: string;
    progressPercent: number;
    stageTitle?: string;
    taskTitle?: string;
    hasPrerequisiteGaps: boolean;
    hasFragileConcepts: boolean;
    hasStrugglingConcepts: boolean;
    recommendedAction: 'continue-current-task' | 'review-prerequisites' | 'slow-down' | 'open-path';
  } | null;
}

export interface LearnerStateReviewDiagnosis {
  insights: Array<{ type: string; claim: string; evidenceRefs: string[]; confidence: number | null; action: string }>;
  conceptAssessments: Array<{ conceptKey: string; observed: string; masteryBand: string; rationale: string; evidenceRefs: string[] }>;
  falsifiableClaims: Array<{ claim: string; checkOn: string; expect: string }>;
  narrative: string;
}

export interface LearnerStateReview {
  schemaVersion: string;
  generatedAt?: string;
  source: 'rules' | 'model';
  diagnosis?: LearnerStateReviewDiagnosis | null;
  calibration?: { n: number; hits: number; misses: number; hitRate: number | null } | null;
}

export interface AdaptiveGuidancePayload {
  copy: AdaptiveGuidanceCopy;
  summary: LearnerStateSummary;
  /** 生成这份 copy 的页面视图（#187：两个视图各生成各的，不再跨视图借用文案） */
  view?: 'dashboard' | 'learning-state';
  review?: LearnerStateReview | null;
  debug?: {
    skillId: string;
    model: string | null;
    systemPromptVersion: number | null;
    durationMs: number;
    cached: boolean;
    generatedAt?: string | null;
    userPayload?: string;
    rawModelOutput?: string;
    normalizedOutput?: AdaptiveGuidanceCopy | null;
  } | null;
}

export interface PathReplanRequest {
  triggerSource?: 'goal-conversation' | 'profile-learner-model-agent' | 'ai-teaching' | 'admin' | 'system' | 'api';
  reason?: string;
  /**
   * `new_version` 不放行：路径版本化未启用，后端对 'new_version' 一律 409（PATH_VERSIONING_NOT_SUPPORTED）。
   * `compress` = 规模压缩重排（后端 `routes/learning.ts` 的 mode 枚举 + `REPLAN_TASK_RATIO` 按系数反推任务数），
   * 由 `replanSignal.replanModeForRecommendation` 在「加速」建议时给出。
   */
  mode?: 'overwrite' | 'compress';
  stageNumber?: number;
  /** 后续阶段重排：从该未学阶段（含）起连续重排到路径末尾；缺省 = 当前活动阶段（单阶段） */
  fromStageNumber?: number;
  evidence?: Record<string, unknown>;
  requireConfirmation?: boolean;
  /** 预览模式：只产出诊断建议（awaiting-confirmation），不执行；确认后去掉再调一次才真正调整 */
  previewOnly?: boolean;
  /** 调整前刚「一键清场」放弃的课堂 id（放行其已完成记录被覆盖，用于放弃→重排闭环） */
  clearedSessionIds?: string[];
}

export interface PathReplanResponse {
  enabled: boolean;
  status: string;
  signal?: ReplanSignalLike | null;
  request?: PathReplanRequest | null;
  policy?: Record<string, unknown> | null;
  result?: Record<string, unknown> | null;
}

/** 重排快照摘要（replan-snapshots 列表项） */
export interface ReplanSnapshotSummary {
  id: string;
  createdAt: string;
  reason: string | null;
  triggerSource: string | null;
  mode: string;
  fromStageNumber: number | null;
  stageNumbers: number[];
  taskCount: number;
}

/** 重排回退结果 */
export interface ReplanRollbackResult {
  enabled: boolean;
  status: string;
  snapshotId: string;
  snapshotCreatedAt: string;
  fromStageNumber: number | null;
  stageNumbers: number[];
  deletedTaskCount: number;
  restoredTaskCount: number;
  pathEstimatedHours: number | null;
  warnings: string[];
}

const lifecycleValues = new Set<GenerationLifecycle>([
  'core_queued',
  'core_processing',
  'core_stale',
  'core_failed',
  'stage_design_queued',
  'stage_design_processing',
  'stage_design_stale',
  'stage_design_failed',
  'ready'
]);

const asRecord = (value: unknown): Record<string, unknown> => (
  value && typeof value === 'object' ? value as Record<string, unknown> : {}
);

const asOptionalString = (value: unknown): string | null => (
  typeof value === 'string' && value.trim() ? value.trim() : null
);

const asNonNegativeInteger = (value: unknown, fallback = 0): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : fallback;
};

interface DerivedLearningStats {
  completedTasks: number;
  inProgressTasks: number;
  totalTasks: number;
  completedStages: number;
  designedStages: number;
}

/** 从路径阶段/任务推导权威学习进度（后端未给 learningProgress 时的兜底） */
const deriveLearningStats = (stages: unknown[]): DerivedLearningStats => {
  let completedTasks = 0;
  let inProgressTasks = 0;
  let totalTasks = 0;
  let completedStages = 0;
  let designedStages = 0;
  for (const stage of stages) {
    const record = asRecord(stage);
    const tasks = Array.isArray(record.subtasks) ? record.subtasks : (Array.isArray(record.tasks) ? record.tasks : []);
    if (tasks.length > 0) designedStages += 1;
    totalTasks += tasks.length;
    let stageCompleted = 0;
    for (const task of tasks) {
      const status = asRecord(task).status;
      if (status === 'completed') {
        completedTasks += 1;
        stageCompleted += 1;
      } else if (status === 'in_progress') {
        inProgressTasks += 1;
      }
    }
    if (tasks.length > 0 && stageCompleted === tasks.length) completedStages += 1;
  }
  return { completedTasks, inProgressTasks, totalTasks, completedStages, designedStages };
};

const normalizePhase = (value: unknown): GenerationPhase | null => {
  if (value === 'core') return 'core';
  if (value === 'stage_design' || value === 'stageDesign' || value === 'enrichment') {
    return 'stage_design';
  }
  if (value === 'ready') return 'ready';
  return null;
};

const normalizeRunStatus = (value: unknown): GenerationRunStatus | null => {
  if (value === 'queued' || value === 'pending') return 'queued';
  if (value === 'processing') return 'processing';
  if (value === 'stale') return 'stale';
  if (value === 'failed') return 'failed';
  if (value === 'ready' || value === 'succeeded' || value === 'completed') return 'ready';
  return null;
};

const lifecycleFromPhaseStatus = (
  phase: GenerationPhase | null,
  status: GenerationRunStatus | null
): GenerationLifecycle | null => {
  if (phase === 'ready' || status === 'ready') return 'ready';
  if (!phase || !status) return null;
  if (phase === 'core') return `core_${status}` as GenerationLifecycle;
  if (phase === 'stage_design') {
    return `stage_design_${status}` as GenerationLifecycle;
  }
  return null;
};

const getLifecycleParts = (lifecycle: GenerationLifecycle): {
  phase: GenerationPhase;
  status: GenerationRunStatus;
} => {
  if (lifecycle === 'ready') return { phase: 'ready', status: 'ready' };
  if (lifecycle.startsWith('stage_design_')) {
    return {
      phase: 'stage_design',
      status: lifecycle.replace('stage_design_', '') as GenerationRunStatus
    };
  }
  return {
    phase: 'core',
    status: lifecycle.replace('core_', '') as GenerationRunStatus
  };
};

const deriveLegacyLifecycle = (
  source: Record<string, unknown>,
  raw: Record<string, unknown>
): GenerationLifecycle => {
  const pathStatus = source.status;
  const coreStatus = normalizeRunStatus(raw.core);
  const stageDesignStatus = normalizeRunStatus(raw.stageDesign ?? raw.enrichment);

  if (pathStatus === 'generating') {
    if (coreStatus === 'failed') return 'core_failed';
    return coreStatus === 'queued' ? 'core_queued' : 'core_processing';
  }

  if (pathStatus === 'failed') return 'core_failed';

  if (stageDesignStatus === 'queued') return 'stage_design_queued';
  if (stageDesignStatus === 'processing') return 'stage_design_processing';
  if (stageDesignStatus === 'failed') return 'stage_design_failed';

  if (pathStatus === 'active' && source.canStartLearning === false) {
    return 'stage_design_processing';
  }

  if (coreStatus === 'queued') return 'core_queued';
  if (coreStatus === 'processing') return 'core_processing';
  if (coreStatus === 'failed') return 'core_failed';

  return 'ready';
};

/**
 * 将新 lifecycle DTO 与旧路径状态统一成稳定的前端模型。
 * stale 只接受后端明确状态，不再根据前端本地时间推断。
 */
export const normalizeGenerationLifecycle = (value: unknown): GenerationLifecycleDTO => {
  const source = asRecord(value);
  const nestedLifecycle = asRecord(source.generationLifecycle);
  const persistedRun = asRecord(source.generationRun);
  const legacyStatus = asRecord(source.generationStatus);
  const coreRunWaitingForStages = persistedRun.phase === 'core'
    && normalizeRunStatus(persistedRun.status) === 'ready'
    && normalizeRunStatus(legacyStatus.stageDesign ?? legacyStatus.enrichment) !== 'ready';
  const raw = Object.keys(nestedLifecycle).length > 0
    ? nestedLifecycle
    : (Object.keys(persistedRun).length > 0 && !coreRunWaitingForStages
        ? persistedRun
    : (lifecycleValues.has(source.lifecycle as GenerationLifecycle) || source.phase || source.runId
        ? source
        : legacyStatus));

  const explicitLifecycle = lifecycleValues.has(raw.lifecycle as GenerationLifecycle)
    ? raw.lifecycle as GenerationLifecycle
    : null;
  const phaseStatusLifecycle = lifecycleFromPhaseStatus(
    normalizePhase(raw.phase),
    normalizeRunStatus(raw.status)
  );
  const lifecycle = explicitLifecycle || phaseStatusLifecycle || deriveLegacyLifecycle(source, raw);
  const { phase, status } = getLifecycleParts(lifecycle);

  const stages = Array.isArray(source.milestones)
    ? source.milestones
    : (Array.isArray(source.stages) ? source.stages : (Array.isArray(source.weeks) ? source.weeks : []));
  const totalStages = asNonNegativeInteger(
    raw.totalStages ?? raw.totalItems ?? source.totalStages ?? source.totalMilestones ?? source.totalWeeks,
    stages.length
  );
  const learningStats = deriveLearningStats(stages);
  const completedStagesFallback = lifecycle === 'ready'
    ? totalStages
    : (learningStats.designedStages || stages.length);
  const completedStages = Math.min(
    totalStages || Number.MAX_SAFE_INTEGER,
    asNonNegativeInteger(raw.completedStages ?? raw.completedItems, completedStagesFallback)
  );
  const explicitCanStart = typeof raw.canStartLearning === 'boolean'
    ? raw.canStartLearning
    : (typeof source.canStartLearning === 'boolean' ? source.canStartLearning : null);
  const canStartLearning = explicitCanStart ?? lifecycle === 'ready';

  // 权威学习进度：后端已给 learningProgress 就用它；旧数据从任务状态确定性推导。
  const learningSource = asRecord(
    source.learningProgress ?? nestedLifecycle.learningProgress ?? raw.learningProgress
  );
  const learningTotalTasks = asNonNegativeInteger(learningSource.totalTasks, learningStats.totalTasks);
  const learningCompletedTasks = Math.min(
    learningTotalTasks || Number.MAX_SAFE_INTEGER,
    asNonNegativeInteger(learningSource.completedTasks, learningStats.completedTasks)
  );
  const learningInProgressTasks = Math.min(
    Math.max(0, learningTotalTasks - learningCompletedTasks),
    asNonNegativeInteger(learningSource.inProgressTasks, learningStats.inProgressTasks)
  );
  const learningPercentRaw = Number(learningSource.percent);
  const learningPercent = Number.isFinite(learningPercentRaw)
    ? Math.max(0, Math.min(100, Math.round(learningPercentRaw)))
    : (learningTotalTasks > 0 ? Math.round((learningCompletedTasks / learningTotalTasks) * 100) : 0);
  const learningProgress: LearningProgressDTO = {
    completedTasks: learningCompletedTasks,
    startedTasks: Math.min(
      learningTotalTasks || Number.MAX_SAFE_INTEGER,
      asNonNegativeInteger(
        learningSource.startedTasks,
        learningStats.completedTasks + learningStats.inProgressTasks
      )
    ),
    inProgressTasks: learningInProgressTasks,
    totalTasks: learningTotalTasks,
    completedStages: asNonNegativeInteger(learningSource.completedStages, learningStats.completedStages),
    totalStages: asNonNegativeInteger(learningSource.totalStages, stages.length),
    percent: learningPercent,
  };

  // 设计进度：active 只在真实 queued/processing 时为 true（stale/failed/ready 都停轮询）。
  const designSource = asRecord(source.design ?? raw.design);
  const designStatus = normalizeRunStatus(designSource.status) ?? status;
  const designActive = typeof designSource.active === 'boolean'
    ? designSource.active
    : ((phase === 'core' || phase === 'stage_design')
      && (designStatus === 'queued' || designStatus === 'processing'));
  const designProgressive = designSource.progressive === true
    || raw.progressive === true
    || source.progressive === true;
  const designTotalStages = asNonNegativeInteger(designSource.totalStages, totalStages);
  const designCompletedStages = Math.min(
    designTotalStages || Number.MAX_SAFE_INTEGER,
    asNonNegativeInteger(designSource.completedStages, completedStages)
  );
  const design: DesignProgressDTO = {
    active: designActive,
    status: designActive && (designStatus === 'queued' || designStatus === 'processing')
      ? designStatus
      : null,
    phase,
    progressive: designProgressive,
    completedStages: designCompletedStages,
    totalStages: designTotalStages,
    designedStages: asNonNegativeInteger(designSource.designedStages, learningStats.designedStages),
    totalPathStages: asNonNegativeInteger(
      designSource.totalPathStages,
      asNonNegativeInteger(source.totalStages ?? source.totalMilestones, stages.length)
    ),
  };

  const retryTypeValue = normalizePhase(raw.retryType);
  const defaultRetryType = status === 'failed' || status === 'stale'
    ? (phase === 'stage_design' ? 'stage_design' : 'core')
    : null;
  const retryType = retryTypeValue === 'ready' ? null : (retryTypeValue || defaultRetryType);

  return {
    lifecycle,
    phase,
    status,
    runId: asOptionalString(raw.runId),
    heartbeatAt: asOptionalString(raw.heartbeatAt ?? raw.updatedAt),
    retryAllowed: typeof raw.retryAllowed === 'boolean'
      ? raw.retryAllowed
      : (status === 'failed' || status === 'stale'),
    retryType,
    completedStages: totalStages > 0 ? Math.min(completedStages, totalStages) : completedStages,
    totalStages,
    currentStageNumber: asNonNegativeInteger(raw.currentStageNumber, 0) || null,
    errorMessage: asOptionalString(raw.errorMessage ?? raw.lastError)
      || ((status === 'failed' || status === 'stale')
        ? asOptionalString(source.learningBlockedReason)
        : null),
    canStartLearning,
    learningProgress,
    design,
  };
};

export const mergeGenerationLifecycle = (
  path: LearningPath,
  lifecycleValue: unknown
): LearningPath => {
  const generationLifecycle = normalizeGenerationLifecycle(lifecycleValue);
  // stage_design 阶段失败也应映射为 failed（此前只处理 core，导致 stage_design 失败
  // 时 path.status 仍为 active，Dashboard 等消费方把失败路径当「进行中」）
  const nextStatus = generationLifecycle.phase === 'core'
    ? (generationLifecycle.status === 'failed' ? 'failed' : 'generating')
    : (generationLifecycle.canStartLearning
      // 渐进式：后续阶段设计失败/进行中，只要已有可学阶段，路径仍是可学的 active，
      // 不能把整条路径标成 failed —— 那会把已就绪的学习进度一起藏掉。
      ? (path.status === 'completed' ? 'completed' : 'active')
      : (generationLifecycle.status === 'failed' || generationLifecycle.status === 'stale'
        ? 'failed'
        : (path.status === 'completed' ? 'completed' : 'active')));

  return {
    ...path,
    status: nextStatus,
    canStartLearning: generationLifecycle.canStartLearning,
    learningBlockedReason: generationLifecycle.canStartLearning
      ? null
      : (generationLifecycle.errorMessage
        || (generationLifecycle.lifecycle === 'ready' ? null : path.learningBlockedReason)),
    generationLifecycle
  };
};

export const learningAPI = {
  // 创建学习目标
  async createGoal(data: { description: string; subject?: string }): Promise<LearningGoal> {
    const response = await api.post('/learning/goals', data);
    return response.data;
  },

  // 获取学习目标列表
  async getGoals(): Promise<LearningGoal[]> {
    const response = await api.get('/learning/goals');
    return response.data;
  },

  // 生成学习路径
  async generatePath(data: {
    description: string;
    subject?: string;
    userProfile?: {
      skillLevel?: string;
      learningStyle?: string;
      timePerDay?: string;
    };
  }): Promise<{ learningPath: LearningPath; weeks: Week[]; totalTasks: number }> {
    const response = await api.post('/learning/paths/generate', data, { timeout: AI_REQUEST_TIMEOUT });
    return response.data;
  },

  // 获取学习路径列表
  async getPaths(): Promise<LearningPath[]> {
    const response = await api.get('/learning/paths');
    return (response.data || []).map((path: LearningPath) => ({
      ...path,
      generationLifecycle: normalizeGenerationLifecycle(path)
    }));
  },

  /** 导航铃铛的轻量概览：只含 id/title/status + 生成 lifecycle（不含阶段任务正文）。
   *  铃铛每页挂载并轮询，不能复用 /learning/paths 的 290KB 全量响应。 */
  async getPathsOverview(): Promise<LearningPathOverviewItem[]> {
    const response = await api.get('/learning/paths/overview');
    return (response.data || []).map((path: Record<string, any>) => ({
      id: String(path.id),
      title: String(path.title || ''),
      status: path.status ?? null,
      generationLifecycle: normalizeGenerationLifecycle(path)
    }));
  },

  // 获取学习路径详情
  async getPathDetail(id: string): Promise<LearningPath> {
    const response = await api.get(`/learning/paths/${id}`);
    return {
      ...response.data,
      generationLifecycle: normalizeGenerationLifecycle(response.data)
    };
  },

  /** KC 图谱补全（2026-12-01）：后台重跑 path-kc-mapping，202 立即返回；结果看详情 kcStatus。 */
  async retryPathKc(id: string): Promise<void> {
    await api.post(`/learning/paths/${id}/kc-retry`);
  },

  async getPathGenerationStatus(id: string): Promise<GenerationLifecycleDTO> {
    const response = await api.get(`/learning/paths/${id}/generation-status`);
    return normalizeGenerationLifecycle(response?.data ?? response);
  },

  async requestPathReplan(pathId: string, data: PathReplanRequest): Promise<PathReplanResponse> {
    const response = await api.post(`/learning/paths/${pathId}/replan`, data, { timeout: AI_REQUEST_TIMEOUT });
    return response.data;
  },

  /** #64 P-39：手动结构编辑（插任务 / 延长 / 缩短 / 删除未开始任务）。 */
  async applyStructuralEdit(pathId: string, data: StructuralEditRequest): Promise<StructuralEditResult> {
    const response = await api.post(`/learning/paths/${pathId}/structural-edit`, data);
    // user 客户端成功解包为 response.data = 后端 { success, data }，业务数据在 payload.data。
    // 这里以前多取了一层 data，返回 undefined：插任务看似成功但拿不到结果（2026-12-14 E2E）。
    return response?.data as StructuralEditResult;
  },

  // 重排快照列表与回退（R8 选项 B：调整前安排自动留存，可一键回退）
  async listPathReplanSnapshots(pathId: string): Promise<ReplanSnapshotSummary[]> {
    const response = await api.get(`/learning/paths/${pathId}/replan-snapshots`);
    const list = response?.data;
    return (Array.isArray(list) ? list : []) as ReplanSnapshotSummary[];
  },

  async rollbackPathReplan(pathId: string, snapshotId?: string | null): Promise<ReplanRollbackResult> {
    const response = await api.post(`/learning/paths/${pathId}/replan-rollback`, snapshotId ? { snapshotId } : {});
    return response?.data as ReplanRollbackResult;
  },

  // 重新生成学习路径（支持用户侧补充说明 adjustments）
  // mode: 'rebuild-all' = 整条重建（显式声明覆盖当前规划，有学习进度时后端放行）
  // fromStageNumber: 从该未学阶段起重排剩余阶段（保留已学内容）
  // clearedSessionIds: 本次调整前刚「一键清场」放弃的课堂 id（放行其已完成记录被覆盖）
  async regeneratePath(
    pathId: string,
    adjustments?: string,
    options?: { mode?: 'rebuild-all'; fromStageNumber?: number; clearedSessionIds?: string[] }
  ): Promise<{ message?: string; data?: any }> {
    const response = await api.post(
      `/learning/paths/${pathId}/regenerate`,
      adjustments || options
        ? {
            adjustments: adjustments ?? undefined,
            ...(options?.mode ? { mode: options.mode } : {}),
            ...(options?.fromStageNumber ? { fromStageNumber: options.fromStageNumber } : {}),
            ...(options?.clearedSessionIds?.length ? { clearedSessionIds: options.clearedSessionIds } : {}),
          }
        : undefined,
      { timeout: AI_REQUEST_TIMEOUT }
    );
    return response.data;
  },

  async retryPathEnrichment(pathId: string): Promise<{ message?: string }> {
    const response = await api.post(`/learning/paths/${pathId}/retry-stage-design`, undefined, { timeout: AI_REQUEST_TIMEOUT });
    return response.data;
  },

  /** 一键清场：把路径调整范围内未结束课堂按放弃收尾；返回 cleared/failed/remaining */
  async abandonOpenSessions(
    pathId: string,
    options?: { fromStageNumber?: number; stageNumber?: number; sessionIds?: string[] }
  ): Promise<{ success: boolean; data?: any; message?: string; error?: any }> {
    const response = await api.post(
      `/learning/paths/${pathId}/abandon-open-sessions`,
      options || {},
      { timeout: AI_REQUEST_TIMEOUT }
    );
    return response.data;
  },

  async retryPathGeneration(pathId: string): Promise<{ message?: string }> {
    const response = await api.patch(`/learning/paths/${pathId}/retry`, undefined, { timeout: AI_REQUEST_TIMEOUT });
    return response.data;
  },

  // 完成任务
  async completeTask(taskId: string, data: {
    actualMinutes?: number;
    subjectiveDifficulty?: number;
    notes?: string;
  }): Promise<Task> {
    const response = await api.post(`/learning/tasks/${taskId}/complete`, data);
    return response.data;
  },

  // 获取学习统计
  async getStats(): Promise<LearningStats> {
    const response = await api.get('/learning/stats');
    return response.data;
  },

  // 获取当前学习状态
  async getCurrentState() {
    const response = await api.get('/state/current');
    return (response as { data?: unknown } | null)?.data ?? null;
  },

  async getAdaptiveGuidance(): Promise<AdaptiveGuidancePayload | null> {
    const response = await api.get('/adaptive-guidance/copy');
    return response.data || null;
  },

  /** 学习者自己的知识点图（画布用）：节点 = 自己的概念（带掌握度），边 = 前置/属于 */
  async getConceptGraph(params?: { pathId?: string }) {
    const response = await api.get('/learning/concept-graph', { params });
    return (response as { data?: unknown } | null)?.data ?? null;
  }
};
