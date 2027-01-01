import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router';

/**
 * 旧式 hash 路由链接兼容（2026-12-31 公开页审查 PUB-09）：
 * 旧邮件里的 `/#/reset-password?token=…` 在 history 路由下不会命中路由（hash 只是 fragment），
 * 会被渲染成首页且无任何提示。这里在导航前把它改投到真正的 /reset-password 路由。
 */
export function legacyHashRedirect(to: RouteLocationNormalized): RouteLocationRaw | null {
  if (to.path !== '/') return null;
  const hash = typeof to.hash === 'string' ? to.hash : '';
  if (!hash.startsWith('#/')) return null;
  const [rawPath, rawQuery = ''] = hash.slice(2).split('?');
  if (rawPath.replace(/\/+$/, '') !== 'reset-password') return null;
  const params = new URLSearchParams(rawQuery.split('#')[0]);
  const query: Record<string, string> = {};
  const token = params.get('token')?.trim();
  if (token) query.token = token;
  const redirect = params.get('redirect')?.trim();
  if (redirect && redirect.startsWith('/') && !redirect.startsWith('//')) query.redirect = redirect;
  return { path: '/reset-password', query, replace: true };
}
