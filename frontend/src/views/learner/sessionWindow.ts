/**
 * 学习会话的「连续天数 / 节奏」窗口（2026-12-01 P2）。
 *
 * 学习台、学习状态、个人中心统一使用「最近 500 条会话」，不再给学习台单独加 90 天日期窗。
 * 背景：报告实测超过 90 天的连续记录会在学习台被截断（学习台 startDate=90 天，
 * 个人中心/学习状态 limit=500 无日期窗），同一账号三处读数可能不同。
 *
 * 后端 `/users/me/sessions` 的上限就是 500；`fields=calendar` 只取日期/时长/次数，
 * 500 条响应仍是几十 KB 量级，不需要再按日期收窄。
 */
export const LEARNING_SESSION_LIMIT = 500;
export const LEARNING_SESSION_FIELDS = 'calendar' as const;

export function calendarSessionParams(): { limit: number; fields: 'calendar' } {
  return { limit: LEARNING_SESSION_LIMIT, fields: LEARNING_SESSION_FIELDS };
}
