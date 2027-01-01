import api from '@/utils/api';
import { localStorageSafe } from '@/utils/storage';

/**
 * 引导完成回写待补发标记（PUB-02）。
 * 回写失败时按用户隔离写入 localStorage（跨标签页/刷新保留），路由守卫与新会话会先补发再判定；
 * 全新浏览器上下文没有本地状态时仍以服务端档案为准（需服务端回写成功才能持久化）。
 */
const PENDING_PREFIX = 'wf_onboarding_pending';

function pendingKey(userId?: string | null): string {
  return userId ? `${PENDING_PREFIX}:${userId}` : PENDING_PREFIX;
}

export function rememberOnboardingPending(userId?: string | null): void {
  localStorageSafe.setItem(pendingKey(userId), '1');
}

export function hasOnboardingPending(userId?: string | null): boolean {
  return localStorageSafe.getItem(pendingKey(userId)) === '1'
    || localStorageSafe.getItem(PENDING_PREFIX) === '1';
}

export function clearOnboardingPending(userId?: string | null): void {
  localStorageSafe.removeItem(pendingKey(userId));
  localStorageSafe.removeItem(PENDING_PREFIX);
}

let flushInFlight: Promise<boolean> | null = null;

/** 补发引导完成回写；成功返回 true 并清掉待补发标记。并发调用共享同一在途请求。 */
export function flushOnboardingPending(userId?: string | null): Promise<boolean> {
  if (!flushInFlight) {
    flushInFlight = api.post('/users/me/onboarding')
      .then(() => {
        clearOnboardingPending(userId);
        return true;
      })
      .catch(() => false)
      .finally(() => { flushInFlight = null; });
  }
  return flushInFlight;
}
