<template>
  <!-- 默认运行预算：新运行的默认配置；单个故事可在「编辑故事」里单独覆盖。
       2026-12-17：旧 2×2 表单因字段栅格被同排最长项拉伸，输入框上下不齐；改为「设置项说明在左、
       控件在右」的列表行，并写明与故事单独预算的优先级。 -->
  <section class="mk-card">
    <div class="mk-card__head">
      <h3 class="mk-card__title">默认运行预算</h3>
      <span class="mk-card__meta">单个故事未单独设置时使用</span>
    </div>
    <p class="vp-budget-note">
      新运行默认按这里执行。在「故事池 → 编辑故事」中为某个故事单独设置的预算优先；留空的字段沿用这里的默认值。
    </p>
    <div class="vp-budget-panel">
      <div class="vp-budget">
        <label class="mk-field vp-budget-item" :class="{ 'mk-field--error': vp.budgetErrors.maxRetriesPerStep }">
          <span class="vp-budget-item__copy">
            <span class="mk-field__label">单步最大重试</span>
            <span class="mk-field__hint">每次模型调用失败后的自动重试次数</span>
          </span>
          <span class="vp-budget-item__control">
            <input v-model.number="vp.budgetForm.maxRetriesPerStep" type="number" min="1" max="20" class="mk-field__input" @input="vp.budgetDirty = true" />
            <span v-if="vp.budgetErrors.maxRetriesPerStep" class="mk-field__err">{{ vp.budgetErrors.maxRetriesPerStep }}</span>
          </span>
        </label>
        <label class="mk-field vp-budget-item" :class="{ 'mk-field--error': vp.budgetErrors.maxRetriesTotal }">
          <span class="vp-budget-item__copy">
            <span class="mk-field__label">{{ BUDGET_TOTAL_LABEL }}</span>
            <span class="mk-field__hint">一次运行累计 AI 调用（含重试）达到上限即停止；故事单独设置的预算优先于这里</span>
          </span>
          <span class="vp-budget-item__control">
            <input v-model.number="vp.budgetForm.maxRetriesTotal" type="number" min="1" max="1000" class="mk-field__input" @input="vp.budgetDirty = true" />
            <span v-if="vp.budgetErrors.maxRetriesTotal" class="mk-field__err">{{ vp.budgetErrors.maxRetriesTotal }}</span>
          </span>
        </label>
        <label class="mk-field vp-budget-item" :class="{ 'mk-field--error': vp.budgetErrors.turnCapPerLesson }">
          <span class="vp-budget-item__copy">
            <span class="mk-field__label">每课回合上限</span>
            <span class="mk-field__hint">每课自动运行的回合数上限</span>
          </span>
          <span class="vp-budget-item__control">
            <input v-model.number="vp.budgetForm.turnCapPerLesson" type="number" min="1" max="100" class="mk-field__input" @input="vp.budgetDirty = true" />
            <span v-if="vp.budgetErrors.turnCapPerLesson" class="mk-field__err">{{ vp.budgetErrors.turnCapPerLesson }}</span>
          </span>
        </label>
        <label class="mk-field vp-budget-item">
          <span class="vp-budget-item__copy">
            <span class="mk-field__label">默认对抗度</span>
            <span class="mk-field__hint">发起实验时默认采用的学习者配合程度，可在开始前临时调整</span>
          </span>
          <span class="vp-budget-item__control">
            <MkSelect
              v-model="vp.budgetForm.frictionBudget"
              :options="FRICTION_OPTIONS"
              aria-label="默认对抗度"
              block
              @change="vp.budgetDirty = true"
            />
          </span>
        </label>
      </div>
      <div class="mk-card__foot vp-budget-foot">
        <span class="vp-budget-foot__hint">保存后，下一次运行生效</span>
        <span v-if="vp.budgetSavedAt" class="mk-card__meta">已保存 · {{ vp.budgetSavedAt }}</span>
        <button type="button" class="mk-btn mk-btn--primary" :disabled="vp.budgetSaving || !vp.budgetDirty" @click="vp.saveBudget()">
          {{ vp.budgetSaving ? '保存中…' : '保存预算' }}
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「默认运行预算」页签 pane 的表单展示与校验反馈。
 * 表单状态与保存动作由 useVirtualProfileBudget 单实例提供（vp 控制器），本组件不改业务口径。
 */
import { reactive, type Ref } from 'vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import { FRICTION_OPTIONS } from '../vlab'
import { BUDGET_TOTAL_LABEL } from './constants'

export interface BudgetPaneController {
  budgetForm: Ref<{ maxRetriesPerStep: number; maxRetriesTotal: number; turnCapPerLesson: number; frictionBudget: string }>
  budgetErrors: Ref<{ maxRetriesPerStep?: string; maxRetriesTotal?: string; turnCapPerLesson?: string }>
  budgetSaving: Ref<boolean>
  budgetSavedAt: Ref<string>
  budgetDirty: Ref<boolean>
  saveBudget: () => Promise<void>
}

const props = defineProps<{ vp: BudgetPaneController }>()
/** 控制器里的 ref 在模板中按值使用（reactive 顶层解包），state 仍只有主 SFC 一份 */
const vp = reactive(props.vp)
</script>

<style scoped>
/* 设置列表：说明占满左侧，控件固定右列；各行独立定高，不再被同排最长字段撑歪控件。 */
.vp-budget-note {
  margin: 0;
  padding: 14px 18px 4px;
  max-width: 1120px;
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  line-height: 1.65;
}
.vp-budget-panel { max-width: 1120px; }
.vp-budget { display: grid; padding: 2px 18px 4px; }
.vp-budget-item {
  grid-template-columns: minmax(0, 1fr) minmax(200px, 232px);
  align-items: center;
  align-content: start;
  gap: 26px;
  padding: 13px 0;
  border-bottom: 1px solid var(--mk-line);
}
.vp-budget-item:last-child { border-bottom: 0; }
.vp-budget-item__copy { display: grid; gap: 2px; min-width: 0; align-content: start; }
.vp-budget-item__control { display: grid; gap: 4px; min-width: 0; align-content: start; }
.vp-budget-item .mk-field__hint { margin-top: 0; line-height: 1.6; }
.vp-budget .mk-field__input,
.vp-budget .mk-select--block .mk-select__trigger {
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface);
}
.vp-budget .mk-select { width: 100%; }
.vp-budget-foot { padding: 12px 18px; border-top: 1px solid var(--mk-line); background: transparent; }
.vp-budget-foot__hint { margin-right: auto; color: var(--mk-muted); font-size: var(--mk-fs-micro); }
@media (max-width: 760px) {
  .vp-budget-note { padding: 12px 14px 4px; }
  .vp-budget { padding: 2px 14px 4px; }
  .vp-budget-item { grid-template-columns: 1fr; gap: 8px; align-items: start; }
  .vp-budget-foot { padding: 12px 14px; flex-wrap: wrap; }
  .vp-budget-foot__hint { flex-basis: 100%; }
}
</style>
