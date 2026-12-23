<template>
  <!-- ===== 路径内容面板（嵌在会话座舱 Path 页签内） =====
       2026-10-12 用户拍板：路径不再有独立详情页（?view=path 退役为深链适配层），
       路径内容统一长在座舱的阶段页签里。本组件 = 原 PathDetail.vue 的内容体
       （阶段折叠分区 + 任务行 + 资料引用 + 治理动作），去 hero / 学习者下钻
       （座舱本身就是该学习者的上下文）；「总体进度」「技术细节」随拍板一并撤，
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
      <!-- 有阶段但最近一次生成仍失败（stageDesign 失败，或失败前留下的阶段骨架）：同样要给出原因与
           页内重试。真实会话 readonly 只是收掉下线/治理菜单，恢复动作不受它影响。 -->
      <div v-if="generationFailed && stages.length" class="mk-alert mk-alert--row pjp-failed" role="alert">
        <span class="mk-alert__msg"><strong>路径生成失败</strong> · {{ failureDescription }}</span>
        <button v-if="canRetry" type="button" class="mk-alert__btn" :disabled="busy" @click="retryGeneration">重试生成</button>
      </div>
      <!-- 治理动作（2026-10-22 用户「下线路径属于比较危险操作？这个位置也不合适」）：
           下线/恢复、重试生成都是低频且带后果的动作，收进 ⋯ 菜单；刷新钮撤销——顶栏刷新
           已覆盖本面板（watch liveRefreshSeq），同屏不再出第二颗。
           动作位置收到卡头右缘（SessionCockpit 的 data-path-acts 落点），不占内容区一行。 -->
      <Teleport to="[data-path-acts]">
        <div class="pjp-acts">
        <span v-if="d.status !== 'active' && d.status !== 'completed'" class="mk-badge" :class="statusBadge(d.status)">{{ statusText(d.status) }}</span>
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

      <!-- 阶段树（2026-12-01 二轮）：每个阶段头都是独立折叠按钮（▾/▸），默认展开；
           锁定阶段仍默认收起。所有任务行常驻在展开的阶段体内，任务本身可点进「学习」定位。
           2026-10-12 拍板撤「总体进度」与「技术细节」：阶段头自带「N / M 任务」，
           工程标识（路径 id / 生成运行 id）不进运营页面。 -->
      <!-- 全部折叠（2026-12-01 收进顶栏；2026-12-06 移到阶段 Tab 栏右缘）：
           原先挂在路径卡头顶，高分屏上飘在右栏正上方、与「仅看学习者」分处两行；
           现在 Teleport 到 Tab 栏右侧的 data-stage-tools，与目标页那条右缘对齐。 -->
      <Teleport to="[data-stage-tools]">
        <button v-if="stages.length" type="button" class="mk-btn mk-btn--ghost mk-btn--sm" :aria-pressed="allCollapsed" @click="toggleAllStages">
          {{ allCollapsed ? '展开全部' : '全部折叠' }}
        </button>
      </Teleport>

      <MkEmptyState
        v-if="!stages.length"
        :tone="generationFailed ? 'error' : undefined"
        :title="generationFailed ? '路径生成失败' : '该路径尚未拆解出阶段'"
        :description="generationFailed ? failureDescription : '还没有阶段与任务。'"
        :action-text="generationFailed && canRetry ? '重试生成' : ''"
        @action="retryGeneration"
      />
      <div v-else class="pjp-body">
        <div class="pjp-main">
        <div class="pd-stack">
        <section
          v-for="(m, i) in stages"
          :key="m.id"
          class="pd-stage"
          :class="{ 'pd-stage--idle': m.status !== 'active' && m.status !== 'completed' }"
        >
          <button
            type="button"
            class="pd-stage__head pd-stage__head--toggle"
            :aria-expanded="!stageCollapsed(m)"
            @click="toggleStage(m)"
          >
            <span class="pd-stage__n" aria-hidden="true">{{ m.stageNumber || i + 1 }}</span>
            <strong class="pd-stage__title" :title="m.title">{{ m.title }}</strong>
            <span class="pd-stage__meta">{{ stageMeta(m) }}</span>
            <span v-if="m.status !== 'completed'" class="mk-badge" :class="stageStatusBadge(m.status)">{{ stageStatusText(m.status) }}</span>
            <span v-else class="visually-hidden">已完成</span>
            <span class="pd-stage__chevron" aria-hidden="true">{{ stageCollapsed(m) ? '▸' : '▾' }}</span>
          </button>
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
              v-for="(t, ti) in m.subtasks"
              :key="t.id"
              class="pd-task"
              :class="{
                'pd-task--done': t.status === 'completed',
                'pd-task--active': t.status === 'in_progress',
                'pd-task--interrupted': taskInterrupted(t),
                'pd-task--locked': m.status === 'locked',
                'pd-task--clickable': m.status !== 'locked'
              }"
              :role="m.status !== 'locked' ? 'button' : undefined"
              :tabindex="m.status !== 'locked' ? 0 : undefined"
              @click="activateTask(t, m)"
              @keydown.enter.prevent="activateTaskKey($event, t, m)"
              @keydown.space.prevent="activateTaskKey($event, t, m)"
            >
              <!-- 左侧不再用「可勾选」的方框/绿勾（2026-12-03）：改等宽子序号（1.1 / 1.2），
                   与阶段头的里程碑编号组成同一套课程结构；完成态收去行尾静默文字。 -->
              <span v-if="m.status !== 'locked'" class="pd-task__no" aria-hidden="true">{{ `${m.stageNumber || i + 1}.${ti + 1}` }}</span>
              <span class="pd-task__main">
                <strong class="pd-task__title" :title="t.title">{{ t.title }}</strong>
                <span class="pd-task__subline">
                  <span class="pd-task__sub" :title="taskSubTitle(t)">{{ taskSub(t) }}</span>
                  <button
                    v-if="firstTaskRef(t.id)"
                    type="button"
                    class="pd-task__cite"
                    :title="taskRefTitle(firstTaskRef(t.id)!)"
                    @click.stop="openMaterialRef(firstTaskRef(t.id)!)"
                    @keydown.enter.stop.prevent="openMaterialRef(firstTaskRef(t.id)!)"
                    @keydown.space.stop.prevent="openMaterialRef(firstTaskRef(t.id)!)"
                  >📎 {{ taskRefLabel(firstTaskRef(t.id)!) }}</button>
                </span>
              </span>
              <!-- 行尾状态：已完成/未开始只用静默灰字，只有进行中（蓝）与中断（琥珀）
                   保留语义色——完成不是「成就」，不该用高饱和实心块抢标题。 -->
              <span v-if="m.status !== 'locked' && t.status === 'completed'" class="pd-task__done">{{ taskLabel(t) }}</span>
              <span
                v-else-if="m.status !== 'locked' && (t.status === 'in_progress' || taskInterrupted(t))"
                class="mk-badge"
                :class="taskBadge(t.status, t)"
                :title="taskTitle(t)"
              >{{ taskLabel(t) }}</span>
              <span v-else-if="m.status !== 'locked'" class="pd-task__state">{{ taskLabel(t) }}</span>
            </div>
            <!-- .pd-none 仅作既有单测钩子保留（样式由共享 .mk-empty--line 承担，审核 #76）
                 锁定阶段的「待解锁后生成」已写在阶段头 meta，展开后不再重复一行。 -->
            <p v-if="!m.subtasks.length && m.status !== 'locked'" class="mk-empty mk-empty--line pd-none">
              该阶段暂无任务
            </p>
          </div>
        </section>
        </div>
        </div>

        <aside class="pjp-side" aria-label="路径资料与概览">
          <section class="pjp-side__block">
            <h4 class="pjp-side__title">引用资料</h4>
            <div v-if="pathMaterials.length" class="pjp-mats">
              <button v-for="mat in pathMaterials" :key="mat.key" type="button" class="pjp-mat" @click="openMaterial(mat)">
                <span class="pjp-mat__row">
                  <strong class="pjp-mat__name" :title="mat.name">{{ mat.displayName }}</strong>
                  <span class="mk-badge mk-badge--sm mk-badge--muted">{{ mat.format }}</span>
                </span>
                <span class="pjp-mat__meta">{{ mat.sectionText }} · 被 {{ mat.lessonCount }} 课引用</span>
              </button>
            </div>
            <p v-else class="pjp-side__empty">未引用外部资料</p>
          </section>

          <section class="pjp-side__block">
            <h4 class="pjp-side__title">路径概览</h4>
            <dl class="pjp-overview">
              <div v-if="overview.hours"><dt>预计耗时</dt><dd>{{ overview.hours }}</dd></div>
              <div><dt>规模</dt><dd>{{ overview.scale }}</dd></div>
              <div v-if="overview.deadline"><dt>目标时间</dt><dd>{{ overview.deadline }}</dd></div>
            </dl>
          </section>
        </aside>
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
const emit = defineEmits<{
  (e: 'changed'): void
  /** 点击任务行：宿主切到「学习」页签并定位该课 */
  (e: 'select-task', taskId: string): void
  /** 点击资料/引用：宿主打开资料预览（右侧抽屉） */
  (e: 'open-material', payload: { id: string; name: string; sectionTitle?: string | null }): void
}>()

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
  estimatedHours?: number | null
  deadline?: string | null
  deadlineText?: string | null
  milestones: PathMilestone[]
  activeGenerationRunId?: string | null
  /** 生成快照：资料包 + materialRefs（byStage/byTask）都在这里；解析失败按无资料处理 */
  aiPromptTemplate?: string | null
  /** 最近一次生成运行（后端只取最新一条）：失败原因/时间从 path_generation_runs 来 */
  generationRuns?: PathGenerationRun[]
  /** 生成快照 `_generation` 的解析结果（core/stageDesign 分步态 + lastError） */
  generationStatus?: PathGenerationStatus | null
}

interface PathGenerationStatus {
  core?: string | null
  stageDesign?: string | null
  lastError?: string | null
  updatedAt?: string | null
}

interface PathGenerationRun {
  id?: string
  phase?: string | null
  status?: string | null
  attempt?: number | null
  retryType?: string | null
  retryAllowed?: boolean | null
  errorCode?: string | null
  errorMessage?: string | null
  startedAt?: string | null
  finishedAt?: string | null
  updatedAt?: string | null
}

const d = ref<PathDetailData | null>(null)
const loading = ref(false)
const loadError = ref('')
const busy = ref(false)

/* subtasks 兜底成数组：阶段/任务计数与模板都直接读 .length，缺列时面板不应炸 */
const stages = computed<PathMilestone[]>(() =>
  (d.value?.milestones ?? []).map((m) => ({ ...m, subtasks: Array.isArray(m.subtasks) ? m.subtasks : [] }))
)

/* 真失败（路径状态 failed 或最近运行 failed/error）与「生成中还没拆阶段」是两件事。
   此前两者共用「尚未拆解出阶段」空态，页面既没有原因也没有恢复入口。 */
const latestGenerationRun = computed<PathGenerationRun | null>(() => d.value?.generationRuns?.[0] ?? null)
const generationFailed = computed(() => {
  const runState = String(latestGenerationRun.value?.status || '').toLowerCase()
  const gs = d.value?.generationStatus
  /* path.status=failed 是 core 失败的终态；stageDesign 失败时 path.status 仍是 active（骨架可学），
     失败事实只在 _generation.stageDesign / 最近 run 上。两处都要认，否则会落回「尚未拆解出阶段」。 */
  return d.value?.status === 'failed'
    || runState === 'failed' || runState === 'error'
    || gs?.core === 'failed' || gs?.stageDesign === 'failed'
})
function fmtFailureTime(value?: string | null): string {
  if (!value) return ''
  const time = new Date(value)
  if (Number.isNaN(time.getTime())) return ''
  return time.toLocaleString('zh-CN', { hour12: false })
}
const failureDescription = computed(() => {
  const run = latestGenerationRun.value
  const gs = d.value?.generationStatus
  const message = String(run?.errorMessage || '').trim()
  const lastError = String(gs?.lastError || '').trim()
  const code = String(run?.errorCode || '').trim()
  const bits: string[] = []
  if (message) bits.push(message)
  /* 最近 run 可能缺失（历史数据）或不是失败的那条：_generation.lastError 是同一失败的第二来源 */
  if (!message && lastError) bits.push(lastError)
  if (code) bits.push(`错误码：${code}`)
  const when = fmtFailureTime(run?.finishedAt || run?.updatedAt || run?.startedAt || gs?.updatedAt)
  if (when) bits.push(`失败时间：${when}`)
  return bits.length ? bits.join(' · ') : '没有记录到具体失败原因。'
})

/* ===== 路径资料与引用（2026-12-01） =====
   资料包与 materialRefs 都在路径生成快照 aiPromptTemplate 里：
   - 资料包：sceneFraming.normalizedInput.resources.materials（新旧快照层级略有差异，逐层兜底）
   - 引用：materialRefs.byStage（阶段号）/ byTask（subtaskId），生成期已逐字核对
   接口不单独返回资料清单；这里解析失败只回退「未引用外部资料」，不硬造。 */
type JsonRecord = Record<string, unknown>
interface MaterialRefView {
  materialId: string
  sectionTitle: string
  quote: string
  sourceUrl: string
  sourceTitle: string
}
interface MaterialPack {
  key: string
  id: string
  name: string
  displayName: string
  format: string
  sectionCount: number
  sectionText: string
  sourceUrl: string
  origin: 'upload' | 'web'
}
interface MaterialRow extends MaterialPack {
  lessonCount: number
}
function asRecord(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {}
}
function readText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}
function materialKeyFor(source: { materialId?: string; sourceUrl?: string; sourceTitle?: string }): string {
  if (source.materialId) return `id:${source.materialId}`
  if (source.sourceUrl) return `url:${source.sourceUrl}`
  if (source.sourceTitle) return `title:${source.sourceTitle}`
  return ''
}
function parseMaterialRefs(value: unknown): MaterialRefView[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => asRecord(item))
    .map((item) => ({
      materialId: readText(item.materialId),
      sectionTitle: readText(item.sectionTitle, item.section),
      quote: readText(item.quote, item.cite, item.text),
      sourceUrl: readText(item.sourceUrl),
      sourceTitle: readText(item.sourceTitle),
    }))
    .filter((item) => !!(item.materialId || item.sourceUrl || item.sourceTitle || item.quote))
}
const pathTemplate = computed<JsonRecord>(() => {
  const raw = d.value?.aiPromptTemplate
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try { return asRecord(JSON.parse(raw)) } catch { return {} }
})
const materialRefs = computed(() => {
  const raw = asRecord(pathTemplate.value.materialRefs)
  const byStage: Record<string, MaterialRefView[]> = {}
  const byTask: Record<string, MaterialRefView[]> = {}
  for (const [key, value] of Object.entries(asRecord(raw.byStage))) byStage[key] = parseMaterialRefs(value)
  for (const [key, value] of Object.entries(asRecord(raw.byTask))) byTask[key] = parseMaterialRefs(value)
  return { byStage, byTask }
})
const allMaterialRefs = computed<MaterialRefView[]>(() => [
  ...Object.values(materialRefs.value.byStage).flat(),
  ...Object.values(materialRefs.value.byTask).flat(),
])
const rawMaterialPacks = computed<unknown[]>(() => {
  const t = pathTemplate.value
  const scene = asRecord(t.sceneFraming)
  const containers = [
    scene,
    asRecord(scene.normalizedInput),
    asRecord(asRecord(scene.normalizedInput).normalizedInput),
    t,
    asRecord(t.normalizedInput),
    asRecord(asRecord(t.normalizedInput).normalizedInput),
    asRecord(t.normalizedInputSnapshot),
    asRecord(asRecord(t.normalizedInputSnapshot).normalizedInput),
  ]
  for (const container of containers) {
    const direct = asRecord(container.resources).materials
    if (Array.isArray(direct) && direct.length) return direct
    const nested = asRecord(container.normalizedInput)
    const nestedMaterials = asRecord(nested.resources).materials
    if (Array.isArray(nestedMaterials) && nestedMaterials.length) return nestedMaterials
  }
  return []
})
function materialFromPack(item: unknown): MaterialPack | null {
  const outer = asRecord(item)
  const pack = Object.keys(asRecord(outer.pack)).length ? asRecord(outer.pack) : outer
  const id = readText(pack.materialId, outer.materialId)
  const name = readText(pack.title, pack.name, outer.title, outer.name)
  const sourceUrl = readText(pack.sourceUrl, outer.sourceUrl)
  if (!id && !name && !sourceUrl) return null
  const sections = Array.isArray(pack.sections) ? pack.sections : []
  const toc = Array.isArray(pack.toc) ? pack.toc : []
  const sectionCount = sections.length || toc.length
  const extMatch = name.match(/\.([A-Za-z0-9]{1,8})$/)
  const ext = extMatch?.[1]?.toUpperCase() || ''
  const origin: 'upload' | 'web' = readText(pack.origin) === 'web' || (!id && !!sourceUrl) ? 'web' : 'upload'
  const format = ext === 'MARKDOWN' ? 'MD' : ext || (origin === 'web' ? 'WEB' : '资料')
  return {
    key: materialKeyFor({ materialId: id, sourceUrl, sourceTitle: name }),
    id,
    name: name || '未命名资料',
    displayName: extMatch ? name.slice(0, -extMatch[0].length) : name || '未命名资料',
    format,
    sectionCount,
    sectionText: sectionCount ? `${sectionCount} 章` : '章节数未知',
    sourceUrl,
    origin,
  }
}
const materialPacks = computed<MaterialPack[]>(() => {
  const map = new Map<string, MaterialPack>()
  for (const item of rawMaterialPacks.value) {
    const pack = materialFromPack(item)
    if (pack?.key && !map.has(pack.key)) map.set(pack.key, pack)
  }
  // 旧快照只留 refs、没留资料包：按引用补一行，避免「有引用却显示未引用资料」
  for (const ref of allMaterialRefs.value) {
    const key = materialKeyFor(ref)
    if (!key || map.has(key)) continue
    const name = ref.sourceTitle || '外部资料'
    const origin: 'upload' | 'web' = ref.materialId ? 'upload' : 'web'
    const extMatch = name.match(/\.([A-Za-z0-9]{1,8})$/)
    const ext = extMatch?.[1]?.toUpperCase() || ''
    map.set(key, {
      key,
      id: ref.materialId,
      name,
      displayName: extMatch ? name.slice(0, -extMatch[0].length) : name,
      format: ext === 'MARKDOWN' ? 'MD' : ext || (origin === 'web' ? 'WEB' : '资料'),
      sectionCount: 0,
      sectionText: '章节数未知',
      sourceUrl: ref.sourceUrl,
      origin,
    })
  }
  return [...map.values()]
})
const taskRefCount = computed(() => {
  const map = new Map<string, Set<string>>()
  for (const [taskId, refs] of Object.entries(materialRefs.value.byTask)) {
    for (const ref of refs) {
      const key = materialKeyFor(ref)
      if (!key) continue
      const set = map.get(key) || new Set<string>()
      set.add(taskId)
      map.set(key, set)
    }
  }
  return map
})
/**
 * 侧栏「引用资料」= **本路径真的引用过**的资料。
 *
 * 2026-12-05 用户走查：此前直接把路径快照里的资料包全量列出来，引用数只是加个数字，
 * 于是侧栏顶着一份 `wf-physics8（共 0 处引用）`——那份资料属于同一账号的另一条路径，
 * 在这条路径里一次都没被用过。这一栏是「本路径读了什么」，不是账号资料仓库。
 *
 * 判据用「有任意引用」而不是「有课引用」：旧快照只有 refs、没有资料包时，materialPacks
 * 是由 refs 反推出来的，那些行的 lessonCount 算不出来（taskRefCount 只按 byTask 建索引，
 * byStage 的引用不计入）。用 lessonCount > 0 会把它们误删，于是「明明有引用却显示未引用」。
 */
const pathMaterials = computed<MaterialRow[]>(() => {
  const referenced = new Set<string>()
  for (const ref of allMaterialRefs.value) {
    const key = materialKeyFor(ref)
    if (key) referenced.add(key)
  }
  return materialPacks.value
    .filter((pack) => referenced.has(pack.key))
    .map((pack) => ({ ...pack, lessonCount: taskRefCount.value.get(pack.key)?.size || 0 }))
})
const materialByKey = computed(() => new Map(pathMaterials.value.map((pack) => [pack.key, pack])))
function firstTaskRef(taskId: string): MaterialRefView | null {
  return materialRefs.value.byTask[taskId]?.[0] || null
}
function taskRefLabel(ref: MaterialRefView): string {
  const pack = materialByKey.value.get(materialKeyFor(ref))
  return [pack?.displayName || ref.sourceTitle || '资料', ref.sectionTitle].filter(Boolean).join(' · ')
}
function taskRefTitle(ref: MaterialRefView): string {
  return ref.quote || ref.sectionTitle || '查看引用资料'
}
function openMaterialRef(ref: MaterialRefView) {
  const pack = materialByKey.value.get(materialKeyFor(ref))
  if (pack?.id) {
    emit('open-material', { id: pack.id, name: pack.name, sectionTitle: ref.sectionTitle || null })
    return
  }
  const url = ref.sourceUrl || pack?.sourceUrl
  if (url && typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer')
}
function openMaterial(pack: MaterialRow) {
  if (pack.id) {
    emit('open-material', { id: pack.id, name: pack.name, sectionTitle: null })
    return
  }
  if (pack.sourceUrl && typeof window !== 'undefined') window.open(pack.sourceUrl, '_blank', 'noopener,noreferrer')
}
function activateTask(task: PathSubtask, milestone: PathMilestone) {
  if (milestone.status === 'locked') return
  emit('select-task', task.id)
}
function activateTaskKey(event: KeyboardEvent, task: PathSubtask, milestone: PathMilestone) {
  if (event.target !== event.currentTarget) return
  activateTask(task, milestone)
}
function dateText(value: unknown): string {
  const raw = readText(value)
  if (!raw) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
const overview = computed(() => {
  const hours = Number(d.value?.estimatedHours)
  const lessonCount = stages.value.reduce((sum, stage) => sum + stage.subtasks.length, 0)
  return {
    hours: Number.isFinite(hours) && hours > 0 ? `约 ${Number(hours.toFixed(1))} 小时` : '',
    scale: `${stages.value.length} 个里程碑 · ${lessonCount} 节课`,
    deadline: readText(d.value?.deadlineText) || dateText(d.value?.deadline),
  }
})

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
/* 全部折叠（2026-12-01）：路径页 14 节课全展开时整页被拉长，先收成阶段骨架再按需点开。
   2026-12-01 二轮：每个阶段头都带 ▾/▸，支持单阶段收起；锁定阶段仍默认折叠。 */
const allCollapsed = ref(false)
const expandedUnderCollapse = ref<Set<string>>(new Set())
const collapsedStages = ref<Set<string>>(new Set())
const stageCollapsed = (m: PathMilestone) => allCollapsed.value
  ? !expandedUnderCollapse.value.has(m.id)
  : m.status === 'locked' ? !expandedLocked.value.has(m.id) : collapsedStages.value.has(m.id)
function toggleStage(m: PathMilestone): void {
  if (allCollapsed.value) {
    const next = new Set(expandedUnderCollapse.value)
    if (next.has(m.id)) next.delete(m.id)
    else next.add(m.id)
    expandedUnderCollapse.value = next
    return
  }
  if (m.status === 'locked') {
    const next = new Set(expandedLocked.value)
    if (next.has(m.id)) next.delete(m.id)
    else next.add(m.id)
    expandedLocked.value = next
    return
  }
  const next = new Set(collapsedStages.value)
  if (next.has(m.id)) next.delete(m.id)
  else next.add(m.id)
  collapsedStages.value = next
}
function toggleAllStages(): void {
  allCollapsed.value = !allCollapsed.value
  expandedUnderCollapse.value = new Set()
  if (!allCollapsed.value) collapsedStages.value = new Set()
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
/* 重试入口按「是否还有可恢复的失败」判定，不再只看 path.status：
   - failed：core 失败（真实路径走 goal 画像重建）；
   - _generation.core=failed：同上（防御 run 行缺失）；
   - stageDesign 失败（path.status 仍 active）：虚拟会话经会话级协调器补齐；
     真实会话（readonly）的管理端入口只支持 failed 行，故不在这里给必 409 的按钮。 */
const generationRunFailed = computed(() => {
  const runState = String(latestGenerationRun.value?.status || '').toLowerCase()
  return runState === 'failed' || runState === 'error'
})
const canRetry = computed(() => {
  const cur = d.value
  if (!cur) return false
  /* 已下线/已完成是治理终态，后台失败不得再提供重试入口。 */
  if (cur.status === 'archived' || cur.status === 'completed') return false
  if (cur.status === 'failed' || cur.generationStatus?.core === 'failed') return true
  if (cur.generationStatus?.stageDesign === 'failed') return true
  return !props.readonly && generationRunFailed.value && latestGenerationRun.value?.retryAllowed !== false
})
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
.pjp { display: flex; flex-direction: column; min-height: 0; height: 100%; }
/* 骨架版式（形状）走 MkSkeleton；本类只管外层堆叠 */
.pd-skel { display: grid; gap: var(--wf-space-4); }
/* 宽屏：左阶段树独立滚动 / 右资料与概览独立滚动；<1280 右栏折到顶部。
   2026-12-06 宽屏复查（用户「里程碑说明在卡片刚过 55% 就折行、右栏被挤出屏幕」）：
   右栏 1280 档仍是 320；≥1440 起放宽到 minmax(360, 420)，与目标页右栏同宽同线，
   高分屏上的「6 个里程碑 · 5 节课」不再被截断。 */
.pjp-body { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 320px; }
@media (min-width: 1440px) {
  .pjp-body { grid-template-columns: minmax(0, 1fr) minmax(360px, 420px); }
}
@media (min-width: 2800px) {
  .pjp-body { grid-template-columns: minmax(0, 1fr) 440px; }
}
.pjp-main { min-width: 0; min-height: 0; overflow-y: auto; padding: 12px 20px 16px; }
/* 右侧资料栏（2026-12-09 框套框审计）：原先整栏铺 --mk-surface-2 灰底，是「白卡内大面积
   灰底铺块」。改为与正文同白底，靠左侧 1px 线分区——与座舱「目标」页右栏同一处理。 */
.pjp-side {
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 16px 16px;
  border-left: 1px solid var(--mk-line);
}
.pjp-side__block { display: grid; gap: var(--wf-space-2); }
.pjp-side__block + .pjp-side__block { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--mk-line); }
.pjp-side__title {
  margin: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  color: var(--mk-faint);
  letter-spacing: 0.04em;
}
.pjp-mats { display: grid; gap: var(--wf-space-2); }
/* 资料按钮：右栏已是白底，按钮保留描边框（它可点，需要边界），底走白面而不是灰面 */
.pjp-mat {
  display: grid;
  gap: var(--wf-space-1);
  width: 100%;
  padding: 9px 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface);
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.pjp-mat:hover { border-color: rgba(47, 106, 224, 0.3); background: var(--mk-hover-surface); }
.pjp-mat:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; }
.pjp-mat__row { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.pjp-mat__name {
  flex: 1;
  min-width: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pjp-mat__meta { min-width: 0; overflow-wrap: anywhere; font-size: var(--mk-fs-micro); color: var(--mk-muted); font-variant-numeric: tabular-nums; }
.pjp-side__empty { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.pjp-overview { margin: 0; display: grid; gap: var(--wf-space-2); }
.pjp-overview > div { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-3); }
.pjp-overview dt { font-size: var(--mk-fs-micro); color: var(--mk-faint); flex: none; }
/* 2026-12-06：原 dd 不收缩，「6 个里程碑 · 5 节课」在窄右栏里把卡片顶出屏幕右缘
   （右边框消失、末尾被裁）。允许收缩 + 任意断行，值仍右对齐。 */
.pjp-overview dd { margin: 0; min-width: 0; overflow-wrap: anywhere; font-size: var(--mk-fs-micro); color: var(--mk-ink); font-weight: 600; text-align: right; }
@media (max-width: 1023px) {
  /* 与 Goal 页同一断点、同一堆叠顺序（2026-12-03）：先正文后概览，不再把右栏翻到顶部 */
  .pjp-body { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto; }
  .pjp-side { max-height: none; border-left: 0; border-top: 1px solid var(--mk-line); }
  .pjp-main { padding: 12px 14px 16px; }
}

/* 动作行（原 hero actions 收敛成一行；弱化不与页签头抢层级） */
.pjp-acts { display: inline-flex; align-items: center; gap: var(--wf-space-2); }
/* 治理菜单遮罩：菜单开着时吃掉「点空白关菜单」的那一下，不落到下层任务行 */
.pjp-menu__scrim { position: fixed; inset: 0; z-index: var(--mk-z-menu); }

/* stagecard（原型 .stagecard：整卡描边、头浅底、体下沉任务行；2026-10-18 起常开不折叠）。
   2026-12-09 框套框审计：本面板整套长在宿主的 section.mk-card 里，原先每个阶段再画一张
   描边圆角卡、每条任务再画一张 → 「白卡 → 白卡 → 白卡」三层。现在阶段之间只用 1px 线
   分段，任务行也只用行线：卡片的边界由宿主那张卡统一承担。 */
.pd-stack { display: grid; gap: 0; }
.pd-stage {
  overflow: hidden;
  border-top: 1px solid var(--mk-line);
}
.pd-stage:first-child { border-top: 0; }
.pd-stage__head {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  width: 100%;
  padding: 12px 0;
  border: 0;
  background: transparent;
  font: inherit;
  color: inherit;
  text-align: left;
}
.pd-stage__head--toggle { cursor: pointer; }
.pd-stage__head--toggle:hover { background: var(--mk-hover-surface); }
.pd-stage__head--toggle:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: -2px; }
.pd-stage__chevron { flex: none; width: 14px; text-align: center; color: var(--mk-muted); font-size: var(--mk-fs-body); }
/* 里程碑编号：实心亮蓝圆 → 全站统一的浅蓝软标（2026-12-03 降噪），等宽数字对齐 */
.pd-stage__n {
  min-width: 22px; height: 22px; padding: 0 5px; border-radius: var(--wf-radius-xs);
  display: grid; place-items: center; flex: none;
  font-family: var(--mk-mono); font-size: var(--mk-fs-micro); font-weight: 600;
  background: var(--mk-blue-bg); color: var(--mk-blue-text);
  font-variant-numeric: tabular-nums;
}
.pd-stage--idle .pd-stage__n { background: var(--mk-surface-3); color: var(--mk-muted); }
.pd-stage__title {
  flex: 1; min-width: 0;
  font-size: var(--mk-fs-body);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.pd-stage__meta { color: var(--mk-muted); font-size: var(--mk-fs-micro); white-space: nowrap; }
.pd-stage__body {
  display: grid; gap: var(--wf-space-2);
  padding: 0 0 12px;
  border-top: 1px solid var(--mk-line);
  padding-top: 12px;
}
/* 阶段内容层（#54）：描述/目标/核心概念/预计学时；与任务行同栏，底部分隔开 */
.pd-stage__brief { display: grid; gap: var(--wf-space-2); padding-bottom: 8px; border-bottom: 1px solid var(--mk-line); }
/* 宽屏阅读区：阶段说明/目标限 64em，右栏 320px 之外再多出来的宽度也不把正文拉成百字长行 */
/* 里程碑说明与目标（2026-12-06 宽屏复查）：原锁 64em，高分屏上在卡片刚过 55% 就折行、
   与下方满宽的任务行列节奏脱节。现在随左栏满宽；状态标在阶段头独立一行，不需要右侧让位。 */
.pd-stage__desc { margin: 0; color: var(--mk-muted); font-size: var(--mk-fs-body); }
.pd-stage__goal { margin: 0; color: var(--mk-ink); font-size: var(--mk-fs-body); }
.pd-stage__brief-label { margin-right: 6px; color: var(--mk-faint); font-size: var(--mk-fs-micro); font-weight: 600; }
.pd-stage__brief-meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-2); }
.pd-stage__hours { color: var(--mk-faint); font-size: var(--mk-fs-micro); font-family: var(--mk-mono); }

/* taskrow（原型 .taskrow：左子序号 + 任务名/副行 + 行尾静默状态；--done/--active 修饰）。
   2026-12-09 框套框审计：任务行原先每条都是描边圆角白卡，嵌在阶段卡里、阶段卡又嵌在宿主
   section.mk-card 里——三层白卡。现在任务只靠行线分隔，可点区域用左侧留白 + hover 底表达。 */
.pd-task {
  display: flex;
  align-items: flex-start;
  gap: var(--wf-space-2);
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-top: 1px solid color-mix(in srgb, var(--mk-line) 55%, transparent);
  border-radius: 0;
  background: transparent;
  font: inherit;
  color: inherit;
  text-align: left;
}
.pd-task:first-of-type { border-top: 0; }
.pd-task--clickable:hover { background: var(--mk-hover-surface); }
/* 子序号：等宽、淡灰、tabular-nums，与里程碑编号同一套结构；不再画方框（避免读成可勾选） */
.pd-task__no {
  flex: none; min-width: 28px; margin-top: 1px;
  font-family: var(--mk-mono); font-size: var(--mk-fs-micro);
  color: var(--mk-faint); font-variant-numeric: tabular-nums;
  line-height: 1.5; letter-spacing: 0.02em;
}
/* 完成/未开始：行尾静默文字，不给底色与字重 */
.pd-task__done,
.pd-task__state {
  flex: none; color: var(--mk-faint);
  font-size: var(--mk-fs-micro); font-weight: 400; white-space: nowrap;
}
.pd-task--done .pd-task__title { color: var(--mk-muted); font-weight: 400; }
/* 未解锁阶段的任务行：没有状态徽章，读作「还不能动手」。
   不压整行 opacity（2026-12-13 对比度复核：.55 会把课名与副行压到 2.3:1、2.2:1），
   标题留 muted、副行降 faint，两级都仍在 AA 以上。 */
.pd-task--locked .pd-task__title { font-weight: 400; color: var(--mk-muted); }
.pd-task--locked .pd-task__sub { color: var(--mk-faint); }
/* 有课堂会话但任务未完成（timeout 等）：路径页与学习页同标「中断」，不再显示「未开始」 */
.pd-task--clickable { cursor: pointer; }
.pd-task--clickable:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; }
.pd-task__main { display: grid; gap: 2px; flex: 1; min-width: 0; }
.pd-task__title { font-size: var(--mk-fs-body); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pd-task__subline { display: flex; align-items: center; gap: var(--wf-space-1); min-width: 0; flex-wrap: wrap; }
.pd-task__sub { color: var(--mk-muted); font-size: var(--mk-fs-micro); }
/* 任务级资料引用：浅灰胶囊跟在「拆解 · 25 分钟」后，点开直接看命中资料 */
.pd-task__cite {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 1px 7px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-pill);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  font: inherit;
  font-size: var(--mk-fs-micro);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.pd-task__cite:hover { color: var(--mk-ink); border-color: rgba(47, 106, 224, 0.3); }
.pd-task__cite:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; }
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
