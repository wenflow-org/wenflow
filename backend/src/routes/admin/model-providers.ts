import { Router, NextFunction } from 'express';
import apiConfigService from '../../services/platform/api-config.service';
import { safeHttpRequest } from '../../utils/safe-http';
import { resolveChatCompletionsUrl } from '../../gateway/api-gateway/chat-protocol-adapter';
import { getProviderCatalog } from '../../config/models.config';
import { resolveProviderApiKey } from '../../services/security/provider-secrets.service';
import { inferModelType } from '../../config/model-type';
import {
  PLATFORM_PROVIDER_ID,
  RegistryEditError,
  addModel,
  addModels,
  buildProvidersView,
  clearProviderKey,
  createProvider,
  deleteModel,
  deleteProvider,
  updateModel,
  updateProvider
} from '../../services/admin/model-providers.service';
import { setAuditAction, setAuditAfter } from '../../middleware/audit-context';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, isAppError } from '../../core/app-error';

const router = Router();

/**
 * 注册表编辑接口：路由层校验字段「出现时的类型/长度/枚举」，未知字段透传；
 * 语义级约束（ID 冲突、端点必填、档位与思考能力对账）仍由 `model-providers.service` 负责。
 */
const providerIdFieldSchema = z.string().trim().max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, '供应商 ID 只能用小写字母、数字、下划线和连字符，且以字母或数字开头');

const providerFieldsSchema = {
  id: providerIdFieldSchema.optional(),
  name: z.string().trim().max(200).optional(),
  description: z.string().max(2000).nullish(),
  enabled: z.boolean().optional(),
  baseUrl: z.string().trim().max(2048).nullish(),
  apiKeyEnv: z.string().trim().max(200).nullish(),
  apiKey: z.string().max(8192).nullish(),
  supportsSystemRole: z.boolean().nullish(),
  promptCacheMode: z.enum(['implicit', 'openai_key', 'anthropic_breakpoints']).nullish(),
};

const createProviderBodySchema = z.object(providerFieldsSchema).passthrough().prefault({});
const updateProviderBodySchema = z.object(providerFieldsSchema).passthrough().prefault({});

const modelFieldsSchema = {
  id: z.string().trim().min(1).max(200).optional(),
  label: z.string().trim().max(200).optional(),
  tier: z.enum(['chat', 'reasoning']).optional(),
  supportsThinking: z.boolean().optional(),
  canDisableThinking: z.boolean().nullish(),
  promptCacheMode: z.enum(['implicit', 'openai_key', 'anthropic_breakpoints']).nullish(),
  reasoningEfforts: z.array(z.string().trim().max(64)).max(30).optional(),
  supportsReasoningEffort: z.boolean().optional(),
  vision: z.boolean().optional(),
  defaultThinkingMode: z.enum(['default', 'enabled', 'disabled']).nullish(),
  defaultReasoningEffort: z.string().max(64).nullish(),
  defaultResponseFormat: z.enum(['default', 'none', 'json_object']).nullish(),
  maxOutputTokens: z.coerce.number().int().positive().nullish(),
  defaultMaxTokens: z.coerce.number().int().positive().nullish(),
  reasoningReserveTokens: z.coerce.number().int().nonnegative().nullish(),
  maxParallelRequests: z.coerce.number().int().positive().nullish(),
  pricing: z.object({
    inputPer1M: z.coerce.number().positive().optional(),
    cachedInputPer1M: z.coerce.number().positive().optional(),
    outputPer1M: z.coerce.number().positive().optional(),
  }).passthrough().nullish(),
  description: z.string().max(2000).nullish(),
};

const addProviderModelBodySchema = z.object(modelFieldsSchema).passthrough().prefault({});
const updateProviderModelBodySchema = z.object(modelFieldsSchema).passthrough().prefault({});

/** 批量引入：非数组与缺省都按空数组处理（与旧 `Array.isArray(...) ? ... : []` 一致）。 */
const bulkAddProviderModelsBodySchema = z.object({
  models: z.array(z.unknown()).optional().catch([]).default([]),
}).passthrough().prefault({});

/** 连通性测试：modelId / prompt 仅接受字符串者，非字符串按缺省处理（同旧 String(...) 前判空）。 */
const testProviderBodySchema = z.object({
  modelId: z.unknown().optional(),
  prompt: z.unknown().optional(),
}).passthrough().prefault({});

/**
 * 模型供应商注册表编辑接口（2026-10-18 BYOK 编辑器）。
 *
 * 真源仍是 `backend/config/llm-providers.json`：这些接口只提供「带校验的写文件」，
 * 写成功即热重载生效（见 services/admin/model-providers.service.ts）。
 * 密钥不落文件：表单里填的密钥落 system.db 密文（provider_secrets）。
 *
 * 特例：`platform`（平台自带通道）在文件里没有 baseUrl，端点与密钥在 platform_api_configs，
 * 仍由既有 `PUT /api/admin/api-config` 管；本组接口拒绝删除它。
 */

function fail(next: NextFunction, error: unknown): void {
  if (error instanceof RegistryEditError) {
    next(new AppError(error.message, {
      status: error.status,
      code: error.code,
      ...(error.warnings.length ? { details: { warnings: error.warnings } } : {})
    }));
    return;
  }
  if (isAppError(error)) {
    next(error);
    return;
  }
  next(new AppError(error instanceof Error ? error.message : String(error), { status: 500, expose: true }));
}

/** 写操作统一回吐最新视图：弹层保存后前端不用再拉一次列表 */
async function okWithView(res: import('express').Response, warnings: string[], message: string): Promise<void> {
  res.json({ success: true, data: await buildProvidersView(), warnings, message });
}

router.get('/', async (_req, res, next) => {
  try {
    res.json({ success: true, data: await buildProvidersView() });
  } catch (error) {
    fail(next, error);
  }
});

router.post('/', validateBody(createProviderBodySchema), async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const result = await createProvider(body);
    setAuditAction(res, 'model-provider-create', { targetType: 'model-provider', targetId: result.id });
    setAuditAfter(res, { ...body, apiKey: body.apiKey ? '***' : undefined });
    await okWithView(res, result.warnings, `供应商「${result.id}」已建立`);
  } catch (error) {
    fail(next, error);
  }
});

router.patch('/:id', validateBody(updateProviderBodySchema), async (req, res, next) => {
  try {
    const body = req.body ?? {};
    // 平台通道的地址/密钥归 platform_api_configs：这里只放行展示名/说明/启用位，
    // 以及 system 角色能力（它本身就是通道能力，不是连接配置）。
    const patch = req.params.id === PLATFORM_PROVIDER_ID
      ? {
          name: body.name,
          description: body.description,
          enabled: body.enabled,
          ...(body.supportsSystemRole !== undefined ? { supportsSystemRole: body.supportsSystemRole } : {}),
        }
      : body;
    // 供应商级写入（含停用整条通道）的校验在 updateProvider 里，routes 不直连 DB
    const result = await updateProvider(req.params.id, patch);
    setAuditAction(res, 'model-provider-update', { targetType: 'model-provider', targetId: req.params.id });
    setAuditAfter(res, { ...body, apiKey: body.apiKey ? '***' : undefined });
    await okWithView(res, result.warnings, `供应商「${req.params.id}」已更新`);
  } catch (error) {
    fail(next, error);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    // 「平台」自身不可删，由 deleteProvider 挡
    const result = await deleteProvider(req.params.id);
    setAuditAction(res, 'model-provider-delete', { targetType: 'model-provider', targetId: req.params.id });
    await okWithView(res, result.warnings, `供应商「${req.params.id}」已删除`);
  } catch (error) {
    fail(next, error);
  }
});

/** 移除密钥：注册表里的 apiKeyEnv 名保留（环境变量仍是回落来源） */
router.delete('/:id/secret', async (req, res, next) => {
  try {
    await clearProviderKey(req.params.id);
    setAuditAction(res, 'model-provider-key-clear', { targetType: 'model-provider', targetId: req.params.id });
    await okWithView(res, [], '密钥已移除（环境变量回落仍生效）');
  } catch (error) {
    fail(next, error);
  }
});

router.post('/:id/models', validateBody(addProviderModelBodySchema), async (req, res, next) => {
  try {
    const result = await addModel(req.params.id, req.body ?? {});
    setAuditAction(res, 'model-provider-model-add', { targetType: 'model-provider', targetId: req.params.id });
    setAuditAfter(res, { ...req.body, modelId: result.modelId });
    await okWithView(res, result.warnings, `模型「${result.modelId}」已添加`);
  } catch (error) {
    fail(next, error);
  }
});

router.post('/:id/models/bulk', validateBody(bulkAddProviderModelsBodySchema), async (req, res, next) => {
  try {
    const models = Array.isArray(req.body?.models) ? req.body.models : [];
    const result = await addModels(req.params.id, models);
    setAuditAction(res, 'model-provider-model-bulk-add', {
      targetType: 'model-provider',
      targetId: req.params.id,
    });
    setAuditAfter(res, { modelIds: result.modelIds });
    await okWithView(res, result.warnings, `已引入 ${result.modelIds.length} 个模型`);
  } catch (error) {
    fail(next, error);
  }
});

router.patch('/:id/models/:modelId', validateBody(updateProviderModelBodySchema), async (req, res, next) => {
  try {
    const result = await updateModel(req.params.id, req.params.modelId, req.body ?? {});
    setAuditAction(res, 'model-provider-model-update', { targetType: 'model-provider', targetId: req.params.id });
    setAuditAfter(res, { ...req.body, modelId: req.params.modelId });
    await okWithView(res, result.warnings, `模型「${req.params.modelId}」已更新`);
  } catch (error) {
    fail(next, error);
  }
});

router.delete('/:id/models/:modelId', async (req, res, next) => {
  try {
    // 单模型删除的判定在 deleteModel 里（routes 不直连 DB）
    const result = await deleteModel(req.params.id, req.params.modelId);
    setAuditAction(res, 'model-provider-model-delete', { targetType: 'model-provider', targetId: req.params.id });
    await okWithView(res, result.warnings, `模型「${req.params.modelId}」已删除`);
  } catch (error) {
    fail(next, error);
  }
});

/** 供应商端点与密钥是否真的能用：拉一次上游模型清单（GET /models） */
router.post('/:id/models/pull', async (req, res, next) => {
  try {
    const provider = providerOf(req.params.id);
    if (!provider.baseUrl) {
      throw new BadRequestError('「平台」沿用平台地址，模型清单由上游与登记表对比给出。');
    }
    const resolved = await resolveProviderApiKey(provider.id, provider.apiKeyEnv ?? undefined);
    if (!resolved) {
      throw new BadRequestError('还没有可用密钥：请先填写密钥再获取模型列表。');
    }
    const result = await apiConfigService.testConnection(provider.baseUrl, resolved.apiKey);
    if (!result.success) {
      throw new BadRequestError(result.error || '拉取模型列表失败');
    }
    res.json({
      success: true,
      data: {
        models: result.models ?? [],
        /* 与平台连接测试同源的软分类（BYOK「推荐对话」视图用） */
        modelOptions: (result.models ?? []).map((id) => ({ id, inferredType: inferModelType(id) })),
        registered: provider.models.map((m) => m.id)
      }
    });
  } catch (error) {
    fail(next, error);
  }
});

/**
 * 显式测试：用**该供应商自己的**地址与密钥发一次最小请求，回显原文与耗时。
 * 与「路由层能不能用」同一套判据（真实调用），不是干跑校验。
 */
router.post('/:id/test', validateBody(testProviderBodySchema), async (req, res, next) => {
  try {
    const provider = providerOf(req.params.id);
    const modelId = String(req.body?.modelId || provider.models[0]?.id || '').trim();
    if (!modelId) {
      throw new BadRequestError('该供应商下还没有模型，先添加一个再测试。');
    }
    const baseUrl = provider.baseUrl || (await apiConfigService.getConfig()).apiUrl;
    const apiKey = provider.baseUrl
      ? (await resolveProviderApiKey(provider.id, provider.apiKeyEnv ?? undefined))?.apiKey
      : (await apiConfigService.getConfig()).apiKey;
    if (!baseUrl || !apiKey) {
      throw new BadRequestError(provider.baseUrl ? '还没有可用密钥：请先填写密钥。' : '平台服务地址或密钥未配置。');
    }
    const endpoint = resolveChatCompletionsUrl(baseUrl);
    const prompt = String(req.body?.prompt || '请用一句中文确认模型测试成功。').trim();
    const startedAt = Date.now();
    const response = await safeHttpRequest<{
      model?: unknown
      error?: { message?: unknown }
      choices?: Array<{ message?: { content?: unknown } }>
      usage?: unknown
    }>(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: {
        model: modelId,
        temperature: 0.2,
        /* 2026-12-13 实测：64 对思考型模型是假阳性——muse-ember-1.1 用 62–74 个推理 token
           就把预算吃满，HTTP 200、content 为空，界面却显示「调用通过」。
           提到 512：简单确认句的推理 + 正文都装得下，费用仍可忽略。 */
        max_tokens: 512,
        messages: [
          { role: 'system', content: '你是 API 模型连通性测试助手。请简洁返回。' },
          { role: 'user', content: prompt }
        ]
      },
      timeoutMs: 30_000
    });
    const durationMs = Date.now() - startedAt;
    const payload = response.data;
    if (response.status < 200 || response.status >= 300) {
      const upstreamMessage = typeof payload?.error?.message === 'string' && payload.error.message
        ? payload.error.message
        : `HTTP ${response.status}: ${response.statusText}`;
      throw new BadRequestError(
        upstreamMessage,
        { model: modelId, durationMs }
      );
    }
    res.json({
      success: true,
      data: {
        model: payload?.model || modelId,
        durationMs,
        content: payload?.choices?.[0]?.message?.content || '',
        usage: payload?.usage ?? null
      }
    });
  } catch (error) {
    fail(next, error);
  }
});

/** 从**生效注册表**取供应商（密钥解析等要用解析后的条目，而不是文件的原始对象） */
function providerOf(providerId: string): {
  id: string;
  baseUrl: string | null;
  apiKeyEnv: string | null;
  models: Array<{ id: string }>;
} {
  const provider = getProviderCatalog().find((p) => p.id === providerId);
  if (!provider) {
    throw new RegistryEditError(`供应商「${providerId}」不在注册表里。`, 404, 'not-found');
  }
  return {
    id: provider.id,
    baseUrl: provider.baseUrl ?? null,
    apiKeyEnv: provider.apiKeyEnv ?? null,
    models: provider.models.map((m) => ({ id: m.id }))
  };
}

export default router;
