/**
 * Agent 协议定义 - EduClaw Gateway
 * 
 * Agent 是智能体，负责业务逻辑和决策
 * 所有 Agent 必须遵循此协议
 */

// Agent 类型
export type AgentType = 'path' | 'content' | 'tutor' | 'progress' | 'profile' | 'custom' | 'teaching' | 'evaluation';

// Agent 分类
export type AgentCategory = 'standard' | 'custom' | 'simulation';

/** path 生成链路透传的归一化输入快照（仅声明 Agent 层读取的字段）。 */
export interface AgentInputNormalizedInput {
  [key: string]: unknown;
  learnerProfile?: {
    surfaceGoal?: string | null;
    currentBaseline?: {
      level?: string;
      evidence?: string | null;
    } | null;
    painPoints?: string[];
    targetDiscipline?: string;
  } | null;
  problemSpace?: {
    realProblem?: string | null;
    scenario?: string | null;
    currentPainPoint?: string | null;
  } | null;
}

// Agent 输入 Schema
export interface AgentInput {
  // 需求类型
  type?: 'standard' | 'custom';
  
  // 学习目标
  goal?: string;
  
  // 非标准化场景描述（可选）
  scenario?: string;
  
  // 标准化课程名称或 URL（可选）
  curriculum?: string;
  
  // 当前水平（可选）
  currentLevel?: 'beginner' | 'intermediate' | 'advanced';
  
  // 预期周数（可选）
  duration?: number;
  
  // 每日学习时间（可选）
  timePerDay?: string;
  
  // 元数据
  metadata?: {
    userId?: string;
    sessionId?: string;
    traceId?: string;
    action?: string;
    learningPathId?: string;
    milestoneId?: string;
    taskId?: string;
    mode?: 'global' | 'path' | 'teaching';
    maxRounds?: number;
    source?: unknown;
    /** 上一轮 Goal 对话状态快照 */
    previousState?: {
      stage?: string;
      confidence?: number;
      understanding?: Record<string, unknown>;
      collected?: Record<string, unknown>;
      structuredData?: Record<string, unknown> | null;
      confirmedProposal?: Record<string, unknown> | null;
      confidenceScores?: Record<string, unknown> | null;
      motivationSignal?: Record<string, unknown> | null;
      miFrames?: Record<string, unknown> | null;
    } | null;
    /** 上一轮累积的理解数据 */
    previousUnderstanding?: {
      confidence?: number;
      [key: string]: unknown;
    } | null;
    previousStage?: string;
    confirmProposal?: boolean;
    uploadedMaterials?: unknown;
    replan?: unknown;
    normalizedInput?: AgentInputNormalizedInput | null;
    clarification?: unknown;
    deadline?: Date;
    deadlineText?: string;
    totalWeeks?: number;
    availableTime?: string | null;
    goalFinalPayload?: unknown;
    conversationHistory?: unknown[];
    [key: string]: unknown;
  };
  
  // 新增：完整数据包（用于路径生成）
  structuredData?: unknown;
  confirmedProposal?: unknown;
  confidenceScores?: unknown;
  conversationHistory?: Array<{ role: string; content: string }>;
}

/** Agent 内部结构化输出：只声明协议层与既有消费方读取的槽位，具体业务形状由各 Skill 自述。 */
export interface AgentOutputInternal {
  core?: unknown;
  ext?: {
    [key: string]: unknown;
    path?: {
      [key: string]: unknown;
      path?: unknown;
    } | null;
    goalConversation?: unknown;
    learner?: unknown;
  } | null;
  path?: unknown;
  progress?: unknown;
  generatedProfile?: unknown;
  output?: unknown;
  learner?: unknown;
  result?: unknown;
  totalMilestones?: unknown;
}

// Agent 输出 Schema
export interface AgentOutput {
  // 执行状态
  success: boolean;

  // 用户可见输出（统一协议）
  userVisible?: string;

  // 内部结构化输出（统一协议）
  internal?: AgentOutputInternal;

  // 渲染提示（统一协议）
  renderHints?: {
    component?: string;
    quickReplies?: Array<{ text: string; icon?: string }>;
    [key: string]: unknown;
  };

  // 协议版本
  schemaVersion?: string;
  
  // 错误信息（可选）
  error?: string | {
    code: string;
    message: string;
    details?: unknown;
  };
  
  // 学习路径输出（skill:path-planning）
  path?: {
    id?: string;
    name: string;
    subject: string;
    totalMilestones: number;
    /** 与 PathOutput 同口径：学时非法时被钳制为 null，由下游按 0 兜底 */
    estimatedHours?: number | null;
    milestones: MilestoneOutput[];
  };
  
  // 内容输出（legacy content agent）
  content?: {
    taskId?: string;
    explanation: string;
    exercises?: Exercise[];
    resources?: Resource[];
  };
  
  // 辅导输出（tutor-agent）
  tutoring?: {
    response: string;
    hints?: string[];
    relatedTopics?: string[];
    suggestedActions?: string[];
  };
  
  // 虚拟学习者路径反应输出
  reactionOutput?: {
    reaction: string;
    decision: 'accept' | 'modify' | 'reject';
    modifyRequest?: string;
    confidence: number;
  };
  
  // 进度输出（学习者状态评估）
  progress?: {
    signal: LearningSignal;
    metrics: ProgressMetrics;
    recommendations: string[];
  };
  
  // 元数据
  metadata: {
    agentId: string;
    agentName: string;
    agentType: AgentType;
    confidence: number; // 0-1
    generatedAt: string; // ISO 8601
  };

  // 虚拟学习者画像输出
  generatedProfile?: Record<string, unknown>;

  // 虚拟学习者回复
  userReply?: string;

  // 虚拟学习者潜在状态（simulation）
  learnerState?: Record<string, unknown>;

// 统一运行契约 envelope（可选，逐步接入）
  runtimeEnvelope?: {
    artifact: unknown;
    businessState: {
      domain: string;
      phase: string;
      status: string;
      confidence?: number;
      isTerminal: boolean;
      nextAction?: string | null;
      reason?: string | null;
    };
    contextUpdate: {
      mode: string;
      stateOwner: string;
      nextState?: unknown | null;
    };
  };

// 调试信息（可选）
  debug?: Record<string, unknown>;
}

// 对话消息
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

// 里程碑输出
export interface MilestoneOutput {
  stageNumber: number;
  title: string;
  coreConcept?: string;
  description?: string;
  goal?: string;
  estimatedHours?: number;
  subtasks?: SubtaskOutput[];
}

// 子任务输出（新概念）
export interface SubtaskOutput {
  id?: string;
  title: string;
  type:
    | 'reading'
    | 'practice'
    | 'project'
    | 'quiz'
    | 'acquire'
    | 'deconstruct'
    | 'model'
    | 'execute'
    | 'diagnose'
    | 'refine'
    | 'consolidate';
  estimatedMinutes: number;
  description?: string;
  acceptanceCriteria?: string;
  linkedConcept?: string;
  knowledgeType?: 'factual' | 'conceptual' | 'procedural' | 'metacognitive' | null;
  cognitiveLevel?: 'remember' | 'understand' | 'apply' | 'analyze' | 'evaluate' | 'create' | null;
  transferable?: boolean;
  status?: 'todo' | 'in_progress' | 'completed';
}

// 学习内容输出
export interface LearningContentOutput {
  id?: string;
  contentType: 'lesson' | 'exercise' | 'resource' | 'quiz';
  content: string;
  summary?: string;
  keyPoints?: string[];
  resources?: Resource[];
}

// 任务输出
export interface TaskOutput {
  id?: string;
  title: string;
  type: 'reading' | 'practice' | 'project' | 'quiz';
  estimatedMinutes: number;
  description?: string;
  resources?: Resource[];
}

// 练习
export interface Exercise {
  question: string;
  type: 'multiple-choice' | 'coding' | 'short-answer' | 'essay';
  options?: string[];
  hint?: string;
  answer?: string;
}

// 资源
export interface Resource {
  title: string;
  type: 'article' | 'video' | 'book' | 'documentation' | 'exercise';
  url?: string;
  description?: string;
}

// 学习信号
export type LearningSignalType = 
  | 'accelerating'    // 学习加速
  | 'decelerating'    // 学习减速
  | 'lane-change'     // 变道（改变重点）
  | 'fatigue-high'    // 疲劳度高
  | 'frustration'     // 挫败感
  | 'mastery'         // 掌握
  | 'struggling';     // 挣扎

export interface LearningSignal {
  type: LearningSignalType;
  intensity: number; // 0-1
  context?: string;
  timestamp: string;
}

// 进度指标
export interface ProgressMetrics {
  completionRate: number;
  averageScore?: number;
  timeSpent: number;
  ktl?: number; // Knowledge Training Load
  lf?: number;  // Learning Fatigue
  lss?: number; // Learning Stress Score
  ski?: number; // Surface Knowledge Interaction (表层参与度)
  mki?: number; // Medium Knowledge Interaction (中层参与度)
  dki?: number; // Deep Knowledge Interaction (深层参与度)
  reasoning?: string;    // AI 解释
  suggestion?: string;   // AI 建议
}

// Agent 定义
export interface AgentDefinition {
  id: string;
  name: string;
  version: string;
  type: AgentType;
  category: AgentCategory;
  description: string;
  
  // 能力描述
  capabilities: string[];
  
  /**
   * 声明「本 Agent 关心哪些事件」。
   *
   * **文档性元数据，不参与运行时分发**：全仓没有任何调度器读取本字段做事件派发，
   * 它只被序列化进 `agent_registrations` 表（gateway/registries/agent-registry.ts）供人工查阅。
   * 请勿据此推断真实订阅关系。
   *
   * 真实的事件消费接线是显式注册的 durable outbox consumer，见
   * `backend/src/bootstrap/schedulers.ts`。可分发的事件类型**只有**
   * `backend/src/events/contracts.ts` 的 `DurableEventType`：
   * goal:understanding:updated / task:completed / lesson:completed /
   * path:created / path:generated / path:adjusted / path:completed / review:completed。
   * 本字段里出现的其它事件名均为描述性说明，不代表运行时会收到该事件。
   */
  subscribes: string[];

  /**
   * 声明「本 Agent 会产生哪些事件」。
   *
   * **同样是文档性元数据，不参与运行时发布**：全仓没有任何 emit 点读取本字段，
   * Agent 执行体也不会据此发出事件。真实产生的事件**只有** `DurableEventType`，
   * 且由具体服务经 outbox 发出，与本字段无关。字段内其它名称仅为描述性说明。
   */
  publishes: string[];
  
  // 输入 Schema
  inputSchema: Record<string, unknown>;
  
  // 输出 Schema
  outputSchema: Record<string, unknown>;
  
  // 端点（如果是远程 Agent）
  endpoint?: string;
  
  // 统计数据
  stats: {
    callCount: number;
    successRate: number;
    avgLatency: number;
  };
}

// Agent 执行上下文
export interface AgentContext {
  userId: string;
  sessionId?: string;
  sourceEntry?: 'user' | 'test' | 'admin' | 'platform' | 'arena' | 'lab' | 'simulation';
  conversationHistory?: Array<{
    role: 'user' | 'assistant' | 'system';
    content: string;
  }>;
  userProfile?: {
    level: number;
    xp: number;
    skillLevel?: string;
    learningStyle?: string;
  };
  currentState?: {
    activePathId?: string;
    activeTaskId?: string;
    progress?: ProgressMetrics;
  };
  metadata?: {
    traceId?: string;
    pathAgentSystemPromptOverride?: string;
    [key: string]: unknown;
  };
}

// Agent 执行请求
export interface AgentExecutionRequest {
  agentId: string;
  input: AgentInput;
  context: AgentContext;
  options?: {
    timeout?: number;
    maxRetries?: number;
    priority?: 'high' | 'normal' | 'low';
  };
}

// Agent 执行结果
export interface AgentExecutionResult {
  success: boolean;
  output?: AgentOutput;
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
  duration: number; // ms
  tokensUsed?: number;
}

// ==================== Agent 协作扩展 ====================

// 课程完成数据
export interface LessonCompletedData {
  sessionId: string;
  lessonId: string;
  duration: number;
  performance: {
    engagement: number;
    understanding: number;
    questionsAsked: number;
    correctAnswers: number;
    frustrationLevel: number;
  };
  topics: string[];
  nextSuggested?: string;
}

// 信号检测结果
export interface SignalDetectionResult {
  signal: LearningSignal;
  shouldAdjustPath: boolean;
  shouldAdjustContent: boolean;
  adjustmentUrgency: 'low' | 'medium' | 'high';
  recommendedActions: string[];
}

// 路径调整请求
export interface PathAdjustmentRequest {
  pathId: string;
  reason: LearningSignalType;
  intensity: number;
  context: {
    currentWeek: number;
    currentTask?: string;
    recentPerformance: ProgressMetrics;
  };
  requestedBy: string;
}

// 内容调整请求
export interface ContentAdjustmentRequest {
  taskId: string;
  adjustment: 'easier' | 'harder' | 'different-style';
  reason: string;
  userProfile?: {
    currentLevel: string;
  };
}

// 个性化请求
export interface PersonalizationRequest {
  userId: string;
  context: 'path-generation' | 'content-generation' | 'tutoring' | 'assessment';
  targetAgent: string;
}

// 个性化响应
export interface PersonalizationResponse {
  contentStyle: {
    useAnalogies: boolean;
    detailLevel: 'concise' | 'moderate' | 'detailed';
    exampleFrequency: 'minimal' | 'moderate' | 'frequent';
  };
  pacing: {
    difficulty: 'easy' | 'medium' | 'hard';
    progression: 'slow' | 'moderate' | 'fast';
  };
  interaction: {
    hintTiming: 'immediate' | 'delayed' | 'on-request';
    encouragement: 'low' | 'medium' | 'high';
  };
  promptEnhancement: string;
}

// Agent 协作消息
export interface AgentCollaborationMessage {
  from: string;
  to: string;
  type: 'request' | 'notify' | 'response';
  payload: unknown;
  correlationId?: string;
  timestamp: string;
}

// Agent 协作接口
export interface AgentCollaborator {
  agentId: string;
  
  onProfileUpdate(profile: unknown): Promise<void>;
  
  onSignalDetected(signal: LearningSignal, context: AgentContext): Promise<void>;
  
  onPathAdjusted(pathId: string, adjustments: unknown[]): Promise<void>;
  
  onContentAdjusted(taskId: string, adjustment: string): Promise<void>;
  
  onRequestPersonalization(request: PersonalizationRequest): Promise<PersonalizationResponse>;
}
