// Admin 管理 API — 会话与认证
// 会话键/标记、401/403 会话守卫、admin 客户端实例、黑盒命令 Idempotency-Key 缓存。
import { setAuthFlashMessage } from '@/utils/authFlash';
import { clearUserLocalState } from '@/utils/sessionCleanup';
import { createApiClient } from '@/utils/http';
import { localStorageSafe, sessionStorageSafe, STORAGE_KEYS } from '@/utils/storage';
import type { ErrorCode } from '@wenflow/contracts';

const ADMIN_SESSION_REQUEST_TIMEOUT_MS = 10000;

/**
 * 管理员会话标记：token 已通过 HttpOnly Cookie 下发，JS 侧只记录"已登录"标记（非敏感）
 */
export const ADMIN_SESSION_KEY = 'wenflow_admin_session';
export const ADMIN_SESSION_CLEAR_EVENT_KEY = 'wenflow_admin_session_cleared';

const adminSessionTabId = createCommandId();

function isProtectedAdminPathname(pathname: string): boolean {
  const normalizedPath = pathname.toLowerCase().replace(/\/+$/, '') || '/';
  if (normalizedPath !== '/admin' && !normalizedPath.startsWith('/admin/')) return false;

  return normalizedPath !== '/admin/login';
}

let adminProtectedLocationResolver = () => isProtectedAdminPathname(window.location.pathname);

export function setAdminProtectedLocationResolver(resolver: () => boolean): void {
  adminProtectedLocationResolver = resolver;
}

export function isAdminSessionClearBroadcast(value: string | null): boolean {
  if (!value) return false;

  try {
    return JSON.parse(value).source !== adminSessionTabId;
  } catch {
    return true;
  }
}

export const hasAdminSession = (): boolean =>
  localStorageSafe.getItem(ADMIN_SESSION_KEY) === '1'
  || sessionStorageSafe.getItem(ADMIN_SESSION_KEY) === '1';

function createCommandId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `cmd_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

/**
 * 黑盒命令 Idempotency-Key 会话级缓存（P0-1 死锁修复）：
 * 同一 (sessionId, commandKey) 的命令在终态（成功或不可重试失败）前复用同一 key，
 * 使后端 barrier 允许的「同 key 重试对账」路径可用；终态后清除，下一次操作使用新 key
 * （step/observe 类每次操作都是新命令，不会误复用上一次的 key）。
 * 仅内存缓存：页面刷新后丢失 key 时，由后端自动对账 barrier（tryResolveOrderingBarrier）兜底。
 */
const BLACKBOX_COMMAND_KEY_CACHE_LIMIT = 200;
const blackboxCommandKeyCache = new Map<string, string>();

export function getOrCreateBlackboxCommandKey(sessionId: string, commandKey: string): string {
  const cacheKey = `${sessionId}::${commandKey}`;
  let value = blackboxCommandKeyCache.get(cacheKey);
  if (value) {
    // LRU 触达续期：删后重插使其移到 Map 尾部（Map 迭代序=插入序，头部即最久未用）
    blackboxCommandKeyCache.delete(cacheKey);
    blackboxCommandKeyCache.set(cacheKey, value);
    return value;
  }
  if (blackboxCommandKeyCache.size >= BLACKBOX_COMMAND_KEY_CACHE_LIMIT) {
    // LRU 逐出最旧一条（原 clear() 整表清空会把仍在途命令的 key 一并清掉——
    // 这些命令重试时后端无法按同 key 对账，幂等屏障形同虚设）
    const oldest = blackboxCommandKeyCache.keys().next().value;
    if (oldest !== undefined) blackboxCommandKeyCache.delete(oldest);
  }
  value = createCommandId();
  blackboxCommandKeyCache.set(cacheKey, value);
  return value;
}

export function clearBlackboxCommandKey(sessionId: string, commandKey: string): void {
  blackboxCommandKeyCache.delete(`${sessionId}::${commandKey}`);
}

/** 测试辅助：清空缓存，避免用例间 key 泄漏 */
export function resetBlackboxCommandKeyCache(): void {
  blackboxCommandKeyCache.clear();
}

/** 命令是否已达成终态判定：可重试失败（503 / retryable=true）保留 key，成功与不可重试失败清除 key */
export function isRetryableBlackboxCommandError(error: unknown): boolean {
  const response = (error as { response?: { status?: number; data?: { retryable?: unknown } } })?.response;
  return response?.data?.retryable === true || response?.status === 503;
}

let unauthorizedRedirect: Promise<void> | null = null;

/**
 * 后端「管理员会话被吊销/过期」的稳定错误码（admin.middleware.ts）。
 * 与「管理员权限已失效」同为 403，必须按 code 区分：前者清会话跳登录，后者是账号被撤权。
 * 文案匹配仅作旧版本后端的兼容兜底，不得再作为主判据。
 */
const ADMIN_SESSION_REVOKED_CODE: ErrorCode = 'ADMIN_SESSION_REVOKED';
const ADMIN_SESSION_REVOKED_MESSAGE = '会话已吊销或过期';

function isAdminLogoutRequest(url?: string): boolean {
  return url === '/admin-auth/logout';
}

/** 清除失效会话并跳转登录页；重复调用只执行一次，避免重复广播。 */
export function handleAdminAuthenticationFailure(): void {
  if (unauthorizedRedirect) return;

  unauthorizedRedirect = Promise.resolve().then(() => {
    try {
      clearAdminSession();
    } catch (error) {
      console.error('[admin-session-clear-error]', error);
    }
    setAuthFlashMessage('管理员登录状态已过期，请重新登录。');
    // 保留回跳地址，重新登录后可返回原页面
    const redirect = encodeURIComponent(
      window.location.pathname + window.location.search + window.location.hash
    );
    window.location.replace(`/admin/login?redirect=${redirect}`);
  });
}

// 会话认证依赖 HttpOnly Cookie（withCredentials），无需在请求头注入 Token。
// 实例经 utils/http.ts 工厂创建（拦截器单实现；admin 画像：原样返回 response、
// 401 受保护路径守卫重定向、错误/取消统一归一化—— errMsg 等消费形态兼容）。
const adminAxios = createApiClient({
  timeout: 30000, // 30秒超时
  isAuthEndpoint: isAdminLogoutRequest,
  handleUnauthorized: async () => {
    // 登录页自身/登出请求的 401 不触发；受保护管理路径上的 401 清除会话并跳登录
    if (adminProtectedLocationResolver()) {
      handleAdminAuthenticationFailure();
    }
  },
  /**
   * 会话吊销的 403（2026-12-05 视觉复核实锤）。
   *
   * 后端在管理员会话被吊销/过期时返回 403 + code `ADMIN_SESSION_REVOKED`，
   * 而「管理员权限已失效」也是 403。两者必须分开：前者要清会话跳登录，后者是账号被撤权。
   * 主判据是稳定 code；旧版后端没有 code 时才回退匹配原文，避免升级窗口内停在空页。
   */
  handleSessionRevoked: async (error) => {
    const data = error.response?.data as
      | { error?: { message?: string; code?: string } | string }
      | undefined
    const code = typeof data?.error === 'object' ? data.error?.code : undefined
    const message = typeof data?.error === 'string' ? data.error : data?.error?.message
    if (code !== ADMIN_SESSION_REVOKED_CODE && message !== ADMIN_SESSION_REVOKED_MESSAGE) return
    if (!adminProtectedLocationResolver()) return
    handleAdminAuthenticationFailure()
  },
});

// 导出 axios 实例供其他模块使用
export { adminAxios };

/** 清除管理员会话的所有本地标记，并默认通知其他标签页 */
export function clearAdminSession(notifyOtherTabs = true): void {
  localStorageSafe.removeItem(STORAGE_KEYS.ADMIN_USER);
  sessionStorageSafe.removeItem(STORAGE_KEYS.ADMIN_USER);
  localStorageSafe.removeItem(ADMIN_SESSION_KEY);
  sessionStorageSafe.removeItem(ADMIN_SESSION_KEY);
  // 管理员登出同步清除投影令牌（真实凭据，防止残留放行受保护路由）
  clearUserLocalState();

  if (notifyOtherTabs) {
    try {
      localStorageSafe.setItem(ADMIN_SESSION_CLEAR_EVENT_KEY, JSON.stringify({
        source: adminSessionTabId,
        nonce: createCommandId()
      }));
    } catch (error) {
      console.error('[admin-session-clear-broadcast-error]', error);
    }
  }
}

/** 记录管理员会话标记（remember 决定存 localStorage 还是 sessionStorage） */
export function markAdminSession(remember: boolean): void {
  localStorageSafe.removeItem(ADMIN_SESSION_KEY);
  sessionStorageSafe.removeItem(ADMIN_SESSION_KEY);
  const storage = remember ? localStorageSafe : sessionStorageSafe;
  storage.setItem(ADMIN_SESSION_KEY, '1');
}

/**
 * 认证 API
 */
export const adminAuthApi = {
  /**
   * 管理员登录
   */
  login: async (data: { name: string; password: string; remember?: boolean }) => {
    return adminAxios.post('/admin-auth/login', data);
  },

  /**
   * 获取当前管理员信息；会话校验使用短超时，避免 BFCache 恢复时长时间隐藏页面
   */
  getMe: async () => {
    return adminAxios.get('/admin-auth/me', { timeout: ADMIN_SESSION_REQUEST_TIMEOUT_MS });
  },

  /**
   * 登出：以后端成功清除 HttpOnly Cookie 为准，确认后才清除并广播本地会话
   */
  logout: async (): Promise<void> => {
    const response = await adminAxios.post(
      '/admin-auth/logout',
      undefined,
      { timeout: ADMIN_SESSION_REQUEST_TIMEOUT_MS }
    );
    if (response.data?.success !== true) {
      throw new Error('管理员登出未获得服务端确认');
    }
    clearAdminSession();
  },
};
