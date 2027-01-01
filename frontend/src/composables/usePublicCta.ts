import { computed, ref, toValue, type MaybeRefOrGetter } from 'vue';
import { useRouter } from 'vue-router';
import { authAPI } from '@/api/auth';
import { toast } from '@/utils/toast';

/** 注册开关的公开页缓存：导航/首页/愿景共用一次查询，避免重复请求。 */
const registrationEnabled = ref(true);
/** 是否已经从服务端确认过开关（未知时主 CTA 点击先复核，见 onPrimaryClick）。 */
const registrationStatusKnown = ref(false);
let statusRequested = false;

function refreshRegistrationStatus() {
  if (statusRequested) return;
  statusRequested = true;
  authAPI.getRegistrationStatus()
    .then((status) => {
      registrationEnabled.value = status.registrationEnabled === true;
      registrationStatusKnown.value = true;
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
 * 复核（2027-01-01）：首屏到开关返回之间仍会先显示默认文案，点击时若开关未知会先确认；
 * 关闭则带去 /login 并提示，避免「点了主 CTA 却落到暂未开放注册页」。
 */
export function usePublicCta(loggedIn: MaybeRefOrGetter<boolean>) {
  refreshRegistrationStatus();
  const router = useRouter();
  const isLoggedIn = computed(() => toValue(loggedIn));
  const registrationClosed = computed(() => !isLoggedIn.value && !registrationEnabled.value);
  const primaryPath = computed(() => (isLoggedIn.value ? '/goal-conversation' : registrationClosed.value ? '/login' : '/register'));
  const primaryLabel = computed(() => (isLoggedIn.value ? '规划新目标' : registrationClosed.value ? '登录后开始' : '从一个问题开始'));
  const secondaryPath = computed(() => (isLoggedIn.value ? '/dashboard' : '/login'));
  const secondaryLabel = computed(() => (isLoggedIn.value ? '回到学习台' : '登录'));
  const showSecondary = computed(() => !registrationClosed.value);

  async function onPrimaryClick(event: MouseEvent) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (isLoggedIn.value || registrationClosed.value || registrationStatusKnown.value) return;
    event.preventDefault();
    const el = event.currentTarget as HTMLElement | null;
    el?.setAttribute('aria-busy', 'true');
    if (el) { el.style.opacity = '0.7'; el.style.cursor = 'progress'; }
    let closed = false;
    try {
      const status = await authAPI.getRegistrationStatus();
      registrationEnabled.value = status.registrationEnabled === true;
      registrationStatusKnown.value = true;
      closed = !registrationEnabled.value;
    } catch {
      /* 查询失败按开放放行，注册页会给出失败态 */
    }
    if (closed) toast.warning('当前暂未开放注册，请直接登录');
    const target = closed ? '/login' : '/register';
    try {
      if (router) await router.push(target);
      else window.location.assign(target);
    } finally {
      el?.removeAttribute('aria-busy');
      if (el) { el.style.opacity = ''; el.style.cursor = ''; }
    }
  }

  return {
    registrationEnabled,
    registrationClosed,
    primaryPath,
    primaryLabel,
    secondaryPath,
    secondaryLabel,
    showSecondary,
    onPrimaryClick,
  };
}
