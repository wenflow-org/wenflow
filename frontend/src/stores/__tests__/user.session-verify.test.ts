/**
 * EDGE-01：有 localStorage 会话标记/档案缓存 ≠ Cookie 仍有效。
 * 受保护路由首次进入时 restoreFromCookie 必须先确认一次会话；成功后同页不重复校验，
 * 401 拒绝放行，网络/5xx 沿用 fail-open 不误逐出已登录用户。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const { getProfile, authLogin, apiPost, hasUserSessionMock } = vi.hoisted(() => ({
  getProfile: vi.fn(),
  authLogin: vi.fn(),
  apiPost: vi.fn(),
  hasUserSessionMock: vi.fn(() => true),
}));

vi.mock('@/api/user', () => ({
  userAPI: { getProfile, updateProfile: vi.fn() },
}));
vi.mock('@/api/auth', () => ({
  authAPI: { login: authLogin, register: vi.fn() },
}));
vi.mock('@/utils/api', () => ({
  default: { post: apiPost, get: vi.fn() },
  USER_SESSION_KEY: 'wenflow_session',
  hasUserSession: hasUserSessionMock,
}));
vi.mock('@/utils/toast', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

import { useUserStore } from '../user';

const FULL_PROFILE = {
  id: 'u_1',
  name: 'alice',
  level: 3,
  xp: 240,
  onboardingCompleted: true,
};

describe('EDGE-01 受保护路由首次进入必须先校验缓存会话', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    localStorage.clear();
    hasUserSessionMock.mockReturnValue(true);
  });

  it('有缓存标记：首次校验 /users/me，成功共享在途请求，同页后续导航不重复请求', async () => {
    let release!: (v: unknown) => void;
    getProfile.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const store = useUserStore();

    const p1 = store.restoreFromCookie();
    const p2 = store.restoreFromCookie();
    release({ ...FULL_PROFILE });
    await expect(p1).resolves.toBe(true);
    await expect(p2).resolves.toBe(true);
    expect(getProfile).toHaveBeenCalledTimes(1);

    await expect(store.restoreFromCookie()).resolves.toBe(true);
    expect(getProfile).toHaveBeenCalledTimes(1);
    expect(store.user?.id).toBe('u_1');
  });

  it('缓存会话遇 401：返回 false 让守卫走登录回跳，不把已过期缓存当会话', async () => {
    getProfile.mockRejectedValueOnce({ status: 401, response: { status: 401 }, message: 'Unauthorized' });
    const store = useUserStore();
    await expect(store.restoreFromCookie()).resolves.toBe(false);
    expect(getProfile).toHaveBeenCalledTimes(1);
    // 拦截器清 localStorage 后，store 内存态也要同步 false，否则 /login 守卫会再顶去 /dashboard。
    expect(store.hasSession).toBe(false);
    expect(store.user).toBeNull();
  });

  it('缓存会话遇 5xx/网络故障：fail-open 放行且本次生命周期不再重复打校验', async () => {
    getProfile.mockRejectedValue({ status: 503, response: { status: 503 }, message: '服务暂不可用' });
    const store = useUserStore();
    await expect(store.restoreFromCookie()).resolves.toBe(true);
    expect(getProfile).toHaveBeenCalledTimes(1);

    await expect(store.restoreFromCookie()).resolves.toBe(true);
    expect(getProfile).toHaveBeenCalledTimes(1);
  });

  it('成功登录后的会话视为已校验：restoreFromCookie 不再额外请求 /users/me', async () => {
    authLogin.mockResolvedValueOnce({ user: { id: 'u_1', name: 'alice' } });
    getProfile.mockResolvedValueOnce({ ...FULL_PROFILE });
    const store = useUserStore();
    await store.login('alice', 'pass123', true);
    getProfile.mockClear();

    await expect(store.restoreFromCookie()).resolves.toBe(true);
    expect(getProfile).not.toHaveBeenCalled();
  });
});
