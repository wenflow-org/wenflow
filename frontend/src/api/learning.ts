// 学习API
import api, { AI_REQUEST_TIMEOUT } from '../utils/api';
// 共享 DTO 单源在 @wenflow/contracts；本模块只保留运行时归一化与请求封装。
import type {
  AbandonOpenSessionsOptions, AbandonOpenSessionsResponse, AdaptiveGuidancePayload, CompleteTaskRequest,
  CreateLearningGoalRequest, DesignProgressDTO, GenerateLearningPathRequest, GenerateLearningPathResponse,
  GenerationLifecycle, GenerationLifecycleDTO, GenerationPhase, GenerationRunStatus, LearningActionResponse,
  LearningGoal, LearningPath, LearningPathOverviewItem, LearningProgressDTO, LearningStats, PathReplanRequest,
  PathReplanResponse, RegenerateLearningPathOptions, RegenerateLearningPathResponse, ReplanRollbackResult,
  ReplanSnapshotSummary, StructuralEditRequest, StructuralEditResult, Task,
} from '@wenflow/contracts';

export type {
  AbandonOpenSessionsOptions, AbandonOpenSessionsResponse, AdaptiveGuidanceCopy, AdaptiveGuidancePayload,
  CompleteTaskRequest, CreateLearningGoalRequest, DesignProgressDTO, GenerateLearningPathRequest,
  GenerateLearningPathResponse, GenerationLifecycle, GenerationLifecycleDTO, GenerationPhase, GenerationRetryType,
  GenerationRunStatus, LearnerStateReview, LearnerStateReviewDiagnosis, LearnerStateSummary, LearningActionResponse,
  LearningGoal, LearningPath, LearningPathGenerationProfile, LearningPathMaterial, LearningPathOverviewItem,
  LearningProgressDTO, LearningStats, PathReplanRequest, PathReplanResponse, RegenerateLearningPathOptions,
  RegenerateLearningPathResponse, ReplanRollbackResult, ReplanSignalDTO, ReplanSnapshotSummary, Stage,
  StructuralEditRequest, StructuralEditResult, Task, Week,
} from '@wenflow/contracts';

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
  async createGoal(data: CreateLearningGoalRequest): Promise<LearningGoal> {
    const response = await api.post('/learning/goals', data);
    return response.data;
  },

  // 获取学习目标列表
  async getGoals(): Promise<LearningGoal[]> {
    const response = await api.get('/learning/goals');
    return response.data;
  },

  // 生成学习路径
  async generatePath(data: GenerateLearningPathRequest): Promise<GenerateLearningPathResponse> {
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
    return (response.data || []).map((path: Record<string, unknown>) => ({
      id: String(path.id),
      title: String(path.title || ''),
      status: typeof path.status === 'string' ? path.status : null,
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
    options?: RegenerateLearningPathOptions
  ): Promise<RegenerateLearningPathResponse> {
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

  async retryPathEnrichment(pathId: string): Promise<LearningActionResponse> {
    const response = await api.post(`/learning/paths/${pathId}/retry-stage-design`, undefined, { timeout: AI_REQUEST_TIMEOUT });
    return response.data;
  },

  /** 一键清场：把路径调整范围内未结束课堂按放弃收尾；返回 cleared/failed/remaining */
  async abandonOpenSessions(
    pathId: string,
    options?: AbandonOpenSessionsOptions
  ): Promise<AbandonOpenSessionsResponse> {
    const response = await api.post(
      `/learning/paths/${pathId}/abandon-open-sessions`,
      options || {},
      { timeout: AI_REQUEST_TIMEOUT }
    );
    return response.data;
  },

  async retryPathGeneration(pathId: string): Promise<LearningActionResponse> {
    const response = await api.patch(`/learning/paths/${pathId}/retry`, undefined, { timeout: AI_REQUEST_TIMEOUT });
    return response.data;
  },

  // 完成任务
  async completeTask(taskId: string, data: CompleteTaskRequest): Promise<Task> {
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
