import { Router } from 'express';
import { z } from 'zod';
import userAgentModelConfigService from '../services/agents/user-agent-model-config.service';
import { preserveConfiguredSecret, toSecretSafeResponse } from '../utils/secret-redaction';
import { normalizeEndpointIdentity } from '../utils/endpoint-identity';
import { logger } from '../utils/logger';
import { validateBody } from '../core/validation';
import { AppError, BadRequestError, isAppError } from '../core/app-error';

const router = Router();

/**
 * PUT /:agentId 请求体：endpoint 可省略（保留现值）或显式置 null（回落平台默认）；
 * 其余字段（model/temperature/maxTokens/enabled…）由服务层按原样消费，故 passthrough。
 * 请求体本身可缺省（handler 内 `req.body || {}`），用 default({}) 保持空体可继续。
 */
const agentModelConfigBodySchema = z.object({
  model: z.string().trim().max(200).nullable().optional(),
  endpoint: z.union([z.string().trim().max(2048), z.null()], {
    error: 'endpoint 必须是字符串或 null'
  }).optional(),
  apiKey: z.string().max(8192).nullable().optional(),
  temperature: z.number().min(0).max(2).nullable().optional(),
  maxTokens: z.number().int().min(1).max(131072).nullable().optional(),
  enabled: z.boolean().optional(),
}).strict().prefault({});

router.get('/', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const configs = await userAgentModelConfigService.getAllByUser(userId);
    res.json({ success: true, data: toSecretSafeResponse(configs) });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[user-agent-model-configs] GET / 失败:', error);
    next(new AppError('获取模型配置失败，请稍后重试', { status: 500, expose: true }));
  }
});

router.get('/:agentId', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const config = await userAgentModelConfigService.get(userId, req.params.agentId);
    res.json({ success: true, data: toSecretSafeResponse(config || { enabled: false }) });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[user-agent-model-configs] GET /:agentId 失败:', error);
    next(new AppError('获取模型配置失败，请稍后重试', { status: 500, expose: true }));
  }
});

router.put('/:agentId', validateBody(agentModelConfigBodySchema), async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const existing = await userAgentModelConfigService.get(userId, req.params.agentId);
    const body = req.body || {};
    const endpointProvided = Object.prototype.hasOwnProperty.call(body, 'endpoint');
    if (endpointProvided && body.endpoint !== null && typeof body.endpoint !== 'string') {
      throw new BadRequestError('endpoint 必须是字符串或 null');
    }
    const endpointChanged = endpointProvided
      && normalizeEndpointIdentity(body.endpoint) !== normalizeEndpointIdentity(existing?.endpoint);
    const finalEndpoint = endpointProvided
      ? normalizeEndpointIdentity(body.endpoint)
      : normalizeEndpointIdentity(existing?.endpoint);
    if (typeof body.apiKey === 'string' && body.apiKey.trim() && !finalEndpoint) {
      throw new BadRequestError('配置独立 apiKey 时必须同时提供 endpoint');
    }
    if (endpointChanged
      && normalizeEndpointIdentity(body.endpoint)
      && !(typeof body.apiKey === 'string' && body.apiKey.trim())) {
      throw new BadRequestError('更换 endpoint 时必须提供新的 apiKey');
    }
    const existingRecord = existing as unknown as Record<string, unknown> | null;
    const input = preserveConfiguredSecret<Record<string, unknown>>(
      body as Record<string, unknown>,
      endpointChanged ? { ...existingRecord, apiKey: null } : existingRecord
    );
    if (endpointChanged && !(typeof body.apiKey === 'string' && body.apiKey.trim())) {
      input.apiKey = null;
    }
    const config = await userAgentModelConfigService.upsert(userId, req.params.agentId, input);
    res.json({ success: true, data: toSecretSafeResponse(config), message: '配置已更新' });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[user-agent-model-configs] PUT /:agentId 失败:', error);
    next(new AppError('保存模型配置失败，请稍后重试', { status: 500, expose: true }));
  }
});

router.delete('/:agentId', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    await userAgentModelConfigService.delete(userId, req.params.agentId);
    res.json({ success: true, message: '已恢复使用系统默认配置' });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[user-agent-model-configs] DELETE /:agentId 失败:', error);
    next(new AppError('恢复默认配置失败，请稍后重试', { status: 500, expose: true }));
  }
});

export default router;
