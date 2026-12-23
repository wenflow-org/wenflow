<template>
  <section class="payload-block">
    <header class="payload-block__head">
      <div class="payload-block__title">
        <span class="payload-block__label">{{ label }}</span>
        <!-- 瘦身标记只给一句轻提示；bytes / sha256 放 title，正文不再被包装字段占满 -->
        <span
          v-if="view.slim"
          class="payload-block__meta"
          :title="slimTitle"
        >已截断<span v-if="slimBytes"> · 原长 {{ slimBytes }}</span></span>
      </div>
      <div class="payload-block__actions">
        <div v-if="view.canToggle" class="payload-block__toggle" role="group" aria-label="负载显示格式">
          <button
            type="button"
            :aria-pressed="mode === 'text'"
            @click="mode = 'text'"
          >{{ view.parsed ? '格式化文本' : '尝试美化' }}</button>
          <button
            type="button"
            :aria-pressed="mode === 'raw'"
            @click="mode = 'raw'"
          >原始 JSON</button>
        </div>
        <button
          type="button"
          class="mk-link payload-block__copy"
          :title="mode === 'raw' ? '复制当前视图：原始 JSON' : `复制当前视图：${view.parsed ? '格式化文本' : '尝试美化'}`"
          @click="copy"
        >{{ copyState }}</button>
      </div>
    </header>
    <pre class="payload-block__body">{{ body || '（空）' }}</pre>
  </section>
</template>

<script setup lang="ts">
/**
 * 日志负载块（执行日志详情 / Trace 详情共用）：
 * - 识别遥测瘦身标记 `{__slim:true, bytes, sha256, head}`，正文直接渲染 head；
 * - 顶栏给「已截断 · 原长 10.5 KB」与复制，不再让包装字段占正文；
 * - 「格式化文本 / 原始 JSON」可切回存储原文，核对转义/摘要时不用另开工具。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { formatBytes, payloadView } from './payload-format'
import { copyText } from '@/utils/clipboard'

const props = defineProps<{
  label: string
  text: unknown
}>()

const mode = ref<'text' | 'raw'>('text')
const copyState = ref<'复制' | '已复制' | '复制失败'>('复制')
let copyTimer: ReturnType<typeof setTimeout> | null = null

const view = computed(() => payloadView(props.text))
const body = computed(() => (mode.value === 'raw' ? view.value.raw : view.value.text))
const slimBytes = computed(() => formatBytes(view.value.slim?.bytes))
const slimTitle = computed(() => {
  const slim = view.value.slim
  if (!slim) return ''
  const parts = [
    slim.bytes != null ? `原长 ${formatBytes(slim.bytes)}` : '',
    slim.sha256 ? `sha256 ${slim.sha256}` : ''
  ].filter(Boolean)
  return parts.join(' · ')
})

watch(
  () => props.text,
  () => {
    mode.value = 'text'
    copyState.value = '复制'
  }
)

async function copy() {
  const ok = await copyText(body.value)
  copyState.value = ok ? '已复制' : '复制失败'
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copyState.value = '复制' }, 1600)
}

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
})
</script>

<style scoped>
.payload-block { display: grid; gap: var(--wf-space-2); min-width: 0; }
.payload-block__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2) var(--wf-space-3);
  flex-wrap: wrap;
}
.payload-block__title { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.payload-block__label {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--mk-faint);
}
.payload-block__meta {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-amber);
  white-space: nowrap;
}
.payload-block__actions { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.payload-block__copy { font-size: var(--mk-fs-micro); white-space: nowrap; }
.payload-block__toggle {
  display: inline-flex;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  overflow: hidden;
}
.payload-block__toggle button {
  border: 0;
  background: transparent;
  color: var(--mk-muted);
  padding: 3px 8px;
  font: inherit;
  font-size: var(--mk-fs-micro);
  cursor: pointer;
  white-space: nowrap;
}
.payload-block__toggle button + button { border-left: 1px solid var(--mk-line); }
.payload-block__toggle button[aria-pressed='true'] {
  background: var(--mk-surface-3);
  color: var(--mk-ink);
  font-weight: 600;
}
.payload-block__toggle button:focus-visible { outline: none; box-shadow: var(--mk-focus-ring); }
.payload-block__body {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--wf-radius-sm);
  background: var(--mk-code-bg);
  color: var(--mk-code-fg);
  font: 11px/1.65 var(--mk-mono);
  /* 载荷区自己不再限高（2026-12-09 抽屉审计）：原先 max-height:340 + overflow:auto，
     而 Prompt 页签一屏叠 4 块（请求消息 / 模型原文 / 抽取 JSON / 归一化结果），
     加上抽屉正文自己那层滚动，就成了 5 层套娃——滚轮到底该滚哪一个全靠运气。
     现在只在**横向**兜底（长行不撑破抽屉），纵向交给抽屉正文单一滚动。 */
  overflow-x: auto;
  overscroll-behavior: contain;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
