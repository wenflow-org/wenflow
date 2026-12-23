<template>
  <!-- 阶段页签内的统一空态：与目标页签同一套 MkEmptyState 解剖（图标盘 + 标题 + 一句为什么），
       吃掉卡片剩余高度并居中；不再各页签手写一组小字。 -->
  <div class="cp-emptyfill">
    <MkEmptyState
      :title="title"
      :description="description"
      :tone="tone"
      :action-text="actionText"
      @action="$emit('action')"
    />
  </div>
</template>

<script setup lang="ts">
import MkEmptyState from '@/components/mk/MkEmptyState.vue'

withDefaults(defineProps<{
  title: string
  description?: string
  tone?: 'neutral' | 'error'
  actionText?: string
}>(), {
  description: '',
  tone: 'neutral',
  actionText: '',
})

defineEmits<{ action: [] }>()
</script>

<style scoped>
/* 2026-12-18 用户走查：空数据页签的空态设计不对——此前路径/学习/总结各自手写 cp-none / cp-stage-empty，
   与目标页的 MkEmptyState（图标盘+标题+说明、居中）不是一套；统一收进这里。 */
.cp-emptyfill {
  flex: 1 1 auto;
  display: grid;
  place-content: center;
  min-height: 240px;
}
</style>
