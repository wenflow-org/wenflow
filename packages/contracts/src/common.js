'use strict';

/**
 * 前后端共享的稳定错误码与响应信封（运行时零依赖）。
 *
 * 约束：本文件不得引入任何依赖（前端直接打包，后端 dist 直接 require）。
 * Zod schema 放在 ./auth.schema.js，只在后端通过 `@wenflow/contracts/schemas` 引用，
 * 避免把 zod 带进前端 bundle。
 *
 * 错误码一旦发布即为契约：只能新增，不能改名或复用。
 */

const ERROR_CODES = Object.freeze({
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  SESSION_INVALID: 'SESSION_INVALID',
  INVALID_TOKEN: 'INVALID_TOKEN',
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
});

function isApiErrorPayload(value) {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value;
  return (
    candidate.success === false &&
    typeof candidate.error === 'object' &&
    candidate.error !== null
  );
}

function isApiSuccessPayload(value) {
  return (
    typeof value === 'object' &&
    value !== null &&
    value.success === true
  );
}

module.exports = { ERROR_CODES, isApiErrorPayload, isApiSuccessPayload };
