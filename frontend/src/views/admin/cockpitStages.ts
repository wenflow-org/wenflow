/**
 * 阶段状态机域（SessionCockpit.vue 拆分）：
 * 四阶段推进判定（done/active）+ 进度副标 + 迷你状态；阶段流与 StageKey 在此单源导出。
 * goalConverged 等就绪判定与 currentStage 归一留在 SFC（与 Path 状态机互相纠缠）
 */
import { computed, type ComputedRef } from 'vue'
import { asRecord, numberValue } from './cockpitFormat'
import type { PathMilestoneView } from './cockpitPathViews'
import { countDoneLessons, lessonSummaryAvailable, type LearnLesson } from './cockpitLessons'

/* 阶段流：后端 currentStage 枚举是 goal/path/teaching，前端归一为 learning */
export const stageFlow = ['goal', 'path', 'learning', 'wrapup'] as const
export type StageKey = (typeof stageFlow)[number]

export function useCockpitStages(deps: {
  currentStage: ComputedRef<string>
  bindings: ComputedRef<Record<string, unknown>>
  stageStatus: ComputedRef<Record<string, Record<string, unknown>>>
  stageResults: ComputedRef<Record<string, unknown>>
  isTerminal: ComputedRef<boolean>
  isFailedTerminal: ComputedRef<boolean>
  /** 中断类终态（failed/abandoned/timeout/finalization_failed/discarded/superseded，#135） */
  isInterruptedTerminal: ComputedRef<boolean>
  lessonInterrupted?: ComputedRef<boolean>
  /** 会话被按停（运营手动暂停）：与中断区分——它不是失败，但必须在步进 Tab 上立刻可见 */
  isPaused?: ComputedRef<boolean>
  hasWrapup: ComputedRef<boolean>
  goalConversationMessages: ComputedRef<Array<{ role: string; content: string; at?: string }>>
  pathStatusPath: ComputedRef<Record<string, unknown>>
  pathMilestonesView: ComputedRef<PathMilestoneView[]>
  learnLessons: ComputedRef<LearnLesson[]>
  /** 路径是否处于生成失败态（含 generationStatus/status 等信号） */
  pathGenerationFailed?: ComputedRef<boolean>
}) {
  const {
    currentStage, bindings, stageStatus, stageResults,
    isTerminal, isFailedTerminal, isInterruptedTerminal, hasWrapup, lessonInterrupted, isPaused,
    goalConversationMessages, pathStatusPath, pathMilestonesView, learnLessons, pathGenerationFailed
  } = deps

  /** 进度条索引：优先 currentStage，并用 bindings 兜底（避免 key 不一致时全「未开始」） */
  /* 路径证据（2026-10-31 五轮评审 P1）：learningPathId / 生成标志 / 里程碑视图任一存在 */
  const hasPathEvidence = computed(() =>
    !!(bindings.value.learningPathId || stageStatus.value.path?.generated || pathMilestonesView.value.length)
  )
  const effectiveStageIndex = computed(() => {
    const raw = currentStage.value
    const idx = stageFlow.indexOf(raw as StageKey)
    /* 指针不得越过路径档：目标确认后状态机可能把 currentStage 推到 teaching，
       但路径从未生成——「✓路径已完成 / 学习进行中」与右栏「路径尚未生成」同屏打架。
       钳制到路径档（当前阶段 = 路径），与右侧/操作栏同一事实。 */
    if (idx >= 0) return idx >= 2 && !hasPathEvidence.value ? 1 : idx

    // 后端偶发非标准 stage 时，用绑定证据推断
    let cur: number
    if (bindings.value.teachingSessionId || bindings.value.currentTaskId) cur = 2
    else if (bindings.value.learningPathId || stageStatus.value.path?.generated) cur = 1
    else if (bindings.value.goalConversationId) cur = 0
    else cur = 0
    return cur >= 2 && !hasPathEvidence.value ? 1 : cur
  })

  /** 当前真正处于「中断」的阶段（至多一个）——完成阶段不得被涂红（R10 路径详情）。
   *  - 课堂级中断（lessonInterrupted）：中断发生在「学习」档。典型数据是目标台
   *    completed、课堂 timeout：currentStage 可能已推进到 wrapup，但被中断的是课堂，
   *    与目标对话入口看到的应是同一个阶段；不再给已完成的目标/路径/总结挂「中断」。
   *  - 纯会话级中断终态（isInterruptedTerminal，课堂未中断）：中断点就是当前停下的阶段。 */
  const interruptedStage = computed<StageKey | null>(() => {
    if (lessonInterrupted?.value) return 'learning'
    if (isInterruptedTerminal.value) return stageFlow[effectiveStageIndex.value] || null
    return null
  })
  /** 当前暂停阶段：同上，只标当前停下的阶段，不把已走过的阶段一并写「已暂停」。 */
  const pausedStage = computed<StageKey | null>(() =>
    isPaused?.value ? stageFlow[effectiveStageIndex.value] || null : null
  )

  function stageDone(st: StageKey) {
    const idx = stageFlow.indexOf(st)
    const cur = effectiveStageIndex.value

    // Wrapup 不是会话终态的同义词：只有确实写出总结时才算完成。
    // 若中断点恰在总结阶段（且课堂未中断），已有总结也不能打勾——避免 ✓ 与「中断」同框。
    if (st === 'wrapup') return interruptedStage.value === 'wrapup' ? false : hasWrapup.value
    /* 生成失败不是完成：failed 路径行有 id（hasPathEvidence 为 true），历史 currentStage
       可能已停在 path 之后；没有这一守卫时 idx<cur / terminal 分支会把失败路径打绿勾。 */
    if (st === 'path' && pathGenerationFailed?.value) return false
    /* 路径证据守卫（2026-10-31 五轮评审 P1）：路径从未生成时不得打勾——
       teachingSessionId 可能已存在（状态机越过路径推进），不能按下游推断路径完成 */
    if (st === 'path' && !hasPathEvidence.value) return false
    // 中断终态只确认中断点以前的阶段；当前中断阶段不能伪装成完成（#135：timeout/
    // finalization_failed/discarded/superseded 同 failed/abandoned 口径）。
    if ((isFailedTerminal.value || isInterruptedTerminal.value) && idx === cur) return false
    if (isTerminal.value && idx <= cur) return true
    if (idx < cur) return true
    // 同阶段但已有下游证据时，也标完成（如 learning 时 Goal/Path 已完成）
    if (st === 'goal' && (bindings.value.learningPathId || bindings.value.teachingSessionId || cur >= 1)) return true
    if (st === 'path' && (bindings.value.teachingSessionId || cur >= 2)) return true
    // 终止 ≠ 学完：abandoned / failed 可以在任意阶段终止，不能因为「会话已结束」就把
    // Learn 标成完成——已放弃的会话停在 Path 时，Learn 会既打勾又写 0/6 课已完成，
    // 阶段条出现「后一阶段已完成、前一阶段仍进行中」（2026-10-08 走查 d-session-vl）。
    // 正常完成的情形已由上面的 isTerminal && idx<=cur 与 idx<cur 覆盖，
    // 这里只保留「确实写出了总结」这一明确证据。
    // 2026-10-19：判据改用注入的 hasWrapup（与总结卡同一份：读 stageStatus.learning.wrapup
    // 与 stageResults.teaching.wrapup 两处字段）——原先这里只读前一个字段，于是「总结卡有内容、
    // 学习瓦片没打勾」可以同屏出现（两个证据字段一真一假时）。
    if (st === 'learning' && hasWrapup.value) return true
    return false
  }

  function stageActive(st: StageKey) {
    if (isTerminal.value) {
      return st === 'wrapup'
        ? hasWrapup.value
        : stageFlow.indexOf(st) === effectiveStageIndex.value
    }
    if (stageDone(st) && stageFlow.indexOf(st) !== effectiveStageIndex.value) return false
    return stageFlow.indexOf(st) === effectiveStageIndex.value
  }

  function stageCls(st: string) {
    const key = st as StageKey
    return {
      'cp-stage--done': stageDone(key),
      'cp-stage--active': stageActive(key) && !isTerminal.value
    }
  }

  /* 阶段条进度副标（遗留项 2 C2）：当前阶段显示 x/y 或百分比；数据源不足给空串。
     口径（2026-10-06 审核 §主题 4）：`goalConversationMessages` 含平台回复，数全量会把
     「2 学习者发言 + 2 平台回复」说成「对话 4 轮」，与同卡 statstrip 的「已用回合」
     （只数 user）打架。改为只数学习者发言并显式命名，两处读数同源可比。 */
  const goalRoundText = computed(() => {
    const n = goalConversationMessages.value.filter((m) => m.role === 'user').length
    if (n) return `学习者发言 ${n}`
    const confidence = numberValue(stageStatus.value.goal?.confidence)
    if (confidence !== null) return `置信度 ${Math.round(confidence * 100)}%`
    return ''
  })
  const pathProgressText = computed(() => {
    /* 2026-10-12 用户走查：整阶段收齐才 +1 的「0/4 里程碑」读作死的（走查原话「为什么不动态」
       ——明明已完成 2/13 个任务）。步点副标优先走子任务动态读数「任务 d/t」（与 Learn 课树
       同源）；载荷只给概要时退后端计数，里程碑视图/计数是最后兜底（终态会话保持旧读数）。 */
    const tasks = pathMilestonesView.value.flatMap((m) => m.tasks)
    /* 2026-11-11（困惑测试 #28）：列表进度 tooltip 的分母是「本阶段任务数」，这里是整条
       路径摊平——两个数同屏出现（4 vs 21）却没有口径词。这里标「全路径」，列表侧标「本阶段」。
       2026-12-08 走查：`全路径任务 1/4` 断句不通（读成「全路径 / 任务1/4」），
       改成「全路径 N/M 个任务」，量的落点在后、口径词在前。 */
    /* 2026-12-21（R10 路径详情）：同屏学习格读的是 `d/t 课`，这里原先写 `个任务`，且
       学习格数的是「已开始」——同一屏出现 `全路径 1/2 个任务` vs `2/2 课` 的混用。
       现统一用「课」作落点、并明确是「已完成」；学习格也改报完成课数（同一个 d/t）。 */
    if (tasks.length) return `全路径 ${tasks.filter((t) => t.completed).length}/${tasks.length} 课已完成`
    const srPath = asRecord(stageResults.value.path)
    const doneTasks = numberValue(pathStatusPath.value.completedTasks) ?? numberValue(srPath.completedTasks)
      ?? numberValue(stageStatus.value.path?.completedTasks)
    const totalTasks = numberValue(pathStatusPath.value.totalTasks) ?? numberValue(srPath.totalTasks)
      ?? numberValue(stageStatus.value.path?.totalTasks)
    if (doneTasks !== null && totalTasks) return `全路径 ${doneTasks}/${totalTasks} 课已完成`
    const completedMilestones = numberValue(pathStatusPath.value.completedMilestones)
      ?? numberValue(srPath.completedMilestones)
      ?? numberValue(stageStatus.value.path?.completedMilestones)
    const totalMilestones = numberValue(pathStatusPath.value.totalMilestones)
      ?? numberValue(srPath.totalMilestones)
      ?? numberValue(stageStatus.value.path?.totalMilestones)
    if (completedMilestones !== null && totalMilestones) return `${completedMilestones}/${totalMilestones} 里程碑`
    const milestones = pathMilestonesView.value
    if (milestones.length) {
      const doneMilestones = milestones.filter((m) => m.tasks.length && m.tasks.every((t) => t.completed)).length
      return `${doneMilestones}/${milestones.length} 里程碑`
    }
    return ''
  })
  const learnProgressText = computed(() => {
    const done = countDoneLessons(learnLessons.value)
    const total = learnLessons.value.length
    return `课程进度 ${done}/${total}（全路径）`
  })
  /* 2026-12-05：learnStageRollupText 随一体式 Tab 重构退役。
     它原来给阶段瓦片报「已开始 d/t 课 / 课堂已收尾 · 已学完 0/t 课」，
     但那正是用户说的「满屏 4/7」——同一屏四个格子都带不同分母的分数。
     现在学习格只报 `d/t 课`（见 stageProgress），课堂是否收尾改由前缀符号 ✓/●/○ 表达。 */
  /* 总结按课走（2026-10-19 用户走查「总结是按课走的，已生成应该也是按课程走吧」）：
     一节课一份总结，阶段读数不能只说「已生成」这一个有/无的事实。判据与课程映射同源——
     buildLearnLessons 为每节课挑出「有总结的那条会话」（completed / timeout /
     finalization_failed）；当前课堂的总结已落库、但历史条目尚未带终态时，按
     teachingSessionId 补记这一节，避免出现「总结卡有内容、步点却数不到它」。 */
  const wrapupLessonStat = computed(() => {
    const list = learnLessons.value
    const currentId = String(bindings.value.teachingSessionId || '')
    const done = list.filter((l) => lessonSummaryAvailable(l, {
      currentTeachingId: currentId,
      hasCurrentWrapup: hasWrapup.value,
    })).length
    return { done, total: list.length }
  })
/** 阶段读数的「异常前缀 + 数字」两段（2026-12-11 浅色走查）。
 *
 * 原先 `stageProgress` 把「已暂停 · 3 轮」压成一个字符串，统一吃 `.cp-steptab__num`
 * 的 faint 弱化色 + 等宽字体；12px 的中文细笔画在白底上几乎看不见，而「已暂停」恰好
 * 是这一行里最该被看见的信息。拆开后由调用方分别着色：前缀用语义色 600，数字保持弱化。
 */
function stageProgressParts(st: string): { status: '' | '已暂停' | '中断' | '生成失败'; metric: string } {
  const key = st as StageKey
  const metric = stageMetric(key)
  /* 生成失败要让运营在 Tab 上就看见（不仅藏在 title/stepStatusLabel）：这是真异常，
     不是「尚未进入」，不能只靠无文字的圆点。 */
  if (key === 'path' && pathGenerationFailed?.value) return { status: '生成失败', metric }
  /* 中断 / 暂停是阶段级的**真异常**：只挂在真正停下的那一个阶段（interruptedStage /
     pausedStage），不再用 reached(stageActive||stageDone) 把所有已走过的阶段一并涂红。
     2026-12-21（R10 路径详情）：此前 `✓ 目标 中断 · 4 轮 / ✓ 路径 中断 · 4 阶段 /
     ✓ 总结 中断 · 2 篇` 同框——完成阶段被误标「中断」，且当前阶段若已 ✓ 也同框。 */
  if (pausedStage.value === key) return { status: '已暂停', metric }
  if (interruptedStage.value === key) return { status: '中断', metric }
  return { status: '', metric }
}

/** 阶段 Tab 的单一读数（2026-12-05 一体式步进 Tab 重构）。
 *
 * 口径：**每个阶段只报一个数字，且四个数字互不重影**。
 * 旧实现四个瓦片都带「d/t」式读数（`2/5`、`任务 4/21`、`已开始 1/15 课`、`已出总结 0/5 课`），
 * 同一屏出现四组分母不同、含义也不同的分数，用户原话是「满屏 4/7」。
 *
 * 现在：
 * - 目标 → `5 轮`（学习者发言轮次，不再写「学习者发言」全称，Tab 里放不下也不必）
 * - 路径 → `6 阶段`（里程碑数；旧的「全路径任务 4/21」与学习页的课数撞车）
 * - 学习 → `4/7 课`（唯一保留分数的格：它才是「推进到第几节」）
 * - 总结 → `4 篇`（已生成篇数；一篇都没有时留空，不写 `0/5`）
 *
 * 字符串版本供 title / 测试使用；界面按 `stageProgressParts` 分段着色。
 */
function stageProgress(st: string) {
  const { status, metric } = stageProgressParts(st)
  if (status) return metric ? `${status} · ${metric}` : status
  return metric
}

/** 各阶段的读数本体（不含中断/暂停前缀）。 */
function stageMetric(key: StageKey) {
  switch (key) {
    case 'goal': {
      const n = goalConversationMessages.value.filter((m) => m.role === 'user').length
      return n ? `${n} 轮` : ''
    }
    case 'path': {
      const total = pathMilestonesView.value.length
        || numberValue(pathStatusPath.value.totalMilestones)
        || 0
      return total ? `${total} 阶段` : ''
    }
    case 'learning': {
      const list = learnLessons.value
      if (!list.length) return ''
      /* 2026-12-21（R10 路径详情）：原先数「已开始（有课堂 id 或 done）」，把 1 节完成 +
         1 节 timeout 读成 `2/2 课`（像全部学完），与同屏 `全路径 1/2` 打架。改为与
         pathProgressText / stageDone / allLessonsDone 同源的「已完成课数」。 */
      return `${countDoneLessons(list)}/${list.length} 课`
    }
    case 'wrapup': {
      const { done, total } = wrapupLessonStat.value
      /* 未生成时留空：`0/5 篇` 只会让读者去找「那 5 篇在哪」。
         已生成一部分才报数，全部出完也只是一个数，不和别的格重复。
         无课程树的单节会话（total=0）仍走旧兜底：那时没有可数的课次，
         只有「总结已生成 / 还没生成」这一个事实。 */
      if (done) return `${done} 篇`
      return total === 0 && hasWrapup.value ? '总结已生成' : ''
    }
    default:
      return ''
  }
}

/* 阶段胶囊状态标记：已完成 ✓ / 当前 · / 其他空 */
function stageMark(st: string) {
    const key = st as StageKey
    if (stageDone(key)) return '✓'
    if (stageActive(key)) return '·'
    return ''
  }

  /** 阶段迷你状态文本 */
  function stageMiniStatus(st: StageKey) {
    if (st === 'goal') {
      /* 2026-10-31 三轮评审 P1：原 `${全量消息数} 轮` 把「5 学习者发言 + 5 平台回复」
         说成「目标 10 轮」，与步点副标「学习者发言 N」同屏打架。统一读 goalRoundText。 */
      return goalRoundText.value || (stageDone(st) ? '已完成' : '')
    }
    if (st === 'path') {
      return pathMilestonesView.value.length ? `${pathMilestonesView.value.length} 个里程碑` : ''
    }
    if (st === 'learning') {
      const done = countDoneLessons(learnLessons.value)
      const total = learnLessons.value.length
      return total ? `${done}/${total}` : ''
    }
    if (st === 'wrapup') {
      const { done, total } = wrapupLessonStat.value
      if (total && done) return `${done}/${total}`
      return hasWrapup.value ? '已生成' : ''
    }
    return ''
  }

  return {
    effectiveStageIndex, stageDone, stageActive, stageCls, stageMark, interruptedStage, pausedStage,
    stageProgress, stageProgressParts, stageMiniStatus, goalRoundText, pathProgressText, learnProgressText,
    /* 2026-11-01 外部评审 P0：学习总结卡头要与第 4 步同源报「已出总结 d/t 课」，
       而卡头在 SFC 里、这个计数在 composable 里——导出后两处共用一份判定，不再各算一遍。 */
    wrapupLessonStat
  }
}
