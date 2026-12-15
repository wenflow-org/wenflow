/**
 * 阶段运行脉搏：按 agentId 聚合 `agent_call_logs` 的近 N 天调用量。
 *
 * 为什么要新开一个聚合，而不是复用 `gate-telemetry` 的 `byStage.calls`：
 * 后者来自 `services/gates/telemetry.ts` 里的一个**进程内 Map**（`const stats = new Map()`），
 * 服务重启即清零、也没有时间窗口——它是「本次进程起来后闸口被调用了几次」，
 * 不是「近 7 天这个阶段跑了多少次」。把它当近 7 天读数展示，重启后数字会突然归零，
 * 读者会以为阶段停摆了。
 *
 * 这里直接扫 `agent_call_logs`（真实落库的执行记录，含 success / calledAt），
 * 按阶段名册（`<stage>-agent` + 该阶段的 `skill:*`）聚合出：
 *   calls  近 N 天调用次数
 *   failed 其中失败次数（success = false）
 *   lastAt 最近一次调用时间（没有则 null）
 *
 * 只读、无副作用。attribution 口径写在下方 STAGE_AGENT_PREFIXES 里。
 */
import telemetryPrisma from '../../config/telemetry-database';

export interface StagePulse {
  calls: number
  failed: number
  /** 最近一次调用时间（ISO 字符串；窗口内无数据则 null） */
  lastAt: string | null
}

export type StagePulseMap = Record<string, StagePulse>

/**
 * 阶段 → agentId 归属规则。
 *
 * `agent_call_logs.agentId` 里同时存在三种形态：
 *   - `<stage>-agent`           阶段基座本身（如 path-agent）
 *   - `skill:<skill-id>`        该阶段挂载的 Skill（如 skill:teaching-turn）
 *   - `api-gateway` 等          跨阶段的基础设施，不计入任何阶段
 *
 * 阶段与 Skill 的归属不由本文件硬编码：调用方传入每个阶段真实挂载的 agentId 列表
 * （来自编排文件 / 名册，是唯一事实来源），这里只做聚合与兜底。
 * 硬编码一份「teaching 有哪些 skill」会在编排变更后静默失准。
 */
export async function loadStagePulse(
  stageAgentIds: Record<string, string[]>,
  days = 7,
): Promise<StagePulseMap> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  // 所有需要统计的 agentId 摊平去重（一次查询覆盖全部阶段，避免每阶段一次扫描）
  const allIds = [...new Set(Object.values(stageAgentIds).flat().filter(Boolean))]
  if (!allIds.length) return {}

  const rows = await telemetryPrisma.agent_call_logs.groupBy({
    by: ['agentId'],
    where: {
      agentId: { in: allIds },
      calledAt: { gte: since },
    },
    _count: { _all: true },
  })

  // 失败数与最近时间需要额外归并：groupBy 不便同时按 success 分组，
  // 这里用一条最小列查询（只取 agentId / success / calledAt）在内存里合并。
  // 7 天窗口实测千级行，成本可接受。
  const raw = await telemetryPrisma.agent_call_logs.findMany({
    where: {
      agentId: { in: allIds },
      calledAt: { gte: since },
    },
    select: { agentId: true, success: true, calledAt: true },
  })

  const callsById = new Map<string, number>(rows.map((r) => [r.agentId, Number(r._count._all || 0)]))
  const failedById = new Map<string, number>()
  const lastById = new Map<string, number>()
  for (const r of raw) {
    if (r.success === false) failedById.set(r.agentId, (failedById.get(r.agentId) || 0) + 1)
    const t = r.calledAt instanceof Date ? r.calledAt.getTime() : new Date(r.calledAt).getTime()
    if (Number.isFinite(t) && t > (lastById.get(r.agentId) || 0)) lastById.set(r.agentId, t)
  }

  const out: StagePulseMap = {}
  for (const [stageId, ids] of Object.entries(stageAgentIds)) {
    let calls = 0
    let failed = 0
    let last = 0
    for (const id of ids) {
      calls += callsById.get(id) || 0
      failed += failedById.get(id) || 0
      last = Math.max(last, lastById.get(id) || 0)
    }
    out[stageId] = {
      calls,
      failed,
      lastAt: last ? new Date(last).toISOString() : null,
    }
  }
  return out
}
