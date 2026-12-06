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
      <div class="dfg-group__row">
        <button
          type="button"
          class="dfg-group__head"
          :data-group-key="`${cardKey}|${role}|${g.family}`"
          :data-group-family="g.family"
          :data-group-role="role"
          :aria-expanded="isOpen(g.family) ? 'true' : 'false'"
          :title="`${g.family} · ${g.count} 个字段，点击${isOpen(g.family) ? '收起' : '展开'}叶子字段`"
          @click="toggle(g.family)"
          @mouseenter="$emit('hover-family', g.family)"
          @mouseleave="$emit('hover-family', '')"
        >
          <i class="dfg-group__dot" :style="{ background: g.hue }"></i>
          <span class="dfg-group__name" :title="g.family">{{ familyZh(g.family) }}</span>
          <span class="dfg-group__count">{{ g.count }} 字段</span>
          <span v-if="g.hasHandoff" class="dfg-group__flag" title="组内字段有跨 Skill / 阶段移交">移交</span>
          <span v-if="g.hasAccumulate" class="dfg-group__flag dfg-group__flag--accum" title="组内有累积进学习者状态的字段">累积</span>
          <span v-if="g.hasInternal" class="dfg-group__flag" title="组内含内部字段">内部</span>
          <span v-if="groupHasDrift(g)" class="dfg-group__flag dfg-group__flag--drift" title="组内字段存在声明不一致（编排文件 / 契约声明与数据库登记不一致）">不一致</span>
          <span class="dfg-group__chev" aria-hidden="true">{{ isOpen(g.family) ? '▾' : '▸' }}</span>
        </button>
        <button
          type="button"
          class="dfg-group__trace"
          data-group-trace
          :data-group-trace-family="g.family"
          :title="`追踪「${g.family}」数据族跨阶段流转`"
          aria-label="追踪该数据族跨阶段流转"
          @click.stop="$emit('trace', g.family)"
        >追踪</button>
      </div>
      <div v-if="isOpen(g.family)" class="dfg-group__leaves">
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
          <span class="dfg-chip__name">{{ cleanFieldDescription(c.description, c.short) }}</span>
          <span v-if="(role === 'entry' || role === 'exit') && c.valueType" class="dfg-chip__type">{{ c.valueType }}</span>
          <span v-if="c.internal" class="dfg-chip__flag" title="内部字段">内部</span>
          <span v-if="c.accumulate" class="dfg-chip__flag dfg-chip__flag--accum" title="累积进学习者状态">累积</span>
          <span v-if="driftFieldIds.has(c.fieldId)" class="dfg-chip__flag dfg-chip__flag--drift" title="声明不一致：编排文件 / 契约声明与数据库登记不一致">不一致</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { groupChips, type FlowChip } from './dataFlow'
import { cleanFieldDescription, familyZh } from './orchestratorCopy'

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
}>()

defineEmits<{
  open: [chip: FlowChip]
  'hover-chip': [id: string]
  'hover-family': [family: string]
  /** 追踪该数据族跨阶段血缘（DataFlowGraph 在画布上方展开血缘条） */
  trace: [family: string]
}>()

const groups = computed(() => groupChips(props.chips))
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

/* 搜索命中叶子字段时自动展开它所在的分组（父组件把命中 id 放在 focusId） */
watch(() => props.focusId, (id) => {
  if (!id) return
  const hit = groups.value.find((g) => g.chips.some((c) => c.id === id))
  if (hit && !openFamilies.value.has(hit.family)) {
    const next = new Set(openFamilies.value)
    next.add(hit.family)
    openFamilies.value = next
  }
})

/* 切换阶段 / 显隐内部字段后重新收起，避免上一个阶段的展开状态串到新画面 */
watch(() => props.chips, () => { openFamilies.value = new Set() })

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
.dfg-groups { display: grid; gap: 4px; min-width: 0; width: 100%; flex: 1; }
.dfg-group { min-width: 0; transition: opacity 0.12s ease, filter 0.12s ease; }
.dfg-group.is-dimmed { opacity: 0.28; filter: saturate(0.35); }
.dfg-group__row { display: flex; align-items: stretch; gap: 4px; min-width: 0; }
.dfg-group__head {
  display: flex;
  align-items: center;
  flex: 1;
  gap: 6px;
  min-width: 0;
  height: 28px;
  max-width: 100%;
  padding: 0 8px;
  box-sizing: border-box;
  /* 中性底 + 左侧 3px 族色条（2026-12-05 第五轮）：
     原先整行底是 `--hz` 6% 混色，族色一旦是红（goalConversation #dc2626）
     整行就泛着暗红，读起来像一条报错。现在卡面回归中性，
     族色只留在左侧色条与那颗 6px 色点上——「这是哪一族」照样一眼可辨，
     但不再让某一个族色的明度决定整行的观感。 */
  border: 1px solid var(--mk-line);
  border-left: 3px solid var(--hz);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-graph-node-bg);
  font: inherit;
  color: var(--mk-ink);
  text-align: left;
  cursor: pointer;
}
.dfg-group__head:hover { border-color: var(--hz); }
.dfg-group.is-on .dfg-group__head {
  border-color: var(--hz);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--hz) 20%, transparent);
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
  background: var(--mk-graph-tag-bg);
  border-radius: var(--mk-radius-sm);
  padding: 0 5px;
  line-height: 1.7;
}
/* 组级标记（2026-12-05 第四轮）：「累积」上一轮被压成中性灰，与组头的计数混在一起，
   看不出「这组字段会写回学习者状态」。现在给它柔琥珀软标——与「触发/循环」同一支，
   全页琥珀只用于这类机制注释，不用于告警。漂移是真异常，走更饱和的琥珀档区分。 */
.dfg-group__flag--accum {
  color: var(--mk-role-trigger-ink);
  background: var(--mk-role-trigger-bg);
  border: 1px solid var(--mk-role-trigger-line);
}
.dfg-group__flag--drift { color: var(--mk-amber); background: var(--mk-amber-bg); }
.dfg-group__chev { margin-left: auto; flex-shrink: 0; color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.dfg-group__trace {
  flex: none;
  /* 2026-12-05 第二轮：文案从「踪」改「追踪」，28px 放不下两字，加到 40px */
  width: 40px;
  padding: 0;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-graph-node-bg);
  color: var(--mk-faint);
  font: inherit;
  font-size: var(--mk-fs-micro);
  cursor: pointer;
}
.dfg-group__trace:hover {
  border-color: var(--mk-blue);
  color: var(--mk-blue-text);
}
.dfg-group__leaves {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  margin: 4px 0 2px;
  padding-left: 8px;
  border-left: 2px solid color-mix(in srgb, var(--hz) 22%, transparent);
}

/* 叶子芯片（原 DataFlowGraph scoped 规则原样迁入；芯片内去掉了重复的 → 去向文字） */
.dfg-chip {
  display: inline-flex; align-items: center; gap: 6px;
  height: 28px; max-width: 100%;
  padding: 0 9px 0 7px;
  box-sizing: border-box;
  border: 1px solid color-mix(in srgb, var(--hz) 32%, var(--mk-line));
  border-left: 3px solid var(--hz);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-graph-node-bg);
  font: inherit; color: var(--mk-ink); text-align: left;
  cursor: pointer;
  transition: border-color 0.12s ease, box-shadow 0.12s ease, opacity 0.12s ease, filter 0.12s ease;
}
.dfg-chip:hover { border-color: var(--hz); }
.dfg-chip.is-dimmed { opacity: 0.3; filter: saturate(0.35); }
.dfg-chip.is-related { opacity: 1; filter: none; }
.dfg-chip.is-focused {
  border-color: var(--hz);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--hz) 24%, transparent);
  z-index: 4;
}
.dfg-chip__dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
.dfg-chip__name {
  font-size: var(--mk-fs-micro); font-weight: 700;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.dfg-chip__type {
  flex-shrink: 0; font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-faint);
  background: var(--mk-graph-tag-bg); border-radius: var(--mk-radius-sm); padding: 0 5px; line-height: 1.7;
}
.dfg-chip__flag {
  flex-shrink: 0; font-size: var(--mk-fs-micro); font-weight: 800; color: var(--fam-classroom);
  background: var(--mk-graph-flag-purple-bg); border-radius: var(--mk-radius-sm); padding: 0 5px; line-height: 1.8;
}
.dfg-chip__flag--accum { color: var(--fam-knowledge); background: var(--mk-amber-bg); }
.dfg-chip__flag--drift { color: var(--mk-amber); background: var(--mk-amber-bg); }
.dfg-chip.is-drift { border-color: var(--mk-amber); }
.dfg-group.has-drift .dfg-group__head { border-color: color-mix(in srgb, var(--mk-amber) 55%, var(--mk-line)); }

/* 暗色档：faint/muted 对照度由 token 承担，这里只补芯片/组行表面与族色提亮 */
html[data-theme='dark'] .dfg-group__head { background: color-mix(in srgb, var(--hz) 10%, var(--mk-surface)); }
html[data-theme='dark'] .dfg-chip { background: var(--mk-surface); color: var(--mk-graph-node-ink); }
html[data-theme='dark'] .dfg-chip__dot,
html[data-theme='dark'] .dfg-group__dot { filter: brightness(1.3); }
html[data-theme='dark'] .dfg-chip__flag { background: var(--mk-graph-flag-purple-bg); color: var(--mk-graph-flag-purple-ink); }
html[data-theme='dark'] .dfg-chip__flag--accum { background: var(--mk-amber-bg); color: var(--mk-graph-warn-ink); }
</style>
