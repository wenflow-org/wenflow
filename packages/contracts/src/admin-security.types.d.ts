/**
 * Admin 审计日志与会话安全共享 DTO（类型层，运行时零依赖）。
 *
 * 与 frontend/src/api/admin/security.ts 的消费字段同构；后端真源：
 * - backend/src/routes/admin/audit-logs.ts
 * - backend/src/routes/admin/admin-sessions.ts（GET /api/admin/sessions 等）
 */

export interface AuditLogQuery {
  page?: number;
  limit?: number;
  /** operation=操作审计（admin_audit_logs，默认）；login=登录审计（login_attempts） */
  scope?: 'operation' | 'login';
  /** 登录审计的维度（scope=login 时生效）：admin=管理端 / user=用户端 */
  loginScope?: 'admin' | 'user';
  adminId?: string;
  adminName?: string;
  action?: string;
  targetType?: string;
  keyword?: string;
  success?: boolean;
  /** 动作大类：system=系统/安全变更（排除仿真路径）；simulation=仿真操控 */
  category?: 'system' | 'simulation';
  timeRange?: 'today' | 'yesterday' | 'week' | 'month' | 'all';
  startTime?: string;
  endTime?: string;
  /** 服务端排序：白名单列（operation/login 两个 scope 共有列）；默认 createdAt desc */
  sort?: 'createdAt' | 'success';
  order?: 'asc' | 'desc';
}

export interface AdminSessionQuery {
  adminId?: string;
  status?: 'active' | 'revoked' | 'expired';
}

export interface RevokeAllAdminSessionsRequest {
  adminId?: string;
  excludeCurrent?: boolean;
}

export interface CleanupAdminSessionsRequest {
  adminId?: string;
}
