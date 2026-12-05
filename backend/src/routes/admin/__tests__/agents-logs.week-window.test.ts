/**
 * 执行日志「近 7 天」窗口单一来源（2026-12-06 数据复查）
 *
 * 事故形态：同一个页面同一时间窗，KPI 说 368 / 失败 137，「状态 → 仅失败」列表却只有
 * 162 / 93。根因是窗口算法分叉——路由写 `today - 6 天`（7 个日桶），而**默认视图预热**
 * 写 `today - 7 天`（8 个日桶）；统计缓存键不含 limit，浏览器默认视图命中预热那套，
 * 带状态筛选的查询走实时那套。侧栏角标与总览待办也继承了多出来的那个日桶。
 *
 * 这里锁两件事：
 *  1) 预热与路由取同一个起点（同源函数，不是两个数字恰好相等）；
 *  2) 起点是「今天 + 前 6 个本地日」，即 7 个日桶、不是 8 个。
 */
import { startOfDay } from '../../../services/time/day-boundary'
import { defaultExecLogsWhereFor, execLogsWeekStart } from '../platform.caches'

describe('执行日志近 7 天窗口', () => {
  it('默认视图预热与路由取同一个起点（同源函数）', async () => {
    const { where } = defaultExecLogsWhereFor('week')
    expect(where.calledAt.gte.getTime()).toBe(execLogsWeekStart().getTime())
  })

  it('起点 = 今天 + 前 6 个本地日（7 个日桶，不是 8 个）', () => {
    const todayStart = startOfDay(new Date()).getTime()
    const weekStart = execLogsWeekStart().getTime()
    expect((todayStart - weekStart) / 86_400_000).toBe(6)
  })
})
