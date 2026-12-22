/**
 * 总览头部结论（R16 从 overview.ts 拆出，保持文件体积基线）。
 * 成功率/失败按有效调用口径：caller_abort 与上游失败不计入失败，原始调用仍写明。
 */
export interface OverviewHead {

  tone: 'ok' | 'warn' | 'bad' | 'muted'
  score: number | null
  headline: string
  subline: string
}

/* 2026-12-21：拆到 recentActivity.ts，总览文件已超行数基线；此处 re-export 保持 live/index 导出面不变。 */
export { recentActivityText } from './recentActivity'

/**
 * 头部结论（P0-2：健康环口径修复）。
 * - score = 今日真实成功率，无下限钳制（5.3% 就显示 5.3%）；
 * - 今日 0 调用 → score null（环显示「—」，与 KPI 卡一致），不再显示 100；
 * - 成功率 <80% 且失败 >=3 次 → tone 'bad'（红色环高亮）。
 * - todayCallsAll：今日全量调用（含虚拟/测试）。真实 0 但全量 >0 时，结论如实说明「0 的原因」，
 *   避免「明明有调用却显示空闲」的误解（R3 修复）。
 */
export function buildOverviewHead(input: {
  todayCalls: number
  todaySuccessRate: number
  todayFailed: number
  activeUsers: number
  todayCallsAll?: number
  /** 有效调用（剔除中止/上游）；缺省=todayCalls，兼容旧快照/旧调用方 */
  todayEffectiveCalls?: number
  todayAborted?: number
  todayUpstreamFailed?: number
}): OverviewHead {
  const { todayCalls, todaySuccessRate, todayFailed, activeUsers } = input
  const todayCallsAll = Number(input.todayCallsAll || 0)
  const todayEffectiveCalls = input.todayEffectiveCalls == null ? todayCalls : input.todayEffectiveCalls
  const excludedCalls = Math.max(0, todayCalls - todayEffectiveCalls)
  /* 成功率/失败按有效调用（与 Top5、Skill 详情同口径）；原始调用数仍写明，避免 25 次 vs 17 次读成打架 */
  const callsLabel = excludedCalls > 0
    ? `${todayCalls} 次调用（有效 ${todayEffectiveCalls}，中止/上游 ${excludedCalls}）`
    : `${todayCalls} 次调用`
  const todayOnlySimulated = todayCalls === 0 && todayCallsAll > 0
  const warnByRate = todayEffectiveCalls >= 20 && todaySuccessRate < 90
  const warnByFailures = todayFailed > 0 && todayFailed >= 3
  const badByRate = todaySuccessRate < 80 && todayFailed >= 3
  // 结论行只写状态词，不带读数（2026-10-22 用户：标题就是「需要关注」，其他内容放明细行）
  const rateAttentionHeadline = '需要关注'
  /* todayFailed = 未成功（含超时）——超时是失败的原因分类，所以本句已经覆盖了「全是超时」的
     那一天，不需要再单独列超时读数（单列会与同屏「今日调用 · 超时 N」重复报同一件事）。 */
  const rateAttentionSubline = `今日 ${callsLabel} · ${todayFailed} 次失败。`
  if (todayCalls === 0) {
    if (todayOnlySimulated) {
      return { tone: 'muted', score: null, headline: '真实用户暂无调用', subline: '今日无真实用户调用。虚拟学习者的模拟调用在「虚拟学习者」页单独统计。' }
    }
    return activeUsers === 0
      ? { tone: 'muted', score: null, headline: '系统空闲', subline: '今日尚无调用，等待学习者开始。' }
      : { tone: 'muted', score: null, headline: '今日暂无调用', subline: `今日 ${activeUsers} 人活跃，尚无 Agent 调用。` }
  }
  if (badByRate) {
    return {
      tone: 'bad',
      score: todaySuccessRate,
      headline: rateAttentionHeadline,
      subline: rateAttentionSubline
    }
  }
  if (warnByRate && !warnByFailures) {
    // 低成功率是唯一异常：成功率即元凶，headline 带真实值（bad 同款口径）
    return {
      tone: 'warn',
      score: todaySuccessRate,
      headline: rateAttentionHeadline,
      subline: rateAttentionSubline
    }
  }
  if (warnByFailures) {
    // 失败量触发（成功率可能仍健康）：headline 指认真实触发因，不复述 KPI 卡里
    // 健康的成功率——文案归因错误 + 逐字重复（2026-10-03 用户反馈「文案重复」）
    return {
      tone: 'warn',
      score: todaySuccessRate,
      headline: '需要关注',
      subline: `今日 ${callsLabel} · 成功率 ${todaySuccessRate}%。`
    }
  }
  return { tone: 'ok', score: todaySuccessRate, headline: '运行平稳', subline: `今日 ${callsLabel} · ${activeUsers} 人活跃。` }
}
