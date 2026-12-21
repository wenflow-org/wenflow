<template>
  <span class="mk-hint">
    <slot />
    <button
      v-if="showEntry"
      type="button"
      class="mk-hint__btn"
      :aria-label="`${label}说明`"
      aria-haspopup="dialog"
      :aria-expanded="open ? 'true' : 'false'"
      @click.stop="open = true"
    >说明</button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="maskRef"
        class="mk-modal mk-hint-modal"
      >
        <div
          ref="panelRef"
          class="mk-modal__panel mk-hint__panel"
          role="dialog"
          :aria-label="`${label}说明`"
        >
          <header class="mk-modal__head">
            <h3 class="mk-modal__title">{{ label }}说明</h3>
            <button type="button" class="mk-modal__close" aria-label="关闭说明" @click="close"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
          </header>
          <div class="mk-modal__body mk-hint__body">
            <p class="mk-hint__text">{{ text }}</p>
          </div>
        </div>
      </div>
    </Teleport>
  </span>
</template>

<script setup lang="ts">
/**
 * 长口径「说明」入口（2026-12-01 P2）。
 *
 * 背景：管理端大量长口径只挂在原生 `title` 上，桌面 hover 可读，触屏不可达。
 * 这里保留原元素的 `title`（桌面行为不变），在触屏/窄屏额外给一枚「说明」入口，
 * 点开用弹层展示完整口径。默认只在文本超过 24 字时出现，短提示不占位置。
 *
 * 用法：
 *   <span :title="longText">LLM</span><MkHint :text="longText" label="模型注册表文件" />
 * 或把触发元素放进默认插槽：<MkHint :text="longText" label="…"><span>…</span></MkHint>
 */
import { computed, ref } from 'vue'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'

const props = withDefaults(defineProps<{
  text?: string | null
  /** 弹层标题前缀；最终标题为「{label}说明」 */
  label?: string
  /** 低于该长度不出现入口（默认 24 字） */
  minLength?: number
}>(), {
  text: '',
  label: '指标',
  minLength: 24,
})

const open = ref(false)
const maskRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const showEntry = computed(() => String(props.text || '').trim().length >= props.minLength)

useEscape(() => open.value, close)
useOverlay(computed(() => open.value), panelRef)
useMaskClose(maskRef, close)

function close() {
  open.value = false
}
</script>

<style scoped>
.mk-hint { display: inline-flex; align-items: center; gap: var(--wf-space-1); min-width: 0; }
/* 桌面已有原生 title；只在触屏/窄屏补可见入口 */
.mk-hint__btn {
  display: none;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--mk-blue-text, #2f6ae0);
  font: inherit;
  font-size: var(--mk-fs-micro, 12px);
  line-height: 1.4;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
  white-space: nowrap;
}
.mk-hint__btn:focus-visible { outline: 2px solid var(--mk-blue, #2f6ae0); outline-offset: 2px; border-radius: 2px; }
@media (max-width: 768px), (hover: none), (pointer: coarse) {
  .mk-hint__btn { display: inline-flex; }
}
/* 触控热区（2026-12-03 多分辨率走查 P2-3）：入口只有 24×17，手指点不中。
   入口本就只在触屏 / 窄屏出现，那里它落在卡头标题行内（上下都是 .mk-card__head，
   没有别的可点元素），纵向补内边距到 41px、负外边距抵消增量，文字位置与行高不变。 */
@media (max-width: 768px), (hover: none), (pointer: coarse) {
  .mk-hint__btn {
    padding-block: var(--mk-space-3);
    margin-block: calc(-1 * var(--mk-space-3));
  }
}
.mk-hint__panel {
  width: min(560px, calc(100vw - 32px));
  max-height: min(72dvh, 640px);
}
.mk-hint__body { overflow-y: auto; }
.mk-hint__text {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: var(--mk-fs-body, 14px);
  line-height: 1.7;
  color: var(--mk-ink);
}
</style>
