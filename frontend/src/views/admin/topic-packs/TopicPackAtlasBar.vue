<template>
  <div v-if="atlas" class="tp-atlas-bar" role="status" aria-label="资料索引状态">
    <div class="tp-atlas-bar__main">
      <span class="mk-badge" :class="statusBadgeClass">{{ statusLabel }}</span>
      <span class="tp-atlas-bar__stat">摘要 {{ atlas.briefReadyCount }} / {{ atlas.totalDocs }}</span>
      <span class="tp-atlas-bar__sep" aria-hidden="true">·</span>
      <span class="tp-atlas-bar__stat">向量 {{ atlas.vectorReadyCount }} / {{ atlas.totalDocs }}</span>
      <span class="tp-atlas-bar__sep" aria-hidden="true">·</span>
      <span class="tp-atlas-bar__stat">聚类 {{ atlas.clusterCount }} 组</span>
      <span
        v-if="atlas.uncoveredScopeItems.length"
        class="tp-atlas-bar__warn"
        :title="`以下覆盖范围暂无资料支撑：${atlas.uncoveredScopeItems.join('、')}`"
      >
        缺口：{{ atlas.uncoveredScopeItems.join('、') }}
      </span>
    </div>
    <button
      type="button"
      class="mk-btn mk-btn--sm"
      :disabled="reindexing || atlas.totalDocs === 0"
      title="重新编译专题全景地图，并后台补齐缺失的文档摘要与向量索引"
      @click="$emit('reindex')"
    >
      {{ reindexing ? '重建中…' : '重建索引' }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { TopicPackAtlasSummary } from '@wenflow/contracts'

const props = defineProps<{
  atlas: TopicPackAtlasSummary | null | undefined
  reindexing?: boolean
}>()

defineEmits<{ (e: 'reindex'): void }>()

const statusLabel = computed(() => {
  const status = props.atlas?.status
  if (status === 'ready') return '索引就绪'
  if (status === 'indexing') return '后台索引中'
  return '部分就绪'
})

const statusBadgeClass = computed(() => {
  const status = props.atlas?.status
  if (status === 'ready') return 'mk-badge--ok'
  if (status === 'indexing') return 'mk-badge--info'
  return 'mk-badge--warn'
})
</script>

<style scoped>
.tp-atlas-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-3, 12px);
  padding: var(--wf-space-2, 8px) var(--wf-space-4, 16px);
  border-bottom: 1px solid var(--mk-line, rgba(0, 0, 0, 0.08));
  background: var(--mk-surface-subtle, rgba(0, 0, 0, 0.02));
  font-size: var(--mk-admin-fs-aux, 12px);
}
.tp-atlas-bar__main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wf-space-2, 8px);
  min-width: 0;
}
.tp-atlas-bar__stat {
  color: var(--mk-muted);
}
.tp-atlas-bar__sep {
  color: var(--mk-line-strong, rgba(0, 0, 0, 0.2));
}
.tp-atlas-bar__warn {
  color: var(--mk-warn-text, #9a6700);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 320px;
}
</style>
