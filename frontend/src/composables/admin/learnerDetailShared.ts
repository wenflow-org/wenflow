/**
 * 学习者详情（views/admin/LearnerDetail.vue）拆分后的共享类型 / 纯函数 / 文案单源。
 *
 * 来源：原 LearnerDetail.vue 的 <script setup> 内联定义（2026-12 拆分）。
 * 职责：
 *  - 跨 composable 与子组件共用的数据结构（Detail / LdSessionRow / MemoryRow …）；
 *  - 不依赖组件实例的纯格式化与判定函数（时间 / 校准判定 / 证据行语气 / 时长 …）；
 *  - 用户可见文案常量（与拆分前逐字一致，禁止在别处再写一份）。
 * 这里不持有任何响应式状态，也不发请求。
 */
import type { CalibrationDetailItem } from '@/views/admin/live'
import {
  evidenceDotTone,
  evidenceLowConfidence,
  evidenceSignalZh,
} from '@/views/admin/evidence'
import {
  sessionProgressTitle,
  sessionStatusBadgeCls,
} from '@/views/admin/statusText'
import { normalizeLearnerTab } from '@/views/admin/learner-profile'

/* ---------- 数据结构 ---------- */

export interface Detail {
  name: string
  email: string
  trend: 'up' | 'down' | 'flat'
  fatigue: string
  path: string
  stage: string
  task: string
  pct: number
  /** 进度分母口径（P2 双分母标注）：pct 按路径全部任务折算，与「当前里程碑」行的里程碑内分母区分 */
  taskDone: number
  taskTotal: number
  concepts: { mastered: string[]; struggling: string[]; fragile: string[] }
  /** at：事件绝对时刻（ms）。2026-11-09：学习动态要与「最近课堂/最近目标对话」按真实时间
      合并成一条时间线，只留「8 天前」这种展示串排不了序。 */
  sessions: { at: number; time: string; title: string; result: string; tone: 'ok' | 'warn' | 'bad' | 'muted'; concepts?: string[]; sessionId?: string }[]
  snapshot: { version: string; generatedAt: string }
}

export interface EvidenceItem {
  title: string
  detail: string
  time: string
  score: number
  signal: string
  concepts: string[]
  sessionId?: string
  taskId?: string
  happenedAt?: string
}

export interface LdSessionRow {
  id: string
  topic: string
  subText: string
  status: string
  /** 课堂类型：tutor=正课 / review=复习课 / extension=延伸课（后两者不结算任务） */
  mode: string
  startAgo: string
  /** 开始时刻（ms）：与证据事件合并成学习动态时间线时排序用（2026-11-09） */
  startTs: number
  /** 时间列 title：本地化绝对时刻（后端 ISO 是 UTC，直读会差时区） */
  startAbs: string
  /** 会话身份副行（后端 subject = 学习路径名）／阶段标签（progress 里程碑，同格并副行） */
  skill: string
  stage: string
  /** 阶段切换器用数值序号（stage 展示串之外的原始 milestoneIndex；缺省 null 不入档） */
  msIndex: number | null
  /** 互动列副行：学习者发言次数（= 后端 messageCount：teaching_session_messages 里 role=user 的条数，不含老师消息） */
  turns: string
  /** 互动列主值：时长（后端 duration 单位是分钟 → N 分钟） */
  duration: string
  /** 时长原值（互动列档位：<60s 秒退弱化 / ≥1500s 长时琥珀，与平台页同阈值） */
  durationMin: number
  /** 学习者消息数（后端 messageCount；互动列副行 + 低参与判定同源，不含老师消息） */
  msgCount: number
  /** 教学产出知识点数（后端 knowledgePointCount，现成字段原先未消费） */
  kpCount: number
  /** 任务级进度（进度列 minibar；与平台页同源 statusText.sessionProgress*） */
  progress: import('@/views/admin/statusText').SessionProgress | null
  /** 收尾总结档（同平台页 wrapupTier 语义：complete / missing / pending） */
  wrapupTier: 'complete' | 'missing' | 'pending'
  wrapupDegraded: boolean
  /** 重规划建议（后端 ReplanAdvisory 降维，平台页同款；无有效建议为 null） */
  advisory: import('@/views/admin/statusText').OpsAdvisoryLike | null
  /** 低参与标注（completed 且用户消息 <2：与平台页拍板 #1、零证据门同阈值） */
  lowPart: boolean
}

export interface LdGoalRow {
  id: string
  summary: string
  status: string
  subText: string
  createdAgo: string
  /** 时间列悬停用的绝对时刻（YYYY-MM-DD HH:mm，与全站口径一致） */
  createdAbs: string
  createdTs: number
  learningPathId: string
}

export interface LdPathOption {
  id: string
  title: string
  status: string
  updatedAt: string
  totalMilestones: number
  completedMilestones: number
  totalTasks: number
  completedTasks: number
  lastActivityAt: string
}

export interface LdPathCard extends LdPathOption {
  pct: number
  isCurrent: boolean
  isSelected: boolean
  statusLabel: string
  statusTone: string
  activityText: string
  activityTitle: string
  milestoneText: string
  taskText: string
}

/** 学习动态的一行（证据事件 / 课堂 / 目标对话三种来源合并后的统一形态） */
export interface ActivityEntry {
  /** 绝对时刻（ms）：三种来源合并排序的唯一依据 */
  at: number
  time: string
  titles: string[]
  result: string
  tone: 'ok' | 'warn' | 'bad' | 'muted'
  concepts?: string[]
  /** 组内条数（证据事件的相邻合并用；课堂/目标恒为 1） */
  count: number
  /** 有会话/对话 id 时整行可点：教学会话走预览抽屉，目标对话进完整座舱 */
  sessionId?: string
  clickable?: boolean
  /** 教学会话条目走只读预览抽屉；目标对话仍进完整座舱（对象不同，入口保持各自语义） */
  preview?: boolean
}

/** 画像 KV 的一行：value 已按画像口径翻译，hint 是量纲说明。
    prior=这一格是「初始默认值」；derived=这一格由已观测输入按固定规则推导（不是直接测量）。 */
export interface ProfileKvRow { label: string; value: string; hint: string; prior: boolean; derived?: boolean }

export type LoadPoint = {
  date: string
  /** 可见的绝对日期（全站 YYYY-MM-DD 口径）；图表轴仍用紧凑的 label */
  dateText: string
  label: string
  lss: number | null
  ktl: number | null
  lf: number | null
  lsb: number | null
}

/* ---------- 页签 ---------- */

export const LD_TAB_IDS = ['overview', 'profile', 'evidence', 'graph', 'sessions', 'memory'] as const
export type LdTabId = (typeof LD_TAB_IDS)[number]
export type LdTab = LdTabId | import('@/views/admin/learner-profile').LearnerTab

/** 撤页签后的旧深链兼容落点（判例=审核 #22 的 ?tab=paths）：
 *  paths→overview（路径读数归「当前进度」卡）；audit→evidence（学习事件流水与证据时间线
 *  同源同量——liveEvidence 单源富渲染，贫化副本零独有信息，2026-10-11 用户拍板撤除）；
 *  2026-11-09 页签裁并：「账号与许可」并入「概览」→ account→overview；
 *  「记忆调度」并入「记忆与调度」→ memory-ops→memory。 */
export const LD_TAB_ALIAS: Record<string, LdTabId> = {
  paths: 'overview',
  audit: 'evidence',
  account: 'overview',
  'memory-ops': 'memory'
}
export function isLdTab(v: unknown): v is LdTabId {
  return typeof v === 'string' && (LD_TAB_IDS as readonly string[]).includes(v)
}
export function normalizeLdTab(v: unknown): LdTab {
  const s = String(v || '').toLowerCase()
  if (LD_TAB_ALIAS[s]) return LD_TAB_ALIAS[s]
  return isLdTab(s) ? s : normalizeLearnerTab(s)
}

/* ---------- 文案单源（R6 同文件复读治理） ---------- */

export const PRIOR_LEGEND = '灰字 = 初始默认值'
export const PRIOR_FIELD_TITLE = '这一格还没有学习记录支撑，展示的是平台初始默认值，会随学习记录积累更新'
export const DERIVED_FIELD_LABEL = '规则推导'
export const DERIVED_FIELD_TITLE = '这一格由已采集的数据按固定规则推导，不是直接测量值。规则见后端对应字段的注释'
export const SIG_TIER_NOTE = '概念信号按概念清单的掌握度分档（来自学习证据与课堂表现）。'
  + '\n与概览概念掌握、知识图谱共用同一组判据（45% / 80%）：同一概念在四处应是同一档。'
  + '\n图谱还会包含尚未进入教学的组成部分，那些节点不计入本卡的「已进入教学」概念清单。'
  + '\n「记忆与调度」里的记忆强度是按 FSRS 可提取率算的另一条轴：一个概念可以先在掌握度上仍是「进行中」，同时因为刚刚复习过而记忆强度回升。两条轴判据不同，可以同时出现，不是互相矛盾。'
export const EVIDENCE_CONCLUSION_TITLE =
  '学习事件＝教学类（课堂 / 任务 / 总结 / 评估）与目标·路径类事件合并后的时间线。' +
  '接口教学类只取近 20 条、目标路径类全量并入，故是「最近」而非「共」。低置信计数仅供参考，不构成「证据不足」判定'
export const EVIDENCE_LIST_TITLE = '教学类事件接口侧只取近 20 条，目标与路径类事件全量并入，带会话的行可查看运行详情'
export const CALIB_META_TITLE = '预测与实际情况的吻合率（非学习者自评）'
export const INSIGHT_RATE_TITLE = '分母是真正产生过可核对建议归因的课次，不是全部预测记录。'
  + '两类读数样本不同，所以 1/8 与 9/12 不能直接相减或相加。'
export const MASTERY_TOOLTIP = '数值掌握度（0–100%）：按该概念业务时间最新的学习证据算出，与知识图谱节点、画像记录同一统计方式。'
  + '\n三档「迁移就绪」只回答稳不稳，读不出退化幅度——同一概念这次 90% 下次 35% 就是退化。'
  + '\n缺该值（显示「—」）表示这批数据没测到（纯模型蒸馏行或旧快照），不按 0 计——'
  + '\n上游的 0 是「无有效信号」的哨兵值，直接显示会把「没测」说成「测过了、很低」。'
export const GRAPH_TRUNCATED_NOTE = '仅显示部分概念，共'
export const MEMORY_PANE_TITLE = '记忆与到期概念总表'
/* 卡头悬停全文单源：空态卡与满数据卡共用同一句（文案守卫 R6 同文件重复） */
export const memoryPaneTitle = `${MEMORY_PANE_TITLE}：本账号按概念逐项做的 FSRS 普查。平台按学习者汇总待复习量见侧栏「记忆与复习」`

/* ---------- 常量 ---------- */

export const ALL_PATHS_SCOPE = '__all_paths__'
export const LD_SESSION_WINDOW = 20
export const LD_GOAL_PREVIEW = 4
export const PATH_CARD_ROW_LIMIT = 4
export const LD_IDLE_LONG_MINUTES = 25
export const CALIB_RATING_ZH: Record<string, string> = { again: '重来', hard: '困难', good: '良好', easy: '轻松' }
/** FSRS 状态徽章语义（2026-11-11 走查 P1）：四种状态名此前裸放，读者要靠猜区分
    「稳固」与「未初始化」。徽章悬停给出判据；未初始化用中性灰（不是蓝色「进行中」语义）。 */
export const MEM_STATE_HINT: Record<string, string> = {
  due: '已到复习期（含此前回忆过、还没算出记忆强度的点）',
  today: '今天到期但尚未逾期。与「稳固」不同，它需要在今天内完成复习',
  ok: '可提取率 ≥ 80%、掌握度 ≥ 40% 且未到复习期',
  learning: '可提取率 50-79%，仍在形成期',
  weak: '可提取率 < 50%，临近遗忘',
  shaky: '记忆强度够高但掌握度不足 40%：还记得住，但没真正掌握，不能算稳固',
  uninit: '尚无记忆记录（还没有回忆次数），不代表已掌握'
}

/* ---------- 纯函数 ---------- */

/** 卡头图例只在卡内确实有默认值格时出现（无默认值的卡不挂一句用不上的说明） */
export function anyPrior(...groups: Array<Array<{ prior?: boolean }>>): boolean {
  return groups.some((rows) => rows.some((r) => r.prior))
}

/** 路径 stage 兜底文案（快照 / 列表两处同源） */
export const milestoneStageText = (p: { completedMilestones?: unknown; totalMilestones?: unknown }) =>
  String(p.totalMilestones ? `已完成 ${p.completedMilestones ?? 0}/${p.totalMilestones} 个里程碑` : '')

/** 会话/任务/用户 ID 缩短显示。
    2026-11-09 走查实测 Bug：原实现「≤8 位原样、否则取末 8 位」把 user_sim19（10 位）
    切成 er_sim19——前缀被吃掉，账号卡片里印出一个不存在的 ID。
    短的（含 user_sim19 这类「前缀 + 短序号」）一律原样；只对真的长 ID 省略中间，
    首段保留类型前缀（ts_ / gc_ / path_ …），比只看末段更能认出这是什么东西。 */
export function shortId(id?: string): string {
  if (!id) return ''
  const s = String(id)
  return s.length <= 18 ? s : `${s.slice(0, 12)}…${s.slice(-6)}`
}

/** 全站绝对时间口径：YYYY-MM-DD HH:mm（不再用 toLocaleString——它会输出 2026/11/11）。 */
export function absTime(value?: string | number | null): string {
  if (value == null || value === '') return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 路径 ID 同源判定：目标对话上的 learningPathId 可能是建路径时的前缀（真实 id 末尾还带 _xxxxx），
 *  严格相等会把本路径的目标全漏掉。目标对话与概念台账的 sourcePaths 都用这一条。 */
export function samePathId(a: string, b: string): boolean {
  if (!a || !b) return false
  return a === b || a.startsWith(`${b}_`) || b.startsWith(`${a}_`)
}

/** 是否为 goal/path 域证据（目标澄清/路径事件：置信度=过程完成度，不套学习成败语义） */
export function isDomainEvidence(type: string): boolean {
  return ['goal:understanding:updated', 'path:created', 'path:generated', 'path:adjusted', 'path:completed'].includes(type)
}

/** 证据行的可见入口文案：课堂走「查看课堂」，目标域会话走「查看对话」——同一个抽屉
    在目标会话下渲染的是目标对话预览，写成「查看课堂」会指错对象。 */
export function evidenceOpenText(type: unknown): string {
  return String(type || '').toLowerCase().startsWith('goal:') ? '查看对话' : '查看课堂'
}

/** 2026-12-01：低置信教学事件此前同挂绿色「掌握」+ 橙色「证据不足」+ 0% 进度条，
   三种语义互相打架。低置信行统一降为灰点 +「待确认」，不再冒充已掌握。 */
export function evidenceRowLowConfidence(e: EvidenceItem): boolean {
  return evidenceLowConfidence(e.score) && !isDomainEvidence(e.title)
}
export function evidenceRowTone(e: EvidenceItem): string {
  return evidenceRowLowConfidence(e) ? 'muted' : evidenceDotTone(e.signal, e.score, e.title)
}
export function evidenceRowSignal(e: EvidenceItem): string {
  return evidenceRowLowConfidence(e) ? '待确认' : evidenceSignalZh(e.signal, e.title)
}
/** 事件来源改用课名，不再把 teaching_use… / st_179… 这类内部 ID 铺在时间线上。
    会话列表与证据并行加载，课名晚到也没关系——computed 会在 ldSessionRows 回填后自动更新。 */
export function evidenceSourceText(e: EvidenceItem, rows: LdSessionRow[]): string {
  if (e.sessionId) {
    const s = rows.find((row) => row.id === e.sessionId)
    if (s) return `${s.msIndex ? `第 ${s.msIndex} 课 · ` : ''}${s.topic}`
    return '课堂'
  }
  return e.taskId ? '任务' : ''
}

/** 会话时长（后端 duration 单位：分钟）→ 「N 分钟 / N 小时 M 分」；0/缺省显 — */
export function formatDuration(minutes: number): string {
  if (!minutes || minutes <= 0) return '—'
  if (minutes < 60) return `${minutes} 分钟`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`
}

/** goal 摘要（对齐 GoalConversations.summaryOf：description 优先，兜底解析 collectedData） */
export function goalSummaryOf(c: Record<string, unknown>): string {
  if (c.description) return String(c.description)
  try {
    const cd = JSON.parse(String(c.collectedData || '{}'))
    return String(cd.goal || cd.learningGoal || cd.objective || cd.target || '—')
  } catch {
    return '—'
  }
}

/* 课后总结列（总结 / 建议）——文案与档位照抄平台「教学会话」页，跨页同读法 */
export function ldWrapupText(r: LdSessionRow): string {
  if (r.wrapupTier === 'complete') return '有总结'
  if (r.wrapupTier === 'missing') return r.wrapupDegraded ? '降级总结' : '缺总结'
  return '未生成'
}
/* 课后总结列降噪（2026-12-05 教学会话走查）：完整总结不再挂绿标。
   一屏 15 行里 12 行都是「有总结」，连排绿块把「总结正常存在」画成了成就，
   真正要人看的「缺总结 / 降级总结」反倒埋进同一片饱和色。改法与平台「教学会话」页
   同一分级：完整档退成纯文本，只有异常档保留徽章。 */
export function ldWrapupDone(r: LdSessionRow): boolean {
  return r.wrapupTier === 'complete'
}
export function ldWrapupBadgeCls(r: LdSessionRow): string {
  return r.wrapupTier === 'missing' ? 'mk-badge--warn' : 'mk-badge--muted'
}
export function ldWrapupTitle(r: LdSessionRow): string {
  if (r.wrapupTier === 'complete') return '收尾总结完整生成'
  if (r.wrapupTier === 'pending') return '课堂未到终态，总结尚未生成'
  return r.wrapupDegraded ? '总结不完整' : '终态课堂缺少收尾总结'
}
/* 互动列 title：长时是信号注记而非故障（与平台页同一 25 分钟阈值）。
   后端 duration 的单位是**分钟**（computeEffectiveDurationMinutes），不是秒——
   原先按秒解释，3 分钟的课在列表里显示成「3 秒」（2026-10-20 跑数时发现）。 */
export function ldInteractTitle(r: LdSessionRow): string {
  const base = `${r.turns} 次学习者发言（只数学习者消息，不含老师消息）· 知识 ${r.kpCount} 点`
  if (r.durationMin >= LD_IDLE_LONG_MINUTES) return `${base} · 时长 ≥ 25 分钟按长时标注（信号，非故障）`
  return base
}
export function ldProgTitle(r: LdSessionRow): string {
  if (!r.progress) return '无任务级进度数据'
  const pos = sessionProgressTitle(r.progress, { withMilestone: true })
  return pos ? `路径任务进度：${pos}` : '无任务级进度数据'
}

/** 状态徽章降噪（有意域差异，收尾批 C10 登记）：仅异常态上色、正常态全灰——列表降噪视图；全彩版见 statusText.sessionStatusBadgeCls 单源 */
export const sessBadgeCls = (s: string) =>
  s === 'failed' || s === 'timeout' || s === 'discarded' || s === 'finalization_failed'
    ? 'mk-badge--bad'
    : s === 'superseded'
      ? 'mk-badge--warn'
      : 'mk-badge--muted'

/** 教学会话 pane 状态徽章：已上收共享单源 statusText.sessionStatusBadgeCls（收尾批 C10；别名超集逐值等价迁移） */
export function sessPaneBadgeCls(s: string): string {
  return sessionStatusBadgeCls(s)
}

/* ---------- 校准记录（2026-12-06 改表） ---------- */

/** 校准明细（2026-10-21）：类型中文与徽章色；未知类型回落原文，不猜 */
export function calibTypeText(type: string): string {
  if (type === 'checkpoint:result') return '检查点预测'
  if (type === 'review:completed') return '复习结果'
  if (type === 'task:difficulty:adjustment') return '难度调整'
  return type
}
export function calibBadgeCls(type: string): string {
  if (type === 'checkpoint:result') return 'mk-badge--info'
  if (type === 'review:completed') return 'mk-badge--ok'
  return 'mk-badge--muted'
}

export function calibKind(c: CalibrationDetailItem): 'checkpoint' | 'review' | 'difficulty' {
  if (c.kind) return c.kind
  if (c.type === 'checkpoint:result') return 'checkpoint'
  if (c.type === 'review:completed') return 'review'
  return 'difficulty'
}
export function calibRowKey(c: CalibrationDetailItem, i: number): string {
  return `${c.type}|${c.happenedAt}|${c.taskId || ''}|${i}`
}
/** 预测来源短标（表列里只放 2 字，长解释进悬停）。 */
export function calibSourceShort(c: CalibrationDetailItem): string {
  if (c.predictionSource === 'kt-estimate') return 'KT'
  if (c.predictionSource === 'knowledge-state') return '知识状态'
  return ''
}
/**
 * 偏差判定（2026-12-06）：看校准记录的核心诉求是「哪条判准了、哪条翻车」。
 * 判分预测是 0–100% 的掌握度，实测只有通过/未通过——以 50% 为「预期通过」的分界：
 * 预测 ≥50% 却没过 = 高估；预测 <50% 却过了 = 低估；极端档（≥80% / ≤20%）标「严重」。
 * 只做提示，不改任何判定；没有预测的旧记录显「—」。
 */
export function calibVerdict(c: CalibrationDetailItem): { text: string; cls: string; title: string } {
  if (calibKind(c) !== 'checkpoint') return { text: '', cls: 'none', title: '' }
  const pct = c.predictedPct
  if (pct == null) return { text: '无预测', cls: 'none', title: '该条没有判分前预测，无法判断偏差' }
  const passed = c.passed === true
  const expected = pct >= 50
  if (passed === expected) {
    return { text: '吻合', cls: 'ok', title: `预测 ${pct}% 与实际「${passed ? '通过' : '未通过'}」方向一致` }
  }
  const severe = (passed && pct <= 20) || (!passed && pct >= 80)
  const text = passed ? (severe ? '严重低估' : '低估') : (severe ? '严重高估' : '高估')
  return {
    text,
    cls: severe ? 'bad' : 'warn',
    title: `预测 ${pct}% 与实际「${passed ? '通过' : '未通过'}」相反${severe ? '，偏差极端' : ''}`,
  }
}
/**
 * 依据摘要（2026-12-06）：判分理由原样是机械日志（「选项集合与答案键一致 (B)」、
 * 三层嵌套括号的模型复核说明），一行读不下来。表里只放短句，点开看原文：
 *  - 选项判定 →「选项命中 B」（字母是真正有用的信息，不能被括号裁掉）；
 *  - 语义复核 →「词面未全命中，语义复核」；
 *  - 其余取第一个逗号前的分句，超过 28 字截断。
 */
export function calibBasisFull(c: CalibrationDetailItem): string {
  if (calibKind(c) === 'difficulty') return (c.reasons || []).join(' · ') || c.detail || ''
  const raw = String(c.rationale || '').trim()
  return raw
}
export function calibBasis(c: CalibrationDetailItem): string {
  if (calibKind(c) === 'difficulty') {
    const reasons = c.reasons || []
    if (!reasons.length) return ''
    // 真实记录常带 4–6 条理由，全塞进一格会挤掉别的列；表里只给前两条，其余进展开态
    return reasons.length > 2 ? `${reasons.slice(0, 2).join('、')} 等 ${reasons.length} 项` : reasons.join('、')
  }
  const raw = calibBasisFull(c)
  if (!raw) return ''
  const option = /选项集合与答案键一致\s*[（(]\s*([A-Za-z])/.exec(raw)
  if (option) return `选项命中 ${option[1].toUpperCase()}`
  const mismatch = /选项集合不一致\s*[（(]\s*正确\s*([A-Za-z]+)[，,]\s*作答\s*([A-Za-z]+)/.exec(raw)
  if (mismatch) return `作答 ${mismatch[2].toUpperCase()}，正确 ${mismatch[1].toUpperCase()}`
  if (/语义复核/.test(raw)) return '词面未全命中，语义复核'
  if (/作答包含全部要点|作答覆盖全部要点/.test(raw)) return '作答覆盖要点'
  const firstClause = raw.split(/[，。；;（(]/)[0].trim()
  return firstClause.length > 28 ? `${firstClause.slice(0, 28)}…` : firstClause
}

/* ---------- 预测校准（实证命中率） ---------- */
export function calHitCls(rate: number | null | undefined): string {
  if (rate == null) return ''
  return rate >= 0.7 ? 'is-good' : rate >= 0.5 ? 'is-mid' : 'is-bad'
}
/** 命中数与分母的悬停说明：两张卡只有标签不同，文案共用一份（同文件复读会被 copy:check R6 拦） */
export function calHitTitle(hits: number | null | undefined, total: number): string {
  return `命中 ${hits ?? 0} 条 / 已结课 ${total} 条`
}
/** 空桶返回 0 宽：此前兜底 4% 会在「n=0」行画出一截假条，读成「有样本且卡壳率很低」。 */
export function calBarWidth(b: { n: number; hardRate: number | null }): string {
  if (!b.n || b.hardRate == null) return '0%'
  return `${Math.min(100, Math.max(0, Math.round(b.hardRate * 100)))}%`
}
/** 期望带：0–30% / 30–60% / 60–100%，用极浅灰块落在轨道上作为校准参照。 */
export function calExpectedBandStyle(b: { min: number; max: number }): Record<string, string> {
  return {
    left: `${Math.round(b.min * 100)}%`,
    width: `${Math.round((b.max - b.min) * 100)}%`,
  }
}
/** 实测落点偏离期望带超过 5pp 才标琥珀；样本 < 3 一律中性，不拿 1 条样本判「异常」。 */
export function calBucketFillCls(b: { n: number; hardRate: number | null; min: number; max: number }): string {
  if (!b.n || b.hardRate == null || b.n < 3) return 'is-neutral'
  return b.hardRate < b.min - 0.05 || b.hardRate > b.max + 0.05 ? 'is-warn' : 'is-neutral'
}
export function calBucketTitle(b: { range: string; n: number; hardRate: number | null; min: number; max: number }): string {
  if (!b.n) return `预测风险 ${b.range}：无已结课样本，不计算实际卡壳率`
  const expected = `${Math.round(b.min * 100)}–${Math.round(b.max * 100)}%`
  const actual = b.hardRate == null ? '未计算' : `${Math.round(b.hardRate * 100)}%`
  return `预测风险 ${b.range}：${b.n} 条已结课样本，实际卡壳 ${actual}，期望卡壳区间 ${expected}`
}
export function calOutcomeZh(outcome: string | null | undefined): string {
  if (!outcome) return '待回写'
  return { smooth: '顺畅', struggled: '挣扎', failed: '未完成' }[outcome] || outcome
}
export function calOutcomeCls(outcome: string | null | undefined): string {
  if (!outcome) return 'is-pending'
  return outcome === 'smooth' ? 'is-smooth' : 'is-hard'
}
export function calToneZh(tone: string | null | undefined): string {
  return { smooth: '平稳', struggle: '谨慎', fatigue: '疲惫' }[String(tone || '')] || '—'
}
export function calDepthZh(depth: string | null | undefined): string {
  return { shallow: '浅', standard: '标准', deep: '深入' }[String(depth || '')] || '—'
}
/** 对账判定：高风险预测（≥50%）看「是否不顺畅」，低风险预测看「是否顺畅」。 */
export function calVerdict(p: { stallRisk: number; outcome?: string | null }): { label: string; cls: string } {
  if (!p.outcome) return { label: '—', cls: 'is-pending' }
  const predictedHard = p.stallRisk >= 0.5
  const actualHard = p.outcome !== 'smooth'
  if (predictedHard === actualHard) return { label: '命中', cls: 'is-hit' }
  return predictedHard
    ? { label: '高估', cls: 'is-high' }
    : { label: '低估', cls: 'is-low' }
}
export function calVerdictZh(p: { stallRisk: number; outcome?: string | null }): string {
  return calVerdict(p).label
}
export function calVerdictCls(p: { stallRisk: number; outcome?: string | null }): string {
  return calVerdict(p).cls
}

/* ---------- FSRS 到期三态 ---------- */
export const MS_PER_DAY = 86400000
/** 本地日历日差值：0=今天，负数=过去，正数=未来。用本地 00:00 对齐，避免时分秒干扰分天。 */
export function dayIndexFromToday(ts: number | null): number | null {
  if (ts == null || !Number.isFinite(ts)) return null
  const a = new Date(ts)
  const b = new Date()
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  return Math.round((startOf(a) - startOf(b)) / MS_PER_DAY)
}
export function dueText(dueAt: string): string {
  const ts = new Date(dueAt).getTime()
  if (!Number.isFinite(ts)) return '—'
  // 未到今天的时刻（今天 00:00 之前）按天报，今天及以后按「今天到期 / N 天后」报
  const diffMs = ts - Date.now()
  if (diffMs <= 0) {
    const days = Math.floor(Math.abs(diffMs) / MS_PER_DAY)
    return days >= 1 ? `已逾期 ${days} 天` : '今天到期'
  }
  const days = Math.floor(diffMs / MS_PER_DAY)
  return days >= 1 ? `${days} 天后` : '今天到期'
}

/* ---------- 概念掌握数值 ---------- */
export function masteryPctOf(item: { masteryScore?: unknown }): number | null {
  const score = Number(item.masteryScore)
  if (!Number.isFinite(score) || score <= 0) return null
  return Math.round(Math.min(1, Math.max(0, score)) * 100)
}
/** 掌握度列的悬停文案：有值但无证据行时说清来源，避免被当成「凭空推算」或「测量结果」（2026-11-11，2026-12-04 修口径）。 */
export function masteryTitle(stat: { masteryPct: number | null; count: number }): string {
  if (stat.masteryPct === null) return '该概念没有可用的掌握度测量'
  if (stat.count === 0) {
    return '掌握度来自该概念最近一次测量信号（会话知识看板或记忆痕迹）；'
      + '证据列统计的是可核对的证据行（结课 / 任务完成 / 课后蒸馏），两者口径不同，短暂为 0 条不代表没有测量'
  }
  return MASTERY_TOOLTIP
}
/** 状态胶囊：只有「记忆薄弱」保留警示色，其余压成低饱和中性底（2026-12-03）。 */
export function conceptStatusCls(key: string): string {
  if (key === 'fragile') return 'is-fragile'
  if (key === 'mastered') return 'is-mastered'
  if (key === 'struggling') return 'is-learning'
  return ''
}
/** 图谱/台账对齐用的概念名归一（去首尾空白、折叠内部空白）。 */
export function graphLabelKey(label: unknown): string {
  return String(label || '').trim().replace(/\s+/g, ' ')
}
