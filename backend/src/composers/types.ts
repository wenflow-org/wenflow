export interface PromptDriftInfo {
  driftDetected: boolean;
  codeHash: string;
  dbHash: string;
}

// 与 gateway/api-gateway/context 的 PromptStreamEvent 对齐
import type { PromptStreamEvent } from '../gateway/api-gateway/context';
import type { ChatMessageContent } from '../gateway/api-gateway/types';

export interface PromptCallContext {
  userId?: string;
  sessionId?: string;
  pathId?: string;
  conversationId?: string;
  taskId?: string;
  locale?: {
    language?: string;
    timeZone?: string;
  };
  /** 显式覆盖 ALS 中的 Context Envelope；默认只供投影函数和 telemetry 使用。 */
  contextEnvelope?: import('../skills/context-envelope').ContextEnvelopeV1;
  /**
   * 已完成的对话历史；仅 conversational/turn 类 Skill 应使用。
   * content 支持 OpenAI 兼容内容块数组（2026-10-18 #123）：带图历史以
   * `[{type:'text'},{type:'image_url'}]` 进入请求；生效模型未声明 vision 时由
   * prompt-composer 摘掉图片块并告警（纯文本回退）。
   */
  assistantMessages?: Array<{ role: 'user' | 'assistant'; content: ChatMessageContent }>;
  /**
   * 本轮的显式图片输入（2026-10-18 #123）：非空时最后一条 user 消息改为内容块数组
   * （文本载荷在前、图片依次在后）。url 仅接受 `data:image/*` 与 http(s)。
   * 体积提示：data URL 很大，调用方应先下采样；无有效图片时自动回退纯文本。
   */
  images?: Array<{ url: string; detail?: 'auto' | 'low' | 'high' }>;
  traceId?: string;
  parentExecutionId?: string;
  /** 调用来源，仅用于 Gateway telemetry 与排障。 */
  requestPath?: string;
  /** 显式复用上游预算，避免兼容调用重置重试额度。 */
  retryBudget?: import('../gateway/api-gateway/retry-budget').RetryBudget;
  systemPromptOverride?: string;
  /**
   * 调用点级生成参数覆盖（调用方显式传入的 model/temperature/maxTokens）。
   * 优先级高于 ACTIVE prompt（core params）与路由配置，与调试用 promptRuntimeOverride 同级、按调用合并。
   */
  generationOverride?: {
    model?: string | null;
    temperature?: number | null;
    maxTokens?: number | null;
  };
  /**
   * 流式 opt-in：为 true 且提供 onStream 时，markdown/text 类输出按增量透传；
   * 优先级高于 ALS 中的 streamRequest（请求级意向由 HTTP 路由注入）。
   */
  stream?: boolean;
  /** 流式事件回调（delta/restart/error）；缺省时回退到 ALS streamRequest.onStream */
  onStream?: (event: PromptStreamEvent) => void;
}

export interface PromptAttemptTrace {
  attempt: number;
  rawOutput: string;
  failureReason?: string;
  violations?: string[];
  status?: 'success' | 'validation_failed' | 'transport_failed';
  durationMs?: number;
  llmRequestId?: string;
  transportAttemptCount?: number;
}

export interface PromptDebugTrace<TOutput = unknown> {
  promptCallId: string;
  agentId: string;
  systemPrompt: string;
  systemPromptVersion: number | null;
  userPayload: string;
  rawModelOutput: string;
  extractedJson: string | null;
  normalizedOutput: TOutput | null;
  promptDrift: PromptDriftInfo | null;
  attempts: PromptAttemptTrace[];
  durationMs: number;
  tokenUsage?: {
    prompt?: number;
    completion?: number;
    total?: number;
  } | null;
  finalLlmRequestId?: string | null;
  providerId?: string | null;
  model?: string | null;
}

export interface PromptCallError {
  code: string;
  message: string;
}

// 与 prompt-lab envelope-adapter 对齐（避免 status 等枚举漂移）
export type { RuntimeEnvelope as PromptRuntimeEnvelope } from '../services/prompt-lab/envelope-adapter';
import type { RuntimeContract } from '../services/prompt-lab/runtime-contract';
import type { RuntimeEnvelope } from '../services/prompt-lab/envelope-adapter';
import type { SkillPromptContract } from '../services/skill-registry/skill-prompt-contract';

export interface PromptCallResult<TOutput> {
  success: boolean;
  output?: TOutput;
  /** 统一运行契约 envelope（由 callPrompt 按 runtimeContract 自动映射） */
  runtimeEnvelope?: RuntimeEnvelope;
  error?: PromptCallError;
  debug: PromptDebugTrace<TOutput>;
}

export interface PromptRetryStrategy<TInput> {
  maxAttempts: number;
  /**
   * 传输层有界重试（2026-11-13 修复批 5a，u04 critical 根因）：
   * 网关对流式请求「流已开始即不重试」（executor willRetry 的 !streamStarted 条款），
   * watchdog 中途掐断 = 一击毙命——实证 teaching-turn 97s ATTEMPT_TIMEOUT 直接把
   * 黑盒实验打成整课终局。本预算在 **prompt 层**补重试：重新发起一次完整请求
   * （LLM 调用无副作用，天然幂等），只对网关标记 retryable 的传输类错误生效
   * （caller_abort 除外——请求方已放弃，重试无人收货）。缺省 0 = 行为不变。
   */
  transportMaxRetries?: number;
  onValidationFail?: (params: {
    input: TInput;
    attempt: number;
    rawOutput: string;
    extractedJson: string | null;
    failureReason: string;
    violations?: string[];
  }) => string | null;
}

export interface PromptValidationResult {
  valid: boolean;
  failureReason?: string;
  violations?: string[];
}

export interface PromptRawParseResult {
  parsed: unknown | null;
  extractedJson: string | null;
  failureReason?: string;
  violations?: string[];
}

export interface PromptCallSpec<TInput, TOutput> {
  agentId: string;
  defaultSystemPrompt: string;
  requireActivePrompt?: boolean;
  caller: {
    agentId?: string;
    skillId?: string;
    action?: string;
  };
  buildUserPayload: (
    input: TInput,
    runtime: {
      contextEnvelope: import('../skills/context-envelope').ContextEnvelopeV1;
      runtimeContract: RuntimeContract;
      promptContract: SkillPromptContract;
    }
  ) => string | object;
  /**
   * 仅用于兼容遗留多消息调用。正式 Skill 保持 system + user 的确定性投影，
   * 不应默认使用此扩展点。
   * content 允许 OpenAI 兼容内容块数组（2026-10-18 #123：带图历史以 image_url 块进入请求）。
   */
  buildMessages?: (params: {
    input: TInput;
    systemPrompt: string;
    userPayload: string;
    retryMessage: string | null;
    runtime: {
      contextEnvelope: import('../skills/context-envelope').ContextEnvelopeV1;
      runtimeContract: RuntimeContract;
      promptContract: SkillPromptContract;
    };
  }) => Array<{ role: 'system' | 'user' | 'assistant'; content: ChatMessageContent }>;
  normalizeOutput: (parsed: unknown, input: TInput) => TOutput;
  validateParsedOutput?: (parsed: unknown, input: TInput) => PromptValidationResult;
  /**
   * 软校验：**质量要求**，不阻断主流程。
   * 不通过时带失败原因重试（走 retryStrategy.onValidationFail）；最后一次仍不通过则
   * 按当前输出继续，而不是让整条路径/阶段失败。
   * 适合“该有但缺失不应阻断生成”的检查（如资料引用覆盖度）。
   * 与 validateParsedOutput（硬契约）分开使用。
   */
  softValidateParsedOutput?: (parsed: unknown, input: TInput) => PromptValidationResult;
  /**
   * 契约校验前的容错归一：把模型输出的等价变体收敛为 core fields 声明的规范形态
   * （例如模型把 object[] 字段写成 string[] 时补成 [{ text }]）。
   * 仅作用于 core fields 契约校验；normalizeOutput 仍各自负责最终业务形态。
   */
  coerceParsedForContract?: (parsed: unknown, input: TInput) => unknown;
  /** 覆盖默认 extractJsonObject；用于 goal 等专用结构化解析 */
  parseRawOutput?: (rawOutput: string, input: TInput) => PromptRawParseResult;
  /** ACTIVE/default system 解析后、发请求前再加工（如 field routing supplement） */
  prepareSystemPrompt?: (
    systemPrompt: string,
    input: TInput,
    context: PromptCallContext
  ) => string | Promise<string>;
  /**
   * 将业务输出映射为统一 RuntimeEnvelope。
   * 未提供时 callPrompt 使用 contract 默认 phase 做通用包装。
   */
  mapEnvelope?: (output: TOutput, input: TInput, runtimeContract: RuntimeContract) => RuntimeEnvelope;
  retryStrategy?: PromptRetryStrategy<TInput>;
  /**
   * JSON 输出技能的字段级增量流式透传（如 `'reply'`）：
   * 在上游流式接收 JSON token 期间实时提取该顶层字符串字段并逐字推送 `delta`，
   * 不等待整包 JSON（含所有后台隐藏字段）生成完毕。不改变提示词与 KV 缓存前缀。
   */
  streamJsonField?: string;
  /**
   * 按输入条件延后客户端 delta 透传（上游仍走 SSE 流式，仅跳过边收边发；
   * 用于高泄答案风险回合，待后置防泄硬闸校验通过后再由 emitEarlyReplyDelta 释放）。
   */
  shouldDeferReplyStream?: (input: TInput) => boolean;
}
