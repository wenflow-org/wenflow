/**
 * 执行器共享类型（2026-12-14 从 executor.ts 迁出）。
 *
 * 职责边界：只放「执行循环 / 遥测 / 前缀指纹」之间传递的数据形状，不放任何策略或副作用。
 * - RequestResult：一次上游请求（缓冲或流式）的归一化结果；
 * - AttemptRecord：单次 attempt 的落库/日志快照；
 * - WirePrefixFingerprint：实际发出 wire 前缀的指纹（缓存漂移追踪）。
 *
 * 独立成模块的目的：拆出的 policy 模块（错误分类 / 缓存 / 看门狗 / 重试）都依赖这些形状，
 * 但都不能反向 import executor.ts，避免循环依赖。
 */
import type { ChatResponse } from './types';

/** 共享文本截断（错误文案/日志摘要）。放在类型模块是为了让 policy 间单向依赖：不互相 import。 */
export function truncate(value: string, max: number): string {
  const normalized = (value || '').replace(/\s+/g, ' ').trim();
  return normalized.length <= max ? normalized : `${normalized.slice(0, max)}...`;
}

/** 网关 trace id（拆分前后格式不变：gw-<毫秒>-<6 位 base36>） */
export function generateGatewayTraceId(): string {
  return `gw-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
}

export interface WirePrefixFingerprint {
  /** 折叠前全部 role='system' 消息拼接内容的 sha256 前 16 位；无 system 时为 null */
  wireSystemHash: string | null;
  /** 实际发给上游的首条消息（role + 内容）sha256 前 16 位；用于观测同会话首条消息是否发生漂移 */
  wireHeadHash: string | null;
  /** 实际发给上游的首条消息角色（折叠时若 assistant 排在前面会暴露跨会话共享受阻） */
  wireHeadRole: string | null;
  /** 本次请求是否将 system 折叠进了 user */
  wireFolded: boolean;
}

export interface RequestResult {
  response: ChatResponse;
  statusCode: number;
  providerRequestId?: string;
  responseBytes: number;
  resolvedModel: string;
  wirePrefix?: WirePrefixFingerprint;
}

export type AttemptExecutionMode = 'stream' | 'buffered';

export interface AttemptRecord {
  attempt: number;
  startedAt: Date;
  completedAt: Date;
  durationMs: number;
  statusCode?: number;
  success: boolean;
  retryable?: boolean;
  willRetry: boolean;
  errorCategory?: string;
  errorCode?: string;
  errorMessage?: string;
  response?: ChatResponse;
  providerRequestId?: string;
  responseBytes?: number;
  resolvedModel: string;
  backoffMs?: number;
  retryAfterMs?: number;
  /** 本次尝试的传输模式：流式（上游 SSE）或缓冲（完整 JSON） */
  executionMode: AttemptExecutionMode;
  /** 实际发出请求的 wire 前缀指纹（用于前缀漂移追踪） */
  wirePrefix?: WirePrefixFingerprint;
}
