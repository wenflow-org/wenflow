<!--
  阶段流转工作台（2026-12-05 用户走查 Request D）。

  把单阶段视图从「一张自由画布」改成「两个可切换视图 + 一处口径说明」：
  - 默认「分组表」：一行一个字段，能读的人话名 + 次行机器标识 + 去向/标记成列。
  - 可选「连线图」：保留原先的字段血缘画布（DataFlowGraph），给需要看拓扑的人。
  切换状态存 localStorage，读者选过一次就记住。

  为什么要切换而不是二选一：表格适合查「某个字段谁产出、交给谁」，连线图适合看
  「这一阶段的整体串联形状」。两者回答不同问题，强行合并会两样都做不好——但默认
  必须是表格，因为默认档是给第一次打开这页的人看的，他们需要的是可读的清单。
-->
<template>
  <div class="sfb">
    <div class="sfb__bar">
      <div class="sfb__views" role="tablist" aria-label="流转视图形态" @keydown="onViewKeydown">
        <button
          v-for="(v, i) in VIEWS"
          :key="v.id"
          type="button"
          role="tab"
          class="sfb__view"
          :class="{ 'is-on': view === v.id }"
          :aria-selected="view === v.id"
          :tabindex="view === v.id ? 0 : -1"
          :title="v.hint"
          @click="setView(v.id)"
          @keydown.enter.prevent="setView(v.id)"
          @keydown.space.prevent="setView(v.id)"
          :data-view-idx="i"
        >{{ v.label }}</button>
      </div>
      <span class="sfb__count" :title="countHint">{{ chipCount }} 条字段路由 · {{ familyCount }} 个数据族</span>
    </div>

    <StageFieldTable
      v-if="view === 'table'"
      :chips="chips"
      :drift-field-ids="driftFieldIds"
      :prompt-role-meta="promptRoleMeta"
      @open="emit('open-field', $event)"
    />

    <!-- 连线图沿用原组件：它是「看形状」的视图，功能（缩放 / 追踪 / 字段抽屉）原样保留 -->
    <DataFlowGraph
      v-else
      :key="`${stage}-${reloadTick}`"
      :stage="stage"
      :focus-family="focusFamily"
      :drift-fields="[...driftFieldIds]"
      @changed="emit('changed')"
      @stage="emit('stage', $event)"
    />  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import StageFieldTable from './StageFieldTable.vue'
import DataFlowGraph from './DataFlowGraph.vue'
import type { FlowChip } from './dataFlow'

interface RoleMeta { id: string; label: string; hint: string }

type View = 'table' | 'graph'

const VIEWS: Array<{ id: View; label: string; hint: string }> = [
  {
    id: 'table',
    label: '分组表',
    hint: '一行一个字段：产出方、必填性、类型、去向、标记。查「这个字段谁产出、交给谁」用这张表。',
  },
  {
    id: 'graph',
    label: '连线图',
    hint: '串联形状图：入口 → 步骤链 → 出口，看整体怎么串起来。支持缩放、跨阶段追踪、字段详情。',
  },
]

const props = defineProps<{
  stage: string
  chips: FlowChip[]
  driftFieldIds: Set<string>
  promptRoleMeta: RoleMeta[]
  focusFamily: string
  reloadTick: number
}>()

const emit = defineEmits<{
  changed: []
  stage: [string]
  /** 表格行点开字段详情：由 Orchestrator 转给页级检视抽屉 */
  'open-field': [chip: FlowChip]
}>()

/* 视图偏好落 localStorage：读者选过连线图，下次进这页还是连线图。
   存不下（隐私模式 / 配额满）就退回默认表格，不报错打断看图。 */
const PREF_KEY = 'wf.orch.flowView'
function readPref(): View {
  try {
    const raw = localStorage.getItem(PREF_KEY)
    return raw === 'graph' ? 'graph' : 'table'
  } catch {
    return 'table'
  }
}
const view = ref<View>(readPref())

function setView(next: View) {
  view.value = next
  try {
    localStorage.setItem(PREF_KEY, next)
  } catch {
    /* 存不下不影响本次切换 */
  }
}

/* 页签键盘契约：roving tabindex 已在模板上，这里补左右方向键循环切换并移交焦点
   （与全站其它页签行同一套语义）。 */
function onViewKeydown(e: KeyboardEvent) {
  const isLeft = e.key === 'ArrowLeft'
  const isRight = e.key === 'ArrowRight'
  if (!isLeft && !isRight) return
  e.preventDefault()
  const idx = VIEWS.findIndex((v) => v.id === view.value)
  const next = VIEWS[(idx + (isRight ? 1 : VIEWS.length - 1)) % VIEWS.length]
  setView(next.id)
  const root = (e.currentTarget as HTMLElement | null)
  root?.querySelector<HTMLElement>(`[data-view-idx="${VIEWS.indexOf(next)}"]`)?.focus()
}

/* 切阶段时回到读者偏好的视图（不清空偏好） */
watch(() => props.stage, () => {
  view.value = readPref()
})

const chipCount = computed(() => props.chips.length)
const familyCount = computed(() => new Set(props.chips.map((c) => c.family)).size)

/* 本表口径写清楚（Request D 病根 5：同一概念三套数字）。 */
const countHint = computed(() => `本页签：${chipCount.value} 条字段路由行（一条 = 产出方 × 字段）。
这与页签上的「N 个」名册 Skill 数不同源——名册数是编排名录条目，
路由行是编排文件里逐字段的声明。栅栏遥测的硬闸/决策门计数又是第三套数。`)
</script>

<style scoped>
/* 单列显式 minmax(0,1fr)：隐式 auto 轨道的下限是 max-content，表格的最小宽度会顶穿容器。 */
.sfb { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; min-width: 0; }
.sfb__bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.sfb__views { display: inline-flex; padding: 2px; border-radius: var(--mk-radius-md); background: color-mix(in srgb, var(--mk-line) 34%, transparent); }
.sfb__view {
  padding: 4px 12px;
  border: none;
  border-radius: var(--mk-radius-sm);
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  cursor: pointer;
}
.sfb__view.is-on { background: var(--mk-surface); color: var(--mk-ink); box-shadow: var(--mk-shadow-sm); }
.sfb__count { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-variant-numeric: tabular-nums; }
</style>
