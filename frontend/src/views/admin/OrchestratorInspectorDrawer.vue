<template>
  <div v-if="mode" class="orch-drawer-wrap">
    <!-- 遮罩（2026-12-09 抽屉审计）：本抽屉原先没有遮罩——点面板外既不关闭、
         也看不出页面被这层占用。遮罩自己接管点击，下层按钮不会再被"无声"截走。 -->
    <div ref="maskRef" class="orch-drawer__mask" aria-hidden="true"></div>
    <aside
      ref="panelRef"
      class="orch-drawer"
      role="dialog"
      aria-modal="true"
      tabindex="-1"
      aria-label="结构与影响范围检视器"
    >
      <header class="orch-drawer__head">
        <div class="orch-drawer__title-wrap">
          <span class="orch-drawer__eyebrow">{{ eyebrowText }}</span>
          <div class="orch-drawer__title-row">
            <h4 class="orch-drawer__title">{{ titleText }}</h4>
            <span v-if="subtitleTag" class="orch-drawer__id mono">{{ subtitleTag }}</span>
          </div>
        </div>
        <!-- 关闭钮换共享的 mk-drawer__close（2026-12-09 抽屉审计）：原先是 mk-btn--sm，
             没有 aria-label，也是全站唯一不与其他抽屉同形的关闭钮。 -->
        <button type="button" class="mk-drawer__close" aria-label="关闭检视" title="关闭检视" @click="emit('close')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </header>

    <div ref="bodyEl" class="orch-drawer__body">
      <!-- 模式 1：阶段检视 -->
      <template v-if="mode === 'stage' && stage">
        <!-- 阶段近 N 天运行读数 KPI 带 -->
        <div class="orch-kpi-strip">
          <div class="orch-kpi-card">
            <span class="orch-kpi-card__label">近 {{ stagePulseDays || 7 }} 天调用</span>
            <strong class="orch-kpi-card__val" :class="{ 'is-pending': (stagePulseLoading || stagePulseFailed) }" :title="(stagePulseLoading || stagePulseFailed) ? (stagePulseLoading ? '调用量读取中…' : '调用量加载失败，数字暂缺（不是 0）') : undefined">{{ pulseCallsText }}</strong>
          </div>
          <div class="orch-kpi-card">
            <span class="orch-kpi-card__label">成功率</span>
            <strong class="orch-kpi-card__val">{{ pulseSuccessRate }}</strong>
          </div>
          <div class="orch-kpi-card">
            <span class="orch-kpi-card__label">异常 / 失败</span>
            <strong class="orch-kpi-card__val" :class="{ 'is-warn': !(stagePulseLoading || stagePulseFailed) && (stagePulse?.failed ?? 0) > 0 }">{{ (stagePulseLoading || stagePulseFailed) ? '—' : stagePulse ? stagePulse.failed : '—' }}</strong>
          </div>
        </div>

        <!-- 对外移交出口 -->
        <section v-if="stageFlow?.exitTo && stageFlow.exit.length" class="orch-drawer__sec">
          <div class="orch-drawer__sec-head">
            <h5 class="orch-drawer__sec-title">对外移交出口</h5>
            <span class="orch-drawer__sec-meta">移交 → {{ stageZh(stageFlow.exitTo.stageId) }} · 共 {{ stageFlow.exit.length }} 字段</span>
          </div>
          <div class="orch-drawer__chips">
            <button
              v-for="fam in exitFamilies"
              :key="fam.key"
              type="button"
              class="orch-drawer-chip"
              :style="{ '--hz': fam.hue }"
              :title="fam.rawTitle"
              @click="emit('open-journey', stage.id, fam.focusFamily)"
            >
              <i class="orch-drawer-chip__dot" :style="{ background: fam.hue }"></i>
              <span>{{ fam.label }}</span>
              <b>{{ fam.count }}</b>
            </button>
          </div>
        </section>

        <!-- 编排节点与代码硬闸摘要 -->
        <section class="orch-drawer__sec">
          <div class="orch-drawer__sec-head">
            <h5 class="orch-drawer__sec-title">编排节点与硬闸</h5>
            <span class="orch-drawer__sec-meta">{{ stage.skills.length }} Skill · {{ codeGateCount }} 硬闸</span>
          </div>
          <ul v-if="stage.skills.length" class="orch-drawer__list">
            <li v-for="sk in stage.skills" :key="sk.id" class="orch-drawer__item orch-drawer__item--row">
              <span class="orch-drawer__item-name">{{ sk.name }}</span>
              <span class="orch-drawer__item-code mono" :title="sk.id">{{ sk.id }}</span>
            </li>
          </ul>
          <p v-else class="orch-drawer__empty">本阶段暂无挂载 Skill</p>
        </section>

        <section v-if="decisionGates.length" class="orch-drawer__sec">
          <h5 class="orch-drawer__sec-title">决策门运行读数</h5>
          <ul class="orch-drawer__list">
            <li v-for="g in decisionGates" :key="g.id" class="orch-drawer__item">
              <div class="orch-drawer__gate-row">
                <strong>{{ g.label }}</strong>
                <span class="orch-gate-status" :class="`orch-gate-status--${g.status}`">
                  {{ statusLabel(g.status) }}
                </span>
              </div>
              <span class="orch-drawer__telemetry mono">
                调用 {{ g.calls }} · 回退 {{ g.fallbacks }} · 均值 {{ g.avgLatencyMs }}ms
              </span>
            </li>
          </ul>
        </section>

        <section v-if="displayFamilies.length" class="orch-drawer__sec">
          <h5 class="orch-drawer__sec-title">产出数据族</h5>
          <div class="orch-drawer__chips">
            <button
              v-for="fam in displayFamilies"
              :key="fam.key"
              type="button"
              class="orch-drawer-chip"
              :style="{ '--hz': fam.hue }"
              :title="fam.rawTitle"
              @click="emit('open-journey', stage.id, fam.focusFamily)"
            >
              <i class="orch-drawer-chip__dot" :style="{ background: fam.hue }"></i>
              <span>{{ fam.label }}</span>
              <b>{{ fam.count }}</b>
            </button>
          </div>
        </section>
      </template>

      <!-- 模式 2：边数据包检视 -->
      <template v-else-if="mode === 'packet' && packet">
        <p class="orch-drawer__sub">
          {{ stageZh(packet.fromId) }} → {{ stageZh(packet.toId) }} · 共 {{ totalPacketCount }} 个移交字段
        </p>

        <div v-if="packetGroups.length > 1" class="orch-drawer__tabs" role="tablist" aria-label="移交数据族" @keydown="onPacketTabKeydown">
          <button
            type="button"
            role="tab"
            class="orch-drawer__tab"
            :class="{ 'is-on': selectedPacketFamily === 'all' }"
            :aria-selected="selectedPacketFamily === 'all'"
            :tabindex="selectedPacketFamily === 'all' ? 0 : -1"
            @click="selectedPacketFamily = 'all'"
          >全部 {{ totalPacketCount }}</button>
          <button
            v-for="g in packetGroups"
            :key="g.family"
            type="button"
            role="tab"
            class="orch-drawer__tab"
            :class="{ 'is-on': selectedPacketFamily === g.family }"
            :aria-selected="selectedPacketFamily === g.family"
            :tabindex="selectedPacketFamily === g.family ? 0 : -1"
            :title="g.family"
            @click="selectedPacketFamily = g.family"
          >
            <i class="orch-drawer-chip__dot" :style="{ background: g.hue }"></i>
            <span>{{ familyZh(g.family) }}</span>
            <b>{{ g.count }}</b>
          </button>
        </div>

        <section class="orch-drawer__sec">
          <h5 class="orch-drawer__sec-title">移交字段明细</h5>
          <ul class="orch-drawer__list">
            <li
              v-for="chip in packetFields"
              :key="chip.id"
              class="orch-drawer__item orch-drawer__item--clickable"
              @click="emit('select-field', chip.fieldId)"
            >
              <div class="orch-drawer__gate-row">
                <strong class="orch-drawer__field-title">{{ cleanFieldDescription(chip.description, chip.fieldId) }}</strong>
                <span v-if="chip.internal" class="orch-gate-status orch-gate-status--idle">内部</span>
              </div>
              <span class="orch-drawer__field-key mono" :title="chip.fieldId">{{ chip.fieldId }}</span>
            </li>
            <li v-if="!packetFields.length" class="orch-drawer__empty">暂无明细字段</li>
          </ul>
        </section>
      </template>

      <!-- 模式 3：全局字段血缘与影响面 -->
      <template v-else-if="mode === 'field' && blastRadius">
        <div class="orch-chain" aria-label="字段流转链路">
          <span class="orch-chain__step">产出方 {{ blastRadius.writers.length }}</span>
          <span class="orch-chain__arrow" aria-hidden="true">→</span>
          <span class="orch-chain__step">跨阶段移交 {{ blastRadius.handoffs.length }}</span>
          <span class="orch-chain__arrow" aria-hidden="true">→</span>
          <span class="orch-chain__step">下游消费 {{ blastRadius.readers.length + realConsumers.length }}</span>
          <!-- 编辑入口前置（2026-12-10 新人走查）：可改的部分原先只在抽屉最底部，
               陌生人读完 6 段只读信息才知道这里能编辑，或干脆以为整页只读。 -->
          <button
            v-if="activeRouting && !activeRouting.locked && stageWritable"
            type="button"
            class="mk-btn mk-btn--sm orch-chain__edit"
            title="跳到本页底部的「低代码路由编排」：改渲染策略、移交目标、内部/累积"
            @click="scrollToRouting"
          >编辑路由 ↓</button>
        </div>

        <div class="orch-drawer__badges">
          <span class="orch-layer-badge" :style="{ borderColor: blastRadius.hue }">{{ familyZh(blastRadius.family) }}</span>
          <span v-if="blastRadius.valueType" class="orch-gate-status orch-gate-status--idle mono">{{ blastRadius.valueType }}</span>
          <span
            class="orch-gate-status"
            :class="blastRadius.orphanKind === 'connected' ? 'orch-gate-status--active' : 'orch-gate-status--not-configured'"
          >
            {{ orphanLabel(blastRadius.orphanKind) }}
          </span>
          <span v-if="blastRadius.isDrift" class="orch-gate-status orch-gate-status--disabled">声明不一致</span>
        </div>
        <p v-if="fieldBody" class="orch-drawer__sub">{{ fieldBody }}</p>
        <div v-if="fieldStructure.fields.length" class="orch-drawer__struct">
          <span class="orch-drawer__struct-k">包含字段</span>
          <span v-for="f in fieldStructure.fields" :key="f" class="orch-enum-pill mono">{{ f }}</span>
        </div>

        <section class="orch-drawer__sec">
          <h5 class="orch-drawer__sec-title">字段约束与定义</h5>
          <div class="orch-constraints">
            <div class="orch-constraints__row">
              <span class="orch-constraints__k">必填与角色</span>
              <span class="orch-constraints__v">{{ fieldRoleText }}</span>
            </div>
            <div v-if="isSourceOfTruth" class="orch-constraints__row">
              <span class="orch-constraints__k">字段地位</span>
              <span class="orch-constraints__v">唯一事实源 · 其余兼容字段由后端从它派生</span>
            </div>
            <div class="orch-constraints__row">
              <span class="orch-constraints__k">数据类型</span>
              <span class="orch-constraints__v mono">{{ blastRadius.valueType || activeChip?.valueType || '未声明' }}</span>
            </div>
            <div class="orch-constraints__row">
              <span class="orch-constraints__k">流转约束</span>
              <span class="orch-constraints__v">{{ fieldFlowConstraintText }}</span>
            </div>
            <div v-if="fieldConstraints.derivedFrom" class="orch-constraints__row">
              <span class="orch-constraints__k">派生来源</span>
              <span class="orch-constraints__v">
                <span class="mono">{{ fieldConstraints.derivedFrom }}</span> · 后端派生兼容，非模型直出
              </span>
            </div>
            <div v-if="fieldConstraints.enumValues.length" class="orch-constraints__row">
              <span class="orch-constraints__k">枚举取值</span>
              <div class="orch-enum-list">
                <span v-for="v in fieldConstraints.enumValues" :key="v" class="orch-enum-pill mono">{{ v }}</span>
              </div>
            </div>
            <div v-if="fieldConstraints.notes.length" class="orch-constraints__row">
              <span class="orch-constraints__k">契约与格式</span>
              <span class="orch-constraints__v">{{ fieldConstraints.notes.join(' · ') }}</span>
            </div>
            <div v-if="activeChip?.notes" class="orch-constraints__row">
              <span class="orch-constraints__k">业务备注</span>
              <span class="orch-constraints__v">{{ activeChip.notes }}</span>
            </div>
          </div>
        </section>

        <!-- 字段管理口径（2026-12-10 用户「看不到具体字段怎么管理的，只知道 yaml 里有这些字段」）：
             这几个属性只存在于路由声明里，画布和表格都没有位置展示——抽屉是唯一能一次看全的地方。
             顺序按「值从哪来 → 落在哪 → 给谁看」排，与 yaml 里 fields / routings 的键一一对应。 -->
        <section class="orch-drawer__sec">
          <h5 class="orch-drawer__sec-title">字段管理口径</h5>
          <div class="orch-constraints">
            <div class="orch-constraints__row">
              <span class="orch-constraints__k">抽取路径</span>
              <span class="orch-constraints__v mono">{{ activeChip?.pathInRawOutput || '（未单独声明，按字段名从原始输出取）' }}</span>
            </div>
            <div class="orch-constraints__row">
              <span class="orch-constraints__k">落库键</span>
              <span class="orch-constraints__v mono">{{ activeChip?.persistKey || '未声明落库键（由写入方代码决定）' }}</span>
            </div>
            <div class="orch-constraints__row">
              <span class="orch-constraints__k">可见层</span>
              <span class="orch-constraints__v">{{ renderText }}</span>
            </div>
            <div class="orch-constraints__row">
              <span class="orch-constraints__k">累积与归属</span>
              <span class="orch-constraints__v">{{ accumulateText }}</span>
            </div>
            <div class="orch-constraints__row">
              <span class="orch-constraints__k">声明位置</span>
              <span class="orch-constraints__v mono">{{ declarationPath }}</span>
            </div>
          </div>
        </section>

        <section class="orch-drawer__sec">
          <h5 class="orch-drawer__sec-title">写入方（Producers）</h5>
          <p v-if="fieldConstraints.derivedFrom" class="orch-drawer__sub">
            兼容字段：由后端从 <span class="mono">{{ fieldConstraints.derivedFrom }}</span> 派生，写入方为历史路由声明，仅作兼容参考。
          </p>
          <ul class="orch-drawer__list">
            <li v-for="(w, i) in blastRadius.writers" :key="`${w.stageId}-${w.stepName}-${i}`" class="orch-drawer__item">
              <span class="mono">{{ w.stageId }}</span> · {{ w.stepName }}
            </li>
            <li v-if="!blastRadius.writers.length" class="orch-drawer__empty">无显式写入方</li>
          </ul>
        </section>

        <section class="orch-drawer__sec">
          <h5 class="orch-drawer__sec-title">跨阶段移交（Handoffs）</h5>
          <ul class="orch-drawer__list">
            <li v-for="(h, i) in blastRadius.handoffs" :key="`${h.fromStage}-${h.toStage}-${i}`" class="orch-drawer__item mono">
              {{ h.fromStage }} → {{ h.toStage }}
            </li>
            <li v-if="!blastRadius.handoffs.length" class="orch-drawer__empty">仅阶段内流转</li>
          </ul>
        </section>

        <section class="orch-drawer__sec">
          <h5 class="orch-drawer__sec-title">消费方（Consumers）</h5>
          <ul class="orch-drawer__list">
            <li v-for="(r, i) in blastRadius.readers" :key="`${r.stageId}-${r.stepName}-${i}`" class="orch-drawer__item">
              <span class="mono">{{ r.stageId }}</span> · {{ r.stepName }}
            </li>
            <li v-if="!blastRadius.readers.length" class="orch-drawer__empty">无显式消费方</li>
          </ul>
        </section>

        <section v-if="realConsumers.length" class="orch-drawer__sec">
          <h5 class="orch-drawer__sec-title">系统真实消费者</h5>
          <ul class="orch-drawer__list">
            <li v-for="c in realConsumers" :key="c" class="orch-drawer__item">
              <span>{{ c }}</span>
            </li>
          </ul>
        </section>

        <section v-if="activeRouting" ref="routingSecEl" class="orch-drawer__sec">
          <h5 class="orch-drawer__sec-title">低代码路由编排</h5>
          <p v-if="activeRouting.locked || !stageWritable" class="orch-edit-lock">
            {{ activeRouting.locked ? '该字段为平台锁定项，仅支持只读检视' : '当前编排文件为只读状态' }}
          </p>
          <div v-else class="orch-edit-form">
            <label class="mk-field">
              <span class="mk-field__label">渲染策略</span>
              <MkSelect v-model="editForm.render" :options="RENDER_OPTIONS" block />
            </label>
            <div class="mk-field">
              <span class="mk-field__label">跨阶段移交目标</span>
              <div class="orch-edit-targets">
                <label v-for="t in HANDOFF_STAGE_OPTIONS" :key="t.id" class="orch-edit-check">
                  <input v-model="editForm.handoff" type="checkbox" :value="t.id" />
                  <span>{{ t.label }}</span>
                </label>
              </div>
            </div>
            <div class="orch-edit-flags">
              <label class="orch-edit-check">
                <input v-model="editForm.internal" type="checkbox" />
                <span>内部字段</span>
              </label>
              <label class="orch-edit-check">
                <input v-model="editForm.accumulate" type="checkbox" />
                <span>跨轮累积</span>
              </label>
            </div>
            <label class="mk-field">
              <span class="mk-field__label">业务备注</span>
              <input v-model="editForm.notes" class="mk-field__input" placeholder="补充字段用途或交接说明" />
            </label>
            <div class="orch-edit-actions">
              <button
                type="button"
                class="mk-btn mk-btn--primary mk-btn--sm"
                :disabled="savingRouting || !editDirty"
                @click="saveRouting"
              >{{ savingRouting ? '保存中…' : '保存路由' }}</button>
            </div>
          </div>
        </section>
      </template>
    </div>

    <!-- 吸底操作栏：始终可点，不随正文滚出视口 -->
    <footer class="orch-drawer__foot">
      <template v-if="mode === 'stage' && stage">
        <button type="button" class="mk-btn mk-btn--primary mk-btn--sm" @click="emit('open-journey', stage.id)">
          进入字段流转 →
        </button>
        <button type="button" class="mk-btn mk-btn--sm" @click="emit('open-file', stage.id)">
          编排文件
        </button>
      </template>
      <template v-else-if="mode === 'packet' && packet">
        <button
          type="button"
          class="mk-btn mk-btn--primary mk-btn--sm"
          @click="emit('open-journey', packet.fromId, selectedPacketFamily === 'all' ? packet.family : selectedPacketFamily)"
        >
          在字段流转中聚焦 →
        </button>
      </template>
      <template v-else-if="mode === 'field' && blastRadius">
        <button
          type="button"
          class="mk-btn mk-btn--primary mk-btn--sm"
          title="复制文件、字段声明与路由行，直接交给 AI 修改编排文件"
          @click="emit('copy-locator')"
        >复制字段定位（供 AI 修改）</button>
        <button
          v-for="s in blastRadius.stages"
          :key="s.stageId"
          type="button"
          class="mk-btn mk-btn--sm"
          @click="emit('open-journey', s.stageId, blastRadius.family)"
        >
          {{ s.stageId }} 流转 →
        </button>
      </template>
    </footer>
    </aside>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { adminFieldRoutingsApi } from '@/api/adminApi'
import { groupChips, type FlowChip, type StageFlow } from './dataFlow'
import { pulseCallsTextOf, pulseSuccessRateOf, type StagePulse } from './orchestratorOverview'
import type { FieldBlastRadius, OrphanKind } from './orchestratorSearch'
import {
  cleanFieldDescription, edgeZh, extractFieldConstraints, familyZh, fieldTitle, isUiCopyFamily, splitFieldStructure, stageZh,
} from './orchestratorCopy'
import { toast } from '@/utils/toast'
import MkSelect from '@/components/mk/MkSelect.vue'
import { useEscape } from './useEscape'
import { useMaskClose, useOverlay } from './useOverlay'

export interface FieldLineageEntry {
  skillId: string
  field: string
  consumers: string[]
  note?: string
}

export interface EditableRouting {
  agentId: string
  fieldId: string
  render: 'visible' | 'hidden'
  handoff: string[]
  internal: boolean
  accumulate: boolean
  visibilityPreset: string | null
  notes: string | null
  locked: boolean
}

export type GateRuntimeStatus = 'active' | 'idle' | 'disabled' | 'not-configured'
export interface GateTelemetryItem {
  id: string
  stage: string
  kind: 'code-gate' | 'decision-gate' | 'llm-judge' | 'rerank-gate'
  label: string
  description: string
  status: GateRuntimeStatus
  calls: number
  fallbacks: number
  avgLatencyMs: number
}
export interface GateTelemetryOverview {
  decisionEnabled: boolean
  decisionConfigured: boolean
  gates: GateTelemetryItem[]
  byStage: Record<string, { codeGates: number; decisionGates: number; calls: number; fallbacks: number }>
}

const props = defineProps<{
  mode: 'stage' | 'packet' | 'field' | null
  stage?: { id: string; name: string; agentId: string; skills: Array<{ id: string; name: string }> } | null
  stageFlow?: StageFlow | null
  stagePulse?: StagePulse | null
  stagePulseDays?: number; stagePulseLoading?: boolean; stagePulseFailed?: boolean
  packet?: { fromId: string; toId: string; family: string } | null
  blastRadius?: FieldBlastRadius | null
  gateOverview?: GateTelemetryOverview | null
  lineageEntries?: FieldLineageEntry[]
  activeRouting?: EditableRouting | null
  activeChip?: FlowChip | null
  promptRoleMeta?: Array<{ id: string; label: string; hint: string }>
  stageWritable?: boolean
}>()

const emit = defineEmits<{
  close: []
  'open-journey': [stageId: string, focusFamily?: string]
  'open-routing': [stageId: string]
  'open-file': [stageId: string]
  'select-field': [fieldId: string]
  'copy-locator': []
  'routing-saved': []
}>()

/* 「编辑路由 ↓」：滚到抽屉内的编排段，不动整页滚动 */
const bodyEl = ref<HTMLElement | null>(null)
const routingSecEl = ref<HTMLElement | null>(null)
function scrollToRouting() {
  const el = routingSecEl.value
  const body = bodyEl.value
  if (!el || !body) return
  const top = el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 10
  body.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
}

const eyebrowText = computed(() => {
  if (props.mode === 'stage') return '阶段运行读数与出口'
  if (props.mode === 'packet') return '跨阶段移交数据包'
  if (props.mode === 'field') return '跨阶段字段影响范围'
  return ''
})

const titleText = computed(() => {
  if (props.mode === 'stage') return stageZh(props.stage?.id || '')
  if (props.mode === 'packet' && props.packet) {
    return edgeZh(props.packet.fromId, props.packet.toId)
  }
  /* 字段模式：H1 用中文短名（描述首句），机器码下沉为副标题。
     此前直接拿 `control.checkpoint` 当标题——契约里的中文名根本没露出来。 */
  if (props.mode === 'field') return fieldTitle(props.blastRadius?.description, props.activeChip?.short) || props.blastRadius?.fieldId || ''
  return ''
})

const subtitleTag = computed(() => {
  if (props.mode === 'stage') return props.stage?.agentId || ''
  if (props.mode === 'field') return props.blastRadius?.fieldId || ''
  return ''
})

/** 可见层：路由声明的 render + internal 两个键合成一句人话 */
const renderText = computed(() => {
  const c = props.activeChip
  if (!c) return '—'
  const layer = c.render === 'hidden' ? '后台隐藏（学习者界面不展示）' : '学习者可见'
  return c.internal ? `${layer} · 内部字段（仅编排内部消费）` : layer
})
/** 累积与归属：是否并入学习者状态 */
const accumulateText = computed(() => {
  const c = props.activeChip
  if (!c) return '—'
  if (c.accumulate) return '跨轮累积进学习者状态'
  return '单轮字段，不累积'
})
/** 声明位置：编排文件的唯一真源坐标（文件名 + 两个键），复制给 AI 时同一口径 */
const declarationPath = computed(() => {
  const stageId = props.blastRadius?.stages[0]?.stageId || props.stage?.id || ''
  const c = props.activeChip
  if (!stageId || !c) return '—'
  return `prompts/orchestration/${stageId}.yaml · fields[${c.fieldId}] + routings[${c.agentId}]`
})

/** 字段描述拆成「人话正文 + 结构清单」：括号里纯 ASCII 字段名排成胶囊，正文去掉标题那句避免复读 */
const fieldStructure = computed(() => splitFieldStructure(props.blastRadius?.description))
const fieldBody = computed(() => {
  const text = fieldStructure.value.text
  if (!text) return ''
  const title = fieldTitle(props.blastRadius?.description, props.activeChip?.short)
  const body = title && text.startsWith(title)
    ? text.slice(title.length).replace(/^[\s，,；;：:。·—]+/, '')
    : text
  return cleanFieldDescription(body) || cleanFieldDescription(text)
})

const pulseSuccessRate = computed(() => pulseSuccessRateOf(props.stagePulse, props.stagePulseLoading, props.stagePulseFailed))
const pulseCallsText = computed(() => pulseCallsTextOf(props.stagePulse, props.stagePulseLoading, props.stagePulseFailed))

interface DisplayFamilyItem {
  key: string
  label: string
  count: number
  hue: string
  focusFamily?: string
  rawTitle: string
}

function foldFamilies(raw: Array<{ name: string; count: number; hue: string }>): DisplayFamilyItem[] {
  const out: DisplayFamilyItem[] = []
  let uiCopyCount = 0
  let uiCopyHue = ''
  const uiCopyRaw: string[] = []
  for (const f of raw) {
    if (isUiCopyFamily(f.name)) {
      uiCopyCount += f.count
      if (!uiCopyHue) uiCopyHue = f.hue
      uiCopyRaw.push(`${f.name} (${f.count})`)
    } else {
      out.push({
        key: f.name,
        label: familyZh(f.name),
        count: f.count,
        hue: f.hue,
        focusFamily: f.name,
        rawTitle: `${f.name} · ${f.count} 个字段`,
      })
    }
  }
  if (uiCopyCount > 0) {
    out.push({
      key: '__ui_copy__',
      label: '界面展示文案',
      count: uiCopyCount,
      hue: uiCopyHue || 'var(--mk-muted)',
      focusFamily: undefined,
      rawTitle: `含 ${uiCopyRaw.join('、')}`,
    })
  }
  return out
}

const displayFamilies = computed(() => foldFamilies(props.stageFlow?.families || []))
const exitFamilies = computed(() => {
  if (!props.stageFlow?.exit?.length) return []
  return foldFamilies(
    groupChips(props.stageFlow.exit).map((g) => ({ name: g.family, count: g.count, hue: g.hue }))
  )
})

const selectedPacketFamily = ref('all')
watch(
  () => props.packet,
  () => {
    selectedPacketFamily.value = 'all'
  }
)

const packetGroups = computed(() => {
  if (!props.stageFlow) return []
  return groupChips(props.stageFlow.exit)
})
const totalPacketCount = computed(() => packetGroups.value.reduce((sum, g) => sum + g.count, 0))

/** 数据族页签的键盘契约：方向键循环、Home/End 到两端，并同步 roving tabindex。 */
function onPacketTabKeydown(e: KeyboardEvent) {
  const keys = ['all', ...packetGroups.value.map((g) => g.family)]
  const cur = Math.max(0, keys.indexOf(selectedPacketFamily.value))
  let next = cur
  if (e.key === 'ArrowRight') next = (cur + 1) % keys.length
  else if (e.key === 'ArrowLeft') next = (cur - 1 + keys.length) % keys.length
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = keys.length - 1
  else return
  e.preventDefault()
  selectedPacketFamily.value = keys[next]
  nextTick(() => {
    const tabs = (e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="tab"]')
    tabs[next]?.focus()
  })
}

const stageGates = computed(() => {
  if (!props.stage || !props.gateOverview?.gates) return []
  return props.gateOverview.gates.filter((g) => g.stage === props.stage?.id)
})
const codeGateCount = computed(() => stageGates.value.filter((g) => g.kind === 'code-gate').length)
const decisionGates = computed(() => stageGates.value.filter((g) => g.kind !== 'code-gate'))

const packetFields = computed(() => {
  if (!props.packet || !props.stageFlow) return []
  if (selectedPacketFamily.value === 'all') return props.stageFlow.exit
  const group = packetGroups.value.find((g) => g.family === selectedPacketFamily.value)
  return group?.chips || []
})

useEscape(() => !!props.mode, () => emit('close'))

/* 覆盖层语义（2026-12-09 抽屉审计）：本抽屉是自写 aside，此前完全没有模态行为——
   点面板外不关闭、背景能滚、焦点永远不进面板、关闭也不回焦。接 useOverlay 一次收口
   （锁滚 + aria-modal + 聚焦面板 + Tab 陷阱 + 关闭回焦），与 DataFlowGraph 字段抽屉同款。
   遮罩与遮罩关闭由 useMaskClose 提供（按下与松开都落在遮罩上才关）。 */
const overlayOpen = computed(() => !!props.mode)
const panelRef = ref<HTMLElement | null>(null)
const maskRef = ref<HTMLElement | null>(null)
useOverlay(overlayOpen, panelRef)
useMaskClose(maskRef, () => emit('close'))

function statusLabel(status: GateRuntimeStatus): string {
  switch (status) {
    case 'active': return '已激活'
    case 'idle': return '待触发'
    case 'not-configured': return '未配置（回退）'
    case 'disabled': return '已停用'
  }
}

function orphanLabel(kind: OrphanKind): string {
  if (kind === 'connected') return '闭环已接通'
  if (kind === 'write-only') return '只写未消费'
  return '只读未产出'
}

const fieldConstraints = computed(() => extractFieldConstraints(props.blastRadius?.description || props.activeChip?.description))
const isSourceOfTruth = computed(() => (props.blastRadius?.fieldId || props.activeChip?.fieldId) === 'clarification')
const fieldRoleText = computed(() => {
  const role = props.activeChip?.role || ''
  if (!role) return '未声明'
  const meta = props.promptRoleMeta?.find((m) => m.id === role)
  return meta ? `${meta.label} · ${meta.hint}` : role
})
const fieldFlowConstraintText = computed(() => {
  const render = props.activeChip?.render ?? props.activeRouting?.render
  const accum = props.activeChip?.accumulate ?? props.activeRouting?.accumulate
  const internal = props.activeChip?.internal ?? props.activeRouting?.internal
  const lock = props.activeChip?.lockLevel || (props.activeRouting?.locked ? 'system' : '')
  const parts: string[] = []
  if (render) parts.push(render === 'hidden' ? '后台流转（隐藏）' : '对学习者可见')
  parts.push(accum ? '跨轮累积' : '单轮生效')
  if (internal) parts.push('内部字段')
  if (lock === 'system') parts.push('系统锁定')
  else if (lock === 'structure') parts.push('结构锁定')
  return parts.join(' · ')
})

const realConsumers = computed(() => {
  const br = props.blastRadius
  const entries = props.lineageEntries || []
  if (!br || !entries.length) return []
  const writerSkills = new Set(br.writers.map((w) => w.stepName.replace(/^skill:/, '')))
  const rootSeg = br.fieldId.split('.')[0]
  const out: string[] = []
  for (const e of entries) {
    if (!writerSkills.has(e.skillId)) continue
    if (e.field === '*' || e.field === br.fieldId || e.field === rootSeg || br.fieldId.startsWith(`${e.field}.`)) {
      for (const c of e.consumers) {
        if (!out.includes(c)) out.push(c)
      }
    }
  }
  return out
})

const HANDOFF_STAGE_OPTIONS = [
  { id: 'goal', label: '01 目标澄清' },
  { id: 'path', label: '02 路径规划' },
  { id: 'teaching', label: '03 课堂教学' },
  { id: 'profile', label: '学情底座' },
  { id: 'simulation', label: '仿真评测' },
]

const savingRouting = ref(false)
/* 渲染策略下拉（2026-12-09 原生 <select> → MkSelect，与全站自绘下拉统一） */
const RENDER_OPTIONS: Array<{ value: 'visible' | 'hidden'; label: string }> = [
  { value: 'visible', label: '对学习者/提示词可见' },
  { value: 'hidden', label: '仅后台流转（隐藏）' }
]

const editForm = reactive({
  render: 'visible' as 'visible' | 'hidden',
  handoff: [] as string[],
  internal: false,
  accumulate: false,
  notes: '',
})

watch(
  () => props.activeRouting,
  (r) => {
    if (!r) return
    editForm.render = r.render
    editForm.handoff = [...r.handoff]
    editForm.internal = r.internal
    editForm.accumulate = r.accumulate
    editForm.notes = r.notes || ''
  },
  { immediate: true }
)

const editDirty = computed(() => {
  const r = props.activeRouting
  if (!r) return false
  if (editForm.render !== r.render) return true
  if (editForm.internal !== r.internal) return true
  if (editForm.accumulate !== r.accumulate) return true
  if (editForm.notes.trim() !== (r.notes || '').trim()) return true
  const a = [...editForm.handoff].sort().join(',')
  const b = [...r.handoff].sort().join(',')
  return a !== b
})

async function saveRouting() {
  const r = props.activeRouting
  if (!r || savingRouting.value || !editDirty.value) return
  savingRouting.value = true
  try {
    await adminFieldRoutingsApi.patchRouting(r.agentId, r.fieldId, {
      render: editForm.render,
      handoff: [...editForm.handoff],
      internal: editForm.internal,
      accumulate: editForm.accumulate,
      notes: editForm.notes.trim() || null,
    })
    emit('routing-saved')
  } catch (e) {
    toast.error(`保存路由失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    savingRouting.value = false
  }
}
</script>

<style scoped>
/* 容器只负责遮罩定位；抽屉本体仍是 fixed 靠右（2026-12-09 抽屉审计加了遮罩层）。
   容器 pointer-events: none——否则那块不可见的 div 会盖住页面并截走点击；
   遮罩与面板自己接管。 */
.orch-drawer-wrap { position: fixed; inset: 0; z-index: var(--mk-z-drawer, 240); pointer-events: none; }
.orch-drawer__mask { position: absolute; inset: 0; pointer-events: auto; background: var(--wf-overlay); }
.orch-drawer {
  position: fixed;
  top: 52px;
  right: 0;
  bottom: 0;
  z-index: var(--mk-z-drawer, 240);
  pointer-events: auto;
  width: var(--mk-drawer-w-sm, 480px);
  max-width: 92vw;
  border-left: 1px solid var(--mk-line);
  background: var(--mk-surface);
  box-shadow: var(--wf-shadow-overlay);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.orch-drawer__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  padding: 14px 16px;
  border-bottom: 1px solid var(--mk-line);
}
.orch-drawer__title-wrap { min-width: 0; }
.orch-drawer__eyebrow { display: block; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.orch-drawer__title-row {
  display: flex;
  align-items: baseline;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  margin-top: 2px;
}
.orch-drawer__title {
  margin: 0;
  font-size: var(--mk-fs-body);
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-drawer__id {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.orch-drawer__body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 14px 16px 18px;
  display: grid;
  gap: var(--wf-space-4);
  align-content: start;
  /* 2026-12-09 字段详情抽屉实测：正文总高 1700+ 超出抽屉时，隐式网格行会被压到
     2px（筛选 chips 行只剩内边距），chips 溢出叠在「移交字段明细」标题上。
     行高锚到内容高，压缩只发生在滚动容器内。 */
  grid-auto-rows: max-content;
}
.orch-kpi-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--wf-space-2);
}
.orch-kpi-card {
  display: grid;
  gap: 2px;
  padding: 0 10px;
  border-left: 1px solid var(--mk-line);
}
.orch-kpi-card:first-child { padding-left: 0; border-left: 0; }
.orch-kpi-card__label { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.orch-kpi-card__val {
  font-size: var(--mk-fs-body);
  font-weight: 700;
  color: var(--mk-ink);
  font-variant-numeric: tabular-nums;
}
.orch-kpi-card__val.is-warn { color: var(--mk-amber); }
.orch-drawer__tabs {
  display: flex;
  flex-wrap: nowrap;
  gap: var(--wf-space-2);
  overflow-x: auto;
  scrollbar-width: none;
  padding-bottom: 2px;
}
.orch-drawer__tabs::-webkit-scrollbar { display: none; }
.orch-drawer__tab {
  flex: none;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-pill);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  font: inherit;
  font-size: var(--mk-fs-micro);
  cursor: pointer;
}
.orch-drawer__tab.is-on {
  border-color: var(--mk-blue);
  color: var(--mk-ink);
  background: color-mix(in srgb, var(--mk-blue) 10%, var(--mk-surface));
}
.orch-chain {
  display: flex;
  align-items: center;
  gap: var(--wf-space-1);
  flex-wrap: wrap;
  padding: 0 0 10px;
  border-bottom: 1px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
}
.orch-chain__step {
  font-weight: 600;
  color: var(--mk-ink);
  font-variant-numeric: tabular-nums;
}
.orch-chain__arrow { color: var(--mk-faint); }
.orch-constraints {
  display: grid;
  gap: 0;
}
.orch-constraints__row {
  display: grid;
  gap: 3px;
  padding: 8px 0;
  border-top: 1px solid var(--mk-line);
}
.orch-constraints__row:first-child { padding-top: 0; border-top: 0; }
.orch-constraints__row:last-child { padding-bottom: 0; }
.orch-constraints__k {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.orch-constraints__v {
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  line-height: 1.45;
}
.orch-enum-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.orch-enum-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--wf-radius-sm);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface);
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
}
.orch-drawer__sub { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.5; }
.orch-drawer__struct { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: -2px; }
.orch-drawer__struct-k { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.orch-drawer__sec { display: grid; gap: var(--wf-space-2); }
.orch-drawer__sec-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-2); }
.orch-drawer__sec-title { margin: 0; font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted); }
.orch-drawer__sec-meta { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.orch-layer-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  border-radius: var(--wf-radius-pill);
  border: 1px solid var(--mk-line);
}
.orch-drawer__list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--wf-space-2); }
.orch-drawer__item {
  display: grid;
  gap: 3px;
  min-width: 0;
  padding: 8px 10px;
  border-radius: var(--wf-radius-sm);
  background: color-mix(in srgb, var(--mk-line) 28%, transparent);
  font-size: var(--mk-fs-micro);
}
.orch-drawer__item--row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
}
.orch-drawer__item-name { font-weight: 600; color: var(--mk-ink); white-space: nowrap; }
.orch-drawer__item-code {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-faint);
}
.orch-drawer__item--clickable { cursor: pointer; }
.orch-drawer__item--clickable:hover { outline: 1px solid var(--mk-blue); }
.orch-drawer__field-title {
  color: var(--mk-ink);
  font-weight: 600;
  line-height: 1.45;
  min-width: 0;
}
.orch-drawer__field-key {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-faint);
}
.orch-drawer__telemetry { color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.orch-drawer__empty { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.orch-drawer__gate-row { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2); min-width: 0; }
.orch-gate-status {
  flex: none;
  font-size: var(--mk-fs-micro);
  padding: 1px 6px;
  border-radius: var(--wf-radius-pill);
  border: 1px solid var(--mk-line);
  white-space: nowrap;
}
.orch-gate-status--active { color: var(--mk-green); border-color: color-mix(in srgb, var(--mk-green) 45%, var(--mk-line)); }
.orch-gate-status--idle { color: var(--mk-muted); }
.orch-gate-status--not-configured { color: var(--mk-amber); border-color: color-mix(in srgb, var(--mk-amber) 45%, var(--mk-line)); }
.orch-gate-status--disabled { color: var(--mk-red); border-color: color-mix(in srgb, var(--mk-red) 45%, var(--mk-line)); }
.orch-drawer__chips,
.orch-drawer__badges { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
.orch-drawer-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid color-mix(in srgb, var(--hz) 35%, var(--mk-line));
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface);
  font: inherit;
  font-size: var(--mk-fs-micro);
  cursor: pointer;
}
.orch-drawer-chip__dot { width: 6px; height: 6px; border-radius: 50%; }
.orch-drawer__foot {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-2);
  padding: 10px 16px;
  border-top: 1px solid var(--mk-line);
  background: var(--mk-surface);
}
.orch-edit-lock {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
}
.orch-edit-form { display: grid; gap: var(--wf-space-2); }
.orch-edit-targets { display: flex; flex-wrap: wrap; gap: var(--wf-space-1) var(--wf-space-3); padding-top: 2px; }
.orch-edit-flags { display: flex; flex-wrap: wrap; gap: var(--wf-space-3); }
.orch-edit-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  cursor: pointer;
}
.orch-edit-actions { display: flex; justify-content: flex-end; }
</style>
