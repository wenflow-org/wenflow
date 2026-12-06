import { fallbackOf } from '../telemetry';

describe('gates/telemetry.fallbackOf · 类型化错误码优先', () => {
  it('优先识别 DECISION_DISABLED / DECISION_PROVIDER_NOT_CONFIGURED，不被文案干扰', () => {
    expect(fallbackOf({ code: 'DECISION_DISABLED', message: '请求超时' })).toBe('disabled');
    expect(fallbackOf({ code: 'DECISION_PROVIDER_NOT_CONFIGURED', message: '请求超时' })).toBe('not-configured');
    expect(fallbackOf({ cause: { code: 'DECISION_DISABLED', message: 'error' }, message: 'failed' })).toBe('disabled');
  });

  it('优先识别 AbortError / ETIMEDOUT / TIMEOUT 错误码', () => {
    expect(fallbackOf({ name: 'AbortError', message: '普通异常' })).toBe('timeout');
    expect(fallbackOf({ code: 'ETIMEDOUT', message: '普通异常' })).toBe('timeout');
    expect(fallbackOf({ cause: { code: 'ECONNABORTED' }, message: '所有 provider 均调用失败' })).toBe('timeout');
  });

  it('无类型化 code 时仍保留既有文案兜底', () => {
    expect(fallbackOf(new Error('upstream timed out'))).toBe('timeout');
    expect(fallbackOf(new Error('未知网络错误'))).toBe('error');
  });
});
