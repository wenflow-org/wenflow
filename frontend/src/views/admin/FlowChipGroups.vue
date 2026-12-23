<!--
  字段分组列表（DataFlowGraph 的画布默认视觉单元）。

  2026-12-02 用户走查：单阶段画布把 29 条叶子字段全平铺，右栏被拉成一根细条、
  画布被迫缩到 74%。这里按 fieldId 首段（数据族 / namespace）折成 4–6 行分组，
  点开某组才展开叶子字段；芯片内的「→ path-kc-mapping + path-reviewer +2」
  重复路由文字已删除（有了分组与悬停聚光灯，路由信息放 title 与详情抽屉）。

  样式（.dfg-chip / .dfg-group）随之从 DataFlowGraph 移入本组件：Vue scoped
  样式不会穿透到子组件，芯片视觉必须跟模板同处一个作用域。
-->
<template>
  <div class="dfg-groups">
    <div
      v-for="g in groups"
      :key="g.family"
      class="dfg-group"
      :class="groupClass(g)"
      :style="{ '--hz': g.hue }"
    >
      <div v-if="!(flat && g.count === 1)" class="dfg-group__row">
        <!-- 2026-12-09 回到图内展开（用户）：不弹抽屉，点组行就把字段铺在本卡里。
             行首 SVG 箭头（原 ▸/▾ 字形）是真实的可展开标志；展开后仍然是「一行一个字段」的清单，
             不是流式胶囊，所以卡片只会变高、不会横向炸开。 -->
        <button
          type="button"
          class="dfg-group__head"
          :data-group-key="`${cardKey}|${role}|${g.family}`"
          :data-group-family="g.family"
          :data-group-role="role"
          :aria-expanded="isOpen(g.family) ? 'true' : 'false'"
          :title="groupTitle(g)"
          @click="toggle(g.family)"
          @mouseenter="$emit('hover-family', g.family)"
          @mouseleave="$emit('hover-family', '')"
        >
          <!-- 2026-12-21：展开箭头改走内联 SVG（U+25B8/U+25BE 在部分字体栈里缺字，渲染成 ☒）。
               旋转由 .is-open 承担，状态仍由按钮的 aria-expanded 承载。 -->
          <svg class="dfg-group__chev" :class="{ 'is-open': isOpen(g.family) }" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
          <i class="dfg-group__dot" :style="{ background: g.hue }"></i>
          <span class="dfg-group__name" :title="g.family">{{ familyZh(g.family) }}</span>
          <span class="dfg-group__count">{{ g.count }}</span>
          <!-- 组头只留两枚标记（2026-12-09 用户走查）：移交（数据真的往下走）与不一致（异常）。
               派生 / 累积 / 内部是字段的次要属性，五枚并排会把族名挤窄；它们退进 title
               与右侧详情抽屉，仍在 hover 时逐项可读（见 groupTitle）。 -->
          <span v-if="handoffFlag(g)" class="dfg-group__flag" :title="handoffFlagTitle(g)">{{ handoffFlag(g) }}</span>
          <span v-if="groupHasDrift(g)" class="dfg-group__flag dfg-group__flag--drift" title="组内字段存在声明不一致（编排文件 / 契约声明与数据库登记不一致）">不一致</span>
        </button>
        <!-- 2026-12-09：↗ 换成 ⇢。这颗不是跳转，是在本页按链路跟下去
             （traceFamily → traceTarget 覆盖层）；外链箭头会让人以为要点开新页面。 -->
        <button
          type="button"
          class="dfg-group__trace"
          data-group-trace
          :data-group-trace-family="g.family"
          :title="`追踪「${familyZh(g.family)}」跨阶段流转链路`"
          aria-label="展开该数据族跨阶段流转链路"
          @click.stop="$emit('trace', g.family)"
        ><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></svg></button>
      </div>
      <div v-if="isOpen(g.family) || (flat && g.count === 1)" class="dfg-group__leaves">
        <button
          v-for="c in g.chips"
          :key="`${role}-${c.id}`"
          type="button"
          class="dfg-chip"
          :class="chipClass(c)"
          :style="{ '--hz': c.hue }"
          :data-chip-id="c.id"
          :data-chip-role="role"
          :title="chipTitle(c)"
          @click="$emit('open', c)"
          @mouseenter="$emit('hover-chip', c.id)"
          @mouseleave="$emit('hover-chip', '')"
        >
          <i class="dfg-chip__dot" :style="{ background: c.hue }"></i>
          <!-- 只显示中文短名（2026-12-10）：整句契约当标签时，芯片行是
               「检查点（question/type/options/hint/correctOptionIds/expectedKeywords）…」，
               300px 卡里被截成两行还读不完。完整描述仍在 title（chipTitle 首行）与抽屉里。 -->
          <span class="dfg-chip__name">{{ fieldTitle(c.description, c.short) }}</span>
          <span v-if="(role === 'entry' || role === 'exit') && c.valueType" class="dfg-chip__type">{{ c.valueType }}</span>
          <!-- 行内只留「异常」这一枚标记（2026-12-09 用户走查）：
               「内部 / 派生 / 累积」是字段的次要属性，三枚一起挤在同一行时，
               把字段名压成了 `previou...`——读者最先要看的正是那个名字。
               这三项仍在 title（chipTitle 的「类型: …」）与右侧详情抽屉里完整给出，
               芯片行只负责「这是哪个字段」和「它有没有声明问题」。 -->
          <span v-if="driftFieldIds.has(c.fieldId)" class="dfg-chip__flag dfg-chip__flag--drift" title="声明不一致">不一致</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { groupChips, type FlowChip } from './dataFlow'
import { familyZh, fieldTitle } from './orchestratorCopy'

const props = defineProps<{
  chips: FlowChip[]
  role: 'entry' | 'exit' | 'gate' | 'in' | 'out'
  /** 所属卡片 key（步骤 agentId / __entry__ / __exit__）：组级连线锚点用 */
  cardKey: string
  chipTitle: (c: FlowChip) => string
  focusId: string
  relatedIds: Set<string>
  familyFocus: string
  hoverFamily: string
  hoverChip: string
  /** 当前悬停的卡片 key：卡级聚光灯（与它无关的组降透明） */
  hoverCard: string
  /** 声明不一致的字段 id（编排文件 ↔ DB 不一致）：芯片/分组挂琥珀「漂」标记 */
  driftFieldIds: Set<string>
  /** 挂载/换数据时默认展开全部数据族（2026-12-10 分发清单抽屉：这一层的内容就是字段清单，
      折着只剩四行「课堂上下文 1 移交」，抽屉等于没给东西） */
  defaultOpen?: boolean
  /** 清单模式（2026-12-10）：只有 1 个字段的数据族不画组头，直接列字段。
      抽屉里「课堂上下文 1 移交」+「课堂上下文」是同一行写两遍，画布上组头还带追踪按钮，不能删。 */
  flat?: boolean
  /** 本阶段出口（已按 fieldId 去重）的字段集合：步骤卡「产出」组的「移交」只数
      真正到达出口的字段（2026-12-21：左 32 / 右 33 的根因见 stageFlow.ts）。 */
  downstreamFieldIds?: Set<string>
}>()

defineEmits<{
  /** 点叶子字段：打开字段详情（只读检视 + 复制字段定位） */
  open: [chip: FlowChip]
  'hover-chip': [id: string]
  'hover-family': [family: string]
  /** 追踪该数据族跨阶段血缘（DataFlowGraph 在画布上方展开血缘条） */
  trace: [family: string]
}>()

const groups = computed(() => groupChips(props.chips))

/* 图内展开：每张卡独立维护展开的族。展开不改变卡片宽度，只让卡片变高，
   同排卡片按最高者对齐（grid 行高），连线锚点仍取卡片外框。 */
const openFamilies = ref<Set<string>>(new Set())
function isOpen(family: string) {
  return openFamilies.value.has(family)
}
function toggle(family: string) {
  const next = new Set(openFamilies.value)
  if (next.has(family)) next.delete(family)
  else next.add(family)
  openFamilies.value = next
}

/* 搜索命中字段时自动展开它所在的族（父组件把命中 id 放在 focusId） */
watch(() => props.focusId, (id) => {
  if (!id) return
  const hit = groups.value.find((g) => g.chips.some((c) => c.id === id))
  if (hit && !openFamilies.value.has(hit.family)) {
    const next = new Set(openFamilies.value)
    next.add(hit.family)
    openFamilies.value = next
  }
})

/* 换阶段 / 改显隐后收起，避免上一阶段的展开状态串到新画面；
   分发清单抽屉要求「一进来就是清单」，所以那里默认全展开 */
watch(() => props.chips, () => {
  openFamilies.value = props.defaultOpen
    ? new Set(groupChips(props.chips).map((g) => g.family))
    : new Set()
}, { immediate: true })

function chipClass(c: FlowChip) {
  const focused = !!props.focusId && props.focusId === c.id
  const sameField = !!props.focusId && props.relatedIds.has(c.id)
  const famHit = (!!props.familyFocus && props.familyFocus === c.family)
    || (!!props.hoverFamily && props.hoverFamily === c.family)
  const hoverHit = !!props.hoverChip && props.hoverChip === c.id
  const cardHit = !!props.hoverCard && props.hoverCard === props.cardKey
  const cardMiss = !!props.hoverCard && props.hoverCard !== props.cardKey
  return {
    'is-family': famHit,
    'is-focused': focused || hoverHit,
    'is-drift': props.driftFieldIds.has(c.fieldId),
    'is-related': sameField || famHit || hoverHit || cardHit,
    'is-dimmed': (!!props.focusId && !sameField && !focused)
      || (!!props.familyFocus && !famHit)
      || (!!props.hoverFamily && !famHit)
      || (!!props.hoverChip && props.hoverChip !== c.id && !sameField)
      || cardMiss,
    'is-inner': props.role === 'in',
    'is-exit': props.role === 'exit',
    'is-entry': props.role === 'entry',
  }
}

function groupHasDrift(g: ReturnType<typeof groupChips>[number]) {
  return g.chips.some((c) => props.driftFieldIds.has(c.fieldId))
}

/** 组头「移交」：入口/出口/输入组沿用「组内有 handoff 声明」的既有口径；
 *  步骤卡「产出」组改成只数真正到达本阶段出口的字段，并写明数量——
 *  否则「目标理解 32 移交」与右侧出口卡的 28 个字段看起来像同一件事的两个数。 */
function downstreamCount(g: ReturnType<typeof groupChips>[number]) {
  if (!props.downstreamFieldIds) return 0
  return g.chips.filter((c) => props.downstreamFieldIds!.has(c.fieldId)).length
}
function handoffFlag(g: ReturnType<typeof groupChips>[number]): string {
  if (props.role === 'out' && props.downstreamFieldIds) {
    const n = downstreamCount(g)
    if (!n) return ''
    return n < g.count ? `移交 ${n}` : '移交'
  }
  return g.hasHandoff ? '移交' : ''
}
function handoffFlagTitle(g: ReturnType<typeof groupChips>[number]): string {
  if (props.role === 'out' && props.downstreamFieldIds) {
    const n = downstreamCount(g)
    if (n && n < g.count) return `组内 ${g.count} 个字段，其中 ${n} 个到达本阶段出口；其余 ${g.count - n} 个只在本阶段内流转`
    return '组内字段全部到达本阶段出口'
  }
  return '组内字段有跨 Skill / 阶段移交'
}

/** 组头悬停全文（2026-12-09）：行内只留「移交 / 不一致」两枚标记，
   派生 / 累积 / 内部挪到这里，保证「收进 hover 就不再可读」不发生。 */
function groupTitle(g: ReturnType<typeof groupChips>[number]) {
  const bits = [`${g.family} · ${g.count} 个字段`]
  const attrs: string[] = []
  if (g.hasDerived) attrs.push('含派生字段')
  if (g.hasAccumulate) attrs.push('含跨轮累积')
  if (g.hasInternal) attrs.push('含内部字段')
  if (attrs.length) bits.push(attrs.join(' / '))
  bits.push(`点击${isOpen(g.family) ? '收起' : '展开'}`)
  return bits.join(' · ')
}

function groupClass(g: ReturnType<typeof groupChips>[number]) {
  const famHit = (!!props.familyFocus && props.familyFocus === g.family)
    || (!!props.hoverFamily && props.hoverFamily === g.family)
  const focusHit = !!props.focusId && g.chips.some((c) => props.relatedIds.has(c.id))
  const cardMiss = !!props.hoverCard && props.hoverCard !== props.cardKey
  return {
    'is-on': famHit || focusHit,
    'is-open': isOpen(g.family),
    'has-drift': groupHasDrift(g),
    'is-dimmed': (!!props.focusId && !focusHit)
      || (!!props.familyFocus && !famHit)
      || (!!props.hoverFamily && !famHit)
      || cardMiss,
  }
}
</script>

<style scoped>
.dfg-groups { display: grid; gap: 0; min-width: 0; width: 100%; flex: 1; }
.dfg-group { min-width: 0; transition: opacity 0.12s ease, filter 0.12s ease; }
.dfg-group + .dfg-group { border-top: 1px solid color-mix(in srgb, var(--mk-line) 70%, transparent); }
.dfg-group.is-dimmed { opacity: 0.28; filter: saturate(0.35); }
.dfg-group__row { display: flex; align-items: stretch; gap: 2px; min-width: 0; }
/* 组行不再是一枚带边框的胶囊（2026-12-09 图谱化）：它现在只是卡片里的一行清单，
   靠 30px 行高与细分隔线分块，避免「卡套组、组套字段」四五层边框叠成一团。 */
.dfg-group__head {
  display: flex;
  align-items: center;
  flex: 1;
  gap: 7px;
  min-width: 0;
  height: 30px;
  max-width: 100%;
  padding: 0 4px;
  box-sizing: border-box;
  border: 0;
  border-radius: var(--wf-radius-sm);
  background: transparent;
  font: inherit;
  color: var(--mk-ink);
  text-align: left;
  cursor: pointer;
  transition: background 0.12s ease;
}
/* 整行柔和高亮：悬停/选中都只给一层淡底 + 1px 内描边，
   不再用实心大色块把一整行涂成按钮。 */
.dfg-group__head:hover {
  background: color-mix(in srgb, var(--mk-blue) 10%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--mk-blue) 26%, transparent);
}
.dfg-group.is-on .dfg-group__head,
.dfg-group.is-on .dfg-group__head:hover {
  background: color-mix(in srgb, var(--mk-blue) 13%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--mk-blue) 40%, transparent);
}
.dfg-group__dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
.dfg-group__name {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dfg-group__count { flex-shrink: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.dfg-group__flag {
  flex-shrink: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-faint);
  background: transparent;
  border-radius: var(--wf-radius-sm);
  padding: 0 4px;
  line-height: 1.7;
}
/* 组级标记（2026-12-09）：累积不再是第二枚高饱和黄色胶囊，只留一层极轻的弱描边；
   组头已是唯一标记点（叶子不再原地展开），色块留给「选中链路」时的连线与节点。 */
.dfg-group__flag--accum {
  color: var(--mk-faint);
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--mk-role-trigger-ink) 18%, transparent);
}
/* 派生标记（2026-12-09 core v21 对齐）：虚线弱描边，和模型真实产出（实线/无色）区分开。
   后端从 clarification 派生的 understanding 兼容字段挂这一枚，不再冒充模型输出。 */
.dfg-group__flag--derived {
  color: var(--mk-faint);
  background: transparent;
  border: 1px dashed color-mix(in srgb, #4f46e5 34%, transparent);
}
.dfg-group__flag--drift { color: var(--mk-amber); background: var(--mk-amber-bg); }
/* 「看链路」从每行常驻的带框按钮降为悬停时才出现的轻量图标：
   收起态一列五六个按钮会把整张卡切成表格栅格。 */
.dfg-group__trace {
  flex: none;
  align-self: center;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  padding: 0;
  border: 0;
  border-radius: var(--wf-radius-sm);
  background: transparent;
  color: var(--mk-faint);
  font: inherit;
  font-size: var(--mk-fs-micro);
  cursor: pointer;
  transition: opacity 0.12s ease, color 0.12s ease, background 0.12s ease;
}
.dfg-group__trace > svg { display: block; }
.dfg-group__row:hover .dfg-group__trace,
.dfg-group__trace:focus-visible { opacity: 1; }
.dfg-group__trace:hover { color: var(--mk-blue-text); background: color-mix(in srgb, var(--mk-blue) 10%, transparent); }

/* 声明不一致：组行左缘一道细琥珀，提醒这一族里有字段对不上（不是整行告警） */
/* 行首展开箭头（2026-12-21 改内联 SVG）：旋转 = 展开态，不是选中态 */
.dfg-group__chev {
  flex-shrink: 0;
  width: 11px;
  height: 11px;
  color: var(--mk-faint);
  transition: color 0.12s ease, transform 0.12s ease;
}
.dfg-group.is-open .dfg-group__chev { color: var(--mk-muted); transform: rotate(90deg); }

/* 展开后的字段清单（2026-12-09 图内展开）：
   单列、每行一个字段，缩进 + 一条族色细导轨。不再用流式胶囊——宽卡里胶囊会乱折行，
   把整张卡的高度和连线锚点一起搅乱。 */
.dfg-group__leaves {
  display: grid;
  /* minmax(0,1fr)：auto 轨道会按最长的字段名撑到 max-content，
     一张卡里的长字段能把 300px 的卡撑到 1200px，整块画布横向溢出。 */
  grid-template-columns: minmax(0, 1fr);
  gap: 1px;
  margin: 2px 0 6px;
  padding-left: 12px;
  border-left: 1px solid color-mix(in srgb, var(--hz) 30%, transparent);
}
.dfg-chip {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  min-height: 26px;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--wf-radius-sm);
  background: transparent;
  color: var(--mk-muted);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}
.dfg-chip:hover { background: color-mix(in srgb, var(--mk-blue) 8%, transparent); color: var(--mk-ink); }
.dfg-chip.is-dimmed { opacity: 0.3; filter: saturate(0.35); }
.dfg-chip.is-related { opacity: 1; filter: none; }
.dfg-chip.is-focused {
  color: var(--mk-ink);
  background: color-mix(in srgb, var(--hz) 14%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--hz) 45%, transparent);
}
.dfg-chip__dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
.dfg-chip__name {
  flex: 1; min-width: 0;
  font-size: var(--mk-fs-micro); font-weight: 600;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.dfg-chip__type { flex-shrink: 0; font-size: 10px; color: var(--mk-faint); }
.dfg-chip__flag {
  flex-shrink: 0; font-size: 10px; font-weight: 700;
  color: var(--mk-faint);
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xs);
  padding: 0 4px; line-height: 1.6;
}
.dfg-chip__flag--accum { border-color: color-mix(in srgb, var(--mk-role-trigger-ink) 18%, transparent); }
.dfg-chip__flag--derived { border-style: dashed; border-color: color-mix(in srgb, #4f46e5 38%, transparent); }
.dfg-chip__flag--drift { color: var(--mk-amber); border-color: color-mix(in srgb, var(--mk-amber) 45%, transparent); }
.dfg-chip.is-drift { box-shadow: inset 2px 0 0 var(--mk-amber); }

.dfg-group.has-drift .dfg-group__head { box-shadow: inset 2px 0 0 color-mix(in srgb, var(--mk-amber) 55%, transparent); }

/* 暗色档：组行保持透明（2026-12-09 去框），只有悬停/选中才落底色 */
html[data-theme='dark'] .dfg-group__dot { filter: brightness(1.3); }

/* 4K 档（2026-12-13 Batch 3）：类型/标记两枚 10px 小签随主字号并到 micro 17；
   芯片 min-height 26 会被 17×1.6+2px 衬自然撑高，不会裁字。 */
@media (min-width: 3400px) {
  .dfg-chip__type,
  .dfg-chip__flag { font-size: 17px; }
}
</style>
