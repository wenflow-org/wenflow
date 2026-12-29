/**
 * /user/agent-logs 路由守卫：SHOW_USER_AGENT_LOGS=true。
 *
 * 开关开启后，已登录用户按原 requiresAuth 守卫正常进入调用日志页，不被改投账户页。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const { getProfileMock } = vi.hoisted(() => ({ getProfileMock: vi.fn() }));

vi.mock('@/api/user', () => ({
  userAPI: { getProfile: getProfileMock },
}));
vi.mock('@/utils/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), close: vi.fn() },
}));
vi.mock('@/views/user/settings-features', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/views/user/settings-features')>();
  return { ...actual, SHOW_USER_AGENT_LOGS: true };
});

import router from '../index';
import { USER_SESSION_KEY } from '@/utils/api';
import { SHOW_USER_AGENT_LOGS } from '@/views/user/settings-features';

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  localStorage.setItem(USER_SESSION_KEY, '1');
  getProfileMock.mockReset();
  getProfileMock.mockResolvedValue({ id: 'u-1', name: 'tester', onboardingCompleted: true });
});

afterEach(() => {
  localStorage.clear();
});

describe('/user/agent-logs 守卫（SHOW_USER_AGENT_LOGS=true）', () => {
  it('开关开启时已登录用户正常进入 /user/agent-logs', async () => {
    expect(SHOW_USER_AGENT_LOGS).toBe(true);
    await router.push('/user/agent-logs');
    expect(router.currentRoute.value.path).toBe('/user/agent-logs');
    expect(router.currentRoute.value.name).toBe('UserAgentLogs');
  }, 60_000);

  it('开关开启时 legacy /agent-logs 也改投到 /user/agent-logs', async () => {
    await router.push('/agent-logs');
    expect(router.currentRoute.value.path).toBe('/user/agent-logs');
    expect(router.currentRoute.value.name).toBe('UserAgentLogs');
  }, 60_000);
});
