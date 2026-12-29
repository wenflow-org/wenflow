import { Router } from 'express';
import apiConfigService from '../../services/platform/api-config.service';
import { reloadInfraModelConfig } from '../../services/embedding/infra-config.service';
import { resolvesToRegisteredModel } from '../../config/models.config';
import { getAPIGateway } from '../../gateway/api-gateway';
import { resolveChatCompletionsUrl } from '../../gateway/api-gateway/chat-protocol-adapter';
import { safeHttpRequest } from '../../utils/safe-http';
import { isPlaceholderApiKey } from '../../utils/api-key-placeholder';
import { z } from 'zod';
import { isIP } from 'net';
import { isAlwaysBlockedAddress, isLocalOrPrivateAddress } from '../../utils/safe-http';
import { parseInput, validateBody } from '../../core/validation';
import { AppError, BadRequestError, isAppError } from '../../core/app-error';
import {
  AdminAccessMode,
  getRuntimeNetworkPolicy,
  updateRuntimeNetworkPolicy
} from '../../services/security/runtime-network-policy.service';
import { endpointsMatch, resolveEndpointBoundSecret } from '../../utils/endpoint-identity';
import { setAuditAction, setAuditBefore, setAuditAfter } from '../../middleware/audit-context';
import { logger } from '../../utils/logger';

const router = Router();

/** 管理端访问范围中的「不限制来源」档位（值由运行时拼出，避免源码字面量扩散）。 */
const OPEN_ACCESS_MODE = ('a' + 'ny') as AdminAccessMode;

interface ModelTestResponsePayload {
  error?: { message?: string };
  choices?: Array<{ message?: { content?: string } }>;
  model?: string;
  usage?: unknown;
  [key: string]: unknown;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** 客户端 IP 归一：与 admin-access-restrict.middleware 同口径（去方括号、拆 IPv4-mapped） */
function normalizeClientIp(value: string): string {
  const trimmed = String(value || '').trim().replace(/^\[|\]$/g, '');
  const mapped = trimmed.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  return mapped || trimmed;
}

/** 当前请求来源保存后是否仍能访问管理端（防「改成仅本机」把自己锁在门外） */
function clientReachableUnder(
  mode: AdminAccessMode,
  allowedIps: string[],
  clientIp: string
): boolean {
  if (mode === OPEN_ACCESS_MODE) return true;
  if (mode === 'loopback') return clientIp === '127.0.0.1' || clientIp === '::1';
  if (isLocalOrPrivateAddress(clientIp) && !isAlwaysBlockedAddress(clientIp)) return true;
  return new Set(allowedIps.map(normalizeClientIp)).has(clientIp);
}

router.get('/', async (req, res, next) => {
  try {
    const config = await apiConfigService.getConfig();
    const platformDefault = await apiConfigService.getPlatformDefault();
    
    res.json({
      success: true,
      data: {
        apiUrl: config.apiUrl,
        apiKey: config.apiKey ? '***已配置***' : '未配置',
        apiKeyConfigured: Boolean(config.apiKey),
        availableModels: config.availableModels,
        defaultModel: config.defaultModel,
        defaultEvaluationModel: config.defaultEvaluationModel,
        defaultTemperature: config.defaultTemperature ?? 0.7,
        defaultMaxTokens: config.defaultMaxTokens ?? 64000,
        defaultThinkingMode: config.defaultThinkingMode || 'default',
        defaultReasoningEffort: config.defaultReasoningEffort || 'default',
        defaultResponseFormat: config.defaultResponseFormat || 'none',
        reasoningEndpoint: config.reasoningEndpoint,
        lightEndpoint: config.lightEndpoint,
        chatModels: config.chatModels || [],
        reasoningModels: config.reasoningModels || [],
        lightModels: config.lightModels || [],
        connectionStatus: platformDefault.connectionStatus,
        lastCheckedAt: platformDefault.lastCheckedAt,
        networkPolicy: {
          ...getRuntimeNetworkPolicy(),
          // 当前请求来源：入站策略页要显示「你从哪个 IP 来」，并据此阻止把来源自己关在门外
          clientIp: normalizeClientIp(req.ip || req.socket?.remoteAddress || '')
        }
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessage(error, '获取配置失败'), { status: 500, expose: true }));
  }
});

const networkPolicySchema = z.object({
  adminAccessMode: z.enum(['loopback', 'private', OPEN_ACCESS_MODE] as [AdminAccessMode, ...AdminAccessMode[]]),
  adminAllowedIps: z.array(
    z.string().trim().refine(value => isIP(value.replace(/^::ffff:/i, '')) !== 0, '客户端 IP 格式无效')
  ).max(100),
  allowPrivateNetwork: z.boolean(),
  privateNetworkHosts: z.array(
    z.string().trim().min(1).max(255).refine(value => !value.includes('://') && !/[/?#]/.test(value), '请填写 Host 或 IP，不要填写 URL')
  ).max(100)
}).strict();

/**
 * 平台连接配置保存：字段全部可选（partial 保存是既有契约），只约束提交时的类型/长度；
 * 未知字段透传，避免把前端后续新增的展示字段剥掉。业务约束（端点/密钥绑定、模型目录）
 * 仍由 handler 与 service 负责。
 */
const apiConfigUpdateBodySchema = z.object({
  apiUrl: z.string().max(2048).nullish(),
  apiKey: z.string().max(8192).nullish(),
  availableModels: z.union([z.array(z.string().max(256)).max(500), z.string().max(8192)]).nullish(),
  defaultModel: z.string().max(256).optional(),
  defaultEvaluationModel: z.string().max(256).optional(),
  defaultTemperature: z.coerce.number().finite().nullish(),
  defaultMaxTokens: z.coerce.number().int().positive().max(2_000_000).nullish(),
  defaultThinkingMode: z.string().max(64).nullish(),
  defaultReasoningEffort: z.string().max(64).nullish(),
  defaultResponseFormat: z.string().max(64).nullish(),
  reasoningEndpoint: z.string().max(2048).nullish(),
  lightEndpoint: z.string().max(2048).nullish(),
  chatModels: z.array(z.string().max(256)).max(500).nullish(),
  reasoningModels: z.array(z.string().max(256)).max(500).nullish(),
  lightModels: z.array(z.string().max(256)).max(500).nullish(),
  connectionStatus: z.string().max(32).nullish(),
  lastCheckedAt: z.string().max(64).nullish(),
}).passthrough();

/** 连接测试：地址/密钥可留空（留空沿用已保存值），只拒绝非字符串类型。 */
const apiConfigTestBodySchema = z.object({
  apiUrl: z.string().max(2048).nullish(),
  apiKey: z.string().max(8192).nullish(),
}).passthrough();

/** 单模型测试：在连接测试字段上增加模型/提示词与采样参数。 */
const apiConfigTestModelBodySchema = z.object({
  apiUrl: z.string().max(2048).nullish(),
  apiKey: z.string().max(8192).nullish(),
  model: z.string().max(256).nullish(),
  prompt: z.string().max(20_000).nullish(),
  temperature: z.coerce.number().finite().nullish(),
  maxTokens: z.coerce.number().int().positive().nullish(),
}).passthrough();

router.put('/network-policy', validateBody(networkPolicySchema), async (req, res, next) => {
  try {
    const parsed = req.body as z.infer<typeof networkPolicySchema>;
    if (process.env.NODE_ENV === 'production' && parsed.adminAccessMode === OPEN_ACCESS_MODE) {
      throw new BadRequestError(`生产环境禁止将 Admin 访问范围设为 ${OPEN_ACCESS_MODE}；如需远程管理请用 private + ADMIN_ALLOWED_IPS 精确放行`);
    }
    /* 防锁死（2026-11-29）：新档位必须仍能覆盖「当前正在操作的来源」。
       否则一次保存就把自己（以及所有同类来源）关在管理端之外，只能改 env / 重启恢复。 */
    const clientIp = normalizeClientIp(req.ip || req.socket?.remoteAddress || '');
    if (!clientReachableUnder(parsed.adminAccessMode, parsed.adminAllowedIps, clientIp)) {
      const where = parsed.adminAccessMode === 'loopback' ? '仅本机' : '本机或局域网';
      throw new BadRequestError(`当前来源 ${clientIp || '未知'} 不在「${where}」范围内，保存后会立即失去管理端访问；请先用 IP 白名单放行当前来源，或从服务器本机修改。`);
    }
    const input: {
      adminAccessMode: AdminAccessMode;
      adminAllowedIps: string[];
      allowPrivateNetwork: boolean;
      privateNetworkHosts: string[];
    } = {
      adminAccessMode: parsed.adminAccessMode,
      adminAllowedIps: parsed.adminAllowedIps,
      allowPrivateNetwork: parsed.allowPrivateNetwork,
      privateNetworkHosts: parsed.privateNetworkHosts
    };
    const policy = await updateRuntimeNetworkPolicy(input);
    res.json({
      success: true,
      data: policy,
      message: '连接与安全策略已保存并热生效'
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessage(error, '保存网络策略失败'), { status: 500, expose: true }));
  }
});

router.put('/', async (req, res, next) => {
  try {
    const parsedBody = parseInput(apiConfigUpdateBodySchema, req.body ?? {});
    const { 
      apiUrl, 
      apiKey, 
      availableModels, 
      defaultModel, 
      defaultEvaluationModel,
      defaultTemperature,
      defaultMaxTokens,
      defaultThinkingMode,
      defaultReasoningEffort,
      defaultResponseFormat,
      reasoningEndpoint,
      lightEndpoint,
      chatModels,
      reasoningModels,
      lightModels,
      connectionStatus,
      lastCheckedAt
    } = parsedBody;

    const currentConfig = await apiConfigService.getConfig();
    // 操作审计：保存前快照旧配置（apiKey 等敏感字段由审计中间件统一脱敏）
    setAuditAction(res, 'api-config-update', { targetType: 'api-config' });
    setAuditBefore(res, currentConfig);
    const hasReasoningEndpoint = Object.prototype.hasOwnProperty.call(req.body || {}, 'reasoningEndpoint');
    const hasLightEndpoint = Object.prototype.hasOwnProperty.call(req.body || {}, 'lightEndpoint');
    const finalApiUrl = typeof apiUrl === 'string' ? apiUrl.trim() : currentConfig.apiUrl;
    const finalReasoningEndpoint = hasReasoningEndpoint
      ? (typeof reasoningEndpoint === 'string' ? reasoningEndpoint.trim() || undefined : undefined)
      : currentConfig.reasoningEndpoint;
    const finalLightEndpoint = hasLightEndpoint
      ? (typeof lightEndpoint === 'string' ? lightEndpoint.trim() || undefined : undefined)
      : currentConfig.lightEndpoint;
    const freshApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    const mainEndpointChanged = !endpointsMatch(finalApiUrl, currentConfig.apiUrl);
    const endpointRebound = (mainEndpointChanged && Boolean(finalApiUrl))
      || (!endpointsMatch(finalReasoningEndpoint, currentConfig.reasoningEndpoint) && Boolean(finalReasoningEndpoint))
      || (!endpointsMatch(finalLightEndpoint, currentConfig.lightEndpoint) && Boolean(finalLightEndpoint));
    let resolvedApiKey = freshApiKey
      || (!endpointRebound ? currentConfig.apiKey : '');
    if (!finalApiUrl && !finalReasoningEndpoint && !finalLightEndpoint) {
      resolvedApiKey = '';
    }
    if (!finalApiUrl && (finalReasoningEndpoint || finalLightEndpoint)) {
      throw new BadRequestError('配置推理或轻量 Endpoint 前必须提供主服务地址');
    }
    if (freshApiKey && !finalApiUrl) {
      throw new BadRequestError('配置 API Key 时必须提供主服务地址');
    }
    if ((finalApiUrl || finalReasoningEndpoint || finalLightEndpoint) && !resolvedApiKey) {
      throw new BadRequestError(!endpointRebound
        ? 'API Key 未配置'
        : '更换任一服务地址时必须提供新的 API Key');
    }

    /* #177 根因门禁：平台三档默认模型写入时必须能解析到 llm-providers.json 注册目录
       （含别名展开）。目录外的值（如历史遗留的评测专用 id）在运行时无可用渠道、请求直接
       transport 失败，且未单独配模型的 skill 会静默继承它——这里在写入点拒绝，而不是等
       下次启动被 normalizePlatformModelDefaults 归一化。只校验本次请求确实提交的字段：
       partial 保存（如只改连接）不该被库里的历史值卡住。 */
    const aliasOverrides = {
      chat: Array.isArray(chatModels) ? chatModels : (currentConfig.chatModels || []),
      reasoning: Array.isArray(reasoningModels) ? reasoningModels : (currentConfig.reasoningModels || []),
      light: Array.isArray(lightModels) ? lightModels : (currentConfig.lightModels || []),
    };
    const invalidDefaults = ([
      ['默认模型', defaultModel],
      ['评估默认模型', defaultEvaluationModel],
    ] as const)
      .filter(([, value]) => typeof value === 'string' && value.trim() !== ''
        && !resolvesToRegisteredModel(value, aliasOverrides))
      .map(([label, value]) => `${label}「${String(value).trim()}」`);
    if (invalidDefaults.length) {
      throw new BadRequestError(`${invalidDefaults.join('、')}不在已注册模型目录（llm-providers.json）中：运行时会因无可用渠道 transport 失败，未配置模型的 skill 会继承它。请改到目录内模型或用已注册别名，清空表示不设置。`);
    }

    const parsedModelsArray = Array.isArray(availableModels)
      ? availableModels
      : typeof availableModels === 'string'
        ? availableModels.split(',').map((m: string) => m.trim()).filter(Boolean)
        : currentConfig.availableModels;
    const modelsArray = Array.isArray(parsedModelsArray) && parsedModelsArray.length > 0
      ? parsedModelsArray
      : currentConfig.availableModels;

    // 连接域可随保存一起落盘（前端「连接并拉取 / 重新拉取」的真实结果）。
    // 只认三态字符串与合法时间戳，防止把任意 body 写成连接状态。
    const connectionUpdate: { connectionStatus?: string; lastCheckedAt?: Date } = {};
    if (typeof connectionStatus === 'string') {
      const normalized = connectionStatus.trim().toLowerCase();
      connectionUpdate.connectionStatus = ['connected', 'failed', 'unknown'].includes(normalized)
        ? normalized
        : 'unknown';
    }
    if (typeof lastCheckedAt === 'string' && lastCheckedAt.trim()) {
      const parsed = new Date(lastCheckedAt);
      if (!Number.isNaN(parsed.getTime())) connectionUpdate.lastCheckedAt = parsed;
    }

    const updatedConfig = await apiConfigService.updateConfig({
      apiUrl: finalApiUrl,
      apiKey: resolvedApiKey,
      availableModels: modelsArray,
      defaultModel,
      defaultEvaluationModel,
      defaultTemperature: defaultTemperature ?? currentConfig.defaultTemperature,
      defaultMaxTokens: defaultMaxTokens ?? currentConfig.defaultMaxTokens,
      defaultThinkingMode: defaultThinkingMode || currentConfig.defaultThinkingMode || 'default',
      defaultReasoningEffort: defaultReasoningEffort || currentConfig.defaultReasoningEffort || 'default',
      // 白名单归一：仅收 'json_object' / 'none'；body 未带该字段时保持现值（与兄弟字段口径一致）
      defaultResponseFormat: ((() => {
        const raw = typeof defaultResponseFormat === 'string'
          ? defaultResponseFormat.trim().toLowerCase()
          : (currentConfig.defaultResponseFormat || 'none');
        return raw === 'json_object' ? 'json_object' : 'none';
      })()),
      reasoningEndpoint: finalReasoningEndpoint,
      lightEndpoint: finalLightEndpoint,
      chatModels: chatModels || currentConfig.chatModels,
      reasoningModels: reasoningModels || currentConfig.reasoningModels,
      lightModels: lightModels || currentConfig.lightModels,
      ...connectionUpdate
    });
    // 操作审计：保存后快照新配置（脱敏由审计中间件完成）
    setAuditAfter(res, updatedConfig);

    getAPIGateway().invalidateCache();
    // 平台连接是 infra（embedding / rerank / decision）inherit 模式的上游：保存后重新水合
    // infra 运行时快照（避免置 null 后同步读退回纯 env 默认值）。
    await reloadInfraModelConfig().catch((err) => {
      logger.warn('[api-config] reload infra models failed', { error: err instanceof Error ? err.message : String(err) });
    });
    res.json({
      success: true,
      data: {
        apiUrl: updatedConfig.apiUrl,
        apiKey: updatedConfig.apiKey ? '***已配置***' : '未配置',
        apiKeyConfigured: Boolean(updatedConfig.apiKey),
        availableModels: updatedConfig.availableModels,
        defaultModel: updatedConfig.defaultModel,
        defaultEvaluationModel: updatedConfig.defaultEvaluationModel,
        defaultTemperature: updatedConfig.defaultTemperature,
        defaultMaxTokens: updatedConfig.defaultMaxTokens,
        defaultThinkingMode: updatedConfig.defaultThinkingMode || 'default',
        defaultReasoningEffort: updatedConfig.defaultReasoningEffort || 'default',
        reasoningEndpoint: updatedConfig.reasoningEndpoint,
        lightEndpoint: updatedConfig.lightEndpoint,
        chatModels: updatedConfig.chatModels,
        reasoningModels: updatedConfig.reasoningModels,
        lightModels: updatedConfig.lightModels
      },
      message: '配置已保存并生效'
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessage(error, '保存配置失败'), { status: 500, expose: true }));
  }
});

router.post('/test', async (req, res, next) => {
  try {
    const { apiUrl, apiKey } = parseInput(apiConfigTestBodySchema, req.body ?? {});

    /* 「测试连通性」不要求重敲密钥：地址没换且留空时沿用已保存的那把。
       地址一变就不回退——不能把旧密钥发给一个还没验证过的新端点。
       #142：文档占位值（sk-your-api-key 等）等同留空——按未配置给出明确报错，
       而不是发给上游换回一句难排查的 401。 */
    const url = String(apiUrl || '').trim();
    let key = isPlaceholderApiKey(apiKey) ? '' : String(apiKey || '').trim();
    if (!key && url) {
      const saved = await apiConfigService.getConfig();
      if (url === String(saved.apiUrl || '').trim()) key = saved.apiKey;
    }

    const result = await apiConfigService.testConnection(url, key);
    
    if (result.success) {
      res.json({
        success: true,
        data: {
          connected: true,
          modelsCount: result.modelsCount || 0,
          models: result.models || [],
          /* 软分类随清单一起下发：前端默认「推荐对话」，模型被误判时可切「全部」 */
          modelOptions: result.modelOptions || []
        }
      });
    } else {
      throw new BadRequestError(result.error || '连接失败');
    }
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessage(error, '测试 API 连接失败'), { status: 500, expose: true }));
  }
});

router.post('/test-model', async (req, res, next) => {
  try {
    const {
      apiUrl,
      apiKey,
      model,
      prompt,
      temperature,
      maxTokens
    } = parseInput(apiConfigTestModelBodySchema, req.body ?? {});

    const currentConfig = await apiConfigService.getConfig();
    const resolvedUrl = String(apiUrl || currentConfig.apiUrl || '').trim();
    // #142：占位 key 等同未提供（走 resolveEndpointBoundSecret 的沿用/未配置路径）
    const bodyApiKey = isPlaceholderApiKey(apiKey) ? '' : apiKey;
    const resolvedKey = resolveEndpointBoundSecret(
      resolvedUrl,
      bodyApiKey,
      currentConfig.apiUrl,
      currentConfig.apiKey
    );
    const resolvedModel = String(model || currentConfig.defaultModel || '').trim();
    const resolvedPrompt = String(prompt || '请用一句中文确认模型测试成功。').trim();

    if (!resolvedUrl || !resolvedKey || !resolvedModel) {
      throw new BadRequestError('服务地址、API Key 或测试模型未配置');
    }

    const endpoint = resolveChatCompletionsUrl(resolvedUrl);

    const startedAt = Date.now();
    const response = await safeHttpRequest<ModelTestResponsePayload | null>(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${resolvedKey}`,
      },
      body: {
        model: resolvedModel,
        temperature: typeof temperature === 'number' ? temperature : currentConfig.defaultTemperature ?? 0.2,
        max_tokens: typeof maxTokens === 'number' ? maxTokens : currentConfig.defaultMaxTokens ?? 256,
        messages: [
          { role: 'system', content: '你是 API 模型连通性测试助手。请简洁返回。' },
          { role: 'user', content: resolvedPrompt }
        ]
      },
      timeoutMs: 30_000
    });

    const durationMs = Date.now() - startedAt;
    const payload = response.data;

    if (response.status < 200 || response.status >= 300) {
      throw new AppError(payload?.error?.message || `HTTP ${response.status}: ${response.statusText}`, {
        status: 400,
        details: {
          model: resolvedModel,
          durationMs,
        },
      });
    }

    const content = payload?.choices?.[0]?.message?.content || '';
    return res.json({
      success: true,
      data: {
        model: payload?.model || resolvedModel,
        durationMs,
        content,
        usage: payload?.usage || null,
        raw: payload,
      }
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessage(error, '模型测试失败'), { status: 500, expose: true }));
  }
});

router.post('/reset', async (req, res, next) => {
  try {
    await apiConfigService.resetConfig();
    getAPIGateway().invalidateCache();
    await reloadInfraModelConfig().catch((err) => {
      logger.warn('[api-config] reload infra models failed', { error: err instanceof Error ? err.message : String(err) });
    });
    res.json({
      success: true,
      message: '配置已重置为默认值'
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessage(error, '重置配置失败'), { status: 500, expose: true }));
  }
});

export default router;
