import { onMounted, onUnmounted, ref } from 'vue';
import { hasUserSession } from '@/utils/api';
import { useUserStore } from '@/stores/user';

/**
 * 公开页（首页/愿景）登录态（PUB-04）：
 * - 本地会话标记存在 → 按已登录渲染（不额外请求）；
 * - 标记缺失（清过站点数据/换标签页形态）但 HttpOnly Cookie 仍有效 → 自举一次档案恢复登录态，
 *   避免首页仍显示「登录 / 从一个问题开始」；游客会得到一次预期 401，按未登录处理。
 * - 跨标签页 storage 同步登录/登出。
 */
export function usePublicSession() {
  const userStore = useUserStore();
  const loggedIn = ref(false);

  function syncAuthState() {
    loggedIn.value = hasUserSession();
  }

  onMounted(() => {
    syncAuthState();
    window.addEventListener('storage', syncAuthState);
    if (!loggedIn.value) {
      void userStore.restoreFromCookie().then(syncAuthState, syncAuthState);
    }
  });

  onUnmounted(() => {
    window.removeEventListener('storage', syncAuthState);
  });

  return { loggedIn, syncAuthState };
}
