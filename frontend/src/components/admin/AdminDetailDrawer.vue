<template>
  <aside :id="id" class="admin-drawer">
    <div
      ref="panelEl"
      class="admin-drawer__panel"
      tabindex="-1"
      role="region"
      :aria-label="ariaLabel || title"
      :style="{ width }"
    >
      <header class="admin-drawer__head">
        <div class="admin-drawer__heading">
          <div v-if="$slots.eyebrow" class="admin-drawer__eyebrow">
            <slot name="eyebrow" />
          </div>
          <h3 class="admin-drawer__title" :title="title">{{ title }}</h3>
          <p v-if="$slots.subtitle" class="admin-drawer__sub">
            <slot name="subtitle" />
          </p>
        </div>
        <button type="button" class="admin-drawer__close" :aria-label="closeLabel" @click="emit('close')">✕</button>
      </header>
      <div class="admin-drawer__body">
        <slot />
      </div>
      <footer v-if="$slots.footer" class="admin-drawer__foot">
        <slot name="footer" />
      </footer>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'

/**
 * 后台统一右侧详情抽屉（2026-12-01 收敛）：
 * - 无遮罩，列表位置不动；桌面宽屏 clamp，窄屏铺满；
 * - 标题 + 可选眉标/副文 + 正文 + 底栏；Esc 由调用方通过 useEscape 关闭；
 * - 打开时焦点落到面板容器，调用方负责关闭后归还触发元素。
 * 页面不要再写行内展开长 JSON；详情一律进这里。
 */
withDefaults(
  defineProps<{
    id?: string
    title: string
    ariaLabel?: string
    closeLabel?: string
    width?: string
  }>(),
  { id: 'admin-detail-drawer', ariaLabel: '', closeLabel: '关闭详情', width: 'clamp(560px, 54vw, 1040px)' }
)

const emit = defineEmits<{ close: [] }>()
const panelEl = ref<HTMLElement | null>(null)

onMounted(() => panelEl.value?.focus({ preventScroll: true }))
</script>

<style scoped>
.admin-drawer {
  position: fixed;
  inset: 0;
  z-index: var(--mk-z-drawer);
  display: flex;
  justify-content: flex-end;
  padding: 12px;
  pointer-events: none;
}
.admin-drawer__panel {
  pointer-events: auto;
  max-width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  background: var(--mk-surface);
  border-radius: var(--mk-radius-xl);
  box-shadow: var(--mk-shadow-drawer);
  animation: admin-drawer-in var(--mk-dur) var(--mk-ease-out);
}
@keyframes admin-drawer-in {
  from { transform: translateX(28px); opacity: 0; }
  to { transform: none; opacity: 1; }
}
.admin-drawer__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px 12px;
  border-bottom: 1px solid var(--mk-line);
}
.admin-drawer__heading { min-width: 0; display: grid; gap: 4px; }
.admin-drawer__eyebrow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.admin-drawer__title {
  margin: 0;
  font-size: var(--mk-fs-emphasis);
  font-weight: 700;
  color: var(--mk-ink);
  overflow-wrap: anywhere;
}
.admin-drawer__sub {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.admin-drawer__close {
  flex: none;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--mk-radius-sm);
  background: var(--mk-drawer-close-bg);
  color: var(--mk-muted);
  cursor: pointer;
  font-size: var(--mk-fs-emphasis);
  line-height: 1;
}
.admin-drawer__close:hover { background: var(--mk-drawer-close-hover-bg); color: var(--mk-ink); }
.admin-drawer__body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 14px 18px;
  display: grid;
  gap: 14px;
  align-content: start;
}
.admin-drawer__foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 10px 18px;
  border-top: 1px solid var(--mk-line);
  background: var(--mk-surface);
}
</style>
