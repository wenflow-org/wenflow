<template>
  <div class="mk-page mk-page--fill orch-host">

<MkPageHead title="字段流转">
      <!-- 正常态安静：真检测到文件 ↔ 线上漂移时才亮琥珀胶囊，一跳进健康中心对应检查项。 -->
      <template #actions>
        <button
          v-if="driftCount > 0"
          type="button"
          class="orch-drift-pill"
          :title="`编排文件 / 契约声明与数据库登记有 ${driftCount} 项不一致，可到健康中心查看具体差异`"
          @click="goHealthDrift"
        >{{ driftCount }} 项声明不一致 · 去健康中心</button>
        
        <button
          v-if="pane !== 'overview'"
          type="button"
          class="mk-btn mk-btn--sm orch-openfile"
          title="只读查看本阶段编排文件。弹窗内可复制路径。修改请走仓库 / AI 工作流"
          @click="openOrchestrationFile"
        >查看编排文件</button>
      </template>
    </MkPageHead>

<div v-if="stages.length || !topoFailure" class="orch-top-bar">
      <div class="tabs orch-top-tabs" role="tablist" aria-label="字段流转视图" @keydown="onTopTabKeydown">
        <button
          id="orch-tab-overview"
          type="button" role="tab" class="tab"
          :aria-selected="pane === 'overview'"
          aria-controls="orch-pane-overview"
          :tabindex="pane === 'overview' ? 0 : -1"
          @click="goOverview"
        >总览</button>
        <button
          v-for="s in stages"
          :key="s.id"
          :id="`orch-tab-${s.id}`"
          type="button" role="tab" class="tab"
          :aria-selected="pane !== 'overview' && active === s.id"
          aria-controls="orch-stage-view"
          :tabindex="pane !== 'overview' && active === s.id ? 0 : -1"
          :title="stageTabTitle(s)"
          @click="selectStageTab(s.id)"
        >{{ stageTabLabel(s) }}<span class="tab__count" :title="`本阶段挂载 ${s.skills.length} 个编排 Skill（名册数，与字段路由的条数不同源）`">{{ s.skills.length }} 个 Skill</span></button>
      </div>
    </div>

<div v-if="stages.length" v-show="pane === 'overview'" id="orch-pane-overview" role="tabpanel" aria-labelledby="orch-tab-overview" class="orch-pane orch-overview">
      
      <section class="mk-card orch-odg-page">
        <div class="mk-card__head">
          
          <h3 class="mk-card__title">管线总览</h3>
          <div class="mk-card__head-right">
            <div class="orch-legend" aria-label="连线图例">
              <span class="orch-legend__item" title="主干移交：阶段之间的主链交付"><i class="orch-legend__line orch-legend__line--trunk" aria-hidden="true"></i>主干</span>
              <span class="orch-legend__item" title="学情闭环：底座向主干反向校准"><i class="orch-legend__line orch-legend__line--base" aria-hidden="true"></i>闭环</span>
              <span class="orch-legend__item" title="仿真注入：虚拟学习者旁路驱动"><i class="orch-legend__line orch-legend__line--bypass" aria-hidden="true"></i>旁路</span>
            </div>
            <span v-if="stages.length" class="mk-card__meta" data-testid="orch-node-count">{{ stages.length }} 阶段 · {{ totalSkills }} 个编排节点<template v-if="skillCountRecon.directory">（Skill 目录 {{ skillCountRecon.directory }} 个）</template></span>
          </div>
        </div>
        <div class="orch-overview-body">
          <OrchCanvasNav :canvas-el="canvasRef" :stages-hint="`${stages.length} 阶段 · ${totalSkills} 节点`" />
          <div ref="canvasRef" class="orch-canvas">
            <div
              ref="diagramRef"
              class="orch-diagram"
              :class="{ 'is-focus': !!topoHover }"
              @mouseleave="topoHover = ''"
            >
              <!-- 动态测量 SVG 有向连线层 -->
              <svg
                class="orch-svg"
                :viewBox="`0 0 ${Math.max(1, diagramSize.w)} ${Math.max(1, diagramSize.h)}`"
                aria-hidden="true"
              >
                <defs>
                  <marker id="orch-arrow-trunk" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" style="fill: var(--mk-role-trunk)" />
                  </marker>
                  <marker id="orch-arrow-hot" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" style="fill: var(--mk-blue)" />
                  </marker>
                  <marker id="orch-arrow-base" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" style="fill: var(--mk-role-base)" />
                  </marker>
                  <marker id="orch-arrow-bypass" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" style="fill: var(--mk-role-bypass)" />
                  </marker>
                  <marker id="orch-arrow-start" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" style="fill: var(--mk-muted)" />
                  </marker>
                </defs>
                <g v-for="e in flowEdges" :key="e.id">
                  <path
                    :d="e.d"
                    fill="none"
                    class="orch-edge"
                    :class="[`orch-edge--${e.kind}`, { 'is-hot': edgeHot(e), 'is-dim': !!topoHover && !edgeHot(e) }]"
                    :marker-end="`url(#${edgeHot(e) ? 'orch-arrow-hot' : `orch-arrow-${e.kind}`})`"
                  />
                  <circle
                    v-if="e.sx != null && e.sy != null"
                    :cx="e.sx"
                    :cy="e.sy"
                    r="3"
                    class="orch-edge-dot"
                    :class="[`orch-edge-dot--${e.kind}`, { 'is-hot': edgeHot(e), 'is-dim': !!topoHover && !edgeHot(e) }]"
                  />
                </g>
              </svg>

              <!-- 纵向/反馈连线微标签 -->
              <span
                v-for="e in labeledEdges"
                :key="`lbl-${e.id}`"
                class="orch-edge-tag"
                :class="[`orch-edge-tag--${e.kind}`, { 'is-dim': !!topoHover && !edgeHot(e) }]"
                :style="{ left: `${e.lx}px`, top: `${e.ly}px` }"
              >{{ e.label }}</span>

              <!-- 第一区：核心学习主干（01 目标澄清 -> 02 路径规划 -> 03 课堂教学） -->
              <section class="orch-zone orch-zone--core" aria-label="核心学习主干">
                <span class="orch-zone__label">核心学习主干</span>
                <div class="orch-tier orch-tier--trunk">
                  <div
                    data-flow-node="start"
                    class="orch-node orch-node--start"
                    :class="{ 'is-hot': topoHot('start') }"
                    @mouseenter="topoHover = 'start'"
                  >
                    <strong class="orch-node__title">学习者</strong>
                    <span class="orch-node__id">发起学习需求</span>
                    <span class="orch-port orch-port--right" aria-hidden="true"></span>
                  </div>

                  <div class="orch-corridor orch-corridor--start" aria-hidden="true"></div>

                  <template v-for="(id, idx) in trunkStageIds" :key="id">
                    <div
                      :data-flow-node="id"
                      class="orch-node orch-node--trunk"
                      :class="{ 'is-hot': topoHot(id) }"
                      @mouseenter="topoHover = id"
                      @click="inspectStage(id)"
                      @dblclick="openStageOverview(id)"
                    >
                      <span class="orch-port orch-port--left" aria-hidden="true"></span>
                      <span v-if="idx < trunkStageIds.length - 1" class="orch-port orch-port--right" aria-hidden="true"></span>
                      <div class="orch-node__head">
                        <span class="orch-node__idx">{{ String(idx + 1).padStart(2, '0') }}</span>
                        <strong class="orch-node__title">{{ TRUNK_COPY[id].title }}</strong>
                        <span class="orch-node__pulse" :class="{ 'is-warn': pulseHasFailure(id), 'is-pending': stagePulseLoading || stagePulseFailed }" :title="pulseTitle(id)" data-testid="stage-pulse">
                          <i v-if="pulseHasFailure(id)" class="orch-node__dot" aria-hidden="true"></i>
                          {{ pulseLabel(id) }}
                        </span>
                      </div>
                      <span class="orch-node__id mono">{{ id }}-agent</span>
                      <p class="orch-node__duty">{{ TRUNK_COPY[id].duty }}</p>
                      <div class="orch-node__parts">
                        <span v-for="p in stageParts(id)" :key="p" class="orch-node__part mono" :title="stagePartFull(id, p)">{{ p }}</span>
                      </div>
                      <div class="orch-node__foot">
                        <span>{{ agentMetaOf(id) }}</span>
                        <button type="button" class="mk-btn mk-btn--sm orch-node__enter" @click.stop="openStageOverview(id)">进入阶段 →</button>
                      </div>
                    </div>

                    <!-- 主干连线上的可点击移交胶囊 -->
                    <div v-if="idx < trunkStageIds.length - 1" class="orch-corridor">
                      <button
                        type="button"
                        class="orch-edge-pill"
                        :class="{ 'is-hot': topoHot(channelKey(id, idx)) }"
                        :title="handoffFamiliesTitle(id, trunkStageIds[idx + 1])"
                        :disabled="stageFlowsLoading"
                        @mouseenter="topoHover = channelKey(id, idx)"
                        @click="inspectPacket(id, trunkStageIds[idx + 1])"
                      >
                        <strong class="orch-edge-pill__title">{{ EDGE_COPY[`${id}-${trunkStageIds[idx + 1]}`] }}</strong>
                        <span class="orch-edge-pill__meta">
                          <span v-if="stageFlowsLoading">读取字段移交…</span>
                          <span v-else>移交 {{ handoffTotal(id, trunkStageIds[idx + 1]) }} 字段</span>
                          <span class="orch-edge-pill__dots" aria-hidden="true">
                            <i
                              v-for="f in handoffFamilies(id, trunkStageIds[idx + 1]).slice(0, 4)"
                              :key="f.family"
                              class="orch-edge-pill__dot"
                              :style="{ background: f.hue }"
                            ></i>
                          </span>
                        </span>
                      </button>
                    </div>
                  </template>
                </div>
              </section>

              <!-- 第二区：并列支撑底座（学情与记忆底座 + 仿真与评测） -->
              <div class="orch-tier orch-tier--support">
                <div
                  data-flow-node="profile"
                  class="orch-node orch-node--base"
                  :class="{ 'is-hot': topoHot('profile') }"
                  @mouseenter="topoHover = 'profile'"
                  @click="inspectStage('profile')"
                  @dblclick="openStageOverview('profile')"
                >
                  <div class="orch-node__head">
                    <span class="mk-badge mk-badge--muted">共享底座</span>
                    <strong class="orch-node__title">学情与记忆底座</strong>
                    <span class="orch-node__id mono">profile-agent</span>
                    <span class="orch-node__pulse" :class="{ 'is-warn': pulseHasFailure('profile'), 'is-pending': stagePulseLoading || stagePulseFailed }" :title="pulseTitle('profile')" data-testid="stage-pulse">
                      <i v-if="pulseHasFailure('profile')" class="orch-node__dot" aria-hidden="true"></i>
                      {{ pulseLabel('profile') }}
                    </span>
                  </div>
                  <p class="orch-node__duty">沉淀学情，反哺路径与课堂</p>
                  <div class="orch-node__parts">
                    <span v-for="p in stageParts('profile')" :key="p" class="orch-node__part mono" :title="stagePartFull('profile', p)">{{ p }}</span>
                  </div>
                  <div class="orch-node__foot">
                    <span>{{ agentMetaOf('profile') }}</span>
                    <button type="button" class="mk-btn mk-btn--sm orch-node__enter" @click.stop="openStageOverview('profile')">进入阶段 →</button>
                  </div>
                </div>

                <div
                  data-flow-node="simulation"
                  class="orch-node orch-node--bypass"
                  :class="{ 'is-hot': topoHot('simulation') }"
                  @mouseenter="topoHover = 'simulation'"
                  @click="inspectStage('simulation')"
                  @dblclick="openStageOverview('simulation')"
                >
                  <div class="orch-node__head">
                    <span class="mk-badge mk-badge--muted">外围旁路</span>
                    <strong class="orch-node__title">仿真与评测</strong>
                    <span class="orch-node__id mono">simulation-agent</span>
                    <span class="orch-node__pulse" :class="{ 'is-warn': pulseHasFailure('simulation'), 'is-pending': stagePulseLoading || stagePulseFailed }" :title="pulseTitle('simulation')" data-testid="stage-pulse">
                      <i v-if="pulseHasFailure('simulation')" class="orch-node__dot" aria-hidden="true"></i>
                      {{ pulseLabel('simulation') }}
                    </span>
                  </div>
                  <p class="orch-node__duty">注入仿真并产出评审</p>
                  <div class="orch-node__parts">
                    <span v-for="p in stageParts('simulation')" :key="p" class="orch-node__part mono" :title="stagePartFull('simulation', p)">{{ p }}</span>
                  </div>
                  <div class="orch-node__foot">
                    <span>{{ agentMetaOf('simulation') }}</span>
                    <button type="button" class="mk-btn mk-btn--sm orch-node__enter" @click.stop="openStageOverview('simulation')">进入阶段 →</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>

<div v-if="pane !== 'overview'" id="orch-stage-view" role="tabpanel" :aria-labelledby="`orch-tab-${active}`" class="orch-stage-view">
    <div
      v-if="current && visitedPanes.has('journey')"
      id="orch-pane-journey"
      role="tabpanel"
      aria-label="字段流转"
      class="orch-pane orch-pane--journey"
    >
      <StageFlowBoard
        :stage="active"
        :chips="stageFlowById[active]?.routings || []"
        :loading="stageFlowsLoading"
        :drift-field-ids="new Set(driftFieldIds)"
        :prompt-role-meta="promptRoleMeta"
        :focus-family="pendingFocusFamily"
        :focus-skill="focusSkill"
        :lineage-entries="lineageEntries"
        :reload-tick="flowKey"
        :global-index="globalFieldIndex"
        @changed="onRoutingChanged"
        @stage="onStageChange"
        @open-field="(c) => inspectField(c.fieldId)"
        @open-global-field="onOpenGlobalField"
      />

    </div>
    </div><!-- /orch-stage-view -->

<FieldRoutingTable
      ref="routingRef"
      orchestration-only
      :stage="active"
      @changed="onRoutingChanged"
      @inspect="inspectField"
    />

<OrchestratorInspectorDrawer
        class="orch-inspector-drawer"
        :mode="inspectorMode"
        :stage="inspectedStage"
        :stage-flow="inspectedStageFlow"
        :stage-pulse="inspectedStage ? pulseOf(inspectedStage.id) : null"
        :stage-pulse-days="stagePulseDays"
        :stage-pulse-loading="stagePulseLoading"
        :stage-pulse-failed="stagePulseFailed"
        :packet="inspectedPacket"
        :blast-radius="inspectedBlastRadius"
        :gate-overview="gateOverview"
        :lineage-entries="lineageEntries"
        :active-routing="inspectedRouting"
        :active-chip="inspectedChip"
        :prompt-role-meta="promptRoleMeta"
        :stage-writable="inspectedStageWritable"
        @close="closeInspector"
        @open-journey="onDrawerOpenJourney"
        @open-routing="onDrawerOpenRouting"
        @open-file="onDrawerOpenFile"
        @select-field="inspectField"
        @copy-locator="copyFieldLocator"
        @routing-saved="onRoutingSaved"
      />

<div v-if="!stages.length" :id="`orch-pane-${pane}`" role="tabpanel" :aria-label="paneLabel" class="orch-pane orch-pane--center">
      <!-- 首屏骨架：此前是居中小 spinner，4K 下整页空白只挂一行字 -->
      <template v-if="pageLoading">
        <AdminSkeletonTable :cols="6" :rows="8" />
        <MkLoading text="编排数据加载中…" />
      </template>
      <!-- 接口失败 ≠ 没有数据：此前拓扑/阶段拉取失败也落「暂无编排阶段数据」，
           管理员无从判断是该重试还是后端本就为空 -->
      <MkEmptyState
        v-else-if="topoFailure"
        tone="error"
        title="编排阶段数据加载失败"
        :description="topoFailure"
        action-text="重试"
        @action="retryStages"
      />
      <MkEmptyState
        v-else
        title="暂无编排阶段数据"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { dataSource } from './store'
import { liveLoading, liveFailures, liveRefreshSeq, liveSkillProfiles, loadLiveData } from './live'
import FieldRoutingTable from './FieldRoutingTable.vue'
import StageFlowBoard from './StageFlowBoard.vue'
import OrchestratorInspectorDrawer from './OrchestratorInspectorDrawer.vue'
import { useStagePulse, buildSkillCountRecon } from './orchestratorOverview'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import AdminSkeletonTable from './SkeletonTable.vue'
import { groupChips } from './dataFlow'
import { onTabRowKeydown } from '@/utils/rovingTablist'
import { toast } from '@/utils/toast'
import {
  EDGE_COPY,
  SUB_PANES,
  TRUNK_COPY,
  channelKey,
  familyZh,
  shortSkillName,
  stageTabLabel,
  stageTabTitle,
  trunkStageIds,
  type OrchPane,
  type OrchSubPane,
  type Stage,
} from './orchestrator/orchestratorFormatters'
import { useOrchestratorData } from './orchestrator/useOrchestratorData'
import { useOrchestratorInspector } from './orchestrator/useOrchestratorInspector'
import { useOrchestratorFlowEdges } from './orchestrator/useOrchestratorFlowEdges'
import OrchCanvasNav from './orchestrator/OrchCanvasNav.vue'
import './sim-responsive.css'

const route = useRoute()
const router = useRouter()

const pane = ref<OrchPane>('overview')
/** 管线画布滚动容器：交给 OrchCanvasNav 做窄屏起点定位与左右滑动提示（SIM-03） */
const canvasRef = ref<HTMLElement | null>(null)
const active = ref('goal')
const visitedPanes = ref<Set<OrchPane>>(new Set<OrchPane>(['overview']))
watch(pane, (p) => {
  if (visitedPanes.value.has(p)) return
  visitedPanes.value = new Set<OrchPane>([...visitedPanes.value, p])
}, { immediate: true })

const paneLabel = computed(() => {
  if (pane.value === 'overview') return '总览'
  return SUB_PANES.find((p) => p.id === pane.value)?.label ?? ''
})

const {
  defsLoaded,
  loadDefinitions,
  driftReport,
  driftCount,
  driftFieldIds,
  loadDrift,
  goHealthDrift,
  stages,
  stageOf,
  loadStages,
  stageFlowById,
  stageFlowsLoading,
  stageDetailsById,
  promptRoleMeta,
  loadStageFlows,
  lineageEntries,
  loadLineage,
  gateOverview,
  loadGateTelemetry,
  gateSummaryOf,
} = useOrchestratorData({ active, router })

const {
  topoHover,
  topoHot,
  diagramRef,
  diagramSize,
  flowEdges,
  labeledEdges,
  edgeHot,
  mountFlowEdgeObserver,
  unmountFlowEdgeObserver,
} = useOrchestratorFlowEdges({ pane, stages, stageFlowById })

function handoffFamilies(fromId: string, toId: string): Array<{ family: string; hue: string; count: number }> {
  const flow = stageFlowById.value[fromId]
  if (!flow || flow.exitTo?.stageId !== toId) return []
  return groupChips(flow.exit).map((g) => ({ family: g.family, hue: g.hue, count: g.count }))
}
function handoffTotal(fromId: string, toId: string): number {
  return handoffFamilies(fromId, toId).reduce((sum, f) => sum + f.count, 0)
}
function handoffFamiliesTitle(fromId: string, toId: string): string {
  const fams = handoffFamilies(fromId, toId)
  if (!fams.length) return '跨阶段移交字段清单'
  return fams.map((f) => `${familyZh(f.family)}：${f.count} 个字段`).join('\n')
}

const {
  globalFieldIndex,
  inspectorMode,
  inspectedPacket,
  inspectedStage,
  inspectedStageFlow,
  inspectedBlastRadius,
  inspectedStageWritable,
  inspectedChip,
  inspectedRouting,
  inspectStage,
  inspectPacket,
  inspectField,
  closeInspector,
  copyFieldLocator,
} = useOrchestratorInspector({
  active,
  stageOf,
  stageFlowById,
  stageDetailsById,
  driftFieldIds,
  handoffFamilies,
})

const { stagePulseDays, stagePulseLoading, stagePulseFailed, loadStagePulse, pulseOf, pulseHasFailure, pulseLabel, pulseTitle } = useStagePulse()

function onTopTabKeydown(e: KeyboardEvent) {
  onTabRowKeydown(e, (i) => {
    if (i === 0) goOverview()
    else {
      const s = stages.value[i - 1]
      if (s) selectStageTab(s.id)
    }
  })
}
function goOverview() {
  pane.value = 'overview'
}
function defaultSubPane(_id: string): OrchSubPane {
  return 'journey'
}
function selectStageTab(id: string) {
  if (inspectorMode.value !== 'field') closeInspector()
  active.value = id
  pane.value = defaultSubPane(id)
  flowKey.value++
}

const flowKey = ref(0)
function onRoutingChanged() {
  flowKey.value++
}
const routingRef = ref<{ openOrchestration: () => void } | null>(null)
function openOrchestrationFile() {
  void nextTick(() => routingRef.value?.openOrchestration())
}
function onStageChange(s: string) {
  active.value = s
}
function onOpenGlobalField(payload: { stageId: string; fieldId: string }) {
  if (payload.stageId && payload.stageId !== active.value) {
    active.value = payload.stageId
    pane.value = 'journey'
  }
  inspectField(payload.fieldId)
}

const focusSkill = computed(() => (typeof route.query.routingSkill === 'string' ? route.query.routingSkill.trim() : ''))

function applyStageQuery() {
  const qStage = typeof route.query.stage === 'string' && route.query.stage.trim() ? route.query.stage.trim() : ''
  const qTab = typeof route.query.tab === 'string' ? route.query.tab.trim() : ''
  if (qStage) active.value = qStage
  const legacyJourneyTabs = ['routing', 'journey', 'topology', 'field-routings']
  const knownTab = qTab === '' || legacyJourneyTabs.includes(qTab)
  if (legacyJourneyTabs.includes(qTab)) pane.value = 'journey'
  else if (focusSkill.value) pane.value = 'journey'
  else if (qStage) pane.value = defaultSubPane(active.value)
  else pane.value = 'overview'
  if (!knownTab) {
    const q: Record<string, string> = { ...(route.query as Record<string, string>) }
    delete q.tab
    q.stage = active.value
    void router.push({ query: q })
  }
}

watch([active, pane], ([s, p]) => {
  const curStage = typeof route.query.stage === 'string' ? route.query.stage : ''
  const curTab = typeof route.query.tab === 'string' ? route.query.tab : ''
  if (p === 'overview') {
    if (!curStage && !curTab) return
    const q: Record<string, string> = { ...(route.query as Record<string, string>) }
    delete q.stage
    delete q.tab
    delete q.routingSkill
    void router.replace({ query: q })
    return
  }
  if (s === curStage && curTab === p) return
  const q: Record<string, string> = { ...(route.query as Record<string, string>), stage: s, tab: p }
  if (p !== 'journey') delete q.routingSkill
  void router.push({ query: q })
})
applyStageQuery()
watch(() => route.query, applyStageQuery)

onMounted(() => {
  void loadDefinitions()
  void loadDrift()
  void loadStages()
  void loadGateTelemetry()
  void loadStagePulse()
  void loadLineage()
  mountFlowEdgeObserver()
})
onBeforeUnmount(() => {
  unmountFlowEdgeObserver()
})
watch(dataSource, () => {
  void loadStages()
  void loadGateTelemetry()
  void loadStagePulse()
  void loadLineage()
  if (!defsLoaded.value) void loadDefinitions()
  if (!driftReport.value.items.length) void loadDrift()
})
watch(liveRefreshSeq, () => {
  void Promise.all([loadDefinitions(), loadStages(), loadDrift(), loadGateTelemetry(), loadStagePulse(), loadLineage()])
})

async function onRoutingSaved() {
  await loadStageFlows()
  flowKey.value++
  toast.success('路由配置已保存并同步编排文件')
}

const pendingFocusFamily = ref('')
function openPacket(fromId: string, family: string) {
  pendingFocusFamily.value = family
  active.value = fromId
  pane.value = 'journey'
}
function openStageOverview(id: string) {
  if (inspectorMode.value !== 'field') closeInspector()
  pendingFocusFamily.value = ''
  active.value = id
  pane.value = 'journey'
}
function onDrawerOpenJourney(stageId: string, focusFamily?: string) {
  closeInspector()
  if (focusFamily) openPacket(stageId, focusFamily)
  else openStageOverview(stageId)
}
function onDrawerOpenRouting(stageId: string) {
  closeInspector()
  active.value = stageId
  pane.value = 'journey'
}
function onDrawerOpenFile(stageId: string) {
  active.value = stageId
  openOrchestrationFile()
}

function agentMetaOf(stageId: string): string {
  const skills = stageOf(stageId)?.skills.length || 0
  const gate = gateSummaryOf(stageId)
  const parts = [`${skills} Skill`]
  if (gate?.codeGates) parts.push(`${gate.codeGates} 硬闸`)
  if (gate?.decisionGates) parts.push(`${gate.decisionGates} 决策门`)
  return parts.join(' · ')
}
function stageParts(stageId: string): string[] {
  const skills = stageOf(stageId)?.skills || []
  return skills.map((s) => shortSkillName(stageId, s.id))
}
function stagePartFull(stageId: string, shown: string): string {
  const skills = stageOf(stageId)?.skills || []
  const hit = skills.find((s) => shortSkillName(stageId, s.id) === shown)
  return hit?.id || shown
}

const mountedSkillIds = computed(() => new Set(stages.value.flatMap((s) => s.skills.map((k) => k.id))))
const totalSkills = computed(() => mountedSkillIds.value.size)
const skillCountRecon = computed(() => buildSkillCountRecon(mountedSkillIds.value, liveSkillProfiles.value.map((p) => p.id)))
const current = computed<Stage | undefined>(() => stages.value.find((s) => s.id === active.value) || stages.value[0])
const pageLoading = computed(() => liveLoading.value && !stages.value.length)
const topoFailure = computed(() => liveFailures.value.topology || liveFailures.value.spans || '')

async function retryStages() {
  await Promise.all([loadStages(), loadLiveData(true)])
}
</script><style scoped>

.orch-openfile { margin-left: 10px; }
.orch-drift-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  padding: 3px 9px;
  border: 1px solid color-mix(in srgb, var(--mk-amber) 45%, var(--mk-line));
  border-radius: var(--wf-radius-pill);
  background: var(--mk-amber-bg);
  color: var(--mk-amber);
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  cursor: pointer;
}
.orch-drift-pill:hover { border-color: var(--mk-amber); }

.orch-top-bar { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-3); flex-wrap: wrap; }
.orch-top-tabs { margin-bottom: 2px; flex: 1 1 auto; min-width: 0; }

.orch-overview-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }

/* 页签计数等宽：切阶段时页签宽度不跳（本页唯一会变的读数就是它） */
.orch-top-tabs .tab__count { font-variant-numeric: tabular-nums; }
/* 阶段视图容器：一级页签的 aria-controls 指向它，内部再分二级页签 + 内容。
   与 .orch-pane 同构（flex 列 + 弹性填满），保证套一层后各面板几何不变。 */
.orch-stage-view { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; gap: var(--wf-space-3); }
/* ===== 阶段工作区（fill 布局：占满剩余视高，底部不再留空白；面板各自内滚，页面不滚） ===== */
.orch-pane { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.orch-pane--center { justify-content: center; }

.orch-overview {
  gap: var(--wf-space-3);
  overflow-y: auto;
  overscroll-behavior: contain;
}
/* 卡片按内容高度走（第六轮定论）：这张图信息量 ~395px，任何「填满视口」的
   做法都会在结构内部造出缝隙（实测三次：居中裂 186px、space-between 裂 160px、
   1fr 走廊变 375px 空带），比底部留白更难读。
   第七轮补充：`justify-content: center` 也撤了——它只是把底部的 351px 搬到页签
   与卡片之间（实测裂出 160px 空白），读者感受是「页面顶部没对齐」，比底部留白更糟。
   现在卡片紧贴页签下方，余量全部留在页尾。 */
.orch-odg-page { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
/* R18 节点数对账行：编排节点 31 与 Skill 目录 32 的差异（工具 Skill / handler-only）在此逐 id 说明 */
/* 顶部对齐：卡片紧贴页签，不做垂直居中 */
.orch-overview { justify-content: flex-start; }

/* ================= 暗色模式（D1 补完）：编排图 ================= */
html[data-theme='dark'] {

  /* 阶段选择 chips：mk-pill 暗色基调由全局原语承接，无页面私有限定 */

  /* 折叠层（字段路由） */
  /* 折叠头基调由 .mk-section__summary--muted / :hover 提供（原 #afb1b6 即 --mk-muted 暗色值） */

  /* 沙盘顶部条返回按钮 */
}
</style>
<style>
/* ===== 总览：交互式流程图 / 逻辑图画布 ===== */
.orch-legend {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-3);
  margin-right: 12px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
.orch-legend__item {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
}
.orch-legend__line {
  width: 18px;
  height: 0;
  border-top: 2px solid var(--mk-role-trunk);
}
.orch-legend__line--trunk { border-top-color: var(--mk-role-trunk); }
.orch-legend__line--base { border-top: 2px dashed var(--mk-role-base); }
.orch-legend__line--bypass { border-top: 2px dashed var(--mk-role-bypass); }

.orch-canvas {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: auto;
  padding: 28px 32px;
  
  background-image: radial-gradient(color-mix(in srgb, var(--mk-line) 90%, transparent) 1px, transparent 1px);
  background-size: 20px 20px;
}

.orch-diagram {
  position: relative;
  width: 100%;
  max-width: 1380px;
  min-width: 1080px;
  margin: auto;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 96px;
}

@media (min-width: 2200px) {
  .orch-diagram { max-width: 1800px; }
}
@media (min-width: 3000px) {
  .orch-diagram { max-width: 2100px; }
}
@media (min-width: 3400px) {
  .orch-diagram { max-width: 2200px; }
}

.orch-zone {
  position: relative;
  z-index: 2;
  width: 100%;
  padding: 20px 20px 18px;
  
  border-radius: var(--wf-radius-lg);
  
  border: 1px dashed color-mix(in srgb, var(--mk-role-trunk) 40%, var(--mk-line));
}

.orch-zone__label {
  position: absolute;
  top: -10px;
  left: 16px;
  padding: 1px 10px;
  border-radius: var(--wf-radius-pill);
  border: 1px solid color-mix(in srgb, var(--mk-role-trunk) 35%, var(--mk-line));
  background: var(--mk-surface);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-role-trunk-ink, var(--mk-muted));
}

.orch-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 1;
}
.orch-edge {
  stroke-width: 1.75;
  stroke-linecap: round;
  transition: stroke 0.15s ease, opacity 0.15s ease, stroke-width 0.15s ease;
}
.orch-edge--start { stroke: var(--mk-muted); }
.orch-edge--trunk { stroke: var(--mk-role-trunk); stroke-width: 2; }
.orch-edge--base { stroke: var(--mk-role-base); stroke-dasharray: 5 4; }
.orch-edge--bypass { stroke: var(--mk-role-bypass); stroke-dasharray: 4 4; }
.orch-edge.is-hot {
  stroke: var(--mk-blue);
  stroke-width: 2.5;
  opacity: 1;
}
.orch-edge.is-dim { opacity: 0.18; }
.orch-edge-dot { transition: fill 0.15s ease, opacity 0.15s ease; }
.orch-edge-dot--start { fill: var(--mk-muted); }
.orch-edge-dot--trunk { fill: var(--mk-role-trunk); }
.orch-edge-dot--base { fill: var(--mk-role-base); }
.orch-edge-dot--bypass { fill: var(--mk-role-bypass); }
.orch-edge-dot.is-hot { fill: var(--mk-blue); opacity: 1; }
.orch-edge-dot.is-dim { opacity: 0.18; }

.orch-edge-tag {
  position: absolute;
  transform: translate(-50%, -50%);
  z-index: 3;
  pointer-events: none;
  padding: 2px 8px;
  border-radius: var(--wf-radius-pill);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  white-space: nowrap;
  transition: opacity 0.15s ease;
}
.orch-edge-tag--base {
  border-color: color-mix(in srgb, var(--mk-role-base) 45%, var(--mk-line));
  color: var(--mk-role-base-ink, var(--mk-muted));
}
.orch-edge-tag--bypass {
  border-color: color-mix(in srgb, var(--mk-role-bypass) 45%, var(--mk-line));
}
.orch-edge-tag.is-dim { opacity: 0.2; }

.orch-tier--trunk {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
}

.orch-tier--support {
  position: relative;
  z-index: 2;
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);
  gap: var(--wf-space-6);
}

.orch-corridor {
  position: relative;
  z-index: 3;
  flex: 1 1 180px;
  min-width: 164px;
  max-width: 224px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.orch-corridor--start {
  flex: 0 0 54px;
  min-width: 54px;
  max-width: 54px;
}

.orch-node {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  padding: 12px 14px;
  text-align: left;
  color: var(--mk-ink);
  cursor: pointer;
  
  border: 1px solid color-mix(in srgb, var(--mk-muted) 34%, var(--mk-line));
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface);
  transition: border-color 0.15s ease, opacity 0.15s ease;
}
.orch-node:hover { border-color: var(--mk-blue); }

.orch-node--start {
  width: 112px;
  flex: 0 0 112px;
  align-items: center;
  justify-content: center;
  padding: 10px 14px;
  border-radius: var(--wf-radius-pill);
  text-align: center;
  cursor: default;
}
.orch-node--trunk {
  flex: 1 1 280px;
  min-width: 248px;
  max-width: 320px;
  border-top: 2px solid var(--mk-role-trunk);
}
.orch-node--bypass {
  border-style: dashed;
  border-color: color-mix(in srgb, var(--mk-role-bypass) 55%, var(--mk-line));
}
.orch-node--base {
  border-top: 2px solid var(--mk-role-base);
}

.orch-port {
  position: absolute;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 1.5px solid var(--mk-muted);
  background: var(--mk-surface);
  pointer-events: none;
}
.orch-port--left { left: -4px; top: 50%; transform: translateY(-50%); }
.orch-port--right { right: -4px; top: 50%; transform: translateY(-50%); }

.orch-node__head { display: flex; align-items: center; gap: 7px; flex-wrap: nowrap; min-width: 0; }
.orch-node__idx {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-role-trunk-ink, var(--mk-muted));
  font-variant-numeric: tabular-nums;
  flex: none;
}
.orch-node__title { font-size: var(--mk-fs-body); font-weight: 600; color: var(--mk-ink); white-space: nowrap; flex: none; }
.orch-node__id { font-size: var(--mk-fs-micro); color: var(--mk-faint); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.orch-node__pulse {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex: none;
}
.orch-node__pulse.is-warn { color: var(--mk-role-trigger-ink); }
.orch-node__pulse.is-pending { color: var(--mk-faint); }
.orch-node__dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--mk-role-trigger);
  animation: orch-pulse-blink 2.4s ease-in-out infinite;
}
.orch-node__duty { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.45; color: var(--mk-muted); }
.orch-node__parts { display: flex; flex-wrap: wrap; gap: 4px var(--wf-space-2); }
.orch-node__part {
  padding: 1px 6px;
  border-radius: var(--wf-radius-sm);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface-2);
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-node__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  flex-wrap: nowrap;
  margin-top: auto;
  padding-top: 7px;
  border-top: 1px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}

.orch-node__foot > span {
  min-width: 0;
  white-space: normal;
  line-height: 1.45;
  /* 只在「·」分隔处折行：overflow-wrap:anywhere 会把「决策门」拆成「决/策门」 */
  word-break: keep-all;
  overflow-wrap: normal;
}
.orch-node__enter {
  flex: none;
  white-space: nowrap;
  margin-left: auto;
}

.orch-edge-pill {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 6px 10px;
  border: 1px solid var(--mk-role-trunk-line, var(--mk-line));
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface);
  color: var(--mk-ink);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s ease, opacity 0.15s ease;
}
.orch-edge-pill:hover,
.orch-edge-pill.is-hot {
  border-color: var(--mk-blue);
}
.orch-edge-pill:focus-visible { outline: none; box-shadow: var(--mk-focus-ring); }
.orch-edge-pill__title {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-ink);
  white-space: nowrap;
}
.orch-edge-pill__meta {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.orch-edge-pill__dots {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.orch-edge-pill__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

@keyframes orch-pulse-blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

.orch-diagram.is-focus .orch-node:not(.is-hot),
.orch-diagram.is-focus .orch-edge-pill:not(.is-hot) {
  opacity: 0.35;
}

/* 常规桌面（≤1500px，含侧栏展开的 1280 笔记本）：画布按容器收窄。
   原 1080px 下限 + 248px 主干卡 + 164px 走廊在 1280 视口会把 03 卡和仿真卡切出右缘；
   这里把节点/走廊/内边距统一降一档，让五块在一屏内完整可读。 */
@media (max-width: 1500px) {
  .orch-canvas { padding: 20px 24px; }
  .orch-zone { padding: 16px 16px 14px; }
  .orch-diagram { min-width: 0; gap: 36px; }
  .orch-node { padding: 10px 12px; }
  .orch-node--start { width: 96px; flex-basis: 96px; padding: 8px 10px; }
  .orch-node--trunk { flex: 1 1 220px; min-width: 200px; max-width: 280px; }
  .orch-corridor { flex: 1 1 120px; min-width: 96px; max-width: 150px; }
  .orch-corridor--start { flex: 0 0 44px; min-width: 44px; max-width: 44px; }
  .orch-tier--support { gap: 18px; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); }
  /* 卡片变窄后底栏的「N Skill · N 硬闸 · N 决策门」会顶到按钮被截成省略号；
     折行比截断好读，按钮仍靠右。 */
  .orch-node__foot { flex-wrap: wrap; row-gap: var(--wf-space-1); }
  .orch-node__foot > span { white-space: normal; overflow: visible; }
  .orch-node__enter { margin-left: auto; }
}

@media (prefers-reduced-motion: reduce) {
  .orch-node__dot { animation: none; }
}
</style>
