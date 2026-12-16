import express, { Request, Response, NextFunction } from 'express';
import { getPlatformSettings, updatePlatformSettings } from '../../services/platform/platform-settings.service';
import { logger } from '../../utils/logger';
import {
  getPlatformReliabilitySettings,
  getReliabilityHardLimits,
  updatePlatformReliabilitySettings,
  isFallbackEffectivelyDisabled
} from '../../services/agents/reliability-settings.service';
import { applyRpmLimitsFromSettings } from '../../services/agents/rpm-limit-config.service';
import { telemetryWriter } from '../../services/metrics/telemetry-writer.service';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, ForbiddenError, isAppError } from '../../core/app-error';
import type { RegistrationSettings } from '@wenflow/contracts';
import { ensureAdmin, errorMessageOf } from './platform.helpers';
import { registrationSettingsBodySchema, reliabilitySettingsBodySchema } from './platform.schemas';

export function registerPlatformRegistrationRoutes(router: express.Router): void {
  router.get('/settings/registration', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const allowed = await ensureAdmin(req.user?.userId);
      if (!allowed) {
        throw new ForbiddenError('需要管理员权限');
      }

      const settings = await getPlatformSettings();
      res.json({
        success: true,
        data: settings satisfies RegistrationSettings
      });
    } catch (error) {
      if (isAppError(error)) {
        next(error);
        return;
      }
      next(new AppError(errorMessageOf(error, '获取设置失败'), { status: 500, expose: true }));
    }
  });

  router.put('/settings/registration', validateBody(registrationSettingsBodySchema), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const allowed = await ensureAdmin(req.user?.userId);
      if (!allowed) {
        throw new ForbiddenError('需要管理员权限');
      }

      const { registrationEnabled, registerIpQuotaEnabled, registerIpDailyQuota } = req.body;
      if (registrationEnabled !== undefined && typeof registrationEnabled !== 'boolean') {
        throw new BadRequestError('registrationEnabled 必须是布尔值');
      }
      if (registerIpQuotaEnabled !== undefined && typeof registerIpQuotaEnabled !== 'boolean') {
        throw new BadRequestError('registerIpQuotaEnabled 必须是布尔值');
      }
      if (registerIpDailyQuota !== undefined) {
        const quota = Number(registerIpDailyQuota);
        if (!Number.isInteger(quota) || quota < 0 || quota > 100) {
          throw new BadRequestError('registerIpDailyQuota 必须是 0-100 的整数');
        }
      }

      const settings = await updatePlatformSettings({
        registrationEnabled,
        registerIpQuotaEnabled,
        registerIpDailyQuota
      });
      res.json({
        success: true,
        data: settings satisfies RegistrationSettings
      });
    } catch (error) {
      if (isAppError(error)) {
        next(error);
        return;
      }
      next(new AppError(errorMessageOf(error, '更新设置失败'), { status: 500, expose: true }));
    }
  });
}

export function registerPlatformReliabilityRoutes(router: express.Router): void {
  router.get('/settings/reliability', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const allowed = await ensureAdmin(req.user?.userId);
      if (!allowed) {
        throw new ForbiddenError('需要管理员权限');
      }
      const settings = await getPlatformReliabilitySettings();
      // 降级有效性派生值:当前重试配置下 fallback 是否永不触发(executor 降级守卫语义)
      const fallbackDisabled = isFallbackEffectivelyDisabled(settings.maxUpstreamAttempts, settings.maxTransportRetries);
      res.json({
        success: true,
        data: {
          settings,
          hardLimits: getReliabilityHardLimits(),
          // 遥测丢弃计数：prompt_call_logs / agent_call_logs 是后台写（仅 warn 不报错），
          // 缺行此前无法与「调用没发生」区分——此处给出进程内累计，供审计侧证伪。
          telemetry: telemetryWriter.getDropStats(),
          derived: {
            fallbackDisabled,
            ...(fallbackDisabled
              ? { reason: '降级要求「1 + 传输重试 < 上游最大尝试」,当前配置下模型降级永远不会触发' }
              : {})
          }
        }
      });
    } catch (error) {
      if (isAppError(error)) {
        next(error);
        return;
      }
      next(new AppError(errorMessageOf(error, '获取 AI 可靠性设置失败'), { status: 500, expose: true }));
    }
  });

  router.put('/settings/reliability', validateBody(reliabilitySettingsBodySchema), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const allowed = await ensureAdmin(req.user?.userId);
      if (!allowed) {
        throw new ForbiddenError('需要管理员权限');
      }
      const input = req.body || {};
      const integerFields = [
        'maxUpstreamAttempts',
        'maxTransportRetries',
        'maxLogicalRetries',
        'defaultRequestTimeoutMs',
        'retryBaseDelayMs',
        'maxRetryAfterMs',
        'platformRpmLimit'
      ];
      for (const field of integerFields) {
        if (!Number.isInteger(input[field])) {
          throw new BadRequestError(`${field} 必须是整数`);
        }
      }
      if (typeof input.jitterEnabled !== 'boolean') {
        throw new BadRequestError('jitterEnabled 必须是布尔值');
      }
      const limits = getReliabilityHardLimits();
      const ranges: Record<string, [number, number]> = {
        maxUpstreamAttempts: [1, limits.maxUpstreamAttempts],
        maxTransportRetries: [0, limits.maxTransportRetries],
        maxLogicalRetries: [0, limits.maxLogicalRetries],
        defaultRequestTimeoutMs: [limits.minRequestTimeoutMs, limits.maxRequestTimeoutMs],
        retryBaseDelayMs: [limits.minRetryBaseDelayMs, limits.maxRetryBaseDelayMs],
        maxRetryAfterMs: [0, limits.maxRetryAfterMs],
        platformRpmLimit: [0, 100_000]
      };
      for (const [field, [min, max]] of Object.entries(ranges)) {
        if (input[field] < min || input[field] > max) {
          throw new BadRequestError(`${field} 必须在 ${min} 到 ${max} 之间`);
        }
      }
      const settings = await updatePlatformReliabilitySettings(input);
      await applyRpmLimitsFromSettings().catch(() => undefined);
      // 配置可保存,但若会使降级永不触发,必须显式告警而非静默(前端 reliability PUT 响应展示)
      const fallbackDisabled = isFallbackEffectivelyDisabled(settings.maxUpstreamAttempts, settings.maxTransportRetries);
      const warnings = fallbackDisabled
        ? ['当前「上游最大尝试 / 传输重试」组合下,模型降级永远不会触发(要求 1 + 传输重试 < 上游最大尝试)。如需保留降级能力请调整后重新保存。']
        : [];
      if (fallbackDisabled) {
        logger.warn('[admin-platform] 可靠性配置使模型降级失效', { ...settings });
      }
      res.json({ success: true, data: { settings, hardLimits: getReliabilityHardLimits(), warnings } });
    } catch (error) {
      if (isAppError(error)) {
        next(error);
        return;
      }
      next(new AppError(errorMessageOf(error, '更新 AI 可靠性设置失败'), { status: 500, expose: true }));
    }
  });
}
