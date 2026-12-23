/**
 * 虚拟学习者域共享 DTO（类型层，运行时零依赖）。
 *
 * 与 frontend/src/api/admin/virtualLearners.ts 的消费字段同构；后端真源：
 * - backend/src/modules/virtual-lab/routes/*.ts
 * - backend/src/routes/admin/session-audits*.ts
 *
 * 本文件只描述前端真正发送/读取的字段；后端响应可能携带更多内部字段，不在契约内。
 * 纯前端视图状态（如抽屉开关、表单本地状态）不进入本契约。
 */

/* ---------- 通用枚举 ---------- */

/** 模拟摩擦预算（会话启动 / 模拟配置共用） */
export type SimulationFrictionBudget = 'none' | 'low' | 'normal' | 'high' | 'stress_test';

/** 启动会话时的自动驾驶选项 */
export type StartVirtualSessionAutopilot = 'off' | 'final';

/** 投影令牌作用域 */
export type ProjectionTokenScope = 'dashboard' | 'full';

/** 学习者卡文档格式 */
export type VirtualLearnerCardFormat = 'yaml' | 'json';

/** 卡库清理范围 */
export type VirtualLearnerCardsCleanupScope = 'all' | 'synthetic' | 'custom' | 'stale_bundled';

/** 全自动模式目标：阶段级 / 全局级 */
export type AutopilotTarget = 'stage' | 'final';

/** 模拟实验臂标签 */
export type SimulationExperimentArm = 'A' | 'B';

/** 建议处置采样 */
export type SimulationAdvisoryResponse = 'keep' | 'later' | 'preview';

/* ---------- 档案 / 生成 ---------- */

export interface GeneratePersonaRequest {
  preferredLevels?: string[];
  candidatePersonas?: string[];
  existingPersonaSeed?: Record<string, unknown>;
  /** 样本类型：'student' 生成传统学生样本（课纲/考试节点/学期节奏/家长同伴环境） */
  sampleType?: string;
}

export interface VirtualLearnerListQuery {
  page?: number;
  limit?: number;
}

export interface CreateProjectionTokenRequest {
  storyId?: string;
  virtualSessionId?: string;
  scope?: ProjectionTokenScope;
}

export interface DraftVirtualLearnerStoriesRequest {
  /** 样本类型：'student' 生成传统学生故事 */
  sampleType?: string;
  /** 生成方向（可选）：具体学科 / 考试节点 / 情境，后端转成 scenario-designer 约束 */
  direction?: string;
}

export interface StartVirtualLearnerStoryGenerationRequest {
  sampleType?: string;
  direction?: string;
}

export interface VirtualLearnerProblemKnowledge {
  domainFamiliarity?: 'low' | 'medium' | 'high';
  knownConcepts?: string[];
  struggleConcepts?: string[];
  hiddenGaps?: string[];
  selfAssessment?: string;
}

export interface VirtualLearnerStoryBudget {
  maxRetriesPerStep?: number;
  maxRetriesTotal?: number;
}

export interface UpdateVirtualLearnerStoryRequest {
  title?: string;
  storyOutline?: string;
  storyTriggerEvent?: string;
  visibleOpening?: string;
  pressurePoints?: string[];
  problemKnowledge?: VirtualLearnerProblemKnowledge;
  /** 故事级预算覆盖（可选，缺省继承角色级） */
  budget?: VirtualLearnerStoryBudget;
}

export interface VirtualLabDateSimulationSettings {
  enabled?: boolean;
  timezone?: string;
  defaultPaceDaysPerAdvance?: number;
  maxSimulatedDays?: number;
  pauseOnIntervention?: boolean;
  autoAdvanceEnabled?: boolean;
}

export interface UpdateVirtualLabSettingsRequest {
  virtualLearnerRpmLimit?: number;
  autopilotConcurrencyLimit?: number;
  dateSimulation?: VirtualLabDateSimulationSettings;
}

export interface VirtualLearnerProfileInput {
  age?: number;
  occupation?: string;
  education?: string;
  background?: string;
  corePersonality?: string;
  emotionalBaseline?: string;
  helpSeekingPattern?: string;
  adversarialPattern?: string;
  metacognitiveProfile?: string;
  cognitiveLoadTolerance?: string;
  memoryRepairPattern?: string;
}

export interface VirtualLearnerPersonalityTraits {
  verbosity?: string;
  enthusiasm?: string;
  confusionStyle?: string;
  patience?: string;
  questionStyle?: string;
  emotionalRange?: string;
}

export interface CreateVirtualLearnerRequest {
  name: string;
  learningGoal?: string;
  knowledgeLevel?: string;
  profile?: VirtualLearnerProfileInput;
  simulationTemperature?: number;
  personalityTraits?: VirtualLearnerPersonalityTraits;
  notes?: string;
}

/* ---------- 会话控制 ---------- */

export interface StartVirtualSessionRequest {
  storyId?: string;
  storyIndex?: number;
  frictionBudget?: SimulationFrictionBudget;
  autopilot?: StartVirtualSessionAutopilot;
}

export interface VirtualSessionAutoRequest {
  maxRounds?: number;
}

export interface VirtualSessionDayTimelineQuery {
  from?: number;
  to?: number;
  baseDate?: string;
}

export interface StartVirtualLearningRequest {
  taskId?: string;
}

export interface VirtualSessionAutoLearningRequest {
  maxMilestones?: number;
  maxTurns?: number;
}

export interface AutopilotStartRequest {
  target?: AutopilotTarget;
  maxTurns?: number;
}

export interface SimulationClockConfig {
  baseDate?: string;
  enabled?: boolean;
  autoAdvance?: boolean;
}

export interface UpdateSessionSimulationConfigRequest {
  frictionBudget?: SimulationFrictionBudget;
  model?: string | null;
  simulationClock?: SimulationClockConfig;
  /** #85 双臂标签；null 清除 */
  experimentArm?: SimulationExperimentArm | null;
  /** 延伸学探针（#124）；null 清除 */
  extensionProbe?: boolean | null;
  /** 建议处置采样；null 清除 */
  advisoryResponse?: SimulationAdvisoryResponse | null;
}

export interface ResetVirtualSessionClockRequest {
  baseDate?: string;
}

export interface AdvanceVirtualSessionDayRequest {
  days?: number;
  runTasks?: boolean;
}

/**
 * A1 批量终止：非终态会话统一标记 abandoned（dryRun 默认 true 只报告）。
 * sessionIds 与 profileIds 至少其一（profileIds = 该虚拟人全部非终态会话）。
 */
export interface TerminateVirtualSessionsRequest {
  sessionIds?: string[];
  profileIds?: string[];
  dryRun?: boolean;
}

/** P0-2/A2 僵尸会话回收：dryRun 默认 true（干跑确认清单） */
export interface ReclaimStaleVirtualSessionsRequest {
  dryRun?: boolean;
  profileIds?: string[];
}

/** A3 批量删除虚拟学习者（服务端 body 包装为 `{ profileIds }`） */
export interface BatchDeleteVirtualLearnersRequest {
  profileIds: string[];
}

/** 按创建时间清理候选清单查询 */
export interface VirtualLearnerCleanupCandidatesQuery {
  keepDays: number;
}

/* ---------- 学习者卡库 / 卡墙 ---------- */

export interface VirtualLearnerCardsValidateRequest {
  content: string;
  format?: VirtualLearnerCardFormat;
}

export interface VirtualLearnerCardsImportRequest {
  content: string;
  format?: VirtualLearnerCardFormat;
  enrich?: boolean;
  update?: boolean;
}

export interface VirtualLearnerCardsLibraryLoadOptions {
  update?: boolean;
}

export interface VirtualLearnerCardsCleanupRequest {
  scope: VirtualLearnerCardsCleanupScope;
}

export interface VirtualLearnerCardsBatchDeleteRequest {
  profileIds: string[];
}

export interface VirtualLearnerCardsCloneItem {
  profileId: string;
  storyIds?: string[];
}

export interface VirtualLearnerCardsCloneRequest {
  items: VirtualLearnerCardsCloneItem[];
  note?: string;
}

/* ---------- 会话评审（裁判） ---------- */

export interface SessionAuditsListQuery {
  limit?: number;
}
