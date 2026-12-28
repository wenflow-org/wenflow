<template>
  <section
    id="tp-section-panel-validation"
    role="tabpanel"
    aria-labelledby="tp-section-tab-validation"
    class="mk-card tp-panel"
    aria-label="验课"
  >
    <div class="mk-card__head">
      <h3 class="mk-card__title">验课</h3>
      <span class="mk-card__head-right">
        <span v-if="validationRun" class="mk-card__meta">
          {{ validationRun.status === 'running'
            ? (pollStopped ? '状态刷新已停止' : '跑批中，稍后自动刷新')
            : validationRun.status === 'completed' ? '已完成' : '失败' }}
          <template v-if="validationRun.finishedAt"> · {{ formatTime(validationRun.finishedAt) }}</template>
        </span>
        <button
          type="button"
          class="mk-btn mk-btn--sm mk-btn--primary"
          :disabled="starting || materialCount === 0 || packStatus === 'archived'"
          :title="packStatus === 'archived' ? '已下线方向不可验课，请先回到草稿' : materialCount === 0 ? '先加资料再验课' : '用贴合本专题的正交虚拟学习者跑一遍目标澄清与路径生成'"
          @click="$emit('start')"
        >{{ starting ? '启动中…' : validationRun?.status === 'running' ? '重新验课' : '一键验课' }}</button>
      </span>
    </div>
    <div class="tp-card__body">
      <p v-if="!validationRun" class="tp-sec__empty">
        用贴合本专题的正交虚拟学习者（新手急用 / 进阶体系 / 边界探针）跑一遍：检验路径质量、跨资料真实引用、KC 图谱完整度与排除边界守恒。
      </p>
      <template v-else>
        <p
          v-if="validationRun.status === 'failed' && validationRun.error"
          class="tp-danger tp-validate-error"
          role="alert"
        >验课未完成：{{ validationRun.error }}</p>
        <MkStatStrip v-if="validationRun.summary" :items="validationStats" />
        <p v-if="validationRun.summary" class="tp-sec__meta tp-validate-tokens">
          Token {{ formatCount(validationRun.summary.totalPromptTokens) }} / {{ formatCount(validationRun.summary.totalCompletionTokens) }}（输入 / 输出）
          <template v-if="typeof validationRun.summary.uniqueReferencedMaterials === 'number'">
            · 跨画像累计真实引用 {{ validationRun.summary.uniqueReferencedMaterials }} 份独立资料
          </template>
        </p>
        <div v-if="validationRun.results.length" class="mk-table-scroll">
          <table class="mk-table mk-table--nowrap">
            <thead>
              <tr>
                <th scope="col">画像</th>
                <th scope="col">类型</th>
                <th scope="col">结果</th>
                <th scope="col">生成的路径</th>
                <th scope="col">引用资料</th>
                <th scope="col">边界命中</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in validationRun.results" :key="item.profileId + (item.scenarioRole || '') + (item.sessionId || '')">
                <td class="mk-cell-main" :title="item.openingPreview || undefined">
                  <div>{{ item.name }}</div>
                  <div v-if="item.openingPreview" class="tp-val-opening">{{ item.openingPreview }}</div>
                </td>
                <td>
                  <span v-if="item.scenarioRole" class="mk-badge" :class="roleBadgeClass(item.scenarioRole)">
                    {{ roleLabel(item.scenarioRole) }}
                  </span>
                  <span v-else class="mk-badge mk-badge--muted">{{ item.goalType }}</span>
                </td>
                <td>
                  <span class="mk-badge" :class="validationBadgeClass(item.status)">{{ validationStatusText(item.status) }}</span>
                  <span
                    v-if="item.kcStatus === 'degraded'"
                    class="mk-badge mk-badge--warn tp-val-kc"
                    title="路径已生成，但知识图谱（KC 映射）降级不完整"
                  >KC 降级</span>
                  <span
                    v-else-if="item.kcStatus === 'ready'"
                    class="mk-badge mk-badge--ok tp-val-kc"
                  >KC 完整</span>
                  <span
                    v-else-if="item.kcStatus === 'missing'"
                    class="mk-badge mk-badge--warn tp-val-kc"
                    title="路径已生成，但知识图谱（KC 映射）缺失"
                  >KC 缺失</span>
                  <span v-if="item.error" class="tp-danger">{{ item.error }}</span>
                </td>
                <td>
                  <template v-if="item.pathTitle">{{ item.pathTitle }}<span class="tp-sec__meta">（{{ item.stageCount }} 段 / {{ item.taskCount }} 任务）</span></template>
                  <span v-else class="mk-na">—</span>
                </td>
                <td>
                  {{ item.referencedMaterials }} / {{ item.injectedMaterials ?? item.materialCount }} 份
                  <span
                    v-if="typeof item.injectedMaterials === 'number' && item.injectedMaterials !== item.materialCount"
                    class="tp-sec__meta"
                  >（池 {{ item.materialCount }} 份）</span>
                </td>
                <td>
                  <span :class="{ 'tp-danger': item.canaryHits.length }">{{ item.canaryHits.length }}</span>
                  <span v-if="item.canaryHits.length" class="tp-sec__meta"> · {{ item.canaryHits.map((hit) => hit.term).join('、') }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else-if="validationRun.status === 'running' && !pollStopped" class="tp-sec__empty">正在跑，通常要几分钟；跑完会自动刷新。</p>
        <div v-else-if="validationRun.status === 'running' && pollStopped" class="tp-poll-stopped" role="alert">
          <p class="tp-danger">连续 {{ maxPollFailures }} 次获取验课状态失败，自动刷新已停止；后台跑批可能仍在继续。</p>
          <button type="button" class="mk-btn mk-btn--sm" @click="$emit('retry-poll')">重试刷新</button>
        </div>
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import MkStatStrip, { type MkStatItem } from '@/components/mk/MkStatStrip.vue'
import type {
  TopicPackValidationPersonaResult,
  TopicPackValidationRun,
  TopicPackValidationScenarioRole,
} from '@wenflow/contracts'

const props = defineProps<{
  validationRun: TopicPackValidationRun | null
  starting: boolean
  pollStopped: boolean
  maxPollFailures: number
  materialCount: number
  packStatus: string
  formatTime: (value: string | null | undefined) => string
}>()

defineEmits<{
  (e: 'start'): void
  (e: 'retry-poll'): void
}>()

function formatCount(value: number | null | undefined): string {
  return typeof value === 'number' ? value.toLocaleString('en-US') : '—'
}

function validationStatusText(status: TopicPackValidationPersonaResult['status']): string {
  if (status === 'path_ready') return '路径就绪'
  if (status === 'goal_not_converged') return '目标未确认'
  if (status === 'path_timeout') return '路径超时'
  if (status === 'failed') return '失败'
  return '排队中'
}

function validationBadgeClass(status: TopicPackValidationPersonaResult['status']): string {
  if (status === 'path_ready') return 'mk-badge--ok'
  if (status === 'failed') return 'mk-badge--bad'
  if (status === 'pending') return 'mk-badge--muted'
  return 'mk-badge--warn'
}

function roleLabel(role: TopicPackValidationScenarioRole): string {
  if (role === 'novice_urgent') return '新手急用'
  if (role === 'experienced_systematic') return '进阶体系'
  return '边界探针'
}

function roleBadgeClass(role: TopicPackValidationScenarioRole): string {
  if (role === 'novice_urgent') return 'mk-badge--info'
  if (role === 'experienced_systematic') return 'mk-badge--ok'
  return 'mk-badge--warn'
}

const validationStats = computed<MkStatItem[]>(() => {
  const s = props.validationRun?.summary
  if (!s) return []
  const items: MkStatItem[] = [
    {
      key: 'ready',
      label: '路径就绪',
      value: `${s.pathReady} / ${s.personaCount}`,
      tone: s.pathReady === s.personaCount ? 'ok' : 'warn',
    },
    {
      key: 'canary',
      label: '边界命中',
      value: s.canaryHits,
      tone: s.canaryHits ? 'bad' : 'ok',
      title: '排除项出现在路径里的次数（已排除否定句），应为 0',
    },
    {
      key: 'refs',
      label: '引用资料',
      value: `${s.personasWithRefs} / ${s.personaCount}`,
      tone: s.personasWithRefs ? 'ok' : 'warn',
      title: '真实引用方向内资料的画像数',
    },
  ]
  if (typeof s.kcDegradedCount === 'number') {
    items.push({
      key: 'kc',
      label: 'KC 图谱',
      value: s.kcDegradedCount === 0 ? '完整' : `${s.kcDegradedCount} 降级`,
      tone: s.kcDegradedCount === 0 ? 'ok' : 'warn',
      title: '路径知识图谱完整度',
    })
  }
  items.push({
    key: 'cost',
    label: '成本',
    value: s.totalUsd === null ? '单价未配置' : `≈ $${s.totalUsd >= 0.01 ? s.totalUsd.toFixed(2) : s.totalUsd.toFixed(4)}`,
    title: s.totalUsd === null ? '模型单价未配置，无法折算' : undefined,
  })
  return items
})
</script>

<style scoped>
.tp-val-opening {
  font-size: 11px;
  font-weight: 400;
  color: var(--mk-muted);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-top: 2px;
}
.tp-val-kc {
  margin-left: 6px;
}
.tp-sec__meta {
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
.tp-danger {
  color: var(--mk-red);
}
.tp-validate-error {
  margin: 0 0 var(--wf-space-3);
  font-size: var(--mk-admin-fs-body, 13px);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
/* 轮询连续失败停表：明确告诉用户在等什么、后台还在跑，并给唯一明确恢复动作 */
.tp-poll-stopped {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wf-space-2) var(--wf-space-3);
  margin-top: var(--wf-space-2);
  padding: 9px 11px;
  border: 1px solid color-mix(in srgb, var(--mk-red) 28%, transparent);
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--mk-red) 5%, transparent);
}
.tp-poll-stopped p {
  margin: 0;
  font-size: var(--mk-admin-fs-body, 13px);
  line-height: 1.5;
}
.tp-validate-tokens {
  margin: var(--wf-space-2) 0 0;
}
</style>
