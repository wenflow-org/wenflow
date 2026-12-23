<template>
  <!-- 编辑画像 -->
  <Teleport to="body">
  <div v-if="vp.editOpen" ref="maskRef" class="mk-modal">
    <div ref="panelRef" class="mk-modal__panel" role="dialog" aria-label="编辑画像">
      <div class="mk-modal__head">
        <h3 class="mk-modal__title">编辑画像</h3>
        <button type="button" class="mk-modal__close" aria-label="关闭" @click="vp.editOpen = false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </div>
      <div class="mk-modal__body">
        <label class="mk-field" :class="{ 'mk-field--error': vp.editErrors.name }">
          <span class="mk-field__label">名称</span>
          <input v-model="vp.editForm.name" class="mk-field__input" />
          <span v-if="vp.editErrors.name" class="mk-field__err">{{ vp.editErrors.name }}</span>
        </label>
        <label class="mk-field">
          <span class="mk-field__label">长期倾向（可选，非故事目标）</span>
          <input v-model="vp.editForm.goal" class="mk-field__input" placeholder="留空则沿用故事的学习需求" />
        </label>
        <label class="mk-field">
          <span class="mk-field__label">知识水平</span>
          <MkSelect
            v-model="vp.editForm.level"
            :options="LEVEL_OPTIONS"
            aria-label="知识水平"
            block
          />
        </label>
        <label class="mk-field">
          <span class="mk-field__label">故事 / 备注</span>
          <textarea v-model="vp.editForm.notes" class="mk-field__textarea" rows="4"></textarea>
        </label>
      </div>
      <div class="mk-modal__foot">
        <button type="button" class="mk-btn" @click="vp.editOpen = false">取消</button>
        <button type="button" class="mk-btn mk-btn--primary" :disabled="vp.saving" @click="vp.saveProfile()">
          {{ vp.saving ? '保存中…' : '保存' }}
        </button>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<script setup lang="ts">
/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「编辑画像」弹窗的 DOM 与遮罩/Esc/焦点管理；表单数据与保存动作
 * 由 useVirtualProfilePersona 单实例提供（vp 控制器）。DOM 结构与 class 与拆分前逐字一致。
 */
import { computed, reactive, ref } from 'vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import { useEscape } from '../useEscape'
import { useOverlay, useMaskClose } from '../useOverlay'
import { LEVEL_OPTIONS } from './constants'
import type { useVirtualProfilePersona } from '@/composables/admin/useVirtualProfilePersona'

export type EditProfileModalController = ReturnType<typeof useVirtualProfilePersona>

const props = defineProps<{ vp: EditProfileModalController }>()
/** 控制器里的 ref 在模板中按值使用（reactive 顶层解包），state 仍只有主 SFC 一份 */
const vp = reactive(props.vp)

const panelRef = ref<HTMLElement | null>(null)
const maskRef = ref<HTMLElement | null>(null)
useEscape(() => vp.editOpen, () => { vp.editOpen = false })
useOverlay(computed(() => vp.editOpen), panelRef)
useMaskClose(maskRef, () => { vp.editOpen = false })
</script>
