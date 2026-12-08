// 用户自定义功能 API
import api, { AI_REQUEST_TIMEOUT } from '@/utils/api';

const API_BASE = '/user';
const MCP_TOOL_REQUEST_TIMEOUT = AI_REQUEST_TIMEOUT + 30_000;
const USER_ME_BASE = '/users/me';

// ==================== 对话日志 ====================

export const getAgentLogs = async (params?: {
  page?: number;
  limit?: number;
  agentId?: string;
  capabilityType?: string;
  success?: boolean;
  includeSystem?: boolean;
  startDate?: string;
  endDate?: string;
}) => {
  return await api.get(`${USER_ME_BASE}/agent-logs`, { params });
};

export const getAgentLogDetail = async (logId: string, params?: {
  agentId?: string;
  capabilityType?: string;
  success?: boolean;
  includeSystem?: boolean;
  startDate?: string;
  endDate?: string;
}) => {
  // 详情复用列表的筛选口径（#225）：折叠组的条数由后端按同一 where 复算，
  // 不带筛选会让「同一条折叠行」在详情里回到默认口径、条数与列表不一致。
  return await api.get(`${USER_ME_BASE}/agent-logs/${logId}`, { params });
};

export const exportAgentLogs = async (params?: {
  agentId?: string;
  capabilityType?: string;
  success?: boolean;
  includeSystem?: boolean;
  startDate?: string;
  endDate?: string;
  format?: 'json' | 'csv';
}): Promise<Blob | { data?: unknown }> => {
  // 响应拦截器已解包：csv 时返回 Blob，json 时返回响应体
  return await api.get(`${USER_ME_BASE}/agent-logs/export`, {
    params,
    responseType: params?.format === 'csv' ? 'blob' : 'json'
  }) as unknown as Blob | { data?: unknown };
};

// ==================== API 配置 ====================

// 获取用户配置
export const getUserApiConfig = async () => {
  return await api.get(`${API_BASE}/api-config`);
};

// 更新用户配置
export const updateUserApiConfig = async (data: {
  endpoint: string;
  apiKey?: string;
  chatModel: string;
  reasoningModel: string;
  enabled: boolean;
}) => {
  return await api.put(`${API_BASE}/api-config`, data);
};

// 禁用用户配置
export const disableUserApiConfig = async () => {
  return await api.delete(`${API_BASE}/api-config`);
};

// 测试连接
export const testApiConnection = async (data: {
  endpoint: string;
  apiKey?: string;
  model: string;
}) => {
  return await api.post(`${API_BASE}/api-config/test`, data, { timeout: AI_REQUEST_TIMEOUT });
};

// 获取第三方端点可用模型列表
export const fetchApiModels = async (data: {
  endpoint: string;
  apiKey?: string;
}) => {
  return await api.post(`${API_BASE}/api-config/models`, data, { timeout: AI_REQUEST_TIMEOUT });
};

// ==================== MCP 配置 ====================

export interface UserMcpToolConfig {
  id: string;
  name: string;
  description: string;
  type: string;
  /** 'http'（默认，通用 HTTP 端点）/ 'mcp'（真 MCP server，工具由服务端发现，按 id:toolName 寻址） */
  transport?: 'http' | 'mcp';
  endpoint: string;
  apiKey?: string;
  apiKeyConfigured?: boolean;
  config?: { timeout?: number; toolsTtlMs?: number };
  enabled: boolean;
}

/** 用户侧「外挂服务/供应商」（LLM 供应商连接）；原名 servers，易与 MCP server 混淆 */
export interface UserMcpProviderConfig {
  id: string;
  name: string;
  endpoint: string;
  type?: 'openai' | 'anthropic' | 'openai-compatible';
  apiKey?: string;
  apiKeyConfigured?: boolean;
  models?: string[];
  defaultModel?: string;
  priority?: number;
  enabled?: boolean;
  config?: {
    temperature?: number;
    maxTokens?: number;
    timeout?: number;
  };
}

export type UserMcpRoutingStrategy = 'priority' | 'latency' | 'round-robin';

export interface UserMcpHealthCheckConfig {
  enabled?: boolean;
  interval?: number;
  timeout?: number;
  headers?: Record<string, string>;
  auth?: {
    type?: string;
    username?: string;
    password?: string;
    apiKey?: string;
    token?: string;
    clientId?: string;
    clientSecret?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
  };
  env?: Record<string, string>;
}

export const getUserMcpConfig = async () => {
  return await api.get(`${API_BASE}/mcp`);
};

export const updateUserMcpConfig = async (data: {
  providers?: UserMcpProviderConfig[];
  tools?: UserMcpToolConfig[];
  routingStrategy?: UserMcpRoutingStrategy;
  fallbackEnabled?: boolean;
  healthCheck?: UserMcpHealthCheckConfig | null;
}) => {
  return await api.put(`${API_BASE}/mcp`, data);
};

export const executeMcpTool = async (id: string, params: Record<string, unknown> = {}) => {
  return await api.post(`${API_BASE}/mcp/tools/${encodeURIComponent(id)}/execute`, { params }, {
    timeout: MCP_TOOL_REQUEST_TIMEOUT
  });
};

