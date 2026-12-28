/**
 * 上游请求构造（2026-12-14 从 executor.ts 迁出）。
 *
 * 职责边界：
 * - 调用参数合并（payload + ExecutionContext 兼容提升 + 路由兜底）；
 * - system 折叠、前缀缓存注入、视觉能力闸门、thinking 字段构造；
 * - 上游请求头（认证 + 缓存亲和）与私网策略；
 * - 并发键（按模型 canonical provider 归一）。
 *
 * 只构造请求，不发网络请求、不读写遥测；executor 只负责调用与编排。
 */
import { GatewayExecutionError } from './failure-classification';
import { buildThinkingPolicy, type ReasoningEffort, type ThinkingMode } from './thinking-policy';
import { providerSupportsSystemRole, resolveModelRef, supportsVision } from '../../config/models.config';
import { renderWireMessages, resolveSystemPromptFoldPolicy } from './wire-format';
import { applyThinkingPolicyToBody } from './chat-protocol-adapter';
import { applyPromptCachePolicy, buildCacheAffinityHeaders } from './prefix-cache-policy';
import { hoistLlmParamsFromContext } from '../../services/agents/resolve-llm-call-params';
import { messagesHaveImages } from './types';
import type { ChatRequest, ExecutionContext, ResolvedRoute } from './types';

export function resolveConcurrencyKey(
  route: Pick<ResolvedRoute, 'providerId' | 'endpoint' | 'model'>,
  model?: string | null
): string {
  const targetModel = String(model || route.model || '');
  const canonicalProvider = (targetModel ? resolveModelRef(targetModel)?.providerId : undefined) || route.providerId || '-';
  return `${canonicalProvider}|${route.endpoint || '-'}|${targetModel || '-'}`;
}

/** 上游请求头：认证 + 前缀缓存会话亲和（AI_CACHE_SESSION_HEADER 未设置时零变化） */
export function buildUpstreamHeaders(route: ResolvedRoute, context: ExecutionContext): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${route.apiKey}`,
    ...buildCacheAffinityHeaders(context)
  };
}

export function resolvePrivateNetworkPolicy(route: ResolvedRoute): 'runtime' | 'public-only' {
  return route.privateNetworkPolicy
    || (route.source === 'user-provider' || route.source === 'user-agent-override'
      ? 'public-only'
      : 'runtime');
}

/** 构造上游请求体（合并调用参数、路由兜底与 thinking 模式） */
export function buildRequestBody(route: ResolvedRoute, request: ChatRequest, context: ExecutionContext): ChatRequest {
  const hoisted = hoistLlmParamsFromContext(request, context);
  const requestBody: ChatRequest = {
    ...request,
    model: hoisted.model || route.model,
    temperature: hoisted.temperature ?? route.temperature,
    top_p: hoisted.top_p,
    max_tokens: hoisted.max_tokens ?? route.maxTokens
  };
  // 上游兼容：部分聚合网关会**静默丢弃 role:'system'**（2026-09-22 实测 zijian 网关
  // 带/不带 system 的 prompt_tokens 完全相同，且 system 里的 JSON 约束毫无反应）。
  // 折叠与否由**通道路由的能力声明**决定（llm-providers.json provider.supportsSystemRole），
  // 而不是全局环境变量：标准上游按官方格式发 system，只有声明 false 的通道才折叠。
  // 紧急开关：LLM_SYSTEM_PROMPT_FOLD=0 全局禁用折叠 / =1 全局强制折叠（排查用）。
  if (shouldFoldSystemPromptForRoute(route)) {
    requestBody.messages = renderWireMessages(requestBody.messages, { foldSystem: true });
  }
  applyPromptCachePolicy(requestBody, route, context);
  // 视觉把关（2026-10-18 #123）：请求里含图片内容块时，**最终生效模型**必须声明 vision，
  // 否则明确拒绝（而不是把图发给不认识图的模型：上游要么 400，要么当没看见，两种都难排查）。
  // 放在这里而不是路由层：定向重试会替换请求体，最终生效模型都得按自己的能力声明受检。
  assertVisionAllowed(String(requestBody.model || ''), requestBody.messages);
  // 调用方**显式**声明 thinking 时以调用方为准（定向重试：截断空输出 → 关闭思考重试），
  // 否则按路由档位 + 模型能力推导。
  const explicitThinking = requestBody.thinking;
  applyThinkingMode(route, requestBody);
  if (explicitThinking) {
    requestBody.thinking = explicitThinking;
    if (explicitThinking.type === 'disabled') delete requestBody.reasoning_effort;
  }
  // 测试缝：把「最终请求体」交给调用方（仅内存回调）。放在所有改写之后、发送之前，
  // 保证断言的是真正上线的那一份，而不是中间态。
  context?.onWireRequest?.(requestBody);
  return requestBody;
}

/**
 * 带图请求的模型能力闸门（2026-10-18 #123）。
 *
 * 网关端点不提供能力声明（`GET /v1/models` 只有 supported_endpoint_types），
 * 因此能力以本仓模型注册表（llm-providers.json `vision: true`）为唯一事实源。
 * 未声明即拒绝：自定义端点要用视觉模型，需先在 llm-providers.json 声明并实测
 * （`npm run vision:probe -- --model=<id>`）。
 */
function assertVisionAllowed(model: string, messages: ChatRequest['messages']): void {
  if (!messagesHaveImages(messages)) return;
  if (supportsVision(model)) return;
  throw new GatewayExecutionError(
    `模型「${model || 'unknown'}」未声明视觉能力（llm-providers.json 缺 \`"vision": true\`），`
    + '但本次请求包含图片内容块，已拒绝发送。'
    + `如确认该模型支持图片输入，请先在 llm-providers.json 为其声明 vision 并用 \`npm run vision:probe -- --model=${model}\` 实测把关；`
    + '否则请改走纯文本请求或把该技能路由到已声明视觉的模型。',
    {
      category: 'configuration',
      code: 'MODEL_VISION_UNSUPPORTED',
      statusCode: 400,
      retryable: false
    }
  );
}

/**
 * 按**模型能力**构造思考相关字段（见 doc/architecture/MODEL_GATEWAY_DESIGN.md §4.4）。
 * 具体策略在纯函数 `buildThinkingPolicy` 内，便于单测与预览复用。
 */
function applyThinkingMode(route: ResolvedRoute, requestBody: ChatRequest): void {
  const policy = buildThinkingPolicy({
    modelId: String(requestBody.model || route.model || ''),
    thinkingMode: route.thinkingMode as ThinkingMode,
    reasoningEffort: route.reasoningEffort as ReasoningEffort,
    maxTokens: typeof requestBody.max_tokens === 'number' ? requestBody.max_tokens : undefined,
  });
  applyThinkingPolicyToBody(requestBody, policy);
}

/**
 * 本次路由是否需要把 system 折叠进 user（见 resolveSystemPromptFoldPolicy）。
 *
 * 能力按**模型实际归属的供应商**解析：skill 级端点覆盖会把 route.providerId 改成
 * `skill:<id>`，直接按 route.providerId 查表会落到「未登记=支持 system」而漏折叠。
 * 模型不在注册表（用户自有模型）时回落到 route.providerId 的声明。
 */
export function shouldFoldSystemPromptForRoute(route: Pick<ResolvedRoute, 'providerId' | 'model'>): boolean {
  const declaredProvider = resolveModelRef(String(route.model || ''))?.providerId;
  return resolveSystemPromptFoldPolicy(providerSupportsSystemRole(declaredProvider || route.providerId));
}
