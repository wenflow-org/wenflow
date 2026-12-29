// Admin 管理 API — 运维域
// 成本 / Goal 会话 / 公告 / MCP / 插件 / 运维工具 / 通知 / 内容抽检。
import { AI_REQUEST_TIMEOUT } from '@/utils/api';
import { adminAxios } from './client';
// 共享 DTO 单源在 @wenflow/contracts；本模块只保留请求封装，类型同名重导出保持调用方 import 不变。
import type {
  TokenCostScope, NotificationItem, ContentReviewItem,
  McpToolCreateRequest, McpToolUpdateRequest, McpToolListResponse,
  McpToolMutationResponse, McpToolTestResponse, McpDiscoveredToolsResponse,
} from '@wenflow/contracts';

export type {
  TokenCostScope, NotificationItem, ContentReviewItem,
  McpToolTransport, McpWireTransport, McpAuthType,
  McpToolRuntimeConfig, McpToolRuntimeConfigInput, McpToolAuthConfig, McpToolAuthInput,
  McpToolWritePayload, McpToolItem, McpToolCreateRequest, McpToolUpdateRequest,
  McpToolTestData, McpToolTestResponse, McpDiscoveredTool, McpDiscoveredToolsResponse,
  McpToolListData, McpToolListResponse, McpToolMutationResponse,
} from '@wenflow/contracts';

/* token-cost 四个端点是全表聚合慢查询（冷载实测 7 天窗 ~11.6s、90 天窗 ~21.7s；
   负载下可超默认 30s 被 axios abort——走查 F8-3 的 net::ERR_ABORTED @30007ms）。
   分析页非操作面，单点放宽到 2min；其余 admin 请求保持 30s 默认不变。 */
const TOKEN_COST_REQUEST_TIMEOUT_MS = 120000;

/**
 * Token 成本统计（LLM 用量与成本透视）
 */
export const adminTokenCostApi = {
  /** 总览：总量 / 调用数 / 失败数 / prompt·completion 拆分 / 按天趋势（含逐日金额） */
  getSummary: async (params?: { days?: number; scope?: TokenCostScope }) => {
    return adminAxios.get('/admin/token-cost/summary', {
      params,
      timeout: TOKEN_COST_REQUEST_TIMEOUT_MS,
    });
  },
  /** per-agent（skill）token 排行 */
  getBySkill: async (params?: { days?: number; scope?: TokenCostScope }) => {
    return adminAxios.get('/admin/token-cost/by-skill', {
      params,
      timeout: TOKEN_COST_REQUEST_TIMEOUT_MS,
    });
  },
  /** per-user token 排行（q=按 用户ID/昵称/邮箱 服务端搜索） */
  getByUser: async (params?: { days?: number; scope?: TokenCostScope; limit?: number; q?: string }) => {
    return adminAxios.get('/admin/token-cost/by-user', {
      params,
      timeout: TOKEN_COST_REQUEST_TIMEOUT_MS,
    });
  },
  /** per-model token 排行 */
  getByModel: async (params?: { days?: number; scope?: TokenCostScope }) => {
    return adminAxios.get('/admin/token-cost/by-model', {
      params,
      timeout: TOKEN_COST_REQUEST_TIMEOUT_MS,
    });
  },
};

/**
 * Goal 会话管理（目标对话 → 路径生成源头）
 */
export const adminGoalConversationsApi = {
  list: async (params?: {
    page?: number; limit?: number; status?: string; userId?: string;
    includeTest?: boolean;
    /** 数据范围（2026-12-05）：real=真实（默认）/ test=只看测试审计 / all=全部非虚拟。
     *  页头三段器直接传这一档；后端 buildListScopeWhere 与 KPI 同源解析。 */
    scope?: 'real' | 'test' | 'all';
    /** 旧参数：默认 true 排除测试/审计账号。scope 给了就以 scope 为准。 */
    excludeTest?: boolean;
  }) => {
    return adminAxios.get('/admin/goal-conversations', { params });
  },
  getDetail: async (id: string) => {
    return adminAxios.get(`/admin/goal-conversations/${encodeURIComponent(id)}`);
  },
  remove: async (id: string) => {
    return adminAxios.delete(`/admin/goal-conversations/${encodeURIComponent(id)}`);
  },
  regeneratePath: async (id: string) => {
    // LLM 上游调用（Path 重生成）：放宽到 AI 请求超时
    return adminAxios.post(`/admin/goal-conversations/${encodeURIComponent(id)}/regenerate-path`, undefined, { timeout: AI_REQUEST_TIMEOUT });
  },
  getStats: async (includeTest?: boolean, testOnly?: boolean, qaOnly?: boolean, excludeTest?: boolean, scope?: 'real' | 'test' | 'all') => {
    return adminAxios.get('/admin/goal-conversations/stats/overview', {
      params: { includeTest, testOnly: testOnly || undefined, qaOnly: qaOnly || undefined, excludeTest, scope },
    });
  }
};

/**
 * 平台公告管理
 */
export const adminAnnouncementsApi = {
  list: async () => {
    return adminAxios.get('/admin/announcements');
  },
  create: async (data: Record<string, unknown>) => {
    return adminAxios.post('/admin/announcements', data);
  },
  update: async (id: string, data: Record<string, unknown>) => {
    return adminAxios.put(`/admin/announcements/${encodeURIComponent(id)}`, data);
  },
  publish: async (id: string) => {
    return adminAxios.put(`/admin/announcements/${encodeURIComponent(id)}/publish`);
  },
  archive: async (id: string) => {
    return adminAxios.put(`/admin/announcements/${encodeURIComponent(id)}/archive`);
  },
  remove: async (id: string) => {
    return adminAxios.delete(`/admin/announcements/${encodeURIComponent(id)}`);
  }
};

/**
 * 平台 MCP 工具管理（外挂能力页）
 */
export const adminMcpApi = {
  list: async () => {
    return adminAxios.get<McpToolListResponse>('/admin/mcp');
  },
  createTool: async (data: McpToolCreateRequest) => {
    return adminAxios.post<McpToolMutationResponse>('/admin/mcp/tools', data);
  },
  updateTool: async (id: string, data: McpToolUpdateRequest) => {
    return adminAxios.put<McpToolMutationResponse>(`/admin/mcp/tools/${encodeURIComponent(id)}`, data);
  },
  removeTool: async (id: string) => {
    return adminAxios.delete(`/admin/mcp/tools/${encodeURIComponent(id)}`);
  },
  testTool: async (id: string) => {
    return adminAxios.post<McpToolTestResponse>(`/admin/mcp/tools/${encodeURIComponent(id)}/test`);
  },
  /** 列出真 MCP server 发现到的工具（transport='mcp'）；refresh=true 强制重取 */
  listMcpTools: async (id: string, refresh = false) => {
    return adminAxios.get<McpDiscoveredToolsResponse>(`/admin/mcp/tools/${encodeURIComponent(id)}/mcp-tools`, {
      params: refresh ? { refresh: 1 } : undefined
    });
  }
};

/**
 * 插件启停（2026-10-24）：插件 = 能力 bundle，停用后成员 Skill 在统一分发点被拦截。
 * 状态落 platform_settings.pluginStates；缺省全启用。
 */
export const adminPluginsApi = {
  list: async () => {
    return adminAxios.get('/admin/plugins');
  },
  setEnabled: async (pluginId: string, enabled: boolean) => {
    return adminAxios.put(`/admin/plugins/${encodeURIComponent(pluginId)}`, { enabled });
  },
  /**
   * 插件外部服务配置（2026-10-24「联网是配置模型吗」）：
   * 联网 = 搜索 / 抓取 provider；决策 = 判定模型端点；生图 = 生图端点与模型。
   * 与 Skill 的 LLM 模型绑定无关。
   */
  getConfig: async () => {
    return adminAxios.get('/admin/plugins/config');
  },
  saveConfig: async (
    pluginId: string,
    providers: Record<string, Record<string, string | null> & { clearKey?: boolean }>,
    /** 通道优先级（channelId → providerId 顺序）；不传 = 不动已保存的顺序 */
    orders?: Record<string, string[]>
  ) => {
    return adminAxios.put(`/admin/plugins/config/${encodeURIComponent(pluginId)}`, {
      providers,
      ...(orders ? { orders } : {})
    });
  },
  /**
   * 单个 provider 的连通性测试（2026-11-07）：只探点名的这一家、不进降级链，
   * 失败时后端把上游原文放在 error 里（网关 / 额度 / 鉴权各有各的说法，前端不再包装）。
   */
  testProvider: async (pluginId: string, providerId: string) => {
    return adminAxios.post(
      `/admin/plugins/config/${encodeURIComponent(pluginId)}/providers/${encodeURIComponent(providerId)}/test`
    );
  }
};

// ============================================================
// 运维工具（admin 后台：时间推进模拟 / outbox 死信重放）
// 后端：backend/src/routes/admin/devtools.ts
// ============================================================

export const adminDevtoolsApi = {
  /** outbox 死信清单（终态死信：worker 不再拾取，需人工确认后重放） */
  getOutboxDead: async () => {
    return adminAxios.get<{ success: boolean; data: { deadCount: number; items: Array<{ id: string; eventType: string; userId: string | null; aggregateId: string | null; attemptCount: number; lastError: string | null; occurredAt: string }> } }>(
      '/admin/devtools/outbox/dead'
    );
  },

  /** 死信重放（eventType 可选；缺省全部；force 用于确认根因已修复后放行毒丸） */
  requeueOutboxDead: async (eventType?: string, force?: boolean) => {
    return adminAxios.post('/admin/devtools/outbox/requeue-dead', { eventType, ...(force ? { force: true } : {}) });
  },
};

// ============================================================
// 站内通知管理（admin 后台：全员/定向推送）
// 后端：backend/src/routes/admin/notifications.ts
// ============================================================

export const adminNotificationsApi = {
  list: async (params?: { page?: number; limit?: number; userId?: string; kind?: string; unreadOnly?: boolean; sort?: 'createdAt' | 'isRead'; order?: 'asc' | 'desc' }) => {
    return adminAxios.get<{ success: boolean; data: { items: NotificationItem[]; pagination: { total: number; page: number; limit: number }; unreadTotal: number } }>(
      '/admin/notifications',
      { params }
    );
  },
  send: async (payload: { title: string; body?: string; kind?: string; scope: 'all' | 'user'; userId?: string; link?: string }) => {
    return adminAxios.post('/admin/notifications', payload);
  },
  remove: async (id: string) => {
    return adminAxios.delete(`/admin/notifications/${encodeURIComponent(id)}`);
  },
  /** 管理员把一条通知标记为已读（2026-11-11 管理台困惑测试 #10） */
  markRead: async (id: string) => {
    return adminAxios.patch(`/admin/notifications/${encodeURIComponent(id)}/read`);
  },
};

/* ===== 运营可观测（2026-10-21）：洞察可靠性 / 内容抽检 ===== */

export const adminOpsApi = {
  insightReliability: async (userId: string, pathId?: string) => {
    return adminAxios.get<{ success: boolean; data: { n: number; hits: number; misses: number; hitRate: number | null } }>(
      '/admin/ops/insight-reliability',
      { params: { userId, ...(pathId ? { pathId } : {}) } }
    )
  },
}

export const adminContentReviewApi = {
  list: async (params?: { days?: number; rate?: number; realOnly?: boolean; limit?: number }) => {
    return adminAxios.get<{ success: boolean; data: {
      windowDays: number
      rate: number
      sampled: number
      labeled: number
      coverage: number
      incorrect: number
      unsure: number
      correct: number
      errorRate: number | null
      outsideSample: number
      items: ContentReviewItem[]
    } }>('/admin/content-review', { params })
  },
  label: async (payload: { messageId: number; verdict: 'correct' | 'incorrect' | 'unsure'; note?: string }) => {
    return adminAxios.post('/admin/content-review/label', payload)
  },
}

// ============================================================
// 运维工具：后台任务队列（B-07）与结算失败重试（B-08）
// 后端：backend/src/routes/admin/background-jobs.ts
//       backend/src/routes/admin/session-finalization-recovery.ts
// ============================================================

export type AdminBackgroundJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

/** 管理端队列行（后端不回 payloadJson）：排障必需列 + 最近错误。 */
export interface AdminBackgroundJobRow {
  id: string;
  jobType: string;
  dedupeKey: string | null;
  status: AdminBackgroundJobStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  lockedUntil: string | null;
  heartbeatAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminBackgroundJobCounts {
  pending: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
}

export interface AdminBackgroundJobList {
  items: AdminBackgroundJobRow[];
  counts: AdminBackgroundJobCounts;
  limit: number;
}

export interface AdminBackgroundJobListParams {
  status?: AdminBackgroundJobStatus;
  jobType?: string;
  limit?: number;
}

/**
 * 后台任务队列运维（B-07）：列表 + 状态计数、重排 failed/cancelled、取消 pending。
 * 业务门禁由后端以 404/409 给出（非 failed/cancelled、running 等），调用方原样展示 message/code。
 */
export const adminBackgroundJobsApi = {
  list: async (params?: AdminBackgroundJobListParams) => {
    return adminAxios.get<{ success: boolean; data: AdminBackgroundJobList }>('/admin/background-jobs', { params });
  },
  /** 重排 failed / cancelled 行（attempts 归零）；409 时返回当前状态说明 */
  requeue: async (id: string) => {
    return adminAxios.post<{ success: boolean; data: { id: string; status: AdminBackgroundJobStatus; job: AdminBackgroundJobRow } }>(
      `/admin/background-jobs/${encodeURIComponent(id)}/requeue`,
    );
  },
  /** 取消 pending 行；running 需等租约过期回收（后端 409 带原因） */
  cancel: async (id: string) => {
    return adminAxios.post<{ success: boolean; data: { id: string; status: AdminBackgroundJobStatus } }>(
      `/admin/background-jobs/${encodeURIComponent(id)}/cancel`,
    );
  },
};

export interface AdminFinalizationRetryResult {
  action: 'end_only' | 'complete_task' | 'complete_review' | string;
  endReason: string;
  operationId: string;
  result: { status?: string; operationId?: string; [key: string]: unknown } | null;
}

/**
 * 结算失败人工重试（B-08）：按持久化失败步骤重驱同一 finalize。
 * 没有可恢复失败 → 409；会话不存在 → 404；契约门等业务拒绝原样透出 code/message。
 */
export const adminSessionRecoveryApi = {
  retryFinalization: async (sessionId: string) => {
    return adminAxios.post<{ success: boolean; data: AdminFinalizationRetryResult }>(
      `/admin/session-recovery/${encodeURIComponent(sessionId)}/retry-finalization`,
    );
  },
};
