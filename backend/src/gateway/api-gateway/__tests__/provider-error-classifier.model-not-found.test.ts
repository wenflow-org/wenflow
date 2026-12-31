import { isModelNotFoundError, throwHttpStatusError } from '../provider-error-classifier';
import { GatewayExecutionError } from '../failure-classification';

describe('provider-error-classifier: model_not_found fail-fast', () => {
  it('503 model_not_found / 无可用渠道 → configuration / MODEL_NOT_FOUND / retryable=false', () => {
    const body = '{"error":{"code":"model_not_found","message":"分组 default 下模型 deepseek-flash 无可用渠道"}}';
    expect(isModelNotFoundError(503, body)).toBe(true);
    try {
      throwHttpStatusError({
        statusCode: 503,
        body,
        requestUrl: 'https://example.com/v1/chat/completions',
        contentType: 'application/json',
      });
      fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(GatewayExecutionError);
      const ge = err as GatewayExecutionError;
      expect(ge.category).toBe('configuration');
      expect(ge.code).toBe('MODEL_NOT_FOUND');
      expect(ge.retryable).toBe(false);
    }
  });

  it('404 model does not exist → configuration / MODEL_NOT_FOUND / retryable=false', () => {
    const body = '{"error":{"message":"The model does not exist"}}';
    expect(isModelNotFoundError(404, body)).toBe(true);
    try {
      throwHttpStatusError({
        statusCode: 404,
        body,
        requestUrl: 'https://example.com/v1/chat/completions',
        contentType: 'application/json',
      });
      fail('expected throw');
    } catch (err) {
      const ge = err as GatewayExecutionError;
      expect(ge.category).toBe('configuration');
      expect(ge.code).toBe('MODEL_NOT_FOUND');
      expect(ge.retryable).toBe(false);
    }
  });

  it('普通瞬时 503 仍保持 retryable=true', () => {
    const body = '{"error":{"message":"upstream service temporarily unavailable"}}';
    expect(isModelNotFoundError(503, body)).toBe(false);
    try {
      throwHttpStatusError({
        statusCode: 503,
        body,
        requestUrl: 'https://example.com/v1/chat/completions',
        contentType: 'application/json',
      });
      fail('expected throw');
    } catch (err) {
      const ge = err as GatewayExecutionError;
      expect(ge.retryable).toBe(true);
      expect(ge.code).toBe('UPSTREAM_503');
    }
  });
});
