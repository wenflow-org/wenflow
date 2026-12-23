<template>
  <!-- 编辑故事（P2-2 前端化：PUT /:id/stories/:storyIndex） -->
  <Teleport to="body">
  <div v-if="vp.editStoryOpen" ref="storyMaskRef" class="mk-modal">
    <div ref="storyPanelRef" class="mk-modal__panel mk-modal__panel--wide" role="dialog" aria-label="编辑故事">
      <div class="mk-modal__head">
        <h3 class="mk-modal__title">编辑故事 · {{ vp.editStoryForm.title || `故事 ${(vp.editStoryIndex ?? 0) + 1}` }}</h3>
        <button type="button" class="mk-modal__close" aria-label="关闭" @click="vp.editStoryOpen = false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </div>
      <div class="mk-modal__body">
        <label class="mk-field">
          <span class="mk-field__label">标题</span>
          <input v-model="vp.editStoryForm.title" class="mk-field__input" placeholder="故事标题（启动实验时展示）" />
        </label>
        <label class="mk-field">
          <span class="mk-field__label">场景</span>
          <textarea v-model="vp.editStoryForm.storyOutline" class="mk-field__textarea" rows="3" placeholder="故事发生场景：时间、处境、触发的事件"></textarea>
        </label>
        <label class="mk-field">
          <span class="mk-field__label">触发事件</span>
          <input v-model="vp.editStoryForm.storyTriggerEvent" class="mk-field__input" placeholder="运行开始时描述给学习者的可见开场事件" />
        </label>
        <label class="mk-field">
          <span class="mk-field__label">可见开场</span>
          <textarea v-model="vp.editStoryForm.visibleOpening" class="mk-field__textarea" rows="3" placeholder="学习者可见的开场白"></textarea>
        </label>
        <label class="mk-field">
          <span class="mk-field__label">对抗点（每行一条）</span>
          <textarea v-model="vp.editStoryForm.pressurePoints" class="mk-field__textarea" rows="3" placeholder="压力点列表：每条一行"></textarea>
        </label>
        <div class="vp-pk">
          <span class="mk-field__label">问题知识</span>
          <label class="mk-field">
            <span class="mk-field__label">领域熟悉度</span>
            <MkSelect
              v-model="vp.editStoryForm.problemKnowledge.domainFamiliarity"
              :options="DOMAIN_FAMILIARITY_OPTIONS"
              aria-label="领域熟悉度"
              block
            />
          </label>
          <label class="mk-field">
            <span class="mk-field__label">已知概念（逗号分隔）</span>
            <input v-model="vp.editStoryForm.problemKnowledge.knownConcepts" class="mk-field__input" />
          </label>
          <label class="mk-field">
            <span class="mk-field__label">易混淆概念（逗号分隔）</span>
            <input v-model="vp.editStoryForm.problemKnowledge.struggleConcepts" class="mk-field__input" />
          </label>
          <label class="mk-field">
            <span class="mk-field__label">隐藏盲区（逗号分隔，学习者不自知）</span>
            <input v-model="vp.editStoryForm.problemKnowledge.hiddenGaps" class="mk-field__input" />
          </label>
          <label class="mk-field">
            <span class="mk-field__label">自我评估</span>
            <input v-model="vp.editStoryForm.problemKnowledge.selfAssessment" class="mk-field__input" />
          </label>
        </div>
        <!-- 本故事单独预算：只覆盖当前故事，优先于默认运行预算；留空字段沿用默认值 -->
        <div class="vp-pk">
          <span class="mk-field__label">本故事单独预算</span>
          <p class="vp-pk__hint">只对当前故事生效，优先于「默认预算」；留空字段沿用默认运行预算。故事可单独覆盖单步重试与单次调用上限。</p>
          <label class="mk-field" :class="{ 'mk-field--error': vp.storyBudgetErrors.maxRetriesPerStep }">
            <span class="mk-field__label">单步最大重试</span>
            <input v-model="vp.editStoryForm.budget.maxRetriesPerStep" type="number" min="1" max="20" class="mk-field__input" placeholder="留空用默认预算（默认 8）" />
            <span v-if="vp.storyBudgetErrors.maxRetriesPerStep" class="mk-field__err">{{ vp.storyBudgetErrors.maxRetriesPerStep }}</span>
          </label>
          <label class="mk-field" :class="{ 'mk-field--error': vp.storyBudgetErrors.maxRetriesTotal }">
            <span class="mk-field__label">{{ BUDGET_TOTAL_LABEL }}</span>
            <input v-model="vp.editStoryForm.budget.maxRetriesTotal" type="number" min="1" max="1000" class="mk-field__input" placeholder="留空用默认预算（默认 600）" />
            <span v-if="vp.storyBudgetErrors.maxRetriesTotal" class="mk-field__err">{{ vp.storyBudgetErrors.maxRetriesTotal }}</span>
            <span class="mk-field__hint">本故事单次运行累计 AI 调用（含重试）达到上限即停止</span>
          </label>
        </div>
      </div>
      <div class="mk-modal__foot">
        <button type="button" class="mk-btn" @click="vp.editStoryOpen = false">取消</button>
        <button type="button" class="mk-btn mk-btn--primary" :disabled="vp.storySaving" @click="vp.saveStory()">
          {{ vp.storySaving ? '保存中…' : '保存故事' }}
        </button>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<script setup lang="ts">
/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「编辑故事」弹窗的 DOM 与遮罩/Esc/焦点管理；回填数据与保存动作
 * 由 useVirtualProfileStories 单实例提供（vp 控制器）。DOM 结构与 class 与拆分前逐字一致
 * （样式随区块一并迁入，避免父级 scoped 选择器失效）。
 */
import { computed, reactive, ref } from 'vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import { useEscape } from '../useEscape'
import { useOverlay, useMaskClose } from '../useOverlay'
import { BUDGET_TOTAL_LABEL, DOMAIN_FAMILIARITY_OPTIONS } from './constants'
import type { useVirtualProfileStories } from '@/composables/admin/useVirtualProfileStories'

export type EditStoryModalController = ReturnType<typeof useVirtualProfileStories>

const props = defineProps<{ vp: EditStoryModalController }>()
/** 控制器里的 ref 在模板中按值使用（reactive 顶层解包），state 仍只有主 SFC 一份 */
const vp = reactive(props.vp)

const storyPanelRef = ref<HTMLElement | null>(null)
const storyMaskRef = ref<HTMLElement | null>(null)
useEscape(() => vp.editStoryOpen, () => { if (!vp.storySaving) vp.editStoryOpen = false })
useOverlay(computed(() => vp.editStoryOpen), storyPanelRef)
useMaskClose(storyMaskRef, () => { if (!vp.storySaving) vp.editStoryOpen = false })
</script>

<style scoped>
/* 故事编辑弹窗：宽面板 + 问题知识分区（P2-2）；宽度随全站 .mk-modal__panel--wide token */
.vp-pk {
  display: grid;
  gap: var(--wf-space-2);
  padding: 12px 14px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  background: var(--mk-surface-2);
}
.vp-pk > .mk-field__label { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 700; }
.vp-pk__hint { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-muted); }
.vp-pk .mk-field { margin-bottom: 0; }
</style>
