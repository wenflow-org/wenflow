/**
 * AI 授课（ai-teaching）域共享 DTO（类型层，运行时零依赖）。
 *
 * 与 frontend/src/api/aiTeaching.ts 的消费字段同构；后端真源：
 * - backend/src/routes/ai-teaching.routes.ts
 * - backend/src/routes/ai-teaching.secondary.routes.ts
 * - backend/src/routes/ai-teaching.routes.helpers.ts
 * - backend/src/services/ai-teaching/*
 *
 * 本文件只描述前端真正发送/读取的字段；后端响应可能携带更多内部字段，不在契约内。
 * SSE 事件载荷（delta/restart/progress/judgement/final/error）见 sse.types.d.ts。
 */

/**
 * 教学图载荷：确定性 SVG 渲染。
 * `position-line` 用顶层 axis/marks/spans/guides（2026-09-27 既有契约）；
 * 其余图型（grid/matrix/compare/quadrant/bipartite/board/bins/balance/ladder）用 `spec`，
 * 字段由后端归一化逐项裁剪（白名单 + 上限），前端只负责坐标计算。
 * `palette` 由服务端按学科盖章，只影响色相与材质。
 */
export interface TeachingFigurePayload {
  engine: string;
  kind: string;
  /** 学科调色板；只影响观感，不改变几何与语义 */
  palette?: 'indigo' | 'earth' | 'tech' | 'warm' | 'violet' | 'mono';
  axis?: {
    min: number;
    max: number;
    unit?: string | null;
    ticks?: Array<{ at: number; label?: string | null }>;
  };
  marks?: Array<{ at: number; label: string; dir?: 'right' | 'left' | 'none' }>;
  spans?: Array<{ from: number; to: number; label: string }>;
  /** 归类花括号：把轴上连续的一段位置圈成一组（`spans` 是跨度，这里是归组） */
  group?: { from: number; to: number; label?: string | null } | null;
  guides?: Array<{ at: number; label?: string | null }>;
  /** 非 position-line 图型的规格 */
  spec?: Record<string, unknown>;
  /** 模型自己给的一句话出图理由（只给复盘/图库看，不渲染给学生） */
  why?: string | null;
  caption?: string | null;
  /** 共享板书（任务级持久板）：一块板管一节课，随教学段逐段露出 */
  board?: boolean;
  boardRevision?: number;
  /** 读侧标记：这版白板已被更高 revision 替代（快照保留，仅用于历史/审计） */
  supersededBy?: number;
}

/** 课堂阶段（课堂阶段协议，2026-11-26）：点名 → 分段建构 → 整合 → 迁移 → 审错 → 收束 */
export type LessonPhaseName = 'orient' | 'build' | 'integrate' | 'transfer' | 'audit' | 'close';

/** 随回合响应下发的阶段摘要（课的结构由系统定，这里只读） */
export interface LessonPhaseSummary {
  phase: LessonPhaseName;
  /** full = 六阶段；compact = 单段小课（跳过整合与审错）；dialogue = 认知对话课（去考场化） */
  profile?: 'full' | 'compact' | 'dialogue';
  label?: string;
  /** 建构阶段：当前第几段（1 基） */
  segment?: number;
  segmentCount?: number;
  /** 建构分段标题列表（用于展示「当前段：…」） */
  segments?: Array<{ index: number; title: string }>;
  /** 当前段标题（可直接下发或由 segments + segment 推导） */
  currentSegmentTitle?: string | null;
  /** 板书露出到第几段 */
  revealLevel?: number;
  /** 本轮学生屏幕上的板：none / whole（整块板）/ skeleton（只有行列名）/ partial / full */
  boardReveal?: 'none' | 'whole' | 'skeleton' | 'partial' | 'full';
  passedPhases?: string[];
  challengesUpheld?: number;
  gapKcs?: string[];
  overloadDowngraded?: boolean;
  scaffoldFaded?: boolean;
  scaffoldReclaimed?: boolean;
}

/** 会话详情里持久化的阶段状态（teachingState.lessonPhase，前端的只读投影） */
export interface LessonPhaseStatePayload {
  phase: LessonPhaseName;
  profile?: 'full' | 'compact' | 'dialogue';
  segment?: number;
  segments?: Array<{ index: number; title: string }>;
  passedPhases?: string[];
  /** 尚无独立证据的核心知识点：随阶段状态落库，刷新后仍能显示「待验证」 */
  gapKcs?: string[];
  challengesUpheld?: number;
  overloadDowngraded?: boolean;
  scaffoldFaded?: boolean;
  scaffoldReclaimed?: boolean;
}

export interface TeachingSession {
  sessionId: string;
  subject: string;
  topic: string;
  startTime: string;
  welcomeMessage: string;
  /** 本课真实预计学习时长（分钟，来自 subtasks.estimatedMinutes；缺失=不显示，不编造） */
  estimatedMinutes?: number | null;
  knowledgePoints?: KnowledgePointStatus[];
  mode?: 'new' | 'resumed' | 'review';
  revision: number;
  /** 课堂契约（2026-11-19）：最低必须完成集 + 支线额度；开课卡展示 */
  lessonContract?: LessonContract | null;
  lessonReport?: LessonReport | null;
  opening?: {
    message: string;
    question: string;
    quickReplies: Array<{ text: string }>;
    mode: 'self-assess' | 'predict' | 'example-first';
    /** 开场材料卡（2026-11-27）：独立引用，不混进老师气泡 */
    material?: { title?: string; text: string };
    /** 开场内联可视化抓手（R15）：复用 TeachingFigure 的 matrix 对照表 / state-strip 时间线 */
    figure?: Pick<TeachingFigurePayload, 'engine' | 'kind' | 'spec' | 'caption' | 'why' | 'palette'>;
  };
}

export interface LessonAnchor {
  version: 1;
  mainQuestion: string;
  criteria: Array<{ id: string; text: string }>;
  learnerBaseline?: 'novice' | 'familiar' | 'unknown';
  baselineNote?: string | null;
  softConcepts?: string[];
}

export interface LessonContract {
  version: 1;
  coreKcs: Array<{ kcId: string; name: string }>;
  minIndependentEvidence: number;
  minTurns: number;
  timeBudgetMin: number | null;
  branchBudgets: {
    examplePerKc: number;
    deeperTurns: number;
    prerequisitePatches: number;
    offTopicInClassTurns: number;
  };
  anchor?: LessonAnchor;
}

/** 课末独立终检题（2026-11-19）：与课内检查点分离的结课终检，结果计入独立证据与结课报告 */
export interface ExitTicket {
  id: string;
  question: string;
  type: 'short_answer' | 'single_choice' | 'multi_choice';
  options?: Array<{ id: string; text: string }>;
  conceptName: string;
  askedAt: string;
  status: 'pending' | 'passed' | 'failed';
  attempts: number;
  judgedBy?: 'code' | 'model-rubric' | 'model-reference';
  passed?: boolean;
  answeredAt?: string;
  detail?: string | null;
}

/** 24–72h 延迟保持探针（课后到期单点题；答案键只在服务端） */
export interface RetentionProbeDueItem {
  id: string;
  conceptKey: string;
  label: string;
  /** 来源课程 / 任务（跨路径混排时在题目下标注出处）。 */
  subject?: string;
  taskTitle?: string;
  scheduledAt: string;
  windowEndsAt: string;
  attempts: number;
  question: {
    question: string;
    type: 'short_answer' | 'single_choice' | 'multi_choice';
    options?: Array<{ id: string; text: string }>;
  };
}

export interface RetentionProbeAnswerResult {
  probeId: string;
  conceptKey: string;
  label: string;
  passed: boolean;
  judgedBy: 'code' | 'model-rubric' | 'model-reference';
  detail: string;
  downgraded: boolean;
  attempts: number;
}

export interface LessonReport {
  met: boolean;
  coveredKcs: string[];
  missingKcs: string[];
  independentKcs: string[];
  independentCount: number;
  requiredIndependent: number;
  /** 2026-12-16 过载降级（系统主动放宽课内负荷）：课堂已降级的事实标记 */
  overloadDowngraded?: boolean;
  /** 本报告的完成结论实际依赖过载放宽时才为 true（原本不 met → 放宽后 met） */
  relaxedByOverload?: boolean;
  /** 过载放宽后的有效独立证据门槛（min(requiredIndependent,1)，下限 0）；原始 requiredIndependent 仍保留 */
  effectiveRequiredIndependent?: number;
  reasons: string[];
  generatedAt: string;
  teachingTurns: number;
  /** evidence-v2 试点报告：met 仍如实写 false，但结算入口不把该契约当硬门（见 evaluateLessonContractGate） */
  evidenceMode?: 'v2';
  evidence: Array<{
    kcId: string | null;
    kcName: string;
    kind: 'checkpoint' | 'knowledge' | 'test_out' | 'exit-ticket';
    independent: boolean;
    correct: boolean;
    at: string;
    turn: number;
  }>;
  branch: {
    active: string | null;
    patchesUsed: number;
    offTopicTurns: number;
    examplesUsed: number;
  };
  parkingLot: Array<{ at: string; topic: string; studentWords?: string | null }>;
  exitTicket?: {
    asked: boolean;
    passed: boolean;
    attempts: number;
    conceptName: string | null;
    judgedBy: string | null;
    question: string | null;
  };
}

export interface KnowledgePointStatus {
  name: string;
  status: 'pending' | 'learning' | 'mastered' | 'review';
  progress: number;
}

export interface CheckpointOption {
  id: string;
  text: string;
}

export interface Checkpoint {
  id: string;
  type: 'single_choice' | 'multi_choice' | 'short_answer';
  title: string;
  question: string;
  options?: CheckpointOption[];
  allowSkip?: boolean;
  contextHint?: string;
}

export interface CheckpointSubmitPayload {
  selectedOptionIds?: string[];
  answerText?: string;
  /** 跳过检查点：清除待处理检查点并记录历史，不触发教学回合 */
  skip?: boolean;
}

export interface StudentBoardPayload {
  id: string;
  revision: number;
  stage: string;
  kind: string;
  title?: string;
  spec: Record<string, unknown>;
  slots?: number;
  focusId?: string | null;
}

/**
 * 课堂收束确认卡（2026-12-10）：模型给出完成信号且契约达标时下发。
 * 学员看到卡片后自己决定「完成并结算」还是「再练一会儿」——前端不再收到 isCompletion 就自动结算。
 */
export interface TeachingClosureProposal {
  kind: 'lesson-complete';
  title: string;
  lines: string[];
  acceptLabel: string;
  declineLabel: string;
  revision: number;
}

export interface CheckpointSubmitResult {
  passed: boolean;
  feedback: string;
  hint?: string;
  revision: number;
  /** 答错就地换题面重答（#50，同 cpId）后的最新待答检查点（答案键已剥离）；答对/跳过时缺席 */
  checkpoint?: Checkpoint | null;
  /** 契约四件套随提交回合下发：小测是拿证据的主通道，契约卡据此实时跳变 */
  lessonContract?: LessonContract | null;
  lessonReport?: LessonReport | null;
  exitTicket?: ExitTicket | null;
  branch?: MessageResult['branch'] | null;
  lessonPhase?: LessonPhaseSummary | null;
  /** 本回合同步产出的板书/结构图/配图 */
  board?: StudentBoardPayload | null;
  figures?: MessageResult['figures'];
  diagrams?: MessageResult['diagrams'];
  images?: MessageResult['images'];
  /** 知识点与确认动作组 */
  knowledgePoint?: string | null;
  knowledgePoints?: KnowledgePointStatus[];
  confirmCheck?: MessageResult['confirmCheck'] | null;
  /** 同伴伴学触发与完课信号 */
  peerTriggered?: boolean;
  peerMessage?: string | null;
  peerStrategy?: string | null;
  peerFollowUpQuestions?: string[];
  isCompletion?: boolean;
  closureProposal?: TeachingClosureProposal | null;
}

export interface MessageResult {
  aiResponse: string;
  /** 教学配图（owner 口径：图片是一种特殊的文字）——本轮老师临场附的一张图，内联在回复里。2026-09-27 扩散生图停用，仅历史消息。 */
  images?: Array<{ url: string; caption?: string | null; prompt?: string; kind?: string | null }>;
  /** 课堂结构图（2026-09-27 双通道重构）——mermaid 源码，前端确定性渲染，内联在回复里 */
  diagrams?: Array<{ engine: string; code: string; caption?: string | null }>;
  /** 位置线图（Scope B）——结构化数值域，前端确定性渲染成 SVG，内联在回复里 */
  figures?: TeachingFigurePayload[];
  /** 持久白板一等状态（与虚拟学习者同源） */
  board?: StudentBoardPayload | null;
  analysis: {
    cognitiveLevel: string;
    levelScore: number;
    understanding: string;
    confusionPoints: string[];
    /**
     * 困惑点是否有原话证据支撑（2026-11-01）：true 才渲染「发现卡点」chip。
     * confusionPoints 是软通道（模型可自由给出、无证据要求，实测过半回合都有）；
     * 学生可见结论只认硬口径（misconceptions 的 evidence 必须逐字定位到学生原话）。
     */
    confusionEvidenced?: boolean;
    engagement: string;
    emotionalState: string;
    loadIndex?: number;
    loadBasis?: string;
  };
  state: {
    lss: number;
    ktl: number;
    lf: number;
    lsb: number;
  };
  strategies: string[];
  knowledgePoint: string | null;
  knowledgePoints: KnowledgePointStatus[];
  confirmCheck?: { prompt?: string; actions: Array<{ label: string; message: string }> } | null;
  isCompletion: boolean;
  /** 结构化收束卡（2026-12-10）：显示确认面板，接受后才结算 */
  closureProposal?: TeachingClosureProposal | null;
  /** 课堂契约与实时报告（2026-11-19）：契约卡/支线标签/结课报告直接消费 */
  lessonContract?: LessonContract | null;
  lessonReport?: LessonReport | null;
  /** 课末终检题（待作答/通过/失败）：前端「最后一道题」状态卡直接消费 */
  exitTicket?: ExitTicket | null;
  /** 课堂阶段摘要（课堂阶段协议）：协议未生效的课堂为 null */
  lessonPhase?: LessonPhaseSummary | null;
  branch?: {
    kind: string;
    need: string;
    active: string | null;
    remaining: number;
    parkingLot: Array<{ at: string; topic: string; studentWords?: string | null }>;
  } | null;
  shouldConfirmEnd?: boolean;
  endReason?: 'completion-candidate' | 'learner-requested-end' | null;
  peerTriggered: boolean;
  autoEnded?: boolean;
  recovered?: boolean;
  wrapup?: WrapupArtifact | null;
  advisory?: ReplanAdvisory | null;
  peerMessage?: string | null;
  peerStrategy?: string | null;
  peerFollowUpQuestions?: string[];
  peerDebug?: Record<string, unknown> | null;
  checkpoint?: Checkpoint | null;
  promptDebug?: Record<string, unknown> | null;
  /** 统一运行契约观测字段（不驱动 UI 结束逻辑） */
  runtimeEnvelope?: {
    artifact?: unknown;
    businessState?: {
      domain?: string;
      phase?: string;
      status?: string;
      confidence?: number;
      isTerminal?: boolean;
      nextAction?: string | null;
      reason?: string | null;
    };
    contextUpdate?: {
      mode?: string;
      stateOwner?: string;
      nextState?: unknown | null;
    };
  } | null;
  completionAlignment?: 'agree' | 'envelope-only' | 'knowledge-only' | 'neither';
  envelopeCompletionSignal?: boolean;
  lastBusinessPhase?: string | null;
  revision: number;
}

export interface PeerMessageResult {
  peerResponse: string;
  peerStrategy?: string | null;
  peerFollowUpQuestions?: string[];
}

/**
 * 用户随消息发给老师的图片（视觉通道，2026-11-12）：url 为前端压缩后的 data URL，
 * 后端 `/messages`（流式与非流式同参）按「最多 4 张、data URL」校验，超限 400。
 */
export interface TeachingMessageImage {
  url: string;
  caption?: string;
}

export interface LearningState {
  lss: number;
  ktl: number;
  lf: number;
  lsb: number;
  suggestion: string;
}

export interface SessionHistoryItem {
  id: string;
  subject: string;
  topic: string;
  startTime: string;
  endTime: string | null;
  duration: number | null;
  status: string;
  messageCount: number;
}

export interface ActiveSessionInfo {
  sessionId: string;
  subject: string;
  topic: string;
  startTime: string;
  messageCount: number;
  /** 教学会话生命周期状态（active / paused / timeout …）：跨页展示的唯一权威口径 */
  status?: string;
  /** 最近一条消息时间（无消息回退到 startTime）：2026-11-03 起由服务端给出 */
  lastActiveAt?: string | null;
  /**
   * 活跃度分档，与断线恢复窗口（48h）同源、由服务端判定：
   * `active` = 还在带的课；`idle` = 最近活跃已超过恢复窗口。
   * 旧接口/旧数据无此字段时按 active 处理（保持既有行为）。
   * 注意：它只描述活跃度，不是 status；展示状态一律用 status + teachingSessionStatusLabel。
   */
  activity?: 'active' | 'idle';
}

export interface SessionDetail {
  id: string;
  subject: string;
  topic: string;
  taskId?: string | null;
  startTime: string;
  endTime: string | null;
  duration: number | null;
  status: string;
  messages: Array<{ role: string; content: string; timestamp: string; analysis?: Record<string, unknown>; strategies?: string[]; knowledgePoint?: string | null; knowledgePoints?: KnowledgePointStatus[]; promptDebug?: Record<string, unknown> | null; peerTriggered?: boolean; peerMessage?: string | null; peerStrategy?: string | null; peerFollowUpQuestions?: string[]; peerDebug?: Record<string, unknown> | null; peer?: boolean; /** 检查点作答消息标记（服务端合成，不参与学生行为证据统计） */ checkpoint?: boolean; /** 该作答属于哪个检查点（2026-12-08：读侧据此精确配对，勿再按时间猜）；存量消息无此字段 */ checkpointId?: string; images?: Array<{ url: string; caption?: string | null; prompt?: string; kind?: string | null }>; diagrams?: Array<{ engine: string; code: string; caption?: string | null }>; figures?: TeachingFigurePayload[]; supplementaryMaterial?: { materialId: string; title: string; topic: string; sourceUrl?: string | null; publishedAt?: string | null; excerpt?: string } | null }>;
  state: Record<string, unknown> | null;
  knowledgePoints?: KnowledgePointStatus[];
  wrapup?: WrapupArtifact | null;
  advisory?: ReplanAdvisory | null;
  pendingCheckpoint?: Checkpoint | null;
  board?: StudentBoardPayload | null;
  revision: number;
}

export interface SessionEvaluation {
  lss: number;
  ktl: number;
  lf: number;
  lsb: number;
  sessionLss?: number;
  sessionKtl?: number;
  sessionLf?: number;
  confidence?: number;
  evaluationSource?: 'model' | 'ai-fallback' | 'failed' | 'unavailable';
  messageCount: number;
  avgUnderstanding: number;
  avgCognitiveLevel?: string;
  duration: number;
}

export interface WrapupProgressDelta {
  newlyMastered: string[];
  movedToReview: string[];
  stillLearning: string[];
  unchangedMastered: string[];
}

export interface WrapupEvidence {
  turnCount: number;
  avgUnderstanding: number | null;
  avgEngagement: number | null;
  dominantCognitiveLevel: string | null;
  lastCognitiveLevel: string | null;
  topConfusionPoints: string[];
  emotionalSignals: {
    positive: number;
    neutral: number;
    frustrated: number;
    confused: number;
  };
  completionCandidateSeen: boolean;
}

export interface WrapupArtifact {
  status: 'complete' | 'summary-only';
  sources: {
    summary: 'model' | 'fallback' | 'timeout-fallback';
    evaluation: 'model' | 'ai-fallback' | 'failed' | 'unavailable';
  };
  summary: SessionSummary;
  evaluation: (SessionEvaluation & {
    sessionLss?: number;
    sessionKtl?: number;
    sessionLf?: number;
    confidence?: number;
    reasoning?: string;
  }) | null;
  progress: WrapupProgressDelta;
  evidence: WrapupEvidence;
  stateUpdate?: {
    lss: number;
    ktl: number;
    lf: number;
    lsb: number;
    /** PMC 基座是否成熟（false = 冷启动爬升期，LSB<0 不按「失衡」展示） */
    mature?: boolean;
  } | null;
  duration?: number;
  summarySource?: 'model' | 'fallback';
  evaluationSource?: 'model' | 'ai-fallback' | 'failed' | 'unavailable';
  /** 重生成留痕（重试通道写入）：前端据此判定「一轮重生成已落库」 */
  regeneratedAt?: string;
}

export interface ReplanAdvisory {
  shouldSuggest: boolean;
  priority: 'none' | 'low' | 'medium' | 'high';
  recommendation: 'keep' | 'reinforce' | 'slow_down' | 'resequence' | 'accelerate';
  scope: 'none' | 'next_milestone' | 'downstream_path';
  rationale: string;
  reasonCodes: string[];
  /** LLM 归因（阈值召回之后补的「为什么」）；未启用/失败时为 null */
  attribution?: {
    primaryReasonCode: string;
    reason: string;
    claim: string;
    expect: string;
    checkOn: 'next_lesson' | 'next_task';
    evidenceRefs: string[];
    thresholdRecommendation: string;
  } | null;
  ui: {
    title: string;
    body: string;
    options: Array<{
      key: string;
      label: string;
      description: string;
    }>;
  };
  /** 学习者处置记录（advisory-response 端点写入）；keep 后建议卡转已决策态、决策流消账 */
  learnerResponse?: { action: 'keep' | 'later' | 'preview' | 'adopt'; at: string } | null;
}

export interface SessionSummary {
  topicSummary: string;
  knowledgeSummary: string;
  practiceAdvice: string;
  learningEvaluation: string;
  knowledgeItems?: Array<{
    name: string;
    status: string;
    progress: number;
    evidence: string;
  }>;
  keyTakeaways?: string[];
  actionPlan?: string[];
  /**
   * 老师最后问的、学员还没答的那一问（2026-12-23）。
   * 过去由代码确定性写进 actionPlan 置顶（「待验证：…」），被读成「课后行动 #1」；
   * 现在单独成字段，反馈页用自己的措辞呈现，actionPlan 只留可执行的下一步。
   */
  openQuestion?: string | null;
  evaluationHighlights?: {
    strengths: string[];
    improvements: string[];
  } | null;
  metricInterpretation?: {
    session: string;
    longTerm: string;
  };
  summaryVersion?: 'v2';
}

export interface TaskEvaluationDetail {
  sessionId: string;
  subject: string;
  topic: string;
  startTime: string;
  endTime: string | null;
  duration: number;
  messageCount: number;
  knowledgePoints: KnowledgePointStatus[];
  wrapup: WrapupArtifact;
  advisory?: ReplanAdvisory | null;
}

export type FinalizeAction = 'end_only' | 'complete_task' | 'complete_review';

export interface SessionFinalizationState {
  sessionClosure: 'not_started' | 'processing' | 'completed' | 'failed' | 'skipped';
  taskCompletion: 'not_started' | 'processing' | 'completed' | 'failed' | 'skipped';
  reviewCompletion: 'not_started' | 'processing' | 'completed' | 'failed' | 'skipped';
  lastAction: FinalizeAction;
  lastOperationId: string;
  lastRequestedAt: string;
  lastCompletedAt?: string;
  lastErrorCode?: string;
}

export interface FinalizationResult {
  operationId: string;
  status: 'processing' | 'completed' | 'failed' | 'not_started';
  pollAfterMs?: number;
  revision: number;
  session?: { id: string; status: string; mode: string };
  taskCompletion?: { status: 'completed' | 'skipped'; alreadyCompleted: boolean };
  finalization?: SessionFinalizationState | null;
  wrapup?: WrapupArtifact | null;
  /** 课堂契约报告：主线覆盖/独立证据/支线/停车区（结课浮层展示） */
  lessonReport?: LessonReport | null;
  advisory?: ReplanAdvisory | null;
  reviewItems?: unknown[];
  projectionStatus?: 'completed' | 'pending' | 'not_started';
}

/** POST /ai-teaching/sessions/:sessionId/finalize 请求体（version 由调用方 Idempotency-Key 保证幂等） */
export interface FinalizeSessionRequest {
  action: FinalizeAction;
  revision: number;
  actualMinutes?: number;
  subjectiveDifficulty?: number;
  reason?: 'manual-end' | 'learner-abandoned' | 'task-completed';
}

/** 到期复习清单项（GET /ai-teaching/review/due）。 */
export interface ReviewDueItem {
  conceptKey: string;
  label: string;
  retention: number;
  reason: string;
  estimatedMinutes: number;
}

/** 学习状态趋势点（GET /ai-teaching/trends）。 */
export interface TeachingTrendPoint {
  timestamp: string;
  lss: number;
  ktl: number;
  lf: number;
  lsb: number;
}

/** 结束课堂响应（POST /ai-teaching/sessions/:sessionId/end）。 */
export interface EndSessionResponse {
  wrapup: WrapupArtifact;
  advisory: ReplanAdvisory;
  revision: number;
}

/** 降级总结重生成结果（POST /ai-teaching/sessions/:sessionId/wrapup/regenerate）。 */
export interface RegenerateWrapupResponse {
  started: boolean;
  skipped?: string;
  error?: string;
}
