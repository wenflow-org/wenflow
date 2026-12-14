/**
 * live 数据层 · 平台（注册开关 / 公告 / 运营待办 / 健康 / 侧栏角标）
 * 注册设置、平台公告 CRUD、运营待办与健康异常读数，以及导航徽章派生。
 * 拆分自 views/admin/live.ts（Phase 3.1.2），仅做物理迁移，行为不变。
 */
import { computed, ref } from 'vue'
import {
  adminPlatformSettingsApi,
  adminAnnouncementsApi,
  adminFeedbackApi,
  adminLearningContentApi,
  adminHealthCenterApi
} from '@/api/adminApi'
import { liveSpans } from '../store'
import { liveExecWeekStats } from './overview'
import { liveVirtualRunStats } from './virtuals'

/* ================= 平台注册开关 ================= */
export const registrationEnabled = ref<boolean | null>(null)
/** 单 IP 每日注册配额开关（Admin 后台热控；null=未加载） */
export const registerIpQuotaEnabled = ref<boolean | null>(null)
/** 开启后的每日限额（1-100；null=未加载） */
export const registerIpDailyQuota = ref<number | null>(null)

export async function fetchRegistrationSetting(): Promise<void> {
  const res = await adminPlatformSettingsApi.getRegistrationSetting()
  const d = res.data?.data ?? {}
  registrationEnabled.value = d.registrationEnabled !== false
  registerIpQuotaEnabled.value = d.registerIpQuotaEnabled !== undefined ? d.registerIpQuotaEnabled === true : null
  registerIpDailyQuota.value = d.registerIpDailyQuota ?? null
}

export async function updateRegistrationSetting(enabled: boolean): Promise<void> {
  await adminPlatformSettingsApi.updateRegistrationSetting({ registrationEnabled: enabled })
  registrationEnabled.value = enabled
}

/** 更新单 IP 每日注册配额设置（开关 + 限额） */
export async function updateRegisterIpQuotaSetting(enabled: boolean, quota: number): Promise<void> {
  const res = await adminPlatformSettingsApi.updateRegistrationSetting({
    registerIpQuotaEnabled: enabled,
    registerIpDailyQuota: quota
  })
  const d = res.data?.data ?? {}
  registerIpQuotaEnabled.value = d.registerIpQuotaEnabled === true
  registerIpDailyQuota.value = d.registerIpDailyQuota ?? null
}

/* ================= 平台公告 ================= */
export type AnnouncementAudience = 'all' | 'learner' | 'admin'

export interface LiveAnnouncement {
  id: string
  title: string
  body: string
  severity: 'info' | 'warning' | 'critical'
  status: 'draft' | 'published' | 'archived'
  /** 受众（2026-11-26）：运维/巡检公告落 admin，不出现在学习者顶部横幅 */
  audience: AnnouncementAudience
  publishedAt: string | null
  expiresAt: string | null
  createdBy: string | null
  createdAt: string
}

export const liveAnnouncements = ref<LiveAnnouncement[]>([])

/**
 * 运营待办两域读数（反馈 / 失败路径）：侧栏「运营中心」角标的数据源。
 *
 * 2026-11-01 外部评审：角标原先是「已发布公告数」——发得越多角标越大，而落地页顶部
 * 读数带写「待处理反馈 3」，同屏两个数各说各话，且角标语义（数据量）被读成了待办量。
 * 改为与运营中心页级读数带同口径的域之和（草稿公告由 liveAnnouncements 补），
 * 全 0 时角标不挂（「没有要处理的」不需要一个 0 占着导航）。
 *
 * 2026-12-11 走查：死信不再计入本角标，也从本聚合里移除。健康中心的
 * runtime-outbox-dead 检查项已经把 deadCount 计入 health.abnormal，处置卡也在健康中心；
 * 运营中心自 2026-12-05 撤掉页级读数带后没有任何死信落点——再挂进运营角标，
 * 用户点进运营中心只会看到「1」却找不到对应的那 1 条，唯一去处仍是健康中心。
 */
export const liveOpsPending = ref<{ feedback: number; paths: number; loaded: boolean }>({
  feedback: 0,
  paths: 0,
  loaded: false
})

/** 两域计数并行拉取：任一端点失败只让对应域保持原值，两域全失败才向上抛（角标整体不可信） */
async function fetchLiveOpsPending(): Promise<void> {
  const [fr, sr] = await Promise.allSettled([
    adminFeedbackApi.list({ limit: 1, status: 'new' }),
    adminLearningContentApi.getStats()
  ])
  const next = { ...liveOpsPending.value }
  if (fr.status === 'fulfilled') {
    // 信封 { success, data: [...], pagination: { total } }：total 与 data 平级（同 OpsHub 口径）
    const body = (fr.value.data ?? {}) as { pagination?: { total?: number } }
    next.feedback = Number(body.pagination?.total ?? 0)
  }
  if (sr.status === 'fulfilled') {
    const s = (sr.value.data?.data ?? sr.value.data) as { byStatus?: { failed?: number } } | null
    next.paths = Number(s?.byStatus?.failed ?? 0)
  }
  const anyOk = [fr, sr].some((r) => r.status === 'fulfilled')
  liveOpsPending.value = { ...next, loaded: anyOk }
  if (!anyOk && fr.status === 'rejected') throw fr.reason
}

/**
 * 运营中心页自己也在拉这两个域（页签角标要实时值）：拉到后回写共享读数，
 * 免得侧栏角标要点两次刷新才跟上页内数字。传 null 表示该域本轮失败、保留旧值。
 */
export function setLiveOpsPendingCounts(part: Partial<{ feedback: number | null; paths: number | null }>): void {
  const next = { ...liveOpsPending.value }
  if (part.feedback != null) next.feedback = part.feedback
  if (part.paths != null) next.paths = part.paths
  liveOpsPending.value = { ...next, loaded: true }
}

/** 健康中心异常项数（error / warn，不含 info）：侧栏角标唯一来源；null = 未读到，不显示 0。 */
export const liveHealthAbnormal = ref<number | null>(null)

async function fetchLiveHealthAbnormal(): Promise<void> {
  const res = await adminHealthCenterApi.getSummary()
  const body = (res.data?.data ?? res.data) as { health?: { abnormal?: number } } | null
  const n = Number(body?.health?.abnormal)
  if (Number.isFinite(n)) liveHealthAbnormal.value = Math.max(0, n)
}

/** 侧栏导航徽章：只保留动态异常（待办 / 健康异常 / 近 7 天失败），0 与未读数不挂。 */
export const liveNavBadges = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {}
  // 运营中心角标 = 待办件数（反馈 / 失败路径 / 草稿公告）。死信不计入：它归健康中心，
  // 且已由 runtime-outbox-dead 计入 health.abnormal（2026-12-11 走查，见 liveOpsPending 注释）。
  const drafts = liveAnnouncements.value.filter((a) => a.status === 'draft').length
  const p = liveOpsPending.value
  const pending = p.feedback + p.paths + drafts
  if (pending > 0) out['ops-hub'] = String(pending)
  // 健康异常：health.abnormal（error/warn，不含 info）。null = 未读到，不冒充 0。
  const healthAbnormal = liveHealthAbnormal.value
  if (healthAbnormal != null && healthAbnormal > 0) out['health-center'] = String(healthAbnormal)
  // 事故信号：近 7 天失败数（>0 时侧栏亮红）。2026-10-28 数据审计 P1：用后端全量
  // stats.error（与角标落地页 ?range=week&status=err 的「失败（N）」同源）；旧后端
  // 无 stats 时回退 200 行采样（Shell 的 title 会如实标注）。
  // 2026-11-08 口径：失败 = 未成功（error + timeout）——落地页的「仅失败」发 status=failed，
  // 只数 error 会让角标比落地页少一批超时行。
  const bootStats = liveExecWeekStats.value
  const bootFailed = bootStats ? Number(bootStats.error || 0) + Number(bootStats.timeout || 0) : NaN
  const failed = Number.isFinite(bootFailed) && bootFailed > 0
    ? bootFailed
    : (liveSpans.value || []).filter((s) => s.status !== 'ok').length
  if (failed > 0) out['execution-logs'] = String(failed)
  return out
})

/** 实时运行态（绿点）：虚拟学习者当前有会话在跑时才亮，不显示总数。 */
export const liveNavDots = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {}
  const running = Number(liveVirtualRunStats.value.running || 0)
  if (running > 0) out['virtual-learners'] = String(running)
  return out
})

/** 浅红异常角标场景（待办 / 健康 / 失败），与绿色运行点区分。 */
export const exceptionNavBadges = new Set(['ops-hub', 'health-center', 'execution-logs'])
/** 历史报警集合：执行日志现由 exceptionNavBadges 统一控制浅红；保留导出供兼容。 */
export const alarmNavBadges = new Set(['execution-logs'])

async function fetchLiveAnnouncements(): Promise<void> {
  const res = await adminAnnouncementsApi.list()
  const body = res.data?.data ?? res.data ?? {}
  const items = body.items || []
  liveAnnouncements.value = items.map((a: Record<string, unknown>) => ({
    id: String(a.id),
    title: String(a.title || ''),
    body: String(a.body || ''),
    severity: (a.severity as LiveAnnouncement['severity']) || 'info',
    status: (a.status as LiveAnnouncement['status']) || 'draft',
    audience: (a.audience as AnnouncementAudience) || 'all',
    publishedAt: (a.publishedAt as string) || null,
    expiresAt: (a.expiresAt as string) || null,
    createdBy: (a.createdBy as string) || null,
    createdAt: String(a.createdAt || '')
  }))
}

export async function liveCreateAnnouncement(data: {
  title: string
  body: string
  severity: string
  audience?: AnnouncementAudience
  expiresAt?: string | null
  publishNow: boolean
}): Promise<void> {
  await adminAnnouncementsApi.create(data as unknown as Record<string, unknown>)
  await fetchLiveAnnouncements()
}

export async function liveUpdateAnnouncement(
  id: string,
  data: { title: string; body: string; severity: string; audience?: AnnouncementAudience; expiresAt?: string | null }
): Promise<void> {
  await adminAnnouncementsApi.update(id, data as unknown as Record<string, unknown>)
  await fetchLiveAnnouncements()
}

export async function livePublishAnnouncement(id: string): Promise<void> {
  await adminAnnouncementsApi.publish(id)
  await fetchLiveAnnouncements()
}

export async function liveArchiveAnnouncement(id: string): Promise<void> {
  await adminAnnouncementsApi.archive(id)
  await fetchLiveAnnouncements()
}

export async function liveDeleteAnnouncement(id: string): Promise<void> {
  await adminAnnouncementsApi.remove(id)
  liveAnnouncements.value = liveAnnouncements.value.filter((a) => a.id !== id)
}

/* 模块内部共享（供 loader 等兄弟模块 import；不属于拆分前 live.ts 的公开导出面） */
export { fetchLiveAnnouncements, fetchLiveOpsPending, fetchLiveHealthAbnormal }
