<template>
  <section class="mk-card mch-card" id="hc-model-chain" aria-label="模型与路由全链路自检">
    <div class="mk-card__head mch-head">
      <div class="mch-head__main">
        <h3 class="mk-card__title">模型与路由全链路自检</h3>
        <span class="mch-head__sub">{{ subtitleText }}</span>
      </div>
      <div class="mch-head__acts">
        <RouterLink to="/admin/settings?tab=api" class="mk-link">模型配置</RouterLink>
        <button
          type="button"
          class="mk-btn mk-btn--sm"
          :disabled="running"
          @click="runCheck"
        >{{ running ? '检测中…' : (report ? '重新检测' : '开始自检') }}</button>
      </div>
    </div>

    <div v-if="error" class="mk-alert mk-alert--row mch-alert" role="alert">
      <span class="mk-alert__msg">{{ error }}</span>
      <button type="button" class="mk-alert__btn" @click="error = ''">知道了</button>
    </div>

    <div v-if="!report && !running && !error" class="mch-idle">
      点击「开始自检」按当前路由解析全部启用 Skill，去重实测上游模型连通性，不消耗常规对话额度。
    </div>

    <div v-else-if="running && !report" class="mch-idle">
      正在解析全部 Skill 路由并实测上游模型…
    </div>

    <template v-else-if="report">
      <div class="mch-summary">
        <span
          class="hc-check__dot"
          :class="report.summary.failedSkills === 0 ? 'hc-check__dot--ok' : 'hc-check__dot--error'"
        ></span>
        <strong class="mch-summary__text">
          <template v-if="report.summary.failedSkills === 0">
            全部 {{ report.summary.totalSkills }} 个 Skill 路由通过
          </template>
          <template v-else>
            异常 {{ report.summary.failedSkills }} / {{ report.summary.totalSkills }} 个 Skill（共 {{ report.summary.uniqueTargets }} 个上游模型）
          </template>
        </strong>
      </div>

      <div class="mch-groups">
        <details
          v-for="t in sortedTargets"
          :key="t.targetKey"
          class="mch-group"
          :open="!t.ok"
        >
          <summary class="mch-group__summary">
            <span
              class="hc-check__dot"
              :class="t.ok ? 'hc-check__dot--ok' : 'hc-check__dot--error'"
            ></span>
            <span class="mono mch-group__model">{{ t.model }}</span>
            <span class="mch-group__sep" aria-hidden="true">·</span>
            <span class="mch-group__count">覆盖 <b>{{ t.skillCount }}</b> 个 Skill</span>
            <span class="mch-group__right">
              <span class="mch-group__host mono" :title="t.endpoint">{{ hostOf(t.endpoint) }}</span>
              <span
                class="mch-group__metric"
                :class="t.ok ? 'mch-group__metric--ok' : 'mch-group__metric--error'"
              >
                {{ t.ok ? `${t.latencyMs}ms` : (t.errorCode || '失败') }}
              </span>
            </span>
          </summary>
          <div class="mch-group__body">
            <p v-if="!t.ok && t.errorMessage" class="mch-group__error">
              {{ t.errorMessage }}
            </p>
            <div class="mch-chips">
              <RouterLink
                v-for="s in skillsOfTarget(t)"
                :key="s.skillId"
                :to="{ path: '/admin/skills', query: s.model ? { model: s.model } : undefined }"
                class="mch-chip mono"
                :class="{ 'mch-chip--error': !s.ok }"
              >{{ s.skillId }}</RouterLink>
            </div>
          </div>
        </details>

        <details v-if="configErrorSkills.length" class="mch-group" open>
          <summary class="mch-group__summary">
            <span class="hc-check__dot hc-check__dot--error"></span>
            <span class="mch-group__model">路由配置缺失</span>
            <span class="mch-group__sep" aria-hidden="true">·</span>
            <span class="mch-group__count"><b>{{ configErrorSkills.length }}</b> 个 Skill</span>
            <span class="mch-group__right">
              <span class="mch-group__metric mch-group__metric--error">ROUTE_CONFIG_ERROR</span>
            </span>
          </summary>
          <div class="mch-group__body">
            <div
              v-for="s in configErrorSkills"
              :key="s.skillId"
              class="mch-cfg-row"
            >
              <span class="mono mch-cfg-row__skill">{{ s.skillId }}</span>
              <span class="mch-group__error">{{ s.errorMessage || '缺少必要路由配置' }}</span>
            </div>
          </div>
        </details>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import {
  adminApiConfigApi,
  type ModelPreflightReport,
  type ModelPreflightSkillResult,
  type ModelPreflightTargetResult,
} from '@/api/adminApi'

const running = ref(false)
const error = ref('')
const report = ref<ModelPreflightReport | null>(null)

const subtitleText = computed(() => {
  if (!report.value) return '按当前路由解析全部启用 Skill，去重实测上游模型连通性'
  const t = new Date(report.value.checkedAt)
  const hhmmss = Number.isNaN(t.getTime())
    ? ''
    : t.toLocaleTimeString('zh-CN', { hour12: false })
  return `${hhmmss ? `上次检测 ${hhmmss} · ` : ''}耗时 ${report.value.summary.totalDurationMs}ms · 实测 ${report.value.summary.uniqueTargets} 个上游模型`
})

const sortedTargets = computed(() => {
  if (!report.value) return []
  return [...report.value.targets].sort((a, b) => Number(a.ok) - Number(b.ok) || b.skillCount - a.skillCount)
})

const configErrorSkills = computed(() => {
  if (!report.value) return []
  return report.value.skills.filter((s) => s.status === 'config_error')
})

function skillsOfTarget(target: ModelPreflightTargetResult): ModelPreflightSkillResult[] {
  if (!report.value) return []
  return report.value.skills.filter(
    (s) => s.status !== 'config_error' && s.endpoint === target.endpoint && s.model === target.model,
  )
}

function hostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).host
  } catch {
    return rawUrl
  }
}

async function runCheck(): Promise<void> {
  if (running.value) return
  running.value = true
  error.value = ''
  try {
    const res = await adminApiConfigApi.runModelRegistryPreflight()
    report.value = res?.data ?? null
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '')
    error.value = `模型与路由自检未能完成${msg ? `：${msg}` : '，请稍后重试'}`
  } finally {
    running.value = false
  }
}
</script>

<style scoped>
.mch-head {
  gap: var(--wf-space-3);
  flex-wrap: wrap;
}
.mch-head__main {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}
.mch-head__sub {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.mch-head__acts {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}
.mch-alert {
  margin: 0 16px 12px;
}
.mch-idle {
  padding: 12px 16px 14px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
.mch-summary {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 10px 16px;
  border-top: 1px solid var(--mk-line);
  font-size: var(--mk-fs-body);
}
.mch-summary__text {
  font-weight: 700;
  color: var(--mk-ink);
}
.mch-groups {
  border-top: 1px solid var(--mk-line);
}
.mch-group {
  border-top: 1px solid var(--mk-line);
}
.mch-group:first-child {
  border-top: 0;
}
.mch-group__summary {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 10px 16px;
  cursor: pointer;
  list-style: none;
}
.mch-group__summary::-webkit-details-marker {
  display: none;
}
.mch-group__summary::before {
  content: "▸";
  flex: none;
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  transition: transform 0.14s ease;
}
.mch-group[open] > .mch-group__summary::before {
  transform: rotate(90deg);
}
.mch-group__model {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-ink);
}
.mch-group__sep {
  color: var(--mk-faint);
}
.mch-group__count {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
.mch-group__count b {
  color: var(--mk-ink);
  font-variant-numeric: tabular-nums;
}
.mch-group__right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: var(--mk-fs-micro);
}
.mch-group__host {
  color: var(--mk-faint);
}
.mch-group__metric {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.mch-group__metric--ok {
  color: var(--mk-green);
}
.mch-group__metric--error {
  color: var(--mk-red);
}
.mch-group__body {
  padding: 0 16px 12px 44px;
  display: grid;
  gap: 8px;
}
.mch-group__error {
  margin: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-red);
  word-break: break-word;
}
.mch-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.mch-chip {
  font-size: var(--mk-fs-micro);
  padding: 2px 7px;
  border-radius: var(--wf-radius-xs);
  border: 1px solid var(--mk-line);
  color: var(--mk-muted);
  text-decoration: none;
}
.mch-chip:hover {
  color: var(--mk-ink);
  border-color: var(--mk-faint);
}
.mch-chip--error {
  color: var(--mk-red);
  border-color: color-mix(in srgb, var(--mk-red) 35%, transparent);
}
.mch-cfg-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  font-size: var(--mk-fs-micro);
}
.mch-cfg-row__skill {
  font-weight: 700;
  color: var(--mk-ink);
}
.hc-check__dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}
.hc-check__dot--ok {
  background: var(--mk-green);
}
.hc-check__dot--error {
  background: var(--mk-red);
}
@media (max-width: 720px) {
  .mch-group__host {
    display: none;
  }
  .mch-group__body {
    padding-left: 16px;
  }
}
</style>
