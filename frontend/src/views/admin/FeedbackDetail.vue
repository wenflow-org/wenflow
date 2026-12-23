<template>
    <Teleport to="body">
      <div v-if="detail" ref="maskRef" class="mk-modal">
        <div ref="panelRef" class="mk-modal__panel fb-modal" role="dialog" aria-label="反馈详情">
          <div class="mk-modal__head">
            <div class="fb-modal__heading">
              <h3 class="mk-modal__title">{{ detail.userName }} 的反馈</h3>
              <!-- 反馈 ID 是运营与研发对日志的唯一定位符：给一颗复制钮
                   （2026-11-01 外部评审：此前只能手动框选 39 个字符的 id） -->
              <span class="fb-idrow">
                <span class="fb-modal__sub mono">{{ detail.id }}</span>
                <button
                  type="button"
                  class="fb-idrow__copy"
                  :aria-label="`复制反馈 ID ${detail.id}`"
                  title="复制反馈 ID"
                  @click="copyDetailId"
                >
                  <Copy :size="12" :stroke-width="2" aria-hidden="true" />
                </button>
              </span>
            </div>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeDetail"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
          </div>
          <div class="mk-modal__body fb-body">
            <!-- R10 走查：列表接口（GET /admin/feedback）返回的就是完整反馈记录（含详情字段）。
                 打开弹窗直接用行数据完整渲染；只有旧接口/降级未带详情时才走骨架占位，等详情一次补齐——
                 避免旧实现「先渲染半截壳 → await getDetail → 字段晚约 1s 闪出并把弹窗撑高」的跳动。 -->
            <div
              v-if="detailLoading"
              class="fb-skeleton"
              role="status"
              aria-live="polite"
              aria-busy="true"
              aria-label="反馈详情加载中"
            >
              <div class="fb-skeleton__pills">
                <span v-for="i in 3" :key="`p${i}`" class="mk-skeleton fb-skeleton__pill"></span>
              </div>
              <div class="fb-skeleton__facts">
                <div v-for="i in 6" :key="`f${i}`" class="fb-skeleton__cell">
                  <span class="mk-skeleton fb-skeleton__label"></span>
                  <span class="mk-skeleton fb-skeleton__value"></span>
                </div>
              </div>
              <div class="fb-skeleton__section">
                <span class="mk-skeleton fb-skeleton__label"></span>
                <span class="mk-skeleton fb-skeleton__line"></span>
                <span class="mk-skeleton fb-skeleton__line fb-skeleton__line--short"></span>
              </div>
              <div class="fb-skeleton__section">
                <span class="mk-skeleton fb-skeleton__label"></span>
                <span class="mk-skeleton fb-skeleton__field"></span>
              </div>
            </div>
            <div v-else-if="detailFailed" class="mk-alert mk-alert--row" role="alert">
              <span class="mk-alert__msg">详情加载失败：{{ detailError }}</span>
              <button type="button" class="mk-alert__btn mk-alert__act" @click="retryDetail">重试</button>
            </div>
            <template v-else>
            <!-- 首段徽章行（原型 .ovl__body 首段 pills）：状态 / 难度适配 / UI 类型 / 轮次（均为行上已有字段） -->
            <div class="fb-pills">
              <span class="mk-badge" :class="statusBadge(detail.status)">{{ statusLabel(detail.status) }}</span>
              <span v-if="detail.difficultyFit" class="mk-badge mk-badge--muted" :title="detail.difficultyFit">难度适配 {{ difficultyFitText(detail.difficultyFit) }}</span>
              <span v-if="detail.uiType" class="mk-badge mk-badge--muted" :title="detail.uiType">{{ uiTypeText(detail.uiType) }}</span>
              <span v-if="detail.roundNumber != null" class="mk-badge mk-badge--muted">轮次 {{ detail.roundNumber }}</span>
            </div>
            <!-- 事实清单（原型 dl.kv → 共享 mk-facts 栅格）：三维评分带点阵；id 类格单行省略、全文在 title。
                 2026-11-29：有用度 / 清晰度 / 难度没填时整格不渲染——三个「-」会空占显眼位置，
                 把轻量反馈摊得更散（评分是必填项，始终保留）。 -->
            <div class="mk-facts fb-facts">
              <!-- 评分值（点阵 + n/5）必须包在同一个 .fb-rating 里：.mk-facts > div 是 grid，
                   三个直接子元素会被拆成三行，4/5 就折到点阵下方（R10 走查「评分 4/5 折行」）。 -->
              <div><span>评分</span><span class="fb-rating" :class="{ 'fb-rating--low': detail.rating <= 2 }"><span class="mk-dots" :class="{ 'mk-dots--warn': detail.rating <= 2 }" role="img" :title="`评分 1-5，5 = 最好`" :aria-label="`评分 ${detail.rating}/5（1-5，5 最好）`"><i v-for="d in 5" :key="d" :class="{ 'is-on': d <= detail.rating }"></i></span><b class="mono">{{ detail.rating }}/5</b></span></div>
              <div v-if="detail.helpfulness != null"><span>有用度</span><span class="fb-rating"><span class="mk-dots" role="img" :title="`有用度 1-5，5 = 最好`" :aria-label="`有用度 ${detail.helpfulness}/5（1-5，5 最好）`"><i v-for="d in 5" :key="d" :class="{ 'is-on': d <= detail.helpfulness }"></i></span><b class="mono">{{ detail.helpfulness }}/5</b></span></div>
              <div v-if="detail.clarity != null"><span>清晰度</span><span class="fb-rating"><span class="mk-dots" role="img" :title="`清晰度 1-5，5 = 最好`" :aria-label="`清晰度 ${detail.clarity}/5（1-5，5 最好）`"><i v-for="d in 5" :key="d" :class="{ 'is-on': d <= detail.clarity }"></i></span><b class="mono">{{ detail.clarity }}/5</b></span></div>
              <div v-if="detail.difficulty != null"><span>难度</span><span class="fb-rating"><span class="mk-dots" role="img" :title="`难度 1-5，5 = 最难（数值高不代表好评）`" :aria-label="`难度 ${detail.difficulty}/5（1-5，5 最难）`"><i v-for="d in 5" :key="d" :class="{ 'is-on': d <= detail.difficulty }"></i></span><b class="mono">{{ detail.difficulty }}/5</b></span></div>
              <div><span>节点</span><strong :title="detail.agentId || ''">{{ detail.agentId ? agentText(detail.agentId) : '—' }}</strong></div>
              <div><span>策略</span><strong :title="detail.strategy || ''">{{ detail.strategy ? strategyText(detail.strategy) : '—' }}</strong></div>
              <div><span>任务 ID</span>
                <span class="fb-idrow">
                  <strong class="mono" :title="detail.taskId || ''">{{ detail.taskId || '—' }}</strong>
                  <button
                    v-if="detail.taskId"
                    type="button"
                    class="fb-idrow__copy"
                    :aria-label="`复制任务 ID ${detail.taskId}`"
                    title="复制任务 ID"
                    @click="copyField('任务 ID', detail.taskId)"
                  >
                    <Copy :size="12" :stroke-width="2" aria-hidden="true" />
                  </button>
                </span>
              </div>
              <div><span>会话</span>
                <span class="fb-idrow">
                  <strong class="mono" :title="detail.sessionId || ''">{{ detail.sessionId || '—' }}</strong>
                  <!-- 排查 Bad Case 要把会话 ID 贴进日志检索：截断的 id 没法手动选全 -->
                  <button
                    v-if="detail.sessionId"
                    type="button"
                    class="fb-idrow__copy"
                    :aria-label="`复制会话 ID ${detail.sessionId}`"
                    title="复制会话 ID"
                    @click="copyField('会话 ID', detail.sessionId)"
                  >
                    <Copy :size="12" :stroke-width="2" aria-hidden="true" />
                  </button>
                  <!-- 2026-11-11（困惑测试 #7）：处理反馈的下一步是看现场，会话 ID 原先只能复制。
                       复用只读会话座舱深链（与教学会话列表同一落点）。 -->
                  <button
                    v-if="detail.sessionId"
                    type="button"
                    class="mk-link"
                    @click="emit('openSession', detail.sessionId)"
                  >查看会话</button>
                </span>
              </div>
              <!-- 提交时间（审核 #169）：绝对时间入事实格，相对时间留列表列（另三张表同口径） -->
              <div><span>提交时间</span><strong class="mono" :title="detail.createdAtRaw">{{ fmtDateTime(detail.createdAtRaw) }}</strong></div>
            </div>

            <section v-if="detail.comment" class="fb-section">
              <header class="mk-section__head"><h4>评论</h4></header>
              <p class="fb-text">{{ detail.comment }}</p>
            </section>
            <section v-if="detail.suggestions" class="fb-section">
              <header class="mk-section__head"><h4>建议</h4></header>
              <p class="fb-text">{{ detail.suggestions }}</p>
            </section>
            <section v-if="detail.confusionPoint" class="fb-section">
              <header class="mk-section__head"><h4>困惑点</h4></header>
              <p class="fb-text">{{ detail.confusionPoint }}</p>
            </section>
            <section v-if="detail.reasonCodes.length" class="fb-section">
              <header class="mk-section__head"><h4>原因标签</h4></header>
              <div class="fb-codes">
                <span v-for="c in detail.reasonCodes" :key="c" class="mk-badge mk-badge--muted" :title="c">{{ reasonText(c) }}</span>
              </div>
            </section>

            <section class="fb-section">
              <header class="mk-section__head"><h4>内部备注</h4></header>
              <!-- 备注随状态一起提交：规则收进输入框 title，屏上不再留说明段。 -->
              <textarea v-model="noteDraft" class="fb-note" rows="3" placeholder="处理记录 / 归因 / 跟进结论" title="备注随处理动作保存，或点「仅保存备注」单独留存"></textarea>
            </section>
            <!-- 处理失败的原因留在弹窗里（2026-11-11 表单审计）：此前只有 4s toast，
                 消失后用户只看到按钮恢复、状态未变，不知道该改什么。 -->
            <div v-if="saveError" class="mk-alert" role="alert">
              <span class="mk-alert__msg">{{ saveError }}</span>
            </div>
            </template>
          </div>
          <!-- 底部动作：主次按终局性排（解决 = 主按钮；分流 / 忽略 = 次级）。
               已解决时不再挂一颗高亮的「标记已解决」——改为「重新打开」，把条目退回待处理；
               同理不再展示「忽略 / 标记已分流」（解决前的流转动作），只留备注与重新打开。
               未解决时按钮组固定四枚，不随备注内容增减（无待保存备注时「仅保存备注」置灰）。 -->
          <div v-if="!detailLoading && !detailFailed" class="mk-modal__foot fb-foot">
            <button
              type="button"
              class="mk-btn"
              :disabled="saving || !noteDirty"
              @click="saveNoteOnly"
            >仅保存备注</button>
            <button v-if="detail.status !== 'resolved'" type="button" class="mk-btn" :disabled="saving" title="判定无需处理，学习者端不可见" @click="save('dismissed')">忽略</button>
            <button v-if="detail.status !== 'resolved'" type="button" class="mk-btn" :disabled="saving" title="已确认待跟进，离开待处理数" @click="save('triaged')">标记已分流</button>
            <button
              v-if="detail.status !== 'resolved'"
              type="button"
              class="mk-btn mk-btn--primary"
              :disabled="saving"
              title="已按反馈处理完，学习者端不可见"
              @click="save('resolved')"
            >
              {{ saving ? '保存中…' : '标记已解决' }}
            </button>
            <button
              v-else
              type="button"
              class="mk-btn"
              :disabled="saving"
              title="退回待处理，重新进入待办计数"
              @click="save('new')"
            >重新打开</button>
          </div>
        </div>
      </div>
    </Teleport>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { adminFeedbackApi } from '@/api/adminApi'
import { errMsg } from './live'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import { toast } from '@/utils/toast'
import { copyText } from '@/utils/clipboard'
import { Copy } from 'lucide-vue-next'
import {
  detailFieldsOf,
  type FeedbackDetailFieldPatch,
  type FeedbackRow,
  type FeedbackStatus
} from './feedback/detail'
import {
  agentText,
  difficultyFitText,
  fmtDateTime,
  reasonText,
  statusBadge,
  statusLabel,
  strategyText,
  uiTypeText
} from './feedback/text'

/** 反馈详情弹窗（R10 从 Feedback.vue 拆出）：列表页只负责开合与结果回写，
 *  这里负责打开即完整渲染、降级骨架/错误重试、备注保存与后台详情刷新。 */
const emit = defineEmits<{
  (e: 'saved', payload: { id: string; status: FeedbackStatus; prevStatus: FeedbackStatus; internalNote: string }): void
  (e: 'refreshed', payload: { id: string; fields: FeedbackDetailFieldPatch }): void
  (e: 'openSession', sessionId: string): void
}>()

const detail = ref<FeedbackRow | null>(null)
const noteDraft = ref('')
/** 详情首载占位（仅列表未带详情字段的降级路径会用；正常路径打开即完整，无 loading 态） */
const detailLoading = ref(false)
const detailFailed = ref(false)
const detailError = ref('')
const saving = ref(false)
/** 处理动作的失败原因：常驻弹窗（不只 toast），让用户知道下一步该做什么 */
const saveError = ref('')
/** 详情请求序号：关闭/重开/连点时只认最后一次请求，旧响应不覆盖新弹窗 */
let detailRequestSeq = 0
/** 备注是否有未保存的改动：只用来决定「仅保存备注」可不可点（按钮常驻，避免组内按钮增减） */
const noteDirty = computed(() => !!detail.value && noteDraft.value.trim() !== (detail.value.internalNote || ''))

/** 弹窗统一关闭路径：提交中（saving）禁止 Esc/遮罩/✕ 误关——请求仍在跑却失去上下文。
    ✕/遮罩/Esc 全部指向本函数（与 Confirm.vue busy 拦截同款）。 */
function closeDetail() {
  if (saving.value) return
  detailRequestSeq += 1
  detailLoading.value = false
  detailFailed.value = false
  detailError.value = ''
  detail.value = null
}
/** 复制反馈 ID：成功/失败都给 toast（失败时把 id 一起打出来，手动可复制） */
async function copyDetailId() {
  const id = detail.value?.id
  if (!id) return
  const ok = await copyText(id)
  if (ok) toast.success('已复制反馈 ID')
  else toast.error(`复制失败，请手动复制：${id}`)
}
useEscape(() => !!detail.value, closeDetail)
const panelRef = ref<HTMLElement | null>(null)
const maskRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => !!detail.value), panelRef)
useMaskClose(maskRef, closeDetail)

/**
 * 详情后台刷新：不切骨架、不清空已展示字段。
 *  initial=true：列表未带详情字段（旧接口/降级）时的首载，负责骨架显隐与失败态；
 *  initial=false：列表已带全量字段，静默刷新（他人可能刚改过状态/备注），失败保留列表数据。
 */
async function refreshDetail(id: string, seq: number, initial: boolean) {
  try {
    const res = await adminFeedbackApi.getDetail(id)
    if (seq !== detailRequestSeq || detail.value?.id !== id) return
    const f = (res.data?.data ?? res.data ?? {}) as Record<string, unknown>
    const fields = detailFieldsOf(f)
    const current = detail.value
    const draftTouched = noteDraft.value !== (current.internalNote || '')
    detail.value = { ...current, ...fields, detailReady: true }
    // 用户已经在写备注时，不用后台刷新回来的旧值覆盖草稿
    if (!draftTouched) noteDraft.value = detail.value.internalNote
    // 列表行同步最新详情（交给父组件回写，关掉弹窗后列表与弹窗仍是同一份数据）
    emit('refreshed', { id, fields })
  } catch (e) {
    if (seq !== detailRequestSeq || detail.value?.id !== id) return
    if (initial) {
      detailFailed.value = true
      detailError.value = errMsg(e)
    }
  } finally {
    if (seq === detailRequestSeq && initial) detailLoading.value = false
  }
}

/** 打开弹窗：列表接口返回的就是完整记录（含有用度/清晰度/难度/备注等）——打开即完整，
 *  不再先渲染壳再补字段；仅列表未带详情时才走骨架占位。 */
async function open(r: FeedbackRow) {
  const seq = ++detailRequestSeq
  const ready = r.detailReady
  detail.value = ready ? { ...r } : { ...r, ...detailFieldsOf({}), detailReady: false }
  noteDraft.value = ready ? r.internalNote : ''
  saveError.value = ''
  detailFailed.value = false
  detailError.value = ''
  detailLoading.value = !ready
  if (!ready) {
    // 降级路径：列表没带详情（旧接口）→ 骨架占位，等详情一次补齐；不渲染半截字段再闪出
    await refreshDetail(r.id, seq, true)
    return
  }
  // 列表已带全量字段：后台静默刷新，不切 loading，已展示的字段不消失、不位移
  void refreshDetail(r.id, seq, false)
}

function retryDetail() {
  const d = detail.value
  if (!d || detailLoading.value) return
  const seq = ++detailRequestSeq
  detailFailed.value = false
  detailError.value = ''
  detailLoading.value = true
  void refreshDetail(d.id, seq, true)
}

async function copyField(label: string, text: string) {
  const ok = await copyText(text)
  if (ok) toast.success(`已复制${label}`)
  else toast.error(`复制失败，请手动复制：${text}`)
}

/** 只保存内部备注、不改处理状态（后端同一支 PUT，状态原样回传） */
async function saveNoteOnly() {
  const d = detail.value
  if (!d || saving.value) return
  saving.value = true
  saveError.value = ''
  try {
    await adminFeedbackApi.update(d.id, { status: d.status, internalNote: noteDraft.value.trim() || null })
    d.internalNote = noteDraft.value.trim()
    // 已保存的是最新备注：让仍在途的后台详情刷新作废，避免用旧值覆盖刚保存的内容
    detailRequestSeq += 1
    toast.success('备注已保存（处理状态未变）')
  } catch (e) {
    saveError.value = `备注保存失败：${errMsg(e)}。可重试，或先复制备注内容再关闭。`
  } finally {
    saving.value = false
  }
}

async function save(status: FeedbackStatus) {
  const d = detail.value
  if (!d || saving.value) return
  saving.value = true
  saveError.value = ''
  // 2026-11-29 运营走查：待处理计数按「本次状态迁移」增减，不能再用当前（可能已筛选的）
  // rows 重算——筛到「已解决」时 rows 里没有 new 行，重算会把宿主角标误清零（由父组件处理）。
  const prevStatus = d.status
  try {
    await adminFeedbackApi.update(d.id, { status, internalNote: noteDraft.value.trim() || null })
    // 已保存的是最新状态/备注：让仍在途的后台详情刷新作废，避免旧响应回写
    detailRequestSeq += 1
    d.status = status
    d.internalNote = noteDraft.value.trim()
    emit('saved', { id: d.id, status, prevStatus, internalNote: d.internalNote })
    if (status === 'resolved' || status === 'dismissed') detail.value = null
    toast.success(`已标记为${statusLabel(status)}`)
  } catch (e) {
    saveError.value = `处理失败：${errMsg(e)}。状态未改变，可重试。`
  } finally {
    saving.value = false
  }
}

defineExpose({ open })
</script>

<style scoped src="./feedback/detail.css"></style>
