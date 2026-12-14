/**
 * 前后端共享的稳定错误码与响应信封。
 *
 * 约束：本文件不得引入任何运行时依赖（前端直接打包）。Zod schema 放在 ./auth.schema.ts，
 * 只在后端通过 `@wenflow/contracts/schemas` 引用，避免把 zod 带进前端 bundle。
 *
 * 错误码一旦发布即为契约：只能新增，不能改名或复用；前端据此分支，后端据此出错误体。
 */

export const ERROR_CODES = {
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  RATE_LIMITED: 'RATE_LIMITED',
  UPSTREAM_ERROR: 'UPSTREAM_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  /** 管理员会话被吊销/过期：前端需清会话并跳登录，不能当成普通 403 权限不足 */
  ADMIN_SESSION_REVOKED: 'ADMIN_SESSION_REVOKED',
  /** 管理员网络白名单拦截（与登录失效/服务故障区分） */
  ADMIN_NETWORK_RESTRICTED: 'ADMIN_NETWORK_RESTRICTED'
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** 字段级校验错误（Zod issue 的可公开投影） */
export interface ApiFieldError {
  path: string;
  message: string;
  code: string;
}

export interface ApiErrorPayload {
  success: false;
  error: {
    message: string;
    code: string;
    status?: number;
    details?: unknown;
  };
}

export interface ApiSuccessPayload<T> {
  success: true;
  data: T;
}

export type ApiEnvelope<T> = ApiSuccessPayload<T> | ApiErrorPayload;

export function isApiErrorPayload(value: unknown): value is ApiErrorPayload {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { success?: unknown; error?: unknown };
  return candidate.success === false && typeof candidate.error === 'object' && candidate.error !== null;
}

export function isApiSuccessPayload<T>(value: unknown): value is ApiSuccessPayload<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { success?: unknown }).success === true
  );
}
