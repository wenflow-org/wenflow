import type { DefStepLike, LineageNode, LineageRole, StageDetailLike } from './types'
import { STAGE_ORDER } from './families'

/* ================= 跨阶段字段追踪（2026-12-02 用户「按字段跨 Agent 追踪」） =================
   链路只按编排文件的 handoff 声明推导：
   产出 Skill → 同阶段桥接 agent（转交）→ 下一阶段桥接 agent（归一化）→ 本阶段消费 Skill。
   桥接层若没有「同名字段」路由，则用它的分发给本阶段 Skill 的产物代表归一化结果
   （path-agent 的 normalizedInput.* 即此类），不脑补不存在的字段映射。 */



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
