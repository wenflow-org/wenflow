import { nextTick } from 'vue';

/**
 * 引导页步骤可感知（PUB-14）：
 * Transition out-in 的 enter 结束后把焦点交给新步骤标题（h1），读屏立即播报新步骤；
 * 标题临时加 tabindex="-1"（不进入 Tab 顺序）。
 */
export function useOnboardingStepA11y() {
  async function onStepEntered() {
    await nextTick();
    const title = document.querySelector<HTMLElement>('.ob__title');
    if (!title) return;
    title.setAttribute('tabindex', '-1');
    title.focus({ preventScroll: true });
  }
  return { onStepEntered };
}
