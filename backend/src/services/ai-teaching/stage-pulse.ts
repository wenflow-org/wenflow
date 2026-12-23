/**
 * 阶段运行脉搏：按 agentId 聚合 `agent_call_logs` 的近 N 天调用量。
 *
 * 口径（R18 2026-12-22，与总览 Top5 / Skill 目录同源同口径）：
 *   - 时间窗：`recentDaysStart(days)` —— 本地自然日 7 桶（今天 + 前 6 天），与总览一致；
 *   - 账号：非虚拟账号（findNonVirtualUserIds；与总览 Top5 的 realRows 同判据）；
 *   - 业务层：排除 executionLayer='api-gateway'（与总览 BUSINESS_EXECUTION_WHERE 一致）；
 *   - 失败分类：classifyFailureCategory；caller_abort 与上游失败不计有效调用；
 *   - 原始调用 rawCalls = 有效 calls + 中止 aborted + 上游失败 upstreamFailed。
 *
 * 为什么不再用 `loadOrchestrationFiles().contracts` 当名册：contracts 是字段路由声明，
 * 不等于阶段真实挂载的 Skill 名册。实测 teaching contracts 只有 turn/peer/wrapup/agent，
 * 漏掉已挂载的 opening / observer / retention-probe / replan-attribution，导致脉搏少算 87 次；
 * profile 同样漏掉 state-review / concept-consolidate。现统一从 agent-manifest 派生
 * （与 /admin/agents/topology、/admin/prompts/ops/skill-catalog 同一份 agentMembers），
 * 阶段 → [<stage>-agent, ...挂载的 skill:*]。
 *
 * 为什么不用 gate-telemetry 的 byStage.calls：那是进程内 Map，重启清零、没有时间窗。
 */
import telemetryPrisma from '../../config/telemetry-database';
import { recentDaysStart } from '../../utils/app-time-boundary';
import { findNonVirtualUserIds } from '../../utils/test-account';
import { classifyFailureCategory } from '../../core/failure-classification';
import { isUpstreamFailureCategory } from '../../gateway/api-gateway/upstream-failure';
import { getCanonicalAgentId, listTopLevelAgents } from '../../core/agent-manifest';

export interface StagePulse {
  /** 有效调用（原始 − 调用方中止 − 上游失败），与总览 Top5「有效调用」/ Skill 目录同口径 */
  calls: number
  /** 有效失败（剔除 caller_abort 与上游失败） */
  failed: number
  /** 调用方中止（不计有效调用、不计失败） */
  aborted: number
  /** 上游/基础设施失败（不计有效调用、不计失败） */
  upstreamFailed: number
  /** 原始调用 = calls + aborted + upstreamFailed（与总览 usage.calls7d 同口径） */
  rawCalls: number
  /** 最近一次有效窗口内调用时间（ISO 字符串；窗口内无数据则 null） */
  lastAt: string | null
}

export type StagePulseMap = Record<string, StagePulse>

/**
 * 阶段 → agentId 名册：与拓扑/字段目录同一事实源（agent-manifest 的 agentMembers）。
 * 返回 `<stage> → [<stage>-agent, ...该阶段挂载的 skill:*]`，按 id 去重。
 */
export function buildStagePulseAgentIds(): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const agent of listTopLevelAgents()) {
    const stage = agent.id.replace(/-agent$/, '')
    const ids = new Set<string>([agent.id])
    for (const memberId of agent.agentMembers || []) {
      const canonical = getCanonicalAgentId(memberId)
      if (canonical) ids.add(canonical)
    }
    out[stage] = [...ids]
  }
  return out
}

export async function loadStagePulse(
  stageAgentIds: Record<string, string[]>,
  days = 7,
): Promise<StagePulseMap> {
  // 所有需要统计的 agentId 摊平去重（一次查询覆盖全部阶段，避免每阶段一次扫描）
  const allIds = [...new Set(Object.values(stageAgentIds).flat().filter(Boolean))]
  if (!allIds.length) return {}

  const since = recentDaysStart(days)
  const nonVirtualIds = new Set(await findNonVirtualUserIds())

  // 单次窗口行查询：账号/业务层过滤在 SQL 做，非虚拟账号与失败分类在内存归并（与总览 realRows 同判据）。
  const raw = await telemetryPrisma.agent_call_logs.findMany({
    where: {
      agentId: { in: allIds },
      calledAt: { gte: since },
      // 与总览 BUSINESS_EXECUTION_WHERE 一致：排除 api-gateway 网关自身调用
      OR: [{ executionLayer: null }, { executionLayer: { not: 'api-gateway' } }],
    },
    select: {
      agentId: true,
      userId: true,
      success: true,
      calledAt: true,
      errorCategory: true,
      errorCode: true,
      error: true,
      triageCategory: true,
    },
  })

  type Bucket = { rawCalls: number; failed: number; aborted: number; upstreamFailed: number; last: number }
  const byId = new Map<string, Bucket>()
  for (const r of raw) {
    // 与总览 realRows 一致：userId 为空（孤儿行）与虚拟账号都不计入
    if (r.userId == null || !nonVirtualIds.has(r.userId)) continue
    const agentId = String(r.agentId ?? '')
    const b = byId.get(agentId) || { rawCalls: 0, failed: 0, aborted: 0, upstreamFailed: 0, last: 0 }
    b.rawCalls += 1
    if (!r.success) {
      const category = classifyFailureCategory(r)
      if (category === 'caller_abort') b.aborted += 1
      else if (isUpstreamFailureCategory(category)) b.upstreamFailed += 1
      else b.failed += 1
    }
    const t = r.calledAt instanceof Date ? r.calledAt.getTime() : new Date(r.calledAt).getTime()
    if (Number.isFinite(t) && t > b.last) b.last = t
    byId.set(agentId, b)
  }

  const out: StagePulseMap = {}
  for (const [stageId, ids] of Object.entries(stageAgentIds)) {
    let rawCalls = 0
    let failed = 0
    let aborted = 0
    let upstreamFailed = 0
    let last = 0
    for (const id of new Set(ids)) {
      const b = byId.get(id)
      if (!b) continue
      rawCalls += b.rawCalls
      failed += b.failed
      aborted += b.aborted
      upstreamFailed += b.upstreamFailed
      last = Math.max(last, b.last)
    }
    out[stageId] = {
      calls: Math.max(0, rawCalls - aborted - upstreamFailed),
      failed,
      aborted,
      upstreamFailed,
      rawCalls,
      lastAt: last ? new Date(last).toISOString() : null,
    }
  }
  return out
}