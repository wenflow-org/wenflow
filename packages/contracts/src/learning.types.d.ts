/**
 * 学习域共享 DTO（类型层，运行时零依赖）。
 *
 * 与 frontend/src/api/learning.ts 的消费字段同构；后端真源：
 * - backend/src/routes/learning.ts、learning.helpers.ts、learning.path-mutations.routes.ts
 * - backend/src/services/learning/queries/path-views.queries.ts（`learningProgress` / lifecycle）
 *
 * 本文件只描述前端真正读取的字段；后端响应可能携带更多内部字段，不在契约内。
 */

/* ---------- 结构编辑（#64 P-39） ---------- */

/** 结构编辑请求/响应（顺序权威 = subtasks.order，后端在事务内重排）。 */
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

/* ---------- 生成生命周期 ---------- */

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

/** 权威学习进度（只数真实任务，与生成/设计进度分离）。 */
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

/** 设计阶段进度（渐进式：已设计阶段 / 路径总阶段）。 */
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

/* ---------- 目标 / 路径 / 任务 ---------- */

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
  /** 任务分钟汇总的原始预计投入（estimatedHours 为归一化展示值） */
  estimatedHoursRaw?: number | null;
  /** 难度标签（后端透传 learning_paths.difficulty） */
  difficulty?: string;
  /** 里程碑总数 / 已完成数（后端列表/详情投影） */
  totalMilestones?: number;
  completedMilestones?: number;
  /** 列表卡片任务口径摘要（后端投影） */
  taskSummary?: { total: number; completed: number; progress: number };
  /** 生成 run 的轻量子集（stripPathGenerationInternals 保留） */
  generationRun?: Record<string, unknown> | null;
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

/**
 * 路径详情视图（GET /learning/paths/:pathId）。
 *
 * 在列表 DTO 基础上多出详情页专属字段；详情端点按阶段数组返回，`weeks` 不一定存在，
 * 因此在此放宽为可选（列表 DTO 的 `weeks` 必填语义保持不变）。
 */
export interface LearningPathDetail extends Omit<LearningPath, 'weeks'> {
  weeks?: Week[];
  /** 路径拓扑（builder 等；旧路径缺省时不展示） */
  pathTopology?: unknown;
  /** 交付物是否取末阶段（策略随拓扑下发，前端不再自判） */
  deliverableFromLastStage?: boolean;
  /** 终局交付物（路径页常驻卡片锚点） */
  firstDeliverable?: string | null;
  /** 生成过程详情（来源会话 / 阶段轨迹；内部模板字段已剥离） */
  processDetail?: Record<string, unknown> | null;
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

/* ---------- 统计 / 自适应引导 ---------- */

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

/* ---------- 路径重排 ---------- */

/** 重排建议信号（与 frontend/src/utils/replanSignal.ts 的 `ReplanSignalLike` 同构）。 */
export interface ReplanSignalDTO {
  shouldSuggest?: boolean;
  priority?: 'none' | 'low' | 'medium' | 'high';
  recommendation?: 'keep' | 'reinforce' | 'slow_down' | 'resequence' | 'accelerate';
  scope?: 'none' | 'next_milestone' | 'downstream_path';
  rationale?: string;
  reasonCodes?: string[];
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
  signal?: ReplanSignalDTO | null;
  request?: PathReplanRequest | null;
  policy?: Record<string, unknown> | null;
  result?: Record<string, unknown> | null;
}

/** 重排快照摘要（replan-snapshots 列表项）。 */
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

/* ---------- 请求 / 动作响应 ---------- */

/** 创建学习目标请求（POST /learning/goals）。 */
export interface CreateLearningGoalRequest {
  description: string;
  subject?: string;
}

/** 生成路径请求中的学习者画像（最小可选字段集）。 */
export interface LearningPathGenerationProfile {
  skillLevel?: string;
  learningStyle?: string;
  timePerDay?: string;
}

/** 生成学习路径请求（POST /learning/paths/generate）。 */
export interface GenerateLearningPathRequest {
  description: string;
  subject?: string;
  userProfile?: LearningPathGenerationProfile;
}

/** 生成学习路径响应。 */
export interface GenerateLearningPathResponse {
  learningPath: LearningPath;
  weeks: Week[];
  totalTasks: number;
}

/** 重新生成路径选项（POST /learning/paths/:pathId/regenerate）。 */
export interface RegenerateLearningPathOptions {
  mode?: 'rebuild-all';
  fromStageNumber?: number;
  clearedSessionIds?: string[];
}

/** 重新生成路径响应（业务数据形态由后端决定，保持 open）。 */
export interface RegenerateLearningPathResponse {
  message?: string;
  data?: unknown;
}

/** 路径动作的轻量消息响应（重试阶段设计 / 重试生成）。 */
export interface LearningActionResponse {
  message?: string;
}

/** 一键清场请求参数（POST /learning/paths/:pathId/abandon-open-sessions）。 */
export interface AbandonOpenSessionsOptions {
  fromStageNumber?: number;
  stageNumber?: number;
  sessionIds?: string[];
}

/** 一键清场响应（cleared/failed/remaining 等明细在 open 的 data 内）。 */
export interface AbandonOpenSessionsResponse {
  success: boolean;
  data?: unknown;
  message?: string;
  error?: unknown;
}

/** 完成任务请求（POST /learning/tasks/:taskId/complete）。 */
export interface CompleteTaskRequest {
  actualMinutes?: number;
  subjectiveDifficulty?: number;
  notes?: string;
}

/** 重排回退结果。 */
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
