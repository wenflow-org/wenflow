<!--
  跨阶段字段血缘条：
  输入字段集合，按编排文件的 handoff 声明推导：
    产出 → 同阶段桥接（转交）→ 下游阶段直接消费 / 读取。
-->
<template>
  <div class="flb">
    <p v-if="!nodes.length" class="flb__empty">
      编排文件没有为该字段声明跨阶段交接，链路止步于本阶段。
    </p>
    <ol v-else class="flb__track">
      <li
        v-for="n in nodes"
        :key="`${n.stageId}|${n.agentId}|${n.role}`"
        class="flb__node"
        :class="`flb__node--${n.role}`"
      >
        <span class="flb__stage mono" :title="stageTitle(n.stageId)">{{ n.stageId }}</span>
        <strong class="flb__agent mono" :title="n.agentId">{{ agentLabel(n.agentId) }}</strong>
        <span class="flb__role">{{ roleLabel(n.role) }}</span>
        <span class="flb__count" :title="n.fields.join('\n')">{{ n.fields.length }} 字段</span>
        <span v-if="n.note" class="flb__note" :title="n.note">{{ n.note }}</span>
      </li>
    </ol>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { buildFieldLineage, STAGE_LABELS, type DefStepLike, type LineageNode } from './dataFlow'
import type { StageDetailLike } from './dataFlow'

const props = defineProps<{
  stageId: string
  fieldIds: string[]
  family?: string
  details: Record<string, StageDetailLike | null>
  defs: Record<string, DefStepLike[]>
  stageNames: Record<string, string>
}>()

const nodes = computed<LineageNode[]>(() =>
  buildFieldLineage(props.stageId, props.fieldIds, props.details, props.defs, props.stageNames),
)

const ROLE_LABEL: Record<LineageNode['role'], string> = {
  produce: '产出',
  transit: '转交',
  consume: '消费',
}
function roleLabel(role: LineageNode['role']) {
  return ROLE_LABEL[role]
}
function stageTitle(id: string) {
  return `${id} · ${props.stageNames[id] || STAGE_LABELS[id] || id}`
}
function agentLabel(agentId: string) {
  return agentId.replace(/^skill:/, '')
}
</script>

<style scoped>
.flb { min-width: 0; }
.flb__empty {
  margin: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.flb__track {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-3) 22px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.flb__node {
  --flb-role: var(--mk-muted);
  position: relative;
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: center;
  gap: 2px 8px;
  min-width: 132px;
  max-width: 240px;
  padding: 7px 10px 7px 9px;
  box-sizing: border-box;
  border: 1px solid var(--mk-line);
  border-left: 3px solid var(--flb-role);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface);
}
.flb__node + .flb__node::before {
  /* 2026-12-22 R16：节点箭头改纯 CSS 折线（不依赖 → 字体字形）。 */
  content: '';
  position: absolute;
  left: -18px;
  top: 50%;
  width: 6px;
  height: 6px;
  border-top: 1.5px solid var(--mk-faint);
  border-right: 1.5px solid var(--mk-faint);
  transform: translateY(-50%) rotate(45deg);
}
.flb__node--produce { --flb-role: var(--mk-blue); }
.flb__node--transit { --flb-role: var(--mk-faint); }
.flb__node--consume { --flb-role: var(--mk-green); }
.flb__stage {
  grid-column: 1 / -1;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.flb__agent {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-ink);
}
.flb__role {
  justify-self: end;
  font-size: var(--mk-fs-micro);
  color: var(--flb-role);
}
.flb__count {
  grid-column: 1 / -1;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
}
.flb__note {
  grid-column: 1 / -1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
</style>
