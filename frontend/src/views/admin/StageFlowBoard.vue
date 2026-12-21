<!--
  阶段流转工作台（2026-12-05 用户走查 Request D）。

  把单阶段视图从「一张自由画布」改成「两个可切换视图 + 一处口径说明」：
  - 默认「字段表」：一行一个字段，能读的人话名 + 次行机器标识 + 去向/标记成列。
  - 可选「连线图」：保留原先的字段血缘画布（DataFlowGraph），给需要看拓扑的人。
  切换状态存 localStorage，读者选过一次就记住。

  为什么要切换而不是二选一：表格适合查「某个字段谁产出、交给谁」，连线图适合看
  「这一阶段的整体串联形状」。两者回答不同问题，强行合并会两样都做不好——但默认
  必须是表格，因为默认档是给第一次打开这页的人看的，他们需要的是可读的清单。
-->
<template>
  <div class="sfb">
    <!-- 一条工具栏（2026-12-05 收尾第 3 轮）：此前「字段表 | 连线图」+ 居中浮着的
         `N 条字段路由 · M 个数据族` + 右端「查看编排文件」占一行，下面再一行搜索 + 三个筛选，
         页头还有第三个搜索框——四层横向控件叠着，左缘对不齐。
         现在：视图切换在最左，紧接唯一一个搜索框（阶段内筛选 + 跨阶段命中都在这一框里），
         然后三个筛选；统计读数并进筛选行右侧，不再独占一行居中漂浮。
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
        <button v-if="keyword" type="button" class="sfb__search-clear" title="清除" @click="keyword = ''"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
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
        <!-- 2026-12-17 全站筛选归一：三枚筛选由表单语的 MkSelect 换成卡头同款 MkPillSelect（维度名+当前值+激活清除）。 -->
        <!-- 数据族筛选（2026-12-10 各司其职）：连线图退成「形状」视图后，族的视角必须在这张表里补齐，
             否则「只看某一个族」这件唯一按族聚合的事就没人做了。 -->
        <MkPillSelect
          v-model="familyFilter"
          class="sfb__select"
          label="数据族"
          :active="!!familyFilter"
          :options="familySelectOptions"
          aria-label="按数据族筛选"
        />
        <MkPillSelect
          v-model="roleFilter"
          class="sfb__select"
          label="角色"
          :active="!!roleFilter"
          :options="roleSelectOptions"
          aria-label="按字段角色筛选"
        />
        <MkPillSelect
          v-model="producerFilter"
          class="sfb__select"
          label="产出方"
          :active="!!producerFilter"
          :options="producerSelectOptions"
          aria-label="按产出方筛选"
        />
        <button v-if="filterActive" type="button" class="mk-btn mk-btn--sm" @click="resetFilters">清除筛选</button>
      </template>

      <!-- 读数靠右但不居中漂浮：它是这组控件的注脚，不是标题 -->
      <span class="sfb__count" :title="countHint">
        <template v-if="loading">正在加载字段路由…</template>
        <template v-else-if="filterActive">{{ filteredChips.length }} / {{ chipCount }} 条字段路由</template>
        <template v-else>{{ chipCount }} 条字段路由</template>
        <!-- 连线图工具栏自带「数据族 N」筛选（画布自己的读数），这里再报一次就是同一个数字出现两遍。
             表格视图没有那个控件，族数留在这里。 -->
        <template v-if="!loading && view === 'table'"> · {{ familyCount }} 个数据族</template>
      </span>
      <!-- 术语出口（2026-12-10 新人走查）：首屏四五个词（字段路由 / 数据族 / 硬闸 / 决策门）
           对不了解系统的人是门槛，而顶栏「术语表」不在这一页的视线里。就地给三条一句话解释。 -->
      <button
        type="button"
        class="sfb__gloss-btn"
        :class="{ 'is-on': showGlossary }"
        :aria-expanded="showGlossary"
        aria-label="这些词是什么意思"
        title="字段路由 / 数据族 / 硬闸 / 决策门 分别指什么"
        @click="showGlossary = !showGlossary"
      >?</button>
    </div>

    <div v-if="showGlossary" class="sfb__gloss" role="note">
      <div class="sfb__gloss-head">
        <span class="sfb__gloss-title">这几个词是什么意思</span>
        <button type="button" class="sfb__gloss-close" aria-label="收起术语解释" @click="showGlossary = false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </div>
      <dl class="sfb__gloss-list">
        <div class="sfb__gloss-row">
          <dt>字段路由</dt>
          <dd>「产出方 × 字段」的一行声明：谁产了它、交给谁、是否累积。角标「N 条」= 本阶段有几行。</dd>
        </div>
        <div class="sfb__gloss-row">
          <dt>字段角色</dt>
          <dd>字段声明的 promptRole：必填 / 可选补充 / 隐式推断 / 公开回复 / 方案产出 / 派生展示 / 控制信号。决定它进提示词哪一段、是否对外可见。</dd>
        </div>
        <div class="sfb__gloss-row">
          <dt>数据族</dt>
          <dd>按含义给字段分的组（如「课堂诊断」），只用于分组与筛选，<em>不是</em>数据库表。</dd>
        </div>
        <div class="sfb__gloss-row">
          <dt>硬闸 / 决策门</dt>
          <dd>编排里不调模型的确定性判断（硬闸），与需要模型裁决的关卡（决策门）。</dd>
        </div>
      </dl>
      <RouterLink to="/admin/glossary" class="sfb__gloss-link">完整术语表 →</RouterLink>
    </div>

    <StageFieldTable
      v-if="view === 'table'"
      ref="tableRef"
      :chips="filteredChips"
      :loading="loading"
      :focus-field-id="tableFocusField"
      :filter-active="filterActive"
      :drift-field-ids="driftFieldIds"
      :prompt-role-meta="promptRoleMeta"
      :lineage-entries="lineageEntries"
      @open="emit('open-field', $event)"
      @clear-filters="resetFilters"
    />

    <!-- 连线图 = 「形状 / 交接」视图（2026-12-10 各司其职）：字段级属性不在画布上展开，
         点芯片只做「高亮这条路线 + 给出定位条」，字段详情与字段清单都回到字段表。 -->
    <DataFlowGraph
      v-else
      :key="`${stage}-${reloadTick}`"
      :stage="stage"
      :focus-family="focusFamily"
      :drift-fields="[...driftFieldIds]"
      @changed="emit('changed')"
      @stage="emit('stage', $event)"
      @open-in-table="onOpenInTable"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import StageFieldTable from './StageFieldTable.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import DataFlowGraph from './DataFlowGraph.vue'
import type { FlowChip } from './dataFlow'
import { familyZh } from './orchestratorCopy'
import { localStorageSafe } from '@/utils/storage'

interface RoleMeta { id: string; label: string; hint: string }

type View = 'table' | 'graph'

const VIEWS: Array<{ id: View; label: string; hint: string }> = [
  {
    id: 'table',
    label: '字段表',
    hint: '一行一个字段，按数据族分组：产出方、字段角色、类型、去向、标记。查「这个字段谁产出、交给谁」用这张表。',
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
  /** 阶段字段路由仍在加载：让字段表显示加载态，而不是先报「未声明字段路由」 */
  loading?: boolean
  driftFieldIds: Set<string>
  promptRoleMeta: RoleMeta[]
  focusFamily: string
  focusSkill?: string
  lineageEntries?: Array<{ skillId: string; field: string; consumers: string[]; note?: string }>
  reloadTick: number
  /** 跨阶段字段索引（Orchestrator 的 globalFieldIndex）：同一框里给出「别的阶段也用到」 */
  globalIndex?: Array<{ stageId: string; stageName: string; fieldId: string }>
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
    const raw = localStorageSafe.getItem(PREF_KEY)
    return raw === 'graph' ? 'graph' : 'table'
  } catch {
    return 'table'
  }
}
const view = ref<View>(readPref())
/* 术语解释就地展开（默认收起）：只解释首屏出现的四个词，完整词条在 /admin/glossary */
const showGlossary = ref(false)
/* 表格视图是 v-if 挂载：来回切时把阅读位置带过去，不让读者从第 40 行被丢回第 1 行 */
const tableRef = ref<InstanceType<typeof StageFieldTable> | null>(null)
const tableScrollTop = ref(0)

function setView(next: View, opts: { keepScroll?: boolean } = {}) {
  if (view.value === next) return
  if (view.value === 'table' && next !== 'table') {
    tableScrollTop.value = tableRef.value?.getScrollTop?.() ?? 0
  }
  view.value = next
  try {
    localStorageSafe.setItem(PREF_KEY, next)
  } catch {
    /* 存不下不影响本次切换 */
  }
  /* 连线图「在字段表查看」会紧接着定位到某一行（keepScroll:false）——先写回旧位置
     会和那次定位抢同一个 nextTick，看起来像点了没反应。 */
  if (next === 'table' && opts.keepScroll !== false) {
    void nextTick(() => tableRef.value?.setScrollTop?.(tableScrollTop.value))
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
/* 族数按**当前筛选结果**算：带筛选时还报全量族数，读者会拿它跟表里的组数对不上
   （Skill 详情跳进来时最明显：表里 1 个产出方，角标却写 14 个族）。 */
const familyCount = computed(() => new Set(filteredChips.value.map((c) => c.family)).size)

/* ===== 筛选（2026-12-05 收尾：从撤掉的「字段路由」页签搬来） =====
   搜索覆盖三样东西：字段 id、业务描述、产出方 id。读者手上的线索通常就是其中之一
   （按 id 排障 / 按含义找字段 / 按「哪个 Skill 产出的」反查）。 */
const keyword = ref('')
const roleFilter = ref('')
const producerFilter = ref('')
/* 数据族筛选（2026-12-10）：连线图退成形状视图后，按族收窄这件事只在这张表里做 */
const familyFilter = ref('')
/** 从连线图「在字段表查看」带过来的字段：表格滚到该行并闪一下 */
const tableFocusField = ref('')

/* 从 Skill 详情「查看全部 N 项」进来（2026-12-10）：必须**同时切到字段表**。
   筛选只作用在表上——停在连线图时读者看到的是一张没变化的画布，会以为跳转没生效。
   这里直接改 view，不走 setView：跳转是一次性语境，不该覆盖读者记住的视图偏好。 */
watch(
  () => props.focusSkill,
  (sk) => {
    if (sk && sk.trim()) {
      keyword.value = sk.trim()
      view.value = 'table'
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

/* 筛选 options（含「全部」空值档）：维度名由 MkPillSelect 的 label 承担，
   选项里不再复读「全部角色 / 全部数据族」。 */
const roleSelectOptions = computed(() => [
  { value: '', label: '全部' },
  ...roleOptions.value.map((r) => ({ value: r.id, label: r.label }))
])
const producerSelectOptions = computed(() => [
  { value: '', label: '全部' },
  ...producerOptions.value.map((p) => ({ value: p, label: p }))
])
/* 族名显示中文（familyZh），原值进 title 备查——与画布上的族名同一套口径 */
const familySelectOptions = computed(() => [
  { value: '', label: '全部' },
  ...[...new Set(props.chips.map((c) => c.family))].sort().map((f) => ({ value: f, label: familyZh(f) })),
])

const filterActive = computed(() => !!(keyword.value.trim() || roleFilter.value || producerFilter.value || familyFilter.value))

const filteredChips = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return props.chips.filter((c) => {
    if (familyFilter.value && c.family !== familyFilter.value) return false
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
  familyFilter.value = ''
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

/** 连线图「在字段表查看」：切回表格并把筛选清掉（被筛掉的字段滚不过去也看不到），
    再把这个字段交给表格做定位高亮。 */
function onOpenInTable(chip: FlowChip, stageId?: string) {
  setView('table', { keepScroll: false })
  resetFilters()
  /* 上游桥接字段不在本阶段的表里（连线图会把它展示成参考卡）：
     先去产出方阶段，再定位——直接设焦点会在旧表里查无此行，点击看起来像没反应。 */
  if (stageId && stageId !== props.stage) emit('stage', stageId)
  tableFocusField.value = ''
  nextTick(() => { tableFocusField.value = chip.fieldId })
}

/* 切阶段时清空筛选：上一阶段的筛选条件在新阶段多半一条也命中不了，
   留着会让读者看到一张空表却不知道是「真没有」还是「筛掉了」。 */
watch(() => props.stage, () => {
  resetFilters()
  /* 换了阶段，行号没有意义：回到表头，别停在新阶段的中段 */
  tableScrollTop.value = 0
  void nextTick(() => tableRef.value?.setScrollTop?.(0))
})

/* 本表口径写清楚（Request D 病根 5：同一概念三套数字）。 */
const countHint = computed(() => `本页签：${chipCount.value} 条字段路由行（一条 = 产出方 × 字段）${filterActive.value ? `，当前筛选命中 ${filteredChips.value.length} 条` : ''}。
这与页签上的「N 个」名册 Skill 数不同源——名册数是编排名录条目，
路由行是编排文件里逐字段的声明。栅栏遥测的硬闸/决策门计数又是第三套数。
注意「条字段路由」与连线图里的「N 字段」也不同源：前者按产出方展开、同一字段可多行，
后者该阶段去重后的字段定义数。`)
</script>

<style scoped>
/* 术语 ⓘ：贴统计读数右侧，小圆钮；展开后是一条三行的解释卡 */
.sfb__gloss-btn {
  flex: none;
  /* v4 可点下限 24px + 文本三档下限：18px/11px 会被巡检判为不可达/档外 */
  width: 24px; height: 24px; border-radius: 50%;
  border: 1px solid var(--mk-line);
  background: transparent; color: var(--mk-muted);
  font-size: 12px; line-height: 1; cursor: pointer;
}
.sfb__gloss-btn:hover, .sfb__gloss-btn.is-on {
  color: var(--mk-blue-text);
  border-color: color-mix(in srgb, var(--mk-blue) 45%, var(--mk-line));
}
/* 4K 档（2026-12-13 Batch 3）：正文 20px 时 12px 的圆钮字成了同屏最小字，
   热区也偏小；圆钮与字号一起抬到 32 / 17，并入 micro 档。 */
@media (min-width: 3400px) {
  .sfb__gloss-btn { width: 32px; height: 32px; font-size: 17px; }
}
.sfb__gloss {
  display: grid; gap: 6px;
  max-width: 720px;
  padding: 8px 12px 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-md, 8px);
  background: var(--mk-surface);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.55;
}
.sfb__gloss-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.sfb__gloss-title { color: var(--mk-faint); font-weight: 600; }
.sfb__gloss-close {
  width: 20px; height: 20px; border: 0; border-radius: 50%;
  background: transparent; color: var(--mk-faint); font-size: 11px; cursor: pointer;
}
.sfb__gloss-close:hover { background: color-mix(in srgb, var(--mk-line) 45%, transparent); color: var(--mk-ink); }
/* 词 + 一句话：左侧词条定宽，右侧解释换行；比三段流水文字好扫读 */
.sfb__gloss-list { display: grid; gap: 4px; margin: 0; }
.sfb__gloss-row {
  display: grid;
  grid-template-columns: 7.2em minmax(0, 1fr);
  gap: 8px;
  align-items: baseline;
  padding-top: 4px;
  border-top: 1px dashed color-mix(in srgb, var(--mk-line) 55%, transparent);
}
.sfb__gloss-row:first-child { border-top: 0; padding-top: 0; }
.sfb__gloss-row dt { color: var(--mk-ink); font-weight: 700; }
.sfb__gloss-row dd { margin: 0; }
.sfb__gloss-row em { color: var(--mk-amber); font-style: normal; font-weight: 600; }
/* 文字链接走 blue-text：暗色下 --mk-blue 对卡面只有 3.5:1（2026-12-13 对比度复核）。 */
.sfb__gloss-link { color: var(--mk-blue-text); text-decoration: none; width: max-content; }
.sfb__gloss-link:hover { text-decoration: underline; }
/* 单列显式 minmax(0,1fr)：隐式 auto 轨道的下限是 max-content，表格的最小宽度会顶穿容器。 */
.sfb {
  /* 工具条控件统一高度：桌面 30 与连线图工具栏（--dfg-ctl-h）同档；
     ≤900 跟 MkSelect 的窄屏触控下限（36）一起抬，避免同一行两三种盒高。 */
  --sfb-ctl-h: 30px;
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
.sfb__views { display: inline-flex; padding: 2px; border-radius: var(--wf-radius-md); background: color-mix(in srgb, var(--mk-line) 34%, transparent); }
.sfb__view {
  /* 行内控件同高（2026-12-10 用户「大大小小 UI 都不一致」）：同一行的视图切换 / 搜索框 /
     筛选下拉 / 清除按钮全部取 --sfb-ctl-h。此前 28 / 32 / 36 三种高度混排，
     900px 窗口下最明显（下拉被窄屏触控规则抬到 36，搜索仍是 28）。 */
  /* 胶囊容器本身留 2px 内衬：按钮取 --sfb-ctl-h - 4，容器总高才与同行控件一致 */
  height: calc(var(--sfb-ctl-h) - 4px);
  padding: 0 12px;
  display: inline-flex;
  align-items: center;
  border: none;
  border-radius: var(--wf-radius-sm);
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  cursor: pointer;
}
.sfb__view.is-on { background: var(--mk-surface); color: var(--mk-ink); box-shadow: var(--wf-shadow-raised); }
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
  height: var(--sfb-ctl-h);
  padding: 0 26px 0 9px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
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
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface);
  box-shadow: var(--wf-shadow-overlay);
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
/* 2026-12-17 全站筛选归一：卡头同款 MkPillSelect（AdminFilterSelect），不再用表单语 MkSelect。
   MkSelect 原本跟随 --mk-ctrl-h（4K 档 40）把工具条从 30 撑到 38，切到连线图又落回 30；
   这里统一钉到 --sfb-ctl-h，与视图切换 / 搜索 / 连线图工具条同高。 */
.sfb__bar :deep(.sfb__select) { min-width: 0; }
.sfb__bar :deep(.sfb__select .mk-pill) { height: var(--sfb-ctl-h); }
/* 工具栏内的 .mk-btn--sm 也取同一高度：它在 ≤900 时仍是 32，而下拉已被触控规则抬到 36 */
.sfb__bar .mk-btn--sm { height: var(--sfb-ctl-h); }
/* 放在基础规则之后：同特异度下后写的赢，窄屏触控档才能真正覆盖 30 → 36 */
@media (max-width: 900px) { .sfb { --sfb-ctl-h: 36px; } }
</style>
