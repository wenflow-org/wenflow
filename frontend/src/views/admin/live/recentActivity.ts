/**
 * 近 24h 逐小时脉搏 → 「最近真实调用 HH:00（约 N 小时前）」一句话（评审 P2 recency）。
 * pulse 为后端滚动窗口（index 0 = 23h 前，末位 = 当前小时；label 为 'HH:00'），
 * 取最后一个 calls > 0 的桶；全空（24h 无调用）→ null，调用方不渲染（不拿「—」冒充时间）。
 * 无 label 的桶回退下标小时（与 peak 兜底同规则）。
 * 2026-12-21：这是 Agent 调用脉搏（含测试/管理/虚拟），不是“用户活跃/学习活跃”；
 * 旧名“最近真实活动”紧挨 KPI“用户活跃 0”被读成矛盾，改为明确的调用口径。
 */
export function recentActivityText(pulse: { label?: string; calls: number }[]): string | null {
  for (let i = pulse.length - 1; i >= 0; i--) {
    const b = pulse[i]
    if (!b || !(b.calls > 0)) continue
    const label = b.label || `${String(i).padStart(2, '0')}:00`
    const hoursAgo = pulse.length - 1 - i
    const when = hoursAgo <= 0 ? '1 小时内' : hoursAgo === 1 ? '约 1 小时前' : `约 ${hoursAgo} 小时前`
    return `最近真实调用 ${label}（${when}）`
  }
  return null
}
