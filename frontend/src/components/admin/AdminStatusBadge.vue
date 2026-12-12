<template>
  <span
    class="mk-badge admin-status-badge"
    :class="[toneClass, `admin-status-badge--${tone}`]"
    :title="title || undefined"
  >
    <span v-if="dot" class="admin-status-badge__dot" aria-hidden="true"></span>
    <slot>{{ label }}</slot>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'

/**
 * 后台状态徽标唯一入口（2026-12-01 收敛）：
 * 只允许 neutral / info / success / warning / danger 五种轻量语义；
 * 页面不得自行写实心绿/红背景来表达「正常/已上线」——正常态退回浅底，
 * 实心高饱和色只留给错误与主按钮。
 */
export type AdminStatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

const props = withDefaults(
  defineProps<{ tone?: AdminStatusTone; label?: string; title?: string; dot?: boolean }>(),
  { tone: 'neutral', label: '', title: '', dot: false }
)

const toneClass = computed(() => ({
  neutral: 'mk-badge--muted',
  info: 'mk-badge--info',
  success: 'mk-badge--ok',
  warning: 'mk-badge--warn',
  danger: 'mk-badge--bad',
})[props.tone])
</script>

<style scoped>
.admin-status-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  border-radius: var(--mk-radius-pill);
  font-weight: 600;
  white-space: nowrap;
}
.admin-status-badge__dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}
</style>
