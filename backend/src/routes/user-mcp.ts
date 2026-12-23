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
const MCP_EXECUTION_ERROR_MESSAGES: Record<string, string> = {
  MCP_TOOL_ID_REQUIRED: 'MCP toolId 不能为空',
  MCP_TOOL_PARAMS_INVALID: 'MCP params 必须是对象',
  MCP_TOOL_NOT_FOUND: 'MCP 工具不存在',
  MCP_TOOL_DISABLED: 'MCP 工具已禁用',
  MCP_USER_LOCAL_TOOL_FORBIDDEN: '用户 MCP 配置不允许声明服务器本地工具',
  MCP_TOOL_ENDPOINT_FORBIDDEN: 'MCP 工具地址不允许访问',
  MCP_TOOL_CONFIG_INVALID: 'MCP 工具配置无效',
  MCP_UPSTREAM_HTTP_ERROR: 'MCP 上游工具返回错误',
  MCP_UPSTREAM_UNAVAILABLE: 'MCP 上游工具暂时不可用',
  MCP_UPSTREAM_TIMEOUT: 'MCP 上游工具响应超时',
  MCP_TOOL_EXECUTION_FAILED: 'MCP 工具执行失败',
  SKILL_DISABLED: '该能力已被当前用户禁用'
};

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
    const code = Object.prototype.hasOwnProperty.call(MCP_EXECUTION_ERROR_MESSAGES, rawCode)
      ? rawCode
      : 'MCP_TOOL_EXECUTION_FAILED';
    const status = code === 'MCP_USER_LOCAL_TOOL_FORBIDDEN'
      || code === 'MCP_TOOL_ENDPOINT_FORBIDDEN'
      || code === 'MCP_TOOL_DISABLED'
      || code === 'SKILL_DISABLED'
      ? 403
      : code === 'MCP_TOOL_NOT_FOUND'
        ? 404
        : code === 'MCP_UPSTREAM_TIMEOUT'
          ? 504
          : code === 'MCP_UPSTREAM_HTTP_ERROR' || code === 'MCP_UPSTREAM_UNAVAILABLE'
            ? 502
            : code === 'MCP_TOOL_ID_REQUIRED'
              || code === 'MCP_TOOL_PARAMS_INVALID'
              || code === 'MCP_TOOL_CONFIG_INVALID'
              ? 400
              : 500;
    res.status(status).json({
      success: false,
      error: {
        code,
        message: MCP_EXECUTION_ERROR_MESSAGES[code] || 'MCP 工具执行失败',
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
