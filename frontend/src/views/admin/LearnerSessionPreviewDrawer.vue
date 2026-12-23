<template>
  <!-- 课堂只读预览抽屉（2026-11-11 学习者详情评审 P1）：
       行点击不再整页跳到课堂监控，先在本抽屉里看这节课的只读对话记录与单课总结；
       需要完整监控时再由抽屉头部的「展开全屏监控」进入原课堂页。
       数据复用 /admin/session-console/:id（与 SessionCockpit 同一只读端点），打开时才请求。 -->
  <div v-if="open" class="mk-drawer">
    <div ref="maskRef" class="mk-drawer__mask"></div>
    <aside
      ref="panelRef"
      class="mk-drawer__panel mk-drawer__panel--xl ld-sess-drawer"
      role="dialog"
      aria-modal="true"
      :aria-label="dialogLabel"
    >
      <header class="mk-drawer__head">
        <div class="mk-drawer__heading">
          <h3 class="mk-drawer__title" :title="title">{{ title }}</h3>
          <span class="mk-drawer__sub">{{ subText }}</span>
          <!-- 课堂 ID（2026-12-05 走查 P0）：原先占学习者详情会话列表的独立一列，
               142px 的等宽机器串把「课堂」主列压到 257px、任务标题整列截断。
               ID 只在排查时用得上，收进抽屉副标题并给复制入口；列表不再为它让宽。 -->
          <span v-if="sessionId" class="ld-sess-drawer__id">
            <code :title="sessionId">{{ sessionId }}</code>
            <button type="button" class="mk-link ld-sess-drawer__copy" @click="copyId">{{ copied ? '已复制' : '复制 ID' }}</button>
          </span>
        </div>
        <div class="ld-sess-drawer__actions">
          <button type="button" class="mk-btn mk-btn--sm" @click="emit('expand')">展开全屏监控</button>
          <button type="button" class="mk-drawer__close" aria-label="关闭" @click="emit('close')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
        </div>
      </header>

      <div class="mk-drawer__body ld-sess-drawer__body">
        <MkLoading v-if="loading" min text="读取课堂记录…" />
        <MkEmptyState
          v-else-if="error"
          tone="error"
          title="课堂记录读取失败"
          :description="error"
          action-text="重试"
          @action="load"
        />
        <template v-else>
          <!-- 学习目标在 goal 会话里就是抽屉标题（2026-12-09 抽屉审计）：标题那时取
               goalDescription，正文第一段又原样印一遍，同一屏三行同一句话。这里只在标题
               没承担它的时候（课堂会话、或目标为空回落「目标对话记录」）才单独起一段。 -->
          <section v-if="goalDescription && title !== goalDescription" class="ld-sess-block">
            <h4 class="ld-sess-block__h">学习目标</h4>
            <p class="ld-sess-block__text">{{ goalDescription }}</p>
          </section>

          <!-- 降级总结（2026-12-05 抽屉走查）：超时 / 收尾失败的课堂，后端 wrapup 走
               `timeout-fallback` 兜底，四段文字全是占位句——「本次会话未正常结束，为你保留了
               基础学习记录」「暂未确认掌握的知识点」「未生成学习评价」「重新开始本节…」。
               这些句子对运营零信息量，却各占一个带标题的段落，把真正有内容的知识点进度
               和对话记录挤到半屏之下。现在降级时只留一行灰色说明，真实字段（知识点进度）
               照旧列出，不跟着一起收掉。 -->
          <p v-if="degraded" class="ld-sess-stalled">{{ degradedLine }}</p>

          <section v-if="hasLessonPhase" class="ld-sess-block">
            <div class="ld-sess-block__head">
              <h4 class="ld-sess-block__h">课堂节奏与支架</h4>
              <div class="ld-sess-phase__badges">
                <span class="mk-badge">{{ lessonPhaseLabelText }}</span>
                <span class="mk-badge">{{ lessonPhase.profile === 'compact' ? '精简轨' : '完整轨' }}</span>
                <span v-if="lessonPhase.overloadDowngraded" class="mk-badge mk-badge--warn">过载降级</span>
                <span v-if="lessonPhase.scaffoldFaded" class="mk-badge mk-badge--ok">直测退场</span>
                <span v-if="lessonPhase.scaffoldReclaimed" class="mk-badge mk-badge--warn">支架回收</span>
                <span v-if="Number(lessonPhase.challengesUpheld || 0) > 0" class="mk-badge mk-badge--ok">质疑成立 {{ lessonPhase.challengesUpheld }}</span>
              </div>
            </div>
            <div v-if="phaseAdvances.length" class="ld-sess-advances">
              <span v-for="(item, idx) in phaseAdvances" :key="idx" class="ld-sess-advance">{{ item }}</span>
            </div>
          </section>

          <section v-if="!degraded || knowledgeRows.length" class="ld-sess-block">
            <div class="ld-sess-block__head">
              <h4 class="ld-sess-block__h">单课总结</h4>
              <span v-if="wrapupStatus" class="mk-badge" :class="wrapupStatus === 'complete' ? 'mk-badge--ok' : 'mk-badge--warn'">
                {{ wrapupStatus === 'complete' ? '总结完整' : '降级总结' }}
              </span>
            </div>
            <!-- 降级时先出真实的部分：知识点认到哪一步 -->
            <div v-if="degraded && knowledgeRows.length" class="ld-sess-kps">
              <div v-for="k in knowledgeRows" :key="k.name" class="ld-sess-kp">
                <span class="ld-sess-kp__name">{{ k.name }}</span>
                <span class="mk-minibar ld-sess-kp__bar">
                  <i class="mk-minibar__fill" :style="{ width: k.progress + '%' }"></i>
                </span>
                <span class="ld-sess-kp__pct">{{ k.progress }}%</span>
              </div>
            </div>
            <template v-if="!degraded && summaryBlocks.length">
              <div v-for="b in summaryBlocks" :key="b.label" class="ld-sess-sum">
                <span class="ld-sess-sum__label">{{ b.label }}</span>
                <p class="ld-sess-sum__text">{{ b.text }}</p>
              </div>
              <ul v-if="takeaways.length" class="ld-sess-takeaways">
                <li v-for="(t, i) in takeaways" :key="i">{{ t }}</li>
              </ul>
              <div v-if="extraActions.length" class="ld-sess-sum">
                <span class="ld-sess-sum__label">后续行动</span>
                <ul class="ld-sess-takeaways">
                  <li v-for="(t, i) in extraActions" :key="i">{{ t }}</li>
                </ul>
              </div>
            </template>
            <!-- 空态两行原本同义复读（「暂无总结 / 暂无课后总结」），第二行改成说清
                 为什么没有——这一栏的空缺在 completed 课堂上是异常，在未终态时是正常的 -->
            <p v-else-if="!degraded" class="mk-empty mk-empty--line">
              {{ '该课堂暂无总结' }}
              <span class="ld-sess-empty__hint">{{ wrapupEmptyHint }}</span>
            </p>
          </section>

          <section class="ld-sess-block">
            <div class="ld-sess-block__head">
              <h4 class="ld-sess-block__h">对话记录</h4>
              <!-- 2026-12-21 用户走查：列表「回合」只数学习者消息，抽屉这里数的是全部消息；
                   只写「1 条」会与列表的「0 回合」互相打架。补上学习者发言数并说明总数口径。 -->
              <span v-if="messages.length" class="mk-card__meta ld-sess-msgs__count" :title="messagesMetaTitle">{{ messages.length }} 条 · 学习者 {{ learnerMessageCount }} 次发言</span>
            </div>
            <div v-if="messages.length" class="ld-sess-msgs">
              <div v-for="(m, i) in messages" :key="i" class="ld-sess-msg" :class="`is-${m.role}`">
                <span class="ld-sess-msg__role">{{ m.role === 'assistant' ? '老师' : '学习者' }}</span>
                <!-- 与全屏课堂同一套 markdown-it + DOMPurify 渲染；抽屉此前纯文本插值，星号/标题/代码块裸奔 -->
                <div class="ld-sess-msg__text" v-html="renderAiMessageHtmlCached(m.content)"></div>
                <span v-if="m.time" class="ld-sess-msg__time">{{ fmtTime(m.time) }}</span>
              </div>
            </div>
            <p v-else class="mk-empty mk-empty--line">{{ '该课堂暂未记录可展示消息' }}</p>
          </section>
        </template>
      </div>
    </aside>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { statusText } from './statusText'
import { buildLessonWrapup } from './cockpitWrapup'
import { uniqueExtraActions } from './learnerWrapupActions'
import { asRecord, firstText } from './cockpitFormat'
import { copyText } from '@/utils/clipboard'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import { useOverlay, useMaskClose } from './useOverlay'
import { useEscape } from './useEscape'
import { renderAiMessageHtmlCached } from '@/utils/sanitize'

const props = defineProps<{
  open: boolean
  sessionId: string
}>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'expand'): void }>()

interface ConsoleMessage {
  role: string
  content: string
  time: string | null
}

const payload = ref<Record<string, unknown> | null>(null)
const loading = ref(false)
const error = ref('')
const maskRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
let loadSeq = 0

const teaching = computed(() => asRecord(payload.value?.teaching))
const goal = computed(() => asRecord(payload.value?.goal))
const kind = computed(() => firstText(payload.value?.kind))
const goalDescription = computed(() => (kind.value === 'goal' ? firstText(goal.value.description) : ''))

const title = computed(() => {
  if (kind.value === 'goal') return goalDescription.value || '目标对话记录'
  return firstText(teaching.value.taskTitle, teaching.value.topic) || '课堂记录'
})

const messages = computed<ConsoleMessage[]>(() => {
  const conversations = asRecord(payload.value?.conversations)
  const raw = kind.value === 'goal'
    ? asRecord(conversations.goal).messages
    : (teaching.value.messages ?? asRecord(conversations.learning).messages)
  return Array.isArray(raw)
    ? raw
        .map((m) => asRecord(m))
        .filter((m) => typeof m.content === 'string' && String(m.content).trim())
        .map((m) => ({
          role: String(m.role || 'user') === 'assistant' ? 'assistant' : 'user',
          content: String(m.content).trim(),
          time: typeof m.time === 'string' ? m.time : null,
        }))
    : []
})

/** 对话记录条数口径：抽屉列的是全部消息（老师 + 学习者），列表「N 次发言」只数学习者。 */
const learnerMessageCount = computed(() => messages.value.filter((m) => m.role === 'user').length)
const teacherMessageCount = computed(() => messages.value.filter((m) => m.role === 'assistant').length)
const messagesMetaTitle = computed(() =>
  `共 ${messages.value.length} 条消息（老师 ${teacherMessageCount.value} 条 · 学习者 ${learnerMessageCount.value} 条）；列表「次发言」只数学习者消息`
)

const wrapup = computed(() => asRecord(teaching.value.wrapup))
const lessonPhase = computed(() => asRecord(teaching.value.lessonPhase))
const hasLessonPhase = computed(() => typeof lessonPhase.value.phase === 'string' && lessonPhase.value.phase.length > 0)
const lessonPhaseLabelText = computed(() => firstText(lessonPhase.value.label, lessonPhase.value.phase))

const ADVANCE_REASON_LABELS: Record<string, string> = {
  orient_done: '点名完成',
  orient_cap: '点名到顶',
  learner_skip: '主动跳练',
  segment_done: '本段讲完',
  segment_cap: '分段到顶',
  check_passed: '检验通过',
  check_attempted: '检验已试',
  turn_cap: '回合上限',
  end_intent: '请求结束',
  forced_close: '强制收口',
  overload_downgrade: '过载降级',
  scaffold_faded: '直测退场',
  scaffold_reclaimed: '支架回收',
}

const phaseAdvances = computed<string[]>(() => {
  const list = lessonPhase.value.advances
  if (!Array.isArray(list)) return []
  return list
    .map((raw) => {
      const a = asRecord(raw)
      const from = firstText(a.from)
      const to = firstText(a.to)
      const reason = firstText(a.reason)
      if (!from || !to || !reason) return ''
      const reasonLabel = ADVANCE_REASON_LABELS[reason] || reason
      const turn = Number(a.totalTurns ?? 0)
      return `${from} → ${to} · ${reasonLabel} (R${Number.isFinite(turn) ? turn : 0})`
    })
    .filter(Boolean)
})
const wrapupStatus = computed(() => firstText(wrapup.value.status))
const lessonWrapup = computed(() => buildLessonWrapup({ wrapup: wrapup.value }))
const summaryBlocks = computed(() => {
  const w = lessonWrapup.value
  if (!w) return []
  return [
    { label: '主题摘要', text: w.topicSummary },
    { label: '知识总结', text: w.knowledgeSummary },
    { label: '学习评估', text: w.learningEvaluation },
    { label: '练习建议', text: w.practiceAdvice },
  ].filter((b) => b.text)
})
const takeaways = computed(() => {
  const w = lessonWrapup.value
  if (!w) return []
  return w.keyTakeaways.filter(Boolean)
})
/** actionPlan 与 practiceAdvice 常是同一批建议：后端把 actionPlan 合成编号多行
 *  practiceAdvice，整串精确比较命中不了。逐条归一化后只补其它块没展示过的（见 learnerWrapupActions）。 */
const extraActions = computed(() => {
  const w = lessonWrapup.value
  if (!w) return []
  return uniqueExtraActions({ practiceAdvice: w.practiceAdvice, keyTakeaways: w.keyTakeaways, actionPlan: w.actionPlan })
})

const subText = computed(() => {
  // 进行态只由抽屉 body 的 MkLoading 表达；头部再写一句会同时出现两个加载信号
  if (loading.value) return ''
  const status = statusText(firstText(teaching.value.status, goal.value.status))
  const start = fmtTime(firstText(teaching.value.startTime, payload.value?.createdAt as string))
  return [status, start].filter(Boolean).join(' · ') || '只读预览'
})

/* 降级总结（2026-12-05 抽屉走查）：超时 / 收尾失败的课堂，后端 wrapup 走 `timeout-fallback`，
   summary 里四段全是固定占位句。判定直接认 wrapup 自己的降级标记（summary-only /
   sources.summary 含 fallback），而不是看总结块是否为空——占位句非空，看空判不出来。 */
const degraded = computed(() => lessonWrapup.value?.degraded === true)
const rawStatus = computed(() => String(firstText(teaching.value.status, goal.value.status) || '').toLowerCase())
const degradedLine = computed(() => {
  const status = statusText(rawStatus.value) || '未完成'
  const why = rawStatus.value === 'timeout'
    ? '课堂超时中断'
    : rawStatus.value === 'failed' || rawStatus.value === 'finalization_failed'
      ? '课堂异常中断'
      : '课堂未跑完'
  return `${status}：${why}。`
})
/** 降级时仍为真的数据：知识点认到哪一步（后端 knowledgeItems 有真实 progress） */
const knowledgeRows = computed(() => {
  const w = lessonWrapup.value
  if (!w) return []
  return w.knowledgeItems
    .filter((k) => k && k.name)
    .map((k) => ({ name: String(k.name), progress: Math.max(0, Math.min(100, Number(k.progress) || 0)) }))
})
/* 非降级但缺总结：说清为什么没有，替掉原先同义复读的第二行 */
const wrapupEmptyHint = computed(() =>
  degraded.value
    ? '课堂未跑完'
    : rawStatus.value === 'completed'
      ? '课堂已完成，收尾总结缺失'
      : '课堂未到终态'
)
const dialogLabel = computed(() => `${title.value} 只读预览`)

/** 复制课堂 ID（列表已撤掉这一列，见模板注释）。沿用共享 clipboard 的降级链。 */
const copied = ref(false)
async function copyId() {
  if (!props.sessionId) return
  const ok = await copyText(props.sessionId)
  if (!ok) return
  copied.value = true
  window.setTimeout(() => { copied.value = false }, 1500)
}

/** 全站时间口径 YYYY-MM-DD HH:mm。不复用 cockpitFormat.formatTime：它出 2026/11/10 18:00:00，
 *  与本页其余时间（学习者详情的绝对时间 title）不一致。 */
function fmtTime(value?: string | null): string {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

async function load() {
  const id = props.sessionId
  if (!id) return
  const seq = ++loadSeq
  loading.value = true
  error.value = ''
  try {
    const res = await adminVirtualLearnersApi.getRealSessionConsole(id)
    if (seq !== loadSeq) return
    payload.value = asRecord(res?.data?.data ?? res?.data)
  } catch (e) {
    if (seq !== loadSeq) return
    payload.value = null
    error.value = e instanceof Error && e.message ? e.message : '课堂记录读取失败，请重试'
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(
  () => [props.open, props.sessionId] as const,
  ([open, id]) => {
    if (!open || !id) return
    if (payload.value && firstText(payload.value.sessionId) === id) return
    void load()
  },
  { immediate: true }
)

useEscape(() => props.open, () => emit('close'))
useOverlay(computed(() => props.open), panelRef)
useMaskClose(maskRef, () => emit('close'))
</script>

<style scoped>
/* 宽度走原语档位 `--xl`（2026-12-09 抽屉审计）：原先是自己一条
   `clamp(560px, 58vw, 1040px)`，1280 屏只有 742px、4K 屏靠断点另抄一遍。
   课堂记录是逐行对话，取「宽于常规」的 xl 档（880 / 4K 抬到 1040）即可。 */
.ld-sess-drawer .mk-drawer__title { overflow-wrap: anywhere; }
/* 课堂 ID 行：等宽小字 + 复制入口，安静地贴在状态/开始时间下面一行 */
.ld-sess-drawer__id { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; margin-top: 2px; }
.ld-sess-drawer__id code {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--mk-mono);
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.ld-sess-drawer__copy { flex: none; font-size: var(--mk-fs-micro); }
.ld-sess-drawer__actions { display: flex; align-items: center; gap: var(--wf-space-2); flex: none; }
.ld-sess-drawer__body { display: grid; gap: 18px; align-content: start; }
/* 中断课堂的单行说明：静音一档——它不是告警，只是「这堂课没内容」的理由 */
.ld-sess-stalled {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface-2);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
/* 降级总结里仍真实的字段：知识点进度（后端中断时也会落 progress） */
.ld-sess-kps { display: grid; gap: var(--wf-space-2); }
.ld-sess-kp { display: grid; grid-template-columns: minmax(0, 1fr) 88px 40px; align-items: center; gap: var(--wf-space-3); }
.ld-sess-kp__name { min-width: 0; overflow-wrap: anywhere; font-size: var(--mk-fs-body); color: var(--mk-ink); }
.ld-sess-kp__bar { width: 88px; }
.ld-sess-kp__pct { text-align: right; font-size: var(--mk-fs-micro); color: var(--mk-muted); font-variant-numeric: tabular-nums; }

.ld-sess-block { display: grid; gap: var(--wf-space-2); min-width: 0; }
.ld-sess-block__head { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2); }
.ld-sess-block__h {
  margin: 0;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--mk-ink);
  opacity: 0.88;
}
.ld-sess-block__head .ld-sess-block__h { flex: 1 1 auto; }
.ld-sess-phase__badges { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); align-items: center; }
.ld-sess-advances { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
.ld-sess-advance {
  padding: 2px 8px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-pill);
  background: var(--mk-surface-2);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
.ld-sess-block__text { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.7; }

.ld-sess-sum { display: grid; gap: 2px; }
.ld-sess-sum__label { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-faint); }
.ld-sess-sum__text { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
.ld-sess-empty__hint { display: block; margin-top: 2px; color: var(--mk-faint); line-height: 1.6; }
.ld-sess-takeaways { margin: 0; padding-left: 18px; display: grid; gap: var(--wf-space-1); font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.6; }

.ld-sess-msgs { display: grid; gap: var(--wf-space-3); }
.ld-sess-msg {
  display: grid;
  gap: 3px;
  padding: 9px 11px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface);
  min-width: 0;
}
.ld-sess-msg.is-user { background: var(--mk-surface-2); }
.ld-sess-msg__role { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-faint); }
.ld-sess-msg__text { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-ink); line-height: 1.7; overflow-wrap: anywhere; }
.ld-sess-msg__text :deep(p) { margin: 0 0 6px; }
.ld-sess-msg__text :deep(p:last-child) { margin-bottom: 0; }
.ld-sess-msg__text :deep(ul), .ld-sess-msg__text :deep(ol) { margin: 4px 0; padding-left: 18px; }
.ld-sess-msg__text :deep(pre) {
  margin: 6px 0; padding: 8px 10px; overflow-x: auto;
  background: var(--mk-surface-2); border: 1px solid var(--mk-line); border-radius: var(--wf-radius-sm);
}
.ld-sess-msg__text :deep(pre code) { font-family: var(--mk-mono); font-size: var(--mk-fs-micro); white-space: pre; }
.ld-sess-msg__text :deep(code) { font-family: var(--mk-mono); font-size: 0.95em; }
.ld-sess-msg__text :deep(:not(pre) > code) { padding: 1px 4px; border-radius: var(--wf-radius-xs); background: color-mix(in srgb, var(--mk-ink) 8%, transparent); }
.ld-sess-msg__text :deep(strong) { font-weight: 700; }
.ld-sess-msg__text :deep(a) { color: var(--mk-blue-text); text-decoration: underline; }
.ld-sess-msg__time { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
</style>
