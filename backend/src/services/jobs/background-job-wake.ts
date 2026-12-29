/**
 * background_jobs 入队唤醒通道（对齐 events/outbox-wake.ts）。
 *
 * 主泳道与课后跟进泳道都注册监听：入队/复活任务后 100ms 防抖合并并唤醒两个 worker，
 * 避免 backlog 在 5s 定时轮询间隙空等。
 */
type WakeListener = () => void;

const listeners = new Set<WakeListener>();
let debounceTimer: NodeJS.Timeout | null = null;

export const BACKGROUND_JOB_WAKE_DEBOUNCE_MS = 100;

export function addBackgroundJobWakeListener(fn: WakeListener): void {
  listeners.add(fn);
}

export function removeBackgroundJobWakeListener(fn: WakeListener): void {
  listeners.delete(fn);
}

export function notifyBackgroundJobActivity(): void {
  if (listeners.size === 0 || debounceTimer) return;
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    for (const fn of listeners) {
      fn();
    }
  }, BACKGROUND_JOB_WAKE_DEBOUNCE_MS);
  debounceTimer.unref?.();
}

export function clearPendingBackgroundJobWake(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}
