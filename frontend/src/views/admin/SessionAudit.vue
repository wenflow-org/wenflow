<template>
  <!-- 会话评审报告（2026-11-22 UX 走查 P2.1）：裁判/角色审计 API 在 2026-09-27 拆出独立
       挂载面（POST /api/admin/session-audits/sessions/:id/evaluations）后一直只有 API 没有
       页面——报告落在 virtual_sessions 的 blackbox JSON 里，管理台没有任何一处能看。本页
       补上消费端：粘贴/深链一个已结束的黑盒运行会话，生成并阅读双评估报告。只读页面，
       不提供删除/重跑实验等危险动作。 -->
  <div class="sa mk-page mk-page--fill" :class="{ 'sa--batch-open': selected.size || batchRunning }">
    <MkPageHead title="会话评审报告">
      <!-- 画像运行行带来的深链（?fromProfile=<id>）补返回入口：本页是一级场景，
           画像页跳来后 subPage 已被场景切换清掉，壳层面包屑回不去——没有这个按钮
           「画像 → 评审报告」只能靠浏览器后退（2026-11-22 审计 P2）。
           2026-12-11：报告打开后补「返回最近会话」；点列表进入的会话会写进 URL，
           浏览器后退也能回到列表，而不是跳出本页。 -->
      <template #actions>
        <button v-if="hasReport" type="button" class="mk-btn mk-btn--sm" @click="backToRecent">返回最近会话</button>
        <button v-if="fromProfileId" type="button" class="mk-btn mk-btn--sm" @click="goBackToProfile">返回画像</button>
      </template>
    </MkPageHead>

    <!-- 查询卡：会话 ID 输入 + 生成按钮。深链 ?session= 预填并先给生成确认（画像页运行记录
         「评审报告」入口落点）——评审是 1–4 分钟的模型调用，不能点进来就静默开跑。
         同一会话重复生成由后端按报告指纹复用（不重复调用模型）。 -->
    <div class="mk-card sa-query">
      <div class="sa-query__row">
        <input
          v-model="sessionInput"
          class="mk-field__input sa-query__input mono"
          placeholder="粘贴虚拟学习者会话 ID"
          aria-label="会话 ID"
          :disabled="generating"
          @input="pendingAudit = null"
          @keydown.enter="generate"
        />
        <button
          type="button"
          class="mk-btn mk-btn--primary"
          :disabled="generating || !sessionIdTrimmed"
          title="只有已结束的自动化模拟会话可以评审。同一会话重复生成会返回已有报告，不会重复消耗模型调用。"
          @click="generate"
        >{{ generating ? '生成中…' : (hasReport ? '重新生成' : '生成评审报告') }}</button>
      </div>
      <span v-if="reportedSessionId" class="sa-query__sid mono" :title="reportedSessionId">会话 {{ shortId(reportedSessionId) }}</span>
    </div>

    <!-- 生成确认（2026-12-11 用户走查「点进去就生成，没有提示」）：
         从最近会话或画像深链进来只预填，先说明耗时与复用规则，等用户按「开始生成」。 -->
    <div v-if="pendingAudit && !generating && !checkingExisting" class="mk-card sa-confirm" role="status">
      <div class="sa-confirm__body">
        <strong>准备生成评审报告</strong>
        <p>
          会话 {{ shortId(pendingAudit.id) }}<template v-if="pendingAudit.profileName"> · {{ pendingAudit.profileName }}</template>。裁判终局评审与角色保真审计通常需要 1–4 分钟；同一会话已有报告时会直接复用，不重复调用模型。
        </p>
        <p class="sa-confirm__note">生成期间可以离开页面，任务会在后台继续；完成后回「最近可评审的会话」即可打开。</p>
      </div>
      <div class="sa-confirm__actions">
        <button type="button" class="mk-btn mk-btn--primary mk-btn--sm" @click="confirmPendingAudit">开始生成</button>
        <button type="button" class="mk-btn mk-btn--sm" @click="dismissPendingAudit">取消</button>
      </div>
    </div>

    <!-- 失败条（R2：有输入保留输入，重试就地发起，不清空；已有报告时与报告并存，不藏内容） -->
    <div v-if="error" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg">{{ error }}</span>
      <button type="button" class="mk-alert__btn" :disabled="generating" @click="generate">{{ generating ? '生成中…' : '重试' }}</button>
    </div>

    <!-- 首次生成中的加载态 -->
    <div v-if="generating && !hasReport" class="mk-card sa-pending">
      <MkLoading text="正在生成评审报告，通常需要一两分钟…" />
    </div>

    <!-- 空态紧跟表单（2026-11-26 管理端手机走查 AM-08）：此前带 min，
         空态按 --mk-empty-min-h 铺满视口并垂直居中——桌面与手机都在表单下方留出近 930px 空白，
         首屏看不到任何结果反馈。这一页不需要「垫满一屏」，内容跟着表单走。 -->
    <!-- 空态改成「最近可评审的会话」入口（2026-12-10）：此前只有粘贴框，没有会话 ID 的人
         打开这页无从下手。列表 = 已终止的黑盒运行（裁判硬性要求），带报告去重标记。 -->
    <div v-else-if="!hasReport && !generating && !pendingAudit" class="mk-card sa-recent">
      <div class="mk-card__head sa-recent__head">
        <h3 class="mk-card__title">最近可评审的会话</h3>
        <div class="sa-recent__head-actions">
          <!-- 2026-12-12 用户「全选、筛选，设计的太独特了」：原先卡头只有「刷新」，
               批量入口是一条悬浮的 checkbox + 按钮，列表里「已有报告 / 未生成」混排却没法筛。
               现在筛选回到卡头（按报告状态，带计数），批量动作收进全站统一的底部批量条。
               2026-12-13 用户「顶部都又刷新了，这里刷新干嘛」：卡内刷新钮撤除，
               列表改由顶栏固定刷新广播（watch liveRefreshSeq）与回到前台时重拉。 -->
          <MkPillSelect
            :model-value="recentFilter"
            label="状态"
            :options="recentFilterOptions"
            aria-label="按报告状态筛选"
            :active="recentFilter !== 'all'"
            @update:model-value="onRecentFilter"
          />
        </div>
      </div>
      <!-- 中断续跑（2026-12-10）：批量进行中切走/刷新页面，前端进度会丢；队列落在
           localStorage，回来给一条「已跑 x/N、还剩 y」的续跑入口。 -->
      <div v-if="storedBatch && pendingResume > 0 && !batchRunning" class="sa-recent__resume" role="status">
        <span>
          上次批量生成未完成：已完成 {{ storedBatch.done.length }}/{{ storedBatch.ids.length }}<template v-if="storedBatch.failed.length"> · 失败 {{ storedBatch.failed.length }}</template>，还剩 {{ pendingResume }} 条。
        </span>
        <button type="button" class="mk-btn mk-btn--sm" @click="resumeBatch">继续未完成</button>
        <button type="button" class="mk-btn mk-btn--sm" @click="dismissResume">忽略</button>
      </div>
      <MkLoading v-if="recentLoading && !recent.length" text="加载最近会话…" />
      <p v-else-if="!filteredRecent.length && recent.length" class="mk-empty mk-empty--line">
        当前筛选没有可评审的会话。
        <button type="button" class="mk-link" @click="recentFilter = 'all'">看全部</button>
      </p>
      <ul v-else-if="filteredRecent.length" class="sa-recent__list">
        <li v-for="s in filteredRecent" :key="s.id" class="sa-recent__item">
          <input
            v-if="canPick(s)"
            type="checkbox"
            class="sa-recent__check"
            :checked="selected.has(s.id)"
            :disabled="batchRunning"
            :aria-label="`选择 ${s.profileName} 的会话`"
            @change="toggleSelect(s.id)"
          />
          <span v-else class="sa-recent__check-gap" aria-hidden="true"></span>
          <button type="button" class="sa-recent__row" :title="`${s.id} · 生成或打开评审报告`" :disabled="batchRunning" @click="openRecent(s)">
            <span class="sa-recent__identity">
              <span class="sa-recent__name">{{ s.profileName }}</span>
              <span class="sa-recent__meta">
                <span class="sa-recent__sid mono">{{ shortId(s.id) }}</span>
                <span class="sa-recent__dot" aria-hidden="true">·</span>
                <span class="sa-recent__time">{{ timeAgo(s.completedAt || s.createdAt) }}</span>
              </span>
            </span>
            <span class="mk-badge mk-badge--sm" :class="badgeTone(s)">{{ badgeText(s) }}</span>
          </button>
        </li>
      </ul>
      <MkEmptyState
        v-else
        title="还没有可评审的会话"
        :description="recentError || '只有已结束的自动化模拟会话可以生成评审报告；快速模拟模式暂不支持。也可以直接粘贴会话 ID。'"
        action-text="前往虚拟学习者"
        @action="router.push('/admin/virtual-learners')"
      />
    </div>

    <!-- 批量条（2026-12-12）：改用全站统一的 .mk-batchbar（底部浮起命令栏），
         只在「已选 ≥1」时出现；全选/取消选择都是文字链，主操作一颗蓝按钮。
         此前是一条常驻的 checkbox + 灰按钮，勾选前就占着一行，和站内任何批量入口都不同款。 -->
    <div
      v-if="!hasReport && !generating && !pendingAudit && (selected.size || batchRunning)"
      class="mk-batchbar"
      role="region"
      aria-label="批量生成评审报告"
    >
      <!-- 确认也在条内完成（2026-12-12）：批量动作在视口底部，内联确认若留在卡顶，
           点了「生成选中」会像没反应。确认态把整条换成「说明 + 开始生成 + 取消」。 -->
      <template v-if="confirmBatch && !batchRunning">
        <span class="sa-batchbar__confirm">
          将依次生成 {{ selected.size }} 条报告：单条约 1–4 分钟，期间请保持页面打开；已有报告的会话不会被重跑。
        </span>
        <span class="mk-batchbar__sep" aria-hidden="true"></span>
        <button type="button" class="mk-btn mk-btn--primary mk-btn--sm" @click="runBatch">开始生成</button>
        <button type="button" class="mk-btn mk-btn--sm" @click="confirmBatch = false">取消</button>
      </template>
      <template v-else-if="!batchRunning">
        <span class="mk-batchbar__count">已选 {{ selected.size }} 条</span>
        <button type="button" class="mk-link" @click="toggleAll">
          {{ allSelected ? '取消全选' : `全选未生成（${selectableRows.length}）` }}
        </button>
        <button type="button" class="mk-link mk-batchbar__cancel" @click="clearSelection">取消选择</button>
        <span class="mk-batchbar__sep" aria-hidden="true"></span>
        <button type="button" class="mk-btn mk-btn--primary mk-btn--sm" @click="confirmBatch = true">
          生成选中 ({{ selected.size }})
        </button>
      </template>
      <template v-else>
        <span class="sa-recent__progress">
          已完成 {{ batchDone }}/{{ batchIds.length }}<template v-if="batchFailed"> · 失败 {{ batchFailed }}</template>
        </span>
        <span class="mk-batchbar__sep" aria-hidden="true"></span>
        <button type="button" class="mk-btn mk-btn--sm" :disabled="stopRequested" @click="stopRequested = true">
          {{ stopRequested ? '将在当前条后停止…' : '停止后续' }}
        </button>
      </template>
    </div>

    <!-- 双报告：platform=裁判终局评审，actor=角色保真审计。两份报告同一渲染模型，逐卡输出。
         2026-12-11 重设计：维度读数改成 4 列，发现/建议/证据改成互相留白的卡片。
         同日二轮走查：外层不再限宽 1120，随控制台内容区铺满（与运营中心等一级场景同版式）。 -->
    <template v-else-if="hasReport">
      <div class="sa-report-stack">
      <section v-for="view in reportViews" :key="view.key" class="mk-card sa-report">
        <div class="mk-card__head">
          <h3 class="mk-card__title">{{ view.title }}</h3>
          <span v-if="view.meta" class="mk-card__meta sa-report__meta" :title="view.meta">{{ view.meta }}</span>
        </div>

        <!-- 结论区：左边裁决 + 总分（总分只此一处），右边各维度读数与 0-100 刻度条。
             2026-12-10：原「总分」同时出现在结论行和第一格读数里，两块并排复读；
             读数条也贴着卡片左缘，整卡内容没有内衬。现在统一收进 16px 内衬的结论区。 -->
        <div class="sa-summary">
          <div class="sa-summary__lead">
            <span class="mk-badge mk-badge--sm" :class="view.verdictTone">{{ view.verdictLabel }}</span>
            <div class="sa-total">
              <span class="sa-total__label">{{ view.verdictKey === 'inconclusive' ? '参考总分' : '总分' }}</span> <span class="sa-total__value" :class="{ 'sa-total__value--none': view.overall == null }">{{ view.overall ?? '—' }}</span>
              <span v-if="view.overall != null" class="sa-total__scale">/ 100</span>
              <!-- 2026-12-12 走查：裁决「证据不足，无法判定」与一个 89 分并排，读者只会记住 89。
                   分数保留（模型自评仍有排查价值），但标明仅供参考，不用于排序/结案。 -->
              <span
                v-if="view.verdictKey === 'inconclusive' && view.overall != null"
                class="sa-total__note"
                title="裁决为证据不足，无法判定；该分数是模型自评参考，不建议据此排序或结案"
              >仅供参考</span>
            </div>
          </div>
          <div v-if="view.scoreRows.length" class="sa-scores">
            <div v-for="row in view.scoreRows" :key="row.key" class="sa-score">
              <span class="sa-score__label" :title="row.label">{{ row.label }}</span>
              <span class="sa-score__value" :class="{ 'sa-score__value--none': row.value == null }" :title="row.value == null ? '该维度未在报告中给出评分' : undefined">{{ row.value == null ? '—' : row.value }}</span>
              <!-- 缺分维度不画刻度：整条灰轨会被读成 0 分，只保留「—」与 title 说明 -->
              <span v-if="row.value != null" class="sa-score__track" aria-hidden="true">
                <i :style="{ width: scoreWidth(row.value) + '%' }"></i>
              </span>
            </div>
          </div>
          <p v-else class="sa-section-empty">{{ view.emptyNote }}</p>
        </div>

        <!-- 完整性诊断：证据不足时如实列出原因（缺证据 / 缺分 / 悬空引用 / 维度缺实质证据），
             不把 inconclusive 藏成普通低分 -->
        <div v-if="view.integrityReasons.length" class="sa-integrity">
          <div class="mk-alert mk-alert--row" role="alert">
            <span class="mk-alert__msg">这份报告证据不完整：{{ view.integrityReasons.join('；') }}</span>
          </div>
        </div>

        <!-- 折叠区统一用「▸ + 标题 + 数量」的行头：整行可点、有 hover 反馈，
             数量独立成弱描边计数，收起时也能判断有没有内容。 -->
        <details class="sa-block" :open="view.findings.length > 0">
          <summary class="sa-block__summary">
            <span class="sa-block__title">发现的问题</span>
            <span class="sa-block__count">{{ view.findings.length }}</span>
          </summary>
          <div class="sa-block__body">
            <p v-if="!view.findings.length" class="sa-section-empty">没有记录到问题</p>
            <div v-else class="sa-finding-list">
              <div v-for="f in view.findings" :key="f.code" class="sa-finding" :class="`sa-finding--${f.severityKey}`">
                <div class="sa-finding__head">
                  <span class="mk-badge mk-badge--sm" :class="f.severityTone">{{ f.severityLabel }}</span>
                  <span class="sa-finding__cat">{{ f.categoryLabel }}</span>
                  <strong class="sa-finding__title">{{ f.title }}</strong>
                  <span v-if="f.evidenceText" class="sa-finding__refs mono">{{ f.evidenceText }}</span>
                </div>
                <p class="sa-finding__detail">{{ f.detail }}</p>
              </div>
            </div>
          </div>
        </details>

        <details class="sa-block" :open="view.recommendations.length > 0">
          <summary class="sa-block__summary">
            <span class="sa-block__title">改进建议</span>
            <span class="sa-block__count">{{ view.recommendations.length }}</span>
          </summary>
          <div class="sa-block__body">
            <p v-if="!view.recommendations.length" class="sa-section-empty">没有改进建议</p>
            <div v-else class="sa-rec-list">
              <div v-for="r in view.recommendations" :key="r.action" class="sa-rec">
                <div class="sa-rec__head">
                  <span class="mk-badge mk-badge--sm mk-badge--info">{{ r.priority }}</span>
                  <strong class="sa-rec__action">{{ r.action }}</strong>
                  <span v-if="r.findingText" class="sa-rec__refs mono">{{ r.findingText }}</span>
                </div>
                <p class="sa-rec__why">{{ r.rationale }}</p>
              </div>
            </div>
          </div>
        </details>

        <details class="sa-block">
          <summary class="sa-block__summary">
            <span class="sa-block__title">证据明细</span>
            <span class="sa-block__count">{{ view.evidence.length }}</span>
          </summary>
          <div class="sa-block__body">
            <p v-if="!view.evidence.length" class="sa-section-empty">这份报告没有附证据</p>
            <div v-else class="sa-ev-list">
              <div v-for="ev in view.evidence" :key="ev.id" class="sa-ev">
                <div class="sa-ev__head">
                  <span class="sa-ev__id mono">{{ ev.id }}</span>
                  <span class="mk-badge mk-badge--sm mk-badge--muted">{{ ev.sourceLabel }}</span>
                  <span v-if="ev.indexText" class="sa-ev__loc mono">{{ ev.indexText }}</span>
                  <span v-if="ev.whenText" class="sa-ev__time">{{ ev.whenText }}</span>
                </div>
                <p v-if="ev.path" class="sa-ev__path mono">{{ ev.path }}</p>
                <p class="sa-ev__reading">{{ ev.interpretation }}</p>
                <blockquote v-if="ev.excerpt" class="sa-ev__excerpt">{{ ev.excerpt }}</blockquote>
              </div>
            </div>
          </div>
        </details>
      </section>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { adminSessionAuditsApi } from '@/api/adminApi'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import type { FilterOption } from '@/components/mk/adminFilterSelect'
import { errMsg, shortId, timeAgo, liveRefreshSeq } from './live'
import { detailPathOf } from './admin-shell/detailPaths'
import { localStorageSafe } from '@/utils/storage'

/* ===== 报告数据形状（与后端 referee/actorAudit 落库记录对齐；字段可能缺省，读取全部宽容） ===== */
interface ReportIntegrity {
  valid?: boolean
  missingEvidence?: boolean
  missingScores?: string[]
  danglingEvidenceRefs?: string[]
  danglingFindingCodes?: string[]
  missingDimensionEvidence?: string[]
}
interface ReportFinding {
  code: string
  severity?: string
  category?: string
  title?: string
  detail?: string
  evidenceIds?: string[]
}
interface ReportRecommendation {
  priority?: string
  action?: string
  rationale?: string
  findingCodes?: string[]
}
interface ReportEvidence {
  id: string
  source?: string
  index?: number | null
  path?: string
  timestamp?: string | null
  excerpt?: string
  interpretation?: string
}
interface ReportPayload {
  verdict?: string
  integrity?: ReportIntegrity
  scores?: Record<string, number | null>
  findings?: ReportFinding[]
  recommendations?: ReportRecommendation[]
  evidence?: ReportEvidence[]
}
interface ReportRecord {
  evaluatedAt?: string
  reused?: boolean
  evaluator?: { model?: string | null; providerId?: string | null }
  report?: ReportPayload | null
}

const route = useRoute()
const router = useRouter()
/** 画像页带来的来源（?fromProfile=<profileId>）：存在时页头给「返回画像」 */
const fromProfileId = computed(() => (typeof route.query.fromProfile === 'string' ? route.query.fromProfile : ''))
function goBackToProfile(): void {
  void router.push({ path: detailPathOf('virtual-learners', 'virtual', fromProfileId.value) })
}
/** 最近可评审的会话（空态列表）：失败不阻断页面，粘贴框仍可用 */
interface AuditSession {
  id: string
  profileId: string
  profileName: string
  status: string
  createdAt: string
  completedAt: string | null
  hasReferee: boolean
  hasActor: boolean
}
const recent = ref<AuditSession[]>([])
const recentLoading = ref(false)
/** 报告状态筛选（2026-12-12）：列表里「已有报告 / 未生成」混排，此前只能靠肉眼找；
 *  选项带计数，筛到「已有报告」时不会出现勾选框。 */
type RecentFilter = 'all' | 'pending' | 'done'
const recentFilter = ref<RecentFilter>('all')
const filteredRecent = computed(() => recent.value.filter((s) => {
  if (recentFilter.value === 'pending') return !s.hasReferee && !s.hasActor
  if (recentFilter.value === 'done') return !!s.hasReferee || !!s.hasActor
  return true
}))
const recentFilterOptions = computed<FilterOption[]>(() => {
  const pending = recent.value.filter((s) => !s.hasReferee && !s.hasActor).length
  return [
    { value: 'all', label: '全部', count: recent.value.length },
    { value: 'pending', label: '未生成', count: pending },
    { value: 'done', label: '已有报告', count: recent.value.length - pending }
  ]
})
function onRecentFilter(v: string) {
  recentFilter.value = v === 'pending' || v === 'done' ? v : 'all'
  /* 切筛选后把已选集合收窄到可见范围：避免「筛到已有报告，底部还挂着看不见的选中项」 */
  const visible = new Set(selectableRows.value.map((s) => s.id))
  selected.value = new Set([...selected.value].filter((id) => visible.has(id)))
}
/** 待确认的评审对象（2026-12-11）：从列表/深链进来只预填，不静默发起分钟级模型调用 */
interface PendingAudit {
  id: string
  profileName?: string
}
const pendingAudit = ref<PendingAudit | null>(null)
/** 正在查已落库报告：查到就直接进报告，查不到才挂确认卡（避免确认卡闪一下又消失） */
const checkingExisting = ref(false)

/**
 * 已有报告直接打开（2026-12-11 用户走查）：列表徽章/深链只带存在性，报告正文要读一次。
 * 读到就填报告并跳过确认；读不到或接口失败返回 false，由调用方决定是否挂确认卡。
 * 输入在请求期间被改掉时不覆盖当前视图。
 */
async function loadStoredReports(sid: string): Promise<boolean> {
  checkingExisting.value = true
  try {
    const res = await adminSessionAuditsApi.getStoredReports(sid)
    const body = (res.data?.data ?? res.data ?? {}) as { platform?: ReportRecord | null; actor?: ReportRecord | null }
    if (!body.platform && !body.actor) return false
    if (sessionIdTrimmed.value !== sid) return false
    platform.value = body.platform || null
    actor.value = body.actor || null
    reportedSessionId.value = sid
    pendingAudit.value = null
    return true
  } catch {
    return false
  } finally {
    checkingExisting.value = false
  }
}

/** 把选中会话写进 URL（push）：浏览器后退才有「报告 → 列表」这一层，而不是直接跳出本页。 */
function pushSessionQuery(id: string): void {
  const current = typeof route.query.session === 'string' ? route.query.session.trim() : ''
  if (current === id) return
  void router.push({ query: { ...route.query, session: id } })
}
/** 回到列表形 URL：用 replace，避免「列表 → 报告 → 列表」多压一层历史。 */
function removeSessionQuery(): void {
  if (typeof route.query.session !== 'string') return
  const query = { ...route.query }
  delete query.session
  void router.replace({ query })
}
/** 清空当前报告/确认，回到最近会话列表（URL 由调用方决定 push/replace） */
function resetAuditView(): void {
  platform.value = null
  actor.value = null
  reportedSessionId.value = ''
  pendingAudit.value = null
  error.value = ''
  sessionInput.value = ''
  void loadRecent()
}
function backToRecent(): void {
  resetAuditView()
  removeSessionQuery()
}

function requestAudit(
  target: { id: string; profileName?: string },
  options: { checkStored?: boolean; syncUrl?: boolean } = {}
): void {
  const id = String(target.id || '').trim()
  if (!id) return
  // 换了一条会话：先把上一条的报告撤掉，避免确认卡下面还挂着旧报告
  if (reportedSessionId.value && reportedSessionId.value !== id) {
    platform.value = null
    actor.value = null
    reportedSessionId.value = ''
  }
  sessionInput.value = id
  pendingAudit.value = {
    id,
    profileName: target.profileName
  }
  if (options.syncUrl) pushSessionQuery(id)
  // 深链不知道报告存在性：先查一次，有报告就直接进报告
  if (options.checkStored !== false) void loadStoredReports(id)
}
function confirmPendingAudit(): void {
  const pending = pendingAudit.value
  if (!pending) return
  pendingAudit.value = null
  sessionInput.value = pending.id
  void generate()
}
function dismissPendingAudit(): void {
  pendingAudit.value = null
}
/* ===== 批量生成（只对「未生成」条目；串行 + 先确认） ===== */
const selected = ref<Set<string>>(new Set())
const confirmBatch = ref(false)
const batchRunning = ref(false)
const batchIds = ref<string[]>([])
const batchDone = ref(0)
const batchFailed = ref(0)
const batchStatus = ref<Record<string, 'queued' | 'running' | 'done' | 'failed'>>({})
const stopRequested = ref(false)

/* ===== 中断续跑（2026-12-10）：队列落 localStorage =====
   批量是分钟级串行任务，切走页面/刷新时 Vue 状态会没；把「队列 + 已完成 + 失败」存下来，
   回来就能只跑剩下的，而不是从头挑一遍。存储失败（隐私模式）不影响正常批量。 */
const BATCH_STORAGE_KEY = 'wf.audit.batch.v1'
interface StoredBatch {
  ids: string[]
  done: string[]
  failed: string[]
  startedAt: number
}
const storedBatch = ref<StoredBatch | null>(null)
function persistBatch(state: StoredBatch | null): void {
  storedBatch.value = state
  try {
    if (state) localStorageSafe.setItem(BATCH_STORAGE_KEY, JSON.stringify(state))
    else localStorageSafe.removeItem(BATCH_STORAGE_KEY)
  } catch {
    /* 存不下不影响本次跑 */
  }
}
function readStoredBatch(): StoredBatch | null {
  try {
    const raw = localStorageSafe.getItem(BATCH_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as StoredBatch
    if (!Array.isArray(parsed.ids) || !parsed.ids.length) return null
    return {
      ids: parsed.ids,
      done: Array.isArray(parsed.done) ? parsed.done : [],
      failed: Array.isArray(parsed.failed) ? parsed.failed : [],
      startedAt: Number(parsed.startedAt) || 0
    }
  } catch {
    return null
  }
}
const pendingResume = computed(() => {
  const s = storedBatch.value
  if (!s) return 0
  return s.ids.filter((id) => !s.done.includes(id) && !s.failed.includes(id)).length
})
/** 续跑 = 把剩余项放回选择集，仍走一次确认（不隐式开跑） */
function resumeBatch(): void {
  const s = storedBatch.value
  if (!s) return
  selected.value = new Set(s.ids.filter((id) => !s.done.includes(id) && !s.failed.includes(id)))
  confirmBatch.value = true
}
function dismissResume(): void {
  persistBatch(null)
}
/** 可勾选 = 还没有报告（已有报告的会话点开就走复用，不需要批量重跑） */
function canPick(s: AuditSession): boolean {
  return !s.hasReferee && !s.hasActor && batchStatus.value[s.id] !== 'done'
}
const selectableRows = computed(() => filteredRecent.value.filter((s) => canPick(s)))
const allSelected = computed(() => selectableRows.value.length > 0 && selectableRows.value.every((s) => selected.value.has(s.id)))
function toggleSelect(id: string): void {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selected.value = next
}
function toggleAll(): void {
  if (allSelected.value) {
    selected.value = new Set()
    return
  }
  selected.value = new Set(selectableRows.value.map((s) => s.id))
}
/** 批量条「取消选择」：清空选择即收起整条批量条（勾选前不占位，同全站 .mk-batchbar）。 */
function clearSelection(): void {
  selected.value = new Set()
}
function badgeText(s: AuditSession): string {
  const st = batchStatus.value[s.id]
  if (st === 'running') return '生成中…'
  if (st === 'queued') return '排队中'
  if (st === 'failed') return '失败'
  if (st === 'done') return '已完成'
  return s.hasReferee || s.hasActor ? '已有报告' : '未生成'
}
function badgeTone(s: AuditSession): string {
  const st = batchStatus.value[s.id]
  if (st === 'failed') return 'mk-badge--bad'
  if (st === 'running' || st === 'queued') return 'mk-badge--warn'
  if (st === 'done' || s.hasReferee || s.hasActor) return 'mk-badge--ok'
  return 'mk-badge--muted'
}
/** 后台生成轮询：POST 202 后每 2.5s 问一次，直到 done / failed / 超时。 */
const AUDIT_POLL_MS = 2500
const AUDIT_WAIT_MAX_MS = 8 * 60 * 1000
type AuditStartBody = { status?: string; platform?: ReportRecord; actor?: ReportRecord; error?: string | null }

async function waitForAudit(sessionId: string): Promise<void> {
  const startedAt = Date.now()
  for (;;) {
    const res = await adminSessionAuditsApi.getEvaluationStatus(sessionId)
    const body = (res.data?.data ?? {}) as AuditStartBody
    if (body.status === 'done') return
    if (body.status === 'failed') throw new Error(body.error || '评审报告生成失败')
    if (body.status === 'idle') throw new Error('生成任务已中断，请重试')
    if (Date.now() - startedAt > AUDIT_WAIT_MAX_MS) {
      throw new Error('报告仍在生成，请稍后回到「最近可评审的会话」查看')
    }
    await new Promise((resolve) => setTimeout(resolve, AUDIT_POLL_MS))
  }
}

/** 启动一次双评估：已有报告直接返回；后台任务则等到完成（批量与单次共用）。 */
async function ensureAuditReady(sessionId: string): Promise<AuditStartBody> {
  const res = await adminSessionAuditsApi.generateEvaluations(sessionId)
  const body = (res.data?.data ?? res.data ?? {}) as AuditStartBody
  if (body.platform || body.actor) return body
  if (body.status === 'failed') throw new Error(body.error || '评审报告生成失败')
  if (body.status !== 'running') throw new Error('生成任务未启动，请重试')
  await waitForAudit(sessionId)
  return body
}

/** 串行跑：共享租约下并行会互相排队，串行还能让「停止后续」有确定边界。 */
async function runBatch(): Promise<void> {
  const ids = [...selected.value]
  if (!ids.length || batchRunning.value) return
  confirmBatch.value = false
  pendingAudit.value = null
  batchRunning.value = true
  stopRequested.value = false
  batchIds.value = ids
  batchDone.value = 0
  batchFailed.value = 0
  const status: Record<string, 'queued' | 'running' | 'done' | 'failed'> = {}
  for (const id of ids) status[id] = 'queued'
  batchStatus.value = { ...status }
  const stored: StoredBatch = { ids, done: [], failed: [], startedAt: Date.now() }
  persistBatch(stored)
  for (const id of ids) {
    if (stopRequested.value) break
    status[id] = 'running'
    batchStatus.value = { ...status }
    try {
      await ensureAuditReady(id)
      status[id] = 'done'
      stored.done.push(id)
      const row = recent.value.find((x) => x.id === id)
      if (row) row.hasReferee = true
    } catch {
      status[id] = 'failed'
      stored.failed.push(id)
      batchFailed.value += 1
    }
    persistBatch({ ...stored, done: [...stored.done], failed: [...stored.failed] })
    batchStatus.value = { ...status }
    batchDone.value += 1
    selected.value = new Set([...selected.value].filter((x) => x !== id))
  }
  batchRunning.value = false
  selected.value = new Set()
  /* 全部跑完（无中断）→ 清掉队列；被「停止后续」打断 → 留队列给续跑条 */
  if (stored.done.length + stored.failed.length >= ids.length) persistBatch(null)
  await loadRecent()
}
const recentError = ref('')
async function loadRecent(): Promise<void> {
  recentLoading.value = true
  recentError.value = ''
  try {
    const res = await adminSessionAuditsApi.listAuditableSessions(20)
    const body = (res.data?.data ?? res.data ?? {}) as { sessions?: AuditSession[] }
    recent.value = Array.isArray(body.sessions) ? body.sessions : []
  } catch (e) {
    recent.value = []
    recentError.value = `最近会话加载失败：${errMsg(e)}`
  } finally {
    recentLoading.value = false
  }
}
/**
 * 点列表行（2026-12-11 用户走查）：
 * - 已有报告 → 直接读报告进入，不再让用户确认“打开一份已经存在的报告”；
 * - 未生成 → 只预填 + 出确认卡，用户按「开始生成」才发起分钟级模型调用。
 */
function openRecent(s: AuditSession): void {
  const hasReport = s.hasReferee && s.hasActor
  if (hasReport) {
    sessionInput.value = s.id
    pendingAudit.value = null
    pushSessionQuery(s.id)
    void loadStoredReports(s.id).then((loaded) => {
      if (loaded || sessionIdTrimmed.value !== s.id) return
      /* 只读接口暂不可用（旧后端未重启 / 报告读取失败）：列表已明确标了双报告，
         直接走幂等 POST 打开——已有报告后端按 fingerprint 复用，不会再跑模型；
         不让用户对“打开一份已存在的报告”再做一次生成确认。 */
      void generate()
    })
    return
  }
  requestAudit({ id: s.id, profileName: s.profileName }, { checkStored: false, syncUrl: true })
}

const sessionInput = ref('')
const generating = ref(false)
const error = ref('')
const platform = ref<ReportRecord | null>(null)
const actor = ref<ReportRecord | null>(null)
/** 已出报告的会话：页面用「会话 <短 ID>」回显对象，重生成不再造成歧义 */
const reportedSessionId = ref('')
const sessionIdTrimmed = computed(() => sessionInput.value.trim())
const hasReport = computed(() => !!(platform.value || actor.value))

/* ===== 展示标签映射（值全部中文，键为后端枚举；读取端按键查表，缺键回退原值） ===== */
const REFEREE_VERDICTS: Record<string, { label: string; tone: string }> = {
  pass: { label: '通过', tone: 'mk-badge--ok' },
  pass_with_concerns: { label: '通过，有保留意见', tone: 'mk-badge--warn' },
  fail: { label: '不通过', tone: 'mk-badge--bad' },
  inconclusive: { label: '证据不足，无法判定', tone: 'mk-badge--muted' }
}
const ACTOR_VERDICTS: Record<string, { label: string; tone: string }> = {
  credible: { label: '角色可信', tone: 'mk-badge--ok' },
  credible_with_concerns: { label: '角色可信，有保留意见', tone: 'mk-badge--warn' },
  invalid: { label: '角色失真', tone: 'mk-badge--bad' },
  inconclusive: { label: '证据不足，无法判定', tone: 'mk-badge--muted' }
}
const REFEREE_SCORES: Record<string, string> = {
  overall: '总分',
  goalExperience: '目标体验',
  goalUnderstanding: '目标理解',
  pathExperience: '路径体验',
  teachingExperience: '教学体验',
  controlConsistency: '控制一致性',
  boundaryIntegrity: '边界完整性',
  evidenceSufficiency: '证据充分度'
}
const ACTOR_SCORES: Record<string, string> = {
  overall: '总分',
  personaConsistency: '人设一致性',
  storyConsistency: '故事一致性',
  disclosureDiscipline: '信息边界纪律',
  frictionCalibration: '摩擦校准',
  stateContinuity: '状态连续性',
  behaviorPlausibility: '行为合理性',
  evidenceSufficiency: '证据充分度'
}
const SEVERITIES: Record<string, { label: string; tone: string }> = {
  critical: { label: '严重', tone: 'mk-badge--bad' },
  major: { label: '主要', tone: 'mk-badge--warn' },
  minor: { label: '次要', tone: 'mk-badge--muted' },
  info: { label: '提示', tone: 'mk-badge--muted' }
}
const REFEREE_CATEGORIES: Record<string, string> = {
  goal: '目标', path: '路径', teaching: '教学', control: '控制',
  boundary: '边界', completion: '完成', trace: '轨迹', data: '数据'
}
const ACTOR_CATEGORIES: Record<string, string> = {
  persona: '人设', story: '故事', disclosure: '信息边界', friction: '摩擦',
  state: '状态', behavior: '行为', trace: '轨迹'
}
const REFEREE_SOURCES: Record<string, string> = {
  publicTrace: '公开轨迹', refereeTrace: '裁判轨迹', control: '控制回执',
  experimentSummary: '实验摘要', storyMeta: '故事档案', metricCompleteness: '数据完整性'
}
const ACTOR_SOURCES: Record<string, string> = {
  actorProfile: '角色档案', story: '故事', learnerPrivateState: '私有状态',
  publicTrace: '公开轨迹', experimentSummary: '实验摘要'
}

function labelOf(map: Record<string, string>, key: string | undefined | null, fallback: string): string {
  if (!key) return fallback
  return map[key] || key
}

function formatStamp(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('zh-CN', { hour12: false })
}

function recordMeta(record: ReportRecord | null): string {
  if (!record) return ''
  const parts: string[] = []
  const at = formatStamp(record.evaluatedAt)
  if (at) parts.push(`评估于 ${at}`)
  const model = record.evaluator?.model
  if (model) parts.push(`模型 ${model}`)
  if (record.reused) parts.push('复用已有报告')
  return parts.join(' · ')
}

/** 完整性诊断 → 人类可读原因清单（valid 为 true 时为空） */
function integrityReasonsOf(payload: ReportPayload, scoreLabels: Record<string, string>): string[] {
  const integrity = payload.integrity
  if (!integrity || integrity.valid !== false) return []
  const out: string[] = []
  if (integrity.missingEvidence) out.push('没有给出任何证据')
  if (integrity.missingScores?.length) {
    out.push(`缺少评分：${integrity.missingScores.map((k) => labelOf(scoreLabels, k, k)).join('、')}`)
  }
  if (integrity.danglingEvidenceRefs?.length) out.push('有结论引用了不存在的证据编号')
  if (integrity.danglingFindingCodes?.length) out.push('有建议指向不存在的问题编号')
  if (integrity.missingDimensionEvidence?.length) {
    out.push(`缺少实质证据的维度：${integrity.missingDimensionEvidence.map((k) => labelOf(scoreLabels, k, k)).join('、')}`)
  }
  return out
}

/* ===== 双报告统一渲染模型 ===== */
interface ScoreRow { key: string; label: string; value: number | null }
interface ReportView {
  key: 'platform' | 'actor'
  title: string
  meta: string
  verdictKey: string
  verdictLabel: string
  verdictTone: string
  /** 总分单独成块展示（不再在读数条里复读同值） */
  overall: number | null
  integrityReasons: string[]
  scoreRows: ScoreRow[]
  emptyNote: string
  findings: Array<{ code: string; severityKey: string; severityLabel: string; severityTone: string; categoryLabel: string; title: string; detail: string; evidenceText: string }>
  recommendations: Array<{ priority: string; action: string; rationale: string; findingText: string }>
  evidence: Array<{ id: string; sourceLabel: string; indexText: string; whenText: string; path: string; interpretation: string; excerpt: string }>
}

function buildView(
  key: 'platform' | 'actor',
  title: string,
  record: ReportRecord | null,
  verdicts: Record<string, { label: string; tone: string }>,
  scoreLabels: Record<string, string>,
  categoryLabels: Record<string, string>,
  sourceLabels: Record<string, string>,
  emptyNote: string
): ReportView {
  const payload = record?.report || {}
  const scores = payload.scores || {}
  const verdict = verdicts[payload.verdict || ''] || {
    label: payload.verdict || '报告缺失',
    tone: 'mk-badge--muted'
  }
  const scoreRows: ScoreRow[] = Object.keys(scoreLabels)
    .filter((k) => k !== 'overall' && k in scores)
    .map((k) => ({ key: k, label: scoreLabels[k], value: scores[k] ?? null }))
  return {
    key,
    title,
    meta: recordMeta(record),
    verdictKey: payload.verdict || '',
    verdictLabel: verdict.label,
    verdictTone: verdict.tone,
    overall: scores.overall ?? null,
    integrityReasons: integrityReasonsOf(payload, scoreLabels),
    scoreRows,
    emptyNote,
    findings: (payload.findings || []).map((f) => ({
      code: f.code,
      severityKey: f.severity || 'minor',
      severityLabel: SEVERITIES[f.severity || '']?.label || f.severity || '提示',
      severityTone: SEVERITIES[f.severity || '']?.tone || 'mk-badge--muted',
      categoryLabel: labelOf(categoryLabels, f.category, '轨迹'),
      title: f.title || f.code,
      detail: f.detail || '',
      evidenceText: f.evidenceIds?.length ? `涉及证据：${f.evidenceIds.join('、')}` : ''
    })),
    recommendations: (payload.recommendations || []).map((r) => ({
      priority: r.priority || 'P2',
      action: r.action || '',
      rationale: r.rationale || '',
      findingText: r.findingCodes?.length ? `对应问题：${r.findingCodes.join('、')}` : ''
    })),
    evidence: (payload.evidence || []).map((ev) => ({
      id: ev.id,
      sourceLabel: labelOf(sourceLabels, ev.source, ev.source || '其他'),
      indexText: ev.index == null ? '' : `第 ${ev.index + 1} 条`,
      whenText: formatStamp(ev.timestamp),
      path: ev.path || '',
      interpretation: ev.interpretation || '',
      excerpt: ev.excerpt || ''
    }))
  }
}

/** 0-100 分数 → 刻度条宽度；缺失值不画长度，越界值收束在 0-100 内 */
function scoreWidth(value: number | null): number {
  if (value == null || !Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

/** 评分缺失时的卡内说明（两份报告同一句，常量单点避免文案复读） */
const EMPTY_SCORE_NOTE = '这份报告没有给出评分。'

const reportViews = computed<ReportView[]>(() => [
  buildView('platform', '裁判终局评审', platform.value, REFEREE_VERDICTS, REFEREE_SCORES, REFEREE_CATEGORIES, REFEREE_SOURCES, EMPTY_SCORE_NOTE),
  buildView('actor', '角色保真审计', actor.value, ACTOR_VERDICTS, ACTOR_SCORES, ACTOR_CATEGORIES, ACTOR_SOURCES, EMPTY_SCORE_NOTE)
])

/* ===== 生成动作 ===== */
async function generate(): Promise<void> {
  const sid = sessionIdTrimmed.value
  if (!sid || generating.value) return
  pendingAudit.value = null
  generating.value = true
  error.value = ''
  try {
    const body = await ensureAuditReady(sid)
    /* 等待期间用户可能换到另一个会话：旧请求的结果不能覆盖新页面。 */
    if (sessionIdTrimmed.value !== sid) return
    if (body.platform || body.actor) {
      platform.value = body.platform || null
      actor.value = body.actor || null
      reportedSessionId.value = sid
    } else {
      const loaded = await loadStoredReports(sid)
      if (!loaded && sessionIdTrimmed.value === sid) {
        throw new Error('报告已生成，但读取失败，请重试')
      }
    }
    // 手动输入/确认生成的会话也写进 URL：刷新可恢复，浏览器后退回到列表
    pushSessionQuery(sid)
  } catch (e) {
    // 保留旧报告：重生成失败不清空已读内容（错误条就地给重试）
    error.value = `生成评审报告失败：${errMsg(e)}`
  } finally {
    generating.value = false
  }
}

/* 深链 ?session= 预填并出确认卡；会话变化（画像页换运行点进来）跟着换确认对象 */
onMounted(() => {
  storedBatch.value = readStoredBatch()
  if (storedBatch.value) {
    const seed: Record<string, 'done' | 'failed'> = {}
    for (const id of storedBatch.value.done) seed[id] = 'done'
    for (const id of storedBatch.value.failed) seed[id] = 'failed'
    batchStatus.value = { ...batchStatus.value, ...seed }
  }
  document.addEventListener('visibilitychange', onPageVisible)
  void loadRecent()
  const sid = typeof route.query.session === 'string' ? route.query.session.trim() : ''
  if (!sid) return
  requestAudit({ id: sid })
})
/** 回到前台时刷新列表：离开期间后端可能已把上一条跑完（报告落库），徽章要跟上 */
function onPageVisible(): void {
  if (document.visibilityState !== 'visible' || batchRunning.value) return
  void loadRecent()
}
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onPageVisible)
})
/* 顶栏固定刷新（2026-12-13）：本页只有「最近可评审的会话」这一份自有列表，
   原先靠卡头那颗「刷新」手动重拉；按钮撤除后改由顶栏广播驱动，生成中 / 批量中不打断。 */
watch(liveRefreshSeq, () => {
  if (!generating.value && !batchRunning.value) void loadRecent()
})
watch(() => route.query.session, (val) => {
  const sid = typeof val === 'string' ? val.trim() : ''
  if (!sid) {
    /* 浏览器后退回到列表形 URL：内容也得退回列表，否则 URL 已无 session、屏幕还挂着报告 */
    if (pendingAudit.value || reportedSessionId.value) resetAuditView()
    return
  }
  // 当前报告/确认已经是这条会话（自身写 URL 的回声）→ 不重复请求
  if (sid === reportedSessionId.value || sid === pendingAudit.value?.id) return
  // 正在查同一条会话的已落库报告（列表点击后自己 push 的 URL），等这次查询给结果
  if (checkingExisting.value && sessionIdTrimmed.value === sid) return
  requestAudit({ id: sid })
})
</script>

<style scoped>
/* 页面内容随控制台内容区铺满（2026-12-11 二轮走查）。
   上午刚给本页加了 1120px 居中限宽，1920 / 4K 下整页像一张浮在空白中央的窄卡，
   与运营中心 / 教学会话等其他一级场景（都吃满内容区）不在同一套版式里。
   本页主体是「会话列表 + 报告卡」，不是长文阅读页：列表需要横向空间对齐状态列，
   报告卡内部已有 4 列读数网格与卡片内衬，铺满后行宽仍受卡片约束，不需要外层再收一道。 */
.sa-query,
.sa-confirm,
.sa-pending,
.sa-recent,
.sa-report-stack,
.sa > .mk-alert {
  width: 100%;
}

/* ===== 查询卡：输入 + 动作收进卡片内衬，不再贴边 ===== */
.sa-query { padding: 12px 16px 10px; }
.sa-query__row { display: flex; gap: var(--wf-space-2); align-items: center; }
.sa-query__input { flex: 1; min-width: 0; }
.sa-query__sid { display: block; margin-top: 6px; font-size: var(--mk-fs-micro); color: var(--mk-faint); }

/* 生成确认：蓝边提示条 + 明确的两颗动作，不让分钟级模型调用由“点一行”隐式发起 */
.sa-confirm {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 12px 16px;
  border-color: color-mix(in srgb, var(--mk-blue) 28%, var(--mk-line));
  background: color-mix(in srgb, var(--mk-blue) 4%, transparent);
  box-shadow: inset 3px 0 0 var(--mk-blue);
}
.sa-confirm__body { display: grid; gap: 4px; min-width: 0; }
.sa-confirm__body strong { font-size: var(--mk-fs-body); color: var(--mk-ink); }
.sa-confirm__body p { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-muted); }
.sa-confirm__actions { display: flex; flex-shrink: 0; gap: var(--wf-space-2); }
@media (max-width: 640px) {
  .sa-confirm { align-items: stretch; flex-direction: column; gap: 10px; }
  .sa-confirm__actions { justify-content: flex-end; }
}

.sa-pending { padding: 32px 16px; }

/* ===== 最近可评审会话（空态列表）：一行一条，名称占主位，会话短 ID 与时间退为次行 ===== */
.sa-recent { padding-bottom: 6px; }
/* 批量条浮在视口底部时给页面留出等高的尾部空间，滚到最后一屏时
   最后一条会话不会被批量条盖住（2026-12-12）。窄屏确认文案折行后条更高，留 120。 */
.sa--batch-open { padding-bottom: 76px; }
@media (max-width: 640px) {
  .sa--batch-open { padding-bottom: 128px; }
}
/* 卡头右侧：报告状态筛选，贴右（2026-12-12：筛选从「不可筛」补进卡头；
   2026-12-13：卡内刷新钮撤除，右侧只剩筛选） */
.sa-recent__head-actions {
  display: flex; align-items: center; gap: var(--wf-space-2);
  margin-left: auto; flex: none;
}
.sa-recent__resume {
  display: flex; align-items: center; flex-wrap: wrap; gap: 10px;
  margin: 0 12px 8px;
  padding: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--mk-blue) 32%, var(--mk-line));
  border-radius: var(--wf-radius-sm);
  background: color-mix(in srgb, var(--mk-blue) 7%, transparent);
  font-size: var(--mk-fs-micro); color: var(--mk-ink);
}
.sa-recent__resume span { flex: 1 1 260px; }
/* 批量动作已收进页面底部 .mk-batchbar（2026-12-12），卡内不再有常驻工具条 */
.sa-recent__check { accent-color: var(--mk-blue); }
.sa-recent__progress { color: var(--mk-faint); font-variant-numeric: tabular-nums; }
/* 批量条里的确认说明：允许折行，长度不超过 560px，条本身不因一句确认而拉满屏 */
.sa-batchbar__confirm {
  max-width: 560px;
  font-size: var(--mk-fs-micro);
  line-height: 1.5;
  color: var(--mk-ink);
  white-space: normal;
}
.sa-recent__list { list-style: none; margin: 0; padding: 4px 8px 8px; display: grid; gap: var(--wf-space-1); }
.sa-recent__item { display: grid; grid-template-columns: 18px minmax(0, 1fr); align-items: center; gap: var(--wf-space-2); padding-left: 8px; }
.sa-recent__check { margin: 0; }
/* 2026-12-11 用户走查：单行四列把 sid/时间推到屏幕最右侧，1900px 下名称与元数据隔着
   一整屏空白，像两段不相干的内容。改成「名称 + 次行元数据」两行组，徽章留在行尾——
   阅读顺序先是谁，再看哪次运行，最后看报告状态。 */
.sa-recent__row {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--wf-space-3);
  padding: 8px 10px;
  /* button 默认 13.333px（UA 字号）会掉出 v4 文本三档；显式继承 body 档 */
  font-size: var(--mk-fs-body);
  border: 0;
  border-radius: var(--wf-radius-sm);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.sa-recent__row:hover { background: color-mix(in srgb, var(--mk-blue) 6%, transparent); }
.sa-recent__identity { display: grid; gap: 1px; min-width: 0; }
.sa-recent__name { font-weight: 600; color: var(--mk-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-recent__meta { display: flex; align-items: center; gap: 6px; min-width: 0; }
.sa-recent__sid {
  font-size: var(--mk-fs-micro); color: var(--mk-faint);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.sa-recent__dot { color: var(--mk-faint); }
.sa-recent__time {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.sa-recent__row .mk-badge { justify-self: end; min-width: 68px; justify-content: center; }
.sa-recent__empty { padding: 18px 16px 22px; text-align: center; color: var(--mk-muted); font-size: var(--mk-fs-micro); }
.sa-recent__empty p { margin: 0; }
.sa-recent__hint { margin-top: 4px !important; color: var(--mk-faint); }

/* 卡头 meta 是「评估时间 · 模型」的长机器串：窄屏由省略号兜住，完整值走 title。
   2026-12-10：此前无截断，窄窗口下把整张卡撑出横向滚动。 */
.sa-report__meta { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.sa-report-stack { display: grid; gap: 16px; }
.sa-report { overflow: hidden; }

/* ===== 结论区：裁决 + 总分 + 维度读数 =====
   2026-12-11 重设计：结论区固定「裁决/总分 | 维度」两栏，维度 4 列；
   1900px 屏不再把 8 个维度拉成一整行，读数改成「标签 + 分数同排、刻度在下」。 */
.sa-summary {
  display: grid;
  grid-template-columns: 180px minmax(0, 1fr);
  align-items: start;
  gap: 18px 28px;
  padding: 18px 20px;
}
.sa-summary__lead {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--wf-space-2);
  min-width: 0;
  padding-right: 20px;
  border-right: 1px solid var(--mk-line);
}
/* 2026-12-12 点击走查：lead 列固定 180px，加「仅供参考」后总分这一行被挤到按位换行
   （81 竖排成 8 / 1）。整行改为可换行、各段 nowrap：分数永远完整，注记落到下一行。 */
.sa-total { display: flex; align-items: baseline; gap: var(--wf-space-1); flex-wrap: wrap; }
.sa-total__label { font-size: var(--mk-fs-micro); color: var(--mk-muted); white-space: nowrap; }
.sa-total__value {
  font-size: var(--mk-fs-metric);
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.02em;
  color: var(--mk-ink);
  font-variant-numeric: tabular-nums;
  flex: none;
  white-space: nowrap;
}
.sa-total__value--none { color: var(--mk-faint); font-weight: 400; }
.sa-total__scale { font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; }
.sa-total__note { font-size: var(--mk-fs-micro); color: var(--mk-amber); white-space: nowrap; cursor: help; }

.sa-scores {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px 22px;
  min-width: 0;
}
.sa-score {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: baseline;
  gap: 2px 8px;
  min-width: 0;
}
.sa-score__label {
  grid-column: 1;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 2026-12-13：--mk-fs-title 全仓未定义，calc 失效后字号回落继承；改用已定义的 emphasis 档。 */
.sa-score__value { grid-column: 2; grid-row: 1; font-size: var(--mk-fs-emphasis); font-weight: 700; line-height: 1.2; color: var(--mk-ink); font-variant-numeric: tabular-nums; }
.sa-score__value--none { color: var(--mk-faint); font-weight: 400; }
.sa-score__track { grid-column: 1 / -1; grid-row: 2; height: 3px; border-radius: var(--wf-radius-pill); background: var(--mk-surface-3); overflow: hidden; }
.sa-score__track i { display: block; height: 100%; border-radius: inherit; background: var(--mk-blue); }

.sa-section-empty { margin: 0; flex: 1 1 560px; font-size: var(--mk-fs-body); color: var(--mk-muted); }

/* 完整性告警：从通栏红带收成卡内 banner（保留自己的圆角与内衬） */
.sa-integrity { padding: 0 20px 16px; }
.sa-integrity .mk-alert { margin: 0; }

/* ===== 折叠区：▸ + 标题 + 数量，整行可点 ===== */
.sa-block { border-top: 1px solid var(--mk-line); }
.sa-block__summary {
  list-style: none;
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 12px 20px;
  cursor: pointer;
  user-select: none;
  font-size: var(--mk-fs-body);
  font-weight: 600;
  color: var(--mk-ink);
  transition: background 0.12s ease, color 0.12s ease;
}
.sa-block__summary::-webkit-details-marker { display: none; }
.sa-block__summary::before {
  content: '▸';
  display: inline-block;
  flex: none;
  font-size: var(--mk-fs-micro);
  color: var(--mk-blue-text);
  transition: transform 0.16s ease;
}
details[open] > .sa-block__summary::before { transform: rotate(90deg); }
.sa-block__summary:hover { background: var(--mk-hover-surface); }
.sa-block__count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 7px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-pill);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
}
.sa-block__body { padding: 4px 20px 18px; }
/* 折叠区展开后为空：一行左对齐说明即可，不再用居中大空态占掉半屏 */
.sa-block__body > .sa-section-empty { padding: 4px 0 2px; }

/* 发现 / 建议：两列卡片（1120px 下每列约 510px），条目之间留白；
   左侧 3px 竖轨继续标严重度 / 优先级，但不再用通栏分隔线切成表格。 */
.sa-finding-list, .sa-rec-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(440px, 1fr));
  gap: 12px;
}
.sa-finding, .sa-rec {
  padding: 12px 14px;
  border: 1px solid var(--mk-line);
  border-left-width: 3px;
  border-radius: var(--wf-radius-sm);
  background: color-mix(in srgb, var(--mk-ink) 2%, transparent);
}
.sa-finding--major { border-left-color: var(--mk-amber); }
.sa-finding--critical { border-left-color: var(--mk-red); }
.sa-rec { border-left-color: var(--mk-blue); }
.sa-finding__head, .sa-rec__head { display: flex; align-items: center; gap: var(--wf-space-1); flex-wrap: wrap; }
.sa-finding__cat { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.sa-finding__title, .sa-rec__action { flex: 1 1 220px; font-size: var(--mk-fs-body); color: var(--mk-ink); }
.sa-finding__refs, .sa-rec__refs { margin-left: auto; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.sa-finding__detail, .sa-rec__why {
  margin: 6px 0 0;
  font-size: var(--mk-fs-body);
  color: var(--mk-muted);
  line-height: 1.6;
  max-width: 74em;
}

/* 证据：与发现/建议同一套卡片节奏；摘录仍在卡内按宽度换行 */
.sa-ev-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(440px, 1fr)); gap: 12px; }
.sa-ev {
  min-width: 0;
  padding: 12px 14px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  background: color-mix(in srgb, var(--mk-ink) 2%, transparent);
}
.sa-ev__head { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.sa-ev__id { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-blue-text); }
.sa-ev__loc, .sa-ev__time { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.sa-ev__time { margin-left: auto; }
.sa-ev__path { margin: 6px 0 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); word-break: break-all; }
.sa-ev__reading { margin: 6px 0 0; font-size: var(--mk-fs-body); color: var(--mk-muted); line-height: 1.6; max-width: 70em; }
.sa-ev__excerpt {
  margin: 8px 0 0;
  padding: 8px 12px;
  border-left: 2px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  white-space: pre-wrap;
  word-break: break-word;
}

/* 中等屏：结论区单栏、维度 2 列；窄屏再把发现/建议/证据收回单列 */
@media (max-width: 900px) {
  .sa-summary { grid-template-columns: minmax(0, 1fr); gap: 14px; }
  .sa-summary__lead {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    border-right: 0;
    padding-right: 0;
  }
  .sa-scores { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 760px) {
  .sa-finding-list, .sa-rec-list { grid-template-columns: minmax(0, 1fr); }
  .sa-ev-list { grid-template-columns: minmax(0, 1fr); }
  /* 会话行：窄屏保持「名称 + 次行元数据」，元数据可换行，不再为了塞三列把名字挤没 */
  .sa-recent__row { grid-template-columns: minmax(0, 1fr) auto; gap: var(--wf-space-2); }
  .sa-recent__meta { flex-wrap: wrap; row-gap: 0; }
}
</style>
