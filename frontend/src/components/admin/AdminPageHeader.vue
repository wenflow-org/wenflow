<template>
  <MkPageHead :title="title" :sub="sub" :hint="hint">
    <template v-if="$slots.actions" #actions>
      <slot name="actions" />
    </template>
  </MkPageHead>
</template>

<script setup lang="ts">
/**
 * 后台页头唯一入口（2026-12-01 全站收敛）：
 * 页面不要直接引 MkPageHead；标题、口径副文、右侧动作区都走这里，
 * 保证筛选/刷新/导出的位置与字重一致。
 */
import MkPageHead from '@/components/mk/MkPageHead.vue'

defineProps<{ title: string; sub?: string; hint?: string }>()
</script>
