<template>
    <Teleport to="body">
      <div v-if="rawOpen" ref="rawMaskRef" class="mk-modal">
        <div ref="rawPanelRef" class="mk-modal__panel mk-modal__panel--wide cp-rawview" role="dialog" aria-modal="true" aria-label="原始会话数据">
          <div class="mk-modal__head">
            <div class="cp-rawview__head">
              <h2 class="mk-modal__title">原始会话数据</h2>
              <span class="cp-rawview__meta mono">{{ rawJsonLength.toLocaleString('zh-CN') }} 字符</span>
            </div>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeRaw"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
          </div>
          <div class="mk-modal__body">
            <pre class="cp-rawview__pre">{{ rawJsonFull }}</pre>
          </div>
          <div class="mk-modal__foot">
            <!-- 关闭只在页头 ✕（2026-12-09 抽屉审计）：底栏只留这层唯一的主操作。 -->
            <button type="button" class="mk-btn mk-btn--primary" @click="copyRawJson">复制完整 JSON</button>
          </div>
        </div>
      </div>
    </Teleport>
</template>

<script setup lang="ts">
/**
 * 原始会话数据弹层（从 SessionCockpit.vue 拆出，职责边界）：
 * 整包 JSON 预览 + 复制；开合四件套（Esc / 遮罩 / 焦点陷阱 / 滚动锁）随 DOM 一起在本组件内接入。
 */
import { computed, ref } from 'vue'
import { useOverlay, useMaskClose } from '@/views/admin/useOverlay'
import { useEscape } from '@/views/admin/useEscape'

const props = defineProps<{
  rawOpen: boolean
  rawJsonFull: string
  rawJsonLength: number
  closeRaw: () => void
  copyRawJson: () => void
}>()

const rawMaskRef = ref<HTMLElement | null>(null)
const rawPanelRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => props.rawOpen), rawPanelRef)
useMaskClose(rawMaskRef, () => props.closeRaw())
useEscape(() => props.rawOpen, () => props.closeRaw())
</script>

<style scoped>
/* Raw data */
/* 原始数据弹层（2026-11-30）：入口从每页签底部的数据包横条收进页头，弹层放宽加高——
   15,000+ 字符的整包 JSON 在旧 900px / 33 行窗口里只能看几行。 */
/* 2026-12-18 390 走查：96vw 会越过 .mk-modal 的 20px 内衬（374.4 > 350）→ 按可用宽 100% 取上限。 */
.cp-rawview.mk-modal__panel { width: min(1120px, 100%); }
.cp-rawview .mk-modal__body { min-height: 0; display: flex; }
.cp-rawview__head { display: flex; align-items: baseline; gap: var(--wf-space-2); min-width: 0; }
.cp-rawview__meta { color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.cp-rawview__pre {
  margin: 0; padding: 12px; border-radius: var(--wf-radius-sm); background: var(--mk-code-bg); color: var(--mk-code-fg);
  /* 不折行（pre）：pre-wrap + break-all 会把超长字符串从第 0 列接着排，JSON 的缩进层级
     因此整段失真——排查时最需要的正是层级。超长行走横向滚动。
     上限取行高（10.5×1.6=16.8px）的整数倍，避免最后一行被下缘横向切成半截字；
     scrollbar-width: auto 让「下面还有」有可见的滚动条，而不是像内容到此为止。 */
  font: 11px/1.65 var(--mk-mono);
  flex: 1;
  max-height: 62vh;
  overflow: auto;
  white-space: pre;
  scrollbar-width: auto;
  overscroll-behavior: contain;
}

/* 终局评估样式已随裁判独立面移除（2026-09-27） */

</style>
