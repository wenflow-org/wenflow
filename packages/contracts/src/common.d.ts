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

/** 稳定错误码常量（运行时对象，见 common.js） */
export declare const ERROR_CODES: {
  readonly BAD_REQUEST: 'BAD_REQUEST';
  readonly VALIDATION_ERROR: 'VALIDATION_ERROR';
  readonly UNAUTHORIZED: 'UNAUTHORIZED';
  readonly SESSION_INVALID: 'SESSION_INVALID';
  readonly INVALID_TOKEN: 'INVALID_TOKEN';
  readonly FORBIDDEN: 'FORBIDDEN';
  readonly NOT_FOUND: 'NOT_FOUND';
  readonly CONFLICT: 'CONFLICT';
  readonly PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE';
  readonly RATE_LIMITED: 'RATE_LIMITED';
  readonly UPSTREAM_ERROR: 'UPSTREAM_ERROR';
  readonly SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE';
  readonly INTERNAL_ERROR: 'INTERNAL_ERROR';
  readonly ADMIN_SESSION_REVOKED: 'ADMIN_SESSION_REVOKED';
  readonly ADMIN_NETWORK_RESTRICTED: 'ADMIN_NETWORK_RESTRICTED';
};

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export declare function isApiErrorPayload(value: unknown): value is ApiErrorPayload;

export declare function isApiSuccessPayload<T>(value: unknown): value is ApiSuccessPayload<T>;
