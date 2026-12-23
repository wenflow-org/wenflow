/**
 * 统一判定层（Judge Gateway）契约。
 *
 * 与 `types.ts` 的 SystemOne 协议关系：`types.ts` 描述「一次 SystemOne 决策请求/响应」，
 * 本文件描述「一个业务判定」（例如 material-quality / material-fit）如何声明输入构造、
 * 结果解析、运行模式与 provider 策略。业务调用方只依赖本文件 + `judge.service.ts`，
 * 不再各自拼 DecisionRequest、各自决定阈值/降级/重试。
 *
 * 为什么要有这一层（2026-12-16 架构收口）：
 * - provider 协议不统一：此前只有 SystemOne（StartLux/custom），未配置即整条能力失效；
 *   现在 chat-structured 可复用平台已配置的对话模型作为可选/降级 provider；
 * - 调用策略不统一：各门各自 timeout/retry/fail-open/fail-closed，这里收口为 JudgePolicy；
 * - 观测不统一：调用结果统一带 provider/model/latency/reason，门控调用方可直接记遥测。
 */

import type {
  DecisionAnswer,
  DecisionCallOptions,
  DecisionRequest,
} from './types';

export type JudgeProviderId = 'systemone' | 'chat';

/** off=不执行；observe=执行并记录但绝不返回结果给业务；live=结果可影响主链。 */
export type JudgeMode = 'off' | 'observe' | 'live';

export type JudgeStage = 'goal' | 'path' | 'teaching' | 'profile' | 'admin';

export type JudgeFailMode = 'open' | 'closed';

export interface JudgePolicy {
  mode?: JudgeMode;
  /** 顺序即降级链；缺省仅 systemone（需显式配置才会用 chat 兜底）。 */
  providers?: JudgeProviderId[];
  timeoutMs?: number;
  /** 额外重试次数（不含首次）；缺省 0。 */
  retries?: number;
  failMode?: JudgeFailMode;
}

export interface JudgeResponseLike {
  answers: Record<string, DecisionAnswer>;
  model?: string;
  provider?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

export interface JudgeDefinition<TInput = unknown, TOutput = unknown> {
  /** 业务判定 id；同时作为门控遥测/日志中的稳定标识（如 material-quality）。 */
  id: string;
  label: string;
  stage: JudgeStage;
  description?: string;
  policy?: JudgePolicy;
  /** 把业务输入转成 SystemOne 形状的 state/questions；chat provider 会再翻译成 JSON 约束。 */
  buildRequest(input: TInput): DecisionRequest;
  /** 把模型答案解析为业务结果；非法/缺失应答应抛错（由网关按失败处理）。 */
  parse(response: JudgeResponseLike, input: TInput): TOutput;
}

export interface JudgeTraceContext {
  sessionId?: string;
  userId?: string;
  pathId?: string;
}

export interface JudgeCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 运行时覆盖模式（测试/灰度）；缺省读 JudgePolicy / 环境变量。 */
  mode?: JudgeMode;
  /** 运行时覆盖 provider 链（测试/灰度）。 */
  providers?: JudgeProviderId[];
  /** 持久化留痕的归属键（可选；不记录输入原文）。 */
  trace?: JudgeTraceContext;
  /** 测试注入：直接替代 provider 调用；不再经过 SystemOne/chat 配置检查。 */
  decideImpl?: (
    request: DecisionRequest,
    options?: DecisionCallOptions
  ) => Promise<JudgeResponseLike>;
  /** 测试注入：跳过超时计时器。 */
  disableTimeout?: boolean;
}

export type JudgeFailureReason =
  | 'off'
  | 'observe'
  | 'disabled'
  | 'not-configured'
  | 'timeout'
  | 'error';

export interface JudgeOutcome<TOutput = unknown> {
  judgeId: string;
  ok: boolean;
  /** ok=true 时有效（live 模式）。 */
  value?: TOutput;
  /** mode=observe 时保留观测值，调用方不得据此改变主链行为。 */
  observedValue?: TOutput;
  reason?: JudgeFailureReason;
  error?: unknown;
  provider?: string;
  model?: string;
  latencyMs: number;
  attempts: string[];
  mode: JudgeMode;
  failMode: JudgeFailMode;
}
