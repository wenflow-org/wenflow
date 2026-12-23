<template>
  <!-- 导入卡二级页（2026-10-06 抽屉退役：导入从 mk-drawer 迁标准二级页 ?view=card-import）。
       表单/拖拽/校验/导入报告逻辑自卡库页原样随迁；导入成功后卡墙在返回时重挂载自动刷新。 -->
  <div class="mk-page">
    <MkDetailHero avatar="＋" title="导入卡文档" sub="YAML / JSON 的 { cards: [...] }">
      <template #actions>
        <!-- 页面名统一叫「学习者卡库」（2026-11-02 评审 R20）：此前这里写「卡墙」，
             与面包屑、列表页的称呼对不上 -->
        <button type="button" class="mk-btn" @click="closeSubPage()">返回学习者卡库</button>
      </template>
    </MkDetailHero>

    <div class="ci-workspace">
      <!-- 左：输入。保持轻量，不做成 wizard 的第一步——运营经常直接粘贴一整份文档。 -->
      <section class="mk-card ci-pane">
        <div class="mk-card__head">
          <div>
            <h3 class="mk-card__title">① 卡文档</h3>
            <span class="mk-card__meta">
              识别格式 {{ formatHint.toUpperCase() }}<template v-if="parsedCards.length"> · 已识别 {{ parsedCards.length }} 张</template>
            </span>
          </div>
        </div>
        <div class="ci-body">
          <input ref="fileRef" type="file" accept=".yaml,.yml,.json" class="ci-file" @change="onFileChange" />
          <div
            class="ci-drop ci-drop--compact"
            :class="{ 'is-drag': isDragOver }"
            role="button"
            tabindex="0"
            @click="triggerPick"
            @keydown.enter.prevent="triggerPick"
            @dragenter.prevent="onDragEnter"
            @dragover.prevent="onDragOver"
            @dragleave.prevent="onDragLeave"
            @drop.prevent="onDrop"
          >
            <span class="ci-drop__title">{{ isDragOver ? '松开导入卡文档' : (fileName || '拖入或点击选择 .yaml / .json 卡文档') }}</span>
            <span v-if="isDragOver" class="ci-drop__hint">松开后将读取并填入文本框</span>
          </div>
          <div class="ci-text-head">
            <span class="mk-field__label">卡文档内容</span>
          </div>
          <textarea
            v-model="rawText"
            class="mk-field__textarea ci-text"
            rows="16"
            spellcheck="false"
            placeholder="在此粘贴卡文档，也可以把 .yaml / .json 文件拖进来"
            @input="resetReports"
          ></textarea>
          <details class="ci-sample">
            <summary>看一份 YAML 示例</summary>
            <pre class="ci-sample__code">{{ SAMPLE_YAML }}</pre>
            <!-- 示例本身能通过校验：此前只能看不能试，运营要自己照抄一遍才敢点校验。 -->
            <button type="button" class="mk-link ci-sample__use" @click="useSample">用这份示例填进去 →</button>
          </details>
          <div class="ci-opts">
            <label class="ci-check">
              <input v-model="enrich" type="checkbox" />
              <span>导入时 AI 补全人设（调用 persona-designer 逐卡生成完整认知人设，较慢）</span>
            </label>
            <label class="ci-check">
              <input v-model="update" type="checkbox" />
              <span>覆盖已存在的同 cardKey 卡（默认跳过）</span>
            </label>
          </div>
        </div>
      </section>

      <!-- 右：导入前预览。100 张卡平铺时，只看 cardKey 无法判断「这批卡是不是我要的」；
           用名称/目标/开场白先过一遍，校验后再叠加状态与问题。 -->
      <section class="mk-card ci-pane ci-preview">
        <div class="mk-card__head">
          <div>
            <h3 class="mk-card__title">② 导入前预览</h3>
            <span class="mk-card__meta">
              <template v-if="parsedCards.length">{{ parsedCards.length }} 张 · {{ tierSummaryText }}</template>
              <template v-else>粘贴后自动解析，校验后再显示逐卡状态</template>
            </span>
          </div>
          <span v-if="report" class="ci-preview__score">
            可导入 <b>{{ report.summary.ok + report.summary.exists }}</b> / {{ report.summary.total }}
          </span>
        </div>

        <div v-if="parseError" class="ci-preview__state ci-preview__state--err">
          <p class="ci-preview__state-title">文档解析失败</p>
          <p class="ci-preview__state-body">{{ parseError }}</p>
          <p class="ci-preview__state-hint">对照示例文档的缩进、冒号与引号逐行检查。</p>
        </div>
        <div v-else-if="!parsedCards.length" class="ci-preview__state">
          <p class="ci-preview__state-title">还没有可预览的卡</p>
          <p class="ci-preview__state-body">把卡文档粘到左边，或拖入一个 .yaml / .json 文件。</p>
          <p class="ci-preview__state-hint">识别到 cards 数组后，这里会逐张显示名称、目标和开场白。</p>
        </div>
        <template v-else>
          <div class="ci-preview__bar">
            <input v-model="previewQuery" class="mk-field__input ci-preview__search" placeholder="搜卡号 / 名称 / 目标 / 开场白" />
            <div class="ci-preview__filters" role="group" aria-label="按校验状态筛选">
              <button
                v-for="f in previewFilters"
                :key="f.value"
                type="button"
                class="ci-filter"
                :class="{ 'is-active': previewFilter === f.value }"
                @click="previewFilter = f.value"
              >{{ f.label }}<span>{{ f.count }}</span></button>
            </div>
          </div>
          <div class="ci-preview__list">
            <article
              v-for="c in filteredPreview"
              :key="(c.cardKey || 'row') + c.index"
              class="ci-pcard"
              :class="'is-' + c.status"
            >
              <div class="ci-pcard__body">
                <div class="ci-pcard__top">
                  <span class="ci-pcard__name" :title="c.label">{{ c.label }}</span>
                  <span v-if="c.tier" class="mk-badge mk-badge--muted ci-pcard__tier">{{ c.tier }}</span>
                  <span class="mk-badge" :class="previewBadge(c.status)">{{ previewStatusText(c.status) }}</span>
                </div>
                <p class="ci-pcard__key">{{ c.cardKey || '（无卡号）' }}</p>
                <p class="ci-pcard__goal">{{ c.goal || '（无学习目标）' }}</p>
                <p class="ci-pcard__opening">{{ c.opening || '（无开场白）' }}</p>
                <div v-if="c.errors.length || c.warnings.length" class="ci-pcard__issues">
                  <span v-for="(e, ei) in c.errors" :key="'e' + ei" class="ci-issue ci-issue--err">{{ e }}</span>
                  <span v-for="(w, wi) in c.warnings" :key="'w' + wi" class="ci-issue ci-issue--warn">{{ w }}</span>
                </div>
              </div>
            </article>
            <p v-if="!filteredPreview.length" class="ci-preview__state-hint ci-preview__empty">没有命中当前筛选的卡。</p>
          </div>
        </template>
      </section>
    </div>

    <div class="ci-actionbar">
      <div class="ci-actionbar__summary">
        <template v-if="report">
          共 {{ report.summary.total }} · 可导入 {{ report.summary.ok + report.summary.exists }} ·
          <span :class="{ 'ci-bad': report.summary.error > 0 }">错误 {{ report.summary.error }}</span>
          <template v-if="report.summary.exists"> · 已存在 {{ report.summary.exists }}</template>
        </template>
        <template v-else-if="parsedCards.length">已识别 {{ parsedCards.length }} 张，先校验再导入。校验不会写库。</template>
        <template v-else>粘贴或拖入卡文档开始。校验与导入都不会改动未提交的内容。</template>
      </div>
      <div class="ci-actions">
        <button type="button" class="mk-btn" :disabled="!hasText || validating || importing" @click="doValidate">
          {{ validating ? '校验中…' : '校验' }}
        </button>
        <button type="button" class="mk-btn mk-btn--primary" :disabled="!canImport || importing || validating" @click="doImport">
          {{ importing ? '导入中…' : '导入' }}
        </button>
        <button v-if="imported" type="button" class="mk-link ci-back" @click="closeSubPage()">导入完成 · 返回学习者卡库 →</button>
      </div>
    </div>

    <section v-if="importResult" class="mk-card">
      <div class="mk-card__head">
        <div>
          <h3 class="mk-card__title">导入结果</h3>
          <span class="mk-card__meta">
            新建 {{ importResult.summary.created }} · 覆盖 {{ importResult.summary.updated }} ·
            跳过 {{ importResult.summary.skipped }} ·
            <span :class="{ 'ci-bad': importResult.summary.failed > 0 }">失败 {{ importResult.summary.failed }}</span>
          </span>
        </div>
      </div>
      <div class="mk-table-scroll">
        <table class="mk-table">
          <thead>
            <tr><th scope="col">卡号</th><th scope="col">动作</th><th scope="col">备注</th></tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in importResult.results" :key="(r.cardKey || 'row') + i">
              <td><span class="ci-key" :title="r.cardKey || '（无卡号）'">{{ r.cardKey || '（无卡号）' }}</span></td>
              <td><span class="mk-badge" :class="actionBadge(r.action)">{{ actionText(r.action) }}</span></td>
              <td>
                <span v-if="r.reason" class="ci-reason" :title="r.reason">{{ r.reason }}</span>
                <span v-else class="mk-na">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { load as loadYaml } from 'js-yaml'
import MkDetailHero from '@/components/mk/MkDetailHero.vue'
import { closeSubPage, setSubPageLabel } from './store'
import { errMsg } from './live'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'

/** 页内示例：与校验规则保持一致（含 persona.background / source.kind / followUps 三条必填/建议项） */
const SAMPLE_YAML = `cards:
  - cardKey: gaozhong-math-01
    nickname: 想补函数的高一学生
    persona:
      nameHint: 高一学生
      background: 县城高中高一在读，函数基础薄弱；课本例题看得懂，一换题型就不知道从哪下手，函数单调性和奇偶性总混。
    story:
      title: 把函数单调性与奇偶性从听懂变成会做
      visibleOpening: 这次月考函数只考了 58 分，选择填空还行，一到证明奇偶性和判断单调性的大题就卡住，写两行就不知道往哪走。我想真正搞懂这两件事在问什么，而不是背结论。
      followUps:
        - 平时函数作业完成得怎么样？
        - 上课跟得上老师的节奏吗？
        - 考试时大题一般丢分在哪一步？
    source:
      kind: web
      ref: https://example.com/note`

type CardFormat = 'yaml' | 'json'
type CardStatus = 'ok' | 'error' | 'exists' | 'warn'
type CardAction = 'created' | 'updated' | 'skipped' | 'failed'

interface CardIssueReport {
  cardKey: string | null
  status: CardStatus
  errors: string[]
  warnings: string[]
  existingProfileId?: string
}

interface ValidatePayload {
  reports: CardIssueReport[]
  summary: { total: number; ok: number; exists: number; error: number }
}

interface ImportPayload {
  results: Array<{ cardKey: string | null; action: CardAction; reason?: string }>
  summary: { total: number; created: number; updated: number; skipped: number; failed: number }
}

/** 本地解析的卡摘要：只用于「导入前预览」，权威校验仍以服务端 validate 为准。 */
interface ParsedCard {
  cardKey: string | null
  label: string
  goal: string
  opening: string
  tags: string[]
  tier: string | null
}

type PreviewStatus = 'pending' | CardStatus
interface PreviewRow extends ParsedCard {
  index: number
  status: PreviewStatus
  errors: string[]
  warnings: string[]
}

const TIER_RE = /^(?:[A-E]|F\d[A-Z]?)$/

/** 外部文档不可信：进函数即收窄成 Record，字段逐个取值，别把 any 传进业务。 */
type RawCard = Record<string, unknown>

function normalizeParsedCard(card: RawCard): ParsedCard {
  const rawTags = card?.tags
  const tags = Array.isArray(rawTags) ? rawTags.map((t: unknown) => String(t)) : []
  const story = (card?.story && typeof card.story === 'object' ? card.story : {}) as RawCard
  const evalBlock = (card?.eval && typeof card.eval === 'object' ? card.eval : {}) as RawCard
  const persona = (card?.persona && typeof card.persona === 'object' ? card.persona : {}) as RawCard
  const goalSeed = (story.goalSeed && typeof story.goalSeed === 'object' ? story.goalSeed : {}) as RawCard
  const rawTier = tags.find((t: string) => TIER_RE.test(t)) || (evalBlock.group ? String(evalBlock.group) : null)
  return {
    cardKey: card?.cardKey ? String(card.cardKey) : null,
    label: String(card?.nickname || persona.nameHint || story.title || card?.cardKey || '未命名卡'),
    goal: String(story.title || goalSeed.domain || card?.goal || ''),
    opening: String(story.visibleOpening || story.opening || ''),
    tags,
    tier: rawTier && TIER_RE.test(rawTier) ? rawTier : null,
  }
}

/** 解析失败不弹 toast：输入过程中半截文档很常见，安静地在预览区提示即可。 */
function parseCardDocument(text: string): { cards: ParsedCard[]; error: string | null } {
  const t = text.trim()
  if (!t) return { cards: [], error: null }
  try {
    const doc: unknown = t.startsWith('{') || t.startsWith('[') ? JSON.parse(t) : loadYaml(t)
    const list = Array.isArray(doc)
      ? doc
      : doc && typeof doc === 'object' && Array.isArray((doc as RawCard).cards)
        ? ((doc as RawCard).cards as unknown[])
        : null
    const arr = list ? list.filter((c): c is RawCard => !!c && typeof c === 'object') : null
    if (!arr) return { cards: [], error: '顶层没有 cards 数组（应为 { cards: [...] }）' }
    return { cards: arr.map(normalizeParsedCard), error: null }
  } catch (e) {
    return { cards: [], error: e instanceof Error ? e.message : String(e) }
  }
}

const fileRef = ref<HTMLInputElement | null>(null)
const rawText = ref('')
const fileName = ref('')
const fileFormat = ref<CardFormat | null>(null)
const enrich = ref(false)
const update = ref(false)
const validating = ref(false)
const importing = ref(false)
const report = ref<ValidatePayload | null>(null)
const importResult = ref<ImportPayload | null>(null)
/** 已成功导入过（本次会话）：给「返回卡墙」一个显式引导 */
const imported = ref(false)

const hasText = computed(() => rawText.value.trim().length > 0)

const parsedDocument = computed(() => parseCardDocument(rawText.value))
const parsedCards = computed(() => parsedDocument.value.cards)
const parseError = computed(() => parsedDocument.value.error)

/** 服务端校验结果按 cardKey 合并进预览行；未校验时全部是「待校验」。 */
const reportByKey = computed(() => new Map((report.value?.reports || []).map((r) => [r.cardKey, r])))
const previewRows = computed<PreviewRow[]>(() =>
  parsedCards.value.map((c, index) => {
    const hit = reportByKey.value.get(c.cardKey)
    return {
      ...c,
      index,
      status: hit?.status || 'pending',
      errors: hit?.errors || [],
      warnings: hit?.warnings || [],
    }
  })
)

const previewFilter = ref<'all' | CardStatus>('all')
const previewQuery = ref('')
const previewFilters = computed(() => {
  const rows = previewRows.value
  const count = (s: CardStatus) => rows.filter((r) => r.status === s).length
  const all = [{ value: 'all' as const, label: '全部', count: rows.length }]
  if (!report.value) return all
  return [
    ...all,
    { value: 'ok' as const, label: '可导入', count: count('ok') },
    { value: 'warn' as const, label: '有告警', count: count('warn') },
    { value: 'exists' as const, label: '已存在', count: count('exists') },
    { value: 'error' as const, label: '错误', count: count('error') },
  ]
})
const filteredPreview = computed(() => {
  const q = previewQuery.value.trim().toLowerCase()
  return previewRows.value.filter((r) => {
    if (previewFilter.value !== 'all' && r.status !== previewFilter.value) return false
    if (!q) return true
    return [r.cardKey, r.label, r.goal, r.opening].some((v) => String(v || '').toLowerCase().includes(q))
  })
})

/** 预览头部的档位分布：按 A–E / F1–F5B 排序，只做概览，不承担筛选。 */
const tierSummaryText = computed(() => {
  const counts = new Map<string, number>()
  for (const c of parsedCards.value) if (c.tier) counts.set(c.tier, (counts.get(c.tier) || 0) + 1)
  const rank = (t: string) => {
    if (/^[A-E]$/.test(t)) return t.charCodeAt(0)
    const m = /^F(\d)([A-Z])?$/.exec(t)
    return m ? 1000 + Number(m[1]) * 26 + (m[2] ? m[2].charCodeAt(0) - 64 : 0) : 9999
  }
  return [...counts.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([t, n]) => `${t} ${n}`)
    .join(' · ') || '未标档位'
})

function previewStatusText(s: PreviewStatus): string {
  if (s === 'pending') return '待校验'
  return statusText(s)
}
function previewBadge(s: PreviewStatus): string {
  if (s === 'pending') return 'mk-badge--muted'
  return statusBadge(s)
}

/* 面包屑显示本页的名字而不是路由占位 id「new」（2026-11-02 评审 R19）：
   从卡库打开时入口已带 label，但刷新/深链只剩 ?view=card-import&id=new，
   这里补齐，两条进入路径的面包屑才一致。 */
onMounted(() => setSubPageLabel('导入卡'))

/** 格式识别：文件名后缀优先，其次按内容形态（YAML 是 JSON 超集，默认 yaml 也能吃 JSON） */
const formatHint = computed<CardFormat>(() => {
  if (fileFormat.value) return fileFormat.value
  const t = rawText.value.trim()
  return t.startsWith('{') || t.startsWith('[') ? 'json' : 'yaml'
})

const canImport = computed(() => {
  if (!hasText.value) return false
  if (report.value) return report.value.summary.ok + report.value.summary.exists > 0
  return true
})

function statusText(s: CardStatus): string {
  return { ok: '可导入', warn: '可导入·有告警', exists: '已存在', error: '不可导入' }[s]
}
function statusBadge(s: CardStatus): string {
  return { ok: 'mk-badge--ok', warn: 'mk-badge--warn', exists: 'mk-badge--muted', error: 'mk-badge--bad' }[s]
}
function actionText(a: CardAction): string {
  return { created: '新建', updated: '覆盖', skipped: '跳过', failed: '失败' }[a]
}
function actionBadge(a: CardAction): string {
  return { created: 'mk-badge--ok', updated: 'mk-badge--info', skipped: 'mk-badge--muted', failed: 'mk-badge--bad' }[a]
}

function resetReports() {
  report.value = null
  importResult.value = null
}

/** 把页内示例填进文本框：直接可校验，省掉「看示例 → 手抄 → 改错」一轮 */
function useSample() {
  rawText.value = SAMPLE_YAML
  fileName.value = ''
  fileFormat.value = 'yaml'
  resetReports()
}

function triggerPick() {
  fileRef.value?.click()
}

function readFile(file: File) {
  fileName.value = file.name
  fileFormat.value = /\.json$/i.test(file.name) ? 'json' : 'yaml'
  const reader = new FileReader()
  reader.onload = () => {
    rawText.value = String(reader.result || '')
    resetReports()
  }
  reader.onerror = () => toast.error('读取文件失败')
  reader.readAsText(file)
}

function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) readFile(file)
  input.value = ''
}

/* 拖拽文件悬停高亮（EG12 判例）：深度计数切状态类 */
const isDragOver = ref(false)
let dragDepth = 0
function onDragEnter() { dragDepth += 1; isDragOver.value = true }
function onDragOver(e: DragEvent) { e.preventDefault() }
function onDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) isDragOver.value = false
}
function onDrop(e: DragEvent) {
  dragDepth = 0
  isDragOver.value = false
  const file = e.dataTransfer?.files?.[0]
  if (file) readFile(file)
}

async function doValidate() {
  if (!hasText.value) return
  validating.value = true
  importResult.value = null
  try {
    const res = await adminVirtualLearnersApi.cardsValidate({ content: rawText.value, format: formatHint.value })
    report.value = (res.data?.data ?? res.data) as ValidatePayload
    const s = report.value.summary
    if (s.error > 0) toast.warning(`校验完成：${s.error} 张不可导入，请查看问题列`)
    else toast.success(`校验通过：可导入 ${s.ok} 张`)
  } catch (e) {
    toast.error(errMsg(e) || '校验失败')
  } finally {
    validating.value = false
  }
}

async function doImport() {
  if (!hasText.value) return
  /* G7a（2026-10-10）导入闸门：未校验先校验，且必须看校验结论——此前 `await doValidate()`
     后不看结果，0 张可导入（全部错误）也照发导入请求。可导入数 = ok + exists（同 canImport
     口径）；校验请求本身失败时 report 仍为 null（doValidate 已 toast 失败原因），同样中止。 */
  if (!report.value) await doValidate()
  const vs = report.value?.summary
  if (!vs) return
  if (vs.ok + vs.exists <= 0) {
    toast.error('没有可导入的卡：全部卡片校验未通过，请先修正文档再导入')
    return
  }
  importing.value = true
  try {
    const res = await adminVirtualLearnersApi.cardsImport({
      content: rawText.value,
      format: formatHint.value,
      enrich: enrich.value,
      update: update.value
    })
    importResult.value = (res.data?.data ?? res.data) as ImportPayload
    const s = importResult.value.summary
    if (s.failed > 0) toast.warning(`导入完成：新建 ${s.created} · 失败 ${s.failed}`)
    else toast.success(`导入完成：新建 ${s.created} · 覆盖 ${s.updated} · 跳过 ${s.skipped}`)
    report.value = null
    /* G7b（2026-10-10）：覆盖也算导入成功——此前仅覆盖不新建（created=0, updated>0）时
       imported=false，「导入完成 · 返回卡墙」完成引导不出现，用户导入成功却找不到出口 */
    imported.value = s.created + s.updated > 0
  } catch (e) {
    toast.error(errMsg(e) || '导入失败')
  } finally {
    importing.value = false
  }
}
</script>

<style scoped>
/* 输入与预览并排：100 张卡时，「贴完再往下滚一屏看结果」会把文档和结论拆在两端。
   窄屏回落单列，输入在前、预览在后。 */
.ci-workspace { display: grid; grid-template-columns: minmax(0, .95fr) minmax(0, 1.15fr); gap: var(--wf-space-4); align-items: start; }
@media (max-width: 1100px) { .ci-workspace { grid-template-columns: minmax(0, 1fr); } }
.ci-pane { min-width: 0; }
/* 单列也必须显式 minmax(0,1fr)（2026-12-12 走查）：auto 轨道取的是 max-content，
   展开 YAML 示例后最长一行把轨道撑到 1103px，卡片 overflow:clip 把拖拽区文字与
   示例代码一起切断（「拖入或点击选择 .yaml」只剩半句）。minmax(0,…) 让轨道服从
   卡片宽度，示例代码在自己的 pre 里横向滚动。 */
.ci-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-3); padding: 16px; }
.ci-file { display: none; }
.ci-drop {
  display: grid;
  gap: var(--wf-space-1);
  justify-items: center;
  padding: 24px 16px;
  border: 1px dashed var(--mk-line);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface-2);
  cursor: pointer;
  text-align: center;
}
.ci-drop:hover { border-color: var(--mk-blue); }
.ci-drop.is-drag { border-color: var(--mk-blue); border-style: solid; background: var(--mk-blue-bg); }
.ci-drop--compact { padding: 14px 12px; }
.ci-drop__title { font-size: var(--mk-fs-body); font-weight: 600; color: var(--mk-ink); }
.ci-drop__hint { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.ci-text { width: 100%; font-family: var(--mk-mono); font-size: var(--mk-fs-micro); line-height: 1.5; resize: vertical; }
/* 占位提示走弱化色令牌：浏览器默认灰在深底上只有约 3.5:1，读起来像禁用态
   （2026-11-02 评审 R22） */
.ci-text::placeholder { color: var(--mk-faint); opacity: 1; }
.ci-text-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-2); }
/* 示例：折起来，一眼能看出是「参考资料」而不是已填进框里的内容 */
.ci-sample > summary { cursor: pointer; font-size: var(--mk-fs-micro); color: var(--mk-blue-text); list-style: none; width: fit-content; }
.ci-sample > summary::-webkit-details-marker { display: none; }
.ci-sample > summary::before { content: '▸'; margin-right: 6px; }
.ci-sample[open] > summary::before { content: '▾'; }
.ci-sample__use { margin-top: 6px; font-size: var(--mk-fs-micro); background: none; border: 0; padding: 0; cursor: pointer; }
.ci-sample__code {
  margin: 6px 0 0;
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface-2);
  font-family: var(--mk-mono);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  color: var(--mk-ink);
  overflow-x: auto;
}
.ci-opts { display: flex; flex-wrap: wrap; gap: var(--wf-space-2) var(--wf-space-5); }
.ci-check { display: inline-flex; align-items: center; gap: var(--wf-space-1); font-size: var(--mk-fs-micro); color: var(--mk-muted); cursor: pointer; }
.ci-actions { display: flex; align-items: center; gap: var(--wf-space-2); }
/* 底部操作条：长文档要滚很久，校验/导入不能只在表单末尾出现一次 */
.ci-actionbar {
  position: sticky;
  bottom: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  margin-top: 16px;
  padding: 12px 16px;
  background: var(--mk-surface);
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-lg);
  box-shadow: var(--wf-shadow-raised);
}
.ci-actionbar__summary { font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.5; }

/* ---- 导入前预览 ---- */
.ci-preview__score { font-size: var(--mk-fs-micro); color: var(--mk-muted); white-space: nowrap; }
.ci-preview__score b { color: var(--mk-ink); font-variant-numeric: tabular-nums; }
.ci-preview__state { display: grid; gap: var(--wf-space-1); padding: 28px 20px 32px; text-align: center; }
.ci-preview__state--err { border-bottom: 1px solid var(--mk-line); }
.ci-preview__state-title { margin: 0; font-size: var(--mk-fs-body); font-weight: 600; color: var(--mk-ink); }
.ci-preview__state-body { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); overflow-wrap: anywhere; }
.ci-preview__state--err .ci-preview__state-title { color: var(--mk-red); }
.ci-preview__state-hint { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.ci-preview__bar { display: grid; gap: var(--wf-space-2); padding: 0 16px 10px; }
.ci-preview__search { width: 100%; }
.ci-preview__filters { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
.ci-filter {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  padding: 3px 9px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-pill);
  background: var(--mk-surface);
  color: var(--mk-muted);
  font: inherit;
  font-size: var(--mk-fs-micro);
  cursor: pointer;
}
.ci-filter span { color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.ci-filter.is-active { border-color: var(--mk-blue); background: var(--mk-blue-bg); color: var(--mk-blue-text); }
.ci-filter.is-active span { color: inherit; }
.ci-preview__list { display: grid; gap: var(--wf-space-2); max-height: min(560px, calc(100vh - 400px)); min-height: 200px; overflow: auto; padding: 0 16px 16px; }
.ci-pcard {
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface);
}
.ci-pcard.is-error { border-color: color-mix(in srgb, var(--mk-red) 45%, var(--mk-line)); }
.ci-pcard.is-warn { border-color: color-mix(in srgb, var(--mk-amber) 45%, var(--mk-line)); }
.ci-pcard__top { display: flex; align-items: center; gap: var(--wf-space-2); }
.ci-pcard__name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-ink); }
.ci-pcard__tier { flex: none; }
.ci-pcard__key { margin: 2px 0 0; font-family: var(--mk-mono); font-size: var(--mk-fs-micro); color: var(--mk-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ci-pcard__goal { margin: 3px 0 0; font-size: var(--mk-fs-micro); color: var(--mk-ink); }
.ci-pcard__opening {
  margin: 2px 0 0;
  font-size: var(--mk-fs-micro);
  line-height: 1.45;
  color: var(--mk-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.ci-pcard__issues { display: grid; gap: 2px; margin-top: 5px; }
.ci-preview__empty { padding: 16px 0 4px; text-align: center; }
/* 空文本框时两个按钮都禁用，全局禁用态把实心主按钮也刷成中性灰，于是「导入」和
   「校验」读成两个平级操作（2026-11-02 评审 R21）。这里让主操作在禁用态保留主色
   的浅底 + 蓝字：仍读得出「先填内容才能导入」，又不会和次要按钮糊成一片。 */
.ci-actions .mk-btn--primary:disabled:not(.mk-btn--danger-ghost) {
  background: var(--mk-blue-bg);
  border-color: color-mix(in srgb, var(--mk-blue) 40%, transparent);
  color: var(--mk-blue-text);
}
.ci-back { margin-left: auto; font-size: var(--mk-fs-micro); }
/* 卡号可能是长 slug：单行省略 + title 给全值，不把 20+ 位标识折成两行撑高表格 */
.ci-key { display: block; max-width: 240px; font-family: var(--mk-mono); font-size: var(--mk-fs-micro); color: var(--mk-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ci-issue { font-size: var(--mk-fs-micro); line-height: 1.45; }
.ci-issue--err { color: var(--mk-red); }
.ci-issue--warn { color: var(--mk-amber); }
.ci-reason { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.ci-bad { color: var(--mk-red); font-weight: 700; }
</style>
