<template>
  <section class="mk-kpi-grid admin-kpi-strip" :aria-label="label" :aria-busy="busy || undefined">
    <slot />
  </section>
</template>

<script setup lang="ts">
/**
 * 后台 KPI 读数带唯一入口：统一 section.mk-kpi-grid 与可访问名。
 * 页面不要再手写 `<section class="mk-kpi-grid">`，否则四卡/五卡的间距与读屏标签会再次分叉。
 */
withDefaults(defineProps<{ label: string; busy?: boolean }>(), { busy: false })
</script>
