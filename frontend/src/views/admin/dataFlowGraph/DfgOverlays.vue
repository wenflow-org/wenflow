<template>
  <!-- 字段定位条（2026-12-10 各司其职）：点芯片不再开字段抽屉——画布只负责「这是哪条路线」，
       高亮连线 + 打开跨阶段血缘条；字段的定义/清单回字段表，Skill 契约回 Skill 详情。
       放在缩放层之外：定位条是**动作入口**，不能跟着画布缩到 55%。 -->
  <div v-if="peek" class="dfg-peek" role="status">
    <span class="dfg-peek__dot" :style="{ background: peek.hue }"></span>
    <strong class="dfg-peek__name">{{ peekName }}</strong>
    <span class="dfg-peek__id mono">{{ peek.fieldId }}</span>
    <span class="dfg-peek__fam" :style="{ '--hz': peek.hue }">{{ familyZh(peek.family) }}</span>
    <span class="dfg-peek__spacer"></span>
    <button
      type="button"
      class="mk-btn mk-btn--sm"
      :title="peekInStage
        ? '切到字段表并定位到这一行（字段定义 / 约束 / 写入方都在那边）'
        : `这个字段由「${stageZh(peekOwnerStage)}」产出，本阶段表里没有它——切到产出方阶段的字段表定位`"
      @click="$emit('open-in-table')"
    >{{ peekInStage ? '在字段表查看' : `去「${stageZh(peekTableStage)}」字段表` }}</button>
    <button v-if="peekProducerIsSkill" type="button" class="mk-btn mk-btn--sm" title="打开产出方 Skill 的契约页（收发清单 / Prompt / 运行时）" @click="$emit('open-producer-skill')">打开产出方 Skill</button>
    <button type="button" class="dfg-peek__close" aria-label="收起定位条" @click="$emit('update:peek', null)"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
  </div>

  <!-- 名册差集（2026-12-10 用户走查）：页签写「7 个」而画布只有 4 个，必须交代另外几个在哪。
       这些 skill 既没有 defStep、也没有字段路由行（后台/离线任务），本来就不在这张图的
       执行序里；**不画边、不并进主链**——那会凭空造出调用关系。放在缩放层之外，保持可读。 -->
  <div v-if="hiddenSkills.length" class="dfg-extra">
    <!-- 默认收成一行（2026-12-10 实测：展开态吃掉 104px，画布可视高度从 293 掉到 250，
         旁路行被挤到滚动区外）。它是对名册的交代，不该抢画布。 -->
    <button type="button" class="dfg-extra__toggle" :aria-expanded="extraOpen" @click="$emit('update:extraOpen', !extraOpen)">
      <svg class="dfg-extra__chev" :class="{ 'is-open': extraOpen }" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
      <span class="dfg-extra__label">不在本图执行序</span>
      <span class="dfg-extra__hint">名册里还有 {{ hiddenSkills.length }} 个：无编排步骤、不进字段路由（后台/离线任务），契约仍在 core</span>
    </button>
    <ul v-if="extraOpen" class="dfg-extra__list">
      <li v-for="s in hiddenSkills" :key="s.id" class="dfg-extra__item" :title="s.description || s.id">
        <span class="dfg-extra__head">
          <button type="button" class="dfg-extra__name dfg-extra__name--link" :title="`${s.id} · 打开 Skill 详情核对契约`" @click="$emit('open-skill-detail', s.id)">{{ s.name || s.id.replace(/^skill:/, '') }}</button>
          <code class="dfg-extra__id">{{ s.id.replace(/^skill:/, '') }}</code>
          <span
            class="dfg-extra__tag"
            :class="{ 'is-none': !hasContract(s.id) }"
            :title="hasContract(s.id) ? 'prompts/core 里有它的契约文件；aux 型按设计不进字段路由，所以图上没有它' : 'handler-only：确定性代码实现，prompts/core 里没有它的契约文件'"
          >{{ hasContract(s.id) ? '有契约' : '无契约' }}</span>
        </span>
        <!-- 名册里的 description 就是「它什么时候被调、干什么」的唯一说明（编排文件里没有它）：
             摆出来，这一块才读得成「离线/后台维护」而不是「几个不知名的 skill」。 -->
        <span v-if="s.description" class="dfg-extra__desc">{{ s.description }}</span>
      </li>
    </ul>
  </div>

  <!-- 芯片去向图例（2026-11-11 困惑测试 #57）2026-11-29 降噪：整段收进 .dfg-legend 的 title。 -->

  <!-- 桥接闸口抽屉（2026-12-09）：胶囊点击后在这里看它整装并分发给下游的字段清单。
       胶囊不在画布上展开字段——一旦原地展开就会把自己撑回一张大卡，降级成中间态就白做了。 -->
  <Teleport to="body">
    <div v-if="gateDetail" class="mk-drawer">
      <div class="mk-drawer__mask" @click="$emit('close-gate')"></div>
      <aside class="mk-drawer__panel dfg-drawer" role="dialog" aria-label="分发详情">
        <header class="mk-drawer__head">
          <div class="mk-drawer__heading">
            <h3 class="mk-drawer__title">{{ gateDetail.name }}<span class="dfg-gate-detail__badge">分发</span></h3>
            <p class="mk-drawer__sub mono">{{ gateDetail.agentId }} · 整装后分发给下游 Skill，共 {{ gateDetail.chips.length }} 字段</p>
          </div>
          <button type="button" class="mk-drawer__close" aria-label="关闭" @click="$emit('close-gate')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
        </header>
        <div class="mk-drawer__body dfg-drawer__body">
          <section class="dfg-section">
            <header class="mk-section__head"><h4>分发清单</h4></header>
            <p class="dfg-gate-detail__hint">这一层是确定性组装 / 分发，不产生新内容：下列字段来自上游交接，按目标 Skill 的需要整装后分送。</p>
            <!-- 清单模式：不接画布的聚光灯状态（打开字段抽屉后 focusId 还在，
                 会把清单里无关的字段全压到 0.3 透明度——抽屉里的清单不该被画布的聚焦态拖暗） -->
            <FlowChipGroups
              :chips="gateDetail.chips"
              role="gate"
              default-open
              flat
              :card-key="gateDetail.agentId"
              :chip-title="chipTitle"
              focus-id=""
              :related-ids="emptyIds"
              family-focus=""
              hover-family=""
              :hover-chip="hoverChip"
              :hover-card="hoverCard"
              :drift-field-ids="driftFieldSet"
              @open="$emit('open-field', $event)"
              @hover-chip="$emit('update:hoverChip', $event)"
              @hover-family="$emit('update:hoverFamily', $event)"
              @trace="$emit('trace-family', $event)"
            />
          </section>
        </div>
      </aside>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import type { FlowChip } from '../dataFlow'
import { familyZh, stageZh } from '../orchestratorCopy'
import FlowChipGroups from '../FlowChipGroups.vue'
import type { GateDetail, RosterSkill } from './types'

defineProps<{
  peek: FlowChip | null
  peekName: string
  peekOwnerStage: string
  peekInStage: boolean
  peekTableStage: string
  peekProducerIsSkill: boolean
  hiddenSkills: RosterSkill[]
  extraOpen: boolean
  hasContract: (id: string) => boolean
  gateDetail: GateDetail | null
  chipTitle: (c: FlowChip) => string
  hoverChip: string
  hoverCard: string
  driftFieldSet: Set<string>
  emptyIds: Set<string>
}>()

defineEmits<{
  'update:peek': [FlowChip | null]
  'update:extraOpen': [boolean]
  'open-in-table': []
  'open-producer-skill': []
  'open-skill-detail': [string]
  'close-gate': []
  'open-field': [FlowChip]
  'update:hoverChip': [string]
  'update:hoverFamily': [string]
  'trace-family': [string]
}>()
</script>
