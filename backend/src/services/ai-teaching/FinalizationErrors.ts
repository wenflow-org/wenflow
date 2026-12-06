import { FinalizationOperationError, TeachingSessionConflictError } from './TeachingSessionRepository';

export interface FinalizationErrorInfo {
  code: string;
  status: number;
  retryable: boolean;
  category: 'validation' | 'conflict' | 'lease' | 'upstream' | 'persistence';
}

export function classifyFinalizationError(error: unknown): FinalizationErrorInfo {
  if (error instanceof FinalizationOperationError) {
    return {
      code: error.code,
      status: error.status,
      retryable: error.retryable,
      category: error.category
    };
  }
  if (error instanceof TeachingSessionConflictError) {
    return {
      code: error.code,
      status: error.status,
      retryable: true,
      category: 'conflict'
    };
  }

  const message = error instanceof Error ? error.message.toLowerCase() : String(error || '').toLowerCase();
  const code = typeof (error as { code?: unknown } | null)?.code === 'string'
    ? String((error as { code: string }).code)
    : '';
  const status = Number((error as { status?: unknown; statusCode?: unknown } | null)?.status
    || (error as { statusCode?: unknown } | null)?.statusCode
    || 0);

  if (code === 'FINALIZATION_LEASE_LOST') {
    return { code, status: 409, retryable: true, category: 'lease' };
  }
  // 终态不一致（#52 P-26 ③）：任务没完成却要记成 completed。重试不会变好——先人工核对数据，
  // 因此 retryable=false，避免自动重试把同一笔错账反复写。
  if (code === 'FINALIZATION_TERMINAL_INCONSISTENCY') {
    return { code, status: 500, retryable: false, category: 'persistence' };
  }
  if (status === 409 && code.startsWith('PATH_')) {
    return {
      code,
      status: 409,
      retryable: code === 'PATH_TASK_STATE_CHANGED',
      category: 'conflict'
    };
  }
  // 类型化 code / HTTP status 优先于中文错误文案启发式，避免文案调整破坏分类契约
  const upperCode = code.toUpperCase();
  if (upperCode === 'ETIMEDOUT' || upperCode === 'ECONNABORTED' || upperCode.includes('TIMEOUT')) {
    return { code: 'FINALIZATION_PROVIDER_TIMEOUT', status: 504, retryable: true, category: 'upstream' };
  }
  if (upperCode === 'RATE_LIMITED' || upperCode === 'TOO_MANY_REQUESTS' || status === 429) {
    return { code: 'FINALIZATION_PROVIDER_RATE_LIMITED', status: 503, retryable: true, category: 'upstream' };
  }
  if (upperCode === 'AUTH_INVALID' || upperCode === 'UNAUTHORIZED' || upperCode === 'FORBIDDEN' || status === 401 || status === 403) {
    return { code: 'FINALIZATION_PROVIDER_AUTH_INVALID', status: 503, retryable: false, category: 'upstream' };
  }
  if (upperCode === 'SERVICE_UNAVAILABLE' || upperCode === 'UPSTREAM_UNAVAILABLE' || status >= 500) {
    return { code: 'FINALIZATION_PROVIDER_UNAVAILABLE', status: 503, retryable: true, category: 'upstream' };
  }

  // 遗留无 code/status 异常的文案兜底
  if (message.includes('timeout') || message.includes('超时')) {
    return { code: 'FINALIZATION_PROVIDER_TIMEOUT', status: 504, retryable: true, category: 'upstream' };
  }
  if (message.includes('rate limit') || message.includes('限流')) {
    return { code: 'FINALIZATION_PROVIDER_RATE_LIMITED', status: 503, retryable: true, category: 'upstream' };
  }
  if (message.includes('api key') || message.includes('认证')) {
    return { code: 'FINALIZATION_PROVIDER_AUTH_INVALID', status: 503, retryable: false, category: 'upstream' };
  }
  if (message.includes('unavailable') || message.includes('不可用')) {
    return { code: 'FINALIZATION_PROVIDER_UNAVAILABLE', status: 503, retryable: true, category: 'upstream' };
  }
  return { code: 'FINALIZATION_PERSISTENCE_FAILED', status: 500, retryable: true, category: 'persistence' };
}
