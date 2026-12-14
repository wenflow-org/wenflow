import { z } from 'zod';
import type { LoginRequest, RegisterRequest } from './auth.types';

/**
 * 认证域共享 Zod Schema（仅后端/契约测试使用）。
 * 前端不要从这里 import：该入口会把 zod 带进 bundle。
 */

/** 用户名白名单：Unicode 字母/数字/下划线/连字符（禁止控制字符与 HTML 注入面） */
export const USERNAME_PATTERN = /^[\p{L}\p{N}_-]+$/u;

export const loginRequestSchema = z.object({
  name: z.string().min(1, '用户名不能为空').max(64, '用户名最长 64 位'),
  password: z.string().min(1, '密码不能为空').max(1024, '密码最长 1024 位'),
  remember: z.boolean().optional()
}) satisfies z.ZodType<LoginRequest>;

export const registerRequestSchema = z.object({
  name: z
    .string()
    .min(2, '用户名至少 2 位')
    .max(64, '用户名最长 64 位')
    .regex(USERNAME_PATTERN, '用户名仅支持字母、数字、下划线和连字符'),
  password: z
    .string()
    .min(8, '密码至少 8 位')
    .max(1024, '密码最长 1024 位')
    .regex(/[a-zA-Z]/, '密码必须包含字母')
    .regex(/[0-9]/, '密码必须包含数字'),
  remember: z.boolean().optional()
}) satisfies z.ZodType<RegisterRequest>;

export const authUserSchema = z.object({
  id: z.string(),
  name: z.string()
});

export const authResponseSchema = z.object({
  user: authUserSchema
});

export const registrationStatusSchema = z.object({
  registrationEnabled: z.boolean(),
  configuredRegistrationEnabled: z.boolean().optional(),
  temporaryUnavailable: z.boolean().optional(),
  maxAccountsPerIpPerDay: z.number().int().nonnegative().optional()
});
