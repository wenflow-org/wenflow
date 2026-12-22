/**
 * DataFlowGraph 视图模型：筛选/折叠/相位/搜索高亮/跨阶段追踪/字段定位条。
 * 拆分自 DataFlowGraph.vue（行为与文案保持不变）。
 */
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  buildPhaseLanes, mergeLanesByGroup, missingStageSkills, STAGE_ORDER,
  type FlowChip, type FlowStep, type StageDetailLike, type StageFlow,
} from '../dataFlow'
import { familyZh, fieldTitle, laneGroupOf, laneMeta } from '../orchestratorCopy'
import { openSubPage } from '../store'
import { stepTitle, toneOf } from './helpers'
import type {
  DisplayFlowStep, DisplayLane, GateDetail, PhaseLane, RosterSkill, TraceTarget,
} from './types'

export interface DfgModelProps {
  stage: string
  focusFamily?: string
  driftFields?: string[]
}

export function useDfgModel(options: {
  props: DfgModelProps
  flows: ComputedRef<Record<string, StageFlow>>
  detailByStage: Ref<Record<string, StageDetailLike | null>>
  stageRoster: Ref<Record<string, RosterSkill[]>>
  emitStage: (id: string) => void
  emitOpenInTable: (chip: FlowChip, stageId: string) => void
}) {
  const { props, flows, detailByStage, stageRoster, emitStage, emitOpenInTable } = options

  /** 声明不一致字段（编排文件 ↔ DB 不一致）：画布芯片/分组挂琥珀「漂」标记 */
  const driftFieldSet = computed(() => new Set(props.driftFields || []))

  /* ================= 状态 ================= */
  /** 名册差集条默认收起（展开会吃掉画布高度） */
  const extraOpen = ref(false)
  const onlyVisible = ref(false) // 默认显示完整数据面；勾选=只看 render=visible（learner 可见）
  const showSidecars = ref(false)
  const edgeFaded = ref(true) // 默认淡化连线（悬停/聚焦点亮）；关 = 不画步间连线（端口徽标仍可用）
  const query = ref('')
  const EMPTY_IDS: Set<string> = new Set()
  /** 桥接闸口详情（点胶囊打开）：展示它整装后分发给下游的字段清单。
      胶囊本身不展开字段——那会把它撑回一张大卡，降级就白做了。 */
  const gateDetail = ref<GateDetail | null>(null)
  /** 跨阶段血缘条：分组「踪」/ 搜索「追踪命中」后展开；stageId = 当前画布阶段（用于找字段产出方） */
  const traceTarget = ref<TraceTarget | null>(null)
  /** 芯片点选后的定位条（2026-12-10 各司其职）：**必须在这里声明**——
      下面的 props.stage watcher 是 immediate，setup 阶段就会读它清场；放到后面会 TDZ 抛错，
      整个 load() 都不再执行，画布只剩一条空工具栏（实测踩过一次）。 */
  const peek = ref<FlowChip | null>(null)

  /** 旅程聚焦：悬停 / 搜索 / 数据族高亮（同字段链 + 同族字段不压暗）
      hoverCard = 悬停某张 Agent 卡：只点亮与它直接收发的连线与字段组 */
  const hoverChip = ref('')
  const hoverFamily = ref('')
  const hoverCard = ref('')
  const familyFocus = ref('')
  const focusKey = computed(() => query.value.trim() || hoverChip.value || hoverFamily.value || hoverCard.value || familyFocus.value)
  /* 总览边上的数据包点击后带进来的数据族：进入本页即聚焦该族（同一族跨卡高亮，见 familyFocus） */
  watch(() => props.focusFamily, (f) => { if (f) familyFocus.value = f }, { immediate: true })

  const active = ref(props.stage)
  const flow = computed<StageFlow | undefined>(() => flows.value[active.value] || flows.value[props.stage])
  watch(() => props.stage, (s) => { if (s) active.value = s }, { immediate: true })

  /** 名册里有、本图执行序里没有的 skill（学情与记忆的三个后台任务等）——图下方如实列出 */
  const hiddenSkills = computed(() => {
    const f = flow.value
    if (!f) return []
    return missingStageSkills(stageRoster.value[f.stageId] || [], f)
  })

  /** 入口字段有没有**画得出来**的落点：目标卡被折叠进「旁路」时也不算落线 */
  const entryUnlinked = computed(() => {
    const f = flow.value
    if (!f || !entryVisible.value.length) return false
    const visibleCards = new Set(flowSteps.value.map((s) => s.agentId))
    return !f.edges.some((e) => e.kind === 'entry' && (!e.toAgent || visibleCards.has(e.toAgent)))
  })

  /* 轻量壳（2026-12-05 收尾第 3 轮）：goal 阶段只有 1 步、整图两三个节点，
     内容一屏放得下，缩放按钮永远显示 100%、没有任何可做的动作。
     节点少时不再渲染缩放读数，并把画布内边距收紧——一块 400px 高的空画布套着
     500px 的壳，是「半调子降噪」最直接的观感来源。 */
  const compactShell = computed(() => (flow.value?.steps.length || 0) <= 3)

  function switchStage(id: string) {
    if (id === active.value) return
    active.value = id
    emitStage(id)
    query.value = ''
    focusId.value = ''
    peek.value = null
    familyFocus.value = ''
    traceTarget.value = null
  }

  /** Skill 步骤卡头 → 该 Skill 详情二级页：与总览节点同一落点（skill: 前缀剥掉） */
  function openSkill(agentId: string) {
    const id = agentId.replace(/^skill:/, '')
    if (id) openSubPage('skill', id)
  }

  /** 桥接闸口胶囊 → 抽屉：亮起它收发的连线（focusId 置空避免误把某字段当焦点），列出分发清单 */
  function openGate(step: { agentId: string; name: string; outputChips: FlowChip[] }) {
    gateDetail.value = { agentId: step.agentId, name: stepTitle(step), chips: step.outputChips }
  }

  /* ================= 角色词表（后端 promptRoleMeta，多阶段同源） ================= */
  const roleMeta = computed(() => {
    for (const s of STAGE_ORDER) {
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 迁移自既有 SFC：动态后端/错误载荷逐字段判空，保持原行为
      const meta = (detailByStage.value[s] as any)?.promptRoleMeta
      if (meta?.length) return meta
    }
    return []
  })
  function roleLabel(role: string) {
    const m = roleMeta.value.find((r: { id: string }) => r.id === role)
    return m?.label || role
  }

  /* ================= 可见性与折叠 ================= */
  function visibleChips(chips: FlowChip[]) {
    /* 2026-12-09（core v21 对齐）：本图是「字段在 Skill 间怎么流」，默认口径 = 数据面全量
       （visible + hidden 都画），这样 clarification / cognitive_profile 等真实产出不会被
       learner 可见性过滤掉。勾「只看学习者可见」才按 render=visible 收窄。
       隐藏与否仍写在芯片 tip 里（render=hidden 标「内部」），图例靠「内部 / 派生」徽章区分。 */
    return onlyVisible.value ? chips.filter((c) => c.render !== 'hidden') : chips
  }

  /* 分组折叠状态在 FlowChipGroups 内部维护（每张卡独立）；父组件只负责可见字段过滤与连线锚点 */
  const entryVisible = computed(() => visibleChips(flow.value?.entry || []))
  /* 出口卡必须与入口/步骤卡走同一个过滤器（2026-12-09 修）：
     此前出口卡直接吃 `flow.exit`（未按 render 收窄），于是
     · 左侧「目标理解 14」到右侧变成「目标理解 19」——多出的 5 个是 hidden 字段；
     · 左侧 26 个产出里根本没有「澄清契约」，右侧却凭空出现「澄清契约 1 移交」。
     出口卡原本是「左边这些字段交给下游」，两侧口径必须一致。 */
  const exitVisible = computed(() => visibleChips(flow.value?.exit || []))
  /** 汇总出口折行（2026-12-10 用户「要线」）：只有「编排层汇总」这种非阶段出口才折成整行。
      阶段间的出口（如 03 交给学习者状态）仍留在右侧列——那里确实是一条下游链路。 */
  const sinkBand = computed(() => flow.value?.exitKind === 'orchestrator' && exitVisible.value.length > 0)

  /* ================= 步骤卡芯片（过滤后） ================= */
  const sidecarCount = computed(() => (flow.value?.steps || []).filter((s) => s.sidecar).length)
  const mainStepCount = computed(() => (flow.value?.steps || []).filter((s) => !s.sidecar).length)

  /** 步骤 + 可见芯片副本（模板直接使用；filter 与折叠状态驱动轨道线重算） */
  const flowSteps = computed<DisplayFlowStep[]>(() => {
    const f = flow.value
    if (!f) return []
    const includeSidecars = showSidecars.value || !!query.value.trim()
    return f.steps
      .filter((s) => includeSidecars || !s.sidecar)
      .map((s) => {
        const inputChips = visibleChips(s.inputs)
        const outputChips = visibleChips(s.outputs)
        return {
          ...s,
          inputChips,
          outputChips,
          chips: [...inputChips, ...outputChips],
        }
      })
  })
  /** 主链首位是桥接胶囊 → 非相位布局下第 1 列收窄成 156px（旧规则，相位列布局不用） */
  const narrowGateLane = computed(() => flowSteps.value.some((s) => !s.sidecar && s.kind === 'bridge-entry' && s.outputChips.length > 0))

  /* 业务相位分组成行（2026-12-09 用户：布局太长，用一些纵向空间）。
     折叠规则（同相位合并、无相位并入下一行、全无相位则不分行）在 dataFlow.buildPhaseLanes
     里是纯函数、有单测；分组合行（装配+开场 → 进入课堂，2026-12-10）在
     dataFlow.mergeLanesByGroup 里同样是纯函数。这里只负责接到当前可见步骤上。 */
  const phaseLanes = computed<PhaseLane[]>(() =>
    mergeLanesByGroup(
      buildPhaseLanes(flowSteps.value.filter((s) => !s.sidecar)) as PhaseLane[],
      laneGroupOf,
    ),
  )
  /* 展示列（2026-12-10）：相位各一列 + 旁路一列（整行折到下面）。
     用 flex 列而不是 grid 行：grid 的行高跨列共享，一张高卡会把同索引的短卡撑出大片空白
     （实测教学回合把入口胶囊下方撑出 400px 空档、装配卡被挤到视口外）。
     没有相位的阶段（01/02/学情）退回「一行主链 + 一行旁路」的旧排布。 */
  const displayLanes = computed<DisplayLane[]>(() => {
    const out: DisplayLane[] = []
    if (phaseLanes.value.length) {
      for (const lane of phaseLanes.value) out.push({ key: lane.phase, phase: lane.phase, head: true, steps: lane.steps })
    } else {
      out.push({ key: '__main__', phase: '', head: false, steps: flowSteps.value.filter((s) => !s.sidecar) })
    }
    const side = flowSteps.value.filter((s) => s.sidecar)
    if (side.length) out.push({ key: '__sidecar__', phase: '', head: false, sidecar: true, steps: side })
    return out
  })
  /** 布局列数：有相位时 = 相位列数；无相位 = 主链步数（旧 has-pill 规则仍读这个变量） */
  const laneCols = computed(() => (phaseLanes.value.length ? phaseLanes.value.length : Math.max(1, mainStepCount.value)))

  const isStandaloneStage = computed(() => !entryVisible.value.length && !exitVisible.value.length)

  /** 是否走相位分行布局（否则原单行扁平，01/02 与改动前一致） */
  const usePhaseRows = computed(() => phaseLanes.value.length > 0)
  /** 业务流程一句话（工具栏常驻，不随画布缩放变小）：进入课堂 · 回合循环 · 收尾 */
  const phaseSummary = computed(() => {
    const phases = phaseLanes.value.map((l) => l.phase).filter(Boolean)
    if (!phases.length) return ''
    /* 2026-12-21：循环相位不再挂 ⟲ 字形（U+27F2 在部分字体栈里缺字）；
       行首的循环图标走 SVG，这里的摘要只留可读文字。 */
    /* 2026-12-22 R16：分隔符不再用 → 这类符号字形，统一用常规间隔点。 */
    return phases.map((p) => laneMeta(p).label).join(' · ')
  })
  const phaseSummaryHint = computed(() => {
    const phases = Array.from(new Set(phaseLanes.value.map((l) => l.phase).filter(Boolean)))
    if (!phases.length) return ''
    return phases.map((p) => `${laneMeta(p).label}（${laneMeta(p).repeat}）：${laneMeta(p).hint}`).join('\n')
  })

  /* ================= 行程高亮 ================= */
  const focusId = ref('')
  function relatedOf(c: FlowChip | null): Set<string> {
    const set = new Set<string>()
    if (!c) return set
    set.add(c.id)
    // 同字段全部副本（入口/闸口/输入/产出/出口）
    for (const s of flowSteps.value) {
      for (const x of [...s.inputChips, ...s.outputChips]) if (x.fieldId === c.fieldId) set.add(x.id)
    }
    for (const x of entryVisible.value) if (x.fieldId === c.fieldId) set.add(x.id)
    for (const x of flow.value?.exit || []) if (x.fieldId === c.fieldId) set.add(x.id)
    return set
  }
  const relatedIds = computed(() => {
    /* 数据族 / 卡片级聚光灯下不按单字段收窄：高亮范围由 familyFocus / hoverFamily / hoverCard 表达 */
    if (familyFocus.value || hoverFamily.value || hoverCard.value) return new Set<string>()
    /* 悬停字段芯片 = 同一件事的「临时聚焦」（2026-12-09 修）：
       此前这里只认 focusId（点开详情/搜索命中），hoverChip 完全没进来，于是悬停一枚
       真正参与流转的字段时 relatedIds 为空 → 逐边判据 `linked` 永远假 → 一条边都不亮，
       只有卡片级悬停才有效果。用 hover 优先、focus 兜底：悬停是更临时的意图。 */
    const target = hoverChip.value || focusId.value
    if (!target) return new Set<string>()
    const c = flowSteps.value.flatMap((s) => [...s.inputChips, ...s.outputChips]).find((x) => x.id === target)
      || entryVisible.value.find((x) => x.id === target)
      || flow.value?.exit.find((x) => x.id === target)
      || null
    return relatedOf(c)
  })
  function chipMatchesQuery(c: FlowChip, q: string): boolean {
    return c.fieldId.toLowerCase().includes(q) ||
      c.family.toLowerCase().includes(q) ||
      /* 数据族**中文名**也参与匹配（2026-12-09 用户走查）：图例与分组行显示的是
         「标准化输入」，而 family 存的是 `normalizedInput`——按占位符提示「搜索数据族」
         照抄界面上的中文，会得到「无匹配字段」，读起来是搜索坏了而不是词不对。 */
      familyZh(c.family).toLowerCase().includes(q) ||
      c.agentId.toLowerCase().includes(q) ||
      c.description.toLowerCase().includes(q) ||
      (c.persistKey || '').toLowerCase().includes(q)
  }
  /** 搜索命中字段数（审核 #114：工具栏可见反馈，0 命中显「无匹配字段」；未搜索时为 0 且不渲染） */
  const queryHitCount = computed(() => {
    const q = query.value.trim().toLowerCase()
    if (!q) return 0
    return flowSteps.value.flatMap((s) => [...s.inputChips, ...s.outputChips]).filter((c) => chipMatchesQuery(c, q)).length
  })
  function onQueryInput() {
    const q = query.value.trim().toLowerCase()
    if (!q) { focusId.value = ''; return }
    const all = flowSteps.value.flatMap((s) => [...s.inputChips, ...s.outputChips])
    const hit = all.find((c) => chipMatchesQuery(c, q))
    /* 命中字段所在分组由 FlowChipGroups 监听 focusId 自动展开，父组件不再维护展开集合 */
    focusId.value = hit ? hit.id : ''
  }
  function clearQuery() {
    query.value = ''
    focusId.value = ''
  }
  function toggleFamily(name: string) {
    familyFocus.value = familyFocus.value === name ? '' : name
    focusId.value = ''
  }

  /* ================= 跨阶段追踪（字段血缘） ================= */
  /** 当前阶段可见的全部芯片（入口 / 步骤输入产出 / 出口）：按族或搜索命中收集字段 */
  function currentChips(): FlowChip[] {
    return [
      ...entryVisible.value,
      ...flowSteps.value.flatMap((s) => [...s.inputChips, ...s.outputChips]),
      ...(flow.value?.exit || []),
    ]
  }
  /** 分组行「踪」：该数据族在当前阶段可见字段的跨阶段链路 */
  function traceFamily(family: string) {
    const fieldIds = [...new Set(currentChips().filter((c) => c.family === family).map((c) => c.fieldId))]
    if (!fieldIds.length) return
    traceTarget.value = { stageId: active.value, family, fieldIds }
  }
  /** 搜索命中后追踪：查询可能命中字段/族/Skill/描述，取命中的字段集合（最多 12 个） */
  function traceFromQuery() {
    const q = query.value.trim().toLowerCase()
    if (!q) return
    const hits = currentChips().filter((c) => chipMatchesQuery(c, q))
    if (!hits.length) return
    const fieldIds = [...new Set(hits.map((c) => c.fieldId))].slice(0, 12)
    const families = [...new Set(hits.map((c) => c.family))]
    traceTarget.value = {
      stageId: active.value,
      family: families.length === 1 ? families[0] : `${families.length} 个数据族`,
      fieldIds,
    }
  }

  /* ================= 抽屉 / 定位条 ================= */
  /** 字段芯片的悬停信息：**双层结构**（2026-10-14 用户：兼顾业务与技术查验）——
      第一行中文业务名（运营一眼知道这是什么），其后逐行键值（工程照着它核对 schema）：
      字段 / 类型 · 角色 / 说明 / 移交 / 抽取路径 / 落库键。
      没拿到的项整行不出现（比如该字段不在本阶段字段定义里时 description/valueType 为空，
      就只剩「字段:」一行），不写「未标注」这类假占位、也不留孤零零的分隔符。
      角色人话来自后端词表（roleLabel），本处不写第二份。 */
  function chipTitle(c: FlowChip) {
    const lines: string[] = []
    if (c.description && c.description !== c.fieldId) lines.push(c.description)
    lines.push(`字段: ${c.fieldId}`)
    const typeBits = [c.valueType, roleLabel(c.role)].filter(Boolean)
    if (c.internal) typeBits.push('内部字段')
    if (c.accumulate) typeBits.push('累积')
    if (typeBits.length) lines.push(`类型: ${typeBits.join(' · ')}`)
    if (c.notes) lines.push(`说明: ${c.notes}`)
    if (c.handoffTargets.length) lines.push(`移交: ${c.handoffTargets.join(', ')}`)
    if (c.pathInRawOutput) lines.push(`抽取路径: ${c.pathInRawOutput}`)
    if (c.persistKey && c.persistKey !== c.fieldId) lines.push(`存储字段名: ${c.persistKey}`)
    if (driftFieldSet.value.has(c.fieldId)) lines.push('声明不一致: 编排文件 / 契约声明与数据库登记不一致，见健康中心')
    return lines.join('\n')
  }

  /** 点芯片（2026-12-10 各司其职）：画布只回答「这是哪条路线」——
      高亮该字段的连线 + 拉起跨阶段血缘条 + 给一条定位条；
      字段的定义与清单回字段表（页级字段抽屉），Skill 契约回 Skill 详情。 */
  /* 点芯片 = 点亮这条路线 + 底部一行定位条（2026-12-10 各司其职）。
     这里**不再**打开跨阶段追踪条：那是族级血缘的入口（组头「踪」），一次点击同时弹两条
     横幅会把画布压掉三分之一，而点芯片想知道的只是「这个字段走哪条线、去哪儿看详情」。 */
  function openField(c: FlowChip) {
    peek.value = c
    focusId.value = c.id
  }
  /** 定位条标题用中文短名（描述首句），机器码留作副标题：与字段表、抽屉同一口径 */
  const peekName = computed(() => (peek.value ? fieldTitle(peek.value.description, peek.value.short) || peek.value.fieldId : ''))
  /** 产出方阶段：桥接芯片的 agentId 就是 `<stage>-agent`；skill / 服务则从各阶段成员的 agents 反查 */
  const peekOwnerStage = computed(() => {
    const c = peek.value
    if (!c) return ''
    const m = /^(.+)-agent$/.exec(c.agentId)
    if (m && (STAGE_ORDER as readonly string[]).includes(m[1])) return m[1]
    for (const sid of STAGE_ORDER) {
      if (detailByStage.value[sid]?.agents?.some((a) => a.agentId === c.agentId)) return sid
    }
    return flow.value?.stageId || ''
  })
  /** 该字段在**本阶段**的字段表里有没有一行：没有就不能装作能定位（实测桥接字段点了没反应） */
  const peekInStage = computed(() => {
    const c = peek.value
    if (!c) return false
    return (detailByStage.value[props.stage]?.fields || []).some((f) => f.fieldId === c.fieldId)
  })
  /** 点定位条要去哪张表：本阶段有就用本阶段，否则去产出方阶段 */
  const peekTableStage = computed(() => (peekInStage.value ? props.stage : peekOwnerStage.value || props.stage))
  /** 产出方是阶段编排 Agent（`<stage>-agent`）时没有 Skill 契约页可开，按钮不出现 */
  const peekProducerIsSkill = computed(() => !!peek.value?.agentId.startsWith('skill:'))
  function emitOpenInTableAction() {
    if (peek.value) emitOpenInTable(peek.value, peekTableStage.value)
  }
  function emitOpenSkill() {
    if (peek.value) openSkill(peek.value.agentId)
  }

  /** 步骤卡主题色：skill 用其 phase 色，跨阶段引用用目标阶段色 */
  function stepHue(step: FlowStep): string {
    if (step.fromStage) return toneOf(step.fromStage).hue
    return toneOf(active.value).hue
  }

  return {
    driftFieldSet, extraOpen, onlyVisible, showSidecars, edgeFaded, query, EMPTY_IDS,
    gateDetail, traceTarget, peek, hoverChip, hoverFamily, hoverCard, familyFocus, focusKey,
    active, flow, hiddenSkills, entryUnlinked, compactShell,
    switchStage, openSkill, openGate, roleLabel,
    visibleChips, entryVisible, exitVisible, sinkBand, sidecarCount, mainStepCount,
    flowSteps, narrowGateLane, phaseLanes, displayLanes, laneCols,
    isStandaloneStage, usePhaseRows, phaseSummary, phaseSummaryHint,
    focusId, relatedIds, queryHitCount, onQueryInput, clearQuery, toggleFamily,
    traceFamily, traceFromQuery, chipTitle, openField,
    peekName, peekOwnerStage, peekInStage, peekTableStage, peekProducerIsSkill,
    emitOpenInTable: emitOpenInTableAction, emitOpenSkill, stepHue,
  }
}
