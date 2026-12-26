import { createHash, randomUUID } from 'crypto';
import { getAPIGateway } from '../gateway/api-gateway';
import { getRequestContext } from '../gateway/api-gateway/context';
import { agentConfigService } from '../services/agents/agent-config.service';
import { telemetryWriter } from '../services/metrics/telemetry-writer.service';
import { logger } from '../utils/logger';
import { consumeLogicalRetry } from '../gateway/api-gateway/retry-budget';
import {
  createRuntimeRetryBudget,
  getEffectiveLogicalRetryLimit
} from '../services/agents/reliability-settings.service';
import { detectPromptDrift } from './drift-detector';
import { extractJsonObject } from './json-extractor';
import { JsonStringFieldStreamer, isJsonFieldStreamEnabled } from './json-field-streamer';
import {
  PromptCallContext,
  PromptCallResult,
  PromptCallSpec,
  PromptAttemptTrace,
  PromptRawParseResult,
  PromptRuntimeEnvelope,
} from './types';
import { resolveEffectiveRuntimeContract } from '../services/prompt-lab/resolve-runtime-contract';
import { resolveEffectivePromptContract } from '../services/prompt-lab/resolve-prompt-contract';
import { adaptToRuntimeEnvelope } from '../services/prompt-lab/envelope-adapter';
import { validateSkillOutputFields } from '../services/skill-registry/skill-output-validator';
import type { RuntimeContract } from '../services/prompt-lab/runtime-contract';
import { resolveLlmCallParams } from '../services/agents/resolve-llm-call-params';
import { getRoutingSnapshotHash } from '../services/prompt-composer';
import { supportsVision } from '../config/models.config';
import { messagesHaveImages, type ChatMessageContent, type ChatResponse } from '../gateway/api-gateway/types';
import { buildVisionContent, stripVisionImages } from '../utils/vision-content';
import type { SkillPromptOutputMedia } from '../services/skill-registry/skill-prompt-contract';
import {
  mergeContextEnvelopes,
  normalizeContextEnvelope,
  withContextMode,
} from '../skills/context-envelope';
import { normalizeTokenUsage, readErrorField } from './prompt-composer.helpers';

/**
 * 视觉能力护栏（2026-10-18 #123）：生效模型未声明 `vision` 时，把消息里的图片块摘掉
 * （文本保留 = 纯文本回退），并留下可检索的告警。
 *
 * 为什么放在 prompt 层而不是只靠网关硬闸门：网关只能"拒绝整条请求"，
 * 而课堂配图随历史回流属于**可选上下文**——模型无视觉时应退化成无图课堂继续跑，
 * 而不是把教学链路打挂（issue #123 验收③的"运行被拦下"由网关硬闸门覆盖：
 * 任何仍带图的请求打到未声明模型都会被明确拒绝，见 executor.assertVisionAllowed）。
 */
function enforceVisionCapability(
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

/**
 * 默认原始输出解析。JSON media 走 extractJsonObject；
 * markdown/text media 按契约直接透传原始文本（extractedJson 字段复用为提取负载）。
 */
function defaultParseRawOutput(rawOutput: string, media: SkillPromptOutputMedia): PromptRawParseResult {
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

function stringifyPayload(payload: string | object): string {
  if (typeof payload === 'string') return payload;
  // 紧凑序列化（默认启用；PAYLOAD_COMPACT_JSON=0 回退 pretty-print）：
  // pretty 仅为人可读，对模型语义等价，但缩进/换行会让全链输入多 15~30% token。
  return process.env.PAYLOAD_COMPACT_JSON !== '0'
    ? JSON.stringify(payload)
    : JSON.stringify(payload, null, 2);
}

function hashPrompt(prompt: string): string {
  return createHash('sha256').update(prompt || '').digest('hex');
}

function compactAttemptTrace(attempts: PromptAttemptTrace[]): string {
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

async function buildDefaultEnvelope<TInput, TOutput>(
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

export async function callPrompt<TInput, TOutput>(
  spec: PromptCallSpec<TInput, TOutput>,
  input: TInput,
  context: PromptCallContext = {}
): Promise<PromptCallResult<TOutput>> {
  const requestContext = getRequestContext();
  const promptCallId = `pcl_${randomUUID()}`;
  const requestRuntimeOverride = requestContext.promptRuntimeOverride || {};
  const callOverride = context.generationOverride || {};
  // 调用点级显式参数（generationOverride）与请求级调试覆盖合并，调用点更具体优先；
  // 统一归一为 promptRuntimeOverride 的字段命名（modelOverride/temperatureOverride/maxTokensOverride）
  const runtimeOverride = {
    ...requestRuntimeOverride,
    ...(callOverride.model !== undefined ? { modelOverride: callOverride.model } : {}),
    ...(callOverride.temperature !== undefined ? { temperatureOverride: callOverride.temperature } : {}),
    ...(callOverride.maxTokens !== undefined ? { maxTokensOverride: callOverride.maxTokens } : {}),
  };
  const systemPromptOverride = runtimeOverride.systemPromptOverride || context.systemPromptOverride;
  // A/B 变体分流键（2026-10-01）：优先 userId（同人稳定命中），评测/无用户上下文时退化到
  // conversationId/pathId；全缺 → 不传（取基线）。variantOverride 供评测钉住变体（对照波次/试跑）。
  const variantSelectionKey = context.userId || requestContext.userId
    || context.conversationId || requestContext.conversationId
    || context.pathId || requestContext.pathId || null;
  const promptConfig = await agentConfigService.getActivePrompt(spec.agentId, {
    selectionKey: variantSelectionKey,
    variantOverride: runtimeOverride.variantOverride ?? null,
  });
  const { contract: runtimeContract } = await resolveEffectiveRuntimeContract(spec.agentId, promptConfig);
  const { contract: promptContract } = await resolveEffectivePromptContract(
    spec.agentId,
    promptConfig,
    { runtimeContract }
  );

  // code-only skill 不允许进入 LLM 调用链；lint/seed 已拦截，此处为运行时防线
  if (promptContract.executionMode === 'code-only') {
    const errorCode = `${spec.agentId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_CODE_ONLY_SKILL`;
    const message = `Skill ${spec.agentId} declares executionMode=code-only and must not enter the LLM prompt chain`;
    await telemetryWriter.createPromptCall({
      id: promptCallId,
      agentId: spec.agentId,
      systemPromptVersion: null,
      systemPromptVariant: null,
      systemPromptHash: hashPrompt(''),
      userPayload: '',
      rawModelOutput: null,
      extractedJson: null,
      normalizedOutput: null,
      success: false,
      errorCode,
      errorMessage: message,
      promptDrift: false,
      durationMs: 0,
      pathId: context.pathId || requestContext.pathId || null,
      userId: context.userId || requestContext.userId || null,
      sessionId: context.sessionId || requestContext.sessionId || null,
      conversationId: context.conversationId || requestContext.conversationId || null,
      traceId: context.traceId || requestContext.traceId || null,
      parentExecutionId: context.parentExecutionId || requestContext.executionLogId || null,
      promptAttemptCount: 0,
      llmRequestCount: 0,
      failureStage: 'prompt_resolution',
      attemptTrace: '[]'
    });
    return {
      success: false,
      error: { code: errorCode, message },
      debug: {
        promptCallId, agentId: spec.agentId, systemPrompt: '', systemPromptVersion: null, userPayload: '',
        rawModelOutput: '', extractedJson: null, normalizedOutput: null,
        promptDrift: null, attempts: [], durationMs: 0, tokenUsage: null,
        finalLlmRequestId: null, providerId: null, model: null,
      },
    };
  }

  // envelope 不一致时以 runtimeContract 为权威映射基准；lint/seed 已硬失败，运行时降级为告警
  if (promptContract.output.envelope !== runtimeContract.outputEnvelope) {
    logger.warn(
      `[callPrompt] ${spec.agentId} promptContract.output.envelope=${promptContract.output.envelope} 与 runtimeContract.outputEnvelope=${runtimeContract.outputEnvelope} 不一致，以 runtimeContract 为准`
    );
  }

  const contextEnvelope = withContextMode(
    mergeContextEnvelopes(
      requestContext.contextEnvelope,
      context.contextEnvelope,
      normalizeContextEnvelope({
        principal: { userId: context.userId || requestContext.userId },
        session: {
          sessionId: context.sessionId || requestContext.sessionId,
          conversationId: context.conversationId || requestContext.conversationId,
          pathId: context.pathId || requestContext.pathId,
          taskId: context.taskId || requestContext.taskId,
        },
        locale: context.locale || requestContext.locale,
      })
    ),
    runtimeContract.contextMode
  );
  const userPayload = stringifyPayload(spec.buildUserPayload(input, {
    contextEnvelope,
    runtimeContract,
    promptContract,
  }));
  const sessionId = context.sessionId || contextEnvelope.session?.sessionId || requestContext.sessionId || null;
  const pathId = context.pathId || contextEnvelope.session?.pathId || requestContext.pathId || null;
  const conversationId = context.conversationId
    || contextEnvelope.session?.conversationId
    || requestContext.conversationId
    || null;
  const taskId = context.taskId || contextEnvelope.session?.taskId || requestContext.taskId || null;
  const traceId = context.traceId || requestContext.traceId || null;
  const parentExecutionId = context.parentExecutionId || requestContext.executionLogId || null;
  const retryBudget = context.retryBudget
    || requestContext.retryBudget
    || await createRuntimeRetryBudget();
  const currentSkillLogicalRetryLimit = requestContext.logicalRetryLimit
    ?? await getEffectiveLogicalRetryLimit(
      requestContext.skillId,
      retryBudget.limits.maxLogicalRetries
    );
  const logicalRetryLimit = Math.min(
    retryBudget.limits.maxLogicalRetries,
    currentSkillLogicalRetryLimit
  );
  let localLogicalRetries = 0;

  if (spec.requireActivePrompt && !systemPromptOverride?.trim() && !promptConfig?.systemPrompt?.trim()) {
    const errorCode = `${spec.agentId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_PROMPT_MISSING`;
    await telemetryWriter.createPromptCall({
      id: promptCallId,
      agentId: spec.agentId,
      systemPromptVersion: null,
      systemPromptVariant: null,
      systemPromptHash: hashPrompt(''),
      userPayload,
      rawModelOutput: null,
      extractedJson: null,
      normalizedOutput: null,
      success: false,
      errorCode,
      errorMessage: `Missing active prompt for ${spec.agentId}`,
      promptDrift: false,
      durationMs: 0,
       pathId,
      userId: context.userId || requestContext.userId || null,
      sessionId: context.sessionId || requestContext.sessionId || null,
       conversationId,
      traceId,
      parentExecutionId,
      promptAttemptCount: 0,
      llmRequestCount: 0,
      failureStage: 'prompt_resolution',
      attemptTrace: '[]'
    });
    return {
      success: false,
      error: { code: errorCode, message: `Missing active prompt for ${spec.agentId}` },
      debug: {
        promptCallId, agentId: spec.agentId, systemPrompt: '', systemPromptVersion: null, userPayload,
        rawModelOutput: '', extractedJson: null, normalizedOutput: null,
        promptDrift: null, attempts: [], durationMs: 0, tokenUsage: null,
        finalLlmRequestId: null, providerId: null, model: null,
      },
    };
  }

  let systemPrompt = systemPromptOverride || promptConfig?.systemPrompt || spec.defaultSystemPrompt;
  if (spec.prepareSystemPrompt) {
    systemPrompt = await spec.prepareSystemPrompt(systemPrompt, input, context);
  }
  // prompt 漂移检测（2026-12-09 收口）：只在「调用点没有自带 system prompt」时才有意义。
  //
  // 为什么：drift 的语义是「代码侧默认 prompt 与 DB ACTIVE 不一致 → 线上可能跑的不是发布版」。
  // 一旦调用点提供 systemPromptOverride，实际发给模型的是 override，代码默认 prompt 根本不参与
  // 请求——此时再拿 `spec.defaultSystemPrompt` 去比 DB，只会产出一条结构上恒假的漂移记录。
  // 实证：teaching-board-design 的默认 prompt 是「DB 正文剥掉 mode 标记 + 拼图型契约」的派生版，
  // 与 DB 原文永远不相等，于是 107 次调用全部被记成 drift，健康中心「运行时漂移」长期挂着它。
  const promptDrift = systemPromptOverride
    ? null
    : detectPromptDrift(spec.defaultSystemPrompt, promptConfig?.systemPrompt || null);
  const systemPromptHash = hashPrompt(systemPrompt);
  // 路由表快照指纹：admin 改 routings 后 hash 变化（≤30s），让按 version/coreHash 归因的分析
  // 能识别"prompt 变了但版本没变"的场景（版本追踪盲区补强）
  let routingContextHash: string | null = null;
  if (spec.caller?.skillId && typeof getRoutingSnapshotHash === 'function') {
    routingContextHash = await getRoutingSnapshotHash(spec.caller.skillId).catch(() => null);
  }
  const attempts: PromptAttemptTrace[] = [];
  const gateway = getAPIGateway();
  // 请求形态层（默认全流）：所有 LLM 调用一律以流式请求发出（上游 SSE，更早收到首字节），
  // 网关在流结束时合成完整 ChatResponse，JSON 整体校验、逻辑重试与遥测语义不变。
  // 可通过 context.stream === false 显式禁用（如连通性探测等不需要的场景）。
  // delta 逐字透传层：仅当调用方注入流式意向（context.stream=true 或请求级 streamRequest.enabled）
  // 且输出 media 为 markdown/text 时，才挂 onStreamChunk 把增量转发给客户端；
  // 同请求内首个 delta 调用消费 streamRequest.consumed，后续调用自动降级为整包。
  const streamRequest = requestContext.streamRequest;
  const streamOnStream = context.onStream ?? streamRequest?.onStream;
  const streamRequested = context.stream !== false;
  const streamJsonField = typeof spec.streamJsonField === 'string'
    && spec.streamJsonField.trim().length > 0
    && isJsonFieldStreamEnabled()
    ? spec.streamJsonField.trim()
    : null;
  const isJsonFieldStreaming = promptContract.output.media === 'json' && Boolean(streamJsonField);
  const deferReplyStream = typeof spec.shouldDeferReplyStream === 'function'
    && spec.shouldDeferReplyStream(input) === true;
  const streamDeltaEligible = streamRequested
    && !deferReplyStream
    && typeof streamOnStream === 'function'
    && (context.stream === true || streamRequest?.enabled === true)
    && streamRequest?.consumed !== true
    && (
      promptContract.output.media === 'markdown'
      || promptContract.output.media === 'text'
      || isJsonFieldStreaming
    );
  if (streamDeltaEligible && streamRequest) {
    // 本请求内首个支持 delta 透传的调用消费通道；同请求的后续调用自动降级整包
    streamRequest.consumed = true;
  }
  const startTime = Date.now();
  let lastRaw = '';
  let lastExtractedJson: string | null = null;
  let lastFailureReason = 'Unknown failure';
  let lastViolations: string[] | undefined;
  let lastLlmRequestId: string | null = null;
  let lastProviderId: string | null = null;
  let lastModel: string | null = null;
  let llmRequestCount = 0;
  // 生成参数单一解析：generationOverride → ACTIVE prompt（core params）→ route（model config）
  const generationResolution = await resolveLlmCallParams({
    skillId: spec.caller?.skillId,
    agentId: spec.caller?.agentId,
    // 与网关主链路同源的用户维度：user-provider（用户自有模型）路由身份才能进 route 回退，
    // 否则 request.model 会带平台默认模型覆盖掉用户路由（2026-10-02 VL 分组 A/B 实测）
    userId: runtimeOverride.routingUserIdOverride || context.userId || requestContext.userId,
    promptConfig,
    runtimeOverride: {
      model: runtimeOverride.modelOverride,
      temperature: runtimeOverride.temperatureOverride,
      maxTokens: runtimeOverride.maxTokensOverride,
    },
  });
  const currentMaxTokens = generationResolution.maxTokens;
  // max_tokens 已由 resolve-llm-call-params 统一抬到 128k 全局下限（2026-09-03 定案）；
  // 重试时不再将 maxTokens ×2 放大（见 validation_failed 分支注释），故无需 tokenCeiling 上界。
  // 最大尝试次数：skill 级 maxAttempts（admin 可配）优先；未配时 json 媒介默认 2，其余 1。
  // 再受平台/技能逻辑重试预算与 5 次硬上限夹一次——admin 调小立即生效，调大也不会越过预算。
  const codeMaxAttempts = spec.retryStrategy?.maxAttempts
    || (promptContract?.output?.media === 'json' ? 2 : 1);
  const maxAttempts = Math.max(
    1,
    Math.min(generationResolution.maxAttempts ?? codeMaxAttempts, 5, logicalRetryLimit + 1)
  );
  // 传输层有界重试预算（修复批 5a）：在 maxAttempts（逻辑/校验重试）之外，允许对
  // 网关标记 retryable 的传输类错误整请求重试 N 次。缺省 0 = 行为与历史完全一致。
  const transportMaxRetries = Math.max(0, Math.min(Number(spec.retryStrategy?.transportMaxRetries) || 0, 2));
  const totalAttempts = maxAttempts + transportMaxRetries;
  let lastAttemptWasTransportRetry = false;

  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    const isTransportRetry = lastAttemptWasTransportRetry;
    lastAttemptWasTransportRetry = false;
    if (attempt > 1 && !isTransportRetry) {
      if (localLogicalRetries >= logicalRetryLimit) {
        retryBudget.exhaustedBy = 'logical-retries';
        lastFailureReason = 'Prompt logical retry budget exhausted';
        break;
      }
      if (!consumeLogicalRetry(retryBudget)) {
        lastFailureReason = 'Prompt logical retry budget exhausted';
        break;
      }
      localLogicalRetries += 1;
    }
    const attemptStartedAt = Date.now();
    // 逻辑重试重新生成：仅在已向客户端透传 delta 时发 restart，清空已显示内容避免新旧拼接
    if (attempt > 1 && streamDeltaEligible) {
      if (streamRequest) streamRequest.replyStreamed = false;
      streamOnStream?.({ type: 'restart', attempt });
    }
    const jsonFieldStreamer = isJsonFieldStreaming && streamDeltaEligible && streamJsonField
      ? new JsonStringFieldStreamer(streamJsonField)
      : null;
    const retryNotice = attempt > 1 && spec.retryStrategy?.onValidationFail
      ? spec.retryStrategy.onValidationFail({
          input,
          attempt,
          rawOutput: lastRaw,
          extractedJson: lastExtractedJson,
          failureReason: lastFailureReason,
          violations: lastViolations,
        })
      : null;
    const retryMessage = retryNotice && lastViolations?.length
      ? `${retryNotice}\n\n校验问题：\n${lastViolations.map(violation => `- ${violation}`).join('\n')}`
      : retryNotice;
    const messages = spec.buildMessages
      ? spec.buildMessages({
          input,
          systemPrompt,
          userPayload,
          retryMessage,
          runtime: { contextEnvelope, runtimeContract, promptContract },
        })
      : [
          { role: 'system' as const, content: systemPrompt },
          ...(Array.isArray(context.assistantMessages)
            ? context.assistantMessages.map((message) => ({ role: message.role as 'user' | 'assistant', content: message.content }))
            : []),
          {
            role: 'user' as const,
            // 显式图片输入（#123）：有图 → 内容块数组（载荷文本在前、图片在后）；无图 → 纯文本（回退）
            content: buildVisionContent(
              retryMessage ? `${userPayload}\n\n${retryMessage}` : userPayload,
              context.images,
              { label: '本轮输入图片', context: spec.agentId }
            ),
          },
        ];
    // 视觉能力护栏（2026-10-18 #123）：生效模型未声明 vision 时，消息里的图片块**摘掉**
    // （文本保留，纯文本回退）并告警。网关是硬闸门（带图请求打到未声明模型直接拒绝），
    // 这里做的是"可选上下文"的优雅降级：课堂配图随历史回流这类场景，模型无视觉时
    // 应退成无图课堂，而不是把整条教学链路打挂。
    const visionCheckedMessages = enforceVisionCapability(messages, generationResolution.model, {
      skillId: spec.agentId,
      attempt,
    });

    let response: ChatResponse;
    try {
      llmRequestCount += 1;
      // 单一读路径：override → ACTIVE prompt → route（executor 仅在 route 缺失时兜底）
      const llmParams = {
        request: {
          model: generationResolution.model,
          temperature: generationResolution.temperature,
          // topP 已在 resolve-llm-call-params 按 runtime → skill → prompt → code → route 解析；
          // 不透传等于「配置了但从不生效」。undefined 时 JSON 序列化自然省略，不改变默认行为。
          top_p: generationResolution.topP,
          max_tokens: currentMaxTokens ?? generationResolution.maxTokens,
        },
      };
      // 结构化输出（2026-10-02）：仅 json 媒介技能附 response_format（解码层强制 JSON）。
      // markdown/text 媒介绝不附（会把自由文本技能摁成 JSON）；'none' 不附，行为不变。
      const responseFormat = generationResolution.responseFormat === 'json_object'
        && promptContract?.output?.media === 'json'
        ? { type: 'json_object' as const }
        : undefined;
      response = await gateway.execute({
        messages: visionCheckedMessages,
        ...llmParams.request,
        ...(responseFormat ? { response_format: responseFormat } : {}),
        stream: streamRequested,
      }, spec.caller, {
        userId: runtimeOverride.routingUserIdOverride || context.userId,
        traceId: traceId || undefined,
        parentExecutionId: parentExecutionId || undefined,
         rootExecutionId: requestContext.rootExecutionId,
         sessionId: sessionId || undefined,
         conversationId: conversationId || undefined,
         pathId: pathId || undefined,
         taskId: taskId || undefined,
          locale: contextEnvelope.locale,
          requestPath: context.requestPath,
         promptCallId,
        promptAttemptNo: attempt,
        retryBudget,
        ...(streamDeltaEligible
          ? {
              onStreamChunk: jsonFieldStreamer
                ? (delta: string) => {
                    jsonFieldStreamer.feed(delta, (text: string) => {
                      if (streamRequest) streamRequest.replyStreamed = true;
                      streamOnStream?.({ type: 'delta', text });
                    });
                  }
                : (delta: string) => streamOnStream?.({ type: 'delta', text: delta }),
            }
          : {}),
      });
    } catch (error) {
      const failureReason = error instanceof Error ? error.message : String(error);
      const errorCodeValue = readErrorField(error, 'code');
      const errorCode = typeof errorCodeValue === 'string' ? errorCodeValue : `${spec.agentId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_TRANSPORT_FAILED`;
      const llmRequestIdValue = readErrorField(error, 'llmRequestId');
      lastLlmRequestId = typeof llmRequestIdValue === 'string' ? llmRequestIdValue : lastLlmRequestId;
      const providerIdValue = readErrorField(error, 'providerId');
      lastProviderId = typeof providerIdValue === 'string' ? providerIdValue : lastProviderId;
      const modelValue = readErrorField(error, 'model');
      lastModel = typeof modelValue === 'string' ? modelValue : lastModel;
      const attemptCountValue = readErrorField(error, 'attemptCount');
      attempts.push({
        attempt,
        rawOutput: '',
        failureReason,
        status: 'transport_failed',
        durationMs: Date.now() - attemptStartedAt,
        llmRequestId: lastLlmRequestId || undefined,
        transportAttemptCount: Number.isFinite(Number(attemptCountValue))
          ? Number(attemptCountValue)
          : undefined
      });
      // 传输层有界重试（修复批 5a）：网关对流式请求「流已开始即不重试」，watchdog 中途掐断
      // 原是一击毙命（u04 实证：teaching-turn 97s ATTEMPT_TIMEOUT → 整课终局）。此处按
      // spec.retryStrategy.transportMaxRetries 重新发起一次完整请求——LLM 调用无副作用，
      // 天然幂等；只认网关标记 retryable 且非 caller_abort 的错误（请求方已放弃则重试无人收货）。
      // 计数含本次：transportMaxRetries=1 → 至多两次 transport_failed，第二次直接走终局路径。
      const transportRetryable = readErrorField(error, 'retryable') === true
        && String(readErrorField(error, 'category') || '') !== 'caller_abort';
      const transportFailuresUsed = attempts.filter((entry) => entry.status === 'transport_failed').length;
      if (transportRetryable && transportFailuresUsed <= transportMaxRetries && attempt < totalAttempts && !requestContext.abortSignal?.aborted) {
        logger.warn('[callPrompt] 传输层可重试失败，按 transportMaxRetries 预算重试', {
          agentId: spec.agentId,
          attempt,
          transportFailuresUsed,
          transportMaxRetries,
          errorCode,
          failureReason: failureReason.slice(0, 200),
        });
        const abortedDuringWait = await new Promise<boolean>((resolve) => {
          const signal = requestContext.abortSignal;
          if (signal?.aborted) {
            resolve(true);
            return;
          }
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve(false);
          }, 1500 * transportFailuresUsed);
          const onAbort = () => {
            clearTimeout(timer);
            resolve(true);
          };
          signal?.addEventListener('abort', onAbort, { once: true });
        });
        if (!abortedDuringWait) {
          lastAttemptWasTransportRetry = true;
          continue;
        }
      }
      await telemetryWriter.createPromptCall({
        id: promptCallId,
        agentId: spec.agentId,
        systemPromptVersion: systemPromptOverride ? null : promptConfig?.version || null,
        systemPromptVariant: systemPromptOverride ? null : (promptConfig?.variant ?? null),

        systemPromptHash,
        userPayload,
        rawModelOutput: lastRaw || null,
        extractedJson: lastExtractedJson,
        normalizedOutput: null,
        success: false,
        errorCode,
        errorMessage: failureReason,
        promptDrift: !!promptDrift?.driftDetected,
        durationMs: Date.now() - startTime,
         pathId,
        userId: context.userId || requestContext.userId || null,
      sessionId: context.sessionId || requestContext.sessionId || null,
         conversationId,
        traceId,
        parentExecutionId,
        promptAttemptCount: attempt,
        llmRequestCount,
        finalLlmRequestId: lastLlmRequestId,
        failureStage: 'transport',
        attemptTrace: compactAttemptTrace(attempts),
        providerId: lastProviderId,
        model: lastModel
      });
      throw error;
    }

    const gatewayMetadata = response._gatewayMetadata;
    lastLlmRequestId = gatewayMetadata?.llmRequestId || null;
    lastProviderId = gatewayMetadata?.providerId || null;
    lastModel = gatewayMetadata?.resolvedModel || response.model || null;
    const rawModelOutput = response.choices?.[0]?.message?.content || '';
    const extracted: PromptRawParseResult = spec.parseRawOutput
      ? spec.parseRawOutput(rawModelOutput, input)
      : defaultParseRawOutput(rawModelOutput, promptContract.output.media);
    lastRaw = rawModelOutput;
    lastExtractedJson = extracted.extractedJson;

    if (!extracted.extractedJson || extracted.parsed === null) {
      lastFailureReason = extracted.failureReason || 'response does not contain valid JSON object';
      lastViolations = Array.isArray(extracted.violations) && extracted.violations.length
        ? [...extracted.violations]
        : [lastFailureReason];
      attempts.push({
        attempt, rawOutput: rawModelOutput, failureReason: lastFailureReason,
        violations: lastViolations,
        status: 'validation_failed', durationMs: Date.now() - attemptStartedAt,
        llmRequestId: lastLlmRequestId || undefined,
        transportAttemptCount: gatewayMetadata?.attemptCount
      });
      // 长度截断（reasoning 白烧会占满 max_tokens）时**不再**翻倍 maxTokens 整包重跑：
      // 保持原上限重试一次即可——翻倍只会让重试时思考烧更多 token、首字更慢（2026-09 审计定案）
      // 修复批 5a：逻辑/校验重试只许花 maxAttempts 预算——transportMaxRetries 引入后
      // totalAttempts 可能 > maxAttempts，裸 continue 会把校验重试漏进传输预算轮次。
      if (attempt < maxAttempts) continue;
      break;
    }

    const validation = spec.validateParsedOutput
      ? spec.validateParsedOutput(extracted.parsed, input)
      : { valid: true as const };
    if (!validation.valid) {
      lastFailureReason = validation.failureReason || 'parsed output validation failed';
      lastViolations = Array.isArray(validation.violations) && validation.violations.length
        ? [...validation.violations]
        : [lastFailureReason];
      attempts.push({
        attempt, rawOutput: rawModelOutput, failureReason: lastFailureReason,
        violations: lastViolations,
        status: 'validation_failed', durationMs: Date.now() - attemptStartedAt,
        llmRequestId: lastLlmRequestId || undefined,
        transportAttemptCount: gatewayMetadata?.attemptCount
      });
      // 同上（修复批 5a）：校验重试不越 maxAttempts 预算
      if (attempt < maxAttempts) continue;
      break;
    }

    // P3 试点：core fields 声明契约校验（skill 领域校验通过后追加；
    // delta 语义按 core 文件 deltaOutput 判定，File-as-Truth，不受 ACTIVE metadata 影响）。
    // 校验前先做 skill 提供的容错归一（模型把 object[] 写成 string[] 等等价变体），
    // 避免因表述差异整轮失败——最终业务形态仍由 normalizeOutput 决定。
    const contractParsed = spec.coerceParsedForContract
      ? spec.coerceParsedForContract(extracted.parsed, input)
      : extracted.parsed;
    const fieldsValidation = await validateSkillOutputFields(
      spec.agentId,
      contractParsed
    );
    if (fieldsValidation?.unknownKeys?.length) {
      // 表外键只是「fields 表没声明」，不代表无害，更不能删：多处下游（time_dimensions、
      // needsMaterial、motivation_signal）就是靠这些透传键工作。这里只记一条观测日志，不重试也不改数据。
      logger.info('[callPrompt] fields 表未声明但模型输出的键（已保留）', {
        agentId: spec.agentId,
        attempt,
        unknownKeys: fieldsValidation.unknownKeys,
      });
    }
    if (fieldsValidation && !fieldsValidation.valid) {
      lastFailureReason = `fields contract violation: ${fieldsValidation.issues
        .map((issue) => `${issue.field}(${issue.code}:${issue.expected})`)
        .join('; ')}`;
      lastViolations = [lastFailureReason];
      attempts.push({
        attempt, rawOutput: rawModelOutput, failureReason: lastFailureReason,
        violations: lastViolations,
        status: 'validation_failed', durationMs: Date.now() - attemptStartedAt,
        llmRequestId: lastLlmRequestId || undefined,
        transportAttemptCount: gatewayMetadata?.attemptCount
      });
      // 同上（修复批 5a）：校验重试不越 maxAttempts 预算
      if (attempt < maxAttempts) continue;
      break;
    }

    // 软校验（质量要求）：不通过时带反馈重试；最后一次仍不通过则按当前输出继续。
    // 与上面的硬契约分开：资料引用覆盖度这类“该有但缺失”不应让整条路径失败。
    const softValidation = spec.softValidateParsedOutput
      ? spec.softValidateParsedOutput(contractParsed, input)
      : { valid: true as const };
    if (!softValidation.valid) {
      lastFailureReason = softValidation.failureReason || 'parsed output soft validation failed';
      lastViolations = Array.isArray(softValidation.violations)
        ? [...softValidation.violations]
        : [lastFailureReason];
      if (attempt < maxAttempts) {
        attempts.push({
          attempt, rawOutput: rawModelOutput, failureReason: lastFailureReason,
          violations: lastViolations,
          status: 'validation_failed', durationMs: Date.now() - attemptStartedAt,
          llmRequestId: lastLlmRequestId || undefined,
          transportAttemptCount: gatewayMetadata?.attemptCount
        });
        continue;
      }
      logger.warn('[callPrompt] 软校验最后一次仍未通过，按当前输出继续', {
        agentId: spec.agentId,
        attempt,
        failureReason: lastFailureReason,
        violations: lastViolations,
      });
    }

    // 用归一后的形态（contractParsed）而非原始 parsed：coerceParsedForContract 的语义是
    // "把等价变体收敛到契约形态"，落库/下游消费必须拿到收敛后的结果，否则会出现
    // "校验通过但落库仍是别名字段"的静默断链（2026-09-22 path-kc-mapping：kcIds/type 落库、下游读 linkedKCs/relation 读空）。
    // 未声明 coerceParsedForContract 的 skill 中，contractParsed === extracted.parsed，行为不变。
    const normalizedOutput = spec.normalizeOutput(contractParsed, input);
    const runtimeEnvelope = await buildDefaultEnvelope(spec, normalizedOutput, input, runtimeContract);
    const durationMs = Date.now() - startTime;
    const tokenUsage = normalizeTokenUsage(response.usage);
    attempts.push({
      attempt, rawOutput: rawModelOutput, status: 'success',
      durationMs: Date.now() - attemptStartedAt,
      llmRequestId: lastLlmRequestId || undefined,
      transportAttemptCount: gatewayMetadata?.attemptCount
    });
    await telemetryWriter.createPromptCall({
      id: promptCallId,
      agentId: spec.agentId,
      systemPromptVersion: systemPromptOverride ? null : promptConfig?.version || null,
      systemPromptVariant: systemPromptOverride ? null : (promptConfig?.variant ?? null),

      systemPromptHash,
      userPayload,
      rawModelOutput,
      extractedJson: extracted.extractedJson,
      normalizedOutput: JSON.stringify(normalizedOutput),
      success: true,
      promptDrift: !!promptDrift?.driftDetected,
      routingContextHash,
      durationMs,
      tokenUsage: JSON.stringify(tokenUsage),
       pathId,
      userId: context.userId || requestContext.userId || null,
      sessionId: context.sessionId || requestContext.sessionId || null,
       conversationId,
      traceId,
      parentExecutionId,
      promptAttemptCount: attempt,
      llmRequestCount,
      finalLlmRequestId: lastLlmRequestId,
      failureStage: null,
      attemptTrace: compactAttemptTrace(attempts),
      providerId: lastProviderId,
      model: lastModel
    });

    return {
      success: true,
      output: normalizedOutput,
      runtimeEnvelope,
      debug: {
        promptCallId, agentId: spec.agentId, systemPrompt,
        systemPromptVersion: systemPromptOverride ? null : promptConfig?.version || null,

        userPayload, rawModelOutput, extractedJson: extracted.extractedJson,
        normalizedOutput, promptDrift, attempts, durationMs, tokenUsage,
        finalLlmRequestId: lastLlmRequestId, providerId: lastProviderId, model: lastModel,
      },
    };
  }

  const durationMs = Date.now() - startTime;
  const errorCode = `${spec.agentId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_FAILED`;
  await telemetryWriter.createPromptCall({
    id: promptCallId,
    agentId: spec.agentId,
    systemPromptVersion: systemPromptOverride ? null : promptConfig?.version || null,
    systemPromptVariant: systemPromptOverride ? null : (promptConfig?.variant ?? null),

    systemPromptHash,
    userPayload,
    rawModelOutput: lastRaw || null,
    extractedJson: lastExtractedJson,
    normalizedOutput: null,
    success: false,
    errorCode,
    errorMessage: lastFailureReason,
    promptDrift: !!promptDrift?.driftDetected,
    routingContextHash,
    durationMs,
     pathId,
    userId: context.userId || requestContext.userId || null,
      sessionId: context.sessionId || requestContext.sessionId || null,
     conversationId,
    traceId,
    parentExecutionId,
    promptAttemptCount: attempts.length,
    llmRequestCount,
    finalLlmRequestId: lastLlmRequestId,
    failureStage: 'validation',
    attemptTrace: compactAttemptTrace(attempts),
    providerId: lastProviderId,
    model: lastModel
  });

  return {
    success: false,
    error: { code: errorCode, message: lastFailureReason },
      debug: {
        promptCallId, agentId: spec.agentId, systemPrompt,
      systemPromptVersion: systemPromptOverride ? null : promptConfig?.version || null,

      userPayload, rawModelOutput: lastRaw, extractedJson: lastExtractedJson,
        normalizedOutput: null, promptDrift, attempts, durationMs, tokenUsage: null,
        finalLlmRequestId: lastLlmRequestId, providerId: lastProviderId, model: lastModel,
    },
  };
}
