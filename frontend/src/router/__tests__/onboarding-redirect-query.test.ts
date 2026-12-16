/**
 * 已完成引导的用户刷新 /onboarding?redirect=<深链>（2026-12-16 合并后回归）：
 * 路由守卫把 redirect 原串塞进 `{ path: redirect }`——vue-router 4 对对象形式的 path **不解析**
 * `?query`（直接丢弃），所以 /goal-conversation?topic=…&code=… 只回到 /goal-conversation，
 * 专题与口令一起丢；/learning-paths?tab=active 这类带筛选的深链同理。
 * 期望：解析为 path + query + hash 三段再跳。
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

describe('已完成引导用户刷新 /onboarding?redirect=（带查询串）', () => {
  it('redirect=/goal-conversation?topic=…&code=… 的 topic 与 code 不丢', async () => {
    const target = '/goal-conversation?topic=adult-attachment-repair&code=Qinghe2026';
    await router.push(`/onboarding?redirect=${encodeURIComponent(target)}`);
    expect(router.currentRoute.value.path).toBe('/goal-conversation');
    expect(router.currentRoute.value.query).toEqual({ topic: 'adult-attachment-repair', code: 'Qinghe2026' });
  }, 60_000);

  it('redirect=/learning-paths?tab=active 的筛选参数不丢', async () => {
    await router.push(`/onboarding?redirect=${encodeURIComponent('/learning-paths?tab=active')}`);
    expect(router.currentRoute.value.path).toBe('/learning-paths');
    expect(router.currentRoute.value.query).toEqual({ tab: 'active' });
  }, 60_000);

  it('redirect 指向 /onboarding 自身时不原地打转，回落 /dashboard', async () => {
    await router.push(`/onboarding?redirect=${encodeURIComponent('/onboarding?redirect=/onboarding')}`);
    expect(router.currentRoute.value.path).toBe('/dashboard');
  }, 60_000);
});
