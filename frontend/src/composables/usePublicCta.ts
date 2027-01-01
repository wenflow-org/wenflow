import { computed, ref, toValue, type MaybeRefOrGetter } from 'vue';
import { authAPI } from '@/api/auth';

/** 注册开关的公开页缓存：导航/首页/愿景共用一次查询，避免重复请求。 */
const registrationEnabled = ref(true);
let statusRequested = false;

function refreshRegistrationStatus() {
  if (statusRequested) return;
  statusRequested = true;
  authAPI.getRegistrationStatus()
    .then((status) => {
      registrationEnabled.value = status.registrationEnabled === true;
    })
    .catch(() => {
      // 查询失败按「开放」处理：注册页自己会再查并给出失败态，不阻断既有入口
      statusRequested = false;
    });
}

/**
 * 公开页 CTA 口径（2026-12-31 公开页审查 PUB-06/12）：
 * - 未登录且注册关闭：主 CTA 改为「登录后开始」直达 /login，不再把访客送到不可用的 /register；
 *   此时隐藏重复的「登录」次 CTA（主 CTA 已去登录）。
 * - 已登录：维持「规划新目标 / 回到学习台」。
 * - 注册开启：维持「从一个问题开始」→ /register 与「登录」→ /login。
 */
export function usePublicCta(loggedIn: MaybeRefOrGetter<boolean>) {
  refreshRegistrationStatus();
  const isLoggedIn = computed(() => toValue(loggedIn));
  const registrationClosed = computed(() => !isLoggedIn.value && !registrationEnabled.value);
  const primaryPath = computed(() => (isLoggedIn.value ? '/goal-conversation' : registrationClosed.value ? '/login' : '/register'));
  const primaryLabel = computed(() => (isLoggedIn.value ? '规划新目标' : registrationClosed.value ? '登录后开始' : '从一个问题开始'));
  const secondaryPath = computed(() => (isLoggedIn.value ? '/dashboard' : '/login'));
  const secondaryLabel = computed(() => (isLoggedIn.value ? '回到学习台' : '登录'));
  const showSecondary = computed(() => !registrationClosed.value);
  return {
    registrationEnabled,
    registrationClosed,
    primaryPath,
    primaryLabel,
    secondaryPath,
    secondaryLabel,
    showSecondary,
  };
}
