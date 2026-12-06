<template>
  <div v-if="mode" class="orch-drawer-backdrop" @click.self="emit('close')">
    <aside class="orch-drawer" aria-label="结构与影响范围检视器">
      <header class="orch-drawer__head">
        <div class="orch-drawer__title-wrap">
          <span class="orch-drawer__eyebrow">{{ eyebrowText }}</span>
          <div class="orch-drawer__title-row">
            <h4 class="orch-drawer__title" :class="{ mono: mode === 'field' }">{{ titleText }}</h4>
            <span v-if="subtitleTag" class="orch-drawer__id mono">{{ subtitleTag }}</span>
          </div>
        </div>
        <button type="button" class="mk-btn mk-btn--sm" title="关闭检视" @click="emit('close')">✕</button>
      </header>

      <div class="orch-drawer__body">
        <!-- 模式 1：阶段检视 -->
        <template v-if="mode === 'stage' && stage">
          <p class="orch-drawer__sub">{{ stage.name }} · {{ stage.skills.length }} 个编排 Skill</p>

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

          <section v-if="stageFlow?.families.length" class="orch-drawer__sec">
            <h5 class="orch-drawer__sec-title">产出数据族</h5>
            <div class="orch-drawer__chips">
              <button
                v-for="fam in stageFlow.families"
                :key="fam.name"
                type="button"
                class="orch-drawer-chip"
                :style="{ '--hz': fam.hue }"
                :title="fam.name"
                @click="emit('open-journey', stage.id, fam.name)"
              >
                <i class="orch-drawer-chip__dot" :style="{ background: fam.hue }"></i>
                <span>{{ familyZh(fam.name) }}</span>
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
                  <span class="mono">{{ chip.fieldId }}</span>
                  <span v-if="chip.internal" class="orch-gate-status orch-gate-status--idle">内部</span>
                </div>
                <span v-if="chip.description" class="orch-drawer__item-sub">{{ chip.description }}</span>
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
          <p v-if="blastRadius.description" class="orch-drawer__sub">{{ blastRadius.description }}</p>

          <section class="orch-drawer__sec">
            <h5 class="orch-drawer__sec-title">写入方（Producers）</h5>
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

          <section v-if="activeRouting" class="orch-drawer__sec">
            <h5 class="orch-drawer__sec-title">低代码路由编排</h5>
            <p v-if="activeRouting.locked || !stageWritable" class="orch-edit-lock">
              {{ activeRouting.locked ? '该字段为平台锁定项，仅支持只读检视' : '当前编排文件为只读状态' }}
            </p>
            <div v-else class="orch-edit-form">
              <label class="mk-field">
                <span class="mk-field__label">渲染策略</span>
                <select v-model="editForm.render" class="mk-field__input">
                  <option value="visible">对学习者/提示词可见</option>
                  <option value="hidden">仅后台流转（隐藏）</option>
                </select>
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
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { adminFieldRoutingsApi } from '@/api/adminApi'
import { groupChips, type StageFlow } from './dataFlow'
import type { FieldBlastRadius, OrphanKind } from './orchestratorSearch'
import { toast } from '@/utils/toast'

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
  kind: 'code-gate' | 'decision-gate'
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
  packet?: { fromId: string; toId: string; family: string } | null
  blastRadius?: FieldBlastRadius | null
  gateOverview?: GateTelemetryOverview | null
  lineageEntries?: FieldLineageEntry[]
  activeRouting?: EditableRouting | null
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

const STAGE_ZH: Record<string, string> = {
  goal: '01 目标澄清',
  path: '02 路径规划',
  teaching: '03 课堂教学',
  profile: '学情与记忆底座',
  simulation: '仿真与评测',
}
function stageZh(id: string): string {
  return STAGE_ZH[id] || id
}

const EDGE_ZH: Record<string, string> = {
  'goal-path': '确认的学习方案',
  'path-teaching': '阶段与单课任务',
}

const FAMILY_ZH: Record<string, string> = {
  understanding: '目标理解',
  confirmedProposal: '确认方案',
  structuredData: '结构化档案',
  milestones: '学习里程碑',
  path: '路径主干',
  subtasks: '微课任务',
  knowledge: '知识点状态',
  analysis: '课堂诊断',
  pedagogy: '教学策略',
  control: '课堂控制',
  summary: '课后总结',
  evaluation: '学习评测',
  profile: '学情画像',
  learner: '学习者模型',
  adaptive: '自适应引导',
  persona: '学习者画像',
  scenario: '评测场景',
}
function familyZh(name: string): string {
  return FAMILY_ZH[name] || name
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
    return EDGE_ZH[`${props.packet.fromId}-${props.packet.toId}`] || familyZh(props.packet.family)
  }
  if (props.mode === 'field') return props.blastRadius?.fieldId || ''
  return ''
})

const subtitleTag = computed(() => {
  if (props.mode === 'stage') return props.stage?.agentId || ''
  return ''
})

const selectedPacketFamily = ref('all')

/** 页签行方向键切换：roving tabindex 的落点，Home/End 跳到首/尾。 */
function onPacketTabKeydown(e: KeyboardEvent) {
  const options = ['all', ...packetGroups.value.map((g) => g.family)]
  const cur = Math.max(0, options.indexOf(selectedPacketFamily.value))
  const delta = e.key === 'ArrowRight' ? 1
    : e.key === 'ArrowLeft' ? -1
      : e.key === 'Home' ? -cur
        : e.key === 'End' ? options.length - 1 - cur
          : 0
  if (!delta) return
  e.preventDefault()
  const next = (cur + delta + options.length) % options.length
  selectedPacketFamily.value = options[next]
  void nextTick(() => {
    const tabs = (e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]')
    tabs[next]?.focus()
  })
}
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

const stageGates = computed(() => {
  if (!props.stage || !props.gateOverview?.gates) return []
  return props.gateOverview.gates.filter((g) => g.stage === props.stage?.id)
})
/* 代码硬闸已随三层清单上提到阶段页顶部（StageMechanismCards）：抽屉里只留决策门的运行读数
   （调用 / 回退 / 均值），那是页顶卡片放不下的部分。 */
const decisionGates = computed(() => stageGates.value.filter((g) => g.kind === 'decision-gate'))

const packetFields = computed(() => {
  if (!props.packet || !props.stageFlow) return []
  if (selectedPacketFamily.value === 'all') return props.stageFlow.exit
  const group = packetGroups.value.find((g) => g.family === selectedPacketFamily.value)
  return group?.chips || []
})

function onDrawerKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.mode) emit('close')
}
onMounted(() => window.addEventListener('keydown', onDrawerKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onDrawerKeydown))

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
.orch-drawer-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--mk-z-drawer, 240);
  display: flex;
  justify-content: flex-end;
  background: color-mix(in srgb, var(--mk-bg) 42%, transparent);
}
.orch-drawer {
  width: 420px;
  max-width: 92vw;
  height: 100%;
  border-left: 1px solid var(--mk-line);
  background: var(--mk-surface);
  box-shadow: var(--mk-shadow-drawer);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.orch-drawer__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--mk-line);
}
.orch-drawer__title-wrap { min-width: 0; }
.orch-drawer__eyebrow { display: block; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.orch-drawer__title-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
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
  gap: 14px;
  align-content: start;
}
.orch-drawer__tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.orch-drawer__tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border: 1px solid var(--mk-line);
  border-radius: 999px;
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
  gap: 6px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: var(--mk-radius-md);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface-2);
  font-size: var(--mk-fs-micro);
}
.orch-chain__step {
  font-weight: 600;
  color: var(--mk-ink);
  font-variant-numeric: tabular-nums;
}
.orch-chain__arrow { color: var(--mk-faint); }
.orch-drawer__sub { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.5; }
.orch-drawer__sec { display: grid; gap: 8px; }
.orch-drawer__sec-title { margin: 0; font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted); }
/* 三层清单上提到页顶后，抽屉只剩一行徽章用法（字段影响面里的数据族名）。
   layer-group / layer-badge 那组容器与三色变体随之删除——留着就是死样式。 */
.orch-layer-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  border-radius: 999px;
  border: 1px solid var(--mk-line);
}
.orch-drawer__list { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.orch-drawer__item {
  display: grid;
  gap: 2px;
  padding: 6px 8px;
  border-radius: var(--mk-radius-sm);
  background: color-mix(in srgb, var(--mk-line) 28%, transparent);
  font-size: var(--mk-fs-micro);
}
.orch-drawer__item--clickable { cursor: pointer; }
.orch-drawer__item--clickable:hover { outline: 1px solid var(--mk-blue); }
.orch-drawer__item-sub { color: var(--mk-muted); line-height: 1.4; }
.orch-drawer__telemetry { color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.orch-drawer__empty { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.orch-drawer__gate-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.orch-gate-status {
  font-size: var(--mk-fs-micro);
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--mk-line);
  white-space: nowrap;
}
.orch-gate-status--active { color: var(--mk-green); border-color: color-mix(in srgb, var(--mk-green) 45%, var(--mk-line)); }
.orch-gate-status--idle { color: var(--mk-muted); }
.orch-gate-status--not-configured { color: var(--mk-amber); border-color: color-mix(in srgb, var(--mk-amber) 45%, var(--mk-line)); }
.orch-gate-status--disabled { color: var(--mk-red); border-color: color-mix(in srgb, var(--mk-red) 45%, var(--mk-line)); }
.orch-drawer__chips,
.orch-drawer__badges { display: flex; flex-wrap: wrap; gap: 6px; }
.orch-drawer-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid color-mix(in srgb, var(--hz) 35%, var(--mk-line));
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface);
  font: inherit;
  font-size: var(--mk-fs-micro);
  cursor: pointer;
}
.orch-drawer-chip__dot { width: 6px; height: 6px; border-radius: 50%; }
.orch-drawer__foot {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 16px;
  border-top: 1px solid var(--mk-line);
  background: var(--mk-surface);
}
.orch-edit-lock {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
}
.orch-edit-form { display: grid; gap: 10px; }
.orch-edit-targets { display: flex; flex-wrap: wrap; gap: 6px 12px; padding-top: 2px; }
.orch-edit-flags { display: flex; flex-wrap: wrap; gap: 14px; }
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
