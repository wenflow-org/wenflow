/**
 * 数据流水线模型（DataFlowGraph 专用）—— 对外 barrel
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
 *
 * 2026-12-16：按职责拆到 ./dataFlow/*（types / families / grouping / stageFlow /
 * conditions / lineage / lanes），此文件保留全部既有导出以兼容引用方与测试。
 */
export type {
  DefStepLike,
  FlowChip,
  FlowChipGroup,
  FlowEdge,
  FlowStep,
  LineageNode,
  LineageRole,
  PhaseLane,
  RosterSkillLike,
  StageDetailLike,
  StageFlow,
} from './dataFlow/types'
export { STAGE_LABELS, STAGE_ORDER, familyHue, familyOf, shortName } from './dataFlow/families'
export { groupChips } from './dataFlow/grouping'
export { buildStageFlow } from './dataFlow/stageFlow'
export { conditionText, loopText } from './dataFlow/conditions'
export { buildFieldLineage, driftFieldIdsOf } from './dataFlow/lineage'
export { buildPhaseLanes, mergeLanesByGroup, missingStageSkills } from './dataFlow/lanes'
