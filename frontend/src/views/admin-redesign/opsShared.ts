/**
 * 运营组共享（工作台 / 内容管理 / 公告之间复用的纯映射与计数逻辑）：
 * - announcementCounts：公告三态计数（工作台待办/状态条、侧栏徽章共用同一份 live 数据口径）
 * - segmentPct：状态面板比例条（路径四态 / 公告三态同一套 ≥2% 保底算法）
 * - PATH_STATUS_*：学习路径状态 文案/徽章 唯一映射（内容管理页使用）
 */
import { computed } from 'vue'
import { liveAnnouncements, timeAgo } from './live'
import { statusText as globalStatusText } from './statusText'

export interface AnnouncementCounts {
  rows: number
  published: number
  draft: number
  archived: number
}

/** 公告三态计数：只读 liveAnnouncements（live 层加载 + TTL 缓存，页面不重复拉取） */
export const announcementCounts = computed<AnnouncementCounts>(() => {
  const list = liveAnnouncements.value
  const by = (s: string) => list.filter((a) => a.status === s).length
  return { rows: list.length, published: by('published'), draft: by('draft'), archived: by('archived') }
})

/** 状态面板比例条：零值不占宽，非零保底 2% 可见 */
export function segmentPct<T extends { count: number }>(defs: T[]): Array<T & { pct: string }> {
  const total = defs.reduce((n, d) => n + d.count, 0)
  return defs.map((d) => ({
    ...d,
    pct: total > 0 && d.count > 0 ? `${Math.max(2, Math.round((d.count / total) * 100))}%` : '0%'
  }))
}

/* 学习路径状态：文案 + 徽章（唯一映射，勿在页面内重复定义） */
export const PATH_STATUS_TEXT: Record<string, string> = {
  active: '学习中',
  completed: '已完成',
  failed: '生成失败',
  archived: '已下线'
}
/* 状态语义色（2026-12-05 五页降噪）：只有「需人工介入」的异常才给色。
   原实现 active='ok'（学习中亮绿实心）、completed='info'（亮蓝实心），
   整列「学习中」连排亮绿块，把这一页读成了一张成绩单；真正失败的路径反而被淹没。
   现在常态一律中性软标，失败保留红。 */
export const PATH_STATUS_BADGE: Record<string, string> = {
  active: 'mk-badge--muted',
  completed: 'mk-badge--muted',
  failed: 'mk-badge--bad',
  archived: 'mk-badge--muted',
  abandoned: 'mk-badge--muted'
}
/* 路径域文案优先（active 在路径域是「学习中」，与全局字典的「进行中」不同），
   表里没有的落回全局字典 —— 全局还有 abandoned/stopped 等取值，直接回退原始英文
   会把未本地化的枚举漏进中文界面（走查发现状态列出现裸 abandoned）。 */
export const statusText = (s: string) => PATH_STATUS_TEXT[s] || globalStatusText(s)
export const statusBadge = (s: string) => PATH_STATUS_BADGE[s] || 'mk-badge--muted'

/* 生成停滞判定（内容管理页/详情页共用）：active 且 updatedAt 超过阈值 → 需关注（可「重试生成」补齐）。
   24h 口径：跑批 cohort 每日推进理应日更；真实用户数日不学属正常，只提示不强判死。 */
export const PATH_STALL_HOURS = 24

export function isPathStalled(status: string, updatedAt: string | Date | number, now: number = Date.now()): boolean {
  if (status !== 'active') return false
  const t = typeof updatedAt === 'string' || typeof updatedAt === 'number' ? new Date(updatedAt).getTime() : updatedAt.getTime()
  if (!Number.isFinite(t)) return false
  return now - t > PATH_STALL_HOURS * 3600_000
}

/* ---------- 四读数出处（LSS/KTL/LF/LSB 在两个详情页各有一套来源） ----------
   读数的 label/参考带/色调在 @/utils/learnerMetrics；来源标注只在管理端有意义，故放这里。 */

/** 读数来源两分：学习者级聚合快照 vs 单次会话的运行时快照。 */
export type LoadCaliber = 'aggregate' | 'session-snapshot'

export interface LoadCaliberNote {
  /** 可见短标（进卡头 mk-card__meta） */
  label: string
  /** 悬停长释：说清来源与「为什么另一页的数字不一样」 */
  title: string
}

export function loadCaliber(kind: LoadCaliber, at?: string | null): LoadCaliberNote {
  const hasStamp = !!at && !Number.isNaN(new Date(at).getTime())
  const stamp = hasStamp ? timeAgo(at) : ''
  const stampLine = hasStamp ? `\n取样时刻：${stamp}。` : ''
  if (kind === 'aggregate') {
    return {
      label: hasStamp ? `全部路径汇总 · 取样 ${stamp}` : '全部路径汇总',
      title:
        '四项状态指标按该学习者的全部路径汇总，并计入当日课量带来的疲劳，不是某一次会话的读数。' +
        `${stampLine}\n同一账号在「虚拟学习者档案」页看到的同名读数取自单次会话，两处来源不同，数值本就不相等。`,
    }
  }
  return {
    label: hasStamp ? `单次会话 · 取样 ${stamp}` : '单次会话',
    title:
      '四项状态指标取自最近一次带读数的教学会话当场记录的状态，不是跨路径汇总。' +
      `${stampLine}\n同一账号在「学习者详情」页看到的同名读数按全部路径汇总，两处来源不同，数值本就不相等。`,
  }
}

/* ---------- 面板作用域标注（详情页一屏混三种作用域，各块必须自述） ----------
   背景：一个学习者可有多条路径（实测同账号并存 3 条 active），详情页里「当前进度/概念掌握/证据」
   只取**当前路径**，「教学会话/记忆与复习」取**全部路径**，「LSS/KTL/LF/LSB」是**跨路径聚合**，
   而此前只有图谱一处有作用域开关、其余静默；「全局信号与背景」卡头还自称「跨全部学习路径汇总」
   （实测其数据源是当前路径的会话与证据 + 该学习者全部记忆痕迹，不是跨全部路径）。
   文案单点在此，各卡头取用，避免各写一套说法。

   2026-10-14 第二步：路径作用域升为**页级开关**（LearnerDetail 的 ld-scope），
   「当前进度/证据时间线/图谱/教学会话」随选择走 → 新增 'path' 档（读者选中的那条，
   可能不是当前路径）。「记忆与复习」「行为基线」不随开关走：前者以 (userId, conceptKey)
   唯一、一个概念只有一条痕迹（pathId 是最后写入），按路径切会吞掉另一条路径学过的概念；
   后者本就用户级，仍标 all-paths。
   2026-11-11 多路径串台修复：「概念掌握」「概念信号与背景」改为按台账 sourcePaths 收窄
   （旧快照无来源时如实回到 all-paths），证据时间线的目标/路径域事件与校准记录也按 pathId 过滤。 */

export type PanelScope = 'current-path' | 'path' | 'all-paths' | 'all-stories' | 'single-conversation'

export interface PanelScopeNote {
  /** 可见短标（进卡头 mk-card__meta / 页头 pill） */
  label: string
  /** 悬停长释：作用域已由短标与页级开关表达，不再挂解释句（2026-10-22 用户裁定） */
  title: string
}

/* 卡头元信息统一款（2026-11-29 文案重设计，全站口径）：
   可见 = 「主读数 · 作用域短标」；口径解释（仅统计… / 不随…收窄 /（括号补充语））
   一律挂到同一 span 的 title 上，不进可见行——同一行不允许出现两个同类限定
   （如「路径 X」+「仅统计该路径…」），读数与解释分两层。

   正文降噪硬规则（2026-11-29 用户裁定，admin 全部页面）：
   页面正文只承载三类内容 —— 数值、状态、行动项。
   凡是解释「怎么算的 / 图怎么看 / 为什么是空的 / 点了会怎样」的句子，一律不铺正文：
   · 计算与统计口径 → 读数或卡头的 title（全页每个口径只留一个出口）
   · 图例与读法 → 图例 title 或折叠 ⓘ，默认收起，不默认展开占正文
   · 空态原因 → 空态只留「状态 + 一个下一步」；原因与机制进 title 或删除
   · 操作后果 → 进确认弹窗正文，不常驻列表页
   注意 MkEmptyState 的 description 会原样渲染在正文（不是 title），同样受此约束；
   MkKpi 的 hint 已由组件合并进 title，可以直接用。 */

export function panelScopeNote(scope: PanelScope, opts: { pathTitle?: string | null } = {}): PanelScopeNote {
  const named = (opts.pathTitle || '').trim()
  if (scope === 'current-path') {
    return { label: '当前路径', title: '' }
  }
  if (scope === 'path') {
    return {
      label: `路径 ${named.length > 12 ? `${named.slice(0, 12)}…` : named || '—'}`,
      title: '',
    }
  }
  if (scope === 'all-paths') {
    return { label: '跨全部路径', title: '' }
  }
  if (scope === 'all-stories') {
    return { label: '跨全部故事', title: '' }
  }
  return { label: '单次会话', title: '' }
}

/* retryPathGeneration 的 retryType 文案（守卫自动判定，页面透传不二次解释） */
export const PATH_RETRY_TYPE_TEXT: Record<string, string> = {
  core: '重建路径',
  stageDesign: '补齐课程任务'
}
export const pathRetryTypeText = (t?: string | null) => (t && PATH_RETRY_TYPE_TEXT[t]) || '已提交重试'
