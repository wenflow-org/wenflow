// 用户 MCP 配置路由
import express from 'express';
import { z } from 'zod';
import {
  findUserMcpConfig,
  updateUserMcpConfig,
  createUserMcpConfig,
} from '../services/mcp/user-mcp-config.repo';
import { randomUUID as uuidv4 } from 'crypto';
import { safeHttpRequest } from '../utils/safe-http';
import { preserveNestedSecrets, preserveNestedSecretsById, toSecretSafeResponse } from '../utils/secret-redaction';
import { getGateway } from '../gateway';
import {
  normalizeStoredUserMcpHealthCheck,
  normalizeStoredUserMcpProviders,
  normalizeStoredUserMcpTools,
  parseUserMcpConfigUpdate,
  parseUserMcpProviders,
  parseUserMcpSecretJsonSafe,
  serializeUserMcpSecretJson,
  USER_MCP_SECRET_CONTEXTS,
  type UserMcpProviderConfig,
} from '../services/mcp/user-mcp-config.service';
import { requireUser } from '../middleware/require-user';
import { validateBody } from '../core/validation';
import { AppError, BadRequestError, NotFoundError } from '../core/app-error';
import { MCP_EXECUTION_ERROR_MAP } from '../core/mcp/mcp-error-map';

const PROVIDERS_CONTEXT = USER_MCP_SECRET_CONTEXTS.providers;
const TOOLS_CONTEXT = USER_MCP_SECRET_CONTEXTS.tools;
const HEALTH_CONTEXT = USER_MCP_SECRET_CONTEXTS.healthCheck;
const USER_MCP_VALIDATION_CODES = new Set([
  'MCP_CONFIG_INVALID',
  'MCP_PROVIDERS_INVALID',
  'MCP_PROVIDER_CONFIG_INVALID',
  'MCP_TOOLS_INVALID',
  'MCP_TOOL_CONFIG_INVALID',
  'MCP_USER_LOCAL_TOOL_FORBIDDEN'
]);

type UserMcpConfigUpdateData = Parameters<typeof updateUserMcpConfig>[0]['data'];
type UserMcpConfigCreateData = Parameters<typeof createUserMcpConfig>[0]['data'];
type UserMcpProviderProbeStatus = {
  id: string;
  name: string;
  status: 'online' | 'offline';
  responseTime: number | null;
};

function parseSecretJson<T>(value: string | null, context: string, fallback: T): T {
  return parseUserMcpSecretJsonSafe(value, context, fallback);
}

function serializeSecretJson(value: unknown, context: string): string {
  return serializeUserMcpSecretJson(value, context);
}

function readErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : '';
}

/**
 * D5-08：执行失败时安全透传可用 MCP 工具清单（仅这两个错误码由 mcp-tool Skill 附带）。
 * details 来自下层/上游，不能整体透传：只取 availableTools 白名单字段，限制数量与体积，
 * 并丢弃任意额外字段（防止未来下层错误夹带配置、密钥或内部诊断信息）。
 */
const AVAILABLE_TOOLS_ERROR_CODES = new Set(['MCP_TOOL_ID_REQUIRED', 'MCP_TOOL_NOT_FOUND']);
const MAX_AVAILABLE_TOOLS = 50;
const MAX_TOOL_TEXT_LENGTH = 200;
const MAX_TOOL_DESCRIPTION_LENGTH = 500;
const MAX_INPUT_SCHEMA_CHARS = 8192;
const MAX_INPUT_SCHEMA_DEPTH = 6;

function readErrorDetails(error: unknown): Record<string, unknown> | null {
  try {
    if (!error || typeof error !== 'object') return null;
    const details = (error as { details?: unknown }).details;
    return details && typeof details === 'object' && !Array.isArray(details)
      ? details as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function truncateText(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

function sanitizeJsonValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (depth > MAX_INPUT_SCHEMA_DEPTH || !value || typeof value !== 'object') return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);
  let out: unknown;
  if (Array.isArray(value)) {
    out = value.slice(0, 100)
      .map((item) => sanitizeJsonValue(item, depth + 1, seen))
      .filter((item) => item !== undefined);
  } else {
    const record: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value).slice(0, 100)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      const safeItem = sanitizeJsonValue(item, depth + 1, seen);
      if (safeItem !== undefined) record[key] = safeItem;
    }
    out = record;
  }
  seen.delete(value);
  return out;
}

function sanitizeInputSchema(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  const safe = sanitizeJsonValue(value, 0, new WeakSet<object>());
  if (safe === undefined) return undefined;
  try {
    return JSON.stringify(safe).length > MAX_INPUT_SCHEMA_CHARS ? undefined : safe;
  } catch {
    return undefined;
  }
}

function sanitizeAvailableTools(value: unknown): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(value)) return undefined;
  const tools: Array<Record<string, unknown>> = [];
  for (const item of value.slice(0, MAX_AVAILABLE_TOOLS)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const toolId = typeof record.toolId === 'string' ? truncateText(record.toolId.trim(), MAX_TOOL_TEXT_LENGTH) : '';
    if (!toolId) continue;
    const tool: Record<string, unknown> = { toolId };
    const serverId = typeof record.serverId === 'string' ? truncateText(record.serverId.trim(), MAX_TOOL_TEXT_LENGTH) : '';
    const name = typeof record.name === 'string' ? truncateText(record.name.trim(), MAX_TOOL_TEXT_LENGTH) : '';
    if (serverId) tool.serverId = serverId;
    if (name) tool.name = name;
    if (typeof record.description === 'string' && record.description.trim()) {
      tool.description = truncateText(record.description.trim(), MAX_TOOL_DESCRIPTION_LENGTH);
    }
    const inputSchema = sanitizeInputSchema(record.inputSchema);
    if (inputSchema !== undefined) tool.inputSchema = inputSchema;
    tools.push(tool);
  }
  return tools;
}

function readSafeErrorDetails(error: unknown, rawCode: string, mapped: boolean): Record<string, unknown> | undefined {
  if (!mapped || !AVAILABLE_TOOLS_ERROR_CODES.has(rawCode)) return undefined;
  const details = readErrorDetails(error);
  if (!details) return undefined;
  const availableTools = sanitizeAvailableTools(details.availableTools);
  return availableTools === undefined ? undefined : { availableTools };
}

function sendUserMcpValidationError(error: unknown, res: express.Response): boolean {
  if (!error || typeof error !== 'object') return false;
  const detail = error as { code?: unknown; status?: number; message?: string; details?: unknown };
  if (typeof detail.code !== 'string' || !USER_MCP_VALIDATION_CODES.has(detail.code)) return false;
  res.status(detail.status || 400).json({
    success: false,
    error: {
      code: detail.code,
      message: detail.message,
      ...(detail.details ? { details: detail.details } : {})
    }
  });
  return true;
}

const router = express.Router();

/*
 * MCP 配置的字段级校验（id/endpoint/model 白名单、拒绝数据库密文等）单一事实源在
 * services/mcp/user-mcp-config.service（parseUserMcpConfigUpdate / parseUserMcpProviders /
 * parseUserMcpTools），错误码为既有的 MCP_*（MCP_CONFIG_INVALID 等）。路由层 schema 只
 * 声明已知形状并保留未知字段透传，避免重复校验改变既有错误码/文案。
 */
const userMcpConfigBodySchema = z.object({
  providers: z.unknown().optional(),
  tools: z.unknown().optional(),
  routingStrategy: z.unknown().optional(),
  fallbackEnabled: z.unknown().optional(),
  healthCheck: z.unknown().optional()
}).passthrough();

const userMcpProviderBodySchema = z.object({
  id: z.unknown().optional(),
  name: z.unknown().optional(),
  type: z.unknown().optional(),
  endpoint: z.unknown().optional(),
  apiKey: z.unknown().optional(),
  models: z.unknown().optional(),
  defaultModel: z.unknown().optional(),
  priority: z.unknown().optional(),
  enabled: z.unknown().optional(),
  config: z.unknown().optional()
}).passthrough();

const userMcpTestConnectionBodySchema = z.object({
  endpoint: z.string().optional(),
  apiKey: z.string().optional()
}).passthrough().prefault({});

const userMcpToolExecuteBodySchema = z.object({
  // params 的「必须是对象」判定仍由 capability runtime（MCP_TOOL_PARAMS_INVALID）负责；
  // 无请求体时按原语义等价于 params 缺省（{}），故 default({})
  params: z.unknown().optional()
}).passthrough().prefault({});

// 获取用户 MCP 配置
router.get('/', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;

    const config = await findUserMcpConfig(userId);

    if (!config) {
      res.json({
        success: true,
        data: {
          providers: [],
          tools: [],
          routingStrategy: 'priority',
          fallbackEnabled: true,
          healthCheck: null
        }
      });
      return;
    }

    res.json({
      success: true,
      data: {
        providers: toSecretSafeResponse(normalizeStoredUserMcpProviders(
          parseSecretJson(config.providers, PROVIDERS_CONTEXT, [])
        )),
        tools: toSecretSafeResponse(normalizeStoredUserMcpTools(
          parseSecretJson(config.tools, TOOLS_CONTEXT, [])
        )),
        routingStrategy: config.routingStrategy,
        fallbackEnabled: config.fallbackEnabled,
        healthCheck: toSecretSafeResponse(normalizeStoredUserMcpHealthCheck(
          parseSecretJson(config.healthCheck, HEALTH_CONTEXT, null)
        ))
      }
    });
  } catch (error) {
    next(error);
  }
});

// 更新用户 MCP 配置
router.put('/', validateBody(userMcpConfigBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { providers, tools, routingStrategy, fallbackEnabled, healthCheck } = parseUserMcpConfigUpdate(req.body);

    let config = await findUserMcpConfig(userId);

    const existingProviders = normalizeStoredUserMcpProviders(
      parseSecretJson(config?.providers || null, PROVIDERS_CONTEXT, [])
    );
    const existingTools = normalizeStoredUserMcpTools(
      parseSecretJson(config?.tools || null, TOOLS_CONTEXT, [])
    );
    const existingHealthCheck = normalizeStoredUserMcpHealthCheck(
      parseSecretJson(config?.healthCheck || null, HEALTH_CONTEXT, null)
    );
    const mergedProviders = providers === undefined
      ? existingProviders
      : preserveNestedSecretsById(Array.isArray(providers) ? providers : [], existingProviders);
    const mergedTools = tools === undefined
      ? existingTools
      : preserveNestedSecretsById(tools, existingTools);
    const mergedHealthCheck = healthCheck === undefined
      ? existingHealthCheck
      : healthCheck === null
        ? null
        : preserveNestedSecrets(healthCheck, existingHealthCheck || {});
    const nextRoutingStrategy = routingStrategy || config?.routingStrategy || 'priority';
    const nextFallbackEnabled = fallbackEnabled ?? config?.fallbackEnabled ?? true;

    if (config) {
      const data: UserMcpConfigUpdateData = { updatedAt: new Date() };
      if (providers !== undefined) data.providers = serializeSecretJson(mergedProviders, PROVIDERS_CONTEXT);
      if (tools !== undefined) data.tools = serializeSecretJson(mergedTools, TOOLS_CONTEXT);
      if (routingStrategy !== undefined) data.routingStrategy = nextRoutingStrategy;
      if (fallbackEnabled !== undefined) data.fallbackEnabled = nextFallbackEnabled;
      if (healthCheck !== undefined) data.healthCheck = serializeSecretJson(mergedHealthCheck, HEALTH_CONTEXT);
      config = await updateUserMcpConfig({
        where: { userId },
        data
      });
    } else {
      const data: UserMcpConfigCreateData = {
        id: uuidv4(),
        providers: serializeSecretJson(mergedProviders, PROVIDERS_CONTEXT),
        tools: serializeSecretJson(mergedTools, TOOLS_CONTEXT),
        routingStrategy: nextRoutingStrategy,
        fallbackEnabled: nextFallbackEnabled,
        healthCheck: serializeSecretJson(mergedHealthCheck, HEALTH_CONTEXT),
        updatedAt: new Date(),
        users: {
          connect: { id: userId }
        }
      };
      config = await createUserMcpConfig({ data });
    }

    res.json({
      success: true,
      data: {
        providers: toSecretSafeResponse(mergedProviders),
        tools: toSecretSafeResponse(mergedTools),
        routingStrategy: nextRoutingStrategy,
        fallbackEnabled: nextFallbackEnabled,
        healthCheck: toSecretSafeResponse(mergedHealthCheck)
      }
    });
  } catch (error) {
    if (sendUserMcpValidationError(error, res)) return;
    next(error);
  }
});

// 获取供应商列表
router.get('/providers', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;

    const config = await findUserMcpConfig(userId);

    if (!config || !config.providers) {
      res.json({
        success: true,
        data: []
      });
      return;
    }

    const providers = normalizeStoredUserMcpProviders(parseSecretJson(config.providers, PROVIDERS_CONTEXT, []));
    res.json({
      success: true,
      data: toSecretSafeResponse(providers)
    });
  } catch (error) {
    next(error);
  }
});

// 添加供应商
router.post('/providers', validateBody(userMcpProviderBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    let provider = parseUserMcpProviders([req.body])[0];

    let config = await findUserMcpConfig(userId);

    // 显式标注元素类型：空数组字面量在「没走到赋值分支」的路径上会被推成 never[]
    let providers: UserMcpProviderConfig[] = [];
    if (config && config.providers) {
      providers = normalizeStoredUserMcpProviders(parseSecretJson(config.providers, PROVIDERS_CONTEXT, []));
    }

    provider = preserveNestedSecretsById([provider], providers)[0];

    // 检查是否已存在
    const existingIndex = providers.findIndex((s) => (
      String(s.id || '').trim().toLowerCase() === provider.id.toLowerCase()
    ));
    if (existingIndex >= 0) {
      providers[existingIndex] = provider;
    } else {
      providers.push(provider);
    }
    providers = parseUserMcpProviders(providers);

    config = await findUserMcpConfig(userId);

    if (config) {
      config = await updateUserMcpConfig({
        where: { userId },
        data: {
          providers: serializeSecretJson(providers, PROVIDERS_CONTEXT),
          updatedAt: new Date()
        }
      });
    } else {
      const data: UserMcpConfigCreateData = {
        id: uuidv4(),
        providers: serializeSecretJson(providers, PROVIDERS_CONTEXT),
        tools: serializeSecretJson([], TOOLS_CONTEXT),
        routingStrategy: 'priority',
        fallbackEnabled: true,
        healthCheck: serializeSecretJson({}, HEALTH_CONTEXT),
        updatedAt: new Date(),
        users: {
          connect: { id: userId }
        }
      };
      config = await createUserMcpConfig({ data });
    }

    res.json({
      success: true,
      data: { providers: toSecretSafeResponse(providers) }
    });
  } catch (error) {
    if (sendUserMcpValidationError(error, res)) return;
    next(error);
  }
});

// 删除供应商
router.delete('/providers/:id', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { id } = req.params;

    const config = await findUserMcpConfig(userId);

    if (!config || !config.providers) {
      throw new NotFoundError('配置不存在');
    }

    let providers = normalizeStoredUserMcpProviders(parseSecretJson(config.providers, PROVIDERS_CONTEXT, []));
    const normalizedId = id.trim().toLowerCase();
    providers = providers.filter((s) => String(s.id || '').trim().toLowerCase() !== normalizedId);

    await updateUserMcpConfig({
      where: { userId },
      data: {
        providers: serializeSecretJson(providers, PROVIDERS_CONTEXT),
        updatedAt: new Date()
      }
    });

    res.json({
      success: true,
      data: { providers: toSecretSafeResponse(providers) }
    });
  } catch (error) {
    next(error);
  }
});

// 通过统一 Capability Runtime 执行 MCP 工具
router.post('/tools/:id/execute', validateBody(userMcpToolExecuteBodySchema), async (req, res) => {
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  req.once?.('aborted', abort);
  res.once?.('close', abort);
  try {
    const result = await getGateway().executeSkill('mcp-tool', {
      toolId: req.params.id,
      params: req.body?.params === undefined ? {} : req.body.params,
      signal: abortController.signal,
    });

    res.json({
      success: true,
      data: result.output,
      metadata: { duration: result.duration },
    });
  } catch (error) {
    if (req.aborted || res.destroyed) return;
    const rawCode = readErrorCode(error);
    const mapped = rawCode === 'SKILL_DISABLED'
      ? { status: 403, message: '该能力已被当前用户禁用' }
      : Object.prototype.hasOwnProperty.call(MCP_EXECUTION_ERROR_MAP, rawCode)
        ? MCP_EXECUTION_ERROR_MAP[rawCode]
        : null;
    const code = mapped ? rawCode : 'MCP_TOOL_EXECUTION_FAILED';
    const status = mapped ? mapped.status : 500;
    const safeDetails = readSafeErrorDetails(error, rawCode, Boolean(mapped));
    res.status(status).json({
      success: false,
      error: {
        code,
        message: mapped ? mapped.message : 'MCP 工具执行失败',
        ...(safeDetails ? { details: safeDetails } : {}),
      },
    });
  } finally {
    req.off?.('aborted', abort);
    res.off?.('close', abort);
  }
});

// 测试供应商连接
router.post('/test-connection', validateBody(userMcpTestConnectionBodySchema), async (req, res, next) => {
  try {
    const { endpoint, apiKey } = req.body;

    if (!endpoint) {
      return next(new BadRequestError('需要提供 endpoint'));
    }

    try {
      const normalizedEndpoint = parseUserMcpProviders([{
        id: 'connection-test',
        name: 'connection-test',
        endpoint
      }])[0].endpoint.replace(/\/$/, '');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) {
        headers['Authorization'] = `Bearer ${apiKey}`;
      }

      const response = await safeHttpRequest<{ data?: unknown[] }>(`${normalizedEndpoint}/models`, {
        headers,
        timeoutMs: 5000,
        privateNetworkPolicy: 'public-only'
      });

      if (response.status < 200 || response.status >= 300) {
        throw new AppError(`HTTP ${response.status}: ${response.statusText}`, { status: 400 });
      }

      res.json({
        success: true,
        message: '连接成功',
        data: {
          models: response.data.data?.length || 0
        }
      });
    } catch {
      return next(new AppError('连接失败', { status: 400 }));
    }
  } catch (error) {
    next(error);
  }
});

// 获取服务状态
router.get('/status', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;

    const config = await findUserMcpConfig(userId);

    if (!config || !config.providers) {
      res.json({
        success: true,
        data: { providers: [] }
      });
      return;
    }

    const providers = normalizeStoredUserMcpProviders(parseSecretJson(config.providers, PROVIDERS_CONTEXT, []));
    // 安全加固：并发探测上限（分片串行），防止 /status 被用作并发出站请求放大面
    const MAX_CONCURRENT_STATUS_CHECKS = 5;
    const probeServer = async (provider: UserMcpProviderConfig): Promise<UserMcpProviderProbeStatus> => {
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (provider.apiKey) {
          headers['Authorization'] = `Bearer ${provider.apiKey}`;
        }

        const startTime = Date.now();
        const response = await safeHttpRequest(`${provider.endpoint}/models`, {
          headers,
          timeoutMs: 3000,
          privateNetworkPolicy: 'public-only'
        });
        if (response.status < 200 || response.status >= 300) {
          throw new AppError(`HTTP ${response.status}: ${response.statusText}`, { status: 400 });
        }
        const duration = Date.now() - startTime;

        return {
          id: provider.id,
          name: provider.name,
          status: 'online',
          responseTime: duration
        };
      } catch {
        return {
          id: provider.id,
          name: provider.name,
          status: 'offline',
          responseTime: null
        };
      }
    };

    const statuses: UserMcpProviderProbeStatus[] = [];
    for (let i = 0; i < providers.length; i += MAX_CONCURRENT_STATUS_CHECKS) {
      const chunk = providers.slice(i, i + MAX_CONCURRENT_STATUS_CHECKS);
      statuses.push(...(await Promise.all(chunk.map(probeServer))));
    }

    res.json({
      success: true,
      data: { providers: statuses }
    });
  } catch (error) {
    next(error);
  }
});

export default router;
