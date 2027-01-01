<script lang="ts">
/**
 * 课堂涌现候选（emergentCandidates）共享面板：数据契约 + 纯函数（分组 / 中文标签 / 置信度）。
 *
 * 字段对齐 GET /api/learning/concept-graph 与 GET /api/admin/memory-review/:userId/concept-graph
 * 的 data.emergentCandidates。它们是「课堂里出现、尚未纳入契约」的只读线索，不是概念节点，
 * 没有掌握度。类型/标签放普通 <script> 块（与 MkGraph.vue 同款）：组件和单测都能 import。
 */
export interface EmergentCandidate {
  candidateId?: string | null
  label?: string | null
  claim?: string | null
  kind?: string | null
  relation?: string | null
  novelty?: string | null
  relevance?: string | null
  confidence?: number | string | null
  rationale?: string | null
  anchorKc?: string | null
  anchorNodeId?: string | null
  anchorNodeLabel?: string | null
  quote?: string | null
  quoteSource?: string | null
  messageId?: number | string | null
  sessionId?: string | null
  taskId?: string | null
  pathId?: string | null
  createdAt?: string | null
  feedEligible?: boolean | null
}

export interface EmergentCandidateView {
  key: string
  candidateId: string
  label: string
  claim: string
  kindLabel: string
  relationLabel: string
  noveltyLabel: string
  relevanceLabel: string
  relationUnsettled: boolean
  noveltyUnsettled: boolean
  relevanceUnsettled: boolean
  confidenceText: string | null
  quote: string
  sourceLabel: string
  sessionId: string
  messageId: string
  taskId: string
  pathId: string
  createdAt: string
  createdAtText: string
  /** 仅 anchorNodeId 非空才算已锚定（组名取主图 canonical label） */
  anchored: boolean
  /** 未锚定但模型给了 anchorKc：卡内虚线弱化提示「模型提出锚点：…（主图未找到）」 */
  suggestedAnchor: string
}

export interface EmergentCandidateGroup {
  key: string
  label: string
  unanchored: boolean
  items: EmergentCandidateView[]
}

/** 引用原文里的 markdown 强调标记：证据要读得懂，星号不该出现在引号里。 */
function stripQuoteMarkdown(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|\s)[*_]([^*_\n]+)[*_](?=\s|$)/g, '$1$2')
    .trim()
}

/** 每个 popover 实例的 aria-controls id 序号（模块级自增；不参与任何语义/状态）。 */
let emergentPanelSeq = 0

export const EMERGENT_UNANCHORED_LABEL = '未挂接现有概念'
export const EMERGENT_KIND_LABEL: Record<string, string> = {
  new_knowledge_point: '新知识点',
  open_question: '开放问题',
}
export const EMERGENT_RELATION_LABEL: Record<string, string> = {
  new_claim: '新主张',
  extension: '延伸',
  boundary: '边界澄清',
  restatement: '复述',
  open_question: '开放问题',
  misconception: '可能误解',
  unreviewed: '未分诊',
}
export const EMERGENT_NOVELTY_LABEL: Record<string, string> = {
  novel: '全新',
  partial: '部分重合',
  already_covered: '已被覆盖',
  unreviewed: '未分诊',
}
export const EMERGENT_RELEVANCE_LABEL: Record<string, string> = {
  next_stage: '下一阶段',
  next_lesson: '下一课',
  low: '低相关',
  unknown: '未知',
}
export const EMERGENT_QUOTE_SOURCE_LABEL: Record<string, string> = {
  learner_message: '学生原话',
  teacher_message: '教师补充',
  parking_lot: '停车区',
  none: '未标注来源',
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function asId(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim()
}

/** 枚举 → 中文；缺省/未识别值回落为中性态（虚线标签），不冒充已判定。 */
function zhLabel(map: Record<string, string>, value: unknown, fallback: string): { label: string; unsettled: boolean } {
  const raw = asText(value) || fallback
  return { label: map[raw] ?? raw, unsettled: map[raw] === undefined || raw === fallback }
}

/** confidence 只在数值给出时转成百分比（0.8 → 80%）；非数值/越界一律不展示。 */
export function formatEmergentConfidence(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' && !value.trim()) return null
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return null
  const pct = n >= 0 && n <= 1 ? n * 100 : n
  if (pct < 0 || pct > 100) return null
  const rounded = Math.round(pct * 10) / 10
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`
}

/** ISO 时间 → 本地可读时间（不引入日期库；非法值按原文截断展示）。 */
function formatDateText(value: unknown): string {
  const raw = asText(value)
  if (!raw) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw.length > 24 ? `${raw.slice(0, 24)}…` : raw
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 分组（保持首次出现顺序）：只有 anchorNodeId 非空才算已锚定 → 按主图 canonical label
 * （anchorNodeLabel）建「锚点概念」组，同 node id 归并；anchorNodeId 为空一律归
 * 「未挂接现有概念」——即使旧数据把 anchorKc 回填进 anchorNodeLabel，也不能冒充已锚定节点。
 * 未锚定但 anchorKc 非空 → 写入 suggestedAnchor，由候选卡内虚线弱化提示
 * 「模型提出锚点：{anchorKc}（主图未找到）」。没有 label/claim 的脏行直接丢弃。
 */
export function groupEmergentCandidates(candidates: EmergentCandidate[]): EmergentCandidateGroup[] {
  const groups = new Map<string, EmergentCandidateGroup>()
  const list = Array.isArray(candidates) ? candidates : []
  list.forEach((candidate, index) => {
    if (!candidate || typeof candidate !== 'object') return
    const label = asText(candidate.label)
    const claim = asText(candidate.claim)
    if (!label && !claim) return
    const anchorNodeId = asId(candidate.anchorNodeId)
    const anchorKc = asText(candidate.anchorKc)
    const anchored = !!anchorNodeId
    // 已锚定：组名只认 anchorNodeLabel（主图 canonical label），仅防御性缺失时才回落；
    // 未锚定：不消费 anchorNodeLabel（旧契约可能回填 anchorKc），统一进「未挂接现有概念」。
    const anchorLabel = anchored ? (asText(candidate.anchorNodeLabel) || anchorKc || '未命名锚点') : ''
    const key = anchored ? `anchor:${anchorNodeId}` : '__unanchored__'
    let group = groups.get(key)
    if (!group) {
      group = { key, label: anchorLabel || EMERGENT_UNANCHORED_LABEL, unanchored: !anchored, items: [] }
      groups.set(key, group)
    }
    const relation = zhLabel(EMERGENT_RELATION_LABEL, candidate.relation, 'unreviewed')
    const novelty = zhLabel(EMERGENT_NOVELTY_LABEL, candidate.novelty, 'unreviewed')
    const relevance = zhLabel(EMERGENT_RELEVANCE_LABEL, candidate.relevance, 'unknown')
    const source = zhLabel(EMERGENT_QUOTE_SOURCE_LABEL, candidate.quoteSource, 'none')
    const kindRaw = asText(candidate.kind)
    const candidateId = asId(candidate.candidateId)
    const createdAt = asText(candidate.createdAt)
    group.items.push({
      key: `${candidateId || 'candidate'}-${index}`,
      candidateId,
      label: label || claim,
      claim: claim || label,
      kindLabel: kindRaw ? (EMERGENT_KIND_LABEL[kindRaw] ?? kindRaw) : '',
      relationLabel: relation.label,
      noveltyLabel: novelty.label,
      relevanceLabel: relevance.label,
      relationUnsettled: relation.unsettled,
      noveltyUnsettled: novelty.unsettled,
      relevanceUnsettled: relevance.unsettled,
      confidenceText: formatEmergentConfidence(candidate.confidence),
      // 2026-12-23 用户走查：老师原话里的加粗标记被原样搬进了「引用」框，
      // 读成「按哪个时点的状态判」这种带星号的句子。引用是证据原文，只收标记不改词。
      quote: stripQuoteMarkdown(asText(candidate.quote).replace(/\s+/g, ' ')),
      sourceLabel: source.label,
      sessionId: asId(candidate.sessionId),
      messageId: asId(candidate.messageId),
      taskId: asId(candidate.taskId),
      pathId: asId(candidate.pathId),
      createdAt,
      createdAtText: formatDateText(createdAt),
      anchored,
      suggestedAnchor: anchored ? '' : anchorKc,
    })
  })
  return [...groups.values()]
}
</script>

<template>
  <!-- 只读候选层：variant=section（默认，图谱页/管理端）或 variant=popover（课堂「本节要点」浮层内
       的「补充发现」折叠块）；audience=teacher 时只换标题/说明与措辞，不暴露额外 id、不出现掌握度。 -->
  <section
    v-if="groups.length"
    class="ecp"
    :class="{ 'ecp--popover': isPopover, 'ecp--open': isPopover && open, 'ecp--bare': bare }"
    :data-theme="resolvedTheme"
    :aria-label="sectionAriaLabel"
    @keydown.esc="isPopover && closePopover()"
  >
    <!-- popover 变体：折叠时只留一行「补充发现 N 条 · 待验证 · 不计入本课目标」触发条 -->
    <button
      v-if="isPopover"
      type="button"
      class="ecp__trigger"
      :aria-expanded="open"
      :aria-controls="popoverId"
      @click="toggleOpen"
    >
      <span class="ecp__trigger-label">补充发现</span>&nbsp;<b class="ecp__trigger-count">{{ total }}</b>&nbsp;<span class="ecp__trigger-note">条 · 待验证 · 不计入本课目标</span>
      <span class="ecp__trigger-arrow" aria-hidden="true">{{ open ? '▴' : '▾' }}</span>
    </button>

    <template v-if="!isPopover || open">
      <header v-if="!bare" class="ecp__head">
        <div class="ecp__heading">
          <h3 class="ecp__title">{{ panelTitle }}</h3>
          <span class="ecp__pending">待验证</span>
          <span class="ecp__count">{{ total }} 条线索</span>
          <button
            v-if="isPopover"
            type="button"
            class="ecp__close"
            aria-label="收起补充发现"
            @click="closePopover"
          >收起</button>
        </div>
        <p class="ecp__desc">{{ panelDesc }}</p>
      </header>
      <p v-if="showScopeNote" class="ecp__scope-note">补充线索 · 待验证 · 不计入本课目标</p>

      <div :id="popoverId" class="ecp__groups" tabindex="0" role="region" aria-label="线索分组，可滚动查看">
      <div
        v-for="group in groups"
        :key="group.key"
        class="ecp__group"
        role="group"
        :aria-label="group.unanchored ? '未挂接现有概念分组' : `锚点概念：${group.label}`"
      >
        <div class="ecp__anchor-col">
          <span
            class="ecp__anchor"
            :class="{ 'ecp__anchor--loose': group.unanchored }"
            :title="group.unanchored ? '课堂里出现、尚未挂接到现有概念节点' : `锚点概念：${group.label}`"
          >
            <span class="ecp__anchor-mark" aria-hidden="true" />
            <span class="ecp__anchor-label">{{ group.label }}</span>
          </span>
          <span class="ecp__anchor-note">{{ group.unanchored ? '尚未挂接现有概念' : '锚点概念' }} · {{ group.items.length }} 条线索</span>
        </div>

        <ul class="ecp__nodes">
          <li v-for="item in group.items" :key="item.key" class="ecp__branch">
            <article class="ecp__card">
              <div class="ecp__card-main">
                <header class="ecp__card-head">
                  <h4 class="ecp__label" :title="item.label">{{ item.label }}</h4>
                  <span v-if="item.kindLabel" class="ecp__kind">{{ item.kindLabel }}</span>
                </header>
                <p class="ecp__claim" :title="item.claim">{{ item.claim }}</p>
                <ul class="ecp__tags" aria-label="线索分诊标签">
                  <li class="ecp__tag" :class="{ 'ecp__tag--unsettled': item.relationUnsettled }">
                    <span class="ecp__tag-key">关系</span>{{ item.relationLabel }}
                  </li>
                  <li class="ecp__tag" :class="{ 'ecp__tag--unsettled': item.noveltyUnsettled }">
                    <span class="ecp__tag-key">{{ isAdmin ? '新颖度' : '新鲜度' }}</span>{{ item.noveltyLabel }}
                  </li>
                  <li class="ecp__tag" :class="{ 'ecp__tag--unsettled': item.relevanceUnsettled }">
                    <span class="ecp__tag-key">{{ isAdmin ? '相关度' : '关联阶段' }}</span>{{ item.relevanceLabel }}
                  </li>
                  <li
                    v-if="item.confidenceText"
                    class="ecp__confidence"
                    title="参考把握：模型对这条线索的判断把握，不代表掌握度"
                  >
                    {{ isAdmin ? '线索置信度' : '参考把握' }} <b>{{ item.confidenceText }}</b>
                  </li>
                </ul>
                <p
                  v-if="item.suggestedAnchor"
                  class="ecp__suggested"
                  title="模型为这条线索提出的锚点，在主图概念节点中未找到；仅作弱线索，不算已挂接概念"
                >模型提出锚点：{{ item.suggestedAnchor }}（主图未找到）</p>
              </div>
              <div class="ecp__card-side">
                <blockquote v-if="item.quote" class="ecp__quote" :title="item.quote">
                  <p>“{{ item.quote }}”</p>
                </blockquote>
                <footer class="ecp__foot">
                  <span class="ecp__source"><span class="ecp__foot-key">来源</span>{{ item.sourceLabel }}</span>
                  <span v-if="!isAdmin && item.createdAtText" class="ecp__record">课堂记录 · {{ item.createdAtText }}</span>
                  <dl v-if="isAdmin" class="ecp__prov" aria-label="线索出处">
                    <div v-if="item.sessionId" class="ecp__prov-item"><dt>会话</dt><dd :title="item.sessionId">{{ item.sessionId }}</dd></div>
                    <div v-if="item.messageId" class="ecp__prov-item"><dt>消息</dt><dd>#{{ item.messageId }}</dd></div>
                    <div v-if="item.taskId" class="ecp__prov-item"><dt>任务</dt><dd :title="item.taskId">{{ item.taskId }}</dd></div>
                    <div v-if="item.pathId" class="ecp__prov-item"><dt>路径</dt><dd :title="item.pathId">{{ item.pathId }}</dd></div>
                    <div v-if="item.candidateId" class="ecp__prov-item"><dt>候选</dt><dd :title="item.candidateId">{{ item.candidateId }}</dd></div>
                    <div v-if="item.createdAtText" class="ecp__prov-item"><dt>记录于</dt><dd :title="item.createdAt">{{ item.createdAtText }}</dd></div>
                  </dl>
                </footer>
              </div>
            </article>
          </li>
        </ul>
      </div>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useIsDark } from '@/composables/useIsDark'

const props = withDefaults(
  defineProps<{
    /** 后端 data.emergentCandidates；缺失/空 → 整个面板不渲染 */
    candidates?: EmergentCandidate[]
    /**
     * learner：弱化/隐藏原始 id；teacher：课堂「补充发现」口径（只换标题/说明，仍隐藏原始 id）；
     * admin：展示 sessionId/messageId/taskId 等出处
     */
    audience?: 'learner' | 'teacher' | 'admin'
    /**
     * section（默认）：图谱页/管理端的整块候选面板；
     * popover：课堂「本节要点」浮层内可折叠的「补充发现」块（折叠时只留一行触发条）。
     */
    variant?: 'section' | 'popover'
    /** 主题：不传则跟随 <html data-theme>（与 MkGraph/MkGraphExplorer 同款） */
    theme?: 'light' | 'dark'
    /** bare：宿主（知识图谱页）已用摘要条承担标题/计数/展开收起时，面板只渲染线索本体，
     *  不再重复一遍标题与说明（2027-01-01 HOME-07）。 */
    bare?: boolean
  }>(),
  {
    candidates: () => [],
    audience: 'learner',
    variant: 'section',
    theme: undefined,
    bare: false,
  }
)

const isDark = useIsDark()
const resolvedTheme = computed<'light' | 'dark'>(() => props.theme ?? (isDark.value ? 'dark' : 'light'))
const groups = computed(() => groupEmergentCandidates(props.candidates ?? []))
const total = computed(() => groups.value.reduce((sum, group) => sum + group.items.length, 0))
const isAdmin = computed(() => props.audience === 'admin')
const isTeacher = computed(() => props.audience === 'teacher')
const isPopover = computed(() => props.variant === 'popover')
const panelTitle = computed(() => (isTeacher.value ? '补充发现' : (isAdmin.value ? '课堂涌现候选' : '课堂延伸发现')))
const sectionAriaLabel = computed(() => (isTeacher.value
  ? '课堂补充发现（待验证）'
  : (isAdmin.value ? '课堂涌现候选' : '课堂延伸发现（待验证）')))
const panelDesc = computed(() => (isTeacher.value
  ? '课堂里出现、待进一步确认的新理解或问题；可供下节课或后续路径参考，不计入本课目标与掌握度'
  : (isAdmin.value
    ? '课堂里出现、尚未纳入契约的新理解或问题；仅作线索，不计入掌握度'
    : '课堂里出现、待进一步确认的新理解或问题；不计入掌握度')))
/** popover / teacher 口径显式写「不计入本课目标」；learner section 原说明保持不变。 */
const showScopeNote = computed(() => isPopover.value || isTeacher.value)
const popoverId = `ecp-panel-${++emergentPanelSeq}`
const open = ref(false)
function toggleOpen() { open.value = !open.value }
function closePopover() { open.value = false }
</script>

<style scoped src="/src/components/mk/EmergentCandidatesPanel.css"></style>
