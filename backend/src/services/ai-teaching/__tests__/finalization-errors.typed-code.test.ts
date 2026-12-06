import { classifyFinalizationError } from '../FinalizationErrors';
import { virtualSessionErrorStatus } from '../../../routes/admin/virtual-session-http';

describe('错误分类与 HTTP 状态码映射 · 类型化 code 优先', () => {
  it('classifyFinalizationError 优先认类型化 code/status，不被中文文案抢先覆盖', () => {
    const rateLimited = classifyFinalizationError({
      code: 'RATE_LIMITED',
      message: '请求超时后触发限流',
    });
    expect(rateLimited.code).toBe('FINALIZATION_PROVIDER_RATE_LIMITED');
    expect(rateLimited.status).toBe(503);

    const authInvalid = classifyFinalizationError({
      code: 'AUTH_INVALID',
      message: '服务暂不可用',
    });
    expect(authInvalid.code).toBe('FINALIZATION_PROVIDER_AUTH_INVALID');
    expect(authInvalid.retryable).toBe(false);

    const timedOut = classifyFinalizationError({
      code: 'ETIMEDOUT',
      message: '普通网络错误',
    });
    expect(timedOut.code).toBe('FINALIZATION_PROVIDER_TIMEOUT');
    expect(timedOut.status).toBe(504);
  });

  it('virtualSessionErrorStatus 优先认类型化 err.code', () => {
    expect(virtualSessionErrorStatus({ code: 'SESSION_NOT_FOUND', message: '当前不能操作' })).toBe(404);
    expect(virtualSessionErrorStatus({ code: 'INVALID_PAYLOAD', message: '会话不存在' })).toBe(400);
    expect(virtualSessionErrorStatus({ code: 'SESSION_STATE_CHANGED', message: '缺少参数' })).toBe(409);
    expect(virtualSessionErrorStatus({ code: 'FORBIDDEN', message: '未知错误' })).toBe(403);
  });
});
