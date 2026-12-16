/**
 * 会话工作区 · 加载与轮询域（从 useSessionWorkspace 拆出）：
 * 双模式会话载荷（console / virtual-session）、日志、路径状态、单课详情、模拟时钟与仿真配置、
 * 轮询链、深链来源回补。持有这些数据 ref；页面动作与其它派生域通过返回值消费。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { subPage, setSubPageLabel, setSubPageFrom } from '@/views/admin/store'
import { errMsg } from '@/views/admin/live'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import { parseLogEntry } from '@/views/admin/sessionLog'
import { useSafePolling } from '@/composables/useSafePolling'
import { asRecord, firstText, formatLogTime, scoreText } from '@/views/admin/cockpitFormat'
import { timelineKindLabel } from '@/views/admin/cockpitTraces'
import { LOG_WINDOW, type CockpitLogEntry } from '@/views/admin/useCockpitLogs'
import { buildLessonWrapup } from '@/views/admin/cockpitWrapup'
import { mapVirtualLogEntries } from './virtualLogEntries'

export interface TimelineEntry {
  time: string
  kind: string
  title: string
  detail: string
  raw?: string
}

export function useWorkspaceLoad(deps: {
  sessionId: ComputedRef<string>
  session: Ref<Record<string, unknown> | null>
  sessionLoadFailed: Ref<boolean>
  isRealMode: ComputedRef<boolean>
  isBlackbox: ComputedRef<boolean>
  isTerminal: ComputedRef<boolean>
  busy: Ref<boolean>
  realKind: Ref<'teaching' | 'goal'>
  bindings: ComputedRef<Record<string, unknown>>
  timelineEntries: Ref<TimelineEntry[]>
  rawLogs: Ref<Record<string, unknown>[]>
  clockTick: Ref<number>
  logsFailed: Ref<boolean>
  appendLogs: (entries: CockpitLogEntry[]) => void
  resetLogs: () => void
  parseBlackbox: () => void
}) {
  const {
    sessionId, session, sessionLoadFailed, isRealMode, isBlackbox, isTerminal, busy, realKind,
    bindings, timelineEntries, rawLogs, clockTick, logsFailed, appendLogs, resetLogs, parseBlackbox
  } = deps

  const pathStatus = ref<Record<string, unknown> | null>(null)
  const pathStatusFailed = ref(false)
  const teachingDetail = ref<Record<string, unknown> | null>(null)
  /* 真实单课载荷缓存（键 = 课堂会话 id；随本座舱实例存亡）：课程树来回切换不重复打接口 */
  const realLessonCache = new Map<string, Record<string, unknown>>()
  const teachingDetailFailed = ref(false)
  const teachingDetailLoading = ref(false)
  /** 当前查看课时的 wrapup 总结数据 */
  const lessonWrapup = computed(() => buildLessonWrapup(teachingDetail.value))

  /** P1#7 课时健康读数：真实模式且有总结时上提首屏（理解/参与/LSS/KTL/困惑点）。
      口径=当前查看课时单课读数（前端唯一可得），会话级聚合需后端，title 如实说明。 */
  const selectedTeachingSessionId = ref('')

  /* 刷新/深链兜底（2026-11-11）：URL 没带 from（或旧的分享链接根本没有 from）时，
     用真实课堂载荷里的 learner 块反查来源，补回「用户账号 / cs」这一层。
     只补真实课堂（kind=teaching）：虚拟会话沿用 profile/画像返回链，目标对话的返回
     目标是列表，都不在这里改；载荷没有 learner（如全局教学会话列表里没有归属用户的
     旧数据）就保持无来源，返回键回退「教学会话」列表，绝不硬编人名。
     这里直接在 refresh 成功后补，不用 watch：避免组件卸载后残留 watcher 把旧实体写进下一实例。 */
  function reconstructFromLearner(kind: string, sid: string) {
    if (kind !== 'teaching') return
    const sp = subPage.value
    if (!sp || sp.id !== sid) return
    const l = (session.value as { learner?: { id?: unknown; name?: unknown } } | null)?.learner
    const id = String(l?.id || '')
    if (!id) return
    /* 已有不同来源（如从画像/学习状态进来）不动；同来源只补缺字段。 */
    if (sp.from && (sp.from.view !== 'user' || sp.from.id !== id)) return
    setSubPageFrom({
      view: 'user',
      id,
      label: String(l?.name || '') || `…${id.slice(-8)}`,
      /* 返回落回「教学会话」页签（学习者详情里点进来的原上下文） */
      tab: 'sessions'
    })
  }

  /** 日期模拟时钟（只读）：虚拟会话顶部显示"第 N 天"推进进度 */
  const simClock = ref<{
    enabled: boolean
    baseDate: string
    dayIndex: number
    maxSimulatedDays: number
    autoAdvance: boolean
    courseWeekdays: number[]
    lessonsPerDay: number
  } | null>(null)

  async function loadSimClock(id: string) {
    try {
      const res = await adminVirtualLearnersApi.getVirtualSessionSimulationClock(id)
      if (sessionId.value !== id) return
      simClock.value = res.data?.data ?? res.data ?? null
    } catch {
      if (sessionId.value === id) simClock.value = null
    }
  }

  const frictionBudget = ref<'none' | 'low' | 'normal' | 'high' | 'stress_test'>('normal')
  const frictionSaving = ref(false)
  // 会话级模型覆盖（#12）：空 = 用 api-config 默认路由；可选值来自 liveApiConfig.availableModels
  const simModel = ref('')
  const simModelSaving = ref(false)
  /* 实验/采样开关（2026-10-21）：与 frictionBudget/model 同属 simulationConfig，合并成一次保存 */
  const experimentArm = ref<'' | 'A' | 'B'>('')
  const extensionProbe = ref(false)
  const advisoryResponse = ref<'' | 'keep' | 'later' | 'preview'>('')
  const simFlagsSaving = ref(false)
  // 自动学习回合上限（前端可配，默认 40，不同课收束节奏不同；画像预算可设默认值）
  const learnAutoTurnCap = ref(40)

  async function refresh() {
    const id = sessionId.value
    if (!id) return
    try {
      if (isRealMode.value) {
        const res = await adminVirtualLearnersApi.getRealSessionConsole(id)
        if (sessionId.value !== id) return
        session.value = res.data?.data ?? res.data ?? {}
        sessionLoadFailed.value = false
        clockTick.value = Date.now()
        const kind = String((session.value as Record<string, unknown>)?.kind || '')
        realKind.value = kind === 'goal' ? 'goal' : 'teaching'
        /* 刷新/深链：用载荷 learner 反查来源（有显式 from 时不动） */
        reconstructFromLearner(kind, id)
        /* 面包屑对象名（2026-10-24）：深链进来此前只有裸会话 id，看不出是课堂还是目标对话。
           2026-10-31 外部评审复检：这个泛型名抢在 pathDetailTitle / PathJourneyPanel 之前占位后，
           真标题（路径详情名）被 `!sp.label` 挡住再也写不进来，学习路径页深链座舱的面包屑
           停留在「学习路径 / 目标对话」。改为：泛型名只在真标题写入后仍缺位时兜底——
           立即写入会压制后续回写（两个回写点都只认「空名或泛型名」），故真标题写入点
           （pathDetailTitle watch / writeBreadcrumbLabel）同步放行这两个泛型名。 */
        if (!subPage.value?.label) setSubPageLabel(kind === 'goal' ? '目标对话' : '真实课堂')
        timelineEntries.value = Array.isArray((session.value as Record<string, unknown>)?.timeline)
          ? (session.value as { timeline: TimelineEntry[] }).timeline
          : []
        pathStatus.value = null
        teachingDetail.value = null
        await loadLogs()
        return
      }
      const res = await adminVirtualLearnersApi.getVirtualSession(id)
      if (sessionId.value !== id) return
      session.value = res.data?.data ?? res.data ?? {}
      sessionLoadFailed.value = false
      clockTick.value = Date.now()
      const sr = (session.value?.stageResults || {}) as Record<string, unknown>
      const simCfg = (sr.simulationConfig || {}) as Record<string, unknown>
      const fb = String(simCfg.frictionBudget || '')
      if (['none', 'low', 'normal', 'high', 'stress_test'].includes(fb)) {
        frictionBudget.value = fb as typeof frictionBudget.value
      }
      // 实验/采样开关（2026-10-21）：与驱动脚本写的是同一组 simulationConfig 字段
      const arm = String(simCfg.experimentArm || '').toUpperCase()
      experimentArm.value = arm === 'A' || arm === 'B' ? arm : ''
      extensionProbe.value = simCfg.extensionProbe === true
      const adv = String(simCfg.advisoryResponse || '')
      advisoryResponse.value = ['keep', 'later', 'preview'].includes(adv) ? adv as typeof advisoryResponse.value : ''
      // 每课回合上限初始值：画像运行偏好（会话创建时写入 simulationConfig），驾驶舱可临时调
      const turnCap = Number(simCfg.turnCapPerLesson)
      if (Number.isFinite(turnCap) && turnCap >= 1 && turnCap <= 100) {
        learnAutoTurnCap.value = Math.round(turnCap)
      }
      const m = String(simCfg.model || '')
      simModel.value = m
      parseBlackbox()
      // getVirtualSession 响应已包含水合后的 logs；仅在缺失时回落单独日志端点。
      const embeddedLogs = Array.isArray(session.value?.logs)
        ? session.value.logs as Record<string, unknown>[]
        : null
      if (embeddedLogs) applyVirtualLogItems(embeddedLogs)
      await Promise.all([
        embeddedLogs ? Promise.resolve() : loadLogs(),
        loadSimClock(id),
        isBlackbox.value ? Promise.resolve() : loadPathStatus(),
        isBlackbox.value ? Promise.resolve() : loadTeachingDetail()
      ])
    } catch (e) {
      if (sessionId.value !== id) return
      // 首载失败由主区整块错误态接管；已有旧数据时只 toast，避免同一次失败两套呈现
      if (!session.value) sessionLoadFailed.value = true
      else toast.error(`加载失败：${errMsg(e)}`)
    }
  }

  /** 证据类型词表（后端 learner_evidence.evidenceType 原文 → 中文；2026-10-06 审核 #51）。
   *  未命中映射的回落原文（不猜词），原枚举始终可在该行「原文」JSON 里查。 */
  const EVIDENCE_TITLE_ZH: Record<string, string> = {
    'checkpoint:result': '检查点结果',
    'lesson:completed': '课时完成',
    'task:completed': '任务完成',
    'goal:understanding:updated': '目标理解更新',
    'review:completed': '复习完成',
    'review:warmup': '课内温故',
    'concept:merge:applied': '概念归并已执行',
    'learner:confusion:detected': '检测到困惑',
    /* 路径家族（2026-10-18）：此前缺这四条，日志主视觉位直接露 path:created 这种事件码。
       措辞按日志行（事件句）调，与后端人读 detail 配对读作「学习路径已创建 · 路径「X」」 */
    'path:created': '学习路径已创建',
    'path:generated': '路径生成完成',
    'path:adjusted': '路径已调整',
    'path:completed': '路径已完成',
    /* 其余生产真值（2026-10-18 按 learner_evidence 实际 evidenceType 计数补全）：
       不补这六条，日志主视觉位会继续露 session:outcome / checkpoint:attempt 这种事件码 */
    'session:outcome': '学习结果',
    'checkpoint:attempt': '检查点作答',
    'task:difficulty:adjustment': '难度调整',
    'session-knowledge-distilled': '知识点提炼',
    'dialogue-concepts-extracted': '对话概念抽取',
    'anchor:result': '锚点结果',
    'churn:risk': '流失风险'
  }

  /** 把虚拟会话日志条目写入日志面板（loadLogs 与轮询复用，避免同一份 logs 重复请求）。 */
  function applyVirtualLogItems(items: Record<string, unknown>[]) {
    rawLogs.value = items
    appendLogs(mapVirtualLogEntries(items.slice(-LOG_WINDOW)))
    logsFailed.value = false
  }

  async function loadLogs() {
    const id = sessionId.value
    if (!id) return
    try {
      if (isRealMode.value) {
        /* 2026-10-22 用户「日志和左侧会不会重复」：目标对话/课堂的逐条消息在左侧页签有全文，
           日志逐条再截断复读一遍没有增量信息。这里把「聊天消息」折叠成每阶段一条读数行，
           点按跳到对应页签；路径/证据与课堂里程碑类事件（总结已生成、课堂开始等）仍逐条列。
           判据用标题前缀而不是 kind：teaching 里既有聊天行也有「会话总结已生成」这种事件。 */
        const isChatMessage = (t: TimelineEntry) =>
          (t.kind === 'goal' || t.kind === 'teaching') && /^(学习者|教师|目标助手|平台目标|Goal)/.test(String(t.title || ''))
        const chatTabOf = (kind?: string): 'goal' | 'learning' => (kind === 'goal' ? 'goal' : 'learning')
        const collapsed = new Set<'goal' | 'learning'>()
        // 稳定 id：下标 id 在时间线窗口滑动后错位（appendLogs 按 id 去重，旧 id 抢占新内容 → 丢行/串行），
        // 改用 时间+类型+标题/详情前缀 组合，内容不变则 id 稳定
        const items: Array<Record<string, unknown>> = []
        for (const t of timelineEntries.value) {
          if (isChatMessage(t)) {
            const tab = chatTabOf(t.kind)
            if (collapsed.has(tab)) continue
            collapsed.add(tab)
            /* 不给条数：日志数的是时间线里的消息片段，左侧页签数的是会话消息（且课堂只显示选中课），
               两个数字同屏会互相打架——这里只留「去哪看全文」。 */
            items.push({
              id: `chat-group|${tab}|${t.time || ''}`,
              createdAt: t.time || '',
              timestamp: t.time || '',
              phase: t.kind,
              /* 「查看全文」与同行右侧的「原文」是两件事（跳页签 / 展开 JSON），
                 两个词在紧邻位置各说一半，读起来像同一个入口的两种叫法。
                 跳转项写明跳的是什么全文（2026-11-02 评审 R65）。 */
              message: '在页签查看对话全文',
              jumpTab: tab
            })
            continue
          }
          /* 证据条目标题是后端 evidenceType 原文（如 checkpoint:result）：先过中文词表再展示，
             原枚举留在「原文」JSON 里（R5：主视觉位不直出内部标识；2026-10-06 审核 #51）。
             detail（后端正文摘要）此前只塞进 details.text 而 summaryText 优先吃顶层 message，
             合成行只剩标题——这里显式拼回正文，日志行才可读。 */
          const title = EVIDENCE_TITLE_ZH[String(t.title || '')] || String(t.title || '')
          const detail = String(t.detail || '').trim()
          /* 证据事件整包 payload（2026-10-18）：主行只读人读 detail，payload 放进「原文」，
             排查时展开仍能看到真实字段；无 payload 就不挂空的 details */
          let payload: unknown = null
          if (typeof t.raw === 'string' && t.raw) {
            try { payload = JSON.parse(t.raw) } catch { payload = t.raw }
          }
          items.push({
            id: `${t.time || ''}|${t.kind || ''}|${String(t.title || '').slice(0, 60)}|${String(t.detail || '').slice(0, 40)}`,
            createdAt: t.time || '',
            timestamp: t.time || '',
            phase: t.kind,
            message: detail ? `${title} · ${detail}` : title,
            details: detail || payload ? { ...(detail ? { text: detail } : {}), ...(payload ? { payload } : {}) } : undefined
          })
        }
        /* 真实模式的日志由 timeline 整体推导，不是增量流：先清空再落位，
           否则折叠行的条数变化（11 → 12 条）会和新 id 一起被追加成两行。 */
        resetLogs()
        appendLogs(items.slice(-LOG_WINDOW).map((l: Record<string, unknown>) => {
          const view = parseLogEntry(l)
          // 虚拟会话日志字段是 timestamp（非 createdAt）；兼容两者
          const stamp = String(l.timestamp || l.createdAt || '')
          return {
            id: String(l.id ?? ''),
            at: stamp,
            time: formatLogTime(stamp),
            text: view.text || view.phase,
            // 折叠行没有可排查的载荷：别挂一个只有合成字段的「原文」
            view: { ...view, phase: timelineKindLabel(String(l.phase)), ...(l.jumpTab ? { rawJson: '' } : {}) },
            jumpTab: l.jumpTab as 'goal' | 'learning' | undefined
          }
        }))
        logsFailed.value = false
        return
      }
      const res = await adminVirtualLearnersApi.getVirtualSessionLogs(id)
      if (sessionId.value !== id) return
      const body = res.data?.data ?? res.data ?? []
      let items = Array.isArray(body) ? body : body.logs || body.items || []
      // 回退：会话对象自带的 logs 字段
      if (!items.length && Array.isArray(session.value?.logs)) {
        items = session.value.logs as Record<string, unknown>[]
      }
      applyVirtualLogItems(items)
    } catch {
      // 失败保留旧日志，标记降级并给出重试入口（不把「无日志」误读为空）
      if (sessionId.value !== id) return
      logsFailed.value = true
    }
  }

  async function loadPathStatus() {
    const id = sessionId.value
    if (!id || isBlackbox.value || isRealMode.value) {
      pathStatus.value = null
      return
    }
    try {
      const res = await adminVirtualLearnersApi.getVirtualSessionPathStatus(id)
      if (sessionId.value !== id) return
      pathStatus.value = asRecord(res.data?.data ?? res.data)
      pathStatusFailed.value = false
    } catch {
      // 失败保留旧快照，标记降级（避免把「获取失败」误读成「Goal 未收敛 / 尚无 Path」）
      if (sessionId.value !== id) return
      pathStatusFailed.value = true
    }
  }

  async function loadTeachingDetail(teachingSessionId = selectedTeachingSessionId.value, options: { silent?: boolean } = {}) {
    const id = sessionId.value
    if (!id || isBlackbox.value) {
      teachingDetail.value = null
      return
    }

    const currentTeachingSessionId = firstText(bindings.value.teachingSessionId)
    const target = teachingSessionId || currentTeachingSessionId
    if (!target) {
      teachingDetail.value = null
      return
    }

    // 轮询走静默刷新：不闪「正在读取」占位，避免页面高度变化导致滚动跳动。
    if (!options.silent) teachingDetailLoading.value = true
    try {
      if (isRealMode.value) {
        /* 真实单课数据走会话控制台端点（教学控制台本体就是它，天然按课堂会话服务），
           归一成 teachingDetail 形状（id / messages / wrapup）供同一套消费方渲染。
           旧判例「teaching-detail 端点仅服务虚拟会话，真实单课总结结构性不可达」（FN4）
           自真实控制台端点上线后已过时——真实课堂的就地切换与单课总结由此解锁（2026-10-12 走查）。
           缓存只喂归档课：当前课的转录还在长（轮询每拍静默刷新），缓存会把它冻住。 */
        const isCurrentLesson = target === firstText(bindings.value.teachingSessionId)
        const cached = isCurrentLesson ? undefined : realLessonCache.get(target)
        if (cached) {
          teachingDetail.value = cached
          teachingDetailFailed.value = false
          return
        }
        const res = await adminVirtualLearnersApi.getRealSessionConsole(target)
        if (sessionId.value !== id) return
        const payload = asRecord(res.data?.data ?? res.data)
        const teaching = asRecord(payload.teaching)
        const normalizedDetail: Record<string, unknown> = {
          id: firstText(payload.sessionId, teaching.teachingSessionId, target),
          messages: teaching.messages ?? asRecord(payload.conversations).learning,
          wrapup: teaching.wrapup ?? null,
          // 课堂类型（2026-10-21）：复习/延伸课与正课在座舱里此前只差上下文，类型必须显式可见
          mode: teaching.mode ?? null,
          advisory: teaching.advisory ?? payload.advisory ?? null,
          // 单课知识状态（2026-11-30）：左侧课表切到历史课时，底部「知识状态更新」必须跟着这节课，
          // 不能永远读当前进行中的第 N 课。会话控制台的 teaching.knowledgeState 已按单课投影。
          knowledgeState: Array.isArray(teaching.knowledgeState) ? teaching.knowledgeState : [],
          // 来源点名要写「哪一节课」：历史课用本课的 topic/status，不能借用当前课堂。
          topic: teaching.topic ?? null,
          status: teaching.status ?? null,
          checkpoints: Array.isArray(teaching.checkpoints) ? teaching.checkpoints : []
        }
        if (!isCurrentLesson) realLessonCache.set(target, normalizedDetail)
        teachingDetail.value = normalizedDetail
      } else {
        const res = await adminVirtualLearnersApi.getVirtualSessionTeachingDetail(id, teachingSessionId || undefined)
        if (sessionId.value !== id) return
        teachingDetail.value = asRecord(res.data?.data ?? res.data)
      }
      teachingDetailFailed.value = false
    } catch {
      // 失败保留旧记录，标记降级（避免把「获取失败」误读成「该课堂暂未记录」）
      if (sessionId.value !== id) return
      teachingDetailFailed.value = true
    } finally {
      if (!options.silent && sessionId.value === id) teachingDetailLoading.value = false
    }
  }

  function showCurrentTeaching() {
    selectedTeachingSessionId.value = ''
    void loadTeachingDetail()
  }

  function showArchivedTeaching(teachingSessionId: string) {
    selectedTeachingSessionId.value = teachingSessionId
    void loadTeachingDetail(teachingSessionId)
  }

  /* 会话、日志与 Path 就绪状态共用同一轮询（非终态 5s；终态即停止，act 期间跳过；
     setTimeout 链 + 并发守卫 + 指数退避，后端不可用时不会堆积请求） */
  const { start: startPolling, stop: stopPolling, isActive: pollingActive } = useSafePolling(
    async () => {
      if (isTerminal.value) {
        stopPolling()
        return
      }
      const id = sessionId.value
      if (!id) return
      if (isRealMode.value) {
        await loadLogs()
        try {
          const res = await adminVirtualLearnersApi.getRealSessionConsole(id)
          if (sessionId.value !== id) return
          session.value = res.data?.data ?? res.data ?? {}
          timelineEntries.value = Array.isArray((session.value as Record<string, unknown>)?.timeline)
            ? (session.value as { timeline: TimelineEntry[] }).timeline
            : []
        } catch { /* 静默忽略 */ }
        return
      }
      try {
        const res = await adminVirtualLearnersApi.getVirtualSession(id)
        if (sessionId.value !== id) return
        session.value = res.data?.data ?? res.data ?? {}
        parseBlackbox()
        // 会话详情已携带 logs：轮询复用同一响应，不再额外请求 /logs。
        const embeddedLogs = Array.isArray(session.value?.logs)
          ? session.value.logs as Record<string, unknown>[]
          : null
        if (embeddedLogs) applyVirtualLogItems(embeddedLogs)
        else await loadLogs()
        if (isBlackbox.value) {
          pathStatus.value = null
          teachingDetail.value = null
        } else {
          void loadPathStatus()
          void loadTeachingDetail(selectedTeachingSessionId.value, { silent: true })
        }
      } catch { /* 静默忽略 */ }
    },
    {
      interval: 5000,
      maxBackoff: 30000,
      circuitBreakerThreshold: 8,
      skipWhenHidden: true,
      // 首拍不立即执行:三个 startPolling 调用点(watch/resumeLearning/restartLearning)
      // 前后都已有 refresh() 立即拉数据,轮询立即再拍 = 首帧秒内双打 ~9 请求
      immediate: false,
    }
  )

  /* 实验/采样开关一次保存（2026-10-21）：臂标签只做对照、探针每会话一次、处置只留痕，都不改默认行为 */
  async function saveSimFlags() {
    if (!sessionId.value || isBlackbox.value || busy.value || simFlagsSaving.value) return
    simFlagsSaving.value = true
    const previous = {
      arm: experimentArm.value,
      probe: extensionProbe.value,
      advisory: advisoryResponse.value,
    }
    try {
      await adminVirtualLearnersApi.updateSessionSimulationConfig(sessionId.value, {
        experimentArm: experimentArm.value || null,
        extensionProbe: extensionProbe.value,
        advisoryResponse: advisoryResponse.value || null,
      })
      toast.success(`实验设置已保存：臂 ${experimentArm.value || '默认'} · 延伸探针 ${extensionProbe.value ? '开' : '关'} · 建议处置 ${advisoryResponse.value || '不记录'}`)
    } catch (e) {
      experimentArm.value = previous.arm
      extensionProbe.value = previous.probe
      advisoryResponse.value = previous.advisory
      toast.error(`更新失败：${errMsg(e)}`)
    } finally {
      simFlagsSaving.value = false
    }
  }

  return {
    pathStatus, pathStatusFailed, teachingDetail, teachingDetailFailed, teachingDetailLoading,
    selectedTeachingSessionId, lessonWrapup, scoreText,
    simClock, loadSimClock,
    frictionBudget, frictionSaving, simModel, simModelSaving,
    experimentArm, extensionProbe, advisoryResponse, simFlagsSaving, learnAutoTurnCap,
    refresh, loadLogs, loadPathStatus, loadTeachingDetail,
    showCurrentTeaching, showArchivedTeaching, saveSimFlags,
    startPolling, stopPolling, pollingActive,
    reconstructFromLearner
  }
}

export type WorkspaceLoad = ReturnType<typeof useWorkspaceLoad>
