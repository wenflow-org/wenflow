<template>
  <div class="dfg" :style="semanticVars">
    <MkLoading v-if="loading" />
    <MkEmptyState v-else-if="error" tone="error" :title="error" action-text="重试" @action="load" />

    <!-- 本阶段单独失败（其余阶段成功，故整体 error 不置位）：不能画成空白画布 + 「0 字段 · 0 步」，
         那与「这阶段真没数据」无从分辨。给失败态与重试入口。 -->
    <MkEmptyState
      v-else-if="!flow && stageErrors[active]"
      tone="error"
      :title="stageErrors[active]"
      description="本阶段的字段路由接口没有返回数据，其余阶段已加载，可重试。"
      action-text="重试"
      @action="load"
    />

    <!-- 工作区：工具栏 + 流水线画布 -->
    <div v-else class="dfg-frame">
      <DfgToolbar
        :flow="flow"
        :query="query"
        :query-hit-count="queryHitCount"
        :phase-summary="phaseSummary"
        :phase-summary-hint="phaseSummaryHint"
        :sidecar-count="sidecarCount"
        :show-sidecars="showSidecars"
        :only-visible="onlyVisible"
        :edge-faded="edgeFaded"
        :compact-shell="compactShell"
        :dfg-zoom="dfgZoom"
        :focus-key="focusKey"
        :family-focus="familyFocus"
        @update:query="query = $event"
        @query-input="onQueryInput"
        @clear-query="clearQuery"
        @trace-from-query="traceFromQuery"
        @update:show-sidecars="showSidecars = $event"
        @update:only-visible="onlyVisible = $event"
        @update:edge-faded="edgeFaded = $event"
        @reset-zoom="resetDfgZoom"
        @fit-width="fitDfgWidth"
        @toggle-family="toggleFamily"
        @update:hover-family="hoverFamily = $event"
      />

      <!-- 2026-12-22 R16：把「入口 / 出口 / 产出组移交数」三个口径写在画布上（不靠 title），
           避免把步骤卡「32 字段 · 移交 28」读成「32 个移交」再去和右侧出口 28 对账。 -->
      <p v-if="flow" class="dfg-scope" data-testid="dfg-scope-note">{{ scopeNote }}</p>

      <!-- 跨阶段血缘条（2026-12-02）：分组「踪」或搜索「追踪命中」后在画布上方展开，
           按 handoff 声明展示 产出 → 转交 → 归一化 → 消费 / 读取。 -->
      <section v-if="traceTarget" class="dfg-lineage" aria-label="跨阶段字段追踪">
        <header class="dfg-lineage__head">
          <strong>跨阶段追踪 · <span class="mono">{{ traceTarget.family }}</span></strong>
          <span class="dfg-meta">{{ traceTarget.fieldIds.length }} 个字段 · 按跨阶段交接声明推导</span>
          <button type="button" class="mk-btn mk-btn--sm" @click="traceTarget = null">收起</button>
        </header>
        <FieldLineageBar
          :stage-id="traceTarget.stageId"
          :field-ids="traceTarget.fieldIds"
          :family="traceTarget.family"
          :details="detailByStage"
          :defs="orchDefs"
          :stage-names="stageNames"
        />
      </section>

      <!-- 画布承载层（position: relative）：字段详情抽屉是页级浮层，
           挂在这层之上绝对定位，开关它不改变画布尺寸——否则 viewBox 与 SVG 实际盒高
           会短暂错配，连线被 preserveAspectRatio="none" 纵向拉伸。 -->
      <div class="dfg-body">
        <!-- 缩放视口 + 内容层（2026-10-13 用户：字段旅程也要支持缩放）：
             视口（.dfg-view）承担滚动与阅读栏宽度，内容层（.dfg-pipe）承担网格排版并吃 zoom ——
             两者必须分开：直接 zoom 滚动容器会让视口跟着内容一起放大，永远没有可平移的余量
             （实测 150% 时视口可视宽 = 内容可视宽 = 1590，右侧直接溢出卡片）。
             滚轮缩放 / 拖动平移挂在视口上（指针所在的元素）。 -->
        <div
          ref="viewRef"
          class="dfg-view"
          :class="{ 'is-panning': dfgPanning, 'is-compact': compactShell }"
          @wheel.prevent="onDfgWheelZoom"
          @pointerdown="onDfgPointerDown"
          @pointermove="onDfgPointerMove"
          @pointerup="onDfgPointerUp"
          @pointercancel="onDfgPointerUp"
          @click.capture="onDfgClickCapture"
        >
          <div
            ref="pipeRef"
            class="dfg-pipe"
            :class="{ 'is-dimmed': !!focusKey }"
            :style="dfgZoomStyle"
          >
            <!-- 连线层（Bus 总线：卡右缘 → 右侧走廊 → 目标卡右缘，不穿卡片内容）。
                 尺寸走 viewBox + 100% 而不是 width/height 属性：属性值在 CSS zoom + 分数设备像素比
                 （Windows 4K 缩放）下与实际生效盒宽可能对不上，连线整层会横向错位；
                 viewBox 把「用户单位」明确钉在内容层 CSS px 上，多余的差异只会体现在容器尺寸里。 -->
            <svg
              class="dfg-edges"
              :viewBox="`0 0 ${Math.max(1, pipeW)} ${Math.max(1, pipeH)}`"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <g v-for="(e, i) in edgeGeoms" :key="i">
                <template v-if="e.d">
                  <!-- 颜色走 style（不是 presentation attribute）：阶段色是 CSS 变量，
                       attribute 里的 var() 不生效，style 里才继承得到深色档。 -->
                  <path
                    :d="e.d"
                    fill="none"
                    :style="{ stroke: e.hue, opacity: e.op }"
                    :stroke-width="e.highlight ? 2.4 : e.quiet ? 1.2 : 1.6"
                    :class="{ 'is-hot': e.highlight, 'is-object': e.object }"
                    stroke-linecap="round"
                  />
                  <circle :cx="e.x1" :cy="e.y1" r="3" :style="{ fill: e.hue, opacity: e.dotOp }" />
                  <!-- 箭头三角单独标 class：它是实心填充图形，跟着虚线流动会一闪一闪。 -->
                  <path :d="e.arrow" class="dfg-edges__tip" :style="{ fill: e.hue, opacity: e.dotOp }" />
                </template>
              </g>
            </svg>

            <!-- 三段并列（2026-10-13 用户：核心是让运营可视化看到「本阶段和上下游的配合」）：
                 上游（入口交接）｜ 本阶段（闸口 + 步骤链）｜ 下游（出口移交）。
                 连线按「同列 → 右侧走廊 Bus、跨列 → 水平贝塞尔」自适配（见 renderEdges），
                 所以窄档折回单列栈时不用另写一套路由。 -->
            <div class="dfg-cols" :class="{ 'has-rows': usePhaseRows, 'is-sink-band': sinkBand }">
              <div v-if="entryVisible.length" class="dfg-col dfg-col--up">
                <div class="dfg-col__head"><span>上游输入</span></div>
                <DfgEntryGate
                  :flow="flow"
                  :entry-visible="entryVisible"
                  :entry-unlinked="entryUnlinked"
                  :flash-key="flashKey"
                  :far-ports="farPorts"
                  :chip-title="chipTitle"
                  :focus-id="focusId"
                  :related-ids="relatedIds"
                  :family-focus="familyFocus"
                  :hover-family="hoverFamily"
                  :hover-chip="hoverChip"
                  :hover-card="hoverCard"
                  :drift-field-set="driftFieldSet"
                  @update:hover-card="hoverCard = $event"
                  @update:hover-chip="hoverChip = $event"
                  @update:hover-family="hoverFamily = $event"
                  @switch-stage="switchStage"
                  @focus-card="focusCard"
                  @open-field="openField"
                  @trace-family="traceFamily"
                />
              </div><!-- /上游列 -->

              <!-- ===== 中间：Agent 内部步骤链 ===== -->
              <div v-if="flowSteps.length" class="dfg-col dfg-col--main">
                <div class="dfg-col__head">
                  <span>本阶段编排</span>
                  <span class="dfg-col__sub">主链 {{ mainStepCount }} 步<template v-if="sidecarCount"> · 旁路 {{ sidecarCount }}</template></span>
                </div>
                <!-- 业务相位分组成行（2026-12-09 用户：布局太长，用一些纵向空间）。
                     9 张卡一字排开 ≈ 3068px，适配宽度只能压到 58%，一条横线读不出先后。
                     按 step.phase 折行后（2026-12-10 起 build+open 并成「进入课堂」一行）：
                     进入课堂 3 / 回合循环 4 / 收尾 2 —— 3 行，最宽一行 4 张 ≈ 1392px。
                     行首那条相位头是整行宽的 grid 项，行与行之间靠它分段；列模板由 --lane-cols
                     统一写入，卡片本身仍是 300px 一格。 -->
                <div
                  class="dfg-steps"
                  :class="{ 'is-standalone': isStandaloneStage, 'has-pill': narrowGateLane && !usePhaseRows, 'has-rows': usePhaseRows }"
                  :style="{ '--lane-cols': String(laneCols) }"
                >
                  <!-- 相位列（2026-12-10 转置）：每个相位一列、列内卡片纵向排。
                       用 flex 列而不是 grid 行——grid 的行高是跨列共享的，教学回合那张高卡会把
                       「进入课堂」列的第 2 行撑到 400px，入口胶囊下方空出一大块、装配卡被挤到视口外。 -->
                  <div v-for="lane in displayLanes" :key="lane.key" class="dfg-lane-col" :class="{ 'is-sidecar-lane': lane.sidecar }">
                    <div v-if="lane.head" class="dfg-lane" :class="[`is-${lane.phase}`]" :title="laneMeta(lane.phase).hint">
                      <span class="dfg-lane__name">{{ laneMeta(lane.phase).label }}</span>
                      <span class="dfg-lane__repeat">{{ laneMeta(lane.phase).repeat }}</span>
                      <span v-if="lane.phase === 'loop'" class="dfg-lane__loop" title="这几步由每条学生消息驱动重跑，不是一次性"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><path d="M8 16H3v5" /></svg></span>
                      <span class="dfg-lane__rule"></span>
                      <span class="dfg-lane__count">{{ lane.steps.length }} 步</span>
                    </div>
                    <div v-if="lane.sidecar" class="dfg-sidecar-sep"><span>按需拉取 / 异步（{{ lane.steps.length }}）</span></div>
                    <template v-for="step in lane.steps" :key="step.agentId">
                      <DfgStepCard
                        :step="step"
                        :flow-stage-id="flow?.stageId || ''"
                        :flash-key="flashKey"
                        :far-ports="farPorts"
                        :has-contract="hasContract"
                        :step-hue="stepHue"
                        :chip-title="chipTitle"
                        :focus-id="focusId"
                        :related-ids="relatedIds"
                        :family-focus="familyFocus"
                        :hover-family="hoverFamily"
                        :hover-chip="hoverChip"
                        :hover-card="hoverCard"
                        :drift-field-set="driftFieldSet"
                        :downstream-field-ids="exitFieldIdSet"
                        :agent-label-of="agentLabelOf"
                        :card-label-of="cardLabelOf"
                        @update:hover-card="hoverCard = $event"
                        @update:hover-chip="hoverChip = $event"
                        @update:hover-family="hoverFamily = $event"
                        @open-gate="openGate"
                        @open-skill="openSkill"
                        @switch-stage="switchStage"
                        @focus-card="focusCard"
                        @open-field="openField"
                        @trace-family="traceFamily"
                      />
                    </template>
                  </div>
                </div><!-- /.dfg-steps -->
              </div><!-- /本阶段列 -->

              <DfgExitGate
                :flow="flow"
                :exit-visible="exitVisible"
                :flash-key="flashKey"
                :far-ports="farPorts"
                :chip-title="chipTitle"
                :focus-id="focusId"
                :related-ids="relatedIds"
                :family-focus="familyFocus"
                :hover-family="hoverFamily"
                :hover-chip="hoverChip"
                :hover-card="hoverCard"
                :drift-field-set="driftFieldSet"
                @update:hover-card="hoverCard = $event"
                @update:hover-chip="hoverChip = $event"
                @update:hover-family="hoverFamily = $event"
                @switch-stage="switchStage"
                @focus-card="focusCard"
                @open-field="openField"
                @trace-family="traceFamily"
              />
            </div><!-- /三段并列 -->

            <!-- 空态：原型 .empty 词表（图标 + 结论 + 说明 + 行动入口），不再裸一句话 -->
            <MkEmptyState
              v-if="flow && !flow.steps.length && !entryVisible.length && !exitVisible.length"
              title="该阶段暂无字段路由数据"
              description="编排文件未声明字段路由。"
              action-text="刷新"
              compact
              @action="load"
            />
          </div>
        </div>
      </div><!-- /.dfg-body -->

      <DfgOverlays
        :peek="peek"
        :peek-name="peekName"
        :peek-owner-stage="peekOwnerStage"
        :peek-in-stage="peekInStage"
        :peek-table-stage="peekTableStage"
        :peek-producer-is-skill="peekProducerIsSkill"
        :hidden-skills="hiddenSkills"
        :extra-open="extraOpen"
        :has-contract="hasContract"
        :gate-detail="gateDetail"
        :chip-title="chipTitle"
        :hover-chip="hoverChip"
        :hover-card="hoverCard"
        :drift-field-set="driftFieldSet"
        :empty-ids="EMPTY_IDS"
        @update:peek="peek = $event"
        @update:extra-open="extraOpen = $event"
        @open-in-table="emitOpenInTable"
        @open-producer-skill="emitOpenSkill"
        @open-skill-detail="openSkill"
        @close-gate="gateDetail = null"
        @open-field="openField"
        @update:hover-chip="hoverChip = $event"
        @update:hover-family="hoverFamily = $event"
        @trace-family="traceFamily"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import FieldLineageBar from './FieldLineageBar.vue'
import { laneMeta } from './orchestratorCopy'
import { useEscape } from './useEscape'
import type { FlowChip } from './dataFlow'
import { dfgScopeNote, semanticVars } from './dataFlowGraph/helpers'
import { useDfgData } from './dataFlowGraph/useDfgData'
import { useDfgZoom } from './dataFlowGraph/useDfgZoom'
import { useDfgModel } from './dataFlowGraph/useDfgModel'
import { useDfgEdges } from './dataFlowGraph/useDfgEdges'
import { useDfgLifecycle } from './dataFlowGraph/useDfgLifecycle'
import DfgToolbar from './dataFlowGraph/DfgToolbar.vue'
import DfgStepCard from './dataFlowGraph/DfgStepCard.vue'
import DfgEntryGate from './dataFlowGraph/DfgEntryGate.vue'
import DfgExitGate from './dataFlowGraph/DfgExitGate.vue'
import DfgOverlays from './dataFlowGraph/DfgOverlays.vue'

/* ================= props / emits（与 FieldFlowGraph 同接口，Orchestrator 无缝替换） ================= */
const props = defineProps<{ stage: string; focusFamily?: string; driftFields?: string[] }>()
const emit = defineEmits<{
  changed: []
  stage: [string]
  /** stageId：该字段所在的字段表（本阶段没有就是产出方阶段）——上游桥接字段不在本阶段表内 */
  'open-in-table': [chip: FlowChip, stageId: string]
}>()

const data = useDfgData()
const {
  loading, error, detailByStage, stageErrors, orchDefs, stageNames,
  agentNameMap, stageRoster, flows, load, bump, hasContract,
} = data

const viewRef = ref<HTMLElement | null>(null)   // 滚动视口（缩放/平移的宿主）
const pipeRef = ref<HTMLElement | null>(null)   // 内容层（网格排版 + zoom）

const zoom = useDfgZoom(viewRef, pipeRef)
const {
  dfgZoom, dfgZoomStyle, sampleDfgBaseW, onDfgWheelZoom,
  maybeFitWidth, fitDfgWidth, resetDfgZoom, resetZoomForStage,
  dfgPanning, onDfgPointerDown, onDfgPointerMove, onDfgPointerUp, onDfgClickCapture,
} = zoom

const model = useDfgModel({
  props,
  flows,
  detailByStage,
  stageRoster,
  emitStage: (id) => emit('stage', id),
  emitOpenInTable: (chip, stageId) => emit('open-in-table', chip, stageId),
})
const {
  driftFieldSet, extraOpen, onlyVisible, showSidecars, edgeFaded, query, EMPTY_IDS,
  gateDetail, traceTarget, peek, hoverChip, hoverFamily, hoverCard, familyFocus, focusKey,
  active, flow, hiddenSkills, entryUnlinked, compactShell,
  switchStage, openSkill, openGate,
  entryVisible, exitVisible, sinkBand, sidecarCount, mainStepCount,
  flowSteps, narrowGateLane, displayLanes, laneCols,
  isStandaloneStage, usePhaseRows, phaseSummary, phaseSummaryHint,
  focusId, relatedIds, queryHitCount, onQueryInput, clearQuery, toggleFamily,
  traceFamily, traceFromQuery, chipTitle, openField,
  peekName, peekOwnerStage, peekInStage, peekTableStage, peekProducerIsSkill,
  emitOpenInTable, emitOpenSkill, stepHue,
} = model

const edges = useDfgEdges({
  flow, flowSteps, entryVisible, exitVisible, relatedIds,
  hoverChip, hoverCard, hoverFamily, familyFocus, focusId, edgeFaded,
  sinkBand, usePhaseRows, agentNameMap, viewRef, pipeRef, dfgZoom,
})
const {
  pipeW, pipeH, edgeGeoms, farPorts, flashKey, edgeSet,
  measure, rerenderIfMeasured, focusCard, agentLabelOf, cardLabelOf,
} = edges

/* 步骤卡「产出」组头的移交数只认「真正到达本阶段出口」的字段：
   出口列表已在 stageFlow 按 fieldId 去重；这里把 fieldId 集合传下去，
   避免把「本组有 handoff 声明」写成整组 32 个都移交（实际出口 28 个）。 */
const exitFieldIdSet = computed(() => new Set(exitVisible.value.map((c) => c.fieldId)))

const scopeNote = computed(() => (flow.value ? dfgScopeNote(flow.value, entryVisible.value.length, exitVisible.value.length) : ''))

useDfgLifecycle({
  viewRef, pipeRef, dfgZoom, sampleDfgBaseW, maybeFitWidth, resetZoomForStage,
  measure, rerenderIfMeasured, flow, flowSteps, edgeSet,
  onlyVisible, showSidecars, focusId, hoverFamily, hoverCard, hoverChip, familyFocus, edgeFaded,
})

/* 注意：这个 immediate 回调在 setup 期间就执行，只能引用它之前已声明的 ref。
   画布状态由 StageFlowBoard 的 :key="stage-…" 重挂载清空，不在这里重置。 */
watch(() => props.stage, () => { peek.value = null; traceTarget.value = null; void load() }, { immediate: true })

defineExpose({
  reload: load,
  bump,
})

useEscape(() => !!peek.value, () => { peek.value = null })
useEscape(() => !!gateDetail.value, () => { gateDetail.value = null })
</script>

<style src="./dataFlowGraph/dfg-shell.css"></style>
<style src="./dataFlowGraph/dfg-cards.css"></style>
<style src="./dataFlowGraph/dfg-tail.css"></style>
