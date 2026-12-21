/**
 * 会话页呈现派生域（从 SessionCockpit.vue 拆出，职责边界）：
 * hero 文案/状态 pill、面包屑回写、阶段步进 Tab 三态与读数文案、总结页指标卡与控制态、
 * 知识点状态、学习者资料列表、路径调整建议与运行时横幅（延伸学 / 卡死归因）。
 * 纯派生，不持有会话状态：消费工作区与时间线实例，保证单实例响应式。
 */
import { computed, watch } from 'vue'
import { asRecord, firstText, normalized, formatTime } from '@/views/admin/cockpitFormat'
import { buildLessonWrapup } from '@/views/admin/cockpitWrapup'
import { setSubPageLabel } from '@/views/admin/store'
import { statusText, sessionStatusBadgeCls } from '@/views/admin/statusText'
import { personaDisplayName } from '@/views/admin/cardDisplay'
import { PATH_STATUS_TEXT, PATH_STATUS_BADGE } from '@/views/admin/opsShared'
import { stageFlow, type StageKey } from '@/views/admin/cockpitStages'
import type { LearnLesson } from '@/views/admin/cockpitLessons'
import type { SessionWorkspace } from './useSessionWorkspace'
import type { SessionTimeline } from './useSessionTimeline'

export function useSessionDerivations(ws: SessionWorkspace, tl: SessionTimeline) {
  const {
    session, sessionId, shortId, isRealMode, realKind, isBlackbox, isTerminal, terminalStatus,
    isPaused, manualStopped, teachingTimedOut,
    autopilot, autopilotRunning, runLifecycleState,
    pathLifecycleStatus, lessonLifecycleStatus, pathDetailTitle, pathGeneratedOrReady, hasPath, pathGenerationFailed,
    bindings, teachingDetail, selectedTeachingSessionId, learnLessons, lessonNumber,
    wrapupObject, lessonTree,
    pathMilestonesView, viewedLesson, stageDone, stageActive, lessonContentPending,
    wrapupProgressState, blackboxStatusWord, blackboxRunPhase, learner, goalConversationMessages,
    pathProgressText, timelineEntries, pathStatusPath, stageResults
  } = ws

  /**
   * 建议处理状态词表（2026-12-05）。
   *
   * 四档来自后端 `advisoryStatusOf`：它合看学习者侧 `learnerResponse.action` 与路径表
   * `replanReason`（真重排是否发生），因为「学习者点了确认」和「路径真的改了」是两件事。
   * `adopt_pending` 不能简化成「已采纳」——那会让运营以为路径已经调整过。
   */
  const ADVISORY_STATUS_TEXT: Record<LearnLesson['advisoryStatus'], string> = {
    pending: '待确认',
    adopted: '已采纳并调整路径',
    adopt_pending: '已确认，待重排',
    dismissed: '学习者保持原计划',
  }

  /**
   * 真实会话的教学建议（advisory）—— **按课次**解析（2026-12-05 归位）。
   *
   * 数据形态（实测）：`teaching_sessions.advisory` 每节课一行，同一路径可有多条
   * （样例路径 3 条：13:04 / 13:17 / 13:28）。所以建议天然属于「某一节课的课后评估产物」，
   * 此前被抬成横跨四阶段的全局黄条，出处彻底断链。
   *
   * 解析口径：
   * - 优先读当前查看课的详情（teachingDetail.advisory）—— 左侧切到第几课就是第几课的建议
   * - 首屏未预载详情时退回会话级 teaching.advisory（即最新那节课的建议）
   * 既有数据是结构化对象（ui.title / ui.body），旧注释假设的扁平 title/text 从未在生产出现，
   * 两种形态都吃。
   */
  function parseAdvisory(raw: unknown): {
    priority: string
    title: string
    text: string
    status: LearnLesson['advisoryStatus']
    learnerLabel: string
    learnerAt: string
  } | null {
    let a: Record<string, unknown> = {}
    if (typeof raw === 'string') { try { a = asRecord(JSON.parse(raw)) } catch { a = {} } } else a = asRecord(raw) /* eslint-disable-line local/no-silent-empty-catch -- JSON 解析兜底，不是取数失败 */
    const ui = asRecord(a.ui)
    const priority = String(a.priority || '')
    const title = String(a.title || ui.title || '')
    const text = String(a.text || ui.body || '')
    /* shouldSuggest=false 的建议（判据给了但系统认为不必打扰）不展示成「建议」——
       它会渲染成一条「建议你别调整」，读者只会困惑。判据本身仍留在原文里。 */
    if (a.shouldSuggest === false) return null
    if (!priority || priority === 'none') return null
    if (!title && !text) return null
    const lr = asRecord(a.learnerResponse)
    const action = String(lr.action || '')
    const learnerLabelMap: Record<string, string> = {
      keep: '学习者选择保持原计划', later: '学习者稍后再看', preview: '学习者预览过调整', adopt: '学习者确认调整',
    }
    return {
      priority, title, text,
      /* 状态与课表树同一套口径（后端 advisoryStatusOf 已算过，这里只兜底单课详情场景）：
         adopt 是否有路径重排留痕由后端判定，前端拿到的是最终档位。 */
      status: 'pending',
      learnerLabel: learnerLabelMap[action] || '',
      learnerAt: String(lr.at || ''),
    }
  }
  /** 当前查看课的建议（左侧切课即跟随）。 */
  const currentLessonAdvisory = computed(() => {
    const detail = parseAdvisory(teachingDetail.value?.advisory)
    if (detail) return detail
    return parseAdvisory(asRecord(session.value?.teaching).advisory
      ?? (session.value as Record<string, unknown> | null)?.advisory)
  })
  /** 当前查看课在课表里的记录（供出处行取「第 X 课」与状态）。 */
  const currentLessonRow = computed(() => {
    const id = selectedTeachingSessionId.value || firstText(bindings.value.teachingSessionId)
    if (id) {
      const bySession = learnLessons.value.find((l) => l.teachingSessionId === id)
      if (bySession) return bySession
    }
    const taskId = firstText(bindings.value.currentTaskId)
    return taskId ? learnLessons.value.find((l) => l.taskId === taskId) || null : null
  })
  /** 当前课次建议的「出处 + 处理状态」——卡片与轻提示共用。 */
  const currentAdvisoryMeta = computed(() => {
    const a = currentLessonAdvisory.value
    if (!a) return null
    const row = currentLessonRow.value
    const n = row ? lessonNumber(row.taskId) : null
    const at = row?.advisoryAt ? tl.msgStamp(row.advisoryAt) : ''
    /* 状态优先取后端算好的档位（advisoryStatusOf 合看了 learnerResponse 与路径 replanReason），
       拿不到时退回学习者侧动作的文字。 */
    const statusKey = row?.advisoryStatus || 'pending'
    const statusText = ADVISORY_STATUS_TEXT[statusKey] || ADVISORY_STATUS_TEXT.pending
    return {
      ...a,
      lessonNo: n,
      /** 出处行：`第 5 课后评估建议 · 11-27 22:15`（时间缺失时不写破折号） */
      origin: [n ? `第 ${n} 课后评估建议` : '课后评估建议', at].filter(Boolean).join(' · '),
      statusKey,
      statusText,
      /** 学习者侧动作作为补充（与运营视角状态并存，二者不是一回事） */
      learnerNote: a.learnerLabel && a.learnerLabel !== statusText ? a.learnerLabel : '',
    }
  })
  /** 路径上所有带建议的课次（路径层锚点取最新一条）。 */
  const advisoryLessons = computed(() =>
    learnLessons.value.filter((l) => l.hasAdvisory && l.teachingSessionId)
  )
  /** 最新一条带建议的课次：路径层锚点只指它，不再逐条铺开。 */
  const latestAdvisoryLesson = computed(() => {
    const list = advisoryLessons.value
    if (!list.length) return null
    return list.reduce((a, b) => (String(b.advisoryAt || '') > String(a.advisoryAt || '') ? b : a))
  })
  /** 点路径层锚点 / 课表树标记：切到 04 总结 并选中那节课。 */
  function jumpToAdvisoryLesson(lesson: LearnLesson): void {
    if (lesson.teachingSessionId) selectedTeachingSessionId.value = lesson.teachingSessionId
    void ws.selectStageTab('wrapup')
    void ws.loadTeachingDetail(lesson.teachingSessionId || undefined, { silent: true })
  }
  /** 延伸学观测（#124）：只观测不进重排——延伸段学到的内容与负荷在此如实呈现 */
  const extensionObservability = computed(() => {
    const candidates = [teachingDetail.value?.wrapup, asRecord(session.value?.teaching).wrapup]
    for (const raw of candidates) {
      if (!raw) continue
      let obj: Record<string, unknown> = {}
      if (typeof raw === 'string') { try { obj = asRecord(JSON.parse(raw)) } catch { obj = {} } } else obj = asRecord(raw) /* eslint-disable-line local/no-silent-empty-catch -- JSON 解析兜底，不是取数失败 */
      const obs = asRecord(obj.extensionObservability)
      if (!obs.kind) continue
      return {
        turnCount: Number(obs.turnCount || 0),
        sessionLss: typeof obs.sessionLss === 'number' ? obs.sessionLss : null,
        sessionLf: typeof obs.sessionLf === 'number' ? obs.sessionLf : null,
        learnedConcepts: Array.isArray(obs.learnedConcepts) ? obs.learnedConcepts.map(String) : [],
      }
    }
    return null
  })

  /** 延伸进行中（assisted 轨）：extensionRuntime 只活在编排态，收束后才有 extensionObservability */
  const extensionRuntime = computed(() => {
    const r = asRecord(asRecord(stageResults.value.teaching).extensionRuntime)
    if (r.active !== true) return null
    return { turns: Number(r.turns || 0), maxTurns: Number(r.maxTurns || 0) }
  })

  /** 卡死归因（append-only）：最近一次非收敛判定的证据，供运营回看而不是只留日志 */
  const STUCK_REASON_ZH: Record<string, string> = {
    'non-convergence': '多轮判定未通过',
  }
  function stuckReasonText(raw: string): string {
    const r = String(raw || '')
    return STUCK_REASON_ZH[r] || r
  }
  const stuckAttribution = computed(() => {
    const list = stageResults.value.stuckAttributions
    if (!Array.isArray(list) || list.length === 0) return null
    const last = asRecord(list[list.length - 1])
    return {
      count: list.length,
      at: String(last.at || ''),
      reason: stuckReasonText(String(last.reason || last.attribution || last.verdict || '')),
      /* 归因记录字段是 turns（回合数）；早期视图误读 turn，真实数据会恒显 0。 */
      turn: Number(last.turns ?? last.turn ?? 0),
    }
  })

  /* ===== 原型 renderSessionDetail 骨架数据：hero / 教学闭环 / 阶段推进 / 回合记录 / 知识状态更新 =====
     原则是真数据灌块：后端没有的字段（learner 名、Token、耗时、解答分、阶段回合数）宁缺勿造。 */

  /* hero 副文（原型「学习者 · skill · 开始于时间」对齐真实字段，缺源的段不渲染）：
     学习者名 = 虚拟会话 profile.userName；skill = 真实会话 teaching.subject；开始于 = startTime / createdAt；
     主标题被路径名占用后（2026-10-31 外部评审 P1-1），最近一节课的主题下放副文，单课身份不丢。
     2026-10-31 二轮评审 P2：路径会话里 teaching.subject 就是路径名，与主标题同串——删掉这半句
     （面包屑 + h1 已写两遍，副文不再重复），保留「当前课：…」与开始时间。 */
  const heroSub = computed(() => {
    const segments: string[] = []
    /* 2026-12-04：合成卡的账号名是「想搞懂科学哲学主线」这类诉求句，直接印会把故事名
       填进学习者位置（用户走查的「学习者 系统梳理科学哲学主线」）。与卡墙同源派生人名。 */
    const learnerName = personaDisplayName(firstText(
      String(asRecord(session.value?.profile).userName || ''),
      learner.value?.name || ''
    ))
    if (learnerName) segments.push(`学习者 ${learnerName}`)
    const subject = firstText(String(asRecord(session.value?.teaching).subject || ''))
    if (subject && !(heroUsesPathTitle.value && subject === pathDetailTitle.value)) segments.push(subject)
    const startedRaw = chainStartedAt.value
    const started = startedRaw ? formatTime(startedRaw) : ''
    if (started) segments.push(`开始于 ${started}`)
    return segments.join(' · ')
  })

  /** 全链路起点（2026-11-30 口径修正）：页头「开始于」此前读 teaching.startTime，
      于是目标对话 00:47 开始、路径 00:50 生成，页头却写 01:05（第 1 节课开课时间）。
      按目标消息 → 路径创建 → 课堂开课 → 会话创建取最早时刻，缺哪段跳哪段。 */
  const chainStartedAt = computed(() => {
    const candidates = [
      ...goalConversationMessages.value.map((m) => m.at || ''),
      ...timelineEntries.value.filter((t) => t.kind === 'goal').map((t) => t.time),
      firstText(String(pathStatusPath.value.createdAt || '')),
      firstText(String(asRecord(session.value?.teaching).startTime || '')),
      firstText(String(session.value?.createdAt || '')),
    ]
    let earliest = 0
    for (const raw of candidates) {
      if (!raw) continue
      const ms = new Date(raw).getTime()
      if (Number.isFinite(ms) && (!earliest || ms < earliest)) earliest = ms
    }
    return earliest ? new Date(earliest).toISOString() : ''
  })

  /* hero 主标题：路径会话 = 学习路径名（2026-10-31 外部评审 P1-1「张冠李戴」：路径详情/目标阶段页
     的 h1 挂着最近一节单课的课名，真正的路径名缩在 12px 灰色副行——主位还给路径名，单课主题下放副文）；
     非路径会话仍用会话主题（2026-10-04 全站评审 P2-7：人类可读主题升 24px/700 主位）；都缺回退 shortId */
  /* 2026-11-09 头部降噪：hero 那枚「当前阶段」徽章连同它的两条支撑逻辑一起撤了
     （displayStage 的归一 + hasPathEvidenceCockpit 的判据）。当前阶段现在只由 stepper 的
     高亮瓦片表达；「状态机推到 teaching 但路径本体没生成」这种情形由瓦片自己的
     stepState/stepMeta 呈现（未生成就是「待进入」），不需要第二条口径。 */
  const heroUsesPathTitle = computed(() => {
    if (!hasPath.value || !pathGeneratedOrReady.value) return false
    const pathTitle = pathDetailTitle.value
    return !!pathTitle && pathTitle !== '学习路径'
  })
  const heroTitle = computed(() => {
    if (heroUsesPathTitle.value) return pathDetailTitle.value
    const topic = firstText(String(asRecord(session.value?.teaching).topic || ''))
    if (topic) return topic
    /* 2026-10-31 三轮评审 P1：路径未生成的目标阶段，原回退 shortId 把截断 UUID
       （...84e-41ce636c170a）顶成 H1 大标题。回退链改：故事名 → 学习者名，UUID 仅最后兜底 */
    const storyTitle = firstText(String(asRecord(session.value?.storyContext).title || ''))
    if (storyTitle) return storyTitle
    /* 2026-11-11 走查：真实目标对话载荷把学习者放在 `learner.name`（后端从 users 关系投影），
       不读 profile.userName，导致有学习者名仍回退成 `…42461936_1jslt7n`。两处都认，
       H1 永远是「谁的目标对话」，不再把截断 ID 当标题。 */
    const learnerName = firstText(
      String(asRecord(session.value?.profile).userName || ''),
      learner.value?.name || ''
    )
    if (learnerName) return `${learnerName}的目标对话`
    return shortId.value
  })

  /** hero 头像字母（2026-11-01 外部评审 P2）：原先是写死的 `avatar="S"`——换学员、换路径
   *  都还是 S，被读成 Session/Stage 的硬编码残留。改为取学习者名首字，无名时取真路径名/
   *  story 名首字；`buildPathDetailTitle` 的泛型兜底「学习路径」不是身份（谁都会变成「学」），
   *  与 S 是同一类问题，故显式排除。本页是课堂域，都没有才兜底「课」。 */
  const heroAvatar = computed(() => {
    const learnerName = firstText(
      String(asRecord(session.value?.profile).userName || ''),
      learner.value?.name || ''
    )
    if (learnerName) return learnerName.slice(0, 1)
    const pathTitle = firstText(pathDetailTitle.value || '')
    if (pathTitle && pathTitle !== '学习路径') return pathTitle.slice(0, 1)
    const storyTitle = firstText(String(asRecord(session.value?.storyContext).title || ''))
    if (storyTitle && storyTitle !== '学习路径') return storyTitle.slice(0, 1)
    return '课'
  })

  /* 面包屑同源穿帮（2026-10-31 三轮评审 P1；四轮评审 R3 自愈化）：H1 已回退到故事名，
     面包屑仍可能挂着 openSubPage 带入的裸会话 id。监听 [heroTitle, subPage] 元组——
     不管是载荷晚到、还是 stage 深链让宿主重建 subPage（覆盖掉已写的 label），
     只要当前标签还是裸 id 就用 hero 真名补写；已有可读名（泛型/路径/真名）不抢。 */
  watch([heroTitle, ws.subPage], ([title, sp]) => {
    if (!title || title === shortId.value || !sp || sp.id !== sessionId.value) return
    if (sp.label && sp.label !== sp.id) return
    setSubPageLabel(title)
  }, { immediate: true })

  /* 课堂面包屑（2026-11-11）：从学习者详情进入的课堂，第三段用课堂主题（teaching.topic），
     不再回写路径名——原行为让顶栏读成「用户账号 / 路径名」，看不出是哪节课。
     只在有学习者来源（subPage.from）的真实课堂里生效；路径列表 / 目标对话等入口
     保持原有的路径名回写（那些入口的上级不是学习者，路径名才是正确对象）。
     可覆盖的既有标签：空 / 裸 id / 泛型兜底 / 路径名（路径回写可能早于或晚于载荷）。

     2026-12-05 修复（走查：左栏选中第 3 课，面包屑还停在入口时的第 5 课）：
     原先恒取 `session.value.teaching.topic`——那是**最新那节课**的主题，不跟随左侧切课。
     运营在课表里点来点去，顶上却一直是进来时那一节，容易看串。
     现在优先取当前查看课的主题（teachingDetail.topic），拿不到才退回会话级最新课。 */
  const classroomCrumbTitle = computed(() => {
    if (!isRealMode.value || realKind.value !== 'teaching') return ''
    if (!ws.subPage.value?.from) return ''
    const viewed = firstText(String(asRecord(teachingDetail.value).topic || ''))
    if (viewed) return viewed
    return firstText(String(asRecord(session.value?.teaching).topic || ''))
  })
  /* 可覆盖判据（2026-12-05 补：切课要能改写）。
     原白名单只认「空 / 裸 id / 几枚泛型名 / 路径名」，于是**第一次**写入课堂主题之后就锁死了：
     运营在左侧切到第 3 课，面包屑仍停在第 5 课（那个主题不在白名单里，被判「不许覆盖」）。
     现在只保留一条排除：**路径名不被课堂主题顶掉**（从路径列表进来时，面包屑该是路径名）。
     其余名字一律允许跟着当前查看的课改写。 */
  watch([classroomCrumbTitle, ws.subPage], ([title, sp]) => {
    if (!title || !sp || sp.id !== sessionId.value || sp.label === title) return
    const pathTitle = firstText(pathDetailTitle.value || '')
    /* 路径名不被课堂主题顶掉：从路径列表进来时面包屑该是路径名。
       除此之外的名字（空 / 裸 id / 泛型占位 / 上一个课堂主题）都允许跟着当前课改写。 */
    if (!!pathTitle && sp.label === pathTitle) return
    setSubPageLabel(title)
  }, { immediate: true })

  /* 状态 pill：生命周期合成态（与原顶栏徽章同源）→ mk-badge 档位。
     真实会话载荷没有顶层 status（只有 runtime.status），为不再误报「已创建」，先取顶层 status，缺源回退 runtime。
     暂停优先（2026-10-06 审核 #48）：pause API / 自动驾驶停止后原始 status 仍是 running，
     若被顶层 status 抢先生效，hero pill 与卡 meta 会显示「进行中」，与顶栏琥珀「需关注」矛盾。 */
  const heroLifecycleState = computed(() => {
    if (!session.value) return ''
    if (isPaused.value) return 'paused'
    /* 2026-12-10 启停走查：辅助模式没有 teaching.paused，暂停落在 autopilot.status=stopped。
       此前这里让顶层 status=running 抢先生效，hero 写「进行中」、右栏写「已停止自动驾驶」，
       同一屏两种状态。终态优先，未终态且驱动已停才判暂停。 */
    if (!isTerminal.value && autopilot.value.status === 'stopped') return 'paused'
    /* 启动窗口（2026-12-10 启停走查）：start 只写 autopilot=running，会话 status 要等首轮
       写回才变 running；在此之前 hero 若照读 created，顶栏「自动驾驶 · 0 步」旁就挂着「已创建」。 */
    if (!isTerminal.value && autopilotRunning.value && normalized(session.value?.status) === 'created') return 'running'
    return normalized(session.value?.status) || terminalStatus.value || runLifecycleState.value
  })
  /* 状态 pill 的主语必须与 H1 同一个对象（2026-11-02 P0-3）：真实控制台里 H1 已换成路径名
     （heroUsesPathTitle），徽章却仍报目标对话/课堂会话的 status——目标对话完成后会话 status=completed，
     而它生成的路径仍在学，同一枚绿「已完成」被读成路径学完了。路径状态未知时回落会话生命周期；
     虚拟控制台保留运行态徽章（页面的可操作对象是整个虚拟运行，不由本规则改写）。 */
  const heroUsesPathStatus = computed(() =>
    isRealMode.value && heroUsesPathTitle.value && !!pathLifecycleStatus.value
  )
  const heroUsesLessonStatus = computed(() =>
    isRealMode.value && !heroUsesPathStatus.value && !!lessonLifecycleStatus.value
  )
  const heroStatusText = computed(() => {
    if (!session.value) return '加载中'
    /* 黑盒：hero pill 与标题/右栏/阶段格同词（2026-12-04），否则「启动中」与「已创建」并排出现 */
    if (isBlackbox.value) return blackboxStatusWord.value
    if (heroUsesPathStatus.value) return PATH_STATUS_TEXT[pathLifecycleStatus.value] || statusText(pathLifecycleStatus.value)
    if (heroUsesLessonStatus.value) return statusText(lessonLifecycleStatus.value) || lessonLifecycleStatus.value
    return statusText(heroLifecycleState.value) || statusText(runLifecycleState.value) || '—'
  })
  const heroStatusTone = computed(() => {
    if (!session.value) return 'muted'
    if (isBlackbox.value) {
      if (blackboxRunPhase.value === 'interrupted') return 'bad'
      if (['queued', 'stopping', 'paused'].includes(blackboxRunPhase.value)) return 'warn'
      return 'muted'
    }
    // 路径域徽章映射给的是完整类名（mk-badge--ok），本页 pill 只拼后缀 → 去掉前缀
    if (heroUsesPathStatus.value) {
      return (PATH_STATUS_BADGE[pathLifecycleStatus.value] || 'mk-badge--muted').replace('mk-badge--', '')
    }
    // 课堂档位走教学会话状态单源：timeout / finalization_failed 是 bad（旧 switch 会把它们落到蓝「info」）
    if (heroUsesLessonStatus.value) {
      return sessionStatusBadgeCls(lessonLifecycleStatus.value).replace('mk-badge--', '')
    }
    /* 2026-12-05 Quiet UI：状态标只区分「正常 / 有问题」。
       completed 是**常态**，不该举一枚亮绿实心块——一个复盘页 90% 的会话都是 completed，
       那枚绿标不传递任何信息，只把视线从内容上拉走。改中性。
       只有 failed 保留红色警示（真异常）；paused / created 保留琥珀（需要人插手）。
       abandoned 本就中性；进行中（default）也不该是蓝实心块，同样中性。 */
    switch (heroLifecycleState.value) {
      case 'completed': return 'muted'
      case 'failed': return 'bad'
      case 'abandoned': return 'muted'
      case 'paused':
      case 'created': return 'warn'
      default: return 'muted'
    }
  })

  const statusTitle = computed(() => {
    if (!session.value) return '加载中…'
    if (isBlackbox.value) return ({
      running: '黑盒自动运行中（可暂停或终止）', stopping: '正在暂停：等当前回合返回后停住',
      queued: '正在排队等待运行名额', paused: '已暂停 · 黑盒自动推进已停止（可继续或终止）',
      interrupted: '黑盒实验已中断', completed: '黑盒实验已完成', idle: '黑盒实验尚未运行'
    } as Record<string, string>)[blackboxRunPhase.value] || '黑盒实验尚未运行'
    // pill 改报路径状态时（H1 是路径名），悬停说明也必须说同一个对象，不能仍写「课堂已完成」
    if (heroUsesPathStatus.value) return `路径${PATH_STATUS_TEXT[pathLifecycleStatus.value] || statusText(pathLifecycleStatus.value)}`
    // 徽章改报课堂终态时（P1-3），悬停同样按课堂状态说，不能仍拿目标对话的终态冒充
    const state = heroUsesLessonStatus.value ? lessonLifecycleStatus.value : terminalStatus.value
    return state === 'created'
      ? '课堂未开始'
      : ['failed', 'abandoned'].includes(state)
        ? manualStopped.value ? '已手动停止' : teachingTimedOut.value ? '课堂失败 · 授课超时' : '课堂失败'
        : ws.INTERRUPTED_TERMINAL_STATUSES.includes(state)
          ? '课堂中断'
          : ws.TERMINAL_STATUSES.includes(state)
            ? '课堂已完成'
            : isPaused.value || (!isTerminal.value && autopilot.value.status === 'stopped')
              ? '已暂停 · 自动推进已停止（可继续或终止）'
              : '课堂进行中'
  })

  /* 阶段推进 stepper 三态（done/active/idle 由真实阶段状态机推导）与 meta 文案 */
  /** 当前所处阶段（未终态时一律算「进行中」，即便 stageDone 已成立） */
  function isCurrentStage(st: StageKey): boolean {
    return !isTerminal.value && stageFlow.indexOf(st) === ws.effectiveStageIndex.value
  }
  /* 「已推进」≠「已学完」：当前阶段原先只要 stageDone 成立就照打对勾，于是一整排四个绿色
     对勾与同排的「任务 1/13」「已开始 2/13 课」读成同一件事（2026-11-02 评审 R41/R59）。
     当前阶段永远用序号 + 描边表示，对勾只留给真的走过的阶段。 */
  function stepState(st: StageKey): 'done' | 'active' | 'idle' {
    /* 生成失败的 Path 格绝不能落进 done（绿勾）；用「进行中」的标记位 + stepStatusLabel
       「生成失败」文本表达异常，不新增第四个 CSS 态。 */
    if (st === 'path' && pathGenerationFailed.value) return 'active'
    if (isCurrentStage(st)) return 'active'
    /* 总结格按「已出总结课次」推进：出了一部分就是进行中；全部出完才是已完成。 */
    if (st === 'wrapup' && wrapupProgressState.value === 'partial') return 'active'
    if (st === 'wrapup' && wrapupProgressState.value === 'done') return 'done'
    /* 2026-11-30 口径收紧：只有全部课程学完，学习 / 总结两格才打绿勾。
       课堂收尾、已出总结、0/N 课都只是阶段指针走完，内容轴没学完就保持进行态；
       已终态但未学完全部课程时由 stepStatusLabel 写成「中断」。 */
    const contentIncomplete = (st === 'learning' || st === 'wrapup') && lessonContentPending.value
    if (contentIncomplete && (stageDone(st) || stageActive(st))) return 'active'
    if (stageDone(st)) return 'done'
    if (stageActive(st)) return 'active'
    return 'idle'
  }
  /* 阶段 Tab 的前缀标记（2026-12-05 一体式步进 Tab；2026-12-14 改图形）：
     已完成 = Lucide Check、进行中 = 实心圆点、未进入 = 空心圆点。
     三种标记都读 stepState（与颜色同一判据），所以图形与下划线不会互相矛盾。 */
  /** 当前业务进度的文字徽标（2026-11-30）：与「正在查看的 Tab」分离，
      蓝色边框/底色只表达 activeTab，进度状态只在格内这枚小徽标里说。 */
  function stepStatusLabel(st: StageKey): string {
    if (st === 'path' && pathGenerationFailed.value) return '生成失败'
    /* 黑盒：阶段格与标题同词（2026-12-04）。运行中的阶段格沿用运行态词（启动中 / 自动运行中等），
       与标题/状态卡一致；2026-12-18 起黑盒也有阶段正文可看，但状态词仍按运行态读。 */
    if (isBlackbox.value) {
      if (stageDone(st)) return '已完成'
      if (stageActive(st) || isCurrentStage(st)) return blackboxStatusWord.value
      return '待进入'
    }
    if (isCurrentStage(st) && isPaused.value) return '已暂停'
    /* 目标对话入口的页面会话可能已是 completed，但课堂/路径仍在学：总结出了一部分就是进行中。
       只有课堂确实中断（timeout/失败等）时才让下面的「中断」分支接管。 */
    if (st === 'wrapup' && wrapupProgressState.value === 'partial' && !isPaused.value && (!isTerminal.value || !ws.lessonInterrupted.value)) return '进行中'
    if (st === 'wrapup' && wrapupProgressState.value === 'done') return '已完成'
    const contentIncomplete = (st === 'learning' || st === 'wrapup') && lessonContentPending.value
    if (stageDone(st)) {
      if (contentIncomplete) return ws.lessonInterrupted.value ? '中断' : isPaused.value ? '已暂停' : '进行中'
      return '已完成'
    }
    if (stageActive(st)) return isTerminal.value ? '中断' : isPaused.value ? '已暂停' : '进行中'
    return '待进入'
  }
  /* stepStatusTone 随一体式 Tab 重构退役（2026-12-05）：状态不再用彩色胶囊表达，
     改由 stepMark 的 ✓/●/○ 承担；颜色只需区分「已走过 / 正在走 / 没走」三档，
     那三档写死在 .cp-steptab--{done,active,idle} 的 CSS 里，不需要运行时算 tone。 */
  /** Tab 上的读数（每阶段一个不重影的数字，口径见 cockpitStages.ts#stageProgress）。 */
  function stepMeta(st: StageKey) {
    return ws.stageProgress(st) || ''
  }
  /** 读数分两段渲染（2026-12-11）：异常前缀单独给语义色，数字保持弱化。 */
  function stepMetaParts(st: StageKey) {
    return ws.stageProgressParts(st)
  }
  /** 阶段瓦片的悬停说明（2026-11-11）：1280 宽下阶段名/读数可能被省略号截断，
   *  瓦片本身必须能悬停读全；2026-12-18 起黑盒运行中也允许切页签，不再写「不可手动切换」。 */
  function stepTileTitle(st: StageKey) {
    const status = stepStatusLabel(st)
    const metric = stepMeta(st)
    const body = `${ws.stageLabel(st)} · ${status}${metric ? ` · ${metric}` : ''}`
    return `查看「${ws.stageLabel(st)}」阶段 · ${body}。阶段完成＝全部课程学完（课堂已收尾或已出总结）`
  }
  /* 2026-11-04：页头「路径 任务 x/y」徽章与「阶段推进」Path 瓦片副标同源同串，
     同屏出现两次（评审「同屏重复」）。Path 瓦片已常驻该串时页头不再复述一遍。 */
  const pathProgressRepeatedInStepper = computed(() =>
    !!pathProgressText.value && stepMeta('path') === pathProgressText.value
  )

  /* 评估与控制态（2026-11-24 运营可见性）：后端 wrapupView 已透出 evaluation/controlState/
     shadowDeterministic，但本页此前只渲染 summary 文本。运营排查「这节课判了什么档、池化后
     落了什么值、下一节为什么被压到 recover」时，必须能在同一页看到这条链路，而不是只看负荷行。 */
  const TIER_ZH: Record<string, string> = { low: '低', mid: '中', high: '高' }
  const PACING_ZH: Record<string, string> = { recover: '降压恢复', steady: '按序推进', push: '放开推进' }
  const LEVEL_ZH: Record<string, string> = { low: '低', medium: '中', high: '高' }
  /* 会话评估/长期状态/影子统计在后端存在 0–10 与 0–100 两套刻度；
     页面上统一成 0–100 整数，避免 25 / 18 与 0.8 同屏被读成算错。 */
  const metric100 = (v: unknown): number | null => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null
    return Math.round(Math.abs(v) <= 10 ? v * 10 : v)
  }
  const signedMetric100 = (v: unknown): number | null => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null
    return Math.round(Math.abs(v) <= 10 ? v * 10 : v)
  }
  const SESSION_METRICS = [
    ['sessionLss', '学习压力'],
    ['sessionKtl', '知识获得'],
    ['sessionLf', '学习疲劳'],
  ] as const
  interface WrapupMetricCard {
    key: string
    label: string
    value: string
    tier: string
    note: string
  }
  /* 四格核心指标（2026-11-30）：把「本节评估」和「数字对比」合并成一张卡。
     主值放大加粗，档位紧跟标签；统计值与偏差降成浅灰副行——同一组数字只说一遍。 */
  const wrapupMetricCards = computed<WrapupMetricCard[]>(() => {
    const w = wrapupObject.value
    const ev = asRecord(w.evaluation)
    const tiers = asRecord(ev.tiers)
    const st = asRecord(w.stateUpdate)
    const det = asRecord(asRecord(w.shadowDeterministic).deterministic)
    const delta = asRecord(asRecord(w.shadowDeterministic).delta)
    const cards: WrapupMetricCard[] = []
    const absDelta = (key: string): number | null => {
      const raw = delta[key]
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
      return Math.round(Math.abs(raw) <= 10 ? Math.abs(raw) * 10 : Math.abs(raw))
    }
    for (const [key, label] of SESSION_METRICS) {
      const shadowKey = key.replace(/^session/, '').toLowerCase()
      const evalValue = metric100(ev[key])
      // 旧会话没有 evaluation 时回落 stateUpdate，保证「落库值」仍可见。
      const value = evalValue ?? metric100(st[shadowKey])
      if (value === null) continue
      const stat = metric100(det[shadowKey])
      const deviation = absDelta(shadowKey)
      const tier = evalValue !== null ? TIER_ZH[String(tiers[key] || '')] || '' : ''
      cards.push({
        key,
        label,
        value: String(value),
        tier,
        note: [
          stat !== null ? `统计 ${stat}` : '',
          deviation !== null ? `偏差 ${deviation}` : '',
        ].filter(Boolean).join(' · '),
      })
    }
    // 第四格：状态平衡 + 置信度 / 硬事件。没有这三个字段时第四格不硬造。
    const lsb = signedMetric100(st.lsb)
    const conf = typeof ev.confidence === 'number' && Number.isFinite(ev.confidence)
      ? Math.round(ev.confidence * 100)
      : null
    const hard = asRecord(det.hardSignals)
    const independent = typeof hard.independentPasses === 'number'
      && typeof hard.checkpointSamples === 'number'
      && hard.checkpointSamples > 0
      ? `${hard.independentPasses}/${hard.checkpointSamples}`
      : ''
    if (lsb !== null || conf !== null) {
      cards.push({
        key: 'lsb',
        label: '状态平衡',
        value: lsb !== null ? String(lsb) : '—',
        tier: '',
        note: [
          conf !== null ? `置信度 ${conf}%` : '',
          independent ? `独立作答 ${independent}` : '',
        ].filter(Boolean).join(' · '),
      })
    }
    return cards
  })
  /* 控制态压成单行横向键值：5 项均匀排开，不再用解释句占第二行。 */
  const wrapupControlItems = computed<Array<{ label: string; value: string }>>(() => {
    const cs = asRecord(wrapupObject.value.controlState)
    if (!Object.keys(cs).length) return []
    return [
      cs.paceMode ? { label: '节奏', value: PACING_ZH[String(cs.paceMode)] || String(cs.paceMode) } : null,
      cs.challengeLevelCap ? { label: '难度', value: `≤${LEVEL_ZH[String(cs.challengeLevelCap)] || String(cs.challengeLevelCap)}` } : null,
      cs.conceptLoad ? { label: '概念', value: LEVEL_ZH[String(cs.conceptLoad)] || String(cs.conceptLoad) } : null,
      cs.checkpointNeed ? { label: '考测', value: LEVEL_ZH[String(cs.checkpointNeed)] || String(cs.checkpointNeed) } : null,
      cs.reviewPriority ? { label: '巩固', value: LEVEL_ZH[String(cs.reviewPriority)] || String(cs.reviewPriority) } : null,
    ].filter((item): item is { label: string; value: string } => item !== null)
  })
  /* 弃课锁是异常态，保留为一枚琥珀提示；正常态不显示。 */
  const wrapupDistressText = computed(() => {
    const cs = asRecord(wrapupObject.value.controlState)
    const flags = asRecord(cs.controlFlags)
    if (flags.distressRecover !== true) return ''
    const at = firstText(flags.distressRecoverAt)
    return at ? `弃课锁生效 · ${formatTime(at)} 触发` : '弃课锁生效'
  })
  /** 选中课的总结正文：与评估/控制态同源，不再另读当前课堂详情。 */
  const summaryLessonWrapup = computed(() => {
    const wrapup = wrapupObject.value
    return Object.keys(wrapup).length ? buildLessonWrapup({ wrapup }) : null
  })
  /* 「学习评估」原文是一句 `亮点：… 改进：…`；拆成两条独立行。
     结构化 strengths/improvements 只作字段缺失时的兜底——正常数据里两者是同一份
     评价的两种表示，同时渲染就是本节底部那块重复的「评估」。 */
  const lessonEvaluationParts = computed(() => {
    const w = summaryLessonWrapup.value
    if (!w) return { good: '', improve: '', unlabeled: '' }
    const raw = String(w.learningEvaluation || '').trim()
    let good = ''
    let improve = ''
    let unlabeled = ''
    if (raw) {
      const goodMatch = raw.match(/(?:亮点|优势|优点)[：:]\s*([\s\S]*?)(?=(?:改进|不足|待改进|建议)[：:]|$)/)
      const improveMatch = raw.match(/(?:改进|不足|待改进)[：:]\s*([\s\S]*)$/)
      good = goodMatch?.[1]?.trim() || ''
      improve = improveMatch?.[1]?.trim() || ''
      if (!good && !improve) unlabeled = raw
    }
    const joinEvalItems = (items: string[]) =>
      items
        .map((s) => String(s || '').trim().replace(/[。；;]+$/, ''))
        .filter(Boolean)
        .join('；')
    if (!good && w.strengths.length) good = joinEvalItems(w.strengths)
    if (!improve && w.improvements.length) improve = joinEvalItems(w.improvements)
    // 结构化亮点/改进已能分段时，不再额外渲染未分段的原文，避免同一评价出现两遍。
    if (good || improve) unlabeled = ''
    return { good, improve, unlabeled }
  })
  const KNOWLEDGE_STATUS_TEXT: Record<string, string> = { mastered: '已掌握', learning: '学习中', review: '待复习', pending: '未开始' }
  const realTeachingBlock = computed(() => asRecord(isRealMode.value ? session.value?.teaching : null))
  const knowledgeRows = computed<Array<{ name: string; value: string; statusLabel: string; statusTone: string; deltaText: string }>>(() => {
    /* 2026-11-30：优先读当前查看课的详情快照（teachingDetail.knowledgeState），
       让左侧课表切到哪节，底部知识状态就跟着哪节；详情未加载时回落到会话级当前课快照。 */
    const detailKnowledge = teachingDetail.value?.knowledgeState
    const raw = isRealMode.value
      ? (Array.isArray(detailKnowledge) && detailKnowledge.length ? detailKnowledge : realTeachingBlock.value.knowledgeState)
      : ws.lessonWrapup.value?.knowledgeItems
    if (!Array.isArray(raw)) return []
    return raw.map(asRecord).map((item) => {
      const name = firstText(item.name)
      if (!name) return null
      // progress 缺失（null/undefined）不得经 Number(null)=0 误读为 0%，回退到状态词
      const progress = typeof item.progress === 'number' && Number.isFinite(item.progress) ? item.progress : null
      // 后端若带本课前后快照（previousProgress/beforeProgress），右栏直接给「72% → 95%」；
      // 当前投影尚无此字段时保持空串，只显示当前值，不臆造变化量。
      const beforeRaw = item.previousProgress ?? item.beforeProgress
      const before = typeof beforeRaw === 'number' && Number.isFinite(beforeRaw) ? beforeRaw : null
      const status = normalized(item.status)
      const statusLabel = KNOWLEDGE_STATUS_TEXT[status] || ''
      // 2026-10-11 走查：进度与状态是两维。原先「有 progress 就只显示百分比」，于是 100% + status=learning
      // 的知识点在页面上读成「已掌握」（本条会话 6 条全 100%，其中 2 条平台仍标学习中）。两维都要给。
      const value = progress !== null ? `${Math.round(progress)}%` : (statusLabel || '—')
      return {
        name,
        value,
        statusLabel: progress !== null ? statusLabel : '',
        statusTone: status === 'mastered' ? 'ok' : status === 'learning' ? 'info' : status === 'review' ? 'warn' : 'muted',
        deltaText: progress !== null && before !== null ? `${Math.round(before)}% → ${Math.round(progress)}%` : ''
      }
    }).filter((row): row is { name: string; value: string; statusLabel: string; statusTone: string; deltaText: string } => !!row)
  })
  /** 右栏阶段摘要：当前课所在里程碑（阶段号 / 已完成课数 / 总课数）。 */
  const viewedStage = computed(() => {
    const lesson = viewedLesson.value
    if (!lesson) return null
    const group = lessonTree.value.find((g) => g.milestone === lesson.milestone)
    if (!group) return null
    const msIndex = pathMilestonesView.value.findIndex((m) => m.title === lesson.milestone)
    const stageNumber = msIndex >= 0 ? pathMilestonesView.value[msIndex].stageNumber : 1
    const total = group.lessons.length
    const done = group.doneCount
    return {
      stageNumber,
      title: group.milestone,
      done,
      total,
      pct: total ? Math.round((done / total) * 100) : 0,
    }
  })
  const knowledgeMasteredCount = computed(() => knowledgeRows.value.filter((row) => row.statusLabel === '已掌握').length)
  /** 单课知识点的进度条色调：只有 mastered 给绿，学习中/待复习不再整条满格绿灯。 */
  function knowledgeBarTone(status: string) {
    if (status === 'mastered') return 'ok'
    if (status === 'review') return 'warn'
    return 'info'
  }
  /** 知识点状态色阶（与学习页本课状态胶囊共用同一套 data-tone 软胶囊）。 */
  function knowledgeStateTone(status: string) {
    if (status === 'mastered') return 'ok'
    if (status === 'review') return 'warn'
    if (status === 'learning') return 'info'
    return 'muted'
  }

  /* ===== 学习者资料（上传附件 + 联网采集入库，2026-10-11 走查）=====
     数据只在真实目标对话控制台载荷里（后端 materialSummaries 投影：列表级字段 + brief 理解摘要，正文不进载荷）。
     brief = Document Summary Index 的每资料摘要节点（docType/subject/audience/overview/coreConcepts/naturalDivisions/toc），
     goal 对话与 path 生成复用同一份 —— 这里呈现的就是那份「结果」。 */
  interface RealMaterial {
    id: string
    name: string
    origin: 'upload' | 'web'
    originLabel: string
    sizeText: string
    subject: string
    overview: string
    concepts: string[]
    divisions: string[]
    docType: string
    tocCount: number
    hasBrief: boolean
    sourceUrl: string
    sourceHost: string
    timeText: string
    timeTitle: string
  }
  const realMaterials = computed<RealMaterial[]>(() => {
    if (!isRealMode.value) return []
    const raw = (session.value as Record<string, unknown> | null)?.materials
    if (!Array.isArray(raw)) return []
    return raw
      .map(asRecord)
      .map((m) => {
        const brief = asRecord(m.brief)
        const origin = normalized(m.origin) === 'web' ? ('web' as const) : ('upload' as const)
        const sourceUrl = firstText(m.sourceUrl)
        let sourceHost = ''
        if (sourceUrl) {
          try { sourceHost = new URL(sourceUrl).host } catch { sourceHost = sourceUrl.slice(0, 32) }
        }
        const chars = Number(m.charCount) || 0
        const stamp = origin === 'web' ? firstText(m.fetchedAt, m.createdAt) : firstText(m.createdAt)
        const concepts = Array.isArray(brief.coreConcepts) ? brief.coreConcepts.map((c) => String(c)).filter(Boolean).slice(0, 6) : []
        const divisions = Array.isArray(brief.naturalDivisions) ? brief.naturalDivisions.map((c) => String(c)).filter(Boolean).slice(0, 1) : []
        return {
          id: firstText(m.id) || firstText(m.name),
          name: firstText(m.name) || '未命名资料',
          origin,
          originLabel: origin === 'web' ? '联网采集' : '学习者上传',
          sizeText: `${chars.toLocaleString('zh-CN')} 字`,
          subject: firstText(brief.subject),
          overview: firstText(brief.overview),
          concepts,
          divisions,
          docType: firstText(brief.docType),
          tocCount: Number(brief.tocCount) || 0,
          hasBrief: !!Object.keys(brief).length,
          sourceUrl,
          sourceHost,
          timeText: stamp ? formatTime(stamp) : '—',
          timeTitle: origin === 'web' ? '联网采集入库时间' : '上传时间'
        }
      })
      .filter((m) => !!m.name)
  })
  /**
   * 折叠项 summary 右侧的计数（2026-12-05 随资料搬进右栏）。
   * 只报「几份」；有资料没生成理解摘要时补一句，免得展开后才发现是空壳。
   */
  const materialMetaText = computed(() => {
    const list = realMaterials.value
    if (!list.length) return ''
    const withBrief = list.filter((m) => m.hasBrief).length
    return withBrief === list.length ? `${list.length} 份` : `${list.length} 份 · ${withBrief} 份有摘要`
  })

  return {
    ADVISORY_STATUS_TEXT, currentAdvisoryMeta, latestAdvisoryLesson, jumpToAdvisoryLesson,
    extensionObservability, extensionRuntime, stuckAttribution,
    heroSub, heroTitle, heroAvatar, heroUsesPathTitle, heroUsesPathStatus, heroUsesLessonStatus,
    heroStatusText, heroStatusTone, statusTitle, classroomCrumbTitle,
    isCurrentStage, stepState, stepStatusLabel, stepMeta, stepMetaParts, stepTileTitle,
    pathProgressRepeatedInStepper,
    wrapupMetricCards, wrapupControlItems, wrapupDistressText, summaryLessonWrapup,
    lessonEvaluationParts, KNOWLEDGE_STATUS_TEXT, knowledgeRows, viewedStage,
    knowledgeMasteredCount, knowledgeBarTone, knowledgeStateTone,
    realMaterials, materialMetaText
  }
}

export type SessionDerivations = ReturnType<typeof useSessionDerivations>
