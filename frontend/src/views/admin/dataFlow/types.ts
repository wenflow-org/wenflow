/**
 * 数据流水线模型：类型定义（原 dataFlow.ts 拆出）。
 */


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
  /** 组内是否有字段向其它 Skill / 阶段移交（组头标「移交」） */
  hasHandoff: boolean
  /** 组内是否有累积进学习者状态的字段（组头标「累」） */
  hasAccumulate: boolean
  /** 组内是否含内部字段（组头标「内」） */
  hasInternal: boolean
  /** 组内是否有后端派生字段（组头标「派生」）。2026-12-09：与模型真实产出区分开 */
  hasDerived: boolean
}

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
  /** 回合内时间线（T0-sync / T1-stream / T2-async）：标注同步阻塞首字 vs 主流式 vs 异步旁路 */
  timing?: string
  /** 这一步产出的运行时对象（非字段路由）：代码服务 / aux 的产物不进 routing 表，
   *  但 definition.variableGraph 里已声明，这里透出来避免「0 产出」被读成「什么都没做」。 */
  internalVars?: string[]
  /** 编排定义声明的「这个对象的消费方」（step.feeds）：画布用来画虚线对象边。
   *  它不是字段路由——对象是直接传参进去的，所以单独一种线型，不和芯片边混读。 */
  feeds?: string[]
  /** 这一步内部调用的 LLM skill（step.callsSkills）：代码服务不等于纯代码 */
  callsSkills?: string[]
  /** 这一步内部调用的基础设施模型（如 Decision / Embedding / Rerank） */
  infraModels?: string[]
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
  /** 回合内时间线（T0-sync / T1-stream / T2-async）：标注同步阻塞首字 vs 主流式 vs 异步旁路 */
  timing?: string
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
  /** 这一步内部调用的基础设施模型（如 Decision / Embedding / Rerank） */
  infraModels?: string[]
  /** 紧凑分组（2026-12-10）：连续同组的步骤在画布上合成一张胶囊卡（只影响展示） */
  collapseGroup?: string
  /** 胶囊卡的组名（写在组内首步；缺省用首步的名字） */
  collapseLabel?: string
  resolved?: { displayName?: string; kind?: string; unresolved?: boolean }
}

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

export interface PhaseLane<T> {
  phase: string
  steps: T[]
}

export interface RosterSkillLike {
  id: string
  name?: string
  description?: string
}
