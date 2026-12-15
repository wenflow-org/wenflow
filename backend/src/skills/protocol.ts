/**
 * Skill 协议定义 - EduClaw Gateway
 * 
 * Skill 是能力单元，负责具体执行，可被多个 Agent 复用
 * 所有 Skill 必须遵循此协议
 */

import type { RuntimeEnvelope } from '../services/prompt-lab/envelope-adapter';
import type { ContextEnvelopeV1 } from './context-envelope';

// Skill 分类
export type SkillCategory = 
  | 'parsing'      // 解析类
  | 'generation'   // 生成类
  | 'analysis'     // 分析类
  | 'retrieval'    // 检索类
  | 'computation'; // 计算类

// Skill 工作状态
export type SkillStatus = 'working' | 'placeholder' | 'simplified' | 'mock';

// Skill 定义
export interface SkillDefinition {
  id?: string;
  name: string;
  displayName?: string;
  version: string;
  category: SkillCategory;
  description: string;
  status?: SkillStatus;
  
  // 输入 Schema
  inputSchema: {
    type: 'object';
    properties: Record<string, {
      type: string;
      description?: string;
      required?: boolean;
      default?: unknown;
      /** 枚举取值（如 profile-adaptive-copy 的 view=#187）；协议层只做声明，不参与运行时校验 */
      enum?: (string | number)[];
    }>;
  };
  
  // 输出 Schema
  outputSchema: {
    type: 'object';
    properties: Record<string, {
      type: string;
      description?: string;
    }>;
  };
  
  // 能力标签
  capabilities: string[];
  
  // 依赖的其他 Skill
  dependencies?: string[];
  
  // 端点（如果是远程 Skill）
  endpoint?: string;
  
  // 统计数据
  stats: {
    callCount: number;
    successRate: number;
    avgLatency: number;
  };
}

// Skill 执行请求
export interface SkillExecutionRequest {
  skillName: string;
  input: Record<string, unknown>;
  options?: SkillExecutionOptions;
}

export interface SkillExecutionOptions {
  /** 硬超时（毫秒）。此前只是摆设——executor 从不读取；2026-10-21 起真正生效。 */
  timeout?: number;
  cache?: boolean;
  priority?: 'high' | 'normal' | 'low';
  /** 统一调用上下文 sidecar；不会自动进入 LLM payload。 */
  contextEnvelope?: ContextEnvelopeV1;
  /** 取消信号：注入执行上下文，供底层 LLM 调用（callPrompt → gateway.execute）取消。 */
  abortSignal?: AbortSignal;
  /**
   * 人工审批通过标记。仅在 TOOL_APPROVAL_REQUIRED_SKILLS 命中该 skill 时被检查；
   * 未命中审批名单时不读取。见 skills/tool-execution-hooks.ts。
   */
  approved?: boolean;
  /**
   * 结构化失败：handler 返回 `success:false` 时返回该结果而不是抛异常，
   * 让调用方按业务语义降级。默认 false（保持既有抛错语义）。
   */
  allowStructuredFailure?: boolean;
}

export interface SkillExecutionDebug {
  skillId?: string;
  promptCallId?: string;
  agentId?: string;
  systemPrompt?: string;
  model?: string | null;
  systemPromptVersion?: number | null;
  durationMs?: number;
  cached?: boolean;
  rawModelOutput?: string;
  extractedJson?: string | null;
  userPayload?: string;
  normalizedOutput?: unknown;
  promptDrift?: unknown;
  attempts?: unknown[];
  attemptCount?: number;
  actualRetryCount?: number;
  formatFailureCount?: number;
  parseMode?: string;
  failureType?: string;
  violations?: string[];
  promptVersion?: number;
  requestMessages?: Array<{ role: string; content: string }>;
  structuredOutputValid?: boolean;
  stateChangeReason?: string;
  visibleSignal?: string;
  internalDecision?: string;
  internalConfidence?: number;
  tokenUsage?: {
    prompt?: number;
    completion?: number;
    total?: number;
  } | null;
  finalLlmRequestId?: string | null;
  providerId?: string | null;
}

// Skill 执行结果
export interface SkillExecutionResult<T = unknown> {
  success: boolean;
  output?: T;
  runtimeEnvelope?: RuntimeEnvelope;
  quality?: 'model' | 'fallback' | 'partial' | 'failed' | 'cache';
  /** 调试载荷（rawModelOutput/userPayload/版本号等），由 handler 透传，仅调试链路可见 */
  debug?: SkillExecutionDebug;
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
  duration: number; // ms
  /**
   * @deprecated 兼容字段。canonical 降级标记请写 `quality`
   * （'model' | 'fallback' | 'partial' | 'failed' | 'cache'）；
   * executor 会从 quality 反向派生 cached，新代码不应直接依赖本字段。
   */
  cached?: boolean;
}

// ============ 核心 Skill 输入输出定义 ============

// PDF 解析 Skill
export interface PDFParserInput {
  fileBuffer?: Buffer;
  filePath?: string;
  fileUrl?: string;
  extractImages?: boolean;
  ocrEnabled?: boolean;
}

export interface PDFParserOutput {
  text: string;
  pages: number;
  metadata?: {
    title?: string;
    author?: string;
    subject?: string;
    keywords?: string[];
  };
  structure?: {
    headings: Array<{ level: number; text: string; page: number }>;
    paragraphs: Array<{ text: string; page: number }>;
    images?: Array<{ page: number; description?: string }>;
  };
}

// 文本结构分析 Skill
export interface TextStructureAnalyzerInput {
  text: string;
  detectOutline?: boolean;
  detectChapters?: boolean;
  extractKeywords?: boolean;
}

export interface TextStructureAnalyzerOutput {
  outline?: Array<{
    level: number;
    title: string;
    startIndex: number;
    endIndex: number;
  }>;
  chapters?: Array<{
    title: string;
    content: string;
    startPage?: number;
  }>;
  keywords?: string[];
  summary?: string;
  estimatedReadTime?: number; // 分钟
}

// 时间估算 Skill
export interface TimeEstimatorInput {
  content: string;
  contentType: 'reading' | 'video' | 'exercise' | 'project';
  difficulty?: 'easy' | 'medium' | 'hard';
  userLevel?: 'beginner' | 'intermediate' | 'advanced';
}

export interface TimeEstimatorOutput {
  estimatedMinutes: number;
  breakdown?: {
    reading?: number;
    practice?: number;
    review?: number;
  };
  confidence: number; // 0-1
  factors?: string[]; // 影响因素
}

// 内容生成 Skill
export interface ContentGenerationInput {
  topic: string;
  type: 'explanation' | 'tutorial' | 'exercise' | 'quiz';
  targetLevel: 'beginner' | 'intermediate' | 'advanced';
  style?: 'formal' | 'casual' | 'academic';
  length?: 'short' | 'medium' | 'long';
  context?: string; // 额外上下文
  referenceMaterial?: string; // 参考材料
}

export interface ContentGenerationOutput {
  content: string;
  sections?: Array<{
    title: string;
    content: string;
  }>;
  keyPoints?: string[];
  estimatedTime?: number;
  difficulty?: 'easy' | 'medium' | 'hard';
}

// 测验生成 Skill
export interface QuizGenerationInput {
  topic: string;
  content: string; // 相关内容
  questionCount: number;
  questionTypes: Array<'multiple-choice' | 'short-answer' | 'coding'>;
  difficulty: 'easy' | 'medium' | 'hard';
}

export interface QuizGenerationOutput {
  questions: Array<{
    id: string;
    question: string;
    type: 'multiple-choice' | 'short-answer' | 'coding';
    options?: string[];
    correctAnswer: string;
    explanation: string;
    difficulty: 'easy' | 'medium' | 'hard';
    tags?: string[];
  }>;
  totalScore: number;
  estimatedTime: number; // 分钟
}

// 检索 Skill
export interface RetrievalInput {
  query: string;
  sources?: Array<{
    type: 'file' | 'url' | 'text';
    content: string;
    name?: string;
  }>;
  topK?: number;
  threshold?: number;
}

export interface RetrievalOutput {
  results: Array<{
    content: string;
    score: number;
    source?: string;
    metadata?: Record<string, unknown>;
  }>;
  totalFound: number;
  queryExpansion?: string[];
}

// 答案生成 Skill
export interface AnswerGenerationInput {
  question: string;
  context?: string;
  retrievedContent?: string[];
  userLevel: 'beginner' | 'intermediate' | 'advanced';
  style?: 'socratic' | 'direct' | 'guided';
  maxTokens?: number;
}

export interface AnswerGenerationOutput {
  answer: string;
  confidence: number;
  followUpQuestions?: string[];
  relatedTopics?: string[];
  sources?: string[];
}
