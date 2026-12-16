/**
 * 虚拟会话路由共用的错误响应映射（原 virtual-learners.ts 内联函数，2026-09-27 随
 * 裁判独立面拆出共享——session-audits 与 virtual-learners 必须同一套状态码口径）。
 */

import type { Response } from 'express';

interface ErrorLike {
  statusCode?: unknown;
  status?: unknown;
  code?: unknown;
  message?: string;
  retryable?: unknown;
}

/** 保持与原 vlab-types.asErrorLike 相同口径，但去掉 core -> modules 的反向依赖。 */
function asErrorLike(error: unknown): ErrorLike {
  return typeof error === 'object' && error !== null ? (error as ErrorLike) : {};
}

export function virtualSessionErrorStatus(error: unknown, fallback = 500) {
  const err = asErrorLike(error);
  if (typeof err.statusCode === 'number') return err.statusCode;
  if (typeof err.status === 'number') return err.status;

  // 类型化错误码优先于中文文案启发式
  const code = typeof err.code === 'string' ? err.code.trim().toUpperCase() : '';
  if (code === 'NOT_FOUND' || code.endsWith('_NOT_FOUND')) return 404;
  if (code === 'FORBIDDEN') return 403;
  if (code === 'VALIDATION_ERROR' || code.startsWith('INVALID_')) return 400;
  if (code === 'CONFLICT' || code.endsWith('_CONFLICT') || code.endsWith('_STATE_CHANGED')) return 409;

  const message = String(err.message || '');
  if (message.includes('不存在')) return 404;
  if (message.includes('不合法') || message.includes('缺少') || message.includes('不支持')) return 400;
  if (message.includes('当前') || message.includes('不能') || message.includes('必须')) return 409;
  return fallback;
}

export function sendVirtualSessionError(res: Response, error: unknown, fallbackMessage: string, fallbackStatus = 500) {
  const err = asErrorLike(error);
  return res.status(virtualSessionErrorStatus(error, fallbackStatus)).json({
    success: false,
    error: err.message || fallbackMessage,
    ...(err.code ? { code: err.code } : {}),
    ...(typeof (error as { retryable?: unknown } | null)?.retryable === 'boolean' ? { retryable: (error as { retryable: boolean }).retryable } : {})
  });
}
