import { ref, type Ref } from 'vue';
import api from '@/utils/api';
import { toast } from '@/utils/toast';

/** 通知已读状态：全部已读与单条已读都只在服务端成功后落本地，失败给可见反馈。 */
export interface NotifReadItem { id: string; isRead: boolean }

export function useNotifReadState<T extends NotifReadItem>(items: Ref<T[]>, unreadCount: Ref<number>) {
  const readAllBusy = ref(false);

  async function notifReadAll() {
    if (readAllBusy.value) return;
    readAllBusy.value = true;
    try {
      await api.post('/notifications/read-all');
      items.value = items.value.map((n) => ({ ...n, isRead: true })) as T[];
      unreadCount.value = 0;
    } catch {
      toast.error('标记已读失败，未读状态没有保存，请重试。');
    } finally {
      readAllBusy.value = false;
    }
  }

  async function markNotifRead(n: NotifReadItem): Promise<void> {
    if (n.isRead) return;
    try {
      await api.post(`/notifications/${encodeURIComponent(n.id)}/read`);
      n.isRead = true;
      unreadCount.value = Math.max(0, unreadCount.value - 1);
    } catch {
      toast.error('标记已读失败，本条仍为未读，请重试。');
    }
  }

  return { readAllBusy, notifReadAll, markNotifRead };
}
