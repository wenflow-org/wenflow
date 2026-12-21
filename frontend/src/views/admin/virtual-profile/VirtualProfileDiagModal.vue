<template>
  <!-- 场景诊断（#73）：从故事行内折叠区迁出。列表每行都挂一块「高级诊断 + 原始 JSON」，
       一条故事占三四行高，读起来像调试面板；诊断属于低频深看，收进弹窗。 -->
  <Teleport to="body">
  <div v-if="vp.diagStoryOpen" ref="diagMaskRef" class="mk-modal">
    <div ref="diagPanelRef" class="mk-modal__panel mk-modal__panel--wide" role="dialog" aria-label="场景诊断">
      <div class="mk-modal__head">
        <h3 class="mk-modal__title">场景诊断 · {{ vp.diagStory?.title || '故事' }}</h3>
        <button type="button" class="mk-modal__close" aria-label="关闭" @click="vp.diagStoryOpen = false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </div>
      <div class="mk-modal__body">
        <div v-if="vp.diagStory" class="vp-diag">
          <p v-if="vp.diagStory.misdiagnosis"><b>易误诊</b>{{ vp.diagStory.misdiagnosis }}</p>
          <p v-if="vp.diagStory.hiddenDetails?.length"><b>隐藏细节</b>{{ vp.diagStory.hiddenDetails.join(' · ') }}</p>
          <p v-if="vp.diagStory.behaviorHooks?.length"><b>行为钩子</b>{{ vp.diagStory.behaviorHooks.join(' · ') }}</p>
          <details v-if="hasDiagRaw(vp.diagStory)" class="vp-diag__raw">
            <summary>目标种子与披露计划（原始结构）</summary>
            <pre v-if="vp.diagStory.goalSeed && Object.keys(vp.diagStory.goalSeed).length">{{ JSON.stringify(vp.diagStory.goalSeed, null, 2) }}</pre>
            <pre v-if="vp.diagStory.disclosurePlan && Object.keys(vp.diagStory.disclosurePlan).length">{{ JSON.stringify(vp.diagStory.disclosurePlan, null, 2) }}</pre>
          </details>
        </div>
      </div>
      <div class="mk-modal__foot">
        <button type="button" class="mk-btn" @click="vp.diagStoryOpen = false">关闭</button>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<script setup lang="ts">
/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「场景诊断」弹窗的 DOM 与遮罩/Esc/焦点管理；选中的故事对象由
 * useVirtualProfileStories 单实例提供（vp 控制器）。DOM 结构与 class 与拆分前逐字一致。
 */
import { computed, reactive, ref } from 'vue'
import { useEscape } from '../useEscape'
import { useOverlay, useMaskClose } from '../useOverlay'
import { hasDiagRaw } from './format'
import type { useVirtualProfileStories } from '@/composables/admin/useVirtualProfileStories'

export type DiagModalController = ReturnType<typeof useVirtualProfileStories>

const props = defineProps<{ vp: DiagModalController }>()
/** 控制器里的 ref 在模板中按值使用（reactive 顶层解包），state 仍只有主 SFC 一份 */
const vp = reactive(props.vp)

const diagPanelRef = ref<HTMLElement | null>(null)
const diagMaskRef = ref<HTMLElement | null>(null)
useEscape(() => vp.diagStoryOpen, () => { vp.diagStoryOpen = false })
useOverlay(computed(() => vp.diagStoryOpen), diagPanelRef)
useMaskClose(diagMaskRef, () => { vp.diagStoryOpen = false })
</script>

<style scoped>
/* ===== 场景诊断弹窗（原故事行内折叠区迁出） ===== */
.vp-diag {
  display: grid;
  gap: var(--wf-space-2);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.6;
}
.vp-diag p { margin: 0; }
.vp-diag b { margin-right: 6px; color: var(--mk-ink); }
.vp-diag__raw > summary {
  cursor: pointer;
  color: var(--mk-faint);
  font-weight: 600;
  width: fit-content;
}
.vp-diag__raw pre {
  margin: 6px 0 0;
  padding: 8px 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface-2);
  font-family: var(--mk-mono);
  font-size: var(--mk-fs-micro);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 220px;
  overflow: auto;
}
</style>
