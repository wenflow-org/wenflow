<template>
  <aside v-if="mode" class="orch-drawer" aria-label="结构与影响范围检视器">
    <header class="orch-drawer__head">
      <div class="orch-drawer__title-wrap">
        <span class="orch-drawer__eyebrow">{{ eyebrowText }}</span>
        <h4 class="orch-drawer__title mono">{{ titleText }}</h4>
      </div>
      <button type="button" class="mk-btn mk-btn--sm" title="关闭检视" @click="emit('close')">✕</button>
    </header>

    <div class="orch-drawer__body">
      <!-- 模式 1：阶段检视 -->
      <template v-if="mode === 'stage' && stage">
        <!-- 2026-12-05 走查 Request D：三层协同清单已上提到阶段页顶部（StageMechanismCards），
             那里三张结构化卡片平铺、一处讲完。抽屉若再列一遍，同一份清单在读屏里出现两次，
             点开抽屉只为看「产出数据族」却先滚过一屏重复内容。此处只留抽屉独有的部分。 -->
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
              @click="emit('open-journey', stage.id, fam.name)"
            >
              <i class="orch-drawer-chip__dot" :style="{ background: fam.hue }"></i>
              <span class="mono">{{ fam.name }}</span>
              <b>{{ fam.count }}</b>
            </button>
          </div>
        </section>

        <footer class="orch-drawer__actions">
          <button type="button" class="mk-btn mk-btn--primary mk-btn--sm" @click="emit('open-journey', stage.id)">
            进入字段流转 →
          </button>
          <button type="button" class="mk-btn mk-btn--sm" @click="emit('open-routing', stage.id)">
            字段流转表
          </button>
          <button type="button" class="mk-btn mk-btn--sm" @click="emit('open-file', stage.id)">
            编排文件
          </button>
        </footer>
      </template>

      <!-- 模式 2：边数据包检视 -->
      <template v-else-if="mode === 'packet' && packet">
        <p class="orch-drawer__sub">
          <span class="mono">{{ packet.fromId }}</span> → <span class="mono">{{ packet.toId }}</span>
          · 共 {{ packetFields.length }} 个移交字段
        </p>
        <section class="orch-drawer__sec">
          <h5 class="orch-drawer__sec-title">数据族字段明细（查看端到端影响范围）</h5>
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
        <footer class="orch-drawer__actions">
          <button
            type="button"
            class="mk-btn mk-btn--primary mk-btn--sm"
            @click="emit('open-journey', packet.fromId, packet.family)"
          >
            在字段旅程中聚焦 →
          </button>
        </footer>
      </template>

      <!-- 模式 3：全局字段血缘与影响面 -->
      <template v-else-if="mode === 'field' && blastRadius">
        <div class="orch-drawer__badges">
          <span class="orch-layer-badge" :style="{ borderColor: blastRadius.hue }">{{ blastRadius.family }}</span>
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

        <footer class="orch-drawer__actions">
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
            {{ s.stageId }} 旅程 →
          </button>
        </footer>
      </template>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { groupChips, type StageFlow } from './dataFlow'
import type { FieldBlastRadius, OrphanKind } from './orchestratorSearch'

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
}>()

const emit = defineEmits<{
  close: []
  'open-journey': [stageId: string, focusFamily?: string]
  'open-routing': [stageId: string]
  'open-file': [stageId: string]
  'select-field': [fieldId: string]
  'copy-locator': []
}>()

const eyebrowText = computed(() => {
  // 2026-12-05 走查 Request D：阶段模式不再列三层清单（已上提到页顶），改名点明抽屉真正的内容
  if (props.mode === 'stage') return '阶段运行读数与出口'
  if (props.mode === 'packet') return '边数据包明细'
  if (props.mode === 'field') return '跨阶段字段影响范围'
  return ''
})

const titleText = computed(() => {
  if (props.mode === 'stage') return props.stage?.agentId || ''
  if (props.mode === 'packet') return props.packet?.family || ''
  if (props.mode === 'field') return props.blastRadius?.fieldId || ''
  return ''
})

const stageGates = computed(() => {
  if (!props.stage || !props.gateOverview?.gates) return []
  return props.gateOverview.gates.filter((g) => g.stage === props.stage?.id)
})
/* 代码硬闸已随三层清单上提到阶段页顶部（StageMechanismCards）：抽屉里只留决策门的运行读数
   （调用 / 回退 / 均值），那是页顶卡片放不下的部分。 */
const decisionGates = computed(() => stageGates.value.filter((g) => g.kind === 'decision-gate'))

const packetFields = computed(() => {
  if (!props.packet || !props.stageFlow) return []
  const group = groupChips(props.stageFlow.exit).find((g) => g.family === props.packet?.family)
  return group?.chips || []
})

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
</script>

<style scoped>
.orch-drawer {
  width: 360px;
  flex: 0 0 360px;
  border-left: 1px solid var(--mk-line);
  background: var(--mk-surface);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.orch-drawer__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--mk-line);
}
.orch-drawer__title-wrap { min-width: 0; }
.orch-drawer__eyebrow { display: block; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.orch-drawer__title {
  margin: 2px 0 0;
  font-size: var(--mk-fs-body);
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-drawer__body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 12px 14px 16px;
  display: grid;
  gap: 14px;
  align-content: start;
}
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
.orch-drawer__actions { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 4px; }
</style>
