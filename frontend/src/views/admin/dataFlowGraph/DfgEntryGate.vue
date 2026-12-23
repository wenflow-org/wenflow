<template>
  <!-- ===== ① 入口交接（跨阶段输入） ===== -->
  <section v-if="flow && entryVisible.length" data-card-key="__entry__" class="dfg-gate dfg-gate--entry" :class="{ 'is-flash': flashKey === '__entry__' }" :style="{ '--hz': toneOf(flow.entryFrom?.stageId || '').hue }" @mouseenter="$emit('update:hoverCard', '__entry__')" @mouseleave="$emit('update:hoverCard', '')">
    <header class="dfg-gate__head">
      <span class="dfg-gate__icon" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v13" /><path d="m6 11 6 6 6-6" /><path d="M5 21h14" /></svg></span>
      <div class="dfg-gate__title">
        <!-- 卡题即「切到对端阶段」入口（2026-10-13 删掉顶部概览条后把跳转能力挪到这里：
             顶部那条与这两张卡是同一条事实的复读，而跳转是唯一不能跟着丢的能力） -->
        <button
          type="button"
          class="dfg-gate__src"
          :title="`前往 ${flow.entryFrom?.stageName}（${flow.entryFrom?.stageId}-agent），看这些字段在那边是怎么产出的`"
          @click="$emit('switch-stage', flow.entryFrom!.stageId)"
        >入口 · {{ stageZh(flow.entryFrom?.stageId || '') }}</button>
        <!-- 入口卡与出口卡同构：字段数由右侧「N 字段」徽章给出，对端 agent 由上面卡题
             title 给出——此处不再复读一句「N 个字段经 X-agent 移交本阶段」
             （2026-11-02 走查：出口卡那句已同批删除） -->
      </div>
      <span class="dfg-gate__count">{{ entryVisible.length }} 字段</span>
      <!-- 悬空入口（2026-12-10）：上游字段在本图没有可见落点。两种情况——
           ① 消费它的 skill 在「旁路」里（勾选展开就能看到线）；
           ② 本阶段 routings 没声明消费方（无交接装配器的阶段，见 #180）。
           卡上直说，别让人以为画布坏了。 -->
      <span
        v-if="entryUnlinked"
        class="dfg-gate__dangling"
        title="上游移交字段在本图没有可见落点：消费它的 skill 可能在「旁路」里（勾选展开即可看到连线），或本阶段 routings 未声明消费方"
      >移交未落线</span>
      <button type="button" v-for="p in farPorts['__entry__'] || []" :key="p.dir + p.peer" class="dfg-step__port" @click="$emit('focus-card', p.peer)">{{ p.dir === 'out' ? '下游' : '来自' }} {{ p.peerLabel }}<b>{{ p.count }}</b></button>
    </header>
    <!-- 默认按数据族折叠（2026-12-02）：组行承担「读到哪一族、多少字段」，
         点开才出叶子；连线锚点取组行（见 renderEdges 的 group 回退） -->
    <FlowChipGroups
      :chips="entryVisible"
      role="entry"
      card-key="__entry__"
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
</template>

<script setup lang="ts">
import type { FlowChip, StageFlow } from '../dataFlow'
import { stageZh } from '../orchestratorCopy'
import FlowChipGroups from '../FlowChipGroups.vue'
import { toneOf } from './helpers'
import type { FarPort } from './types'

defineProps<{
  flow: StageFlow | undefined
  entryVisible: FlowChip[]
  entryUnlinked: boolean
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
