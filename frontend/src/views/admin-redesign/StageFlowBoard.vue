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
    <!-- 一条工具栏（2026-12-05 收尾第 3 轮）：此前「分组表 | 连线图」+ 居中浮着的
         `N 条字段路由 · M 个数据族` + 右端「查看编排文件」占一行，下面再一行搜索 + 两个筛选，
         页头还有第三个搜索框——四层横向控件叠着，左缘对不齐。
         现在：视图切换在最左，紧接唯一一个搜索框（阶段内筛选 + 跨阶段命中都在这一框里），
         然后两个筛选；统计读数并进筛选行右侧，不再独占一行居中漂浮。
         「查看编排文件」上移到页头 actions（它与「看数据」无关，属于页面级只读入口）。 -->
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

      <label v-if="view === 'table'" class="sfb__search">
        <input
          v-model="keyword"
          type="search"
          class="sfb__search-input"
          placeholder="搜字段 / 含义 / 产出方"
          spellcheck="false"
          :title="`本阶段字段实时筛出。同一字段若也在别的阶段被写或读，结果里会一并列出`"
        />
        <button v-if="keyword" type="button" class="sfb__search-clear" title="清除" @click="keyword = ''">✕</button>
        <!-- 跨阶段命中：本阶段的字段在表里实时筛出，但同一字段可能也在别的阶段被写或读。
             以前那要靠页头另一个搜索框，读者得先知道「这个框只搜本页、那个框搜全站」。
             现在同一框里给出跨阶段结果，点一条直接跳到那个阶段并打开字段详情。 -->
        <div v-if="keyword.trim() && crossHits.length" class="sfb__cross">
          <div class="sfb__cross-head">其它阶段也用到这些字段</div>
          <button
            v-for="hit in crossHits"
            :key="`${hit.stageId}:${hit.fieldId}`"
            type="button"
            class="sfb__cross-item"
            @click="openCrossHit(hit)"
          >
            <span class="mono sfb__cross-id">{{ hit.fieldId }}</span>
            <span class="sfb__cross-meta">{{ hit.stageName }}</span>
          </button>
        </div>
      </label>

      <!-- 筛选只在表格视图有意义：连线图有自己的搜索（高亮画布里的芯片）与「只看学习者可见」，
           这一行的控件搬到那边会形成两套筛选，读者又得分辨哪个作用于哪块。 -->
      <template v-if="view === 'table'">
        <!-- 2026-12-09：两处原生 <select> 换 MkSelect——原生控件在 Windows 上弹的是
             系统蓝底菜单，与本页其余控件两套观感（共享原语 MkSelect 就是为此存在的）。 -->
        <MkSelect
          v-model="roleFilter"
          class="sfb__select"
          size="sm"
          :options="roleSelectOptions"
          aria-label="按必填性筛选"
        />
        <MkSelect
          v-model="producerFilter"
          class="sfb__select"
          size="sm"
          :options="producerSelectOptions"
          aria-label="按产出方筛选"
        />
        <button v-if="filterActive" type="button" class="mk-btn mk-btn--sm" @click="resetFilters">清除筛选</button>
        <span v-if="filterActive" class="sfb__hit">{{ filteredChips.length }} / {{ chipCount }} 条</span>
      </template>

      <button
        v-if="mechanismSummary"
        type="button"
        class="sfb__mech-btn"
        :class="{ 'is-on': showMechanisms }"
        :aria-expanded="showMechanisms"
        title="本阶段三层机制：主 LLM / 代码硬闸 / 可选决策门"
        @click="showMechanisms = !showMechanisms"
      >
        <span>{{ mechanismSummary }}</span>
        <span aria-hidden="true">{{ showMechanisms ? '▴' : '▾' }}</span>
      </button>

      <!-- 读数靠右但不居中漂浮：它是这组控件的注脚，不是标题 -->
      <span class="sfb__count" :title="countHint">{{ chipCount }} 条字段路由 · {{ familyCount }} 个数据族</span>
    </div>

    <div v-if="showMechanisms" class="sfb__mech-panel">
      <slot name="mechanisms" />
    </div>

    <StageFieldTable
      v-if="view === 'table'"
      :chips="filteredChips"
      :drift-field-ids="driftFieldIds"
      :prompt-role-meta="promptRoleMeta"
      :lineage-entries="lineageEntries"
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
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import StageFieldTable from './StageFieldTable.vue'
import MkSelect from '@/components/mk/MkSelect.vue'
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
  focusSkill?: string
  lineageEntries?: Array<{ skillId: string; field: string; consumers: string[]; note?: string }>
  reloadTick: number
  /** 跨阶段字段索引（Orchestrator 的 globalFieldIndex）：同一框里给出「别的阶段也用到」 */
  globalIndex?: Array<{ stageId: string; stageName: string; fieldId: string }>
  mechanismSummary?: string
}>()

const emit = defineEmits<{
  changed: []
  stage: [string]
  /** 表格行点开字段详情：由 Orchestrator 转给页级检视抽屉 */
  'open-field': [chip: FlowChip]
  /** 跨阶段命中：跳到该阶段并打开字段详情 */
  'open-global-field': [payload: { stageId: string; fieldId: string }]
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
const showMechanisms = ref(false)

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

/* 切阶段时回到读者偏好的视图（不清空偏好）并收起三层机制 */
watch(() => props.stage, () => {
  view.value = readPref()
  showMechanisms.value = false
})

const chipCount = computed(() => props.chips.length)
const familyCount = computed(() => new Set(props.chips.map((c) => c.family)).size)

/* ===== 筛选（2026-12-05 收尾：从撤掉的「字段路由」页签搬来） =====
   搜索覆盖三样东西：字段 id、业务描述、产出方 id。读者手上的线索通常就是其中之一
   （按 id 排障 / 按含义找字段 / 按「哪个 Skill 产出的」反查）。 */
const keyword = ref('')
const roleFilter = ref('')
const producerFilter = ref('')

watch(
  () => props.focusSkill,
  (sk) => {
    if (sk && sk.trim()) {
      keyword.value = sk.trim()
    }
  },
  { immediate: true }
)

const roleOptions = computed(() => {
  const ids = new Set(props.chips.map((c) => c.role).filter(Boolean))
  // 按后端词表顺序给出，词表里没有的（历史遗留 role）附在末尾
  const known = props.promptRoleMeta.filter((m) => ids.has(m.id)).map((m) => ({ id: m.id, label: m.label }))
  const extra = [...ids].filter((id) => !props.promptRoleMeta.some((m) => m.id === id)).map((id) => ({ id, label: id }))
  return [...known, ...extra]
})

const producerOptions = computed(() => [...new Set(props.chips.map((c) => c.agentId))].sort())

/* MkSelect 的 options 形态（含「全部」空值档）；原生 <option value=""> 的等价物 */
const roleSelectOptions = computed(() => [
  { value: '', label: '全部必填性' },
  ...roleOptions.value.map((r) => ({ value: r.id, label: r.label }))
])
const producerSelectOptions = computed(() => [
  { value: '', label: '全部产出方' },
  ...producerOptions.value.map((p) => ({ value: p, label: p }))
])

const filterActive = computed(() => !!(keyword.value.trim() || roleFilter.value || producerFilter.value))

const filteredChips = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return props.chips.filter((c) => {
    if (roleFilter.value && c.role !== roleFilter.value) return false
    if (producerFilter.value && c.agentId !== producerFilter.value) return false
    if (!kw) return true
    return c.fieldId.toLowerCase().includes(kw)
      || (c.description || '').toLowerCase().includes(kw)
      || c.agentId.toLowerCase().includes(kw)
      || c.family.toLowerCase().includes(kw)
  })
})

function resetFilters() {
  keyword.value = ''
  roleFilter.value = ''
  producerFilter.value = ''
}

/* 跨阶段命中（2026-12-05 收尾第 3 轮）：同一框里补上「别的阶段也用到这些字段」。
   只在搜索框有输入时算，最多 6 条——它是对本阶段结果的一个补充，不是第二个搜索结果页。 */
const crossHits = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw || !props.globalIndex?.length) return []
  const local = new Set(props.chips.map((c) => c.fieldId))
  const out: Array<{ stageId: string; stageName: string; fieldId: string }> = []
  for (const e of props.globalIndex) {
    if (e.stageId === props.stage) continue
    if (local.has(e.fieldId) && e.stageId === props.stage) continue
    if (!e.fieldId.toLowerCase().includes(kw)) continue
    if (out.some((x) => x.stageId === e.stageId && x.fieldId === e.fieldId)) continue
    out.push(e)
    if (out.length >= 6) break
  }
  return out
})

function openCrossHit(hit: { stageId: string; fieldId: string }) {
  emit('open-global-field', hit)
}

/* 切阶段时清空筛选：上一阶段的筛选条件在新阶段多半一条也命中不了，
   留着会让读者看到一张空表却不知道是「真没有」还是「筛掉了」。 */
watch(() => props.stage, () => {
  resetFilters()
})

/* 本表口径写清楚（Request D 病根 5：同一概念三套数字）。 */
const countHint = computed(() => `本页签：${chipCount.value} 条字段路由行（一条 = 产出方 × 字段）。
这与页签上的「N 个」名册 Skill 数不同源——名册数是编排名录条目，
路由行是编排文件里逐字段的声明。栅栏遥测的硬闸/决策门计数又是第三套数。
注意「条字段路由」与连线图里的「N 字段」也不同源：前者按产出方展开、同一字段可多行，
后者该阶段去重后的字段定义数。`)
</script>

<style scoped>
/* 单列显式 minmax(0,1fr)：隐式 auto 轨道的下限是 max-content，表格的最小宽度会顶穿容器。 */
.sfb {
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-2);
  min-width: 0;
  flex: 1 1 auto;
  min-height: 0;
}
/* 单条工具栏（2026-12-05 收尾第 3 轮）：视图切换 + 搜索 + 两枚筛选 + 清除 + 读数，全在一行。
   读数用 margin-left: auto 贴右缘 —— 它不再独占一行居中飘着（那样会在表格上方留一条
   只有两个数字的空白带，还把页面的左右基准线切成第三段）。窄屏自动折行。 */
.sfb__bar { display: flex; align-items: center; flex-wrap: wrap; gap: var(--wf-space-2); flex: none; }
.sfb__mech-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface);
  color: var(--mk-muted);
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.sfb__mech-btn:hover,
.sfb__mech-btn.is-on {
  border-color: var(--mk-blue);
  color: var(--mk-ink);
}
.sfb__mech-panel {
  flex: none;
  padding: 10px 0 0;
  border-top: 1px solid var(--mk-line);
}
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
.sfb__count {
  margin-left: auto;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.sfb__search {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 240px;
  max-width: 360px;
  flex: 1 1 240px;
}
.sfb__search-input {
  width: 100%;
  height: 28px;
  padding: 0 26px 0 9px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface);
  color: var(--mk-ink);
  font: inherit;
  font-size: var(--mk-fs-micro);
}
.sfb__search-input:focus { outline: none; border-color: var(--mk-blue); }
.sfb__search-clear {
  position: absolute;
  right: 6px;
  padding: 0 2px;
  border: 0;
  background: none;
  color: var(--mk-faint);
  font: inherit;
  font-size: var(--mk-fs-micro);
  cursor: pointer;
}
/* 跨阶段命中浮层：与全局搜索同样的菜单材质，但窄、最多 6 条——
   它是本阶段搜索的补充提示，不抢表本身。 */
.sfb__cross {
  position: absolute;
  top: 32px;
  left: 0;
  right: 0;
  z-index: 30;
  display: grid;
  max-height: 300px;
  overflow-y: auto;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface);
  box-shadow: var(--mk-shadow-pop);
}
.sfb__cross-head {
  padding: 6px 10px;
  border-bottom: 1px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.sfb__cross-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  padding: 6px 10px;
  border: 0;
  border-bottom: 1px solid var(--mk-line);
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  text-align: left;
  cursor: pointer;
}
.sfb__cross-item:last-child { border-bottom: 0; }
.sfb__cross-item:hover { background: color-mix(in srgb, var(--mk-blue) 8%, transparent); }
.sfb__cross-id { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sfb__cross-meta { color: var(--mk-faint); white-space: nowrap; }

/* 筛选下拉（2026-12-09 换 MkSelect）：高度/描边/字号全部交回原语自己的令牌，
   页面只收窄最小宽度——原生 select 时代这里写死 28px，与工具条其它控件（--mk-ctrl-h）不同高。
   用 :deep 是因为 class 落在子组件的触发器 button 上，scoped 属性只到根节点。 */
.sfb__select :deep(.mk-select__trigger),
:deep(.sfb__select) { min-width: 96px; }
.sfb__hit { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-variant-numeric: tabular-nums; }
</style>
