/**
 * live 数据层 · 用户与学习者模型
 * 账号列表/变更、学习者快照、记忆痕迹、学习证据与预测校准。
 * 拆分自 views/admin/live.ts（Phase 3.1.2），仅做物理迁移，行为不变。
 */
import { ref } from 'vue'
import { adminUsersApi, adminLearnerModelsApi, adminMemoryTracesApi } from '@/api/adminApi'
import { errMsg, LIVE_LIST_FULL_LIMIT } from './core'

/* ================= 用户 ================= */
export interface LiveUser {
  id: string
  name: string
  email: string
  isAdmin: boolean
  /** 数据隔离标记（includeTest=true 时供前端灰标） */
  isVirtualLearner: boolean
  isTestAccount: boolean
  xp: number
  currentLevel: string
  lastLoginAt: string | null
  createdAt: string
  paths: number
  sessions: number
}

export const liveUsers = ref<LiveUser[]>([])

/** 后端用户总数（分页 total；前端全量加载，仅超 LIVE_LIST_FULL_LIMIT 时截断，用于截断提示） */
export const liveUsersTotal = ref(0)

/** 账号列表 = 全部非虚拟账号（2026-10-21 用户拍板「没有测试，测试只是备注」）：
 *  虚拟学习者归自己的域不进本页；测试/审计账号照常列出、行内带备注，不再有视角开关。 */
async function fetchLiveUsers(): Promise<void> {
  const res = await adminUsersApi.getUsers({ limit: LIVE_LIST_FULL_LIMIT })
  const body = res.data?.data ?? res.data ?? {}
  const items = body.users || body.items || []
  liveUsersTotal.value = Number(body.pagination?.total || items.length)
  liveUsers.value = items.map((u: Record<string, unknown>) => ({
    id: String(u.id),
    name: String(u.name || u.email || u.id),
    email: String(u.email || ''),
    isAdmin: !!u.isAdmin,
    isVirtualLearner: !!u.isVirtualLearner,
    isTestAccount: !!u.isTestAccount,
    xp: Number(u.xp || 0),
    currentLevel: String(u.currentLevel || ''),
    lastLoginAt: (u.lastLoginAt as string) || null,
    createdAt: String(u.createdAt || ''),
    paths: Number((u._count as Record<string, number>)?.learning_paths || 0),
    sessions: Number((u._count as Record<string, number>)?.teaching_sessions || 0)
  }))
}

/** 账号域重拉（口径切换退役后只剩显式刷新：创建/恢复/删除后用） */
export async function refreshLiveUsers(): Promise<void> {
  await fetchLiveUsers()
}

/** 学习者域重拉（批量重算后用） */
export async function refreshLiveLearners(): Promise<void> {
  await fetchLiveLearners()
}

export async function liveCreateUser(data: { name: string; email: string; password: string; admin: boolean }): Promise<void> {
  await adminUsersApi.createUser({
    name: data.name,
    email: data.email,
    password: data.password,
    isAdmin: data.admin,
    role: data.admin ? 'admin' : 'user'
  })
  /* 写已成功即成功收口：列表刷新失败不能反过来把「创建成功」报成创建失败 */
  try {
    await fetchLiveUsers()
  } catch {
    /* 下一次列表加载/顶栏刷新会自然补齐 */
  }
}

export async function liveDeleteUser(id: string): Promise<void> {
  await adminUsersApi.deleteUser(id)
  liveUsers.value = liveUsers.value.filter((u) => u.id !== id)
}

export async function liveSetUserRole(id: string, admin: boolean): Promise<void> {
  await adminUsersApi.updateUserRole(id, admin ? 'admin' : 'user')
  const u = liveUsers.value.find((x) => x.id === id)
  if (u) u.isAdmin = admin
}

export async function liveGetUserDetail(id: string): Promise<Record<string, unknown>> {
  const res = await adminUsersApi.getUser(id)
  return res.data?.data ?? res.data ?? {}
}

/* ================= 学习者模型 ================= */
export interface LiveLearner {
  userId: string
  name: string
  email: string
  /** 虚拟学习者（审核 #11：后端回传 users.isVirtualLearner，与 Users.vue 同源；
      旧响应无此字段时由邮箱前缀兜底） */
  isVirtualLearner?: boolean
  /** 测试/虚拟账号标记（后端命名约定识别；excludeTest=true 时恒为 false） */
  isTestAccount?: boolean
  pathId?: string
  pathTitle: string | null
  /** 在学路径总数（后端 activePathCount；列表只展示最近更新的一条） */
  activePathCount?: number | null
  /** 无 active 路径时的兜底路径（已下线 / 已完成 / 生成失败等）；active 路径存在时为 null。
     含历史完成进度（completedTasks / totalTasks），绝不参与快照锚点。 */
  fallbackPath?: { status: string; completedTasks: number; totalTasks: number } | null
  currentTask: string | null
  currentMilestone: string | null
  trend: 'up' | 'down' | 'flat'
  fatigue: string
  /** 快照置信度；缺省为 undefined（「无快照/证据不足」）而非 0——0 是「真测得 0 分」，两者必须可区分 */
  confidence: number | undefined
  /** 快照重建时刻（排查用） */
  generatedAt: string
  /** 学习证据最后变化的时刻（课堂/目标/任务等）；未开始学习为 null */
  dataUpdatedAt?: string | null
  struggling: string[]
  fragile: string[]
}

export const liveLearners = ref<LiveLearner[]>([])
/** 学习者域总数（后端分页 total；前端拉取窗口 limit 500 → 2000——
 *  2026-10-10 用户反馈「有多少加载多少」，842 账号不再被 500 截断） */
export const liveLearnersTotal = ref<number | null>(null)

/**
 * 学习者列表「排除测试账号」口径（2026-12-05 学习状态页开关）。
 *
 * 为什么要做成模块级状态而不是页面局部 ref：liveLearners 是跨页共享域
 * （学习状态列表、学习者详情的深链回退都读它）。如果只让列表页过滤，
 * 详情页从 URL 直开一个测试账号时会因「列表行不存在」而少一层兜底。
 * 这里统一收发：开关只影响列表口径，详情页仍能按 id 直查（后端 includeTest 默认）。
 *
 * dev.db 实测（2026-12-05）：非虚拟 81 个账号里 63 个是测试账号，
 * 不过滤时「平均掌握度」被压到 18%——那不是一个能用来做运营判断的数。
 */
/** 学习状态页的数据范围（2026-12-05 三档化）：real 默认 / test / all。
    替换原来那枚布尔「排除测试账号」——同一颗开关在别处已统一为三段器。 */
export const liveLearnersScope = ref<'real' | 'test' | 'all'>('real')

/** 学习状态页的范围切换：写入共享口径并立即重拉（列表与 KPI 同源）。 */
export async function setLiveLearnersScope(v: 'real' | 'test' | 'all'): Promise<void> {
  if (liveLearnersScope.value === v) return
  liveLearnersScope.value = v
  await fetchLiveLearners()
}

function mapTrend(t?: string): 'up' | 'down' | 'flat' {
  if (t === 'improving' || t === 'up') return 'up'
  if (t === 'declining' || t === 'down') return 'down'
  return 'flat'
}

function mapFatigue(f?: string): string {
  return f === 'high' ? '高' : f === 'medium' ? '中' : '低'
}

async function fetchLiveLearners(): Promise<void> {
  // 口径随页头三段器走（2026-12-05）。虚拟学习者始终不进教学组——
  // 它的学习数据在虚拟学习者详情「学习详情 →」里看
  const res = await adminLearnerModelsApi.list({ limit: 2000, scope: liveLearnersScope.value })
  const body = res.data?.data ?? res.data ?? {}
  const items = body.items || []
  // P1#16 数据层：接住分页 total（此前被丢弃，KPI 只能显示「已加载 N」）
  const total = Number((body.pagination as Record<string, unknown> | undefined)?.total ?? body.total)
  liveLearnersTotal.value = Number.isFinite(total) && total > 0 ? total : null
  liveLearners.value = items.map((m: Record<string, unknown>) => ({
    userId: String(m.userId),
    name: String(m.userName || m.userId),
    email: String(m.email || ''),
    isVirtualLearner: !!m.isVirtualLearner,
    isTestAccount: !!m.isTestAccount,
    pathId: (m.pathId as string) || undefined,
    pathTitle: (m.pathTitle as string) || null,
    activePathCount: typeof m.activePathCount === 'number' ? m.activePathCount : null,
    fallbackPath: m.fallbackPath
      ? (m.fallbackPath as { status: string; completedTasks: number; totalTasks: number })
      : null,
    currentTask: (m.currentTask as string) || null,
    currentMilestone: (m.currentMilestone as string) || null,
    trend: mapTrend(m.recentTrend as string),
    fatigue: mapFatigue(m.fatigueRisk as string),
    confidence: m.confidence == null ? undefined : Number(m.confidence),
    generatedAt: String(m.generatedAt || ''),
    /* 三态：字符串＝有证据；null＝后端明确说没有；undefined＝旧后端没有该字段（前端回退 generatedAt） */
    dataUpdatedAt: m.dataUpdatedAt === undefined ? undefined : (m.dataUpdatedAt ? String(m.dataUpdatedAt) : null),
    struggling: (m.strugglingConcepts as string[]) || [],
    fragile: (m.fragileConcepts as string[]) || []
  }))
}

export async function liveRecomputeLearner(userId: string, pathId?: string): Promise<void> {
  await adminLearnerModelsApi.recompute(userId, pathId ? { pathId } : undefined)
  /* 写已成功即成功收口：列表刷新失败不能反过来把「重算成功」报成重算失败 */
  try {
    await fetchLiveLearners()
  } catch {
    /* 下一次列表加载/顶栏刷新会自然补齐 */
  }
}

export async function liveGetLearnerDetail(userId: string, pathId?: string, includeTest?: boolean): Promise<Record<string, unknown>> {
  const res = await adminLearnerModelsApi.getDetail(userId, {
    ...(pathId ? { pathId } : {}),
    ...(includeTest ? { includeTest: true } : {}),
  })
  return res.data?.data ?? res.data ?? {}
}

/** 记忆痕迹（含 FSRS 记忆保持率 retrievability）：管理后台观察复习调度状态 */
export interface MemoryTraceRow {
  conceptKey: string
  label: string | null
  masteryScore: number
  stability: string
  extractionCount: number
  lastSeenAt: string | null
  fsrsStability: number | null
  fsrsDifficulty: number | null
  ktMasteryEma: number | null
  dueAt: string | null
  retrievability: number | null
  updatedAt: string
}

export async function liveGetMemoryTraces(params?: { userId?: string; limit?: number; includeVirtual?: boolean }): Promise<MemoryTraceRow[]> {
  const res = await adminMemoryTracesApi.list({ limit: 50, ...(params || {}) })
  const body = res.data?.data ?? res.data ?? {}
  return Array.isArray(body.rows) ? body.rows : (Array.isArray(body) ? body : [])
}

/** 压力趋势点：learning_metrics 历史（与用户侧 /state/trends 同源） */
export interface LoadCurvePoint {
  date: string
  lss: number | null
  ktl: number | null
  lf: number | null
  lsb: number | null
}

export interface CalibrationDetailItem {
  type: string
  /** 判分预测 / 复习评分 / 难度调整（2026-12-06 证据页改表：按类型分列渲染） */
  kind?: 'checkpoint' | 'review' | 'difficulty'
  detail: string
  predictedPct?: number | null
  predictionSource?: string | null
  passed?: boolean | null
  direction?: string | null
  baseline?: number | null
  adjusted?: number | null
  applied?: boolean | null
  rating?: string | null
  masteryPct?: number | null
  rationale?: string | null
  reasons?: string[]
  sessionId?: string
  taskId?: string
  conceptKey?: string
  /** 概念的人类可读名（payload.conceptName）；复习记录没有，落回 conceptKey */
  conceptName?: string
  happenedAt: string
}

export async function liveGetLearnerEvidence(userId: string, pathId?: string, includeTest?: boolean): Promise<{
  items: Record<string, unknown>[]
  domain: Record<string, unknown>[]
  loadCurve: LoadCurvePoint[]
  calibrationDetails: CalibrationDetailItem[]
}> {
  const res = await adminLearnerModelsApi.getEvidence(userId, {
    limit: 20,
    ...(pathId ? { pathId } : {}),
    ...(includeTest ? { includeTest: true } : {}),
  })
  const body = res.data?.data ?? res.data ?? {}
  if (Array.isArray(body)) return { items: body, domain: [], loadCurve: [], calibrationDetails: [] as CalibrationDetailItem[] }
  const items = Array.isArray(body.items) ? body.items : (Array.isArray(body.evidence) ? body.evidence : [])
  const domain = Array.isArray(body.domain) ? body.domain : []
  const loadCurve = Array.isArray(body.loadCurve) ? body.loadCurve : []
  const calibrationDetails = Array.isArray(body.calibrationDetails) ? body.calibrationDetails : []
  return { items, domain, loadCurve, calibrationDetails }
}

/** 证据原始字段：后端 LearnerRecentEvidence（type/taskId/sessionId/conceptKeys/signal/score/happenedAt）+
 *  domain 证据（learner_evidence 表 goal/path 类型，detail 为 payload 摘要） */
export interface LearnerEvidenceRaw {
  type?: string
  kind?: string
  taskId?: string
  sessionId?: string
  conceptKeys?: unknown
  signal?: string
  score?: number
  happenedAt?: string
  createdAt?: string
  detail?: string
}

/** 学习者预测校准数据（实证命中率 + 最近预测） */
export interface PredictionCalibration {
  /** 读取失败标记（2026-11-22 外部评审 P2.2）：失败不再伪装成 null（零样本隐身），卡片显式报错可重试 */
  loadError?: string
  stats: {
    total: number
    /** 命中条数（与 total 一起下发，KPI 显示「命中/样本」，不再拿 n 冒充分子） */
    stallHits: number
    toneHits: number
    stallHitRate: number | null
    toneHitRate: number | null
    calibration: Array<{ range: string; min: number; max: number; n: number; hard: number; hardRate: number | null }>
  }
  recent: Array<{
    id: string
    taskId?: string
    /** 任务标题（后端按 taskId 联表补齐；历史/已删任务缺失时前端回落短 ID） */
    taskTitle?: string | null
    stallRisk: number
    predictedTone: string
    suggestedDepth: string
    focusConcepts: string[]
    rationale: string
    outcome?: string | null
    createdAt: string
    outcomeAt?: string | null
  }>
}

export async function liveGetLearnerPredictions(userId: string, includeTest?: boolean): Promise<PredictionCalibration | null> {
  const emptyStats = { total: 0, stallHits: 0, toneHits: 0, stallHitRate: null, toneHitRate: null, calibration: [] }
  try {
    const res = await adminLearnerModelsApi.getPredictions(userId, includeTest ? { includeTest: true } : undefined)
    const body = res.data?.data ?? res.data ?? {}
    return {
      stats: body.stats ?? emptyStats,
      recent: Array.isArray(body.recent) ? body.recent : [],
    }
  } catch (e) {
    // 失败不再归 null：带 loadError 的对象让卡片走显式报错态，而不是和「零样本」一起隐身
    return { stats: emptyStats, recent: [], loadError: errMsg(e) }
  }
}

/* 模块内部共享（供 loader 等兄弟模块 import；不属于拆分前 live.ts 的公开导出面） */
export { fetchLiveUsers, fetchLiveLearners }
