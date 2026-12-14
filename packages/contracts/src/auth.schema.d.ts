import { z } from 'zod';
import type { LoginRequest, RegisterRequest } from './auth.types';

export declare const USERNAME_PATTERN: RegExp;
export declare const loginRequestSchema: z.ZodType<LoginRequest>;
export declare const registerRequestSchema: z.ZodType<RegisterRequest>;
export declare const authUserSchema: z.ZodObject<{ id: z.ZodString; name: z.ZodString }>;
export declare const authResponseSchema: z.ZodObject<{ user: typeof authUserSchema }>;
export declare const registrationStatusSchema: z.ZodObject<{
  registrationEnabled: z.ZodBoolean;
  configuredRegistrationEnabled: z.ZodOptional<z.ZodBoolean>;
  temporaryUnavailable: z.ZodOptional<z.ZodBoolean>;
  maxAccountsPerIpPerDay: z.ZodOptional<z.ZodNumber>;
}>;
