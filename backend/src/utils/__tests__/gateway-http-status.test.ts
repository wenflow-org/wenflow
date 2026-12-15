import { gatewayErrorHttpStatus } from '../gateway-http-status';

describe('gatewayErrorHttpStatus', () => {
  it('rate_limit 分类 / RATE_LIMITED / 429 都映射为 429', () => {
    expect(gatewayErrorHttpStatus({ category: 'rate_limit' })?.status).toBe(429);
    expect(gatewayErrorHttpStatus({ code: 'RATE_LIMITED' })?.status).toBe(429);
    expect(gatewayErrorHttpStatus({ statusCode: 429 })?.status).toBe(429);
  });

  it('quota 分类 / QUOTA_EXHAUSTED 映射为 503', () => {
    expect(gatewayErrorHttpStatus({ category: 'quota' })?.status).toBe(503);
    expect(gatewayErrorHttpStatus({ code: 'QUOTA_EXHAUSTED' })?.status).toBe(503);
  });

  it('非网关错误返回 null（调用方保持 500 兜底）', () => {
    expect(gatewayErrorHttpStatus(new Error('boom'))).toBeNull();
    expect(gatewayErrorHttpStatus({ category: 'internal' })).toBeNull();
    expect(gatewayErrorHttpStatus(null)).toBeNull();
    expect(gatewayErrorHttpStatus('nope')).toBeNull();
  });

  it('鉴权/配置/超时/网络/协议错误各自映射为可区分状态码与错误码', () => {
    expect(gatewayErrorHttpStatus({ category: 'authentication', code: 'AUTH_INVALID' })).toEqual({
      status: 503, code: 'AUTH_INVALID', message: expect.stringContaining('API Key')
    });
    expect(gatewayErrorHttpStatus({ category: 'configuration', code: 'PROVIDER_CONFIGURATION_ERROR' })).toEqual({
      status: 503, code: 'PROVIDER_CONFIGURATION_ERROR', message: expect.stringContaining('地址')
    });
    expect(gatewayErrorHttpStatus({ category: 'provider_timeout', code: 'ATTEMPT_TIMEOUT' })?.status).toBe(504);
    expect(gatewayErrorHttpStatus({ category: 'network', code: 'NETWORK_TRANSIENT' })?.status).toBe(503);
    expect(gatewayErrorHttpStatus({ category: 'security', code: 'NETWORK_POLICY_BLOCKED' })?.status).toBe(503);
    expect(gatewayErrorHttpStatus({ category: 'protocol', code: 'NON_JSON_RESPONSE' })).toEqual({
      status: 502, code: 'NON_JSON_RESPONSE', message: expect.stringContaining('格式')
    });
  });
});
