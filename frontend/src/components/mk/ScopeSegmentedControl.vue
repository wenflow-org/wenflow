<script setup lang="ts">
/**
 * 数据范围分段器（2026-12-05 用户定稿）：全站「真实 / 测试 / 全部」共用。
 *
 * 来历：学习业务五页原先各挂一枚绿色 `排除测试账号` 开关，成本分析则是另一种样式的分段栏。
 * 三种毛病凑在一起：
 *   1) 视觉——高饱和荧光绿配暗色圆芯，一颗常规筛选成了全屏最刺眼的元素，Quiet UI 被砸穿；
 *   2) 语义——「打开 = 排除」是反向双重否定，且没法切过去**专门看**测试账号；
 *   3) 层级——它缩在表格工具栏里，点一下却会改掉**上方**的 KPI 数字。
 *
 * 现在统一成三段：正向短文案（真实 / 测试 / 全部，各两个字，节奏齐）、放在页头 H1 右侧
 *（与 KPI 同层，明确宣告它管整页），材质只靠明暗差（不用绿、不用蓝、不刷亮白块）。
 *
 * 立场：这是「换个范围看数据」，不是状态、不是告警——所以它必须安静。
 * 组件只管交互与外观，取数由调用方按 value 决定（三档 → 后端 testOnly / qaOnly / excludeTest）。
 */
/* type 与共享文案放独立模块：<script setup> 里不能 export 值（编译期报错），
   而这两样要被六个页面 import。 */
import type { ScopeValue } from './scopeSegmented'

withDefaults(
  defineProps<{
    modelValue: ScopeValue
    /** 三档文案，默认「真实 / 测试 / 全部」；成本分析用「真实 / 仿真 / 全部」 */
    labels?: [string, string, string]
    /** 悬停全文：说清三档各含什么（口径随页不同，由调用方给） */
    title?: string
    disabled?: boolean
  }>(),
  { labels: () => ['真实', '测试', '全部'] as [string, string, string], title: '', disabled: false }
)

const emit = defineEmits<{ 'update:modelValue': [ScopeValue] }>()

const ORDER: ScopeValue[] = ['real', 'test', 'all']

function pick(v: ScopeValue) {
  if (v !== undefined) emit('update:modelValue', v)
}
</script>

<template>
  <div class="mk-scope" role="radiogroup" :title="title || undefined" :aria-disabled="disabled || undefined">
    <button
      v-for="(label, i) in labels"
      :key="ORDER[i]"
      type="button"
      class="mk-scope__item"
      :class="{ 'mk-scope__item--on': modelValue === ORDER[i] }"
      role="radio"
      :aria-checked="modelValue === ORDER[i]"
      :disabled="disabled"
      @click="pick(ORDER[i])"
    >{{ label }}</button>
  </div>
</template>

<style scoped>
/* 样式本体在 src/styles/mk-primitives.css（design:check 规则 1：mk- 前缀原语不得定义在
   页面/组件的 scoped 里——本组件被六个页面复用，scoped 会把同一套材质复制六份，
   且 `.mk-scope` 这类通用类一旦散落就无法全站统一调整）。 */
</style>
