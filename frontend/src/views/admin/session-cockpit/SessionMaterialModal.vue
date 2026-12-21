<template>
    <Teleport to="body">
      <div v-if="materialView" ref="materialMaskRef" class="mk-modal" :class="{ 'cp-matview-mask--drawer': materialView.drawer }">
        <div ref="materialPanelRef" class="mk-modal__panel cp-matview" :class="{ 'cp-matview--drawer': materialView.drawer }" role="dialog" aria-modal="true" aria-label="资料全文">
          <div class="mk-modal__head">
            <div class="cp-matview__head">
              <h2 class="mk-modal__title" :title="materialView.name">{{ materialView.name }}</h2>
              <span v-if="materialView.sectionTitle" class="cp-matview__meta">命中章节：{{ materialView.sectionTitle }}</span>
              <span v-if="materialView.sizeText" class="cp-matview__meta mono">{{ materialView.sizeText }}</span>
            </div>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeMaterialView"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
          </div>
          <div class="mk-modal__body">
            <p v-if="materialView.loading" class="cp-none">正在读取全文…</p>
            <p v-else-if="materialView.error" class="cp-degrade">
              {{ materialView.error }}
              <button type="button" class="mk-link" @click="retryMaterialView">重试</button>
            </p>
            <template v-else>
              <pre class="cp-matview__text">{{ materialView.markdown }}</pre>
              <p v-if="materialView.truncated" class="cp-matview__trunc">{{ MATERIAL_TRUNC_NOTE }}</p>
            </template>
          </div>
          <!-- 页脚关闭撤掉（2026-12-09 抽屉审计）：页头 ✕ 已经在，底栏再来一枚是
               同一动作的第二处摆法（本例页脚只有这一枚，等于一条空条）。 -->
        </div>
      </div>
    </Teleport>
</template>

<script setup lang="ts">
/**
 * 资料全文弹层（从 SessionCockpit.vue 拆出，职责边界）：
 * 长文预览 / 读取失败重试 / 截断提示；开合四件套随 DOM 在本组件内接入。
 */
import { computed, ref } from 'vue'
import { useOverlay, useMaskClose } from '@/views/admin/useOverlay'
import { useEscape } from '@/views/admin/useEscape'

interface MaterialViewState {
  id: string
  name: string
  sizeText: string
  sectionTitle: string
  drawer: boolean
  loading: boolean
  error: string
  markdown: string
  truncated: boolean
}

const props = defineProps<{
  materialView: MaterialViewState | null
  closeMaterialView: () => void
  retryMaterialView: () => void
}>()

const MATERIAL_TRUNC_NOTE = '全文超长，仅展示前 20 万字。完整正文仍在服务端存档。'

const materialMaskRef = ref<HTMLElement | null>(null)
const materialPanelRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => !!props.materialView), materialPanelRef)
useMaskClose(materialMaskRef, () => props.closeMaterialView())
useEscape(() => !!props.materialView, () => props.closeMaterialView())
</script>

<style scoped>
/* ===== 资料全文弹层：宽面板读长文（共享 .mk-modal 外壳，只调宽度变量与正文排版） ===== */
.cp-matview { --mk-modal-w: min(880px, 94vw); }
/* 路径页资料预览走右侧抽屉：不打断阶段树/引用列表的上下文。
   宽度取抽屉阶梯的 md 档（2026-12-09 抽屉审计），不再在本处写 620 字面量。 */
.cp-matview-mask--drawer { place-items: stretch end; padding: 0; }
.cp-matview--drawer {
  width: var(--mk-drawer-w-md, 640px);
  max-width: 100vw;
  height: 100vh;
  height: 100dvh;
  max-height: none;
  border-radius: 0;
  animation: mk-drawer-in var(--wf-duration-normal) var(--wf-ease-out);
}
.cp-matview__head { display: flex; align-items: baseline; gap: var(--wf-space-2); min-width: 0; }
.cp-matview__head .mk-modal__title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cp-matview__meta { flex: none; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cp-matview__text {
  margin: 0; font-size: var(--mk-fs-micro); line-height: 1.8; color: var(--mk-ink);
  font-family: var(--mk-mono); white-space: pre-wrap; overflow-wrap: anywhere;
}
.cp-matview__trunc { margin: 10px 0 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
</style>
