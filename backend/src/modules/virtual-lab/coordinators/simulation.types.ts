import type { LeaseClientLike } from '../../../modules/virtual-lab/vlab-types';

export interface VirtualLearnerProfileData {
  age?: number;
  occupation?: string;
  education?: string;
  background?: string;
  learningStyle?: 'visual' | 'auditory' | 'reading' | 'kinesthetic';
  motivationType?: 'career' | 'interest' | 'necessity' | 'social';
  availableTime?: 'minimal' | 'moderate' | 'abundant';
  techComfort?: 'low' | 'medium' | 'high';
  priorAttempts?: string;
  corePersonality?: string;
  personalityDrivers?: string[];
  communicationStyle?: string;
  motivationOrientation?: string;
  emotionalBaseline?: string;
  emotionalTriggers?: string[];
  resiliencePattern?: string;
  metacognitiveProfile?: string;
  /** 负荷**等级**枚举（low|normal|high）：机器判定（资源收紧）用。行为描述见 overloadReaction。 */
  cognitiveLoadTolerance?: string;
  /** 负荷**行为描述**（散文）：信息一多/步骤太密时的可观察表现，供模拟器表现层消费。 */
  overloadReaction?: string;
  selfRegulationStyle?: string;
  digitalLiteracy?: string;
  helpSeekingPattern?: string;
  adversarialPattern?: string;
  memoryRepairPattern?: string;
  behaviorBoundaries?: string[];
  learningPreferences?: string[];
  failurePatterns?: string[];
  behavioralProfileSummary?: string;
  /** 兼容旧数据：部分链路把 traits 嵌在 profile JSON 里；列空时读取端回退到这里 */
  personalityTraits?: PersonalityTraits;
  /** 声纹样本（2 句本人原话）：锁年龄/职业用词与口语节奏 */
  voiceSamples?: string[];
  /** 虚拟学习者的 LLM 重试预算（per learner 独立配置） */
  simulationBudget?: {
    maxRetriesPerStep: number;
    maxRetriesTotal: number;
    consumedRetries?: number;
  };
}

export interface PersonalityTraits {
  verbosity?: 'terse' | 'normal' | 'verbose';
  enthusiasm?: 'low' | 'normal' | 'high';
  confusionStyle?: 'direct' | 'hinting';
  patience?: 'low' | 'normal' | 'high';
  questionStyle?: 'none' | 'clarifying' | 'challenging';
  emotionalRange?: 'flat' | 'moderate' | 'expressive';
}

export interface VirtualLearnerProfile {
  id: string;
  userId: string;
  profile: VirtualLearnerProfileData;
  learningGoal: string;
  knowledgeLevel?: 'beginner' | 'intermediate' | 'advanced';
  knownConcepts?: string[];
  struggleConcepts?: string[];
  personalityTraits?: PersonalityTraits;
  simulationPrompt?: string;
  simulationModel?: string;
  simulationTemperature?: number;
}

/** VL 可见上下文里的配图引用（#123）：url（data URL 或 http(s)）+ 可选说明 */
export interface ConversationHistoryImage {
  url: string;
  caption?: string | null;
}

export interface ConversationHistoryItem {
  role: 'user' | 'assistant';
  content: string;
  /**
   * 教师消息随带的教学配图（#123）：模拟学习者的上下文与真实学生一样"看得见"课堂配图。
   * 仅在模拟器请求组装时转成 image_url 内容块；落库/判据投影仍只读文本。
   */
  images?: ConversationHistoryImage[];
}

export interface KnowledgePointState {
  key: string;
  mastery?: number;
  confidence?: number;
  memoryStrength?: number;
  selfPerceivedMastery?: number;
  lastActive?: string;
  errorPatterns?: string[];
  transferScore?: number;
}

export interface LearnerLatentState {
  [key: string]: unknown;
  understandingLevel?: number;
  perceivedDifficulty?: number;
  confusionLevel?: number;
  frustrationLevel?: number;
  motivationLevel?: number;
  goalReadiness?: number;
  selfPerceivedMastery?: number;
  actualMastery?: number;
  memoryStrength?: number;
  wantsClarification?: boolean;
  readyToAdvance?: boolean;
  attentionLevel?: number;
  persistenceLevel?: number;
  emotion?: 'neutral' | 'slightly_frustrated' | 'happy' | 'confident' | 'confused';
  remainingUnknowns?: string[];
  detectedMisconceptions?: string[];
  stableErrorStyle?: string[];
  taskUnderstanding?: number;
  conceptualMastery?: number;
  proceduralMastery?: number;
  transferConfidence?: number;
  misconceptionRisk?: number;
  helpSeekingReadiness?: number;
  cognitiveLoad?: number;
  wantsHint?: boolean;
  wantsWorkedExample?: boolean;
  readyForNextTask?: boolean;
  remainingBlockers?: string[];
  /** 跨轮持有的错误直觉（受控错误轮写入，最多 3 轮；模型显式输出 null 释放） */
  heldMisconception?: {
    concept: string;
    statement: string;
    why?: string | null;
    source?: string | null;
    createdTurn?: number;
  } | null;
  phaseFocus?: 'opening' | 'understanding' | 'proposal_evaluation' | 'trying' | 'blocked' | 'verifying' | 'ready_to_close' | string;
  feltUnderstood?: number;
  problemClarity?: number;
  proposalFit?: number;
  taskRelevance?: number;
  executionConcern?: number;
  willingToTry?: boolean;
  readyToProceed?: boolean;
}

export interface GoalConcernPool {
  primary: string[];
  secondary: string[];
  hidden: string[];
}

export interface SimulationLogPayload {
  [key: string]: unknown;
  welcomeMessage?: unknown;
  reply?: unknown;
  aiResponse?: unknown;
  currentTask?: unknown;
  currentMilestone?: unknown;
  emotion?: unknown;
  userVisible?: unknown;
  learnerState?: Record<string, unknown> | null;
  learnerFeedback?: Record<string, unknown> | null;
}

export interface SimulationGoalState {
  [key: string]: unknown;
  stage?: string;
  collectedData?: unknown;
  understanding?: {
    [key: string]: unknown;
    background?: Record<string, unknown> | null;
    pain_points?: unknown;
  } | null;
  confidence?: number;
  missingFields?: string[];
  concernPool?: GoalConcernPool;
  disclosedConcerns?: string[];
}

export interface SimulationStoryContext {
  [key: string]: unknown;
  storyId?: string | null;
  title?: string;
  storyTitle?: string;
  subject?: string;
  pathTitle?: string | null;
  pathSummary?: string | null;
  sourceType?: string | null;
  outline?: string;
  triggerEvent?: string;
  visibleOpening?: string;
  hiddenDetails?: string[];
  misdiagnosis?: string;
  pressurePoints?: string[];
  behaviorHooks?: string[];
  problemKnowledge?: {
    domainFamiliarity?: 'low' | 'medium' | 'high';
    knownConcepts?: string[];
    struggleConcepts?: string[];
    selfAssessment?: string;
    hiddenGaps?: string[];
  };
  goalSeed?: unknown;
  disclosurePlan?: unknown;
}

export interface SimulationLearningState {
  [key: string]: unknown;
  currentMilestone?: string;
  currentTask?: unknown;
  currentContent?: unknown;
  milestoneProgress?: number;
  totalMilestones?: number;
}

export interface SimulationContext {
  profile: VirtualLearnerProfile;
  conversationHistory: ConversationHistoryItem[];
  currentStage: 'goal' | 'path' | 'teaching';
  lastAssistantMessage?: string;
  storyContext?: SimulationStoryContext | null;
  learnerState?: LearnerLatentState;
  knowledgeState?: KnowledgePointState[];
  goalState?: SimulationGoalState;
  learningState?: SimulationLearningState;
}

export interface SimulationLogEntry {
  timestamp: string;
  phase: 'virtual-reply' | 'virtual-leave' | 'goal-response' | 'stage-transition' | 'path-review' | 'path-replan' | 'path-replan-completed' | 'path-replan-guard' | 'path-regenerate' | 'path-enrichment-not-ready' | 'teaching-reply' | 'teaching-response' | 'teaching-start' | 'teaching-interrupted' | 'closure-attribution' | 'error';
  durationMs?: number;
  details: {
    input?: SimulationLogPayload;
    output?: SimulationLogPayload;
    error?: string;
  };
}

export interface SimulationStepResult {
  success: boolean;
  virtualUserReply: string;
  goalConversationResponse?: {
    userVisible: string;
    stage: string;
    confidence: number;
    quickReplies?: string[];
  };
  currentStage: 'goal' | 'path' | 'teaching';
  goalReady: boolean;
  /** 虚拟学习者本轮明确离场（去忙/已得到答案/拒绝），本轮之后不再生成学习者发言 */
  learnerEnded?: boolean;
  learnerEndReason?: string | null;
  /** goal 会话已终局但平台不生成学习路径（answer-only / referral / oneoff 直答） */
  noPath?: boolean;
  logs: SimulationLogEntry[];
  error?: string;
}

export type AssistedLeaseContext = {
  sessionId: string;
  ownerId: string;
  expiresAt: number;
  renewal: Promise<void>;
  failureError: unknown | null;
  assertLeaseOwned: (leaseClient?: LeaseClientLike) => Promise<void>;
};

export interface SimulationOrchestratorInput {
  sessionId: string;
  userId: string;
  mode: 'single-step' | 'auto-loop';
}

export interface AutoLoopOptions {
  maxRounds?: number;
  onStep?: (result: SimulationStepResult) => void;
  autoAdvanceToPath?: boolean;
  autoAdvanceToLearning?: boolean;
}

export interface RunFullOptions {
  maxRounds?: number;
  maxMilestones?: number;
  continueOnTaskComplete?: boolean;
  autoAdvanceToPath?: boolean;
  autoAdvanceToLearning?: boolean;
}
