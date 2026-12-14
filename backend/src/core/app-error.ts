import { ZodError, type ZodIssue } from 'zod';

/**
 * 统一错误体系（Phase 2.2）。
 *
 * 背景：路由层此前各写各的 `res.status(...).json({ success:false, error:{...} })`，
 * ZodError 也靠每个 catch 分支自己判断 `error.name === 'ZodError'`；同一个语义
 * （参数不合法 / 未登录 / 不存在 / 冲突）在不同路由里的 status、code、message 都不一致。
 *
 * 约定：
 * - 业务代码抛 `AppError` 子类，由全局错误处理中间件统一映射为
 *   `{ success:false, error:{ message, code, status, details? } }`；
 * - `details` 只放可公开的结构化信息（如 Zod 的字段级错误），绝不回吐 stack；
 * - 5xx 在 production 一律脱敏为通用文案，4xx 保留可操作信息；
 * - 兼容历史错误：带数字 `status`/`statusCode` 的 Error（http-errors、body-parser）
 *   仍按原 status 映射，避免一次性改动所有路由。
 */

export interface ErrorDetail {
  path: string;
  message: string;
  code: string;
}

export interface ErrorPayload {
  success: false;
  error: {
    message: string;
    code: string;
    status: number;
    details?: unknown;
  };
}

export interface AppErrorOptions {
  status?: number;
  code?: string;
  details?: unknown;
  /** 是否把 message 原样返回给客户端；默认 4xx 为 true、5xx 为 false */
  expose?: boolean;
}

export const GENERIC_SERVER_ERROR_MESSAGE = '服务器错误，请稍后重试';

const STATUS_CODE_MAP: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'VALIDATION_ERROR',
  429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE'
};

const STATUS_MESSAGE_MAP: Record<number, string> = {
  400: '请求参数有误',
  401: '未登录或登录已失效',
  403: '没有权限执行该操作',
  404: '资源不存在',
  409: '资源状态冲突',
  413: '请求体过大',
  422: '请求参数校验失败',
  429: '请求过于频繁，请稍后再试',
  503: '服务暂时不可用，请稍后重试'
};

export function statusToCode(status: number): string {
  return STATUS_CODE_MAP[status] || (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST');
}

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly expose: boolean;

  constructor(message: string, options: AppErrorOptions = {}) {
    super(message);
    this.name = new.target.name;
    this.status = options.status ?? 500;
    this.code = options.code ?? statusToCode(this.status);
    this.details = options.details;
    this.expose = options.expose ?? this.status < 500;
  }
}

export class BadRequestError extends AppError {
  constructor(message = '请求参数有误', details?: unknown) {
    super(message, { status: 400, code: 'BAD_REQUEST', details });
  }
}

export class ValidationError extends AppError {
  constructor(message = '请求参数校验失败', details?: unknown) {
    super(message, { status: 400, code: 'VALIDATION_ERROR', details });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = '未登录或登录已失效', details?: unknown) {
    super(message, { status: 401, code: 'UNAUTHORIZED', details });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = '没有权限执行该操作', details?: unknown) {
    super(message, { status: 403, code: 'FORBIDDEN', details });
  }
}

export class NotFoundError extends AppError {
  constructor(message = '资源不存在', details?: unknown) {
    super(message, { status: 404, code: 'NOT_FOUND', details });
  }
}

export class ConflictError extends AppError {
  constructor(message = '资源状态冲突', details?: unknown) {
    super(message, { status: 409, code: 'CONFLICT', details });
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message = '请求体过大', details?: unknown) {
    super(message, { status: 413, code: 'PAYLOAD_TOO_LARGE', details });
  }
}

export class RateLimitError extends AppError {
  constructor(message = '请求过于频繁，请稍后再试', details?: unknown) {
    super(message, { status: 429, code: 'RATE_LIMITED', details });
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message = '服务暂时不可用，请稍后重试', details?: unknown) {
    super(message, { status: 503, code: 'SERVICE_UNAVAILABLE', details });
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

function toErrorDetail(issue: ZodIssue): ErrorDetail {
  return {
    path: issue.path.length > 0 ? issue.path.map(part => String(part)).join('.') : '(root)',
    message: issue.message,
    code: issue.code
  };
}

/** ZodError → 400 ValidationError；message 取第一条 issue，保持既有前端提示可读 */
export function fromZodError(error: ZodError, message?: string): ValidationError {
  const details = error.issues.map(toErrorDetail);
  return new ValidationError(message || error.issues[0]?.message || '请求参数校验失败', details);
}

export interface NormalizedError {
  status: number;
  code: string;
  message: string;
  details?: unknown;
  expose: boolean;
}

interface LegacyErrorLike {
  status?: unknown;
  statusCode?: unknown;
  code?: unknown;
  message?: unknown;
  type?: unknown;
}

function numericStatus(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed >= 400 && parsed <= 599 ? parsed : undefined;
}

function normalizeLegacyError(error: LegacyErrorLike, production: boolean): NormalizedError | null {
  const status = numericStatus(error.status) ?? numericStatus(error.statusCode);
  if (status === undefined) return null;
  // body-parser 的 entity.too.large：status 是 413，但 code 为空、message 是英文，
  // 统一成稳定 code 与中文提示（#215 既有契约）。
  if (status === 413 || error.type === 'entity.too.large') {
    return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: '请求体过大', expose: true };
  }
  // body-parser 的 JSON 语法错误：不要把解析器原文（可能带片段）回给客户端。
  if (error.type === 'entity.parse.failed') {
    return { status: 400, code: 'INVALID_JSON', message: '请求体不是合法 JSON', expose: true };
  }
  const code = typeof error.code === 'string' && error.code ? error.code : statusToCode(status);
  const rawMessage = typeof error.message === 'string' && error.message
    ? error.message
    : STATUS_MESSAGE_MAP[status] || '请求失败';
  const expose = status < 500;
  return {
    status,
    code,
    message: expose || !production ? rawMessage : GENERIC_SERVER_ERROR_MESSAGE,
    expose
  };
}

/** 任意抛错 → 统一响应字段；不返回 stack */
export function normalizeError(error: unknown, production: boolean): NormalizedError {
  if (error instanceof AppError) {
    const expose = error.expose || !production;
    return {
      status: error.status,
      code: error.code,
      message: expose ? error.message : GENERIC_SERVER_ERROR_MESSAGE,
      details: error.details,
      expose
    };
  }
  if (error instanceof ZodError) {
    const normalized = fromZodError(error);
    return {
      status: normalized.status,
      code: normalized.code,
      message: normalized.message,
      details: normalized.details,
      expose: true
    };
  }
  if (error && typeof error === 'object') {
    const legacy = normalizeLegacyError(error as LegacyErrorLike, production);
    if (legacy) return legacy;
  }
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: production
      ? GENERIC_SERVER_ERROR_MESSAGE
      : error instanceof Error && error.message
        ? error.message
        : String(error || 'Internal Server Error'),
    expose: !production
  };
}

export function toErrorPayload(error: unknown, production: boolean): { status: number; body: ErrorPayload } {
  const normalized = normalizeError(error, production);
  return {
    status: normalized.status,
    body: {
      success: false,
      error: {
        message: normalized.message,
        code: normalized.code,
        status: normalized.status,
        // details 与 message 同口径：生产态 5xx 不把内部字段/堆栈线索回给客户端。
        ...(normalized.expose && normalized.details !== undefined
          ? { details: normalized.details }
          : {})
      }
    }
  };
}
