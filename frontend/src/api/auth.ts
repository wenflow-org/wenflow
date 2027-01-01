// 认证API
import api from '../utils/api';
import type {
  AuthResponse,
  LoginRequest as LoginData,
  RegisterRequest as RegisterData,
  RegistrationStatus,
} from '@wenflow/contracts';

export type { AuthResponse, LoginData, RegisterData };

interface AuthPayloadEnvelope {
  data?: unknown;
  success?: unknown;
}

const unwrapAuthPayload = <T>(response: unknown): T => {
  const payload = (response as AuthPayloadEnvelope | null | undefined)?.data ?? response;
  const envelope = payload as AuthPayloadEnvelope | null | undefined;
  if (envelope?.data !== undefined && envelope?.success !== undefined) {
    return envelope.data as T;
  }
  return payload as T;
};

/* 注册开关短缓存（PUB-05/PUB-07）：登录页预检与注册页挂载共用同一次查询，避免同一次
   点击连发两次 registration-status 并在注册页闪一帧「正在准备注册页面…」。失败不缓存，
   让「重新查询」与再次进入仍能拿到最新状态。 */
const REGISTRATION_STATUS_TTL_MS = 15_000;
let registrationStatusCache: { value: RegistrationStatus; at: number } | null = null;
let registrationStatusInFlight: Promise<RegistrationStatus> | null = null;

async function fetchRegistrationStatus(): Promise<RegistrationStatus> {
  if (registrationStatusCache && Date.now() - registrationStatusCache.at < REGISTRATION_STATUS_TTL_MS) {
    return registrationStatusCache.value;
  }
  if (!registrationStatusInFlight) {
    registrationStatusInFlight = api.get('/auth/registration-status')
      .then((response) => {
        const value = unwrapAuthPayload<RegistrationStatus>(response) || {
          registrationEnabled: false,
          temporaryUnavailable: true,
        };
        registrationStatusCache = { value, at: Date.now() };
        return value;
      })
      .finally(() => { registrationStatusInFlight = null; });
  }
  return registrationStatusInFlight;
}

export const authAPI = {
  // 登录
  async login(data: LoginData): Promise<AuthResponse> {
    const response = await api.post('/auth/login', data);
    return unwrapAuthPayload<AuthResponse>(response);
  },

  // 注册
  async register(data: RegisterData): Promise<AuthResponse> {
    const response = await api.post('/auth/register', data);
    return unwrapAuthPayload<AuthResponse>(response);
  },

  // 注册状态（15s 短缓存，登录预检与注册页共享）
  async getRegistrationStatus(): Promise<RegistrationStatus> {
    return fetchRegistrationStatus();
  },

  // 认证API
  // 忘记密码 / 重置密码
  async forgotPassword(name: string): Promise<{ message?: string; mailDeliveryAvailable?: boolean }> {
    const response = await api.post('/auth/forgot-password', { name });
    return unwrapAuthPayload<{ message?: string; mailDeliveryAvailable?: boolean }>(response) || {};
  },

  async resetPassword(token: string, newPassword: string): Promise<unknown> {
    const response = await api.post('/auth/reset-password', { token, newPassword });
    return unwrapAuthPayload<unknown>(response);
  },

  // 验证 token
  async verifyToken(token: string): Promise<unknown> {
    const response = await api.post('/auth/verify', { token });
    return unwrapAuthPayload<unknown>(response);
  }
};
