/**
 * 认证域共享 DTO（类型层）。与 frontend/src/api/auth.ts 的消费字段同构。
 * 纯类型文件，无运行时代码。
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
