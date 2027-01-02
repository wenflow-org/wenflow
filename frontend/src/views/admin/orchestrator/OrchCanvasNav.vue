<template>
  <div v-if="overflow" class="orch-canvas-nav" role="group" aria-label="管线画布横向滚动">
    <span class="orch-canvas-nav__hint">左右滑动查看完整管线（{{ stagesHint }}）</span>
    <div class="orch-canvas-nav__btns">
      <button type="button" class="mk-btn mk-btn--sm" :disabled="atStart" aria-label="向左滚动管线" title="向左滚动" @click="scrollBy(-1)">‹</button>
      <button type="button" class="mk-btn mk-btn--sm" :disabled="atEnd" aria-label="向右滚动管线" title="向右滚动" @click="scrollBy(1)">›</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

/**
 * 管线画布横向滚动提示（SIM-03）：窄屏画布只能显示一部分阶段，
 * 此前既无提示、内容又因 flex 居中溢出到左侧不可达。现在：
 *  - 挂载/尺寸变化时把画布滚回最左（从「学习者」起点读起）；
 *  - 仅在真实溢出时显示「左右滑动」文案 + 左右按钮；
 *  - 按钮随滚动位置启用/禁用。
 */
const props = defineProps<{ canvasEl?: HTMLElement | null; stagesHint?: string }>()

const overflow = ref(false)
const atStart = ref(true)
const atEnd = ref(false)
let bound: HTMLElement | null = null
let ro: ResizeObserver | null = null
let timer: ReturnType<typeof setTimeout> | null = null

function measure(): void {
  const el = props.canvasEl
  if (!el) {
    overflow.value = false
    return
  }
  overflow.value = el.scrollWidth > el.clientWidth + 4
  atStart.value = el.scrollLeft <= 2
  atEnd.value = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2
}

function bind(el: HTMLElement | null): void {
  if (bound) bound.removeEventListener('scroll', measure)
  if (ro) { ro.disconnect(); ro = null }
  bound = el
  if (!el) { overflow.value = false; return }
  el.addEventListener('scroll', measure, { passive: true })
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(measure)
    ro.observe(el)
  }
  // 首次进入/窄屏重建时从最左开始，起点「学习者」不被裁掉
  el.scrollLeft = 0
  measure()
}

watch(() => props.canvasEl, (el) => bind(el ?? null), { flush: 'post' })
onMounted(() => bind(props.canvasEl ?? null))
onBeforeUnmount(() => {
  if (bound) bound.removeEventListener('scroll', measure)
  if (ro) ro.disconnect()
  if (timer) clearTimeout(timer)
})

function scrollBy(dir: number): void {
  const el = props.canvasEl
  if (!el) return
  const step = Math.max(180, Math.round(el.clientWidth * 0.8))
  if (typeof el.scrollBy === 'function') el.scrollBy({ left: dir * step, behavior: 'smooth' })
  else el.scrollLeft += dir * step
  if (timer) clearTimeout(timer)
  timer = setTimeout(measure, 380)
}
</script>
