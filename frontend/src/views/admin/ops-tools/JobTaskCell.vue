<template>
  <!-- 任务单元格（SYS-06，2027-01-01）：类型 + 短 ID + 复制按钮同排单行，行高从 66px 收到 ~44px；
       短 ID 仍以 title 保留完整值，复制按钮把完整 ID 写入剪贴板（非安全上下文自动回退 execCommand）。 -->
  <div class="ot-job">
    <span class="ot-job__type mono" :title="row.jobType">{{ row.jobType }}</span>
    <span class="ot-job__id mono" :title="row.id">{{ shortId(row.id) }}</span>
    <button
      type="button"
      class="ot-job__copy mk-link"
      :title="`复制完整任务 ID：${row.id}`"
      :aria-label="`复制任务 ID ${row.id}`"
      @click.stop="copyId"
    >{{ copied ? '已复制' : '复制 ID' }}</button>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import type { AdminBackgroundJobRow } from '@/api/adminApi'
import { shortId } from '../live'
import { copyText } from '@/utils/clipboard'
import { toast } from '@/utils/toast'

const props = defineProps<{ row: AdminBackgroundJobRow }>()
const copied = ref(false)
let resetTimer: ReturnType<typeof setTimeout> | null = null

async function copyId(): Promise<void> {
  const ok = await copyText(String(props.row.id || ''))
  if (!ok) {
    toast.error('复制失败，请手动选择任务 ID 复制')
    return
  }
  copied.value = true
  toast.success('已复制任务 ID：' + props.row.id)
  if (resetTimer) clearTimeout(resetTimer)
  resetTimer = setTimeout(() => { copied.value = false }, 1600)
}

onBeforeUnmount(() => { if (resetTimer) clearTimeout(resetTimer) })
</script>

<style scoped>
.ot-job { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ot-job__type {
  flex: 0 1 auto;
  min-width: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ot-job__id { flex: none; font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; }
.ot-job__copy {
  flex: none;
  padding: 2px 4px;
  font-size: var(--mk-fs-micro);
  white-space: nowrap;
}
</style>
