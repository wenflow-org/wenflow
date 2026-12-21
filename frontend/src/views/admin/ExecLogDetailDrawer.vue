<template>
  <AdminDetailDrawer
    id="exec-detail-drawer"
    :title="log.title || log.agent"
    :aria-label="`执行详情：${log.agent}`"
    close-label="关闭执行详情"
    @close="emit('close')"
  >
    <template #eyebrow>
      <AdminStatusBadge :tone="statusTone" :label="statusLabel" dot />
      <span class="exec-drawer__kind">{{ kindLabel }}</span>
      <span v-if="log.sourceEntry === 'system-canary'" class="exec-drawer__test">测试</span>
    </template>
    <template #subtitle>
      <span>{{ fmtFull(log.ts) }}</span>
      <span aria-hidden="true">·</span>
      <span class="mono">{{ log.agent }}</span>
      <span aria-hidden="true">·</span>
      <span>{{ fmtMs(log.durationMs) }}</span>
    </template>

    <!-- 事实条：先回答「这是哪次调用」，再进页签读详情。
         2026-12-09 抽屉审计：改用共享 .mk-facts--wide（与审计抽屉同一份），
         不再各写一套 repeat(auto-fit, minmax(Npx)) —— 两处 N 已经漂移过（128/120）。
         语义结构保留 dl/dt/dd（事实条本就是定义列表），只借栅格。 -->
    <dl class="mk-facts mk-facts--wide exec-drawer__facts">
      <div>
        <dt>模型</dt>
        <dd class="mono" :title="modelText">{{ modelText }}</dd>
      </div>
      <div>
        <dt>错误码</dt>
        <dd class="mono" :title="errorCodeText">{{ errorCodeText }}</dd>
      </div>
      <div>
        <dt>Trace ID</dt>
        <dd class="mono exec-drawer__id" :title="log.traceId || undefined">
          <button
            v-if="log.traceId"
            type="button"
            class="exec-drawer__idlink"
            :aria-label="`在调用时间线查看 ${shortTrace(log.traceId)} 的同链路 spans`"
            title="切到「调用时间线」查看同 Trace 的全部 span"
            @click="emit('open-trace')"
          >{{ shortTrace(log.traceId) }}</button>
          <span v-else>—</span>
          <button
            v-if="log.traceId"
            type="button"
            class="exec-drawer__copy"
            :aria-label="`复制 Trace ID ${log.traceId}`"
            :title="copiedKey === 'trace' ? '已复制' : '复制追踪标识'"
            @click="copy(log.traceId, 'trace', 'Trace ID')"
          >
            <Check v-if="copiedKey === 'trace'" :size="14" :stroke-width="1.75" />
            <Copy v-else :size="14" :stroke-width="1.75" />
          </button>
        </dd>
      </div>
      <div>
        <dt>关联会话</dt>
        <dd class="mono exec-drawer__id" :title="log.sessionId || undefined">
          <button
            v-if="log.sessionId"
            type="button"
            class="exec-drawer__idlink"
            :aria-label="`按会话 ${log.sessionId} 筛选执行日志`"
            title="按此会话筛选执行日志列表"
            @click="emit('filter-session', log.sessionId)"
          >{{ shortTrace(log.sessionId) }}</button>
          <span v-else>—</span>
          <button
            v-if="log.sessionId"
            type="button"
            class="exec-drawer__copy"
            :aria-label="`复制会话 ID ${log.sessionId}`"
            :title="copiedKey === 'session' ? '已复制' : '复制会话 ID'"
            @click="copy(log.sessionId, 'session', '会话 ID')"
          >
            <Check v-if="copiedKey === 'session'" :size="14" :stroke-width="1.75" />
            <Copy v-else :size="14" :stroke-width="1.75" />
          </button>
        </dd>
      </div>
      <div>
        <dt>耗时</dt>
        <dd class="num-tabular">{{ fmtMs(log.durationMs) }}</dd>
      </div>
      <div v-if="log.statusCode">
        <dt>HTTP</dt>
        <dd class="mono">{{ log.statusCode }}</dd>
      </div>
    </dl>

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

      <!-- 3. 调用时间线：同 Trace 全部 span 的瀑布 + 本次调用的逐次 provider 尝试 -->
      <section
        v-else
        id="exec-detail-panel-timeline"
        role="tabpanel"
        aria-labelledby="exec-detail-tab-timeline"
        class="exec-drawer__section"
      >
        <TraceChain
          v-if="log.traceId"
          :trace-id="log.traceId"
          :current-span-id="log.id"
          :current-log="log"
          @loaded="chainSpanCount = $event"
        />
        <MkLoading v-if="loading" inline text="拉取调用时间线…" />
        <div v-else-if="failed" class="exec-drawer__state">
          <span>调用时间线拉取失败。</span>
          <button type="button" class="mk-btn mk-btn--ghost mk-btn--sm" @click="emit('retry')">重试拉取</button>
        </div>
        <template v-else-if="detail?.attempts.length">
          <div class="exec-drawer__label-row">
            <span class="exec-drawer__label">本次调用尝试</span>
          </div>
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
        <p v-if="!detail?.attempts.length && !log.gatewayDurMs" class="exec-drawer__empty">
          {{ log.traceId ? '本次调用没有重试记录，链路瀑布见上。' : '无重试时间线记录。' }}
        </p>
      </section>
    </div>

    <!-- 底栏整条撤掉（2026-12-09 抽屉审计，用户「把所有的抽屉都查一下」）：
         原先这里是「调用时间线 / 复制追踪标识 / 关闭」三枚——前两枚都是**重复入口**：
         「调用时间线」就在上方 200px 的页签行里（点一下就过去）；Trace ID 旁边那枚
         复制图标已经能复制。同一动作在抽屉里摆两处，读者要先判断「点了会不会不一样」。
         收完之后只剩「关闭」，而页头 ✕ 做的是同一件事——一条只剩重复动作的底栏就是
         空条，整块删掉（上一版注释写了「只留页头 ✕」却仍渲染这枚，是本轮的实现缺口）。 -->
  </AdminDetailDrawer>
</template>

<script setup lang="ts">
/**
 * 执行日志右侧详情抽屉（2026-12-02 对齐审计抽屉母版）：
 * - 头部/事实条/底栏与审计日志同一套 AdminDetailDrawer + AdminStatusBadge；
 * - 「调用时间线」内聚合同 Trace 全部 span（TraceChain 瀑布），再列本次调用的 provider 尝试；
 * - 点表格蓝色 Trace ID 打开本抽屉并直接落在这条时间线上。
 */
import { computed, ref, watch } from 'vue'
import { Check, Copy } from 'lucide-vue-next'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkSubTabs from '@/components/mk/MkSubTabs.vue'
import AdminDetailDrawer from '@/components/admin/AdminDetailDrawer.vue'
import AdminStatusBadge from '@/components/admin/AdminStatusBadge.vue'
import type { TraceSpan } from './store'
import type { LogDetail, PromptMetaRow } from './live'
import { errorCodeLabel, routeSourceLabel, shortTrace, TERMS } from './terms'
import { copyText } from '@/utils/clipboard'
import { toast } from '@/utils/toast'
import PayloadBlock from './PayloadBlock.vue'
import TraceChain from './TraceChain.vue'

type ExecDrawerTab = 'io' | 'prompt' | 'timeline'

const props = defineProps<{
  log: TraceSpan
  detail?: LogDetail | null
  prompt?: PromptMetaRow | null
  loading?: boolean
  failed?: boolean
  /** 打开时默认页签：点行 = io，点 Trace ID = timeline */
  initialTab?: ExecDrawerTab
  /** 每次打开/切换详情时自增，用于同一行再次点击也能重置到指定页签 */
  openSeq?: number
}>()

const emit = defineEmits<{
  close: []
  retry: []
  'open-trace': []
  'filter-session': [id: string]
}>()

const tab = ref<ExecDrawerTab>(props.initialTab ?? 'io')
const copiedKey = ref('')
const chainSpanCount = ref(0)
let copyTimer: ReturnType<typeof setTimeout> | null = null

watch(
  () => [props.openSeq, props.initialTab, props.log.id],
  () => {
    tab.value = props.initialTab ?? 'io'
    chainSpanCount.value = 0
    copiedKey.value = ''
  },
  { immediate: true }
)

const statusTone = computed<'success' | 'warning' | 'danger'>(() => {
  if (props.log.status === 'err') return 'danger'
  if (props.log.status === 'warn') return 'warning'
  return 'success'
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
const modelText = computed(() => props.log.model || '—')
const errorCodeText = computed(() => {
  if (!props.log.errorCode) return '—'
  return errorCodeLabel(props.log.errorCode) ?? props.log.errorCode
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
  /* 角标只给「同 Trace 的 span 数」（2026-12-09 抽屉审计）：原先写
     `chainSpanCount || attempts.length`，两个数口径完全不同（链路 span vs 本次重试次数），
     同一个角标位会在加载前显示重试数、加载后跳成 span 数——读者会以为数字变了。
     链路还没读到时不出角标，比出一个错的数字好。 */
  { key: 'timeline', label: '调用时间线', count: chainSpanCount.value || undefined }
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
</script>

<style scoped>
.exec-drawer__kind,
.exec-drawer__test {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-weight: 600;
}
.exec-drawer__test {
  padding: 1px 6px;
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface-3);
}
/* 事实条：栅格与省略行为全部由 .mk-facts--wide 提供（2026-12-09 抽屉审计）。
   本文件只保留 dl/dt/dd 的语义复位——共享原语是按 div>span+strong 写的，
   这里用 dt/dd，需要把 dd 的默认左缩进清掉。 */
.exec-drawer__facts { margin: 0; }
.exec-drawer__facts div { display: grid; gap: 2px; min-width: 0; }
.exec-drawer__facts dt { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 600; }
.exec-drawer__facts dd {
  margin: 0;
  font-size: var(--mk-fs-body);
  font-weight: 600;
  color: var(--mk-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.exec-drawer__id { display: flex; align-items: center; gap: 5px; min-width: 0; }
.exec-drawer__id > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.exec-drawer__idlink {
  min-width: 0; padding: 0; border: 0; background: transparent;
  color: var(--mk-blue-text); font: inherit; text-align: left; cursor: pointer;
  text-decoration: underline; text-underline-offset: 2px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.exec-drawer__idlink:hover { color: var(--mk-ink); }
.exec-drawer__copy {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: var(--wf-radius-sm);
  background: transparent;
  color: var(--mk-muted);
  cursor: pointer;
}
.exec-drawer__copy:hover { background: var(--mk-surface-3); color: var(--mk-ink); }
.exec-drawer__tabs { padding: 0; }
.exec-drawer__body { display: grid; gap: var(--wf-space-3); align-content: start; }
.exec-drawer__section { display: grid; gap: var(--wf-space-3); align-content: start; }
.exec-drawer__state {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-red);
}
.exec-drawer__empty { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.exec-drawer__error { display: grid; gap: var(--wf-space-1); }
.exec-drawer__error > span {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--mk-red);
}
.exec-drawer__error-line {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--wf-radius-sm);
  background: var(--mk-red-bg);
  color: var(--mk-red);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.exec-drawer__prompt-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-1) 14px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.exec-drawer__drift { color: var(--mk-amber); font-weight: 700; }
.exec-drawer__label-row { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2); }
.exec-drawer__label {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--mk-faint);
}

.exec-attempt {
  display: grid;
  gap: var(--wf-space-1);
  padding: 8px 10px;
  border: 1px solid var(--mk-line);
  border-left: 3px solid var(--mk-green);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface);
}
.exec-attempt--fail { border-left-color: var(--mk-red); }
.exec-attempt--retry { border-left-color: var(--mk-amber); }
.exec-attempt__head { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.exec-attempt__no { font-family: var(--mk-mono); font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-muted); }
.exec-attempt__retry { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-amber); }
.exec-attempt__cache { font-weight: 700; color: var(--mk-green); }
.exec-attempt__dur { margin-left: auto; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.exec-attempt__meta { display: flex; gap: var(--wf-space-2); flex-wrap: wrap; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.exec-attempt__err { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-red); word-break: break-all; }
.exec-drawer__gateway { display: grid; gap: var(--wf-space-1); }
.exec-drawer__gateway > span { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-faint); }
.exec-drawer__gateway p { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
</style>
