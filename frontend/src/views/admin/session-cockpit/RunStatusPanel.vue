<template>
  <!-- 运行状态内芯（审核 #73 去重）：自动驾驶结果 + 阶段进度 + 难度/模型/就绪 foot。
       此前同一份 ~40 行标记在「Learn 阶段卡」与「折叠运维面板」各写一遍，仅外层壳不同。
       行为契约：阶段行恒渲染（两个宿主的外层条件都已排除 real 模式，原第二处的
       v-if="!isRealMode" 是恒真冗余）；难度/模型两个 select 仅非黑盒模式渲染
       （宿主传入 isBlackbox 即可，real 模式在两个宿主外层都已被排除）。 -->
  <div class="cp-run">
    <!-- 自动驾驶结果 -->
    <div v-if="autopilotResultText && !autopilotRunning" class="cp-run__autopilot-result" :class="{
      'cp-run__autopilot-result--ok': autopilotStatus === 'completed',
      'cp-run__autopilot-result--bad': autopilotStatus === 'failed' || autopilotStatus === 'incomplete',
      'cp-run__autopilot-result--muted': autopilotStatus === 'stopped'
    }">{{ autopilotResultText }}</div>

    <!-- 驱动器行（2026-10-19 运营走查）：排队位置与心跳年龄。运行中此前只有下面四行阶段点阵，
         没有任何「还在动」的证据 —— 运营分不出「在跑」与「在跑但卡住」，也不知道队列排第几位。
         复用状态行的外观（同一张卡里的同类信息不该长两样），warn 档是新增的语义色。 -->
    <div v-if="driver" class="cp-run__autopilot-result" :class="`cp-run__autopilot-result--${driver.tone}`" :title="driver.title">{{ driver.text }}</div>

    <!-- 阶段进度指示 -->
    <div class="cp-run__stages">
      <div class="cp-run__stage-row" v-for="st in stageFlow" :key="st">
        <span class="cp-run__stage-dot" :class="`cp-run__stage-dot--${stageDone(st) ? 'done' : stageActive(st) ? 'active' : 'pending'}`"></span>
        <span class="cp-run__stage-label">{{ stageLabel(st) }}</span>
        <span class="cp-run__stage-status">{{ stageMiniStatus(st) }}</span>
      </div>
    </div>

    <!-- 对抗度（frictionBudget）：与会话发起抽屉同词，全站统一「对抗度」 -->
    <div class="cp-run__foot">
      <label v-if="!isBlackbox" class="cp-run__budget">
        对抗度
        <MkSelect
          v-model="frictionValue"
          :options="FRICTION_OPTIONS"
          :disabled="frictionSaving"
          aria-label="对抗度"
          @change="emit('saveFriction')"
        />
      </label>
      <label v-if="!isBlackbox" class="cp-run__budget">
        模型
        <MkSelect
          v-model="simModelValue"
          :options="modelOptions"
          :disabled="simModelSaving"
          aria-label="模型"
          @change="emit('saveModel')"
        />
        <span class="cp-run__budget-hint" title="模型在会话启动时已确定，中途修改不生效，需重跑或新建会话">重跑生效</span>
      </label>
      <span v-if="showPathReadiness" class="cp-run__readiness" :class="`cp-run__readiness--${pathReadinessTone}`">{{ pathReadinessText }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { stageFlow, type StageKey } from '../cockpitStages'
import type { AutopilotDriverLine } from '../cockpitAutopilot'
import MkSelect from '@/components/mk/MkSelect.vue'
import type { SelectValue } from '@/components/mk/useListbox'

const props = defineProps<{
  autopilotResultText: string
  autopilotRunning: boolean
  /** 可为 undefined（会话尚未拉到自动驾驶状态）；undefined 时三个 tone 类全不命中，与原内联写法一致 */
  autopilotStatus?: string
  /** 驱动器行：排队位置 / 心跳年龄；null = 当前无可说的（idle 或终态已在结果行说过） */
  driver?: AutopilotDriverLine | null
  stageDone: (st: StageKey) => boolean
  stageActive: (st: StageKey) => boolean
  stageMiniStatus: (st: StageKey) => string
  stageLabel: (st: StageKey) => string
  isBlackbox: boolean
  showPathReadiness: boolean
  pathReadinessTone: string
  pathReadinessText: string
  availableModels: string[]
  frictionBudget: 'none' | 'low' | 'normal' | 'high' | 'stress_test'
  frictionSaving: boolean
  simModel: string
  simModelSaving: boolean
}>()

const emit = defineEmits<{
  (e: 'saveFriction'): void
  (e: 'saveModel'): void
  (e: 'update:frictionBudget', v: 'none' | 'low' | 'normal' | 'high' | 'stress_test'): void
  (e: 'update:simModel', v: string): void
}>()

/* v-model 双向（显式 computed 而非 defineModel：emit 类型收窄成非 undefined，宿主 ref<string> 直接可接）。
   MkSelect 的泛型值是 SelectValue，setter 在这里一次性收回本组件的窄联合。 */
const FRICTION_OPTIONS = [
  { value: 'none', label: '无' },
  { value: 'low', label: '低' },
  { value: 'normal', label: '正常' },
  { value: 'high', label: '高' },
  { value: 'stress_test', label: '压力测试' },
]
const modelOptions = computed(() => [
  { value: '', label: '默认（系统分配）' },
  ...props.availableModels.map((m) => ({ value: m, label: m })),
])

const frictionValue = computed<SelectValue>({
  get: () => props.frictionBudget,
  set: (v) => emit('update:frictionBudget', v as typeof props.frictionBudget),
})
const simModelValue = computed<SelectValue>({
  get: () => props.simModel,
  set: (v) => emit('update:simModel', v as string),
})
</script>

<style scoped>
/* ----- Run in sidebar（自 SessionCockpit.vue 随 #73 抽取随迁，两宿主共用） ----- */
.cp-run { display: grid; gap: 10px; }
.cp-run__autopilot-result { font-size: var(--mk-fs-micro); font-weight: 700; padding: 6px 10px; border-radius: var(--wf-radius-sm); background: var(--mk-surface-2); }
.cp-run__autopilot-result--ok { color: var(--mk-green, var(--mk-green-fill)); }
.cp-run__autopilot-result--warn { color: var(--mk-amber, var(--mk-amber-fill)); }
.cp-run__autopilot-result--bad { color: var(--mk-red, var(--mk-red-strong)); }
.cp-run__autopilot-result--muted { color: var(--mk-muted); }

/* 阶段进度指示 */
.cp-run__stages {
  display: grid;
  gap: var(--wf-space-1);
  padding: 8px 10px;
  background: var(--mk-surface-2);
  border-radius: var(--wf-radius-sm);
}
.cp-run__stage-row {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  font-size: var(--mk-fs-micro);
}
.cp-run__stage-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}
.cp-run__stage-dot--done { background: var(--mk-green); }
.cp-run__stage-dot--active { background: var(--mk-blue); }
.cp-run__stage-dot--pending { background: var(--mk-line); }
.cp-run__stage-label {
  font-weight: 700;
  color: var(--mk-ink);
  width: 40px;
  flex-shrink: 0;
}
.cp-run__stage-status {
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  font-variant-numeric: tabular-nums;
}

.cp-run__foot {
  display: grid;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--mk-line);
}
.cp-run__budget { display: flex; align-items: center; gap: 6px; font-weight: 700; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cp-run__budget-hint { font-weight: 400; font-size: var(--mk-fs-micro); color: var(--mk-faint); cursor: help; }
.cp-run__budget select { min-width: 90px; font-size: var(--mk-fs-micro); }
.cp-run__readiness { font-size: var(--mk-fs-micro); font-weight: 700; }
.cp-run__readiness--ok { color: var(--mk-green, var(--mk-green-fill)); }
.cp-run__readiness--pending { color: var(--mk-amber, var(--mk-amber-fill)); }
.cp-run__readiness--bad { color: var(--mk-red, var(--mk-red-strong)); }

/* 暗色档（自 SessionCockpit.vue 随迁）：内芯两块底色比卡面（#202124）再暗一档 */
html[data-theme='dark'] .cp-run__autopilot-result { background: #19191a; }
html[data-theme='dark'] .cp-run__stages { background: #19191a; }
</style>
