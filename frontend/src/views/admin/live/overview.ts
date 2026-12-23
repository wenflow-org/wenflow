/**
 * live 数据层 · 总览
 * 总览全量读数、头部结论、动态/待办派生，以及执行日志页与侧栏共享的读数 ref。
 * 拆分自 views/admin/live.ts（Phase 3.1.2），仅做物理迁移，行为不变。
 */
import { ref } from 'vue'
import { adminDashboardApi, adminGoalConversationsApi } from '@/api/adminApi'
import { liveOverview, liveSpans } from '../store'
import { TERMS } from '../terms'
import { buildOverviewHead } from './overviewHead'
import type { OverviewHead } from './overviewHead'
import { errorCategoryText } from '../statusText'
import {
  liveBootLogStats,
  liveLoading,
  liveRefreshing,
  shortId,
  timeAgo,
  LIVE_SPANS_SAMPLE_LIMIT,
  type LiveLogStats
} from './core'

/**
 * 执行日志页读数的唯一数据源（页首 pills / 成功率 KPI / 告警条 / 「测试 N」入口）：
 * 只由页面自身的带筛选查询（reloadLiveSpans）写入——与表格行同一次响应、同窗口同源。
 * B22/F8-1：此前壳层 boot 采样（fetchLiveSpans，week/200 行）与页面查询共写本 ref，
 * 点一次 Shell「刷新真实数据」就把页面「今天」读数永久翻成周数字（成功率 38%→89%、
 * 告警条「今天捕获 29634 条」），表格纹丝不动。窗口/筛选变化或查询失败时由 live.ts 置空，
 * 页首渲染「—」而不是他窗数字或 0。
 */
export const liveLogStats = ref<LiveLogStats | null>(null)

/** 侧栏「执行日志」角标的单一读数（近 7 天默认口径）。
 *  boot 采样与页面默认查询都写这里；页面带筛选时不写，避免角标跟着筛选掉数。
 *  原先角标只读 boot 的 60s 缓存，页面 KPI 读实时查询，同屏会出现 196 vs 200。 */
export const liveExecWeekStats = ref<LiveLogStats | null>(null)

/* ================= 总览 ================= */
/** KPI 稳定键：展示名/顺序可变，跳转与跨卡取数按身份匹配（2026-10-24 审计） */
export type KpiKey = 'todayCalls' | 'todaySuccessRate' | 'activeUsers' | 'goalConversations'
export interface LiveOverviewFull {
  /** 与后端日键同源的时间口径（2026-12-20 走查：管理端不再用浏览器墙钟标“数据截至/今日”） */
  generatedAt?: string
  todayKey?: string
  timeZone?: string
  tone: 'ok' | 'warn' | 'bad' | 'muted'
  score: number | null
  headline: string
  subline: string
  /* key = 稳定标识（跳转目标按它匹配，不按可改的展示名/数组下标） */
  kpis: { key: KpiKey; label: string; value: string; /** 数值行内分解注记（2026-12-08 外部走查 P0-3）：同一条读数拆开看，进卡面；与 foot（进 tooltip）同源 */ valueNote?: string; foot: string; hint: string; note?: string; trend?: { pct: string; up: boolean } }[]
  wrapup: {
    sampleSize: number
    summaryModel: number
    summaryFallback: number
    evaluationModel: number
    evaluationAiFallback: number
    evaluationFailed: number
  }
  pulse: { label?: string; calls: number; issue: number }[]
  totalCalls: number
  /** 全量副口径：24h 调用总数（含虚拟/测试账号） */
  totalCallsAll?: number
  totalIssues: number
  peak: string
  usage: {
    calls7d: number
    /** 有效调用 = 原始 − 调用方中止 − 上游失败（与 Skill 目录/详情同口径） */
    effectiveCalls7d?: number
    failed7d: number
    /** 原始失败 = 有效失败 + 中止 + 上游失败 */
    rawFailed7d?: number
    aborted7d?: number
    upstreamFailed7d?: number
    /** R18：Skill 目录全量（非虚拟 × 本地 7 日桶 × 目录内 Skill），与 Skill 目录页累加同源 */
    skillCalls7d?: number
    skillEffectiveCalls7d?: number
    skillFailed7d?: number
    skillAborted7d?: number
    skillUpstreamFailed7d?: number
    skillCount7d?: number
    /** 执行日志同窗失败行数（全部账号、含网关层）：failed7d 是它的子集，两者可并存但要标范围 */
    logFailed7d?: number
    totalTokens7d: number
    models7d: { model: string; calls: number; tokens: number }[]
    failures7d: { category: string; count: number }[]
    /** 被失败口径剔除的归因（caller_abort / 上游失败） */
    excludedFailures7d?: { category: string; count: number }[]
    /** 全量副口径（含虚拟/测试账号，供标注对比） */
    calls7dAll?: number
    totalTokens7dAll?: number
    /** 今日预估成本（USD，真实用户）：无 token 行为 0；有调用但全部未定价为 null */
    todayCostUsd?: number | null
    todayCostPricingKnown?: boolean
    todayCostCalls?: number
    todayCostMissingCalls?: number
    todayCostUsdAll?: number | null
  }
  trend: { date: string; total: number; completed: number }[]
  /** G1：近 7 天每日调用/失败趋势（总览新增卡） */
  trend7d: { date: string; calls: number; failed: number }[]
  /** G4：近 7 天 Top Skill 活跃榜 */
  topSkills: {
    agentId: string
    /** 有效调用（原始 − 中止 − 上游失败） */
    calls: number
    /** 有效失败（不含 caller_abort / 上游失败） */
    failed: number
    aborted?: number
    upstreamFailed?: number
    rawCalls?: number
    rawFailed?: number
    successRate?: number | null
  }[]
  /** G2/G3：近 7 天每日新增注册 / 活跃用户 */
  growth7d: { date: string; newUsers: number; activeUsers: number }[]
  /** 7 日去重活跃人数（跨天同一学习者只计一次）；后端未下发时缺省 */
  activeUsers7d?: number
  feed: { text: string; time: string; tone: 'ok' | 'warn' | 'bad' | 'muted'; ts?: number; errorCategory?: string; agentId?: string }[]
  /** 动态域取数失败标记（2026-11-22 审计 P2）：catch(() => null) 曾把失败吞成空 feed，
   *  页面渲染「近 24h 暂无动态」假空态，与待办卡的失败数同屏矛盾。 */
  feedFailed?: boolean
  /** 今日失败数（结构化下发，2026-11-22 拆雷）：成功率字段缺失（统计不可用）时为
   *  undefined——此前 Overview 靠正则解析「今日成功率」KPI foot 的 `失败 N` 文案驱动
   *  「今日失败」待办行，改一个措辞待办就无声归 0。 */
  todayFailed?: number
  /** 今日有效调用 / 中止 / 上游失败（与 Top5 同口径） */
  todayEffectiveCalls?: number
  todayAborted?: number
  todayUpstreamFailed?: number
  todayRawFailed?: number
  actions: { text: string; link: string; tone: 'bad' | 'warn'; agentId: string }[]
  /** 教学闭环条（原型 .loop）各环规模：overview/stats 直传，零额外请求。
      教学回合/记忆复习两环另有独立数据源（会话列表 total / memory-review due），由页面侧补齐。 */
  loop: { conversationsActive: number; pathsActive: number; pathsFailed: number }
}

export const liveOverviewFull = ref<LiveOverviewFull | null>(null)

/** 总览动态是否隐藏虚拟/测试账号（前端开关，直接传给后端 activity 端点） */
export const overviewHideTest = ref(true)

export { recentActivityText } from './recentActivity'
export { buildOverviewHead } from './overviewHead'
export type { OverviewHead } from './overviewHead'

async function fetchLiveOverview(): Promise<OverviewHead> {
  const [statsRes, activityRes, trendRes] = await Promise.all([
    /* 总览 KPI 与「隐藏测试账号」开关同一口径（2026-12-05 口径走查）：
       此前 getStats() 不带参数，后端固定按非虚拟口径算，而同页的学习路径 / 目标对话
       列表默认排除测试账号——实测「路径进行中」总览 51 / 列表 24，翻一倍。
       现在开关同时驱动 KPI 与事件流，两边对得上。 */
    adminDashboardApi.getStats(overviewHideTest.value),
    adminDashboardApi.getActivity(30, overviewHideTest.value).catch(() => null),
    adminGoalConversationsApi.getStats().catch(() => null)
  ])
  const stats = statsRes.data?.data ?? statsRes.data ?? {}
  const agents = stats.agents || {}
  const users = stats.users || {}
  const learning = stats.learning || {}
  const conv = stats.conversations || {}

  // 指标一律带时间窗口：头部结论只用今日数据（累计值仅作副文案）
  const todayCalls = Number(agents.todayCalls || 0)
  const todayCallsAll = Number(agents.todayCallsAll || 0)
  /* 虚拟/测试调用独立口径：后端 overview/stats 已返回（总览不展示，预留供「虚拟学习者」仿真看板使用） */
  // 后端可能返回字符串或非法值（0/0 场景），统一收敛为有限数
  /* 2026-11-22 审计 P3：字段缺失时原兜底 100 会把「没读到」渲染成「100% 健康」。
     下游 head 构建保留旧兜底（避免改头部结论语义），但 KPI 卡显「—」+ foot 披露。 */
  const todaySuccessRateMissing = agents.todaySuccessRate == null || !Number.isFinite(Number(agents.todaySuccessRate))
  const todaySuccessRate = Number.isFinite(Number(agents.todaySuccessRate ?? 100)) ? Number(agents.todaySuccessRate ?? 100) : 100
  /* 今日有效口径（2026-12-22 R16）：后端 todayFailed/todayEffectiveCalls 已剔除 caller_abort 与
     上游失败，与 Top5 / Skill 目录同一口径。旧快照没有这些字段时才由成功率反推（分母用有效调用）。 */
  const todayEffectiveCalls = Number.isFinite(Number(agents.todayEffectiveCalls))
    ? Math.max(0, Number(agents.todayEffectiveCalls))
    : todayCalls
  const todayAborted = Number(agents.todayAborted || 0)
  const todayUpstreamFailed = Number(agents.todayUpstreamFailed || 0)
  const todayFailed = Number.isFinite(Number(agents.todayFailed))
    ? Math.max(0, Number(agents.todayFailed))
    : Math.max(0, Math.round(todayEffectiveCalls * (1 - todaySuccessRate / 100)))
  const todayRawFailed = Number.isFinite(Number(agents.todayRawFailed))
    ? Math.max(0, Number(agents.todayRawFailed))
    : todayFailed + todayAborted + todayUpstreamFailed
  const activeUsers = Number(users.activeToday || 0)

  /* 头部结论：基于今日窗口 + 样本量门槛（今日调用 <20 时只看失败绝对数），
     避免历史失败永久粘住"需要关注"，也避免低流量单次失败误报 */
  const head = buildOverviewHead({
    todayCalls, todaySuccessRate, todayFailed, activeUsers, todayCallsAll,
    todayEffectiveCalls, todayAborted, todayUpstreamFailed,
  })

  /* 旧「学习漏斗」funnel / rates 已删（2026-10-14 KPI 审计）：全仓无消费方——它们算出的
     五段漏斗与逐段比率没有任何模板/脚本读取，属死数据；首页读数现走 Overview.vue 的
     「教学闭环」五段 + KPI 卡带，不经过本 ref。 */
  /* 24h 脉搏（后端已按小时聚合的滚动窗口：index 0 = 23h 前，每桶带 label 'HH:00'）；
     空数据不回退全量累计，避免时间口径错位；demo 模式另走壁钟数组，与本块无关 */
  const last24h: { label?: string; total?: number; error?: number; timeout?: number }[] = agents.last24h || []
  const pulse = last24h.length
    ? last24h.map((b) => ({ label: b.label, calls: Number(b.total || 0), issue: Number(b.error || 0) + Number(b.timeout || 0) }))
    : Array.from({ length: 24 }, () => ({ label: undefined, calls: 0, issue: 0 }))
  const totalIssues = pulse.reduce((a, b) => a + b.issue, 0)
  const peakIdx = pulse.reduce((mi, b, i) => (b.calls > (pulse[mi]?.calls || 0) ? i : mi), 0)
  // 高峰小时直接用后端 label（滚动窗口下标 ≠ 壁钟小时）；兜底下标仅用于无 label 的桶
  const peakFallback = pulse[peakIdx]?.calls
    ? pulse[peakIdx].label || `${String(peakIdx).padStart(2, '0')}:00`
    : '—'
  // P0-1：后端已全量聚合（last24hTotal/last24hPeak 为权威值），前端求和/推断仅作旧缓存兜底
  const pulseCalls24hRaw = Number(agents.last24hTotal)
  const pulseCalls24h = Number.isFinite(pulseCalls24hRaw) ? pulseCalls24hRaw : pulse.reduce((a, b) => a + b.calls, 0)
  const peak = pulseCalls24h > 0 ? String(agents.last24hPeak || '') || peakFallback : '—'

  /* 动态（excludeTest 已由后端过滤虚拟/测试账号；异常事件优先置顶，
     普通事件在后；时间窗 = 后端近 24h） */
  const act = activityRes?.data?.data ?? {}
  const feed: LiveOverviewFull['feed'] = []
  for (const f of act.recentFailures || []) {
    const cat = String(f.errorCategory || f.errorCode || 'error')
    const agent = String(f.agentId || '未知节点').replace(/^skill:/, '')
    feed.push({
      // 首层不裸透英文枚举（Overview P2）：provider_timeout → 「上游超时」；未知枚举回退原文
      text: `执行失败：${agent}（${errorCategoryText(cat)}）`,
      time: timeAgo(f.calledAt),
      ts: new Date(f.calledAt).getTime(),
      tone: 'bad',
      errorCategory: cat,
      agentId: f.agentId
    })
  }
  for (const u of act.recentUsers || []) {
    feed.push({ text: `新用户注册：${u.email || u.name}`, time: timeAgo(u.createdAt), ts: new Date(u.createdAt).getTime(), tone: 'muted' })
  }
  for (const s of act.recentSessions || []) {
    const title = String(s.subject || s.topic || '')
    const label = title || shortId(String(s.id || ''))
    feed.push({ text: `教学会话：${label}`, time: timeAgo(s.createdAt || s.updatedAt), ts: new Date(s.createdAt || s.updatedAt).getTime(), tone: 'ok' })
  }
  for (const t of act.completedTasks || []) {
    feed.push({ text: `任务完成：${t.title || t.id}`, time: timeAgo(t.completedAt || t.updatedAt), ts: new Date(t.completedAt || t.updatedAt).getTime(), tone: 'ok' })
  }
  // 异常（bad/warn）置顶，组内按时间倒序；普通事件随后（前端折叠展示）
  const toneRank = (t: string) => (t === 'bad' ? 0 : t === 'warn' ? 1 : 2)
  feed.sort((a, b) => {
    const r = toneRank(a.tone) - toneRank(b.tone)
    if (r !== 0) return r
    return (b.ts ?? 0) - (a.ts ?? 0)
  })
  // 动态去重：同文案事件（如同一失败调用重复上报的 caller_abort）只保留最新一条，
  // 避免"3 张相同卡"占满动态流（排序已在上面完成，此处按首现即最新）
  const feedDeduped = new Map<string, LiveOverviewFull['feed'][number]>()
  for (const f of feed) {
    if (!feedDeduped.has(f.text)) feedDeduped.set(f.text, f)
  }

  /* 待办：失败最多的节点。2026-10-28 数据审计 P1：改用后端全量 by-agent 失败聚合
     （/agents/logs stats.byAgentErrors，与执行日志页「失败（N）」、角标落地页同源）——
     此前 200 行采样把 goal-conversation 报成 18（全量 66）、api-gateway 报成 3（全量 1789）。
     旧后端没有该字段时回退采样口径，且必须带「按最近 N 条」标注，不得冒充全量。 */
  const fullByAgent = liveBootLogStats.value?.byAgentErrors ?? []
  const actions = fullByAgent.length
    ? fullByAgent.slice(0, 2).map((a) => ({
        text: `${a.agentId} 近 7 天失败 ${a.count} 次`,
        link: '排查执行日志',
        tone: 'bad' as const,
        agentId: a.agentId
      }))
    : (() => {
        const byAgent = new Map<string, number>()
        for (const s of liveSpans.value || []) {
          if (s.status === 'err') byAgent.set(s.agent, (byAgent.get(s.agent) || 0) + 1)
        }
        return [...byAgent.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 2)
          .map(([agentId, count]) => ({
            text: `${agentId} 近 7 天失败 ${count} 次（按最近 ${LIVE_SPANS_SAMPLE_LIMIT} 条调用统计）`,
            link: '排查执行日志',
            tone: 'bad' as const,
            agentId
          }))
      })()

  /* KPI 行：纯真实用户口径（R4：总览回归「真实用户看板」，虚拟/模拟数据不混入；
     真实 0 显示 0，非数值才显示 —；0 原因给一句导航提示，不展示虚拟数字）。
     结构对齐原型 kpi：label / 大数值 / ▲▼趋势 + foot / hint 进悬停 tooltip——
     口径注释（含虚拟/测试全量、总用户口径）不再占 foot 正文。
     趋势 = 昨日同时刻窗口对照（今日 00:00→now vs 昨日同长窗口），
     不与昨日全日直接比（部分窗口失真，2026-10-01 凌晨 ▼-97% 实证）；
     基线 0 无对照 → 不给百分比，foot 落「昨日同时刻无对照」。 */
  const fmt = (n: number, suffix = '') => (Number.isFinite(n) ? `${n}${suffix}` : '—')
  const todayOnlySimulated = todayCalls === 0 && todayCallsAll > 0
  const trendOf = (cur: number, base: number) => {
    if (!(cur > 0) || !(base > 0)) return undefined
    const pct = ((cur - base) / base) * 100
    const pctStr = Number.isInteger(pct) ? String(pct) : pct.toFixed(1)
    return { pct: `${pct >= 0 ? '+' : ''}${pctStr}%`, up: pct >= 0 }
  }
  const baseNote = (hasTrend: boolean) => (hasTrend ? '较昨日同时刻' : '昨日同时刻无对照')
  const todayTimeoutsN = Number(agents.todayTimeouts || 0)
  const callsTrend = trendOf(todayCalls, Number(agents.todayCallsBaseline || 0))
  const activeTrend = trendOf(activeUsers, Number(users.activeTodayBaseline || 0))
  const kpis = [
    {
      key: 'todayCalls' as const,
      label: '今日调用',
      value: fmt(todayCalls),
      trend: callsTrend,
      foot: [todayTimeoutsN > 0 ? `超时 ${todayTimeoutsN}` : null, baseNote(!!callsTrend)].filter(Boolean).join(' · '),
      /* 2026-10-19 用户走查「KPI hint 在报读数」：卡面副行只留口径短语（范围/分母/筛选），
         读数（含虚拟与测试的对照值、活跃 Skill 数）随趋势与 foot 一并进 tooltip 长释——
         家法与 OpsContent「hint = 一短句可见口径」一致，卡面不再同时出现两个不同量纲的数。
         「N 个 Skill 近 24h 有调用」从「进行中对话」卡迁来（2026-10-14 KPI 审计）：它是
         平台活跃面的事实，挂在本卡（平台用量）才算同域。 */
      /* 2026-10-21 用户「除了 kpi 面板，其他地方也有这种文案」：副行里的视角复述
         （「只统计真实用户」）撤掉——右上角真实/测试开关已表达；留「非全日」这条
         会改变读数理解的完整性说明 */
      hint: '',
      note: [
        todayCallsAll > todayCalls ? `若含虚拟与测试共 ${fmt(todayCallsAll)} 次` : '',
        `${fmt(Number(agents.activeAgents24h || 0))} 个 Skill 近 24h 有调用`,
      ].filter(Boolean).join(' · '),
    },
    {
      key: 'todaySuccessRate' as const,
      label: TERMS.healthScore,
      value: todayEffectiveCalls > 0 && !todaySuccessRateMissing ? `${todaySuccessRate}%` : '—',
      /* 2026-12-08 走查：卡面原只写「失败 N」，与下方闭环「课后评估 24 次总结里失败 6」
         及待处理「今日失败 2 次」并排时，三个失败数分母各不相同却都不写在可见位，
         人第一眼 97.4%、右移两屏看到「失败 6」会怀疑数字对不上。
         分母写进价值行（valueNote，读数自证），不另加解释型文案；foot 仍留完整句进 tooltip。 */
      valueNote: todaySuccessRateMissing
        ? ''
        : todayEffectiveCalls > 0
          ? todayEffectiveCalls < todayCalls
            ? `/ ${fmt(todayEffectiveCalls)} 次有效`
            : `/ ${fmt(todayEffectiveCalls)} 次`
          : '',
      foot: todaySuccessRateMissing
        ? '成功率未取到'
        : todayEffectiveCalls > 0
          ? `今日 ${fmt(todayCalls)} 次调用 · 有效 ${fmt(todayEffectiveCalls)}${todayAborted > 0 ? ` · 中止 ${fmt(todayAborted)}` : ''}${todayUpstreamFailed > 0 ? ` · 上游失败 ${fmt(todayUpstreamFailed)}` : ''}${todayFailed > 0 ? ` · 失败 ${todayFailed}` : ' · 无失败'}（失败率按有效调用计）`
          : todayRawFailed > 0
            ? `今日 ${fmt(todayCalls)} 次调用均为中止/上游失败，无有效调用`
            : todayOnlySimulated ? '今日无真实调用' : '无失败',
      hint: '',
    },
    {
      key: 'activeUsers' as const,
      /* 2026-12-21：旧名与同屏「最近真实调用」/用户账号页「近 7 天活跃(登录)」互读成矛盾。
         本数只算「今日发起过教学会话的账号」（后端 activeToday）；卡名直接写课堂。 */
      label: '今日课堂活跃',
      value: fmt(activeUsers),
      valueNote: ' 人',
      trend: activeTrend,
      foot: `今日新增 ${fmt(Number(users.newToday || 0))} · ${baseNote(!!activeTrend)}`,
      hint: '今日发起过教学会话的去重账号数（仅登录、或只发生 Agent 调用均不计）',
      /* 口径注（2026-12-05）：后端 total 现在与业务列表页同口径——排除虚拟学习者**与**
         测试/审计账号（随总览「隐藏测试」ref 下发 excludeTest）。此前写的是「不含虚拟学习者」，
         而当时后端只排虚拟、把 66 个 vcheck_/e2e_ 回归账号算进了总用户。
         范围不写清时，与下方教学会话去重读数并排会被读成同一口径。 */
      note: `总用户 ${users.total ?? 0} · 不含虚拟与测试账号`,
    },
    {
      // P2 文案纠偏：原「系统活跃」与值错位（值=进行中目标对话数快照），名实相符改为「进行中对话」。
      // 2026-10-14（KPI 审计）：副文当时仍是「系统活跃」时代的残留（N Skill 近 24h 有调用），
      // 与「目标对话」跨域；该事实已迁到「今日调用」悬停说明，此处换回同域读数。
      // 2026-10-15（KPI 审计）：本卡的「进行中」值与下方「教学闭环」首环（目标对话 `N 进行中`）
      // 同源同数（都取 conv.active），同屏复读三处（KPI 值 + 闭环环 + 该环 title）。
      // 闭环卡是本页招牌块，把「进行中」留给它单源承载；本卡改读会话总量这个 KPI 级读数，
      // 与另三张（今日调用/成功率/用户活跃）同为「总量」量纲，不再是闭环的一个子读数。
      key: 'goalConversations' as const,
      label: '目标对话',
      value: fmt(Number(conv.active || 0) + Number(conv.completed || 0) + Number(conv.cancelled || 0)),
      // 2026-11-11（困惑测试 #4）：原 foot 单抛「累计完成 6 个」，与卡面 9 并排读成自相矛盾；
      // 改在卡根 title 里给构成式（hint 只进 title，不在卡内渲染），foot 不再重复其中一项。
      foot: Number(conv.cancelled || 0) > 0 ? `已取消 ${fmt(Number(conv.cancelled || 0))} 个` : '',
      hint: `共 ${fmt(Number(conv.active || 0) + Number(conv.completed || 0) + Number(conv.cancelled || 0))} 个 = 进行中 ${fmt(Number(conv.active || 0))} + 已完成 ${fmt(Number(conv.completed || 0))} + 已取消 ${fmt(Number(conv.cancelled || 0))}`,
    },
  ]

  /* 总结产出质量：wrapup 生成链路健康度（model / fallback / failed） */
  const wrap = (stats.agents?.wrapup || {}) as Record<string, number>
  const wrapup = {
    sampleSize: Number(wrap.sampleSize || 0),
    summaryModel: Number(wrap.summaryModel || 0),
    summaryFallback: Number(wrap.summaryFallback || 0),
    evaluationModel: Number(wrap.evaluationModel || 0),
    evaluationAiFallback: Number(wrap.evaluationAiFallback || 0),
    evaluationFailed: Number(wrap.evaluationFailed || 0),
  }

  /* 近 7 天 LLM 用量与失败归因 */
  const usageRaw = (stats.usage || {}) as {
    calls7d?: number
    effectiveCalls7d?: number
    failed7d?: number
    rawFailed7d?: number
    aborted7d?: number
    upstreamFailed7d?: number
    skillCalls7d?: number
    skillEffectiveCalls7d?: number
    skillFailed7d?: number
    skillAborted7d?: number
    skillUpstreamFailed7d?: number
    skillCount7d?: number
    logFailed7d?: number
    totalTokens7d?: number
    models7d?: { model: string; calls: number; tokens: number }[]
    failures7d?: { category: string; count: number }[]
    excludedFailures7d?: { category: string; count: number }[]
    calls7dAll?: number
    totalTokens7dAll?: number
    todayCostUsd?: number | null
    todayCostPricingKnown?: boolean
    todayCostCalls?: number
    todayCostMissingCalls?: number
    todayCostUsdAll?: number | null
  }
  const usage = {
    calls7d: Number(usageRaw.calls7d || 0),
    effectiveCalls7d: usageRaw.effectiveCalls7d == null ? undefined : Number(usageRaw.effectiveCalls7d || 0),
    failed7d: Number(usageRaw.failed7d || 0),
    rawFailed7d: usageRaw.rawFailed7d == null ? undefined : Number(usageRaw.rawFailed7d || 0),
    aborted7d: usageRaw.aborted7d == null ? undefined : Number(usageRaw.aborted7d || 0),
    upstreamFailed7d: usageRaw.upstreamFailed7d == null ? undefined : Number(usageRaw.upstreamFailed7d || 0),
    skillCalls7d: usageRaw.skillCalls7d == null ? undefined : Number(usageRaw.skillCalls7d || 0),
    skillEffectiveCalls7d: usageRaw.skillEffectiveCalls7d == null ? undefined : Number(usageRaw.skillEffectiveCalls7d || 0),
    skillFailed7d: usageRaw.skillFailed7d == null ? undefined : Number(usageRaw.skillFailed7d || 0),
    skillAborted7d: usageRaw.skillAborted7d == null ? undefined : Number(usageRaw.skillAborted7d || 0),
    skillUpstreamFailed7d: usageRaw.skillUpstreamFailed7d == null ? undefined : Number(usageRaw.skillUpstreamFailed7d || 0),
    skillCount7d: usageRaw.skillCount7d == null ? undefined : Number(usageRaw.skillCount7d || 0),
    // 旧快照没有这个字段：留 undefined，页面据此把「同窗共 N 次」那句省略，不显 0
    logFailed7d: usageRaw.logFailed7d === undefined ? undefined : Number(usageRaw.logFailed7d || 0),
    totalTokens7d: Number(usageRaw.totalTokens7d || 0),
    models7d: (usageRaw.models7d || []).slice(0, 5),
    failures7d: (usageRaw.failures7d || []).slice(0, 5),
    excludedFailures7d: usageRaw.excludedFailures7d ? usageRaw.excludedFailures7d.slice(0, 5) : undefined,
    calls7dAll: Number(usageRaw.calls7dAll || 0),
    totalTokens7dAll: Number(usageRaw.totalTokens7dAll || 0),
    // 成本三态：number=已定价金额，null=有调用但单价未配置，undefined=旧快照未下发
    todayCostUsd: usageRaw.todayCostUsd === null
      ? null
      : Number.isFinite(Number(usageRaw.todayCostUsd)) ? Number(usageRaw.todayCostUsd) : undefined,
    todayCostPricingKnown: usageRaw.todayCostPricingKnown !== false,
    todayCostCalls: Number(usageRaw.todayCostCalls || 0),
    todayCostMissingCalls: Number(usageRaw.todayCostMissingCalls || 0),
    todayCostUsdAll: usageRaw.todayCostUsdAll === null
      ? null
      : Number.isFinite(Number(usageRaw.todayCostUsdAll)) ? Number(usageRaw.todayCostUsdAll) : undefined,
  }

  /* 近 7 天目标对话趋势（目标澄清量，含完成数） */
  const trendRaw = ((trendRes?.data?.data ?? {}) as { dailyStats?: { date: string; total: number; completed: number }[] }).dailyStats || []
  const trend = trendRaw
    .map((d) => ({ date: d.date, total: Number(d.total || 0), completed: Number(d.completed || 0) }))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-7)

  liveOverviewFull.value = {
    generatedAt: typeof stats.generatedAt === 'string' ? stats.generatedAt : undefined,
    todayKey: typeof stats.todayKey === 'string' ? stats.todayKey : undefined,
    timeZone: typeof stats.timeZone === 'string' ? stats.timeZone : undefined,
    ...head,
    kpis,
    wrapup,
    pulse,
    // 脉搏卡展示 24h 汇总；与健康分（今日窗口）分离，避免时间口径混用
    totalCalls: pulseCalls24h,
    totalIssues,
    peak,
    usage,
    trend,
    trend7d: (stats.agents?.trend7d || []).slice(0, 7),
    topSkills: (stats.agents?.topSkills || []).slice(0, 5),
    growth7d: (stats.users?.growth7d || []).slice(0, 7),
    activeUsers7d: Number.isFinite(Number(stats.users?.activeUsers7d))
      ? Number(stats.users.activeUsers7d)
      : undefined,
    feed: [...feedDeduped.values()].slice(0, 12),
    feedFailed: !activityRes,
    /* 统计不可用（成功率缺字段）时不给数字：undefined 让消费方走「没有已发布读数」分支，
       不冒充 0（2026-11-22 拆雷：Overview「今日失败」待办行改读本字段） */
    todayFailed: todaySuccessRateMissing ? undefined : todayFailed,
    todayEffectiveCalls,
    todayAborted,
    todayUpstreamFailed,
    todayRawFailed,
    actions,
    loop: {
      conversationsActive: Number(conv.active || 0),
      pathsActive: Number(learning.activePaths || 0),
      pathsFailed: Number(learning.failedPaths || 0)
    }
  }
  return head
}

export async function refreshLiveOverview(force = false) {
  if (liveLoading.value && !force) return
  // 并发守卫：避免 auto-refresh 在上一次请求未完成时重复发起
  if (liveRefreshing.value && !force) return
  liveRefreshing.value = true
  try {
    liveOverview.value = await fetchLiveOverview()
  } catch (e) {
    console.error('[live] refreshLiveOverview failed:', e)
    // 失败时不更新 liveOverview，保留上一次成功的数据
  } finally {
    liveRefreshing.value = false
  }
}

/* 模块内部共享（供 loader 等兄弟模块 import；不属于拆分前 live.ts 的公开导出面） */
export { fetchLiveOverview }
