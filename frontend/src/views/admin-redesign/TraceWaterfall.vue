<template>
  <div :class="embedded ? 'wf-embedded' : 'mk-page'">
    <!-- 状态条：标题 + 当前链路标识 + 关键信号（对齐全站单行状态条） -->
    <div v-if="!embedded" class="mk-status" :class="statusTone">
      <span class="mk-status__dot"></span>
      <strong class="mk-status__title">Trace 链路</strong>
      <span v-if="activeSpans.length" class="mk-status__meta mono" :title="viewMode === 'session' ? activeSession : activeTrace">{{ viewMode === 'session' ? `会话 ${activeSession}` : `链路 ${activeTrace}` }}</span>
      <span class="mk-status__sep"></span>
      <span class="mk-status__meta">{{ activeSpans.length }} 个 span</span>
      <span class="mk-status__meta">总耗时 {{ totalDuration }}</span>
      <button
        v-if="failedTraceIds.length"
        type="button"
        class="wf-locate mk-link"
        @click="locateFailure"
      >
        {{ locateLabel }}
      </button>
      <span class="mk-status__actions">
        <button
          v-if="waterfallCapReached"
          type="button"
          class="mk-status__action"
          :title="'为保持流畅已停止追加'"
          @click="notice = '已达本地样本上限，为保持流畅已停止追加'"
        >已达上限 {{ WATERFALL_MAX_SPANS }} 条</button>
      </span>
    </div>

    <!-- 筛选工具条（全站卡头语法：左组吃剩余宽度＝视图模式 + 快筛 + 排序 + 搜索；
         右组贴右缘＝动作 + 计数 + 选择器。2026-10-14 用户评审「一行挤 7 个控件」——
         原来 7 个控件平铺一行、无主次，按语法分两组后左侧可折行、右侧稳定贴右） -->
    <div class="wf-tracepick">
      <div class="wf-tracepick__left">
      <span v-if="sessionIds.length" class="mk-pills wf-mode" role="group" aria-label="链路视图">
        <button
          type="button"
          class="mk-pill"
          :class="{ 'mk-pill--active': viewMode === 'trace' }"
          :aria-pressed="viewMode === 'trace'"
          @click="viewMode = 'trace'; notice = ''"
        >链路</button>
        <button
          type="button"
          class="mk-pill"
          :class="{ 'mk-pill--active': viewMode === 'session' }"
          :aria-pressed="viewMode === 'session'"
          @click="viewMode = 'session'; notice = ''"
        >会话</button>
      </span>
      <div class="wf-filter">
        <!-- 2026-10-27 用户「需要统一调整」：失败筛选归维度下拉（计数进 option），
             常驻 chip 退场；链路/会话是视图模式，不是筛选维度，保留分段按钮。 -->
        <MkPillSelect
          v-model="resultSelect"
          label="结果"
          aria-label="按结果筛选"
          :options="resultSelectOptions"
          :active="failuresOnly"
        />
        <!-- 2026-11-02 文案清理：原挂 title「按耗时排序」——排序控件自己的选项
             （默认（时间序）/ 耗时 ↓ / 耗时 ↑）与 aria-label「排序方式」已把这件事说全，
             title 只是把控件标签再讲一遍，删。 -->
        <span class="wf-sort">
          <MkSelect v-model="sortMode" :options="SORT_OPTIONS" aria-label="排序方式" mono />
        </span>
      </div>
        <!-- 链路 ID 搜索属左组（全站卡头语法：快筛 chips → 搜索框）。
             2026-11-02 文案清理：title 原为「按链路 ID 片段过滤（回车直达该链路）」——
             前半句是 placeholder「筛选链路 ID」的同义复述，去掉；后半句是键盘口径
             （回车才走服务端直达，键入只本地过滤），无第二出口，留下。 -->
        <input
          v-if="viewMode === 'trace'"
          v-model="traceKeyword"
          class="wf-tracepick__search mono"
          placeholder="筛选链路 ID"
          title="回车直达该链路"
          @input="notice = ''"
          @keydown.enter.prevent="searchTrace"
        />
      </div>
      <!-- 右组：贴右缘的动作 + 计数 + 选择器 -->
      <div class="wf-tracepick__right">
        <!-- 嵌入态（执行日志「Trace 链路」tab）不渲染整条状态条：失败定位入口随状态条一起消失，
             空瀑布时用户没有任何「去看失败链路」的抓手，故在筛选条上补回同一入口。
             2026-11-02 文案清理：原挂 title「定位到样本内第一条含失败的链路」，与按钮自身的
             可见文案（「样本内 N 条链路含失败，定位 →」）说同一件事，且独立态同一入口本就不带
             title——删 title，两态同形。 -->
        <button
          v-if="embedded && failedTraceIds.length"
          type="button"
          class="wf-locate mk-link"
          @click="locateFailure"
        >
          {{ locateLabel }}
        </button>
        <span class="wf-tracepick__count">{{ viewMode === 'session' ? `${sessionIds.length} 个会话` : `${traceIds.length} 条链路` }}</span>
        <div v-if="viewMode === 'session'" class="wf-tracepick__select">
          <MkSelect v-model="activeSession" :options="sessionOptions" aria-label="选择会话" mono block />
        </div>
        <div v-else class="wf-tracepick__select">
          <MkSelect v-model="activeTrace" :options="traceOptions" aria-label="选择链路" mono block @update:model-value="notice = ''" />
        </div>
      </div>
    </div>

    <!-- 跳转目标不在当前加载样本内时的提示（trace/session 通用） -->
    <div v-if="notice" class="wf-notice" role="alert">
      <span>{{ notice }}</span>
      <button type="button" class="wf-notice__close" aria-label="关闭提示" @click="notice = ''">×</button>
    </div>

    <!-- 嵌入态样本上限提示：独立页由状态条「已达上限 N 条」承担，嵌入态整条状态条被隐藏——
         达上限时「加载更多样本」入口随之消失，若无任何说明就像按钮丢了/没数据了。
         这里常驻 wf-notice 说清「为什么不再有更多样本 + 怎么继续看」 -->
    <div v-if="embedded && waterfallCapReached" class="wf-notice" role="alert">
      <span>已达样本上限 {{ WATERFALL_MAX_SPANS }} 条</span>
    </div>

    <!-- 链路概要卡 -->
    <div v-if="traceSummary" class="wf-summary">
      <div class="wf-summary__item"><b>{{ traceSummary.spanCount }}</b><span>span</span></div>
      <!-- 总耗时/平均耗时是两个不同口径的读数（2026-11-02 评审：只并排三个数字，读者会拿
           span 数去乘平均耗时跟总耗时对账）。总耗时是本条链路的端到端跨度，含行与行之间的等待；
           平均耗时是各行自身耗时的均值，两者本就不该相乘相等，说明挂在各自格上。 -->
      <div class="wf-summary__item" title="本条链路的端到端跨度：从第一行开始到最后一行结束，含行与行之间的等待">
        <b>{{ fmtMs(traceSummary.total) }}</b><span>总耗时</span>
      </div>
      <div class="wf-summary__item" :class="{ 'wf-summary__item--bad': traceSummary.errorCount }" title="所选链路内的失败 span 数（「仅失败」按钮统计全部样本的失败 span，定位链接统计含失败的链路数）"><b>{{ traceSummary.errorCount }}</b><span>失败</span></div>
      <div class="wf-summary__item" title="所选链路内各行自身耗时的平均值，不含行与行之间的等待">
        <b>{{ fmtMs(traceSummary.avg) }}</b><span>平均耗时</span>
      </div>
      <div class="wf-summary__item" :title="'链路内各行的耗时分位'">
        <b class="mono">P50 {{ fmtMs(traceSummary.p50) }} · P99 {{ fmtMs(traceSummary.p99) }}</b><span>耗时分位</span>
      </div>
      <!-- Token / 成本 / 模型三格只在链路真有 LLM 调用时出现：网关/模拟类链路（样本常态，
           代码注释记 26/30）此前一律渲染「Token 0 · 估算成本 — · 模型 —」三个空读数，
           占着读数位却零信息——按站内「缺字段省略、不硬造」（模型总览页同款口径）
           整组省略 + 一句说明，读数带只留真实存在的量。 -->
      <template v-if="traceSummary.hasLlm">
        <div class="wf-summary__item" :title="`输入 ${traceSummary.promptTokens.toLocaleString()} · 输出 ${traceSummary.completionTokens.toLocaleString()}`">
          <b>{{ fmtTokens(traceSummary.promptTokens + traceSummary.completionTokens) }}</b><span>Token</span>
        </div>
        <div class="wf-summary__item" :title="costTitle">
          <b>{{ traceSummary.estCost ? `≈ $${traceSummary.estCost}` : '—' }}</b><span>估算成本</span>
        </div>
        <!-- 模型名完整值挂 title（2026-11-02 评审：末格被省略号截成 deepseek-v4…，
             截掉的部分无处可查）；列宽见 .wf-summary__models 的最小宽 -->
        <div class="wf-summary__item wf-summary__models" :title="traceSummary.models.join(' / ')"><span>模型</span><b class="mono">{{ traceSummary.models.join(' / ') }}</b></div>
      </template>
      <span v-else class="wf-summary__note">无 LLM 调用</span>
    </div>

    <div v-if="activeSpans.length" class="wf" ref="wfRoot">
      <!-- 时间刻度 -->
      <div class="wf-ruler">
        <span class="wf-ruler__label">{{ viewMode === 'session' ? '会话内 span' : '分组 / Skill' }}</span>
        <div class="wf-ruler__track" :style="rulerTrackW ? { width: rulerTrackW } : undefined">
          <span v-for="tick in ticks" :key="tick" class="wf-ruler__tick" :class="{ 'wf-ruler__tick--edge': tickEdge(tick) }" :style="tickEdge(tick) ? undefined : { left: tickLeft(tick) }">
            {{ fmtTick(tick) }}
          </span>
        </div>
      </div>

      <!-- 瀑布行 -->
      <div
        v-for="span in activeSpans"
        :key="span.id"
        class="wf-row"
        :class="{ 'wf-row--open': openSpanId === span.id, 'wf-row--err': span.status === 'err' }"
      >
        <button type="button" class="wf-row__main" :aria-expanded="openSpanId === span.id" @click="openSpanId = openSpanId === span.id ? '' : span.id">
          <span class="wf-row__stage">
            <span class="wf-row__kind" :class="`wf-row__kind--${span.kind}`">{{ span.kind === 'flow' ? '流程' : '调用' }}</span>
            <span class="wf-row__stage-body">
              <span class="wf-row__stage-name" :title="`监控分组 ${span.stage} · Skill ${span.agent}`">{{ monitoringGroupText(span.stage) }}</span>
              <span class="wf-row__stage-id mono" :title="span.agent">{{ span.agent }}</span>
            </span>
            <!-- 起点偏移（2026-11-02 评审）：同一条链路里同名 Skill 会重复出现（实测 5 行 path-task-design），
                 行首只有 Skill 名时无法区分是哪一次调用 -->
            <span class="wf-row__start mono" :title="`距链路起点 ${fmtMs(span.startMs)} 开始`">+{{ fmtMs(span.startMs) }}</span>
          </span>
          <span class="wf-row__track">
            <span
              class="wf-row__bar"
              :class="`wf-row__bar--${span.status}`"
              :style="{ left: barLeft(span), width: barWidth(span) }"
            ></span>
          </span>
          <span class="wf-row__tail">
            <span v-if="span.errorCode" class="wf-row__errcode mono" :title="span.errorMessage">{{ errorCodeLabel(span.errorCode) ?? `[${span.errorCategory || 'err'}] ${span.errorCode}` }}</span>
            <span v-if="promptOf(span)?.drift" class="wf-row__drift">{{ TERMS.driftRuntime }}</span>
            <!-- 网关耗时只在「与总耗时读起来不同」时显示：网关＝上游耗时、总耗时＝端到端，
                 两者格式化后同值（多数纯网关调用）时并列＝同一个数字写两遍。
                 行尾两颗数字并排（网关 12.1s / 12.2s）看不出各是什么，两颗各挂名头
                 （2026-11-02 评审）。 -->
            <span v-if="span.gatewayDurMs && fmtMs(span.gatewayDurMs) !== fmtMs(span.durationMs)" class="wf-row__gw mono" :title="`上游网关 ${fmtMs(span.gatewayDurMs)} · 本行端到端 ${fmtMs(span.durationMs)} · 差值＝平台侧开销。仅在两者不同的行显示`">网关 {{ fmtMs(span.gatewayDurMs) }}</span>
            <span class="wf-row__dur mono" :title="`本行端到端耗时 ${fmtMs(span.durationMs)}`">{{ fmtMs(span.durationMs) }}</span>
            <span class="wf-row__arrow" aria-hidden="true">▸</span>
          </span>
        </button>
        <div v-if="openSpanId === span.id" class="wf-row__detail">
          <div class="wf-row__detail-grid">
            <div>
              <span class="wf-detail-label">标题</span>
              <strong>{{ span.title }}</strong>
            </div>
            <div>
              <span class="wf-detail-label">摘要</span>
              <span>{{ span.detail }}</span>
            </div>
            <div>
              <span class="wf-detail-label">状态</span>
              <span class="mk-badge" :class="badgeOf(span.status)">{{ statusText(span.status) }}</span>
            </div>
          </div>
          <!-- 事实区：模型 / HTTP / 重试 / 恢复 -->
          <div v-if="span.model || span.statusCode || (span.attempts ?? 0) > 1" class="wf-facts">
            <span v-if="span.model" class="wf-fact mono" :title="span.model">模型 {{ span.model }}</span>
            <span v-if="span.statusCode" class="wf-fact mono" :class="{ 'wf-fact--bad': span.statusCode >= 400 }">HTTP {{ span.statusCode }}</span>
            <span v-if="(span.attempts ?? 0) > 1" class="wf-fact mono">尝试 {{ span.attempts }}/{{ span.maxAttempts }}</span>
            <span v-if="span.recoveredByRetry" class="wf-fact wf-fact--warn">重试 {{ (span.attempts || 1) - 1 }} 次后成功</span>
          </div>
          <!-- Prompt 契约（与执行日志同源） -->
          <div v-if="promptOf(span)" class="wf-prompt">
            <span class="wf-detail-label">Prompt 契约</span>
            <div class="wf-prompt__meta mono">
              <span>版本 v{{ promptOf(span)!.version || '—' }}</span>
              <span v-if="promptOf(span)!.drift" class="wf-prompt__drift">{{ TERMS.driftRuntime }}</span>
              <span v-if="promptOf(span)!.tokens">{{ promptOf(span)!.tokens }}</span>
              <span v-if="promptOf(span)!.errorCode">{{ errorCodeLabel(promptOf(span)!.errorCode) ?? `[${promptOf(span)!.errorCode}]` }} {{ promptOf(span)!.errorMessage }}</span>
            </div>
            <pre v-if="promptOf(span)!.userPayload" class="wf-payload">{{ prettyPayload(promptOf(span)!.userPayload) }}</pre>
            <pre v-if="promptOf(span)!.rawModelOutput" class="wf-payload">{{ prettyPayload(promptOf(span)!.rawModelOutput) }}</pre>
          </div>
          <!-- 重试时间线（live，展开时拉取） -->
          <div v-if="detailLoading === span.id" class="wf-facts"><span class="wf-fact">拉取重试时间线…</span></div>
          <div v-else-if="detailFailed.has(span.id)" class="wf-facts">
            <span class="wf-fact wf-fact--bad">重试时间线拉取失败</span>
            <button type="button" class="mk-link" @click="openSpanId = ''; void nextTick().then(() => openSpanId = span.id)">重试</button>
          </div>
          <div v-else-if="detailCache[span.id]?.attempts.length" class="wf-attempts">
            <span class="wf-detail-label">调用时间线{{ detailCache[span.id].attemptCount > 1 ? ` · 共 ${detailCache[span.id].attemptCount}/${detailCache[span.id].maxAttempts} 次尝试` : '' }}</span>
            <div
              v-for="(a, i) in detailCache[span.id].attempts"
              :key="i"
              class="wf-attempt"
              :class="{ 'wf-attempt--fail': !a.success, 'wf-attempt--retry': a.willRetry }"
            >
              <span class="wf-attempt__no">第 {{ a.promptAttemptNo }} 次调用 · 第 {{ a.transportAttemptNo }} 次发送</span>
              <span class="mk-badge" :class="a.success ? 'mk-badge--ok' : 'mk-badge--bad'">{{ a.success ? '成功' : '失败' }}</span>
              <span v-if="a.willRetry" class="wf-attempt__retry">将在 {{ a.backoffMs ?? '—' }}ms 后自动重试</span>
              <span class="wf-attempt__meta mono">
                {{ a.model || a.provider }}<template v-if="a.statusCode"> · HTTP {{ a.statusCode }}</template><template v-if="a.promptTokens != null"> · 输入 {{ a.promptTokens }} / 输出 {{ a.completionTokens ?? 0 }}</template>
              </span>
              <span class="wf-attempt__dur mono">{{ fmtMs(a.durationMs) }}</span>
            </div>
          </div>
          <!-- 输入/输出 -->
          <template v-if="detailCache[span.id]?.input || detailCache[span.id]?.output">
            <span v-if="detailCache[span.id]?.input" class="wf-detail-label">输入</span>
            <pre v-if="detailCache[span.id]?.input" class="wf-payload">{{ prettyPayload(detailCache[span.id].input) }}</pre>
            <span v-if="detailCache[span.id]?.output" class="wf-detail-label">输出</span>
            <pre v-if="detailCache[span.id]?.output" class="wf-payload">{{ prettyPayload(detailCache[span.id].output) }}</pre>
          </template>
          <pre v-if="span.payload" class="wf-payload">{{ prettyPayload(span.payload) }}</pre>
          <div class="wf-row__detail-actions">
            <button type="button" class="mk-link" @click.stop="openSkillDrawer(span.agent)">查看 Skill →</button>
          </div>
        </div>
      </div>

      <!-- 因果摘要：失败链 -->
      <div v-if="errorCount > 0" class="wf-verdict">
        <strong>结论</strong>
        <p>{{ verdictText }}</p>
      </div>

      <!-- 翻页：追加下一页样本（统一 mk-list-more 页脚形态，与全局加载更多页脚同构）。
           2026-11-02 文案清理：原挂 title「加载下一页样本」，与按钮可见文案
           「加载更多样本」逐义重复，删。 -->
      <div v-if="canLoadMoreWaterfall" class="mk-list-more">
        <button
          type="button"
          class="mk-link"
          :disabled="waterfallLoading"
          @click="loadMoreWaterfall"
        >
          <MkLoading v-if="waterfallLoading" inline /><template v-else>加载更多样本</template>
        </button>
      </div>
    </div>

    <!-- P0 走查：空态必须区分「筛选态为空」与「真的没数据」——开着「仅失败」但当前链路没有失败 span、
         或链路 ID 筛选无命中时，说「暂无链路数据 / 有真实调用后…」是误导（样本里明明有调用）。
         文案与逃生动作按 failuresOnly / traceKeyword 分支，见 wfEmpty -->
    <MkEmptyState
      v-else
      min
      :title="wfEmpty.title"
      :description="wfEmpty.description"
      :action-text="wfEmpty.actionText"
      @action="wfEmpty.action"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { spans, intent, openSkillDrawer, dataSource, type TraceSpan } from './store'

/* 嵌入模式：作为执行日志「Trace 链路」tab 渲染（隐藏页面外壳/状态条）。
   failuresOnly 由宿主 v-model 控制时与日志页签的「失败」同源；独立页自持 */
const props = withDefaults(defineProps<{ embedded?: boolean; failuresOnly?: boolean }>(), { embedded: false, failuresOnly: undefined })
import {
  livePromptIndex,
  loadPromptIndex,
  fetchLogDetail,
  waterfallSpans,
  waterfallTotal,
  waterfallLoading,
  waterfallSyncFromBoot,
  waterfallLoadMore,
  waterfallFetchTrace,
  waterfallFetchSession,
  WATERFALL_MAX_SPANS,
  type LogDetail,
  type PromptMetaRow
} from './live'
import { monitoringGroupText, statusText } from './statusText'
/* shortTrace 单源自 ./terms（2026-10-06 审核 #121，与日志页签同规则）；import 有提升，
   上方 immediate watch 引用它不再有 TDZ 顾虑 */
import { TERMS, errorCodeLabel, shortTrace } from './terms'
import { prettyPayload } from './payload-format'
import { formatTokens as fmtTokens, formatUsd } from './costFormat'
import { estimateTraceCostUsd, loadModelPrices, type PriceMap } from './traceCost'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'

/* 估算成本的单价表（接入页登记的单价，进程内缓存一次）：概要卡按它逐 span 算金额。
   读不到就保持 null——此时成本格显「—」，title 说明是读不到还是没配。 */
const modelPrices = ref<PriceMap | null>(null)
function ensureModelPrices(): void {
  if (modelPrices.value) return
  void loadModelPrices().then((m) => { modelPrices.value = m })
}

const activeTrace = ref('')
const openSpanId = ref('')
const traceKeyword = ref('')
const detailCache = ref<Record<string, LogDetail>>({})
const detailLoading = ref('')
/* 跳转目标不在当前加载样本内的提示条（trace/session 共用；用户可手动关闭） */
const notice = ref('')
/* 会话视图：跨 trace 按业务会话归组（sessionId 链路已注入，数据积累后自动出现） */
const viewMode = ref<'trace' | 'session'>('trace')
const activeSession = ref('')
/* W4：失败聚焦 + 耗时排序（作用于当前视图的行）。
   宿主传了 failuresOnly 就以宿主为准（执行日志页签与日志页签的「失败」同源） */
const emit = defineEmits<{ 'update:failuresOnly': [value: boolean] }>()
const failuresOnlyLocal = ref(false)
const failuresOnly = computed({
  get: () => props.failuresOnly ?? failuresOnlyLocal.value,
  set: (v: boolean) => {
    failuresOnlyLocal.value = v
    emit('update:failuresOnly', v)
  }
})
/** 结果维度（2026-10-27 统一）：失败筛选从 chip 迁入下拉，计数只在 option 文案里；
    执行日志嵌入态通过 v-model:failures-only 与宿主「失败」保持同源。 */
const resultSelect = computed<string>({
  get: () => (failuresOnly.value ? 'failed' : ''),
  set: (v) => { failuresOnly.value = v === 'failed' }
})
const resultSelectOptions = computed(() => [
  { value: '', label: '全部 span' },
  { value: 'failed', label: errorTotal.value > 0 ? `仅失败（${errorTotal.value}）` : '仅失败' }
])
type SortMode = 'time' | 'dur-desc' | 'dur-asc'
const SORT_OPTIONS: ReadonlyArray<{ value: SortMode; label: string }> = [
  { value: 'time', label: '默认（时间序）' },
  { value: 'dur-desc', label: '耗时 ↓' },
  { value: 'dur-asc', label: '耗时 ↑' }
]
const sortMode = ref<SortMode>('time')

/* W1：瀑布样本源 = 服务端可扩充集合（boot 快照 + 追加页 + 直达重查） */
const baseSpans = computed<TraceSpan[]>(() => waterfallSpans.value ?? spans.value)

/* ---- 预聚合概要（性能热点修复）----
 * 此前 pickTrace 的排序比较器每次比较都对 baseSpans 做两次全量 filter（O(t·log t·n)），
 * 下拉每个选项渲染时 traceLabel/sessionLabel 又各做一次全量 filter/reduce。
 * 现改为 baseSpans 变更时单次遍历构建概要 Map，比较器与 label 均为 O(1) 查表。
 * 口径与原实现逐字段一致（见各字段注释），排序语义不变。 */
interface TraceAgg {
  /** span 数 */
  count: number
  /** 失败 span 数 */
  errs: number
  /** 链路内最大 end 偏移 = max(startMs + durationMs)（原 pickTrace/traceLabel 的 total 口径） */
  maxEndMs: number
  /** 链路起点 = min(ts)（样本无 ts 时保持 +∞，选择器据此不显示时间标签） */
  startTs: number
}
interface SessionAgg {
  spanCount: number
  /** 覆盖的 traceId 集合（traceCount = size） */
  traces: Set<string>
  errs: number
  /** 会话起点 = min(ts ?? 0)，与原 sessionOf 口径一致（缺 ts 记为 0） */
  startTs: number
  /** 会话终点 = max((ts ?? 0) + durationMs) */
  endTs: number
}

const traceAggMap = computed<Map<string, TraceAgg>>(() => {
  const m = new Map<string, TraceAgg>()
  for (const s of baseSpans.value) {
    let a = m.get(s.traceId)
    if (!a) {
      a = { count: 0, errs: 0, maxEndMs: 0, startTs: Number.POSITIVE_INFINITY }
      m.set(s.traceId, a)
    }
    a.count++
    if (s.status === 'err') a.errs++
    if (s.ts != null && s.ts < a.startTs) a.startTs = s.ts
    const end = s.startMs + s.durationMs
    if (end > a.maxEndMs) a.maxEndMs = end
  }
  return m
})

const sessionAggMap = computed<Map<string, SessionAgg>>(() => {
  const m = new Map<string, SessionAgg>()
  for (const s of baseSpans.value) {
    const sid = s.sessionId
    if (!sid) continue
    let a = m.get(sid)
    if (!a) {
      a = { spanCount: 0, traces: new Set(), errs: 0, startTs: Infinity, endTs: -Infinity }
      m.set(sid, a)
    }
    a.spanCount++
    a.traces.add(s.traceId)
    if (s.status === 'err') a.errs++
    // 缺 ts 的 span 不计入时间刻度起点/终点：归零会导致 epoch 偏移使瀑布报废
    if (s.ts != null) {
      const ts = s.ts
      if (ts < a.startTs) a.startTs = ts
      const e = ts + s.durationMs
      if (e > a.endTs) a.endTs = e
    }
  }
  return m
})

/* Prompt 契约索引（与执行日志同源：同 traceId 关联 prompt_call_logs） */
onMounted(() => {
  void loadPromptIndex()
  ensureModelPrices()
  waterfallSyncFromBoot()
  observeRowTrack()
})
onBeforeUnmount(() => {
  trackObserver?.disconnect()
})
watch(dataSource, () => {
  void loadPromptIndex()
  waterfallSyncFromBoot()
})
function promptOf(span: { traceId: string; agent: string }): PromptMetaRow | undefined {
  const list = livePromptIndex.value[span.traceId]
  if (!list?.length) return undefined
  return list.find((p) => p.agentId.replace(/^skill:/, '') === span.agent || `skill:${span.agent}` === p.agentId)
}

/* 展开时拉取重试时间线 + 输入输出（live）；detailCache 上限见下方 setDetail */
const DETAIL_CACHE_MAX = 50

/** 简单 LRU：插入新条目，超过上限时淘汰最早插入的条目 */
function setDetail(id: string, d: LogDetail) {
  const next = { ...detailCache.value, [id]: d }
  const keys = Object.keys(next)
  if (keys.length > DETAIL_CACHE_MAX) {
    for (const k of keys.slice(0, keys.length - DETAIL_CACHE_MAX)) delete next[k]
  }
  detailCache.value = next
  // 详情拉取成功，清除失败标记（对齐 ExecLogs 的 detailFailed 模式）
  detailFailed.value.delete(id)
}

const detailFailed = ref(new Set<string>())

watch(openSpanId, async (id) => {
  if (!id || detailCache.value[id]) return
  detailLoading.value = id
  try {
    setDetail(id, await fetchLogDetail(id))
  } catch {
    setDetail(id, { attempts: [], attemptCount: 0, maxAttempts: 1 })
    detailFailed.value.add(id)
  } finally {
    if (detailLoading.value === id) detailLoading.value = ''
  }
})

/* 长 trace ID 在下拉与标题中截断显示：shortTrace 单源自 ./terms（2026-10-06 审核 #121）——
   旧私实现 `…+末 16 位` 与日志页签的「前缀:…末6」两套形态已废弃 */
const allTraceIds = computed(() => [...new Set(baseSpans.value.map((s) => s.traceId))])

// intent.traceId 驱动（从日志/总览跳进来时预填）
// TDZ 修复：必须声明在 allTraceIds 之后（immediate watch 在 const 初始化前执行会抛
// ReferenceError: Cannot access 'allTraceIds' before initialization，见 ADMIN_DEEP_VLAB_TRACE_AUDIT W6）
watch(
  () => intent.traceId,
  async (t) => {
    if (!t) return
    viewMode.value = 'trace'
    if (allTraceIds.value.includes(t)) {
      activeTrace.value = t
      return
    }
    // W1 直达：样本外 trace 不再只给提示——服务端按 traceId 整链路重查后选中
    const found = await waterfallFetchTrace(t)
    if (found && allTraceIds.value.includes(t)) {
      activeTrace.value = t
      notice.value = ''
    } else if (!found) {
      notice.value = `链路 ${shortTrace(t)} 未找到（服务端没有这条链路的记录）`
    }
  },
  { immediate: true }
)

const traceIds = computed(() => {
  const q = traceKeyword.value.trim().toLowerCase()
  if (!q) return allTraceIds.value
  return allTraceIds.value.filter((t) => t.toLowerCase().includes(q))
})
/* MkSelect 选项表：label 仍是原来的 traceLabel/sessionLabel 文案（逐字不变），
   完整 ID 保存在 value（触发器 data-value），不再借 option 的 title 承载。 */
const traceOptions = computed(() => traceIds.value.map((t) => ({ value: t, label: traceLabel(t) })))
/** 默认链路选择：span 数多 → 含失败 → 总耗时最长（避开探测型单 span 链路）。
 *  排序语义不变（V8 sort 稳定，键序 count ↓ / 含失败 ↓ / maxEnd ↓）；
 *  分数改读预聚合 traceAggMap——此前每次比较全量 filter 两次，O(t·log t·n)。 */
function pickTrace(ids: string[]): string {
  if (!ids.length) return ''
  const aggs = traceAggMap.value
  const score = (id: string): readonly [number, number, number] => {
    const a = aggs.get(id)
    return [a?.count ?? 0, a && a.errs > 0 ? 1 : 0, a?.maxEndMs ?? 0]
  }
  return [...ids].sort((a, b) => {
    const [sa, ea, ta] = score(a)
    const [sb, eb, tb] = score(b)
    return sb - sa || eb - ea || tb - ta
  })[0]
}
watch(
  allTraceIds,
  (ids) => {
    const cur = activeTrace.value
    if (ids.includes(cur)) return
    const preferred = intent.traceId && ids.includes(intent.traceId) ? intent.traceId : pickTrace(ids)
    activeTrace.value = preferred
  },
  { immediate: true }
)

/* intent.traceId 不在当前加载样本内时提示（样本到达后自动恢复选中并清除提示） */
const intentTraceMiss = computed(() => {
  const t = intent.traceId
  if (!t || !allTraceIds.value.length || allTraceIds.value.includes(t)) return ''
  return t
})
watch(intentTraceMiss, (t) => {
  if (t) notice.value = `链路 ${shortTrace(t)} 不在当前加载范围内，已自动展示最相关链路`
  else if (notice.value) notice.value = ''
})

const spansOfTrace = computed(() =>
  baseSpans.value
    .filter((s) => s.traceId === activeTrace.value)
    .sort((a, b) => a.startMs - b.startMs)
)

/* ---- 会话分组视图：同一业务会话的调用跨 trace 汇总 ---- */
const sessionIds = computed(() => {
  const order = new Map<string, number>()
  for (const s of baseSpans.value) {
    if (!s.sessionId) continue
    const t = s.ts ?? Number.MAX_SAFE_INTEGER
    const cur = order.get(s.sessionId)
    if (cur === undefined || t < cur) order.set(s.sessionId, t)
  }
  return [...order.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id)
})
const sessionOptions = computed(() => sessionIds.value.map((s) => ({ value: s, label: sessionLabel(s) })))
function sessionOf(id: string) {
  /* 读预聚合 sessionAggMap（此前每次调用对 baseSpans 全量 filter/reduce） */
  const a = sessionAggMap.value.get(id)
  return {
    spanCount: a?.spanCount ?? 0,
    traceCount: a ? a.traces.size : 0,
    errs: a?.errs ?? 0,
    start: a ? a.startTs : Infinity,
    end: a ? a.endTs : -Infinity
  }
}
const spansOfSession = computed(() => {
  const id = activeSession.value
  if (!id) return []
  const mine = baseSpans.value.filter((s) => s.sessionId === id)
  const start = Math.min(...mine.map((s) => s.ts ?? 0))
  return mine
    .map((s) => ({ ...s, startMs: Math.max(0, (s.ts ?? start) - start) }))
    .sort((a, b) => a.startMs - b.startMs)
})
const activeSpans = computed(() => {
  const list = viewMode.value === 'session' ? spansOfSession.value : spansOfTrace.value
  // W4：失败聚焦 + 耗时排序（排序作用于过滤后的行，不改变原视图顺序之外的口径）
  let rows = failuresOnly.value ? list.filter((s) => s.status === 'err') : list
  if (sortMode.value === 'dur-desc') rows = [...rows].sort((a, b) => b.durationMs - a.durationMs)
  else if (sortMode.value === 'dur-asc') rows = [...rows].sort((a, b) => a.durationMs - b.durationMs)
  return rows
})
watch(
  sessionIds,
  (ids) => {
    // 目标会话在样本中出现时恢复选中并清除提示（样本到达的自动恢复）
    const wanted = intent.sessionId
    if (wanted && ids.includes(wanted)) {
      if (activeSession.value !== wanted) activeSession.value = wanted
      notice.value = ''
      return
    }
    const cur = activeSession.value
    if (cur && ids.includes(cur)) return
    activeSession.value = ids[0] ?? ''
  },
  { immediate: true }
)
/* 从日志/总览带 sessionId 跳入时优先会话模式；不在样本内则服务端直达重查（W1），失败再提示 */
watch(
  () => intent.sessionId,
  async (sid) => {
    if (!sid) return
    if (sessionIds.value.includes(sid)) {
      activeSession.value = sid
      viewMode.value = 'session'
      notice.value = ''
      return
    }
    const found = await waterfallFetchSession(sid)
    if (found && sessionIds.value.includes(sid)) {
      activeSession.value = sid
      viewMode.value = 'session'
      notice.value = ''
    } else if (!found) {
      notice.value = `会话 ${shortTrace(sid)} 未找到（服务端没有这个会话的记录）`
    }
  },
  { immediate: true }
)
function sessionLabel(id: string) {
  const m = sessionOf(id)
  const at = clockOf(sessionAggMap.value.get(id)?.startTs)
  return `${at ? `${at} · ` : ''}${m.spanCount} span · ${m.traceCount} trace${m.errs ? ` · ${m.errs} 失败` : ''} · ${shortTrace(id)}`
}

const maxEnd = computed(() => Math.max(1, ...activeSpans.value.map((s) => s.startMs + s.durationMs)))
const errorCount = computed(() => activeSpans.value.filter((s) => s.status === 'err').length)
const totalDuration = computed(() => fmtMs(maxEnd.value))

const statusTone = computed(() => (!activeSpans.value.length ? 'mk-status--muted' : errorCount.value ? 'mk-status--bad' : 'mk-status--ok'))

/* 全链路失败提示 + 定位 */
const failedTraceIds = computed(() => [...new Set(baseSpans.value.filter((s) => s.status === 'err').map((s) => s.traceId))])
/* 定位钮文案单源（R6 复读单源化）：状态条与内嵌态两个入口共用一份。
   点名「样本内」（2026-11-02 评审）：它数的是已加载的全部样本，与概要卡里
   「所选链路」的失败数不是一回事，原文案与概要卡的「失败 0」并排看着自相矛盾。 */
const locateLabel = computed(() => `样本内 ${failedTraceIds.value.length} 条链路含失败，定位 →`)
function locateFailure() {
  const ids = failedTraceIds.value
  if (!ids.length) return
  /* 会话视图的选择器绑 activeSession：只改 activeTrace 时画面不会变，
     用户会以为「定位」没反应。按失败 span 找到所属会话并切过去。 */
  if (viewMode.value === 'session') {
    const failedSession = baseSpans.value.find((s) => s.status === 'err' && s.sessionId
      && sessionIds.value.includes(s.sessionId))?.sessionId
    if (failedSession) {
      activeSession.value = failedSession
      return
    }
  }
  if (!ids.includes(activeTrace.value)) activeTrace.value = ids[0]
}

/* W1：加载更多样本（服务端分页追加）+ traceId 直达搜索 */
/* 本地样本上限：行列表无虚拟化，达到 WATERFALL_MAX_SPANS 后停止追加并提示 */
const waterfallCapReached = computed(
  () => (waterfallSpans.value?.length ?? 0) >= WATERFALL_MAX_SPANS
)
/** 是否还有更早样本（不含 loading 门控）：骨架行 / 「滚动到底部加载更早的 Trace…」的常驻条件 */
const waterfallHasMore = computed(() =>
  waterfallSpans.value !== null
  && waterfallTotal.value > 0
  && (waterfallSpans.value?.length ?? 0) < waterfallTotal.value
  && !waterfallCapReached.value
)
const canLoadMoreWaterfall = computed(() => waterfallHasMore.value && !waterfallLoading.value)
async function loadMoreWaterfall() {
  await waterfallLoadMore()
}
/** 输入完整 traceId 回车 → 服务端直达重查并选中（与执行日志 traceId 直达同模式） */
async function searchTrace() {
  const q = traceKeyword.value.trim()
  if (!q) return
  const found = await waterfallFetchTrace(q)
  if (found) {
    activeTrace.value = q
    notice.value = ''
  } else {
    notice.value = `未找到链路 ${shortTrace(q)}（服务端无匹配记录）`
  }
}

/* 链路概要卡 */
const traceSummary = computed(() => {
  const s = activeSpans.value
  if (!s.length) return null
  const models = [...new Set(s.map((x) => x.model).filter(Boolean))]
  const durations = s.map((x) => x.durationMs).filter((d): d is number => typeof d === 'number' && d >= 0).sort((a, b) => a - b)
  const avg = durations.length ? Math.round(durations.reduce((a, x) => a + x, 0) / durations.length) : 0
  const pct = (q: number) => durations.length ? durations[Math.min(durations.length - 1, Math.max(0, Math.round((durations.length - 1) * q)))] : 0
  // 估算成本：逐 span 用该 span 自己的模型查接入页登记的单价（USD / 1M tokens），
  // 查不到单价的调用不计入（与成本分析页同口径：缺单价不编造金额）。
  // 2026-10-18 前这里按 deepseek-v4-flash 公开价（¥0.5/¥2）硬算——模型已下线，
  // 且与成本页的币种/价目表都对不上。
  const promptTokens = s.reduce((a, x) => a + (x.promptTokens ?? 0), 0)
  const completionTokens = s.reduce((a, x) => a + (x.completionTokens ?? 0), 0)
  const totalTokens = promptTokens + completionTokens
  const cost = estimateTraceCostUsd(s, modelPrices.value)
  /* 金额精度与成本分析页同一口径（formatUsd：固定 4 位小数、极小值 <0.0001）：
     同一站点的 USD 金额不再出现 2/4/6 位三套精度 */
  const estCost = cost.usd !== null ? formatUsd(cost.usd) : null
  /* 是否有 LLM 读数（token 或模型名任一存在）：false ⇒ 概要卡省略 Token / 成本 / 模型三格 */
  const hasLlm = totalTokens > 0 || models.length > 0
  return {
    spanCount: s.length,
    total: maxEnd.value,
    errorCount: errorCount.value,
    models,
    avg,
    p50: pct(0.5),
    p99: pct(0.99),
    promptTokens,
    completionTokens,
    estCost,
    cost,
    hasLlm
  }
})

/** 估算成本的悬停口径：把「按谁的价、哪部分没算进去」说清，别让人把估算当账单 */
const costTitle = computed(() => {
  const c = traceSummary.value?.cost
  if (!traceSummary.value?.hasLlm) return '这条链路没有 LLM 调用'
  if (!c || c.usd === null) {
    const miss = c?.unpricedModels?.length ? `（未配单价的模型：${c.unpricedModels.join(' / ')}）` : ''
    return `算不出金额：链路内调用的模型没有登记单价${miss}。到「接入」页补单价后即可估算`
  }
  const parts = [
    `估算成本（USD）：按接入页登记的模型单价逐次调用计算，共 ${c.priced} 次已定价调用`,
    '未含缓存命中折扣，仅供参考。以成本分析页为准'
  ]
  if (c.unpriced > 0) parts.push(`另有 ${c.unpriced} 次调用未配单价，未计入：${c.unpricedModels.join(' / ')}`)
  return parts.join(' · ')
})

// 刻度：按总量程取 ~8 档自适应步长（人读友好 1/2/5×10^n 序列），
// 修复长链路固定 10s/格导致 700s 链路渲染 71 个刻度挤爆表头的问题
const TICK_STEPS = [100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 900000, 1800000, 3600000]
function niceTickStep(endMs: number): number {
  const target = endMs / 8
  for (const s of TICK_STEPS) if (target <= s) return s
  return TICK_STEPS[TICK_STEPS.length - 1]
}
const ticks = computed(() => {
  const end = maxEnd.value
  const step = niceTickStep(end)
  const out: number[] = []
  for (let t = 0; t <= end; t += step) out.push(t)
  return out
})
/** 刻度标签紧凑格式：0 / 500ms / 30s / 2m / 1h（长链路不再出现 700s 一长串数字）。
    P1-5（2026-10-04 全站评审）：仅整分/整时用大单位，非整分（90s/150s）退秒、
    非整时（90m）退分——原先 Math.round 会把 90s 与 120s 塌缩成同一个「2m」，
    刻度值与刻度位置失去一一对应。 */
const fmtTick = (t: number) =>
  t === 0 ? '0ms'
    : t >= 3600000 ? (t % 3600000 === 0 ? `${t / 3600000}h` : `${Math.round(t / 60000)}m`)
    : t >= 60000 ? (t % 60000 === 0 ? `${t / 60000}m` : `${Math.round(t / 1000)}s`)
    : t >= 1000 ? `${Math.round(t / 1000)}s`
    : `${t}ms`

const tickLeft = (t: number) => `${(t / maxEnd.value) * 100}%`
/** 末刻度贴右缘只在该刻度本来就落在量程末端时成立（居中定位会让标签跨出右缘一半）。
    刻度按固定步长生成，末刻度通常小于量程——那时把它钉到右缘等于把 8m 画在 9.7m 的位置，
    6m→8m 一档拉成其余档的两倍，条形也看着画到了轴外（2026-11-02 评审）。 */
const tickEdge = (t: number) => t >= maxEnd.value * 0.995
const barLeft = (s: TraceSpan) => `${(s.startMs / maxEnd.value) * 100}%`
const barWidth = (s: TraceSpan) => `${Math.max((s.durationMs / maxEnd.value) * 100, 1.2)}%`

/* 表头刻度与瀑布轨道对齐（F9）：
   .wf-row__main 为 280px 1fr auto 三列，行尾列(auto)宽度随内容变化 → 各行 1fr 轨道宽度不一致；
   刻度行只有两列，若宽度不同则 tick(%) 与 bar(%) 不在同一坐标系（4K 放大后肉眼可见错位）。
   方案：刻度轨道宽度取首行实际轨道宽度。offsetWidth 是布局逻辑宽（zoom 下不受全局缩放影响，
   getBoundingClientRect().width 是物理宽），直接设 width: offsetWidth px 即可与轨道逐像素对齐；
   用 ResizeObserver 监听行轨道，字体加载 / 窗口缩放 / 数据切换导致行尾列宽度变化时自动重校。 */
const wfRoot = ref<HTMLElement | null>(null)
const rulerTrackW = ref<string | null>(null)
let trackObserver: ResizeObserver | null = null
function syncRulerTrack() {
  const root = wfRoot.value
  const track = root?.querySelector<HTMLElement>('.wf-row__track')
  if (!root || !track) {
    rulerTrackW.value = null
    return
  }
  rulerTrackW.value = `${track.offsetWidth}px`
}
function observeRowTrack() {
  trackObserver?.disconnect()
  const root = wfRoot.value
  const track = root?.querySelector<HTMLElement>('.wf-row__track')
  if (!root || !track) {
    rulerTrackW.value = null
    return
  }
  syncRulerTrack()
  trackObserver = new ResizeObserver(() => syncRulerTrack())
  trackObserver.observe(track)
}
watch(activeSpans, async () => {
  await nextTick()
  observeRowTrack()
})

const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`)
const badgeOf = (s: string) => (s === 'err' ? 'mk-badge--bad' : s === 'warn' ? 'mk-badge--warn' : 'mk-badge--ok')

/* 长 trace ID 在下拉与标题中截断显示（shortTrace 单源自 ./terms，审核 #121） */
/** 起点时刻 HH:MM:SS（本地时区）：链路/会话选择器里最好认的键——原来只有 ID 尾巴 +
    计数，48 条链路里找目标只能靠 ID 片段搜索（2026-10-14 用户评审）。无 ts 记空串。 */
function clockOf(ts: number | undefined): string {
  if (ts == null || !Number.isFinite(ts)) return ''
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('zh-CN', { hour12: false })
}

function traceLabel(t: string) {
  /* 读预聚合 traceAggMap（此前每个下拉选项渲染都全量 filter/reduce 一次） */
  const a = traceAggMap.value.get(t)
  const count = a?.count ?? 0
  const errs = a?.errs ?? 0
  const total = a?.maxEndMs ?? 0
  const at = clockOf(a?.startTs)
  return `${at ? `${at} · ` : ''}${count} span · ${fmtMs(total)}${errs ? ` · ${errs} 失败` : ''} · ${shortTrace(t)}`
}

/* 样本内失败总数（「仅失败」按钮角标） */
const errorTotal = computed(() => baseSpans.value.filter((s) => s.status === 'err').length)

/* 空态分态（P0 走查）：区分「筛选态为空」与「真的没数据」。
   开着「仅失败」而当前视图（链路/会话）没有失败 span、或链路 ID 筛选无命中时，
   文案必须说清是筛选结果为空并给逃生动作（关闭仅失败 / 清除链路筛选），
   而不是「暂无链路数据 / 有真实调用后…」——样本里明明有调用，那样写是误导。 */
const wfEmpty = computed(() => {
  const raw = viewMode.value === 'session' ? spansOfSession.value : spansOfTrace.value
  if (failuresOnly.value && !raw.some((s) => s.status === 'err')) {
    return {
      title: '当前视图没有失败 span',
      description: `当前视图共 ${raw.length} 个 span，全部成功。「仅失败」是筛选条件，不是数据缺失。关闭后可看到全部调用。`,
      actionText: '关闭仅失败',
      action: () => { failuresOnly.value = false }
    }
  }
  const q = traceKeyword.value.trim()
  if (q && !traceIds.value.length) {
    return {
      title: '没有匹配的链路',
      description: `当前加载样本里没有 ID 包含「${q}」的链路。可清除筛选，或到执行日志用「精确 ID」按完整链路 ID 查询。`,
      actionText: '清除链路筛选',
      action: () => { traceKeyword.value = '' }
    }
  }
  if (viewMode.value === 'session' && !sessionIds.value.length) {
    return {
      title: '暂无会话数据',
      description: '当前样本里没有带会话 ID 的链路。业务会话产生调用后，会自动按会话归组到这里。',
      actionText: '',
      action: () => {}
    }
  }
  return {
    title: '暂无链路数据',
    description: '当前时间范围与筛选下没有可展示的链路。有调用发生后，这里会按 trace 归组展示。',
    actionText: '',
    action: () => {}
  }
})

/* 结论完全由当前视图数据推导，不带预设立场 */
const verdictText = computed(() => {
  const errs = activeSpans.value.filter((s) => s.status === 'err')
  if (!errs.length) return ''
  const first = errs[0]
  const agents = [...new Set(errs.map((s) => s.agent))]
  const slowest = activeSpans.value.reduce((a, s) => (s.durationMs > (a?.durationMs || 0) ? s : a), errs[0])
  const parts = [
    `首次失败出现在 ${first.agent}（${first.title}，耗时 ${fmtMs(first.durationMs)}）。`,
    `本链路共 ${errs.length} 次失败，涉及 ${agents.length} 个节点：${agents.join('、')}。`,
    `最慢节点为 ${slowest.agent}（${fmtMs(slowest.durationMs)}）。`
  ]
  if (first.payload) parts.push(`首个错误：${first.payload.slice(0, 120)}`)
  return parts.join('')
})
</script>

<style scoped>
/* 嵌入态（执行日志「Trace 链路」tab）：外壳不作为布局盒子，内部各块（筛选条/提示/瀑布/空态）
   直接成为宿主 flex 列的子项，与宿主其余区块共享等比间距（此前该类无任何规则 = 死类） */
.wf-embedded { display: contents; }
/* P3-24（设计评审）：嵌入态页签体只占卡上半段，卡底约 40% 死空白——
   .wf 此前不参与 mk-card--fill 的弹性分配（fill 契约里 flex:1 内滚位只给了
   .mk-table-scroll/.log-body 等）。让 .wf 接管 .log-body 同款弹性滚动位（flex:1 内滚），
   并把「加载更多样本」margin-top:auto 固定贴卡底：短链路的剩余空间落在瀑布容器内、
   被贴底的翻页锚住，读作「列表待续」而非整块死空白（长链路内滚，行为与日志页签体一致） */
.wf-embedded .wf {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
}
.wf-embedded .wf > .mk-list-more { margin-top: auto; }
/* 宿主内衬（审核 #104）：筛选条/概要卡/瀑布盒自带 1px 描边 + 16px 圆角，与宿主卡内容盒
   逐像素同宽、上下 0 间距 → 左右/下缘与卡框形成相邻双层描边 + 同档圆角套叠。
   统一 16px 横向内衬与 12px 块间距（首块补顶部 12px，与 .wf-verdict 的 12/16 外边距同判例）。 */
.wf-embedded > .wf-tracepick,
.wf-embedded > .wf-summary,
.wf-embedded > .wf,
.wf-embedded > .wf-notice,
.wf-embedded > .mk-empty { margin: 0 16px 12px; }
.wf-embedded > .wf-tracepick:first-child { margin-top: 12px; }

/* 卡片形态：1px 发丝线 + 平底 + 12px 圆角（原型 .card 208）。
   横向由卡片自身接管：行尾事实（错误码 / 漂移 / 网关 / 耗时）在窄屏不得被卡缘硬切。 */
.wf {
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-surface);
  overflow-x: auto;
}

/* 链路选择器：替代 pills，避免长 trace ID 挤爆状态条 */
/* 筛选工具条（独立一行：模式切换/仅失败/排序/搜索；对齐 ExecLogs 卡片头筛选形态） */
.wf-tracepick {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 14px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-surface);
  margin-bottom: 12px;
  min-width: 0;
}
.wf-locate { flex-shrink: 0; font-size: var(--mk-fs-micro); }
.wf-filter {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
/* 包裹层只做排布；描边/内衬/字号由 MkSelect 原语承担（2026-10-27 自绘下拉） */
.wf-sort {
  display: inline-flex;
  align-items: center;
}

/* 跳转目标不在当前加载样本内的提示条（琥珀色，与失败/漂移徽章同族） */
.wf-notice {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border: 1px solid var(--mk-graph-notice-line);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-graph-notice-bg);
  color: var(--mk-graph-notice-ink);
  font-size: var(--mk-fs-micro);
  box-shadow: none;
}
.wf-notice__close {
  margin-left: auto;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: var(--mk-fs-emphasis);
  line-height: 1;
  cursor: pointer;
  padding: 0 2px;
}
.wf-notice__close:hover { opacity: 0.7; }

/* 链路 / 会话视图切换（与筛选条同一行：不再留 10px 下边距，否则胶囊比右侧
   排序/搜索高 6px，整条工具条读起来是错位的） */
.wf-mode {
  margin-bottom: 0;
}/* 链路概要卡 */
/* 链路概要卡：KPI 格栅同族（原型 .kpi 231-234：标签 + 等宽数字 + faint 小字），
   单行等分格，`<b>` 走 emphasis 700 + tabular-nums */
.wf-summary {
  display: flex;
  align-items: stretch;
  gap: 0;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-surface);
  overflow: hidden;
}
.wf-summary__item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: 10px 22px;
  min-width: 96px;
  /* 读数格吃满整条：此前固定内容宽 + 左对齐，1920 档右侧留下近千像素空白，
     看起来像卡片画到一半断了。 */
  flex: 1 1 auto;
  border-right: 1px solid var(--mk-line);
}
.wf-summary__item:last-child { border-right: none; }
.wf-summary__item b { font-size: var(--mk-fs-emphasis); font-weight: 700; color: var(--mk-ink); font-variant-numeric: tabular-nums; }
.wf-summary__item span { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.wf-summary__item--bad b { color: var(--mk-red); }
/* 无 LLM 调用链路的替代说明（取代 Token / 成本 / 模型三格空读数）：与读数同栏居中，
   固定在读数格之后，不参与等分（读数格吃满其余宽度） */
.wf-summary__note { align-self: center; flex: 0 0 auto; margin-left: 18px; margin-right: 18px; color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.wf-summary__models { flex: 1; align-items: flex-start; justify-content: center; min-width: 150px; }
.wf-summary__models b {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
/* 行首起点偏移（与 Skill 名同列，等宽小字贴列右缘）：同链路同名 Skill 靠它区分是哪一次调用 */
.wf-row__start { margin-left: auto; font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; }
.wf-tracepick__count { font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; }
/* 卡头语法分组：左组吃剩余宽度（窄屏可折行），右组贴右缘不参与折行 */
.wf-tracepick__left { display: flex; align-items: center; gap: 10px; flex: 1 1 420px; min-width: 0; flex-wrap: wrap; }
.wf-tracepick__right { display: flex; align-items: center; gap: 10px; flex: 0 0 auto; margin-left: auto; }
.wf-tracepick__search {
  width: 120px;
  padding: 6px 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface);
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  outline: none;
}
/* 输入族统一：蓝边 + ring 是唯一一圈（此前只有描边变色，靠全局 outline 补光圈，
   键盘聚焦会叠成双环）。 */
.wf-tracepick__search:focus { outline: none; border-color: var(--mk-blue); box-shadow: var(--mk-focus-ring); }
/* 包裹层只限宽，按钮视觉由 MkSelect 承担（2026-10-27 自绘下拉）。
   max-width 320 收紧曾把「23:59:49 · 2 span · 20.1s · …1…」截到只剩一个 1 字
   （2026-10-31 三轮评审）：放宽到 460 容纳完整 traceLabel，窄屏仍可被压缩 */
.wf-tracepick__select {
  max-width: 460px;
  min-width: 240px;
}

.wf-ruler {
  display: grid;
  grid-template-columns: 280px 1fr;
  /* F9：与 .wf-row__main 同 gap（12px），刻度轨道起始与瀑布轨道一致；
     轨道宽度由 syncRulerTrack() 按首行实测值设置（行尾列 auto 宽度不定） */
  gap: 12px;
  align-items: center;
  /* 表头与数据行对齐：.wf-row__main 有 padding 10px 16px，表头需一致，否则时间刻度条与瀑布轨道错位（4K 放大后肉眼可见） */
  padding: 10px 16px;
  border-bottom: 1px solid var(--mk-line);
  background: var(--mk-surface);
}
.wf-ruler__label {
  padding: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--mk-faint);
}
.wf-ruler__track { position: relative; height: 26px; }
.wf-ruler__tick {
  position: absolute;
  top: 4px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  font-family: var(--mk-mono);
  transform: translateX(-50%);
  /* 末位刻度贴近右缘，禁换行（2026-10-31 三轮评审：「20s」被挤成竖排三行） */
  white-space: nowrap;
}
/* 末刻度右对齐：只给「本来就在量程末端」的刻度（居中定位会让标签跨出右缘一半）；
   中间刻度即使排在最后也按真实位置居中。判定见 tickEdge() */
.wf-ruler__tick--edge {
  /* 边缘刻度不再由内联 left 定位（模板对它不写 left），因此无需 !important 覆盖内联样式 */
  right: 0;
  transform: none;
}
.wf-ruler__tick::before {
  content: '';
  position: absolute;
  left: 50%;
  top: 12px;
  width: 1px;
  height: 6px;
  background: var(--mk-line);
}

/* 行分隔与悬停：原型 .tbl tbody tr（265-267）：发丝线分隔 + surface-2 悬停，
   单元格内边距 10px 16px = 原型 .tbl td（261）。数字列一律等宽。 */
.wf-row { border-bottom: 1px solid var(--mk-graph-row-line); }
.wf-row:last-of-type { border-bottom: none; }
.wf-row--open { background: var(--mk-graph-row-open-bg); }
.wf-row--err { background: color-mix(in srgb, var(--mk-red) 5%, transparent); }
.wf-row--err.wf-row--open { background: color-mix(in srgb, var(--mk-red) 8%, transparent); }
.wf-row__main {
  display: grid;
  /* 尾列 minmax(0,auto)：行尾事实过多时可收缩换行，而不是把卡片撑出横滚 */
  grid-template-columns: 280px minmax(0, 1fr) minmax(0, auto);
  gap: 12px;
  align-items: center;
  width: 100%;
  min-width: 0;
  padding: 10px 16px;
  border: 0;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.wf-row__main:hover { background: var(--mk-graph-row-hover-bg); }
.wf-row--err .wf-row__main:hover { background: color-mix(in srgb, var(--mk-red) 8%, transparent); }

.wf-row__stage {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.wf-row__stage-body {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.wf-row__stage-name {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wf-row__stage-id {
  font-size: var(--mk-fs-micro);
  /* 次要但仍是「哪一次调用」的识别键：暗色下 faint 在行底上偏低，升一档到 muted */
  color: var(--mk-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wf-row__kind {
  padding: 1px 6px;
  border-radius: var(--mk-radius-xs);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  flex-shrink: 0;
}
.wf-row__kind--flow { background: var(--mk-blue-bg); color: var(--mk-blue-text); }
.wf-row__kind--call { background: var(--mk-graph-tag-bg); color: var(--mk-muted); }

.wf-row__track {
  position: relative;
  height: 20px;
  background: var(--mk-graph-track-bg);
  border-radius: var(--mk-radius-sm);
  overflow: hidden;
}
.wf-row__bar {
  position: absolute;
  top: 3px;
  bottom: 3px;
  border-radius: var(--mk-radius-xs);
  display: flex;
  align-items: center;
  padding: 0 6px;
  min-width: 4px;
}
.wf-row__bar--ok { background: linear-gradient(90deg, var(--mk-graph-bar-ok-a), var(--mk-graph-bar-ok-b)); }
.wf-row__bar--warn { background: linear-gradient(90deg, var(--mk-graph-bar-warn-a), var(--mk-graph-bar-warn-b)); }
.wf-row__bar--err { background: linear-gradient(90deg, var(--mk-graph-bar-err-a), var(--mk-graph-bar-err-b)); }

/* 耗时/网关/错误码等尾部数字：等宽数字（原型 .tbl 等宽口径 + .feedrow__time mono） */
.wf-row__dur {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.wf-row__arrow { font-size: var(--mk-fs-micro); color: var(--mk-faint); transition: transform 0.15s ease; }
.wf-row--open .wf-row__arrow { transform: rotate(90deg); }
.wf-row__gw {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  background: var(--mk-graph-fact-bg);
  border-radius: var(--mk-radius-xs);
  padding: 1px 6px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.wf-row__tail { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; justify-content: flex-end; min-width: 0; }
.wf-row__errcode {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-graph-err-ink);
  background: color-mix(in srgb, var(--mk-red) 10%, transparent);
  border-radius: var(--mk-radius-xs);
  padding: 1px 6px;
  white-space: nowrap;
}
.wf-row__drift {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-amber);
  background: color-mix(in srgb, var(--mk-amber) 12%, transparent);
  border-radius: var(--mk-radius-xs);
  padding: 1px 6px;
  white-space: nowrap;
}

/* 展开：事实区 / Prompt 契约 / 重试时间线 */
.wf-facts { display: flex; gap: 8px; flex-wrap: wrap; }
.wf-fact {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  background: var(--mk-graph-fact-bg);
  border-radius: var(--mk-radius-xs);
  padding: 2px 8px;
}
.wf-fact--bad { color: var(--mk-graph-err-ink); background: color-mix(in srgb, var(--mk-red) 10%, transparent); }
.wf-fact--warn { color: var(--mk-amber); background: color-mix(in srgb, var(--mk-amber) 12%, transparent); font-weight: 700; }
.wf-prompt {
  border-left: 3px solid color-mix(in srgb, var(--mk-amber) 40%, transparent);
  padding-left: 10px;
  display: grid;
  gap: 6px;
}
.wf-prompt__meta { display: flex; gap: 12px; flex-wrap: wrap; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.wf-prompt__drift { color: var(--mk-amber); font-weight: 700; }
.wf-attempts { display: grid; gap: 6px; }
.wf-attempt {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  border: 1px solid var(--mk-line);
  border-left: 3px solid var(--mk-green);
  border-radius: var(--mk-radius-sm);
  padding: 7px 10px;
  background: var(--mk-graph-attempt-bg);
}
.wf-attempt--fail { border-left-color: var(--mk-red); background: var(--mk-graph-attempt-fail-bg); }
.wf-attempt--retry { border-left-color: var(--mk-amber); }
.wf-attempt__no { font-family: var(--mk-mono); font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-muted); }
.wf-attempt__retry { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-amber); }
.wf-attempt__meta { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.wf-attempt__dur { margin-left: auto; font-size: var(--mk-fs-micro); color: var(--mk-muted); }

.wf-row__detail { padding: 4px 16px 12px 16px; display: grid; gap: 10px; }
.wf-row__detail-grid {
  display: grid;
  grid-template-columns: 1fr 1.4fr auto;
  gap: 12px;
  align-items: start;
}
.wf-detail-label {
  display: block;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.05em;
  color: var(--mk-faint);
  margin-bottom: 3px;
}
.wf-payload {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--mk-radius-sm);
  background: var(--mk-code-bg);
  color: var(--mk-code-fg);
  font: 11px/1.6 var(--mk-mono);
  overflow: auto;
  max-height: 200px;
  white-space: pre-wrap;
  word-break: break-all;
}
.wf-row__detail-actions { display: flex; justify-content: flex-end; }

.wf-verdict {
  margin: 12px 16px 14px;
  padding: 12px 14px;
  border-radius: var(--mk-radius-xl);
  border: 1px solid color-mix(in srgb, var(--mk-red) 24%, transparent);
  background: var(--mk-graph-verdict-bg);
  display: grid;
  gap: 4px;
}
.wf-verdict strong { font-size: var(--mk-fs-micro); color: var(--mk-red); }
.wf-verdict p { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.6; }

/* 窄屏：左列 280 → 180，阶段名已有 ellipsis 兜底 */
@media (max-width: 860px) {
  .wf-ruler { grid-template-columns: 180px 1fr; gap: 8px; }
  .wf-row__main { grid-template-columns: 180px 1fr auto; gap: 8px; }
}

/* ========== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大；zoom 档 ≥2800px→1.15、≥3600px→1.3） ========== */
@media (min-width: 2000px) {
  .wf-tracepick__count { font-size: var(--mk-fs-micro); }
  .wf-tracepick__search { font-size: var(--mk-fs-micro); padding: 8px 12px; width: 150px; }
  .wf-tracepick__select { max-width: 380px; }
  .wf-ruler { grid-template-columns: 340px 1fr; padding: 10px 16px; }
  .wf-ruler__label { font-size: var(--mk-fs-micro); }
  .wf-row__main { grid-template-columns: 340px 1fr auto; }
  .wf-row__stage-name { font-size: var(--mk-fs-micro); }
  .wf-row__stage-id { font-size: var(--mk-fs-micro); }
  .wf-row__dur { font-size: var(--mk-fs-micro); }
  .wf-detail-label { font-size: var(--mk-fs-micro); }
  .wf-payload { font-size: var(--mk-fs-micro); }
  .wf-verdict strong { font-size: var(--mk-fs-body); }
  .wf-verdict p { font-size: var(--mk-fs-body); }
}
@media (min-width: 2800px) {
  /* zoom 1.15 档：字号沿用 2000px 档 */
  .wf-tracepick__count { font-size: var(--mk-fs-micro); }
  .wf-tracepick__search { font-size: var(--mk-fs-micro); padding: 10px 14px; width: 180px; }
  .wf-tracepick__select { max-width: 460px; }
  .wf-ruler { grid-template-columns: 400px 1fr; padding: 10px 16px; }
  .wf-ruler__label { font-size: var(--mk-fs-micro); }
  .wf-row__main { grid-template-columns: 400px 1fr auto; }
  .wf-row__stage-name { font-size: var(--mk-fs-micro); }
  .wf-row__stage-id { font-size: var(--mk-fs-micro); }
  .wf-row__dur { font-size: var(--mk-fs-micro); }
  .wf-detail-label { font-size: var(--mk-fs-micro); }
  .wf-payload { font-size: var(--mk-fs-micro); }
  .wf-verdict strong { font-size: var(--mk-fs-body); }
  .wf-verdict p { font-size: var(--mk-fs-body); }
}
@media (min-width: 3600px) {
  /* 4K 分辨率（zoom 1.3 档）：字号继续放大 */
  .wf-ruler { grid-template-columns: 460px 1fr; padding: 10px 16px; }
  .wf-ruler__label { font-size: var(--mk-fs-body); }
  .wf-row__main { grid-template-columns: 460px 1fr auto; }
  .wf-row__stage-name { font-size: var(--mk-fs-emphasis); }
  .wf-row__stage-id { font-size: var(--mk-fs-micro); }
  .wf-row__dur { font-size: var(--mk-fs-body); }
  .wf-tracepick__search { font-size: var(--mk-fs-body); padding: 12px 16px; width: 210px; }
  .wf-tracepick__select { max-width: 540px; }
  .wf-detail-label { font-size: var(--mk-fs-body); }
  .wf-payload { font-size: var(--mk-fs-body); }
  .wf-verdict strong { font-size: var(--mk-fs-emphasis); }
  .wf-verdict p { font-size: var(--mk-fs-emphasis); }
}

/* ================= 暗色模式（D1 补完）：Trace 链路 ================= */
html[data-theme='dark'] {
  .wf-row--open { background: var(--mk-graph-row-open-bg); }
  .wf-row__main:hover { background: var(--mk-graph-row-hover-bg); }
  .wf-row__kind--flow { background: var(--mk-blue-bg); color: var(--mk-graph-blue-kind-ink); }
  .wf-row__kind--call { background: var(--mk-graph-tag-bg); color: var(--mk-muted); }
  .wf-attempt--fail { background: var(--mk-graph-attempt-fail-bg); border-left-color: var(--mk-red); }
  .wf-payload { background: var(--mk-bg); border-color: var(--mk-graph-line); color: var(--mk-pre-fg); }
  .wf-summary, .wf-detail { background: var(--mk-graph-summary-bg); border-color: var(--mk-graph-line); }
  /* 补漏：分隔线/轨道/标签/结论条（此前硬编码浅色在暗色下残留） */
  .wf-row { border-bottom-color: var(--mk-graph-row-line); }
  .wf-row__track, .wf-row__gw, .wf-fact { background: var(--mk-graph-fact-bg); }
  .wf-verdict { background: var(--mk-graph-verdict-bg); border-color: color-mix(in srgb, var(--mk-red) 32%, transparent); }
  .wf-notice { background: var(--mk-graph-notice-bg); border-color: var(--mk-graph-notice-line); }
}
</style>
