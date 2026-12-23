/**
 * DataFlowGraph 纯展示 helper / 常量（拆分自 DataFlowGraph.vue，行为不变）。
 */
import { familyHue, type StageFlow } from '../dataFlow'
import { AGENT_TONES } from '../store'

/** 阶段身份色走 CSS 变量（2026-11-11 深色对比度）：原实现直接取 store.AGENT_TONES 的十六进制，
    深色档下 #4f46e5 / #0d9488 压在 #1c1e23 卡面上只有 ~2.4:1，连线与阶段点发灰。
    五个阶段各映射到一个已定义的 --mk-* token（见样式表 .dfg 块），深色档由 token 自身提亮；
    `--hz` 供 color-mix 混色消费，SVG 连线改用 style 绑定（presentation attribute 不认 var()）。 */
const STAGE_HUE_VAR: Record<string, string> = {
  goal: 'var(--dfg-hue-goal)',
  path: 'var(--dfg-hue-path)',
  teaching: 'var(--dfg-hue-teaching)',
  profile: 'var(--dfg-hue-profile)',
  simulation: 'var(--dfg-hue-simulation)',
}

export function toneOf(id: string) {
  const v = STAGE_HUE_VAR[id]
  if (v) return { hue: v }
  return AGENT_TONES[`${id}-agent`] || { hue: 'var(--mk-muted)' }
}

/** 数据族语义色注入：值取自 dataFlow.ts 的 familyHue（唯一源 = FAMILY_COLORS），
 *  CSS 以 var(--fam-*) 消费，消除组件内二次硬编码字面量。 */
export const semanticVars: Record<string, string> = {
  '--fam-path': familyHue('path'),                    // 数据起点 / 路径
  '--fam-classroom': familyHue('classroomContext'),   // 数据终点 / 内部信令
  '--fam-understanding': familyHue('understanding'),  // 上游交接
  '--fam-core': familyHue('core'),                    // 中性兜底
  '--fam-knowledge': familyHue('knowledge'),          // 累积 / 知识
}

/** 卡题去重（2026-12-09）：编排里的 name 常已带「Skill」后缀，再跟一枚 Skill 徽章，
    页面上就读成「路径规划 Skill [Skill]」。徽章才是类型，名字里那截后缀去掉。 */
export function stepTitle(step: { name: string }) {
  return step.name.replace(/\s*Skill\s*$/, '') || step.name
}

/* 旧版入口/已下线分支仍留在编排里（自动入口已关闭）。这类卡不再是当前主链的一部分，
   只降低存在感、挂一枚「已停用」，不用告警色——它不是故障。 */
export function isRetired(step: { condition?: string }) {
  return /已关闭|不调用|已停用|已废弃/.test(step.condition || '')
}

/* 旧模式节点（2026-12-10 用户走查）：`legacy assisted mode only` 这类条件说明它只接在旧版
   assisted 座舱里，blackbox 主链不调用。它不是「已停用」（代码还在跑），但视觉权重不该和
   主链节点一样——降透明度 + 一枚「仅 assisted」灰标。 */
export function isLegacy(step: { condition?: string }) {
  return /legacy/i.test(step.condition || '')
}

export function shouldDefaultShowSidecars(f: StageFlow | undefined): boolean {
  if (!f) return false
  const sidecars = f.steps.filter((s) => s.sidecar).length
  if (sidecars === 0) return false
  const fieldMainSteps = f.steps.filter((s) => !s.sidecar && (s.inputs.length > 0 || s.outputs.length > 0)).length
  return fieldMainSteps <= 1
}
