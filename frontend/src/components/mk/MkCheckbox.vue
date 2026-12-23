<script setup lang="ts">
/**
 * 复选框原语（Checkbox）：C 端表单/筛选里的多选与确认统一走它。
 *
 * 背景（2026-12-16 设计契约首批）：C 端仍散落原生 checkbox——登录页「记住我」、
 * 资料挂载选择、知识点图谱「孤立概念」各自手写/原样渲染，外观与命中面积不一致。
 * 这里保留一个真实的原生 <input type="checkbox">（键盘、读屏、label 关联全部原样可用），
 * 只把可见方框收敛成同一套 token 样式：18px / 4px 圆角 / 1.5px 描边 / 主色勾选态。
 *
 * 用法：外层必须是 <label>（或让本组件自身包住文字），否则点击方框不会激活 input。
 * 组件根就是 <label class="mk-checkbox">，所以直接把文字放进默认插槽即可：
 *   <MkCheckbox v-model="remember">记住我</MkCheckbox>
 *   <MkCheckbox :model-value="checked" :disabled="locked" @update:model-value="toggle"> … </MkCheckbox>
 */
import { ref, watchEffect } from 'vue';

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    disabled?: boolean;
    /** 半选态（如“本页全选”）：视觉显示短横，仍由父级决定点击后的完整状态 */
    indeterminate?: boolean;
  }>(),
  { disabled: false, indeterminate: false },
);

const emit = defineEmits<{ 'update:modelValue': [boolean] }>();
const inputEl = ref<HTMLInputElement | null>(null);

watchEffect(() => {
  if (inputEl.value) inputEl.value.indeterminate = props.indeterminate;
});

function onChange(event: Event) {
  emit('update:modelValue', (event.target as HTMLInputElement).checked);
}
</script>

<template>
  <label
    class="mk-checkbox"
    :class="{ 'mk-checkbox--disabled': disabled, 'mk-checkbox--indeterminate': indeterminate }"
  >
    <input
      ref="inputEl"
      type="checkbox"
      class="mk-checkbox__input"
      :checked="modelValue"
      :disabled="disabled"
      @change="onChange"
    />
    <span class="mk-checkbox__box" aria-hidden="true">
      <svg v-if="indeterminate" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <path d="M2.5 6h7" />
      </svg>
      <svg v-else viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M2.2 6.3 4.8 8.8 9.8 3.4" />
      </svg>
    </span>
    <span v-if="$slots.default" class="mk-checkbox__label"><slot /></span>
  </label>
</template>

<style scoped>
.mk-checkbox {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-2);
  min-width: 0;
  cursor: pointer;
  font: inherit;
  color: inherit;
}
.mk-checkbox--disabled { cursor: not-allowed; opacity: 0.55; }
/* 视觉方框自绘；真实 input 保留在 DOM/可访问性树与 Tab 序里（不是 display:none）。 */
.mk-checkbox__input {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
.mk-checkbox__box {
  display: grid;
  place-items: center;
  flex: none;
  width: 18px;
  height: 18px;
  box-sizing: border-box;
  border: 1.5px solid color-mix(in srgb, var(--wf-text-primary) 32%, var(--wf-border-default));
  border-radius: var(--wf-radius-xs);
  background: var(--wf-bg-surface);
  color: var(--wf-text-on-primary);
  transition: background 0.15s ease, border-color 0.15s ease;
}
.mk-checkbox__box svg { width: 12px; height: 12px; opacity: 0; transition: opacity 0.12s ease; }
.mk-checkbox:hover .mk-checkbox__box { border-color: color-mix(in srgb, var(--wf-color-primary) 55%, var(--wf-border-default)); }
.mk-checkbox__input:checked + .mk-checkbox__box,
.mk-checkbox__input:indeterminate + .mk-checkbox__box { border-color: var(--wf-color-primary); background: var(--wf-color-primary); }
.mk-checkbox__input:checked + .mk-checkbox__box svg,
.mk-checkbox__input:indeterminate + .mk-checkbox__box svg { opacity: 1; }
.mk-checkbox__input:focus-visible + .mk-checkbox__box { box-shadow: var(--wf-focus-ring); outline: 1px solid var(--wf-color-primary); outline-offset: 2px; }
.mk-checkbox__input:disabled + .mk-checkbox__box { background: color-mix(in srgb, var(--wf-text-primary) 5%, var(--wf-bg-surface)); }
.mk-checkbox__label { min-width: 0; font-size: var(--mk-fs-body); line-height: 1.5; }
</style>
