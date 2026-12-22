<template>
  <!-- 版本：只保留「在线变体 A/B」。
       核心文件全文与 System Prompt 已在「指令与字段」页签只读呈现，Prompt 版本历史也由核心文件
       版本覆盖；此处再放「核心文件 / Prompt」子 Tab 会把同一份内容读第二遍（2026-12-02 用户走查）。 -->
  <div class="sdp-pane">
    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">在线版本与变体</h3>
        <div class="sdp-basis" role="group" aria-label="版本指标口径">
          <button
            type="button"
            class="mk-btn mk-btn--sm"
            :class="{ 'mk-btn--ghost': variantBasis !== 'published' }"
            :aria-pressed="variantBasis === 'published'"
            @click="setVariantBasis('published')"
          >版本生效后</button>
          <button
            type="button"
            class="mk-btn mk-btn--sm"
            :class="{ 'mk-btn--ghost': variantBasis !== 'kpi' }"
            :aria-pressed="variantBasis === 'kpi'"
            @click="setVariantBasis('kpi')"
          >同 KPI 口径</button>
        </div>
      </div>
      <div class="sdp-vers__body">
        <p v-if="variantBasis === 'published'" class="sdp-basis-note">
          当前口径：每个版本发布（生效）后按版本归因的 Prompt 调用，含上游失败与调用方中止，不做剔除；窗口与上方运行指标 KPI 不同。
        </p>
        <p v-else class="sdp-basis-note">
          同 KPI 窗口与剔除：{{ statsRangeLabel }}（本地自然日桶），{{ RATE_BASIS_NOTE }}；按 Prompt 调用归因（不是 Skill 执行行；账号口径含虚拟学习者，仅窗口/剔除与 KPI 对齐）。
          上方 KPI 的调用次数（{{ kpiStat.calls }} 次）可能按 Skill 执行行统计，一次执行含多次模型调用时两者次数仍可能不同。
          <template v-if="variantAligned">本窗 Prompt 调用合计 {{ variantAligned.total.calls }} 次；未归因 {{ variantAligned.unattributed.calls }} 次、其他版本 {{ variantAligned.otherVersions.calls }} 次，可在下方末行对账。</template>
          <template v-else-if="!variantsLoading">同口径指标读取失败或后端未返回，暂以「—」显示；切回「版本生效后」仍可看原指标。</template>
        </p>
        <!-- ===== 变体（A/B 实验）：活着的版本，分流按 userId 分桶，指标口径由上方切换 ===== -->
          <p v-if="variantMsg" class="sdp-versions-msg" :class="{ 'is-err': variantErr }">{{ variantMsg }}</p>
          <div class="sdp-table-wrap">
            <table class="mk-table">
              <thead>
                <tr>
                  <th scope="col">变体</th>
                  <th scope="col">版本</th>
                  <th scope="col" title="占在线流量百分比，基线=各对照臂之外的剩余流量">权重</th>
                  <!-- 2026-11-11（困惑测试 #86）：指标口径原先只在「近7天调用」一列表头里有半句，
                       基线行「0」与运行概览「80」同屏被读成矛盾——0 只是「没有按版本归因的调用」。 -->
                  <th scope="col" class="mk-num" :title="variantMetricTitle">{{ variantBasis === 'kpi' ? '同窗调用' : '生效后调用' }}</th>
                  <th scope="col" class="mk-num" :title="variantMetricTitle">成功率</th>
                  <th scope="col" class="mk-num" title="按版本归因的调用平均耗时">均耗时</th>
                  <th scope="col" class="mk-th--right mk-col--actions-wide">操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="variantBaseline">
                  <td><span class="mk-badge mk-badge--ok">基线</span></td>
                  <td><span class="mono">v{{ variantBaseline.version }}</span></td>
                  <!-- 基线不给权重：它吃的是各对照臂之外的剩余流量。
                       2026-11-02 评审：这一格只写「剩余 100%」，与新建臂表单里默认的 10% 并排
                       读作「110%」。补悬停说清基线的权重不是自己设的，下面表单再给出建臂后的剩余值。 -->
                  <td class="mk-na" title="基线不单独设权重，取各对照臂之外的剩余流量">剩余 {{ baselineRemainder }}%</td>
                  <td class="mk-num" :title="variantMetricTitle">{{ shownCalls(variantBaseline) }}</td>
                  <td class="mk-num" :title="variantMetricTitle">{{ shownRate(variantBaseline) }}</td>
                  <td class="mk-num" :title="variantMetricTitle">{{ shownDur(variantBaseline) }}</td>
                  <!-- 操作列留空（2026-10-31 外部评审）：「当前生效」是状态不是操作，
                       基线徽章已表达，不再在操作列复读 -->
                  <td class="mk-th--right"><span class="mk-na">—</span></td>
                </tr>
                <tr v-for="v in variantArms" :key="v.id">
                  <td><span class="mk-badge">{{ v.variant }}</span></td>
                  <td><span class="mono">v{{ v.version }}</span></td>
                  <td>
                    <input
                      v-model.number="variantWeightEdit[v.id]"
                      class="sdp-var__w"
                      :class="{ 'sdp-var__w--err': weightInvalid(v) }"
                      type="number"
                      min="1"
                      max="99"
                      :aria-invalid="weightInvalid(v)"
                      :title="weightInvalid(v) ? '权重需为 1–99 的整数（留空保存会被拦下）' : ''"
                      :disabled="variantBusy === v.id"
                      @keydown.enter.prevent="saveVariantWeight(v)"
                    />
                    <button
                      type="button"
                      class="mk-link"
                      :disabled="variantBusy === v.id || weightInvalid(v) || Number(variantWeightEdit[v.id]) === Number(v.trafficWeight)"
                      @click="saveVariantWeight(v)"
                    >保存</button>
                  </td>
                  <td class="mk-num" :title="variantMetricTitle">{{ shownCalls(v) }}</td>
                  <td class="mk-num" :title="variantMetricTitle">{{ shownRate(v) }}</td>
                  <td class="mk-num" :title="variantMetricTitle">{{ shownDur(v) }}</td>
                  <td>
                    <div class="mk-actions">
                      <button type="button" class="mk-link" :disabled="variantBusy === v.id" @click="promoteVariant(v)">晋级为基线</button>
                      <button type="button" class="mk-link" :disabled="variantBusy === v.id" @click="stopVariant(v)">停止</button>
                    </div>
                  </td>
                </tr>
                <!-- 同 KPI 口径的对账行：未归因（version=NULL）+ 非当前 ACTIVE 版本。
                     不丢弃这些调用，否则「各版本之和」永远对不上本窗 Prompt 调用总数。 -->
                <tr v-if="variantBasis === 'kpi' && variantAligned && variantOther">
                  <td><span class="mk-badge">其他</span></td>
                  <td><span class="mk-na">—</span></td>
                  <td><span class="mk-na">—</span></td>
                  <td class="mk-num" :title="`未归因 ${variantAligned.unattributed.calls} 次；非当前版本 ${variantAligned.otherVersions.calls} 次`">{{ variantOther.calls }}</td>
                  <td class="mk-num">{{ variantOther.calls ? fmtRate(variantOther.successRate) : '—' }}</td>
                  <td class="mk-num">{{ variantOther.calls ? fmtDur(variantOther.avgDurationMs) : '—' }}</td>
                  <td class="mk-th--right"><span class="mk-na" title="未归因与其他历史版本不参与当前基线/变体对比">未归因 / 其他版本</span></td>
                </tr>
                <tr v-if="variantsLoading">
                  <td colspan="7"><MkLoading inline text="变体加载中…" /></td>
                </tr>
                <tr v-else-if="!variantBaseline && !variantArms.length">
                  <td colspan="7"><span class="mk-na">该 skill 暂无线上生效版本，先在协议页签发布一次</span></td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- 建变体：2026-12-01 用户「收成一颗次按钮 / 弹窗」——不再把表单常驻在变体表下方。 -->
          <div v-if="variantBaseline" class="sdp-var__createbar">
            <button type="button" class="mk-btn mk-btn--sm" @click="openVariantCreate">＋ 新建变体</button>
            <span class="sdp-var__createhint">克隆既有版本为实验臂，按权重参与线上分流</span>
          </div>

      </div>
    </section>

    <!-- 新建变体（次按钮触发；不常驻占版面） -->
    <Teleport to="body">
      <div v-if="variantCreateOpen" ref="variantMaskRef" class="mk-modal">
        <div ref="variantPanelRef" class="mk-modal__panel" role="dialog" aria-modal="true" aria-label="新建变体">
          <div class="mk-modal__head">
            <h2 class="mk-modal__title">新建变体</h2>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeVariantCreate"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
          </div>
          <div class="mk-modal__body sdp-var__dialog">
            <p class="sdp-var__intro">
              对照臂承接线上真实流量：新臂按权重 % 对在线请求按用户分桶，基线吃各对照臂之外的剩余流量。
            </p>
            <div class="sdp-var__create-grid">
              <label class="sdp-var__field">
                <span>变体键</span>
                <input ref="variantKeyRef" v-model.trim="variantNewKey" class="sdp-var__key" placeholder="B" maxlength="8" />
              </label>
              <label class="sdp-var__field">
                <span>权重%</span>
                <input v-model.number="variantNewWeight" class="sdp-var__w" type="number" min="1" max="99" />
                <em class="sdp-var__field-hint">建好后基线剩余 {{ remainderAfterCreate }}%</em>
              </label>
              <label class="sdp-var__field">
                <span>源版本</span>
                <MkSelect
                  v-model="variantNewSource"
                  :options="variantSourceSelectOptions" block
                  aria-label="源版本"
                />
              </label>
            </div>
            <p v-if="variantMsg" class="sdp-versions-msg" :class="{ 'is-err': variantErr }">{{ variantMsg }}</p>
          </div>
          <div class="mk-modal__foot">
            <button type="button" class="mk-btn" @click="closeVariantCreate">取消</button>
            <button
              type="button"
              class="mk-btn mk-btn--primary"
              :disabled="variantCreating || !variantNewKey"
              @click="createVariant"
            >
              {{ variantCreating ? '创建中…' : '创建变体' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
/**
 * 版本 tab（单一版本入口）：顶层版本 tab 吸收原「协议·版本历史」pill。
 * 三段数据（在线变体 / 核心文件版本 / Prompt 版本）2026-11-06 收进一张卡 + 卡头分段：
 * 此前三张同构表竖堆，列几乎一样、各有各的段头，同一个 v2 在三张表里各写一遍。
 */
import { computed, nextTick, ref, watch } from 'vue'; import './variant-dialog.css'
import { adminAgentPromptsApi, adminPromptWorkbenchApi } from '@/api/adminApi'
import { askConfirm } from '../useConfirm'
import { useEscape } from '../useEscape'
import { useMaskClose, useOverlay } from '../useOverlay'
import { toast } from '@/utils/toast'
import { errText } from './sdp-shared'
import { formatRate, RATE_BASIS_NOTE } from '../rate-utils'
import { liveSkillStatsRange, SKILL_STATS_RANGE_LABELS } from '../live'
import { skillStatOf } from '../store'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkSelect from '@/components/mk/MkSelect.vue'

const props = defineProps<{ skillId: string; refreshTick: number }>()
const emit = defineEmits<{ (e: 'core-rolled-back'): void; (e: 'dirty', p: { dirty: boolean; label: string }): void }>()

/* 文案单源（R6 复读单源化）：A/B 变体表单上报宿主脏态的标签，多处 emit 共用一份 */
const VARIANT_DIRTY_LABEL = '变体权重/建变体表单'

/* ---------- A/B 实验变体（2026-10-01） ---------- */
interface VariantMetrics { calls: number; successRate: number | null; avgDurationMs: number | null }
interface VariantAligned {
  range: string
  since: string | null
  total: VariantMetrics
  unattributed: VariantMetrics
  otherVersions: VariantMetrics
}
interface VariantRow {
  id: string; version: number; name?: string; variant: string | null; trafficWeight: number | null
  coreHash?: string | null; coreVersion?: number | null; publishedAt?: string | null; metrics: VariantMetrics
  /** 同 KPI 窗口 + 同剔除规则的 Prompt 调用归因；接口失败时为 null（不是 0） */
  alignedMetrics?: VariantMetrics | null
}
/** 版本卡口径：published=某版本发布后归因（原口径）；kpi=同上方 KPI 统计窗口 + 同剔除规则 */
const variantBasis = ref<'published' | 'kpi'>('published')
const variantAligned = ref<VariantAligned | null>(null)
const statsRangeLabel = computed(() => SKILL_STATS_RANGE_LABELS[liveSkillStatsRange.value] || '近 7 天')
const kpiStat = computed(() => skillStatOf(props.skillId))
const variantsLoading = ref(false)
const variantBaseline = ref<VariantRow | null>(null)
const variantArms = ref<VariantRow[]>([])
const variantBusy = ref('')
const variantCreating = ref(false)
const variantMsg = ref('')
const variantErr = ref(false)
const variantWeightEdit = ref<Record<string, number>>({})
const variantNewKey = ref('B')
const variantNewWeight = ref(10)
const variantNewSource = ref<number | null>(null)
/* 新建变体弹窗（2026-12-01：表单收进次按钮 + 弹窗） */
const variantCreateOpen = ref(false)
const variantMaskRef = ref<HTMLElement | null>(null)
const variantPanelRef = ref<HTMLElement | null>(null)
const variantKeyRef = ref<HTMLInputElement | null>(null)

const baselineRemainder = computed(() => Math.max(0, 100 - variantArms.value.reduce((a, v) => a + (Number(v.trafficWeight) || 0), 0)))
/** 按当前表单里的权重把臂建出来之后，基线会剩多少：让「剩余 100%」与默认权重 10% 的关系
 *  当场闭合（2026-11-02 评审：两个数并排读作相加超过 100） */
const remainderAfterCreate = computed(() =>
  Math.max(0, baselineRemainder.value - (Number(variantNewWeight.value) || 0))
)
const variantSourceOptions = computed(() => promptVersions.value.filter((v) => Number(v.version) !== variantBaseline.value?.version))
/** 源版本下拉（MkSelect）：基线 + 其他 Prompt 版本；值保留 number */
const variantSourceSelectOptions = computed<Array<{ value: number; label: string }>>(() => {
  const options: Array<{ value: number; label: string }> = []
  if (variantBaseline.value) {
    options.push({
      value: variantBaseline.value.version,
      label: `当前基线 v${variantBaseline.value.version}`
    })
  }
  for (const v of variantSourceOptions.value) {
    options.push({ value: Number(v.version), label: `v${v.version}` })
  }
  return options
})
/** 下一个可用变体键：A→B→C→D 里挑未占用的（loadVariants 与脏态基线共用） */
const nextAvailableKey = computed(() => {
  const used = new Set(variantArms.value.map((v) => v.variant))
  return ['A', 'B', 'C', 'D'].find((k) => !used.has(k)) || 'E'
})

function fmtRate(rate: number | null) {
  // 2026-11-02 评审：原 Math.round(rate*100) 把 197 次调用的 96.4% 舍成 96%，
  // 与列表页/运行时页的 96.4% 变成同一指标两个数。改走 rate-utils 单点（1 位小数、整值省 .0）。
  return rate == null ? '—' : (formatRate(rate * 100) ?? '—')
}
function fmtDur(ms: number | null) {
  if (ms == null) return '—'
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`
}
/** 变体指标口径（2026-12-01 用户）：按 prompt_call_logs.systemPromptVersion 归因，
 *  统计窗口 = 该版本发布（生效）之后；与运行概览的「近 7 天 · 仅线上执行」不同源。
 *  未归因 / composer 覆盖路径的调用不属于任何一行。0 显示「—」（不是实测的 0 次）。 */
const VARIANT_METRIC_TITLE =
  '仅统计当前版本生效后、按版本归因的调用（自该版本发布时间起）。未归因、composer 覆盖路径与演示种子行不归入任何变体，所以与运行概览的调用数不同源。0 表示该版本生效后没有归因调用，不是「没跑过」'
function variantCallsText(calls: number, value: unknown = calls) {
  return calls === 0 ? '—' : String(value)
}
const variantMetricTitle = computed(() => variantBasis.value === 'kpi'
  ? `同上方 KPI 窗口（${statsRangeLabel.value}、本地自然日桶）与同剔除规则：${RATE_BASIS_NOTE}；按 Prompt 调用归因。账号口径含虚拟学习者，仅窗口/剔除与 KPI 对齐；上方 KPI 的调用次数优先取 Skill 执行行（一次执行可能包含多次模型调用），所以次数仍可能不同；未归因 / 其他版本在表格末行单列。`
  : VARIANT_METRIC_TITLE)
/** 当前选中的口径下这一行要显示哪组指标；同 KPI 口径读取失败时为 null，界面显 — 并提示，不冒充 0。 */
function rowMetrics(row: VariantRow): VariantMetrics | null {
  return variantBasis.value === 'kpi' ? (row.alignedMetrics ?? null) : row.metrics
}
function shownCalls(row: VariantRow): string {
  return variantCallsText(rowMetrics(row)?.calls ?? 0)
}
function shownRate(row: VariantRow): string {
  const m = rowMetrics(row)
  return variantCallsText(m?.calls ?? 0, fmtRate(m?.successRate ?? null))
}
function shownDur(row: VariantRow): string {
  const m = rowMetrics(row)
  return variantCallsText(m?.calls ?? 0, fmtDur(m?.avgDurationMs ?? null))
}
/** 未归因（systemPromptVersion 为空）+ 非当前 ACTIVE 版本，合成一行用于与同窗 Prompt 调用总数对账 */
const variantOther = computed<VariantMetrics | null>(() => {
  const a = variantAligned.value
  if (!a) return null
  const buckets = [a.unattributed, a.otherVersions]
  const calls = buckets.reduce((n, b) => n + b.calls, 0)
  if (calls === 0) return { calls: 0, successRate: null, avgDurationMs: null }
  const ok = buckets.reduce((n, b) => n + b.calls * (b.successRate ?? 0), 0)
  let durWeight = 0
  let durCalls = 0
  for (const b of buckets) {
    if (b.avgDurationMs != null) { durWeight += b.avgDurationMs * b.calls; durCalls += b.calls }
  }
  return { calls, successRate: ok / calls, avgDurationMs: durCalls ? Math.round(durWeight / durCalls) : null }
})
function setVariantBasis(next: 'published' | 'kpi') {
  variantBasis.value = next
  // 切到同 KPI 口径而当前没拿到对齐数据（例如加载期/失败）就重拉一次；不自动改写用户正在编辑的权重。
  if (next === 'kpi' && !variantAligned.value) void loadVariants()
}

async function loadVariants() {
  const id = props.skillId
  variantsLoading.value = true
  variantAligned.value = null
  try {
    const res = await adminPromptWorkbenchApi.getPromptVariants(id, liveSkillStatsRange.value)
    if (id !== props.skillId) return
    const d = res.data ?? {}
    variantAligned.value = (d.aligned as VariantAligned | null) ?? null
    variantBaseline.value = (d.baseline as VariantRow) ?? null
    variantArms.value = (d.variants as VariantRow[]) || []
    const edits: Record<string, number> = {}
    for (const v of variantArms.value) edits[v.id] = Number(v.trafficWeight) || 0
    variantWeightEdit.value = edits
    if (variantBaseline.value && variantNewSource.value == null) variantNewSource.value = variantBaseline.value.version
    // 下一个可用变体键：A→B→C→D 里挑未占用的
    variantNewKey.value = nextAvailableKey.value
    // 数据落地 → 重设脏态基线并复位（#118）
    variantDirtyBase = variantSnapshot()
    emit('dirty', { dirty: false, label: VARIANT_DIRTY_LABEL })
  } catch (e) {
    if (id !== props.skillId) return
    variantMsg.value = `变体加载失败：${errText(e)}`
    variantErr.value = true
  } finally {
    if (id === props.skillId) variantsLoading.value = false
  }
}

/* #118：版本页签的未保存改动（变体权重编辑 / 建变体表单）上报宿主脏态。
   基线 = 最近一次变体数据加载成功后的快照（loadVariants 末尾重设），快照偏离才算脏。
   声明必须早于 loadVariants 的调用点（immediate watch 在 setup 期同步执行）。 */
let variantDirtyBase = ''
function variantSnapshot(): string {
  return JSON.stringify({
    w: variantArms.value.map((v) => [v.id, Number(variantWeightEdit.value[v.id])]),
    k: variantNewKey.value,
    nw: variantNewWeight.value,
    ns: variantNewSource.value
  })
}
function reportVariantDirty() {
  if (!variantDirtyBase) return
  emit('dirty', { dirty: variantSnapshot() !== variantDirtyBase, label: VARIANT_DIRTY_LABEL })
}

/* 新建变体弹窗开合：打开时把草稿复位到「下一个可用键 / 10% / 当前基线」 */
async function openVariantCreate() {
  variantNewKey.value = nextAvailableKey.value
  variantNewWeight.value = 10
  variantNewSource.value = variantBaseline.value?.version ?? null
  variantMsg.value = ''
  variantErr.value = false
  reportVariantDirty()
  variantCreateOpen.value = true
  await nextTick()
  variantKeyRef.value?.focus()
  variantKeyRef.value?.select()
}
function closeVariantCreate() {
  variantCreateOpen.value = false
  variantNewKey.value = nextAvailableKey.value
  variantNewWeight.value = 10
  variantNewSource.value = variantBaseline.value?.version ?? null
  reportVariantDirty()
}
useOverlay(computed(() => variantCreateOpen.value), variantPanelRef)
useMaskClose(variantMaskRef, closeVariantCreate)
useEscape(() => variantCreateOpen.value, closeVariantCreate)

async function createVariant() {
  if (variantCreating.value) return
  variantCreating.value = true
  variantMsg.value = ''
  variantErr.value = false
  try {
    await adminPromptWorkbenchApi.createPromptVariant(props.skillId, {
      variant: variantNewKey.value,
      weight: Number(variantNewWeight.value),
      ...(variantNewSource.value != null ? { sourceVersion: Number(variantNewSource.value) } : {})
    })
    toast.success(`变体 ${variantNewKey.value} 已创建（${variantNewWeight.value}% 流量）`)
    await loadVariants()
    variantCreateOpen.value = false
  } catch (e) {
    const data = (e as { response?: { data?: { error?: string } } })?.response?.data
    variantMsg.value = data?.error || `创建失败：${errText(e)}`
    variantErr.value = true
  } finally {
    variantCreating.value = false
  }
}

/** 权重输入合法性（#117）：清空/越界不得按 0 或非法值提交（后端 400），
    保存按钮据此禁用，并在行内给字段级提示 */
function weightInvalid(v: VariantRow): boolean {
  const n = Number(variantWeightEdit.value[v.id])
  return !Number.isFinite(n) || n < 1 || n > 99
}

async function saveVariantWeight(v: VariantRow) {
  if (variantBusy.value) return
  // 显式拦截空值/越界，不静默 clamp、不写 0（留空提交会发出 weight=0 的非法请求）
  if (weightInvalid(v)) {
    variantErr.value = true
    variantMsg.value = `变体 ${v.variant} 权重无效：需为 1–99 的整数（当前「${String(variantWeightEdit.value[v.id] ?? '')}」）`
    return
  }
  variantBusy.value = v.id
  variantMsg.value = ''
  variantErr.value = false
  try {
    const w = Number(variantWeightEdit.value[v.id])
    await adminPromptWorkbenchApi.updatePromptVariantWeight(v.id, w)
    toast.success(`变体 ${v.variant} 权重已改为 ${w}%`)
    await loadVariants()
  } catch (e) {
    variantMsg.value = `调权重失败：${errText(e)}`
    variantErr.value = true
  } finally {
    variantBusy.value = ''
  }
}

async function stopVariant(v: VariantRow) {
  if (variantBusy.value) return
  const ok = await askConfirm({
    title: '停止变体',
    message: `确认停止变体 ${v.variant}（v${v.version}）？\n其流量将全部回到基线。该版本行保留为历史，可再克隆。`,
    confirmText: '停止',
    danger: false
  })
  if (!ok) return
  variantBusy.value = v.id
  variantMsg.value = ''
  variantErr.value = false
  try {
    await adminPromptWorkbenchApi.stopPromptVariant(v.id)
    toast.success(`变体 ${v.variant} 已停止`)
    await loadVariants()
  } catch (e) {
    variantMsg.value = `停止失败：${errText(e)}`
    variantErr.value = true
  } finally {
    variantBusy.value = ''
  }
}

async function promoteVariant(v: VariantRow) {
  if (variantBusy.value) return
  const ok = await askConfirm({
    title: '晋级为基线',
    message: `确认把变体 ${v.variant}（v${v.version}）晋级为基线？\n该内容将写回核心文件与 skill 说明，旧基线转为历史。`,
    confirmText: '晋级',
    danger: false
  })
  if (!ok) return
  variantBusy.value = v.id
  variantMsg.value = ''
  variantErr.value = false
  try {
    await adminPromptWorkbenchApi.promotePromptVariant(v.id)
    toast.success(`变体 ${v.variant} 已晋级为基线`)
    emit('core-rolled-back')
    await loadVariants()
  } catch (e) {
    const data = (e as { response?: { data?: { error?: string } } })?.response?.data
    variantMsg.value = data?.error || `晋级失败：${errText(e)}`
    variantErr.value = true
  } finally {
    variantBusy.value = ''
  }
}

/* ---------- Prompt 版本（只作为建变体时的「源版本」选项；版本历史已在核心文件只读区） ---------- */
interface VersionItem { id: string; version: string | number; status: string; name: string }
const promptVersions = ref<VersionItem[]>([])

async function loadVersions() {
  const id = props.skillId
  const res = await adminAgentPromptsApi.getPromptVersions({ agentId: `skill:${id}` }).catch(() => null)
  if (id !== props.skillId) return
  const body = res?.data?.data ?? res?.data ?? []
  const items = Array.isArray(body) ? body : body.list || body.items || body.versions || []
  promptVersions.value = (items as Array<Record<string, unknown>>).map((v) => ({
    id: String(v.id || ''),
    version: (v.version as string | number) ?? '—',
    status: String(v.status || '—'),
    name: String(v.name || '')
  }))
}

/* 切换 skill / 发布后刷新 */
watch(
  [() => props.skillId, () => props.refreshTick],
  () => {
    void Promise.all([loadVersions(), loadVariants()])
  },
  { immediate: true }
)
/* KPI 的统计窗口（Skills 列表页头的「近 7 天 / 24 小时…」）变化后，同 KPI 口径的版本归因必须用同窗重拉 */
watch(liveSkillStatsRange, () => { void loadVariants() })

/* #118：变体权重/建变体表单的编辑 → 上报宿主脏态 */
watch(
  [variantWeightEdit, variantNewKey, variantNewWeight, variantNewSource],
  reportVariantDirty,
  { deep: true }
)
// 切换 skill：旧 skill 的编辑基线作废（新数据到达前不算脏；加载失败也不会残留脏态挡住下一次切换）
watch(() => props.skillId, () => {
  variantDirtyBase = ''
  emit('dirty', { dirty: false, label: VARIANT_DIRTY_LABEL })
})
</script>

<style scoped>
/* ---------- 版本 ---------- */
.sdp-pane { display: grid; gap: 14px; align-content: start; }
/* 卡身：与协议 / 工程 / 试跑同一档内边距 */
.sdp-vers__body { display: grid; gap: var(--wf-space-3); align-content: start; padding: 12px 16px; }
.sdp-basis { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.sdp-basis-note { margin: 0; color: var(--mk-muted); font-size: var(--mk-fs-micro); line-height: 1.7; }
.sdp-versions-msg { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-green); font-weight: 600; display: flex; gap: var(--wf-space-2); align-items: center; }
.sdp-versions-msg.is-err { color: var(--mk-red); }
/* 表格不再自带边框（2026-12-09 用户「框框有点多」）：外层卡已经有 1px 描边，
   表头自带底色与底线、行间有分隔线——再套一层圆角框就是卡中卡。
   只留横向滚动。 */
.sdp-table-wrap {
  overflow-x: auto;
  background: var(--mk-surface);
}
/* A/B 变体区：行内权重输入 + 建变体表单 */
.sdp-var__w { width: 56px; padding: 2px 6px; border: 1px solid var(--mk-line); border-radius: var(--wf-radius-sm); font-size: var(--mk-fs-micro); }
/* 权重非法（空/越界）：字段级红边提示（#117） */
.sdp-var__w--err { border-color: var(--mk-red); background: var(--mk-red-bg); }
.sdp-var__key { width: 56px; padding: 2px 6px; border: 1px solid var(--mk-line); border-radius: var(--wf-radius-sm); font-size: var(--mk-fs-micro); }
/* 建对照臂：标题 + 字段栅格 + 说明（2026-11-02 评审：原为一行 flex，标签与控件全挤在一起，
   字段名对不齐，说明也混在按钮之间） */
.sdp-var__createbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 4px 0 2px; }
.sdp-var__createhint { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.sdp-var__dialog { display: grid; gap: 14px; }
.sdp-var__create-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px 14px; align-items: start; }
/* 对照臂流量语义（2026-11-11 困惑测试 #88） */
.sdp-var__intro { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-muted); }
/* 字段：标签在上、控件在下（原为同行，标签与输入框对不齐） */
.sdp-var__field { display: grid; gap: 5px; font-size: var(--mk-fs-micro); color: var(--mk-muted); font-weight: 600; }
.sdp-var__field-hint { font-style: normal; font-weight: 400; color: var(--mk-faint); }

/* 4K：字号跟随壳层放大 */
@media (min-width: 3600px) {
  .sdp-versions-msg { font-size: var(--mk-fs-body); }
}

</style>
