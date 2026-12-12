export type LearnerAction =
  | { type: 'chat'; text: string }
  | { type: 'request_hint'; text: string }
  | { type: 'request_example'; text: string }
  | {
      /**
       * 延伸意愿（#124）：任务已达标（completion candidate）后，学习者表示还想就本课内容继续深入。
       * 平台不结算任务，继续陪学；autoStep 侧有次数上限，防止把收束点拖成无限轮。
       */
      type: 'request_extension'
      text: string
    }
  | { type: 'submit_answer'; answer: string; checkpointId?: string; selectedOptionIds?: string[]; skip?: boolean }
  | { type: 'submit_code'; code: string }
  | {
      type: 'confirm_proposal'
      text: string
    }
  | { type: 'start_learning'; taskId?: string }
  | { type: 'confirm_complete' }
  | { type: 'skip'; reason: string }
  | {
      type: 'abandon'
      reason: string
      /**
       * 独立离场原因（外部评审 P1.3，2026-11-22）：模拟学习者主动离开时的模拟器判定
       * （leaving|satisfied|declining|no_more_questions）。透传进 control.learnerExitReason，
       * 让裁判/运营能区分「目标已满足/无话可问的合法收口」与「中途流失」——
       * 平台侧终态都只有 abandoned，差异只记录在 control。
       */
      exitReason?: string
    }

export type LearnerObservation = {
  stage: 'goal' | 'path' | 'teaching' | 'completed' | 'error'
  visibleMessages: Array<{
    role: 'platform' | 'learner'
    content: string
    /**
     * 随本条可见消息下发的课堂配图（#123 视觉通道，2026-11-30 打通黑盒链路）。
     * 只放 http(s) URL：模拟器模型声明 vision 时由 `buildVisionContent` 转成
     * `image_url` 内容块；未声明视觉时由 prompt-composer 摘除，退回纯文本。
     * 相对路径/base64 不入观察面——前者网关不认，后者会把 stageResults 撑爆。
     */
    images?: Array<{ url: string; caption?: string | null }>
  }>
  visibleChoices?: string[]
  visiblePath?: {
    id: string
    title: string
    description?: string | null
    status?: string | null
    milestones: Array<{ title: string; description?: string | null }>
  }
  visibleTask?: {
    id: string
    title: string
    description?: string | null
    /** 任务锚定概念（平台侧真实字段，供模拟器知识看板使用） */
    linkedConcept?: string
  }
  /**
   * 待作答的理解检查点（**不含答案键**；答案键只在服务端保留）。
   * 有值时可用 `submit_answer`（带 `checkpointId`）走检查点提交接口，而不是普通聊天接口。
   */
  visibleCheckpoint?: {
    id: string
    type: 'single_choice' | 'multi_choice' | 'short_answer'
    question: string
    options?: Array<{ id: string; text: string }>
    allowSkip?: boolean
  }
  availableActions: LearnerAction['type'][]
  /**
   * 平台收束确认面板（2026-12-10）：教师判定可以结课时下发，虚拟学习者和真人一样
   * 看完卡再在 `acceptClosure` 里表态；有面板时 `confirm_complete` 只认这个表态。
   */
  visibleClosurePanel?: {
    visible: boolean
    title?: string
    lines?: string[]
    revision?: number
  } | null
  lastActionResult?: {
    status: 'success' | 'error'
    visibleMessage: string
  }
}

export type TaskCompletionCheckpoint = {
  taskId: string
  teachingSessionId: string
  teachingRevision: number | null
  status: 'teaching_finalized' | 'task_completed'
  updatedAt: string
  lastError?: string
}

export type PlatformControlReceipt = {
  conversationId?: string
  learningPathId?: string
  teachingSessionId?: string | null
  teachingRevision?: number | null
  taskId?: string | null
  taskCompletionCheckpoint?: TaskCompletionCheckpoint | null
  /**
   * 延伸课（#124）：`pending`=学习者已表达延伸意愿、等本课结算后开课；
   * `active`=延伸课进行中（`extensionMode`）；`completed`=已 end_only 收束、回到路径。
   */
  extensionPhase?: 'pending' | 'active' | 'completed' | 'cancelled'
  extensionMode?: boolean
  extensionTaskId?: string | null
  extensionSourceSessionId?: string | null
  extensionTurns?: number
  /** 学习者表达延伸意愿的原话（开延伸课时作为开场白） */
  extensionText?: string | null
  platformStage?: string
  goalCompleted?: boolean
  /**
   * 平台实际返回的 Goal 硬阻断。案例的预期由实验配置单独声明。
   */
  hardBlocked?: boolean
  goalTerminalKind?: 'answer_only' | 'no_path' | 'hard_blocked' | 'path_bound'
  /** 模拟学习者主动离场的原因（leaving|satisfied|declining|no_more_questions|other），见 LearnerAction.abandon.exitReason */
  learnerExitReason?: string
  taskCompleted?: boolean
  completedTasks?: number
  totalTasks?: number
  runCompleted?: boolean
  /** 全流程 VL：当前路径已全部完成、下次观察切到了另一条路径 */
  pathCompleted?: boolean
  previousPathId?: string | null
  /** 全流程 VL：本场实验已经跨路径切换的次数（有上限，防止历史遗留路径把实验拖成长跑） */
  flowPathSwitchCount?: number
  /** 全流程 VL：同一节课 finalize(complete_task) 被契约/检查点门禁拒绝的次数（防止无限打转） */
  finalizeGateCount?: number
  /** 路径生成失败后自动重试的次数（与真人「重试」按钮同端点；有上限） */
  pathRetryCount?: number
  pathRetryType?: string | null
  terminalReason?: 'completed' | 'abandoned' | 'failed'
  terminalCode?: string
  terminalDetail?: string
  rawTraceId?: string
}

export type PlatformInteractionResult = {
  observation: LearnerObservation
  control: PlatformControlReceipt
  diagnostic?: Record<string, unknown>
}

export type ExperimentIdentity = {
  experimentId: string
  runId: string
  virtualSessionId: string
  profileId: string
}

export type BlackboxPublicTraceEntry = {
  timestamp: string
  observation: LearnerObservation
  control: PlatformControlReceipt
}

export type BlackboxRefereeTraceEntry = {
  timestamp: string
  traceId: string | null
  diagnostic: Record<string, unknown> | null
}

export type BlackboxExperimentSummary = {
  experimentId: string
  runId: string
  virtualSessionId: string
  mode: 'blackbox-api'
  status: string
  currentStage: string
  terminalReason: 'completed' | 'abandoned' | 'failed' | null
  startedAt: string | null
  completedAt: string | null
  durationMs: number | null
  goalCompleted: boolean
  taskCompleted: boolean
  runCompleted: boolean
  publicTraceCount: number
  refereeTraceCount: number
  stageCoverage: Record<LearnerObservation['stage'], boolean>
  /**
   * 优先使用写入时累计的完整统计；旧记录只能用保留窗口作为下界。
   */
  stageCoverageSource?: 'full-trace' | 'retained-window'
  /** 完整轨迹里每种 stage 的出现次数（截断前；用于发现「覆盖了但只出现一次」的薄证据） */
  observedStageCounts?: Record<LearnerObservation['stage'], number>
  /**
   * 案例声明的阶段范围（显式）；未覆盖阶段由 report 留空，不按失败排除。
   * 只从实验预先声明的范围读取。
   */
  declaredStageScope?: LearnerObservation['stage'][]
  inputCoverage: {
    originalPublicTraceCount: number
    includedPublicTraceCount: number
    originalRefereeTraceCount: number
    includedRefereeTraceCount: number
    truncated: boolean
    /** true = stageCoverage 在压缩前由完整轨迹算出 */
    coverageComputedBeforeTruncation?: boolean
  }
}

export type VirtualLearnerRefereeInput = {
  publicTrace: BlackboxPublicTraceEntry[]
  refereeTrace: BlackboxRefereeTraceEntry[]
  control: PlatformControlReceipt
  experimentSummary: BlackboxExperimentSummary
  /**
   * 平行通道：故事元数据与当次诉求（不进入 Goal/Path 主链）。
   * 供裁判评估「正式 Goal 是否抓住了故事的真实问题」。
   */
  storyMeta?: RefereeStoryMeta | null
  /** 数据完整性：平台侧教学指标 / wrapup 产出情况（用于 evidenceSufficiency 判断） */
  metricCompleteness?: RefereeMetricCompleteness | null
}

export type RefereeStoryMeta = {
  personaSummary: string | null
  storyId: string | null
  storyTitle: string | null
  surfaceGoal: string | null
  realProblem: string | null
  triggerEvent: string | null
  /** 正式 Goal 开场实际写入 description 的诉求文本 */
  demandText: string | null
  /** 诉求来源（见 story-demand.ts StoryDemandSource） */
  demandSource: string | null
}

export type RefereeMetricCompleteness = {
  available: boolean
  teachingSessions: number
  wrapupPresent: number
  metricsPresent: number
  lssPresent: number
  degraded: boolean
  error: string | null
}

/**
 * 评审/审计输出完整性。
 * 模型缺分、给非法分或引用不存在的证据 → verdict 必须 inconclusive，不能按默认分兜底成结论。
 */
export type EvaluationIntegrity = {
  valid: boolean
  missingScores: string[]
  danglingEvidenceRefs: string[]
  danglingFindingCodes: string[]
  missingEvidence?: boolean
  /**
   * 已计分的体验/理解主维度里，缺少对应阶段**实质证据**的维度清单（外部评审 P1.4）。
   * 纯元数据路径（observation.stage 等）只证明"跑过该阶段"，不足以支撑该维度的分数。
   */
  missingDimensionEvidence?: string[]
}

export type VirtualLearnerRefereeOutput = {
  verdict: 'pass' | 'pass_with_concerns' | 'fail' | 'inconclusive'
  /** 完整性诊断（供报告/管理台显式展示「证据不足」的原因） */
  integrity?: EvaluationIntegrity
  scores: {
    overall: number
    goalExperience: number | null
    goalUnderstanding: number | null
    pathExperience: number | null
    teachingExperience: number | null
    controlConsistency: number
    boundaryIntegrity: number
    evidenceSufficiency: number
  }
  findings: Array<{
    code: string
    severity: 'critical' | 'major' | 'minor' | 'info'
    category: 'goal' | 'path' | 'teaching' | 'control' | 'boundary' | 'completion' | 'trace' | 'data'
    title: string
    detail: string
    evidenceIds: string[]
  }>
  recommendations: Array<{
    priority: 'P0' | 'P1' | 'P2' | 'P3'
    action: string
    rationale: string
    findingCodes: string[]
  }>
  evidence: Array<{
    id: string
    source: 'publicTrace' | 'refereeTrace' | 'control' | 'experimentSummary' | 'storyMeta' | 'metricCompleteness'
    index: number | null
    path: string
    timestamp: string | null
    traceId: string | null
    excerpt: string
    interpretation: string
  }>
}

export type ActorAuditEvidenceSource =
  | 'actorProfile'
  | 'story'
  | 'learnerPrivateState'
  | 'publicTrace'
  | 'experimentSummary'

export type VirtualLearnerActorAuditInput = {
  actorProfile: {
    profile: Record<string, unknown>
    learningGoal: string
    knownConcepts: unknown[]
    struggleConcepts: unknown[]
    personalityTraits: Record<string, unknown>
  }
  story: Record<string, unknown> | null
  frictionBudget: 'none' | 'low' | 'normal' | 'high' | 'stress_test'
  learnerPrivateState: Record<string, unknown>
  publicTrace: Array<{
    timestamp: string
    observation: LearnerObservation
  }>
  experimentSummary: BlackboxExperimentSummary
}

export type VirtualLearnerActorAuditOutput = {
  verdict: 'credible' | 'credible_with_concerns' | 'invalid' | 'inconclusive'
  /** 完整性诊断（缺分/非法分/悬空引用） */
  integrity?: EvaluationIntegrity
  scores: {
    overall: number
    personaConsistency: number
    storyConsistency: number | null
    disclosureDiscipline: number | null
    frictionCalibration: number
    stateContinuity: number
    behaviorPlausibility: number
    evidenceSufficiency: number
  }
  findings: Array<{
    code: string
    severity: 'critical' | 'major' | 'minor' | 'info'
    category: 'persona' | 'story' | 'disclosure' | 'friction' | 'state' | 'behavior' | 'trace'
    title: string
    detail: string
    evidenceIds: string[]
  }>
  recommendations: Array<{
    priority: 'P0' | 'P1' | 'P2' | 'P3'
    action: string
    rationale: string
    findingCodes: string[]
  }>
  evidence: Array<{
    id: string
    source: ActorAuditEvidenceSource
    index: number | null
    path: string
    timestamp: string | null
    excerpt: string
    interpretation: string
  }>
}

/**
 * 延伸触发结算守卫（修复批 24-①，CTRL_EXT_CONFLICT u17 reeval23 critical）：源课已结算才允许开延伸课堂。
 * 源课未结算的形态：teachingSessionId 仍指向源课（课中意图）且阶段仍在 teaching；
 * 任一「已让位/已离开」信号成立即视为结算。extensionSourceSessionId 缺失（旧回执）保持放行不收紧。
 */
export function isExtensionSourceSettled(control: {
  teachingSessionId?: string | null
  extensionSourceSessionId?: string | null
  platformStage?: string | null
}): boolean {
  if (!control.extensionSourceSessionId) return true
  if (control.teachingSessionId !== control.extensionSourceSessionId) return true
  return control.platformStage !== 'teaching'
}

