/**
 * live 数据层 · 虚拟学习者
 * 虚拟学习者列表/统计三态、创建/删除/详情、变更时间戳与快照新鲜度。
 * 拆分自 views/admin/live.ts（Phase 3.1.2），仅做物理迁移，行为不变。
 */
import { ref } from 'vue'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { personaDisplayName } from '../cardDisplay'
import { errMsg, liveFetchAt, LIVE_LIST_FULL_LIMIT } from './core'

/* ================= 虚拟学习者 ================= */
/** 一条活跃会话（virtual-learners 列表 activeRuns 项；与后端 virtual-run-progress 同形） */
export interface LiveVirtualRun {
  sessionId: string
  /** 这条运行在做哪条学习路径（null = 还没产出路径的目标阶段运行） */
  pathId?: string | null
  /** 路径标题（后端一次查好；缺省时前端回落到「目标阶段」） */
  pathTitle?: string | null
  state: 'running' | 'paused'
  currentStage: string | null
  goalReady: boolean
  pathReady: boolean
  learnStarted: boolean
  taskDone: number
  taskTotal: number
  /** 超过回收阈值无写入（与「无响应」列同源；暂停会话恒 false） */
  stalled: boolean
}

/** 无活跃运行时的历史摘要（按学习路径归并，每条路径只取最近一次） */
export interface LiveVirtualRecentRun {
  sessionId: string
  pathId: string | null
  pathTitle?: string | null
  status: string | null
  currentStage: string | null
  updatedAt: string | null
  goalReady: boolean
  pathReady: boolean
  learnStarted: boolean
  taskDone: number
  taskTotal: number
}

export interface LiveVirtual {
  id: string
  name: string
  goal: string
  /** 首个故事名（长期倾向为空时列表用它回答「准备学什么」）；旧缓存缺省 */
  firstStoryTitle?: string
  level: string
  story: string
  sessions: number
  /** 故事池条数（会话故事，不是人物背景字数） */
  storyCount: number
  /** 已生成的路径数（distinct learningPathId）：故事是复杂情景、路径是情景里走出来的
      学习路线，一个故事可衍生多条路径（每次运行生成一条），故 M 可能大于故事条数；
      同一路径的多次会话不重复计 */
  pathCount: number
  /** 当前运行中的会话数（后端 runningCount，全量聚合口径，已扣除暂停的自动驾驶） */
  runningCount: number
  /** 已暂停自动驾驶的会话数（autopilot=stopped，进度保留） */
  pausedCount: number
  /** 失败/放弃的会话累计数（全量聚合）。F20：与 abandonedCount 分列前的历史字段，
      仍含人为终止——分解看 abandonedCount，单元格 title 给两数 */
  failedCount: number
  /** 人为终止（管理员止停/回收/放弃）的会话累计数（全量聚合，F20 与 failedCount 分列） */
  abandonedCount: number
  /** 卡死（running 超 reclaim 阈值无写入）会话数 */
  stalledCount: number
  /** 2026-10-31 五轮评审 P8：活跃会话自动驾驶最后一次错误（不含进程重启中断这类预期态） */
  activeError?: string | null
  /** 运行中会话 id（会话样本内；用于「运行中」列直达座舱） */
  runningSessionIds: string[]
  /** 已暂停会话 id（autopilot=stopped） */
  pausedSessionIds?: string[]
  /** 阶段进度（轴 B）：Goal/Path/Learn 三态 + 任务进度 */
  stageProgress?: {
    goalReady: boolean
    pathReady: boolean
    learnStarted: boolean
    taskDone: number
    taskTotal: number
  } | null
  /** 逐条活跃会话（2026-10-18：多路径可同时运行，列表按行展开；运行在前暂停在后） */
  activeRuns?: LiveVirtualRun[]
  /** 活跃会话全量数（含样本窗口外未展开的余量） */
  activeRunTotal?: number
  /** 无活跃运行时的历史摘要：按学习路径归并，每条路径最近一次运行（2026-10-21） */
  recentRuns?: LiveVirtualRecentRun[]
  /** 历史摘要涉及的路径/阶段组总数（> recentRuns.length 时前端出「+N」） */
  recentRunTotal?: number
  /** 最近一个运行中会话的阶段（无运行中会话时回退最近会话阶段） */
  currentStage: string | null
  createdAt: string
  /** 画像 tags（persona id / cohort key 即 tag）——清理向导保留名单匹配用；旧缓存可能缺 */
  tags?: string[]
  raw: Record<string, unknown>
}

export const liveVirtuals = ref<LiveVirtual[]>([])

/** 后端全量虚拟人总数（分页 total；前端只拉前 50 行，状态条「已截断」提示用） */
export const liveVirtualsTotal = ref(0)

/** 全量口径会话状态分区（A2 生命周期视图）：创建中/运行中/失败/放弃/完成 */
export const liveVirtualSessionStats = ref({
  created: 0,
  running: 0,
  failed: 0,
  abandoned: 0,
  completed: 0,
  total: 0
})

/** 卡死分区：reclaim 可回收会话数（running/created 超阈值无写入，与 reclaim 端点同阈值） */
export const liveVirtualStaleCount = ref(0)

/** 虚拟实验运行统计（A5）：全量口径完成率/失败率/平均时长/卡死最长分钟（来自 /virtual-learners/stats） */
export interface LiveVirtualRunStats {
  profileCount: number
  totalSessions: number
  created: number
  running: number
  failed: number
  abandoned: number
  completed: number
  completionRate: number
  failureRate: number
  /** failed / total：只含系统/上游失败，不含人为终止（拍板 2026-08-21） */
  systemFailureRate: number
  /** abandoned / total：管理员止停/批量终止/僵尸回收/学习者放弃 */
  humanTerminatedRate: number
  staleCount: number
  maxStaleMins: number
  avgDurationMs: number
  reclaimThresholdMs: number
  /** 今日虚拟/测试账号调用数（agent_call_logs；仿真看板与真实看板互斥口径） */
  todayCalls: number
}

export const liveVirtualRunStats = ref<LiveVirtualRunStats>({
  profileCount: 0,
  totalSessions: 0,
  created: 0,
  running: 0,
  failed: 0,
  abandoned: 0,
  completed: 0,
  completionRate: 0,
  failureRate: 0,
  systemFailureRate: 0,
  humanTerminatedRate: 0,
  staleCount: 0,
  maxStaleMins: 0,
  avgDurationMs: 0,
  reclaimThresholdMs: 0,
  todayCalls: 0
})

/** 自动驾驶全局并发（配额条：used=内存运行中，limit=env 可配上限，默认 10） */
export const liveAutopilotConcurrency = ref({ used: 0, limit: 10, queued: 0 })

async function fetchLiveVirtualStats(): Promise<void> {
  const res = await adminVirtualLearnersApi.getVirtualLearnerStats()
  const body = res.data?.data ?? res.data ?? {}
  liveVirtualRunStats.value = {
    profileCount: Number(body.profileCount ?? 0),
    totalSessions: Number(body.totalSessions ?? 0),
    created: Number(body.created ?? 0),
    running: Number(body.running ?? 0),
    failed: Number(body.failed ?? 0),
    abandoned: Number(body.abandoned ?? 0),
    completed: Number(body.completed ?? 0),
    completionRate: Number(body.completionRate ?? 0),
    failureRate: Number(body.failureRate ?? 0),
    systemFailureRate: Number(body.systemFailureRate ?? 0),
    humanTerminatedRate: Number(body.humanTerminatedRate ?? 0),
    staleCount: Number(body.staleCount ?? 0),
    maxStaleMins: Number(body.maxStaleMins ?? 0),
    avgDurationMs: Number(body.avgDurationMs ?? 0),
    reclaimThresholdMs: Number(body.reclaimThresholdMs ?? 0),
    todayCalls: Number(body.todayCalls ?? 0)
  }
}

/* ---------- 虚拟统计加载三态（P1#19：失败曾被 .catch(() => {}) 静默吞掉 → KPI 恒 0% 假绿） ----------
 * 契约（VirtualLearners.vue 展示层与 Overview 仿真 chip 消费，只增不改既有导出）：
 * - liveVirtualStatsLoading = true         → 渲染「…/骨架」，不得把 0 当真实空闲
 * - liveVirtualStatsError 非空             → 渲染「加载失败 + 重试」，重试调 retryLiveVirtualStats()
 * - 两者皆否（liveVirtualStatsLoaded=true）→ liveVirtualRunStats 为真实数据，0 即真 0
 */
export const liveVirtualStatsLoading = ref(false)
export const liveVirtualStatsError = ref('')
export const liveVirtualStatsLoaded = ref(false)

/** 拉取虚拟学习者统计：自管状态位、不向调用方抛错；首次加载与手动重试共用同一路径（并发安全） */
export async function loadLiveVirtualStats(): Promise<void> {
  if (liveVirtualStatsLoading.value) return
  liveVirtualStatsLoading.value = true
  liveVirtualStatsError.value = ''
  try {
    await fetchLiveVirtualStats()
    liveVirtualStatsLoaded.value = true
  } catch (e) {
    liveVirtualStatsError.value = errMsg(e) || '虚拟学习者统计加载失败'
  } finally {
    liveVirtualStatsLoading.value = false
  }
}

/** 手动重试入口（导出名即契约）：与首次加载完全同路径，成功后清 error、置 loaded */
export function retryLiveVirtualStats(): Promise<void> {
  return loadLiveVirtualStats()
}

/**
 * 只刷新「虚拟学习者」域（2026-10-21）：行内运行/暂停/继续/终止之后要立刻看到状态变化，
 * 而 loadLiveData 在首屏加载期间会整体跳过（liveLoading 守卫），单域刷新不受这条影响。
 */
export async function refreshLiveVirtuals(): Promise<void> {
  try {
    await fetchLiveVirtuals()
    // 单域刷新成功同样刷新域时间戳：VirtualLearners 挂载时的「早于最近一次创建」判断
    // 以它为准（virtualsStaleAfterMutation），否则每次进页都会把已新鲜的数据再拉一遍
    liveFetchAt.virtuals = Date.now()
    /* 统计一并刷新（2026-10-31 三轮评审 P1）：行内运行/暂停/继续、派生后「今日调用」
       等仿真 KPI 此前只在进页时取一次，自动驾驶在后台跑起来后读数长期停滞 */
    await fetchLiveVirtualStats()
  } catch {
    /* 单域刷新失败不打断交互：列表下一次全量刷新会补上 */
  }
}

/* M-6（2026-10-29 夜审）：卡库派生 VL 成功后，virtuals 域还停留在 boot() 的一次性快照，
   「虚拟学习者」列表挂载不重拉——新实例要手动刷新才出现，第一眼读作「创建失败」。
   变更方（CardDeriveDialog）落成即打时间戳，列表挂载时据此单域重拉一次（无轮询）。 */
const virtualsMutatedAt = ref(0)
/** 进页软 TTL：列表+KPI 快照超过这个时长，挂载时单域重拉一次。
 *  boot() 只拉列表不拉统计；页面停留期间自动驾驶仍在推进，太久不刷新会把旧 KPI 当现状。 */
const VIRTUALS_ENTRY_TTL_MS = 60_000
/** 变更方调用：虚拟学习者域刚发生过创建（列表数据从此过期） */
export function markVirtualsMutated(): void {
  virtualsMutatedAt.value = Date.now()
}
/** 列表域是否需要重拉：本次变更晚于快照，或快照已超过进页软 TTL（挂载方据此决定重拉一次） */
export function isVirtualsSnapshotStale(
  fetchedAt: number,
  mutatedAt: number,
  now: number,
  ttlMs = VIRTUALS_ENTRY_TTL_MS,
): boolean {
  const at = fetchedAt || 0
  return mutatedAt > at || now - at > ttlMs
}
export function virtualsStaleAfterMutation(): boolean {
  return isVirtualsSnapshotStale(liveFetchAt.virtuals || 0, virtualsMutatedAt.value, Date.now())
}

async function fetchLiveVirtuals(): Promise<void> {
  const res = await adminVirtualLearnersApi.getVirtualLearners({ limit: LIVE_LIST_FULL_LIMIT })
  const body = res.data?.data ?? res.data ?? {}
  const items = body.profiles || body.items || []
  liveVirtualsTotal.value = Number(body.pagination?.total ?? items.length)
  const stats = body.sessionStats as Record<string, number> | undefined
  liveVirtualSessionStats.value = {
    created: Number(stats?.created ?? 0),
    running: Number(stats?.running ?? 0),
    failed: Number(stats?.failed ?? 0),
    abandoned: Number(stats?.abandoned ?? 0),
    completed: Number(stats?.completed ?? 0),
    total: Number(stats?.total ?? liveVirtualSessionStats.value.total)
  }
  liveVirtualStaleCount.value = Number(body.staleCount ?? 0)
  // 自动驾驶全局并发（配额条：used/limit）
  const apc = body.autopilotConcurrency as Record<string, number> | undefined
  liveAutopilotConcurrency.value = {
    used: Number(apc?.used ?? 0),
    limit: Number(apc?.limit ?? 10),
    queued: Number(apc?.queued ?? 0)
  }
  // 运行统计（完成率/失败率/平均时长/卡死最长分钟）独立并行拉取，失败不影响列表。
  // P1#19：不再静默吞错——失败写入 liveVirtualStatsError 供展示层渲染「加载失败+重试」。
  void loadLiveVirtualStats()
  liveVirtuals.value = items.map((p: Record<string, unknown>) => {
    const profile = (p.profile as Record<string, unknown>) || {}
    const pool = Array.isArray(profile.storyPool) ? profile.storyPool : []
    const storyCount = Number(p.storyCount ?? pool.length ?? 0)
    // 运行中信号：后端列表接口已补 runningCount/currentStage/pausedCount；旧缓存（无字段）时由 raw.sessions 兜底推导
    const sessionSample = Array.isArray(p.sessions) ? p.sessions as Record<string, unknown>[] : []
    /* 已生成路径数：后端按 distinct learningPathId 聚合。旧缓存无该字段时，从会话样本里
       去重 learningPathId 兜底——一个故事可衍生多条路径，不能让多路径学习者被读成单路径。 */
    const pathCount = Number(
      p.pathCount ?? new Set(sessionSample.map((s) => String(s.learningPathId || '')).filter(Boolean)).size
    )
    const runningSessions = sessionSample.filter((s) => String(s.status || '') === 'running')
    const pausedFallback = sessionSample.filter((s) => {
      if (String(s.status || '') !== 'running') return false
      try {
        return JSON.parse(String(s.stageResults || '{}'))?.autopilot?.status === 'stopped'
      } catch { return false }
    })
    return {
      id: String(p.id),
      /* 显示名链与「VirtualProfile 详情」同源（2026-11-08 二次修正）：名字是「想…」诉求句时
         按诉求句派生人名，详情页（VirtualProfile.vue 同一条链）传同一句才算同一个人——
         否则从列表点进详情就改名。学习者卡库（VirtualLearnerCards / CardDetailPage）面向卡池、
         标题读内容句，走 cardDisplayTitle；实测卡库（frontier-*）与实例（vl-*）的 profileId
         零重叠，是两批数据行，不承诺同名同色（见 cardDisplay.ts syntheticPersonaName 注释）。
         2026-11-08：合成卡把「学习诉求」写进了 nickname（400 张全是「想解决…/想搞懂…」），
         整列表读作「想解决2024新《公司法》认缴制」。诉求句不是人名，改按诉求句派生稳定人名；
         预置卡 / 自建卡的真人名原样保留。 */
      name: personaDisplayName(
        String(
          (profile.personaSeed as Record<string, unknown> | undefined)?.nickname
          || profile.nickname
          || profile.name
          || profile.nameHint
          || p.userName
          || p.id
        )
      ),
      goal: String(p.learningGoal || '未设置目标'),
      /* 长期倾向没填时，列表不空着也不写「未设置目标」：首个故事名更能回答
         「这个人准备学什么」（2026-12-01 走查）。 */
      firstStoryTitle: String(p.firstStoryTitle || (pool[0] as Record<string, unknown> | undefined)?.title || ''),
      level: String(p.knowledgeLevel || ''),
      story: String(profile.background || profile.corePersonality || p.notes || ''),
      sessions: Number(p.sessionCount || (p._count as Record<string, number>)?.sessions || 0),
      storyCount,
      pathCount,
      // 中间项都是 number（永不为 nullish），无需再接 ?? 0；ESLint 9 的 no-constant-binary-expression 会报错
      runningCount: Number(p.runningCount ?? (runningSessions.length - pausedFallback.length)),
      pausedCount: Number(p.pausedCount ?? pausedFallback.length),

      failedCount: Number(p.failedCount ?? 0),
      abandonedCount: Number(p.abandonedCount ?? 0),
      stalledCount: Number(p.stalledCount ?? 0),
      /* 2026-10-31 五轮评审 P8：活跃会话自动驾驶最后一次错误（如僵尸会话自动回收）
         透传到列表「异常」列——座舱日志已报错而列表异常列为 — 的断链在此接上 */
      /* 2026-10-31 五轮评审 P8：直接读后端列表新字段 activeError（会话样本已瘦身、
         不含 stageResults，前端不能从样本二次解析；进程重启中断在后端已按预期态过滤） */
      activeError: typeof p.activeError === 'string' ? p.activeError : null,
      runningSessionIds: (Array.isArray(p.runningSessionIds) ? p.runningSessionIds : runningSessions.map((s) => String(s.id)))
        .map(String)
        .filter(Boolean),
      pausedSessionIds: (Array.isArray(p.pausedSessionIds) ? p.pausedSessionIds : pausedFallback.map((s) => String(s.id)))
        .map(String)
        .filter(Boolean),
      currentStage: String(p.currentStage ?? runningSessions[0]?.currentStage ?? sessionSample[0]?.currentStage ?? '') || null,
      createdAt: String(p.createdAt || ''),
      /* 清理向导（2026-10-10）的保留名单按画像 tag 匹配（persona id / cohort key 即 tag），透传不解析 */
      tags: (Array.isArray(p.tags) ? p.tags : []).map(String),
      stageProgress: (p.stageProgress as LiveVirtual['stageProgress']) || null,
      activeRuns: Array.isArray(p.activeRuns)
        ? (p.activeRuns as LiveVirtualRun[]).map((r) => ({
            sessionId: String(r.sessionId),
            pathId: r.pathId ? String(r.pathId) : null,
            pathTitle: r.pathTitle ? String(r.pathTitle) : null,
            state: r.state === 'paused' ? 'paused' : 'running',
            currentStage: r.currentStage ? String(r.currentStage) : null,
            goalReady: !!r.goalReady,
            pathReady: !!r.pathReady,
            learnStarted: !!r.learnStarted,
            taskDone: Number(r.taskDone) || 0,
            taskTotal: Number(r.taskTotal) || 0,
            stalled: !!r.stalled,
          }))
        : [],
      activeRunTotal: Number(p.activeRunTotal ?? 0),
      /* 历史摘要：按路径归并（旧后端不返回时留空，前端回落到单条 stageProgress） */
      recentRuns: Array.isArray(p.recentRuns)
        ? (p.recentRuns as LiveVirtualRecentRun[]).map((r) => ({
            sessionId: String(r.sessionId),
            pathId: r.pathId ? String(r.pathId) : null,
            pathTitle: r.pathTitle ? String(r.pathTitle) : null,
            status: r.status ? String(r.status) : null,
            currentStage: r.currentStage ? String(r.currentStage) : null,
            updatedAt: r.updatedAt ? String(r.updatedAt) : null,
            goalReady: !!r.goalReady,
            pathReady: !!r.pathReady,
            learnStarted: !!r.learnStarted,
            taskDone: Number(r.taskDone) || 0,
            taskTotal: Number(r.taskTotal) || 0,
          }))
        : [],
      recentRunTotal: Number(p.recentRunTotal ?? 0),
      raw: p
    }
  })
}

/**
 * 创建虚拟学习者：返回新样本 id。
 * 「创建」与「列表刷新」错误分离——创建成功但刷新失败时返回 null 而非抛错，
 * 避免调用方误报「创建失败」（创建成功却不导航/不提示刷新问题）。
 */
export async function liveCreateVirtual(data: {
  name: string
  /** 可选长期倾向；真正的当次学习需求来自故事 goalSeed */
  goal?: string
  story: string
  personaSeed?: Record<string, unknown>
  /** 批次备注（可选）：写入 notes 字段便于识别 */
  note?: string
}): Promise<string | null> {
  // personaSeed 存在时展开为完整画像（含 learningStyle 等故事生成必需字段）
  const profile: Record<string, unknown> = data.personaSeed
    ? { ...data.personaSeed, background: data.story || data.personaSeed.background }
    : { background: data.story }
  // A1：traits 是独立列，模拟器只读列；别只把它留在 profile JSON 里（否则所有人同一腔调）。
  const traitsRaw = data.personaSeed?.personalityTraits
  const personalityTraits = traitsRaw && typeof traitsRaw === 'object'
    ? traitsRaw as {
        verbosity?: string
        enthusiasm?: string
        confusionStyle?: string
        patience?: string
        questionStyle?: string
        emotionalRange?: string
      }
    : undefined
  const res = await adminVirtualLearnersApi.createVirtualLearner({
    name: data.name,
    learningGoal: (data.goal || '').trim(),
    notes: data.note?.trim() ? `${data.note.trim()} · ${data.story}` : data.story,
    profile,
    ...(personalityTraits ? { personalityTraits } : {})
  })
  const created = res.data?.data ?? res.data ?? {}
  const createdId = String(
    created.id || created.profileId || created.userId || created.virtualLearnerId || ''
  )
  try {
    await fetchLiveVirtuals()
  } catch {
    // 创建已成功：列表刷新失败不抛错，返回创建响应的 id（无则 null）
    return createdId || null
  }
  return createdId || String(liveVirtuals.value[0]?.id || '') || null
}

export async function liveDeleteVirtual(id: string): Promise<void> {
  await adminVirtualLearnersApi.deleteVirtualLearner(id)
  liveVirtuals.value = liveVirtuals.value.filter((v) => v.id !== id)
  /* 总数同步减一（2026-12-12 点击走查）：此前只摘列表，卡头仍写「共 7 位 · 载入 6 位」，
     删除后要等下次刷新才对上。分页 total 与本地列表是同一份服务端口径。 */
  if (liveVirtualsTotal.value > 0) liveVirtualsTotal.value -= 1
}

export async function liveGetVirtualDetail(id: string): Promise<Record<string, unknown>> {
  const res = await adminVirtualLearnersApi.getVirtualLearner(id)
  return res.data?.data ?? res.data ?? {}
}

/* 模块内部共享（供 loader 等兄弟模块 import；不属于拆分前 live.ts 的公开导出面） */
export { fetchLiveVirtuals, fetchLiveVirtualStats }
