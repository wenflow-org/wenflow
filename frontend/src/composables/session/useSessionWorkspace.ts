/**
 * 课堂会话工作区（从 SessionCockpit.vue 拆出，职责边界）：
 * 会话身份 / 双模式载荷加载 / 轮询 / 路径与单课详情 / 阶段与课表状态机 / 自动运行 / 生命周期动作 /
 * 排障抽屉与弹层的**状态与动作**（DOM 与开合四件套留在对应子组件）。
 * 单一实例：由主 SFC 调用一次，子组件经 props 消费，不各自重建。
 *
 * 内部按职责拆到 ./workspace/：status（状态旗标）/ blackbox（黑盒读数）/ nav（页签导航弹层）/
 * load（加载轮询）/ model（载荷投影）/ path（路径派生）/ lessons（课表与总结）/ lifecycle（生命周期动作）。
 * 本文件只做装配与跨域编排，对外返回对象的键名与类型保持不变。
 */
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { subPage, closeSubPage, openSubPage } from '@/views/admin/store'
import { liveApiConfig, liveRefreshSeq } from '@/views/admin/live'
import { firstText, stageLabel } from '@/views/admin/cockpitFormat'
import { statusText } from '@/views/admin/statusText'
import { useCockpitLogs } from '@/views/admin/useCockpitLogs'
import { useCockpitTraces } from '@/views/admin/cockpitTraces'
import { useCockpitStages } from '@/views/admin/cockpitStages'
import { useCockpitAutopilot, autopilotDriverLine } from '@/views/admin/cockpitAutopilot'
import { isAutopilotInterrupted } from '@/views/admin/vlab-controls'
import { useWorkspaceStatus } from './workspace/useWorkspaceStatus'
import { useWorkspaceBlackbox } from './workspace/useWorkspaceBlackbox'
import { useWorkspaceNav } from './workspace/useWorkspaceNav'
import { useWorkspaceLoad, type TimelineEntry } from './workspace/useWorkspaceLoad'
import { useWorkspaceModel } from './workspace/useWorkspaceModel'
import { useWorkspacePath } from './workspace/useWorkspacePath'
import { useWorkspaceLessons } from './workspace/useWorkspaceLessons'
import { useWorkspaceLifecycle } from './workspace/useWorkspaceLifecycle'

export {
  CLASSROOM_EMPTY_TEXT, PATH_NOT_READY_TITLE, BLACKBOX_CONTROL_BLOCK,
  TERMINAL_STEP_BLOCK, FRICTION_LABEL
} from './workspace/constants'

export function useSessionWorkspace() {
  const sessionId = computed(() => subPage.value?.id || '')
  const shortId = computed(() => (sessionId.value.length > 20 ? `…${sessionId.value.slice(-16)}` : sessionId.value))

  /* 双模式：session=虚拟会话控制台（原行为 100% 保留）；session-real=真实教学/目标会话只读控制台 */
  const isRealMode = computed(() => subPage.value?.view === 'session-real')
  /** 会话所属画像 id（从会话 API 的 virtual_learner_profiles 取；无 from 时用于回二级画像） */
  const sessionProfileId = computed(() => {
    const p = (session.value?.virtual_learner_profiles || {}) as Record<string, unknown>
    return String(p.id || '')
  })
  const route = useRoute()
  const router = useRouter()
  /** 返回：有来源 → 回来源页；否则回该会话所属画像（二级）；都没有 → 回一级 */
  function goBack() {
    const from = subPage.value?.from
    if (from) {
      closeSubPage()
      return
    }
    const pid = sessionProfileId.value
    if (pid) {
      // from 记座舱自身（view/id/label）：画像页的返回键才能回到本座舱，否则断环掉回一级列表
      const cur = subPage.value
      openSubPage('virtual', pid, cur ? { from: { view: cur.view, id: cur.id, label: cur.label } } : undefined)
      return
    }
    closeSubPage()
  }
  const realKind = ref<'teaching' | 'goal'>('teaching')
  /* 真实模式时间线（后端合成）与虚拟模式日志原文（统一时间线三流合并用） */
  const timelineEntries = ref<TimelineEntry[]>([])
  const rawLogs = ref<Record<string, unknown>[]>([])

  const session = ref<Record<string, unknown> | null>(null)
  /** 首次加载失败标记：refresh 失败原本只 toast，session 恒 null 时页面会永远「加载中…」 */
  const sessionLoadFailed = ref(false)
  const {
    logsFailed, logBox, logFollowsBottom, logPhaseFilter,
    logPhases, filteredLogs, onLogScroll, scrollToBottom, appendLogs, resetLogs
  } = useCockpitLogs()

  const busy = ref(false)
  /** 自动运行驱动器行读秒节拍：refresh 成功时打点（由加载域写入） */
  const clockTick = ref(Date.now())

  /** 会话所属学习者（真实会话载荷 learner 块；缺用户为 null，不拿会话 id 冒充）。 */
  const learner = computed(() => {
    const l = (session.value as { learner?: { id?: unknown; name?: unknown; email?: unknown } } | null)?.learner
    const id = String(l?.id || '')
    if (!id) return null
    return { id, name: String(l?.name || ''), email: String(l?.email || '') }
  })

  const stageResults = computed(() => (session.value?.stageResults || {}) as Record<string, unknown>)
  const runtime = computed(() => (session.value?.runtime || {}) as Record<string, unknown>)
  const stageStatus = computed(() => (runtime.value.stageStatus || {}) as Record<string, Record<string, unknown>>)

  const {
    TERMINAL_STATUSES, INTERRUPTED_TERMINAL_STATUSES,
    isBlackbox, blackboxTraceCount, modeText,
    isTerminal, terminalStatus, isFailedTerminal, isInterruptedTerminal,
    budgetUsage, budgetPct, budgetTone, budgetBadgeCls,
    manualStopped, teachingTimedOut, isPaused, runLifecycleState
  } = useWorkspaceStatus({
    session, stageResults, runtime, stageStatus, isRealMode, realKind,
    getAutopilotStatus: () => autopilot.value.status || ''
  })

  const {
    refereeTrace, refereeTraceCount,
    privateStateTrace, privateStateTraceCount, parseBlackbox, refereeTraceViews,
    hasTraceFlows, unifiedTimeline, resetTraces
  } = useCockpitTraces(stageResults, isRealMode, rawLogs)

  const {
    activeTab, selectStageTab, syncStageQuery, onStepKeydown,
    showSidebar, sidebarOpen, logsDrawerOpen, logsDrawerTab,
    openLogsDrawer, closeLogsDrawer, onDrawerTabKeydown,
    goExecLogs, goSessionAudit,
    rawOpen, closeRaw, rawJsonFull, rawJsonLength, copyRawJson,
    materialView, closeMaterialView, openMaterialView, retryMaterialView, openPathMaterial,
    syncActiveTabFromQuery, fallbackStageFromHint
  } = useWorkspaceNav({
    sessionId, session, isRealMode, isBlackbox, isTerminal, hasTraceFlows, route, router
  })

  const bindings = computed(() => {
    const fromRuntime = (runtime.value.bindings || {}) as Record<string, unknown>
    const fromSession = (session.value?.bindings || {}) as Record<string, unknown>
    return {
      goalConversationId:
        fromRuntime.goalConversationId ||
        fromSession.goalConversationId ||
        session.value?.goalConversationId ||
        stageStatus.value.goal?.conversationId ||
        null,
      learningPathId:
        fromRuntime.learningPathId ||
        fromSession.learningPathId ||
        session.value?.learningPathId ||
        null,
      teachingSessionId:
        fromRuntime.teachingSessionId ||
        fromSession.teachingSessionId ||
        session.value?.teachingSessionId ||
        stageStatus.value.learning?.teachingSessionId ||
        null,
      currentTaskId:
        fromRuntime.currentTaskId ||
        fromSession.currentTaskId ||
        session.value?.currentTaskId ||
        stageStatus.value.learning?.currentTaskId ||
        null
    }
  })

  /* 加载 / 轮询 / 单课详情 / 仿真配置 */
  const {
    pathStatus, pathStatusFailed, teachingDetail, teachingDetailFailed, teachingDetailLoading,
    selectedTeachingSessionId, lessonWrapup, scoreText,
    simClock, loadSimClock,
    frictionBudget, frictionSaving, simModel, simModelSaving,
    experimentArm, extensionProbe, advisoryResponse, simFlagsSaving, learnAutoTurnCap,
    refresh, loadLogs, loadPathStatus, loadTeachingDetail,
    showCurrentTeaching, showArchivedTeaching, saveSimFlags,
    startPolling, stopPolling, pollingActive,
    reconstructFromLearner
  } = useWorkspaceLoad({
    sessionId, session, sessionLoadFailed, isRealMode, isBlackbox, isTerminal, busy, realKind,
    bindings, timelineEntries, rawLogs, clockTick, logsFailed, appendLogs, resetLogs, parseBlackbox
  })

  /**
   * 「运行状态」卡状态点：自动运行终态优先，无自动运行状态时回到会话生命周期。
   * 失败 / 未完成（疑似卡死）/ 收尾失败 必须落到 bad —— 与同一张卡里
   * .cp__autopilot-result--bad 的判定保持一致，不再显示灰点。
   */
  const {
    autopilot, autopilotRunning, autopilotStopping, autopilotQueued,
    autopilotStartDisabled, autopilotStartTitle, autopilotResultText, autopilotHealth
  } = useCockpitAutopilot(
    stageResults, session, busy, isTerminal, isPaused, runLifecycleState,
    // 惰性读取：hasPath 在路径域装配后才定义（computed 求值发生在渲染时，不会踩 TDZ）
    computed(() => hasPath.value)
  )

  /** 辅助模式启动/恢复按钮（2026-12-10 启停走查）：暂停后同一颗按钮写「继续运行」。
      此前写死「自动运行」，读者得自己把「刚停过一次」和「可以续跑」拼起来；
      黑盒档已有同义标签，两档在这里对齐。 */
  const assistedAutopilotLabel = computed(() =>
    !isTerminal.value && (autopilot.value.status === 'stopped'
      || isAutopilotInterrupted(autopilot.value.status, autopilot.value.lastError)) ? '继续运行' : '自动运行'
  )

  /** 驱动器行（2026-10-19 运营走查）：排队位置与心跳年龄——「在跑」与「在跑但不动」的唯一区分证据。
      心跳年龄要读秒，所以随轮询节拍走一个时钟：refresh 成功时打点；终态不再轮询即不再打点，
      而此时驱动器行本身也不再渲染。 */
  const autopilotDriver = computed(() => autopilotDriverLine(
    {
      ...autopilot.value,
      // 长步骤（一整节课十几分钟）心跳只在步骤边界刷新；会话行 updatedAt 随每次教学写入前进，
      // 用它作为「还在动」的补充证据，避免把正常上课显示成「可能卡住」。
      lastActivityAt: typeof session.value?.updatedAt === 'string' ? session.value.updatedAt : null
    },
    clockTick.value
  ))

  /* 黑盒运行态读数：自动运行实例装配后创建 */
  const {
    cockpitNow, blackboxCanStart, blackboxStartLabel, blackboxStartTitle, blackboxFailureText,
    blackboxStepText, blackboxElapsedText, blackboxHeartbeatText, blackboxEndedText,
    blackboxOutcomeText, blackboxStalled, blackboxIdleHint, blackboxRunTone, blackboxRunStageText,
    blackboxRerunTitle, blackboxStatusWord, blackboxRunPhase, blackboxControlNote
  } = useWorkspaceBlackbox({
    session, stageResults, isTerminal, isInterruptedTerminal, isPaused, terminalStatus,
    blackboxTraceCount, autopilot, autopilotRunning, autopilotStopping, autopilotQueued, busy,
    // 惰性读取：stageDone 由后段 useCockpitStages 提供（computed 求值发生在渲染期）
    getStageDone: () => stageDone
  })

  /* 载荷投影与路径派生 */
  const {
    goalResult, pathReview, learningResult, conversations, goalConversationMessages,
    teachingSessionHistory, teachingDetailMessages, learnConversationMessages
  } = useWorkspaceModel({ session, stageResults, teachingDetail })

  const {
    pathStatusPath, pathGenerationInProgress, pathGenerationFailed, hasPath, pathGeneratedOrReady,
    pathStartable, learningBlockedReason, pathMilestones, pathDetailTitle, pathDeadline,
    pathMilestonesView, pathLifecycleStatus, pathId,
    pathReviewStatus, pathReviewDecision, pathReviewDecisionLabel, pathReviewStatusLabel,
    pathReviewReaction, pathReviewConcern, pathReviewChanges, pathReviewTime, pathReviewReplan,
    pathReviewAccepted, pathEmptyHint, currentStage, goalConverged
  } = useWorkspacePath({
    session, runtime, stageResults, stageStatus, bindings, pathStatus, pathReview, goalResult,
    isRealMode, isBlackbox, isTerminal,
    getEffectiveStageIndex: () => effectiveStageIndex.value
  })

  /* 课表 / 逐课动作 / 总结按课选择 / 路径就绪文案 */
  const {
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
  } = useWorkspaceLessons({
    session, sessionId, busy, activeTab, isRealMode, isBlackbox, isTerminal, isFailedTerminal,
    terminalStatus, currentStage, bindings, stageResults, stageStatus, teachingDetail,
    teachingDetailFailed, teachingTimedOut, interruptedTerminalStatuses: INTERRUPTED_TERMINAL_STATUSES,
    hasPath, goalConverged, pathStatusPath, pathStatusFailed, pathMilestones, pathMilestonesView,
    learningBlockedReason, pathStartable, pathGenerationFailed, pathGenerationInProgress,
    pathReviewAccepted, teachingSessionHistory, learningResult, selectedTeachingSessionId,
    showCurrentTeaching, showArchivedTeaching, refresh, pollingActive, startPolling
  })

  /* ===== 阶段状态机：四阶段 done/active + 进度副标（目标/路径/课堂协同判定） ===== */
  const {
    effectiveStageIndex, stageDone, stageActive, interruptedStage, pausedStage,
    stageProgress, stageProgressParts, stageMiniStatus, goalRoundText, pathProgressText, wrapupLessonStat
  } = useCockpitStages({
    currentStage, bindings, stageStatus, stageResults,
    isTerminal, isFailedTerminal, isInterruptedTerminal, hasWrapup, lessonInterrupted, isPaused,
    goalConversationMessages, pathStatusPath, pathMilestonesView, learnLessons, pathGenerationFailed
  })

  /** 总结步点的内容轴：0 份=未进入、1..N-1=进行中、N/N=已完成。
      2026-11-30 用户走查：格内已写「已出总结 3/7 课」，右上角却还挂「待进入」。 */
  const wrapupProgressState = computed<'none' | 'partial' | 'done'>(() => {
    const { done, total } = wrapupLessonStat.value
    if (!total) return 'none'
    if (done >= total) return 'done'
    return done > 0 ? 'partial' : 'none'
  })

  /** 会话状态简短标签（顶栏点 / hero pill / 卡 meta 同源；2026-10-06 审核 #48：
   *  暂停时三处都必须读到「已暂停」，不得只让顶栏点转琥珀而文字仍写「进行中」） */
  const sessionStatusLabel = computed(() => {
    if (isRealMode.value) return '只读'
    if (isBlackbox.value) return blackboxStatusWord.value
    /* 与 hero 徽章、右栏状态卡同源（2026-12-10 启停走查）：暂停/终止后不再回读原始 status；
       否则「已暂停」的运行状态卡旁边还写「进行中」。 */
    if (runLifecycleState.value === 'paused') return '已暂停'
    if (autopilotRunning.value) return '自动运行'
    // 状态词一律走全局字典（单源）：running → 进行中，不再在页内另写一套同义词
    return statusText(String(session.value?.status ?? ''))
  })

  /* 生命周期动作（暂停/恢复/终止/重试/删除 + 顶栏操作按钮） */
  const {
    lifeStateCockpit, lifeControlsNormal, lifeControlsDanger, runCockpitAction,
    pauseSession, resumeSession, terminateSession, restartLearning, removeSession
  } = useWorkspaceLifecycle({
    session, sessionId, busy, isRealMode, isBlackbox, isPaused, isTerminal,
    runLifecycleState, autopilot, refresh, pollingActive, startPolling, goBack
  })

  /** 路径任务行 → 学习页签：有课堂会话就选中该课（当前/历史走同一套），再切页签。 */
  function openPathLesson(taskId: string) {
    const lesson = learnLessons.value.find((l) => l.taskId === taskId)
    const teachingId = lesson?.teachingSessionId || ''
    if (teachingId) {
      if (teachingId === firstText(bindings.value.teachingSessionId)) showCurrentTeaching()
      else showArchivedTeaching(teachingId)
    }
    selectStageTab('learning')
  }

  /** 右栏「查看本课总结」：把当前课带到总结页签，并预选为该课。 */
  function openViewedLessonWrapup() {
    const lesson = viewedLesson.value
    if (!lesson || !lesson.hasSummary) return
    selectWrapupLesson(lesson)
    selectStageTab('wrapup')
  }

  /* URL 阶段 ↔ 页签（刷新/深链/前进后退）：stage 合法就落该阶段；显式传了非法值（?stage=xxx）
     回落到目标阶段，不让一个拼错的分享链接停在任意页。阶段缺席时保留初始化/自动跟随结果。 */
  watch(
    () => (typeof route?.query?.stage === 'string' ? route.query.stage : undefined),
    (raw) => { syncActiveTabFromQuery(raw) }
  )

  /* 顶栏「刷新真实数据」的广播接住点：loadLiveData(true) 只重拉 live 域，本页会话载荷取自
     独立的 console / virtual-session 接口，不在其中；不接这一手，撤掉 hero 刷新钮后终端会话
     （轮询已停）就没有任何重新读取的入口了。Orchestrator 的页头刷新按钮同样由这条广播接住。 */
  watch(liveRefreshSeq, () => { void refresh() })

  watch(
    sessionId,
    async (id) => {
      if (!id) return
      stopPolling()
      session.value = null
      sessionLoadFailed.value = false
      resetLogs()
      pathStatus.value = null
      pathStatusFailed.value = false
      teachingDetail.value = null
      teachingDetailFailed.value = false
      selectedTeachingSessionId.value = ''
      resetTraces()
      frictionBudget.value = 'normal'
      timelineEntries.value = []
      rawLogs.value = []
      await refresh()
      if (sessionId.value !== id) return
      // 页签默认落点：① 显式 stage 提示优先（2026-10-12 拍板：从学习路径列表进来 = 落 Path 页签，
      //   深链 ?stage=path 同样生效）；② 目标对话控制台落 goal——本页对象是那条 Goal 对话（2026-10-11
      //   走查）；③ 其余跟随 currentStage。后端 currentStage 报的是**学习路径流水线**位置（session-console.ts
      //   buildGoalConsole），课堂会话页面对象就是那一课，课结束落总结合理。
      //   显式传了非法 stage（?stage=xxx）时回落 goal，而不是悄悄改用 currentStage。
      const rawHint = typeof route?.query?.stage === 'string' ? route.query.stage : subPage.value?.stage
      const fallback = isRealMode.value && realKind.value === 'goal' ? 'goal' : currentStage.value
      activeTab.value = fallbackStageFromHint(rawHint, fallback)
      startPolling()
    },
    { immediate: true }
  )

  return {
    // identity
    sessionId, shortId, isRealMode, realKind, sessionProfileId, learner, goBack,
    subPage, TERMINAL_STATUSES, INTERRUPTED_TERMINAL_STATUSES, stageLabel,
    // data
    session, sessionLoadFailed, pathStatus, pathStatusFailed, teachingDetail,
    teachingDetailFailed, teachingDetailLoading, selectedTeachingSessionId, busy,
    stageResults, runtime, stageStatus, bindings, timelineEntries, rawLogs, simClock,
    lessonWrapup, scoreText,
    // traces / logs
    logsFailed, logBox, logFollowsBottom, logPhaseFilter, logPhases, filteredLogs,
    onLogScroll, scrollToBottom, loadLogs,
    refereeTrace, refereeTraceCount, privateStateTrace, privateStateTraceCount,
    refereeTraceViews, hasTraceFlows, unifiedTimeline, parseBlackbox,
    // budget / mode / terminal
    budgetUsage, budgetPct, budgetTone, budgetBadgeCls,
    isBlackbox, blackboxTraceCount, modeText, blackboxStatusWord, sessionStatusLabel,
    isTerminal, terminalStatus, isFailedTerminal, isInterruptedTerminal,
    // blackbox readouts
    cockpitNow, blackboxCanStart, blackboxStartLabel, blackboxStartTitle, blackboxFailureText,
    blackboxStepText, blackboxElapsedText, blackboxHeartbeatText, blackboxEndedText,
    blackboxOutcomeText, blackboxStalled, blackboxIdleHint, blackboxRunTone, blackboxRunStageText,
    blackboxRerunTitle, blackboxRunPhase, blackboxControlNote,
    // lifecycle / pause / autopilot
    manualStopped, teachingTimedOut, isPaused, runLifecycleState,
    autopilot, autopilotRunning, autopilotStopping, autopilotQueued,
    autopilotStartDisabled, autopilotStartTitle, autopilotResultText, autopilotHealth,
    assistedAutopilotLabel, clockTick, autopilotDriver,
    lifeStateCockpit, lifeControlsNormal, lifeControlsDanger, runCockpitAction,
    pauseSession, resumeSession, terminateSession, restartLearning, removeSession,
    // tabs / navigation
    activeTab, selectStageTab, openPathLesson, syncStageQuery, onStepKeydown,
    showSidebar, sidebarOpen,
    // drawer / raw / material
    logsDrawerOpen, logsDrawerTab, openLogsDrawer, closeLogsDrawer, onDrawerTabKeydown,
    rawOpen, closeRaw, rawJsonFull, rawJsonLength, copyRawJson,
    materialView, closeMaterialView, openMaterialView, retryMaterialView, openPathMaterial,
    goExecLogs, goSessionAudit, reconstructFromLearner,
    // path
    pathStatusPath, pathGenerationInProgress, pathGenerationFailed, hasPath, pathGeneratedOrReady,
    pathStartable, learningBlockedReason, pathMilestones, pathDetailTitle, pathDeadline,
    pathMilestonesView, pathLifecycleStatus, pathId,
    pathReviewStatus, pathReviewDecision, pathReviewDecisionLabel, pathReviewStatusLabel,
    pathReviewReaction, pathReviewConcern, pathReviewChanges, pathReviewTime, pathReviewReplan,
    pathReviewAccepted, pathEmptyHint, taskSessionStates,
    // stage / lessons
    currentStage, goalConverged, learningConversation, learningTaskRuntime,
    completedTaskCount, hasCompletedTask, timeoutReadout,
    doneLessonCount, allLessonsDone, lessonContentPending,
    hasRunnablePathTask, hasLearningProgress, hasLearnHistoryOrProgress, learningActive,
    terminalPathCompleted, wrapupTaskSettled, wrapupAvailable,
    showPathReadiness, pathReadinessTone, pathReadinessText,
    goalResult, pathReview, learningResult, conversations, goalConversationMessages,
    teachingSessionHistory, teachingDetailMessages, learnConversationMessages,
    displayedTeachingSessionId, learnLessons, lessonTree, lessonNumber, activeLesson, viewedLesson, viewedLessonHasSummary,
    isLessonReadonly, lessonActionTitle, onLessonClick, learnEmptyHint, learnLessonDisabled,
    onLessonSelect,
    // wrapup selection
    currentWrapupObject, lessonHasSummary, wrapupLessonRows, wrapupLessonDisabled,
    wrapupLessonTitle, onWrapupSelect, selectedWrapupTaskId, wrapupSelectionTouched,
    selectedWrapupLesson, lessonSummarySessionId, selectedWrapupObject, wrapupSourceLine,
    lessonLifecycleStatus, lessonInterrupted,
    openWrapupLesson, selectWrapupLesson, openViewedLessonWrapup,
    hasWrapup, wrapupObject, wrapupSourceBadge, wrapupEmptyHint,
    // stages
    effectiveStageIndex, stageDone, stageActive, interruptedStage, pausedStage, stageProgress, stageProgressParts,
    stageMiniStatus, goalRoundText, pathProgressText, wrapupLessonStat, wrapupProgressState,
    // simulated clock + sim config
    loadSimClock, frictionBudget, frictionSaving, simModel, simModelSaving,
    experimentArm, extensionProbe, advisoryResponse, simFlagsSaving, learnAutoTurnCap,
    saveSimFlags,
    // loaders
    refresh, loadPathStatus, loadTeachingDetail, showCurrentTeaching, showArchivedTeaching,
    startPolling, stopPolling, pollingActive,
    liveApiConfig
  }
}

export type SessionWorkspace = ReturnType<typeof useSessionWorkspace>
