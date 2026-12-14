/**
 * 认证域共享 DTO（类型层）。
 * 与 frontend/src/api/auth.ts 的手抄定义保持同构，替换时以前端实际消费字段为准。
 */

export interface LoginRequest {
  name: string;
  password: string;
  remember?: boolean;
}

export interface RegisterRequest {
  name: string;
  password: string;
  remember?: boolean;
}

export interface AuthUser {
  id: string;
  name: string;
}

export interface AuthResponse {
  user: AuthUser;
}

export interface RegistrationStatus {
  registrationEnabled: boolean;
  configuredRegistrationEnabled?: boolean;
  temporaryUnavailable?: boolean;
  maxAccountsPerIpPerDay?: number;
}
