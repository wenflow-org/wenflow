// Admin 管理 API — 答案暴露日志（C7 只读查询）
// 契约：GET /api/admin/ops/answer-exposure-logs?userId=&pathId=&sessionId=&limit=
// 管理端鉴权（ops-observability 已挂 adminRouteMiddleware）；跨用户只读，只返回元数据/hash/诊断，
// 不含学习者原文。limit 默认 50，后端夹在 1..200；结果按 occurredAt 倒序。
import { adminAxios } from './client';

export interface AnswerExposureLogQuery {
  userId?: string;
  pathId?: string;
  sessionId?: string;
  limit?: number;
}

/** 独立 answer_exposure_log 行（与后端 AnswerExposureLogRecord 同形）。 */
export interface AnswerExposureLogItem {
  id: string;
  eventId: string;
  userId: string;
  pathId: string | null;
  taskId: string | null;
  sessionId: string;
  messageId: number;
  mode: string;
  decisionSource: string;
  cap: string;
  lexicalCap: string;
  semanticCap: string | null;
  semanticOk: boolean | null;
  exposureUnavailable: boolean;
  occurredAt: string;
  payload: Record<string, unknown> | null;
}

export interface AnswerExposureLogsData {
  items: AnswerExposureLogItem[];
  count: number;
}

/** 过滤参数只带非空值（空串/未填不发送），limit 交由后端校验夹取。 */
export function compactAnswerExposureLogQuery(params: AnswerExposureLogQuery = {}): Record<string, string | number> {
  const query: Record<string, string | number> = {};
  const userId = (params.userId || '').trim();
  const pathId = (params.pathId || '').trim();
  const sessionId = (params.sessionId || '').trim();
  if (userId) query.userId = userId;
  if (pathId) query.pathId = pathId;
  if (sessionId) query.sessionId = sessionId;
  if (typeof params.limit === 'number' && Number.isFinite(params.limit)) query.limit = params.limit;
  return query;
}

export const adminAnswerExposureLogsApi = {
  /** 读取答案暴露日志（管理端跨用户只读；调用方负责读取 success/data.items 信封）。 */
  list: async (params: AnswerExposureLogQuery = {}) => {
    return adminAxios.get('/admin/ops/answer-exposure-logs', { params: compactAnswerExposureLogQuery(params) });
  },
};
