/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「会话/运行」这条线的单实例状态与读数——
 * - 活跃会话判定、生命周期状态与合法操作（vlab-controls 单源）与暂停/恢复/终止/重启；
 * - 运行流水（窗口截断、展示态折叠、行内 ⋯ 删除）、筛选胶囊、按日期分组；
 * - 模拟日程的运行下拉选项与默认选中；
 * - 座舱 / 评审报告的跨页入口。
 * 不持有故事池与记忆池状态；接口与文案与拆分前逐字一致。
 */
import { computed, ref, watch, type ComputedRef } from 'vue'
import { useRouter } from 'vue-router'
import { openSubPage, subPage } from '@/views/admin/store'
import { errMsg } from '@/views/admin/live'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { askConfirm, doneConfirm, failConfirm } from '@/views/admin/useConfirm'
import { toast } from '@/utils/toast'
import {
  VS_STATE_META,
  deriveVsLifecycleStateFromRuns,
  vlabControlsFor,
  type VsControlDef,
  type VsControlKey,
  type VsLifecycleState
} from '@/views/admin/vlab-controls'
import { RUNS_TAB_WINDOW } from '@/views/admin/vlab'
import { RUN_FILTERS } from '@/views/admin/virtual-profile/constants'
import {
  dayLabelOf,
  formatRunResult,
  runTimeText
} from '@/views/admin/virtual-profile/format'
import type { Detail, RunDayGroup, RunItem } from '@/views/admin/virtual-profile/types'

export interface UseVirtualProfileSessionsDeps {
  /** 详情视图模型（运行流水来源） */
  d: ComputedRef<Detail | undefined>
  /** 详情静默重载（操作成功后回刷） */
  loadDetail: (id?: string, quiet?: boolean) => Promise<void>
}

export function useVirtualProfileSessions(deps: UseVirtualProfileSessionsDeps) {
  const { d, loadDetail } = deps
  const vpRouter = useRouter()

  const sessionBusy = ref(false)

  /* 全部运行 feed（人物级全量运行流）。
     窗口上限 RUNS_TAB_WINDOW；runsTotal 是详情接口给的原始条数（接口上限 200），
     超出窗口时卡头须披露「已截断」（审核 2026-10-06 低 [96]） */
  const allRuns = computed<RunItem[]>(() => (d.value?.runs || []).slice(0, RUNS_TAB_WINDOW))
  const runsTruncated = computed(() => (d.value?.runsTotal ?? 0) > allRuns.value.length)

  /** 当前活跃会话 ID（进行中或最近失败的） */
  const activeSessionId = computed(() => {
    const runs = allRuns.value
    // 优先找 running
    const running = runs.find(r => r.result === 'running' || r.result === 'created')
    if (running?.sessionId) return running.sessionId
    // 其次找最近的 failed
    const failed = runs.find(r => r.tone === 'bad')
    return failed?.sessionId || null
  })

  /* 2026-10-31 四轮评审 R1：会话未完结但自动驾驶已停机 = 已暂停（展示态折叠）。
     列表页按 autopilot 停机态画灰点「已暂停」，详情页此前只看 result==='running'
     就画绿「进行中」——同一人两页两种状态。此 helper 是画像页所有运行徽章的单一出口。 */
  function runDisplayState(r: Pick<RunItem, 'result' | 'paused'>): string {
    if ((r.result === 'running' || r.result === 'created') && r.paused) return 'paused'
    return String(r.result || 'created')
  }
  /** 运行中态（含排队/暂停中/恢复中）：删除入口在这些状态下一律禁用，避免误删在跑会话。 */
  function runInFlight(r: Pick<RunItem, 'result' | 'paused'>): boolean {
    return ['created', 'queued', 'running', 'active', 'pausing', 'resuming'].includes(runDisplayState(r))
  }
  /** 自动驾驶已停机的会话 id 集：故事池徽章（latestRun 无 stageResults）跨引用用 */
  const pausedSessionIds = computed(() => {
    const ids = new Set<string>()
    for (const r of allRuns.value) {
      if (r.paused && r.sessionId) ids.add(r.sessionId)
    }
    return ids
  })

  /* 评审报告入口（2026-11-22 P2.1）：双评估拆独立 API 面后管理台无处可看，运行行终态
     （completed/abandoned/failed，与后端可评状态一致）且为黑盒运行（裁判硬性要求
     experiment.mode==='blackbox-api'，assisted 点了必报错）才渲染，落到
     /admin/session-audit?session=<id>&fromProfile=<本画像> 自动生成并带回返回入口。 */
  const AUDITABLE_RUN_STATES = ['completed', 'abandoned', 'failed']
  function isAuditableRun(r: Pick<RunItem, 'result' | 'paused' | 'mode'>): boolean {
    return AUDITABLE_RUN_STATES.includes(runDisplayState(r)) && r.mode === 'blackbox-api'
  }

  /** 从二级页进入三级座舱：记忆来源（当前画像），返回时回到本页 */
  function openSessionCockpit(sessionId: string) {
    const pid = subPage.value?.id || ''
    openSubPage('session', sessionId, {
      from: { view: 'virtual', id: pid, label: subPage.value?.label }
    })
  }

  function openSessionAudit(sessionId?: string | null) {
    if (!sessionId) return
    const pid = subPage.value?.id || ''
    void vpRouter.push({
      path: '/admin/session-audit',
      query: pid ? { session: sessionId, fromProfile: pid } : { session: sessionId }
    })
  }

  /* ===== 会话状态管理 ===== */
  /** 会话生命周期状态（统一模型 vlab-controls：状态徽章 + 合法操作，三层共用）
   *  派生本体在 vlab-controls#deriveVsLifecycleStateFromRuns（单一实现，与座舱的单会话版同源）；
   *  本页只负责把会话流水喂进去。failed/abandoned 在 tone=bad 下合并展示。
   *
   *  2026-10-19 运营走查「同屏三处当前状态」：本状态此前在 hero 徽章、概览状态条、画像设定 kv
   *  各渲染一遍（同一个 lifeLabel 三写）。现在只留 hero 徽章一处——它在页签之上，任何页签都在屏；
   *  状态条与 kv 行撤除（复读三遍不增加任何信息）。 */
  const lifeState = computed<VsLifecycleState>(() => deriveVsLifecycleStateFromRuns(allRuns.value))
  const lifeMeta = computed(() => VS_STATE_META[lifeState.value])
  const lifeLabel = computed(() => lifeMeta.value.label)
  const lifeTone = computed(() => lifeMeta.value.tone)
  const lifeHint = computed(() => lifeMeta.value.hint)
  const lifeHandlers: Partial<Record<VsControlKey, () => void>> = {
    pause: pauseSession,
    resume: resumeSession,
    stop: stopSession,
    retry: retrySession,
    cockpit: goCockpit
  }
  /** 最近一条活动会话的阶段：pause 只在教学阶段可用（后端对其余阶段 409），
   *  画像层也从同一处取值，避免与座舱给出不同的可用操作 */
  const lifeStage = computed(() => {
    const live = allRuns.value.find((r) => r.result === 'running' || r.result === 'created')
    return (live || allRuns.value[0])?.stage || null
  })
  const lifeControls = computed(() =>
    vlabControlsFor(lifeState.value, { stage: lifeStage.value }).filter((c) => lifeHandlers[c.key])
  )
  /** 头卡 ⋯ 里的会话动作：座舱入口已由头卡次按钮承担（有活跃会话才出现），
     菜单不再重复一条「座舱 →」——这正是原来藏在 Tab 行角标里的那个盲盒入口。 */
  const heroMenuControls = computed(() => lifeControls.value.filter((c) => c.key !== 'cockpit'))
  function runLifeAction(c: VsControlDef) {
    const fn = lifeHandlers[c.key]
    if (!fn) return
    if (c.confirm) {
      void askConfirm({ title: c.confirm.title, message: c.confirm.message, confirmText: c.confirm.confirmText }).then((ok) => {
        if (ok) fn()
      })
      return
    }
    fn()
  }
  async function pauseSession() {
    if (!activeSessionId.value) return
    sessionBusy.value = true
    try {
      await adminVirtualLearnersApi.pauseVirtualSession(activeSessionId.value)
      toast.success('会话已暂停')
      void loadDetail(subPage.value?.id, true)
    } catch (e) { toast.error(`暂停失败：${errMsg(e)}`) }
    finally { sessionBusy.value = false }
  }
  async function resumeSession() {
    if (!activeSessionId.value) return
    sessionBusy.value = true
    try {
      await adminVirtualLearnersApi.resumeVirtualSession(activeSessionId.value)
      toast.success('会话已恢复 · 再次触发自动学习后继续推进')
      void loadDetail(subPage.value?.id, true)
    } catch (e) { toast.error(`恢复失败：${errMsg(e)}`) }
    finally { sessionBusy.value = false }
  }
  async function stopSession() {
    if (!activeSessionId.value) return
    /* 确认由统一模型执行（vlab-controls stop.confirm）。2026-12-10 启停走查：
       与座舱同步改走会话级终止（dryRun=false 落地）——stop-learning 只对教学阶段生效，
       在目标/路径阶段会留下「manualStop 已置、会话仍 running」的半终止态。 */
    sessionBusy.value = true
    try {
      await adminVirtualLearnersApi.terminateVirtualSessions({
        sessionIds: [activeSessionId.value],
        dryRun: false
      })
      toast.success('会话已终止')
      void loadDetail(subPage.value?.id, true)
    } catch (e) { toast.error(`终止失败：${errMsg(e)}`) }
    finally { sessionBusy.value = false }
  }
  async function retrySession() {
    if (!activeSessionId.value) return
    // 确认由统一模型执行（vlab-controls retry.confirm），此处只执行动作
    sessionBusy.value = true
    try {
      await adminVirtualLearnersApi.restartVirtualLearning(activeSessionId.value)
      toast.success('学习已重启')
      void loadDetail(subPage.value?.id, true)
    } catch (e) { toast.error(`重启失败：${errMsg(e)}`) }
    finally { sessionBusy.value = false }
  }
  async function removeSession(sessionId: string) {
    if (!sessionId || sessionBusy.value) return
    const ok = await askConfirm({
      title: '删除会话',
      /* F22（2026-10-15）：原文「运行记录将一并清理」超出实现范围，按实际写明删除面与保留面 */
      message: '确认删除该会话？\n将删除该会话及其课堂记录、目标对话与学习路径；该学习者的记忆、误解账本与调用遥测会保留。此操作不可撤销。',
      confirmText: '删除',
      busy: true
    })
    if (!ok) return
    sessionBusy.value = true
    try {
      await adminVirtualLearnersApi.deleteVirtualSession(sessionId)
      const id = subPage.value?.id
      if (id) await loadDetail(id, true)
      toast.success('会话已删除')
      doneConfirm()
    } catch (e) {
      toast.error(`删除失败：${errMsg(e)}`)
      failConfirm()
    } finally {
      sessionBusy.value = false
    }
  }

  /** 座舱入口（2026-11-11 困惑测试 #45）：已完成画像没有 running/failed 会话，activeSessionId
   *  为 null 时曾静默空操作。回退到最近一条带 sessionId 的运行；连一条运行都没有才给提示。 */
  function goCockpit() {
    const id = activeSessionId.value || allRuns.value.find((r) => !!r.sessionId)?.sessionId || null
    if (id) openSessionCockpit(id)
    else toast.info('该画像还没有可打开的运行会话')
  }

  /* ---- 运行记录 tab：会话流水（与故事池互补的另一个轴） ----
     故事池 = 按故事看（教材库存视角，卡片自带各故事的最近会话）；
     这里   = 按时间看（会话流水视角：全部会话按时间倒序、按日期分组）。 */
  const runsFilter = ref('')
  function isRunActive(r: RunItem): boolean {
    /* 2026-10-31 四轮评审 R1：自动驾驶停机不算「进行中」（落「已暂停」桶，行内徽章同词） */
    if (r.paused && (r.result === 'running' || r.result === 'created')) return false
    return r.result === 'running' || r.result === 'created'
  }
  function isRunDone(r: RunItem): boolean {
    return r.tone === 'ok' || r.result === 'completed'
  }
  /** 展示态 = 已暂停（含自动驾驶停机折叠，见 runDisplayState） */
  function isRunPaused(r: RunItem): boolean {
    return !isRunActive(r) && !isRunDone(r) && runDisplayState(r) === 'paused'
  }
  /** 需关注 = 系统失败 + 人为终止 + 超时等异常终态（与列表「异常」列同一关注面） */
  function isRunBad(r: RunItem): boolean {
    const st = String(r.result || '').toLowerCase()
    return r.tone === 'bad' || ['failed', 'abandoned', 'timeout'].includes(st)
  }
  const runFilterOptions = computed(() =>
    RUN_FILTERS.map((f) => ({
      key: f.key,
      label: f.label,
      count: f.key === ''
        ? allRuns.value.length
        : f.key === 'active'
          ? allRuns.value.filter(isRunActive).length
          : f.key === 'paused'
            ? allRuns.value.filter(isRunPaused).length
            : f.key === 'done'
              ? allRuns.value.filter(isRunDone).length
              : allRuns.value.filter(isRunBad).length,
    }))
  )
  /** 时间倒序 + 筛选（与 runFilterOptions 同口径） */
  const runRows = computed<RunItem[]>(() => {
    const rows = allRuns.value.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    if (runsFilter.value === 'active') return rows.filter(isRunActive)
    if (runsFilter.value === 'paused') return rows.filter(isRunPaused)
    if (runsFilter.value === 'done') return rows.filter(isRunDone)
    if (runsFilter.value === 'bad') return rows.filter(isRunBad)
    return rows
  })
  /** 按日期分组（今天/昨天/日期；组内保持时间倒序） */
  const runDayGroups = computed<RunDayGroup[]>(() => {
    const groups: RunDayGroup[] = []
    for (const r of runRows.value) {
      const { key, label, tip } = dayLabelOf(r.createdAt)
      const last = groups[groups.length - 1]
      if (last && last.key === key) last.runs.push(r)
      else groups.push({ key, title: label, tip, runs: [r] })
    }
    return groups
  })

  /* ---- 日程 tab：日期模拟按天时间线（只读聚合） ---- */
  const timelineSessionId = ref('')
  const timelineSessionOptions = computed(() =>
    allRuns.value
      .filter((r) => !!r.sessionId)
      .map((r) => ({
        sessionId: String(r.sessionId),
        // 传原始时间 createdAt（RunItem 内 time 已是 timeAgo 文案，再喂 timeAgo 会二次格式化出 Invalid Date）
        /* 2026-10-31 五轮评审 P3：标签读展示态（已暂停），不再与页头徽章打架 */
        label: `${formatRunResult(runDisplayState(r))} · ${r.storyTitle || '未关联故事'} · ${runTimeText(String(r.createdAt || ''))}`,
        // 单条运行卡头只留状态 + 时间：课名已在运行行/故事池，卡头再带一次会被截成「进行中 · 少了…」
        shortLabel: `${formatRunResult(runDisplayState(r))} · ${runTimeText(String(r.createdAt || ''))}`,
      })),
  )
  /** MkSelect 形态：value = sessionId（v-model 仍是 timelineSessionId） */
  const timelineSelectOptions = computed(() =>
    timelineSessionOptions.value.map((o) => ({ value: o.sessionId, label: o.label }))
  )
  watch(
    () => timelineSessionOptions.value.length,
    () => {
      if (!timelineSessionId.value && timelineSessionOptions.value.length) {
        timelineSessionId.value = timelineSessionOptions.value[0].sessionId
      }
    },
    { immediate: true },
  )

  return {
    sessionBusy,
    allRuns,
    runsTruncated,
    activeSessionId,
    runDisplayState,
    runInFlight,
    pausedSessionIds,
    isAuditableRun,
    openSessionCockpit,
    openSessionAudit,
    lifeState,
    lifeLabel,
    lifeTone,
    lifeHint,
    heroMenuControls,
    runLifeAction,
    pauseSession,
    resumeSession,
    stopSession,
    retrySession,
    removeSession,
    goCockpit,
    runsFilter,
    runFilterOptions,
    runRows,
    runDayGroups,
    timelineSessionId,
    timelineSessionOptions,
    timelineSelectOptions
  }
}
