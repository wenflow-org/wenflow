<template>
  <aside
    id="exec-detail-drawer"
    class="exec-drawer"
  >
    <div
      ref="panelEl"
      class="exec-drawer__panel"
      tabindex="-1"
      role="region"
      :aria-label="`执行详情：${log.agent}`"
    >
      <header class="exec-drawer__head">
        <div class="exec-drawer__heading">
          <div class="exec-drawer__eyebrow">
            <span class="exec-status" :class="`exec-status--${log.status}`">{{ statusLabel }}</span>
            <span class="exec-drawer__kind">{{ kindLabel }}</span>
            <span v-if="log.sourceEntry === 'system-canary'" class="exec-drawer__test">测试</span>
          </div>
          <h3 class="exec-drawer__title" :title="log.title || log.agent">{{ log.title || log.agent }}</h3>
          <p class="exec-drawer__sub">
            <span>{{ fmtFull(log.ts) }}</span>
            <span aria-hidden="true">·</span>
            <span class="mono">{{ log.agent }}</span>
            <span aria-hidden="true">·</span>
            <span>{{ fmtMs(log.durationMs) }}</span>
          </p>
        </div>
        <button type="button" class="exec-drawer__close" aria-label="关闭执行详情" @click="emit('close')">✕</button>
      </header>

      <!-- 定位信息：一条链路 / 一个会话 / 模型与错误码，先给「这是哪次调用」，再进页签读详情 -->
      <div class="exec-drawer__facts">
        <div v-if="log.traceId">
          <span>Trace</span>
          <strong class="mono">
            <button type="button" class="mk-link" @click="emit('trace', log.traceId)">{{ shortTrace(log.traceId) }}</button>
            <button type="button" class="mk-link exec-drawer__copy" @click="copy(log.traceId, 'trace', 'Trace ID')">{{ copiedKey === 'trace' ? '已复制' : '复制' }}</button>
          </strong>
        </div>
        <div v-if="log.sessionId">
          <span>关联会话</span>
          <strong class="mono">
            <button type="button" class="mk-link" @click="openSession">{{ shortTrace(log.sessionId) }}</button>
            <button type="button" class="mk-link exec-drawer__copy" @click="copy(log.sessionId, 'session', '会话 ID')">{{ copiedKey === 'session' ? '已复制' : '复制' }}</button>
          </strong>
        </div>
        <div v-if="log.model">
          <span>模型</span>
          <strong class="mono" :title="log.model">{{ log.model }}</strong>
        </div>
        <div v-if="tokenText">
          <span>Token</span>
          <strong class="mono">{{ tokenText }}</strong>
        </div>
        <div v-if="log.statusCode">
          <span>HTTP</span>
          <strong class="mono">{{ log.statusCode }}</strong>
        </div>
        <div v-if="log.errorCode">
          <span>错误码</span>
          <strong class="mono">{{ errorCodeLabel(log.errorCode) ?? log.errorCode }}</strong>
        </div>
      </div>

      <div class="exec-drawer__tabs">
        <MkSubTabs v-model="tab" :tabs="tabs" id-base="exec-detail" />
      </div>

      <div class="exec-drawer__body">
        <!-- 1. 输入与输出：只放本次调用的 request / response，错误文本也在这里 -->
        <section
          v-if="tab === 'io'"
          id="exec-detail-panel-io"
          role="tabpanel"
          aria-labelledby="exec-detail-tab-io"
          class="exec-drawer__section"
        >
          <MkLoading v-if="loading" inline text="拉取日志详情中…" />
          <div v-else-if="failed" class="exec-drawer__state">
            <span>详情拉取失败，请稍后重试。</span>
            <button type="button" class="mk-btn mk-btn--ghost mk-btn--sm" @click="emit('retry')">重试拉取</button>
          </div>
          <template v-else-if="detail">
            <PayloadBlock v-if="detail.input" label="输入" :text="detail.input" />
            <PayloadBlock v-if="detail.output" label="输出" :text="detail.output" />
            <div v-if="showErrorStack" class="exec-drawer__error">
              <span>错误堆栈</span>
              <pre class="code-block">{{ errorText }}</pre>
            </div>
            <p v-else-if="showErrorLine" class="exec-drawer__error-line">{{ errorText }}</p>
            <p v-if="!detail.input && !detail.output && !detail.error" class="exec-drawer__empty">无请求内容记录。</p>
          </template>
          <p v-else class="exec-drawer__empty">详情不可用。</p>
        </section>

        <!-- 2. Prompt / 消息：契约版本的请求消息、模型原文、抽取 JSON、归一化结果 -->
        <section
          v-else-if="tab === 'prompt'"
          id="exec-detail-panel-prompt"
          role="tabpanel"
          aria-labelledby="exec-detail-tab-prompt"
          class="exec-drawer__section"
        >
          <template v-if="prompt">
            <div class="exec-drawer__prompt-meta mono">
              <span>版本 v{{ prompt.version || '—' }}</span>
              <span v-if="prompt.drift" class="exec-drawer__drift">{{ TERMS.driftRuntime }}</span>
              <span v-if="prompt.tokens">{{ prompt.tokens }}</span>
              <span v-if="prompt.errorCode">
                {{ errorCodeLabel(prompt.errorCode) ?? `[${prompt.errorCode}]` }} {{ prompt.errorMessage }}
              </span>
            </div>
            <PayloadBlock v-if="prompt.userPayload" label="请求消息" :text="prompt.userPayload" />
            <PayloadBlock v-if="prompt.rawModelOutput" label="模型原文" :text="prompt.rawModelOutput" />
            <PayloadBlock v-if="prompt.extractedJson" label="抽取 JSON" :text="prompt.extractedJson" />
            <PayloadBlock v-if="prompt.normalizedOutput" label="归一化结果" :text="prompt.normalizedOutput" />
            <p v-if="!hasPromptPayload" class="exec-drawer__empty">这条调用没有记录 Prompt 内容。</p>
          </template>
          <p v-else class="exec-drawer__empty">这条调用没有关联 Prompt 记录。</p>
        </section>

        <!-- 3. 调用时间线：逐次 provider 尝试、重试与网关合并耗时 -->
        <section
          v-else
          id="exec-detail-panel-timeline"
          role="tabpanel"
          aria-labelledby="exec-detail-tab-timeline"
          class="exec-drawer__section"
        >
          <MkLoading v-if="loading" inline text="拉取调用时间线…" />
          <div v-else-if="failed" class="exec-drawer__state">
            <span>调用时间线拉取失败。</span>
            <button type="button" class="mk-btn mk-btn--ghost mk-btn--sm" @click="emit('retry')">重试拉取</button>
          </div>
          <template v-else-if="detail?.attempts.length">
            <div
              v-for="(a, i) in detail.attempts"
              :key="i"
              class="exec-attempt"
              :class="{ 'exec-attempt--fail': !a.success, 'exec-attempt--retry': a.willRetry }"
            >
              <div class="exec-attempt__head">
                <span class="exec-attempt__no">第 {{ a.promptAttemptNo }} 次调用 · 第 {{ a.transportAttemptNo }} 次发送</span>
                <span class="mk-badge" :class="a.success ? 'mk-badge--ok' : 'mk-badge--bad'">{{ a.success ? '成功' : '失败' }}</span>
                <span v-if="a.willRetry" class="exec-attempt__retry">将在 {{ a.backoffMs ?? '—' }}ms 后自动重试</span>
                <span class="exec-attempt__dur mono">{{ fmtMs(a.durationMs) }}</span>
              </div>
              <div class="exec-attempt__meta mono">
                <span :title="a.provider || ''">供应商 {{ a.provider || '未知' }}</span>
                <span :title="a.model || ''">模型 {{ a.model || '未知' }}</span>
                <span v-if="a.statusCode">HTTP {{ a.statusCode }}</span>
                <span v-if="a.promptTokens != null">输入 {{ a.promptTokens }} / 输出 {{ a.completionTokens ?? 0 }}</span>
                <span v-if="a.reasoningTokens != null" title="上游返回的思考 token（不计入可见输出）">思考 {{ a.reasoningTokens }} token</span>
                <span v-if="a.ttftMs != null" title="TTFT（首字节）">TTFT {{ a.ttftMs }}ms</span>
                <span v-if="a.promptCacheHitTokens" class="exec-attempt__cache" title="DeepSeek 自动前缀缓存命中">缓存 {{ a.promptCacheHitTokens }} token</span>
                <span v-if="a.routeSource" :title="a.routeSource">路由 {{ routeSourceLabel(a.routeSource) ?? a.routeSource }}</span>
                <span v-if="a.endpointHost" title="请求发往的上游域名">{{ a.endpointHost }}</span>
              </div>
              <p v-if="a.errorMessage" class="exec-attempt__err">{{ a.errorCode ? `${errorCodeLabel(a.errorCode) ?? a.errorCode} · ` : '' }}{{ a.errorMessage }}</p>
            </div>
          </template>
          <div v-if="log.gatewayDurMs" class="exec-drawer__gateway">
            <span>网关合并</span>
            <p>同链路网关调用耗时 {{ fmtMs(log.gatewayDurMs) }}</p>
          </div>
          <p v-if="!detail?.attempts.length && !log.gatewayDurMs" class="exec-drawer__empty">无重试时间线记录。</p>
        </section>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
/**
 * 执行日志右侧详情抽屉（2026-11-29 走查）：
 * - 行内展开会把十几行日志顶出视野；改成无遮罩右侧栏，列表位置不动；
 * - 三个页签把「输入输出 / Prompt / 调用时间线」拆开，一屏只读一件事；
 * - 负载统一走 PayloadBlock（自动解包 __slim，head 正常换行）。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkSubTabs from '@/components/mk/MkSubTabs.vue'
import type { TraceSpan } from './store'
import type { LogDetail, PromptMetaRow } from './live'
import { errorCodeLabel, routeSourceLabel, shortTrace, TERMS } from './terms'
import { copyText } from './clipboard'
import { toast } from '@/utils/toast'
import PayloadBlock from './PayloadBlock.vue'

const props = defineProps<{
  log: TraceSpan
  detail?: LogDetail | null
  prompt?: PromptMetaRow | null
  loading?: boolean
  failed?: boolean
}>()

const emit = defineEmits<{
  close: []
  retry: []
  trace: [traceId: string]
  session: [sessionId: string]
}>()

const tab = ref<string>('io')
const copiedKey = ref('')
const panelEl = ref<HTMLElement | null>(null)
let copyTimer: ReturnType<typeof setTimeout> | null = null
let previousFocus: HTMLElement | null = null

onMounted(() => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  panelEl.value?.focus({ preventScroll: true })
})

const statusLabel = computed(() => {
  if (props.log.status === 'err') return '失败'
  if (props.log.status === 'warn') return '超时'
  return '成功'
})
const kindLabel = computed(() => {
  if (props.log.kind === 'flow') return '流程'
  if (props.log.execLayer === 'skill') return 'Skill'
  if (props.log.execLayer === 'api-gateway') return '网关'
  return '调用'
})
const tokenText = computed(() => {
  if (props.log.promptTokens != null || props.log.completionTokens != null) {
    return `输入 ${props.log.promptTokens ?? 0} · 输出 ${props.log.completionTokens ?? 0}`
  }
  return props.prompt?.tokens || ''
})
const hasPromptPayload = computed(() => Boolean(
  props.prompt?.userPayload
  || props.prompt?.rawModelOutput
  || props.prompt?.extractedJson
  || props.prompt?.normalizedOutput
))
/* 错误去重（2026-12-01 走查）：单行报错通常已在抽屉标题里原样出现，再铺一块黑底
   预格式区只是重复。只有完整堆栈（多行）才用代码块；与标题不同且无堆栈时给一行纯文本。 */
const errorText = computed(() => String(props.detail?.error || '').trim())
const errorInTitle = computed(() => {
  const title = String(props.log.title || '').trim()
  if (!title || !errorText.value) return false
  return title.includes(errorText.value) || errorText.value.includes(title)
})
const showErrorStack = computed(() => !!errorText.value && errorText.value.includes('\n'))
const showErrorLine = computed(() => !!errorText.value && !showErrorStack.value && !errorInTitle.value)
const tabs = computed(() => [
  { key: 'io', label: '输入与输出' },
  { key: 'prompt', label: 'Prompt / 消息' },
  { key: 'timeline', label: '调用时间线', count: props.detail?.attempts.length || undefined }
])

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`
}
function fmtFull(ts?: number): string {
  if (!ts) return '—'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function openSession() {
  if (props.log.sessionId) emit('session', props.log.sessionId)
}

async function copy(value: string | null | undefined, key: string, label: string) {
  const ok = await copyText(String(value ?? ''))
  if (!ok) {
    toast.error(`复制失败，请手动复制：${label}`)
    return
  }
  copiedKey.value = key
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copiedKey.value = '' }, 1600)
}

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
  if (previousFocus && document.contains(previousFocus)) {
    previousFocus.focus({ preventScroll: true })
  }
  previousFocus = null
})
</script>

<style scoped>
/* 无遮罩右侧栏：容器只负责定位，pointer-events 放空，左侧列表仍可点/滚 */
.exec-drawer {
  position: fixed;
  inset: 0;
  z-index: var(--mk-z-drawer);
  display: flex;
  justify-content: flex-end;
  padding: 12px;
  pointer-events: none;
}
.exec-drawer__panel {
  pointer-events: auto;
  width: clamp(560px, 54vw, 1040px);
  max-width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  background: var(--mk-surface);
  border-radius: var(--mk-radius-xl);
  box-shadow: var(--mk-shadow-drawer);
  animation: exec-drawer-in var(--mk-dur) var(--mk-ease-out);
}
@keyframes exec-drawer-in {
  from { transform: translateX(28px); opacity: 0; }
  to { transform: none; opacity: 1; }
}
.exec-drawer__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px 12px;
  border-bottom: 1px solid var(--mk-line);
}
.exec-drawer__heading { min-width: 0; display: grid; gap: 4px; }
.exec-drawer__eyebrow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.exec-drawer__kind,
.exec-drawer__test {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-weight: 600;
}
.exec-drawer__test {
  padding: 1px 6px;
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface-3);
}
.exec-drawer__title {
  margin: 0;
  font-size: var(--mk-fs-emphasis);
  font-weight: 700;
  color: var(--mk-ink);
  overflow-wrap: anywhere;
}
.exec-drawer__sub {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.exec-drawer__close {
  flex: none;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--mk-radius-sm);
  background: var(--mk-drawer-close-bg);
  color: var(--mk-muted);
  cursor: pointer;
  font-size: var(--mk-fs-emphasis);
  line-height: 1;
}
.exec-drawer__close:hover { background: var(--mk-drawer-close-hover-bg); color: var(--mk-ink); }

.exec-drawer__facts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 22px;
  padding: 10px 18px;
  border-bottom: 1px solid var(--mk-line);
  background: var(--mk-surface-2);
}
.exec-drawer__facts > div { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.exec-drawer__facts span { font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; }
.exec-drawer__facts strong {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.exec-drawer__copy { font-size: var(--mk-fs-micro); white-space: nowrap; }
.exec-drawer__tabs { padding: 0 18px; }
.exec-drawer__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 18px 22px;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
.exec-drawer__section { display: grid; gap: 12px; align-content: start; }
.exec-drawer__state {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-red);
}
.exec-drawer__empty { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.exec-drawer__error { display: grid; gap: 4px; }
.exec-drawer__error > span {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--mk-red);
}
.exec-drawer__error-line {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--mk-radius-sm);
  background: var(--mk-red-bg);
  color: var(--mk-red);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.exec-drawer__prompt-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.exec-drawer__drift { color: var(--mk-amber); font-weight: 700; }

.exec-attempt {
  display: grid;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--mk-line);
  border-left: 3px solid var(--mk-green);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface);
}
.exec-attempt--fail { border-left-color: var(--mk-red); }
.exec-attempt--retry { border-left-color: var(--mk-amber); }
.exec-attempt__head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.exec-attempt__no { font-family: var(--mk-mono); font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-muted); }
.exec-attempt__retry { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-amber); }
.exec-attempt__cache { font-weight: 700; color: var(--mk-green); }
.exec-attempt__dur { margin-left: auto; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.exec-attempt__meta { display: flex; gap: 10px; flex-wrap: wrap; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.exec-attempt__err { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-red); word-break: break-all; }
.exec-drawer__gateway { display: grid; gap: 4px; }
.exec-drawer__gateway > span { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-faint); }
.exec-drawer__gateway p { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); }

/* 窄屏：50% 分栏会把左列表压到不可用，直接满宽（仍是同一抽屉，不另做一套） */
@media (max-width: 1100px) {
  .exec-drawer { padding: 0; }
  .exec-drawer__panel { width: 100%; border-radius: 0; }
}
@media (max-width: 720px) {
  .exec-drawer__head { padding: 14px 14px 10px; }
  .exec-drawer__facts { padding: 8px 14px; }
  .exec-drawer__tabs { padding: 0 14px; }
  .exec-drawer__body { padding: 12px 14px 18px; }
}
</style>
