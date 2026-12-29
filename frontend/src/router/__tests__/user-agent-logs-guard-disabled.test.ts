/**
 * /user/agent-logs 路由守卫：SHOW_USER_AGENT_LOGS=false（默认）。
 *
 * 调用日志对普通学习者默认收起：即使已登录，直访 /user/agent-logs 也不能渲染 AgentLogs，
 * 应被改投到 /user/account；旧地址 /agent-logs 经 legacyRedirects 改投后同样受保护。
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

import router from '../index';
import { USER_SESSION_KEY } from '@/utils/api';
import { SHOW_USER_AGENT_LOGS } from '@/views/user/settings-features';

function loginAsOnboardedUser() {
  localStorage.setItem(USER_SESSION_KEY, '1');
  getProfileMock.mockResolvedValue({ id: 'u-1', name: 'tester', onboardingCompleted: true });
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  getProfileMock.mockReset();
  loginAsOnboardedUser();
});

afterEach(() => {
  localStorage.clear();
});

describe('/user/agent-logs 守卫（SHOW_USER_AGENT_LOGS=false）', () => {
  it('开关默认关闭（不修改默认值）', () => {
    expect(SHOW_USER_AGENT_LOGS).toBe(false);
  });

  it('已登录直访 /user/agent-logs 被改投 /user/account，不渲染 AgentLogs', async () => {
    await router.push('/user/agent-logs');
    expect(router.currentRoute.value.path).toBe('/user/account');
    expect(router.currentRoute.value.name).toBe('UserAccount');
    expect(router.currentRoute.value.matched.some((r) => r.name === 'UserAgentLogs')).toBe(false);
  }, 60_000);

  it('legacy /agent-logs 最终同样受保护，落回 /user/account', async () => {
    await router.push('/agent-logs');
    expect(router.currentRoute.value.path).toBe('/user/account');
    expect(router.currentRoute.value.name).toBe('UserAccount');
    expect(router.currentRoute.value.matched.some((r) => r.name === 'UserAgentLogs')).toBe(false);
  }, 60_000);

  it('未登录访问 /user/agent-logs 仍先走登录守卫（带 redirect），不会渲染 AgentLogs', async () => {
    localStorage.removeItem(USER_SESSION_KEY);
    getProfileMock.mockRejectedValue(Object.assign(new Error('401 Unauthorized'), { status: 401 }));
    await router.push('/user/agent-logs');
    expect(router.currentRoute.value.path).toBe('/login');
    expect(router.currentRoute.value.query.redirect).toBe('/user/agent-logs');
    expect(router.currentRoute.value.matched.some((r) => r.name === 'UserAgentLogs')).toBe(false);
  }, 60_000);
});
