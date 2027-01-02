import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';

/**
 * 移动端浮层（≤1023.98px）的背景滚动锁（ACC-02）。
 *
 * 窄屏下真正的滚动容器是 .v2-page（v2.part-02.css 把滚动视口收窄到底栏上沿），
 * 因此给 .v2-page 挂 .v2-page--overlay-lock 并同时锁 html/body 兜底无 dock 的页面。
 * 打开面板时锁定、关闭/切回桌面档/卸载时恢复；不改动面板自身与其它页面逻辑。
 * 非浏览器环境（单测 jsdom 无 matchMedia）静默跳过，不引入额外依赖。
 */
const NARROW_QUERY = '(max-width: 1023.98px)';

export function useNarrowOverlay(open: Ref<boolean>) {
  const narrow = ref(false);
  let mq: MediaQueryList | null = null;
  let lockedPage: HTMLElement | null = null;
  let prevHtmlOverflow = '';
  let prevBodyOverflow = '';

  function sync() {
    narrow.value = mq?.matches ?? false;
  }

  function lock() {
    if (lockedPage || typeof document === 'undefined') return;
    lockedPage = document.querySelector<HTMLElement>('.v2-page');
    lockedPage?.classList.add('v2-page--overlay-lock');
    prevHtmlOverflow = document.documentElement.style.overflow;
    prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
  }

  function unlock() {
    if (!lockedPage) return;
    lockedPage.classList.remove('v2-page--overlay-lock');
    lockedPage = null;
    document.documentElement.style.overflow = prevHtmlOverflow;
    document.body.style.overflow = prevBodyOverflow;
  }

  onMounted(() => {
    if (typeof window.matchMedia !== 'function') return;
    mq = window.matchMedia(NARROW_QUERY);
    sync();
    mq.addEventListener?.('change', sync);
  });

  onBeforeUnmount(() => {
    mq?.removeEventListener?.('change', sync);
    unlock();
  });

  watch([open, narrow], ([isOpen, isNarrow]) => {
    if (isOpen && isNarrow) lock();
    else unlock();
  });

  return { narrow };
}
