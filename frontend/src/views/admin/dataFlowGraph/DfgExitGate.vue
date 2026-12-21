<template>
  <!-- ===== ② 出口移交（跨阶段输出） ===== -->
  <div v-if="flow && exitVisible.length" class="dfg-col dfg-col--down">
    <!-- 列头按语义分支（2026-12-09）：链尾阶段（画像 / 仿真）没有跨阶段 handoff，
         卡片标题已经是「写回学习者状态」，列头再写「下游交接」就是两句话互相打架。
         用户走查正是据此以为 reusableFoundations 被移交给了下游。 -->
    <div class="dfg-col__head"><span>{{ flow.exitKind === 'orchestrator' ? '编排层汇总' : flow.exitTo ? '下游交接' : '状态写回' }}</span></div>
    <section v-if="flow && exitVisible.length" data-card-key="__exit__" data-gate-anchor="__exit__" class="dfg-gate dfg-gate--exit" :class="{ 'is-flash': flashKey === '__exit__', 'is-sink': flow.exitKind === 'orchestrator' }" :style="{ '--hz': toneOf(flow.exitTo?.stageId || flow.stageId).hue }" @mouseenter="$emit('update:hoverCard', '__exit__')" @mouseleave="$emit('update:hoverCard', '')">
      <header class="dfg-gate__head">
        <span class="dfg-gate__icon" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h15" /><path d="m13 6 6 6-6 6" /></svg></span>
        <div class="dfg-gate__title">
          <button
            v-if="flow.exitTo"
            type="button"
            class="dfg-gate__src"
            :title="`前往 ${flow.exitTo?.stageName}（${flow.exitTo?.stageId}-agent），看这些字段在那边是怎么被消费的`"
            @click="$emit('switch-stage', flow.exitTo.stageId)"
          >出口 · {{ stageZh(flow.exitTo.stageId) }}</button>
          <strong v-else-if="flow.exitKind === 'orchestrator'" :title="`本阶段没有 ${flow.agentId} 的路由行：所有产出以 handoff 回传编排层（不是写回状态库，也不交给下一阶段）`">回传编排层</strong>
          <strong v-else title="本阶段是链尾：字段最终写回学习者状态库，不再移交给下一阶段">出口 · 写回学习者状态</strong>
        </div>
        <span class="dfg-gate__count">{{ exitVisible.length }} 字段</span>
        <button type="button" v-for="p in farPorts['__exit__'] || []" :key="p.dir + p.peer" class="dfg-step__port" @click="$emit('focus-card', p.peer)">来自 {{ p.peerLabel }}<b>{{ p.count }}</b></button>
      </header>
      <!-- 编排层汇总（2026-12-10）：这些字段不是「移交给下游」，也不是「写回状态库」，
           而是每张产出卡 handoff 回本阶段 agent 的原样回传。32 个字段全列出来会把出口卡
           拉到 20 行（实测整图高度翻倍、适配缩放 96%→56%）；字段在各自产出卡上已经列过，
           这里只报总数。 -->
      <p v-if="flow.exitKind === 'orchestrator'" class="dfg-gate__sink" :title="`${exitVisible.length} 个字段回传本阶段编排层，逐字段见各自产出卡`">
        {{ exitVisible.length }} 个字段回传编排层，逐字段见产出卡
      </p>
      <FlowChipGroups
        v-else
        :chips="exitVisible"
        role="exit"
        card-key="__exit__"
        :chip-title="chipTitle"
        :focus-id="focusId"
        :related-ids="relatedIds"
        :family-focus="familyFocus"
        :hover-family="hoverFamily"
        :hover-chip="hoverChip"
        :hover-card="hoverCard" :drift-field-ids="driftFieldSet"
        @open="$emit('open-field', $event)"
        @hover-chip="$emit('update:hoverChip', $event)"
        @hover-family="$emit('update:hoverFamily', $event)"
        @trace="$emit('trace-family', $event)"
      />
    </section>
  </div><!-- /下游列 -->
</template>

<script setup lang="ts">
import type { FlowChip, StageFlow } from '../dataFlow'
import { stageZh } from '../orchestratorCopy'
import FlowChipGroups from '../FlowChipGroups.vue'
import { toneOf } from './helpers'
import type { FarPort } from './types'

defineProps<{
  flow: StageFlow | undefined
  exitVisible: FlowChip[]
  flashKey: string
  farPorts: Record<string, FarPort[]>
  chipTitle: (c: FlowChip) => string
  focusId: string
  relatedIds: Set<string>
  familyFocus: string
  hoverFamily: string
  hoverChip: string
  hoverCard: string
  driftFieldSet: Set<string>
}>()

defineEmits<{
  'update:hoverCard': [string]
  'update:hoverChip': [string]
  'update:hoverFamily': [string]
  'switch-stage': [string]
  'focus-card': [string]
  'open-field': [FlowChip]
  'trace-family': [string]
}>()
</script>
