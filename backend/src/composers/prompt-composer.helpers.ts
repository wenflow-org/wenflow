/** prompt-composer 纯辅助函数（为控制主文件行数预算单独拆出）。 */
import { createHash } from 'crypto';
import { logger } from '../utils/logger';
import { supportsVision } from '../config/models.config';
import { messagesHaveImages, type ChatMessageContent } from '../gateway/api-gateway/types';
import { stripVisionImages } from '../utils/vision-content';
import type { SkillPromptOutputMedia } from '../services/skill-registry/skill-prompt-contract';
import { adaptToRuntimeEnvelope } from '../services/prompt-lab/envelope-adapter';
import type { RuntimeContract } from '../services/prompt-lab/runtime-contract';
import { extractJsonObject } from './json-extractor';
import type {
  PromptAttemptTrace,
  PromptCallSpec,
  PromptRawParseResult,
  PromptRuntimeEnvelope,
} from './types';

export function normalizeTokenUsage(usage: unknown) {
  if (!usage || typeof usage !== 'object') return null;
  const record = usage as Record<string, unknown>;
  return {
    prompt: Number.isFinite(Number(record.prompt_tokens)) ? Number(record.prompt_tokens) : undefined,
    completion: Number.isFinite(Number(record.completion_tokens)) ? Number(record.completion_tokens) : undefined,
    total: Number.isFinite(Number(record.total_tokens)) ? Number(record.total_tokens) : undefined,
  };
}

export function readErrorField(error: unknown, key: string): unknown {
  if (error === null || error === undefined) return undefined;
  if (typeof error !== 'object' && typeof error !== 'function') return undefined;
  return (error as Record<string, unknown>)[key];
}

export function enforceVisionCapability(
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: ChatMessageContent }>,
  model: string | undefined,
  meta: { skillId: string; attempt: number }
): Array<{ role: 'system' | 'user' | 'assistant'; content: ChatMessageContent }> {
  if (!messagesHaveImages(messages)) return messages;
  if (supportsVision(String(model || ''))) return messages;
  logger.warn('[callPrompt] 生效模型未声明视觉能力，消息中的图片内容块已省略（文本保留）', {
    ...meta,
    model: model ?? null,
    hint: '如该模型支持图片输入：在 llm-providers.json 声明 "vision": true，并用 npm run vision:probe -- --model=<id> 实测把关',
  });
  return messages.map((message) => (
    Array.isArray(message.content)
      ? { ...message, content: stripVisionImages(message.content) }
      : message
  ));
}

export function defaultParseRawOutput(rawOutput: string, media: SkillPromptOutputMedia): PromptRawParseResult {
  if (media === 'markdown' || media === 'text') {
    const cleaned = rawOutput.trim();
    if (!cleaned) {
      return { parsed: null, extractedJson: null, failureReason: 'response is empty' };
    }
    return { parsed: cleaned, extractedJson: cleaned };
  }
  const basic = extractJsonObject(rawOutput);
  return {
    parsed: basic.parsed,
    extractedJson: basic.extractedJson,
    failureReason: basic.parsed == null
      ? 'response does not contain valid JSON object'
      : undefined,
  };
}

export function stringifyPayload(payload: string | object): string {
  if (typeof payload === 'string') return payload;
  return process.env.PAYLOAD_COMPACT_JSON !== '0'
    ? JSON.stringify(payload)
    : JSON.stringify(payload, null, 2);
}

export function hashPrompt(prompt: string): string {
  return createHash('sha256').update(prompt || '').digest('hex');
}

export function compactAttemptTrace(attempts: PromptAttemptTrace[]): string {
  return JSON.stringify(attempts.map(item => ({
    attempt: item.attempt,
    status: item.status,
    durationMs: item.durationMs,
    llmRequestId: item.llmRequestId,
    transportAttemptCount: item.transportAttemptCount,
    failureReason: item.failureReason,
    violations: item.violations
  })));
}

export async function buildDefaultEnvelope<TInput, TOutput>(
  spec: PromptCallSpec<TInput, TOutput>,
  output: TOutput,
  input: TInput,
  contract: RuntimeContract
): Promise<PromptRuntimeEnvelope> {
  if (spec.mapEnvelope) {
    return spec.mapEnvelope(output, input, contract);
  }
  return adaptToRuntimeEnvelope({
    contract,
    artifact: output,
    phase: contract.businessState.defaultPhase,
    status: 'succeeded',
    isTerminal: contract.businessState.terminalPhases.includes(
      contract.businessState.defaultPhase
    ),
    nextState: contract.contextUpdate.mode === 'none' ? null : null,
  });
}
