/** 路径卡片内联确认（删除 / 归档）的文案与焦点小工具：从 V2LearningPaths.vue 拆出，便于单测与控体积。 */
import type { PathCard } from './learningPathCardModel';

/** 删除确认里的「这条路径有多少内容」：只写数据里真有的量，单位用卡片既有口径（节课 / 阶段）。 */
export function buildDeletePathScaleText(card: Pick<PathCard, 'lessons' | 'stages'> | { lessons?: number; stages?: number }): string {
  const parts: string[] = [];
  if (typeof card.lessons === 'number' && card.lessons > 0) parts.push(`${card.lessons} 节课`);
  if ((card.stages ?? 0) > 0) parts.push(`${card.stages} 个阶段`);
  return parts.join(' · ');
}

/** 关闭确认后把焦点还给该卡片的 ⋯ 触发器（卡片仍在时）。 */
export function focusPathActionsTrigger(cardId: string): void {
  const trigger = Array.from(document.querySelectorAll<HTMLElement>('[data-path-actions-trigger]'))
    .find((el) => el.dataset.pathActionsTrigger === cardId);
  trigger?.focus({ preventScroll: true });
}

/** 卡片被移除（删除 / 归档成功）后：焦点落到原位置的下一条路径 ⋯；没有卡片时落到页面标题。 */
export function focusAfterPathRemoved(visibleIndex: number): void {
  const triggers = Array.from(document.querySelectorAll<HTMLElement>('[data-path-actions-trigger]'));
  if (triggers.length) {
    const next = triggers[Math.min(Math.max(visibleIndex, 0), triggers.length - 1)];
    next?.focus({ preventScroll: true });
    return;
  }
  const fallback = document.querySelector<HTMLElement>('.paths__new-goal, .paths__head h1')
    ?? document.querySelector<HTMLElement>('.paths__main');
  if (!fallback) return;
  fallback.setAttribute('tabindex', '-1');
  fallback.focus({ preventScroll: true });
}
