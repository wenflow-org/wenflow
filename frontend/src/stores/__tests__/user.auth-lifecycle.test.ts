import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const {
  getProfile,
  updateProfileApi,
  authLogin,
  authRegister,
  apiPost,
  hasUserSessionMock,
  toastError,
} = vi.hoisted(() => ({
  getProfile: vi.fn(),
  updateProfileApi: vi.fn(),
  authLogin: vi.fn(),
  authRegister: vi.fn(),
  apiPost: vi.fn(),
  hasUserSessionMock: vi.fn(() => false),
  toastError: vi.fn(),
}));

vi.mock('@/api/user', () => ({
  userAPI: { getProfile, updateProfile: updateProfileApi },
}));
vi.mock('@/api/auth', () => ({
  authAPI: { login: authLogin, register: authRegister },
}));
vi.mock('@/utils/api', () => ({
  default: { post: apiPost, get: vi.fn() },
  USER_SESSION_KEY: 'wenflow_session',
  hasUserSession: hasUserSessionMock,
}));
vi.mock('@/utils/toast', () => ({
  toast: {
    error: toastError,
    success: vi.fn(),
    warning: vi.fn(),
  },
}));

import { useUserStore } from '../user';

const FULL_PROFILE = {
  id: 'u_1',
  name: 'alice',
  level: 3,
  xp: 240,
  onboardingCompleted: true,
};

describe('user store：auth lifecycle', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    vi.useRealTimers();
    localStorage.clear();
    hasUserSessionMock.mockReturnValue(false);
  });

  it('login sets session, persists user, fetches full profile, and handles error', async () => {
    authLogin.mockResolvedValueOnce({ user: { id: 'u_1', name: 'alice' } });
    getProfile.mockResolvedValueOnce({ ...FULL_PROFILE });

    const store = useUserStore();
    await expect(store.login('alice', 'pass123', true)).resolves.toEqual({
      user: { id: 'u_1', name: 'alice' },
    });

    expect(store.hasSession).toBe(true);
    expect(store.isLoggedIn).toBe(true);
    expect(store.loading).toBe(false);
    expect(store.user?.onboardingCompleted).toBe(true);
    expect(localStorage.getItem('wenflow_session')).toBe('1');
    expect(JSON.parse(localStorage.getItem('user') || '{}').id).toBe('u_1');

    authLogin.mockRejectedValueOnce(new Error('用户名或密码错误'));
    await expect(store.login('alice', 'wrong', false)).rejects.toThrow('用户名或密码错误');
    expect(store.error).toBe('用户名或密码错误');
    expect(store.loading).toBe(false);
  });

  it('register marks logged in and fetches profile; rethrows on failure', async () => {
    authRegister.mockResolvedValueOnce({ user: { id: 'u_2', name: 'bob' } });
    getProfile.mockResolvedValueOnce({ ...FULL_PROFILE, id: 'u_2', name: 'bob', onboardingCompleted: false });

    const store = useUserStore();
    await store.register('bob', 'pass123', false);
    expect(store.hasSession).toBe(true);
    expect(store.user?.id).toBe('u_2');

    authRegister.mockRejectedValueOnce(new Error('用户名已存在'));
    await expect(store.register('bob', 'pass123', false)).rejects.toThrow('用户名已存在');
    expect(store.error).toBe('用户名已存在');
    expect(store.loading).toBe(false);
  });

  it('restoreFromCookie restores session, shares in-flight call, negative-caches 60s, and resets on login', async () => {
    vi.useFakeTimers();
    const store = useUserStore();

    // Concurrent calls share a single in-flight request
    let release!: (v: unknown) => void;
    getProfile.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const p1 = store.restoreFromCookie();
    const p2 = store.restoreFromCookie();
    release({ ...FULL_PROFILE });
    await expect(p1).resolves.toBe(true);
    await expect(p2).resolves.toBe(true);
    expect(getProfile).toHaveBeenCalledTimes(1);
    expect(store.hasSession).toBe(true);
    expect(store.user?.id).toBe('u_1');

    // Reset to unauthenticated and test negative cache
    apiPost.mockResolvedValueOnce({});
    await store.logout();
    vi.clearAllMocks();

    getProfile.mockRejectedValueOnce(new Error('401'));
    await expect(store.restoreFromCookie()).resolves.toBe(false);
    expect(getProfile).toHaveBeenCalledTimes(1);

    // Within 60s negative TTL: does not re-hit getProfile
    vi.advanceTimersByTime(30_000);
    await expect(store.restoreFromCookie()).resolves.toBe(false);
    expect(getProfile).toHaveBeenCalledTimes(1);

    // After login() succeeds, negative cache is cleared and session is active
    authLogin.mockResolvedValueOnce({ user: { id: 'u_1', name: 'alice' } });
    getProfile.mockResolvedValueOnce({ ...FULL_PROFILE });
    await store.login('alice', 'pass123', true);
    expect(store.hasSession).toBe(true);
    await expect(store.restoreFromCookie()).resolves.toBe(true);
  });

  it('fetchProfile triggers logout on 401 error', async () => {
    apiPost.mockResolvedValueOnce({});
    const store = useUserStore();
    store.hasSession = true;
    store.user = { ...FULL_PROFILE } as never;

    const unauthorized = Object.assign(new Error('Unauthorized'), { status: 401 });
    getProfile.mockRejectedValueOnce(unauthorized);

    await store.fetchProfile();
    expect(store.hasSession).toBe(false);
    expect(store.user).toBeNull();
    expect(apiPost).toHaveBeenCalledWith('/auth/logout');
  });

  it('updateProfile updates user and localStorage; sets error on failure', async () => {
    const updated = { ...FULL_PROFILE, name: 'alice-new' };
    updateProfileApi.mockResolvedValueOnce(updated);

    const store = useUserStore();
    await expect(store.updateProfile({ name: 'alice-new' })).resolves.toEqual(updated);
    expect(store.user?.name).toBe('alice-new');
    expect(JSON.parse(localStorage.getItem('user') || '{}').name).toBe('alice-new');

    updateProfileApi.mockRejectedValueOnce(new Error('更新失败'));
    await expect(store.updateProfile({ name: 'bad' })).rejects.toThrow('更新失败');
    expect(store.error).toBe('更新失败');
    expect(store.loading).toBe(false);
  });

  it('logout clears local state even when /auth/logout fails and shows error toast', async () => {
    apiPost.mockRejectedValueOnce(new Error('network error'));
    const store = useUserStore();
    store.hasSession = true;
    store.user = { ...FULL_PROFILE } as never;
    localStorage.setItem('user', JSON.stringify(FULL_PROFILE));
    localStorage.setItem('wenflow_session', '1');

    await expect(store.logout()).resolves.toBe(false);
    expect(store.hasSession).toBe(false);
    expect(store.user).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
    expect(toastError).toHaveBeenCalledWith('登出失败，请检查网络后重试');
  });

  it('syncSessionFromStorage 跟随另一个标签页的登录/退出标记', () => {
    const store = useUserStore();
    expect(store.hasSession).toBe(false);

    hasUserSessionMock.mockReturnValue(true);
    localStorage.setItem('user', JSON.stringify(FULL_PROFILE));
    store.syncSessionFromStorage();
    expect(store.hasSession).toBe(true);
    expect(store.user?.name).toBe('alice');

    hasUserSessionMock.mockReturnValue(false);
    store.syncSessionFromStorage();
    expect(store.hasSession).toBe(false);
    expect(store.user).toBeNull();
  });

  it('initFromStorage recovers cleanly from corrupt JSON in localStorage', () => {
    hasUserSessionMock.mockReturnValue(true);
    localStorage.setItem('user', '{corrupt-json');

    const store = useUserStore();
    expect(() => store.initFromStorage()).not.toThrow();
    expect(store.user).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
  });
});
