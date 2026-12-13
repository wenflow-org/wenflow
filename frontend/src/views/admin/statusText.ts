/**
 * Admin 统一状态/阶段/类别本地化字典
 * 后端枚举（snake_case / camelCase / 英文）→ 中文展示
 */
import {
  getReplanPriorityText,
  getReplanRecommendationText,
  getReplanReasonCodeLabels,
  getReplanScopeText,
} from '@/utils/replanSignal'

const STATUS_TEXT: Record<string, string> = {
  completed: '已完成',
  succeeded: '成功',
  success: '成功',
  ok: '成功',
  active: '进行中',
  in_progress: '进行中',
  inprogress: '进行中',
  started: '已开始',
  running: '进行中',
  processing: '处理中',
  timeout: '超时',
  stalled: '无响应',
  /* 失败族统一「失败」：error/err/failed/fail 曾各译（错误/失败），同色调徽章文案却不同 */
  error: '失败',
  err: '失败',
  failed: '失败',
  fail: '失败',
  warn: '降级',
  paused: '已暂停',
  superseded: '已被替代',
  discarded: '已废弃',
  cancelled: '已取消',
  canceled: '已取消',
  pending: '等待中',
  draft: '草稿',
  published: '已发布',
  archived: '已下线',
  offline: '已下线',
  closed: '已关闭',
  created: '已创建',
  abandoned: '已放弃',
  stopped: '已停止',
  done: '已完成',
  // 结果态（虚拟会话试跑 / 课程执行的既有枚举，词沿用页面现状）
  incomplete: '未完成',
  aborted: '已中止',
  interrupted: '已中断',
  finalizing: '收尾中',
  finalization_failed: '收尾失败',
  // 虚拟会话生命周期（双轴：轴 A 生命周期 + 轴 B 阶段进度）
  queued: '排队中',
  pausing: '暂停中',
  resuming: '恢复中',
  idle: '空闲'
}

/** 状态英文值 → 中文；未知值原样返回（不返回 —，避免丢失信息） */
export function statusText(s: string | null | undefined): string {
  const key = String(s || '').toLowerCase()
  return STATUS_TEXT[key] || String(s || '')
}

/** 版本状态（核心文件 / Prompt 版本表）→ 中文。
    勿复用 statusText：通用表把 'active' 映射成「进行中」，而版本域的 ACTIVE 是「当前生效」。
    DRAFT 补键（设计评审 4.2 P2-15）：SkillDetail 版本页签的本地同名函数只映射 ACTIVE/DRAFT，
    改引本共享字典后草稿态不再漏译；历史字面量在字典补键对齐，状态列统一中文。 */
const VERSION_STATUS_TEXT: Record<string, string> = {
  ACTIVE: '当前生效',
  DRAFT: '草稿',
  SUPERSEDED: '已被替代',
  ARCHIVED: '已归档'
}
export function versionStatusText(s: string | null | undefined): string {
  if (!s) return '—'
  return VERSION_STATUS_TEXT[s.toUpperCase()] || s
}

/** Goal 会话阶段枚举 → 中文 */
const STAGE_TEXT: Record<string, string> = {
  understanding: '澄清中',
  proposal: '方案确认中',
  proposing: '方案确认中', // UI 复查补充：阶段枚举 proposing 此前不在字典里，被原样直出
  planning: '规划中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

/* 监控分组（后端 agent-manifest 的 monitoringGroup）：执行日志行把它当 agentName 下发，
   原名是英文（Goal / Path / Profile / Simulation / Teaching / Tool，见 agent-manifest.service
   getMonitoringGroupMappings）。执行日志瀑布的「分组」列直接渲染这个值 → 中文界面里冒出
   一个英文词（2026-10-14 用户评审）。未收录的新分组按原值显示，不静默变空白、也不猜。 */
const MONITORING_GROUP_TEXT: Record<string, string> = {
  Goal: '目标',
  Path: '路径',
  Profile: '画像',
  Simulation: '仿真',
  Teaching: '教学',
  Tool: '工具'
}

export function monitoringGroupText(g: string | null | undefined): string {
  const raw = String(g || '').trim()
  return MONITORING_GROUP_TEXT[raw] || raw
}

export function stageText(s: string | null | undefined): string {
  const key = String(s || '').toLowerCase()
  return STAGE_TEXT[key] || String(s || '')
}

/** Goal 会话阶段 → mk-badge 档位（G1：阶段列由纯灰字升级徽章；会话域三页统一单源，ADMIN_DEEP_SESSION_AUDIT 4.3） */
export function stageBadgeCls(s: string | null | undefined): string {
  const key = String(s || '').toLowerCase()
  if (key === 'completed') return 'mk-badge--ok'
  if (key === 'failed') return 'mk-badge--bad'
  if (key === 'cancelled' || key === 'proposal') return 'mk-badge--warn'
  if (key === 'understanding' || key === 'planning' || key === 'initial' || key === 'in_progress') return 'mk-badge--info'
  return 'mk-badge--muted'
}

/* ---------- 教学会话状态徽章单源（收尾批 C10） ----------
   词汇 = 教学会话状态枚举（initializing/active/finalizing/completed/failed/timeout/
   finalization_failed/superseded/discarded）+ LearnerDetail 混排 pane 的任务状态别名
   （done/succeeded/success/running/in_progress/started/paused）。
   TeachingSessions 列表与 LearnerDetail 明细 pane 共用；语义不同的域不并入：
   路径域 active=学习中（opsShared.PATH_STATUS_BADGE）、目标对话 cancelled=bad 各自维护。 */
export function sessionStatusBadgeCls(s: string | null | undefined): string {
  const key = String(s || '').toLowerCase()
  /* 2026-12-05 五页降噪：常态退回中性软标。
     原实现 completed='ok'（亮绿实心）——教学会话一屏 15 行里 12 行是「已完成」，
     整列连排绿块，把「这堂课正常结束了」画成了成就；真正需要人看的
     「异常 / 缺总结」反而被同一片高饱和色淹没。
     现在只有失败族（失败 / 超时 / 收尾失败）保留红，其余常态一律中性。
     superseded / paused 同理由 warn 降为中性：它们是生命周期档位，不是待办告警。 */
  if (key === 'failed' || key === 'timeout' || key === 'finalization_failed') return 'mk-badge--bad'
  return 'mk-badge--muted'
}

/* ---------- 会话域进度单源（ADMIN_DEEP_SESSION_AUDIT 4.3：进度 = 数字 + 迷你条，三页统一） ---------- */

/** Goal 阶段 → 进度序号（0=创建 1=澄清 2=方案 3=完成；失败给中断位 2、取消给中断位 1） */
const STAGE_PROGRESS_INDEX: Record<string, number> = {
  initial: 0,
  created: 0,
  understanding: 1,
  proposing: 2,
  ready: 2,
  proposal: 2,
  planning: 2,
  completed: 3,
  failed: 2,
  cancelled: 1
}

/** Goal 会话四步过程：创建 → 澄清 → 方案 → 完成 */
export const GOAL_STAGE_TOTAL = 4
export const GOAL_STAGE_STEP_LABELS = ['创建', '澄清', '方案', '完成'] as const

/** Goal 阶段 → 过程步序号（0 起，未知阶段回退 0） */
export function stageProgressIndex(s: string | null | undefined): number {
  const key = String(s || '').toLowerCase()
  return STAGE_PROGRESS_INDEX[key] ?? 0
}

/** Goal 阶段 → 进度（当前步/总步数，供阶段点条/进度条使用） */
export function stageProgress(s: string | null | undefined): { index: number; total: number } {
  return { index: stageProgressIndex(s), total: GOAL_STAGE_TOTAL }
}

/** 当前步的中文标签（0 起，与 GOAL_STAGE_STEP_LABELS 对齐） */
const STAGE_STEP_TEXT = ['创建', '澄清中', '方案确认中', '已完成'] as const

export interface StageTimelineInput {
  stage?: string | null
  status?: string | null
  createdAt?: string | null
  updatedAt?: string | null
  completedAt?: string | null
}

export interface StageTimelineItem {
  label: string
  date: string
}

/** 终态标签：已完成走 completedAt；取消/失败/废弃走最近更新时间 */
const STAGE_TERMINAL_TEXT: Record<string, string> = {
  cancelled: '已取消',
  failed: '失败',
  discarded: '已废弃'
}

/** ISO → MM-DD（本地时区）；非法/空值返回空串 */
function fmtShortDate(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${mm}-${dd}`
}

/**
 * 单元格副行的日期写法：'MM-DD' → 'M月D日'。
 * 时间线串（「创建 08-12 → 澄清中 08-13」）里 MM-DD 紧跟阶段词，读得出是日期；但阶段列
 * 副行只有裸日期一个 token，`10-13` 单看像数字区间（2026-10-13 运营走查 F2）。非该形状原样返回。
 */
export function monthDayText(shortDate: string): string {
  const m = /^(\d{2})-(\d{2})$/.exec(shortDate || '')
  return m ? `${Number(m[1])}月${Number(m[2])}日` : shortDate || ''
}

/**
 * Goal 会话轻量阶段时间线（用 goal_conversations 现表字段推导，不新增后端字段）：
 * 创建(createdAt) → 当前阶段(updatedAt) → 终态(completedAt/updatedAt)。
 * 同日相邻条目收敛为最晚一条（如「创建 08-12 → 澄清中 08-12」只留「澄清中 08-12」）。
 */
export function stageTimeline(input: StageTimelineInput): StageTimelineItem[] {
  const src = input || {}
  const created = fmtShortDate(src.createdAt)
  const updated = fmtShortDate(src.updatedAt)
  const completed = fmtShortDate(src.completedAt)
  const status = String(src.status || '').toLowerCase()
  const stage = String(src.stage || '').toLowerCase()
  const items: StageTimelineItem[] = []

  if (created) items.push({ label: '创建', date: created })

  if (status === 'completed') {
    if (completed) items.push({ label: '已完成', date: completed })
  } else {
    const idx = stageProgressIndex(stage)
    const currentDate = updated || created
    if (idx > 0 && currentDate) items.push({ label: STAGE_STEP_TEXT[idx], date: currentDate })
    const terminal = STAGE_TERMINAL_TEXT[status] || (stage === 'failed' ? '失败' : stage === 'cancelled' ? '已取消' : '')
    if (terminal && (updated || created)) items.push({ label: terminal, date: updated || created })
  }

  // 同日相邻条目收敛为最晚一条
  return items.filter((item, i) => i === items.length - 1 || item.date !== items[i + 1].date)
}

/** 阶段时间线 → 展示文本（如「创建 08-12 → 澄清中 08-13」）；无数据返回 '' */
export function stageTimelineText(input: StageTimelineInput): string {
  return stageTimeline(input)
    .map((i) => `${i.label} ${i.date}`)
    .join(' → ')
}

/** 教学会话进度（后端 teaching-sessions 列表 progress 字段；milestones/subtasks 推导） */
export interface SessionProgress {
  taskIndex: number
  totalTasks: number
  milestoneIndex: number
  totalMilestones: number
}

/** 教学会话任务进度百分比（0-100）；无任务维度数据 → null */
export function sessionProgressPct(p: SessionProgress | null | undefined): number | null {
  if (!p || !Number.isFinite(p.totalTasks) || p.totalTasks <= 0) return null
  const pct = Math.round((p.taskIndex / p.totalTasks) * 100)
  return Math.max(0, Math.min(100, pct))
}

/** 教学会话进度文本：进行中「任务 x/y」；中断「中断于任务 x/y」；完成「结束于任务 x/y」。
 *  终态不再只说「已完成」——那与状态列同词，且会让人以为任务做到了最后一格；
 *  进度列只回答「结束在哪一格」。无进度数据 → —。
 *  2026-11-02 P2-4：终态原先写「结束于 3/5」，裸 x/y 与同屏「阶段」列的「里程碑 1/3」
 *  长得一个样，两个分母只能靠悬停分辨——三种状态的可见文本因此都要带上单位「任务」。 */
export function sessionProgressText(p: SessionProgress | null | undefined, status?: string | null): string {
  if (!p || !Number.isFinite(p.totalTasks) || p.totalTasks <= 0) return '—'
  const pos = `${Math.min(Math.max(p.taskIndex, 0), p.totalTasks)}/${p.totalTasks}`
  const st = String(status || '').toLowerCase()
  if (st === 'completed' || st === 'succeeded') return `结束于任务 ${pos}`
  if (['failed', 'timeout', 'finalization_failed', 'discarded', 'superseded'].includes(st)) return `中断于任务 ${pos}`
  return `任务 ${pos}`
}

/** 教学会话进度条档位：完成 → ok；失败/超时/收尾失败/废弃/已被替代 → bad；其余默认蓝条（null） */
export function sessionProgressTone(status?: string | null): 'ok' | 'bad' | null {
  const st = String(status || '').toLowerCase()
  if (st === 'completed' || st === 'succeeded') return 'ok'
  if (['failed', 'timeout', 'finalization_failed', 'discarded', 'superseded'].includes(st)) return 'bad'
  return null
}

/** 教学会话终态完成判定：用于「只出文字、不出进度条」的终态展示（2026-10-18 起
 *  文案改为「结束于 x/y」，不再只说「已完成」——状态列已表达生命周期） */
export function sessionProgressDone(status?: string | null): boolean {
  const st = String(status || '').toLowerCase()
  return st === 'completed' || st === 'succeeded'
}

/** 进度列 hover 的任务位置短语（教学会话列表 / 学习者明细共用一句措辞）。
 *  taskIndex 是 1-based（teaching-session-progress.service），**0 = 会话结束时还没定位到
 *  具体任务**（未开始或数据缺失）；旧实现 clamp 成「第 1 个任务」，与同一行的可见文本
 *  「结束于任务 0/4」自相矛盾——0 就如实说是没进到任务，不硬凑成第 1 个。 */
export function sessionTaskPositionText(p: SessionProgress | null | undefined): string {
  if (!p || !Number.isFinite(p.totalTasks) || p.totalTasks <= 0) return ''
  const total = p.totalTasks
  /* 2026-11-11（困惑测试 #28）：分母是**当前阶段（里程碑）内**的任务数，而详情页座舱的
     「任务 0/21」是整条路径。两个数都正确、都没有口径词，同屏出现时读成互相矛盾。
     这里把「本阶段」写进文案；座舱侧对称标「全路径」。 */
  if (!Number.isFinite(p.taskIndex) || p.taskIndex <= 0) return `未进入具体任务（本阶段共 ${total} 个）`
  return `第 ${Math.min(p.taskIndex, total)} 个任务（本阶段共 ${total} 个）`
}

/** 进度列 hover 全文：任务位置（+ 可选里程碑定位）。
 *  withMilestone 时前缀「阶段 x/y」；两页同用，避免同一格两种说法。 */
export function sessionProgressTitle(
  p: SessionProgress | null | undefined,
  opts?: { withMilestone?: boolean }
): string {
  const pos = sessionTaskPositionText(p)
  if (!pos) return ''
  if (
    opts?.withMilestone && p
    && Number.isFinite(p.totalMilestones) && p.totalMilestones > 0
    && Number.isFinite(p.milestoneIndex) && p.milestoneIndex > 0
  ) {
    return `阶段 ${p.milestoneIndex}/${p.totalMilestones} · ${pos}`
  }
  return pos
}

/** Skill 类别 → 中文 */
const CATEGORY_TEXT: Record<string, string> = {
  analysis: '分析',
  generation: '生成',
  parsing: '解析',
  computation: '计算',
  standard: '标准',
  teaching: '教学',
  simulation: '模拟',
  tool: '工具',
  skill: 'Skill'
}

export function categoryText(s: string | null | undefined): string {
  const key = String(s || '').toLowerCase()
  return CATEGORY_TEXT[key] || String(s || '')
}

/**
 * 收束观测字典（#105 读侧接入，2026-10-19）：轨道与完成通道 → 中文（全站单源）。
 *
 * 枚举单源 = 后端 `services/learning/closure-observability.ts`（track: human / virtual-learner /
 * unknown / legacy）与 `learning.types.ts` 的 completionSource union。消费点：教学会话页「轨道」
 * 列、总览「完课量」KPI（两页同一份文案，避免各译一份）。
 * legacy（2026-10-18 前历史行无 track）显示「未标记」、unknown（派生失败/无法识别）显示
 * 「未知」——都是中性的「没有被标记」，不回填、不猜。
 */
export const CLOSURE_TRACK_TEXT: Record<string, string> = {
  human: '真实',
  'virtual-learner': '虚拟',
  legacy: '未标记',
  unknown: '未知'
}

/** 轨道 → 中文；未知值回退「未知」（中性，不裸直出枚举） */
export function closureTrackText(track: string | null | undefined): string {
  const key = String(track || '')
  return CLOSURE_TRACK_TEXT[key] || '未知'
}

/** 轨道徽章色板：真实=蓝 / 虚拟=紫 / 未标记与未知=中性灰 */
export function closureTrackBadgeCls(track: string | null | undefined): string {
  const key = String(track || '')
  return key === 'human' ? 'mk-badge--info' : key === 'virtual-learner' ? 'mk-badge--virtual' : 'mk-badge--muted'
}

export const CLOSURE_SOURCE_TEXT: Record<string, string> = {
  'human-ui': '真实界面',
  'learning-api': '学习 API',
  'teaching-finalize': '课堂完成',
  'vl-assisted': '虚拟辅助',
  'vl-blackbox': '虚拟黑盒',
  probe: '探针',
  unknown: '未记录'
}

/** 完成通道 → 中文；未知值原样返回（不丢排障信息，与 statusText 同策略） */
export function closureSourceText(source: string | null | undefined): string {
  const key = String(source || '')
  return CLOSURE_SOURCE_TEXT[key] || key
}

/**
 * 任务类型枚举 → 中文（全站单源，2026-10-07 审核 F2-2）。
 *
 * 枚举单源 = 后端 `NEW_PATH_TASK_TYPES`（learning.constants.ts:17）+ path-task-design 的 7 类认知弧
 * （acquire→deconstruct→diagnose→model→execute→refine→consolidate），另含旧 4 类
 * （reading/practice/project/quiz）与 PathDetail 沿用的 reflection/assessment。
 * 未命中枚举回退「—」，原文由 taskTypeTitle 进 title（不裸直出英文枚举，也不猜词）。
 * 消费点：PathDetail（任务副标 + 任务详情弹层「任务类型」）、TeachingSessions（会话列副行）。
 */
export const TASK_TYPE_TEXT: Record<string, string> = {
  reading: '阅读',
  practice: '练习',
  project: '项目',
  quiz: '测验',
  acquire: '获取',
  deconstruct: '拆解',
  model: '建模',
  execute: '执行',
  diagnose: '诊断',
  refine: '打磨',
  consolidate: '巩固',
  reflection: '反思',
  assessment: '评估'
}

/** 任务类型枚举 → 中文；未知枚举回退「—」（不裸直出英文原值） */
export function taskTypeText(t: string | null | undefined): string {
  const key = String(t || '')
  return TASK_TYPE_TEXT[key] || '—'
}

/** 任务类型 title 披露：命中字典给「任务类型「X」」框架（与筛选条「课型」区分），
 *  未知枚举给原文（不裸直出英文枚举，也不猜词）。 */
export function taskTypeTitle(t: string | null | undefined): string | undefined {
  const key = String(t || '')
  if (!key) return undefined
  const label = TASK_TYPE_TEXT[key]
  return label ? `任务类型「${label}」` : `任务类型原文：${key}`
}

/**
 * 执行失败错误类别 → 人话（评审 Overview P2：provider_timeout 等原始枚举不得进首层）。
 * 枚举单源 = 后端 gateway failure-classification.ts（GatewayFailureCategory）。
 * 未知枚举回退原文（不丢排障信息），与 statusText 同策略。
 */
export const ERROR_CATEGORY_TEXT: Record<string, string> = {
  provider_timeout: '上游超时',
  provider_http: '上游返回错误',
  rate_limit: '触发限流',
  quota: '配额不足',
  authentication: '鉴权失败',
  configuration: '配置错误',
  network: '网络错误',
  security: '安全拦截',
  protocol: '响应格式异常',
  caller_abort: '调用方中止',
  internal: '系统内部错误',
  // live.ts 兜底类别（无更细归因时落 'error'）
  error: '失败'
}

/** 错误类别枚举 → 中文短语；未知枚举回退原文 */
export function errorCategoryText(s: string | null | undefined): string {
  const key = String(s || '').toLowerCase()
  return ERROR_CATEGORY_TEXT[key] || String(s || '')
}

/* 长动作名跨表单源：ACTION_TEXT（审计 action 枚举）与 PATH_ACTION_RULES（HTTP path 规则）
   指向同一动作时共用一份中文，改文案只动这里（R6 复读单源化）。 */
export const ACT_AUTOPILOT_START = '启动虚拟会话自动驾驶'
export const ACT_AUTOPILOT_STOP = '暂停虚拟会话自动驾驶'
export const ACT_PROMPT_EVAL_RUN = '运行 Prompt 评估'
export const ACT_PROMPT_COMPILE_CORE = '编译 Prompt 核心'
export const ACT_PROMPT_PUBLISH_CORE = '发布 Prompt 核心'

/** 操作审计 action → 中文；未知值回退原文 */
const ACTION_TEXT: Record<string, string> = {
  'user-create': '创建用户',
  'user-update': '更新用户',
  'user-role-change': '变更角色',
  'user-delete': '删除用户',
  'user-batch-delete': '批量删除用户',
  'announcement-create': '创建公告',
  'announcement-update': '更新公告',
  'announcement-publish': '发布公告',
  'announcement-archive': '归档公告',
  'announcement-delete': '删除公告',
  // 开放专题包（2026-12-07）：三种资料源在审计里分开命名，便于追溯「资料从哪来」
  'topic-pack-create': '创建专题',
  'topic-pack-update': '更新专题',
  'topic-pack-delete': '删除专题',
  'topic-pack-access-code': '设置专题口令',
  'topic-pack-sync-upload': '上传专题资料',
  'topic-pack-sync-local': '重扫本地目录',
  'topic-pack-sync-mcp': '同步 MCP 资料',
  'topic-pack-material-detach': '摘除专题资料',
  'topic-pack-material-order': '调整资料顺序',
  'topic-pack-validate': '专题验课',
  'topic-pack-import': '导入专题',
  'admin-login': '管理员登录',
  'admin-logout': '管理员登出',
  'session-revoke': '强制下线会话',
  // 虚拟学习者域（A5 审计语义化）
  'virtual-create': '派生学习者',
  'virtual-update': '更新虚拟画像',
  'virtual-delete': '删除虚拟学习者',
  'virtual-story-generate': '生成故事',
  'virtual-story-update': '编辑故事',
  'virtual-story-delete': '删除故事',
  'virtual-session-start': '启动虚拟实验',
  'virtual-session-delete': '删除虚拟会话',
  'virtual-session-stale-reclaim': '回收无响应会话',
  'virtual-session-batch-terminate': '批量终止虚拟会话',
  'virtual-cascade-delete': '级联删除虚拟数据',
  /* 2026-10-26 视觉复核：BYOK 写审计后动作列直接印英文键（如 model-provider-model-add），
     审计筛选 chip 里也出现了 virtual-batch-delete——口径与后端 admin-audit 的 action 一一对应 */
  'model-provider-create': '添加模型供应商',
  'model-provider-update': '修改模型供应商',
  'model-provider-delete': '删除模型供应商',
  'model-provider-key-clear': '移除供应商密钥',
  'model-provider-model-add': '添加供应商模型',
  'model-provider-model-update': '修改供应商模型',
  'model-provider-model-delete': '删除供应商模型',
  'virtual-batch-delete': '批量删除虚拟学习者',
  // P2-16：配置/观测类高频接口语义名（避免动作列显示原始 HTTP 串）
  // 能力探针已下线（2026-10-26）：映射保留，历史审计行仍要读得懂
  'capability-probe': '探测模型能力',
  'reliability-update': '修改可靠性配置',
  'capability-probe-update': '修改能力探针设置',
  'virtual-persona-generate': '生成虚拟人设',
  'virtual-session-step': '推进虚拟会话',
  'virtual-session-restart': '重启虚拟会话学习',
  'virtual-session-autopilot-start': ACT_AUTOPILOT_START,
  'prompt-eval-run': ACT_PROMPT_EVAL_RUN,
  'prompt-compile-core': ACT_PROMPT_COMPILE_CORE,
  'prompt-publish-core': ACT_PROMPT_PUBLISH_CORE,
  'achievement-grant': '授予成就',
  // 低频虚拟学习者/配置类接口（P2-16 补齐）
  'virtual-card-clone': '卡派生虚拟学习者',
  'virtual-draft-profile': '生成虚拟人设画像',
  'virtual-projection-token': '生成虚拟投影令牌',
  'virtual-session-start-learning': '开始虚拟会话学习',
  'virtual-session-stop-learning': '停止虚拟会话学习',
  'virtual-session-autopilot-stop': ACT_AUTOPILOT_STOP,
  'virtual-session-auto-learning': '虚拟会话自动学习',
  'virtual-session-run-full': '虚拟会话全量运行',
  'virtual-session-blackbox-action': '虚拟会话黑盒操作',
  'projection-access-token': '生成投影访问令牌',
  // 2026-10-24 审计走查：插件开关此前落成英文键 plugin-toggle，动作列直接印出来
  'plugin-toggle': '启停插件'
}

/**
 * 原始 HTTP path → 用户可读动作名（P2-16）。
 * 老审计行的 action 存的是 `${method} ${path}` 原始串，actionText 映射不到；
 * 用 path 规则兜底，让历史行也不必自己翻译接口路径。
 */
const PATH_ACTION_RULES: Array<[RegExp, string]> = [
  // 配置/观测
  [/\/system\/capabilities\/probe$/, '探测模型能力'],
  /* 2026-12-03 审计扫读：这几个高频写接口原先落成「管理操作」或误读成「新增 X」，
     按稳定尾段给动作名（不编造对象，只把路径说成人话）。 */
  [/\/sessions\/cleanup$/, '清理会话'],
  [/\/session-audits\/sessions\/[^/]+\/evaluations$/, '生成会话评审'],
  [/\/profile-learner-models\/[^/]+\/recompute$/, '重算学习者模型'],
  [/\/learning-content\/[^/]+\/[^/]+\/archive$/, '归档学习内容'],
  [/\/users\/[^/]+\/restore$/, '恢复用户'],
  [/\/notifications\/[^/]+\/read$/, '标记通知已读'],
  [/\/settings\/reliability$/, '修改可靠性配置'],
  [/\/settings\/capability-probe$/, '修改能力探针设置'],
  [/\/settings\/registration$/, '修改注册设置'],
  [/\/api-config\/test$/, '测试模型连通性'],
  [/\/skills\/teaching-turn\/model-probe$/, '探测教学模型'],
  // 虚拟学习者 · 人设/画像/故事
  [/\/virtual-learners\/generate-persona$/, '生成虚拟人设'],
  [/\/virtual-learners\/[^/]+\/draft-stories$/, '生成虚拟故事'],
  [/\/virtual-learners\/[^/]+\/draft-profile$/, '生成虚拟人设画像'],
  [/\/virtual-learners\/[^/]+\/stories\/[^/]+$/, '编辑虚拟故事'],
  [/\/virtual-learners\/[^/]+\/projection-token$/, '生成虚拟投影令牌'],
  // 2026-10-24 审计走查：卡库的四种批量操作此前落成原始 /api/... 路径
  [/\/virtual-learners\/cards\/clone$/, '卡派生虚拟学习者'],
  [/\/virtual-learners\/cards\/validate$/, '校验学习者卡'],
  [/\/virtual-learners\/cards\/import$/, '导入学习者卡'],
  [/\/virtual-learners\/cards\/export$/, '导出学习者卡'],
  [/\/virtual-learners\/batch-delete$/, '批量删除虚拟学习者'],
  // 虚拟学习者 · 会话
  [/\/virtual-learners\/sessions\/reclaim-stale$/, '回收无响应会话'],
  [/\/virtual-learners\/sessions\/terminate$/, '批量终止虚拟会话'],
  [/\/virtual-learners\/sessions\/[^/]+\/teaching-step$/, '推进虚拟会话'],
  [/\/virtual-learners\/sessions\/[^/]+\/wrapup$/, '结束虚拟会话'],
  [/\/virtual-learners\/sessions\/[^/]+\/restart-learning$/, '重启虚拟会话学习'],
  /* 2026-12-12 审计日志走查：这两条接口未收录，失败动作下拉出现三个同名「管理操作」 */
  [/\/virtual-learners\/sessions\/[^/]+\/advance-day$/, '推进虚拟会话一天'],
  [/\/virtual-learners\/sessions\/[^/]+\/resume$/, '恢复虚拟会话'],
  [/\/virtual-learners\/sessions\/[^/]+\/start-learning$/, '开始虚拟会话学习'],
  [/\/virtual-learners\/sessions\/[^/]+\/stop-learning$/, '停止虚拟会话学习'],
  [/\/virtual-learners\/sessions\/[^/]+\/autopilot\/start$/, ACT_AUTOPILOT_START],
  [/\/virtual-learners\/sessions\/[^/]+\/autopilot\/stop$/, ACT_AUTOPILOT_STOP],
  [/\/virtual-learners\/sessions\/[^/]+\/auto-learning$/, '虚拟会话自动学习'],
  [/\/virtual-learners\/sessions\/[^/]+\/run-full$/, '虚拟会话全量运行'],
  [/\/virtual-learners\/sessions\/[^/]+\/blackbox-action$/, '虚拟会话黑盒操作'],
  [/\/virtual-learners\/[^/]+\/start-blackbox-session$/, '启动虚拟实验'],
  [/\/virtual-learners\/[^/]+\/start-session$/, '启动虚拟实验'],
  // Prompt / Skill / 成就
  [/\/prompt-ops\/run-eval$/, ACT_PROMPT_EVAL_RUN],
  [/\/prompt-lab\/compile-core$/, ACT_PROMPT_COMPILE_CORE],
  [/\/prompt-lab\/publish-core$/, ACT_PROMPT_PUBLISH_CORE],
  [/\/prompt-workbench\/compile-core$/, ACT_PROMPT_COMPILE_CORE],
  [/\/achievements\/grant$/, '授予成就'],
  // 投影令牌
  [/\/projection-access-grants\/[^/]+\/projection-token$/, '生成投影访问令牌']
]

/** 需要区分方法的通用资源路径（只在无 path 规则命中时兜底） */
const METHOD_PATH_ACTION_RULES: Array<{ method: string; re: RegExp; name: string }> = [
  { method: 'DELETE', re: /\/virtual-learners\/sessions\/[^/]+$/, name: '删除虚拟会话' },
  { method: 'DELETE', re: /\/sessions\/[^/]+$/, name: '强制下线会话' },
  { method: 'DELETE', re: /\/virtual-learners\/[^/]+$/, name: '删除虚拟学习者' },
  { method: 'PUT', re: /\/virtual-learners\/[^/]+$/, name: '更新虚拟画像' },
  { method: 'PATCH', re: /\/virtual-learners\/[^/]+$/, name: '更新虚拟画像' },
  { method: 'DELETE', re: /\/announcements\/[^/]+$/, name: '删除公告' },
  { method: 'PUT', re: /\/announcements\/[^/]+$/, name: '更新公告' },
  /* 管理侧写入（2026-10-23 运营视角）：这几类老审计行的 action 存的是原始
     `METHOD /api/admin/...`，动作列此前直接印接口路径（/api/admin/api-config · PUT）。
     频次来自本机审计库实测：字段路由、Prompt 字段、Skill 试跑、模型接入保存。 */
  { method: 'PUT', re: /\/api-config$/, name: '修改模型接入配置' },
  { method: 'PATCH', re: /\/field-routings\/routings\//, name: '修改字段路由' },
  { method: 'PATCH', re: /\/prompt-lab\/core\//, name: '修改 Prompt 字段' },
  { method: 'POST', re: /\/skills\/[^/]+\/test$/, name: '测试 Skill' },
  { method: 'POST', re: /\/api-config\/test(-model)?$/, name: '测试模型连通性' },
  { method: 'POST', re: /\/mcp\/tools$/, name: '新增 MCP 工具' },
  { method: 'DELETE', re: /\/mcp\/tools\/[^/]+$/, name: '删除 MCP 工具' }
]

export function pathActionText(path: string | null | undefined, method?: string | null): string {
  const p = String(path || '').split('?')[0]
  for (const [re, name] of PATH_ACTION_RULES) if (re.test(p)) return name
  const m = String(method || '').toUpperCase()
  if (m) {
    for (const rule of METHOD_PATH_ACTION_RULES) if (rule.method === m && rule.re.test(p)) return rule.name
  }
  return ''
}

export function actionText(s: string | null | undefined): string {
  const key = String(s || '').toLowerCase()
  return ACTION_TEXT[key] || String(s || '')
}

/** 审计目标类型 → 中文；未知值回退原文（回退即漏译，新增 targetType 时应补进来） */
const TARGET_TEXT: Record<string, string> = {
  user: '用户',
  announcement: '公告',
  session: '会话',
  'virtual-learner': '虚拟学习者',
  'virtual-session': '虚拟会话',
  // 2026-10-24：插件启停写审计后，目标类型此前回退成英文 plugin
  plugin: '插件',
  // 2026-10-26：模型供应商的增删改审计此前把 model-provider 原样印在「目标类型」列
  'model-provider': '模型供应商',
  // 2026-11-02 评审：同一列里中英混排。以下取值由后端各路由的 setAuditAction 写入
  // （api-config / learning-content / prompt-lab / mcp / infra-models / notifications / skill-model-configs），
  // 漏一条就在「目标类型」列直出英文键名
  skill: '技能',
  'skill-model-config': '技能模型配置',
  'learning-path': '学习路径',
  'api-config': '接入配置',
  'infra-models': '基础模型',
  'mcp-tool': 'MCP 工具',
  notification: '站内通知',
  // 开放专题包（2026-12-07）
  topic_pack: '专题包'
}

export function targetTypeText(s: string | null | undefined): string {
  const key = String(s || '').toLowerCase()
  if (!key) return '—'
  return TARGET_TEXT[key] || String(s)
}

/* ============================================================
 * 虚拟会话生命周期状态（轴 A）→ 展示档位
 * 双轴分离：本函数处理「生命周期」；阶段进度见 RunStageBar（轴 B）
 * ============================================================ */

/** 生命周期状态 → 徽章档位（mk-badge 语义）与辅助视觉类 */
export type RunStateTone = 'ok' | 'bad' | 'warn' | 'info' | 'muted' | 'queued' | 'paused' | 'running'

export function runStateTone(s: string | null | undefined): RunStateTone {
  const key = String(s || '').toLowerCase()
  if (key === 'completed' || key === 'succeeded' || key === 'success') return 'ok'
  if (key === 'failed' || key === 'error' || key === 'timeout') return 'bad'
  if (key === 'abandoned' || key === 'cancelled' || key === 'canceled') return 'muted'
  if (key === 'queued') return 'queued'
  if (key === 'paused') return 'paused'
  if (key === 'running' || key === 'active' || key === 'in_progress') return 'running'
  if (key === 'created' || key === 'pending') return 'warn'
  return 'muted'
}

/** 生命周期状态 → 图标字符（形状语义，色弱友好：双通道 = 颜色 + 形状） */
export function runStateIcon(s: string | null | undefined): string {
  const key = String(s || '').toLowerCase()
  if (key === 'completed' || key === 'succeeded') return '✓'
  if (key === 'failed' || key === 'error' || key === 'timeout') return '●'
  if (key === 'abandoned' || key === 'cancelled' || key === 'canceled') return '✕'
  if (key === 'queued') return '⏱'
  if (key === 'paused') return '⏸'
  if (key === 'running' || key === 'active' || key === 'in_progress') return '◉'
  if (key === 'created' || key === 'pending') return '○'
  return '·'
}

/** 是否终态（completed/failed/abandoned/cancelled） */
export function isRunTerminal(s: string | null | undefined): boolean {
  const key = String(s || '').toLowerCase()
  return ['completed', 'succeeded', 'success', 'failed', 'error', 'timeout', 'abandoned', 'cancelled', 'canceled'].includes(key)
}

/** 是否「活」状态（running/queued/pausing/created：需要轮询关注） */
export function isRunActive(s: string | null | undefined): boolean {
  const key = String(s || '').toLowerCase()
  return ['running', 'active', 'in_progress', 'queued', 'pausing', 'resuming', 'created', 'pending'].includes(key)
}

/**
 * 会话生命周期 → **状态点健康档**（R2 四档 ok/warn/bad/muted）。
 *
 * 与 runStateTone 同源（同一份状态判定，不另立一套），把 8 个徽章档折叠为 4 个健康档：
 * - `ok`    ← ok / running：进行中或已完成，**用户无需行动**
 * - `bad`   ← bad：失败，**需立即行动**（禁止静默降级为灰）
 * - `warn`  ← warn / queued / paused / 已放弃：**需关注且运营可行动**（重试、重启、清理）
 * - `muted` ← 空值 / 未知状态：无数据或不适用（**不是 ok**）
 *
 * 用于页头状态点与卡片状态点：颜色语义全局唯一，hover 提示文案（正常/需关注/异常/暂无数据）
 * 随之成立，不会出现「有数据的会话被标成『暂无数据』」。
 */
export function runHealthTone(s: string | null | undefined): 'ok' | 'warn' | 'bad' | 'muted' {
  const key = String(s || '').toLowerCase()
  if (!key) return 'muted'
  const tone = runStateTone(key)
  if (tone === 'ok' || tone === 'running') return 'ok'
  if (tone === 'bad') return 'bad'
  // 已放弃/已取消：终态但非「正常」，运营可行动（重启、清理）
  if (['abandoned', 'cancelled', 'canceled'].includes(key)) return 'warn'
  // 未知状态：不适用，不猜
  if (tone === 'muted') return 'muted'
  return 'warn'
}

/* ============================================================
 * 虚拟会话阶段进度（轴 B）：Goal → Path → Learn
 * ============================================================ */

export type RunStageName = 'goal' | 'path' | 'learn'
export type RunStageState = 'done' | 'doing' | 'todo' | 'fail' | 'skip'

/** 会话阶段（currentStage）+ 终态 → 三阶段节点状态 */
export interface RunStageBarInput {
  /** 当前所处阶段：goal / path / teaching / learn / completed / failed */
  stage?: string | null
  /** 会话生命周期状态：completed/failed/abandoned 等终态驱动节点着色 */
  status?: string | null
  /** 教学进度（learn 阶段）：完成 x/y 任务 */
  taskProgress?: { done: number; total: number } | null
}

export const RUN_STAGE_ORDER: RunStageName[] = ['goal', 'path', 'learn']

/** 推导三阶段节点状态 */
export function runStageStates(input: RunStageBarInput): Record<RunStageName, RunStageState> {
  const stage = String(input?.stage || '').toLowerCase()
  const status = String(input?.status || '').toLowerCase()
  const terminal = ['completed', 'failed', 'abandoned', 'cancelled', 'timeout'].includes(status)
  const failed = ['failed', 'timeout'].includes(status) || stage === 'failed'
  const abandoned = status === 'abandoned' || status === 'cancelled'

  const states: Record<RunStageName, RunStageState> = { goal: 'todo', path: 'todo', learn: 'todo' }

  if (terminal && !failed && !abandoned) {
    // 全部完成
    states.goal = 'done'; states.path = 'done'; states.learn = 'done'
    return states
  }
  if (failed) {
    // 失败定位到具体阶段：currentStage 之前的完成，当前阶段失败
    const stageIdx = RUN_STAGE_ORDER.indexOf(stage as RunStageName)
    for (let i = 0; i < RUN_STAGE_ORDER.length; i++) {
      const name = RUN_STAGE_ORDER[i]
      if (stageIdx < 0) {
        states[name] = i === 0 ? 'fail' : 'skip'
      } else if (i < stageIdx) states[name] = 'done'
      else if (i === stageIdx) states[name] = 'fail'
      else states[name] = 'todo'
    }
    return states
  }
  if (abandoned) {
    const stageIdx = RUN_STAGE_ORDER.indexOf(stage as RunStageName)
    for (let i = 0; i < RUN_STAGE_ORDER.length; i++) {
      const name = RUN_STAGE_ORDER[i]
      if (stageIdx < 0) states[name] = 'skip'
      else if (i < stageIdx) states[name] = 'done'
      else states[name] = 'skip'
    }
    return states
  }

  // 活状态：按当前阶段推导
  const stageIdx = RUN_STAGE_ORDER.indexOf(stage as RunStageName)
  if (stage === 'teaching' || stage === 'learn') {
    states.goal = 'done'; states.path = 'done'; states.learn = 'doing'
  } else if (stageIdx >= 0) {
    for (let i = 0; i < RUN_STAGE_ORDER.length; i++) {
      const name = RUN_STAGE_ORDER[i]
      if (i < stageIdx) states[name] = 'done'
      else if (i === stageIdx) states[name] = 'doing'
      else states[name] = 'todo'
    }
  } else if (stageIdx < 0 && stage) {
    // 未知阶段但有值（如 created）：全部 todo
  }
  return states
}

/** 阶段条文字摘要：如「Goal ✓ / Path 进行中 / Learn 待执行」 */
export function runStageSummary(input: RunStageBarInput): string {
  const states = runStageStates(input)
  const label: Record<RunStageName, string> = { goal: 'Goal', path: 'Path', learn: 'Learn' }
  const stText: Record<RunStageState, string> = { done: '✓', doing: '进行中', todo: '待执行', fail: '失败', skip: '—' }
  return RUN_STAGE_ORDER.map((n) => `${label[n]} ${stText[states[n]]}`).join(' / ')
}

/** 学习进度摘要：任务 done/total；无数据 → '' */
export function runTaskProgressText(p: { done: number; total: number } | null | undefined): string {
  if (!p || !Number.isFinite(p.total) || p.total <= 0) return ''
  return `任务 ${Math.min(Math.max(p.done, 0), p.total)}/${p.total}`
}

/** IP 展示：本机回环地址补中文说明（IPv6 `::1` / IPv4 `127.0.0.1` → 「(本机)」）。
    P3-27（设计评审）：先剥 IPv4-mapped IPv6 前缀 `::ffff:` 再比对本机地址——
    审计日志实查 30 行全为「::ffff:127.0.0.1」，此前只精确匹配裸值，本机归一漏掉该形态 */
export function ipText(ip?: string | null): string {
  const v = (ip || '').trim()
  if (!v) return '—'
  const bare = v.replace(/^::ffff:/i, '')
  if (bare === '::1' || bare === '127.0.0.1' || bare === 'localhost') return '127.0.0.1（本机）'
  return bare
}

/* ===== 课堂类型（2026-10-21）：tutor / review / extension =====
   复习课与延伸课不结算任务，此前在「教学会话」列表与学习者详情里与正课无法区分。
   文案/徽章单源在这里，平台页与学习者详情页共用；未知值回落原文、不猜。 */
export function sessionModeText(mode: string | null | undefined): string {
  const m = String(mode || 'tutor')
  if (m === 'tutor') return '正课'
  if (m === 'review') return '复习课'
  if (m === 'extension') return '延伸课'
  return m
}

export function sessionModeBadgeCls(mode: string | null | undefined): string {
  const m = String(mode || 'tutor')
  if (m === 'review') return 'mk-badge--info'
  if (m === 'extension') return 'mk-badge--ok'
  return 'mk-badge--muted'
}

/** 课堂类型悬停长释：说清「为什么不结算、为什么完成来源为空」 */
export function sessionModeTitle(mode: string | null | undefined): string {
  const m = String(mode || 'tutor')
  if (m === 'review') return '复习课：注入到期复习点，只完成复习流程，不结算任务（所以完成来源/完成方式通常为空）'
  if (m === 'extension') return '延伸课：正课达标后基于同一任务继续陪学，只完成延伸流程，不结算任务（所以完成来源/完成方式通常为空）'
  return '正课：正常课堂，完成后结算任务并产生完成来源/完成方式'
}

/* ---------- 路径调整建议：运营视角读法 ----------
   后端 advisory.ui.{title,body} 是发给学习者的文案（「建议先确认路径调整」「不会覆盖你已完成
   的内容」），直接搬进运营列表就变成对着学习者说话的句子。运营关心的是另三件事：这条建议处
   置到哪一步、因为什么触发、影响多大范围——学员端的建议标题只留作兜底。 */
export interface OpsAdvisoryLike {
  priority?: string | null
  recommendation?: string | null
  scope?: string | null
  reasonCodes?: string[] | null
  rationale?: string | null
  learnerResponse?: { action?: string | null; at?: string | null } | null
  ui?: { title?: string | null; body?: string | null } | null
}

const ADVISORY_RESPONSE_LABEL: Record<string, string> = {
  keep: '学习者选择保持原计划',
  later: '学习者选择稍后再看',
  preview: '学习者已查看建议、未确认',
}

/** 行内徽章：只在「仍需人看」与「学习者已决定保持原计划」两态之间分叉 */
export function advisoryOpsText(a: OpsAdvisoryLike | null | undefined): string {
  return a?.learnerResponse?.action === 'keep' ? '已保持计划' : '待确认调整'
}

export function advisoryOpsBadgeCls(a: OpsAdvisoryLike | null | undefined): string {
  if (a?.learnerResponse?.action === 'keep') return 'mk-badge--muted'
  /* 2026-12-08 视觉降噪：只有高优先级上色。中/低优先级此前分别发琥珀/蓝实心胶囊，
     在「总结·建议」列里两枚暖色块会压过左侧状态与右侧关注度——处置信息在悬停里一样读得到。 */
  return a?.priority === 'high' ? 'mk-badge--bad' : 'mk-badge--muted'
}

/** 悬停：优先级 · 影响范围 · 触发原因 · 建议动作 · 处置 —— 学员端长句退到末尾当证据 */
export function advisoryOpsTitle(a: OpsAdvisoryLike | null | undefined): string {
  if (!a) return '路径调整建议'
  const parts: string[] = [
    getReplanPriorityText(a.priority as never),
    getReplanScopeText(a.scope as never),
  ]
  const reasons = getReplanReasonCodeLabels(Array.isArray(a.reasonCodes) ? a.reasonCodes.map(String) : [])
  if (reasons.length) parts.push(`触发原因：${reasons.join('、')}`)
  if (a.recommendation) parts.push(`建议动作：${getReplanRecommendationText(a.recommendation as never)}`)
  const response = a.learnerResponse?.action ? ADVISORY_RESPONSE_LABEL[a.learnerResponse.action] : ''
  parts.push(`处置：${response || '未处置'}`)
  const detail = a.rationale || a.ui?.body || ''
  return detail ? `${parts.join(' · ')}。${detail}` : parts.join(' · ')
}
