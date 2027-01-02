import { auxConsumeNote, auxProductNote } from '../orchestratorCopy'
import type { DefStepLike, FlowChip, FlowEdge, FlowStep, StageDetailLike, StageFlow } from './types'
import { STAGE_LABELS, STAGE_ORDER, declaredFamily, familyHue, familyOf, shortName } from './families'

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

  /* ----- 入口：其它阶段 handoff 指向本阶段身份（阶段名 / agent / 阶段内 skill） -----
     按 fieldId 去重（2026-12-21）：同一个字段常被「阶段基座 agent」与「阶段内 skill」各声明一次
     （goal 的 5 个 understanding 字段 handoff 同时含 goal-agent 与 path），逐 routing 行收集
     会把 42 个字段数成 47 条、understanding 28 个字段数成 33 条。字段清单里一个字段只该出现一次；
     多个来源时优先保留「直接交给本阶段某个成员」的那条（它决定 entry 边落在哪张卡），
     否则保留最先出现的一条（阶段基座 = 正式交接方）。 */
  const myAgentSet = new Set(myAgents)
  const entryUnique = new Map<string, FlowChip>()
  let entryFrom: StageFlow['entryFrom'] = null
  for (const sid of STAGE_ORDER) {
    if (sid === stageId) continue
    const d = detailsById[sid]
    if (!d) continue
    const before = entryUnique.size
    for (const r of d.routings) {
      const targets = Array.isArray(r.handoff) ? r.handoff : r.handoff ? [r.handoff] : []
      if (!targets.some((t) => myIdentity.has(t))) continue
      const c = chipOf(r)
      const prev = entryUnique.get(c.fieldId)
      if (!prev) { entryUnique.set(c.fieldId, c); continue }
      const prevDirect = prev.handoffTargets.some((t) => myAgentSet.has(t))
      const nextDirect = c.handoffTargets.some((t) => myAgentSet.has(t))
      if (!prevDirect && nextDirect) entryUnique.set(c.fieldId, c)
    }
    if (entryUnique.size > before && !entryFrom) {
      entryFrom = { stageId: sid, stageName: stageNames[sid] || STAGE_LABELS[sid] || sid }
    }
  }

  /* ----- 出口：本阶段身份集合（含阶段内 skill）交接给其它阶段的字段 -----
     入口按 myIdentity 收别阶段的 handoff；出口若只认基座 agent，就会把
     skill:goal-conversation 之类发给 path 的 5 条排掉（2026-12-20 外部走查：42 vs 47）。
     桥接分发/写回仍只认基座 bridgeChips，口径不变。
     2026-12-21：出口同样按 fieldId 去重——上述 5 条与 goal-agent 的 28 条 understanding 是同一批
     字段（handoff 同时写了 goal-agent 与 path），逐 routing 行计数会把 42 个字段数成 47 条、
     understanding 28 个字段数成 33 条（出口卡「目标理解 33 移交」）。去重后出口 = 42 个字段
     （目标理解 28），与入口同口径；只由 skill 声明、基座没声明的字段仍然保留。 */
  const bridgeChips = allRoutings.filter((c) => c.agentId === agentId)
  const exitOwners = allRoutings.filter((c) => myIdentity.has(c.agentId))
  const exitMap = new Map<string, FlowChip>()
  for (const c of exitOwners) {
    const cross = c.handoffTargets.find((t) => STAGE_ORDER.includes(t as (typeof STAGE_ORDER)[number]) && t !== stageId)
    if (!cross) continue
    // 同一字段只保留一条（基座 agent 的声明在前 → 出口锚点落在基座那条上，与旧行为一致）
    if (!exitMap.has(c.fieldId)) exitMap.set(c.fieldId, c)
  }
  const exit: FlowChip[] = [...exitMap.values()]
  let exitTo: StageFlow['exitTo'] = null
  for (const c of exit) {
    const cross = c.handoffTargets.find((t) => STAGE_ORDER.includes(t as (typeof STAGE_ORDER)[number]) && t !== stageId)
    if (!cross) continue
    exitTo = { stageId: cross, stageName: stageNames[cross] || STAGE_LABELS[cross] || cross }
    break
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
      timing: def?.timing,
      feeds: def?.feeds?.length ? def.feeds : undefined,
      callsSkills: def?.callsSkills?.length ? def.callsSkills : undefined,
      infraModels: def?.infraModels?.length ? def.infraModels : undefined,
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
