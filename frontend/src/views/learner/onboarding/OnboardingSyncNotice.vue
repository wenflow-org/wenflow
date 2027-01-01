<template>
  <div class="ob-sync" role="alert">
    <span>引导进度同步失败（已保存在本机，下次进入时会自动重试）。</span>
    <button type="button" class="ob-sync__btn" :disabled="retrying" @click="$emit('retry')">{{ retrying ? '正在重试…' : '重试' }}</button>
  </div>
</template>

<script setup lang="ts">
defineProps<{ retrying: boolean }>();
defineEmits<{ retry: [] }>();
</script>

<style scoped>
/* PUB-02：回写失败提示（可停留、可重试；走红色语义条，不与步骤卡片抢层级） */
.ob-sync {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 6px 10px;
  margin-bottom: 14px;
  padding: 9px 12px;
  border-radius: var(--wf-radius-md);
  background: color-mix(in srgb, var(--red) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--red) 30%, transparent);
  color: var(--red-ink);
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 600;
  line-height: 1.5;
}
.ob-sync__btn {
  border: 0;
  background: none;
  padding: 4px 6px;
  border-radius: var(--wf-radius-sm);
  color: var(--blue-deep);
  font: inherit;
  font-weight: 800;
  cursor: pointer;
  text-decoration: underline;
}
.ob-sync__btn:disabled { opacity: 0.6; cursor: default; }
</style>
