/**
 * 会话工作区 · 路径派生域（从 useSessionWorkspace 拆出）：
 * 路径身份/生成状态/可启动条件/里程碑视图/生命周期与评审读数、当前阶段归一、目标收敛判定。
 * 纯派生；阶段索引由 useCockpitStages 在装配后段提供，经 getter 惰性读取。
 */
import { computed, type ComputedRef, type Ref } from 'vue'
import {
  asRecord, firstText, normalized, boolValue, formatTime,
  pathDeadlineView
} from '@/views/admin/cockpitFormat'
import {
  collectPathMilestones, buildPathMilestonesView, buildPathDetailTitle,
  pathReviewDecisionLabelOf, pathReviewStatusLabelOf
} from '@/views/admin/cockpitPathViews'

export function useWorkspacePath(deps: {
  session: Ref<Record<string, unknown> | null>
  runtime: ComputedRef<Record<string, unknown>>
  stageResults: ComputedRef<Record<string, unknown>>
  stageStatus: ComputedRef<Record<string, Record<string, unknown>>>
  bindings: ComputedRef<Record<string, unknown>>
  pathStatus: Ref<Record<string, unknown> | null>
  pathReview: ComputedRef<Record<string, unknown>>
  goalResult: ComputedRef<Record<string, unknown>>
  isRealMode: ComputedRef<boolean>
  isBlackbox: ComputedRef<boolean>
  isTerminal: ComputedRef<boolean>
  /** 惰性读取有效阶段索引（useCockpitStages 在装配后段创建） */
  getEffectiveStageIndex: () => number
}) {
  const {
    session, runtime, stageResults, stageStatus, bindings, pathStatus, pathReview,
    goalResult, isRealMode, isBlackbox, isTerminal, getEffectiveStageIndex
  } = deps

  const pathStatusPath = computed(() => asRecord(pathStatus.value?.path))
  const pathGenerationStatus = computed(() => {
    const value = pathStatusPath.value.generationStatus ?? pathStatus.value?.generationStatus
    return asRecord(value)
  })
  const pathId = computed(() => firstText(
    bindings.value.learningPathId,
    pathStatus.value?.learningPathId,
    pathStatusPath.value.id,
    stageStatus.value.path?.learningPathId
  ))
  /* 真实会话（session-real）不调用虚拟会话专用的 path-status（loadPathStatus 直接置 null），
     路径状态只在 stageResults.path / session.path 上。只读 pathStatus 会让真实失败路径的
     pathGenerationFailed 永远是 false → stageDone('path') 打绿勾。故真实侧的同构路径状态
     一并纳入；generationStatus（core/stageDesign 分步态）同样可能是失败信号。 */
  const pathViewRecord = computed(() => asRecord(stageResults.value.path))
  const pathViewGeneration = computed(() => asRecord(pathViewRecord.value.generationStatus))
  const sessionPathRecord = computed(() => asRecord(session.value?.path))
  const pathStateValues = computed(() => [
    normalized(pathStatus.value?.status),
    normalized(pathStatusPath.value.status),
    normalized(pathStatusPath.value.generationStatus),
    normalized(pathStatus.value?.generationStatus),
    normalized(pathGenerationStatus.value.status),
    normalized(pathGenerationStatus.value.core),
    normalized(pathGenerationStatus.value.stageDesign),
    normalized(pathGenerationStatus.value.phase),
    /* 真实会话：stageResults.path / session.path 的 status 与 generationStatus 与虚拟侧同口径 */
    normalized(pathViewRecord.value.status),
    normalized(pathViewGeneration.value.status),
    normalized(pathViewGeneration.value.core),
    normalized(pathViewGeneration.value.stageDesign),
    normalized(pathViewGeneration.value.phase),
    normalized(sessionPathRecord.value.status),
    normalized(asRecord(sessionPathRecord.value.generationStatus).status)
  ].filter(Boolean))
  const pathGenerationInProgress = computed(() =>
    pathStateValues.value.some((state) => ['generating', 'pending', 'queued', 'processing', 'in_progress', 'running'].includes(state))
  )
  const pathGenerationFailed = computed(() =>
    pathStateValues.value.some((state) => ['failed', 'error', 'cancelled'].includes(state))
  )
  const hasPath = computed(() =>
    !!(pathId.value || stageStatus.value.path?.generated)
  )
  const pathGeneratedOrReady = computed(() =>
    hasPath.value
    && !pathGenerationInProgress.value
    && !pathGenerationFailed.value
    && !['not_started', 'not_found'].includes(normalized(pathStatus.value?.status))
  )
  const pathStartable = computed(() => {
    const value = boolValue(pathStatusPath.value.canStartLearning)
      ?? boolValue(pathStatus.value?.canStartLearning)
    return value === true
  })
  const learningBlockedReason = computed(() => firstText(
    pathStatusPath.value.learningBlockedReason,
    pathStatus.value?.learningBlockedReason
  ))
  const pathMilestones = computed(() => collectPathMilestones(pathStatusPath.value, pathStatus.value, stageResults.value.path))

  /* Path 内容展示：标题/元信息/里程碑/任务（读 path-status 的完整结构；真实模式读 stageResults.path）。
     2026-10-12 拍板：路径不再有独立详情页，Path 页签即路径内容本体（PathJourneyPanel 自取
     getPathDetail 全量行）；路径难度/体量/里程碑数不再在页签头复读，截止原文收敛到「目标」页。 */
  const pathDetailTitle = computed(() => buildPathDetailTitle(pathStatusPath.value, stageResults.value.path))
  /* 路径截止日（2026-10-28 数据审计）：session-console 的 path 视图带出 deadline/deadlineText。
     2026-12-01 起不再挂在路径页签头，只在「目标」页作为时间维度的补充（结构化截止日优先）。
     2026-12-05 右栏改复用 C 端确认面板后，面板本身不含截止原文，这里保留一行轻量补充。 */
  const pathDeadline = computed(() => pathDeadlineView(asRecord(session.value?.path).deadline, asRecord(session.value?.path).deadlineText))
  const pathMilestonesView = computed(() => buildPathMilestonesView(pathMilestones.value, firstText(bindings.value.currentTaskId)))
  /* 路径自身生命周期状态（active/completed/…）：真实控制台由 session-console 的 resolvePathView
     带在 stageResults.path（顶层 path 同源），虚拟控制台走 path-status 接口。
     H1 换成路径名后 hero 状态 pill 要用它，不能再拿目标对话/课堂会话的 status 顶替
     （2026-11-02 P0-3：目标对话已完成、它生成的路径仍在学，同一枚绿「已完成」被读成路径学完了）。 */
  const pathLifecycleStatus = computed(() => normalized(firstText(
    pathStatusPath.value.status,
    pathStatus.value?.status,
    asRecord(stageResults.value.path).status,
    asRecord(session.value?.path).status
  )))

  /* Path 评审展示：stageResults.path_review */
  const pathReviewStatus = computed(() => normalized(pathReview.value.status))
  const pathReviewDecision = computed(() => normalized(pathReview.value.decision) || 'pending')
  const pathReviewDecisionLabel = computed(() => pathReviewDecisionLabelOf(pathReviewDecision.value))
  const pathReviewStatusLabel = computed(() => pathReviewStatusLabelOf(pathReviewStatus.value))
  const pathReviewReaction = computed(() => firstText(pathReview.value.reaction))
  const pathReviewConcern = computed(() => firstText(pathReview.value.biggestConcern))
  const pathReviewChanges = computed(() => {
    const list = pathReview.value.visibleRequestedChanges
    return Array.isArray(list) ? list.map((item) => String(item || '').trim()).filter(Boolean) : []
  })
  const pathReviewTime = computed(() => {
    const raw = firstText(pathReview.value.reviewedAt)
    return raw ? formatTime(raw) : ''
  })
  const pathReviewReplan = computed(() => {
    const replan = asRecord(pathReview.value.replan)
    if (!Object.keys(replan).length) return ''
    if (pathReviewStatus.value === 'replanning') return '正在根据评审意见重新规划路径…'
    if (pathReviewStatus.value === 'replanned') return '已根据评审意见生成新版路径，请再次评审。'
    return ''
  })

  /** 后端原始阶段（teaching/goal/path/summary）：生命周期控件按它收窄能力，
   *  不能用下面归一后的 currentStage（那里 teaching→learning） */
  const currentStage = computed(() => {
    const raw = String(runtime.value.currentStage || session.value?.currentStage || 'goal').toLowerCase()
    // 后端枚举是 teaching，前端统一用 learning；兼容旧日志里的 learn/teach 别名
    if (raw === 'teaching' || raw === 'learn' || raw === 'teach') return 'learning'
    if (raw === 'summary') return 'wrapup'
    return raw
  })

  const goalConverged = computed(() => {
    const goalStage = normalized(goalResult.value.finalStage || goalResult.value.stage || stageStatus.value.goal?.stage)
    return stageStatus.value.goal?.ready === true
      || ['ready', 'completed'].includes(goalStage)
      || getEffectiveStageIndex() >= 1
      || hasPath.value
  })

  /* Path 空态同样只反映状态，不写跨阶段操作引导；真实模式明示数据边界 */
  const pathEmptyHint = computed(() => {
    if (isRealMode.value) return '该真实会话尚未生成路径（无关联学习路径）。'
    /* 终态黑盒：运行已经在目标阶段结束，再说「目标未确认」会和阶段条 ✓ / 右栏
       「目标澄清已结束」打架——只陈述事实：这次没有生成路径。 */
    if (isBlackbox.value && isTerminal.value) return '本次黑盒运行在目标阶段结束，未生成路径。'
    return goalConverged.value ? '目标已确认，路径生成后会显示在这里。' : '目标确认后，这里会显示阶段安排与课程。'
  })

  const pathReviewAccepted = computed(() => {
    const reviewStatus = normalized(pathReview.value.status)
    const runtimeReview = asRecord(stageStatus.value.path?.review)
    const decision = normalized(pathReview.value.decision || runtimeReview.decision)
    const reviewedPathId = firstText(pathReview.value.reviewedPathId)
    return reviewStatus === 'accepted'
      && decision === 'accept'
      && !!pathId.value
      && reviewedPathId === pathId.value
  })

  return {
    pathStatusPath, pathGenerationInProgress, pathGenerationFailed, hasPath, pathGeneratedOrReady,
    pathStartable, learningBlockedReason, pathMilestones, pathDetailTitle, pathDeadline,
    pathMilestonesView, pathLifecycleStatus, pathId,
    pathReviewStatus, pathReviewDecision, pathReviewDecisionLabel, pathReviewStatusLabel,
    pathReviewReaction, pathReviewConcern, pathReviewChanges, pathReviewTime, pathReviewReplan,
    pathReviewAccepted, pathEmptyHint,
    currentStage, goalConverged
  }
}

export type WorkspacePath = ReturnType<typeof useWorkspacePath>
