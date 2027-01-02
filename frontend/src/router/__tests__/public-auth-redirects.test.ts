/**
 * 公开页/认证路由修复回归（2027-01-01 public 审查 PUB-01/03/09）：
 * - 已登录访问 /login、/register 时消费 query.redirect（PUB-03）；
 * - 旧 hash 版重置链接 /#/reset-password?token=… 改投到 /reset-password（PUB-09）；
 * - 已完成引导用户带 redirect=/onboarding 自指时回 /dashboard（PUB-01 守卫侧）。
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

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  localStorage.setItem(USER_SESSION_KEY, '1');
  getProfileMock.mockReset();
  getProfileMock.mockResolvedValue({ id: 'u-1', name: 'done', onboardingCompleted: true });
});

afterEach(() => {
  localStorage.clear();
});

describe('已登录访问认证页消费 redirect（PUB-03）', () => {
  it('/login?redirect=/library → /library', async () => {
    await router.push('/login?redirect=' + encodeURIComponent('/library'));
    expect(router.currentRoute.value.path).toBe('/library');
  }, 60_000);

  it('/register?redirect=/library → /library', async () => {
    await router.push('/register?redirect=' + encodeURIComponent('/library'));
    expect(router.currentRoute.value.path).toBe('/library');
  }, 60_000);

  it('外站 redirect 被丢弃回 /dashboard；认证页自指不循环', async () => {
    await router.push('/login?redirect=' + encodeURIComponent('//evil.example/phish'));
    expect(router.currentRoute.value.path).toBe('/dashboard');
    await router.push('/login?redirect=' + encodeURIComponent('/login'));
    expect(router.currentRoute.value.path).toBe('/dashboard');
  }, 60_000);
});

describe('旧 hash 重置链接改投（PUB-09）', () => {
  it('/#/reset-password?token=<64位> → /reset-password?token=<64位>', async () => {
    const token = 'e'.repeat(64);
    await router.push('/#/reset-password?token=' + token);
    expect(router.currentRoute.value.path).toBe('/reset-password');
    expect(router.currentRoute.value.query.token).toBe(token);
  }, 60_000);
});

describe('已完成引导用户 redirect 自指回退（PUB-01 守卫侧）', () => {
  it('redirect=/onboarding → /dashboard', async () => {
    await router.push('/onboarding?redirect=' + encodeURIComponent('/onboarding'));
    expect(router.currentRoute.value.path).toBe('/dashboard');
  }, 60_000);
});
