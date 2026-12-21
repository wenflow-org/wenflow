/**
 * 会话工作区 · 课堂课表与总结选择域（从 useSessionWorkspace 拆出）：
 * Path 任务 × 教学历史 → 课表（当前/历史课切换）、逐课动作与只读口径、课数读数、
 * 总结页按课选择与来源标注、路径就绪文案、总结可用性。
 * 消费工作区/路径/加载域的只读投影与动作，不自行发请求。
 */
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import { askConfirm } from '@/views/admin/useConfirm'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import { errMsg } from '@/views/admin/live'
import {
  asRecord, firstText, normalized, numberValue, formatTime
} from '@/views/admin/cockpitFormat'
import {
  buildLearnLessons, buildLessonTree, lessonNumberOf, countDoneLessons,
  lessonSummaryAvailable,
  type LearnLesson, type TeachHistoryItem
} from '@/views/admin/cockpitLessons'
import { sessionHasWrapup, useCockpitWrapup } from '@/views/admin/cockpitWrapup'
import type { PathMilestoneView } from '@/views/admin/cockpitPathViews'
import type { StageKey } from '@/views/admin/cockpitStages'
import { CLASSROOM_EMPTY_TEXT } from './constants'

export function useWorkspaceLessons(deps: {
  session: Ref<Record<string, unknown> | null>
  sessionId: ComputedRef<string>
  busy: Ref<boolean>
  activeTab: Ref<StageKey>
  isRealMode: ComputedRef<boolean>
  isBlackbox: ComputedRef<boolean>
  isTerminal: ComputedRef<boolean>
  isFailedTerminal: ComputedRef<boolean>
  terminalStatus: ComputedRef<string>
  currentStage: ComputedRef<string>
  bindings: ComputedRef<Record<string, unknown>>
  stageResults: ComputedRef<Record<string, unknown>>
  stageStatus: ComputedRef<Record<string, Record<string, unknown>>>
  teachingDetail: Ref<Record<string, unknown> | null>
  teachingDetailFailed: Ref<boolean>
  teachingTimedOut: ComputedRef<boolean>
  interruptedTerminalStatuses: readonly string[]
  hasPath: ComputedRef<boolean>
  goalConverged: ComputedRef<boolean>
  pathStatusPath: ComputedRef<Record<string, unknown>>
  pathStatusFailed: Ref<boolean>
  pathMilestones: ComputedRef<Record<string, unknown>[]>
  pathMilestonesView: ComputedRef<PathMilestoneView[]>
  learningBlockedReason: ComputedRef<string>
  pathStartable: ComputedRef<boolean>
  pathGenerationFailed: ComputedRef<boolean>
  pathGenerationInProgress: ComputedRef<boolean>
  pathReviewAccepted: ComputedRef<boolean>
  teachingSessionHistory: ComputedRef<TeachHistoryItem[]>
  learningResult: ComputedRef<Record<string, unknown>>
  selectedTeachingSessionId: Ref<string>
  showCurrentTeaching: () => void
  showArchivedTeaching: (teachingSessionId: string) => void
  refresh: () => Promise<void>
  pollingActive: Ref<boolean>
  startPolling: () => void
}) {
  const {
    session, sessionId, busy, activeTab, isRealMode, isBlackbox, isTerminal, isFailedTerminal,
    terminalStatus, currentStage, bindings, stageResults, stageStatus, teachingDetail,
    teachingDetailFailed, teachingTimedOut, interruptedTerminalStatuses,
    hasPath, goalConverged, pathStatusPath, pathStatusFailed, pathMilestones, pathMilestonesView,
    learningBlockedReason, pathStartable, pathGenerationFailed, pathGenerationInProgress,
    pathReviewAccepted, teachingSessionHistory, learningResult, selectedTeachingSessionId,
    showCurrentTeaching, showArchivedTeaching, refresh, pollingActive, startPolling
  } = deps

  const learningConversation = computed(() => {
    const history = learningResult.value.conversationHistory
    return Array.isArray(history) ? history : []
  })
  const learningTaskRuntime = computed(() => asRecord(learningResult.value.taskRuntime))

  const displayedTeachingSessionId = computed(() => firstText(
    teachingDetail.value?.id,
    selectedTeachingSessionId.value,
    bindings.value.teachingSessionId
  ))
  /* Path : Learn = 1 : N。课程列表以 Path 任务树为数据源，
     每节课的课堂 id 从 teachingSessionHistory / 当前绑定推导，点击切换 transcript。 */
  /** 当前课堂是否已有 wrapup：与 useCockpitWrapup.hasWrapup 同一判据（sessionHasWrapup），
      供 buildLearnLessons 在历史条目尚未回填时按课堂 id 补记本节总结。 */
  const currentHasWrapup = computed(() => sessionHasWrapup(stageResults.value, stageStatus.value))
  const learnLessons = computed<LearnLesson[]>(() => buildLearnLessons(pathMilestonesView.value, teachingSessionHistory.value, {
    currentTaskId: firstText(bindings.value.currentTaskId, learningResult.value.currentTaskId),
    currentTeachingId: firstText(bindings.value.teachingSessionId),
    runtimeStatus: normalized(learningTaskRuntime.value.status),
    currentHasWrapup: currentHasWrapup.value,
  }))
  const lessonTree = computed(() => buildLessonTree(pathMilestonesView.value, learnLessons.value))
  function lessonNumber(taskId: string) {
    return lessonNumberOf(learnLessons.value, taskId)
  }

  const activeLesson = computed(() =>
    learnLessons.value.find((l) => l.state === 'active' || l.state === 'failed') || null
  )
  const viewedLesson = computed(() => {
    const displayedId = displayedTeachingSessionId.value
    return learnLessons.value.find((l) => l.teachingSessionId && l.teachingSessionId === displayedId)
      || activeLesson.value
      || null
  })
  function openLesson(lesson: LearnLesson) {
    if (!lesson.teachingSessionId) return
    const currentTeachingId = firstText(bindings.value.teachingSessionId)
    if (lesson.teachingSessionId === currentTeachingId) {
      showCurrentTeaching()
    } else {
      showArchivedTeaching(lesson.teachingSessionId)
    }
  }

  /* 课程按钮点击：已有课堂 → 查看对话；未开始（pending）→ 手动选择从该课开始学习。
     用途：当前课卡住（如回合预算耗尽）时，可跳过直接学习后续课程，不再被 disabled 锁死。 */
  /** 真实会话行是只读的：可看（已完成的课能翻对话），但「从该课开始学习」是虚拟会话专属能力
      （后端 /virtual-learners/sessions/:id/start-learning 只认 virtual_sessions）—— 实测点未开始的课
      确认后必然「启动失败：模拟会话不存在」。按仓库既有先例（学习总结页对真实会话即渲染只读行、
      不给假入口）收口，不提供这个动作。 */
  function isLessonReadonly(l: LearnLesson): boolean {
    return isRealMode.value && !l.teachingSessionId
  }
  function lessonActionTitle(l: LearnLesson): string {
    if (l.teachingSessionId) return '查看课堂对话'
    if (l.state === 'done') return isRealMode.value ? '该课时未关联可查看的课堂会话' : '已完成'
    if (isRealMode.value) return '真实会话不可从后台启动学习。仅在虚拟学习者会话下可从该课开始'
    return '尚未开始（跳过当前卡住的课）'
  }
  async function onLessonClick(l: LearnLesson) {
    if (l.teachingSessionId) {
      openLesson(l)
      return
    }
    if (isRealMode.value) return
    const id = sessionId.value
    if (!id || busy.value) return
    const ok = await askConfirm({
      title: '从该课开始学习',
      message: `将从「第 ${lessonNumber(l.taskId)} 课 · ${l.title}」开始学习（跳过当前卡住的课）。\n已完成课程进度保留，未开始课程不会受影响。`,
      confirmText: '开始学习',
      danger: false
    })
    if (!ok) return
    busy.value = true
    try {
      await adminVirtualLearnersApi.startVirtualLearning(id, { taskId: l.taskId })
      toast.success(`已从「第 ${lessonNumber(l.taskId)} 课」开始学习`)
      if (!pollingActive.value && !isTerminal.value) startPolling()
      void refresh()
    } catch (e) {
      toast.error(`启动失败：${errMsg(e)}`)
    } finally { busy.value = false }
  }

  /* Learn 空态只反映 Learn 自身状态，不写跨阶段操作引导（解耦：引导在各页操作区与按钮 tooltip） */
  const learnEmptyHint = computed(() => {
    if (isRealMode.value) {
      if (!hasPath.value) return '该真实会话尚未开始学习（无关联教学记录）。'
      if (!bindings.value.teachingSessionId) return '该真实会话尚无课堂记录。'
      return CLASSROOM_EMPTY_TEXT
    }
    if (teachingDetailFailed.value) return '教学记录获取失败，请重试。'
    if (teachingSessionHistory.value.length) return CLASSROOM_EMPTY_TEXT
    if (!hasPath.value) return '尚未启动教学。'
    if (learningBlockedReason.value) return `尚未启动教学：${learningBlockedReason.value}`
    return '尚未启动教学。'
  })

  /** 任务 → 最近一次课堂会话状态（2026-11-30）：Path 页签的任务行要与 Learn 页同一口径。
      只用于把「有课堂会话但任务仍未完成」的课标成中断，不改写任务自身 completed 状态。 */
  const taskSessionStates = computed<Record<string, string>>(() => {
    const map: Record<string, string> = {}
    for (const item of teachingSessionHistory.value) {
      if (item.taskId && item.status) map[item.taskId] = item.status
    }
    const currentTaskId = firstText(bindings.value.currentTaskId, learningResult.value.currentTaskId)
    const currentStatus = normalized(learningTaskRuntime.value.status)
    if (currentTaskId && currentStatus) map[currentTaskId] = currentStatus
    return map
  })
  /* 已完成课数：真实控制台载荷顶层无 completedTasks，计数由 path.completedTasks 提供
     （session-console.ts resolvePathView 返回）；虚拟会话回落 path-status / stageResults.path。
     D5：原先只读 session.completedTasks → 真实会话结构性恒 0（与同卡 done 课时行自相矛盾）。 */
  const completedTaskCount = computed(() => {
    const direct = numberValue(session.value?.completedTasks)
    if (direct !== null) return direct
    const payloadPath = asRecord(session.value?.path)
    const fromPayload = numberValue(payloadPath.completedTasks)
    if (fromPayload !== null) return fromPayload
    const fromStatus = numberValue(pathStatusPath.value.completedTasks)
    if (fromStatus !== null) return fromStatus
    const fromStage = numberValue(asRecord(stageResults.value.path).completedTasks)
    return fromStage ?? 0
  })
  const hasCompletedTask = computed(() =>
    completedTaskCount.value > 0 || normalized(learningTaskRuntime.value.status) === 'completed'
  )
  /* F27 超时读数（2026-10-15）：授课超时把整条会话终局化为 failed，但徽章与 completedTasks
     都说不清「本课发生过什么」——0/14 会被读成「什么都没学」。三个读数全是现成字段、不新增后端：
     节数 = 行上 completedTasks/totalTasks（超时不改写它们，与路径实际已完成子任务逐条一致）；
     本任务回合 = stageResults.learning.taskRuntime.turns（teaching.taskRuntime 会被逐课推进
     removeStageResults:['teaching'] 重置，单用它约 1/7 读出假 0）。 */
  const timeoutReadout = computed(() => {
    if (!teachingTimedOut.value) return null
    const parts = ['本课未完整结束']
    const turns = numberValue(asRecord(asRecord(stageResults.value.learning).taskRuntime).turns)
    if (turns !== null && turns > 0) parts.push(`本任务已上 ${turns} 回合`)
    const total = numberValue(session.value?.totalTasks)
    parts.push(total !== null ? `已完成 ${completedTaskCount.value} / ${total} 节` : `已完成 ${completedTaskCount.value} 节`)
    parts.push('已完成课程与路径进度保留；「重试」将重开本课，本课课堂记录不迁移')
    return parts.join(' · ')
  })
  /* 课数读数单源（F2-1）：stepper「课程 x/y」/ Learn 卡头 / 学习总结卡头与卡内课时行
     一律取 learnLessons（Path 任务树 × 教学历史）里的同一份 done 判定，
     不再让 summary 顶层 completedTasks 与它并排成为第二个口径。
     summary 的 completedTasks 保留在 hasCompletedTask/hasRunnablePathTask 里做存在性判据。 */
  const doneLessonCount = computed(() => countDoneLessons(learnLessons.value))
  /** 全部课程学完才允许把「学习 / 总结」两格打绿：课堂收尾或提前出总结都不等于路径学完。 */
  const allLessonsDone = computed(() => {
    const total = learnLessons.value.length
    return total > 0 && doneLessonCount.value >= total
  })
  const lessonContentPending = computed(() => learnLessons.value.length > 0 && !allLessonsDone.value)
  const hasRunnablePathTask = computed(() => pathMilestones.value.some((milestone) => {
    const tasks = (milestone.subtasks || milestone.tasks) as unknown
    return Array.isArray(tasks) && tasks.some((task) => normalized(asRecord(task).status) !== 'completed')
  }) || (!!bindings.value.currentTaskId && !hasCompletedTask.value))
  const hasLearningProgress = computed(() =>
    !!bindings.value.teachingSessionId
    || !!bindings.value.currentTaskId
    || learningConversation.value.length > 0
    || Object.keys(learningTaskRuntime.value).length > 0
    || learningResult.value.currentMilestone !== undefined
    || learningResult.value.currentTaskId !== undefined
    || hasCompletedTask.value
  )
  const hasLearnHistoryOrProgress = computed(() => hasLearningProgress.value)
  const learningActive = computed(() =>
    !isTerminal.value
    && currentStage.value === 'learning'
    && stageStatus.value.learning?.manualStop !== true
    && learningResult.value.manualStop !== true
  )
  const terminalPathCompleted = computed(() => {
    const completedMilestones = numberValue(pathStatusPath.value.completedMilestones)
    const totalMilestones = numberValue(pathStatusPath.value.totalMilestones)
    const allMilestonesCompleted = completedMilestones !== null
      && totalMilestones !== null
      && totalMilestones > 0
      && completedMilestones >= totalMilestones
    return !isFailedTerminal.value
      && isTerminal.value
      && (allMilestonesCompleted || currentStage.value === 'learning' || hasLearnHistoryOrProgress.value)
  })
  const wrapupTaskSettled = computed(() => {
    // 与后端 generateWrapupForSession 闸门一致：任务结算或整路径完成才可生成总结
    if (terminalStatus.value === 'completed' || terminalPathCompleted.value) return true
    const runtimeStatus = String(
      (learningResult.value.taskRuntime as Record<string, unknown> | undefined)?.status || ''
    )
    return runtimeStatus === 'completed' || runtimeStatus === 'task_completion_pending'
  })

  /* 总结页按课查看：课程切换条在顶部，选中课决定评估/总结的数据源。
     当前课直接用 stageResults.wrapup；归档课用已加载的 teachingDetail.wrapup。 */
  const currentWrapupObject = computed(() => {
    const learning = asRecord(stageResults.value.teaching)
    return asRecord(learning.wrapup || stageStatus.value.learning?.wrapup)
  })
  /** 该课是否有可查看的总结：课历史终态给出 hasSummary；当前已完成课即便历史未回填，
      只要本会话已有 wrapup，也允许点开（不能因为映射滞后把刚生成的总结藏掉）。 */
  function lessonHasSummary(l: LearnLesson) {
    return lessonSummaryAvailable(l, {
      currentTeachingId: firstText(bindings.value.teachingSessionId),
      hasCurrentWrapup: hasWrapup.value,
    })
  }
  /** 当前正在查看的课是否有总结——「学习」页课头（查看本课总结 / 本课尚未生成总结）
      与总结步点/总结课表同一判据，不再直接读 LearnLesson.hasSummary 裸值。 */
  const viewedLessonHasSummary = computed(() =>
    viewedLesson.value ? lessonHasSummary(viewedLesson.value) : false
  )
  const wrapupLessonRows = computed(() => learnLessons.value.filter(lessonHasSummary))
  /** 共用课次目录（CockpitLessonTree）的业务口径：两页只差「可点条件 + title」。 */
  function learnLessonDisabled(l: LearnLesson) {
    return busy.value || isLessonReadonly(l)
  }
  function onLessonSelect(taskId: string) {
    const lesson = learnLessons.value.find((l) => l.taskId === taskId)
    if (lesson) onLessonClick(lesson)
  }
  function wrapupLessonDisabled(l: LearnLesson) {
    return !lessonHasSummary(l)
  }
  function wrapupLessonTitle(l: LearnLesson) {
    return lessonHasSummary(l) ? '查看该课总结' : '该课尚未生成总结'
  }
  function onWrapupSelect(taskId: string) {
    const lesson = learnLessons.value.find((l) => l.taskId === taskId)
    if (lesson) selectWrapupLesson(lesson)
  }
  const selectedWrapupTaskId = ref<string | null>(null)
  /** 用户是否亲手切过课：没切过时，默认选中跟随「本次查看的课堂」所对应的那节课；
      一旦手动切换就尊重用户选择，数据刷新不再改选。 */
  const wrapupSelectionTouched = ref(false)
  const selectedWrapupLesson = computed(() => {
    const rows = wrapupLessonRows.value
    if (!rows.length) return null
    return rows.find((l) => l.taskId === selectedWrapupTaskId.value) || rows[rows.length - 1]
  })
  /** 总结所在的课堂会话：优先 summarySessionId（真正落了 wrapup 的那节），
      没有时才退回转录映射。当前课堂可能是后来重开、立即收尾的空会话。 */
  function lessonSummarySessionId(l: LearnLesson) {
    return l.summarySessionId || l.teachingSessionId
  }
  const selectedWrapupObject = computed(() => {
    const lesson = selectedWrapupLesson.value
    if (!lesson) return currentWrapupObject.value
    const summaryId = lessonSummarySessionId(lesson)
    const currentTeachingId = firstText(bindings.value.teachingSessionId)
    if (summaryId && summaryId === currentTeachingId) return currentWrapupObject.value
    if (displayedTeachingSessionId.value === summaryId) return asRecord(teachingDetail.value?.wrapup)
    return {}
  })
  /** 总结不是本次查看的那节课产出的：在正文上方标出来源课堂，
      免得「在 A 课堂页面里读到 B 课堂的总结」被当成同一次课。 */
  const wrapupSourceLine = computed(() => {
    const lesson = selectedWrapupLesson.value
    if (!lesson) return ''
    const summaryId = lessonSummarySessionId(lesson)
    const currentTeachingId = firstText(bindings.value.teachingSessionId)
    if (!summaryId || summaryId === currentTeachingId) return ''
    const at = lesson.summaryAt ? formatTime(lesson.summaryAt) : ''
    return at ? `总结来自 ${at} 的课堂` : `总结来自该课此前的课堂`
  })
  /* 课堂真实终态（2026-11-02 P1-3）：目标对话入口的 runtime.status 是 goal_conversations.status，
     同一节课在教学会话入口读的是 teaching_sessions.status——同一节课两个入口两个答案
     （教学入口「超时」、目标入口「已完成」）。课堂终态由 session-console 单独下发：
     runtime.stageStatus.learning.status / stageResults.teaching.taskRuntime.status（真实控制台），
     stageResults.learning.status（其它生产者）。hero 的「课堂…」徽章改读它，与路径名作 H1 时的
     路径状态互不抢占：路径优先（P0-3），没有路径状态时才轮到课堂。
     步骤条的「中断」也必须读课堂终态：目标对话入口页面 status 可能仍是 completed。 */
  const lessonLifecycleStatus = computed(() => normalized(firstText(
    asRecord(stageResults.value.learning).status,
    asRecord(stageStatus.value.learning).status,
    asRecord(learningResult.value.taskRuntime).status,
    asRecord(session.value?.teaching).status
  )))
  const lessonInterrupted = computed(() => interruptedTerminalStatuses.includes(lessonLifecycleStatus.value))

  const {
    hasWrapup, wrapupObject, wrapupSourceBadge, wrapupEmptyHint
  } = useCockpitWrapup(stageResults, stageStatus, isRealMode, selectedWrapupObject)

  const wrapupAvailable = computed(() =>
    !hasWrapup.value && (hasLearningProgress.value || terminalPathCompleted.value) && wrapupTaskSettled.value
  )

  const showPathReadiness = computed(() =>
    !isBlackbox.value && !isRealMode.value && (pathStatusFailed.value || goalConverged.value || hasPath.value || ['path', 'learning', 'wrapup'].includes(currentStage.value))
  )
  const pathReadinessTone = computed(() => {
    if (pathStatusFailed.value) return 'bad'
    if (pathGenerationFailed.value) return 'bad'
    if (pathGenerationInProgress.value) return 'warn'
    if (pathStartable.value) return 'ok'
    return 'muted'
  })
  const pathReadinessText = computed(() => {
    if (pathStatusFailed.value) return '路径状态获取失败，请重试。'
    if (!hasPath.value) return goalConverged.value ? '目标已确认，等待生成路径。' : '等待目标对话确认后生成路径。'
    if (pathGenerationFailed.value) return learningBlockedReason.value || '路径生成失败，请重新生成。'
    if (pathGenerationInProgress.value) return learningBlockedReason.value || '路径正在生成或补全课程，请稍候。'
    /* 2026-10-31 四轮评审 R2：教学已启动就不再说「可启动或重启教学」（与主位「进入课堂」一致） */
    if (hasLearningProgress.value) return '教学已启动，课堂在「学习」页签推进中。'
    if (pathStartable.value) return pathReviewAccepted.value
      ? '路径已就绪，可启动教学。'
      : '路径已就绪，可直接启动教学，无需等待评审。'
    return learningBlockedReason.value || '路径已生成，正在确认教学启动条件。'
  })

  /** 总结页的「打开这节课」：打开的是总结所属的那条课堂，而不是当前转录。
      两者在「完成后再重开一次」的数据里会分叉（前者有 wrapup，后者可能是空会话）。 */
  function openWrapupLesson(lesson: LearnLesson) {
    const targetId = lessonSummarySessionId(lesson)
    if (!targetId) return
    const currentTeachingId = firstText(bindings.value.teachingSessionId)
    if (targetId === currentTeachingId) {
      showCurrentTeaching()
    } else {
      showArchivedTeaching(targetId)
    }
  }
  /** 总结页课程切换：选中哪节就取哪节的评估与总结（不复用 Learn 的手风琴）。 */
  function selectWrapupLesson(lesson: LearnLesson) {
    wrapupSelectionTouched.value = true
    selectedWrapupTaskId.value = lesson.taskId
    openWrapupLesson(lesson)
  }
  /* 首次进入总结页 / 课程列表到位：默认选本次查看的课堂对应的那节课；该课没有总结
     （例如正在上、或历史未回填）时，退回最新一节有总结的课。之前一律取列表末条——
     从「教学会话」某一行点「查看课后总结」会跳到路径最后一节课，看着像串课。 */
  watch(
    [activeTab, wrapupLessonRows, () => firstText(bindings.value.currentTaskId)],
    ([tab, rows]) => {
      if (tab !== 'wrapup' || !rows.length) return
      const currentTaskId = firstText(bindings.value.currentTaskId)
      const selected = wrapupSelectionTouched.value
        ? rows.find((l) => l.taskId === selectedWrapupTaskId.value)
        : rows.find((l) => l.taskId === currentTaskId)
      if (selected) {
        selectedWrapupTaskId.value = selected.taskId
        // 刷新会清空 teachingDetail；重新进入总结页时要把选中归档课的总结再取回来。
        if (displayedTeachingSessionId.value !== lessonSummarySessionId(selected)) {
          openWrapupLesson(selected)
        }
        return
      }
      const target = rows[rows.length - 1]
      selectedWrapupTaskId.value = target.taskId
      openWrapupLesson(target)
    },
    { immediate: true }
  )

  return {
    displayedTeachingSessionId, learnLessons, lessonTree, lessonNumber, activeLesson, viewedLesson,
    isLessonReadonly, lessonActionTitle, onLessonClick, learnEmptyHint, learnLessonDisabled, onLessonSelect,
    learningConversation, learningTaskRuntime, taskSessionStates, completedTaskCount, hasCompletedTask,
    timeoutReadout, doneLessonCount, allLessonsDone, lessonContentPending, hasRunnablePathTask,
    hasLearningProgress, hasLearnHistoryOrProgress, learningActive, terminalPathCompleted,
    wrapupTaskSettled, wrapupAvailable, showPathReadiness, pathReadinessTone, pathReadinessText,
    currentWrapupObject, lessonHasSummary, wrapupLessonRows, wrapupLessonDisabled, wrapupLessonTitle,
    onWrapupSelect, selectedWrapupTaskId, wrapupSelectionTouched, selectedWrapupLesson,
    lessonSummarySessionId, selectedWrapupObject, wrapupSourceLine, lessonLifecycleStatus, lessonInterrupted,
    openWrapupLesson, selectWrapupLesson, viewedLessonHasSummary,
    hasWrapup, wrapupObject, wrapupSourceBadge, wrapupEmptyHint
  }
}

export type WorkspaceLessons = ReturnType<typeof useWorkspaceLessons>
