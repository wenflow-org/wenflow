/**
 * 网关执行错误 → 对外 HTTP 状态映射。
 *
 * 背景：上游 LLM 限流（429）/ 额度耗尽若一律落 500，会污染服务端错误率，
 * 并让客户端把「可重试的限流」误判为「服务端故障」。这里把网关已分类的错误
 * （GatewayExecutionError.category/code/statusCode）透传为语义正确的状态码。
 *
 * 返回 null 表示「不是可识别的网关错误」——调用方保持原有 500 兜底。
 */
export interface GatewayHttpStatus {
  status: number;
  code: string;
  message: string;
}

export function gatewayErrorHttpStatus(error: unknown): GatewayHttpStatus | null {
  if (!error || typeof error !== 'object') return null;
  const e = error as { category?: unknown; code?: unknown; statusCode?: unknown };
  const category = typeof e.category === 'string' ? e.category : '';
  const code = typeof e.code === 'string' ? e.code : '';
  const statusCode = typeof e.statusCode === 'number' ? e.statusCode : undefined;

  // 必须先判配额：QUOTA_EXHAUSTED 的 HTTP 状态码同样是 429，若先按 statusCode=429 归类会丢配额语义。
  if (code === 'QUOTA_EXHAUSTED' || category === 'quota') {
    return { status: 503, code: 'QUOTA_EXHAUSTED', message: '上游模型额度不足，请稍后重试' };
  }
  if (code === 'RATE_LIMITED' || category === 'rate_limit' || statusCode === 429) {
    return { status: 429, code: 'RATE_LIMITED', message: '上游模型限流，请稍后重试' };
  }
  // 以下为「配置/上游可用性」类错误：必须让用户/管理员能区分「Key 错 / 地址错 / 离线 /
  // 超时 / 返回非 JSON」，否则一律 500 + 通用文案会把可操作问题伪装成服务端故障。
  if (code === 'AUTH_INVALID' || category === 'authentication') {
    return { status: 503, code: 'AUTH_INVALID', message: '上游模型鉴权失败，请检查模型配置中的 API Key' };
  }
  if (code === 'PROVIDER_CONFIGURATION_ERROR' || category === 'configuration') {
    return { status: 503, code: 'PROVIDER_CONFIGURATION_ERROR', message: '模型服务地址或配置有误，请检查模型配置' };
  }
  if (code === 'ATTEMPT_TIMEOUT' || category === 'provider_timeout') {
    return { status: 504, code: 'ATTEMPT_TIMEOUT', message: '上游模型响应超时，请稍后重试' };
  }
  if (code === 'NETWORK_TRANSIENT' || category === 'network') {
    return { status: 503, code: 'NETWORK_TRANSIENT', message: '上游模型服务暂时不可用，请稍后重试' };
  }
  if (code === 'NETWORK_POLICY_BLOCKED' || category === 'security') {
    return { status: 503, code: 'NETWORK_POLICY_BLOCKED', message: '模型服务地址被网络策略拦截，请检查模型配置' };
  }
  if (category === 'protocol' || code === 'NON_JSON_RESPONSE' || code === 'INVALID_RESPONSE_SCHEMA' || code === 'INVALID_JSON_RESPONSE' || code === 'TRUNCATED_OUTPUT' || code === 'TRUNCATED_EMPTY_OUTPUT') {
    return { status: 502, code: code || 'PROTOCOL_ERROR', message: '上游模型响应格式异常，请稍后重试' };
  }
  return null;
}
