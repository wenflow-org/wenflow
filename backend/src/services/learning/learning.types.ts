// 学习服务 - 模块级类型声明（自 learning.service.ts 抽离，行为保持不变）
import type { PathGenerationPhase } from './path-generation-status';
import type { GoalPathVisibleSummary } from './goal-path-visible-summary';
import type { ClarificationContract } from './goal-clarification-contract';
import type { LearnerReplanProjection } from '../../agents/profile-learner-model-agent/types';
import { NEW_PATH_TASK_TYPES } from './learning.constants';

/** goal 层确认的方案轮廓快照（兼容历史 snake_case 字段）。 */
export interface PathConfirmedProposalSnapshot {
  [key: string]: unknown;
  learningDirection?: string | null;
  firstDeliverable?: string | null;
  keyStages?: string[];
  outOfScope?: string[];
  scopeSize?: string | null;
  learning_direction?: string | null;
  first_deliverable?: string | null;
  key_stages?: string[];
  out_of_scope?: string[];
  scope_size?: string | null;
  scopeSizeRaw?: string | null;
}

export interface CreateGoalData {
  userId: string;
  description: string;
  subject?: string;
}

export interface GeneratePathData {
  source?: 'goal' | 'learn' | 'replan' | 'api';
  mode?: 'generate' | 'expand' | 'compress' | 'replan';
  userId: string;
  description: string;
  subject?: string;
  deadline?: Date;
  deadlineText?: string;
  sourceConversationId?: string;
  existingPathId?: string;
  generationRunId?: string;
  createdPlaceholder?: boolean;
  userProfile?: {
    skillLevel?: string;
    currentSkillLevel?: string;
    timePerDay?: string;
    learningGoal?: string;
    problemContext?: unknown;
    priorKnowledge?: unknown[];
    daysPerWeek?: number;
    totalWeeks?: number;
    structuredData?: unknown;
    confirmedProposal?: PathConfirmedProposalSnapshot | null;
    conversationHistory?: Array<{ role: string; content: string }>;
    normalizedInput?: PathSceneFramingNormalizedInput | null;
    goalFinalPayload?: GoalToPathHandoffSnapshot;
    pathSceneFraming?: PathSceneFraming;
    pathSceneFramingInput?: PathSceneFramingNormalizedInput | null;
    pathSceneFramingRaw?: string | null;
    replan?: {
      mode?: 'new_version' | 'overwrite';
      triggerSource?: string;
      sourcePathId?: string;
      learnerReplanProjection?: LearnerReplanProjection;
      freezeCompletedTaskIds?: string[];
      /** 显式整条重建（用户主动选择「重新来一遍」）：放行 replace-path 的已完成任务保护 */
      forceReplace?: boolean;
      /** 用户侧补充说明（「补充说明重新生成」route 写入；core 规则要求与评审反馈同级消费） */
      reason?: string;
      /** path-reviewer 评审失败后的重规划指令（自动重规划闭环注入，非用户侧） */
      reviewerFeedback?: string;
      /**
       * 被调整的原路径（评审失败自动重规划注入）。只带渲染需要的字段：
       * 没有它，模型只能按同样输入重新采样，无法「逐条修正评审反馈」。
       */
      previousPlan?: {
        name?: string | null;
        summary?: string | null;
        cognitiveCore?: unknown;
        milestones?: Array<{ title?: string | null; goal?: string | null }>;
      };
    };
    /**
     * 显式虚拟实验分组（2026-11-21）：仅 `requestedBy: 'virtual-lab'` 且 `enabled: true`
     * 时，后台评审才会额外执行「评审→一次返工→再评审」比较，并把原方案/返工方案存进
     * `_generation.pathReviewExperiment`（`effectOnDurablePath: 'none'`）。
     * 普通真实/虚拟路径不设置此字段，因此永远不会自动返工。
     */
    pathReviewExperiment?: {
      enabled?: boolean;
      requestedBy?: 'virtual-lab' | string;
      compareReplan?: boolean;
    };
  };
  systemPromptOverrides?: {
    pathAgent?: string;
  };
}

export interface PathReplanRequest {
  pathId: string;
  userId: string;
  triggerSource?: 'goal-conversation' | 'profile-learner-model-agent' | 'skill:profile-learner-model' | 'ai-teaching' | 'teaching-agent' | 'admin' | 'system' | 'api';
  reason?: string;
  /** compress（2026-10-15 双向化）：按系数把目标阶段压到更少任务；overwrite = 等量/按建议重排。 */
  mode?: 'new_version' | 'overwrite' | 'compress';
  stageNumber?: number;
  /** 后续阶段重排：从该未学阶段（含）起连续重排到末尾。缺省 = 当前活动阶段（单阶段，原行为）。 */
  fromStageNumber?: number;
  evidence?: Record<string, unknown>;
  requireConfirmation?: boolean;
  /** 预览模式：只产出诊断建议（signal/projection）并返回 awaiting-confirmation，
   *  无论 shouldSuggest 与否都不执行；供「AI 诊断 → 用户确认后再调整」的两段式交互使用。 */
  previewOnly?: boolean;
}

export type PathCoreStep = 'framing' | 'planning' | 'persist' | 'completed';

export interface PathGenerationLogPayload {
  userId: string;
  phase: PathGenerationPhase;
  status: 'started' | 'succeeded' | 'failed';
  pathId?: string;
  sourceConversationId?: string;
  triggerSource?: string;
  durationMs?: number;
  error?: string;
  errorCode?: string;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
}

export interface PathGenerationStatusPatch {
  core?: 'pending' | 'processing' | 'succeeded' | 'failed';
  coreStep?: PathCoreStep;
  stageDesign?: 'pending' | 'processing' | 'succeeded' | 'failed';
  lastError?: string | null;
  sourceConversationId?: string | null;
  triggerSource?: string | null;
  updatedAt?: string;
  stageDesignRetryCount?: number;
  /** 追加式补齐（append-tasks）的独立预算：replace 被课堂证据永久拦下时另走此通道 */
  stageDesignAppendCount?: number;
  lastStageDesignRetryAt?: string | null;
  scene?: Record<string, unknown> | null;
}

export interface ParsedPathGenerationStatus {
  core?: 'pending' | 'processing' | 'succeeded' | 'failed';
  coreStep?: PathCoreStep;
  stageDesign?: 'pending' | 'processing' | 'succeeded' | 'failed';
  lastError?: string | null;
  sourceConversationId?: string | null;
  triggerSource?: string | null;
  updatedAt?: string | null;
  stageDesignRetryCount?: number;
  /** 追加式补齐（append-tasks）的独立预算 */
  stageDesignAppendCount?: number;
  lastStageDesignRetryAt?: string | null;
  scene?: Record<string, unknown> | null;
}

export interface PathSceneFramingNormalizedInput {
  [key: string]: unknown;
  version?: string | null;
  learnerProfile?: {
    [key: string]: unknown;
    surfaceGoal?: string | null;
    currentBaseline?: {
      [key: string]: unknown;
      level?: string;
      evidence?: string | null;
    } | null;
    motivation?: string | null;
    urgency?: string | null;
    backgroundExperience?: string | null;
    painPoints?: string[];
    learningSignal?: string | null;
    constraintsAndBoundaries?: string[];
  };
  problemSpace?: {
    [key: string]: unknown;
    realProblem?: string | null;
    scenario?: string | null;
    currentPainPoint?: string | null;
  };
  resources?: {
    [key: string]: unknown;
    timeBudget?: string | null;
    timeBudgetCadence?: string | null;
    timePerWeek?: string | null;
    timePerSession?: string | null;
    timeHorizon?: string | null;
    deadlineText?: string | null;
    /** 外部资料采集结果（goal→path 资料包） */
    materials?: unknown;
  };
  successCriteria?: {
    [key: string]: unknown;
    observableResult?: string | null;
    acceptanceCheck?: string | null;
  };
  confirmedProposal?: {
    [key: string]: unknown;
    learningDirection?: string | null;
    firstDeliverable?: string | null;
    keyStages?: string[];
    outOfScope?: string[];
  } | null;
  planningHints?: {
    [key: string]: unknown;
    paceSignal?: 'compact' | 'standard' | 'extended' | null;
    milestoneRange?: [number, number] | number[];
    conceptRange?: [number, number] | number[];
    subtasksPerStageRange?: [number, number] | number[];
    subtaskMinutesRange?: [number, number] | number[];
    maxWeeks?: number | null;
  } | null;
  /** 外部资料挂载（顶层透传形态） */
  materials?: unknown;
  /** 澄清契约（2026-11-20 Phase 2）：随 normalizedInput 透传 */
  clarification?: ClarificationContract | null;
  /** 前置知识探测结果（goal 层透传，供 prerequisiteTree.knownConcepts 校准） */
  prerequisiteCheckResults?: Array<{
    probeId?: string;
    targetConcept?: string;
    userAnswer?: string;
    isCorrect?: boolean;
  }> | null;
}

export interface PathSceneFraming {
  normalizedInput?: PathSceneFramingNormalizedInput;
  intent?: string;
  targetState?: string;
  firstDeliverable?: string;
  cognitiveDomain?: string;
  planningFocus?: string[];
  excludedScope?: string[];
  resourceProfile?: {
    timeBudget?: string;
    timeHorizon?: string;
    pace?: string;
  };
  sourceGoal?: {
    surfaceGoal?: string;
    realProblem?: string;
    motivation?: string;
    urgency?: string;
  };
}

export interface GoalToPathHandoffSnapshot {
  source: 'goal';
  mode: 'generate';
  sourceConversationId: string | null;
  existingPathId: string | null;
  rawGoal: string;
  finalUserVisible: string | null;
  visibleSummary: GoalPathVisibleSummary | null;
  conversationHistory: Array<{ role: string; content: string }>;
  /** 前置知识探测结果（goal 层透传，供 prerequisiteTree.knownConcepts 校准） */
  prerequisiteCheckResults?: Array<{ probeId?: string; targetConcept?: string; userAnswer?: string; isCorrect?: boolean }> | null;
  /** goal→path 配置式值流转字段（持久化以支持异步生成/重试/重生成） */
  goalHandoffFields?: Record<string, unknown> | null;
  /** 澄清契约（2026-11-24）：重试/重生成沿用原契约，避免退回无契约旧轨 */
  clarification?: ClarificationContract | null;
  /** goal 结构化画像；重试/重生成沿用（A2-02） */
  structuredData?: Record<string, unknown> | null;
  /** 虚拟学习者负荷画像；真实用户为 null */
  learnerLoadProfile?: import('./path-planning-hints').LearnerLoadProfile | null;
  /** 路径体量分诊（transferable × recurrence） */
  triageHint?: import('./path-planning-hints').TriageHint | null;
  /** 响应分诊结论 */
  responseTriage?: import('./response-triage').ResponseTriage | null;
}

export interface PathCognitiveConcept {
  id: string;
  name: string;
  role: 'hub' | 'supporting';
  description?: string;
}

/** 路径拓扑：决定阶段推进公式（path-planning 选择，reviewer/task-design 沿用）。 */
export type PathTopology = 'exploratory' | 'builder' | 'exam' | 'diagnostic' | 'subject';

/**
 * 学科基准锚（2026-11-18）：领域公认的理论真名 / 分析载体 / 新手头号误区。
 * 有了它，冷门领域也不靠提示词里手写学科例子兜底。
 */
export interface PathDomainAnchors {
  canonicalModels?: string[];
  canonicalArtifacts?: string[];
  commonMisconceptions?: string[];
}

export interface PathCognitiveDesign {
  cognitiveDomain?: string | null;
  coreConcepts?: PathCognitiveConcept[];
  /** 整条路径要回答的核心大问题（1 句；path-planning 产出，旧路径可缺省） */
  bigQuestion?: string;
  /** 整条路径的答案骨架（2–5 条平实人话要点；不是阶段标题复述，旧路径可缺省） */
  skeleton?: string[];
  /** 学科基准锚（可选，path-planning 产出；milestone 必须至少引用一个） */
  domainAnchors?: PathDomainAnchors;
  /** 路径拓扑（可选，随 cognitiveCore 一起落库；reviewer/task-design 沿用） */
  topology?: PathTopology;
  /** RPKT 前提知识缺口链（可选，path-planning 产出；供 path-task-design/path-kc-mapping/path-reviewer 消费） */
  prerequisiteTree?: unknown;
}

export type NewPathTaskType = typeof NEW_PATH_TASK_TYPES[number];

export interface PathAdjustmentPolicy {
  allowedModes: Array<'expand' | 'compress' | 'replan'>;
  recommendedMode?: 'expand' | 'compress' | 'replan' | null;
  triggerSource?: 'learn' | 'ai-teaching' | 'teaching-agent' | 'profile-learner-model-agent' | 'skill:profile-learner-model' | 'system' | null;
}

export interface PathAdjustmentEvidence {
  stableConcepts?: string[];
  fragileConcepts?: string[];
  strugglingConcepts?: string[];
  prerequisiteGaps?: string[];
  pacingSignal?: 'fast' | 'slow' | 'balanced' | null;
}

export interface NormalizedPathTask {
  title: string;
  description?: string;
  type?: string;
  estimatedMinutes?: number;
  acceptanceCriteria?: string;
  linkedConcept?: string;
}

export interface NormalizedPathMilestone {
  stage: number;
  name: string;
  description?: string;
  goal?: string;
  estimatedHours?: number;
  coreConcept?: string | null;
  /** 澄清契约追溯（2026-11-20 Phase 2）：{ serves, evidence, assumes? }，随 suggestedMilestones 落库 */
  rationale?: unknown;
  tasks: NormalizedPathTask[];
}

export interface PathNormalizedInputSnapshot {
  source: 'goal' | 'learn' | 'replan' | 'api';
  mode: 'generate' | 'expand' | 'compress' | 'replan';
  description: string;
  subject: string | null;
  deadlineText: string | null;
  sourceConversationId: string | null;
  existingPathId: string | null;
  skillLevel: string | null;
  timePerDay: string | null;
  confirmedProposal: PathConfirmedProposalSnapshot | null;
  conversationHistory: Array<{ role: string; content: string }>;
  normalizedInput: PathSceneFramingNormalizedInput | null;
}

export interface PathStageTraceItem {
  id: string;
  phase: PathGenerationPhase | null;
  status: 'started' | 'succeeded' | 'failed' | null;
  success: boolean;
  pathId: string | null;
  sourceConversationId: string | null;
  triggerSource: string | null;
  durationMs: number;
  error: string | null;
  errorCode: string | null;
  input: Record<string, unknown> | null;
  output: Record<string, unknown> | null;
  calledAt: string;
}

export interface CompleteTaskData {
  taskId: string;
  userId: string;
  actualMinutes?: number;
  subjectiveDifficulty?: number;
  notes?: string;
  rating?: number;
  /**
   * 收束通道（#105 观测统一）：调用方声明自己从哪条入口结算任务。
   * 与 `users.isVirtualLearner` 派生的 track 一起进 `task:completed` / `path:completed` 事件，
   * 供管理端用同一份事件统计真人/VL、各通道的完成量（不再各页各算）。
   * `vl-blackbox` = 黑盒实验的 synthetic 投影通道（`routes/learning.ts` 按调用方身份分流）。
   */
  completionSource?: 'human-ui' | 'teaching-finalize' | 'vl-assisted' | 'vl-blackbox' | 'timebox-skip' | 'learning-api' | 'probe';
  /** 关联的教学会话（有则写入事件与 learner_evidence.sessionId） */
  sessionId?: string | null;
  /**
   * #147 缺口（回归 #204）：本次结算前关联会话**已闭合**（`completed` + `wrapup` 已由更早的收尾产出）。
   *
   * 此时本次完成不会再产出 `lesson:completed` 事件——而教学快照键（teaching:path:milestone:task）的
   * 刷新正是交给 `lesson:completed` 消费者的，事件消费者又按 sessionId 跳过 `task:completed`，
   * 于是投影键 0 次刷新、快照静默陈旧到 `getLatest` 的 10 分钟兜底。置 true 时由 `completeTask`
   * 自己补做 eager 刷新。缺省 false/undefined：会话由本流程的 endSession 一并关闭（真人 finalize
   * 的 auto-end、VL 仿真的 completeTask→endSession），仍由 `lesson:completed` 消费者刷新。
   */
  sessionClosedBeforeCompletion?: boolean;
  /** 业务时间（日期模拟用）：提供时台账日期按 UTC 日、streak 以该时刻推进；缺省=真墙钟（现网不变） */
  asOf?: Date;
}
