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

  it('getRegistrationStatus unwraps valid payload and falls back on empty response', async () => {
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

    apiGet.mockResolvedValueOnce(undefined);
    await expect(authAPI.getRegistrationStatus()).resolves.toEqual({
      registrationEnabled: false,
      temporaryUnavailable: true,
    });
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
