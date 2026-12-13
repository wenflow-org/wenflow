/**
 * 数据流水线模型（DataFlowGraph 专用）
 *
 * 把编排阶段重建为一条「数据旅程」：
 *   上游交接 → 入口整装（桥接分发）→ Agent 内部 Skill 链（输入/产出 + 内部流转边）
 *   → 出口交接（交给下一阶段）
 *
 * 事实源与语义（与后端字段路由矩阵一致，不造数据）：
 * - routing 行 = 「agentId 产出的 fieldId，handoff 交给哪些目标」（agentId ∈ skill:* 或 &lt;stage&gt;-agent）
 * - 步骤顺序 = 编排文件 defSteps（代码服务 step 不置 unresolved：服务本就不在 Agent 名册，
 *   挂「未解析」会被读成故障；真正查不到的 agent 才标注）
 * - 调用统计 = 运行时 agent/skill 节点（liveTopoNodes），桥接 agent 为其下 skill 聚合
 */
/* ================= 常量 ================= */

import { auxConsumeNote, auxProductNote } from './orchestratorCopy'

/**
 * 阶段详情（后端 /admin/field-routings/stages/:stage 的响应形状）。
 *
 * 2026-12-08 审计：原定义在 fieldFlowLayout.ts，但该文件除 `shortName` / `StageDetailLike`
 * 外全是未接线的旧布局实现（computeLayouts / buildStage 等零引用），已删除；本类型与
 * shortName 迁到真正使用它们的 dataFlow.ts。
 */
export interface StageDetailLike {
  stage: string
  /** 编排文件是否可写（后端探测；缺省按可写，兼容旧响应） */
  writable?: boolean
  fields: Array<{
    fieldId: string
    valueType?: string
    promptRole?: string
    description?: string | null
    pathInRawOutput?: string | null
    persistKey?: string | null
    /** 编排文件声明的数据族（2026-12-10）：缺省时按 fieldId 首段推，扁平键各成一族 */
    family?: string | null
    /** 落库元数据（family 同时存在这里；后端老版本只回这个，作为兼容回退） */
    metadata?: { family?: string | null } | null
  }>
  agents: Array<{ agentId: string; description?: string }>
  routings: Array<{
    agentId: string
    fieldId: string
    render: string
    handoff: string | string[] | null
    internal: boolean
    accumulate: boolean
    locks?: { level?: string }
    notes?: string | null
  }>
  /** promptRole 人话表：后端 yaml-vocabulary 单源，随本接口下发一次（不随阶段变化）。
   *  分组字段表的「字段角色」列消费它；旧响应可能不带，故可选。 */
  promptRoleMeta?: Array<{ id: string; label: string; hint: string }>
}

/** 长字段名缩写：保留前 2 段 + 末段 */
export function shortName(fieldId: string) {
  const parts = fieldId.split('.')
  if (parts.length <= 3) return fieldId
  return `${parts.slice(0, 2).join('.')}…${parts[parts.length - 1]}`
}

export const STAGE_ORDER = ['goal', 'path', 'teaching', 'profile', 'simulation'] as const
export const STAGE_LABELS: Record<string, string> = {
  goal: '澄清', path: '规划', teaching: '教学', profile: '画像', simulation: '仿真',
}

/** 数据族（fieldId 首段）→ 身份色；未收录的按稳定哈希落入调色板 */
const FAMILY_COLORS: Record<string, string> = {
  understanding: '#2f6ae0',     // 目标理解 · 蓝
  clarification: '#4f46e5',     // 澄清契约 · 靛蓝（唯一真相源，独立成族）
  confirmedProposal: '#0ea5e9', // 确认提案 · 天蓝
  confidenceScores: '#0891b2',  // 置信 · 青
  structuredData: '#2563eb',
  core: '#64748b',              // 会话核心 · 灰
  state: '#64748b',             // 回合状态 · 灰（平台状态机，非模型产出）
  normalizedInput: '#8b5cf6',   // 标准化输入 · 紫
  cognitiveCore: '#0d9488',     // 认知核心 · 青绿
  milestones: '#059669',        // 里程碑 · 绿
  path: '#16a34a',              // 路径 · 绿
  subtasks: '#65a30d',          // 子任务 · 橄榄
  previousMilestone: '#4d7c0f',
  analysis: '#e11d48',          // 学习者分析 · 玫红
  control: '#dc2626',           // 控制信号 · 红
  knowledge: '#b45309',         // 知识 · 琥珀
  pedagogy: '#d97706',          // 教学法 · 橙
  reply: '#f59e0b',             // 回复语 · 琥珀
  classroomContext: '#7c3aed',  // 课堂上下文 · 紫
  controls: '#9333ea',
  evaluation: '#db2777',        // 学习评估 · 粉
  summary: '#c026d3',           // 课后总结 · 紫红
  learner: '#a21caf',
  snapshot: '#1d4ed8',          // 学习者快照 · 靛
  profile: '#4338ca',           // 画像 · 靛蓝
  blockedFoundations: '#b45309',
  conceptLedger: '#ca8a04',
  knowledgeStateSummary: '#92400e',
  recurringConfusions: '#9a3412',
  reusableFoundations: '#a16207',
  transferSignals: '#854d0e',
  personaSeed: '#c2410c',
  consistencyNotes: '#ea580c',
  emotion: '#fb7185',
  learnerFeedback: '#f472b6',
  learnerState: '#be185d',
  memoryDelta: '#9f1239',
  masteredConcepts: '#166534',
  selfCalibration: '#3f6212',
  struggleConcepts: '#7c2d12',
  reaction: '#f43f5e',
  visibleRequestedChanges: '#e11d48',
  evidence: '#57534e',
  findings: '#78716c',
  recommendations: '#a8a29e',
  scores: '#35353a',
  verdict: '#44403c',
  debug: '#94a3b8',
}

/** 兜底调色板（未收录数据族按稳定哈希取色，同一族恒同色） */
const PALETTE = [
  '#2f6ae0', '#0d9488', '#d97706', '#7c3aed', '#e11d48',
  '#0ea5e9', '#65a30d', '#9333ea', '#b45309', '#0891b2',
  '#c026d3', '#16a34a', '#dc2626', '#2563eb',
]

/** fieldId → 数据族名（首段；无点号则整体） */
/** 字段的数据族：声明优先（fields[].family → metadata.family），缺省按 fieldId 首段 */
function declaredFamily(f?: { family?: string | null; metadata?: { family?: string | null } | null }): string | null {
  return f?.family || f?.metadata?.family || null
}

export function familyOf(fieldId: string): string {
  const i = fieldId.indexOf('.')
  return i > 0 ? fieldId.slice(0, i) : fieldId
}

/** 稳定哈希 → 数据族色 */
export function familyHue(family: string): string {
  const known = FAMILY_COLORS[family]
  if (known) return known
  let h = 0
  for (let i = 0; i < family.length; i++) h = (h * 31 + family.charCodeAt(i)) >>> 0
  return PALETTE[h % PALETTE.length]
}

/* ================= 分组（画布默认视觉单元） ================= */

/**
 * 字段分组：按 fieldId 首段（数据族 / namespace）聚合。
 *
 * 2026-12-02 用户走查：单阶段画布把 29 条叶子字段全平铺，右栏被拉成一根细条，
 * 画布被迫缩到 74%。默认只出 4–6 行分组，点开某组才展开叶子字段。
 */
export interface FlowChipGroup {
  family: string
  hue: string
  chips: FlowChip[]
  count: number
  /** 组内是否有字段向其它 Skill / 阶段移交（组头标 ↗） */
  hasHandoff: boolean
  /** 组内是否有累积进学习者状态的字段（组头标「累」） */
  hasAccumulate: boolean
  /** 组内是否含内部字段（组头标「内」） */
  hasInternal: boolean
  /** 组内是否有后端派生字段（组头标「派生」）。2026-12-09：与模型真实产出区分开 */
  hasDerived: boolean
}

/** 按数据族分组；组序按字段数降序（大族先读），同数按族名稳定排序。 */
export function groupChips(chips: FlowChip[]): FlowChipGroup[] {
  const map = new Map<string, FlowChipGroup>()
  for (const c of chips) {
    let g = map.get(c.family)
    if (!g) {
      g = {
        family: c.family,
        hue: c.hue,
        chips: [],
        count: 0,
        hasHandoff: false,
        hasAccumulate: false,
        hasInternal: false,
        hasDerived: false,
      }
      map.set(c.family, g)
    }
    g.chips.push(c)
    g.count += 1
    if (c.handoffTargets.length) g.hasHandoff = true
    if (c.accumulate) g.hasAccumulate = true
    if (c.internal) g.hasInternal = true
    if (c.role === 'derived-presentation') g.hasDerived = true
  }
  return [...map.values()].sort((a, b) => (b.count - a.count) || a.family.localeCompare(b.family))
}

/* ================= 类型 ================= */

/** 字段卡 = 一条 routing 行的投影（产出方 + 去向）；同一条卡可在多个槽位渲染（产出/输入/出口） */
export interface FlowChip {
  id: string            // `${agentId}\0${fieldId}` —— 全图唯一
  agentId: string       // 产出方（skill:*/<stage>-agent/服务）
  fieldId: string
  short: string         // 展示缩写
  family: string
  hue: string
  description: string
  valueType: string
  role: string
  render: string
  internal: boolean
  accumulate: boolean
  locked: boolean
  lockLevel: string
  handoffTargets: string[]
  pathInRawOutput: string
  persistKey: string
  notes: string
  /** 去向标签（渲染用，按目标归类）：内部 skill / 出口 / 阶段 */
  toTags: Array<{ label: string; target: string; kind: 'skill' | 'bridge' | 'stage' | 'agent' }>
}

export interface FlowStep {
  index: number              // 展示顺序（1 起；sidecar 不占主序号，index=0）
  agentId: string
  kind: 'skill' | 'service' | 'service-group' | 'bridge-entry' | 'cross-agent' | 'orphan' | 'aux'
  /** 编排定义声明的紧凑分组键（collapseGroup）：连续同组的步骤在画布上合成一张胶囊卡 */
  collapseGroup?: string
  collapseLabel?: string
  /** service-group 的成员（执行序保留；胶囊展开即这张列表） */
  children?: FlowStep[]
  /** 服务侧/异步旁路：契约里有、但不在 agent defSteps 内的 skill（如 path-reviewer / path-kc-mapping）。
   *  它们有字段路由、但不是主链步骤，不参与主步骤编号。 */
  sidecar?: boolean
  name: string               // 显示名（编排定义 displayName 优先，其次 resolved，最后 agentId）
  role?: string
  loopOver?: string
  condition?: string
  /** 业务相位（编排定义 phase）：build 装配 / open 开场 / loop 回合循环 / close 收尾。
   *  缺省 = 该编排没有声明相位，画布不分组（01/02 这种线性阶段保持原样）。 */
  phase?: string
  /** 这一步产出的运行时对象（非字段路由）：代码服务 / aux 的产物不进 routing 表，
   *  但 definition.variableGraph 里已声明，这里透出来避免「0 产出」被读成「什么都没做」。 */
  internalVars?: string[]
  /** 编排定义声明的「这个对象的消费方」（step.feeds）：画布用来画虚线对象边。
   *  它不是字段路由——对象是直接传参进去的，所以单独一种线型，不和芯片边混读。 */
  feeds?: string[]
  /** 这一步内部调用的 LLM skill（step.callsSkills）：代码服务不等于纯代码 */
  callsSkills?: string[]
  /** 代码服务的人话说明（后端编排定义里的 summary）；Skill 步骤没有 */
  summary?: string
  /** aux 型 skill 的产物去向说明（2026-12-09）：这类 skill 在 skills.yaml 登记为 kind: aux，
   *  按既有设计「不进字段路由」，所以图上 0 输入 0 产出是**如实**的——
   *  但字面「0 产出」会被读成「它什么都没做」。用一句话说明产物实际去了哪。 */
  auxNote?: string
  /** aux 卡的第二行：声明的输入来源（编排层注入，无路由行）——见 orchestratorCopy.AUX_CONSUME_NOTE */
  auxConsume?: string
  unresolved: boolean
  inputs: FlowChip[]         // 流入本步骤的字段（routing.handoff ∋ agentId）
  outputs: FlowChip[]        // 本步骤产出的字段（routing.agentId = agentId / bridge 归属）
  /** 步骤归属阶段（cross-agent 步骤标记来自其它阶段） */
  fromStage?: string
}

export interface FlowEdge {
  id: string
  from: string               // 源 chipId
  to: string                 // 目标 chipId（exit/entry 虚拟槽用固定 id）
  /** 内部边的目标步骤 agentId：同一字段流向多个 Skill 时，每条边各自保留目标卡 */
  toAgent?: string
  fieldId: string
  hue: string
  kind: 'internal' | 'exit' | 'entry'
}

export interface StageFlow {
  stageId: string
  stageName: string
  agentId: string
  fieldCount: number         // 该阶段字段定义数（去重）
  entry: FlowChip[]          // 上游 → 本阶段的字段（跨阶段）
  entryFrom: { stageId: string; stageName: string } | null
  exit: FlowChip[]           // 本阶段 → 下游的字段（跨阶段）
  exitTo: { stageId: string; stageName: string } | null
  /** 出口性质（2026-12-10）：stage=交给下游阶段 / state=写回学习者状态 / orchestrator=回传本阶段编排层 */
  exitKind?: 'stage' | 'state' | 'orchestrator'
  steps: FlowStep[]
  edges: FlowEdge[]
  /** 折叠成员 → 胶囊卡 id：连线锚点据此从成员卡改挂到胶囊（不折叠时为空对象） */
  collapseAlias?: Record<string, string>
  families: Array<{ name: string; hue: string; count: number }>
  /** 本阶段全部字段路由行（同一字段可被多个 agent 产出/消费，故 chip 可重复）。
   *  字段表视图（StageFieldTable）按此逐行渲染；画布视图不读它。
   *  可选：早期构造的测试 fixture 不带这一项，消费侧按空数组兜底。 */
  routings?: FlowChip[]
}

export interface DefStepLike {
  step?: number
  agentId?: string
  /** 编排定义里的步骤类型（service / skill / agent）：跨阶段引用与服务的判定要用 */
  kind?: string
  role?: string
  loopOver?: string
  condition?: string
  summary?: string
  /** 业务相位（编排定义显式声明）：build 装配 / open 开场 / loop 回合循环 / close 收尾。
   *  这是「这一步什么时候会跑」的唯一声明，画布据此分组；没声明的阶段不画相位带。 */
  phase?: string
  /** 覆盖显示名。代码服务在 Agent 名册里查不到，resolved.displayName 会退回机器 id
   *  （`AITeachingCoordinator.submitCheckpoint` 在 300px 卡里会断成 submitCh/eckpoint），
   *  由编排定义在这里给中文业务名，机器 id 留在卡头下方等宽小字里备查。 */
  displayName?: string
  /** 指向本编排 `variableGraph` 的键：这一步产出的**运行时对象**（非路由字段，代码直接消费） */
  variableNode?: string
  /** 运行时对象喂给哪些步骤（2026-12-10）：与 variableNode 配套，边由画布画成虚线 */
  feeds?: string[]
  /** 这一步内部发起的 LLM skill 调用（2026-12-10）：「代码服务」不等于零模型调用，
   *  如 TeachingContextBuilder 内部会调 profile-learning-predict。卡上据此标注。 */
  callsSkills?: string[]
  /** 紧凑分组（2026-12-10）：连续同组的步骤在画布上合成一张胶囊卡（只影响展示） */
  collapseGroup?: string
  /** 胶囊卡的组名（写在组内首步；缺省用首步的名字） */
  collapseLabel?: string
  resolved?: { displayName?: string; kind?: string; unresolved?: boolean }
}

/* ================= 构建 ================= */

/** 去向标签的展示序（数据流先后：本阶段内部 Skill → 出口闸口 → 其它 agent → 交出阶段）。
    排序键只此一份，与编排文件里 handoff 的书写顺序无关。 */
const TAG_KIND_RANK: Record<FlowChip['toTags'][number]['kind'], number> = {
  skill: 0, bridge: 1, agent: 2, stage: 3,
}

function toTagsOf(targets: string[], stageId: string): FlowChip['toTags'] {
  const out: FlowChip['toTags'] = []
  for (const t of targets) {
    if (t === `${stageId}-agent`) {
      out.push({ label: '汇入出口', target: t, kind: 'bridge' })
      continue
    }
    if (t.startsWith('skill:')) {
      out.push({ label: t.replace(/^skill:/, ''), target: t, kind: 'skill' })
      continue
    }
    if (STAGE_ORDER.includes(t as (typeof STAGE_ORDER)[number])) {
      out.push({ label: `交给 ${STAGE_LABELS[t] || t} 阶段`, target: t, kind: 'stage' })
      continue
    }
    out.push({ label: t, target: t, kind: 'agent' })
  }
  /* 2026-11-02 评审：同一节点里相邻两行的去向标签顺序会不一样（先「汇入出口」再 Skill、
     隔壁行反过来）——因为原序 = 编排文件里 handoff 的原序。按 kind 排一遍后，
     一列读下来顺序固定；平级再按标签兜平。 */
  return out.sort((a, b) => (TAG_KIND_RANK[a.kind] - TAG_KIND_RANK[b.kind]) || a.label.localeCompare(b.label))
}

/** 阶段身份集合：阶段名 / <stage>-agent / 阶段内全部 skill（handoff 目标判定） */
function identityOf(stageId: string, agents: string[]): Set<string> {
  return new Set([stageId, `${stageId}-agent`, ...agents])
}

export function buildStageFlow(
  stageId: string,
  detail: StageDetailLike,
  detailsById: Record<string, StageDetailLike | null>,
  defSteps: DefStepLike[],
  stageNames: Record<string, string>,
  /** 编排定义里的 variableGraph（`{ 节点键: [运行时对象] }`）：代码服务/aux 的产物不进
   *  字段路由，只在这里声明。steps[].variableNode 指向它的键。 */
  variableGraph?: Record<string, string[]>,
  /** Agent 名册的中文名（`skill:xxx` → 「学习状态复盘」）。
   *  旁路/跨阶段 skill 不在 defSteps 里，没有 resolved 可查，卡题只能退回机器 id
   *  （03 的收尾行与学情的底部三个旁路卡都踩过）。名册是唯一的中文来源，按需传入。 */
  agentNames?: Record<string, string>,
): StageFlow {
  const stageName = stageNames[stageId] || STAGE_LABELS[stageId] || stageId
  const agentId = `${stageId}-agent`
  const myAgents = detail.agents.map((a) => a.agentId)
  const myIdentity = identityOf(stageId, myAgents)
  const fieldById = new Map(detail.fields.map((f) => [f.fieldId, f]))

  const chipOf = (r: StageDetailLike['routings'][number]): FlowChip => {
    const f = fieldById.get(r.fieldId)
    return {
      id: `${r.agentId}\0${r.fieldId}`,
      agentId: r.agentId,
      fieldId: r.fieldId,
      short: shortName(r.fieldId),
      // 声明优先（fields[].family），缺省退回 fieldId 首段——扁平键（headline/paceHint）没有
      // 命名空间，不声明就只能一个字段一族，画布上平铺成 7 行裸英文键。
      family: declaredFamily(f) || familyOf(r.fieldId),
      hue: familyHue(declaredFamily(f) || familyOf(r.fieldId)),
      description: f?.description || '',
      valueType: f?.valueType || '',
      role: f?.promptRole || '',
      render: r.render,
      internal: r.internal,
      accumulate: r.accumulate,
      locked: r.locks?.level === 'system-locked' || r.locks?.level === 'structure-locked',
      lockLevel: r.locks?.level || 'fully-editable',
      handoffTargets: Array.isArray(r.handoff) ? r.handoff : r.handoff ? [r.handoff] : [],
      pathInRawOutput: f?.pathInRawOutput || '',
      persistKey: f?.persistKey || '',
      notes: r.notes || '',
      toTags: toTagsOf(Array.isArray(r.handoff) ? r.handoff : r.handoff ? [r.handoff] : [], stageId),
    }
  }

  const allRoutings = detail.routings.map(chipOf)

  /* ----- 入口：其它阶段 handoff 指向本阶段身份（阶段名 / agent / 阶段内 skill） ----- */
  const entry: FlowChip[] = []
  let entryFrom: StageFlow['entryFrom'] = null
  for (const sid of STAGE_ORDER) {
    if (sid === stageId) continue
    const d = detailsById[sid]
    if (!d) continue
    for (const r of d.routings) {
      const targets = Array.isArray(r.handoff) ? r.handoff : r.handoff ? [r.handoff] : []
      if (!targets.some((t) => myIdentity.has(t))) continue
      entry.push(chipOf(r))
    }
    if (entry.length && !entryFrom) {
      entryFrom = { stageId: sid, stageName: stageNames[sid] || STAGE_LABELS[sid] || sid }
    }
  }
  // entry 去重（同字段可能被多目标命中同一来源？按 id 去重）
  const entryUnique = new Map<string, FlowChip>()
  for (const c of entry) entryUnique.set(c.id, c)

  /* ----- 出口：本阶段基座 agent 交接给其它阶段的字段 ----- */
  const bridgeChips = allRoutings.filter((c) => c.agentId === agentId)
  const exit: FlowChip[] = []
  let exitTo: StageFlow['exitTo'] = null
  for (const c of bridgeChips) {
    const cross = c.handoffTargets.find((t) => STAGE_ORDER.includes(t as (typeof STAGE_ORDER)[number]) && t !== stageId)
    if (!cross) continue
    exit.push(c)
    if (!exitTo) exitTo = { stageId: cross, stageName: stageNames[cross] || STAGE_LABELS[cross] || cross }
  }
  // 链尾阶段：桥接 agent 只吸收不转交（累积进学习者状态）——右侧仍给一个出口节点，
  // 说明「数据到这里写回状态库」，不再让画布右半边空着。
  let exitKind: 'stage' | 'state' | 'orchestrator' = exitTo ? 'stage' : 'state'
  if (!exitTo) {
    const stateChips = bridgeChips.filter((c) => c.accumulate || c.persistKey)
    if (stateChips.length) exit.push(...stateChips)
    for (const c of allRoutings) {
      for (const t of c.toTags) {
        if (t.kind === 'bridge') t.label = '累积到学习者状态'
      }
    }
  }
  /* 编排层汇总（2026-12-10）：仿真阶段没有 `<stage>-agent` 的路由行，但 32 条 routing
     全部 `handoff: simulation-agent`——字段是「回传给本阶段编排层」，不是写回状态库，
     也不是交给下一个阶段。旧逻辑只从桥接行取出口，这里一条都取不到 ⇒ 整张图 0 条线。
     这类阶段的出口 = 所有 handoff 指向本阶段 agent 的产出（按字段去重），标签写「编排层汇总」。 */
  if (!exit.length && !bridgeChips.length) {
    const sink = new Map<string, FlowChip>()
    for (const c of allRoutings) {
      if (c.agentId === agentId) continue
      if (!c.handoffTargets.includes(agentId)) continue
      if (!sink.has(c.fieldId)) sink.set(c.fieldId, c)
    }
    if (sink.size) {
      exit.push(...sink.values())
      exitKind = 'orchestrator'
    }
  }

  /* ----- 步骤：编排 defSteps 顺序（服务/跨阶段步骤如实展示） ----- */
  const stepAgents = new Set(detail.agents.filter((a) => a.agentId !== agentId).map((a) => a.agentId))
  /** 桥接分发字段：闸口 → 内部 Skill（如 normalizedInput.* → skills）；跨阶段只进出口卡 */
  const bridgeDistribute = bridgeChips.filter((c) => c.handoffTargets.some((t) => stepAgents.has(t)))
  /** 跨阶段引用：步骤 agent 归属其它阶段（仿真链会内嵌 path-agent / teaching-agent） */
  const ownerStageOf = (a: string): string | null => {
    for (const sid of STAGE_ORDER) {
      if (sid === stageId) continue
      const d = detailsById[sid]
      if (d?.agents?.some((x) => x.agentId === a)) return sid
    }
    return null
  }
  const defList: DefStepLike[] = Array.isArray(defSteps) ? defSteps : []
  const defAgentSet = new Set(defList.map((d) => d.agentId).filter((a): a is string => !!a))
  const stepOrder: Array<{ agentId: string; def?: DefStepLike }> = []
  const seen = new Set<string>()
  // 桥接分发步骤：bridge 直连内部 skill 的字段（如 normalizedInput.* → skills）
  if (bridgeDistribute.length) {
    stepOrder.push({ agentId })
    seen.add(agentId)
  }
  for (const d of defList) {
    const a = d.agentId || ''
    if (!a || seen.has(a)) continue
    stepOrder.push({ agentId: a, def: d })
    seen.add(a)
  }
  for (const a of stepAgents) {
    if (seen.has(a)) continue
    stepOrder.push({ agentId: a })
    seen.add(a)
  }

  const steps: FlowStep[] = []
  let mainIndex = 0

  stepOrder.forEach((item) => {
    const a = item.agentId
    const def = item.def
    const isBridge = a === agentId
    const isSkill = stepAgents.has(a)
    // 服务侧/异步旁路：有契约、有字段路由，但不在 agent defSteps 内。
    // 这类 skill 不是主链步骤，不能占用主步骤序号（否则编排图会把 reviewer/kc-mapping 画成第 3/4 步）。
    const isSidecar = isSkill && !isBridge && !defAgentSet.has(a)
    /* aux 型 skill（2026-12-09）：在 agent defSteps 里出现，但**不在本阶段 contracts**
       （因此没有 fields/routings 声明）。skills.yaml 把这类登记为 kind: aux，
       既有设计明确「aux 不进字段路由」——所以图上 0 输入 0 产出是如实的，
       但字面「0 产出」会被读成「它什么都没做」。
       实测两例：teaching-opening（开场白直接进会话消息）、teaching-exit-ticket
       （终检题进 sessionArtifacts）。这里把它们与「真孤儿」区分开。 */
    const isAux = !isSkill && !isBridge && defAgentSet.has(a) && a.startsWith('skill:') && !!def
    // 闸口卡只显示「分发给内部 Skill」的字段；跨阶段行为出口卡内容，不混入
    const outputs = isBridge ? bridgeDistribute : allRoutings.filter((c) => c.agentId === a)
    // 输入：跳过桥接派生（闸口只分发不消费），其它步骤 = 路由指向本步骤的字段
    /* 上游移交**直接指向本阶段某个 skill**（2026-12-10）：学情与记忆没有交接装配器
       （profile.yaml 注释：原 handoff:[profile] 是永不执行的声明，见 #180），teaching-agent
       的 knowledgeStateSummary 实际交给的是 `skill:profile-learning-predict`。这类字段
       以前既不在入口边里（entry 边只认桥接闸口），也不在卡片输入组里——入口卡上那个
       「1 移交」永远悬空。把上游字段并入目标卡的输入组，入口才和主链对得上号。 */
    const entryInputs = isBridge
      ? []
      : [...entryUnique.values()].filter((c) => c.handoffTargets.includes(a))
    const inputs = isBridge
      ? []
      : [...allRoutings.filter((c) => c.agentId !== a && c.handoffTargets.includes(a)), ...entryInputs]
    const resolvedName = def?.resolved?.displayName || ''
    const owner = isSkill || isBridge ? undefined : ownerStageOf(a)
    // orphan：已注册 agent（agents 清单），但无字段契约（0 routing 行）
    // 如实呈现为「无契约 Skill」：标注 no-contract 而非误导性「0 产出」。
    // 2026-11-11（困惑测试 #58）：原守卫多写了 `&& !def`，把「在 defSteps 但 0 进 0 出」的
    // Skill（如 teaching-opening，产出直接进会话消息）漏回通用卡，打出字面「0 产出」。
    const isOrphan = isSkill && !outputs.length && !inputs.length
    const kind = isBridge ? 'bridge-entry' as const
      : isOrphan ? 'orphan' as const
        : isAux ? 'aux' as const
          : isSkill ? 'skill' as const
            : owner ? 'cross-agent' as const
              : (def?.resolved?.kind === 'service' ? 'service' as const : 'skill' as const)
    const name = isBridge
      ? `${stageName}入口`
      : (def?.displayName || resolvedName || agentNames?.[a] || a.replace(/^skill:/, ''))
    // 运行时对象（非字段路由）：编排定义 variableGraph 里按节点键声明，step.variableNode 指过来。
    // 只有没有字段路由的步骤才渲染（有 routing 的步骤已经有真实产出芯片，再列一遍是复读）。
    const internalVars = !outputs.length && !inputs.length && def?.variableNode
      ? (variableGraph?.[def.variableNode] || [])
      : []
    steps.push({
      index: isSidecar ? 0 : ++mainIndex,
      sidecar: isSidecar || undefined,
      agentId: a,
      kind,
      name,
      role: def?.role,
      loopOver: def?.loopOver,
      condition: def?.condition,
      phase: def?.phase,
      feeds: def?.feeds?.length ? def.feeds : undefined,
      callsSkills: def?.callsSkills?.length ? def.callsSkills : undefined,
      collapseGroup: def?.collapseGroup,
      collapseLabel: def?.collapseLabel,
      internalVars: internalVars.length ? internalVars : undefined,
      summary: def?.summary,
      auxNote: isAux ? auxProductNote(a) : undefined,
      auxConsume: isAux ? (auxConsumeNote(a) || undefined) : undefined,
      // 代码服务不在 Agent 名册是设计如此（健康中心「步骤解析」检查项同样排除 service 步骤），
      // 不参与「未解析」标注；其余步骤查不到定义 = 运行时不可路由，如实标注。
      unresolved: Boolean(def?.resolved?.unresolved) && kind !== 'service',
      inputs,
      outputs,
      fromStage: owner || undefined,
    })
  })

  /* ----- 紧凑中间态（2026-12-10）：连续且同 collapseGroup 的步骤合成一张胶囊卡 -----
     学习状态主链的「投影证据 → 清缓存 → 重算快照」是三步确定性代码服务，各占一张 300px 卡
     会把主链拉成 4 列、整图缩到 46%。合成一张卡后主链只剩两段，列数从 4 降到 2。
     **只并相邻同组**；执行序与每步 summary 原样保留在 children 里，胶囊展开可见；
     成员有字段路由时把芯片并进胶囊（按 id 去重），锚点不会丢。 */
  const collapsed: FlowStep[] = []
  const collapseAlias: Record<string, string> = {}
  for (const s of steps) {
    const g = s.collapseGroup
    const last = collapsed[collapsed.length - 1]
    if (g && last?.kind === 'service-group' && last.collapseGroup === g) {
      last.children!.push(s)
      collapseAlias[s.agentId] = last.agentId
      const seen = new Set([...last.inputs, ...last.outputs].map((c) => c.id))
      last.inputs = [...last.inputs, ...s.inputs.filter((c) => !seen.has(c.id))]
      last.outputs = [...last.outputs, ...s.outputs.filter((c) => !seen.has(c.id))]
      continue
    }
    if (!g) { collapsed.push(s); continue }
    collapsed.push({
      ...s,
      kind: 'service-group',
      name: s.collapseLabel || s.name,
      collapseLabel: s.collapseLabel || s.name,
      children: [s],
    })
    collapseAlias[s.agentId] = s.agentId
  }
  steps.splice(0, steps.length, ...collapsed)

  /* ----- 边：内部流转（产出 chip → 消费 chip 副本）+ 出口聚合（产出 chip → 出口 chip） ----- */
  const edges: FlowEdge[] = []
  const edgeSeen = new Set<string>()
  const addEdge = (from: string, to: string, fieldId: string, hue: string, kind: FlowEdge['kind'], toAgent?: string) => {
    // 同一字段流向多个 Skill 时 id 必须带目标卡，否则第二条边会被去重吞掉
    const id = `${from}→${to}${toAgent ? `@${toAgent}` : ''}`
    if (edgeSeen.has(id)) return
    edgeSeen.add(id)
    edges.push({ id, from, to, toAgent, fieldId, hue, kind })
  }
  for (const c of allRoutings) {
    if (c.agentId === agentId) continue // 桥接分发边由入口/步骤槽位表达，不画
    const exitChip = exit.find((x) => x.fieldId === c.fieldId)
    const targets = new Set(c.handoffTargets)
    for (const t of targets) {
      // 同 chip 槽位间连线：一个字段流向几个 Skill 就画几条，目标卡由 toAgent 指定
      if (stepAgents.has(t)) addEdge(c.id, c.id, c.fieldId, c.hue, 'internal', t)
    }
    if (targets.has(agentId) && exitChip) {
      addEdge(c.id, exitChip.id, c.fieldId, c.hue, 'exit')
    }
    /* 链尾阶段（exitTo 为空，产出「累积到学习者状态」）：它的出口不是交接给下一个阶段，
       而是写回状态库——这类 chip 在 YAML 里没有 handoff 目标（profile.yaml 39 条 routing
       一条 handoff 都没有），旧逻辑只认 `targets.has(agentId)`，于是**整张图一根线都没有**，
       只剩一排孤卡。出口聚合本身就声明了这些字段的去向（见上面 stateChips 分支），
       所以这里按「产出方 → 出口」补上写回边，与 exit 边的语义一致。 */
    else if (!exitTo && exitChip) {
      addEdge(c.id, exitChip.id, c.fieldId, c.hue, 'exit')
    }
  }
  // 入口 → 桥接闸口：语义连接（入口字段经闸口整装后分发给内部 skill）
  for (const c of entryUnique.values()) {
    /* 上游字段直接指定了本阶段某个 skill（没有桥接装配器时，见 #180）：目标就是那张卡，
       不必经过闸口。卡片输入组里已经有这条 chip（见 entryInputs），锚点成立。 */
    const direct = c.handoffTargets.filter((t) => stepAgents.has(t))
    if (direct.length) {
      for (const t of direct) addEdge(c.id, c.id, c.fieldId, c.hue, 'entry', t)
    } else if (bridgeDistribute.length) {
      addEdge(c.id, `${agentId}\0__gate__`, c.fieldId, c.hue, 'entry')
    }
  }
  /* 闸口 → 下游 Skill（2026-12-09）：桥接分发行此前是「由入口/步骤槽位表达，不画」，
     于是画布上闸口与两张 Skill 卡之间一条线都没有——降级成中间态胶囊后，
     这一段空白读起来就是「链路断了」。分发本身就是这个节点的唯一职责，
     按目标 Skill 各画一条（同一目标多字段只画一根，族色取首条）。 */
  for (const c of bridgeDistribute) {
    for (const t of c.handoffTargets) {
      if (!stepAgents.has(t)) continue
      addEdge(`${agentId}\0__gate__`, c.id, c.fieldId, c.hue, 'internal', t)
    }
  }

  /* ----- 汇总 ----- */
  // 数据族计数按字段去重（同一字段被多个 agent 产出/路由只计一次；goal 无跨 agent 时 = 定义数）
  const familiesMap = new Map<string, { hue: string; count: number }>()
  for (const r of detail.routings) {
    const fam = declaredFamily(fieldById.get(r.fieldId)) || familyOf(r.fieldId)
    if (!familiesMap.has(fam)) {
      // 字段计数 = 该数据族在「字段定义」中的出现数（跨产出方去重）
      const uniq = new Set(detail.fields.filter((f) => (declaredFamily(f) || familyOf(f.fieldId)) === fam).map((f) => f.fieldId))
      familiesMap.set(fam, { hue: familyHue(fam), count: uniq.size })
    }
  }

  return {
    stageId,
    stageName,
    agentId,
    fieldCount: detail.fields.length,
    entry: [...entryUnique.values()],
    entryFrom,
    exit,
    exitTo,
    exitKind,
    steps,
    edges,
    collapseAlias,
    routings: allRoutings,
    families: [...familiesMap.entries()].sort((a, b) => b[1].count - a[1].count).map(([name, v]) => ({ name, hue: v.hue, count: v.count })),
  }
}

/* ===== 编排定义里的英文条件 → 运营可读（2026-11-11 困惑测试 #58） =====
   条件串是后端定义（coordinators/*.definition.ts）的原文，字段旅程此前原样直出；
   「legacy assisted mode only」这类行话在页内无处可查。这里做展示层翻译（不改编排文件），
   未收录的原文照常显示，悬停仍给「定义原文」。 */
const CONDITION_TEXT: Record<string, string> = {
  'on session start': '会话开始时',
  'when session ends': '会话结束时',
  'until goal confirmed': '直到目标确认',
  'when goal stage converges': '目标阶段完成时',
  'when goal handoff received': '收到 goal 阶段移交时',
  'when teaching phase starts': '教学阶段开始时',
  'when lesson ends (enqueued asynchronously; the fast path does not await the LLM)': '课程结束时（异步入队，快路径不等待模型）',
  'after wrapup and learner projection refresh': '收尾总结与学习者投影刷新后',
  'after learner evidence is projected': '学习者证据投影后',
  'after profile cache is invalidated (skipped for teaching task:completed / goal:understanding:updated)': '画像缓存失效后（教学任务完成 / 目标理解更新时跳过）',
  'after a lesson/task completes in any chain': '任一链路中课程 / 任务完成后',
  'when learner profile related events arrive': '学习者画像相关事件到达时',
  'when a pending checkpoint is returned': '返回待处理检查点时',
  'when completion is ready and the end-of-lesson exit ticket has not passed': '课程可结课、且课后出口测验尚未通过时',
  'when control.shouldTriggerPeer = true': '控制信号要求同伴强化时',
  'legacy assisted mode only': '仅旧版 assisted 座舱手动「路径评审」触发（黑盒主链不调用，自动入口已关闭）',
  'external: /api/admin/session-audits（裁判独立面，blackbox-api sessions only）': '外部触发：调用 /api/admin/session-audits（仅黑盒 API 会话）',
}
export function conditionText(raw: string | null | undefined): string {
  const key = String(raw || '')
  return CONDITION_TEXT[key] || key
}
/* 循环对象（`loopOver`，来自 backend/src/coordinators/*.definition.ts）：
   这些值是重试/轮次语义的机器标识，直接显示会跟「循环 conversation-rounds」一样
   像是漏翻。全量枚举（2026-12-09 核对 5 处 definition）：conversation-rounds /
   goal-rounds / teaching-turns / messages / milestones。未收录的照旧显示原文。
   机器原值仍通过卡头 title 给出，运营要核编排时看得到。 */
const LOOP_TEXT: Record<string, string> = {
  'conversation-rounds': '按对话轮次',
  'goal-rounds': '按目标对话轮次',
  'teaching-turns': '按教学回合',
  'messages': '按会话消息',
  'milestones': '按里程碑',
}
export function loopText(raw: string | null | undefined): string {
  const key = String(raw || '')
  return LOOP_TEXT[key] || key
}

/* ================= 跨阶段字段追踪（2026-12-02 用户「按字段跨 Agent 追踪」） =================
   链路只按编排文件的 handoff 声明推导：
   产出 Skill → 同阶段桥接 agent（转交）→ 下一阶段桥接 agent（归一化）→ 本阶段消费 Skill。
   桥接层若没有「同名字段」路由，则用它的分发给本阶段 Skill 的产物代表归一化结果
   （path-agent 的 normalizedInput.* 即此类），不脑补不存在的字段映射。 */

export type LineageRole = 'produce' | 'transit' | 'consume'

export interface LineageNode {
  stageId: string
  agentId: string
  role: LineageRole
  /** 该跳实际承载的字段 */
  fields: string[]
  /** 节点运行定义说明 */
  note?: string
}

const handoffsOf = (r: StageDetailLike['routings'][number]): string[] =>
  Array.isArray(r.handoff) ? r.handoff : r.handoff ? [r.handoff] : []

const isStageId = (id: string): id is (typeof STAGE_ORDER)[number] =>
  (STAGE_ORDER as readonly string[]).includes(id)

export function buildFieldLineage(
  preferredStageId: string,
  fieldIds: string[],
  details: Record<string, StageDetailLike | null>,
  defs: Record<string, DefStepLike[]>,
  stageNames: Record<string, string> = {},
): LineageNode[] {
  void defs
  void stageNames
  const requested = [...new Set(fieldIds.filter(Boolean))]
  if (!requested.length) return []

  const nodes: LineageNode[] = []
  const seenHops = new Set<string>()
  const routingsOf = (stage: string) => details[stage]?.routings || []

  /** 字段的首个非桥接产出阶段：优先当前阶段（组追踪），否则按阶段序找 */
  const stageOfField = (fieldId: string): string => {
    const produced = (stage: string) =>
      routingsOf(stage).some((r) => r.fieldId === fieldId && !r.agentId.endsWith('-agent'))
    if (produced(preferredStageId)) return preferredStageId
    for (const sid of STAGE_ORDER) if (produced(sid)) return sid
    for (const sid of STAGE_ORDER) if (routingsOf(sid).some((r) => r.fieldId === fieldId)) return sid
    return preferredStageId
  }

  const skillsOf = (stage: string) =>
    new Set((details[stage]?.agents || []).map((a) => a.agentId).filter((a) => a.startsWith('skill:')))

  const routingAt = (stage: string, agentId: string, fieldId: string) =>
    routingsOf(stage).find((r) => r.agentId === agentId && r.fieldId === fieldId)

  const addNode = (stageId: string, agentId: string, role: LineageRole, fields: string[], note?: string) => {
    const uniq = [...new Set(fields.filter(Boolean))]
    if (!uniq.length) return
    const hit = nodes.find((n) => n.stageId === stageId && n.agentId === agentId && n.role === role)
    if (hit) {
      for (const f of uniq) if (!hit.fields.includes(f)) hit.fields.push(f)
      if (!hit.note && note) hit.note = note
      return
    }
    nodes.push({ stageId, agentId, role, fields: uniq, note })
  }

  /** 桥接层没有逐字段路由时：用「分发给本阶段 Skill 的产物」解析直接消费方 */
  const bridgeOutputsFor = (stageId: string, bridge: string) => {
    const skills = skillsOf(stageId)
    return routingsOf(stageId).filter((r) => r.agentId === bridge && handoffsOf(r).some((t) => skills.has(t)))
  }

  const enterStage = (stageId: string, fieldId: string, depth: number): void => {
    if (depth > 10) return
    const bridge = `${stageId}-agent`
    const bridgeRouting = routingAt(stageId, bridge, fieldId)
    if (bridgeRouting) {
      const skillTarget = handoffsOf(bridgeRouting).find((t) => skillsOf(stageId).has(t))
      if (skillTarget) {
        addNode(stageId, skillTarget, 'consume', [fieldId])
        const downstream = routingAt(stageId, skillTarget, fieldId)
        if (downstream) follow(stageId, downstream, 'consume', depth + 1)
      } else {
        follow(stageId, bridgeRouting, 'consume', depth + 1)
      }
      return
    }
    const outputs = bridgeOutputsFor(stageId, bridge)
    const primary = outputs[0]
    if (!primary) {
      const firstSkill = [...skillsOf(stageId)][0]
      if (firstSkill) addNode(stageId, firstSkill, 'consume', [fieldId])
      return
    }
    const target = handoffsOf(primary).find((t) => skillsOf(stageId).has(t))
    if (!target) return
    // 去归一化直连：直接落在下游消费 Skill 上，不再渲染中间归一化节点
    const consumed = outputs.filter((o) => handoffsOf(o).includes(target)).map((o) => o.fieldId)
    addNode(stageId, target, 'consume', consumed.length ? consumed : [fieldId])
    const downstream = routingAt(stageId, target, primary.fieldId)
    if (downstream) follow(stageId, downstream, 'consume', depth + 1)
  }

  const follow = (stageId: string, routing: StageDetailLike['routings'][number], role: LineageRole, depth: number): void => {
    if (depth > 10) return
    const key = `${stageId}|${routing.agentId}|${routing.fieldId}|${role}`
    if (seenHops.has(key)) return
    seenHops.add(key)
    addNode(stageId, routing.agentId, role, [routing.fieldId])

    /* 主链优先级：本阶段桥接（汇入出口）> 下一阶段 > 阶段内 Skill > 其它实现步。
       字段同时 handoff 给多个目标时，血缘条只画第一条主链，分支留给下方画布。 */
    const targets = handoffsOf(routing)
    const bridge = `${stageId}-agent`
    const target = targets.find((t) => t === bridge)
      || targets.find((t) => isStageId(t) && t !== stageId)
      || targets.find((t) => t.startsWith('skill:'))
      || targets[0]
    if (!target) return

    if (isStageId(target)) {
      enterStage(target, routing.fieldId, depth + 1)
      return
    }
    if (target === bridge) {
      const bridgeRouting = routingAt(stageId, target, routing.fieldId)
      // 同阶段转交不挂「输入定帧」说明：那是跨阶段归一化节点的语义
      addNode(stageId, target, 'transit', [routing.fieldId])
      if (bridgeRouting) follow(stageId, bridgeRouting, 'transit', depth + 1)
      return
    }
    if (target.startsWith('skill:')) {
      addNode(stageId, target, 'consume', [routing.fieldId])
      const downstream = routingAt(stageId, target, routing.fieldId)
      if (downstream) follow(stageId, downstream, 'consume', depth + 1)
      return
    }
    addNode(stageId, target, 'consume', [routing.fieldId])
  }

  for (const fieldId of requested) {
    const origin = stageOfField(fieldId)
    const candidates = routingsOf(origin).filter((r) => r.fieldId === fieldId)
    const producer = candidates.find((r) => !r.agentId.endsWith('-agent')) || candidates[0]
    if (producer) follow(origin, producer, 'produce', 0)
  }

  return nodes
}

/** 声明漂移条目的字段 id 提取（2026-12-02）：
 *  - field 条：key = `<stage>/<fieldId>`（历史响应也可能是裸 fieldId）
 *  - routing 条：key = `<agentId>\0<fieldId>`
 *  contract 条是 agent 级元数据（displayName/description），没有对应字段。 */
export function driftFieldIdsOf(items: Array<{ kind?: string; key?: string }>): string[] {
  const out = new Set<string>()
  for (const d of items) {
    const key = String(d.key || '')
    if (d.kind === 'field') {
      const slash = key.lastIndexOf('/')
      out.add(slash >= 0 ? key.slice(slash + 1) : key)
    } else if (d.kind === 'routing') {
      const sep = key.indexOf('\u0000')
      if (sep >= 0) out.add(key.slice(sep + 1))
    }
  }
  return [...out].filter(Boolean)
}

/* ================= 业务相位分行（2026-12-09） =================
   9 步一字排开约 4100px，适配宽度只能压到 26%——卡题读不出来。
   按编排定义声明的 `step.phase` 折成若干行后，最宽一行通常只有 1–4 格，
   同样的视口能放大一倍多；「什么时候跑」也由行的位置直接表达。

   规则（都是显示层口径，不改编排文件）：
   - 连续同相位合并成一行；
   - **没有 phase 的步骤并入下一条有相位的行**（末尾则并入上一条），
     因为闸口胶囊、跨阶段引用这类步骤属于它后面那一段的业务时段；
   - 整条链都没有 phase → 返回空数组，调用方退回原来的单行扁平布局
     （01/02 的表现与改造前完全一致）。 */
export interface PhaseLane<T> {
  phase: string
  steps: T[]
}

export function buildPhaseLanes<T extends { phase?: string }>(steps: T[]): Array<PhaseLane<T>> {
  const lanes: Array<PhaseLane<T>> = []
  if (!steps.some((s) => s.phase)) return lanes
  let pending: T[] = []
  for (const s of steps) {
    if (!s.phase) {
      if (lanes.length) lanes[lanes.length - 1].steps.push(s)
      else pending.push(s)
      continue
    }
    const last = lanes[lanes.length - 1]
    if (last && last.phase === s.phase) last.steps.push(s)
    else {
      lanes.push({ phase: s.phase, steps: [...pending, s] })
      pending = []
    }
  }
  // 全是无相位步骤且排在最后：兜回上一条行，不丢卡（不另造一个「无相位」行）
  if (pending.length && lanes.length) lanes[lanes.length - 1].steps.push(...pending)
  return lanes
}

/**
 * 把**相邻且同组**的相位行并成一行（2026-12-10 用户走查：纵向泳道切出大片死黑）。
 *
 * 装配 1 张 + 开场 1 张各占一整行，右边空掉三分之二画布；两者都发生在「进入课堂」
 * 这一刻，并成一行后是 3 张卡并排、行数 4→3，而节奏差异（装配每回合 / 开场一次）
 * 仍写在行头 repeat 里。
 *
 * 输出行的 `phase` 换成分组 id（如 `enter`），行头文案由调用方按分组 id 取
 * （orchestratorCopy.laneMeta）——**合的是行，不是语义**：卡片自身 phase 不变，
 * 「谁一次性、谁在循环里」的判定完全不受影响。
 *
 * 只并相邻行：同组相位若被别的相位隔开就不跨过去并，否则卡片顺序会失真。
 */
export function mergeLanesByGroup<T extends { phase?: string }>(
  lanes: Array<PhaseLane<T>>,
  groupOf: (phase?: string) => string,
): Array<PhaseLane<T>> {
  const out: Array<PhaseLane<T>> = []
  for (const lane of lanes) {
    const g = groupOf(lane.phase)
    const last = out[out.length - 1]
    if (last && groupOf(last.phase) === g) last.steps.push(...lane.steps)
    else out.push({ phase: g, steps: [...lane.steps] })
  }
  return out
}

/* ================= 名册差集（2026-12-10） =================
   学情与记忆页签写着「7 个」，画布上只有 4 个 Skill：profile-state-review /
   profile-concept-consolidate / profile-concept-load 三个 aux 既没有 defStep、
   也没有字段路由行，于是被静默丢掉。

   这不是渲染 bug——一个 skill 只有落在 defSteps（编排执行序）或有 routing 行时才画得出来，
   上面三个是后台/离线任务，本来就不在事件主链上。但「页签数 ≠ 画布数」且不给任何交代，
   读者只能自己去数名册。所以这里算出差集，由画布在图下方如实列出：
   「名册里还有这几个，不在本图执行序内」。不画边、不并进主链（那会凭空造出调用关系）。 */
export interface RosterSkillLike {
  id: string
  name?: string
  description?: string
}

export function missingStageSkills(roster: RosterSkillLike[], flow: StageFlow): RosterSkillLike[] {
  const bare = (id: string) => id.replace(/^skill:/, '')
  const drawn = new Set(flow.steps.map((s) => bare(s.agentId)))
  return roster.filter((s) => !drawn.has(bare(s.id)))
}
