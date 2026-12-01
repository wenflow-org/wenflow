<template>
  <!-- ===== 路径内容面板（嵌在会话座舱 Path 页签内） =====
       2026-10-12 用户拍板：路径不再有独立详情页（?view=path 退役为深链适配层），
       路径内容统一长在座舱的阶段页签里。本组件 = 原 PathDetail.vue 的内容体
       （阶段全展开的分区 + 治理动作），去 hero / 学习者下钻（座舱本身就是
       该学习者的上下文）；「总体进度」「技术细节」随拍板一并撤（同日走查），
       类名沿用 pd- 域。 -->
  <div class="pjp">
    <!-- 首载失败：错误态 + 重试（MkEmptyState tone=error，判例 UserDetail） -->
    <MkEmptyState
      v-if="loadError && !d"
      tone="error"
      title="路径内容加载失败"
      :description="loadError"
      action-text="重试"
      @action="load(true)"
    />
    <div v-else-if="!d" class="pd-skel" aria-hidden="true">
      <MkSkeleton variant="cards" :count="1" :h="56" :cols="1" :radius="12" />
      <MkSkeleton variant="cards" :count="4" :h="64" :cols="1" :radius="12" />
    </div>
    <template v-else>
      <div v-if="loadError" class="mk-alert mk-alert--row" role="alert">
        <span class="mk-alert__msg">{{ loadError }}</span>
        <button type="button" class="mk-alert__btn" @click="load(true)">重试</button>
      </div>
      <!-- 治理动作（2026-10-22 用户「下线路径属于比较危险操作？这个位置也不合适」）：
           下线/恢复、重试生成都是低频且带后果的动作，收进 ⋯ 菜单；刷新钮撤销——顶栏刷新
           已覆盖本面板（watch liveRefreshSeq），同屏不再出第二颗。
           动作位置收到卡头右缘（SessionCockpit 的 data-path-acts 落点），不占内容区一行。 -->
      <Teleport to="[data-path-acts]">
        <div class="pjp-acts">
        <span v-if="d.status !== 'active'" class="mk-badge" :class="statusBadge(d.status)">{{ statusText(d.status) }}</span>
        <!-- 2026-11-11（困惑测试 #20）：真实会话座舱声明只读（不可推进阶段 / 不可改会话状态），
             却在本面板挂「下线路径」红色动作且真实生效。只读模式下整个治理菜单不渲染，
             路径治理留在学习路径列表页（能力不丢）。 -->
        <div v-if="!readonly" class="mk-menu">
          <button
            type="button"
            class="mk-menu__btn"
            aria-label="路径操作"
            aria-haspopup="menu"
            :aria-expanded="menuOpen"
            :disabled="busy"
            @click="menuOpen = !menuOpen"
          >⋯</button>
          <div v-if="menuOpen" class="pjp-menu__scrim" @click="menuOpen = false"></div>
          <div v-if="menuOpen" class="mk-menu__pop" role="menu" aria-label="路径操作" @click.stop>
            <button
              v-if="canRetry"
              type="button"
              class="mk-menu__item"
              role="menuitem"
              :title="retryTitle"
              :disabled="busy"
              @click="menuOpen = false; retryGeneration()"
            >重试生成</button>
            <button
              type="button"
              class="mk-menu__item"
              :class="{ 'mk-menu__item--danger': d.status !== 'archived' }"
              role="menuitem"
              :disabled="busy"
              @click="menuOpen = false; toggleArchive()"
            >{{ d.status === 'archived' ? '恢复路径' : '下线路径' }}</button>
          </div>
        </div>
        </div>
      </Teleport>

      <!-- 阶段全展开（2026-10-18 用户走查：后台运营要「一眼看到信息」，不接受点开一个就把
           别的阶段收起）。原单开手风琴退役：阶段头只作分区标题、不再可点；所有阶段的说明与
           任务行始终渲染，长度由分区层级承担（可折叠的只有任务详情弹层，那层是补充信息）。
           2026-10-12 用户拍板撤「总体进度」与「技术细节」两块：各阶段头自带「N / M 任务」，
           总进度 % 与双分母口径注释是重复噪音；工程标识（路径 id / 生成运行 id）不进运营页面。 -->
      <MkEmptyState
        v-if="!stages.length"
        title="该路径尚未拆解出阶段"
        description="还没有阶段与任务。"
      />
      <div v-else class="pd-stack">
        <div class="pd-toolbar">
          <button type="button" class="mk-btn mk-btn--ghost mk-btn--sm" :aria-pressed="allCollapsed" @click="toggleAllStages">
            {{ allCollapsed ? '展开全部' : '全部折叠' }}
          </button>
        </div>
        <section
          v-for="(m, i) in stages"
          :key="m.id"
          class="pd-stage"
          :class="{ 'pd-stage--idle': m.status !== 'active' && m.status !== 'completed' }"
        >
          <div
            class="pd-stage__head"
            :class="{ 'pd-stage__head--toggle': allCollapsed || m.status === 'locked' }"
            :role="allCollapsed || m.status === 'locked' ? 'button' : undefined"
            :tabindex="allCollapsed || m.status === 'locked' ? 0 : undefined"
            :aria-expanded="allCollapsed || m.status === 'locked' ? !stageCollapsed(m) : undefined"
            @click="toggleStage(m)"
            @keydown.enter.prevent="toggleStage(m)"
            @keydown.space.prevent="toggleStage(m)"
          >
            <span v-if="allCollapsed || m.status === 'locked'" class="pd-stage__chevron" aria-hidden="true">{{ stageCollapsed(m) ? '▸' : '▾' }}</span>
            <span class="pd-stage__n" aria-hidden="true">{{ m.stageNumber || i + 1 }}</span>
            <strong class="pd-stage__title" :title="m.title">{{ m.title }}</strong>
            <span class="pd-stage__meta">{{ stageMeta(m) }}</span>
            <span class="mk-badge" :class="stageStatusBadge(m.status)">{{ stageStatusText(m.status) }}</span>
          </div>
          <div v-if="!stageCollapsed(m)" class="pd-stage__body">
            <!-- 阶段内容层（2026-10-06 审核 #54）：描述/目标/核心概念/预计学时，无值不渲染、不硬造。
                 2026-11-02 文案清理：核心概念徽章原挂 title「该阶段的核心概念」——与可见前缀
                 「核心概念：」逐字同义（复述），撤；预计学时的「估算值」title 是预测口径，留。 -->
            <div v-if="m.description || m.goal || m.coreConceptName || m.estimatedHours" class="pd-stage__brief">
              <p v-if="m.description" class="pd-stage__desc">{{ m.description }}</p>
              <p v-if="m.goal" class="pd-stage__goal"><span class="pd-stage__brief-label">目标</span>{{ m.goal }}</p>
              <div class="pd-stage__brief-meta">
                <span v-if="m.coreConceptName" class="mk-badge mk-badge--muted">核心概念：{{ m.coreConceptName }}</span>
                <span v-if="m.estimatedHours" class="pd-stage__hours" title="预计时长为估算值">预计 ~{{ m.estimatedHours }}h</span>
              </div>
            </div>
            <!-- 2026-10-22 用户「先去掉，我觉得没用」：任务详情弹层退役——
                 它展示的状态/类型/时长与行内重复，唯一新字段「认知负荷」不值得开一层弹窗；
                 行不再是按钮，回归纯展示（与阶段分区标题同口径）。
                 2026-10-18 拍板「所有阶段的任务行始终渲染」，故未解锁阶段仍列出任务；
                 但锁定态原先与「未开始」完全同形（同样的方框、同样的「未开始」徽章），
                 读者分不出哪些任务现在能动手（2026-11-02 评审 R54/R63）。
                 锁定行去掉复选框与状态徽章、整体压一档——信息不少，可操作性不再冒充。 -->
            <div
              v-for="t in m.subtasks"
              :key="t.id"
              class="pd-task"
              :class="{
                'pd-task--done': t.status === 'completed',
                'pd-task--active': t.status === 'in_progress',
                'pd-task--interrupted': taskInterrupted(t),
                'pd-task--locked': m.status === 'locked'
              }"
            >
              <span v-if="m.status !== 'locked'" class="pd-task__box" aria-hidden="true">✓</span>
              <span class="pd-task__main">
                <strong class="pd-task__title" :title="t.title">{{ t.title }}</strong>
                <span class="pd-task__sub" :title="taskSubTitle(t)">{{ taskSub(t) }}</span>
              </span>
              <span
                v-if="m.status !== 'locked'"
                class="mk-badge"
                :class="taskBadge(t.status, t)"
                :title="taskTitle(t)"
              >{{ taskLabel(t) }}</span>
            </div>
            <!-- .pd-none 仅作既有单测钩子保留（样式由共享 .mk-empty--line 承担，审核 #76）
                 锁定阶段的「待解锁后生成」已写在阶段头 meta，展开后不再重复一行。 -->
            <p v-if="!m.subtasks.length && m.status !== 'locked'" class="mk-empty mk-empty--line pd-none">
              该阶段暂无任务
            </p>
          </div>
        </section>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
/**
 * 路径内容面板（会话座舱 Path 页签的内容体，2026-10-12 自 PathDetail.vue 移植）。
 * 数据口径不变：全部来自 adminLearningContentApi.getPathDetail 的真实字段，
 * 原型有而接口没有的字段（验收点/关联产出/学习证据）不渲染，绝不硬造。
 * 动作口径：重试生成（只服务 failed 行，守卫自动判 core/stageDesign）、
 * 下线/恢复（恢复文案按状态分支，2026-10-06 审核 #55）。治理动作收在右缘 ⋯ 菜单；
 * 刷新跟顶栏（watch liveRefreshSeq），本面板不再出第二颗刷新。
 * 成功后 emit('changed') 让宿主（座舱）重拉路径状态，页签 meta 与 stepper 不留旧值。
 */
import { computed, ref, watch } from 'vue'
import { adminLearningContentApi } from '@/api/adminApi'
import { errMsg, liveRefreshSeq } from './live'
import { subPage, setSubPageLabel } from './store'
import { statusText, statusBadge, pathRetryTypeText } from './opsShared'
/* 任务类型字典单源（F2-2）：与 TeachingSessions 同源，两页同批枚举不得各译一套 */
import { taskTypeText, taskTypeTitle } from './statusText'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import { askConfirm, doneConfirm, failConfirm } from './useConfirm'
import { useEscape } from './useEscape'
import { toast } from '@/utils/toast'

const props = defineProps<{
  pathId: string
  /** 只读座舱（真实会话）：治理动作（下线/恢复、重试生成）不渲染 */
  readonly?: boolean
  /** 任务 → 最近一次课堂会话状态：有课堂但任务未完成时，任务行如实标「中断」，
      与 Learn 页的课节状态同一口径（2026-11-30）。 */
  taskSessions?: Record<string, string>
}>()
const emit = defineEmits<{ (e: 'changed'): void }>()

/* 契约与 PathDetail 时代一致（详情接口返回 prisma 原行） */
interface PathSubtask {
  id: string
  title: string
  status: string
  taskType: string
  estimatedMinutes: number
  completedAt?: string | null
  cognitiveLoad?: string | null
}
interface PathMilestone {
  id: string
  stageNumber: number
  title: string
  status: string
  estimatedHours?: number | null
  description?: string | null
  goal?: string | null
  coreConceptName?: string | null
  subtasks: PathSubtask[]
}
interface PathDetailData {
  title: string
  status: string
  updatedAt?: string | null
  /** 真墙钟「最近活动」（后端派生；updatedAt 会被虚拟学习者的模拟钟写成未来日期） */
  lastActivityAt?: string | null
  milestones: PathMilestone[]
  activeGenerationRunId?: string | null
}

const d = ref<PathDetailData | null>(null)
const loading = ref(false)
const loadError = ref('')
const busy = ref(false)

/* subtasks 兜底成数组：阶段/任务计数与模板都直接读 .length，缺列时面板不应炸 */
const stages = computed<PathMilestone[]>(() =>
  (d.value?.milestones ?? []).map((m) => ({ ...m, subtasks: Array.isArray(m.subtasks) ? m.subtasks : [] }))
)

/* 加载序号：刷新/换路径时旧响应丢弃（判例 UserDetail last-wins 守卫） */
let loadSeq = 0

/* 面包屑名（2026-10-12）：座舱的 subPage 不再由（已退役的）路径详情页回写可读名，
   深链/列表进来会露裸会话 id。面板持有详情接口的真标题，成功后回写——仅当本面板
   所属座舱仍是当前二级页，且现有名为空或座舱写入的泛型兜底（「学习路径」是
   buildPathDetailTitle 的无数据兜底；「目标对话 / 真实课堂」是 refresh 的 kind 兜底，
   2026-10-31 外部评审：真标题要能覆盖这两个泛型名，否则面包屑停在「学习路径 / 目标对话」）。 */
const ownerSubPageId = subPage.value?.id || ''
const GENERIC_CRUMB_LABELS = new Set(['学习路径', '目标对话', '真实课堂'])
function writeBreadcrumbLabel(title: string) {
  const sp = subPage.value
  if (!title || !sp || sp.id !== ownerSubPageId) return
  if (sp.label && !GENERIC_CRUMB_LABELS.has(sp.label)) return
  setSubPageLabel(title)
}

async function load(force = false) {
  const pid = props.pathId
  if (!pid) return
  if (loading.value && !force) return
  const seq = ++loadSeq
  loading.value = true
  if (!d.value) loadError.value = ''
  try {
    const res = await adminLearningContentApi.getPathDetail(pid)
    if (seq !== loadSeq || props.pathId !== pid) return
    const body = (res.data?.data ?? res.data ?? null) as PathDetailData | null
    if (!body) throw new Error('详情数据为空')
    d.value = body
    loadError.value = ''
    if (body.title) writeBreadcrumbLabel(String(body.title))
  } catch (e) {
    if (seq !== loadSeq || props.pathId !== pid) return
    /* 刷新失败保留旧数据（面板不白屏）并常驻标旧；首载失败走整块错误态 */
    loadError.value = d.value
      ? `刷新失败，以下为上次结果：${errMsg(e)}`
      : `暂时无法获取该路径的完整信息：${errMsg(e)}`
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(
  () => props.pathId,
  (pid) => {
    loadSeq += 1
    d.value = null
    loadError.value = ''
    if (pid) void load()
  },
  { immediate: true }
)

/* 顶栏刷新驱动本面板（2026-10-22 用户「刷新应该不需要吧，已经有刷新了」）：
   页面级刷新已由座舱 watch(liveRefreshSeq) 接住，面板不再自带刷新钮，但要跟着同一次刷新生效。 */
watch(liveRefreshSeq, () => {
  if (props.pathId) void load(true)
})

/* 治理菜单（下线/恢复、重试生成）开合：遮罩点击与 Esc 关闭，动作执行后立即收起 */
const menuOpen = ref(false)
useEscape(() => menuOpen.value, () => { menuOpen.value = false })

/* ===== 阶段/任务统计：各阶段头自带「N / M 任务」，总体 % 不再单算（2026-10-12 用户拍板撤） ===== */
const doneTasks = (m: PathMilestone) => m.subtasks.filter((t) => t.status === 'completed').length
/* 未解锁阶段默认折叠（2026-11-30）：阶段 2/3 的「0/0 任务 + 该阶段暂无任务」占了半屏，
   读起来像生成漏课。锁定阶段只留阶段头与「待解锁后生成」，需要看说明时再展开。 */
const expandedLocked = ref<Set<string>>(new Set())
/* 全部折叠（2026-12-01）：路径页 14 节课全展开时整页被拉长，先收成阶段骨架再按需点开。 */
const allCollapsed = ref(false)
const expandedUnderCollapse = ref<Set<string>>(new Set())
const stageCollapsed = (m: PathMilestone) => allCollapsed.value
  ? !expandedUnderCollapse.value.has(m.id)
  : m.status === 'locked' && !expandedLocked.value.has(m.id)
function toggleStage(m: PathMilestone): void {
  if (allCollapsed.value) {
    const next = new Set(expandedUnderCollapse.value)
    if (next.has(m.id)) next.delete(m.id)
    else next.add(m.id)
    expandedUnderCollapse.value = next
    return
  }
  if (m.status !== 'locked') return
  const next = new Set(expandedLocked.value)
  if (next.has(m.id)) next.delete(m.id)
  else next.add(m.id)
  expandedLocked.value = next
}
function toggleAllStages(): void {
  allCollapsed.value = !allCollapsed.value
  expandedUnderCollapse.value = new Set()
}
const stageMeta = (m: PathMilestone) =>
  m.status === 'locked' && !m.subtasks.length
    ? '待解锁后生成'
    : `${doneTasks(m)} / ${m.subtasks.length} 任务`

/* ===== 状态映射（与列表页 opsShared 同一套；子任务/里程碑为详情域映射） =====
   里程碑状态枚举单源 = 后端 task-completion.service.ts（建路径时 'locked' → 逐级解锁写 'active'
   → 收齐写 'completed'），**没有 'in_progress'**——那是子任务的状态词。此前里程碑映射只认
   in_progress/locked/completed，生产真值 'active' 落不到任何键：阶段头徽章裸出英文
   （statusText 字典明令禁止的漏译），且 .pd-stage--idle 的「非当前且未完成」判定对 active
   也为真 → 当前阶段与未解锁阶段视觉全同、.pd-stage__n 的蓝底高亮永不出现（31/117 条里程碑，
   2026-10-14 浏览器实测）。「进行中」与同列表的任务徽章同词，阶段与任务读到同一个状态词。 */
const milestoneText = (s: string) => ({ completed: '已完成', active: '进行中', locked: '未解锁' }[s] || '—')
const milestoneBadge = (s: string) =>
  s === 'completed' ? 'mk-badge--ok' : s === 'active' ? 'mk-badge--info' : 'mk-badge--muted'
/** 路径已下线时，里程碑行冻结在 active/locked（数据有意保留，恢复路径要用）——
 *  2026-11-11（困惑测试 #23）：展示层不能继续用「进行中 / 未解锁」这类活状态词，
 *  否则与同一页的「已下线」徽章互相矛盾。d.status==='archived' 时非完成行标「下线时快照」。 */
const pathArchived = computed(() => d.value?.status === 'archived')
const stageStatusText = (s: string) =>
  pathArchived.value && s !== 'completed' ? '下线时快照' : milestoneText(s)
const stageStatusBadge = (s: string) =>
  pathArchived.value && s !== 'completed' ? 'mk-badge--muted' : milestoneBadge(s)
const taskText = (s: string) => ({ completed: '已完成', in_progress: '进行中', todo: '未开始' }[s] || '—')
/** 课堂已发生但没走完的终态（与 SessionCockpit #135 / cockpitLessons 同集合）。 */
const INTERRUPTED_SESSION_STATUSES = new Set([
  'failed', 'error', 'abandoned', 'cancelled', 'canceled',
  'timeout', 'finalization_failed', 'discarded', 'superseded', 'next_task_start_failed'
])
const taskInterrupted = (t: PathSubtask) =>
  t.status !== 'completed' && INTERRUPTED_SESSION_STATUSES.has(String(props.taskSessions?.[t.id] || ''))
const taskLabel = (t: PathSubtask) => (taskInterrupted(t) ? '中断' : taskText(t.status))
const taskBadge = (s: string, t?: PathSubtask) =>
  t && taskInterrupted(t) ? 'mk-badge--warn'
    : s === 'completed' ? 'mk-badge--ok' : s === 'in_progress' ? 'mk-badge--info' : 'mk-badge--muted'
const taskTitle = (t: PathSubtask) => (taskInterrupted(t) ? '课堂中断，可在「学习」页签恢复' : undefined)
/** 任务副行：类型 + 预计时长；任一缺失只留另一半，两者都缺给「—」（不写「— · —」或「0 分钟」） */
const taskSub = (t: PathSubtask) => {
  const type = taskTypeText(t.taskType)
  const minutes = Number(t.estimatedMinutes)
  const dur = Number.isFinite(minutes) && minutes > 0 ? `${minutes} 分钟` : '—'
  return [type !== '—' ? type : '', dur !== '—' ? dur : ''].filter(Boolean).join(' · ') || '—'
}
const taskSubTitle = (t: PathSubtask) => taskTypeTitle(t.taskType)

/* ===== 治理动作（真实能力：下线 / 恢复 / 重试生成；成功后通知宿主刷新路径状态） ===== */
async function toggleArchive() {
  const v = d.value
  if (!v || busy.value || !props.pathId) return
  const archiving = v.status !== 'archived'
  const ok = await askConfirm({
    title: archiving ? '下线路径' : '恢复路径',
    message: archiving
      ? `确认下线「${v.title}」？\n用户端将无法继续学习该路径。`
      : restoreMessage(v.status, v.title),
    confirmText: archiving ? '下线' : '恢复',
    danger: archiving,
    /* 破坏性动作（下线）接 busy 模式（全站约定，判例 OpsContent.vue:450-467） */
    busy: archiving
  })
  if (!ok) return
  busy.value = true
  try {
    if (archiving) await adminLearningContentApi.archivePath(props.pathId)
    else await adminLearningContentApi.restorePath(props.pathId)
    /* 恢复态按真实返回值刷新：completed/failed 路径恢复后后端恒置 active，
       前端不得乐观写死（否则完成/失败态被静默抹掉，2026-10-06 审核 #55） */
    await load(true)
    toast.success(archiving ? '路径已下线' : '路径已恢复')
    emit('changed')
    if (archiving) doneConfirm()
  } catch (e) {
    toast.error(`${archiving ? '下线' : '恢复'}失败：${errMsg(e)}`)
    if (archiving) failConfirm()
  } finally {
    busy.value = false
  }
}

/** 恢复确认文案按当前状态分支（审核 #55：固定文案在 completed/failed 态不成立） */
function restoreMessage(status: string, title: string): string {
  if (status === 'completed') return `确认恢复「${title}」？\n恢复后路径重新开放，已有完成记录保留。`
  if (status === 'failed') return `确认恢复「${title}」？\n恢复后该路径重新进入学习中，可继续推进未完成阶段。`
  return `确认恢复「${title}」？恢复后用户端立即可见并继续学习该路径。`
}

/* ===== 重试生成（只服务 failed 行；与列表页 OpsContent 同口径）=====
   2026-10-22 对齐：原先对「24h 无更新」的 active 路径也开放，但重试只认虚拟会话，
   真实路径点了必 409；停滞信号已在列表页退役，这里同步收窄。 */
const canRetry = computed(() => d.value?.status === 'failed')
const retryTitle = computed(() => '该路径生成失败：系统会自动选择重建路径或补齐课程')
async function retryGeneration() {
  const v = d.value
  if (!v || busy.value || !props.pathId) return
  const ok = await askConfirm({
    title: '重试路径生成',
    message: `确认对「${v.title}」重新发起生成？\n后台异步执行，完成后路径自动更新。`,
    confirmText: '重试',
    danger: false,
    busy: true,
  })
  if (!ok) return
  busy.value = true
  try {
    const res = await adminLearningContentApi.retryGeneration(props.pathId)
    const body = res.data
    if (body?.success && body.data?.success) {
      toast.success(`已提交重试（${pathRetryTypeText(body.data.retryType)}）`)
      doneConfirm()
      await load(true)
      emit('changed')
    } else {
      toast.error(`无法重试：${body?.data?.error || body?.error || '原因未知'}`)
      failConfirm()
    }
  } catch (e) {
    toast.error(`重试失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.pjp { display: grid; gap: 12px; }
/* 骨架版式（形状）走 MkSkeleton；本类只管外层堆叠 */
.pd-skel { display: grid; gap: 14px; }

/* 动作行（原 hero actions 收敛成一行；弱化不与页签头抢层级） */
.pjp-acts { display: inline-flex; align-items: center; gap: 8px; }
/* 治理菜单遮罩：菜单开着时吃掉「点空白关菜单」的那一下，不落到下层任务行 */
.pjp-menu__scrim { position: fixed; inset: 0; z-index: var(--mk-z-menu); }

/* stagecard（原型 .stagecard：整卡描边、头浅底、体下沉任务行；2026-10-18 起常开不折叠） */
.pd-stack { display: grid; gap: 12px; }
/* 折叠开关（2026-12-01）：先看阶段骨架，再按需展开任务行。 */
.pd-toolbar { display: flex; justify-content: flex-end; }
.pd-stage {
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
  overflow: hidden;
  background: var(--mk-surface);
}
.pd-stage__head {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 12px 16px;
  border: 0;
  background: var(--mk-surface-2);
  font: inherit;
  color: inherit;
  text-align: left;
}
.pd-stage__head--toggle { cursor: pointer; }
.pd-stage__head--toggle:hover { background: var(--mk-surface-3); }
.pd-stage__head--toggle:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: -2px; }
.pd-stage__chevron { flex: none; width: 10px; color: var(--mk-muted); font-size: var(--mk-fs-micro); }
.pd-stage__n {
  width: 22px; height: 22px; border-radius: 50%;
  display: grid; place-items: center; flex: none;
  font-size: var(--mk-fs-micro); font-weight: 700;
  background: var(--mk-blue); color: var(--mk-on-fill, #ffffff);
}
.pd-stage--idle .pd-stage__n { background: var(--mk-surface-3); color: var(--mk-muted); }
/* 阶段头是分区标题而非可点控件（2026-10-18 全展开）：不给 hover/pointer 反馈，
   避免把运营读「点开会收起别的阶段」 */
.pd-stage__title {
  flex: 1; min-width: 0;
  font-size: var(--mk-fs-body);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.pd-stage__meta { color: var(--mk-muted); font-size: var(--mk-fs-micro); white-space: nowrap; }
.pd-stage__body {
  display: grid; gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--mk-line);
}
/* 阶段内容层（#54）：描述/目标/核心概念/预计学时；与任务行同栏，底部分隔开 */
.pd-stage__brief { display: grid; gap: 6px; padding-bottom: 8px; border-bottom: 1px solid var(--mk-line); }
.pd-stage__desc { margin: 0; color: var(--mk-muted); font-size: var(--mk-fs-body); }
.pd-stage__goal { margin: 0; color: var(--mk-ink); font-size: var(--mk-fs-body); }
.pd-stage__brief-label { margin-right: 6px; color: var(--mk-faint); font-size: var(--mk-fs-micro); font-weight: 600; }
.pd-stage__brief-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.pd-stage__hours { color: var(--mk-faint); font-size: var(--mk-fs-micro); font-family: var(--mk-mono); }

/* taskrow（原型 .taskrow：✓ 框 + 任务名/副行 + 状态 pill；--done/--active 修饰） */
.pd-task {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface);
  font: inherit;
  color: inherit;
  text-align: left;
}
.pd-task__box {
  width: 18px; height: 18px; flex: none; margin-top: 1px;
  border: 2px solid var(--mk-line);
  border-radius: var(--mk-radius-xs);
  display: grid; place-items: center;
  font-size: var(--mk-fs-micro); color: transparent;
}
.pd-task--done .pd-task__box { background: var(--mk-green); border-color: var(--mk-green); color: var(--mk-on-fill, #ffffff); }
.pd-task--active .pd-task__box { border-color: var(--mk-blue); }
/* 未解锁阶段的任务行：没有复选框与状态徽章，整行压到次级色，读作「还不能动手」 */
.pd-task--locked { opacity: 0.55; }
.pd-task--locked .pd-task__title { font-weight: 500; color: var(--mk-muted); }
/* 有课堂会话但任务未完成（timeout 等）：路径页与学习页同标「中断」，不再显示「未开始」 */
.pd-task--interrupted .pd-task__box { border-color: var(--mk-amber); color: var(--mk-amber); }
.pd-task__main { display: grid; gap: 2px; flex: 1; min-width: 0; }
.pd-task__title { font-size: var(--mk-fs-body); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pd-task__sub { color: var(--mk-muted); font-size: var(--mk-fs-micro); }
/* .pd-none 仅作单测钩子保留（样式由共享 .mk-empty--line 承担，审核 #76） */

/* ===== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大；zoom 档 ≥2800px→1.15、≥3600px→1.3） ===== */
@media (min-width: 2000px) {
  .pd-stage__title { font-size: var(--mk-fs-emphasis); }
  .pd-task__title { font-size: var(--mk-fs-emphasis); }
  .pd-task__sub { font-size: var(--mk-fs-body); }
}
@media (min-width: 2800px) {
  .pd-stage__title { font-size: var(--mk-fs-emphasis); }
  .pd-task__title { font-size: var(--mk-fs-emphasis); }
  .pd-task__sub { font-size: var(--mk-fs-body); }
}
@media (min-width: 3600px) {
  .pd-stage__title { font-size: var(--mk-fs-emphasis); }
  .pd-task__title { font-size: var(--mk-fs-emphasis); }
  .pd-task__sub { font-size: var(--mk-fs-emphasis); }
}
</style>
