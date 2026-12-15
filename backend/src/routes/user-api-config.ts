// 用户 API 配置路由
import express from 'express';
import { z } from 'zod';
import {
  findUserApiConfig,
  updateUserApiConfig,
  createUserApiConfig,
} from '../services/users/user-api-config.repo';
import { randomUUID as uuidv4 } from 'crypto';
import { getAPIGateway } from '../gateway/api-gateway';
import apiConfigService from '../services/platform/api-config.service';
import { safeHttpRequest } from '../utils/safe-http';
import { resolveChatCompletionsUrl } from '../gateway/api-gateway/chat-protocol-adapter';
import { decryptSecret, encryptSecret } from '../utils/secret-crypto';
import { getRequestContext } from '../gateway/api-gateway/context';
import { endpointsMatch } from '../utils/endpoint-identity';
import { getModelDefaults, isRetiredModelId } from '../config/models.config';
import { requireUser } from '../middleware/require-user';
import { validateBody } from '../core/validation';
import { AppError, BadRequestError, isAppError } from '../core/app-error';
import { logger } from '../utils/logger';

const SECRET_CONTEXT = 'main.user_api_configs.apiKey';

interface ModelsListResponse {
  data?: unknown;
}

interface ChatCompletionProbeResponse {
  model?: string;
}

const router = express.Router();

/**
 * PUT / 请求体：endpoint 可省略（保留现值）或显式 null；enabled 只在 boolean 时生效；
 * chatModel/reasoningModel 允许 null（清空）。请求体可缺省（handler 内 `req.body || {}`）。
 */
const userApiConfigBodySchema = z.object({
  endpoint: z.union([z.string(), z.null()], {
    invalid_type_error: 'endpoint 必须是字符串或 null'
  }).optional(),
  apiKey: z.string().nullable().optional(),
  chatModel: z.string().nullable().optional(),
  reasoningModel: z.string().nullable().optional(),
  enabled: z.boolean().optional()
}).passthrough().default({});

/** POST /models、POST /test 请求体：endpoint 必填性/连通性由 handler 判定（含业务文案），此处只约束类型。 */
const userApiConfigProbeBodySchema = z.object({
  endpoint: z.string().optional(),
  apiKey: z.string().nullable().optional(),
  model: z.string().optional()
}).passthrough().default({});

/**
 * 已下线模型回显归一（2026-10-19 用户拍板清理）：库里存量配置可能仍存 deepseek-v4-flash/pro，
 * 直接回显会把过时模型名带回设置页与下一次保存。只归一**已下线 id**，用户自有端点的任意
 * 未注册模型名照旧透传（BYOK 语义）。
 */
function normalizeRetiredModel(stored: string | null | undefined, fallback: string): string | null {
  const value = typeof stored === 'string' ? stored.trim() : '';
  if (!value) return null;
  return isRetiredModelId(value) ? fallback : value;
}

// 获取平台默认配置
router.get('/platform-default', async (req, res, next) => {
  try {
    const platformDefault = await apiConfigService.getPlatformDefault();
    res.json({ success: true, data: platformDefault });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[user-api-config] 获取平台默认配置失败:', error);
    next(new AppError('获取平台默认配置失败，请稍后重试', { status: 500, expose: true }));
  }
});

// 获取用户配置
router.get('/', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const config = await findUserApiConfig(userId);
    
    if (!config) {
      return res.json({
        success: true,
        data: { 
          enabled: false, 
          endpoint: null, 
          apiKey: null, 
          chatModel: null, 
          reasoningModel: null 
        }
      });
    }
    
    // 不返回实际 apiKey，只返回状态
    const modelDefaults = getModelDefaults();
    res.json({
      success: true,
      data: {
        enabled: config.enabled,
        endpoint: config.endpoint,
        apiKey: '',
        hasApiKey: !!config.apiKey,
        apiKeyStatus: config.apiKey ? '已配置' : '未配置',
        chatModel: normalizeRetiredModel(config.chatModel, modelDefaults.chat),
        reasoningModel: normalizeRetiredModel(config.reasoningModel, modelDefaults.reasoning),
      }
    });
  } catch (error) {
    next(error);
  }
});

// 更新用户配置
router.put('/', validateBody(userApiConfigBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const body = req.body || {};
    const { endpoint, apiKey, chatModel, reasoningModel, enabled } = body;
    
    const existing = await findUserApiConfig(userId);
    const endpointProvided = Object.prototype.hasOwnProperty.call(body, 'endpoint');
    if (endpointProvided && endpoint !== null && typeof endpoint !== 'string') {
      throw new BadRequestError('endpoint 必须是字符串或 null');
    }
    const finalEndpoint = endpointProvided
      ? (typeof endpoint === 'string' ? endpoint.trim() || null : null)
      : existing?.endpoint || null;
    const providedApiKey = typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : null;
    if (providedApiKey && !finalEndpoint) {
      throw new BadRequestError('配置 apiKey 时必须同时提供 endpoint');
    }
    const finalApiKey = finalEndpoint
      ? providedApiKey
        || (endpointsMatch(finalEndpoint, existing?.endpoint)
          ? decryptSecret(existing?.apiKey, SECRET_CONTEXT) || null
          : null)
      : null;
    const finalEnabled = typeof enabled === 'boolean' ? enabled : existing?.enabled ?? false;
    const finalChatModel = chatModel !== undefined ? chatModel : existing?.chatModel;
    const finalReasoningModel = reasoningModel !== undefined
      ? reasoningModel || finalChatModel
      : existing?.reasoningModel || finalChatModel;

    // 已下线模型禁止写回（2026-10-19 用户拍板清理）：旧客户端/旧表单提交过时 id 时明确拒绝，
    // 否则会把无法路由的模型名（deepseek-v4-flash / v4-pro）重新写进库并在下次回显。
    const retiredHit = [finalChatModel, finalReasoningModel]
      .find((value) => typeof value === 'string' && isRetiredModelId(value));
    if (retiredHit) {
      throw new BadRequestError(`模型 ${retiredHit} 已下线，请改用现行模型（如 ${getModelDefaults().chat}）`);
    }

    // 仅当 Endpoint 未变化时，空 apiKey 才表示保留已保存密钥。
    if (finalEnabled && (!finalEndpoint || !finalApiKey || !finalChatModel)) {
      throw new BadRequestError('启用时必须提供 endpoint、apiKey 和 chatModel');
    }
    
    if (existing) {
      await updateUserApiConfig({
        where: { userId },
        data: {
          endpoint: finalEndpoint,
          apiKey: encryptSecret(finalApiKey, SECRET_CONTEXT),
          chatModel: finalChatModel,
          reasoningModel: finalReasoningModel,
          enabled: finalEnabled,
          updatedAt: new Date(),
        }
      });
    } else {
      await createUserApiConfig({
        data: {
          id: uuidv4(),
          userId,
          endpoint: finalEndpoint,
          apiKey: encryptSecret(finalApiKey, SECRET_CONTEXT),
          chatModel: finalChatModel,
          reasoningModel: finalReasoningModel,
          enabled: finalEnabled,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
      });
    }
    
    getAPIGateway().invalidateCache(userId);
    
    res.json({ 
      success: true, 
      data: { 
        enabled: finalEnabled,
        endpoint: finalEndpoint,
        chatModel: finalChatModel,
        reasoningModel: finalReasoningModel
      } 
    });
  } catch (error) {
    next(error);
  }
});

// 禁用用户配置
router.delete('/', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    
    const existing = await findUserApiConfig(userId);
    
    if (existing) {
      await updateUserApiConfig({
        where: { userId },
        data: { enabled: false, updatedAt: new Date() }
      });
      
      getAPIGateway().invalidateCache(userId);
    }
    
    res.json({ success: true, message: '已禁用用户配置，将使用平台默认' });
  } catch (error) {
    next(error);
  }
});

// 获取第三方端点可用模型列表（OpenAI 兼容 /models；避免手填模型名）
router.post('/models', validateBody(userApiConfigProbeBodySchema), async (req, res, next) => {
  try {
    const { endpoint, apiKey } = req.body;
    const userId = requireUser(req).userId;
    const existing = await findUserApiConfig(userId);
    const requestedEndpoint = typeof endpoint === 'string' ? endpoint.trim() : '';
    const resolvedApiKey = typeof apiKey === 'string' && apiKey.trim()
      ? apiKey.trim()
      : endpointsMatch(requestedEndpoint, existing?.endpoint)
        ? decryptSecret(existing?.apiKey, SECRET_CONTEXT)
        : null;

    if (!requestedEndpoint || !resolvedApiKey) {
      throw new BadRequestError('需要提供 endpoint 和 apiKey');
    }

    const normalizedEndpoint = requestedEndpoint.replace(/\/+$/, '').replace(/\/v1$/, '');

    try {
      const response = await safeHttpRequest<ModelsListResponse>(`${normalizedEndpoint}/v1/models`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${resolvedApiKey}`,
          'Content-Type': 'application/json'
        },
        timeoutMs: 10000,
        privateNetworkPolicy: 'public-only',
        signal: getRequestContext().abortSignal
      });

      if (response.status < 200 || response.status >= 300) {
        logger.error('[user-api-config] 获取模型列表失败:', { status: response.status, statusText: response.statusText });
        throw new BadRequestError('获取模型列表失败，请检查端点与密钥配置');
      }

      const raw = response.data?.data;
      const models: string[] = Array.isArray(raw)
        ? (raw
          .map((m: unknown) => (
            typeof m === 'string'
              ? m
              : m && typeof m === 'object' && 'id' in m
                ? (m as { id?: unknown }).id
                : undefined
          ))
          .filter(Boolean) as string[])
        : [];
      if (!models.length) {
        throw new BadRequestError('端点未返回可用模型列表');
      }

      res.json({ success: true, data: { models } });
    } catch (error) {
      if (isAppError(error)) throw error;
      // 走 winston（secretRedactionFormat 会脱敏 Bearer/sk-/JWT）：console.error 直接打印
      // AxiosError，其 config.headers.Authorization 携带解密后的用户 API Key，会明文进 stdout。
      logger.error('[user-api-config] 获取模型列表失败:', error);
      throw new BadRequestError('获取模型列表失败，请检查端点与密钥配置');
    }
  } catch (error) {
    next(error);
  }
});

// 测试连接
router.post('/test', validateBody(userApiConfigProbeBodySchema), async (req, res, next) => {
  try {
    const { endpoint, apiKey, model } = req.body;
    const userId = requireUser(req).userId;
    const existing = await findUserApiConfig(userId);
    const requestedEndpoint = typeof endpoint === 'string' ? endpoint.trim() : '';
    const resolvedApiKey = typeof apiKey === 'string' && apiKey.trim()
      ? apiKey.trim()
      : endpointsMatch(requestedEndpoint, existing?.endpoint)
        ? decryptSecret(existing?.apiKey, SECRET_CONTEXT)
        : null;

    if (!requestedEndpoint || !resolvedApiKey) {
      throw new BadRequestError('需要提供 endpoint 和 apiKey');
    }
    
    const normalizedEndpoint = requestedEndpoint.replace(/\/+$/, '').replace(/\/v1$/, '');
    
    try {
      const resolvedModel = (model || process.env.AI_MODEL || '').trim();
      if (!resolvedModel) {
        throw new BadRequestError('未提供 model，且系统未配置 AI_MODEL');
      }

      const response = await safeHttpRequest<ChatCompletionProbeResponse>(resolveChatCompletionsUrl(normalizedEndpoint), {
        method: 'POST',
        body: {
          model: resolvedModel,
          messages: [{ role: 'user', content: 'Hello' }],
          max_tokens: 10
        },
        headers: {
          'Authorization': `Bearer ${resolvedApiKey}`,
          'Content-Type': 'application/json'
        },
        timeoutMs: 10000,
        privateNetworkPolicy: 'public-only',
        signal: getRequestContext().abortSignal
      });

      if (response.status < 200 || response.status >= 300) {
        logger.error('[user-api-config] 测试连接失败:', { status: response.status, statusText: response.statusText });
        throw new BadRequestError('连接失败，请检查端点与密钥配置');
      }
      
      res.json({ 
        success: true, 
        message: '连接成功', 
        data: { model: response.data.model }
      });
    } catch (error) {
      if (isAppError(error)) throw error;
      logger.error('[user-api-config] 测试连接失败:', error);
      throw new BadRequestError('连接失败，请检查端点与密钥配置');
    }
  } catch (error) {
    next(error);
  }
});

export default router;
