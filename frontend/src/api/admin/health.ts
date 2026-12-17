// Admin 管理 API — 健康中心 / 术语表 / 反馈
import { adminAxios } from './client';
// 共享 DTO 单源在 @wenflow/contracts；本模块只保留请求封装，类型同名重导出保持调用方 import 不变。
import type {
  HealthCenterItemId,
  HealthCenterReport,
  HealthCenterFixResult,
  HealthCenterSummaryReport,
  GlossaryPayload,
} from '@wenflow/contracts';

export type {
  HealthCenterItemId,
  HealthCenterBase,
  HealthCenterSemantics,
  HealthSeverity,
  HealthCenterItem,
  HealthCenterSummary,
  HealthCenterReport,
  HealthCenterFixResult,
  HealthCompletionState,
  HealthDriftSummary,
  HealthReconciliationSummary,
  HealthCompletionSummary,
  HealthGlobalSummary,
  HealthCenterSummaryReport,
  GlossaryTerm,
  GlossaryPayload,
} from '@wenflow/contracts';

// ============================================================
// 健康中心（漂移/健康提醒聚合，编排图页顶部健康区数据源）
// 契约：GET /api/admin/health-center（60s 缓存，refresh=1 强制）、
//       POST /api/admin/health-center/fix（body: { id }，仅 fixable 类）
// ============================================================

// ============================================================
// 巡检工作台聚合（G1：GET /api/admin/health-center/summary）
// 一次请求返回五分组：健康 14 项 + 2 项运行时观测 / 漂移三义 / 对账 W1-W3 / 完成度五档 / 全局统计
// ============================================================

export const adminHealthCenterApi = {
  /**
   * 统一健康清单；refresh=true 时绕过 60s 缓存强制重算。
   */
  get: async (refresh = false) => {
    return adminAxios.get<{ success: boolean; data: HealthCenterReport }>('/admin/health-center', {
      params: refresh ? { refresh: 1 } : {},
    });
  },

  /**
   * 巡检聚合（G1 一页式巡检工作台）：健康 14 项 + 2 项运行时观测 + 漂移 + 对账 + 完成度 + 全局统计；
   * refresh=true 时绕过 60s 缓存强制重算（?refresh=1）。
   */
  getSummary: async (refresh = false) => {
    return adminAxios.get<{ success: boolean; data: HealthCenterSummaryReport }>(
      '/admin/health-center/summary',
      { params: refresh ? { refresh: 1 } : {} },
    );
  },

  /**
   * 一键修复（仅 fixable：w4-corehash / field-routing / snapshots）；
   * manual 类后端返回 409 + 指引。
   */
  fix: async (id: HealthCenterItemId) => {
    return adminAxios.post<{ success: boolean; data: HealthCenterFixResult }>('/admin/health-center/fix', { id });
  },
};

export const adminGlossaryApi = {
  get: async () => {
    return adminAxios.get<{ success: boolean; data: GlossaryPayload }>('/admin/glossary');
  },
};

/**
 * 用户反馈中心（前台教学反馈的收集与处理）
 */
export const adminFeedbackApi = {
  list: async (params?: {
    page?: number;
    limit?: number;
    maxRating?: number;
    status?: 'new' | 'triaged' | 'resolved' | 'dismissed';
    userId?: string;
    taskId?: string;
    /** includeTest=true 是按 id 直查虚拟账号的逃生口（不是页面视角）；默认全部非虚拟账号 */
    includeTest?: boolean;
  }) => {
    return adminAxios.get('/admin/feedback', { params });
  },
  getDetail: async (feedbackId: string) => {
    return adminAxios.get(`/admin/feedback/${encodeURIComponent(feedbackId)}`);
  },
  update: async (
    feedbackId: string,
    payload: {
      status?: 'new' | 'triaged' | 'resolved' | 'dismissed';
      assigneeAdminId?: string | null;
      internalNote?: string | null;
    }
  ) => {
    return adminAxios.patch(`/admin/feedback/${encodeURIComponent(feedbackId)}`, payload);
  },
  getTrend: async (days = 30) => {
    return adminAxios.get('/admin/feedback/trend', { params: { days } });
  }
};
