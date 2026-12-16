/**
 * DataFlowGraph 共享类型（拆分自 DataFlowGraph.vue，行为不变）。
 */
import type { FlowChip, FlowStep } from '../dataFlow'

export const UNRESOLVED_HINT = '这一步引用的 Agent 不在 Agent 名册里，运行时无法路由（多半是改名或删除后编排没同步）'

export type EdgeMode = 'near' | 'far'

export interface EdgeGeom {
  d: string
  hue: string
  x1: number
  y1: number
  x2: number
  y2: number
  /** 终点箭头（指向目标芯片，向左） */
  arrow: string
  op: number
  dotOp: number
  highlight: boolean
  dimmed: boolean
  /** 组级锚点（折叠分组）：默认走浅灰静默线，展开后才回到族色叶子线 */
  quiet: boolean
  mode: EdgeMode
  fieldId: string
  from: string
  to: string
  /** 运行时对象边（step.feeds）：虚线、静默色，表达「对象直接传参」而不是字段路由 */
  object?: boolean
}

export interface FarPort {
  dir: 'out' | 'in'
  count: number
  peer: string
  peerLabel: string
}

/** 渲染层步骤：在 FlowStep 上附加过滤后的输入/产出芯片 */
export type DisplayFlowStep = FlowStep & {
  inputChips: FlowChip[]
  outputChips: FlowChip[]
  chips: FlowChip[]
}

export interface PhaseLane {
  phase: string
  steps: DisplayFlowStep[]
}

export interface DisplayLane {
  key: string
  phase: string
  head: boolean
  sidecar?: boolean
  steps: DisplayFlowStep[]
}

export interface TraceTarget {
  stageId: string
  family: string
  fieldIds: string[]
}

export interface GateDetail {
  agentId: string
  name: string
  chips: FlowChip[]
}

export interface RosterSkill {
  id: string
  name?: string
  description?: string
}
