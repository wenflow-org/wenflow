<template>
  <!-- 桥接闸口（入口整装 / 分发）—— 2026-12-09 用户走查后降级为**链上中间态胶囊**：
       它是确定性组装/分发层，不是 LLM 节点，却和两张核心 Skill 卡同宽同高，
       既抢视觉焦点，又把 5 卡并排的链路撑到横向溢出。
       收成 156px 的紧凑胶囊（只报步号 / 名称 / 分发 / 字段数），字段清单交右侧抽屉，
       卡片永不原地展开——闸口一旦展开就会把自己撑回一张大卡，等于没降级。 -->
  <section v-if="step.kind === 'bridge-entry' && step.outputChips.length" :data-card-key="step.agentId" class="dfg-pill" :class="{ 'is-flash': flashKey === step.agentId }" :style="{ '--hz': toneOf(flowStageId).hue }" @mouseenter="$emit('update:hoverCard', step.agentId)" @mouseleave="$emit('update:hoverCard', '')">
    <button
      type="button"
      class="dfg-pill__btn"
      :data-gate-anchor="step.agentId"
      :title="`${step.agentId} · 分发 ${step.outputChips.length} 字段到下游 Skill（点击查看清单）`"
      @click="$emit('open-gate', step)"
    >
      <span class="dfg-pill__top">
        <span class="dfg-pill__idx">{{ step.sidecar ? '旁路' : step.index }}</span>
        <strong class="dfg-pill__name">{{ stepTitle(step) }}</strong>
      </span>
      <span class="dfg-pill__meta">
        <span class="dfg-pill__badge">分发</span>
        <span class="dfg-pill__count">{{ step.outputChips.length }} 字段</span>
      </span>
    </button>
  </section>

  <!-- 紧凑中间态（2026-12-10）：连续声明了同一 collapseGroup 的步骤合成一张卡。
       组内三步都是确定性代码服务（投影证据 → 清缓存 → 重算快照），各占一张 300px 卡
       会把主链拉成 4 列、整图缩到 46%。合并后主链只剩两段，执行序与 summary 仍在
       卡内逐行列着（展开式，不弹抽屉）——并的是展示，不是语义。 -->
  <section v-else-if="step.kind === 'service-group'" :data-card-key="step.agentId" class="dfg-step dfg-step--bare dfg-step--group" :class="{ 'is-flash': flashKey === step.agentId }" @mouseenter="$emit('update:hoverCard', step.agentId)" @mouseleave="$emit('update:hoverCard', '')">
    <header class="dfg-step__head">
      <span class="dfg-step__idx">{{ step.index }}</span>
      <strong class="dfg-step__name">{{ stepTitle(step) }}</strong>
      <span class="dfg-step__badge dfg-step__badge--svc" title="确定性代码服务：三步连续执行，没有字段路由">代码服务 ×{{ step.children?.length || 1 }}</span>
      <span class="dfg-step__spacer"></span>
    </header>
    <ol class="dfg-group-steps">
      <li v-for="c in step.children || []" :key="c.agentId" class="dfg-group-steps__item" :title="c.summary || c.agentId">
        <span class="dfg-group-steps__idx">{{ c.index }}</span>
        <span class="dfg-group-steps__name">{{ c.name }}</span>
        <span v-if="c.summary" class="dfg-group-steps__sum">{{ c.summary }}</span>
      </li>
    </ol>
  </section>

  <!-- 服务 / 跨阶段 / 无契约 Skill / aux 步骤（无字段契约，如实展示） -->
  <section v-else-if="step.kind === 'service' || step.kind === 'cross-agent' || step.kind === 'orphan' || step.kind === 'aux'" :data-card-key="step.agentId" class="dfg-step dfg-step--bare" :class="{ 'is-sidecar': step.sidecar, 'is-unresolved': step.unresolved, 'is-orphan': step.kind === 'orphan', 'is-aux': step.kind === 'aux', 'is-retired': isRetired(step), 'is-flash': flashKey === step.agentId }" @mouseenter="$emit('update:hoverCard', step.agentId)" @mouseleave="$emit('update:hoverCard', '')">
    <header class="dfg-step__head">
      <span class="dfg-step__idx">{{ step.sidecar ? '旁路' : step.index }}</span>
      <strong class="dfg-step__name">{{ stepTitle(step) }}</strong>
      <!-- aux 卡（2026-12-09 用户定稿「按 1 走：改措辞，不补声明」）：
           aux 按既有设计不进字段路由，0 输入 0 产出是如实的；原来打「0 产出」
           会被读成「它什么都没做」。改挂「旁挂」徽章，产物去向放到下面一行说明。 -->
      <span
        v-if="step.kind === 'aux'"
        class="dfg-step__badge dfg-step__badge--aux"
        title="aux 型 skill：按既有设计不进字段路由（不是漏声明）"
      >旁挂</span>
      <span
        v-else-if="step.kind !== 'orphan'"
        class="dfg-step__badge"
        :class="step.kind === 'service' ? 'dfg-step__badge--svc' : 'dfg-step__badge--cross'"
        :title="step.kind === 'service' ? '代码入口：由编排层直接调用，可能内部再发起 LLM skill 调用（见卡内「内部 LLM」行）' : '该步骤归属其它阶段，这里只展示引用'"
      >{{ step.kind === 'service' ? '代码服务' : '跨阶段引用' }}</span>
      <span v-else class="dfg-step__badge dfg-step__badge--svc" title="该 Skill 已注册，但没有声明任何字段的产出与输入（产出直接进会话消息，不走字段路由）">无字段路由</span>
      <span v-if="step.timing" class="dfg-step__badge dfg-step__badge--timing" :class="`is-${timingMeta(step.timing).tone}`" :title="timingMeta(step.timing).hint">{{ timingMeta(step.timing).label }}</span>
      <span v-if="step.unresolved" class="dfg-step__badge dfg-step__badge--warn" :title="UNRESOLVED_HINT">未解析</span>
      <span v-if="isRetired(step)" class="dfg-step__badge dfg-step__badge--svc" title="编排里仍保留这条声明，但自动入口已关闭">已停用</span>
      <span v-else-if="isLegacy(step)" class="dfg-step__badge dfg-step__badge--legacy" title="只在旧版 assisted 运行详情接入；blackbox 主链不调用这一步">仅 assisted</span>
      <span class="dfg-step__spacer"></span>
      <!-- 阶段名是中文，等宽只留给 agentId 这类机器串 -->
      <button v-if="step.fromStage" type="button" class="dfg-step__stage" @click="$emit('switch-stage', step.fromStage!)" title="跳到该阶段">前往 {{ stageZh(step.fromStage) }}</button>
    </header>
    <div class="dfg-step__sub">
      <span v-if="step.kind === 'orphan' || step.kind === 'aux' || step.kind === 'service'" class="dfg-step__agent mono" :title="step.agentId">{{ step.agentId }}</span>
      <!-- 2026-11-10：代码服务卡回答「这个转接节点到底做了什么」，不再直出
           input-framing 这类机器角色；没写 summary 的历史/新增服务仍退回角色名。 -->
      <span v-if="step.role && !step.summary" class="dfg-step__role">{{ step.role }}</span>
      <span v-if="step.condition" class="dfg-step__cond" :title="`定义原文：${step.condition}`">触发 {{ conditionText(step.condition) }}</span>
      <span v-if="step.loopOver" class="dfg-step__cond" :title="`循环对象原文：${step.loopOver}`">循环 {{ loopText(step.loopOver) }}</span>
      <button type="button" v-for="p in farPorts[step.agentId] || []" :key="p.dir + p.peer" class="dfg-step__port" @click="$emit('focus-card', p.peer)">{{ p.dir === 'out' ? '下游' : '来自' }} {{ p.peerLabel }}<b>{{ p.count }}</b></button>
    </div>
    <p v-if="step.summary" class="dfg-step__summary" :title="step.role">{{ step.summary }}</p>
    <!-- 运行时对象（2026-12-09）：代码服务的产物不进字段路由（routing 表里没有它的行），
         所以卡上原本是 0 输入 0 产出 → 读成「这一步什么都没做」。产物其实在
         编排定义的 variableGraph 里声明着（pendingCheckpoint / exitTicket / scenario …），
         由 step.variableNode 指过来。虚线框 = 不是路由字段，别拿它跟芯片混读。 -->
    <div v-if="step.internalVars?.length" class="dfg-step__vars" :title="`代码直接消费的运行时对象，不进字段路由：${step.internalVars.join(' / ')}`">
      <span class="dfg-step__varslabel">产出</span>
      <span v-for="v in step.internalVars" :key="v" class="dfg-step__var">{{ v }}</span>
    </div>
    <!-- 对象交给了谁（2026-12-10 用户：看不出装配给了谁）：虚线对象边在缩小时几乎看不见，
         卡上再写一行，任何缩放下都能读到。 -->
    <div v-if="step.feeds?.length" class="dfg-step__vars dfg-step__feeds" :title="`运行时对象直接传给：${step.feeds.map(cardLabelOf).join(' / ')}（不是字段路由，所以画虚线）`">
      <!-- 2026-12-22 R16：箭头说明改成中文标签，不再依赖符号字形（部分字体栈渲染成 ☒） -->
      <span class="dfg-step__varslabel">对象去向</span>
      <span v-for="t in step.feeds" :key="t" class="dfg-step__feed">{{ cardLabelOf(t) }}</span>
    </div>
    <!-- 内部 LLM（2026-12-10 用户：「代码服务」被读成纯代码，对外看很奇怪）。
         这一步由代码入口直接调用，但内部会发起真实的模型调用——标出来，别让运营
         以为这几张卡不花 token。 -->
    <div v-if="step.callsSkills?.length" class="dfg-step__vars dfg-step__llm" :title="`这一步内部会调用 LLM skill：${step.callsSkills.map(agentLabelOf).join(' / ')}（代码服务 ≠ 纯代码）`">
      <span class="dfg-step__varslabel">内部 LLM 调用</span>
      <span v-for="t in step.callsSkills" :key="t" class="dfg-step__llmname">{{ agentLabelOf(t) }}</span>
    </div>
    <div v-if="step.infraModels?.length" class="dfg-step__vars dfg-step__llm" :title="`这一步内部会调用基础设施模型：${step.infraModels.join(' / ')}（不归属 Skill，独立走 Infra 观测）`">
      <span class="dfg-step__varslabel">内部 Infra 模型</span>
      <span v-for="m in step.infraModels" :key="m" class="dfg-step__llmname">{{ m }}</span>
    </div>
    <!-- aux 产物去向（替换原来的「0 产出」读数）：说明它产出了什么、进了哪里。
         第二行是输入来源（2026-12-10）：YAML 里 aux 的 inputs 声明了消费，
         但没有路由行 → 图上没有入边；不写这一行会被读成「连输入都没有」。
         两行各自受 40 字约束（见 aux-step-display.test.ts），完整句意给 title。 -->
    <p v-if="step.auxNote" class="dfg-step__summary dfg-step__auxnote" :title="step.auxNote">{{ step.auxNote }}</p>
    <p v-if="step.auxConsume" class="dfg-step__summary dfg-step__auxnote dfg-step__auxconsume" :title="step.auxConsume">{{ step.auxConsume }}</p>
  </section>

  <!-- Skill 步骤卡 -->
  <section v-else :data-card-key="step.agentId" class="dfg-step" :class="{ 'has-inputs': step.inputChips.length, 'is-sidecar': step.sidecar, 'is-empty': step.kind === 'bridge-entry' && !step.inputChips.length && !step.outputChips.length, 'is-retired': isRetired(step), 'is-legacy': isLegacy(step), 'is-flash': flashKey === step.agentId }" :style="{ '--hz': stepHue(step) }" @mouseenter="$emit('update:hoverCard', step.agentId)" @mouseleave="$emit('update:hoverCard', '')">
    <header class="dfg-step__head">
      <span class="dfg-step__idx">{{ step.sidecar ? '旁路' : step.index }}</span>
      <!-- 卡题即「打开该 Skill 详情」：旅程里看到某步未解析/异常，入口必须和总览节点同一落点 -->
      <button
        v-if="step.agentId.startsWith('skill:')"
        type="button"
        class="dfg-step__name dfg-step__name--link"
        :title="step.agentId"
        @click="$emit('open-skill', step.agentId)"
      >{{ stepTitle(step) }}</button>
      <strong v-else class="dfg-step__name">{{ stepTitle(step) }}</strong>
      <span class="dfg-step__badge">Skill</span>
      <span v-if="step.timing" class="dfg-step__badge dfg-step__badge--timing" :class="`is-${timingMeta(step.timing).tone}`" :title="timingMeta(step.timing).hint">{{ timingMeta(step.timing).label }}</span>
      <span
        v-if="!hasContract(step.agentId)"
        class="dfg-step__badge dfg-step__badge--legacy"
        title="handler-only：确定性代码聚合，prompts/core 里没有它的契约文件（不是漏登记）"
      >无契约</span>
      <span v-if="step.unresolved" class="dfg-step__badge dfg-step__badge--warn" :title="UNRESOLVED_HINT">未解析</span>
      <span v-if="isRetired(step)" class="dfg-step__badge dfg-step__badge--svc" title="编排里仍保留这条声明，但自动入口已关闭">已停用</span>
      <span class="dfg-step__spacer"></span>
      <span class="dfg-step__count">{{ step.outputChips.length }} 产出</span>
    </header>
    <div class="dfg-step__sub">
      <span class="dfg-step__agent mono" :title="step.agentId">{{ step.agentId }}</span>
      <span v-if="step.condition" class="dfg-step__cond" :title="`触发条件原文：${step.condition}`">触发 {{ conditionText(step.condition) }}</span>
      <span v-if="step.loopOver" class="dfg-step__cond" :title="`循环对象原文：${step.loopOver}`">循环 {{ loopText(step.loopOver) }}</span>
      <button type="button" v-for="p in farPorts[step.agentId] || []" :key="p.dir + p.peer" class="dfg-step__port" @click="$emit('focus-card', p.peer)">{{ p.dir === 'out' ? '下游' : '来自' }} {{ p.peerLabel }}<b>{{ p.count }}</b></button>
    </div>
    <div class="dfg-step__body">
      <!-- 流入 -->
      <div v-if="step.inputChips.length" class="dfg-step__rows">
        <div class="dfg-step__row">
          <span class="dfg-step__rowlabel">流入</span>
          <FlowChipGroups
            :chips="step.inputChips"
            role="in"
            :card-key="step.agentId"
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
        </div>
      </div>
      <!-- 产出 -->
      <div v-if="step.outputChips.length" class="dfg-step__rows">
        <div class="dfg-step__row">
          <span class="dfg-step__rowlabel">产出</span>
          <FlowChipGroups
            :chips="step.outputChips"
            role="out"
            :card-key="step.agentId"
            :chip-title="chipTitle"
            :focus-id="focusId"
            :related-ids="relatedIds"
            :family-focus="familyFocus"
            :hover-family="hoverFamily"
            :hover-chip="hoverChip"
            :hover-card="hoverCard" :drift-field-ids="driftFieldSet"
            :downstream-field-ids="downstreamFieldIds"
            @open="$emit('open-field', $event)"
            @hover-chip="$emit('update:hoverChip', $event)"
            @hover-family="$emit('update:hoverFamily', $event)"
            @trace="$emit('trace-family', $event)"
          />
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { conditionText, loopText, type FlowChip, type FlowStep } from '../dataFlow'
import { stageZh, timingMeta } from '../orchestratorCopy'
import FlowChipGroups from '../FlowChipGroups.vue'
import { UNRESOLVED_HINT } from './types'
import type { DisplayFlowStep, FarPort } from './types'
import { isLegacy, isRetired, stepTitle, toneOf } from './helpers'

defineProps<{
  step: DisplayFlowStep
  flowStageId: string
  flashKey: string
  farPorts: Record<string, FarPort[]>
  hasContract: (agentId: string) => boolean
  stepHue: (step: FlowStep) => string
  chipTitle: (c: FlowChip) => string
  focusId: string
  relatedIds: Set<string>
  familyFocus: string
  hoverFamily: string
  hoverChip: string
  hoverCard: string
  driftFieldSet: Set<string>
  /** 本阶段出口（已按 fieldId 去重）的字段集合：产出组头只数真正到达出口的字段 */
  downstreamFieldIds: Set<string>
  agentLabelOf: (id: string) => string
  cardLabelOf: (key: string) => string
}>()

defineEmits<{
  'update:hoverCard': [string]
  'update:hoverChip': [string]
  'update:hoverFamily': [string]
  'open-gate': [DisplayFlowStep]
  'open-skill': [string]
  'switch-stage': [string]
  'focus-card': [string]
  'open-field': [FlowChip]
  'trace-family': [string]
}>()
</script>

<style scoped>
.dfg-step__badge--timing.is-t0 { background: color-mix(in srgb, var(--mk-amber) 14%, var(--mk-graph-node-bg)); color: var(--mk-amber); }
.dfg-step__badge--timing.is-t1 { background: color-mix(in srgb, var(--mk-blue-text) 14%, var(--mk-graph-node-bg)); color: var(--mk-blue-text); }
.dfg-step__badge--timing.is-t2 { background: color-mix(in srgb, var(--fam-classroom, #0d9488) 14%, var(--mk-graph-node-bg)); color: var(--fam-classroom, #0d9488); }
</style>
