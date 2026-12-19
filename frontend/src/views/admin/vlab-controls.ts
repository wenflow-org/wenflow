/**
 * 虚拟学习者会话生命周期模型（vlab-controls）
 *
 * 这是「虚拟学习者控制台」三层（列表 / 画像 / 会话座舱）共用的唯一操作模型：
 * 状态呈现、可用操作、确认文案全部在此定义，页面只负责渲染与绑定 handler，
 * 杜绝各层自画按钮导致语义漂移（此前「重试=清零」「停止=覆盖进度」的根因）。
 *
 * ── 生命周期状态机（与后端 virtual_sessions 对齐）────────────────────────────
 *   idle        无会话（或全部终态之外无活动会话）
 *   created     会话刚创建（currentStage=goal，尚未推进）
 *   running     进行中（goal/path/teaching 任一阶段；autopilot 可在跑）
 *   paused      running + teaching.paused（管理员冻结；无写入属预期，不算卡死）
 *   failed      已失败（可重试：从第一个未完成课程续传，保留已完成进度）
 *   abandoned   已终止/已回收（运维清理，可重试续传或删除）
 *   completed   已完成
 *
 * ── 操作语义（每操作一个确定后果，不覆盖已有进度）────────────────────────────
 *   start   启动新会话（一级列表「运行」= 新建一次实验会话，绝不影响旧会话）
 *   pause   暂停 = 冻结自动推进（仅 teaching 阶段 running 可用；暂停期间不被回收）
 *   resume  继续 = 解除冻结（仅清标志，不驱动执行；需再触发「自动」继续推进）
 *   step    推进 = 手动单步（当前阶段推进一步）
 *   auto    自动 = 自动推进当前会话（阶段级/全程档由页面细分）
 *   stop    停止 = 终态化 abandoned（不可恢复；确认后才会执行）
 *   retry   重试 = 从第一个未完成课程续传（保留 completedTasks/Path；确认后才会执行）
 *   delete  删除 = 级联删除（仅终态；不可恢复；确认后才会执行）
 *   cockpit 进入座舱（导航，非状态变更）
 *
 * 说明：后端已配套护栏——终止撤销会话租约（防复活）、执行入口认 abandoned（防推进）、
 * restart 保留任务进度（防清零）；本文件只负责把同一套语义呈现到界面。
 */

export type VsLifecycleState = 'idle' | 'created' | 'running' | 'paused' | 'failed' | 'abandoned' | 'completed'

export type VsControlKey = 'start' | 'pause' | 'resume' | 'step' | 'auto' | 'stop' | 'retry' | 'delete' | 'cockpit'

export interface VsStateMeta {
  /** 状态徽章主标签 */
  label: string
  /** 状态副文案（tooltip / 旁注） */
  hint: string
  /** 徽章色：ok 绿 / warn 琥珀 / bad 红 / muted 灰 */
  tone: 'ok' | 'warn' | 'bad' | 'muted'
}

export interface VsControlDef {
  key: VsControlKey
  /** 按钮主文案 */
  label: string
  /** 按钮副文案（title） */
  hint: string
  /** primary 主操作 / danger 危险操作 / 其余普通 */
  tone?: 'primary' | 'danger'
  /** 执行前的二次确认（统一文案，页面不得自行改词） */
  confirm?: { title: string; message: string; confirmText: string }
}

/** 状态呈现元数据（唯一来源）。
 *  2026-12-01 术语收口：统一为「未运行 / 运行中 / 已暂停 / 已完成」——
 *  此前列表写「已停止」、详情写「无活动会话」、卡面写「尚未运行」，同一个人三处三个词。 */
export const VS_STATE_META: Record<VsLifecycleState, VsStateMeta> = {
  idle:      { label: '未运行', hint: '尚无会话或全部会话已结束。可用「发起实验」开一轮', tone: 'muted' },
  created:   { label: '创建中', hint: '会话已创建，尚未开始推进（目标阶段起点）', tone: 'warn' },
  running:   { label: '运行中', hint: '学习推进中（目标 / 路径 / 教学）。可暂停或打开运行详情', tone: 'ok' },
  paused:    { label: '已暂停', hint: '管理员冻结：自动推进已停止，暂停期间没有新记录属正常，可继续或终止', tone: 'warn' },
  failed:    { label: '已失败', hint: '可重试：从第一个未完成课程续传，已完成进度保留', tone: 'bad' },
  abandoned: { label: '已终止', hint: '已被终止或回收。可重试续传或删除', tone: 'bad' },
  completed: { label: '已完成', hint: '学习路径全部完成。可打开运行详情查看', tone: 'ok' }
}

/** 操作定义（唯一来源；页面按状态过滤后渲染） */
export const VS_CONTROL_DEFS: Record<VsControlKey, VsControlDef> = {
  start: {
    key: 'start',
    label: '运行',
    hint: '启动一次新的实验会话（不影响已有会话）',
    tone: 'primary'
  },
  pause: {
    key: 'pause',
    label: '暂停',
    hint: '暂停学习推进（仅教学阶段可用，不会被自动回收）',
  },
  resume: {
    key: 'resume',
    label: '继续',
    hint: '解除冻结。需再次触发「自动」才会继续推进',
    tone: 'primary'
  },
  step: {
    key: 'step',
    label: '推进一步',
    hint: '手动推进一个步骤（当前会话原地前进）',
  },
  auto: {
    key: 'auto',
    label: '自动',
    hint: '自动推进当前会话（推进一个阶段还是推进到底，请在运行详情中选择）',
    tone: 'primary'
  },
  stop: {
    key: 'stop',
    label: '终止',
    /* 2026-12-10 启停走查：动作按实现改回「会话级终止」。落地是标记 abandoned + 撤租约，
       不是只停教学循环——旧文案「终止当前学习」会让读者在目标阶段误以为还有一条学习循环可停。 */
    hint: '终止当前会话（不可恢复，数据保留）。与「暂停」不同：暂停可继续，终止后会话结束，可重试续传或删除',
    tone: 'danger',
    confirm: {
      title: '终止会话',
      message: '将终止当前会话并标记为已终止，数据保留。\n终止后不可恢复，可重试续传或删除。确认？',
      confirmText: '终止'
    }
  },
  retry: {
    key: 'retry',
    label: '重试',
    hint: '从第一个未完成课程续传（已完成课程与路径进度保留，本课重开）',
    tone: 'primary',
    confirm: {
      title: '重新开始学习',
      message: '将重开当前课程的教学会话（本课重新开始）。\n已完成课程与 Path 进度会保留，从第一个未完成课程续传。确认？',
      confirmText: '重新开始'
    }
  },
  delete: {
    key: 'delete',
    label: '删除',
    /* F22（2026-10-15）：原文「全部数据」超出实现（会话+课堂/路径才删），按实际范围写，
       并写明保留面——按 userId 键控的记忆/误解记录与 agent_call_logs 调用遥测不随会话删。
       文案门禁：分号拼接拆成两句、内部词「账本」改说「误解记录」 */
    hint: '删除该会话及其课堂/路径数据。该学习者的记忆、误解记录与调用遥测保留（仅限已结束的会话，不可恢复）',
    tone: 'danger',
    confirm: {
      title: '删除会话',
      message: '将删除该会话及其课堂记录、目标对话与学习路径。\n该学习者的记忆、误解记录与调用遥测会保留。此操作不可撤销。确认？',
      confirmText: '删除'
    }
  },
  cockpit: {
    key: 'cockpit',
    label: '查看运行 →',
    hint: '打开运行详情查看细粒度控制与过程'
  }
}

/** 各状态允许出现的操作（守卫：操作只在合法状态出现，杜绝「能点但会出人意料」） */
const CONTROLS_BY_STATE: Record<VsLifecycleState, VsControlKey[]> = {
  idle:      ['start', 'cockpit'],
  created:   ['start', 'stop', 'cockpit'],
  running:   ['pause', 'auto', 'step', 'stop', 'cockpit'],
  paused:    ['resume', 'stop', 'cockpit'],
  failed:    ['retry', 'stop', 'delete', 'cockpit'],
  abandoned: ['retry', 'stop', 'delete', 'cockpit'],
  completed: ['delete', 'cockpit']
}

/** 后端 currentStage 的「教学」枚举（历史日志里还有 learn/teach 别名） */
const TEACHING_STAGES = new Set(['teaching', 'learn', 'teach'])

/** 按状态取可用操作定义（页面渲染唯一入口）
 *
 *  `stage` 传入后端 currentStage 时，会按阶段能力收窄：pause 只在教学阶段有意义——
 *  后端 `/sessions/:id/pause` 对 goal/path 直接 409「仅教学（teaching）阶段支持暂停」
 *  （paused 标志只有 learn 自动循环消费）。不传 stage 时保持旧的按状态全集，
 *  供没有阶段信息的调用点使用。 */
export function vlabControlsFor(
  state: VsLifecycleState,
  opts: { stage?: string | null } = {}
): VsControlDef[] {
  const stage = String(opts.stage || '').toLowerCase()
  return (CONTROLS_BY_STATE[state] || [])
    .filter((k) => !(k === 'pause' && stage && !TEACHING_STAGES.has(stage)))
    .map((k) => VS_CONTROL_DEFS[k])
}

/** 从会话字段推导生命周期状态（前端统一口径；paused 由 teaching.paused 派生）
 *
 *  2026-10-19 运营走查：这个函数此前**没有任何视图调用** —— 画像页与座舱各写了一份等价派生，
 *  座舱那份（lifeStateCockpit）比状态徽章那份（runLifecycleState）少两个分支，同一个会话的
 *  顶栏按钮簇与「运行状态」卡因此可能给出不同状态词。现在它是唯一实现：派生一律走这里。
 *
 *  分支顺序即优先级（与后端语义对齐）：
 *  ① 会话终态（completed/failed/abandoned）优先——租约已撤，别的标志不再改变结论；
 *  ② 紧急停止 teaching.manualStop（会话可能仍记 failed，但对运营已是「被终止」）；
 *  ③ 管理员暂停 teaching.paused（会话仍是 running，但没有新记录属预期）；
 *  ④ 自动驾驶 stopped（驱动停了、会话还在 → 同属「已暂停」）；
 *  ⑤ created / running；
 *  ⑥ 其余（含未加载）→ idle。 */
/**
 * 进程重启把自动运行打断（VLAB-01）：新对账写 `stopped` + lastError=进程重启已中断…；
 * 旧对账/历史数据写 `idle` + lastError=进程重启…。两种都表示「已暂停（可继续运行）」，
 * 不能把 idle 形态读成未运行——否则座舱/列表/画像运行记录三处状态打架。
 */
export function isAutopilotInterrupted(status?: string | null, lastError?: string | null): boolean {
  const st = String(status || '')
  return (st === 'stopped' || st === 'idle') && /进程重启/.test(String(lastError || ''))
}

/**
 * 画像「运行记录」行是否按「已暂停（可继续）」展示：自动驾驶 stopped / 进程重启中断
 * （含旧对账的 idle + 进程重启…）/ 课堂内暂停。与后端 classifySessionRunPhase 同一口径。
 */
export function isRunPausedByAutopilot(run: {
  autopilot?: { status?: string | null; lastError?: string | null } | null
  teaching?: { paused?: boolean | null } | null
} | null | undefined): boolean {
  if (!run) return false
  const st = String(run.autopilot?.status || '')
  return st === 'stopped' || isAutopilotInterrupted(st, run.autopilot?.lastError) || run.teaching?.paused === true
}

export function deriveVsLifecycleState(input: {
  status?: string | null
  teachingPaused?: boolean
  /** 紧急停止（teaching.manualStop）：会话 status 可能仍是 failed，展示为「已终止」 */
  manualStopped?: boolean
  /** 自动驾驶状态：stopped = 驱动器停了（会话未结束），展示为「已暂停」 */
  autopilotStatus?: string | null
  /** 进程重启中断（含旧对账的 idle 形态）：同样落「已暂停/可继续」，不是未运行 */
  autopilotInterrupted?: boolean
}): VsLifecycleState {
  const st = String(input.status || '')
  if (st === 'completed' || st === 'failed' || st === 'abandoned') return st
  if (input.manualStopped) return 'abandoned'
  if (input.teachingPaused) return 'paused'
  if (input.autopilotInterrupted) return 'paused'
  if (String(input.autopilotStatus || '') === 'stopped') return 'paused'
  if (st === 'created') return 'created'
  if (st === 'running') return 'running'
  return 'idle'
}

/** 画像级派生：从会话流水聚合出「这个人现在处于哪一态」（多会话取最活跃的一条）。
 *  与单会话版同住本文件，保证状态语义与可用动作矩阵永远同源。
 *  failed/abandoned 在 tone=bad 下合并展示（既有产品取舍）。
 *
 *  优先级（2026-11-08 审计统一）：**在推进的会话优先**——只要有一条在跑就是「进行中」，
 *  只有在跑的会话全被冻结时才是「已暂停」。此前是 paused 优先（任一条 paused 即判 paused），
 *  与列表页 `runPhaseOf`（读后端 classifySessionRunPhase 的计数，running → stalled → paused）
 *  反向：一个学习者「1 条在推进 + 1 条被冻结」在列表读「进行中」、点进详情读「已暂停」，
 *  同一个人的两页两态。三票都指向 running 优先：列表页、后端分类、以及本函数的注释原文
 *  「多会话取最活跃的一条」（paused 优先等于取最不活跃的一条）。单会话语义不变。 */
export function deriveVsLifecycleStateFromRuns(
  runs: ReadonlyArray<{ result?: string | null; tone?: string | null; paused?: boolean | null }>
): VsLifecycleState {
  if (!runs.length) return 'idle'
  const live = (r: { result?: string | null }) => r.result === 'running' || r.result === 'created'
  const liveRuns = runs.filter(live)
  if (liveRuns.some((r) => !r.paused)) return 'running'
  if (liveRuns.length) return 'paused'
  if (runs.some((r) => r.tone === 'bad')) return 'failed'
  if (runs.some((r) => r.tone === 'ok')) return 'completed'
  return 'idle'
}
