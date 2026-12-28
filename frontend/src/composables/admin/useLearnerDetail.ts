/**
 * 学习者详情核心 composable（来源：views/admin/LearnerDetail.vue 的 <script setup>，2026-12 拆分）。
 *
 * 职责：
 *  - 详情 / 证据 / 预测校准 / 记忆痕迹 / 压力曲线的取数与序号守卫；
 *  - 页签状态 + ?tab= URL 双向同步；
 *  - 页级「路径范围」作用域（路径清单、全部路径档、当前路径回填）；
 *  - 教学会话 / 目标对话的窗口取数（供 useLearnerSessions 派生视图）；
 *  - 知识图谱按需加载、快照徽章 / 账号事实行 / 重算档案 / 只读预览抽屉。
 *
 * 约束：
 *  - 详情 id 只从 subPage.value?.id 读取（由 useSubPageRouteSync 从 route.params.id 派生），
 *    不引入 route.query.id 双源；
 *  - 所有加载带 last-wins 序号守卫；换人时 resetDerivedState 清派生状态；
 *  - 状态单实例：页签 / 筛选 / 加载态 / 作用域都只在本次调用内创建一份。
 */
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { subPage, setSubPageLabel, openSubPage } from '@/views/admin/store'
import {
  liveLearners, liveUsers, liveVirtuals, liveRefreshSeq,
  liveGetLearnerDetail, liveGetLearnerEvidence, liveGetLearnerPredictions,
  liveRecomputeLearner, liveGetMemoryTraces,
  timeAgo, errMsg,
  type LearnerEvidenceRaw, type LoadCurvePoint, type PredictionCalibration,
  type MemoryTraceRow, type CalibrationDetailItem,
} from '@/views/admin/live'
import { evidenceDotTone, evidenceLowConfidence, evidenceSignalZh, evidenceDetailText } from '@/views/admin/evidence'
import { isDegradedWrapup } from '@/views/admin/cockpitWrapup'
import { loadCaliber, panelScopeNote, statusText as pathStatusText, statusBadge as pathStatusBadge } from '@/views/admin/opsShared'
import {
  adminLearningContentApi, adminMemoryReviewApi, adminTeachingSessionsApi,
  adminGoalConversationsApi, adminOpsApi, getUserIncludingDeleted,
} from '@/api/adminApi'
import type { SessionProgress, OpsAdvisoryLike } from '@/views/admin/statusText'
import { askConfirm } from '@/views/admin/useConfirm'
import { toast } from '@/utils/toast'
import { copyText } from '@/utils/clipboard'
import { useIsDark } from '@/composables/useIsDark'
import type { EmergentCandidate } from '@/components/mk/EmergentCandidatesPanel.vue'
import {
  ALL_PATHS_SCOPE, LD_GOAL_PREVIEW, LD_SESSION_WINDOW, PATH_CARD_ROW_LIMIT,
  absTime, formatDuration, goalSummaryOf, milestoneStageText, normalizeLdTab, shortId,
  type Detail, type EvidenceItem, type LdGoalRow, type LdPathCard, type LdPathOption,
  type LdSessionRow, type LdTab,
} from './learnerDetailShared'

export function useLearnerDetail() {
  const isDark = useIsDark()

  const liveDetail = ref<Detail | null>(null)
  const rawDetail = ref<Record<string, unknown> | null>(null)
  const liveEvidence = ref<EvidenceItem[]>([])
  /** 证据域读取失败：不能静默替换成空数组，让「读不到」与「确实没有」同版面 */
  const evidenceFailed = ref(false)
  /** 校准/复习明细（2026-10-21）：检查点判分前预测、逐概念复习 rating、难度调整——**
   *  此前只在 learner_evidence.payload，证据页只有一行泛化标题。 */
  const calibrationDetails = ref<CalibrationDetailItem[]>([])
  /* 校准记录改表（2026-12-06）：按发生时间归档后行序会随筛选变，展开态不能再用数组下标，
     用「类型 + 时刻 + 任务」做稳定键；同时给一档类型筛选（全部 / 检查点 / 复习 / 难度）。 */
  const expandedCalibKeys = ref(new Set<string>())
  const calibTypeFilter = ref<'all' | 'checkpoint' | 'review' | 'difficulty'>('all')
  /** 证据时间线卡的分段视图：默认事件时间线，切换查看校准记录（2026-11-09 压缩） */
  const timelineView = ref<'events' | 'calibration'>('events')
  /** 时间线概念筛选：点概念行的「N 条」或卡头下拉都能改它。 */
  const evidenceConcept = ref('')
  const memoryTraces = ref<MemoryTraceRow[]>([])
  /** 学习压力记录曲线：learning_metrics 历史（LSS/KTL/LF/LSB），来自 evidence 接口 loadCurve */
  const loadCurveRaw = ref<LoadCurvePoint[]>([])
  /** 预测校准（实证命中率 + 最近预测），异步加载失败为 null */
  const predictionCalib = ref<PredictionCalibration | null>(null)
  /** 预测校准的加载序号：loadDetail 与手动重试共用，迟响应不写穿新数据 */
  const predictionCalibSeq = ref(0)
  /** 建议归因可靠性（2026-10-21）：insight-calibration 的命中率，n<5 时 hitRate=null */
  const insightReliability = ref<{ n: number; hits: number; misses: number; hitRate: number | null } | null>(null)
  const recomputing = ref(false)

  /** 详情加载：成功全量数据；失败但有列表兜底 → 显示兜底；失败且无兜底 → 明确错误态 */
  const detailError = ref(false)
  /** soft 重读（同一学习者切路径作用域）失败：保留旧画像，但页面必须常驻标旧 */
  const softReloadFailed = ref(false)
  /** 稀疏详情：虚拟学习者常见（没有路径/概念/课堂），此时 hero 不展示由默认值派生的读数。 */
  const sparseAccount = ref(false)

  /* ── 知识图谱（概念图画布）：进入 tab 才加载，避免给总览页拖一个额外请求 ── */
  const graphNodes = ref<import('@/components/mk/MkGraph.vue').MkGraphNode[]>([])
  const graphEdges = ref<import('@/components/mk/MkGraph.vue').MkGraphEdge[]>([])
  const graphMeta = ref<{ nodeCount: number; edgeCount: number; totalConcepts: number; truncated: boolean; paths: Array<{ id: string; title: string | null }> } | null>(null)
  const graphLoading = ref(false)
  const graphError = ref('')
  const graphEmergentCandidates = ref<EmergentCandidate[]>([])
  /** 当前学习路径 ID（currentPath.learningPathId / 列表兜底 base.pathId）：路径详情下钻用。
   *  注意它**随作用域走**（选哪条就是哪条）——「查看路径结构」要打开当前在读的那条。 */
  const currentPathId = ref<string | null>(null)
  /** 该学习者**自己的**当前路径（status=active 且 updatedAt 最新），不随上方的筛选变。
   *  用途：路径下拉的「· 最近活跃」标记、作用域读数里「所选是不是当前路径」的判据。 */
  const learnerCurrentPathId = ref<string>('')
  const pathInfo = ref<{ id: string | null; title: string; stage: string; task: string; done: number; total: number; pct: number } | null>(null)

  /* ---------- 路径作用域（页级开关：单路径 / 全部路径）---------- */
  const scopePathId = ref<string>('')
  /** 2026-11-30：显式「全部路径」档。'' 本身仍是「还没落定/跨路径」，不能拿来当用户选择。 */
  const scopeAllPaths = ref(false)
  /** 「换学习者时复位作用域」的抑制旗标：那种赋值不是读者在切作用域，不该触发一次重读 */
  let applyingScopeDefault = false
  const pathOptions = ref<LdPathOption[]>([])
  const pathOptionsLoading = ref(false)
  /** 路径清单取数失败：不复用「暂无」占位（2026-11-22 审计 P2）。 */
  const pathOptionsError = ref(false)

  /** 学习者画像 kv 卡：用户详情补充的层级/路径数/注册时间（后端 findUserDetailForAdmin） */
  const userRecord = ref<{ currentLevel: string; xp: number; pathCount: number; createdAt: string } | null>(null)

  /* 复制身份信息（2026-11-11 第二轮）：两项各一枚按钮，不逐行铺；反馈只在按钮文案上停留 1.8s。 */
  const copyFeedback = ref<{ key: string; ok: boolean } | null>(null)
  let copyTimer: ReturnType<typeof setTimeout> | undefined

  /* 课堂只读预览（2026-11-11 学习者详情评审 P1）：教学会话行点击先在右侧抽屉里看 */
  const sessionPreviewId = ref('')

  /* ===== 最近会话（概览左栏 + 教学会话 pane） ===== */
  const ldSessionRows = ref<LdSessionRow[]>([])
  const ldSessView = ref<'active' | 'discarded' | 'all'>('active')
  const ldStageFilter = ref<string>('all')
  const ldSessLoading = ref(false)
  const ldSessError = ref(false)
  /** 最近课堂/目标对话的重试参数：失败后卡头「重试」复用同一次 id + 口径 */
  const ldRecentArgs = ref<{ id: string; includeTest: boolean } | null>(null)

  /* ===== 最近目标对话（2026-10-19 用户拍板：对象轴与「最近会话」并列） ===== */
  const ldGoalRows = ref<LdGoalRow[]>([])
  const ldGoalLoading = ref(false)
  const ldGoalError = ref(false)

  /** 概览「学习路径」卡片组默认一行；路径更多时其余按需展开（2026-12-02 26 条压测）。 */
  const pathCardsExpanded = ref(false)

  /** 压力曲线档位（7/42/90） */
  const loadRange = ref<7 | 42 | 90>(7)

  /** 页签（原型 renderLearnerDetail 2159-2163）：名称对齐原型；学习路径/教学会话/记忆与复习/操作记录
   *  为后拆/裁并产物（2026-10-11/12）。共享 learner-profile.ts `LearnerTab` 仍 4 项（未改动），
   *  normalizeLdTab 先识别本地项，再回落共享 normalizeLearnerTab 处理旧 6-tab 深链重定向。 */
  const tab = ref<LdTab>('overview')
  const tabs = [
    { id: 'overview' as const, label: '概览' },
    { id: 'profile' as const, label: '画像' },
    { id: 'evidence' as const, label: '证据' },
    { id: 'graph' as const, label: '图谱' },
    { id: 'sessions' as const, label: '教学会话' },
    { id: 'memory' as const, label: '记忆与调度' },
  ]
  const loading = computed(() => !liveDetail.value && !detailError.value)
  const d = computed<Detail | null>(() => {
    if (detailError.value) return null
    return liveDetail.value || null
  })
  const knowledgeMemory = computed(() => (rawDetail.value?.knowledgeMemory || null) as Record<string, unknown> | null)
  /** 跟随 admin 主题（暗色用同族配色，见 MkGraph 的 colorOf）。 */
  const graphTheme = computed<'light' | 'dark'>(() => (isDark.value ? 'dark' : 'light'))
  /** 请求超时保护：详情接口挂起时不再无限「加载中…」，超时后走兜底/错误态 */
  function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('详情请求超时')), ms)
      p.then(
        (v) => { clearTimeout(timer); resolve(v) },
        (e) => { clearTimeout(timer); reject(e) },
      )
    })
  }
  /** 详情加载序号：id 快速切换时旧请求后到会覆盖新数据——last-wins 守卫（忙时新加载不被丢弃，直接重跑） */
  let detailLoadSeq = 0
  /** 上次成功发起加载的学习者 id：区分「换人」与「同人重算」 */
  let lastLoadedId: string | null = null
  /** 换学习者时清空派生 state：graphNodes/predictionCalib/memoryTraces/loadCurveRaw 等是
      异步独立加载的模块级 ref，不重置会把上一个人的图谱/校准/压力曲线渲染到新详情页上 */
  function resetDerivedState(id: string) {
    liveDetail.value = null
    rawDetail.value = null
    liveEvidence.value = []
    calibrationDetails.value = []
    expandedCalibKeys.value = new Set()
    calibTypeFilter.value = 'all'
    /* 换人时证据时间线回到默认「事件时间线」：此前该 ref 不重置，从有校准记录的账号切到
       只验证过事件（校准 0 条）的账号，会停在空 Tab 显示「暂无校准记录」，与「事件时间线 2」打架。 */
    timelineView.value = 'events'
    pathCardsExpanded.value = false
    memoryTraces.value = []
    loadCurveRaw.value = []
    predictionCalib.value = null
    insightReliability.value = null
    ldSessionRows.value = []
    ldGoalRows.value = []
    /* 换人时在途请求的 finally 会被 stale 守卫跳过，若这里不复位会永久停在「加载中」 */
    ldSessLoading.value = false
    ldSessError.value = false
    ldGoalLoading.value = false
    ldGoalError.value = false
    currentPathId.value = null
    pathInfo.value = null
    userRecord.value = null
    // 图谱仅在进入 graph tab 时按需加载（无 watch 兜底重拉）：
    // 只在真正换人时清空；同人重算/刷新若也清空会留下一张再不加载的空图
    if (id !== lastLoadedId) {
      graphNodes.value = []
      graphEdges.value = []
      graphMeta.value = null
      graphEmergentCandidates.value = []
    }
  }
  /* ---------- 路径清单（选择器 + 概览「学习路径」卡片组共用） ---------- */
  function retryPathOptions() {
    const id = subPage.value?.id || ''
    if (id) void loadPathOptions(String(id))
  }
  async function loadPathOptions(userId: string) {
    pathOptionsLoading.value = true
    pathOptionsError.value = false
    try {
      const res = await adminLearningContentApi.listPaths({ userId, limit: 100, includeTest: true })
      const rows = res?.data?.data?.paths || []
      pathOptions.value = rows.map((p) => ({
        id: String(p.id),
        title: String(p.title || p.id),
        status: String(p.status || ''),
        updatedAt: String(p.updatedAt || ''),
        totalMilestones: Number(p.totalMilestones || 0),
        completedMilestones: Number(p.completedMilestones || 0),
        totalTasks: Number(p.totalTasks || 0),
        completedTasks: Number(p.completedTasks || 0),
        lastActivityAt: String(p.lastActivityAt || ''),
      }))
    } catch {
      pathOptions.value = []
      pathOptionsError.value = true
    } finally {
      pathOptionsLoading.value = false
    }
  }
  /** 支持「全部路径」档的页签：这三个页签的取数端点本就接受 pathId=null 的跨路径口径。
   *  概览/画像仍按单条路径读（概览切回来会复位到学习者当前路径）。 */
  const SCOPE_ALL_TABS: LdTab[] = ['evidence', 'graph', 'sessions', 'memory']
  const scopeAllApplies = computed(() => SCOPE_ALL_TABS.includes(tab.value))
  const scopeSelectOptions = computed(() => [
    ...(scopeAllApplies.value ? [{ value: ALL_PATHS_SCOPE, label: '全部路径汇总' }] : []),
    ...pathOptions.value.map((p) => ({
      value: p.id,
      label: `${p.title}（${pathStatusText(p.status)}）${p.id === learnerCurrentPathId.value ? ' · 最近活跃' : ''}`,
    })),
  ])
  const scopeSelectValue = computed(() => (scopeAllPaths.value ? ALL_PATHS_SCOPE : scopePathId.value))
  function onScopeSelect(v: string) {
    if (v === ALL_PATHS_SCOPE) {
      setPathScopeQuery(true)
      if (scopeAllPaths.value) return
      scopeAllPaths.value = true
      /* 从具体路径切到全部：scopePathId 变空会触发下面的 watch 重读；
         若它本来就是空（还没落定），手动补一次，避免点了没反应。 */
      if (scopePathId.value) scopePathId.value = ''
      else void reloadScope()
    } else {
      scopeAllPaths.value = false
      setPathScopeQuery(false)
      if (v === scopePathId.value) return
      scopePathId.value = v
    }
  }
  /** 点卡片即切页级路径范围：走既有 watch(scopePathId) 重读，不另造数据流 */
  function selectScopePath(id: string) {
    if (!id) return
    scopeAllPaths.value = false
    setPathScopeQuery(false)
    if (id !== scopePathId.value) scopePathId.value = id
  }
  /** 概览「学习路径」卡片组（2026-11-11 P1）：一张卡一条路径，读数全部取自 listPaths，
   *  不为卡片补发详情请求。pct 优先按子任务口径（与「当前进度」主卡同源），缺任务数时回退里程碑。 */
  const pathCardRows = computed<LdPathCard[]>(() =>
    pathOptions.value.map((p) => {
      const pct = p.totalTasks > 0
        ? Math.round((p.completedTasks / p.totalTasks) * 100)
        : p.totalMilestones > 0
          ? Math.round((p.completedMilestones / p.totalMilestones) * 100)
          : 0
      const activityRaw = p.lastActivityAt || p.updatedAt
      const statusLabel = p.status
        ? pathStatusText(p.status)
        : pct >= 100 ? '已完成' : pct > 0 ? '进行中' : '未开始'
      return {
        ...p,
        pct,
        isCurrent: p.id === learnerCurrentPathId.value
          || (!learnerCurrentPathId.value && p.id === currentPathId.value),
        isSelected: p.id === scopePathId.value,
        statusLabel,
        statusTone: p.status
          ? pathStatusBadge(p.status).replace('mk-badge--', '')
          : pct >= 100 ? 'ok' : pct > 0 ? 'info' : 'muted',
        activityText: activityRaw ? timeAgo(activityRaw) : '—',
        activityTitle: activityRaw ? absTime(activityRaw) : '',
        milestoneText: p.totalMilestones > 0 ? `${p.completedMilestones}/${p.totalMilestones}` : '—',
        taskText: p.totalTasks > 0 ? `${p.completedTasks}/${p.totalTasks}` : '—',
      }
    }),
  )
  const visiblePathCards = computed(() =>
    pathCardsExpanded.value ? pathCardRows.value : pathCardRows.value.slice(0, PATH_CARD_ROW_LIMIT),
  )
  const scopeNote = computed(() => {
    const title = pathOptions.value.find((p) => p.id === scopePathId.value)?.title || ''
    if (!scopePathId.value) return panelScopeNote('all-paths')
    return scopePathId.value === learnerCurrentPathId.value
      ? panelScopeNote('current-path', { pathTitle: title || pathInfo.value?.title || '' })
      : panelScopeNote('path', { pathTitle: title })
  })
  const allPathsScope = computed(() => panelScopeNote('all-paths'))
  /* ---------- 账号事实行（2026-12-05 六页签去重：原概览右栏账号信息卡搬进 hero） ---------- */
  const accountBase = computed(() => liveUsers.value.find((u) => u.id === subPage.value?.id))
  const accountFields = computed<Array<{ label: string; value: string; title?: string; copy?: string }>>(() => {
    const b = accountBase.value
    const id = subPage.value?.id || ''
    const joinedRaw = String(userRecord.value?.createdAt || b?.createdAt || '')
    const joined = joinedRaw ? timeAgo(joinedRaw) : ''
    const joinedAbs = joinedRaw ? absTime(joinedRaw) : ''
    const lastLoginAbs = b?.lastLoginAt ? absTime(String(b.lastLoginAt)) : ''
    /* 「最近活跃」取代「最后登录」（2026-12-05 走查）：免密续期不重走登录接口，
       最后登录会比同屏的「最近课堂 / 路径创建」旧好几天，读起来自相矛盾。
       活跃时间取三处里最近的一次：登录、最近一节课堂、最近路径活动。 */
    const activeCandidates = [
      b?.lastLoginAt ? { at: String(b.lastLoginAt), src: '登录' } : null,
      ...ldSessionRows.value.map((r) => (r.startTs ? { at: new Date(r.startTs).toISOString(), src: '课堂' } : null)),
      ...pathOptions.value
        .filter((p) => p.lastActivityAt)
        .map((p) => ({ at: p.lastActivityAt, src: '路径活动' })),
    ].filter((x): x is { at: string; src: string } => !!x && Number.isFinite(new Date(x.at).getTime()))
    const lastActive = activeCandidates.sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime())[0]
    const acctType = b?.isVirtualLearner ? '虚拟学习者' : b?.isTestAccount ? '测试账号' : '正式账号'
    const email = liveDetail.value?.email || b?.email || ''
    return [
      { label: '邮箱', value: email || '—', copy: email || undefined },
      { label: '角色', value: b?.isAdmin ? '管理员' : '用户' },
      { label: '账号类型', value: acctType },
      { label: '加入时间', value: joined || '—', title: joinedAbs || undefined },
      {
        label: '最近活跃',
        value: lastActive ? timeAgo(lastActive.at) : '—',
        title: lastActive
          ? `${absTime(lastActive.at)}（最近${lastActive.src}）${lastLoginAbs ? `\n最后登录：${lastLoginAbs}` : ''}`
          : (lastLoginAbs ? `最后登录：${lastLoginAbs}` : undefined),
      },
      { label: '用户 ID', value: shortId(id), title: id || undefined, copy: id || undefined },
    ]
  })
  async function copyAccountField(key: string, text?: string) {
    if (!text) return
    const ok = await copyText(text)
    copyFeedback.value = { key, ok }
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => { copyFeedback.value = null }, 1800)
  }
  function copyBtnText(key: string): string {
    const f = copyFeedback.value
    if (!f || f.key !== key) return '复制'
    return f.ok ? '已复制' : '复制失败'
  }
  /* ---------- 快照徽章 ---------- */
  /** 低置信不渲染成风险色：中性→琥珀「证据不足」提示（与 LearnerCenter 同阈值，见 evidence.ts） */
  /* 快照徽章单源（走查 F1-4）：详情响应自带的 freshness 优先（authoritative），
     缺失时退回列表行——列表晚到（深链竞态）时本 computed 随 liveLearners 响应自动重算，
     不再卡死在加载瞬间渲染的「— · 从未」。 */
  const snapshotFresh = computed(() => {
    const raw = rawDetail.value
    const model = (raw?.model ?? null) as Record<string, unknown> | null
    const fr = (raw?.freshness ?? model?.freshness ?? null) as { generatedAt?: unknown; confidence?: unknown } | null
    if (fr && (fr.generatedAt || fr.confidence != null)) {
      const conf = fr.confidence == null ? null : Number(fr.confidence)
      return {
        version: conf == null ? '置信未知' : `置信 ${(conf * 100).toFixed(0)}%${evidenceLowConfidence(conf) ? ' · 证据不足' : ''}`,
        generatedAt: fr.generatedAt ? timeAgo(String(fr.generatedAt)) : '从未',
      }
    }
    const id = subPage.value?.id || ''
    const base = id ? liveLearners.value.find((l) => l.userId === id) : undefined
    if (base) {
      return {
        version: base.confidence == null ? '置信未知' : `置信 ${(base.confidence * 100).toFixed(0)}%${evidenceLowConfidence(base.confidence) ? ' · 证据不足' : ''}`,
        generatedAt: timeAgo(base.generatedAt),
      }
    }
    return null
  })
  const snapshotLabel = computed(() => {
    const f = snapshotFresh.value
    return f ? `${f.version} · ${f.generatedAt}` : `${d.value?.snapshot.version ?? '—'} · ${d.value?.snapshot.generatedAt ?? '从未'}`
  })
  /** 快照生成时刻（原始 ISO，与 snapshotFresh 同源）：供四读数出处标注（loadCaliber）用 */
  const snapshotGeneratedAtIso = computed<string | null>(() => {
    const raw = rawDetail.value
    const model = (raw?.model ?? null) as Record<string, unknown> | null
    const fr = (raw?.freshness ?? model?.freshness ?? null) as { generatedAt?: unknown } | null
    if (fr?.generatedAt) return String(fr.generatedAt)
    const id = subPage.value?.id || ''
    const base = id ? liveLearners.value.find((l) => l.userId === id) : undefined
    return base?.generatedAt ?? null
  })
  /** 四读数出处（全部路径汇总快照）：与「虚拟学习者档案」页的单次会话快照不同源，数值本就不相等 */
  const loadCaliberNote = computed(() => loadCaliber('aggregate', snapshotGeneratedAtIso.value))
  const loadCaliberTitle = computed(() => {
    const abs = absTime(snapshotGeneratedAtIso.value)
    return abs ? `${loadCaliberNote.value.title}\n（取样绝对时刻：${abs}）` : loadCaliberNote.value.title
  })
  const snapshotBadge = computed(() =>
    snapshotLabel.value.includes('证据不足') ? 'mk-badge--warn' : 'mk-badge--muted',
  )
  const snapshotHint = computed(() => {
    const abs = absTime(snapshotGeneratedAtIso.value)
    const base = snapshotLabel.value.includes('证据不足')
      ? '该档案置信度低于 50%，证据不足，建议重算'
      : '档案置信度'
    return abs ? `${base}\n生成于 ${abs}` : base
  })
  /** 虚拟账号互跳：同一实体两个 ID（users.id ↔ virtual_learner_profiles.id）。 */
  const linkedVirtualProfile = computed(() => {
    const uid = subPage.value?.id
    if (!uid) return null
    return liveVirtuals.value.find((v) => String(v.raw?.userId || '') === uid) || null
  })
  /* ---------- 图谱 ---------- */
  /** 图谱加载序号：深链落图谱页签时，作用域回填会触发按当前路径重拉——首次按缺省（跨全部路径）
      发出的那次若晚到，会把正确结果覆盖回去。last-wins 守卫（2026-11-04）。 */
  let graphLoadSeq = 0
  async function loadConceptGraph(userId: string, pathId: string | null = scopePathId.value || null) {
    if (!userId) return
    const seq = ++graphLoadSeq
    graphLoading.value = true
    graphError.value = ''
    graphEmergentCandidates.value = []
    try {
      const res = await adminMemoryReviewApi.conceptGraph(userId, pathId ? { pathId } : undefined)
      if (seq !== graphLoadSeq) return
      const data = res?.data?.data ?? res?.data ?? {}
      graphNodes.value = Array.isArray(data.nodes) ? data.nodes : []
      graphEdges.value = Array.isArray(data.edges) ? data.edges : []
      graphMeta.value = data.meta ?? null
      graphEmergentCandidates.value = Array.isArray(data.emergentCandidates) ? data.emergentCandidates : []
    } catch (error) {
      if (seq !== graphLoadSeq) return
      graphError.value = `概念图加载失败：${errMsg(error)}`
      graphNodes.value = []
      graphEdges.value = []
      graphMeta.value = null
      graphEmergentCandidates.value = []
    } finally {
      if (seq === graphLoadSeq) graphLoading.value = false
    }
  }
  const SCOPE_TABS: LdTab[] = ['overview', 'evidence', 'graph', 'sessions', 'memory']
  const scopeAppliesToTab = computed(() => SCOPE_TABS.includes(tab.value))
  // 进入图 tab 时按需加载（同一学习者只加载一次；切走不清空，回来即见）
  watch([tab, () => subPage.value?.id], ([t, id]) => {
    if (t === 'graph' && id && !graphNodes.value.length && !graphEmergentCandidates.value.length && !graphLoading.value) void loadConceptGraph(String(id))
  })
  /* ---------- tab 路由化：?tab= 深链/刷新保持 ---------- */
  const tabRoute = useRoute()
  const tabRouter = useRouter()
  /** 路径作用域 URL 持久化：全部路径写 pathScope=all；切回单路径移除该提示。
   *  这样刷新/从概览折返/分享后仍按同一口径读，不会掉回单路径。 */
  function setPathScopeQuery(all: boolean) {
    const cur = tabRoute.query.pathScope
    if (all ? cur === 'all' : cur === undefined) return
    const nextQuery = { ...tabRoute.query }
    if (all) nextQuery.pathScope = 'all'
    else delete nextQuery.pathScope
    void tabRouter.replace({ query: nextQuery })
  }
  // URL → tab（深链/刷新/前进后退）
  watch(
    () => tabRoute.query.tab,
    (t) => {
      if (typeof t === 'string' && t && t !== tab.value) tab.value = normalizeLdTab(t)
    },
    { immediate: true },
  )
  // tab → URL：用户点页签走 push（浏览器后退可回上一个页签）；程序化变更（深链落位/兜底回落）
  // 仍走 replace，避免加载阶段凭空多出历史条目。
  let tabPushOnNextChange = false
  watch(tab, (t) => {
    /* 2026-11-30：「全部路径」只对证据/图谱/教学会话生效。回到概览时复位到学习者
       最近活跃路径——概览左栏是单条路径的「分」视图，不接受跨路径并集。 */
    if (t === 'overview' && scopeAllPaths.value) {
      scopeAllPaths.value = false
      scopePathId.value = learnerCurrentPathId.value || currentPathId.value || ''
    } else if (SCOPE_ALL_TABS.includes(t) && tabRoute.query.pathScope === 'all' && !scopeAllPaths.value) {
      /* 2026-12-21：从概览折返（或带 pathScope=all 深链进入）受控页签时按 URL 恢复全部路径。
         概览的复位只属于概览自己；此前 URL 仍留着 pathScope=all 却把后续页签掉回单路径。 */
      scopeAllPaths.value = true
      if (scopePathId.value) scopePathId.value = ''
      else void reloadScope()
    }
    const usePush = tabPushOnNextChange
    tabPushOnNextChange = false
    const cur = tabRoute.query.tab
    const target = t === 'overview' ? undefined : t
    if (cur === target) return
    /* 2026-11-09 走查实测：从列表带 ?tab=evidence 进来、点「概览」后地址栏仍留着 tab=evidence。
       回默认页签必须显式 delete。 */
    const nextQuery = { ...tabRoute.query }
    if (target) nextQuery.tab = target
    else delete nextQuery.tab
    const nav = usePush ? tabRouter.push : tabRouter.replace
    void nav({ query: nextQuery })
  })
  /** 深链兼容：旧 6-tab 名重定向到新 tab（本地页签优先，撤除项走别名回落） */
  function switchTab(id: string) {
    const next = normalizeLdTab(id)
    if (next === tab.value) return
    tabPushOnNextChange = true
    tab.value = next
  }
  /* ---------- 详情加载 ---------- */
  function retryEvidence() {
    const a = ldRecentArgs.value
    if (a) void loadDetail(a.id, { soft: true })
  }
  function retrySoftReload() {
    const id = ldRecentArgs.value?.id || subPage.value?.id
    if (id) { void loadDetail(id, { soft: true }); void loadPathOptions(String(id)) }
  }
  function retryLdSessions() {
    const a = ldRecentArgs.value
    if (a) void loadLdSessions(a.id, a.includeTest)
  }
  function retryLdGoals() {
    const a = ldRecentArgs.value
    if (a) void loadLdGoals(a.id, a.includeTest)
  }
  /** 作用域重读（watch(scopePathId) 与「全部路径首次落定」共用；不闪整页骨架） */
  async function reloadScope() {
    const id = subPage.value?.id
    if (!id) return
    graphNodes.value = []
    graphEdges.value = []
    graphMeta.value = null
    graphError.value = ''
    await loadDetail(id, { soft: true })
    if (tab.value === 'graph') void loadConceptGraph(String(id), scopePathId.value || null)
  }
  async function loadLdSessions(id: string, includeTest: boolean) {
    const seq = detailLoadSeq
    ldSessLoading.value = true
    ldSessError.value = false
    const stale = () => seq !== detailLoadSeq || subPage.value?.id !== id
    try {
      // limit 20：教学会话 pane 需要更完整列表（原概览卡只展示 5 条，由 recentSessionRows 截取）
      // pathId：随页级路径作用域走（空 = 跨全部路径）；teaching_sessions.learningPathId 单列直连
      // includeTest：与详情同源（深链不带 includeTest 时，虚拟账号由账号身份兜底）
      const res = await adminTeachingSessionsApi.list({
        userId: id,
        limit: LD_SESSION_WINDOW,
        includeTest,
        ...(scopePathId.value ? { pathId: scopePathId.value } : {}),
      })
      // 竞态守卫与 loadDetail 同款：换人/重载后丢弃旧响应
      if (stale()) return
      const body = res.data?.data ?? res.data ?? {}
      const rows: LdSessionRow[] = ((body.items as Record<string, unknown>[]) || []).map((s): LdSessionRow => {
        const progress = (s.progress || null) as SessionProgress | null
        /* 产物列两条来源（降维口径照抄平台「教学会话」页 mapRow，保证跨页同读法）：
           wrapup.status/sources → 总结档；advisory.ui/{shouldSuggest,priority} → 有效建议 */
        const wrapup = (s.wrapup || null) as Record<string, unknown> | null
        const summary = (wrapup?.summary || null) as Record<string, unknown> | null
        const rawAdvisory = (s.advisory || null) as Record<string, unknown> | null
        const advisory = rawAdvisory
          ? {
              priority: String(rawAdvisory.priority || ''),
              recommendation: String(rawAdvisory.recommendation || ''),
              scope: String(rawAdvisory.scope || ''),
              reasonCodes: Array.isArray(rawAdvisory.reasonCodes) ? rawAdvisory.reasonCodes.map(String) : [],
              rationale: String(rawAdvisory.rationale || ''),
              learnerResponse: (rawAdvisory.learnerResponse as OpsAdvisoryLike['learnerResponse']) || null,
              ui: (rawAdvisory.ui as OpsAdvisoryLike['ui']) || null,
            }
          : null
        const advisoryRelevant = !!advisory && rawAdvisory?.shouldSuggest !== false && !['none', ''].includes(advisory.priority)
        const status = String(s.status || '')
        const msgCount = Number(s.messageCount || 0)
        const durationMin = Number(s.duration || 0)
        const terminal = ['completed', 'succeeded', 'failed', 'timeout', 'finalization_failed', 'discarded', 'superseded'].includes(status)
        return {
          id: String(s.id),
          topic: String(s.topic || s.taskId || '未命名课堂'),
          subText: `${String(s.subject || '—')} · 学习者发言 ${msgCount} 次`,
          status,
          mode: String(s.mode || 'tutor'),
          startAgo: timeAgo(String(s.startTime || '')),
          startTs: s.startTime ? new Date(String(s.startTime)).getTime() || 0 : 0,
          startAbs: s.startTime ? absTime(String(s.startTime)) : '',
          skill: String(s.subject || s.taskType || '—'),
          stage: progress && progress.totalMilestones ? `里程碑 ${progress.milestoneIndex || 0}/${progress.totalMilestones}` : '—',
          msIndex: progress && typeof progress.milestoneIndex === 'number' && progress.milestoneIndex > 0 ? progress.milestoneIndex : null,
          turns: String(msgCount),
          duration: formatDuration(durationMin),
          durationMin,
          msgCount,
          kpCount: Number(s.knowledgePointCount || 0),
          progress,
          wrapupTier: wrapup?.status === 'complete' ? 'complete' : terminal ? 'missing' : 'pending',
          wrapupDegraded: isDegradedWrapup(wrapup, summary?.practiceAdvice),
          advisory: advisoryRelevant ? advisory : null,
          lowPart: (status === 'completed' || status === 'succeeded') && msgCount < 2,
        }
      })
      ldSessionRows.value = rows
      // 换人/重载后旧筛选档可能已不存在（阶段集合随会话窗口变化）→ 回到「全部」
      const viewRows = ldSessView.value === 'active'
        ? rows.filter((r) => r.status !== 'discarded')
        : ldSessView.value === 'discarded'
          ? rows.filter((r) => r.status === 'discarded')
          : rows
      const keys = new Set(viewRows.filter((r) => r.msIndex != null).map((r) => String(r.msIndex)))
      if (ldStageFilter.value !== 'all' && !keys.has(ldStageFilter.value)) ldStageFilter.value = 'all'
    } catch {
      if (!stale()) ldSessError.value = true
    } finally {
      if (!stale()) ldSessLoading.value = false
    }
  }
  async function loadLdGoals(id: string, includeTest: boolean) {
    const seq = detailLoadSeq
    ldGoalLoading.value = true
    ldGoalError.value = false
    const stale = () => seq !== detailLoadSeq || subPage.value?.id !== id
    try {
      const api = adminGoalConversationsApi
      if (!api?.list) return
      const res = await api.list({ userId: id, limit: 12, includeTest })
      if (stale()) return
      const body = res.data?.data ?? res.data ?? {}
      ldGoalRows.value = ((body.conversations as Record<string, unknown>[]) || [])
        .map((c) => ({
          id: String(c.id),
          summary: goalSummaryOf(c),
          status: String(c.status || ''),
          /* 2026-11-10 用户「左侧已经有了已完成，下方就不要再有已生成学习路径了」：
             状态徽章已经说了结果，副行只在**异常**时补一句。 */
          subText: c.learningPathId ? '' : '未生成学习路径',
          createdAgo: timeAgo(String(c.createdAt || '')),
          createdAbs: absTime(String(c.createdAt || '')),
          createdTs: new Date(String(c.createdAt || '')).getTime() || 0,
          learningPathId: String(c.learningPathId || ''),
        }))
        .sort((a, b) => b.createdTs - a.createdTs)
    } catch {
      if (!stale()) ldGoalError.value = true
    } finally {
      if (!stale()) ldGoalLoading.value = false
    }
  }
  async function loadDetail(id: string | undefined, opts: { soft?: boolean } = {}) {
    if (!id) return
    const seq = ++detailLoadSeq
    // soft = 同一学习者换路径作用域的重读：不撤 liveDetail（loading 是 computed(!liveDetail)，
    // 撤了整页骨架会闪一次），也不清派生态。
    if (!opts.soft) resetDerivedState(id)
    lastLoadedId = id
    detailError.value = false
    softReloadFailed.value = false
    sparseAccount.value = false
    // 深链/换人保持：URL 明确带 ?tab= 时尊重它，否则回落总览。
    // soft 重读（同人换路径范围）不读 URL 回写 tab：点「概览」会先改 tab，再触发作用域复位→
    // reloadScope；此时 URL 还没更新，按旧 query 回写会把页签拽回原页签（实测记忆→概览卡住且
    // 作用域被悄悄重置成单路径）。tab 已由 tabRoute watch 与 switchTab 维护。
    if (!opts.soft) {
      const urlTab = typeof tabRoute.query.tab === 'string' ? tabRoute.query.tab.trim() : ''
      const axisDefault: LdTab = 'overview'
      tab.value = urlTab ? normalizeLdTab(urlTab) : axisDefault
    }
    const base = liveLearners.value.find((l) => l.userId === id)
    // 路径作用域：取页级开关的值（'' = 全部路径 → 不传 pathId，后端走 global 聚合）。
    const pathId = scopePathId.value || undefined
    // 面包屑先以列表兜底名回写（详情加载成功后覆盖为详情名）
    if (base?.name) setSubPageLabel(base.name)
    // 竞态守卫：任一 await 之后 id 已变（或已触发更新的加载）→ 丢弃本响应
    const stale = () => seq !== detailLoadSeq || subPage.value?.id !== id
    // 用户记录先查一步（单行主键查询）：详情页是**用户作用域**页面，虚拟/测试口径从账号自身
    // 身份来，不取决于入口。
    let accountIsTest = !!base?.isVirtualLearner || !!base?.isTestAccount || /^virtual_/.test(id)
    let accountIsVirtual = !!base?.isVirtualLearner
    let accountName = ''
    let userRow: Record<string, unknown> | null = null
    const initialIncludeTest = subPage.value?.includeTest || accountIsTest
    try {
      // 账号信息与学习者详情/证据并行，避免多等一跳 RTT；若账号补查后发现是虚拟学习者且此前未带 includeTest，再补刷一次。
      const [recRes, initialDetailRes, initialEvidenceRes] = await Promise.all([
        getUserIncludingDeleted(id).catch(() => null),
        withTimeout(liveGetLearnerDetail(id, pathId, initialIncludeTest), 12000) as Promise<Record<string, unknown>>,
        liveGetLearnerEvidence(id, pathId, initialIncludeTest).catch(() => {
          if (!stale()) evidenceFailed.value = true
          return { items: [], domain: [], loadCurve: [], calibrationDetails: [] }
        }),
      ])
      if (stale()) return
      userRow = (recRes?.data?.data ?? recRes?.data ?? null) as Record<string, unknown> | null
      if (userRow && (userRow as Record<string, unknown>).isVirtualLearner === true) {
        accountIsTest = true
        accountIsVirtual = true
      }
      // 后端详情已回传 isTestAccount（与列表/导出同一判据）：深链进入非虚拟测试账号时，
      // 同样把 includeTest 带上，否则默认 real 口径会把会话/目标对话过滤成空。
      if (userRow && (userRow as Record<string, unknown>).isTestAccount === true) {
        accountIsTest = true
      }
      accountName = String((userRow as Record<string, unknown> | null)?.name || '')
      const includeTest = subPage.value?.includeTest || accountIsTest
      ldRecentArgs.value = { id, includeTest }
      let raw = initialDetailRes
      let evidenceRes = initialEvidenceRes
      if (includeTest && !initialIncludeTest) {
        ;[raw, evidenceRes] = await Promise.all([
          withTimeout(liveGetLearnerDetail(id, pathId, true), 12000) as Promise<Record<string, unknown>>,
          liveGetLearnerEvidence(id, pathId, true).catch(() => {
            if (!stale()) evidenceFailed.value = true
            return { items: [], domain: [], loadCurve: [], calibrationDetails: [] }
          }),
        ])
        if (stale()) return
      }
      rawDetail.value = raw
      const model = (raw.model as Record<string, unknown>) || raw
      const km = ((model.knowledgeMemory as Record<string, unknown>) || (raw.knowledgeMemory as Record<string, unknown>) || {}) as Record<string, unknown>
      const currentPath = (km.currentPath || {}) as Record<string, unknown>
      // 路径详情下钻的真实 ID：优先快照里的 currentPath.learningPathId，列表兜底 base.pathId
      currentPathId.value = String(currentPath.learningPathId || base?.pathId || '') || null
      // 开关读数落定：名单里查不到该学习者（虚拟/测试账号不在默认视角）时 scopePathId 仍是 ''，
      // 而本次响应的数据就是「当前路径」那份 → 把作用域写实成这条路径。
      if (!scopeAllPaths.value && !scopePathId.value && currentPathId.value) {
        applyingScopeDefault = true
        scopePathId.value = currentPathId.value
        applyingScopeDefault = false
        // 本次是「不带 pathId」的请求，故快照的 currentPath 就是该学习者自己的当前路径。
        if (!learnerCurrentPathId.value) learnerCurrentPathId.value = currentPathId.value
        // 2026-11-04：深链/刷新直接落到「图谱」页签时，图会在本作用域落定**之前**就按缺省 pathId 拉一次——
        // 而 concept-graph 端点的缺省 pathId=null 是「跨全部路径并集」。作用域刚回填成当前路径、
        // 此刻又停在图谱页签 → 按该路径重拉（第一次的结果由 loadConceptGraph 的序号守卫丢弃）。
        if (tab.value === 'graph') {
          graphNodes.value = []
          graphEdges.value = []
          graphMeta.value = null
          void loadConceptGraph(String(id), currentPathId.value)
        }
      }
      const progress = (currentPath.progress || {}) as Record<string, number>
      const totalTasks = Number(progress.totalTasks || 0)
      /* 展示路径兜底（2026-11-08 审计）：快照只锚 active 路径。学习者路径一旦被下线，
         currentPath 恒空 → 本页「当前进度」写「尚未开始学习」，而下方照常列着他 5 节已完成的课堂。 */
      const displayPath = (raw.displayPath || null) as
        | { id?: string; title?: string; status?: string; stage?: string; totalTasks?: number; completedTasks?: number }
        | null
      const snapshotPathTitle = typeof currentPath.pathTitle === 'string' ? currentPath.pathTitle : ''
      const modelPathTitle = typeof model.pathTitle === 'string' ? model.pathTitle : ''
      // 只认快照锚点（knowledgeMemory.currentPath.pathTitle）判断「是否有 active 路径」。
      const hasSnapshotPath = Boolean(snapshotPathTitle)
      const shownPathTitle = snapshotPathTitle || modelPathTitle || String(displayPath?.title || '')
      const shownPathStatus = String(hasSnapshotPath ? 'active' : (displayPath?.status || ''))
      const shownTotalTasks = totalTasks || Number(displayPath?.totalTasks || 0)
      const shownCompletedTasks = totalTasks ? Number(progress.completedTasks || 0) : Number(displayPath?.completedTasks || 0)
      if (!hasSnapshotPath && displayPath?.id) {
        /* 让「查看路径结构 →」、路径下拉与页级作用域都指向这条已下线路径。作用域赋值要抑制
           watch(scopePathId) 的重读：本次数据就是这条路径的，无需再请求一次。 */
        if (!currentPathId.value) currentPathId.value = String(displayPath.id)
        if (!learnerCurrentPathId.value) learnerCurrentPathId.value = String(displayPath.id)
        if (!scopeAllPaths.value && !scopePathId.value) {
          applyingScopeDefault = true
          scopePathId.value = String(displayPath.id)
          applyingScopeDefault = false
        }
      }
      const globalSignals = (km.globalSignals || {}) as Record<string, unknown>
      const conceptStates = Array.isArray(currentPath.conceptStates)
        ? (currentPath.conceptStates as { label?: string; status?: string }[])
        : []
      // 审核 #15（2026-10-06）：不存在的 userId 深链——详情接口对未知 id 返回 200 空壳。必须走既有错误态。
      if (!base && !model.userName && !shownTotalTasks) {
        /* 虚拟学习者例外（2026-10-21）：它没有快照 userName、也可能还没生成路径（totalTasks=0），
           但账号记录确实存在且是有名有姓的仿真身份。 */
        if (accountIsVirtual) {
          // 继续按稀疏详情渲染（name 由账号记录兜底，见 liveDetail）
        } else if (subPage.value?.view === 'user') {
          // 账号轴入口（用户账号）且无任何学习侧数据（测试账号常态）：账户与许可信息已并入概览。
          tab.value = 'overview'
        } else {
          detailError.value = true
          return
        }
      }
      const completedTasks = shownCompletedTasks
      const pct = shownTotalTasks > 0 ? Math.round((completedTasks / shownTotalTasks) * 100) : 0
      pathInfo.value = {
        id: currentPathId.value,
        title: shownPathTitle,
        stage: base?.currentMilestone || milestoneStageText(progress),
        task: base?.currentTask || '',
        done: Number(progress.completedMilestones || 0),
        total: Number(progress.totalMilestones || 0),
        pct,
      }
      const mapEvidence = (e: Record<string, unknown>): EvidenceItem => {
        const rawEvidence = e as LearnerEvidenceRaw
        return {
          title: String(rawEvidence.type || rawEvidence.kind || '学习事件'),
          detail: evidenceDetailText(rawEvidence.detail || rawEvidence.signal || ''),
          time: timeAgo(String(rawEvidence.happenedAt || rawEvidence.createdAt || '')),
          signal: String(rawEvidence.signal || ''),
          score: Number(rawEvidence.score || 0),
          concepts: Array.isArray(rawEvidence.conceptKeys) ? rawEvidence.conceptKeys.map(String) : [],
          sessionId: rawEvidence.sessionId ? String(rawEvidence.sessionId) : undefined,
          taskId: rawEvidence.taskId ? String(rawEvidence.taskId) : undefined,
          happenedAt: rawEvidence.happenedAt ? String(rawEvidence.happenedAt) : undefined,
        }
      }
      // 教学域 4 类 + 目标/路径域（learner_evidence 表持久化事件）合并为完整时间线，按时间倒序。
      const seenEvidence = new Set<string>()
      const merged = [
        ...evidenceRes.items.map(mapEvidence),
        ...evidenceRes.domain.map(mapEvidence),
      ].filter((e) => {
        const key = [e.title, e.detail, e.signal, e.happenedAt || '', e.sessionId || '', e.taskId || '', e.concepts.join(',')].join('|')
        if (seenEvidence.has(key)) return false
        seenEvidence.add(key)
        return true
      }).sort((a, b) => {
        const ta = a.happenedAt ? new Date(a.happenedAt).getTime() : 0
        const tb = b.happenedAt ? new Date(b.happenedAt).getTime() : 0
        return tb - ta
      })
      liveEvidence.value = merged
      /* 切换路径范围后只剩事件、没有校准记录时，不把「校准记录」空 Tab 留在前台。 */
      if (timelineView.value === 'calibration'
        && !(evidenceRes.calibrationDetails || []).length
        && merged.length > 0) {
        timelineView.value = 'events'
      }
      evidenceFailed.value = false
      calibrationDetails.value = evidenceRes.calibrationDetails || []
      loadCurveRaw.value = evidenceRes.loadCurve || []
      // 校准/记忆痕迹：fire-and-forget 但必须带序号守卫，否则旧 id 的迟响应会写穿新详情
      const calibSeq = ++predictionCalibSeq.value
      void liveGetLearnerPredictions(id, includeTest).then((calib) => {
        if (stale() || calibSeq !== predictionCalibSeq.value) return
        predictionCalib.value = calib
      })
      void adminOpsApi.insightReliability(id, currentPathId.value || undefined)
        .then((res) => {
          if (stale()) return
          insightReliability.value = res.data?.data ?? null
        })
        .catch(() => {
          if (stale()) return
          insightReliability.value = null
        })
      void liveGetMemoryTraces({ userId: id, includeVirtual: includeTest })
        .then((rows) => {
          if (stale()) return
          memoryTraces.value = rows
        })
        .catch(() => {
          if (stale()) return
          memoryTraces.value = []
        })
      // 2026-12-02：判据从「仅虚拟账号」放宽到「没有任何学习骨架」。
      sparseAccount.value = !totalTasks && !String(currentPath.pathTitle || model.pathTitle || '') && conceptStates.length === 0
      liveDetail.value = {
        name: base?.name || String(model.userName || accountName || id),
        email: base?.email || String((userRow as Record<string, unknown> | null)?.email || ''),
        trend: base?.trend || 'flat',
        fatigue: base?.fatigue || '低',
        path: shownPathTitle
          ? `${shownPathTitle}${shownPathStatus && shownPathStatus !== 'active' ? `（${pathStatusText(shownPathStatus)}）` : ''}`
          : '尚未开始学习',
        stage: base?.currentMilestone || milestoneStageText(progress) || String(displayPath?.stage || ''),
        task: base?.currentTask || '未开始',
        pct,
        taskDone: completedTasks,
        taskTotal: shownTotalTasks,
        concepts: {
          mastered: (globalSignals.masteredConcepts as string[]) || [],
          struggling: base?.struggling || conceptStates.filter((c) => c.status === 'struggling').map((c) => String(c.label)),
          fragile: base?.fragile || conceptStates.filter((c) => c.status === 'fragile').map((c) => String(c.label)),
        },
        sessions: liveEvidence.value.slice(0, 6).map((e) => ({
          at: e.happenedAt ? new Date(e.happenedAt).getTime() || 0 : 0,
          time: e.time,
          title: e.title,
          /* 2026-11-01 外部评审 P1：原先把 signal 词（「创建」/「生成」）当成整条结果，
             detail 里带的**路径名**被 `||` 短路掉。改为「动作 · 对象」拼起来。 */
          result: [evidenceSignalZh(e.signal, e.title), e.detail].filter(Boolean).join(' · ') || '—',
          tone: evidenceDotTone(e.signal, e.score, e.title),
          concepts: e.concepts,
          sessionId: e.sessionId,
        })),
        snapshot: {
          version: base
            ? base.confidence == null
              ? '置信未知'
              : `置信 ${(base.confidence * 100).toFixed(0)}%${evidenceLowConfidence(base.confidence) ? ' · 证据不足' : ''}`
            : '—',
          generatedAt: timeAgo(base?.generatedAt),
        },
      }
      // 面包屑回写详情名（内部 ID → 中文名；title 仍保留全 ID）
      setSubPageLabel(liveDetail.value.name)
      // 用户记录：主流程前段已取（含 isVirtualLearner 定虚拟/测试口径），此处仅回填
      if (userRow) {
        const u = userRow as Record<string, unknown>
        const counts = (u._count || {}) as Record<string, unknown>
        userRecord.value = {
          currentLevel: String(u.currentLevel || ''),
          xp: Number(u.xp || 0),
          pathCount: Number(counts.learning_paths || 0),
          createdAt: String(u.createdAt || ''),
        }
        const nm = String(u.name || '')
        if (nm && liveDetail.value && liveDetail.value.name === id) {
          liveDetail.value = { ...liveDetail.value, name: nm, email: String(u.email || liveDetail.value.email) }
          setSubPageLabel(nm)
        }
      }
      // 总览左栏「最近会话」「最近目标对话」：独立接口，失败不影响主详情
      void loadLdSessions(id, includeTest)
      void loadLdGoals(id, includeTest)
    } catch (e) {
      if (stale()) return
      /* soft 重读失败：保留上一份路径数据，页面顶部常驻「上次结果」；不要用列表快照覆盖 */
      if (opts.soft && liveDetail.value) {
        softReloadFailed.value = true
        return
      }
      if (base) {
        // 列表兜底：详情接口失败时至少展示列表里已有的信息
        liveDetail.value = {
          name: base.name,
          email: base.email,
          trend: base.trend,
          fatigue: base.fatigue,
          path: base.pathTitle || '尚未开始学习',
          stage: base.currentMilestone || '',
          task: base.currentTask || '未开始',
          pct: 0,
          taskDone: 0,
          taskTotal: 0,
          concepts: { mastered: [], struggling: base.struggling || [], fragile: base.fragile || [] },
          sessions: [],
          snapshot: {
            version: base.confidence == null
              ? '置信未知'
              : `置信 ${(base.confidence * 100).toFixed(0)}%${evidenceLowConfidence(base.confidence) ? ' · 证据不足' : ''}`,
            generatedAt: timeAgo(base.generatedAt),
          },
        }
        setSubPageLabel(base.name)
        // 列表兜底也保留路径下钻能力（pathId 来自 liveLearners 列表行）
        currentPathId.value = base.pathId || null
        pathInfo.value = base.pathId
          ? { id: base.pathId, title: base.pathTitle || '尚未开始学习', stage: base.currentMilestone || '', task: base.currentTask || '', done: 0, total: 0, pct: 0 }
          : null
        toast.error(`详情接口暂时不可用，已显示列表快照：${errMsg(e)}`)
      } else {
        detailError.value = true
      }
    }
  }
  /**
   * 记忆与复习（归并凭据 / 回滚 / 到期明细）：跨页深链到 `/admin/memory-review?userId=…`。
   * 该页已支持 `userId` 深链（见 MemoryReview.vue 的 onMounted 注释），此前缺的正是"从学习者详情进去"这一环。
   */
  watch(
    () => subPage.value?.id,
    (id) => {
      // 换学习者：路径作用域复位到该学习者的当前路径（= 本改动前的默认行为），并载入路径清单。
      // 置旗标抑制下面那个 watch——复位是「随换人重来」，不是读者切作用域，别重复发起一次重读。
      const base = liveLearners.value.find((l) => l.userId === id)
      applyingScopeDefault = true
      /* 账号级列表（如复习积压）进入记忆页时显式带 pathScope=all：详情默认的当前路径
         可能 0 条，切到全路径才与列表的待复习/待确认数字同口径。 */
      const wantsAllPaths = SCOPE_ALL_TABS.includes(tab.value) && tabRoute.query.pathScope === 'all'
      scopeAllPaths.value = wantsAllPaths
      scopePathId.value = wantsAllPaths ? '' : base?.pathId || ''
      applyingScopeDefault = false
      // 学习者自己的当前路径（不随筛选变）：名单口径优先，名单里没有时留空，由首份快照回填。
      learnerCurrentPathId.value = base?.pathId || ''
      if (id) void loadPathOptions(String(id))
      void loadDetail(id)
    },
    { immediate: true, flush: 'sync' },
  )
  /* 路径作用域切换（页级开关的唯一副作用点）：同一学习者按所选路径重读。
     soft=1 不闪整页骨架；图缓存同步失效。flush:'sync' 是必需的——复位/写实那两处靠
     applyingScopeDefault 抑制本 watch，默认的 'pre' 会把回调推到下一 tick，那时旗标早已复位。 */
  watch(scopePathId, () => {
    if (applyingScopeDefault) return
    evidenceConcept.value = ''
    void reloadScope()
  }, { flush: 'sync' })
  /* 顶栏刷新（liveRefreshSeq）：详情页此前不响应全局刷新，正文停在旧快照。 */
  watch(liveRefreshSeq, () => {
    const id = subPage.value?.id
    if (!id) return
    void loadDetail(id, { soft: true })
    if (tab.value === 'graph') void loadConceptGraph(String(id), scopePathId.value || null)
  })
  async function recompute() {
    const id = subPage.value?.id
    if (!id || recomputing.value) return
    const name = liveDetail.value?.name || id
    const ok = await askConfirm({
      title: '重算快照',
      message: `确认重算「${name}」的学习者快照？将重新分析其学习状态与概念掌握情况。\n同步执行（通常几秒）。只重建派生快照，原始学习数据不动，结果会覆盖现有快照。`,
      confirmText: '重算',
      danger: false,
    })
    if (!ok) return
    recomputing.value = true
    try {
      const base = liveLearners.value.find((l) => l.userId === id)
      // 2026-11-22 审计 P2：重算目标要与页面读数同口径——优先用页面当前路径作用域。
      const targetPathId = scopePathId.value || base?.pathId || ''
      await liveRecomputeLearner(id, targetPathId || undefined)
      toast.success('快照已重算')
      const prevTab = tab.value
      await loadDetail(id)
      tab.value = prevTab
    } catch (e) {
      toast.error(`重算失败：${errMsg(e)}`)
    } finally {
      recomputing.value = false
    }
  }
  /* ---------- 抽屉 / 座舱 / 路径下钻 / 虚拟档案 ---------- */
  function openSessionCockpit(sessionId: string) {
    const sp = subPage.value
    openSubPage('session-real', sessionId, sp ? { from: { view: sp.view, id: sp.id, label: liveDetail.value?.name } } : undefined)
  }
  function openSessionPreview(sessionId: string) {
    if (sessionId) sessionPreviewId.value = sessionId
  }
  function closeSessionPreview() {
    sessionPreviewId.value = ''
  }
  function expandSessionPreview() {
    const id = sessionPreviewId.value
    if (!id) return
    sessionPreviewId.value = ''
    openSessionCockpit(id)
  }
  /** 当前学习路径 → 会话座舱 Path 阶段页签（路径不再有独立详情页）。 */
  function openPathDetail() {
    const sp = subPage.value
    if (currentPathId.value) {
      openSubPage('path', currentPathId.value, sp ? { from: { view: sp.view, id: sp.id, label: liveDetail.value?.name } } : undefined)
    }
  }
  function openVirtualProfile() {
    const p = linkedVirtualProfile.value
    const uid = subPage.value?.id
    if (!p || !uid) return
    openSubPage('virtual', p.id, { from: { view: 'learner', id: uid, label: d.value?.name } })
  }
  async function reloadPredictionCalib() {
    const a = ldRecentArgs.value
    if (!a) return
    const seq = ++predictionCalibSeq.value
    const calib = await liveGetLearnerPredictions(a.id, a.includeTest)
    if (seq !== predictionCalibSeq.value) return
    predictionCalib.value = calib
  }
  return {
    isDark,
    // 原始数据 / 加载态
    liveDetail, rawDetail, liveEvidence, evidenceFailed, calibrationDetails,
    expandedCalibKeys, calibTypeFilter, timelineView, evidenceConcept,
    memoryTraces, loadCurveRaw, predictionCalib, insightReliability, recomputing,
    detailError, softReloadFailed, sparseAccount,
    loading, d, knowledgeMemory, graphTheme,
    // 页签 / 作用域
    tab, tabs, switchTab, scopePathId, scopeAllPaths, scopeAllApplies, scopeAppliesToTab,
    scopeSelectOptions, scopeSelectValue, onScopeSelect, selectScopePath,
    scopeNote, allPathsScope, pathOptions, pathOptionsLoading, pathOptionsError,
    retryPathOptions, pathCardRows, visiblePathCards, pathCardsExpanded,
    pathInfo, currentPathId, learnerCurrentPathId,
    // 图谱
    graphNodes, graphEdges, graphMeta, graphLoading, graphError, graphEmergentCandidates, loadConceptGraph,
    // 会话 / 目标
    ldSessionRows, ldSessView, ldStageFilter, ldSessLoading, ldSessError, ldRecentArgs,
    ldGoalRows, ldGoalLoading, ldGoalError,
    loadLdSessions, loadLdGoals, retryLdSessions, retryLdGoals,
    // 详情 / 刷新 / 重算
    loadDetail, reloadScope, retryEvidence, retrySoftReload, reloadPredictionCalib,
    recompute, loadRange,
    // 账号 / 快照
    accountFields, copyBtnText, copyAccountField, userRecord,
    snapshotLabel, snapshotBadge, snapshotHint, snapshotGeneratedAtIso,
    loadCaliberNote, loadCaliberTitle, linkedVirtualProfile,
    // 抽屉 / 下钻
    sessionPreviewId, openSessionPreview, closeSessionPreview, expandSessionPreview,
    openSessionCockpit, openPathDetail, openVirtualProfile,
    // 常量（模板用）
    LD_SESSION_WINDOW, LD_GOAL_PREVIEW, PATH_CARD_ROW_LIMIT,
  }
}
