/**
 * 侧栏角标的悬停说明（2026-12-21 R10 从 Shell.vue 抽出，避免 Shell 继续膨胀）。
 *
 * 角标只保留三类动态异常：运营待办 / 健康异常 / 近 7 天执行失败。
 * - 运营待办 = 运营中心页签上可见的两枚待办角标（待处理反馈 / 草稿公告）之和；
 *   失败路径由平台总览「教学闭环 · 失败 N」承载，不再混进运营中心角标。
 * - 健康异常 / 执行失败都与各自落地页的筛选口径同源。
 */
import type { AdminSceneDef } from './manifest'

export function navBadgeTitle(
  item: Pick<AdminSceneDef, 'id' | 'label'>,
  count: string,
  ops?: { feedback: number; drafts: number },
): string {
  if (!count) return ''
  if (item.id === 'ops-hub') {
    /* 2026-12-22 R16：把组成拆开写（反馈 N + 草稿公告 M）——此前只写两域名称，
       当反馈页只看到 2 条而侧栏是 3 时，读者无法从 title 判断第 3 件来自草稿公告。 */
    const parts = ops
      ? `待处理反馈 ${ops.feedback} + 草稿公告 ${ops.drafts}`
      : '待处理反馈 / 草稿公告'
    return `运营待办 ${count} 件（${parts}，与运营中心页签角标同源）`
  }
  if (item.id === 'health-center') {
    return `健康检查异常 ${count} 项（error / warn，不含 info 观测项）`
  }
  if (item.id === 'execution-logs') {
    return `近 7 天执行失败 ${count} 次（与执行日志页同源）`
  }
  return `${item.label}：${count}`
}
