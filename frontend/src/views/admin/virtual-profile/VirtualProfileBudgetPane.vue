<template>
  <!-- 运行预算：画像级持久配置（LLM 重试 + 回合上限 + 默认对抗度）；新会话创建时作为初始值，座舱可中途覆盖。
       2026-10-21：从「画像」页签独立成「预算」页签——配置回答"下次跑用什么默认值"，不是这个人是谁。 -->
  <section class="mk-card">
    <div class="mk-card__head">
      <h3 class="mk-card__title">运行预算</h3>
      <span class="mk-card__meta">新运行默认值</span>
    </div>
    <!-- 表单 + 保存同框（2026-12-06 走查）：原来保存按钮在整卡右下角，
         表单只占左侧 2 栏，按钮和最后一个输入之间隔了半张卡。现在两者同住
         一个 720px 宽的面板，保存贴齐表单右下角。 -->
    <div class="vp-budget-panel">
    <div class="vp-budget">
      <label class="mk-field" :class="{ 'mk-field--error': vp.budgetErrors.maxRetriesPerStep }">
        <span class="mk-field__label">单步最大重试</span>
        <input v-model.number="vp.budgetForm.maxRetriesPerStep" type="number" min="1" max="20" class="mk-field__input" @input="vp.budgetDirty = true" />
        <span v-if="vp.budgetErrors.maxRetriesPerStep" class="mk-field__err">{{ vp.budgetErrors.maxRetriesPerStep }}</span>
        <!-- 提示只留填入这个数要知道的事：单步重试的计数单位由标签与上限表达，
             不再解释「一个教学回合包含多次调用」这类机制（2026-10-29 冗余副文审计） -->
        <span class="mk-field__hint">每次模型调用失败后的自动重试次数</span>
      </label>
      <label class="mk-field" :class="{ 'mk-field--error': vp.budgetErrors.maxRetriesTotal }">
        <span class="mk-field__label">{{ BUDGET_TOTAL_LABEL }}</span>
        <input v-model.number="vp.budgetForm.maxRetriesTotal" type="number" min="1" max="1000" class="mk-field__input" @input="vp.budgetDirty = true" />
        <span v-if="vp.budgetErrors.maxRetriesTotal" class="mk-field__err">{{ vp.budgetErrors.maxRetriesTotal }}</span>
        <span class="mk-field__hint">单个运行累计 AI 调用（含重试）达到上限即终止。会话实际生效值以座舱额度条为准（故事自带预算优先于画像设置）</span>
      </label>
      <label class="mk-field" :class="{ 'mk-field--error': vp.budgetErrors.turnCapPerLesson }">
        <span class="mk-field__label">每课回合上限</span>
        <input v-model.number="vp.budgetForm.turnCapPerLesson" type="number" min="1" max="100" class="mk-field__input" @input="vp.budgetDirty = true" />
        <span v-if="vp.budgetErrors.turnCapPerLesson" class="mk-field__err">{{ vp.budgetErrors.turnCapPerLesson }}</span>
        <span class="mk-field__hint">每课自动推进的回合预算：座舱「自动推进本课 / 自动驾驶」的默认上限</span>
      </label>
      <label class="mk-field">
        <span class="mk-field__label">默认对抗度</span>
        <MkSelect
          v-model="vp.budgetForm.frictionBudget"
          :options="FRICTION_OPTIONS"
          aria-label="默认对抗度"
          block
          @change="vp.budgetDirty = true"
        />
      </label>
    </div>
    <div class="mk-card__foot">
      <span v-if="vp.budgetSavedAt" class="mk-card__meta">已保存 · {{ vp.budgetSavedAt }}</span>
      <!-- 未改动置灰（2026-10-31 三轮评审 P3）：与「保存策略」同一脏检规则，pristine 不给可点假象 -->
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
 * 职责边界：「运行预算」页签 pane 的表单展示与校验反馈。
 * 表单状态与保存动作由 useVirtualProfileBudget 单实例提供（vp 控制器），本组件不改业务口径；
 * DOM 结构与 class 与拆分前逐字一致（样式随区块一并迁入）。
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
/* 运行预算卡片：4 字段网格 + 底部保存操作条。
   2026-12-01 宽屏走查：四个两位数/短值在 4K 下被拉成近 1000px 输入框，表单区收窄到 760px。 */
/* 预算面板：表单与「保存预算」同框，统一 720px 宽（2026-12-06 走查）——
   此前表单 max 760、页脚横跨整卡，保存按钮落在全宽最右侧，与输入区隔了半张卡。 */
.vp-budget-panel { max-width: 720px; }
/* 页脚不再铺一条只到 720px 的灰底横带：保存按钮贴着表单右缘，视觉上仍是同一块表单。 */
.vp-budget-panel .mk-card__foot {
  padding: 10px 18px;
  border-top: 0;
  background: transparent;
}
.vp-budget {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wf-space-4) 18px;
  padding: 16px 18px;
}
/* 四个控件统一完整矩形框（2026-12-06：输入框与 block 下拉都走 --mk-field-h + 1px 描边，
   防空态/主题覆写回退成单条底边线）。 */
.vp-budget .mk-field__input,
.vp-budget .mk-select--block .mk-select__trigger {
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface);
}
@media (max-width: 700px) {
  .vp-budget { grid-template-columns: 1fr; }
}
/* .mk-card__foot 基础规则与暗色已提升为全局（见 shared.css）；此处仅保留本页的宽屏内边距档位 */
@media (min-width: 2000px) {
  .vp-budget { gap: 16px 21px; padding: 19px 21px; }
  .mk-card__foot { padding: 12px 21px; }
}
@media (min-width: 2800px) {
  .vp-budget { gap: 19px 24px; padding: 22px 24px; }
  .mk-card__foot { padding: 14px 24px; }
}
@media (min-width: 3600px) {
  .vp-budget { gap: 22px 28px; padding: 26px 28px; }
  .mk-card__foot { padding: 16px 28px; }
}
</style>
