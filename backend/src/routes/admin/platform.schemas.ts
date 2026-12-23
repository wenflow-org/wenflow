import { z } from 'zod';

/** 注册开关：字段全可选；数值沿用 Number() 口径（字符串数字可接受），范围 0-100。 */
export const registrationSettingsBodySchema = z.object({
  registrationEnabled: z.boolean({
    error: (iss) => (iss.input === undefined ? 'registrationEnabled 必须是布尔值' : 'registrationEnabled 必须是布尔值'),
  }).optional(),
  registerIpQuotaEnabled: z.boolean({
    error: (iss) => (iss.input === undefined ? 'registerIpQuotaEnabled 必须是布尔值' : 'registerIpQuotaEnabled 必须是布尔值'),
  }).optional(),
  registerIpDailyQuota: z.coerce.number({
    error: 'registerIpDailyQuota 必须是 0-100 的整数',
  })
    .int('registerIpDailyQuota 必须是 0-100 的整数')
    .min(0, 'registerIpDailyQuota 必须是 0-100 的整数')
    .max(100, 'registerIpDailyQuota 必须是 0-100 的整数')
    .optional(),
}).passthrough().prefault({});

/** 路径编排器输入配置：各来源数组可缺省（service 会回落默认值），出现时必须是字符串数组。 */
export const pathAgentConfigBodySchema = z.object({
  version: z.string().trim().max(32).optional(),
  normalizedInput: z.object({
    descriptionSources: z.array(z.string()).max(100).optional(),
    subjectSources: z.array(z.string()).max(100).optional(),
    skillLevelSources: z.array(z.string()).max(100).optional(),
    timePerDaySources: z.array(z.string()).max(100).optional(),
    deadlineTextSources: z.array(z.string()).max(100).optional(),
    includeConfirmedProposal: z.boolean().optional(),
    includeConversationHistory: z.boolean().optional(),
  }).passthrough().optional(),
}).passthrough().prefault({});

/** 可靠性设置：所有字段必填；范围（依赖运行时硬上限）仍在 handler 内校验。 */
const reliabilityIntegerField = (field: string) => z
  .number({ error: `${field} 必须是整数` })
  .int(`${field} 必须是整数`);

export const reliabilitySettingsBodySchema = z.object({
  maxUpstreamAttempts: reliabilityIntegerField('maxUpstreamAttempts'),
  maxTransportRetries: reliabilityIntegerField('maxTransportRetries'),
  maxLogicalRetries: reliabilityIntegerField('maxLogicalRetries'),
  defaultRequestTimeoutMs: reliabilityIntegerField('defaultRequestTimeoutMs'),
  retryBaseDelayMs: reliabilityIntegerField('retryBaseDelayMs'),
  maxRetryAfterMs: reliabilityIntegerField('maxRetryAfterMs'),
  platformRpmLimit: reliabilityIntegerField('platformRpmLimit'),
  jitterEnabled: z.boolean({
    error: (iss) => (iss.input === undefined ? 'jitterEnabled 必须是布尔值' : 'jitterEnabled 必须是布尔值'),
  }),
}).passthrough();
