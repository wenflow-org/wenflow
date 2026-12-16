import api, { AI_REQUEST_TIMEOUT } from '../utils/api';
import { streamSsePost } from '../utils/sse';
import type {
  SseCheckpointJudgement,
  SseDeltaEventPayload,
  SseErrorEventPayload,
  SseFinalEventPayload,
  SseJudgementEventPayload,
  SseProgressEventPayload,
} from '@wenflow/contracts';

/**
 * 回合写入幂等键（2026-10-20）。
 *
 * 服务端 `/messages`、`/continue`、checkpoint 提交要求 `Idempotency-Key`：同一次逻辑发送的
 * 所有重试（流式→非流式回退、自动退避重试、刷新后手动重试）必须复用同一个 key，
 * 否则丢响应后的重发会重复追加用户消息/重复扣费。
 */
export function createTeachingIdempotencyKey(scope: string): string {
  const uuid = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${scope}:${uuid}`;
}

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
  /** 最近一条消息时间（无消息回退到 startTime）：2026-11-03 起由服务端给出 */
  lastActiveAt?: string | null;
  /**
   * 活跃度分档，与断线恢复窗口（48h）同源、由服务端判定：
   * `active` = 还在带的课；`idle` = 最近活跃已超过恢复窗口。
   * 旧接口/旧数据无此字段时按 active 处理（保持既有行为）。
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

function finalizationKey() {
  // crypto.randomUUID 仅安全上下文（HTTPS/localhost）可用，非安全上下文需兜底
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `finalize_${crypto.randomUUID()}`;
  }
  return `finalize_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

const finalizationStepCompleted = (result: FinalizationResult, action: FinalizeAction) => {
  if (action === 'end_only') {
    return result.session?.status === 'completed'
      && result.finalization?.sessionClosure === 'completed';
  }
  if (action === 'complete_task') {
    return result.finalization?.taskCompletion === 'completed';
  }
  return result.finalization?.reviewCompletion === 'completed';
};

const wait = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

/**
 * 「结算现在不可能成功、重试也无意义」的服务端明确拒绝码（finalizeSessionReliably 不做状态补偿）：
 * - 三个收束门禁（teaching-closure.ts #51 P-25）：检查点未答 / 老师末问未回应 / 末次检查未过——
 *   需要用户先回应课内问答，原文有行动指引；
 * - FINALIZATION_SESSION_NOT_CLOSED：自动关课回来状态机仍未闭合（服务端文案「课堂收束尚未完成，
 *   请稍后重试」）；不再引导「先结束课堂」——那条路此时必然 409（#239）；
 * - TEACHING_SESSION_STALE：revision 已被在途回合推进，原文指引刷新/重试。
 */
const FINALIZATION_UNACTIONABLE_ERROR_CODES = new Set([
  'FINALIZATION_PENDING_CHECKPOINT',
  'FINALIZATION_OPEN_QUESTION',
  'FINALIZATION_LAST_CHECKPOINT_FAILED',
  'FINALIZATION_SESSION_NOT_CLOSED',
  'TEACHING_SESSION_STALE',
  // 课堂契约未达成（2026-11-19）：重试无意义，必须先补核心 KC 的证据或走 end_only
  'LESSON_CONTRACT_NOT_MET',
]);

export const aiTeachingAPI = {
  async startSession(taskId: string, mode?: 'tutor' | 'review', options?: { allowWebSupplement?: boolean }): Promise<TeachingSession> {
    const result = await api.post(
      `/ai-teaching/tasks/${taskId}/session`,
      {
        ...(mode ? { mode } : {}),
        // 闭卷模式（2026-11-23 同轮复调配套）：仅显式 false 时下发（缺省允许联网补充）
        ...(options?.allowWebSupplement === false ? { allowWebSupplement: false } : {}),
      },
      { timeout: AI_REQUEST_TIMEOUT }
    );
    return result.data || result;
  },

  /** 到期复习清单（复习闭环） */
  async getReviewDue(): Promise<Array<{ conceptKey: string; label: string; retention: number; reason: string; estimatedMinutes: number }>> {
    const result = await api.get('/ai-teaching/review/due');
    return result.data?.items || [];
  },

  /** 24–72h 延迟保持探针：到期清单（不含答案键） */
  async getRetentionProbesDue(): Promise<RetentionProbeDueItem[]> {
    const result = await api.get('/ai-teaching/retention/probes/due');
    return result.data?.items || [];
  },

  /** 延迟保持探针：作答（未通过时后端会降级掌握度） */
  async answerRetentionProbe(probeId: string, answer: string): Promise<RetentionProbeAnswerResult> {
    const result = await api.post(
      `/ai-teaching/retention/probes/${probeId}/answer`,
      { answer },
      { timeout: AI_REQUEST_TIMEOUT }
    );
    return result.data || result;
  },

  /** 开始复习课（mode=review，knowledgeState 注入到期复习点） */
  async startReviewSession(taskId: string): Promise<TeachingSession> {
    const result = await api.post('/ai-teaching/review/sessions', { taskId }, { timeout: AI_REQUEST_TIMEOUT });
    return result.data || result;
  },

  /**
   * 开始延伸课（mode=extension，#124）：基于已完成的本课做额外学习。
   * 不结算任务（finalize 只允许 end_only）；一期只观测，不触发路径调整。
   */
  async startExtensionSession(taskId: string): Promise<TeachingSession> {
    const result = await api.post(`/ai-teaching/tasks/${taskId}/extension-session`, {}, { timeout: AI_REQUEST_TIMEOUT });
    return result.data || result;
  },

  /**
   * 非流式发送（也是流式失败后的回退通道）。
   * options.signal 必须支持：回退请求最长可跑几十秒，用户点「停止」时要能真正中止它（#111）。
   * options.images：随消息发给老师的图片（视觉通道，压缩后的 data URL，最多 4 张）。
   */
  async sendMessage(
    sessionId: string,
    message: string,
    revision: number,
    options?: { timeout?: number; signal?: AbortSignal; idempotencyKey?: string; images?: TeachingMessageImage[] }
  ): Promise<MessageResult> {
    const result = await api.post(
      `/ai-teaching/sessions/${sessionId}/messages`,
      { message, revision, ...(options?.images?.length ? { images: options.images } : {}) },
      {
        timeout: options?.timeout ?? AI_REQUEST_TIMEOUT,
        ...(options?.signal ? { signal: options.signal } : {}),
        headers: { 'Idempotency-Key': options?.idempotencyKey || createTeachingIdempotencyKey('msg') },
      }
    );
    return result.data || result;
  },

  /**
   * SSE 流式发送消息：delta 事件逐段回调 onDelta，final 事件返回完整 MessageResult。
   * 失败时 reject，错误对象携带来源标记：
   * - transport=true：连接层失败且未收到任何内容，调用方可安全重发（非流式）
   * - serverError=true：服务端业务失败（event: error），不可重发
   * - partialStream=true：已收到部分内容后断连，不可重发
   */
  async streamSendMessage(
    sessionId: string,
    message: string,
    revision: number,
    handlers: { onDelta: (text: string) => void; onRestart?: () => void; onProgress?: (stage: string, topic: string) => void; onActivity?: () => void; signal?: AbortSignal; idempotencyKey?: string; images?: TeachingMessageImage[] }
  ): Promise<MessageResult> {
    return new Promise<MessageResult>((resolve, reject) => {
      let result: MessageResult | null = null;
      let receivedAnything = false;
      let serverError: { code?: string; status?: number; message: string } | null = null;
      let settled = false;
      const settleReject = (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      streamSsePost(`/ai-teaching/sessions/${sessionId}/messages`, { message, revision, ...(handlers.images?.length ? { images: handlers.images } : {}) }, {
        signal: handlers.signal,
        onActivity: handlers.onActivity,
        // 教学回合为 JSON 输出、final 前可以整段无字节（实测 2~3 分钟），60s 空闲默认会把
        // 慢回合误判成死连接并触发非流式重发（双倍回合）。放到 120s：服务端 15s 心跳注释行
        // 会持续喂狗（sse.ts onActivity），此处只兜「连心跳都断了」的真死连接；上层看门狗
        // 收到心跳也续命，总闸（上层 5min）负责最终止损。
        idleTimeoutMs: 120_000,
        headers: { 'Idempotency-Key': handlers.idempotencyKey || createTeachingIdempotencyKey('msg') },
        onEvent: (event, data) => {
          if (event === 'delta') {
            const deltaPayload = data as SseDeltaEventPayload | null;
            if (typeof deltaPayload?.text === 'string') {
              receivedAnything = true;
              handlers.onDelta(deltaPayload.text);
            }
          } else if (event === 'restart') {
            receivedAnything = true;
            handlers.onRestart?.();
          } else if (event === 'progress') {
            // 编排层阶段提示（2026-11-23 补充材料同轮复调）：「正在查阅外部资料」状态行
            const progressPayload = data as SseProgressEventPayload | null;
            handlers.onProgress?.(String(progressPayload?.stage || ''), String(progressPayload?.topic || ''));
          } else if (event === 'final') {
            receivedAnything = true;
            const finalPayload = data as SseFinalEventPayload<MessageResult> | null;
            result = finalPayload?.data || (finalPayload as MessageResult | null);
          } else if (event === 'error') {
            receivedAnything = true;
            const errorPayload = data as SseErrorEventPayload | null;
            serverError = {
              code: errorPayload?.code,
              status: errorPayload?.status,
              message: errorPayload?.message || '生成失败'
            };
          }
        }
      }).then(
        () => {
          if (settled) return;
          settled = true;
          if (result) resolve(result);
          else if (serverError) {
            reject(Object.assign(new Error(serverError.message), {
              code: serverError.code,
              status: serverError.status,
              serverError: true
            }));
          } else {
            // 已收到部分流内容后「正常 EOF 但无 final」：必须与异常断开同口径标 partialStream，
            // 否则调用方的自动重试会误判为可安全重发、把已上屏的半截回复删掉。
            const noFinal = new Error('未收到最终结果') as Error & { partialStream?: boolean };
            if (receivedAnything) noFinal.partialStream = true;
            reject(noFinal);
          }
        },
        (error) => {
          const e = error as { partialStream?: boolean; transport?: boolean; serverError?: boolean; cancelled?: boolean };
          if (receivedAnything) e.partialStream = true;
          else if (!e.serverError && !e.cancelled) e.transport = true;
          settleReject(error);
        }
      );
    });
  },

  /**
   * 恢复续讲（resume-continue）：无学生新输入，后端直接跑一个纯续讲回合，
   * 返回 AI 自然接续的开场白。不落库伪用户消息、不污染对话历史。
   */
  async streamContinueSession(
    sessionId: string,
    revision: number,
    handlers: { onDelta: (text: string) => void; onRestart?: () => void; onActivity?: () => void; signal?: AbortSignal; idempotencyKey?: string }
  ): Promise<MessageResult> {
    return new Promise<MessageResult>((resolve, reject) => {
      let result: MessageResult | null = null;
      let receivedAnything = false;
      let serverError: { code?: string; status?: number; message: string } | null = null;
      let settled = false;
      const settleReject = (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      streamSsePost(`/ai-teaching/sessions/${sessionId}/continue`, { revision }, {
        signal: handlers.signal,
        onActivity: handlers.onActivity,
        headers: { 'Idempotency-Key': handlers.idempotencyKey || createTeachingIdempotencyKey('cont') },
        idleTimeoutMs: 120_000,
        onEvent: (event, data) => {
          if (event === 'delta') {
            const deltaPayload = data as SseDeltaEventPayload | null;
            if (typeof deltaPayload?.text === 'string') {
              receivedAnything = true;
              handlers.onDelta(deltaPayload.text);
            }
          } else if (event === 'restart') {
            receivedAnything = true;
            handlers.onRestart?.();
          } else if (event === 'final') {
            receivedAnything = true;
            const finalPayload = data as SseFinalEventPayload<MessageResult> | null;
            result = finalPayload?.data || (finalPayload as MessageResult | null);
          } else if (event === 'error') {
            receivedAnything = true;
            const errorPayload = data as SseErrorEventPayload | null;
            serverError = {
              code: errorPayload?.code,
              status: errorPayload?.status,
              message: errorPayload?.message || '恢复续讲失败'
            };
          }
        }
      }).then(
        () => {
          if (settled) return;
          settled = true;
          if (result) resolve(result);
          else if (serverError) {
            reject(Object.assign(new Error(serverError.message), {
              code: serverError.code,
              status: serverError.status,
              serverError: true
            }));
          } else {
            const noFinal = new Error('未收到最终结果') as Error & { partialStream?: boolean };
            if (receivedAnything) noFinal.partialStream = true;
            reject(noFinal);
          }
        },
        (error) => {
          const e = error as { partialStream?: boolean; transport?: boolean; serverError?: boolean; cancelled?: boolean };
          if (receivedAnything) e.partialStream = true;
          else if (!e.serverError && !e.cancelled) e.transport = true;
          settleReject(error);
        }
      );
    });
  },

  async sendPeerMessage(sessionId: string, message: string): Promise<PeerMessageResult> {
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/peer/messages`, { message }, { timeout: AI_REQUEST_TIMEOUT });
    return result.data || result;
  },

  /**
   * SSE 流式伴学消息：final 事件返回完整结果；
   * 失败标记与 streamSendMessage 一致（transport 可安全回退，serverError 不可）。
   */
  async streamSendPeerMessage(
    sessionId: string,
    message: string,
    handlers: { signal?: AbortSignal }
  ): Promise<PeerMessageResult> {
    return new Promise<PeerMessageResult>((resolve, reject) => {
      let result: PeerMessageResult | null = null;
      let receivedAnything = false;
      let serverError: { code?: string; status?: number; message: string } | null = null;
      let settled = false;
      const settleReject = (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      streamSsePost(`/ai-teaching/sessions/${sessionId}/peer/messages`, { message }, {
        signal: handlers.signal,
        idleTimeoutMs: 120_000,
        onEvent: (event, data) => {
          if (event === 'final') {
            receivedAnything = true;
            const finalPayload = data as SseFinalEventPayload<PeerMessageResult> | null;
            result = finalPayload?.data || (finalPayload as PeerMessageResult | null);
          } else if (event === 'error') {
            receivedAnything = true;
            const errorPayload = data as SseErrorEventPayload | null;
            serverError = {
              code: errorPayload?.code,
              status: errorPayload?.status,
              message: errorPayload?.message || '生成失败'
            };
          }
        }
      }).then(
        () => {
          if (settled) return;
          settled = true;
          if (result) resolve(result);
          else if (serverError) {
            reject(Object.assign(new Error(serverError.message), {
              code: serverError.code,
              status: serverError.status,
              serverError: true
            }));
          } else {
            reject(new Error('未收到最终结果'));
          }
        },
        (error) => {
          const e = error as { partialStream?: boolean; transport?: boolean; serverError?: boolean; cancelled?: boolean };
          if (receivedAnything) e.partialStream = true;
          else if (!e.serverError && !e.cancelled) e.transport = true;
          settleReject(error);
        }
      );
    });
  },

  async endSession(sessionId: string, revision: number): Promise<{
    wrapup: WrapupArtifact;
    advisory: ReplanAdvisory;
    revision: number;
  }> {
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/end`, { revision }, { timeout: AI_REQUEST_TIMEOUT });
    return result.data || result;
  },

  /** 调整建议处置埋点（保留/稍后再看/预览/已采用）：只记账不执行，见后端 advisory-response 端点 */
  async recordAdvisoryResponse(
    sessionId: string,
    action: 'keep' | 'later' | 'preview' | 'adopt'
  ): Promise<void> {
    await api.post(`/ai-teaching/sessions/${sessionId}/advisory-response`, { action });
  },

  async pauseSession(sessionId: string, reason: 'manual' | 'pagehide' | 'hidden', revision: number): Promise<number> {
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/pause`, { reason, revision });
    return result.data?.revision;
  },

  async resumeSession(sessionId: string, revision: number): Promise<number> {
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/resume`, { revision });
    return result.data?.revision;
  },

  async finalizeSession(
    sessionId: string,
    payload: {
      action: FinalizeAction;
      revision: number;
      actualMinutes?: number;
      subjectiveDifficulty?: number;
      reason?: 'manual-end' | 'learner-abandoned' | 'task-completed';
    },
    operationId = finalizationKey()
  ): Promise<FinalizationResult> {
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/finalize`, payload, {
      timeout: AI_REQUEST_TIMEOUT,
      headers: { 'Idempotency-Key': operationId }
    });
    return result.data || result;
  },

  async getFinalization(sessionId: string): Promise<FinalizationResult> {
    const result = await api.get(`/ai-teaching/sessions/${sessionId}/finalization`);
    return result.data || result;
  },

  /**
   * 降级总结手动重生成：后端守卫同步判定（仅完结+已退化+冷却），重活后台执行立即返回。
   * started=true 后由调用方轮询 getSessionDetail 观察 sources 升级 / regeneratedAt 变化。
   */
  async regenerateWrapup(sessionId: string): Promise<{ started: boolean; skipped?: string; error?: string }> {
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/wrapup/regenerate`, {});
    return result.data || result;
  },

  /**
   * @param onProgress 每次拿到服务端结算状态时回调（首个响应 + 每轮轮询）。结算链
   *   （自动关课 → wrapup LLM → 任务结算）实测量级可达数十秒到数分钟，调用方需要
   *   据此展示阶段进度，而不是只拿一个长时间静默的 Promise（#115 复测：60s 零反馈）。
   */
  async finalizeSessionReliably(
    sessionId: string,
    payload: {
      action: FinalizeAction;
      revision: number;
      actualMinutes?: number;
      subjectiveDifficulty?: number;
      reason?: 'manual-end' | 'learner-abandoned' | 'task-completed';
    },
    onProgress?: (result: FinalizationResult) => void
  ): Promise<FinalizationResult> {
    let result: FinalizationResult;
    try {
      result = await this.finalizeSession(sessionId, payload, finalizationKey());
    } catch (error) {
      // 「现在根本结不了」的明确拒绝必须原样抛出：吞掉原文换成 getFinalization 的
      // not_started，用户只会看到无行动指引的「课堂结束处理尚未完成」（#115 稳定复现
      // 的根因——收束门禁 409「老师刚提了一个问题/检查点未答」被这条补偿分支吃掉）。
      // 幂等键复用等其他 409 不在此列：服务端可能已收束、只差键不一致，仍走下方补偿。
      const errorCode = String(
        (error as { code?: string })?.code
        || (error as { response?: { data?: { error?: { code?: string } } } })?.response?.data?.error?.code
        || ''
      );
      if (FINALIZATION_UNACTIONABLE_ERROR_CODES.has(errorCode)) throw error;
      const recovered = await this.getFinalization(sessionId).catch(() => null);
      // 连结算状态都拿不到：无法安全补偿，原样抛出。
      if (!recovered) throw error;
      // 首次失败但服务端已有结算状态：落到下方统一的「未完成则换新 key 补一次」补偿。
      // P1 修复：原实现在这里只要步骤未完成且非 processing 就直接 throw，
      // 导致下面那段换新 Idempotency-Key 的补偿分支永远不可达（用户点了也白点）。
      result = recovered;
    }

    /* 轮询窗口对齐后端收尾预算（2026-10-02 完课 7 分钟假失败修复）：
       收尾链在服务端同步执行——wrapup LLM 实测单次可达 6.8 分钟（后端已加 8 分钟硬帽，
       归因另有 90s 硬帽）；而首次 POST 受 AI_REQUEST_TIMEOUT(5min) 约束必然先断，
       走到这里时窗口只剩 60s 旧值，于是「服务端 6 分钟后成功、前端 1 分钟就报尚未完成」。
       窗口放到 11 分钟（8min wrapup + 90s 归因 + 落库余量）。 */
    const deadline = Date.now() + 660_000;
    const reportProgress = (state: FinalizationResult) => {
      // 进度回调只服务于展示，不能反过来打断结算（回调里抛错就吞掉继续轮询）
      try { onProgress?.(state); } catch { /* ignore */ }
    };
    const pollUntilSettled = async (initial: FinalizationResult): Promise<FinalizationResult> => {
      let current = initial;
      reportProgress(current);
      while (current.status === 'processing' && Date.now() < deadline) {
        await wait(current.pollAfterMs || 1500);
        current = await this.getFinalization(sessionId);
        reportProgress(current);
      }
      return current;
    };
    result = await pollUntilSettled(result);

    if (!finalizationStepCompleted(result, payload.action)) {
      const targetStep = payload.action === 'end_only'
        ? result.finalization?.sessionClosure
        : payload.action === 'complete_task'
          ? result.finalization?.taskCompletion
          : result.finalization?.reviewCompletion;
      if (targetStep === 'not_started' || targetStep === 'skipped') {
        // 此重试携带「服务端当前 revision」——属于不同的课堂结束请求，必须换新的 Idempotency-Key。
        // 复用同一 key + 变更 revision 会被后端以 FINALIZATION_IDEMPOTENCY_KEY_REUSED(409) 拒绝。
        result = await this.finalizeSession(sessionId, {
          ...payload,
          revision: result.revision
        }, finalizationKey());
        result = await pollUntilSettled(result);
      }
    }
    if (!finalizationStepCompleted(result, payload.action)) {
      const error = new Error(result.finalization?.lastErrorCode || '课堂结束处理尚未完成');
      (error as Error & { finalization?: FinalizationResult }).finalization = result;
      throw error;
    }
    return result;
  },

  async resetSession(sessionId: string, revision: number): Promise<number> {
    const result = await api.post(`/ai-teaching/sessions/${sessionId}/reset`, { revision });
    return result.data?.revision;
  },

  async getState(): Promise<LearningState | null> {
    const result = await api.get('/ai-teaching/state');
    return result.data || null;
  },

  async getTrends(days = 7): Promise<Array<{ timestamp: string; lss: number; ktl: number; lf: number; lsb: number }>> {
    const result = await api.get(`/ai-teaching/trends?days=${days}`);
    return result.data || [];
  },

  async getActiveSessions(taskId?: string): Promise<ActiveSessionInfo[]> {
    const url = taskId 
      ? `/ai-teaching/sessions/active?taskId=${taskId}`
      : '/ai-teaching/sessions/active';
    const result = await api.get(url);
    return result.data || [];
  },

  async getHistory(): Promise<SessionHistoryItem[]> {
    const result = await api.get('/ai-teaching/sessions/history');
    return result.data || [];
  },

  async getSessionDetail(sessionId: string): Promise<SessionDetail | null> {
    const result = await api.get(`/ai-teaching/sessions/${sessionId}/detail`);
    return result.data || null;
  },

  async getLatestTaskEvaluation(taskId: string): Promise<TaskEvaluationDetail | null> {
    const result = await api.get(`/ai-teaching/tasks/${taskId}/evaluation/latest`);
    return result.data || null;
  },

  async submitCheckpoint(sessionId: string, checkpointId: string, payload: CheckpointSubmitPayload, revision: number, idempotencyKey?: string): Promise<CheckpointSubmitResult> {
    const result = await api.post(
      `/ai-teaching/sessions/${sessionId}/checkpoints/${checkpointId}/submit`,
      { ...payload, revision },
      {
        timeout: AI_REQUEST_TIMEOUT,
        headers: { 'Idempotency-Key': idempotencyKey || createTeachingIdempotencyKey(`cp-${checkpointId}`) },
      }
    );
    return result.data || result;
  },

  /**
   * SSE 流式提交检查点（走查 B-1）。
   *
   * 与非流式版的差别：服务端先推 `judgement` —— **代码裁决**的对错（纯计算、
   * 立即可得），随后才跑教学回合并把导师讲解用 `delta` 逐段推来，最后 `final`。
   * 动因：对错本可立即告知，此前却要等一整个教学回合（实测 60–80s）才知道。
   *
   * 失败语义与 streamSendMessage 一致：`transport=true` 表示连接层失败且**未收到任何内容**
   * （调用方可安全回退到非流式重发）；`serverError=true` 为服务端业务失败（不可重发）。
   */
  async streamSubmitCheckpoint(
    sessionId: string,
    checkpointId: string,
    payload: CheckpointSubmitPayload,
    revision: number,
    handlers: {
      onJudgement?: (judgement: { passed: boolean; judgedBy: string; detail: string | null }) => void;
      onDelta?: (text: string) => void;
      onRestart?: () => void;
      /**
       * 传输层活动（含 `: hb` 心跳注释行）。2026-10-31 用户走查 P0-2：讲解回合在 final 前
       * 可以整段无字节，页面 90s 停滞看门狗此前只被 onDelta 喂，于是「答对 → 讲解」正好在
       * 90s 处被自家 abort 掐断，卡片停在「回答正确，可继续」，讲解要刷新才出现。
       * 与 streamSendMessage / streamContinue 对齐：心跳也算进展。
       */
      onActivity?: () => void;
      signal?: AbortSignal;
      idempotencyKey?: string;
    } = {}
  ): Promise<CheckpointSubmitResult> {
    return new Promise<CheckpointSubmitResult>((resolve, reject) => {
      let result: CheckpointSubmitResult | null = null;
      let serverError: { code?: string; status?: number; message: string } | null = null;
      let receivedAnything = false;
      let settled = false;
      const settleReject = (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      /** 流正常收尾（含 EOF 无 done）：有结果就 resolve，有带内 error 就报错，否则按是否收到内容决定是否可回退。 */
      const settleOnStreamEnd = () => {
        if (settled) return;
        if (serverError) {
          settleReject(Object.assign(new Error(serverError.message), {
            code: serverError.code,
            status: serverError.status,
            serverError: true
          }));
          return;
        }
        if (result) {
          if (settled) return;
          settled = true;
          resolve(result);
          return;
        }
        const noFinal = Object.assign(new Error('未收到最终结果'), { transport: !receivedAnything });
        settleReject(noFinal);
      };
      streamSsePost(
        `/ai-teaching/sessions/${sessionId}/checkpoints/${checkpointId}/submit/stream`,
        { ...payload, revision },
        {
          signal: handlers.signal,
          // 同 streamSendMessage：讲解回合 final 前可整段无字节，60s 默认会误杀慢回合
          headers: { 'Idempotency-Key': handlers.idempotencyKey || createTeachingIdempotencyKey(`cp-${checkpointId}`) },
          idleTimeoutMs: 120_000,
          // 心跳注释行喂上层停滞看门狗（后端每 15s 一条 `: hb`，见 ai-teaching.routes.ts startSseHeartbeat）
          onActivity: handlers.onActivity,
          onEvent: (event, data) => {
            if (event === 'judgement') {
              receivedAnything = true;
              const judgementPayload = data as SseJudgementEventPayload | null;
              const judged = judgementPayload && 'judgement' in judgementPayload
                ? judgementPayload.judgement
                : (judgementPayload as SseCheckpointJudgement | null);
              if (judged) handlers.onJudgement?.(judged);
            } else if (event === 'delta') {
              const deltaPayload = data as SseDeltaEventPayload | null;
              if (typeof deltaPayload?.text === 'string') {
                receivedAnything = true;
                handlers.onDelta?.(deltaPayload.text);
              }
            } else if (event === 'restart') {
              receivedAnything = true;
              handlers.onRestart?.();
            } else if (event === 'final') {
              receivedAnything = true;
              const finalPayload = data as SseFinalEventPayload<CheckpointSubmitResult> | null;
              result = (finalPayload?.data ?? finalPayload) as CheckpointSubmitResult;
            } else if (event === 'error') {
              const errorPayload = data as SseErrorEventPayload | null;
              serverError = {
                code: errorPayload?.code,
                status: errorPayload?.status,
                message: String(errorPayload?.message || '提交失败')
              };
              // 带内 error 是终态（后端写 error 后直接 end，不会再有 done）：立即拒绝，
              // 否则 promise 挂到上层 90s 看门狗才因 abort 收场，错误原文也被吞掉。
              settleReject(Object.assign(new Error(serverError.message), {
                code: serverError.code,
                status: serverError.status,
                serverError: true
              }));
            } else if (event === 'done') {
              settleOnStreamEnd();
            }
          },
        }
      ).then(
        () => settleOnStreamEnd(),
        (error) => {
          if (settled) return;
          settled = true;
          reject(Object.assign(error instanceof Error ? error : new Error('提交失败'), {
            transport: !receivedAnything,
          }));
        }
      );
    });
  }
};

export default aiTeachingAPI;
