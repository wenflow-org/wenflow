/**
 * 认证/引导链路共用的站内回跳目标校验（PUB-01/PUB-03）。
 * 只接站内绝对路径（// 与外部 origin 一律丢弃），并可排除会造成自循环的页面。
 */
export interface InternalRedirectOptions {
  /** 解析后的 pathname（去尾斜杠）命中这些路径时视作无 redirect */
  exclude?: string[];
}

export function firstQueryString(value: unknown): string {
  if (Array.isArray(value)) return firstQueryString(value[0]);
  return typeof value === 'string' ? value : '';
}

export function safeInternalRedirect(raw: unknown, options: InternalRedirectOptions = {}): string | null {
  const value = firstQueryString(raw).trim();
  if (!value || !value.startsWith('/') || value.startsWith('//')) return null;
  try {
    const target = new URL(value, window.location.origin);
    if (target.origin !== window.location.origin) return null;
    const normalizedPath = target.pathname.replace(/\/+$/, '') || '/';
    if ((options.exclude ?? []).includes(normalizedPath)) return null;
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return null;
  }
}

/** 认证页之间互相回跳会造成循环；登录/注册/找回页作为 redirect 目标一律丢弃。 */
export const AUTH_PAGE_PATHS = ['/login', '/register', '/reset-password'];
