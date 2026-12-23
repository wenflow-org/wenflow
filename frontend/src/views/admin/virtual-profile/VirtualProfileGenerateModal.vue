<template>
  <!-- 生成故事（2026-10-24 用户「生成故事做的太简单」）：样本 / 方向 / 数量收进一个面板。
       此前只有工具栏一颗按钮 + 两个样本 pill，方向与数量都不可选，生成结果差异只能靠重试。 -->
  <Teleport to="body">
  <div v-if="vp.genOpen" ref="genMaskRef" class="mk-modal">
    <div ref="genPanelRef" class="mk-modal__panel" role="dialog" aria-label="生成故事">
      <div class="mk-modal__head">
        <h3 class="mk-modal__title">生成故事</h3>
        <button type="button" class="mk-modal__close" aria-label="关闭" :disabled="vp.genBusy" @click="vp.genOpen = false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </div>
      <div class="mk-modal__body">
        <!-- 只留「生成依据」这一条会改变判断的事实；「生成后进入故事池、可立即运行」
             是生成完成后一眼可见的结果，不再预言（2026-10-29 冗余副文审计） -->
        <p class="vp-gen__intro">基于「{{ d?.name }}」的画像、最近运行与学习记忆生成。</p>

        <div class="vp-gen__group" role="radiogroup" aria-label="故事样本">
          <span class="mk-field__label">故事样本</span>
          <div class="vp-gen__cards">
            <button
              type="button"
              role="radio"
              :aria-checked="vp.genForm.sampleType === 'general'"
              class="vp-gen__card"
              :class="{ 'is-active': vp.genForm.sampleType === 'general' }"
              @click="vp.genForm.sampleType = 'general'"
            >
              <strong>通用</strong>
              <span>按画像自由生成，工作、生活、学习情境都可能出现</span>
            </button>
            <button
              type="button"
              role="radio"
              :aria-checked="vp.genForm.sampleType === 'student'"
              class="vp-gen__card"
              :class="{ 'is-active': vp.genForm.sampleType === 'student' }"
              @click="vp.genForm.sampleType = 'student'"
            >
              <strong>传统学生</strong>
              <span>考试节点、课纲内容、作业情境、家长与同伴压力</span>
            </button>
          </div>
        </div>

        <label class="mk-field">
          <!-- 非必填不补「（可选）」：占位符已举出方向示例，留空规则写在下方提示 -->
          <span class="mk-field__label">生成方向</span>
          <input
            v-model="vp.genForm.direction"
            class="mk-field__input"
            maxlength="120"
            placeholder="例如：化学实验误差分析、期末前一周的复习取舍"
          />
          <span class="mk-field__hint">留空则由画像与学习记忆自由发挥。{{ vp.genForm.direction.length }}/120</span>
        </label>

        <div class="vp-gen__group" role="radiogroup" aria-label="生成数量">
          <span class="mk-field__label">生成数量</span>
          <div class="mk-seg">
            <button
              v-for="n in GEN_COUNTS"
              :key="n"
              type="button"
              role="radio"
              :aria-checked="vp.genForm.count === n"
              class="mk-seg__item"
              :class="{ 'mk-seg__item--active': vp.genForm.count === n }"
              @click="vp.genForm.count = n"
            >{{ n }} 个</button>
          </div>
          <span class="mk-field__hint">多个故事依次生成，耗时随数量增加，每个故事单独计一次 AI 调用。</span>
        </div>
      </div>
      <div class="mk-modal__foot">
        <button type="button" class="mk-btn" :disabled="vp.genBusy" @click="vp.genOpen = false">取消</button>
        <button type="button" class="mk-btn mk-btn--primary" :disabled="vp.genBusy" @click="vp.submitGenerate()">
          {{ vp.genBusy ? `生成中 ${vp.genProgress.done}/${vp.genProgress.total}…` : '开始生成' }}
        </button>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<script setup lang="ts">
/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「生成故事」弹窗的 DOM 与遮罩/Esc/焦点管理；表单（样本/方向/数量）与
 * 依次生成动作由 useVirtualProfileStories 单实例提供（vp 控制器）。
 * 弹窗正文里的画像名走 d 属性（主 SFC 的详情视图模型）。DOM 结构与 class 与拆分前逐字一致。
 */
import { computed, reactive, ref } from 'vue'
import { useEscape } from '../useEscape'
import { useOverlay, useMaskClose } from '../useOverlay'
import { GEN_COUNTS } from './constants'
import type { Detail } from './types'
import type { useVirtualProfileStories } from '@/composables/admin/useVirtualProfileStories'

export type GenerateModalController = ReturnType<typeof useVirtualProfileStories>

const props = defineProps<{ vp: GenerateModalController; d?: Detail }>()
/** 控制器里的 ref 在模板中按值使用（reactive 顶层解包），state 仍只有主 SFC 一份 */
const vp = reactive(props.vp)

const genPanelRef = ref<HTMLElement | null>(null)
const genMaskRef = ref<HTMLElement | null>(null)
useEscape(() => vp.genOpen, () => { if (!vp.genBusy) vp.genOpen = false })
useOverlay(computed(() => vp.genOpen), genPanelRef)
useMaskClose(genMaskRef, () => { if (!vp.genBusy) vp.genOpen = false })
</script>

<style scoped>
/* ===== 生成故事弹窗（样本 / 方向 / 数量） ===== */
.vp-gen__intro {
  margin: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.6;
}
.vp-gen__group { display: grid; gap: var(--wf-space-2); }
.vp-gen__cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wf-space-2);
}
.vp-gen__card {
  display: grid;
  gap: var(--wf-space-1);
  text-align: left;
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface);
  color: var(--mk-ink);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.vp-gen__card:hover { border-color: var(--mk-blue); }
.vp-gen__card:focus-visible { outline: none; box-shadow: var(--mk-focus-ring); }
.vp-gen__card.is-active {
  border-color: var(--mk-blue);
  background: var(--mk-blue-bg);
}
.vp-gen__card strong { font-size: var(--mk-fs-body); }
.vp-gen__card span {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.5;
}
@media (max-width: 560px) {
  .vp-gen__cards { grid-template-columns: 1fr; }
}
</style>
