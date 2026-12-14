// Admin 管理 API — 审计日志与会话安全
import { adminAxios } from './client';

// ============================================================
// V5 · 审计日志与会话安全（P3）
// 契约：GET /api/admin/audit-logs（scope=operation|login）、GET /api/admin/audit-logs/stats、
// GET /api/admin/sessions、DELETE /api/admin/sessions/:id、POST /api/admin/sessions/revoke-all
// ============================================================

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

export const adminAuditApi = {
  /**
   * 审计日志分页查询：scope=operation 返回 data.logs（admin_audit_logs 行）；
   * scope=login 返回 data.attempts（login_attempts 行）；两者均带 data.pagination。
   */
  getAuditLogs: async (params: AuditLogQuery = {}) => {
    return adminAxios.get('/admin/audit-logs', { params });
  },

  /**
   * 审计统计（状态条「N 条 · 失败 M 条」），筛选参数与 getAuditLogs 一致；
   * 返回 data.stats = { total, failed }
   */
  getAuditStats: async (params: AuditLogQuery = {}) => {
    return adminAxios.get('/admin/audit-logs/stats', { params });
  },
};

export interface AdminSessionQuery {
  adminId?: string;
  status?: 'active' | 'revoked' | 'expired';
}

export const adminSessionsApi = {
  /**
   * 管理员会话列表（含 adminName/adminEmail 联查）；status 枚举与后端一致。
   */
  getAdminSessions: async (params?: AdminSessionQuery) => {
    return adminAxios.get('/admin/sessions', { params });
  },

  /** 强制下线指定会话（禁止下线自己的当前会话，后端返回 409） */
  revokeAdminSession: async (sessionId: string) => {
    return adminAxios.delete(`/admin/sessions/${encodeURIComponent(sessionId)}`);
  },

  /** 批量吊销：指定 adminId（缺省为全部）的活跃会话；excludeCurrent=true 保留请求者当前会话 */
  revokeAllAdminSessions: async (payload: { adminId?: string; excludeCurrent?: boolean }) => {
    return adminAxios.post('/admin/sessions/revoke-all', payload);
  },

  /** 清理已结束会话（已吊销 / 已过期）：只删历史行，登录审计不受影响 */
  cleanupAdminSessions: async (payload: { adminId?: string }) => {
    return adminAxios.post('/admin/sessions/cleanup', payload);
  },
};
