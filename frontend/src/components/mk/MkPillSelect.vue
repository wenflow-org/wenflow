<template>
  <!-- 兼容层（2026-12-03）：MkPillSelect 是旧调用名，实现已统一到 AdminFilterSelect。
       保留同一套 props/emits 与 DOM 类名，全站存量筛选胶囊自动获得新的
       主副字阶、状态圆点、命中计数和激活清除能力。 -->
  <AdminFilterSelect
    :model-value="modelValue"
    :label="label"
    :options="options"
    :active="active"
    :aria-label="ariaLabel"
    :mono="mono"
    :clearable="clearable"
    @update:model-value="emit('update:modelValue', $event)"
  />
</template>

<script setup lang="ts">
import AdminFilterSelect from './AdminFilterSelect.vue'
import type { FilterOption } from './adminFilterSelect'

withDefaults(defineProps<{
  modelValue: string
  /** 维度名。**页头动作区传空**：按钮本身已显示当前值，前缀只会挤满右排（2026-12-05 判例）。 */
  label?: string
  options: ReadonlyArray<FilterOption>
  /** 该维是否偏离默认值（→ 浅蓝激活态 + 清除 ×） */
  active?: boolean
  /** 可访问名；缺省回落 label */
  ariaLabel?: string
  /** 值是否机器串（等宽） */
  mono?: boolean
  /** 激活时是否给一键清除入口（默认给）。 */
  clearable?: boolean
}>(), { label: '', active: false, ariaLabel: '', mono: false, clearable: true })

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
</script>
