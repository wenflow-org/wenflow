<template>
  <div class="tp-mainbar">
    <span class="tp-mainbar__label">主方向</span>
    <template v-if="ready">
      <code class="tp-mainbar__slug">{{ slug }}</code>
      <span class="tp-mainbar__desc">学习者新发起的会话默认归到这里</span>
      <button type="button" class="tp-mainbar__link" @click="emit('open')">打开主方向 <span aria-hidden="true">→</span></button>
    </template>
    <template v-else>
      <span class="tp-mainbar__none">未设置</span>
      <span class="tp-mainbar__desc">学习者端暂不启用方向</span>
      <details class="tp-main-help">
        <summary>如何设置</summary>
        <p>新建方向后，把它的标识填到部署配置 <code>DEFAULT_TOPIC_PACK_SLUG</code>，它就是全平台主方向。</p>
      </details>
    </template>
  </div>
</template>

<script setup lang="ts">
defineProps<{ ready: boolean; slug: string }>()
const emit = defineEmits<{ open: [] }>()
</script>

<style scoped>
.tp-mainbar {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 10px;
  min-height: 28px;
  color: var(--mk-muted);
  font-size: var(--mk-admin-fs-aux, 12px);
}
.tp-mainbar__label { color: var(--mk-ink); font-weight: 600; }
.tp-mainbar__slug {
  padding: 1px 6px;
  border: 1px solid var(--mk-line);
  border-radius: 6px;
  background: var(--mk-surface);
  color: var(--mk-ink);
  font-family: var(--mk-mono);
  font-size: var(--mk-admin-fs-aux, 12px);
}
.tp-mainbar__desc { color: var(--mk-muted); }
.tp-mainbar__none { color: var(--mk-amber); font-weight: 600; }
.tp-mainbar__link {
  margin-left: auto;
  padding: 2px 0;
  border: 0;
  background: none;
  color: var(--mk-blue-text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.tp-mainbar__link:hover { text-decoration: underline; }
.tp-main-help { font-size: var(--mk-admin-fs-aux, 12px); }
.tp-main-help > summary { width: fit-content; cursor: pointer; font-weight: 600; }
.tp-main-help > p { margin: 4px 0 0; }
.tp-main-help code { font-family: var(--mk-mono); }
</style>
