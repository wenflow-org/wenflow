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
      quote: asText(candidate.quote).replace(/\s+/g, ' '),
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
    :class="{ 'ecp--popover': isPopover, 'ecp--open': isPopover && open }"
    :data-theme="resolvedTheme"
    :aria-label="isTeacher ? '课堂补充发现（待验证）' : '课堂涌现候选'"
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
      <header class="ecp__head">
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

      <div :id="popoverId" class="ecp__groups" tabindex="0" role="region" aria-label="候选分组，可滚动查看">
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
          <span class="ecp__anchor-note">{{ group.unanchored ? '尚未挂接现有概念' : '锚点概念' }} · {{ group.items.length }} 条候选</span>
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
                <ul class="ecp__tags" aria-label="候选分诊标签">
                  <li class="ecp__tag" :class="{ 'ecp__tag--unsettled': item.relationUnsettled }">
                    <span class="ecp__tag-key">关系</span>{{ item.relationLabel }}
                  </li>
                  <li class="ecp__tag" :class="{ 'ecp__tag--unsettled': item.noveltyUnsettled }">
                    <span class="ecp__tag-key">新颖度</span>{{ item.noveltyLabel }}
                  </li>
                  <li class="ecp__tag" :class="{ 'ecp__tag--unsettled': item.relevanceUnsettled }">
                    <span class="ecp__tag-key">相关度</span>{{ item.relevanceLabel }}
                  </li>
                  <li
                    v-if="item.confidenceText"
                    class="ecp__confidence"
                    title="线索置信度：模型对这条线索的判断把握，不代表掌握度"
                  >
                    线索置信度 <b>{{ item.confidenceText }}</b>
                  </li>
                </ul>
                <p
                  v-if="item.suggestedAnchor"
                  class="ecp__suggested"
                  title="模型为这条候选提出的锚点，在主图概念节点中未找到；仅作弱线索，不算已挂接概念"
                >模型提出锚点：{{ item.suggestedAnchor }}（主图未找到）</p>
              </div>
              <div class="ecp__card-side">
                <blockquote v-if="item.quote" class="ecp__quote" :title="item.quote">
                  <p>“{{ item.quote }}”</p>
                </blockquote>
                <footer class="ecp__foot">
                  <span class="ecp__source"><span class="ecp__foot-key">来源</span>{{ item.sourceLabel }}</span>
                  <span v-if="!isAdmin && item.createdAtText" class="ecp__record">课堂记录 · {{ item.createdAtText }}</span>
                  <dl v-if="isAdmin" class="ecp__prov" aria-label="候选出处">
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
  }>(),
  {
    candidates: () => [],
    audience: 'learner',
    variant: 'section',
    theme: undefined,
  }
)

const isDark = useIsDark()
const resolvedTheme = computed<'light' | 'dark'>(() => props.theme ?? (isDark.value ? 'dark' : 'light'))
const groups = computed(() => groupEmergentCandidates(props.candidates ?? []))
const total = computed(() => groups.value.reduce((sum, group) => sum + group.items.length, 0))
const isAdmin = computed(() => props.audience === 'admin')
const isTeacher = computed(() => props.audience === 'teacher')
const isPopover = computed(() => props.variant === 'popover')
const panelTitle = computed(() => (isTeacher.value ? '补充发现' : '课堂涌现候选'))
const panelDesc = computed(() => (isTeacher.value
  ? '课堂里出现、尚未纳入本课契约的新理解或问题；可供下节课或后续路径设计参考，不计入本课目标与掌握度'
  : '课堂里出现、尚未纳入契约的新理解或问题；仅作线索，不计入掌握度'))
/** popover / teacher 口径显式写「不计入本课目标」；learner section 原说明保持不变。 */
const showScopeNote = computed(() => isPopover.value || isTeacher.value)
const popoverId = `ecp-panel-${++emergentPanelSeq}`
const open = ref(false)
function toggleOpen() { open.value = !open.value }
function closePopover() { open.value = false }
</script>

<style scoped>
/* 只读候选层：颜色全走 --wf-* 唯一令牌层（随 [data-theme='dark'] 翻转，theme=dark 时可局部强制）；
   不引用 mastery 的绿/红档，也不使用通过状态。虚线只表示「候选 / 未验证」的关系，不是已掌握。 */
.ecp {
  --ecp-link: var(--wf-space-4);
  --ecp-junction: 16px;
  --ecp-dash: color-mix(in srgb, var(--wf-text-muted) 58%, transparent);
  box-sizing: border-box;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-3);
  padding: var(--wf-space-4) var(--wf-space-5) var(--wf-space-5);
  border: 1px solid var(--wf-border-default);
  border-radius: var(--wf-radius-xl);
  background: var(--wf-bg-surface);
  color: var(--wf-text-primary);
}
.ecp *,
.ecp *::before,
.ecp *::after { box-sizing: border-box; }

.ecp__head { display: flex; flex-direction: column; gap: var(--wf-space-1); min-width: 0; }
.ecp__heading { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.ecp__title { margin: 0; font-size: var(--mk-fs-emphasis); font-weight: 700; line-height: 1.4; color: var(--wf-text-primary); }
.ecp__pending {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  padding: 1px var(--wf-space-2);
  border: 1px dashed var(--wf-text-muted);
  border-radius: var(--wf-radius-xs);
  background: var(--wf-bg-subtle);
  color: var(--wf-text-secondary);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
}
.ecp__pending::before { content: ''; width: 6px; height: 6px; border-radius: var(--wf-radius-pill); background: var(--wf-text-muted); }
.ecp__count { font-size: var(--mk-fs-micro); color: var(--wf-text-muted); white-space: nowrap; }
.ecp__desc { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.65; color: var(--wf-text-muted); overflow-wrap: anywhere; }

/* 多候选：桌面档限高内滚，窄屏交还页面自然滚动（390 不出现嵌套滚动手势） */
.ecp__groups {
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-4);
  min-width: 0;
  max-height: min(60vh, 600px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 2px 6px 2px 2px;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--wf-text-muted) 40%, transparent) transparent;
  border-radius: var(--wf-radius-md);
}
.ecp__groups:focus-visible { outline: 2px solid var(--wf-border-focus); outline-offset: 2px; }

/* 图谱布局：左列 = 实线/中性概念 pill；右列 = 虚线主干 + 虚线分支 → 候选节点 card */
.ecp__group { display: grid; grid-template-columns: minmax(140px, 200px) minmax(0, 1fr); align-items: start; min-width: 0; }
.ecp__anchor-col { position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: var(--wf-space-1); padding-right: var(--ecp-link); min-width: 0; }
.ecp__anchor {
  display: flex;
  align-items: center;
  gap: var(--wf-space-1);
  width: 100%;
  min-width: 0;
  padding: var(--wf-space-1) var(--wf-space-3);
  border: 1px solid var(--wf-border-default);
  border-radius: var(--wf-radius-pill);
  background: var(--wf-bg-surface);
  color: var(--wf-text-primary);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.ecp__anchor-mark { flex: none; width: 8px; height: 8px; border-radius: var(--wf-radius-pill); background: var(--wf-text-muted); }
.ecp__anchor--loose { border-style: dashed; border-color: var(--wf-text-muted); background: var(--wf-bg-subtle); color: var(--wf-text-muted); }
.ecp__anchor--loose .ecp__anchor-mark { background: transparent; border: 1px dashed var(--wf-text-muted); }
.ecp__anchor-note { font-size: var(--mk-fs-micro); line-height: 1.5; color: var(--wf-text-muted); }
.ecp__anchor-col::after { content: ''; position: absolute; top: var(--ecp-junction); right: 0; width: var(--ecp-link); border-top: 1px dashed var(--ecp-dash); }

.ecp__nodes { position: relative; display: flex; flex-direction: column; gap: var(--wf-space-3); min-width: 0; margin: 0; padding: 0 0 0 var(--ecp-link); list-style: none; }
.ecp__branch { position: relative; min-width: 0; }
.ecp__branch::before { content: ''; position: absolute; left: calc(-1 * var(--ecp-link)); top: var(--ecp-junction); width: var(--ecp-link); border-top: 1px dashed var(--ecp-dash); }
.ecp__branch::after { content: ''; position: absolute; left: calc(-1 * var(--ecp-link)); top: 0; bottom: calc(-1 * var(--wf-space-3)); border-left: 1px dashed var(--ecp-dash); }
.ecp__branch:first-child::after { top: var(--ecp-junction); }
.ecp__branch:last-child::after { bottom: auto; height: var(--ecp-junction); }
.ecp__branch:first-child:last-child::after { display: none; }

.ecp__card {
  display: grid;
  grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr);
  align-items: start;
  gap: var(--wf-space-4);
  min-width: 0;
  padding: var(--wf-space-3) var(--wf-space-4);
  border: 1px solid var(--wf-border-default);
  border-radius: var(--wf-radius-lg);
  background: var(--wf-bg-subtle);
}
.ecp__card-main,
.ecp__card-side { min-width: 0; }
.ecp__card-side { display: flex; flex-direction: column; gap: var(--wf-space-2); }
.ecp__card-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-1) var(--wf-space-2); min-width: 0; }
.ecp__label { flex: 1 1 150px; min-width: 0; margin: 0; font-size: var(--mk-fs-body); font-weight: 700; line-height: 1.45; color: var(--wf-text-primary); overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.ecp__kind { flex: none; padding: 0 var(--wf-space-2); border-radius: var(--wf-radius-xs); background: var(--wf-bg-muted); color: var(--wf-text-secondary); font-size: var(--mk-fs-micro); font-weight: 600; line-height: 1.7; white-space: nowrap; }
.ecp__claim { margin: var(--wf-space-2) 0 0; font-size: var(--mk-fs-micro); line-height: 1.7; color: var(--wf-text-secondary); overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
.ecp__tags { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-2); margin: var(--wf-space-2) 0 0; padding: 0; list-style: none; }
.ecp__tag { display: inline-flex; align-items: center; gap: var(--wf-space-1); max-width: 100%; padding: 1px var(--wf-space-2); border: 1px solid var(--wf-border-default); border-radius: var(--wf-radius-xs); color: var(--wf-text-secondary); font-size: var(--mk-fs-micro); line-height: 1.6; overflow-wrap: anywhere; }
.ecp__tag-key { color: var(--wf-text-muted); }
.ecp__tag--unsettled { border-style: dashed; color: var(--wf-text-muted); }
.ecp__confidence { display: inline-flex; align-items: center; gap: var(--wf-space-1); padding: 1px var(--wf-space-2); border-radius: var(--wf-radius-xs); background: var(--wf-bg-muted); color: var(--wf-text-secondary); font-size: var(--mk-fs-micro); line-height: 1.6; white-space: nowrap; }
.ecp__confidence b { font-weight: 700; font-variant-numeric: tabular-nums; }
/* 未命中的模型锚点：只在候选卡内弱提示，不做成实线锚点 pill（不伪装成已挂接概念） */
.ecp__suggested {
  display: inline-block;
  max-width: 100%;
  margin: var(--wf-space-2) 0 0;
  padding: 1px var(--wf-space-2);
  border: 1px dashed var(--ecp-dash);
  border-radius: var(--wf-radius-xs);
  color: var(--wf-text-muted);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.ecp__quote { margin: 0; padding: var(--wf-space-2) var(--wf-space-3); border-left: 2px solid color-mix(in srgb, var(--wf-text-muted) 45%, transparent); border-radius: 0 var(--wf-radius-sm) var(--wf-radius-sm) 0; background: var(--wf-bg-surface); }
.ecp__quote p { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.7; color: var(--wf-text-secondary); overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
.ecp__foot { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--wf-space-1) var(--wf-space-3); min-width: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--wf-text-muted); }
.ecp__source { display: inline-flex; align-items: baseline; gap: 4px; color: var(--wf-text-secondary); font-weight: 600; white-space: nowrap; }
.ecp__foot-key { color: var(--wf-text-muted); font-weight: 400; }
.ecp__record { color: var(--wf-text-muted); white-space: nowrap; }
.ecp__prov { display: flex; flex-wrap: wrap; gap: 2px var(--wf-space-3); width: 100%; min-width: 0; margin: 0; }
.ecp__prov-item { display: inline-flex; align-items: baseline; gap: 4px; min-width: 0; max-width: 100%; }
.ecp__prov dt { flex: none; color: var(--wf-text-muted); }
.ecp__prov dd { min-width: 0; margin: 0; color: var(--wf-text-muted); font-family: var(--mk-mono); font-size: var(--mk-fs-micro); overflow-wrap: anywhere; word-break: break-all; }

/* ===== 课堂「本节要点」浮层内的补充发现（A11，2026-12-20）：popover 折叠块 =====
   折叠时只露一行触发条「补充发现 N 条 · 待验证 · 不计入本课目标」；展开后复用同一套候选卡。
   仅用 --wf-* 令牌；不出现 mastery/通过 语义。 */
.ecp--popover {
  gap: var(--wf-space-2);
  padding: var(--wf-space-2) 0 0;
  border: 0;
  border-top: 1px dashed var(--wf-border-default);
  border-radius: 0;
  background: transparent;
}
.ecp__trigger {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px var(--wf-space-2);
  width: 100%;
  min-width: 0;
  padding: var(--wf-space-2) var(--wf-space-3);
  border: 1px dashed var(--wf-text-muted);
  border-radius: var(--wf-radius-md);
  background: var(--wf-bg-subtle);
  color: var(--wf-text-secondary);
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  line-height: 1.6;
  text-align: left;
  cursor: pointer;
}
.ecp__trigger:hover { border-color: var(--wf-border-focus); }
.ecp__trigger:focus-visible { outline: 2px solid var(--wf-border-focus); outline-offset: 2px; }
.ecp__trigger-count { color: var(--wf-text-primary); font-weight: 700; font-variant-numeric: tabular-nums; }
.ecp__trigger-note { color: var(--wf-text-muted); font-weight: 400; }
.ecp__trigger-arrow { margin-left: auto; color: var(--wf-text-muted); }
.ecp__scope-note { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--wf-text-muted); }
.ecp__close {
  margin-left: auto;
  padding: 0 var(--wf-space-2);
  border: 1px solid var(--wf-border-default);
  border-radius: var(--wf-radius-xs);
  background: var(--wf-bg-surface);
  color: var(--wf-text-secondary);
  font: inherit;
  font-size: var(--mk-fs-micro);
  line-height: 1.7;
  cursor: pointer;
}
.ecp__close:focus-visible { outline: 2px solid var(--wf-border-focus); outline-offset: 2px; }
.ecp--popover .ecp__title { font-size: var(--mk-fs-body); }
.ecp--popover .ecp__groups { max-height: min(46vh, 320px); }

@media (max-width: 900px) {
  .ecp__card { grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-3); }
}
/* 390 窄屏：锚点在上、候选在下，虚线主干仍连到每张候选 card；不横向滚动 */
@media (max-width: 760px) {
  .ecp { padding: var(--wf-space-3) var(--wf-space-3) var(--wf-space-4); gap: var(--wf-space-2); }
  .ecp__groups { max-height: none; overflow: visible; padding: 0; }
  .ecp__group { grid-template-columns: minmax(0, 1fr); }
  .ecp__anchor-col { flex-direction: row; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding-right: 0; }
  .ecp__anchor { width: fit-content; max-width: 100%; }
  .ecp__anchor-col::after { top: 100%; left: var(--ecp-link); right: auto; width: 0; height: 10px; border-top: 0; border-left: 1px dashed var(--ecp-dash); }
  .ecp__nodes { margin-left: var(--ecp-link); padding: 10px 0 0 var(--ecp-link); gap: var(--wf-space-3); }
  .ecp__branch::after { top: 0; bottom: calc(-1 * var(--wf-space-3)); }
  .ecp__branch:first-child::after { top: 0; }
  .ecp__branch:first-child:last-child::after { display: block; }
  .ecp__card { padding: var(--wf-space-3); }
}
</style>
