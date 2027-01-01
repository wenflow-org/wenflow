<template>
  <!-- 窄屏知识图谱说明条（2027-01-01 HOME-01/06）：
       autoFocus = 首屏自动聚焦了一条在学路径，给出切回全部路径的出口；
       denseAll  = 用户主动看「全部路径」全景，手机屏只显示节点分布时给出解释。 -->
  <p v-if="notice" class="km__autofocus" role="status">
    <span>已先聚焦一条在学路径，可在下方下拉切换</span>
    <button type="button" class="km__autofocus-btn" @click="emit('show-all')">查看全部路径（{{ notice.total }} 个概念）</button>
  </p>
  <p v-else-if="denseAll" class="km__autofocus km__autofocus--hint" role="status">
    <span>当前是全部路径全景（{{ total }} 个概念），手机屏上只显示节点分布；可在下方下拉选择单条路径查看名称。</span>
  </p>
</template>

<script setup lang="ts">
import type { AutoFocusNotice } from './useKnowledgeMapAutoFocus'

defineProps<{
  notice: AutoFocusNotice | null
  denseAll: boolean
  total: number
}>()
const emit = defineEmits<{ (e: 'show-all'): void }>()
</script>
