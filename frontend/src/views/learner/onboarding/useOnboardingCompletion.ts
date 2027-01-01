import { ref } from 'vue';
import api from '@/utils/api';
import { useUserStore } from '@/stores/user';
import { toast } from '@/utils/toast';
import { clearOnboardingPending, rememberOnboardingPending } from '@/utils/onboardingPending';

/**
 * 引导完成回写（PUB-02）：
 * - 本地档案先写、回写后台发送，导航不等待接口（弱网不卡在引导页）；
 * - 失败时写 localStorage 待补发标记（跨标签/刷新保留）并给出可重试的失败提示，不再静默；
 * - 成功清掉待补发标记。
 */
export function useOnboardingCompletion() {
  const userStore = useUserStore();
  const syncFailed = ref(false);
  const retrying = ref(false);

  function markDone(): Promise<void> {
    userStore.markOnboardingCompleted();
    return api.post('/users/me/onboarding').then(() => {
      syncFailed.value = false;
      clearOnboardingPending(userStore.user?.id);
    }).catch(() => {
      syncFailed.value = true;
      rememberOnboardingPending(userStore.user?.id);
      toast.warning('引导进度同步失败，已保存在本机，下次进入时会自动重试');
    });
  }

  /* 失败提示里的手动重试：成功则收起提示并给一次成功反馈。 */
  async function retrySync() {
    if (retrying.value) return;
    retrying.value = true;
    try {
      await markDone();
      if (!syncFailed.value) toast.success('引导进度已同步');
    } finally {
      retrying.value = false;
    }
  }

  return { syncFailed, retrying, markDone, retrySync };
}
