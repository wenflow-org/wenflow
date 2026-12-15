import { resolveTeachingError } from '../ai-teaching.routes.helpers';

/**
 * 教学路由错误出口：网关已分类错误不能落成 500 + 通用 fallback，
 * 否则 429/配额/坏 Key/坏地址/非 JSON 在 UI 与状态码上不可区分。
 */
describe('resolveTeachingError · 网关错误分类透传', () => {
  it('rate limit → 429 与限流文案', () => {
    const out = resolveTeachingError(
      { category: 'rate_limit', code: 'RATE_LIMITED', statusCode: 429, message: 'API request failed with status 429: too many requests' },
      '处理消息失败',
    );
    expect(out.status).toBe(429);
    expect(out.code).toBe('RATE_LIMITED');
    expect(out.message).toContain('限流');
  });

  it('配额耗尽 → 503 QUOTA_EXHAUSTED', () => {
    const out = resolveTeachingError(
      { category: 'quota', code: 'QUOTA_EXHAUSTED', statusCode: 429, message: 'API request failed with status 429: insufficient quota' },
      '处理消息失败',
    );
    expect(out).toMatchObject({ status: 503, code: 'QUOTA_EXHAUSTED' });
  });

  it('鉴权失败 / 配置错误 / 非 JSON 响应分别透传为可区分状态码与文案', () => {
    const auth = resolveTeachingError(
      { category: 'authentication', code: 'AUTH_INVALID', statusCode: 401, message: 'API request failed with status 401' },
      '处理消息失败',
    );
    expect(auth).toMatchObject({ status: 503, code: 'AUTH_INVALID' });
    expect(auth.message).toContain('API Key');

    const config = resolveTeachingError(
      { category: 'configuration', code: 'PROVIDER_CONFIGURATION_ERROR', message: 'getaddrinfo ENOTFOUND bad-host' },
      '处理消息失败',
    );
    expect(config).toMatchObject({ status: 503, code: 'PROVIDER_CONFIGURATION_ERROR' });

    const nonJson = resolveTeachingError(
      { category: 'protocol', code: 'NON_JSON_RESPONSE', statusCode: 200, message: 'API returned non-JSON response' },
      '处理消息失败',
    );
    expect(nonJson).toMatchObject({ status: 502, code: 'NON_JSON_RESPONSE' });
  });

  it('非网关错误保持既有行为（显式 4xx 透传、未知 500 用 fallback）', () => {
    expect(resolveTeachingError(Object.assign(new Error('冲突'), { status: 409, code: 'TEACHING_SESSION_CONFLICT' }), '处理消息失败'))
      .toMatchObject({ status: 409, code: 'TEACHING_SESSION_CONFLICT', message: '冲突' });
    expect(resolveTeachingError(new Error('boom'), '处理消息失败'))
      .toMatchObject({ status: 500, code: 'INTERNAL_ERROR', message: '处理消息失败' });
  });
});
