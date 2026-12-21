/**
 * 教学会话状态的唯一展示字典（2026-12-21 R11 跨页同源）。
 *
 * 后台教学会话列表、学习者学习历史、通知铃铛的「可继续的课堂」都必须走这里：
 * 同一个后端 status 只有一个中文词，不再各页自造（paused 曾同时叫
 * 「课堂进行中 / 上次停在这里 / 已暂停」，timeout 曾叫「课堂空闲中 / 中断未完成 / 超时」）。
 * 只做展示；状态的权威定义始终是后端 teaching_sessions.status。
 */
export const TEACHING_SESSION_STATUS_TEXT: Readonly<Record<string, string>> = {
  initializing: '初始化中',
  active: '进行中',
  in_progress: '进行中',
  paused: '已暂停',
  timeout: '已超时',
  finalizing: '收尾中',
  finalization_failed: '收尾失败',
  completed: '已完成',
  done: '已完成',
  finished: '已完成',
  closed: '已完成',
  failed: '失败',
  superseded: '已被替代',
  discarded: '已废弃',
  abandoned: '已放弃',
};

/** status → 统一中文展示；未知值原样返回，空值返回空串（不猜状态）。 */
export function teachingSessionStatusLabel(status: string | null | undefined): string {
  const key = String(status || '').trim().toLowerCase();
  if (!key) return '';
  return TEACHING_SESSION_STATUS_TEXT[key] || key;
}
