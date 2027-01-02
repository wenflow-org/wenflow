import type { RouteLocationNormalized } from 'vue-router';
import type { useUserStore } from '@/stores/user';
import { AUTH_PAGE_PATHS, safeInternalRedirect } from '@/utils/authRedirect';
import { flushOnboardingPending, hasOnboardingPending } from '@/utils/onboardingPending';
import { getProjectionToken } from '@/utils/projection';

type UserStore = ReturnType<typeof useUserStore>;
type GateTarget = string | { path: string; query: { redirect: string } };

/**
 * 新用户引导双向门控（未完成 → /onboarding；已完成 → 不再停留 /onboarding）。
 * 返回 null 放行；返回路由目标则改投。
 * - PUB-01：已完成用户的 redirect 排除 /onboarding 自指与认证页互跳；
 * - PUB-02：本机有回写失败待补发标记时先补发，成功则按已完成处理。
 */
export async function onboardingGateRedirect(
  to: RouteLocationNormalized,
  userStore: UserStore,
): Promise<GateTarget | null> {
  try {
    // 审计 #10：档案经 user store 缓存（onboardingCompleted 已知即命中），
    // 完成回写/登录拉取/登出清空沿 store 生命周期失效，高频导航不再重复请求；
    // /onboarding 必须强制拉一次档案：本地缓存可能是上一个账号的 completed=true
    // （切号/脚本登录不会经过 markLoggedIn 水合），直接信缓存会把新用户赶出引导页。
    const profile = await userStore.ensureProfile(to.path === '/onboarding');
    let onboardingCompleted = profile?.onboardingCompleted;
    if (profile && hasOnboardingPending(profile.id)) {
      const synced = await flushOnboardingPending(profile.id);
      if (synced) {
        onboardingCompleted = true;
        userStore.markOnboardingCompleted();
      }
    }
    if (to.path === '/onboarding') {
      if (onboardingCompleted === true) {
        // 对象形式的 `{ path }` 不解析 query/hash；用字符串交给路由按完整 location 解析。
        const redirect = safeInternalRedirect(to.query.redirect, {
          exclude: ['/onboarding', ...AUTH_PAGE_PATHS],
        });
        return redirect || '/dashboard';
      }
    } else if (onboardingCompleted === false) {
      return { path: '/onboarding', query: { redirect: to.fullPath } };
    }
  } catch {
    /* 获取 profile 失败不阻塞正常导航 */
  }
  return null;
}

/** 已登录访问 /login、/register 时消费 query.redirect（PUB-03）；认证页自身被排除以免循环。 */
export function loggedInAuthPageTarget(to: RouteLocationNormalized): string {
  return safeInternalRedirect(to.query.redirect, { exclude: AUTH_PAGE_PATHS }) || '/dashboard';
}

/**
 * PUB-04：仅 Cookie 有效、本地会话标记已丢（清过站点数据/换标签页形态）的用户直达 /login 时，
 * 先自举一次会话；有效则按已登录改投（redirect 优先），不再展示登录表单。只探 /login：
 * /register 与其它公开页维持零探测口径（#34 / public-routes-session-probe 测试）。
 */
export async function resolveSessionForRoute(
  to: RouteLocationNormalized,
  userStore: UserStore,
  hasSession: boolean,
): Promise<boolean> {
  if (to.name === 'Login' && !to.path.startsWith('/admin') && !hasSession && !getProjectionToken()) {
    return userStore.restoreFromCookie();
  }
  return hasSession;
}
