import { beforeEach, describe, expect, it, vi } from 'vitest';

const { apiPost, apiGet } = vi.hoisted(() => ({
  apiPost: vi.fn(),
  apiGet: vi.fn(),
}));

vi.mock('@/utils/api', () => ({
  default: {
    post: apiPost,
    get: apiGet,
  },
}));

import { authAPI } from '../auth';

describe('authAPI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('login posts to /auth/login and unwraps both envelope and flat payloads', async () => {
    apiPost.mockResolvedValueOnce({
      data: { success: true, data: { user: { id: 'u1', name: 'alice' } } },
    });
    await expect(authAPI.login({ name: 'alice', password: 'secret', remember: true })).resolves.toEqual({
      user: { id: 'u1', name: 'alice' },
    });
    expect(apiPost).toHaveBeenCalledWith('/auth/login', {
      name: 'alice',
      password: 'secret',
      remember: true,
    });

    apiPost.mockResolvedValueOnce({
      data: { user: { id: 'u2', name: 'bob' } },
    });
    await expect(authAPI.login({ name: 'bob', password: 'secret' })).resolves.toEqual({
      user: { id: 'u2', name: 'bob' },
    });
  });

  it('register posts to /auth/register and returns user payload', async () => {
    apiPost.mockResolvedValueOnce({
      data: { success: true, data: { user: { id: 'u3', name: 'carol' } } },
    });
    await expect(authAPI.register({ name: 'carol', password: 'secret', remember: false })).resolves.toEqual({
      user: { id: 'u3', name: 'carol' },
    });
    expect(apiPost).toHaveBeenCalledWith('/auth/register', {
      name: 'carol',
      password: 'secret',
      remember: false,
    });
  });

  it('getRegistrationStatus unwraps valid payload, shares a 15s cache, and falls back on empty response', async () => {
    /* PUB-05/PUB-07：登录页预检与注册页挂载共用同一次 registration-status 查询（15s 短缓存），
       避免同一次点击连发两次请求并在注册页闪一帧「正在准备注册页面…」。 */
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    try {
      apiGet.mockResolvedValueOnce({
        data: {
          success: true,
          data: { registrationEnabled: true, maxAccountsPerIpPerDay: 5 },
        },
      });
      await expect(authAPI.getRegistrationStatus()).resolves.toEqual({
        registrationEnabled: true,
        maxAccountsPerIpPerDay: 5,
      });
      expect(apiGet).toHaveBeenCalledWith('/auth/registration-status');

      // 缓存有效期内再次查询（如预检后立刻进入注册页）不再发请求
      await expect(authAPI.getRegistrationStatus()).resolves.toEqual({
        registrationEnabled: true,
        maxAccountsPerIpPerDay: 5,
      });
      expect(apiGet).toHaveBeenCalledTimes(1);

      // 过期后重新查询；空响应回退为暂时不可用（且失败不写缓存）
      vi.setSystemTime(1_000_000 + 15_001);
      apiGet.mockResolvedValueOnce(undefined);
      await expect(authAPI.getRegistrationStatus()).resolves.toEqual({
        registrationEnabled: false,
        temporaryUnavailable: true,
      });
      expect(apiGet).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('forgotPassword posts /auth/forgot-password and falls back to {} when empty', async () => {
    apiPost.mockResolvedValueOnce({
      data: { success: true, data: { message: 'sent', mailDeliveryAvailable: true } },
    });
    await expect(authAPI.forgotPassword('alice')).resolves.toEqual({
      message: 'sent',
      mailDeliveryAvailable: true,
    });
    expect(apiPost).toHaveBeenCalledWith('/auth/forgot-password', { name: 'alice' });

    apiPost.mockResolvedValueOnce(null);
    await expect(authAPI.forgotPassword('alice')).resolves.toEqual({});
  });

  it('resetPassword posts /auth/reset-password with token and newPassword', async () => {
    apiPost.mockResolvedValueOnce({ data: { success: true, data: { reset: true } } });
    await expect(authAPI.resetPassword('tok_123', 'NewPass123')).resolves.toEqual({ reset: true });
    expect(apiPost).toHaveBeenCalledWith('/auth/reset-password', {
      token: 'tok_123',
      newPassword: 'NewPass123',
    });
  });

  it('verifyToken posts /auth/verify with token', async () => {
    apiPost.mockResolvedValueOnce({ data: { valid: true } });
    await expect(authAPI.verifyToken('tok_abc')).resolves.toEqual({ valid: true });
    expect(apiPost).toHaveBeenCalledWith('/auth/verify', { token: 'tok_abc' });
  });
});
